import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const ai = await import('../src/lib/server/ai.ts');
const db = await import('../src/lib/server/db.ts');
const storage = await import('../src/lib/server/oauth-storage.ts');
const modelsRoute = await import('../src/routes/api/models/+server.ts');

beforeEach(() => ai.resetPublicModelCatalogCache());

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function makeUnnamedEventFetch(handler: typeof fetch): typeof fetch {
	return (input, init) => handler(input, init);
}

test('GET /api/models?connection=chatgpt validates accountId before starting publicCatalog', async (t) => {
	const account = await db.registerUser(
		'Catalog Validation User',
		'catalog-validation@example.com',
		'correct horse battery'
	);
	let upstreamCalls = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		upstreamCalls += 1;
		return Response.json({});
	});
	const eventFetch = makeUnnamedEventFetch(async () => {
		upstreamCalls += 1;
		return Response.json({});
	});
	assert.equal(eventFetch.name, '');
	const response = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models?connection=chatgpt'),
		fetch: eventFetch
	} as never);
	assert.equal(response.status, 400);
	assert.equal(upstreamCalls, 0);
});

test('cold GET /api/models?connection=chatgpt overlaps models.dev publicCatalog with OpenAI models and survives models.dev failure', async (t) => {
	ai.resetPublicModelCatalogCache();
	const account = await db.registerUser(
		'Catalog Overlap User',
		'catalog-overlap@example.com',
		'correct horse battery'
	);
	const grant = storage.saveChatGPTAccount({
		userId: account.user.id,
		mode: 'local',
		clientId: 'oaiapp_catalog_overlap',
		subject: 'subject-overlap',
		email: 'catalog-overlap@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'chatgpt-plan-token',
			refreshToken: 'chatgpt-refresh-token',
			idToken: 'chatgpt-id-token'
		},
		expiresAt: Date.now() + 3600_000,
		earliestRefreshAt: 0
	});

	// 1. Cold catalog load where models.dev fails: both requests start before OpenAI resolves, and entitled models still return.
	const openAIGate1 = deferred<Response>();
	const openAIGate2 = deferred<Response>();
	const catalogGate2 = deferred<Response>();
	let catalogAttempt = 0;
	const started1: string[] = [];
	const started2: string[] = [];

	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
		const url = String(input);
		assert.equal(url, 'https://models.dev/api.json');
		catalogAttempt += 1;
		if (catalogAttempt === 1) {
			started1.push(url);
			return new Response('upstream outage', { status: 503 });
		}
		started2.push(url);
		return catalogGate2.promise;
	});

	const eventFetch1 = makeUnnamedEventFetch(async (input: RequestInfo | URL) => {
		const url = String(input);
		started1.push(url);
		if (url === 'https://api.openai.com/v1/models') {
			return openAIGate1.promise;
		}
		throw new Error(`Unexpected event.fetch URL: ${url}`);
	});
	assert.equal(eventFetch1.name, '');

	const response1Promise = modelsRoute.GET({
		locals: { user: account.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant.id)}`
		),
		fetch: eventFetch1
	} as never);

	await new Promise((resolve) => setTimeout(resolve, 0));
	// Both models.dev (via globalThis.fetch) and api.openai.com/v1/models (via unnamed event.fetch) are in flight concurrently before OpenAI resolves.
	assert.deepEqual(started1, ['https://models.dev/api.json', 'https://api.openai.com/v1/models']);

	openAIGate1.resolve(
		Response.json({
			models: [
				{
					slug: 'gpt-5-codex',
					display_name: 'GPT-5 Codex',
					visibility: 'list',
					input_modalities: ['text', 'image']
				}
			]
		})
	);
	const response1 = await response1Promise;
	assert.equal(response1.status, 200);
	assert.equal(response1.headers.get('cache-control'), 'no-store');
	const body1 = await response1.json();
	assert.deepEqual(
		body1.providers[0].models.map((m: { id: string }) => m.id),
		['gpt-5-codex']
	);

	// 2. Subsequent cold load (since failed publicCatalog evicted cache) enriches reasoning metadata concurrently.
	const eventFetch2 = makeUnnamedEventFetch(async (input: RequestInfo | URL) => {
		const url = String(input);
		started2.push(url);
		if (url === 'https://api.openai.com/v1/models') return openAIGate2.promise;
		throw new Error(`Unexpected event.fetch URL: ${url}`);
	});
	assert.equal(eventFetch2.name, '');

	const response2Promise = modelsRoute.GET({
		locals: { user: account.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant.id)}`
		),
		fetch: eventFetch2
	} as never);

	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(started2, ['https://models.dev/api.json', 'https://api.openai.com/v1/models']);

	openAIGate2.resolve(
		Response.json({
			models: [
				{
					slug: 'gpt-5-codex',
					display_name: 'GPT-5 Codex',
					visibility: 'list',
					input_modalities: ['text', 'image']
				}
			]
		})
	);
	catalogGate2.resolve(
		Response.json({
			openai: {
				name: 'OpenAI',
				models: {
					'gpt-5-codex': {
						name: 'GPT-5 Codex',
						reasoning: true,
						reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
						modalities: { input: ['text', 'image'], output: ['text'] }
					}
				}
			}
		})
	);

	const response2 = await response2Promise;
	assert.equal(response2.status, 200);
	const body2 = await response2.json();
	assert.deepEqual(body2.providers[0].models[0].reasoning, {
		efforts: ['low', 'medium', 'high'],
		toggle: false
	});

	// 3. Warm public catalog request with a fresh unnamed event.fetch reuses the globalThis.fetch cache entry.
	const eventFetch3 = makeUnnamedEventFetch(async (input: RequestInfo | URL) => {
		throw new Error(`Unexpected event.fetch URL on warm catalog read: ${String(input)}`);
	});
	const response3 = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: eventFetch3
	} as never);
	assert.equal(response3.status, 200);
	assert.equal(response3.headers.get('cache-control'), 'private, max-age=3600');
	assert.equal(catalogAttempt, 2);
});

test('GET /api/models rejects unowned ChatGPT accountId before starting publicCatalog and isolates per-request signal aborts', async (t) => {
	ai.resetPublicModelCatalogCache();
	const owner = await db.registerUser(
		'Catalog Owner',
		'catalog-owner@example.com',
		'correct horse battery'
	);
	const other = await db.registerUser(
		'Catalog Other',
		'catalog-other@example.com',
		'correct horse battery'
	);
	const otherGrant = storage.saveChatGPTAccount({
		userId: other.user.id,
		mode: 'local',
		clientId: 'oaiapp_catalog_other',
		subject: 'subject-other',
		email: 'catalog-other@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'other-plan-token',
			refreshToken: 'other-refresh-token',
			idToken: 'other-id-token'
		},
		expiresAt: Date.now() + 3600_000,
		earliestRefreshAt: 0
	});

	let catalogCalls = 0;
	let catalogSignalAborted = false;
	const catalogGate = deferred<Response>();
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		assert.equal(String(input), 'https://models.dev/api.json');
		catalogCalls += 1;
		init?.signal?.addEventListener('abort', () => {
			catalogSignalAborted = true;
		});
		return catalogGate.promise;
	});

	const unownedResponse = await modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(otherGrant.id)}`
		),
		fetch: makeUnnamedEventFetch(async () => {
			throw new Error('OpenAI models must not be queried for unowned accountId');
		}),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(otherGrant.id)}`
		)
	} as never);
	assert.equal(unownedResponse.status, 404);
	assert.deepEqual(await unownedResponse.json(), {
		error: 'ChatGPT account was not found.',
		code: 'chatgpt_account_not_found'
	});
	assert.equal(catalogCalls, 0);

	// Aborting one GET /api/models request returns 499 request_cancelled without aborting the shared catalog fetch for a concurrent caller.
	const abortController = new AbortController();
	const abortedCall = modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: makeUnnamedEventFetch(globalThis.fetch),
		request: new Request('https://flavorithm.example/api/models', {
			signal: abortController.signal
		})
	} as never);
	const survivingCall = modelsRoute.GET({
		locals: { user: other.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: makeUnnamedEventFetch(globalThis.fetch),
		request: new Request('https://flavorithm.example/api/models')
	} as never);

	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(catalogCalls, 1);

	abortController.abort();
	const abortedResponse = await abortedCall;
	assert.equal(abortedResponse.status, 499);
	assert.deepEqual(await abortedResponse.json(), {
		error: 'The AI request was cancelled.',
		code: 'request_cancelled'
	});
	assert.equal(catalogSignalAborted, false);

	catalogGate.resolve(
		Response.json({
			openai: {
				name: 'OpenAI',
				models: {
					'gpt-4o-mini': {
						name: 'GPT-4o mini',
						modalities: { input: ['text'], output: ['text'] }
					}
				}
			}
		})
	);
	const survivingResponse = await survivingCall;
	assert.equal(survivingResponse.status, 200);
	assert.equal(catalogCalls, 1);
});

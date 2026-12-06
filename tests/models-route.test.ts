import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const db = await import('../src/lib/server/db.ts');
const storage = await import('../src/lib/server/oauth-storage.ts');
const chatgptOAuth = await import('../src/lib/server/chatgpt-oauth.ts');
const ai = await import('../src/lib/server/ai.ts');
const modelsRoute = await import('../src/routes/api/models/+server.ts');
const aiRoute = await import('../src/routes/api/ai/+server.ts');
const recipeImportRoute = await import('../src/routes/api/recipe-import/+server.ts');

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

test('GET /api/models?connection=chatgpt validates accountId before starting publicCatalog', async () => {
	const account = await db.registerUser(
		'Catalog Validation User',
		'catalog-validation@example.com',
		'correct horse battery'
	);
	let upstreamCalls = 0;
	const response = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models?connection=chatgpt'),
		fetch: async () => {
			upstreamCalls += 1;
			return Response.json({});
		}
	} as never);
	assert.equal(response.status, 400);
	assert.equal(upstreamCalls, 0);
});

test('cold GET /api/models?connection=chatgpt overlaps models.dev publicCatalog with OpenAI models and survives models.dev failure', async () => {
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
	const started1: string[] = [];
	const response1Promise = modelsRoute.GET({
		locals: { user: account.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant.id)}`
		),
		fetch: async (input: RequestInfo | URL) => {
			const url = String(input);
			started1.push(url);
			if (url === 'https://models.dev/api.json') {
				return new Response('upstream outage', { status: 503 });
			}
			if (url === 'https://api.openai.com/v1/models') {
				return openAIGate1.promise;
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	} as never);

	await new Promise((resolve) => setTimeout(resolve, 0));
	// Both models.dev and api.openai.com/v1/models are in flight concurrently before OpenAI resolves.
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
	const openAIGate2 = deferred<Response>();
	const catalogGate2 = deferred<Response>();
	const started2: string[] = [];
	const response2Promise = modelsRoute.GET({
		locals: { user: account.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant.id)}`
		),
		fetch: async (input: RequestInfo | URL) => {
			const url = String(input);
			started2.push(url);
			if (url === 'https://models.dev/api.json') return catalogGate2.promise;
			if (url === 'https://api.openai.com/v1/models') return openAIGate2.promise;
			throw new Error(`Unexpected URL: ${url}`);
		}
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
					supported_reasoning_levels: [],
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
});

test('GET /api/models omits models for 135 disabled providers, includes searchText, and serves pre-serialized JSON on warm hits', async (t) => {
	const { resetPublicModelCatalogCache, transformModelCatalog } =
		await import('../src/lib/server/ai.ts');
	const { PROVIDER_ENDPOINTS } = await import('../src/lib/server/provider-endpoints.ts');
	const { buildConnectionOptions, searchConnections } =
		await import('../src/lib/ai-connections.ts');
	const { filterPickerOptions } = await import('../src/lib/search-picker.ts');

	resetPublicModelCatalogCache();
	const account = await db.registerUser(
		'Compact Catalog User',
		'compact-catalog@example.com',
		'correct horse battery'
	);

	const supportedIds = Object.keys(PROVIDER_ENDPOINTS);
	const rawCatalog: Record<string, unknown> = {};
	for (const id of supportedIds) {
		rawCatalog[id] = {
			name: `Supported ${id}`,
			env: [`${id.toUpperCase().replace(/-/g, '_')}_API_KEY`],
			models: {
				[`${id}-flagship`]: {
					name: `${id} Flagship`,
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		};
	}
	for (let i = 1; i <= 135; i++) {
		const id = `unsupported-provider-${i}`;
		rawCatalog[id] = {
			name: `Unsupported Provider ${i}`,
			models: {
				[`disabled-model-${i}`]: {
					name: `Disabled Special ${i}`,
					modalities: { input: ['text'], output: ['text'] }
				},
				'shared-llama-70b': {
					name: 'Shared Llama 70B',
					modalities: { input: ['text'], output: ['text'] }
				}
			}
		};
	}
	// Also add shared-llama-70b to one supported provider to verify mixed supported + disabled search parity.
	(rawCatalog.openrouter as { models: Record<string, unknown> }).models['shared-llama-70b'] = {
		name: 'Shared Llama 70B',
		modalities: { input: ['text'], output: ['text'] }
	};

	const upstreamPayload = JSON.stringify(rawCatalog);
	let upstreamCalls = 0;
	const catalogFetcher: typeof fetch = async (input) => {
		assert.equal(String(input), 'https://models.dev/api.json');
		upstreamCalls += 1;
		return new Response(upstreamPayload, {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	};

	const realStringify = JSON.stringify;
	let stringifyCalls = 0;
	t.mock.method(JSON, 'stringify', (...args: Parameters<typeof JSON.stringify>) => {
		stringifyCalls += 1;
		return realStringify(...args);
	});

	// Cold hit: fetches models.dev once and serializes the compact catalog once.
	const coldResponse = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: catalogFetcher
	} as never);
	assert.equal(coldResponse.status, 200);
	assert.equal(coldResponse.headers.get('cache-control'), 'private, max-age=3600');
	assert.equal(upstreamCalls, 1);
	assert.equal(stringifyCalls, 1);
	const coldText = await coldResponse.text();
	const compact = JSON.parse(coldText) as {
		providers: import('../src/lib/ai-connections.ts').CatalogProvider[];
	};

	const supportedProviders = compact.providers.filter((p) => p.supported);
	const disabledProviders = compact.providers.filter((p) => !p.supported);
	assert.equal(supportedProviders.length, supportedIds.length);
	assert.equal(disabledProviders.length, 135);
	for (const provider of supportedProviders) {
		assert.ok(Array.isArray(provider.models) && provider.models.length >= 1);
	}
	for (const provider of disabledProviders) {
		assert.equal('models' in provider, false, `expected ${provider.id} to omit models array`);
		assert.equal(typeof provider.searchText, 'string');
		assert.ok(provider.searchText!.includes(provider.id));
	}

	// Warm hits: serve pre-serialized JSON string with zero upstream fetches and zero JSON.stringify calls.
	stringifyCalls = 0;
	const warmResponse1 = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: catalogFetcher
	} as never);
	const warmResponse2 = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: catalogFetcher
	} as never);
	assert.equal(upstreamCalls, 1);
	assert.equal(stringifyCalls, 0);
	assert.equal(await warmResponse1.text(), coldText);
	assert.equal(await warmResponse2.text(), coldText);

	// Search parity across full vs compact catalog for AIConnection picker options and searchConnections.
	const full = transformModelCatalog(rawCatalog);
	const fullOptions = buildConnectionOptions(full.providers);
	const compactOptions = buildConnectionOptions(compact.providers);
	for (const query of [
		'',
		'openai',
		'openai-flagship',
		'unsupported provider 42',
		'disabled-model-135',
		'disabled special 77',
		'shared llama 70b',
		'nonexistent-xyz'
	]) {
		assert.deepEqual(
			filterPickerOptions(compactOptions, query, Boolean(query)).map((o) => ({
				id: o.id,
				disabled: o.disabled,
				detail: o.detail
			})),
			filterPickerOptions(fullOptions, query, Boolean(query)).map((o) => ({
				id: o.id,
				disabled: o.disabled,
				detail: o.detail
			})),
			`picker option mismatch for query "${query}"`
		);
		assert.deepEqual(
			searchConnections(compact.providers, query).map((p) => p.id),
			searchConnections(full.providers, query).map((p) => p.id),
			`searchConnections mismatch for query "${query}"`
		);
	}

	// Clearing the server catalog cache forces a fresh fetch and re-serialization.
	resetPublicModelCatalogCache();
	const postResetResponse = await modelsRoute.GET({
		locals: { user: account.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: catalogFetcher
	} as never);
	assert.equal(postResetResponse.status, 200);
	assert.equal(upstreamCalls, 2);
	assert.equal(stringifyCalls, 1);
});

test('GET /api/models, POST /api/ai, and POST /api/recipe-import share ChatGPT reasoning enrichment and publicCatalogCache for Codex and SIWC accounts', async () => {
	ai.resetPublicModelCatalogCache();
	const { seedRecipes } = await import('../src/lib/data.ts');
	const owner = await db.registerUser(
		'Shared Enrichment User',
		'shared-enrichment@example.com',
		'correct horse battery'
	);

	const codexGrant = storage.saveChatGPTAccount({
		userId: owner.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'codex-subject:acct-codex-shared',
		email: 'codex-shared@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'codex-shared-token',
			refreshToken: 'codex-shared-refresh',
			idToken: 'codex-shared-id',
			codexAccountId: 'acct-codex-shared'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	const siwcGrant = storage.saveChatGPTAccount({
		userId: owner.user.id,
		mode: 'local',
		clientId: 'oaiapp_siwc_client',
		subject: 'siwc-subject-shared',
		email: 'siwc-shared@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'siwc-shared-token',
			refreshToken: 'siwc-shared-refresh',
			idToken: 'siwc-shared-id'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	let publicCatalogFetches = 0;
	const nutritionPayload = {
		calories: 410,
		fat: 12,
		saturatedFat: 3,
		sodium: 480,
		carbs: 44,
		fiber: 7,
		sugar: 5,
		protein: 24
	};
	const capturedDraftPayload = {
		title: 'Sheet-Pan Chickpeas',
		description: 'Crispy roasted chickpeas.',
		image: '',
		time: 30,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Mediterranean',
		tags: ['dinner'],
		ingredients: [{ name: 'chickpeas', quantity: 1, unit: 'can' }],
		steps: ['Roast at 425F for 25 minutes.'],
		nutrition: nutritionPayload,
		assumptions: []
	};

	const sharedEventFetch: typeof fetch = async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (url === 'https://models.dev/api.json') {
			publicCatalogFetches += 1;
			return Response.json({
				openai: {
					name: 'OpenAI',
					models: {
						'gpt-5-codex': {
							name: 'GPT-5 Codex',
							reasoning: true,
							reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
							modalities: { input: ['text', 'image'], output: ['text'] }
						},
						'gpt-5': {
							name: 'GPT-5',
							reasoning: true,
							reasoning_options: [{ type: 'effort', values: ['minimal', 'medium', 'high'] }],
							modalities: { input: ['text', 'image'], output: ['text'] }
						}
					}
				}
			});
		}
		if (url.startsWith('https://chatgpt.com/backend-api/codex/models')) {
			return Response.json({
				models: [
					{
						slug: 'gpt-5-codex',
						display_name: 'GPT-5 Codex',
						visibility: 'list',
						supported_reasoning_levels: []
					}
				]
			});
		}
		if (url === 'https://api.openai.com/v1/models') {
			return Response.json({
				models: [
					{
						slug: 'gpt-5',
						display_name: 'GPT-5',
						visibility: 'list',
						supported_reasoning_levels: []
					},
					{
						slug: 'gpt-5-pro-account',
						display_name: 'GPT-5 Pro Account',
						visibility: 'list',
						supported_reasoning_levels: ['low', { effort: 'xhigh' }]
					}
				]
			});
		}
		if (
			url === 'https://chatgpt.com/backend-api/codex/responses' ||
			url === 'https://api.openai.com/v1/responses'
		) {
			const reqBody = JSON.parse(String(init?.body));
			const isCapture = String(reqBody.instructions).includes('assumptions');
			const ssePayload = isCapture ? capturedDraftPayload : nutritionPayload;
			return new Response(
				`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(ssePayload) })}\n\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\n\n`,
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		}
		throw new Error(`Unexpected fetch URL: ${url}`);
	};

	// 1. Codex account: /api/models enriches empty supported_reasoning_levels, then /api/ai and /api/recipe-import accept 'high' without 400.
	const codexModelsRes = await modelsRoute.GET({
		locals: { user: owner.user },
		fetch: sharedEventFetch,
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(codexGrant.id)}`
		)
	} as never);
	assert.equal(codexModelsRes.status, 200);
	const codexModels = await codexModelsRes.json();
	assert.deepEqual(codexModels.providers[0].models[0].reasoning, {
		efforts: ['low', 'medium', 'high'],
		toggle: false
	});

	const codexAiRes = await aiRoute.POST({
		locals: { user: owner.user },
		fetch: sharedEventFetch,
		request: new Request('https://flavorithm.example/api/ai', {
			method: 'POST',
			headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'nutrition',
				provider: 'chatgpt',
				connectionId: codexGrant.id,
				model: 'gpt-5-codex',
				reasoning: { effort: 'high' },
				recipe: seedRecipes[0]
			})
		})
	} as never);
	assert.equal(codexAiRes.status, 200);
	assert.deepEqual(await codexAiRes.json(), nutritionPayload);

	const codexImportRes = await recipeImportRoute.POST(
		{
			locals: { user: owner.user },
			fetch: sharedEventFetch,
			getClientAddress: () => '203.0.113.10',
			request: new Request('https://flavorithm.example/api/recipe-import', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					url: 'https://recipes.example/sheet-pan-chickpeas',
					provider: 'chatgpt',
					connectionId: codexGrant.id,
					model: 'gpt-5-codex',
					reasoning: { effort: 'high' }
				})
			})
		} as never,
		{
			pageFetcher: async () =>
				new Response(
					'<!doctype html><html><body><article><h1>Sheet-Pan Chickpeas</h1><p>Roast 1 can chickpeas at 425F for 25 minutes.</p></article></body></html>',
					{ headers: { 'content-type': 'text/html; charset=utf-8' } }
				)
		}
	);
	assert.equal(codexImportRes.status, 200);

	// 2. SIWC account: accepts both models.dev-enriched ('high' on gpt-5) and account-native ('xhigh' on gpt-5-pro-account) efforts.
	const siwcModelsRes = await modelsRoute.GET({
		locals: { user: owner.user },
		fetch: sharedEventFetch,
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(siwcGrant.id)}`
		)
	} as never);
	assert.equal(siwcModelsRes.status, 200);
	const siwcModels = await siwcModelsRes.json();
	assert.deepEqual(siwcModels.providers[0].models[0].reasoning, {
		efforts: ['minimal', 'medium', 'high'],
		toggle: false
	});
	assert.deepEqual(siwcModels.providers[0].models[1].reasoning, {
		efforts: ['low', 'xhigh'],
		toggle: false
	});

	for (const [modelId, effort] of [
		['gpt-5', 'high'],
		['gpt-5-pro-account', 'xhigh']
	] as const) {
		const siwcAiRes = await aiRoute.POST({
			locals: { user: owner.user },
			fetch: sharedEventFetch,
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'nutrition',
					provider: 'chatgpt',
					connectionId: siwcGrant.id,
					model: modelId,
					reasoning: { effort },
					recipe: seedRecipes[0]
				})
			})
		} as never);
		assert.equal(siwcAiRes.status, 200);
	}

	// Unsupported effort is still rejected with HTTP 400.
	const invalidEffortRes = await aiRoute.POST({
		locals: { user: owner.user },
		fetch: sharedEventFetch,
		request: new Request('https://flavorithm.example/api/ai', {
			method: 'POST',
			headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'nutrition',
				provider: 'chatgpt',
				connectionId: codexGrant.id,
				model: 'gpt-5-codex',
				reasoning: { effort: 'xhigh' },
				recipe: seedRecipes[0]
			})
		})
	} as never);
	assert.equal(invalidEffortRes.status, 400);

	// Base event.fetch reused publicCatalogCache across /api/models, /api/ai, and /api/recipe-import.
	assert.equal(publicCatalogFetches, 1);
});

test('GET /api/models and POST /api/ai share globalThis.fetch across SvelteKit create_fetch wrappers, fail fast on unowned accountId, and isolate caller aborts', async (t) => {
	ai.resetPublicModelCatalogCache();
	t.after(() => ai.resetPublicModelCatalogCache());

	const { seedRecipes } = await import('../src/lib/data.ts');
	const owner = await db.registerUser(
		'Catalog Abort Owner',
		'catalog-abort-owner@example.com',
		'correct horse battery'
	);
	const other = await db.registerUser(
		'Catalog Abort Other',
		'catalog-abort-other@example.com',
		'correct horse battery'
	);
	const ownerGrant = storage.saveChatGPTAccount({
		userId: owner.user.id,
		mode: 'local',
		clientId: 'client-owner',
		subject: 'sub-owner',
		email: 'owner@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'owner-access-token',
			refreshToken: 'owner-refresh-token',
			idToken: 'owner-id-token'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	const otherGrant = storage.saveChatGPTAccount({
		userId: other.user.id,
		mode: 'local',
		clientId: 'client-other',
		subject: 'sub-other',
		email: 'other@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'other-access-token',
			refreshToken: 'other-refresh-token',
			idToken: 'other-id-token'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	// Simulate SvelteKit's create_fetch closure (`server_fetch(input, init)` + `.catch(noop)`).
	const makeSvelteKitEventFetch = (upstream: typeof fetch): typeof fetch => {
		const noop = () => {};
		const server_fetch: typeof fetch = (input, init) => upstream(input, init);
		return ((input, init) => {
			const response = server_fetch(input, init);
			response.catch(noop);
			return response;
		}) as typeof fetch;
	};

	const catalogGate = deferred<Response>();
	let catalogCalls = 0;
	let catalogSignalAborted = false;
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		assert.equal(String(input), 'https://models.dev/api.json');
		catalogCalls += 1;
		init?.signal?.addEventListener('abort', () => {
			catalogSignalAborted = true;
		});
		return catalogGate.promise;
	});

	// 1. Pre-aborted request and unowned ChatGPT accountId fail fast without starting models.dev fetches.
	const preAborted = new AbortController();
	preAborted.abort();
	const preAbortedRes = await modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: makeSvelteKitEventFetch(async () => {
			throw new Error('event.fetch must not be called on pre-aborted /api/models');
		}),
		request: new Request('https://flavorithm.example/api/models', { signal: preAborted.signal })
	} as never);
	assert.equal(preAbortedRes.status, 499);
	assert.deepEqual(await preAbortedRes.json(), {
		error: 'The AI request was cancelled.',
		code: 'request_cancelled'
	});
	assert.equal(catalogCalls, 0);

	const unownedRes = await modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(otherGrant.id)}`
		),
		fetch: makeSvelteKitEventFetch(async () => {
			throw new Error('OpenAI models must not be queried for unowned accountId');
		}),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(otherGrant.id)}`
		)
	} as never);
	assert.equal(unownedRes.status, 404);
	assert.deepEqual(await unownedRes.json(), {
		error: 'ChatGPT account was not found.',
		code: 'chatgpt_account_not_found'
	});
	assert.equal(catalogCalls, 0);

	// 2. Concurrent GET /api/models and GET /api/models?connection=chatgpt with distinct SvelteKit event.fetch
	// closures share one globalThis.fetch catalog request; aborting callers returns 499 without rejecting the shared request.
	const abortPublic = new AbortController();
	const abortChatGPT = new AbortController();
	const openAIModelsGate = deferred<Response>();
	let openAIModelsCalls = 0;
	let openAIModelsSignalAborted = false;

	const abortedPublicCall = modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: makeSvelteKitEventFetch(async (input) => {
			throw new Error(`Public catalog must bypass event.fetch, got ${String(input)}`);
		}),
		request: new Request('https://flavorithm.example/api/models', { signal: abortPublic.signal })
	} as never);

	const makeChatGPTModelsEventFetch = () =>
		makeSvelteKitEventFetch(async (input, init) => {
			assert.equal(String(input), 'https://api.openai.com/v1/models');
			openAIModelsCalls += 1;
			init?.signal?.addEventListener('abort', () => {
				openAIModelsSignalAborted = true;
			});
			return openAIModelsGate.promise;
		});

	const abortedChatGPTCall = modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(ownerGrant.id)}`
		),
		fetch: makeChatGPTModelsEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(ownerGrant.id)}`,
			{ signal: abortChatGPT.signal }
		)
	} as never);

	const survivingChatGPTCall = modelsRoute.GET({
		locals: { user: owner.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(ownerGrant.id)}`
		),
		fetch: makeChatGPTModelsEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(ownerGrant.id)}`
		)
	} as never);

	const survivingPublicCall = modelsRoute.GET({
		locals: { user: other.user },
		url: new URL('https://flavorithm.example/api/models'),
		fetch: makeSvelteKitEventFetch(async (input) => {
			throw new Error(`Public catalog must bypass event.fetch, got ${String(input)}`);
		}),
		request: new Request('https://flavorithm.example/api/models')
	} as never);

	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(catalogCalls, 1);
	assert.equal(openAIModelsCalls, 1);

	abortPublic.abort();
	abortChatGPT.abort();

	const [abortedPublicRes, abortedChatGPTRes] = await Promise.all([
		abortedPublicCall,
		abortedChatGPTCall
	]);
	assert.equal(abortedPublicRes.status, 499);
	assert.deepEqual(await abortedPublicRes.json(), {
		error: 'The AI request was cancelled.',
		code: 'request_cancelled'
	});
	assert.equal(abortedChatGPTRes.status, 499);
	assert.deepEqual(await abortedChatGPTRes.json(), {
		error: 'The AI request was cancelled.',
		code: 'request_cancelled'
	});
	assert.equal(openAIModelsSignalAborted, false);
	assert.equal(catalogSignalAborted, false);

	openAIModelsGate.resolve(
		Response.json({
			models: [
				{
					slug: 'gpt-5',
					display_name: 'GPT-5',
					visibility: 'list',
					input_modalities: ['text', 'image']
				}
			]
		})
	);
	catalogGate.resolve(
		Response.json({
			openai: {
				name: 'OpenAI',
				models: {
					'gpt-5': {
						name: 'GPT-5',
						reasoning: true,
						reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
						modalities: { input: ['text', 'image'], output: ['text'] }
					}
				}
			}
		})
	);

	const [survivingPublicRes, survivingChatGPTRes] = await Promise.all([
		survivingPublicCall,
		survivingChatGPTCall
	]);
	assert.equal(survivingPublicRes.status, 200);
	assert.equal(survivingPublicRes.headers.get('cache-control'), 'private, max-age=3600');
	assert.equal(survivingChatGPTRes.status, 200);
	assert.equal(survivingChatGPTRes.headers.get('cache-control'), 'no-store');
	assert.equal(catalogCalls, 1);
	assert.equal(openAIModelsCalls, 1);

	// 3. Subsequent POST /api/ai with another fresh SvelteKit event.fetch reuses the warm globalThis.fetch catalog entry.
	let providerInferenceCalls = 0;
	const aiRes = await aiRoute.POST({
		locals: { user: owner.user },
		fetch: makeSvelteKitEventFetch(async (input, init) => {
			const url = String(input);
			if (url === 'https://models.dev/api.json') {
				throw new Error('POST /api/ai catalog validation must reuse globalThis.fetch cache');
			}
			assert.equal(url, 'https://api.openai.com/v1/chat/completions');
			providerInferenceCalls += 1;
			assert.equal(JSON.parse(String(init?.body)).reasoning_effort, 'high');
			return Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								calories: 300,
								fat: 10,
								saturatedFat: 2,
								sodium: 350,
								carbs: 40,
								fiber: 6,
								sugar: 4,
								protein: 12
							})
						}
					}
				]
			});
		}),
		request: new Request('https://flavorithm.example/api/ai', {
			method: 'POST',
			headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'nutrition',
				provider: 'openai',
				model: 'gpt-5',
				apiKey: 'sk-test',
				reasoning: { effort: 'high' },
				recipe: seedRecipes[0]
			})
		})
	} as never);
	assert.equal(aiRes.status, 200);
	assert.equal(providerInferenceCalls, 1);
	assert.equal(catalogCalls, 1);
});

test('ChatGPT account catalog cache serves 30 warm reasoning-override requests across /api/ai and /api/recipe-import with 1 /models call, coalesces 5 concurrent callers on abort, isolates users/accounts, and invalidates on credential mutations and refresh=1', async (t) => {
	ai.resetPublicModelCatalogCache();
	const originalGlobalFetch = globalThis.fetch;
	t.after(() => {
		globalThis.fetch = originalGlobalFetch;
		ai.resetPublicModelCatalogCache();
	});

	const user1 = await db.registerUser(
		'Warm Cache Owner',
		'warm-cache-owner@example.com',
		'correct horse battery'
	);
	const user2 = await db.registerUser(
		'Warm Cache Sibling',
		'warm-cache-sibling@example.com',
		'correct horse battery'
	);

	const grant1 = storage.saveChatGPTAccount({
		userId: user1.user.id,
		mode: 'local',
		clientId: 'oaiapp_warm_cache',
		subject: 'subject-warm-1',
		email: 'warm1@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'token-user1-acct1-v1',
			refreshToken: 'refresh-user1-acct1-v1',
			idToken: 'id-user1-acct1-v1'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	const grant2 = storage.saveChatGPTAccount({
		userId: user1.user.id,
		mode: 'local',
		clientId: 'oaiapp_warm_cache_2',
		subject: 'subject-warm-2',
		email: 'warm2@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'token-user1-acct2-v1',
			refreshToken: 'refresh-user1-acct2-v1',
			idToken: 'id-user1-acct2-v1'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	// Even with an identical token string, user2 must never hit user1's cache entry.
	const user2Grant = storage.saveChatGPTAccount({
		userId: user2.user.id,
		mode: 'local',
		clientId: 'oaiapp_warm_cache',
		subject: 'subject-warm-u2',
		email: 'warm-u2@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'token-user1-acct1-v1',
			refreshToken: 'refresh-user2-v1',
			idToken: 'id-user2-v1'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	let modelsCalls = 0;
	let modelsDisplayName = 'GPT-5 Codex v1';
	let modelsGate: ReturnType<typeof deferred<Response>> | null = null;

	const sharedBaseFetch: typeof fetch = async (input, init) => {
		const url = String(input);
		if (url === 'https://models.dev/api.json') {
			return Response.json({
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
			});
		}
		if (url === 'https://api.openai.com/v1/models') {
			modelsCalls += 1;
			if (modelsGate) return modelsGate.promise;
			return Response.json({
				models: [
					{
						slug: 'gpt-5-codex',
						display_name: modelsDisplayName,
						visibility: 'list',
						input_modalities: ['text', 'image']
					}
				]
			});
		}
		if (url === 'https://api.openai.com/v1/responses') {
			const parsed = JSON.parse(String(init?.body));
			assert.deepEqual(parsed.reasoning, { effort: 'high' });
			const isCapture = String(parsed.instructions ?? '').includes('assumptions');
			const ssePayload = isCapture
				? {
						title: 'Quick Lemon Pasta',
						description: 'Bright weeknight pasta.',
						image: '',
						time: 20,
						servings: 2,
						difficulty: 'Easy',
						cuisine: 'Italian',
						tags: ['vegetarian'],
						ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }],
						steps: ['Boil pasta and toss with lemon.'],
						nutrition: {
							calories: 400,
							fat: 9,
							saturatedFat: 2,
							sodium: 300,
							carbs: 65,
							fiber: 4,
							sugar: 3,
							protein: 13
						},
						assumptions: []
					}
				: {
						calories: 320,
						fat: 11,
						saturatedFat: 2,
						sodium: 410,
						carbs: 38,
						fiber: 6,
						sugar: 5,
						protein: 14
					};
			return new Response(
				`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(ssePayload) })}\n\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\n\n`,
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		}
		if (url.endsWith('/oauth/token')) {
			return Response.json({
				access_token: 'token-user1-acct1-forced',
				refresh_token: 'refresh-user1-acct1-forced',
				expires_in: 3600
			});
		}
		if (url.includes('/oauth/revoke') || url.includes('revoke')) {
			return new Response('', { status: 200 });
		}
		throw new Error(`Unexpected upstream URL: ${url}`);
	};
	globalThis.fetch = sharedBaseFetch;

	const makeEventFetch = (): typeof fetch => {
		const noop = () => {};
		const server_fetch: typeof fetch = (input, init) => sharedBaseFetch(input, init);
		return ((input, init) => {
			const response = server_fetch(input, init);
			response.catch(noop);
			return response;
		}) as typeof fetch;
	};
	const { seedRecipes } = await import('../src/lib/data.ts');

	// 1. 30 warm reasoning-override requests across POST /api/ai and POST /api/recipe-import trigger 1 upstream /v1/models call.
	for (let i = 0; i < 15; i += 1) {
		const aiResponse = await aiRoute.POST({
			locals: { user: user1.user },
			fetch: makeEventFetch(),
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'nutrition',
					provider: 'chatgpt',
					connectionId: grant1.id,
					model: 'gpt-5-codex',
					reasoning: { effort: 'high' },
					recipe: seedRecipes[0]
				})
			})
		} as never);
		assert.equal(aiResponse.status, 200);

		const importResponse = await recipeImportRoute.POST(
			{
				locals: { user: user1.user },
				fetch: makeEventFetch(),
				getClientAddress: () => '203.0.113.25',
				request: new Request('https://flavorithm.example/api/recipe-import', {
					method: 'POST',
					headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
					body: JSON.stringify({
						url: `https://recipes.example/lemon-pasta-${i}`,
						provider: 'chatgpt',
						connectionId: grant1.id,
						model: 'gpt-5-codex',
						reasoning: { effort: 'high' }
					})
				})
			} as never,
			{
				pageFetcher: async () =>
					new Response(
						'<!doctype html><html><body><article><h1>Quick Lemon Pasta</h1><p>Boil 200 g spaghetti and toss with lemon.</p></article></body></html>',
						{ headers: { 'content-type': 'text/html; charset=utf-8' } }
					)
			}
		);
		assert.equal(importResponse.status, 200);
	}
	assert.equal(modelsCalls, 1, 'expected 1 upstream /v1/models call across 30 warm requests');

	// 2. 5 concurrent cold requests share 1 upstream /v1/models call; aborting 1 caller returns 499 while 4 siblings return 200.
	ai.resetPublicModelCatalogCache();
	modelsCalls = 0;
	modelsGate = deferred<Response>();
	const controllers = Array.from({ length: 5 }, () => new AbortController());
	const concurrentCalls = controllers.map((controller) =>
		modelsRoute.GET({
			locals: { user: user1.user },
			url: new URL(
				`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
			),
			fetch: makeEventFetch(),
			request: new Request(
				`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`,
				{ signal: controller.signal }
			)
		} as never)
	);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(modelsCalls, 1);

	controllers[0]!.abort();
	const abortedRes = await concurrentCalls[0]!;
	assert.equal(abortedRes.status, 499);

	modelsGate.resolve(
		Response.json({
			models: [
				{
					slug: 'gpt-5-codex',
					display_name: modelsDisplayName,
					visibility: 'list',
					input_modalities: ['text', 'image']
				}
			]
		})
	);
	modelsGate = null;

	const siblingResponses = await Promise.all(concurrentCalls.slice(1));
	for (const res of siblingResponses) {
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('cache-control'), 'no-store');
	}
	assert.equal(modelsCalls, 1);

	// 3. Distinct accounts and distinct users never share cached catalogs.
	const acct2Res = await modelsRoute.GET({
		locals: { user: user1.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant2.id)}`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant2.id)}`
		)
	} as never);
	assert.equal(acct2Res.status, 200);
	assert.equal(modelsCalls, 2);

	const user2Res = await modelsRoute.GET({
		locals: { user: user2.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(user2Grant.id)}`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(user2Grant.id)}`
		)
	} as never);
	assert.equal(user2Res.status, 200);
	assert.equal(modelsCalls, 3);

	// 4. refresh=1 bypasses and replaces warm cache while preserving Cache-Control: no-store.
	modelsDisplayName = 'GPT-5 Codex Refreshed';
	const refreshRes = await modelsRoute.GET({
		locals: { user: user1.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}&refresh=1`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}&refresh=1`
		)
	} as never);
	assert.equal(refreshRes.status, 200);
	assert.equal(refreshRes.headers.get('cache-control'), 'no-store');
	assert.equal(modelsCalls, 4);
	const refreshBody = await refreshRes.json();
	assert.equal(refreshBody.providers[0].models[0].name, 'GPT-5 Codex Refreshed');

	const warmReplacedRes = await modelsRoute.GET({
		locals: { user: user1.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
		)
	} as never);
	assert.equal(modelsCalls, 4, 'warm read after refresh=1 must use the replaced cache entry');
	assert.equal(warmReplacedRes.headers.get('cache-control'), 'no-store');
	assert.equal((await warmReplacedRes.json()).providers[0].models[0].name, 'GPT-5 Codex Refreshed');

	// 5. Credential mutations (persistRefreshedChatGPTCredentials, saveChatGPTAccount, clearTerminalChatGPTCredentials, disconnectChatGPTAccount, deleteUserAccount) evict immediately.
	assert.equal(
		storage.claimChatGPTRefreshLease(user1.user.id, grant1.id, 'lease-1', Date.now() + 30_000),
		true
	);
	assert.equal(
		storage.persistRefreshedChatGPTCredentials({
			userId: user1.user.id,
			accountId: grant1.id,
			leaseToken: 'lease-1',
			scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
			credentials: {
				accessToken: 'token-user1-acct1-v2',
				refreshToken: 'refresh-user1-acct1-v2',
				idToken: 'id-user1-acct1-v2'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		}),
		true
	);
	storage.releaseChatGPTRefreshLease(user1.user.id, grant1.id, 'lease-1');

	await modelsRoute.GET({
		locals: { user: user1.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
		)
	} as never);
	assert.equal(modelsCalls, 5, 'persistRefreshedChatGPTCredentials must invalidate cached catalog');

	// Re-saving same account credentials (even with identical token text) evicts cached entry via saveChatGPTAccount.
	storage.saveChatGPTAccount({
		userId: user1.user.id,
		accountId: grant1.id,
		mode: 'local',
		clientId: 'oaiapp_warm_cache',
		subject: 'subject-warm-1',
		email: 'warm1@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'token-user1-acct1-v2',
			refreshToken: 'refresh-user1-acct1-v2',
			idToken: 'id-user1-acct1-v2'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	await modelsRoute.GET({
		locals: { user: user1.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant1.id)}`
		)
	} as never);
	assert.equal(modelsCalls, 6, 'saveChatGPTAccount must evict cached catalog');

	// Terminal credential clear on grant2 evicts grant2's cached entry; re-saving grant2 with original token must refetch.
	assert.equal(
		chatgptOAuth.clearTerminalChatGPTCredentials(user1.user.id, grant2.id, 'invalid_grant'),
		true
	);
	storage.saveChatGPTAccount({
		userId: user1.user.id,
		accountId: grant2.id,
		mode: 'local',
		clientId: 'oaiapp_warm_cache_2',
		subject: 'subject-warm-2',
		email: 'warm2@example.com',
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'token-user1-acct2-v1',
			refreshToken: 'refresh-user1-acct2-v1',
			idToken: 'id-user1-acct2-v1'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	await modelsRoute.GET({
		locals: { user: user1.user },
		url: new URL(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant2.id)}`
		),
		fetch: makeEventFetch(),
		request: new Request(
			`https://flavorithm.example/api/models?connection=chatgpt&accountId=${encodeURIComponent(grant2.id)}`
		)
	} as never);
	assert.equal(modelsCalls, 7);

	// disconnectChatGPTAccount evicts grant2's cached catalog.
	await chatgptOAuth.disconnectChatGPTAccount(user1.user.id, grant2.id);

	// deleteUserAccount evicts user2's cached catalog.
	await db.deleteUserAccount(user2.user.id, 'correct horse battery');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const db = await import('../src/lib/server/db.ts');
const storage = await import('../src/lib/server/oauth-storage.ts');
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

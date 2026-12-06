import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const backend = await import('../src/lib/server/db.ts');
const aiRoute = await import('../src/routes/api/ai/+server.ts');

const nutrition = {
	calories: 420,
	fat: 14,
	saturatedFat: 4,
	sodium: 520,
	carbs: 48,
	fiber: 8,
	sugar: 7,
	protein: 22
};

const generatedRecipe = {
	title: 'Herbed Chickpea Skillet',
	description: 'A quick skillet dinner.',
	image: '',
	time: 25,
	servings: 2,
	difficulty: 'Easy',
	cuisine: 'Mediterranean',
	tags: ['vegetarian'],
	ingredients: [{ name: 'chickpeas', quantity: 1, unit: 'can' }],
	steps: ['Warm the chickpeas with herbs and olive oil.'],
	nutrition
};

const modelCatalog = {
	openai: {
		name: 'OpenAI',
		models: {
			'gpt-4.1-mini': {
				name: 'GPT-4.1 mini',
				modalities: { input: ['text', 'image'], output: ['text'] }
			},
			'o3-mini': {
				name: 'o3-mini',
				reasoning: true,
				reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
				modalities: { input: ['text'], output: ['text'] }
			}
		}
	}
};

function makeAIEvent(
	user: unknown,
	body: unknown,
	fetchImpl: typeof fetch,
	options: { rawBody?: string; signal?: AbortSignal; clientAddress?: string } = {}
) {
	return {
		request: new Request('https://flavorithm.example/api/ai', {
			method: 'POST',
			headers: {
				origin: 'https://flavorithm.example',
				'content-type': 'application/json'
			},
			body: options.rawBody ?? JSON.stringify(body),
			signal: options.signal
		}),
		locals: { user },
		fetch: fetchImpl,
		getClientAddress: () => options.clientAddress ?? '198.51.100.25'
	};
}

test('valid max-bound appStateSchema records trigger zero 400 errors across AI actions', async () => {
	const account = await backend.registerUser(
		'Max State Chef',
		'max-state-ai@example.com',
		'a secure max state password'
	);
	const maxPantry = Array.from({ length: 1_000 }, (_, i) => ({
		id: `pantry-item-${i}`,
		name: `${`Ingredient ${i} `.padEnd(200, 'x')}`,
		quantity: 1_000_000,
		unit: 'g'.repeat(40),
		category: 'Produce '.padEnd(100, 'c'),
		expires: '2027-12-31'.padEnd(50, ' ')
	}));
	const maxRecipe = {
		id: 'recipe-max-1',
		title: 'T'.repeat(200),
		description: 'D'.repeat(10_000),
		image: '',
		time: 100_000,
		servings: 10_000,
		difficulty: 'M'.repeat(80),
		cuisine: 'C'.repeat(100),
		tags: Array.from({ length: 100 }, (_, i) => `t${i}`.padEnd(100, 'z')),
		ingredients: Array.from({ length: 120 }, (_, i) => ({
			name: `ing-${i}`.padEnd(200, 'a'),
			quantity: 1_000_000,
			unit: 'u'.repeat(40)
		})),
		steps: Array.from({ length: 80 }, () => 'S'.repeat(8_000)),
		nutrition: {
			calories: 1_000_000,
			fat: 1_000_000,
			saturatedFat: 1_000_000,
			sodium: 1_000_000,
			carbs: 1_000_000,
			fiber: 1_000_000,
			sugar: 1_000_000,
			protein: 1_000_000
		},
		rating: 5,
		saved: true,
		hidden: false,
		nutritionStale: true,
		importNotes: Array.from({ length: 30 }, () => 'N'.repeat(300)),
		provenance: 'ai-generated' as const
	};
	const manualRecipe = {
		id: 'recipe-manual-1',
		title: 'Handwritten Herb Pasta',
		description: 'Typed directly in the recipe editor.',
		image: '',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['pasta'],
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }],
		steps: ['Boil pasta and toss with herbs and olive oil.'],
		nutrition,
		rating: 5,
		saved: true,
		hidden: false,
		provenance: 'manual' as const
	};
	const state = {
		pantry: maxPantry,
		recipes: [maxRecipe, manualRecipe],
		meals: [],
		shopping: [],
		preferences: {
			diet: 'vegetarian',
			allergies: 'peanuts, '.repeat(250).slice(0, 2_000),
			maxTime: 100_000,
			complexity: 'Moderate'.padEnd(100, ' '),
			cuisines: Array.from({ length: 8 }, (_, i) => `Cuisine ${i}`.padEnd(80, 'c')),
			theme: 'nosh'.padEnd(100, ' '),
			dark: true,
			onboardingStatus: 'completed' as const,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			ratings: { 'recipe-max-1': 5, 'recipe-manual-1': 5 }
		}
	};
	const validated = backend.validateAppState(state);
	assert.ok(validated);
	const mockFetch: typeof fetch = async (input) => {
		if (String(input) === 'https://models.dev/api.json') return Response.json(modelCatalog);
		return Response.json({
			choices: [
				{
					finish_reason: 'stop',
					message: {
						content: JSON.stringify({
							recipes: [generatedRecipe],
							ingredients: [{ name: 'Lemon', quantity: 2, unit: 'whole', category: 'Produce' }],
							...nutrition,
							reply: 'Ready to help.',
							commands: []
						})
					}
				}
			]
		});
	};

	const generateRes = await aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'generate',
				provider: validated.preferences.provider,
				model: validated.preferences.model,
				apiKey: 'tab-memory-key',
				pantry: validated.pantry,
				preferences: validated.preferences,
				recipes: validated.recipes.slice(0, 30)
			},
			mockFetch
		) as never
	);
	assert.equal(generateRes.status, 200);

	const nutritionRes = await aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'nutrition',
				provider: validated.preferences.provider,
				model: validated.preferences.model,
				apiKey: 'tab-memory-key',
				recipe: validated.recipes[0]
			},
			mockFetch
		) as never
	);
	assert.equal(nutritionRes.status, 200);

	const chatContext = JSON.stringify({
		...validated,
		today: '2026-11-21',
		page: 'discover'
	});
	assert.ok(
		chatContext.length > 500_000,
		'serialized max kitchen context exceeds previous 500 KB cap'
	);
	const chatRes = await aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'chat',
				provider: validated.preferences.provider,
				model: validated.preferences.model,
				apiKey: 'tab-memory-key',
				messages: [{ role: 'user', content: 'Review my recipe.' }],
				context: chatContext
			},
			mockFetch
		) as never
	);
	assert.equal(chatRes.status, 200);
});

test('/api/ai consumes rate-limit quota only after local validation and returns Retry-After on 429', async () => {
	const account = await backend.registerUser(
		'Quota Guard Chef',
		'quota-guard-ai@example.com',
		'a secure quota guard password'
	);
	let upstreamCalls = 0;
	const mockFetch: typeof fetch = async (input) => {
		if (String(input) === 'https://models.dev/api.json') return Response.json(modelCatalog);
		upstreamCalls += 1;
		return Response.json({
			choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(nutrition) } }]
		});
	};

	const invalidPayloads: Array<{ rawBody?: string; body?: unknown; expectedStatus: number }> = [
		{ rawBody: '{invalid-json', expectedStatus: 400 },
		{ body: { action: 'unknown' }, expectedStatus: 400 },
		{
			body: { action: 'generate', provider: 'openai', model: 'gpt-4.1-mini' },
			expectedStatus: 400
		},
		{
			body: {
				action: 'nutrition',
				provider: 'chatgpt',
				model: 'gpt-4.1',
				connectionId: 'missing',
				recipe: generatedRecipe
			},
			expectedStatus: 404
		},
		{
			body: {
				action: 'vision',
				provider: 'azure',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				image: 'data:image/png;base64,aGVsbG8='
			},
			expectedStatus: 400
		},
		{
			body: {
				action: 'vision',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				image: 'data:text/plain;base64,aGVsbG8='
			},
			expectedStatus: 400
		},
		{
			body: {
				action: 'import',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				url: 'https://evil.example/recipe'
			},
			expectedStatus: 400
		},
		{
			body: {
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				url: 'https://127.0.0.1/private-recipe'
			},
			expectedStatus: 400
		},
		{
			body: {
				action: 'nutrition',
				provider: 'openai',
				model: 'o3-mini',
				apiKey: 'secret-key',
				reasoning: { enabled: false, effort: 'high' },
				recipe: generatedRecipe
			},
			expectedStatus: 400
		}
	];

	// Send 40 locally invalid requests (exceeding the 30/hr cap if counted prematurely).
	for (let i = 0; i < 40; i++) {
		const item = invalidPayloads[i % invalidPayloads.length];
		const res = await aiRoute.POST(
			makeAIEvent(account.user, item.body ?? {}, mockFetch, { rawBody: item.rawBody }) as never
		);
		assert.equal(res.status, item.expectedStatus);
	}
	assert.equal(upstreamCalls, 0);

	// All 30 hourly AI slots remain available for valid requests.
	for (let i = 0; i < 30; i++) {
		const res = await aiRoute.POST(
			makeAIEvent(
				account.user,
				{
					action: 'nutrition',
					provider: 'openai',
					model: 'gpt-4.1-mini',
					apiKey: 'secret-key',
					recipe: generatedRecipe
				},
				mockFetch
			) as never
		);
		assert.equal(res.status, 200, `valid request ${i + 1} should succeed`);
	}
	assert.equal(upstreamCalls, 30);

	// The 31st valid request hits the local rate limit with Retry-After and wait time.
	const limited = await aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'nutrition',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				recipe: generatedRecipe
			},
			mockFetch
		) as never
	);
	assert.equal(limited.status, 429);
	const retryAfterHeader = limited.headers.get('retry-after');
	assert.ok(retryAfterHeader && Number(retryAfterHeader) > 0);
	const limitedBody = (await limited.json()) as { error: string };
	assert.match(limitedBody.error, /Try again in \d+ (?:minute|minutes|second|seconds)/);
	assert.equal(upstreamCalls, 30);
});

test('/api/ai propagates upstream 429 Retry-After headers and returns 499 on cancelled requests', async () => {
	const account = await backend.registerUser(
		'Upstream Status Chef',
		'upstream-status-ai@example.com',
		'a secure upstream status password'
	);

	const upstream429 = await aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'nutrition',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				recipe: generatedRecipe
			},
			async () =>
				new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
					status: 429,
					headers: { 'content-type': 'application/json', 'retry-after': '45' }
				})
		) as never
	);
	assert.equal(upstream429.status, 429);
	assert.equal(upstream429.headers.get('retry-after'), '45');
	const body429 = (await upstream429.json()) as { error: string; code?: string };
	assert.match(body429.error, /45 seconds/);
	assert.equal(body429.code, 'rate_limited');

	const controller = new AbortController();
	let started!: () => void;
	const inFlight = new Promise<void>((resolve) => (started = resolve));
	const pending = aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'nutrition',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'secret-key',
				recipe: generatedRecipe
			},
			async (_input, init) =>
				new Promise((_resolve, reject) => {
					started();
					init?.signal?.addEventListener(
						'abort',
						() => reject(new DOMException('Aborted', 'AbortError')),
						{ once: true }
					);
				}),
			{ signal: controller.signal }
		) as never
	);
	await inFlight;
	controller.abort();
	const cancelled = await pending;
	assert.equal(cancelled.status, 499);
	const cancelledBody = (await cancelled.json()) as { error: string; code?: string };
	assert.equal(cancelledBody.code, 'request_cancelled');
});

test('/api/ai validates payloads before refreshing expired ChatGPT OAuth tokens, and ApiError/auth routes preserve codes and Retry-After', async () => {
	const oauthStorage = await import('../src/lib/server/oauth-storage.ts');
	const authRoute = await import('../src/routes/api/auth/+server.ts');

	const account = await backend.registerUser(
		'Validation Order Chef',
		'validation-order-ai@example.com',
		'a secure validation order password'
	);
	const expiredGrant = oauthStorage.saveChatGPTAccount({
		userId: account.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'expired-subject:acct',
		email: 'expired@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'expired-access-token',
			refreshToken: 'refresh-token-must-not-run',
			idToken: 'id-token',
			codexAccountId: 'acct-1'
		},
		expiresAt: Date.now() - 60_000,
		earliestRefreshAt: 0
	});

	let fetchCalls = 0;
	const invalidExpiredRes = await aiRoute.POST(
		makeAIEvent(
			account.user,
			{
				action: 'nutrition',
				usePersonalAI: true,
				provider: 'chatgpt',
				connectionId: expiredGrant.id,
				model: 'gpt-5-codex'
				// Missing required `recipe` field
			},
			async () => {
				fetchCalls += 1;
				throw new Error('OAuth refresh or upstream fetch must not run for invalid payloads');
			}
		) as never
	);
	assert.equal(invalidExpiredRes.status, 400);
	assert.equal(fetchCalls, 0);

	// ApiError string-code constructor path serializes `code` via errorResponse and /api/ai
	const codedError = new backend.ApiError(409, 'Confirm replace first.', 'confirm_replace');
	assert.equal(codedError.code, 'confirm_replace');
	const codedResponse = backend.errorResponse(codedError);
	assert.equal(codedResponse.status, 409);
	assert.equal(codedResponse.headers.get('retry-after'), null);
	assert.deepEqual(await codedResponse.json(), {
		error: 'Confirm replace first.',
		code: 'confirm_replace'
	});

	// /api/auth rate limiting propagates Retry-After header via errorResponse
	const rateLimitedIp = '203.0.113.199';
	for (let i = 0; i < 10; i++) {
		const res = await authRoute.POST({
			request: new Request('https://flavorithm.example/api/auth', {
				method: 'POST',
				headers: {
					origin: 'https://flavorithm.example',
					'content-type': 'application/json'
				},
				body: JSON.stringify({
					action: 'login',
					email: 'nobody@example.com',
					password: 'wrong-password-long-enough'
				})
			}),
			locals: { user: null, authMode: 'local' },
			cookies: {
				set() {},
				get() {
					return undefined;
				},
				delete() {}
			},
			getClientAddress: () => rateLimitedIp
		} as never);
		assert.equal(res.status, 401);
	}
	const authLimited = await authRoute.POST({
		request: new Request('https://flavorithm.example/api/auth', {
			method: 'POST',
			headers: {
				origin: 'https://flavorithm.example',
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				action: 'login',
				email: 'nobody@example.com',
				password: 'wrong-password-long-enough'
			})
		}),
		locals: { user: null, authMode: 'local' },
		cookies: {
			set() {},
			get() {
				return undefined;
			},
			delete() {}
		},
		getClientAddress: () => rateLimitedIp
	} as never);
	assert.equal(authLimited.status, 429);
	const authRetryAfter = authLimited.headers.get('retry-after');
	assert.ok(authRetryAfter && Number(authRetryAfter) > 0);
	const authLimitedBody = (await authLimited.json()) as { error: string };
	assert.match(authLimitedBody.error, /Try again in \d+ (?:minute|minutes|second|seconds)/);
});

test('/api/ai consumes quota once before token refresh/catalog fetches, maps provider credential errors to 409, and enforces FLAVORITHM_HOST_AI_SHARED=true gating', async (t) => {
	const oauthStorage = await import('../src/lib/server/oauth-storage.ts');
	const hostAI = await import('../src/lib/server/host-ai.ts');

	// 1. Unauthenticated /api/ai returns 401 session_expired; signed-in provider 401s map to 409.
	const unauthRes = await aiRoute.POST(
		makeAIEvent(null, { action: 'search', prompt: 'soup' }, fetch) as never
	);
	assert.equal(unauthRes.status, 401);
	assert.deepEqual(await unauthRes.json(), {
		error: 'Authentication required',
		code: 'session_expired'
	});

	const chef = await backend.registerUser(
		'Contract Chef',
		'contract-chef-ai@example.com',
		'a secure contract chef password'
	);
	const apiKeyAuthRes = await aiRoute.POST(
		makeAIEvent(
			chef.user,
			{
				action: 'nutrition',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'bad-key',
				recipe: generatedRecipe
			},
			async () =>
				new Response(JSON.stringify({ error: { message: 'Incorrect API key' } }), {
					status: 401,
					headers: { 'content-type': 'application/json' }
				})
		) as never
	);
	assert.equal(apiKeyAuthRes.status, 409);
	const apiKeyAuthBody = (await apiKeyAuthRes.json()) as { error: string; code?: string };
	assert.equal(apiKeyAuthBody.code, 'provider_auth');

	// 2. Mid-TTL revoked ChatGPT token refresh retry in withChatGPTConnection consumes quota only once.
	const retryUser = await backend.registerUser(
		'Retry Quota Chef',
		'retry-quota-ai@example.com',
		'a secure retry quota password'
	);
	const grant = oauthStorage.saveChatGPTAccount({
		userId: retryUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'retry-quota-subject:acct',
		email: 'retry-quota@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'revoked-mid-ttl-token',
			refreshToken: 'valid-refresh-token',
			idToken: 'id-token',
			codexAccountId: 'acct-retry'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	t.mock.method(globalThis, 'fetch', async () =>
		Response.json({
			access_token: 'fresh-rotated-token',
			refresh_token: 'fresh-refresh-token',
			expires_in: 3600
		})
	);
	let chatgptCalls = 0;
	const retriedOk = await aiRoute.POST(
		makeAIEvent(
			retryUser.user,
			{
				action: 'nutrition',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: grant.id,
				recipe: generatedRecipe
			},
			async () => {
				chatgptCalls += 1;
				if (chatgptCalls === 1) {
					return Response.json({ error: { message: 'Token revoked' } }, { status: 401 });
				}
				const sse =
					`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(nutrition) })}\r\n\r\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
					'data: [DONE]\r\n\r\n';
				return new Response(sse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				});
			}
		) as never
	);
	assert.equal(retriedOk.status, 200);
	assert.equal(chatgptCalls, 2);

	// Because the retried request consumed only 1 slot (not 2), 29 slots remain (including catalog-checked requests).
	for (let i = 0; i < 29; i++) {
		const res = await aiRoute.POST(
			makeAIEvent(
				retryUser.user,
				{
					action: 'nutrition',
					provider: 'openai',
					model: 'o3-mini',
					apiKey: 'secret-key',
					reasoning: { effort: 'extreme' },
					recipe: generatedRecipe
				},
				async () => Response.json(modelCatalog)
			) as never
		);
		assert.equal(res.status, 400);
	}
	const quotaExhausted = await aiRoute.POST(
		makeAIEvent(
			retryUser.user,
			{
				action: 'nutrition',
				provider: 'openai',
				model: 'o3-mini',
				apiKey: 'secret-key',
				reasoning: { effort: 'extreme' },
				recipe: generatedRecipe
			},
			async () => {
				throw new Error('Catalog fetch must not run once hourly quota is exhausted');
			}
		) as never
	);
	assert.equal(quotaExhausted.status, 429);

	// 3. Host AI default-off gate: without FLAVORITHM_HOST_AI_SHARED=true, non-admin users never receive host credentials.
	const admin = await backend.registerUser(
		'Gate Admin',
		'gate-admin-ai@example.com',
		'a secure gate admin password'
	);
	const member = await backend.registerUser(
		'Gate Member',
		'gate-member-ai@example.com',
		'a secure gate member password'
	);
	const prevAdminId = process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	const prevShared = process.env.FLAVORITHM_HOST_AI_SHARED;
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	delete process.env.FLAVORITHM_HOST_AI_SHARED;
	try {
		const hostGrant = oauthStorage.saveChatGPTAccount({
			userId: admin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'gate-admin-subject:acct',
			email: 'gate-admin-ai@example.com',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'admin-private-host-token',
				refreshToken: 'admin-private-refresh',
				idToken: 'admin-id',
				codexAccountId: 'acct-gate-admin'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		hostAI.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');

		assert.ok(hostAI.getHostAIFor(admin.user.id), 'admin can access own configured Host AI');
		assert.equal(
			hostAI.getHostAIFor(member.user.id),
			null,
			'non-admin member must not receive Host AI without FLAVORITHM_HOST_AI_SHARED=true'
		);

		let upstreamHostCalls = 0;
		for (const memberPayload of [
			{
				action: 'nutrition',
				usePersonalAI: false,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: hostAI.HOST_CONNECTION_ID,
				recipe: generatedRecipe
			},
			{
				action: 'nutrition',
				recipe: generatedRecipe
			}
		]) {
			const res = await aiRoute.POST(
				makeAIEvent(member.user, memberPayload, async () => {
					upstreamHostCalls += 1;
					return new Response();
				}) as never
			);
			assert.equal(res.status, 400);
		}
		assert.equal(upstreamHostCalls, 0);

		process.env.FLAVORITHM_HOST_AI_SHARED = 'false';
		assert.equal(hostAI.getHostAIFor(member.user.id), null);

		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
		assert.equal(hostAI.getHostAIFor(member.user.id)?.accountId, hostGrant.id);
	} finally {
		hostAI.configureHostAI(admin.user.id);
		if (prevAdminId === undefined) delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		else process.env.FLAVORITHM_HOST_ADMIN_USER_ID = prevAdminId;
		if (prevShared === undefined) delete process.env.FLAVORITHM_HOST_AI_SHARED;
		else process.env.FLAVORITHM_HOST_AI_SHARED = prevShared;
	}
});

test('/api/ai parses AIRequestSchema and parseDataImage once across personal, Host AI, and 401 retry paths', async (t) => {
	const ai = await import('../src/lib/server/ai.ts');
	const oauthStorage = await import('../src/lib/server/oauth-storage.ts');
	const hostAI = await import('../src/lib/server/host-ai.ts');

	const admin = await backend.registerUser(
		'Single Pass Admin',
		'single-pass-admin@example.com',
		'a secure single pass admin password'
	);
	const user = await backend.registerUser(
		'Single Pass Chef',
		'single-pass-chef@example.com',
		'a secure single pass chef password'
	);

	const schemaSpy = t.mock.method(ai.AIRequestSchema, 'safeParse');
	const imageSpy = t.mock.method(ai.aiValidation, 'parseDataImage');

	const capturedDraft = {
		...generatedRecipe,
		image: '',
		assumptions: []
	};

	// 1. Personal API-key vision and capture requests each parse schema once and image once.
	const personalVisionRes = await aiRoute.POST(
		makeAIEvent(
			user.user,
			{
				action: 'vision',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'personal-openai-key',
				image: 'data:image/png;base64,aGVsbG8='
			},
			async () =>
				Response.json({
					choices: [
						{
							finish_reason: 'stop',
							message: {
								content: JSON.stringify({
									ingredients: [{ name: 'Garlic', quantity: 3, unit: 'each', category: 'Produce' }]
								})
							}
						}
					]
				})
		) as never
	);
	assert.equal(personalVisionRes.status, 200);
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	schemaSpy.mock.resetCalls();
	imageSpy.mock.resetCalls();

	const personalCaptureRes = await aiRoute.POST(
		makeAIEvent(
			user.user,
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'personal-openai-key',
				image: 'data:image/jpeg;base64,aGVsbG8='
			},
			async () =>
				Response.json({
					choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(capturedDraft) } }]
				})
		) as never
	);
	assert.equal(personalCaptureRes.status, 200);
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	// 2. Missing ChatGPT account returns 404 before payload/image validation.
	schemaSpy.mock.resetCalls();
	imageSpy.mock.resetCalls();

	const missingAccountRes = await aiRoute.POST(
		makeAIEvent(
			user.user,
			{
				action: 'vision',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: 'missing-chatgpt-account',
				image: 'data:image/png;base64,not-valid-base64'
			},
			async () => {
				throw new Error('upstream fetch must not run for missing account');
			}
		) as never
	);
	assert.equal(missingAccountRes.status, 404);
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 0);

	// 3. Host AI fallback parses schema once and image once, strips personal fields, trims host.model, and checks signal cancellation.
	const prevAdminId = process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	const prevShared = process.env.FLAVORITHM_HOST_AI_SHARED;
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
	try {
		const hostGrant = oauthStorage.saveChatGPTAccount({
			userId: admin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'single-pass-host-subject:acct',
			email: 'single-pass-admin@example.com',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'host-single-pass-token',
				refreshToken: 'host-single-pass-refresh',
				idToken: 'host-single-pass-id',
				codexAccountId: 'acct-host-single-pass'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		hostAI.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');
		// Simulate untrimmed legacy model row in SQLite to verify Host AI trims host.model without a second schema parse.
		backend
			.getDatabase()
			.prepare('UPDATE host_ai SET model = ? WHERE id = 1')
			.run('  gpt-5-codex  ');

		schemaSpy.mock.resetCalls();
		imageSpy.mock.resetCalls();

		let observedHostPayload: Record<string, unknown> | undefined;
		const hostCaptureRes = await aiRoute.POST(
			makeAIEvent(
				user.user,
				{
					action: 'capture',
					usePersonalAI: false,
					provider: 'anthropic',
					model: 'claude-sonnet-4-6',
					apiKey: '   ',
					reasoning: { enabled: false, effort: 'high' },
					image: 'data:image/webp;base64,aGVsbG8='
				},
				async (_input, init) => {
					observedHostPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
					const sse =
						`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(capturedDraft) })}\r\n\r\n` +
						`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
						'data: [DONE]\r\n\r\n';
					return new Response(sse, {
						status: 200,
						headers: { 'content-type': 'text/event-stream' }
					});
				}
			) as never
		);
		assert.equal(hostCaptureRes.status, 200);
		assert.equal(schemaSpy.mock.callCount(), 1);
		assert.equal(imageSpy.mock.callCount(), 1);
		assert.equal(observedHostPayload?.model, 'gpt-5-codex');
		assert.equal(observedHostPayload?.reasoning, undefined);

		// Aborting right before the Host AI override check returns 499 without validating images or consuming quota.
		schemaSpy.mock.resetCalls();
		imageSpy.mock.resetCalls();
		const hostAbortController = new AbortController();
		const baseEvent = makeAIEvent(
			user.user,
			{
				action: 'vision',
				usePersonalAI: false,
				image: 'data:image/png;base64,aGVsbG8='
			},
			async () => {
				throw new Error('upstream must not run on cancelled Host AI request');
			},
			{ signal: hostAbortController.signal }
		);
		let signalReads = 0;
		const proxiedRequest = new Proxy(baseEvent.request, {
			get(target, prop, receiver) {
				if (prop === 'signal') {
					signalReads += 1;
					// Reads: 1 = route entry, 2 = readLimitedBody chunk loop, 3 = parseAIRequest, 4 = Host AI override check
					if (signalReads === 4) {
						hostAbortController.abort();
					}
					return target.signal;
				}
				const value = Reflect.get(target, prop, target);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
		const hostCancelledRes = await aiRoute.POST({
			...baseEvent,
			request: proxiedRequest
		} as never);
		assert.equal(hostCancelledRes.status, 499);
		assert.equal((await hostCancelledRes.json()).code, 'request_cancelled');
		assert.equal(schemaSpy.mock.callCount(), 1);
		assert.equal(imageSpy.mock.callCount(), 0);
	} finally {
		hostAI.configureHostAI(admin.user.id);
		if (prevAdminId === undefined) delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		else process.env.FLAVORITHM_HOST_ADMIN_USER_ID = prevAdminId;
		if (prevShared === undefined) delete process.env.FLAVORITHM_HOST_AI_SHARED;
		else process.env.FLAVORITHM_HOST_AI_SHARED = prevShared;
	}

	// 4. Mid-TTL 401 ChatGPT retry parses schema and image once, preserves reasoning across retries, and re-checks AbortSignal (499).
	const personalGrant = oauthStorage.saveChatGPTAccount({
		userId: user.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'single-pass-personal-subject:acct',
		email: 'single-pass-chef@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'stale-personal-token-1',
			refreshToken: 'personal-refresh-token-1',
			idToken: 'personal-id-token-1',
			codexAccountId: 'acct-personal-single-pass'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	t.mock.method(globalThis, 'fetch', async () =>
		Response.json({
			access_token: 'rotated-personal-token-2',
			refresh_token: 'personal-refresh-token-2',
			expires_in: 3600
		})
	);

	schemaSpy.mock.resetCalls();
	imageSpy.mock.resetCalls();

	const observedReasoningEfforts: Array<unknown> = [];
	let upstreamAttempts = 0;
	const retryVisionRes = await aiRoute.POST(
		makeAIEvent(
			user.user,
			{
				action: 'vision',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: personalGrant.id,
				reasoning: { effort: 'high' },
				image: 'data:image/png;base64,aGVsbG8='
			},
			async (input, init) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url === 'https://models.dev/api.json') return Response.json({});
				if (new URL(url).pathname.endsWith('/models')) {
					return Response.json({
						models: [
							{
								slug: 'gpt-5-codex',
								display_name: 'GPT-5 Codex',
								visibility: 'list',
								input_modalities: ['text', 'image'],
								supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }]
							}
						]
					});
				}
				upstreamAttempts += 1;
				const parsedBody = JSON.parse(String(init?.body)) as { reasoning?: { effort?: string } };
				observedReasoningEfforts.push(parsedBody.reasoning?.effort);
				if (upstreamAttempts === 1) {
					return Response.json({ error: { message: 'Mid-TTL token revoked' } }, { status: 401 });
				}
				const sse =
					`data: ${JSON.stringify({
						type: 'response.output_text.delta',
						delta: JSON.stringify({
							ingredients: [{ name: 'Basil', quantity: 1, unit: 'bunch', category: 'Produce' }]
						})
					})}\r\n\r\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
					'data: [DONE]\r\n\r\n';
				return new Response(sse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				});
			}
		) as never
	);
	assert.equal(retryVisionRes.status, 200);
	assert.equal(upstreamAttempts, 2);
	assert.deepEqual(observedReasoningEfforts, ['high', 'high']);
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	// Aborting during the OAuth refresh after a 401 causes the retry runAIRequest entry check to return 499 immediately.
	const abortRetryGrant = oauthStorage.saveChatGPTAccount({
		userId: user.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'single-pass-abort-retry:acct',
		email: 'single-pass-abort@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'stale-abort-token',
			refreshToken: 'abort-refresh-token',
			idToken: 'abort-id-token',
			codexAccountId: 'acct-abort-retry'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	const retryAbortController = new AbortController();
	t.mock.method(globalThis, 'fetch', async () => {
		retryAbortController.abort();
		return Response.json({
			access_token: 'rotated-after-abort-token',
			refresh_token: 'rotated-after-abort-refresh',
			expires_in: 3600
		});
	});

	schemaSpy.mock.resetCalls();
	imageSpy.mock.resetCalls();
	let abortRetryUpstreamCalls = 0;
	const abortedRetryRes = await aiRoute.POST(
		makeAIEvent(
			user.user,
			{
				action: 'vision',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: abortRetryGrant.id,
				image: 'data:image/png;base64,aGVsbG8='
			},
			async () => {
				abortRetryUpstreamCalls += 1;
				return Response.json({ error: { message: 'Mid-TTL token revoked' } }, { status: 401 });
			},
			{ signal: retryAbortController.signal }
		) as never
	);
	assert.equal(abortedRetryRes.status, 499);
	assert.equal((await abortedRetryRes.json()).code, 'request_cancelled');
	assert.equal(abortRetryUpstreamCalls, 1, 'second upstream attempt must not start after abort');
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);
});

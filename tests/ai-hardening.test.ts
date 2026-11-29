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

test('capture with url + pasted text preserves pre-quota SSRF URL validation and 499 cancellation safeguards', async () => {
	const user = await backend.registerUser(
		'Capture Safeguard Chef',
		'capture-safeguard-ai@example.com',
		'a secure capture safeguard password'
	);
	let upstreamCalls = 0;

	// 35 invalid/private URL capture requests with fallback text must all return 400 without consuming the 30/hr ai-user quota.
	for (let i = 0; i < 35; i += 1) {
		const badUrlRes = await aiRoute.POST(
			makeAIEvent(
				user.user,
				{
					action: 'capture',
					provider: 'openai',
					model: 'gpt-4.1-mini',
					apiKey: 'sk-test',
					url: 'https://127.0.0.1/private-recipe',
					prompt: '2 cups flour\n1 tsp salt\nBake until golden.'
				},
				async () => {
					upstreamCalls += 1;
					return new Response();
				}
			) as never
		);
		assert.equal(badUrlRes.status, 400);
	}
	assert.equal(upstreamCalls, 0);

	// Aborted capture with valid URL + pasted text returns 499 request_cancelled without calling upstream AI.
	const abortController = new AbortController();
	abortController.abort();
	const cancelledRes = await aiRoute.POST(
		makeAIEvent(
			user.user,
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'sk-test',
				url: 'https://www.seriouseats.com/classic-pancakes',
				prompt: '2 cups flour\n1 tsp salt\nCook on griddle.'
			},
			async () => {
				upstreamCalls += 1;
				return new Response();
			},
			{ signal: abortController.signal }
		) as never
	);
	assert.equal(cancelledRes.status, 499);
	assert.equal(((await cancelledRes.json()) as { code?: string }).code, 'request_cancelled');
	assert.equal(upstreamCalls, 0);
});

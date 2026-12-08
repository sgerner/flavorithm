import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as identityHeadersMod from '../src/lib/identity-headers.ts';
process.env.FLAVORITHM_DB_PATH = ':memory:';
const db = await import('../src/lib/server/db.ts');
const storage = await import('../src/lib/server/oauth-storage.ts');
const host = await import('../src/lib/server/host-ai.ts');

test('only the explicitly configured host admin can share an encrypted Codex grant', async () => {
	const admin = await db.registerUser('Admin', 'host-admin@example.com', 'correct horse battery');
	const other = await db.registerUser('Other', 'host-other@example.com', 'correct horse battery');
	assert.equal(host.isHostAdmin(admin.user.id), false);
	assert.throws(() => host.configureHostAI(admin.user.id), /administrator/);
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	assert.throws(() => host.configureHostAI(other.user.id), /administrator/);
	const grant = storage.saveChatGPTAccount({
		userId: admin.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'subject',
		email: 'private@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'secret',
			refreshToken: 'refresh',
			idToken: 'identity',
			codexAccountId: 'account'
		},
		expiresAt: Date.now() + 3600000,
		earliestRefreshAt: 0
	});
	const third = await db.registerUser('Third', 'host-third@example.com', 'correct horse battery');
	const otherGrant = storage.saveChatGPTAccount({
		userId: third.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'other-subject',
		email: 'other-private@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'other-secret',
			refreshToken: 'other-refresh',
			idToken: 'other-identity',
			codexAccountId: 'other-account'
		},
		expiresAt: Date.now() + 3600000,
		earliestRefreshAt: 0
	});
	assert.throws(() => host.configureHostAI(other.user.id, grant.id, 'model'), /administrator/);
	assert.throws(() => host.configureHostAI(admin.user.id, grant.id), /model/);
	assert.throws(
		() => host.configureHostAI(admin.user.id, otherGrant.id, 'model'),
		/Connect a Codex device-code account first/
	);
	assert.throws(
		() => host.configureHostAI(admin.user.id, host.HOST_CONNECTION_ID, 'model'),
		/Connect a Codex device-code account first/
	);
	host.configureHostAI(admin.user.id, `  ${grant.id}  `, 'model');
	assert.deepEqual(host.getHostAI(), {
		userId: admin.user.id,
		accountId: grant.id,
		model: 'model'
	});
	assert.equal(storage.listStoredChatGPTAccounts(other.user.id).length, 0);
	const route = await import('../src/routes/api/connections/chatgpt/+server.ts');
	const event = {
		locals: { user: other.user },
		url: new URL('https://flavorithm.example/api/connections/chatgpt'),
		getClientAddress: () => '127.0.0.1'
	};
	const unshared = await (await route.GET(event as any)).json();
	assert.equal(
		unshared.host,
		null,
		'other users do not see the host connection unless sharing is on'
	);
	assert.ok(!unshared.accounts.some((a: { id: string }) => a.id === host.HOST_CONNECTION_ID));
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
	const response = await route.GET(event as any);
	const publicState = await response.json();
	delete process.env.FLAVORITHM_HOST_AI_SHARED;
	assert.equal(publicState.hostAdmin, false);
	assert.deepEqual(publicState.host, { model: 'model' });
	assert.deepEqual(publicState.accounts, [
		{ id: 'host-chatgpt', label: 'Host ChatGPT connection', connected: true, planEnabled: true }
	]);
	assert.equal(JSON.stringify(publicState).includes('private@example.com'), false);
	const denied = await route.POST({
		...event,
		request: new Request(event.url, {
			method: 'POST',
			headers: { origin: event.url.origin, 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'host' })
		})
	} as any);
	assert.equal(denied.status, 403);
	assert.ok(host.getHostAI());
	assert.ok(host.getHostAIFor(admin.user.id), 'the host admin always uses the host connection');
	assert.equal(host.getHostAIFor('someone-else'), null, 'sharing is off by default');
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
	assert.ok(host.getHostAIFor('someone-else'), 'sharing requires explicit opt-in');
	delete process.env.FLAVORITHM_HOST_AI_SHARED;

	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = other.user.id;
	assert.equal(host.getHostAI(), null);
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	storage.clearChatGPTCredentials(admin.user.id, grant.id);
	assert.equal(host.getHostAI(), null);
	host.configureHostAI(admin.user.id);
	assert.equal(host.getHostAI(), null);
	delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
});

test('Host AI retains credentials on transient, bare-401, and non-terminal 401 errors, clears under lease on terminal refresh codes, and never leaks admin details', async (t) => {
	const admin = await db.registerUser(
		'Host Admin',
		'admin-secret@example.com',
		'correct horse battery'
	);
	const member = await db.registerUser(
		'Household Member',
		'member@example.com',
		'correct horse battery'
	);
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
	try {
		const grant = storage.saveChatGPTAccount({
			userId: admin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'admin-subject:codex-secret-acct',
			email: 'admin-secret@example.com',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'admin-stale-access-secret',
				refreshToken: 'admin-refresh-secret',
				idToken: 'admin-id-secret',
				codexAccountId: 'codex-secret-acct'
			},
			expiresAt: now + 3600_000,
			earliestRefreshAt: 0
		});
		host.configureHostAI(admin.user.id, grant.id, 'codex-shared-model');

		const aiRoute = await import('../src/routes/api/ai/+server.ts');
		const modelsRoute = await import('../src/routes/api/models/+server.ts');
		const oauth = await import('../src/lib/server/chatgpt-oauth.ts');
		const { defaultPreferences } = await import('../src/lib/data.ts');

		// Transient refresh outage returns 502 without clearing admin credentials and arms a per-account cooldown.
		let tokenPosts = 0;
		t.mock.method(globalThis, 'fetch', async () => {
			tokenPosts += 1;
			return new Response('outage', { status: 503 });
		});
		const transient = await aiRoute.POST({
			locals: { user: member.user },
			fetch: async () => Response.json({ error: { message: 'Revoked' } }, { status: 401 }),
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'generate',
					provider: 'chatgpt',
					model: 'codex-shared-model',
					connectionId: host.HOST_CONNECTION_ID,
					preferences: defaultPreferences
				})
			})
		} as any);
		assert.equal(transient.status, 502);
		assert.equal(tokenPosts, 1);
		assert.ok(host.getHostAI(), 'transient refresh errors keep Host AI credentials intact');

		// Immediate follow-up during the 502 cooldown returns 503 without hammering the token endpoint.
		const coolingDown = await aiRoute.POST({
			locals: { user: member.user },
			fetch: async () => Response.json({ error: { message: 'Revoked' } }, { status: 401 }),
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'generate',
					provider: 'chatgpt',
					model: 'codex-shared-model',
					connectionId: host.HOST_CONNECTION_ID,
					preferences: defaultPreferences
				})
			})
		} as any);
		assert.equal(coolingDown.status, 503);
		assert.equal((await coolingDown.json()).code, 'chatgpt_refresh_not_ready');
		assert.equal(tokenPosts, 1);
		assert.ok(host.getHostAI());

		// Bare 401 from token endpoint maps to 502 chatgpt_refresh_failed and retains Host AI credentials.
		now += oauth.REFRESH_FAILURE_COOLDOWN_MS + 1;
		t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 401 }));
		const bare401Refresh = await aiRoute.POST({
			locals: { user: member.user },
			fetch: async () => Response.json({ error: { message: 'Revoked' } }, { status: 401 }),
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'generate',
					provider: 'chatgpt',
					model: 'codex-shared-model',
					connectionId: host.HOST_CONNECTION_ID,
					preferences: defaultPreferences
				})
			})
		} as any);
		assert.equal(bare401Refresh.status, 502);
		assert.equal((await bare401Refresh.json()).code, 'chatgpt_refresh_failed');
		assert.ok(host.getHostAI(), 'bare 401 from token endpoint must not wipe Host AI credentials');

		// Non-terminal upstream 401 after refresh returns 503 host_ai_unavailable without wiping Host AI credentials.
		now += oauth.REFRESH_FAILURE_COOLDOWN_MS + 1;
		t.mock.method(globalThis, 'fetch', async () =>
			Response.json({
				access_token: 'admin-rotated-access-secret',
				refresh_token: 'admin-rotated-refresh-secret',
				expires_in: 3600
			})
		);
		const upstream401 = await modelsRoute.GET({
			locals: { user: member.user },
			fetch: async (input: any) =>
				String(input) === 'https://models.dev/api.json'
					? Response.json({})
					: Response.json({ error: { message: 'Upstream proxy 401' } }, { status: 401 }),
			url: new URL(
				`https://flavorithm.example/api/models?connection=chatgpt&accountId=${host.HOST_CONNECTION_ID}`
			)
		} as any);
		assert.equal(upstream401.status, 503);
		assert.equal((await upstream401.json()).code, 'host_ai_unavailable');
		assert.ok(host.getHostAI(), 'non-terminal upstream 401 must not wipe Host AI credentials');

		// Terminal refresh error clears admin credentialEnvelope under lease and returns 503 host_ai_unavailable.
		t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ error: { code: 'invalid_grant' } }, { status: 400 })
		);
		const failed = await aiRoute.POST({
			locals: { user: member.user },
			fetch: async () => Response.json({ error: { message: 'Revoked' } }, { status: 401 }),
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'generate',
					provider: 'chatgpt',
					model: 'codex-shared-model',
					connectionId: host.HOST_CONNECTION_ID,
					preferences: defaultPreferences
				})
			})
		} as any);
		assert.equal(failed.status, 503);
		const payload = await failed.json();
		assert.equal(payload.code, 'host_ai_unavailable');
		const serialized = JSON.stringify(payload);
		assert.equal(serialized.includes('admin-secret@example.com'), false);
		assert.equal(serialized.includes('admin-stale-access-secret'), false);
		assert.equal(serialized.includes('admin-rotated-access-secret'), false);
		assert.equal(serialized.includes(grant.id), false);
		assert.equal(host.getHostAI(), null);
		assert.equal(storage.getChatGPTAccount(admin.user.id, grant.id)?.credentialEnvelope, null);
	} finally {
		host.configureHostAI(admin.user.id);
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
		delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	}
});

test('host AI acts as an overridable default, strips incompatible personal reasoning, and leaves search independent', async () => {
	const admin = await db.registerUser(
		'Host Admin 2',
		'host-admin-2@example.com',
		'correct horse battery'
	);
	const member = await db.registerUser(
		'Member 2',
		'host-member-2@example.com',
		'correct horse battery'
	);
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';

	const hostGrant = storage.saveChatGPTAccount({
		userId: admin.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'host-subject:host-codex-acct',
		email: 'host-private@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'host-access-token',
			refreshToken: 'host-refresh-token',
			idToken: 'host-id-token',
			codexAccountId: 'host-codex-acct'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');

	const personalGrant = storage.saveChatGPTAccount({
		userId: member.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'member-subject:member-codex-acct',
		email: 'member@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'member-access-token',
			refreshToken: 'member-refresh-token',
			idToken: 'member-id-token',
			codexAccountId: 'member-codex-acct'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	const aiRoute = await import('../src/routes/api/ai/+server.ts');
	const { defaultPreferences } = await import('../src/lib/data.ts');

	const nutrition = {
		calories: 380,
		fat: 12,
		saturatedFat: 2,
		sodium: 410,
		carbs: 52,
		fiber: 7,
		sugar: 5,
		protein: 16
	};
	const draftRecipe = {
		title: 'Herbed Lentil Bowl',
		description: 'Warm lentils with herbs.',
		image: '',
		time: 25,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Mediterranean',
		tags: ['vegetarian'],
		ingredients: [{ name: 'lentils', quantity: 1, unit: 'cup' }],
		steps: ['Simmer lentils until tender.'],
		nutrition
	};

	const observedCalls: Array<{
		url: string;
		auth: string | null;
		accountId: string | null;
		body: any;
	}> = [];

	const makeFetcher = (responsePayload: unknown): typeof fetch =>
		(async (input: any, init: any) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
			observedCalls.push({
				url,
				auth: headers.get('authorization'),
				accountId: headers.get('chatgpt-account-id'),
				body: parsedBody
			});

			if (url.startsWith('https://chatgpt.com/')) {
				if (new URL(url).pathname.endsWith('/models')) {
					return Response.json({
						models: [
							{
								slug: 'gpt-5-codex',
								display_name: 'GPT-5 Codex',
								visibility: 'list',
								input_modalities: ['text', 'image'],
								supported_reasoning_levels: [{ effort: 'medium' }]
							},
							{
								slug: 'gpt-5-personal',
								display_name: 'GPT-5 Personal',
								visibility: 'list',
								input_modalities: ['text', 'image'],
								supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }]
							}
						]
					});
				}
				return new Response(
					'data: ' +
						JSON.stringify({
							type: 'response.completed',
							response: {
								status: 'completed',
								output: [
									{ content: [{ type: 'output_text', text: JSON.stringify(responsePayload) }] }
								]
							}
						}) +
						'\n\n',
					{ headers: { 'content-type': 'text/event-stream' } }
				);
			}

			if (url === 'https://api.openai.com/v1/chat/completions') {
				return Response.json({
					choices: [{ message: { content: JSON.stringify(responsePayload) } }]
				});
			}

			if (url.startsWith('https://api.search.brave.com/')) {
				return Response.json({
					web: {
						results: [
							{
								title: 'Lentil Soup Recipe',
								url: 'https://recipes.example/lentil-soup',
								description: 'Classic lentil soup.'
							}
						]
					}
				});
			}

			throw new Error(`Unexpected fetch URL: ${url}`);
		}) as typeof fetch;

	const postAI = (body: unknown, fetcher: typeof fetch) =>
		aiRoute.POST({
			locals: { user: member.user },
			fetch: fetcher,
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: {
					origin: 'https://flavorithm.example',
					'content-type': 'application/json'
				},
				body: JSON.stringify(body)
			})
		} as any);

	const incompatibleReasoning = {
		enabled: true,
		budgetTokens: 4096,
		effort: 'xhigh'
	};

	// 1. Default Host AI routes generate, capture, nutrition, vision, and chat while stripping incompatible personal reasoning.
	const genRes = await postAI(
		{
			action: 'generate',
			provider: 'anthropic',
			model: 'claude-sonnet-4',
			reasoning: incompatibleReasoning,
			pantry: [{ id: 'p1', name: 'lentils', quantity: 1, unit: 'cup', category: 'Grains' }],
			preferences: { ...defaultPreferences, provider: 'anthropic', model: 'claude-sonnet-4' }
		},
		makeFetcher({ recipes: [draftRecipe] })
	);
	assert.equal(genRes.status, 200);
	const genCall = observedCalls.at(-1)!;
	assert.equal(genCall.accountId, 'host-codex-acct');
	assert.equal(genCall.auth, 'Bearer host-access-token');
	assert.equal(genCall.body.model, 'gpt-5-codex');
	assert.equal(genCall.body.reasoning, undefined);

	const captureRes = await postAI(
		{
			action: 'capture',
			usePersonalAI: false,
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: 'host-chatgpt',
			reasoning: incompatibleReasoning,
			prompt: '1 cup lentils, simmer 25 minutes.'
		},
		makeFetcher({ ...draftRecipe, assumptions: [] })
	);
	assert.equal(captureRes.status, 200);
	assert.equal(observedCalls.at(-1)!.accountId, 'host-codex-acct');
	assert.equal(observedCalls.at(-1)!.body.reasoning, undefined);

	const nutritionRes = await postAI(
		{
			action: 'nutrition',
			reasoning: incompatibleReasoning,
			recipe: { id: 'r1', ...draftRecipe }
		},
		makeFetcher(nutrition)
	);
	assert.equal(nutritionRes.status, 200);
	assert.equal(observedCalls.at(-1)!.accountId, 'host-codex-acct');
	assert.equal(observedCalls.at(-1)!.body.reasoning, undefined);

	const visionRes = await postAI(
		{
			action: 'vision',
			reasoning: incompatibleReasoning,
			image:
				'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
		},
		makeFetcher({
			ingredients: [{ name: 'lentils', quantity: 1, unit: 'cup', category: 'Pantry' }]
		})
	);
	assert.equal(visionRes.status, 200);
	assert.equal(observedCalls.at(-1)!.accountId, 'host-codex-acct');
	assert.equal(observedCalls.at(-1)!.body.reasoning, undefined);

	const chatContext = JSON.stringify({
		recipes: [],
		meals: [],
		pantry: [],
		shopping: [],
		today: '2026-10-23'
	});

	const chatRes = await postAI(
		{
			action: 'chat',
			reasoning: incompatibleReasoning,
			messages: [{ role: 'user', content: 'What can I cook tonight?' }],
			context: chatContext
		},
		makeFetcher({ reply: 'Try a warm herbed lentil bowl.', commands: [] })
	);
	assert.equal(chatRes.status, 200);
	assert.equal(observedCalls.at(-1)!.accountId, 'host-codex-acct');
	assert.equal(observedCalls.at(-1)!.body.reasoning, undefined);

	// 2. Online recipe search remains independent of Host AI routing.
	process.env.BRAVE_SEARCH_API_KEY = 'brave-test-key';
	try {
		const searchRes = await postAI({ action: 'search', prompt: 'lentil soup' }, makeFetcher({}));
		assert.equal(searchRes.status, 200);
		assert.match(observedCalls.at(-1)!.url, /^https:\/\/api\.search\.brave\.com\//);
	} finally {
		delete process.env.BRAVE_SEARCH_API_KEY;
	}

	// 3. Personal override with personal API key routes to personal provider, never Host AI.
	const personalKeyRes = await postAI(
		{
			action: 'chat',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'sk-personal-override',
			messages: [{ role: 'user', content: 'Suggest a quick salad.' }],
			context: chatContext
		},
		makeFetcher({ reply: 'Cucumber herb salad.', commands: [] })
	);
	assert.equal(personalKeyRes.status, 200);
	const keyCall = observedCalls.at(-1)!;
	assert.equal(keyCall.url, 'https://api.openai.com/v1/chat/completions');
	assert.equal(keyCall.auth, 'Bearer sk-personal-override');
	assert.equal(keyCall.accountId, null);
	assert.equal(keyCall.body.model, 'gpt-4.1-mini');

	// 4. Personal override with personal ChatGPT subscription resolves member.user.id (not host.userId) and keeps valid personal reasoning.
	const personalChatGPTRes = await postAI(
		{
			action: 'chat',
			usePersonalAI: true,
			provider: 'chatgpt',
			connectionId: personalGrant.id,
			model: 'gpt-5-personal',
			reasoning: { effort: 'high' },
			messages: [{ role: 'user', content: 'Suggest dinner.' }],
			context: chatContext
		},
		makeFetcher({ reply: 'Personal Codex response.', commands: [] })
	);
	assert.equal(personalChatGPTRes.status, 200);
	const personalChatGPTCall = observedCalls.at(-1)!;
	assert.equal(personalChatGPTCall.accountId, 'member-codex-acct');
	assert.equal(personalChatGPTCall.auth, 'Bearer member-access-token');
	assert.equal(personalChatGPTCall.body.model, 'gpt-5-personal');
	assert.deepEqual(personalChatGPTCall.body.reasoning, { effort: 'high' });

	// 5. Personal override rejects host-chatgpt connectionId with HTTP 400 (never routing to Host AI and never returning 404).
	const invalidOverrideRes = await postAI(
		{
			action: 'chat',
			usePersonalAI: true,
			provider: 'chatgpt',
			connectionId: 'host-chatgpt',
			model: 'gpt-5-codex',
			messages: [{ role: 'user', content: 'Hello' }]
		},
		makeFetcher({})
	);
	assert.equal(invalidOverrideRes.status, 400);

	host.configureHostAI(admin.user.id);
	delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	delete process.env.FLAVORITHM_HOST_AI_SHARED;
});

test('personal preferences survive Host AI cycles, never persist host-chatgpt, and avoid 404s when Host AI stops', async () => {
	const admin = await db.registerUser(
		'Host Admin 3',
		'host-admin-3@example.com',
		'correct horse battery'
	);
	const cook = await db.registerUser('Cook 3', 'host-cook-3@example.com', 'correct horse battery');
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';

	const hostGrant = storage.saveChatGPTAccount({
		userId: admin.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'host3:acct3',
		email: 'admin3@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'host3-access',
			refreshToken: 'host3-refresh',
			idToken: 'host3-id',
			codexAccountId: 'acct3'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	const { defaultPreferences } = await import('../src/lib/data.ts');
	const initial = db.getState(cook.user)!;
	const savedPersonalPreferences = {
		...defaultPreferences,
		provider: 'anthropic',
		model: 'claude-sonnet-4',
		chatgptAccountId: 'personal-chatgpt-id',
		usePersonalAI: true,
		reasoning: {
			enabled: true,
			budgetTokens: 4096,
			effort: 'high'
		}
	};

	db.saveState(
		cook.user,
		{ ...initial, preferences: savedPersonalPreferences },
		{ ifMatch: db.getStateEtag(cook.user), ifNoneMatch: null }
	);

	// Enabling and disabling Host AI leaves saved personal preferences untouched.
	host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');
	const duringHost = db.getState(cook.user)!;
	assert.equal(duringHost.preferences.provider, 'anthropic');
	assert.equal(duringHost.preferences.model, 'claude-sonnet-4');
	assert.equal(duringHost.preferences.chatgptAccountId, 'personal-chatgpt-id');
	assert.equal(duringHost.preferences.usePersonalAI, true);
	assert.deepEqual(duringHost.preferences.reasoning, savedPersonalPreferences.reasoning);

	// Even if a stale client payload attempts to save chatgptAccountId: 'host-chatgpt', user_preferences never stores it.
	db.saveState(
		cook.user,
		{
			...duringHost,
			preferences: {
				...duringHost.preferences,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				chatgptAccountId: 'host-chatgpt'
			}
		},
		{ ifMatch: db.getStateEtag(cook.user), ifNoneMatch: null }
	);
	const rawRow = db
		.getDatabase()
		.prepare('SELECT preferences_json FROM user_preferences WHERE user_id = ?')
		.get(cook.user.id) as { preferences_json: string };
	assert.equal(rawRow.preferences_json.includes('host-chatgpt'), false);
	const sanitizedSaved = db.getState(cook.user)!;
	assert.equal(sanitizedSaved.preferences.chatgptAccountId, undefined);
	assert.equal(sanitizedSaved.preferences.model, '');

	// Legacy SQLite row containing host-chatgpt is sanitized on read while keeping saved reasoning intact.
	db.getDatabase()
		.prepare('UPDATE user_preferences SET preferences_json = ? WHERE user_id = ?')
		.run(
			JSON.stringify({
				...defaultPreferences,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				chatgptAccountId: 'host-chatgpt',
				reasoning: { effort: 'high' }
			}),
			cook.user.id
		);

	// Stop Host AI and verify zero HTTP 404s for host-chatgpt on /api/models and /api/ai.
	host.configureHostAI(admin.user.id);
	assert.equal(host.getHostAI(), null);

	const afterHostStop = db.getState(cook.user)!;
	assert.equal(afterHostStop.preferences.chatgptAccountId, undefined);
	assert.equal(afterHostStop.preferences.model, '');
	assert.deepEqual(afterHostStop.preferences.reasoning, { effort: 'high' });

	const modelsRoute = await import('../src/routes/api/models/+server.ts');
	const aiRoute = await import('../src/routes/api/ai/+server.ts');

	const staleHostModelsRes = await modelsRoute.GET({
		locals: { user: cook.user },
		fetch,
		url: new URL('https://flavorithm.example/api/models?connection=chatgpt&accountId=host-chatgpt')
	} as any);
	assert.equal(staleHostModelsRes.status, 200);
	assert.deepEqual(await staleHostModelsRes.json(), {
		providers: [{ id: 'chatgpt', name: 'ChatGPT plan', models: [] }]
	});

	const staleHostAiRes = await aiRoute.POST({
		locals: { user: cook.user },
		fetch,
		request: new Request('https://flavorithm.example/api/ai', {
			method: 'POST',
			headers: {
				origin: 'https://flavorithm.example',
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				action: 'chat',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: 'host-chatgpt',
				messages: [{ role: 'user', content: 'Hello' }]
			})
		})
	} as any);
	assert.equal(staleHostAiRes.status, 400);
	assert.notEqual(staleHostAiRes.status, 404);

	// Genuinely non-existent personal account IDs still return HTTP 404.
	const unownedModelsRes = await modelsRoute.GET({
		locals: { user: cook.user },
		fetch,
		url: new URL('https://flavorithm.example/api/models?connection=chatgpt&accountId=not-owned')
	} as any);
	assert.equal(unownedModelsRes.status, 404);

	const unownedAiRes = await aiRoute.POST({
		locals: { user: cook.user },
		fetch,
		request: new Request('https://flavorithm.example/api/ai', {
			method: 'POST',
			headers: {
				origin: 'https://flavorithm.example',
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				action: 'chat',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5',
				connectionId: 'not-owned',
				messages: [{ role: 'user', content: 'Hello' }]
			})
		})
	} as any);
	assert.equal(unownedAiRes.status, 404);

	delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	delete process.env.FLAVORITHM_HOST_AI_SHARED;
});

test('client workflow account derivation and kitchen state sanitization preserve personal AI preferences and usePersonalAI override', async () => {
	const { createNewUserState, defaultPreferences } = await import('../src/lib/data.ts');
	const {
		consumeHostAIDefaultNotice,
		entitledChatGPTAccountId,
		hasSavedPersonalAIConfig,
		resolveChatGPTAccount,
		shouldNotifyHostAIDefault
	} = await import('../src/lib/client-workflows.ts');
	const { sanitizeKitchenState } = await import('../src/lib/guest-storage.ts');

	// 1. resolveChatGPTAccount leaves personal provider, model, account, and reasoning intact when Host AI is active.
	const personalPrefs = {
		...defaultPreferences,
		provider: 'anthropic',
		model: 'claude-sonnet-4',
		chatgptAccountId: 'acct-personal',
		reasoning: { enabled: true, budgetTokens: 4096 }
	};
	const hostSummary = {
		host: { model: 'gpt-5-codex' },
		accounts: [
			{ id: 'host-chatgpt', label: 'Host', connected: true, planEnabled: true },
			{ id: 'acct-personal', label: 'Personal Plus', connected: true, planEnabled: true }
		]
	};
	assert.equal(resolveChatGPTAccount(personalPrefs, hostSummary.accounts)?.id, 'acct-personal');
	assert.equal(personalPrefs.provider, 'anthropic');
	assert.equal(personalPrefs.model, 'claude-sonnet-4');
	assert.equal(personalPrefs.chatgptAccountId, 'acct-personal');
	assert.deepEqual(personalPrefs.reasoning, { enabled: true, budgetTokens: 4096 });

	// 2. resolveChatGPTAccount never returns host-chatgpt when only host-chatgpt is present, without mutating preferences.
	const legacyPrefs = {
		...defaultPreferences,
		provider: 'chatgpt',
		model: 'gpt-5-codex',
		chatgptAccountId: 'host-chatgpt',
		reasoning: { effort: 'high' }
	};
	assert.equal(
		resolveChatGPTAccount(legacyPrefs, [
			{ id: 'host-chatgpt', connected: true, planEnabled: true }
		]),
		undefined
	);
	assert.equal(legacyPrefs.chatgptAccountId, 'host-chatgpt');

	// 3. entitledChatGPTAccountId skips account catalog queries while Host AI is active by default, unlocks on usePersonalAI, and never returns host-chatgpt.
	assert.equal(
		entitledChatGPTAccountId(
			{ provider: 'chatgpt', chatgptAccountId: 'acct-personal' },
			hostSummary.accounts,
			hostSummary.host
		),
		null
	);
	assert.equal(
		entitledChatGPTAccountId(
			{ provider: 'chatgpt', chatgptAccountId: 'acct-personal', usePersonalAI: true },
			hostSummary.accounts,
			hostSummary.host
		),
		'acct-personal'
	);
	assert.equal(
		entitledChatGPTAccountId(
			{ provider: 'chatgpt', chatgptAccountId: undefined, usePersonalAI: true },
			hostSummary.accounts,
			hostSummary.host
		),
		'acct-personal'
	);
	assert.equal(
		entitledChatGPTAccountId(
			{ provider: 'chatgpt', chatgptAccountId: 'host-chatgpt', usePersonalAI: true },
			hostSummary.accounts,
			hostSummary.host
		),
		null
	);

	// 4. sanitizeKitchenState preserves usePersonalAI across sync staging/adoption and strips legacy host-chatgpt.
	const overrideState = createNewUserState();
	overrideState.preferences = {
		...defaultPreferences,
		provider: 'anthropic',
		model: 'claude-sonnet-4',
		usePersonalAI: true,
		reasoning: { enabled: true, budgetTokens: 4096 }
	};
	const sanitizedOverride = sanitizeKitchenState(overrideState);
	assert.equal(sanitizedOverride.preferences.usePersonalAI, true);
	assert.equal(sanitizedOverride.preferences.provider, 'anthropic');
	assert.equal(sanitizedOverride.preferences.model, 'claude-sonnet-4');
	assert.deepEqual(sanitizedOverride.preferences.reasoning, { enabled: true, budgetTokens: 4096 });

	const explicitHostChoiceState = structuredClone(overrideState);
	explicitHostChoiceState.preferences.usePersonalAI = false;
	const sanitizedExplicitHost = sanitizeKitchenState(explicitHostChoiceState);
	assert.equal(sanitizedExplicitHost.preferences.usePersonalAI, false);

	const legacyHostState = createNewUserState();
	legacyHostState.preferences = {
		...defaultPreferences,
		provider: 'chatgpt',
		model: 'gpt-5-codex',
		chatgptAccountId: 'host-chatgpt',
		reasoning: { effort: 'medium' }
	};
	const sanitizedLegacy = sanitizeKitchenState(legacyHostState);
	assert.equal(sanitizedLegacy.preferences.chatgptAccountId, undefined);
	assert.equal(sanitizedLegacy.preferences.model, '');
	assert.deepEqual(sanitizedLegacy.preferences.reasoning, { effort: 'medium' });

	// 5. Existing users with saved personal AI settings and undefined usePersonalAI get a one-time notice; untouched starter defaults and sanitized host-only state do not.
	assert.equal(hasSavedPersonalAIConfig(defaultPreferences, hostSummary), false);
	assert.equal(
		hasSavedPersonalAIConfig(
			{ ...defaultPreferences, provider: 'chatgpt', model: '' },
			{ host: { model: 'gpt-5-codex' }, accounts: [hostSummary.accounts[0]] }
		),
		false
	);
	assert.equal(hasSavedPersonalAIConfig(personalPrefs, hostSummary), true);
	assert.equal(shouldNotifyHostAIDefault(defaultPreferences, hostSummary), false);
	assert.equal(shouldNotifyHostAIDefault(personalPrefs, hostSummary), true);
	assert.equal(
		shouldNotifyHostAIDefault({ ...personalPrefs, usePersonalAI: true }, hostSummary),
		false
	);
	assert.equal(
		shouldNotifyHostAIDefault({ ...personalPrefs, usePersonalAI: false }, hostSummary),
		false
	);
	assert.equal(shouldNotifyHostAIDefault(personalPrefs, { host: null, accounts: [] }), false);

	const store = new Map<string, string>();
	const memoryStorage = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value)
	};
	assert.equal(
		consumeHostAIDefaultNotice({
			userId: 'user-existing-1',
			storage: memoryStorage,
			preferences: personalPrefs,
			chatGPT: hostSummary
		}),
		true
	);
	assert.equal(store.get('flavorithm-host-ai-notice:user-existing-1:v1'), '1');
	assert.equal(
		consumeHostAIDefaultNotice({
			userId: 'user-existing-1',
			storage: memoryStorage,
			preferences: personalPrefs,
			chatGPT: hostSummary
		}),
		false
	);
});

test('cross-user OAuth ownership negative tests and zero host-identifier leakage in response bodies', async () => {
	const admin = await db.registerUser(
		'Host Admin LeakCheck',
		'host-admin-leak@example.com',
		'correct horse battery'
	);
	const alice = await db.registerUser(
		'Alice Personal',
		'alice-personal@example.com',
		'correct horse battery'
	);
	const bob = await db.registerUser(
		'Bob OtherHousehold',
		'bob-other@example.com',
		'correct horse battery'
	);

	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';

	const hostGrant = storage.saveChatGPTAccount({
		userId: admin.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'secret-host-subject:secret-host-codex-acct',
		email: 'secret-host-admin@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'secret-host-access-token',
			refreshToken: 'secret-host-refresh-token',
			idToken: 'secret-host-id-token',
			codexAccountId: 'secret-host-codex-acct'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');

	const aliceGrant = storage.saveChatGPTAccount({
		userId: alice.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'alice-subject:alice-codex-acct',
		email: 'alice-private@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'alice-access-token',
			refreshToken: 'alice-refresh-token',
			idToken: 'alice-id-token',
			codexAccountId: 'alice-codex-acct'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	// Even the configured host admin cannot bind another user's OAuth grant as Host AI.
	assert.throws(
		() => host.configureHostAI(admin.user.id, aliceGrant.id, 'gpt-5-codex'),
		/Connect a Codex device-code account first/
	);
	assert.equal(host.getHostAI()?.accountId, hostGrant.id);

	const connectionsRoute = await import('../src/routes/api/connections/chatgpt/+server.ts');
	const modelsRoute = await import('../src/routes/api/models/+server.ts');
	const aiRoute = await import('../src/routes/api/ai/+server.ts');

	const forbiddenSecrets = [
		admin.user.id,
		alice.user.id,
		hostGrant.id,
		aliceGrant.id,
		'secret-host-codex-acct',
		'secret-host-subject',
		'secret-host-admin@example.com',
		'secret-host-access-token',
		'secret-host-refresh-token',
		'secret-host-id-token',
		'alice-codex-acct',
		'alice-private@example.com',
		'alice-access-token'
	];

	const assertNoLeak = (label: string, payloadText: string) => {
		for (const secret of forbiddenSecrets) {
			assert.equal(
				payloadText.includes(secret),
				false,
				`Expected ${label} response body not to leak "${secret}"`
			);
		}
	};

	let upstreamCalled = false;
	const strictNeverFetch: typeof fetch = (async (input: any) => {
		const url = String(input);
		if (url === 'https://models.dev/api.json') {
			return Response.json({});
		}
		upstreamCalled = true;
		throw new Error(`Unexpected upstream call to ${url}`);
	}) as typeof fetch;

	const origin = 'https://flavorithm.example';

	// 1. Cross-user negative tests: Bob cannot use Alice's personal grant ID or the host admin's real grant ID on /api/ai, /api/models, or /api/connections/chatgpt.
	for (const foreignAccountId of [aliceGrant.id, hostGrant.id]) {
		for (const usePersonalAI of [true, undefined]) {
			const aiProbeRes = await aiRoute.POST({
				locals: { user: bob.user },
				fetch: strictNeverFetch,
				request: new Request(`${origin}/api/ai`, {
					method: 'POST',
					headers: { origin, 'content-type': 'application/json' },
					body: JSON.stringify({
						action: 'chat',
						...(usePersonalAI !== undefined ? { usePersonalAI } : {}),
						provider: 'chatgpt',
						model: 'gpt-5-codex',
						connectionId: foreignAccountId,
						messages: [{ role: 'user', content: 'Probe foreign account' }]
					})
				})
			} as any);
			assert.equal(aiProbeRes.status, 404);
			assertNoLeak(`POST /api/ai foreign probe (${foreignAccountId})`, await aiProbeRes.text());
		}

		const modelsProbeRes = await modelsRoute.GET({
			locals: { user: bob.user },
			fetch: strictNeverFetch,
			url: new URL(
				`${origin}/api/models?connection=chatgpt&accountId=${encodeURIComponent(foreignAccountId)}`
			)
		} as any);
		assert.equal(modelsProbeRes.status, 404);
		assertNoLeak(
			`GET /api/models foreign probe (${foreignAccountId})`,
			await modelsProbeRes.text()
		);

		const disconnectProbeRes = await connectionsRoute.POST({
			locals: { user: bob.user },
			url: new URL(`${origin}/api/connections/chatgpt`),
			getClientAddress: () => '127.0.0.1',
			cookies: { get: () => bob.token },
			request: new Request(`${origin}/api/connections/chatgpt`, {
				method: 'POST',
				headers: { origin, 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'disconnect', accountId: foreignAccountId })
			})
		} as any);
		assert.equal(disconnectProbeRes.status, 404);
		assertNoLeak(
			`POST /api/connections/chatgpt disconnect (${foreignAccountId})`,
			await disconnectProbeRes.text()
		);
	}
	assert.equal(upstreamCalled, false);
	// Both grants and Host AI remain intact after Bob's cross-user disconnect attempts.
	assert.ok(storage.getChatGPTAccount(admin.user.id, hostGrant.id)?.credentialEnvelope);
	assert.ok(storage.getChatGPTAccount(alice.user.id, aliceGrant.id)?.credentialEnvelope);
	assert.ok(host.getHostAI());

	// Disconnecting synthetic 'host-chatgpt' as Bob also fails with 404 without affecting Host AI.
	const disconnectHostAliasRes = await connectionsRoute.POST({
		locals: { user: bob.user },
		url: new URL(`${origin}/api/connections/chatgpt`),
		getClientAddress: () => '127.0.0.1',
		cookies: { get: () => bob.token },
		request: new Request(`${origin}/api/connections/chatgpt`, {
			method: 'POST',
			headers: { origin, 'content-type': 'application/json' },
			body: JSON.stringify({ action: 'disconnect', accountId: 'host-chatgpt' })
		})
	} as any);
	assert.equal(disconnectHostAliasRes.status, 404);
	assertNoLeak(
		'POST /api/connections/chatgpt disconnect host-chatgpt',
		await disconnectHostAliasRes.text()
	);
	assert.ok(host.getHostAI());

	// 2. No-leak assertions across success & error response bodies while Host AI is shared and active.
	const connSharedRes = await connectionsRoute.GET({
		locals: { user: bob.user },
		url: new URL(`${origin}/api/connections/chatgpt`),
		getClientAddress: () => '127.0.0.1'
	} as any);
	assert.equal(connSharedRes.status, 200);
	assertNoLeak('GET /api/connections/chatgpt (shared)', await connSharedRes.text());

	const hostFetcher: typeof fetch = (async (input: any) => {
		const url = String(input);
		if (url.startsWith('https://chatgpt.com/')) {
			if (new URL(url).pathname.endsWith('/models')) {
				return Response.json({
					models: [
						{
							slug: 'gpt-5-codex',
							display_name: 'GPT-5 Codex',
							visibility: 'list',
							input_modalities: ['text', 'image'],
							supported_reasoning_levels: [{ effort: 'medium' }]
						}
					]
				});
			}
			return new Response(
				'data: ' +
					JSON.stringify({
						type: 'response.completed',
						response: {
							status: 'completed',
							output: [
								{
									content: [
										{
											type: 'output_text',
											text: JSON.stringify({ reply: 'Safe host answer.', commands: [] })
										}
									]
								}
							]
						}
					}) +
					'\n\n',
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		}
		if (url === 'https://models.dev/api.json') {
			return Response.json({});
		}
		throw new Error(`Unexpected fetch URL: ${url}`);
	}) as typeof fetch;

	const hostModelsRes = await modelsRoute.GET({
		locals: { user: bob.user },
		fetch: hostFetcher,
		url: new URL(`${origin}/api/models?connection=chatgpt&accountId=host-chatgpt`)
	} as any);
	assert.equal(hostModelsRes.status, 200);
	assertNoLeak('GET /api/models (host-chatgpt active)', await hostModelsRes.text());

	const hostChatSuccessRes = await aiRoute.POST({
		locals: { user: bob.user },
		fetch: hostFetcher,
		request: new Request(`${origin}/api/ai`, {
			method: 'POST',
			headers: { origin, 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'chat',
				messages: [{ role: 'user', content: 'Dinner ideas?' }],
				context: JSON.stringify({
					recipes: [],
					meals: [],
					pantry: [],
					shopping: [],
					today: '2026-10-23'
				})
			})
		})
	} as any);
	assert.equal(hostChatSuccessRes.status, 200);
	assertNoLeak('POST /api/ai (host success)', await hostChatSuccessRes.text());

	const failingHostFetcher: typeof fetch = (async () =>
		new Response(JSON.stringify({ detail: 'Upstream rate limit' }), {
			status: 429,
			headers: { 'content-type': 'application/json' }
		})) as typeof fetch;
	const hostChatErrorRes = await aiRoute.POST({
		locals: { user: bob.user },
		fetch: failingHostFetcher,
		request: new Request(`${origin}/api/ai`, {
			method: 'POST',
			headers: { origin, 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'chat',
				messages: [{ role: 'user', content: 'Trigger upstream failure' }],
				context: JSON.stringify({
					recipes: [],
					meals: [],
					pantry: [],
					shopping: [],
					today: '2026-10-23'
				})
			})
		})
	} as any);
	assert.notEqual(hostChatErrorRes.status, 200);
	assertNoLeak('POST /api/ai (upstream error)', await hostChatErrorRes.text());

	// 3. When FLAVORITHM_HOST_AI_SHARED is disabled, Bob cannot draw on Host AI and responses still leak zero host identifiers.
	process.env.FLAVORITHM_HOST_AI_SHARED = 'false';
	const connUnsharedRes = await connectionsRoute.GET({
		locals: { user: bob.user },
		url: new URL(`${origin}/api/connections/chatgpt`),
		getClientAddress: () => '127.0.0.1'
	} as any);
	assert.equal(connUnsharedRes.status, 200);
	assertNoLeak('GET /api/connections/chatgpt (unshared)', await connUnsharedRes.text());

	const unsharedAiRes = await aiRoute.POST({
		locals: { user: bob.user },
		fetch: strictNeverFetch,
		request: new Request(`${origin}/api/ai`, {
			method: 'POST',
			headers: { origin, 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'chat',
				connectionId: 'host-chatgpt',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				messages: [{ role: 'user', content: 'Attempt unshared host AI' }]
			})
		})
	} as any);
	assert.equal(unsharedAiRes.status, 400);
	assertNoLeak('POST /api/ai (unshared host-chatgpt)', await unsharedAiRes.text());

	assertNoLeak('GET /api/state (bob)', JSON.stringify(db.getState(bob.user)));

	host.configureHostAI(admin.user.id);
	delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	delete process.env.FLAVORITHM_HOST_AI_SHARED;
});

test('HostAIDefault.svelte preserves narrow-viewport reflow CSS rules on banner, status, and override copy', async () => {
	const { readFileSync } = await import('node:fs');
	const source = readFileSync('src/lib/components/HostAIDefault.svelte', 'utf8');
	const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';
	assert.match(style, /\.connection-status\s*\{[^}]*min-width\s*:\s*0\b/);
	assert.match(style, /\.connection-status\s*\{[^}]*white-space\s*:\s*normal\b/);
	assert.match(style, /\.connection-status\s*\{[^}]*overflow-wrap\s*:\s*anywhere\b/);
	assert.match(style, /\.connection-status\s+:global\(svg\)\s*\{[^}]*flex-shrink\s*:\s*0\b/);
	assert.match(style, /\.host-default-banner\s*\{[^}]*min-width\s*:\s*0\b/);
	assert.match(style, /\.host-override\s+span\s*\{[^}]*min-width\s*:\s*0\b/);
	assert.match(style, /\.host-override\s+span\s*\{[^}]*overflow-wrap\s*:\s*anywhere\b/);
});

test('unreadable host-chatgpt envelopes deactivate Host AI cleanly without HTTP 503 or wiping SQLite rows, and recover with FLAVORITHM_OAUTH_ENCRYPTION_KEY', async () => {
	const { createCipheriv, randomBytes } = await import('node:crypto');
	const admin = await db.registerUser(
		'Host Admin Restore',
		'host-admin-restore@example.com',
		'correct horse battery'
	);
	const member = await db.registerUser(
		'Member Restore',
		'host-member-restore@example.com',
		'correct horse battery'
	);
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';

	try {
		const hostGrant = storage.saveChatGPTAccount({
			userId: admin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'restore-host:restore-codex-acct',
			email: 'restore-admin@example.com',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'restored-host-access',
				refreshToken: 'restored-host-refresh',
				idToken: 'restored-host-id',
				codexAccountId: 'restore-codex-acct'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');
		assert.ok(host.getHostAIFor(member.user.id));

		// Simulate a restored credential_envelope encrypted with FLAVORITHM_OAUTH_ENCRYPTION_KEY while the process holds a different local key.
		const envKey = randomBytes(32);
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', envKey, iv);
		cipher.setAAD(Buffer.from(`flavorithm:chatgpt:local:${admin.user.id}:${hostGrant.id}`));
		const ciphertext = Buffer.concat([
			cipher.update(
				JSON.stringify({
					accessToken: 'env-host-access',
					refreshToken: 'env-host-refresh',
					idToken: 'env-host-id',
					codexAccountId: 'restore-codex-acct'
				}),
				'utf8'
			),
			cipher.final()
		]);
		const envEncryptedEnvelope = JSON.stringify({
			iv: iv.toString('base64url'),
			tag: cipher.getAuthTag().toString('base64url'),
			data: ciphertext.toString('base64url')
		});
		db.getDatabase()
			.prepare('UPDATE chatgpt_oauth_accounts SET credential_envelope = ? WHERE id = ?')
			.run(envEncryptedEnvelope, hostGrant.id);

		// Without FLAVORITHM_OAUTH_ENCRYPTION_KEY, the envelope is unreadable: Host AI deactivates without deleting SQLite rows.
		delete process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY;
		assert.equal(host.getHostAI(), null);
		assert.equal(host.getHostAIFor(admin.user.id), null);
		assert.equal(host.getHostAIFor(member.user.id), null);
		assert.throws(
			() => host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex'),
			(err: any) =>
				err?.status === 400 && /Connect a Codex device-code account first/.test(err.message)
		);

		const connectionsRoute = await import('../src/routes/api/connections/chatgpt/+server.ts');
		const modelsRoute = await import('../src/routes/api/models/+server.ts');
		const aiRoute = await import('../src/routes/api/ai/+server.ts');

		const adminConnections = await (
			await connectionsRoute.GET({
				locals: { user: admin.user },
				url: new URL('https://flavorithm.example/api/connections/chatgpt'),
				getClientAddress: () => '127.0.0.1'
			} as any)
		).json();
		assert.equal(adminConnections.host, null);
		assert.equal(
			adminConnections.accounts.some((a: { id: string }) => a.id === host.HOST_CONNECTION_ID),
			false
		);
		assert.equal(
			adminConnections.accounts.find((a: { id: string }) => a.id === hostGrant.id)?.connected,
			false
		);

		const hostModelsRes = await modelsRoute.GET({
			locals: { user: member.user },
			fetch,
			url: new URL(
				'https://flavorithm.example/api/models?connection=chatgpt&accountId=host-chatgpt'
			)
		} as any);
		assert.equal(hostModelsRes.status, 200);
		assert.deepEqual(await hostModelsRes.json(), {
			providers: [{ id: 'chatgpt', name: 'ChatGPT plan', models: [] }]
		});

		const explicitHostAiRes = await aiRoute.POST({
			locals: { user: member.user },
			fetch,
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'chat',
					usePersonalAI: false,
					provider: 'chatgpt',
					model: 'gpt-5-codex',
					connectionId: 'host-chatgpt',
					messages: [{ role: 'user', content: 'Hello' }]
				})
			})
		} as any);
		assert.equal(explicitHostAiRes.status, 400);

		const personalApiKeyRes = await aiRoute.POST({
			locals: { user: member.user },
			fetch: (async (url: any) => {
				assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
				return Response.json({
					choices: [{ message: { content: JSON.stringify({ reply: 'Ready.', commands: [] }) } }]
				});
			}) as typeof fetch,
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'chat',
					provider: 'openai',
					model: 'gpt-4.1-mini',
					apiKey: 'sk-member-key',
					messages: [{ role: 'user', content: 'Hello' }],
					context: JSON.stringify({
						recipes: [],
						meals: [],
						pantry: [],
						shopping: [],
						today: '2026-10-23'
					})
				})
			})
		} as any);
		assert.equal(personalApiKeyRes.status, 200);

		// SQLite rows remain intact; setting the matching FLAVORITHM_OAUTH_ENCRYPTION_KEY immediately recovers Host AI via fallback decryption while preserving the FLAVORITHM_HOST_AI_SHARED opt-in boundary.
		assert.equal(
			storage.getChatGPTAccount(admin.user.id, hostGrant.id)?.credentialEnvelope,
			envEncryptedEnvelope
		);
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
		process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY = envKey.toString('base64');
		assert.deepEqual(host.getHostAIFor(admin.user.id), {
			userId: admin.user.id,
			accountId: hostGrant.id,
			model: 'gpt-5-codex'
		});
		assert.equal(
			host.getHostAIFor(member.user.id),
			null,
			'fallback recovery keeps non-admin sharing off until FLAVORITHM_HOST_AI_SHARED=true'
		);
		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
		assert.deepEqual(host.getHostAIFor(member.user.id), {
			userId: admin.user.id,
			accountId: hostGrant.id,
			model: 'gpt-5-codex'
		});
		const recoveredAiRes = await aiRoute.POST({
			locals: { user: member.user },
			fetch: (async (_input: any, init: any) => {
				const headers = new Headers(init?.headers);
				assert.equal(headers.get('authorization'), 'Bearer env-host-access');
				assert.equal(headers.get('chatgpt-account-id'), 'restore-codex-acct');
				return new Response(
					'data: ' +
						JSON.stringify({
							type: 'response.completed',
							response: {
								status: 'completed',
								output: [
									{
										content: [
											{
												type: 'output_text',
												text: JSON.stringify({ reply: 'Recovered.', commands: [] })
											}
										]
									}
								]
							}
						}) +
						'\n\n',
					{ headers: { 'content-type': 'text/event-stream' } }
				);
			}) as typeof fetch,
			request: new Request('https://flavorithm.example/api/ai', {
				method: 'POST',
				headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'chat',
					messages: [{ role: 'user', content: 'Hello' }],
					context: JSON.stringify({
						recipes: [],
						meals: [],
						pantry: [],
						shopping: [],
						today: '2026-10-23'
					})
				})
			})
		} as any);
		assert.equal(recoveredAiRes.status, 200);
	} finally {
		host.configureHostAI(admin.user.id);
		delete process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY;
		delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
	}
});

test('GET /api/connections/chatgpt exposes hostShared only to hostAdmin and AIConnection.svelte renders plain-language sharing status without env-var syntax', async () => {
	const { readFileSync } = await import('node:fs');
	const { createRequire } = await import('node:module');
	const { runInNewContext } = await import('node:vm');
	const { compile } = await import('svelte/compiler');
	const { render } = await import('svelte/server');
	const svelteServer = createRequire(import.meta.url)('svelte/internal/server');
	const svelte = await import('svelte');
	const ts = (await import('typescript')).default;
	const focusMod = await import('../src/lib/focus.ts');
	const formValidationMod = await import('../src/lib/form-validation.ts');
	const aiConnectionsMod = await import('../src/lib/ai-connections.ts');
	const { createInitialState } = await import('../src/lib/data.ts');
	const connectionsRoute = await import('../src/routes/api/connections/chatgpt/+server.ts');

	const admin = await db.registerUser(
		'Host Admin Copy',
		'host-admin-copy@example.com',
		'correct horse battery'
	);
	const member = await db.registerUser(
		'Host Member Copy',
		'host-member-copy@example.com',
		'correct horse battery'
	);
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	const origin = 'https://flavorithm.example';

	try {
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
		const adminUnsharedRes = await connectionsRoute.GET({
			locals: { user: admin.user },
			url: new URL(`${origin}/api/connections/chatgpt`),
			getClientAddress: () => '127.0.0.1'
		} as any);
		const adminUnsharedJson = (await adminUnsharedRes.json()) as Record<string, unknown>;
		assert.equal(adminUnsharedJson.hostAdmin, true);
		assert.equal(adminUnsharedJson.hostShared, false);

		const memberUnsharedRes = await connectionsRoute.GET({
			locals: { user: member.user },
			url: new URL(`${origin}/api/connections/chatgpt`),
			getClientAddress: () => '127.0.0.1'
		} as any);
		const memberUnsharedJson = (await memberUnsharedRes.json()) as Record<string, unknown>;
		assert.equal(memberUnsharedJson.hostAdmin, false);
		assert.equal('hostShared' in memberUnsharedJson, false);

		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
		const adminSharedRes = await connectionsRoute.GET({
			locals: { user: admin.user },
			url: new URL(`${origin}/api/connections/chatgpt`),
			getClientAddress: () => '127.0.0.1'
		} as any);
		const adminSharedJson = (await adminSharedRes.json()) as Record<string, unknown>;
		assert.equal(adminSharedJson.hostAdmin, true);
		assert.equal(adminSharedJson.hostShared, true);

		const memberSharedRes = await connectionsRoute.GET({
			locals: { user: member.user },
			url: new URL(`${origin}/api/connections/chatgpt`),
			getClientAddress: () => '127.0.0.1'
		} as any);
		const memberSharedJson = (await memberSharedRes.json()) as Record<string, unknown>;
		assert.equal(memberSharedJson.hostAdmin, false);
		assert.equal('hostShared' in memberSharedJson, false);

		const aiSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
		assert.equal(aiSource.includes('FLAVORITHM_HOST_AI_SHARED'), false);

		const noop = () => {};
		const iconProxy = new Proxy(
			{},
			{
				get: () => noop
			}
		);
		const compiledJs = ts.transpileModule(
			compile(aiSource, {
				filename: 'src/lib/components/AIConnection.svelte',
				generate: 'server'
			}).js.code,
			{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
		).outputText;
		const modMap: Record<string, unknown> = {
			svelte,
			'svelte/internal/server': svelteServer,
			'svelte/internal/disclose-version': {},
			'@lucide/svelte': iconProxy,
			'./FormField.svelte': { __esModule: true, default: noop },
			'./HostAIDefault.svelte': { __esModule: true, default: noop },
			'./SearchPicker.svelte': { __esModule: true, default: noop },
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/identity-headers.ts': identityHeadersMod,
			'#lib/motion.ts': { revealMotion: () => ({}) },
			'#lib/ai-connections.ts': aiConnectionsMod
		};
		const exportsObj: { default?: any } = {};
		const sandbox: Record<string, unknown> = {
			exports: exportsObj,
			require: (id: string) => {
				if (id in modMap) return modMap[id];
				throw new Error(`Unexpected module ${id}`);
			},
			Number,
			String,
			Boolean,
			Object,
			Array
		};
		sandbox.globalThis = sandbox;
		runInNewContext(compiledJs, sandbox);

		const baseProps = {
			preferences: createInitialState().preferences,
			apiKey: '',
			providers: [],
			accountModels: [],
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		};

		const unsharedHtml = render(exportsObj.default, {
			props: {
				...baseProps,
				chatGPT: {
					configured: true,
					mode: 'device',
					hostAdmin: true,
					hostShared: false,
					host: null,
					accounts: []
				}
			}
		}).body;
		assert.match(unsharedHtml, /Host AI administration/);
		assert.match(unsharedHtml, /server operator/i);
		assert.match(unsharedHtml, /admin account only/i);
		assert.equal(unsharedHtml.includes('FLAVORITHM_HOST_AI_SHARED'), false);

		const sharedHtml = render(exportsObj.default, {
			props: {
				...baseProps,
				chatGPT: {
					configured: true,
					mode: 'device',
					hostAdmin: true,
					hostShared: true,
					host: { model: 'gpt-5-codex' },
					accounts: []
				}
			}
		}).body;
		assert.match(sharedHtml, /Host AI administration/);
		assert.match(sharedHtml, /Shared with every signed-in account on this server by default/);
		assert.equal(sharedHtml.includes('FLAVORITHM_HOST_AI_SHARED'), false);
	} finally {
		delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
	}
});

test('shared host-ai route helpers preserve 200, 400, 404, 422, and 503 contracts, 404 preflights, and quota ordering across /api/ai, /api/recipe-import, and /api/models', async (t) => {
	const { mapSignedInAIRouteError } = await import('../src/lib/server/ai-route-errors.ts');
	const aiRoute = await import('../src/routes/api/ai/+server.ts');
	const modelsRoute = await import('../src/routes/api/models/+server.ts');
	const recipeImportRoute = await import('../src/routes/api/recipe-import/+server.ts');

	const admin = await db.registerUser(
		'Consolidated Host Admin',
		'consolidated-host-admin@example.com',
		'correct horse battery'
	);
	const member = await db.registerUser(
		'Consolidated Host Member',
		'consolidated-host-member@example.com',
		'correct horse battery'
	);
	const quotaProbe = await db.registerUser(
		'Consolidated Quota Probe',
		'consolidated-quota-probe@example.com',
		'correct horse battery'
	);

	// 1. Direct helper checks: idempotent ai-user quota consumer and 503 vs 404 routeState error mapping on missing grants.
	for (let i = 0; i < 30; i += 1) {
		const consumeOnce = host.createAIUserQuotaConsumer(quotaProbe.user.id);
		consumeOnce();
		consumeOnce();
	}
	const thirtyFirstConsumer = host.createAIUserQuotaConsumer(quotaProbe.user.id);
	assert.throws(
		() => thirtyFirstConsumer(),
		(err: unknown) => (err as { status?: number })?.status === 429
	);

	const missingHostState = host.createAIRouteState();
	let missingHostErr: unknown;
	try {
		host.resolveChatGPTRouteTarget({
			userId: member.user.id,
			accountId: host.HOST_CONNECTION_ID,
			routeState: missingHostState,
			host: { userId: admin.user.id, accountId: 'id-missing-host', model: 'gpt-5-codex' },
			usingHostAI: true
		});
	} catch (error) {
		missingHostErr = error;
	}
	assert.equal(missingHostState.usingHostAI, true);
	assert.deepEqual(missingHostState.hostTarget, {
		userId: admin.user.id,
		accountId: 'id-missing-host'
	});
	const mappedMissingHost = mapSignedInAIRouteError(missingHostErr, {
		userId: member.user.id,
		...missingHostState,
		fallbackMessage: 'Fallback'
	});
	assert.equal(mappedMissingHost.status, 503);
	assert.equal((await mappedMissingHost.json()).code, 'host_ai_unavailable');

	const missingPersonalState = host.createAIRouteState();
	let missingPersonalErr: unknown;
	try {
		host.resolveChatGPTRouteTarget({
			userId: member.user.id,
			accountId: '  id-missing-personal  ',
			routeState: missingPersonalState
		});
	} catch (error) {
		missingPersonalErr = error;
	}
	assert.equal(missingPersonalState.usingHostAI, false);
	assert.equal(missingPersonalState.personalAccountId, 'id-missing-personal');
	const mappedMissingPersonal = mapSignedInAIRouteError(missingPersonalErr, {
		userId: member.user.id,
		...missingPersonalState,
		fallbackMessage: 'Fallback'
	});
	assert.equal(mappedMissingPersonal.status, 404);
	assert.equal((await mappedMissingPersonal.json()).code, 'chatgpt_account_not_found');

	// 2. Cross-route parity across /api/ai, /api/recipe-import, and /api/models.
	const hostGrant = storage.saveChatGPTAccount({
		userId: admin.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'consolidated-host-sub:acct-host',
		email: 'consolidated-host-admin@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'tok-host-access',
			refreshToken: 'ref-host-refresh',
			idToken: 'id-host',
			codexAccountId: 'acct-host'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	const memberGrant = storage.saveChatGPTAccount({
		userId: member.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'consolidated-member-sub:acct-member',
		email: 'consolidated-host-member@example.com',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'tok-member-access',
			refreshToken: 'ref-member-refresh',
			idToken: 'id-member',
			codexAccountId: 'acct-member'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	const origin = 'https://flavorithm.example';
	const chatContext = JSON.stringify({
		recipes: [],
		meals: [],
		pantry: [],
		shopping: [],
		today: '2026-10-23'
	});
	const sampleDraft = {
		title: 'Herbed Barley Soup',
		description: 'Simple barley soup.',
		image: '',
		time: 30,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Mediterranean',
		tags: ['soup'],
		ingredients: [{ name: 'pearl barley', quantity: 1, unit: 'cup' }],
		steps: ['Simmer barley in broth for 30 minutes.'],
		nutrition: {
			calories: 310,
			fat: 4,
			saturatedFat: 1,
			sodium: 380,
			carbs: 58,
			fiber: 9,
			sugar: 2,
			protein: 10
		},
		assumptions: []
	};

	let oauthRefreshes = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		oauthRefreshes += 1;
		return new Response('unexpected global fetch', { status: 500 });
	});

	let upstreamCalls = 0;
	const routeFetcher: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		upstreamCalls += 1;
		const parsedUrl = new URL(String(input));
		const headers = new Headers(init?.headers);
		if (parsedUrl.origin === 'https://chatgpt.com') {
			if (parsedUrl.pathname.endsWith('/models')) {
				return Response.json({
					models: [
						{
							slug: 'gpt-5-codex',
							display_name: 'GPT-5 Codex',
							visibility: 'list',
							input_modalities: ['text', 'image'],
							supported_reasoning_levels: [{ effort: 'medium' }]
						}
					]
				});
			}
			const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
			const isCapture = String(reqBody.instructions ?? '').includes('assumptions');
			const ssePayload = isCapture
				? { ...sampleDraft, title: headers.get('chatgpt-account-id') ?? 'Draft' }
				: { reply: headers.get('chatgpt-account-id') ?? 'Reply', commands: [] };
			return new Response(
				`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(ssePayload) }] }] } })}\n\n`,
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		}
		if (parsedUrl.href === 'https://api.openai.com/v1/chat/completions') {
			return Response.json({
				choices: [{ message: { content: JSON.stringify({ reply: 'openai-key', commands: [] }) } }]
			});
		}
		if (parsedUrl.href === 'https://models.dev/api.json') {
			return Response.json({});
		}
		throw new Error(`Unexpected upstream URL: ${parsedUrl.href}`);
	}) as typeof fetch;

	const unstructuredPageFetcher = async () =>
		new Response(
			'<!doctype html><html><body><article><h1>Barley Soup</h1><p>Simmer 1 cup barley in broth.</p></article></body></html>',
			{ status: 200, headers: { 'content-type': 'text/html' } }
		);

	let ipOctet = 1;
	const postImport = (body: Record<string, unknown>, fetcher: typeof fetch = routeFetcher) => {
		const ip = `203.0.113.${ipOctet}`;
		ipOctet += 1;
		return recipeImportRoute.POST(
			{
				locals: { user: member.user },
				fetch: fetcher,
				url: new URL(`${origin}/api/recipe-import`),
				getClientAddress: () => ip,
				request: new Request(`${origin}/api/recipe-import`, {
					method: 'POST',
					headers: { origin, 'content-type': 'application/json' },
					body: JSON.stringify({
						url: 'https://recipes.example.com/barley-soup',
						...body
					})
				})
			} as any,
			{ pageFetcher: unstructuredPageFetcher }
		);
	};

	const postAI = (body: Record<string, unknown>, fetcher: typeof fetch = routeFetcher) =>
		aiRoute.POST(
			{
				locals: { user: member.user },
				fetch: fetcher,
				url: new URL(`${origin}/api/ai`),
				request: new Request(`${origin}/api/ai`, {
					method: 'POST',
					headers: { origin, 'content-type': 'application/json' },
					body: JSON.stringify(body)
				})
			} as any,
			{ pageFetcher: unstructuredPageFetcher }
		);

	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	try {
		// Host AI inactive for member: /api/models returns empty 200 on exact 'host-chatgpt' and 404 on untrimmed whitespace.
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
		host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');

		const inactiveModelsRes = await modelsRoute.GET({
			locals: { user: member.user },
			fetch: routeFetcher,
			url: new URL(`${origin}/api/models?connection=chatgpt&accountId=host-chatgpt`)
		} as any);
		assert.equal(inactiveModelsRes.status, 200);
		assert.deepEqual(await inactiveModelsRes.json(), {
			providers: [{ id: 'chatgpt', name: 'ChatGPT plan', models: [] }]
		});

		const paddedHostModelsRes = await modelsRoute.GET({
			locals: { user: member.user },
			fetch: routeFetcher,
			url: new URL(`${origin}/api/models?connection=chatgpt&accountId=%20host-chatgpt%20`)
		} as any);
		assert.equal(paddedHostModelsRes.status, 404);

		// Whitespace-padded '  host-chatgpt  ' with omitted usePersonalAI when Host AI is off: 400 on /api/ai, 404 on /api/recipe-import.
		const paddedOffAiRes = await postAI({
			action: 'chat',
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: '  host-chatgpt  ',
			messages: [{ role: 'user', content: 'Hello' }],
			context: chatContext
		});
		assert.equal(paddedOffAiRes.status, 400);

		const paddedOffImportRes = await postImport({
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: '  host-chatgpt  '
		});
		assert.equal(paddedOffImportRes.status, 404);
		assert.equal(upstreamCalls, 0);
		assert.equal(oauthRefreshes, 0);

		// Enable shared Host AI: verify route-specific precedence & trimming nuances.
		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';

		// Non-ChatGPT personal API key carrying connectionId: 'host-chatgpt' + usePersonalAI: true -> 200 on /api/ai, 400 on /api/recipe-import.
		const nonChatGptAiRes = await postAI({
			action: 'chat',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'sk-personal',
			connectionId: 'host-chatgpt',
			messages: [{ role: 'user', content: 'Hello' }],
			context: chatContext
		});
		assert.equal(nonChatGptAiRes.status, 200);
		assert.equal((await nonChatGptAiRes.json()).reply, 'openai-key');

		const nonChatGptImportRes = await postImport({
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'sk-personal',
			connectionId: 'host-chatgpt'
		});
		assert.equal(nonChatGptImportRes.status, 400);

		// Whitespace-padded '  host-chatgpt  ' with omitted usePersonalAI when Host AI is active -> 400 on /api/ai, 200 (Host AI) on /api/recipe-import.
		const paddedActiveAiRes = await postAI({
			action: 'chat',
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: '  host-chatgpt  ',
			messages: [{ role: 'user', content: 'Hello' }],
			context: chatContext
		});
		assert.equal(paddedActiveAiRes.status, 400);

		const paddedActiveImportRes = await postImport({
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: '  host-chatgpt  '
		});
		assert.equal(paddedActiveImportRes.status, 200);
		assert.equal((await paddedActiveImportRes.json()).recipe.title, 'acct-host');

		// Padded personal accountId is trimmed on /api/ai and /api/recipe-import (200), but untrimmed on /api/models (404).
		const paddedMemberAiRes = await postAI({
			action: 'chat',
			usePersonalAI: true,
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: `  ${memberGrant.id}  `,
			messages: [{ role: 'user', content: 'Hello' }],
			context: chatContext
		});
		assert.equal(paddedMemberAiRes.status, 200);
		assert.equal((await paddedMemberAiRes.json()).reply, 'acct-member');

		const paddedMemberImportRes = await postImport({
			usePersonalAI: true,
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: `  ${memberGrant.id}  `
		});
		assert.equal(paddedMemberImportRes.status, 200);
		assert.equal((await paddedMemberImportRes.json()).recipe.title, 'acct-member');

		const paddedMemberModelsRes = await modelsRoute.GET({
			locals: { user: member.user },
			fetch: routeFetcher,
			url: new URL(
				`${origin}/api/models?connection=chatgpt&accountId=${encodeURIComponent(` ${memberGrant.id} `)}`
			)
		} as any);
		assert.equal(paddedMemberModelsRes.status, 404);

		// 404 preflight runs before validateAIRequest (400) across /api/ai and /api/recipe-import.
		const callsBeforePreflight = upstreamCalls;
		const unownedInvalidAiRes = await postAI({
			action: 'chat',
			usePersonalAI: true,
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: 'id-unowned-grant',
			reasoning: { enabled: false, effort: 'low' },
			messages: [{ role: 'user', content: 'Hello' }],
			context: chatContext
		});
		assert.equal(unownedInvalidAiRes.status, 404);

		const unownedInvalidImportRes = await postImport({
			usePersonalAI: true,
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: 'id-unowned-grant',
			reasoning: { enabled: false, effort: 'low' }
		});
		assert.equal(unownedInvalidImportRes.status, 404);
		assert.equal(upstreamCalls, callsBeforePreflight);
		assert.equal(oauthRefreshes, 0);
	} finally {
		host.configureHostAI(admin.user.id);
		delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
	}
});

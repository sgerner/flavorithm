import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { test } from 'node:test';

process.env.FLAVORITHM_DB_PATH = ':memory:';
process.env.ORIGIN = 'https://kitchen.example.test';
process.env.FLAVORITHM_AUTH_MODE = 'local';

const backend = await import('../src/lib/server/db.ts');
const sso = await import('../src/lib/server/sso.ts');
const ai = await import('../src/lib/server/ai.ts');
const oauthStorage = await import('../src/lib/server/oauth-storage.ts');
const { handle } = await import('../src/hooks.server.ts');

const modelsRoute = await import('../src/routes/api/models/+server.ts');
const aiRoute = await import('../src/routes/api/ai/+server.ts');
const authApiRoute = await import('../src/routes/api/auth/+server.ts');
const householdApiRoute = await import('../src/routes/api/household/+server.ts');
const stateApiRoute = await import('../src/routes/api/state/+server.ts');
const chatgptRoute = await import('../src/routes/api/connections/chatgpt/+server.ts');
const chatgptCallbackRoute =
	await import('../src/routes/api/connections/chatgpt/callback/+server.ts');
const authLoginRoute = await import('../src/routes/auth/login/+server.ts');
const authCallbackRoute = await import('../src/routes/auth/callback/+server.ts');
const authLogoutRoute = await import('../src/routes/auth/logout/+server.ts');
const authMetaRoute = await import('../src/routes/auth/meta/+server.ts');

const appOrigin = 'https://kitchen.example.test';
const proxySecret = 'route-test-proxy-shared-secret-long-enough-for-checks';
const oidcIssuer = 'https://idp.example.test/application/o/flavorithm/';
const oidcClientId = 'flavorithm-route-test-client';

type CookieJar = {
	values: Map<string, string>;
	setCalls: Array<{ name: string; value: string; options: Record<string, unknown> }>;
	deleteCalls: string[];
	cookies: {
		get(name: string): string | undefined;
		set(name: string, value: string, options: Record<string, unknown>): void;
		delete(name: string, options?: Record<string, unknown>): void;
	};
};

function cookieJar(initial: Record<string, string> = {}): CookieJar {
	const values = new Map(Object.entries(initial));
	const setCalls: CookieJar['setCalls'] = [];
	const deleteCalls: string[] = [];
	return {
		values,
		setCalls,
		deleteCalls,
		cookies: {
			get: (name) => values.get(name),
			set: (name, value, options) => {
				values.set(name, value);
				setCalls.push({ name, value, options });
			},
			delete: (name) => {
				values.delete(name);
				deleteCalls.push(name);
			}
		}
	};
}

function configureMode(mode: 'local' | 'oidc' | 'proxy', proxyLogoutUrl = '') {
	process.env.ORIGIN = appOrigin;
	process.env.FLAVORITHM_AUTH_MODE = mode;
	if (mode === 'oidc') {
		process.env.FLAVORITHM_OIDC_ISSUER = oidcIssuer;
		process.env.FLAVORITHM_OIDC_CLIENT_ID = oidcClientId;
		process.env.FLAVORITHM_OIDC_CLIENT_SECRET = '';
		process.env.FLAVORITHM_OIDC_CLIENT_AUTH_METHOD = 'none';
		process.env.FLAVORITHM_OIDC_SESSION_TTL_SECONDS = '3600';
		process.env.FLAVORITHM_OIDC_REDIRECT_URI = `${appOrigin}/auth/callback`;
	} else if (mode === 'proxy') {
		process.env.FLAVORITHM_PROXY_SHARED_SECRET = proxySecret;
		process.env.FLAVORITHM_PROXY_SECRET_HEADER = 'x-flavorithm-proxy-secret';
		process.env.FLAVORITHM_PROXY_SUBJECT_HEADER = 'x-authentik-uid';
		process.env.FLAVORITHM_PROXY_EMAIL_HEADER = 'x-authentik-email';
		process.env.FLAVORITHM_PROXY_NAME_HEADER = 'x-authentik-name';
		process.env.FLAVORITHM_PROXY_ISSUER = 'https://authentik.example.test/';
		process.env.FLAVORITHM_PROXY_LOGOUT_URL = proxyLogoutUrl;
	}
}

function proxyHeaders(subject: string, email = `${subject}@example.test`): Record<string, string> {
	return {
		'x-flavorithm-proxy-secret': proxySecret,
		'x-authentik-uid': subject,
		'x-authentik-email': email,
		'x-authentik-name': `User ${subject}`
	};
}

async function invokeHookedRoute(input: {
	path: string;
	handler: (event: never) => Response | Promise<Response>;
	method?: string;
	headers?: HeadersInit;
	body?: unknown;
	jar?: CookieJar;
	clientIp?: string | null;
	fetcher?: typeof fetch;
}) {
	const url = new URL(input.path, appOrigin);
	const headers = new Headers(input.headers);
	if (input.body !== undefined && !headers.has('content-type')) {
		headers.set('content-type', 'application/json');
	}
	if (input.body !== undefined && !headers.has('origin')) {
		headers.set('origin', appOrigin);
	}
	const jar = input.jar ?? cookieJar();
	const request = new Request(url, {
		method: input.method ?? (input.body !== undefined ? 'POST' : 'GET'),
		headers,
		body: input.body !== undefined ? JSON.stringify(input.body) : undefined
	});
	const clientIp = input.clientIp === undefined ? '203.0.113.42' : input.clientIp;
	const event = {
		request,
		url,
		cookies: jar.cookies,
		fetch: input.fetcher ?? fetch,
		getClientAddress: () => {
			if (clientIp === null) throw new Error('ClientAddress cannot be determined');
			return clientIp;
		},
		locals: { user: null as unknown, authMode: 'invalid' as const }
	};
	const response = await handle({
		event,
		resolve: async (resolvedEvent: typeof event) => input.handler(resolvedEvent as never)
	} as never);
	return { response, event, jar };
}

test('/api/models preserves private max-age caching, enforces no-store on errors and ChatGPT queries, and shares cache with runAIRequest', async (t) => {
	configureMode('local');
	const { user, token } = await backend.registerUser(
		'Models Tester',
		'models-route@example.test',
		'secure password for models route'
	);

	const unauthenticated = await invokeHookedRoute({
		path: '/api/models',
		handler: modelsRoute.GET
	});
	assert.equal(unauthenticated.response.status, 401);
	assert.equal(unauthenticated.response.headers.get('cache-control'), 'no-store, max-age=0');
	assert.equal(unauthenticated.response.headers.get('pragma'), 'no-cache');
	assert.equal(unauthenticated.response.headers.get('expires'), '0');

	let catalogFetchCount = 0;
	let failCatalog = true;
	const rawCatalog = {
		openai: {
			name: 'OpenAI',
			env: ['OPENAI_API_KEY'],
			models: {
				'gpt-test': {
					name: 'GPT Test',
					reasoning: true,
					reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		},
		azure: {
			name: 'Azure',
			env: ['AZURE_API_KEY'],
			models: {
				'azure-gpt': {
					name: 'Azure GPT',
					modalities: { input: ['text'], output: ['text'] }
				}
			}
		}
	};
	const mockFetcher: typeof fetch = async (input, init) => {
		const target = String(input);
		if (target === 'https://models.dev/api.json') {
			catalogFetchCount += 1;
			if (failCatalog) {
				return Response.json({ error: 'upstream outage' }, { status: 503 });
			}
			return Response.json(rawCatalog);
		}
		if (target === 'https://api.openai.com/v1/chat/completions') {
			const payload = JSON.parse(String(init?.body));
			assert.equal(payload.reasoning_effort, 'high');
			return Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								ingredients: [{ name: 'Milk', quantity: 1, unit: 'cup', category: 'Dairy & eggs' }]
							})
						}
					}
				]
			});
		}
		if (new URL(target).origin === 'https://chatgpt.com') {
			return Response.json({
				models: [
					{
						slug: 'gpt-test',
						display_name: 'GPT Test Plan',
						visibility: 'list',
						input_modalities: ['text']
					}
				]
			});
		}
		throw new Error(`Unexpected fetch URL: ${target}`);
	};

	const failedCatalog = await invokeHookedRoute({
		path: '/api/models',
		handler: modelsRoute.GET,
		jar: cookieJar({ flavorithm_session: token }),
		fetcher: mockFetcher
	});
	assert.equal(failedCatalog.response.status, 502);
	assert.equal(failedCatalog.response.headers.get('cache-control'), 'no-store, max-age=0');
	assert.equal(failedCatalog.response.headers.get('pragma'), 'no-cache');
	assert.equal(failedCatalog.response.headers.get('expires'), '0');
	assert.equal(catalogFetchCount, 1);

	failCatalog = false;
	const cachedLocal = await invokeHookedRoute({
		path: '/api/models',
		handler: modelsRoute.GET,
		jar: cookieJar({ flavorithm_session: token }),
		fetcher: mockFetcher
	});
	assert.equal(cachedLocal.response.status, 200);
	assert.equal(cachedLocal.response.headers.get('cache-control'), 'private, max-age=3600');
	assert.equal(cachedLocal.response.headers.get('pragma'), null);
	assert.equal(cachedLocal.response.headers.get('expires'), null);
	assert.equal(catalogFetchCount, 2);
	const localText = await cachedLocal.response.text();
	const parsedCatalog = JSON.parse(localText) as {
		providers: Array<{
			id: string;
			supported: boolean;
			models?: Array<{ id: string }>;
			searchText?: string;
		}>;
	};
	assert.equal(parsedCatalog.providers[0]?.id, 'openai');
	assert.deepEqual(
		parsedCatalog.providers[0]?.models?.map((m) => m.id),
		['gpt-test']
	);
	const azureEntry = parsedCatalog.providers.find((p) => p.id === 'azure');
	assert.ok(azureEntry);
	assert.equal(azureEntry.supported, false);
	assert.equal('models' in azureEntry, false);
	assert.equal(azureEntry.searchText, 'azure Azure GPT azure-gpt');

	// Subsequent /api/models requests in proxy and oidc modes also preserve private max-age without refetching.
	configureMode('proxy');
	const cachedProxy = await invokeHookedRoute({
		path: '/api/models',
		handler: modelsRoute.GET,
		headers: proxyHeaders('models-proxy-user'),
		fetcher: mockFetcher
	});
	assert.equal(cachedProxy.response.status, 200);
	assert.equal(cachedProxy.response.headers.get('cache-control'), 'private, max-age=3600');
	assert.equal(cachedProxy.response.headers.get('pragma'), null);
	assert.equal(cachedProxy.response.headers.get('expires'), null);
	assert.equal(catalogFetchCount, 2);
	assert.equal(await cachedProxy.response.text(), localText);

	configureMode('oidc');
	const oidcUser = backend.resolveExternalIdentity({
		issuer: oidcIssuer,
		subject: 'models-oidc-subject',
		email: 'models-oidc@example.test',
		name: 'Models OIDC User',
		emailVerified: true
	});
	const oidcSession = backend.createOidcSession(
		oidcUser,
		oidcIssuer,
		'models-oidc-subject',
		oidcClientId,
		60_000
	);
	const cachedOidc = await invokeHookedRoute({
		path: '/api/models',
		handler: modelsRoute.GET,
		jar: cookieJar({ flavorithm_session: oidcSession.token }),
		fetcher: mockFetcher
	});
	assert.equal(cachedOidc.response.status, 200);
	assert.equal(cachedOidc.response.headers.get('cache-control'), 'private, max-age=3600');
	assert.equal(cachedOidc.response.headers.get('pragma'), null);
	assert.equal(cachedOidc.response.headers.get('expires'), null);
	assert.equal(catalogFetchCount, 2);

	configureMode('local');
	// runAIRequest with reasoning reuses the same cached public catalog without fetching models.dev again,
	// even when a request abort signal wraps the provider fetcher, while isolating distinct custom fetchers.
	const activeController = new AbortController();
	await ai.runAIRequest(
		{
			action: 'vision',
			provider: 'openai',
			model: 'gpt-test',
			apiKey: 'sk-test-key',
			image: 'data:image/png;base64,aGVsbG8=',
			reasoning: { effort: 'high' }
		},
		mockFetcher,
		undefined,
		undefined,
		activeController.signal
	);
	assert.equal(catalogFetchCount, 2);

	let alternateCatalogFetchCount = 0;
	const alternateFetcher: typeof fetch = async (input) => {
		if (String(input) === 'https://models.dev/api.json') {
			alternateCatalogFetchCount += 1;
			return Response.json({
				anthropic: {
					name: 'Anthropic',
					models: {
						'claude-alt': {
							reasoning: true,
							reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
							modalities: { input: ['text', 'image'], output: ['text'] }
						}
					}
				}
			});
		}
		return Response.json({
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						ingredients: [{ name: 'Eggs', quantity: 2, unit: 'item', category: 'Dairy & eggs' }]
					})
				}
			]
		});
	};
	await ai.runAIRequest(
		{
			action: 'vision',
			provider: 'anthropic',
			model: 'claude-alt',
			apiKey: 'sk-alt-key',
			image: 'data:image/png;base64,aGVsbG8=',
			reasoning: { effort: 'high' }
		},
		alternateFetcher
	);
	assert.equal(alternateCatalogFetchCount, 1);
	assert.equal(catalogFetchCount, 2);

	// Missing accountId on ?connection=chatgpt returns 400 with no-store headers.
	const missingAccount = await invokeHookedRoute({
		path: '/api/models?connection=chatgpt',
		handler: modelsRoute.GET,
		jar: cookieJar({ flavorithm_session: token }),
		fetcher: mockFetcher
	});
	assert.equal(missingAccount.response.status, 400);
	assert.equal(missingAccount.response.headers.get('cache-control'), 'no-store, max-age=0');
	assert.equal(missingAccount.response.headers.get('pragma'), 'no-cache');
	assert.equal(missingAccount.response.headers.get('expires'), '0');

	// Connected ChatGPT catalog query keeps no-store and enriches reasoning from the cached public catalog.
	process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY = randomBytes(32).toString('base64');
	const savedAccount = oauthStorage.saveChatGPTAccount({
		userId: user.id,
		mode: 'hosted',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'codex-subject-1',
		email: user.email,
		scopes: ['openid', 'profile', 'email', 'offline_access', 'codex.subscription'],
		credentials: {
			accessToken: 'codex-access-token',
			refreshToken: 'codex-refresh-token',
			idToken: 'codex-id-token',
			codexAccountId: 'acct-models-1'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	t.mock.method(globalThis, 'fetch', mockFetcher);
	const chatgptCatalog = await invokeHookedRoute({
		path: `/api/models?connection=chatgpt&accountId=${savedAccount.id}`,
		handler: modelsRoute.GET,
		jar: cookieJar({ flavorithm_session: token }),
		fetcher: mockFetcher
	});
	assert.equal(chatgptCatalog.response.status, 200);
	assert.equal(chatgptCatalog.response.headers.get('cache-control'), 'no-store');
	assert.equal(chatgptCatalog.response.headers.get('pragma'), 'no-cache');
	assert.equal(chatgptCatalog.response.headers.get('expires'), '0');
	const chatgptData = (await chatgptCatalog.response.json()) as {
		providers: Array<{ models: Array<{ id: string; reasoning?: { efforts: string[] } }> }>;
	};
	assert.deepEqual(chatgptData.providers[0]?.models[0]?.reasoning?.efforts, ['low', 'high']);
	assert.equal(catalogFetchCount, 2);

	// After the 60-minute TTL expires, getPublicModelCatalog refetches models.dev.
	const realNow = Date.now;
	const futureNow = realNow() + 60 * 60 * 1000 + 1_000;
	Date.now = () => futureNow;
	try {
		const refreshed = await invokeHookedRoute({
			path: '/api/models',
			handler: modelsRoute.GET,
			jar: cookieJar({ flavorithm_session: token }),
			fetcher: mockFetcher
		});
		assert.equal(refreshed.response.status, 200);
		assert.equal(refreshed.response.headers.get('cache-control'), 'private, max-age=3600');
		assert.equal(catalogFetchCount, 3);
	} finally {
		Date.now = realNow;
	}
});

test('/api/connections/chatgpt/callback renders HTML 401 across auth modes and guards missing clientAddress', async () => {
	assert.equal(backend.clientAddress({ getClientAddress: () => ' 198.51.100.7 ' }), '198.51.100.7');
	assert.equal(backend.clientAddress({ getClientAddress: () => '   ' }), null);
	assert.equal(
		backend.clientAddress({
			getClientAddress: () => {
				throw new Error('missing ADDRESS_HEADER');
			}
		}),
		null
	);
	assert.equal(backend.clientAddress({}), null);

	for (const mode of ['local', 'oidc', 'proxy'] as const) {
		configureMode(mode);
		const expiredCallback = await invokeHookedRoute({
			path: '/api/connections/chatgpt/callback?code=test-code&state=test-state',
			handler: chatgptCallbackRoute.GET,
			headers: { Accept: 'text/html,application/xhtml+xml' }
		});
		assert.equal(
			expiredCallback.response.status,
			401,
			`expected HTML 401 in ${mode} mode instead of redirect or JSON`
		);
		assert.match(expiredCallback.response.headers.get('content-type') ?? '', /text\/html/);
		assert.match(expiredCallback.response.headers.get('cache-control') ?? '', /no-store/);
		assert.match(
			await expiredCallback.response.text(),
			/Your Flavorithm session could not be verified\./
		);

		const nonGetBlocked = await invokeHookedRoute({
			path: '/api/connections/chatgpt/callback',
			method: 'POST',
			handler: chatgptCallbackRoute.GET
		});
		assert.equal(nonGetBlocked.response.status, 401);
		assert.match(nonGetBlocked.response.headers.get('content-type') ?? '', /application\/json/);
	}

	configureMode('local');
	const missingIpCallback = await invokeHookedRoute({
		path: '/api/connections/chatgpt/callback?code=test-code&state=test-state',
		handler: chatgptCallbackRoute.GET,
		clientIp: null
	});
	assert.equal(missingIpCallback.response.status, 403);
	assert.match(missingIpCallback.response.headers.get('cache-control') ?? '', /no-store/);
	assert.match(await missingIpCallback.response.text(), /ChatGPT callback could not be accepted\./);

	const { token } = await backend.registerUser(
		'ChatGPT IP Guard User',
		'chatgpt-ip@example.test',
		'secure password for chatgpt ip'
	);
	const statusWithoutIp = await invokeHookedRoute({
		path: '/api/connections/chatgpt',
		handler: chatgptRoute.GET,
		jar: cookieJar({ flavorithm_session: token }),
		clientIp: null
	});
	assert.equal(statusWithoutIp.response.status, 200);
	assert.match(statusWithoutIp.response.headers.get('cache-control') ?? '', /no-store/);

	const postWithoutIp = await invokeHookedRoute({
		path: '/api/connections/chatgpt',
		handler: chatgptRoute.POST,
		jar: cookieJar({ flavorithm_session: token }),
		headers: { 'sec-fetch-site': 'same-origin' },
		body: { action: 'start' },
		clientIp: null
	});
	assert.equal(postWithoutIp.response.status, 403);
	assert.equal(
		((await postWithoutIp.response.json()) as { error: string }).error,
		'The request source could not be verified'
	);
});

test('/api/auth completes logout without clientAddress and returns 403 for other actions when clientAddress is missing', async () => {
	configureMode('local');
	const password = 'secure password for auth ip guard';
	const registered = await backend.registerUser(
		'Auth IP User',
		'auth-ip-guard@example.test',
		password
	);
	assert.ok(backend.getUserFromSession(registered.token));

	const blockedActions: Array<Record<string, unknown>> = [
		{
			action: 'register',
			name: 'Blocked User',
			email: 'blocked@example.test',
			password
		},
		{
			action: 'login',
			email: registered.user.email,
			password
		},
		{
			action: 'requestPasswordReset',
			email: registered.user.email
		},
		{
			action: 'resetPassword',
			token: 't'.repeat(32),
			password
		},
		{
			action: 'requestEmailVerification'
		},
		{
			action: 'verifyEmail',
			token: 'v'.repeat(32)
		},
		{
			action: 'deleteAccount',
			password
		}
	];

	for (const payload of blockedActions) {
		const jar = cookieJar({ flavorithm_session: registered.token });
		const result = await invokeHookedRoute({
			path: '/api/auth',
			handler: authApiRoute.POST,
			jar,
			body: payload,
			clientIp: null
		});
		assert.equal(
			result.response.status,
			403,
			`expected 403 for action ${String(payload.action)} without clientAddress`
		);
		assert.equal(
			((await result.response.json()) as { error: string }).error,
			'The request source could not be verified'
		);
		assert.match(result.response.headers.get('cache-control') ?? '', /no-store/);
	}

	assert.ok(
		backend.getUserFromSession(registered.token),
		'session remains active before explicit logout'
	);

	const logoutJar = cookieJar({ flavorithm_session: registered.token });
	const loggedOut = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.POST,
		jar: logoutJar,
		body: { action: 'logout' },
		clientIp: null
	});
	assert.equal(loggedOut.response.status, 200);
	assert.deepEqual(await loggedOut.response.json(), { user: null });
	assert.equal(backend.getUserFromSession(registered.token), null);
	assert.ok(logoutJar.deleteCalls.includes('flavorithm_session'));
	assert.match(loggedOut.response.headers.get('cache-control') ?? '', /no-store/);
});

test('/api/auth sets secure session cookie from ORIGIN even over internal http requests and when event.url is omitted', async () => {
	const previousOrigin = process.env.ORIGIN;
	const previousAuthMode = process.env.FLAVORITHM_AUTH_MODE;
	try {
		process.env.FLAVORITHM_AUTH_MODE = 'local';
		process.env.ORIGIN = 'https://kitchen.example.test';
		const jar = cookieJar();
		const request = new Request('http://127.0.0.1:3000/api/auth', {
			method: 'POST',
			headers: {
				origin: 'http://127.0.0.1:3000',
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				action: 'register',
				name: 'Origin Cookie User',
				email: 'origin-cookie@example.test',
				password: 'secure password for origin cookie'
			})
		});
		const response = await authApiRoute.POST({
			request,
			locals: { user: null, authMode: 'local' },
			cookies: jar.cookies,
			getClientAddress: () => '203.0.113.55'
		} as never);
		assert.equal(response.status, 201);
		assert.equal(jar.setCalls.length, 1);
		assert.equal(jar.setCalls[0]?.name, 'flavorithm_session');
		assert.equal(jar.setCalls[0]?.options.secure, true);
		assert.equal(jar.setCalls[0]?.options.httpOnly, true);
		assert.equal(jar.setCalls[0]?.options.sameSite, 'lax');
		assert.equal(jar.setCalls[0]?.options.path, '/');

		process.env.ORIGIN = 'http://127.0.0.1:3000';
		const loginJar = cookieJar();
		const loginRequest = new Request('http://127.0.0.1:3000/api/auth', {
			method: 'POST',
			headers: {
				origin: 'http://127.0.0.1:3000',
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				action: 'login',
				email: 'origin-cookie@example.test',
				password: 'secure password for origin cookie'
			})
		});
		const loginResponse = await authApiRoute.POST({
			request: loginRequest,
			url: new URL(loginRequest.url),
			locals: { user: null, authMode: 'local' },
			cookies: loginJar.cookies,
			getClientAddress: () => '203.0.113.55'
		} as never);
		assert.equal(loginResponse.status, 200);
		assert.equal(loginJar.setCalls.length, 1);
		assert.equal(loginJar.setCalls[0]?.options.secure, false);
	} finally {
		if (previousOrigin === undefined) delete process.env.ORIGIN;
		else process.env.ORIGIN = previousOrigin;
		if (previousAuthMode === undefined) delete process.env.FLAVORITHM_AUTH_MODE;
		else process.env.FLAVORITHM_AUTH_MODE = previousAuthMode;
	}
});

function assertAuthHtmlError(
	response: Response,
	body: string,
	expected: { status: number; title: string; heading: string; message: RegExp }
) {
	assert.equal(response.status, expected.status);
	assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
	assert.equal(response.headers.get('cache-control'), 'no-store');
	assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
	assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
	assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
	assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
	assert.match(body, /^<!doctype html><html lang="en">/i);
	const titles = [...body.matchAll(/<title>([^<]*)<\/title>/g)];
	assert.equal(titles.length, 1);
	assert.equal(titles[0]?.[1], expected.title);
	assert.match(body, new RegExp(`<main><h1>${expected.heading}</h1><p>`));
	assert.match(body, expected.message);
	assert.match(body, /<a href="\/">Return to Flavorithm<\/a><\/main>/);
}

test('/auth/meta, /auth/login, /auth/callback, and /auth/logout work across local, oidc, and proxy modes', async () => {
	// 1. Local mode
	configureMode('local');
	const localMeta = await invokeHookedRoute({
		path: '/auth/meta',
		handler: authMetaRoute.GET
	});
	assert.equal(localMeta.response.status, 200);
	assert.equal(localMeta.response.headers.get('cache-control'), 'no-store');
	assert.deepEqual(await localMeta.response.json(), {
		authMode: 'local',
		loginUrl: null,
		logoutUrl: null
	});

	const localLogin = await invokeHookedRoute({
		path: '/auth/login',
		handler: authLoginRoute.GET
	});
	assertAuthHtmlError(localLogin.response, await localLogin.response.text(), {
		status: 404,
		title: 'Sign-in unavailable · Flavorithm',
		heading: 'Sign-in unavailable',
		message: /Organization sign-in is not enabled\./
	});

	const localCallback = await invokeHookedRoute({
		path: '/auth/callback?code=abc&state=xyz',
		handler: authCallbackRoute.GET
	});
	assertAuthHtmlError(localCallback.response, await localCallback.response.text(), {
		status: 404,
		title: 'Sign-in unavailable · Flavorithm',
		heading: 'Sign-in unavailable',
		message: /Organization sign-in is not enabled\./
	});

	const localAccount = await backend.registerUser(
		'Local Logout User',
		'local-logout@example.test',
		'secure local logout password'
	);
	const localLogoutJar = cookieJar({ flavorithm_session: localAccount.token });
	const localLogout = await invokeHookedRoute({
		path: '/auth/logout',
		handler: authLogoutRoute.GET,
		jar: localLogoutJar
	});
	assert.equal(localLogout.response.status, 303);
	assert.equal(localLogout.response.headers.get('location'), `${appOrigin}/`);
	assert.equal(localLogout.response.headers.get('cache-control'), 'no-store');
	assert.equal(localLogout.response.headers.get('referrer-policy'), 'no-referrer');
	assert.equal(backend.getUserFromSession(localAccount.token), null);
	assert.ok(localLogoutJar.deleteCalls.includes('flavorithm_session'));

	// 2. OIDC mode
	configureMode('oidc');
	const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048 });
	const jwk = await exportJWK(publicKey);
	Object.assign(jwk, { kid: 'route-oidc-key', alg: 'RS256', use: 'sig' });
	let lastAuthorizeUrl: URL | null = null;
	let failDiscovery = false;
	sso.setSsoFetchForTests(async (input, init) => {
		const url = new URL(input.toString());
		if (url.pathname.endsWith('/.well-known/openid-configuration')) {
			if (failDiscovery) {
				return new Response('upstream unavailable', { status: 503 });
			}
			return Response.json({
				issuer: oidcIssuer,
				authorization_endpoint: 'https://idp.example.test/authorize',
				token_endpoint: 'https://idp.example.test/token',
				userinfo_endpoint: 'https://idp.example.test/userinfo',
				jwks_uri: 'https://idp.example.test/jwks',
				end_session_endpoint: 'https://idp.example.test/logout',
				response_types_supported: ['code'],
				subject_types_supported: ['public'],
				id_token_signing_alg_values_supported: ['RS256'],
				token_endpoint_auth_methods_supported: ['none']
			});
		}
		if (url.pathname === '/jwks') return Response.json({ keys: [jwk] });
		if (url.pathname === '/token') {
			const form = new URLSearchParams(String(init?.body ?? ''));
			const verifier = form.get('code_verifier') ?? '';
			assert.equal(
				createHash('sha256').update(verifier).digest('base64url'),
				lastAuthorizeUrl?.searchParams.get('code_challenge')
			);
			const idToken = await new SignJWT({
				nonce: lastAuthorizeUrl?.searchParams.get('nonce'),
				email: 'oidc-route@example.test',
				name: 'OIDC Route User',
				email_verified: true
			})
				.setProtectedHeader({ alg: 'RS256', kid: 'route-oidc-key' })
				.setIssuer(oidcIssuer)
				.setSubject('oidc-route-subject')
				.setAudience(oidcClientId)
				.setIssuedAt()
				.setExpirationTime('10m')
				.sign(privateKey);
			return Response.json({
				access_token: 'oidc-route-access',
				token_type: 'Bearer',
				expires_in: 600,
				id_token: idToken
			});
		}
		throw new Error(`Unexpected OIDC request: ${url.href}`);
	});

	try {
		const oidcMeta = await invokeHookedRoute({
			path: '/auth/meta',
			handler: authMetaRoute.GET
		});
		assert.equal(oidcMeta.response.status, 200);
		assert.equal(oidcMeta.response.headers.get('cache-control'), 'no-store');
		assert.deepEqual(await oidcMeta.response.json(), {
			authMode: 'oidc',
			loginUrl: '/auth/login',
			logoutUrl: '/auth/logout'
		});

		const oidcLoginNoIp = await invokeHookedRoute({
			path: '/auth/login?returnTo=%2Fpantry',
			handler: authLoginRoute.GET,
			clientIp: null
		});
		assertAuthHtmlError(oidcLoginNoIp.response, await oidcLoginNoIp.response.text(), {
			status: 403,
			title: 'Unable to start sign-in · Flavorithm',
			heading: 'Unable to start sign-in',
			message: /The request source could not be verified\./
		});

		failDiscovery = true;
		const oidcLoginUnavailable = await invokeHookedRoute({
			path: '/auth/login',
			handler: authLoginRoute.GET,
			clientIp: '198.51.100.41'
		});
		assertAuthHtmlError(oidcLoginUnavailable.response, await oidcLoginUnavailable.response.text(), {
			status: 503,
			title: 'Sign-in unavailable · Flavorithm',
			heading: 'Sign-in unavailable',
			message: /Organization sign-in is temporarily unavailable\./
		});
		failDiscovery = false;

		for (let i = 0; i < 100; i++) {
			backend.consumeRateLimit('oidc-login:198.51.100.42', 100, 10 * 60 * 1000);
		}
		const oidcLoginRateLimited = await invokeHookedRoute({
			path: '/auth/login',
			handler: authLoginRoute.GET,
			clientIp: '198.51.100.42'
		});
		assertAuthHtmlError(oidcLoginRateLimited.response, await oidcLoginRateLimited.response.text(), {
			status: 429,
			title: 'Too many sign-in attempts · Flavorithm',
			heading: 'Too many sign-in attempts',
			message: /Too many sign-in attempts\. Please wait before trying again\./
		});

		const oidcJar = cookieJar();
		const oidcLogin = await invokeHookedRoute({
			path: '/auth/login?returnTo=%2Fpantry',
			handler: authLoginRoute.GET,
			jar: oidcJar
		});
		assert.equal(oidcLogin.response.status, 302);
		assert.equal(oidcLogin.response.headers.get('cache-control'), 'no-store');
		assert.equal(oidcLogin.response.headers.get('referrer-policy'), 'no-referrer');
		lastAuthorizeUrl = new URL(oidcLogin.response.headers.get('location')!);
		assert.equal(lastAuthorizeUrl.origin, 'https://idp.example.test');
		const state = lastAuthorizeUrl.searchParams.get('state')!;
		assert.ok(state);

		const badStateCallback = await invokeHookedRoute({
			path: '/auth/callback?code=oidc-code&state=wrong-state',
			handler: authCallbackRoute.GET,
			jar: oidcJar
		});
		assertAuthHtmlError(badStateCallback.response, await badStateCallback.response.text(), {
			status: 400,
			title: 'Sign-in failed · Flavorithm',
			heading: 'Sign-in failed',
			message: /Sign-in could not be completed\. Please return to the app and try again\./
		});

		const completeCallback = await invokeHookedRoute({
			path: `/auth/callback?code=oidc-code&state=${encodeURIComponent(state)}`,
			handler: authCallbackRoute.GET,
			jar: oidcJar
		});
		assert.equal(completeCallback.response.status, 303);
		assert.equal(completeCallback.response.headers.get('location'), `${appOrigin}/pantry`);
		assert.equal(completeCallback.response.headers.get('cache-control'), 'no-store');
		assert.equal(completeCallback.response.headers.get('referrer-policy'), 'no-referrer');
		const oidcSessionToken = oidcJar.values.get('flavorithm_session');
		assert.ok(oidcSessionToken);
		assert.ok(backend.getUserFromOidcSession(oidcSessionToken, oidcIssuer, oidcClientId));

		// Provider error callback returns 401
		const errorJar = cookieJar();
		const secondLogin = await invokeHookedRoute({
			path: '/auth/login',
			handler: authLoginRoute.GET,
			jar: errorJar
		});
		const secondState = new URL(secondLogin.response.headers.get('location')!).searchParams.get(
			'state'
		)!;
		const errorCallback = await invokeHookedRoute({
			path: `/auth/callback?error=access_denied&state=${encodeURIComponent(secondState)}`,
			handler: authCallbackRoute.GET,
			jar: errorJar
		});
		assertAuthHtmlError(errorCallback.response, await errorCallback.response.text(), {
			status: 401,
			title: 'Sign-in failed · Flavorithm',
			heading: 'Sign-in failed',
			message: /Sign-in could not be completed\. Please return to the app and try again\./
		});

		const oidcLogout = await invokeHookedRoute({
			path: '/auth/logout',
			handler: authLogoutRoute.GET,
			jar: oidcJar
		});
		assert.equal(oidcLogout.response.status, 303);
		assert.equal(oidcLogout.response.headers.get('cache-control'), 'no-store');
		assert.equal(oidcLogout.response.headers.get('referrer-policy'), 'no-referrer');
		const logoutLocation = new URL(oidcLogout.response.headers.get('location')!);
		assert.equal(logoutLocation.origin, 'https://idp.example.test');
		assert.equal(logoutLocation.pathname, '/logout');
		assert.equal(logoutLocation.searchParams.get('post_logout_redirect_uri'), `${appOrigin}/`);
		assert.equal(backend.getUserFromOidcSession(oidcSessionToken, oidcIssuer, oidcClientId), null);
	} finally {
		sso.setSsoFetchForTests(undefined);
	}

	// 3. Proxy mode
	configureMode('proxy', '');
	const proxyMetaWithoutLogout = await invokeHookedRoute({
		path: '/auth/meta',
		handler: authMetaRoute.GET
	});
	assert.equal(proxyMetaWithoutLogout.response.status, 200);
	assert.equal(proxyMetaWithoutLogout.response.headers.get('cache-control'), 'no-store');
	assert.deepEqual(await proxyMetaWithoutLogout.response.json(), {
		authMode: 'proxy',
		loginUrl: null,
		logoutUrl: null
	});

	const gatewayLogoutUrl = 'https://authentik.example.test/outpost.goauthentik.io/sign_out';
	configureMode('proxy', gatewayLogoutUrl);
	const proxyMetaWithLogout = await invokeHookedRoute({
		path: '/auth/meta',
		handler: authMetaRoute.GET
	});
	assert.equal(proxyMetaWithLogout.response.status, 200);
	assert.deepEqual(await proxyMetaWithLogout.response.json(), {
		authMode: 'proxy',
		loginUrl: null,
		logoutUrl: '/auth/logout'
	});

	const proxyLogin = await invokeHookedRoute({
		path: '/auth/login',
		handler: authLoginRoute.GET,
		headers: proxyHeaders('proxy-route-user')
	});
	assertAuthHtmlError(proxyLogin.response, await proxyLogin.response.text(), {
		status: 404,
		title: 'Sign-in unavailable · Flavorithm',
		heading: 'Sign-in unavailable',
		message: /Organization sign-in is not enabled\./
	});

	const proxyCallback = await invokeHookedRoute({
		path: '/auth/callback',
		handler: authCallbackRoute.GET,
		headers: proxyHeaders('proxy-route-user')
	});
	assertAuthHtmlError(proxyCallback.response, await proxyCallback.response.text(), {
		status: 404,
		title: 'Sign-in unavailable · Flavorithm',
		heading: 'Sign-in unavailable',
		message: /Organization sign-in is not enabled\./
	});

	// Establish a proxy binding cookie via an authenticated request, then verify /auth/logout revokes it.
	const proxySessionJar = cookieJar();
	const proxySignedIn = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.GET,
		headers: proxyHeaders('proxy-route-user'),
		jar: proxySessionJar
	});
	assert.equal(proxySignedIn.response.status, 200);
	const bindingToken = proxySessionJar.values.get('flavorithm_session');
	assert.ok(bindingToken);
	assert.ok(backend.getSessionBinding(bindingToken));

	const proxyLogout = await invokeHookedRoute({
		path: '/auth/logout',
		handler: authLogoutRoute.GET,
		headers: proxyHeaders('proxy-route-user'),
		jar: proxySessionJar
	});
	assert.equal(proxyLogout.response.status, 303);
	assert.equal(proxyLogout.response.headers.get('location'), gatewayLogoutUrl);
	assert.equal(proxyLogout.response.headers.get('cache-control'), 'no-store');
	assert.equal(proxyLogout.response.headers.get('referrer-policy'), 'no-referrer');
	assert.equal(backend.getSessionBinding(bindingToken), null);
	assert.ok(proxySessionJar.deleteCalls.includes('flavorithm_session'));
});

test('/api/ai maps ChatGPT 504 timeouts, 499 cancellations, and error codes with no-store headers', async () => {
	configureMode('local');
	process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY = randomBytes(32).toString('base64');
	const { user, token } = await backend.registerUser(
		'AI Timeout Tester',
		'ai-timeout-route@example.test',
		'secure password for ai timeout route'
	);
	const savedAccount = oauthStorage.saveChatGPTAccount({
		userId: user.id,
		mode: 'hosted',
		clientId: 'flavorithm-hosted-client',
		subject: 'chatgpt-timeout-subject',
		email: user.email,
		scopes: ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'],
		credentials: {
			accessToken: 'direct-access-token',
			refreshToken: 'direct-refresh-token',
			idToken: 'direct-id-token'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});

	const timeoutResponse = await invokeHookedRoute({
		path: '/api/ai',
		handler: aiRoute.POST,
		jar: cookieJar({ flavorithm_session: token }),
		body: {
			action: 'chat',
			provider: 'chatgpt',
			connectionId: savedAccount.id,
			model: 'gpt-5',
			messages: [{ role: 'user', content: 'Plan Wednesday dinner.' }],
			context: JSON.stringify({
				recipes: [],
				meals: [],
				pantry: [],
				shopping: [],
				today: '2026-10-23'
			})
		},
		fetcher: async (input) => {
			if (String(input) === 'https://api.openai.com/v1/responses') {
				throw new DOMException('The operation timed out.', 'TimeoutError');
			}
			throw new Error(`Unexpected fetch URL: ${String(input)}`);
		}
	});
	assert.equal(timeoutResponse.response.status, 504);
	assert.match(timeoutResponse.response.headers.get('cache-control') ?? '', /no-store/);
	assert.deepEqual(await timeoutResponse.response.json(), {
		error: 'ChatGPT took too long to respond. Please try again.',
		code: 'timeout'
	});

	const cancelledResponse = await invokeHookedRoute({
		path: '/api/ai',
		handler: aiRoute.POST,
		jar: cookieJar({ flavorithm_session: token }),
		body: {
			action: 'chat',
			provider: 'chatgpt',
			connectionId: savedAccount.id,
			model: 'gpt-5',
			messages: [{ role: 'user', content: 'Plan Wednesday dinner.' }],
			context: JSON.stringify({
				recipes: [],
				meals: [],
				pantry: [],
				shopping: [],
				today: '2026-10-23'
			})
		},
		fetcher: async (input) => {
			if (String(input) === 'https://api.openai.com/v1/responses') {
				throw new DOMException('Aborted', 'AbortError');
			}
			throw new Error(`Unexpected fetch URL: ${String(input)}`);
		}
	});
	assert.equal(cancelledResponse.response.status, 499);
	assert.match(cancelledResponse.response.headers.get('cache-control') ?? '', /no-store/);
	assert.deepEqual(await cancelledResponse.response.json(), {
		error: 'The AI request was cancelled.',
		code: 'request_cancelled'
	});

	const missingAccountResponse = await invokeHookedRoute({
		path: '/api/ai',
		handler: aiRoute.POST,
		jar: cookieJar({ flavorithm_session: token }),
		body: {
			action: 'chat',
			provider: 'chatgpt',
			connectionId: 'missing-account-id',
			model: 'gpt-5',
			messages: [{ role: 'user', content: 'Plan Wednesday dinner.' }],
			context: JSON.stringify({
				recipes: [],
				meals: [],
				pantry: [],
				shopping: [],
				today: '2026-10-23'
			})
		}
	});
	assert.equal(missingAccountResponse.response.status, 404);
	assert.match(missingAccountResponse.response.headers.get('cache-control') ?? '', /no-store/);
	assert.deepEqual(await missingAccountResponse.response.json(), {
		error: 'ChatGPT account was not found.',
		code: 'chatgpt_account_not_found'
	});
});

test('bundled state hydration on GET /api/auth?hydrate=1, POST /api/auth, and POST /api/household returns identity, kitchen state, and ETag in one response', async () => {
	configureMode('local');

	// Signed-out GET /api/auth omits state/etag unless ?hydrate=1 is passed.
	const anonPlain = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.GET
	});
	assert.equal(anonPlain.response.status, 200);
	assert.equal(anonPlain.response.headers.get('etag'), null);
	const anonPlainBody = (await anonPlain.response.json()) as Record<string, unknown>;
	assert.equal(anonPlainBody.user, null);
	assert.equal('state' in anonPlainBody, false);
	assert.equal('etag' in anonPlainBody, false);

	const anonHydrated = await invokeHookedRoute({
		path: '/api/auth?hydrate=1',
		handler: authApiRoute.GET
	});
	assert.equal(anonHydrated.response.status, 200);
	assert.equal(anonHydrated.response.headers.get('etag'), null);
	const anonHydratedBody = (await anonHydrated.response.json()) as Record<string, unknown>;
	assert.equal(anonHydratedBody.user, null);
	assert.equal(anonHydratedBody.state, null);
	assert.equal(anonHydratedBody.etag, null);

	// Local register returns user, initial kitchen state, and ETag in one 201 response.
	const ownerJar = cookieJar();
	const registerRes = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.POST,
		jar: ownerJar,
		body: {
			action: 'register',
			name: 'Hydrated Owner',
			email: 'hydrated-owner@example.test',
			password: 'bundled-hydration-password-123'
		}
	});
	assert.equal(registerRes.response.status, 201);
	const registerEtagHeader = registerRes.response.headers.get('etag');
	assert.ok(registerEtagHeader);
	const registerBody = (await registerRes.response.json()) as {
		user: { id: string; householdId: string; email: string };
		state: { pantry: unknown[]; recipes: unknown[]; meals: unknown[]; shopping: unknown[] };
		etag: string;
	};
	assert.equal(registerBody.user.email, 'hydrated-owner@example.test');
	assert.equal(registerBody.etag, registerEtagHeader);
	assert.equal(Array.isArray(registerBody.state.recipes), true);

	// Routine GET /api/auth (without ?hydrate=1) continues omitting state/etag even when signed in.
	const signedInPlain = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.GET,
		jar: ownerJar
	});
	const signedInPlainBody = (await signedInPlain.response.json()) as Record<string, unknown>;
	assert.equal((signedInPlainBody.user as { id: string }).id, registerBody.user.id);
	assert.equal('state' in signedInPlainBody, false);
	assert.equal('etag' in signedInPlainBody, false);
	assert.equal(signedInPlain.response.headers.get('etag'), null);

	// Mutate owner's kitchen so login and household join observe non-empty state + updated ETag.
	const updatedOwnerState = {
		...registerBody.state,
		pantry: [
			{ id: 'bundled-olive-oil', name: 'Olive oil', quantity: 1, unit: 'bottle', category: 'Oils' }
		]
	};
	const putStateRes = await invokeHookedRoute({
		path: '/api/state',
		method: 'PUT',
		handler: stateApiRoute.PUT,
		jar: ownerJar,
		headers: { 'if-match': registerBody.etag },
		body: { state: updatedOwnerState }
	});
	assert.equal(putStateRes.response.status, 200);
	const updatedOwnerEtag = putStateRes.response.headers.get('etag');
	assert.ok(updatedOwnerEtag);
	assert.notEqual(updatedOwnerEtag, registerBody.etag);

	// GET /api/auth?hydrate=1 returns user, state, and ETag matching /api/state.
	const signedInHydrated = await invokeHookedRoute({
		path: '/api/auth?hydrate=1',
		handler: authApiRoute.GET,
		jar: ownerJar
	});
	assert.equal(signedInHydrated.response.status, 200);
	assert.equal(signedInHydrated.response.headers.get('etag'), updatedOwnerEtag);
	const signedInHydratedBody = (await signedInHydrated.response.json()) as {
		user: { id: string; householdId: string };
		state: { pantry: Array<{ id: string }> };
		etag: string;
	};
	assert.equal(signedInHydratedBody.user.id, registerBody.user.id);
	assert.equal(signedInHydratedBody.etag, updatedOwnerEtag);
	assert.deepEqual(
		signedInHydratedBody.state.pantry.map((item) => item.id),
		['bundled-olive-oil']
	);

	// Local login returns user, state, and ETag in one 200 response.
	const loginJar = cookieJar();
	const loginRes = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.POST,
		jar: loginJar,
		body: {
			action: 'login',
			email: 'hydrated-owner@example.test',
			password: 'bundled-hydration-password-123'
		}
	});
	assert.equal(loginRes.response.status, 200);
	assert.equal(loginRes.response.headers.get('etag'), updatedOwnerEtag);
	const loginBody = (await loginRes.response.json()) as {
		user: { id: string; householdId: string };
		state: { pantry: Array<{ id: string }> };
		etag: string;
	};
	assert.equal(loginBody.user.id, registerBody.user.id);
	assert.equal(loginBody.etag, updatedOwnerEtag);
	assert.deepEqual(
		loginBody.state.pantry.map((item) => item.id),
		['bundled-olive-oil']
	);

	// Household join and leave bundle updated user identity, household kitchen state, ETag, and roster.
	const inviteRes = await invokeHookedRoute({
		path: '/api/household',
		handler: householdApiRoute.POST,
		jar: ownerJar,
		body: { action: 'createInvite' }
	});
	assert.equal(inviteRes.response.status, 200);
	const { inviteCode } = (await inviteRes.response.json()) as { inviteCode: string };

	const memberJar = cookieJar();
	const memberReg = await invokeHookedRoute({
		path: '/api/auth',
		handler: authApiRoute.POST,
		jar: memberJar,
		body: {
			action: 'register',
			name: 'Hydrated Member',
			email: 'hydrated-member@example.test',
			password: 'bundled-hydration-password-456'
		}
	});
	const memberOriginal = (await memberReg.response.json()) as {
		user: { id: string; householdId: string };
	};

	const joinRes = await invokeHookedRoute({
		path: '/api/household',
		handler: householdApiRoute.POST,
		jar: memberJar,
		body: { action: 'join', code: inviteCode }
	});
	assert.equal(joinRes.response.status, 200);
	const joinEtag = joinRes.response.headers.get('etag');
	assert.ok(joinEtag);
	const joinBody = (await joinRes.response.json()) as {
		user: { id: string; householdId: string };
		state: { pantry: Array<{ id: string }> };
		etag: string;
		members: Array<{ id: string }>;
		canManage: boolean;
	};
	assert.equal(joinBody.user.id, memberOriginal.user.id);
	assert.equal(joinBody.user.householdId, registerBody.user.householdId);
	assert.equal(joinBody.etag, joinEtag);
	const memberStateRes = await invokeHookedRoute({
		path: '/api/state',
		handler: stateApiRoute.GET,
		jar: memberJar
	});
	assert.equal(memberStateRes.response.headers.get('etag'), joinEtag);
	assert.deepEqual(
		joinBody.state.pantry.map((item) => item.id),
		['bundled-olive-oil']
	);
	assert.equal(joinBody.members.length, 2);
	assert.equal(joinBody.canManage, false);

	const leaveRes = await invokeHookedRoute({
		path: '/api/household',
		handler: householdApiRoute.POST,
		jar: memberJar,
		body: { action: 'leave' }
	});
	assert.equal(leaveRes.response.status, 200);
	const leaveEtag = leaveRes.response.headers.get('etag');
	assert.ok(leaveEtag);
	const leaveBody = (await leaveRes.response.json()) as {
		user: { id: string; householdId: string };
		state: { pantry: Array<{ id: string }> };
		etag: string;
		members: Array<{ id: string }>;
		canManage: boolean;
	};
	assert.equal(leaveBody.user.id, memberOriginal.user.id);
	assert.notEqual(leaveBody.user.householdId, registerBody.user.householdId);
	assert.notEqual(leaveBody.user.householdId, memberOriginal.user.householdId);
	assert.equal(leaveBody.etag, leaveEtag);
	assert.equal(leaveBody.state.pantry.length, 0);
	assert.equal(leaveBody.members.length, 1);
	assert.equal(leaveBody.canManage, true);
});

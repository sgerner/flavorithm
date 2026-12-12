import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
	EXPECTED_HOUSEHOLD_ID_PARAM,
	EXPECTED_USER_ID_PARAM,
	HOUSEHOLD_ID_HEADER,
	IDENTITY_MISMATCH_CODE,
	USER_ID_HEADER,
	identityHeaders
} from '../src/lib/identity-headers.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
process.env.FLAVORITHM_AUTH_MODE = 'local';
const backendPath: string = '../src/lib/server/db.ts';
const backend = await import(backendPath);
const { handle } = await import('../src/hooks.server.ts');
const route = await import('../src/routes/api/state/+server.ts');
const authRoute = await import('../src/routes/api/auth/+server.ts');
const householdRoute = await import('../src/routes/api/household/+server.ts');
const exportRoute = await import('../src/routes/api/export/+server.ts');
const modelsRoute = await import('../src/routes/api/models/+server.ts');
const aiRoute = await import('../src/routes/api/ai/+server.ts');
const importRoute = await import('../src/routes/api/recipe-import/+server.ts');
const chatgptRoute = await import('../src/routes/api/connections/chatgpt/+server.ts');
const chatgptCallbackRoute =
	await import('../src/routes/api/connections/chatgpt/callback/+server.ts');
const voiceRoute = await import('../src/routes/api/voice/+server.ts');
const coverUploadRoute = await import('../src/routes/api/recipe-covers/+server.ts');
const coverDownloadRoute = await import('../src/routes/api/recipe-covers/[id]/+server.ts');
const { storeCover } = await import('../src/lib/server/recipe-covers.ts');

test('state writes reject snapshots from another account or household even with a fresh ETag', async () => {
	const { user } = await backend.registerUser(
		'Queue user',
		'queue@example.test',
		'a sufficiently long password'
	);
	const state = backend.getState(user);
	const etag = backend.getStateEtag(user);
	for (const mismatch of [
		{ expectedUserId: 'another' },
		{ expectedHouseholdId: 'departed-home' }
	]) {
		const response = await route.PUT({
			locals: { user },
			request: new Request('https://flavorithm.example/api/state', {
				method: 'PUT',
				headers: {
					origin: 'https://flavorithm.example',
					'content-type': 'application/json',
					'if-match': etag
				},
				body: JSON.stringify({ state, ...mismatch })
			})
		} as never);
		assert.equal(response.status, 409);
		const payload = await response.json();
		assert.equal(payload.code, IDENTITY_MISMATCH_CODE);
		assert.equal(backend.getStateEtag(user), etag);
	}
	const response = await route.GET({ locals: { user } } as never);
	const result = await response.json();
	assert.equal(result.userId, user.id);
	assert.equal(result.householdId, user.householdId);
});

async function dispatchThroughHooks(options: {
	url: string;
	method?: string;
	token?: string;
	headers?: Record<string, string>;
	body?: BodyInit | null;
	handler: (event: Record<string, unknown>) => Promise<Response> | Response;
	params?: Record<string, string>;
	clientAddress?: string;
}): Promise<Response> {
	const fullUrl = new URL(options.url, 'https://flavorithm.example');
	const headers = new Headers(options.headers);
	if ((options.method ?? 'GET') !== 'GET' && (options.method ?? 'GET') !== 'HEAD') {
		if (!headers.has('Origin')) headers.set('Origin', 'https://flavorithm.example');
	}
	const request = new Request(fullUrl, {
		method: options.method ?? 'GET',
		headers,
		body: options.body
	});
	const cookieStore = new Map<string, string>();
	if (options.token) cookieStore.set('flavorithm_session', options.token);
	return handle({
		event: {
			request,
			url: fullUrl,
			params: options.params ?? {},
			getClientAddress: () => options.clientAddress ?? '198.51.100.12',
			cookies: {
				get: (name: string) => cookieStore.get(name),
				set: (name: string, value: string) => {
					cookieStore.set(name, value);
				},
				delete: (name: string) => {
					cookieStore.delete(name);
				}
			},
			locals: { user: null, authMode: 'invalid' }
		},
		resolve: async (resolvedEvent: Record<string, unknown>) =>
			options.handler({
				...resolvedEvent,
				params: options.params ?? {},
				getClientAddress: () => options.clientAddress ?? '198.51.100.12'
			})
	} as never);
}

test('hooks.server.ts and route handlers reject stale-tab identity mismatches with 409 before mutating households, sessions, or rate limits', async () => {
	const ownerReg = await backend.registerUser(
		'Shared Owner',
		'shared-owner@example.test',
		'shared owner passphrase long'
	);
	const memberReg = await backend.registerUser(
		'Shared Member',
		'shared-member@example.test',
		'shared member passphrase long'
	);
	const otherReg = await backend.registerUser(
		'Second Account',
		'second-account@example.test',
		'second account passphrase long'
	);

	// Set sensitive allergies on Second Account to verify zero wire leakage on stale export.
	const otherState = backend.getState(otherReg.user)!;
	otherState.preferences.allergies = 'Peanuts, tree nuts, shellfish';
	backend.saveState(otherReg.user, otherState, {
		ifMatch: backend.getStateEtag(otherReg.user),
		ifNoneMatch: null
	});

	// Join Shared Member into Shared Owner's household, then have Shared Member leave in "Tab B".
	const invite = backend.createHouseholdInvite(ownerReg.user);
	const joinedMember = backend.joinHousehold(memberReg.user, invite.inviteCode, {
		confirmReplace: true
	});
	assert.equal(joinedMember.householdId, ownerReg.user.householdId);
	const sharedHouseholdId = ownerReg.user.householdId;

	const departedMember = backend.leaveHousehold(joinedMember);
	assert.notEqual(departedMember.householdId, sharedHouseholdId);
	const countHouseholds = () =>
		(
			backend.getDatabase().prepare('SELECT COUNT(*) AS count FROM households').get() as {
				count: number;
			}
		).count;
	const householdsBefore = countHouseholds();

	// Scenario 1a: Stale Tab A still thinks member is in sharedHouseholdId and posts leave.
	const staleLeave = await dispatchThroughHooks({
		url: '/api/household',
		method: 'POST',
		token: memberReg.token,
		headers: {
			'Content-Type': 'application/json',
			...identityHeaders({ id: departedMember.id, householdId: sharedHouseholdId })
		},
		body: JSON.stringify({ action: 'leave' }),
		handler: (event) => householdRoute.POST(event as never)
	});
	assert.equal(staleLeave.status, 409);
	assert.equal(staleLeave.headers.get('cache-control'), 'no-store, max-age=0');
	assert.equal((await staleLeave.json()).code, IDENTITY_MISMATCH_CODE);
	assert.equal(countHouseholds(), householdsBefore);
	assert.equal(
		backend.getUserFromSession(memberReg.token)?.householdId,
		departedMember.householdId
	);

	// Scenario 1b: Stale Tab A submits confirmReplace join while cookie now belongs to Second Account.
	const freshInvite = backend.createHouseholdInvite(ownerReg.user);
	const staleConfirmJoin = await dispatchThroughHooks({
		url: '/api/household',
		method: 'POST',
		token: otherReg.token,
		headers: {
			'Content-Type': 'application/json',
			...identityHeaders({ id: departedMember.id, householdId: departedMember.householdId })
		},
		body: JSON.stringify({
			action: 'join',
			code: freshInvite.inviteCode,
			confirmReplace: true
		}),
		handler: (event) => householdRoute.POST(event as never)
	});
	assert.equal(staleConfirmJoin.status, 409);
	assert.equal((await staleConfirmJoin.json()).code, IDENTITY_MISMATCH_CODE);
	assert.equal(backend.getUserFromSession(otherReg.token)?.householdId, otherReg.user.householdId);
	assert.equal(
		backend.getState(otherReg.user)?.preferences.allergies,
		'Peanuts, tree nuts, shellfish'
	);

	// Direct route body precondition on POST /api/household also rejects before consumeRateLimit.
	const bodyMismatchHousehold = await householdRoute.POST({
		locals: { user: otherReg.user },
		url: new URL('https://flavorithm.example/api/household'),
		getClientAddress: () => '198.51.100.88',
		request: new Request('https://flavorithm.example/api/household', {
			method: 'POST',
			headers: {
				Origin: 'https://flavorithm.example',
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				action: 'leave',
				expectedHouseholdId: sharedHouseholdId
			})
		})
	} as never);
	assert.equal(bodyMismatchHousehold.status, 409);
	assert.equal((await bodyMismatchHousehold.json()).code, IDENTITY_MISMATCH_CODE);

	// Scenario 2: Cross-account GET /api/export returns 409 without serializing Second Account allergies.
	const staleExport = await dispatchThroughHooks({
		url: '/api/export',
		token: otherReg.token,
		headers: identityHeaders({ id: departedMember.id, householdId: departedMember.householdId }),
		handler: (event) => exportRoute.GET(event as never)
	});
	assert.equal(staleExport.status, 409);
	assert.equal(staleExport.headers.get('cache-control'), 'no-store, max-age=0');
	const rawExportText = await staleExport.text();
	assert.doesNotMatch(rawExportText, /Peanuts|shellfish|second-account@example\.test/i);
	assert.equal(JSON.parse(rawExportText).code, IDENTITY_MISMATCH_CODE);

	// Session-bound POST /api/auth actions (logout, deleteAccount, requestEmailVerification) reject stale tabs
	// without revoking the active session or consuming rate-limit buckets.
	for (const body of [
		{ action: 'logout' },
		{ action: 'deleteAccount', password: 'second account passphrase long' },
		{
			action: 'changePassword',
			currentPassword: 'second account passphrase long',
			newPassword: 'replacement passphrase long'
		},
		{ action: 'updateAccountProfile', name: 'Renamed By Stale Tab' },
		{ action: 'requestEmailVerification' }
	]) {
		const res = await dispatchThroughHooks({
			url: '/api/auth',
			method: 'POST',
			token: otherReg.token,
			clientAddress: '198.51.100.77',
			headers: {
				'Content-Type': 'application/json',
				[USER_ID_HEADER]: departedMember.id,
				[HOUSEHOLD_ID_HEADER]: departedMember.householdId
			},
			body: JSON.stringify(body),
			handler: (event) => authRoute.POST(event as never)
		});
		assert.equal(res.status, 409);
		assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
		assert.equal((await res.json()).code, IDENTITY_MISMATCH_CODE);
		assert.equal(backend.getUserFromSession(otherReg.token)?.id, otherReg.user.id);
	}

	// Verify rate-limit buckets for auth-ip, email-verify-user, delete-account, change-password, and account-profile were NOT touched
	// by 409 rejections (a limit=1 probe succeeds only when the bucket has 0 prior hits).
	assert.doesNotThrow(() => backend.consumeRateLimit('auth-ip:198.51.100.77', 1, 60_000));
	assert.doesNotThrow(() =>
		backend.consumeRateLimit(`email-verify-user:${otherReg.user.id}`, 1, 60_000)
	);
	assert.doesNotThrow(() =>
		backend.consumeRateLimit(`delete-account:${otherReg.user.id}`, 1, 60_000)
	);

	// Exempt auth endpoints succeed even when stale X-Flavorithm-* headers are sent.
	const authDiscovery = await dispatchThroughHooks({
		url: '/api/auth',
		token: otherReg.token,
		headers: identityHeaders({ id: 'stale-user', householdId: 'stale-household' }),
		handler: (event) => authRoute.GET(event as never)
	});
	assert.equal(authDiscovery.status, 200);
	assert.equal((await authDiscovery.json()).user.id, otherReg.user.id);

	const relogin = await dispatchThroughHooks({
		url: '/api/auth',
		method: 'POST',
		token: memberReg.token,
		headers: {
			'Content-Type': 'application/json',
			...identityHeaders({ id: memberReg.user.id, householdId: departedMember.householdId })
		},
		body: JSON.stringify({
			action: 'login',
			email: 'second-account@example.test',
			password: 'second account passphrase long'
		}),
		handler: (event) => authRoute.POST(event as never)
	});
	assert.equal(relogin.status, 200);
	assert.equal((await relogin.json()).user.id, otherReg.user.id);
});

test('AI, models, recipe-import, connections, voice, state, and cover endpoints enforce preconditions and preserve Cache-Control contracts', async () => {
	const userAReg = await backend.registerUser(
		'Catalog Cook A',
		'catalog-a@example.test',
		'catalog cook alpha passphrase'
	);
	const userBReg = await backend.registerUser(
		'Catalog Cook B',
		'catalog-b@example.test',
		'catalog cook bravo passphrase'
	);

	// GET /api/models: 409 no-store on mismatch vs 200 private, max-age=3600 when matched or omitted.
	const staleModels = await dispatchThroughHooks({
		url: `/api/models?${EXPECTED_USER_ID_PARAM}=${encodeURIComponent(userAReg.user.id)}`,
		token: userBReg.token,
		handler: (event) => modelsRoute.GET(event as never)
	});
	assert.equal(staleModels.status, 409);
	assert.equal(staleModels.headers.get('cache-control'), 'no-store, max-age=0');
	assert.equal((await staleModels.json()).code, IDENTITY_MISMATCH_CODE);

	const validModels = await dispatchThroughHooks({
		url: '/api/models',
		token: userBReg.token,
		headers: identityHeaders(userBReg.user),
		handler: (event) => modelsRoute.GET(event as never)
	});
	assert.equal(validModels.status, 200);
	assert.equal(validModels.headers.get('cache-control'), 'private, max-age=3600');

	// GET /api/state: omitted preconditions succeed (initial hydration), mismatched headers return 409.
	const hydratedState = await dispatchThroughHooks({
		url: '/api/state',
		token: userBReg.token,
		handler: (event) => route.GET(event as never)
	});
	assert.equal(hydratedState.status, 200);

	const staleStateGet = await dispatchThroughHooks({
		url: '/api/state',
		token: userBReg.token,
		headers: { [HOUSEHOLD_ID_HEADER]: userAReg.user.householdId },
		handler: (event) => route.GET(event as never)
	});
	assert.equal(staleStateGet.status, 409);
	assert.equal((await staleStateGet.json()).code, IDENTITY_MISMATCH_CODE);

	// POST /api/ai, POST /api/recipe-import, GET/POST /api/connections/chatgpt, GET/POST /api/voice
	// reject mismatched headers and JSON bodies before touching rate limits.
	const guardedCalls: Array<{
		name: string;
		url: string;
		method: string;
		body?: BodyInit;
		contentType?: string;
		handler: (event: Record<string, unknown>) => Promise<Response> | Response;
	}> = [
		{
			name: 'POST /api/ai',
			url: '/api/ai',
			method: 'POST',
			contentType: 'application/json',
			body: JSON.stringify({ action: 'generate', expectedUserId: userAReg.user.id }),
			handler: (event) => aiRoute.POST(event as never)
		},
		{
			name: 'POST /api/recipe-import',
			url: '/api/recipe-import',
			method: 'POST',
			contentType: 'application/json',
			body: JSON.stringify({
				url: 'https://example.com/recipe',
				expectedHouseholdId: userAReg.user.householdId
			}),
			handler: (event) => importRoute.POST(event as never)
		},
		{
			name: 'GET /api/connections/chatgpt',
			url: `/api/connections/chatgpt?${EXPECTED_HOUSEHOLD_ID_PARAM}=${encodeURIComponent(userAReg.user.householdId)}`,
			method: 'GET',
			handler: (event) => chatgptRoute.GET(event as never)
		},
		{
			name: 'POST /api/connections/chatgpt',
			url: '/api/connections/chatgpt',
			method: 'POST',
			contentType: 'application/json',
			body: JSON.stringify({ action: 'disconnect', expectedUserId: userAReg.user.id }),
			handler: (event) => chatgptRoute.POST(event as never)
		},
		{
			name: 'GET /api/voice',
			url: '/api/voice',
			method: 'GET',
			handler: (event) => voiceRoute.GET(event as never)
		},
		{
			name: 'POST /api/voice',
			url: '/api/voice',
			method: 'POST',
			body: new FormData(),
			handler: (event) => voiceRoute.POST(event as never)
		},
		{
			name: 'POST /api/recipe-covers',
			url: '/api/recipe-covers',
			method: 'POST',
			contentType: 'image/jpeg',
			body: new Uint8Array([1, 2, 3]),
			handler: (event) => coverUploadRoute.POST(event as never)
		}
	];

	for (const entry of guardedCalls) {
		const res = await dispatchThroughHooks({
			url: entry.url,
			method: entry.method,
			token: userBReg.token,
			clientAddress: '198.51.100.200',
			headers: {
				...(entry.contentType ? { 'Content-Type': entry.contentType } : {}),
				...(entry.name.includes('voice') || entry.name.includes('recipe-covers')
					? identityHeaders(userAReg.user)
					: {})
			},
			body: entry.body,
			handler: entry.handler
		});
		assert.equal(res.status, 409, `${entry.name} should return 409 on stale identity`);
		assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
		assert.equal((await res.json()).code, IDENTITY_MISMATCH_CODE);
	}

	// Limit=1 probes confirm zero rate-limit quota was consumed across AI, import, ChatGPT, and voice buckets.
	for (const key of [
		`ai-user:${userBReg.user.id}`,
		'recipe-import-ip:198.51.100.200',
		`recipe-import-user:${userBReg.user.id}`,
		'chatgpt-connection-ip:198.51.100.200',
		`chatgpt-disconnect:${userBReg.user.id}`,
		`voice:${userBReg.user.id}`
	]) {
		assert.doesNotThrow(() => backend.consumeRateLimit(key, 1, 60_000));
	}

	// Direct POST /api/recipe-import keeps 409 identity_mismatch distinct from provider_auth / chatgpt_reauth_required / 503 host_ai_unavailable.
	const directImportMismatch = await importRoute.POST({
		locals: { user: userBReg.user },
		url: new URL('https://flavorithm.example/api/recipe-import'),
		getClientAddress: () => '198.51.100.201',
		fetch: globalThis.fetch,
		request: new Request('https://flavorithm.example/api/recipe-import', {
			method: 'POST',
			headers: {
				Origin: 'https://flavorithm.example',
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				url: 'https://example.com/recipe',
				usePersonalAI: false,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: 'host',
				expectedUserId: userAReg.user.id
			})
		})
	} as never);
	assert.equal(directImportMismatch.status, 409);
	assert.deepEqual(await directImportMismatch.json(), {
		error: 'Your account or household changed. Reload the latest kitchen and try again.',
		code: IDENTITY_MISMATCH_CODE
	});
	assert.doesNotThrow(() => backend.consumeRateLimit('recipe-import-ip:198.51.100.201', 1, 60_000));

	// Exempt OAuth callback and cover image downloads bypass tab-identity headers and preserve headers.
	const callbackRes = await dispatchThroughHooks({
		url: '/api/connections/chatgpt/callback',
		token: userBReg.token,
		headers: identityHeaders(userAReg.user),
		handler: (event) => chatgptCallbackRoute.GET(event as never)
	});
	assert.notEqual(callbackRes.status, 409);

	const jpeg = await sharp({
		create: { width: 32, height: 32, channels: 3, background: '#336655' }
	})
		.jpeg()
		.toBuffer();
	const coverUrl = await storeCover(userBReg.user.householdId, jpeg, userBReg.user.id);
	const coverId = coverUrl.split('/').at(-1)!;
	const coverGet = await dispatchThroughHooks({
		url: coverUrl,
		token: userBReg.token,
		params: { id: coverId },
		headers: identityHeaders(userAReg.user),
		handler: (event) => coverDownloadRoute.GET(event as never)
	});
	assert.equal(coverGet.status, 200);
	assert.equal(coverGet.headers.get('cache-control'), 'private, no-store');
});

test('GET /api/state and GET /api/auth?hydrate=1 read state and ETag in one query and enforce stale household and missing user errors', async () => {
	const { user } = await backend.registerUser(
		'Hydrate Single Query',
		'hydrate-single-query@example.test',
		'hydrate single query password'
	);
	const expectedEtag = backend.getStateEtag(user);

	const db = backend.getDatabase();
	const originalPrepare = db.prepare.bind(db);
	const countQueries = async <T>(
		fn: () => Promise<T> | T
	): Promise<{ result: T; queries: number }> => {
		let queries = 0;
		db.prepare = ((...args: Parameters<typeof originalPrepare>) => {
			queries += 1;
			return originalPrepare(...args);
		}) as typeof db.prepare;
		try {
			return { result: await fn(), queries };
		} finally {
			db.prepare = originalPrepare;
		}
	};

	const { result: stateRes, queries: stateQueries } = await countQueries(() =>
		route.GET({ locals: { user } } as never)
	);
	assert.equal(stateQueries, 1);
	assert.equal(stateRes.status, 200);
	assert.equal(stateRes.headers.get('etag'), expectedEtag);
	const stateBody = await stateRes.json();
	assert.ok(stateBody.state);
	assert.equal(stateBody.userId, user.id);
	assert.equal(stateBody.householdId, user.householdId);

	const { result: authRes, queries: authQueries } = await countQueries(() =>
		authRoute.GET({
			locals: { user, authMode: 'local' },
			url: new URL('https://flavorithm.example/api/auth?hydrate=1')
		} as never)
	);
	assert.equal(authQueries, 1);
	assert.equal(authRes.status, 200);
	assert.equal(authRes.headers.get('etag'), expectedEtag);
	const authBody = await authRes.json();
	assert.equal(authBody.etag, expectedEtag);
	assert.deepEqual(authBody.state, stateBody.state);

	// Stale household on locals.user returns 409 IDENTITY_MISMATCH_CODE from getStateWithEtag
	const staleHouseholdRes = await route.GET({
		locals: { user: { ...user, householdId: 'stale-household-id' } }
	} as never);
	assert.equal(staleHouseholdRes.status, 409);
	assert.equal((await staleHouseholdRes.json()).code, IDENTITY_MISMATCH_CODE);

	// Missing user on locals.user returns 401 Authentication required from getStateWithEtag
	const missingUserRes = await route.GET({
		locals: { user: { ...user, id: 'missing-user-id' } }
	} as never);
	assert.equal(missingUserRes.status, 401);
	assert.deepEqual(await missingUserRes.json(), { error: 'Authentication required' });

	// Missing household_state omits the ETag header
	db.prepare('DELETE FROM household_state WHERE household_id = ?').run(user.householdId);
	const emptyStateRes = await route.GET({ locals: { user } } as never);
	assert.equal(emptyStateRes.status, 200);
	assert.equal(emptyStateRes.headers.get('etag'), null);
	assert.equal((await emptyStateRes.json()).state, null);
});

import assert from 'node:assert/strict';
import { waitForExternalServer, withSmokeServer } from './smoke-server.mjs';

// A disposable built-server test. This is a fixture secret, never a deployment credential.
const externalUrl = process.env.FLAVORITHM_SMOKE_URL?.trim();
const secret =
	process.env.FLAVORITHM_PROXY_SHARED_SECRET ||
	'test-only-proxy-boundary-secret-do-not-use-in-production';
const origin = process.env.ORIGIN
	? new URL(process.env.ORIGIN).origin
	: 'https://kitchen.example.test';

/**
 * @param {string} subject
 * @param {string} [email]
 * @returns {Record<string, string>}
 */
const identity = (subject, email = `${subject}@example.test`) => ({
	'x-flavorithm-proxy-secret': secret,
	'x-authentik-uid': subject,
	'x-authentik-email': email,
	'x-authentik-name': 'SSO Test User'
});

/**
 * @typedef {object} SsoJsonPayload
 * @property {import('../src/lib/types.ts').User | null} user
 * @property {import('../src/lib/types.ts').AppState} state
 */

/**
 * @param {Response} response
 * @returns {Promise<SsoJsonPayload>}
 */
async function readJsonPayload(response) {
	const payload = await response.json();
	assert.ok(Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload));
	return /** @type {SsoJsonPayload} */ (payload);
}

/**
 * @param {string} address
 */
async function runSsoSmokeSuite(address) {
	/**
	 * @param {string} path
	 * @param {Record<string, string | null | undefined>} [headers]
	 * @param {unknown} [body]
	 * @param {string} [method]
	 */
	async function request(path, headers = {}, body = undefined, method = body ? 'POST' : 'GET') {
		/** @type {Record<string, string>} */
		const extraHeaders = {};
		for (const [key, value] of Object.entries(headers)) {
			if (typeof value === 'string') extraHeaders[key] = value;
		}
		return fetch(address + path, {
			method,
			redirect: 'manual',
			headers: {
				Origin: origin,
				...(body ? { 'Content-Type': 'application/json' } : {}),
				...extraHeaders
			},
			body: body ? JSON.stringify(body) : undefined
		});
	}

	assert.equal((await request('/api/state')).status, 401);
	assert.equal((await readJsonPayload(await request('/api/auth'))).user, null);
	assert.equal((await request('/')).status, 403);
	const spoof = identity('first');
	delete spoof['x-flavorithm-proxy-secret'];
	assert.equal((await request('/api/state', spoof)).status, 401);
	assert.equal(
		(await request('/api/state', { ...identity('first'), 'x-flavorithm-proxy-secret': 'wrong' }))
			.status,
		401
	);
	assert.equal((await request('/api/state', { 'x-flavorithm-proxy-secret': secret })).status, 401);

	const firstResponse = await request('/api/auth', identity('first'));
	assert.equal(firstResponse.status, 200);
	assert.match(firstResponse.headers.get('cache-control') ?? '', /no-store/);
	const first = (await readJsonPayload(firstResponse)).user;
	assert.ok(first);
	const cookie = firstResponse.headers.get('set-cookie')?.split(';')[0];
	assert.ok(cookie, 'SSO creates a session binding for model connections');
	assert.equal(first.email, 'first@example.test');
	const same = await request('/api/auth', identity('first'));
	assert.equal((await readJsonPayload(same)).user?.id, first.id);
	const seeded = await request('/api/state', identity('first'));
	assert.equal((await readJsonPayload(seeded)).state.recipes.length, 8);
	const home = await request('/', identity('first'));
	assert.equal(home.status, 200);
	assert.match(home.headers.get('cache-control') ?? '', /no-store/);
	assert.equal(
		(await request('/api/state', { Cookie: cookie })).status,
		401,
		'cookie cannot replace proxy verification'
	);
	assert.equal(
		(await request('/api/state', identity('other', first.email))).status,
		401,
		'email alone cannot link an identity'
	);
	const secondResponse = await request('/api/auth', { ...identity('second'), Cookie: cookie });
	assert.equal(secondResponse.status, 200);
	const second = (await readJsonPayload(secondResponse)).user;
	assert.ok(second);
	assert.notEqual(second.id, first.id);
	assert.notEqual(second.householdId, first.householdId);
	for (const action of [
		'login',
		'register',
		'changePassword',
		'updateAccountProfile',
		'requestPasswordReset',
		'resetPassword',
		'requestEmailVerification',
		'verifyEmail',
		'deleteAccount'
	]) {
		assert.equal(
			(await request('/api/auth', identity('first'), { action })).status,
			403,
			`local ${action} disabled`
		);
	}
	const currentState = await request('/api/state', identity('second'));
	const { state } = await readJsonPayload(currentState);
	const staleWrite = await request(
		'/api/state',
		{ ...identity('second'), 'If-Match': currentState.headers.get('etag') },
		{
			state,
			expectedUserId: first.id,
			expectedHouseholdId: first.householdId
		},
		'PUT'
	);
	assert.equal(staleWrite.status, 409);
	assert.equal((await request('/api/connections/chatgpt', identity('first'))).status, 200);
	console.log(
		'SSO smoke passed: automatic provisioning, trusted proxy boundary, cookie bypass rejection, account isolation, local-auth blocking, and seeded state.'
	);
}

if (externalUrl) {
	const address = new URL(externalUrl).origin;
	await waitForExternalServer(address, { path: '/api/auth', headers: { Origin: origin } });
	await runSsoSmokeSuite(address);
} else {
	await withSmokeServer(
		{
			origin,
			redact: [secret],
			env: {
				FLAVORITHM_DB_PATH: ':memory:',
				FLAVORITHM_AUTH_MODE: 'proxy',
				FLAVORITHM_PROXY_SHARED_SECRET: secret,
				FLAVORITHM_PROXY_SECRET_HEADER: 'x-flavorithm-proxy-secret',
				FLAVORITHM_PROXY_SUBJECT_HEADER: 'x-authentik-uid',
				FLAVORITHM_PROXY_EMAIL_HEADER: 'x-authentik-email',
				FLAVORITHM_PROXY_NAME_HEADER: 'x-authentik-name',
				FLAVORITHM_PROXY_ISSUER: 'smoke:authentik',
				FLAVORITHM_PROXY_LOGOUT_URL: '',
				RESEND_API_KEY: '',
				BRAVE_SEARCH_API_KEY: ''
			}
		},
		async ({ baseUrl }) => {
			await runSsoSmokeSuite(baseUrl);
		}
	);
}

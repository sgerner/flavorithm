import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer, request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { waitForExternalServer, withSmokeServer } from './smoke-server.mjs';

// A disposable built-server test. These are fixture secrets, never deployment credentials.
const externalUrl = process.env.FLAVORITHM_SMOKE_URL?.trim();
const proxySecret =
	process.env.FLAVORITHM_PROXY_SHARED_SECRET ||
	'test-only-proxy-boundary-secret-do-not-use-in-production';
const origin = process.env.ORIGIN
	? new URL(process.env.ORIGIN).origin
	: 'https://kitchen.example.test';
const oidcClientId = process.env.FLAVORITHM_OIDC_CLIENT_ID?.trim() || 'flavorithm-smoke-client';
const oidcClientSecret =
	process.env.FLAVORITHM_OIDC_CLIENT_SECRET?.trim() || randomBytes(24).toString('hex');

const BLOCKED_LOCAL_AUTH_ACTIONS = [
	'login',
	'register',
	'changePassword',
	'updateAccountProfile',
	'requestPasswordReset',
	'resetPassword',
	'requestEmailVerification',
	'verifyEmail',
	'deleteAccount'
];

/**
 * @param {string} subject
 * @param {string} [email]
 * @returns {Record<string, string>}
 */
const proxyIdentity = (subject, email = `${subject}@example.test`) => ({
	'x-flavorithm-proxy-secret': proxySecret,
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
 * @typedef {object} AuthMetaPayload
 * @property {string} authMode
 * @property {string | null} loginUrl
 * @property {string | null} logoutUrl
 */

/**
 * @typedef {object} OidcAuthCodeRecord
 * @property {string} codeChallenge
 * @property {string} nonce
 * @property {string} redirectUri
 * @property {string} clientId
 * @property {string} subject
 * @property {string} email
 * @property {string} name
 */

/**
 * @typedef {object} OidcAccessTokenRecord
 * @property {string} sub
 * @property {string} email
 * @property {string} name
 * @property {boolean} email_verified
 */

/**
 * @typedef {object} MockOidcProviderHandle
 * @property {string} issuer
 * @property {string} caPem
 * @property {string} caFile
 * @property {() => Promise<void>} close
 */

/**
 * @param {number} length
 * @returns {Buffer}
 */
function derLength(length) {
	if (length < 0x80) return Buffer.from([length]);
	if (length < 0x100) return Buffer.from([0x81, length]);
	if (length < 0x10000) return Buffer.from([0x82, (length >> 8) & 0xff, length & 0xff]);
	throw new Error(`Unsupported DER length: ${length}`);
}

/**
 * @param {number} tag
 * @param {Buffer} content
 * @returns {Buffer}
 */
function derTag(tag, content) {
	return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

/**
 * @param {Buffer[]} items
 * @returns {Buffer}
 */
function derSequence(items) {
	return derTag(0x30, Buffer.concat(items));
}

/**
 * @param {Buffer[]} items
 * @returns {Buffer}
 */
function derSet(items) {
	return derTag(0x31, Buffer.concat(items));
}

/**
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function derInteger(bytes) {
	let start = 0;
	while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
	const trimmed = bytes.subarray(start);
	const needsSignPad = (trimmed[0] ?? 0) >= 0x80;
	return derTag(0x02, needsSignPad ? Buffer.concat([Buffer.from([0x00]), trimmed]) : trimmed);
}

/**
 * @param {Buffer} bytes
 * @param {number} [unusedBits]
 * @returns {Buffer}
 */
function derBitString(bytes, unusedBits = 0) {
	return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

/**
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function derOctetString(bytes) {
	return derTag(0x04, bytes);
}

/**
 * @param {number[]} oidBytes
 * @returns {Buffer}
 */
function derOid(oidBytes) {
	return derTag(0x06, Buffer.from(oidBytes));
}

/**
 * @param {Date} date
 * @returns {Buffer}
 */
function derUtcTime(date) {
	const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
	const yy = pad(date.getUTCFullYear() % 100);
	const mm = pad(date.getUTCMonth() + 1);
	const dd = pad(date.getUTCDate());
	const hh = pad(date.getUTCHours());
	const mi = pad(date.getUTCMinutes());
	const ss = pad(date.getUTCSeconds());
	return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

/**
 * Generate a disposable self-signed X.509 v3 CA/server certificate for `127.0.0.1` and `localhost`.
 *
 * @returns {{ certPem: string; keyPem: string }}
 */
function generateSelfSignedLoopbackCert() {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
	const keyPem = String(privateKey.export({ type: 'pkcs8', format: 'pem' }));

	const sha256WithRsaAlg = derSequence([
		derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
		Buffer.from([0x05, 0x00])
	]);

	const commonNameRdn = derSequence([
		derSet([
			derSequence([derOid([0x55, 0x04, 0x03]), derTag(0x0c, Buffer.from('127.0.0.1', 'utf8'))])
		])
	]);

	const now = Date.now();
	const notBefore = new Date(now - 5 * 60 * 1000);
	const notAfter = new Date(now + 24 * 60 * 60 * 1000);
	const validity = derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]);

	const basicConstraintsExt = derSequence([
		derOid([0x55, 0x1d, 0x13]),
		Buffer.from([0x01, 0x01, 0xff]),
		derOctetString(derSequence([Buffer.from([0x01, 0x01, 0xff])]))
	]);

	// digitalSignature (0x80) | keyEncipherment (0x20) | keyCertSign (0x04) = 0xa4 (2 unused trailing bits)
	const keyUsageExt = derSequence([
		derOid([0x55, 0x1d, 0x0f]),
		Buffer.from([0x01, 0x01, 0xff]),
		derOctetString(derBitString(Buffer.from([0xa4]), 2))
	]);

	const sanExt = derSequence([
		derOid([0x55, 0x1d, 0x11]),
		derOctetString(
			derSequence([
				derTag(0x87, Buffer.from([127, 0, 0, 1])),
				derTag(0x82, Buffer.from('localhost', 'ascii'))
			])
		)
	]);

	const extensions = derTag(0xa3, derSequence([basicConstraintsExt, keyUsageExt, sanExt]));
	const serialNumber = derInteger(Buffer.concat([Buffer.from([0x01]), randomBytes(15)]));
	const versionV3 = derTag(0xa0, derInteger(Buffer.from([0x02])));

	const tbsCertificate = derSequence([
		versionV3,
		serialNumber,
		sha256WithRsaAlg,
		commonNameRdn,
		validity,
		commonNameRdn,
		Buffer.from(spkiDer),
		extensions
	]);

	const signature = sign('sha256', tbsCertificate, privateKey);
	const certDer = derSequence([tbsCertificate, sha256WithRsaAlg, derBitString(signature)]);
	const base64Body = certDer.toString('base64').replace(/.{1,64}/g, '$&\n');
	const certPem = `-----BEGIN CERTIFICATE-----\n${base64Body}-----END CERTIFICATE-----\n`;

	return { certPem, keyPem };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<string>}
 */
async function readRequestBody(req) {
	/** @type {Buffer[]} */
	const chunks = [];
	let totalBytes = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		totalBytes += buf.length;
		if (totalBytes > 64 * 1024) {
			throw new Error('Mock OIDC provider request body exceeded 64 KiB.');
		}
		chunks.push(buf);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store'
	});
	res.end(body);
}

/**
 * Start an offline HTTPS OIDC provider bound to `127.0.0.1` on an ephemeral port.
 *
 * @param {{ caFile?: string; expectedClientId?: string; expectedClientSecret?: string }} [options]
 * @returns {Promise<MockOidcProviderHandle>}
 */
async function startMockOidcProvider(options = {}) {
	const { certPem, keyPem } = generateSelfSignedLoopbackCert();
	const ownsTempDir = !options.caFile;
	const tempDir = ownsTempDir ? mkdtempSync(join(tmpdir(), 'flavorithm-oidc-smoke-')) : null;
	const caFile = options.caFile ?? join(/** @type {string} */ (tempDir), 'ca.pem');
	writeFileSync(caFile, certPem, { encoding: 'utf8', mode: 0o644 });
	chmodSync(caFile, 0o644);

	const { privateKey: signingPrivateKey, publicKey: signingPublicKey } = await generateKeyPair(
		'RS256',
		{ modulusLength: 2048 }
	);
	const kid = `smoke-oidc-${randomBytes(6).toString('hex')}`;
	const publicJwk = await exportJWK(signingPublicKey);
	Object.assign(publicJwk, { kid, alg: 'RS256', use: 'sig' });

	/** @type {Map<string, OidcAuthCodeRecord>} */
	const authCodes = new Map();
	/** @type {Map<string, OidcAccessTokenRecord>} */
	const accessTokens = new Map();

	let issuer = '';

	const server = createHttpsServer({ key: keyPem, cert: certPem }, (req, res) => {
		void (async () => {
			const reqUrl = new URL(req.url || '/', issuer || 'https://127.0.0.1');

			if (req.method === 'GET' && reqUrl.pathname === '/.well-known/openid-configuration') {
				sendJson(res, 200, {
					issuer,
					authorization_endpoint: `${issuer}/authorize`,
					token_endpoint: `${issuer}/token`,
					userinfo_endpoint: `${issuer}/userinfo`,
					jwks_uri: `${issuer}/jwks`,
					end_session_endpoint: `${issuer}/logout`,
					response_types_supported: ['code'],
					subject_types_supported: ['public'],
					id_token_signing_alg_values_supported: ['RS256'],
					token_endpoint_auth_methods_supported: [
						'none',
						'client_secret_post',
						'client_secret_basic'
					],
					code_challenge_methods_supported: ['S256']
				});
				return;
			}

			if (req.method === 'GET' && reqUrl.pathname === '/jwks') {
				sendJson(res, 200, { keys: [publicJwk] });
				return;
			}

			if (req.method === 'GET' && reqUrl.pathname === '/authorize') {
				const responseType = reqUrl.searchParams.get('response_type');
				const clientId = reqUrl.searchParams.get('client_id') ?? '';
				const redirectUri = reqUrl.searchParams.get('redirect_uri') ?? '';
				const codeChallenge = reqUrl.searchParams.get('code_challenge') ?? '';
				const codeChallengeMethod = reqUrl.searchParams.get('code_challenge_method') ?? '';
				const state = reqUrl.searchParams.get('state') ?? '';
				const nonce = reqUrl.searchParams.get('nonce') ?? '';
				if (
					responseType !== 'code' ||
					!clientId ||
					!redirectUri ||
					!codeChallenge ||
					codeChallengeMethod !== 'S256' ||
					!state ||
					!nonce
				) {
					sendJson(res, 400, { error: 'invalid_request' });
					return;
				}
				if (options.expectedClientId && clientId !== options.expectedClientId) {
					sendJson(res, 400, { error: 'unauthorized_client' });
					return;
				}
				const code = randomBytes(24).toString('base64url');
				authCodes.set(code, {
					codeChallenge,
					nonce,
					redirectUri,
					clientId,
					subject: 'oidc-smoke-subject',
					email: 'oidc-smoke@example.test',
					name: 'OIDC Smoke User'
				});
				const callback = new URL(redirectUri);
				callback.searchParams.set('code', code);
				callback.searchParams.set('state', state);
				res.writeHead(302, {
					Location: callback.href,
					'Cache-Control': 'no-store'
				});
				res.end();
				return;
			}

			if (req.method === 'POST' && reqUrl.pathname === '/token') {
				const body = await readRequestBody(req);
				const form = new URLSearchParams(body);
				const grantType = form.get('grant_type');
				const code = form.get('code') ?? '';
				const redirectUri = form.get('redirect_uri') ?? '';
				const codeVerifier = form.get('code_verifier') ?? '';
				let clientId = form.get('client_id') ?? '';
				let suppliedSecret = form.get('client_secret') ?? '';

				const authHeader = req.headers.authorization ?? '';
				if (authHeader.startsWith('Basic ')) {
					const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
					const sepIndex = decoded.indexOf(':');
					if (sepIndex !== -1) {
						clientId = decodeURIComponent(decoded.slice(0, sepIndex));
						suppliedSecret = decodeURIComponent(decoded.slice(sepIndex + 1));
					}
				}

				if (grantType !== 'authorization_code' || !code || !codeVerifier) {
					sendJson(res, 400, { error: 'invalid_request' });
					return;
				}

				const record = authCodes.get(code);
				authCodes.delete(code);
				if (!record || record.redirectUri !== redirectUri || record.clientId !== clientId) {
					sendJson(res, 400, { error: 'invalid_grant' });
					return;
				}
				if (options.expectedClientSecret && suppliedSecret !== options.expectedClientSecret) {
					sendJson(res, 401, { error: 'invalid_client' });
					return;
				}

				const computedChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
				if (computedChallenge !== record.codeChallenge) {
					sendJson(res, 400, { error: 'invalid_grant' });
					return;
				}

				const accessToken = randomBytes(24).toString('base64url');
				accessTokens.set(accessToken, {
					sub: record.subject,
					email: record.email,
					name: record.name,
					email_verified: true
				});

				// Omit email and name from the ID token so openid-client exercises /userinfo too.
				const idToken = await new SignJWT({ nonce: record.nonce })
					.setProtectedHeader({ alg: 'RS256', kid })
					.setIssuer(issuer)
					.setSubject(record.subject)
					.setAudience(record.clientId)
					.setIssuedAt()
					.setExpirationTime('10m')
					.sign(signingPrivateKey);

				sendJson(res, 200, {
					access_token: accessToken,
					token_type: 'Bearer',
					expires_in: 600,
					id_token: idToken
				});
				return;
			}

			if (req.method === 'GET' && reqUrl.pathname === '/userinfo') {
				const authHeader = req.headers.authorization ?? '';
				const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
				const profile = token ? accessTokens.get(token) : undefined;
				if (!profile) {
					sendJson(res, 401, { error: 'invalid_token' });
					return;
				}
				sendJson(res, 200, profile);
				return;
			}

			if (req.method === 'GET' && reqUrl.pathname === '/logout') {
				res.writeHead(200, {
					'Content-Type': 'text/plain; charset=utf-8',
					'Cache-Control': 'no-store'
				});
				res.end('Signed out');
				return;
			}

			sendJson(res, 404, { error: 'not_found' });
		})().catch((error) => {
			if (!res.headersSent) {
				sendJson(res, 500, {
					error: 'server_error',
					error_description: error instanceof Error ? error.message : String(error)
				});
			}
		});
	});

	await new Promise((resolveListen, rejectListen) => {
		server.once('error', rejectListen);
		server.listen(0, '127.0.0.1', () => {
			server.off('error', rejectListen);
			resolveListen(undefined);
		});
	});

	const addr = server.address();
	if (!addr || typeof addr === 'string') {
		server.close();
		throw new Error('Failed to resolve mock OIDC provider listen port.');
	}
	issuer = `https://127.0.0.1:${addr.port}`;

	const close = async () => {
		await new Promise((resolveClose) => {
			server.close(() => resolveClose(undefined));
		});
		if (tempDir) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	};

	return { issuer, caPem: certPem, caFile, close };
}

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
 * @param {Response} response
 * @returns {Promise<AuthMetaPayload>}
 */
async function readAuthMeta(response) {
	const payload = await response.json();
	assert.ok(Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload));
	return /** @type {AuthMetaPayload} */ (payload);
}

/**
 * @param {Response} response
 * @param {string} prefix
 * @returns {string | undefined}
 */
function extractCookiePair(response, prefix) {
	const cookies =
		typeof response.headers.getSetCookie === 'function'
			? response.headers.getSetCookie()
			: [response.headers.get('set-cookie')].filter(
					(/** @type {string | null} */ entry) => typeof entry === 'string'
				);
	for (const entry of cookies) {
		const pair = entry.split(';')[0]?.trim();
		if (pair && pair.startsWith(prefix)) return pair;
	}
	return undefined;
}

/**
 * @param {string} address
 */
function createRequester(address) {
	/**
	 * @param {string} path
	 * @param {Record<string, string | null | undefined>} [headers]
	 * @param {unknown} [body]
	 * @param {string} [method]
	 */
	return async function request(
		path,
		headers = {},
		body = undefined,
		method = body ? 'POST' : 'GET'
	) {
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
	};
}

/**
 * @param {URL} targetUrl
 * @param {string | undefined} caPem
 * @returns {Promise<{ statusCode: number; location: string | undefined }>}
 */
async function requestHttpsRedirect(targetUrl, caPem) {
	return new Promise((resolveReq, rejectReq) => {
		const req = httpsRequest(
			targetUrl,
			{
				method: 'GET',
				...(caPem ? { ca: caPem } : {})
			},
			(res) => {
				res.resume();
				res.once('end', () => {
					const rawLocation = res.headers.location;
					resolveReq({
						statusCode: res.statusCode ?? 0,
						location: Array.isArray(rawLocation) ? rawLocation[0] : rawLocation
					});
				});
			}
		);
		req.once('error', rejectReq);
		req.end();
	});
}

/**
 * @param {string} address
 */
async function runProxySmokeSuite(address) {
	const request = createRequester(address);

	assert.equal((await request('/api/state')).status, 401);
	assert.equal((await readJsonPayload(await request('/api/auth'))).user, null);
	assert.equal((await request('/')).status, 403);
	const spoof = proxyIdentity('first');
	delete spoof['x-flavorithm-proxy-secret'];
	assert.equal((await request('/api/state', spoof)).status, 401);
	assert.equal(
		(
			await request('/api/state', {
				...proxyIdentity('first'),
				'x-flavorithm-proxy-secret': 'wrong'
			})
		).status,
		401
	);
	assert.equal(
		(await request('/api/state', { 'x-flavorithm-proxy-secret': proxySecret })).status,
		401
	);

	const firstResponse = await request('/api/auth', proxyIdentity('first'));
	assert.equal(firstResponse.status, 200);
	assert.match(firstResponse.headers.get('cache-control') ?? '', /no-store/);
	const first = (await readJsonPayload(firstResponse)).user;
	assert.ok(first);
	const cookie = extractCookiePair(firstResponse, 'flavorithm_session=');
	assert.ok(cookie, 'SSO creates a session binding for model connections');
	assert.equal(first.email, 'first@example.test');
	const same = await request('/api/auth', proxyIdentity('first'));
	assert.equal((await readJsonPayload(same)).user?.id, first.id);
	const seeded = await request('/api/state', proxyIdentity('first'));
	assert.equal((await readJsonPayload(seeded)).state.recipes.length, 8);
	const home = await request('/', proxyIdentity('first'));
	assert.equal(home.status, 200);
	assert.match(home.headers.get('cache-control') ?? '', /no-store/);
	assert.equal(home.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
	assert.equal(
		(await request('/api/state', { Cookie: cookie })).status,
		401,
		'cookie cannot replace proxy verification'
	);
	assert.equal(
		(await request('/api/state', proxyIdentity('other', first.email))).status,
		401,
		'email alone cannot link an identity'
	);
	const secondResponse = await request('/api/auth', { ...proxyIdentity('second'), Cookie: cookie });
	assert.equal(secondResponse.status, 200);
	const second = (await readJsonPayload(secondResponse)).user;
	assert.ok(second);
	assert.notEqual(second.id, first.id);
	assert.notEqual(second.householdId, first.householdId);
	for (const action of BLOCKED_LOCAL_AUTH_ACTIONS) {
		assert.equal(
			(await request('/api/auth', proxyIdentity('first'), { action })).status,
			403,
			`local ${action} disabled`
		);
	}
	const currentState = await request('/api/state', proxyIdentity('second'));
	const { state } = await readJsonPayload(currentState);
	const staleWrite = await request(
		'/api/state',
		{ ...proxyIdentity('second'), 'If-Match': currentState.headers.get('etag') },
		{
			state,
			expectedUserId: first.id,
			expectedHouseholdId: first.householdId
		},
		'PUT'
	);
	assert.equal(staleWrite.status, 409);
	assert.equal((await request('/api/connections/chatgpt', proxyIdentity('first'))).status, 200);
	console.log(
		'SSO proxy smoke passed: automatic provisioning, trusted proxy boundary, cookie bypass rejection, account isolation, local-auth blocking, and seeded state.'
	);
}

/**
 * @param {string} address
 * @param {{ caPem?: string }} [options]
 */
async function runOidcSmokeSuite(address, options = {}) {
	const request = createRequester(address);
	const caPem =
		options.caPem ??
		(process.env.NODE_EXTRA_CA_CERTS
			? readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8')
			: undefined);

	const metaResponse = await request('/auth/meta');
	assert.equal(metaResponse.status, 200);
	assert.match(metaResponse.headers.get('cache-control') ?? '', /no-store/);
	assert.deepEqual(await readAuthMeta(metaResponse), {
		authMode: 'oidc',
		loginUrl: '/auth/login',
		logoutUrl: '/auth/logout'
	});

	assert.equal((await request('/api/state')).status, 401);
	assert.equal((await readJsonPayload(await request('/api/auth'))).user, null);

	const unauthHtml = await request('/', { Accept: 'text/html' });
	assert.equal(unauthHtml.status, 303);
	assert.equal(unauthHtml.headers.get('location'), `${origin}/auth/login?returnTo=%2F`);

	const loginResponse = await request('/auth/login?returnTo=%2Fpantry');
	assert.equal(loginResponse.status, 302);
	assert.equal(loginResponse.headers.get('cache-control'), 'no-store');
	assert.equal(loginResponse.headers.get('referrer-policy'), 'no-referrer');
	const authorizeLocation = loginResponse.headers.get('location');
	assert.ok(authorizeLocation, 'OIDC login must redirect to provider authorization endpoint');
	const authorizeUrl = new URL(authorizeLocation);
	assert.equal(authorizeUrl.protocol, 'https:');
	assert.equal(authorizeUrl.searchParams.get('response_type'), 'code');
	assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256');
	assert.ok(authorizeUrl.searchParams.get('code_challenge'));
	assert.ok(authorizeUrl.searchParams.get('state'));
	assert.ok(authorizeUrl.searchParams.get('nonce'));
	assert.equal(authorizeUrl.searchParams.get('redirect_uri'), `${origin}/auth/callback`);

	const txnCookie = extractCookiePair(loginResponse, 'flavorithm_oidc_txn_');
	assert.ok(txnCookie, 'OIDC login must set a transaction cookie');

	const mismatchResponse = await request('/auth/callback?code=bad-code&state=wrong-state', {
		Cookie: txnCookie
	});
	assert.equal(mismatchResponse.status, 400);
	assert.equal(mismatchResponse.headers.get('content-type'), 'text/html; charset=utf-8');
	assert.equal(mismatchResponse.headers.get('cache-control'), 'no-store');
	assert.equal(mismatchResponse.headers.get('referrer-policy'), 'no-referrer');
	const mismatchBody = await mismatchResponse.text();
	assert.match(mismatchBody, /Sign-in failed/);

	const idpRedirect = await requestHttpsRedirect(authorizeUrl, caPem);
	assert.equal(idpRedirect.statusCode, 302);
	assert.ok(idpRedirect.location, 'Mock OIDC provider must redirect back to callback');
	const callbackTarget = new URL(idpRedirect.location);
	assert.equal(callbackTarget.origin, origin);
	assert.equal(callbackTarget.pathname, '/auth/callback');

	const callbackResponse = await request(`${callbackTarget.pathname}${callbackTarget.search}`, {
		Cookie: txnCookie
	});
	assert.equal(callbackResponse.status, 303);
	assert.equal(callbackResponse.headers.get('location'), `${origin}/pantry`);
	assert.equal(callbackResponse.headers.get('cache-control'), 'no-store');
	assert.equal(callbackResponse.headers.get('referrer-policy'), 'no-referrer');
	const sessionCookie = extractCookiePair(callbackResponse, 'flavorithm_session=');
	assert.ok(sessionCookie, 'OIDC callback must establish a session cookie');

	const authResponse = await request('/api/auth', { Cookie: sessionCookie });
	assert.equal(authResponse.status, 200);
	assert.match(authResponse.headers.get('cache-control') ?? '', /no-store/);
	const user = (await readJsonPayload(authResponse)).user;
	assert.ok(user);
	assert.equal(user.email, 'oidc-smoke@example.test');

	const stateResponse = await request('/api/state', { Cookie: sessionCookie });
	assert.equal(stateResponse.status, 200);
	assert.equal((await readJsonPayload(stateResponse)).state.recipes.length, 8);

	const homeResponse = await request('/', { Cookie: sessionCookie, Accept: 'text/html' });
	assert.equal(homeResponse.status, 200);
	assert.match(homeResponse.headers.get('cache-control') ?? '', /no-store/);
	assert.equal(homeResponse.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

	for (const action of BLOCKED_LOCAL_AUTH_ACTIONS) {
		assert.equal(
			(await request('/api/auth', { Cookie: sessionCookie }, { action })).status,
			403,
			`local ${action} disabled in oidc mode`
		);
	}

	const logoutResponse = await request('/auth/logout', { Cookie: sessionCookie });
	assert.equal(logoutResponse.status, 303);
	assert.equal(logoutResponse.headers.get('cache-control'), 'no-store');
	assert.equal(logoutResponse.headers.get('referrer-policy'), 'no-referrer');
	const logoutLocation = logoutResponse.headers.get('location');
	assert.ok(logoutLocation, 'OIDC logout must redirect to provider end_session_endpoint');
	const logoutUrl = new URL(logoutLocation);
	assert.equal(logoutUrl.origin, authorizeUrl.origin);
	assert.equal(logoutUrl.pathname, '/logout');
	assert.equal(logoutUrl.searchParams.get('post_logout_redirect_uri'), `${origin}/`);

	assert.equal(
		(await request('/api/state', { Cookie: sessionCookie })).status,
		401,
		'revoked OIDC session must no longer access /api/state'
	);

	console.log(
		'SSO OIDC smoke passed: PKCE authorization, state mismatch rejection, callback session creation, seeded state, local-auth blocking, logout revocation, and Referrer-Policy protection.'
	);
}

/**
 * Parse CLI arguments for `--serve-idp` mode.
 *
 * @param {string[]} argv
 * @returns {{ serveIdp: boolean; caFile?: string; issuerFile?: string }}
 */
function parseCliArgs(argv) {
	let serveIdp = false;
	/** @type {string | undefined} */
	let caFile;
	/** @type {string | undefined} */
	let issuerFile;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--serve-idp') {
			serveIdp = true;
		} else if (arg === '--ca-file') {
			caFile = argv[i + 1];
			i += 1;
		} else if (arg === '--issuer-file') {
			issuerFile = argv[i + 1];
			i += 1;
		}
	}
	return { serveIdp, caFile, issuerFile };
}

const cli = parseCliArgs(process.argv.slice(2));

if (cli.serveIdp) {
	const expectedSecret = process.env.FLAVORITHM_OIDC_CLIENT_SECRET?.trim() || undefined;
	const expectedClientId = process.env.FLAVORITHM_OIDC_CLIENT_ID?.trim() || undefined;
	const idp = await startMockOidcProvider({
		caFile: cli.caFile,
		expectedClientId,
		expectedClientSecret: expectedSecret
	});
	if (cli.issuerFile) {
		writeFileSync(cli.issuerFile, `${idp.issuer}\n`, 'utf8');
	} else {
		console.log(JSON.stringify({ issuer: idp.issuer, caFile: idp.caFile }));
	}
	let closing = false;
	const shutdown = () => {
		if (closing) return;
		closing = true;
		void idp.close().finally(() => process.exit(0));
	};
	process.once('SIGINT', shutdown);
	process.once('SIGTERM', shutdown);
} else if (externalUrl) {
	const address = new URL(externalUrl).origin;
	await waitForExternalServer(address, { path: '/auth/meta', headers: { Origin: origin } });
	const metaResponse = await fetch(`${address}/auth/meta`, {
		redirect: 'manual',
		headers: { Origin: origin }
	});
	assert.equal(metaResponse.status, 200);
	const { authMode } = await readAuthMeta(metaResponse);
	if (authMode === 'proxy') {
		await runProxySmokeSuite(address);
	} else if (authMode === 'oidc') {
		await runOidcSmokeSuite(address);
	} else {
		throw new Error(`Unsupported authMode "${authMode}" for SSO smoke suite.`);
	}
} else {
	await withSmokeServer(
		{
			origin,
			redact: [proxySecret],
			env: {
				FLAVORITHM_DB_PATH: ':memory:',
				FLAVORITHM_AUTH_MODE: 'proxy',
				FLAVORITHM_PROXY_SHARED_SECRET: proxySecret,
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
			await runProxySmokeSuite(baseUrl);
		}
	);

	const idp = await startMockOidcProvider({
		expectedClientId: oidcClientId,
		expectedClientSecret: oidcClientSecret
	});
	try {
		await withSmokeServer(
			{
				origin,
				redact: [oidcClientSecret],
				env: {
					FLAVORITHM_DB_PATH: ':memory:',
					FLAVORITHM_AUTH_MODE: 'oidc',
					FLAVORITHM_OIDC_ISSUER: idp.issuer,
					FLAVORITHM_OIDC_CLIENT_ID: oidcClientId,
					FLAVORITHM_OIDC_CLIENT_SECRET: oidcClientSecret,
					FLAVORITHM_OIDC_CLIENT_AUTH_METHOD: 'post',
					NODE_EXTRA_CA_CERTS: idp.caFile,
					RESEND_API_KEY: '',
					BRAVE_SEARCH_API_KEY: ''
				}
			},
			async ({ baseUrl }) => {
				await runOidcSmokeSuite(baseUrl, { caPem: idp.caPem });
			}
		);
	} finally {
		await idp.close();
	}
}

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { createInitialState } from '../src/lib/data.ts';

const composeYaml = readFileSync(new URL('../compose.yml', import.meta.url), 'utf8');
const healthcheckMatch = composeYaml.match(/fetch\('([^']+)'\)/);
assert.equal(healthcheckMatch?.[1], 'http://127.0.0.1:3000/api/auth');

// Exercise the built server against a disposable in-memory database or an external URL.
const externalUrl = process.env.FLAVORITHM_SMOKE_URL?.trim();
const baseUrl = externalUrl ? new URL(externalUrl).origin : 'http://127.0.0.1:5187';
const origin = process.env.ORIGIN ? new URL(process.env.ORIGIN).origin : baseUrl;

/**
 * @param {string} path
 * @param {{ method?: string; headers?: import('node:http').OutgoingHttpHeaders; body?: string | Buffer }} [options]
 * @returns {Promise<{ status: number | undefined; headers: import('node:http').IncomingHttpHeaders; body: Buffer }>}
 */
function rawHttp(path, { method = 'GET', headers = {}, body } = {}) {
	const targetUrl = new URL(path, baseUrl);
	const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body);
	return new Promise((resolve, reject) => {
		const req = httpRequest(
			{
				hostname: targetUrl.hostname,
				port: targetUrl.port || 80,
				path: `${targetUrl.pathname}${targetUrl.search}`,
				method,
				agent: false,
				headers: {
					Origin: origin,
					...(payload === undefined ? {} : { 'Content-Length': String(payload.byteLength) }),
					...headers
				}
			},
			(res) => {
				/** @type {Buffer[]} */
				const chunks = [];
				res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
				res.on('end', () =>
					resolve({
						status: res.statusCode,
						headers: res.headers,
						body: Buffer.concat(chunks)
					})
				);
				res.on('error', reject);
			}
		);
		req.on('error', reject);
		if (payload !== undefined) req.write(payload);
		req.end();
	});
}

const server = externalUrl
	? null
	: spawn(process.execPath, ['server.mjs'], {
			env: {
				...process.env,
				HOST: '127.0.0.1',
				PORT: '5187',
				ORIGIN: origin,
				FLAVORITHM_DB_PATH: ':memory:',
				FLAVORITHM_AUTH_MODE: 'local',
				// Keep this smoke entirely offline; device endpoints are exercised with signed mocks.
				FLAVORITHM_CHATGPT_AUTH_FLOW: 'local',
				RESEND_API_KEY: '',
				BRAVE_SEARCH_API_KEY: '',
				WHISPER_TRANSCRIPTION_URL: '',
				WHISPER_API_KEY: ''
			},
			stdio: ['ignore', 'pipe', 'pipe']
		});
let serverOutput = '';
if (server) {
	server.stdout.on('data', (chunk) => (serverOutput += chunk));
	server.stderr.on('data', (chunk) => (serverOutput += chunk));
}
const password = 'Only a disposable test password 123!';
try {
	for (let i = 0; i < 150; i++) {
		if (server && server.exitCode !== null) throw new Error(`Test server stopped: ${serverOutput}`);
		try {
			const response = await fetch(baseUrl);
			if (response.ok) break;
		} catch {}
		if (i === 149) throw new Error('Test server did not start');
		await pause(100);
	}
	const home = await fetch(baseUrl);
	const homeHtml = await home.text();
	assert.match(homeHtml, /Flavorithm/);
	assert.match(home.headers.get('content-security-policy') ?? '', /script-src 'self'/);
	assert.match(home.headers.get('permissions-policy') ?? '', /microphone=\(self\)/);
	// Verify wire-level br/gzip/identity compression, HEAD /, and precompressed immutable assets.
	const rawHomeIdentity = await rawHttp('/', { headers: { 'Accept-Encoding': 'identity' } });
	const rawHomeBr = await rawHttp('/', { headers: { 'Accept-Encoding': 'br, gzip, deflate' } });
	const rawHomeGzip = await rawHttp('/', { headers: { 'Accept-Encoding': 'gzip' } });
	assert.equal(rawHomeIdentity.headers['content-encoding'], undefined);
	assert.match(String(rawHomeIdentity.headers['vary']), /Accept-Encoding/i);
	assert.equal(rawHomeBr.headers['content-encoding'], 'br');
	assert.match(String(rawHomeBr.headers['vary']), /Accept-Encoding/i);
	assert.ok(rawHomeBr.body.byteLength < rawHomeIdentity.body.byteLength);
	/** @param {Buffer} buffer */
	const normalizeHtmlNonce = (buffer) =>
		buffer.toString('utf8').replace(/nonce="[^"]+"/g, 'nonce="csp"');
	assert.equal(
		normalizeHtmlNonce(brotliDecompressSync(rawHomeBr.body)),
		normalizeHtmlNonce(rawHomeIdentity.body)
	);
	assert.equal(rawHomeGzip.headers['content-encoding'], 'gzip');
	assert.equal(
		normalizeHtmlNonce(gunzipSync(rawHomeGzip.body)),
		normalizeHtmlNonce(rawHomeIdentity.body)
	);

	const headHome = await rawHttp('/', {
		method: 'HEAD',
		headers: { 'Accept-Encoding': 'br, gzip' }
	});
	assert.equal(headHome.status, 200);
	assert.equal(headHome.body.byteLength, 0);

	const immutableMatch = homeHtml.match(/\/_app\/immutable\/[^"'\s>]+\.(?:js|css)/);
	assert.ok(immutableMatch, 'HTML shell references an immutable asset');
	const immutableBr = await rawHttp(immutableMatch[0], {
		headers: { 'Accept-Encoding': 'br, gzip' }
	});
	const immutableGz = await rawHttp(immutableMatch[0], {
		headers: { 'Accept-Encoding': 'gzip' }
	});
	const immutableRaw = await rawHttp(immutableMatch[0], {
		headers: { 'Accept-Encoding': 'identity' }
	});
	assert.equal(immutableBr.headers['content-encoding'], 'br');
	assert.deepEqual(brotliDecompressSync(immutableBr.body), immutableRaw.body);
	assert.equal(immutableGz.headers['content-encoding'], 'gzip');
	assert.deepEqual(gunzipSync(immutableGz.body), immutableRaw.body);

	const rawAuthSmall = await rawHttp('/api/auth', {
		headers: { 'Accept-Encoding': 'br, gzip' }
	});
	assert.equal(rawAuthSmall.status, 200);
	assert.equal(rawAuthSmall.headers['content-encoding'], undefined);
	assert.ok(rawAuthSmall.body.byteLength < 1024);

	const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
	assert.equal(manifest.status, 200);
	assert.equal((await manifest.json()).orientation, 'any');
	const manifestRaw200 = await rawHttp('/manifest.webmanifest', {
		headers: { 'Accept-Encoding': 'br, gzip' }
	});
	assert.equal(manifestRaw200.status, 200);
	assert.match(String(manifestRaw200.headers['vary']), /Accept-Encoding/i);
	assert.ok(manifestRaw200.headers['etag']);
	const manifestRaw304 = await rawHttp('/manifest.webmanifest', {
		headers: {
			'Accept-Encoding': 'br, gzip',
			'If-None-Match': String(manifestRaw200.headers['etag'])
		}
	});
	assert.equal(manifestRaw304.status, 304);
	assert.equal(manifestRaw304.headers['content-encoding'], undefined);
	assert.match(String(manifestRaw304.headers['vary']), /Accept-Encoding/i);
	assert.equal(manifestRaw304.body.byteLength, 0);
	assert.equal((await fetch(`${baseUrl}/service-worker.js`)).status, 200);
	const healthProbe = await fetch(`${baseUrl}/api/auth`);
	assert.equal(healthProbe.status, 200);
	assert.match(healthProbe.headers.get('cache-control') ?? '', /no-store/);
	assert.deepEqual(await healthProbe.json(), {
		user: null,
		authMode: 'local',
		loginUrl: null,
		logoutUrl: null,
		capabilities: { emailDelivery: false, recipeSearch: false }
	});
	if (!externalUrl) {
		const brokenOrigin = 'http://127.0.0.1:5189';
		const brokenServer = spawn(process.execPath, ['server.mjs'], {
			env: {
				...process.env,
				HOST: '127.0.0.1',
				PORT: '5189',
				ORIGIN: brokenOrigin,
				FLAVORITHM_DB_PATH: ':memory:',
				FLAVORITHM_AUTH_MODE: 'proxy',
				FLAVORITHM_PROXY_SHARED_SECRET: '',
				RESEND_API_KEY: '',
				BRAVE_SEARCH_API_KEY: '',
				WHISPER_TRANSCRIPTION_URL: '',
				WHISPER_API_KEY: ''
			},
			stdio: ['ignore', 'pipe', 'pipe']
		});
		let brokenOutput = '';
		brokenServer.stdout.on('data', (chunk) => (brokenOutput += chunk));
		brokenServer.stderr.on('data', (chunk) => (brokenOutput += chunk));
		try {
			/** @type {Response | undefined} */
			let brokenProbe;
			for (let i = 0; i < 100; i++) {
				if (brokenServer.exitCode !== null)
					throw new Error(`Broken-auth test server stopped: ${brokenOutput}`);
				try {
					brokenProbe = await fetch(`${brokenOrigin}/api/auth`);
					break;
				} catch {}
				if (i === 99) throw new Error('Broken-auth test server did not start');
				await pause(100);
			}
			assert.ok(brokenProbe);
			assert.equal(brokenProbe.status, 503);
			assert.equal((await fetch(`${brokenOrigin}/manifest.webmanifest`)).status, 200);
		} finally {
			if (brokenServer.exitCode === null && brokenServer.signalCode === null) {
				brokenServer.kill('SIGTERM');
				await new Promise((resolve) => brokenServer.once('exit', resolve));
			}
		}

		// Verify the compiled SvelteKit Node handler shares one models.dev/api.json fetch across
		// /api/models, /api/ai, and /api/recipe-import despite per-request unnamed event.fetch closures.
		const catalogCheckScript = `
			import assert from 'node:assert/strict';
			import { createServer } from 'node:http';
			import https from 'node:https';
			import { syncBuiltinESMExports } from 'node:module';
			import { PassThrough } from 'node:stream';

			const realFetch = globalThis.fetch;
			let catalogFetches = 0;
			let providerFetches = 0;
			let whisperProbes = 0;
			let releaseWhisperProbe;
			const whisperProbeGate = new Promise((resolve) => {
				releaseWhisperProbe = resolve;
			});

			globalThis.fetch = async (input, init) => {
				const url = input instanceof Request ? input.url : String(input);
				if (url.startsWith('http://127.0.0.1:')) {
					return realFetch(input, init);
				}
				if (url === 'http://whisper.smoke.local:8080/health') {
					whisperProbes += 1;
					await whisperProbeGate;
					return new Response('ok', { status: 200 });
				}
				if (url === 'https://models.dev/api.json') {
					catalogFetches += 1;
					return Response.json({
						openai: {
							name: 'OpenAI',
							models: {
								'gpt-smoke': {
									name: 'GPT Smoke',
									reasoning: true,
									reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
									modalities: { input: ['text', 'image'], output: ['text'] }
								}
							}
						}
					});
				}
				if (url === 'https://api.openai.com/v1/chat/completions') {
					providerFetches += 1;
					const rawBody =
						input instanceof Request ? await input.clone().text() : String(init?.body ?? '');
					const payload = JSON.parse(rawBody);
					assert.equal(payload.reasoning_effort, 'high');
					if (JSON.stringify(payload.messages).includes('Smoke Chili')) {
						return Response.json({
							choices: [
								{
									message: {
										content: JSON.stringify({
											title: 'Smoke Chili',
											description: 'Hearty smoke-test chili.',
											image: '',
											time: 25,
											servings: 2,
											difficulty: 'Easy',
											cuisine: 'American',
											tags: ['Dinner'],
											ingredients: [{ name: 'beans', quantity: 1, unit: 'can' }],
											steps: ['Simmer beans for 25 minutes.'],
											nutrition: {
												calories: 320,
												fat: 6,
												saturatedFat: 1,
												sodium: 410,
												carbs: 48,
												fiber: 12,
												sugar: 4,
												protein: 18
											},
											assumptions: []
										})
									}
								}
							]
						});
					}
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
				throw new Error('Unexpected upstream fetch in catalog smoke check: ' + url);
			};

			https.request = (_url, _options, callback) => {
				const req = new PassThrough();
				req.end = () => {
					const res = Object.assign(new PassThrough(), {
						statusCode: 200,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					});
					callback(res);
					res.end(
						'<!doctype html><html><body><article><h1>Smoke Chili</h1><p>Simmer beans for 25 minutes.</p></article></body></html>'
					);
					return req;
				};
				return req;
			};
			syncBuiltinESMExports();

			process.env.FLAVORITHM_DB_PATH = ':memory:';
			process.env.FLAVORITHM_AUTH_MODE = 'local';
			process.env.PROTOCOL_HEADER = 'x-flavorithm-protocol';
			process.env.HOST_HEADER = 'x-flavorithm-host';
			process.env.PORT_HEADER = '';
			process.env.ADDRESS_HEADER = 'x-forwarded-for';
			process.env.XFF_DEPTH = '1';

			const { handler } = await import('./build/handler.js');
			const srv = createServer((req, res) => {
				const hostHeader = req.headers.host || '127.0.0.1';
				req.headers['x-flavorithm-protocol'] = 'http';
				req.headers['x-flavorithm-host'] = hostHeader;
				req.headers['x-forwarded-proto'] = 'http';
				req.headers['x-forwarded-for'] = '198.51.100.77';
				Promise.resolve(handler(req, res)).catch((err) => {
					res.writeHead(500);
					res.end(String(err));
				});
			});
			await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
			const addr = srv.address();
			const localOrigin = 'http://127.0.0.1:' + addr.port;
			process.env.ORIGIN = localOrigin;

			try {
				let cookie = '';
				const call = async (path, body) => {
					const res = await realFetch(localOrigin + path, {
						method: body === undefined ? 'GET' : 'POST',
						headers: {
							Origin: localOrigin,
							...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
							...(cookie ? { Cookie: cookie } : {})
						},
						body: body === undefined ? undefined : JSON.stringify(body)
					});
					const setCookie = res.headers.get('set-cookie');
					if (setCookie) cookie = setCookie.split(';')[0];
					return res;
				};

				const reg = await call('/api/auth', {
					action: 'register',
					name: 'Catalog Smoke',
					email: 'catalog-smoke@example.test',
					password: 'Only a disposable test password 123!'
				});
				assert.equal(reg.status, 201);

				// Unowned ChatGPT accountId fails fast with 404 before starting any models.dev fetch (#100/#127).
				const unownedModels = await call('/api/models?connection=chatgpt&accountId=not-owned');
				assert.equal(unownedModels.status, 404);
				assert.equal(catalogFetches, 0);

				const unownedImport = await call('/api/recipe-import', {
					url: 'https://93.184.216.34/smoke-chili',
					provider: 'chatgpt',
					model: 'gpt-smoke',
					connectionId: 'not-owned'
				});
				assert.equal(unownedImport.status, 404);
				assert.equal(catalogFetches, 0);

				const models1 = await call('/api/models');
				assert.equal(models1.status, 200);
				assert.equal(models1.headers.get('cache-control'), 'private, max-age=3600');
				assert.equal(catalogFetches, 1);

				const models2 = await call('/api/models');
				assert.equal(models2.status, 200);
				assert.equal(catalogFetches, 1);

				const aiRes = await call('/api/ai', {
					action: 'vision',
					provider: 'openai',
					model: 'gpt-smoke',
					apiKey: 'sk-smoke',
					image: 'data:image/png;base64,aGVsbG8=',
					reasoning: { effort: 'high' }
				});
				assert.equal(aiRes.status, 200);
				assert.equal(catalogFetches, 1);

				const importRes = await call('/api/recipe-import', {
					url: 'https://93.184.216.34/smoke-chili',
					provider: 'openai',
					model: 'gpt-smoke',
					apiKey: 'sk-smoke',
					reasoning: { effort: 'high' }
				});
				assert.equal(importRes.status, 200);
				assert.equal((await importRes.json()).recipe.title, 'Smoke Chili');
				assert.equal(catalogFetches, 1);
				assert.equal(providerFetches, 2);

				// Concurrent GET /api/voice probes coalesce across SvelteKit's unnamed event.fetch closures (#179).
				process.env.WHISPER_TRANSCRIPTION_URL =
					'http://whisper.smoke.local:8080/v1/audio/transcriptions';
				const voice1Promise = call('/api/voice');
				const voice2Promise = call('/api/voice');
				for (let i = 0; i < 50 && whisperProbes === 0; i++) {
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
				assert.equal(whisperProbes, 1);
				releaseWhisperProbe();
				const [voice1, voice2] = await Promise.all([voice1Promise, voice2Promise]);
				assert.equal(voice1.status, 200);
				assert.equal(voice2.status, 200);
				assert.equal((await voice1.json()).localAvailable, true);
				assert.equal((await voice2.json()).localAvailable, true);
				assert.equal(whisperProbes, 1);
			} finally {
				await new Promise((resolve) => srv.close(resolve));
			}
		`;
		const catalogCheck = spawn(
			process.execPath,
			['--input-type=module', '-e', catalogCheckScript],
			{
				env: {
					...process.env,
					RESEND_API_KEY: '',
					BRAVE_SEARCH_API_KEY: '',
					WHISPER_TRANSCRIPTION_URL: '',
					WHISPER_API_KEY: ''
				},
				stdio: ['ignore', 'pipe', 'pipe']
			}
		);
		let catalogCheckOutput = '';
		catalogCheck.stdout.on('data', (chunk) => (catalogCheckOutput += chunk));
		catalogCheck.stderr.on('data', (chunk) => (catalogCheckOutput += chunk));
		const [catalogExitCode] = await new Promise((resolve) =>
			catalogCheck.once('exit', (code, signal) => resolve([code, signal]))
		);
		assert.equal(
			catalogExitCode,
			0,
			`Catalog cache handler smoke check failed: ${catalogCheckOutput}`
		);
	}
	let anonymous = await fetch(`${baseUrl}/api/state`);
	assert.equal(anonymous.status, 401);
	assert.match(anonymous.headers.get('cache-control') ?? '', /no-store/);
	function client() {
		let cookie = '';
		/**
		 * @param {string} path
		 * @param {unknown} [body]
		 * @param {string} [method]
		 * @param {Record<string, string | null>} [extra]
		 */
		const call = async function (
			path,
			body,
			method = body === undefined ? 'GET' : 'POST',
			extra = {}
		) {
			/** @type {Record<string, string>} */
			const extraHeaders = {};
			for (const [key, value] of Object.entries(extra)) {
				if (typeof value === 'string') extraHeaders[key] = value;
			}
			const response = await fetch(baseUrl + path, {
				method,
				headers: {
					Origin: origin,
					...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
					...(cookie ? { Cookie: cookie } : {}),
					...extraHeaders
				},
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			const setCookie = response.headers.get('set-cookie');
			if (setCookie) cookie = setCookie.split(';')[0];
			return { response, data: await response.json() };
		};
		call.cookie = () => cookie;
		return call;
	}
	const owner = client(),
		member = client();
	let result = await owner('/api/auth', {
		action: 'register',
		name: 'Smoke Owner',
		email: 'smoke-owner@example.test',
		password
	});
	assert.equal(result.response.status, 201);
	let initial = await owner('/api/state');
	assert.equal(initial.response.status, 200);
	assert.equal(initial.data.state.recipes.length, 8);
	assert.deepEqual(initial.data.state.pantry, []);
	assert.deepEqual(initial.data.state.meals, []);
	const connections = await owner('/api/connections/chatgpt');
	assert.equal(connections.response.status, 200);
	assert.deepEqual(connections.data.accounts, []);
	if (connections.data.mode === 'local' || !externalUrl) {
		assert.equal(connections.data.mode, 'local');
		const started = await owner('/api/connections/chatgpt', { action: 'start' });
		assert.equal(started.response.status, 200);
		const authorization = new URL(started.data.authorizationUrl);
		assert.equal(authorization.origin, 'https://auth.openai.com');
		assert.equal(authorization.searchParams.get('client_id'), 'dynamic_agent_client');
		const scope = authorization.searchParams.get('scope');
		assert.ok(scope?.includes('chatgpt.tokens.use.direct'));
		assert.match(authorization.searchParams.get('ext_agent_host_id') ?? '', /^urn:uuid:/);
		const redirectUri = authorization.searchParams.get('redirect_uri');
		assert.ok(redirectUri);
		const callback = new URL(redirectUri);
		assert.equal(callback.hostname, '127.0.0.1');
		assert.equal(callback.pathname, '/auth/callback');
		const stateParam = authorization.searchParams.get('state');
		assert.ok(stateParam);
		callback.searchParams.set('state', stateParam);
		callback.searchParams.set('error', 'access_denied');
		assert.equal((await fetch(callback)).status, 200);
	} else {
		assert.ok(['device', 'hosted', 'unavailable'].includes(connections.data.mode));
		if (connections.data.mode === 'unavailable') {
			assert.equal(
				(await owner('/api/connections/chatgpt', { action: 'start' })).response.status,
				503
			);
		}
	}
	assert.equal(
		(await owner('/api/models?connection=chatgpt&accountId=not-owned')).response.status,
		404
	);
	assert.equal(
		(
			await owner('/api/ai', {
				action: 'generate',
				provider: 'chatgpt',
				model: 'test',
				connectionId: 'not-owned',
				apiKey: 'forged-client-token'
			})
		).response.status,
		404
	);

	const state = createInitialState();
	state.recipes[0].rating = 5;
	result = await owner('/api/state', { state }, 'PUT', {
		'If-Match': initial.response.headers.get('etag')
	});
	assert.equal(result.response.status, 200);
	const staleTag = result.response.headers.get('etag');
	assert.ok(staleTag);
	assert.equal((await owner('/api/state', { state }, 'PUT')).response.status, 428);
	const invite = (await owner('/api/household', { action: 'createInvite' })).data.inviteCode;
	assert.ok(invite);
	assert.equal(
		(
			await member('/api/auth', {
				action: 'register',
				name: 'Smoke Member',
				email: 'smoke-member@example.test',
				password
			})
		).response.status,
		201
	);
	assert.equal(
		(await member('/api/household', { action: 'join', code: invite })).response.status,
		200
	);
	result = await member('/api/state');
	assert.equal(result.data.state.recipes[0].rating, undefined);
	result.data.state.pantry[0].quantity = 99;
	assert.equal(
		(
			await member('/api/state', { state: result.data.state }, 'PUT', {
				'If-Match': result.response.headers.get('etag')
			})
		).response.status,
		200
	);
	assert.equal(
		(await owner('/api/state', { state }, 'PUT', { 'If-Match': staleTag })).response.status,
		412
	);
	result = await owner('/api/state');
	assert.equal(result.data.state.pantry[0].quantity, 99);
	assert.equal(result.data.state.recipes[0].rating, 5);
	assert.equal((await owner('/api/export')).data.user.email, 'smoke-owner@example.test');

	// Verify GET/PUT /api/state and GET /api/export compression + strong encoding-independent ETags.
	const ownerCookie = owner.cookie();
	const stateBr = await rawHttp('/api/state', {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'br, gzip' }
	});
	const statePrePutIdentity = await rawHttp('/api/state', {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'identity' }
	});
	assert.equal(stateBr.headers['content-encoding'], 'br');
	assert.match(String(stateBr.headers['vary']), /Accept-Encoding/i);
	assert.match(String(stateBr.headers['etag']), /^"[^"]+"$/);
	assert.doesNotMatch(String(stateBr.headers['etag']), /-(?:br|gzip|deflate)"$/);
	assert.equal(stateBr.headers['etag'], statePrePutIdentity.headers['etag']);
	const parsedStateBr = JSON.parse(brotliDecompressSync(stateBr.body).toString('utf8'));

	const putStateBr = await rawHttp('/api/state', {
		method: 'PUT',
		headers: {
			Cookie: ownerCookie,
			'Content-Type': 'application/json',
			'Accept-Encoding': 'br, gzip',
			'If-Match': String(stateBr.headers['etag'])
		},
		body: JSON.stringify({ state: parsedStateBr.state })
	});
	assert.equal(putStateBr.status, 200);
	assert.equal(putStateBr.headers['content-encoding'], 'br');

	const stateGzip = await rawHttp('/api/state', {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'gzip' }
	});
	assert.equal(stateGzip.headers['content-encoding'], 'gzip');
	assert.doesNotMatch(String(stateGzip.headers['etag']), /-(?:br|gzip|deflate)"$/);
	const putStateGzip = await rawHttp('/api/state', {
		method: 'PUT',
		headers: {
			Cookie: ownerCookie,
			'Content-Type': 'application/json',
			'Accept-Encoding': 'gzip',
			'If-Match': String(stateGzip.headers['etag'])
		},
		body: JSON.stringify({ state: parsedStateBr.state })
	});
	assert.equal(putStateGzip.status, 200);
	assert.equal(putStateGzip.headers['content-encoding'], 'gzip');

	const stateIdentity = await rawHttp('/api/state', {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'identity' }
	});
	assert.equal(stateIdentity.headers['content-encoding'], undefined);
	const identityEtag = String(stateIdentity.headers['etag']);
	assert.doesNotMatch(identityEtag, /-(?:br|gzip|deflate)"$/);
	assert.deepEqual(gunzipSync(stateGzip.body), stateIdentity.body);

	const putStateIdentity = await rawHttp('/api/state', {
		method: 'PUT',
		headers: {
			Cookie: ownerCookie,
			'Content-Type': 'application/json',
			'Accept-Encoding': 'identity',
			'If-Match': identityEtag
		},
		body: JSON.stringify({ state: parsedStateBr.state })
	});
	assert.equal(putStateIdentity.status, 200);

	const weakTag = `W/${String(putStateIdentity.headers['etag'])}`;
	const putStateWeak = await rawHttp('/api/state', {
		method: 'PUT',
		headers: {
			Cookie: ownerCookie,
			'Content-Type': 'application/json',
			'Accept-Encoding': 'br',
			'If-Match': weakTag
		},
		body: JSON.stringify({ state: parsedStateBr.state })
	});
	assert.equal(putStateWeak.status, 412);

	const exportBr = await rawHttp('/api/export', {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'br, gzip' }
	});
	const exportIdentity = await rawHttp('/api/export', {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'identity' }
	});
	assert.equal(exportBr.headers['content-encoding'], 'br');
	assert.match(String(exportBr.headers['vary']), /Accept-Encoding/i);
	assert.equal(
		JSON.parse(brotliDecompressSync(exportBr.body).toString('utf8')).user.email,
		JSON.parse(exportIdentity.body.toString('utf8')).user.email
	);

	// Binary JPEG recipe covers (>1,024 B) omit Content-Encoding and retain private, no-store.
	const rawPixels = Buffer.alloc(400 * 200 * 3);
	for (let i = 0; i < rawPixels.length; i += 3) {
		rawPixels[i] = (i * 17) & 0xff;
		rawPixels[i + 1] = (i * 31) & 0xff;
		rawPixels[i + 2] = (i * 47) & 0xff;
	}
	const jpegInput = await sharp(rawPixels, { raw: { width: 400, height: 200, channels: 3 } })
		.jpeg({ quality: 85 })
		.toBuffer();
	const uploadedCover = await rawHttp('/api/recipe-covers', {
		method: 'POST',
		headers: { Cookie: ownerCookie, 'Content-Type': 'image/jpeg' },
		body: jpegInput
	});
	assert.equal(uploadedCover.status, 200);
	const { image: coverPath } = JSON.parse(uploadedCover.body.toString('utf8'));
	const fetchedCover = await rawHttp(coverPath, {
		headers: { Cookie: ownerCookie, 'Accept-Encoding': 'br, gzip' }
	});
	assert.equal(fetchedCover.status, 200);
	assert.equal(fetchedCover.headers['content-type'], 'image/jpeg');
	assert.equal(fetchedCover.headers['content-encoding'], undefined);
	assert.equal(fetchedCover.headers['cache-control'], 'private, no-store');
	assert.ok(fetchedCover.body.byteLength > 1024);
	assert.equal(
		(await owner('/api/state', { state }, 'PUT', { Origin: 'https://hostile.example' })).response
			.status,
		403
	);
	assert.equal(
		(await owner('/api/ai', { action: 'generate', provider: 'openai', model: 'test', apiKey: '' }))
			.response.status,
		400
	);
	assert.equal(
		(
			await owner('/api/auth', {
				action: 'requestPasswordReset',
				email: 'smoke-owner@example.test'
			})
		).response.status,
		503
	);
	assert.equal((await owner('/api/auth', { action: 'logout' })).response.status, 200);
	assert.equal((await owner('/api/auth')).data.user, null);
	assert.equal(
		(await owner('/api/auth', { action: 'login', email: 'smoke-owner@example.test', password }))
			.response.status,
		200
	);
	assert.equal(
		(await owner('/api/auth', { action: 'deleteAccount', password })).response.status,
		200
	);
	assert.equal((await owner('/api/state')).response.status, 401);
	assert.equal((await member('/api/household')).data.members.length, 1);
	console.log(
		'Production HTTP smoke test passed: auth, sessions, shared state, private ratings, ETags, CSRF, export, deletion, PWA assets, OAuth start/denial, account isolation, and security headers.'
	);
} finally {
	if (server && server.exitCode === null && server.signalCode === null) {
		server.kill('SIGTERM');
		await new Promise((resolve) => server.once('exit', resolve));
	}
}

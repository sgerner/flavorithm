import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function runStep(
	dir: string,
	now: number,
	operation: string,
	input: object = {},
	extraEnv: Record<string, string | undefined> = {}
) {
	const script = `
 import assert from 'node:assert/strict';
 import { createHash } from 'node:crypto';
 import { generateKeyPair, exportJWK, SignJWT } from 'jose';
 Date.now = () => ${now};
 const db = await import('./src/lib/server/db.ts');
 const storage = await import('./src/lib/server/oauth-storage.ts');
 const device = await import('./src/lib/server/codex-device.ts');
 const input = ${JSON.stringify(input)};
 if (input.appUrl) input.appUrl = new URL(input.appUrl);
 const { privateKey, publicKey } = await generateKeyPair('RS256');
 const jwk = { ...await exportJWK(publicKey), kid:'fixture', alg:'RS256' };
 const calls = [];
 const fetcher = async (url, init) => {
 calls.push(String(url));
 if (String(url).endsWith('/usercode')) return Response.json({ device_auth_id:'private-device-id',user_code:'PRIVATE-CODE',interval:5 });
 if (String(url).endsWith('/deviceauth/token')) return Response.json({authorization_code:'once',code_verifier:'verifier',code_challenge:createHash('sha256').update('verifier').digest('base64url')});
 if (String(url) === device.CODEX_TOKEN_URL) return Response.json({ access_token:'private-access',refresh_token:'private-refresh',expires_in:3600,id_token:await new SignJWT({'https://api.openai.com/auth':{chatgpt_account_id:'account'}}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer('https://auth.openai.com').setAudience(device.CODEX_CLIENT_ID).setSubject('subject').setIssuedAt().setExpirationTime('1h').sign(privateKey) });
 if (String(url).endsWith('/jwks.json')) return Response.json({keys:[jwk]});
 throw new Error('Unexpected destination');
 };
 ${operation}
 db.getDatabase().close();
 `;
	const env: NodeJS.ProcessEnv = {
		...process.env,
		FLAVORITHM_DB_PATH: join(dir, 'test.sqlite'),
		ORIGIN: 'https://flavorithm.example'
	};
	delete env.FLAVORITHM_OAUTH_ENCRYPTION_KEY;
	for (const [key, value] of Object.entries(extraEnv)) {
		if (value === undefined) delete env[key];
		else env[key] = value;
	}
	const result = spawnSync(process.execPath, ['--input-type=module'], {
		cwd: new URL('..', import.meta.url),
		input: script,
		encoding: 'utf8',
		env
	});
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

// Every operation runs in a new Node process, sharing only the on-disk database and key.
test('device login survives process restarts with encrypted grants, durable completion, and lease recovery', () => {
	const dir = mkdtempSync(join(tmpdir(), 'flavorithm-device-restart-'));
	let now = Date.now();
	const run = (operation: string, input: object = {}) => runStep(dir, now, operation, input);
	try {
		const input = run(`
 const user = await db.registerUser('Restart tester','restart@example.com','correct horse battery');
 const owner = {userId:user.user.id,sessionBinding:db.getSessionBinding(user.token),appUrl:new URL('https://flavorithm.example')};
 const started = await device.startCodexDevice(owner,fetcher);
 const row = db.getDatabase().prepare('SELECT envelope FROM codex_device_attempts WHERE id=?').get(started.loginId);
 assert.equal(row.envelope.includes('private-device-id'),false);
 assert.equal(row.envelope.includes('PRIVATE-CODE'),false);
 console.log(JSON.stringify({...owner,loginId:started.loginId}));
 `);
		now += 6000;
		// Simulate a worker dying during a provider poll. Another worker must wait for its lease.
		run(
			`assert.equal(storage.claimCodexDeviceAttempt(input.loginId,'dead-worker',Date.now()+5000),true); console.log('{}');`,
			input
		);
		assert.deepEqual(
			run(
				`console.log(JSON.stringify(await device.pollCodexDevice(input,fetcher))); assert.equal(calls.length,0);`,
				input
			),
			{ pending: true }
		);
		now += 91_000;
		const connected = run(
			`console.log(JSON.stringify(await device.pollCodexDevice(input,fetcher)));`,
			input
		);
		assert.equal(connected.connected, true);
		assert.deepEqual(
			run(
				`
 const result = await device.pollCodexDevice(input,fetcher);
 assert.equal(calls.length,0);
 const account = storage.getChatGPTAccount(input.userId,result.accountId);
 const credentials = storage.decryptChatGPTCredentials(input.userId,account.id,account.mode,account.credentialEnvelope);
 assert.equal(credentials.refreshToken,'private-refresh');
 console.log(JSON.stringify(result));`,
				input
			),
			connected
		);
		// Existing oauth.key takes precedence even if FLAVORITHM_OAUTH_ENCRYPTION_KEY is later configured.
		assert.equal(existsSync(join(dir, 'oauth.key')), true);
		runStep(
			dir,
			now,
			`
 const account = storage.getChatGPTAccount(input.userId,input.accountId);
 const credentials = storage.decryptChatGPTCredentials(input.userId,account.id,account.mode,account.credentialEnvelope);
 assert.equal(credentials.refreshToken,'private-refresh');
 console.log('{}');`,
			{ ...input, accountId: connected.accountId },
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: randomBytes(32).toString('base64') }
		);
		const another = run(
			`
 const started = await device.startCodexDevice(input,fetcher);
 console.log(JSON.stringify({...input,loginId:started.loginId}));`,
			input
		);
		now += 6000;
		run(
			`assert.equal(storage.claimCodexDeviceAttempt(input.loginId,'exchange-worker',Date.now()+5000),true); assert.equal(storage.markCodexDeviceExchange(input.loginId,'exchange-worker'),true); console.log('{}');`,
			another
		);
		now += 91_000;
		run(
			`await assert.rejects(device.pollCodexDevice(input,fetcher),{status:409}); assert.equal(calls.length,0); console.log('{}');`,
			another
		);
		// A cancellation made by a later process must persist too.
		const cancelled = run(
			`const started = await device.startCodexDevice(input,fetcher); console.log(JSON.stringify({...input,loginId:started.loginId}));`,
			input
		);
		run(`device.cancelCodexDevice(input);console.log('{}');`, cancelled);
		run(
			`await assert.rejects(device.pollCodexDevice(input,fetcher),{status:404});console.log('{}');`,
			cancelled
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('FLAVORITHM_OAUTH_ENCRYPTION_KEY encrypts Codex device attempts and tokens when oauth.key is absent', () => {
	const dir = mkdtempSync(join(tmpdir(), 'flavorithm-device-env-key-'));
	const configuredKey = randomBytes(32).toString('base64');
	const wrongKey = randomBytes(32).toString('base64');
	let now = Date.now();
	try {
		const started = runStep(
			dir,
			now,
			`
 const user = await db.registerUser('Hosted Codex','hosted-codex@example.com','correct horse battery');
 const owner = {userId:user.user.id,sessionBinding:db.getSessionBinding(user.token),appUrl:new URL('https://flavorithm.example')};
 const login = await device.startCodexDevice(owner,fetcher);
 console.log(JSON.stringify({...owner,loginId:login.loginId}));`,
			{},
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		assert.equal(existsSync(join(dir, 'oauth.key')), false);

		now += 6000;
		const connected = runStep(
			dir,
			now,
			`console.log(JSON.stringify(await device.pollCodexDevice(input,fetcher)));`,
			started,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		assert.equal(connected.connected, true);
		assert.equal(existsSync(join(dir, 'oauth.key')), false);

		runStep(
			dir,
			now,
			`
 const account = storage.getChatGPTAccount(input.userId,input.accountId);
 const credentials = storage.decryptChatGPTCredentials(input.userId,account.id,account.mode,account.credentialEnvelope);
 assert.equal(credentials.refreshToken,'private-refresh');
 console.log('{}');`,
			{ ...started, accountId: connected.accountId },
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);

		runStep(
			dir,
			now,
			`
 const account = storage.getChatGPTAccount(input.userId,input.accountId);
 assert.throws(() => storage.decryptChatGPTCredentials(input.userId,account.id,account.mode,account.credentialEnvelope));
 assert.equal(storage.canDecryptChatGPTCredentials(account),false);
 console.log('{}');`,
			{ ...started, accountId: connected.accountId },
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: wrongKey }
		);

		// A pending device attempt and saved credentials encrypted with FLAVORITHM_OAUTH_ENCRYPTION_KEY
		// survive a stale 32-byte oauth.key, local decryption falls back over an invalid-length oauth.key,
		// and an unreadable attempt is deleted and returns HTTP 404 instead of 500.
		const fallbackAttempt = runStep(
			dir,
			now,
			`
 const login = await device.startCodexDevice(input,fetcher);
 console.log(JSON.stringify({...input,loginId:login.loginId}));`,
			started,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);

		writeFileSync(join(dir, 'oauth.key'), Buffer.from('short'), { mode: 0o600 });
		runStep(
			dir,
			now,
			`
 const account = storage.getChatGPTAccount(input.userId,input.accountId);
 assert.equal(storage.canDecryptChatGPTCredentials(account),true);
 const credentials = storage.decryptChatGPTCredentials(input.userId,account.id,account.mode,account.credentialEnvelope);
 assert.equal(credentials.refreshToken,'private-refresh');
 assert.ok(storage.getCodexDeviceAttempt(input.loginId));
 console.log('{}');`,
			{ ...fallbackAttempt, accountId: connected.accountId },
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);

		const staleFileKey = randomBytes(32);
		writeFileSync(join(dir, 'oauth.key'), staleFileKey, { mode: 0o600 });
		now += 6000;
		const completedOverStaleFileKey = runStep(
			dir,
			now,
			`
 const account = storage.getChatGPTAccount(input.userId,input.accountId);
 assert.equal(storage.canDecryptChatGPTCredentials(account),true);
 console.log(JSON.stringify(await device.pollCodexDevice(input,fetcher)));`,
			{ ...fallbackAttempt, accountId: connected.accountId },
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		assert.equal(completedOverStaleFileKey.connected, true);

		// Fallback-decrypted expired attempts check session and origin binding before returning 410 or deleting.
		rmSync(join(dir, 'oauth.key'), { force: true });
		const expiringFallback = runStep(
			dir,
			now,
			`
 const login = await device.startCodexDevice(input,fetcher);
 console.log(JSON.stringify({...input,loginId:login.loginId,expiresAt:login.expiresAt}));`,
			started,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		writeFileSync(join(dir, 'oauth.key'), staleFileKey, { mode: 0o600 });
		now = expiringFallback.expiresAt + 1;
		runStep(
			dir,
			now,
			`
 const secondLogin = await db.loginUser('hosted-codex@example.com','correct horse battery');
 const wrongSession = {...input,sessionBinding:db.getSessionBinding(secondLogin.token)};
 await assert.rejects(device.pollCodexDevice(wrongSession,fetcher),{status:404});
 assert.throws(() => device.cancelCodexDevice(wrongSession),{status:404});
 assert.ok(storage.getCodexDeviceAttemptMeta(input.loginId));
 const wrongOrigin = {...input,appUrl:new URL('https://other.flavorithm.example')};
 await assert.rejects(device.pollCodexDevice(wrongOrigin,fetcher),{status:404});
 assert.throws(() => device.cancelCodexDevice(wrongOrigin),{status:404});
 assert.ok(storage.getCodexDeviceAttemptMeta(input.loginId));
 await assert.rejects(device.pollCodexDevice(input,fetcher),{status:410});
 assert.equal(storage.getCodexDeviceAttemptMeta(input.loginId),null);
 console.log('{}');`,
			expiringFallback,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);

		// Start an attempt under staleFileKey, then remove oauth.key so neither oauth.key nor configuredKey can decrypt it.
		const unreadableAttempt = runStep(
			dir,
			now,
			`
 const login = await device.startCodexDevice(input,fetcher);
 console.log(JSON.stringify({...input,loginId:login.loginId}));`,
			started,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		rmSync(join(dir, 'oauth.key'), { force: true });
		now += 6000;
		// Another user or an active worker lease cannot delete the unreadable attempt across poll or cancel; once unleased/expired, the owner's poll cleans it up with 404.
		runStep(
			dir,
			now,
			`
 const stranger = await db.registerUser('Stranger','stranger@example.com','correct horse battery');
 const strangerInput = {userId:stranger.user.id,sessionBinding:db.getSessionBinding(stranger.token),appUrl:new URL('https://flavorithm.example'),loginId:input.loginId};
 await assert.rejects(device.pollCodexDevice(strangerInput,fetcher),{status:404});
 assert.throws(() => device.cancelCodexDevice(strangerInput),{status:404});
 assert.ok(storage.getCodexDeviceAttemptMeta(input.loginId));
 assert.equal(storage.claimCodexDeviceAttempt(input.loginId,'active-worker',Date.now()+5000),true);
 await assert.rejects(device.pollCodexDevice(input,fetcher),{status:404});
 assert.throws(() => device.cancelCodexDevice(input),{status:404});
 assert.equal(storage.getCodexDeviceAttemptMeta(input.loginId)?.leaseToken,'active-worker');
 console.log('{}');`,
			unreadableAttempt,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		now += 91_000;
		runStep(
			dir,
			now,
			`
 await assert.rejects(device.pollCodexDevice(input,fetcher),{status:404});
 assert.equal(
  db.getDatabase().prepare('SELECT 1 FROM codex_device_attempts WHERE id=?').get(input.loginId),
  undefined
 );
 console.log('{}');`,
			unreadableAttempt,
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);
		assert.equal(existsSync(join(dir, 'oauth.key')), false);

		// Read-only checks when neither oauth.key nor FLAVORITHM_OAUTH_ENCRYPTION_KEY is present never create oauth.key on disk.
		runStep(
			dir,
			now,
			`
 const oauth = await import('./src/lib/server/chatgpt-oauth.ts');
 const account = storage.getChatGPTAccount(input.userId,input.accountId);
 assert.equal(storage.canDecryptChatGPTCredentials(account),false);
 assert.equal(oauth.listChatGPTAccounts(input.userId)[0].connected,false);
 assert.throws(() => storage.decryptChatGPTCredentials(input.userId,account.id,account.mode,account.credentialEnvelope),/Local OAuth encryption is unavailable/);
 console.log('{}');`,
			{ ...started, accountId: connected.accountId },
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: undefined }
		);
		assert.equal(existsSync(join(dir, 'oauth.key')), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('in-memory local decryption tries memoryLocalKey and FLAVORITHM_OAUTH_ENCRYPTION_KEY without generating a random key on read', () => {
	const dir = mkdtempSync(join(tmpdir(), 'flavorithm-memory-key-'));
	const configuredKey = randomBytes(32).toString('base64');
	try {
		const fixture = runStep(
			dir,
			Date.now(),
			`
 const user = await db.registerUser('Env Writer','env-writer@example.com','correct horse battery');
 const saved = storage.saveChatGPTAccount({
  userId:user.user.id,
  mode:'local',
  clientId:device.CODEX_CLIENT_ID,
  subject:'sub:acct',
  email:'env-writer@example.com',
  scopes:[device.CODEX_SCOPE],
  credentials:{accessToken:'env-access',refreshToken:'env-refresh',idToken:'env-id',codexAccountId:'acct'},
  expiresAt:Date.now()+3600_000,
  earliestRefreshAt:0
 });
 console.log(JSON.stringify({userId:user.user.id,accountId:saved.id,envelope:saved.credentialEnvelope}));`,
			{},
			{ FLAVORITHM_OAUTH_ENCRYPTION_KEY: configuredKey }
		);

		const memoryScript = `
 import assert from 'node:assert/strict';
 const storage = await import('./src/lib/server/oauth-storage.ts');
 const item = ${JSON.stringify(fixture)};
 delete process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY;
 assert.equal(storage.canDecryptChatGPTCredentials(item.userId, item.accountId, 'local', item.envelope), false);
 assert.throws(
  () => storage.decryptChatGPTCredentials(item.userId, item.accountId, 'local', item.envelope),
  /Local OAuth encryption is unavailable\\./
 );
 process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY = ${JSON.stringify(configuredKey)};
 assert.equal(storage.canDecryptChatGPTCredentials(item.userId, item.accountId, 'local', item.envelope), true);
 assert.equal(
  storage.decryptChatGPTCredentials(item.userId, item.accountId, 'local', item.envelope).accessToken,
  'env-access'
 );
 console.log('{}');
`;
		const memoryRun = spawnSync(process.execPath, ['--input-type=module'], {
			cwd: new URL('..', import.meta.url),
			input: memoryScript,
			encoding: 'utf8',
			env: { ...process.env, FLAVORITHM_DB_PATH: ':memory:' }
		});
		assert.equal(memoryRun.status, 0, memoryRun.stderr);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

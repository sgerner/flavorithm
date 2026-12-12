import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const seedScriptPath = resolve('scripts/seed-dev.mjs');
const resetScriptPath = resolve('scripts/reset-password.mjs');
const dockerfilePath = resolve('Dockerfile');

function runReset(args: string[], input?: string) {
	return spawnSync(process.execPath, [resetScriptPath, ...args], {
		encoding: 'utf8',
		input
	});
}

function runInlineWithDb(databasePath: string, code: string) {
	return spawnSync(process.execPath, ['--input-type=module', '-e', code], {
		encoding: 'utf8',
		env: { ...process.env, FLAVORITHM_DB_PATH: databasePath }
	});
}

test('CLI password reset rotates seeded passwords, revokes sessions, and unblocks account deletion', () => {
	const directory = mkdtempSync(join(tmpdir(), 'flavorithm-reset-cli-'));
	const databasePath = join(directory, 'dev-reset.sqlite');
	try {
		const seeded = spawnSync(process.execPath, [seedScriptPath, '--db', databasePath], {
			encoding: 'utf8'
		});
		assert.equal(seeded.status, 0, seeded.stderr);
		const initialPassword = seeded.stdout.match(/Generated password \(shown once\): ([^\s]+)/)?.[1];
		assert.ok(initialPassword);

		const setupSession = runInlineWithDb(
			databasePath,
			`
			import assert from 'node:assert/strict';
			import { loginUser, issuePasswordReset, getDatabase } from './src/lib/server/db.ts';
			const session = await loginUser('developer@flavorithm.test', ${JSON.stringify(initialPassword)});
			const reset = await issuePasswordReset('developer@flavorithm.test');
			assert.ok(session.token);
			assert.ok(reset?.token);
			getDatabase().close();
			`
		);
		assert.equal(setupSession.status, 0, setupSession.stderr);

		const generatedReset = runReset(['--email', 'DEVELOPER@flavorithm.test', '--db', databasePath]);
		assert.equal(generatedReset.status, 0, generatedReset.stderr);
		assert.match(generatedReset.stdout, /Reset local password for developer@flavorithm\.test/);
		const generatedPassword = generatedReset.stdout.match(
			/Generated password \(shown once\): ([^\s]+)/
		)?.[1];
		assert.equal(generatedPassword?.length, 32);
		assert.notEqual(generatedPassword, initialPassword);

		const dbAfterGenerated = new DatabaseSync(databasePath, { readOnly: true });
		assert.equal(
			(
				dbAfterGenerated.prepare('SELECT COUNT(*) AS count FROM sessions').get() as {
					count: number;
				}
			).count,
			0
		);
		assert.equal(
			(
				dbAfterGenerated.prepare('SELECT COUNT(*) AS count FROM password_reset_tokens').get() as {
					count: number;
				}
			).count,
			0
		);
		dbAfterGenerated.close();

		const stdinPassword = 'operator-stdin-replacement-password';
		const stdinReset = runReset(
			['--email', 'developer@flavorithm.test', '--db', databasePath, '--password-stdin'],
			`${stdinPassword}\n`
		);
		assert.equal(stdinReset.status, 0, stdinReset.stderr);
		assert.doesNotMatch(stdinReset.stdout, /Generated password/);
		assert.equal(stdinReset.stdout.includes(stdinPassword), false);

		const verifyAndDelete = runInlineWithDb(
			databasePath,
			`
			import assert from 'node:assert/strict';
			import { loginUser, deleteUserAccount, getDatabase } from './src/lib/server/db.ts';
			await assert.rejects(() => loginUser('developer@flavorithm.test', ${JSON.stringify(generatedPassword)}), { status: 401 });
			const loggedIn = await loginUser('developer@flavorithm.test', ${JSON.stringify(stdinPassword)});
			await deleteUserAccount(loggedIn.user.id, ${JSON.stringify(stdinPassword)});
			getDatabase().close();
			`
		);
		assert.equal(verifyAndDelete.status, 0, verifyAndDelete.stderr);

		const dbAfterDelete = new DatabaseSync(databasePath, { readOnly: true });
		assert.equal(
			(dbAfterDelete.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number })
				.count,
			0
		);
		dbAfterDelete.close();
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('CLI password reset rejects CLI password flags, missing databases, unknown emails, and SSO accounts', () => {
	const directory = mkdtempSync(join(tmpdir(), 'flavorithm-reset-guard-'));
	const missingPath = join(directory, 'missing.sqlite');
	const databasePath = join(directory, 'guards.sqlite');
	try {
		const rejectedFlag = runReset([
			'--email',
			'developer@flavorithm.test',
			'--db',
			missingPath,
			'--password',
			'never-on-argv-password'
		]);
		assert.notEqual(rejectedFlag.status, 0);
		assert.match(rejectedFlag.stderr, /Do not pass passwords on the command line/);
		assert.equal(existsSync(missingPath), false);

		const rejectedMissing = runReset(['--email', 'developer@flavorithm.test', '--db', missingPath]);
		assert.notEqual(rejectedMissing.status, 0);
		assert.match(rejectedMissing.stderr, /Database not found/);
		assert.equal(existsSync(missingPath), false);

		const createSsoUser = runInlineWithDb(
			databasePath,
			`
			import { resolveExternalIdentity, getDatabase } from './src/lib/server/db.ts';
			resolveExternalIdentity({
				issuer: 'https://idp.example.test',
				subject: 'cli-sso-subject',
				email: 'sso-user@example.test',
				name: 'SSO User',
				emailVerified: true
			});
			getDatabase().close();
			`
		);
		assert.equal(createSsoUser.status, 0, createSsoUser.stderr);

		const unknownEmail = runReset(['--email', 'missing@example.test', '--db', databasePath]);
		assert.notEqual(unknownEmail.status, 0);
		assert.match(unknownEmail.stderr, /No account found/);

		const ssoRejected = runReset(['--email', 'sso-user@example.test', '--db', databasePath]);
		assert.notEqual(ssoRejected.status, 0);
		assert.match(ssoRejected.stderr, /organization sign-in/);

		const shortStdin = runReset(
			['--email', 'sso-user@example.test', '--db', databasePath, '--password-stdin'],
			'too-short\n'
		);
		assert.notEqual(shortStdin.status, 0);
		assert.match(shortStdin.stderr, /between 10 and 128 characters/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('CLI password reset --password-stdin succeeds without printing secrets and revokes active sessions', () => {
	const directory = mkdtempSync(join(tmpdir(), 'flavorithm-reset-stdin-'));
	const databasePath = join(directory, 'stdin-success.sqlite');
	const initialPassword = 'initial stdin account password';
	const replacementPassword = 'piped stdin replacement password';
	try {
		const setup = runInlineWithDb(
			databasePath,
			`
			import assert from 'node:assert/strict';
			import { registerUser, loginUser, issuePasswordReset, getDatabase } from './src/lib/server/db.ts';
			const registered = await registerUser('Stdin Cook', 'stdin-cook@example.test', ${JSON.stringify(initialPassword)});
			const secondSession = await loginUser('stdin-cook@example.test', ${JSON.stringify(initialPassword)});
			const reset = await issuePasswordReset('stdin-cook@example.test');
			assert.ok(registered.token);
			assert.ok(secondSession.token);
			assert.ok(reset?.token);
			getDatabase().close();
			`
		);
		assert.equal(setup.status, 0, setup.stderr);

		const result = runReset(
			['--email=STDIN-COOK@example.test', `--db=${databasePath}`, '--password-stdin'],
			`${replacementPassword}\r\n`
		);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Reset local password for stdin-cook@example\.test/);
		assert.match(result.stdout, /Revoked all active sessions and pending password reset links/);
		assert.doesNotMatch(result.stdout, /Generated password/);
		assert.equal(result.stdout.includes(replacementPassword), false);
		assert.equal(result.stderr.includes(replacementPassword), false);

		const verify = runInlineWithDb(
			databasePath,
			`
			import assert from 'node:assert/strict';
			import { loginUser, getDatabase } from './src/lib/server/db.ts';
			const db = getDatabase();
			assert.equal((db.prepare('SELECT COUNT(*) AS count FROM sessions').get()).count, 0);
			assert.equal((db.prepare('SELECT COUNT(*) AS count FROM password_reset_tokens').get()).count, 0);
			await assert.rejects(() => loginUser('stdin-cook@example.test', ${JSON.stringify(initialPassword)}), { status: 401 });
			const freshSession = await loginUser('stdin-cook@example.test', ${JSON.stringify(replacementPassword)});
			assert.equal(freshSession.user.email, 'stdin-cook@example.test');
			db.close();
			`
		);
		assert.equal(verify.status, 0, verify.stderr);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('scripts/reset-password.mjs runs standalone without src/ in a read-only script directory and is copied into Dockerfile runtime stage', () => {
	const dockerfile = readFileSync(dockerfilePath, 'utf8');
	const dockerignore = readFileSync(resolve('.dockerignore'), 'utf8');
	const runtimeStageMatch = dockerfile.match(/^FROM\s+\S+\s+AS\s+runtime\b/im);
	assert.ok(
		runtimeStageMatch && runtimeStageMatch.index !== undefined,
		'Expected Dockerfile to define a runtime stage'
	);
	const runtimeStage = dockerfile.slice(runtimeStageMatch.index);
	assert.match(dockerignore, /^!scripts\/reset-password\.mjs$/m);
	assert.match(
		runtimeStage,
		/COPY --chown=node:node scripts\/reset-password\.mjs \.\/scripts\/reset-password\.mjs/
	);
	assert.match(runtimeStage, /NPM_CONFIG_CACHE=\/tmp\/\.npm/);
	assert.doesNotMatch(runtimeStage, /COPY [^\n]*\bsrc\b/);

	const resetSource = readFileSync(resetScriptPath, 'utf8');
	assert.doesNotMatch(resetSource, /src\/lib\/server\/db/);

	const sandboxRoot = mkdtempSync(join(tmpdir(), 'flavorithm-reset-standalone-'));
	const readOnlyAppDir = join(sandboxRoot, 'app');
	const dataDir = join(sandboxRoot, 'data');
	const databasePath = join(dataDir, 'flavorithm.sqlite');
	const standaloneScript = join(readOnlyAppDir, 'reset-password.mjs');
	const symlinkScript = join(sandboxRoot, 'reset-password-link.mjs');

	try {
		spawnSync('mkdir', ['-p', readOnlyAppDir, dataDir]);
		copyFileSync(resetScriptPath, standaloneScript);
		symlinkSync(standaloneScript, symlinkScript);
		chmodSync(standaloneScript, 0o444);
		chmodSync(readOnlyAppDir, 0o555);

		const initialPassword = 'before-standalone-reset-pass';
		const replacementPassword = 'after-standalone-reset-pass';
		const symlinkReplacementPassword = 'after-symlink-reset-password';
		const setup = runInlineWithDb(
			databasePath,
			`
			import assert from 'node:assert/strict';
			import { registerUser, issuePasswordReset, getDatabase } from './src/lib/server/db.ts';
			const created = await registerUser('Container Operator', 'operator@example.test', ${JSON.stringify(initialPassword)});
			const reset = await issuePasswordReset('operator@example.test');
			assert.ok(created.token);
			assert.ok(reset?.token);
			getDatabase().close();
			`
		);
		assert.equal(setup.status, 0, setup.stderr);

		const result = spawnSync(
			process.execPath,
			[
				standaloneScript,
				'--email',
				'operator@example.test',
				'--db',
				databasePath,
				'--password-stdin'
			],
			{
				cwd: readOnlyAppDir,
				encoding: 'utf8',
				input: `${replacementPassword}\n`
			}
		);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Reset local password for operator@example\.test/);

		const symlinkResult = spawnSync(
			process.execPath,
			[symlinkScript, '--email', 'operator@example.test', '--db', databasePath, '--password-stdin'],
			{
				cwd: readOnlyAppDir,
				encoding: 'utf8',
				input: `${symlinkReplacementPassword}\n`
			}
		);
		assert.equal(symlinkResult.status, 0, symlinkResult.stderr);
		assert.match(symlinkResult.stdout, /Reset local password for operator@example\.test/);

		const verify = runInlineWithDb(
			databasePath,
			`
			import assert from 'node:assert/strict';
			import { loginUser, getDatabase } from './src/lib/server/db.ts';
			const db = getDatabase();
			assert.equal((db.prepare('SELECT COUNT(*) AS count FROM sessions').get()).count, 0);
			assert.equal((db.prepare('SELECT COUNT(*) AS count FROM password_reset_tokens').get()).count, 0);
			await assert.rejects(() => loginUser('operator@example.test', ${JSON.stringify(initialPassword)}), { status: 401 });
			await assert.rejects(() => loginUser('operator@example.test', ${JSON.stringify(replacementPassword)}), { status: 401 });
			const fresh = await loginUser('operator@example.test', ${JSON.stringify(symlinkReplacementPassword)});
			assert.equal(fresh.user.email, 'operator@example.test');
			db.close();
			`
		);
		assert.equal(verify.status, 0, verify.stderr);
	} finally {
		try {
			chmodSync(readOnlyAppDir, 0o755);
			chmodSync(standaloneScript, 0o644);
		} catch {
			// Ignore cleanup permission errors if paths were never created.
		}
		rmSync(sandboxRoot, { recursive: true, force: true });
	}
});

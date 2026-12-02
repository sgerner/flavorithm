import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const usage =
	'Usage: npm run auth:reset-password -- --email <user@example.com> [--db /path/to/flavorithm.sqlite] [--password-stdin]';

const LOCAL_EMAIL_CHARS = /^[a-z0-9_'+\-.]+$/i;
const LOCAL_EMAIL_END = /[a-z0-9_+-]$/i;
const DOMAIN_LABEL_CHARS = /^[a-z0-9-]+$/i;
const DOMAIN_TLD_CHARS = /^[a-z]{2,}$/i;

/** @param {string} value */
function isValidEmail(value) {
	if (!value || value.length > 254 || value.includes('..')) return false;
	const atIndex = value.indexOf('@');
	if (atIndex <= 0 || atIndex !== value.lastIndexOf('@')) return false;
	const local = value.slice(0, atIndex);
	const domain = value.slice(atIndex + 1);
	if (local.startsWith('.') || local.endsWith('.')) return false;
	if (!LOCAL_EMAIL_CHARS.test(local) || !LOCAL_EMAIL_END.test(local)) return false;
	const labels = domain.split('.');
	if (labels.length < 2) return false;
	const tld = labels[labels.length - 1];
	if (!tld || !DOMAIN_TLD_CHARS.test(tld)) return false;
	return labels.every(
		(label) =>
			label.length > 0 &&
			!label.startsWith('-') &&
			!label.endsWith('-') &&
			DOMAIN_LABEL_CHARS.test(label)
	);
}

/**
 * @param {string} password
 * @param {Buffer} salt
 * @param {number} length
 * @returns {Promise<Buffer>}
 */
function deriveScrypt(password, salt, length) {
	return new Promise((resolvePromise, rejectPromise) => {
		scryptCallback(
			password,
			salt,
			length,
			{ N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
			(error, derived) => {
				if (error) rejectPromise(error);
				else resolvePromise(derived);
			}
		);
	});
}

/**
 * @param {string} password
 * @returns {Promise<string>}
 */
async function passwordDigest(password) {
	const salt = randomBytes(16);
	const derived = await deriveScrypt(password, salt, 64);
	return `scrypt$16384$8$1$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

/** @param {string[]} args */
export function parseArguments(args) {
	let email = '';
	let databasePath = process.env.FLAVORITHM_DB_PATH
		? resolve(process.env.FLAVORITHM_DB_PATH)
		: resolve(process.cwd(), 'data', 'flavorithm.sqlite');
	let passwordStdin = false;

	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '--email') {
			const value = args[index + 1];
			if (!value || value.startsWith('--')) throw new Error(usage);
			email = value.trim().toLowerCase();
			index += 1;
			continue;
		}
		if (arg.startsWith('--email=')) {
			email = arg.slice('--email='.length).trim().toLowerCase();
			if (!email) throw new Error(usage);
			continue;
		}
		if (arg === '--db') {
			const value = args[index + 1];
			if (!value || value.startsWith('--')) throw new Error(usage);
			databasePath = resolve(value);
			index += 1;
			continue;
		}
		if (arg.startsWith('--db=')) {
			const value = arg.slice('--db='.length).trim();
			if (!value) throw new Error(usage);
			databasePath = resolve(value);
			continue;
		}
		if (arg === '--password-stdin') {
			passwordStdin = true;
			continue;
		}
		if (arg === '--password' || arg.startsWith('--password=')) {
			throw new Error(
				`Do not pass passwords on the command line. Pipe a password with --password-stdin or omit it to generate one.\n${usage}`
			);
		}
		throw new Error(usage);
	}

	if (!email) throw new Error(usage);
	return { email, databasePath, passwordStdin };
}

function readStdinPassword() {
	const raw = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
	if (/[\r\n]/.test(raw)) {
		throw new Error('Password from standard input must be a single line.');
	}
	if (raw.length < 10 || raw.length > 128) {
		throw new Error('Password must be between 10 and 128 characters long.');
	}
	return raw;
}

/**
 * @param {string} databasePath
 * @param {string} email
 */
function inspectTargetAccount(databasePath, email) {
	if (!existsSync(databasePath) || statSync(databasePath).size === 0) {
		throw new Error(
			`Database not found at ${databasePath}. Pass --db or set FLAVORITHM_DB_PATH to an existing Flavorithm SQLite database.`
		);
	}

	const db = new DatabaseSync(databasePath, { readOnly: true });
	try {
		const hasUsersTable = db
			.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")
			.get();
		if (!hasUsersTable) {
			throw new Error(`No Flavorithm users table found in ${databasePath}.`);
		}
		const userColumns = /** @type {Array<{ name?: unknown }>} */ (
			db.prepare('PRAGMA table_info(users)').all()
		);
		const hasSsoColumn = userColumns.some((column) => column.name === 'sso_only');
		const row = /** @type {{ email: string; sso_only: number } | undefined} */ (
			db
				.prepare(
					hasSsoColumn
						? 'SELECT email, sso_only FROM users WHERE email = ? COLLATE NOCASE'
						: 'SELECT email, 0 AS sso_only FROM users WHERE email = ? COLLATE NOCASE'
				)
				.get(email)
		);
		if (!row) {
			throw new Error(`No account found for ${email} in ${databasePath}.`);
		}
		if (row.sso_only) {
			throw new Error(
				`Account ${row.email} uses organization sign-in and does not have a local password.`
			);
		}
	} finally {
		db.close();
	}
}

/**
 * @param {string} databasePath
 * @param {string} emailInput
 * @param {string} password
 * @returns {Promise<{ email: string }>}
 */
export async function resetLocalUserPasswordInDatabase(databasePath, emailInput, password) {
	if (password.length < 10 || password.length > 128) {
		throw new Error('Password must be between 10 and 128 characters long.');
	}
	const email = emailInput.trim().toLowerCase();
	inspectTargetAccount(databasePath, email);
	if (!isValidEmail(email)) {
		throw new Error('Please provide a valid email address.');
	}
	const passwordHash = await passwordDigest(password);

	const db = new DatabaseSync(databasePath);
	try {
		db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
		const hasResetTokensTable = Boolean(
			db
				.prepare(
					"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'password_reset_tokens'"
				)
				.get()
		);
		const hasSessionsTable = Boolean(
			db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()
		);
		const userColumns = /** @type {Array<{ name?: unknown }>} */ (
			db.prepare('PRAGMA table_info(users)').all()
		);
		const hasSsoColumn = userColumns.some((column) => column.name === 'sso_only');

		db.exec('BEGIN IMMEDIATE');
		try {
			const current = /** @type {{ id: string; email: string; sso_only: number } | undefined} */ (
				db
					.prepare(
						hasSsoColumn
							? 'SELECT id, email, sso_only FROM users WHERE email = ? COLLATE NOCASE'
							: 'SELECT id, email, 0 AS sso_only FROM users WHERE email = ? COLLATE NOCASE'
					)
					.get(email)
			);
			if (!current) {
				throw new Error(`No account found for ${email} in ${databasePath}.`);
			}
			if (current.sso_only) {
				throw new Error(
					`Account ${current.email} uses organization sign-in and does not have a local password.`
				);
			}
			db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, current.id);
			if (hasResetTokensTable) {
				db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(current.id);
			}
			if (hasSessionsTable) {
				db.prepare('DELETE FROM sessions WHERE user_id = ?').run(current.id);
			}
			db.exec('COMMIT');
			return { email: current.email };
		} catch (error) {
			try {
				db.exec('ROLLBACK');
			} catch {
				// Ignore rollback failures when SQLite has already aborted the transaction.
			}
			throw error;
		}
	} finally {
		db.close();
	}
}

function isDirectExecution() {
	const entry = process.argv[1];
	return Boolean(entry && import.meta.url === pathToFileURL(resolve(entry)).href);
}

async function main() {
	const { email, databasePath, passwordStdin } = parseArguments(process.argv.slice(2));
	if (passwordStdin) {
		const updated = await resetLocalUserPasswordInDatabase(
			databasePath,
			email,
			readStdinPassword()
		);
		console.log(`Reset local password for ${updated.email} in ${databasePath}.`);
		console.log('Revoked all active sessions and pending password reset links for this account.');
		return;
	}
	const generated = randomBytes(24).toString('base64url');
	const updated = await resetLocalUserPasswordInDatabase(databasePath, email, generated);
	console.log(`Reset local password for ${updated.email} in ${databasePath}.`);
	console.log('Revoked all active sessions and pending password reset links for this account.');
	console.log(`Generated password (shown once): ${generated}`);
}

if (isDirectExecution()) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	});
}

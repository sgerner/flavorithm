import {
	createHash,
	hash,
	randomBytes,
	scrypt as scryptCallback,
	timingSafeEqual
} from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { formatRetryWait, HOST_CONNECTION_ID } from '#lib/ai-connections.ts';
import { evictChatGPTModelCatalog } from './chatgpt-inference.ts';
import { createNewUserState } from '#lib/data.ts';
import {
	IDENTITY_MISMATCH_CODE,
	IDENTITY_MISMATCH_MESSAGE,
	hasIdentityPreconditionMismatch
} from '#lib/identity-headers.ts';
import {
	appStateSchema,
	preferencesSchema,
	validateKitchenState,
	validateKitchenStateInPlace
} from '#lib/state-schema.ts';
import type { AppState, Preferences, User } from '#lib/types.ts';

export { formatRetryWait };

type SessionAuthSource = 'local' | 'oidc' | 'proxy';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 48 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 1_000_000;
const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_PREFERENCES: Preferences = {
	diet: 'none',
	allergies: '',
	maxTime: 45,
	complexity: 'Easy',
	theme: 'nosh',
	dark: false,
	provider: 'openai',
	model: 'gpt-4o-mini'
};

const databasePath =
	process.env.FLAVORITHM_DB_PATH ?? resolve(process.cwd(), 'data', 'flavorithm.sqlite');
if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

const db = new DatabaseSync(databasePath);
export function getDatabase(): DatabaseSync {
	return db;
}

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  ${databasePath === ':memory:' ? '' : 'PRAGMA journal_mode = WAL;'}
  CREATE TABLE IF NOT EXISTS households (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE RESTRICT,
    email_verified_at INTEGER,
    sso_only INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS users_household_idx ON users(household_id);
  CREATE TABLE IF NOT EXISTS household_state (
    household_id TEXT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
    state_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    preferences_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    auth_source TEXT NOT NULL DEFAULT 'local',
    issuer TEXT,
    subject TEXT,
    client_id TEXT,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS external_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  );
  CREATE INDEX IF NOT EXISTS external_identities_user_idx ON external_identities(user_id);
  CREATE TABLE IF NOT EXISTS oidc_login_transactions (
    state_hash TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    return_to TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS oidc_login_transactions_expiry_idx ON oidc_login_transactions(expires_at);
  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS password_reset_user_idx ON password_reset_tokens(user_id);
  CREATE INDEX IF NOT EXISTS password_reset_expiry_idx ON password_reset_tokens(expires_at);
  CREATE TABLE IF NOT EXISTS household_invites (
    code_hash TEXT PRIMARY KEY,
    invite_id TEXT,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    uses_remaining INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS household_invites_household_expiry_idx ON household_invites(household_id, expires_at);
  CREATE INDEX IF NOT EXISTS household_invites_created_by_idx ON household_invites(created_by);
  CREATE INDEX IF NOT EXISTS household_invites_expiry_idx ON household_invites(expires_at);
  CREATE TABLE IF NOT EXISTS email_verification_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS email_verification_user_idx ON email_verification_tokens(user_id);
  CREATE INDEX IF NOT EXISTS email_verification_expiry_idx ON email_verification_tokens(expires_at);
`);

function ensureVersionColumn(table: 'household_state' | 'user_preferences'): void {
	const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
	if (!columns.some((column) => column.name === 'version')) {
		db.exec(`ALTER TABLE ${table} ADD COLUMN version INTEGER NOT NULL DEFAULT 1`);
	}
}
ensureVersionColumn('household_state');
ensureVersionColumn('user_preferences');
const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
if (!userColumns.some((column) => column.name === 'email_verified_at')) {
	db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER');
}
const inviteColumns = db.prepare('PRAGMA table_info(household_invites)').all() as Array<{
	name: string;
}>;
if (!inviteColumns.some((column) => column.name === 'invite_id')) {
	db.exec('ALTER TABLE household_invites ADD COLUMN invite_id TEXT');
}
db.exec(`
  UPDATE household_invites SET invite_id = code_hash WHERE invite_id IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS household_invites_id_idx ON household_invites(invite_id);
`);
db.prepare('UPDATE household_invites SET uses_remaining = 1 WHERE uses_remaining > 1').run();
const userAuthColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
if (!userAuthColumns.some((column) => column.name === 'sso_only')) {
	db.exec('ALTER TABLE users ADD COLUMN sso_only INTEGER NOT NULL DEFAULT 0');
}
const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
if (!sessionColumns.some((column) => column.name === 'auth_source')) {
	db.exec("ALTER TABLE sessions ADD COLUMN auth_source TEXT NOT NULL DEFAULT 'local'");
}
if (!sessionColumns.some((column) => column.name === 'issuer')) {
	db.exec('ALTER TABLE sessions ADD COLUMN issuer TEXT');
}
if (!sessionColumns.some((column) => column.name === 'subject')) {
	db.exec('ALTER TABLE sessions ADD COLUMN subject TEXT');
}
if (!sessionColumns.some((column) => column.name === 'client_id')) {
	db.exec('ALTER TABLE sessions ADD COLUMN client_id TEXT');
}

const id = () => randomBytes(16).toString('hex');
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const RESET_TOKEN_V2_PREFIX = 'v2:';
const RESET_TOKEN_V2_DOMAIN = 'flavorithm:reset-token:v2:';
function hashResetToken(token: string): string {
	return `${RESET_TOKEN_V2_PREFIX}${hash('sha256', `${RESET_TOKEN_V2_DOMAIN}${token}`, 'hex')}`;
}

const LEGACY_RESET_TOKEN_SALT = Buffer.from('flavorithm:password-reset-token:v1');
async function deriveLegacyResetTokenHash(token: string): Promise<string> {
	return (await deriveScrypt(token, LEGACY_RESET_TOKEN_SALT, 32)).toString('hex');
}

const MAX_CONCURRENT_SCRYPT = 2;
let activeScryptJobs = 0;
let pumpingScryptQueue = false;
const scryptQueue: Array<() => void> = [];

function pumpScryptQueue(): void {
	if (pumpingScryptQueue) return;
	pumpingScryptQueue = true;
	try {
		while (activeScryptJobs < MAX_CONCURRENT_SCRYPT && scryptQueue.length > 0) {
			const next = scryptQueue.shift()!;
			activeScryptJobs += 1;
			next();
		}
	} finally {
		pumpingScryptQueue = false;
	}
}

function deriveScrypt(password: string, salt: Buffer, length: number): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scryptQueue.push(() => {
			let released = false;
			const releaseSlot = () => {
				if (released) return;
				released = true;
				activeScryptJobs -= 1;
				pumpScryptQueue();
			};
			try {
				scryptCallback(
					password,
					salt,
					length,
					{ N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
					(error, derived) => {
						releaseSlot();
						if (error) reject(error);
						else resolve(derived);
					}
				);
			} catch (error) {
				releaseSlot();
				reject(error);
			}
		});
		pumpScryptQueue();
	});
}

const prevalidatedStates = new WeakSet<AppState>();

export function validateAppState(value: unknown): AppState | null {
	return validateKitchenState(value);
}

export function validateAppStateForSave(value: unknown): AppState | null {
	const validated = validateKitchenStateInPlace(value);
	if (validated) prevalidatedStates.add(validated);
	return validated;
}

export async function readJson(request: Request): Promise<unknown> {
	const contentLength = Number(request.headers.get('content-length') ?? 0);
	if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
		throw new ApiError(413, 'Request body is too large');
	}
	const body = await request.text();
	if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES)
		throw new ApiError(413, 'Request body is too large');
	try {
		return JSON.parse(body) as unknown;
	} catch {
		throw new ApiError(400, 'Request body must be valid JSON');
	}
}

export class ApiError extends Error {
	readonly status: number;
	readonly code?: string;
	readonly retryAfter?: number;
	readonly householdName?: string;
	readonly ownerName?: string;

	constructor(
		status: number,
		message: string,
		meta?:
			| string
			| number
			| {
					code?: string;
					retryAfter?: number;
					householdName?: string;
					ownerName?: string;
			  }
	) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		if (typeof meta === 'string') {
			if (meta) this.code = meta;
		} else if (typeof meta === 'number') {
			this.retryAfter = meta;
		} else if (meta) {
			if (meta.code) this.code = meta.code;
			if (meta.retryAfter !== undefined) this.retryAfter = meta.retryAfter;
			if (meta.householdName !== undefined) this.householdName = meta.householdName;
			if (meta.ownerName !== undefined) this.ownerName = meta.ownerName;
		}
	}
}

export function errorResponse(error: unknown): Response {
	const status = error instanceof ApiError ? error.status : 500;
	const message = error instanceof ApiError ? error.message : 'An unexpected server error occurred';
	const headers =
		error instanceof ApiError && error.retryAfter
			? { 'Retry-After': String(Math.max(1, Math.ceil(error.retryAfter))) }
			: undefined;
	if (status === 500) console.error('API request failed:', error);
	const body: Record<string, unknown> = { error: message };
	if (error instanceof ApiError) {
		if (error.code) body.code = error.code;
		if (error.householdName !== undefined) body.householdName = error.householdName;
		if (error.ownerName !== undefined) body.ownerName = error.ownerName;
	}
	return Response.json(body, { status, ...(headers ? { headers } : {}) });
}

export function assertSameOrigin(request: Request): void {
	const origin = request.headers.get('origin');
	if (origin && origin !== new URL(request.url).origin)
		throw new ApiError(403, 'Cross-origin request rejected');
}

export function clientAddress(event: { getClientAddress?: () => string }): string | null {
	try {
		const address = event.getClientAddress?.().trim();
		return address ? address : null;
	} catch {
		return null;
	}
}

type DbUserRow = {
	id: string;
	name: string;
	email: string;
	household_id: string;
	household_name?: string | null;
	email_verified_at?: number | null;
};
function toUser(row: DbUserRow): User {
	return {
		id: row.id,
		name: row.name,
		email: row.email,
		householdId: row.household_id,
		...(typeof row.household_name === 'string' ? { householdName: row.household_name } : {}),
		emailVerified: row.email_verified_at != null
	};
}

function getCurrentUser(userId: string): DbUserRow | undefined {
	return db
		.prepare(
			`SELECT users.id, users.name, users.email, users.household_id,
			        households.name AS household_name, users.email_verified_at
			 FROM users
			 LEFT JOIN households ON households.id = users.household_id
			 WHERE users.id = ?`
		)
		.get(userId) as DbUserRow | undefined;
}

function assertCurrentHousehold(user: User): DbUserRow {
	const current = getCurrentUser(user.id);
	if (!current) throw new ApiError(401, 'Authentication required');
	if (current.household_id !== user.householdId) {
		throw new ApiError(
			409,
			'Your household changed. Reload the latest kitchen and try again.',
			IDENTITY_MISMATCH_CODE
		);
	}
	return current;
}

export function assertIdentityPreconditions(
	user: Pick<User, 'id'> & { householdId?: string },
	input?: {
		request?: Request;
		url?: URL;
		body?: unknown;
		checkHousehold?: boolean;
	}
): void {
	if (hasIdentityPreconditionMismatch(user, input)) {
		throw new ApiError(409, IDENTITY_MISMATCH_MESSAGE, IDENTITY_MISMATCH_CODE);
	}
}

let lastSessionCleanupAt = 0;
function cleanupExpiredSessions(now: number): void {
	if (now >= lastSessionCleanupAt && now - lastSessionCleanupAt < SESSION_CLEANUP_INTERVAL_MS)
		return;
	db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
	lastSessionCleanupAt = now;
}

export const OIDC_MAX_SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function findSessionUser(
	token: string | undefined,
	scope:
		{ source: 'local' } | { source: 'oidc'; issuer: string; clientId: string; maxAgeMs: number }
): User | null {
	const now = Date.now();
	if (scope.source === 'local') {
		cleanupExpiredSessions(now);
	}
	if (!token || token.length > 200) return null;
	const baseSql = `SELECT users.id, users.name, users.email, users.household_id,
		        households.name AS household_name, users.email_verified_at
		FROM sessions
		JOIN users ON users.id = sessions.user_id
		LEFT JOIN households ON households.id = users.household_id
		WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND sessions.auth_source = ?`;
	const row = (
		scope.source === 'oidc'
			? db
					.prepare(
						`${baseSql} AND sessions.created_at > ? AND sessions.issuer = ? AND sessions.client_id = ?`
					)
					.get(
						hashToken(token),
						now,
						scope.source,
						now - scope.maxAgeMs,
						scope.issuer,
						scope.clientId
					)
			: db.prepare(baseSql).get(hashToken(token), now, scope.source)
	) as DbUserRow | undefined;
	return row ? toUser(row) : null;
}

export function getUserFromSession(token: string | undefined): User | null {
	return findSessionUser(token, { source: 'local' });
}

export function getUserFromOidcSession(
	token: string | undefined,
	issuer: string,
	clientId: string,
	maxAgeMs = OIDC_MAX_SESSION_AGE_MS
): User | null {
	return findSessionUser(token, { source: 'oidc', issuer, clientId, maxAgeMs });
}

export function refreshOidcSession(
	token: string | undefined,
	issuer: string,
	clientId: string,
	ttlMs: number,
	maxAgeMs = OIDC_MAX_SESSION_AGE_MS,
	allowRenew = true
): { user: User; token: string; expiresAt: number; setCookie: boolean } | null {
	if (!token || token.length > 200) return null;
	const now = Date.now();
	const tokenHash = hashToken(token);
	const row = db
		.prepare(
			`SELECT users.id, users.name, users.email, users.household_id, users.email_verified_at,
			        sessions.expires_at, sessions.created_at
			 FROM sessions JOIN users ON users.id = sessions.user_id
			 WHERE sessions.token_hash = ? AND sessions.expires_at > ?
			   AND sessions.auth_source = 'oidc' AND sessions.issuer = ? AND sessions.client_id = ?`
		)
		.get(tokenHash, now, issuer, clientId) as
		(DbUserRow & { expires_at: number; created_at: number }) | undefined;
	if (!row) return null;
	const maxExpiresAt = row.created_at + maxAgeMs;
	if (maxExpiresAt <= now) return null;
	const effectiveExpiresAt = Math.min(row.expires_at, maxExpiresAt);
	const user = toUser(row);
	if (!allowRenew || effectiveExpiresAt - now >= ttlMs / 2) {
		return { user, token, expiresAt: effectiveExpiresAt, setCookie: false };
	}
	const nextExpiresAt = Math.min(now + ttlMs, maxExpiresAt);
	if (nextExpiresAt <= row.expires_at) {
		return { user, token, expiresAt: effectiveExpiresAt, setCookie: false };
	}
	const updated = db
		.prepare(
			`UPDATE sessions SET expires_at = MAX(expires_at, ?)
			 WHERE token_hash = ? AND auth_source = 'oidc' AND issuer = ? AND client_id = ?
			   AND expires_at > ? AND created_at > ?
			 RETURNING expires_at`
		)
		.get(nextExpiresAt, tokenHash, issuer, clientId, now, now - maxAgeMs) as
		{ expires_at: number } | undefined;
	if (!updated) return null;
	return {
		user,
		token,
		expiresAt: Math.min(updated.expires_at, maxExpiresAt),
		setCookie: true
	};
}

/** Return the stored hash for a live session without exposing its bearer token. */
export function getSessionBinding(token: string | undefined): string | null {
	if (!token || token.length > 200) return null;
	const rawMode = process.env.FLAVORITHM_AUTH_MODE;
	const configuredMode = rawMode === undefined ? 'local' : rawMode.trim().toLowerCase();
	const source =
		configuredMode === 'local'
			? 'local'
			: configuredMode === 'oidc'
				? 'oidc'
				: configuredMode === 'proxy'
					? 'proxy'
					: null;
	if (!source) return null;
	const now = Date.now();
	const binding = hashToken(token);
	let oidcIssuer = '';
	if (source === 'oidc') {
		try {
			oidcIssuer = new URL(process.env.FLAVORITHM_OIDC_ISSUER?.trim() ?? '').href;
		} catch {
			return null;
		}
	}
	const query =
		source === 'oidc'
			? {
					sql: 'SELECT 1 AS active FROM sessions WHERE token_hash = ? AND expires_at > ? AND created_at > ? AND auth_source = ? AND issuer = ? AND client_id = ?',
					parameters: [
						binding,
						now,
						now - OIDC_MAX_SESSION_AGE_MS,
						source,
						oidcIssuer,
						process.env.FLAVORITHM_OIDC_CLIENT_ID?.trim() ?? ''
					]
				}
			: source === 'proxy'
				? {
						sql: 'SELECT 1 AS active FROM sessions WHERE token_hash = ? AND expires_at > ? AND auth_source = ? AND issuer = ?',
						parameters: [
							binding,
							now,
							source,
							process.env.FLAVORITHM_PROXY_ISSUER?.trim() || 'flavorithm:proxy'
						]
					}
				: {
						sql: 'SELECT 1 AS active FROM sessions WHERE token_hash = ? AND expires_at > ? AND auth_source = ?',
						parameters: [binding, now, source]
					};
	const row = db.prepare(query.sql).get(...query.parameters) as { active: number } | undefined;
	return row ? binding : null;
}

function deleteSessionByToken(token: string | undefined, authSource?: SessionAuthSource): void {
	if (!token || token.length > 200) return;
	if (authSource) {
		db.prepare('DELETE FROM sessions WHERE token_hash = ? AND auth_source = ?').run(
			hashToken(token),
			authSource
		);
		return;
	}
	db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function deleteSession(token: string | undefined): void {
	deleteSessionByToken(token);
}

export function createOidcLoginTransaction(input: {
	state: string;
	browserToken: string;
	codeVerifier: string;
	nonce: string;
	returnTo: string;
	ttlMs?: number;
}): void {
	const now = Date.now();
	db.prepare('DELETE FROM oidc_login_transactions WHERE expires_at <= ?').run(now);
	db.prepare(
		`INSERT INTO oidc_login_transactions
		 (state_hash, browser_hash, code_verifier, nonce, return_to, expires_at, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`
	).run(
		hashToken(input.state),
		hashToken(input.browserToken),
		input.codeVerifier,
		input.nonce,
		input.returnTo,
		now + (input.ttlMs ?? 10 * 60 * 1000),
		now
	);
}

export function consumeOidcLoginTransaction(
	state: string,
	browserToken: string
): { codeVerifier: string; nonce: string; returnTo: string } | null {
	if (state.length > 500 || browserToken.length > 200) return null;
	const row = db
		.prepare(
			`DELETE FROM oidc_login_transactions
			 WHERE state_hash = ? AND browser_hash = ? AND expires_at > ?
			 RETURNING code_verifier, nonce, return_to`
		)
		.get(hashToken(state), hashToken(browserToken), Date.now()) as
		{ code_verifier: string; nonce: string; return_to: string } | undefined;
	return row
		? { codeVerifier: row.code_verifier, nonce: row.nonce, returnTo: row.return_to }
		: null;
}

function createSession(
	user: User,
	source: SessionAuthSource = 'local',
	issuer?: string,
	subject?: string,
	clientId?: string,
	ttlMs = SESSION_TTL_MS
): { token: string; expiresAt: number } {
	const token = randomBytes(32).toString('base64url');
	const now = Date.now();
	const expiresAt = now + ttlMs;
	db.prepare(
		'INSERT INTO sessions(token_hash, user_id, auth_source, issuer, subject, client_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
	).run(
		hashToken(token),
		user.id,
		source,
		issuer ?? null,
		subject ?? null,
		clientId ?? null,
		expiresAt,
		now
	);
	cleanupExpiredSessions(now);
	return { token, expiresAt };
}

export function createOidcSession(
	user: User,
	issuer: string,
	subject: string,
	clientId: string,
	ttlMs: number
): { token: string; expiresAt: number } {
	return createSession(user, 'oidc', issuer, subject, clientId, ttlMs);
}

export function ensureProxyBindingSession(
	currentToken: string | undefined,
	user: User,
	issuer: string,
	subject: string,
	ttlMs: number
): { token: string; expiresAt: number; setCookie: boolean } {
	const now = Date.now();
	if (currentToken && currentToken.length <= 200) {
		const tokenHash = hashToken(currentToken);
		const existing = db
			.prepare(
				`SELECT user_id, issuer, subject, expires_at
				 FROM sessions
				 WHERE token_hash = ? AND auth_source = 'proxy'`
			)
			.get(tokenHash) as
			| {
					user_id: string;
					issuer: string | null;
					subject: string | null;
					expires_at: number;
			  }
			| undefined;
		if (existing) {
			if (
				existing.user_id === user.id &&
				existing.issuer === issuer &&
				existing.subject === subject &&
				existing.expires_at > now
			) {
				if (existing.expires_at - now >= ttlMs / 2) {
					return { token: currentToken, expiresAt: existing.expires_at, setCookie: false };
				}
				const expiresAt = now + ttlMs;
				db.prepare(
					"UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND auth_source = 'proxy'"
				).run(expiresAt, tokenHash);
				return { token: currentToken, expiresAt, setCookie: true };
			}
			// Identity changes or expired bindings revoke the previous binding so an
			// outstanding OAuth callback cannot be completed under a different proxy identity.
			db.prepare("DELETE FROM sessions WHERE token_hash = ? AND auth_source = 'proxy'").run(
				tokenHash
			);
		}
	}
	return { ...createSession(user, 'proxy', issuer, subject, undefined, ttlMs), setCookie: true };
}

export function revokeProxyBindingSession(token: string | undefined): void {
	deleteSessionByToken(token, 'proxy');
}

export function revokeOidcSession(token: string | undefined): void {
	deleteSessionByToken(token, 'oidc');
}

async function passwordDigest(password: string): Promise<string> {
	const salt = randomBytes(16);
	const derived = await deriveScrypt(password, salt, 64);
	return `scrypt$16384$8$1$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
	const [scheme, n, r, p, saltText, digestText] = encoded.split('$');
	if (scheme !== 'scrypt' || n !== '16384' || r !== '8' || p !== '1' || !saltText || !digestText)
		return false;
	try {
		const expected = Buffer.from(digestText, 'base64url');
		const actual = await deriveScrypt(
			password,
			Buffer.from(saltText, 'base64url'),
			expected.length
		);
		return actual.length === expected.length && timingSafeEqual(actual, expected);
	} catch {
		return false;
	}
}

function provisionUserAccount(input: {
	name: string;
	email: string;
	passwordHash: string;
	emailVerifiedAt: number | null;
	ssoOnly: 0 | 1;
	now: number;
	targetHousehold?: { id: string; name: string };
}): User {
	const userId = id();
	const { preferences, ...initialSharedState } = createNewUserState();
	let householdId: string;
	let householdName: string;
	if (input.targetHousehold) {
		householdId = input.targetHousehold.id;
		householdName = input.targetHousehold.name;
	} else {
		householdId = id();
		householdName = `${input.name}’s household`;
		db.prepare('INSERT INTO households(id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').run(
			householdId,
			householdName,
			userId,
			input.now
		);
	}
	db.prepare(
		'INSERT INTO users(id, name, email, password_hash, household_id, email_verified_at, sso_only, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
	).run(
		userId,
		input.name,
		input.email,
		input.passwordHash,
		householdId,
		input.emailVerifiedAt,
		input.ssoOnly,
		input.now
	);
	if (!input.targetHousehold) {
		db.prepare(
			'INSERT INTO household_state(household_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)'
		).run(householdId, JSON.stringify(initialSharedState), input.now);
	}
	db.prepare(
		'INSERT INTO user_preferences(user_id, preferences_json, version, updated_at) VALUES (?, ?, 1, ?)'
	).run(userId, JSON.stringify(preferences), input.now);
	return toUser({
		id: userId,
		name: input.name,
		email: input.email,
		household_id: householdId,
		household_name: householdName,
		email_verified_at: input.emailVerifiedAt
	});
}

type DbLocalUserRow = DbUserRow & { password_hash: string; sso_only: number };
type DbExternalIdentityRow = DbUserRow & { external_email: string };

function assertPasswordLength(
	password: string,
	message = 'Password must be at least 10 characters long'
): void {
	if (password.length < 10 || password.length > 128) {
		throw new ApiError(400, message);
	}
}

function requireLocalUser(userId: string, ssoForbiddenMessage: string): DbLocalUserRow {
	const row = db
		.prepare(
			`SELECT users.id, users.name, users.email, users.household_id,
			        households.name AS household_name, users.email_verified_at,
			        users.password_hash, users.sso_only
			 FROM users
			 LEFT JOIN households ON households.id = users.household_id
			 WHERE users.id = ?`
		)
		.get(userId) as DbLocalUserRow | undefined;
	if (!row) throw new ApiError(401, 'Authentication required', 'session_expired');
	if (row.sso_only) {
		throw new ApiError(403, ssoForbiddenMessage);
	}
	return row;
}

async function assertCurrentPassword(
	currentPassword: string | undefined,
	passwordHash: string
): Promise<void> {
	if (
		!currentPassword ||
		currentPassword.length > 128 ||
		!(await verifyPassword(currentPassword, passwordHash))
	) {
		throw new ApiError(401, 'Current password is incorrect');
	}
}

function assertPasswordUnchanged(currentHash: string, expectedHash: string): void {
	if (currentHash !== expectedHash) {
		throw new ApiError(409, 'Your password changed. Try again.');
	}
}

function revokeUserSessionsAndPasswordResets(userId: string): void {
	db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(userId);
	db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function getExternalIdentityUser(
	issuer: string,
	subject: string
): DbExternalIdentityRow | undefined {
	return db
		.prepare(
			`SELECT users.id, users.name, users.email, users.household_id,
			        households.name AS household_name, users.email_verified_at,
			        external_identities.email AS external_email
			 FROM external_identities
			 JOIN users ON users.id = external_identities.user_id
			 LEFT JOIN households ON households.id = users.household_id
			 WHERE external_identities.issuer = ? AND external_identities.subject = ?`
		)
		.get(issuer, subject) as DbExternalIdentityRow | undefined;
}

function resolveExternalEmailVerifiedAt(
	existing: Pick<DbUserRow, 'email' | 'email_verified_at'>,
	nextEmail: string,
	emailVerified: boolean,
	now: number
): number | null {
	if (existing.email.toLowerCase() !== nextEmail) {
		return emailVerified ? now : null;
	}
	return emailVerified ? (existing.email_verified_at ?? now) : (existing.email_verified_at ?? null);
}

export async function registerUser(
	name: string,
	rawEmail: string,
	password: string,
	rawInviteCode?: string
): Promise<{ user: User; token: string; expiresAt: number }> {
	assertPasswordLength(password);
	const email = rawEmail.trim().toLowerCase();
	if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email))
		throw new ApiError(409, 'An account with that email already exists');
	const passwordHash = await passwordDigest(password);
	const now = Date.now();
	const inviteCode = rawInviteCode?.trim() ?? '';
	db.exec('BEGIN IMMEDIATE');
	try {
		let targetHousehold: { id: string; name: string } | undefined;
		if (inviteCode) {
			if (inviteCode.length < 8 || inviteCode.length > 100) {
				throw new ApiError(400, 'Invalid or expired invite code');
			}
			const codeHash = hashToken(inviteCode);
			const invite = db
				.prepare(
					`SELECT household_invites.household_id, household_invites.expires_at,
					        household_invites.uses_remaining, households.name AS household_name
					 FROM household_invites
					 JOIN households ON households.id = household_invites.household_id
					 WHERE household_invites.code_hash = ?`
				)
				.get(codeHash) as
				| {
						household_id: string;
						expires_at: number;
						uses_remaining: number;
						household_name: string;
				  }
				| undefined;
			if (!invite || invite.expires_at <= now || invite.uses_remaining <= 0) {
				throw new ApiError(400, 'Invalid or expired invite code');
			}
			const consumed = db
				.prepare(
					'UPDATE household_invites SET uses_remaining = 0 WHERE code_hash = ? AND expires_at > ? AND uses_remaining > 0'
				)
				.run(codeHash, now);
			if (Number(consumed.changes) === 0) {
				throw new ApiError(400, 'Invalid or expired invite code');
			}
			targetHousehold = { id: invite.household_id, name: invite.household_name };
		}
		const user = provisionUserAccount({
			name: name.trim(),
			email,
			passwordHash,
			emailVerifiedAt: null,
			ssoOnly: 0,
			now,
			targetHousehold
		});
		const session = createSession(user);
		db.exec('COMMIT');
		return { user, ...session };
	} catch (error) {
		db.exec('ROLLBACK');
		if (String(error).includes('UNIQUE constraint failed: users.email'))
			throw new ApiError(409, 'An account with that email already exists');
		throw error;
	}
}

export function resolveExternalIdentity(input: {
	issuer: string;
	subject: string;
	email: string;
	name?: string | null;
	emailVerified: boolean;
}): User {
	const issuer = input.issuer.trim();
	// Provider subjects are opaque identifiers: normalization could merge two accounts.
	const subject = input.subject;
	const email = input.email.trim().toLowerCase();
	const name = (input.name?.trim() || email).slice(0, 80);
	if (!issuer || issuer.length > 2_000 || !subject || subject.length > 500) {
		throw new ApiError(401, 'The identity provider returned an invalid identity');
	}
	if (email.length > 254 || !z.email().safeParse(email).success) {
		throw new ApiError(401, 'The identity provider did not provide a valid email address');
	}
	const now = Date.now();
	const existingIdentity = getExternalIdentityUser(issuer, subject);
	if (existingIdentity) {
		const emailVerifiedAt = resolveExternalEmailVerifiedAt(
			existingIdentity,
			email,
			input.emailVerified,
			now
		);
		if (
			existingIdentity.name === name &&
			existingIdentity.email === email &&
			existingIdentity.external_email === email &&
			(existingIdentity.email_verified_at ?? null) === emailVerifiedAt
		) {
			return toUser(existingIdentity);
		}
	}

	db.exec('BEGIN IMMEDIATE');
	try {
		const identity = getExternalIdentityUser(issuer, subject);
		if (identity) {
			const collision = db
				.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id <> ?')
				.get(email, identity.id) as { id: string } | undefined;
			if (collision) throw new ApiError(409, 'This identity cannot be linked to the account');
			const emailVerifiedAt = resolveExternalEmailVerifiedAt(
				identity,
				email,
				input.emailVerified,
				now
			);
			db.prepare('UPDATE users SET name = ?, email = ?, email_verified_at = ? WHERE id = ?').run(
				name,
				email,
				emailVerifiedAt,
				identity.id
			);
			db.prepare(
				'UPDATE external_identities SET email = ?, updated_at = ? WHERE issuer = ? AND subject = ?'
			).run(email, now, issuer, subject);
			const updated = getCurrentUser(identity.id);
			if (!updated) throw new ApiError(401, 'Authentication required', 'session_expired');
			db.exec('COMMIT');
			return toUser(updated);
		}

		// Email is only a profile attribute. It never authorizes linking an external
		// identity to a pre-existing local account.
		if (db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE').get(email)) {
			throw new ApiError(409, 'This identity cannot be linked to the account');
		}
		const user = provisionUserAccount({
			name,
			email,
			passwordHash: '',
			emailVerifiedAt: input.emailVerified ? now : null,
			ssoOnly: 1,
			now
		});
		db.prepare(
			'INSERT INTO external_identities(issuer, subject, user_id, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
		).run(issuer, subject, user.id, email, now, now);
		db.exec('COMMIT');
		return user;
	} catch (error) {
		db.exec('ROLLBACK');
		if (String(error).includes('UNIQUE constraint failed: users.email')) {
			throw new ApiError(409, 'This identity cannot be linked to the account');
		}
		if (
			String(error).includes(
				'UNIQUE constraint failed: external_identities.issuer, external_identities.subject'
			)
		) {
			// A concurrent request may have created the same identity between lookup and insert.
			const existing = getExternalIdentityUser(issuer, subject);
			if (existing) return toUser(existing);
		}
		throw error;
	}
}

export async function loginUser(
	rawEmail: string,
	password: string
): Promise<{ user: User; token: string; expiresAt: number }> {
	const email = rawEmail.trim().toLowerCase();
	const row = db
		.prepare(
			`SELECT users.id, users.name, users.email, users.household_id,
			        households.name AS household_name, users.email_verified_at,
			        users.password_hash, users.sso_only
			 FROM users
			 LEFT JOIN households ON households.id = users.household_id
			 WHERE users.email = ?`
		)
		.get(email) as DbLocalUserRow | undefined;
	// Use a fixed dummy digest for unknown accounts to reduce account-enumeration timing differences.
	const valid = await verifyPassword(
		password,
		row && !row.sso_only
			? row.password_hash
			: 'scrypt$16384$8$1$MDEyMzQ1Njc4OWFiY2RlZg$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
	);
	if (!row || row.sso_only || !valid) throw new ApiError(401, 'Invalid email or password');
	const user = toUser(row);
	const session = createSession(user);
	return { user, ...session };
}

export async function deleteUserAccount(userId: string, password: string): Promise<void> {
	const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as
		{ password_hash: string } | undefined;
	if (!row || !(await verifyPassword(password, row.password_hash))) {
		throw new ApiError(401, 'Current password is incorrect');
	}

	db.exec('BEGIN IMMEDIATE');
	try {
		const current = db.prepare('SELECT household_id FROM users WHERE id = ?').get(userId) as
			{ household_id: string } | undefined;
		if (!current) throw new ApiError(401, 'Current password is incorrect');
		db.prepare('DELETE FROM users WHERE id = ?').run(userId);
		removeUserFromOldHousehold({ id: userId }, current.household_id);
		db.exec('COMMIT');
		evictChatGPTModelCatalog(userId);
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export async function issuePasswordReset(
	emailInput: string
): Promise<{ email: string; token: string } | null> {
	const email = emailInput.trim().toLowerCase();
	const candidate = db
		.prepare('SELECT id, email, sso_only FROM users WHERE email = ?')
		.get(email) as { id: string; email: string; sso_only: number } | undefined;
	if (!candidate || candidate.sso_only) {
		return null;
	}
	const token = randomBytes(32).toString('base64url');
	const tokenHash = hashResetToken(token);
	const now = Date.now();
	db.exec('BEGIN IMMEDIATE');
	try {
		db.prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ?').run(now);
		const user = db.prepare('SELECT id, email, sso_only FROM users WHERE email = ?').get(email) as
			{ id: string; email: string; sso_only: number } | undefined;
		if (!user || user.sso_only) {
			db.exec('COMMIT');
			return null;
		}
		db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(user.id);
		db.prepare(
			'INSERT INTO password_reset_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
		).run(tokenHash, user.id, now + PASSWORD_RESET_TTL_MS, now);
		db.exec('COMMIT');
		return { email: user.email, token };
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export async function resetUserPassword(token: string, password: string): Promise<void> {
	const invalidResetMessage = 'Reset link is invalid or expired. Request a new one.';
	if (token.length < 20 || token.length > 200) {
		throw new ApiError(400, invalidResetMessage);
	}
	assertPasswordLength(password, invalidResetMessage);
	let matchedHash = hashResetToken(token);
	const now = Date.now();
	const lookupResetRow = db.prepare(
		`SELECT password_reset_tokens.user_id, users.sso_only
		 FROM password_reset_tokens JOIN users ON users.id = password_reset_tokens.user_id
		 WHERE password_reset_tokens.token_hash = ? AND password_reset_tokens.expires_at > ?`
	);
	let existing = lookupResetRow.get(matchedHash, now) as
		{ user_id: string; sso_only: number } | undefined;
	if (!existing) {
		const hasUnexpiredLegacyRow = db
			.prepare(
				`SELECT 1 FROM password_reset_tokens
				 WHERE expires_at > ? AND token_hash NOT LIKE 'v2:%'
				 LIMIT 1`
			)
			.get(now);
		if (hasUnexpiredLegacyRow) {
			matchedHash = await deriveLegacyResetTokenHash(token);
			existing = lookupResetRow.get(matchedHash, Date.now()) as
				{ user_id: string; sso_only: number } | undefined;
		}
	}
	if (!existing || existing.sso_only) throw new ApiError(400, invalidResetMessage);
	const passwordHash = await passwordDigest(password);

	db.exec('BEGIN IMMEDIATE');
	try {
		const current = lookupResetRow.get(matchedHash, Date.now()) as
			{ user_id: string; sso_only: number } | undefined;
		if (!current || current.user_id !== existing.user_id || current.sso_only) {
			throw new ApiError(400, invalidResetMessage);
		}
		db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
			passwordHash,
			current.user_id
		);
		revokeUserSessionsAndPasswordResets(current.user_id);
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export async function rotateUserCredentials(
	userId: string,
	currentPassword: string,
	newPassword: string
): Promise<{ user: User; token: string; expiresAt: number }> {
	assertPasswordLength(newPassword);
	const ssoForbiddenMessage = 'Local password authentication is disabled for this account.';
	const row = requireLocalUser(userId, ssoForbiddenMessage);
	await assertCurrentPassword(currentPassword, row.password_hash);
	const passwordHash = await passwordDigest(newPassword);

	db.exec('BEGIN IMMEDIATE');
	try {
		const current = requireLocalUser(userId, ssoForbiddenMessage);
		assertPasswordUnchanged(current.password_hash, row.password_hash);
		db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
		revokeUserSessionsAndPasswordResets(userId);
		const user = toUser(current);
		const session = createSession(user);
		db.exec('COMMIT');
		return { user, ...session };
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export async function updateAccountProfile(
	userId: string,
	input: { name?: string; email?: string; currentPassword?: string }
): Promise<{ user: User; token?: string; expiresAt?: number }> {
	if (input.name === undefined && input.email === undefined) {
		throw new ApiError(400, 'Provide a display name or email address to update');
	}
	const ssoForbiddenMessage = 'Local account profile controls are disabled for this account.';
	const row = requireLocalUser(userId, ssoForbiddenMessage);

	const nextName = input.name !== undefined ? input.name.trim() : row.name;
	if (nextName.length < 2 || nextName.length > 80) {
		throw new ApiError(400, 'Display name must be between 2 and 80 characters');
	}
	const nextEmail =
		input.email !== undefined ? input.email.trim().toLowerCase() : row.email.toLowerCase();
	if (nextEmail.length > 254 || !z.email().safeParse(nextEmail).success) {
		throw new ApiError(400, 'Please provide a valid email address');
	}
	const emailChanged = nextEmail !== row.email.toLowerCase();
	if (emailChanged) {
		await assertCurrentPassword(input.currentPassword, row.password_hash);
	}

	db.exec('BEGIN IMMEDIATE');
	try {
		const current = requireLocalUser(userId, ssoForbiddenMessage);
		if (emailChanged) {
			assertPasswordUnchanged(current.password_hash, row.password_hash);
		}
		if (current.email.toLowerCase() !== row.email.toLowerCase()) {
			throw new ApiError(409, 'Your account changed. Reload Settings and try again.');
		}
		if (emailChanged) {
			const collision = db
				.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id <> ?')
				.get(nextEmail, userId) as { id: string } | undefined;
			if (collision) {
				throw new ApiError(409, 'An account with that email already exists');
			}
			db.prepare('UPDATE users SET name = ?, email = ?, email_verified_at = NULL WHERE id = ?').run(
				nextName,
				nextEmail,
				userId
			);
			db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(userId);
			revokeUserSessionsAndPasswordResets(userId);
			const updated = getCurrentUser(userId);
			if (!updated) throw new ApiError(401, 'Authentication required', 'session_expired');
			const user = toUser(updated);
			const session = createSession(user);
			db.exec('COMMIT');
			return { user, ...session };
		}
		db.prepare('UPDATE users SET name = ? WHERE id = ?').run(nextName, userId);
		const updated = getCurrentUser(userId);
		if (!updated) throw new ApiError(401, 'Authentication required', 'session_expired');
		db.exec('COMMIT');
		return { user: toUser(updated) };
	} catch (error) {
		db.exec('ROLLBACK');
		if (String(error).includes('UNIQUE constraint failed: users.email')) {
			throw new ApiError(409, 'An account with that email already exists');
		}
		throw error;
	}
}

export async function resetLocalUserPassword(
	emailInput: string,
	password: string
): Promise<{ email: string }> {
	assertPasswordLength(password, 'Password must be between 10 and 128 characters long');
	const email = emailInput.trim().toLowerCase();
	if (!email || email.length > 254 || !z.email().safeParse(email).success) {
		throw new ApiError(400, 'Please provide a valid email address');
	}
	const existing = db
		.prepare('SELECT id, email, sso_only FROM users WHERE email = ? COLLATE NOCASE')
		.get(email) as { id: string; email: string; sso_only: number } | undefined;
	if (!existing) throw new ApiError(404, `No account found for ${email}`);
	if (existing.sso_only) {
		throw new ApiError(403, 'Local password reset is unavailable for organization accounts.');
	}
	const passwordHash = await passwordDigest(password);

	db.exec('BEGIN IMMEDIATE');
	try {
		const current = db
			.prepare('SELECT id, email, sso_only FROM users WHERE id = ?')
			.get(existing.id) as { id: string; email: string; sso_only: number } | undefined;
		if (!current) throw new ApiError(404, `No account found for ${email}`);
		if (current.sso_only) {
			throw new ApiError(403, 'Local password reset is unavailable for organization accounts.');
		}
		db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, current.id);
		revokeUserSessionsAndPasswordResets(current.id);
		db.exec('COMMIT');
		return { email: current.email };
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

async function sendResendEmail(
	email: string,
	subject: string,
	text: string,
	html: string,
	apiKey: string,
	from: string,
	fetcher: typeof fetch
): Promise<boolean> {
	try {
		const response = await fetcher(RESEND_ENDPOINT, {
			method: 'POST',
			redirect: 'error',
			headers: {
				Authorization: `Bearer ${apiKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				from,
				to: [email],
				subject,
				text,
				html
			}),
			signal: AbortSignal.timeout(10_000)
		});
		return response.ok;
	} catch {
		return false;
	}
}

export function sendPasswordResetEmail(
	email: string,
	resetUrl: string,
	apiKey: string,
	from: string,
	fetcher: typeof fetch = fetch
): Promise<boolean> {
	return sendResendEmail(
		email,
		'Reset your Flavorithm password',
		`Use this link to reset your password. It expires in one hour.\n\n${resetUrl}\n\nIf you did not request this, you can ignore this message.`,
		`<p>Use this link to reset your Flavorithm password. It expires in one hour.</p><p><a href="${escapeHtml(resetUrl)}">Reset password</a></p><p>If you did not request this, you can ignore this message.</p>`,
		apiKey,
		from,
		fetcher
	);
}

export function issueEmailVerification(userId: string): { email: string; token: string } | null {
	const token = randomBytes(32).toString('base64url');
	const now = Date.now();
	db.exec('BEGIN IMMEDIATE');
	try {
		db.prepare('DELETE FROM email_verification_tokens WHERE expires_at <= ?').run(now);
		const user = db
			.prepare('SELECT email, email_verified_at FROM users WHERE id = ?')
			.get(userId) as { email: string; email_verified_at: number | null } | undefined;
		if (!user) throw new ApiError(401, 'Authentication required', 'session_expired');
		if (user.email_verified_at != null) {
			db.exec('COMMIT');
			return null;
		}
		db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(userId);
		db.prepare(
			'INSERT INTO email_verification_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
		).run(hashToken(token), userId, now + EMAIL_VERIFICATION_TTL_MS, now);
		db.exec('COMMIT');
		return { email: user.email, token };
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function verifyEmailToken(token: string): User {
	if (token.length < 20 || token.length > 200)
		throw new ApiError(400, 'Verification link is invalid or expired. Request a new one.');
	const tokenHash = hashToken(token);
	const now = Date.now();
	db.exec('BEGIN IMMEDIATE');
	try {
		db.prepare('DELETE FROM email_verification_tokens WHERE expires_at <= ?').run(now);
		const row = db
			.prepare(
				`SELECT users.id, users.name, users.email, users.household_id,
				        households.name AS household_name, users.email_verified_at
				 FROM email_verification_tokens
				 JOIN users ON users.id = email_verification_tokens.user_id
				 LEFT JOIN households ON households.id = users.household_id
				 WHERE email_verification_tokens.token_hash = ?
				   AND email_verification_tokens.expires_at > ?`
			)
			.get(tokenHash, now) as DbUserRow | undefined;
		if (!row)
			throw new ApiError(400, 'Verification link is invalid or expired. Request a new one.');
		db.prepare(
			'UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?'
		).run(now, row.id);
		db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(row.id);
		db.exec('COMMIT');
		return toUser({ ...row, email_verified_at: row.email_verified_at ?? now });
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function sendEmailVerificationEmail(
	email: string,
	verificationUrl: string,
	apiKey: string,
	from: string,
	fetcher: typeof fetch = fetch
): Promise<boolean> {
	return sendResendEmail(
		email,
		'Verify your Flavorithm email',
		`Use this link to verify your email address. It expires in 24 hours.\n\n${verificationUrl}\n\nIf you did not request this, you can ignore this message.`,
		`<p>Use this link to verify your Flavorithm email address. It expires in 24 hours.</p><p><a href="${escapeHtml(verificationUrl)}">Verify email</a></p><p>If you did not request this, you can ignore this message.</p>`,
		apiKey,
		from,
		fetcher
	);
}

const RATE_LIMIT_SWEEP_THRESHOLD = 2_000;
const RATE_LIMIT_CLEANUP_INTERVAL_MS = 60_000;
const RATE_LIMIT_MAX_BUCKETS = 10_000;
type RateBucket = { count: number; resetAt: number };
const rateBuckets = new Map<string, RateBucket>();
let lastRateLimitCleanupAt: number | null = null;

export function consumeRateLimit(key: string, limit: number, windowMs: number): void {
	const now = Date.now();
	if (lastRateLimitCleanupAt !== null && now < lastRateLimitCleanupAt) {
		lastRateLimitCleanupAt = null;
	}
	if (
		rateBuckets.size > RATE_LIMIT_SWEEP_THRESHOLD &&
		(lastRateLimitCleanupAt === null ||
			now - lastRateLimitCleanupAt >= RATE_LIMIT_CLEANUP_INTERVAL_MS)
	) {
		for (const [bucketKey, bucket] of rateBuckets) {
			if (bucket.resetAt <= now) rateBuckets.delete(bucketKey);
		}
		lastRateLimitCleanupAt = now;
	}
	const current = rateBuckets.get(key);
	if (!current || current.resetAt <= now) {
		if (!current && rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
			const retryAfter = Math.max(
				1,
				Math.ceil((RATE_LIMIT_CLEANUP_INTERVAL_MS - (now - (lastRateLimitCleanupAt ?? now))) / 1000)
			);
			throw new ApiError(
				429,
				`Too many attempts. Try again in ${formatRetryWait(retryAfter)}.`,
				retryAfter
			);
		}
		rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
		return;
	}
	if (current.count >= limit) {
		const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
		const wait = formatRetryWait(retryAfter);
		const message = key.startsWith('ai-user:')
			? `Hourly AI limit reached (${limit} requests per hour). Try again in ${wait}.`
			: `Too many attempts. Try again in ${wait}.`;
		throw new ApiError(429, message, retryAfter);
	}
	current.count += 1;
}

function sanitizePersonalPreferences(preferences: Preferences): Preferences {
	const parsed = preferencesSchema.safeParse(preferences);
	if (parsed.success) {
		if (parsed.data.pinnedTags !== undefined && parsed.data.pinnedTags.length === 0) {
			const { pinnedTags: _emptyPinned, ...withoutEmptyPinned } = parsed.data;
			return withoutEmptyPinned;
		}
		return parsed.data;
	}
	const rawPinnedTags = Array.isArray(preferences.pinnedTags)
		? preferences.pinnedTags
				.filter((tag): tag is string => typeof tag === 'string')
				.map((tag) => tag.trim().replace(/\s+/g, ' '))
				.filter((tag) => tag.length >= 1 && tag.length <= 60)
				.slice(0, 24)
		: undefined;
	const { chatgptAccountId: _hostAccountId, pinnedTags: _rawPinnedTags, ...baseRest } = preferences;
	const rest: Preferences =
		rawPinnedTags && rawPinnedTags.length > 0
			? { ...baseRest, pinnedTags: rawPinnedTags }
			: baseRest;
	const trimmedAccountId =
		typeof preferences.chatgptAccountId === 'string' && preferences.chatgptAccountId.trim()
			? preferences.chatgptAccountId.trim().slice(0, 100)
			: undefined;
	if (trimmedAccountId && trimmedAccountId !== HOST_CONNECTION_ID) {
		return { ...rest, chatgptAccountId: trimmedAccountId };
	}
	return trimmedAccountId === HOST_CONNECTION_ID && rest.provider === 'chatgpt'
		? { ...rest, model: '' }
		: rest;
}

export function getState(user: User): AppState | null {
	assertCurrentHousehold(user);
	const row = db
		.prepare('SELECT state_json FROM household_state WHERE household_id = ?')
		.get(user.householdId) as { state_json: string } | undefined;
	if (!row) return null;
	try {
		const shared = JSON.parse(row.state_json) as Omit<AppState, 'preferences'>;
		const preferenceRow = db
			.prepare('SELECT preferences_json FROM user_preferences WHERE user_id = ?')
			.get(user.id) as { preferences_json: string } | undefined;
		const preferences = sanitizePersonalPreferences(
			preferenceRow
				? (JSON.parse(preferenceRow.preferences_json) as Preferences)
				: DEFAULT_PREFERENCES
		);
		const rawRatings =
			preferences.ratings && typeof preferences.ratings === 'object' ? preferences.ratings : {};
		const recipes = shared.recipes.map((recipe) => {
			const { rating: _householdRating, ...householdRecipe } = recipe;
			const rawScore = typeof recipe.id === 'string' ? rawRatings[recipe.id] : undefined;
			const personalRating =
				typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : undefined;
			return personalRating === undefined
				? householdRecipe
				: { ...householdRecipe, rating: personalRating };
		});
		const parsed = appStateSchema.safeParse({ ...shared, recipes, preferences });
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

type StateVersionRow = {
	household_id: string;
	household_version: number | null;
	preferences_version: number | null;
};

function formatStateEtag(
	householdId: string,
	userId: string,
	householdVersion: number,
	preferencesVersion: number
): string {
	return `"${hashToken(`${householdId}:${userId}:${householdVersion}:${preferencesVersion}`)}"`;
}

function readStateVersions(user: User): StateVersionRow {
	const row = db
		.prepare(
			`SELECT users.household_id,
			        household_state.version AS household_version,
			        user_preferences.version AS preferences_version
			 FROM users
			 LEFT JOIN household_state ON household_state.household_id = users.household_id
			 LEFT JOIN user_preferences ON user_preferences.user_id = users.id
			 WHERE users.id = ?`
		)
		.get(user.id) as StateVersionRow | undefined;
	if (!row) throw new ApiError(401, 'Authentication required', 'session_expired');
	if (row.household_id !== user.householdId)
		throw new ApiError(409, 'Your household changed. Reload the latest kitchen and try again.');
	return row;
}

export function getStateEtag(user: User): string {
	const snapshot = readStateVersions(user);
	return formatStateEtag(
		user.householdId,
		user.id,
		snapshot.household_version ?? 0,
		snapshot.preferences_version ?? 0
	);
}

export function matchesStateEtag(ifMatchHeader: string, currentEtag: string): boolean {
	if (
		currentEtag.length < 2 ||
		currentEtag.startsWith('W/') ||
		!currentEtag.startsWith('"') ||
		!currentEtag.endsWith('"')
	) {
		return false;
	}
	return ifMatchHeader.split(',').some((rawCandidate) => {
		const candidate = rawCandidate.trim();
		if (candidate.startsWith('W/')) return false;
		return candidate === currentEtag;
	});
}

export function saveStateWithEtag(
	user: User,
	value: AppState,
	conditions: { ifMatch: string | null; ifNoneMatch: string | null }
): { state: AppState; etag: string } {
	const wasPrevalidated = prevalidatedStates.delete(value);
	const validated = wasPrevalidated ? value : validateKitchenState(value);
	const canonical = validated ?? value;
	const preferencesValidated = validated !== null;
	const now = Date.now();
	db.exec('BEGIN IMMEDIATE');
	try {
		const snapshot = readStateVersions(user);
		if (snapshot.household_version !== null) {
			if (conditions.ifNoneMatch?.trim() === '*') {
				throw new ApiError(
					412,
					'This kitchen has already been initialized. Reload its latest state and try again.'
				);
			}
			const ifMatch = conditions.ifMatch?.trim() || '';
			if (!ifMatch) throw new ApiError(428, 'If-Match is required to update this kitchen.');
			const currentEtag = formatStateEtag(
				user.householdId,
				user.id,
				snapshot.household_version,
				snapshot.preferences_version ?? 0
			);
			if (!matchesStateEtag(ifMatch, currentEtag)) {
				throw new ApiError(
					412,
					'This kitchen changed in another session. Reload its latest state and try again.'
				);
			}
		} else {
			if (conditions.ifMatch?.trim())
				throw new ApiError(
					412,
					'This kitchen no longer has the state you loaded. Reload before saving.'
				);
			if (conditions.ifNoneMatch?.trim() !== '*')
				throw new ApiError(428, 'If-None-Match: * is required to initialize this kitchen.');
		}
		const { preferences, ...stateWithoutPreferences } = canonical;
		const rawRatings: Array<[string, number]> = [];
		const sharedRecipes = stateWithoutPreferences.recipes.map((recipe) => {
			const { rating, ...sharedRecipe } = recipe;
			if (rating !== undefined) rawRatings.push([recipe.id, rating]);
			return sharedRecipe;
		});
		const hasDismissedShopping =
			canonical.dismissedShopping !== undefined &&
			Object.keys(canonical.dismissedShopping).length > 0;
		const hasMenus = canonical.menus !== undefined && canonical.menus.length > 0;
		rawRatings.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		const ratings: Record<string, number> = Object.fromEntries(rawRatings);
		const shared = {
			pantry: stateWithoutPreferences.pantry,
			recipes: sharedRecipes,
			meals: stateWithoutPreferences.meals,
			shopping: stateWithoutPreferences.shopping,
			...(hasDismissedShopping ? { dismissedShopping: canonical.dismissedShopping } : {}),
			...(hasMenus ? { menus: canonical.menus } : {})
		};
		const sanitizedPreferences = preferencesValidated
			? preferences
			: sanitizePersonalPreferences(preferences);
		const {
			ratings: existingRatings,
			pinnedTags: existingPinnedTags,
			...preferencesWithoutRatings
		} = sanitizedPreferences;
		const preferencesWithPinned: Preferences =
			existingPinnedTags && existingPinnedTags.length > 0
				? { ...preferencesWithoutRatings, pinnedTags: existingPinnedTags }
				: preferencesWithoutRatings;
		const personalPreferences: Preferences =
			rawRatings.length > 0 || existingRatings !== undefined
				? { ...preferencesWithPinned, ratings }
				: preferencesWithPinned;
		const sharedJson = JSON.stringify(shared);
		const personalPreferencesJson = JSON.stringify(personalPreferences);
		const householdResult = db
			.prepare(
				`INSERT INTO household_state(household_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)
				 ON CONFLICT(household_id) DO UPDATE SET
				   state_json = excluded.state_json,
				   version = household_state.version + 1,
				   updated_at = excluded.updated_at
				 WHERE household_state.state_json <> excluded.state_json`
			)
			.run(user.householdId, sharedJson, now);
		const preferencesResult = db
			.prepare(
				`INSERT INTO user_preferences(user_id, preferences_json, version, updated_at) VALUES (?, ?, 1, ?)
				 ON CONFLICT(user_id) DO UPDATE SET
				   preferences_json = excluded.preferences_json,
				   version = user_preferences.version + 1,
				   updated_at = excluded.updated_at
				 WHERE user_preferences.preferences_json <> excluded.preferences_json`
			)
			.run(user.id, personalPreferencesJson, now);
		const nextHouseholdVersion =
			snapshot.household_version === null
				? 1
				: snapshot.household_version + (Number(householdResult.changes) > 0 ? 1 : 0);
		const nextPreferencesVersion =
			snapshot.preferences_version === null
				? 1
				: snapshot.preferences_version + (Number(preferencesResult.changes) > 0 ? 1 : 0);
		db.exec('COMMIT');
		const savedCanonical =
			!hasMenus && canonical.menus !== undefined
				? (({ menus: _emptyMenus, ...rest }) => rest)(canonical)
				: canonical;
		return {
			state: { ...savedCanonical, preferences: personalPreferences },
			etag: formatStateEtag(user.householdId, user.id, nextHouseholdVersion, nextPreferencesVersion)
		};
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function saveState(
	user: User,
	value: AppState,
	conditions: { ifMatch: string | null; ifNoneMatch: string | null }
): AppState {
	return saveStateWithEtag(user, value, conditions).state;
}

export type HouseholdMember = Pick<User, 'id' | 'name' | 'email'> & { role: 'owner' | 'member' };
export function listHouseholdMembers(user: User): HouseholdMember[] {
	return db
		.prepare(
			`SELECT users.id, users.name, users.email,
			  CASE WHEN households.owner_id = users.id THEN 'owner' ELSE 'member' END AS role
			 FROM users JOIN households ON households.id = users.household_id
			 WHERE users.household_id = ? ORDER BY users.created_at, users.id`
		)
		.all(user.householdId) as HouseholdMember[];
}

export type HouseholdInvite = { inviteId: string; expiresAt: number };
export function listHouseholdInvites(user: User): HouseholdInvite[] {
	const now = Date.now();
	db.prepare('DELETE FROM household_invites WHERE expires_at <= ? OR uses_remaining <= 0').run(now);
	return db
		.prepare(
			`SELECT invite_id AS inviteId, expires_at AS expiresAt
			 FROM household_invites
			 WHERE household_id = ? AND expires_at > ? AND uses_remaining > 0
			 ORDER BY expires_at`
		)
		.all(user.householdId, now) as HouseholdInvite[];
}

function assertHouseholdOwner(user: User): void {
	assertCurrentHousehold(user);
	const household = db
		.prepare('SELECT owner_id FROM households WHERE id = ?')
		.get(user.householdId) as { owner_id: string | null } | undefined;
	if (!household || household.owner_id !== user.id)
		throw new ApiError(403, 'Only the household owner can manage members and invitations');
}

export function getHouseholdName(user: User): string {
	const row = db.prepare('SELECT name FROM households WHERE id = ?').get(user.householdId) as
		{ name: string } | undefined;
	return row?.name ?? user.householdName ?? '';
}

export function renameHousehold(user: User, rawName: string): User {
	const trimmed = rawName.trim();
	if (trimmed.length < 2 || trimmed.length > 80 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
		throw new ApiError(400, 'Enter a household name between 2 and 80 characters');
	}
	db.exec('BEGIN IMMEDIATE');
	try {
		assertHouseholdOwner(user);
		db.prepare('UPDATE households SET name = ? WHERE id = ?').run(trimmed, user.householdId);
		db.exec('COMMIT');
		return { ...user, householdName: trimmed };
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function createHouseholdInvite(user: User): {
	inviteCode: string;
	inviteId: string;
	expiresAt: number;
} {
	assertHouseholdOwner(user);
	const inviteCode = randomBytes(12).toString('base64url');
	const inviteId = hashToken(inviteCode);
	const expiresAt = Date.now() + INVITE_TTL_MS;
	db.prepare('DELETE FROM household_invites WHERE expires_at <= ? OR uses_remaining <= 0').run(
		Date.now()
	);
	db.prepare(
		'INSERT INTO household_invites(code_hash, invite_id, household_id, created_by, expires_at, uses_remaining) VALUES (?, ?, ?, ?, ?, ?)'
	).run(hashToken(inviteCode), inviteId, user.householdId, user.id, expiresAt, 1);
	return { inviteCode, inviteId, expiresAt };
}

export function revokeHouseholdInvite(user: User, inviteId: string): void {
	assertHouseholdOwner(user);
	const result = db
		.prepare('DELETE FROM household_invites WHERE invite_id = ? AND household_id = ?')
		.run(inviteId, user.householdId);
	if (Number(result.changes) === 0) throw new ApiError(404, 'Invitation not found');
}

const starterRecipesById = new Map(
	createNewUserState().recipes.map((recipe) => {
		const { rating: _rating, ...rest } = recipe;
		return [recipe.id, rest];
	})
);

function isPopulatedHousehold(householdId: string): boolean {
	const hasCoversTable = Boolean(
		db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recipe_covers'").get()
	);
	if (
		hasCoversTable &&
		db.prepare('SELECT 1 FROM recipe_covers WHERE household_id = ? LIMIT 1').get(householdId)
	) {
		return true;
	}
	const row = db
		.prepare('SELECT state_json FROM household_state WHERE household_id = ?')
		.get(householdId) as { state_json: string } | undefined;
	if (!row) return false;
	try {
		const shared = JSON.parse(row.state_json) as Omit<AppState, 'preferences'>;
		if ((shared.pantry?.length ?? 0) > 0) return true;
		if ((shared.meals?.length ?? 0) > 0) return true;
		if ((shared.shopping?.length ?? 0) > 0) return true;
		if (shared.dismissedShopping && Object.keys(shared.dismissedShopping).length > 0) return true;
		if ((shared.menus?.length ?? 0) > 0) return true;
		for (const recipe of shared.recipes ?? []) {
			if (recipe.saved) return true;
			const starter = starterRecipesById.get(recipe.id);
			if (!starter) return true;
			const { rating: _rating, ...comparable } = recipe;
			if (!isDeepStrictEqual({ ...comparable, saved: false }, starter)) return true;
		}
		return false;
	} catch {
		return true;
	}
}

function makePersonalHousehold(user: Pick<User, 'id' | 'name'>): string {
	const householdId = id();
	const now = Date.now();
	const { preferences: _preferences, ...initialSharedState } = createNewUserState();
	db.prepare('INSERT INTO households(id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').run(
		householdId,
		`${user.name}’s household`,
		user.id,
		now
	);
	db.prepare('UPDATE users SET household_id = ? WHERE id = ?').run(householdId, user.id);
	db.prepare(
		'INSERT INTO household_state(household_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)'
	).run(householdId, JSON.stringify(initialSharedState), now);
	return householdId;
}

function removeUserFromOldHousehold(user: Pick<User, 'id'>, oldHouseholdId: string): void {
	const house = db.prepare('SELECT owner_id FROM households WHERE id = ?').get(oldHouseholdId) as
		{ owner_id: string | null } | undefined;
	if (!house || house.owner_id !== user.id) return;
	const nextOwner = db
		.prepare(
			`SELECT id FROM users WHERE household_id = ? AND id <> ? ORDER BY created_at, id LIMIT 1`
		)
		.get(oldHouseholdId, user.id) as { id: string } | undefined;
	if (nextOwner)
		db.prepare('UPDATE households SET owner_id = ? WHERE id = ?').run(nextOwner.id, oldHouseholdId);
	else db.prepare('DELETE FROM households WHERE id = ?').run(oldHouseholdId);
}

export function joinHousehold(
	user: User,
	rawCode: string,
	options: boolean | { confirmReplace?: boolean } = false
): User {
	const confirmReplace = typeof options === 'boolean' ? options : Boolean(options?.confirmReplace);
	const code = rawCode.trim();
	if (code.length < 8 || code.length > 100)
		throw new ApiError(400, 'Invalid or expired invite code');
	db.exec('BEGIN IMMEDIATE');
	try {
		assertCurrentHousehold(user);
		const now = Date.now();
		const invite = db
			.prepare(
				'SELECT household_id, expires_at, uses_remaining FROM household_invites WHERE code_hash = ?'
			)
			.get(hashToken(code)) as
			{ household_id: string; expires_at: number; uses_remaining: number } | undefined;
		if (!invite || invite.expires_at <= now || invite.uses_remaining <= 0)
			throw new ApiError(400, 'Invalid or expired invite code');
		if (invite.household_id === user.householdId)
			throw new ApiError(409, 'You are already in this household');
		const targetHousehold = db
			.prepare(
				`SELECT households.name AS household_name, users.name AS owner_name
				 FROM households
				 LEFT JOIN users ON users.id = households.owner_id
				 WHERE households.id = ?`
			)
			.get(invite.household_id) as
			{ household_name: string; owner_name: string | null } | undefined;
		if (!targetHousehold) throw new ApiError(400, 'Invalid or expired invite code');
		const oldHouseholdId = user.householdId;
		const memberCount = (
			db
				.prepare('SELECT COUNT(*) AS count FROM users WHERE household_id = ?')
				.get(oldHouseholdId) as { count: number }
		).count;
		if (memberCount <= 1 && !confirmReplace && isPopulatedHousehold(oldHouseholdId)) {
			throw new ApiError(
				409,
				'Joining another household will replace your personal kitchen. Export a backup or confirm to continue.',
				{
					code: 'confirm_replace',
					householdName: targetHousehold.household_name,
					ownerName: targetHousehold.owner_name ?? ''
				}
			);
		}
		db.prepare('UPDATE users SET household_id = ? WHERE id = ?').run(invite.household_id, user.id);
		db.prepare(
			'UPDATE household_invites SET uses_remaining = uses_remaining - 1 WHERE code_hash = ?'
		).run(hashToken(code));
		removeUserFromOldHousehold(user, oldHouseholdId);
		db.exec('COMMIT');
		return {
			...user,
			householdId: invite.household_id,
			householdName: targetHousehold.household_name
		};
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function leaveHousehold(user: User): User {
	const oldHouseholdId = user.householdId;
	db.exec('BEGIN IMMEDIATE');
	try {
		const current = assertCurrentHousehold(user);
		const memberCount = (
			db
				.prepare('SELECT COUNT(*) AS count FROM users WHERE household_id = ?')
				.get(oldHouseholdId) as { count: number }
		).count;
		if (memberCount <= 1) {
			throw new ApiError(400, 'You already have your own personal kitchen');
		}
		makePersonalHousehold({ id: current.id, name: current.name });
		removeUserFromOldHousehold(user, oldHouseholdId);
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
	const row = getCurrentUser(user.id);
	if (!row) throw new ApiError(401, 'Authentication required', 'session_expired');
	return toUser(row);
}

export function removeHouseholdMember(owner: User, memberId: string): User {
	if (memberId === owner.id)
		throw new ApiError(400, 'The household owner cannot remove themselves');
	db.exec('BEGIN IMMEDIATE');
	try {
		assertHouseholdOwner(owner);
		const member = db
			.prepare('SELECT id, name, household_id FROM users WHERE id = ?')
			.get(memberId) as { id: string; name: string; household_id: string } | undefined;
		if (!member) throw new ApiError(404, 'Household member not found');
		if (member.household_id !== owner.householdId)
			throw new ApiError(403, 'That user is not a member of your household');

		makePersonalHousehold(member);
		const currentMember = getCurrentUser(member.id);
		if (!currentMember) throw new ApiError(404, 'Household member not found');
		db.exec('COMMIT');
		return toUser(currentMember);
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

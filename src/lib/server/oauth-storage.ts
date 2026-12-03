import fs from 'node:fs';
import crypto from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { getDatabase } from '#lib/server/db.ts';

export type OAuthMode = 'local' | 'hosted';

export type ChatGPTCredentials = {
	accessToken: string;
	refreshToken: string | null;
	idToken: string;
	codexAccountId?: string;
};

export type ChatGPTAccount = {
	id: string;
	userId: string;
	mode: OAuthMode;
	clientId: string;
	subject: string;
	email: string | null;
	label: string;
	scopes: string[];
	credentialEnvelope: string | null;
	expiresAt: number;
	earliestRefreshAt: number;
	refreshLockToken: string | null;
	refreshLockUntil: number | null;
	createdAt: number;
	updatedAt: number;
};

const db = getDatabase();
db.exec(`
	CREATE TABLE IF NOT EXISTS chatgpt_oauth_accounts (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		mode TEXT NOT NULL CHECK (mode IN ('local', 'hosted')),
		client_id TEXT NOT NULL,
		subject TEXT NOT NULL,
		email TEXT,
		label TEXT NOT NULL,
		scopes_json TEXT NOT NULL,
		credential_envelope TEXT,
		expires_at INTEGER NOT NULL DEFAULT 0,
		earliest_refresh_at INTEGER NOT NULL DEFAULT 0,
		refresh_lock_token TEXT,
		refresh_lock_until INTEGER,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		UNIQUE(user_id, client_id, subject)
	);
	CREATE INDEX IF NOT EXISTS chatgpt_oauth_user_idx ON chatgpt_oauth_accounts(user_id);
	CREATE TABLE IF NOT EXISTS chatgpt_oauth_settings (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		ext_agent_host_id TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS chatgpt_oauth_pending (
		state_hash TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		envelope TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS chatgpt_oauth_pending_user_idx ON chatgpt_oauth_pending(user_id);
	CREATE INDEX IF NOT EXISTS chatgpt_oauth_pending_expiry_idx ON chatgpt_oauth_pending(expires_at);
	CREATE TABLE IF NOT EXISTS chatgpt_oauth_pairings (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		expires_at INTEGER NOT NULL,
		envelope TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS chatgpt_oauth_pairings_user_idx ON chatgpt_oauth_pairings(user_id);
	CREATE INDEX IF NOT EXISTS chatgpt_oauth_pairings_expiry_idx ON chatgpt_oauth_pairings(expires_at);
`);

type AccountRow = {
	id: string;
	user_id: string;
	mode: OAuthMode;
	client_id: string;
	subject: string;
	email: string | null;
	label: string;
	scopes_json: string;
	credential_envelope: string | null;
	expires_at: number;
	earliest_refresh_at: number;
	refresh_lock_token: string | null;
	refresh_lock_until: number | null;
	created_at: number;
	updated_at: number;
};

type CachedLocalKey =
	{ source: 'file'; key: Buffer } | { source: 'env'; envKey: string; key: Buffer };

let memoryLocalKey: Buffer | undefined;
const localKeysByPath = new Map<string, CachedLocalKey>();

/** Clear cached local OAuth encryption keys so same-path tests remain isolated. */
export function resetOAuthKeyCacheForTests(): void {
	memoryLocalKey = undefined;
	localKeysByPath.clear();
}

export function decodeHostedEncryptionKey(): Buffer | null {
	const configured = process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY?.trim();
	if (!configured) return null;
	const key = Buffer.from(configured, 'base64');
	if (key.length !== 32 || key.toString('base64') !== configured) {
		return null;
	}
	return key;
}

function keyFor(mode: OAuthMode): Buffer {
	if (mode === 'hosted') {
		const key = decodeHostedEncryptionKey();
		if (!key) throw new Error('Hosted OAuth encryption is unavailable.');
		return key;
	}

	if (process.env.FLAVORITHM_DB_PATH === ':memory:') {
		memoryLocalKey ??= crypto.randomBytes(32);
		return memoryLocalKey;
	}

	const dbPath =
		process.env.FLAVORITHM_DB_PATH ?? resolve(process.cwd(), 'data', 'flavorithm.sqlite');
	const keyPath = resolve(dirname(dbPath), 'oauth.key');
	const configuredEnv = process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY?.trim() ?? '';
	const cached = localKeysByPath.get(keyPath);
	if (cached) {
		if (cached.source === 'file') return cached.key;
		if (configuredEnv && cached.envKey === configuredEnv) return cached.key;
		localKeysByPath.delete(keyPath);
	}

	if (fs.existsSync(keyPath)) {
		const key = fs.readFileSync(keyPath);
		if (key.length !== 32) throw new Error('Local OAuth encryption is unavailable.');
		fs.chmodSync(keyPath, 0o600);
		localKeysByPath.set(keyPath, { source: 'file', key });
		return key;
	}

	const fallbackKey = decodeHostedEncryptionKey();
	if (fallbackKey) {
		localKeysByPath.set(keyPath, { source: 'env', envKey: configuredEnv, key: fallbackKey });
		return fallbackKey;
	}

	fs.mkdirSync(dirname(keyPath), { recursive: true });
	const freshKey = crypto.randomBytes(32);
	try {
		fs.writeFileSync(keyPath, freshKey, { flag: 'wx', mode: 0o600 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
	}
	const key = fs.readFileSync(keyPath);
	if (key.length !== 32) throw new Error('Local OAuth encryption is unavailable.');
	fs.chmodSync(keyPath, 0o600);
	localKeysByPath.set(keyPath, { source: 'file', key });
	return key;
}

function aad(userId: string, accountId: string, mode: OAuthMode): Buffer {
	return Buffer.from(`flavorithm:chatgpt:${mode}:${userId}:${accountId}`);
}

function pendingAad(userId: string, stateHash: string, mode: OAuthMode): Buffer {
	return Buffer.from(`flavorithm:chatgpt:${mode}-pending:${userId}:${stateHash}`);
}

function encryptEnvelope(mode: OAuthMode, associatedData: Buffer, value: string): string {
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(mode), iv);
	cipher.setAAD(associatedData);
	const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
	return JSON.stringify({
		iv: iv.toString('base64url'),
		tag: cipher.getAuthTag().toString('base64url'),
		data: ciphertext.toString('base64url')
	});
}

export function decipherOAuthEnvelope(
	envelope: { iv: string; tag: string; data: string },
	key: Buffer,
	associatedData: Buffer
): string {
	if (
		typeof envelope.iv !== 'string' ||
		!envelope.iv ||
		typeof envelope.tag !== 'string' ||
		!envelope.tag ||
		typeof envelope.data !== 'string' ||
		!envelope.data
	) {
		throw new Error('OAuth envelope is invalid.');
	}
	const decipher = crypto.createDecipheriv(
		'aes-256-gcm',
		key,
		Buffer.from(envelope.iv, 'base64url')
	);
	decipher.setAAD(associatedData);
	decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
	return Buffer.concat([
		decipher.update(Buffer.from(envelope.data, 'base64url')),
		decipher.final()
	]).toString('utf8');
}

function decryptionKeysFor(mode: OAuthMode): Buffer[] {
	if (mode === 'hosted') {
		const key = decodeHostedEncryptionKey();
		if (!key) throw new Error('Hosted OAuth encryption is unavailable.');
		return [key];
	}

	const keys: Buffer[] = [];
	const fallbackKey = decodeHostedEncryptionKey();
	if (process.env.FLAVORITHM_DB_PATH === ':memory:') {
		if (memoryLocalKey) keys.push(memoryLocalKey);
	} else {
		const dbPath =
			process.env.FLAVORITHM_DB_PATH ?? resolve(process.cwd(), 'data', 'flavorithm.sqlite');
		const keyPath = resolve(dirname(dbPath), 'oauth.key');
		const configuredEnv = process.env.FLAVORITHM_OAUTH_ENCRYPTION_KEY?.trim() ?? '';
		const cached = localKeysByPath.get(keyPath);
		if (cached) {
			if (cached.source === 'file') {
				keys.push(cached.key);
			} else if (configuredEnv && cached.envKey === configuredEnv) {
				keys.push(cached.key);
			} else {
				localKeysByPath.delete(keyPath);
			}
		}
		if (keys.length === 0) {
			if (fs.existsSync(keyPath)) {
				const fileKey = fs.readFileSync(keyPath);
				if (fileKey.length === 32) {
					fs.chmodSync(keyPath, 0o600);
					localKeysByPath.set(keyPath, { source: 'file', key: fileKey });
					keys.push(fileKey);
				}
			} else if (fallbackKey) {
				localKeysByPath.set(keyPath, { source: 'env', envKey: configuredEnv, key: fallbackKey });
				keys.push(fallbackKey);
			}
		}
	}

	if (fallbackKey && !keys.some((existing) => existing.equals(fallbackKey))) {
		keys.push(fallbackKey);
	}

	if (keys.length === 0) throw new Error('Local OAuth encryption is unavailable.');
	return keys;
}

function decryptEnvelope(
	mode: OAuthMode,
	associatedData: Buffer,
	envelope: string,
	unavailableMessage: string
): string {
	const parsed = JSON.parse(envelope) as { iv?: unknown; tag?: unknown; data?: unknown } | null;
	if (
		!parsed ||
		typeof parsed !== 'object' ||
		typeof parsed.iv !== 'string' ||
		!parsed.iv ||
		typeof parsed.tag !== 'string' ||
		!parsed.tag ||
		typeof parsed.data !== 'string' ||
		!parsed.data
	) {
		throw new Error(unavailableMessage);
	}
	const candidate = { iv: parsed.iv, tag: parsed.tag, data: parsed.data };
	let lastError: unknown;
	for (const key of decryptionKeysFor(mode)) {
		try {
			return decipherOAuthEnvelope(candidate, key, associatedData);
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError ?? new Error(unavailableMessage);
}

function encryptHostedPending(
	userId: string,
	stateHash: string,
	value: string,
	mode: OAuthMode = 'hosted'
): string {
	return encryptEnvelope(mode, pendingAad(userId, stateHash, mode), value);
}

function decryptHostedPending(
	userId: string,
	stateHash: string,
	envelope: string,
	mode: OAuthMode = 'hosted'
): string {
	return decryptEnvelope(
		mode,
		pendingAad(userId, stateHash, mode),
		envelope,
		'OAuth transaction is unavailable.'
	);
}

export function storeHostedOAuthTransaction(input: {
	stateHash: string;
	userId: string;
	createdAt: number;
	expiresAt: number;
	payload: string;
}): void {
	if (input.expiresAt <= input.createdAt || input.expiresAt - input.createdAt > 10 * 60 * 1000) {
		throw new Error('OAuth transaction expiration is invalid.');
	}
	db.prepare('DELETE FROM chatgpt_oauth_pending WHERE expires_at <= ?').run(input.createdAt);
	const envelope = encryptHostedPending(input.userId, input.stateHash, input.payload);
	db.prepare(
		'INSERT INTO chatgpt_oauth_pending(state_hash, user_id, created_at, expires_at, envelope) VALUES (?, ?, ?, ?, ?)'
	).run(input.stateHash, input.userId, input.createdAt, input.expiresAt, envelope);
}

export function consumeHostedOAuthTransaction(
	stateHash: string,
	now = Date.now()
): { userId: string; createdAt: number; payload: string } | null {
	const row = db
		.prepare(
			'DELETE FROM chatgpt_oauth_pending WHERE state_hash = ? RETURNING user_id, created_at, expires_at, envelope'
		)
		.get(stateHash) as
		{ user_id: string; created_at: number; expires_at: number; envelope: string } | undefined;
	if (!row || row.expires_at <= now || row.created_at + 10 * 60 * 1000 <= now) return null;
	return {
		userId: row.user_id,
		createdAt: row.created_at,
		payload: decryptHostedPending(row.user_id, stateHash, row.envelope)
	};
}

export function consumeChatGPTPairing(userId: string, id: string): string | null {
	const row = db
		.prepare(
			'DELETE FROM chatgpt_oauth_pairings WHERE id = ? AND user_id = ? RETURNING expires_at, envelope'
		)
		.get(id, userId) as { expires_at: number; envelope: string } | undefined;
	if (!row || row.expires_at <= Date.now()) return null;
	return decryptHostedPending(userId, id, row.envelope, 'local');
}

export function encryptChatGPTCredentials(
	userId: string,
	accountId: string,
	mode: OAuthMode,
	credentials: ChatGPTCredentials
): string {
	return encryptEnvelope(mode, aad(userId, accountId, mode), JSON.stringify(credentials));
}

export function decryptChatGPTCredentials(
	userId: string,
	accountId: string,
	mode: OAuthMode,
	envelope: string
): ChatGPTCredentials {
	const plaintext = decryptEnvelope(
		mode,
		aad(userId, accountId, mode),
		envelope,
		'OAuth credentials are unavailable.'
	);
	const credentials = JSON.parse(plaintext) as Partial<ChatGPTCredentials>;
	if (
		typeof credentials.accessToken !== 'string' ||
		typeof credentials.idToken !== 'string' ||
		!(typeof credentials.refreshToken === 'string' || credentials.refreshToken === null)
	) {
		throw new Error('OAuth credentials are unavailable.');
	}
	return credentials as ChatGPTCredentials;
}

export function canDecryptChatGPTCredentials(
	account: Pick<ChatGPTAccount, 'userId' | 'id' | 'mode' | 'credentialEnvelope'> | null | undefined
): boolean;
export function canDecryptChatGPTCredentials(
	userId: string,
	accountId: string,
	mode: OAuthMode,
	envelope: string | null | undefined
): boolean;
export function canDecryptChatGPTCredentials(
	accountOrUserId:
		| Pick<ChatGPTAccount, 'userId' | 'id' | 'mode' | 'credentialEnvelope'>
		| string
		| null
		| undefined,
	accountId?: string,
	mode?: OAuthMode,
	envelope?: string | null
): boolean {
	if (!accountOrUserId) return false;
	if (typeof accountOrUserId === 'object') {
		if (!accountOrUserId.credentialEnvelope) return false;
		try {
			decryptChatGPTCredentials(
				accountOrUserId.userId,
				accountOrUserId.id,
				accountOrUserId.mode,
				accountOrUserId.credentialEnvelope
			);
			return true;
		} catch {
			return false;
		}
	}
	if (!accountId || !mode || !envelope) return false;
	try {
		decryptChatGPTCredentials(accountOrUserId, accountId, mode, envelope);
		return true;
	} catch {
		return false;
	}
}

function toAccount(row: AccountRow): ChatGPTAccount {
	let scopes: string[] = [];
	try {
		const parsed: unknown = JSON.parse(row.scopes_json);
		if (Array.isArray(parsed))
			scopes = parsed.filter((scope): scope is string => typeof scope === 'string');
	} catch {
		// A malformed grant is treated as having no granted scopes.
	}
	return {
		id: row.id,
		userId: row.user_id,
		mode: row.mode,
		clientId: row.client_id,
		subject: row.subject,
		email: row.email,
		label: row.label,
		scopes,
		credentialEnvelope: row.credential_envelope,
		expiresAt: row.expires_at,
		earliestRefreshAt: row.earliest_refresh_at,
		refreshLockToken: row.refresh_lock_token,
		refreshLockUntil: row.refresh_lock_until,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

const selectColumns = `id, user_id, mode, client_id, subject, email, label, scopes_json,
	credential_envelope, expires_at, earliest_refresh_at, refresh_lock_token,
	refresh_lock_until, created_at, updated_at`;

export function getChatGPTAccount(userId: string, accountId: string): ChatGPTAccount | null {
	const row = db
		.prepare(`SELECT ${selectColumns} FROM chatgpt_oauth_accounts WHERE user_id = ? AND id = ?`)
		.get(userId, accountId) as AccountRow | undefined;
	return row ? toAccount(row) : null;
}

export function listStoredChatGPTAccounts(userId: string): ChatGPTAccount[] {
	return (
		db
			.prepare(
				`SELECT ${selectColumns} FROM chatgpt_oauth_accounts WHERE user_id = ? ORDER BY created_at, id`
			)
			.all(userId) as AccountRow[]
	).map(toAccount);
}

export function saveChatGPTAccount(input: {
	userId: string;
	accountId?: string;
	mode: OAuthMode;
	clientId: string;
	subject: string;
	email: string | null;
	scopes: string[];
	credentials: ChatGPTCredentials;
	expiresAt: number;
	earliestRefreshAt: number;
}): ChatGPTAccount {
	const mappedByClient = db
		.prepare(
			`SELECT ${selectColumns} FROM chatgpt_oauth_accounts WHERE user_id = ? AND client_id = ? AND subject = ?`
		)
		.get(input.userId, input.clientId, input.subject) as AccountRow | undefined;
	if (!input.accountId && input.mode === 'local' && !input.scopes.includes('codex.subscription')) {
		const conflictingRegistration = db
			.prepare(
				'SELECT 1 AS present FROM chatgpt_oauth_accounts WHERE user_id = ? AND client_id = ? AND subject <> ?'
			)
			.get(input.userId, input.clientId, input.subject) as { present: number } | undefined;
		if (conflictingRegistration)
			throw new Error('This ChatGPT registration belongs to a different account.');
	}
	let existing: AccountRow | undefined;
	if (input.accountId) {
		existing = db
			.prepare(`SELECT ${selectColumns} FROM chatgpt_oauth_accounts WHERE user_id = ? AND id = ?`)
			.get(input.userId, input.accountId) as AccountRow | undefined;
		if (!existing || existing.client_id !== input.clientId || existing.subject !== input.subject) {
			throw new Error('The selected ChatGPT account could not be verified.');
		}
	} else if (mappedByClient) {
		if (mappedByClient.subject !== input.subject) {
			throw new Error('This ChatGPT registration belongs to a different account.');
		}
		existing = mappedByClient;
	}

	const now = Date.now();
	const accountId = existing?.id ?? crypto.randomUUID();
	const label = input.email?.trim() || existing?.label || 'ChatGPT account';
	const envelope = encryptChatGPTCredentials(
		input.userId,
		accountId,
		input.mode,
		input.credentials
	);
	const write = db.prepare(`
		INSERT INTO chatgpt_oauth_accounts (
			id, user_id, mode, client_id, subject, email, label, scopes_json,
			credential_envelope, expires_at, earliest_refresh_at,
			created_at, updated_at, refresh_lock_token, refresh_lock_until
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
		ON CONFLICT(user_id, client_id, subject) DO UPDATE SET
			mode = excluded.mode,
			subject = excluded.subject,
			email = excluded.email,
			label = excluded.label,
			scopes_json = excluded.scopes_json,
			credential_envelope = excluded.credential_envelope,
			expires_at = excluded.expires_at,
			earliest_refresh_at = excluded.earliest_refresh_at,
			updated_at = excluded.updated_at,
			refresh_lock_token = NULL,
			refresh_lock_until = NULL
	`);
	write.run(
		accountId,
		input.userId,
		input.mode,
		input.clientId,
		input.subject,
		input.email,
		label,
		JSON.stringify([...new Set(input.scopes)]),
		envelope,
		input.expiresAt,
		input.earliestRefreshAt,
		existing?.created_at ?? now,
		now
	);
	const saved = db
		.prepare(
			`SELECT ${selectColumns} FROM chatgpt_oauth_accounts WHERE user_id = ? AND client_id = ? AND subject = ?`
		)
		.get(input.userId, input.clientId, input.subject) as AccountRow;
	return toAccount(saved);
}

export function persistRefreshedChatGPTCredentials(input: {
	userId: string;
	accountId: string;
	leaseToken: string;
	credentials: ChatGPTCredentials;
	expiresAt: number;
	earliestRefreshAt: number;
	scopes: string[];
}): boolean {
	const account = getChatGPTAccount(input.userId, input.accountId);
	if (!account) return false;
	const envelope = encryptChatGPTCredentials(
		input.userId,
		input.accountId,
		account.mode,
		input.credentials
	);
	const result = db
		.prepare(
			`
			UPDATE chatgpt_oauth_accounts
			SET credential_envelope = ?, expires_at = ?, earliest_refresh_at = ?, scopes_json = ?,
				updated_at = ?, refresh_lock_token = NULL, refresh_lock_until = NULL
			WHERE id = ? AND user_id = ? AND refresh_lock_token = ?
		`
		)
		.run(
			envelope,
			input.expiresAt,
			input.earliestRefreshAt,
			JSON.stringify([...new Set(input.scopes)]),
			Date.now(),
			input.accountId,
			input.userId,
			input.leaseToken
		);
	return Number(result.changes) === 1;
}

export function claimChatGPTRefreshLease(
	userId: string,
	accountId: string,
	leaseToken: string,
	leaseUntil: number,
	now = Date.now()
): boolean {
	const result = db
		.prepare(
			`
			UPDATE chatgpt_oauth_accounts
			SET refresh_lock_token = ?, refresh_lock_until = ?
			WHERE user_id = ? AND id = ?
				AND (refresh_lock_until IS NULL OR refresh_lock_until <= ?)
		`
		)
		.run(leaseToken, leaseUntil, userId, accountId, now);
	return Number(result.changes) === 1;
}

export function releaseChatGPTRefreshLease(
	userId: string,
	accountId: string,
	leaseToken: string
): void {
	db.prepare(
		`
		UPDATE chatgpt_oauth_accounts
		SET refresh_lock_token = NULL, refresh_lock_until = NULL
		WHERE user_id = ? AND id = ? AND refresh_lock_token = ?
	`
	).run(userId, accountId, leaseToken);
}

export function deferChatGPTRefresh(
	userId: string,
	accountId: string,
	leaseToken: string,
	earliestRefreshAt: number
): boolean {
	const result = db
		.prepare(
			`
			UPDATE chatgpt_oauth_accounts
			SET earliest_refresh_at = MAX(earliest_refresh_at, ?),
				refresh_lock_token = NULL, refresh_lock_until = NULL
			WHERE id = ? AND user_id = ? AND refresh_lock_token = ?
		`
		)
		.run(earliestRefreshAt, accountId, userId, leaseToken);
	return Number(result.changes) === 1;
}

export function clearChatGPTCredentials(
	userId: string,
	accountId: string,
	leaseToken?: string
): boolean {
	const result = db
		.prepare(
			`
		UPDATE chatgpt_oauth_accounts
		SET credential_envelope = NULL, expires_at = 0, earliest_refresh_at = 0,
			updated_at = ?, refresh_lock_token = NULL, refresh_lock_until = NULL
		WHERE user_id = ? AND id = ? AND (? IS NULL OR refresh_lock_token = ?)
	`
		)
		.run(Date.now(), userId, accountId, leaseToken ?? null, leaseToken ?? null);
	return Number(result.changes) === 1;
}

export function ensureChatGPTHostId(): string {
	const row = db
		.prepare('SELECT ext_agent_host_id FROM chatgpt_oauth_settings WHERE id = 1')
		.get() as { ext_agent_host_id: string } | undefined;
	if (row) return row.ext_agent_host_id;
	const value = `urn:uuid:${crypto.randomUUID()}`;
	db.prepare(
		'INSERT OR IGNORE INTO chatgpt_oauth_settings(id, ext_agent_host_id) VALUES (1, ?)'
	).run(value);
	const saved = db
		.prepare('SELECT ext_agent_host_id FROM chatgpt_oauth_settings WHERE id = 1')
		.get() as { ext_agent_host_id: string };
	return saved.ext_agent_host_id;
}

export function isSessionBindingActive(userId: string, binding: string): boolean {
	const row = db
		.prepare(
			'SELECT 1 AS active FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?'
		)
		.get(binding, userId, Date.now()) as { active: number } | undefined;
	return !!row;
}

// Pending device grants use the same persistent local key as saved Codex credentials.
db.exec(`CREATE TABLE IF NOT EXISTS codex_device_attempts (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL, next_poll INTEGER NOT NULL, envelope TEXT NOT NULL,
 lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
 exchanging INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS codex_device_attempts_user_idx ON codex_device_attempts(user_id);
CREATE INDEX IF NOT EXISTS codex_device_attempts_expiry_idx ON codex_device_attempts(expires_at);`);
export function storeCodexDeviceAttempt(input: {
	id: string;
	userId: string;
	expiresAt: number;
	nextPoll: number;
	payload: string;
}) {
	const envelope = encryptHostedPending(input.userId, `device:${input.id}`, input.payload, 'local');
	db.exec('BEGIN IMMEDIATE');
	try {
		db.prepare('DELETE FROM codex_device_attempts WHERE user_id = ? OR expires_at <= ?').run(
			input.userId,
			Date.now()
		);
		db.prepare(
			'INSERT INTO codex_device_attempts(id,user_id,expires_at,next_poll,envelope) VALUES(?,?,?,?,?)'
		).run(input.id, input.userId, input.expiresAt, input.nextPoll, envelope);
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}
export function getCodexDeviceAttempt(id: string) {
	const row = db.prepare('SELECT * FROM codex_device_attempts WHERE id = ?').get(id) as
		| {
				user_id: string;
				expires_at: number;
				next_poll: number;
				envelope: string;
				lease_token: string | null;
				lease_until: number;
				exchanging: number;
		  }
		| undefined;
	if (!row) return null;
	return {
		userId: row.user_id,
		expiresAt: row.expires_at,
		nextPoll: row.next_poll,
		payload: decryptHostedPending(row.user_id, `device:${id}`, row.envelope, 'local'),
		leaseToken: row.lease_token,
		leaseUntil: row.lease_until,
		exchanging: Boolean(row.exchanging)
	};
}
export function getCodexDeviceAttemptMeta(id: string) {
	const row = db
		.prepare(
			'SELECT user_id, expires_at, next_poll, lease_token, lease_until, exchanging FROM codex_device_attempts WHERE id = ?'
		)
		.get(id) as
		| {
				user_id: string;
				expires_at: number;
				next_poll: number;
				lease_token: string | null;
				lease_until: number;
				exchanging: number;
		  }
		| undefined;
	if (!row) return null;
	return {
		userId: row.user_id,
		expiresAt: row.expires_at,
		nextPoll: row.next_poll,
		leaseToken: row.lease_token,
		leaseUntil: row.lease_until,
		exchanging: Boolean(row.exchanging)
	};
}
export function deleteCodexDeviceAttempt(id: string, leaseToken?: string) {
	db.prepare(
		'DELETE FROM codex_device_attempts WHERE id = ? AND (? IS NULL OR lease_token = ?)'
	).run(id, leaseToken ?? null, leaseToken ?? null);
}
export function claimCodexDeviceAttempt(id: string, leaseToken: string, nextPoll: number) {
	const now = Date.now();
	return (
		Number(
			db
				.prepare(
					`UPDATE codex_device_attempts SET lease_token=?,lease_until=?,next_poll=?
 WHERE id=? AND expires_at>? AND next_poll<=? AND lease_until<=? AND exchanging=0`
				)
				.run(leaseToken, now + 90_000, nextPoll, id, now, now, now).changes
		) === 1
	);
}
export function markCodexDeviceExchange(id: string, leaseToken: string) {
	return (
		Number(
			db
				.prepare(
					'UPDATE codex_device_attempts SET exchanging=1 WHERE id=? AND lease_token=? AND expires_at>? AND lease_until>?'
				)
				.run(id, leaseToken, Date.now(), Date.now()).changes
		) === 1
	);
}
export function releaseCodexDeviceAttempt(id: string, leaseToken: string, nextPoll: number) {
	db.prepare(
		'UPDATE codex_device_attempts SET lease_token=NULL,lease_until=0,next_poll=? WHERE id=? AND lease_token=? AND exchanging=0'
	).run(nextPoll, id, leaseToken);
}
/** Save credentials and the idempotent completion together, only if cancellation has not won. */
export function completeCodexDeviceAttempt(id: string, leaseToken: string, commit: () => string) {
	db.exec('BEGIN IMMEDIATE');
	try {
		const row = db
			.prepare(
				'SELECT user_id FROM codex_device_attempts WHERE id=? AND lease_token=? AND expires_at>? AND lease_until>? AND exchanging=1'
			)
			.get(id, leaseToken, Date.now(), Date.now()) as { user_id: string } | undefined;
		if (!row) throw new Error('Device authorization is no longer active.');
		const payload = commit();
		const envelope = encryptHostedPending(row.user_id, `device:${id}`, payload, 'local');
		db.prepare(
			'UPDATE codex_device_attempts SET envelope=?,exchanging=0,lease_token=NULL,lease_until=0 WHERE id=? AND lease_token=?'
		).run(envelope, id, leaseToken);
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}
export function deleteUnleasedCodexDeviceAttempt(id: string, userId: string, now = Date.now()) {
	return (
		Number(
			db
				.prepare(
					'DELETE FROM codex_device_attempts WHERE id = ? AND user_id = ? AND lease_until <= ?'
				)
				.run(id, userId, now).changes
		) === 1
	);
}

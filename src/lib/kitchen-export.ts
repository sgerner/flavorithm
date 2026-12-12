import {
	collectReferencedCoverIds,
	getCachedCovers,
	isValidCoverBase64,
	isValidCoverId
} from '#lib/cover-cache.ts';
import { createNewUserState } from '#lib/data.ts';
import { MAX_RECIPES } from '#lib/domain.ts';
import { isSanitizedKitchenState, sanitizeKitchenState } from '#lib/guest-storage.ts';
import {
	IDENTITY_MISMATCH_CODE,
	identityHeaders,
	isIdentityMismatch,
	type TabIdentity
} from '#lib/identity-headers.ts';
import {
	activeMealPlanScopes,
	activeRecipeScopeIds,
	convertCompatibleQuantity,
	createPantryMergeIndex,
	createShoppingDismissalMatcher,
	pantryAffectedMealPlanScopes,
	refreshMealPlanScopes,
	refreshRecipeShopping,
	roundPantryQuantity
} from '#lib/kitchen-workflows.ts';
import {
	clearDetachedHouseholdRecovery,
	equalKitchenStates,
	mergeKitchenStates,
	mergePendingKitchenJournal,
	readDetachedHouseholdRecovery,
	readPendingJournal,
	readQuarantinedJournal,
	type DetachedHouseholdRecovery,
	type PendingJournalRecord,
	type PendingKitchen,
	type QuarantinedJournalEntry
} from '#lib/offline-sync.ts';
import { appStateSchema, MAX_MENUS } from '#lib/state-schema.ts';
import type { AppState, Preferences, Recipe, User } from '#lib/types.ts';

export { clearDetachedHouseholdRecovery, sanitizeKitchenState, type DetachedHouseholdRecovery };

type StorageReader = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
	Partial<Pick<Storage, 'key' | 'length'>>;

export type KitchenExportSource = 'guest' | 'offline' | 'account';

export type KitchenExportFallbackReason =
	'offline' | 'session-expired' | 'timeout' | 'network-error' | 'invalid-server-state';

export class KitchenExportError extends Error {
	readonly reason: KitchenExportFallbackReason;
	readonly status?: number;

	constructor(reason: KitchenExportFallbackReason, message: string, status?: number) {
		super(message);
		this.name = 'KitchenExportError';
		this.reason = reason;
		if (status !== undefined) this.status = status;
	}
}

export type KitchenExportEnvelope = {
	exportedAt: string;
	source: KitchenExportSource;
	hasPendingChanges: boolean;
	user?: User;
	state: AppState;
	covers?: Record<string, string>;
	quarantined?: QuarantinedJournalEntry[];
	detachedHouseholds?: DetachedHouseholdRecovery[];
};

export type ServerExportPayload = {
	exportedAt?: string;
	user?: User | null;
	state?: AppState | null;
	covers?: Record<string, string> | null;
};

export type KitchenExportOptions = {
	state: AppState;
	user?: User | null;
	online?: boolean;
	pendingSnapshot?: PendingKitchen | null;
	quarantined?: QuarantinedJournalEntry[];
	detachedHouseholds?: DetachedHouseholdRecovery[];
	hasPendingSync?: boolean;
	confirmed?: boolean;
	storage?: StorageReader | null;
	fetcher?: typeof fetch;
	fetchAccountExport?: (signal?: AbortSignal) => Promise<ServerExportPayload | null>;
	readCachedCovers?: (ids: string[]) => Promise<Record<string, string>>;
	onIdentityMismatch?: () => void;
	timeoutMs?: number;
	maxAttempts?: number;
	now?: Date;
};

export type KitchenExportResult = {
	envelope: KitchenExportEnvelope;
	json: string;
	filename: string;
	notice: string;
	fallbackReason?: KitchenExportFallbackReason;
};

export const KITCHEN_EXPORT_FILENAME = 'flavorithm-kitchen.json';
export const SERVER_EXPORT_FILENAME = 'flavorithm-data.json';
export const ACCOUNT_EXPORT_TIMEOUT_MS = 30_000;
export const ACCOUNT_EXPORT_MAX_ATTEMPTS = 2;
export const MAX_BACKUP_FILE_BYTES = 75_000_000;
export const MAX_STATE_PAYLOAD_BYTES = 1_000_000;
const MAX_COLLECTION_ITEMS = 1_000;
const MAX_ALLERGIES_LENGTH = 2_000;

export type KitchenBackupFormat = 'kitchen-archive' | 'server-export';

export type KitchenBackupErrorReason =
	'invalid-json' | 'unsupported-format' | 'oversized' | 'invalid-state';

export type ParsedKitchenBackup =
	| {
			ok: true;
			format: KitchenBackupFormat;
			exportedAt: string;
			source?: KitchenExportSource;
			hasPendingChanges?: boolean;
			user?: User;
			state: AppState;
			quarantined?: QuarantinedJournalEntry[];
			detachedHouseholds?: DetachedHouseholdRecovery[];
			covers?: Record<string, string>;
	  }
	| {
			ok: false;
			reason: KitchenBackupErrorReason;
			error: string;
	  };

export type KitchenBackupImportMode = 'merge' | 'replace';

export type PreparedKitchenBackupImport =
	| {
			ok: true;
			mode: KitchenBackupImportMode;
			state: AppState;
			summary: string;
	  }
	| {
			ok: false;
			reason: 'oversized' | 'invalid-state';
			error: string;
	  };

function isRecordObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidAppState(value: unknown): value is AppState {
	if (!isRecordObject(value)) return false;
	const candidate = value as Partial<AppState>;
	if (
		!Array.isArray(candidate.pantry) ||
		!Array.isArray(candidate.recipes) ||
		!Array.isArray(candidate.meals) ||
		!Array.isArray(candidate.shopping) ||
		!isRecordObject(candidate.preferences)
	) {
		return false;
	}
	const prefs = candidate.preferences as Partial<Preferences>;
	return (
		typeof prefs.diet === 'string' &&
		typeof prefs.allergies === 'string' &&
		typeof prefs.maxTime === 'number' &&
		Number.isFinite(prefs.maxTime) &&
		typeof prefs.complexity === 'string' &&
		typeof prefs.theme === 'string' &&
		typeof prefs.dark === 'boolean' &&
		typeof prefs.provider === 'string' &&
		typeof prefs.model === 'string' &&
		candidate.pantry.every(isRecordObject) &&
		candidate.recipes.every(isRecordObject) &&
		candidate.meals.every(isRecordObject) &&
		candidate.shopping.every(isRecordObject) &&
		(candidate.menus === undefined ||
			(Array.isArray(candidate.menus) && candidate.menus.every(isRecordObject)))
	);
}

/** Allowlist public user fields so session or credential internals never enter exports. */
export function sanitizeExportUser(user: User | null | undefined): User | undefined {
	if (!user || typeof user !== 'object') return undefined;
	if (
		typeof user.id !== 'string' ||
		typeof user.name !== 'string' ||
		typeof user.email !== 'string' ||
		typeof user.householdId !== 'string'
	) {
		return undefined;
	}
	return {
		id: user.id,
		name: user.name,
		email: user.email,
		householdId: user.householdId,
		...(typeof user.emailVerified === 'boolean' ? { emailVerified: user.emailVerified } : {})
	};
}

function readConfirmedBaseline(storage: StorageReader, user: User): AppState | null {
	try {
		const key = `flavorithm-confirmed:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`;
		const parsed = JSON.parse(storage.getItem(key) || 'null');
		if (
			parsed?.userId === user.id &&
			parsed?.householdId === user.householdId &&
			isValidAppState(parsed.state)
		) {
			return sanitizeKitchenState(parsed.state);
		}
		return null;
	} catch {
		return null;
	}
}

function safeReadPendingJournal(storage: StorageReader | null | undefined, user: User) {
	if (!storage) return { records: [], error: '' };
	try {
		return readPendingJournal(storage, user);
	} catch {
		return { records: [], error: '' };
	}
}

function collectQuarantinedEntries(
	storage: StorageReader | null | undefined,
	user: User,
	provided?: QuarantinedJournalEntry[]
): QuarantinedJournalEntry[] {
	const merged = new Map<string, QuarantinedJournalEntry>();
	for (const entry of provided ?? []) {
		if (entry && typeof entry.key === 'string') merged.set(entry.key, entry);
	}
	if (storage) {
		try {
			for (const entry of readQuarantinedJournal(storage, user)) {
				merged.set(entry.key, entry);
			}
		} catch {
			// Ignore blocked or unreadable storage while assembling backups.
		}
	}
	return [...merged.values()];
}

function sanitizeDetachedPendingSnapshot(
	snapshot: PendingKitchen | undefined,
	userId: string,
	householdId: string
): PendingKitchen | undefined {
	if (
		!snapshot ||
		snapshot.userId !== userId ||
		snapshot.householdId !== householdId ||
		!isValidAppState(snapshot.base) ||
		!isValidAppState(snapshot.local)
	) {
		return undefined;
	}
	return {
		...snapshot,
		base: sanitizeKitchenState(snapshot.base),
		local: sanitizeKitchenState(snapshot.local)
	};
}

function sanitizeDetachedHouseholdEntry(
	entry: DetachedHouseholdRecovery,
	userId: string
): DetachedHouseholdRecovery | null {
	if (
		!entry ||
		typeof entry !== 'object' ||
		entry.userId !== userId ||
		typeof entry.householdId !== 'string' ||
		!entry.householdId
	) {
		return null;
	}
	const pending = sanitizeDetachedPendingSnapshot(entry.pending, userId, entry.householdId);
	const records = Array.isArray(entry.records)
		? entry.records
				.map((record) => sanitizeDetachedPendingSnapshot(record, userId, entry.householdId))
				.filter((record): record is PendingKitchen => record !== undefined)
		: undefined;
	const quarantined = Array.isArray(entry.quarantined)
		? entry.quarantined
				.filter(
					(item): item is QuarantinedJournalEntry =>
						Boolean(item) &&
						typeof item.key === 'string' &&
						typeof item.slot === 'string' &&
						typeof item.raw === 'string'
				)
				.map((item) => ({
					key: item.key,
					slot: item.slot,
					raw: item.raw,
					...(Object.hasOwn(item, 'parsed') && item.parsed !== undefined
						? { parsed: structuredClone(item.parsed) }
						: {})
				}))
		: [];
	if (!pending && (!records || !records.length) && !quarantined.length) {
		return null;
	}
	return {
		userId,
		householdId: entry.householdId,
		detachedAt:
			typeof entry.detachedAt === 'number' && Number.isFinite(entry.detachedAt)
				? entry.detachedAt
				: 0,
		...(pending ? { pending } : {}),
		...(records?.length ? { records } : {}),
		quarantined
	};
}

function collectDetachedEntries(
	storage: StorageReader | null | undefined,
	user: User,
	provided?: DetachedHouseholdRecovery[]
): DetachedHouseholdRecovery[] {
	const byHousehold = new Map<string, DetachedHouseholdRecovery>();
	const mergeCandidate = (rawEntry: DetachedHouseholdRecovery) => {
		const sanitized = sanitizeDetachedHouseholdEntry(rawEntry, user.id);
		if (!sanitized) return;
		const existing = byHousehold.get(sanitized.householdId);
		if (!existing) {
			byHousehold.set(sanitized.householdId, sanitized);
			return;
		}
		const newer = sanitized.detachedAt >= existing.detachedAt ? sanitized : existing;
		const older = newer === sanitized ? existing : sanitized;
		const quarantinedBySlot = new Map<string, QuarantinedJournalEntry>();
		for (const item of [...older.quarantined, ...newer.quarantined]) {
			const dedupKey = `${item.slot}\u0000${item.raw}`;
			if (!quarantinedBySlot.has(dedupKey)) quarantinedBySlot.set(dedupKey, item);
		}
		byHousehold.set(sanitized.householdId, {
			...newer,
			...(newer.pending
				? { pending: newer.pending }
				: older.pending
					? { pending: older.pending }
					: {}),
			...(newer.records?.length
				? { records: newer.records }
				: older.records?.length
					? { records: older.records }
					: {}),
			quarantined: [...quarantinedBySlot.values()]
		});
	};
	if (storage) {
		try {
			for (const entry of readDetachedHouseholdRecovery(storage, user)) {
				mergeCandidate(entry);
			}
		} catch {
			// Ignore blocked or unreadable storage while assembling backups.
		}
	}
	for (const entry of provided ?? []) {
		mergeCandidate(entry);
	}
	return [...byHousehold.values()].sort(
		(a, b) => a.detachedAt - b.detachedAt || a.householdId.localeCompare(b.householdId)
	);
}

export function resolveClientKitchenState(options: {
	state: AppState;
	user?: User | null;
	pendingSnapshot?: PendingKitchen | null;
	hasPendingSync?: boolean;
	confirmed?: boolean;
	storage?: StorageReader | null;
}): {
	state: AppState;
	baseline: AppState | null;
	hasConfirmedBaseline: boolean;
	hasQueuedChanges: boolean;
} {
	const activeState = sanitizeKitchenState(options.state);
	const user = sanitizeExportUser(options.user);
	if (!user) {
		return {
			state: activeState,
			baseline: null,
			hasConfirmedBaseline: false,
			hasQueuedChanges: false
		};
	}

	const validSnapshot =
		options.pendingSnapshot &&
		options.pendingSnapshot.userId === user.id &&
		options.pendingSnapshot.householdId === user.householdId &&
		isValidAppState(options.pendingSnapshot.base) &&
		isValidAppState(options.pendingSnapshot.local)
			? options.pendingSnapshot
			: null;

	const journal = safeReadPendingJournal(options.storage, user);
	const confirmedBaseline = options.storage ? readConfirmedBaseline(options.storage, user) : null;

	const baseState = validSnapshot
		? sanitizeKitchenState(validSnapshot.base)
		: journal.records.length > 0
			? sanitizeKitchenState(journal.records[0].pending.base)
			: confirmedBaseline;

	let queuedState: AppState | null = null;
	if (journal.records.length > 0 && baseState) {
		queuedState = sanitizeKitchenState(
			mergePendingKitchenJournal(journal.records, baseState, 'local').state
		);
	}
	if (validSnapshot && baseState) {
		const snapshotLocal = sanitizeKitchenState(validSnapshot.local);
		queuedState = queuedState
			? equalKitchenStates(snapshotLocal, queuedState)
				? snapshotLocal
				: sanitizeKitchenState(
						mergeKitchenStates(baseState, snapshotLocal, queuedState, 'local').state
					)
			: snapshotLocal;
	}

	const mergedLocal =
		baseState && queuedState
			? equalKitchenStates(activeState, queuedState)
				? activeState
				: sanitizeKitchenState(
						mergeKitchenStates(baseState, activeState, queuedState, 'local').state
					)
			: activeState;

	const hasQueuedChanges =
		Boolean(
			validSnapshot && !equalKitchenStates(sanitizeKitchenState(validSnapshot.base), mergedLocal)
		) ||
		Boolean(
			journal.records.length > 0 && baseState && !equalKitchenStates(baseState, mergedLocal)
		) ||
		Boolean(options.hasPendingSync);

	return {
		state: mergedLocal,
		baseline: baseState,
		hasConfirmedBaseline: Boolean(confirmedBaseline),
		hasQueuedChanges
	};
}

export function exportFallbackNotice(reason: KitchenExportFallbackReason): string {
	switch (reason) {
		case 'offline':
			return 'Offline device kitchen data exported as a local backup.';
		case 'session-expired':
			return 'Your session expired, so device kitchen data was exported. Sign in again to include account data.';
		case 'timeout':
			return 'The server took too long to respond, so device kitchen data was exported as a local backup.';
		case 'invalid-server-state':
			return 'Server account data could not be verified, so device kitchen data was exported as a local backup.';
		case 'network-error':
			return 'Could not reach the server, so device kitchen data was exported as a local backup.';
	}
}

export function exportNoticeForSource(
	source: KitchenExportSource,
	fallbackReason: KitchenExportFallbackReason = 'offline'
): string {
	switch (source) {
		case 'guest':
			return 'Guest kitchen data exported from this browser.';
		case 'offline':
			return exportFallbackNotice(fallbackReason);
		case 'account':
			return 'Merged account and kitchen data exported.';
	}
}

function collectExportReferencedCoverIds(
	state: Pick<AppState, 'recipes'>,
	detachedHouseholds?: readonly DetachedHouseholdRecovery[]
): string[] {
	const seen = new Set<string>(collectReferencedCoverIds(state));
	if (Array.isArray(detachedHouseholds)) {
		for (const entry of detachedHouseholds) {
			const detachedState = reconstructDetachedHouseholdState(entry);
			if (!detachedState) continue;
			for (const id of collectReferencedCoverIds(detachedState)) {
				seen.add(id);
			}
		}
	}
	return Array.from(seen);
}

function sanitizeExportCovers(
	rawCovers: unknown,
	state: Pick<AppState, 'recipes'>,
	detachedHouseholds?: readonly DetachedHouseholdRecovery[]
): Record<string, string> {
	if (!isRecordObject(rawCovers)) return {};
	const referencedIds = new Set(collectExportReferencedCoverIds(state, detachedHouseholds));
	if (referencedIds.size === 0) return {};
	const sanitized: Record<string, string> = {};
	for (const id of referencedIds) {
		const value = rawCovers[id];
		if (typeof value === 'string' && isValidCoverBase64(value)) {
			sanitized[id] = value;
		}
	}
	return sanitized;
}

async function resolveExportCovers(
	state: Pick<AppState, 'recipes'>,
	options: Pick<KitchenExportOptions, 'readCachedCovers'>,
	serverCovers?: Record<string, string> | null,
	detachedHouseholds?: readonly DetachedHouseholdRecovery[]
): Promise<Record<string, string>> {
	const referencedIds = collectExportReferencedCoverIds(state, detachedHouseholds);
	if (referencedIds.length === 0) return {};
	const merged = sanitizeExportCovers(serverCovers, state, detachedHouseholds);
	const missingIds = referencedIds.filter((id) => !(id in merged));
	if (missingIds.length === 0) return merged;
	const reader = options.readCachedCovers ?? getCachedCovers;
	try {
		const cached = await reader(missingIds);
		if (isRecordObject(cached)) {
			for (const id of missingIds) {
				const value = cached[id];
				if (typeof value === 'string' && isValidCoverBase64(value)) {
					merged[id] = value;
				}
			}
		}
	} catch {
		// Best-effort IndexedDB lookup; export state even if cache read fails.
	}
	return merged;
}

export function serializeKitchenExport(
	envelope: KitchenExportEnvelope,
	fallbackReason: KitchenExportFallbackReason = 'offline'
): KitchenExportResult {
	const sanitizedUser = sanitizeExportUser(envelope.user);
	const sanitizedState = sanitizeKitchenState(envelope.state);
	const sanitizedDetached =
		sanitizedUser && Array.isArray(envelope.detachedHouseholds)
			? envelope.detachedHouseholds
					.map((entry) => sanitizeDetachedHouseholdEntry(entry, sanitizedUser.id))
					.filter((entry): entry is DetachedHouseholdRecovery => entry !== null)
			: [];
	const sanitizedCovers = sanitizeExportCovers(envelope.covers, sanitizedState, sanitizedDetached);
	const normalized: KitchenExportEnvelope = {
		exportedAt: envelope.exportedAt,
		source: envelope.source,
		hasPendingChanges: Boolean(envelope.hasPendingChanges),
		...(sanitizedUser ? { user: sanitizedUser } : {}),
		state: sanitizedState,
		...(Object.keys(sanitizedCovers).length > 0 ? { covers: sanitizedCovers } : {}),
		...(envelope.quarantined?.length ? { quarantined: envelope.quarantined } : {}),
		...(sanitizedDetached.length ? { detachedHouseholds: sanitizedDetached } : {})
	};
	return {
		envelope: normalized,
		json: JSON.stringify(normalized, null, 2),
		filename: KITCHEN_EXPORT_FILENAME,
		notice: exportNoticeForSource(normalized.source, fallbackReason),
		...(normalized.source === 'offline' ? { fallbackReason } : {})
	};
}

function isTimeoutError(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	if (!error || typeof error !== 'object') return false;
	const name = (error as { name?: unknown }).name;
	const code = (error as { code?: unknown }).code;
	return name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT';
}

function classifyExportError(error: unknown): KitchenExportFallbackReason {
	if (error instanceof KitchenExportError) return error.reason;
	if (typeof Response !== 'undefined' && error instanceof Response) {
		if (error.status === 401 || error.status === 403) return 'session-expired';
		if (error.status === 408) return 'timeout';
		if (error.status === 409) return 'invalid-server-state';
	}
	const status =
		error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number'
			? (error as { status: number }).status
			: undefined;
	const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
	if (status === 409 || code === IDENTITY_MISMATCH_CODE) return 'invalid-server-state';
	if (status === 401 || status === 403) return 'session-expired';
	if (status === 408 || isTimeoutError(error)) return 'timeout';
	if (error instanceof Error) {
		const lower = error.message.toLowerCase();
		if (
			/\b(?:401|403)\b/.test(lower) ||
			lower.includes('authentication required') ||
			lower.includes('session expired') ||
			lower.includes('unauthorized')
		) {
			return 'session-expired';
		}
		if (lower.includes('timed out') || lower.includes('timeout')) {
			return 'timeout';
		}
	}
	return 'network-error';
}

function createExportTimeout(timeoutMs: number): { signal: AbortSignal; clear: () => void } {
	const controller = new AbortController();
	const timer = setTimeout(() => {
		controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
	}, timeoutMs);
	return {
		signal: controller.signal,
		clear: () => clearTimeout(timer)
	};
}

/**
 * Fetch `GET /api/export` with a 30s timeout and one retry on timeouts or transient server/network
 * failures while refusing to retry expired sessions or auth redirects.
 */
export async function fetchAccountExportPayload(
	fetcher: typeof fetch,
	options?: {
		user?: TabIdentity | null;
		onIdentityMismatch?: () => void;
		timeoutMs?: number;
		maxAttempts?: number;
	}
): Promise<ServerExportPayload> {
	const timeoutMs =
		options?.timeoutMs && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
			? options.timeoutMs
			: ACCOUNT_EXPORT_TIMEOUT_MS;
	const maxAttempts =
		options?.maxAttempts && Number.isInteger(options.maxAttempts) && options.maxAttempts >= 1
			? options.maxAttempts
			: ACCOUNT_EXPORT_MAX_ATTEMPTS;

	let lastError: KitchenExportError | null = null;

	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		const timeout = createExportTimeout(timeoutMs);
		const { signal } = timeout;
		try {
			let response: Response;
			try {
				response = await fetcher('/api/export', {
					headers: { Accept: 'application/json', ...identityHeaders(options?.user) },
					redirect: 'manual',
					signal
				});
			} catch (error) {
				const timedOut = isTimeoutError(error, signal);
				lastError = new KitchenExportError(
					timedOut ? 'timeout' : 'network-error',
					timedOut ? 'Account export request timed out' : 'Could not reach account export endpoint'
				);
				if (attempt < maxAttempts) continue;
				throw lastError;
			}

			if (
				response.status === 401 ||
				response.status === 403 ||
				response.type === 'opaqueredirect' ||
				response.redirected ||
				(response.status >= 300 && response.status < 400)
			) {
				throw new KitchenExportError(
					'session-expired',
					`Authentication required (${response.status || 401})`,
					response.status || 401
				);
			}

			if (response.status === 409) {
				const body = (await response.json().catch(() => null)) as {
					error?: unknown;
					code?: unknown;
				} | null;
				if (isIdentityMismatch(response.status, body?.code) || response.status === 409) {
					options?.onIdentityMismatch?.();
				}
				throw new KitchenExportError(
					'invalid-server-state',
					typeof body?.error === 'string' && body.error.trim()
						? body.error
						: 'Server export identity mismatch',
					409
				);
			}

			if (response.status === 408 || response.status === 429 || response.status >= 500) {
				lastError = new KitchenExportError(
					response.status === 408 ? 'timeout' : 'network-error',
					`Export endpoint returned ${response.status}`,
					response.status
				);
				if (attempt < maxAttempts) continue;
				throw lastError;
			}

			if (!response.ok) {
				throw new KitchenExportError(
					'network-error',
					`Export endpoint returned ${response.status}`,
					response.status
				);
			}

			try {
				return (await response.json()) as ServerExportPayload;
			} catch (error) {
				if (isTimeoutError(error, signal)) {
					lastError = new KitchenExportError('timeout', 'Reading account export timed out');
					if (attempt < maxAttempts) continue;
					throw lastError;
				}
				throw new KitchenExportError(
					'invalid-server-state',
					'Account export returned invalid JSON'
				);
			}
		} finally {
			timeout.clear();
		}
	}

	throw lastError ?? new KitchenExportError('network-error', 'Account export failed');
}

/**
 * Build a unified JSON export across guest sessions, offline signed-in sessions, and online
 * signed-in sessions with or without pending local edits.
 */
export async function exportKitchenArchive(
	options: KitchenExportOptions
): Promise<KitchenExportResult> {
	const exportedAt = (options.now ?? new Date()).toISOString();
	const clientUser = sanitizeExportUser(options.user);
	if (!clientUser) {
		const guestCovers = await resolveExportCovers(options.state, options);
		return serializeKitchenExport({
			exportedAt,
			source: 'guest',
			hasPendingChanges: false,
			state: options.state,
			...(Object.keys(guestCovers).length > 0 ? { covers: guestCovers } : {})
		});
	}

	const resolved = resolveClientKitchenState({
		state: options.state,
		user: clientUser,
		pendingSnapshot: options.pendingSnapshot,
		hasPendingSync: options.hasPendingSync,
		confirmed: options.confirmed,
		storage: options.storage
	});
	const quarantinedEntries = collectQuarantinedEntries(
		options.storage,
		clientUser,
		options.quarantined
	);
	const detachedEntries = collectDetachedEntries(
		options.storage,
		clientUser,
		options.detachedHouseholds
	);

	const hasConfirmedBaseline =
		options.confirmed !== undefined
			? options.confirmed || resolved.hasConfirmedBaseline
			: options.storage !== undefined && options.storage !== null
				? resolved.hasConfirmedBaseline
				: true;
	const canExportLocalFallback =
		hasConfirmedBaseline ||
		resolved.hasQueuedChanges ||
		quarantinedEntries.length > 0 ||
		detachedEntries.length > 0;
	const unhydratedExportMessage = (reason: KitchenExportFallbackReason) =>
		reason === 'session-expired'
			? 'Your session expired before your kitchen loaded on this device. Sign in and sync before exporting.'
			: 'Your account kitchen has not loaded on this device yet. Reconnect and retry sync before exporting.';

	const isOnline =
		options.online ?? (typeof navigator === 'undefined' ? true : Boolean(navigator.onLine));

	const accountLoader =
		options.fetchAccountExport ??
		(options.fetcher
			? () =>
					fetchAccountExportPayload(options.fetcher!, {
						user: clientUser,
						onIdentityMismatch: options.onIdentityMismatch,
						timeoutMs: options.timeoutMs,
						maxAttempts: options.maxAttempts
					})
			: undefined);

	if (!isOnline || !accountLoader) {
		if (!canExportLocalFallback) {
			throw new KitchenExportError('offline', unhydratedExportMessage('offline'));
		}
		const offlineCovers = await resolveExportCovers(
			resolved.state,
			options,
			undefined,
			detachedEntries
		);
		return serializeKitchenExport(
			{
				exportedAt,
				source: 'offline',
				hasPendingChanges: resolved.hasQueuedChanges,
				user: clientUser,
				state: resolved.state,
				...(Object.keys(offlineCovers).length > 0 ? { covers: offlineCovers } : {}),
				...(quarantinedEntries.length ? { quarantined: quarantinedEntries } : {}),
				...(detachedEntries.length ? { detachedHouseholds: detachedEntries } : {})
			},
			'offline'
		);
	}

	try {
		let serverPayload: ServerExportPayload | null = null;
		if (options.fetchAccountExport) {
			const attempts =
				options.maxAttempts && Number.isInteger(options.maxAttempts) && options.maxAttempts >= 1
					? options.maxAttempts
					: 1;
			let lastAttemptError: unknown;
			for (let attempt = 1; attempt <= attempts; attempt += 1) {
				const timeout =
					options.timeoutMs && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
						? createExportTimeout(options.timeoutMs)
						: undefined;
				const signal = timeout?.signal;
				try {
					serverPayload = await options.fetchAccountExport(signal);
					lastAttemptError = undefined;
					break;
				} catch (error) {
					lastAttemptError = isTimeoutError(error, signal)
						? new KitchenExportError('timeout', 'Account export request timed out')
						: error;
					const reason = classifyExportError(lastAttemptError);
					if (
						lastAttemptError &&
						typeof lastAttemptError === 'object' &&
						isIdentityMismatch(
							typeof (lastAttemptError as { status?: unknown }).status === 'number'
								? (lastAttemptError as { status: number }).status
								: 409,
							(lastAttemptError as { code?: unknown }).code
						)
					) {
						options.onIdentityMismatch?.();
					}
					if (
						reason === 'session-expired' ||
						reason === 'invalid-server-state' ||
						attempt >= attempts
					) {
						throw lastAttemptError;
					}
				} finally {
					timeout?.clear();
				}
			}
		} else {
			serverPayload = await accountLoader();
		}

		if (!serverPayload || typeof serverPayload !== 'object') {
			throw new KitchenExportError('invalid-server-state', 'Missing server export payload');
		}
		const confirmedUser =
			serverPayload.user !== undefined ? sanitizeExportUser(serverPayload.user) : clientUser;
		if (
			!confirmedUser ||
			confirmedUser.id !== clientUser.id ||
			confirmedUser.householdId !== clientUser.householdId
		) {
			throw new KitchenExportError('invalid-server-state', 'Server export identity mismatch');
		}

		if (!isValidAppState(serverPayload.state)) {
			throw new KitchenExportError(
				'invalid-server-state',
				'Server export state is missing or invalid'
			);
		}
		const serverState = sanitizeKitchenState(serverPayload.state);

		const mergeBase =
			resolved.baseline ??
			(resolved.hasQueuedChanges
				? buildBaselinelessExportMergeBase(resolved.state, serverState)
				: null);
		const mergedState = mergeBase
			? sanitizeKitchenState(
					mergeKitchenStates(mergeBase, resolved.state, serverState, 'local').state
				)
			: serverState;

		const mergedCovers = await resolveExportCovers(
			mergedState,
			options,
			serverPayload.covers,
			detachedEntries
		);
		return serializeKitchenExport({
			exportedAt,
			source: 'account',
			hasPendingChanges: resolved.hasQueuedChanges,
			user: confirmedUser,
			state: mergedState,
			...(Object.keys(mergedCovers).length > 0 ? { covers: mergedCovers } : {}),
			...(quarantinedEntries.length ? { quarantined: quarantinedEntries } : {}),
			...(detachedEntries.length ? { detachedHouseholds: detachedEntries } : {})
		});
	} catch (error) {
		const fallbackReason = classifyExportError(error);
		if (!canExportLocalFallback) {
			throw new KitchenExportError(fallbackReason, unhydratedExportMessage(fallbackReason));
		}
		const fallbackCovers = await resolveExportCovers(
			resolved.state,
			options,
			undefined,
			detachedEntries
		);
		return serializeKitchenExport(
			{
				exportedAt,
				source: 'offline',
				hasPendingChanges: resolved.hasQueuedChanges,
				user: clientUser,
				state: resolved.state,
				...(Object.keys(fallbackCovers).length > 0 ? { covers: fallbackCovers } : {}),
				...(quarantinedEntries.length ? { quarantined: quarantinedEntries } : {}),
				...(detachedEntries.length ? { detachedHouseholds: detachedEntries } : {})
			},
			fallbackReason
		);
	}
}

function buildBaselinelessExportMergeBase(localState: AppState, serverState: AppState): AppState {
	const base = createNewUserState();
	const localCompletedIds = new Set(
		localState.meals.filter((meal) => Boolean(meal.completedAt)).map((meal) => meal.id)
	);
	base.meals = serverState.meals
		.filter((meal) => Boolean(meal.completedAt) && localCompletedIds.has(meal.id))
		.map((meal) => structuredClone(meal));
	return base;
}

function sanitizeParsedQuarantinedEntries(raw: unknown): QuarantinedJournalEntry[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const entries: QuarantinedJournalEntry[] = [];
	for (const item of raw) {
		if (
			!isRecordObject(item) ||
			typeof item.key !== 'string' ||
			!item.key ||
			typeof item.slot !== 'string' ||
			!item.slot ||
			typeof item.raw !== 'string'
		) {
			continue;
		}
		const dedupKey = `${item.slot}\u0000${item.raw}`;
		if (seen.has(dedupKey)) continue;
		seen.add(dedupKey);
		entries.push({
			key: item.key,
			slot: item.slot,
			raw: item.raw,
			...(Object.hasOwn(item, 'parsed') && item.parsed !== undefined
				? { parsed: structuredClone(item.parsed) }
				: {})
		});
	}
	return entries;
}

function sanitizeParsedDetachedPendingSnapshot(
	raw: unknown,
	userId: string,
	householdId: string
): PendingKitchen | undefined {
	if (!isRecordObject(raw)) return undefined;
	if (raw.userId !== userId || raw.householdId !== householdId) return undefined;
	const baseValidation = validateStateBoundsAndSchema(raw.base, 'backup');
	const localValidation = validateStateBoundsAndSchema(raw.local, 'backup');
	if (!baseValidation.ok || !localValidation.ok) return undefined;
	const snapshot = raw as unknown as PendingKitchen;
	return {
		...structuredClone(snapshot),
		userId,
		householdId,
		base: baseValidation.state,
		local: localValidation.state,
		etag: typeof snapshot.etag === 'string' ? snapshot.etag : null,
		updatedAt:
			typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt)
				? snapshot.updatedAt
				: 0
	};
}

function sanitizeParsedDetachedHouseholds(raw: unknown): DetachedHouseholdRecovery[] {
	if (!Array.isArray(raw)) return [];
	const byHousehold = new Map<string, DetachedHouseholdRecovery>();
	for (const item of raw) {
		if (
			!isRecordObject(item) ||
			typeof item.userId !== 'string' ||
			!item.userId.trim() ||
			typeof item.householdId !== 'string' ||
			!item.householdId.trim()
		) {
			continue;
		}
		const userId = item.userId;
		const householdId = item.householdId;
		const pending = sanitizeParsedDetachedPendingSnapshot(item.pending, userId, householdId);
		const records = Array.isArray(item.records)
			? item.records
					.map((record) => sanitizeParsedDetachedPendingSnapshot(record, userId, householdId))
					.filter((record): record is PendingKitchen => record !== undefined)
			: undefined;
		const quarantined = sanitizeParsedQuarantinedEntries(item.quarantined);
		if (!pending && (!records || records.length === 0) && quarantined.length === 0) {
			continue;
		}
		const sanitized: DetachedHouseholdRecovery = {
			userId,
			householdId,
			detachedAt:
				typeof item.detachedAt === 'number' && Number.isFinite(item.detachedAt)
					? item.detachedAt
					: 0,
			...(pending ? { pending } : {}),
			...(records?.length ? { records } : {}),
			quarantined
		};
		const existing = byHousehold.get(householdId);
		if (!existing) {
			byHousehold.set(householdId, sanitized);
			continue;
		}
		const newer = sanitized.detachedAt >= existing.detachedAt ? sanitized : existing;
		const older = newer === sanitized ? existing : sanitized;
		byHousehold.set(householdId, {
			...newer,
			...(newer.pending
				? { pending: newer.pending }
				: older.pending
					? { pending: older.pending }
					: {}),
			...(newer.records?.length
				? { records: newer.records }
				: older.records?.length
					? { records: older.records }
					: {}),
			quarantined: sanitizeParsedQuarantinedEntries([...older.quarantined, ...newer.quarantined])
		});
	}
	return [...byHousehold.values()].sort(
		(a, b) => a.detachedAt - b.detachedAt || a.householdId.localeCompare(b.householdId)
	);
}

/**
 * Reconstruct a detached household's kitchen state from `pending.local` when present,
 * or by folding `records` via `mergePendingKitchenJournal`.
 */
export function reconstructDetachedHouseholdState(
	entry: DetachedHouseholdRecovery
): AppState | null {
	if (entry.pending && isValidAppState(entry.pending.local)) {
		return sanitizeKitchenState(entry.pending.local);
	}
	if (Array.isArray(entry.records) && entry.records.length > 0) {
		const validRecords = entry.records.filter(
			(record) => isValidAppState(record.base) && isValidAppState(record.local)
		);
		if (validRecords.length === 0) return null;
		const journalRecords: PendingJournalRecord[] = validRecords.map((record, index) => ({
			writerId: record.writerId || `detached-${entry.householdId}-${index + 1}`,
			pending: {
				...record,
				base: sanitizeKitchenState(record.base),
				local: sanitizeKitchenState(record.local)
			},
			keys: []
		}));
		const seed = sanitizeKitchenState(validRecords[0].base);
		return sanitizeKitchenState(mergePendingKitchenJournal(journalRecords, seed, 'local').state);
	}
	return null;
}

const KITCHEN_ARCHIVE_KEYS = new Set([
	'exportedAt',
	'source',
	'hasPendingChanges',
	'user',
	'state',
	'covers',
	'quarantined',
	'detachedHouseholds'
]);

const SERVER_EXPORT_KEYS = new Set(['exportedAt', 'user', 'state', 'covers']);

const WORST_CASE_IDENTITY_TOKEN = 'x'.repeat(100);
const utf8Encoder = new TextEncoder();
const VALIDATED_BACKUP_SNAPSHOTS = new WeakMap<AppState, string>();

function backupStateFingerprint(state: AppState): string | null {
	try {
		return JSON.stringify(state);
	} catch {
		return null;
	}
}

const STARTER_RECIPES_BY_ID: ReadonlyMap<string, Recipe> = new Map(
	createNewUserState().recipes.map((recipe) => [recipe.id, structuredClone(recipe)])
);
const STARTER_COMPARISON_STRINGS: ReadonlyMap<string, string> = new Map(
	Array.from(STARTER_RECIPES_BY_ID.entries(), ([id, recipe]) => [
		id,
		JSON.stringify({ ...recipe, rating: undefined })
	])
);

function measureUtf8Bytes(value: string): number {
	return utf8Encoder.encode(value).byteLength;
}

export function measureStateSyncPayloadBytes(state: AppState): number {
	return measureUtf8Bytes(
		JSON.stringify({
			state,
			expectedUserId: WORST_CASE_IDENTITY_TOKEN,
			expectedHouseholdId: WORST_CASE_IDENTITY_TOKEN
		})
	);
}

function isExportSource(value: unknown): value is KitchenExportSource {
	return value === 'guest' || value === 'offline' || value === 'account';
}

function validateStateBoundsAndSchema(
	rawState: unknown,
	context: 'backup' | 'merge'
):
	| { ok: true; state: AppState }
	| { ok: false; reason: 'oversized' | 'invalid-state'; error: string } {
	if (!isRecordObject(rawState)) {
		return {
			ok: false,
			reason: 'invalid-state',
			error: 'This backup is missing a valid kitchen state payload.'
		};
	}

	const prefix =
		context === 'merge' ? 'Merging this backup would result in' : 'This backup contains';
	if (Array.isArray(rawState.recipes) && rawState.recipes.length > MAX_RECIPES) {
		return {
			ok: false,
			reason: 'oversized',
			error: `${prefix} ${rawState.recipes.length.toLocaleString('en-US')} recipes, exceeding the ${MAX_RECIPES}-recipe limit.`
		};
	}
	if (Array.isArray(rawState.pantry) && rawState.pantry.length > MAX_COLLECTION_ITEMS) {
		return {
			ok: false,
			reason: 'oversized',
			error: `${prefix} ${rawState.pantry.length.toLocaleString('en-US')} pantry items, exceeding the 1,000-item pantry limit.`
		};
	}
	if (Array.isArray(rawState.meals) && rawState.meals.length > MAX_COLLECTION_ITEMS) {
		return {
			ok: false,
			reason: 'oversized',
			error: `${prefix} ${rawState.meals.length.toLocaleString('en-US')} planned meals, exceeding the 1,000-meal limit.`
		};
	}
	if (Array.isArray(rawState.shopping) && rawState.shopping.length > MAX_COLLECTION_ITEMS) {
		return {
			ok: false,
			reason: 'oversized',
			error: `${prefix} ${rawState.shopping.length.toLocaleString('en-US')} shopping items, exceeding the 1,000-item shopping limit.`
		};
	}
	if (Array.isArray(rawState.menus) && rawState.menus.length > MAX_MENUS) {
		return {
			ok: false,
			reason: 'oversized',
			error: `${prefix} ${rawState.menus.length.toLocaleString('en-US')} saved menus, exceeding the ${MAX_MENUS}-menu limit.`
		};
	}
	if (
		isRecordObject(rawState.preferences) &&
		typeof rawState.preferences.allergies === 'string' &&
		rawState.preferences.allergies.length > MAX_ALLERGIES_LENGTH
	) {
		return {
			ok: false,
			reason: 'oversized',
			error:
				'This backup exceeds the 2,000-character allergies limit and cannot be imported without truncation.'
		};
	}

	const parsed = appStateSchema.safeParse(rawState);
	if (!parsed.success) {
		const duplicateIssue = parsed.error.issues.find((issue) =>
			issue.message.startsWith('Duplicate ')
		);
		if (duplicateIssue) {
			return {
				ok: false,
				reason: 'invalid-state',
				error: `This backup contains duplicate item IDs (${duplicateIssue.message}) and cannot be imported safely.`
			};
		}
		return {
			ok: false,
			reason: 'invalid-state',
			error:
				context === 'merge'
					? 'Merging this backup produced invalid kitchen records and was cancelled.'
					: 'This backup contains invalid or out-of-range kitchen records and cannot be imported.'
		};
	}

	if (measureStateSyncPayloadBytes(parsed.data) > MAX_STATE_PAYLOAD_BYTES) {
		return {
			ok: false,
			reason: 'oversized',
			error:
				context === 'merge'
					? 'Merging this backup would exceed the 1 MB kitchen sync limit.'
					: 'This backup exceeds the 1 MB kitchen sync limit.'
		};
	}

	return {
		ok: true,
		state: sanitizeKitchenState(parsed.data)
	};
}

/**
 * Parse and validate a first-party Flavorithm backup JSON file (`flavorithm-kitchen.json`
 * or `flavorithm-data.json`), validating only the primary `state` payload against
 * collection bounds, schema invariants, and `/api/state` byte limits without slicing or truncating.
 */
export function parseKitchenBackupJson(rawJson: string): ParsedKitchenBackup {
	if (typeof rawJson !== 'string' || !rawJson.trim()) {
		return {
			ok: false,
			reason: 'invalid-json',
			error:
				'Select a non-empty Flavorithm JSON backup file (flavorithm-kitchen.json or flavorithm-data.json).'
		};
	}
	if (measureUtf8Bytes(rawJson) > MAX_BACKUP_FILE_BYTES) {
		return {
			ok: false,
			reason: 'oversized',
			error: 'This backup file is too large to import (maximum 75 MB archive, 1 MB kitchen state).'
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return {
			ok: false,
			reason: 'invalid-json',
			error:
				'Could not read JSON backup. Only Flavorithm .json backup archives (flavorithm-kitchen.json or flavorithm-data.json) are supported.'
		};
	}

	if (!isRecordObject(parsed)) {
		return {
			ok: false,
			reason: 'unsupported-format',
			error:
				'Unsupported backup format. Import a Flavorithm flavorithm-kitchen.json or flavorithm-data.json archive.'
		};
	}

	const keys = Object.keys(parsed);
	const hasSource = parsed.source !== undefined;
	const hasPendingFlag = parsed.hasPendingChanges !== undefined;
	const hasRecoveryArrays =
		parsed.quarantined !== undefined || parsed.detachedHouseholds !== undefined;

	let format: KitchenBackupFormat;
	if (hasSource || hasPendingFlag || hasRecoveryArrays) {
		const validArchiveEnvelope =
			keys.every((key) => KITCHEN_ARCHIVE_KEYS.has(key)) &&
			typeof parsed.exportedAt === 'string' &&
			parsed.exportedAt.trim().length > 0 &&
			isExportSource(parsed.source) &&
			typeof parsed.hasPendingChanges === 'boolean' &&
			'state' in parsed &&
			(parsed.user === undefined || parsed.user === null || isRecordObject(parsed.user)) &&
			(parsed.covers === undefined || isRecordObject(parsed.covers)) &&
			(parsed.quarantined === undefined || Array.isArray(parsed.quarantined)) &&
			(parsed.detachedHouseholds === undefined || Array.isArray(parsed.detachedHouseholds));
		if (!validArchiveEnvelope) {
			return {
				ok: false,
				reason: 'unsupported-format',
				error:
					'Unsupported backup format. Import a Flavorithm flavorithm-kitchen.json or flavorithm-data.json archive.'
			};
		}
		format = 'kitchen-archive';
	} else {
		const validServerEnvelope =
			keys.length > 0 &&
			keys.every((key) => SERVER_EXPORT_KEYS.has(key)) &&
			typeof parsed.exportedAt === 'string' &&
			parsed.exportedAt.trim().length > 0 &&
			'state' in parsed &&
			(parsed.user === undefined || parsed.user === null || isRecordObject(parsed.user)) &&
			(parsed.covers === undefined || isRecordObject(parsed.covers));
		if (!validServerEnvelope) {
			return {
				ok: false,
				reason: 'unsupported-format',
				error:
					'Unsupported backup format. Import a Flavorithm flavorithm-kitchen.json or flavorithm-data.json archive.'
			};
		}
		format = 'server-export';
	}

	const stateValidation = validateStateBoundsAndSchema(parsed.state, 'backup');
	if (!stateValidation.ok) {
		return stateValidation;
	}

	const validatedCovers: Record<string, string> = {};
	if (parsed.covers !== undefined) {
		for (const [coverId, value] of Object.entries(parsed.covers as Record<string, unknown>)) {
			if (!isValidCoverId(coverId) || typeof value !== 'string' || !isValidCoverBase64(value)) {
				return {
					ok: false,
					reason: 'invalid-state',
					error:
						'This backup contains invalid recipe cover photo data and cannot be imported safely.'
				};
			}
			validatedCovers[coverId] = value;
		}
	}

	const exportedAt = (parsed.exportedAt as string).trim();
	const user = sanitizeExportUser(parsed.user as User | null | undefined);
	const quarantined =
		format === 'kitchen-archive' ? sanitizeParsedQuarantinedEntries(parsed.quarantined) : [];
	const detachedHouseholds =
		format === 'kitchen-archive' ? sanitizeParsedDetachedHouseholds(parsed.detachedHouseholds) : [];
	const fingerprint = backupStateFingerprint(stateValidation.state);
	if (fingerprint !== null) VALIDATED_BACKUP_SNAPSHOTS.set(stateValidation.state, fingerprint);
	return {
		ok: true,
		format,
		exportedAt,
		...(format === 'kitchen-archive'
			? {
					source: parsed.source as KitchenExportSource,
					hasPendingChanges: parsed.hasPendingChanges as boolean
				}
			: {}),
		...(user ? { user } : {}),
		state: stateValidation.state,
		...(quarantined.length ? { quarantined } : {}),
		...(detachedHouseholds.length ? { detachedHouseholds } : {}),
		...(Object.keys(validatedCovers).length > 0 ? { covers: validatedCovers } : {})
	};
}

function pluralizeCount(count: number, singular: string, plural = `${singular}s`): string {
	return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;
}

export type BackupImportItemCounts = {
	recipes: number;
	pantry: number;
	meals: number;
	shopping: number;
	menus: number;
};

function formatCountList(parts: string[]): string {
	if (parts.length <= 1) return parts[0] ?? '';
	if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
	return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

export function countReferencedBackupCovers(
	state: Pick<AppState, 'recipes'>,
	covers?: Record<string, string>
): number {
	if (!covers) return 0;
	let count = 0;
	for (const id of collectReferencedCoverIds(state)) {
		if (typeof covers[id] === 'string' && covers[id].length > 0) {
			count += 1;
		}
	}
	return count;
}

export type BackupReplacePreview = {
	primaryCounts: BackupImportItemCounts & { covers: number };
	detachedCounts: BackupImportItemCounts & { covers: number };
	detachedHouseholdCount: number;
	hasDetachedItems: boolean;
	exportedDate: string | null;
	primarySummary: string;
	detachedSummary: string | null;
};

export function buildBackupReplacePreview(
	backup: Pick<
		Extract<ParsedKitchenBackup, { ok: true }>,
		'state' | 'covers' | 'exportedAt' | 'detachedHouseholds'
	>,
	now = new Date()
): BackupReplacePreview {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const coverCount = countReferencedBackupCovers(backup.state, backup.covers);
	const primaryCounts: BackupImportItemCounts & { covers: number } = {
		recipes: backup.state.recipes.length,
		covers: coverCount,
		pantry: backup.state.pantry.length,
		meals: backup.state.meals.length,
		shopping: backup.state.shopping.length,
		menus: backup.state.menus?.length ?? 0
	};
	const parts = [pluralizeCount(primaryCounts.recipes, 'recipe')];
	if (coverCount > 0) {
		parts.push(pluralizeCount(coverCount, 'cover photo'));
	}
	parts.push(pluralizeCount(primaryCounts.pantry, 'pantry item'));
	parts.push(pluralizeCount(primaryCounts.meals, 'planned meal'));
	if (primaryCounts.shopping > 0) {
		parts.push(pluralizeCount(primaryCounts.shopping, 'shopping item'));
	}
	if (primaryCounts.menus > 0) {
		parts.push(pluralizeCount(primaryCounts.menus, 'saved menu'));
	}
	const list = formatCountList(parts);
	let exportedDate: string | null = null;
	let exportedSuffix = '';
	const parsedDate = Date.parse(backup.exportedAt);
	if (Number.isFinite(parsedDate)) {
		exportedDate = new Intl.DateTimeFormat('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			timeZone: 'UTC'
		}).format(new Date(parsedDate));
		exportedSuffix = ` (exported ${exportedDate})`;
	}
	const primarySummary = `Archive contents: ${list}${exportedSuffix}.`;
	const detachedHouseholds = backup.detachedHouseholds;
	const folded = foldDetachedHouseholdsIntoState(backup.state, detachedHouseholds, safeNow);
	const detachedCoverIds = new Set<string>();
	for (const entry of detachedHouseholds ?? []) {
		const state = reconstructDetachedHouseholdState(entry);
		if (!state) continue;
		for (const id of collectReferencedCoverIds(state)) {
			if (typeof backup.covers?.[id] === 'string' && backup.covers[id].length > 0) {
				detachedCoverIds.add(id);
			}
		}
	}
	const detachedCounts = { ...folded.recoveredCounts, covers: detachedCoverIds.size };
	const detachedParts: string[] = [];
	if (detachedCounts.recipes > 0) {
		detachedParts.push(pluralizeCount(detachedCounts.recipes, 'recipe'));
	}
	if (detachedCounts.pantry > 0) {
		detachedParts.push(pluralizeCount(detachedCounts.pantry, 'pantry item'));
	}
	if (detachedCounts.meals > 0) {
		detachedParts.push(pluralizeCount(detachedCounts.meals, 'planned meal'));
	}
	if (detachedCounts.shopping > 0) {
		detachedParts.push(pluralizeCount(detachedCounts.shopping, 'shopping item'));
	}
	if (detachedCounts.menus > 0) {
		detachedParts.push(pluralizeCount(detachedCounts.menus, 'saved menu'));
	}
	if (detachedCounts.covers > 0) {
		detachedParts.push(pluralizeCount(detachedCounts.covers, 'cover photo'));
	}
	const hasDetachedItems = detachedParts.length > 0;
	const detachedSummary = hasDetachedItems
		? `Also folds in ${formatCountList(detachedParts)} from previous household recovery data.`
		: null;
	return {
		primaryCounts,
		detachedCounts,
		detachedHouseholdCount: detachedHouseholds?.length ?? 0,
		hasDetachedItems,
		exportedDate,
		primarySummary,
		detachedSummary
	};
}

export function formatBackupReplacePreview(
	backup: Pick<Extract<ParsedKitchenBackup, { ok: true }>, 'state' | 'covers' | 'exportedAt'>
): string {
	return buildBackupReplacePreview(backup).primarySummary;
}

export function formatBackupImportSummary(
	mode: KitchenBackupImportMode,
	backupState: Pick<AppState, 'recipes' | 'pantry' | 'meals' | 'shopping' | 'menus'>,
	filename = KITCHEN_EXPORT_FILENAME,
	recoveredDetached?: Partial<BackupImportItemCounts>
): string {
	const safeFilename = filename.trim() || KITCHEN_EXPORT_FILENAME;
	const parts = [
		pluralizeCount(backupState.recipes.length, 'recipe'),
		pluralizeCount(backupState.pantry.length, 'pantry item'),
		pluralizeCount(backupState.meals.length, 'planned meal')
	];
	if (backupState.shopping.length > 0) {
		parts.push(pluralizeCount(backupState.shopping.length, 'shopping item'));
	}
	if ((backupState.menus?.length ?? 0) > 0) {
		parts.push(pluralizeCount(backupState.menus!.length, 'saved menu'));
	}
	const list = formatCountList(parts);
	const baseSummary =
		mode === 'merge'
			? `Merged ${list} from ${safeFilename}.`
			: `Replaced kitchen with ${list} from ${safeFilename}.`;
	const detachedParts: string[] = [];
	if ((recoveredDetached?.recipes ?? 0) > 0) {
		detachedParts.push(pluralizeCount(recoveredDetached!.recipes!, 'recipe'));
	}
	if ((recoveredDetached?.pantry ?? 0) > 0) {
		detachedParts.push(pluralizeCount(recoveredDetached!.pantry!, 'pantry item'));
	}
	if ((recoveredDetached?.meals ?? 0) > 0) {
		detachedParts.push(pluralizeCount(recoveredDetached!.meals!, 'planned meal'));
	}
	if ((recoveredDetached?.shopping ?? 0) > 0) {
		detachedParts.push(pluralizeCount(recoveredDetached!.shopping!, 'shopping item'));
	}
	if ((recoveredDetached?.menus ?? 0) > 0) {
		detachedParts.push(pluralizeCount(recoveredDetached!.menus!, 'saved menu'));
	}
	if (detachedParts.length === 0) {
		return baseSummary;
	}
	return `${baseSummary} Recovered ${formatCountList(detachedParts)} from detached household data.`;
}

function refreshExistingShoppingScopes(state: AppState, now: Date): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const mealScopes = activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow });
	if (mealScopes.length === 0) {
		mealScopes.push(...pantryAffectedMealPlanScopes(state.shopping, state.meals));
	}
	let next = mealScopes.length > 0 ? refreshMealPlanScopes(state, mealScopes, safeNow) : state;
	const recipeScopeIds = activeRecipeScopeIds(next.shopping, next.recipes);
	for (const recipeId of recipeScopeIds) {
		next = refreshRecipeShopping(next, recipeId, safeNow, { force: true });
	}
	return next;
}

function mergeBackupIntoLiveKitchenDetailed(
	currentState: AppState,
	backupState: AppState,
	options?: {
		now?: Date;
		refreshScopes?: boolean;
		sanitizeCurrent?: boolean;
		sanitizeBackup?: boolean;
	}
): { state: AppState; addedCounts: BackupImportItemCounts } {
	const live: AppState =
		options?.sanitizeCurrent === false
			? {
					...currentState,
					recipes: [...currentState.recipes],
					pantry: currentState.pantry.map((item) => ({ ...item })),
					meals: [...currentState.meals],
					shopping: [...currentState.shopping]
				}
			: sanitizeKitchenState(currentState);
	const backup =
		options?.sanitizeBackup === false ? backupState : sanitizeKitchenState(backupState);

	const addedCounts: BackupImportItemCounts = {
		recipes: 0,
		pantry: 0,
		meals: 0,
		shopping: 0,
		menus: 0
	};

	const recipes = live.recipes;
	const recipeIds = new Set(recipes.map((recipe) => recipe.id));
	for (const recipe of backup.recipes) {
		if (recipeIds.has(recipe.id)) continue;
		recipes.push(recipe);
		recipeIds.add(recipe.id);
		addedCounts.recipes += 1;
	}

	const pantry = live.pantry;
	const pantryIds = new Set(pantry.map((item) => item.id));
	const pantryIndex = createPantryMergeIndex(pantry);
	for (const item of backup.pantry) {
		if (pantryIds.has(item.id)) continue;
		const canConsolidate = !item.sample && !item.expires?.trim();
		if (canConsolidate) {
			const destination = pantryIndex.find(item.name, item.unit);
			if (destination) {
				const converted = convertCompatibleQuantity(item.quantity, item.unit, destination.unit);
				if (converted !== undefined) {
					if (converted > 0) {
						const baseline = Number.isFinite(destination.quantity)
							? Math.max(0, destination.quantity)
							: 0;
						const nextQty = Math.min(1_000_000, roundPantryQuantity(baseline + converted));
						destination.quantity = nextQty;
						if (
							destination.restockQuantity !== undefined &&
							nextQty > destination.restockQuantity
						) {
							destination.restockQuantity = nextQty;
						}
					}
					if (!destination.category?.trim() && item.category?.trim()) {
						destination.category = item.category;
					}
					if (!destination.location?.trim() && item.location?.trim()) {
						destination.location = item.location;
					}
					if (item.minQuantity !== undefined) {
						const convertedMin = convertCompatibleQuantity(
							item.minQuantity,
							item.unit,
							destination.unit
						);
						if (convertedMin !== undefined && Number.isFinite(convertedMin) && convertedMin > 0) {
							const clampedMin = Math.min(1_000_000, roundPantryQuantity(convertedMin));
							if (
								clampedMin > 0 &&
								(destination.minQuantity === undefined || clampedMin > destination.minQuantity)
							) {
								destination.minQuantity = clampedMin;
							}
						}
					}
					addedCounts.pantry += 1;
					continue;
				}
			}
		}
		pantry.push(item);
		pantryIndex.add(item);
		pantryIds.add(item.id);
		addedCounts.pantry += 1;
	}

	const meals = live.meals;
	const mealIds = new Set(meals.map((meal) => meal.id));
	for (const meal of backup.meals) {
		if (mealIds.has(meal.id)) continue;
		if (meal.recipeId && !recipeIds.has(meal.recipeId)) continue;
		meals.push(meal);
		mealIds.add(meal.id);
		addedCounts.meals += 1;
	}

	const shopping = live.shopping;
	const shoppingIds = new Set(shopping.map((item) => item.id));
	const isDismissed = createShoppingDismissalMatcher(live.dismissedShopping);
	for (const item of backup.shopping) {
		if (shoppingIds.has(item.id)) continue;
		if (isDismissed(item)) continue;
		shopping.push(item);
		shoppingIds.add(item.id);
		addedCounts.shopping += 1;
	}

	const menus = [...(live.menus ?? [])];
	const menuIds = new Set(menus.map((menu) => menu.id));
	for (const menu of backup.menus ?? []) {
		if (menuIds.has(menu.id)) continue;
		menus.push(menu);
		menuIds.add(menu.id);
		addedCounts.menus += 1;
	}

	let merged: AppState = {
		pantry,
		recipes,
		meals,
		shopping,
		...(live.dismissedShopping ? { dismissedShopping: live.dismissedShopping } : {}),
		...(menus.length > 0 ? { menus } : {}),
		preferences: live.preferences
	};
	if (options?.refreshScopes !== false) {
		merged = refreshExistingShoppingScopes(merged, options?.now ?? new Date());
	}
	return { state: merged, addedCounts };
}

/**
 * Additively merge a backup kitchen into a live kitchen while keeping live records authoritative
 * on shared IDs, consolidating compatible non-expiring pantry lots, skipping dismissed shopping
 * rows, avoiding historical deduction replays, and refreshing only existing shopping scopes.
 */
export function mergeBackupIntoLiveKitchen(
	currentState: AppState,
	backupState: AppState,
	options?: { now?: Date; refreshScopes?: boolean }
): AppState {
	return mergeBackupIntoLiveKitchenDetailed(currentState, backupState, options).state;
}

/**
 * Determine whether a kitchen currently holds user or starter data that requires confirmation
 * before a full `Replace from backup` overwrite.
 */
export function isPopulatedKitchenState(state: AppState): boolean {
	if (state.pantry.length > 0 || state.meals.length > 0 || state.shopping.length > 0) {
		return true;
	}
	if (state.dismissedShopping && Object.keys(state.dismissedShopping).length > 0) {
		return true;
	}
	if ((state.menus?.length ?? 0) > 0) {
		return true;
	}
	for (const recipe of state.recipes) {
		if (recipe.saved) return true;
		const expectedJson = STARTER_COMPARISON_STRINGS.get(recipe.id);
		if (!expectedJson) return true;
		if (JSON.stringify({ ...recipe, rating: undefined }) !== expectedJson) return true;
	}
	return false;
}

function foldDetachedHouseholdsIntoState(
	baseState: AppState,
	detachedHouseholds: readonly DetachedHouseholdRecovery[] | undefined,
	now: Date
): { state: AppState; recoveredCounts: BackupImportItemCounts } {
	const recoveredCounts: BackupImportItemCounts = {
		recipes: 0,
		pantry: 0,
		meals: 0,
		shopping: 0,
		menus: 0
	};
	if (!detachedHouseholds || detachedHouseholds.length === 0) {
		return { state: baseState, recoveredCounts };
	}
	const ordered = [...detachedHouseholds].sort(
		(a, b) => b.detachedAt - a.detachedAt || a.householdId.localeCompare(b.householdId)
	);
	let current = baseState;
	for (const entry of ordered) {
		const detachedState = reconstructDetachedHouseholdState(entry);
		if (!detachedState) continue;
		const folded = mergeBackupIntoLiveKitchenDetailed(current, detachedState, {
			now,
			refreshScopes: false,
			sanitizeCurrent: false,
			sanitizeBackup: false
		});
		current = folded.state;
		recoveredCounts.recipes += folded.addedCounts.recipes;
		recoveredCounts.pantry += folded.addedCounts.pantry;
		recoveredCounts.meals += folded.addedCounts.meals;
		recoveredCounts.shopping += folded.addedCounts.shopping;
		recoveredCounts.menus += folded.addedCounts.menus;
	}
	return { state: current, recoveredCounts };
}

/**
 * Prepare a validated merged or replacement kitchen state from a parsed backup state.
 * In `merge` mode, distinct existing items stay intact and active personal `preferences`
 * remain unchanged.
 */
export function prepareKitchenBackupImport(options: {
	mode: KitchenBackupImportMode;
	currentState: AppState;
	backupState: AppState;
	detachedHouseholds?: DetachedHouseholdRecovery[];
	filename?: string;
	now?: Date;
}): PreparedKitchenBackupImport {
	const { mode, currentState, backupState, detachedHouseholds, filename } = options;
	const safeNow = options.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
	const backupFingerprint = backupStateFingerprint(backupState);
	const validatedBackup =
		backupFingerprint !== null && VALIDATED_BACKUP_SNAPSHOTS.get(backupState) === backupFingerprint
			? { ok: true as const, state: backupState }
			: validateStateBoundsAndSchema(backupState, 'backup');
	if (!validatedBackup.ok) return validatedBackup;

	if (mode === 'replace') {
		if (!detachedHouseholds?.length) {
			return {
				ok: true,
				mode: 'replace',
				state: validatedBackup.state,
				summary: formatBackupImportSummary('replace', validatedBackup.state, filename)
			};
		}
		const folded = foldDetachedHouseholdsIntoState(
			validatedBackup.state,
			detachedHouseholds,
			safeNow
		);
		const refreshed = refreshExistingShoppingScopes(folded.state, safeNow);
		const combinedValidation = validateStateBoundsAndSchema(refreshed, 'merge');
		if (!combinedValidation.ok) return combinedValidation;
		return {
			ok: true,
			mode: 'replace',
			state: combinedValidation.state,
			summary: formatBackupImportSummary(
				'replace',
				validatedBackup.state,
				filename,
				folded.recoveredCounts
			)
		};
	}

	const preservedPreferences = structuredClone(currentState.preferences);
	const mergedPrimary = mergeBackupIntoLiveKitchenDetailed(currentState, validatedBackup.state, {
		now: safeNow,
		refreshScopes: false,
		sanitizeCurrent: !isSanitizedKitchenState(currentState),
		sanitizeBackup: false
	}).state;
	const folded = foldDetachedHouseholdsIntoState(mergedPrimary, detachedHouseholds, safeNow);
	const refreshed = refreshExistingShoppingScopes(folded.state, safeNow);
	const mergedCandidate: AppState = {
		...refreshed,
		preferences: preservedPreferences
	};

	const validated = validateStateBoundsAndSchema(mergedCandidate, 'merge');
	if (!validated.ok) {
		return validated;
	}

	const mergedState: AppState = {
		...validated.state,
		preferences: preservedPreferences
	};
	return {
		ok: true,
		mode: 'merge',
		state: mergedState,
		summary: formatBackupImportSummary(
			'merge',
			validatedBackup.state,
			filename,
			folded.recoveredCounts
		)
	};
}

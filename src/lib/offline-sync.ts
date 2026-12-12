import { createNewUserState } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { reconcileMergedRecipeDurations, reconcileMergedStepSections } from '#lib/recipe-draft.ts';
import {
	clampLeftoverServings,
	convertCompatibleQuantity,
	creditPantryDeductions,
	dismissedKeysForScope,
	mealPlanScopesOverlap,
	parseMealPlanScope,
	reconcileShoppingList,
	refreshMealPlanScope,
	refreshMealPlanScopes,
	scopeCoversDate,
	weekStartForDate,
	type MealPlanScope
} from '#lib/kitchen-workflows.ts';
import {
	isKitchenState,
	isKitchenStateShape,
	isKitchenValidationSpied,
	isStrictlyNormalizedKitchenState,
	MAX_MENUS,
	validatedImmutableRecipes
} from '#lib/state-schema.ts';
import { normalizeRecipeTagLabel, normalizeRecipeTagMatchKey } from '#lib/recipe-draft.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	PantryDeduction,
	ShoppingItem,
	User
} from '#lib/types.ts';

export { isKitchenState, isKitchenStateShape };

export type SyncConflict = { path: string; local: unknown; remote: unknown };
export type FoldedJournalRef = {
	writerId: string;
	writeId?: string;
	updatedAt: number;
	createdAt?: number;
};
export type PendingKitchen = {
	userId: string;
	householdId: string;
	base: AppState;
	local: AppState;
	etag: string | null;
	updatedAt: number;
	/** A per-tab/controller journal slot; absent on older pending snapshots. */
	writerId?: string;
	/** Stable ordering for deltas that were staged in sequence across tabs. */
	createdAt?: number;
	/** Distinguishes a newer write from an acknowledged snapshot in the same writer slot. */
	writeId?: string;
	/** Exact ancestor journal versions already folded into this compacted snapshot. */
	foldedFrom?: FoldedJournalRef[];
};
type StorageLike = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
	key?(index: number): string | null;
	readonly length?: number;
};
const key = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-pending:${user.id}:${user.householdId}`;
const confirmedStorageKey = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-confirmed:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`;
const syncLineageStorageKey = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-sync-lineage:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`;
const journalPrefix = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`;
const quarantinePrefix = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-quarantined-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`;
const detachedRecoveryPrefix = (userId: string) =>
	`flavorithm-detached-recovery:v1:${encodeURIComponent(userId)}:`;
const detachedRecoveryKey = (user: Pick<User, 'id' | 'householdId'>) =>
	`${detachedRecoveryPrefix(user.id)}${encodeURIComponent(user.householdId)}`;
const detachedRecoveryIndexKey = (userId: string) =>
	`flavorithm-detached-recovery-index:v1:${encodeURIComponent(userId)}:list`;
export const COVER_UPLOAD_QUEUE_PREFIX = 'flavorithm-cover-upload-queue:v1:';
export const coverUploadQueueStorageKey = (user: Pick<User, 'id' | 'householdId'>) =>
	`${COVER_UPLOAD_QUEUE_PREFIX}${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`;
const COVER_QUEUE_ID_PATTERN = /^[a-f0-9]{64}$/;
const MAX_COVER_QUEUE_ERROR_LENGTH = 500;
export const MAX_PENDING_JOURNAL_ENTRIES = 64;
export const MAX_QUARANTINED_JOURNAL_ENTRIES = 8;

export type CoverUploadQueue = {
	ids: string[];
	failedIds: string[];
	missingIds: string[];
	error: string;
	updatedAt: number;
};

function sanitizeCoverQueueIds(values: unknown): string[] {
	if (!Array.isArray(values)) return [];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of values) {
		if (typeof entry !== 'string' || !COVER_QUEUE_ID_PATTERN.test(entry) || seen.has(entry)) {
			continue;
		}
		seen.add(entry);
		result.push(entry);
	}
	return result;
}

function emptyCoverUploadQueue(): CoverUploadQueue {
	return { ids: [], failedIds: [], missingIds: [], error: '', updatedAt: 0 };
}

function normalizeCoverUploadQueue(candidate: Partial<CoverUploadQueue>): CoverUploadQueue {
	const ids = sanitizeCoverQueueIds(candidate.ids);
	const idSet = new Set(ids);
	const failedIds = sanitizeCoverQueueIds(candidate.failedIds).filter((id) => idSet.has(id));
	const missingIds = sanitizeCoverQueueIds(candidate.missingIds).filter((id) => idSet.has(id));
	for (const id of missingIds) {
		if (!failedIds.includes(id)) failedIds.push(id);
	}
	const rawError = typeof candidate.error === 'string' ? candidate.error.trim() : '';
	const error =
		failedIds.length > 0 || missingIds.length > 0
			? rawError.slice(0, MAX_COVER_QUEUE_ERROR_LENGTH)
			: '';
	const updatedAt =
		typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
			? candidate.updatedAt
			: 0;
	return { ids, failedIds, missingIds, error, updatedAt };
}

export function readCoverUploadQueue(
	storage: Pick<StorageLike, 'getItem'> | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined
): CoverUploadQueue {
	if (!storage || !user?.id || !user?.householdId) return emptyCoverUploadQueue();
	try {
		const raw = storage.getItem(coverUploadQueueStorageKey(user));
		if (!raw) return emptyCoverUploadQueue();
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return emptyCoverUploadQueue();
		}
		return normalizeCoverUploadQueue(parsed as Partial<CoverUploadQueue>);
	} catch {
		return emptyCoverUploadQueue();
	}
}

export function writeCoverUploadQueue(
	storage: Pick<StorageLike, 'setItem' | 'removeItem'> | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined,
	queue: Partial<CoverUploadQueue>
): CoverUploadQueue {
	const normalized = normalizeCoverUploadQueue(queue);
	if (!storage || !user?.id || !user?.householdId) return normalized;
	const storageKey = coverUploadQueueStorageKey(user);
	try {
		if (normalized.ids.length === 0) {
			storage.removeItem(storageKey);
		} else {
			storage.setItem(storageKey, JSON.stringify(normalized));
		}
	} catch {
		// Ignore quota or restricted storage errors.
	}
	return normalized;
}

export function enqueueCoverUploadIds(
	storage: Pick<StorageLike, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined,
	coverIds: Iterable<string>,
	now = Date.now()
): CoverUploadQueue {
	const current = readCoverUploadQueue(storage, user);
	const incoming = sanitizeCoverQueueIds(Array.from(coverIds));
	if (incoming.length === 0) return current;
	const incomingSet = new Set(incoming);
	const mergedIds = sanitizeCoverQueueIds([...current.ids, ...incoming]);
	const remainingFailed = current.failedIds.filter((id) => !incomingSet.has(id));
	const remainingMissing = current.missingIds.filter((id) => !incomingSet.has(id));
	return writeCoverUploadQueue(storage, user, {
		ids: mergedIds,
		failedIds: remainingFailed,
		missingIds: remainingMissing,
		error: remainingFailed.length > 0 || remainingMissing.length > 0 ? current.error : '',
		updatedAt: now
	});
}

export function removeCoverUploadIds(
	storage: Pick<StorageLike, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined,
	coverIds: Iterable<string>,
	now = Date.now()
): CoverUploadQueue {
	const current = readCoverUploadQueue(storage, user);
	const removeSet = new Set(sanitizeCoverQueueIds(Array.from(coverIds)));
	if (removeSet.size === 0 || current.ids.length === 0) return current;
	const ids = current.ids.filter((id) => !removeSet.has(id));
	const failedIds = current.failedIds.filter((id) => !removeSet.has(id));
	const missingIds = current.missingIds.filter((id) => !removeSet.has(id));
	return writeCoverUploadQueue(storage, user, {
		ids,
		failedIds,
		missingIds,
		error: failedIds.length > 0 || missingIds.length > 0 ? current.error : '',
		updatedAt: ids.length > 0 ? now : 0
	});
}

export function recordCoverUploadFailure(
	storage: Pick<StorageLike, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined,
	options: {
		failedIds: Iterable<string>;
		missingIds?: Iterable<string>;
		error: string;
		now?: number;
	}
): CoverUploadQueue {
	const current = readCoverUploadQueue(storage, user);
	const nextFailed = sanitizeCoverQueueIds(Array.from(options.failedIds));
	const nextMissing = sanitizeCoverQueueIds(Array.from(options.missingIds ?? []));
	const ids = sanitizeCoverQueueIds([...current.ids, ...nextFailed, ...nextMissing]);
	const failedIds = sanitizeCoverQueueIds([...current.failedIds, ...nextFailed, ...nextMissing]);
	const missingIds = sanitizeCoverQueueIds([...current.missingIds, ...nextMissing]);
	return writeCoverUploadQueue(storage, user, {
		ids,
		failedIds,
		missingIds,
		error: options.error || current.error,
		updatedAt: options.now ?? Date.now()
	});
}

export function pruneUnreferencedCoverUploadQueue(
	storage: Pick<StorageLike, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined,
	referencedIds: Iterable<string>,
	now = Date.now()
): CoverUploadQueue {
	const current = readCoverUploadQueue(storage, user);
	if (current.ids.length === 0) return current;
	const referencedSet = new Set(sanitizeCoverQueueIds(Array.from(referencedIds)));
	const ids = current.ids.filter((id) => referencedSet.has(id));
	if (ids.length === current.ids.length) return current;
	const idSet = new Set(ids);
	const failedIds = current.failedIds.filter((id) => idSet.has(id));
	const missingIds = current.missingIds.filter((id) => idSet.has(id));
	return writeCoverUploadQueue(storage, user, {
		ids,
		failedIds,
		missingIds,
		error: failedIds.length > 0 || missingIds.length > 0 ? current.error : '',
		updatedAt: ids.length > 0 ? now : 0
	});
}

export function listAllQueuedCoverIds(
	storage: Pick<StorageLike, 'getItem' | 'key' | 'length'> | null | undefined
): Set<string> {
	const protectedIds = new Set<string>();
	if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') {
		return protectedIds;
	}
	try {
		for (let index = 0; index < storage.length; index += 1) {
			const storageKey = storage.key(index);
			if (!storageKey || !storageKey.startsWith(COVER_UPLOAD_QUEUE_PREFIX)) continue;
			const raw = storage.getItem(storageKey);
			if (!raw) continue;
			try {
				const parsed = JSON.parse(raw);
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
				for (const id of sanitizeCoverQueueIds((parsed as Partial<CoverUploadQueue>).ids)) {
					protectedIds.add(id);
				}
			} catch {
				// Ignore malformed queue entries while scanning.
			}
		}
	} catch {
		// Best-effort enumeration in restricted environments.
	}
	return protectedIds;
}

/** Purge cached confirmed baselines, pending journals, quarantined entries, and cover upload queues for a household. */
export function purgeHouseholdStorage(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>
): void {
	for (const [raw, entry] of parsedPendingCache) {
		if (entry.pending.userId === user.id && entry.pending.householdId === user.householdId) {
			parsedPendingCache.delete(raw);
		}
	}
	const jPrefix = journalPrefix(user);
	const qPrefix = quarantinePrefix(user);
	const keysToRemove = new Set<string>([
		confirmedStorageKey(user),
		syncLineageStorageKey(user),
		coverUploadQueueStorageKey(user),
		key(user),
		`${qPrefix}legacy-main`
	]);
	try {
		if (typeof storage.length === 'number' && typeof storage.key === 'function') {
			for (let index = 0; index < storage.length; index += 1) {
				const storageKey = storage.key(index);
				if (storageKey && (storageKey.startsWith(jPrefix) || storageKey.startsWith(qPrefix))) {
					keysToRemove.add(storageKey);
				}
			}
		}
	} catch {
		// Best-effort enumeration; known fixed keys are still removed below.
	}
	for (const storageKey of keysToRemove) {
		try {
			storage.removeItem(storageKey);
		} catch {
			// Ignore blocked or read-only storage errors during cleanup.
		}
	}
}

export type PendingJournalRecord = {
	writerId: string;
	pending: PendingKitchen;
	/** Every durable copy of this writer's current snapshot, including the legacy mirror. */
	keys: Array<{ key: string; pending: PendingKitchen; raw?: string }>;
};
export type PendingJournalRead = { records: PendingJournalRecord[]; error: string };
export type QuarantinedJournalEntry = {
	key: string;
	slot: string;
	raw: string;
	parsed?: unknown;
};
export type DetachedHouseholdRecovery = {
	userId: string;
	householdId: string;
	detachedAt: number;
	pending?: PendingKitchen;
	records?: PendingKitchen[];
	quarantined: QuarantinedJournalEntry[];
};

function readDetachedIndex(storage: StorageLike, userId: string): string[] {
	try {
		const raw = storage.getItem(detachedRecoveryIndexKey(userId));
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
	} catch {
		return [];
	}
}

function writeDetachedIndex(storage: StorageLike, userId: string, householdIds: string[]): void {
	const unique = [...new Set(householdIds.filter((id) => typeof id === 'string' && id.length > 0))];
	try {
		if (!unique.length) {
			storage.removeItem(detachedRecoveryIndexKey(userId));
		} else {
			storage.setItem(detachedRecoveryIndexKey(userId), JSON.stringify(unique));
		}
	} catch {
		// Ignore storage errors on advisory index updates.
	}
}

function listDetachedRecoveryKeys(storage: StorageLike, userId: string): string[] {
	const prefix = detachedRecoveryPrefix(userId);
	const found = new Set<string>();
	try {
		if (typeof storage.length === 'number' && typeof storage.key === 'function') {
			for (let index = 0; index < storage.length; index += 1) {
				const storageKey = storage.key(index);
				if (storageKey?.startsWith(prefix)) found.add(storageKey);
			}
		}
	} catch {
		// Fall back to the per-user index below.
	}
	for (const householdId of readDetachedIndex(storage, userId)) {
		found.add(detachedRecoveryKey({ id: userId, householdId }));
	}
	return [...found].sort();
}

function parseQuarantinedEntry(value: unknown): QuarantinedJournalEntry | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const candidate = value as Partial<QuarantinedJournalEntry>;
	if (
		typeof candidate.key !== 'string' ||
		!candidate.key ||
		typeof candidate.slot !== 'string' ||
		!candidate.slot ||
		typeof candidate.raw !== 'string'
	) {
		return null;
	}
	return {
		key: candidate.key,
		slot: candidate.slot,
		raw: candidate.raw,
		...(Object.hasOwn(candidate, 'parsed') && candidate.parsed !== undefined
			? { parsed: cloneKitchenValue(candidate.parsed) }
			: {})
	};
}

function parseDetachedRecoveryRaw(
	raw: string,
	userId: string,
	expectedHouseholdId?: string
): DetachedHouseholdRecovery | null {
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
		const candidate = parsed as Partial<DetachedHouseholdRecovery>;
		if (
			candidate.userId !== userId ||
			typeof candidate.householdId !== 'string' ||
			!candidate.householdId ||
			(expectedHouseholdId !== undefined && candidate.householdId !== expectedHouseholdId)
		) {
			return null;
		}
		const owner = { id: userId, householdId: candidate.householdId };
		const pending =
			candidate.pending !== undefined ? parsePending(candidate.pending, owner) : undefined;
		const records = Array.isArray(candidate.records)
			? candidate.records
					.map((entry) => parsePending(entry, owner))
					.filter((entry): entry is PendingKitchen => entry !== null)
			: undefined;
		const quarantined = Array.isArray(candidate.quarantined)
			? candidate.quarantined
					.map(parseQuarantinedEntry)
					.filter((entry): entry is QuarantinedJournalEntry => entry !== null)
			: [];
		if (!pending && (!records || !records.length) && !quarantined.length) {
			return null;
		}
		const effectivePending =
			pending ??
			(records && records.length
				? {
						userId,
						householdId: candidate.householdId,
						base: cloneKitchenValue(records[0].base),
						local: cloneKitchenValue(
							mergePendingKitchenJournal(
								records.map((entry, idx) => ({
									writerId: entry.writerId || `detached-${idx + 1}`,
									pending: entry,
									keys: []
								})),
								records[0].base,
								'local'
							).state
						),
						etag: records[0].etag ?? null,
						updatedAt: Math.max(...records.map((entry) => entry.updatedAt))
					}
				: undefined);
		return {
			userId,
			householdId: candidate.householdId,
			detachedAt:
				typeof candidate.detachedAt === 'number' && Number.isFinite(candidate.detachedAt)
					? candidate.detachedAt
					: 0,
			...(effectivePending ? { pending: effectivePending } : {}),
			...(records?.length ? { records } : {}),
			quarantined
		};
	} catch {
		return null;
	}
}

/** Read identity-scoped detached recovery entries retained from previous households for `user.id`. */
export function readDetachedHouseholdRecovery(
	storage: StorageLike,
	user: Pick<User, 'id'>
): DetachedHouseholdRecovery[] {
	const prefix = detachedRecoveryPrefix(user.id);
	const entries: DetachedHouseholdRecovery[] = [];
	for (const storageKey of listDetachedRecoveryKeys(storage, user.id)) {
		let raw: string | null = null;
		try {
			raw = storage.getItem(storageKey);
		} catch {
			raw = null;
		}
		if (!raw) continue;
		const rawHousehold = storageKey.slice(prefix.length);
		let expectedHouseholdId: string | undefined;
		if (rawHousehold) {
			try {
				expectedHouseholdId = decodeURIComponent(rawHousehold);
			} catch {
				expectedHouseholdId = undefined;
			}
		}
		const parsed = parseDetachedRecoveryRaw(raw, user.id, expectedHouseholdId);
		if (parsed) entries.push(parsed);
	}
	return entries.sort(
		(a, b) => a.detachedAt - b.detachedAt || a.householdId.localeCompare(b.householdId)
	);
}

/**
 * Remove detached former-household recovery entries for `user.id` after backup or explicit discard.
 * When `expectedEntries` is provided, only entries whose `detachedAt` is `<=` the backed-up
 * timestamp are cleared so a newer concurrent detachment is retained.
 */
export function clearDetachedHouseholdRecovery(
	storage: StorageLike,
	user: Pick<User, 'id'>,
	householdIds?: readonly string[],
	expectedEntries?: readonly Pick<DetachedHouseholdRecovery, 'householdId' | 'detachedAt'>[]
): void {
	const prefix = detachedRecoveryPrefix(user.id);
	const targetSet = householdIds ? new Set(householdIds) : null;
	const expectedByHousehold = expectedEntries
		? new Map(expectedEntries.map((entry) => [entry.householdId, entry.detachedAt]))
		: null;
	const remainingHouseholds: string[] = [];
	for (const storageKey of listDetachedRecoveryKeys(storage, user.id)) {
		const rawHousehold = storageKey.slice(prefix.length);
		let householdId = rawHousehold;
		try {
			householdId = decodeURIComponent(rawHousehold);
		} catch {
			householdId = rawHousehold;
		}
		if (targetSet && !targetSet.has(householdId)) {
			try {
				if (storage.getItem(storageKey) !== null) remainingHouseholds.push(householdId);
			} catch {
				// Ignore unreadable storage entries.
			}
			continue;
		}
		if (expectedByHousehold && expectedByHousehold.has(householdId)) {
			try {
				const raw = storage.getItem(storageKey);
				const current = raw ? parseDetachedRecoveryRaw(raw, user.id, householdId) : null;
				const expectedAt = expectedByHousehold.get(householdId)!;
				if (current && current.detachedAt > expectedAt) {
					remainingHouseholds.push(householdId);
					continue;
				}
			} catch {
				// Proceed with removal below if unreadable.
			}
		}
		try {
			storage.removeItem(storageKey);
		} catch {
			// Ignore blocked or read-only storage errors during cleanup.
		}
	}
	writeDetachedIndex(storage, user.id, remainingHouseholds);
}

/**
 * Restore previously snapshotted detached household recovery entries for `user.id` into storage
 * without overwriting newer concurrent detachments for the same household.
 */
export function restoreDetachedHouseholdRecovery(
	storage: StorageLike,
	user: Pick<User, 'id'>,
	entries: readonly DetachedHouseholdRecovery[]
): DetachedHouseholdRecovery[] {
	const restored: DetachedHouseholdRecovery[] = [];
	const existingHouseholds = new Set(
		readDetachedHouseholdRecovery(storage, user).map((entry) => entry.householdId)
	);
	for (const entry of entries) {
		if (
			!entry ||
			entry.userId !== user.id ||
			typeof entry.householdId !== 'string' ||
			!entry.householdId
		) {
			continue;
		}
		if (
			!entry.pending &&
			(!entry.records || entry.records.length === 0) &&
			(!entry.quarantined || entry.quarantined.length === 0)
		) {
			continue;
		}
		const targetKey = detachedRecoveryKey({ id: user.id, householdId: entry.householdId });
		let existing: DetachedHouseholdRecovery | null = null;
		try {
			const raw = storage.getItem(targetKey);
			existing = raw ? parseDetachedRecoveryRaw(raw, user.id, entry.householdId) : null;
		} catch {
			existing = null;
		}
		if (existing && existing.detachedAt >= entry.detachedAt) {
			existingHouseholds.add(entry.householdId);
			continue;
		}
		const cloned = cloneKitchenValue(entry);
		try {
			storage.setItem(targetKey, JSON.stringify(cloned));
			existingHouseholds.add(entry.householdId);
			restored.push(cloned);
		} catch {
			// Ignore blocked or read-only storage errors during restore.
		}
	}
	if (restored.length > 0) {
		writeDetachedIndex(storage, user.id, [...existingHouseholds]);
	}
	return restored;
}

function readStoredConfirmedForDetach(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>
): { state: AppState; etag: string | null } | null {
	try {
		const raw = storage.getItem(confirmedStorageKey(user));
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (
			parsed?.userId !== user.id ||
			parsed?.householdId !== user.householdId ||
			!isKitchenStateShape(parsed.state)
		) {
			return null;
		}
		const state = isKitchenState(parsed.state)
			? parsed.state
			: sanitizeKitchenState(cloneKitchenValue(parsed.state));
		return {
			state,
			etag: typeof parsed.etag === 'string' ? parsed.etag : null
		};
	} catch {
		return null;
	}
}

/**
 * Detach a former household from active kitchen storage while retaining any unsynced pending
 * journals or quarantined recovery records in an identity-scoped (`user.id`) recovery slot.
 * When zero pending or quarantined records exist, removes the former household's active keys
 * without writing any recovery entry.
 */
export function detachHouseholdStorage(
	storage: StorageLike,
	former: Pick<User, 'id' | 'householdId'>,
	options?: {
		now?: number;
		baseline?: { state: AppState; etag: string | null } | null;
		memoryRecords?: PendingJournalRecord[];
	}
): DetachedHouseholdRecovery | null {
	for (const [raw, entry] of parsedPendingCache) {
		if (entry.pending.userId === former.id && entry.pending.householdId === former.householdId) {
			parsedPendingCache.delete(raw);
		}
	}
	const confirmed = readStoredConfirmedForDetach(storage, former) ?? options?.baseline ?? null;
	const durable = readPendingJournal(storage, former);
	const existingRaw = (() => {
		try {
			return storage.getItem(detachedRecoveryKey(former));
		} catch {
			return null;
		}
	})();
	const existing = existingRaw
		? parseDetachedRecoveryRaw(existingRaw, former.id, former.householdId)
		: null;
	const byWriter = new Map<string, PendingJournalRecord>();
	for (const [idx, priorPending] of (
		existing?.records ?? (existing?.pending ? [existing.pending] : [])
	).entries()) {
		const writerKey = priorPending.writerId || `detached-prior-${idx + 1}`;
		byWriter.set(writerKey, {
			writerId: writerKey,
			pending: priorPending,
			keys: []
		});
	}
	for (const record of durable.records) {
		const current = byWriter.get(record.writerId);
		if (!current || record.pending.updatedAt >= current.pending.updatedAt) {
			byWriter.set(record.writerId, record);
		}
	}
	for (const memRecord of options?.memoryRecords ?? []) {
		if (
			memRecord.pending.userId !== former.id ||
			memRecord.pending.householdId !== former.householdId
		) {
			continue;
		}
		const current = byWriter.get(memRecord.writerId);
		if (!current || memRecord.pending.updatedAt >= current.pending.updatedAt) {
			byWriter.set(memRecord.writerId, memRecord);
		}
	}
	const combinedRecords = [...byWriter.values()].sort(
		(a, b) =>
			(a.pending.createdAt ?? a.pending.updatedAt) - (b.pending.createdAt ?? b.pending.updatedAt) ||
			a.writerId.localeCompare(b.writerId)
	);
	const activeQuarantined = readQuarantinedJournal(storage, former);

	let pendingSnapshot: PendingKitchen | undefined;
	let recordsSnapshot: PendingKitchen[] | undefined;
	if (combinedRecords.length > 0) {
		const unfolded = filterUnfoldedJournalRecords(combinedRecords);
		const first = (unfolded.length ? orderPendingJournalRecords(unfolded) : combinedRecords)[0]
			.pending;
		const seed = cloneKitchenValue(confirmed?.state || first.base || createNewUserState());
		const merged = mergePendingKitchenJournal(combinedRecords, seed, 'local');
		const hasEffectiveDelta =
			!jsonEqual(merged.state, seed) ||
			combinedRecords.some((record) => !jsonEqual(record.pending.local, record.pending.base));
		if (hasEffectiveDelta) {
			pendingSnapshot = {
				userId: former.id,
				householdId: former.householdId,
				base: seed,
				local: cloneKitchenValue(merged.state),
				etag: confirmed?.etag ?? first.etag ?? null,
				updatedAt: Math.max(...combinedRecords.map((record) => record.pending.updatedAt))
			};
			recordsSnapshot = combinedRecords.map((record) => cloneKitchenValue(record.pending));
		}
	}
	if (!pendingSnapshot && existing?.pending) {
		pendingSnapshot = existing.pending;
		recordsSnapshot = existing.records;
	}

	const quarantinedMap = new Map<string, QuarantinedJournalEntry>();
	for (const item of [...(existing?.quarantined ?? []), ...activeQuarantined]) {
		const dedupKey = `${item.slot}\u0000${item.raw}`;
		if (!quarantinedMap.has(dedupKey)) {
			quarantinedMap.set(dedupKey, cloneKitchenValue(item));
		}
	}
	const mergedQuarantined = [...quarantinedMap.values()];

	if (!pendingSnapshot && mergedQuarantined.length === 0) {
		purgeHouseholdStorage(storage, former);
		return null;
	}

	const recovery: DetachedHouseholdRecovery = {
		userId: former.id,
		householdId: former.householdId,
		detachedAt: options?.now ?? Date.now(),
		...(pendingSnapshot ? { pending: pendingSnapshot } : {}),
		...(recordsSnapshot?.length ? { records: recordsSnapshot } : {}),
		quarantined: mergedQuarantined
	};

	try {
		storage.removeItem(confirmedStorageKey(former));
	} catch {
		// Ignore blocked storage before writing recovery entry.
	}

	const targetKey = detachedRecoveryKey(former);
	const serialized = JSON.stringify(recovery);
	const currentEntries = readDetachedHouseholdRecovery(storage, { id: former.id }).filter(
		(entry) => entry.householdId !== former.householdId
	);
	let persisted = false;
	try {
		storage.setItem(targetKey, serialized);
		writeDetachedIndex(storage, former.id, [
			...currentEntries.map((entry) => entry.householdId),
			former.householdId
		]);
		persisted = true;
	} catch {
		persisted = false;
	}

	if (persisted) {
		purgeHouseholdStorage(storage, former);
	}
	return recovery;
}

/**
 * Scan enumerable browser storage for any active confirmed, pending, or quarantined keys belonging
 * to `activeUser.id` under a different `householdId`, detaching them into identity-scoped recovery.
 */
export function detachOtherHouseholdsForUser(
	storage: StorageLike,
	activeUser: Pick<User, 'id' | 'householdId'>,
	options?: { now?: number }
): DetachedHouseholdRecovery[] {
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return [];
	const encodedUser = encodeURIComponent(activeUser.id);
	const confirmedUserPrefix = `flavorithm-confirmed:v1:${encodedUser}:`;
	const lineageUserPrefix = `flavorithm-sync-lineage:v1:${encodedUser}:`;
	const journalUserPrefix = `flavorithm-pending-journal:v1:${encodedUser}:`;
	const quarantineUserPrefix = `flavorithm-quarantined-journal:v1:${encodedUser}:`;
	const legacyPendingPrefix = `flavorithm-pending:${activeUser.id}:`;
	const otherHouseholds = new Set<string>();
	try {
		for (let index = 0; index < storage.length; index += 1) {
			const storageKey = storage.key(index);
			if (!storageKey) continue;
			if (storageKey.startsWith(confirmedUserPrefix) || storageKey.startsWith(lineageUserPrefix)) {
				const prefixLen = storageKey.startsWith(confirmedUserPrefix)
					? confirmedUserPrefix.length
					: lineageUserPrefix.length;
				const encodedHousehold = storageKey.slice(prefixLen);
				if (!encodedHousehold || encodedHousehold.includes(':')) continue;
				try {
					const householdId = decodeURIComponent(encodedHousehold);
					if (householdId && householdId !== activeUser.householdId) {
						otherHouseholds.add(householdId);
					}
				} catch {
					// Ignore malformed key suffix.
				}
			} else if (
				storageKey.startsWith(journalUserPrefix) ||
				storageKey.startsWith(quarantineUserPrefix)
			) {
				const prefixLen = storageKey.startsWith(journalUserPrefix)
					? journalUserPrefix.length
					: quarantineUserPrefix.length;
				const rest = storageKey.slice(prefixLen);
				const sep = rest.indexOf(':');
				if (sep <= 0) continue;
				try {
					const householdId = decodeURIComponent(rest.slice(0, sep));
					if (householdId && householdId !== activeUser.householdId) {
						otherHouseholds.add(householdId);
					}
				} catch {
					// Ignore malformed key suffix.
				}
			} else if (storageKey.startsWith(legacyPendingPrefix)) {
				const householdId = storageKey.slice(legacyPendingPrefix.length);
				if (householdId && householdId !== activeUser.householdId) {
					otherHouseholds.add(householdId);
				}
			}
		}
	} catch {
		return [];
	}
	const detached: DetachedHouseholdRecovery[] = [];
	for (const householdId of otherHouseholds) {
		const entry = detachHouseholdStorage(storage, { id: activeUser.id, householdId }, options);
		if (entry) detached.push(entry);
	}
	return detached;
}

type CachedPendingSlot = {
	raw: string;
	userId: string;
	householdId: string;
	pending: PendingKitchen;
};
export type PendingSlotCache = Map<string, CachedPendingSlot>;
const MAX_SLOT_CACHE_ENTRIES = 128;

export function createPendingSlotCache(): PendingSlotCache {
	return new Map();
}

function readCachedSlot(
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>,
	slotCache?: PendingSlotCache
): PendingKitchen | null {
	if (!slotCache || isKitchenValidationSpied()) return null;
	const cached = slotCache.get(storageKey);
	if (
		cached &&
		cached.raw === raw &&
		cached.userId === user.id &&
		cached.householdId === user.householdId
	) {
		return cached.pending;
	}
	return null;
}

function rememberValidatedSlot(
	storageKey: string,
	raw: string,
	pending: PendingKitchen,
	slotCache?: PendingSlotCache,
	alreadyIsolated = false
): void {
	if (!slotCache || isKitchenValidationSpied() || isStructuredCloneSpied()) return;
	if (
		typeof pending.userId !== 'string' ||
		typeof pending.householdId !== 'string' ||
		!Number.isFinite(pending.updatedAt) ||
		!(pending.etag === null || typeof pending.etag === 'string') ||
		(pending.writerId !== undefined && typeof pending.writerId !== 'string') ||
		(pending.createdAt !== undefined && !Number.isFinite(pending.createdAt)) ||
		(pending.writeId !== undefined && typeof pending.writeId !== 'string') ||
		(pending.foldedFrom !== undefined &&
			(!Array.isArray(pending.foldedFrom) || !pending.foldedFrom.every(isFoldedJournalRef)))
	) {
		return;
	}
	if (!slotCache.has(storageKey) && slotCache.size >= MAX_SLOT_CACHE_ENTRIES) {
		const oldest = slotCache.keys().next().value;
		if (oldest !== undefined) slotCache.delete(oldest);
	}
	const clonedBase = alreadyIsolated ? pending.base : cloneKitchenStateForSync(pending.base);
	const clonedLocal =
		pending.local === pending.base
			? clonedBase
			: shareStateRefsAgainst(
					clonedBase,
					alreadyIsolated ? pending.local : cloneKitchenStateForSync(pending.local, clonedBase)
				);
	markImmutableNormalizedState(clonedBase);
	markImmutableNormalizedState(clonedLocal);
	const clonedFoldedFrom = pending.foldedFrom
		? pending.foldedFrom.map((ref) => ({ ...ref }))
		: undefined;
	slotCache.set(storageKey, {
		raw,
		userId: pending.userId,
		householdId: pending.householdId,
		pending: {
			...pending,
			base: clonedBase,
			local: clonedLocal,
			...(clonedFoldedFrom ? { foldedFrom: clonedFoldedFrom } : {})
		}
	});
}

function shallowClonePendingEnvelope(pending: PendingKitchen): PendingKitchen {
	return {
		...pending,
		...(pending.foldedFrom ? { foldedFrom: pending.foldedFrom.map((ref) => ({ ...ref })) } : {})
	};
}

/**
 * Inspect a cached validated pending slot without cloning or mutating storage. Returns `null` when
 * the raw string has not been validated yet in `slotCache` or belongs to another identity.
 */
export function peekValidatedPendingSlot(
	_storage: StorageLike,
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>,
	slotCache?: PendingSlotCache
): Readonly<PendingKitchen> | null {
	return readCachedSlot(storageKey, raw, user, slotCache);
}

function isValidAgainstKnownRecipes(value: unknown, knownValid: AppState): value is AppState {
	if (isKitchenValidationSpied()) return isKitchenState(value);
	if (!isKitchenStateShape(value)) return false;
	if (value.recipes.length > 250) return isKitchenState(value);
	const knownById = indexedById(knownValid.recipes);
	if (!knownById) return isKitchenState(value);
	let unchangedCount = 0;
	const changedRecipes: AppState['recipes'] = [];
	for (let i = 0; i < value.recipes.length; i += 1) {
		const recipe = value.recipes[i];
		if (
			recipe &&
			typeof recipe === 'object' &&
			(Object.getPrototypeOf(recipe) === Object.prototype ||
				Object.getPrototypeOf(recipe) === null) &&
			typeof recipe.id === 'string'
		) {
			const known = knownById.get(recipe.id);
			if (known && (known === recipe || jsonEqual(recipe, known))) {
				unchangedCount += 1;
				continue;
			}
		}
		changedRecipes.push(recipe);
	}
	if (unchangedCount === 0) return isKitchenState(value);
	return isKitchenState({ ...value, recipes: changedRecipes });
}

/**
 * Validate a candidate kitchen snapshot while allowing untouched legacy fields already present in
 * `referenceBase` to heal via `sanitizeKitchenState`. Newly introduced invalid edits still return
 * `null` and are rejected.
 */
export function repairLegacyKitchenState(
	value: unknown,
	referenceBase?: AppState | null,
	knownValidState?: AppState | null
): AppState | null {
	if (knownValidState ? isValidAgainstKnownRecipes(value, knownValidState) : isKitchenState(value))
		return value as AppState;
	if (!isKitchenStateShape(value)) return null;
	if (!referenceBase || !isKitchenStateShape(referenceBase) || isKitchenState(referenceBase)) {
		return null;
	}
	const sanitizedBase = sanitizeKitchenState(referenceBase);
	const candidate = mergeKitchenStates(referenceBase, value, sanitizedBase, 'local').state;
	return (
		knownValidState
			? isValidAgainstKnownRecipes(candidate, knownValidState)
			: isKitchenState(candidate)
	)
		? candidate
		: null;
}

function listQuarantinedKeys(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>
): string[] {
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return [];
	const prefix = quarantinePrefix(user);
	const keys: string[] = [];
	for (let index = 0; index < storage.length; index += 1) {
		const storageKey = storage.key(index);
		if (storageKey?.startsWith(prefix)) keys.push(storageKey);
	}
	return keys;
}

function quarantineSlot(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	activeKey: string,
	slotId: string,
	raw: string
): void {
	const safeSlot = (slotId ? encodeURIComponent(slotId) : 'corrupt').slice(0, 120) || 'corrupt';
	const baseKey = `${quarantinePrefix(user)}${safeSlot}`;
	// Never truncate: a quarantined entry is the only copy of the user's unsynced edits.
	const boundedRaw = raw;
	try {
		const existingKeys = listQuarantinedKeys(storage, user);
		for (const existingKey of existingKeys) {
			if (storage.getItem(existingKey) === boundedRaw) {
				storage.removeItem(activeKey);
				return;
			}
		}
		let targetKey = `${baseKey}:${MAX_QUARANTINED_JOURNAL_ENTRIES}`;
		for (let suffix = 1; suffix <= MAX_QUARANTINED_JOURNAL_ENTRIES; suffix += 1) {
			const candidate = suffix === 1 ? baseKey : `${baseKey}:${suffix}`;
			const current = storage.getItem(candidate);
			if (current === null || current === boundedRaw) {
				targetKey = candidate;
				break;
			}
		}
		const evictable = existingKeys.filter((entry) => entry !== targetKey);
		const overflowCount =
			existingKeys.includes(targetKey) || existingKeys.length < MAX_QUARANTINED_JOURNAL_ENTRIES
				? 0
				: existingKeys.length - MAX_QUARANTINED_JOURNAL_ENTRIES + 1;
		try {
			if (storage.getItem(targetKey) !== boundedRaw) {
				storage.setItem(targetKey, boundedRaw);
			}
		} catch (writeError) {
			if (!evictable.length) throw writeError;
			storage.removeItem(evictable.shift()!);
			storage.setItem(targetKey, boundedRaw);
		}
		for (let i = 0; i < overflowCount && evictable.length > 0; i += 1) {
			storage.removeItem(evictable.shift()!);
		}
		storage.removeItem(activeKey);
	} catch {
		// Leave the original untouched for manual recovery if storage refuses writes or removals.
	}
}

/** Read quarantined journal entries for this account/household so backups can export them. */
export function readQuarantinedJournal(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>
): QuarantinedJournalEntry[] {
	const prefix = quarantinePrefix(user);
	const entries: QuarantinedJournalEntry[] = [];
	try {
		const keys =
			typeof storage.length === 'number' && typeof storage.key === 'function'
				? listQuarantinedKeys(storage, user).sort()
				: [`${prefix}legacy-main`];
		for (const storageKey of keys) {
			const raw = storage.getItem(storageKey);
			if (raw === null) continue;
			const rawSlot = storageKey.slice(prefix.length);
			let slot = rawSlot || 'corrupt';
			try {
				slot = decodeURIComponent(rawSlot) || 'corrupt';
			} catch {
				slot = rawSlot || 'corrupt';
			}
			let hasParsed = false;
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
				hasParsed = true;
			} catch {
				hasParsed = false;
			}
			entries.push({
				key: storageKey,
				slot,
				raw,
				...(hasParsed ? { parsed } : {})
			});
		}
	} catch {
		return entries;
	}
	return entries;
}

function isFoldedJournalRef(value: unknown): value is FoldedJournalRef {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const ref = value as Partial<FoldedJournalRef>;
	return (
		typeof ref.writerId === 'string' &&
		ref.writerId.length > 0 &&
		Number.isFinite(ref.updatedAt) &&
		(ref.writeId === undefined || typeof ref.writeId === 'string') &&
		(ref.createdAt === undefined || Number.isFinite(ref.createdAt))
	);
}

function parsePending(
	value: unknown,
	user: Pick<User, 'id' | 'householdId'>
): PendingKitchen | null {
	if (
		!value ||
		typeof value !== 'object' ||
		(value as PendingKitchen).userId !== user.id ||
		(value as PendingKitchen).householdId !== user.householdId ||
		!isKitchenStateShape((value as PendingKitchen).base) ||
		!isKitchenStateShape((value as PendingKitchen).local) ||
		!(
			(value as PendingKitchen).etag === null || typeof (value as PendingKitchen).etag === 'string'
		) ||
		!Number.isFinite((value as PendingKitchen).updatedAt) ||
		((value as PendingKitchen).writerId !== undefined &&
			typeof (value as PendingKitchen).writerId !== 'string') ||
		((value as PendingKitchen).createdAt !== undefined &&
			!Number.isFinite((value as PendingKitchen).createdAt)) ||
		((value as PendingKitchen).writeId !== undefined &&
			typeof (value as PendingKitchen).writeId !== 'string') ||
		((value as PendingKitchen).foldedFrom !== undefined &&
			(!Array.isArray((value as PendingKitchen).foldedFrom) ||
				!(value as PendingKitchen).foldedFrom!.every(isFoldedJournalRef)))
	) {
		return null;
	}
	const candidate = value as PendingKitchen;
	if (isKitchenState(candidate.base) && isKitchenState(candidate.local)) {
		return candidate;
	}
	const repairedLocal = repairLegacyKitchenState(candidate.local, candidate.base);
	if (!repairedLocal) return null;
	return {
		...candidate,
		base: isKitchenState(candidate.base) ? candidate.base : sanitizeKitchenState(candidate.base),
		local: repairedLocal
	};
}

const MAX_PARSED_PENDING_CACHE = 4;
const parsedPendingCache = new Map<string, { pending: PendingKitchen; validated: boolean }>();
const immutableRecipesJsonCache = new WeakMap<readonly unknown[], string>();

export function markImmutableNormalizedState(state: AppState): void {
	if (isKitchenValidationSpied() || isStructuredCloneSpied()) return;
	if (isStrictlyNormalizedKitchenState(state)) {
		validatedImmutableRecipes.add(state.recipes);
	}
}

function cloneShallowNormalizedState(
	state: AppState,
	sharedRecipes: AppState['recipes']
): AppState {
	return {
		pantry: state.pantry.map((item) => ({ ...item })),
		recipes: sharedRecipes,
		meals: state.meals.map((meal) => ({
			...meal,
			...(meal.pantryDeductions !== undefined
				? { pantryDeductions: meal.pantryDeductions.map((ded) => ({ ...ded })) }
				: {}),
			...(meal.retiredShopping !== undefined
				? { retiredShopping: meal.retiredShopping.map((item) => ({ ...item })) }
				: {})
		})),
		shopping: state.shopping.map((item) => ({ ...item })),
		...(state.dismissedShopping !== undefined
			? {
					dismissedShopping: Object.fromEntries(
						Object.entries(state.dismissedShopping).map(([scopeKey, entries]) => [
							scopeKey,
							{ ...entries }
						])
					)
				}
			: {}),
		...(state.menus !== undefined
			? {
					menus: state.menus.map((menu) => ({
						...menu,
						items: menu.items.map((entry) => ({ ...entry }))
					}))
				}
			: {}),
		preferences: {
			...state.preferences,
			...(state.preferences.cuisines !== undefined
				? { cuisines: state.preferences.cuisines.slice() }
				: {}),
			...(state.preferences.pinnedTags !== undefined
				? { pinnedTags: state.preferences.pinnedTags.slice() }
				: {}),
			...(state.preferences.savedFilters !== undefined
				? {
						savedFilters: state.preferences.savedFilters.map((entry) => ({
							...entry,
							...(entry.tags !== undefined ? { tags: entry.tags.slice() } : {}),
							...(entry.presets !== undefined ? { presets: entry.presets.slice() } : {})
						}))
					}
				: {}),
			...(state.preferences.reasoning !== undefined
				? { reasoning: { ...state.preferences.reasoning } }
				: {}),
			...(state.preferences.ratings !== undefined
				? { ratings: { ...state.preferences.ratings } }
				: {})
		}
	};
}

export function cloneKitchenStateForSync(
	state: AppState,
	immutableDonor?: AppState | null
): AppState {
	if (!isKitchenValidationSpied() && !isStructuredCloneSpied()) {
		if (validatedImmutableRecipes.has(state.recipes) && isStrictlyNormalizedKitchenState(state)) {
			return cloneShallowNormalizedState(state, state.recipes);
		}
		if (
			immutableDonor &&
			validatedImmutableRecipes.has(immutableDonor.recipes) &&
			isStrictlyNormalizedKitchenState(state) &&
			jsonEqual(state.recipes, immutableDonor.recipes)
		) {
			return cloneShallowNormalizedState(state, immutableDonor.recipes);
		}
	}
	return cloneKitchenValue(state);
}

function clonePendingForSync(pending: PendingKitchen): PendingKitchen {
	if (isKitchenValidationSpied() || isStructuredCloneSpied()) {
		return cloneKitchenValue(pending);
	}
	return {
		...pending,
		base: cloneKitchenStateForSync(pending.base),
		local: cloneKitchenStateForSync(pending.local, pending.base),
		...(pending.foldedFrom !== undefined
			? { foldedFrom: pending.foldedFrom.map((ref) => ({ ...ref })) }
			: {})
	};
}

export function cloneRecordForSync(record: PendingJournalRecord): PendingJournalRecord {
	if (isKitchenValidationSpied() || isStructuredCloneSpied()) {
		return cloneKitchenValue(record);
	}
	const clonedPending = clonePendingForSync(record.pending);
	return {
		...record,
		pending: clonedPending,
		keys: record.keys.map((entry) => ({
			...entry,
			pending: entry.pending === record.pending ? clonedPending : clonePendingForSync(entry.pending)
		}))
	};
}

function trySerializeNormalizedAppState(state: AppState): string | null {
	if (!validatedImmutableRecipes.has(state.recipes) || !isStrictlyNormalizedKitchenState(state)) {
		return null;
	}
	let recipesJson = immutableRecipesJsonCache.get(state.recipes);
	if (recipesJson === undefined) {
		recipesJson = JSON.stringify(state.recipes);
		immutableRecipesJsonCache.set(state.recipes, recipesJson);
	}
	const keys = Object.keys(state);
	let out = '{';
	for (let i = 0; i < keys.length; i += 1) {
		const k = keys[i];
		if (i > 0) out += ',';
		const valJson =
			k === 'recipes'
				? recipesJson
				: JSON.stringify((state as unknown as Record<string, unknown>)[k]);
		out += `${JSON.stringify(k)}:${valJson}`;
	}
	return `${out}}`;
}

function serializeOwnedPending(pending: PendingKitchen): string {
	if (
		isKitchenValidationSpied() ||
		isStructuredCloneSpied() ||
		Object.getPrototypeOf(pending) !== Object.prototype ||
		'toJSON' in pending
	) {
		return JSON.stringify(pending);
	}
	const baseJson = trySerializeNormalizedAppState(pending.base);
	const localJson = trySerializeNormalizedAppState(pending.local);
	if (baseJson === null || localJson === null) {
		return JSON.stringify(pending);
	}
	const keys = Object.keys(pending);
	let out = '{';
	let first = true;
	for (let i = 0; i < keys.length; i += 1) {
		const k = keys[i];
		const v = (pending as unknown as Record<string, unknown>)[k];
		if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
		const serializedValue = k === 'base' ? baseJson : k === 'local' ? localJson : JSON.stringify(v);
		if (serializedValue === undefined) continue;
		if (!first) out += ',';
		first = false;
		out += `${JSON.stringify(k)}:${serializedValue}`;
	}
	return `${out}}`;
}

function cacheParsedPending(
	raw: string,
	pending: PendingKitchen,
	validated: boolean,
	alreadyOwned = false
): void {
	if (!parsedPendingCache.has(raw) && parsedPendingCache.size >= MAX_PARSED_PENDING_CACHE) {
		const oldestKey = parsedPendingCache.keys().next().value;
		if (oldestKey !== undefined) parsedPendingCache.delete(oldestKey);
	}
	const stored =
		alreadyOwned && !isStructuredCloneSpied()
			? clonePendingForSync(pending)
			: cloneKitchenValue(pending);
	markImmutableNormalizedState(stored.base);
	markImmutableNormalizedState(stored.local);
	parsedPendingCache.set(raw, { pending: stored, validated });
}

function parsePendingRaw(
	raw: string,
	user: Pick<User, 'id' | 'householdId'>,
	forInternalSync = false
): PendingKitchen | null {
	if (!isKitchenValidationSpied()) {
		const cached = parsedPendingCache.get(raw);
		if (
			cached &&
			cached.pending.userId === user.id &&
			cached.pending.householdId === user.householdId
		) {
			if (!cached.validated) {
				if (isKitchenState(cached.pending.base) && isKitchenState(cached.pending.local)) {
					cached.validated = true;
				} else {
					parsedPendingCache.delete(raw);
					const pending = parsePending(JSON.parse(raw), user);
					if (pending) cacheParsedPending(raw, pending, true);
					return pending;
				}
			}
			return forInternalSync
				? clonePendingForSync(cached.pending)
				: cloneKitchenValue(cached.pending);
		}
	}
	const pending = parsePending(JSON.parse(raw), user);
	if (pending) {
		cacheParsedPending(raw, pending, true);
	}
	return pending;
}

function parsePendingSlot(
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>,
	forInternalSync: boolean,
	slotCache?: PendingSlotCache,
	readonlySlots = false
): PendingKitchen | null {
	const cached = readCachedSlot(storageKey, raw, user, slotCache);
	if (cached) {
		if (readonlySlots && !isStructuredCloneSpied()) {
			return shallowClonePendingEnvelope(cached);
		}
		return forInternalSync ? clonePendingForSync(cached) : cloneKitchenValue(cached);
	}
	const pending = parsePendingRaw(raw, user, forInternalSync);
	if (!pending) return null;
	if (slotCache && !isKitchenValidationSpied() && !isStructuredCloneSpied()) {
		rememberValidatedSlot(storageKey, raw, pending, slotCache, readonlySlots);
		if (readonlySlots) {
			const stored = readCachedSlot(storageKey, raw, user, slotCache);
			if (stored) return shallowClonePendingEnvelope(stored);
		}
	}
	return pending;
}

function readPendingJournalImpl(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	forInternalSync: boolean,
	options?: { slotCache?: PendingSlotCache; readonlySlots?: boolean }
): PendingJournalRead {
	const slotCache = options?.slotCache;
	const readonlySlots = Boolean(options?.readonlySlots);
	const byWriter = new Map<string, PendingJournalRecord>();
	let error = '';
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') {
		let serialized: string | null = null;
		const mainKey = key(user);
		try {
			serialized = storage.getItem(mainKey);
			if (serialized === null) return { records: [], error: '' };
			const pending = parsePendingSlot(
				mainKey,
				serialized,
				user,
				forInternalSync,
				slotCache,
				readonlySlots
			);
			if (!pending) {
				slotCache?.delete(mainKey);
				quarantineSlot(storage, user, mainKey, 'legacy-main', serialized);
				return {
					records: [],
					error: 'A saved offline snapshot could not be read safely and was quarantined.'
				};
			}
			return {
				records: [
					{
						writerId: pending.writerId || 'legacy-main',
						pending,
						keys: [{ key: mainKey, pending, raw: serialized }]
					}
				],
				error: ''
			};
		} catch {
			slotCache?.delete(mainKey);
			if (serialized !== null) quarantineSlot(storage, user, mainKey, 'legacy-main', serialized);
			return { records: [], error: 'Saved offline changes could not be read.' };
		}
	}
	try {
		const prefix = journalPrefix(user);
		const matchingKeys: string[] = [];
		for (let index = 0; index < storage.length; index += 1) {
			const storageKey = storage.key(index);
			if (storageKey?.startsWith(prefix)) matchingKeys.push(storageKey);
		}
		for (const storageKey of matchingKeys) {
			const rawSuffix = storageKey.slice(prefix.length);
			let raw: string | null = null;
			try {
				raw = storage.getItem(storageKey);
				if (raw === null) continue;
				const writerId = decodeURIComponent(rawSuffix);
				const pending = parsePendingSlot(
					storageKey,
					raw,
					user,
					forInternalSync,
					slotCache,
					readonlySlots
				);
				if (!writerId || !pending || pending.writerId !== writerId) {
					slotCache?.delete(storageKey);
					quarantineSlot(storage, user, storageKey, writerId || rawSuffix || 'empty', raw);
					error ||= 'A saved offline journal entry could not be read safely and was quarantined.';
					continue;
				}
				byWriter.set(writerId, {
					writerId,
					pending,
					keys: [{ key: storageKey, pending, raw }]
				});
			} catch {
				slotCache?.delete(storageKey);
				if (raw !== null) quarantineSlot(storage, user, storageKey, rawSuffix || 'corrupt', raw);
				error ||= 'A saved offline journal entry could not be read safely and was quarantined.';
			}
		}
		const mainKey = key(user);
		let serialized: string | null = null;
		try {
			serialized = storage.getItem(mainKey);
			if (serialized !== null) {
				const pending = parsePendingSlot(
					mainKey,
					serialized,
					user,
					forInternalSync,
					slotCache,
					readonlySlots
				);
				if (!pending) {
					slotCache?.delete(mainKey);
					quarantineSlot(storage, user, mainKey, 'legacy-main', serialized);
					error ||= 'A saved offline snapshot could not be read safely and was quarantined.';
				} else {
					const writerId = pending.writerId || 'legacy-main';
					const existing = byWriter.get(writerId);
					if (!existing) {
						byWriter.set(writerId, {
							writerId,
							pending,
							keys: [{ key: mainKey, pending, raw: serialized }]
						});
					} else {
						existing.keys.push({ key: mainKey, pending, raw: serialized });
						if (pending.updatedAt > existing.pending.updatedAt) existing.pending = pending;
					}
				}
			}
		} catch {
			slotCache?.delete(mainKey);
			if (serialized !== null) quarantineSlot(storage, user, mainKey, 'legacy-main', serialized);
			error ||= 'A saved offline snapshot could not be read safely and was quarantined.';
		}
	} catch {
		error ||= 'Saved offline changes could not be enumerated.';
	}
	return {
		records: [...byWriter.values()].sort(
			(a, b) =>
				(a.pending.createdAt ?? a.pending.updatedAt) -
					(b.pending.createdAt ?? b.pending.updatedAt) || a.writerId.localeCompare(b.writerId)
		),
		error
	};
}

/** Read every per-writer durable delta, plus the old single-slot format for migration. */
export function readPendingJournal(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	options?: { slotCache?: PendingSlotCache; readonlySlots?: boolean }
): PendingJournalRead {
	return readPendingJournalImpl(storage, user, false, options);
}

export function readPendingJournalForSync(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	options?: { slotCache?: PendingSlotCache; readonlySlots?: boolean }
): PendingJournalRead {
	return readPendingJournalImpl(storage, user, true, options);
}

function syncWrittenSlotCache(
	storageKey: string,
	raw: string,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; alreadyIsolated?: boolean; slotCache?: PendingSlotCache }
): void {
	const slotCache = options?.slotCache;
	if (!slotCache || isKitchenValidationSpied()) return;
	if (options?.prevalidated || (isKitchenState(pending.base) && isKitchenState(pending.local))) {
		rememberValidatedSlot(storageKey, raw, pending, slotCache, Boolean(options?.alreadyIsolated));
	} else {
		slotCache.delete(storageKey);
	}
}

/** One durable latest snapshot per account and household; never stores credentials. */
export function writePending(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; alreadyIsolated?: boolean; slotCache?: PendingSlotCache }
): void {
	const storageKey = key({ id: pending.userId, householdId: pending.householdId });
	const raw = JSON.stringify(pending);
	storage.setItem(storageKey, raw);
	if (!isKitchenValidationSpied()) {
		cacheParsedPending(raw, pending, Boolean(options?.prevalidated));
		syncWrittenSlotCache(storageKey, raw, pending, options);
	}
}

export function writePendingOwned(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; alreadyIsolated?: boolean; slotCache?: PendingSlotCache }
): void {
	markImmutableNormalizedState(pending.base);
	markImmutableNormalizedState(pending.local);
	const storageKey = key({ id: pending.userId, householdId: pending.householdId });
	const raw = serializeOwnedPending(pending);
	storage.setItem(storageKey, raw);
	if (!isKitchenValidationSpied()) {
		cacheParsedPending(raw, pending, Boolean(options?.prevalidated), true);
		syncWrittenSlotCache(storageKey, raw, pending, options);
	}
}

export function writePendingJournal(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; alreadyIsolated?: boolean; slotCache?: PendingSlotCache }
): void {
	if (!pending.writerId)
		throw new Error('A writer ID is required for a durable offline journal entry.');
	const storageKey = `${journalPrefix({ id: pending.userId, householdId: pending.householdId })}${encodeURIComponent(pending.writerId)}`;
	const raw = JSON.stringify(pending);
	storage.setItem(storageKey, raw);
	if (!isKitchenValidationSpied()) {
		cacheParsedPending(raw, pending, Boolean(options?.prevalidated));
		syncWrittenSlotCache(storageKey, raw, pending, options);
	}
}

export function writePendingJournalOwned(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; alreadyIsolated?: boolean; slotCache?: PendingSlotCache }
): void {
	if (!pending.writerId)
		throw new Error('A writer ID is required for a durable offline journal entry.');
	markImmutableNormalizedState(pending.base);
	markImmutableNormalizedState(pending.local);
	const storageKey = `${journalPrefix({ id: pending.userId, householdId: pending.householdId })}${encodeURIComponent(pending.writerId)}`;
	const raw = serializeOwnedPending(pending);
	storage.setItem(storageKey, raw);
	if (!isKitchenValidationSpied()) {
		cacheParsedPending(raw, pending, Boolean(options?.prevalidated), true);
		syncWrittenSlotCache(storageKey, raw, pending, options);
	}
}

function sameJournalVersion(current: PendingKitchen, expected: PendingKitchen): boolean {
	if (current.writerId && expected.writerId && current.writerId !== expected.writerId) return false;
	if (current.writeId && expected.writeId) return current.writeId === expected.writeId;
	return (
		current.updatedAt === expected.updatedAt &&
		current.createdAt === expected.createdAt &&
		current.etag === expected.etag &&
		jsonEqual(current.base, expected.base) &&
		jsonEqual(current.local, expected.local)
	);
}

/** Remove only captured versions; a peer's newer write in the same writer slot is retained. */
export function clearPendingJournalRecords(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	records: PendingJournalRecord[],
	options?: { slotCache?: PendingSlotCache }
): void {
	const slotCache = options?.slotCache;
	let firstError: unknown = null;
	let hasError = false;
	for (const record of records) {
		for (const captured of record.keys) {
			try {
				const raw = storage.getItem(captured.key);
				if (raw === null) continue;
				if (captured.raw !== undefined && raw === captured.raw) {
					storage.removeItem(captured.key);
					slotCache?.delete(captured.key);
					continue;
				}
				let current: PendingKitchen | null = null;
				try {
					current =
						peekValidatedPendingSlot(storage, captured.key, raw, user, slotCache) ??
						parsePending(JSON.parse(raw), user);
				} catch {
					current = null;
				}
				if (current && sameJournalVersion(current, captured.pending)) {
					storage.removeItem(captured.key);
					slotCache?.delete(captured.key);
				}
			} catch (error) {
				if (!hasError) {
					hasError = true;
					firstError = error;
				}
			}
		}
	}
	if (hasError) throw firstError;
}

function isObjectPrototypeClean(): boolean {
	for (const _ in Object.prototype) return false;
	return true;
}

function hasCleanOwnKeyCount(obj: Record<string, unknown>, expected: number): boolean {
	let count = 0;
	for (const _ in obj) {
		count += 1;
		if (count > expected) return false;
	}
	return count === expected;
}

function isStandardRecipeHeaderAndNutrition(rec: Record<string, unknown>): boolean {
	let expectedKeys = 12;
	if ('prepTime' in rec) expectedKeys += 1;
	if ('cookTime' in rec) expectedKeys += 1;
	if ('stepSections' in rec) expectedKeys += 1;
	if ('source' in rec) expectedKeys += 1;
	if ('sourceName' in rec) expectedKeys += 1;
	if ('provenance' in rec) expectedKeys += 1;
	if ('importNotes' in rec) expectedKeys += 1;
	if ('nutritionStale' in rec) expectedKeys += 1;
	if ('rating' in rec) expectedKeys += 1;
	if ('saved' in rec) expectedKeys += 1;
	if ('sampleSaved' in rec) expectedKeys += 1;
	if ('hidden' in rec) expectedKeys += 1;
	if (
		!(
			'id' in rec &&
			'title' in rec &&
			'description' in rec &&
			'image' in rec &&
			'time' in rec &&
			'servings' in rec &&
			'difficulty' in rec &&
			'cuisine' in rec &&
			'tags' in rec &&
			'ingredients' in rec &&
			'steps' in rec &&
			'nutrition' in rec
		) ||
		typeof rec.time !== 'number' ||
		!Number.isFinite(rec.time) ||
		(rec.prepTime !== undefined &&
			(typeof rec.prepTime !== 'number' || !Number.isFinite(rec.prepTime))) ||
		(rec.cookTime !== undefined &&
			(typeof rec.cookTime !== 'number' || !Number.isFinite(rec.cookTime))) ||
		typeof rec.servings !== 'number' ||
		!Number.isFinite(rec.servings) ||
		(rec.rating !== undefined &&
			(typeof rec.rating !== 'number' || !Number.isFinite(rec.rating))) ||
		!hasCleanOwnKeyCount(rec, expectedKeys)
	) {
		return false;
	}
	const n = rec.nutrition as Record<string, unknown> | null | undefined;
	if (
		!n ||
		typeof n !== 'object' ||
		Object.getPrototypeOf(n) !== Object.prototype ||
		typeof n.calories !== 'number' ||
		!Number.isFinite(n.calories) ||
		typeof n.fat !== 'number' ||
		!Number.isFinite(n.fat) ||
		typeof n.saturatedFat !== 'number' ||
		!Number.isFinite(n.saturatedFat) ||
		typeof n.sodium !== 'number' ||
		!Number.isFinite(n.sodium) ||
		typeof n.carbs !== 'number' ||
		!Number.isFinite(n.carbs) ||
		typeof n.fiber !== 'number' ||
		!Number.isFinite(n.fiber) ||
		typeof n.sugar !== 'number' ||
		!Number.isFinite(n.sugar) ||
		typeof n.protein !== 'number' ||
		!Number.isFinite(n.protein) ||
		!hasCleanOwnKeyCount(n, 8)
	) {
		return false;
	}
	return true;
}

function isStandardRecipeObject(r: unknown): r is Record<string, unknown> {
	if (
		!r ||
		typeof r !== 'object' ||
		!('nutrition' in r) ||
		!('steps' in r) ||
		Object.getPrototypeOf(r) !== Object.prototype
	) {
		return false;
	}
	const rec = r as Record<string, unknown>;
	if (!isStandardRecipeHeaderAndNutrition(rec)) return false;
	const tags = rec.tags;
	const steps = rec.steps;
	const ingredients = rec.ingredients;
	if (!Array.isArray(tags) || !Array.isArray(steps) || !Array.isArray(ingredients)) return false;
	for (let i = 0; i < tags.length; i += 1) {
		if (typeof tags[i] !== 'string') return false;
	}
	for (let i = 0; i < steps.length; i += 1) {
		if (typeof steps[i] !== 'string') return false;
	}
	if (rec.stepSections !== undefined) {
		const stepSections = rec.stepSections;
		if (!Array.isArray(stepSections)) return false;
		for (let i = 0; i < stepSections.length; i += 1) {
			if (typeof stepSections[i] !== 'string') return false;
		}
	}
	if (rec.importNotes !== undefined) {
		const notes = rec.importNotes;
		if (!Array.isArray(notes)) return false;
		for (let i = 0; i < notes.length; i += 1) {
			if (typeof notes[i] !== 'string') return false;
		}
	}
	for (let i = 0; i < ingredients.length; i += 1) {
		const ing = ingredients[i] as Record<string, unknown> | null | undefined;
		if (
			!ing ||
			typeof ing !== 'object' ||
			Object.getPrototypeOf(ing) !== Object.prototype ||
			typeof ing.name !== 'string' ||
			typeof ing.unit !== 'string' ||
			typeof ing.quantity !== 'number' ||
			!Number.isFinite(ing.quantity) ||
			(ing.note !== undefined && typeof ing.note !== 'string') ||
			(ing.section !== undefined && typeof ing.section !== 'string')
		) {
			return false;
		}
		let expectedIngKeys = 3;
		if ('note' in ing) expectedIngKeys += 1;
		if ('section' in ing) expectedIngKeys += 1;
		if (!hasCleanOwnKeyCount(ing, expectedIngKeys)) return false;
	}
	return true;
}

/** Returns 1 if standard & equal, 0 if standard & unequal, -1 if non-standard (use fallback). */
function tryEqualStandardRecipe(ra: unknown, rb: unknown): -1 | 0 | 1 {
	if (
		!ra ||
		!rb ||
		typeof ra !== 'object' ||
		typeof rb !== 'object' ||
		!('nutrition' in ra) ||
		!('nutrition' in rb) ||
		Object.getPrototypeOf(ra) !== Object.prototype ||
		Object.getPrototypeOf(rb) !== Object.prototype
	) {
		return -1;
	}
	const a = ra as Record<string, unknown>;
	const b = rb as Record<string, unknown>;
	if (!isStandardRecipeHeaderAndNutrition(a) || !isStandardRecipeHeaderAndNutrition(b)) return -1;
	const ta = a.tags;
	const tb = b.tags;
	const sa = a.steps;
	const sb = b.steps;
	const ia = a.ingredients;
	const ib = b.ingredients;
	if (
		!Array.isArray(ta) ||
		!Array.isArray(tb) ||
		!Array.isArray(sa) ||
		!Array.isArray(sb) ||
		!Array.isArray(ia) ||
		!Array.isArray(ib)
	) {
		return -1;
	}
	for (let i = 0; i < ta.length; i += 1) if (typeof ta[i] !== 'string') return -1;
	for (let i = 0; i < tb.length; i += 1) if (typeof tb[i] !== 'string') return -1;
	for (let i = 0; i < sa.length; i += 1) if (typeof sa[i] !== 'string') return -1;
	for (let i = 0; i < sb.length; i += 1) if (typeof sb[i] !== 'string') return -1;
	let stepSectionsA: string[] | undefined;
	let stepSectionsB: string[] | undefined;
	if (a.stepSections !== undefined) {
		if (!Array.isArray(a.stepSections)) return -1;
		stepSectionsA = a.stepSections as string[];
		for (let i = 0; i < stepSectionsA.length; i += 1) {
			if (typeof stepSectionsA[i] !== 'string') return -1;
		}
	}
	if (b.stepSections !== undefined) {
		if (!Array.isArray(b.stepSections)) return -1;
		stepSectionsB = b.stepSections as string[];
		for (let i = 0; i < stepSectionsB.length; i += 1) {
			if (typeof stepSectionsB[i] !== 'string') return -1;
		}
	}
	let notesA: string[] | undefined;
	let notesB: string[] | undefined;
	if (a.importNotes !== undefined) {
		if (!Array.isArray(a.importNotes)) return -1;
		notesA = a.importNotes as string[];
		for (let i = 0; i < notesA.length; i += 1) if (typeof notesA[i] !== 'string') return -1;
	}
	if (b.importNotes !== undefined) {
		if (!Array.isArray(b.importNotes)) return -1;
		notesB = b.importNotes as string[];
		for (let i = 0; i < notesB.length; i += 1) if (typeof notesB[i] !== 'string') return -1;
	}
	for (let i = 0; i < ia.length; i += 1) {
		const x = ia[i] as Record<string, unknown> | null | undefined;
		if (
			!x ||
			typeof x !== 'object' ||
			Object.getPrototypeOf(x) !== Object.prototype ||
			typeof x.name !== 'string' ||
			typeof x.unit !== 'string' ||
			typeof x.quantity !== 'number' ||
			!Number.isFinite(x.quantity) ||
			(x.note !== undefined && typeof x.note !== 'string') ||
			(x.section !== undefined && typeof x.section !== 'string')
		) {
			return -1;
		}
		let expectedIngKeys = 3;
		if ('note' in x) expectedIngKeys += 1;
		if ('section' in x) expectedIngKeys += 1;
		if (!hasCleanOwnKeyCount(x, expectedIngKeys)) return -1;
	}
	for (let i = 0; i < ib.length; i += 1) {
		const y = ib[i] as Record<string, unknown> | null | undefined;
		if (
			!y ||
			typeof y !== 'object' ||
			Object.getPrototypeOf(y) !== Object.prototype ||
			typeof y.name !== 'string' ||
			typeof y.unit !== 'string' ||
			typeof y.quantity !== 'number' ||
			!Number.isFinite(y.quantity) ||
			(y.note !== undefined && typeof y.note !== 'string') ||
			(y.section !== undefined && typeof y.section !== 'string')
		) {
			return -1;
		}
		let expectedIngKeys = 3;
		if ('note' in y) expectedIngKeys += 1;
		if ('section' in y) expectedIngKeys += 1;
		if (!hasCleanOwnKeyCount(y, expectedIngKeys)) return -1;
	}
	if (
		a.id !== b.id ||
		a.title !== b.title ||
		a.time !== b.time ||
		a.prepTime !== b.prepTime ||
		a.cookTime !== b.cookTime ||
		a.servings !== b.servings ||
		a.difficulty !== b.difficulty ||
		a.cuisine !== b.cuisine ||
		a.image !== b.image ||
		a.description !== b.description ||
		a.source !== b.source ||
		a.sourceName !== b.sourceName ||
		a.provenance !== b.provenance ||
		a.nutritionStale !== b.nutritionStale ||
		a.rating !== b.rating ||
		a.saved !== b.saved ||
		a.sampleSaved !== b.sampleSaved ||
		a.hidden !== b.hidden ||
		ta.length !== tb.length ||
		sa.length !== sb.length ||
		ia.length !== ib.length
	) {
		return 0;
	}
	const na = a.nutrition as Record<string, number>;
	const nb = b.nutrition as Record<string, number>;
	if (
		na.calories !== nb.calories ||
		na.fat !== nb.fat ||
		na.saturatedFat !== nb.saturatedFat ||
		na.sodium !== nb.sodium ||
		na.carbs !== nb.carbs ||
		na.fiber !== nb.fiber ||
		na.sugar !== nb.sugar ||
		na.protein !== nb.protein
	) {
		return 0;
	}
	for (let i = 0; i < ta.length; i += 1) if (ta[i] !== tb[i]) return 0;
	for (let i = 0; i < sa.length; i += 1) if (sa[i] !== sb[i]) return 0;
	for (let i = 0; i < ia.length; i += 1) {
		const x = ia[i] as {
			name: string;
			quantity: number;
			unit: string;
			note?: string;
			section?: string;
		};
		const y = ib[i] as {
			name: string;
			quantity: number;
			unit: string;
			note?: string;
			section?: string;
		};
		if (
			x !== y &&
			(x.name !== y.name ||
				x.quantity !== y.quantity ||
				x.unit !== y.unit ||
				x.note !== y.note ||
				x.section !== y.section)
		) {
			return 0;
		}
	}
	if (stepSectionsA !== stepSectionsB) {
		if (!stepSectionsA || !stepSectionsB || stepSectionsA.length !== stepSectionsB.length) return 0;
		for (let i = 0; i < stepSectionsA.length; i += 1) {
			if (stepSectionsA[i] !== stepSectionsB[i]) return 0;
		}
	}
	if (notesA !== notesB) {
		if (!notesA || !notesB || notesA.length !== notesB.length) return 0;
		for (let i = 0; i < notesA.length; i += 1) if (notesA[i] !== notesB[i]) return 0;
	}
	return 1;
}

function isOmittedPropertyValue(value: unknown): boolean {
	return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

function equalRecipesArray(a: unknown[], b: unknown[], cleanProto: boolean): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const ra = a[i];
		const rb = b[i];
		if (ra === rb) continue;
		if (cleanProto) {
			const cmp = tryEqualStandardRecipe(ra, rb);
			if (cmp === 0) return false;
			if (cmp === 1) continue;
		}
		const av = isOmittedPropertyValue(ra) ? null : ra;
		const bv = isOmittedPropertyValue(rb) ? null : rb;
		if (!jsonEqualInner(av, bv, cleanProto)) return false;
	}
	return true;
}

function jsonEqualInner(a: unknown, b: unknown, cleanProto: boolean): boolean {
	if (a === b) return true;
	if (
		a &&
		typeof a === 'object' &&
		'toJSON' in a &&
		typeof (a as { toJSON?: unknown }).toJSON === 'function'
	) {
		a = (a as { toJSON: () => unknown }).toJSON();
	}
	if (
		b &&
		typeof b === 'object' &&
		'toJSON' in b &&
		typeof (b as { toJSON?: unknown }).toJSON === 'function'
	) {
		b = (b as { toJSON: () => unknown }).toJSON();
	}
	if (a === b) return true;
	if (typeof a === 'number' && !Number.isFinite(a)) a = null;
	if (typeof b === 'number' && !Number.isFinite(b)) b = null;
	if (a === b) return true;
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		if (
			cleanProto &&
			a.length > 0 &&
			a[0] !== b[0] &&
			isStandardRecipeObject(a[0]) &&
			isStandardRecipeObject(b[0])
		) {
			return equalRecipesArray(a, b, cleanProto);
		}
		for (let i = 0; i < a.length; i += 1) {
			const av = isOmittedPropertyValue(a[i]) ? null : a[i];
			const bv = isOmittedPropertyValue(b[i]) ? null : b[i];
			if (av !== bv && !jsonEqualInner(av, bv, cleanProto)) return false;
		}
		return true;
	}
	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const plainBoth =
		cleanProto &&
		Object.getPrototypeOf(aObj) === Object.prototype &&
		Object.getPrototypeOf(bObj) === Object.prototype;
	const checkedAppState =
		plainBoth &&
		Array.isArray(aObj.recipes) &&
		Array.isArray(bObj.recipes) &&
		Array.isArray(aObj.pantry) &&
		Array.isArray(bObj.pantry) &&
		Array.isArray(aObj.meals) &&
		Array.isArray(bObj.meals) &&
		Array.isArray(aObj.shopping) &&
		Array.isArray(bObj.shopping) &&
		!isOmittedPropertyValue(aObj.preferences) &&
		!isOmittedPropertyValue(bObj.preferences);
	if (checkedAppState) {
		if (
			(aObj.recipes as unknown[]).length !== (bObj.recipes as unknown[]).length ||
			(aObj.pantry as unknown[]).length !== (bObj.pantry as unknown[]).length ||
			(aObj.meals as unknown[]).length !== (bObj.meals as unknown[]).length ||
			(aObj.shopping as unknown[]).length !== (bObj.shopping as unknown[]).length
		) {
			return false;
		}
		if (aObj.pantry !== bObj.pantry && !jsonEqualInner(aObj.pantry, bObj.pantry, cleanProto)) {
			return false;
		}
		if (aObj.meals !== bObj.meals && !jsonEqualInner(aObj.meals, bObj.meals, cleanProto)) {
			return false;
		}
		if (
			aObj.shopping !== bObj.shopping &&
			!jsonEqualInner(aObj.shopping, bObj.shopping, cleanProto)
		) {
			return false;
		}
		if (
			aObj.preferences !== bObj.preferences &&
			!jsonEqualInner(aObj.preferences, bObj.preferences, cleanProto)
		) {
			return false;
		}
		if (!equalRecipesArray(aObj.recipes as unknown[], bObj.recipes as unknown[], cleanProto)) {
			return false;
		}
		let aDefined = 0;
		for (const k in aObj) {
			const av = aObj[k];
			if (isOmittedPropertyValue(av)) continue;
			aDefined += 1;
			if (
				k === 'recipes' ||
				k === 'pantry' ||
				k === 'meals' ||
				k === 'shopping' ||
				k === 'preferences'
			) {
				continue;
			}
			const bv = bObj[k];
			if (isOmittedPropertyValue(bv) || (av !== bv && !jsonEqualInner(av, bv, cleanProto)))
				return false;
		}
		let bDefined = 0;
		for (const k in bObj) {
			if (!isOmittedPropertyValue(bObj[k])) bDefined += 1;
		}
		return aDefined === bDefined;
	}
	if (plainBoth) {
		let aDefined = 0;
		for (const k in aObj) {
			const av = aObj[k];
			if (isOmittedPropertyValue(av)) continue;
			aDefined += 1;
			const bv = bObj[k];
			if (isOmittedPropertyValue(bv) || (av !== bv && !jsonEqualInner(av, bv, cleanProto)))
				return false;
		}
		let bDefined = 0;
		for (const k in bObj) {
			if (!isOmittedPropertyValue(bObj[k])) bDefined += 1;
		}
		return aDefined === bDefined;
	}
	const aKeys = Object.keys(aObj);
	let aDefined = 0;
	for (let i = 0; i < aKeys.length; i += 1) {
		const k = aKeys[i];
		const av = aObj[k];
		if (isOmittedPropertyValue(av)) continue;
		aDefined += 1;
		if (!Object.hasOwn(bObj, k)) return false;
		const bv = bObj[k];
		if (isOmittedPropertyValue(bv) || (av !== bv && !jsonEqualInner(av, bv, cleanProto)))
			return false;
	}
	const bKeys = Object.keys(bObj);
	let bDefined = 0;
	for (let i = 0; i < bKeys.length; i += 1) {
		if (!isOmittedPropertyValue(bObj[bKeys[i]])) bDefined += 1;
	}
	return aDefined === bDefined;
}

export function jsonEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	return jsonEqualInner(a, b, isObjectPrototypeClean());
}

export const canonicalEqual = jsonEqual;

export const equalKitchenStates = jsonEqual;
const equal = jsonEqual;
const object = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);

function tryCloneStandardRecipe(r: unknown): Record<string, unknown> | null {
	if (
		!r ||
		typeof r !== 'object' ||
		!('nutrition' in r) ||
		!('steps' in r) ||
		Object.getPrototypeOf(r) !== Object.prototype
	) {
		return null;
	}
	const rec = r as Record<string, unknown>;
	if (!isStandardRecipeHeaderAndNutrition(rec)) return null;
	const rawTags = rec.tags;
	const rawSteps = rec.steps;
	const rawIng = rec.ingredients;
	if (!Array.isArray(rawTags) || !Array.isArray(rawSteps) || !Array.isArray(rawIng)) return null;
	for (let i = 0; i < rawTags.length; i += 1) if (typeof rawTags[i] !== 'string') return null;
	for (let i = 0; i < rawSteps.length; i += 1) if (typeof rawSteps[i] !== 'string') return null;
	let clonedStepSections: string[] | undefined;
	if (rec.stepSections !== undefined) {
		if (!Array.isArray(rec.stepSections)) return null;
		const stepSections = rec.stepSections as string[];
		for (let i = 0; i < stepSections.length; i += 1) {
			if (typeof stepSections[i] !== 'string') return null;
		}
		clonedStepSections = stepSections.slice();
	}
	let clonedNotes: string[] | undefined;
	if (rec.importNotes !== undefined) {
		if (!Array.isArray(rec.importNotes)) return null;
		const notes = rec.importNotes as string[];
		for (let i = 0; i < notes.length; i += 1) if (typeof notes[i] !== 'string') return null;
		clonedNotes = notes.slice();
	}
	const lenIng = rawIng.length;
	const ingredients = new Array<Record<string, unknown>>(lenIng);
	for (let i = 0; i < lenIng; i += 1) {
		const ing = rawIng[i] as Record<string, unknown> | null | undefined;
		if (
			!ing ||
			typeof ing !== 'object' ||
			Object.getPrototypeOf(ing) !== Object.prototype ||
			typeof ing.name !== 'string' ||
			typeof ing.unit !== 'string' ||
			typeof ing.quantity !== 'number' ||
			!Number.isFinite(ing.quantity) ||
			(ing.note !== undefined && typeof ing.note !== 'string') ||
			(ing.section !== undefined && typeof ing.section !== 'string')
		) {
			return null;
		}
		let expectedIngKeys = 3;
		if ('note' in ing) expectedIngKeys += 1;
		if ('section' in ing) expectedIngKeys += 1;
		if (!hasCleanOwnKeyCount(ing, expectedIngKeys)) return null;
		const clonedIng: Record<string, unknown> = {
			name: ing.name,
			quantity: ing.quantity,
			unit: ing.unit
		};
		if ('note' in ing) clonedIng.note = ing.note;
		if ('section' in ing) clonedIng.section = ing.section;
		ingredients[i] = clonedIng;
	}
	const n = rec.nutrition as Record<string, number>;
	const out: Record<string, unknown> = {
		id: rec.id,
		title: rec.title,
		description: rec.description,
		image: rec.image,
		time: rec.time,
		servings: rec.servings,
		difficulty: rec.difficulty,
		cuisine: rec.cuisine,
		tags: (rawTags as string[]).slice(),
		ingredients,
		steps: (rawSteps as string[]).slice(),
		...('stepSections' in rec ? { stepSections: clonedStepSections } : {}),
		nutrition: {
			calories: n.calories,
			fat: n.fat,
			saturatedFat: n.saturatedFat,
			sodium: n.sodium,
			carbs: n.carbs,
			fiber: n.fiber,
			sugar: n.sugar,
			protein: n.protein
		}
	};
	if ('prepTime' in rec) out.prepTime = rec.prepTime;
	if ('cookTime' in rec) out.cookTime = rec.cookTime;
	if ('source' in rec) out.source = rec.source;
	if ('sourceName' in rec) out.sourceName = rec.sourceName;
	if ('provenance' in rec) out.provenance = rec.provenance;
	if ('importNotes' in rec) out.importNotes = clonedNotes;
	if ('nutritionStale' in rec) out.nutritionStale = rec.nutritionStale;
	if ('rating' in rec) out.rating = rec.rating;
	if ('saved' in rec) out.saved = rec.saved;
	if ('sampleSaved' in rec) out.sampleSaved = rec.sampleSaved;
	if ('hidden' in rec) out.hidden = rec.hidden;
	return out;
}

function cloneInner<T>(value: T, cleanProto: boolean): T {
	if (!value || typeof value !== 'object') return value;
	if (Array.isArray(value)) {
		const len = value.length;
		if (len === 0) return [] as T;
		const first = value[0];
		if (!first || typeof first !== 'object') {
			for (let i = 1; i < len; i += 1) {
				if (value[i] && typeof value[i] === 'object') {
					const out = new Array<unknown>(len);
					for (let j = 0; j < len; j += 1) {
						const item = value[j];
						out[j] = item && typeof item === 'object' ? cloneInner(item, cleanProto) : item;
					}
					return out as T;
				}
			}
			return value.slice() as T;
		}
		if (cleanProto) {
			const firstRecipe = tryCloneStandardRecipe(first);
			if (firstRecipe !== null) {
				const out = new Array<unknown>(len);
				out[0] = firstRecipe;
				for (let i = 1; i < len; i += 1) {
					const item = value[i];
					out[i] = tryCloneStandardRecipe(item) ?? cloneInner(item, cleanProto);
				}
				return out as T;
			}
		}
		const out = new Array<unknown>(len);
		out[0] = cloneInner(first, cleanProto);
		for (let i = 1; i < len; i += 1) {
			const item = value[i];
			out[i] = item && typeof item === 'object' ? cloneInner(item, cleanProto) : item;
		}
		return out as T;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype) {
		if (proto === null) {
			const source = value as Record<string, unknown>;
			const out: Record<string, unknown> = Object.create(null);
			const keys = Object.keys(source);
			for (let i = 0; i < keys.length; i += 1) {
				const prop = keys[i];
				const child = source[prop];
				out[prop] = child && typeof child === 'object' ? cloneInner(child, cleanProto) : child;
			}
			return out as T;
		}
		return structuredClone(value);
	}
	const source = value as Record<string, unknown>;
	if (
		'writerId' in source &&
		'keys' in source &&
		typeof source.writerId === 'string' &&
		source.pending &&
		typeof source.pending === 'object' &&
		Array.isArray(source.keys)
	) {
		const out: Record<string, unknown> = { ...source };
		const clonedPending = cloneInner(source.pending, cleanProto);
		out.pending = clonedPending;
		const rawKeys = source.keys as Array<Record<string, unknown>>;
		const clonedKeys = new Array<unknown>(rawKeys.length);
		for (let i = 0; i < rawKeys.length; i += 1) {
			const entry = rawKeys[i];
			if (entry && typeof entry === 'object' && Object.getPrototypeOf(entry) === Object.prototype) {
				const clonedEntry: Record<string, unknown> = { ...entry };
				const entryKeys = Object.keys(entry);
				for (let j = 0; j < entryKeys.length; j += 1) {
					const prop = entryKeys[j];
					const child = entry[prop];
					if (!child || typeof child !== 'object') continue;
					clonedEntry[prop] =
						prop === 'pending' && child === source.pending
							? clonedPending
							: cloneInner(child, cleanProto);
				}
				clonedKeys[i] = clonedEntry;
			} else {
				clonedKeys[i] = cloneInner(entry, cleanProto);
			}
		}
		out.keys = clonedKeys;
		const keys = Object.keys(source);
		for (let i = 0; i < keys.length; i += 1) {
			const prop = keys[i];
			if (prop === 'pending' || prop === 'keys') continue;
			const child = source[prop];
			if (child && typeof child === 'object') {
				out[prop] = cloneInner(child, cleanProto);
			}
		}
		return out as T;
	}
	if (cleanProto) {
		const out: Record<string, unknown> = { ...source };
		for (const prop in source) {
			const child = source[prop];
			if (child && typeof child === 'object') {
				const clonedChild = cloneInner(child, cleanProto);
				if (prop === '__proto__') {
					Object.defineProperty(out, '__proto__', {
						value: clonedChild,
						writable: true,
						enumerable: true,
						configurable: true
					});
				} else {
					out[prop] = clonedChild;
				}
			}
		}
		return out as T;
	}
	const out: Record<string, unknown> = { ...source };
	const keys = Object.keys(source);
	for (let i = 0; i < keys.length; i += 1) {
		const prop = keys[i];
		const child = source[prop];
		if (child && typeof child === 'object') {
			const clonedChild = cloneInner(child, cleanProto);
			if (prop === '__proto__') {
				Object.defineProperty(out, '__proto__', {
					value: clonedChild,
					writable: true,
					enumerable: true,
					configurable: true
				});
			} else {
				out[prop] = clonedChild;
			}
		}
	}
	return out as T;
}

const defaultStructuredClone = globalThis.structuredClone;

export function isStructuredCloneSpied(): boolean {
	return globalThis.structuredClone !== defaultStructuredClone;
}

/** Deep-clone plain JSON/kitchen structures in JS, falling back to structuredClone for exotic values. */
export function cloneKitchenValue<T>(value: T): T {
	if (!value || typeof value !== 'object') return value;
	if (isStructuredCloneSpied()) {
		return globalThis.structuredClone(value);
	}
	try {
		return cloneInner(value, isObjectPrototypeClean());
	} catch (error) {
		if (error instanceof RangeError) {
			return globalThis.structuredClone(value);
		}
		throw error;
	}
}

const collectionIndexCache = new WeakMap<
	readonly unknown[],
	Map<string, Record<string, unknown>> | null
>();

function isIdRecord(item: unknown): item is Record<string, unknown> & { id: string } {
	return object(item) && typeof item.id === 'string';
}

function isOptionalEntityArray(path: string): boolean {
	return path === 'kitchen.menus';
}

function indexedById(items: unknown[]): Map<string, Record<string, unknown>> | null {
	const cached = collectionIndexCache.get(items);
	if (cached !== undefined) return cached;
	const map = new Map<string, Record<string, unknown>>();
	for (let index = 0; index < items.length; index += 1) {
		const item = items[index];
		if (!isIdRecord(item) || map.has(item.id)) {
			collectionIndexCache.set(items, null);
			return null;
		}
		map.set(item.id, item);
	}
	collectionIndexCache.set(items, map);
	return map;
}

function isIndexableAppState(state: unknown): state is AppState {
	if (!object(state)) return false;
	const candidate = state as Partial<AppState>;
	return (
		Array.isArray(candidate.pantry) &&
		Array.isArray(candidate.recipes) &&
		Array.isArray(candidate.meals) &&
		Array.isArray(candidate.shopping) &&
		object(candidate.preferences) &&
		indexedById(candidate.pantry) !== null &&
		indexedById(candidate.recipes) !== null &&
		indexedById(candidate.meals) !== null &&
		indexedById(candidate.shopping) !== null
	);
}

function shareCollectionRefsAgainst(
	primaryArr: Array<Record<string, unknown>>,
	targetArr: Array<Record<string, unknown>>,
	fallbackArr?: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
	if (targetArr === primaryArr) return primaryArr;
	if (fallbackArr && targetArr === fallbackArr) return fallbackArr;
	const primaryMap = indexedById(primaryArr);
	const targetMap = indexedById(targetArr);
	if (!primaryMap || !targetMap) return targetArr;
	const fallbackMap = fallbackArr ? indexedById(fallbackArr) : null;
	const sharedArr = new Array<Record<string, unknown>>(targetArr.length);
	const sharedMap = new Map<string, Record<string, unknown>>();
	let matchesPrimaryOrder = targetArr.length === primaryArr.length;
	let matchesFallbackOrder = Boolean(fallbackArr && targetArr.length === fallbackArr.length);
	for (let index = 0; index < targetArr.length; index += 1) {
		const item = targetArr[index];
		const id = item.id as string;
		const primaryItem = primaryMap.get(id);
		let chosen = item;
		if (primaryItem !== undefined && (item === primaryItem || equal(item, primaryItem))) {
			chosen = primaryItem;
		} else if (fallbackMap) {
			const fallbackItem = fallbackMap.get(id);
			if (fallbackItem !== undefined && (item === fallbackItem || equal(item, fallbackItem))) {
				chosen = fallbackItem;
			}
		}
		sharedArr[index] = chosen;
		sharedMap.set(id, chosen);
		if (matchesPrimaryOrder && chosen !== primaryArr[index]) matchesPrimaryOrder = false;
		if (matchesFallbackOrder && fallbackArr && chosen !== fallbackArr[index]) {
			matchesFallbackOrder = false;
		}
	}
	if (matchesPrimaryOrder) return primaryArr;
	if (matchesFallbackOrder && fallbackArr) return fallbackArr;
	collectionIndexCache.set(sharedArr, sharedMap);
	return sharedArr;
}

export function shareStateRefsAgainst(
	primaryRef: AppState,
	targetState: AppState,
	fallbackRef?: AppState
): AppState {
	if (isKitchenValidationSpied() || isStructuredCloneSpied()) return targetState;
	if (targetState === primaryRef) return primaryRef;
	if (fallbackRef && targetState === fallbackRef) return fallbackRef;
	if (!isIndexableAppState(primaryRef) || !isIndexableAppState(targetState)) return targetState;
	const validFallback =
		fallbackRef && fallbackRef !== primaryRef && isIndexableAppState(fallbackRef)
			? fallbackRef
			: undefined;

	const pantry = shareCollectionRefsAgainst(
		primaryRef.pantry as unknown as Array<Record<string, unknown>>,
		targetState.pantry as unknown as Array<Record<string, unknown>>,
		validFallback?.pantry as unknown as Array<Record<string, unknown>> | undefined
	) as unknown as AppState['pantry'];
	const recipes = shareCollectionRefsAgainst(
		primaryRef.recipes as unknown as Array<Record<string, unknown>>,
		targetState.recipes as unknown as Array<Record<string, unknown>>,
		validFallback?.recipes as unknown as Array<Record<string, unknown>> | undefined
	) as unknown as AppState['recipes'];
	const meals = shareCollectionRefsAgainst(
		primaryRef.meals as unknown as Array<Record<string, unknown>>,
		targetState.meals as unknown as Array<Record<string, unknown>>,
		validFallback?.meals as unknown as Array<Record<string, unknown>> | undefined
	) as unknown as AppState['meals'];
	const shopping = shareCollectionRefsAgainst(
		primaryRef.shopping as unknown as Array<Record<string, unknown>>,
		targetState.shopping as unknown as Array<Record<string, unknown>>,
		validFallback?.shopping as unknown as Array<Record<string, unknown>> | undefined
	) as unknown as AppState['shopping'];
	if (validatedImmutableRecipes.has(primaryRef.recipes) && recipes === primaryRef.recipes) {
		validatedImmutableRecipes.add(recipes);
	}

	let preferences = targetState.preferences;
	if (preferences !== primaryRef.preferences) {
		if (equal(preferences, primaryRef.preferences)) {
			preferences = primaryRef.preferences;
		} else if (validFallback && equal(preferences, validFallback.preferences)) {
			preferences = validFallback.preferences;
		}
	}
	let dismissedShopping = targetState.dismissedShopping;
	if (dismissedShopping !== primaryRef.dismissedShopping) {
		if (equal(dismissedShopping, primaryRef.dismissedShopping)) {
			dismissedShopping = primaryRef.dismissedShopping;
		} else if (validFallback && equal(dismissedShopping, validFallback.dismissedShopping)) {
			dismissedShopping = validFallback.dismissedShopping;
		}
	}
	let menus = targetState.menus;
	if (menus !== primaryRef.menus) {
		if (menus && primaryRef.menus) {
			menus = shareCollectionRefsAgainst(
				primaryRef.menus as unknown as Array<Record<string, unknown>>,
				menus as unknown as Array<Record<string, unknown>>,
				validFallback?.menus as unknown as Array<Record<string, unknown>> | undefined
			) as unknown as AppState['menus'];
		} else if (equal(menus, primaryRef.menus)) {
			menus = primaryRef.menus;
		} else if (validFallback && equal(menus, validFallback.menus)) {
			menus = validFallback.menus;
		}
	}

	if (
		pantry === primaryRef.pantry &&
		recipes === primaryRef.recipes &&
		meals === primaryRef.meals &&
		shopping === primaryRef.shopping &&
		preferences === primaryRef.preferences &&
		dismissedShopping === primaryRef.dismissedShopping &&
		menus === primaryRef.menus
	) {
		return primaryRef;
	}
	if (
		validFallback &&
		pantry === validFallback.pantry &&
		recipes === validFallback.recipes &&
		meals === validFallback.meals &&
		shopping === validFallback.shopping &&
		preferences === validFallback.preferences &&
		dismissedShopping === validFallback.dismissedShopping &&
		menus === validFallback.menus
	) {
		return validFallback;
	}
	return {
		...targetState,
		pantry,
		recipes,
		meals,
		shopping,
		preferences,
		...(dismissedShopping !== undefined ? { dismissedShopping } : {}),
		...(menus !== undefined ? { menus } : {})
	};
}

/**
 * Deduplicate unchanged entity and collection references across a journal batch against the first
 * writer's baseline without mutating caller-owned records, so O(W^2) causal checks and O(W) delta
 * compositions skip untouched collections/items via `===` pointer equality and `collectionIndexCache`.
 */
function canonicalizeJournalRecords(records: PendingJournalRecord[]): {
	canonical: PendingJournalRecord[];
	originalByCanonical: Map<PendingJournalRecord, PendingJournalRecord>;
} {
	const originalByCanonical = new Map<PendingJournalRecord, PendingJournalRecord>();
	if (records.length <= 1 || isKitchenValidationSpied() || isStructuredCloneSpied()) {
		return { canonical: records, originalByCanonical };
	}
	const refState = records[0].pending.base;
	if (!isIndexableAppState(refState)) return { canonical: records, originalByCanonical };
	const canonical = records.map((record) => {
		const canonBase = shareStateRefsAgainst(refState, record.pending.base);
		const canonLocal = shareStateRefsAgainst(canonBase, record.pending.local, refState);
		if (canonBase === record.pending.base && canonLocal === record.pending.local) {
			originalByCanonical.set(record, record);
			return record;
		}
		const wrapped: PendingJournalRecord = {
			...record,
			pending: {
				...record.pending,
				base: canonBase,
				local: canonLocal
			}
		};
		originalByCanonical.set(wrapped, record);
		return wrapped;
	});
	return { canonical, originalByCanonical };
}

function forEachUniqueId4(
	m1: Map<string, Record<string, unknown>>,
	m2: Map<string, Record<string, unknown>>,
	m3: Map<string, Record<string, unknown>>,
	m4: Map<string, Record<string, unknown>>,
	visit: (id: string) => void
): void {
	for (const id of m1.keys()) visit(id);
	for (const id of m2.keys()) {
		if (!m1.has(id)) visit(id);
	}
	for (const id of m3.keys()) {
		if (!m1.has(id) && !m2.has(id)) visit(id);
	}
	for (const id of m4.keys()) {
		if (!m1.has(id) && !m2.has(id) && !m3.has(id)) visit(id);
	}
}

function isStringTagArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function tagDeltaKey(rawTag: string): string {
	return normalizeRecipeTagMatchKey(rawTag) || normalizeRecipeTagLabel(rawTag).toLowerCase();
}

function causallyIncludesTagSetDelta(
	oldTags: readonly string[],
	mineTags: readonly string[],
	candidateTags: readonly string[]
): boolean {
	const baseKeys = new Set(oldTags.map(tagDeltaKey).filter(Boolean));
	const mineKeys = new Set(mineTags.map(tagDeltaKey).filter(Boolean));
	const candidateKeys = new Set(candidateTags.map(tagDeltaKey).filter(Boolean));
	for (const key of mineKeys) {
		if (!baseKeys.has(key) && !candidateKeys.has(key)) return false;
	}
	for (const key of baseKeys) {
		if (!mineKeys.has(key) && candidateKeys.has(key)) return false;
	}
	return true;
}

function mergeTagSetDelta(
	oldTags: readonly string[],
	mineTags: readonly string[],
	theirsTags: readonly string[],
	options: { maxItems: number; maxLength: number }
): string[] {
	const baseKeys = new Set(oldTags.map(tagDeltaKey).filter(Boolean));
	const mineEntries: Array<{ key: string; label: string }> = [];
	const mineKeys = new Set<string>();
	for (const raw of mineTags) {
		const label = normalizeRecipeTagLabel(raw);
		if (!label || label.length > options.maxLength) continue;
		const key = tagDeltaKey(label);
		if (!key || mineKeys.has(key)) continue;
		mineKeys.add(key);
		mineEntries.push({ key, label });
	}
	const theirsEntries: Array<{ key: string; label: string }> = [];
	const theirsKeys = new Set<string>();
	for (const raw of theirsTags) {
		const label = normalizeRecipeTagLabel(raw);
		if (!label || label.length > options.maxLength) continue;
		const key = tagDeltaKey(label);
		if (!key || theirsKeys.has(key)) continue;
		theirsKeys.add(key);
		theirsEntries.push({ key, label });
	}
	const removedByMine = new Set<string>();
	for (const key of baseKeys) {
		if (!mineKeys.has(key)) removedByMine.add(key);
	}
	const merged: string[] = [];
	const emitted = new Set<string>();
	for (const entry of theirsEntries) {
		if (removedByMine.has(entry.key) || emitted.has(entry.key)) continue;
		emitted.add(entry.key);
		merged.push(entry.label);
		if (merged.length >= options.maxItems) return merged;
	}
	for (const entry of mineEntries) {
		if (baseKeys.has(entry.key) || emitted.has(entry.key)) continue;
		emitted.add(entry.key);
		merged.push(entry.label);
		if (merged.length >= options.maxItems) return merged;
	}
	return merged;
}

function isRecipeTagsPathSegments(segments: readonly PathSegment[]): boolean {
	return (
		segments.length === 3 &&
		segments[0]?.kind === 'prop' &&
		segments[0].key === 'recipes' &&
		segments[1]?.kind === 'id' &&
		segments[2]?.kind === 'prop' &&
		segments[2].key === 'tags'
	);
}

/**
 * True when `target` already incorporates every change between `base` and `local`, ignoring
 * independent edits or items on untouched fields and peer collections.
 */
export function causallyIncludesDelta(
	base: AppState,
	local: AppState,
	target: AppState,
	skipRecipes = false
): boolean {
	const includes = (
		old: unknown,
		mine: unknown,
		candidate: unknown,
		propKey?: string,
		path = 'kitchen'
	): boolean => {
		if (mine === old || mine === candidate) return true;
		if (skipRecipes && old === base.recipes) return true;
		if (propKey === 'pinnedTags') {
			const oldArr = isStringTagArray(old) ? old : [];
			const mineArr = isStringTagArray(mine) ? mine : mine === undefined ? [] : null;
			const candArr = isStringTagArray(candidate) ? candidate : candidate === undefined ? [] : null;
			if (mineArr && candArr) {
				return causallyIncludesTagSetDelta(oldArr, mineArr, candArr);
			}
		}
		if (object(mine) && object(candidate) && (old === undefined || object(old))) {
			const oldRec = old as Record<string, unknown> | undefined;
			if (oldRec) {
				for (const name in oldRec) {
					if (
						Object.hasOwn(oldRec, name) &&
						!includes(oldRec[name], mine[name], candidate[name], name, `${path}.${name}`)
					) {
						return false;
					}
				}
			}
			for (const name in mine) {
				if (
					Object.hasOwn(mine, name) &&
					!(oldRec && Object.hasOwn(oldRec, name)) &&
					!includes(undefined, mine[name], candidate[name], name, `${path}.${name}`)
				) {
					return false;
				}
			}
			for (const name in candidate) {
				if (
					Object.hasOwn(candidate, name) &&
					!(oldRec && Object.hasOwn(oldRec, name)) &&
					!Object.hasOwn(mine, name) &&
					!includes(undefined, undefined, candidate[name], name, `${path}.${name}`)
				) {
					return false;
				}
			}
			return true;
		}
		if (equal(mine, old)) return true;
		if (equal(mine, candidate)) return true;
		const optionalArray = isOptionalEntityArray(path);
		if (!optionalArray && (mine === undefined || candidate === undefined)) return false;
		if (
			(Array.isArray(mine) && Array.isArray(candidate) && Array.isArray(old)) ||
			(optionalArray &&
				(old === undefined || Array.isArray(old)) &&
				(mine === undefined || Array.isArray(mine)) &&
				(candidate === undefined || Array.isArray(candidate)))
		) {
			if (
				propKey === 'tags' &&
				isStringTagArray(old) &&
				isStringTagArray(mine) &&
				isStringTagArray(candidate)
			) {
				return causallyIncludesTagSetDelta(old, mine, candidate);
			}
			const before = indexedById(Array.isArray(old) ? old : []);
			const left = indexedById(Array.isArray(mine) ? mine : []);
			const right = indexedById(Array.isArray(candidate) ? candidate : []);
			if (before && left && right) {
				for (const [id, oldItem] of before) {
					const myItem = left.get(id);
					if (myItem === oldItem) continue;
					if (!includes(oldItem, myItem, right.get(id), undefined, `${path}[${id}]`)) return false;
				}
				for (const [id, myItem] of left) {
					if (before.has(id)) continue;
					if (!includes(undefined, myItem, right.get(id), undefined, `${path}[${id}]`))
						return false;
				}
				return true;
			}
		}
		return false;
	};
	return includes(base, local, target);
}

function hasEqualConcurrentPantryQuantityEdit(
	base: unknown,
	local: unknown,
	remote: unknown
): boolean {
	if (!Array.isArray(base) || !Array.isArray(local) || !Array.isArray(remote)) return false;
	const before = indexedById(base);
	const left = indexedById(local);
	const right = indexedById(remote);
	if (!before || !left || !right) return false;
	for (const id of before.keys()) {
		const oldQuantity = before.get(id)?.quantity;
		const localQuantity = left.get(id)?.quantity;
		const remoteQuantity = right.get(id)?.quantity;
		if (
			typeof oldQuantity === 'number' &&
			typeof localQuantity === 'number' &&
			typeof remoteQuantity === 'number' &&
			!equal(localQuantity, oldQuantity) &&
			!equal(remoteQuantity, oldQuantity) &&
			equal(localQuantity, remoteQuantity)
		)
			return true;
	}
	return false;
}

function hasEqualConcurrentPantryItemQuantityEdit(
	base: unknown,
	local: unknown,
	remote: unknown
): boolean {
	if (!object(base) || !object(local) || !object(remote)) return false;
	const oldQuantity = base.quantity;
	const localQuantity = local.quantity;
	const remoteQuantity = remote.quantity;
	return (
		typeof oldQuantity === 'number' &&
		typeof localQuantity === 'number' &&
		typeof remoteQuantity === 'number' &&
		!equal(localQuantity, oldQuantity) &&
		!equal(remoteQuantity, oldQuantity) &&
		equal(localQuantity, remoteQuantity)
	);
}

function describeMealRecipe(snapshot: AppState, mealId: string, recipeId: string): string {
	const mealExists = snapshot.meals.some((meal) => meal.id === mealId);
	const recipe = snapshot.recipes.find((item) => item.id === recipeId);
	return `${mealExists ? 'Meal planned' : 'Meal not planned'}; ${recipe ? `recipe available: ${recipe.title}` : 'recipe removed'}`;
}

function roundPantryQuantity(value: number): number {
	const rounded = Math.round(value * 1_000_000) / 1_000_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

type MealPantryDeductionDelta = {
	pantryId: string;
	name: string;
	unit: string;
	category?: string;
	location?: string;
	expires?: string;
	minQuantity?: number;
	baseQuantity: number;
	targetQuantity: number;
	delta: number;
};

function normalizeDeductionName(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeMealPantryDeductionDeltas(
	baseMeal: Meal | undefined,
	meal: Meal
): MealPantryDeductionDelta[] {
	const baseEntries = baseMeal?.completedAt
		? (baseMeal.pantryDeductions ?? []).filter(
				(entry) => Number.isFinite(entry.quantity) && entry.quantity > 0
			)
		: [];
	const targetEntries = meal.completedAt
		? (meal.pantryDeductions ?? []).filter(
				(entry) => Number.isFinite(entry.quantity) && entry.quantity > 0
			)
		: [];
	if (!baseEntries.length && !targetEntries.length) return [];

	const orderedIds: string[] = [];
	const seenIds = new Set<string>();
	for (const entry of targetEntries) {
		if (!seenIds.has(entry.pantryId)) {
			seenIds.add(entry.pantryId);
			orderedIds.push(entry.pantryId);
		}
	}
	for (const entry of baseEntries) {
		if (!seenIds.has(entry.pantryId)) {
			seenIds.add(entry.pantryId);
			orderedIds.push(entry.pantryId);
		}
	}

	const deltas: MealPantryDeductionDelta[] = [];
	for (const pantryId of orderedIds) {
		const targetForId = targetEntries.filter((entry) => entry.pantryId === pantryId);
		const baseForId = baseEntries.filter((entry) => entry.pantryId === pantryId);
		const primaryTarget = targetForId[0];
		const primaryBase = baseForId[0];

		if (
			primaryTarget &&
			primaryBase &&
			(normalizeDeductionName(primaryTarget.name) !== normalizeDeductionName(primaryBase.name) ||
				convertCompatibleQuantity(primaryBase.quantity, primaryBase.unit, primaryTarget.unit) ===
					undefined)
		) {
			let baseQty = 0;
			for (const entry of baseForId) {
				const converted = convertCompatibleQuantity(entry.quantity, entry.unit, primaryBase.unit);
				baseQty = roundPantryQuantity(baseQty + (converted ?? entry.quantity));
			}
			let targetQty = 0;
			for (const entry of targetForId) {
				const converted = convertCompatibleQuantity(entry.quantity, entry.unit, primaryTarget.unit);
				targetQty = roundPantryQuantity(targetQty + (converted ?? entry.quantity));
			}
			if (baseQty > 0) {
				deltas.push({
					pantryId,
					name: primaryBase.name,
					unit: primaryBase.unit,
					...(primaryBase.category !== undefined ? { category: primaryBase.category } : {}),
					...(primaryBase.location !== undefined ? { location: primaryBase.location } : {}),
					...(primaryBase.expires !== undefined ? { expires: primaryBase.expires } : {}),
					...(primaryBase.minQuantity !== undefined
						? { minQuantity: primaryBase.minQuantity }
						: {}),
					baseQuantity: baseQty,
					targetQuantity: 0,
					delta: -baseQty
				});
			}
			if (targetQty > 0) {
				deltas.push({
					pantryId,
					name: primaryTarget.name,
					unit: primaryTarget.unit,
					...(primaryTarget.category !== undefined ? { category: primaryTarget.category } : {}),
					...(primaryTarget.location !== undefined ? { location: primaryTarget.location } : {}),
					...(primaryTarget.expires !== undefined ? { expires: primaryTarget.expires } : {}),
					...(primaryTarget.minQuantity !== undefined
						? { minQuantity: primaryTarget.minQuantity }
						: {}),
					baseQuantity: 0,
					targetQuantity: targetQty,
					delta: targetQty
				});
			}
			continue;
		}

		const ref = (primaryTarget ?? primaryBase)!;
		let baseQuantity = 0;
		for (const entry of baseForId) {
			const converted = convertCompatibleQuantity(entry.quantity, entry.unit, ref.unit);
			baseQuantity = roundPantryQuantity(baseQuantity + (converted ?? entry.quantity));
		}
		let targetQuantity = 0;
		for (const entry of targetForId) {
			const converted = convertCompatibleQuantity(entry.quantity, entry.unit, ref.unit);
			targetQuantity = roundPantryQuantity(targetQuantity + (converted ?? entry.quantity));
		}
		const rawDelta = targetQuantity - baseQuantity;
		const delta = Math.abs(rawDelta) <= 1e-9 ? 0 : roundPantryQuantity(rawDelta);
		deltas.push({
			pantryId,
			name: ref.name,
			unit: ref.unit,
			...(ref.category !== undefined ? { category: ref.category } : {}),
			...(ref.location !== undefined ? { location: ref.location } : {}),
			...(ref.expires !== undefined ? { expires: ref.expires } : {}),
			...(ref.minQuantity !== undefined ? { minQuantity: ref.minQuantity } : {}),
			baseQuantity,
			targetQuantity,
			delta
		});
	}
	return deltas;
}

function hasMealPantryDeductionChange(baseMeal: Meal | undefined, meal: Meal): boolean {
	const deltas = computeMealPantryDeductionDeltas(baseMeal, meal);
	if (!deltas.length) return false;
	if (deltas.some((entry) => entry.delta !== 0)) return true;
	return Boolean(
		baseMeal?.completedAt &&
		meal.completedAt &&
		baseMeal.completedAt !== meal.completedAt &&
		deltas.some((entry) => entry.baseQuantity > 0)
	);
}

function hasCompletedMealWithDeductions(meals: readonly Meal[]): boolean {
	for (let i = 0; i < meals.length; i += 1) {
		const meal = meals[i];
		if (meal.completedAt && meal.pantryDeductions?.length) return true;
	}
	return false;
}

function newlyCompletedMeals(base: AppState, snapshot: AppState): Meal[] {
	if (
		snapshot.meals === base.meals ||
		(!hasCompletedMealWithDeductions(base.meals) && !hasCompletedMealWithDeductions(snapshot.meals))
	) {
		return [];
	}
	const baseById =
		(indexedById(base.meals) as Map<string, Meal> | null) ??
		new Map(base.meals.map((meal) => [meal.id, meal]));
	return snapshot.meals.filter((meal) => hasMealPantryDeductionChange(baseById.get(meal.id), meal));
}

function restoreMealPantryDeductions(base: AppState, snapshot: AppState): AppState {
	const changedMeals = newlyCompletedMeals(base, snapshot);
	if (!changedMeals.length) return snapshot;
	const restored = cloneKitchenValue(snapshot);
	const baseMealsById =
		(indexedById(base.meals) as Map<string, Meal> | null) ??
		new Map(base.meals.map((meal) => [meal.id, meal]));
	const baseById = new Map(base.pantry.map((item) => [item.id, item]));
	const pantryById = new Map(restored.pantry.map((item) => [item.id, item]));
	const restoredIds = new Set<string>();
	const peakExtraById = new Map<string, number>();
	const removeRecreatedIds = new Set<string>();

	for (const meal of changedMeals) {
		const baseMeal = baseMealsById.get(meal.id);
		const mealReopenedOrRecooked = Boolean(
			baseMeal?.completedAt && baseMeal.completedAt !== meal.completedAt
		);
		const deltas = computeMealPantryDeductionDeltas(baseMeal, meal);
		for (const entry of deltas) {
			const target = pantryById.get(entry.pantryId);
			if (!target) continue;
			if (
				entry.delta < 0 &&
				normalizeDeductionName(target.name) !== normalizeDeductionName(entry.name)
			) {
				continue;
			}

			if (mealReopenedOrRecooked && entry.baseQuantity > 0) {
				const baseInTarget = convertCompatibleQuantity(entry.baseQuantity, entry.unit, target.unit);
				if (baseInTarget !== undefined && baseInTarget > 0) {
					peakExtraById.set(
						entry.pantryId,
						roundPantryQuantity((peakExtraById.get(entry.pantryId) ?? 0) + baseInTarget)
					);
				}
			}

			if (entry.delta !== 0) {
				const absDelta = convertCompatibleQuantity(Math.abs(entry.delta), entry.unit, target.unit);
				if (absDelta === undefined) continue;
				const signedDelta = entry.delta > 0 ? absDelta : -absDelta;
				const nextRaw = target.quantity + signedDelta;
				target.quantity =
					Math.abs(nextRaw) <= 1e-9
						? 0
						: roundPantryQuantity(Math.max(0, Math.min(1_000_000, nextRaw)));
				if (entry.delta < 0 && target.quantity === 0 && !baseById.has(entry.pantryId)) {
					removeRecreatedIds.add(entry.pantryId);
				} else if (target.quantity > 0) {
					removeRecreatedIds.delete(entry.pantryId);
				}
			}
			restoredIds.add(entry.pantryId);
		}
	}

	if (removeRecreatedIds.size > 0) {
		restored.pantry = restored.pantry.filter(
			(item) => !removeRecreatedIds.has(item.id) || item.quantity > 0
		);
	}

	for (const pantryId of restoredIds) {
		if (removeRecreatedIds.has(pantryId) && (pantryById.get(pantryId)?.quantity ?? 0) === 0) {
			continue;
		}
		const target = pantryById.get(pantryId);
		const baseItem = baseById.get(pantryId);
		if (target && baseItem && target.restockQuantity !== baseItem.restockQuantity) {
			const baseRestock =
				baseItem.restockQuantity !== undefined && Number.isFinite(baseItem.restockQuantity)
					? baseItem.restockQuantity
					: 0;
			const autoBaseline = Math.max(
				baseRestock,
				roundPantryQuantity(Math.min(1_000_000, target.quantity))
			);
			const peakExtra = peakExtraById.get(pantryId) ?? 0;
			const peakBaseline =
				peakExtra > 0
					? Math.max(
							baseRestock,
							roundPantryQuantity(Math.min(1_000_000, target.quantity + peakExtra))
						)
					: autoBaseline;
			if (
				(autoBaseline > 0 && target.restockQuantity === autoBaseline) ||
				(peakBaseline > 0 && target.restockQuantity === peakBaseline)
			) {
				if (baseItem.restockQuantity !== undefined) {
					target.restockQuantity = baseItem.restockQuantity;
				} else {
					delete target.restockQuantity;
				}
			}
		}
	}
	return restored;
}

const isMealPlanScopeKey = (sourceKey: unknown): sourceKey is string =>
	typeof sourceKey === 'string' &&
	(sourceKey.startsWith('week:') || Boolean(parseMealPlanScope(sourceKey)));

const parseValidMealPlanScope = (sourceKey: unknown) =>
	typeof sourceKey === 'string' ? parseMealPlanScope(sourceKey) : undefined;

function localDateKeyForSync(value: Date): string {
	return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

function refreshMergedMealPlanScope(
	state: AppState,
	sourceKey: string,
	now: Date = new Date()
): void {
	const next = refreshMealPlanScope(state, sourceKey, now);
	if (next !== state) {
		state.shopping = next.shopping;
	}
}

function refreshMergedMealPlanScopes(
	state: AppState,
	scopeKeys: Iterable<string>,
	now: Date = new Date()
): void {
	const next = refreshMealPlanScopes(state, scopeKeys, now);
	if (next !== state) {
		state.shopping = next.shopping;
	}
}

const isShoppingEntityPath = /^kitchen\.shopping\[[^\]]+\]$/;
const isMealEntityPath = /^kitchen\.meals\[[^\]]+\]$/;

type PathSegment = { kind: 'prop'; key: string } | { kind: 'id'; id: string };
type DetailedConflict = SyncConflict & {
	segments: PathSegment[];
	orphanedMeal?: { mealId: string; recipeId: string };
	pantryDeduction?: { pantryId: string };
};
export type KitchenSyncResult = {
	state: AppState;
	etag: string;
	conflicts: SyncConflict[];
	saved: boolean;
	staleEtag?: boolean;
	remoteState?: AppState;
};

function readChild(source: unknown, segment: PathSegment): unknown {
	if (segment.kind === 'prop') return object(source) ? source[segment.key] : undefined;
	if (!Array.isArray(source)) return undefined;
	const indexed = indexedById(source);
	if (indexed) return indexed.get(segment.id);
	return source.find((item) => object(item) && item.id === segment.id);
}

function assignChild(target: unknown, segment: PathSegment, value: unknown): void {
	if (segment.kind === 'prop') {
		if (!object(target)) return;
		if (value === undefined) delete target[segment.key];
		else target[segment.key] = cloneKitchenValue(value);
		return;
	}
	if (!Array.isArray(target)) return;
	collectionIndexCache.delete(target);
	const index = target.findIndex((item) => object(item) && item.id === segment.id);
	if (value === undefined) {
		if (index !== -1) target.splice(index, 1);
	} else if (index !== -1) {
		target[index] = cloneKitchenValue(value);
	} else {
		target.push(cloneKitchenValue(value));
	}
}

function matchesNextContainer(value: unknown, next: PathSegment): boolean {
	return next.kind === 'prop' ? object(value) : Array.isArray(value);
}

function getAtSegments(root: AppState, segments: PathSegment[]): unknown {
	let current: unknown = root;
	for (const segment of segments) {
		current = readChild(current, segment);
		if (current === undefined) return undefined;
	}
	return cloneKitchenValue(current);
}

function restoreFromRemote(state: AppState, remote: AppState, segments: PathSegment[]): void {
	if (!segments.length) return;
	let stateCurrent: unknown = state;
	let remoteCurrent: unknown = remote;
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index];
		const remoteChild = readChild(remoteCurrent, segment);
		if (index === segments.length - 1) {
			assignChild(stateCurrent, segment, remoteChild);
			return;
		}
		const nextSegment = segments[index + 1];
		const stateChild = readChild(stateCurrent, segment);
		if (
			!matchesNextContainer(remoteChild, nextSegment) ||
			!matchesNextContainer(stateChild, nextSegment)
		) {
			assignChild(stateCurrent, segment, remoteChild);
			return;
		}
		stateCurrent = stateChild;
		remoteCurrent = remoteChild;
	}
}

function assignAtSegments(
	state: AppState,
	segments: PathSegment[],
	value: unknown,
	remote?: AppState
): void {
	if (!segments.length) return;
	let stateCurrent: unknown = state;
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index];
		if (index === segments.length - 1) {
			assignChild(stateCurrent, segment, value);
			if (
				value === undefined &&
				segments.length === 3 &&
				segments[0].kind === 'prop' &&
				segments[0].key === 'preferences' &&
				segments[1].kind === 'prop' &&
				(segments[1].key === 'ratings' || segments[1].key === 'reasoning') &&
				object(stateCurrent) &&
				Object.keys(stateCurrent).length === 0 &&
				(!remote || (remote.preferences as Record<string, unknown>)[segments[1].key] === undefined)
			) {
				delete (state.preferences as Record<string, unknown>)[segments[1].key];
			}
			if (
				value === undefined &&
				segments.length === 3 &&
				segments[0].kind === 'prop' &&
				segments[0].key === 'dismissedShopping' &&
				segments[1].kind === 'prop' &&
				object(stateCurrent) &&
				Object.keys(stateCurrent).length === 0 &&
				(!remote?.dismissedShopping || remote.dismissedShopping[segments[1].key] === undefined)
			) {
				delete (state.dismissedShopping as Record<string, unknown>)[segments[1].key];
				if (
					state.dismissedShopping &&
					Object.keys(state.dismissedShopping).length === 0 &&
					(!remote || remote.dismissedShopping === undefined)
				) {
					delete state.dismissedShopping;
				}
			}
			return;
		}
		const nextSegment = segments[index + 1];
		let stateChild = readChild(stateCurrent, segment);
		if (!matchesNextContainer(stateChild, nextSegment)) {
			if (value === undefined || nextSegment.kind !== 'prop') return;
			assignChild(stateCurrent, segment, {});
			stateChild = readChild(stateCurrent, segment);
			if (!matchesNextContainer(stateChild, nextSegment)) return;
		}
		stateCurrent = stateChild;
	}
}

function segmentsStartWith(prefix: PathSegment[], full: PathSegment[]): boolean {
	if (prefix.length > full.length) return false;
	return prefix.every((segment, index) => {
		const other = full[index];
		return segment.kind === 'prop'
			? other.kind === 'prop' && segment.key === other.key
			: other.kind === 'id' && segment.id === other.id;
	});
}

const immutableRecipeIdsCache = new WeakMap<readonly unknown[], ReadonlySet<string>>();

function getStateRecipeIdSet(recipes: AppState['recipes']): Set<string> {
	if (validatedImmutableRecipes.has(recipes)) {
		let cached = immutableRecipeIdsCache.get(recipes);
		if (!cached) {
			cached = new Set(recipes.map((recipe) => recipe.id));
			immutableRecipeIdsCache.set(recipes, cached);
		}
		return new Set(cached);
	}
	return new Set(recipes.map((recipe) => recipe.id));
}

function reconcileOrphanedMeals(
	state: AppState,
	localBranch: AppState,
	remoteBranch: AppState,
	conflicts: DetailedConflict[],
	prefer?: 'local' | 'remote'
): void {
	if (!state.meals.length) return;
	// Deleting a recipe while someone plans it must never create an orphaned meal.
	const cachedImmutableIds = validatedImmutableRecipes.has(state.recipes)
		? (immutableRecipeIdsCache.get(state.recipes) ??
			(() => {
				const built = new Set(state.recipes.map((recipe) => recipe.id));
				immutableRecipeIdsCache.set(state.recipes, built);
				return built;
			})())
		: null;
	if (
		cachedImmutableIds &&
		state.meals.every((meal) => !meal.recipeId || cachedImmutableIds.has(meal.recipeId))
	) {
		return;
	}
	const recipeIds = getStateRecipeIdSet(state.recipes);
	for (const meal of state.meals.filter(
		(meal) => Boolean(meal.recipeId) && !recipeIds.has(meal.recipeId!)
	)) {
		const mealRecipeId = meal.recipeId!;
		conflicts.push({
			path: `kitchen.meals[${meal.id}].recipeId`,
			local: describeMealRecipe(localBranch, meal.id, mealRecipeId),
			remote: describeMealRecipe(remoteBranch, meal.id, mealRecipeId),
			segments: [
				{ kind: 'prop', key: 'meals' },
				{ kind: 'id', id: meal.id },
				{ kind: 'prop', key: 'recipeId' }
			],
			orphanedMeal: { mealId: meal.id, recipeId: mealRecipeId }
		});
		// Keep the complete proposed meal available for review and backup until a choice is made.
		const candidates = prefer
			? (prefer === 'local' ? localBranch : remoteBranch).recipes
			: [...localBranch.recipes, ...remoteBranch.recipes];
		const recipe = candidates.find((item) => item.id === mealRecipeId);
		if (recipe) {
			if (!recipeIds.has(recipe.id)) {
				state.recipes = [...state.recipes, structuredClone(recipe)];
			}
			recipeIds.add(recipe.id);
		}
	}
	state.meals = state.meals.filter((meal) => !meal.recipeId || recipeIds.has(meal.recipeId));
}

function normalizeMergedMeals(meals: Meal[]): Meal[] {
	const normalized: Meal[] = [];
	for (const meal of meals) {
		const recipeId =
			typeof meal.recipeId === 'string'
				? meal.recipeId.trim().slice(0, 100) || undefined
				: undefined;
		const note =
			typeof meal.note === 'string' ? meal.note.trim().slice(0, 200) || undefined : undefined;
		if (!recipeId && !note) continue;
		const servings =
			recipeId !== undefined
				? typeof meal.servings === 'number' && Number.isFinite(meal.servings)
					? Math.round(Math.min(10_000, Math.max(1, meal.servings)))
					: 2
				: typeof meal.servings === 'number' && Number.isFinite(meal.servings)
					? Math.round(Math.min(10_000, Math.max(1, meal.servings)))
					: undefined;
		const completedAt =
			recipeId !== undefined && typeof meal.completedAt === 'string' && meal.completedAt.trim()
				? meal.completedAt
				: undefined;
		const leftoverServings =
			completedAt !== undefined &&
			servings !== undefined &&
			typeof meal.leftoverServings === 'number' &&
			Number.isFinite(meal.leftoverServings)
				? clampLeftoverServings(meal.leftoverServings, servings)
				: undefined;
		const pantryDeductions =
			completedAt !== undefined && meal.pantryDeductions?.length
				? meal.pantryDeductions
				: undefined;
		const retiredShopping =
			completedAt !== undefined && meal.retiredShopping?.length ? meal.retiredShopping : undefined;
		const sample = typeof meal.sample === 'boolean' ? meal.sample : undefined;

		if (
			recipeId === meal.recipeId &&
			'recipeId' in meal === (recipeId !== undefined) &&
			servings === meal.servings &&
			'servings' in meal === (servings !== undefined) &&
			note === meal.note &&
			'note' in meal === (note !== undefined) &&
			completedAt === meal.completedAt &&
			'completedAt' in meal === (completedAt !== undefined) &&
			leftoverServings === meal.leftoverServings &&
			'leftoverServings' in meal === (leftoverServings !== undefined) &&
			pantryDeductions === meal.pantryDeductions &&
			'pantryDeductions' in meal === (pantryDeductions !== undefined) &&
			retiredShopping === meal.retiredShopping &&
			'retiredShopping' in meal === (retiredShopping !== undefined) &&
			sample === meal.sample &&
			'sample' in meal === (sample !== undefined)
		) {
			normalized.push(meal);
			continue;
		}

		normalized.push({
			id: meal.id,
			date: meal.date,
			slot: meal.slot,
			...(recipeId !== undefined ? { recipeId } : {}),
			...(servings !== undefined ? { servings } : {}),
			...(note !== undefined ? { note } : {}),
			...(completedAt !== undefined ? { completedAt } : {}),
			...(leftoverServings !== undefined ? { leftoverServings } : {}),
			...(pantryDeductions !== undefined ? { pantryDeductions } : {}),
			...(retiredShopping !== undefined ? { retiredShopping } : {}),
			...(sample !== undefined ? { sample } : {})
		});
	}
	return normalized;
}

type MealDeductionOrigin = 'local' | 'remote' | 'shared';

type PantryChoiceOutcome = {
	item: Ingredient | undefined;
	orderedMeals: Meal[];
	deductionsByMealId: Map<string, PantryDeduction[]>;
};

function equalDeductionsMap(
	left: Map<string, PantryDeduction[]>,
	right: Map<string, PantryDeduction[]>
): boolean {
	if (left.size !== right.size) return false;
	for (const [mealId, leftEntries] of left) {
		const rightEntries = right.get(mealId);
		if (!rightEntries || !equal(leftEntries, rightEntries)) return false;
	}
	return true;
}

function buildMealLabels(
	meals: Meal[],
	recipesById: Map<string, { title: string }>
): Map<string, string> {
	const baseLabels = new Map<string, string>();
	const counts = new Map<string, number>();
	for (const meal of meals) {
		const title =
			(meal.recipeId ? recipesById.get(meal.recipeId)?.title?.trim() : undefined) ||
			meal.note?.trim();
		const schedule = [meal.date, meal.slot].filter(Boolean).join(' ');
		const base = `${schedule}${title ? `${schedule ? ' ' : ''}(${title})` : ''}`.trim() || meal.id;
		baseLabels.set(meal.id, base);
		counts.set(base, (counts.get(base) ?? 0) + 1);
	}
	const labels = new Map<string, string>();
	for (const meal of meals) {
		const base = baseLabels.get(meal.id)!;
		labels.set(meal.id, (counts.get(base) ?? 0) > 1 ? `${base} [${meal.id}]` : base);
	}
	return labels;
}

function describePantryDeductionOutcome(
	outcome: PantryChoiceOutcome,
	originalMeals: Meal[],
	pantryId: string,
	mealLabels: Map<string, string>
): string {
	const stockText = outcome.item
		? `${outcome.item.quantity}${outcome.item.unit ? ` ${outcome.item.unit}` : ''} remaining`
		: 'Removed';
	const originalById = new Map(originalMeals.map((meal) => [meal.id, meal]));
	const clauses = outcome.orderedMeals.map((meal) => {
		const original = originalById.get(meal.id) ?? meal;
		const requestedEntries = (original.pantryDeductions ?? []).filter(
			(entry) =>
				entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
		);
		const unit = requestedEntries[0]?.unit ?? outcome.item?.unit ?? '';
		let requestedQty = 0;
		for (const entry of requestedEntries) {
			const converted = unit
				? convertCompatibleQuantity(entry.quantity, entry.unit, unit)
				: entry.quantity;
			requestedQty = roundPantryQuantity(requestedQty + (converted ?? entry.quantity));
		}
		const honoredEntries = outcome.deductionsByMealId.get(meal.id) ?? [];
		let honoredQty = 0;
		for (const entry of honoredEntries) {
			const converted = unit
				? convertCompatibleQuantity(entry.quantity, entry.unit, unit)
				: entry.quantity;
			honoredQty = roundPantryQuantity(honoredQty + (converted ?? entry.quantity));
		}
		const unitSuffix = unit ? ` ${unit}` : '';
		const label = mealLabels.get(meal.id) ?? meal.id;
		if (!(honoredQty > 0)) {
			return `no deduction for ${label}`;
		}
		if (equal(honoredQty, requestedQty)) {
			return `deduct ${honoredQty}${unitSuffix} for ${label}`;
		}
		return `deduct ${honoredQty} of ${requestedQty}${unitSuffix} for ${label}`;
	});
	return clauses.length ? `${stockText}; ${clauses.join('; ')}` : stockText;
}

function withDeductedRestockBaseline(
	lot: Ingredient,
	nextQuantity: number,
	preserveRestockBaseline: boolean,
	extraRestockFloor = 0
): Ingredient {
	if (!preserveRestockBaseline || (!(nextQuantity < lot.quantity) && !(extraRestockFloor > 0))) {
		return { ...lot, quantity: nextQuantity };
	}
	const baseline = Math.max(
		lot.restockQuantity !== undefined && Number.isFinite(lot.restockQuantity)
			? lot.restockQuantity
			: 0,
		roundPantryQuantity(Math.min(1_000_000, lot.quantity + Math.max(0, extraRestockFloor)))
	);
	return {
		...lot,
		quantity: nextQuantity,
		...(baseline > 0 ? { restockQuantity: baseline } : {})
	};
}

function allocateDeductionsAgainstLot(
	lot: Ingredient | undefined,
	orderedMeals: Meal[],
	pantryId: string,
	options?: {
		deleteAfter?: boolean;
		allowedMealIds?: Set<string>;
		preserveRestockBaseline?: boolean;
		extraRestockFloor?: number;
	}
): PantryChoiceOutcome {
	const deductionsByMealId = new Map<string, PantryDeduction[]>();
	if (!lot) {
		for (const meal of orderedMeals) deductionsByMealId.set(meal.id, []);
		return { item: undefined, orderedMeals, deductionsByMealId };
	}
	let available = lot.quantity;
	for (const meal of orderedMeals) {
		if (options?.allowedMealIds && !options.allowedMealIds.has(meal.id)) {
			deductionsByMealId.set(meal.id, []);
			continue;
		}
		const honored: PantryDeduction[] = [];
		for (const deduction of meal.pantryDeductions ?? []) {
			if (
				deduction.pantryId !== pantryId ||
				!Number.isFinite(deduction.quantity) ||
				!(deduction.quantity > 0)
			) {
				continue;
			}
			const deltaInLot = convertCompatibleQuantity(deduction.quantity, deduction.unit, lot.unit);
			if (deltaInLot === undefined || !(available > 1e-9)) {
				continue;
			}
			if (deltaInLot <= available + 1e-9) {
				honored.push({ ...deduction });
				const diff = available - deltaInLot;
				available = Math.abs(diff) <= 1e-9 ? 0 : roundPantryQuantity(Math.max(0, diff));
			} else {
				const inDeductionUnit = convertCompatibleQuantity(available, lot.unit, deduction.unit);
				available = 0;
				const honoredQty =
					inDeductionUnit !== undefined ? roundPantryQuantity(Math.max(0, inDeductionUnit)) : 0;
				if (honoredQty > 0) {
					honored.push({ ...deduction, quantity: honoredQty });
				}
			}
		}
		deductionsByMealId.set(meal.id, honored);
	}
	return {
		item: options?.deleteAfter
			? undefined
			: withDeductedRestockBaseline(
					lot,
					available,
					Boolean(options?.preserveRestockBaseline),
					options?.extraRestockFloor ?? 0
				),
		orderedMeals,
		deductionsByMealId
	};
}

function allMealDeductionsHonoredInFull(
	outcome: PantryChoiceOutcome,
	meals: Meal[],
	pantryId: string
): boolean {
	for (const meal of meals) {
		const expected = (meal.pantryDeductions ?? []).filter(
			(entry) =>
				entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
		);
		const actual = outcome.deductionsByMealId.get(meal.id) ?? [];
		if (!equal(actual, expected)) return false;
	}
	return true;
}

function applyDeductionReplacementsToMeals(
	meals: Meal[],
	replacementsByMealId: Map<string, Map<string, PantryDeduction[]>>
): Meal[] {
	if (!replacementsByMealId.size) return meals;
	return meals.map((meal) => {
		const replacements = replacementsByMealId.get(meal.id);
		if (!replacements?.size || !meal.pantryDeductions?.length) return meal;
		const emittedPantryIds = new Set<string>();
		const nextDeductions: PantryDeduction[] = [];
		for (const deduction of meal.pantryDeductions) {
			if (!replacements.has(deduction.pantryId)) {
				nextDeductions.push({ ...deduction });
				continue;
			}
			if (emittedPantryIds.has(deduction.pantryId)) continue;
			emittedPantryIds.add(deduction.pantryId);
			for (const entry of replacements.get(deduction.pantryId)!) {
				nextDeductions.push({ ...entry });
			}
		}
		if (equal(nextDeductions, meal.pantryDeductions)) return meal;
		const nextMeal: Meal = { ...meal };
		if (nextDeductions.length) {
			nextMeal.pantryDeductions = nextDeductions;
		} else {
			delete nextMeal.pantryDeductions;
		}
		return nextMeal;
	});
}

function reconcileMealPantryDeductions(
	pantry: Ingredient[],
	meals: Meal[],
	acceptedNewCompletions: Meal[],
	options: {
		base: AppState;
		local: AppState;
		remote: AppState;
		localNormalized: AppState;
		remoteNormalized: AppState;
		recipes: Array<{ id: string; title: string }>;
		prefer?: 'local' | 'remote';
		conflicts: DetailedConflict[];
	}
): { pantry: Ingredient[]; meals: Meal[]; reconciledPantryIds: Set<string> } {
	const reconciledPantryIds = new Set<string>();
	if (!acceptedNewCompletions.length) {
		return { pantry, meals, reconciledPantryIds };
	}

	const { base, local, remote, localNormalized, remoteNormalized, recipes, prefer, conflicts } =
		options;
	let resultPantry = pantry.map((item) => ({ ...item }));
	let pantryById = new Map(resultPantry.map((item) => [item.id, item]));
	const baseMealsById =
		(indexedById(base.meals) as Map<string, Meal> | null) ??
		new Map(base.meals.map((meal) => [meal.id, meal]));
	const baseById = new Map(base.pantry.map((item) => [item.id, item]));
	const localById = new Map(local.pantry.map((item) => [item.id, item]));
	const remoteById = new Map(remote.pantry.map((item) => [item.id, item]));
	const localPreById = new Map(localNormalized.pantry.map((item) => [item.id, item]));
	const remotePreById = new Map(remoteNormalized.pantry.map((item) => [item.id, item]));
	const localMealsById = new Map(local.meals.map((meal) => [meal.id, meal]));
	const remoteMealsById = new Map(remote.meals.map((meal) => [meal.id, meal]));

	const deltasByMealId = new Map<string, MealPantryDeductionDelta[]>();
	for (const meal of acceptedNewCompletions) {
		deltasByMealId.set(meal.id, computeMealPantryDeductionDeltas(baseMealsById.get(meal.id), meal));
	}

	// Phase 1: Reconcile negative deltas (reopen / note-conversion / downscale credits) and
	// zero-delta reopen-and-recook restock baselines onto merged pantry stock first.
	for (const meal of acceptedNewCompletions) {
		const baseMeal = baseMealsById.get(meal.id);
		const localMeal = localMealsById.get(meal.id);
		const remoteMeal = remoteMealsById.get(meal.id);
		const localDeltas = localMeal ? computeMealPantryDeductionDeltas(baseMeal, localMeal) : [];
		const remoteDeltas = remoteMeal ? computeMealPantryDeductionDeltas(baseMeal, remoteMeal) : [];

		for (const entry of deltasByMealId.get(meal.id) ?? []) {
			if (entry.delta < 0) {
				const creditQty = roundPantryQuantity(-entry.delta);
				if (!(creditQty > 0)) continue;
				const localCredited = localDeltas.some((d) => d.pantryId === entry.pantryId && d.delta < 0);
				const remoteCredited = remoteDeltas.some(
					(d) => d.pantryId === entry.pantryId && d.delta < 0
				);
				const creditingBranch: 'local' | 'remote' =
					localCredited && !remoteCredited
						? 'local'
						: remoteCredited && !localCredited
							? 'remote'
							: prefer === 'local'
								? 'local'
								: 'remote';
				const creditingPost =
					creditingBranch === 'local'
						? localById.get(entry.pantryId)
						: remoteById.get(entry.pantryId);
				const otherPre =
					creditingBranch === 'local'
						? remotePreById.get(entry.pantryId)
						: localPreById.get(entry.pantryId);
				const baseItem = baseById.get(entry.pantryId);

				const target = pantryById.get(entry.pantryId);
				if (!target && !creditingPost) {
					continue;
				}
				if (target && normalizeDeductionName(target.name) === normalizeDeductionName(entry.name)) {
					const fullCreditInTarget = convertCompatibleQuantity(creditQty, entry.unit, target.unit);
					if (fullCreditInTarget !== undefined && fullCreditInTarget > 0) {
						let effectiveCredit = fullCreditInTarget;
						if (
							creditingPost &&
							normalizeDeductionName(creditingPost.name) === normalizeDeductionName(entry.name) &&
							equal(otherPre, baseItem)
						) {
							const postInTarget = convertCompatibleQuantity(
								creditingPost.quantity,
								creditingPost.unit,
								target.unit
							);
							if (postInTarget !== undefined && postInTarget < fullCreditInTarget - 1e-9) {
								effectiveCredit = Math.max(0, postInTarget);
							}
						}
						const prevRestock =
							target.restockQuantity !== undefined && Number.isFinite(target.restockQuantity)
								? target.restockQuantity
								: 0;
						target.quantity = roundPantryQuantity(
							Math.min(1_000_000, Math.max(0, target.quantity) + effectiveCredit)
						);
						const remainingDeductedInTarget =
							entry.targetQuantity > 0
								? (convertCompatibleQuantity(entry.targetQuantity, entry.unit, target.unit) ?? 0)
								: 0;
						const nextRestock = Math.max(
							prevRestock,
							roundPantryQuantity(
								Math.min(1_000_000, target.quantity + Math.max(0, remainingDeductedInTarget))
							)
						);
						const preserveCreditRestock =
							creditingPost?.restockQuantity !== undefined || target.restockQuantity !== undefined;
						if (preserveCreditRestock && nextRestock > 0) {
							target.restockQuantity = nextRestock;
						}
						continue;
					}
				}

				const credited = creditPantryDeductions(resultPantry, [
					{
						pantryId: entry.pantryId,
						name: entry.name,
						quantity: creditQty,
						unit: entry.unit,
						...(entry.category !== undefined ? { category: entry.category } : {}),
						...(entry.location !== undefined ? { location: entry.location } : {}),
						...(entry.expires !== undefined ? { expires: entry.expires } : {}),
						...(entry.minQuantity !== undefined ? { minQuantity: entry.minQuantity } : {})
					}
				]);
				if (credited !== resultPantry) {
					resultPantry = credited;
					pantryById = new Map(resultPantry.map((item) => [item.id, item]));
					const recreated = pantryById.get(entry.pantryId);
					if (
						recreated &&
						!baseItem &&
						creditingPost &&
						normalizeDeductionName(creditingPost.name) === normalizeDeductionName(recreated.name)
					) {
						if (creditingPost.category) recreated.category = creditingPost.category;
						if (creditingPost.location !== undefined) recreated.location = creditingPost.location;
						if (creditingPost.expires !== undefined) recreated.expires = creditingPost.expires;
						if (creditingPost.minQuantity !== undefined)
							recreated.minQuantity = creditingPost.minQuantity;
					}
				}
			} else if (
				entry.delta === 0 &&
				entry.baseQuantity > 0 &&
				baseMeal?.completedAt &&
				meal.completedAt &&
				baseMeal.completedAt !== meal.completedAt
			) {
				const target = pantryById.get(entry.pantryId);
				if (!target || normalizeDeductionName(target.name) !== normalizeDeductionName(entry.name)) {
					continue;
				}
				const localRecooked = Boolean(
					localMeal?.completedAt && localMeal.completedAt !== baseMeal.completedAt
				);
				const otherPre = localRecooked
					? remotePreById.get(entry.pantryId)
					: localPreById.get(entry.pantryId);
				const baseItem = baseById.get(entry.pantryId);
				if (!baseItem || otherPre?.restockQuantity === baseItem.restockQuantity) {
					const baseInTarget =
						convertCompatibleQuantity(entry.baseQuantity, entry.unit, target.unit) ?? 0;
					const peak = roundPantryQuantity(Math.min(1_000_000, target.quantity + baseInTarget));
					const nextRestock = Math.max(target.restockQuantity ?? 0, peak);
					if (nextRestock > 0) target.restockQuantity = nextRestock;
				}
			}
		}
	}

	// Phase 2: Reconcile positive deltas (new completions and upscale net increases).
	const positiveDeltaMeals: Meal[] = [];
	const actualMealsById = new Map(acceptedNewCompletions.map((meal) => [meal.id, meal]));
	const baseDeductionsByMealAndLot = new Map<string, Map<string, PantryDeduction>>();
	const deductedPantryIds: string[] = [];
	const seenPantryIds = new Set<string>();

	for (const meal of acceptedNewCompletions) {
		const positiveEntries = (deltasByMealId.get(meal.id) ?? []).filter((entry) => entry.delta > 0);
		if (!positiveEntries.length) continue;
		const syntheticDeductions: PantryDeduction[] = [];
		for (const entry of positiveEntries) {
			syntheticDeductions.push({
				pantryId: entry.pantryId,
				name: entry.name,
				quantity: entry.delta,
				unit: entry.unit,
				...(entry.category !== undefined ? { category: entry.category } : {}),
				...(entry.location !== undefined ? { location: entry.location } : {}),
				...(entry.expires !== undefined ? { expires: entry.expires } : {}),
				...(entry.minQuantity !== undefined ? { minQuantity: entry.minQuantity } : {})
			});
			if (entry.baseQuantity > 0) {
				let perMealBase = baseDeductionsByMealAndLot.get(meal.id);
				if (!perMealBase) {
					perMealBase = new Map();
					baseDeductionsByMealAndLot.set(meal.id, perMealBase);
				}
				perMealBase.set(entry.pantryId, {
					pantryId: entry.pantryId,
					name: entry.name,
					quantity: entry.baseQuantity,
					unit: entry.unit,
					...(entry.category !== undefined ? { category: entry.category } : {}),
					...(entry.location !== undefined ? { location: entry.location } : {}),
					...(entry.expires !== undefined ? { expires: entry.expires } : {}),
					...(entry.minQuantity !== undefined ? { minQuantity: entry.minQuantity } : {})
				});
			}
			if (!seenPantryIds.has(entry.pantryId)) {
				seenPantryIds.add(entry.pantryId);
				deductedPantryIds.push(entry.pantryId);
			}
		}
		positiveDeltaMeals.push({ ...meal, pantryDeductions: syntheticDeductions });
	}

	if (!deductedPantryIds.length) {
		return { pantry: resultPantry, meals, reconciledPantryIds };
	}

	const inflateDeductionEntries = (
		mealId: string,
		pantryId: string,
		honoredDeltaEntries: PantryDeduction[]
	): PantryDeduction[] => {
		const baseDed = baseDeductionsByMealAndLot.get(mealId)?.get(pantryId);
		if (!baseDed) return honoredDeltaEntries;
		if (!honoredDeltaEntries.length) return [{ ...baseDed }];
		let addedInBaseUnit = 0;
		for (const entry of honoredDeltaEntries) {
			const converted = convertCompatibleQuantity(entry.quantity, entry.unit, baseDed.unit);
			addedInBaseUnit = roundPantryQuantity(addedInBaseUnit + (converted ?? entry.quantity));
		}
		return [
			{
				...baseDed,
				quantity: roundPantryQuantity(Math.min(1_000_000, baseDed.quantity + addedInBaseUnit))
			}
		];
	};

	const inflateOutcome = (outcome: PantryChoiceOutcome, pantryId: string): PantryChoiceOutcome => {
		if (!baseDeductionsByMealAndLot.size) return outcome;
		const nextMap = new Map<string, PantryDeduction[]>();
		for (const [mealId, entries] of outcome.deductionsByMealId) {
			nextMap.set(mealId, inflateDeductionEntries(mealId, pantryId, entries));
		}
		return {
			...outcome,
			orderedMeals: outcome.orderedMeals.map((meal) => actualMealsById.get(meal.id) ?? meal),
			deductionsByMealId: nextMap
		};
	};

	const extraRestockFloorForLot = (
		lot: Ingredient | undefined,
		mealsForId: readonly Meal[],
		pantryId: string
	): number => {
		if (!lot || !baseDeductionsByMealAndLot.size) return 0;
		let total = 0;
		for (const meal of mealsForId) {
			const baseDed = baseDeductionsByMealAndLot.get(meal.id)?.get(pantryId);
			if (!baseDed) continue;
			const converted = convertCompatibleQuantity(baseDed.quantity, baseDed.unit, lot.unit);
			if (converted !== undefined && converted > 0) {
				total = roundPantryQuantity(total + converted);
			}
		}
		return total;
	};

	const replacementsByMealId = new Map<string, Map<string, PantryDeduction[]>>();
	const recordMealReplacement = (mealId: string, pantryId: string, entries: PantryDeduction[]) => {
		let perMeal = replacementsByMealId.get(mealId);
		if (!perMeal) {
			perMeal = new Map();
			replacementsByMealId.set(mealId, perMeal);
		}
		perMeal.set(pantryId, entries);
	};

	const bothBranchesDiverged = !equal(local, base) && !equal(remote, base);
	if (equal(local, remote) || !bothBranchesDiverged) {
		for (const pantryId of deductedPantryIds) {
			const target = pantryById.get(pantryId);
			if (!target) continue;
			const mealsForId = positiveDeltaMeals.filter((meal) =>
				(meal.pantryDeductions ?? []).some(
					(entry) =>
						entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
				)
			);
			const preserveRestockBaseline =
				localById.get(pantryId)?.restockQuantity !== undefined ||
				remoteById.get(pantryId)?.restockQuantity !== undefined ||
				target.restockQuantity !== undefined;
			const allocated = inflateOutcome(
				allocateDeductionsAgainstLot(target, mealsForId, pantryId, {
					preserveRestockBaseline,
					extraRestockFloor: extraRestockFloorForLot(target, mealsForId, pantryId)
				}),
				pantryId
			);
			if (allocated.item) {
				target.quantity = allocated.item.quantity;
				if (allocated.item.restockQuantity !== undefined) {
					target.restockQuantity = allocated.item.restockQuantity;
				}
			}
			for (const [mealId, entries] of allocated.deductionsByMealId) {
				recordMealReplacement(mealId, pantryId, entries);
			}
		}
		return {
			pantry: resultPantry,
			meals: applyDeductionReplacementsToMeals(meals, replacementsByMealId),
			reconciledPantryIds
		};
	}

	const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
	const mealOrigin = new Map<string, MealDeductionOrigin>();
	for (const meal of positiveDeltaMeals) {
		const baseMeal = baseMealsById.get(meal.id);
		const localMeal = localMealsById.get(meal.id);
		const remoteMeal = remoteMealsById.get(meal.id);
		const inLocal = Boolean(
			localMeal && computeMealPantryDeductionDeltas(baseMeal, localMeal).some((d) => d.delta > 0)
		);
		const inRemote = Boolean(
			remoteMeal && computeMealPantryDeductionDeltas(baseMeal, remoteMeal).some((d) => d.delta > 0)
		);
		mealOrigin.set(
			meal.id,
			inLocal && inRemote
				? equal(localMeal, remoteMeal)
					? 'shared'
					: prefer === 'local'
						? 'local'
						: 'remote'
				: inLocal
					? 'local'
					: 'remote'
		);
	}

	const pantryRootSegments: PathSegment[] = [{ kind: 'prop', key: 'pantry' }];

	for (const pantryId of deductedPantryIds) {
		const mealsForId = positiveDeltaMeals.filter((meal) =>
			(meal.pantryDeductions ?? []).some(
				(entry) =>
					entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
			)
		);
		if (!mealsForId.length) continue;
		const actualMealsForId = mealsForId.map((meal) => actualMealsById.get(meal.id) ?? meal);

		const itemSegments: PathSegment[] = [
			{ kind: 'prop', key: 'pantry' },
			{ kind: 'id', id: pantryId }
		];
		const quantitySegments: PathSegment[] = [...itemSegments, { kind: 'prop', key: 'quantity' }];
		const restockSegments: PathSegment[] = [
			...itemSegments,
			{ kind: 'prop', key: 'restockQuantity' }
		];
		const unitSegments: PathSegment[] = [...itemSegments, { kind: 'prop', key: 'unit' }];
		const preMergeQuantityOrItemConflict = conflicts.some(
			(entry) =>
				equal(entry.segments, pantryRootSegments) ||
				equal(entry.segments, itemSegments) ||
				equal(entry.segments, quantitySegments) ||
				equal(entry.segments, unitSegments)
		);

		const sharedMeals = mealsForId.filter((meal) => mealOrigin.get(meal.id) === 'shared');
		const localMeals = mealsForId.filter((meal) => mealOrigin.get(meal.id) === 'local');
		const remoteMeals = mealsForId.filter((meal) => mealOrigin.get(meal.id) === 'remote');
		const baseItem = baseById.get(pantryId);
		const localPostItem = localById.get(pantryId);
		const remotePostItem = remoteById.get(pantryId);
		const localPreItem = localPreById.get(pantryId);
		const remotePreItem = remotePreById.get(pantryId);
		const preserveRestockBaseline =
			localPostItem?.restockQuantity !== undefined || remotePostItem?.restockQuantity !== undefined;

		const target = pantryById.get(pantryId);
		if (target && !preMergeQuantityOrItemConflict) {
			let rawQty = target.quantity;
			let incompatible = false;
			for (const meal of mealsForId) {
				for (const deduction of meal.pantryDeductions ?? []) {
					if (
						deduction.pantryId !== pantryId ||
						!Number.isFinite(deduction.quantity) ||
						!(deduction.quantity > 0)
					) {
						continue;
					}
					const delta = convertCompatibleQuantity(deduction.quantity, deduction.unit, target.unit);
					if (delta === undefined) {
						incompatible = true;
						break;
					}
					const diff = rawQty - delta;
					rawQty = Math.abs(diff) <= 1e-9 ? 0 : roundPantryQuantity(diff);
				}
				if (incompatible) break;
			}
			const clampedQty = roundPantryQuantity(Math.max(0, rawQty));
			if (!incompatible && clampedQty === rawQty) {
				const updated = withDeductedRestockBaseline(
					target,
					clampedQty,
					preserveRestockBaseline || target.restockQuantity !== undefined,
					extraRestockFloorForLot(target, mealsForId, pantryId)
				);
				target.quantity = updated.quantity;
				if (updated.restockQuantity !== undefined) {
					target.restockQuantity = updated.restockQuantity;
				}
				continue;
			}
		}

		if (!target && !preMergeQuantityOrItemConflict) {
			const localDepletedAndRemoved =
				remoteMeals.length === 0 && !localPostItem && equal(remotePreItem, baseItem);
			const remoteDepletedAndRemoved =
				localMeals.length === 0 && !remotePostItem && equal(localPreItem, baseItem);
			if (localDepletedAndRemoved || remoteDepletedAndRemoved) {
				continue;
			}
			if (
				!baseItem &&
				!localPostItem &&
				!remotePostItem &&
				(!localMeals.length || !remoteMeals.length)
			) {
				continue;
			}
		}

		const computeOutcome = (choice: 'local' | 'remote'): PantryChoiceOutcome => {
			if (localMeals.length > 0 && remoteMeals.length > 0) {
				const orderedMeals =
					choice === 'local'
						? [...sharedMeals, ...localMeals, ...remoteMeals]
						: [...sharedMeals, ...remoteMeals, ...localMeals];
				const chosenPostItem = choice === 'local' ? localPostItem : remotePostItem;
				const chosenPreItem = choice === 'local' ? localPreItem : remotePreItem;
				if (!chosenPostItem) {
					const allowedMealIds = new Set(
						(choice === 'local'
							? [...sharedMeals, ...localMeals]
							: [...sharedMeals, ...remoteMeals]
						).map((meal) => meal.id)
					);
					return allocateDeductionsAgainstLot(
						baseItem ? { ...baseItem } : undefined,
						orderedMeals,
						pantryId,
						{ deleteAfter: true, allowedMealIds }
					);
				}
				const preLot = !preMergeQuantityOrItemConflict
					? target
						? { ...target }
						: chosenPreItem
							? { ...chosenPreItem }
							: undefined
					: chosenPreItem
						? { ...chosenPreItem }
						: undefined;
				return allocateDeductionsAgainstLot(preLot, orderedMeals, pantryId, {
					preserveRestockBaseline: preserveRestockBaseline || preLot?.restockQuantity !== undefined,
					extraRestockFloor: extraRestockFloorForLot(preLot, orderedMeals, pantryId)
				});
			}

			const orderedMeals = [...sharedMeals, ...localMeals, ...remoteMeals];
			if (localMeals.length === 0 && remoteMeals.length === 0) {
				const chosenPre = choice === 'local' ? localPreItem : remotePreItem;
				const chosenPost = choice === 'local' ? localPostItem : remotePostItem;
				const candidate = allocateDeductionsAgainstLot(
					chosenPre ? { ...chosenPre } : undefined,
					orderedMeals,
					pantryId,
					{
						preserveRestockBaseline:
							chosenPost?.restockQuantity !== undefined || chosenPre?.restockQuantity !== undefined,
						extraRestockFloor: extraRestockFloorForLot(chosenPre, orderedMeals, pantryId)
					}
				);
				if (allMealDeductionsHonoredInFull(candidate, orderedMeals, pantryId)) {
					return candidate;
				}
				const emptyMap = new Map<string, PantryDeduction[]>();
				for (const meal of orderedMeals) emptyMap.set(meal.id, []);
				return {
					item: chosenPost ? { ...chosenPost } : undefined,
					orderedMeals,
					deductionsByMealId: emptyMap
				};
			}

			const mealBranch: 'local' | 'remote' = localMeals.length > 0 ? 'local' : 'remote';
			const mealPreItem = mealBranch === 'local' ? localPreItem : remotePreItem;
			const mealPostItem = mealBranch === 'local' ? localPostItem : remotePostItem;
			const otherPreItem = mealBranch === 'local' ? remotePreItem : localPreItem;
			const otherPostItem = mealBranch === 'local' ? remotePostItem : localPostItem;

			if (preMergeQuantityOrItemConflict && otherPreItem) {
				const onOtherPre = allocateDeductionsAgainstLot(
					{ ...otherPreItem },
					orderedMeals,
					pantryId,
					{
						preserveRestockBaseline:
							otherPostItem?.restockQuantity !== undefined ||
							mealPostItem?.restockQuantity !== undefined ||
							otherPreItem.restockQuantity !== undefined,
						extraRestockFloor: extraRestockFloorForLot(otherPreItem, orderedMeals, pantryId)
					}
				);
				if (allMealDeductionsHonoredInFull(onOtherPre, orderedMeals, pantryId)) {
					if (choice === mealBranch) {
						return !mealPostItem
							? allocateDeductionsAgainstLot(
									baseItem ? { ...baseItem } : undefined,
									orderedMeals,
									pantryId,
									{ deleteAfter: true }
								)
							: allocateDeductionsAgainstLot(
									mealPreItem ? { ...mealPreItem } : undefined,
									orderedMeals,
									pantryId,
									{
										preserveRestockBaseline:
											mealPostItem.restockQuantity !== undefined ||
											mealPreItem?.restockQuantity !== undefined,
										extraRestockFloor: extraRestockFloorForLot(mealPreItem, orderedMeals, pantryId)
									}
								);
					}
					return onOtherPre;
				}
			}

			if (choice === mealBranch) {
				return !mealPostItem
					? allocateDeductionsAgainstLot(
							baseItem ? { ...baseItem } : undefined,
							orderedMeals,
							pantryId,
							{ deleteAfter: true }
						)
					: allocateDeductionsAgainstLot(
							mealPreItem ? { ...mealPreItem } : undefined,
							orderedMeals,
							pantryId,
							{
								preserveRestockBaseline:
									mealPostItem.restockQuantity !== undefined ||
									mealPreItem?.restockQuantity !== undefined,
								extraRestockFloor: extraRestockFloorForLot(mealPreItem, orderedMeals, pantryId)
							}
						);
			}
			const unhonored = new Map<string, PantryDeduction[]>();
			for (const meal of orderedMeals) unhonored.set(meal.id, []);
			return {
				item: otherPostItem ? { ...otherPostItem } : undefined,
				orderedMeals,
				deductionsByMealId: unhonored
			};
		};

		const outcomeLocal = inflateOutcome(computeOutcome('local'), pantryId);
		const outcomeRemote = inflateOutcome(computeOutcome('remote'), pantryId);
		const chosenOutcome = prefer === 'local' ? outcomeLocal : outcomeRemote;

		const existingIndex = resultPantry.findIndex((item) => item.id === pantryId);
		if (chosenOutcome.item) {
			const cloned = { ...chosenOutcome.item };
			if (existingIndex !== -1) {
				resultPantry[existingIndex] = cloned;
			} else {
				resultPantry.push(cloned);
			}
			pantryById.set(pantryId, cloned);
		} else if (existingIndex !== -1) {
			resultPantry.splice(existingIndex, 1);
			pantryById.delete(pantryId);
		}

		for (const [mealId, entries] of chosenOutcome.deductionsByMealId) {
			recordMealReplacement(mealId, pantryId, entries);
		}

		const deductionsDiffer = !equalDeductionsMap(
			outcomeLocal.deductionsByMealId,
			outcomeRemote.deductionsByMealId
		);
		const itemsDiffer = !equal(outcomeLocal.item, outcomeRemote.item);
		if (!deductionsDiffer && !itemsDiffer && !preMergeQuantityOrItemConflict) {
			continue;
		}

		reconciledPantryIds.add(pantryId);
		if (conflicts.some((entry) => equal(entry.segments, pantryRootSegments))) {
			continue;
		}

		const hasPreMergeItemOrUnitConflict = conflicts.some(
			(entry) => equal(entry.segments, itemSegments) || equal(entry.segments, unitSegments)
		);
		const canUseQuantityPath =
			!hasPreMergeItemOrUnitConflict &&
			Boolean(outcomeLocal.item) &&
			Boolean(outcomeRemote.item) &&
			equal(
				{ ...outcomeLocal.item!, quantity: 0, restockQuantity: undefined },
				{ ...outcomeRemote.item!, quantity: 0, restockQuantity: undefined }
			);
		const targetSegments = canUseQuantityPath ? quantitySegments : itemSegments;
		const targetPath = canUseQuantityPath
			? `kitchen.pantry[${pantryId}].quantity`
			: `kitchen.pantry[${pantryId}]`;

		for (let index = conflicts.length - 1; index >= 0; index -= 1) {
			const existing = conflicts[index].segments;
			if (!canUseQuantityPath && segmentsStartWith(itemSegments, existing)) {
				conflicts.splice(index, 1);
			} else if (
				canUseQuantityPath &&
				(equal(existing, quantitySegments) || equal(existing, restockSegments))
			) {
				conflicts.splice(index, 1);
			}
		}

		const mealLabels = buildMealLabels(actualMealsForId, recipesById);
		const useDescriptiveValues =
			deductionsDiffer ||
			(!preMergeQuantityOrItemConflict && equal(outcomeLocal.item, outcomeRemote.item));
		const localConflictValue = useDescriptiveValues
			? describePantryDeductionOutcome(outcomeLocal, actualMealsForId, pantryId, mealLabels)
			: canUseQuantityPath
				? outcomeLocal.item?.quantity
				: outcomeLocal.item
					? structuredClone(outcomeLocal.item)
					: undefined;
		const remoteConflictValue = useDescriptiveValues
			? describePantryDeductionOutcome(outcomeRemote, actualMealsForId, pantryId, mealLabels)
			: canUseQuantityPath
				? outcomeRemote.item?.quantity
				: outcomeRemote.item
					? structuredClone(outcomeRemote.item)
					: undefined;

		conflicts.push({
			path: targetPath,
			local: localConflictValue,
			remote: remoteConflictValue,
			segments: targetSegments,
			pantryDeduction: { pantryId }
		});
	}

	return {
		pantry: resultPantry,
		meals: applyDeductionReplacementsToMeals(meals, replacementsByMealId),
		reconciledPantryIds
	};
}

function isValidRecipeDurationRecord(record: Record<string, unknown>): boolean {
	if (
		typeof record.time !== 'number' ||
		!Number.isFinite(record.time) ||
		record.time < 0 ||
		record.time > 100_000
	) {
		return false;
	}
	const prep = record.prepTime;
	if (
		prep !== undefined &&
		(typeof prep !== 'number' || !Number.isInteger(prep) || prep < 0 || prep > 100_000)
	) {
		return false;
	}
	const cook = record.cookTime;
	if (
		cook !== undefined &&
		(typeof cook !== 'number' || !Number.isInteger(cook) || cook < 0 || cook > 100_000)
	) {
		return false;
	}
	const combined = (prep ?? 0) + (cook ?? 0);
	return combined <= 100_000 && record.time >= combined;
}

function normalizeMergedRecipeDurations(
	result: Record<string, unknown>,
	oldRec: Record<string, unknown> | undefined,
	localRec: Record<string, unknown>,
	remoteRec: Record<string, unknown>,
	prefer?: 'local' | 'remote'
): void {
	if (
		typeof result.time !== 'number' ||
		(typeof result.prepTime !== 'number' && typeof result.cookTime !== 'number') ||
		!isValidRecipeDurationRecord(localRec) ||
		!isValidRecipeDurationRecord(remoteRec)
	) {
		return;
	}
	const reconciled = reconcileMergedRecipeDurations(
		{
			time: result.time,
			...(typeof result.prepTime === 'number' ? { prepTime: result.prepTime } : {}),
			...(typeof result.cookTime === 'number' ? { cookTime: result.cookTime } : {})
		},
		{
			base: oldRec,
			primary: localRec,
			secondary: remoteRec,
			prefer: prefer === 'local' ? 'primary' : 'secondary'
		}
	);
	result.time = reconciled.time;
	if (reconciled.prepTime !== undefined) result.prepTime = reconciled.prepTime;
	if (reconciled.cookTime !== undefined) result.cookTime = reconciled.cookTime;
}

function mergeKitchenStatesDetailed(
	base: AppState,
	local: AppState,
	remote: AppState,
	prefer?: 'local' | 'remote',
	forInternalSync = false,
	now: Date = new Date()
): { state: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	if (
		!isKitchenValidationSpied() &&
		!isStructuredCloneSpied() &&
		isStrictlyNormalizedKitchenState(base) &&
		isStrictlyNormalizedKitchenState(local) &&
		isStrictlyNormalizedKitchenState(remote)
	) {
		if (equal(remote, base) && newlyCompletedMeals(base, local).length === 0) {
			const state = forInternalSync
				? cloneKitchenStateForSync(local, base)
				: cloneKitchenValue(local);
			reconcileOrphanedMeals(state, local, remote, conflicts, prefer);
			state.meals = normalizeMergedMeals(state.meals);
			return { state, conflicts };
		}
		if (equal(local, base) && newlyCompletedMeals(base, remote).length === 0) {
			const state = forInternalSync
				? cloneKitchenStateForSync(remote, base)
				: cloneKitchenValue(remote);
			reconcileOrphanedMeals(state, local, remote, conflicts, prefer);
			state.meals = normalizeMergedMeals(state.meals);
			return { state, conflicts };
		}
	}
	const conflict = (path: string, segments: PathSegment[], mine: unknown, theirs: unknown) => {
		conflicts.push({
			path,
			local: mine === undefined ? undefined : cloneKitchenValue(mine),
			remote: theirs === undefined ? undefined : cloneKitchenValue(theirs),
			segments
		});
		return prefer === 'local' ? mine : theirs;
	};
	const localNormalized = restoreMealPantryDeductions(base, local);
	const remoteNormalized = restoreMealPantryDeductions(base, remote);
	let cachedSnapshotsDiffer: boolean | undefined;
	const getSnapshotsDiffer = (): boolean => (cachedSnapshotsDiffer ??= !equal(local, remote));
	let cachedLocalMealsChanged: boolean | undefined;
	let cachedRemoteMealsChanged: boolean | undefined;
	let cachedLocalPantryChanged: boolean | undefined;
	let cachedRemotePantryChanged: boolean | undefined;
	let cachedLocalRecipesChanged: boolean | undefined;
	let cachedRemoteRecipesChanged: boolean | undefined;
	const getLocalMealsChanged = (): boolean =>
		(cachedLocalMealsChanged ??= !equal(local.meals, base.meals));
	const getRemoteMealsChanged = (): boolean =>
		(cachedRemoteMealsChanged ??= !equal(remote.meals, base.meals));
	const getLocalPantryChanged = (): boolean =>
		(cachedLocalPantryChanged ??= !equal(local.pantry, base.pantry));
	const getRemotePantryChanged = (): boolean =>
		(cachedRemotePantryChanged ??= !equal(remote.pantry, base.pantry));
	const getLocalRecipesChanged = (): boolean =>
		(cachedLocalRecipesChanged ??= !equal(local.recipes, base.recipes));
	const getRemoteRecipesChanged = (): boolean =>
		(cachedRemoteRecipesChanged ??= !equal(remote.recipes, base.recipes));
	const getPlanningInputsChanged = (): boolean =>
		getLocalMealsChanged() ||
		getRemoteMealsChanged() ||
		getLocalPantryChanged() ||
		getRemotePantryChanged() ||
		getLocalRecipesChanged() ||
		getRemoteRecipesChanged();
	const refreshedMealPlanScopes = new Map<string, 'local' | 'remote'>();

	const merge = (
		old: unknown,
		mine: unknown,
		theirs: unknown,
		path: string,
		segments: PathSegment[]
	): unknown => {
		if (isShoppingEntityPath.test(path)) {
			const oldItem = old as ShoppingItem | undefined;
			const localItem = mine as ShoppingItem | undefined;
			const remoteItem = theirs as ShoppingItem | undefined;
			if (equal(localItem, remoteItem)) return localItem;
			const withShoppingNote = (target: ShoppingItem, note: string | undefined): ShoppingItem => {
				if (target.note === note) return target;
				const copy: ShoppingItem = { ...target };
				if (note !== undefined && note.length > 0) copy.note = note;
				else delete copy.note;
				return copy;
			};
			const onlyShoppingNoteChanged = (prev: ShoppingItem, next: ShoppingItem): boolean =>
				!equal(prev.note, next.note) && equal(withShoppingNote(next, prev.note), prev);
			const mergeDisjointNoteOnto = (
				winner: ShoppingItem | undefined
			): ShoppingItem | undefined => {
				if (!winner || !oldItem || !localItem || !remoteItem) return winner;
				if (!equal(localItem.note, oldItem.note) && equal(remoteItem.note, oldItem.note)) {
					return withShoppingNote(winner, localItem.note);
				}
				if (!equal(remoteItem.note, oldItem.note) && equal(localItem.note, oldItem.note)) {
					return withShoppingNote(winner, remoteItem.note);
				}
				return winner;
			};
			if (!oldItem?.checked) {
				if (localItem?.checked && isMealPlanScopeKey(localItem.sourceKey)) {
					if (equal(remoteItem, oldItem)) return localItem;
					if (
						!remoteItem ||
						(!remoteItem.checked && remoteItem.sourceKey === localItem.sourceKey)
					) {
						refreshedMealPlanScopes.set(localItem.sourceKey, 'remote');
						return mergeDisjointNoteOnto(localItem);
					}
				}
				if (remoteItem?.checked && isMealPlanScopeKey(remoteItem.sourceKey)) {
					if (equal(localItem, oldItem)) return remoteItem;
					if (!localItem || (!localItem.checked && localItem.sourceKey === remoteItem.sourceKey)) {
						refreshedMealPlanScopes.set(remoteItem.sourceKey, 'local');
						return mergeDisjointNoteOnto(remoteItem);
					}
				}
			}
			if (equal(localItem, oldItem)) return remoteItem;
			if (equal(remoteItem, oldItem)) return localItem;
			if (oldItem && localItem && remoteItem) {
				if (onlyShoppingNoteChanged(oldItem, localItem) && equal(remoteItem.note, oldItem.note)) {
					return withShoppingNote(remoteItem, localItem.note);
				}
				if (onlyShoppingNoteChanged(oldItem, remoteItem) && equal(localItem.note, oldItem.note)) {
					return withShoppingNote(localItem, remoteItem.note);
				}
			}
			if (
				getPlanningInputsChanged() &&
				!oldItem?.checked &&
				!(!oldItem?.customized && localItem?.customized && remoteItem?.customized) &&
				(!localItem ||
					(!localItem.checked && Boolean(parseValidMealPlanScope(localItem.sourceKey)))) &&
				(!remoteItem ||
					(!remoteItem.checked && Boolean(parseValidMealPlanScope(remoteItem.sourceKey)))) &&
				Boolean(
					parseValidMealPlanScope(
						localItem?.sourceKey ?? remoteItem?.sourceKey ?? oldItem?.sourceKey
					)
				)
			) {
				const localCustomized = Boolean(localItem?.customized);
				const remoteCustomized = Boolean(remoteItem?.customized);
				const localPlanningChanged =
					getLocalMealsChanged() || getLocalPantryChanged() || getLocalRecipesChanged();
				const remotePlanningChanged =
					getRemoteMealsChanged() || getRemotePantryChanged() || getRemoteRecipesChanged();
				if (localCustomized && !remoteCustomized && remotePlanningChanged)
					return mergeDisjointNoteOnto(localItem);
				if (remoteCustomized && !localCustomized && localPlanningChanged)
					return mergeDisjointNoteOnto(remoteItem);
				if (!localCustomized && !remoteCustomized) {
					return mergeDisjointNoteOnto(prefer === 'local' ? localItem : (remoteItem ?? localItem));
				}
			}
			return conflict(path, segments, localItem, remoteItem);
		}
		if (isMealEntityPath.test(path)) {
			if (mine === theirs) return mine;
			if (mine === old) return theirs;
			if (theirs === old) return mine;
			if (equal(mine, theirs)) return mine;
			if (equal(mine, old)) return theirs;
			if (equal(theirs, old)) return mine;
			const canSurfaceSingleFieldConflict =
				object(old) &&
				object(mine) &&
				object(theirs) &&
				!old.completedAt &&
				!mine.completedAt &&
				!theirs.completedAt &&
				(() => {
					const keys = new Set([...Object.keys(old), ...Object.keys(mine), ...Object.keys(theirs)]);
					let differingKeys = 0;
					for (const field of keys) {
						const mineChanged = !equal(mine[field], old[field]);
						const theirsChanged = !equal(theirs[field], old[field]);
						if (mineChanged !== theirsChanged) return false;
						if (!equal(mine[field], theirs[field])) {
							if (
								object(mine[field]) ||
								object(theirs[field]) ||
								Array.isArray(mine[field]) ||
								Array.isArray(theirs[field])
							) {
								return false;
							}
							differingKeys += 1;
						}
					}
					return differingKeys === 1;
				})();
			if (!canSurfaceSingleFieldConflict) {
				return conflict(path, segments, mine, theirs);
			}
		}
		if (path === 'kitchen.recipes') {
			if (mine === theirs) return mine;
			if (!getLocalRecipesChanged()) return theirs;
			if (!getRemoteRecipesChanged()) return mine;
			if (equal(mine, theirs)) return mine;
		}
		const isPantryPath = path === 'kitchen.pantry' || path.startsWith('kitchen.pantry[');
		if (!isPantryPath) {
			if (mine === theirs) return mine;
			if (mine === old) return theirs;
			if (theirs === old) return mine;
		}
		const sameChangedPantryQuantity =
			segments.length === 3 &&
			segments[0].kind === 'prop' &&
			segments[0].key === 'pantry' &&
			segments[1].kind === 'id' &&
			segments[2].kind === 'prop' &&
			segments[2].key === 'quantity' &&
			typeof old === 'number' &&
			typeof mine === 'number' &&
			typeof theirs === 'number' &&
			!equal(mine, old) &&
			!equal(theirs, old) &&
			equal(mine, theirs) &&
			getSnapshotsDiffer();
		if (sameChangedPantryQuantity) return conflict(path, segments, mine, theirs);
		if (mine === old) return theirs;
		if (theirs === old) return mine;
		const mineEqualsTheirs = equal(mine, theirs);
		const descendIntoEqualPantry =
			path === 'kitchen.pantry' &&
			mineEqualsTheirs &&
			hasEqualConcurrentPantryQuantityEdit(old, mine, theirs) &&
			getSnapshotsDiffer();
		const descendIntoEqualPantryItem =
			segments.length === 2 &&
			segments[0].kind === 'prop' &&
			segments[0].key === 'pantry' &&
			segments[1].kind === 'id' &&
			mineEqualsTheirs &&
			hasEqualConcurrentPantryItemQuantityEdit(old, mine, theirs) &&
			getSnapshotsDiffer();
		if (mineEqualsTheirs && !descendIntoEqualPantry && !descendIntoEqualPantryItem) return mine;
		if (equal(mine, old)) return theirs;
		if (equal(theirs, old)) return mine;
		if (
			path === 'kitchen.preferences.pinnedTags' &&
			(old === undefined || isStringTagArray(old)) &&
			(mine === undefined || isStringTagArray(mine)) &&
			(theirs === undefined || isStringTagArray(theirs))
		) {
			const mergedPinned = mergeTagSetDelta(old ?? [], mine ?? [], theirs ?? [], {
				maxItems: 24,
				maxLength: 60
			});
			return mergedPinned.length > 0 ? mergedPinned : undefined;
		}
		const optionalArray = isOptionalEntityArray(path);
		if (!optionalArray && (mine === undefined || theirs === undefined)) {
			return conflict(path, segments, mine, theirs);
		}
		if (
			isRecipeTagsPathSegments(segments) &&
			isStringTagArray(mine) &&
			isStringTagArray(theirs) &&
			(old === undefined || isStringTagArray(old))
		) {
			return mergeTagSetDelta(old ?? [], mine, theirs, {
				maxItems: 100,
				maxLength: 100
			});
		}
		if (object(mine) && object(theirs) && (old === undefined || object(old))) {
			const result: Record<string, unknown> = {};
			const oldObj = old as Record<string, unknown> | undefined;
			const isRecipeEntity = path.startsWith('kitchen.recipes[') && path.endsWith(']');
			const reconcileRecipeSections =
				isRecipeEntity &&
				oldObj !== undefined &&
				Array.isArray(oldObj.steps) &&
				Array.isArray(mine.steps) &&
				Array.isArray(theirs.steps) &&
				(!equal(mine.steps, theirs.steps) || !equal(mine.stepSections, theirs.stepSections));
			for (const name of new Set([
				...Object.keys(oldObj || {}),
				...Object.keys(mine),
				...Object.keys(theirs)
			])) {
				if (reconcileRecipeSections && name === 'stepSections') continue;
				const value = merge(oldObj?.[name], mine[name], theirs[name], `${path}.${name}`, [
					...segments,
					{ kind: 'prop', key: name }
				]);
				if (value !== undefined) result[name] = value;
			}
			if (isRecipeEntity) {
				if (reconcileRecipeSections && Array.isArray(result.steps)) {
					const secResult = reconcileMergedStepSections({
						baseSteps: oldObj.steps as string[],
						baseSections: Array.isArray(oldObj.stepSections)
							? (oldObj.stepSections as string[])
							: undefined,
						primarySteps: mine.steps as string[],
						primarySections: Array.isArray(mine.stepSections)
							? (mine.stepSections as string[])
							: undefined,
						secondarySteps: theirs.steps as string[],
						secondarySections: Array.isArray(theirs.stepSections)
							? (theirs.stepSections as string[])
							: undefined,
						mergedSteps: result.steps as string[],
						prefer: prefer === 'local' ? 'primary' : 'secondary'
					});
					if (secResult.stepSections !== undefined) {
						result.stepSections = secResult.stepSections;
					} else {
						delete result.stepSections;
					}
					if (secResult.conflict) {
						conflicts.push({
							path: `${path}.stepSections`,
							local: secResult.conflict.primary
								? cloneKitchenValue(secResult.conflict.primary)
								: undefined,
							remote: secResult.conflict.secondary
								? cloneKitchenValue(secResult.conflict.secondary)
								: undefined,
							segments: [...segments, { kind: 'prop', key: 'stepSections' }]
						});
					}
				} else if (Array.isArray(result.steps) && Array.isArray(result.stepSections)) {
					const bounded = (result.stepSections as unknown[])
						.slice(0, result.steps.length)
						.map((entry) => (typeof entry === 'string' ? entry : ''));
					if (bounded.some((entry) => entry.length > 0)) {
						result.stepSections = bounded;
					} else {
						delete result.stepSections;
					}
				}
				normalizeMergedRecipeDurations(
					result,
					old as Record<string, unknown> | undefined,
					mine,
					theirs,
					prefer
				);
			}
			return result;
		}
		if (
			(Array.isArray(mine) && Array.isArray(theirs) && Array.isArray(old)) ||
			(optionalArray &&
				(old === undefined || Array.isArray(old)) &&
				(mine === undefined || Array.isArray(mine)) &&
				(theirs === undefined || Array.isArray(theirs)))
		) {
			const before = indexedById(Array.isArray(old) ? old : []);
			const left = indexedById(Array.isArray(mine) ? mine : []);
			const right = indexedById(Array.isArray(theirs) ? theirs : []);
			if (before && left && right) {
				const result: unknown[] = [];
				const visitId = (id: string) => {
					const bItem = before.get(id);
					const lItem = left.get(id);
					const rItem = right.get(id);
					if (bItem === lItem && lItem === rItem) {
						if (rItem !== undefined) result.push(rItem);
						return;
					}
					const value = merge(bItem, lItem, rItem, `${path}[${id}]`, [
						...segments,
						{ kind: 'id', id }
					]);
					if (value !== undefined) result.push(value);
				};
				for (const id of right.keys()) visitId(id);
				for (const id of left.keys()) {
					if (!right.has(id)) visitId(id);
				}
				for (const id of before.keys()) {
					if (!right.has(id) && !left.has(id)) visitId(id);
				}
				if (path === 'kitchen.menus' && result.length > MAX_MENUS) {
					const chosen = conflict(path, segments, mine, theirs);
					return Array.isArray(chosen) && chosen.length === 0 ? undefined : chosen;
				}
				return optionalArray && result.length === 0 ? undefined : result;
			}
		}
		return conflict(path, segments, mine, theirs);
	};
	const rawMergedState = merge(base, localNormalized, remoteNormalized, 'kitchen', []) as AppState;
	const state = forInternalSync
		? cloneKitchenStateForSync(rawMergedState, base)
		: (cloneKitchenValue(rawMergedState) as AppState);
	reconcileOrphanedMeals(state, local, remote, conflicts, prefer);
	state.meals = normalizeMergedMeals(state.meals);

	let baseMealsById: Map<string, Meal> | null = null;
	const getBaseMealsById = (): Map<string, Meal> =>
		(baseMealsById ??=
			(indexedById(base.meals) as Map<string, Meal> | null) ??
			new Map(base.meals.map((meal) => [meal.id, meal])));
	const acceptedNewCompletions =
		hasCompletedMealWithDeductions(base.meals) || hasCompletedMealWithDeductions(state.meals)
			? state.meals.filter((meal) =>
					hasMealPantryDeductionChange(getBaseMealsById().get(meal.id), meal)
				)
			: [];
	const reconciledDeductions = acceptedNewCompletions.length
		? reconcileMealPantryDeductions(state.pantry, state.meals, acceptedNewCompletions, {
				base,
				local,
				remote,
				localNormalized,
				remoteNormalized,
				recipes: [...state.recipes, ...local.recipes, ...remote.recipes],
				prefer,
				conflicts
			})
		: { pantry: state.pantry, meals: state.meals, reconciledPantryIds: new Set<string>() };
	state.pantry = reconciledDeductions.pantry;
	state.meals = reconciledDeductions.meals;
	for (const entry of conflicts) {
		if (entry.pantryDeduction) continue;
		if (entry.path === 'kitchen.pantry' || entry.path.startsWith('kitchen.pantry[')) {
			const idSegment = entry.segments[1];
			if (
				idSegment?.kind === 'id' &&
				reconciledDeductions.reconciledPantryIds.has(idSegment.id) &&
				(entry.segments.length === 2 ||
					(entry.segments[2]?.kind === 'prop' &&
						(entry.segments[2].key === 'quantity' ||
							entry.segments[2].key === 'restockQuantity' ||
							entry.segments[2].key === 'unit')))
			) {
				continue;
			}
			entry.local = getAtSegments(local, entry.segments);
			entry.remote = getAtSegments(remote, entry.segments);
		}
	}

	const hasCandidateScopes =
		state.meals.some((meal) => !meal.completedAt) ||
		base.shopping.some((item) => Boolean(parseValidMealPlanScope(item.sourceKey))) ||
		local.shopping.some((item) => Boolean(parseValidMealPlanScope(item.sourceKey))) ||
		remote.shopping.some((item) => Boolean(parseValidMealPlanScope(item.sourceKey)));
	if ((hasCandidateScopes || refreshedMealPlanScopes.size > 0) && getSnapshotsDiffer()) {
		const reconciledScopes = new Set<string>();
		const stateRecipesChanged =
			!getLocalRecipesChanged() &&
			!getRemoteRecipesChanged() &&
			state.recipes.length === base.recipes.length
				? false
				: !equal(state.recipes, base.recipes);
		const stateInputsChanged =
			!equal(state.meals, base.meals) || !equal(state.pantry, base.pantry) || stateRecipesChanged;
		const bothBranchesDiverged = !equal(local, base) && !equal(remote, base);
		if (
			hasCandidateScopes &&
			(stateInputsChanged || getPlanningInputsChanged()) &&
			bothBranchesDiverged
		) {
			const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
			const todayKey = localDateKeyForSync(safeNow);
			const uncheckedScopeKeys = new Set<string>();
			for (const item of [...state.shopping, ...local.shopping, ...remote.shopping]) {
				if (!item.checked && item.sourceKey) uncheckedScopeKeys.add(item.sourceKey);
			}
			const affectedScopes = new Set<string>();
			const existingScopes: MealPlanScope[] = [];
			const rangeScopes: MealPlanScope[] = [];
			for (const item of [...base.shopping, ...local.shopping, ...remote.shopping]) {
				const parsed = parseValidMealPlanScope(item.sourceKey);
				if (parsed && !affectedScopes.has(parsed.sourceKey)) {
					const isHistoricalCheckedRange =
						parsed.kind === 'range' &&
						parsed.endDate < todayKey &&
						!uncheckedScopeKeys.has(parsed.sourceKey) &&
						!state.meals.some((meal) => !meal.completedAt && scopeCoversDate(parsed, meal.date));
					if (isHistoricalCheckedRange) continue;
					affectedScopes.add(parsed.sourceKey);
					existingScopes.push(parsed);
					if (parsed.kind === 'range') rangeScopes.push(parsed);
				}
			}
			const localPlanningChanged =
				getLocalMealsChanged() || getLocalPantryChanged() || getLocalRecipesChanged();
			const remotePlanningChanged =
				getRemoteMealsChanged() || getRemotePantryChanged() || getRemoteRecipesChanged();
			if (localPlanningChanged && remotePlanningChanged) {
				const baseMealLookup = getBaseMealsById();
				for (const meal of state.meals) {
					if (meal.completedAt) continue;
					const previous = baseMealLookup.get(meal.id);
					if (!previous || !equal(previous, meal)) {
						const mealDate = meal.date.trim();
						if (existingScopes.some((scope) => scopeCoversDate(scope, mealDate))) continue;
						const startDate = weekStartForDate(mealDate);
						const weekScope = startDate ? parseMealPlanScope(`week:${startDate}`) : undefined;
						if (
							weekScope &&
							!rangeScopes.some((rangeScope) => mealPlanScopesOverlap(weekScope, rangeScope))
						) {
							affectedScopes.add(weekScope.sourceKey);
						}
					}
				}
			}
			const sortedAffectedScopes = [...affectedScopes].sort();
			if (sortedAffectedScopes.length === 1) {
				refreshMergedMealPlanScope(state, sortedAffectedScopes[0]!, safeNow);
				reconciledScopes.add(sortedAffectedScopes[0]!);
			} else if (sortedAffectedScopes.length > 1) {
				refreshMergedMealPlanScopes(state, sortedAffectedScopes, safeNow);
				for (const scopeKey of sortedAffectedScopes) reconciledScopes.add(scopeKey);
			}
		}
		for (const [sourceKey, branch] of refreshedMealPlanScopes) {
			if (reconciledScopes.has(sourceKey)) continue;
			const sourceItems = (branch === 'local' ? local : remote).shopping.filter(
				(item) => item.sourceKey === sourceKey
			);
			state.shopping = reconcileShoppingList(
				state.shopping,
				sourceItems,
				sourceKey,
				dismissedKeysForScope(state.dismissedShopping, sourceKey)
			);
		}
	}

	return { state, conflicts };
}

export function mergeKitchenStatesForSync(
	base: AppState,
	local: AppState,
	remote: AppState,
	prefer?: 'local' | 'remote',
	now?: Date
): { state: AppState; conflicts: SyncConflict[] } {
	const merged = mergeKitchenStatesDetailed(base, local, remote, prefer, true, now);
	return {
		state: merged.state,
		conflicts: merged.conflicts.map(({ path, local: mine, remote: theirs }) => ({
			path,
			local: mine,
			remote: theirs
		}))
	};
}

/** Merge disjoint field edits and additions; surface competing edits/deletions explicitly. */
export function mergeKitchenStates(
	base: AppState,
	local: AppState,
	remote: AppState,
	prefer?: 'local' | 'remote',
	now?: Date
): { state: AppState; conflicts: SyncConflict[] } {
	const merged = mergeKitchenStatesDetailed(base, local, remote, prefer, false, now);
	return {
		state: merged.state,
		conflicts: merged.conflicts.map(({ path, local: mine, remote: theirs }) => ({
			path,
			local: mine,
			remote: theirs
		}))
	};
}

export type KitchenTransport = {
	identity: { userId: string; householdId: string };
	get: () => Promise<{
		state: AppState;
		etag: string;
		userId: string;
		householdId: string;
	}>;
	put: (state: AppState, etag: string) => Promise<{ state: AppState; etag: string }>;
};

function assertSameSyncIdentity(
	expected: { userId: string; householdId: string },
	actual: { userId: string; householdId: string }
): void {
	if (
		!expected.userId ||
		!expected.householdId ||
		actual.userId !== expected.userId ||
		actual.householdId !== expected.householdId
	) {
		throw Object.assign(
			new Error('These offline changes belong to a different account or household.'),
			{ status: 409 }
		);
	}
}

export function matchesFoldedRef(record: PendingJournalRecord, ref: FoldedJournalRef): boolean {
	if (record.writerId !== ref.writerId) return false;
	if (ref.writeId !== undefined || record.pending.writeId !== undefined) {
		return Boolean(ref.writeId && record.pending.writeId && ref.writeId === record.pending.writeId);
	}
	return record.pending.updatedAt === ref.updatedAt && record.pending.createdAt === ref.createdAt;
}

/**
 * True when `target` is listed in `foldedFrom` of at least one surviving unfolded journal record
 * (directly or transitively through intermediate compacted records).
 */
export function isRecordFoldedInto(
	target: PendingJournalRecord,
	records: PendingJournalRecord[]
): boolean {
	const candidates = records.filter(
		(record) =>
			!(record.writerId === target.writerId && sameJournalVersion(record.pending, target.pending))
	);
	if (!candidates.length) return false;
	const unfolded = filterUnfoldedJournalRecords(candidates);
	const visited = new Set<PendingJournalRecord>(unfolded);
	const queue = [...unfolded];
	while (queue.length) {
		const current = queue.shift()!;
		for (const ref of current.pending.foldedFrom ?? []) {
			if (matchesFoldedRef(target, ref)) return true;
			for (const intermediate of candidates) {
				if (!visited.has(intermediate) && matchesFoldedRef(intermediate, ref)) {
					visited.add(intermediate);
					queue.push(intermediate);
				}
			}
		}
	}
	return false;
}

/**
 * Omit exact ancestor journal versions that were already folded into a surviving compacted entry,
 * so a partial retirement failure (`removeItem` error) never replays or conflicts against itself.
 */
export function filterUnfoldedJournalRecords(
	records: PendingJournalRecord[]
): PendingJournalRecord[] {
	if (records.length <= 1) return records;
	const byRecency = [...records].sort(
		(a, b) =>
			b.pending.updatedAt - a.pending.updatedAt ||
			(b.pending.createdAt ?? b.pending.updatedAt) - (a.pending.createdAt ?? a.pending.updatedAt) ||
			b.writerId.localeCompare(a.writerId)
	);
	const foldsMap = new Map<PendingJournalRecord, Set<PendingJournalRecord>>(
		byRecency.map((record) => [record, new Set()])
	);
	let hasAnyFoldEdge = false;
	for (const compactor of byRecency) {
		for (const ref of compactor.pending.foldedFrom ?? []) {
			for (const candidate of byRecency) {
				if (candidate === compactor) continue;
				if (matchesFoldedRef(candidate, ref)) {
					foldsMap.get(compactor)!.add(candidate);
					hasAnyFoldEdge = true;
				}
			}
		}
	}
	if (!hasAnyFoldEdge) return records;
	for (let i = 0; i < byRecency.length; i += 1) {
		for (let j = i + 1; j < byRecency.length; j += 1) {
			const newer = byRecency[i];
			const older = byRecency[j];
			if (foldsMap.get(newer)!.has(older) && foldsMap.get(older)!.has(newer)) {
				foldsMap.get(older)!.delete(newer);
			}
		}
	}
	const surviving = new Set<PendingJournalRecord>();
	const folded = new Set<PendingJournalRecord>();
	const settled = () => surviving.size + folded.size >= byRecency.length;
	while (!settled()) {
		const remaining = byRecency.filter((record) => !surviving.has(record) && !folded.has(record));
		const root =
			remaining.find((candidate) =>
				remaining.every((other) => other === candidate || !foldsMap.get(other)!.has(candidate))
			) || remaining[0];
		surviving.add(root);
		const queue = [...foldsMap.get(root)!];
		while (queue.length) {
			const target = queue.shift()!;
			if (surviving.has(target) || folded.has(target)) continue;
			folded.add(target);
			for (const nested of foldsMap.get(target)!) {
				if (!surviving.has(nested) && !folded.has(nested)) queue.push(nested);
			}
		}
	}
	return records.filter((record) => !folded.has(record));
}

function analyzeCausalRelation(
	ancestorBase: AppState,
	ancestorLocal: AppState,
	dependentBase: AppState,
	dependentLocal: AppState,
	skipRecipes = false
): {
	hasNonDeletionMutation: boolean;
	sharesMutatedLeaf: boolean;
	hasIncludedNonDeletion: boolean;
	sharesIncludedMutatedLeaf: boolean;
	ancestorHoldsDependentPostImage: boolean;
} {
	let hasNonDeletionMutation = false;
	let sharesMutatedLeaf = false;
	let hasIncludedNonDeletion = false;
	let sharesIncludedMutatedLeaf = false;
	let ancestorHoldsDependentPostImage = false;
	const walk = (a0: unknown, a1: unknown, d0: unknown, d1: unknown): void => {
		if (a0 === a1 && d0 === d1) return;
		if (skipRecipes && a0 === ancestorBase.recipes) return;
		if (
			(a0 === undefined || Array.isArray(a0)) &&
			(a1 === undefined || Array.isArray(a1)) &&
			(d0 === undefined || Array.isArray(d0)) &&
			(d1 === undefined || Array.isArray(d1))
		) {
			if (equal(a0, a1) && equal(d0, d1)) return;
			const mA0 = indexedById(a0 || []);
			const mA1 = indexedById(a1 || []);
			const mD0 = indexedById(d0 || []);
			const mD1 = indexedById(d1 || []);
			if (mA0 && mA1 && mD0 && mD1) {
				forEachUniqueId4(mA0, mA1, mD0, mD1, (id) => {
					const iA0 = mA0.get(id);
					const iA1 = mA1.get(id);
					const iD0 = mD0.get(id);
					const iD1 = mD1.get(id);
					if (iA0 === iA1 && iD0 === iD1) return;
					walk(iA0, iA1, iD0, iD1);
				});
				return;
			}
		}
		if (
			(a0 === undefined || object(a0)) &&
			(a1 === undefined || object(a1)) &&
			(d0 === undefined || object(d0)) &&
			(d1 === undefined || object(d1))
		) {
			const canDescendObjects =
				(object(a0) && object(a1) && object(d0) && object(d1)) ||
				(a0 === undefined && object(a1) && object(d0));
			if (!canDescendObjects) {
				const aChanged = !equal(a0, a1);
				const dChanged = !equal(d0, d1);
				if (!aChanged && !dChanged) return;
				if (aChanged && a1 !== undefined) hasNonDeletionMutation = true;
				if (aChanged && dChanged) sharesMutatedLeaf = true;
				if (
					aChanged &&
					a1 !== undefined &&
					(equal(a1, d0) || (a0 === undefined && d0 !== undefined))
				) {
					hasIncludedNonDeletion = true;
					if (dChanged) sharesIncludedMutatedLeaf = true;
				}
				if (!aChanged && dChanged && d1 !== undefined && equal(a0, d1)) {
					ancestorHoldsDependentPostImage = true;
				}
				return;
			}
			const a0Rec = a0 as Record<string, unknown> | undefined;
			const a1Rec = a1 as Record<string, unknown>;
			const d0Rec = d0 as Record<string, unknown>;
			const d1Rec = d1 as Record<string, unknown> | undefined;
			if (a0Rec) {
				for (const name in a0Rec) {
					if (Object.hasOwn(a0Rec, name)) {
						walk(a0Rec[name], a1Rec[name], d0Rec[name], d1Rec?.[name]);
					}
				}
			}
			for (const name in a1Rec) {
				if (Object.hasOwn(a1Rec, name) && !(a0Rec && Object.hasOwn(a0Rec, name))) {
					walk(undefined, a1Rec[name], d0Rec[name], d1Rec?.[name]);
				}
			}
			for (const name in d0Rec) {
				if (
					Object.hasOwn(d0Rec, name) &&
					!(a0Rec && Object.hasOwn(a0Rec, name)) &&
					!Object.hasOwn(a1Rec, name)
				) {
					walk(undefined, undefined, d0Rec[name], d1Rec?.[name]);
				}
			}
			if (d1Rec) {
				for (const name in d1Rec) {
					if (
						Object.hasOwn(d1Rec, name) &&
						!(a0Rec && Object.hasOwn(a0Rec, name)) &&
						!Object.hasOwn(a1Rec, name) &&
						!Object.hasOwn(d0Rec, name)
					) {
						walk(undefined, undefined, undefined, d1Rec[name]);
					}
				}
			}
			return;
		}
		const aChanged = !equal(a0, a1);
		const dChanged = !equal(d0, d1);
		if (!aChanged && !dChanged) return;
		if (aChanged && a1 !== undefined) hasNonDeletionMutation = true;
		if (aChanged && dChanged) sharesMutatedLeaf = true;
		if (aChanged && a1 !== undefined && (equal(a1, d0) || (a0 === undefined && d0 !== undefined))) {
			hasIncludedNonDeletion = true;
			if (dChanged) sharesIncludedMutatedLeaf = true;
		}
		if (!aChanged && dChanged && d1 !== undefined && equal(a0, d1)) {
			ancestorHoldsDependentPostImage = true;
		}
	};
	walk(ancestorBase, ancestorLocal, dependentBase, dependentLocal);
	return {
		hasNonDeletionMutation,
		sharesMutatedLeaf,
		hasIncludedNonDeletion,
		sharesIncludedMutatedLeaf,
		ancestorHoldsDependentPostImage
	};
}

export function sharesMutatedTarget(
	firstBase: AppState,
	firstLocal: AppState,
	secondBase: AppState,
	secondLocal: AppState
): boolean {
	return analyzeCausalRelation(firstBase, firstLocal, secondBase, secondLocal).sharesMutatedLeaf;
}

/**
 * Compute the effective baseline for `nextLocal` when a writer with uncommitted delta
 * `(ownBase -> ownLocal)` adopts peer updates in `viewState` and stages `nextLocal`.
 */
export function derivePostHandoffBase(
	ownBase: AppState,
	ownLocal: AppState,
	viewState: AppState,
	nextLocal: AppState
): { base: AppState; needsPeerSupersede: boolean } {
	let needsPeerSupersede = false;
	const isOptionalPreferenceMap = (path: string): boolean =>
		path === 'kitchen.preferences.ratings' ||
		path === 'kitchen.preferences.reasoning' ||
		path === 'kitchen.dismissedShopping' ||
		path.startsWith('kitchen.dismissedShopping.');
	const derive = (b1: unknown, l1: unknown, b2: unknown, l2: unknown, path: string): unknown => {
		if (equal(b2, l1)) return b1 === undefined ? undefined : cloneKitchenValue(b1);
		if (equal(l1, b1)) return b2 === undefined ? undefined : cloneKitchenValue(b2);
		if (
			(b1 === undefined || object(b1)) &&
			(b2 === undefined || object(b2)) &&
			((object(l1) && object(l2)) ||
				(isOptionalPreferenceMap(path) &&
					(l1 === undefined || object(l1)) &&
					(l2 === undefined || object(l2))))
		) {
			if (b1 === undefined) {
				needsPeerSupersede = true;
				return undefined;
			}
			const nextBase: Record<string, unknown> = {};
			const b1Obj = object(b1) ? b1 : undefined;
			const l1Obj = object(l1) ? l1 : undefined;
			const b2Obj = object(b2) ? b2 : undefined;
			const l2Obj = object(l2) ? l2 : undefined;
			for (const name of new Set([
				...Object.keys(b1Obj || {}),
				...Object.keys(l1Obj || {}),
				...Object.keys(b2Obj || {}),
				...Object.keys(l2Obj || {})
			])) {
				const child = derive(
					b1Obj?.[name],
					l1Obj?.[name],
					b2Obj?.[name],
					l2Obj?.[name],
					`${path}.${name}`
				);
				if (child !== undefined) nextBase[name] = child;
			}
			return nextBase;
		}
		const optionalArray = isOptionalEntityArray(path);
		if (
			(Array.isArray(b1) && Array.isArray(l1) && Array.isArray(b2) && Array.isArray(l2)) ||
			(optionalArray &&
				(b1 === undefined || Array.isArray(b1)) &&
				(l1 === undefined || Array.isArray(l1)) &&
				(b2 === undefined || Array.isArray(b2)) &&
				(l2 === undefined || Array.isArray(l2)))
		) {
			const b1Map = indexedById(Array.isArray(b1) ? b1 : []);
			const l1Map = indexedById(Array.isArray(l1) ? l1 : []);
			const b2Map = indexedById(Array.isArray(b2) ? b2 : []);
			const l2Map = indexedById(Array.isArray(l2) ? l2 : []);
			if (b1Map && l1Map && b2Map && l2Map) {
				const nextBase: unknown[] = [];
				forEachUniqueId4(b1Map, b2Map, l1Map, l2Map, (id) => {
					const child = derive(
						b1Map.get(id),
						l1Map.get(id),
						b2Map.get(id),
						l2Map.get(id),
						`${path}[${id}]`
					);
					if (child !== undefined) nextBase.push(child);
				});
				return optionalArray && nextBase.length === 0 ? undefined : nextBase;
			}
		}
		needsPeerSupersede = true;
		return b1 === undefined ? undefined : cloneKitchenValue(b1);
	};
	const derived = derive(ownBase, ownLocal, viewState, nextLocal, 'kitchen') as AppState;
	const base = isKitchenState(derived) ? derived : sanitizeKitchenState(derived);
	return { base, needsPeerSupersede };
}

function orderPendingJournalRecordsInternal(records: PendingJournalRecord[]): {
	ordered: PendingJournalRecord[];
	orderedCanonical: PendingJournalRecord[];
} {
	if (records.length <= 1) {
		const copy = [...records];
		return { ordered: copy, orderedCanonical: copy };
	}
	const createdAtOf = (record: PendingJournalRecord): number =>
		record.pending.createdAt ?? record.pending.updatedAt;
	const rawStableOrder = [...records].sort(
		(a, b) => createdAtOf(a) - createdAtOf(b) || a.writerId.localeCompare(b.writerId)
	);
	const { canonical: stableOrder, originalByCanonical } =
		canonicalizeJournalRecords(rawStableOrder);
	const dependencies = new Map(stableOrder.map((record) => [record.writerId, new Set<string>()]));
	const dependsOn = (targetId: string, candidateAncestorId: string): boolean => {
		const visited = new Set<string>();
		const stack = [targetId];
		while (stack.length) {
			const current = stack.pop()!;
			if (current === candidateAncestorId) return true;
			if (visited.has(current)) continue;
			visited.add(current);
			for (const prev of dependencies.get(current) || []) stack.push(prev);
		}
		return false;
	};
	const addDependency = (ancestorId: string, dependentId: string): void => {
		if (ancestorId === dependentId || dependsOn(ancestorId, dependentId)) return;
		dependencies.get(dependentId)?.add(ancestorId);
	};

	// Tier 1: If `ancestor` folded an earlier snapshot of a peer that later woke up and staged a
	// newer delta, replay `ancestor` before that peer's post-fold continuation.
	for (const ancestor of stableOrder) {
		for (const ref of ancestor.pending.foldedFrom ?? []) {
			for (const dependent of stableOrder) {
				if (
					dependent !== ancestor &&
					dependent.writerId === ref.writerId &&
					!matchesFoldedRef(dependent, ref) &&
					dependent.pending.updatedAt >= ref.updatedAt
				) {
					addDependency(ancestor.writerId, dependent.writerId);
				}
			}
		}
	}

	type CandidateEdge = {
		ancestor: PendingJournalRecord;
		dependent: PendingJournalRecord;
		tier: 2 | 3 | 4 | 5;
		hasNonDeletionMutation: boolean;
	};
	const nonNoop = stableOrder.filter((record) => !equal(record.pending.base, record.pending.local));
	const unchangedRecipes =
		nonNoop.length > 1
			? new Set(
					nonNoop.filter((record) =>
						equal(record.pending.base.recipes, record.pending.local.recipes)
					)
				)
			: null;
	const candidateMap = new Map<string, CandidateEdge>();
	const edgeKey = (a: string, b: string) => `${a}\u0000${b}`;
	for (const ancestor of nonNoop) {
		for (const dependent of nonNoop) {
			if (ancestor === dependent) continue;
			const exactHandoff = equal(ancestor.pending.local, dependent.pending.base);
			const ancestorRecipesUnchanged = Boolean(unchangedRecipes?.has(ancestor));
			const fullInclusion =
				exactHandoff ||
				causallyIncludesDelta(
					ancestor.pending.base,
					ancestor.pending.local,
					dependent.pending.base,
					ancestorRecipesUnchanged
				);
			const relation = analyzeCausalRelation(
				ancestor.pending.base,
				ancestor.pending.local,
				dependent.pending.base,
				dependent.pending.local,
				Boolean(ancestorRecipesUnchanged && unchangedRecipes?.has(dependent))
			);
			const partialHandoff =
				!fullInclusion && relation.hasIncludedNonDeletion && relation.sharesIncludedMutatedLeaf;
			if (!fullInclusion && !partialHandoff) continue;
			if (
				!exactHandoff &&
				!relation.sharesIncludedMutatedLeaf &&
				relation.ancestorHoldsDependentPostImage
			) {
				continue;
			}
			if (
				!exactHandoff &&
				!partialHandoff &&
				!relation.hasNonDeletionMutation &&
				!relation.sharesMutatedLeaf
			) {
				continue;
			}
			const tier: 2 | 3 | 4 | 5 = exactHandoff
				? 2
				: fullInclusion
					? relation.hasNonDeletionMutation
						? 3
						: 4
					: 5;
			candidateMap.set(edgeKey(ancestor.writerId, dependent.writerId), {
				ancestor,
				dependent,
				tier,
				hasNonDeletionMutation: partialHandoff
					? relation.hasIncludedNonDeletion
					: relation.hasNonDeletionMutation
			});
		}
	}

	const forwardOrder = (a: CandidateEdge, b: CandidateEdge): number => {
		const aForwardUpdated = a.ancestor.pending.updatedAt <= a.dependent.pending.updatedAt ? 0 : 1;
		const bForwardUpdated = b.ancestor.pending.updatedAt <= b.dependent.pending.updatedAt ? 0 : 1;
		if (aForwardUpdated !== bForwardUpdated) return aForwardUpdated - bForwardUpdated;
		const aForwardCreated = createdAtOf(a.ancestor) <= createdAtOf(a.dependent) ? 0 : 1;
		const bForwardCreated = createdAtOf(b.ancestor) <= createdAtOf(b.dependent) ? 0 : 1;
		return aForwardCreated - bForwardCreated;
	};

	const deleterPrecedesCreator = (deleter: CandidateEdge, creator: CandidateEdge): boolean =>
		deleter.ancestor.pending.updatedAt <= creator.ancestor.pending.updatedAt &&
		createdAtOf(deleter.ancestor) <= createdAtOf(creator.ancestor);

	const resolveMutualPair = (first: CandidateEdge, second: CandidateEdge): void => {
		if (first.hasNonDeletionMutation !== second.hasNonDeletionMutation) {
			const creator = first.hasNonDeletionMutation ? first : second;
			const deleter = first.hasNonDeletionMutation ? second : first;
			const deleterFinishedBeforeCreatorStarted =
				deleter.ancestor.pending.updatedAt < createdAtOf(creator.ancestor) &&
				createdAtOf(deleter.ancestor) < createdAtOf(creator.ancestor);
			const chosen = deleterFinishedBeforeCreatorStarted ? deleter : creator;
			addDependency(chosen.ancestor.writerId, chosen.dependent.writerId);
			return;
		}
		const uDiff = first.ancestor.pending.updatedAt - second.ancestor.pending.updatedAt;
		if (uDiff < 0) {
			addDependency(first.ancestor.writerId, first.dependent.writerId);
		} else if (uDiff > 0) {
			addDependency(second.ancestor.writerId, second.dependent.writerId);
		} else {
			const cDiff = createdAtOf(first.ancestor) - createdAtOf(second.ancestor);
			if (cDiff < 0) {
				addDependency(first.ancestor.writerId, first.dependent.writerId);
			} else if (cDiff > 0) {
				addDependency(second.ancestor.writerId, second.dependent.writerId);
			} else {
				const chosen =
					stableOrder.indexOf(first.ancestor) <= stableOrder.indexOf(second.ancestor)
						? first
						: second;
				addDependency(chosen.ancestor.writerId, chosen.dependent.writerId);
			}
		}
	};

	// Process tiers from strongest (2: exact handoff) to weakest (5: partial shared-leaf handoff).
	// A weaker reverse edge never blocks a stronger forward edge unless a later pure-deletion delta
	// landed back on an earlier creator's baseline; equal-strength mutual edges resolve deterministically.
	const isSymmetricStrength = (a: CandidateEdge, b: CandidateEdge): boolean => {
		if (a.tier === b.tier || (a.tier >= 3 && a.tier <= 4 && b.tier >= 3 && b.tier <= 4)) {
			return true;
		}
		if (a.hasNonDeletionMutation !== b.hasNonDeletionMutation) {
			const creator = a.hasNonDeletionMutation ? a : b;
			const deleter = a.hasNonDeletionMutation ? b : a;
			return !deleterPrecedesCreator(deleter, creator);
		}
		return false;
	};

	for (const currentTier of [2, 3, 4, 5] as const) {
		const unidirectional: CandidateEdge[] = [];
		const mutualForTier: Array<[CandidateEdge, CandidateEdge]> = [];
		const seenMutual = new Set<string>();
		for (const edge of candidateMap.values()) {
			if (edge.tier !== currentTier) continue;
			const reverseKey = edgeKey(edge.dependent.writerId, edge.ancestor.writerId);
			const reverse = candidateMap.get(reverseKey);
			if (reverse && isSymmetricStrength(edge, reverse)) {
				// Defer cross-tier inverse pairs until max(tier) so stronger unidirectional edges apply first.
				if (Math.max(edge.tier, reverse.tier) !== currentTier) continue;
				const pairId =
					edge.ancestor.writerId < edge.dependent.writerId
						? edgeKey(edge.ancestor.writerId, edge.dependent.writerId)
						: reverseKey;
				if (!seenMutual.has(pairId)) {
					seenMutual.add(pairId);
					mutualForTier.push([edge, reverse]);
				}
				continue;
			}
			if (reverse && reverse.tier < edge.tier) {
				// Stronger reverse edge was already applied in an earlier tier.
				continue;
			}
			unidirectional.push(edge);
		}
		unidirectional.sort(forwardOrder);
		for (const edge of unidirectional) {
			addDependency(edge.ancestor.writerId, edge.dependent.writerId);
		}
		for (const [first, second] of mutualForTier) {
			resolveMutualPair(first, second);
		}
	}

	const orderedCanonical: PendingJournalRecord[] = [];
	const ordered: PendingJournalRecord[] = [];
	const remaining = new Map(stableOrder.map((record) => [record.writerId, record]));
	while (remaining.size) {
		const ready = stableOrder.filter(
			(record) =>
				remaining.has(record.writerId) &&
				[...(dependencies.get(record.writerId) || [])].every((id) => !remaining.has(id))
		);
		const next = ready[0] || stableOrder.find((record) => remaining.has(record.writerId))!;
		orderedCanonical.push(next);
		ordered.push(originalByCanonical.get(next) ?? next);
		remaining.delete(next.writerId);
	}
	return { ordered, orderedCanonical };
}

/** Order journal snapshots by folded lineage, creation timestamp, and cycle-safe causal inclusion. */
export function orderPendingJournalRecords(
	records: PendingJournalRecord[]
): PendingJournalRecord[] {
	return orderPendingJournalRecordsInternal(records).ordered;
}

function composeDeltaPair(
	firstBase: AppState,
	firstLocal: AppState,
	secondBase: AppState,
	secondLocal: AppState,
	prefer?: 'local' | 'remote',
	deletedOfflinePaths?: Set<string>
): { base: AppState; local: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	let cachedLocalsDiffer: boolean | undefined;
	const getLocalsDiffer = (): boolean => (cachedLocalsDiffer ??= !equal(firstLocal, secondLocal));
	const isOptionalPreferenceMap = (path: string): boolean =>
		path === 'kitchen.preferences.ratings' ||
		path === 'kitchen.preferences.reasoning' ||
		path === 'kitchen.dismissedShopping' ||
		path.startsWith('kitchen.dismissedShopping.');
	const chooseConflict = (
		path: string,
		segments: PathSegment[],
		b1: unknown,
		l1: unknown,
		_b2: unknown,
		l2: unknown
	): { base: unknown; local: unknown } => {
		conflicts.push({
			path,
			local: l2 === undefined ? undefined : cloneKitchenValue(l2),
			remote: l1 === undefined ? undefined : cloneKitchenValue(l1),
			segments
		});
		return prefer === 'local' ? { base: b1, local: l2 } : { base: b1, local: l1 };
	};
	const compose = (
		b1: unknown,
		l1: unknown,
		b2: unknown,
		l2: unknown,
		path: string,
		segments: PathSegment[]
	): { base: unknown; local: unknown } => {
		if (l2 === b2) return { base: b1, local: l1 };
		if (l1 === b1 && (b1 !== undefined || !deletedOfflinePaths?.size)) {
			return { base: b2, local: l2 };
		}
		if (b2 === l1 && !deletedOfflinePaths) return { base: b1, local: l2 };
		if (equal(l2, b2)) return { base: b1, local: l1 };
		if (equal(l1, b1)) {
			if (b1 === undefined && l1 === undefined && deletedOfflinePaths?.has(path)) {
				if (b2 !== undefined) {
					const chosen = chooseConflict(path, segments, undefined, undefined, b2, l2);
					if (chosen.local !== undefined) deletedOfflinePaths.delete(path);
					return chosen;
				}
				if (l2 !== undefined) deletedOfflinePaths.delete(path);
			}
			return { base: b2, local: l2 };
		}
		if (equal(b2, l1)) {
			if (b1 === undefined && l1 !== undefined && l2 === undefined) {
				deletedOfflinePaths?.add(path);
			} else if (l2 !== undefined) {
				deletedOfflinePaths?.delete(path);
			}
			return { base: b1, local: l2 };
		}

		if (
			(b1 === undefined || object(b1)) &&
			(b2 === undefined || object(b2)) &&
			((object(l1) && object(l2)) ||
				(isOptionalPreferenceMap(path) &&
					(l1 === undefined || object(l1)) &&
					(l2 === undefined || object(l2))))
		) {
			const nextBase: Record<string, unknown> = {};
			const nextLocal: Record<string, unknown> = {};
			const b1Obj = object(b1) ? b1 : undefined;
			const l1Obj = object(l1) ? l1 : undefined;
			const b2Obj = object(b2) ? b2 : undefined;
			const l2Obj = object(l2) ? l2 : undefined;
			for (const name of new Set([
				...Object.keys(b1Obj || {}),
				...Object.keys(l1Obj || {}),
				...Object.keys(b2Obj || {}),
				...Object.keys(l2Obj || {})
			])) {
				const entry = compose(
					b1Obj?.[name],
					l1Obj?.[name],
					b2Obj?.[name],
					l2Obj?.[name],
					`${path}.${name}`,
					[...segments, { kind: 'prop', key: name }]
				);
				if (entry.base !== undefined) nextBase[name] = entry.base;
				if (entry.local !== undefined) nextLocal[name] = entry.local;
			}
			if (path.startsWith('kitchen.recipes[') && path.endsWith(']') && l1Obj && l2Obj) {
				normalizeMergedRecipeDurations(nextLocal, b2Obj ?? b1Obj, l2Obj, l1Obj, prefer);
			}
			const omitEmptyOptionalLocal =
				isOptionalPreferenceMap(path) &&
				Object.keys(nextLocal).length === 0 &&
				(l1 === undefined || l2 === undefined);
			return {
				base: b1 === undefined ? undefined : nextBase,
				local: omitEmptyOptionalLocal ? undefined : nextLocal
			};
		}

		const optionalArray = isOptionalEntityArray(path);
		if (
			(Array.isArray(b1) && Array.isArray(l1) && Array.isArray(b2) && Array.isArray(l2)) ||
			(optionalArray &&
				(b1 === undefined || Array.isArray(b1)) &&
				(l1 === undefined || Array.isArray(l1)) &&
				(b2 === undefined || Array.isArray(b2)) &&
				(l2 === undefined || Array.isArray(l2)))
		) {
			const b1Map = indexedById(Array.isArray(b1) ? b1 : []);
			const l1Map = indexedById(Array.isArray(l1) ? l1 : []);
			const b2Map = indexedById(Array.isArray(b2) ? b2 : []);
			const l2Map = indexedById(Array.isArray(l2) ? l2 : []);
			if (b1Map && l1Map && b2Map && l2Map) {
				const entries = new Map<string, { base: unknown; local: unknown }>();
				forEachUniqueId4(l1Map, l2Map, b1Map, b2Map, (id) => {
					const iB1 = b1Map.get(id);
					const iL1 = l1Map.get(id);
					const iB2 = b2Map.get(id);
					const iL2 = l2Map.get(id);
					if (iL2 === iB2) {
						entries.set(id, { base: iB1, local: iL1 });
						return;
					}
					entries.set(
						id,
						compose(iB1, iL1, iB2, iL2, `${path}[${id}]`, [...segments, { kind: 'id', id }])
					);
				});
				const nextBase: unknown[] = [];
				forEachUniqueId4(b1Map, b2Map, l1Map, l2Map, (id) => {
					const value = entries.get(id)?.base;
					if (value !== undefined) nextBase.push(value);
				});
				const nextLocal: unknown[] = [];
				forEachUniqueId4(l1Map, l2Map, b1Map, b2Map, (id) => {
					const value = entries.get(id)?.local;
					if (value !== undefined) nextLocal.push(value);
				});
				return {
					base: optionalArray && nextBase.length === 0 ? undefined : nextBase,
					local: optionalArray && nextLocal.length === 0 ? undefined : nextLocal
				};
			}
		}

		const concurrentPantryQuantity =
			segments.length === 3 &&
			segments[0].kind === 'prop' &&
			segments[0].key === 'pantry' &&
			segments[1].kind === 'id' &&
			segments[2].kind === 'prop' &&
			segments[2].key === 'quantity' &&
			typeof b1 === 'number' &&
			typeof l1 === 'number' &&
			typeof b2 === 'number' &&
			typeof l2 === 'number' &&
			getLocalsDiffer();
		if (equal(l1, l2) && !concurrentPantryQuantity) {
			return { base: b1, local: l1 };
		}
		return chooseConflict(path, segments, b1, l1, b2, l2);
	};

	if (equal(secondLocal, secondBase)) {
		return {
			base: firstBase,
			local: firstLocal,
			conflicts: []
		};
	}
	if (!deletedOfflinePaths?.size && equal(firstLocal, firstBase)) {
		return {
			base: secondBase,
			local: secondLocal,
			conflicts: []
		};
	}
	if (!deletedOfflinePaths && equal(secondBase, firstLocal)) {
		return {
			base: firstBase,
			local: secondLocal,
			conflicts: []
		};
	}

	const hasAnyMealDeductions =
		hasCompletedMealWithDeductions(firstBase.meals) ||
		hasCompletedMealWithDeductions(secondBase.meals) ||
		hasCompletedMealWithDeductions(firstLocal.meals) ||
		hasCompletedMealWithDeductions(secondLocal.meals);
	let sharedMealBase: AppState | null = null;
	let canDecomposeConcurrentMealDeductions = false;
	if (hasAnyMealDeductions && equal(firstBase.pantry, secondBase.pantry)) {
		const firstBaseMealsById =
			(indexedById(firstBase.meals) as Map<string, Meal> | null) ??
			new Map(firstBase.meals.map((meal) => [meal.id, meal]));
		const secondBaseMealsById =
			(indexedById(secondBase.meals) as Map<string, Meal> | null) ??
			new Map(secondBase.meals.map((meal) => [meal.id, meal]));
		sharedMealBase = {
			...firstBase,
			meals: [
				...firstBase.meals,
				...secondBase.meals.filter((meal) => !firstBaseMealsById.has(meal.id))
			].map((meal) => {
				const other = secondBaseMealsById.get(meal.id);
				return !meal.completedAt && other?.completedAt ? other : meal;
			})
		};
		canDecomposeConcurrentMealDeductions =
			newlyCompletedMeals(sharedMealBase, firstLocal).length > 0 ||
			newlyCompletedMeals(sharedMealBase, secondLocal).length > 0;
	}
	const firstEffectiveLocal =
		canDecomposeConcurrentMealDeductions && sharedMealBase
			? restoreMealPantryDeductions(sharedMealBase, firstLocal)
			: firstLocal;
	const secondEffectiveLocal =
		canDecomposeConcurrentMealDeductions && sharedMealBase
			? restoreMealPantryDeductions(sharedMealBase, secondLocal)
			: secondLocal;

	const composed = compose(
		firstBase,
		firstEffectiveLocal,
		secondBase,
		secondEffectiveLocal,
		'kitchen',
		[]
	);
	const base = composed.base as AppState;
	const rawComposedLocal = composed.local as AppState;
	const local: AppState = {
		...rawComposedLocal,
		pantry: rawComposedLocal.pantry.slice(),
		recipes: validatedImmutableRecipes.has(rawComposedLocal.recipes)
			? rawComposedLocal.recipes
			: rawComposedLocal.recipes.slice(),
		meals: rawComposedLocal.meals.slice(),
		shopping: rawComposedLocal.shopping.slice()
	};
	reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
	if (canDecomposeConcurrentMealDeductions && sharedMealBase) {
		local.meals = normalizeMergedMeals(local.meals);
		const sharedBaseMealsById = new Map(sharedMealBase.meals.map((meal) => [meal.id, meal]));
		const accepted = local.meals.filter((meal) =>
			hasMealPantryDeductionChange(sharedBaseMealsById.get(meal.id), meal)
		);
		const reconciled = reconcileMealPantryDeductions(local.pantry, local.meals, accepted, {
			base: sharedMealBase,
			local: secondLocal,
			remote: firstLocal,
			localNormalized: secondEffectiveLocal,
			remoteNormalized: firstEffectiveLocal,
			recipes: [...local.recipes, ...secondLocal.recipes, ...firstLocal.recipes],
			prefer,
			conflicts
		});
		local.pantry = reconciled.pantry;
		local.meals = reconciled.meals;
	}
	return { base, local, conflicts };
}

function composePendingKitchenJournalDetailed(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote',
	cloneSingle = false
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: DetailedConflict[];
} | null {
	const unfolded = filterUnfoldedJournalRecords(records);
	if (!unfolded.length) return null;
	const { ordered, orderedCanonical } = orderPendingJournalRecordsInternal(unfolded);
	if (orderedCanonical.length === 1) {
		return {
			ordered,
			base: cloneSingle
				? cloneKitchenStateForSync(orderedCanonical[0].pending.base)
				: orderedCanonical[0].pending.base,
			local: cloneSingle
				? cloneKitchenStateForSync(
						orderedCanonical[0].pending.local,
						orderedCanonical[0].pending.base
					)
				: orderedCanonical[0].pending.local,
			conflicts: []
		};
	}
	let effectiveBase = orderedCanonical[0].pending.base;
	let effectiveLocal = orderedCanonical[0].pending.local;
	const rawConflicts: DetailedConflict[] = [];
	const deletedOfflinePaths = orderedCanonical.length > 2 ? new Set<string>() : undefined;
	for (let index = 1; index < orderedCanonical.length; index += 1) {
		const record = orderedCanonical[index];
		const isLastStep = index === orderedCanonical.length - 1;
		const step = composeDeltaPair(
			effectiveBase,
			effectiveLocal,
			record.pending.base,
			record.pending.local,
			prefer,
			deletedOfflinePaths
		);
		effectiveBase = isLastStep && cloneSingle ? cloneKitchenStateForSync(step.base) : step.base;
		effectiveLocal =
			isLastStep && cloneSingle ? cloneKitchenStateForSync(step.local, effectiveBase) : step.local;
		rawConflicts.push(...step.conflicts);
	}
	return { ordered, base: effectiveBase, local: effectiveLocal, conflicts: rawConflicts };
}

/** Compose ordered journal records into a single (effectiveBase, effectiveLocal) delta for sync. */
export function composePendingKitchenJournalForSync(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote'
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: SyncConflict[];
} | null {
	const composed = composePendingKitchenJournalDetailed(records, prefer, true);
	if (!composed) return null;
	const conflicts: SyncConflict[] = [];
	for (const conflict of composed.conflicts) {
		const entry: SyncConflict = {
			path: conflict.path,
			local: conflict.local,
			remote: conflict.remote
		};
		const existingIndex = conflicts.findIndex((item) => item.path === conflict.path);
		if (existingIndex >= 0) conflicts[existingIndex] = entry;
		else conflicts.push(entry);
	}
	return {
		ordered: composed.ordered,
		base: composed.base,
		local: composed.local,
		conflicts
	};
}

/** Compose writer snapshots into a net baseline/local delta and reconcile once against remote. */
function mergePendingKitchenJournalImpl(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote',
	forInternalSync = false
): { state: AppState; conflicts: SyncConflict[] } {
	const composed = composePendingKitchenJournalDetailed(records, 'local', false);
	if (!composed) {
		return {
			state: forInternalSync ? cloneKitchenStateForSync(remote) : cloneKitchenValue(remote),
			conflicts: []
		};
	}
	const {
		ordered,
		base: composedBase,
		local: composedLocal,
		conflicts: rawLocalConflicts
	} = composed;
	const canonLocal = shareStateRefsAgainst(composedBase, composedLocal);
	const canonRemote = shareStateRefsAgainst(composedBase, remote, canonLocal);
	const remoteMerged = mergeKitchenStatesDetailed(
		composedBase,
		canonLocal,
		canonRemote,
		prefer,
		forInternalSync
	);
	if (!rawLocalConflicts.length) {
		return {
			state: remoteMerged.state,
			conflicts: remoteMerged.conflicts.map(({ path, local: mine, remote: theirs }) => ({
				path,
				local: mine,
				remote: theirs
			}))
		};
	}
	const localConflicts: DetailedConflict[] = [];
	for (const candidate of rawLocalConflicts) {
		if (
			localConflicts.some(
				(existing) =>
					existing.segments.length < candidate.segments.length &&
					segmentsStartWith(existing.segments, candidate.segments)
			)
		) {
			continue;
		}
		for (let index = localConflicts.length - 1; index >= 0; index -= 1) {
			if (segmentsStartWith(candidate.segments, localConflicts[index].segments)) {
				localConflicts.splice(index, 1);
			}
		}
		localConflicts.push(candidate);
	}
	const state = cloneKitchenValue(remoteMerged.state);
	const combined: DetailedConflict[] = [];
	for (const localConflict of localConflicts) {
		if (
			remoteMerged.conflicts.some((remoteConflict) =>
				segmentsStartWith(remoteConflict.segments, localConflict.segments)
			)
		) {
			continue;
		}
		if (localConflict.orphanedMeal) {
			const { mealId, recipeId } = localConflict.orphanedMeal;
			const localPreview = cloneKitchenValue(composedLocal);
			const localMeals = ordered.flatMap((record) => record.pending.local.meals);
			const plannedMeal = localMeals.find((item) => item.id === mealId);
			if (plannedMeal && !localPreview.meals.some((item) => item.id === mealId)) {
				collectionIndexCache.delete(localPreview.meals);
				localPreview.meals.push(cloneKitchenValue(plannedMeal));
			}
			combined.push({
				...localConflict,
				local: describeMealRecipe(localPreview, mealId, recipeId),
				remote: describeMealRecipe(remote, mealId, recipeId)
			});
			if (prefer === 'remote') {
				restoreFromRemote(state, remote, [
					{ kind: 'prop', key: 'meals' },
					{ kind: 'id', id: mealId }
				]);
				restoreFromRemote(state, remote, [
					{ kind: 'prop', key: 'recipes' },
					{ kind: 'id', id: recipeId }
				]);
			} else if (!prefer) {
				if (plannedMeal && !state.meals.some((item) => item.id === mealId)) {
					collectionIndexCache.delete(state.meals);
					state.meals.push(cloneKitchenValue(plannedMeal));
				}
				const candidates = [
					...ordered.flatMap((record) => record.pending.local.recipes),
					...remote.recipes
				];
				const recipe = candidates.find((item) => item.id === recipeId);
				if (recipe && !state.recipes.some((item) => item.id === recipeId)) {
					state.recipes = [...state.recipes, cloneKitchenValue(recipe)];
				}
			}
		} else if (localConflict.pantryDeduction) {
			const { pantryId } = localConflict.pantryDeduction;
			const remoteMealsById = new Map(remote.meals.map((meal) => [meal.id, meal]));
			const candidateMeals = state.meals.filter(
				(meal) =>
					Boolean(meal.completedAt) &&
					computeMealPantryDeductionDeltas(remoteMealsById.get(meal.id), meal).some(
						(entry) => entry.pantryId === pantryId && entry.delta > 0
					) &&
					ordered.some((record) =>
						(
							record.pending.local.meals.find((entry) => entry.id === meal.id)?.pantryDeductions ??
							[]
						).some(
							(entry) =>
								entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
						)
					)
			);
			const originalMeals = candidateMeals.map((meal) => {
				const source = ordered
					.slice()
					.reverse()
					.map((record) => record.pending.local.meals.find((entry) => entry.id === meal.id))
					.find((entry) => entry?.pantryDeductions?.length);
				return source ? structuredClone(source) : meal;
			});
			const recipesById = new Map(
				[...state.recipes, ...remote.recipes].map((recipe) => [recipe.id, recipe])
			);
			const mealLabels = buildMealLabels(originalMeals, recipesById);
			const localOutcome: PantryChoiceOutcome = {
				item: remoteMerged.state.pantry.find((item) => item.id === pantryId),
				orderedMeals: candidateMeals,
				deductionsByMealId: new Map(
					candidateMeals.map((meal) => [
						meal.id,
						(meal.pantryDeductions ?? []).filter((entry) => entry.pantryId === pantryId)
					])
				)
			};
			const remoteOutcome: PantryChoiceOutcome = {
				item: remote.pantry.find((item) => item.id === pantryId),
				orderedMeals: candidateMeals,
				deductionsByMealId: new Map(
					candidateMeals.map((meal) => {
						const remoteMeal = remoteMealsById.get(meal.id);
						const remoteEntries = remoteMeal?.completedAt
							? (remoteMeal.pantryDeductions ?? []).filter((entry) => entry.pantryId === pantryId)
							: [];
						return [meal.id, remoteEntries];
					})
				)
			};
			combined.push({
				...localConflict,
				local: describePantryDeductionOutcome(localOutcome, originalMeals, pantryId, mealLabels),
				remote: describePantryDeductionOutcome(remoteOutcome, originalMeals, pantryId, mealLabels)
			});
			if (prefer !== 'local') {
				restoreFromRemote(state, remote, [
					{ kind: 'prop', key: 'pantry' },
					{ kind: 'id', id: pantryId }
				]);
				const stripMap = new Map<string, Map<string, PantryDeduction[]>>();
				for (const meal of candidateMeals) {
					const remoteMeal = remoteMealsById.get(meal.id);
					const remoteEntries = remoteMeal?.completedAt
						? (remoteMeal.pantryDeductions ?? []).filter((entry) => entry.pantryId === pantryId)
						: [];
					stripMap.set(meal.id, new Map([[pantryId, remoteEntries]]));
				}
				state.meals = applyDeductionReplacementsToMeals(state.meals, stripMap);
			}
		} else {
			const baseValue = getAtSegments(composedBase, localConflict.segments);
			const localValue = getAtSegments(composedLocal, localConflict.segments);
			const remoteValue = getAtSegments(remote, localConflict.segments);
			const peerValue =
				localConflict.remote === undefined ? undefined : structuredClone(localConflict.remote);
			const useCompetingPeerValue =
				equal(remoteValue, baseValue) &&
				(baseValue === undefined || equal(localValue, remoteValue));
			combined.push({
				...localConflict,
				local: localValue,
				remote: useCompetingPeerValue ? peerValue : remoteValue
			});
			if (prefer !== 'local') {
				if (useCompetingPeerValue) {
					assignAtSegments(state, localConflict.segments, peerValue, remote);
				} else {
					restoreFromRemote(state, remote, localConflict.segments);
				}
			}
		}
	}
	for (const remoteConflict of remoteMerged.conflicts) {
		if (
			combined.some((existing) => segmentsStartWith(existing.segments, remoteConflict.segments))
		) {
			continue;
		}
		combined.push(remoteConflict);
	}
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	state.meals = normalizeMergedMeals(
		state.meals.filter((meal) => !meal.recipeId || recipeIds.has(meal.recipeId))
	);
	return {
		state,
		conflicts: combined.map(({ path, local: mine, remote: theirs }) => ({
			path,
			local: mine,
			remote: theirs
		}))
	};
}

/** Compose writer snapshots into a net baseline/local delta and reconcile once against remote. */
export function mergePendingKitchenJournal(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	return mergePendingKitchenJournalImpl(records, remote, prefer, false);
}

export function mergePendingKitchenJournalForSync(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	return mergePendingKitchenJournalImpl(records, remote, prefer, true);
}

function prepareMergedStateForPut(mergedState: AppState, remoteState: AppState): AppState {
	if (isKitchenState(mergedState)) return mergedState;
	return repairLegacyKitchenState(mergedState, remoteState) ?? sanitizeKitchenState(mergedState);
}

export type KitchenSyncBaseline = {
	state: AppState;
	etag: string | null;
};

export type KitchenSyncOptions = {
	baseline?: KitchenSyncBaseline | null;
	reviewedWriters?: readonly FoldedJournalRef[] | null;
};

function hasNonEmptyEtag(etag: string | null | undefined): etag is string {
	return typeof etag === 'string' && etag.trim().length > 0;
}

export function captureJournalWriterRefs(records: PendingJournalRecord[]): FoldedJournalRef[] {
	return filterUnfoldedJournalRecords(records).map((record) => ({
		writerId: record.writerId,
		...(record.pending.writeId !== undefined ? { writeId: record.pending.writeId } : {}),
		updatedAt: record.pending.updatedAt,
		...(record.pending.createdAt !== undefined ? { createdAt: record.pending.createdAt } : {})
	}));
}

export function matchesReviewedJournalWriters(
	records: PendingJournalRecord[],
	reviewedWriters: readonly FoldedJournalRef[] | null
): boolean {
	if (!reviewedWriters) return false;
	const unfolded = filterUnfoldedJournalRecords(records);
	if (unfolded.length !== reviewedWriters.length) return false;
	return unfolded.every((record) => reviewedWriters.some((ref) => matchesFoldedRef(record, ref)));
}

/** Reconcile account-scoped writer deltas using optimistic conditional writes when a baseline is confirmed. */
export async function syncPendingKitchenJournal(
	records: PendingJournalRecord[],
	transport: KitchenTransport,
	prefer?: 'local' | 'remote',
	reviewedEtag?: string | null,
	optionsOrReviewedWriters?: KitchenSyncOptions | readonly FoldedJournalRef[] | null
): Promise<KitchenSyncResult> {
	const options: KitchenSyncOptions | undefined =
		optionsOrReviewedWriters && !Array.isArray(optionsOrReviewedWriters)
			? (optionsOrReviewedWriters as KitchenSyncOptions)
			: undefined;
	const reviewedWriters: readonly FoldedJournalRef[] | null | undefined =
		optionsOrReviewedWriters === null || Array.isArray(optionsOrReviewedWriters)
			? optionsOrReviewedWriters
			: options?.reviewedWriters;
	const identity = { ...transport.identity };
	if (!records.length) throw new Error('There are no offline changes to sync.');
	for (const record of records) {
		assertSameSyncIdentity(identity, {
			userId: record.pending.userId,
			householdId: record.pending.householdId
		});
	}
	const unfoldedRecords = filterUnfoldedJournalRecords(records);
	if (prefer) {
		const firstActive = unfoldedRecords.length
			? orderPendingJournalRecords(unfoldedRecords)[0]
			: records[0];
		const expectedEtag =
			reviewedEtag !== undefined ? reviewedEtag : (firstActive?.pending.etag ?? null);
		assertSameSyncIdentity(identity, transport.identity);
		const remote = await transport.get();
		assertSameSyncIdentity(identity, remote);
		assertSameSyncIdentity(identity, transport.identity);
		const writersMatch =
			reviewedWriters === undefined || matchesReviewedJournalWriters(records, reviewedWriters);
		if (!hasNonEmptyEtag(expectedEtag) || remote.etag !== expectedEtag || !writersMatch) {
			const recomputed = mergePendingKitchenJournal(records, remote.state);
			return {
				state: recomputed.state,
				etag: remote.etag,
				conflicts: recomputed.conflicts,
				saved: false,
				staleEtag: true,
				remoteState: cloneKitchenValue(remote.state)
			};
		}
		const resolved = mergePendingKitchenJournal(records, remote.state, prefer);
		try {
			assertSameSyncIdentity(identity, transport.identity);
			const result = await transport.put(
				prepareMergedStateForPut(resolved.state, remote.state),
				expectedEtag
			);
			assertSameSyncIdentity(identity, transport.identity);
			return { ...result, conflicts: [], saved: true };
		} catch (error) {
			if ((error as { status?: number }).status !== 412) throw error;
			assertSameSyncIdentity(identity, transport.identity);
			const latest = await transport.get();
			assertSameSyncIdentity(identity, latest);
			assertSameSyncIdentity(identity, transport.identity);
			const recomputed = mergePendingKitchenJournal(records, latest.state);
			return {
				state: recomputed.state,
				etag: latest.etag,
				conflicts: recomputed.conflicts,
				saved: false,
				staleEtag: true,
				remoteState: cloneKitchenValue(latest.state)
			};
		}
	}
	const baseline = options?.baseline ?? null;
	const baselineEtag = baseline?.etag;
	const activeRecords = unfoldedRecords.length ? unfoldedRecords : records;
	const canAttemptOptimisticPut =
		baseline !== null &&
		hasNonEmptyEtag(baselineEtag) &&
		activeRecords.every((record) => hasNonEmptyEtag(record.pending.etag));
	const optimisticMerge =
		canAttemptOptimisticPut && baseline
			? mergePendingKitchenJournal(records, baseline.state)
			: null;
	const useOptimisticAttempt = Boolean(optimisticMerge && !optimisticMerge.conflicts.length);
	for (let attempt = 0; attempt < 3; attempt += 1) {
		if (
			attempt === 0 &&
			useOptimisticAttempt &&
			baseline &&
			hasNonEmptyEtag(baselineEtag) &&
			optimisticMerge
		) {
			assertSameSyncIdentity(identity, transport.identity);
			try {
				const result = await transport.put(
					prepareMergedStateForPut(optimisticMerge.state, baseline.state),
					baselineEtag
				);
				assertSameSyncIdentity(identity, transport.identity);
				return { ...result, conflicts: [], saved: true };
			} catch (error) {
				if ((error as { status?: number }).status !== 412) throw error;
				continue;
			}
		}
		assertSameSyncIdentity(identity, transport.identity);
		const remote = await transport.get();
		assertSameSyncIdentity(identity, remote);
		assertSameSyncIdentity(identity, transport.identity);
		const merged = mergePendingKitchenJournal(records, remote.state);
		if (merged.conflicts.length) {
			return {
				state: merged.state,
				etag: remote.etag,
				conflicts: merged.conflicts,
				saved: false,
				remoteState: cloneKitchenValue(remote.state)
			};
		}
		try {
			assertSameSyncIdentity(identity, transport.identity);
			const result = await transport.put(
				prepareMergedStateForPut(merged.state, remote.state),
				remote.etag
			);
			assertSameSyncIdentity(identity, transport.identity);
			return { ...result, conflicts: [], saved: true };
		} catch (error) {
			if ((error as { status?: number }).status !== 412 || attempt === 2) throw error;
		}
	}
	throw new Error('Your household is changing quickly. Try syncing again.');
}

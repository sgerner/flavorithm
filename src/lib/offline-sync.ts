import { createNewUserState } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { isKitchenState, isKitchenStateShape } from '#lib/state-schema.ts';
import type { AppState, User } from '#lib/types.ts';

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
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
	Partial<Pick<Storage, 'key' | 'length'>>;
const key = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-pending:${user.id}:${user.householdId}`;
const confirmedStorageKey = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-confirmed:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`;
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
export const MAX_PENDING_JOURNAL_ENTRIES = 64;
export const MAX_QUARANTINED_JOURNAL_ENTRIES = 8;
export type JournalParseCacheEntry = {
	raw: string;
	pending: PendingKitchen;
	fromWrite?: boolean;
};
export type JournalParseCache = Map<string, JournalParseCacheEntry>;
const MAX_JOURNAL_PARSE_CACHE = 12;
const readJournalCachesByStorage = new WeakMap<object, JournalParseCache>();

function getStorageReadJournalCache(storage: StorageLike): JournalParseCache {
	let cache = readJournalCachesByStorage.get(storage);
	if (!cache) {
		cache = new Map();
		readJournalCachesByStorage.set(storage, cache);
	}
	return cache;
}

export function invalidateJournalParseCache(storage: StorageLike, slotKey?: string | null): void {
	const cache = readJournalCachesByStorage.get(storage);
	if (!cache) return;
	if (!slotKey) {
		cache.clear();
		return;
	}
	for (const cacheId of cache.keys()) {
		if (cacheId.endsWith(`\u0000${slotKey}`)) cache.delete(cacheId);
	}
}

function journalCacheKey(user: Pick<User, 'id' | 'householdId'>, slotKey: string): string {
	return `${user.id}\u0000${user.householdId}\u0000${slotKey}`;
}

function rememberJournalParsed(
	user: Pick<User, 'id' | 'householdId'>,
	slotKey: string,
	raw: string,
	pending: PendingKitchen
): void {
	const cacheId = journalCacheKey(user, slotKey);
	journalParseCache.delete(cacheId);
	journalParseCache.set(cacheId, { raw, pending: cloneValue(pending) });
	while (journalParseCache.size > MAX_JOURNAL_PARSE_CACHE) {
		const oldest = journalParseCache.keys().next().value;
		if (oldest === undefined) break;
		journalParseCache.delete(oldest);
	}
}

function parsePendingRawCached(
	raw: string,
	slotKey: string,
	user: Pick<User, 'id' | 'householdId'>
): PendingKitchen | null {
	const cacheId = journalCacheKey(user, slotKey);
	const hit = journalParseCache.get(cacheId);
	if (hit && hit.raw === raw) {
		journalParseCache.delete(cacheId);
		journalParseCache.set(cacheId, hit);
		return cloneValue(hit.pending);
	}
	const parsed = parsePending(JSON.parse(raw), user);
	if (parsed) {
		rememberJournalParsed(user, slotKey, raw, parsed);
	}
	return parsed;
}

/** Purge cached confirmed baselines, pending journals, and quarantined entries for a household. */
export function purgeHouseholdStorage(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>
): void {
	const jPrefix = journalPrefix(user);
	const qPrefix = quarantinePrefix(user);
	const keysToRemove = new Set<string>([
		confirmedStorageKey(user),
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
export type PendingSlotCache = Map<string, CachedPendingSlot>;
const MAX_SLOT_CACHE_ENTRIES = 128;
const validatedSlotCache = new WeakMap<StorageLike, PendingSlotCache>();

export function createPendingSlotCache(): PendingSlotCache {
	return new Map();
}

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
			? { parsed: cloneValue(candidate.parsed) }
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
						base: cloneValue(records[0].base),
						local: cloneValue(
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
			: sanitizeKitchenState(cloneValue(parsed.state));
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
	const cachePrefix = `${former.id}\u0000${former.householdId}\u0000`;
	for (const cacheId of journalParseCache.keys()) {
		if (cacheId.startsWith(cachePrefix)) journalParseCache.delete(cacheId);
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
		const seed = cloneValue(confirmed?.state || first.base || createNewUserState());
		const merged = mergePendingKitchenJournal(combinedRecords, seed, 'local');
		const hasEffectiveDelta =
			!jsonEqual(merged.state, seed) ||
			combinedRecords.some((record) => !jsonEqual(record.pending.local, record.pending.base));
		if (hasEffectiveDelta) {
			pendingSnapshot = {
				userId: former.id,
				householdId: former.householdId,
				base: seed,
				local: cloneValue(merged.state),
				etag: confirmed?.etag ?? first.etag ?? null,
				updatedAt: Math.max(...combinedRecords.map((record) => record.pending.updatedAt))
			};
			recordsSnapshot = combinedRecords.map((record) => cloneValue(record.pending));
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
			quarantinedMap.set(dedupKey, cloneValue(item));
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
	const journalUserPrefix = `flavorithm-pending-journal:v1:${encodedUser}:`;
	const quarantineUserPrefix = `flavorithm-quarantined-journal:v1:${encodedUser}:`;
	const legacyPendingPrefix = `flavorithm-pending:${activeUser.id}:`;
	const otherHouseholds = new Set<string>();
	try {
		for (let index = 0; index < storage.length; index += 1) {
			const storageKey = storage.key(index);
			if (!storageKey) continue;
			if (storageKey.startsWith(confirmedUserPrefix)) {
				const encodedHousehold = storageKey.slice(confirmedUserPrefix.length);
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

function resolveSlotCache(
	storage: StorageLike,
	slotCache?: PendingSlotCache,
	createIfMissing = false
): PendingSlotCache | undefined {
	if (slotCache) return slotCache;
	let entries = validatedSlotCache.get(storage);
	if (!entries && createIfMissing) {
		entries = new Map();
		validatedSlotCache.set(storage, entries);
	}
	return entries;
}

function readCachedSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>,
	slotCache?: PendingSlotCache
): PendingKitchen | null {
	const cached = resolveSlotCache(storage, slotCache)?.get(storageKey);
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
	storage: StorageLike,
	storageKey: string,
	raw: string,
	pending: PendingKitchen,
	slotCache?: PendingSlotCache
): void {
	if (
		typeof pending.userId !== 'string' ||
		typeof pending.householdId !== 'string' ||
		!Number.isFinite(pending.updatedAt) ||
		!(pending.etag === null || typeof pending.etag === 'string')
	) {
		return;
	}
	const entries = resolveSlotCache(storage, slotCache, true)!;
	if (!entries.has(storageKey) && entries.size >= MAX_SLOT_CACHE_ENTRIES) {
		const oldest = entries.keys().next().value;
		if (oldest !== undefined) entries.delete(oldest);
	}
	entries.set(storageKey, {
		raw,
		userId: pending.userId,
		householdId: pending.householdId,
		pending: structuredClone(pending)
	});
}

function parsePendingSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: User,
	slotCache?: PendingSlotCache
): PendingKitchen | null {
	const cached = readCachedSlot(storage, storageKey, raw, user, slotCache);
	if (cached) return cloneJsonValue(cached);
	const pending = parsePending(JSON.parse(raw), user);
	if (pending) rememberValidatedSlot(storage, storageKey, raw, pending, slotCache);
	return pending;
}

/** Return cached validated pending metadata for a storage key if its raw value is unchanged. */
export function peekValidatedPendingSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>,
	slotCache?: PendingSlotCache
): PendingKitchen | null {
	return readCachedSlot(storage, storageKey, raw, user, slotCache);
}

/**
 * Validate a candidate kitchen snapshot while allowing untouched legacy fields already present in
 * `referenceBase` to heal via `sanitizeKitchenState`. Newly introduced invalid edits still return
 * `null` and are rejected.
 */
export function repairLegacyKitchenState(
	value: unknown,
	referenceBase?: AppState | null
): AppState | null {
	const validated = validateKitchenState(value);
	if (validated) return validated;
	if (!isKitchenStateShape(value)) return null;
	if (
		!referenceBase ||
		!isKitchenStateShape(referenceBase) ||
		validateKitchenState(referenceBase) !== null
	) {
		return null;
	}
	const sanitizedBase = sanitizeKitchenState(referenceBase);
	const candidate = mergeKitchenStates(referenceBase, value, sanitizedBase, 'local').state;
	return validateKitchenState(candidate);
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

export function isFoldedJournalRef(value: unknown): value is FoldedJournalRef {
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
	if (
		!isKitchenValidationSpied() &&
		isStrictlyNormalizedKitchenState(candidate.base) &&
		isStrictlyNormalizedKitchenState(candidate.local)
	) {
		return candidate;
	}
	const validatedBase = validateKitchenState(candidate.base);
	const validatedLocal = validateKitchenState(candidate.local);
	if (
		validatedBase !== null &&
		validatedLocal !== null &&
		isCanonicallyEqual(validatedBase, candidate.base) &&
		isCanonicallyEqual(validatedLocal, candidate.local)
	) {
		return candidate;
	}
	const repairedLocal = validatedLocal ?? repairLegacyKitchenState(candidate.local, candidate.base);
	if (!repairedLocal) return null;
	return {
		...candidate,
		base: validatedBase ?? sanitizeKitchenState(candidate.base),
		local: repairedLocal
	};
}

/** Read every per-writer durable delta, plus the old single-slot format for migration. */
export function readPendingJournal(
	storage: StorageLike,
	user: User,
	options?: { slotCache?: PendingSlotCache }
): PendingJournalRead {
	const slotCache = options?.slotCache;
	const byWriter = new Map<string, PendingJournalRecord>();
	let error = '';
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') {
		let serialized: string | null = null;
		try {
			const mainKey = key(user);
			serialized = storage.getItem(mainKey);
			if (serialized === null) return { records: [], error: '' };
			const pending = parsePendingSlot(storage, mainKey, serialized, user, slotCache);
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
						keys: [{ key: mainKey, pending }]
					}
				],
				error: ''
			};
		} catch {
			if (serialized !== null) quarantineSlot(storage, user, key(user), 'legacy-main', serialized);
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
				const pending = parsePendingSlot(storage, storageKey, raw, user, slotCache);
				if (!writerId || !pending || pending.writerId !== writerId) {
					slotCache?.delete(storageKey);
					validatedSlotCache.get(storage)?.delete(storageKey);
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
				const pending = parsePendingSlot(storage, mainKey, serialized, user, slotCache);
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
export function readPendingJournal(storage: StorageLike, user: User): PendingJournalRead {
	return readPendingJournalImpl(storage, user, false);
}

export function readPendingJournalForSync(storage: StorageLike, user: User): PendingJournalRead {
	return readPendingJournalImpl(storage, user, true);
}

/** One durable latest snapshot per account and household; never stores credentials. */
export function writePending(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; slotCache?: PendingSlotCache }
): void {
	const storageKey = key({ id: pending.userId, householdId: pending.householdId });
	const raw = JSON.stringify(pending);
	storage.setItem(storageKey, raw);
	if (options?.slotCache) {
		validatedSlotCache.get(storage)?.delete(storageKey);
	}
	if (options?.prevalidated ?? (isKitchenState(pending.base) && isKitchenState(pending.local))) {
		rememberValidatedSlot(storage, storageKey, raw, pending, options?.slotCache);
	} else {
		resolveSlotCache(storage, options?.slotCache)?.delete(storageKey);
	}
}

export function writePendingJournal(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean; slotCache?: PendingSlotCache }
): void {
	if (!pending.writerId)
		throw new Error('A writer ID is required for a durable offline journal entry.');
	const storageKey = `${journalPrefix({ id: pending.userId, householdId: pending.householdId })}${encodeURIComponent(pending.writerId)}`;
	const raw = JSON.stringify(pending);
	storage.setItem(storageKey, raw);
	if (options?.slotCache) {
		validatedSlotCache.get(storage)?.delete(storageKey);
	}
	if (options?.prevalidated ?? (isKitchenState(pending.base) && isKitchenState(pending.local))) {
		rememberValidatedSlot(storage, storageKey, raw, pending, options?.slotCache);
	} else {
		resolveSlotCache(storage, options?.slotCache)?.delete(storageKey);
	}
}

function sameJournalVersion(current: PendingKitchen, expected: PendingKitchen): boolean {
	if (current.writerId && expected.writerId && current.writerId !== expected.writerId) return false;
	if (current.writeId && expected.writeId) return current.writeId === expected.writeId;
	return (
		current.updatedAt === expected.updatedAt &&
		current.createdAt === expected.createdAt &&
		current.etag === expected.etag &&
		equal(current.base, expected.base) &&
		equal(current.local, expected.local)
	);
}

/** Remove only captured versions; a peer's newer write in the same writer slot is retained. */
export function clearPendingJournalRecords(
	storage: StorageLike,
	user: User,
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
					validatedSlotCache.get(storage)?.delete(captured.key);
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

const object = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);

function isOmittedPropertyValue(value: unknown): boolean {
	return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

function normalizeArrayItem(value: unknown): unknown {
	if (isOmittedPropertyValue(value)) return null;
	if (typeof value === 'number' && !Number.isFinite(value)) return null;
	return value;
}

/**
 * Structural equality matching `JSON.stringify(a) === JSON.stringify(b)` without allocating
 * serialized buffers across untouched recipes and pantry collections.
 */
function equal(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a === 'number' && !Number.isFinite(a)) a = null;
	if (typeof b === 'number' && !Number.isFinite(b)) b = null;
	if (a === b) return true;
	if (a === null || b === null || typeof a !== typeof b) return false;
	if (typeof a !== 'object') return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let index = 0; index < a.length; index += 1) {
			if (!equal(normalizeArrayItem(a[index]), normalizeArrayItem(b[index]))) return false;
		}
		return true;
	}
	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const aKeys = Object.keys(aObj);
	let aDefined = 0;
	for (let i = 0; i < aKeys.length; i += 1) {
		const k = aKeys[i];
		const av = aObj[k];
		if (isOmittedPropertyValue(av)) continue;
		aDefined += 1;
		if (!Object.hasOwn(bObj, k)) return false;
		const bv = bObj[k];
		if (isOmittedPropertyValue(bv) || !jsonEqual(av, bv)) return false;
	}
	let bDefined = 0;
	for (const k in bObj) {
		if (Object.hasOwn(bObj, k) && !isOmittedPropertyValue(bObj[k])) bDefined += 1;
	}
}

export const equalKitchenStates = jsonEqual;
const equal = jsonEqual;

const collectionIndexCache = new WeakMap<
	readonly unknown[],
	Map<string, Record<string, unknown>> | null
>();

function isIdRecord(item: unknown): item is Record<string, unknown> & { id: string } {
	return object(item) && typeof item.id === 'string';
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

function includesDeltaNode(old: unknown, mine: unknown, candidate: unknown): boolean {
	if (mine === old || mine === candidate) return true;
	if (equal(mine, old)) return true;
	if (equal(mine, candidate)) return true;
	if (mine === undefined || candidate === undefined) return false;
	if (object(mine) && object(candidate) && (old === undefined || object(old))) {
		for (const name of new Set([
			...Object.keys(old || {}),
			...Object.keys(mine),
			...Object.keys(candidate)
		])) {
			if (
				!includesDeltaNode(
					(old as Record<string, unknown> | undefined)?.[name],
					mine[name],
					candidate[name]
				)
			) {
				return false;
			}
		}
		return true;
	}
	if (Array.isArray(mine) && Array.isArray(candidate) && Array.isArray(old)) {
		const before = indexedById(old);
		const left = indexedById(mine);
		const right = indexedById(candidate);
		if (before && left && right) {
			for (const [id, oldItem] of before) {
				const myItem = left.get(id);
				if (myItem === oldItem) continue;
				if (!includesDeltaNode(oldItem, myItem, right.get(id))) return false;
			}
			for (const [id, myItem] of left) {
				if (before.has(id)) continue;
				if (!includesDeltaNode(undefined, myItem, right.get(id))) return false;
			}
			return true;
		}
	}
	return false;
}

/**
 * True when `target` already incorporates every change between `base` and `local`, ignoring
 * independent edits or items on untouched fields and peer collections.
 */
export function causallyIncludesDelta(base: AppState, local: AppState, target: AppState): boolean {
	return includesDeltaNode(base, local, target);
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

function newlyCompletedMeals(base: AppState, snapshot: AppState): Meal[] {
	const baseById = new Map(base.meals.map((meal) => [meal.id, meal]));
	return snapshot.meals.filter(
		(meal) =>
			Boolean(meal.completedAt) &&
			!baseById.get(meal.id)?.completedAt &&
			Boolean(meal.pantryDeductions?.length)
	);
}

function restoreMealPantryDeductions(base: AppState, snapshot: AppState): AppState {
	const completed = newlyCompletedMeals(base, snapshot);
	if (!completed.length) return snapshot;
	const restored = cloneKitchenValue(snapshot);
	const baseById = new Map(base.pantry.map((item) => [item.id, item]));
	const pantryById = new Map(restored.pantry.map((item) => [item.id, item]));
	const restoredIds = new Set<string>();
	for (const meal of completed) {
		for (const deduction of meal.pantryDeductions ?? []) {
			if (!Number.isFinite(deduction.quantity) || !(deduction.quantity > 0)) continue;
			const target = pantryById.get(deduction.pantryId);
			if (!target) continue;
			const delta = convertCompatibleQuantity(deduction.quantity, deduction.unit, target.unit);
			if (delta === undefined) continue;
			target.quantity = roundPantryQuantity(target.quantity + delta);
			restoredIds.add(deduction.pantryId);
		}
	}
	for (const pantryId of restoredIds) {
		const target = pantryById.get(pantryId);
		const baseItem = baseById.get(pantryId);
		if (target && baseItem && target.restockQuantity !== baseItem.restockQuantity) {
			const autoBaseline = Math.max(
				baseItem.restockQuantity !== undefined && Number.isFinite(baseItem.restockQuantity)
					? baseItem.restockQuantity
					: 0,
				roundPantryQuantity(Math.min(1_000_000, target.quantity))
			);
			if (autoBaseline > 0 && target.restockQuantity === autoBaseline) {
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

function refreshMergedMealPlanScope(state: AppState, sourceKey: string): void {
	const scope = parseMealPlanScope(sourceKey);
	if (!scope) return;
	const meals = state.meals.filter(
		(meal) => !meal.completedAt && scopeCoversDate(scope, meal.date)
	);
	const recipes = state.recipes.filter((recipe) =>
		meals.some((meal) => meal.recipeId === recipe.id)
	);
	const additions = buildShoppingList(recipes, state.pantry, meals);
	state.shopping = reconcileShoppingList(state.shopping, additions, scope.sourceKey);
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
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	const orphanMeals = state.meals.filter((meal) => !recipeIds.has(meal.recipeId));
	if (!orphanMeals.length) return;
	let copiedRecipes = false;
	for (const meal of orphanMeals) {
		conflicts.push({
			path: `kitchen.meals[${meal.id}].recipeId`,
			local: describeMealRecipe(localBranch, meal.id, meal.recipeId),
			remote: describeMealRecipe(remoteBranch, meal.id, meal.recipeId),
			segments: [
				{ kind: 'prop', key: 'meals' },
				{ kind: 'id', id: meal.id },
				{ kind: 'prop', key: 'recipeId' }
			],
			orphanedMeal: { mealId: meal.id, recipeId: meal.recipeId }
		});
		// Keep the complete proposed meal available for review and backup until a choice is made.
		const candidates = prefer
			? (prefer === 'local' ? localBranch : remoteBranch).recipes
			: [...localBranch.recipes, ...remoteBranch.recipes];
		const recipe = candidates.find((item) => item.id === meal.recipeId);
		if (recipe) {
			if (!recipeIds.has(recipe.id)) {
				if (!copiedRecipes) {
					state.recipes = [...state.recipes];
					copiedRecipes = true;
				}
				state.recipes.push(cloneJsonValue(recipe));
			}
			recipeIds.add(recipe.id);
		}
	}
	state.meals = state.meals.filter((meal) => recipeIds.has(meal.recipeId));
}

function normalizeMergedMeals(meals: Meal[]): Meal[] {
	return meals.map((meal) => {
		if (!meal.completedAt) {
			if (meal.leftoverServings === undefined && meal.pantryDeductions === undefined) {
				return meal;
			}
			const next = { ...meal };
			delete next.leftoverServings;
			delete next.pantryDeductions;
			return next;
		}
		if (meal.leftoverServings === undefined) {
			if (!('leftoverServings' in meal)) return meal;
			const next = { ...meal };
			delete next.leftoverServings;
			return next;
		}
		const normalizedLeftovers = clampLeftoverServings(meal.leftoverServings, meal.servings);
		return normalizedLeftovers === meal.leftoverServings
			? meal
			: {
					...meal,
					leftoverServings: normalizedLeftovers
				};
	});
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
		const title = recipesById.get(meal.recipeId)?.title?.trim();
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
	preserveRestockBaseline: boolean
): Ingredient {
	if (!preserveRestockBaseline || !(nextQuantity < lot.quantity)) {
		return { ...lot, quantity: nextQuantity };
	}
	const baseline = Math.max(
		lot.restockQuantity !== undefined && Number.isFinite(lot.restockQuantity)
			? lot.restockQuantity
			: 0,
		roundPantryQuantity(Math.min(1_000_000, lot.quantity))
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
			: withDeductedRestockBaseline(lot, available, Boolean(options?.preserveRestockBaseline)),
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

	const resultPantry = pantry.map((item) => ({ ...item }));
	const pantryById = new Map(resultPantry.map((item) => [item.id, item]));
	const deductedPantryIds: string[] = [];
	const seenPantryIds = new Set<string>();
	for (const meal of acceptedNewCompletions) {
		for (const deduction of meal.pantryDeductions ?? []) {
			if (!Number.isFinite(deduction.quantity) || !(deduction.quantity > 0)) continue;
			if (!seenPantryIds.has(deduction.pantryId)) {
				seenPantryIds.add(deduction.pantryId);
				deductedPantryIds.push(deduction.pantryId);
			}
		}
	}
	if (!deductedPantryIds.length) {
		return { pantry: resultPantry, meals, reconciledPantryIds };
	}

	const { base, local, remote, localNormalized, remoteNormalized, recipes, prefer, conflicts } =
		options;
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
		const localPantryById = new Map(local.pantry.map((item) => [item.id, item]));
		const remotePantryById = new Map(remote.pantry.map((item) => [item.id, item]));
		for (const pantryId of deductedPantryIds) {
			const target = pantryById.get(pantryId);
			if (!target) continue;
			const mealsForId = acceptedNewCompletions.filter((meal) =>
				(meal.pantryDeductions ?? []).some(
					(entry) =>
						entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
				)
			);
			const preserveRestockBaseline =
				localPantryById.get(pantryId)?.restockQuantity !== undefined ||
				remotePantryById.get(pantryId)?.restockQuantity !== undefined ||
				target.restockQuantity !== undefined;
			const allocated = allocateDeductionsAgainstLot(target, mealsForId, pantryId, {
				preserveRestockBaseline
			});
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

	const baseById = new Map(base.pantry.map((item) => [item.id, item]));
	const localById = new Map(local.pantry.map((item) => [item.id, item]));
	const remoteById = new Map(remote.pantry.map((item) => [item.id, item]));
	const localPreById = new Map(localNormalized.pantry.map((item) => [item.id, item]));
	const remotePreById = new Map(remoteNormalized.pantry.map((item) => [item.id, item]));
	const localMealsById = new Map(local.meals.map((meal) => [meal.id, meal]));
	const remoteMealsById = new Map(remote.meals.map((meal) => [meal.id, meal]));
	const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
	const mealOrigin = new Map<string, MealDeductionOrigin>();
	for (const meal of acceptedNewCompletions) {
		const localMeal = localMealsById.get(meal.id);
		const remoteMeal = remoteMealsById.get(meal.id);
		const inLocal = Boolean(localMeal?.completedAt);
		const inRemote = Boolean(remoteMeal?.completedAt);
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
		const mealsForId = acceptedNewCompletions.filter((meal) =>
			(meal.pantryDeductions ?? []).some(
				(entry) =>
					entry.pantryId === pantryId && Number.isFinite(entry.quantity) && entry.quantity > 0
			)
		);
		if (!mealsForId.length) continue;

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
					preserveRestockBaseline || target.restockQuantity !== undefined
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
					preserveRestockBaseline: preserveRestockBaseline || preLot?.restockQuantity !== undefined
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
							chosenPost?.restockQuantity !== undefined || chosenPre?.restockQuantity !== undefined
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
							otherPreItem.restockQuantity !== undefined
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
											mealPreItem?.restockQuantity !== undefined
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
									mealPreItem?.restockQuantity !== undefined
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

		const outcomeLocal = computeOutcome('local');
		const outcomeRemote = computeOutcome('remote');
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

		const mealLabels = buildMealLabels(mealsForId, recipesById);
		const useDescriptiveValues =
			deductionsDiffer ||
			(!preMergeQuantityOrItemConflict && equal(outcomeLocal.item, outcomeRemote.item));
		const localConflictValue = useDescriptiveValues
			? describePantryDeductionOutcome(outcomeLocal, mealsForId, pantryId, mealLabels)
			: canUseQuantityPath
				? outcomeLocal.item?.quantity
				: outcomeLocal.item
					? structuredClone(outcomeLocal.item)
					: undefined;
		const remoteConflictValue = useDescriptiveValues
			? describePantryDeductionOutcome(outcomeRemote, mealsForId, pantryId, mealLabels)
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

function mergeKitchenStatesDetailed(
	base: AppState,
	local: AppState,
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	let cachedSnapshotsDiffer: boolean | undefined;
	const getSnapshotsDiffer = (): boolean => (cachedSnapshotsDiffer ??= !equal(local, remote));
	const conflict = (path: string, segments: PathSegment[], mine: unknown, theirs: unknown) => {
		conflicts.push({
			path,
			local: mine === undefined ? undefined : structuredClone(mine),
			remote: theirs === undefined ? undefined : structuredClone(theirs),
			segments
		});
		return prefer === 'local' ? mine : theirs;
	};
	const localNormalized = restoreMealPantryDeductions(base, local);
	const remoteNormalized = restoreMealPantryDeductions(base, remote);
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
		if (mine === undefined || theirs === undefined) return conflict(path, segments, mine, theirs);
		if (object(mine) && object(theirs) && (old === undefined || object(old))) {
			const result: Record<string, unknown> = {};
			for (const name of new Set([
				...Object.keys(old || {}),
				...Object.keys(mine),
				...Object.keys(theirs)
			])) {
				const value = merge(
					(old as Record<string, unknown> | undefined)?.[name],
					mine[name],
					theirs[name],
					`${path}.${name}`,
					[...segments, { kind: 'prop', key: name }]
				);
				if (value !== undefined) result[name] = value;
			}
			return result;
		}
		if (Array.isArray(mine) && Array.isArray(theirs) && Array.isArray(old)) {
			const before = indexedById(old);
			const left = indexedById(mine);
			const right = indexedById(theirs);
			if (before && left && right) {
				const result = [];
				for (const id of new Set([...right.keys(), ...left.keys(), ...before.keys()])) {
					const value = merge(before.get(id), left.get(id), right.get(id), `${path}[${id}]`, [
						...segments,
						{ kind: 'id', id }
					]);
					if (value !== undefined) result.push(value);
				}
				return result;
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

	const baseMealsById = new Map(base.meals.map((meal) => [meal.id, meal]));
	const acceptedNewCompletions = state.meals.filter(
		(meal) =>
			Boolean(meal.completedAt) &&
			!baseMealsById.get(meal.id)?.completedAt &&
			Boolean(meal.pantryDeductions?.length)
	);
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
	if ((hasCandidateScopes || refreshedMealPlanScopes.size > 0) && !equal(local, remote)) {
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
			const affectedScopes = new Set<string>();
			let hasRangeScope = false;
			for (const item of [...base.shopping, ...local.shopping, ...remote.shopping]) {
				const parsed = parseValidMealPlanScope(item.sourceKey);
				if (parsed) {
					affectedScopes.add(parsed.sourceKey);
					if (parsed.kind === 'range') hasRangeScope = true;
				}
			}
			const localPlanningChanged =
				getLocalMealsChanged() || getLocalPantryChanged() || getLocalRecipesChanged();
			const remotePlanningChanged =
				getRemoteMealsChanged() || getRemotePantryChanged() || getRemoteRecipesChanged();
			if (localPlanningChanged && remotePlanningChanged && !hasRangeScope) {
				for (const meal of state.meals) {
					if (meal.completedAt) continue;
					const previous = baseMealsById.get(meal.id);
					if (!previous || !equal(previous, meal)) {
						const startDate = weekStartForDate(meal.date.trim());
						const weekScope = startDate ? parseMealPlanScope(`week:${startDate}`) : undefined;
						if (weekScope) affectedScopes.add(weekScope.sourceKey);
					}
				}
			}
			for (const scopeKey of [...affectedScopes].sort()) {
				refreshMergedMealPlanScope(state, scopeKey);
				reconciledScopes.add(scopeKey);
			}
		}
		for (const [sourceKey, branch] of refreshedMealPlanScopes) {
			if (reconciledScopes.has(sourceKey)) continue;
			const sourceItems = (branch === 'local' ? local : remote).shopping.filter(
				(item) => item.sourceKey === sourceKey
			);
			state.shopping = reconcileShoppingList(state.shopping, sourceItems, sourceKey);
		}
	}

	return { state, conflicts };
}

export function mergeKitchenStatesForSync(
	base: AppState,
	local: AppState,
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	const merged = mergeKitchenStatesDetailed(base, local, remote, prefer, true);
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
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	const merged = mergeKitchenStatesDetailed(base, local, remote, prefer);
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
				for (const id of new Set([...mA0.keys(), ...mA1.keys(), ...mD0.keys(), ...mD1.keys()])) {
					walk(mA0.get(id), mA1.get(id), mD0.get(id), mD1.get(id));
				}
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

type CollectionKey = 'pantry' | 'recipes' | 'meals' | 'shopping';
const COLLECTION_KEYS: readonly CollectionKey[] = ['pantry', 'recipes', 'meals', 'shopping'];
const APP_STATE_KEY_SET = new Set(['pantry', 'recipes', 'meals', 'shopping', 'preferences']);

function isIndexableAppState(state: AppState): boolean {
	if (!object(state) || !object(state.preferences)) return false;
	for (const keyName of Object.keys(state)) {
		if (!isOmittedPropertyValue((state as Record<string, unknown>)[keyName])) {
			if (!APP_STATE_KEY_SET.has(keyName)) return false;
		}
	}
	for (const col of COLLECTION_KEYS) {
		const items = state[col];
		if (!Array.isArray(items) || !indexedById(items)) return false;
	}
	return true;
}

function shareCollectionRefsAgainst(
	primaryArr: Array<Record<string, unknown>>,
	targetArr: Array<Record<string, unknown>>,
	fallbackArr?: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
	if (targetArr === primaryArr) return primaryArr;
	if (fallbackArr && targetArr === fallbackArr) return fallbackArr;
	const primaryMap = indexedById(primaryArr)!;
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

function shareStateRefsAgainst(
	primaryRef: AppState,
	targetState: AppState,
	fallbackRef?: AppState
): AppState {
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

	let preferences = targetState.preferences;
	if (preferences !== primaryRef.preferences) {
		if (equal(preferences, primaryRef.preferences)) {
			preferences = primaryRef.preferences;
		} else if (validFallback && equal(preferences, validFallback.preferences)) {
			preferences = validFallback.preferences;
		}
	}

	if (
		pantry === primaryRef.pantry &&
		recipes === primaryRef.recipes &&
		meals === primaryRef.meals &&
		shopping === primaryRef.shopping &&
		preferences === primaryRef.preferences
	) {
		return primaryRef;
	}
	if (
		validFallback &&
		pantry === validFallback.pantry &&
		recipes === validFallback.recipes &&
		meals === validFallback.meals &&
		shopping === validFallback.shopping &&
		preferences === validFallback.preferences
	) {
		return validFallback;
	}
	return {
		...targetState,
		pantry,
		recipes,
		meals,
		shopping,
		preferences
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
	if (records.length <= 1) return { canonical: records, originalByCanonical };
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

function analyzeCausalRelation(
	ancestorBase: AppState,
	ancestorLocal: AppState,
	dependentBase: AppState,
	dependentLocal: AppState
): {
	hasNonDeletionMutation: boolean;
	sharesMutatedLeaf: boolean;
	ancestorHoldsDependentPostImage: boolean;
} {
	let hasNonDeletionMutation = false;
	let sharesMutatedLeaf = false;
	let ancestorHoldsDependentPostImage = false;
	const walk = (a0: unknown, a1: unknown, d0: unknown, d1: unknown): void => {
		if (a0 === a1 && d0 === d1) return;
		const aChanged = !equal(a0, a1);
		const dChanged = !equal(d0, d1);
		if (!aChanged && !dChanged) return;
		if (
			(a0 === undefined || Array.isArray(a0)) &&
			(a1 === undefined || Array.isArray(a1)) &&
			(d0 === undefined || Array.isArray(d0)) &&
			(d1 === undefined || Array.isArray(d1))
		) {
			const mA0 = indexedById(a0 || []);
			const mA1 = indexedById(a1 || []);
			const mD0 = indexedById(d0 || []);
			const mD1 = indexedById(d1 || []);
			if (mA0 && mA1 && mD0 && mD1) {
				const visitId = (id: string) => {
					const iA0 = mA0.get(id);
					const iA1 = mA1.get(id);
					const iD0 = mD0.get(id);
					const iD1 = mD1.get(id);
					if (iA0 === iA1 && iD0 === iD1) return;
					walk(iA0, iA1, iD0, iD1);
				};
				for (const id of mA0.keys()) visitId(id);
				for (const id of mA1.keys()) if (!mA0.has(id)) visitId(id);
				for (const id of mD0.keys()) if (!mA0.has(id) && !mA1.has(id)) visitId(id);
				for (const id of mD1.keys()) {
					if (!mA0.has(id) && !mA1.has(id) && !mD0.has(id)) visitId(id);
				}
				return;
			}
		}
		if (
			(a0 === undefined || object(a0)) &&
			(a1 === undefined || object(a1)) &&
			(d0 === undefined || object(d0)) &&
			(d1 === undefined || object(d1))
		) {
			// Whole-entity creation or deletion (e.g. adding or removing an id-keyed item).
			if (a0 === undefined || a1 === undefined || d0 === undefined || d1 === undefined) {
				if (aChanged && a1 !== undefined) hasNonDeletionMutation = true;
				if (aChanged && dChanged) sharesMutatedLeaf = true;
				if (!aChanged && dChanged && d1 !== undefined && equal(a0, d1)) {
					ancestorHoldsDependentPostImage = true;
				}
				return;
			}
			for (const name of new Set([
				...Object.keys(a0),
				...Object.keys(a1),
				...Object.keys(d0),
				...Object.keys(d1)
			])) {
				walk(a0[name], a1[name], d0[name], d1[name]);
			}
			return;
		}
		if (aChanged && a1 !== undefined) hasNonDeletionMutation = true;
		if (aChanged && dChanged) sharesMutatedLeaf = true;
		if (!aChanged && dChanged && d1 !== undefined && equal(a0, d1)) {
			ancestorHoldsDependentPostImage = true;
		}
	};
	walk(ancestorBase, ancestorLocal, dependentBase, dependentLocal);
	return { hasNonDeletionMutation, sharesMutatedLeaf, ancestorHoldsDependentPostImage };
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
	const sortedInputs = [...records].sort(
		(a, b) => createdAtOf(a) - createdAtOf(b) || a.writerId.localeCompare(b.writerId)
	);
	const { canonical: stableOrder, originalByCanonical } = canonicalizeJournalRecords(sortedInputs);
	const dependencies = new Map(stableOrder.map((record) => [record.writerId, new Set<string>()]));

	if (indexed) {
		// Inverted index of keys where a writer's `base` differs from `refState` so independent
		// concurrent tabs sharing the same baseline perform zero pair probes.
		const byBaseDiffKey = new Map<string, IndexedWriter[]>();
		const nonExactBaseOrderWriters = new Set<IndexedWriter>();
		const pushDiffWriter = (diffKey: string, writer: IndexedWriter) => {
			let list = byBaseDiffKey.get(diffKey);
			if (!list) {
				list = [];
				byBaseDiffKey.set(diffKey, list);
			}
			list.push(writer);
		};
		for (const writer of indexed.writers) {
			if (writer.baseHasOrphanedMeal) continue;
			for (const col of COLLECTION_KEYS) {
				for (const id of writer.baseView[col].diffFromRef) {
					pushDiffWriter(`c:${col}:${id}`, writer);
				}
				if (!writer.baseView[col].matchesRefExact && writer.baseView[col].diffFromRef.size === 0) {
					nonExactBaseOrderWriters.add(writer);
				}
			}
			for (const prefKey of writer.baseDiffPrefKeys) {
				pushDiffWriter(`p:${prefKey}`, writer);
			}
			if (!writer.basePrefsMatchesRef && writer.baseDiffPrefKeys.size === 0) {
				nonExactBaseOrderWriters.add(writer);
			}
		}

	// Tier 2: Same-timestamp exact full-snapshot handoffs (`ancestor.local === dependent.base`).
	for (const ancestor of stableOrder) {
		if (equal(ancestor.pending.base, ancestor.pending.local)) continue;
		for (const dependent of stableOrder) {
			if (ancestor === dependent || createdAtOf(ancestor) !== createdAtOf(dependent)) continue;
			if (equal(dependent.pending.base, dependent.pending.local)) continue;
			if (equal(ancestor.pending.local, dependent.pending.base)) {
				addDependency(ancestor.writerId, dependent.writerId);
			}
		}
	}

	// Tiers 3 & 4: Same-timestamp causal inclusion when concurrent peers also contributed to
	// `dependent.base`. Apply non-deletion inclusions before pure deletions so an `item -> undefined`
	// deletion never forms a backward edge ahead of an earlier `undefined -> item` creation.
	const tier3Edges: Array<[string, string]> = [];
	const tier4Edges: Array<[string, string]> = [];
	for (const ancestor of stableOrder) {
		if (equal(ancestor.pending.base, ancestor.pending.local)) continue;
		for (const dependent of stableOrder) {
			if (ancestor === dependent || createdAtOf(ancestor) !== createdAtOf(dependent)) continue;
			if (equal(dependent.pending.base, dependent.pending.local)) continue;
			if (
				!causallyIncludesDelta(
					ancestor.pending.base,
					ancestor.pending.local,
					dependent.pending.base
				)
			) {
				continue;
			}
			const relation = analyzeCausalRelation(
				ancestor.pending.base,
				ancestor.pending.local,
				dependent.pending.base,
				dependent.pending.local
			);
			if (relation.ancestorHoldsDependentPostImage) continue;
			if (relation.hasNonDeletionMutation) {
				tier3Edges.push([ancestor.writerId, dependent.writerId]);
			} else if (relation.sharesMutatedLeaf) {
				tier4Edges.push([ancestor.writerId, dependent.writerId]);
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
	for (const [ancestorId, dependentId] of tier3Edges) addDependency(ancestorId, dependentId);
	for (const [ancestorId, dependentId] of tier4Edges) addDependency(ancestorId, dependentId);

	const ordered: PendingJournalRecord[] = [];
	const orderedCanonical: PendingJournalRecord[] = [];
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

/** Order journal snapshots by folded lineage, creation timestamp, and same-timestamp causal inclusion. */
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
	cloneOutput = true
): { base: AppState; local: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	let cachedLocalsDiffer: boolean | undefined;
	const getLocalsDiffer = (): boolean => (cachedLocalsDiffer ??= !equal(firstLocal, secondLocal));
	const chooseConflict = (
		path: string,
		segments: PathSegment[],
		b1: unknown,
		l1: unknown,
		b2: unknown,
		l2: unknown
	): { base: unknown; local: unknown } => {
		conflicts.push({
			path,
			local: l2 === undefined ? undefined : cloneJsonValue(l2),
			remote: l1 === undefined ? undefined : cloneJsonValue(l1),
			segments
		});
		return prefer === 'local'
			? { base: b1 !== undefined ? b1 : b2, local: l2 }
			: { base: b1, local: l1 };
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
		if (l1 === b1 && b1 !== undefined) return { base: b2, local: l2 };
		if (b2 === l1 && b1 !== undefined && l2 !== undefined) return { base: b1, local: l2 };
		if (equal(l2, b2)) return { base: b1, local: l1 };
		if (equal(l1, b1)) return { base: b2, local: l2 };
		if (equal(b2, l1)) return { base: b1, local: l2 };

		if (object(l1) && object(l2)) {
			if (object(b1) && object(b2)) {
				const nextBase: Record<string, unknown> = {};
				const nextLocal: Record<string, unknown> = {};
				for (const name of new Set([
					...Object.keys(b1),
					...Object.keys(l1),
					...Object.keys(b2),
					...Object.keys(l2)
				])) {
					const entry = compose(b1[name], l1[name], b2[name], l2[name], `${path}.${name}`, [
						...segments,
						{ kind: 'prop', key: name }
					]);
					if (entry.base !== undefined) nextBase[name] = entry.base;
					if (entry.local !== undefined) nextLocal[name] = entry.local;
				}
				return { base: nextBase, local: nextLocal };
			}
			if (b1 === undefined && b2 === undefined) {
				const nextLocal: Record<string, unknown> = {};
				for (const name of new Set([...Object.keys(l1), ...Object.keys(l2)])) {
					const entry = compose(undefined, l1[name], undefined, l2[name], `${path}.${name}`, [
						...segments,
						{ kind: 'prop', key: name }
					]);
					if (entry.local !== undefined) nextLocal[name] = entry.local;
				}
				return { base: undefined, local: nextLocal };
			}
		}

		if (Array.isArray(b1) && Array.isArray(l1) && Array.isArray(b2) && Array.isArray(l2)) {
			const b1Map = indexedById(b1);
			const l1Map = indexedById(l1);
			const b2Map = indexedById(b2);
			const l2Map = indexedById(l2);
			if (b1Map && l1Map && b2Map && l2Map) {
				const entries = new Map<string, { base: unknown; local: unknown }>();
				const visitId = (id: string) => {
					if (entries.has(id)) return;
					entries.set(
						id,
						compose(b1Map.get(id), l1Map.get(id), b2Map.get(id), l2Map.get(id), `${path}[${id}]`, [
							...segments,
							{ kind: 'id', id }
						])
					);
				};
				for (const id of l1Map.keys()) visitId(id);
				for (const id of l2Map.keys()) visitId(id);
				for (const id of b1Map.keys()) visitId(id);
				for (const id of b2Map.keys()) visitId(id);

				const nextBase: unknown[] = [];
				const nextBaseMap = new Map<string, Record<string, unknown>>();
				let nextBaseIndexable = true;
				const seenBase = new Set<string>();
				const pushBase = (id: string) => {
					if (seenBase.has(id)) return;
					seenBase.add(id);
					const value = entries.get(id)?.base;
					if (value === undefined) return;
					nextBase.push(value);
					if (nextBaseIndexable && isIdRecord(value) && value.id === id) {
						nextBaseMap.set(id, value);
					} else {
						nextBaseIndexable = false;
					}
				};
				for (const id of b1Map.keys()) pushBase(id);
				for (const id of b2Map.keys()) pushBase(id);
				for (const id of l1Map.keys()) pushBase(id);
				for (const id of l2Map.keys()) pushBase(id);
				if (nextBaseIndexable && nextBaseMap.size === nextBase.length) {
					collectionIndexCache.set(nextBase, nextBaseMap);
				}

				const nextLocal: unknown[] = [];
				const nextLocalMap = new Map<string, Record<string, unknown>>();
				let nextLocalIndexable = true;
				for (const [id, entry] of entries) {
					const value = entry.local;
					if (value === undefined) continue;
					nextLocal.push(value);
					if (nextLocalIndexable && isIdRecord(value) && value.id === id) {
						nextLocalMap.set(id, value);
					} else {
						nextLocalIndexable = false;
					}
				}
				if (nextLocalIndexable && nextLocalMap.size === nextLocal.length) {
					collectionIndexCache.set(nextLocal, nextLocalMap);
				}
				return { base: nextBase, local: nextLocal };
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

	const composed = compose(firstBase, firstLocal, secondBase, secondLocal, 'kitchen', []);
	const base = (cloneOutput ? cloneJsonValue(composed.base) : composed.base) as AppState;
	const local = (
		cloneOutput ? cloneJsonValue(composed.local) : { ...(composed.local as AppState) }
	) as AppState;
	reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
	return { base, local, conflicts };
}

function composePendingKitchenJournalDetailed(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote',
	cloneResult = true
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: DetailedConflict[];
} | null {
	const unfolded = filterUnfoldedJournalRecords(records);
	if (!unfolded.length) return null;
	if (unfolded.length === 1) {
		return {
			ordered: [...unfolded],
			base: cloneResult ? cloneJsonValue(unfolded[0].pending.base) : unfolded[0].pending.base,
			local: cloneResult ? cloneJsonValue(unfolded[0].pending.local) : unfolded[0].pending.local,
			conflicts: []
		};
	}
	const { ordered, orderedCanonical } = orderPendingJournalRecordsInternal(unfolded);
	let effectiveBase = orderedCanonical[0].pending.base;
	let effectiveLocal = orderedCanonical[0].pending.local;
	const rawConflicts: DetailedConflict[] = [];
	for (let index = 1; index < orderedCanonical.length; index += 1) {
		const record = orderedCanonical[index];
		const step = composeDeltaPair(
			effectiveBase,
			effectiveLocal,
			record.pending.base,
			record.pending.local,
			prefer,
			false
		);
		effectiveBase = step.base;
		effectiveLocal = step.local;
		rawConflicts.push(...step.conflicts);
	}
	return {
		ordered,
		base: cloneResult ? cloneJsonValue(effectiveBase) : effectiveBase,
		local: cloneResult ? cloneJsonValue(effectiveLocal) : effectiveLocal,
		conflicts: rawConflicts
	};
}

/** Compose ordered journal records into a single (effectiveBase, effectiveLocal) delta. */
export function composePendingKitchenJournal(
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

/** Compose writer snapshots into a net baseline/local delta and reconcile once against remote. */
export function mergePendingKitchenJournal(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	const composed = composePendingKitchenJournalDetailed(records, 'local', false);
	if (!composed) return { state: cloneJsonValue(remote), conflicts: [] };
	const {
		ordered,
		base: composedBase,
		local: composedLocal,
		conflicts: rawLocalConflicts
	} = composed;
	const remoteMerged = mergeKitchenStatesDetailed(composedBase, composedLocal, remote, prefer);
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
					!remoteMealsById.get(meal.id)?.completedAt &&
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
				deductionsByMealId: new Map(candidateMeals.map((meal) => [meal.id, []]))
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
					stripMap.set(meal.id, new Map([[pantryId, []]]));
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
	state.meals = normalizeMergedMeals(state.meals.filter((meal) => recipeIds.has(meal.recipeId)));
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
	if (!isKitchenValidationSpied() && isStrictlyNormalizedKitchenState(mergedState)) {
		return mergedState;
	}
	const validated = validateKitchenState(mergedState);
	if (validated) return validated;
	return repairLegacyKitchenState(mergedState, remoteState) ?? sanitizeKitchenState(mergedState);
}

export type KitchenSyncBaseline = {
	state: AppState;
	etag: string | null;
};

export type KitchenSyncOptions = {
	baseline?: KitchenSyncBaseline | null;
	reviewedState?: AppState | null;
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
		const reviewedState = options?.reviewedState ?? null;
		const initialWritersMatch =
			reviewedWriters === undefined || matchesReviewedJournalWriters(records, reviewedWriters);
		if (hasNonEmptyEtag(expectedEtag) && reviewedState && initialWritersMatch) {
			const resolved = mergePendingKitchenJournal(records, reviewedState, prefer);
			assertSameSyncIdentity(identity, transport.identity);
			try {
				const result = await transport.put(
					prepareMergedStateForPut(resolved.state, reviewedState),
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
		assertSameSyncIdentity(identity, transport.identity);
		const remote = await transport.get();
		assertSameSyncIdentity(identity, remote);
		assertSameSyncIdentity(identity, transport.identity);
		const remoteState = validateKitchenState(remote.state) ?? remote.state;
		const writersMatch =
			reviewedWriters === undefined || matchesReviewedJournalWriters(records, reviewedWriters);
		if (!hasNonEmptyEtag(expectedEtag) || remote.etag !== expectedEtag || !writersMatch) {
			const recomputed = mergePendingKitchenJournal(records, remoteState);
			return {
				state: recomputed.state,
				etag: remote.etag,
				conflicts: recomputed.conflicts,
				saved: false,
				staleEtag: true,
				remoteState: cloneKitchenValue(remoteState)
			};
		}
		const resolved = mergePendingKitchenJournal(records, remoteState, prefer);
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
			const latestState = validateKitchenState(latest.state) ?? latest.state;
			const recomputed = mergePendingKitchenJournal(records, latestState);
			return {
				state: recomputed.state,
				etag: latest.etag,
				conflicts: recomputed.conflicts,
				saved: false,
				staleEtag: true,
				remoteState: cloneKitchenValue(latestState)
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
		const remoteState = validateKitchenState(remote.state) ?? remote.state;
		const merged = mergePendingKitchenJournal(records, remoteState);
		if (merged.conflicts.length) {
			return {
				state: merged.state,
				etag: remote.etag,
				conflicts: merged.conflicts,
				saved: false,
				remoteState: cloneKitchenValue(remoteState)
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

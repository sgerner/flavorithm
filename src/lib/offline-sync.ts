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
export const MAX_PENDING_JOURNAL_ENTRIES = 64;
export const MAX_QUARANTINED_JOURNAL_ENTRIES = 8;
export const MAX_DETACHED_HOUSEHOLD_RECOVERIES = 8;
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

function shareUnchangedItems<T extends { id: string }>(baseItems: T[], localItems: T[]): void {
	if (!baseItems.length || !localItems.length || baseItems === localItems) return;
	let byId: Map<string, T> | null = null;
	for (let index = 0; index < localItems.length; index += 1) {
		const localItem = localItems[index];
		if (!localItem || typeof localItem !== 'object') continue;
		const sameIndexBase = baseItems[index];
		if (sameIndexBase && sameIndexBase.id === localItem.id) {
			if (sameIndexBase !== localItem && equal(sameIndexBase, localItem)) {
				localItems[index] = sameIndexBase;
			}
			continue;
		}
		if (!byId) {
			byId = new Map();
			for (let bIndex = 0; bIndex < baseItems.length; bIndex += 1) {
				const candidate = baseItems[bIndex];
				if (candidate && typeof candidate.id === 'string' && !byId.has(candidate.id)) {
					byId.set(candidate.id, candidate);
				}
			}
		}
		const matched = byId.get(localItem.id);
		if (matched && matched !== localItem && equal(matched, localItem)) {
			localItems[index] = matched;
		}
	}
}

function shareUnchangedPendingRefs(pending: PendingKitchen): PendingKitchen {
	shareUnchangedItems(pending.base.recipes, pending.local.recipes);
	shareUnchangedItems(pending.base.pantry, pending.local.pantry);
	shareUnchangedItems(pending.base.meals, pending.local.meals);
	shareUnchangedItems(pending.base.shopping, pending.local.shopping);
	return pending;
}

function cloneLocalCollectionSharingBase<T>(origBase: T[], origLocal: T[], clonedBase: T[]): T[] {
	const len = origLocal.length;
	const copy = new Array<T>(len);
	let sharedByRef: Map<T, T> | null = null;
	for (let index = 0; index < len; index += 1) {
		const item = origLocal[index];
		if (item === null || typeof item !== 'object') {
			copy[index] = item;
			continue;
		}
		if (index < origBase.length && origBase[index] === item) {
			copy[index] = clonedBase[index];
			continue;
		}
		if (!sharedByRef) {
			sharedByRef = new Map();
			for (let bIndex = 0; bIndex < origBase.length; bIndex += 1) {
				const baseItem = origBase[bIndex];
				if (baseItem !== null && typeof baseItem === 'object') {
					sharedByRef.set(baseItem, clonedBase[bIndex]);
				}
			}
		}
		const shared = sharedByRef.get(item);
		copy[index] = shared !== undefined ? shared : cloneValue(item);
	}
	return copy;
}

function clonePendingKitchen(pending: PendingKitchen): PendingKitchen {
	const clonedBase = cloneValue(pending.base);
	const origBase = pending.base;
	const origLocal = pending.local;
	const clonedLocal: AppState = {
		...cloneValue({
			...origLocal,
			pantry: [],
			recipes: [],
			meals: [],
			shopping: []
		}),
		pantry: cloneLocalCollectionSharingBase(origBase.pantry, origLocal.pantry, clonedBase.pantry),
		recipes: cloneLocalCollectionSharingBase(
			origBase.recipes,
			origLocal.recipes,
			clonedBase.recipes
		),
		meals: cloneLocalCollectionSharingBase(origBase.meals, origLocal.meals, clonedBase.meals),
		shopping: cloneLocalCollectionSharingBase(
			origBase.shopping,
			origLocal.shopping,
			clonedBase.shopping
		)
	};
	return {
		...pending,
		base: clonedBase,
		local: clonedLocal,
		...(pending.foldedFrom ? { foldedFrom: cloneValue(pending.foldedFrom) } : {})
	};
}

function rememberJournalParsed(
	cache: JournalParseCache | undefined,
	user: Pick<User, 'id' | 'householdId'>,
	slotKey: string,
	raw: string,
	pending: PendingKitchen,
	alreadyCloned = false,
	fromWrite = false
): void {
	if (!cache) return;
	const cacheId = journalCacheKey(user, slotKey);
	cache.delete(cacheId);
	cache.set(cacheId, {
		raw,
		pending: alreadyCloned ? pending : clonePendingKitchen(pending),
		...(fromWrite ? { fromWrite: true } : {})
	});
	while (cache.size > MAX_JOURNAL_PARSE_CACHE) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

function parsePendingRawCached(
	storage: StorageLike,
	raw: string,
	slotKey: string,
	user: Pick<User, 'id' | 'householdId'>,
	cache?: JournalParseCache,
	requireValidatedRead = false
): PendingKitchen | null {
	const cacheId = journalCacheKey(user, slotKey);
	if (cache) {
		const hit = cache.get(cacheId);
		if (hit && hit.raw === raw) {
			cache.delete(cacheId);
			cache.set(cacheId, hit);
			return clonePendingKitchen(hit.pending);
		}
	}
	const sharedCache = getStorageReadJournalCache(storage);
	const sharedHit = sharedCache.get(cacheId);
	if (sharedHit && sharedHit.raw === raw && (!requireValidatedRead || !sharedHit.fromWrite)) {
		sharedCache.delete(cacheId);
		sharedCache.set(cacheId, sharedHit);
		if (cache) rememberJournalParsed(cache, user, slotKey, raw, sharedHit.pending, true);
		return clonePendingKitchen(sharedHit.pending);
	}
	const parsed = parsePending(JSON.parse(raw), user);
	if (parsed) {
		const cachedCopy = clonePendingKitchen(parsed);
		rememberJournalParsed(sharedCache, user, slotKey, raw, cachedCopy, true, false);
		if (cache) rememberJournalParsed(cache, user, slotKey, raw, cachedCopy, true, false);
	}
	return parsed;
}

/** Purge cached confirmed baselines, pending journals, and quarantined entries for a household. */
export function purgeHouseholdStorage(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>
): void {
	const sharedCache = readJournalCachesByStorage.get(storage);
	if (sharedCache) {
		const prefix = `${user.id}\u0000${user.householdId}\u0000`;
		for (const id of sharedCache.keys()) {
			if (id.startsWith(prefix)) sharedCache.delete(id);
		}
	}
	const jPrefix = journalPrefix(user);
	const qPrefix = quarantinePrefix(user);
	const keysToRemove = new Set<string>([
		confirmedStorageKey(user),
		syncLineageStorageKey(user),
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
	keys: Array<{ key: string; pending: PendingKitchen }>;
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
		while (currentEntries.length >= MAX_DETACHED_HOUSEHOLD_RECOVERIES) {
			const oldest = currentEntries.shift()!;
			storage.removeItem(detachedRecoveryKey({ id: former.id, householdId: oldest.householdId }));
		}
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

/**
 * Validate a candidate kitchen snapshot while allowing untouched legacy fields already present in
 * `referenceBase` to heal via `sanitizeKitchenState`. Newly introduced invalid edits still return
 * `null` and are rejected.
 */
export function repairLegacyKitchenState(
	value: unknown,
	referenceBase?: AppState | null
): AppState | null {
	if (isKitchenState(value)) return value;
	if (!isKitchenStateShape(value)) return null;
	if (!referenceBase || !isKitchenStateShape(referenceBase) || isKitchenState(referenceBase)) {
		return null;
	}
	const sanitizedBase = sanitizeKitchenState(referenceBase);
	const candidate = mergeKitchenStates(referenceBase, value, sanitizedBase, 'local').state;
	return isKitchenState(candidate) ? candidate : null;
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
		return shareUnchangedPendingRefs(candidate);
	}
	const repairedLocal = repairLegacyKitchenState(candidate.local, candidate.base);
	if (!repairedLocal) return null;
	return shareUnchangedPendingRefs({
		...candidate,
		base: isKitchenState(candidate.base) ? candidate.base : sanitizeKitchenState(candidate.base),
		local: repairedLocal
	});
}

/** Read every per-writer durable delta, plus the old single-slot format for migration. */
export function readPendingJournal(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	parseCache?: JournalParseCache,
	options?: { requireValidatedRead?: boolean }
): PendingJournalRead {
	const requireValidatedRead = Boolean(options?.requireValidatedRead);
	const byWriter = new Map<string, PendingJournalRecord>();
	let error = '';
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') {
		let serialized: string | null = null;
		try {
			serialized = storage.getItem(key(user));
			if (serialized === null) return { records: [], error: '' };
			const pending = parsePendingRawCached(
				storage,
				serialized,
				key(user),
				user,
				parseCache,
				requireValidatedRead
			);
			if (!pending) {
				quarantineSlot(storage, user, key(user), 'legacy-main', serialized);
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
						keys: [{ key: key(user), pending }]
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
				const pending = parsePendingRawCached(
					storage,
					raw,
					storageKey,
					user,
					parseCache,
					requireValidatedRead
				);
				if (!writerId || !pending || pending.writerId !== writerId) {
					quarantineSlot(storage, user, storageKey, writerId || rawSuffix || 'empty', raw);
					error ||= 'A saved offline journal entry could not be read safely and was quarantined.';
					continue;
				}
				byWriter.set(writerId, {
					writerId,
					pending,
					keys: [{ key: storageKey, pending }]
				});
			} catch {
				if (raw !== null) quarantineSlot(storage, user, storageKey, rawSuffix || 'corrupt', raw);
				error ||= 'A saved offline journal entry could not be read safely and was quarantined.';
			}
		}
		const mainKey = key(user);
		let serialized: string | null = null;
		try {
			serialized = storage.getItem(mainKey);
			if (serialized !== null) {
				const pending = parsePendingRawCached(
					storage,
					serialized,
					mainKey,
					user,
					parseCache,
					requireValidatedRead
				);
				if (!pending) {
					quarantineSlot(storage, user, mainKey, 'legacy-main', serialized);
					error ||= 'A saved offline snapshot could not be read safely and was quarantined.';
				} else {
					const writerId = pending.writerId || 'legacy-main';
					const existing = byWriter.get(writerId);
					if (!existing) {
						byWriter.set(writerId, { writerId, pending, keys: [{ key: mainKey, pending }] });
					} else {
						existing.keys.push({ key: mainKey, pending });
						if (pending.updatedAt > existing.pending.updatedAt) existing.pending = pending;
					}
				}
			}
		} catch {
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

/** One durable latest snapshot per account and household; never stores credentials. */
export function writePending(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { knownValid?: boolean; ownSnapshot?: boolean; parseCache?: JournalParseCache }
): void {
	const owner = { id: pending.userId, householdId: pending.householdId };
	const slotKey = key(owner);
	if (options?.ownSnapshot) shareUnchangedPendingRefs(pending);
	const serialized = JSON.stringify(pending);
	storage.setItem(slotKey, serialized);
	if (options?.knownValid) {
		const cachedCopy = options.ownSnapshot
			? pending
			: shareUnchangedPendingRefs(clonePendingKitchen(pending));
		rememberJournalParsed(
			getStorageReadJournalCache(storage),
			owner,
			slotKey,
			serialized,
			cachedCopy,
			true,
			true
		);
		rememberJournalParsed(options.parseCache, owner, slotKey, serialized, cachedCopy, true, false);
	} else {
		invalidateJournalParseCache(storage, slotKey);
		options?.parseCache?.delete(journalCacheKey(owner, slotKey));
	}
}

export function writePendingJournal(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { knownValid?: boolean; ownSnapshot?: boolean; parseCache?: JournalParseCache }
): void {
	if (!pending.writerId)
		throw new Error('A writer ID is required for a durable offline journal entry.');
	const owner = { id: pending.userId, householdId: pending.householdId };
	const slotKey = `${journalPrefix(owner)}${encodeURIComponent(pending.writerId)}`;
	if (options?.ownSnapshot) shareUnchangedPendingRefs(pending);
	const serialized = JSON.stringify(pending);
	storage.setItem(slotKey, serialized);
	if (options?.knownValid) {
		const cachedCopy = options.ownSnapshot
			? pending
			: shareUnchangedPendingRefs(clonePendingKitchen(pending));
		rememberJournalParsed(
			getStorageReadJournalCache(storage),
			owner,
			slotKey,
			serialized,
			cachedCopy,
			true,
			true
		);
		rememberJournalParsed(options.parseCache, owner, slotKey, serialized, cachedCopy, true, false);
	} else {
		invalidateJournalParseCache(storage, slotKey);
		options?.parseCache?.delete(journalCacheKey(owner, slotKey));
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
	user: User,
	records: PendingJournalRecord[],
	parseCache?: JournalParseCache
): void {
	let firstError: unknown = null;
	let hasError = false;
	for (const record of records) {
		for (const captured of record.keys) {
			try {
				const raw = storage.getItem(captured.key);
				if (raw === null) continue;
				const cacheId = journalCacheKey(user, captured.key);
				const cachedHit =
					parseCache?.get(cacheId) ?? getStorageReadJournalCache(storage).get(cacheId);
				let current: PendingKitchen | null =
					cachedHit && cachedHit.raw === raw ? cachedHit.pending : null;
				if (!current) {
					try {
						const parsed = JSON.parse(raw) as Partial<PendingKitchen> | null;
						if (
							parsed &&
							typeof parsed === 'object' &&
							parsed.userId === user.id &&
							parsed.householdId === user.householdId &&
							isKitchenStateShape(parsed.base) &&
							isKitchenStateShape(parsed.local) &&
							(parsed.etag === null || typeof parsed.etag === 'string') &&
							Number.isFinite(parsed.updatedAt)
						) {
							current = parsed as PendingKitchen;
						}
					} catch {
						current = null;
					}
				}
				if (current && sameJournalVersion(current, captured.pending)) {
					storage.removeItem(captured.key);
					parseCache?.delete(journalCacheKey(user, captured.key));
					invalidateJournalParseCache(storage, captured.key);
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

export function jsonEqual(a: unknown, b: unknown): boolean {
	if (a && typeof a === 'object' && typeof (a as { toJSON?: unknown }).toJSON === 'function') {
		a = (a as { toJSON: () => unknown }).toJSON();
	}
	if (b && typeof b === 'object' && typeof (b as { toJSON?: unknown }).toJSON === 'function') {
		b = (b as { toJSON: () => unknown }).toJSON();
	}
	if (a === b) return true;
	if (typeof a === 'number' && !Number.isFinite(a)) a = null;
	if (typeof b === 'number' && !Number.isFinite(b)) b = null;
	if (a === b) return true;
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) {
			const av = a[i] === undefined ? null : a[i];
			const bv = b[i] === undefined ? null : b[i];
			if (av === bv && (av === null || typeof av !== 'object')) continue;
			if (!jsonEqual(av, bv)) return false;
		}
		return true;
	}
	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const aKeys = Object.keys(aObj);
	const bKeys = Object.keys(bObj);
	let aDefined = 0;
	let deferredKeys: string[] | null = null;
	for (let i = 0; i < aKeys.length; i += 1) {
		const k = aKeys[i];
		const av = aObj[k];
		if (av === undefined) continue;
		aDefined += 1;
		if (!Object.hasOwn(bObj, k)) return false;
		const bv = bObj[k];
		if (bv === undefined) return false;
		if (av === bv && (av === null || typeof av !== 'object')) continue;
		if (Array.isArray(av) && Array.isArray(bv)) {
			if (av.length !== bv.length) return false;
			if (av.length > 8) {
				if (deferredKeys === null) deferredKeys = [k];
				else deferredKeys.push(k);
				continue;
			}
		}
		if (!jsonEqual(av, bv)) return false;
	}
	if (bKeys.length !== aDefined) {
		let bDefined = 0;
		for (let i = 0; i < bKeys.length; i += 1) {
			if (bObj[bKeys[i]] !== undefined) bDefined += 1;
		}
		if (aDefined !== bDefined) return false;
	}
	if (deferredKeys !== null) {
		for (let i = 0; i < deferredKeys.length; i += 1) {
			const k = deferredKeys[i];
			if (!jsonEqual(aObj[k], bObj[k])) return false;
		}
	}
	return true;
}

const equal = jsonEqual;
const object = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);

function cloneValue<T>(value: T): T {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) {
		const len = value.length;
		const copy = new Array(len);
		for (let index = 0; index < len; index += 1) {
			const item = value[index];
			copy[index] = item !== null && typeof item === 'object' ? cloneValue(item) : item;
		}
		return copy as T;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		return structuredClone(value);
	}
	const copy: Record<string, unknown> =
		proto === null
			? Object.assign(Object.create(null), value as Record<string, unknown>)
			: { ...(value as Record<string, unknown>) };
	for (const prop in copy) {
		const item = copy[prop];
		if (item !== null && typeof item === 'object') {
			copy[prop] = cloneValue(item);
		}
	}
	return copy as T;
}

function isIdRecord(item: unknown): item is Record<string, unknown> & { id: string } {
	return object(item) && typeof item.id === 'string';
}

function indexedById(items: unknown[]): Map<string, Record<string, unknown>> | null {
	const map = new Map<string, Record<string, unknown>>();
	for (let index = 0; index < items.length; index += 1) {
		const item = items[index];
		if (!isIdRecord(item) || map.has(item.id)) return null;
		map.set(item.id, item);
	}
	return map;
}

/**
 * True when `target` already incorporates every change between `base` and `local`, ignoring
 * independent edits or items on untouched fields and peer collections.
 */
export function causallyIncludesDelta(base: AppState, local: AppState, target: AppState): boolean {
	return causallyIncludesValue(base, local, target);
}

function causallyIncludesValue(old: unknown, mine: unknown, candidate: unknown): boolean {
	if (mine === old || mine === candidate) return true;
	if (object(mine) && object(candidate) && (old === undefined || object(old))) {
		for (const name of new Set([
			...Object.keys(old || {}),
			...Object.keys(mine),
			...Object.keys(candidate)
		])) {
			if (
				!causallyIncludesValue(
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
	if (equal(mine, old)) return true;
	if (equal(mine, candidate)) return true;
	if (mine === undefined || candidate === undefined) return false;
	if (Array.isArray(mine) && Array.isArray(candidate) && Array.isArray(old)) {
		const before = indexedById(old);
		const left = indexedById(mine);
		const right = indexedById(candidate);
		if (before && left && right) {
			for (const id of new Set([...before.keys(), ...left.keys()])) {
				if (!causallyIncludesValue(before.get(id), left.get(id), right.get(id))) return false;
			}
			return true;
		}
	}
	return false;
}

function hasEqualConcurrentPantryQuantityEdit(
	base: unknown,
	local: unknown,
	remote: unknown
): boolean {
	if (!Array.isArray(base) || !Array.isArray(local) || !Array.isArray(remote)) return false;
	const indexed = [base, local, remote].map((items) => {
		if (!items.every((item) => object(item) && typeof item.id === 'string')) return null;
		if (new Set(items.map((item) => item.id)).size !== items.length) return null;
		return new Map(items.map((item) => [item.id as string, item]));
	});
	if (indexed.some((items) => items === null)) return false;
	const [before, left, right] = indexed as Array<Map<string, Record<string, unknown>>>;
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

type PathSegment = { kind: 'prop'; key: string } | { kind: 'id'; id: string };
type DetailedConflict = SyncConflict & {
	segments: PathSegment[];
	orphanedMeal?: { mealId: string; recipeId: string };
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
		else target[segment.key] = cloneValue(value);
		return;
	}
	if (!Array.isArray(target)) return;
	const index = target.findIndex((item) => object(item) && item.id === segment.id);
	if (value === undefined) {
		if (index !== -1) target.splice(index, 1);
	} else if (index !== -1) {
		target[index] = cloneValue(value);
	} else {
		target.push(cloneValue(value));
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
	return cloneValue(current);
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

function reconcileOrphanedMeals(
	state: AppState,
	localBranch: AppState,
	remoteBranch: AppState,
	conflicts: DetailedConflict[],
	prefer?: 'local' | 'remote'
): void {
	// Deleting a recipe while someone plans it must never create an orphaned meal.
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	for (const meal of state.meals.filter((meal) => !recipeIds.has(meal.recipeId))) {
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
				state.recipes.push(cloneValue(recipe));
			}
			recipeIds.add(recipe.id);
		}
	}
	state.meals = state.meals.filter((meal) => recipeIds.has(meal.recipeId));
}

function mergeKitchenStatesDetailed(
	base: AppState,
	local: AppState,
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	const conflict = (path: string, segments: PathSegment[], mine: unknown, theirs: unknown) => {
		conflicts.push({
			path,
			local: mine === undefined ? undefined : cloneValue(mine),
			remote: theirs === undefined ? undefined : cloneValue(theirs),
			segments
		});
		return prefer === 'local' ? mine : theirs;
	};
	const merge = (
		old: unknown,
		mine: unknown,
		theirs: unknown,
		path: string,
		segments: PathSegment[]
	): unknown => {
		if (theirs === old) return mine;
		if (mine === old) return theirs;
		const descendIntoEqualPantry =
			path === 'kitchen.pantry' &&
			equal(mine, theirs) &&
			!equal(local, remote) &&
			hasEqualConcurrentPantryQuantityEdit(old, mine, theirs);
		const descendIntoEqualPantryItem =
			path.startsWith('kitchen.pantry[') &&
			path.endsWith(']') &&
			equal(mine, theirs) &&
			!equal(local, remote) &&
			hasEqualConcurrentPantryItemQuantityEdit(old, mine, theirs);
		const sameChangedPantryQuantity =
			path.startsWith('kitchen.pantry[') &&
			path.endsWith('].quantity') &&
			typeof old === 'number' &&
			typeof mine === 'number' &&
			typeof theirs === 'number' &&
			!equal(mine, old) &&
			!equal(theirs, old) &&
			equal(mine, theirs) &&
			!equal(local, remote);
		if (sameChangedPantryQuantity) return conflict(path, segments, mine, theirs);
		if (equal(mine, theirs) && !descendIntoEqualPantry && !descendIntoEqualPantryItem) return mine;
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
			const left = before ? indexedById(mine) : null;
			const right = left ? indexedById(theirs) : null;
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
	const state = cloneValue(merge(base, local, remote, 'kitchen', [])) as AppState;
	reconcileOrphanedMeals(state, local, remote, conflicts, prefer);
	return { state, conflicts };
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

function matchesFoldedRef(record: PendingJournalRecord, ref: FoldedJournalRef): boolean {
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
	dependentLocal: AppState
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
				for (const id of new Set([...mA0.keys(), ...mA1.keys(), ...mD0.keys(), ...mD1.keys()])) {
					const iA0 = mA0.get(id);
					const iA1 = mA1.get(id);
					const iD0 = mD0.get(id);
					const iD1 = mD1.get(id);
					if (equal(iA0, iA1) && equal(iD0, iD1)) continue;
					walk(iA0, iA1, iD0, iD1);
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
			for (const name of new Set([
				...Object.keys(a0 || {}),
				...Object.keys(a1 || {}),
				...Object.keys(d0 || {}),
				...Object.keys(d1 || {})
			])) {
				walk(
					(a0 as Record<string, unknown> | undefined)?.[name],
					(a1 as Record<string, unknown> | undefined)?.[name],
					(d0 as Record<string, unknown> | undefined)?.[name],
					(d1 as Record<string, unknown> | undefined)?.[name]
				);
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
		path === 'kitchen.preferences.ratings' || path === 'kitchen.preferences.reasoning';
	const derive = (b1: unknown, l1: unknown, b2: unknown, l2: unknown, path: string): unknown => {
		if (b2 === l1) return b1 === undefined ? undefined : cloneValue(b1);
		if (l1 === b1) return b2 === undefined ? undefined : cloneValue(b2);
		if (path !== 'kitchen') {
			if (equal(b2, l1)) return b1 === undefined ? undefined : cloneValue(b1);
			if (equal(l1, b1)) return b2 === undefined ? undefined : cloneValue(b2);
		}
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
		if (Array.isArray(b1) && Array.isArray(l1) && Array.isArray(b2) && Array.isArray(l2)) {
			const b1Map = indexedById(b1);
			const l1Map = indexedById(l1);
			const b2Map = indexedById(b2);
			const l2Map = indexedById(l2);
			if (b1Map && l1Map && b2Map && l2Map) {
				const nextBase: unknown[] = [];
				for (const id of new Set([
					...b1Map.keys(),
					...b2Map.keys(),
					...l1Map.keys(),
					...l2Map.keys()
				])) {
					const child = derive(
						b1Map.get(id),
						l1Map.get(id),
						b2Map.get(id),
						l2Map.get(id),
						`${path}[${id}]`
					);
					if (child !== undefined) nextBase.push(child);
				}
				return nextBase;
			}
		}
		needsPeerSupersede = true;
		return b1 === undefined ? undefined : cloneValue(b1);
	};
	const derived = derive(ownBase, ownLocal, viewState, nextLocal, 'kitchen') as AppState;
	const base = isKitchenState(derived) ? derived : sanitizeKitchenState(derived);
	return { base, needsPeerSupersede };
}

/** Order journal snapshots by folded lineage, creation timestamp, and cycle-safe causal inclusion. */
export function orderPendingJournalRecords(
	records: PendingJournalRecord[]
): PendingJournalRecord[] {
	if (records.length <= 1) return [...records];
	const createdAtOf = (record: PendingJournalRecord): number =>
		record.pending.createdAt ?? record.pending.updatedAt;
	const stableOrder = [...records].sort(
		(a, b) => createdAtOf(a) - createdAtOf(b) || a.writerId.localeCompare(b.writerId)
	);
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

	type IndexedCollectionSummary = {
		baseMap: Map<string, Record<string, unknown>>;
		localMap: Map<string, Record<string, unknown>>;
		changedIds: Set<string>;
	};
	type RecordDeltaSummary = {
		record: PendingJournalRecord;
		topKeys: string[];
		changedTopKeys: Set<string>;
		collections: Map<string, IndexedCollectionSummary>;
		isNoop: boolean;
	};
	const summarizeRecord = (record: PendingJournalRecord): RecordDeltaSummary => {
		const baseObj = record.pending.base as unknown as Record<string, unknown>;
		const localObj = record.pending.local as unknown as Record<string, unknown>;
		const topKeys = [...new Set([...Object.keys(baseObj), ...Object.keys(localObj)])];
		const changedTopKeys = new Set<string>();
		const collections = new Map<string, IndexedCollectionSummary>();
		let isNoop = true;
		for (const key of topKeys) {
			const bVal = baseObj[key];
			const lVal = localObj[key];
			if (Array.isArray(bVal) && Array.isArray(lVal)) {
				const baseMap = indexedById(bVal);
				const localMap = baseMap ? indexedById(lVal) : null;
				if (baseMap && localMap) {
					const changedIds = new Set<string>();
					if (bVal !== lVal) {
						for (const [id, bItem] of baseMap) {
							const lItem = localMap.get(id);
							if (lItem === undefined || !equal(bItem, lItem)) {
								changedIds.add(id);
							}
						}
						for (const id of localMap.keys()) {
							if (!baseMap.has(id)) changedIds.add(id);
						}
						if (changedIds.size > 0 || bVal.length !== lVal.length) {
							isNoop = false;
						} else {
							for (let i = 0; i < bVal.length; i += 1) {
								if ((bVal[i] as { id: string }).id !== (lVal[i] as { id: string }).id) {
									isNoop = false;
									break;
								}
							}
						}
					}
					collections.set(key, { baseMap, localMap, changedIds });
					if (changedIds.size > 0) changedTopKeys.add(key);
					continue;
				}
			}
			if (!equal(bVal, lVal)) {
				changedTopKeys.add(key);
				isNoop = false;
			}
		}
		return { record, topKeys, changedTopKeys, collections, isNoop };
	};
	const fastCausallyIncludes = (
		ancestor: RecordDeltaSummary,
		dependent: RecordDeltaSummary
	): boolean => {
		const aBase = ancestor.record.pending.base as unknown as Record<string, unknown>;
		const aLocal = ancestor.record.pending.local as unknown as Record<string, unknown>;
		const dBase = dependent.record.pending.base as unknown as Record<string, unknown>;
		for (const name of new Set([...ancestor.topKeys, ...dependent.topKeys])) {
			const aCol = ancestor.collections.get(name);
			const dCol = aCol ? dependent.collections.get(name) : undefined;
			if (aCol && dCol) {
				for (const id of aCol.changedIds) {
					if (
						!causallyIncludesValue(
							aCol.baseMap.get(id),
							aCol.localMap.get(id),
							dCol.baseMap.get(id)
						)
					) {
						return false;
					}
				}
				continue;
			}
			if (!ancestor.changedTopKeys.has(name)) continue;
			if (!causallyIncludesValue(aBase[name], aLocal[name], dBase[name])) {
				return false;
			}
		}
		return true;
	};
	const fastAnalyzeRelation = (ancestor: RecordDeltaSummary, dependent: RecordDeltaSummary) => {
		let hasNonDeletionMutation = false;
		let sharesMutatedLeaf = false;
		let hasIncludedNonDeletion = false;
		let sharesIncludedMutatedLeaf = false;
		let ancestorHoldsDependentPostImage = false;
		const aBase = ancestor.record.pending.base as unknown as Record<string, unknown>;
		const aLocal = ancestor.record.pending.local as unknown as Record<string, unknown>;
		const dBase = dependent.record.pending.base as unknown as Record<string, unknown>;
		const dLocal = dependent.record.pending.local as unknown as Record<string, unknown>;
		for (const name of new Set([...ancestor.topKeys, ...dependent.topKeys])) {
			const aCol = ancestor.collections.get(name);
			const dCol = aCol ? dependent.collections.get(name) : undefined;
			if (aCol && dCol) {
				if (aCol.changedIds.size === 0 && dCol.changedIds.size === 0) continue;
				const unionIds = new Set<string>(aCol.changedIds);
				for (const id of dCol.changedIds) unionIds.add(id);
				for (const id of unionIds) {
					const sub = analyzeCausalRelation(
						{ [name]: aCol.baseMap.get(id) } as unknown as AppState,
						{ [name]: aCol.localMap.get(id) } as unknown as AppState,
						{ [name]: dCol.baseMap.get(id) } as unknown as AppState,
						{ [name]: dCol.localMap.get(id) } as unknown as AppState
					);
					if (sub.hasNonDeletionMutation) hasNonDeletionMutation = true;
					if (sub.sharesMutatedLeaf) sharesMutatedLeaf = true;
					if (sub.hasIncludedNonDeletion) hasIncludedNonDeletion = true;
					if (sub.sharesIncludedMutatedLeaf) sharesIncludedMutatedLeaf = true;
					if (sub.ancestorHoldsDependentPostImage) ancestorHoldsDependentPostImage = true;
				}
				continue;
			}
			if (!ancestor.changedTopKeys.has(name) && !dependent.changedTopKeys.has(name)) continue;
			const sub = analyzeCausalRelation(
				{ [name]: aBase[name] } as unknown as AppState,
				{ [name]: aLocal[name] } as unknown as AppState,
				{ [name]: dBase[name] } as unknown as AppState,
				{ [name]: dLocal[name] } as unknown as AppState
			);
			if (sub.hasNonDeletionMutation) hasNonDeletionMutation = true;
			if (sub.sharesMutatedLeaf) sharesMutatedLeaf = true;
			if (sub.hasIncludedNonDeletion) hasIncludedNonDeletion = true;
			if (sub.sharesIncludedMutatedLeaf) sharesIncludedMutatedLeaf = true;
			if (sub.ancestorHoldsDependentPostImage) ancestorHoldsDependentPostImage = true;
		}
		return {
			hasNonDeletionMutation,
			sharesMutatedLeaf,
			hasIncludedNonDeletion,
			sharesIncludedMutatedLeaf,
			ancestorHoldsDependentPostImage
		};
	};

	type CandidateEdge = {
		ancestor: PendingJournalRecord;
		dependent: PendingJournalRecord;
		tier: 2 | 3 | 4 | 5;
		hasNonDeletionMutation: boolean;
	};
	const nonNoop = stableOrder.map(summarizeRecord).filter((summary) => !summary.isNoop);
	const candidateMap = new Map<string, CandidateEdge>();
	const edgeKey = (a: string, b: string) => `${a}\u0000${b}`;
	for (const ancestorSummary of nonNoop) {
		const ancestor = ancestorSummary.record;
		for (const dependentSummary of nonNoop) {
			if (ancestorSummary === dependentSummary) continue;
			const dependent = dependentSummary.record;
			const fullInclusion = fastCausallyIncludes(ancestorSummary, dependentSummary);
			const exactHandoff = fullInclusion && equal(ancestor.pending.local, dependent.pending.base);
			const relation = fastAnalyzeRelation(ancestorSummary, dependentSummary);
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

	const ordered: PendingJournalRecord[] = [];
	const remaining = new Map(stableOrder.map((record) => [record.writerId, record]));
	while (remaining.size) {
		const ready = stableOrder.filter(
			(record) =>
				remaining.has(record.writerId) &&
				[...(dependencies.get(record.writerId) || [])].every((id) => !remaining.has(id))
		);
		const next = ready[0] || stableOrder.find((record) => remaining.has(record.writerId))!;
		ordered.push(next);
		remaining.delete(next.writerId);
	}
	return ordered;
}

function composeDeltaPair(
	firstBase: AppState,
	firstLocal: AppState,
	secondBase: AppState,
	secondLocal: AppState,
	prefer?: 'local' | 'remote',
	deletedOfflinePaths?: Set<string>,
	cloneOutput = true
): { base: AppState; local: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	const isOptionalPreferenceMap = (path: string): boolean =>
		path === 'kitchen.preferences.ratings' || path === 'kitchen.preferences.reasoning';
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
			local: l2 === undefined ? undefined : cloneValue(l2),
			remote: l1 === undefined ? undefined : cloneValue(l1),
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
		if (l1 === b1 && !(b1 === undefined && deletedOfflinePaths?.has(path))) {
			return { base: b2, local: l2 };
		}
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
			const omitEmptyOptionalLocal =
				isOptionalPreferenceMap(path) &&
				Object.keys(nextLocal).length === 0 &&
				(l1 === undefined || l2 === undefined);
			return {
				base: b1 === undefined ? undefined : nextBase,
				local: omitEmptyOptionalLocal ? undefined : nextLocal
			};
		}

		if (Array.isArray(b1) && Array.isArray(l1) && Array.isArray(b2) && Array.isArray(l2)) {
			const b1Map = indexedById(b1);
			const l1Map = indexedById(l1);
			const b2Map = indexedById(b2);
			const l2Map = indexedById(l2);
			if (b1Map && l1Map && b2Map && l2Map) {
				const entries = new Map<string, { base: unknown; local: unknown }>();
				for (const id of new Set([
					...l1Map.keys(),
					...l2Map.keys(),
					...b1Map.keys(),
					...b2Map.keys()
				])) {
					entries.set(
						id,
						compose(b1Map.get(id), l1Map.get(id), b2Map.get(id), l2Map.get(id), `${path}[${id}]`, [
							...segments,
							{ kind: 'id', id }
						])
					);
				}
				const nextBase = [];
				for (const id of new Set([
					...b1Map.keys(),
					...b2Map.keys(),
					...l1Map.keys(),
					...l2Map.keys()
				])) {
					const value = entries.get(id)?.base;
					if (value !== undefined) nextBase.push(value);
				}
				const nextLocal = [];
				for (const id of new Set([
					...l1Map.keys(),
					...l2Map.keys(),
					...b1Map.keys(),
					...b2Map.keys()
				])) {
					const value = entries.get(id)?.local;
					if (value !== undefined) nextLocal.push(value);
				}
				return { base: nextBase, local: nextLocal };
			}
		}

		const concurrentPantryQuantity =
			path.startsWith('kitchen.pantry[') &&
			path.endsWith('].quantity') &&
			typeof b1 === 'number' &&
			typeof l1 === 'number' &&
			typeof b2 === 'number' &&
			typeof l2 === 'number' &&
			!equal(firstLocal, secondLocal);
		if (equal(l1, l2) && !concurrentPantryQuantity) {
			return { base: b1, local: l1 };
		}
		return chooseConflict(path, segments, b1, l1, b2, l2);
	};

	const composed = compose(firstBase, firstLocal, secondBase, secondLocal, 'kitchen', []);
	if (cloneOutput) {
		const base = cloneValue(composed.base) as AppState;
		const local = cloneValue(composed.local) as AppState;
		reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
		return { base, local, conflicts };
	}
	const base = composed.base as AppState;
	const rawLocal = composed.local as AppState;
	const recipeIds = new Set(rawLocal.recipes.map((recipe) => recipe.id));
	const hasOrphanedMeals = rawLocal.meals.some((meal) => !recipeIds.has(meal.recipeId));
	if (hasOrphanedMeals) {
		const local = cloneValue(rawLocal);
		reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
		return { base, local, conflicts };
	}
	return { base, local: rawLocal, conflicts };
}

function composePendingKitchenJournalDetailed(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote'
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: DetailedConflict[];
} | null {
	const unfolded = filterUnfoldedJournalRecords(records);
	if (!unfolded.length) return null;
	const ordered = orderPendingJournalRecords(unfolded);
	if (ordered.length === 1) {
		return {
			ordered,
			base: ordered[0].pending.base,
			local: ordered[0].pending.local,
			conflicts: []
		};
	}
	let effectiveBase = ordered[0].pending.base;
	let effectiveLocal = ordered[0].pending.local;
	const rawConflicts: DetailedConflict[] = [];
	const deletedOfflinePaths = new Set<string>();
	for (let index = 1; index < ordered.length; index += 1) {
		const record = ordered[index];
		const step = composeDeltaPair(
			effectiveBase,
			effectiveLocal,
			record.pending.base,
			record.pending.local,
			prefer,
			deletedOfflinePaths,
			false
		);
		effectiveBase = step.base;
		effectiveLocal = step.local;
		rawConflicts.push(...step.conflicts);
	}
	return { ordered, base: effectiveBase, local: effectiveLocal, conflicts: rawConflicts };
}

/** Compose ordered journal records into a single (effectiveBase, effectiveLocal) delta. */
export function composePendingKitchenJournal(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote',
	options?: { cloneResult?: boolean }
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: SyncConflict[];
} | null {
	const composed = composePendingKitchenJournalDetailed(records, prefer);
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
	const shouldClone = options?.cloneResult !== false;
	return {
		ordered: composed.ordered,
		base: shouldClone ? cloneValue(composed.base) : composed.base,
		local: shouldClone ? cloneValue(composed.local) : composed.local,
		conflicts
	};
}

/** Compose writer snapshots into a net baseline/local delta and reconcile once against remote. */
export function mergePendingKitchenJournal(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	const composed = composePendingKitchenJournalDetailed(records, 'local');
	if (!composed) return { state: cloneValue(remote), conflicts: [] };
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
	const state = cloneValue(remoteMerged.state);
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
			const localPreview = cloneValue(composedLocal);
			const localMeals = ordered.flatMap((record) => record.pending.local.meals);
			const plannedMeal = localMeals.find((item) => item.id === mealId);
			if (plannedMeal && !localPreview.meals.some((item) => item.id === mealId)) {
				localPreview.meals.push(cloneValue(plannedMeal));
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
					state.meals.push(cloneValue(plannedMeal));
				}
				const candidates = [
					...ordered.flatMap((record) => record.pending.local.recipes),
					...remote.recipes
				];
				const recipe = candidates.find((item) => item.id === recipeId);
				if (recipe && !state.recipes.some((item) => item.id === recipeId)) {
					state.recipes.push(cloneValue(recipe));
				}
			}
		} else {
			const baseValue = getAtSegments(composedBase, localConflict.segments);
			const localValue = getAtSegments(composedLocal, localConflict.segments);
			const remoteValue = getAtSegments(remote, localConflict.segments);
			const peerValue =
				localConflict.remote === undefined ? undefined : cloneValue(localConflict.remote);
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
	state.meals = state.meals.filter((meal) => recipeIds.has(meal.recipeId));
	return {
		state,
		conflicts: combined.map(({ path, local: mine, remote: theirs }) => ({
			path,
			local: mine,
			remote: theirs
		}))
	};
}

function prepareMergedStateForPut(mergedState: AppState, remoteState: AppState): AppState {
	if (isKitchenState(mergedState)) return mergedState;
	return repairLegacyKitchenState(mergedState, remoteState) ?? sanitizeKitchenState(mergedState);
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

/** Reconcile every account-scoped writer delta against current server state before the write. */
export async function syncPendingKitchenJournal(
	records: PendingJournalRecord[],
	transport: KitchenTransport,
	prefer?: 'local' | 'remote',
	reviewedEtag?: string | null,
	reviewedWriters?: readonly FoldedJournalRef[] | null
): Promise<KitchenSyncResult> {
	const identity = { ...transport.identity };
	if (!records.length) throw new Error('There are no offline changes to sync.');
	for (const record of records) {
		assertSameSyncIdentity(identity, {
			userId: record.pending.userId,
			householdId: record.pending.householdId
		});
	}
	if (prefer) {
		const expectedEtag =
			reviewedEtag !== undefined ? reviewedEtag : (records[0]?.pending.etag ?? null);
		const remote = await transport.get();
		assertSameSyncIdentity(identity, remote);
		assertSameSyncIdentity(identity, transport.identity);
		const writersMatch =
			reviewedWriters === undefined || matchesReviewedJournalWriters(records, reviewedWriters);
		if (typeof expectedEtag !== 'string' || remote.etag !== expectedEtag || !writersMatch) {
			const recomputed = mergePendingKitchenJournal(records, remote.state);
			return {
				state: recomputed.state,
				etag: remote.etag,
				conflicts: recomputed.conflicts,
				saved: false,
				staleEtag: true,
				remoteState: cloneValue(remote.state)
			};
		}
		const resolved = mergePendingKitchenJournal(records, remote.state, prefer);
		try {
			const result = await transport.put(
				prepareMergedStateForPut(resolved.state, remote.state),
				expectedEtag
			);
			return { ...result, conflicts: [], saved: true };
		} catch (error) {
			if ((error as { status?: number }).status !== 412) throw error;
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
				remoteState: cloneValue(latest.state)
			};
		}
	}
	for (let attempt = 0; attempt < 3; attempt += 1) {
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
				remoteState: cloneValue(remote.state)
			};
		}
		try {
			const result = await transport.put(
				prepareMergedStateForPut(merged.state, remote.state),
				remote.etag
			);
			return { ...result, conflicts: [], saved: true };
		} catch (error) {
			if ((error as { status?: number }).status !== 412 || attempt === 2) throw error;
		}
	}
	throw new Error('Your household is changing quickly. Try syncing again.');
}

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
const journalPrefix = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`;
const quarantinePrefix = (user: Pick<User, 'id' | 'householdId'>) =>
	`flavorithm-quarantined-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`;
export const MAX_PENDING_JOURNAL_ENTRIES = 64;
export const MAX_QUARANTINED_JOURNAL_ENTRIES = 8;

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

export function clonePlainValue<T>(value: T): T {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) {
		const length = value.length;
		const copy = new Array(length);
		for (let index = 0; index < length; index += 1) {
			copy[index] = clonePlainValue(value[index]);
		}
		return copy as T;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		return structuredClone(value);
	}
	const source = value as Record<string, unknown>;
	const keys = Object.keys(source);
	const copy: Record<string, unknown> = {};
	for (let index = 0; index < keys.length; index += 1) {
		const prop = keys[index];
		copy[prop] = clonePlainValue(source[prop]);
	}
	return copy as T;
}

function isPendingEnvelopeForUser(
	value: unknown,
	user: Pick<User, 'id' | 'householdId'>
): value is PendingKitchen {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as PendingKitchen).userId === user.id &&
		(value as PendingKitchen).householdId === user.householdId &&
		isKitchenStateShape((value as PendingKitchen).base) &&
		isKitchenStateShape((value as PendingKitchen).local) &&
		((value as PendingKitchen).etag === null ||
			typeof (value as PendingKitchen).etag === 'string') &&
		Number.isFinite((value as PendingKitchen).updatedAt) &&
		((value as PendingKitchen).writerId === undefined ||
			typeof (value as PendingKitchen).writerId === 'string') &&
		((value as PendingKitchen).createdAt === undefined ||
			Number.isFinite((value as PendingKitchen).createdAt)) &&
		((value as PendingKitchen).writeId === undefined ||
			typeof (value as PendingKitchen).writeId === 'string') &&
		((value as PendingKitchen).foldedFrom === undefined ||
			(Array.isArray((value as PendingKitchen).foldedFrom) &&
				(value as PendingKitchen).foldedFrom!.every(isFoldedJournalRef)))
	);
}

const KITCHEN_SLICE_KEYS = ['recipes', 'pantry', 'meals', 'shopping', 'preferences'] as const;

/**
 * Share immutable top-level slice references between two validated internal snapshots when equal.
 * Internal journal and baseline snapshots are never mutated in place, so sharing unchanged slices
 * avoids redundant deep comparisons and halves structuredClone object-graph traversal.
 */
export function shareUnchangedKitchenSlices(target: AppState, reference: AppState): AppState {
	if (target === reference) return reference;
	let allEqual = true;
	let anyShared = false;
	const shared: AppState = {
		recipes: target.recipes,
		pantry: target.pantry,
		meals: target.meals,
		shopping: target.shopping,
		preferences: target.preferences
	};
	for (let index = 0; index < KITCHEN_SLICE_KEYS.length; index += 1) {
		const sliceKey = KITCHEN_SLICE_KEYS[index];
		if (target[sliceKey] === reference[sliceKey]) {
			continue;
		}
		if (jsonEqual(target[sliceKey], reference[sliceKey])) {
			(shared as Record<string, unknown>)[sliceKey] = reference[sliceKey];
			anyShared = true;
		} else {
			allEqual = false;
		}
	}
	if (allEqual) return reference;
	return anyShared ? shared : target;
}

function parsePending(value: unknown, user: User): PendingKitchen | null {
	if (!isPendingEnvelopeForUser(value, user)) {
		return null;
	}
	const candidate = value;
	if (isKitchenState(candidate.base) && isKitchenState(candidate.local)) {
		const sharedLocal = shareUnchangedKitchenSlices(candidate.local, candidate.base);
		return sharedLocal === candidate.local ? candidate : { ...candidate, local: sharedLocal };
	}
	const repairedBase = isKitchenState(candidate.base)
		? candidate.base
		: sanitizeKitchenState(candidate.base);
	const repairedLocal = repairLegacyKitchenState(candidate.local, candidate.base);
	if (!repairedLocal) return null;
	return {
		...candidate,
		base: repairedBase,
		local: shareUnchangedKitchenSlices(repairedLocal, repairedBase)
	};
}

type PendingSlotCache = Map<string, { raw: string; pending: PendingKitchen }>;
const storagePendingParseCache = new WeakMap<StorageLike, PendingSlotCache>();

function getStoragePendingCache(storage: StorageLike): PendingSlotCache {
	let map = storagePendingParseCache.get(storage);
	if (!map) {
		map = new Map();
		storagePendingParseCache.set(storage, map);
	}
	return map;
}

export function evictPendingJournalParseCache(storage: StorageLike): void {
	storagePendingParseCache.delete(storage);
}

export function cacheValidatedPendingJournal(
	storage: StorageLike,
	user: Pick<User, 'id' | 'householdId'>,
	storageKey: string,
	raw: string,
	pending: PendingKitchen
): void {
	const map = getStoragePendingCache(storage);
	const cacheKey = `${user.id}\u0000${user.householdId}\u0000${storageKey}`;
	if (map.size >= 128 && !map.has(cacheKey)) {
		const oldestKey = map.keys().next().value;
		if (oldestKey !== undefined) map.delete(oldestKey);
	}
	map.set(cacheKey, { raw, pending });
}

function readCachedPending(
	storage: StorageLike,
	raw: string,
	cacheKey: string,
	user: User,
	useCache: boolean
): PendingKitchen | null {
	const parseCache = useCache ? getStoragePendingCache(storage) : undefined;
	const cached = parseCache?.get(cacheKey);
	if (cached && cached.raw === raw) {
		return cached.pending;
	}
	const parsed = parsePending(JSON.parse(raw), user);
	if (parsed && parseCache) {
		if (parseCache.size >= 128 && !parseCache.has(cacheKey)) {
			const oldestKey = parseCache.keys().next().value;
			if (oldestKey !== undefined) parseCache.delete(oldestKey);
		}
		parseCache.set(cacheKey, { raw, pending: parsed });
	}
	return parsed;
}

/** Read every per-writer durable delta, plus the old single-slot format for migration. */
export function readPendingJournal(
	storage: StorageLike,
	user: User,
	useCache = false
): PendingJournalRead {
	const byWriter = new Map<string, PendingJournalRecord>();
	let error = '';
	const cacheScope = `${user.id}\u0000${user.householdId}\u0000`;
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') {
		let serialized: string | null = null;
		const legacyKey = key(user);
		try {
			serialized = storage.getItem(legacyKey);
			if (serialized === null) return { records: [], error: '' };
			const pending = readCachedPending(
				storage,
				serialized,
				`${cacheScope}${legacyKey}`,
				user,
				useCache
			);
			if (!pending) {
				quarantineSlot(storage, user, legacyKey, 'legacy-main', serialized);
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
						keys: [{ key: legacyKey, pending }]
					}
				],
				error: ''
			};
		} catch {
			if (serialized !== null) quarantineSlot(storage, user, legacyKey, 'legacy-main', serialized);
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
				const pending = readCachedPending(
					storage,
					raw,
					`${cacheScope}${storageKey}`,
					user,
					useCache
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
				const pending = readCachedPending(
					storage,
					serialized,
					`${cacheScope}${mainKey}`,
					user,
					useCache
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
export function writePending(storage: StorageLike, pending: PendingKitchen): string {
	const serialized = JSON.stringify(pending);
	storage.setItem(key({ id: pending.userId, householdId: pending.householdId }), serialized);
	return serialized;
}

export function writePendingJournal(storage: StorageLike, pending: PendingKitchen): string {
	if (!pending.writerId)
		throw new Error('A writer ID is required for a durable offline journal entry.');
	const serialized = JSON.stringify(pending);
	storage.setItem(
		`${journalPrefix({ id: pending.userId, householdId: pending.householdId })}${encodeURIComponent(pending.writerId)}`,
		serialized
	);
	return serialized;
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
	records: PendingJournalRecord[]
): void {
	let firstError: unknown = null;
	let hasError = false;
	const parseCache = storagePendingParseCache.get(storage);
	const cacheScope = `${user.id}\u0000${user.householdId}\u0000`;
	for (const record of records) {
		for (const captured of record.keys) {
			try {
				const raw = storage.getItem(captured.key);
				if (raw === null) continue;
				const cacheKey = `${cacheScope}${captured.key}`;
				const cached = parseCache?.get(cacheKey);
				let matchesCaptured = false;
				if (cached && cached.raw === raw) {
					matchesCaptured = sameJournalVersion(cached.pending, captured.pending);
				} else {
					try {
						const parsed = JSON.parse(raw);
						if (isPendingEnvelopeForUser(parsed, user)) {
							if (parsed.writeId && captured.pending.writeId) {
								matchesCaptured = sameJournalVersion(parsed, captured.pending);
							} else if (sameJournalVersion(parsed, captured.pending)) {
								matchesCaptured = parsePending(parsed, user) !== null;
							} else {
								const repaired = parsePending(parsed, user);
								matchesCaptured = Boolean(
									repaired && sameJournalVersion(repaired, captured.pending)
								);
							}
						}
					} catch {
						matchesCaptured = false;
					}
				}
				if (matchesCaptured) {
					storage.removeItem(captured.key);
					parseCache?.delete(cacheKey);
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
	if (a === b && (a === null || typeof a !== 'object')) {
		return typeof a !== 'number' || Number.isFinite(a);
	}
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
			if (!jsonEqual(av, bv)) return false;
		}
		return true;
	}
	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const aKeys = Object.keys(aObj);
	let bDefined = 0;
	for (const prop in bObj) {
		if (Object.hasOwn(bObj, prop) && bObj[prop] !== undefined) bDefined += 1;
	}
	let aDefined = 0;
	let hasLargeArray = false;
	for (let i = 0; i < aKeys.length; i += 1) {
		const k = aKeys[i];
		const av = aObj[k];
		if (av === undefined) continue;
		aDefined += 1;
		if (aDefined > bDefined || !Object.hasOwn(bObj, k)) return false;
		const bv = bObj[k];
		if (bv === undefined) return false;
		if (av === null || typeof av !== 'object' || bv === null || typeof bv !== 'object') {
			if (!jsonEqual(av, bv)) return false;
		} else if (Array.isArray(av) && av.length > 32) {
			hasLargeArray = true;
		}
	}
	if (aDefined !== bDefined) return false;
	if (hasLargeArray && aKeys.length > 1) {
		const deferredKeys: string[] = [];
		for (let i = 0; i < aKeys.length; i += 1) {
			const k = aKeys[i];
			const av = aObj[k];
			if (av !== null && typeof av === 'object') deferredKeys.push(k);
		}
		if (deferredKeys.length > 1) {
			deferredKeys.sort((left, right) => {
				const lv = aObj[left];
				const rv = aObj[right];
				const lCost = Array.isArray(lv) ? lv.length + 1 : 0;
				const rCost = Array.isArray(rv) ? rv.length + 1 : 0;
				return lCost - rCost;
			});
		}
		for (let i = 0; i < deferredKeys.length; i += 1) {
			const k = deferredKeys[i];
			if (!jsonEqual(aObj[k], bObj[k])) return false;
		}
		return true;
	}
	for (let i = 0; i < aKeys.length; i += 1) {
		const k = aKeys[i];
		const av = aObj[k];
		if (av !== null && typeof av === 'object') {
			if (!jsonEqual(av, bObj[k])) return false;
		}
	}
	return true;
}

const equal = jsonEqual;
const object = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);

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
	const includes = (old: unknown, mine: unknown, candidate: unknown): boolean => {
		if (mine === old || mine === candidate) return true;
		if (object(mine) && object(candidate) && (old === undefined || object(old))) {
			for (const name of new Set([
				...Object.keys(old || {}),
				...Object.keys(mine),
				...Object.keys(candidate)
			])) {
				if (
					!includes(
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
					if (!includes(before.get(id), left.get(id), right.get(id))) return false;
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
		else target[segment.key] = clonePlainValue(value);
		return;
	}
	if (!Array.isArray(target)) return;
	const index = target.findIndex((item) => object(item) && item.id === segment.id);
	if (value === undefined) {
		if (index !== -1) target.splice(index, 1);
	} else if (index !== -1) {
		target[index] = clonePlainValue(value);
	} else {
		target.push(clonePlainValue(value));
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
	return clonePlainValue(current);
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
				state.recipes.push(clonePlainValue(recipe));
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
			local: mine === undefined ? undefined : clonePlainValue(mine),
			remote: theirs === undefined ? undefined : clonePlainValue(theirs),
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
	const state = clonePlainValue(merge(base, local, remote, 'kitchen', [])) as AppState;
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
					const itemA0 = mA0.get(id);
					const itemA1 = mA1.get(id);
					const itemD0 = mD0.get(id);
					const itemD1 = mD1.get(id);
					if (equal(itemA0, itemA1) && equal(itemD0, itemD1)) continue;
					walk(itemA0, itemA1, itemD0, itemD1);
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
		if (equal(b2, l1)) return b1 === undefined ? undefined : clonePlainValue(b1);
		if (equal(l1, b1)) return b2 === undefined ? undefined : clonePlainValue(b2);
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
		return b1 === undefined ? undefined : clonePlainValue(b1);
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

	const hasNonDeletionInExactHandoff = (
		ancestorBase: AppState,
		ancestorLocal: AppState,
		dependentLocal: AppState
	): boolean => {
		const check = (a0: unknown, a1: unknown, d1: unknown): boolean => {
			if (a0 === a1) return false;
			if (
				(a0 === undefined || Array.isArray(a0)) &&
				(a1 === undefined || Array.isArray(a1)) &&
				(d1 === undefined || Array.isArray(d1))
			) {
				const mA0 = indexedById(a0 || []);
				const mA1 = indexedById(a1 || []);
				const mD1 = indexedById(d1 || []);
				if (mA0 && mA1 && mD1) {
					for (const [id, itemA1] of mA1) {
						const itemA0 = mA0.get(id);
						if (itemA0 === itemA1) continue;
						if (itemA0 === undefined) return true;
						if (check(itemA0, itemA1, mD1.get(id))) return true;
					}
					return false;
				}
			}
			if (
				(a0 === undefined || object(a0)) &&
				(a1 === undefined || object(a1)) &&
				(d1 === undefined || object(d1))
			) {
				const canDescendObjects =
					(object(a0) && object(a1) && object(d1)) || (a0 === undefined && object(a1));
				if (!canDescendObjects) {
					return a1 !== undefined && !equal(a0, a1);
				}
				const keys = [...new Set([...Object.keys(a0 || {}), ...Object.keys(a1 || {})])];
				if (keys.length > 1 && object(a1)) {
					keys.sort((left, right) => {
						const lv = (a1 as Record<string, unknown>)[left];
						const rv = (a1 as Record<string, unknown>)[right];
						return (Array.isArray(lv) ? lv.length : 0) - (Array.isArray(rv) ? rv.length : 0);
					});
				}
				for (const name of keys) {
					if (
						check(
							(a0 as Record<string, unknown> | undefined)?.[name],
							(a1 as Record<string, unknown> | undefined)?.[name],
							(d1 as Record<string, unknown> | undefined)?.[name]
						)
					) {
						return true;
					}
				}
				return false;
			}
			return a1 !== undefined && !equal(a0, a1);
		};
		return check(ancestorBase, ancestorLocal, dependentLocal);
	};

	type CandidateEdge = {
		ancestor: PendingJournalRecord;
		dependent: PendingJournalRecord;
		tier: 2 | 3 | 4 | 5;
		hasNonDeletionMutation: boolean;
	};
	const nonNoop = stableOrder.filter((record) => !equal(record.pending.base, record.pending.local));
	const candidateMap = new Map<string, CandidateEdge>();
	const edgeKey = (a: string, b: string) => `${a}\u0000${b}`;
	for (const ancestor of nonNoop) {
		for (const dependent of nonNoop) {
			if (ancestor === dependent) continue;
			const exactHandoff = equal(ancestor.pending.local, dependent.pending.base);
			if (exactHandoff) {
				candidateMap.set(edgeKey(ancestor.writerId, dependent.writerId), {
					ancestor,
					dependent,
					tier: 2,
					hasNonDeletionMutation: hasNonDeletionInExactHandoff(
						ancestor.pending.base,
						ancestor.pending.local,
						dependent.pending.local
					)
				});
				continue;
			}
			const fullInclusion = causallyIncludesDelta(
				ancestor.pending.base,
				ancestor.pending.local,
				dependent.pending.base
			);
			const relation = analyzeCausalRelation(
				ancestor.pending.base,
				ancestor.pending.local,
				dependent.pending.base,
				dependent.pending.local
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

function hasOrphanedMeals(state: AppState): boolean {
	if (!state.meals.length) return false;
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	return state.meals.some((meal) => !recipeIds.has(meal.recipeId));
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
	if (!deletedOfflinePaths && equal(secondBase, firstLocal)) {
		const base = cloneOutput ? clonePlainValue(firstBase) : firstBase;
		const needsOrphanFix = hasOrphanedMeals(secondLocal);
		const local = cloneOutput || needsOrphanFix ? clonePlainValue(secondLocal) : secondLocal;
		if (needsOrphanFix) {
			reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
		}
		return { base, local, conflicts };
	}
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
			local: l2 === undefined ? undefined : clonePlainValue(l2),
			remote: l1 === undefined ? undefined : clonePlainValue(l1),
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
	const base = (cloneOutput ? clonePlainValue(composed.base) : composed.base) as AppState;
	const rawLocal = composed.local as AppState;
	const needsOrphanFix = hasOrphanedMeals(rawLocal);
	const local = (cloneOutput || needsOrphanFix ? clonePlainValue(rawLocal) : rawLocal) as AppState;
	if (needsOrphanFix) {
		reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
	}
	return { base, local, conflicts };
}

function composePendingKitchenJournalDetailed(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote',
	cloneOutput = true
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
			base: cloneOutput ? clonePlainValue(ordered[0].pending.base) : ordered[0].pending.base,
			local: cloneOutput ? clonePlainValue(ordered[0].pending.local) : ordered[0].pending.local,
			conflicts: []
		};
	}
	let effectiveBase = ordered[0].pending.base;
	let effectiveLocal = ordered[0].pending.local;
	const rawConflicts: DetailedConflict[] = [];
	const deletedOfflinePaths = ordered.length > 2 ? new Set<string>() : undefined;
	for (let index = 1; index < ordered.length; index += 1) {
		const record = ordered[index];
		const isLastStep = index === ordered.length - 1;
		const step = composeDeltaPair(
			effectiveBase,
			effectiveLocal,
			record.pending.base,
			record.pending.local,
			prefer,
			deletedOfflinePaths,
			cloneOutput && isLastStep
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
	cloneOutput = true
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: SyncConflict[];
} | null {
	const composed = composePendingKitchenJournalDetailed(records, prefer, cloneOutput);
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
export function mergePendingKitchenJournal(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	const composed = composePendingKitchenJournalDetailed(records, 'local', false);
	if (!composed) return { state: clonePlainValue(remote), conflicts: [] };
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
	const state = clonePlainValue(remoteMerged.state);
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
			const localPreview = clonePlainValue(composedLocal);
			const localMeals = ordered.flatMap((record) => record.pending.local.meals);
			const plannedMeal = localMeals.find((item) => item.id === mealId);
			if (plannedMeal && !localPreview.meals.some((item) => item.id === mealId)) {
				localPreview.meals.push(clonePlainValue(plannedMeal));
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
					state.meals.push(clonePlainValue(plannedMeal));
				}
				const candidates = [
					...ordered.flatMap((record) => record.pending.local.recipes),
					...remote.recipes
				];
				const recipe = candidates.find((item) => item.id === recipeId);
				if (recipe && !state.recipes.some((item) => item.id === recipeId)) {
					state.recipes.push(clonePlainValue(recipe));
				}
			}
		} else {
			const baseValue = getAtSegments(composedBase, localConflict.segments);
			const localValue = getAtSegments(composedLocal, localConflict.segments);
			const remoteValue = getAtSegments(remote, localConflict.segments);
			const peerValue =
				localConflict.remote === undefined ? undefined : clonePlainValue(localConflict.remote);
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
					remoteState: clonePlainValue(latest.state)
				};
			}
		}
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
				remoteState: clonePlainValue(remote.state)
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
				remoteState: clonePlainValue(latest.state)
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
				remoteState: clonePlainValue(remote.state)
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

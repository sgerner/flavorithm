import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { isKitchenState, isKitchenStateShape } from '#lib/state-schema.ts';
import type { AppState, Ingredient, User } from '#lib/types.ts';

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

type CachedPendingSlot = {
	raw: string;
	userId: string;
	householdId: string;
	pending: PendingKitchen;
};
const MAX_SLOT_CACHE_ENTRIES = 128;
const validatedSlotCache = new WeakMap<StorageLike, Map<string, CachedPendingSlot>>();

export function cloneJsonValue<T>(value: T): T {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) {
		const len = value.length;
		const copy = new Array(len);
		for (let i = 0; i < len; i += 1) {
			copy[i] = cloneJsonValue(value[i]);
		}
		return copy as T;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto === Object.prototype || proto === null) {
		const src = value as Record<string, unknown>;
		const keys = Object.keys(src);
		const copy: Record<string, unknown> = {};
		for (let i = 0; i < keys.length; i += 1) {
			const k = keys[i];
			copy[k] = cloneJsonValue(src[k]);
		}
		return copy as T;
	}
	try {
		return structuredClone(value);
	} catch {
		return JSON.parse(JSON.stringify(value)) as T;
	}
}

function readCachedSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>
): PendingKitchen | null {
	const cached = validatedSlotCache.get(storage)?.get(storageKey);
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
	pending: PendingKitchen
): void {
	if (
		typeof pending.userId !== 'string' ||
		typeof pending.householdId !== 'string' ||
		!Number.isFinite(pending.updatedAt) ||
		!(pending.etag === null || typeof pending.etag === 'string')
	) {
		return;
	}
	let entries = validatedSlotCache.get(storage);
	if (!entries) {
		entries = new Map();
		validatedSlotCache.set(storage, entries);
	}
	if (!entries.has(storageKey) && entries.size >= MAX_SLOT_CACHE_ENTRIES) {
		const oldest = entries.keys().next().value;
		if (oldest !== undefined) entries.delete(oldest);
	}
	entries.set(storageKey, {
		raw,
		userId: pending.userId,
		householdId: pending.householdId,
		pending: cloneJsonValue(pending)
	});
}

function parsePendingSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: User
): PendingKitchen | null {
	const cached = readCachedSlot(storage, storageKey, raw, user);
	if (cached) return cloneJsonValue(cached);
	const pending = parsePending(JSON.parse(raw), user);
	if (pending) rememberValidatedSlot(storage, storageKey, raw, pending);
	return pending;
}

/** Return cached validated pending metadata for a storage key if its raw value is unchanged. */
export function peekValidatedPendingSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: Pick<User, 'id' | 'householdId'>
): PendingKitchen | null {
	return readCachedSlot(storage, storageKey, raw, user);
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
				validatedSlotCache.get(storage)?.delete(activeKey);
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
		validatedSlotCache.get(storage)?.delete(activeKey);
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

function parsePending(value: unknown, user: User): PendingKitchen | null {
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

/** Read every per-writer durable delta, plus the old single-slot format for migration. */
export function readPendingJournal(storage: StorageLike, user: User): PendingJournalRead {
	const byWriter = new Map<string, PendingJournalRecord>();
	let error = '';
	if (typeof storage.length !== 'number' || typeof storage.key !== 'function') {
		let serialized: string | null = null;
		try {
			const mainKey = key(user);
			serialized = storage.getItem(mainKey);
			if (serialized === null) return { records: [], error: '' };
			const pending = parsePendingSlot(storage, mainKey, serialized, user);
			if (!pending) {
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
				const pending = parsePendingSlot(storage, storageKey, raw, user);
				if (!writerId || !pending || pending.writerId !== writerId) {
					validatedSlotCache.get(storage)?.delete(storageKey);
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
				const pending = parsePendingSlot(storage, mainKey, serialized, user);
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
	options?: { prevalidated?: boolean }
): void {
	const storageKey = key({ id: pending.userId, householdId: pending.householdId });
	const raw = JSON.stringify(pending);
	storage.setItem(storageKey, raw);
	if (options?.prevalidated) {
		rememberValidatedSlot(storage, storageKey, raw, pending);
	} else {
		validatedSlotCache.get(storage)?.delete(storageKey);
	}
}

export function writePendingJournal(
	storage: StorageLike,
	pending: PendingKitchen,
	options?: { prevalidated?: boolean }
): void {
	if (!pending.writerId)
		throw new Error('A writer ID is required for a durable offline journal entry.');
	const storageKey = `${journalPrefix({ id: pending.userId, householdId: pending.householdId })}${encodeURIComponent(pending.writerId)}`;
	const raw = JSON.stringify(pending);
	storage.setItem(storageKey, raw);
	if (options?.prevalidated) {
		rememberValidatedSlot(storage, storageKey, raw, pending);
	} else {
		validatedSlotCache.get(storage)?.delete(storageKey);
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
	records: PendingJournalRecord[]
): void {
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
						peekValidatedPendingSlot(storage, captured.key, raw, user) ??
						parsePending(JSON.parse(raw), user);
				} catch {
					current = null;
				}
				if (current && sameJournalVersion(current, captured.pending)) {
					storage.removeItem(captured.key);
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

export function jsonEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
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
			const av = isOmittedPropertyValue(a[i]) ? null : a[i];
			const bv = isOmittedPropertyValue(b[i]) ? null : b[i];
			if (!jsonEqual(av, bv)) return false;
		}
		return true;
	}
	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const aKeys = Object.keys(aObj);
	const bKeys = Object.keys(bObj);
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
	for (let i = 0; i < bKeys.length; i += 1) {
		if (!isOmittedPropertyValue(bObj[bKeys[i]])) bDefined += 1;
	}
	return aDefined === bDefined;
}

export const equalKitchenStates = jsonEqual;
const equal = jsonEqual;

function isIdRecord(item: unknown): item is Record<string, unknown> & { id: string } {
	return object(item) && typeof item.id === 'string';
}

function indexedById(items: unknown[]): Map<string, Record<string, unknown>> | null {
	if (!items.every(isIdRecord)) return null;
	if (new Set(items.map((item) => item.id)).size !== items.length) return null;
	return new Map(items.map((item) => [item.id, item]));
}

function includesDeltaNode(old: unknown, mine: unknown, candidate: unknown): boolean {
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
			for (const id of new Set([...before.keys(), ...left.keys()])) {
				if (!includesDeltaNode(before.get(id), left.get(id), right.get(id))) return false;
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

function isStandardPantryItem(value: unknown): value is Ingredient {
	if (!object(value)) return false;
	const keys = Object.keys(value);
	let idx = 0;
	if (keys[idx] !== 'id' || typeof value.id !== 'string') return false;
	idx += 1;
	if (keys[idx] !== 'name' || typeof value.name !== 'string') return false;
	idx += 1;
	if (
		keys[idx] !== 'quantity' ||
		typeof value.quantity !== 'number' ||
		!Number.isFinite(value.quantity)
	) {
		return false;
	}
	idx += 1;
	if (keys[idx] !== 'unit' || typeof value.unit !== 'string') return false;
	idx += 1;
	if (keys[idx] !== 'category' || typeof value.category !== 'string') return false;
	idx += 1;
	if (idx < keys.length && keys[idx] === 'expires') {
		if (typeof value.expires !== 'string') return false;
		idx += 1;
	}
	if (idx < keys.length && keys[idx] === 'sample') {
		if (typeof value.sample !== 'boolean') return false;
		idx += 1;
	}
	return idx === keys.length;
}

function samePantryNonQuantity(a: Ingredient, b: Ingredient): boolean {
	return (
		a.id === b.id &&
		a.name === b.name &&
		a.unit === b.unit &&
		a.category === b.category &&
		a.expires === b.expires &&
		a.sample === b.sample
	);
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
		else target[segment.key] = cloneJsonValue(value);
		return;
	}
	if (!Array.isArray(target)) return;
	const index = target.findIndex((item) => object(item) && item.id === segment.id);
	if (value === undefined) {
		if (index !== -1) target.splice(index, 1);
	} else if (index !== -1) {
		target[index] = cloneJsonValue(value);
	} else {
		target.push(cloneJsonValue(value));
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
	return cloneJsonValue(current);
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
				state.recipes.push(cloneJsonValue(recipe));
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
	prefer?: 'local' | 'remote',
	snapshotsDifferOverride?: boolean
): { state: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	const snapshotsDiffer = snapshotsDifferOverride ?? !equal(local, remote);
	const conflict = (path: string, segments: PathSegment[], mine: unknown, theirs: unknown) => {
		conflicts.push({
			path,
			local: mine === undefined ? undefined : cloneJsonValue(mine),
			remote: theirs === undefined ? undefined : cloneJsonValue(theirs),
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
		const isPantryItemPath =
			segments.length === 2 &&
			segments[0].kind === 'prop' &&
			segments[0].key === 'pantry' &&
			segments[1].kind === 'id';
		if (
			isPantryItemPath &&
			isStandardPantryItem(mine) &&
			isStandardPantryItem(theirs) &&
			(old === undefined || isStandardPantryItem(old)) &&
			samePantryNonQuantity(mine, theirs)
		) {
			if (old === undefined) {
				if (mine.quantity === theirs.quantity) return mine;
				conflict(
					`${path}.quantity`,
					[...segments, { kind: 'prop', key: 'quantity' }],
					mine.quantity,
					theirs.quantity
				);
				return prefer === 'local' ? mine : theirs;
			}
			const oldQuantity = old.quantity;
			const localQuantity = mine.quantity;
			const remoteQuantity = theirs.quantity;
			if (localQuantity === remoteQuantity) {
				if (snapshotsDiffer && localQuantity !== oldQuantity) {
					conflict(
						`${path}.quantity`,
						[...segments, { kind: 'prop', key: 'quantity' }],
						localQuantity,
						remoteQuantity
					);
				}
				return mine;
			}
			if (localQuantity === oldQuantity) return theirs;
			if (remoteQuantity === oldQuantity) return mine;
			conflict(
				`${path}.quantity`,
				[...segments, { kind: 'prop', key: 'quantity' }],
				localQuantity,
				remoteQuantity
			);
			return prefer === 'local' ? mine : theirs;
		}

		const sameChangedPantryQuantity =
			segments.length === 3 &&
			segments[0].kind === 'prop' &&
			segments[0].key === 'pantry' &&
			segments[1].kind === 'id' &&
			segments[2].kind === 'prop' &&
			segments[2].key === 'quantity' &&
			snapshotsDiffer &&
			typeof old === 'number' &&
			typeof mine === 'number' &&
			typeof theirs === 'number' &&
			!equal(mine, old) &&
			!equal(theirs, old) &&
			equal(mine, theirs);
		if (sameChangedPantryQuantity) return conflict(path, segments, mine, theirs);
		const mineEqualsTheirs =
			segments.length === 0 && snapshotsDifferOverride === undefined
				? !snapshotsDiffer
				: equal(mine, theirs);
		const descendIntoEqualPantry =
			path === 'kitchen.pantry' &&
			snapshotsDiffer &&
			mineEqualsTheirs &&
			hasEqualConcurrentPantryQuantityEdit(old, mine, theirs);
		const descendIntoEqualPantryItem =
			isPantryItemPath &&
			snapshotsDiffer &&
			mineEqualsTheirs &&
			hasEqualConcurrentPantryItemQuantityEdit(old, mine, theirs);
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
			const arrays = [old, mine, theirs];
			if (
				arrays.every((items) =>
					items.every((item) => object(item) && typeof item.id === 'string')
				) &&
				arrays.every((items) => new Set(items.map((item) => item.id)).size === items.length)
			) {
				const [before, left, right] = arrays.map(
					(items) => new Map(items.map((item) => [item.id, item]))
				);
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
	const state = cloneJsonValue(merge(base, local, remote, 'kitchen', [])) as AppState;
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
	let anyHasFoldedFrom = false;
	for (let i = 0; i < records.length; i += 1) {
		if (records[i].pending.foldedFrom?.length) {
			anyHasFoldedFrom = true;
			break;
		}
	}
	if (!anyHasFoldedFrom) return records;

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

type CollectionKey = 'pantry' | 'recipes' | 'meals' | 'shopping';
const COLLECTION_KEYS: readonly CollectionKey[] = ['pantry', 'recipes', 'meals', 'shopping'];
const APP_STATE_KEY_SET = new Set(['pantry', 'recipes', 'meals', 'shopping', 'preferences']);

type IndexedCollectionView = {
	ids: string[];
	byId: Map<string, Record<string, unknown>>;
	diffFromRef: Set<string>;
	matchesRefExact: boolean;
};

type IndexedWriter = {
	record: PendingJournalRecord;
	writerId: string;
	baseView: Record<CollectionKey, IndexedCollectionView>;
	localView: Record<CollectionKey, IndexedCollectionView>;
	changedIds: Record<CollectionKey, Set<string>>;
	collectionChanged: Record<CollectionKey, boolean>;
	basePrefs: Record<string, unknown>;
	localPrefs: Record<string, unknown>;
	prefsChanged: boolean;
	basePrefsMatchesRef: boolean;
	localPrefsMatchesRef: boolean;
	changedPrefKeys: Set<string>;
	baseDiffPrefKeys: Set<string>;
	hasChanges: boolean;
};

type IndexedJournal = {
	refState: AppState;
	refById: Record<CollectionKey, Map<string, Record<string, unknown>>>;
	refIds: Record<CollectionKey, string[]>;
	writers: IndexedWriter[];
	byWriterId: Map<string, IndexedWriter>;
};

function sameIdList(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

function isIndexableAppState(state: AppState): boolean {
	if (!object(state) || !object(state.preferences)) return false;
	for (const keyName of Object.keys(state)) {
		if (!isOmittedPropertyValue((state as Record<string, unknown>)[keyName])) {
			if (!APP_STATE_KEY_SET.has(keyName)) return false;
		}
	}
	for (const col of COLLECTION_KEYS) {
		const items = state[col];
		if (!Array.isArray(items)) return false;
		const seen = new Set<string>();
		for (const item of items) {
			if (!object(item) || typeof item.id !== 'string' || seen.has(item.id)) return false;
			seen.add(item.id);
		}
	}
	return true;
}

function buildCollectionView(
	items: Array<Record<string, unknown>>,
	refById: Map<string, Record<string, unknown>>,
	refIds: string[]
): IndexedCollectionView {
	const ids: string[] = new Array(items.length);
	const byId = new Map<string, Record<string, unknown>>();
	const diffFromRef = new Set<string>();
	let sameOrder = items.length === refIds.length;
	for (let index = 0; index < items.length; index += 1) {
		const item = items[index];
		const id = item.id as string;
		ids[index] = id;
		byId.set(id, item);
		if (sameOrder && refIds[index] !== id) sameOrder = false;
		const refItem = refById.get(id);
		if (refItem === undefined || !equal(item, refItem)) {
			diffFromRef.add(id);
		}
	}
	for (let index = 0; index < refIds.length; index += 1) {
		const refId = refIds[index];
		if (!byId.has(refId)) diffFromRef.add(refId);
	}
	return {
		ids,
		byId,
		diffFromRef,
		matchesRefExact: diffFromRef.size === 0 && sameOrder
	};
}

function indexJournalWriters(stableOrder: PendingJournalRecord[]): IndexedJournal | null {
	for (const entry of stableOrder) {
		if (!isIndexableAppState(entry.pending.base) || !isIndexableAppState(entry.pending.local)) {
			return null;
		}
	}
	const refState = stableOrder[0].pending.base;
	const refPrefs = refState.preferences as unknown as Record<string, unknown>;
	const refById = {} as Record<CollectionKey, Map<string, Record<string, unknown>>>;
	const refIds = {} as Record<CollectionKey, string[]>;
	for (const col of COLLECTION_KEYS) {
		const arr = refState[col] as unknown as Array<Record<string, unknown>>;
		const map = new Map<string, Record<string, unknown>>();
		const ids: string[] = new Array(arr.length);
		for (let index = 0; index < arr.length; index += 1) {
			const id = arr[index].id as string;
			ids[index] = id;
			map.set(id, arr[index]);
		}
		refById[col] = map;
		refIds[col] = ids;
	}

	const byWriterId = new Map<string, IndexedWriter>();
	const writers: IndexedWriter[] = stableOrder.map((record) => {
		const baseState = record.pending.base;
		const localState = record.pending.local;
		const baseView = {} as Record<CollectionKey, IndexedCollectionView>;
		const localView = {} as Record<CollectionKey, IndexedCollectionView>;
		const changedIds = {} as Record<CollectionKey, Set<string>>;
		const collectionChanged = {} as Record<CollectionKey, boolean>;

		for (const col of COLLECTION_KEYS) {
			const bView = buildCollectionView(
				baseState[col] as unknown as Array<Record<string, unknown>>,
				refById[col],
				refIds[col]
			);
			const lView = buildCollectionView(
				localState[col] as unknown as Array<Record<string, unknown>>,
				refById[col],
				refIds[col]
			);
			baseView[col] = bView;
			localView[col] = lView;
			const changed = new Set<string>();
			for (const id of bView.diffFromRef) {
				if (!equal(bView.byId.get(id), lView.byId.get(id))) changed.add(id);
			}
			for (const id of lView.diffFromRef) {
				if (!bView.diffFromRef.has(id) && !equal(bView.byId.get(id), lView.byId.get(id))) {
					changed.add(id);
				}
			}
			changedIds[col] = changed;
			collectionChanged[col] = changed.size > 0 || !sameIdList(bView.ids, lView.ids);
		}

		const basePrefs = baseState.preferences as unknown as Record<string, unknown>;
		const localPrefs = localState.preferences as unknown as Record<string, unknown>;
		const basePrefsMatchesRef = equal(basePrefs, refPrefs);
		const localPrefsMatchesRef = equal(localPrefs, refPrefs);
		const prefsChanged =
			basePrefsMatchesRef && localPrefsMatchesRef ? false : !equal(basePrefs, localPrefs);
		const baseDiffPrefKeys = new Set<string>();
		if (!basePrefsMatchesRef) {
			for (const k of new Set([...Object.keys(refPrefs), ...Object.keys(basePrefs)])) {
				if (!equal(basePrefs[k], refPrefs[k])) baseDiffPrefKeys.add(k);
			}
		}
		const changedPrefKeys = new Set<string>();
		if (prefsChanged) {
			for (const k of new Set([...Object.keys(basePrefs), ...Object.keys(localPrefs)])) {
				if (!equal(basePrefs[k], localPrefs[k])) changedPrefKeys.add(k);
			}
		}

		const hasChanges = prefsChanged || COLLECTION_KEYS.some((col) => collectionChanged[col]);
		const indexedWriter: IndexedWriter = {
			record,
			writerId: record.writerId,
			baseView,
			localView,
			changedIds,
			collectionChanged,
			basePrefs,
			localPrefs,
			prefsChanged,
			basePrefsMatchesRef,
			localPrefsMatchesRef,
			changedPrefKeys,
			baseDiffPrefKeys,
			hasChanges
		};
		byWriterId.set(record.writerId, indexedWriter);
		return indexedWriter;
	});

	return { refState, refById, refIds, writers, byWriterId };
}

function sameCollectionView(a: IndexedCollectionView, b: IndexedCollectionView): boolean {
	if (a.matchesRefExact && b.matchesRefExact) return true;
	if (!sameIdList(a.ids, b.ids)) return false;
	for (const id of a.diffFromRef) {
		if (!equal(a.byId.get(id), b.byId.get(id))) return false;
	}
	for (const id of b.diffFromRef) {
		if (!a.diffFromRef.has(id) && !equal(a.byId.get(id), b.byId.get(id))) return false;
	}
	return true;
}

function sameIndexedSnapshot(
	writerA: IndexedWriter,
	sideA: 'base' | 'local',
	writerB: IndexedWriter,
	sideB: 'base' | 'local'
): boolean {
	const prefsA = sideA === 'base' ? writerA.basePrefs : writerA.localPrefs;
	const prefsB = sideB === 'base' ? writerB.basePrefs : writerB.localPrefs;
	const prefsMatchRefA =
		sideA === 'base' ? writerA.basePrefsMatchesRef : writerA.localPrefsMatchesRef;
	const prefsMatchRefB =
		sideB === 'base' ? writerB.basePrefsMatchesRef : writerB.localPrefsMatchesRef;
	if (!(prefsMatchRefA && prefsMatchRefB) && !equal(prefsA, prefsB)) return false;

	const viewsA = sideA === 'base' ? writerA.baseView : writerA.localView;
	const viewsB = sideB === 'base' ? writerB.baseView : writerB.localView;
	for (const col of COLLECTION_KEYS) {
		if (!sameCollectionView(viewsA[col], viewsB[col])) return false;
	}
	return true;
}

function walkCausalLeafRelation(
	a0: unknown,
	a1: unknown,
	d0: unknown,
	d1: unknown,
	acc: {
		hasNonDeletionMutation: boolean;
		sharesMutatedLeaf: boolean;
		ancestorHoldsDependentPostImage: boolean;
	}
): void {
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
			for (const id of new Set([...mA0.keys(), ...mA1.keys(), ...mD0.keys(), ...mD1.keys()])) {
				walkCausalLeafRelation(mA0.get(id), mA1.get(id), mD0.get(id), mD1.get(id), acc);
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
			if (aChanged && a1 !== undefined) acc.hasNonDeletionMutation = true;
			if (aChanged && dChanged) acc.sharesMutatedLeaf = true;
			if (!aChanged && dChanged && d1 !== undefined && equal(a0, d1)) {
				acc.ancestorHoldsDependentPostImage = true;
			}
			return;
		}
		for (const name of new Set([
			...Object.keys(a0),
			...Object.keys(a1),
			...Object.keys(d0),
			...Object.keys(d1)
		])) {
			walkCausalLeafRelation(a0[name], a1[name], d0[name], d1[name], acc);
		}
		return;
	}
	if (aChanged && a1 !== undefined) acc.hasNonDeletionMutation = true;
	if (aChanged && dChanged) acc.sharesMutatedLeaf = true;
	if (!aChanged && dChanged && d1 !== undefined && equal(a0, d1)) {
		acc.ancestorHoldsDependentPostImage = true;
	}
}

function analyzeCausalRelation(
	ancestorBase: AppState,
	ancestorLocal: AppState,
	dependentBase: AppState,
	dependentLocal: AppState
) {
	const acc = {
		hasNonDeletionMutation: false,
		sharesMutatedLeaf: false,
		ancestorHoldsDependentPostImage: false
	};
	walkCausalLeafRelation(ancestorBase, ancestorLocal, dependentBase, dependentLocal, acc);
	return acc;
}

function indexedCausallyIncludesDelta(ancestor: IndexedWriter, dependent: IndexedWriter): boolean {
	for (const prefKey of ancestor.changedPrefKeys) {
		if (
			!includesDeltaNode(
				ancestor.basePrefs[prefKey],
				ancestor.localPrefs[prefKey],
				dependent.basePrefs[prefKey]
			)
		) {
			return false;
		}
	}
	for (const col of COLLECTION_KEYS) {
		for (const id of ancestor.changedIds[col]) {
			if (
				!includesDeltaNode(
					ancestor.baseView[col].byId.get(id),
					ancestor.localView[col].byId.get(id),
					dependent.baseView[col].byId.get(id)
				)
			) {
				return false;
			}
		}
	}
	return true;
}

function indexedAnalyzeCausalRelation(ancestor: IndexedWriter, dependent: IndexedWriter) {
	const acc = {
		hasNonDeletionMutation: false,
		sharesMutatedLeaf: false,
		ancestorHoldsDependentPostImage: false
	};
	if (ancestor.changedPrefKeys.size > 0 || dependent.changedPrefKeys.size > 0) {
		for (const prefKey of new Set([...ancestor.changedPrefKeys, ...dependent.changedPrefKeys])) {
			walkCausalLeafRelation(
				ancestor.basePrefs[prefKey],
				ancestor.localPrefs[prefKey],
				dependent.basePrefs[prefKey],
				dependent.localPrefs[prefKey],
				acc
			);
		}
	}
	for (const col of COLLECTION_KEYS) {
		if (ancestor.changedIds[col].size === 0 && dependent.changedIds[col].size === 0) continue;
		for (const id of new Set([...ancestor.changedIds[col], ...dependent.changedIds[col]])) {
			walkCausalLeafRelation(
				ancestor.baseView[col].byId.get(id),
				ancestor.localView[col].byId.get(id),
				dependent.baseView[col].byId.get(id),
				dependent.localView[col].byId.get(id),
				acc
			);
		}
	}
	return acc;
}

function orderPendingJournalRecordsInternal(
	stableOrder: PendingJournalRecord[],
	preIndexed?: IndexedJournal | null
): PendingJournalRecord[] {
	if (stableOrder.length <= 1) return stableOrder;
	const createdAtOf = (record: PendingJournalRecord): number =>
		record.pending.createdAt ?? record.pending.updatedAt;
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

	const byTimestamp = new Map<number, PendingJournalRecord[]>();
	let hasSameTimestampGroup = false;
	for (const record of stableOrder) {
		const ts = createdAtOf(record);
		let group = byTimestamp.get(ts);
		if (!group) {
			group = [];
			byTimestamp.set(ts, group);
		} else {
			hasSameTimestampGroup = true;
		}
		group.push(record);
	}

	if (hasSameTimestampGroup) {
		const indexed = preIndexed !== undefined ? preIndexed : indexJournalWriters(stableOrder);
		const tier3Edges: Array<[string, string]> = [];
		const tier4Edges: Array<[string, string]> = [];

		if (indexed) {
			for (const groupRecords of byTimestamp.values()) {
				if (groupRecords.length < 2) continue;
				const groupWriters = groupRecords
					.map((record) => indexed.byWriterId.get(record.writerId)!)
					.filter((writer) => writer.hasChanges);
				if (groupWriters.length < 2) continue;

				const byBaseDiffKey = new Map<string, IndexedWriter[]>();
				const nonExactBaseOrderWriters: IndexedWriter[] = [];
				const pushDiffWriter = (diffKey: string, writer: IndexedWriter) => {
					let list = byBaseDiffKey.get(diffKey);
					if (!list) {
						list = [];
						byBaseDiffKey.set(diffKey, list);
					}
					list.push(writer);
				};
				for (const writer of groupWriters) {
					let hasOrderDiffOnly = false;
					for (const col of COLLECTION_KEYS) {
						for (const id of writer.baseView[col].diffFromRef) {
							pushDiffWriter(`c:${col}:${id}`, writer);
						}
						if (
							!writer.baseView[col].matchesRefExact &&
							writer.baseView[col].diffFromRef.size === 0
						) {
							hasOrderDiffOnly = true;
						}
					}
					for (const prefKey of writer.baseDiffPrefKeys) {
						pushDiffWriter(`p:${prefKey}`, writer);
					}
					if (!writer.basePrefsMatchesRef && writer.baseDiffPrefKeys.size === 0) {
						hasOrderDiffOnly = true;
					}
					if (hasOrderDiffOnly) nonExactBaseOrderWriters.push(writer);
				}

				const findWitnessCandidates = (ancestor: IndexedWriter): IndexedWriter[] => {
					for (const col of COLLECTION_KEYS) {
						for (const id of ancestor.changedIds[col]) {
							if (!ancestor.baseView[col].diffFromRef.has(id)) {
								return byBaseDiffKey.get(`c:${col}:${id}`) ?? [];
							}
						}
					}
					if (ancestor.prefsChanged) {
						for (const prefKey of ancestor.changedPrefKeys) {
							if (!ancestor.baseDiffPrefKeys.has(prefKey)) {
								return byBaseDiffKey.get(`p:${prefKey}`) ?? [];
							}
						}
					}
					if (
						!ancestor.prefsChanged &&
						COLLECTION_KEYS.every((col) => ancestor.changedIds[col].size === 0)
					) {
						const allBasesMatchRef = COLLECTION_KEYS.every(
							(col) => !ancestor.collectionChanged[col] || ancestor.baseView[col].matchesRefExact
						);
						if (allBasesMatchRef) return nonExactBaseOrderWriters;
					}
					return groupWriters;
				};

				// Tier 2: Same-timestamp exact full-snapshot handoffs (`ancestor.local === dependent.base`).
				for (const ancestor of groupWriters) {
					const candidates = findWitnessCandidates(ancestor);
					for (const dependent of candidates) {
						if (ancestor === dependent) continue;
						if (sameIndexedSnapshot(ancestor, 'local', dependent, 'base')) {
							addDependency(ancestor.writerId, dependent.writerId);
						}
					}
				}

				// Tiers 3 & 4: Same-timestamp causal inclusion when concurrent peers also contributed to
				// `dependent.base`.
				for (const ancestor of groupWriters) {
					const candidates = findWitnessCandidates(ancestor);
					for (const dependent of candidates) {
						if (ancestor === dependent) continue;
						if (!indexedCausallyIncludesDelta(ancestor, dependent)) continue;
						const relation = indexedAnalyzeCausalRelation(ancestor, dependent);
						if (relation.ancestorHoldsDependentPostImage) continue;
						if (relation.hasNonDeletionMutation) {
							tier3Edges.push([ancestor.writerId, dependent.writerId]);
						} else if (relation.sharesMutatedLeaf) {
							tier4Edges.push([ancestor.writerId, dependent.writerId]);
						}
					}
				}
			}
		} else {
			for (const groupRecords of byTimestamp.values()) {
				if (groupRecords.length < 2) continue;
				const changedRecords = groupRecords.filter(
					(record) => !equal(record.pending.base, record.pending.local)
				);
				for (const ancestor of changedRecords) {
					for (const dependent of changedRecords) {
						if (ancestor === dependent) continue;
						if (equal(ancestor.pending.local, dependent.pending.base)) {
							addDependency(ancestor.writerId, dependent.writerId);
						}
					}
				}
				for (const ancestor of changedRecords) {
					for (const dependent of changedRecords) {
						if (ancestor === dependent) continue;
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
					}
				}
			}
		}

		for (const [ancestorId, dependentId] of tier3Edges) addDependency(ancestorId, dependentId);
		for (const [ancestorId, dependentId] of tier4Edges) addDependency(ancestorId, dependentId);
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

/** Order journal snapshots by folded lineage, creation timestamp, and same-timestamp causal inclusion. */
export function orderPendingJournalRecords(
	records: PendingJournalRecord[]
): PendingJournalRecord[] {
	const createdAtOf = (record: PendingJournalRecord): number =>
		record.pending.createdAt ?? record.pending.updatedAt;
	const stableOrder = [...records].sort(
		(a, b) => createdAtOf(a) - createdAtOf(b) || a.writerId.localeCompare(b.writerId)
	);
	return orderPendingJournalRecordsInternal(stableOrder);
}

function composeDeltaPair(
	firstBase: AppState,
	firstLocal: AppState,
	secondBase: AppState,
	secondLocal: AppState,
	prefer?: 'local' | 'remote',
	localsDifferOverride?: boolean
): { base: AppState; local: AppState; conflicts: DetailedConflict[] } {
	const conflicts: DetailedConflict[] = [];
	const localsDiffer = localsDifferOverride ?? !equal(firstLocal, secondLocal);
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
			localsDiffer;
		if (equal(l1, l2) && !concurrentPantryQuantity) {
			return { base: b1, local: l1 };
		}
		return chooseConflict(path, segments, b1, l1, b2, l2);
	};

	const composed = compose(firstBase, firstLocal, secondBase, secondLocal, 'kitchen', []);
	const base = cloneJsonValue(composed.base) as AppState;
	const local = cloneJsonValue(composed.local) as AppState;
	reconcileOrphanedMeals(local, secondLocal, firstLocal, conflicts, prefer);
	return { base, local, conflicts };
}

function composePendingKitchenJournalDetailed(
	records: PendingJournalRecord[],
	prefer?: 'local' | 'remote',
	options?: { alreadyUnfolded?: boolean; cloneUntouched?: boolean }
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: DetailedConflict[];
} | null {
	const unfolded = options?.alreadyUnfolded ? records : filterUnfoldedJournalRecords(records);
	if (!unfolded.length) return null;
	const cloneUntouched = options?.cloneUntouched ?? true;
	if (unfolded.length === 1) {
		return {
			ordered: unfolded,
			base: cloneUntouched ? cloneJsonValue(unfolded[0].pending.base) : unfolded[0].pending.base,
			local: cloneUntouched ? cloneJsonValue(unfolded[0].pending.local) : unfolded[0].pending.local,
			conflicts: []
		};
	}

	const createdAtOf = (record: PendingJournalRecord): number =>
		record.pending.createdAt ?? record.pending.updatedAt;
	const stableOrder = [...unfolded].sort(
		(a, b) => createdAtOf(a) - createdAtOf(b) || a.writerId.localeCompare(b.writerId)
	);
	const indexed = indexJournalWriters(stableOrder);
	const ordered = orderPendingJournalRecordsInternal(stableOrder, indexed);
	const rawConflicts: DetailedConflict[] = [];

	if (indexed) {
		const orderedWriters = ordered.map((record) => indexed.byWriterId.get(record.writerId)!);
		const touchedIds: Record<CollectionKey, Set<string>> = {
			pantry: new Set(),
			recipes: new Set(),
			meals: new Set(),
			shopping: new Set()
		};
		for (const writer of orderedWriters) {
			for (const col of COLLECTION_KEYS) {
				for (const id of writer.baseView[col].diffFromRef) touchedIds[col].add(id);
				for (const id of writer.localView[col].diffFromRef) touchedIds[col].add(id);
			}
		}
		for (const meal of indexed.refState.meals) {
			if (!indexed.refById.recipes.has(meal.recipeId) || touchedIds.recipes.has(meal.recipeId)) {
				touchedIds.meals.add(meal.id);
			}
		}
		if (touchedIds.meals.size > 0) {
			for (const mealId of touchedIds.meals) {
				const refMeal = indexed.refById.meals.get(mealId);
				if (refMeal && typeof refMeal.recipeId === 'string')
					touchedIds.recipes.add(refMeal.recipeId);
				for (const writer of orderedWriters) {
					const bMeal = writer.baseView.meals.byId.get(mealId);
					if (bMeal && typeof bMeal.recipeId === 'string') touchedIds.recipes.add(bMeal.recipeId);
					const lMeal = writer.localView.meals.byId.get(mealId);
					if (lMeal && typeof lMeal.recipeId === 'string') touchedIds.recipes.add(lMeal.recipeId);
				}
			}
			for (const meal of indexed.refState.meals) {
				if (touchedIds.recipes.has(meal.recipeId)) {
					touchedIds.meals.add(meal.id);
				}
			}
		}

		const colNeedsOrderMerge: Record<CollectionKey, boolean> = {
			pantry:
				touchedIds.pantry.size > 0 ||
				orderedWriters.some(
					(w) => !w.baseView.pantry.matchesRefExact || !w.localView.pantry.matchesRefExact
				),
			recipes:
				touchedIds.recipes.size > 0 ||
				orderedWriters.some(
					(w) => !w.baseView.recipes.matchesRefExact || !w.localView.recipes.matchesRefExact
				),
			meals:
				touchedIds.meals.size > 0 ||
				orderedWriters.some(
					(w) => !w.baseView.meals.matchesRefExact || !w.localView.meals.matchesRefExact
				),
			shopping:
				touchedIds.shopping.size > 0 ||
				orderedWriters.some(
					(w) => !w.baseView.shopping.matchesRefExact || !w.localView.shopping.matchesRefExact
				)
		};

		const buildMiniSlice = (
			writer: IndexedWriter,
			side: 'base' | 'local'
		): { mini: AppState; ids: Record<CollectionKey, string[]> } => {
			const views = side === 'base' ? writer.baseView : writer.localView;
			const fullPrefs =
				side === 'base'
					? writer.record.pending.base.preferences
					: writer.record.pending.local.preferences;
			const miniCollections = {} as Record<CollectionKey, Array<Record<string, unknown>>>;
			const ids = {} as Record<CollectionKey, string[]>;
			for (const col of COLLECTION_KEYS) {
				const view = views[col];
				ids[col] = view.ids;
				const arr: Array<Record<string, unknown>> = [];
				if (touchedIds[col].size > 0) {
					for (const id of view.ids) {
						if (touchedIds[col].has(id)) {
							arr.push(view.byId.get(id)!);
						}
					}
				}
				miniCollections[col] = arr;
			}
			return {
				mini: {
					pantry: miniCollections.pantry as unknown as AppState['pantry'],
					recipes: miniCollections.recipes as unknown as AppState['recipes'],
					meals: miniCollections.meals as unknown as AppState['meals'],
					shopping: miniCollections.shopping as unknown as AppState['shopping'],
					preferences: cloneJsonValue(fullPrefs)
				},
				ids
			};
		};

		const statesDifferWithIds = (
			a: { mini: AppState; ids: Record<CollectionKey, string[]> },
			b: { mini: AppState; ids: Record<CollectionKey, string[]> }
		): boolean => {
			if (!equal(a.mini, b.mini)) return true;
			for (const col of COLLECTION_KEYS) {
				if (colNeedsOrderMerge[col] && !sameIdList(a.ids[col], b.ids[col])) return true;
			}
			return false;
		};

		let curBase = buildMiniSlice(orderedWriters[0], 'base');
		let curLocal = buildMiniSlice(orderedWriters[0], 'local');

		for (let index = 1; index < orderedWriters.length; index += 1) {
			const writer = orderedWriters[index];
			const recBase = buildMiniSlice(writer, 'base');
			const recLocal = buildMiniSlice(writer, 'local');
			const localsDiffer = statesDifferWithIds(curLocal, recLocal);
			const step = composeDeltaPair(
				curBase.mini,
				curLocal.mini,
				recBase.mini,
				recLocal.mini,
				prefer,
				localsDiffer
			);
			const nextBaseIds = {} as Record<CollectionKey, string[]>;
			const nextLocalIds = {} as Record<CollectionKey, string[]>;
			for (const col of COLLECTION_KEYS) {
				if (!colNeedsOrderMerge[col]) {
					nextBaseIds[col] = indexed.refIds[col];
					nextLocalIds[col] = indexed.refIds[col];
					continue;
				}
				const stepBaseTouched = new Set(
					(step.base[col] as unknown as Array<{ id: string }>).map((item) => item.id)
				);
				const stepLocalTouched = new Set(
					(step.local[col] as unknown as Array<{ id: string }>).map((item) => item.id)
				);
				const seenBase = new Set<string>();
				const baseColIds: string[] = [];
				for (const list of [
					curBase.ids[col],
					recBase.ids[col],
					curLocal.ids[col],
					recLocal.ids[col]
				]) {
					for (const id of list) {
						if (seenBase.has(id)) continue;
						seenBase.add(id);
						if (!touchedIds[col].has(id) || stepBaseTouched.has(id)) {
							baseColIds.push(id);
						}
					}
				}
				nextBaseIds[col] = baseColIds;

				const reappendedRecipeIds = new Set<string>();
				if (col === 'recipes' && step.conflicts.length) {
					for (const c of step.conflicts) {
						const orphanRecipeId = c.orphanedMeal?.recipeId;
						if (orphanRecipeId && stepLocalTouched.has(orphanRecipeId)) {
							reappendedRecipeIds.add(orphanRecipeId);
						}
					}
				}
				const seenLocal = new Set<string>();
				const localColIds: string[] = [];
				for (const list of [
					curLocal.ids[col],
					recLocal.ids[col],
					curBase.ids[col],
					recBase.ids[col]
				]) {
					for (const id of list) {
						if (seenLocal.has(id)) continue;
						seenLocal.add(id);
						if (!touchedIds[col].has(id)) {
							localColIds.push(id);
						} else if (stepLocalTouched.has(id) && !reappendedRecipeIds.has(id)) {
							localColIds.push(id);
						}
					}
				}
				if (reappendedRecipeIds.size > 0) {
					for (const item of step.local.recipes) {
						if (reappendedRecipeIds.has(item.id)) localColIds.push(item.id);
					}
				}
				nextLocalIds[col] = localColIds;
			}
			curBase = { mini: step.base, ids: nextBaseIds };
			curLocal = { mini: step.local, ids: nextLocalIds };
			rawConflicts.push(...step.conflicts);
		}

		const materializeFullState = (slice: {
			mini: AppState;
			ids: Record<CollectionKey, string[]>;
		}): AppState => {
			const built = {} as Record<CollectionKey, unknown[]>;
			for (const col of COLLECTION_KEYS) {
				if (!colNeedsOrderMerge[col]) {
					built[col] = cloneUntouched
						? cloneJsonValue(indexed.refState[col] as unknown[])
						: (indexed.refState[col] as unknown[]);
				} else {
					const tArr = slice.mini[col] as unknown as Array<Record<string, unknown>>;
					const tMap = new Map<string, Record<string, unknown>>();
					for (const item of tArr) tMap.set(item.id as string, item);
					const rMap = indexed.refById[col];
					const colIds = slice.ids[col];
					const items = new Array(colIds.length);
					for (let idx = 0; idx < colIds.length; idx += 1) {
						const id = colIds[idx];
						const touchedItem = tMap.get(id);
						if (touchedItem !== undefined) {
							items[idx] = touchedItem;
						} else {
							const refItem = rMap.get(id)!;
							items[idx] = cloneUntouched ? cloneJsonValue(refItem) : refItem;
						}
					}
					built[col] = items;
				}
			}
			return {
				pantry: built.pantry as AppState['pantry'],
				recipes: built.recipes as AppState['recipes'],
				meals: built.meals as AppState['meals'],
				shopping: built.shopping as AppState['shopping'],
				preferences: slice.mini.preferences
			};
		};

		return {
			ordered,
			base: materializeFullState(curBase),
			local: materializeFullState(curLocal),
			conflicts: rawConflicts
		};
	}

	let effectiveBase = cloneJsonValue(ordered[0].pending.base);
	let effectiveLocal = cloneJsonValue(ordered[0].pending.local);
	for (let index = 1; index < ordered.length; index += 1) {
		const record = ordered[index];
		const step = composeDeltaPair(
			effectiveBase,
			effectiveLocal,
			record.pending.base,
			record.pending.local,
			prefer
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
	prefer?: 'local' | 'remote'
): {
	ordered: PendingJournalRecord[];
	base: AppState;
	local: AppState;
	conflicts: SyncConflict[];
} | null {
	const composed = composePendingKitchenJournalDetailed(records, prefer, { cloneUntouched: true });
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
	const unfolded = filterUnfoldedJournalRecords(records);
	if (!unfolded.length) return { state: cloneJsonValue(remote), conflicts: [] };
	if (unfolded.length === 1) {
		return mergeKitchenStates(unfolded[0].pending.base, unfolded[0].pending.local, remote, prefer);
	}
	const composed = composePendingKitchenJournalDetailed(unfolded, 'local', {
		alreadyUnfolded: true,
		cloneUntouched: false
	});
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
			localConflicts.some((existing) => segmentsStartWith(existing.segments, candidate.segments))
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
	const state = cloneJsonValue(remoteMerged.state);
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
			const localPreview = cloneJsonValue(composedLocal);
			const localMeals = ordered.flatMap((record) => record.pending.local.meals);
			const plannedMeal = localMeals.find((item) => item.id === mealId);
			if (plannedMeal && !localPreview.meals.some((item) => item.id === mealId)) {
				localPreview.meals.push(cloneJsonValue(plannedMeal));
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
					state.meals.push(cloneJsonValue(plannedMeal));
				}
				const candidates = [
					...ordered.flatMap((record) => record.pending.local.recipes),
					...remote.recipes
				];
				const recipe = candidates.find((item) => item.id === recipeId);
				if (recipe && !state.recipes.some((item) => item.id === recipeId)) {
					state.recipes.push(cloneJsonValue(recipe));
				}
			}
		} else {
			combined.push({
				...localConflict,
				local: getAtSegments(composedLocal, localConflict.segments),
				remote: getAtSegments(remote, localConflict.segments)
			});
			if (prefer !== 'local') {
				restoreFromRemote(state, remote, localConflict.segments);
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

/** Reconcile every account-scoped writer delta against current server state before the write. */
export async function syncPendingKitchenJournal(
	records: PendingJournalRecord[],
	transport: KitchenTransport,
	prefer?: 'local' | 'remote',
	reviewedEtag?: string | null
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
		if (typeof expectedEtag !== 'string' || remote.etag !== expectedEtag) {
			const recomputed = mergePendingKitchenJournal(records, remote.state);
			return {
				state: recomputed.state,
				etag: remote.etag,
				conflicts: recomputed.conflicts,
				saved: false,
				staleEtag: true,
				remoteState: cloneJsonValue(remote.state)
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
				remoteState: cloneJsonValue(latest.state)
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
				remoteState: cloneJsonValue(remote.state)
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

import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { isKitchenState, isKitchenStateShape } from '#lib/state-schema.ts';
import type { AppState, Ingredient, User } from '#lib/types.ts';

export { isKitchenState, isKitchenStateShape };

export type SyncConflict = { path: string; local: unknown; remote: unknown };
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
		pending
	});
}

function parsePendingSlot(
	storage: StorageLike,
	storageKey: string,
	raw: string,
	user: User
): PendingKitchen | null {
	const cached = readCachedSlot(storage, storageKey, raw, user);
	if (cached) return cached;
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
			typeof (value as PendingKitchen).writeId !== 'string')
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

function isState(value: unknown): value is AppState {
	return isKitchenState(value);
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
		rememberValidatedSlot(storage, storageKey, raw, structuredClone(pending));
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
		rememberValidatedSlot(storage, storageKey, raw, structuredClone(pending));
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
	records: PendingJournalRecord[]
): void {
	for (const record of records) {
		for (const captured of record.keys) {
			const raw = storage.getItem(captured.key);
			if (raw === null) continue;
			let current: PendingKitchen | null = null;
			try {
				current = parsePendingSlot(storage, captured.key, raw, user);
			} catch {
				current = null;
			}
			if (current && sameJournalVersion(current, captured.pending)) {
				storage.removeItem(captured.key);
				validatedSlotCache.get(storage)?.delete(captured.key);
			}
		}
	}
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
	const objA = a as Record<string, unknown>;
	const objB = b as Record<string, unknown>;
	if (typeof objA.toJSON === 'function' || typeof objB.toJSON === 'function') {
		return JSON.stringify(a) === JSON.stringify(b);
	}
	const keysA = Object.keys(objA);
	const keysB = Object.keys(objB);
	let i = 0;
	let j = 0;
	while (true) {
		let valA: unknown;
		while (i < keysA.length) {
			valA = objA[keysA[i]];
			if (!isOmittedPropertyValue(valA)) break;
			i += 1;
		}
		let valB: unknown;
		while (j < keysB.length) {
			valB = objB[keysB[j]];
			if (!isOmittedPropertyValue(valB)) break;
			j += 1;
		}
		if (i >= keysA.length || j >= keysB.length) {
			return i >= keysA.length && j >= keysB.length;
		}
		if (keysA[i] !== keysB[j]) return false;
		if (
			!equal(
				typeof valA === 'number' && !Number.isFinite(valA) ? null : valA,
				typeof valB === 'number' && !Number.isFinite(valB) ? null : valB
			)
		) {
			return false;
		}
		i += 1;
		j += 1;
	}
}

export function equalKitchenStates(a: unknown, b: unknown): boolean {
	return equal(a, b);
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
		else target[segment.key] = structuredClone(value);
		return;
	}
	if (!Array.isArray(target)) return;
	const index = target.findIndex((item) => object(item) && item.id === segment.id);
	if (value === undefined) {
		if (index !== -1) target.splice(index, 1);
	} else if (index !== -1) {
		target[index] = structuredClone(value);
	} else {
		target.push(structuredClone(value));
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
	return structuredClone(current);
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
			local: mine === undefined ? undefined : structuredClone(mine),
			remote: theirs === undefined ? undefined : structuredClone(theirs),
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
	const state = structuredClone(merge(base, local, remote, 'kitchen', [])) as AppState;
	// Deleting a recipe while someone plans it must never create an orphaned meal.
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	for (const meal of state.meals.filter((meal) => !recipeIds.has(meal.recipeId))) {
		conflicts.push({
			path: `kitchen.meals[${meal.id}].recipeId`,
			local: describeMealRecipe(local, meal.id, meal.recipeId),
			remote: describeMealRecipe(remote, meal.id, meal.recipeId),
			segments: [
				{ kind: 'prop', key: 'meals' },
				{ kind: 'id', id: meal.id },
				{ kind: 'prop', key: 'recipeId' }
			],
			orphanedMeal: { mealId: meal.id, recipeId: meal.recipeId }
		});
		{
			// Keep the complete proposed meal available for review and backup until a choice is made.
			const candidates = prefer
				? (prefer === 'local' ? local : remote).recipes
				: [...local.recipes, ...remote.recipes];
			const recipe = candidates.find((recipe) => recipe.id === meal.recipeId);
			if (recipe) {
				state.recipes.push(structuredClone(recipe));
				recipeIds.add(recipe.id);
			}
		}
	}
	state.meals = state.meals.filter((meal) => recipeIds.has(meal.recipeId));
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
	baseHasOrphanedMeal: boolean;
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

function indexJournalWriters(stableOrder: PendingJournalRecord[]): {
	refState: AppState;
	refById: Record<CollectionKey, Map<string, Record<string, unknown>>>;
	refIds: Record<CollectionKey, string[]>;
	writers: IndexedWriter[];
} | null {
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
		const baseHasOrphanedMeal = baseState.meals.some(
			(meal) => !baseView.recipes.byId.has(meal.recipeId)
		);

		return {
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
			hasChanges,
			baseHasOrphanedMeal
		};
	});

	return { refState, refById, refIds, writers };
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

function mergeNodeCleanlyMatchesTarget(
	old: unknown,
	mine: unknown,
	theirs: unknown,
	isPantryItem: boolean,
	isPantryQuantity: boolean,
	snapshotsDiffer: boolean
): boolean {
	if (
		isPantryQuantity &&
		snapshotsDiffer &&
		typeof old === 'number' &&
		typeof mine === 'number' &&
		typeof theirs === 'number' &&
		!equal(mine, old) &&
		!equal(theirs, old) &&
		equal(mine, theirs)
	) {
		return false;
	}
	const descendIntoEqualPantryItem =
		isPantryItem &&
		snapshotsDiffer &&
		equal(mine, theirs) &&
		hasEqualConcurrentPantryItemQuantityEdit(old, mine, theirs);
	if (descendIntoEqualPantryItem) return false;
	if (equal(mine, theirs)) return true;
	if (equal(mine, old)) return true;
	if (equal(theirs, old)) return false;
	if (mine === undefined || theirs === undefined) return false;
	if (object(mine) && object(theirs) && (old === undefined || object(old))) {
		const merged: Record<string, unknown> = {};
		for (const name of new Set([
			...Object.keys(old || {}),
			...Object.keys(mine),
			...Object.keys(theirs)
		])) {
			const childOld = (old as Record<string, unknown> | undefined)?.[name];
			const childMine = mine[name];
			const childTheirs = theirs[name];
			if (
				!mergeNodeCleanlyMatchesTarget(
					childOld,
					childMine,
					childTheirs,
					false,
					isPantryItem && name === 'quantity',
					snapshotsDiffer
				)
			) {
				return false;
			}
			if (childTheirs !== undefined) merged[name] = childTheirs;
		}
		return equal(merged, theirs);
	}
	if (Array.isArray(mine) && Array.isArray(theirs) && Array.isArray(old)) {
		const arrays = [old, mine, theirs];
		if (
			arrays.every((items) => items.every((item) => object(item) && typeof item.id === 'string')) &&
			arrays.every((items) => new Set(items.map((item) => item.id)).size === items.length)
		) {
			const [before, left, right] = arrays.map(
				(items) => new Map(items.map((item) => [item.id as string, item]))
			);
			const result: unknown[] = [];
			for (const id of new Set([...right.keys(), ...left.keys(), ...before.keys()])) {
				const bVal = before.get(id);
				const lVal = left.get(id);
				const rVal = right.get(id);
				if (!mergeNodeCleanlyMatchesTarget(bVal, lVal, rVal, false, false, snapshotsDiffer)) {
					return false;
				}
				if (rVal !== undefined) result.push(rVal);
			}
			return equal(result, theirs);
		}
	}
	return false;
}

function doesDependentIncludeAncestor(ancestor: IndexedWriter, dependent: IndexedWriter): boolean {
	if (!ancestor.hasChanges || dependent.baseHasOrphanedMeal) return false;
	const snapshotsDiffer = !sameIndexedSnapshot(ancestor, 'local', dependent, 'base');
	if (!snapshotsDiffer) return true;

	if (ancestor.prefsChanged) {
		if (
			!mergeNodeCleanlyMatchesTarget(
				ancestor.basePrefs,
				ancestor.localPrefs,
				dependent.basePrefs,
				false,
				false,
				true
			)
		) {
			return false;
		}
	}

	for (const col of COLLECTION_KEYS) {
		if (!ancestor.collectionChanged[col]) continue;
		const ancBase = ancestor.baseView[col];
		const ancLocal = ancestor.localView[col];
		const depBase = dependent.baseView[col];

		if (sameCollectionView(ancLocal, depBase)) {
			if (col === 'pantry') {
				for (const id of ancestor.changedIds.pantry) {
					if (
						hasEqualConcurrentPantryItemQuantityEdit(
							ancBase.byId.get(id),
							ancLocal.byId.get(id),
							depBase.byId.get(id)
						)
					) {
						return false;
					}
				}
			}
			continue;
		}
		if (sameCollectionView(depBase, ancBase)) {
			return false;
		}
		for (const id of ancestor.changedIds[col]) {
			if (
				!mergeNodeCleanlyMatchesTarget(
					ancBase.byId.get(id),
					ancLocal.byId.get(id),
					depBase.byId.get(id),
					col === 'pantry',
					false,
					true
				)
			) {
				return false;
			}
		}
	}
	return true;
}

function sameFullCollectionOrderAndTouched(
	idsA: string[],
	touchedMapA: Map<string, Record<string, unknown>>,
	idsB: string[],
	touchedMapB: Map<string, Record<string, unknown>>,
	touchedIds: Set<string>
): boolean {
	if (!sameIdList(idsA, idsB)) return false;
	for (const id of touchedIds) {
		if (!equal(touchedMapA.get(id), touchedMapB.get(id))) return false;
	}
	return true;
}

function mergeCollectionIdOrder(
	col: CollectionKey,
	oldIds: string[],
	oldTouchedMap: Map<string, Record<string, unknown>>,
	mineIds: string[],
	mineTouchedMap: Map<string, Record<string, unknown>>,
	theirsIds: string[],
	theirsTouchedMap: Map<string, Record<string, unknown>>,
	touchedIds: Set<string>,
	miniResultItems: Array<Record<string, unknown>>,
	miniConflicts: DetailedConflict[]
): { ids: string[]; touchedMap: Map<string, Record<string, unknown>> } {
	const nextTouchedMap = new Map<string, Record<string, unknown>>();
	for (const item of miniResultItems) {
		nextTouchedMap.set(item.id as string, item);
	}
	if (
		sameFullCollectionOrderAndTouched(
			mineIds,
			mineTouchedMap,
			theirsIds,
			theirsTouchedMap,
			touchedIds
		)
	) {
		return { ids: mineIds, touchedMap: nextTouchedMap };
	}
	const reappendedOrphanRecipeIds = new Set<string>();
	if (col === 'recipes' && miniConflicts.length) {
		for (const conflictItem of miniConflicts) {
			const orphanId = conflictItem.orphanedMeal?.recipeId;
			if (orphanId && nextTouchedMap.has(orphanId)) {
				reappendedOrphanRecipeIds.add(orphanId);
			}
		}
	}
	let candidateOrder: string[];
	if (
		sameFullCollectionOrderAndTouched(mineIds, mineTouchedMap, oldIds, oldTouchedMap, touchedIds)
	) {
		candidateOrder = theirsIds;
	} else if (
		sameFullCollectionOrderAndTouched(
			theirsIds,
			theirsTouchedMap,
			oldIds,
			oldTouchedMap,
			touchedIds
		)
	) {
		candidateOrder = mineIds;
	} else {
		candidateOrder = [...new Set([...theirsIds, ...mineIds, ...oldIds])];
	}
	const resultIds: string[] = [];
	for (const id of candidateOrder) {
		if (!touchedIds.has(id)) {
			resultIds.push(id);
		} else if (nextTouchedMap.has(id) && !reappendedOrphanRecipeIds.has(id)) {
			resultIds.push(id);
		}
	}
	if (reappendedOrphanRecipeIds.size > 0) {
		for (const item of miniResultItems) {
			const id = item.id as string;
			if (reappendedOrphanRecipeIds.has(id)) resultIds.push(id);
		}
	}
	return { ids: resultIds, touchedMap: nextTouchedMap };
}

/** Apply independent writer snapshots in creation order while retaining conflicts between them. */
export function mergePendingKitchenJournal(
	records: PendingJournalRecord[],
	remote: AppState,
	prefer?: 'local' | 'remote'
): { state: AppState; conflicts: SyncConflict[] } {
	if (!records.length) return { state: structuredClone(remote), conflicts: [] };
	if (records.length === 1) {
		return mergeKitchenStates(records[0].pending.base, records[0].pending.local, remote, prefer);
	}
	const stableOrder = [...records].sort(
		(a, b) =>
			(a.pending.createdAt ?? a.pending.updatedAt) - (b.pending.createdAt ?? b.pending.updatedAt) ||
			a.writerId.localeCompare(b.writerId)
	);

	const indexed = indexJournalWriters(stableOrder);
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

		for (const ancestor of indexed.writers) {
			if (!ancestor.hasChanges) continue;
			// Pick a distinguishing edit where ancestor.local differs from refState while ancestor.base
			// matched refState; any dependent writer MUST carry that diff in dependent.base.
			let witnessCandidates: Iterable<IndexedWriter> | null = null;
			for (const col of COLLECTION_KEYS) {
				for (const id of ancestor.changedIds[col]) {
					if (!ancestor.baseView[col].diffFromRef.has(id)) {
						witnessCandidates = byBaseDiffKey.get(`c:${col}:${id}`) ?? [];
						break;
					}
				}
				if (witnessCandidates !== null) break;
			}
			if (witnessCandidates === null && ancestor.prefsChanged) {
				for (const prefKey of ancestor.changedPrefKeys) {
					if (!ancestor.baseDiffPrefKeys.has(prefKey)) {
						witnessCandidates = byBaseDiffKey.get(`p:${prefKey}`) ?? [];
						break;
					}
				}
			}
			if (
				witnessCandidates === null &&
				!ancestor.prefsChanged &&
				COLLECTION_KEYS.every((col) => ancestor.changedIds[col].size === 0)
			) {
				// Pure collection reorder from refState: only writers with non-ref base order can match.
				const allBasesMatchRef = COLLECTION_KEYS.every(
					(col) => !ancestor.collectionChanged[col] || ancestor.baseView[col].matchesRefExact
				);
				if (allBasesMatchRef) witnessCandidates = nonExactBaseOrderWriters;
			}
			const candidates = witnessCandidates ?? indexed.writers;
			for (const dependent of candidates) {
				if (ancestor === dependent) continue;
				if (doesDependentIncludeAncestor(ancestor, dependent)) {
					dependencies.get(dependent.writerId)?.add(ancestor.writerId);
				}
			}
		}
	} else {
		for (const ancestor of stableOrder) {
			if (equal(ancestor.pending.base, ancestor.pending.local)) continue;
			for (const dependent of stableOrder) {
				if (ancestor === dependent) continue;
				const probe = mergeKitchenStates(
					ancestor.pending.base,
					ancestor.pending.local,
					dependent.pending.base
				);
				if (!probe.conflicts.length && equal(probe.state, dependent.pending.base)) {
					dependencies.get(dependent.writerId)?.add(ancestor.writerId);
				}
			}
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

	let composedBase: AppState;
	let composedLocal: AppState;
	const rawLocalConflicts: DetailedConflict[] = [];

	if (indexed) {
		const byWriterId = new Map(indexed.writers.map((w) => [w.writerId, w]));
		const orderedWriters = ordered.map((record) => byWriterId.get(record.writerId)!);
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
		if (touchedIds.recipes.size > 0) {
			for (const meal of indexed.refState.meals) {
				if (touchedIds.recipes.has(meal.recipeId)) {
					touchedIds.meals.add(meal.id);
				}
			}
		}
		if (touchedIds.meals.size > 0) {
			for (const mealId of touchedIds.meals) {
				for (const writer of orderedWriters) {
					const bMeal = writer.baseView.meals.byId.get(mealId);
					if (bMeal && typeof bMeal.recipeId === 'string') touchedIds.recipes.add(bMeal.recipeId);
					const lMeal = writer.localView.meals.byId.get(mealId);
					if (lMeal && typeof lMeal.recipeId === 'string') touchedIds.recipes.add(lMeal.recipeId);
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
		): {
			mini: AppState;
			ids: Record<CollectionKey, string[]>;
			touchedMap: Record<CollectionKey, Map<string, Record<string, unknown>>>;
		} => {
			const views = side === 'base' ? writer.baseView : writer.localView;
			const fullPrefs =
				side === 'base'
					? writer.record.pending.base.preferences
					: writer.record.pending.local.preferences;
			const miniCollections = {} as Record<CollectionKey, Array<Record<string, unknown>>>;
			const ids = {} as Record<CollectionKey, string[]>;
			const touchedMap = {} as Record<CollectionKey, Map<string, Record<string, unknown>>>;
			for (const col of COLLECTION_KEYS) {
				const view = views[col];
				ids[col] = view.ids;
				const map = new Map<string, Record<string, unknown>>();
				const arr: Array<Record<string, unknown>> = [];
				if (touchedIds[col].size > 0) {
					for (const id of view.ids) {
						if (touchedIds[col].has(id)) {
							const item = view.byId.get(id)!;
							arr.push(item);
							map.set(id, item);
						}
					}
				}
				miniCollections[col] = arr;
				touchedMap[col] = map;
			}
			return {
				mini: {
					pantry: miniCollections.pantry as unknown as AppState['pantry'],
					recipes: miniCollections.recipes as unknown as AppState['recipes'],
					meals: miniCollections.meals as unknown as AppState['meals'],
					shopping: miniCollections.shopping as unknown as AppState['shopping'],
					preferences: structuredClone(fullPrefs)
				},
				ids,
				touchedMap
			};
		};

		let curBase = buildMiniSlice(orderedWriters[0], 'base');
		let curLocal = buildMiniSlice(orderedWriters[0], 'local');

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

		const applyMiniMerge = (
			oldSlice: {
				mini: AppState;
				ids: Record<CollectionKey, string[]>;
				touchedMap: Record<CollectionKey, Map<string, Record<string, unknown>>>;
			},
			mineSlice: {
				mini: AppState;
				ids: Record<CollectionKey, string[]>;
				touchedMap: Record<CollectionKey, Map<string, Record<string, unknown>>>;
			},
			theirsSlice: {
				mini: AppState;
				ids: Record<CollectionKey, string[]>;
				touchedMap: Record<CollectionKey, Map<string, Record<string, unknown>>>;
			}
		) => {
			const differ = statesDifferWithIds(mineSlice, theirsSlice);
			const merged = mergeKitchenStatesDetailed(
				oldSlice.mini,
				mineSlice.mini,
				theirsSlice.mini,
				'local',
				differ
			);
			const nextIds = {} as Record<CollectionKey, string[]>;
			const nextTouchedMap = {} as Record<CollectionKey, Map<string, Record<string, unknown>>>;
			for (const col of COLLECTION_KEYS) {
				if (!colNeedsOrderMerge[col]) {
					nextIds[col] = indexed.refIds[col];
					nextTouchedMap[col] = oldSlice.touchedMap[col];
				} else {
					const orderedCol = mergeCollectionIdOrder(
						col,
						oldSlice.ids[col],
						oldSlice.touchedMap[col],
						mineSlice.ids[col],
						mineSlice.touchedMap[col],
						theirsSlice.ids[col],
						theirsSlice.touchedMap[col],
						touchedIds[col],
						merged.state[col] as unknown as Array<Record<string, unknown>>,
						merged.conflicts
					);
					nextIds[col] = orderedCol.ids;
					nextTouchedMap[col] = orderedCol.touchedMap;
				}
			}
			return {
				slice: {
					mini: merged.state,
					ids: nextIds,
					touchedMap: nextTouchedMap
				},
				conflicts: merged.conflicts
			};
		};

		for (let index = 1; index < orderedWriters.length; index += 1) {
			const writer = orderedWriters[index];
			const recBase = buildMiniSlice(writer, 'base');
			const recLocal = buildMiniSlice(writer, 'local');
			const rebasedBase = applyMiniMerge(curLocal, curBase, recBase).slice;
			const rebasedLocal = applyMiniMerge(curBase, curLocal, recBase).slice;
			const step = applyMiniMerge(recBase, recLocal, rebasedLocal);
			curBase = rebasedBase;
			curLocal = step.slice;
			rawLocalConflicts.push(...step.conflicts);
		}

		const materializeFullState = (slice: {
			mini: AppState;
			ids: Record<CollectionKey, string[]>;
			touchedMap: Record<CollectionKey, Map<string, Record<string, unknown>>>;
		}): AppState => {
			const built = {} as Record<CollectionKey, unknown[]>;
			for (const col of COLLECTION_KEYS) {
				if (!colNeedsOrderMerge[col]) {
					built[col] = indexed.refState[col] as unknown[];
				} else {
					const tMap = slice.touchedMap[col];
					const rMap = indexed.refById[col];
					const colIds = slice.ids[col];
					const items = new Array(colIds.length);
					for (let idx = 0; idx < colIds.length; idx += 1) {
						const id = colIds[idx];
						items[idx] = tMap.get(id) ?? rMap.get(id)!;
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

		composedBase = materializeFullState(curBase);
		composedLocal = materializeFullState(curLocal);
	} else {
		composedBase = structuredClone(ordered[0].pending.base);
		composedLocal = structuredClone(ordered[0].pending.local);
		for (let index = 1; index < ordered.length; index += 1) {
			const record = ordered[index];
			const rebasedBase = mergeKitchenStates(
				composedLocal,
				composedBase,
				record.pending.base,
				'local'
			).state;
			const rebasedLocal = mergeKitchenStates(
				composedBase,
				composedLocal,
				record.pending.base,
				'local'
			).state;
			const step = mergeKitchenStatesDetailed(
				record.pending.base,
				record.pending.local,
				rebasedLocal,
				'local'
			);
			composedBase = rebasedBase;
			composedLocal = step.state;
			rawLocalConflicts.push(...step.conflicts);
		}
	}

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
	const state = structuredClone(remoteMerged.state);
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
			const localPreview = structuredClone(composedLocal);
			const localMeals = ordered.flatMap((record) => record.pending.local.meals);
			const plannedMeal = localMeals.find((item) => item.id === mealId);
			if (plannedMeal && !localPreview.meals.some((item) => item.id === mealId)) {
				localPreview.meals.push(structuredClone(plannedMeal));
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
					state.meals.push(structuredClone(plannedMeal));
				}
				const candidates = [
					...ordered.flatMap((record) => record.pending.local.recipes),
					...remote.recipes
				];
				const recipe = candidates.find((item) => item.id === recipeId);
				if (recipe && !state.recipes.some((item) => item.id === recipeId)) {
					state.recipes.push(structuredClone(recipe));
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
				remoteState: structuredClone(remote.state)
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
				remoteState: structuredClone(latest.state)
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
				remoteState: structuredClone(remote.state)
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

import { createNewUserState, createUnhydratedState } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { isKitchenValidationSpied, validatedImmutableRecipes } from '#lib/state-schema.ts';
import type { AppState, User } from '#lib/types.ts';
import {
	captureJournalWriterRefs,
	causallyIncludesDelta,
	clearDetachedHouseholdRecovery,
	clearPendingJournalRecords,
	cloneKitchenStateForSync,
	cloneKitchenValue,
	cloneRecordForSync,
	composePendingKitchenJournalForSync,
	COVER_UPLOAD_QUEUE_PREFIX,
	coverUploadQueueStorageKey,
	type CoverUploadQueue,
	createPendingSlotCache,
	derivePostHandoffBase,
	detachHouseholdStorage,
	detachOtherHouseholdsForUser,
	type DetachedHouseholdRecovery,
	enqueueCoverUploadIds,
	filterUnfoldedJournalRecords,
	type FoldedJournalRef,
	isKitchenState,
	isKitchenStateShape,
	isRecordFoldedInto,
	isStructuredCloneSpied,
	jsonEqual,
	listAllQueuedCoverIds,
	markImmutableNormalizedState,
	MAX_PENDING_JOURNAL_ENTRIES,
	matchesReviewedJournalWriters,
	mergeKitchenStatesForSync,
	mergePendingKitchenJournalForSync,
	orderPendingJournalRecords,
	pruneUnreferencedCoverUploadQueue,
	purgeHouseholdStorage,
	readCoverUploadQueue,
	readDetachedHouseholdRecovery,
	restoreDetachedHouseholdRecovery,
	peekValidatedPendingSlot,
	type PendingSlotCache,
	readPendingJournalForSync,
	readQuarantinedJournal,
	recordCoverUploadFailure,
	removeCoverUploadIds,
	repairLegacyKitchenState,
	shareStateRefsAgainst,
	sharesMutatedTarget,
	syncPendingKitchenJournal,
	type KitchenTransport,
	type PendingJournalRecord,
	type PendingKitchen,
	type QuarantinedJournalEntry,
	type SyncConflict,
	writeCoverUploadQueue,
	writePending,
	writePendingJournal,
	writePendingJournalOwned,
	writePendingOwned
} from '#lib/offline-sync.ts';

export {
	COVER_UPLOAD_QUEUE_PREFIX,
	clearDetachedHouseholdRecovery,
	coverUploadQueueStorageKey,
	detachHouseholdStorage,
	detachOtherHouseholdsForUser,
	enqueueCoverUploadIds,
	listAllQueuedCoverIds,
	pruneUnreferencedCoverUploadQueue,
	purgeHouseholdStorage,
	readCoverUploadQueue,
	readDetachedHouseholdRecovery,
	recordCoverUploadFailure,
	removeCoverUploadIds,
	writeCoverUploadQueue,
	type CoverUploadQueue,
	restoreDetachedHouseholdRecovery,
	type DetachedHouseholdRecovery
};
type StorageLike = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
	key?(index: number): string | null;
	readonly length?: number;
};
type SessionStorageLike = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
};
export type StageOptions = {
	/** True only when echoing a state just pushed by `setState` from a reactive UI effect. */
	echo?: boolean;
};
export type RefreshLeaseOptions = {
	reconcileDurable?: boolean;
};
export type RevalidateOptions = {
	force?: boolean;
	canReplaceState?: () => boolean;
};
export type RevalidateResult = {
	checked: boolean;
	updated: boolean;
	deferred: boolean;
};
export type SyncStatus = {
	ready: boolean;
	pending: boolean;
	syncing: boolean;
	conflicts: SyncConflict[];
	reviewedEtag: string | null;
	error: string;
};
export type KitchenBackupPayload =
	| AppState
	| {
			pending?: AppState;
			quarantined: QuarantinedJournalEntry[];
			detachedHouseholds?: DetachedHouseholdRecovery[];
	  };
export const MAX_SYNC_CONTINUATIONS = 3;
export const DEFAULT_WRITER_LEASE_TTL_MS = 120_000;
export const DEFAULT_REVALIDATE_COOLDOWN_MS = 15_000;

type ConfirmedKitchen = {
	userId: string;
	householdId: string;
	state: AppState;
	rawState?: AppState;
	etag: string;
	updatedAt: number;
};
type CachedConfirmedSlot = {
	raw: string;
	userId: string;
	householdId: string;
	confirmed: ConfirmedKitchen;
};
type Identity = { userId: string; householdId: string };
type MemoryRecord = { record: PendingJournalRecord; durable: boolean };
type MemoryDetachedRecord = { entry: DetachedHouseholdRecovery; durable: boolean };
type LoadedJournal = {
	records: PendingJournalRecord[];
	durable: boolean;
	blocked: boolean;
	error: string;
};
type WriterLease = {
	ownerId: string;
	updatedAt: number;
	expiresAt: number;
};
type VerifiedStorageSnapshot = {
	journalKeys: Map<string, string>;
	legacyRaw: string | null;
	confirmedRaw: string | null;
	lineageRaw: string | null;
};
type OwnDurableTracker = {
	record: PendingJournalRecord;
	baselineEtag: string | null;
	baselineUpdatedAt: number;
	getStateAtStage: AppState | null;
};
type MemoizedAggregate = {
	records: ReadonlyArray<{ writerId: string; pending: PendingKitchen }>;
	seed: AppState;
	defaultState: AppState;
	localState: AppState;
	conflicts: SyncConflict[];
};
type EventTargetLike = {
	addEventListener: (type: string, listener: () => void) => void;
	removeEventListener: (type: string, listener: () => void) => void;
	visibilityState?: string;
};
type QueuedSyncPass = {
	prefer?: 'local' | 'remote';
	expectedEtag?: string | null;
	hasExplicitExpectedEtag: boolean;
	pinnedWriters?: FoldedJournalRef[] | null;
	hasPinnedWriters: boolean;
	promise: Promise<void>;
	resolve: () => void;
};
type DeferredRemoteState = {
	state: AppState;
	rawState: AppState;
	etag: string;
};
type InFlightRevalidate = {
	promise: Promise<RevalidateResult>;
	forceReplace: boolean;
	canReplaceState?: () => boolean;
};
type ActiveContext = {
	user: User;
	identity: Identity;
	key: string;
	generation: number;
	baseline: ConfirmedKitchen | null;
	provisionalBase: AppState | null;
	legacyReference: AppState | null;
	confirmed: boolean;
	loading: boolean;
	loadError: string;
	viewState: AppState | null;
	pending?: PendingKitchen | null;
	hasPendingRecords: boolean;
	viewEtag: string | null;
	lastCheckedAt: number | null;
	lastRevalidatedAt: number | null;
	deferredRemote: DeferredRemoteState | null;
	inFlightRevalidate: InFlightRevalidate | null;
	pendingDurable: boolean;
	blockedByStorage: boolean;
	syncing: boolean;
	queuedSync: QueuedSyncPass | null;
	captured: PendingJournalRecord[] | null;
	initializedOnline: boolean;
	conflicts: SyncConflict[];
	storageAlert: string;
	validationError: boolean;
	retiredRecords: PendingJournalRecord[];
	ownDurable: OwnDurableTracker | null;
	verifiedStorageSnapshot: VerifiedStorageSnapshot | null;
	reviewedEtag: string | null;
	reviewedState: AppState | null;
	reviewedStateConfirmed: boolean;
	reviewedWriters: FoldedJournalRef[] | null;
	memoizedAggregate: MemoizedAggregate | null;
	error: string;
};

export const DEFAULT_SYNC_COALESCE_MS = 250;
const scheduleMicrotask: (callback: () => void) => void =
	typeof queueMicrotask === 'function'
		? queueMicrotask
		: (callback) => {
				void Promise.resolve().then(callback);
			};

type CompactLineageEntry =
	| [writerId: string, writeId: string, status: 0 | 1]
	| [writerId: string, writeId: null, updatedAt: number, createdAt: number | null, status: 0 | 1];

const WRITER_STORAGE_KEY = 'flavorithm-writer-id:v1';
const WRITER_LEASE_PREFIX = 'flavorithm-writer-lease:v1:';
const MAX_SYNC_LINEAGE_ENTRIES = 256;
const MAX_SYNC_LINEAGE_BYTES = 24 * 1024;
const MAX_CONFIRMED_CACHE_ENTRIES = 32;
const writerLeaseKey = (id: string) => `${WRITER_LEASE_PREFIX}${encodeURIComponent(id)}`;
const STAGE_QUOTA_ALERT =
	'Offline changes could not be saved on this device. Sync online or back up your changes before closing this tab.';
const confirmedKey = (identity: Identity) =>
	`flavorithm-confirmed:v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.householdId)}`;
const legacyPendingKey = (identity: Identity) =>
	`flavorithm-pending:${identity.userId}:${identity.householdId}`;
const pendingJournalPrefix = (identity: Identity) =>
	`flavorithm-pending-journal:v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.householdId)}:`;
const syncLineageKey = (identity: Identity) =>
	`flavorithm-sync-lineage:v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.householdId)}`;
const identityKey = (identity: Identity) => `${identity.userId}\u0000${identity.householdId}`;
const clone = <T>(value: T): T => {
	try {
		return cloneKitchenValue(value);
	} catch {
		return JSON.parse(JSON.stringify(value)) as T;
	}
};
const equal = jsonEqual;

function cloneJournalRecord(record: PendingJournalRecord): PendingJournalRecord {
	if (isKitchenValidationSpied() || isStructuredCloneSpied()) {
		return clone(record);
	}
	const clonedPending: PendingKitchen = {
		...record.pending,
		...(record.pending.foldedFrom
			? { foldedFrom: record.pending.foldedFrom.map((ref) => ({ ...ref })) }
			: {})
	};
	return {
		writerId: record.writerId,
		pending: clonedPending,
		keys: record.keys.map((entry) => ({
			...entry,
			pending:
				entry.pending === record.pending
					? clonedPending
					: {
							...entry.pending,
							...(entry.pending.foldedFrom
								? { foldedFrom: entry.pending.foldedFrom.map((ref) => ({ ...ref })) }
								: {})
						}
		}))
	};
}
const enumerableStorage = (
	storage: StorageLike
): storage is StorageLike & Required<Pick<StorageLike, 'key' | 'length'>> =>
	typeof storage.length === 'number' && typeof storage.key === 'function';

function randomId(): string {
	return (
		globalThis.crypto?.randomUUID?.() ||
		`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
	);
}

function isSameIdentity(user: User | null | undefined, identity: Identity): user is User {
	return !!user && user.id === identity.userId && user.householdId === identity.householdId;
}

function sameVersion(a: PendingKitchen, b: PendingKitchen): boolean {
	if (a.writerId && b.writerId && a.writerId !== b.writerId) return false;
	if (a.writeId && b.writeId) return a.writeId === b.writeId;
	return (
		a.updatedAt === b.updatedAt &&
		a.createdAt === b.createdAt &&
		a.etag === b.etag &&
		equal(a.base, b.base) &&
		equal(a.local, b.local)
	);
}

function isCompactLineageEntry(value: unknown): value is CompactLineageEntry {
	if (!Array.isArray(value)) return false;
	if (value.length === 3) {
		return (
			typeof value[0] === 'string' &&
			value[0].length > 0 &&
			typeof value[1] === 'string' &&
			value[1].length > 0 &&
			(value[2] === 0 || value[2] === 1)
		);
	}
	if (value.length === 5) {
		return (
			typeof value[0] === 'string' &&
			value[0].length > 0 &&
			value[1] === null &&
			Number.isFinite(value[2]) &&
			(value[3] === null || Number.isFinite(value[3])) &&
			(value[4] === 0 || value[4] === 1)
		);
	}
	return false;
}

function lineageStatusOf(entry: CompactLineageEntry): 0 | 1 {
	return entry.length === 3 ? entry[2] : entry[4];
}

function withLineageStatus(entry: CompactLineageEntry, status: 0 | 1): CompactLineageEntry {
	return entry.length === 3
		? [entry[0], entry[1], status]
		: [entry[0], null, entry[2], entry[3], status];
}

function sameLineageRef(a: CompactLineageEntry, b: CompactLineageEntry): boolean {
	if (a[0] !== b[0]) return false;
	if (a[1] !== null || b[1] !== null) {
		return a[1] !== null && b[1] !== null && a[1] === b[1];
	}
	return a.length === 5 && b.length === 5 && a[2] === b[2] && a[3] === b[3];
}

function matchesLineagePending(
	entry: CompactLineageEntry,
	candidateWriterId: string,
	pending: PendingKitchen
): boolean {
	if (entry[0] !== candidateWriterId) return false;
	if (entry[1] !== null || pending.writeId !== undefined) {
		return Boolean(entry[1] !== null && pending.writeId && entry[1] === pending.writeId);
	}
	return (
		entry.length === 5 && entry[2] === pending.updatedAt && entry[3] === (pending.createdAt ?? null)
	);
}

function matchesLineageRecord(entry: CompactLineageEntry, record: PendingJournalRecord): boolean {
	return matchesLineagePending(entry, record.writerId, record.pending);
}

function refToLineageEntry(ref: FoldedJournalRef, status: 0 | 1): CompactLineageEntry {
	if (ref.writeId) return [ref.writerId, ref.writeId, status];
	return [ref.writerId, null, ref.updatedAt, ref.createdAt ?? null, status];
}

function recordToLineageEntry(record: PendingJournalRecord, status: 0 | 1): CompactLineageEntry {
	if (record.pending.writeId) return [record.writerId, record.pending.writeId, status];
	return [
		record.writerId,
		null,
		record.pending.updatedAt,
		record.pending.createdAt ?? null,
		status
	];
}

function sortRecords(records: PendingJournalRecord[]): PendingJournalRecord[] {
	return [...records].sort(
		(a, b) =>
			(a.pending.createdAt ?? a.pending.updatedAt) - (b.pending.createdAt ?? b.pending.updatedAt) ||
			a.writerId.localeCompare(b.writerId)
	);
}

function firstActivePending(records: PendingJournalRecord[]): PendingKitchen | undefined {
	const unfolded = filterUnfoldedJournalRecords(records);
	return unfolded.length ? orderPendingJournalRecords(unfolded)[0].pending : undefined;
}

const sharedSlotCaches = new WeakMap<StorageLike, PendingSlotCache>();
const sharedConfirmedCaches = new WeakMap<StorageLike, Map<string, CachedConfirmedSlot>>();

function getSharedSlotCache(storage: StorageLike): PendingSlotCache {
	let cache = sharedSlotCaches.get(storage);
	if (!cache) {
		cache = createPendingSlotCache();
		sharedSlotCaches.set(storage, cache);
	}
	return cache;
}

function getSharedConfirmedCache(storage: StorageLike): Map<string, CachedConfirmedSlot> {
	let cache = sharedConfirmedCaches.get(storage);
	if (!cache) {
		cache = new Map();
		sharedConfirmedCaches.set(storage, cache);
	}
	return cache;
}

function cloneConfirmedKitchen(confirmed: ConfirmedKitchen): ConfirmedKitchen {
	return {
		userId: confirmed.userId,
		householdId: confirmed.householdId,
		state: cloneKitchenStateForSync(confirmed.state),
		...(confirmed.rawState ? { rawState: clone(confirmed.rawState) } : {}),
		etag: confirmed.etag,
		updatedAt: confirmed.updatedAt
	};
}

function rememberConfirmedSlot(
	confirmedCache: Map<string, CachedConfirmedSlot>,
	storageKey: string,
	raw: string,
	confirmed: ConfirmedKitchen
): void {
	if (isKitchenValidationSpied() || isStructuredCloneSpied()) return;
	if (!confirmedCache.has(storageKey) && confirmedCache.size >= MAX_CONFIRMED_CACHE_ENTRIES) {
		const oldest = confirmedCache.keys().next().value;
		if (oldest !== undefined) confirmedCache.delete(oldest);
	}
	confirmedCache.set(storageKey, {
		raw,
		userId: confirmed.userId,
		householdId: confirmed.householdId,
		confirmed: cloneConfirmedKitchen(confirmed)
	});
}

function readConfirmed(
	storage: StorageLike,
	identity: Identity,
	confirmedCache?: Map<string, CachedConfirmedSlot>,
	current?: ConfirmedKitchen | null,
	readonlyConfirmed = false
): ConfirmedKitchen | null {
	try {
		const storageKey = confirmedKey(identity);
		const raw = storage.getItem(storageKey);
		if (!raw) return null;
		const cached = !isKitchenValidationSpied() ? confirmedCache?.get(storageKey) : undefined;
		if (
			cached &&
			cached.raw === raw &&
			cached.userId === identity.userId &&
			cached.householdId === identity.householdId
		) {
			if (
				!isStructuredCloneSpied() &&
				current &&
				current.userId === cached.confirmed.userId &&
				current.householdId === cached.confirmed.householdId &&
				current.etag === cached.confirmed.etag &&
				current.updatedAt === cached.confirmed.updatedAt &&
				!current.rawState === !cached.confirmed.rawState
			) {
				return current;
			}
			if (readonlyConfirmed && !isStructuredCloneSpied()) {
				return { ...cached.confirmed };
			}
			return isStructuredCloneSpied()
				? clone(cached.confirmed)
				: cloneConfirmedKitchen(cached.confirmed);
		}
		const value = JSON.parse(raw);
		if (
			value?.userId !== identity.userId ||
			value?.householdId !== identity.householdId ||
			!isKitchenStateShape(value.state) ||
			typeof value.etag !== 'string'
		) {
			return null;
		}
		const rawState = isStructuredCloneSpied() ? clone(value.state) : (value.state as AppState);
		const normalizedState = isKitchenState(rawState) ? rawState : sanitizeKitchenState(rawState);
		markImmutableNormalizedState(normalizedState);
		const confirmed: ConfirmedKitchen = {
			userId: value.userId,
			householdId: value.householdId,
			state: normalizedState,
			...(rawState !== normalizedState ? { rawState } : {}),
			etag: value.etag,
			updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0
		};
		if (confirmedCache && !confirmed.rawState) {
			rememberConfirmedSlot(confirmedCache, storageKey, raw, confirmed);
		}
		return confirmed;
	} catch {
		return null;
	}
}

function hasUnretiredJournalVersion(
	storage: StorageLike,
	records: PendingJournalRecord[],
	user?: User,
	slotCache?: PendingSlotCache
): boolean {
	for (const record of records) {
		for (const entry of record.keys) {
			try {
				const raw = storage.getItem(entry.key);
				if (!raw) continue;
				if (entry.raw !== undefined && raw === entry.raw) return true;
				const parsed =
					(user && peekValidatedPendingSlot(storage, entry.key, raw, user, slotCache)) ||
					(JSON.parse(raw) as PendingKitchen);
				if (
					parsed &&
					typeof parsed === 'object' &&
					parsed.userId === entry.pending.userId &&
					parsed.householdId === entry.pending.householdId &&
					(sameVersion(parsed, entry.pending) ||
						(!parsed.writeId &&
							!entry.pending.writeId &&
							parsed.updatedAt === entry.pending.updatedAt &&
							parsed.createdAt === entry.pending.createdAt &&
							parsed.etag === entry.pending.etag))
				) {
					return true;
				}
			} catch {
				return true;
			}
		}
	}
	return false;
}

/**
 * Coordinates local edits through a per-controller durable journal. Each tab owns one slot, so a
 * concurrent tab can never erase another tab's only offline copy. All writer deltas are reconciled
 * against the latest server snapshot before sync.
 */
export function createKitchenSync(options: {
	storage: StorageLike;
	sessionStorage?: SessionStorageLike | null;
	writerId?: string;
	now?: () => number;
	leaseTtlMs?: number;
	revalidateCooldownMs?: number;
	canReplaceState?: () => boolean;
	onChecked?: (checkedAt: number | null, etag?: string | null) => void;
	getUser: () => User | null;
	getState: () => AppState;
	setState: (state: AppState) => void;
	onStatus: (status: SyncStatus) => void;
	transport: (user: User) => KitchenTransport;
}) {
	let active: ActiveContext | null = null;
	let generation = 0;
	const nowOf = () => options.now?.() ?? Date.now();
	const leaseTtlMs = Math.max(1_000, options.leaseTtlMs ?? DEFAULT_WRITER_LEASE_TTL_MS);
	const revalidateCooldownMs = Math.max(
		0,
		options.revalidateCooldownMs ?? DEFAULT_REVALIDATE_COOLDOWN_MS
	);
	const ownerId = randomId();
	const slotCache = getSharedSlotCache(options.storage);
	const confirmedCache = getSharedConfirmedCache(options.storage);
	const memoryRecords = new Map<string, Map<string, MemoryRecord>>();
	const memoryDetachedRecoveries = new Map<string, Map<string, MemoryDetachedRecord>>();
	const lineageMemory = new Map<string, CompactLineageEntry[]>();
	const lineageRawCache = new Map<string, { raw: string; entries: CompactLineageEntry[] }>();
	const baselines = new Map<string, ConfirmedKitchen>();
	const unpersistedBaselines = new Set<string>();
	const sessionBackups = new Map<string, KitchenBackupPayload>();

	function detachedMemoryForUser(userId: string): Map<string, MemoryDetachedRecord> {
		let bucket = memoryDetachedRecoveries.get(userId);
		if (!bucket) {
			bucket = new Map();
			memoryDetachedRecoveries.set(userId, bucket);
		}
		return bucket;
	}

	function recordDetachedInMemory(entry: DetachedHouseholdRecovery): void {
		const storedEntries = readDetachedHouseholdRecovery(options.storage, { id: entry.userId });
		const durable = storedEntries.some(
			(stored) => stored.householdId === entry.householdId && stored.detachedAt >= entry.detachedAt
		);
		detachedMemoryForUser(entry.userId).set(entry.householdId, {
			entry: clone(entry),
			durable
		});
	}

	function detachHouseholdInternal(
		target: Pick<User, 'id' | 'householdId'>
	): DetachedHouseholdRecovery | null {
		const targetIdentity: Identity = { userId: target.id, householdId: target.householdId };
		const key = identityKey(targetIdentity);
		const cachedBaseline = baselines.get(key) ?? null;
		const cachedWriterRecords = [...(memoryRecords.get(key)?.values() ?? [])].map((item) =>
			cloneRecordForSync(item.record)
		);
		baselines.delete(key);
		sharedConfirmedCaches.get(options.storage)?.delete(confirmedKey(targetIdentity));
		unpersistedBaselines.delete(key);
		memoryRecords.delete(key);
		lineageMemory.delete(key);
		sessionBackups.delete(key);
		const entry = detachHouseholdStorage(options.storage, target, {
			now: nowOf(),
			baseline: cachedBaseline
				? { state: clone(cachedBaseline.state), etag: cachedBaseline.etag }
				: null,
			memoryRecords: cachedWriterRecords
		});
		if (entry) {
			recordDetachedInMemory(entry);
		}
		return entry;
	}

	function sweepOtherHouseholdsForUser(currentUser: Pick<User, 'id' | 'householdId'>): void {
		const prefix = `${currentUser.id}\u0000`;
		const memoryHouseholds = new Set<string>();
		for (const key of [...baselines.keys(), ...memoryRecords.keys(), ...lineageMemory.keys()]) {
			if (!key.startsWith(prefix)) continue;
			const householdId = key.slice(prefix.length);
			if (householdId && householdId !== currentUser.householdId) {
				memoryHouseholds.add(householdId);
			}
		}
		for (const householdId of memoryHouseholds) {
			detachHouseholdInternal({ id: currentUser.id, householdId });
		}
		for (const entry of detachOtherHouseholdsForUser(options.storage, currentUser, {
			now: nowOf()
		})) {
			recordDetachedInMemory(entry);
		}
	}

	function restoreMatchingDetachedHousehold(user: User): void {
		const detached = readDetachedHouseholdRecovery(options.storage, user).find(
			(entry) => entry.householdId === user.householdId
		);
		const memoryEntry = memoryDetachedRecoveries.get(user.id)?.get(user.householdId)?.entry;
		const entry = detached ?? memoryEntry;
		if (!entry) return;
		const pendingRecords = entry.records?.length
			? entry.records
			: entry.pending
				? [entry.pending]
				: [];
		if (!pendingRecords.length) return;

		const loaded = readPendingJournalForSync(options.storage, user, { slotCache });
		const existingByWriter = new Map(loaded.records.map((record) => [record.writerId, record]));
		try {
			for (const [index, pending] of pendingRecords.entries()) {
				const writerId = pending.writerId || `detached-${entry.detachedAt}-${index + 1}`;
				const restored = {
					...clone(pending),
					userId: user.id,
					householdId: user.householdId,
					writerId
				};
				const existing = existingByWriter.get(writerId);
				if (existing && existing.pending.updatedAt >= restored.updatedAt) continue;
				writePendingJournal(options.storage, restored, { slotCache });
				existingByWriter.set(writerId, {
					writerId,
					pending: restored,
					keys: []
				});
			}
		} catch {
			return;
		}

		clearDetachedHouseholdRecovery(
			options.storage,
			user,
			[user.householdId],
			[{ householdId: user.householdId, detachedAt: entry.detachedAt }]
		);
		const memory = memoryDetachedRecoveries.get(user.id);
		memory?.delete(user.householdId);
		if (memory && !memory.size) memoryDetachedRecoveries.delete(user.id);
	}

	function settleQueuedSync(context: ActiveContext | null): void {
		const queued = context?.queuedSync;
		if (!context || !queued) return;
		context.queuedSync = null;
		queued.resolve();
	}

	function trimLineageEntries(entries: CompactLineageEntry[]): CompactLineageEntry[] {
		const trimmed = [...entries];
		while (trimmed.length > MAX_SYNC_LINEAGE_ENTRIES) {
			trimmed.shift();
		}
		if (trimmed.length > 1) {
			let serialized = JSON.stringify(trimmed);
			if (serialized.length * 3 > MAX_SYNC_LINEAGE_BYTES) {
				const encoder = new TextEncoder();
				while (
					trimmed.length > 1 &&
					encoder.encode(serialized).byteLength > MAX_SYNC_LINEAGE_BYTES
				) {
					trimmed.shift();
					serialized = JSON.stringify(trimmed);
				}
			}
		}
		return trimmed;
	}

	function mergeLineageLists(
		baseList: readonly CompactLineageEntry[],
		incoming: readonly CompactLineageEntry[]
	): CompactLineageEntry[] {
		const merged = [...baseList];
		for (const candidate of incoming) {
			const existingIndex = merged.findIndex((item) => sameLineageRef(item, candidate));
			if (existingIndex >= 0) {
				const prev = merged[existingIndex];
				const nextStatus = Math.max(lineageStatusOf(prev), lineageStatusOf(candidate)) as 0 | 1;
				merged.splice(existingIndex, 1);
				merged.push(withLineageStatus(candidate, nextStatus));
			} else {
				merged.push(candidate);
			}
		}
		return trimLineageEntries(merged);
	}

	function readLineageEntries(identity: Identity): CompactLineageEntry[] {
		const memKey = identityKey(identity);
		const storageKey = syncLineageKey(identity);
		let storedEntries: CompactLineageEntry[] = [];
		try {
			const raw = options.storage.getItem(storageKey);
			if (raw) {
				const cached = lineageRawCache.get(storageKey);
				if (cached && cached.raw === raw) {
					storedEntries = cached.entries;
				} else {
					const parsed = JSON.parse(raw);
					if (Array.isArray(parsed)) {
						storedEntries = parsed.filter(isCompactLineageEntry);
						lineageRawCache.set(storageKey, { raw, entries: storedEntries });
					}
				}
			}
		} catch {
			storedEntries = [];
		}
		const inMemory = lineageMemory.get(memKey) ?? [];
		if (!inMemory.length) return storedEntries;
		if (!storedEntries.length) return inMemory;
		return mergeLineageLists(storedEntries, inMemory);
	}

	function getLineageStatusForPending(
		identity: Identity,
		candidateWriterId: string,
		pending: PendingKitchen
	): 0 | 1 | null {
		const entries = readLineageEntries(identity);
		for (let index = entries.length - 1; index >= 0; index -= 1) {
			if (matchesLineagePending(entries[index], candidateWriterId, pending)) {
				return lineageStatusOf(entries[index]);
			}
		}
		return null;
	}

	function getLineageStatus(identity: Identity, record: PendingJournalRecord): 0 | 1 | null {
		return getLineageStatusForPending(identity, record.writerId, record.pending);
	}

	function recordLineageForRecords(
		identity: Identity,
		records: readonly PendingJournalRecord[],
		status: 0 | 1,
		extraRefs?: readonly FoldedJournalRef[]
	): void {
		const additions: CompactLineageEntry[] = [];
		for (const record of records) {
			if (record.writerId) {
				additions.push(recordToLineageEntry(record, status));
			}
			for (const inherited of record.pending.foldedFrom ?? []) {
				additions.push(refToLineageEntry(inherited, status));
			}
		}
		for (const extra of extraRefs ?? []) {
			additions.push(refToLineageEntry(extra, status));
		}
		if (!additions.length) return;
		const memKey = identityKey(identity);
		const storageKey = syncLineageKey(identity);
		const current = readLineageEntries(identity);
		const updated = mergeLineageLists(current, additions);
		lineageMemory.set(memKey, updated);
		try {
			const serialized = JSON.stringify(updated);
			options.storage.setItem(storageKey, serialized);
			lineageRawCache.set(storageKey, { raw: serialized, entries: updated });
		} catch {
			// Retain in-memory lineage fallback when storage is read-only or at quota.
		}
	}

	function readLease(id: string, now = nowOf()): WriterLease | null {
		try {
			const raw = options.storage.getItem(writerLeaseKey(id));
			if (!raw) return null;
			const parsed = JSON.parse(raw) as Partial<WriterLease> | null;
			if (
				!parsed ||
				typeof parsed !== 'object' ||
				typeof parsed.ownerId !== 'string' ||
				!Number.isFinite(parsed.updatedAt) ||
				!Number.isFinite(parsed.expiresAt) ||
				(parsed.expiresAt as number) <= now
			) {
				options.storage.removeItem(writerLeaseKey(id));
				return null;
			}
			return parsed as WriterLease;
		} catch {
			return null;
		}
	}

	function purgeExpiredLeases(now = nowOf()): void {
		if (!enumerableStorage(options.storage)) return;
		try {
			const expired: string[] = [];
			for (let index = 0; index < options.storage.length; index += 1) {
				const storageKey = options.storage.key(index);
				if (!storageKey?.startsWith(WRITER_LEASE_PREFIX)) continue;
				try {
					const parsed = JSON.parse(
						options.storage.getItem(storageKey) || 'null'
					) as Partial<WriterLease> | null;
					if (
						!parsed ||
						typeof parsed.ownerId !== 'string' ||
						!Number.isFinite(parsed.expiresAt) ||
						(parsed.expiresAt as number) <= now
					) {
						expired.push(storageKey);
					}
				} catch {
					expired.push(storageKey);
				}
			}
			for (const storageKey of expired) {
				options.storage.removeItem(storageKey);
			}
		} catch {
			// Ignore blocked or non-enumerable storage during lease maintenance.
		}
	}

	function hasActiveForeignLease(id: string, now = nowOf()): boolean {
		const lease = readLease(id, now);
		return !!lease && lease.ownerId !== ownerId;
	}

	// Scrub any legacy sessionStorage writer-id key without reading or adopting it: sessionStorage is
	// cloned when duplicating a tab, so each live controller allocates its own lease-checked writerId.
	try {
		const globalSessionStorage = (
			globalThis as { sessionStorage?: { removeItem?: (key: string) => void } }
		).sessionStorage;
		const sessionStore =
			options.sessionStorage !== undefined ? options.sessionStorage : globalSessionStorage;
		sessionStore?.removeItem?.(WRITER_STORAGE_KEY);
	} catch {
		// Ignore blocked or unavailable sessionStorage in sandboxed contexts.
	}

	let writerId =
		options.writerId && !hasActiveForeignLease(options.writerId) ? options.writerId : randomId();
	let leaseHeld = false;
	let lastLeaseUpdatedAt = -Infinity;
	let lastLeaseRaw = '';
	let restagingFromWake = false;

	function acquireOrRefreshLease(forceWrite = false): void {
		const now = nowOf();
		const withinRecentWallLease =
			!forceWrite &&
			leaseHeld &&
			lastLeaseRaw &&
			(lastLeaseUpdatedAt === now ||
				(!options.now &&
					now >= lastLeaseUpdatedAt &&
					now - lastLeaseUpdatedAt < Math.min(250, Math.floor(leaseTtlMs / 4))));
		if (withinRecentWallLease) {
			try {
				if (options.storage.getItem(writerLeaseKey(writerId)) === lastLeaseRaw) {
					return;
				}
			} catch {
				// Proceed to normal lease refresh path when storage reads throw SecurityError.
			}
		}
		purgeExpiredLeases(now);
		if (hasActiveForeignLease(writerId, now)) {
			writerId = randomId();
		}
		try {
			const lease: WriterLease = {
				ownerId,
				updatedAt: now,
				expiresAt: now + leaseTtlMs
			};
			const serialized = JSON.stringify(lease);
			options.storage.setItem(writerLeaseKey(writerId), serialized);
			leaseHeld = true;
			lastLeaseUpdatedAt = now;
			lastLeaseRaw = serialized;
		} catch {
			// Ignore quota or read-only storage errors when refreshing advisory leases.
		}
	}

	function releaseLease(): void {
		if (!leaseHeld) return;
		leaseHeld = false;
		lastLeaseUpdatedAt = -Infinity;
		lastLeaseRaw = '';
		try {
			const raw = options.storage.getItem(writerLeaseKey(writerId));
			if (!raw) return;
			const parsed = JSON.parse(raw) as Partial<WriterLease> | null;
			if (!parsed || parsed.ownerId === ownerId) {
				options.storage.removeItem(writerLeaseKey(writerId));
			}
		} catch {
			// Ignore storage errors when releasing advisory leases.
		}
	}

	if (options.getUser()) {
		acquireOrRefreshLease();
	}

	const statusOf = (context: ActiveContext): SyncStatus => ({
		ready: context.confirmed && !context.loading,
		pending: context.hasPendingRecords,
		syncing: context.syncing || context.loading,
		conflicts: clone(context.conflicts),
		reviewedEtag: context.reviewedEtag,
		error: context.error
	});
	const isActive = (context: ActiveContext) =>
		active === context &&
		context.generation === generation &&
		isSameIdentity(options.getUser(), context.identity);
	const emitStatus = (context: ActiveContext) => {
		if (isActive(context)) options.onStatus(statusOf(context));
	};
	const recordChecked = (
		context: ActiveContext,
		checkedAt: number | null,
		etag?: string | null
	) => {
		context.lastCheckedAt = checkedAt;
		if (checkedAt !== null) {
			context.lastRevalidatedAt = checkedAt;
		}
		if (isActive(context)) {
			options.onChecked?.(checkedAt, etag ?? context.baseline?.etag ?? null);
		}
	};
	const setContextState = (context: ActiveContext, state: AppState) => {
		if (isActive(context)) {
			context.viewState = cloneKitchenStateForSync(state);
			options.setState(clone(state));
		}
	};

	function safeReadGetState(): AppState | null {
		try {
			const current = options.getState();
			return isKitchenStateShape(current) ? clone(current) : null;
		} catch {
			return null;
		}
	}

	function refreshVerifiedStorageSnapshot(context: ActiveContext): void {
		if (!enumerableStorage(options.storage) || context.blockedByStorage) {
			context.verifiedStorageSnapshot = null;
			return;
		}
		if (context.ownDurable && !context.ownDurable.record.keys.length) {
			context.verifiedStorageSnapshot = null;
			return;
		}
		try {
			const prefix = pendingJournalPrefix(context.identity);
			const journalKeys = new Map<string, string>();
			for (let index = 0; index < options.storage.length; index += 1) {
				const storageKey = options.storage.key(index);
				if (!storageKey || !storageKey.startsWith(prefix)) continue;
				const raw = options.storage.getItem(storageKey);
				if (raw === null) {
					context.verifiedStorageSnapshot = null;
					return;
				}
				journalKeys.set(storageKey, raw);
			}
			const legacyRaw = options.storage.getItem(legacyPendingKey(context.identity));
			if (context.ownDurable && journalKeys.size === 0 && legacyRaw === null) {
				context.verifiedStorageSnapshot = null;
				return;
			}
			context.verifiedStorageSnapshot = {
				journalKeys,
				legacyRaw,
				confirmedRaw: options.storage.getItem(confirmedKey(context.identity)),
				lineageRaw: options.storage.getItem(syncLineageKey(context.identity))
			};
		} catch {
			context.verifiedStorageSnapshot = null;
		}
	}

	function isVerifiedStorageSnapshotUnchanged(context: ActiveContext): boolean {
		const snapshot = context.verifiedStorageSnapshot;
		if (!snapshot || !enumerableStorage(options.storage)) return false;
		try {
			if (options.storage.getItem(confirmedKey(context.identity)) !== snapshot.confirmedRaw) {
				return false;
			}
			if (options.storage.getItem(legacyPendingKey(context.identity)) !== snapshot.legacyRaw) {
				return false;
			}
			if (options.storage.getItem(syncLineageKey(context.identity)) !== snapshot.lineageRaw) {
				return false;
			}
			const prefix = pendingJournalPrefix(context.identity);
			let matchedCount = 0;
			for (let index = 0; index < options.storage.length; index += 1) {
				const storageKey = options.storage.key(index);
				if (!storageKey || !storageKey.startsWith(prefix)) continue;
				const expectedRaw = snapshot.journalKeys.get(storageKey);
				if (expectedRaw === undefined || options.storage.getItem(storageKey) !== expectedRaw) {
					return false;
				}
				matchedCount += 1;
			}
			return matchedCount === snapshot.journalKeys.size;
		} catch {
			return false;
		}
	}

	function trackOwnDurable(
		context: ActiveContext,
		record: PendingJournalRecord,
		alreadyCloned = false,
		stateSnapshotOverride?: AppState | null
	): void {
		context.ownDurable = {
			record: alreadyCloned ? record : cloneJournalRecord(record),
			baselineEtag: context.baseline?.etag ?? null,
			baselineUpdatedAt: context.baseline?.updatedAt ?? 0,
			getStateAtStage:
				stateSnapshotOverride !== undefined ? stateSnapshotOverride : safeReadGetState()
		};
	}

	function isAcknowledgedByStoredBaseline(
		identity: Identity,
		ownDurable: OwnDurableTracker,
		storedConfirmed: ConfirmedKitchen | null,
		unfoldedPeers: PendingJournalRecord[] = []
	): boolean {
		if (getLineageStatus(identity, ownDurable.record) === 1) return true;
		if (!storedConfirmed) return false;
		const baselineAdvanced =
			storedConfirmed.etag !== ownDurable.baselineEtag ||
			storedConfirmed.updatedAt > ownDurable.baselineUpdatedAt;
		if (!baselineAdvanced) return false;
		if (equal(ownDurable.record.pending.base, ownDurable.record.pending.local)) return true;
		if (
			!causallyIncludesDelta(
				ownDurable.record.pending.base,
				ownDurable.record.pending.local,
				storedConfirmed.state
			)
		) {
			return false;
		}
		if (unfoldedPeers.length > 0) {
			const mergedPeers = mergePendingKitchenJournalForSync(
				unfoldedPeers,
				storedConfirmed.state,
				'local'
			).state;
			if (
				!causallyIncludesDelta(
					ownDurable.record.pending.base,
					ownDurable.record.pending.local,
					mergedPeers
				)
			) {
				return false;
			}
		}
		return true;
	}

	function writerMemory(context: ActiveContext): Map<string, MemoryRecord> {
		let values = memoryRecords.get(context.key);
		if (!values) {
			values = new Map();
			memoryRecords.set(context.key, values);
		}
		return values;
	}

	function rememberRecord(
		context: ActiveContext,
		record: PendingJournalRecord,
		durable: boolean,
		stateSnapshotOverride?: AppState | null
	): void {
		const cloned = cloneJournalRecord(record);
		writerMemory(context).set(record.writerId, { record: cloned, durable });
		if (durable && record.writerId === writerId) {
			trackOwnDurable(context, cloned, true, stateSnapshotOverride);
		}
	}

	function forgetAcknowledged(context: ActiveContext, records: PendingJournalRecord[]): void {
		const memory = writerMemory(context);
		for (const record of records) {
			const latest = memory.get(record.writerId);
			if (latest && sameVersion(latest.record.pending, record.pending)) {
				memory.delete(record.writerId);
			}
			if (
				context.ownDurable &&
				context.ownDurable.record.writerId === record.writerId &&
				sameVersion(context.ownDurable.record.pending, record.pending)
			) {
				context.ownDurable = null;
			}
		}
		if (context.ownDurable && isRecordFoldedInto(context.ownDurable.record, records)) {
			context.ownDurable = null;
		}
	}

	function addRetiredRecords(context: ActiveContext, records: PendingJournalRecord[]): void {
		if (records.length) {
			context.verifiedStorageSnapshot = null;
		}
		for (const record of records) {
			const exists = context.retiredRecords.some(
				(item) => item.writerId === record.writerId && sameVersion(item.pending, record.pending)
			);
			if (!exists) context.retiredRecords.push(clone(record));
		}
	}

	function retireJournalRecords(
		context: ActiveContext,
		records: PendingJournalRecord[],
		failureMessage: string
	): string {
		const targets = [...records, ...context.retiredRecords];
		if (!targets.length) return '';
		forgetAcknowledged(context, targets);
		let threw = false;
		try {
			clearPendingJournalRecords(options.storage, context.user, targets, { slotCache });
		} catch {
			threw = true;
		}
		const unretiredNew = records.filter((record) =>
			hasUnretiredJournalVersion(options.storage, [record], context.user, slotCache)
		);
		const unretiredPrior = context.retiredRecords.filter((record) =>
			hasUnretiredJournalVersion(options.storage, [record], context.user, slotCache)
		);
		context.retiredRecords = [];
		addRetiredRecords(context, [...unretiredPrior, ...unretiredNew]);
		return threw || unretiredNew.length ? failureMessage : '';
	}

	function loadJournal(
		context: ActiveContext,
		loadOptions?: { bypassSlotCache?: boolean }
	): LoadedJournal {
		const durable = readPendingJournalForSync(
			options.storage,
			context.user,
			loadOptions?.bypassSlotCache ? undefined : { slotCache, readonlySlots: true }
		);
		const persistedRetired = durable.records.filter(
			(record) => getLineageStatus(context.identity, record) !== null
		);
		if (persistedRetired.length) {
			addRetiredRecords(context, persistedRetired);
		}
		const activeDurable = durable.records.filter(
			(record) =>
				!context.retiredRecords.some(
					(retired) =>
						retired.writerId === record.writerId && sameVersion(retired.pending, record.pending)
				)
		);
		context.retiredRecords = context.retiredRecords.filter((retired) =>
			durable.records.some(
				(record) =>
					record.writerId === retired.writerId && sameVersion(record.pending, retired.pending)
			)
		);
		const byWriter = new Map(activeDurable.map((record) => [record.writerId, record]));
		const memory = writerMemory(context);
		let blocked = !!durable.error;
		let error = durable.error;
		for (const [id, cached] of memory) {
			const stored = byWriter.get(id);
			if (cached.durable) {
				if (!stored) {
					const detachedEntry = readDetachedHouseholdRecovery(options.storage, context.user).find(
						(entry) => entry.householdId === context.identity.householdId
					);
					const preservedInDetached = Boolean(
						detachedEntry &&
						(detachedEntry.records?.some((pending) =>
							sameVersion(pending, cached.record.pending)
						) ||
							(detachedEntry.pending &&
								causallyIncludesDelta(
									cached.record.pending.base,
									cached.record.pending.local,
									detachedEntry.pending.local
								)))
					);
					if (preservedInDetached) {
						byWriter.set(id, cached.record);
						continue;
					}
					// Another tab may have acknowledged or compacted this writer's exact durable version.
					memory.delete(id);
					continue;
				}
				if (!sameVersion(cached.record.pending, stored.pending)) {
					const chosen =
						stored.pending.updatedAt >= cached.record.pending.updatedAt ? stored : cached.record;
					byWriter.set(id, chosen);
					memory.set(id, { record: cloneJournalRecord(chosen), durable: true });
				} else {
					byWriter.set(id, stored);
					if (isStructuredCloneSpied() || cached.record.keys.length !== stored.keys.length) {
						memory.set(id, { record: cloneJournalRecord(stored), durable: true });
					}
				}
			} else {
				blocked = true;
				error ||= STAGE_QUOTA_ALERT;
				const keys = stored
					? [
							...cached.record.keys,
							...stored.keys.filter(
								(entry) =>
									!cached.record.keys.some(
										(current) =>
											current.key === entry.key && sameVersion(current.pending, entry.pending)
									)
							)
						]
					: cached.record.keys;
				byWriter.set(id, { ...cached.record, keys });
			}
		}
		for (const record of byWriter.values()) {
			if (!memory.get(record.writerId))
				memory.set(record.writerId, { record: cloneJournalRecord(record), durable: true });
		}
		const records = sortRecords([...byWriter.values()]);
		const allDurable =
			!blocked && records.every((record) => memory.get(record.writerId)?.durable !== false);
		return { records, durable: allDurable, blocked, error };
	}

	function resolveLatestBaseline(
		identity: Identity,
		key: string,
		current?: ConfirmedKitchen | null
	): ConfirmedKitchen | null {
		const cached = current ?? baselines.get(key) ?? null;
		const stored = readConfirmed(options.storage, identity, confirmedCache, cached, true);
		if (stored) {
			if (stored === cached) return cached;
			if (!cached || !unpersistedBaselines.has(key) || stored.updatedAt > cached.updatedAt) {
				baselines.set(key, stored);
				unpersistedBaselines.delete(key);
				return stored;
			}
		}
		return cached;
	}

	function refreshBaseline(context: ActiveContext): ConfirmedKitchen | null {
		const latest = resolveLatestBaseline(context.identity, context.key, context.baseline);
		context.baseline = latest;
		if (latest?.rawState && !context.legacyReference) {
			context.legacyReference = clone(latest.rawState);
		}
		return latest;
	}

	function syncInitialOwnDurable(context: ActiveContext, loaded: LoadedJournal): void {
		const unfoldedOwn = filterUnfoldedJournalRecords(loaded.records).find(
			(record) => record.writerId === writerId
		);
		if (unfoldedOwn && writerMemory(context).get(writerId)?.durable !== false) {
			trackOwnDurable(context, unfoldedOwn);
		} else if (!unfoldedOwn) {
			context.ownDurable = null;
		}
	}

	function contextCanEdit(context: ActiveContext, loaded?: LoadedJournal): boolean {
		if (
			context.confirmed ||
			context.baseline ||
			refreshBaseline(context) ||
			context.provisionalBase ||
			context.ownDurable ||
			restagingFromWake
		) {
			return true;
		}
		const records = loaded ? loaded.records : loadJournal(context).records;
		return records.length > 0;
	}

	function sameJournalRecordSlice(
		a: ReadonlyArray<{ writerId: string; pending: PendingKitchen }>,
		b: ReadonlyArray<{ writerId: string; pending: PendingKitchen }>
	): boolean {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) {
			if (a[i].writerId !== b[i].writerId || !sameVersion(a[i].pending, b[i].pending)) {
				return false;
			}
		}
		return true;
	}

	function computeAggregateStates(
		context: ActiveContext,
		records: PendingJournalRecord[],
		seed: AppState,
		prefer?: 'local' | 'remote'
	): { defaultState: AppState; localState: AppState; conflicts: SyncConflict[] } {
		const canMemoize = !isKitchenValidationSpied() && !isStructuredCloneSpied();
		if (!prefer) {
			const memo = canMemoize ? context.memoizedAggregate : null;
			if (memo && sameJournalRecordSlice(memo.records, records) && equal(memo.seed, seed)) {
				return {
					defaultState: memo.defaultState,
					localState: memo.localState,
					conflicts: memo.conflicts.length ? clone(memo.conflicts) : []
				};
			}
			const merged = mergePendingKitchenJournalForSync(records, seed);
			const hasConflicts = merged.conflicts.length > 0;
			const localState = hasConflicts
				? mergePendingKitchenJournalForSync(records, seed, 'local').state
				: merged.state;
			if (canMemoize) {
				context.memoizedAggregate = {
					records: records.map((record) => ({
						writerId: record.writerId,
						pending: {
							userId: record.pending.userId,
							householdId: record.pending.householdId,
							base: record.pending.base,
							local: record.pending.local,
							etag: record.pending.etag,
							updatedAt: record.pending.updatedAt,
							...(record.pending.writerId !== undefined
								? { writerId: record.pending.writerId }
								: {}),
							...(record.pending.createdAt !== undefined
								? { createdAt: record.pending.createdAt }
								: {}),
							...(record.pending.writeId !== undefined ? { writeId: record.pending.writeId } : {})
						}
					})),
					seed,
					defaultState: merged.state,
					localState: hasConflicts ? localState : merged.state,
					conflicts: hasConflicts ? clone(merged.conflicts) : []
				};
			} else {
				context.memoizedAggregate = null;
			}
			return {
				defaultState: merged.state,
				localState,
				conflicts: merged.conflicts
			};
		}
		if (prefer === 'local' && canMemoize) {
			const memo = context.memoizedAggregate;
			if (memo && sameJournalRecordSlice(memo.records, records) && equal(memo.seed, seed)) {
				return {
					defaultState: memo.localState,
					localState: memo.localState,
					conflicts: memo.conflicts.length ? clone(memo.conflicts) : []
				};
			}
		}
		const merged = mergePendingKitchenJournalForSync(records, seed, prefer);
		return {
			defaultState: merged.state,
			localState: merged.state,
			conflicts: merged.conflicts
		};
	}

	function aggregatePending(
		context: ActiveContext,
		records: PendingJournalRecord[],
		local: AppState
	): PendingKitchen | null {
		if (!records.length) return null;
		const baseline = refreshBaseline(context);
		const first = firstActivePending(records) ?? orderPendingJournalRecords(records)[0].pending;
		return {
			userId: context.identity.userId,
			householdId: context.identity.householdId,
			base: baseline?.state || first.base || createNewUserState(),
			local,
			etag: baseline?.etag ?? first.etag ?? null,
			updatedAt: Math.max(...records.map((record) => record.pending.updatedAt))
		};
	}

	function updateAggregate(
		context: ActiveContext,
		loaded: LoadedJournal,
		seed: AppState,
		prefer?: 'local' | 'remote',
		setUI = false
	): { state: AppState; conflicts: SyncConflict[] } {
		if (!loaded.records.length) {
			context.memoizedAggregate = null;
			const emptyState = isStructuredCloneSpied() ? clone(seed) : seed;
			context.hasPendingRecords = false;
			context.pendingDurable = loaded.durable;
			context.blockedByStorage = loaded.blocked;
			context.conflicts = [];
			if (loaded.error) context.storageAlert ||= loaded.error;
			if (setUI && !isActive(context)) context.viewState = cloneKitchenStateForSync(emptyState);
			if (loaded.error || context.storageAlert) {
				context.error = loaded.error || context.storageAlert;
			} else if (context.confirmed) {
				context.error = '';
			} else {
				context.error = context.loadError;
			}
			if (setUI) setContextState(context, emptyState);
			return { state: emptyState, conflicts: [] };
		}
		const computed = computeAggregateStates(context, loaded.records, seed, prefer);
		const localState = computed.localState;
		context.hasPendingRecords = true;
		context.pendingDurable = loaded.durable;
		context.blockedByStorage = loaded.blocked;
		context.conflicts = computed.conflicts.length ? clone(computed.conflicts) : [];
		if (loaded.error) context.storageAlert ||= loaded.error;
		if (setUI && !isActive(context)) context.viewState = cloneKitchenStateForSync(localState);
		if (loaded.error || context.storageAlert) {
			context.error = loaded.error || context.storageAlert;
		} else if (context.confirmed || loaded.records.length) {
			context.error = '';
		} else {
			context.error = context.loadError;
		}
		if (setUI) setContextState(context, localState);
		return { state: localState, conflicts: computed.conflicts };
	}

	function saveBaseline(context: ActiveContext, state: AppState, etag: string): void {
		const rawState = clone(state);
		const normalizedState =
			isKitchenState(rawState) || !isKitchenStateShape(rawState)
				? rawState
				: sanitizeKitchenState(rawState);
		if (isKitchenStateShape(normalizedState)) {
			markImmutableNormalizedState(normalizedState);
		}
		const baseline: ConfirmedKitchen = {
			userId: context.identity.userId,
			householdId: context.identity.householdId,
			state: normalizedState,
			...(rawState !== normalizedState ? { rawState } : {}),
			etag,
			updatedAt: nowOf()
		};
		context.baseline = baseline;
		if (rawState !== normalizedState) context.legacyReference = rawState;
		else context.legacyReference = null;
		baselines.set(context.key, baseline);
		const storageKey = confirmedKey(context.identity);
		try {
			const serialized = JSON.stringify({
				userId: baseline.userId,
				householdId: baseline.householdId,
				state: baseline.state,
				etag: baseline.etag,
				updatedAt: baseline.updatedAt
			});
			options.storage.setItem(storageKey, serialized);
			if (!baseline.rawState) {
				rememberConfirmedSlot(confirmedCache, storageKey, serialized, baseline);
			}
			unpersistedBaselines.delete(context.key);
		} catch (error) {
			unpersistedBaselines.add(context.key);
			throw error;
		}
	}

	function activate(user: User): ActiveContext | null {
		const identity = { userId: user.id, householdId: user.householdId };
		if (!isSameIdentity(options.getUser(), identity)) return null;
		const previousQueued = active ? takeQueuedSync(active) : null;
		acquireOrRefreshLease();
		restoreMatchingDetachedHousehold(user);
		sweepOtherHouseholdsForUser(user);
		generation += 1;
		const key = identityKey(identity);
		const baseline = resolveLatestBaseline(identity, key);
		const context: ActiveContext = {
			user: clone(user),
			identity,
			key,
			generation,
			baseline,
			provisionalBase: null,
			legacyReference: baseline?.rawState ? clone(baseline.rawState) : null,
			confirmed: false,
			loading: false,
			loadError: '',
			viewState: null,
			hasPendingRecords: false,
			viewEtag: null,
			lastCheckedAt: null,
			lastRevalidatedAt: null,
			deferredRemote: null,
			inFlightRevalidate: null,
			pending: null,
			pendingDurable: false,
			blockedByStorage: false,
			syncing: false,
			queuedSync: null,
			captured: null,
			initializedOnline: false,
			conflicts: [],
			storageAlert: '',
			validationError: false,
			retiredRecords: [],
			ownDurable: null,
			verifiedStorageSnapshot: null,
			reviewedEtag: null,
			reviewedState: null,
			reviewedStateConfirmed: false,
			reviewedWriters: null,
			memoizedAggregate: null,
			error: ''
		};
		active = context;
		previousQueued?.resolve();
		return context;
	}

	function recordsToRetireWith(
		allRecords: PendingJournalRecord[],
		target: PendingJournalRecord
	): PendingJournalRecord[] {
		const unfoldedBefore = new Set(filterUnfoldedJournalRecords(allRecords));
		const withoutTarget = allRecords.filter((record) => record !== target);
		const newlyExposedFolded = withoutTarget.filter(
			(record) => !unfoldedBefore.has(record) && !isRecordFoldedInto(record, withoutTarget)
		);
		return [target, ...newlyExposedFolded];
	}

	function rebaseNewerWriterRecords(
		context: ActiveContext,
		captured: PendingJournalRecord[],
		remaining: PendingJournalRecord[],
		serverState: AppState,
		etag: string
	): string {
		const normalizedServer =
			isKitchenState(serverState) || !isKitchenStateShape(serverState)
				? serverState
				: sanitizeKitchenState(serverState);
		const included = new Map(captured.map((record) => [record.writerId, record]));
		let activeRemaining = [...remaining];
		let error = '';
		for (const record of remaining) {
			if (!activeRemaining.includes(record)) continue;
			const previous = included.get(record.writerId);
			if (!previous || sameVersion(previous.pending, record.pending)) continue;
			// This writer staged newer UI edits while its earlier snapshot was in flight. Rebase those
			// sequential edits onto the acknowledged state so they do not look like a false conflict
			// against the writer's own just-saved fields.
			const merged = mergeKitchenStatesForSync(
				previous.pending.local,
				record.pending.local,
				normalizedServer,
				'local'
			);
			if (!merged.conflicts.length && equal(merged.state, normalizedServer)) {
				const toRetire = recordsToRetireWith(activeRemaining, record);
				const retireError = retireJournalRecords(
					context,
					toRetire,
					'The server saved these changes, but acknowledged journal entries could not be retired.'
				);
				if (retireError) error ||= retireError;
				recordLineageForRecords(context.identity, toRetire, 1, record.pending.foldedFrom);
				const retiredSet = new Set(toRetire);
				activeRemaining = activeRemaining.filter((item) => !retiredSet.has(item));
				continue;
			}
			const pending: PendingKitchen = {
				...record.pending,
				base: clone(merged.conflicts.length ? previous.pending.local : normalizedServer),
				local: clone(merged.conflicts.length ? record.pending.local : merged.state),
				etag,
				updatedAt: nowOf(),
				writeId: randomId()
			};
			const updated: PendingJournalRecord = {
				writerId: record.writerId,
				pending,
				keys: record.keys.map((entry) => ({
					key: entry.key,
					pending:
						entry.key.includes('flavorithm-pending-journal:') ||
						(!enumerableStorage(options.storage) &&
							entry.key ===
								`flavorithm-pending:${context.identity.userId}:${context.identity.householdId}`)
							? pending
							: entry.pending
				}))
			};
			activeRemaining = activeRemaining.map((item) => (item === record ? updated : item));
			try {
				if (enumerableStorage(options.storage)) {
					writePendingJournal(options.storage, pending, { slotCache });
				} else {
					writePending(options.storage, pending, { slotCache });
				}
				rememberRecord(context, updated, true);
			} catch {
				rememberRecord(context, updated, false);
				error ||= 'Earlier edits were saved, but newer edits could not be rebased durably.';
			}
		}
		return error;
	}

	function prepare(user: User, prepareOptions?: { newAccountBaseline?: AppState }): boolean {
		const previous = active;
		const context = activate(user);
		if (!context) return false;
		context.loading = true;
		context.confirmed = false;
		context.loadError = '';
		if (prepareOptions?.newAccountBaseline) {
			const candidate = clone(prepareOptions.newAccountBaseline);
			context.provisionalBase =
				isKitchenState(candidate) || !isKitchenStateShape(candidate)
					? candidate
					: sanitizeKitchenState(candidate);
			if (isKitchenStateShape(context.provisionalBase)) {
				markImmutableNormalizedState(context.provisionalBase);
			}
		} else if (
			previous &&
			previous.key === context.key &&
			!previous.initializedOnline &&
			previous.provisionalBase
		) {
			context.provisionalBase = clone(previous.provisionalBase);
		}
		const carriedQuarantine =
			previous &&
			previous.key === context.key &&
			(!previous.initializedOnline || !!previous.pending) &&
			previous.storageAlert.includes('quarantined')
				? previous.storageAlert
				: '';
		const baseline = refreshBaseline(context);
		const loaded = loadJournal(context);
		syncInitialOwnDurable(context, loaded);
		const quarantineAlert = loaded.error || carriedQuarantine;
		if (quarantineAlert) context.storageAlert = quarantineAlert;
		const firstPending = firstActivePending(loaded.records) ?? loaded.records[0]?.pending;
		const seed = loaded.records.length
			? baseline?.state || firstPending?.base || context.provisionalBase || createNewUserState()
			: baseline?.state || context.provisionalBase || createUnhydratedState();
		if (loaded.records.length) {
			const merged = updateAggregate(context, loaded, seed, undefined, true);
			context.reviewedEtag = merged.conflicts.length ? (baseline?.etag ?? null) : null;
			context.reviewedState = merged.conflicts.length ? clone(seed) : null;
			context.reviewedStateConfirmed = Boolean(merged.conflicts.length && baseline?.etag);
			context.reviewedWriters = merged.conflicts.length
				? captureJournalWriterRefs(loaded.records)
				: null;
		} else {
			context.reviewedEtag = null;
			context.reviewedState = null;
			context.reviewedStateConfirmed = false;
			context.reviewedWriters = null;
			context.viewState = clone(seed);
			context.error = quarantineAlert;
			context.blockedByStorage = loaded.blocked;
			setContextState(context, seed);
		}
		options.onChecked?.(null, baseline?.etag ?? null);
		emitStatus(context);
		return true;
	}

	function failLoad(message = 'Could not load your kitchen.'): void {
		const context = active;
		if (!context || !isActive(context)) return;
		context.loading = false;
		context.confirmed = false;
		const nextError = message.trim() || 'Could not load your kitchen.';
		context.loadError = nextError;
		context.error =
			context.storageAlert && !nextError.includes(context.storageAlert)
				? `${context.storageAlert} ${nextError}`
				: nextError;
		emitStatus(context);
	}

	function initialize(user: User, remoteState: AppState, etag: string): void {
		const previous = active;
		const context = activate(user);
		if (!context) return;
		context.confirmed = true;
		context.loading = false;
		context.loadError = '';
		context.initializedOnline = true;
		const rawRemote = clone(remoteState);
		const normalizedRemote =
			isKitchenState(rawRemote) || !isKitchenStateShape(rawRemote)
				? rawRemote
				: sanitizeKitchenState(rawRemote);
		const carriedQuarantine =
			previous &&
			previous.key === context.key &&
			(!previous.initializedOnline || previous.hasPendingRecords) &&
			previous.storageAlert.includes('quarantined')
				? previous.storageAlert
				: '';
		let baselineError = '';
		try {
			saveBaseline(context, rawRemote, etag);
		} catch {
			baselineError = 'The confirmed kitchen could not be saved for offline use.';
		}
		if (normalizedRemote !== rawRemote) context.legacyReference = clone(rawRemote);
		let loaded = loadJournal(context);
		syncInitialOwnDurable(context, loaded);
		let quarantineError = loaded.error || carriedQuarantine;
		let merged = updateAggregate(context, loaded, normalizedRemote);
		let retireError = '';
		if (
			!baselineError &&
			loaded.records.length &&
			!merged.conflicts.length &&
			equal(merged.state, normalizedRemote)
		) {
			const acknowledgedRecords = clone(loaded.records);
			retireError = retireJournalRecords(
				context,
				loaded.records,
				'The server already has these changes, but the saved offline journal could not be cleared.'
			);
			recordLineageForRecords(context.identity, acknowledgedRecords, 1);
			loaded = loadJournal(context);
			quarantineError ||= loaded.error;
			merged = updateAggregate(context, loaded, normalizedRemote);
		}
		const initAlert = baselineError || retireError || quarantineError;
		context.storageAlert = initAlert;
		context.error = initAlert;
		context.viewState = clone(merged.state);
		context.reviewedEtag = merged.conflicts.length ? etag : null;
		context.reviewedState = merged.conflicts.length ? clone(normalizedRemote) : null;
		context.reviewedStateConfirmed = Boolean(merged.conflicts.length && etag);
		context.reviewedWriters = merged.conflicts.length
			? captureJournalWriterRefs(loaded.records)
			: null;
		if (!baselineError && !retireError) refreshVerifiedStorageSnapshot(context);
		else context.verifiedStorageSnapshot = null;
		context.viewEtag = loaded.records.length ? null : etag;
		setContextState(context, merged.state);
		recordChecked(context, nowOf(), etag);
		emitStatus(context);
	}

	function restore(user: User): boolean {
		const previous = active;
		const context = activate(user);
		if (!context) return false;
		const carriedQuarantine =
			previous &&
			previous.key === context.key &&
			(!previous.initializedOnline || !!previous.pending) &&
			previous.storageAlert.includes('quarantined')
				? previous.storageAlert
				: '';
		const baseline = refreshBaseline(context);
		const loaded = loadJournal(context);
		syncInitialOwnDurable(context, loaded);
		context.storageAlert = loaded.error || carriedQuarantine;
		if (loaded.records.length) {
			const first = firstActivePending(loaded.records) ?? loaded.records[0].pending;
			const seed = baseline?.state || first.base || createNewUserState();
			const seedEtag = baseline?.etag ?? first.etag ?? null;
			const merged = updateAggregate(context, loaded, seed, undefined, true);
			context.reviewedEtag = merged.conflicts.length ? seedEtag : null;
			context.reviewedState = merged.conflicts.length ? clone(seed) : null;
			context.reviewedStateConfirmed = Boolean(merged.conflicts.length && baseline?.etag);
			context.reviewedWriters = merged.conflicts.length
				? captureJournalWriterRefs(loaded.records)
				: null;
			refreshVerifiedStorageSnapshot(context);
			emitStatus(context);
			return true;
		}
		if (baseline) {
			context.reviewedEtag = null;
			context.reviewedState = null;
			context.reviewedStateConfirmed = false;
			context.reviewedWriters = null;
			context.viewState = clone(baseline.state);
			context.viewEtag = baseline.etag;
			context.error = loaded.error || context.storageAlert;
			context.blockedByStorage = loaded.blocked;
			refreshVerifiedStorageSnapshot(context);
			setContextState(context, baseline.state);
			options.onChecked?.(baseline.updatedAt || null, baseline.etag);
			emitStatus(context);
			return true;
		}
		const unhydrated = createUnhydratedState();
		context.reviewedEtag = null;
		context.reviewedState = null;
		context.reviewedStateConfirmed = false;
		context.reviewedWriters = null;
		context.viewState = clone(unhydrated);
		context.viewEtag = null;
		context.error = loaded.error || context.storageAlert;
		context.blockedByStorage = loaded.blocked;
		refreshVerifiedStorageSnapshot(context);
		setContextState(context, unhydrated);
		options.onChecked?.(null, null);
		emitStatus(context);
		return false;
	}

	function alignRevertedBaselinePantryQuantities(
		sourceBase: AppState,
		priorLocal: AppState | null | undefined,
		nextState: AppState,
		confirmedState: AppState
	): AppState {
		if (!priorLocal) return sourceBase;
		const priorById = new Map(priorLocal.pantry.map((item) => [item.id, item]));
		const nextById = new Map(nextState.pantry.map((item) => [item.id, item]));
		const confirmedById = new Map(confirmedState.pantry.map((item) => [item.id, item]));
		let adjusted: AppState | null = null;
		for (let index = 0; index < sourceBase.pantry.length; index += 1) {
			const baseItem = sourceBase.pantry[index];
			const priorItem = priorById.get(baseItem.id);
			const nextItem = nextById.get(baseItem.id);
			const confirmedItem = confirmedById.get(baseItem.id);
			if (
				priorItem &&
				nextItem &&
				confirmedItem &&
				!equal(priorItem.quantity, confirmedItem.quantity) &&
				equal(nextItem.quantity, confirmedItem.quantity) &&
				!equal(baseItem.quantity, confirmedItem.quantity)
			) {
				adjusted ??= clone(sourceBase);
				adjusted.pantry[index].quantity = confirmedItem.quantity;
			}
		}
		return adjusted ?? sourceBase;
	}

	function buildFoldedRefs(
		ownBefore: PendingJournalRecord | undefined,
		newlyFolded: PendingJournalRecord[]
	): FoldedJournalRef[] | undefined {
		const refs: FoldedJournalRef[] = [];
		const addRef = (ref: FoldedJournalRef) => {
			if (ref.writerId === writerId) return;
			const exists = refs.some((item) =>
				item.writeId || ref.writeId
					? item.writerId === ref.writerId && item.writeId === ref.writeId
					: item.writerId === ref.writerId &&
						item.updatedAt === ref.updatedAt &&
						item.createdAt === ref.createdAt
			);
			if (!exists && refs.length < MAX_PENDING_JOURNAL_ENTRIES) {
				refs.push(ref);
			}
		};
		// Preserve both newly folded peers and transitive foldedFrom lineages so a frozen peer woken
		// after multi-hop compaction (A -> B -> C) still sees its snapshot listed in foldedFrom.
		for (const record of newlyFolded) {
			addRef({
				writerId: record.writerId,
				...(record.pending.writeId ? { writeId: record.pending.writeId } : {}),
				updatedAt: record.pending.updatedAt,
				...(record.pending.createdAt !== undefined ? { createdAt: record.pending.createdAt } : {})
			});
			for (const inherited of record.pending.foldedFrom ?? []) {
				addRef(inherited);
			}
		}
		for (const inherited of ownBefore?.pending.foldedFrom ?? []) {
			addRef(inherited);
		}
		return refs.length ? refs : undefined;
	}

	function findCompactionPlan(
		context: ActiveContext,
		unfoldedRecords: PendingJournalRecord[],
		alreadyFoldedPeers: PendingJournalRecord[],
		effectiveOwn: PendingJournalRecord | undefined,
		viewBase: AppState,
		observedView: AppState,
		next: AppState,
		hasPostHandoffBase: boolean,
		needsPeerSupersede: boolean
	): {
		foldableAncestors: PendingJournalRecord[];
		supersededPeers: PendingJournalRecord[];
		observedPeers: PendingJournalRecord[];
		alreadyFoldedPeers: PendingJournalRecord[];
		base: AppState;
		etag: string | null;
		anchoredToBaseline: boolean;
	} {
		const now = nowOf();
		const baseline = refreshBaseline(context);
		const priorLocal = context.viewState ?? effectiveOwn?.pending.local ?? null;
		const rebasedOwnAnchor = (() => {
			if (!effectiveOwn) return null;
			if (!context.syncing && hasPostHandoffBase) {
				return { base: viewBase, etag: baseline?.etag ?? effectiveOwn.pending.etag };
			}
			if (!context.syncing && baseline && effectiveOwn.pending.etag !== baseline.etag) {
				const rebased = mergeKitchenStatesForSync(
					effectiveOwn.pending.base,
					effectiveOwn.pending.local,
					baseline.state
				);
				if (!rebased.conflicts.length && equal(rebased.state, effectiveOwn.pending.local)) {
					return { base: cloneKitchenStateForSync(baseline.state), etag: baseline.etag };
				}
			}
			return { base: effectiveOwn.pending.base, etag: effectiveOwn.pending.etag };
		})();
		const rawDefaultBase = rebasedOwnAnchor?.base || viewBase;
		const defaultBaseSource =
			!context.syncing && context.confirmed && baseline
				? alignRevertedBaselinePantryQuantities(rawDefaultBase, priorLocal, next, baseline.state)
				: rawDefaultBase;
		const defaultEtag = rebasedOwnAnchor ? rebasedOwnAnchor.etag : baseline?.etag || null;
		if (context.syncing) {
			return {
				foldableAncestors: [],
				supersededPeers: [],
				observedPeers: [],
				alreadyFoldedPeers: [],
				base: cloneKitchenStateForSync(defaultBaseSource),
				etag: defaultEtag,
				anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
			};
		}

		const memory = writerMemory(context);
		const peers = unfoldedRecords.filter((record) => record.writerId !== writerId);
		const ancestorPeers = peers.filter(
			(record) =>
				equal(record.pending.base, record.pending.local) ||
				causallyIncludesDelta(record.pending.base, record.pending.local, observedView)
		);
		const filterSafeFoldSet = (initial: PendingJournalRecord[]): PendingJournalRecord[] => {
			let safe = initial.filter((record) => memory.get(record.writerId)?.durable !== false);
			let changed = true;
			while (changed && safe.length) {
				changed = false;
				const safeIds = new Set(safe.map((record) => record.writerId));
				const remainingPeers = peers.filter((record) => !safeIds.has(record.writerId));
				safe = safe.filter((candidate) => {
					for (const other of remainingPeers) {
						if (
							!equal(candidate.pending.base, candidate.pending.local) &&
							causallyIncludesDelta(
								candidate.pending.base,
								candidate.pending.local,
								other.pending.base
							)
						) {
							changed = true;
							return false;
						}
						const pair = composePendingKitchenJournalForSync([candidate, other]);
						if (pair && pair.conflicts.length > 0) {
							changed = true;
							return false;
						}
					}
					return true;
				});
			}
			return safe;
		};

		const syntheticStep: PendingJournalRecord = {
			writerId,
			pending: {
				userId: context.identity.userId,
				householdId: context.identity.householdId,
				base: defaultBaseSource,
				local: next,
				etag: defaultEtag,
				createdAt: Math.max(
					effectiveOwn?.pending.createdAt ?? now,
					ancestorPeers.reduce(
						(max, item) =>
							Math.max(
								max,
								item.pending.updatedAt + 1,
								(item.pending.createdAt ?? item.pending.updatedAt) + 1
							),
						-Infinity
					)
				),
				updatedAt: now,
				writerId,
				...(effectiveOwn?.pending.foldedFrom
					? { foldedFrom: clone(effectiveOwn.pending.foldedFrom) }
					: {})
			},
			keys: []
		};

		const hasLeasedAncestor = ancestorPeers.some((record) =>
			hasActiveForeignLease(record.writerId, now)
		);
		if (hasLeasedAncestor) {
			if (baseline && equal(next, baseline.state)) {
				const peersOnBaseline = mergePendingKitchenJournalForSync(peers, baseline.state);
				if (!peersOnBaseline.conflicts.length && equal(peersOnBaseline.state, next)) {
					return {
						foldableAncestors: [],
						supersededPeers: [],
						observedPeers: ancestorPeers,
						alreadyFoldedPeers,
						base: cloneKitchenStateForSync(baseline.state),
						etag: baseline.etag,
						anchoredToBaseline: true
					};
				}
			}
			const overlappingAncestors = ancestorPeers.filter(
				(record) =>
					needsPeerSupersede ||
					sharesMutatedTarget(record.pending.base, record.pending.local, observedView, next) ||
					Boolean(
						effectiveOwn &&
						sharesMutatedTarget(
							record.pending.base,
							record.pending.local,
							effectiveOwn.pending.base,
							effectiveOwn.pending.local
						)
					)
			);
			const safeSuperseded = overlappingAncestors.length ? filterSafeFoldSet(ancestorPeers) : [];
			if (safeSuperseded.length) {
				const composed = composePendingKitchenJournalForSync([...safeSuperseded, syntheticStep]);
				if (composed && composed.conflicts.length === 0 && equal(composed.local, next)) {
					const firstOrdered = composed.ordered[0]?.pending;
					const unleasedFoldable = safeSuperseded.filter(
						(record) => !hasActiveForeignLease(record.writerId, now)
					);
					const leasedSuperseded = safeSuperseded.filter((record) =>
						hasActiveForeignLease(record.writerId, now)
					);
					return {
						foldableAncestors: unleasedFoldable,
						supersededPeers: leasedSuperseded,
						observedPeers: ancestorPeers,
						alreadyFoldedPeers,
						base: composed.base,
						etag: firstOrdered?.etag ?? defaultEtag,
						anchoredToBaseline: false
					};
				}
			}
			return {
				foldableAncestors: [],
				supersededPeers: [],
				observedPeers: ancestorPeers,
				alreadyFoldedPeers,
				base: cloneKitchenStateForSync(defaultBaseSource),
				etag: defaultEtag,
				anchoredToBaseline: false
			};
		}

		const candidates = filterSafeFoldSet(
			ancestorPeers.filter((record) => !hasActiveForeignLease(record.writerId, now))
		);

		const preservesPeersOnBaseline = (
			remainingPeers: PendingJournalRecord[],
			sourceStepBase: AppState
		): boolean => {
			if (!baseline) return false;
			if (!remainingPeers.length || equal(sourceStepBase, baseline.state)) return true;
			const originalStep: PendingJournalRecord = {
				...syntheticStep,
				pending: { ...syntheticStep.pending, base: sourceStepBase, local: next }
			};
			const anchoredStep: PendingJournalRecord = {
				...syntheticStep,
				pending: {
					...syntheticStep.pending,
					base: baseline.state,
					local: next,
					etag: baseline.etag
				}
			};
			const withOriginal = composePendingKitchenJournalForSync([...remainingPeers, originalStep]);
			const withAnchored = composePendingKitchenJournalForSync([...remainingPeers, anchoredStep]);
			return Boolean(
				withOriginal &&
				withAnchored &&
				!withAnchored.conflicts.length &&
				equal(withOriginal.local, withAnchored.local)
			);
		};

		if (candidates.length) {
			const candidateIds = new Set(candidates.map((record) => record.writerId));
			const remainingPeers = peers.filter((record) => !candidateIds.has(record.writerId));
			const composed = composePendingKitchenJournalForSync([...candidates, syntheticStep]);
			const uncompactedAll =
				remainingPeers.length === 0
					? composed
					: composePendingKitchenJournalForSync([
							...peers,
							{
								...syntheticStep,
								pending: { ...syntheticStep.pending, base: defaultBaseSource, local: next }
							}
						]);
			if (!composed || composed.conflicts.length > 0 || !uncompactedAll) {
				return {
					foldableAncestors: [],
					supersededPeers: [],
					observedPeers: ancestorPeers,
					alreadyFoldedPeers,
					base: cloneKitchenStateForSync(defaultBaseSource),
					etag: defaultEtag,
					anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
				};
			}
			const previewFoldedFrom = buildFoldedRefs(effectiveOwn, candidates);
			if (baseline) {
				const alignedComposedBase = context.confirmed
					? alignRevertedBaselinePantryQuantities(composed.base, priorLocal, next, baseline.state)
					: composed.base;
				const onBaseline = mergeKitchenStatesForSync(
					alignedComposedBase,
					composed.local,
					baseline.state
				);
				const compactedAnchored =
					remainingPeers.length === 0
						? { base: baseline.state, local: next, conflicts: [] as SyncConflict[] }
						: composePendingKitchenJournalForSync([
								...remainingPeers,
								{
									...syntheticStep,
									pending: {
										...syntheticStep.pending,
										base: baseline.state,
										local: next,
										etag: baseline.etag,
										...(previewFoldedFrom ? { foldedFrom: previewFoldedFrom } : {})
									}
								}
							]);
				const expectedOnBaseline =
					uncompactedAll === composed && alignedComposedBase === composed.base
						? onBaseline
						: mergeKitchenStatesForSync(uncompactedAll.base, uncompactedAll.local, baseline.state);
				if (
					!onBaseline.conflicts.length &&
					equal(onBaseline.state, next) &&
					preservesPeersOnBaseline(remainingPeers, alignedComposedBase) &&
					compactedAnchored &&
					!expectedOnBaseline.conflicts.length &&
					compactedAnchored.conflicts.length === uncompactedAll.conflicts.length &&
					((compactedAnchored.local === next && expectedOnBaseline === onBaseline) ||
						equal(compactedAnchored.local, expectedOnBaseline.state))
				) {
					return {
						foldableAncestors: candidates,
						supersededPeers: [],
						observedPeers: ancestorPeers,
						alreadyFoldedPeers,
						base: cloneKitchenStateForSync(baseline.state),
						etag: baseline.etag,
						anchoredToBaseline: true
					};
				}
			}
			const firstOrdered = composed.ordered[0]?.pending;
			const compactedDirect = composePendingKitchenJournalForSync([
				...remainingPeers,
				{
					...syntheticStep,
					pending: {
						...syntheticStep.pending,
						base: composed.base,
						local: next,
						etag: firstOrdered?.etag ?? defaultEtag,
						...(previewFoldedFrom ? { foldedFrom: previewFoldedFrom } : {})
					}
				}
			]);
			if (
				equal(composed.local, next) &&
				compactedDirect &&
				compactedDirect.conflicts.length === uncompactedAll.conflicts.length &&
				equal(compactedDirect.base, uncompactedAll.base) &&
				equal(compactedDirect.local, uncompactedAll.local)
			) {
				return {
					foldableAncestors: candidates,
					supersededPeers: [],
					observedPeers: ancestorPeers,
					alreadyFoldedPeers,
					base: composed.base,
					etag: firstOrdered?.etag ?? defaultEtag,
					anchoredToBaseline: !!baseline && equal(composed.base, baseline.state)
				};
			}
			return {
				foldableAncestors: [],
				supersededPeers: [],
				observedPeers: ancestorPeers,
				alreadyFoldedPeers,
				base: cloneKitchenStateForSync(defaultBaseSource),
				etag: defaultEtag,
				anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
			};
		}

		if (baseline) {
			if (equal(defaultBaseSource, baseline.state)) {
				return {
					foldableAncestors: [],
					supersededPeers: [],
					observedPeers: ancestorPeers,
					alreadyFoldedPeers,
					base: cloneKitchenStateForSync(baseline.state),
					etag: baseline.etag,
					anchoredToBaseline: true
				};
			}
			const onBaseline = mergeKitchenStatesForSync(defaultBaseSource, next, baseline.state);
			if (
				!onBaseline.conflicts.length &&
				equal(onBaseline.state, next) &&
				preservesPeersOnBaseline(peers, defaultBaseSource)
			) {
				return {
					foldableAncestors: [],
					supersededPeers: [],
					observedPeers: ancestorPeers,
					alreadyFoldedPeers,
					base: cloneKitchenStateForSync(baseline.state),
					etag: baseline.etag,
					anchoredToBaseline: true
				};
			}
		}
		return {
			foldableAncestors: [],
			supersededPeers: [],
			observedPeers: ancestorPeers,
			alreadyFoldedPeers,
			base: cloneKitchenStateForSync(defaultBaseSource),
			etag: defaultEtag,
			anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
		};
	}

	function stage(state: AppState, stageOptions?: StageOptions): void {
		const context = active;
		if (!context || !isActive(context)) return;
		acquireOrRefreshLease();
		const next = clone(state);
		if (!isKitchenStateShape(next)) {
			context.validationError = true;
			context.error = 'The kitchen state is invalid and was not saved.';
			emitStatus(context);
			return;
		}
		const baseline = refreshBaseline(context);
		if (!isKitchenValidationSpied() && !isStructuredCloneSpied()) {
			const donor =
				context.viewState && validatedImmutableRecipes.has(context.viewState.recipes)
					? context.viewState
					: baseline && validatedImmutableRecipes.has(baseline.state.recipes)
						? baseline.state
						: null;
			if (donor && equal(next.recipes, donor.recipes)) {
				next.recipes = donor.recipes;
			}
		}
		const trackedBeforeLoad = context.ownDurable ? clone(context.ownDurable) : null;
		const loaded = loadJournal(context);
		if (loaded.error) context.storageAlert ||= loaded.error;
		if (!contextCanEdit(context, loaded)) {
			const priorError = context.validationError ? '' : context.error;
			context.validationError = false;
			context.pending = null;
			context.pendingDurable = false;
			context.blockedByStorage = loaded.blocked;
			context.conflicts = [];
			context.reviewedEtag = null;
			context.reviewedState = null;
			context.reviewedStateConfirmed = false;
			context.error = loaded.error || context.storageAlert || context.loadError || priorError;
			if (context.viewState && !equal(next, context.viewState)) {
				setContextState(context, context.viewState);
			}
			emitStatus(context);
			return;
		}
		const unfoldedRecords = filterUnfoldedJournalRecords(loaded.records);
		const unfoldedSet = new Set(unfoldedRecords);
		const stageCheckNow = nowOf();
		const alreadyFoldedPeers = loaded.records.filter(
			(record) =>
				record.writerId !== writerId &&
				!unfoldedSet.has(record) &&
				!hasActiveForeignLease(record.writerId, stageCheckNow)
		);
		const own = loaded.records.find((record) => record.writerId === writerId);
		const effectiveOwn = own && unfoldedSet.has(own) ? own : undefined;
		let unacknowledgedVanishedBase: AppState | null = null;
		if (!effectiveOwn && trackedBeforeLoad) {
			const storedConfirmed = readConfirmed(options.storage, context.identity, confirmedCache);
			const lineageStatus = getLineageStatus(context.identity, trackedBeforeLoad.record);
			if (
				lineageStatus === 1 ||
				isAcknowledgedByStoredBaseline(
					context.identity,
					trackedBeforeLoad,
					storedConfirmed,
					unfoldedRecords
				)
			) {
				context.ownDurable = null;
			} else if (
				lineageStatus === 0 ||
				isRecordFoldedInto(trackedBeforeLoad.record, loaded.records)
			) {
				context.ownDurable = null;
			} else {
				unacknowledgedVanishedBase = clone(trackedBeforeLoad.record.pending.base);
			}
		}
		const firstPending = firstActivePending(loaded.records);
		const canFastReuseBase = !isKitchenValidationSpied() && !isStructuredCloneSpied();
		const prevalidatedBaseSource = canFastReuseBase
			? effectiveOwn?.pending.base ||
				unacknowledgedVanishedBase ||
				(!context.viewState ? baseline?.state : null)
			: null;
		const rawBase = prevalidatedBaseSource
			? prevalidatedBaseSource
			: cloneKitchenStateForSync(
					effectiveOwn?.pending.base ||
						unacknowledgedVanishedBase ||
						context.viewState ||
						baseline?.state ||
						createNewUserState(),
					baseline?.state
				);
		const base = prevalidatedBaseSource
			? rawBase
			: canFastReuseBase && baseline?.state && equal(rawBase, baseline.state)
				? rawBase
				: isKitchenState(rawBase)
					? rawBase
					: sanitizeKitchenState(rawBase);
		const conflictSeed = context.reviewedState || baseline?.state || firstPending?.base || base;
		const conflictSeedEtag = baseline?.etag ?? firstPending?.etag ?? null;
		const syncReviewedConflictSeed = (
			conflicts: SyncConflict[],
			currentRecords: PendingJournalRecord[],
			ownUpdatedRecord?: PendingJournalRecord | null
		) => {
			if (!conflicts.length) {
				context.reviewedEtag = null;
				context.reviewedState = null;
				context.reviewedStateConfirmed = false;
				context.reviewedWriters = null;
			} else if (context.reviewedEtag === null) {
				context.reviewedEtag = conflictSeedEtag;
				context.reviewedState = clone(conflictSeed);
				context.reviewedStateConfirmed = Boolean(context.reviewedStateConfirmed || baseline?.etag);
				context.reviewedWriters = captureJournalWriterRefs(currentRecords);
			} else if (ownUpdatedRecord !== undefined && context.reviewedWriters) {
				const foldedByOwn = new Set(
					(ownUpdatedRecord?.pending.foldedFrom ?? []).map((ref) => ref.writerId)
				);
				const withoutOwn = context.reviewedWriters.filter(
					(ref) => ref.writerId !== writerId && !foldedByOwn.has(ref.writerId)
				);
				if (ownUpdatedRecord) {
					const ownRefs = captureJournalWriterRefs([ownUpdatedRecord]);
					context.reviewedWriters = [...withoutOwn, ...ownRefs];
				} else {
					context.reviewedWriters = withoutOwn;
				}
			}
		};
		const isReactiveEcho = Boolean(
			!unacknowledgedVanishedBase && stageOptions?.echo && equal(next, context.viewState)
		);
		const isUnchangedState =
			(!effectiveOwn && !unacknowledgedVanishedBase && equal(next, context.viewState)) ||
			Boolean(
				effectiveOwn &&
				equal(next, effectiveOwn.pending.local) &&
				(context.viewState === null || equal(next, context.viewState))
			);
		if (isReactiveEcho || isUnchangedState) {
			const priorError = context.validationError ? '' : context.error;
			context.validationError = false;
			if (!isReactiveEcho && effectiveOwn) context.viewState = next;
			const merged = updateAggregate(context, loaded, conflictSeed);
			syncReviewedConflictSeed(merged.conflicts, loaded.records);
			context.error =
				loaded.error ||
				context.storageAlert ||
				priorError ||
				(!context.confirmed && !loaded.records.length ? context.loadError : '');
			refreshVerifiedStorageSnapshot(context);
			emitStatus(context);
			return;
		}
		const hasLegacyReference = Boolean(
			context.legacyReference && !isKitchenState(context.legacyReference)
		);
		const reference = hasLegacyReference ? context.legacyReference : rawBase;
		const repairedNext = repairLegacyKitchenState(
			next,
			reference,
			hasLegacyReference ? null : base
		);
		if (!repairedNext) {
			context.validationError = true;
			context.verifiedStorageSnapshot = null;
			context.error = 'The kitchen state is invalid and was not saved.';
			emitStatus(context);
			return;
		}
		const validatedNext = shareStateRefsAgainst(
			baseline?.state ?? base,
			repairedNext,
			baseline?.state ? base : undefined
		);
		const rawViewDiffersFromOwn = Boolean(
			effectiveOwn && context.viewState && !equal(context.viewState, effectiveOwn.pending.local)
		);
		const sanitizedViewState = !context.viewState
			? null
			: !effectiveOwn && !unacknowledgedVanishedBase
				? base
				: !rawViewDiffersFromOwn && effectiveOwn
					? effectiveOwn.pending.local
					: isKitchenStateShape(context.viewState)
						? repairLegacyKitchenState(clone(context.viewState), null, base) ||
							sanitizeKitchenState(clone(context.viewState))
						: null;
		if (
			effectiveOwn &&
			equal(validatedNext, effectiveOwn.pending.local) &&
			(sanitizedViewState === null || equal(validatedNext, sanitizedViewState))
		) {
			const priorError = context.validationError ? '' : context.error;
			context.validationError = false;
			context.viewState = next;
			const merged = updateAggregate(context, loaded, conflictSeed);
			syncReviewedConflictSeed(merged.conflicts, loaded.records);
			context.error =
				loaded.error ||
				context.storageAlert ||
				priorError ||
				(!context.confirmed && !loaded.records.length ? context.loadError : '');
			refreshVerifiedStorageSnapshot(context);
			emitStatus(context);
			return;
		}
		context.validationError = false;

		const hasInFlightSnapshot =
			context.captured?.some((record) => record.writerId === writerId) ?? false;
		const hasPostHandoffView = Boolean(
			!context.syncing &&
			effectiveOwn &&
			sanitizedViewState &&
			!equal(sanitizedViewState, effectiveOwn.pending.local)
		);
		const postHandoff =
			hasPostHandoffView && effectiveOwn && sanitizedViewState
				? derivePostHandoffBase(
						effectiveOwn.pending.base,
						effectiveOwn.pending.local,
						sanitizedViewState,
						validatedNext
					)
				: null;
		const stepBase = postHandoff ? postHandoff.base : base;
		const observedView = sanitizedViewState ?? effectiveOwn?.pending.local ?? stepBase;

		const plan = findCompactionPlan(
			context,
			unfoldedRecords,
			alreadyFoldedPeers,
			effectiveOwn,
			stepBase,
			observedView,
			validatedNext,
			Boolean(postHandoff),
			postHandoff?.needsPeerSupersede ?? false
		);
		const latestBaseline = context.baseline;
		const matchesBaseline =
			!hasInFlightSnapshot &&
			plan.supersededPeers.length === 0 &&
			((plan.anchoredToBaseline &&
				!!latestBaseline &&
				(equal(next, latestBaseline.state) ||
					(validatedNext !== next && equal(validatedNext, latestBaseline.state)))) ||
				(!(plan.anchoredToBaseline && !!latestBaseline) &&
					(equal(next, plan.base) || (validatedNext !== next && equal(validatedNext, plan.base)))));
		if (matchesBaseline) {
			context.deferredRemote = null;
			context.ownDurable = null;
			const toRetire = [
				...(own ? [own] : []),
				...plan.foldableAncestors,
				...plan.alreadyFoldedPeers
			];
			const retireError = retireJournalRecords(
				context,
				toRetire,
				'The reverted offline changes could not be removed from this device.'
			);
			recordLineageForRecords(context.identity, toRetire, 0, effectiveOwn?.pending.foldedFrom);
			const after = loadJournal(context);
			const afterFirst = firstActivePending(after.records);
			const preservedAlert =
				context.storageAlert && context.storageAlert !== STAGE_QUOTA_ALERT
					? context.storageAlert
					: '';
			context.storageAlert = retireError || after.error || preservedAlert;
			context.viewState = next;
			const merged = updateAggregate(
				context,
				after,
				context.reviewedState || latestBaseline?.state || afterFirst?.base || validatedNext
			);
			context.viewState = next;
			syncReviewedConflictSeed(merged.conflicts, after.records, null);
			context.error =
				context.storageAlert ||
				(!context.confirmed && !after.records.length ? context.loadError : '');
			if (!retireError) refreshVerifiedStorageSnapshot(context);
			else context.verifiedStorageSnapshot = null;
			emitStatus(context);
			return;
		}

		const projectedEntries =
			loaded.records.length -
			plan.foldableAncestors.length -
			plan.alreadyFoldedPeers.length +
			(own ? 0 : 1);
		if (!own && projectedEntries > MAX_PENDING_JOURNAL_ENTRIES) {
			context.blockedByStorage = true;
			context.error = `This device has reached its ${MAX_PENDING_JOURNAL_ENTRIES}-writer offline journal limit. Reconnect and sync before making more offline edits.`;
			emitStatus(context);
			return;
		}

		let now = nowOf();
		if (!options.now) {
			for (const record of loaded.records) {
				const observed = Math.max(
					record.pending.updatedAt,
					record.pending.createdAt ?? record.pending.updatedAt
				);
				if (now <= observed) now = observed + 1;
			}
		}
		const ancestorsToRetire = [...plan.foldableAncestors, ...plan.alreadyFoldedPeers];
		const foldedSources = [...ancestorsToRetire, ...plan.supersededPeers];
		const foldedFrom = buildFoldedRefs(own, foldedSources);
		const observedForTimestamp = [
			...plan.observedPeers,
			...ancestorsToRetire,
			...plan.supersededPeers
		];
		const maxObservedPeerTime = observedForTimestamp.reduce(
			(max, record) =>
				Math.max(
					max,
					record.pending.updatedAt,
					record.pending.createdAt ?? record.pending.updatedAt
				),
			-Infinity
		);
		const priorCreatedAt = effectiveOwn?.pending.createdAt;
		const nextCreatedAt =
			priorCreatedAt === undefined
				? maxObservedPeerTime >= now
					? maxObservedPeerTime + 1
					: now
				: maxObservedPeerTime >= priorCreatedAt
					? Math.max(now, maxObservedPeerTime + 1)
					: priorCreatedAt;
		const nextUpdatedAt = Math.max(now, nextCreatedAt);
		const pending: PendingKitchen = {
			userId: context.identity.userId,
			householdId: context.identity.householdId,
			base: plan.base,
			local: validatedNext,
			etag: plan.etag,
			createdAt: nextCreatedAt,
			updatedAt: nextUpdatedAt,
			writerId,
			writeId: randomId(),
			...(foldedFrom ? { foldedFrom } : {})
		};
		context.deferredRemote = null;
		context.viewState = next;
		context.viewEtag = null;
		let durable = false;
		let persistenceError = '';
		try {
			if (enumerableStorage(options.storage)) {
				writePendingJournalOwned(options.storage, pending, {
					prevalidated: true,
					alreadyIsolated: true,
					slotCache
				});
			} else {
				// Minimal Storage shims retain the single-slot legacy format; real localStorage journals
				// use one full snapshot per writer to avoid doubling storage usage.
				writePendingOwned(options.storage, pending, {
					prevalidated: true,
					alreadyIsolated: true,
					slotCache
				});
			}
			durable = true;
		} catch {
			persistenceError = STAGE_QUOTA_ALERT;
		}
		const journalStorageKey = enumerableStorage(options.storage)
			? `flavorithm-pending-journal:v1:${encodeURIComponent(context.identity.userId)}:${encodeURIComponent(context.identity.householdId)}:${encodeURIComponent(writerId)}`
			: `flavorithm-pending:${context.identity.userId}:${context.identity.householdId}`;
		const ownRecord: PendingJournalRecord = {
			writerId,
			pending,
			keys: [
				{
					key: journalStorageKey,
					pending
				}
			]
		};
		if (durable) {
			let stageSnapshotOverride: AppState | null | undefined = undefined;
			try {
				if (options.getState() === state) {
					stageSnapshotOverride = next;
				}
			} catch {
				stageSnapshotOverride = null;
			}
			rememberRecord(context, ownRecord, true, stageSnapshotOverride);
			if (ancestorsToRetire.length || context.retiredRecords.length) {
				const retireError = retireJournalRecords(
					context,
					ancestorsToRetire,
					'Compacted offline journal entries could not be retired on this device.'
				);
				if (retireError) persistenceError ||= retireError;
			}
		} else {
			rememberRecord(context, ownRecord, false);
		}
		const retiredSet = ancestorsToRetire.length ? new Set(ancestorsToRetire) : null;
		const canSynthesizeSingleSlotAfter =
			durable &&
			!persistenceError &&
			!loaded.error &&
			context.retiredRecords.length === 0 &&
			!isKitchenValidationSpied() &&
			!isStructuredCloneSpied() &&
			loaded.records.every(
				(record) => record.writerId === writerId || Boolean(retiredSet?.has(record))
			);
		let after: LoadedJournal | null = null;
		if (canSynthesizeSingleSlotAfter) {
			try {
				const rawWritten = options.storage.getItem(journalStorageKey);
				if (rawWritten !== null) {
					after = {
						records: [
							{
								writerId,
								pending,
								keys: [{ key: journalStorageKey, pending, raw: rawWritten }]
							}
						],
						durable: true,
						blocked: false,
						error: ''
					};
				}
			} catch {
				after = null;
			}
		}
		if (!after) {
			after = loadJournal(context);
		}
		const afterFirst = firstActivePending(after.records);
		const preservedAlert =
			context.storageAlert && context.storageAlert !== STAGE_QUOTA_ALERT
				? context.storageAlert
				: '';
		context.storageAlert =
			persistenceError || (durable ? after.error || preservedAlert : context.storageAlert);
		const aggregate = updateAggregate(
			context,
			after,
			context.reviewedState || latestBaseline?.state || afterFirst?.base || base
		);
		// Stage is driven by the UI's current state. Keep it as the view even if a different tab has
		// additional queued deltas that are not reflected in this tab yet.
		context.viewState = next;
		context.error = persistenceError || after.error || context.storageAlert;
		if (aggregate.conflicts.length) context.conflicts = clone(aggregate.conflicts);
		syncReviewedConflictSeed(aggregate.conflicts, after.records, ownRecord);
		if (durable && !persistenceError) refreshVerifiedStorageSnapshot(context);
		else context.verifiedStorageSnapshot = null;
		emitStatus(context);
	}

	function invalidateStorageSnapshot(key: string | null): void {
		const confirmedCache = sharedConfirmedCaches.get(options.storage);
		if (key === null) {
			confirmedCache?.clear();
		} else if (active && key === confirmedKey(active.identity)) {
			confirmedCache?.delete(key);
		}
		if (!active?.verifiedStorageSnapshot) return;
		const { identity } = active;
		if (
			key === null ||
			key === confirmedKey(identity) ||
			key === legacyPendingKey(identity) ||
			key === syncLineageKey(identity) ||
			key.startsWith(pendingJournalPrefix(identity))
		) {
			active.verifiedStorageSnapshot = null;
		}
	}

	function refreshLease(refreshOptions?: RefreshLeaseOptions): void {
		if (!options.getUser()) {
			if (leaseHeld) releaseLease();
			return;
		}
		if (!leaseHeld && !active) return;
		acquireOrRefreshLease(true);
		if (refreshOptions?.reconcileDurable === false) return;
		if (restagingFromWake || !active || !isActive(active) || active.syncing || active.loading) {
			return;
		}
		if (isVerifiedStorageSnapshotUnchanged(active)) {
			return;
		}
		if (!active.ownDurable) {
			if (!enumerableStorage(options.storage)) return;
			const baseline = refreshBaseline(active);
			const loaded = loadJournal(active, { bypassSlotCache: true });
			syncInitialOwnDurable(active, loaded);
			if (loaded.records.length > 0 || active.hasPendingRecords) {
				const priorSyncError =
					!active.validationError && active.error && active.error !== active.storageAlert
						? active.error
						: '';
				const firstPending = firstActivePending(loaded.records);
				const seed =
					active.reviewedState ||
					baseline?.state ||
					firstPending?.base ||
					active.provisionalBase ||
					createUnhydratedState();
				const merged = updateAggregate(active, loaded, seed);
				if (!merged.conflicts.length) {
					active.reviewedEtag = null;
					active.reviewedState = null;
					active.reviewedStateConfirmed = false;
					active.reviewedWriters = null;
				}
				if (!active.error && priorSyncError && loaded.records.length) {
					active.error = priorSyncError;
				}
				refreshVerifiedStorageSnapshot(active);
				emitStatus(active);
			} else {
				if (loaded.error) {
					active.storageAlert ||= loaded.error;
					active.error = active.storageAlert;
					emitStatus(active);
				}
				refreshVerifiedStorageSnapshot(active);
			}
			return;
		}
		const tracked = clone(active.ownDurable);
		const durable = readPendingJournalForSync(options.storage, active.user);
		const activeDurable = durable.records.filter(
			(record) =>
				getLineageStatus(active!.identity, record) === null &&
				!active!.retiredRecords.some(
					(retired) =>
						retired.writerId === record.writerId && sameVersion(retired.pending, record.pending)
				)
		);
		const unfolded = filterUnfoldedJournalRecords(activeDurable);
		const matchingUnfolded =
			unfolded.find(
				(record) =>
					record.writerId === tracked.record.writerId &&
					sameVersion(record.pending, tracked.record.pending)
			) ?? unfolded.find((record) => record.writerId === writerId);
		if (matchingUnfolded) {
			const priorSyncError =
				!active.validationError && active.error && active.error !== active.storageAlert
					? active.error
					: '';
			const baseline = refreshBaseline(active);
			const loaded = loadJournal(active, { bypassSlotCache: true });
			if (!sameVersion(matchingUnfolded.pending, tracked.record.pending)) {
				active.ownDurable.record = clone(matchingUnfolded);
			}
			const firstPending = firstActivePending(loaded.records);
			const seed =
				active.reviewedState ||
				baseline?.state ||
				firstPending?.base ||
				active.provisionalBase ||
				createUnhydratedState();
			const merged = updateAggregate(active, loaded, seed);
			if (!merged.conflicts.length) {
				active.reviewedEtag = null;
				active.reviewedState = null;
				active.reviewedStateConfirmed = false;
				active.reviewedWriters = null;
			}
			if (!active.error && priorSyncError && loaded.records.length) {
				active.error = priorSyncError;
			}
			refreshVerifiedStorageSnapshot(active);
			emitStatus(active);
			return;
		}
		const storedConfirmed = readConfirmed(options.storage, active.identity);
		const lineageStatus = getLineageStatus(active.identity, tracked.record);
		const acknowledged =
			lineageStatus === 1 ||
			isAcknowledgedByStoredBaseline(active.identity, tracked, storedConfirmed, unfolded);
		if (acknowledged || lineageStatus === 0 || isRecordFoldedInto(tracked.record, activeDurable)) {
			const baseline = refreshBaseline(active);
			const loaded = loadJournal(active, { bypassSlotCache: true });
			if (acknowledged || !loaded.records.length) {
				active.ownDurable = null;
			}
			const firstPending = firstActivePending(loaded.records);
			const seed =
				active.reviewedState ||
				baseline?.state ||
				firstPending?.base ||
				active.provisionalBase ||
				createUnhydratedState();
			const merged = updateAggregate(active, loaded, seed);
			if (!merged.conflicts.length) {
				active.reviewedEtag = null;
				active.reviewedState = null;
				active.reviewedStateConfirmed = false;
				active.reviewedWriters = null;
			}
			refreshVerifiedStorageSnapshot(active);
			emitStatus(active);
			return;
		}
		const liveState = safeReadGetState();
		const hasNewLiveEdit =
			liveState !== null &&
			(tracked.getStateAtStage === null || !equal(liveState, tracked.getStateAtStage));
		const candidateState = hasNewLiveEdit
			? liveState
			: clone(active.viewState ?? tracked.record.pending.local);
		restagingFromWake = true;
		try {
			writerMemory(active).delete(writerId);
			active.ownDurable = null;
			active.viewState = clone(tracked.record.pending.base);
			stage(candidateState);
		} finally {
			restagingFromWake = false;
		}
	}

	function queueFollowUpSync(
		context: ActiveContext,
		prefer?: 'local' | 'remote',
		expectedEtag?: string | null
	): Promise<void> {
		const pinnedExpectedEtag =
			prefer !== undefined
				? expectedEtag !== undefined
					? expectedEtag
					: context.reviewedEtag
				: undefined;
		const hasPinnedWriters = prefer !== undefined && context.reviewedWriters !== null;
		const pinnedWriters = hasPinnedWriters ? clone(context.reviewedWriters) : undefined;
		if (context.queuedSync) {
			if (prefer !== undefined) {
				context.queuedSync.prefer = prefer;
				context.queuedSync.expectedEtag = pinnedExpectedEtag;
				context.queuedSync.hasExplicitExpectedEtag = true;
				context.queuedSync.pinnedWriters = pinnedWriters;
				context.queuedSync.hasPinnedWriters = hasPinnedWriters;
			}
			return context.queuedSync.promise;
		}
		let resolve!: () => void;
		const promise = new Promise<void>((res) => {
			resolve = res;
		});
		context.queuedSync = {
			prefer,
			expectedEtag: pinnedExpectedEtag,
			hasExplicitExpectedEtag: prefer !== undefined,
			pinnedWriters,
			hasPinnedWriters,
			promise,
			resolve
		};
		return promise;
	}

	function takeQueuedSync(context: ActiveContext): QueuedSyncPass | null {
		const queued = context.queuedSync;
		context.queuedSync = null;
		return queued;
	}

	async function runSync(
		prefer?: 'local' | 'remote',
		expectedEtag?: string | null,
		continuationDepth = 0,
		followUpMeta?: {
			priorError?: string;
			pinnedWriters?: FoldedJournalRef[] | null;
			hasPinnedWriters?: boolean;
		}
	): Promise<void> {
		const context = active;
		if (!context || !isActive(context)) return;
		if (context.syncing || context.queuedSync) {
			return queueFollowUpSync(context, prefer, expectedEtag);
		}
		acquireOrRefreshLease();
		const baseline = refreshBaseline(context);
		const loaded = loadJournal(context);
		const persistentAlert =
			(loaded.error && loaded.error !== STAGE_QUOTA_ALERT ? loaded.error : '') ||
			(context.storageAlert && context.storageAlert !== STAGE_QUOTA_ALERT
				? context.storageAlert
				: '');
		if (loaded.error) context.storageAlert ||= loaded.error;
		if (!loaded.records.length) {
			const preservedPostSaveError =
				followUpMeta?.priorError ||
				(followUpMeta && context.confirmed && context.error ? context.error : '');
			context.memoizedAggregate = null;
			context.hasPendingRecords = false;
			context.pendingDurable = false;
			context.blockedByStorage = !!loaded.error;
			context.conflicts = [];
			context.reviewedEtag = null;
			context.reviewedState = null;
			context.reviewedStateConfirmed = false;
			context.reviewedWriters = null;
			if (
				!context.confirmed &&
				(!loaded.error || loaded.error.includes('quarantined')) &&
				(!context.storageAlert || context.storageAlert.includes('quarantined'))
			) {
				context.syncing = true;
				context.error = '';
				emitStatus(context);
				try {
					const raw = options.transport(clone(context.user));
					if (
						raw.identity.userId !== context.identity.userId ||
						raw.identity.householdId !== context.identity.householdId
					) {
						throw Object.assign(
							new Error('The sync connection belongs to a different account or household.'),
							{ status: 409 }
						);
					}
					const remote = await raw.get();
					if (!isActive(context)) return;
					if (
						(remote.userId !== undefined && remote.userId !== context.identity.userId) ||
						(remote.householdId !== undefined &&
							remote.householdId !== context.identity.householdId)
					) {
						throw Object.assign(
							new Error('The loaded kitchen belongs to a different account or household.'),
							{ status: 409 }
						);
					}
					if (!isKitchenState(remote.state) && !isKitchenStateShape(remote.state)) {
						throw new Error('Could not load a valid kitchen state from the server.');
					}
					context.syncing = false;
					initialize(context.user, remote.state, remote.etag);
					return;
				} catch (error) {
					if (isActive(context)) {
						const message = error instanceof Error ? error.message : 'Could not load your kitchen.';
						context.syncing = false;
						context.loading = false;
						context.loadError = message;
						context.error =
							context.storageAlert && !message.includes(context.storageAlert)
								? `${context.storageAlert} ${message}`
								: message;
						emitStatus(context);
					}
					return;
				}
			}
			context.error =
				loaded.error ||
				context.storageAlert ||
				preservedPostSaveError ||
				(!context.confirmed ? context.loadError : '');
			if (!preservedPostSaveError) refreshVerifiedStorageSnapshot(context);
			else context.verifiedStorageSnapshot = null;
			emitStatus(context);
			return;
		}
		const firstPending = firstActivePending(loaded.records) ?? loaded.records[0].pending;
		const seed = baseline?.state || firstPending.base || createNewUserState();
		computeAggregateStates(context, loaded.records, seed);
		context.hasPendingRecords = true;
		context.pendingDurable = loaded.durable;
		context.blockedByStorage = loaded.blocked;
		const captured = clone(loaded.records);
		const syncRecords = clone(captured);
		const pinnedEtag = prefer
			? expectedEtag !== undefined
				? expectedEtag
				: context.reviewedEtag
			: undefined;
		const pinnedWriters = prefer
			? followUpMeta?.hasPinnedWriters
				? (followUpMeta.pinnedWriters ?? null)
				: context.reviewedWriters
					? clone(context.reviewedWriters)
					: null
			: undefined;
		context.captured = captured;
		context.deferredRemote = null;
		context.syncing = true;
		context.error = '';
		emitStatus(context);
		let shouldContinue = false;
		let saved = false;
		let staleChoiceRejected = false;
		let putSent = false;
		let checkedRemote = false;
		let savedEtag: string | null = null;
		let savedState: AppState | null = null;
		try {
			const raw = options.transport(clone(context.user));
			if (
				raw.identity.userId !== context.identity.userId ||
				raw.identity.householdId !== context.identity.householdId
			) {
				throw Object.assign(
					new Error('The sync connection belongs to a different account or household.'),
					{ status: 409 }
				);
			}
			const identity = { ...raw.identity };
			const guarded: KitchenTransport = {
				identity,
				get: async () => {
					if (!isActive(context))
						throw Object.assign(new Error('Kitchen account changed.'), { status: 409 });
					const result = await raw.get();
					if (!isActive(context))
						throw Object.assign(new Error('Kitchen account changed.'), { status: 409 });
					checkedRemote = true;
					if (prefer && pinnedWriters !== undefined) {
						const latestLoaded = loadJournal(context);
						if (!matchesReviewedJournalWriters(latestLoaded.records, pinnedWriters)) {
							syncRecords.splice(0, syncRecords.length, ...clone(latestLoaded.records));
						}
					}
					return { ...result, state: clone(result.state) };
				},
				put: async (state, etag) => {
					if (!isActive(context))
						throw Object.assign(new Error('Kitchen account changed.'), { status: 409 });
					try {
						const result = await raw.put(state, etag);
						putSent = true;
						if (!isActive(context))
							throw Object.assign(new Error('Kitchen account changed.'), { status: 409 });
						return { ...result, state: clone(result.state) };
					} catch (error) {
						if ((error as { status?: number })?.status !== 412) putSent = true;
						if (!isActive(context))
							throw Object.assign(new Error('Kitchen account changed.'), { status: 409 });
						throw error;
					}
				}
			};
			const unfoldedCaptured = filterUnfoldedJournalRecords(captured);
			const activeCaptured = unfoldedCaptured.length ? unfoldedCaptured : captured;
			const canUseConfirmedBaseline =
				context.baseline !== null &&
				!activeCaptured.some(
					(record) =>
						typeof record.pending.etag === 'string' &&
						record.pending.etag.trim().length > 0 &&
						record.pending.etag !== context.baseline!.etag &&
						record.pending.updatedAt > context.baseline!.updatedAt
				);
			const result = await syncPendingKitchenJournal(syncRecords, guarded, prefer, pinnedEtag, {
				baseline:
					canUseConfirmedBaseline && context.baseline
						? {
								state: cloneKitchenStateForSync(context.baseline.state),
								etag: context.baseline.etag
							}
						: null,
				reviewedWriters: pinnedWriters
			});
			if (!isActive(context)) return;
			if (!result.saved) {
				shouldContinue = false;
				staleChoiceRejected = !!result.staleEtag;
				let retireRevertError = '';
				if (!putSent) {
					const current = loadJournal(context);
					const own = current.records.find((record) => record.writerId === writerId);
					if (own && equal(own.pending.local, own.pending.base)) {
						const toRetire = recordsToRetireWith(current.records, own);
						retireRevertError = retireJournalRecords(
							context,
							toRetire,
							'The reverted offline changes could not be removed from this device.'
						);
						recordLineageForRecords(context.identity, toRetire, 0, own.pending.foldedFrom);
					}
				}
				const after = loadJournal(context);
				const afterPersistent = after.error && after.error !== STAGE_QUOTA_ALERT ? after.error : '';
				const alert = retireRevertError || afterPersistent || persistentAlert || after.error;
				context.storageAlert = alert;
				if (!after.records.length) {
					context.memoizedAggregate = null;
					context.hasPendingRecords = false;
					context.pendingDurable = false;
					context.blockedByStorage = !!after.error;
					context.conflicts = [];
					context.reviewedEtag = null;
					context.reviewedState = null;
					context.reviewedStateConfirmed = false;
					context.reviewedWriters = null;
					context.error = alert || (!context.confirmed ? context.loadError : '');
					if (!retireRevertError) refreshVerifiedStorageSnapshot(context);
					else context.verifiedStorageSnapshot = null;
					return;
				}
				const recomputed = result.remoteState
					? computeAggregateStates(context, after.records, result.remoteState)
					: {
							defaultState: result.state,
							localState: result.state,
							conflicts: result.conflicts
						};
				context.pendingDurable = after.durable;
				context.blockedByStorage = after.blocked;
				context.conflicts = clone(recomputed.conflicts);
				context.reviewedEtag = recomputed.conflicts.length ? result.etag : null;
				context.reviewedState =
					recomputed.conflicts.length && result.remoteState ? clone(result.remoteState) : null;
				context.reviewedStateConfirmed = Boolean(
					recomputed.conflicts.length && result.etag && result.remoteState
				);
				context.reviewedWriters = recomputed.conflicts.length
					? captureJournalWriterRefs(after.records)
					: null;
				context.hasPendingRecords = after.records.length > 0;
				if (result.staleEtag) {
					context.error = recomputed.conflicts.length
						? 'Your household updated while you were reviewing changes. Review the latest conflicts and choose again.'
						: 'Your household updated before your choice could be applied. Retry sync to save your changes.';
				} else if (recomputed.conflicts.length) {
					context.error = 'Resolve the kitchen conflicts before syncing these changes.';
				} else {
					context.error = alert;
					if (continuationDepth < MAX_SYNC_CONTINUATIONS) {
						shouldContinue = true;
					} else {
						context.error ||= 'Kitchen changes are updating rapidly. Retry sync to finish saving.';
					}
				}
				if (!retireRevertError && !shouldContinue) refreshVerifiedStorageSnapshot(context);
				else context.verifiedStorageSnapshot = null;
				return;
			}
			context.confirmed = true;
			context.loading = false;
			context.loadError = '';
			saved = true;
			savedEtag = result.etag;
			savedState = clone(result.state);
			// Failure ordering after server acknowledgement:
			// 1. Write the new confirmed baseline first so a crash before journal cleanup never drops
			//    acknowledged edits between journal removal and baseline persistence.
			// 2. Retire acknowledged journal entries (and suppress any key whose removeItem threw or
			//    silently no-opped so sync cannot re-send an acknowledged version in a loop).
			// 3. If step 1 failed due to tight storage quota, retry saveBaseline now that journal space
			//    has been freed; if it still fails, drop any stale confirmed cache so an offline reload
			//    cannot silently revert to an older pre-save baseline.
			let baselineSaveError = '';
			try {
				saveBaseline(context, result.state, result.etag);
			} catch {
				baselineSaveError =
					'The server saved these changes, but the confirmed state could not be saved on this device.';
			}
			const retireError = retireJournalRecords(
				context,
				captured,
				'The server saved these changes, but acknowledged journal entries could not be retired.'
			);
			if (baselineSaveError) {
				try {
					saveBaseline(context, result.state, result.etag);
					baselineSaveError = '';
				} catch {
					try {
						const ck = confirmedKey(context.identity);
						options.storage.removeItem(ck);
						confirmedCache.delete(ck);
					} catch {
						// Ignore blocked or read-only storage when evicting stale confirmed state.
					}
				}
			}
			recordLineageForRecords(context.identity, captured, 1);
			let remaining = loadJournal(context);
			const rebaseError = rebaseNewerWriterRecords(
				context,
				captured,
				remaining.records,
				result.state,
				result.etag
			);
			remaining = loadJournal(context);
			const remainingPersistent =
				remaining.error && remaining.error !== STAGE_QUOTA_ALERT ? remaining.error : '';
			const afterSaveError =
				baselineSaveError || retireError || rebaseError || remainingPersistent || persistentAlert;
			context.storageAlert = afterSaveError || remaining.error;
			const merged = updateAggregate(context, remaining, result.state);
			if (remaining.records.length) {
				context.viewState = clone(merged.state);
				context.viewEtag = null;
				context.error = afterSaveError || remaining.error;
				setContextState(context, merged.state);
				const hasNewerRecords = remaining.records.some(
					(record) =>
						!captured.some(
							(done) =>
								done.writerId === record.writerId && sameVersion(done.pending, record.pending)
						)
				);
				if (merged.conflicts.length) {
					shouldContinue = false;
					context.error =
						'Newer offline edits overlap saved changes. Review the conflicts before syncing.';
				} else if (hasNewerRecords && continuationDepth < MAX_SYNC_CONTINUATIONS) {
					shouldContinue = true;
				} else if (hasNewerRecords) {
					shouldContinue = false;
					context.error ||= 'Kitchen changes are updating rapidly. Retry sync to finish saving.';
				}
			} else {
				context.memoizedAggregate = null;
				context.hasPendingRecords = false;
				context.pendingDurable = false;
				context.blockedByStorage = !!remaining.error;
				context.conflicts = [];
				context.viewState = clone(result.state);
				context.viewEtag = result.etag;
				context.error = afterSaveError || remaining.error;
				if (!readQuarantinedJournal(options.storage, context.user).length) {
					sessionBackups.delete(context.key);
				}
				setContextState(context, result.state);
			}
			recordChecked(context, nowOf(), result.etag);
			if (!afterSaveError && !shouldContinue) refreshVerifiedStorageSnapshot(context);
			else context.verifiedStorageSnapshot = null;
		} catch (error) {
			shouldContinue = false;
			if (isActive(context)) {
				const syncError =
					error instanceof Error ? error.message : 'Could not sync offline changes.';
				let retireRevertError = '';
				let retiredOwn = false;
				if (!putSent) {
					const current = loadJournal(context);
					const own = current.records.find((record) => record.writerId === writerId);
					if (own && equal(own.pending.local, own.pending.base)) {
						retiredOwn = true;
						const toRetire = recordsToRetireWith(current.records, own);
						retireRevertError = retireJournalRecords(
							context,
							toRetire,
							'The reverted offline changes could not be removed from this device.'
						);
						recordLineageForRecords(context.identity, toRetire, 0, own.pending.foldedFrom);
					}
				}
				if (retiredOwn) {
					const after = loadJournal(context);
					const afterPersistent =
						after.error && after.error !== STAGE_QUOTA_ALERT ? after.error : '';
					const alert = retireRevertError || afterPersistent || persistentAlert || after.error;
					context.storageAlert = alert;
					if (!after.records.length) {
						context.memoizedAggregate = null;
						context.hasPendingRecords = false;
						context.pendingDurable = false;
						context.blockedByStorage = !!after.error;
						context.conflicts = [];
						context.reviewedEtag = null;
						context.reviewedState = null;
						context.reviewedStateConfirmed = false;
						context.reviewedWriters = null;
						context.error = alert || (!context.confirmed ? context.loadError || syncError : '');
					} else {
						const latestBaseline = refreshBaseline(context);
						const afterFirst = firstActivePending(after.records) ?? after.records[0]?.pending;
						const fallbackSeed =
							context.reviewedState ||
							latestBaseline?.state ||
							afterFirst?.base ||
							createNewUserState();
						const merged = updateAggregate(context, after, fallbackSeed);
						if (!merged.conflicts.length) {
							context.reviewedEtag = null;
							context.reviewedState = null;
							context.reviewedStateConfirmed = false;
							context.reviewedWriters = null;
						} else if (context.reviewedWriters !== null) {
							context.reviewedWriters = captureJournalWriterRefs(after.records);
						}
						context.error = alert || syncError;
					}
					if (!retireRevertError) refreshVerifiedStorageSnapshot(context);
					else context.verifiedStorageSnapshot = null;
				} else {
					context.verifiedStorageSnapshot = null;
					context.error = syncError;
				}
			}
		} finally {
			context.captured = null;
			if (!isActive(context)) {
				settleQueuedSync(context);
			} else {
				if (saved) {
					context.reviewedEtag = context.conflicts.length ? savedEtag : null;
					context.reviewedState = context.conflicts.length && savedState ? clone(savedState) : null;
					context.reviewedStateConfirmed = Boolean(
						context.conflicts.length && savedEtag && savedState
					);
					context.reviewedWriters = context.conflicts.length
						? captureJournalWriterRefs(loadJournal(context).records)
						: null;
				} else if (checkedRemote) {
					recordChecked(context, nowOf(), context.baseline?.etag ?? null);
				}
				context.syncing = false;
				emitStatus(context);
				const queued = takeQueuedSync(context);
				if (queued) {
					const canRunFollowUp =
						isActive(context) &&
						(queued.prefer !== undefined || !staleChoiceRejected) &&
						(queued.prefer !== undefined || continuationDepth < MAX_SYNC_CONTINUATIONS);
					if (!canRunFollowUp) {
						if (
							isActive(context) &&
							continuationDepth >= MAX_SYNC_CONTINUATIONS &&
							queued.prefer === undefined &&
							context.hasPendingRecords &&
							!context.error
						) {
							context.error = 'Kitchen changes are updating rapidly. Retry sync to finish saving.';
							emitStatus(context);
						}
						queued.resolve();
					} else {
						const nextDepth = queued.prefer !== undefined ? 0 : continuationDepth + 1;
						const priorError = context.error;
						void runSync(
							queued.prefer,
							queued.hasExplicitExpectedEtag ? queued.expectedEtag : undefined,
							nextDepth,
							{
								priorError,
								pinnedWriters: queued.pinnedWriters,
								hasPinnedWriters: queued.hasPinnedWriters
							}
						).finally(() => queued.resolve());
					}
				} else if (
					!context.syncing &&
					shouldContinue &&
					context.hasPendingRecords &&
					!context.conflicts.length
				) {
					void runSync(undefined, undefined, continuationDepth + 1);
				}
			}
		}
	}

	function sync(prefer?: 'local' | 'remote', expectedEtag?: string | null): Promise<void> {
		if (active && isActive(active) && (active.syncing || active.queuedSync)) {
			return queueFollowUpSync(active, prefer, expectedEtag);
		}
		return runSync(prefer, expectedEtag, 0);
	}

	function applyConfirmedRemote(
		context: ActiveContext,
		rawRemote: AppState,
		normalizedRemote: AppState,
		etag: string,
		checkedAt: number
	): void {
		let baselineError = '';
		try {
			saveBaseline(context, rawRemote, etag);
		} catch {
			baselineError = 'The confirmed kitchen could not be saved for offline use.';
		}
		if (normalizedRemote !== rawRemote) context.legacyReference = clone(rawRemote);
		context.confirmed = true;
		context.loading = false;
		context.loadError = '';
		context.deferredRemote = null;
		context.pending = null;
		context.pendingDurable = false;
		context.conflicts = [];
		context.reviewedEtag = null;
		context.reviewedState = null;
		context.reviewedWriters = null;
		context.viewState = clone(normalizedRemote);
		context.viewEtag = etag;
		const preservedAlert =
			context.storageAlert && context.storageAlert !== STAGE_QUOTA_ALERT
				? context.storageAlert
				: '';
		context.storageAlert = baselineError || preservedAlert;
		context.error = context.storageAlert;
		if (!baselineError) refreshVerifiedStorageSnapshot(context);
		else context.verifiedStorageSnapshot = null;
		setContextState(context, normalizedRemote);
		recordChecked(context, checkedAt, etag);
		emitStatus(context);
	}

	function flushDeferredOnContext(context: ActiveContext, canReplaceFn?: () => boolean): boolean {
		if (!context.deferredRemote || !isActive(context) || context.syncing || context.loading) {
			return false;
		}
		const canReplace = canReplaceFn ?? options.canReplaceState;
		if (canReplace && !canReplace()) return false;
		const loaded = loadJournal(context);
		if (
			loaded.records.length > 0 ||
			(context.conflicts.length > 0 && context.reviewedEtag !== null)
		) {
			context.deferredRemote = null;
			return false;
		}
		const deferred = context.deferredRemote;
		context.deferredRemote = null;
		applyConfirmedRemote(
			context,
			deferred.rawState,
			deferred.state,
			deferred.etag,
			context.lastCheckedAt ?? nowOf()
		);
		return true;
	}

	function flushDeferredRevalidation(flushOptions?: { canReplaceState?: () => boolean }): boolean {
		if (!active || !isActive(active)) return false;
		return flushDeferredOnContext(active, flushOptions?.canReplaceState);
	}

	function lastCheckedAt(): number | null {
		if (!active || !isActive(active)) return null;
		return active.lastCheckedAt;
	}

	async function revalidate(revalidateOptions?: RevalidateOptions): Promise<RevalidateResult> {
		const context = active;
		if (!context || !isActive(context) || context.loading) {
			return { checked: false, updated: false, deferred: false };
		}
		const force = Boolean(revalidateOptions?.force);
		const canReplaceFn = revalidateOptions?.canReplaceState ?? options.canReplaceState;
		if (context.inFlightRevalidate) {
			if (force) context.inFlightRevalidate.forceReplace = true;
			if (revalidateOptions?.canReplaceState) {
				context.inFlightRevalidate.canReplaceState = revalidateOptions.canReplaceState;
			}
			return context.inFlightRevalidate.promise;
		}
		if (context.syncing) {
			if (force) {
				const loadedDuringSync = loadJournal(context);
				if (
					loadedDuringSync.records.length > 0 &&
					!(context.conflicts.length > 0 && context.reviewedEtag !== null)
				) {
					await runSync();
					return { checked: true, updated: true, deferred: false };
				}
			}
			return { checked: false, updated: false, deferred: false };
		}
		const nowBefore = nowOf();
		if (
			!force &&
			context.confirmed &&
			context.lastRevalidatedAt !== null &&
			nowBefore - context.lastRevalidatedAt < revalidateCooldownMs
		) {
			if (context.deferredRemote && flushDeferredOnContext(context, canReplaceFn)) {
				return { checked: false, updated: true, deferred: false };
			}
			return {
				checked: false,
				updated: false,
				deferred: Boolean(context.deferredRemote)
			};
		}
		acquireOrRefreshLease();
		const fastCleanSnapshot =
			isVerifiedStorageSnapshotUnchanged(context) &&
			context.pending === null &&
			context.verifiedStorageSnapshot?.journalKeys.size === 0 &&
			context.verifiedStorageSnapshot?.legacyRaw === null &&
			(memoryRecords.get(context.key)?.size ?? 0) === 0;
		const baselineBefore = fastCleanSnapshot ? context.baseline : refreshBaseline(context);
		const loadedBefore: LoadedJournal = fastCleanSnapshot
			? { records: [], durable: true, blocked: false, error: '' }
			: loadJournal(context);
		if (loadedBefore.error) context.storageAlert ||= loadedBefore.error;
		if (
			loadedBefore.records.length > 0 &&
			context.conflicts.length > 0 &&
			context.reviewedEtag !== null
		) {
			return { checked: false, updated: false, deferred: false };
		}
		if (loadedBefore.records.length > 0) {
			const allowReplace = force || !canReplaceFn || canReplaceFn();
			if (!allowReplace) {
				return { checked: false, updated: false, deferred: true };
			}
			const prevEtag = baselineBefore?.etag ?? null;
			await runSync();
			const afterBaseline = active === context ? refreshBaseline(context) : null;
			return {
				checked: true,
				updated: Boolean(afterBaseline && afterBaseline.etag !== prevEtag),
				deferred: false
			};
		}

		const tracker: InFlightRevalidate = {
			promise: Promise.resolve({ checked: false, updated: false, deferred: false }),
			forceReplace: force,
			canReplaceState: revalidateOptions?.canReplaceState
		};
		const runPull = async (): Promise<RevalidateResult> => {
			try {
				const raw = options.transport({ ...context.user });
				if (
					raw.identity.userId !== context.identity.userId ||
					raw.identity.householdId !== context.identity.householdId
				) {
					throw Object.assign(
						new Error('The sync connection belongs to a different account or household.'),
						{ status: 409 }
					);
				}
				const remote = await raw.get();
				if (!isActive(context)) {
					return { checked: false, updated: false, deferred: false };
				}
				if (
					remote.userId !== context.identity.userId ||
					remote.householdId !== context.identity.householdId
				) {
					throw Object.assign(
						new Error('The sync connection belongs to a different account or household.'),
						{ status: 409 }
					);
				}
				const checkedNow = nowOf();
				const fastCleanAfter =
					isVerifiedStorageSnapshotUnchanged(context) &&
					context.pending === null &&
					context.verifiedStorageSnapshot?.journalKeys.size === 0 &&
					context.verifiedStorageSnapshot?.legacyRaw === null &&
					(memoryRecords.get(context.key)?.size ?? 0) === 0;
				const latestBaseline = fastCleanAfter ? context.baseline : refreshBaseline(context);
				const latestLoaded: LoadedJournal = fastCleanAfter
					? { records: [], durable: true, blocked: false, error: '' }
					: loadJournal(context);
				if (latestLoaded.error) context.storageAlert ||= latestLoaded.error;
				if (latestLoaded.records.length > 0) {
					if (context.conflicts.length > 0 && context.reviewedEtag !== null) {
						return { checked: false, updated: false, deferred: false };
					}
					const effectiveCanReplace = tracker.canReplaceState ?? options.canReplaceState;
					if (!tracker.forceReplace && effectiveCanReplace && !effectiveCanReplace()) {
						return { checked: false, updated: false, deferred: true };
					}
					const prevEtag = latestBaseline?.etag ?? null;
					await runSync();
					const syncedBaseline = isActive(context) ? refreshBaseline(context) : null;
					return {
						checked: true,
						updated: Boolean(syncedBaseline && syncedBaseline.etag !== prevEtag),
						deferred: false
					};
				}

				const viewMatchesBaseline =
					latestBaseline !== null &&
					context.confirmed &&
					(context.viewEtag === latestBaseline.etag ||
						(context.viewState !== null && equal(context.viewState, latestBaseline.state)));
				if (
					latestBaseline &&
					Boolean(remote.etag) &&
					remote.etag === latestBaseline.etag &&
					viewMatchesBaseline
				) {
					context.deferredRemote = null;
					context.viewEtag = latestBaseline.etag;
					const hadTransientError = Boolean(
						context.error && !context.storageAlert && !context.validationError
					);
					if (hadTransientError) context.error = '';
					recordChecked(context, checkedNow, remote.etag);
					if (hadTransientError) emitStatus(context);
					return { checked: true, updated: false, deferred: false };
				}

				const rawRemote = clone(remote.state);
				const normalizedRemote =
					isKitchenState(rawRemote) || !isKitchenStateShape(rawRemote)
						? rawRemote
						: sanitizeKitchenState(rawRemote);
				const effectiveCanReplace = tracker.canReplaceState ?? options.canReplaceState;
				if (!tracker.forceReplace && effectiveCanReplace && !effectiveCanReplace()) {
					context.deferredRemote = {
						state: normalizedRemote,
						rawState: rawRemote,
						etag: remote.etag
					};
					recordChecked(context, checkedNow, latestBaseline?.etag ?? null);
					return { checked: true, updated: false, deferred: true };
				}

				applyConfirmedRemote(context, rawRemote, normalizedRemote, remote.etag, checkedNow);
				return { checked: true, updated: true, deferred: false };
			} catch (error) {
				const status = (error as { status?: number })?.status;
				if (status === 401 || status === 409) {
					throw error;
				}
				if (tracker.forceReplace && isActive(context)) {
					const message = error instanceof Error ? error.message : 'Could not load your kitchen.';
					context.error = message;
					emitStatus(context);
					throw error;
				}
				return { checked: false, updated: false, deferred: false };
			} finally {
				if (context.inFlightRevalidate === tracker) {
					context.inFlightRevalidate = null;
				}
			}
		};
		tracker.promise = runPull();
		context.inFlightRevalidate = tracker;
		return tracker.promise;
	}

	function clearContext(): void {
		const previousQueued = active ? takeQueuedSync(active) : null;
		if (active) {
			active.deferredRemote = null;
			active.inFlightRevalidate = null;
		}
		generation += 1;
		active = null;
		releaseLease();
		previousQueued?.resolve();
		options.onChecked?.(null, null);
		options.onStatus({
			ready: false,
			pending: false,
			syncing: false,
			conflicts: [],
			reviewedEtag: null,
			error: ''
		});
	}

	function isRetiredVersion(
		context: ActiveContext,
		candidateWriterId: string,
		pending: PendingKitchen
	): boolean {
		return (
			context.retiredRecords.some(
				(retired) => retired.writerId === candidateWriterId && sameVersion(retired.pending, pending)
			) || getLineageStatusForPending(context.identity, candidateWriterId, pending) !== null
		);
	}

	function loadJournalForPendingCheck(context: ActiveContext): boolean {
		const loaded = loadJournal(context);
		if (loaded.error) {
			context.storageAlert ||= loaded.error;
			if (!context.error) context.error = loaded.error;
			emitStatus(context);
		}
		return loaded.records.length > 0;
	}

	function hasPending(): boolean {
		if (!active || !isActive(active)) return false;
		const context = active;
		for (const cached of writerMemory(context).values()) {
			if (!cached.durable) return true;
		}
		const storage = options.storage;
		const mainKey = `flavorithm-pending:${context.identity.userId}:${context.identity.householdId}`;
		if (!enumerableStorage(storage)) {
			let raw: string | null = null;
			try {
				raw = storage.getItem(mainKey);
			} catch {
				return false;
			}
			if (raw === null) return false;
			const validated = peekValidatedPendingSlot(storage, mainKey, raw, context.user, slotCache);
			if (validated) {
				return !isRetiredVersion(context, validated.writerId || 'legacy-main', validated);
			}
			return loadJournalForPendingCheck(context);
		}

		const prefix = `flavorithm-pending-journal:v1:${encodeURIComponent(context.identity.userId)}:${encodeURIComponent(context.identity.householdId)}:`;
		let sawUncachedCandidate = false;
		try {
			const totalKeys = storage.length;
			for (let index = 0; index < totalKeys; index += 1) {
				const storageKey = storage.key(index);
				if (!storageKey) continue;
				if (storageKey.startsWith(prefix)) {
					const raw = storage.getItem(storageKey);
					if (raw === null) continue;
					const validated = peekValidatedPendingSlot(
						storage,
						storageKey,
						raw,
						context.user,
						slotCache
					);
					if (validated) {
						let decodedWriter = '';
						try {
							decodedWriter = decodeURIComponent(storageKey.slice(prefix.length));
						} catch {
							decodedWriter = '';
						}
						if (!decodedWriter || validated.writerId !== decodedWriter) {
							sawUncachedCandidate = true;
						} else if (!isRetiredVersion(context, decodedWriter, validated)) {
							return true;
						}
						continue;
					}
					sawUncachedCandidate = true;
				} else if (storageKey === mainKey) {
					const raw = storage.getItem(mainKey);
					if (raw === null) continue;
					const validated = peekValidatedPendingSlot(
						storage,
						mainKey,
						raw,
						context.user,
						slotCache
					);
					if (validated) {
						if (!isRetiredVersion(context, validated.writerId || 'legacy-main', validated)) {
							return true;
						}
					} else {
						sawUncachedCandidate = true;
					}
				}
			}
		} catch {
			return loadJournalForPendingCheck(context);
		}
		if (!sawUncachedCandidate) return false;
		return loadJournalForPendingCheck(context);
	}

	function snapshot(): PendingKitchen | null {
		if (!active || !isActive(active)) return null;
		const baseline = refreshBaseline(active);
		const loaded = loadJournal(active);
		if (!loaded.records.length) return null;
		const firstPending = firstActivePending(loaded.records) ?? loaded.records[0].pending;
		const seed = baseline?.state || firstPending.base || createNewUserState();
		const computed = computeAggregateStates(active, loaded.records, seed, 'local');
		return clone(aggregatePending(active, loaded.records, computed.localState));
	}

	function canEdit(): boolean {
		if (!active || !isActive(active)) return false;
		return contextCanEdit(active);
	}

	function hasConfirmedBaseline(): boolean {
		if (!active || !isActive(active)) return false;
		return Boolean(active.confirmed || active.baseline || refreshBaseline(active));
	}

	function purgeHousehold(target: Pick<User, 'id' | 'householdId'>): void {
		const targetIdentity: Identity = { userId: target.id, householdId: target.householdId };
		const key = identityKey(targetIdentity);
		baselines.delete(key);
		sharedConfirmedCaches.get(options.storage)?.delete(confirmedKey(targetIdentity));
		unpersistedBaselines.delete(key);
		memoryRecords.delete(key);
		lineageMemory.delete(key);
		sessionBackups.delete(key);
		purgeHouseholdStorage(options.storage, target);
		if (
			active &&
			active.identity.userId === targetIdentity.userId &&
			active.identity.householdId === targetIdentity.householdId
		) {
			clearContext();
		}
	}

	function detachHousehold(
		target: Pick<User, 'id' | 'householdId'>
	): DetachedHouseholdRecovery | null {
		const entry = detachHouseholdInternal(target);
		if (
			active &&
			active.identity.userId === target.id &&
			active.identity.householdId === target.householdId
		) {
			clearContext();
		} else if (active && isActive(active) && active.identity.userId === target.id) {
			emitStatus(active);
		}
		return entry ? clone(entry) : null;
	}

	function detachedRecovery(targetUser?: Pick<User, 'id'> | null): DetachedHouseholdRecovery[] {
		const owner =
			targetUser !== undefined
				? targetUser
				: active && isActive(active)
					? active.user
					: options.getUser();
		if (!owner?.id) return [];
		const stored = readDetachedHouseholdRecovery(options.storage, owner);
		const byHousehold = new Map<string, DetachedHouseholdRecovery>(
			stored.map((entry) => [entry.householdId, entry])
		);
		const memBucket = memoryDetachedRecoveries.get(owner.id);
		if (memBucket) {
			for (const [householdId, cached] of [...memBucket.entries()]) {
				const onDisk = byHousehold.get(householdId);
				if (cached.durable) {
					if (!onDisk) {
						memBucket.delete(householdId);
						continue;
					}
					if (onDisk.detachedAt >= cached.entry.detachedAt) {
						memBucket.set(householdId, { entry: clone(onDisk), durable: true });
						byHousehold.set(householdId, onDisk);
					} else {
						byHousehold.set(householdId, clone(cached.entry));
					}
				} else if (!onDisk || cached.entry.detachedAt >= onDisk.detachedAt) {
					byHousehold.set(householdId, clone(cached.entry));
				}
			}
			if (!memBucket.size) memoryDetachedRecoveries.delete(owner.id);
		}
		return [...byHousehold.values()].sort(
			(a, b) => a.detachedAt - b.detachedAt || a.householdId.localeCompare(b.householdId)
		);
	}

	function hasDetachedRecovery(targetUser?: Pick<User, 'id'> | null): boolean {
		return detachedRecovery(targetUser).length > 0;
	}

	function clearDetachedRecovery(
		householdIds?: readonly string[],
		expectedEntries?: readonly Pick<DetachedHouseholdRecovery, 'householdId' | 'detachedAt'>[],
		targetUser?: Pick<User, 'id'> | null
	): void {
		const owner =
			targetUser !== undefined
				? targetUser
				: active && isActive(active)
					? active.user
					: options.getUser();
		if (!owner?.id) return;
		const targetSet = householdIds ? new Set(householdIds) : null;
		const expectedByHousehold = expectedEntries
			? new Map(expectedEntries.map((entry) => [entry.householdId, entry.detachedAt]))
			: null;
		clearDetachedHouseholdRecovery(options.storage, owner, householdIds, expectedEntries);
		const memBucket = memoryDetachedRecoveries.get(owner.id);
		if (memBucket) {
			for (const [householdId, cached] of [...memBucket.entries()]) {
				if (targetSet && !targetSet.has(householdId)) continue;
				if (expectedByHousehold && expectedByHousehold.has(householdId)) {
					const expectedAt = expectedByHousehold.get(householdId)!;
					if (cached.entry.detachedAt > expectedAt) continue;
				}
				memBucket.delete(householdId);
			}
			if (!memBucket.size) memoryDetachedRecoveries.delete(owner.id);
		}
		if (active && isActive(active) && active.identity.userId === owner.id) {
			emitStatus(active);
		}
	}

	function discardDetachedRecovery(
		householdIds?: readonly string[],
		targetUser?: Pick<User, 'id'> | null
	): void {
		clearDetachedRecovery(householdIds, undefined, targetUser);
	}

	function restoreDetachedRecovery(
		entries: readonly DetachedHouseholdRecovery[],
		targetUser?: Pick<User, 'id'> | null
	): DetachedHouseholdRecovery[] {
		const currentUser = active && isActive(active) ? active.user : options.getUser();
		const owner = targetUser !== undefined ? targetUser : currentUser;
		if (!owner?.id) return [];
		if (currentUser?.id && currentUser.id !== owner.id) return [];
		if (active && isActive(active) && active.identity.userId !== owner.id) return [];
		const memBucket = memoryDetachedRecoveries.get(owner.id);
		const storedByHousehold = new Map(
			readDetachedHouseholdRecovery(options.storage, owner).map((entry) => [
				entry.householdId,
				entry
			])
		);
		const candidates: DetachedHouseholdRecovery[] = [];
		for (const entry of entries) {
			if (
				!entry ||
				entry.userId !== owner.id ||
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
			const existingStored = storedByHousehold.get(entry.householdId);
			if (existingStored && existingStored.detachedAt >= entry.detachedAt) {
				continue;
			}
			const existingMem = memBucket?.get(entry.householdId);
			if (existingMem && existingMem.entry.detachedAt >= entry.detachedAt) {
				continue;
			}
			candidates.push(clone(entry));
		}
		if (!candidates.length) return [];
		restoreDetachedHouseholdRecovery(options.storage, owner, candidates);
		for (const candidate of candidates) {
			recordDetachedInMemory(candidate);
		}
		if (active && isActive(active) && active.identity.userId === owner.id) {
			emitStatus(active);
		}
		return candidates;
	}

	function quarantined(): QuarantinedJournalEntry[] {
		if (!active || !isActive(active)) return [];
		return readQuarantinedJournal(options.storage, active.user);
	}

	function exportBackup(): KitchenBackupPayload | null {
		if (!active || !isActive(active)) return null;
		const snap = snapshot();
		const quarantinedEntries = readQuarantinedJournal(options.storage, active.user);
		const detachedEntries = detachedRecovery(active.user);
		if (detachedEntries.length) {
			return {
				...(snap ? { pending: snap.local } : {}),
				quarantined: quarantinedEntries,
				detachedHouseholds: detachedEntries
			};
		}
		if (quarantinedEntries.length) {
			return {
				...(snap ? { pending: snap.local } : {}),
				quarantined: quarantinedEntries
			};
		}
		return snap ? snap.local : null;
	}

	function markBackedUp(payloadOverride?: KitchenBackupPayload | null): boolean {
		if (!active || !isActive(active)) return false;
		const payload = payloadOverride !== undefined ? payloadOverride : exportBackup();
		if (payload === null) {
			sessionBackups.delete(active.key);
			return false;
		}
		sessionBackups.set(active.key, clone(payload));
		return true;
	}

	function hasMatchingBackup(): boolean {
		if (!active || !isActive(active)) return false;
		const recorded = sessionBackups.get(active.key);
		if (!recorded) return false;
		const current = exportBackup();
		if (current === null) return false;
		return equal(current, recorded);
	}

	function discardPending(targetUser?: Pick<User, 'id' | 'householdId'>): void {
		const resolved = targetUser ?? active?.user;
		if (!resolved?.id || !resolved.householdId) return;
		const targetIdentity: Identity = {
			userId: resolved.id,
			householdId: resolved.householdId
		};
		const targetKey = identityKey(targetIdentity);
		const legacyKey = `flavorithm-pending:${resolved.id}:${resolved.householdId}`;
		const encodedUser = encodeURIComponent(resolved.id);
		const encodedHousehold = encodeURIComponent(resolved.householdId);
		const journalKeyPrefix = `flavorithm-pending-journal:v1:${encodedUser}:${encodedHousehold}:`;
		const quarantineKeyPrefix = `flavorithm-quarantined-journal:v1:${encodedUser}:${encodedHousehold}:`;

		const keysToRemove = new Set<string>([
			legacyKey,
			`${journalKeyPrefix}${encodeURIComponent(writerId)}`,
			`${quarantineKeyPrefix}legacy-main`
		]);
		const inMemory = memoryRecords.get(targetKey);
		if (inMemory) {
			for (const entry of inMemory.values()) {
				for (const captured of entry.record.keys) {
					keysToRemove.add(captured.key);
				}
			}
		}
		if (enumerableStorage(options.storage)) {
			try {
				for (let index = 0; index < options.storage.length; index += 1) {
					const storageKey = options.storage.key(index);
					if (
						storageKey &&
						(storageKey === legacyKey ||
							storageKey.startsWith(journalKeyPrefix) ||
							storageKey.startsWith(quarantineKeyPrefix))
					) {
						keysToRemove.add(storageKey);
					}
				}
			} catch {
				// Ignore storage enumeration failures and remove known keys directly.
			}
		}
		for (const storageKey of keysToRemove) {
			slotCache.delete(storageKey);
			try {
				options.storage.removeItem(storageKey);
			} catch {
				// Ignore blocked or read-only storage errors during explicit discard.
			}
		}

		memoryRecords.delete(targetKey);
		sessionBackups.delete(targetKey);

		if (active && active.key === targetKey) {
			const previousQueued = takeQueuedSync(active);
			active.deferredRemote = null;
			active.ownDurable = null;
			active.retiredRecords = [];
			active.captured = null;
			active.memoizedAggregate = null;
			active.hasPendingRecords = false;
			active.pendingDurable = false;
			active.blockedByStorage = false;
			active.conflicts = [];
			active.reviewedEtag = null;
			active.reviewedState = null;
			active.reviewedStateConfirmed = false;
			active.reviewedWriters = null;
			active.storageAlert = '';
			active.validationError = false;
			active.error = active.confirmed ? '' : active.loadError;
			const baseline = refreshBaseline(active);
			if (baseline) {
				setContextState(active, baseline.state);
			}
			refreshVerifiedStorageSnapshot(active);
			previousQueued?.resolve();
			emitStatus(active);
		}
	}

	return {
		prepare,
		failLoad,
		initialize,
		restore,
		stage,
		sync,
		hasPending,
		revalidate,
		flushDeferredRevalidation,
		lastCheckedAt,
		snapshot,
		quarantined,
		detachedRecovery,
		hasDetachedRecovery,
		clearDetachedRecovery,
		discardDetachedRecovery,
		restoreDetachedRecovery,
		exportBackup,
		canEdit,
		hasConfirmedBaseline,
		detachHousehold,
		purgeHousehold,
		markBackedUp,
		hasMatchingBackup,
		discardPending,
		clearContext,
		refreshLease,
		invalidateStorageSnapshot,
		releaseLease
	};
}

/**
 * Persists reactive kitchen mutations once per tick via microtask coalescing (or immediately via
 * `persist()`/`flush()`), staging signed-in edits durably into the offline journal and writing
 * guest edits to localStorage once guest persistence is ready while retaining dirty state across
 * pre-auth windows and storage quota failures.
 */
export function createKitchenPersistence(options: {
	storage: StorageLike;
	getState: (context?: { coalesced?: boolean }) => AppState;
	getUser: () => User | null;
	isManagedAuth?: () => boolean;
	isGuestReady?: () => boolean;
	isKitchenLoaded?: () => boolean;
	sync: Pick<ReturnType<typeof createKitchenSync>, 'stage'>;
	onGuestQuotaError?: () => void;
	onAfterPersist?: () => void;
	onCancelScheduled?: () => void;
}) {
	let guestDirty = false;
	let scheduledPersist = false;
	let persistEpoch = 0;

	function guestReady(): boolean {
		return options.isGuestReady ? options.isGuestReady() : true;
	}

	function writeGuest(coalesced = false): boolean {
		if (!guestDirty || options.isManagedAuth?.()) return false;
		try {
			options.storage.setItem(
				'flavorithm-guest-kitchen',
				JSON.stringify(options.getState({ coalesced }))
			);
			guestDirty = false;
		} catch {
			options.onGuestQuotaError?.();
			return false;
		}
		options.onAfterPersist?.();
		return true;
	}

	function runPersist(coalesced: boolean): boolean {
		const managed = Boolean(options.isManagedAuth?.());
		const currentUser = options.getUser();
		if (managed && (!currentUser || !(options.isKitchenLoaded?.() ?? true))) {
			options.onCancelScheduled?.();
			return false;
		}
		if (currentUser) {
			guestDirty = false;
			options.sync.stage(options.getState({ coalesced }));
			options.onAfterPersist?.();
			return true;
		}
		if (!managed) {
			guestDirty = true;
			if (guestReady()) {
				return writeGuest(coalesced);
			}
		}
		return false;
	}

	function schedule(): void {
		if (scheduledPersist) return;
		scheduledPersist = true;
		const epoch = ++persistEpoch;
		scheduleMicrotask(() => {
			if (!scheduledPersist || epoch !== persistEpoch) return;
			scheduledPersist = false;
			runPersist(true);
		});
	}

	function persist(): boolean {
		scheduledPersist = false;
		persistEpoch += 1;
		return runPersist(false);
	}

	function flush(flushOptions?: { allowBeforeGuestReady?: boolean }): boolean {
		let persistedScheduled = false;
		if (scheduledPersist) {
			scheduledPersist = false;
			persistEpoch += 1;
			persistedScheduled = runPersist(true);
		}
		if (options.getUser()) {
			guestDirty = false;
			return persistedScheduled;
		}
		if (
			guestDirty &&
			!options.isManagedAuth?.() &&
			(guestReady() || flushOptions?.allowBeforeGuestReady)
		) {
			return writeGuest(false) || persistedScheduled;
		}
		return persistedScheduled;
	}

	function onGuestReady(): boolean {
		return flush();
	}

	function cancelScheduled(): void {
		scheduledPersist = false;
		persistEpoch += 1;
		options.onCancelScheduled?.();
	}

	function cancel(): void {
		cancelScheduled();
		guestDirty = false;
	}

	function hasPending(): boolean {
		return guestDirty || scheduledPersist;
	}

	function bindLifecycle(win?: EventTargetLike | null, doc?: EventTargetLike | null): () => void {
		const onVisibilityChange = () => {
			if (!doc?.visibilityState || doc.visibilityState === 'hidden') {
				flush();
			}
		};
		const onLifecycleFlush = () => {
			flush();
		};
		doc?.addEventListener('visibilitychange', onVisibilityChange);
		win?.addEventListener('visibilitychange', onVisibilityChange);
		win?.addEventListener('pagehide', onLifecycleFlush);
		win?.addEventListener('beforeunload', onLifecycleFlush);
		return () => {
			doc?.removeEventListener('visibilitychange', onVisibilityChange);
			win?.removeEventListener('visibilitychange', onVisibilityChange);
			win?.removeEventListener('pagehide', onLifecycleFlush);
			win?.removeEventListener('beforeunload', onLifecycleFlush);
		};
	}

	return {
		schedule,
		persist,
		flush,
		onGuestReady,
		cancelScheduled,
		cancel,
		hasPending,
		bindLifecycle
	};
}

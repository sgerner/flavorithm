import { createNewUserState } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import type { AppState, User } from '#lib/types.ts';
import {
	applyDisplacedPreferenceDeltas,
	causallyIncludesDelta,
	clearPendingJournalRecords,
	composePendingKitchenJournal,
	type DisplacedHouseholdJournal,
	filterUnfoldedJournalRecords,
	type FoldedJournalRef,
	isKitchenState,
	isKitchenStateShape,
	isRecordFoldedInto,
	jsonEqual,
	MAX_PENDING_JOURNAL_ENTRIES,
	mergeKitchenStates,
	mergePendingKitchenJournal,
	orderPendingJournalRecords,
	readDisplacedPendingJournals,
	readPendingJournal,
	readQuarantinedJournal,
	repairLegacyKitchenState,
	retireDisplacedHouseholdJournals,
	syncPendingKitchenJournal,
	type KitchenTransport,
	type PendingJournalRecord,
	type PendingKitchen,
	type QuarantinedJournalEntry,
	type SyncConflict,
	writePending,
	writePendingJournal
} from '#lib/offline-sync.ts';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
	Partial<Pick<Storage, 'key' | 'length'>>;
type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type StageOptions = {
	/** True only when echoing a state just pushed by `setState` from a reactive UI effect. */
	echo?: boolean;
};
export type SyncStatus = {
	ready: boolean;
	pending: boolean;
	syncing: boolean;
	conflicts: SyncConflict[];
	reviewedEtag: string | null;
	error: string;
	displaced?: boolean;
};
export type DisplacedHouseholdSnapshot = {
	householdId: string;
	base: AppState;
	local: AppState | null;
	records: PendingJournalRecord[];
	quarantined: QuarantinedJournalEntry[];
};
export type DisplacedBackupEntry = {
	householdId: string;
	base: AppState;
	state: AppState | null;
	quarantined?: QuarantinedJournalEntry[];
};
export type KitchenBackupPayload =
	| AppState
	| {
			pending?: AppState;
			quarantined: QuarantinedJournalEntry[];
	  }
	| {
			pending?: AppState;
			displaced: DisplacedBackupEntry[];
	  }
	| {
			pending?: AppState;
			quarantined: QuarantinedJournalEntry[];
			displaced: DisplacedBackupEntry[];
	  };
export const MAX_SYNC_CONTINUATIONS = 3;
export const DEFAULT_WRITER_LEASE_TTL_MS = 120_000;

type ConfirmedKitchen = {
	userId: string;
	householdId: string;
	state: AppState;
	rawState?: AppState;
	etag: string;
	updatedAt: number;
};
type Identity = { userId: string; householdId: string };
type MemoryRecord = { record: PendingJournalRecord; durable: boolean };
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
type OwnDurableTracker = {
	record: PendingJournalRecord;
	baselineEtag: string | null;
	baselineUpdatedAt: number;
	getStateAtStage: AppState | null;
};
type ActiveContext = {
	user: User;
	identity: Identity;
	key: string;
	generation: number;
	baseline: ConfirmedKitchen | null;
	legacyReference: AppState | null;
	confirmed: boolean;
	loading: boolean;
	loadError: string;
	viewState: AppState | null;
	pending: PendingKitchen | null;
	pendingDurable: boolean;
	blockedByStorage: boolean;
	syncing: boolean;
	activeRun: Promise<void> | null;
	passSeq: number;
	burstSavedPasses: number;
	lastPassFailed: boolean;
	captured: PendingJournalRecord[] | null;
	initializedOnline: boolean;
	conflicts: SyncConflict[];
	displaced: DisplacedHouseholdSnapshot[];
	storageAlert: string;
	validationError: boolean;
	retiredRecords: PendingJournalRecord[];
	ownDurable: OwnDurableTracker | null;
	reviewedEtag: string | null;
	reviewedState: AppState | null;
	error: string;
};

const WRITER_STORAGE_KEY = 'flavorithm-writer-id:v1';
const WRITER_LEASE_PREFIX = 'flavorithm-writer-lease:v1:';
const writerLeaseKey = (id: string) => `${WRITER_LEASE_PREFIX}${encodeURIComponent(id)}`;
const STAGE_QUOTA_ALERT =
	'Offline changes could not be saved on this device. Sync online or back up your changes before closing this tab.';
const confirmedKey = (identity: Identity) =>
	`flavorithm-confirmed:v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.householdId)}`;
const displacedReplayedKey = (identity: Identity) =>
	`flavorithm-displaced-replayed:v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.householdId)}`;
const displacedRecordToken = (householdId: string, record: PendingJournalRecord) =>
	`${householdId}\u0000${record.writerId}\u0000${record.pending.writeId || `${record.pending.updatedAt}:${record.pending.createdAt ?? 0}`}`;
const identityKey = (identity: Identity) => `${identity.userId}\u0000${identity.householdId}`;
const clone = <T>(value: T): T => {
	try {
		return structuredClone(value);
	} catch {
		return JSON.parse(JSON.stringify(value)) as T;
	}
};
const equal = jsonEqual;
const enumerableStorage = (
	storage: StorageLike
): storage is StorageLike & Pick<Storage, 'key' | 'length'> =>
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

function readConfirmed(storage: StorageLike, identity: Identity): ConfirmedKitchen | null {
	try {
		const value = JSON.parse(storage.getItem(confirmedKey(identity)) || 'null');
		if (
			value?.userId !== identity.userId ||
			value?.householdId !== identity.householdId ||
			!isKitchenStateShape(value.state) ||
			typeof value.etag !== 'string'
		) {
			return null;
		}
		const rawState = clone(value.state);
		const normalizedState = isKitchenState(rawState) ? rawState : sanitizeKitchenState(rawState);
		return {
			userId: value.userId,
			householdId: value.householdId,
			state: normalizedState,
			...(rawState !== normalizedState ? { rawState } : {}),
			etag: value.etag,
			updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0
		};
	} catch {
		return null;
	}
}

function hasUnretiredJournalVersion(
	storage: StorageLike,
	records: PendingJournalRecord[]
): boolean {
	for (const record of records) {
		for (const entry of record.keys) {
			try {
				const raw = storage.getItem(entry.key);
				if (!raw) continue;
				const parsed = JSON.parse(raw) as PendingKitchen;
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
	const ownerId = randomId();
	const memoryRecords = new Map<string, Map<string, MemoryRecord>>();
	const baselines = new Map<string, ConfirmedKitchen>();
	const unpersistedBaselines = new Set<string>();
	const replayedDisplacedMemory = new Map<string, Set<string>>();
	const dismissedDisplacedMemory = new Map<string, Set<string>>();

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
		const sessionStore =
			options.sessionStorage !== undefined
				? options.sessionStorage
				: typeof window !== 'undefined'
					? window.sessionStorage
					: globalThis.sessionStorage;
		sessionStore?.removeItem(WRITER_STORAGE_KEY);
	} catch {
		// Ignore blocked or unavailable sessionStorage in sandboxed contexts.
	}

	purgeExpiredLeases();
	let writerId =
		options.writerId && !hasActiveForeignLease(options.writerId) ? options.writerId : randomId();
	let leaseHeld = false;
	let restagingFromWake = false;

	function acquireOrRefreshLease(): void {
		const now = nowOf();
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
			options.storage.setItem(writerLeaseKey(writerId), JSON.stringify(lease));
			leaseHeld = true;
		} catch {
			// Ignore quota or read-only storage errors when refreshing advisory leases.
		}
	}

	function releaseLease(): void {
		leaseHeld = false;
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

	acquireOrRefreshLease();

	const statusOf = (context: ActiveContext): SyncStatus => ({
		ready: context.confirmed && !context.loading,
		pending: !!context.pending,
		syncing: context.syncing || context.loading,
		conflicts: clone(context.conflicts),
		reviewedEtag: context.reviewedEtag,
		error: context.error,
		...(context.displaced.length ? { displaced: true } : {})
	});
	const isActive = (context: ActiveContext) =>
		active === context &&
		context.generation === generation &&
		isSameIdentity(options.getUser(), context.identity);
	const emitStatus = (context: ActiveContext) => {
		if (isActive(context)) options.onStatus(statusOf(context));
	};
	const setContextState = (context: ActiveContext, state: AppState) => {
		if (isActive(context)) {
			context.viewState = clone(state);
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

	function trackOwnDurable(context: ActiveContext, record: PendingJournalRecord): void {
		context.ownDurable = {
			record: clone(record),
			baselineEtag: context.baseline?.etag ?? null,
			baselineUpdatedAt: context.baseline?.updatedAt ?? 0,
			getStateAtStage: safeReadGetState()
		};
	}

	function isAcknowledgedByStoredBaseline(
		ownDurable: OwnDurableTracker,
		storedConfirmed: ConfirmedKitchen | null
	): boolean {
		if (!storedConfirmed) return false;
		if (storedConfirmed.etag !== ownDurable.baselineEtag) return true;
		if (
			storedConfirmed.updatedAt > ownDurable.baselineUpdatedAt &&
			causallyIncludesDelta(
				ownDurable.record.pending.base,
				ownDurable.record.pending.local,
				storedConfirmed.state
			)
		) {
			return true;
		}
		return false;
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
		durable: boolean
	): void {
		writerMemory(context).set(record.writerId, { record: clone(record), durable });
		if (durable && record.writerId === writerId) {
			trackOwnDurable(context, record);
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
	}

	function addRetiredRecords(context: ActiveContext, records: PendingJournalRecord[]): void {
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
			clearPendingJournalRecords(options.storage, context.user, targets);
		} catch {
			threw = true;
		}
		const unretiredNew = records.filter((record) =>
			hasUnretiredJournalVersion(options.storage, [record])
		);
		const unretiredPrior = context.retiredRecords.filter((record) =>
			hasUnretiredJournalVersion(options.storage, [record])
		);
		context.retiredRecords = [];
		addRetiredRecords(context, [...unretiredPrior, ...unretiredNew]);
		return threw || unretiredNew.length ? failureMessage : '';
	}

	function loadJournal(context: ActiveContext): LoadedJournal {
		const durable = readPendingJournal(options.storage, context.user);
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
					// Another tab may have acknowledged or compacted this writer's exact durable version.
					memory.delete(id);
					continue;
				}
				if (!sameVersion(cached.record.pending, stored.pending)) {
					const chosen =
						stored.pending.updatedAt >= cached.record.pending.updatedAt ? stored : cached.record;
					byWriter.set(id, chosen);
					memory.set(id, { record: clone(chosen), durable: true });
				} else {
					byWriter.set(id, stored);
					memory.set(id, { record: clone(stored), durable: true });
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
				memory.set(record.writerId, { record: clone(record), durable: true });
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
		const stored = readConfirmed(options.storage, identity);
		const cached = current ?? baselines.get(key) ?? null;
		if (stored) {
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
			base: clone(baseline?.state || first.base || createNewUserState()),
			local: clone(local),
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
		const merged = mergePendingKitchenJournal(loaded.records, seed, prefer);
		const localState =
			!prefer && merged.conflicts.length
				? mergePendingKitchenJournal(loaded.records, seed, 'local').state
				: merged.state;
		context.pending = aggregatePending(context, loaded.records, localState);
		context.pendingDurable = loaded.durable;
		context.blockedByStorage = loaded.blocked;
		context.conflicts = clone(merged.conflicts);
		if (loaded.error) context.storageAlert ||= loaded.error;
		if (setUI) context.viewState = clone(localState);
		if (loaded.error || context.storageAlert) {
			context.error = loaded.error || context.storageAlert;
		} else if (context.confirmed || loaded.records.length) {
			context.error = '';
		} else {
			context.error = context.loadError;
		}
		if (setUI) setContextState(context, localState);
		return { state: localState, conflicts: merged.conflicts };
	}

	function saveBaseline(context: ActiveContext, state: AppState, etag: string): void {
		const rawState = clone(state);
		const normalizedState =
			isKitchenState(rawState) || !isKitchenStateShape(rawState)
				? rawState
				: sanitizeKitchenState(rawState);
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
		try {
			options.storage.setItem(
				confirmedKey(context.identity),
				JSON.stringify({
					userId: baseline.userId,
					householdId: baseline.householdId,
					state: baseline.state,
					etag: baseline.etag,
					updatedAt: baseline.updatedAt
				})
			);
			unpersistedBaselines.delete(context.key);
		} catch (error) {
			unpersistedBaselines.add(context.key);
			throw error;
		}
	}

	function activate(user: User): ActiveContext | null {
		const identity = { userId: user.id, householdId: user.householdId };
		if (!isSameIdentity(options.getUser(), identity)) return null;
		acquireOrRefreshLease();
		generation += 1;
		const key = identityKey(identity);
		const baseline = resolveLatestBaseline(identity, key);
		const context: ActiveContext = {
			user: clone(user),
			identity,
			key,
			generation,
			baseline,
			legacyReference: baseline?.rawState ? clone(baseline.rawState) : null,
			confirmed: false,
			loading: false,
			loadError: '',
			viewState: null,
			pending: null,
			pendingDurable: false,
			blockedByStorage: false,
			syncing: false,
			activeRun: null,
			passSeq: 0,
			burstSavedPasses: 0,
			lastPassFailed: false,
			captured: null,
			initializedOnline: false,
			conflicts: [],
			displaced: [],
			storageAlert: '',
			validationError: false,
			retiredRecords: [],
			ownDurable: null,
			reviewedEtag: null,
			reviewedState: null,
			error: ''
		};
		active = context;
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

	function readReplayedDisplacedTokens(context: ActiveContext): Set<string> {
		const tokens = new Set<string>(replayedDisplacedMemory.get(context.key) ?? []);
		try {
			const raw = options.storage.getItem(displacedReplayedKey(context.identity));
			if (raw) {
				const parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) {
					for (const item of parsed) {
						if (typeof item === 'string') tokens.add(item);
					}
				}
			}
		} catch {
			// Ignore blocked or malformed storage reads.
		}
		return tokens;
	}

	function saveReplayedDisplacedTokens(context: ActiveContext, tokens: Set<string>): void {
		replayedDisplacedMemory.set(context.key, new Set(tokens));
		try {
			if (tokens.size) {
				options.storage.setItem(
					displacedReplayedKey(context.identity),
					JSON.stringify([...tokens])
				);
			} else {
				options.storage.removeItem(displacedReplayedKey(context.identity));
			}
		} catch {
			// Keep replayed state in memory if device storage is full or read-only.
		}
	}

	function reconcileDisplacedJournals(
		context: ActiveContext,
		currentView: AppState,
		stageBase: AppState,
		stageEtag: string | null,
		allowPriorPreferenceBase = false
	): AppState {
		const rawGroups = readDisplacedPendingJournals(options.storage, context.user);
		const dismissed = dismissedDisplacedMemory.get(context.identity.userId);
		const replayed = readReplayedDisplacedTokens(context);
		const snapshots: DisplacedHouseholdSnapshot[] = [];
		const unreplayedRecords: PendingJournalRecord[] = [];
		const newlyReplayedTokens: string[] = [];
		let latestPriorPreferenceBase: AppState | null = null;

		for (const group of rawGroups) {
			const activeRecords = dismissed
				? group.records.filter(
						(record) => !dismissed.has(displacedRecordToken(group.householdId, record))
					)
				: group.records;
			const activeQuarantined = dismissed
				? group.quarantined.filter(
						(entry) => !dismissed.has(`quarantine\u0000${group.householdId}\u0000${entry.key}`)
					)
				: group.quarantined;
			if (!activeRecords.length && !activeQuarantined.length) continue;

			const priorIdentity = { userId: context.identity.userId, householdId: group.householdId };
			const priorConfirmed = resolveLatestBaseline(priorIdentity, identityKey(priorIdentity));
			const firstPriorPending = firstActivePending(activeRecords) ?? activeRecords[0]?.pending;
			const priorBase = priorConfirmed?.state || firstPriorPending?.base || createNewUserState();
			if (priorConfirmed?.state || firstPriorPending?.base) {
				latestPriorPreferenceBase = priorBase;
			}
			const composedLocal = activeRecords.length
				? mergePendingKitchenJournal(activeRecords, priorBase, 'local').state
				: null;

			snapshots.push({
				householdId: group.householdId,
				base: clone(priorBase),
				local: composedLocal ? clone(composedLocal) : null,
				records: clone(activeRecords),
				quarantined: clone(activeQuarantined)
			});

			for (const record of activeRecords) {
				const token = displacedRecordToken(group.householdId, record);
				if (!replayed.has(token)) {
					unreplayedRecords.push(record);
					newlyReplayedTokens.push(token);
				}
			}
			if (group.error) context.storageAlert ||= group.error;
		}

		context.displaced = snapshots;
		const effectiveBase =
			allowPriorPreferenceBase && latestPriorPreferenceBase
				? sanitizeKitchenState({
						...clone(stageBase),
						preferences: {
							...clone(latestPriorPreferenceBase.preferences),
							ratings: {}
						}
					})
				: stageBase;
		if (!newlyReplayedTokens.length) return effectiveBase;

		const targetView =
			allowPriorPreferenceBase && currentView === stageBase ? effectiveBase : currentView;
		const carried = applyDisplacedPreferenceDeltas(targetView, unreplayedRecords);
		for (const token of newlyReplayedTokens) replayed.add(token);
		saveReplayedDisplacedTokens(context, replayed);
		if (!carried.changed) return effectiveBase;

		const loaded = loadJournal(context);
		const unfolded = filterUnfoldedJournalRecords(loaded.records);
		const own = loaded.records.find((record) => record.writerId === writerId);
		const effectiveOwn = own && unfolded.includes(own) ? own : undefined;
		const rawBase = clone(effectiveOwn?.pending.base || effectiveBase);
		const base = isKitchenState(rawBase) ? rawBase : sanitizeKitchenState(rawBase);
		if (equal(carried.state, base)) {
			if (own) {
				const retireError = retireJournalRecords(
					context,
					recordsToRetireWith(loaded.records, own),
					'The reverted offline changes could not be removed from this device.'
				);
				if (retireError) context.storageAlert ||= retireError;
			}
			return effectiveBase;
		}
		if (!own && loaded.records.length >= MAX_PENDING_JOURNAL_ENTRIES) {
			context.blockedByStorage = true;
			context.storageAlert ||= `This device has reached its ${MAX_PENDING_JOURNAL_ENTRIES}-writer offline journal limit. Reconnect and sync before making more offline edits.`;
			return effectiveBase;
		}
		const now = nowOf();
		const pending: PendingKitchen = {
			userId: context.identity.userId,
			householdId: context.identity.householdId,
			base,
			local: clone(carried.state),
			etag: effectiveOwn?.pending.etag ?? stageEtag,
			createdAt: effectiveOwn?.pending.createdAt ?? now,
			updatedAt: now,
			writerId,
			writeId: randomId(),
			...(own?.pending.foldedFrom?.length ? { foldedFrom: clone(own.pending.foldedFrom) } : {})
		};
		let durable = false;
		try {
			if (enumerableStorage(options.storage)) writePendingJournal(options.storage, pending);
			else writePending(options.storage, pending);
			durable = true;
		} catch {
			context.storageAlert ||= STAGE_QUOTA_ALERT;
		}
		const journalStorageKey = enumerableStorage(options.storage)
			? `flavorithm-pending-journal:v1:${encodeURIComponent(context.identity.userId)}:${encodeURIComponent(context.identity.householdId)}:${encodeURIComponent(writerId)}`
			: `flavorithm-pending:${context.identity.userId}:${context.identity.householdId}`;
		rememberRecord(
			context,
			{
				writerId,
				pending,
				keys: [{ key: journalStorageKey, pending }]
			},
			durable
		);
		return effectiveBase;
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
			const merged = mergeKitchenStates(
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
				if (enumerableStorage(options.storage)) writePendingJournal(options.storage, pending);
				else writePending(options.storage, pending);
				rememberRecord(context, updated, true);
			} catch {
				rememberRecord(context, updated, false);
				error ||= 'Earlier edits were saved, but newer edits could not be rebased durably.';
			}
		}
		return error;
	}

	function prepare(user: User): boolean {
		const context = activate(user);
		if (!context) return false;
		context.loading = true;
		context.confirmed = false;
		context.loadError = '';
		const baseline = refreshBaseline(context);
		const initialLoaded = loadJournal(context);
		const initialFirst =
			firstActivePending(initialLoaded.records) ?? initialLoaded.records[0]?.pending;
		const seed = baseline?.state || initialFirst?.base || createNewUserState();
		const initialView = initialLoaded.records.length
			? mergePendingKitchenJournal(initialLoaded.records, seed, 'local').state
			: seed;
		const effectiveSeed = reconcileDisplacedJournals(
			context,
			initialView,
			seed,
			baseline?.etag ?? null,
			!baseline && !initialFirst
		);
		const loaded = loadJournal(context);
		syncInitialOwnDurable(context, loaded);
		if (loaded.records.length) {
			const first = firstActivePending(loaded.records) ?? loaded.records[0].pending;
			const mergeSeed = baseline?.state || first.base || effectiveSeed;
			const mergeEtag = baseline?.etag ?? first.etag ?? null;
			const merged = updateAggregate(context, loaded, mergeSeed, undefined, true);
			context.reviewedEtag = merged.conflicts.length ? mergeEtag : null;
			context.reviewedState = merged.conflicts.length ? clone(mergeSeed) : null;
		} else {
			context.reviewedEtag = null;
			context.reviewedState = null;
			context.viewState = clone(effectiveSeed);
			if (loaded.error) context.storageAlert = loaded.error;
			context.error = loaded.error || context.storageAlert;
			context.blockedByStorage = loaded.blocked;
			setContextState(context, effectiveSeed);
		}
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
		context.error = nextError;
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
			(!previous.initializedOnline || !!previous.pending) &&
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
		const initialLoaded = loadJournal(context);
		const initialView = initialLoaded.records.length
			? mergePendingKitchenJournal(initialLoaded.records, normalizedRemote, 'local').state
			: normalizedRemote;
		reconcileDisplacedJournals(context, initialView, normalizedRemote, etag);
		let loaded = loadJournal(context);
		syncInitialOwnDurable(context, loaded);
		let quarantineError = loaded.error || carriedQuarantine || context.storageAlert;
		let merged = updateAggregate(context, loaded, normalizedRemote);
		let retireError = '';
		if (
			!baselineError &&
			loaded.records.length &&
			!merged.conflicts.length &&
			equal(merged.state, normalizedRemote)
		) {
			retireError = retireJournalRecords(
				context,
				loaded.records,
				'The server already has these changes, but the saved offline journal could not be cleared.'
			);
			loaded = loadJournal(context);
			syncInitialOwnDurable(context, loaded);
			quarantineError ||= loaded.error;
			merged = updateAggregate(context, loaded, normalizedRemote);
		}
		const initAlert = baselineError || retireError || quarantineError;
		context.storageAlert = initAlert;
		context.error = initAlert;
		context.viewState = clone(merged.state);
		context.reviewedEtag = merged.conflicts.length ? etag : null;
		context.reviewedState = merged.conflicts.length ? clone(normalizedRemote) : null;
		setContextState(context, merged.state);
		emitStatus(context);
	}

	function restore(user: User): boolean {
		const context = activate(user);
		if (!context) return false;
		const baseline = refreshBaseline(context);
		const initialLoaded = loadJournal(context);
		const initialFirst =
			firstActivePending(initialLoaded.records) ?? initialLoaded.records[0]?.pending;
		const initialSeed = baseline?.state || initialFirst?.base || createNewUserState();
		const initialView = initialLoaded.records.length
			? mergePendingKitchenJournal(initialLoaded.records, initialSeed, 'local').state
			: initialSeed;
		const effectiveSeed = reconcileDisplacedJournals(
			context,
			initialView,
			initialSeed,
			baseline?.etag ?? initialFirst?.etag ?? null,
			!baseline && !initialFirst
		);
		const loaded = loadJournal(context);
		syncInitialOwnDurable(context, loaded);
		context.storageAlert = loaded.error || context.storageAlert;
		if (loaded.records.length) {
			const first = firstActivePending(loaded.records) ?? loaded.records[0].pending;
			const seed = baseline?.state || first.base || effectiveSeed;
			const seedEtag = baseline?.etag ?? first.etag ?? null;
			const merged = updateAggregate(context, loaded, seed, undefined, true);
			context.reviewedEtag = merged.conflicts.length ? seedEtag : null;
			context.reviewedState = merged.conflicts.length ? clone(seed) : null;
			emitStatus(context);
			return true;
		}
		if (baseline) {
			context.reviewedEtag = null;
			context.reviewedState = null;
			context.viewState = clone(baseline.state);
			context.error = loaded.error || context.storageAlert;
			context.blockedByStorage = loaded.blocked;
			setContextState(context, baseline.state);
			emitStatus(context);
			return true;
		}
		context.reviewedEtag = null;
		context.reviewedState = null;
		context.viewState = clone(effectiveSeed);
		context.error = loaded.error || context.storageAlert;
		context.blockedByStorage = loaded.blocked;
		setContextState(context, effectiveSeed);
		emitStatus(context);
		return context.displaced.length > 0;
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
		next: AppState
	): {
		foldableAncestors: PendingJournalRecord[];
		alreadyFoldedPeers: PendingJournalRecord[];
		base: AppState;
		etag: string | null;
		anchoredToBaseline: boolean;
	} {
		const now = nowOf();
		const baseline = refreshBaseline(context);
		const priorLocal = effectiveOwn?.pending.local ?? context.viewState;
		const observedState = effectiveOwn?.pending.local ?? viewBase;
		const rebasedOwnAnchor = (() => {
			if (!effectiveOwn) return null;
			if (!context.syncing && baseline && effectiveOwn.pending.etag !== baseline.etag) {
				const rebased = mergeKitchenStates(
					effectiveOwn.pending.base,
					effectiveOwn.pending.local,
					baseline.state
				);
				if (!rebased.conflicts.length && equal(rebased.state, effectiveOwn.pending.local)) {
					return { base: clone(baseline.state), etag: baseline.etag };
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
				alreadyFoldedPeers: [],
				base: clone(defaultBaseSource),
				etag: defaultEtag,
				anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
			};
		}

		const memory = writerMemory(context);
		const peers = unfoldedRecords.filter((record) => record.writerId !== writerId);
		const ancestorPeers = peers.filter(
			(record) =>
				equal(record.pending.base, record.pending.local) ||
				(causallyIncludesDelta(record.pending.base, record.pending.local, viewBase) &&
					causallyIncludesDelta(record.pending.base, record.pending.local, observedState))
		);
		const hasLeasedAncestor = ancestorPeers.some((record) =>
			hasActiveForeignLease(record.writerId, now)
		);
		if (hasLeasedAncestor) {
			return {
				foldableAncestors: [],
				alreadyFoldedPeers,
				base: clone(defaultBaseSource),
				etag: defaultEtag,
				anchoredToBaseline: false
			};
		}

		let candidates = ancestorPeers.filter(
			(record) =>
				memory.get(record.writerId)?.durable !== false &&
				!hasActiveForeignLease(record.writerId, now)
		);
		let changed = true;
		while (changed && candidates.length) {
			changed = false;
			const candidateIds = new Set(candidates.map((record) => record.writerId));
			const remainingPeers = peers.filter((record) => !candidateIds.has(record.writerId));
			candidates = candidates.filter((candidate) => {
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
					const pair = composePendingKitchenJournal([candidate, other]);
					if (pair && pair.conflicts.length > 0) {
						changed = true;
						return false;
					}
				}
				return true;
			});
		}

		const syntheticStep: PendingJournalRecord = {
			writerId,
			pending: {
				userId: context.identity.userId,
				householdId: context.identity.householdId,
				base: viewBase,
				local: next,
				etag: defaultEtag,
				createdAt: effectiveOwn?.pending.createdAt ?? now,
				updatedAt: now,
				writerId,
				...(effectiveOwn?.pending.foldedFrom
					? { foldedFrom: clone(effectiveOwn.pending.foldedFrom) }
					: {})
			},
			keys: []
		};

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
			const withOriginal = composePendingKitchenJournal([...remainingPeers, originalStep]);
			const withAnchored = composePendingKitchenJournal([...remainingPeers, anchoredStep]);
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
			const composed = composePendingKitchenJournal([...candidates, syntheticStep]);
			const uncompactedAll = composePendingKitchenJournal([
				...peers,
				{
					...syntheticStep,
					pending: { ...syntheticStep.pending, base: defaultBaseSource, local: next }
				}
			]);
			if (!composed || composed.conflicts.length > 0 || !uncompactedAll) {
				return {
					foldableAncestors: [],
					alreadyFoldedPeers,
					base: clone(defaultBaseSource),
					etag: defaultEtag,
					anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
				};
			}
			const previewFoldedFrom = buildFoldedRefs(effectiveOwn, candidates);
			if (baseline) {
				const alignedComposedBase = context.confirmed
					? alignRevertedBaselinePantryQuantities(composed.base, priorLocal, next, baseline.state)
					: composed.base;
				const onBaseline = mergeKitchenStates(alignedComposedBase, composed.local, baseline.state);
				const compactedAnchored = composePendingKitchenJournal([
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
				const expectedOnBaseline = mergeKitchenStates(
					uncompactedAll.base,
					uncompactedAll.local,
					baseline.state
				);
				if (
					!onBaseline.conflicts.length &&
					equal(onBaseline.state, next) &&
					preservesPeersOnBaseline(remainingPeers, alignedComposedBase) &&
					compactedAnchored &&
					!expectedOnBaseline.conflicts.length &&
					compactedAnchored.conflicts.length === uncompactedAll.conflicts.length &&
					equal(compactedAnchored.local, expectedOnBaseline.state)
				) {
					return {
						foldableAncestors: candidates,
						alreadyFoldedPeers,
						base: clone(baseline.state),
						etag: baseline.etag,
						anchoredToBaseline: true
					};
				}
			}
			const firstOrdered = composed.ordered[0]?.pending;
			const compactedDirect = composePendingKitchenJournal([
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
					alreadyFoldedPeers,
					base: composed.base,
					etag: firstOrdered?.etag ?? defaultEtag,
					anchoredToBaseline: !!baseline && equal(composed.base, baseline.state)
				};
			}
			return {
				foldableAncestors: [],
				alreadyFoldedPeers,
				base: clone(defaultBaseSource),
				etag: defaultEtag,
				anchoredToBaseline: !!baseline && equal(defaultBaseSource, baseline.state)
			};
		}

		if (baseline) {
			if (equal(defaultBaseSource, baseline.state)) {
				return {
					foldableAncestors: [],
					alreadyFoldedPeers,
					base: clone(baseline.state),
					etag: baseline.etag,
					anchoredToBaseline: true
				};
			}
			const onBaseline = mergeKitchenStates(defaultBaseSource, next, baseline.state);
			if (
				!onBaseline.conflicts.length &&
				equal(onBaseline.state, next) &&
				preservesPeersOnBaseline(peers, defaultBaseSource)
			) {
				return {
					foldableAncestors: [],
					alreadyFoldedPeers,
					base: clone(baseline.state),
					etag: baseline.etag,
					anchoredToBaseline: true
				};
			}
		}
		return {
			foldableAncestors: [],
			alreadyFoldedPeers,
			base: clone(defaultBaseSource),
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
		const trackedBeforeLoad = context.ownDurable ? clone(context.ownDurable) : null;
		const loaded = loadJournal(context);
		if (loaded.error) context.storageAlert ||= loaded.error;
		const unfoldedRecords = filterUnfoldedJournalRecords(loaded.records);
		const unfoldedSet = new Set(unfoldedRecords);
		const alreadyFoldedPeers = loaded.records.filter(
			(record) => record.writerId !== writerId && !unfoldedSet.has(record)
		);
		const own = loaded.records.find((record) => record.writerId === writerId);
		const effectiveOwn = own && unfoldedSet.has(own) ? own : undefined;
		let unacknowledgedVanishedBase: AppState | null = null;
		if (!effectiveOwn && trackedBeforeLoad) {
			const storedConfirmed = readConfirmed(options.storage, context.identity);
			if (isAcknowledgedByStoredBaseline(trackedBeforeLoad, storedConfirmed)) {
				context.ownDurable = null;
			} else if (!isRecordFoldedInto(trackedBeforeLoad.record, loaded.records)) {
				unacknowledgedVanishedBase = clone(trackedBeforeLoad.record.pending.base);
			}
		}
		const firstPending = firstActivePending(loaded.records);
		const rawBase = clone(
			effectiveOwn?.pending.base ||
				unacknowledgedVanishedBase ||
				context.viewState ||
				baseline?.state ||
				createNewUserState()
		);
		const base = isKitchenState(rawBase) ? rawBase : sanitizeKitchenState(rawBase);
		const conflictSeed = context.reviewedState || baseline?.state || firstPending?.base || base;
		const conflictSeedEtag = baseline?.etag ?? firstPending?.etag ?? null;
		const syncReviewedConflictSeed = (conflicts: SyncConflict[]) => {
			if (!conflicts.length) {
				context.reviewedEtag = null;
				context.reviewedState = null;
			} else if (context.reviewedEtag === null) {
				context.reviewedEtag = conflictSeedEtag;
				context.reviewedState = clone(conflictSeed);
			}
		};
		const isReactiveEcho = Boolean(
			!unacknowledgedVanishedBase && stageOptions?.echo && equal(next, context.viewState)
		);
		const isUnchangedState =
			(!effectiveOwn && !unacknowledgedVanishedBase && equal(next, context.viewState)) ||
			Boolean(effectiveOwn && equal(next, effectiveOwn.pending.local));
		if (isReactiveEcho || isUnchangedState) {
			const priorError = context.validationError ? '' : context.error;
			context.validationError = false;
			if (!isReactiveEcho && effectiveOwn) context.viewState = next;
			const merged = updateAggregate(context, loaded, conflictSeed);
			syncReviewedConflictSeed(merged.conflicts);
			context.error =
				loaded.error ||
				context.storageAlert ||
				priorError ||
				(!context.confirmed && !loaded.records.length ? context.loadError : '');
			emitStatus(context);
			return;
		}
		const reference =
			context.legacyReference && !isKitchenState(context.legacyReference)
				? context.legacyReference
				: rawBase;
		const validatedNext = repairLegacyKitchenState(next, reference);
		if (!validatedNext) {
			context.validationError = true;
			context.error = 'The kitchen state is invalid and was not saved.';
			emitStatus(context);
			return;
		}
		if (effectiveOwn && equal(validatedNext, effectiveOwn.pending.local)) {
			const priorError = context.validationError ? '' : context.error;
			context.validationError = false;
			context.viewState = next;
			const merged = updateAggregate(context, loaded, conflictSeed);
			syncReviewedConflictSeed(merged.conflicts);
			context.error =
				loaded.error ||
				context.storageAlert ||
				priorError ||
				(!context.confirmed && !loaded.records.length ? context.loadError : '');
			emitStatus(context);
			return;
		}
		context.validationError = false;

		const hasInFlightSnapshot =
			context.captured?.some((record) => record.writerId === writerId) ?? false;
		const plan = findCompactionPlan(
			context,
			unfoldedRecords,
			alreadyFoldedPeers,
			effectiveOwn,
			base,
			validatedNext
		);
		const latestBaseline = context.baseline;
		const matchesBaseline =
			!hasInFlightSnapshot &&
			((plan.anchoredToBaseline &&
				!!latestBaseline &&
				(equal(next, latestBaseline.state) || equal(validatedNext, latestBaseline.state))) ||
				equal(next, plan.base) ||
				equal(validatedNext, plan.base));
		if (matchesBaseline) {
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
			syncReviewedConflictSeed(merged.conflicts);
			context.error = context.storageAlert;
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

		const now = nowOf();
		const ancestorsToRetire = [...plan.foldableAncestors, ...plan.alreadyFoldedPeers];
		const foldedFrom = buildFoldedRefs(own, ancestorsToRetire);
		const pending: PendingKitchen = {
			userId: context.identity.userId,
			householdId: context.identity.householdId,
			base: plan.base,
			local: validatedNext,
			etag: plan.etag,
			createdAt: effectiveOwn?.pending.createdAt ?? now,
			updatedAt: now,
			writerId,
			writeId: randomId(),
			...(foldedFrom ? { foldedFrom } : {})
		};
		context.viewState = next;
		let durable = false;
		let persistenceError = '';
		try {
			if (enumerableStorage(options.storage)) {
				writePendingJournal(options.storage, pending);
			} else {
				// Minimal Storage shims retain the single-slot legacy format; real localStorage journals
				// use one full snapshot per writer to avoid doubling storage usage.
				writePending(options.storage, pending);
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
			rememberRecord(context, ownRecord, true);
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
		const after = loadJournal(context);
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
		syncReviewedConflictSeed(aggregate.conflicts);
		emitStatus(context);
	}

	function refreshLease(): void {
		if (!leaseHeld && !active) return;
		acquireOrRefreshLease();
		if (restagingFromWake || !active || !isActive(active) || active.syncing || !active.ownDurable) {
			return;
		}
		const tracked = clone(active.ownDurable);
		const durable = readPendingJournal(options.storage, active.user);
		const activeDurable = durable.records.filter(
			(record) =>
				!active!.retiredRecords.some(
					(retired) =>
						retired.writerId === record.writerId && sameVersion(retired.pending, record.pending)
				)
		);
		const unfolded = filterUnfoldedJournalRecords(activeDurable);
		if (
			unfolded.some(
				(record) =>
					record.writerId === tracked.record.writerId &&
					sameVersion(record.pending, tracked.record.pending)
			) ||
			unfolded.some((record) => record.writerId === writerId)
		) {
			return;
		}
		const storedConfirmed = readConfirmed(options.storage, active.identity);
		if (isAcknowledgedByStoredBaseline(tracked, storedConfirmed)) {
			active.ownDurable = null;
			const baseline = refreshBaseline(active);
			const loaded = loadJournal(active);
			const firstPending = firstActivePending(loaded.records);
			const seed = baseline?.state || firstPending?.base || createNewUserState();
			updateAggregate(active, loaded, seed);
			emitStatus(active);
			return;
		}
		if (isRecordFoldedInto(tracked.record, activeDurable)) {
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

	function startSyncPass(
		context: ActiveContext,
		prefer?: 'local' | 'remote',
		expectedEtag?: string | null,
		continuationDepth = 0
	): Promise<void> {
		if (!isActive(context)) return Promise.resolve();
		if (context.syncing && context.activeRun !== null) return context.activeRun;
		let settled = false;
		let chainedPass: Promise<void> | null = null;
		let currentPass: Promise<void> | null = null;
		const pass = (async () => {
			try {
				if (!isActive(context) || context.syncing) return;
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
					context.pending = null;
					context.pendingDurable = false;
					context.blockedByStorage = !!loaded.error;
					context.conflicts = [];
					context.reviewedEtag = null;
					context.reviewedState = null;
					context.error =
						loaded.error || context.storageAlert || (!context.confirmed ? context.loadError : '');
					emitStatus(context);
					return;
				}
				context.passSeq += 1;
				context.lastPassFailed = false;
				const firstPending = firstActivePending(loaded.records) ?? loaded.records[0].pending;
				const seed = baseline?.state || firstPending.base || createNewUserState();
				context.pending = aggregatePending(
					context,
					loaded.records,
					mergePendingKitchenJournal(loaded.records, seed).state
				);
				context.pendingDurable = loaded.durable;
				context.blockedByStorage = loaded.blocked;
				const captured = clone(loaded.records);
				const pinnedEtag = prefer
					? expectedEtag !== undefined
						? expectedEtag
						: context.reviewedEtag
					: undefined;
				context.captured = captured;
				context.syncing = true;
				context.error = '';
				emitStatus(context);
				let shouldContinue = false;
				let saved = false;
				let putSent = false;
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
							return { ...result, state: clone(result.state) };
						},
						put: async (state, etag) => {
							if (!isActive(context))
								throw Object.assign(new Error('Kitchen account changed.'), { status: 409 });
							putSent = true;
							const result = await raw.put(state, etag);
							return { ...result, state: clone(result.state) };
						}
					};
					const result = await syncPendingKitchenJournal(captured, guarded, prefer, pinnedEtag);
					if (!isActive(context)) return;
					if (!result.saved) {
						shouldContinue = false;
						let retireRevertError = '';
						if (!putSent) {
							const current = loadJournal(context);
							const own = current.records.find((record) => record.writerId === writerId);
							if (own && equal(own.pending.local, own.pending.base)) {
								retireRevertError = retireJournalRecords(
									context,
									recordsToRetireWith(current.records, own),
									'The reverted offline changes could not be removed from this device.'
								);
							}
						}
						const after = loadJournal(context);
						const afterPersistent =
							after.error && after.error !== STAGE_QUOTA_ALERT ? after.error : '';
						const alert = retireRevertError || afterPersistent || persistentAlert || after.error;
						context.storageAlert = alert;
						if (!after.records.length) {
							context.pending = null;
							context.pendingDurable = false;
							context.blockedByStorage = !!after.error;
							context.conflicts = [];
							context.reviewedEtag = null;
							context.reviewedState = null;
							context.error = alert || (!context.confirmed ? context.loadError : '');
							return;
						}
						const recomputed = result.remoteState
							? mergePendingKitchenJournal(after.records, result.remoteState)
							: { state: result.state, conflicts: result.conflicts };
						const pendingLocal =
							recomputed.conflicts.length && result.remoteState
								? mergePendingKitchenJournal(after.records, result.remoteState, 'local').state
								: recomputed.state;
						context.pendingDurable = after.durable;
						context.blockedByStorage = after.blocked;
						context.conflicts = clone(recomputed.conflicts);
						context.reviewedEtag = recomputed.conflicts.length ? result.etag : null;
						context.reviewedState =
							recomputed.conflicts.length && result.remoteState ? clone(result.remoteState) : null;
						context.pending = aggregatePending(context, after.records, pendingLocal);
						if (result.staleEtag) {
							context.lastPassFailed = true;
							context.error = recomputed.conflicts.length
								? 'Your household updated while you were reviewing changes. Review the latest conflicts and choose again.'
								: 'Your household updated before your choice could be applied. Retry sync to save your changes.';
						} else if (recomputed.conflicts.length) {
							context.lastPassFailed = true;
							context.error = 'Resolve the kitchen conflicts before syncing these changes.';
						} else {
							context.error = alert;
							const nextDepth = Math.max(continuationDepth + 1, context.burstSavedPasses);
							if (
								continuationDepth < MAX_SYNC_CONTINUATIONS &&
								nextDepth <= MAX_SYNC_CONTINUATIONS
							) {
								shouldContinue = true;
							} else {
								context.lastPassFailed = true;
								context.error ||=
									'Kitchen changes are updating rapidly. Retry sync to finish saving.';
							}
						}
						return;
					}
					context.confirmed = true;
					context.loading = false;
					context.loadError = '';
					saved = true;
					context.burstSavedPasses += 1;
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
								options.storage.removeItem(confirmedKey(context.identity));
							} catch {
								// Ignore blocked or read-only storage when evicting stale confirmed state.
							}
						}
					}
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
						baselineSaveError ||
						retireError ||
						rebaseError ||
						remainingPersistent ||
						persistentAlert;
					context.storageAlert = afterSaveError || remaining.error;
					const merged = updateAggregate(context, remaining, result.state);
					if (remaining.records.length) {
						context.viewState = clone(merged.state);
						context.error = afterSaveError || remaining.error;
						setContextState(context, merged.state);
						const hasNewerRecords = remaining.records.some(
							(record) =>
								!captured.some(
									(done) =>
										done.writerId === record.writerId && sameVersion(done.pending, record.pending)
								)
						);
						const nextDepth = Math.max(continuationDepth + 1, context.burstSavedPasses);
						if (merged.conflicts.length) {
							shouldContinue = false;
							context.error =
								'Newer offline edits overlap saved changes. Review the conflicts before syncing.';
						} else if (hasNewerRecords && nextDepth <= MAX_SYNC_CONTINUATIONS) {
							shouldContinue = true;
						} else if (hasNewerRecords) {
							shouldContinue = false;
							context.error ||=
								'Kitchen changes are updating rapidly. Retry sync to finish saving.';
						}
					} else {
						context.pending = null;
						context.pendingDurable = false;
						context.blockedByStorage = !!remaining.error;
						context.conflicts = [];
						context.viewState = clone(result.state);
						context.error = afterSaveError || remaining.error;
						setContextState(context, result.state);
					}
				} catch (error) {
					shouldContinue = false;
					context.lastPassFailed = true;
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
								retireRevertError = retireJournalRecords(
									context,
									recordsToRetireWith(current.records, own),
									'The reverted offline changes could not be removed from this device.'
								);
							}
						}
						if (retiredOwn) {
							const after = loadJournal(context);
							const afterPersistent =
								after.error && after.error !== STAGE_QUOTA_ALERT ? after.error : '';
							const alert = retireRevertError || afterPersistent || persistentAlert || after.error;
							context.storageAlert = alert;
							if (!after.records.length) {
								context.pending = null;
								context.pendingDurable = false;
								context.blockedByStorage = !!after.error;
								context.conflicts = [];
								context.reviewedEtag = null;
								context.reviewedState = null;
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
								}
								context.error = alert || syncError;
							}
						} else {
							context.error = syncError;
						}
					}
				} finally {
					context.captured = null;
					if (isActive(context)) {
						if (saved) {
							context.reviewedEtag = context.conflicts.length ? savedEtag : null;
							context.reviewedState =
								context.conflicts.length && savedState ? clone(savedState) : null;
						}
						context.syncing = false;
						emitStatus(context);
						if (shouldContinue && context.pending && !context.conflicts.length) {
							chainedPass = startSyncPass(
								context,
								undefined,
								undefined,
								Math.max(continuationDepth + 1, context.burstSavedPasses)
							);
						} else if (currentPass !== null && context.activeRun === currentPass) {
							context.activeRun = null;
						}
					} else if (currentPass !== null && context.activeRun === currentPass) {
						context.activeRun = null;
					}
				}
			} finally {
				settled = true;
			}
		})();
		currentPass = pass;
		if (!settled) {
			context.activeRun = pass;
		} else {
			context.activeRun = chainedPass;
		}
		return pass;
	}

	async function sync(prefer?: 'local' | 'remote', expectedEtag?: string | null): Promise<void> {
		const context = active;
		if (!context || !isActive(context)) return;
		if (context.activeRun === null) {
			context.burstSavedPasses = 0;
			return startSyncPass(context, prefer, expectedEtag, 0);
		}
		const seqAtEntry = context.passSeq;
		while (context.activeRun !== null && isActive(context)) {
			await context.activeRun;
		}
		if (!isActive(context)) return;
		if (prefer !== undefined) {
			context.burstSavedPasses = 0;
			await startSyncPass(context, prefer, expectedEtag, 0);
			while (context.activeRun !== null && isActive(context)) {
				await context.activeRun;
			}
			return;
		}
		if (context.conflicts.length) return;
		const loaded = loadJournal(context);
		if (!loaded.records.length) return;
		if (context.burstSavedPasses > MAX_SYNC_CONTINUATIONS) {
			if (!context.error) {
				context.error = 'Kitchen changes are updating rapidly. Retry sync to finish saving.';
				emitStatus(context);
			}
			return;
		}
		const ranPassSinceEntry = context.passSeq > seqAtEntry;
		if (ranPassSinceEntry && context.lastPassFailed) return;
		await startSyncPass(context, undefined, undefined, context.burstSavedPasses);
		while (context.activeRun !== null && isActive(context)) {
			await context.activeRun;
		}
	}

	function clearContext(): void {
		generation += 1;
		active = null;
		releaseLease();
		options.onStatus({
			ready: false,
			pending: false,
			syncing: false,
			conflicts: [],
			reviewedEtag: null,
			error: ''
		});
	}

	function snapshot(): PendingKitchen | null {
		if (!active || !isActive(active)) return null;
		const baseline = refreshBaseline(active);
		const loaded = loadJournal(active);
		if (!loaded.records.length) return null;
		const firstPending = firstActivePending(loaded.records) ?? loaded.records[0].pending;
		const seed = baseline?.state || firstPending.base || createNewUserState();
		const merged = mergePendingKitchenJournal(loaded.records, seed, 'local');
		return aggregatePending(active, loaded.records, merged.state);
	}

	function quarantined(): QuarantinedJournalEntry[] {
		if (!active || !isActive(active)) return [];
		return readQuarantinedJournal(options.storage, active.user);
	}

	function displaced(): DisplacedHouseholdSnapshot[] {
		if (!active || !isActive(active)) return [];
		return clone(active.displaced);
	}

	function dismissDisplaced(): void {
		const context = active;
		if (!context || !isActive(context) || !context.displaced.length) return;
		let dismissed = dismissedDisplacedMemory.get(context.identity.userId);
		if (!dismissed) {
			dismissed = new Set<string>();
			dismissedDisplacedMemory.set(context.identity.userId, dismissed);
		}
		const hadDisplacedQuarantined = context.displaced.some((entry) => entry.quarantined.length > 0);
		const groups: DisplacedHouseholdJournal[] = [];
		for (const entry of context.displaced) {
			for (const record of entry.records) {
				dismissed.add(displacedRecordToken(entry.householdId, record));
			}
			for (const q of entry.quarantined) {
				dismissed.add(`quarantine\u0000${entry.householdId}\u0000${q.key}`);
			}
			groups.push({
				householdId: entry.householdId,
				records: entry.records,
				quarantined: entry.quarantined,
				error: ''
			});
			const priorKey = identityKey({
				userId: context.identity.userId,
				householdId: entry.householdId
			});
			baselines.delete(priorKey);
			unpersistedBaselines.delete(priorKey);
		}
		try {
			retireDisplacedHouseholdJournals(options.storage, context.user, groups);
		} catch {
			// Keep dismissed markers in memory when browser storage blocks removals.
		}
		try {
			options.storage.removeItem(displacedReplayedKey(context.identity));
		} catch {
			// Keep dismissed markers in memory when browser storage blocks removals.
		}
		replayedDisplacedMemory.delete(context.key);
		context.displaced = [];
		if (
			hadDisplacedQuarantined &&
			context.storageAlert.includes('quarantined') &&
			!readQuarantinedJournal(options.storage, context.user).length
		) {
			const currentLoaded = loadJournal(context);
			if (!currentLoaded.error) {
				context.storageAlert = '';
				context.error = context.confirmed || currentLoaded.records.length ? '' : context.loadError;
			}
		}
		emitStatus(context);
	}

	function exportBackup(): KitchenBackupPayload | null {
		if (!active || !isActive(active)) return null;
		const snap = snapshot();
		const quarantinedEntries = readQuarantinedJournal(options.storage, active.user);
		const displacedEntries: DisplacedBackupEntry[] = active.displaced.map((entry) => ({
			householdId: entry.householdId,
			base: clone(entry.base),
			state: entry.local ? clone(entry.local) : null,
			...(entry.quarantined.length ? { quarantined: clone(entry.quarantined) } : {})
		}));
		if (quarantinedEntries.length && displacedEntries.length) {
			return {
				...(snap ? { pending: snap.local } : {}),
				quarantined: quarantinedEntries,
				displaced: displacedEntries
			};
		}
		if (quarantinedEntries.length) {
			return {
				...(snap ? { pending: snap.local } : {}),
				quarantined: quarantinedEntries
			};
		}
		if (displacedEntries.length) {
			return {
				...(snap ? { pending: snap.local } : {}),
				displaced: displacedEntries
			};
		}
		return snap ? snap.local : null;
	}

	return {
		prepare,
		failLoad,
		initialize,
		restore,
		stage,
		sync,
		snapshot,
		quarantined,
		displaced,
		dismissDisplaced,
		exportBackup,
		clearContext,
		refreshLease,
		releaseLease
	};
}

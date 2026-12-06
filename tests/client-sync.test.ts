import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, createNewUserState, createUnhydratedState } from '../src/lib/data.ts';
import {
	createKitchenPersistence,
	createKitchenSync,
	MAX_SYNC_CONTINUATIONS,
	purgeHouseholdStorage,
	type SyncStatus
} from '../src/lib/client-sync.ts';
import { mergeKitchenUndo } from '../src/lib/client-workflows.ts';
import { sanitizeKitchenState } from '../src/lib/guest-storage.ts';
import {
	addPantryItems,
	deleteMeal,
	deleteShoppingItem,
	restoreShoppingItem,
	upsertMeal
} from '../src/lib/kitchen-workflows.ts';
import { MAX_RECIPES } from '../src/lib/recipe-collection.ts';
import { appStateSchema, validateKitchenState } from '../src/lib/state-schema.ts';
import type { AppState, Meal, Recipe, User } from '../src/lib/types.ts';
import {
	jsonEqual,
	mergeKitchenStates,
	readPendingJournal,
	writePendingJournal,
	type KitchenTransport
} from '../src/lib/offline-sync.ts';

process.env.FLAVORITHM_DB_PATH ||= ':memory:';
const sqliteBackendModulePath: string = '../src/lib/server/db.ts';
const sqliteBackend = await import(sqliteBackendModulePath);

function requireValidState(state: AppState): AppState {
	const parsed = validateKitchenState(state);
	assert.ok(parsed, 'Expected kitchen state to satisfy shared schema');
	return parsed;
}

function memoryStorage() {
	const values = new Map<string, string>();
	return {
		values,
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
		removeItem: (key: string) => {
			values.delete(key);
		}
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

const makeUser = (id = 'user-a', householdId = 'home-a'): User => ({
	id,
	householdId,
	name: id,
	email: `${id}@example.test`
});

function harness(args: {
	user: User | null;
	storage?: ReturnType<typeof memoryStorage>;
	sessionStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
	writerId?: string;
	now?: () => number;
	leaseTtlMs?: number;
	reactiveStage?: boolean;
	transport?: (user: User) => KitchenTransport;
	initial?: AppState;
}) {
	const storage = args.storage || memoryStorage();
	let currentUser = args.user;
	let currentState = structuredClone(args.initial || createNewUserState());
	const statuses: SyncStatus[] = [];
	const setStates: AppState[] = [];
	const controller = createKitchenSync({
		storage,
		sessionStorage: args.sessionStorage,
		writerId: args.writerId,
		now: args.now,
		leaseTtlMs: args.leaseTtlMs,
		getUser: () => currentUser,
		getState: () => currentState,
		setState: (state) => {
			currentState = structuredClone(state);
			setStates.push(structuredClone(state));
			if (args.reactiveStage) {
				const snapshot = JSON.stringify(currentState);
				queueMicrotask(() => {
					if (currentUser) controller.stage(JSON.parse(snapshot));
				});
			}
		},
		onStatus: (status) => statuses.push(status),
		transport: (user) => {
			if (!args.transport) throw new Error('No transport configured');
			return args.transport(user);
		}
	});
	return {
		controller,
		storage,
		statuses,
		setStates,
		get user() {
			return currentUser;
		},
		set user(user: User | null) {
			currentUser = user;
		},
		get state() {
			return currentState;
		},
		set state(state: AppState) {
			currentState = structuredClone(state);
		}
	};
}

function transportFor(user: User, state: AppState, etag = 'v1'): KitchenTransport {
	let current = structuredClone(state);
	let currentEtag = etag;
	return {
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(current),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (next, _ifMatch) => {
			current = structuredClone(next);
			currentEtag = `${currentEtag}-saved`;
			return { state: structuredClone(current), etag: currentEtag };
		}
	};
}

test('a failed network sync keeps a durable queue that restores after reload', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 25;
	const storage = memoryStorage();
	const first = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				throw new Error('Network unavailable');
			},
			put: async () => {
				throw new Error('Network unavailable');
			}
		})
	});
	first.controller.initialize(user, base, 'v1');
	first.controller.stage(local);
	assert.equal(first.controller.snapshot()?.local.preferences.maxTime, 25);
	await first.controller.sync();
	assert.equal(first.controller.snapshot()?.local.preferences.maxTime, 25);
	assert.match(first.statuses.at(-1)?.error || '', /Network unavailable/);

	const reloaded = harness({ user, storage });
	assert.equal(reloaded.controller.restore(user), true);
	assert.equal(reloaded.state.preferences.maxTime, 25);
	assert.equal(reloaded.controller.snapshot()?.local.preferences.maxTime, 25);
});

test('switching accounts while a GET is in flight prevents the stale callback from writing or restoring state', async () => {
	const userA = makeUser('user-a', 'home-a');
	const userB = makeUser('user-b', 'home-b');
	const baseA = createNewUserState();
	const localA = structuredClone(baseA);
	localA.preferences.maxTime = 18;
	const baseB = createNewUserState();
	baseB.preferences.allergies = 'sesame';
	const getA = deferred<{ state: AppState; etag: string; userId: string; householdId: string }>();
	let writesA = 0;
	const sync = harness({
		user: userA,
		transport: (user) =>
			user.id === userA.id
				? {
						identity: { userId: userA.id, householdId: userA.householdId },
						get: () => getA.promise,
						put: async (state, etag) => {
							if (etag === 'a1') {
								throw Object.assign(new Error('Precondition Failed'), { status: 412 });
							}
							writesA += 1;
							return { state, etag: 'saved-a' };
						}
					}
				: transportFor(userB, baseB)
	});
	sync.controller.initialize(userA, baseA, 'a1');
	sync.controller.stage(localA);
	const inFlight = sync.controller.sync();
	await Promise.resolve();
	sync.user = userB;
	sync.controller.initialize(userB, baseB, 'b1');
	getA.resolve({
		state: localA,
		etag: 'a2',
		userId: userA.id,
		householdId: userA.householdId
	});
	await inFlight;
	assert.equal(writesA, 0);
	assert.equal(sync.state.preferences.allergies, 'sesame');
	assert.equal(sync.controller.snapshot(), null);
	assert.ok(
		[...sync.storage.values.keys()].some(
			(key) =>
				key.startsWith(
					`flavorithm-pending-journal:v1:${encodeURIComponent(userA.id)}:${encodeURIComponent(userA.householdId)}:`
				) && sync.storage.values.has(key)
		)
	);
});

test('edits staged during an in-flight save are rebased and then synced without being dropped', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const firstEdit = structuredClone(base);
	firstEdit.preferences.maxTime = 20;
	const latestEdit = structuredClone(firstEdit);
	latestEdit.preferences.allergies = 'walnuts';
	const firstPut = deferred<{ state: AppState; etag: string }>();
	const secondPut = deferred<void>();
	let server = structuredClone(base);
	let putCount = 0;
	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: putCount === 0 ? 'v1' : 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				putCount += 1;
				if (putCount === 1) {
					server = structuredClone(state);
					return firstPut.promise;
				}
				server = structuredClone(state);
				secondPut.resolve();
				return { state: structuredClone(server), etag: 'v3' };
			}
		})
	});
	sync.controller.initialize(user, base, 'v1');
	sync.controller.stage(firstEdit);
	const inFlight = sync.controller.sync();
	await Promise.resolve();
	sync.state = latestEdit;
	sync.controller.stage(latestEdit);
	firstPut.resolve({ state: structuredClone(firstEdit), etag: 'v2' });
	await inFlight;
	await secondPut.promise;
	for (let attempt = 0; attempt < 10 && sync.controller.snapshot(); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	assert.equal(putCount, 2);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.state.preferences.maxTime, 20);
	assert.equal(sync.state.preferences.allergies, 'walnuts');
});

test('undo reverts staged during an in-flight PUT retain a fresh writeId, rebase, and restore server state', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.shopping.push(
		{ id: 'milk', name: 'whole milk', quantity: 1, unit: 'gallon', checked: false },
		{ id: 'lemons', name: 'lemons', quantity: 4, unit: 'piece', checked: false }
	);
	const removedMilk = structuredClone(base);
	removedMilk.shopping = removedMilk.shopping.filter((item) => item.id !== 'milk');

	const firstPut = deferred<{ state: AppState; etag: string }>();
	const secondPut = deferred<void>();
	let server = structuredClone(base);
	let putCount = 0;
	const sync = harness({
		user,
		reactiveStage: true,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: new Proxy(structuredClone(server), {}),
				etag: putCount === 0 ? 'v1' : 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				putCount += 1;
				server = requireValidState(state);
				if (putCount === 1) {
					return firstPut.promise;
				}
				secondPut.resolve();
				return { state: new Proxy(structuredClone(server), {}), etag: 'v3' };
			}
		})
	});

	sync.controller.initialize(user, new Proxy(structuredClone(base), {}), 'v1');
	await Promise.resolve();
	sync.state = removedMilk;
	sync.controller.stage(removedMilk);
	const journalKey = [...sync.storage.values.keys()].find((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.ok(journalKey);
	const initialWriteId = JSON.parse(sync.storage.getItem(journalKey) || '{}').writeId;

	const inFlight = sync.controller.sync();
	for (let tick = 0; tick < 10 && putCount < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(putCount, 1);
	sync.setStates.length = 0;

	// Simulate toastUndo restoring a Svelte proxy-wrapped snapshot while PUT /api/state is in flight.
	sync.state = base;
	sync.controller.stage(new Proxy(structuredClone(base), {}));
	const revertRaw = sync.storage.getItem(journalKey);
	assert.ok(revertRaw, 'in-flight undo revert must stay in the local journal');
	const revertEntry = JSON.parse(revertRaw);
	assert.notEqual(revertEntry.writeId, initialWriteId);
	assert.deepEqual(
		revertEntry.local.shopping.map((item: { id: string }) => item.id),
		['milk', 'lemons']
	);

	firstPut.resolve({ state: new Proxy(structuredClone(removedMilk), {}), etag: 'v2' });
	await inFlight;
	await secondPut.promise;
	for (let attempt = 0; attempt < 20 && sync.controller.snapshot(); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}

	assert.equal(putCount, 2);
	assert.equal(
		sync.setStates.some((snapshot) => !snapshot.shopping.some((item) => item.id === 'milk')),
		false,
		'UI state must never reset to the undone deletion when the first PUT finishes'
	);
	assert.deepEqual(
		sync.state.shopping.map((item) => item.id),
		['milk', 'lemons']
	);
	assert.deepEqual(
		server.shopping.map((item) => item.id),
		['milk', 'lemons']
	);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.storage.getItem(journalKey), null);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
});

test('double-toggling back to serverState during an in-flight PUT retires the slot without a second PUT', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.shopping.push({
		id: 'eggs',
		name: 'eggs',
		quantity: 12,
		unit: 'piece',
		checked: false
	});
	const checkedEggs = structuredClone(base);
	checkedEggs.shopping[0].checked = true;

	const firstPut = deferred<{ state: AppState; etag: string }>();
	let server = structuredClone(base);
	let getCount = 0;
	let putCount = 0;
	const sync = harness({
		user,
		reactiveStage: true,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				getCount += 1;
				return {
					state: structuredClone(server),
					etag: putCount === 0 ? 'v1' : 'v2',
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async (state) => {
				putCount += 1;
				server = requireValidState(state);
				if (putCount === 1) return firstPut.promise;
				return { state: structuredClone(server), etag: 'v3' };
			}
		})
	});

	sync.controller.initialize(user, base, 'v1');
	await Promise.resolve();
	sync.state = checkedEggs;
	sync.controller.stage(checkedEggs);

	const inFlight = sync.controller.sync();
	for (let tick = 0; tick < 10 && putCount < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(putCount, 1);

	// Uncheck back to base, then check again while the first PUT is still in flight.
	sync.state = base;
	sync.controller.stage(base);
	sync.state = checkedEggs;
	sync.controller.stage(checkedEggs);

	firstPut.resolve({ state: structuredClone(checkedEggs), etag: 'v2' });
	await inFlight;
	for (let tick = 0; tick < 10; tick += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}

	assert.equal(getCount, 0);
	assert.equal(putCount, 1);
	assert.equal(sync.state.shopping[0]?.checked, true);
	assert.equal(server.shopping[0]?.checked, true);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(
		[...sync.storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
});

test('reverting to baseline during an in-flight GET error or conflict retires own, while PUT errors retain own', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const edited = structuredClone(base);
	edited.preferences.maxTime = 20;

	// 1. GET network error after in-flight revert retires own without leaving phantom pending state.
	const failingGet = deferred<{
		state: AppState;
		etag: string;
		userId: string;
		householdId: string;
	}>();
	let puts = 0;
	let failingGetEntered = false;
	const getErrorSync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: () => {
				failingGetEntered = true;
				return failingGet.promise;
			},
			put: async (state, etag) => {
				if (etag === 'v1') {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				puts += 1;
				return { state, etag: 'v2' };
			}
		})
	});
	getErrorSync.controller.initialize(user, base, 'v1');
	getErrorSync.state = edited;
	getErrorSync.controller.stage(edited);
	const inFlightGetError = getErrorSync.controller.sync();
	for (let tick = 0; tick < 10 && !failingGetEntered; tick += 1) {
		await Promise.resolve();
	}
	getErrorSync.state = base;
	getErrorSync.controller.stage(base);
	assert.ok(
		[...getErrorSync.storage.values.keys()].some((key) =>
			key.startsWith('flavorithm-pending-journal:')
		)
	);
	failingGet.reject(new Error('Network unavailable'));
	await inFlightGetError;
	assert.equal(puts, 0);
	assert.equal(getErrorSync.controller.snapshot(), null);
	assert.equal(
		[...getErrorSync.storage.values.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		).length,
		0
	);
	assert.equal(getErrorSync.state.preferences.maxTime, base.preferences.maxTime);
	assert.equal(getErrorSync.statuses.at(-1)?.pending, false);
	assert.equal(getErrorSync.statuses.at(-1)?.error, '');

	// 2. Non-saving conflict exit (GET succeeds, no PUT sent) after in-flight revert also retires own.
	const conflictGet = deferred<{
		state: AppState;
		etag: string;
		userId: string;
		householdId: string;
	}>();
	const remoteConflict = structuredClone(base);
	remoteConflict.preferences.maxTime = 60;
	let conflictGetEntered = false;
	const conflictSync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: () => {
				conflictGetEntered = true;
				return conflictGet.promise;
			},
			put: async (state, etag) => {
				if (etag !== 'v2') {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				puts += 1;
				return { state, etag: 'v3' };
			}
		})
	});
	conflictSync.controller.initialize(user, base, 'v1');
	conflictSync.state = edited;
	conflictSync.controller.stage(edited);
	const inFlightConflict = conflictSync.controller.sync();
	for (let tick = 0; tick < 10 && !conflictGetEntered; tick += 1) {
		await Promise.resolve();
	}
	conflictSync.state = base;
	conflictSync.controller.stage(base);
	conflictGet.resolve({
		state: remoteConflict,
		etag: 'v2',
		userId: user.id,
		householdId: user.householdId
	});
	await inFlightConflict;
	assert.equal(puts, 0);
	assert.equal(conflictSync.controller.snapshot(), null);
	assert.equal(conflictSync.statuses.at(-1)?.pending, false);
	assert.deepEqual(conflictSync.statuses.at(-1)?.conflicts, []);
	assert.equal(conflictSync.statuses.at(-1)?.error, '');

	// 3. If PUT was already sent before throwing, own is retained because server persistence is indeterminate.
	const failingPut = deferred<{ state: AppState; etag: string }>();
	let putCalls = 0;
	const putErrorSync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(base),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: () => {
				putCalls += 1;
				return failingPut.promise;
			}
		})
	});
	putErrorSync.controller.initialize(user, base, 'v1');
	putErrorSync.state = edited;
	putErrorSync.controller.stage(edited);
	const inFlightPutError = putErrorSync.controller.sync();
	for (let tick = 0; tick < 10 && putCalls < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(putCalls, 1);
	putErrorSync.state = base;
	putErrorSync.controller.stage(base);
	failingPut.reject(new Error('Connection reset'));
	await inFlightPutError;
	assert.ok(putErrorSync.controller.snapshot());
	assert.equal(putErrorSync.statuses.at(-1)?.pending, true);
	assert.equal(putErrorSync.statuses.at(-1)?.error, 'Connection reset');
});

test('reverting to baseline during sync(remote) rebases onto previous local state to keep revert conflicts and deltas', async () => {
	for (const resolution of ['local', 'remote'] as const) {
		const user = makeUser(`user-revert-${resolution}`, `home-revert-${resolution}`);
		const base = createNewUserState();
		base.pantry.push({
			id: 'garlic',
			name: 'garlic',
			quantity: 4,
			unit: 'clove',
			category: 'Produce'
		});
		const firstLocal = structuredClone(base);
		firstLocal.preferences.maxTime = 20;
		firstLocal.pantry = [];

		const remoteConflict = structuredClone(base);
		remoteConflict.preferences.maxTime = 60;

		const firstPut = deferred<{ state: AppState; etag: string }>();
		let server = structuredClone(remoteConflict);
		let currentEtag = 'etag-2';
		let putCount = 0;

		const sync = harness({
			user,
			reactiveStage: true,
			transport: () => ({
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => ({
					state: structuredClone(server),
					etag: currentEtag,
					userId: user.id,
					householdId: user.householdId
				}),
				put: async (state, etag) => {
					if (etag !== currentEtag) {
						throw Object.assign(new Error('Precondition Failed'), { status: 412 });
					}
					putCount += 1;
					server = requireValidState(state);
					if (putCount === 1) return firstPut.promise;
					currentEtag = 'etag-4';
					return { state: structuredClone(server), etag: currentEtag };
				}
			})
		});

		sync.controller.initialize(user, base, 'etag-1');
		await Promise.resolve();
		sync.state = firstLocal;
		sync.controller.stage(firstLocal);
		await sync.controller.sync();
		assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-2');
		assert.deepEqual(sync.statuses.at(-1)?.conflicts, [
			{
				path: 'kitchen.preferences.maxTime',
				local: 20,
				remote: 60
			}
		]);

		const resolvingRemote = sync.controller.sync('remote');
		for (let tick = 0; tick < 10 && putCount < 1; tick += 1) {
			await Promise.resolve();
		}
		assert.equal(putCount, 1);

		// Undo back to base while sync('remote') PUT (which saves maxTime: 60, pantry: []) is in flight.
		sync.state = base;
		sync.controller.stage(base);

		currentEtag = 'etag-3';
		firstPut.resolve({ state: structuredClone(server), etag: currentEtag });
		await resolvingRemote;
		await Promise.resolve();
		await Promise.resolve();

		assert.equal(putCount, 1);
		assert.ok(sync.controller.snapshot());
		assert.equal(sync.statuses.at(-1)?.pending, true);
		assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-3');
		assert.deepEqual(sync.statuses.at(-1)?.conflicts, [
			{
				path: 'kitchen.preferences.maxTime',
				local: 45,
				remote: 60
			}
		]);
		assert.equal(sync.state.preferences.maxTime, 45);
		assert.deepEqual(
			sync.state.pantry.map((item) => item.id),
			['garlic']
		);

		await sync.controller.sync(resolution);
		await Promise.resolve();
		assert.equal(putCount, 2);
		assert.equal(sync.controller.snapshot(), null);
		assert.equal(sync.statuses.at(-1)?.pending, false);
		assert.deepEqual(sync.statuses.at(-1)?.conflicts, []);
		assert.equal(server.preferences.maxTime, resolution === 'local' ? 45 : 60);
		assert.deepEqual(
			server.pantry.map((item) => item.id),
			['garlic'],
			'non-conflicting revert delta (restored garlic) must be preserved under both resolutions'
		);
	}
});

test('in-flight reverts on compacted journals retire folded ancestors on GET failure and stay retired across refreshLease', async () => {
	let clock = 1_000;
	const user = makeUser('compact-revert-u', 'compact-revert-h');
	const base = createNewUserState();
	base.shopping.push({
		id: 'bread',
		name: 'sourdough bread',
		quantity: 1,
		unit: 'loaf',
		checked: false
	});
	const stepOne = structuredClone(base);
	stepOne.preferences.maxTime = 30;
	const stepTwo = structuredClone(stepOne);
	stepTwo.shopping = [];

	// 1. Folded ancestor whose earlier removeItem failed does not resurrect when an in-flight revert exits via GET error.
	const stickyAncestorStorage = memoryStorage();
	const originalRemove = stickyAncestorStorage.removeItem;
	let blockFirstRemove = true;
	stickyAncestorStorage.removeItem = (key) => {
		if (blockFirstRemove && key.startsWith('flavorithm-pending-journal:')) {
			blockFirstRemove = false;
			throw new Error('QuotaExceededError');
		}
		originalRemove(key);
	};

	const tabOne = harness({ user, storage: stickyAncestorStorage, now: () => clock });
	tabOne.controller.initialize(user, base, 'v1');
	tabOne.state = stepOne;
	tabOne.controller.stage(stepOne);
	tabOne.controller.releaseLease();

	clock += 50;
	const failingGet = deferred<{
		state: AppState;
		etag: string;
		userId: string;
		householdId: string;
	}>();
	let tabTwoGetEntered = false;
	const tabTwo = harness({
		user,
		storage: stickyAncestorStorage,
		now: () => clock,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: () => {
				tabTwoGetEntered = true;
				return failingGet.promise;
			},
			put: async (state, etag) => {
				if (etag === 'v1') {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				return { state, etag: 'unused' };
			}
		})
	});
	assert.equal(tabTwo.controller.restore(user), true);
	tabTwo.state = stepTwo;
	tabTwo.controller.stage(stepTwo);
	assert.equal(
		[...stickyAncestorStorage.values.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		).length,
		2,
		'blocked removeItem leaves folded ancestor in storage alongside compacted entry'
	);

	const inFlightGet = tabTwo.controller.sync();
	for (let tick = 0; tick < 10 && !tabTwoGetEntered; tick += 1) {
		await Promise.resolve();
	}
	clock += 10;
	tabTwo.state = base;
	tabTwo.controller.stage(base);
	failingGet.reject(new Error('Offline'));
	await inFlightGet;

	assert.equal(tabTwo.controller.snapshot(), null);
	assert.equal(
		[...stickyAncestorStorage.values.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		).length,
		0,
		'retiring an in-flight revert on GET error must also retire its newly exposed folded ancestor'
	);
	clock += 60_000;
	tabTwo.controller.refreshLease();
	assert.equal(tabTwo.controller.snapshot(), null);

	// 2. Compacted journal reverted during in-flight PUT syncs back to base and stays retired after refreshLease.
	const cleanStorage = memoryStorage();
	const firstPut = deferred<{ state: AppState; etag: string }>();
	const secondPut = deferred<void>();
	let server = structuredClone(base);
	let putCount = 0;
	const writerA = harness({ user, storage: cleanStorage, now: () => clock });
	writerA.controller.initialize(user, base, 'v1');
	writerA.state = stepOne;
	writerA.controller.stage(stepOne);
	writerA.controller.releaseLease();

	clock += 50;
	const writerB = harness({
		user,
		storage: cleanStorage,
		now: () => clock,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: putCount === 0 ? 'v1' : 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				putCount += 1;
				server = requireValidState(state);
				if (putCount === 1) return firstPut.promise;
				secondPut.resolve();
				return { state: structuredClone(server), etag: 'v3' };
			}
		})
	});
	assert.equal(writerB.controller.restore(user), true);
	writerB.state = stepTwo;
	writerB.controller.stage(stepTwo);

	const inFlightPut = writerB.controller.sync();
	for (let tick = 0; tick < 10 && putCount < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(putCount, 1);

	clock += 10;
	writerB.state = base;
	writerB.controller.stage(base);

	firstPut.resolve({ state: structuredClone(stepTwo), etag: 'v2' });
	await inFlightPut;
	await secondPut.promise;
	for (let attempt = 0; attempt < 20 && writerB.controller.snapshot(); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}

	assert.equal(putCount, 2);
	assert.deepEqual(
		server.shopping.map((item) => item.id),
		['bread']
	);
	assert.equal(server.preferences.maxTime, base.preferences.maxTime);
	assert.equal(writerB.controller.snapshot(), null);
	writerB.controller.stage(structuredClone(writerB.state), { echo: true });
	clock += 60_000;
	writerB.controller.refreshLease();
	assert.equal(writerB.controller.snapshot(), null);
	assert.equal(writerB.statuses.at(-1)?.pending, false);
});

test('multi-writer post-save cleanup still retires later acknowledged journals after an earlier writer error', async () => {
	let clock = 1_000;
	const user = makeUser('multi-retire-u', 'multi-retire-h');
	const base = createNewUserState();
	base.shopping.push({
		id: 'milk',
		name: 'whole milk',
		quantity: 1,
		unit: 'gallon',
		checked: false
	});
	const editA = structuredClone(base);
	editA.preferences.maxTime = 25;
	const toggleA = structuredClone(base);
	toggleA.preferences.maxTime = 30;
	const editB = structuredClone(editA);
	editB.shopping[0].checked = true;

	// 1. Cleanup failure on writer-a does not skip retiring writer-b's acknowledged journal.
	const cleanupStorage = memoryStorage();
	const originalRemove = cleanupStorage.removeItem;
	let blockWriterARemove = false;
	const keyPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`;
	const keyA = `${keyPrefix}writer-a`;
	const keyB = `${keyPrefix}writer-b`;
	cleanupStorage.removeItem = (key) => {
		if (blockWriterARemove && key === keyA) {
			throw new Error('Blocked removeItem for writer-a');
		}
		originalRemove(key);
	};

	const firstPut = deferred<{ state: AppState; etag: string }>();
	let server = structuredClone(base);
	let putCount = 0;

	const writerA = harness({
		user,
		storage: cleanupStorage,
		writerId: 'writer-a',
		now: () => clock
	});
	writerA.controller.initialize(user, base, 'v1');
	writerA.state = editA;
	writerA.controller.stage(editA);

	clock += 50;
	const writerB = harness({
		user,
		storage: cleanupStorage,
		writerId: 'writer-b',
		now: () => clock,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: putCount === 0 ? 'v1' : 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				putCount += 1;
				server = requireValidState(state);
				if (putCount === 1) return firstPut.promise;
				return { state: structuredClone(server), etag: 'v3' };
			}
		})
	});
	assert.equal(writerB.controller.restore(user), true);
	writerB.state = editB;
	writerB.controller.stage(editB);
	assert.ok(cleanupStorage.getItem(keyA));
	assert.ok(cleanupStorage.getItem(keyB));

	const inFlightPut = writerB.controller.sync();
	for (let tick = 0; tick < 10 && putCount < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(putCount, 1);

	// Both writers stage newer writeIds while PUT is in flight whose deltas are already included in editB.
	clock += 10;
	writerA.state = toggleA;
	writerA.controller.stage(toggleA);
	clock += 10;
	writerA.state = editA;
	writerA.controller.stage(editA);

	clock += 10;
	writerB.state = editA;
	writerB.controller.stage(editA);
	clock += 10;
	writerB.state = editB;
	writerB.controller.stage(editB);

	blockWriterARemove = true;
	firstPut.resolve({ state: structuredClone(editB), etag: 'v2' });
	await inFlightPut;
	for (let tick = 0; tick < 10; tick += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}

	assert.equal(
		putCount,
		1,
		'acknowledged later writer must not trigger a redundant continuation PUT'
	);
	assert.equal(cleanupStorage.getItem(keyB), null, 'writer-b journal must be retired from storage');
	assert.ok(cleanupStorage.getItem(keyA), 'writer-a journal stayed unremovable while blocked');
	assert.equal(writerB.controller.snapshot(), null);
	assert.equal(writerB.statuses.at(-1)?.pending, false);
	assert.equal(
		writerB.statuses.at(-1)?.error,
		'The server saved these changes, but acknowledged journal entries could not be retired.'
	);

	// Once writer-a's stuck slot clears and household state unchecks milk on v3, no stale writer-b baseline causes false conflicts.
	blockWriterARemove = false;
	cleanupStorage.removeItem(keyA);
	const serverV3 = structuredClone(editB);
	serverV3.shopping[0].checked = false;
	const reloaded = harness({ user, storage: cleanupStorage, now: () => clock });
	reloaded.controller.initialize(user, serverV3, 'v3');
	assert.equal(reloaded.controller.snapshot(), null);
	assert.deepEqual(reloaded.statuses.at(-1)?.conflicts, []);
	assert.equal(reloaded.state.shopping[0]?.checked, false);

	// 2. Rebase durability failure on writer-a keeps the first error while still retiring writer-b's acknowledged journal.
	const rebaseStorage = memoryStorage();
	const originalSet = rebaseStorage.setItem;
	const originalRebaseRemove = rebaseStorage.removeItem;
	let failWriterARebase = false;
	let failWriterCRemove = false;
	const keyC = `${keyPrefix}writer-c`;
	rebaseStorage.setItem = (key, value) => {
		if (failWriterARebase && key === keyA) {
			throw new Error('QuotaExceededError');
		}
		originalSet(key, value);
	};
	rebaseStorage.removeItem = (key) => {
		if (failWriterCRemove && key === keyC) {
			throw new Error('Blocked removeItem for writer-c');
		}
		originalRebaseRemove(key);
	};

	const secondScenarioPut = deferred<{ state: AppState; etag: string }>();
	let secondServer = structuredClone(base);
	let secondPutCount = 0;

	clock += 100;
	const tabA = harness({ user, storage: rebaseStorage, writerId: 'writer-a', now: () => clock });
	tabA.controller.initialize(user, base, 'v1');
	tabA.state = editA;
	tabA.controller.stage(editA);

	clock += 50;
	const tabC = harness({ user, storage: rebaseStorage, writerId: 'writer-c', now: () => clock });
	assert.equal(tabC.controller.restore(user), true);
	const editC = structuredClone(editA);
	editC.preferences.allergies = 'peanuts';
	tabC.state = editC;
	tabC.controller.stage(editC);

	clock += 50;
	const tabB = harness({
		user,
		storage: rebaseStorage,
		writerId: 'writer-b',
		now: () => clock,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(secondServer),
				etag: secondPutCount === 0 ? 'v1' : 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				secondPutCount += 1;
				secondServer = requireValidState(state);
				if (secondPutCount === 1) return secondScenarioPut.promise;
				return { state: structuredClone(secondServer), etag: 'v3' };
			}
		})
	});
	assert.equal(tabB.controller.restore(user), true);
	const editABC = structuredClone(editC);
	editABC.shopping[0].checked = true;
	tabB.state = editABC;
	tabB.controller.stage(editABC);

	const secondInFlight = tabB.controller.sync();
	for (let tick = 0; tick < 10 && secondPutCount < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(secondPutCount, 1);

	// writer-a stages a genuinely newer edit (needs rebase), while writer-b and writer-c double-toggle back to editABC.
	clock += 10;
	const newerA = structuredClone(editA);
	newerA.preferences.maxTime = 15;
	tabA.state = newerA;
	tabA.controller.stage(newerA);

	clock += 10;
	tabB.state = editC;
	tabB.controller.stage(editC);
	clock += 10;
	tabB.state = editABC;
	tabB.controller.stage(editABC);

	clock += 10;
	tabC.state = editA;
	tabC.controller.stage(editA);
	clock += 10;
	tabC.state = editC;
	tabC.controller.stage(editC);

	failWriterARebase = true;
	failWriterCRemove = true;
	secondScenarioPut.resolve({ state: structuredClone(editABC), etag: 'v2' });
	await secondInFlight;

	assert.equal(
		rebaseStorage.getItem(keyB),
		null,
		'writer-b acknowledged journal must still be retired'
	);
	assert.equal(
		tabB.statuses.find((status) => !status.syncing && status.error !== '')?.error,
		'Earlier edits were saved, but newer edits could not be rebased durably.',
		'first error from writer-a rebase must be kept separately even when later retirement fails'
	);
});

test('unresolved conflicts retain the queue until an explicit resolution is chosen', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 20;
	const remote = structuredClone(base);
	remote.preferences.maxTime = 60;
	let writes = 0;
	const sync = harness({
		user,
		transport: () => {
			const transport = transportFor(user, remote, 'v2');
			return {
				...transport,
				put: async (state, etag) => {
					if (etag !== 'v2') {
						throw Object.assign(new Error('Precondition Failed'), { status: 412 });
					}
					writes += 1;
					return { state, etag: 'v3' };
				}
			};
		}
	});
	sync.controller.initialize(user, base, 'v1');
	sync.controller.stage(local);
	await sync.controller.sync();
	assert.ok(sync.controller.snapshot());
	assert.equal(writes, 0);
	assert.ok(sync.statuses.at(-1)?.conflicts.length);

	await sync.controller.sync('local');
	assert.equal(writes, 1);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.statuses.at(-1)?.conflicts.length, 0);
});

test('storage quota failure keeps edits pending in memory for backup and online sync', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const firstLocal = structuredClone(base);
	firstLocal.preferences.maxTime = 30;
	const latestLocal = structuredClone(base);
	latestLocal.preferences.maxTime = 20;
	const storage = memoryStorage();
	const originalSet = storage.setItem;
	let quotaExceeded = false;
	storage.setItem = (key, value) => {
		if (quotaExceeded && key.startsWith('flavorithm-pending-journal:')) {
			throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
		}
		originalSet(key, value);
	};
	let reads = 0;
	let writes = 0;
	const savedStates: AppState[] = [];
	const sync = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				reads += 1;
				return {
					state: structuredClone(base),
					etag: 'v1',
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async (state) => {
				writes += 1;
				savedStates.push(structuredClone(state));
				return { state: structuredClone(state), etag: 'v2' };
			}
		})
	});
	sync.controller.initialize(user, base, 'v1');
	sync.controller.stage(firstLocal);
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		1
	);

	quotaExceeded = true;
	sync.controller.stage(latestLocal);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	assert.match(sync.statuses.at(-1)?.error || '', /could not be saved on this device/);
	assert.equal(sync.controller.snapshot()?.local.preferences.maxTime, 20);

	await sync.controller.sync();
	assert.equal(reads, 0);
	assert.equal(writes, 1);
	assert.equal(savedStates.at(-1)?.preferences.maxTime, 20);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);
});

test('separate offline writers survive destroy and reload, then sync their disjoint changes', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const server = structuredClone(base);
	let writes = 0;
	const transport = () => {
		const connection = transportFor(user, server, 'v1');
		return {
			...connection,
			put: async (state: AppState) => {
				writes += 1;
				server.pantry = structuredClone(state.pantry);
				server.recipes = structuredClone(state.recipes);
				server.meals = structuredClone(state.meals);
				server.shopping = structuredClone(state.shopping);
				server.preferences = structuredClone(state.preferences);
				return { state: structuredClone(server), etag: 'v2' };
			}
		};
	};
	const tabA = harness({ user, storage, transport });
	const tabB = harness({ user, storage, transport });
	tabA.controller.initialize(user, base, 'v1');
	tabB.controller.initialize(user, base, 'v1');
	const editA = structuredClone(base);
	editA.pantry.push({ id: 'tab-a', name: 'rice', quantity: 2, unit: 'cup', category: 'Pantry' });
	const editB = structuredClone(base);
	editB.shopping.push({ id: 'tab-b', name: 'lemons', quantity: 3, unit: 'piece', checked: false });
	tabA.controller.stage(editA);
	tabB.controller.stage(editB);
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		2
	);
	tabA.controller.clearContext();
	tabB.controller.clearContext();

	const reloaded = harness({ user, storage, transport });
	assert.equal(reloaded.controller.restore(user), true);
	assert.deepEqual(
		reloaded.state.pantry.map((item) => item.id),
		['tab-a']
	);
	assert.deepEqual(
		reloaded.state.shopping.map((item) => item.id),
		['tab-b']
	);
	await reloaded.controller.sync();
	assert.equal(writes, 1);
	assert.equal(reloaded.controller.snapshot(), null);
	assert.deepEqual(
		server.pantry.map((item) => item.id),
		['tab-a']
	);
	assert.deepEqual(
		server.shopping.map((item) => item.id),
		['tab-b']
	);
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);
});

test('cross-tab competing edits surface conflicts and do not PUT until a choice is made', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const remote = structuredClone(base);
	let writes = 0;
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(remote),
			etag: 'v1',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			writes += 1;
			remote.preferences = structuredClone(state.preferences);
			return { state, etag: 'v2' };
		}
	});
	const tabA = harness({ user, storage, transport });
	const tabB = harness({ user, storage, transport });
	tabA.controller.initialize(user, base, 'v1');
	tabB.controller.initialize(user, base, 'v1');
	const localA = structuredClone(base);
	localA.preferences.maxTime = 25;
	const localB = structuredClone(base);
	localB.preferences.maxTime = 70;
	tabA.controller.stage(localA);
	tabB.controller.stage(localB);
	tabA.controller.clearContext();
	tabB.controller.clearContext();

	const reloaded = harness({ user, storage, transport });
	reloaded.controller.restore(user);
	assert.ok(reloaded.statuses.at(-1)?.conflicts.length);
	await reloaded.controller.sync();
	assert.equal(writes, 0);
	assert.ok(reloaded.controller.snapshot());
	assert.ok(reloaded.statuses.at(-1)?.conflicts.length);

	await reloaded.controller.sync('local');
	assert.equal(writes, 1);
	assert.equal(reloaded.controller.snapshot(), null);
});

test('an acknowledgement retires only captured journal versions, preserving a peer write made in flight', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const editA = structuredClone(base);
	editA.preferences.maxTime = 20;
	const editB = structuredClone(base);
	editB.pantry.push({ id: 'peer', name: 'oats', quantity: 1, unit: 'bag', category: 'Pantry' });
	const firstPut = deferred<{ state: AppState; etag: string }>();
	const secondPut = deferred<{ state: AppState; etag: string }>();
	let server = structuredClone(base);
	let getCount = 0;
	let putCount = 0;
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => {
			getCount += 1;
			return {
				state: structuredClone(server),
				etag: putCount === 0 ? 'v1' : 'v2',
				userId: user.id,
				householdId: user.householdId
			};
		},
		put: async (state: AppState) => {
			putCount += 1;
			if (putCount === 1) return firstPut.promise;
			server = structuredClone(state);
			return secondPut.promise;
		}
	});
	const tabA = harness({ user, storage, transport });
	const tabB = harness({ user, storage, transport });
	tabA.controller.initialize(user, base, 'v1');
	tabB.controller.initialize(user, base, 'v1');
	tabA.controller.stage(editA);
	const inFlight = tabA.controller.sync();
	await Promise.resolve();
	tabB.controller.stage(editB);
	const peerKey = [...storage.values.keys()].find(
		(key) =>
			key.startsWith('flavorithm-pending-journal:') && storage.values.get(key)?.includes('peer')
	);
	if (!peerKey) throw new Error('expected the peer tab to persist its journal entry');
	firstPut.resolve({ state: structuredClone(editA), etag: 'v2' });
	server = structuredClone(editA);
	await inFlight;
	for (let attempt = 0; attempt < 20 && putCount < 2; attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	assert.equal(getCount, 0);
	assert.equal(putCount, 2);
	assert.ok(
		storage.getItem(peerKey),
		'the peer journal entry must survive the older acknowledgement'
	);
	secondPut.resolve({ state: structuredClone(server), etag: 'v3' });
	for (let attempt = 0; attempt < 30 && tabA.controller.snapshot(); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	assert.equal(putCount, 2);
	assert.equal(server.preferences.maxTime, 20);
	assert.deepEqual(
		server.pantry.map((item) => item.id),
		['peer']
	);
	assert.equal(storage.getItem(peerKey), null);
});

function quotaMemoryStorage(maxBytes: number) {
	const values = new Map<string, string>();
	let peakBytes = 0;
	const currentBytes = () =>
		[...values.entries()].reduce(
			(sum, [k, v]) => sum + Buffer.byteLength(k, 'utf8') + Buffer.byteLength(v, 'utf8'),
			0
		);
	return {
		values,
		get bytes() {
			return currentBytes();
		},
		get peakBytes() {
			return peakBytes;
		},
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			const previous = values.get(key);
			values.set(key, value);
			const total = currentBytes();
			if (total > maxBytes) {
				if (previous === undefined) values.delete(key);
				else values.set(key, previous);
				throw new Error('QuotaExceededError');
			}
			if (total > peakBytes) peakBytes = total;
		},
		removeItem: (key: string) => {
			values.delete(key);
		}
	};
}

test('staging edits across 65 offline reloads keeps 1 journal entry and fits within 5 MiB for 250 recipes', () => {
	const user = makeUser();
	const base = createNewUserState();
	base.recipes = Array.from({ length: MAX_RECIPES }, (_, index) => ({
		...structuredClone(seedRecipes[index % seedRecipes.length]),
		id: `recipe-${index}`
	}));
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 100, unit: 'cup', category: 'Pantry' }];
	const fiveMiB = 5 * 1024 * 1024;

	// Case 1: Reopen cycles without sessionStorage (unleased ancestor compaction)
	const reopenStorage = quotaMemoryStorage(fiveMiB);
	const initial = harness({ user, storage: reopenStorage, initial: base });
	initial.controller.initialize(user, base, 'v1');
	const firstEdit = structuredClone(base);
	firstEdit.pantry[0].quantity = 99;
	initial.controller.stage(firstEdit);
	initial.controller.releaseLease();

	for (let reload = 1; reload <= 65; reload += 1) {
		const reopened = harness({ user, storage: reopenStorage });
		assert.equal(reopened.controller.restore(user), true);
		assert.equal(reopened.state.pantry[0].quantity, 100 - reload);
		const next = structuredClone(reopened.state);
		next.pantry[0].quantity = 100 - reload - 1;
		reopened.controller.stage(next);
		assert.equal(reopened.statuses.at(-1)?.error, '');
		const journalKeys = [...reopenStorage.values.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		);
		assert.equal(journalKeys.length, 1);
		reopened.controller.releaseLease();
	}
	assert.ok(reopenStorage.peakBytes < fiveMiB);

	// Case 2: Same-tab reloads with shared sessionStorage still mint unique context writerIds and compact released slots
	const reloadStorage = quotaMemoryStorage(fiveMiB);
	const tabSession = memoryStorage();
	const mounted = harness({
		user,
		storage: reloadStorage,
		sessionStorage: tabSession,
		initial: base
	});
	mounted.controller.initialize(user, base, 'v1');
	mounted.controller.stage(firstEdit);
	mounted.controller.releaseLease();

	for (let reload = 1; reload <= 65; reload += 1) {
		const reloaded = harness({ user, storage: reloadStorage, sessionStorage: tabSession });
		assert.equal(reloaded.controller.restore(user), true);
		const next = structuredClone(reloaded.state);
		next.pantry[0].quantity = 100 - reload - 1;
		reloaded.controller.stage(next);
		const journalKeys = [...reloadStorage.values.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		);
		assert.equal(journalKeys.length, 1);
		reloaded.controller.releaseLease();
	}
	assert.ok(reloadStorage.peakBytes < fiveMiB);
});

test('duplicated tabs keep distinct writer slots even after a frozen tab lease lapses and never lose live edits', async () => {
	let clock = 1_000;
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const sharedSession = memoryStorage();
	let server = structuredClone(base);
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: 'v1',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server = structuredClone(state);
			return { state: structuredClone(server), etag: 'v2' };
		}
	});

	const tabA = harness({
		user,
		storage,
		sessionStorage: sharedSession,
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	tabA.controller.initialize(user, base, 'v1');
	const editA = structuredClone(base);
	editA.pantry.push({ id: 'tab-a', name: 'oats', quantity: 2, unit: 'cup', category: 'Pantry' });
	tabA.controller.stage(editA);
	const [slotA] = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.ok(slotA);

	// Freeze tabA past its 120s lease TTL without releasing or closing it, then duplicate tabA sharing sessionStorage.
	clock += 180_000;
	const tabB = harness({
		user,
		storage,
		sessionStorage: sharedSession,
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	assert.equal(tabB.controller.restore(user), true);
	const editB = structuredClone(tabB.state);
	editB.shopping.push({ id: 'tab-b', name: 'tea', quantity: 1, unit: 'box', checked: false });
	tabB.controller.stage(editB);
	const [slotB] = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.ok(slotB);
	assert.notEqual(slotB, slotA, 'duplicated tab must never adopt a frozen live tab writerId');

	// Now tabA wakes up from freeze and stages another edit (removing oats and adding almonds), while tabB also edits.
	clock += 1_000;
	const editA2 = structuredClone(base);
	editA2.pantry.push({
		id: 'almonds',
		name: 'almonds',
		quantity: 1,
		unit: 'bag',
		category: 'Pantry'
	});
	tabA.controller.stage(editA2);

	clock += 1_000;
	const editB2 = structuredClone(editB);
	editB2.shopping[0].quantity = 3;
	tabB.controller.stage(editB2);

	const liveJournalKeys = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.equal(liveJournalKeys.length, 2);
	assert.ok(liveJournalKeys.includes(slotA));
	assert.ok(liveJournalKeys.includes(slotB));

	// Syncing reconciles both live slots: tabA's oats deletion + almonds addition and tabB's tea quantity 3 survive.
	await tabB.controller.sync();
	assert.deepEqual(
		server.pantry.map((item) => item.id),
		['almonds']
	);
	assert.equal(server.shopping.find((item) => item.id === 'tab-b')?.quantity, 3);
});

test('active foreign leases protect live peer journal slots until released', () => {
	let clock = 1_000;
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();

	const tabA = harness({
		user,
		storage,
		now: () => clock,
		leaseTtlMs: 10_000
	});
	tabA.controller.initialize(user, base, 'v1');
	const editA = structuredClone(base);
	editA.pantry.push({ id: 'tab-a', name: 'oats', quantity: 2, unit: 'cup', category: 'Pantry' });
	tabA.controller.stage(editA);

	clock += 5_000;
	tabA.controller.refreshLease();
	clock += 6_000; // Past original 10s window, but within refreshed lease window.

	const tabB = harness({
		user,
		storage,
		now: () => clock,
		leaseTtlMs: 10_000
	});
	assert.equal(tabB.controller.restore(user), true);
	const editB = structuredClone(tabB.state);
	editB.shopping.push({ id: 'tab-b', name: 'tea', quantity: 1, unit: 'box', checked: false });
	tabB.controller.stage(editB);

	const journalKeysWhileLive = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.equal(journalKeysWhileLive.length, 2);

	tabA.controller.clearContext();
	const editB2 = structuredClone(editB);
	editB2.shopping[0].quantity = 2;
	tabB.controller.stage(editB2);

	const journalKeysAfterClose = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.equal(journalKeysAfterClose.length, 1);
	assert.deepEqual(tabB.controller.snapshot()?.base, base);
	assert.deepEqual(
		tabB.controller.snapshot()?.local.pantry.map((item) => item.id),
		['tab-a']
	);
});

test('a peer woken after its lease lapsed and its slot was folded preserves edits made after the fold', async () => {
	// Part 1: Multi-hop fold (tabA -> tabB -> tabC) followed by wake-up and same-timestamp post-fold edits in tabA.
	let clock = 1_000;
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	let server = structuredClone(base);
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: 'v1',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server = requireValidState(state);
			return { state: structuredClone(server), etag: 'v2' };
		}
	});

	const tabA = harness({
		user,
		storage,
		writerId: 'a-frozen-peer',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	tabA.controller.initialize(user, base, 'v1');
	const editA1 = structuredClone(base);
	editA1.meals.push({
		id: 'meal-a1',
		date: '2026-11-03',
		slot: 'Dinner',
		recipeId: base.recipes[0].id,
		servings: 2
	});
	editA1.shopping.push({
		id: 'shop-a1',
		name: 'chickpeas',
		quantity: 2,
		unit: 'can',
		checked: false
	});
	tabA.state = editA1;
	tabA.controller.stage(editA1);

	// Background tabA past its 120 s lease; tabB folds tabA, then closes, and tabC folds tabB.
	clock += 150_000;
	const tabB = harness({
		user,
		storage,
		writerId: 'm-folder-one',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	assert.equal(tabB.controller.restore(user), true);
	const editB1 = structuredClone(tabB.state);
	editB1.shopping.push({
		id: 'shop-b1',
		name: 'lemons',
		quantity: 4,
		unit: 'piece',
		checked: false
	});
	tabB.controller.stage(editB1);
	tabB.controller.releaseLease();

	clock += 1_000;
	const tabC = harness({
		user,
		storage,
		writerId: 'z-folder-two',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	assert.equal(tabC.controller.restore(user), true);
	const editC1 = structuredClone(tabC.state);
	editC1.meals.push({
		id: 'meal-c1',
		date: '2026-11-04',
		slot: 'Lunch',
		recipeId: base.recipes[1].id,
		servings: 3
	});
	tabC.controller.stage(editC1);
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		1
	);

	// Wake tabA (refreshLease on visibilitychange/pageshow): slotC transitively lists tabA in foldedFrom,
	// so tabA does not duplicate editA1 yet, and its subsequent post-fold edits (even at the same timestamp
	// with writerId 'a-frozen-peer' < 'z-folder-two') apply cleanly on top of the folded state.
	tabA.controller.refreshLease();
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		1
	);

	const editA2 = structuredClone(editA1);
	editA2.meals[0].servings = 5;
	editA2.shopping[0].checked = true;
	editA2.shopping.push({
		id: 'shop-a2',
		name: 'tahini',
		quantity: 1,
		unit: 'jar',
		checked: false
	});
	tabA.state = editA2;
	tabA.controller.stage(editA2);

	await tabA.controller.sync();
	assert.equal(server.meals.find((meal) => meal.id === 'meal-a1')?.servings, 5);
	assert.equal(server.meals.find((meal) => meal.id === 'meal-c1')?.servings, 3);
	assert.equal(server.shopping.find((item) => item.id === 'shop-a1')?.checked, true);
	assert.equal(server.shopping.find((item) => item.id === 'shop-b1')?.quantity, 4);
	assert.equal(server.shopping.find((item) => item.id === 'shop-a2')?.quantity, 1);

	// Part 2: Woken peer deletes/reverts its folded item, freezes again, and the folding peer stages another edit:
	// the folding peer must not fold away the woken peer's post-fold deletion.
	let clock2 = 10_000;
	const storage2 = memoryStorage();
	let server2 = structuredClone(base);
	const transport2 = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server2),
			etag: 'v1',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server2 = requireValidState(state);
			return { state: structuredClone(server2), etag: 'v2' };
		}
	});
	const peerWoken = harness({
		user,
		storage: storage2,
		now: () => clock2,
		leaseTtlMs: 120_000,
		transport: transport2
	});
	peerWoken.controller.initialize(user, base, 'v1');
	const withOats = structuredClone(base);
	withOats.shopping.push({ id: 'oats', name: 'oats', quantity: 1, unit: 'bag', checked: false });
	peerWoken.state = withOats;
	peerWoken.controller.stage(withOats);

	clock2 += 150_000;
	const peerFolder = harness({
		user,
		storage: storage2,
		now: () => clock2,
		leaseTtlMs: 120_000,
		transport: transport2
	});
	assert.equal(peerFolder.controller.restore(user), true);
	const withOatsAndTea = structuredClone(peerFolder.state);
	withOatsAndTea.shopping.push({
		id: 'tea',
		name: 'tea',
		quantity: 1,
		unit: 'box',
		checked: false
	});
	peerFolder.state = withOatsAndTea;
	peerFolder.controller.stage(withOatsAndTea);

	// peerWoken wakes up and deletes oats, then freezes again past its lease TTL.
	clock2 += 1_000;
	peerWoken.controller.refreshLease();
	peerWoken.state = structuredClone(base);
	peerWoken.controller.stage(structuredClone(base));

	clock2 += 150_000;
	const updatedTea = structuredClone(peerFolder.state);
	updatedTea.shopping.find((item) => item.id === 'tea')!.quantity = 3;
	peerFolder.state = updatedTea;
	peerFolder.controller.stage(updatedTea);

	await peerFolder.controller.sync();
	assert.deepEqual(
		server2.shopping.map((item) => ({ id: item.id, quantity: item.quantity })),
		[{ id: 'tea', quantity: 3 }]
	);
});

test('visibilitychange and pageshow re-stage when a woken peer durable slot is gone and unlisted in foldedFrom', async () => {
	let clock = 5_000;
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	let server = structuredClone(base);
	let currentEtag = 'v1';
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server = requireValidState(state);
			currentEtag = currentEtag === 'v1' ? 'v2' : 'v3';
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	let visibilityState: 'visible' | 'hidden' = 'visible';
	const tabA = harness({
		user,
		storage,
		writerId: 'tab-wake-a',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	const onVisibilityChange = () => {
		if (visibilityState === 'visible') tabA.controller.refreshLease();
	};
	const onPageShow = () => {
		tabA.controller.refreshLease();
	};

	tabA.controller.initialize(user, base, 'v1');
	const offlineA = structuredClone(base);
	offlineA.meals.push({
		id: 'wake-meal',
		date: '2026-11-05',
		slot: 'Dinner',
		recipeId: base.recipes[0].id,
		servings: 4
	});
	offlineA.shopping.push({
		id: 'wake-shop',
		name: 'avocados',
		quantity: 3,
		unit: 'piece',
		checked: false
	});
	tabA.state = offlineA;
	tabA.controller.stage(offlineA);

	const journalKeyA = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:tab-wake-a`;
	assert.ok(storage.getItem(journalKeyA));

	// Freeze tabA in the background past its 120 s lease; its durable slot disappears with no surviving foldedFrom reference.
	visibilityState = 'hidden';
	onVisibilityChange();
	clock += 180_000;
	storage.removeItem(journalKeyA);
	assert.equal(storage.getItem(journalKeyA), null);

	// Hidden visibilitychange does not re-stage; becoming visible re-stages the unacknowledged delta durably.
	onVisibilityChange();
	assert.equal(storage.getItem(journalKeyA), null);

	visibilityState = 'visible';
	onVisibilityChange();
	assert.ok(
		storage.getItem(journalKeyA),
		'visibilitychange -> visible must re-stage vanished slot'
	);
	assert.equal(tabA.statuses.at(-1)?.pending, true);
	assert.equal(tabA.controller.snapshot()?.local.meals[0]?.id, 'wake-meal');
	assert.equal(tabA.controller.snapshot()?.local.shopping[0]?.id, 'wake-shop');

	// Also verify pageshow re-stages (including live state edits made while hidden) when unlisted in foldedFrom.
	visibilityState = 'hidden';
	clock += 180_000;
	storage.removeItem(journalKeyA);
	const editedWhileHidden = structuredClone(offlineA);
	editedWhileHidden.shopping[0].quantity = 5;
	tabA.state = editedWhileHidden;
	visibilityState = 'visible';
	onPageShow();
	assert.ok(storage.getItem(journalKeyA), 'pageshow must re-stage vanished slot');
	assert.equal(tabA.controller.snapshot()?.local.shopping[0]?.quantity, 5);

	// Conversely, if another tab folds tabA and then syncs online (advancing confirmedKey to v2),
	// waking tabA via visibilitychange/pageshow must NOT re-stage already-synced edits.
	clock += 180_000;
	const tabB = harness({
		user,
		storage,
		writerId: 'tab-wake-b',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	assert.equal(tabB.controller.restore(user), true);
	const withGarlic = structuredClone(tabB.state);
	withGarlic.pantry.push({
		id: 'garlic',
		name: 'garlic',
		quantity: 2,
		unit: 'bulb',
		category: 'Produce'
	});
	tabB.state = withGarlic;
	tabB.controller.stage(withGarlic);
	assert.equal(storage.getItem(journalKeyA), null);

	// While tabB holds the folded record (listing tabA in foldedFrom), waking tabA does not re-stage.
	onVisibilityChange();
	assert.equal(storage.getItem(journalKeyA), null);

	// Once tabB syncs online (confirmedKey advances to v2), waking tabA recognizes acknowledgement and clears pending.
	await tabB.controller.sync();
	assert.equal(currentEtag, 'v2');
	onPageShow();
	assert.equal(storage.getItem(journalKeyA), null);
	assert.equal(tabA.statuses.at(-1)?.pending, false);
});

function measureRefreshWork(fn: () => void): {
	safeParses: number;
	clones: number;
	elapsedMs: number;
} {
	const originalSafeParse = appStateSchema.safeParse;
	const originalStructuredClone = globalThis.structuredClone;
	let safeParses = 0;
	let clones = 0;
	appStateSchema.safeParse = ((...args: Parameters<typeof originalSafeParse>) => {
		safeParses += 1;
		return originalSafeParse.apply(appStateSchema, args);
	}) as typeof originalSafeParse;
	globalThis.structuredClone = (<T>(value: T, options?: StructuredSerializeOptions): T => {
		clones += 1;
		return originalStructuredClone(value, options);
	}) as typeof structuredClone;
	const start = performance.now();
	try {
		fn();
	} finally {
		appStateSchema.safeParse = originalSafeParse;
		globalThis.structuredClone = originalStructuredClone;
	}
	return { safeParses, clones, elapsedMs: performance.now() - start };
}

test('idle refreshLease ticks run zero safeParse and structuredClone calls across single-writer, multi-writer, and foldedFrom states', () => {
	let clock = 10_000;
	const user = makeUser('idle-u', 'idle-h');
	const largeBase = createNewUserState();
	largeBase.recipes = Array.from({ length: MAX_RECIPES }, (_, index) => ({
		...structuredClone(seedRecipes[index % seedRecipes.length]),
		id: `bench-r-${index}`
	}));
	largeBase.pantry = [
		{ id: 'flour', name: 'flour', quantity: 10, unit: 'cup', category: 'Pantry' }
	];
	const storage = memoryStorage();

	// 1. Single-writer idle ticks across 66 session checks (33 minutes at 30s intervals).
	const tabA = harness({
		user,
		storage,
		writerId: 'writer-single',
		now: () => clock,
		leaseTtlMs: 120_000,
		initial: largeBase
	});
	tabA.controller.initialize(user, largeBase, 'v1');
	const editA = structuredClone(largeBase);
	editA.shopping.push({
		id: 's-a',
		name: 'olive oil',
		quantity: 1,
		unit: 'bottle',
		checked: false
	});
	tabA.state = editA;
	tabA.controller.stage(editA);
	// Verify stage shares the cloned record between rememberRecord and trackOwnDurable (no duplicate PendingJournalRecord clone).
	const editA2 = structuredClone(editA);
	editA2.shopping[0].quantity = 2;
	tabA.state = editA2;
	let recordCloneCount = 0;
	const origClone = globalThis.structuredClone;
	globalThis.structuredClone = (<T>(value: T, options?: StructuredSerializeOptions): T => {
		if (
			value &&
			typeof value === 'object' &&
			'writerId' in value &&
			'pending' in value &&
			'keys' in value &&
			(value as { pending?: AppState & { local?: AppState } }).pending?.local?.shopping?.[0]
				?.quantity === 2
		) {
			recordCloneCount += 1;
		}
		return origClone(value, options);
	}) as typeof structuredClone;
	try {
		tabA.controller.stage(editA2);
	} finally {
		globalThis.structuredClone = origClone;
	}
	// 1 clone in rememberRecord (shared with trackOwnDurable) + 1 clone in after loadJournal = 2 total (down from 3).
	assert.equal(recordCloneCount, 2);

	const singleTickLatencies: number[] = [];
	const singleIdle = measureRefreshWork(() => {
		for (let tick = 0; tick < 66; tick += 1) {
			clock += 30_000;
			const t0 = performance.now();
			tabA.controller.refreshLease();
			singleTickLatencies.push(performance.now() - t0);
		}
	});
	assert.equal(singleIdle.safeParses, 0);
	assert.equal(singleIdle.clones, 0);
	singleTickLatencies.sort((a, b) => a - b);
	assert.ok(singleTickLatencies[Math.floor(singleTickLatencies.length / 2)] < 5);
	const singleLease = JSON.parse(
		storage.getItem('flavorithm-writer-lease:v1:writer-single') || 'null'
	);
	assert.equal(singleLease?.expiresAt, clock + 120_000);

	tabA.controller.invalidateStorageSnapshot('unrelated-preference');
	assert.equal(measureRefreshWork(() => tabA.controller.refreshLease()).safeParses, 0);
	tabA.controller.invalidateStorageSnapshot(null);
	assert.ok(measureRefreshWork(() => tabA.controller.refreshLease()).safeParses > 0);
	assert.equal(measureRefreshWork(() => tabA.controller.refreshLease()).safeParses, 0);

	// If confirmedKey raw JSON changes without acknowledging tabA (same etag, disjoint baseline rewrite),
	// refreshLease revalidates once via unfolded and refreshes confirmedRaw/verifiedKeys for subsequent idle ticks.
	const confirmedStorageKey = `flavorithm-confirmed:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`;
	storage.setItem(
		confirmedStorageKey,
		JSON.stringify({
			userId: user.id,
			householdId: user.householdId,
			state: largeBase,
			etag: 'v1',
			updatedAt: clock + 1
		})
	);
	const unfoldedRefreshOnce = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.ok(unfoldedRefreshOnce.safeParses > 0);
	const afterUnfoldedRefresh = measureRefreshWork(() => {
		for (let tick = 0; tick < 10; tick += 1) {
			clock += 30_000;
			tabA.controller.refreshLease();
		}
	});
	assert.equal(afterUnfoldedRefresh.safeParses, 0);
	assert.equal(afterUnfoldedRefresh.clones, 0);

	// 2. Multi-writer state: 8 concurrent writers holding 250-recipe snapshots and active foreign leases.
	for (let peerIdx = 1; peerIdx <= 7; peerIdx += 1) {
		const peerWriterId = `writer-peer-${peerIdx}`;
		const peerLocal = structuredClone(largeBase);
		peerLocal.shopping.push({
			id: `s-peer-${peerIdx}`,
			name: `item-${peerIdx}`,
			quantity: peerIdx,
			unit: 'bag',
			checked: false
		});
		writePendingJournal(storage, {
			userId: user.id,
			householdId: user.householdId,
			base: largeBase,
			local: peerLocal,
			etag: 'v1',
			createdAt: clock + peerIdx,
			updatedAt: clock + peerIdx,
			writerId: peerWriterId,
			writeId: `w-peer-${peerIdx}`
		});
		storage.setItem(
			`flavorithm-writer-lease:v1:${peerWriterId}`,
			JSON.stringify({
				ownerId: `foreign-owner-${peerIdx}`,
				updatedAt: clock,
				expiresAt: clock + 10_000_000
			})
		);
	}
	// First tick after sibling slots appear invalidates the fast path once and reconciles all 7 sibling writes;
	// subsequent 66 idle ticks (even as foreign writer leases renew) run 0 safeParse and 0 structuredClone calls.
	const initialMultiReconcile = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.ok(initialMultiReconcile.safeParses > 0);
	assert.equal(tabA.controller.snapshot()?.local.shopping.length, 8);

	const multiIdle = measureRefreshWork(() => {
		for (let tick = 0; tick < 66; tick += 1) {
			clock += 30_000;
			storage.setItem(
				'flavorithm-writer-lease:v1:writer-peer-1',
				JSON.stringify({
					ownerId: 'foreign-owner-1',
					updatedAt: clock,
					expiresAt: clock + 10_000_000
				})
			);
			tabA.controller.refreshLease();
		}
	});
	assert.equal(multiIdle.safeParses, 0);
	assert.equal(multiIdle.clones, 0);

	// 3. Multi-hop foldedFrom state (tabFoldA -> tabFoldB -> tabFoldC) plus unflattened intermediate chain.
	const foldStorage = memoryStorage();
	let foldClock = 5_000;
	const base = createNewUserState();
	const tabFoldA = harness({
		user,
		storage: foldStorage,
		writerId: 'fold-a',
		now: () => foldClock,
		leaseTtlMs: 120_000
	});
	tabFoldA.controller.initialize(user, base, 'v1');
	const foldEditA = structuredClone(base);
	foldEditA.shopping.push({ id: 'fa', name: 'apples', quantity: 3, unit: 'piece', checked: false });
	tabFoldA.state = foldEditA;
	tabFoldA.controller.stage(foldEditA);

	foldClock += 150_000;
	const tabFoldB = harness({
		user,
		storage: foldStorage,
		writerId: 'fold-b',
		now: () => foldClock,
		leaseTtlMs: 120_000
	});
	assert.equal(tabFoldB.controller.restore(user), true);
	const foldEditB = structuredClone(tabFoldB.state);
	foldEditB.shopping.push({ id: 'fb', name: 'berries', quantity: 1, unit: 'box', checked: false });
	tabFoldB.state = foldEditB;
	tabFoldB.controller.stage(foldEditB);
	tabFoldB.controller.releaseLease();

	foldClock += 1_000;
	const tabFoldC = harness({
		user,
		storage: foldStorage,
		writerId: 'fold-c',
		now: () => foldClock,
		leaseTtlMs: 120_000
	});
	assert.equal(tabFoldC.controller.restore(user), true);
	const foldEditC = structuredClone(tabFoldC.state);
	foldEditC.shopping.push({
		id: 'fc',
		name: 'carrots',
		quantity: 2,
		unit: 'bunch',
		checked: false
	});
	tabFoldC.state = foldEditC;
	tabFoldC.controller.stage(foldEditC);

	// First wake refreshLease after compaction parses once and caches carrier slot 'fold-c'.
	const firstFoldWake = measureRefreshWork(() => {
		tabFoldA.controller.refreshLease();
	});
	assert.ok(firstFoldWake.safeParses > 0);
	assert.equal(
		foldStorage.getItem(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:fold-a`
		),
		null
	);

	// Subsequent idle ticks on folded state run zero safeParse and zero structuredClone calls,
	// even when foreign leases renew or a different household writes to storage.
	const otherHouseholdTemplate = structuredClone(base);
	otherHouseholdTemplate.pantry.push({
		id: 'unrel',
		name: 'salt',
		quantity: 1,
		unit: 'tsp',
		category: 'Pantry'
	});
	const foldedIdle = measureRefreshWork(() => {
		for (let tick = 0; tick < 66; tick += 1) {
			foldClock += 30_000;
			otherHouseholdTemplate.pantry[0].quantity = tick + 1;
			foldStorage.setItem(
				`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:other-household:peer`,
				JSON.stringify({
					userId: user.id,
					householdId: 'other-household',
					base,
					local: otherHouseholdTemplate,
					etag: 'v1',
					createdAt: foldClock,
					updatedAt: foldClock,
					writerId: 'peer',
					writeId: `w-other-${tick}`
				})
			);
			tabFoldA.controller.refreshLease();
		}
	});
	assert.equal(foldedIdle.safeParses, 0);
	assert.equal(foldedIdle.clones, 0);

	// Conversely, when a same-household sibling writes a pending slot, storage invalidates the fast path,
	// reconciles the pending sibling write alongside the folded carrier, and re-caches for subsequent idle ticks.
	writePendingJournal(foldStorage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local: otherHouseholdTemplate,
		etag: 'v1',
		createdAt: foldClock + 5,
		updatedAt: foldClock + 5,
		writerId: 'same-household-sibling',
		writeId: 'w-sib-1'
	});
	const siblingInvalidated = measureRefreshWork(() => {
		tabFoldA.controller.refreshLease();
	});
	assert.ok(siblingInvalidated.safeParses > 0);
	assert.deepEqual(
		tabFoldA.controller
			.snapshot()
			?.local.shopping.map((item) => item.id)
			.sort(),
		['fa', 'fb', 'fc']
	);
	assert.equal(tabFoldA.controller.snapshot()?.local.pantry[0]?.id, 'unrel');
	const postSiblingIdle = measureRefreshWork(() => {
		for (let tick = 0; tick < 10; tick += 1) {
			foldClock += 30_000;
			tabFoldA.controller.refreshLease();
		}
	});
	assert.equal(postSiblingIdle.safeParses, 0);
	assert.equal(postSiblingIdle.clones, 0);

	// Unflattened multi-hop foldedFrom chain (unflat-a <- unflat-b <- unflat-c where unflat-c only lists unflat-b)
	// caches [unflat-b, unflat-c] and skips parsing on subsequent idle ticks.
	const unflatStorage = memoryStorage();
	const tabUnflatA = harness({
		user,
		storage: unflatStorage,
		writerId: 'unflat-a',
		now: () => foldClock,
		leaseTtlMs: 120_000
	});
	tabUnflatA.controller.initialize(user, base, 'v1');
	tabUnflatA.state = foldEditA;
	tabUnflatA.controller.stage(foldEditA);
	const rawSlotUnflatA = JSON.parse(
		unflatStorage.getItem(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:unflat-a`
		)!
	);
	unflatStorage.removeItem(
		`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:unflat-a`
	);
	writePendingJournal(unflatStorage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local: foldEditB,
		etag: 'v1',
		createdAt: foldClock + 10,
		updatedAt: foldClock + 10,
		writerId: 'unflat-b',
		writeId: 'w-ub',
		foldedFrom: [
			{
				writerId: 'unflat-a',
				writeId: rawSlotUnflatA.writeId,
				updatedAt: rawSlotUnflatA.updatedAt,
				createdAt: rawSlotUnflatA.createdAt
			}
		]
	});
	writePendingJournal(unflatStorage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local: foldEditC,
		etag: 'v1',
		createdAt: foldClock + 20,
		updatedAt: foldClock + 20,
		writerId: 'unflat-c',
		writeId: 'w-uc',
		foldedFrom: [
			{
				writerId: 'unflat-b',
				writeId: 'w-ub',
				updatedAt: foldClock + 10,
				createdAt: foldClock + 10
			}
		]
	});
	tabUnflatA.controller.refreshLease();
	const unflatSubsequent = measureRefreshWork(() => {
		for (let tick = 0; tick < 10; tick += 1) {
			foldClock += 30_000;
			tabUnflatA.controller.refreshLease();
		}
	});
	assert.equal(unflatSubsequent.safeParses, 0);
	assert.equal(unflatSubsequent.clones, 0);
});

test('guest isolation, hidden reconcileDurable false renewal, confirmedRaw acknowledgement, and vanished-slot fallbacks', async () => {
	let clock = 20_000;
	const user = makeUser('edge-u', 'edge-h');
	const base = createNewUserState();
	const guestStorage = memoryStorage();

	// 1. Guest isolation: no writer lease acquired on startup, refreshLease, releaseLease, or clearContext.
	const guest = harness({
		user: null,
		storage: guestStorage,
		writerId: 'guest-slot',
		now: () => clock,
		leaseTtlMs: 120_000
	});
	assert.equal(
		[...guestStorage.values.keys()].filter((key) => key.startsWith('flavorithm-writer-lease:'))
			.length,
		0
	);
	const guestRefreshWork = measureRefreshWork(() => {
		guest.controller.refreshLease();
		guest.controller.refreshLease({ reconcileDurable: false });
		guest.controller.releaseLease();
		guest.controller.clearContext();
	});
	assert.equal(guestRefreshWork.safeParses, 0);
	assert.equal(guestRefreshWork.clones, 0);
	assert.equal(guestStorage.values.size, 0);

	// Signing in acquires a lease; if getUser() subsequently returns null, refreshLease releases the held lease.
	guest.user = user;
	guest.controller.initialize(user, base, 'v1');
	assert.equal(
		[...guestStorage.values.keys()].filter((key) => key.startsWith('flavorithm-writer-lease:'))
			.length,
		1
	);
	guest.user = null;
	guest.controller.refreshLease();
	assert.equal(
		[...guestStorage.values.keys()].filter((key) => key.startsWith('flavorithm-writer-lease:'))
			.length,
		0
	);

	// 2. Hidden tab { reconcileDurable: false } renews lease with zero parses/clones and defers vanished-slot recovery.
	const storage = memoryStorage();
	let server = structuredClone(base);
	let currentEtag = 'v1';
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server = requireValidState(state);
			currentEtag = currentEtag === 'v1' ? 'v2' : 'v3';
			return { state: structuredClone(server), etag: currentEtag };
		}
	});
	const hiddenTab = harness({
		user,
		storage,
		writerId: 'hidden-writer',
		now: () => clock,
		leaseTtlMs: 60_000,
		transport
	});
	hiddenTab.controller.initialize(user, base, 'v1');
	const hiddenEdit = structuredClone(base);
	hiddenEdit.pantry.push({
		id: 'lentils',
		name: 'lentils',
		quantity: 2,
		unit: 'cup',
		category: 'Pantry'
	});
	hiddenTab.state = hiddenEdit;
	hiddenTab.controller.stage(hiddenEdit);
	const hiddenSlotKey = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:hidden-writer`;
	assert.ok(storage.getItem(hiddenSlotKey));

	// Keep hiddenTab alive across 3 intervals (90s > 60s TTL) while another live peer tries to compact.
	for (let i = 0; i < 3; i += 1) {
		clock += 30_000;
		const work = measureRefreshWork(() => {
			hiddenTab.controller.refreshLease({ reconcileDurable: false });
		});
		assert.equal(work.safeParses, 0);
		assert.equal(work.clones, 0);
	}
	const peerWhileHidden = harness({
		user,
		storage,
		writerId: 'peer-while-hidden',
		now: () => clock,
		leaseTtlMs: 60_000,
		transport
	});
	assert.equal(peerWhileHidden.controller.restore(user), true);
	const peerEdit = structuredClone(peerWhileHidden.state);
	peerEdit.shopping.push({ id: 'rice', name: 'rice', quantity: 1, unit: 'bag', checked: false });
	peerWhileHidden.state = peerEdit;
	peerWhileHidden.controller.stage(peerEdit);
	assert.ok(
		storage.getItem(hiddenSlotKey),
		'renewed hidden-tab lease must protect its journal slot from peer compaction'
	);
	peerWhileHidden.controller.clearContext();

	// Even if hiddenSlotKey vanishes while hidden, { reconcileDurable: false } defers re-staging until visible.
	storage.removeItem(hiddenSlotKey);
	clock += 30_000;
	const deferredWork = measureRefreshWork(() => {
		hiddenTab.controller.refreshLease({ reconcileDurable: false });
	});
	assert.equal(deferredWork.safeParses, 0);
	assert.equal(deferredWork.clones, 0);
	assert.equal(storage.getItem(hiddenSlotKey), null);

	hiddenTab.controller.refreshLease({ reconcileDurable: true });
	assert.ok(storage.getItem(hiddenSlotKey), 'visible refreshLease must re-stage vanished slot');

	// 3. pagehide (releaseLease) -> pageshow (refreshLease) re-acquires lease and recovers vanished folded carrier,
	//    while confirmedRaw mismatch acknowledges peer online sync and clears pending.
	hiddenTab.controller.releaseLease();
	assert.equal(storage.getItem('flavorithm-writer-lease:v1:hidden-writer'), null);
	const pageShowIntact = measureRefreshWork(() => {
		hiddenTab.controller.refreshLease();
	});
	assert.equal(pageShowIntact.safeParses, 0);
	assert.equal(pageShowIntact.clones, 0);
	assert.ok(storage.getItem('flavorithm-writer-lease:v1:hidden-writer'));

	// Expire hiddenTab lease so folderPeer compacts it into folderPeer's carrier slot.
	clock += 120_000;
	const folderPeer = harness({
		user,
		storage,
		writerId: 'folder-carrier',
		now: () => clock,
		leaseTtlMs: 60_000,
		transport
	});
	assert.equal(folderPeer.controller.restore(user), true);
	const carrierState = structuredClone(folderPeer.state);
	carrierState.shopping.push({
		id: 'cumin',
		name: 'cumin',
		quantity: 1,
		unit: 'jar',
		checked: false
	});
	folderPeer.state = carrierState;
	folderPeer.controller.stage(carrierState);
	const carrierKey = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:folder-carrier`;
	assert.equal(storage.getItem(hiddenSlotKey), null);
	assert.ok(storage.getItem(carrierKey));

	// Cache carrierKey on hiddenTab, then simulate carrierKey vanishing before sync: hiddenTab recovers lentils!
	hiddenTab.controller.refreshLease();
	const savedCarrierRaw = storage.getItem(carrierKey)!;
	storage.removeItem(carrierKey);
	hiddenTab.controller.releaseLease();
	hiddenTab.controller.refreshLease();
	assert.ok(storage.getItem('flavorithm-writer-lease:v1:hidden-writer'));
	assert.ok(storage.getItem(hiddenSlotKey), 'vanished carrier slot must trigger re-stage on wake');

	// Restore carrier state, let hiddenTab cache carrierKey again, then sync online via folderPeer:
	// confirmedRaw mismatch triggers baseline acknowledgement and clears pending!
	storage.removeItem(hiddenSlotKey);
	storage.setItem(carrierKey, savedCarrierRaw);
	hiddenTab.controller.refreshLease();
	await folderPeer.controller.sync();
	assert.equal(currentEtag, 'v2');
	hiddenTab.controller.refreshLease();
	assert.equal(storage.getItem(hiddenSlotKey), null);
	assert.equal(hiddenTab.statuses.at(-1)?.pending, false);
	const postAckIdle = measureRefreshWork(() => {
		hiddenTab.controller.refreshLease();
	});
	assert.equal(postAckIdle.safeParses, 0);
	assert.equal(postAckIdle.clones, 0);

	// 4. Non-enumerable storage and throwing getItem fall back safely to full journal validation.
	const backing = new Map<string, string>();
	let throwReads = false;
	const nonEnumerableStorage = {
		getItem: (key: string) => {
			if (throwReads) throw new Error('Simulated SecurityError on getItem');
			return backing.get(key) ?? null;
		},
		setItem: (key: string, value: string) => {
			backing.set(key, value);
		},
		removeItem: (key: string) => {
			backing.delete(key);
		}
	};
	const fallbackTab = createKitchenSync({
		storage: nonEnumerableStorage,
		writerId: 'non-enum',
		now: () => clock,
		getUser: () => user,
		getState: () => hiddenEdit,
		setState: () => {},
		onStatus: () => {},
		transport
	});
	fallbackTab.initialize(user, base, 'v1');
	fallbackTab.stage(hiddenEdit);
	const legacyPendingKey = `flavorithm-pending:${user.id}:${user.householdId}`;
	assert.ok(backing.get(legacyPendingKey));

	throwReads = true;
	assert.doesNotThrow(() => fallbackTab.refreshLease());
	throwReads = false;

	backing.delete(legacyPendingKey);
	fallbackTab.refreshLease();
	assert.ok(
		backing.get(legacyPendingKey),
		'non-enumerable storage must fall back to full journal check and re-stage vanished legacy slot'
	);
});

test('visibility and storage changes invalidate the fast path and reconcile pending sibling writes', async () => {
	let clock = 5_000;
	const user = makeUser('sib-reconcile-u', 'sib-reconcile-h');
	const base = createNewUserState();
	const storage = memoryStorage();
	let server = structuredClone(base);
	let currentEtag = 'v1';
	let putCount = 0;
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			putCount += 1;
			server = requireValidState(state);
			currentEtag = `v${putCount + 1}`;
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	// 1. Clean signed-in tab (ownDurable === null): hidden ticks skip reconciliation, then visibilitychange -> visible
	//    invalidates the fast path when a sibling staged a pending write and reconciles it.
	const tabA = harness({
		user,
		storage,
		writerId: 'sib-tab-a',
		now: () => clock,
		leaseTtlMs: 60_000,
		transport
	});
	const tabB = harness({
		user,
		storage,
		writerId: 'sib-tab-b',
		now: () => clock,
		leaseTtlMs: 60_000,
		transport
	});
	tabA.controller.initialize(user, base, 'v1');
	tabB.controller.initialize(user, base, 'v1');
	assert.equal(tabA.statuses.at(-1)?.pending, false);

	const cleanIdle = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.equal(cleanIdle.safeParses, 0);
	assert.equal(cleanIdle.clones, 0);

	// Sibling Tab B stages an offline write while Tab A is hidden.
	clock += 10_000;
	const editB = structuredClone(base);
	editB.shopping.push({
		id: 'sib-ginger',
		name: 'ginger',
		quantity: 1,
		unit: 'root',
		checked: false
	});
	tabB.state = editB;
	tabB.controller.stage(editB);

	const hiddenWhileSiblingPending = measureRefreshWork(() => {
		tabA.controller.refreshLease({ reconcileDurable: false });
	});
	assert.equal(hiddenWhileSiblingPending.safeParses, 0);
	assert.equal(hiddenWhileSiblingPending.clones, 0);
	assert.equal(tabA.statuses.at(-1)?.pending, false);

	// Becoming visible invalidates the fast path and reconciles Tab B's pending write into Tab A's status.
	const wakeReconcileClean = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.ok(wakeReconcileClean.safeParses > 0);
	assert.equal(tabA.statuses.at(-1)?.pending, true);
	assert.equal(tabA.controller.snapshot()?.local.shopping[0]?.id, 'sib-ginger');

	// Subsequent idle ticks with Tab B's pending slot unchanged run 0 safeParse / 0 structuredClone.
	const postSiblingCleanIdle = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.equal(postSiblingCleanIdle.safeParses, 0);
	assert.equal(postSiblingCleanIdle.clones, 0);

	// When Tab B reverts its pending write, storage change invalidates the fast path and clears Tab A's pending status.
	clock += 5_000;
	tabB.state = structuredClone(base);
	tabB.controller.stage(structuredClone(base));
	tabA.controller.refreshLease();
	assert.equal(tabA.statuses.at(-1)?.pending, false);

	// 2. Active ownDurable tab + sibling write/update + baseline acknowledgement with surviving sibling write.
	const editA = structuredClone(base);
	editA.pantry.push({
		id: 'sib-chickpeas',
		name: 'chickpeas',
		quantity: 2,
		unit: 'can',
		category: 'Pantry'
	});
	tabA.state = editA;
	tabA.controller.stage(editA);

	// Sibling Tab B stages a disjoint shopping item while Tab A is on the fast path.
	clock += 5_000;
	tabB.state = editB;
	tabB.controller.stage(editB);
	const storageChangedWithOwn = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.ok(storageChangedWithOwn.safeParses > 0);
	assert.equal(tabA.statuses.at(-1)?.pending, true);
	assert.equal(tabA.controller.snapshot()?.local.pantry[0]?.id, 'sib-chickpeas');
	assert.equal(tabA.controller.snapshot()?.local.shopping[0]?.id, 'sib-ginger');

	// Sync chickpeas + ginger via Tab B, then have Tab C stage a new offline sibling write ('sib-lime')
	// BEFORE Tab A wakes from hidden: Tab A acknowledges its own write AND still reconciles 'sib-lime'!
	await tabB.controller.sync();
	assert.equal(currentEtag, 'v2');
	clock += 5_000;
	const tabC = harness({
		user,
		storage,
		writerId: 'sib-tab-c',
		now: () => clock,
		leaseTtlMs: 60_000,
		transport
	});
	assert.equal(tabC.controller.restore(user), true);
	const editC = structuredClone(tabC.state);
	editC.shopping.push({
		id: 'sib-lime',
		name: 'lime',
		quantity: 4,
		unit: 'piece',
		checked: false
	});
	tabC.state = editC;
	tabC.controller.stage(editC);

	tabA.controller.refreshLease({ reconcileDurable: false });
	const ackWithSurvivingSibling = measureRefreshWork(() => {
		tabA.controller.refreshLease();
	});
	assert.ok(ackWithSurvivingSibling.safeParses > 0);
	assert.equal(
		tabA.statuses.at(-1)?.pending,
		true,
		'acknowledging ownDurable must still keep pending true when a sibling slot remains unsynced'
	);
	await tabA.controller.sync();
	assert.deepEqual(server.shopping.map((item) => item.id).sort(), ['sib-ginger', 'sib-lime']);
	assert.equal(tabA.statuses.at(-1)?.pending, false);

	// 3. Evicted ownDurable slot while a sibling write is also pending reconciles both on wake.
	tabB.controller.initialize(user, server, currentEtag);
	const editA2 = structuredClone(server);
	editA2.pantry.push({
		id: 'sib-tahini',
		name: 'tahini',
		quantity: 1,
		unit: 'jar',
		category: 'Pantry'
	});
	tabA.state = editA2;
	tabA.controller.stage(editA2);

	clock += 5_000;
	const editB2 = structuredClone(server);
	editB2.shopping.push({
		id: 'sib-parsley',
		name: 'parsley',
		quantity: 1,
		unit: 'bunch',
		checked: false
	});
	tabB.state = editB2;
	tabB.controller.stage(editB2);

	const slotAKey = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:sib-tab-a`;
	storage.removeItem(slotAKey);
	tabA.controller.refreshLease();
	assert.ok(
		storage.getItem(slotAKey),
		'vanished ownDurable slot must be re-staged alongside sibling'
	);
	await tabA.controller.sync();
	assert.deepEqual(server.pantry.map((item) => item.id).sort(), ['sib-chickpeas', 'sib-tahini']);
	assert.deepEqual(server.shopping.map((item) => item.id).sort(), [
		'sib-ginger',
		'sib-lime',
		'sib-parsley'
	]);
});

test('+page.svelte lease lifecycle skips guest leases, leaves startup auth recovery untouched, and reconciles sibling writes on visibility change', async () => {
	const nodeRequire = createRequire(import.meta.url);
	const svelteClient = nodeRequire('svelte/internal/client') as {
		effect_root: (fn: () => void) => () => void;
	};
	const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	const scriptEnd =
		rawPageSource.indexOf('</script>', rawPageSource.indexOf('<script lang="ts">')) +
		'</script>'.length;
	const instanceEnd = rawPageSource.lastIndexOf('</script>', scriptEnd);
	const hookedScript =
		rawPageSource.slice(0, instanceEnd) +
		`\n;(globalThis as any).__capturePageSync?.({ get user() { return user; }, get syncReady() { return syncReady; }, get pendingSync() { return pendingSync; }, seedVerifiedTab: (u: any, s: any) => { user = u; kitchen = s; kitchenSync?.initialize(u, s, 'v1'); }, stageOffline: (v: any) => { kitchen = v; kitchenSync?.stage(v); } });\n` +
		rawPageSource.slice(instanceEnd, scriptEnd);
	const clientScriptJs = ts.transpileModule(
		compile(hookedScript, {
			filename: 'src/routes/+page.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const noopComponent = Object.assign(() => {}, { __esModule: true, default: () => {} });
	const iconProxy = new Proxy({}, { get: () => noopComponent });

	function mountPageHarness(opts: {
		onLine: boolean;
		fetch: typeof fetch;
		initialVisibility?: 'visible' | 'hidden';
	}) {
		const storage = memoryStorage();
		const sessionStore = memoryStorage();
		const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
		const documentListeners = new Map<string, Set<(...args: unknown[]) => void>>();
		const intervals: Array<() => void> = [];
		const mountCallbacks: Array<() => void | (() => void)> = [];
		let visibilityState: 'visible' | 'hidden' = opts.initialVisibility ?? 'visible';
		let pageApi!: {
			readonly user: User | null;
			readonly syncReady: boolean;
			readonly pendingSync: boolean;
			seedVerifiedTab: (nextUser: User, nextState: AppState) => void;
			stageOffline: (next: AppState) => void;
		};

		const customSvelte = {
			...svelte,
			onMount: (fn: () => void | (() => void)) => {
				mountCallbacks.push(fn);
			}
		};
		const exports: { default?: (...args: unknown[]) => unknown } = {};
		const sandbox: Record<string, unknown> = {
			exports,
			require: (id: string) => {
				if (id === 'svelte') return customSvelte;
				if (id === 'svelte/internal/client') return svelteClient;
				if (id === 'svelte/internal/disclose-version' || id === 'svelte/internal/init-operations') {
					return {};
				}
				if (id === '@lucide/svelte') return iconProxy;
				if (id === '#lib/focus.ts') {
					return { focusTrap: () => ({}), busyAction: () => ({}), focusHandoff: () => ({}) };
				}
				if (id === '#lib/motion.ts') {
					return {
						backdropMotion: () => ({}),
						dialogMotion: () => ({}),
						revealMotion: () => ({}),
						fadeMotion: () => ({}),
						motionDuration: () => 0,
						prefersReducedMotion: () => true
					};
				}
				if (id === '#lib/components/RecipeImport.svelte') {
					const importMod = nodeRequire('#lib/import-session.ts');
					return {
						__esModule: true,
						default: noopComponent,
						emptyImportSession: importMod.emptyImportSession
					};
				}
				if (id.endsWith('.svelte')) return noopComponent;
				return nodeRequire(id);
			},
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			TypeError,
			RangeError,
			DOMException,
			Promise,
			URL,
			Response,
			Request,
			Headers,
			AbortController,
			AbortSignal,
			crypto,
			console,
			queueMicrotask,
			setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
			clearTimeout,
			setInterval: (fn: () => void) => {
				intervals.push(fn);
				return intervals.length;
			},
			clearInterval: () => {},
			localStorage: storage,
			sessionStorage: sessionStore,
			navigator: { onLine: opts.onLine },
			document: {
				get visibilityState() {
					return visibilityState;
				},
				documentElement: { dataset: {}, classList: { toggle: () => {} } },
				querySelector: () => null,
				getElementById: () => null,
				addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
					if (!documentListeners.has(type)) documentListeners.set(type, new Set());
					documentListeners.get(type)!.add(fn);
				},
				removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
					documentListeners.get(type)?.delete(fn);
				}
			},
			window: {
				localStorage: storage,
				sessionStorage: sessionStore,
				location: { href: 'http://127.0.0.1:5173/', assign: () => {}, reload: () => {} },
				history: { replaceState: () => {} },
				scrollTo: () => {},
				setInterval: (fn: () => void) => {
					intervals.push(fn);
					return intervals.length;
				},
				matchMedia: () => ({
					matches: false,
					addEventListener: () => {},
					removeEventListener: () => {}
				}),
				addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
					if (!windowListeners.has(type)) windowListeners.set(type, new Set());
					windowListeners.get(type)!.add(fn);
				},
				removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
					windowListeners.get(type)?.delete(fn);
				}
			},
			fetch: opts.fetch
		};
		sandbox.globalThis = sandbox;
		sandbox.__capturePageSync = (captured: typeof pageApi) => {
			pageApi = captured;
		};
		runInNewContext(clientScriptJs, sandbox);
		const cleanups: Array<() => void> = [];
		const dispose = svelteClient.effect_root(() => {
			exports.default!(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
			for (const fn of mountCallbacks) {
				const cleanup = fn();
				if (typeof cleanup === 'function') cleanups.push(cleanup);
			}
		});
		return {
			storage,
			intervals,
			pageApi,
			setVisibility: (next: 'visible' | 'hidden') => {
				visibilityState = next;
			},
			emitWindow: (type: string) => {
				for (const fn of windowListeners.get(type) ?? []) fn({ preventDefault: () => {} });
			},
			emitDocument: (type: string) => {
				for (const fn of documentListeners.get(type) ?? []) fn();
			},
			cleanup: () => {
				for (const fn of cleanups) fn();
				dispose();
			}
		};
	}

	// Case 1: Uncached offline guest fails /api/auth, calls clearContext(), and never acquires or refreshes leases.
	const guestMount = mountPageHarness({
		onLine: false,
		fetch: async () => {
			throw new Error('Offline');
		}
	});
	try {
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(guestMount.pageApi.user, null);
		assert.equal(
			[...guestMount.storage.values.keys()].filter((k) => k.startsWith('flavorithm-writer-lease:'))
				.length,
			0
		);
		assert.equal(guestMount.intervals.length, 1);
		const guestTickWork = measureRefreshWork(() => {
			guestMount.intervals[0]();
			guestMount.emitDocument('visibilitychange');
			guestMount.emitWindow('pageshow');
		});
		assert.equal(guestTickWork.safeParses, 0);
		assert.equal(guestTickWork.clones, 0);
		assert.equal(
			[...guestMount.storage.values.keys()].filter((k) => k.startsWith('flavorithm-writer-lease:'))
				.length,
			0
		);
	} finally {
		guestMount.cleanup();
	}

	// Case 2: Signed-in mount passes { reconcileDurable: false } while hidden and reconciles when visible.
	const user = makeUser('page-u', 'page-h');
	const base = createNewUserState();
	const authedMount = mountPageHarness({
		onLine: true,
		fetch: async (input) => {
			const pathname =
				input instanceof URL
					? input.pathname
					: new URL(typeof input === 'string' ? input : input.url, 'http://127.0.0.1:5173')
							.pathname;
			if (pathname === '/api/auth') {
				return new Response(JSON.stringify({ user, authMode: 'local', capabilities: {} }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (pathname === '/api/state') {
				return new Response(
					JSON.stringify({ state: base, userId: user.id, householdId: user.householdId }),
					{ status: 200, headers: { 'content-type': 'application/json', etag: '"v1"' } }
				);
			}
			return new Response(JSON.stringify({ available: false, connected: false, accounts: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});
	try {
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(authedMount.pageApi.user?.id, user.id);
		assert.equal(authedMount.pageApi.syncReady, true);

		const edited = structuredClone(base);
		edited.shopping.push({
			id: 'page-s1',
			name: 'basil',
			quantity: 1,
			unit: 'bunch',
			checked: false
		});
		authedMount.pageApi.stageOffline(edited);

		const journalKeys = [...authedMount.storage.values.keys()].filter((k) =>
			k.startsWith('flavorithm-pending-journal:')
		);
		assert.equal(journalKeys.length, 1);
		const slotKey = journalKeys[0];

		// Remove own slot and add a pending sibling slot while hidden: 30s timer renews lease with { reconcileDurable: false }
		// and defers re-staging and sibling reconciliation until visible.
		authedMount.setVisibility('hidden');
		authedMount.storage.removeItem(slotKey);
		const siblingState = structuredClone(base);
		siblingState.pantry.push({
			id: 'page-sib-p1',
			name: 'oregano',
			quantity: 1,
			unit: 'jar',
			category: 'Pantry'
		});
		writePendingJournal(authedMount.storage, {
			userId: user.id,
			householdId: user.householdId,
			base,
			local: siblingState,
			etag: 'v1',
			createdAt: Date.now() + 10,
			updatedAt: Date.now() + 10,
			writerId: 'page-sibling-writer',
			writeId: 'w-page-sib-1'
		});
		const hiddenTimerWork = measureRefreshWork(() => {
			authedMount.intervals[0]();
		});
		assert.equal(hiddenTimerWork.safeParses, 0);
		assert.equal(hiddenTimerWork.clones, 0);
		assert.equal(authedMount.storage.getItem(slotKey), null);

		// visibilitychange -> visible invalidates the deferred fast path, re-stages the vanished slot,
		// and reconciles the pending sibling write; subsequent visible timer tick is 0-parse/0-clone.
		authedMount.setVisibility('visible');
		authedMount.emitDocument('visibilitychange');
		assert.ok(authedMount.storage.getItem(slotKey));
		assert.equal(authedMount.pageApi.pendingSync, true);
		const visibleIdleWork = measureRefreshWork(() => {
			authedMount.intervals[0]();
		});
		assert.equal(visibleIdleWork.safeParses, 0);
		assert.equal(visibleIdleWork.clones, 0);

		// Clear own slot cleanly, go hidden while only a sibling write appears, then verify visibilitychange
		// reconciles the sibling write into pendingSync even when ownDurable is null.
		authedMount.pageApi.stageOffline(structuredClone(base));
		authedMount.storage.removeItem(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:page-sibling-writer`
		);
		authedMount.emitDocument('visibilitychange');
		assert.equal(authedMount.pageApi.pendingSync, false);

		authedMount.setVisibility('hidden');
		writePendingJournal(authedMount.storage, {
			userId: user.id,
			householdId: user.householdId,
			base,
			local: siblingState,
			etag: 'v1',
			createdAt: Date.now() + 20,
			updatedAt: Date.now() + 20,
			writerId: 'page-sibling-writer-2',
			writeId: 'w-page-sib-2'
		});
		authedMount.intervals[0]();
		assert.equal(authedMount.pageApi.pendingSync, false);
		authedMount.setVisibility('visible');
		authedMount.emitDocument('visibilitychange');
		assert.equal(authedMount.pageApi.pendingSync, true);

		// pagehide releases lease and pageshow re-acquires it cleanly.
		authedMount.emitWindow('pagehide');
		assert.equal(
			[...authedMount.storage.values.keys()].filter((k) => k.startsWith('flavorithm-writer-lease:'))
				.length,
			0
		);
		authedMount.emitWindow('pageshow');
		assert.equal(
			[...authedMount.storage.values.keys()].filter((k) => k.startsWith('flavorithm-writer-lease:'))
				.length,
			1
		);
	} finally {
		authedMount.cleanup();
	}

	// Case 3: A verified tab retains its user and sync context when a startup /api/auth request fails
	// without flavorithm-last-account (startup auth recovery left untouched for #107/#203/#209).
	const delayedAuth = deferred<Response>();
	const verifiedMount = mountPageHarness({
		onLine: true,
		fetch: () => delayedAuth.promise
	});
	try {
		verifiedMount.pageApi.seedVerifiedTab(user, structuredClone(base));
		const verifiedEdit = structuredClone(base);
		verifiedEdit.shopping.push({
			id: 'verified-keep',
			name: 'rosemary',
			quantity: 1,
			unit: 'sprig',
			checked: false
		});
		verifiedMount.pageApi.stageOffline(verifiedEdit);
		assert.equal(verifiedMount.pageApi.user?.id, user.id);
		assert.equal(verifiedMount.pageApi.syncReady, true);
		assert.equal(verifiedMount.pageApi.pendingSync, true);

		delayedAuth.reject(new Error('Transient auth failure'));
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(verifiedMount.pageApi.user?.id, user.id);
		assert.equal(verifiedMount.pageApi.syncReady, true);
		assert.equal(verifiedMount.pageApi.pendingSync, true);
	} finally {
		verifiedMount.cleanup();
	}
});

test('property: refreshLease raw slot caching preserves idle zero-parse invariant and durability across 200 seeds', async () => {
	for (let seed = 1; seed <= 200; seed += 1) {
		let rngState = (seed * 2654435761) >>> 0;
		const nextRand = () => {
			rngState = (1664525 * rngState + 1013904223) >>> 0;
			return rngState / 0x1_0000_0000;
		};

		let clock = 1_000;
		const user = makeUser(`lease-prop-u-${seed}`, `lease-prop-h-${seed}`);
		const starter = createInitialState();
		const base = createNewUserState();
		base.recipes = [0, 1].map((idx) => ({
			...structuredClone(starter.recipes[idx]),
			id: `lp-r-${idx}`,
			saved: true,
			sampleSaved: false
		}));
		const storage = memoryStorage();
		let server = structuredClone(base);
		let serverEtag = 'etag-1';
		const transport = () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: serverEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state: AppState) => {
				server = requireValidState(state);
				serverEtag = `${serverEtag}-next`;
				return { state: structuredClone(server), etag: serverEtag };
			}
		});

		const tabA = harness({
			user,
			storage,
			writerId: 'prop-tab-a',
			now: () => clock,
			leaseTtlMs: 60_000,
			transport
		});
		tabA.controller.initialize(user, base, serverEtag);
		const slotA = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:prop-tab-a`;

		let expectedA = structuredClone(base);
		expectedA.shopping.push({
			id: 'prop-item-a',
			name: 'garlic',
			quantity: 1 + (seed % 5),
			unit: 'bulb',
			checked: false
		});
		tabA.state = expectedA;
		tabA.controller.stage(expectedA);
		let snapshotClean = true;
		let acknowledgedOnline = false;
		let peerExpected: AppState | null = null;

		const steps = 5 + Math.floor(nextRand() * 4);
		for (let step = 0; step < steps; step += 1) {
			const action = Math.floor(nextRand() * 6);
			if (action === 0) {
				// Visible idle refreshLease tick: must be 0 safeParse / 0 structuredClone when snapshotClean or acknowledged.
				clock += 15_000;
				const work = measureRefreshWork(() => {
					tabA.controller.refreshLease({ reconcileDurable: true });
				});
				if (snapshotClean || acknowledgedOnline) {
					assert.equal(work.safeParses, 0, `seed ${seed} step ${step}: expected 0 safeParses`);
					assert.equal(work.clones, 0, `seed ${seed} step ${step}: expected 0 clones`);
				}
				snapshotClean = true;
			} else if (action === 1) {
				// Hidden timer tick: always 0 safeParse / 0 structuredClone.
				clock += 15_000;
				const work = measureRefreshWork(() => {
					tabA.controller.refreshLease({ reconcileDurable: false });
				});
				assert.equal(work.safeParses, 0);
				assert.equal(work.clones, 0);
			} else if (action === 2) {
				// pagehide -> pageshow cycle.
				tabA.controller.releaseLease();
				clock += 1_000;
				const work = measureRefreshWork(() => {
					tabA.controller.refreshLease();
				});
				if (snapshotClean || acknowledgedOnline) {
					assert.equal(work.safeParses, 0);
					assert.equal(work.clones, 0);
				}
				snapshotClean = true;
			} else if (action === 3 && !acknowledgedOnline && !peerExpected) {
				// Freeze tabA past lease TTL and let tabB fold tabA's slot.
				clock += 120_000;
				const tabB = harness({
					user,
					storage,
					writerId: `prop-tab-b-${step}`,
					now: () => clock,
					leaseTtlMs: 60_000,
					transport
				});
				assert.equal(tabB.controller.restore(user), true);
				const nextB = structuredClone(tabB.state);
				nextB.pantry.push({
					id: `prop-pantry-${step}`,
					name: 'thyme',
					quantity: 2,
					unit: 'sprig',
					category: 'Produce'
				});
				tabB.state = nextB;
				tabB.controller.stage(nextB);
				tabB.controller.releaseLease();
				peerExpected = nextB;
				snapshotClean = false;
				// Wake tabA once to cache folded carrier, then verify immediate idle tick is 0-parse/0-clone.
				tabA.controller.refreshLease();
				snapshotClean = true;
				const followUp = measureRefreshWork(() => {
					tabA.controller.refreshLease();
				});
				assert.equal(followUp.safeParses, 0);
				assert.equal(followUp.clones, 0);
			} else if (action === 4 && !acknowledgedOnline && !peerExpected) {
				// Unexpected eviction of tabA's own slot without baseline change: visible refreshLease must recover it.
				storage.removeItem(slotA);
				snapshotClean = false;
				tabA.controller.refreshLease();
				assert.ok(
					storage.getItem(slotA),
					`seed ${seed} step ${step}: expected vanished slot recovery`
				);
				snapshotClean = true;
			} else if (action === 5 && !acknowledgedOnline) {
				// Peer tab syncs everything online and updates confirmedKey.
				clock += 120_000;
				const syncPeer = harness({
					user,
					storage,
					writerId: `prop-sync-${step}`,
					now: () => clock,
					leaseTtlMs: 60_000,
					transport
				});
				assert.equal(syncPeer.controller.restore(user), true);
				await syncPeer.controller.sync();
				syncPeer.controller.clearContext();
				acknowledgedOnline = true;
				snapshotClean = false;
				tabA.controller.refreshLease();
				assert.equal(tabA.statuses.at(-1)?.pending, false);
				snapshotClean = true;
			}
		}

		if (!acknowledgedOnline) {
			tabA.controller.refreshLease();
			await tabA.controller.sync();
		}
		const targetState = peerExpected ?? expectedA;
		assert.deepEqual(server.shopping, targetState.shopping, `seed ${seed}: shopping mismatch`);
		assert.deepEqual(server.pantry, targetState.pantry, `seed ${seed}: pantry mismatch`);
	}
});

test('compacted reverts remove the writer journal entry when matching baseline and sync cleanly against household changes', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const storage = memoryStorage();

	const first = harness({ user, storage });
	first.controller.initialize(user, base, 'v1');
	const deducted = structuredClone(base);
	deducted.pantry[0].quantity = 3;
	first.controller.stage(deducted);
	first.controller.clearContext();

	// Reload and revert completely back to confirmed baseline: journal entry must be removed.
	const revertedTab = harness({ user, storage });
	assert.equal(revertedTab.controller.restore(user), true);
	revertedTab.controller.stage(structuredClone(base));
	assert.equal(revertedTab.controller.snapshot(), null);
	assert.equal(revertedTab.statuses.at(-1)?.pending, false);
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);

	// Chained 4 -> 3 (+ new item) -> 4 across reload against server 2 merges with 0 conflicts.
	const withItem = structuredClone(deducted);
	withItem.pantry.push({ id: 'salt', name: 'salt', quantity: 1, unit: 'box', category: 'Pantry' });
	revertedTab.controller.stage(withItem);
	revertedTab.controller.clearContext();

	const server = structuredClone(base);
	server.pantry[0].quantity = 2;
	let puts = 0;
	const secondReload = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state, etag) => {
				if (etag !== 'v2') {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				puts += 1;
				server.pantry = structuredClone(state.pantry);
				return { state: structuredClone(server), etag: 'v3' };
			}
		})
	});
	secondReload.controller.restore(user);
	const revertedQuantity = structuredClone(secondReload.state);
	revertedQuantity.pantry.find((item) => item.id === 'flour')!.quantity = 4;
	secondReload.controller.stage(revertedQuantity);

	await secondReload.controller.sync();
	assert.equal(puts, 1);
	assert.equal(secondReload.statuses.at(-1)?.conflicts.length, 0);
	assert.equal(server.pantry.find((item) => item.id === 'flour')?.quantity, 2);
	assert.ok(server.pantry.some((item) => item.id === 'salt'));
});

test('chained reload edits detect intermediate household collisions and honor sync(remote)', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.meals = [
		{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: base.recipes[0].id, servings: 2 }
	];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const storage = memoryStorage();
	const server = structuredClone(base);
	server.meals[0].servings = 4;
	server.pantry[0].quantity = 3;
	let puts = 0;
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: 'v2',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState, etag: string) => {
			if (etag !== 'v2') {
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
			puts += 1;
			server.meals = structuredClone(state.meals);
			server.pantry = structuredClone(state.pantry);
			return { state: structuredClone(server), etag: 'v3' };
		}
	});

	const first = harness({ user, storage, transport });
	first.controller.initialize(user, base, 'v1');
	const stepOne = structuredClone(base);
	stepOne.meals[0].servings = 4;
	stepOne.pantry[0].quantity = 3;
	stepOne.pantry.push({ id: 'rice', name: 'rice', quantity: 1, unit: 'bag', category: 'Pantry' });
	first.controller.stage(stepOne);
	first.controller.clearContext();

	const second = harness({ user, storage, transport });
	second.controller.restore(user);
	const stepTwo = structuredClone(second.state);
	stepTwo.meals[0].servings = 6;
	stepTwo.pantry[0].quantity = 1;
	second.controller.stage(stepTwo);

	await second.controller.sync();
	assert.equal(puts, 0);
	assert.equal(second.statuses.at(-1)?.conflicts.length, 2);

	await second.controller.sync('remote');
	assert.equal(puts, 1);
	assert.equal(server.meals[0].servings, 4);
	assert.equal(server.pantry.find((item) => item.id === 'flour')?.quantity, 3);
	assert.ok(server.pantry.some((item) => item.id === 'rice'));
});

test('reconnecting skips reactive echo calls while real user reverts clear or update pending journal edits', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'Flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const storage = memoryStorage();
	const server = structuredClone(base);
	server.pantry[0].quantity = 3;
	server.pantry.push({ id: 'beans', name: 'Beans', quantity: 2, unit: 'can', category: 'Pantry' });
	let puts = 0;
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: 'v2',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			puts += 1;
			server.pantry = structuredClone(state.pantry);
			server.preferences = structuredClone(state.preferences);
			return { state: structuredClone(server), etag: 'v3' };
		}
	});

	const tab = harness({ user, storage, transport });
	tab.controller.initialize(user, base, 'v1');
	const stepOne = structuredClone(base);
	stepOne.pantry[0].quantity = 3;
	tab.controller.stage(stepOne);
	tab.controller.releaseLease();

	const reloaded = harness({ user, storage, transport });
	reloaded.controller.restore(user);
	const stepTwo = structuredClone(reloaded.state);
	stepTwo.pantry[0].quantity = 1;
	reloaded.controller.stage(stepTwo);

	// 1. Reconnect: initialize sets UI state (merging beans: 2 alongside local flour: 1), and Svelte $effect echoes stage(..., { echo: true }).
	reloaded.controller.initialize(user, server, 'v2');
	reloaded.controller.stage(structuredClone(reloaded.state), { echo: true });
	await reloaded.controller.sync();

	assert.equal(puts, 0);
	assert.equal(reloaded.statuses.at(-1)?.conflicts.length, 1);
	assert.equal(reloaded.statuses.at(-1)?.conflicts[0].local, 1);
	assert.equal(reloaded.statuses.at(-1)?.conflicts[0].remote, 3);

	// 2. Real user revert to server state (no echo flag):
	// retires the offline journal entry so a subsequent sync('local') does not push 1.
	assert.equal(reloaded.state.pantry.find((item) => item.id === 'flour')?.quantity, 1);
	assert.equal(reloaded.state.pantry.find((item) => item.id === 'beans')?.quantity, 2);
	reloaded.controller.stage(structuredClone(server));
	assert.equal(reloaded.controller.snapshot(), null);
	assert.equal(reloaded.statuses.at(-1)?.pending, false);
	assert.equal(reloaded.statuses.at(-1)?.conflicts.length, 0);
	await reloaded.controller.sync('local');
	assert.equal(puts, 0);
	assert.equal(server.pantry.find((item) => item.id === 'flour')?.quantity, 3);

	// 2b. Two-conflict reconnect where user reverts flour to server's 3 while keeping allergies = 'sesame',
	// then resolves remaining conflict via sync('local'): pushes allergies = 'sesame' and flour = 3 (not 1).
	const dualStorage = memoryStorage();
	let dualServer = structuredClone(base);
	dualServer.pantry[0].quantity = 3;
	dualServer.preferences.allergies = 'peanuts';
	let dualPuts = 0;
	const dualTab = harness({
		user,
		storage: dualStorage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(dualServer),
				etag: 'd2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state: AppState) => {
				dualPuts += 1;
				dualServer = structuredClone(state);
				return { state: structuredClone(dualServer), etag: 'd3' };
			}
		})
	});
	dualTab.controller.initialize(user, base, 'd1');
	const dualOffline = structuredClone(base);
	dualOffline.pantry[0].quantity = 1;
	dualOffline.preferences.allergies = 'sesame';
	dualTab.controller.stage(dualOffline);
	dualTab.controller.initialize(user, dualServer, 'd2');
	dualTab.controller.stage(structuredClone(dualTab.state), { echo: true });
	assert.equal(dualTab.statuses.at(-1)?.conflicts.length, 2);

	const revertFlourKeepAllergies = structuredClone(dualTab.state);
	revertFlourKeepAllergies.pantry[0].quantity = 3;
	revertFlourKeepAllergies.preferences.allergies = 'sesame';
	dualTab.controller.stage(revertFlourKeepAllergies);
	assert.equal(dualTab.statuses.at(-1)?.conflicts.length, 1);
	assert.equal(dualTab.statuses.at(-1)?.conflicts[0].path, 'kitchen.preferences.allergies');
	await dualTab.controller.sync('local');
	assert.equal(dualPuts, 1);
	assert.equal(dualServer.pantry.find((item) => item.id === 'flour')?.quantity, 3);
	assert.equal(dualServer.preferences.allergies, 'sesame');
	assert.equal(dualTab.controller.snapshot(), null);

	// 3. Even when viewState already equals the displayed value (because a newer leased peer tab staged 60 while own slot holds 20),
	// a real user revert to that displayed value retires own's stale 20 instead of being swallowed as an echo.
	let clock = 5_000;
	const peerStorage = memoryStorage();
	let peerServer = structuredClone(base);
	peerServer.preferences.maxTime = 45;
	let peerPuts = 0;
	const peerTransport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(peerServer),
			etag: 'p2',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			peerPuts += 1;
			peerServer = structuredClone(state);
			return { state: structuredClone(peerServer), etag: 'p3' };
		}
	});
	const peerInitial = structuredClone(peerServer);
	const tabOwn = harness({
		user,
		storage: peerStorage,
		now: () => clock,
		transport: peerTransport
	});
	const tabPeer = harness({
		user,
		storage: peerStorage,
		now: () => clock,
		transport: peerTransport
	});
	tabOwn.controller.initialize(user, peerInitial, 'p1');
	tabPeer.controller.initialize(user, peerInitial, 'p1');

	const ownOffline = structuredClone(peerInitial);
	ownOffline.preferences.maxTime = 20;
	tabOwn.controller.stage(ownOffline);

	clock += 10;
	const peerOffline = structuredClone(peerInitial);
	peerOffline.preferences.maxTime = 60;
	tabPeer.controller.stage(peerOffline);

	// Server also reached 60; reconnecting tabOwn sets tabOwn.state (viewState) to 60 while tabOwn's own slot still has 20.
	peerServer.preferences.maxTime = 60;
	tabOwn.controller.initialize(user, peerServer, 'p2');
	assert.equal(tabOwn.state.preferences.maxTime, 60);
	tabOwn.controller.stage(structuredClone(tabOwn.state), { echo: true });
	assert.equal(tabOwn.statuses.at(-1)?.conflicts.length, 1);

	// User explicitly reverts tabOwn to the displayed 60 (no echo flag): own slot (20) is retired immediately, leaving only tabPeer's 60.
	assert.equal(
		[...peerStorage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		2
	);
	tabOwn.controller.stage(structuredClone(tabOwn.state));
	assert.equal(
		[...peerStorage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		1
	);
	assert.equal(tabOwn.statuses.at(-1)?.conflicts.length, 0);
	await tabOwn.controller.sync();
	assert.equal(peerPuts, 1);
	assert.equal(peerServer.preferences.maxTime, 60);
	assert.equal(tabOwn.controller.snapshot(), null);

	// 4. Partial revert after reconnect: reverting conflicted flour (1 -> 3) while keeping disjoint offline rice addition clears conflict and syncs cleanly.
	const partialStorage = memoryStorage();
	let partialServer = structuredClone(base);
	partialServer.pantry[0].quantity = 3;
	let partialPuts = 0;
	const partialTab = harness({
		user,
		storage: partialStorage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(partialServer),
				etag: 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state: AppState) => {
				partialPuts += 1;
				partialServer = structuredClone(state);
				return { state: structuredClone(partialServer), etag: 'v3' };
			}
		})
	});
	partialTab.controller.initialize(user, base, 'v1');
	const offlineWithRice = structuredClone(base);
	offlineWithRice.pantry[0].quantity = 1;
	offlineWithRice.pantry.push({
		id: 'rice',
		name: 'Rice',
		quantity: 1,
		unit: 'bag',
		category: 'Pantry'
	});
	partialTab.controller.stage(offlineWithRice);
	partialTab.controller.initialize(user, partialServer, 'v2');
	partialTab.controller.stage(structuredClone(partialTab.state), { echo: true });
	assert.equal(partialTab.statuses.at(-1)?.conflicts.length, 1);

	const revertedFlourKeepingRice = structuredClone(partialTab.state);
	revertedFlourKeepingRice.pantry.find((item) => item.id === 'flour')!.quantity = 3;
	partialTab.controller.stage(revertedFlourKeepingRice);
	assert.equal(partialTab.statuses.at(-1)?.conflicts.length, 0);
	assert.equal(partialTab.statuses.at(-1)?.pending, true);
	await partialTab.controller.sync();
	assert.equal(partialPuts, 1);
	assert.equal(partialServer.pantry.find((item) => item.id === 'flour')?.quantity, 3);
	assert.ok(partialServer.pantry.some((item) => item.id === 'rice'));
});

test('compaction re-reads confirmedKey from storage instead of anchoring to a stale cross-tab in-memory baseline', async () => {
	let clock = 1_000;
	const user = makeUser();
	const s0 = createNewUserState();
	s0.preferences.maxTime = 60;
	const storage = memoryStorage();
	let server = structuredClone(s0);
	let currentEtag = 'v1';

	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server = structuredClone(state);
			currentEtag = currentEtag === 'v1' ? 'v2' : 'v3';
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	// Tab A loads S0 (maxTime = 60, etag = 'v1') and keeps it in its in-memory baselines map.
	const tabA = harness({ user, storage, now: () => clock, transport });
	tabA.controller.initialize(user, s0, 'v1');

	// Tab B updates maxTime to 45 and syncs -> confirmedKey in storage advances to S1 (maxTime = 45, etag = 'v2').
	clock += 10;
	const tabB = harness({ user, storage, now: () => clock, transport });
	tabB.controller.initialize(user, s0, 'v1');
	const s1Edit = structuredClone(s0);
	s1Edit.preferences.maxTime = 45;
	tabB.controller.stage(s1Edit);
	await tabB.controller.sync();
	assert.equal(server.preferences.maxTime, 45);
	assert.equal(currentEtag, 'v2');

	// Tab B goes offline, edits maxTime back to 60 (matching Tab A's stale S0!) and closes.
	clock += 10;
	const offlineBackTo60 = structuredClone(server);
	offlineBackTo60.preferences.maxTime = 60;
	tabB.controller.stage(offlineBackTo60);
	tabB.controller.clearContext();

	// Part A: Tab A restores and stages an additional item while maxTime is 60.
	// If Tab A used its stale S0 (maxTime = 60, v1), it would drop maxTime: 45 -> 60 or anchor to v1.
	clock += 10;
	assert.equal(tabA.controller.restore(user), true);
	assert.equal(tabA.state.preferences.maxTime, 60);
	const withTea = structuredClone(tabA.state);
	withTea.shopping.push({ id: 'tea', name: 'tea', quantity: 1, unit: 'box', checked: false });
	tabA.controller.stage(withTea);

	const snap = tabA.controller.snapshot();
	assert.ok(snap);
	assert.equal(snap.etag, 'v2');
	assert.equal(snap.base.preferences.maxTime, 45);
	assert.equal(snap.local.preferences.maxTime, 60);

	// Part B: Even an already-mounted active controller (without calling restore/activate) re-reads confirmedKey in findCompactionPlan.
	const storage2 = memoryStorage();
	const activeTab = harness({ user, storage: storage2, now: () => clock, transport });
	activeTab.controller.initialize(user, s0, 'v1');
	const stepTo30 = structuredClone(s0);
	stepTo30.preferences.maxTime = 30;
	activeTab.controller.stage(stepTo30);

	// Another tab confirms maxTime = 30 at etag 'v2' in storage while activeTab stays mounted with stale ('v1', maxTime = 60) in memory.
	clock += 10;
	const peerSynced = harness({ user, storage: storage2, now: () => clock, transport });
	peerSynced.controller.initialize(user, stepTo30, 'v2');
	peerSynced.controller.clearContext();

	// activeTab now edits maxTime from 30 back to 60 without calling restore/initialize; it must not treat 60 as reverting to stale v1!
	clock += 10;
	const backTo60 = structuredClone(stepTo30);
	backTo60.preferences.maxTime = 60;
	activeTab.controller.stage(backTo60);
	const activeSnap = activeTab.controller.snapshot();
	assert.ok(activeSnap);
	assert.equal(activeSnap.etag, 'v2');
	assert.equal(activeSnap.base.preferences.maxTime, 30);
	assert.equal(activeSnap.local.preferences.maxTime, 60);
});

test('partial retire failure when removeItem throws keeps leftover ancestors folded with 0 spurious pantry conflicts', async () => {
	let clock = 1_000;
	const user = makeUser();
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const storage = memoryStorage();
	let blockJournalRemove = false;
	const originalRemoveItem = storage.removeItem;
	storage.removeItem = (key: string) => {
		if (blockJournalRemove && key.startsWith('flavorithm-pending-journal:')) {
			throw new Error('Blocked journal removeItem');
		}
		originalRemoveItem(key);
	};

	let server = structuredClone(base);
	let serverEtag = 'v1';
	let puts = 0;
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: serverEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState, etag: string) => {
			if (etag !== serverEtag) {
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
			puts += 1;
			server = structuredClone(state);
			serverEtag = 'v3';
			return { state: structuredClone(server), etag: serverEtag };
		}
	});

	// Tab 1 stages flour: 4 -> 3 and closes.
	const tab1 = harness({ user, storage, now: () => clock, transport });
	tab1.controller.initialize(user, base, 'v1');
	const stepOne = structuredClone(base);
	stepOne.pantry[0].quantity = 3;
	tab1.controller.stage(stepOne);
	tab1.controller.clearContext();

	// Block removeItem so retiring Tab 1's ancestor fails after Tab 2 writes its compacted record.
	blockJournalRemove = true;
	clock += 10;
	const tab2 = harness({ user, storage, now: () => clock, transport });
	assert.equal(tab2.controller.restore(user), true);
	const stepTwo = structuredClone(tab2.state);
	stepTwo.pantry.push({ id: 'rice', name: 'rice', quantity: 1, unit: 'bag', category: 'Pantry' });
	tab2.controller.stage(stepTwo);

	const journalKeys = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.equal(journalKeys.length, 2, 'both compacted and unretired ancestor keys remain');
	assert.match(tab2.statuses.at(-1)?.error || '', /could not be retired/i);
	assert.equal(
		tab2.statuses.at(-1)?.conflicts.length,
		0,
		'leftover ancestor must not trigger concurrentPantryQuantity conflict'
	);
	tab2.controller.clearContext();

	// Reload into Tab 3 while removeItem still fails, chain another deduction (3 -> 1), then revert (1 -> 4) against server 2.
	clock += 10;
	const tab3 = harness({ user, storage, now: () => clock, transport });
	assert.equal(tab3.controller.restore(user), true);
	assert.equal(tab3.statuses.at(-1)?.conflicts.length, 0);
	const stepThree = structuredClone(tab3.state);
	stepThree.pantry.find((item) => item.id === 'flour')!.quantity = 1;
	tab3.controller.stage(stepThree);
	assert.equal(tab3.statuses.at(-1)?.conflicts.length, 0);

	const stepFourRevert = structuredClone(stepThree);
	stepFourRevert.pantry.find((item) => item.id === 'flour')!.quantity = 4;
	tab3.controller.stage(stepFourRevert);
	assert.equal(tab3.statuses.at(-1)?.conflicts.length, 0);

	// Server changed flour to 2; syncing after removeItem recovers must commit flour = 2 + rice with 0 conflicts and retire all keys.
	server.pantry[0].quantity = 2;
	serverEtag = 'v2';
	blockJournalRemove = false;
	await tab3.controller.sync();
	assert.equal(puts, 1);
	assert.equal(tab3.statuses.at(-1)?.conflicts.length, 0);
	assert.equal(server.pantry.find((item) => item.id === 'flour')?.quantity, 2);
	assert.ok(server.pantry.some((item) => item.id === 'rice'));
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);
});

test('stage rejects malformed kitchen snapshots at the client boundary before staging or syncing', async () => {
	const user = makeUser();
	const base = createNewUserState();
	let requests = 0;
	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				requests += 1;
				return { state: base, etag: 'v1', userId: user.id, householdId: user.householdId };
			},
			put: async (state) => {
				requests += 1;
				return { state, etag: 'v2' };
			}
		})
	});
	sync.controller.initialize(user, base, 'v1');

	const nullQuantity = structuredClone(base);
	nullQuantity.pantry.push({
		id: 'bad-qty',
		name: 'flour',
		quantity: null as unknown as number,
		unit: 'cup',
		category: 'Pantry'
	});
	sync.controller.stage(nullQuantity);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, 'The kitchen state is invalid and was not saved.');

	const longUnit = structuredClone(base);
	longUnit.pantry.push({
		id: 'bad-unit',
		name: 'sugar',
		quantity: 1,
		unit: 'u'.repeat(41),
		category: 'Pantry'
	});
	sync.controller.stage(longUnit);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, 'The kitchen state is invalid and was not saved.');

	const insecureImage = structuredClone(base);
	insecureImage.recipes[0].image = 'http://example.com/insecure.jpg';
	sync.controller.stage(insecureImage);
	assert.equal(sync.statuses.at(-1)?.error, 'The kitchen state is invalid and was not saved.');

	const badEffort = structuredClone(base);
	badEffort.preferences.reasoning = { effort: 'x-high' };
	sync.controller.stage(badEffort);
	assert.equal(sync.statuses.at(-1)?.error, 'The kitchen state is invalid and was not saved.');

	assert.equal(sync.controller.snapshot(), null);
	assert.equal(
		[...sync.storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);
	await sync.controller.sync();
	assert.equal(requests, 0);

	const valid = structuredClone(base);
	valid.pantry.push({ id: 'ok', name: 'flour', quantity: 0, unit: 'cup', category: 'Pantry' });
	sync.controller.stage(valid);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	assert.equal(sync.statuses.at(-1)?.error, '');
});

test('duplicated tabs sharing one sessionStorage get distinct writer IDs and never overwrite each other', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const sharedSessionStorage = memoryStorage();
	sharedSessionStorage.setItem('flavorithm-writer-id:v1', 'inherited-opener-writer');

	const tabA = harness({ user, storage, sessionStorage: sharedSessionStorage });
	const tabB = harness({ user, storage, sessionStorage: sharedSessionStorage });
	assert.equal(sharedSessionStorage.getItem('flavorithm-writer-id:v1'), null);

	tabA.controller.initialize(user, base, 'v1');
	tabB.controller.initialize(user, base, 'v1');

	const editA = structuredClone(base);
	editA.pantry.push({
		id: 'tab-a-oil',
		name: 'olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	tabA.controller.stage(editA);

	const editB = structuredClone(base);
	editB.shopping.push({
		id: 'tab-b-milk',
		name: 'oat milk',
		quantity: 2,
		unit: 'carton',
		checked: false
	});
	tabB.controller.stage(editB);

	const journalKeys = [...storage.values.keys()].filter((key) =>
		key.startsWith('flavorithm-pending-journal:')
	);
	assert.equal(journalKeys.length, 2);

	let serverState = structuredClone(base);
	let serverEtag = 'v1';
	const syncTab = harness({
		user,
		storage,
		sessionStorage: sharedSessionStorage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: serverEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				serverState = requireValidState(state);
				serverEtag = 'v2';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});
	assert.equal(syncTab.controller.restore(user), true);
	await syncTab.controller.sync();
	assert.deepEqual(
		serverState.pantry.map((item) => item.id),
		['tab-a-oil']
	);
	assert.deepEqual(
		serverState.shopping.map((item) => item.id),
		['tab-b-milk']
	);
	assert.equal(
		[...storage.values.keys()].filter((key) => key.startsWith('flavorithm-pending-journal:'))
			.length,
		0
	);
});

test('createKitchenSync survives SecurityError when reading blocked global sessionStorage', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const originalSessionDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
	const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
	try {
		const throwingSessionHost = {};
		Object.defineProperty(throwingSessionHost, 'sessionStorage', {
			configurable: true,
			get() {
				throw Object.assign(new Error('Access is denied for this document.'), {
					name: 'SecurityError'
				});
			}
		});
		Object.defineProperty(globalThis, 'window', {
			configurable: true,
			value: throwingSessionHost
		});
		Object.defineProperty(globalThis, 'sessionStorage', {
			configurable: true,
			get() {
				throw Object.assign(new Error('Access is denied for this document.'), {
					name: 'SecurityError'
				});
			}
		});

		const savedStates: AppState[] = [];
		const controller = createKitchenSync({
			storage,
			getUser: () => user,
			getState: () => base,
			setState: () => {},
			onStatus: () => {},
			transport: () => ({
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => ({
					state: structuredClone(base),
					etag: 'v1',
					userId: user.id,
					householdId: user.householdId
				}),
				put: async (state) => {
					const validated = requireValidState(state);
					savedStates.push(validated);
					return { state: structuredClone(validated), etag: 'v2' };
				}
			})
		});
		controller.initialize(user, base, 'v1');
		const edited = structuredClone(base);
		edited.preferences.maxTime = 25;
		controller.stage(edited);
		await controller.sync();
		assert.equal(savedStates.at(-1)?.preferences.maxTime, 25);
	} finally {
		if (originalWindowDescriptor) {
			Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
		} else {
			Reflect.deleteProperty(globalThis, 'window');
		}
		if (originalSessionDescriptor) {
			Object.defineProperty(globalThis, 'sessionStorage', originalSessionDescriptor);
		} else {
			Reflect.deleteProperty(globalThis, 'sessionStorage');
		}
	}
});

test('legacy stored recipes do not block unrelated kitchen saves while new invalid edits still fail', async () => {
	const user = makeUser();
	const storage = memoryStorage();
	const legacyRemote = createInitialState();
	legacyRemote.recipes[0].image = '/recipe-covers/legacy-cover-id';
	legacyRemote.recipes[1].image = 'http://legacy.example/soup.jpg';
	legacyRemote.recipes[1].importNotes = ['x'.repeat(350)];
	(legacyRemote.preferences as Record<string, unknown>).connectionId = 'host-chatgpt';
	legacyRemote.preferences.reasoning = { effort: 'legacy-unknown' };

	let serverState = structuredClone(legacyRemote);
	let serverEtag = 'v1';
	const sync = harness({
		user,
		storage,
		reactiveStage: true,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: serverEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				serverState = requireValidState(state);
				serverEtag = 'v2';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});

	sync.controller.initialize(user, legacyRemote, 'v1');
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');

	// Even a caller still holding the raw legacy snapshot can stage multiple sequential valid edits.
	const editOne = structuredClone(legacyRemote);
	editOne.pantry.push({
		id: 'garlic',
		name: 'garlic',
		quantity: 4,
		unit: 'clove',
		category: 'Produce'
	});
	sync.controller.stage(editOne);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	assert.equal(sync.statuses.at(-1)?.error, '');

	const editTwo = structuredClone(editOne);
	editTwo.recipes[1].title = 'Updated Legacy Soup Title';
	sync.controller.stage(editTwo);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	assert.equal(sync.statuses.at(-1)?.error, '');

	// Newly introduced invalid mutations on top of the legacy baseline are still rejected.
	const newlyInvalid = structuredClone(editTwo);
	newlyInvalid.recipes[0].image = 'http://attacker.example/new-bad.jpg';
	sync.controller.stage(newlyInvalid);
	assert.equal(sync.statuses.at(-1)?.error, 'The kitchen state is invalid and was not saved.');
	assert.equal(sync.controller.snapshot()?.local.recipes[1].title, 'Updated Legacy Soup Title');

	await sync.controller.sync();
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
	assert.equal(serverState.recipes[0].image, '');
	assert.equal(serverState.recipes[1].image, '');
	assert.equal(serverState.recipes[1].title, 'Updated Legacy Soup Title');
	assert.equal(
		serverState.pantry.some((item) => item.id === 'garlic'),
		true
	);
});

test('exportBackup includes quarantined journal entries alongside or after pending edits', async () => {
	const user = makeUser('backup-u', 'backup-h');
	const base = createNewUserState();
	const storage = memoryStorage();
	const sync = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(base),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => ({
				state: requireValidState(state),
				etag: 'v2'
			})
		})
	});
	sync.controller.initialize(user, base, 'v1');
	assert.equal(sync.controller.exportBackup(), null);

	const edited = structuredClone(base);
	edited.pantry.push({ id: 'rice', name: 'rice', quantity: 2, unit: 'lb', category: 'Grains' });
	sync.controller.stage(edited);
	const plainBackup = sync.controller.exportBackup();
	assert.ok(plainBackup && 'pantry' in plainBackup);
	assert.equal(plainBackup.pantry[0]?.id, 'rice');

	const corruptKey = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:lost-tab`;
	storage.setItem(corruptKey, '{"broken":true');
	await sync.controller.sync();

	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.match(sync.statuses.at(-1)?.error || '', /quarantined/);
	assert.equal(sync.controller.quarantined().length, 1);

	const quarantinedOnlyBackup = sync.controller.exportBackup();
	assert.ok(quarantinedOnlyBackup && 'quarantined' in quarantinedOnlyBackup);
	assert.equal('pending' in quarantinedOnlyBackup, false);
	assert.equal(quarantinedOnlyBackup.quarantined[0]?.slot, 'lost-tab');
	assert.equal(quarantinedOnlyBackup.quarantined[0]?.raw, '{"broken":true');

	const secondEdit = structuredClone(sync.state);
	secondEdit.preferences.maxTime = 20;
	sync.controller.stage(secondEdit);
	const combinedBackup = sync.controller.exportBackup();
	assert.ok(combinedBackup && 'quarantined' in combinedBackup);
	assert.equal(combinedBackup.pending?.preferences.maxTime, 20);
	assert.equal(combinedBackup.quarantined.length, 1);
});

test('sync bounds self-recursion and suppresses silent removeItem no-ops', async () => {
	const user = makeUser();
	const base = createNewUserState();
	let serverState = structuredClone(base);
	let version = 1;
	let puts = 0;

	let controller!: ReturnType<typeof createKitchenSync>;
	let currentState = structuredClone(base);
	const statuses: SyncStatus[] = [];
	let mutateInFlight = false;

	controller = createKitchenSync({
		storage: memoryStorage(),
		getUser: () => user,
		getState: () => currentState,
		setState: (state) => {
			currentState = structuredClone(state);
		},
		onStatus: (status) => statuses.push(status),
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: `v${version}`,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				puts += 1;
				version += 1;
				serverState = requireValidState(state);
				if (mutateInFlight) {
					const next = structuredClone(serverState);
					next.preferences.maxTime = serverState.preferences.maxTime + 1;
					currentState = next;
					controller.stage(next);
				}
				return { state: structuredClone(serverState), etag: `v${version}` };
			}
		})
	});

	controller.initialize(user, base, 'v1');
	mutateInFlight = true;
	const first = structuredClone(base);
	first.preferences.maxTime = 50;
	controller.stage(first);
	await controller.sync();
	for (let tick = 0; tick < 40; tick += 1) {
		await Promise.resolve();
	}
	mutateInFlight = false;

	assert.equal(puts, MAX_SYNC_CONTINUATIONS + 1);
	assert.equal(statuses.at(-1)?.pending, true);
	assert.equal(
		statuses.at(-1)?.error,
		'Kitchen changes are updating rapidly. Retry sync to finish saving.'
	);

	// Also verify a storage implementation whose removeItem silently no-ops never loops PUTs.
	const stickyStorage = memoryStorage();
	stickyStorage.removeItem = () => {};
	let stickyPuts = 0;
	const stickySync = harness({
		user,
		storage: stickyStorage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(base),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				stickyPuts += 1;
				return { state: requireValidState(state), etag: 'v2' };
			}
		})
	});
	stickySync.controller.initialize(user, base, 'v1');
	const stickyEdit = structuredClone(base);
	stickyEdit.preferences.maxTime = 30;
	stickySync.controller.stage(stickyEdit);
	await stickySync.controller.sync();
	for (let tick = 0; tick < 10; tick += 1) {
		await Promise.resolve();
	}
	assert.equal(stickyPuts, 1);
	assert.equal(stickySync.statuses.at(-1)?.pending, false);
	assert.equal(
		stickySync.statuses.at(-1)?.error,
		'The server saved these changes, but acknowledged journal entries could not be retired.'
	);
});

test('sync writes confirmed baseline before retiring journal and retries baseline when quota frees up', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const operations: string[] = [];
	const storage = memoryStorage();
	const originalSet = storage.setItem;
	const originalRemove = storage.removeItem;
	let tightQuota = false;
	storage.setItem = (key, value) => {
		if (key.startsWith('flavorithm-confirmed:')) {
			operations.push('setConfirmed');
			const activeJournalCount = [...storage.values.keys()].filter((entry) =>
				entry.startsWith('flavorithm-pending-journal:')
			).length;
			if (tightQuota && activeJournalCount > 0) {
				throw new Error('QuotaExceededError');
			}
		}
		originalSet(key, value);
	};
	storage.removeItem = (key) => {
		if (key.startsWith('flavorithm-pending-journal:')) {
			operations.push('removeJournal');
		}
		originalRemove(key);
	};

	let serverState = structuredClone(base);
	let serverEtag = 'v1';
	const sync = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: serverEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				serverState = requireValidState(state);
				serverEtag = serverEtag === 'v1' ? 'v2' : 'v3';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});

	sync.controller.initialize(user, base, 'v1');
	operations.length = 0;

	const firstEdit = structuredClone(base);
	firstEdit.preferences.maxTime = 30;
	sync.controller.stage(firstEdit);
	await sync.controller.sync();
	assert.deepEqual(operations, ['setConfirmed', 'removeJournal']);
	assert.equal(sync.statuses.at(-1)?.error, '');

	operations.length = 0;
	tightQuota = true;
	const secondEdit = structuredClone(sync.state);
	secondEdit.preferences.maxTime = 20;
	sync.controller.stage(secondEdit);
	await sync.controller.sync();
	assert.deepEqual(operations, ['setConfirmed', 'removeJournal', 'setConfirmed']);
	assert.equal(sync.statuses.at(-1)?.error, '');
	const persistedConfirmed = JSON.parse(
		storage.getItem(`flavorithm-confirmed:v1:${user.id}:${user.householdId}`) || 'null'
	);
	assert.equal(persistedConfirmed?.state.preferences.maxTime, 20);
});

test('online sync saves valid edits and quarantines a corrupt slot under isolated keys', async () => {
	const userA = makeUser('user-a', 'home-a');
	const userB = makeUser('user-b', 'home-b');
	const base = createNewUserState();
	const storage = memoryStorage();
	const savedQuarantine: AppState[] = [];
	const sync = harness({
		user: userA,
		storage,
		transport: () => ({
			identity: { userId: userA.id, householdId: userA.householdId },
			get: async () => ({
				state: structuredClone(base),
				etag: 'v1',
				userId: userA.id,
				householdId: userA.householdId
			}),
			put: async (state) => {
				savedQuarantine.push(structuredClone(state));
				return { state: structuredClone(state), etag: 'v2' };
			}
		})
	});
	sync.controller.initialize(userA, base, 'v1');
	const edit = structuredClone(base);
	edit.pantry.push({ id: 'beans', name: 'beans', quantity: 2, unit: 'can', category: 'Pantry' });
	sync.controller.stage(edit);

	const corruptKeyA = `flavorithm-pending-journal:v1:${encodeURIComponent(userA.id)}:${encodeURIComponent(userA.householdId)}:corrupt-writer`;
	const otherUserKey = `flavorithm-pending-journal:v1:${encodeURIComponent(userB.id)}:${encodeURIComponent(userB.householdId)}:peer-writer`;
	storage.setItem(corruptKeyA, '{not-valid-json');
	storage.setItem(otherUserKey, '{also-corrupt-for-other-user');

	await sync.controller.sync();
	assert.deepEqual(
		savedQuarantine.at(-1)?.pantry.map((item) => item.id),
		['beans']
	);
	assert.equal(storage.getItem(corruptKeyA), null);
	assert.equal(
		storage.getItem(
			`flavorithm-quarantined-journal:v1:${encodeURIComponent(userA.id)}:${encodeURIComponent(userA.householdId)}:corrupt-writer`
		),
		'{not-valid-json'
	);
	assert.equal(storage.getItem(otherUserKey), '{also-corrupt-for-other-user');
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.match(sync.statuses.at(-1)?.error || '', /quarantined/);
});

test('baselineError and afterSaveError remain visible after reactive microtasks flush', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const originalSet = storage.setItem;
	storage.setItem = (key, value) => {
		if (key.startsWith('flavorithm-confirmed:')) {
			throw new Error('QuotaExceededError');
		}
		originalSet(key, value);
	};

	const sync = harness({
		user,
		storage,
		reactiveStage: true,
		transport: () => transportFor(user, base, 'v1')
	});
	sync.controller.initialize(user, base, 'v1');
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(
		sync.statuses.at(-1)?.error,
		'The confirmed kitchen could not be saved for offline use.'
	);
	assert.equal(sync.statuses.at(-1)?.pending, false);

	const edited = structuredClone(base);
	edited.preferences.maxTime = 35;
	sync.state = edited;
	sync.controller.stage(edited);
	await sync.controller.sync();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(
		sync.statuses.at(-1)?.error,
		'The server saved these changes, but the confirmed state could not be saved on this device.'
	);
});

test('prepare, failLoad, and clearContext keep ready false until baseline confirmation', () => {
	const user = makeUser();
	const staleGuest = createInitialState();
	staleGuest.pantry.push({
		id: 'stale-item',
		name: 'leftover kale',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce'
	});
	const sync = harness({ user, initial: staleGuest });
	assert.equal(sync.controller.prepare(user), true);
	assert.deepEqual(sync.state, createNewUserState());
	assert.deepEqual(sync.statuses.at(-1), {
		ready: false,
		pending: false,
		syncing: true,
		conflicts: [],
		reviewedEtag: null,
		error: ''
	});

	sync.controller.failLoad('Kitchen unavailable');
	assert.deepEqual(sync.statuses.at(-1), {
		ready: false,
		pending: false,
		syncing: false,
		conflicts: [],
		reviewedEtag: null,
		error: 'Kitchen unavailable'
	});

	// An unchanged stage call from a reactive effect must not erase the load error.
	sync.controller.stage(sync.state);
	assert.equal(sync.statuses.at(-1)?.ready, false);
	assert.equal(sync.statuses.at(-1)?.error, 'Kitchen unavailable');

	sync.controller.initialize(user, createNewUserState(), 'v1');
	assert.equal(sync.statuses.at(-1)?.ready, true);
	assert.equal(sync.statuses.at(-1)?.syncing, false);
	assert.equal(sync.statuses.at(-1)?.error, '');

	sync.controller.clearContext();
	assert.deepEqual(sync.statuses.at(-1), {
		ready: false,
		pending: false,
		syncing: false,
		conflicts: [],
		reviewedEtag: null,
		error: ''
	});
});

test('unconfirmed edits stage against createNewUserState, export via snapshot, and merge with remote state', async () => {
	const user = makeUser('user-join', 'shared-home');
	const priorHouseholdState = createNewUserState();
	priorHouseholdState.pantry.push({
		id: 'old-home-item',
		name: 'saffron',
		quantity: 1,
		unit: 'pinch',
		category: 'Spices'
	});
	const remoteHouseholdState = createNewUserState();
	remoteHouseholdState.pantry.push({
		id: 'shared-beans',
		name: 'black beans',
		quantity: 2,
		unit: 'can',
		category: 'Canned goods'
	});
	remoteHouseholdState.preferences.allergies = 'shellfish';

	const storage = memoryStorage();
	let server = structuredClone(remoteHouseholdState);
	const sync = harness({
		user,
		storage,
		initial: priorHouseholdState,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'shared-v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (next) => {
				server = structuredClone(next);
				return { state: structuredClone(server), etag: 'shared-v2' };
			}
		})
	});

	sync.controller.prepare(user);
	assert.equal(sync.state.pantry.length, 0);
	sync.controller.failLoad('503 Service Unavailable');
	assert.equal(sync.statuses.at(-1)?.ready, false);

	const provisionalEdit = structuredClone(sync.state);
	provisionalEdit.shopping.push({
		id: 'new-milk',
		name: 'oat milk',
		quantity: 1,
		unit: 'carton',
		checked: false
	});
	provisionalEdit.preferences.maxTime = 25;
	sync.controller.stage(provisionalEdit);

	const journalKeys = [...storage.values.keys()].filter((key) =>
		key.startsWith(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`
		)
	);
	assert.equal(journalKeys.length, 1);

	const exported = sync.controller.snapshot();
	assert.ok(exported);
	assert.equal(exported.etag, null);
	assert.deepEqual(exported.base, createNewUserState());
	assert.deepEqual(
		exported.local.shopping.map((item) => item.id),
		['new-milk']
	);

	await sync.controller.sync();
	assert.equal(sync.statuses.at(-1)?.ready, true);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
	assert.equal(sync.controller.snapshot(), null);
	assert.deepEqual(
		server.pantry.map((item) => item.id),
		['shared-beans']
	);
	assert.deepEqual(
		server.shopping.map((item) => item.id),
		['new-milk']
	);
	assert.equal(server.preferences.allergies, 'shellfish');
	assert.equal(server.preferences.maxTime, 25);
});

test('guest signup staged into a provisional context keeps all guest items when GET /api/state fails', async () => {
	const user = makeUser('new-account', 'new-household');
	const guestKitchen = createInitialState();
	guestKitchen.pantry.push({
		id: 'guest-tahini',
		name: 'tahini',
		quantity: 1,
		unit: 'jar',
		category: 'Oils & condiments'
	});
	guestKitchen.shopping.push({
		id: 'guest-lemons',
		name: 'lemons',
		quantity: 4,
		unit: 'whole',
		checked: false
	});
	guestKitchen.preferences.diet = 'vegetarian';

	const storage = memoryStorage();
	let server = createNewUserState();
	const signupTab = harness({
		user,
		storage,
		initial: guestKitchen,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'init-v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (next) => {
				server = structuredClone(next);
				return { state: structuredClone(server), etag: 'init-v2' };
			}
		})
	});

	signupTab.controller.prepare(user);
	signupTab.state = guestKitchen;
	signupTab.controller.stage(guestKitchen);
	signupTab.controller.failLoad('Could not load your kitchen.');

	assert.equal(signupTab.statuses.at(-1)?.ready, false);
	assert.equal(signupTab.statuses.at(-1)?.pending, true);
	assert.equal(signupTab.statuses.at(-1)?.error, 'Could not load your kitchen.');
	assert.deepEqual(signupTab.controller.snapshot()?.local, guestKitchen);

	// Reload or sign-in on another controller before sync must also retain the full guest kitchen.
	const signedInAgain = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'init-v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (next) => {
				server = structuredClone(next);
				return { state: structuredClone(server), etag: 'init-v2' };
			}
		})
	});
	signedInAgain.controller.prepare(user);
	assert.deepEqual(signedInAgain.state, guestKitchen);
	signedInAgain.controller.initialize(user, createNewUserState(), 'init-v1');
	assert.deepEqual(signedInAgain.state, guestKitchen);
	await signedInAgain.controller.sync();

	assert.deepEqual(server, guestKitchen);
	assert.equal(signedInAgain.controller.snapshot(), null);
	assert.equal(signedInAgain.statuses.at(-1)?.ready, true);
});

test('proxy-wrapped user objects and conflicting initialize loads preserve local edits and snapshot values', () => {
	const rawUser = makeUser('proxy-user', 'proxy-home');
	const proxyUser = new Proxy(rawUser, {});
	const storage = memoryStorage();
	const sync = harness({ user: proxyUser, storage });

	assert.equal(sync.controller.prepare(proxyUser), true);
	const localEdit = createNewUserState();
	localEdit.preferences.maxTime = 15;
	localEdit.shopping.push({
		id: 'cardamom',
		name: 'cardamom pods',
		quantity: 1,
		unit: 'jar',
		checked: false
	});
	sync.controller.stage(localEdit);

	const remoteConflict = createNewUserState();
	remoteConflict.preferences.maxTime = 60;
	sync.controller.initialize(proxyUser, remoteConflict, 'v-remote');

	// Re-staging the UI state from a reactive effect must keep the conflict intact and retain local values for backup.
	sync.controller.stage(sync.state);
	assert.equal(sync.state.preferences.maxTime, 15);
	assert.equal(sync.statuses.at(-1)?.ready, true);
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'v-remote');
	assert.equal(sync.statuses.at(-1)?.conflicts.length, 1);
	assert.equal(sync.controller.snapshot()?.local.preferences.maxTime, 15);
	assert.deepEqual(
		sync.controller.snapshot()?.local.shopping.map((item) => item.id),
		['cardamom']
	);
});

test('advancing server ETag during review blocks sync(local) from writing and refreshes reviewedEtag with an alert', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 20;
	let remote = structuredClone(base);
	remote.preferences.maxTime = 60;
	let currentEtag = 'etag-2';
	const putCalls: Array<{ etag: string; state: AppState }> = [];

	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(remote),
				etag: currentEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state, etag) => {
				if (etag !== currentEtag) {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				putCalls.push({ etag, state: structuredClone(state) });
				remote = structuredClone(state);
				currentEtag = 'etag-4';
				return { state: structuredClone(remote), etag: currentEtag };
			}
		})
	});

	sync.controller.initialize(user, base, 'etag-1');
	sync.controller.stage(local);
	await sync.controller.sync();
	assert.equal(putCalls.length, 0);
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-2');
	assert.equal(sync.statuses.at(-1)?.conflicts.length, 1);

	// Partner updates another item while the user is reviewing etag-2.
	remote.pantry.push({ id: 'eggs', name: 'eggs', quantity: 12, unit: 'piece', category: 'Dairy' });
	currentEtag = 'etag-3';

	await sync.controller.sync('local');
	assert.equal(putCalls.length, 0);
	assert.ok(sync.controller.snapshot());
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-3');
	assert.equal(sync.statuses.at(-1)?.conflicts.length, 1);
	assert.match(sync.statuses.at(-1)?.error || '', /updated|review/i);

	// Reviewing the refreshed conflict at etag-3 and choosing local now commits with If-Match: etag-3.
	await sync.controller.sync('local');
	assert.equal(putCalls.length, 1);
	assert.equal(putCalls[0].etag, 'etag-3');
	assert.equal(putCalls[0].state.preferences.maxTime, 20);
	assert.deepEqual(
		putCalls[0].state.pantry.map((item) => item.id),
		['eggs']
	);
	assert.equal(sync.controller.snapshot(), null);
});

test('partner editing an independent field at etag-3 halts sync(remote), keeps local edits pending, and surfaces conflicts', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.pantry = [
		{ id: 'milk', name: 'milk', quantity: 1, unit: 'carton', category: 'Dairy' },
		{ id: 'eggs', name: 'eggs', quantity: 12, unit: 'piece', category: 'Dairy' }
	];
	const local = structuredClone(base);
	local.pantry[0].quantity = 2;
	local.pantry[1].quantity = 6;

	let remote = structuredClone(base);
	remote.pantry[0].quantity = 4;
	let currentEtag = 'etag-2';
	let writes = 0;

	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(remote),
				etag: currentEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state, etag) => {
				if (etag !== currentEtag) {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				writes += 1;
				return { state, etag: 'etag-4' };
			}
		})
	});

	sync.controller.initialize(user, base, 'etag-1');
	sync.controller.stage(local);
	await sync.controller.sync();
	assert.equal(writes, 0);
	assert.deepEqual(sync.statuses.at(-1)?.conflicts, [
		{ path: 'kitchen.pantry[milk].quantity', local: 2, remote: 4 }
	]);
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-2');

	// Partner updates eggs at etag-3 while user clicks "Use household values" for the milk conflict.
	remote.pantry[1].quantity = 0;
	currentEtag = 'etag-3';

	await sync.controller.sync('remote');
	assert.equal(writes, 0);
	assert.equal(sync.controller.snapshot()?.local.pantry[1].quantity, 6);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-3');
	assert.match(sync.statuses.at(-1)?.error || '', /updated|review/i);
	assert.deepEqual(sync.statuses.at(-1)?.conflicts, [
		{ path: 'kitchen.pantry[milk].quantity', local: 2, remote: 4 },
		{ path: 'kitchen.pantry[eggs].quantity', local: 6, remote: 0 }
	]);
});

test('a 412 on PUT during conflict resolution does not retry against newer ETags and refreshes conflicts', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 20;
	local.preferences.allergies = 'soy';

	const remoteAtEtag2 = structuredClone(base);
	remoteAtEtag2.preferences.maxTime = 60;
	const remoteAtEtag3 = structuredClone(remoteAtEtag2);
	remoteAtEtag3.preferences.allergies = 'tree nuts';

	let getCalls = 0;
	const attemptedPutEtags: string[] = [];
	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				getCalls += 1;
				return getCalls === 1
					? {
							state: structuredClone(remoteAtEtag2),
							etag: 'etag-2',
							userId: user.id,
							householdId: user.householdId
						}
					: {
							state: structuredClone(remoteAtEtag3),
							etag: 'etag-3',
							userId: user.id,
							householdId: user.householdId
						};
			},
			put: async (_state, etag) => {
				attemptedPutEtags.push(etag);
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
		})
	});

	sync.controller.initialize(user, base, 'etag-1');
	sync.controller.stage(local);
	await sync.controller.sync();
	assert.deepEqual(attemptedPutEtags, ['etag-1']);
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-2');
	attemptedPutEtags.length = 0;

	await sync.controller.sync('local');
	assert.deepEqual(attemptedPutEtags, ['etag-2']);
	assert.ok(sync.controller.snapshot());
	assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-3');
	assert.match(sync.statuses.at(-1)?.error || '', /updated|review/i);
	assert.equal(sync.statuses.at(-1)?.conflicts.length, 2);
});

test('staging an edit during sync(local) or sync(remote) isolates the follow-up sync without leaking prefer', async () => {
	for (const choice of ['local', 'remote'] as const) {
		const user = makeUser(`user-${choice}`, `home-${choice}`);
		const base = createNewUserState();
		const firstLocal = structuredClone(base);
		firstLocal.preferences.maxTime = 20;
		const remoteConflict = structuredClone(base);
		remoteConflict.preferences.maxTime = 60;

		const firstPut = deferred<{ state: AppState; etag: string }>();
		const followUpGet = deferred<{
			state: AppState;
			etag: string;
			userId: string;
			householdId: string;
		}>();
		let server = structuredClone(remoteConflict);
		let currentEtag = 'etag-2';
		let getCount = 0;
		let putCount = 0;

		const sync = harness({
			user,
			transport: () => ({
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => {
					getCount += 1;
					if (getCount === 2) return followUpGet.promise;
					return {
						state: structuredClone(server),
						etag: currentEtag,
						userId: user.id,
						householdId: user.householdId
					};
				},
				put: async (state, etag) => {
					if (etag !== currentEtag) {
						throw Object.assign(new Error('Precondition Failed'), { status: 412 });
					}
					putCount += 1;
					if (putCount === 1) {
						server = structuredClone(state);
						return firstPut.promise;
					}
					server = structuredClone(state);
					return { state: structuredClone(server), etag: 'etag-5' };
				}
			})
		});

		sync.controller.initialize(user, base, 'etag-1');
		sync.controller.stage(firstLocal);
		await sync.controller.sync();
		assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-2');

		const resolving = sync.controller.sync(choice);
		await Promise.resolve();
		await Promise.resolve();

		// Stage a new allergy edit while the conflict resolution PUT is in flight.
		const stagedDuringSave = structuredClone(firstLocal);
		stagedDuringSave.preferences.allergies = 'sesame';
		sync.state = stagedDuringSave;
		sync.controller.stage(stagedDuringSave);

		const savedFirst = structuredClone(base);
		savedFirst.preferences.maxTime = choice === 'local' ? 20 : 60;
		const partnerUpdated = structuredClone(savedFirst);
		partnerUpdated.preferences.allergies = 'peanuts';
		server = structuredClone(partnerUpdated);
		currentEtag = 'etag-4';
		firstPut.resolve({ state: structuredClone(savedFirst), etag: 'etag-3' });
		await resolving;

		for (let attempt = 0; attempt < 20 && getCount < 2; attempt += 1) {
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		assert.equal(getCount, 2);

		// Partner concurrently updated allergies on the server at etag-4; follow-up sync must pause!
		followUpGet.resolve({
			state: structuredClone(partnerUpdated),
			etag: 'etag-4',
			userId: user.id,
			householdId: user.householdId
		});

		for (
			let attempt = 0;
			attempt < 20 && sync.statuses.at(-1)?.reviewedEtag !== 'etag-4';
			attempt += 1
		) {
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		assert.equal(putCount, 1);
		assert.ok(sync.controller.snapshot());
		assert.equal(sync.statuses.at(-1)?.reviewedEtag, 'etag-4');
		assert.deepEqual(sync.statuses.at(-1)?.conflicts, [
			{
				path: 'kitchen.preferences.allergies',
				local: 'sesame',
				remote: 'peanuts'
			}
		]);
	}
});

test('two offline tabs staging 25 and 70 over server 45 report remote 45 and keep disjoint edits on both remote and local choices', async () => {
	for (const choice of ['remote', 'local'] as const) {
		const user = makeUser(`user-tabs-${choice}`, `home-tabs-${choice}`);
		const base = createNewUserState();
		base.preferences.maxTime = 45;
		const storage = memoryStorage();
		let server = structuredClone(base);
		let writes = 0;
		let clock = 1_000;
		const now = () => (clock += 10);

		const transport = () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'etag-1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state: AppState, etag: string) => {
				assert.equal(etag, 'etag-1');
				writes += 1;
				server = structuredClone(state);
				return { state: structuredClone(server), etag: 'etag-2' };
			}
		});

		const tabA = harness({ user, storage, transport, now });
		const tabB = harness({ user, storage, transport, now });
		tabA.controller.initialize(user, base, 'etag-1');
		tabB.controller.initialize(user, base, 'etag-1');

		const editA = structuredClone(base);
		editA.preferences.maxTime = 25;
		editA.pantry.push({ id: 'tab-a', name: 'rice', quantity: 2, unit: 'cup', category: 'Pantry' });

		const editB = structuredClone(base);
		editB.preferences.maxTime = 70;
		editB.shopping.push({
			id: 'tab-b',
			name: 'lemons',
			quantity: 3,
			unit: 'piece',
			checked: false
		});

		tabA.controller.stage(editA);
		tabB.controller.stage(editB);
		tabA.controller.clearContext();
		tabB.controller.clearContext();

		const reloaded = harness({ user, storage, transport, now });
		assert.equal(reloaded.controller.restore(user), true);
		assert.equal(reloaded.statuses.at(-1)?.reviewedEtag, 'etag-1');
		assert.deepEqual(reloaded.statuses.at(-1)?.conflicts, [
			{
				path: 'kitchen.preferences.maxTime',
				local: 70,
				remote: 45
			}
		]);

		await reloaded.controller.sync();
		assert.equal(writes, 0);
		assert.deepEqual(reloaded.statuses.at(-1)?.conflicts, [
			{
				path: 'kitchen.preferences.maxTime',
				local: 70,
				remote: 45
			}
		]);

		await reloaded.controller.sync(choice);
		assert.equal(writes, 1);
		assert.equal(reloaded.controller.snapshot(), null);
		assert.equal(server.preferences.maxTime, choice === 'remote' ? 45 : 70);
		assert.deepEqual(
			server.pantry.map((item) => item.id),
			['tab-a']
		);
		assert.deepEqual(
			server.shopping.map((item) => item.id),
			['tab-b']
		);
	}
});

test('initialize records reviewedEtag on conflicts and blocks stale resolution if the server advances again', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const storage = memoryStorage();
	const offlineEdit = structuredClone(base);
	offlineEdit.preferences.maxTime = 20;

	const offlineTab = harness({ user, storage });
	offlineTab.controller.initialize(user, base, 'etag-1');
	offlineTab.controller.stage(offlineEdit);
	offlineTab.controller.clearContext();

	const remoteAtEtag2 = structuredClone(base);
	remoteAtEtag2.preferences.maxTime = 55;
	const remoteAtEtag3 = structuredClone(remoteAtEtag2);
	remoteAtEtag3.preferences.allergies = 'mustard';

	let writes = 0;
	const reconnected = harness({
		user,
		storage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(remoteAtEtag3),
				etag: 'etag-3',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state, etag) => {
				if (etag !== 'etag-3') {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				writes += 1;
				return { state, etag: 'etag-4' };
			}
		})
	});

	reconnected.controller.initialize(user, remoteAtEtag2, 'etag-2');
	assert.equal(reconnected.statuses.at(-1)?.reviewedEtag, 'etag-2');
	assert.equal(reconnected.statuses.at(-1)?.conflicts.length, 1);

	await reconnected.controller.sync('local');
	assert.equal(writes, 0);
	assert.equal(reconnected.statuses.at(-1)?.reviewedEtag, 'etag-3');
	assert.match(reconnected.statuses.at(-1)?.error || '', /updated|review/i);
});

function eventBus() {
	const listeners = new Map<string, Set<() => void>>();
	return {
		addEventListener: (type: string, listener: () => void) => {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(listener);
		},
		removeEventListener: (type: string, listener: () => void) => {
			listeners.get(type)?.delete(listener);
		},
		emit: (type: string) => {
			for (const listener of [...(listeners.get(type) || [])]) listener();
		}
	};
}

test('rapid edits stage durably per tick, coalesce multi-section schedule() calls within a tick, and flush pending microtasks synchronously', async () => {
	const user = makeUser();
	const base = createNewUserState();
	base.recipes.push({
		id: 'r-1',
		title: 'Pasta Pomodoro',
		description: 'Simple tomato pasta',
		image: '',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: [],
		ingredients: [{ name: 'pasta', quantity: 200, unit: 'g' }],
		steps: ['Boil pasta.'],
		nutrition: {
			calories: 400,
			fat: 8,
			saturatedFat: 1,
			sodium: 200,
			carbs: 70,
			fiber: 4,
			sugar: 5,
			protein: 12
		},
		saved: true
	});
	base.shopping.push({
		id: 'item-1',
		name: '',
		quantity: 1,
		unit: 'piece',
		checked: false
	});
	const storage = memoryStorage();
	let journalWrites = 0;
	const originalSet = storage.setItem;
	storage.setItem = (key, value) => {
		if (key.startsWith('flavorithm-pending-journal:')) journalWrites += 1;
		originalSet(key, value);
	};
	let currentState = structuredClone(base);
	let coalescedReads = 0;
	const statuses: Array<{ ready: boolean; pending: boolean }> = [];
	let syncScheduled = 0;
	const controller = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => currentState,
		setState: (state) => {
			currentState = structuredClone(state);
		},
		onStatus: (status) => statuses.push({ ready: status.ready, pending: status.pending }),
		transport: () => transportFor(user, base)
	});
	const persistence = createKitchenPersistence({
		storage,
		getState: (context) => {
			if (context?.coalesced) coalescedReads += 1;
			return currentState;
		},
		getUser: () => user,
		sync: controller,
		onAfterPersist: () => {
			syncScheduled += 1;
		}
	});

	// Provisional context (#121): edits before /api/state resolves are durably staged immediately.
	assert.equal(controller.prepare(user), true);
	currentState.shopping.push({
		id: 'provisional-item',
		name: 'Blueberries',
		quantity: 1,
		unit: 'pint',
		checked: false
	});
	assert.equal(persistence.persist(), true);
	assert.equal(journalWrites, 1);
	assert.equal(statuses.at(-1)?.ready, false);
	assert.equal(statuses.at(-1)?.pending, true);
	assert.equal(controller.snapshot()?.local.shopping.at(-1)?.name, 'Blueberries');

	// Multi-section edits in the same tick coalesce via schedule() into one sanitize + one journal write.
	currentState = structuredClone(base);
	controller.initialize(user, structuredClone(base), 'v1');
	journalWrites = 0;
	coalescedReads = 0;
	syncScheduled = 0;

	currentState.pantry.push({
		id: 'pantry-1',
		name: 'olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	persistence.schedule();
	currentState.meals.push({
		id: 'meal-1',
		date: '2026-11-26',
		slot: 'Dinner',
		recipeId: 'r-1',
		servings: 2,
		completedAt: '2026-11-26T18:00:00.000Z'
	});
	persistence.schedule();
	currentState.shopping[0].name = 'Fresh basil';
	persistence.schedule();
	assert.equal(persistence.hasPending(), true);
	assert.equal(journalWrites, 0, 'awaits microtask end-of-tick so sibling sections settle first');

	await Promise.resolve();
	assert.equal(persistence.hasPending(), false);
	assert.equal(coalescedReads, 1, 'sanitizes/reads state once per tick across 3 section updates');
	assert.equal(
		journalWrites,
		1,
		'writes a single consistent journal snapshot for the multi-section tick'
	);
	assert.equal(controller.snapshot()?.local.pantry[0]?.name, 'olive oil');
	assert.equal(controller.snapshot()?.local.meals[0]?.id, 'meal-1');
	assert.equal(controller.snapshot()?.local.shopping[0]?.name, 'Fresh basil');

	// Lifecycle / boundary flush() drains a scheduled microtask synchronously before unload/switch.
	journalWrites = 0;
	currentState.shopping[0].name = 'Heirloom tomatoes';
	persistence.schedule();
	assert.equal(persistence.flush(), true);
	assert.equal(journalWrites, 1, 'flush() drains scheduled microtask synchronously');
	await Promise.resolve();
	assert.equal(journalWrites, 1, 'drained microtask does not double-write');

	// 12-keystroke burst across 12 ticks writes durably on every tick and recovers on hard crash.
	journalWrites = 0;
	syncScheduled = 0;
	statuses.length = 0;
	const typed = 'Strawberries';
	assert.equal(typed.length, 12);
	for (let index = 1; index <= typed.length; index += 1) {
		currentState.shopping[0].name = typed.slice(0, index);
		persistence.schedule();
		await Promise.resolve();
		assert.equal(
			journalWrites,
			index,
			'each keystroke tick writes durably to the journal without a 250 ms debounce window'
		);
		assert.equal(statuses.at(-1)?.pending, true);
		assert.equal(controller.snapshot()?.local.shopping[0].name, typed.slice(0, index));
	}
	assert.equal(syncScheduled, typed.length);

	// Hard crash / process kill with zero pagehide/beforeunload events still recovers the final keystroke.
	const crashedReload = harness({ user, storage });
	assert.equal(crashedReload.controller.restore(user), true);
	assert.equal(crashedReload.state.shopping[0].name, 'Strawberries');
});

test('pre-auth guest edits flush on onGuestReady or pre-switch boundary, and quota failures retain guestDirty for retry', () => {
	// 1. Guest edit before /api/auth resolves flushes synchronously as soon as guestReady becomes true.
	const preAuthStorage = memoryStorage();
	const preAuthState = createNewUserState();
	let guestReady = false;
	const noopSync = createKitchenSync({
		storage: preAuthStorage,
		getUser: () => null,
		getState: () => preAuthState,
		setState: () => {},
		onStatus: () => {},
		transport: () => {
			throw new Error('unused');
		}
	});
	const preAuthPersistence = createKitchenPersistence({
		storage: preAuthStorage,
		getState: () => preAuthState,
		getUser: () => null,
		isGuestReady: () => guestReady,
		sync: noopSync
	});
	preAuthState.pantry.push({
		id: 'early-guest',
		name: 'saffron',
		quantity: 1,
		unit: 'pinch',
		category: 'Spices'
	});
	preAuthPersistence.schedule();
	assert.equal(preAuthPersistence.hasPending(), true);
	assert.equal(preAuthStorage.getItem('flavorithm-guest-kitchen'), null);

	guestReady = true;
	assert.equal(preAuthPersistence.onGuestReady(), true);
	assert.equal(preAuthPersistence.hasPending(), false);
	assert.equal(
		JSON.parse(preAuthStorage.getItem('flavorithm-guest-kitchen') || 'null')?.pantry[0]?.id,
		'early-guest'
	);

	// 2. Guest edit in the initial window before /api/auth resolves to a signed-in local user flushes before cancel.
	const switchStorage = memoryStorage();
	const switchState = createNewUserState();
	const switchPersistence = createKitchenPersistence({
		storage: switchStorage,
		getState: () => switchState,
		getUser: () => null,
		isGuestReady: () => false,
		isManagedAuth: () => false,
		sync: noopSync
	});
	switchState.preferences.allergies = 'lupin';
	switchPersistence.schedule();
	assert.equal(switchPersistence.hasPending(), true);
	assert.equal(switchPersistence.flush({ allowBeforeGuestReady: true }), true);
	switchPersistence.cancel();
	assert.equal(
		JSON.parse(switchStorage.getItem('flavorithm-guest-kitchen') || 'null')?.preferences.allergies,
		'lupin'
	);

	// Managed auth never writes guest data even with allowBeforeGuestReady.
	const managedStorage = memoryStorage();
	const managedPersistence = createKitchenPersistence({
		storage: managedStorage,
		getState: () => switchState,
		getUser: () => null,
		isGuestReady: () => false,
		isManagedAuth: () => true,
		sync: noopSync
	});
	managedPersistence.persist();
	assert.equal(managedPersistence.flush({ allowBeforeGuestReady: true }), false);
	assert.equal(managedStorage.getItem('flavorithm-guest-kitchen'), null);

	// 3. Quota failure leaves guestDirty = true so subsequent flush / lifecycle events retry without another keystroke.
	for (const eventName of ['visibilitychange', 'pagehide', 'beforeunload'] as const) {
		const quotaStorage = memoryStorage();
		let failWrites = true;
		let quotaErrors = 0;
		const origSetItem = quotaStorage.setItem;
		quotaStorage.setItem = (key, value) => {
			if (failWrites && key === 'flavorithm-guest-kitchen') {
				throw new Error('QuotaExceededError');
			}
			origSetItem(key, value);
		};
		const guestState = createNewUserState();
		const win = eventBus();
		const doc = Object.assign(eventBus(), { visibilityState: 'visible' });
		const guestPersistence = createKitchenPersistence({
			storage: quotaStorage,
			getState: () => guestState,
			getUser: () => null,
			sync: noopSync,
			onGuestQuotaError: () => {
				quotaErrors += 1;
			}
		});
		const unbind = guestPersistence.bindLifecycle(win, doc);

		guestState.pantry.push({
			id: `quota-${eventName}`,
			name: 'olive oil',
			quantity: 2,
			unit: 'tbsp',
			category: 'Pantry'
		});
		assert.equal(guestPersistence.persist(), false);
		assert.equal(quotaErrors, 1);
		assert.equal(
			guestPersistence.hasPending(),
			true,
			'guestDirty remains true when setItem fails with quota error'
		);
		assert.equal(quotaStorage.getItem('flavorithm-guest-kitchen'), null);

		// Visibility changing to 'visible' does not clear pending; 'hidden' or unload retries and succeeds once freed.
		failWrites = false;
		if (eventName === 'visibilitychange') {
			doc.emit('visibilitychange');
			assert.equal(quotaStorage.getItem('flavorithm-guest-kitchen'), null);
			doc.visibilityState = 'hidden';
			doc.emit('visibilitychange');
		} else {
			win.emit(eventName);
		}
		assert.equal(guestPersistence.hasPending(), false);
		const savedGuest = JSON.parse(quotaStorage.getItem('flavorithm-guest-kitchen') || 'null');
		assert.equal(savedGuest?.pantry[0]?.id, `quota-${eventName}`);
		unbind();
	}
});

test('stage isolates rememberRecord, viewState, snapshot, and setState boundaries from caller mutation', async () => {
	const user = makeUser();
	const base = createNewUserState();
	const peerStorage = memoryStorage();
	const peer = harness({ user, storage: peerStorage });
	peer.controller.initialize(user, base, 'v1');
	const peerEdit = structuredClone(base);
	peerEdit.shopping.push({
		id: 'peer-item',
		name: 'garlic',
		quantity: 3,
		unit: 'cloves',
		checked: false
	});
	peer.controller.stage(peerEdit);

	let currentState = structuredClone(base);
	const receivedSetStates: AppState[] = [];
	let server = structuredClone(base);
	const controller = createKitchenSync({
		storage: peerStorage,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			receivedSetStates.push(next);
			currentState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				server = structuredClone(state);
				return { state: structuredClone(server), etag: 'v2' };
			}
		})
	});
	controller.initialize(user, base, 'v1');

	const callerState = structuredClone(currentState);
	callerState.pantry.push({
		id: 'own-item',
		name: 'chickpeas',
		quantity: 2,
		unit: 'can',
		category: 'Pantry'
	});
	controller.stage(callerState);

	// Mutate caller input, snapshot() output, and setState() input after staging; internal journal must stay intact.
	callerState.pantry[0].quantity = 999;
	callerState.preferences.allergies = 'mutated-caller';
	const exported = controller.snapshot();
	assert.ok(exported);
	assert.equal(exported.local.pantry[0].quantity, 2);
	exported.local.pantry[0].quantity = 888;
	if (receivedSetStates[0]) {
		receivedSetStates[0].preferences.diet = 'mutated-setState';
	}

	assert.equal(controller.snapshot()?.local.pantry[0].quantity, 2);
	assert.equal(controller.snapshot()?.local.preferences.allergies, base.preferences.allergies);

	await controller.sync();
	assert.equal(server.pantry[0]?.quantity, 2);
	assert.equal(server.shopping[0]?.id, 'peer-item');
});

test('sync() arriving during an in-flight pass queues one follow-up pass so failed or superseded passes are never hidden (#77 rule)', async () => {
	const user = makeUser();
	const base = createNewUserState();

	// 1. In-flight pass fails while two sync() calls arrive: queues exactly ONE follow-up pass and surfaces failure if still failing.
	const pass1Entered = deferred<void>();
	const pass1Gate = deferred<never>();
	let putAttempts = 0;
	let failPut = true;
	let server = structuredClone(base);
	const statuses: SyncStatus[] = [];
	let liveState = structuredClone(base);
	const controller = createKitchenSync({
		storage: memoryStorage(),
		getUser: () => user,
		getState: () => liveState,
		setState: (next) => {
			liveState = structuredClone(next);
		},
		onStatus: (status) => statuses.push(structuredClone(status)),
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: `v${putAttempts + 1}`,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				putAttempts += 1;
				if (putAttempts === 1) {
					pass1Entered.resolve();
					return pass1Gate.promise;
				}
				if (failPut) {
					throw new Error('503 Service Unavailable');
				}
				server = structuredClone(state);
				return { state: structuredClone(server), etag: `v${putAttempts + 1}` };
			}
		})
	});
	controller.initialize(user, base, 'v1');
	liveState.preferences.allergies = 'almonds';
	controller.stage(liveState);

	const firstSync = controller.sync();
	await pass1Entered.promise;

	// Multiple sync() calls during Pass #1 coalesce into a single follow-up pass.
	let queuedResolved = false;
	const secondSync = controller.sync().then(() => {
		queuedResolved = true;
	});
	const thirdSync = controller.sync();
	assert.equal(queuedResolved, false, 'queued sync() waits until follow-up pass completes');

	pass1Gate.reject(new Error('Initial socket reset'));
	await firstSync;
	await Promise.all([secondSync, thirdSync]);

	assert.equal(putAttempts, 2, 'exactly one queued follow-up pass ran after in-flight failure');
	assert.equal(
		statuses.at(-1)?.error,
		'503 Service Unavailable',
		'failed pass is never silently hidden'
	);
	assert.equal(statuses.at(-1)?.pending, true);
	assert.ok(controller.snapshot());

	// 2. When transport recovers during a failing in-flight pass, the queued follow-up pass saves latest edits.
	const failEntered = deferred<void>();
	const failGate = deferred<never>();
	let recoverAttempt = 0;
	const recoverHarness = createKitchenSync({
		storage: memoryStorage(),
		getUser: () => user,
		getState: () => liveState,
		setState: (next) => {
			liveState = structuredClone(next);
		},
		onStatus: (status) => statuses.push(structuredClone(status)),
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				recoverAttempt += 1;
				if (recoverAttempt === 1) {
					failEntered.resolve();
					return failGate.promise;
				}
				server = structuredClone(state);
				return { state: structuredClone(server), etag: 'v2' };
			}
		})
	});
	recoverHarness.initialize(user, base, 'v1');
	liveState.preferences.allergies = 'pecans';
	recoverHarness.stage(liveState);
	const failingPass = recoverHarness.sync();
	await failEntered.promise;

	liveState.preferences.allergies = 'pecans & walnuts';
	recoverHarness.stage(liveState);
	const queuedRecovery = recoverHarness.sync();
	failGate.reject(new Error('Stale offline socket'));
	await Promise.all([failingPass, queuedRecovery]);

	assert.equal(recoverAttempt, 2);
	assert.equal(server.preferences.allergies, 'pecans & walnuts');
	assert.equal(recoverHarness.snapshot(), null);
	assert.equal(statuses.at(-1)?.error, '');

	// 3. Explicit conflict-resolution sync(prefer, expectedEtag) arriving during an automatic sync() runs with its pinned arguments.
	const conflictBase = createNewUserState();
	conflictBase.pantry.push({
		id: 'flour',
		name: 'flour',
		quantity: 4,
		unit: 'cup',
		category: 'Baking'
	});
	let conflictServer = structuredClone(conflictBase);
	conflictServer.pantry[0].quantity = 1;
	const getEntered = deferred<void>();
	const getGate = deferred<void>();
	let getCount = 0;
	const conflictStatuses: SyncStatus[] = [];
	let conflictState = structuredClone(conflictBase);
	const conflictController = createKitchenSync({
		storage: memoryStorage(),
		getUser: () => user,
		getState: () => conflictState,
		setState: (next) => {
			conflictState = structuredClone(next);
		},
		onStatus: (status) => conflictStatuses.push(structuredClone(status)),
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				getCount += 1;
				if (getCount === 1) {
					getEntered.resolve();
					await getGate.promise;
				}
				return {
					state: structuredClone(conflictServer),
					etag: 'etag-conflict',
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async (state, etag) => {
				assert.equal(etag, 'etag-conflict');
				conflictServer = structuredClone(state);
				return { state: structuredClone(conflictServer), etag: 'etag-resolved' };
			}
		})
	});
	conflictController.initialize(user, conflictBase, 'etag-0');
	conflictState.pantry[0].quantity = 8;
	conflictController.stage(conflictState);

	const autoPass = conflictController.sync();
	await getEntered.promise;
	const resolvePass = conflictController.sync('local', 'etag-conflict');
	getGate.resolve();
	await Promise.all([autoPass, resolvePass]);

	assert.equal(conflictServer.pantry[0].quantity, 8);
	assert.equal(conflictController.snapshot(), null);
	assert.equal(conflictStatuses.at(-1)?.conflicts.length, 0);
});

test('online save from a confirmed conflict-free baseline sends 1 PUT with If-Match and 0 GET requests', async () => {
	const user = makeUser('opt-u', 'opt-h');
	const base = createNewUserState();
	let gets = 0;
	const puts: Array<{ etag: string; pantryIds: string[] }> = [];
	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				gets += 1;
				throw new Error('GET /api/state must not be called on uncontended confirmed save');
			},
			put: async (state, etag) => {
				const validated = requireValidState(state);
				puts.push({ etag, pantryIds: validated.pantry.map((item) => item.id) });
				return { state: structuredClone(validated), etag: 'etag-2' };
			}
		})
	});

	sync.controller.initialize(user, base, 'etag-1');
	const edited = structuredClone(base);
	edited.pantry.push({
		id: 'chickpeas',
		name: 'chickpeas',
		quantity: 2,
		unit: 'can',
		category: 'Pantry'
	});
	sync.controller.stage(edited);
	await sync.controller.sync();

	assert.equal(gets, 0);
	assert.deepEqual(puts, [{ etag: 'etag-1', pantryIds: ['chickpeas'] }]);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.statuses.at(-1)?.ready, true);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
});

test('switching accounts while an optimistic PUT is in flight aborts without GET fallback or cross-account state mutation', async () => {
	const userA = makeUser('user-opt-a', 'home-opt-a');
	const userB = makeUser('user-opt-b', 'home-opt-b');
	const baseA = createNewUserState();
	const localA = structuredClone(baseA);
	localA.preferences.maxTime = 15;
	const baseB = createNewUserState();
	baseB.preferences.allergies = 'mustard';

	const putA = deferred<{ state: AppState; etag: string }>();
	let getsA = 0;
	const sync = harness({
		user: userA,
		transport: (owner) =>
			owner.id === userA.id
				? {
						identity: { userId: userA.id, householdId: userA.householdId },
						get: async () => {
							getsA += 1;
							return {
								state: baseA,
								etag: 'a2',
								userId: userA.id,
								householdId: userA.householdId
							};
						},
						put: () => putA.promise
					}
				: transportFor(userB, baseB, 'b1')
	});

	sync.controller.initialize(userA, baseA, 'a1');
	sync.controller.stage(localA);
	const inFlight = sync.controller.sync();
	await Promise.resolve();

	sync.user = userB;
	sync.controller.initialize(userB, baseB, 'b1');
	putA.reject(Object.assign(new Error('Precondition Failed'), { status: 412 }));
	await inFlight;

	assert.equal(getsA, 0);
	assert.equal(sync.state.preferences.allergies, 'mustard');
	assert.equal(sync.controller.snapshot(), null);
	assert.ok(
		[...sync.storage.values.keys()].some(
			(key) =>
				key.startsWith(
					`flavorithm-pending-journal:v1:${encodeURIComponent(userA.id)}:${encodeURIComponent(userA.householdId)}:`
				) && sync.storage.values.has(key)
		)
	);
});

test('un-normalized cached baselines and remote /api/state payloads normalize on adopt and send 1 PUT on single-field edit', async () => {
	const user = makeUser('canon-u', 'canon-h');
	const storage = memoryStorage();
	const rawServerState = createInitialState();
	rawServerState.pantry[0].id = '  pantry-eggs  ';
	rawServerState.pantry[0].unit = '   ';
	rawServerState.pantry[0].category = '';
	rawServerState.pantry[0].expires = '   ';
	rawServerState.recipes[0].id = '  recipe-1  ';
	rawServerState.recipes[0].image = '  https://example.com/cover.jpg  ';
	rawServerState.recipes[0].source = '';
	rawServerState.meals[0].id = '  meal-1  ';
	rawServerState.meals[0].recipeId = '  recipe-1  ';
	rawServerState.meals[0].completedAt = '';
	rawServerState.shopping.push(
		{
			id: '  shop-1  ',
			name: 'milk',
			quantity: 1,
			unit: '',
			checked: false,
			sourceKey: '   '
		},
		{
			id: '  shop-recipe-1  ',
			name: 'garlic',
			quantity: 2,
			unit: 'clove',
			checked: false,
			sourceKey: 'recipe:  recipe-1  '
		}
	);
	rawServerState.preferences.theme = '   ';
	rawServerState.preferences.reasoning = {};
	rawServerState.preferences.chatgptAccountId = '';
	rawServerState.preferences.ratings = { '  recipe-1  ': 5 };

	// Seed confirmed cache with raw un-normalized state to verify readConfirmed normalizes cached baselines.
	storage.setItem(
		`flavorithm-confirmed:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`,
		JSON.stringify({
			userId: user.id,
			householdId: user.householdId,
			state: rawServerState,
			etag: 'etag-1',
			updatedAt: 100
		})
	);

	let serverState = structuredClone(rawServerState);
	let serverEtag = 'etag-1';
	let putRequests = 0;

	const sync = harness({
		user,
		storage,
		reactiveStage: true,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: serverEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state, etag) => {
				assert.equal(etag, serverEtag);
				putRequests += 1;
				const validated = requireValidState(state);
				serverState = structuredClone(validated);
				serverEtag = `etag-${putRequests + 1}`;
				const unnormalizedPutReply = structuredClone(rawServerState);
				unnormalizedPutReply.preferences.maxTime = validated.preferences.maxTime;
				return { state: unnormalizedPutReply, etag: serverEtag };
			}
		})
	});

	// Cached baseline prepare + online initialize stage 0 phantom entries and send 0 PUTs.
	assert.equal(sync.controller.prepare(user), true);
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.controller.snapshot(), null);

	sync.controller.initialize(user, structuredClone(rawServerState), 'etag-1');
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(putRequests, 0);

	// Edit a single preference with un-normalized whitespace and sync: canonical viewState avoids duplicate journal writes and 1 PUT settles cleanly with 0 follow-up pending entries.
	const singleEdit = structuredClone(sync.state);
	singleEdit.preferences.maxTime = 25;
	singleEdit.preferences.theme = '  saffron  ';
	sync.controller.stage(singleEdit);
	const firstWriteId = readPendingJournal(storage, user).records[0]?.pending.writeId;
	assert.ok(firstWriteId);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	sync.controller.stage(requireValidState(singleEdit), { echo: true });
	assert.equal(readPendingJournal(storage, user).records[0]?.pending.writeId, firstWriteId);

	await sync.controller.sync();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(putRequests, 1);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.state.preferences.maxTime, 25);
	assert.equal(sync.state.pantry[0]?.id, '  pantry-eggs  ');
	assert.equal(sync.state.recipes[0]?.id, '  recipe-1  ');
	assert.equal(sync.state.meals[0]?.id, '  meal-1  ');
	assert.equal(sync.state.meals[0]?.recipeId, '  recipe-1  ');
	assert.equal(
		sync.state.shopping.find((item) => item.id === '  shop-recipe-1  ')?.sourceKey,
		'recipe:  recipe-1  '
	);
	assert.equal(sync.state.preferences.ratings?.['  recipe-1  '], 5);
});

function createReloadRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pickFrom<T>(items: readonly T[], rng: () => number): T {
	return items[Math.floor(rng() * items.length)];
}

const RELOAD_DATES = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];
const RELOAD_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;
const RELOAD_UNITS = ['cup', 'piece', 'tbsp', 'lb'] as const;
const RELOAD_MEAL_IDS = ['rm-0', 'rm-1', 'rm-2', 'rm-3', 'rm-4'];
const RELOAD_SHOP_IDS = ['rs-0', 'rs-1', 'rs-2', 'rs-3', 'rs-4'];

function mutateReloadMealsAndShopping(
	current: AppState,
	baseline: AppState,
	rng: () => number
): AppState {
	const next = structuredClone(current);
	const steps = 1 + Math.floor(rng() * 2);
	for (let i = 0; i < steps; i += 1) {
		const op = Math.floor(rng() * 8);
		if (op <= 1 && next.recipes.length) {
			const id = pickFrom(RELOAD_MEAL_IDS, rng);
			const recipe = pickFrom(next.recipes, rng);
			const meal: Meal = {
				id,
				date: pickFrom(RELOAD_DATES, rng),
				slot: pickFrom(RELOAD_SLOTS, rng),
				recipeId: recipe.id,
				servings: 1 + Math.floor(rng() * 5)
			};
			const idx = next.meals.findIndex((entry) => entry.id === id);
			if (idx === -1) next.meals.push(meal);
			else next.meals[idx] = meal;
		} else if (op === 2 && next.meals.length) {
			const target = pickFrom(next.meals, rng);
			target.servings = (target.servings % 6) + 1;
			if (rng() < 0.4) {
				target.completedAt = '2026-11-12T18:30:00.000Z';
				target.leftoverServings = Math.floor(rng() * 3);
			}
		} else if (op === 3 && next.meals.length) {
			next.meals.splice(Math.floor(rng() * next.meals.length), 1);
		} else if (op === 4 && next.recipes.length > 2) {
			const dropped = next.recipes[Math.floor(rng() * next.recipes.length)];
			next.recipes = next.recipes.filter((recipe) => recipe.id !== dropped.id);
			next.meals = next.meals.filter((meal) => meal.recipeId !== dropped.id);
		} else if (op === 5) {
			const id = pickFrom(RELOAD_SHOP_IDS, rng);
			const found = next.shopping.find((item) => item.id === id);
			if (!found) {
				next.shopping.push({
					id,
					name: `Shop ${id}`,
					quantity: 1 + Math.floor(rng() * 5),
					unit: pickFrom(RELOAD_UNITS, rng),
					checked: rng() < 0.4
				});
			} else {
				found.checked = !found.checked;
				found.quantity = Math.max(1, (found.quantity % 6) + 1);
			}
		} else if (op === 6 && next.shopping.length) {
			next.shopping.splice(Math.floor(rng() * next.shopping.length), 1);
		} else {
			// Revert either a meal or shopping item back to baseline.
			if (rng() < 0.5) {
				const id = pickFrom(RELOAD_MEAL_IDS, rng);
				const baseMeal = baseline.meals.find((entry) => entry.id === id);
				const idx = next.meals.findIndex((entry) => entry.id === id);
				if (!baseMeal) {
					if (idx !== -1) next.meals.splice(idx, 1);
				} else if (next.recipes.some((recipe) => recipe.id === baseMeal.recipeId)) {
					if (idx === -1) next.meals.push(structuredClone(baseMeal));
					else next.meals[idx] = structuredClone(baseMeal);
				}
			} else {
				const id = pickFrom(RELOAD_SHOP_IDS, rng);
				const baseShop = baseline.shopping.find((item) => item.id === id);
				const idx = next.shopping.findIndex((item) => item.id === id);
				if (!baseShop) {
					if (idx !== -1) next.shopping.splice(idx, 1);
				} else if (idx === -1) {
					next.shopping.push(structuredClone(baseShop));
				} else {
					next.shopping[idx] = structuredClone(baseShop);
				}
			}
		}
	}
	return next;
}

function sameIdSet<T extends { id: string }>(left: T[], right: T[]): boolean {
	if (left.length !== right.length) return false;
	const rightById = new Map(right.map((item) => [item.id, item]));
	return left.every((item) => jsonEqual(item, rightById.get(item.id)));
}

function createReloadRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pickFrom<T>(items: readonly T[], rng: () => number): T {
	return items[Math.floor(rng() * items.length)];
}

const RELOAD_DATES = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];
const RELOAD_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;
const RELOAD_UNITS = ['cup', 'piece', 'tbsp', 'lb'] as const;
const RELOAD_MEAL_IDS = ['rm-0', 'rm-1', 'rm-2', 'rm-3', 'rm-4'];
const RELOAD_SHOP_IDS = ['rs-0', 'rs-1', 'rs-2', 'rs-3', 'rs-4'];

function mutateReloadMealsAndShopping(
	current: AppState,
	baseline: AppState,
	rng: () => number
): AppState {
	const next = structuredClone(current);
	const steps = 1 + Math.floor(rng() * 2);
	for (let i = 0; i < steps; i += 1) {
		const op = Math.floor(rng() * 8);
		if (op <= 1 && next.recipes.length) {
			const id = pickFrom(RELOAD_MEAL_IDS, rng);
			const recipe = pickFrom(next.recipes, rng);
			const meal: Meal = {
				id,
				date: pickFrom(RELOAD_DATES, rng),
				slot: pickFrom(RELOAD_SLOTS, rng),
				recipeId: recipe.id,
				servings: 1 + Math.floor(rng() * 5)
			};
			const idx = next.meals.findIndex((entry) => entry.id === id);
			if (idx === -1) next.meals.push(meal);
			else next.meals[idx] = meal;
		} else if (op === 2 && next.meals.length) {
			const target = pickFrom(next.meals, rng);
			target.servings = (target.servings % 6) + 1;
			if (rng() < 0.4) {
				target.completedAt = '2026-11-12T18:30:00.000Z';
				target.leftoverServings = Math.floor(rng() * 3);
			}
		} else if (op === 3 && next.meals.length) {
			next.meals.splice(Math.floor(rng() * next.meals.length), 1);
		} else if (op === 4 && next.recipes.length > 2) {
			const dropped = next.recipes[Math.floor(rng() * next.recipes.length)];
			next.recipes = next.recipes.filter((recipe) => recipe.id !== dropped.id);
			next.meals = next.meals.filter((meal) => meal.recipeId !== dropped.id);
		} else if (op === 5) {
			const id = pickFrom(RELOAD_SHOP_IDS, rng);
			const found = next.shopping.find((item) => item.id === id);
			if (!found) {
				next.shopping.push({
					id,
					name: `Shop ${id}`,
					quantity: 1 + Math.floor(rng() * 5),
					unit: pickFrom(RELOAD_UNITS, rng),
					checked: rng() < 0.4
				});
			} else {
				found.checked = !found.checked;
				found.quantity = Math.max(1, (found.quantity % 6) + 1);
			}
		} else if (op === 6 && next.shopping.length) {
			next.shopping.splice(Math.floor(rng() * next.shopping.length), 1);
		} else {
			// Revert either a meal or shopping item back to baseline.
			if (rng() < 0.5) {
				const id = pickFrom(RELOAD_MEAL_IDS, rng);
				const baseMeal = baseline.meals.find((entry) => entry.id === id);
				const idx = next.meals.findIndex((entry) => entry.id === id);
				if (!baseMeal) {
					if (idx !== -1) next.meals.splice(idx, 1);
				} else if (next.recipes.some((recipe) => recipe.id === baseMeal.recipeId)) {
					if (idx === -1) next.meals.push(structuredClone(baseMeal));
					else next.meals[idx] = structuredClone(baseMeal);
				}
			} else {
				const id = pickFrom(RELOAD_SHOP_IDS, rng);
				const baseShop = baseline.shopping.find((item) => item.id === id);
				const idx = next.shopping.findIndex((item) => item.id === id);
				if (!baseShop) {
					if (idx !== -1) next.shopping.splice(idx, 1);
				} else if (idx === -1) {
					next.shopping.push(structuredClone(baseShop));
				} else {
					next.shopping[idx] = structuredClone(baseShop);
				}
			}
		}
	}
	return next;
}

function sameIdSet<T extends { id: string }>(left: T[], right: T[]): boolean {
	if (left.length !== right.length) return false;
	const rightById = new Map(right.map((item) => [item.id, item]));
	return left.every((item) => jsonEqual(item, rightById.get(item.id)));
}

test('post-initialize deletion of peer meals and updates to peer quantities replay in causal order, record superseded peer writeIds, and advance createdAt', async () => {
	let clock = 1_000;
	const user = makeUser('handoff-user', 'handoff-home');
	const starter = createInitialState();
	const s0 = createNewUserState();
	s0.recipes = [structuredClone(starter.recipes[0]), structuredClone(starter.recipes[1])];
	s0.pantry = [
		{ id: 'olive-oil', name: 'olive oil', quantity: 10, unit: 'tbsp', category: 'Pantry' }
	];
	const storage = memoryStorage();

	let server = structuredClone(s0);
	let currentEtag = 'v1';
	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState) => {
			server = requireValidState(state);
			currentEtag = currentEtag === 'v1' ? 'v2' : 'v3';
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	// Tab 1 opens earlier (createdAt = 1000) and stages its own shopping item + pantry deduction (10 -> 8).
	const tab1 = harness({
		user,
		storage,
		writerId: 'a-older-tab',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	tab1.controller.initialize(user, s0, 'v1');
	const tab1Initial = structuredClone(s0);
	tab1Initial.pantry[0].quantity = 8;
	tab1Initial.shopping.push({
		id: 'garlic',
		name: 'garlic',
		quantity: 2,
		unit: 'bulb',
		checked: false
	});
	tab1.state = tab1Initial;
	tab1.controller.stage(tab1Initial);

	// Tab 2 opens later (createdAt = 2000), restores Tab 1's state, adds a planned meal, and deducts olive oil (8 -> 6).
	clock = 2_000;
	const tab2 = harness({
		user,
		storage,
		writerId: 'z-newer-peer',
		now: () => clock,
		leaseTtlMs: 120_000,
		transport
	});
	assert.equal(tab2.controller.restore(user), true);
	const tab2Edit = structuredClone(tab2.state);
	tab2Edit.meals.push({
		id: 'peer-meal',
		date: '2026-11-15',
		slot: 'Dinner',
		recipeId: s0.recipes[0].id,
		servings: 3
	});
	tab2Edit.pantry[0].quantity = 6;
	tab2.state = tab2Edit;
	tab2.controller.stage(tab2Edit);

	const peerJournalRaw = JSON.parse(
		storage.getItem(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:z-newer-peer`
		) || 'null'
	);
	assert.ok(peerJournalRaw?.writeId);

	// Tab 1 calls initialize (adopting Tab 2's meal & quantity 6 into viewState), then deletes the peer meal and deducts olive oil 6 -> 4.
	clock = 2_500;
	tab1.controller.initialize(user, s0, 'v1');
	assert.equal(
		tab1.state.meals.some((m) => m.id === 'peer-meal'),
		true
	);
	assert.equal(tab1.state.pantry[0].quantity, 6);

	clock = 3_000;
	const postHandoff = structuredClone(tab1.state);
	postHandoff.meals = [];
	postHandoff.pantry[0].quantity = 4;
	tab1.state = postHandoff;
	tab1.controller.stage(postHandoff);

	const ownJournalRaw = JSON.parse(
		storage.getItem(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:a-older-tab`
		) || 'null'
	);
	assert.ok(ownJournalRaw);
	assert.ok(ownJournalRaw.createdAt > 2_000, 'stage must advance createdAt past observed peers');
	assert.equal(
		ownJournalRaw.foldedFrom?.some(
			(ref: { writerId: string; writeId?: string }) =>
				ref.writerId === 'z-newer-peer' && ref.writeId === peerJournalRaw.writeId
		),
		true,
		'stage must record superseded peer writeId in foldedFrom'
	);
	assert.equal(tab1.statuses.at(-1)?.conflicts.length, 0);

	// Even if leased Tab 2 stages another disjoint shopping item before sync, the deleted meal never revives.
	clock = 3_500;
	const tab2FollowUp = structuredClone(tab2.state);
	tab2FollowUp.shopping.push({
		id: 'lemons',
		name: 'lemons',
		quantity: 3,
		unit: 'piece',
		checked: false
	});
	tab2.state = tab2FollowUp;
	tab2.controller.stage(tab2FollowUp);

	await tab1.controller.sync();
	assert.equal(tab1.statuses.at(-1)?.conflicts.length, 0);
	assert.deepEqual(server.meals, [], 'deleted peer meal must remain absent after sync');
	assert.equal(server.pantry[0].quantity, 4);
	assert.deepEqual(server.shopping.map((item) => item.id).sort(), ['garlic', 'lemons']);
});

test('waking a sleeping tab via refreshLease after an offline revert or 65 sequential compactions keeps pending false and bounds lineage tombstones', () => {
	let clock = 1_000;
	const user = makeUser('wake-lineage-user', 'wake-lineage-home');
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 100, unit: 'cup', category: 'Pantry' }];
	const storage = memoryStorage();

	// 1. Offline revert in Tab B while Tab A sleeps: waking Tab A sets pending = false and re-stages nothing.
	const tabA = harness({
		user,
		storage,
		writerId: 'sleeping-tab-a',
		now: () => clock,
		leaseTtlMs: 10_000
	});
	tabA.controller.initialize(user, base, 'etag-1');
	const editA = structuredClone(base);
	editA.pantry[0].quantity = 90;
	tabA.state = editA;
	tabA.controller.stage(editA);
	assert.equal(tabA.statuses.at(-1)?.pending, true);

	clock += 20_000;
	const tabB = harness({
		user,
		storage,
		writerId: 'reverting-tab-b',
		now: () => clock,
		leaseTtlMs: 10_000
	});
	assert.equal(tabB.controller.restore(user), true);
	tabB.state = structuredClone(base);
	tabB.controller.stage(structuredClone(base));
	tabB.controller.releaseLease();
	assert.equal(
		[...storage.values.keys()].filter((k) => k.startsWith('flavorithm-pending-journal:')).length,
		0
	);

	clock += 1_000;
	tabA.controller.refreshLease();
	assert.equal(tabA.statuses.at(-1)?.pending, false);
	assert.equal(tabA.controller.snapshot(), null);
	assert.equal(
		[...storage.values.keys()].filter((k) => k.startsWith('flavorithm-pending-journal:')).length,
		0
	);

	// 2. Sleeping tab across 65 sequential compactions (exceeding the 64-entry foldedFrom cap) + revert:
	// waking via refreshLease never re-stages and keeps pending = false.
	const editA2 = structuredClone(base);
	editA2.pantry[0].quantity = 99;
	tabA.state = editA2;
	tabA.controller.stage(editA2);
	assert.equal(tabA.statuses.at(-1)?.pending, true);

	clock += 20_000;
	let lastReloadController = tabB.controller;
	for (let reload = 1; reload <= 65; reload += 1) {
		clock += 50;
		const session = harness({
			user,
			storage,
			now: () => clock,
			leaseTtlMs: 10_000
		});
		assert.equal(session.controller.restore(user), true);
		const next = structuredClone(session.state);
		next.pantry[0].quantity = 99 - reload;
		session.state = next;
		session.controller.stage(next);
		lastReloadController = session.controller;
		if (reload < 65) session.controller.releaseLease();
	}

	// Waking while reload 65 is still active does not re-stage sleeping-tab-a's evicted slot.
	tabA.controller.refreshLease();
	assert.equal(
		storage.getItem(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:sleeping-tab-a`
		),
		null
	);
	assert.equal(
		[...storage.values.keys()].filter((k) => k.startsWith('flavorithm-pending-journal:')).length,
		1
	);

	// Reverting on the 65th compacted session and waking tabA keeps pending = false and re-stages nothing.
	lastReloadController.stage(structuredClone(base));
	lastReloadController.releaseLease();
	clock += 50;
	tabA.controller.refreshLease();
	assert.equal(tabA.statuses.at(-1)?.pending, false);
	assert.equal(tabA.controller.snapshot(), null);
	assert.equal(
		[...storage.values.keys()].filter((k) => k.startsWith('flavorithm-pending-journal:')).length,
		0
	);

	// 3. Persistent lineage metadata is bounded to <= 256 entries and < 25 KiB across 300 compactions.
	for (let cycle = 1; cycle <= 300; cycle += 1) {
		clock += 20;
		const session = harness({ user, storage, now: () => clock, leaseTtlMs: 10_000 });
		if (!session.controller.restore(user)) {
			session.controller.initialize(user, base, 'etag-1');
		}
		const next = structuredClone(session.state);
		next.pantry[0].quantity = (cycle % 50) + 1;
		session.state = next;
		session.controller.stage(next);
		session.controller.releaseLease();
	}
	const lineageRaw =
		storage.getItem(
			`flavorithm-sync-lineage:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`
		) || '[]';
	const lineageParsed = JSON.parse(lineageRaw);
	assert.equal(Array.isArray(lineageParsed), true);
	assert.ok(
		lineageParsed.length <= 256,
		`expected <= 256 lineage entries, got ${lineageParsed.length}`
	);
	assert.ok(
		new TextEncoder().encode(lineageRaw).byteLength < 25 * 1024,
		'lineage metadata must stay under 25 KiB'
	);
});

test('sibling initialize with a newer server ETag retains unsynced ownDurable edits after slot eviction while honoring causal and receipt acknowledgements', async () => {
	let clock = 1_000;
	const user = makeUser('ack-user', 'ack-home');
	const base = createNewUserState();
	const storage = memoryStorage();
	let server = structuredClone(base);
	let currentEtag = 'etag-1';

	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: structuredClone(server),
			etag: currentEtag,
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state: AppState, etag: string) => {
			if (etag !== currentEtag) {
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
			server = requireValidState(state);
			currentEtag = currentEtag === 'etag-2' ? 'etag-3' : 'etag-4';
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	const tabA = harness({
		user,
		storage,
		writerId: 'tab-evicted-a',
		now: () => clock,
		leaseTtlMs: 10_000,
		transport
	});
	tabA.controller.initialize(user, base, 'etag-1');
	const editA = structuredClone(base);
	editA.pantry.push({ id: 'oats', name: 'oats', quantity: 2, unit: 'cup', category: 'Pantry' });
	tabA.state = editA;
	tabA.controller.stage(editA);

	const journalKeyA = `flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:tab-evicted-a`;
	assert.ok(storage.getItem(journalKeyA));

	// Tab A's durable slot is evicted while sleeping, and sibling Tab B calls initialize with a newer server ETag.
	clock += 20_000;
	storage.removeItem(journalKeyA);
	const serverV2 = structuredClone(base);
	serverV2.shopping.push({
		id: 'pasta',
		name: 'pasta',
		quantity: 1,
		unit: 'box',
		checked: false
	});
	server = structuredClone(serverV2);
	currentEtag = 'etag-2';

	const tabB = harness({
		user,
		storage,
		writerId: 'tab-init-b',
		now: () => clock,
		leaseTtlMs: 10_000,
		transport
	});
	tabB.controller.initialize(user, serverV2, 'etag-2');

	// Waking Tab A via refreshLease must NOT mistake etag-2 for acknowledgement of oats: it re-stages oats!
	clock += 100;
	tabA.controller.refreshLease();
	assert.equal(tabA.statuses.at(-1)?.pending, true);
	assert.ok(
		storage.getItem(journalKeyA),
		'unsynced ownDurable edit must be retained and re-staged'
	);
	await tabA.controller.sync();
	assert.deepEqual(
		server.pantry.map((item) => item.id),
		['oats']
	);
	assert.deepEqual(
		server.shopping.map((item) => item.id),
		['pasta']
	);

	// Conversely, when a conflict is resolved with sync('remote') (so local value is NOT in server state),
	// the synced writeId receipt marks ownDurable acknowledged so waking Tab C does not re-stage.
	const tabC = harness({
		user,
		storage,
		writerId: 'tab-remote-c',
		now: () => clock,
		leaseTtlMs: 10_000,
		transport
	});
	tabC.controller.initialize(user, server, currentEtag);
	const conflictEdit = structuredClone(server);
	conflictEdit.preferences.maxTime = 15;
	tabC.state = conflictEdit;
	tabC.controller.stage(conflictEdit);

	clock += 20_000;
	const serverConflict = structuredClone(server);
	serverConflict.preferences.maxTime = 75;
	server = structuredClone(serverConflict);
	currentEtag = 'etag-conflict';

	const resolverTab = harness({
		user,
		storage,
		writerId: 'tab-resolver',
		now: () => clock,
		leaseTtlMs: 10_000,
		transport
	});
	assert.equal(resolverTab.controller.restore(user), true);
	await resolverTab.controller.sync();
	assert.equal(resolverTab.statuses.at(-1)?.conflicts.length, 1);
	await resolverTab.controller.sync('remote');
	assert.equal(server.preferences.maxTime, 75);

	clock += 100;
	tabC.controller.refreshLease();
	assert.equal(tabC.statuses.at(-1)?.pending, false);
	assert.equal(tabC.controller.snapshot(), null);
});

test('staging a conflicting edit in a sibling tab after conflict preview halts sync and refreshes conflicts for review', async () => {
	let clock = 1_000;
	const user = makeUser('conflict-pin-user', 'conflict-pin-home');
	const base = createNewUserState();
	const storage = memoryStorage();
	let server = structuredClone(base);
	server.preferences.maxTime = 60;
	server.preferences.allergies = 'peanuts';
	let currentEtag = 'etag-2';
	let putCount = 0;

	let pendingGet: ReturnType<
		typeof deferred<{
			state: AppState;
			etag: string;
			userId: string;
			householdId: string;
		}>
	> | null = null;

	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => {
			if (pendingGet) return pendingGet.promise;
			return {
				state: structuredClone(server),
				etag: currentEtag,
				userId: user.id,
				householdId: user.householdId
			};
		},
		put: async (state: AppState, etag: string) => {
			if (etag !== currentEtag) {
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
			putCount += 1;
			server = requireValidState(state);
			currentEtag = 'etag-3';
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	const tab1 = harness({ user, storage, writerId: 'tab-review-1', now: () => clock, transport });
	const tab2 = harness({ user, storage, writerId: 'tab-sibling-2', now: () => clock, transport });
	tab1.controller.initialize(user, base, 'etag-1');
	tab2.controller.initialize(user, base, 'etag-1');

	// Tab 1 stages a maxTime edit and previews the conflict against server etag-2.
	const edit1 = structuredClone(base);
	edit1.preferences.maxTime = 20;
	tab1.state = edit1;
	tab1.controller.stage(edit1);
	await tab1.controller.sync();
	assert.equal(putCount, 0);
	assert.deepEqual(tab1.statuses.at(-1)?.conflicts, [
		{ path: 'kitchen.preferences.maxTime', local: 20, remote: 60 }
	]);

	// Case 1: Tab 2 stages a conflicting allergy edit before Tab 1 clicks "Use my values".
	clock += 50;
	const edit2 = structuredClone(base);
	edit2.preferences.allergies = 'sesame';
	tab2.state = edit2;
	tab2.controller.stage(edit2);

	await tab1.controller.sync('local');
	assert.equal(putCount, 0, 'sync(local) must halt without PUT when sibling slot changed');
	assert.equal(tab1.statuses.at(-1)?.pending, true);
	assert.deepEqual(
		tab1.statuses
			.at(-1)
			?.conflicts.map((item) => item.path)
			.sort(),
		['kitchen.preferences.allergies', 'kitchen.preferences.maxTime']
	);

	// Case 2: Tab 2 updates its conflicting allergy edit while Tab 1's resolution GET is in flight.
	currentEtag = 'etag-2b';
	pendingGet = deferred();
	const inFlightSync = tab1.controller.sync('local');
	await Promise.resolve();
	clock += 50;
	const edit2Updated = structuredClone(edit2);
	edit2Updated.preferences.allergies = 'soy';
	tab2.state = edit2Updated;
	tab2.controller.stage(edit2Updated);

	pendingGet.resolve({
		state: structuredClone(server),
		etag: currentEtag,
		userId: user.id,
		householdId: user.householdId
	});
	pendingGet = null;
	await inFlightSync;
	assert.equal(putCount, 0, 'sync(local) must halt when sibling stages while GET is in flight');
	assert.equal(
		tab1.statuses.at(-1)?.conflicts.find((c) => c.path === 'kitchen.preferences.allergies')?.local,
		'soy'
	);

	// Reviewing the refreshed conflict list and confirming now commits cleanly.
	await tab1.controller.sync('local');
	assert.equal(putCount, 1);
	assert.equal(server.preferences.maxTime, 20);
	assert.equal(server.preferences.allergies, 'soy');
	assert.equal(tab1.statuses.at(-1)?.pending, false);
});

test('prepare, failLoad, and clearContext keep ready false until baseline confirmation', () => {
	const user = makeUser();
	const staleGuest = createInitialState();
	staleGuest.pantry.push({
		id: 'stale-item',
		name: 'leftover kale',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce'
	});
	const sync = harness({ user, initial: staleGuest });
	assert.equal(sync.controller.prepare(user), true);
	assert.deepEqual(sync.state, createUnhydratedState());
	assert.equal(sync.state.recipes.length, 0);
	assert.equal(sync.controller.canEdit(), false);
	assert.equal(sync.controller.hasConfirmedBaseline(), false);
	assert.deepEqual(sync.statuses.at(-1), {
		ready: false,
		pending: false,
		syncing: true,
		conflicts: [],
		reviewedEtag: null,
		error: ''
	});

		const storage = memoryStorage();
		const initialTab = harness({ user, storage, now: () => clock });
		initialTab.controller.initialize(user, s0, 'etag-0');
		let expectedLocal = mutateReloadMealsAndShopping(s0, s0, rng);
		initialTab.state = expectedLocal;
		initialTab.controller.stage(expectedLocal);
		initialTab.controller.releaseLease();

		const reloadCount = 4 + Math.floor(rng() * 4);
		for (let r = 0; r < reloadCount; r += 1) {
			clock += 25;
			const session = harness({ user, storage, now: () => clock });
			assert.equal(session.controller.restore(user), true);
			assert.equal(sameIdSet(session.state.meals, expectedLocal.meals), true);
			assert.equal(sameIdSet(session.state.shopping, expectedLocal.shopping), true);
			expectedLocal = mutateReloadMealsAndShopping(session.state, s0, rng);
			session.state = expectedLocal;
			session.controller.stage(expectedLocal);

			const activeKeys = [...storage.values.keys()].filter((key) =>
				key.startsWith('flavorithm-pending-journal:')
			);
			const revertedAll =
				sameIdSet(expectedLocal.recipes, s0.recipes) &&
				sameIdSet(expectedLocal.meals, s0.meals) &&
				sameIdSet(expectedLocal.shopping, s0.shopping) &&
				jsonEqual(expectedLocal.pantry, s0.pantry) &&
				jsonEqual(expectedLocal.preferences, s0.preferences);
			assert.equal(
				activeKeys.length,
				revertedAll ? 0 : 1,
				`seed ${seed} reload ${r}: expected compacted journal slot count`
			);
			session.controller.releaseLease();
		}

		const remote = mutateReloadMealsAndShopping(s0, s0, rng);
		const expectedPreview = mergeKitchenStates(s0, expectedLocal, remote);
		const choice: 'local' | 'remote' = seed % 2 === 0 ? 'local' : 'remote';
		const expectedResolved = mergeKitchenStates(s0, expectedLocal, remote, choice);

		let server = structuredClone(remote);
		let serverEtag = 'etag-remote';
		const finalTab = harness({
			user,
			storage,
			now: () => clock,
			transport: () => ({
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => ({
					state: structuredClone(server),
					etag: serverEtag,
					userId: user.id,
					householdId: user.householdId
				}),
				put: async (state, etag) => {
					if (etag !== serverEtag) {
						throw Object.assign(new Error('Precondition Failed'), { status: 412 });
					}
					server = requireValidState(state);
					serverEtag = 'etag-final';
					return { state: structuredClone(server), etag: serverEtag };
				}
			})
		});
		assert.equal(finalTab.controller.restore(user), true);
		if (!finalTab.controller.snapshot()) {
			assert.equal(expectedPreview.conflicts.length, 0);
			continue;
		}
		await finalTab.controller.sync();
		if (expectedPreview.conflicts.length > 0) {
			const sortPaths = (items: Array<{ path: string }>) => items.map((item) => item.path).sort();
			assert.deepEqual(
				sortPaths(finalTab.statuses.at(-1)?.conflicts ?? []),
				sortPaths(expectedPreview.conflicts),
				`seed ${seed}: compacted reload chain conflict paths diverged`
			);
			await finalTab.controller.sync(choice);
			assert.equal(sameIdSet(server.recipes, expectedResolved.state.recipes), true);
			assert.equal(sameIdSet(server.meals, expectedResolved.state.meals), true);
			assert.equal(sameIdSet(server.shopping, expectedResolved.state.shopping), true);
		} else {
			assert.equal(sameIdSet(server.recipes, expectedPreview.state.recipes), true);
			assert.equal(sameIdSet(server.meals, expectedPreview.state.meals), true);
			assert.equal(sameIdSet(server.shopping, expectedPreview.state.shopping), true);
		}
		const serverRecipeIds = new Set(server.recipes.map((recipe: Recipe) => recipe.id));
		for (const meal of server.meals) {
			assert.ok(serverRecipeIds.has(meal.recipeId));
		}
	}
});

test('sync("remote") with an unchanged #158 ETag records acknowledged journal refs so woken peers do not resurrect rejected edits', async () => {
	const user = makeUser('ack-u', 'ack-h');
	const storage = memoryStorage();
	let clock = 1_000;

	const s0 = createNewUserState();
	s0.pantry = [
		{ id: 'olive-oil', name: 'olive oil', quantity: 2, unit: 'cup', category: 'Pantry' }
	];

	const serverState = structuredClone(s0);
	serverState.pantry[0].unit = 'liter';
	let serverEtag = 'etag-server-v2';

	// 1. Tab A initialized at s0 ('etag-v1', unit = 'cup') and staged unit = 'quart' while offline.
	let gets = 0;
	let puts = 0;
	const tabA = harness({
		user,
		storage,
		now: () => clock,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				gets += 1;
				return {
					state: structuredClone(serverState),
					etag: serverEtag,
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async (state, etag) => {
				puts += 1;
				assert.equal(etag, serverEtag);
				const validated = requireValidState(state);
				// #158 behavior: idempotent PUT keeps serverEtag unchanged when state matches serverState
				if (!jsonEqual(validated, serverState)) {
					serverEtag = 'etag-server-v3';
				}
				return { state: structuredClone(validated), etag: serverEtag };
			}
		})
	});
	tabA.controller.initialize(user, s0, 'etag-v1');
	const tabALocal = structuredClone(s0);
	tabALocal.pantry[0].unit = 'quart';
	tabA.state = tabALocal;
	tabA.controller.stage(tabALocal);

	// 2. Tab B opens online against serverState ('etag-server-v2', unit = 'liter'), stages unit = 'bottle'
	// (recording ownDurable.baselineEtag === 'etag-server-v2'), and goes to sleep.
	clock += 50;
	const tabB = harness({ user, storage, now: () => clock });
	tabB.controller.initialize(user, serverState, serverEtag);
	const tabBLocal = structuredClone(serverState);
	tabBLocal.pantry[0].unit = 'bottle';
	tabB.state = tabBLocal;
	tabB.controller.stage(tabBLocal);

	// 3. Tab A reconnects, detects conflict against serverState ('etag-server-v2'), and resolves with 'remote'.
	// Because uploaded state equals serverState, #158 PUT returns unchanged 'etag-server-v2'.
	clock += 50;
	await tabA.controller.sync();
	assert.equal(gets, 1);
	assert.equal(puts, 0);
	assert.ok((tabA.statuses.at(-1)?.conflicts.length ?? 0) >= 1);

	clock += 50;
	await tabA.controller.sync('remote', 'etag-server-v2');
	assert.equal(gets, 1);
	assert.equal(puts, 1);
	assert.equal(serverEtag, 'etag-server-v2');
	assert.equal(tabA.controller.snapshot(), null);

	// Tab B wakes up after its slot was retired by Tab A's 'remote' resolution even though ETag stayed 'etag-server-v2',
	// and staging a fresh disjoint edit does not resurrect the rejected 'bottle' unit.
	clock += 50;
	tabB.controller.refreshLease();
	assert.equal(tabB.controller.snapshot(), null);
	const tabBNext = structuredClone(serverState);
	tabBNext.shopping.push({
		id: 'basil',
		name: 'basil',
		quantity: 1,
		unit: 'bunch',
		checked: false
	});
	tabB.state = tabBNext;
	tabB.controller.stage(tabBNext);
	assert.equal(tabB.controller.snapshot()?.local.pantry[0]?.unit, 'liter');
});

test('unconfirmed sessions enter empty read-only mode, reject stage mutations with zero journal records, keep load error active, and hydrate cleanly on retry', async () => {
	const user = makeUser('user-join', 'shared-home');
	const priorHouseholdState = createNewUserState();
	priorHouseholdState.pantry.push({
		id: 'old-home-item',
		name: 'saffron',
		quantity: 1,
		unit: 'pinch',
		category: 'Spices'
	});

	sync.controller.initialize(user, base, 'etag-1');
	const edited = structuredClone(base);
	edited.shopping.push({
		id: 'garlic-1',
		name: 'garlic',
		quantity: 3,
		unit: 'clove',
		checked: false
	});
	sync.controller.stage(edited);

	const pass1 = sync.controller.sync();
	await Promise.resolve();
	// A reconnect/retry sync() arrives while pass1 is still in flight.
	const pass2 = sync.controller.sync();

	firstAttempt.reject(new Error('Temporary network interruption'));
	await pass1;
	await pass2;

	assert.equal(getCalls, 0);
	assert.equal(putCalls, 2);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
});

test('staging a new edit and awaiting sync() during an in-flight PUT flushes the follow-up optimistic save before resolving (#77)', async () => {
	const user = makeUser('q-flush-u', 'q-flush-h');
	const base = createNewUserState();
	const put1Gate = deferred<{ state: AppState; etag: string }>();
	let getCalls = 0;
	const putPayloads: Array<{ etag: string; shopIds: string[] }> = [];

	const storage = memoryStorage();
	let server = structuredClone(remoteHouseholdState);
	let putCalls = 0;
	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: 'shared-v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (next) => {
				putCalls += 1;
				server = structuredClone(next);
				return { state: structuredClone(server), etag: 'shared-v2' };
			}
		})
	});

	sync.controller.prepare(user);
	assert.equal(sync.state.pantry.length, 0);
	assert.equal(sync.state.recipes.length, 0);
	assert.equal(sync.controller.canEdit(), false);
	assert.equal(sync.controller.hasConfirmedBaseline(), false);
	sync.controller.failLoad('503 Service Unavailable');
	assert.equal(sync.statuses.at(-1)?.ready, false);
	assert.equal(sync.statuses.at(-1)?.error, '503 Service Unavailable');

	const rejectedEdit = structuredClone(sync.state);
	rejectedEdit.shopping.push({
		id: 'new-milk',
		name: 'oat milk',
		quantity: 1,
		unit: 'carton',
		checked: false
	});
	rejectedEdit.preferences.maxTime = 25;
	sync.state = rejectedEdit;
	sync.controller.stage(rejectedEdit);

	const journalKeys = [...storage.values.keys()].filter((key) =>
		key.startsWith(
			`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:`
		)
	);
	assert.equal(journalKeys.length, 0);
	assert.equal(sync.controller.snapshot(), null);
	assert.deepEqual(sync.state, createUnhydratedState());
	assert.equal(sync.statuses.at(-1)?.ready, false);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '503 Service Unavailable');

	await sync.controller.sync();
	assert.equal(putCalls, 0);
	assert.equal(sync.statuses.at(-1)?.ready, true);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');
	assert.equal(sync.controller.canEdit(), true);
	assert.equal(sync.controller.hasConfirmedBaseline(), true);
	assert.deepEqual(
		sync.state.pantry.map((item) => item.id),
		['shared-beans']
	);
	assert.equal(sync.state.preferences.allergies, 'shellfish');
	assert.equal(sync.state.preferences.maxTime, remoteHouseholdState.preferences.maxTime);
});

test('explicit conflict choice queued during an in-flight sync preserves prefer and resolves cleanly', async () => {
	const user = makeUser('q-prefer-u', 'q-prefer-h');
	const s0 = createNewUserState();
	s0.pantry = [{ id: 'rice', name: 'rice', quantity: 2, unit: 'cup', category: 'Pantry' }];
	const remote = structuredClone(s0);
	remote.pantry[0].quantity = 6;
	const local = structuredClone(s0);
	local.pantry[0].quantity = 1;

	const getGate = deferred<{
		state: AppState;
		etag: string;
		userId: string;
		householdId: string;
	}>();
	let getCalls = 0;
	let putCalls = 0;

	const sync = harness({
		user,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				getCalls += 1;
				return getGate.promise;
			},
			put: async (state, etag) => {
				putCalls += 1;
				if (etag !== 'etag-remote') {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				const validated = requireValidState(state);
				return { state: structuredClone(validated), etag: 'etag-resolved' };
			}
		})
	});

	signupTab.controller.prepare(user, { newAccountBaseline: createNewUserState() });
	assert.equal(signupTab.controller.canEdit(), true);
	assert.equal(signupTab.controller.hasConfirmedBaseline(), false);
	signupTab.state = guestKitchen;
	signupTab.controller.stage(guestKitchen);
	signupTab.controller.failLoad('Could not load your kitchen.');

	const pass1 = sync.controller.sync();
	await Promise.resolve();
	await Promise.resolve();
	// User queues an explicit 'local' resolution pinned to 'etag-remote' while pass1 is still finishing GET.
	const queuedChoice = sync.controller.sync('local', 'etag-remote');

	getGate.resolve({
		state: structuredClone(remote),
		etag: 'etag-remote',
		userId: user.id,
		householdId: user.householdId
	});
	await pass1;
	await queuedChoice;

	// Pass 1 ran 1 failed optimistic PUT ('etag-0') + 1 GET ('etag-remote', populating reviewedState);
	// Pass 2 reused reviewedState ('etag-remote') for 0 additional GETs + 1 PUT ('etag-remote').
	assert.equal(getCalls, 1);
	assert.equal(putCalls, 2);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.state.pantry[0]?.quantity, 1);
});

test('stale cached baseline older than a peer journal record ETag falls back to GET before PUT', async () => {
	const user = makeUser('peer-etag-u', 'peer-etag-h');
	const storage = memoryStorage();
	let clock = 1_000;

	const s0 = createNewUserState();
	const s1 = structuredClone(s0);
	s1.pantry = [{ id: 'salt', name: 'kosher salt', quantity: 1, unit: 'box', category: 'Pantry' }];
	const s2 = structuredClone(s1);
	s2.shopping = [{ id: 'lemons', name: 'lemons', quantity: 4, unit: 'piece', checked: false }];

	let gets = 0;
	let puts = 0;
	const tabA = harness({
		user,
		storage,
		now: () => clock,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				gets += 1;
				return {
					state: structuredClone(s1),
					etag: 'etag-2',
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async (state, etag) => {
				puts += 1;
				assert.equal(etag, 'etag-2');
				const validated = requireValidState(state);
				return { state: structuredClone(validated), etag: 'etag-3' };
			}
		})
	});

	tabA.controller.initialize(user, s0, 'etag-1');

	// Peer Tab B loads newer confirmed state ('etag-2') and stages s2, then confirmed storage entry is evicted.
	clock = 2_000;
	const tabB = harness({ user, storage, now: () => clock });
	tabB.controller.initialize(user, s1, 'etag-2');
	tabB.controller.stage(s2);
	storage.removeItem(
		`flavorithm-confirmed:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}`
	);

	// Tab A still holds cached baseline at 'etag-1' (updatedAt: 1000), while Tab B's journal record has etag 'etag-2' (updatedAt: 2000).
	clock = 2_100;
	await tabA.controller.sync();

	assert.equal(gets, 1);
	assert.equal(puts, 1);
	assert.equal(tabA.controller.snapshot(), null);
	assert.equal(tabA.state.shopping[0]?.id, 'lemons');
});

test('continuous in-flight stage() and sync() bursts remain bounded by MAX_SYNC_CONTINUATIONS (#129)', async () => {
	const user = makeUser('burst-u', 'burst-h');
	const base = createNewUserState();
	let putCalls = 0;
	let getCalls = 0;
	const pendingSyncPromises: Array<Promise<void>> = [];

	assert.equal(
		sync.controller.prepare(proxyUser, { newAccountBaseline: createNewUserState() }),
		true
	);
	const localEdit = createNewUserState();
	localEdit.preferences.maxTime = 15;
	localEdit.shopping.push({
		id: 'cardamom',
		name: 'cardamom pods',
		quantity: 1,
		unit: 'piece',
		checked: false
	});
	sync.state = firstEdit;
	sync.controller.stage(firstEdit);

	await sync.controller.sync();
	await Promise.all(pendingSyncPromises);

	// 1 initial PUT + MAX_SYNC_CONTINUATIONS (3) follow-up PUTs = 4 PUTs total, 0 GETs, no infinite loop.
	assert.equal(getCalls, 0);
	assert.equal(putCalls, 4);
	assert.equal(sync.statuses.at(-1)?.pending, true);
	assert.match(sync.statuses.at(-1)?.error || '', /updating rapidly/i);
});

test('optimistic conditional saves chain in-flight reverts with 0 GETs and retire unconfirmed GET reverts cleanly (#150)', async () => {
	// 1. In-flight revert during a 0-GET optimistic PUT rebases onto the saved ETag and sends 1 follow-up optimistic PUT (0 GETs total).
	const user = makeUser('opt-revert-u', 'opt-revert-h');
	const base = createNewUserState();
	base.shopping.push({
		id: 'olive-oil',
		name: 'olive oil',
		quantity: 1,
		unit: 'bottle',
		checked: false
	});
	const edited = structuredClone(base);
	edited.shopping[0].checked = true;

	const firstPut = deferred<{ state: AppState; etag: string }>();
	const secondPut = deferred<void>();
	let server = structuredClone(base);
	let getCalls = 0;
	const putEtags: string[] = [];

	const sync = harness({
		user,
		reactiveStage: true,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				getCalls += 1;
				throw new Error('Unexpected GET during uncontended optimistic revert');
			},
			put: async (state, etag) => {
				putEtags.push(etag);
				server = requireValidState(state);
				if (putEtags.length === 1) return firstPut.promise;
				secondPut.resolve();
				return { state: structuredClone(server), etag: 'etag-3' };
			}
		})
	});

	sync.controller.initialize(user, base, 'etag-1');
	await Promise.resolve();
	sync.state = edited;
	sync.controller.stage(edited);

	const pass1 = sync.controller.sync();
	for (let tick = 0; tick < 10 && putEtags.length < 1; tick += 1) {
		await Promise.resolve();
	}
	assert.deepEqual(putEtags, ['etag-1']);

	// Revert back to base while the optimistic PUT is still in flight.
	sync.state = base;
	sync.controller.stage(base);

	firstPut.resolve({ state: structuredClone(edited), etag: 'etag-2' });
	await pass1;
	await secondPut.promise;
	for (let attempt = 0; attempt < 20 && sync.controller.snapshot(); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}

	assert.equal(getCalls, 0);
	assert.deepEqual(putEtags, ['etag-1', 'etag-2']);
	assert.equal(server.shopping[0]?.checked, false);
	assert.equal(sync.state.shopping[0]?.checked, false);
	assert.equal(sync.controller.snapshot(), null);
	assert.equal(sync.statuses.at(-1)?.pending, false);
	assert.equal(sync.statuses.at(-1)?.error, '');

	// 2. Unconfirmed null-ETag journal falls back to GET; reverting in flight before GET fails retires own with 0 PUTs.
	const unconfirmedUser = makeUser('unconfirmed-revert-u', 'unconfirmed-revert-h');
	const unconfirmedBase = createNewUserState();
	const unconfirmedEdited = structuredClone(unconfirmedBase);
	unconfirmedEdited.preferences.maxTime = 20;
	const failingGet = deferred<{
		state: AppState;
		etag: string;
		userId: string;
		householdId: string;
	}>();
	let unconfirmedPuts = 0;
	const unconfirmedSync = harness({
		user: unconfirmedUser,
		transport: () => ({
			identity: { userId: unconfirmedUser.id, householdId: unconfirmedUser.householdId },
			get: () => failingGet.promise,
			put: async (state) => {
				unconfirmedPuts += 1;
				return { state, etag: 'unused' };
			}
		})
	});
	unconfirmedSync.controller.prepare(unconfirmedUser);
	unconfirmedSync.controller.failLoad('Offline');
	unconfirmedSync.state = unconfirmedEdited;
	unconfirmedSync.controller.stage(unconfirmedEdited);
	const inFlightUnconfirmed = unconfirmedSync.controller.sync();
	await Promise.resolve();
	unconfirmedSync.state = unconfirmedBase;
	unconfirmedSync.controller.stage(unconfirmedBase);
	failingGet.reject(new Error('Still offline'));
	await inFlightUnconfirmed;
	assert.equal(unconfirmedPuts, 0);
	assert.equal(unconfirmedSync.controller.snapshot(), null);
	assert.equal(unconfirmedSync.statuses.at(-1)?.pending, false);
});

test('property: multi-tab handoffs, partial creations, offline reverts, wakes, ETag advances, and concurrent conflict reviews across 200 seeds', async () => {
	const starter = createInitialState();
	for (let seed = 1; seed <= 200; seed += 1) {
		const rng = createReloadRng(seed * 6_113 + 7);
		let clock = 20_000;
		const user = makeUser(`mt-u-${seed}`, `mt-h-${seed}`);
		const s0 = createNewUserState();
		s0.recipes = [0, 1].map((idx) => ({
			...structuredClone(starter.recipes[idx]),
			id: `mt-r-${idx}`,
			saved: true,
			sampleSaved: false
		}));
		s0.pantry = [{ id: 'mt-p-0', name: 'Flour', quantity: 10, unit: 'cup', category: 'Pantry' }];
		delete s0.preferences.ratings;
		delete s0.preferences.reasoning;

		const storage = memoryStorage();
		let server = structuredClone(s0);
		let currentEtag = 'etag-1';
		let puts = 0;

		const transport = () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(server),
				etag: currentEtag,
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state: AppState, etag: string) => {
				if (etag !== currentEtag) {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				puts += 1;
				server = requireValidState(state);
				currentEtag = `etag-${puts + 2}`;
				return { state: structuredClone(server), etag: currentEtag };
			}
		});

		const scenario = seed % 4;
		if (scenario === 0) {
			// Cross-timestamp handoff + partial creation across two live tabs, then peer meal deletion.
			const tab1 = harness({
				user,
				storage,
				writerId: 'a-tab-1',
				now: () => clock,
				leaseTtlMs: 30_000,
				transport
			});
			tab1.controller.initialize(user, s0, 'etag-1');
			const s1 = structuredClone(s0);
			s1.shopping.push({ id: 'sh-1', name: 'Salt', quantity: 1, unit: 'box', checked: false });
			tab1.state = s1;
			tab1.controller.stage(s1);

			clock += 100;
			const tab2 = harness({
				user,
				storage,
				writerId: 'z-tab-2',
				now: () => clock,
				leaseTtlMs: 30_000,
				transport
			});
			assert.equal(tab2.controller.restore(user), true);
			const s2 = structuredClone(tab2.state);
			s2.recipes.push({
				...structuredClone(starter.recipes[2 % starter.recipes.length]),
				id: `new-r-${seed}`,
				title: `Created ${seed}`,
				servings: 2,
				time: 20
			});
			s2.meals.push({
				id: `new-m-${seed}`,
				date: '2026-11-12',
				slot: 'Dinner',
				recipeId: 'mt-r-0',
				servings: 2
			});
			s2.pantry[0].quantity = 7;
			s2.preferences.ratings = { [`new-r-${seed}`]: 4 };
			s2.preferences.reasoning = { effort: 'medium', enabled: true };
			tab2.state = s2;
			tab2.controller.stage(s2);
			if (rng() < 0.5) tab2.controller.releaseLease();

			clock += 100;
			tab1.controller.initialize(user, s0, 'etag-1');
			const s3 = structuredClone(tab1.state);
			s3.meals = s3.meals.filter((m) => m.id !== `new-m-${seed}`);
			s3.recipes.find((r) => r.id === `new-r-${seed}`)!.servings = 4;
			s3.pantry[0].quantity = 5;
			s3.preferences.ratings = { ...(s3.preferences.ratings ?? {}), 'mt-r-0': 5 };
			s3.preferences.reasoning = { ...(s3.preferences.reasoning ?? {}), budgetTokens: 1024 };
			tab1.state = s3;
			tab1.controller.stage(s3);

			await tab1.controller.sync();
			assert.equal(tab1.statuses.at(-1)?.conflicts.length, 0, `seed ${seed}: unexpected conflict`);
			assert.equal(
				server.meals.some((m) => m.id === `new-m-${seed}`),
				false
			);
			assert.equal(server.recipes.find((r) => r.id === `new-r-${seed}`)?.servings, 4);
			assert.equal(server.pantry[0].quantity, 5);
			assert.deepEqual(server.preferences.ratings, { [`new-r-${seed}`]: 4, 'mt-r-0': 5 });
		} else if (scenario === 1) {
			// Offline revert + sleeping tab wake via refreshLease keeps pending false and re-stages nothing.
			const tab1 = harness({
				user,
				storage,
				writerId: 'sleep-1',
				now: () => clock,
				leaseTtlMs: 10_000,
				transport
			});
			tab1.controller.initialize(user, s0, 'etag-1');
			const edited = mutateReloadMealsAndShopping(s0, s0, rng);
			tab1.state = edited;
			tab1.controller.stage(edited);

			clock += 20_000;
			const tab2 = harness({
				user,
				storage,
				writerId: 'revert-2',
				now: () => clock,
				leaseTtlMs: 10_000,
				transport
			});
			tab2.controller.restore(user);
			tab2.state = structuredClone(s0);
			tab2.controller.stage(structuredClone(s0));
			tab2.controller.releaseLease();

			clock += 50;
			tab1.controller.refreshLease();
			assert.equal(tab1.statuses.at(-1)?.pending, false, `seed ${seed}: pending must stay false`);
			assert.equal(tab1.controller.snapshot(), null);
		} else if (scenario === 2) {
			// Evicted slot + sibling initialize with newer server ETag retains unsynced ownDurable edits.
			const tab1 = harness({
				user,
				storage,
				writerId: 'evict-1',
				now: () => clock,
				leaseTtlMs: 10_000,
				transport
			});
			tab1.controller.initialize(user, s0, 'etag-1');
			const edited = structuredClone(s0);
			edited.shopping.push({
				id: `keep-${seed}`,
				name: 'Keep',
				quantity: 2,
				unit: 'cup',
				checked: false
			});
			tab1.state = edited;
			tab1.controller.stage(edited);

			clock += 20_000;
			storage.removeItem(
				`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:evict-1`
			);
			const serverAdvanced = structuredClone(s0);
			serverAdvanced.preferences.maxTime = 35;
			server = structuredClone(serverAdvanced);
			currentEtag = 'etag-2';

			const tab2 = harness({
				user,
				storage,
				writerId: 'init-2',
				now: () => clock,
				leaseTtlMs: 10_000,
				transport
			});
			tab2.controller.initialize(user, serverAdvanced, 'etag-2');

			clock += 50;
			tab1.controller.refreshLease();
			assert.equal(tab1.statuses.at(-1)?.pending, true, `seed ${seed}: evicted edit dropped`);
			await tab1.controller.sync();
			assert.equal(
				server.shopping.some((item) => item.id === `keep-${seed}`),
				true
			);
			assert.equal(server.preferences.maxTime, 35);
		} else {
			// Concurrent conflict review: sibling stages conflicting edit after preview -> sync(choice) halts, then succeeds.
			const remoteConflict = structuredClone(s0);
			remoteConflict.preferences.maxTime = 55;
			remoteConflict.preferences.allergies = 'soy';
			server = structuredClone(remoteConflict);
			currentEtag = 'etag-2';

			const tab1 = harness({ user, storage, writerId: 'rev-1', now: () => clock, transport });
			const tab2 = harness({ user, storage, writerId: 'rev-2', now: () => clock, transport });
			tab1.controller.initialize(user, s0, 'etag-1');
			tab2.controller.initialize(user, s0, 'etag-1');

			const edit1 = structuredClone(s0);
			edit1.preferences.maxTime = 25;
			tab1.state = edit1;
			tab1.controller.stage(edit1);
			await tab1.controller.sync();
			assert.equal(puts, 0);
			assert.equal(tab1.statuses.at(-1)?.conflicts.length, 1);

			clock += 20;
			const edit2 = structuredClone(s0);
			edit2.preferences.allergies = 'sesame';
			tab2.state = edit2;
			tab2.controller.stage(edit2);

			const choice: 'local' | 'remote' = rng() < 0.5 ? 'local' : 'remote';
			await tab1.controller.sync(choice);
			assert.equal(puts, 0, `seed ${seed}: unreviewed sibling conflict was overwritten`);
			assert.equal(tab1.statuses.at(-1)?.conflicts.length, 2);

			await tab1.controller.sync(choice);
			assert.equal(puts, 1);
			assert.equal(server.preferences.maxTime, choice === 'local' ? 25 : 55);
			assert.equal(server.preferences.allergies, choice === 'local' ? 'sesame' : 'soy');
		}
	}
});

test('in-flight revert during reviewedWriters conflict resolution retires folded lineage and refreshes remaining sibling conflicts', async () => {
	let clock = 10_000;
	const user = makeUser('reconcile-revert-u', 'reconcile-revert-h');
	const storage = memoryStorage();
	const base = createNewUserState();

	const remoteConflict = structuredClone(base);
	remoteConflict.preferences.maxTime = 60;
	remoteConflict.preferences.allergies = 'soy';
	let server = structuredClone(remoteConflict);
	let currentEtag = 'etag-2';
	let putCount = 0;
	let pendingGet: ReturnType<
		typeof deferred<{ state: AppState; etag: string; userId: string; householdId: string }>
	> | null = null;

	const transport = () => ({
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => {
			if (pendingGet) return pendingGet.promise;
			return {
				state: structuredClone(server),
				etag: currentEtag,
				userId: user.id,
				householdId: user.householdId
			};
		},
		put: async (state: AppState, etag: string) => {
			if (etag !== currentEtag) {
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
			putCount += 1;
			server = requireValidState(state);
			currentEtag = `etag-${putCount + 3}`;
			return { state: structuredClone(server), etag: currentEtag };
		}
	});

	const tab2 = harness({ user, storage, writerId: 'writer-2', now: () => clock, transport });
	tab2.controller.initialize(user, base, 'etag-1');

	// Ancestor writer stages an offline edit and releases its lease so tab1 folds it.
	const ancestor = harness({
		user,
		storage,
		writerId: 'writer-anc',
		now: () => clock,
		transport
	});
	ancestor.controller.initialize(user, base, 'etag-1');
	const ancEdit = structuredClone(base);
	ancEdit.shopping.push({
		id: 'oats',
		name: 'rolled oats',
		quantity: 2,
		unit: 'cup',
		checked: false
	});
	ancestor.state = ancEdit;
	ancestor.controller.stage(ancEdit);
	ancestor.controller.releaseLease();

	clock += 50;
	const tab1 = harness({ user, storage, writerId: 'writer-1', now: () => clock, transport });
	assert.equal(tab1.controller.restore(user), true);
	const edit1 = structuredClone(ancEdit);
	edit1.preferences.maxTime = 25;
	tab1.state = edit1;
	tab1.controller.stage(edit1);

	clock += 50;
	const edit2 = structuredClone(base);
	edit2.preferences.allergies = 'sesame';
	tab2.state = edit2;
	tab2.controller.stage(edit2);

	// Preview conflicts across both writers (reviewedWriters pins writer-1 + writer-2).
	await tab1.controller.sync();
	assert.equal(putCount, 0);
	assert.equal(tab1.statuses.at(-1)?.conflicts.length, 2);

	// Start sync('local') with GET held in flight, then revert writer-1 (including folded ancestor) back to base.
	currentEtag = 'etag-2b';
	pendingGet = deferred();
	const inFlightChoice = tab1.controller.sync('local');
	await Promise.resolve();
	clock += 10;
	tab1.state = structuredClone(base);
	tab1.controller.stage(structuredClone(base));

	pendingGet.resolve({
		state: structuredClone(server),
		etag: currentEtag,
		userId: user.id,
		householdId: user.householdId
	});
	pendingGet = null;
	await inFlightChoice;

	assert.equal(putCount, 0, 'in-flight revert during sync(local) must halt before PUT');
	assert.deepEqual(tab1.statuses.at(-1)?.conflicts, [
		{
			path: 'kitchen.preferences.allergies',
			local: 'sesame',
			remote: 'soy'
		}
	]);

	// Waking ancestor or tab1 never resurrects folded/reverted edits, and resolving the refreshed conflict saves cleanly.
	clock += 60_000;
	ancestor.controller.refreshLease();
	tab1.controller.refreshLease();
	await tab1.controller.sync('local');
	assert.equal(putCount, 1);
	assert.equal(server.preferences.maxTime, 60);
	assert.equal(server.preferences.allergies, 'sesame');
	assert.equal(server.shopping.length, 0);
});

test('markBackedUp tracks current unsynced edits per household and invalidates after newer edits', () => {
	const storage = memoryStorage();
	const userHomeA = makeUser('chef-backup', 'home-a');
	const userHomeB = makeUser('chef-backup', 'home-b');
	const initial = createNewUserState();
	const tab = harness({
		user: userHomeA,
		storage,
		writerId: 'writer-backup',
		transport: () => transportFor(userHomeA, initial, 'v1')
	});

	tab.controller.initialize(userHomeA, initial, 'v1');
	assert.equal(tab.controller.hasMatchingBackup(), false);
	assert.equal(tab.controller.markBackedUp(), false);

	const editedOnce = createNewUserState();
	editedOnce.pantry.push({
		id: 'p-lemons',
		name: 'Lemons',
		quantity: 3,
		unit: 'each',
		category: 'Produce'
	});
	tab.controller.stage(editedOnce);
	assert.ok(tab.controller.snapshot());
	assert.equal(tab.controller.hasMatchingBackup(), false);

	assert.equal(tab.controller.markBackedUp(), true);
	assert.equal(tab.controller.hasMatchingBackup(), true);

	// Newer edits after exporting a backup must invalidate the backup match.
	const editedTwice = structuredClone(editedOnce);
	editedTwice.pantry.push({
		id: 'p-garlic',
		name: 'Garlic',
		quantity: 1,
		unit: 'head',
		category: 'Produce'
	});
	tab.controller.stage(editedTwice);
	assert.equal(tab.controller.hasMatchingBackup(), false);

	// Re-exporting marks the updated snapshot, but another household for the same user does not inherit it.
	assert.equal(tab.controller.markBackedUp(), true);
	assert.equal(tab.controller.hasMatchingBackup(), true);
	tab.user = userHomeB;
	tab.controller.initialize(userHomeB, initial, 'v1');
	tab.controller.stage(editedTwice);
	assert.equal(tab.controller.hasMatchingBackup(), false);
});

test('discardPending removes pending and quarantined entries only for the departing household while preserving other households and guest storage', () => {
	const storage = memoryStorage();
	const departing = makeUser('chef-1', 'home-departing');
	const otherHousehold = makeUser('chef-1', 'home-staying');
	const otherUser = makeUser('chef-2', 'home-departing');
	const base = createNewUserState();

	// Seed guest kitchen and other households' pending journals in shared storage.
	storage.setItem('flavorithm-guest-kitchen', JSON.stringify(createInitialState()));
	storage.setItem('flavorithm-started', 'yes');
	storage.setItem('flavorithm-quarantined-legacy-kitchen', '{"pantry":[]}');

	const otherHouseholdTab = harness({
		user: otherHousehold,
		storage,
		writerId: 'writer-other-home',
		transport: () => transportFor(otherHousehold, base, 'v1')
	});
	otherHouseholdTab.controller.initialize(otherHousehold, base, 'v1');
	const otherHomeEdit = createNewUserState();
	otherHomeEdit.pantry.push({
		id: 'stay-olive-oil',
		name: 'Olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	otherHouseholdTab.controller.stage(otherHomeEdit);

	const otherUserTab = harness({
		user: otherUser,
		storage,
		writerId: 'writer-other-user',
		transport: () => transportFor(otherUser, base, 'v1')
	});
	otherUserTab.controller.initialize(otherUser, base, 'v1');
	const otherUserEdit = createNewUserState();
	otherUserEdit.pantry.push({
		id: 'user2-rice',
		name: 'Rice',
		quantity: 2,
		unit: 'kg',
		category: 'Grains'
	});
	otherUserTab.controller.stage(otherUserEdit);

	const departingTab = harness({
		user: departing,
		storage,
		writerId: 'writer-departing',
		transport: () => transportFor(departing, base, 'v1')
	});
	departingTab.controller.initialize(departing, base, 'v1');
	const departingEdit = createNewUserState();
	departingEdit.pantry.push({
		id: 'depart-milk',
		name: 'Milk',
		quantity: 1,
		unit: 'L',
		category: 'Dairy'
	});
	departingTab.controller.stage(departingEdit);
	storage.setItem(
		`flavorithm-quarantined-journal:v1:${encodeURIComponent(departing.id)}:${encodeURIComponent(departing.householdId)}:corrupt`,
		'{"corrupt":true}'
	);
	assert.ok(departingTab.controller.snapshot());
	assert.equal(departingTab.controller.quarantined().length, 1);

	departingTab.controller.discardPending(departing);

	assert.equal(departingTab.controller.snapshot(), null);
	assert.equal(departingTab.controller.quarantined().length, 0);
	assert.equal(departingTab.statuses.at(-1)?.pending, false);
	assert.equal(departingTab.state.pantry.length, 0);

	// Guest storage and other households/accounts remain completely intact.
	assert.ok(storage.getItem('flavorithm-guest-kitchen'));
	assert.equal(storage.getItem('flavorithm-started'), 'yes');
	assert.equal(storage.getItem('flavorithm-quarantined-legacy-kitchen'), '{"pantry":[]}');
	assert.equal(otherHouseholdTab.controller.snapshot()?.local.pantry[0]?.id, 'stay-olive-oil');
	assert.equal(otherUserTab.controller.snapshot()?.local.pantry[0]?.id, 'user2-rice');
});

test('in-flight Undo during PUT /api/state across removeShoppingItem, removePlannedMeal, addIngredients, and applyButler saves reverted state to SQLite and keeps pending/syncing active', async () => {
	const account = await sqliteBackend.registerUser(
		'Sync Undo Chef',
		`sync-undo-${Date.now()}@example.test`,
		'correct horse battery'
	);
	const user = account.user;
	const seeded = createInitialState();
	seeded.shopping = [
		{ id: 'shop-milk', name: 'whole milk', quantity: 1, unit: 'gallon', checked: false },
		{ id: 'shop-bread', name: 'sourdough', quantity: 1, unit: 'loaf', checked: false }
	];
	const targetRecipe = seeded.recipes[0]!;
	seeded.meals = [
		{
			id: 'meal-dinner-1',
			date: '2026-12-01',
			slot: 'Dinner',
			recipeId: targetRecipe.id,
			servings: 2
		}
	];
	sqliteBackend.saveState(user, sanitizeKitchenState(seeded), {
		ifMatch: sqliteBackend.getStateEtag(user),
		ifNoneMatch: null
	});

	const flows: Array<{
		name: string;
		applyAndPrepareUndo: (state: AppState) => {
			edited: AppState;
			undo: (current: AppState) => AppState;
		};
		assertReverted: (persisted: AppState, baseline: AppState) => void;
	}> = [
		{
			name: 'removeShoppingItem',
			applyAndPrepareUndo: (before) => {
				const removed = structuredClone(before.shopping[0]!);
				const edited = structuredClone(before);
				edited.shopping = deleteShoppingItem(edited, removed.id);
				return {
					edited,
					undo: (current) => ({
						...structuredClone(current),
						shopping: restoreShoppingItem(current, removed)
					})
				};
			},
			assertReverted: (persisted, baseline) => {
				assert.deepEqual(
					persisted.shopping.map((i) => i.id).sort(),
					baseline.shopping.map((i) => i.id).sort()
				);
				assert.deepEqual(
					persisted.shopping.find((i) => i.id === 'shop-milk'),
					baseline.shopping.find((i) => i.id === 'shop-milk')
				);
			}
		},
		{
			name: 'removePlannedMeal',
			applyAndPrepareUndo: (before) => {
				const removed = structuredClone(before.meals[0]!);
				const edited = deleteMeal(structuredClone(before), removed.id);
				return {
					edited,
					undo: (current) =>
						upsertMeal(structuredClone(current), removed, undefined, { preserveSample: true })
				};
			},
			assertReverted: (persisted, baseline) => {
				assert.deepEqual(
					persisted.meals.map((m) => m.id),
					baseline.meals.map((m) => m.id)
				);
			}
		},
		{
			name: 'addIngredients',
			applyAndPrepareUndo: (before) => {
				const previousPantryState = structuredClone(before);
				const updated = addPantryItems(structuredClone(before), [
					{
						id: 'added-avocado',
						name: 'avocado',
						quantity: 3,
						unit: 'each',
						checked: true
					}
				]);
				const edited = structuredClone(before);
				edited.pantry = updated.pantry;
				edited.shopping = updated.shopping;
				const appliedPantryState = structuredClone(edited);
				return {
					edited,
					undo: (current) => {
						const reverted = mergeKitchenUndo(appliedPantryState, previousPantryState, current);
						assert.ok(reverted, 'Expected addIngredients three-way undo to succeed');
						return {
							...structuredClone(current),
							pantry: reverted.pantry,
							shopping: reverted.shopping
						};
					}
				};
			},
			assertReverted: (persisted, baseline) => {
				assert.deepEqual(persisted.pantry, baseline.pantry);
				assert.deepEqual(persisted.shopping, baseline.shopping);
			}
		},
		{
			name: 'applyButler',
			applyAndPrepareUndo: (before) => {
				const previousKitchen = structuredClone(before);
				const edited = applyButlerCommands(structuredClone(before), [
					{
						type: 'pantry.upsert',
						item: {
							id: 'basil-tahini',
							name: 'tahini',
							quantity: 1,
							unit: 'jar',
							category: 'Pantry'
						}
					},
					{ type: 'preferences.update', preferences: { diet: 'Mediterranean' } }
				]).state;
				const appliedState = structuredClone(edited);
				return {
					edited,
					undo: (current) => {
						const reverted = mergeKitchenUndo(appliedState, previousKitchen, current);
						assert.ok(reverted, 'Expected applyButler three-way undo to succeed');
						return reverted;
					}
				};
			},
			assertReverted: (persisted, baseline) => {
				assert.deepEqual(persisted.pantry, baseline.pantry);
				assert.equal(persisted.preferences.diet, baseline.preferences.diet);
			}
		}
	];

	for (const flow of flows) {
		const baseline = structuredClone(sqliteBackend.getState(user)!);
		const initialEtag = sqliteBackend.getStateEtag(user)!;
		let putCount = 0;
		const firstPutGate = deferred<void>();
		const firstPutEntered = deferred<void>();
		const secondPutEntered = deferred<void>();
		const secondPutGate = deferred<void>();

		const syncHarness = harness({
			user,
			reactiveStage: true,
			initial: baseline,
			transport: (owner) => ({
				identity: { userId: owner.id, householdId: owner.householdId },
				get: async () => ({
					state: structuredClone(sqliteBackend.getState(owner)!),
					etag: sqliteBackend.getStateEtag(owner)!,
					userId: owner.id,
					householdId: owner.householdId
				}),
				put: async (state, etag) => {
					putCount += 1;
					const callNumber = putCount;
					if (callNumber === 1) {
						firstPutEntered.resolve();
						await firstPutGate.promise;
					}
					if (callNumber === 2) {
						secondPutEntered.resolve();
						await secondPutGate.promise;
					}
					const validated = sqliteBackend.validateAppState(state)!;
					const saved = sqliteBackend.saveState(owner, validated, {
						ifMatch: etag,
						ifNoneMatch: null
					});
					const nextEtag = sqliteBackend.getStateEtag(owner)!;
					return { state: structuredClone(saved), etag: nextEtag };
				}
			})
		});

		syncHarness.controller.initialize(user, baseline, initialEtag);
		syncHarness.statuses.length = 0;

		const { edited, undo } = flow.applyAndPrepareUndo(syncHarness.state);
		syncHarness.state = sanitizeKitchenState(edited);
		syncHarness.controller.stage(syncHarness.state);

		const syncPromise = syncHarness.controller.sync();
		await firstPutEntered.promise;

		// User clicks Undo while PUT /api/state #1 is still in flight!
		const statusIndexAtUndo = syncHarness.statuses.length;
		syncHarness.state = sanitizeKitchenState(undo(syncHarness.state));
		syncHarness.controller.stage(syncHarness.state);

		// Journal entry must remain queued with a fresh version while syncing is active.
		const inFlightJournal = readPendingJournal(syncHarness.storage, user);
		assert.equal(
			inFlightJournal.records.length,
			1,
			`${flow.name}: expected in-flight revert to stay staged in journal`
		);

		// Allow PUT #1 to finish; client-sync must rebase the revert and start PUT #2.
		firstPutGate.resolve();
		await syncPromise;
		await secondPutEntered.promise;

		// Before PUT #2 confirms on the server, every status since Undo must keep pending or syncing true!
		const preConfirmStatuses = syncHarness.statuses.slice(statusIndexAtUndo);
		assert.ok(
			preConfirmStatuses.length >= 2,
			`${flow.name}: expected status updates before revert confirmation`
		);
		for (const interim of preConfirmStatuses) {
			assert.equal(
				interim.pending || interim.syncing,
				true,
				`${flow.name}: expected pending or syncing to stay active before server confirmation`
			);
		}

		// Now allow PUT #2 to save to SQLite and confirm!
		secondPutGate.resolve();
		for (let tick = 0; tick < 20; tick += 1) {
			await Promise.resolve();
		}

		assert.equal(putCount, 2, `${flow.name}: expected PUT #1 followed by revert PUT #2`);
		const finalStatus = syncHarness.statuses.at(-1)!;
		assert.equal(
			finalStatus.pending,
			false,
			`${flow.name}: expected pending=false after confirmation`
		);
		assert.equal(
			finalStatus.syncing,
			false,
			`${flow.name}: expected syncing=false after confirmation`
		);
		assert.equal(finalStatus.error, '', `${flow.name}: expected no sync error`);
		assert.deepEqual(finalStatus.conflicts, [], `${flow.name}: expected no conflicts`);

		const persisted = sqliteBackend.getState(user)!;
		flow.assertReverted(persisted, baseline);
		flow.assertReverted(syncHarness.state, baseline);
		assert.equal(readPendingJournal(syncHarness.storage, user).records.length, 0);
	}
});

test('retires no-op journal entries matching context.baseline once syncing clears after a failed or completed sync', async () => {
	const user = makeUser('noop-user', 'noop-home');
	const base = createNewUserState();
	base.pantry.push({
		id: 'oats',
		name: 'rolled oats',
		quantity: 2,
		unit: 'cup',
		category: 'Pantry'
	});

	// 1. Pre-PUT failed sync after in-flight Undo retires the no-op entry matching context.baseline.
	const getGate = deferred<void>();
	const getStarted = deferred<void>();
	const failedHarness = harness({
		user,
		initial: base,
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => {
				getStarted.resolve();
				await getGate.promise;
				throw new Error('Temporary network outage');
			},
			put: async (state) => ({ state, etag: 'v2' })
		})
	});
	failedHarness.controller.initialize(user, base, 'v1');
	const edited = structuredClone(base);
	edited.pantry[0]!.quantity = 5;
	failedHarness.controller.stage(edited);

	const failingSync = failedHarness.controller.sync();
	await getStarted.promise;
	// Revert to baseline while sync is in flight before PUT is dispatched, then fail GET.
	failedHarness.controller.stage(structuredClone(base));
	assert.equal(readPendingJournal(failedHarness.storage, user).records.length, 1);

	getGate.resolve();
	await failingSync;

	assert.equal(readPendingJournal(failedHarness.storage, user).records.length, 0);
	assert.equal(failedHarness.controller.snapshot(), null);
	assert.equal(failedHarness.statuses.at(-1)?.pending, false);
	assert.equal(failedHarness.statuses.at(-1)?.syncing, false);
	assert.equal(failedHarness.statuses.at(-1)?.error, '');

	// 2. Completed sync where an in-flight edit round-trips back to the just-saved state retires without extra PUT.
	let completedPuts = 0;
	const roundTripGate = deferred<void>();
	const roundTripStarted = deferred<void>();
	let serverState = structuredClone(base);
	const completedHarness = harness({
		user,
		initial: base,
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: `v${completedPuts + 1}`,
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async (state) => {
				completedPuts += 1;
				if (completedPuts === 1) {
					roundTripStarted.resolve();
					await roundTripGate.promise;
				}
				serverState = requireValidState(state);
				return { state: structuredClone(serverState), etag: `v${completedPuts + 1}` };
			}
		})
	});
	completedHarness.controller.initialize(user, base, 'v1');
	const firstEdit = structuredClone(base);
	firstEdit.preferences.maxTime = 35;
	completedHarness.controller.stage(firstEdit);

	const syncRun = completedHarness.controller.sync();
	await roundTripStarted.promise;
	const secondEdit = structuredClone(firstEdit);
	secondEdit.preferences.maxTime = 50;
	completedHarness.controller.stage(secondEdit);
	completedHarness.controller.stage(structuredClone(firstEdit));

	roundTripGate.resolve();
	await syncRun;
	for (let tick = 0; tick < 20; tick += 1) {
		await Promise.resolve();
	}

	assert.equal(completedPuts, 1);
	assert.equal(readPendingJournal(completedHarness.storage, user).records.length, 0);
	assert.equal(completedHarness.statuses.at(-1)?.pending, false);
	assert.equal(completedHarness.statuses.at(-1)?.syncing, false);
});

test('sequential in-flight edits rebase onto previous.pending.local on conflict, omit saved edits from conflicts, and keep pending local UI state', async () => {
	const user = makeUser('rebase-chef', 'shared-home');
	const base = createInitialState();
	const recipeId = base.recipes[0]!.id;
	base.recipes[0] = {
		...base.recipes[0]!,
		title: 'Weeknight Tomato Soup',
		servings: 2
	};

	let serverState = structuredClone(base);
	let serverEtag = 'etag-1';
	const putGate = deferred<void>();
	const putStarted = deferred<void>();

	const syncHarness = harness({
		user,
		initial: base,
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: structuredClone(serverState),
				etag: serverEtag,
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async (state, etag) => {
				assert.equal(etag, serverEtag);
				if (serverEtag === 'etag-1') {
					putStarted.resolve();
					await putGate.promise;
				}
				serverState = requireValidState(state);
				serverEtag = serverEtag === 'etag-1' ? 'etag-2' : 'etag-3';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});

	syncHarness.controller.initialize(user, base, 'etag-1');

	// Partner concurrently updates servings on server before sync #1 reads /api/state.
	serverState = structuredClone(base);
	serverState.recipes[0]!.servings = 6;
	serverState.pantry.push({
		id: 'partner-basil',
		name: 'fresh basil',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce'
	});

	// Edit 1: User renames title (disjoint from partner's servings=6 edit, so PUT #1 succeeds).
	const edit1 = structuredClone(base);
	edit1.recipes[0]!.title = 'Roasted Tomato Soup';
	syncHarness.state = edit1;
	syncHarness.controller.stage(edit1);

	const firstSync = syncHarness.controller.sync();
	await putStarted.promise;

	// Edit 2 (in flight during PUT #1): User refines title again AND adjusts servings to 4.
	const edit2 = structuredClone(edit1);
	edit2.recipes[0]!.title = 'Creamy Roasted Tomato Soup';
	edit2.recipes[0]!.servings = 4;
	syncHarness.state = edit2;
	syncHarness.controller.stage(edit2);

	const setStatesCountBeforeFinish = syncHarness.setStates.length;
	putGate.resolve();
	await firstSync;

	const conflictStatus = syncHarness.statuses.at(-1)!;
	// Only servings conflicts; the saved/refined title edit must NOT appear in conflicts!
	assert.deepEqual(conflictStatus.conflicts, [
		{
			path: `kitchen.recipes[${recipeId}].servings`,
			local: 4,
			remote: 6
		}
	]);
	// setContextState must be skipped when merged.conflicts.length > 0 so UI keeps pending local edits.
	assert.equal(syncHarness.setStates.length, setStatesCountBeforeFinish);
	assert.equal(syncHarness.state.recipes[0]?.title, 'Creamy Roasted Tomato Soup');
	assert.equal(syncHarness.state.recipes[0]?.servings, 4);
	assert.equal(
		syncHarness.state.pantry.some((item) => item.id === 'partner-basil'),
		false
	);

	// Resolving with 'remote' adopts household servings=6 while keeping user's non-conflicting title refinement!
	await syncHarness.controller.sync('remote');
	assert.deepEqual(syncHarness.statuses.at(-1)?.conflicts, []);
	assert.equal(serverState.recipes[0]?.title, 'Creamy Roasted Tomato Soup');
	assert.equal(serverState.recipes[0]?.servings, 6);
	assert.equal(
		serverState.pantry.some((item) => item.id === 'partner-basil'),
		true
	);
});

test('returning offline device with cached confirmed baseline restores editable state and purges cleanly across household transitions', () => {
	const formerUser = makeUser('user-hh', 'home-old');
	const otherUser = makeUser('user-other', 'home-other');
	const storage = memoryStorage();

	// Seed confirmed baseline + pending edit + quarantined entry for former household, plus unrelated user data.
	const oldBase = createNewUserState();
	oldBase.pantry.push({
		id: 'old-cumin',
		name: 'cumin',
		quantity: 1,
		unit: 'jar',
		category: 'Spices'
	});
	const tab1 = harness({ user: formerUser, storage });
	tab1.controller.initialize(formerUser, oldBase, 'etag-old-1');

	// Reload offline without pending edits: cached confirmed baseline keeps session editable.
	const offlineReload = harness({ user: formerUser, storage });
	assert.equal(offlineReload.controller.restore(formerUser), true);
	assert.equal(offlineReload.controller.canEdit(), true);
	assert.equal(offlineReload.controller.hasConfirmedBaseline(), true);
	assert.deepEqual(
		offlineReload.state.pantry.map((item) => item.id),
		['old-cumin']
	);

	const offlineEdit = structuredClone(offlineReload.state);
	offlineEdit.shopping.push({
		id: 'old-garlic',
		name: 'garlic',
		quantity: 2,
		unit: 'bulb',
		checked: false
	});
	offlineReload.state = offlineEdit;
	offlineReload.controller.stage(offlineEdit);
	assert.ok(offlineReload.controller.snapshot());

	storage.setItem(
		`flavorithm-quarantined-journal:v1:${formerUser.id}:${formerUser.householdId}:bad-slot`,
		JSON.stringify({
			key: `flavorithm-quarantined-journal:v1:${formerUser.id}:${formerUser.householdId}:bad-slot`,
			slot: 'bad-slot',
			reason: 'unparseable-json',
			raw: '{bad',
			quarantinedAt: 100
		})
	);
	storage.setItem(
		`flavorithm-pending:${formerUser.id}:${formerUser.householdId}`,
		'{"legacy":true}'
	);

	const otherTab = harness({ user: otherUser, storage });
	otherTab.controller.initialize(otherUser, createNewUserState(), 'etag-other-1');

	// Purge former household via controller.purgeHousehold / purgeHouseholdStorage.
	offlineReload.controller.purgeHousehold(formerUser);
	purgeHouseholdStorage(storage, formerUser);

	const remainingOldKeys = [...storage.values.keys()].filter((key) => key.includes('home-old'));
	assert.deepEqual(remainingOldKeys, []);
	assert.equal(offlineReload.controller.quarantined().length, 0);

	// Other user's confirmed baseline remains untouched.
	const otherReload = harness({ user: otherUser, storage });
	assert.equal(otherReload.controller.restore(otherUser), true);
	assert.equal(otherReload.controller.hasConfirmedBaseline(), true);
});

test('remote household switch detaches former household pending and quarantined records into identity-scoped recovery without leaking into or syncing to the new household', async () => {
	const formerUser = makeUser('user-remote-switch', 'home-old');
	const switchedUser = makeUser('user-remote-switch', 'home-new');
	const otherUser = makeUser('user-bystander', 'home-bystander');
	const storage = memoryStorage();
	let now = 10_000;

	const oldBase = createNewUserState();
	oldBase.pantry.push({
		id: 'old-cumin',
		name: 'Cumin',
		quantity: 1,
		unit: 'jar',
		category: 'Spices'
	});
	const tabOld = harness({ user: formerUser, storage, now: () => now });
	tabOld.controller.initialize(formerUser, oldBase, 'etag-old-1');

	const oldEdited = structuredClone(tabOld.state);
	oldEdited.pantry.push({
		id: 'old-saffron',
		name: 'Saffron',
		quantity: 2,
		unit: 'gram',
		category: 'Spices'
	});
	oldEdited.shopping.push({
		id: 'old-garlic',
		name: 'Garlic',
		quantity: 3,
		unit: 'bulb',
		checked: false
	});
	now += 50;
	tabOld.state = oldEdited;
	tabOld.controller.stage(oldEdited);
	assert.ok(tabOld.controller.snapshot());

	const corruptKey = `flavorithm-quarantined-journal:v1:${encodeURIComponent(formerUser.id)}:${encodeURIComponent(formerUser.householdId)}:corrupt-tab`;
	storage.setItem(corruptKey, '{"corrupt":"old-household-edit"');

	// Seed another user's confirmed + detached recovery data to verify strict userId isolation.
	const otherTab = harness({ user: otherUser, storage, now: () => now });
	otherTab.controller.initialize(otherUser, createNewUserState(), 'etag-bystander-1');
	storage.setItem(
		`flavorithm-quarantined-journal:v1:${encodeURIComponent(otherUser.id)}:home-bystander-prev:slot-1`,
		'{"bystander":true'
	);
	otherTab.controller.detachHousehold({ id: otherUser.id, householdId: 'home-bystander-prev' });

	// Clone storage before explicit detach so we also test cold-boot automatic sweep on activate().
	const coldBootStorage = memoryStorage();
	for (const [k, v] of storage.values.entries()) {
		coldBootStorage.setItem(k, v);
	}

	now += 100;
	const detached = tabOld.controller.detachHousehold(formerUser);
	assert.ok(detached);
	assert.equal(detached.userId, formerUser.id);
	assert.equal(detached.householdId, 'home-old');
	assert.deepEqual(
		detached.pending?.local.pantry.map((item) => item.id),
		['old-cumin', 'old-saffron']
	);
	assert.deepEqual(
		detached.pending?.local.shopping.map((item) => item.id),
		['old-garlic']
	);
	assert.equal(detached.quarantined.length, 1);
	assert.equal(detached.quarantined[0]?.slot, 'corrupt-tab');
	assert.equal(detached.quarantined[0]?.raw, '{"corrupt":"old-household-edit"');

	// Active confirmed, pending, and quarantine keys for home-old must be completely detached.
	const activeOldKeys = [...storage.values.keys()].filter(
		(k) => k.includes('home-old') && !k.startsWith('flavorithm-detached-recovery:')
	);
	assert.deepEqual(activeOldKeys, []);

	// Activate new household and verify old records never appear in state or sync via PUT.
	const newRemote = createNewUserState();
	newRemote.pantry.push({
		id: 'new-olive-oil',
		name: 'Olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	const putPayloads: Array<{ state: AppState; etag: string | null }> = [];
	let serverNew = structuredClone(newRemote);
	const tabNew = harness({
		user: switchedUser,
		storage,
		now: () => now,
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: structuredClone(serverNew),
				etag: 'etag-new-1',
				userId: switchedUser.id,
				householdId: switchedUser.householdId
			}),
			put: async (state, etag) => {
				assert.equal(owner.householdId, 'home-new');
				putPayloads.push({ state: structuredClone(state), etag });
				serverNew = structuredClone(state);
				return { state: structuredClone(serverNew), etag: 'etag-new-2' };
			}
		})
	});
	tabNew.controller.initialize(switchedUser, newRemote, 'etag-new-1');

	assert.deepEqual(
		tabNew.state.pantry.map((item) => item.id),
		['new-olive-oil']
	);
	assert.deepEqual(tabNew.state.shopping, []);
	assert.equal(tabNew.controller.snapshot(), null);
	assert.deepEqual(tabNew.controller.quarantined(), []);
	assert.equal(tabNew.statuses.at(-1)?.ready, true);
	assert.equal(tabNew.statuses.at(-1)?.pending, false);
	assert.equal(tabNew.statuses.at(-1)?.error, '');
	assert.equal(tabNew.controller.hasDetachedRecovery(), true);

	// Stage and sync an edit in the new household: PUT must never include former-household records.
	const newEdited = structuredClone(tabNew.state);
	newEdited.shopping.push({
		id: 'new-lemons',
		name: 'Lemons',
		quantity: 4,
		unit: 'piece',
		checked: false
	});
	now += 50;
	tabNew.state = newEdited;
	tabNew.controller.stage(newEdited);
	await tabNew.controller.sync();

	assert.equal(putPayloads.length, 1);
	assert.deepEqual(
		putPayloads[0].state.pantry.map((item) => item.id),
		['new-olive-oil']
	);
	assert.deepEqual(
		putPayloads[0].state.shopping.map((item) => item.id),
		['new-lemons']
	);

	// Old household data remains recoverable across reloads and via exportBackup().
	const backup = tabNew.controller.exportBackup();
	assert.ok(backup && 'detachedHouseholds' in backup);
	assert.equal(backup.detachedHouseholds?.length, 1);
	assert.equal(backup.detachedHouseholds?.[0]?.householdId, 'home-old');
	assert.deepEqual(
		backup.detachedHouseholds?.[0]?.pending?.local.pantry.map((item) => item.id),
		['old-cumin', 'old-saffron']
	);
	assert.equal(backup.detachedHouseholds?.[0]?.quarantined[0]?.slot, 'corrupt-tab');

	// Bystander user never sees switchedUser's detached recovery, and vice versa.
	assert.deepEqual(
		otherTab.controller.detachedRecovery().map((entry) => entry.householdId),
		['home-bystander-prev']
	);
	assert.deepEqual(
		tabNew.controller.detachedRecovery().map((entry) => entry.householdId),
		['home-old']
	);

	// Cold-boot activation on switchedUser without prior explicit detachHousehold also sweeps & retains recovery.
	const coldTab = harness({ user: switchedUser, storage: coldBootStorage, now: () => now });
	coldTab.controller.initialize(switchedUser, newRemote, 'etag-new-1');
	assert.equal(coldTab.controller.hasDetachedRecovery(), true);
	assert.equal(coldTab.controller.detachedRecovery()[0]?.householdId, 'home-old');
	assert.equal(coldTab.controller.detachedRecovery()[0]?.quarantined.length, 1);
	assert.deepEqual(
		coldTab.state.pantry.map((item) => item.id),
		['new-olive-oil']
	);

	// Retiring after backup clears switchedUser's recovery while preserving bystander's recovery.
	tabNew.controller.clearDetachedRecovery(['home-old'], tabNew.controller.detachedRecovery());
	assert.equal(tabNew.controller.hasDetachedRecovery(), false);
	assert.equal(tabNew.controller.exportBackup(), null);
	assert.equal(
		[...storage.values.keys()].some((k) => k.includes('home-old')),
		false
	);
	assert.equal(otherTab.controller.hasDetachedRecovery(), true);
});

test('local household transition with quarantine only retains quarantined recovery until discarded and leaves clean transitions with zero keys', async () => {
	const beforeUser = makeUser('user-local-transition', 'home-solo-before');
	const joinedUser = makeUser('user-local-transition', 'home-shared-after');
	const leftUser = makeUser('user-local-transition', 'home-solo-final');
	const storage = memoryStorage();
	let now = 20_000;

	const soloBase = createNewUserState();
	soloBase.pantry.push({
		id: 'solo-rice',
		name: 'Jasmine rice',
		quantity: 2,
		unit: 'bag',
		category: 'Grains'
	});
	const tab = harness({
		user: beforeUser,
		storage,
		now: () => now,
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: createNewUserState(),
				etag: 'etag-1',
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async () => {
				throw new Error('Quarantine-only transition must not PUT');
			}
		})
	});
	tab.controller.initialize(beforeUser, soloBase, 'etag-solo-1');

	// Seed quarantine-only entry (no active pending journal records).
	storage.setItem(
		`flavorithm-quarantined-journal:v1:${encodeURIComponent(beforeUser.id)}:${encodeURIComponent(beforeUser.householdId)}:legacy-main`,
		'{"corruptQuarantineOnly":true'
	);
	await tab.controller.sync();
	assert.equal(tab.controller.snapshot(), null);
	assert.equal(tab.controller.quarantined().length, 1);

	// Local transition: detach former household and initialize joined household.
	now += 100;
	const detached = tab.controller.detachHousehold(beforeUser);
	assert.ok(detached);
	assert.equal(detached.pending, undefined);
	assert.equal(detached.quarantined.length, 1);
	assert.equal(detached.quarantined[0]?.raw, '{"corruptQuarantineOnly":true');

	let currentUser = joinedUser;
	const sharedState = createNewUserState();
	sharedState.pantry.push({
		id: 'shared-beans',
		name: 'Cannellini beans',
		quantity: 3,
		unit: 'can',
		category: 'Canned goods'
	});
	const joinedTab = harness({
		user: currentUser,
		storage,
		now: () => now
	});
	joinedTab.controller.initialize(joinedUser, sharedState, 'etag-shared-1');
	assert.deepEqual(
		joinedTab.state.pantry.map((item) => item.id),
		['shared-beans']
	);
	assert.deepEqual(joinedTab.controller.quarantined(), []);
	assert.equal(joinedTab.controller.hasDetachedRecovery(), true);
	assert.equal(joinedTab.controller.detachedRecovery()[0]?.householdId, 'home-solo-before');
	assert.equal(joinedTab.controller.detachedRecovery()[0]?.quarantined.length, 1);

	// Explicit discard removes the quarantine-only recovery entry.
	joinedTab.controller.discardDetachedRecovery();
	assert.equal(joinedTab.controller.hasDetachedRecovery(), false);
	assert.equal(
		[...storage.values.keys()].some((k) => k.includes('home-solo-before')),
		false
	);

	// Subsequent clean transition (no pending, no quarantine) leaves zero keys for home-shared-after.
	now += 100;
	assert.equal(joinedTab.controller.detachHousehold(joinedUser), null);
	currentUser = leftUser;
	const leftTab = harness({ user: currentUser, storage, now: () => now });
	leftTab.controller.initialize(leftUser, createNewUserState(), 'etag-left-1');
	assert.equal(leftTab.controller.hasDetachedRecovery(), false);
	assert.equal(
		[...storage.values.keys()].some((k) => k.includes('home-shared-after')),
		false
	);
});

test('unhydrated sessions preserve #129 quarantined journal alerts across failLoad/sync and #121 offline base across reloads', async () => {
	const user = makeUser('user-quarantine-unhydrated', 'home-quarantine-unhydrated');
	const corruptStorage = memoryStorage();
	corruptStorage.setItem(
		`flavorithm-pending-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(user.householdId)}:corrupt-writer`,
		'{not-valid-json'
	);

	let serverAvailable = false;
	const recoveredRemote = createNewUserState();
	recoveredRemote.pantry.push({
		id: 'server-lentils',
		name: 'Red lentils',
		quantity: 2,
		unit: 'cup',
		category: 'Grains'
	});
	const unhydratedTab = harness({
		user,
		storage: corruptStorage,
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				if (!serverAvailable) throw new Error('503 Service Unavailable');
				return {
					state: structuredClone(recoveredRemote),
					etag: 'etag-recovered-1',
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async () => {
				throw new Error('Unexpected put');
			}
		})
	});

	assert.equal(unhydratedTab.controller.prepare(user), true);
	assert.equal(unhydratedTab.controller.canEdit(), false);
	assert.equal(unhydratedTab.controller.quarantined().length, 1);
	assert.match(unhydratedTab.statuses.at(-1)?.error || '', /quarantined/i);

	unhydratedTab.controller.failLoad('Could not load your kitchen.');
	assert.match(unhydratedTab.statuses.at(-1)?.error || '', /quarantined/i);
	assert.match(unhydratedTab.statuses.at(-1)?.error || '', /Could not load your kitchen\./);
	assert.ok(unhydratedTab.controller.exportBackup());

	await unhydratedTab.controller.sync();
	assert.match(unhydratedTab.statuses.at(-1)?.error || '', /quarantined/i);
	assert.match(unhydratedTab.statuses.at(-1)?.error || '', /503 Service Unavailable/);

	serverAvailable = true;
	await unhydratedTab.controller.sync();
	assert.equal(unhydratedTab.statuses.at(-1)?.ready, true);
	assert.equal(unhydratedTab.controller.canEdit(), true);
	assert.equal(unhydratedTab.state.pantry[0]?.id, 'server-lentils');
	assert.match(unhydratedTab.statuses.at(-1)?.error || '', /quarantined/i);
	assert.ok(unhydratedTab.controller.exportBackup());

	// Verify #121 offline base is preserved when pending records exist without a stored confirmed baseline.
	const signupStorage = memoryStorage();
	const signupTab = harness({ user, storage: signupStorage });
	signupTab.controller.prepare(user, { newAccountBaseline: createNewUserState() });
	const guestEdit = createNewUserState();
	guestEdit.pantry.push({
		id: 'guest-olive-oil',
		name: 'Olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	signupTab.state = guestEdit;
	signupTab.controller.stage(guestEdit);
	signupTab.controller.releaseLease();

	const reloadedTab = harness({ user, storage: signupStorage });
	assert.equal(reloadedTab.controller.restore(user), true);
	assert.equal(reloadedTab.controller.canEdit(), true);
	assert.deepEqual(reloadedTab.controller.snapshot()?.base, createNewUserState());
});

function createReloadRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pickFrom<T>(items: readonly T[], rng: () => number): T {
	return items[Math.floor(rng() * items.length)];
}

const RELOAD_DATES = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];
const RELOAD_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;
const RELOAD_UNITS = ['cup', 'piece', 'tbsp', 'lb'] as const;
const RELOAD_MEAL_IDS = ['rm-0', 'rm-1', 'rm-2', 'rm-3', 'rm-4'];
const RELOAD_SHOP_IDS = ['rs-0', 'rs-1', 'rs-2', 'rs-3', 'rs-4'];

function mutateReloadMealsAndShopping(
	current: AppState,
	baseline: AppState,
	rng: () => number
): AppState {
	const next = structuredClone(current);
	const steps = 1 + Math.floor(rng() * 2);
	for (let i = 0; i < steps; i += 1) {
		const op = Math.floor(rng() * 8);
		if (op <= 1 && next.recipes.length) {
			const id = pickFrom(RELOAD_MEAL_IDS, rng);
			const recipe = pickFrom(next.recipes, rng);
			const meal: Meal = {
				id,
				date: pickFrom(RELOAD_DATES, rng),
				slot: pickFrom(RELOAD_SLOTS, rng),
				recipeId: recipe.id,
				servings: 1 + Math.floor(rng() * 5)
			};
			const idx = next.meals.findIndex((entry) => entry.id === id);
			if (idx === -1) next.meals.push(meal);
			else next.meals[idx] = meal;
		} else if (op === 2 && next.meals.length) {
			const target = pickFrom(next.meals, rng);
			target.servings = (target.servings % 6) + 1;
			if (rng() < 0.4) {
				target.completedAt = '2026-11-12T18:30:00.000Z';
				target.leftoverServings = Math.floor(rng() * 3);
			}
		} else if (op === 3 && next.meals.length) {
			next.meals.splice(Math.floor(rng() * next.meals.length), 1);
		} else if (op === 4 && next.recipes.length > 2) {
			const dropped = next.recipes[Math.floor(rng() * next.recipes.length)];
			next.recipes = next.recipes.filter((recipe) => recipe.id !== dropped.id);
			next.meals = next.meals.filter((meal) => meal.recipeId !== dropped.id);
		} else if (op === 5) {
			const id = pickFrom(RELOAD_SHOP_IDS, rng);
			const found = next.shopping.find((item) => item.id === id);
			if (!found) {
				next.shopping.push({
					id,
					name: `Shop ${id}`,
					quantity: 1 + Math.floor(rng() * 5),
					unit: pickFrom(RELOAD_UNITS, rng),
					checked: rng() < 0.4
				});
			} else {
				found.checked = !found.checked;
				found.quantity = Math.max(1, (found.quantity % 6) + 1);
			}
		} else if (op === 6 && next.shopping.length) {
			next.shopping.splice(Math.floor(rng() * next.shopping.length), 1);
		} else {
			// Revert either a meal or shopping item back to baseline.
			if (rng() < 0.5) {
				const id = pickFrom(RELOAD_MEAL_IDS, rng);
				const baseMeal = baseline.meals.find((entry) => entry.id === id);
				const idx = next.meals.findIndex((entry) => entry.id === id);
				if (!baseMeal) {
					if (idx !== -1) next.meals.splice(idx, 1);
				} else if (next.recipes.some((recipe) => recipe.id === baseMeal.recipeId)) {
					if (idx === -1) next.meals.push(structuredClone(baseMeal));
					else next.meals[idx] = structuredClone(baseMeal);
				}
			} else {
				const id = pickFrom(RELOAD_SHOP_IDS, rng);
				const baseShop = baseline.shopping.find((item) => item.id === id);
				const idx = next.shopping.findIndex((item) => item.id === id);
				if (!baseShop) {
					if (idx !== -1) next.shopping.splice(idx, 1);
				} else if (idx === -1) {
					next.shopping.push(structuredClone(baseShop));
				} else {
					next.shopping[idx] = structuredClone(baseShop);
				}
			}
		}
	}
	return next;
}

function sameIdSet<T extends { id: string }>(left: T[], right: T[]): boolean {
	if (left.length !== right.length) return false;
	const rightById = new Map(right.map((item) => [item.id, item]));
	return left.every((item) => jsonEqual(item, rightById.get(item.id)));
}

test('property: offline reload compaction chains for meals and shopping match single-delta reconciliation across 100 seeds', async () => {
	for (let seed = 1; seed <= 100; seed += 1) {
		const rng = createReloadRng(seed * 2_053 + 11);
		let clock = 10_000;
		const user = makeUser(`prop-u-${seed}`, `prop-h-${seed}`);
		const starter = createInitialState();
		const s0 = createNewUserState();
		s0.recipes = [0, 1, 2, 3].map((idx) => ({
			...structuredClone(starter.recipes[idx % starter.recipes.length]),
			id: `reload-r-${idx}`,
			saved: true,
			sampleSaved: false
		}));
		s0.meals = [
			{
				id: 'rm-0',
				date: '2026-11-10',
				slot: 'Dinner',
				recipeId: 'reload-r-0',
				servings: 2
			}
		];
		s0.shopping = [{ id: 'rs-0', name: 'Shop rs-0', quantity: 2, unit: 'cup', checked: false }];

		const storage = memoryStorage();
		const initialTab = harness({ user, storage, now: () => clock });
		initialTab.controller.initialize(user, s0, 'etag-0');
		let expectedLocal = mutateReloadMealsAndShopping(s0, s0, rng);
		initialTab.state = expectedLocal;
		initialTab.controller.stage(expectedLocal);
		initialTab.controller.releaseLease();

		const reloadCount = 4 + Math.floor(rng() * 4);
		for (let r = 0; r < reloadCount; r += 1) {
			clock += 25;
			const session = harness({ user, storage, now: () => clock });
			assert.equal(session.controller.restore(user), true);
			assert.equal(sameIdSet(session.state.meals, expectedLocal.meals), true);
			assert.equal(sameIdSet(session.state.shopping, expectedLocal.shopping), true);
			expectedLocal = mutateReloadMealsAndShopping(session.state, s0, rng);
			session.state = expectedLocal;
			session.controller.stage(expectedLocal);

			const activeKeys = [...storage.values.keys()].filter((key) =>
				key.startsWith('flavorithm-pending-journal:')
			);
			const revertedAll =
				sameIdSet(expectedLocal.recipes, s0.recipes) &&
				sameIdSet(expectedLocal.meals, s0.meals) &&
				sameIdSet(expectedLocal.shopping, s0.shopping) &&
				jsonEqual(expectedLocal.pantry, s0.pantry) &&
				jsonEqual(expectedLocal.preferences, s0.preferences);
			assert.equal(
				activeKeys.length,
				revertedAll ? 0 : 1,
				`seed ${seed} reload ${r}: expected compacted journal slot count`
			);
			session.controller.releaseLease();
		}

		const remote = mutateReloadMealsAndShopping(s0, s0, rng);
		const expectedPreview = mergeKitchenStates(s0, expectedLocal, remote);
		const choice: 'local' | 'remote' = seed % 2 === 0 ? 'local' : 'remote';
		const expectedResolved = mergeKitchenStates(s0, expectedLocal, remote, choice);

		let server = structuredClone(remote);
		const finalTab = harness({
			user,
			storage,
			now: () => clock,
			transport: () => ({
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => ({
					state: structuredClone(server),
					etag: 'etag-remote',
					userId: user.id,
					householdId: user.householdId
				}),
				put: async (state) => {
					server = requireValidState(state);
					return { state: structuredClone(server), etag: 'etag-final' };
				}
			})
		});
		assert.equal(finalTab.controller.restore(user), true);
		if (!finalTab.controller.snapshot()) {
			assert.equal(expectedPreview.conflicts.length, 0);
			continue;
		}
		await finalTab.controller.sync();
		if (expectedPreview.conflicts.length > 0) {
			const sortPaths = (items: Array<{ path: string }>) => items.map((item) => item.path).sort();
			assert.deepEqual(
				sortPaths(finalTab.statuses.at(-1)?.conflicts ?? []),
				sortPaths(expectedPreview.conflicts),
				`seed ${seed}: compacted reload chain conflict paths diverged`
			);
			await finalTab.controller.sync(choice);
			assert.equal(sameIdSet(server.recipes, expectedResolved.state.recipes), true);
			assert.equal(sameIdSet(server.meals, expectedResolved.state.meals), true);
			assert.equal(sameIdSet(server.shopping, expectedResolved.state.shopping), true);
		} else {
			assert.equal(sameIdSet(server.recipes, expectedPreview.state.recipes), true);
			assert.equal(sameIdSet(server.meals, expectedPreview.state.meals), true);
			assert.equal(sameIdSet(server.shopping, expectedPreview.state.shopping), true);
		}
		const serverRecipeIds = new Set(server.recipes.map((recipe: Recipe) => recipe.id));
		for (const meal of server.meals) {
			assert.ok(serverRecipeIds.has(meal.recipeId));
		}
	}
});

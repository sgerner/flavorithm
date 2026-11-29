import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { completeMeal } from '../src/lib/kitchen-workflows.ts';
import {
	clearPendingJournalRecords,
	isKitchenState,
	MAX_QUARANTINED_JOURNAL_ENTRIES,
	mergeKitchenStates,
	mergePendingKitchenJournal,
	readPendingJournal,
	readQuarantinedJournal,
	syncPendingKitchenJournal,
	type PendingJournalRecord,
	writePending,
	writePendingJournal
} from '../src/lib/offline-sync.ts';
import { validateKitchenState } from '../src/lib/state-schema.ts';

test('offline snapshots are isolated by both account and household', () => {
	const values = new Map<string, string>();
	const storage = {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
		removeItem: (key: string) => {
			values.delete(key);
		}
	};
	const user = { id: 'a', householdId: 'home', name: 'A', email: 'a@example.test' };
	const base = createNewUserState();
	writePending(storage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local: base,
		etag: 'v1',
		updatedAt: 1
	});
	const journal = readPendingJournal(storage, user);
	assert.equal(journal.records.length, 1);
	assert.equal(journal.error, '');
	assert.equal(readPendingJournal(storage, { ...user, id: 'b' }).records.length, 0);
	assert.equal(readPendingJournal(storage, { ...user, householdId: 'other' }).records.length, 0);
	clearPendingJournalRecords(storage, user, journal.records);
	assert.equal(readPendingJournal(storage, user).records.length, 0);
});

test('three-way merge preserves independent edits, additions and deletions', () => {
	const base = createNewUserState();
	const local = structuredClone(base),
		remote = structuredClone(base);
	local.recipes[0].title = 'My title';
	remote.recipes[0].description = 'Household description';
	local.pantry.push({ id: 'local', name: 'rice', quantity: 1, unit: 'cup', category: 'Pantry' });
	remote.pantry.push({ id: 'remote', name: 'beans', quantity: 2, unit: 'can', category: 'Pantry' });
	remote.recipes.splice(1, 1);
	const result = mergeKitchenStates(base, local, remote);
	assert.equal(result.conflicts.length, 0);
	assert.equal(result.state.recipes[0].title, 'My title');
	assert.equal(result.state.recipes[0].description, 'Household description');
	assert.equal(result.state.pantry.length, 2);
	assert.equal(result.state.recipes.length, base.recipes.length - 1);
	assert.equal(base.pantry.length, 0);
});

test('competing edits and delete-versus-edit require an explicit choice', () => {
	const base = createNewUserState();
	const local = structuredClone(base),
		remote = structuredClone(base);
	local.preferences.maxTime = 20;
	remote.preferences.maxTime = 60;
	remote.recipes.shift();
	local.recipes[0].title = 'Keep this recipe';
	const result = mergeKitchenStates(base, local, remote);
	assert.equal(result.conflicts.length, 2);
	assert.equal(mergeKitchenStates(base, local, remote, 'local').state.preferences.maxTime, 20);
	assert.equal(
		mergeKitchenStates(base, local, remote, 'local').state.recipes.find(
			(recipe) => recipe.id === base.recipes[0].id
		)?.title,
		'Keep this recipe'
	);
	assert.equal(
		mergeKitchenStates(base, local, remote, 'remote').state.recipes.length,
		remote.recipes.length
	);
});

test('concurrent recipe deletion and meal addition never creates orphaned plans', () => {
	const base = createNewUserState();
	const local = structuredClone(base),
		remote = structuredClone(base);
	local.meals.push({
		id: 'meal',
		date: '2026-10-22',
		slot: 'Dinner',
		recipeId: base.recipes[0].id,
		servings: 2
	});
	remote.recipes.shift();
	const pending = mergeKitchenStates(base, local, remote);
	assert.ok(pending.conflicts.length);
	assert.equal(pending.state.meals[0]?.id, 'meal');
	assert.ok(pending.state.recipes.some((recipe) => recipe.id === pending.state.meals[0].recipeId));
	const resolved = mergeKitchenStates(base, local, remote, 'local').state;
	assert.ok(resolved.recipes.some((recipe) => recipe.id === resolved.meals[0].recipeId));
	assert.equal(mergeKitchenStates(base, local, remote, 'remote').state.meals.length, 0);
	const conflict = mergeKitchenStates(base, local, remote).conflicts.find((item) =>
		item.path.endsWith('.recipeId')
	);
	assert.equal(conflict?.local, `Meal planned; recipe available: ${base.recipes[0].title}`);
	assert.equal(conflict?.remote, 'Meal not planned; recipe removed');

	const oppositeLocal = structuredClone(base),
		oppositeRemote = structuredClone(base);
	oppositeLocal.recipes.shift();
	oppositeRemote.meals.push({
		id: 'remote-meal',
		date: '2026-10-22',
		slot: 'Dinner',
		recipeId: base.recipes[0].id,
		servings: 2
	});
	const oppositeConflict = mergeKitchenStates(base, oppositeLocal, oppositeRemote).conflicts.find(
		(item) => item.path.endsWith('.recipeId')
	);
	assert.equal(oppositeConflict?.local, 'Meal not planned; recipe removed');
	assert.equal(
		oppositeConflict?.remote,
		`Meal planned; recipe available: ${base.recipes[0].title}`
	);
});

test('concurrent equal pantry deductions conflict, while identical snapshots remain idempotent', async () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'flour', quantity: 1, unit: 'cup' }];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 2, unit: 'cup', category: 'Pantry' }];
	base.meals = [
		{ id: 'meal-one', date: '2026-10-22', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'meal-two', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	const local = completeMeal(
		structuredClone(base),
		'meal-one',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00.000Z')
	);
	const remote = completeMeal(
		structuredClone(base),
		'meal-two',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-23T18:00:00.000Z')
	);
	const result = mergeKitchenStates(base, local, remote);
	assert.equal(result.state.pantry[0].quantity, 1);
	assert.deepEqual(
		result.state.meals
			.filter((meal) => meal.completedAt)
			.map((meal) => meal.id)
			.sort(),
		['meal-one', 'meal-two']
	);
	assert.ok(result.conflicts.some((item) => item.path === 'kitchen.pantry[flour].quantity'));
	let writes = 0;
	const blocked = await syncPendingKitchenJournal(
		[
			{
				writerId: 'legacy-main',
				pending: { userId: 'a', householdId: 'home', base, local, etag: 'old', updatedAt: 0 },
				keys: []
			}
		],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({ state: remote, etag: 'current', userId: 'a', householdId: 'home' }),
			put: async (state) => {
				writes += 1;
				return { state, etag: 'saved' };
			}
		}
	);
	assert.equal(blocked.saved, false);
	assert.equal(writes, 0);
	assert.ok(blocked.conflicts.some((item) => item.path === 'kitchen.pantry[flour].quantity'));

	const identicalRetry = mergeKitchenStates(base, local, structuredClone(local));
	assert.equal(identicalRetry.conflicts.length, 0);
	assert.equal(identicalRetry.state.pantry[0].quantity, 1);
});

test('sync retries a changing ETag without losing independent remote edits', async () => {
	const base = createNewUserState(),
		local = structuredClone(base),
		remote = structuredClone(base);
	local.preferences.maxTime = 20;
	let writes = 0;
	const result = await syncPendingKitchenJournal(
		[
			{
				writerId: 'legacy-main',
				pending: { userId: 'a', householdId: 'h', base, local, etag: 'old', updatedAt: 0 },
				keys: []
			}
		],
		{
			identity: { userId: 'a', householdId: 'h' },
			get: async () => ({ state: remote, etag: `v${writes}`, userId: 'a', householdId: 'h' }),
			put: async (state, etag) => {
				assert.equal(etag, `v${writes}`);
				writes += 1;
				if (writes === 1) {
					remote.preferences.allergies = 'peanuts';
					throw Object.assign(new Error('Changed'), { status: 412 });
				}
				return { state, etag: 'saved' };
			}
		}
	);
	assert.equal(result.state.preferences.maxTime, 20);
	assert.equal(result.state.preferences.allergies, 'peanuts');
	assert.equal(writes, 2);
});

test('sync never writes unresolved conflicts', async () => {
	const base = createNewUserState(),
		local = structuredClone(base),
		remote = structuredClone(base);
	local.preferences.maxTime = 20;
	remote.preferences.maxTime = 60;
	let writes = 0;
	const result = await syncPendingKitchenJournal(
		[
			{
				writerId: 'legacy-main',
				pending: { userId: 'a', householdId: 'h', base, local, etag: 'old', updatedAt: 0 },
				keys: []
			}
		],
		{
			identity: { userId: 'a', householdId: 'h' },
			get: async () => ({ state: remote, etag: 'new', userId: 'a', householdId: 'h' }),
			put: async (state) => {
				writes += 1;
				return { state, etag: 'saved' };
			}
		}
	);
	assert.equal(result.saved, false);
	assert.equal(writes, 0);
	assert.equal(result.conflicts.length, 1);
});

test('sync rejects pending snapshots from another account or household before any request', async () => {
	const base = createNewUserState();
	let reads = 0;
	let writes = 0;
	const transport = {
		identity: { userId: 'b', householdId: 'new-home' },
		get: async () => {
			reads += 1;
			return {
				state: base,
				etag: 'current',
				userId: 'b',
				householdId: 'new-home'
			};
		},
		put: async (state: typeof base) => {
			writes += 1;
			return { state, etag: 'saved' };
		}
	};
	await assert.rejects(
		() =>
			syncPendingKitchenJournal(
				[
					{
						writerId: 'legacy-main',
						pending: {
							userId: 'a',
							householdId: 'old-home',
							base,
							local: base,
							etag: 'old',
							updatedAt: 0
						},
						keys: []
					}
				],
				transport
			),
		{ status: 409 }
	);
	assert.equal(reads, 0);
	assert.equal(writes, 0);
});

test('sync rejects a GET response for another identity before writing', async () => {
	const base = createNewUserState();
	let writes = 0;
	await assert.rejects(
		() =>
			syncPendingKitchenJournal(
				[
					{
						writerId: 'legacy-main',
						pending: {
							userId: 'a',
							householdId: 'home',
							base,
							local: structuredClone(base),
							etag: 'old',
							updatedAt: 0
						},
						keys: []
					}
				],
				{
					identity: { userId: 'a', householdId: 'home' },
					get: async () => ({
						state: base,
						etag: 'current',
						userId: 'a',
						householdId: 'other-home'
					}),
					put: async (state) => {
						writes += 1;
						return { state, etag: 'saved' };
					}
				}
			),
		{ status: 409 }
	);
	assert.equal(writes, 0);
});

test('sync rechecks its identity after GET before PUT', async () => {
	const base = createNewUserState();
	const identity = { userId: 'a', householdId: 'home' };
	let writes = 0;
	await assert.rejects(
		() =>
			syncPendingKitchenJournal(
				[
					{
						writerId: 'legacy-main',
						pending: {
							userId: 'a',
							householdId: 'home',
							base,
							local: structuredClone(base),
							etag: 'old',
							updatedAt: 0
						},
						keys: []
					}
				],
				{
					identity,
					get: async () => {
						identity.userId = 'b';
						return {
							state: base,
							etag: 'current',
							userId: 'a',
							householdId: 'home'
						};
					},
					put: async (state) => {
						writes += 1;
						return { state, etag: 'saved' };
					}
				}
			),
		{ status: 409 }
	);
	assert.equal(writes, 0);
});

test('readPendingJournal quarantines unreadable or invalid slots under isolated keys and keeps valid edits', () => {
	const values = new Map<string, string>();
	const storage = {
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
	const userA = { id: 'user:a', householdId: 'home:a', name: 'A', email: 'a@example.test' };
	const userOtherHome = { ...userA, householdId: 'home:b' };
	const base = createNewUserState();
	const validLocal = structuredClone(base);
	validLocal.pantry.push({
		id: 'olive-oil',
		name: 'olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	writePendingJournal(storage, {
		userId: userA.id,
		householdId: userA.householdId,
		base,
		local: validLocal,
		etag: 'v1',
		createdAt: 10,
		updatedAt: 20,
		writerId: 'tab-valid',
		writeId: 'w1'
	});
	writePendingJournal(storage, {
		userId: userOtherHome.id,
		householdId: userOtherHome.householdId,
		base,
		local: validLocal,
		etag: 'v1',
		createdAt: 10,
		updatedAt: 20,
		writerId: 'tab-other-home',
		writeId: 'w2'
	});

	const prefixA = `flavorithm-pending-journal:v1:${encodeURIComponent(userA.id)}:${encodeURIComponent(userA.householdId)}:`;
	const quarantineA = `flavorithm-quarantined-journal:v1:${encodeURIComponent(userA.id)}:${encodeURIComponent(userA.householdId)}:`;
	storage.setItem(`${prefixA}tab-corrupt`, '{broken-json');

	const invalidLocal = structuredClone(base);
	(invalidLocal.pantry as unknown[]).push({
		id: 'bad',
		name: 'salt',
		quantity: null,
		unit: 'tsp',
		category: 'Spices'
	});
	storage.setItem(
		`${prefixA}tab-invalid`,
		JSON.stringify({
			userId: userA.id,
			householdId: userA.householdId,
			base,
			local: invalidLocal,
			etag: 'v1',
			updatedAt: 25,
			writerId: 'tab-invalid'
		})
	);
	storage.setItem(
		`${prefixA}tab-mismatch`,
		JSON.stringify({
			userId: userA.id,
			householdId: userA.householdId,
			base,
			local: validLocal,
			etag: 'v1',
			updatedAt: 30,
			writerId: 'different-writer'
		})
	);

	const loaded = readPendingJournal(storage, userA);
	assert.equal(loaded.records.length, 1);
	assert.equal(loaded.records[0].writerId, 'tab-valid');
	assert.match(loaded.error, /quarantined/);
	assert.equal(storage.getItem(`${prefixA}tab-corrupt`), null);
	assert.equal(storage.getItem(`${prefixA}tab-invalid`), null);
	assert.equal(storage.getItem(`${prefixA}tab-mismatch`), null);
	assert.equal(storage.getItem(`${quarantineA}tab-corrupt`), '{broken-json');
	assert.ok(storage.getItem(`${quarantineA}tab-invalid`)?.includes('"quantity":null'));
	assert.ok(storage.getItem(`${quarantineA}tab-mismatch`)?.includes('different-writer'));

	const otherHomeLoaded = readPendingJournal(storage, userOtherHome);
	assert.equal(otherHomeLoaded.records.length, 1);
	assert.equal(otherHomeLoaded.error, '');
	assert.equal(
		[...values.keys()].some((k) =>
			k.startsWith(
				`flavorithm-quarantined-journal:v1:${encodeURIComponent(userOtherHome.id)}:${encodeURIComponent(userOtherHome.householdId)}:`
			)
		),
		false
	);
});

test('isKitchenState shares the server appState schema without drift', async () => {
	process.env.FLAVORITHM_DB_PATH ??= ':memory:';
	const { validateAppState } = await import('../src/lib/server/db.ts');

	const starter = createInitialState();
	starter.recipes[0].sampleSaved = true;
	starter.preferences.usePersonalAI = true;
	assert.equal(isKitchenState(starter), true);
	assert.deepEqual(validateAppState(starter), starter);

	const valid = createNewUserState();
	valid.recipes.push({
		...starter.recipes[0],
		id: 'cover-recipe',
		image: `/api/recipe-covers/${'a'.repeat(64)}`,
		importNotes: ['a'.repeat(300)],
		sampleSaved: false
	});
	valid.pantry.push({
		id: 'sample-pantry',
		name: 'garlic',
		quantity: 3,
		unit: 'clove',
		category: 'Produce',
		sample: true
	});
	valid.shopping.push({
		id: 'sample-shop',
		name: 'lemons',
		quantity: 2,
		unit: 'piece',
		checked: false
	});
	valid.meals.push({
		id: 'sample-meal',
		date: '2026-04-01',
		slot: 'Dinner',
		recipeId: 'cover-recipe',
		servings: 2,
		sample: true
	});
	valid.preferences.reasoning = { effort: 'xhigh', enabled: true, budgetTokens: 1024 };
	assert.equal(isKitchenState(valid), true);
	assert.deepEqual(validateAppState(valid), valid);
	assert.deepEqual(validateKitchenState(valid), valid);

	const badCover = structuredClone(valid);
	badCover.recipes[0].image = `/recipe-covers/${'a'.repeat(64)}`;
	assert.equal(isKitchenState(badCover), false);
	assert.equal(validateAppState(badCover), null);

	const badNote = structuredClone(valid);
	badNote.recipes[0].importNotes = ['a'.repeat(301)];
	assert.equal(isKitchenState(badNote), false);
	assert.equal(validateAppState(badNote), null);

	const badEffort = structuredClone(valid);
	badEffort.preferences.reasoning = { effort: 'x-high' };
	assert.equal(isKitchenState(badEffort), false);
	assert.equal(validateAppState(badEffort), null);

	for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		const badNumber = structuredClone(valid);
		badNumber.recipes[0].nutrition.calories = nonFinite;
		assert.equal(isKitchenState(badNumber), false);
		assert.equal(validateAppState(badNumber), null);
	}
});

test('quarantine slots bound suffix and payload growth and expose entries for backup recovery', () => {
	const values = new Map<string, string>();
	const storage = {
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
	const user = { id: 'user-q', householdId: 'home-q', name: 'Q', email: 'q@example.test' };
	const pendingPrefix = `flavorithm-pending-journal:v1:${user.id}:${user.householdId}:`;
	const quarantinePrefix = `flavorithm-quarantined-journal:v1:${user.id}:${user.householdId}:`;

	for (let round = 1; round <= MAX_QUARANTINED_JOURNAL_ENTRIES + 4; round += 1) {
		storage.setItem(`${pendingPrefix}same-slot`, JSON.stringify({ round, broken: true }));
		const loaded = readPendingJournal(storage, user);
		assert.match(loaded.error, /quarantined/);
	}

	const oversizedPayload = `{"corrupt":"${'x'.repeat(300_000)}"}`;
	storage.setItem(`${pendingPrefix}huge-slot`, oversizedPayload);
	readPendingJournal(storage, user);

	const quarantinedKeys = [...values.keys()].filter((entry) => entry.startsWith(quarantinePrefix));
	assert.ok(quarantinedKeys.length <= MAX_QUARANTINED_JOURNAL_ENTRIES);
	for (const keyName of quarantinedKeys) {
		const suffix = keyName.slice(quarantinePrefix.length);
		assert.doesNotMatch(suffix, /:\d{10,}$/);
	}

	const entries = readQuarantinedJournal(storage, user);
	assert.equal(entries.length, quarantinedKeys.length);
	const huge = entries.find((entry) => entry.slot.startsWith('huge-slot'));
	assert.ok(huge);
	assert.equal(huge.raw, oversizedPayload);
	assert.equal(storage.getItem(`${pendingPrefix}huge-slot`), null);
	assert.deepEqual(huge.parsed, JSON.parse(oversizedPayload));
	const parsedEntry = entries.find((entry) => entry.parsed !== undefined);
	assert.ok(parsedEntry);
});

test('legacy stored recipes in journal base or server state heal without blocking valid edits', async () => {
	const values = new Map<string, string>();
	const storage = {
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
	const user = { id: 'legacy-u', householdId: 'legacy-h', name: 'L', email: 'l@example.test' };
	const legacyBase = createInitialState();
	legacyBase.recipes[0].image = 'http://legacy.example/soup.jpg';
	legacyBase.recipes[0].importNotes = ['n'.repeat(340)];
	(legacyBase.preferences as Record<string, unknown>).connectionId = 'host-chatgpt';
	legacyBase.preferences.reasoning = { effort: 'invalid-legacy' };

	const validLocal = structuredClone(legacyBase);
	validLocal.pantry.push({
		id: 'chickpeas',
		name: 'chickpeas',
		quantity: 2,
		unit: 'can',
		category: 'Pantry'
	});
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base: legacyBase,
		local: validLocal,
		etag: 'v1',
		createdAt: 1,
		updatedAt: 2,
		writerId: 'tab-legacy',
		writeId: 'w-legacy'
	});

	const loaded = readPendingJournal(storage, user);
	assert.equal(loaded.error, '');
	assert.equal(loaded.records.length, 1);
	assert.equal(isKitchenState(loaded.records[0].pending.local), true);

	const remoteWithLegacy = structuredClone(legacyBase);
	remoteWithLegacy.shopping.push({
		id: 'bread',
		name: 'sourdough',
		quantity: 1,
		unit: 'loaf',
		checked: false
	});

	let uploaded: unknown = null;
	const synced = await syncPendingKitchenJournal(loaded.records, {
		identity: { userId: user.id, householdId: user.householdId },
		get: async () => ({
			state: remoteWithLegacy,
			etag: 'v2',
			userId: user.id,
			householdId: user.householdId
		}),
		put: async (state) => {
			const validated = validateKitchenState(state);
			assert.ok(validated);
			uploaded = validated;
			return { state: validated, etag: 'v3' };
		}
	});
	assert.equal(synced.saved, true);
	assert.ok(uploaded);
	assert.equal(synced.state.recipes[0].image, '');
	assert.equal(synced.state.recipes[0].importNotes?.[0].length, 300);
	assert.equal(
		synced.state.pantry.some((item) => item.id === 'chickpeas'),
		true
	);
	assert.equal(
		synced.state.shopping.some((item) => item.id === 'bread'),
		true
	);
});

test('prefer syncs pin If-Match to reviewedEtag and halt without PUT when GET returns a newer ETag', async () => {
	const base = createNewUserState();
	base.pantry = [
		{ id: 'milk', name: 'milk', quantity: 1, unit: 'carton', category: 'Dairy' },
		{ id: 'eggs', name: 'eggs', quantity: 12, unit: 'piece', category: 'Dairy' }
	];
	const local = structuredClone(base);
	local.pantry[0].quantity = 2;
	local.pantry[1].quantity = 6;
	const remoteAtEtag3 = structuredClone(base);
	remoteAtEtag3.pantry[0].quantity = 4;
	remoteAtEtag3.pantry[1].quantity = 0;

	const record: PendingJournalRecord = {
		writerId: 'tab-1',
		pending: {
			userId: 'a',
			householdId: 'home',
			base,
			local,
			etag: 'etag-1',
			updatedAt: 1,
			writerId: 'tab-1'
		},
		keys: []
	};
	let puts = 0;
	const localChoiceResult = await syncPendingKitchenJournal(
		[record],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({
				state: structuredClone(remoteAtEtag3),
				etag: 'etag-3',
				userId: 'a',
				householdId: 'home'
			}),
			put: async (state) => {
				puts += 1;
				return { state, etag: 'etag-4' };
			}
		},
		'local',
		'etag-2'
	);
	assert.equal(puts, 0);
	assert.equal(localChoiceResult.saved, false);
	assert.equal(localChoiceResult.staleEtag, true);
	assert.equal(localChoiceResult.etag, 'etag-3');
	assert.deepEqual(localChoiceResult.conflicts.map((item) => item.path).sort(), [
		'kitchen.pantry[eggs].quantity',
		'kitchen.pantry[milk].quantity'
	]);

	const journalResult = await syncPendingKitchenJournal(
		[record],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({
				state: structuredClone(remoteAtEtag3),
				etag: 'etag-3',
				userId: 'a',
				householdId: 'home'
			}),
			put: async (state) => {
				puts += 1;
				return { state, etag: 'etag-4' };
			}
		},
		'remote',
		'etag-2'
	);
	assert.equal(puts, 0);
	assert.equal(journalResult.saved, false);
	assert.equal(journalResult.staleEtag, true);
	assert.equal(journalResult.etag, 'etag-3');
	assert.equal(journalResult.conflicts.length, 2);
});

test('prefer syncs skip 412 retries and recompute conflicts against the latest server state', async () => {
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 20;
	local.preferences.allergies = 'sesame';
	const reviewedRemote = structuredClone(base);
	reviewedRemote.preferences.maxTime = 60;
	const newerRemote = structuredClone(reviewedRemote);
	newerRemote.preferences.allergies = 'peanuts';

	const record: PendingJournalRecord = {
		writerId: 'tab-1',
		pending: {
			userId: 'a',
			householdId: 'home',
			base,
			local,
			etag: 'etag-1',
			updatedAt: 1,
			writerId: 'tab-1'
		},
		keys: []
	};
	let gets = 0;
	const putEtags: string[] = [];
	const result = await syncPendingKitchenJournal(
		[record],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => {
				gets += 1;
				return gets === 1
					? {
							state: structuredClone(reviewedRemote),
							etag: 'etag-2',
							userId: 'a',
							householdId: 'home'
						}
					: {
							state: structuredClone(newerRemote),
							etag: 'etag-3',
							userId: 'a',
							householdId: 'home'
						};
			},
			put: async (_state, etag) => {
				putEtags.push(etag);
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
		},
		'remote',
		'etag-2'
	);
	assert.deepEqual(putEtags, ['etag-2']);
	assert.equal(result.saved, false);
	assert.equal(result.staleEtag, true);
	assert.equal(result.etag, 'etag-3');
	assert.deepEqual(result.conflicts.map((item) => item.path).sort(), [
		'kitchen.preferences.allergies',
		'kitchen.preferences.maxTime'
	]);
});

test('mergePendingKitchenJournal anchors cross-tab conflict remote values to server state and preserves disjoint edits', () => {
	const base = createNewUserState();
	base.preferences.maxTime = 45;
	const tabA = structuredClone(base);
	tabA.preferences.maxTime = 25;
	tabA.pantry.push({ id: 'rice', name: 'rice', quantity: 2, unit: 'cup', category: 'Pantry' });
	const tabB = structuredClone(base);
	tabB.preferences.maxTime = 70;
	tabB.shopping.push({
		id: 'lemons',
		name: 'lemons',
		quantity: 3,
		unit: 'piece',
		checked: false
	});
	const remote = structuredClone(base);
	remote.pantry.push({ id: 'beans', name: 'beans', quantity: 1, unit: 'can', category: 'Pantry' });

	const records: PendingJournalRecord[] = [
		{
			writerId: 'tab-a',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: tabA,
				etag: 'etag-1',
				createdAt: 1,
				updatedAt: 1,
				writerId: 'tab-a'
			},
			keys: []
		},
		{
			writerId: 'tab-b',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: tabB,
				etag: 'etag-1',
				createdAt: 2,
				updatedAt: 2,
				writerId: 'tab-b'
			},
			keys: []
		}
	];

	const preview = mergePendingKitchenJournal(records, remote);
	assert.deepEqual(preview.conflicts, [
		{
			path: 'kitchen.preferences.maxTime',
			local: 70,
			remote: 45
		}
	]);
	assert.equal(preview.state.preferences.maxTime, 45);

	const chooseHousehold = mergePendingKitchenJournal(records, remote, 'remote');
	assert.equal(chooseHousehold.state.preferences.maxTime, 45);
	assert.deepEqual(chooseHousehold.state.pantry.map((item) => item.id).sort(), ['beans', 'rice']);
	assert.deepEqual(
		chooseHousehold.state.shopping.map((item) => item.id),
		['lemons']
	);

	const chooseMine = mergePendingKitchenJournal(records, remote, 'local');
	assert.equal(chooseMine.state.preferences.maxTime, 70);
	assert.deepEqual(chooseMine.state.pantry.map((item) => item.id).sort(), ['beans', 'rice']);
	assert.deepEqual(
		chooseMine.state.shopping.map((item) => item.id),
		['lemons']
	);

	const serverChanged = structuredClone(remote);
	serverChanged.preferences.maxTime = 60;
	const tripleConflict = mergePendingKitchenJournal(records, serverChanged);
	assert.deepEqual(tripleConflict.conflicts, [
		{
			path: 'kitchen.preferences.maxTime',
			local: 70,
			remote: 60
		}
	]);
});

test('syncPendingKitchenJournal sends optimistic PUT with 0 GETs when baseline and record ETags are confirmed', async () => {
	const base = createNewUserState();
	const local = structuredClone(base);
	local.shopping.push({
		id: 'optimistic-bread',
		name: 'sourdough',
		quantity: 1,
		unit: 'loaf',
		checked: true
	});
	const record: PendingJournalRecord = {
		writerId: 'tab-online',
		pending: {
			userId: 'a',
			householdId: 'home',
			base,
			local,
			etag: 'etag-confirmed',
			updatedAt: 10,
			writerId: 'tab-online'
		},
		keys: []
	};
	let gets = 0;
	const puts: Array<{ etag: string; shoppingIds: string[] }> = [];
	const result = await syncPendingKitchenJournal(
		[record],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => {
				gets += 1;
				throw new Error('Unexpected GET during uncontended optimistic save');
			},
			put: async (state, etag) => {
				puts.push({ etag, shoppingIds: state.shopping.map((item) => item.id) });
				return { state, etag: 'etag-next' };
			}
		},
		undefined,
		undefined,
		{
			baseline: { state: base, etag: 'etag-confirmed' }
		}
	);
	assert.equal(gets, 0);
	assert.deepEqual(puts, [{ etag: 'etag-confirmed', shoppingIds: ['optimistic-bread'] }]);
	assert.equal(result.saved, true);
	assert.equal(result.etag, 'etag-next');
	assert.equal(result.conflicts.length, 0);
});

test('syncPendingKitchenJournal fetches GET before PUT when pending records have null or empty ETag', async () => {
	for (const missingEtag of [null, '', '   '] as const) {
		const base = createNewUserState();
		const local = structuredClone(base);
		local.pantry.push({
			id: 'provisional-item',
			name: 'cumin',
			quantity: 1,
			unit: 'jar',
			category: 'Spices'
		});
		const remote = structuredClone(base);
		remote.shopping.push({
			id: 'household-item',
			name: 'limes',
			quantity: 4,
			unit: 'piece',
			checked: false
		});
		let gets = 0;
		const putEtags: string[] = [];
		const result = await syncPendingKitchenJournal(
			[
				{
					writerId: 'tab-provisional',
					pending: {
						userId: 'a',
						householdId: 'home',
						base,
						local,
						etag: missingEtag,
						updatedAt: 1,
						writerId: 'tab-provisional'
					},
					keys: []
				}
			],
			{
				identity: { userId: 'a', householdId: 'home' },
				get: async () => {
					gets += 1;
					return {
						state: structuredClone(remote),
						etag: 'etag-remote',
						userId: 'a',
						householdId: 'home'
					};
				},
				put: async (state, etag) => {
					putEtags.push(etag);
					return { state, etag: 'etag-saved' };
				}
			},
			undefined,
			undefined,
			{
				baseline: { state: base, etag: 'etag-baseline' }
			}
		);
		assert.equal(gets, 1);
		assert.deepEqual(putEtags, ['etag-remote']);
		assert.equal(result.saved, true);
		assert.deepEqual(
			result.state.pantry.map((item) => item.id),
			['provisional-item']
		);
		assert.deepEqual(
			result.state.shopping.map((item) => item.id),
			['household-item']
		);
	}
});

test('syncPendingKitchenJournal pauses cross-tab local conflicts via GET without sending an unreviewed PUT', async () => {
	const base = createNewUserState();
	const tabA = structuredClone(base);
	tabA.preferences.maxTime = 20;
	const tabB = structuredClone(base);
	tabB.preferences.maxTime = 55;
	const remote = structuredClone(base);
	remote.pantry.push({ id: 'oats', name: 'oats', quantity: 1, unit: 'bag', category: 'Grains' });
	let gets = 0;
	let puts = 0;
	const result = await syncPendingKitchenJournal(
		[
			{
				writerId: 'tab-a',
				pending: {
					userId: 'a',
					householdId: 'home',
					base,
					local: tabA,
					etag: 'etag-1',
					createdAt: 1,
					updatedAt: 1,
					writerId: 'tab-a'
				},
				keys: []
			},
			{
				writerId: 'tab-b',
				pending: {
					userId: 'a',
					householdId: 'home',
					base,
					local: tabB,
					etag: 'etag-1',
					createdAt: 2,
					updatedAt: 2,
					writerId: 'tab-b'
				},
				keys: []
			}
		],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => {
				gets += 1;
				return {
					state: structuredClone(remote),
					etag: 'etag-2',
					userId: 'a',
					householdId: 'home'
				};
			},
			put: async (state) => {
				puts += 1;
				return { state, etag: 'etag-3' };
			}
		},
		undefined,
		undefined,
		{ baseline: { state: base, etag: 'etag-1' } }
	);
	assert.equal(gets, 1);
	assert.equal(puts, 0);
	assert.equal(result.saved, false);
	assert.equal(result.etag, 'etag-2');
	assert.equal(result.conflicts.length, 1);
	assert.equal(result.conflicts[0].path, 'kitchen.preferences.maxTime');
});

test('optimistic routine sync retries HTTP 412 up to twice and throws after exhausting retries', async () => {
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 25;

	// Case 1: Initial optimistic PUT hits 412, retry 1 hits 412, retry 2 succeeds (2 GETs, 3 PUTs).
	const remote = structuredClone(base);
	let gets = 0;
	const putEtags: string[] = [];
	const recovered = await syncPendingKitchenJournal(
		[
			{
				writerId: 'tab-1',
				pending: {
					userId: 'a',
					householdId: 'home',
					base,
					local,
					etag: 'etag-1',
					updatedAt: 1,
					writerId: 'tab-1'
				},
				keys: []
			}
		],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => {
				gets += 1;
				if (gets === 1) {
					remote.pantry = [
						{ id: 'garlic', name: 'garlic', quantity: 3, unit: 'clove', category: 'Produce' }
					];
					return {
						state: structuredClone(remote),
						etag: 'etag-2',
						userId: 'a',
						householdId: 'home'
					};
				}
				remote.shopping = [
					{ id: 'pasta', name: 'pasta', quantity: 1, unit: 'box', checked: false }
				];
				return {
					state: structuredClone(remote),
					etag: 'etag-3',
					userId: 'a',
					householdId: 'home'
				};
			},
			put: async (state, etag) => {
				putEtags.push(etag);
				if (putEtags.length < 3) {
					throw Object.assign(new Error('Precondition Failed'), { status: 412 });
				}
				return { state, etag: 'etag-4' };
			}
		},
		undefined,
		undefined,
		{ baseline: { state: base, etag: 'etag-1' } }
	);
	assert.equal(gets, 2);
	assert.deepEqual(putEtags, ['etag-1', 'etag-2', 'etag-3']);
	assert.equal(recovered.saved, true);
	assert.equal(recovered.state.preferences.maxTime, 25);
	assert.deepEqual(
		recovered.state.pantry.map((item) => item.id),
		['garlic']
	);
	assert.deepEqual(
		recovered.state.shopping.map((item) => item.id),
		['pasta']
	);

	// Case 2: Optimistic PUT + 2 retries all hit 412 -> throws 412 after 2 GETs and 3 PUTs.
	let exhaustedGets = 0;
	let exhaustedPuts = 0;
	await assert.rejects(
		() =>
			syncPendingKitchenJournal(
				[
					{
						writerId: 'tab-1',
						pending: {
							userId: 'a',
							householdId: 'home',
							base,
							local,
							etag: 'etag-1',
							updatedAt: 1,
							writerId: 'tab-1'
						},
						keys: []
					}
				],
				{
					identity: { userId: 'a', householdId: 'home' },
					get: async () => {
						exhaustedGets += 1;
						return {
							state: structuredClone(remote),
							etag: `etag-${exhaustedGets + 1}`,
							userId: 'a',
							householdId: 'home'
						};
					},
					put: async () => {
						exhaustedPuts += 1;
						throw Object.assign(new Error('Precondition Failed'), { status: 412 });
					}
				},
				undefined,
				undefined,
				{ baseline: { state: base, etag: 'etag-1' } }
			),
		{ status: 412 }
	);
	assert.equal(exhaustedGets, 2);
	assert.equal(exhaustedPuts, 3);
});

test('prefer resolution with reviewedState sends resolved PUT directly and refreshes conflicts via 1 GET on 412', async () => {
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 20;
	const reviewedState = structuredClone(base);
	reviewedState.preferences.maxTime = 60;
	reviewedState.pantry.push({
		id: 'beans',
		name: 'beans',
		quantity: 2,
		unit: 'can',
		category: 'Pantry'
	});
	const record: PendingJournalRecord = {
		writerId: 'tab-1',
		pending: {
			userId: 'a',
			householdId: 'home',
			base,
			local,
			etag: 'etag-1',
			updatedAt: 1,
			writerId: 'tab-1'
		},
		keys: []
	};

	let directGets = 0;
	const directPuts: Array<{ etag: string; maxTime: number; pantryIds: string[] }> = [];
	const saved = await syncPendingKitchenJournal(
		[record],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => {
				directGets += 1;
				throw new Error('Unexpected GET during reviewed conflict resolution');
			},
			put: async (state, etag) => {
				directPuts.push({
					etag,
					maxTime: state.preferences.maxTime,
					pantryIds: state.pantry.map((item) => item.id)
				});
				return { state, etag: 'etag-3' };
			}
		},
		'local',
		'etag-2',
		{ reviewedState }
	);
	assert.equal(directGets, 0);
	assert.deepEqual(directPuts, [{ etag: 'etag-2', maxTime: 20, pantryIds: ['beans'] }]);
	assert.equal(saved.saved, true);
	assert.equal(saved.etag, 'etag-3');

	const latestRemote = structuredClone(reviewedState);
	latestRemote.preferences.allergies = 'sesame';
	let staleGets = 0;
	const stalePutEtags: string[] = [];
	const stale = await syncPendingKitchenJournal(
		[record],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => {
				staleGets += 1;
				return {
					state: structuredClone(latestRemote),
					etag: 'etag-3',
					userId: 'a',
					householdId: 'home'
				};
			},
			put: async (_state, etag) => {
				stalePutEtags.push(etag);
				throw Object.assign(new Error('Precondition Failed'), { status: 412 });
			}
		},
		'remote',
		'etag-2',
		{ reviewedState }
	);
	assert.equal(staleGets, 1);
	assert.deepEqual(stalePutEtags, ['etag-2']);
	assert.equal(stale.saved, false);
	assert.equal(stale.staleEtag, true);
	assert.equal(stale.etag, 'etag-3');
	assert.equal(stale.conflicts.length, 1);
});

test('syncPendingKitchenJournal verifies identity around optimistic PUT', async () => {
	const base = createNewUserState();
	const local = structuredClone(base);
	local.preferences.maxTime = 20;
	const identity = { userId: 'a', householdId: 'home' };
	await assert.rejects(
		() =>
			syncPendingKitchenJournal(
				[
					{
						writerId: 'tab-1',
						pending: {
							userId: 'a',
							householdId: 'home',
							base,
							local,
							etag: 'etag-1',
							updatedAt: 1,
							writerId: 'tab-1'
						},
						keys: []
					}
				],
				{
					identity,
					get: async () => {
						throw new Error('Unexpected GET');
					},
					put: async (state) => {
						identity.householdId = 'switched-home';
						return { state, etag: 'etag-2' };
					}
				},
				undefined,
				undefined,
				{ baseline: { state: base, etag: 'etag-1' } }
			),
		{ status: 409 }
	);
});

test('uncontended optimistic save against /api/state runs 0 GETs, 1 PUT, 11 SQLite statements, and 1 server safeParse pass', async () => {
	process.env.FLAVORITHM_DB_PATH ??= ':memory:';
	const { DatabaseSync } = await import('node:sqlite');
	const { appStateSchema } = await import('../src/lib/state-schema.ts');
	const backend = await import('../src/lib/server/db.ts');
	const route = await import('../src/routes/api/state/+server.ts');

	const { user, token: sessionToken } = await backend.registerUser(
		'Optimistic Cook',
		`optimistic-${Date.now()}@example.test`,
		'a sufficiently long password'
	);
	const initialGet = await route.GET({
		locals: { user: backend.getUserFromSession(sessionToken) }
	} as never);
	assert.equal(initialGet.status, 200);
	const initialPayload = (await initialGet.json()) as {
		state: ReturnType<typeof createNewUserState>;
		userId: string;
		householdId: string;
	};
	const initialEtag = initialGet.headers.get('etag');
	assert.ok(initialEtag);

	const edited = structuredClone(initialPayload.state);
	edited.shopping.push({
		id: 'milk-1',
		name: 'whole milk',
		quantity: 1,
		unit: 'gallon',
		checked: true
	});
	const record: PendingJournalRecord = {
		writerId: 'tab-perf',
		pending: {
			userId: user.id,
			householdId: user.householdId,
			base: initialPayload.state,
			local: edited,
			etag: initialEtag,
			updatedAt: Date.now(),
			writerId: 'tab-perf'
		},
		keys: []
	};

	const originalPrepare = DatabaseSync.prototype.prepare;
	const originalSafeParse = appStateSchema.safeParse.bind(appStateSchema);
	let sqliteStatements = 0;
	let serverSafeParses = 0;
	let inServerRoute = false;
	let getCalls = 0;
	let putCalls = 0;

	DatabaseSync.prototype.prepare = function (sql: string) {
		const stmt = originalPrepare.call(this, sql);
		for (const method of ['get', 'all', 'run'] as const) {
			const orig = stmt[method].bind(stmt) as (...args: unknown[]) => unknown;
			stmt[method] = ((...args: unknown[]) => {
				if (inServerRoute) sqliteStatements += 1;
				return orig(...args);
			}) as never;
		}
		return stmt;
	};
	appStateSchema.safeParse = ((value: unknown) => {
		if (inServerRoute) serverSafeParses += 1;
		return originalSafeParse(value);
	}) as typeof appStateSchema.safeParse;

	try {
		const synced = await syncPendingKitchenJournal(
			[record],
			{
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => {
					getCalls += 1;
					inServerRoute = true;
					try {
						const sessionUser = backend.getUserFromSession(sessionToken);
						const res = await route.GET({ locals: { user: sessionUser } } as never);
						const body = await res.json();
						return {
							state: body.state,
							etag: res.headers.get('etag') || '',
							userId: body.userId,
							householdId: body.householdId
						};
					} finally {
						inServerRoute = false;
					}
				},
				put: async (state, etag) => {
					putCalls += 1;
					inServerRoute = true;
					try {
						const sessionUser = backend.getUserFromSession(sessionToken);
						const res = await route.PUT({
							locals: { user: sessionUser },
							request: new Request('https://flavorithm.example/api/state', {
								method: 'PUT',
								headers: {
									origin: 'https://flavorithm.example',
									'content-type': 'application/json',
									'if-match': etag
								},
								body: JSON.stringify({
									state,
									expectedUserId: user.id,
									expectedHouseholdId: user.householdId
								})
							})
						} as never);
						const body = await res.json();
						if (!res.ok) {
							throw Object.assign(new Error(body.error || 'Save failed'), { status: res.status });
						}
						return { state: body.state, etag: res.headers.get('etag') || '' };
					} finally {
						inServerRoute = false;
					}
				}
			},
			undefined,
			undefined,
			{ baseline: { state: initialPayload.state, etag: initialEtag } }
		);

		assert.equal(synced.saved, true);
		assert.equal(getCalls, 0);
		assert.equal(putCalls, 1);
		assert.equal(sqliteStatements, 11);
		assert.equal(serverSafeParses, 1);
		assert.equal(synced.state.shopping[0]?.id, 'milk-1');
	} finally {
		DatabaseSync.prototype.prepare = originalPrepare;
		appStateSchema.safeParse = originalSafeParse;
	}
});

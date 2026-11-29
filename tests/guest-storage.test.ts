import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import {
	clearGuestData,
	clearGuestKitchen,
	migrateGuestKitchenOnSignup,
	quarantineLegacyKitchen,
	sanitizeKitchenState
} from '../src/lib/guest-storage.ts';
import {
	clearSampleData,
	hasSampleData,
	promoteSampleIngredient
} from '../src/lib/kitchen-workflows.ts';
import type { AppState, User } from '../src/lib/types.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const backendModulePath: string = '../src/lib/server/db.ts';
const { validateAppState } = await import(backendModulePath);

function memoryStorage(values: Map<string, string>) {
	return {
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

test('legacy data is backed up separately and never becomes a guest kitchen', () => {
	const values = new Map([['flavorithm-kitchen', '{"private":"legacy"}']]);
	quarantineLegacyKitchen(memoryStorage(values));
	assert.equal(values.get('flavorithm-legacy-kitchen-backup'), '{"private":"legacy"}');
	assert.equal(values.has('flavorithm-kitchen'), false);
	assert.equal(values.has('flavorithm-guest-kitchen'), false);
});

test('quota errors and an older distinct backup never destroy the only legacy copy', () => {
	const values = new Map([['flavorithm-kitchen', 'new legacy snapshot']]);
	quarantineLegacyKitchen({
		...memoryStorage(values),
		setItem: () => {
			throw new Error('Quota exceeded');
		}
	});
	assert.equal(values.get('flavorithm-kitchen'), 'new legacy snapshot');
	values.set('flavorithm-legacy-kitchen-backup', 'older snapshot');
	quarantineLegacyKitchen(memoryStorage(values));
	assert.equal(values.get('flavorithm-kitchen'), 'new legacy snapshot');
	assert.equal(values.get('flavorithm-legacy-kitchen-backup'), 'older snapshot');
});

test('clearGuestKitchen and clearGuestData remove only guest keys and tolerate storage errors', () => {
	const values = new Map([
		['flavorithm-guest-kitchen', '{"pantry":["eggs"]}'],
		['flavorithm-started', 'yes'],
		['flavorithm-last-account', '{"id":"user-1"}'],
		['flavorithm-legacy-kitchen-backup', '{"legacy":true}']
	]);
	clearGuestKitchen(memoryStorage(values));
	assert.equal(values.has('flavorithm-guest-kitchen'), false);
	assert.equal(values.get('flavorithm-started'), 'yes');

	values.set('flavorithm-guest-kitchen', '{"pantry":["milk"]}');
	clearGuestData(memoryStorage(values));
	assert.equal(values.has('flavorithm-guest-kitchen'), false);
	assert.equal(values.has('flavorithm-started'), false);
	assert.equal(values.get('flavorithm-last-account'), '{"id":"user-1"}');
	assert.equal(values.get('flavorithm-legacy-kitchen-backup'), '{"legacy":true}');

	assert.doesNotThrow(() =>
		clearGuestData({
			removeItem: () => {
				throw new Error('Storage restricted');
			}
		})
	);
});

test('sanitizeKitchenState preserves valid states and clamps corrupt guest fields to server bounds', () => {
	const initial = createInitialState();
	assert.equal(JSON.stringify(sanitizeKitchenState(initial)), JSON.stringify(initial));
	const newUser = createNewUserState();
	assert.equal(JSON.stringify(sanitizeKitchenState(newUser)), JSON.stringify(newUser));

	const corrupted = {
		pantry: [
			{
				id: '',
				name: `  ${'o'.repeat(250)}  `,
				quantity: null,
				unit: '',
				category: 'c'.repeat(140),
				expires: ` ${'2026-12-01'.padEnd(80, 'x')} `
			},
			{
				id: 'neg',
				name: 'garlic',
				quantity: -12,
				unit: 'u'.repeat(60),
				category: 'Produce'
			},
			{
				id: 'huge',
				name: 'flour',
				quantity: 9_000_000,
				unit: 'g',
				category: 'Pantry'
			},
			{
				id: 'blank-name',
				name: '   ',
				quantity: 2,
				unit: 'cup',
				category: 'Pantry'
			},
			...Array.from({ length: 1_005 }, (_, i) => ({
				id: `extra-${i}`,
				name: `item-${i}`,
				quantity: 1,
				unit: 'piece',
				category: 'Pantry'
			}))
		],
		recipes: Array.from({ length: 260 }, (_, i) => ({
			id: `recipe-${i}`,
			title: i === 0 ? '   ' : `Recipe ${i}`,
			description: 'd'.repeat(12_000),
			image: i === 0 ? 'http://insecure.example.com/photo.jpg' : 'https://example.com/photo.jpg',
			time: i === 0 ? -15 : 500_000,
			servings: i === 0 ? 0 : 99_999,
			difficulty: 'e'.repeat(120),
			cuisine: 'f'.repeat(140),
			tags: Array.from({ length: 120 }, () => 't'.repeat(130)),
			ingredients: [
				{ name: '   ', quantity: 2, unit: 'cup' },
				{ name: 'n'.repeat(240), quantity: -4, unit: 'u'.repeat(60) },
				{ name: 'salt', quantity: 5_000_000, unit: 'g' }
			],
			steps: Array.from({ length: 210 }, () => 's'.repeat(10_500)),
			nutrition: {
				calories: null,
				fat: -5,
				saturatedFat: Number.NaN,
				sodium: 8_000_000,
				carbs: 40,
				fiber: Number.POSITIVE_INFINITY,
				sugar: -1,
				protein: 25
			},
			source: 'https://user:secret@example.com/private',
			importNotes: ['  ', 'a'.repeat(400)],
			rating: 9,
			saved: true
		})),
		meals: Array.from({ length: 1_010 }, (_, i) => ({
			id: `meal-${i}`,
			date: '2026-11-22'.padEnd(70, 'x'),
			slot: 'Dinner'.padEnd(130, 'x'),
			recipeId: 'recipe-0',
			servings: i === 0 ? null : 50_000,
			leftoverServings: i === 0 ? -3 : 40_000
		})),
		shopping: [
			{ id: 'blank', name: '   ', quantity: 1, unit: 'piece', checked: false },
			{
				id: 'milk',
				name: 'm'.repeat(240),
				quantity: null,
				unit: '',
				checked: 1,
				sourceKey: 'k'.repeat(250)
			},
			...Array.from({ length: 1_005 }, (_, i) => ({
				id: `shop-${i}`,
				name: `shop-${i}`,
				quantity: 2_000_000,
				unit: 'piece',
				checked: false
			}))
		],
		preferences: {
			diet: 'd'.repeat(250),
			allergies: 'a'.repeat(2_500),
			maxTime: Number.NaN,
			complexity: 'c'.repeat(130),
			cuisines: [
				'  ',
				'Italian',
				...Array.from({ length: 10 }, (_, i) => `c-${i}-${'x'.repeat(90)}`)
			],
			onboardingStatus: 'unknown',
			theme: '',
			dark: 'yes',
			provider: 'p'.repeat(130),
			model: 'm'.repeat(250),
			reasoning: {
				effort: 'INVALID EFFORT!',
				enabled: true,
				budgetTokens: 99_999.7
			},
			ratings: {
				'': 4,
				'recipe-0': 8,
				'recipe-1': -2,
				'recipe-2': null
			}
		}
	};

	const sanitized = sanitizeKitchenState(corrupted);
	assert.equal(sanitized.pantry.length, 1_000);
	assert.equal(sanitized.pantry[0].name.length, 200);
	assert.equal(sanitized.pantry[0].quantity, 0);
	assert.equal(sanitized.pantry[0].unit, 'piece');
	assert.equal(sanitized.pantry[1].quantity, 0);
	assert.equal(sanitized.pantry[1].unit.length, 40);
	assert.equal(sanitized.pantry[2].quantity, 1_000_000);
	assert.equal(sanitized.recipes.length, 250);
	assert.equal(sanitized.recipes[0].title, 'Untitled recipe');
	assert.equal(sanitized.recipes[0].image, '');
	assert.equal(sanitized.recipes[0].time, 0);
	assert.equal(sanitized.recipes[0].servings, 1);
	assert.equal(sanitized.recipes[0].nutrition.calories, 0);
	assert.equal(sanitized.recipes[0].nutrition.fat, 0);
	assert.equal(sanitized.recipes[0].nutrition.sodium, 1_000_000);
	assert.equal(sanitized.recipes[0].source, undefined);
	assert.equal(sanitized.recipes[0].rating, 5);
	assert.equal(sanitized.meals.length, 1_000);
	assert.equal(sanitized.meals[0].servings, 2);
	assert.equal(sanitized.meals[0].leftoverServings, 0);
	assert.equal(sanitized.meals[1].servings, 10_000);
	assert.equal(sanitized.meals[1].leftoverServings, 10_000);
	assert.equal(sanitized.shopping.length, 1_000);
	assert.equal(sanitized.shopping[0].quantity, 0);
	assert.equal(sanitized.shopping[0].unit, 'piece');
	assert.equal(sanitized.shopping[1].quantity, 1_000_000);
	assert.equal(sanitized.preferences.maxTime, 45);
	assert.equal(sanitized.preferences.cuisines?.length, 8);
	assert.equal(sanitized.preferences.reasoning?.effort, undefined);
	assert.equal(sanitized.preferences.reasoning?.budgetTokens, 32_768);
	assert.deepEqual(sanitized.preferences.ratings, { 'recipe-0': 5, 'recipe-1': 0 });

	const validated = validateAppState(sanitized);
	assert.ok(validated, 'validateAppState should accept any state produced by sanitizeKitchenState');
});

test('signup migration sanitizes guest state for immediate sync and retains journal offline', async () => {
	const user: User = {
		id: 'new-user',
		householdId: 'new-home',
		name: 'Ada Lovelace',
		email: 'ada@example.test'
	};
	const dirtyGuest = structuredClone(createInitialState()) as AppState;
	dirtyGuest.pantry[0].quantity = null as unknown as number;
	dirtyGuest.pantry.push({
		id: 'oversized-sugar',
		name: 'sugar',
		quantity: 5_000_000,
		unit: 'g',
		category: 'Baking'
	});
	dirtyGuest.shopping.push({
		id: 'neg-milk',
		name: 'milk',
		quantity: -2,
		unit: 'l',
		checked: false
	});

	let serverState = createNewUserState();
	let serverEtag = 'v1';
	let online = false;
	let currentState = structuredClone(dirtyGuest);
	let syncError = '';
	const storageValues = new Map<string, string>();
	const storage = memoryStorage(storageValues);

	const syncController = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = structuredClone(next);
		},
		onStatus: (status) => {
			syncError = status.error;
		},
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => {
				if (!online) throw new Error('Offline');
				return {
					state: structuredClone(serverState),
					etag: serverEtag,
					userId: user.id,
					householdId: user.householdId
				};
			},
			put: async (candidate, ifMatch) => {
				if (!online) throw new Error('Offline');
				const validated = validateAppState(candidate);
				if (!validated) {
					throw Object.assign(new Error('State data is invalid or too large'), { status: 400 });
				}
				if (ifMatch && ifMatch !== serverEtag) {
					throw Object.assign(new Error('Precondition failed'), { status: 412 });
				}
				serverState = structuredClone(validated);
				serverEtag = 'v2';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});

	const offlineMigration = await migrateGuestKitchenOnSignup({
		guestState: dirtyGuest,
		loadInitialState: async () => {
			throw new Error('Offline during signup');
		},
		adoptBaseline: (baseline, etag) => {
			syncController.initialize(user, baseline, etag);
		},
		stage: (next) => {
			currentState = structuredClone(next);
			syncController.stage(next);
		},
		sync: () => syncController.sync(),
		hasPendingFailure: () => Boolean(syncError || syncController.snapshot())
	});

	assert.equal(offlineMigration.synced, false);
	assert.equal(offlineMigration.state.pantry[0].quantity, 0);
	assert.equal(
		offlineMigration.state.pantry.find((item) => item.id === 'oversized-sugar')?.quantity,
		1_000_000
	);
	assert.equal(offlineMigration.state.shopping[0].quantity, 0);
	assert.ok(syncController.snapshot(), 'sanitized guest edits remain queued in the local journal');
	assert.ok(
		[...storageValues.keys()].some((key) => key.startsWith('flavorithm-pending-journal:')),
		'pending journal entry is persisted to storage'
	);

	// Reconnect and verify the queued sanitized guest kitchen uploads without HTTP 400.
	online = true;
	syncController.initialize(user, serverState, serverEtag);
	await syncController.sync();
	assert.equal(syncError, '');
	assert.equal(syncController.snapshot(), null);
	assert.equal(
		serverState.pantry.find((item) => item.id === 'oversized-sugar')?.quantity,
		1_000_000
	);
	assert.equal(serverState.pantry[0].quantity, 0);

	// Also verify direct online signup migration succeeds immediately.
	const onlineStorage = memoryStorage(new Map());
	let onlineServerState = createNewUserState();
	let onlineError = '';
	const onlineSync = createKitchenSync({
		storage: onlineStorage,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = structuredClone(next);
		},
		onStatus: (status) => {
			onlineError = status.error;
		},
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(onlineServerState),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (candidate) => {
				const validated = validateAppState(candidate);
				if (!validated) {
					throw Object.assign(new Error('State data is invalid or too large'), { status: 400 });
				}
				onlineServerState = structuredClone(validated);
				return { state: structuredClone(onlineServerState), etag: 'v2' };
			}
		})
	});

	const onlineMigration = await migrateGuestKitchenOnSignup({
		guestState: dirtyGuest,
		loadInitialState: async () => ({ state: onlineServerState, etag: 'v1' }),
		adoptBaseline: (baseline, etag) => onlineSync.initialize(user, baseline, etag),
		stage: (next) => onlineSync.stage(next),
		sync: () => onlineSync.sync(),
		hasPendingFailure: () => Boolean(onlineError || onlineSync.snapshot())
	});
	assert.equal(onlineMigration.synced, true);
	assert.equal(onlineSync.snapshot(), null);
	assert.equal(
		onlineServerState.pantry.find((item) => item.id === 'oversized-sugar')?.quantity,
		1_000_000
	);
});

test('signup preparation sanitizes guest state while preserving sample flags for selective cleanup', async () => {
	const guest = createInitialState();
	guest.pantry = guest.pantry.map((item) =>
		item.id === 'pantry-eggs' ? promoteSampleIngredient({ ...item, quantity: 6 }) : item
	);
	guest.pantry.push({
		id: 'oversized-oats',
		name: '  rolled oats  ',
		quantity: 5_000_000,
		unit: 'g',
		category: 'Grains'
	});

	const sanitizedBeforeCleanup = sanitizeKitchenState(guest);
	assert.equal(hasSampleData(sanitizedBeforeCleanup), true);
	const prepared = clearSampleData(sanitizedBeforeCleanup);
	assert.equal(hasSampleData(prepared), false);

	let syncedState = createNewUserState();
	const migrated = await migrateGuestKitchenOnSignup({
		guestState: prepared,
		loadInitialState: async () => ({ state: syncedState, etag: 'v1' }),
		adoptBaseline: () => {},
		stage: (next) => {
			syncedState = next;
		},
		sync: async () => {},
		hasPendingFailure: () => false
	});

	assert.equal(migrated.synced, true);
	assert.ok(validateAppState(syncedState));
	assert.deepEqual(
		syncedState.pantry.map((item) => ({ id: item.id, name: item.name, quantity: item.quantity })),
		[
			{ id: 'pantry-eggs', name: 'eggs', quantity: 6 },
			{ id: 'oversized-oats', name: 'rolled oats', quantity: 1_000_000 }
		]
	);
	assert.deepEqual(syncedState.meals, []);
	assert.ok(syncedState.recipes.every((recipe) => !recipe.saved && !recipe.sampleSaved));
});

test('sanitizeKitchenState preserves manual recipe provenance and sample flags on guest reload', () => {
	const guest = createInitialState();
	const baseRecipe = structuredClone(guest.recipes[0]);
	guest.recipes.push(
		{
			...baseRecipe,
			id: 'manual-pasta',
			title: 'Manual Pasta',
			provenance: 'manual',
			saved: true,
			sampleSaved: undefined
		},
		{
			...baseRecipe,
			id: 'imported-soup',
			title: 'Imported Soup',
			provenance: 'web-import',
			saved: true,
			sampleSaved: undefined
		},
		{
			...baseRecipe,
			id: 'ai-salad',
			title: 'AI Salad',
			provenance: 'ai-generated',
			saved: true,
			sampleSaved: undefined
		},
		{
			...baseRecipe,
			id: 'invalid-provenance',
			title: 'Unknown Provenance',
			provenance: 'scraped-legacy' as unknown as AppState['recipes'][number]['provenance'],
			saved: true,
			sampleSaved: undefined
		}
	);

	const reloaded = sanitizeKitchenState(JSON.parse(JSON.stringify(guest)));
	assert.ok(validateAppState(reloaded));
	assert.equal(reloaded.recipes.find((item) => item.id === 'manual-pasta')?.provenance, 'manual');
	assert.equal(
		reloaded.recipes.find((item) => item.id === 'imported-soup')?.provenance,
		'web-import'
	);
	assert.equal(reloaded.recipes.find((item) => item.id === 'ai-salad')?.provenance, 'ai-generated');
	assert.equal(
		reloaded.recipes.find((item) => item.id === 'invalid-provenance')?.provenance,
		undefined
	);
	assert.equal(reloaded.pantry.filter((item) => item.sample).length, 7);
	assert.equal(reloaded.meals.filter((meal) => meal.sample).length, 3);
	assert.equal(reloaded.recipes.filter((recipe) => recipe.sampleSaved).length, 3);

	// Manual recipe survives sample cleanup after guest reload.
	const cleaned = clearSampleData(reloaded);
	const manualAfterCleanup = cleaned.recipes.find((item) => item.id === 'manual-pasta');
	assert.equal(manualAfterCleanup?.saved, true);
	assert.equal(manualAfterCleanup?.provenance, 'manual');
});

test('server validation, SQLite state retrieval, and client sanitization produce identical output across all 16 divergent paths', async () => {
	const backend = await import(backendModulePath);
	const { isKitchenState, validateKitchenState } = await import('../src/lib/state-schema.ts');

	const starter = createInitialState();
	const baseRecipe = structuredClone(starter.recipes[0]);
	const rawUnnormalized: AppState = {
		pantry: [
			{
				id: '  pantry-alpha  ', // 1. pantry[].id untrimmed
				name: '  olive oil  ',
				quantity: 2,
				unit: '   ', // 2. pantry[].unit blank -> 'piece'
				category: '   ', // 3. pantry[].category blank -> 'Pantry'
				expires: '   ', // 4. pantry[].expires blank -> omitted
				sample: true
			},
			{
				id: 'pantry-alpha', // duplicate after trim -> 'pantry-alpha-2'
				name: 'sea salt',
				quantity: 1,
				unit: '  jar  ',
				category: '  Spices  ',
				expires: '  2027-01-15  '
			},
			{
				id: '   ', // blank -> 'pantry-3'
				name: 'black pepper',
				quantity: 1,
				unit: '',
				category: ''
			}
		],
		recipes: [
			{
				...baseRecipe,
				id: '  recipe-soup  ', // 5. recipes[].id untrimmed
				title: '  Roasted Tomato Soup  ',
				image: '  https://example.com/soup.jpg  ', // 6. recipes[].image untrimmed
				source: '   ', // 7. recipes[].source blank -> omitted
				provenance: 'manual',
				rating: 4,
				sampleSaved: true
			},
			{
				...baseRecipe,
				id: 'recipe-soup', // duplicate after trim -> 'recipe-soup-2'
				title: 'Garden Salad',
				image: '   ', // whitespace image -> ''
				source: '  https://example.com/salad  ',
				provenance: 'web-import',
				importNotes: ['  Halved dressing  ']
			},
			{
				...baseRecipe,
				id: '', // blank -> 'recipe-3'
				title: 'Quick Toast',
				image: `/api/recipe-covers/${'b'.repeat(64)}`,
				provenance: 'ai-generated'
			}
		],
		meals: [
			{
				id: '  meal-mon  ', // 8. meals[].id untrimmed
				date: '2026-05-01',
				slot: 'Dinner',
				recipeId: 'recipe-soup',
				servings: 2,
				completedAt: '   ', // 9. meals[].completedAt blank -> omitted
				sample: true
			},
			{
				id: 'meal-mon', // duplicate -> 'meal-mon-2'
				date: '2026-05-02',
				slot: 'Lunch',
				recipeId: 'recipe-soup-2',
				servings: 2,
				completedAt: '  2026-05-02T12:30:00Z  '
			}
		],
		shopping: [
			{
				id: '  shop-tomatoes  ', // 10. shopping[].id untrimmed
				name: '  roma tomatoes  ',
				quantity: 6,
				unit: '   ', // 11. shopping[].unit blank -> 'piece'
				checked: false,
				sourceKey: '   ' // 12. shopping[].sourceKey blank -> omitted
			},
			{
				id: 'shop-tomatoes', // duplicate -> 'shop-tomatoes-2'
				name: 'basil',
				quantity: 1,
				unit: '  bunch  ',
				checked: true,
				sourceKey: '  meal:meal-mon  '
			}
		],
		preferences: {
			...starter.preferences,
			theme: '   ', // 13. preferences.theme blank -> 'nosh'
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			reasoning: {}, // 14. preferences.reasoning empty -> omitted
			chatgptAccountId: '  host-chatgpt  ', // 15. host-chatgpt stripped & model cleared
			usePersonalAI: true,
			ratings: {
				'  recipe-soup  ': 4, // 16. preferences.ratings untrimmed & blank keys
				'   ': 2
			}
		}
	};

	assert.equal(isKitchenState(rawUnnormalized), false);

	const clientSanitized = sanitizeKitchenState(structuredClone(rawUnnormalized));
	const schemaValidated = validateKitchenState(structuredClone(rawUnnormalized));
	const serverValidated = backend.validateAppState(structuredClone(rawUnnormalized));

	assert.ok(schemaValidated);
	assert.ok(serverValidated);
	assert.deepEqual(schemaValidated, clientSanitized);
	assert.deepEqual(serverValidated, clientSanitized);
	assert.equal(JSON.stringify(schemaValidated), JSON.stringify(clientSanitized));
	assert.equal(JSON.stringify(serverValidated), JSON.stringify(clientSanitized));
	assert.equal(isKitchenState(schemaValidated), true);

	// Also verify personal non-host untrimmed chatgptAccountId parity.
	const withPersonalChatGPT = structuredClone(rawUnnormalized);
	withPersonalChatGPT.preferences.chatgptAccountId = '  acct-personal-1  ';
	withPersonalChatGPT.preferences.theme = '  saffron  ';
	assert.deepEqual(
		backend.validateAppState(withPersonalChatGPT),
		sanitizeKitchenState(withPersonalChatGPT)
	);
	assert.equal(
		JSON.stringify(backend.validateAppState(withPersonalChatGPT)),
		JSON.stringify(sanitizeKitchenState(withPersonalChatGPT))
	);

	// Verify existing un-normalized SQLite household_state and user_preferences rows normalize cleanly on getState without migration.
	const account = await backend.registerUser(
		'Canonical Tester',
		`canonical-${Date.now()}@example.com`,
		'correct horse battery'
	);
	const db = backend.getDatabase();
	const { preferences: rawPrefs, ...rawShared } = rawUnnormalized;
	db.prepare(
		`INSERT INTO household_state(household_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)
		 ON CONFLICT(household_id) DO UPDATE SET state_json = excluded.state_json, version = household_state.version + 1`
	).run(account.user.householdId, JSON.stringify(rawShared), Date.now());
	db.prepare(
		`INSERT INTO user_preferences(user_id, preferences_json, version, updated_at) VALUES (?, ?, 1, ?)
		 ON CONFLICT(user_id) DO UPDATE SET preferences_json = excluded.preferences_json, version = user_preferences.version + 1`
	).run(account.user.id, JSON.stringify(rawPrefs), Date.now());

	const loadedFromDb = backend.getState(account.user);
	assert.ok(loadedFromDb);
	assert.deepEqual(loadedFromDb, clientSanitized);
	assert.equal(JSON.stringify(loadedFromDb), JSON.stringify(clientSanitized));
	assert.equal(loadedFromDb.recipes[0]?.provenance, 'manual');
	assert.equal(loadedFromDb.recipes[0]?.sampleSaved, true);
	assert.equal(loadedFromDb.pantry[0]?.sample, true);
	assert.equal(loadedFromDb.preferences.usePersonalAI, true);

	// Verify saveState and subsequent getState return identical canonical output without spurious ratings mismatch.
	const freshState = createNewUserState();
	const savedFresh = backend.saveState(account.user, freshState, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});
	const fetchedFresh = backend.getState(account.user);
	assert.deepEqual(savedFresh, fetchedFresh);
	assert.equal(JSON.stringify(savedFresh), JSON.stringify(fetchedFresh));
});

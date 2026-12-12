import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import { createInitialState, createNewUserState, defaultPreferences } from '../src/lib/data.ts';
import { buildShoppingList } from '../src/lib/domain.ts';
import {
	enqueueCoverUploadIds,
	readPendingJournal,
	writePendingJournal
} from '../src/lib/offline-sync.ts';
import {
	classifyLocalStartupAuthFailure,
	clearGuestData,
	clearGuestKitchen,
	HOUSEHOLD_LOCKED_EDIT_MESSAGE,
	HOUSEHOLD_LOCKED_EXPORT_MESSAGE,
	isLocalSessionExpiredResponse,
	quarantineLegacyKitchen,
	readCachedAccount,
	restoreExpiredSessionAccount,
	restoreGuestKitchen,
	sanitizeKitchenState,
	SESSION_EXPIRED_CODE,
	shouldScheduleAutoSync,
	shouldStageHouseholdKitchen,
	teardownToGuestKitchen
} from '../src/lib/guest-storage.ts';
import {
	clearSampleData,
	hasSampleData,
	promoteSampleIngredient
} from '../src/lib/kitchen-workflows.ts';
import { isKitchenState, isStrictlyNormalizedKitchenState } from '../src/lib/state-schema.ts';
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

test('restoreGuestKitchen validates collections, normalizes unknown themes, and matches showStarter to flavorithm-started', () => {
	const custom: AppState = {
		...createInitialState(),
		pantry: [{ id: 'p-miso', name: 'white miso', quantity: 2, unit: 'tbsp', category: 'Pantry' }],
		meals: [
			{
				id: 'm-custom',
				date: '2026-11-22',
				slot: 'Dinner',
				recipeId: 'lemon-herb-chicken',
				servings: 4
			}
		],
		shopping: [{ id: 's-tofu', name: 'firm tofu', quantity: 2, unit: 'blocks', checked: false }],
		preferences: {
			...defaultPreferences,
			theme: 'unknown-custom-theme',
			dark: true,
			maxTime: 30
		}
	};
	const values = new Map<string, string>([
		['flavorithm-kitchen', '{"ambiguous":"legacy"}'],
		['flavorithm-guest-kitchen', JSON.stringify(custom)],
		['flavorithm-started', 'yes']
	]);
	const restored = restoreGuestKitchen(memoryStorage(values));
	assert.equal(values.get('flavorithm-legacy-kitchen-backup'), '{"ambiguous":"legacy"}');
	assert.equal(values.has('flavorithm-kitchen'), false);
	assert.equal(restored.showStarter, false);
	assert.equal(restored.kitchen.preferences.theme, 'nosh');
	assert.equal(restored.kitchen.preferences.dark, true);
	assert.equal(restored.kitchen.preferences.maxTime, 30);
	assert.deepEqual(restored.kitchen.pantry, custom.pantry);
	assert.deepEqual(restored.kitchen.meals, custom.meals);
	assert.deepEqual(restored.kitchen.shopping, custom.shopping);

	values.delete('flavorithm-started');
	const unstarted = restoreGuestKitchen(memoryStorage(values));
	assert.equal(unstarted.showStarter, true);
});

test('restoreGuestKitchen removes stale flavorithm-started and sets showStarter to true when missing or invalid', () => {
	for (const payload of [
		null,
		'{broken-json',
		'[]',
		JSON.stringify({ preferences: defaultPreferences }),
		JSON.stringify({ ...createInitialState(), pantry: ['not-an-object'] }),
		JSON.stringify({ ...createInitialState(), preferences: null })
	]) {
		const values = new Map<string, string>([['flavorithm-started', 'yes']]);
		if (payload !== null) values.set('flavorithm-guest-kitchen', payload);
		const restored = restoreGuestKitchen(memoryStorage(values));
		assert.equal(restored.showStarter, true);
		assert.equal(values.has('flavorithm-started'), false);
		assert.equal(restored.kitchen.pantry.length, 7);
		assert.equal(restored.kitchen.meals.length, 3);
	}

	// Verify why showStarter = true is critical: unbadged seedPantry stock (e.g. olive oil, eggs)
	// would otherwise be subtracted from shopping deficits without offering Start fresh.
	const fallback = restoreGuestKitchen(memoryStorage(new Map([['flavorithm-started', 'yes']])));
	assert.equal(fallback.showStarter, true);
	const recipeUsingOliveOil = fallback.kitchen.recipes.find((recipe) =>
		recipe.ingredients.some((ingredient) => /olive oil/i.test(ingredient.name))
	)!;
	const withSeedPantry = buildShoppingList([recipeUsingOliveOil], fallback.kitchen.pantry);
	const afterStartFresh = buildShoppingList([recipeUsingOliveOil], []);
	assert.ok(
		afterStartFresh.some((item) => /olive oil/i.test(item.name)) &&
			!withSeedPantry.some((item) => /olive oil/i.test(item.name))
	);
});

test('teardownToGuestKitchen clears AI and sync state while preserving custom guest entries', () => {
	const custom = createInitialState();
	custom.pantry = [
		{ id: 'p-leeks', name: 'leeks', quantity: 3, unit: 'whole', category: 'Produce' }
	];
	const values = new Map<string, string>([
		['flavorithm-guest-kitchen', JSON.stringify(custom)],
		['flavorithm-started', 'yes'],
		['flavorithm-last-account', '{"id":"u1","householdId":"h1","name":"Ada","email":"a@b.co"}']
	]);
	let aiCleared = 0;
	let syncCleared = 0;
	const guest = teardownToGuestKitchen({
		storage: memoryStorage(values),
		clearAIConnectionState: () => {
			aiCleared += 1;
		},
		clearSyncContext: () => {
			syncCleared += 1;
		}
	});
	assert.equal(aiCleared, 1);
	assert.equal(syncCleared, 1);
	assert.equal(values.has('flavorithm-last-account'), false);
	assert.equal(guest.showStarter, false);
	assert.deepEqual(guest.kitchen.pantry, custom.pantry);

	let coversCleared = 0;
	teardownToGuestKitchen({
		storage: memoryStorage(new Map()),
		clearCachedCovers: () => {
			coversCleared += 1;
		}
	});
	assert.equal(coversCleared, 1);

	let preservedClears = 0;
	teardownToGuestKitchen({
		storage: memoryStorage(new Map()),
		preserveCachedCovers: true,
		clearCachedCovers: () => {
			preservedClears += 1;
		}
	});
	assert.equal(preservedClears, 0);

	assert.doesNotThrow(() =>
		teardownToGuestKitchen({
			storage: memoryStorage(new Map()),
			clearCachedCovers: () => Promise.reject(new Error('IndexedDB blocked'))
		})
	);
});

test('restoreExpiredSessionAccount only restores cached accounts that have unsynced journal deltas', () => {
	const user: User = {
		id: 'user-1',
		householdId: 'home-1',
		name: 'Ada',
		email: 'ada@example.test'
	};
	const values = new Map<string, string>([['flavorithm-last-account', JSON.stringify(user)]]);
	const storage = memoryStorage(values);
	assert.deepEqual(readCachedAccount(storage), user);
	assert.equal(restoreExpiredSessionAccount(storage), null);

	const base = createInitialState();
	const local = structuredClone(base);
	local.pantry[0].quantity = 12;
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local,
		etag: 'v1',
		createdAt: 100,
		updatedAt: 120,
		writerId: 'tab-1',
		writeId: 'w-1'
	});
	assert.deepEqual(restoreExpiredSessionAccount(storage), user);
});

test('classifyLocalStartupAuthFailure treats only confirmed HTTP 401 errors as session expiry', () => {
	assert.equal(
		classifyLocalStartupAuthFailure(Object.assign(new Error('Session expired'), { status: 401 })),
		'session_expired'
	);
	assert.equal(classifyLocalStartupAuthFailure({ status: 401 }), 'session_expired');

	// Offline/network errors and non-401 HTTP failures recover the cached local account unlocked.
	assert.equal(classifyLocalStartupAuthFailure(new TypeError('Failed to fetch')), 'recover_cached');
	assert.equal(classifyLocalStartupAuthFailure(new Error('Network offline')), 'recover_cached');
	assert.equal(
		classifyLocalStartupAuthFailure(Object.assign(new Error('Bad Gateway'), { status: 502 })),
		'recover_cached'
	);
	assert.equal(
		classifyLocalStartupAuthFailure(
			Object.assign(new Error('Service Unavailable'), { status: 503 })
		),
		'recover_cached'
	);
	assert.equal(
		classifyLocalStartupAuthFailure(Object.assign(new Error('Too Many Requests'), { status: 429 })),
		'recover_cached'
	);
	assert.equal(
		classifyLocalStartupAuthFailure(Object.assign(new Error('Forbidden'), { status: 403 })),
		'recover_cached'
	);
	assert.equal(classifyLocalStartupAuthFailure({ status: 0 }), 'recover_cached');
	assert.equal(classifyLocalStartupAuthFailure({ status: '401' }), 'recover_cached');
	assert.equal(classifyLocalStartupAuthFailure(null), 'recover_cached');
	assert.equal(classifyLocalStartupAuthFailure(undefined), 'recover_cached');
	assert.equal(classifyLocalStartupAuthFailure('401'), 'recover_cached');
	assert.equal(classifyLocalStartupAuthFailure([401]), 'recover_cached');
});

test('restoreExpiredSessionAccount restores cached account when pending journal is empty and cover upload queue has queued IDs', () => {
	const user: User = {
		id: 'user-cover-only',
		householdId: 'home-cover-only',
		name: 'Ada',
		email: 'ada-covers@example.test'
	};
	const values = new Map<string, string>([['flavorithm-last-account', JSON.stringify(user)]]);
	const storage = memoryStorage(values);
	assert.equal(restoreExpiredSessionAccount(storage), null);

	enqueueCoverUploadIds(storage, user, ['a'.repeat(64)]);
	assert.equal(readPendingJournal(storage, user).records.length, 0);
	assert.deepEqual(restoreExpiredSessionAccount(storage), user);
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
	assert.equal(sanitized.recipes[0].servings, 0.25);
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
	assert.equal(sanitized.preferences.diet.length, 200);
	assert.equal(sanitized.preferences.allergies.length, 2_000);
	assert.equal(sanitized.preferences.maxTime, 45);
	assert.equal(sanitized.preferences.cuisines?.length, 8);
	assert.equal(sanitized.preferences.reasoning?.effort, undefined);
	assert.equal(sanitized.preferences.reasoning?.budgetTokens, 32_768);
	assert.deepEqual(sanitized.preferences.ratings, { 'recipe-0': 5, 'recipe-1': 0 });

	const longGuestAllergies = `${'peanuts, sesame, '.repeat(70)}tail-marker`;
	assert.ok(longGuestAllergies.length > 500 && longGuestAllergies.length <= 2_000);
	const legacyPrefs = sanitizeKitchenState({
		...initial,
		preferences: { ...initial.preferences, diet: 'Vegetarian', allergies: longGuestAllergies }
	});
	assert.equal(legacyPrefs.preferences.diet, 'Vegetarian');
	assert.equal(legacyPrefs.preferences.allergies, longGuestAllergies);

	const validated = validateAppState(sanitized);
	assert.ok(validated, 'validateAppState should accept any state produced by sanitizeKitchenState');
	assert.ok(validateAppState(legacyPrefs));

	const withCompletedMealAndManualRecipe = createInitialState();
	withCompletedMealAndManualRecipe.recipes[0].provenance = 'manual';
	withCompletedMealAndManualRecipe.meals.push({
		id: 'cooked-meal',
		date: '2026-11-22',
		slot: 'Dinner',
		recipeId: withCompletedMealAndManualRecipe.recipes[0].id,
		servings: 2,
		completedAt: '2026-11-22T18:30:00.000Z',
		leftoverServings: 1,
		pantryDeductions: [
			{
				pantryId: withCompletedMealAndManualRecipe.pantry[0].id,
				name: withCompletedMealAndManualRecipe.pantry[0].name,
				quantity: 0.5,
				unit: withCompletedMealAndManualRecipe.pantry[0].unit
			}
		]
	});
	const sanitizedCompleted = sanitizeKitchenState(withCompletedMealAndManualRecipe);
	assert.deepEqual(sanitizedCompleted, withCompletedMealAndManualRecipe);
	assert.equal(
		JSON.stringify(sanitizeKitchenState(sanitizedCompleted)),
		JSON.stringify(sanitizedCompleted)
	);
	assert.ok(validateAppState(sanitizedCompleted));
});

test('sanitizeKitchenState preserves manual recipe provenance alongside web-import and ai-generated', () => {
	const state = structuredClone(createInitialState()) as AppState;
	state.recipes = [
		{ ...state.recipes[0], id: 'manual-1', provenance: 'manual', saved: true },
		{ ...state.recipes[0], id: 'web-1', provenance: 'web-import', saved: true },
		{ ...state.recipes[0], id: 'ai-1', provenance: 'ai-generated', saved: true }
	];
	const sanitized = sanitizeKitchenState(state);
	assert.deepEqual(
		sanitized.recipes.map((recipe) => recipe.provenance),
		['manual', 'web-import', 'ai-generated']
	);
	assert.ok(validateAppState(sanitized));
});

test('signup preparation sanitizes guest state while preserving sample flags for selective cleanup', () => {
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

	assert.ok(validateAppState(prepared));
	assert.deepEqual(
		prepared.pantry.map((item) => ({ id: item.id, name: item.name, quantity: item.quantity })),
		[
			{ id: 'pantry-eggs', name: 'eggs', quantity: 6 },
			{ id: 'oversized-oats', name: 'rolled oats', quantity: 1_000_000 }
		]
	);
	assert.deepEqual(prepared.meals, []);
	assert.ok(prepared.recipes.every((recipe) => !recipe.saved && !recipe.sampleSaved));
});

test('extracted session-expiry decision helpers distinguish session_expired 401s from provider/unmarked 401s and gate persistence/auto-sync', () => {
	const user: User = {
		id: 'u-expiry',
		name: 'Ada',
		email: 'ada@example.test',
		householdId: 'hh-expiry'
	};

	assert.equal(
		isLocalSessionExpiredResponse({
			status: 401,
			managedAuth: false,
			user,
			data: { error: 'Authentication required', code: SESSION_EXPIRED_CODE }
		}),
		true
	);
	assert.equal(
		isLocalSessionExpiredResponse({
			status: 401,
			managedAuth: false,
			user,
			data: { error: 'Connect a ChatGPT account before using your plan.' }
		}),
		false
	);
	assert.equal(
		isLocalSessionExpiredResponse({
			status: 409,
			managedAuth: false,
			user,
			data: {
				error: 'Reconnect this ChatGPT account to continue.',
				code: 'chatgpt_reauth_required'
			}
		}),
		false
	);
	assert.equal(
		isLocalSessionExpiredResponse({
			status: 409,
			managedAuth: false,
			user,
			data: { error: 'Invalid API key.', code: 'provider_auth' }
		}),
		false
	);
	assert.equal(
		isLocalSessionExpiredResponse({
			status: 503,
			managedAuth: false,
			user,
			data: {
				error:
					'Host AI is currently unavailable. Choose another connection in Settings or contact the host administrator.',
				code: 'host_ai_unavailable'
			}
		}),
		false
	);
	assert.equal(
		isLocalSessionExpiredResponse({
			status: 401,
			managedAuth: true,
			user,
			data: { error: 'Authentication required', code: SESSION_EXPIRED_CODE }
		}),
		false
	);
	assert.equal(
		isLocalSessionExpiredResponse({
			status: 401,
			managedAuth: false,
			user: null,
			data: { error: 'Authentication required', code: SESSION_EXPIRED_CODE }
		}),
		false
	);

	assert.equal(
		shouldScheduleAutoSync({
			user,
			sessionExpired: false,
			pendingSync: true,
			syncing: false,
			syncErrors: '',
			online: true
		}),
		true
	);
	assert.equal(
		shouldScheduleAutoSync({
			user,
			sessionExpired: true,
			pendingSync: true,
			syncing: false,
			syncErrors: '',
			online: true
		}),
		false
	);

	assert.equal(shouldStageHouseholdKitchen({ user: null, sessionExpired: false }), false);
	assert.equal(shouldStageHouseholdKitchen({ user, sessionExpired: false }), true);
	assert.equal(shouldStageHouseholdKitchen({ user, sessionExpired: true }), false);

	assert.match(HOUSEHOLD_LOCKED_EDIT_MESSAGE, /Sign in again/i);
	assert.match(HOUSEHOLD_LOCKED_EXPORT_MESSAGE, /Sign in again/i);
});

test('kitchenSync.restore always returns true when pending journal records exist even without a confirmed baseline', () => {
	const user: User = {
		id: 'u-journal-only',
		name: 'Grace',
		email: 'grace@example.test',
		householdId: 'hh-journal-only'
	};
	const values = new Map<string, string>();
	const storage = memoryStorage(values);
	const base = createNewUserState();
	const local = createNewUserState();
	local.pantry = [
		{ id: 'journal-lentils', name: 'red lentils', quantity: 2, unit: 'bags', category: 'Grains' }
	];
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		writerId: 'writer-1',
		base,
		local,
		etag: null,
		createdAt: 100,
		updatedAt: 200,
		writeId: 'write-1'
	});

	let restoredState = createNewUserState();
	const sync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => restoredState,
		setState: (next) => {
			restoredState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: createNewUserState(),
				etag: 'v1',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (candidate) => ({ state: candidate, etag: 'v2' })
		})
	});

	assert.equal(sync.restore(user), true);
	assert.deepEqual(restoredState.pantry, local.pantry);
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

test('sanitizeKitchenState preserves and clamps optional integer prepTime and cookTime while keeping legacy recipes valid', () => {
	const guest = createInitialState();
	const base = structuredClone(guest.recipes[0]);
	guest.recipes = [
		{ ...base, id: 'legacy-only', time: 35 },
		{
			...base,
			id: 'with-subtimes',
			prepTime: 14.6,
			cookTime: 0,
			time: 495
		},
		{
			...base,
			id: 'clamped-subtimes',
			prepTime: -10,
			cookTime: 250_000,
			time: 100_000
		},
		{
			...base,
			id: 'invalid-subtimes',
			prepTime: 'not-a-number' as unknown as number,
			cookTime: null as unknown as number,
			time: 30
		},
		{
			...base,
			id: 'combined-overflow-subtimes',
			prepTime: 60_000,
			cookTime: 50_000,
			time: 30
		}
	];

	const sanitized = sanitizeKitchenState(guest);
	assert.ok(validateAppState(sanitized));

	const legacy = sanitized.recipes.find((r) => r.id === 'legacy-only')!;
	assert.equal('prepTime' in legacy, false);
	assert.equal('cookTime' in legacy, false);
	assert.equal(legacy.time, 35);

	const subtimes = sanitized.recipes.find((r) => r.id === 'with-subtimes')!;
	assert.equal(subtimes.prepTime, 15);
	assert.equal(subtimes.cookTime, 0);
	assert.equal(subtimes.time, 495);

	const clamped = sanitized.recipes.find((r) => r.id === 'clamped-subtimes')!;
	assert.equal(clamped.prepTime, 0);
	assert.equal(clamped.cookTime, 100_000);

	const invalid = sanitized.recipes.find((r) => r.id === 'invalid-subtimes')!;
	assert.equal('prepTime' in invalid, false);
	assert.equal('cookTime' in invalid, false);

	const combinedOverflow = sanitized.recipes.find((r) => r.id === 'combined-overflow-subtimes')!;
	assert.equal(combinedOverflow.prepTime, 60_000);
	assert.equal(combinedOverflow.cookTime, 40_000);
	assert.equal(combinedOverflow.time, 100_000);
});

test('sanitizeKitchenState preserves fractional servings, trims blank pantry categories, and canonicalizes ratings key order', () => {
	const raw = createInitialState();
	raw.recipes[0] = { ...raw.recipes[0], servings: 2.6, provenance: 'manual' };
	raw.meals[0] = { ...raw.meals[0], servings: 3.4 };
	raw.pantry.push({
		id: 'whitespace-category',
		name: 'Sea salt',
		quantity: 1,
		unit: '   ',
		category: '   '
	});

	const stateA = structuredClone(raw);
	stateA.preferences.ratings = { zeta: 4, alpha: 5 };
	const stateB = structuredClone(raw);
	stateB.preferences.ratings = { alpha: 5, zeta: 4 };

	const sanitizedA = sanitizeKitchenState(stateA);
	const sanitizedB = sanitizeKitchenState(stateB);

	assert.equal(sanitizedA.recipes[0].servings, 2.6);
	assert.equal(sanitizedA.recipes[0].provenance, 'manual');
	assert.equal(sanitizedA.meals[0].servings, 3.4);
	const salt = sanitizedA.pantry.find((item) => item.id === 'whitespace-category');
	assert.equal(salt?.unit, 'piece');
	assert.equal(salt?.category, 'Pantry');
	assert.equal(JSON.stringify(sanitizedA), JSON.stringify(sanitizedB));
	assert.ok(validateAppState(sanitizedA));
	assert.equal(isKitchenState(sanitizedA), true);
	assert.equal(isStrictlyNormalizedKitchenState(sanitizedA), true);

	const fractionalRecipeServings = structuredClone(sanitizedA);
	fractionalRecipeServings.recipes[0] = {
		...fractionalRecipeServings.recipes[0]!,
		servings: 2.5
	};
	assert.ok(validateAppState(fractionalRecipeServings));
	assert.equal(isKitchenState(fractionalRecipeServings), true);
	assert.equal(isStrictlyNormalizedKitchenState(fractionalRecipeServings), true);

	const outOfRangeRecipeServings = structuredClone(sanitizedA);
	outOfRangeRecipeServings.recipes[0] = {
		...outOfRangeRecipeServings.recipes[0]!,
		servings: 0.1
	};
	assert.equal(validateAppState(outOfRangeRecipeServings), null);
	assert.equal(isKitchenState(outOfRangeRecipeServings), false);
	assert.equal(isStrictlyNormalizedKitchenState(outOfRangeRecipeServings), false);

	const fractionalMealServings = structuredClone(sanitizedA);
	fractionalMealServings.meals[0] = {
		...fractionalMealServings.meals[0]!,
		servings: 1.5
	};
	assert.ok(validateAppState(fractionalMealServings));
	assert.equal(isKitchenState(fractionalMealServings), true);
	assert.equal(isStrictlyNormalizedKitchenState(fractionalMealServings), true);

	const outOfRangeMealServings = structuredClone(sanitizedA);
	outOfRangeMealServings.meals[0] = {
		...outOfRangeMealServings.meals[0]!,
		servings: 0.2
	};
	assert.equal(validateAppState(outOfRangeMealServings), null);
	assert.equal(isKitchenState(outOfRangeMealServings), false);
	assert.equal(isStrictlyNormalizedKitchenState(outOfRangeMealServings), false);
});

test('sanitizeKitchenState preserves valid sourceName and public HTTPS source URLs while clamping or omitting invalid values', () => {
	const guest = createInitialState();
	const base = structuredClone(guest.recipes[0]);
	guest.recipes = [
		{
			...base,
			id: 'valid-both',
			source: '  https://www.seriouseats.com/chili  ',
			sourceName: '  Grandma’s Recipe Box  '
		},
		{
			...base,
			id: 'clamped-and-dropped',
			source: 'https://user:pass@recipes.example/secret',
			sourceName: `  ${'C'.repeat(240)}  `
		},
		{
			...base,
			id: 'blank-and-overlong',
			source: `https://recipes.example/${'p'.repeat(4_000)}`,
			sourceName: '    '
		}
	];

	const sanitized = sanitizeKitchenState(guest);
	assert.ok(validateAppState(sanitized));
	assert.equal(sanitized.recipes[0].source, 'https://www.seriouseats.com/chili');
	assert.equal(sanitized.recipes[0].sourceName, 'Grandma’s Recipe Box');
	assert.equal(sanitized.recipes[1].source, undefined);
	assert.equal('source' in sanitized.recipes[1], false);
	assert.equal(sanitized.recipes[1].sourceName?.length, 200);
	assert.equal(sanitized.recipes[2].source, undefined);
	assert.equal(sanitized.recipes[2].sourceName, undefined);
	assert.equal('sourceName' in sanitized.recipes[2], false);
});

test('sanitizeKitchenState and validateAppState preserve shopping categories, sample flags, and restock baselines without undefined keys', () => {
	const raw = {
		...createNewUserState(),
		pantry: [
			{
				id: 'p-pasta',
				name: 'pasta',
				quantity: 0,
				unit: 'g',
				category: 'Grains',
				restockQuantity: 500
			},
			{
				id: 'p-bad-baseline',
				name: 'salt',
				quantity: 0,
				unit: 'tsp',
				category: 'Spices',
				restockQuantity: 0
			}
		],
		shopping: [
			{
				id: 's-beans',
				name: 'chickpeas',
				quantity: 1,
				unit: 'can (15 oz)',
				checked: false,
				category: '  Canned goods  ',
				sample: true
			},
			{
				id: 's-week-pasta',
				name: 'pasta',
				quantity: 500,
				unit: 'g',
				checked: false,
				category: 'Grains',
				sourceKey: 'week:2026-10-19',
				restockQuantity: 500,
				restockUnit: 'g',
				restockSample: false
			},
			{
				id: 's-orphan-floor',
				name: 'rice',
				quantity: 1,
				unit: 'cup',
				checked: false,
				category: '   ',
				restockQuantity: -5,
				restockUnit: 'cup',
				restockSample: true
			}
		]
	};

	const sanitized = sanitizeKitchenState(raw);
	const validated = validateAppState(sanitized);
	assert.ok(validated);
	assert.deepEqual(validated.pantry[0], {
		id: 'p-pasta',
		name: 'pasta',
		quantity: 0,
		unit: 'g',
		category: 'Grains',
		restockQuantity: 500
	});
	assert.equal('restockQuantity' in validated.pantry[1]!, false);
	assert.deepEqual(validated.shopping[0], {
		id: 's-beans',
		name: 'chickpeas',
		quantity: 1,
		unit: 'can (15 oz)',
		checked: false,
		category: 'Canned goods',
		sample: true
	});
	assert.deepEqual(validated.shopping[1], {
		id: 's-week-pasta',
		name: 'pasta',
		quantity: 500,
		unit: 'g',
		checked: false,
		category: 'Grains',
		sourceKey: 'week:2026-10-19',
		restockQuantity: 500,
		restockUnit: 'g',
		restockSample: false
	});
	assert.deepEqual(validated.shopping[2], {
		id: 's-orphan-floor',
		name: 'rice',
		quantity: 1,
		unit: 'cup',
		checked: false
	});
	for (const entry of [...validated.pantry, ...validated.shopping]) {
		assert.equal(Object.values(entry).includes(undefined), false);
	}
});

test('server validation, SQLite state retrieval, and client sanitization produce identical output while preserving exact entity IDs', async () => {
	const backend = await import(backendModulePath);
	const { isKitchenState, validateKitchenState } = await import('../src/lib/state-schema.ts');

	const starter = createInitialState();
	const baseRecipe = structuredClone(starter.recipes[0]);
	const rawUnnormalized: AppState = {
		pantry: [
			{
				id: '  pantry-alpha  ',
				name: '  olive oil  ',
				quantity: 2,
				unit: '   ', // blank -> 'piece'
				category: '   ', // blank -> 'Pantry'
				expires: '   ', // blank -> omitted
				sample: true
			},
			{
				id: 'pantry-alpha',
				name: 'sea salt',
				quantity: 1,
				unit: '  jar  ',
				category: '  Spices  ',
				expires: '  2027-01-15  '
			}
		],
		recipes: [
			{
				...baseRecipe,
				id: '  recipe-soup  ',
				title: '  Roasted Tomato Soup  ',
				image: '  https://example.com/soup.jpg  ',
				source: '   ', // blank -> omitted
				provenance: 'manual',
				rating: 4,
				sampleSaved: true
			},
			{
				...baseRecipe,
				id: 'recipe-soup',
				title: 'Garden Salad',
				image: '   ', // whitespace image -> ''
				source: '  https://example.com/salad  ',
				sourceName: '  Grandma’s Garden  ',
				provenance: 'web-import',
				rating: 5,
				importNotes: ['  Halved dressing  ']
			},
			{
				...baseRecipe,
				id: 'recipe-toast',
				title: 'Quick Toast',
				image: `/api/recipe-covers/${'b'.repeat(64)}`,
				provenance: 'ai-generated'
			}
		],
		meals: [
			{
				id: '  meal-mon  ',
				date: '2026-05-01',
				slot: 'Dinner',
				recipeId: '  recipe-soup  ',
				servings: 2,
				completedAt: '   ', // blank -> omitted (along with pantryDeductions)
				pantryDeductions: [
					{
						pantryId: '  pantry-alpha  ',
						name: 'olive oil',
						quantity: 1,
						unit: 'bottle'
					}
				],
				sample: true
			},
			{
				id: 'meal-tue',
				date: '2026-05-02',
				slot: 'Lunch',
				recipeId: 'recipe-soup',
				servings: 2,
				completedAt: '  2026-05-02T12:30:00Z  ',
				pantryDeductions: [
					{
						pantryId: '  pantry-alpha  ',
						name: '  olive oil  ',
						quantity: -0,
						unit: 'bottle'
					}
				]
			}
		],
		shopping: [
			{
				id: '  shop-tomatoes  ',
				name: '  roma tomatoes  ',
				quantity: 6,
				unit: '   ', // blank -> 'piece'
				checked: false,
				sourceKey: '   ' // blank -> omitted
			},
			{
				id: 'shop-basil',
				name: 'basil',
				quantity: 1,
				unit: '  bunch  ',
				checked: true,
				sourceKey: 'recipe:  recipe-soup  '
			}
		],
		preferences: {
			...starter.preferences,
			theme: '   ', // blank -> 'nosh'
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			reasoning: {}, // empty -> omitted
			chatgptAccountId: '  host-chatgpt  ', // host-chatgpt stripped & model cleared
			usePersonalAI: true,
			ratings: {
				'  recipe-soup  ': 4,
				'recipe-soup': 5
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
	assert.equal(schemaValidated.pantry[0]?.id, '  pantry-alpha  ');
	assert.equal(schemaValidated.pantry[1]?.id, 'pantry-alpha');
	assert.equal(schemaValidated.recipes[0]?.id, '  recipe-soup  ');
	assert.equal(schemaValidated.recipes[1]?.id, 'recipe-soup');
	assert.equal(schemaValidated.meals[0]?.id, '  meal-mon  ');
	assert.equal(schemaValidated.meals[0]?.recipeId, '  recipe-soup  ');
	assert.equal(schemaValidated.meals[0]?.pantryDeductions, undefined);
	assert.deepEqual(schemaValidated.meals[1]?.pantryDeductions, [
		{
			pantryId: '  pantry-alpha  ',
			name: 'olive oil',
			quantity: 0,
			unit: 'bottle'
		}
	]);
	const withBlankSourceName = structuredClone(rawUnnormalized);
	withBlankSourceName.recipes[0].sourceName = '   ';
	assert.equal(validateKitchenState(withBlankSourceName), null);
	assert.equal(backend.validateAppState(withBlankSourceName), null);
	assert.equal(sanitizeKitchenState(withBlankSourceName).recipes[0]?.sourceName, undefined);
	assert.equal(schemaValidated.shopping[0]?.id, '  shop-tomatoes  ');
	assert.equal(schemaValidated.shopping[1]?.sourceKey, 'recipe:  recipe-soup  ');
	assert.deepEqual(schemaValidated.preferences.ratings, {
		'  recipe-soup  ': 4,
		'recipe-soup': 5
	});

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

	// Verify existing un-normalized SQLite household_state and user_preferences rows normalize cleanly on getState without rewriting entity IDs.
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

test('legacy whitespace-bearing recipe ID round-trips intact across meals, recipe shopping rows, ratings, SQLite, exports, and recipe deletion', async () => {
	const backend = await import(backendModulePath);
	const { validateKitchenState } = await import('../src/lib/state-schema.ts');
	const { deleteRecipe, shopForScope } = await import('../src/lib/kitchen-workflows.ts');
	const { exportKitchenArchive } = await import('../src/lib/kitchen-export.ts');

	const legacyRecipeId = '  recipe-legacy-whitespace  ';
	const legacyScopeKey = `recipe:${legacyRecipeId}`;
	const base = createNewUserState();
	const sampleRecipe = structuredClone(createInitialState().recipes[0]);
	const legacyState: AppState = {
		...base,
		pantry: [
			{
				id: '  pantry-legacy  ',
				name: 'garlic',
				quantity: 2,
				unit: 'clove',
				category: 'Produce'
			}
		],
		recipes: [
			{
				...sampleRecipe,
				id: legacyRecipeId,
				title: 'Legacy Braised Greens',
				rating: 5,
				saved: true
			}
		],
		meals: [
			{
				id: '  meal-legacy  ',
				date: '2026-12-06',
				slot: 'Dinner',
				recipeId: legacyRecipeId,
				servings: 4
			}
		],
		shopping: [
			{
				id: '  shop-legacy  ',
				name: 'collard greens',
				quantity: 2,
				unit: 'bunch',
				checked: false,
				category: 'Produce',
				sourceKey: legacyScopeKey
			}
		],
		preferences: {
			...base.preferences,
			ratings: { [legacyRecipeId]: 5 }
		}
	};

	const schemaParsed = validateKitchenState(structuredClone(legacyState));
	const guestSanitized = sanitizeKitchenState(structuredClone(legacyState));
	const serverValidated = backend.validateAppState(structuredClone(legacyState));
	assert.ok(schemaParsed);
	assert.ok(serverValidated);
	assert.deepEqual(schemaParsed, guestSanitized);
	assert.deepEqual(serverValidated, guestSanitized);

	const account = await backend.registerUser(
		'Legacy Roundtrip',
		`legacy-roundtrip-${Date.now()}@example.com`,
		'correct horse battery'
	);
	const saved = backend.saveState(account.user, serverValidated, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});
	const reloaded = backend.getState(account.user);
	assert.ok(reloaded);
	assert.deepEqual(reloaded, saved);
	assert.equal(reloaded.recipes[0]?.id, legacyRecipeId);
	assert.equal(reloaded.meals[0]?.id, '  meal-legacy  ');
	assert.equal(reloaded.meals[0]?.recipeId, legacyRecipeId);
	assert.equal(reloaded.shopping[0]?.id, '  shop-legacy  ');
	assert.equal(reloaded.shopping[0]?.sourceKey, legacyScopeKey);
	assert.equal(reloaded.preferences.ratings?.[legacyRecipeId], 5);

	// Export archive preserves exact whitespace-bearing IDs and ratings keys.
	const archive = await exportKitchenArchive({
		state: reloaded,
		user: account.user,
		confirmed: true,
		storage: memoryStorage(new Map()),
		fetcher: async () =>
			new Response(
				JSON.stringify({
					state: reloaded,
					userId: account.user.id,
					householdId: account.user.householdId
				}),
				{ status: 200, headers: { 'content-type': 'application/json', etag: '"v1"' } }
			)
	});
	const parsedArchive = JSON.parse(archive.json) as { state: AppState };
	assert.equal(parsedArchive.state.recipes[0]?.id, legacyRecipeId);
	assert.equal(parsedArchive.state.meals[0]?.recipeId, legacyRecipeId);
	assert.equal(parsedArchive.state.shopping[0]?.sourceKey, legacyScopeKey);
	assert.equal(parsedArchive.state.preferences.ratings?.[legacyRecipeId], 5);

	// Recipe-scoped shopping and recipe deletion continue matching the exact whitespace-bearing recipe ID.
	const scopedShop = shopForScope(
		reloaded.shopping,
		[
			{
				id: '  shop-legacy  ',
				name: 'collard greens',
				quantity: 2,
				unit: 'bunch',
				checked: false,
				category: 'Produce',
				sourceKey: legacyScopeKey
			},
			{
				id: 'shop-extra',
				name: 'lemon',
				quantity: 1,
				unit: 'piece',
				checked: false,
				sourceKey: legacyScopeKey
			}
		],
		legacyScopeKey
	);
	assert.equal(scopedShop.uncheckedCount, 2);
	assert.ok(scopedShop.shopping.every((item) => item.sourceKey === legacyScopeKey));

	const afterDelete = deleteRecipe({ ...reloaded, shopping: scopedShop.shopping }, legacyRecipeId);
	assert.equal(afterDelete.recipes.length, 0);
	assert.equal(afterDelete.meals.length, 0);
	assert.equal(afterDelete.shopping.length, 0);
	assert.equal(afterDelete.preferences.ratings?.[legacyRecipeId], undefined);
});

test('appStateSchema, validateAppState, repairLegacyKitchenState, and getState report duplicate or empty entity IDs without fabricating replacement IDs', async () => {
	const backend = await import(backendModulePath);
	const { appStateSchema, validateKitchenState } = await import('../src/lib/state-schema.ts');
	const { repairLegacyKitchenState } = await import('../src/lib/offline-sync.ts');

	const base = createNewUserState();
	const sampleRecipe = structuredClone(createInitialState().recipes[0]);
	const withDuplicates = {
		...base,
		pantry: [
			{ id: 'dup-pantry', name: 'olive oil', quantity: 1, unit: 'bottle', category: 'Pantry' },
			{ id: 'dup-pantry', name: 'vinegar', quantity: 1, unit: 'bottle', category: 'Pantry' }
		],
		recipes: [
			{ ...sampleRecipe, id: 'dup-recipe', title: 'First Recipe' },
			{ ...sampleRecipe, id: 'dup-recipe', title: 'Second Recipe' }
		],
		meals: [
			{ id: 'dup-meal', date: '2026-12-07', slot: 'Lunch', recipeId: 'dup-recipe', servings: 2 },
			{ id: 'dup-meal', date: '2026-12-08', slot: 'Dinner', recipeId: 'dup-recipe', servings: 2 }
		],
		shopping: [
			{ id: 'dup-shop', name: 'bread', quantity: 1, unit: 'loaf', checked: false },
			{ id: 'dup-shop', name: 'butter', quantity: 1, unit: 'stick', checked: false }
		]
	};

	const parsed = appStateSchema.safeParse(withDuplicates);
	assert.equal(parsed.success, false);
	const issuePaths = parsed.error.issues.map((issue) => issue.path.join('.'));
	assert.deepEqual(issuePaths, ['pantry.1.id', 'recipes.1.id', 'meals.1.id', 'shopping.1.id']);
	assert.equal(validateKitchenState(withDuplicates), null);
	assert.equal(backend.validateAppState(withDuplicates), null);
	assert.equal(repairLegacyKitchenState(withDuplicates, base), null);

	const withEmptyId = {
		...base,
		recipes: [{ ...sampleRecipe, id: '' }]
	};
	const emptyParsed = appStateSchema.safeParse(withEmptyId);
	assert.equal(emptyParsed.success, false);
	assert.equal(emptyParsed.error.issues[0]?.path.join('.'), 'recipes.0.id');
	assert.equal(backend.validateAppState(withEmptyId), null);

	// Corrupted duplicate IDs in SQLite fail getState instead of fabricating '-2' replacement identities.
	const account = await backend.registerUser(
		'Duplicate Rejector',
		`dup-reject-${Date.now()}@example.com`,
		'correct horse battery'
	);
	const db = backend.getDatabase();
	const { preferences: rawPrefs, ...rawDuplicateShared } = withDuplicates;
	db.prepare(
		`INSERT INTO household_state(household_id, state_json, version, updated_at) VALUES (?, ?, 1, ?)
		 ON CONFLICT(household_id) DO UPDATE SET state_json = excluded.state_json, version = household_state.version + 1`
	).run(account.user.householdId, JSON.stringify(rawDuplicateShared), Date.now());
	db.prepare(
		`INSERT INTO user_preferences(user_id, preferences_json, version, updated_at) VALUES (?, ?, 1, ?)
		 ON CONFLICT(user_id) DO UPDATE SET preferences_json = excluded.preferences_json, version = user_preferences.version + 1`
	).run(account.user.id, JSON.stringify(rawPrefs), Date.now());

	assert.equal(backend.getState(account.user), null);
});

test('sanitizeKitchenState and validateAppState preserve shopping provenance and restock floor metadata in identical key order', () => {
	const base = createNewUserState();
	base.shopping = [
		{
			id: 'unedited-1',
			name: 'lime',
			quantity: 2,
			unit: 'each',
			checked: false,
			sourceKey: 'week:2026-10-19',
			requirementKey: 'lime::count',
			requirementQuantity: 2
		},
		{
			id: 'edited-1',
			name: 'organic avocado',
			quantity: 0.123456,
			unit: 'bag',
			checked: false,
			category: 'Produce',
			sourceKey: 'week:2026-10-19',
			restockQuantity: 4,
			restockUnit: 'each',
			restockSample: false,
			requirementKey: 'avocado::count',
			requirementQuantity: 2,
			customized: true
		}
	];

	const validated = validateAppState(base);
	assert.ok(validated);
	const sanitized = sanitizeKitchenState(base);
	assert.equal(JSON.stringify(sanitized), JSON.stringify(base));
	assert.equal(JSON.stringify(validated), JSON.stringify(base));
	assert.equal('customized' in validated.shopping[0], false);

	// Reject legacy \u0000 separator or control characters at server boundary while upgrading/sanitizing in guest storage
	const legacySeparator = structuredClone(base);
	legacySeparator.shopping[1].requirementKey = 'avocado\u0000count';
	assert.equal(validateAppState(legacySeparator), null);
	const sanitizedLegacy = sanitizeKitchenState(legacySeparator);
	assert.ok(validateAppState(sanitizedLegacy));
	assert.equal(sanitizedLegacy.shopping[1].requirementKey, 'avocado::count');

	const nonPrintable = structuredClone(base);
	nonPrintable.shopping[1].requirementKey = 'avocado\u0007::count';
	assert.equal(validateAppState(nonPrintable), null);
	const sanitizedControl = sanitizeKitchenState(nonPrintable);
	assert.ok(validateAppState(sanitizedControl));
	assert.equal(sanitizedControl.shopping[1].requirementKey, 'avocado ::count');

	const oversized = structuredClone(base);
	oversized.shopping[1].requirementKey = 'o'.repeat(300);
	assert.equal(validateAppState(oversized), null);
	const sanitizedOversized = sanitizeKitchenState(oversized);
	assert.ok(validateAppState(sanitizedOversized));
	assert.equal(sanitizedOversized.shopping[1].requirementKey?.length, 260);
});

test('optional meal notes validate, strictly normalize, and sanitize without undefined keys', () => {
	const base = createNewUserState();
	const recipe = structuredClone(createInitialState().recipes[0]!);
	base.recipes = [recipe];
	base.meals = [
		{
			id: 'note-dinner',
			date: '2026-12-06',
			slot: 'Dinner',
			note: 'Thai takeout'
		},
		{
			id: 'recipe-with-note',
			date: '2026-12-07',
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 3,
			note: 'Pack extra lime wedges'
		}
	];

	assert.equal(isKitchenState(base), true);
	assert.equal(isStrictlyNormalizedKitchenState(base), true);
	const validated = validateAppState(base);
	assert.ok(validated);
	assert.deepEqual(Object.keys(validated.meals[0]!).sort(), ['date', 'id', 'note', 'slot']);
	assert.equal('recipeId' in validated.meals[0]!, false);
	assert.equal('servings' in validated.meals[0]!, false);

	// Reject meals missing both recipeId and note, recipe meals missing integer servings, and notes > 200 chars
	const missingBoth = structuredClone(base);
	missingBoth.meals = [{ id: 'empty-meal', date: '2026-12-06', slot: 'Dinner' }];
	assert.equal(isKitchenState(missingBoth), false);
	assert.equal(isStrictlyNormalizedKitchenState(missingBoth), false);
	assert.equal(validateAppState(missingBoth), null);

	const recipeWithoutServings = structuredClone(base);
	recipeWithoutServings.meals = [
		{ id: 'no-servings', date: '2026-12-06', slot: 'Dinner', recipeId: recipe.id }
	];
	assert.equal(isKitchenState(recipeWithoutServings), false);
	assert.equal(isStrictlyNormalizedKitchenState(recipeWithoutServings), false);
	assert.equal(validateAppState(recipeWithoutServings), null);

	const overlongNote = structuredClone(base);
	overlongNote.meals = [
		{ id: 'long-note', date: '2026-12-06', slot: 'Dinner', note: 'n'.repeat(201) }
	];
	assert.equal(isKitchenState(overlongNote), false);
	assert.equal(isStrictlyNormalizedKitchenState(overlongNote), false);
	assert.equal(validateAppState(overlongNote), null);

	const untrimmedNote = structuredClone(base);
	untrimmedNote.meals = [
		{ id: 'padded-note', date: '2026-12-06', slot: 'Dinner', note: '  Dinner at Sam’s  ' }
	];
	assert.equal(isStrictlyNormalizedKitchenState(untrimmedNote), false);

	// sanitizeKitchenState trims/clamps notes to 200 chars, strips completion metadata on note-only meals, and drops blank entries
	const sanitized = sanitizeKitchenState({
		...base,
		meals: [
			{
				id: 'padded-note',
				date: '2026-12-06',
				slot: 'Dinner',
				note: '  Dinner at Sam’s  ',
				completedAt: '2026-12-06T19:00:00.000Z',
				leftoverServings: 2
			},
			{
				id: 'clamped-note',
				date: '2026-12-07',
				slot: 'Breakfast',
				note: `  ${'x'.repeat(240)}  `
			},
			{
				id: 'blank-dropped',
				date: '2026-12-08',
				slot: 'Lunch',
				recipeId: '   ',
				note: '   '
			}
		]
	});
	assert.equal(sanitized.meals.length, 2);
	assert.deepEqual(sanitized.meals[0], {
		id: 'padded-note',
		date: '2026-12-06',
		slot: 'Dinner',
		note: 'Dinner at Sam’s'
	});
	assert.equal('recipeId' in sanitized.meals[0]!, false);
	assert.equal('servings' in sanitized.meals[0]!, false);
	assert.equal('completedAt' in sanitized.meals[0]!, false);
	assert.equal('leftoverServings' in sanitized.meals[0]!, false);
	assert.equal(sanitized.meals[1]!.note?.length, 200);
	assert.equal(isStrictlyNormalizedKitchenState(sanitized), true);
	assert.ok(validateAppState(sanitized));
});

test('preferences.pinnedTags enforces 1..60 chars up to 24 shortcuts, omits empty arrays, and scopes per user in user_preferences', async () => {
	const {
		createHouseholdInvite,
		getState,
		getStateEtag,
		joinHousehold,
		registerUser,
		saveStateWithEtag
	} = await import(backendModulePath);
	const base = createNewUserState();

	// Empty pinnedTags is rejected by strict normalized check and omitted during sanitization/validation
	const withEmptyPins = structuredClone(base);
	withEmptyPins.preferences.pinnedTags = [];
	assert.equal(isStrictlyNormalizedKitchenState(withEmptyPins), false);
	const normalizedEmpty = validateAppState(withEmptyPins);
	assert.ok(normalizedEmpty);
	assert.equal(normalizedEmpty.preferences.pinnedTags, undefined);
	assert.equal('pinnedTags' in normalizedEmpty.preferences, false);

	// Overlong (>60 chars) or >24 items are rejected by validateAppState and clamped/filtered by sanitizeKitchenState
	const tooLongPin = structuredClone(base);
	tooLongPin.preferences.pinnedTags = ['a'.repeat(61)];
	assert.equal(isKitchenState(tooLongPin), false);
	assert.equal(validateAppState(tooLongPin), null);

	const tooManyPins = structuredClone(base);
	tooManyPins.preferences.pinnedTags = Array.from({ length: 25 }, (_, i) => `tag-${i}`);
	assert.equal(isKitchenState(tooManyPins), false);
	assert.equal(validateAppState(tooManyPins), null);

	const rawGuest = {
		...structuredClone(base),
		preferences: {
			...structuredClone(base.preferences),
			pinnedTags: [
				'  weeknight  ',
				'Weeknights',
				'high-protein',
				'high protein',
				'',
				'z'.repeat(61),
				...Array.from({ length: 26 }, (_, i) => `extra-${i}`)
			]
		}
	};
	const sanitized = sanitizeKitchenState(rawGuest);
	assert.equal(sanitized.preferences.pinnedTags?.length, 24);
	assert.equal(sanitized.preferences.pinnedTags?.[0], 'weeknight');
	assert.equal(sanitized.preferences.pinnedTags?.[1], 'high-protein');
	assert.equal(sanitized.preferences.pinnedTags?.[2], 'extra-0');
	assert.equal(sanitized.preferences.pinnedTags?.includes('z'.repeat(60)), false);
	assert.equal(isStrictlyNormalizedKitchenState(sanitized), true);

	const onlyOverlongPin = sanitizeKitchenState({
		...structuredClone(base),
		preferences: {
			...structuredClone(base.preferences),
			pinnedTags: ['   ', 'z'.repeat(61)]
		}
	});
	assert.equal(onlyOverlongPin.preferences.pinnedTags, undefined);
	assert.equal('pinnedTags' in onlyOverlongPin.preferences, false);
	assert.equal(isStrictlyNormalizedKitchenState(onlyOverlongPin), true);

	// Database scopes pinnedTags to user_preferences per cook within a shared household
	const ownerAccount = await registerUser(
		'Cook One',
		`pins-owner-${Date.now()}@example.com`,
		'correct-horse-battery-staple'
	);
	const partnerAccount = await registerUser(
		'Cook Two',
		`pins-partner-${Date.now()}@example.com`,
		'correct-horse-battery-staple'
	);
	const invite = createHouseholdInvite(ownerAccount.user);
	const joinedPartner = joinHousehold(partnerAccount.user, invite.inviteCode);

	const ownerState = createNewUserState();
	ownerState.preferences.pinnedTags = ['weeknight', 'vegetarian'];
	const initialEtag = getStateEtag(ownerAccount.user);
	const firstSaved = saveStateWithEtag(ownerAccount.user, ownerState, {
		ifMatch: initialEtag,
		ifNoneMatch: null
	});

	const ownerRead = getState(ownerAccount.user);
	const partnerRead = getState(joinedPartner);
	assert.ok(ownerRead);
	assert.ok(partnerRead);
	assert.deepEqual(ownerRead.preferences.pinnedTags, ['weeknight', 'vegetarian']);
	assert.equal(partnerRead.preferences.pinnedTags, undefined);
	assert.equal('pinnedTags' in partnerRead.preferences, false);

	// Clearing pinnedTags omits the key so equal(merged.state, remoteState) holds
	delete ownerState.preferences.pinnedTags;
	saveStateWithEtag(ownerAccount.user, ownerState, {
		ifMatch: firstSaved.etag,
		ifNoneMatch: null
	});
	const clearedRead = getState(ownerAccount.user);
	assert.ok(clearedRead);
	assert.equal(clearedRead.preferences.pinnedTags, undefined);
	assert.equal('pinnedTags' in clearedRead.preferences, false);
});

test('sanitizeKitchenState enforces dismissedShopping caps, trimming, slicing, and empty cleanup', () => {
	const base = createInitialState();

	// Empty, non-record, or all-invalid dismissedShopping is omitted.
	for (const emptyInput of [
		undefined,
		null,
		[],
		{},
		{ '   ': { milk: true } },
		{ 'week-1': null, 'week-2': [], 'week-3': { '  ': true, eggs: false, butter: 1 } }
	]) {
		const sanitizedEmpty = sanitizeKitchenState({
			...base,
			dismissedShopping: emptyInput
		});
		assert.equal(sanitizedEmpty.dismissedShopping, undefined);
		assert.equal('dismissedShopping' in sanitizedEmpty, false);
		assert.ok(validateAppState(sanitizedEmpty));
	}

	// Trimming, slicing (200-char scopes, 260-char keys), and 200-scope / 1,000-entry caps.
	const rawDismissed: Record<string, unknown> = {};
	const longScopeRaw = `  ${'s'.repeat(230)}  `;
	const longKeyRaw = `  ${'k'.repeat(290)}  `;
	const firstScopeEntries: Record<string, unknown> = {
		'   ': true,
		ignoredFalse: false,
		ignoredNumber: 1,
		[longKeyRaw]: true
	};
	for (let i = 0; i < 1_005; i += 1) {
		firstScopeEntries[`  item-${i}  `] = true;
	}
	rawDismissed[longScopeRaw] = firstScopeEntries;
	rawDismissed['empty-scope'] = { skipped: false };
	for (let s = 1; s < 205; s += 1) {
		rawDismissed[`  scope-${s}  `] = { [`key-${s}`]: true };
	}

	const sanitized = sanitizeKitchenState({ ...base, dismissedShopping: rawDismissed });
	assert.ok(sanitized.dismissedShopping);
	const expectedLongScope = 's'.repeat(200);
	const expectedLongKey = 'k'.repeat(260);
	assert.equal(Object.keys(sanitized.dismissedShopping).length, 200);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, expectedLongScope), true);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 'empty-scope'), false);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 'scope-199'), true);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 'scope-200'), false);

	const longScopeEntries = sanitized.dismissedShopping[expectedLongScope];
	assert.equal(Object.keys(longScopeEntries).length, 1_000);
	assert.equal(longScopeEntries[expectedLongKey], true);
	assert.equal(longScopeEntries['item-998'], true);
	assert.equal(Object.hasOwn(longScopeEntries, 'item-999'), false);
	assert.ok(validateAppState(sanitized));
});

test('sanitizeKitchenState handles colliding dismissedShopping keys, colliding scopes, and prototype property names', () => {
	const base = createInitialState();

	// Colliding trimmed and sliced keys do not double-count against the 1,000-entry cap.
	const sharedKeyPrefix = 'p'.repeat(260);
	const collidingEntries: Record<string, boolean> = {
		' apple ': true,
		apple: true,
		[`${sharedKeyPrefix}-first`]: true,
		[`${sharedKeyPrefix}-second`]: true,
		toString: true,
		constructor: true,
		hasOwnProperty: true
	};
	Object.defineProperty(collidingEntries, '__proto__', {
		value: true,
		enumerable: true,
		configurable: true,
		writable: true
	});
	// Add 996 more unique keys so total unique own enumerable keys reaches 1,001 before the cap:
	// 5 valid unique keys above (apple, sharedKeyPrefix, toString, constructor, hasOwnProperty) + 996 = 1,001.
	for (let i = 0; i < 996; i += 1) {
		collidingEntries[`k-${i}`] = true;
	}

	// Colliding trimmed and sliced scopes preserve last-write-wins without double-counting against the 200-scope cap.
	const sharedScopePrefix = 'w'.repeat(200);
	const rawDismissed: Record<string, Record<string, boolean>> = {
		' week-1 ': { oldItem: true },
		'week-1': { newItem: true },
		// A colliding scope whose entries are all invalid must not overwrite the existing scope.
		'  week-1  ': { ignored: false },
		[`${sharedScopePrefix}-a`]: { first: true },
		[`${sharedScopePrefix}-b`]: { second: true },
		toString: collidingEntries,
		constructor: { cItem: true }
	};
	Object.defineProperty(rawDismissed, '__proto__', {
		value: { protoItem: true },
		enumerable: true,
		configurable: true,
		writable: true
	});
	// 4 unique valid scopes above (week-1, sharedScopePrefix, toString, constructor) + 197 = 201 before cap.
	for (let s = 0; s < 197; s += 1) {
		rawDismissed[`s-${s}`] = { ok: true };
	}

	const sanitized = sanitizeKitchenState({ ...base, dismissedShopping: rawDismissed });
	assert.ok(sanitized.dismissedShopping);
	assert.equal(Object.keys(sanitized.dismissedShopping).length, 200);
	assert.deepEqual(sanitized.dismissedShopping['week-1'], { newItem: true });
	assert.deepEqual(sanitized.dismissedShopping[sharedScopePrefix], { second: true });
	assert.equal(Object.getPrototypeOf(sanitized.dismissedShopping), Object.prototype);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, '__proto__'), false);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 'toString'), true);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 'constructor'), true);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 's-195'), true);
	assert.equal(Object.hasOwn(sanitized.dismissedShopping, 's-196'), false);

	const toStringEntries = sanitized.dismissedShopping['toString'];
	assert.equal(Object.keys(toStringEntries).length, 1_000);
	assert.equal(toStringEntries.apple, true);
	assert.equal(toStringEntries[sharedKeyPrefix], true);
	assert.equal(toStringEntries['toString'], true);
	assert.equal(toStringEntries['constructor'], true);
	assert.equal(toStringEntries['hasOwnProperty'], true);
	assert.equal(Object.hasOwn(toStringEntries, '__proto__'), false);
	assert.equal(Object.hasOwn(toStringEntries, 'k-994'), true);
	assert.equal(Object.hasOwn(toStringEntries, 'k-995'), false);

	// Prototype-only __proto__ scope with no other valid scopes produces undefined.
	const protoOnlyScopes: Record<string, Record<string, boolean>> = {};
	Object.defineProperty(protoOnlyScopes, '__proto__', {
		value: { onlyProto: true },
		enumerable: true,
		configurable: true,
		writable: true
	});
	const sanitizedProtoOnly = sanitizeKitchenState({
		...base,
		dismissedShopping: protoOnlyScopes
	});
	assert.equal(sanitizedProtoOnly.dismissedShopping, undefined);
	assert.equal('dismissedShopping' in sanitizedProtoOnly, false);

	// Clean prototype-safe fixture validates against server schema.
	const schemaValidFixture = sanitizeKitchenState({
		...base,
		dismissedShopping: {
			' week-1 ': { ' apple ': true, apple: true, toString: true },
			'week-1': { ' banana ': true, toString: true }
		}
	});
	assert.deepEqual(schemaValidFixture.dismissedShopping, {
		'week-1': { banana: true, toString: true }
	});
	assert.ok(validateAppState(schemaValidFixture));
});

test('sanitizeKitchenState avoids quadratic Object.keys allocations on multi-scope dismissedShopping fixtures', () => {
	const base = createInitialState();
	const dismissedShopping: Record<string, Record<string, boolean>> = {};
	for (let s = 0; s < 10; s += 1) {
		const entries: Record<string, boolean> = {};
		for (let k = 0; k < 500; k += 1) {
			entries[`item-${s}-${k}`] = true;
		}
		dismissedShopping[`scope-${s}`] = entries;
	}
	const fixture = { ...base, dismissedShopping };

	const originalObjectKeys = Object.keys;
	let objectKeysCalls = 0;
	Object.keys = function countObjectKeys(target: object) {
		objectKeysCalls += 1;
		return originalObjectKeys(target);
	};
	let sanitized: AppState;
	try {
		sanitized = sanitizeKitchenState(fixture);
	} finally {
		Object.keys = originalObjectKeys;
	}

	assert.equal(objectKeysCalls, 0);
	assert.ok(sanitized.dismissedShopping);
	assert.equal(Object.keys(sanitized.dismissedShopping).length, 10);
	assert.equal(Object.keys(sanitized.dismissedShopping['scope-9']).length, 500);
});

test('sanitizeKitchenState preserves valid menus, deduplicates ids, and enforces 50-menu and 42-item caps', () => {
	const base = createInitialState();
	const manyItems = Array.from({ length: 50 }, (_, index) => ({
		dayOffset: index % 7,
		slot: 'Dinner',
		note: `Dish ${index + 1}`
	}));
	const rawMenus = Array.from({ length: 55 }, (_, index) => ({
		id: index === 1 ? 'menu-0' : `menu-${index}`,
		name: `  Menu ${index}  `,
		days: 5,
		items: index === 0 ? manyItems : [{ dayOffset: 0, slot: 'Lunch', note: 'Soup' }]
	}));
	const sanitized = sanitizeKitchenState({ ...base, menus: rawMenus });
	assert.ok(sanitized.menus);
	assert.equal(sanitized.menus.length, 50);
	assert.equal(sanitized.menus[0]?.name, 'Menu 0');
	assert.equal(sanitized.menus[0]?.items.length, 42);
	assert.equal(new Set(sanitized.menus.map((m) => m.id)).size, 50);
	assert.ok(validateAppState(sanitized));
});

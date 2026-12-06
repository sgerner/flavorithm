import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import { createInitialState, createNewUserState, defaultPreferences } from '../src/lib/data.ts';
import { buildShoppingList } from '../src/lib/domain.ts';
import { writePendingJournal } from '../src/lib/offline-sync.ts';
import {
	clearAccountStorage,
	clearGuestData,
	clearGuestKitchen,
	HOUSEHOLD_LOCKED_EDIT_MESSAGE,
	HOUSEHOLD_LOCKED_EXPORT_MESSAGE,
	isHouseholdViewLocked,
	isLocalSessionExpiredResponse,
	quarantineLegacyKitchen,
	readCachedAccount,
	resolveLocalAuthTransition,
	resolveRegistrationGuestSeed,
	restoreExpiredSessionAccount,
	restoreGuestKitchen,
	sanitizeKitchenState,
	SESSION_EXPIRED_CODE,
	shouldPersistGuestKitchen,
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

test('clearAccountStorage deletes user-scoped keys without touching guest or other accounts', () => {
	const values = new Map<string, string>([
		['flavorithm-confirmed:v1:user%3A1:home-1', '{"ok":true}'],
		['flavorithm-pending-journal:v1:user%3A1:home-1:tab-a', '{"pending":true}'],
		['flavorithm-voice:user:1', '{"provider":"groq"}'],
		['flavorithm-pending-journal:v1:user-2:home-2:tab-b', '{"other":true}'],
		['flavorithm-guest-kitchen', '{"guest":true}'],
		['flavorithm-started', 'yes'],
		['flavorithm-legacy-kitchen-backup', '{"legacy":true}']
	]);
	clearAccountStorage(memoryStorage(values), 'user:1');
	assert.equal(values.has('flavorithm-confirmed:v1:user%3A1:home-1'), false);
	assert.equal(values.has('flavorithm-pending-journal:v1:user%3A1:home-1:tab-a'), false);
	assert.equal(values.has('flavorithm-voice:user:1'), false);
	assert.equal(values.get('flavorithm-pending-journal:v1:user-2:home-2:tab-b'), '{"other":true}');
	assert.equal(values.get('flavorithm-guest-kitchen'), '{"guest":true}');
	assert.equal(values.get('flavorithm-started'), 'yes');
	assert.equal(values.get('flavorithm-legacy-kitchen-backup'), '{"legacy":true}');
});

test('resolveLocalAuthTransition and resolveRegistrationGuestSeed isolate expired household state', () => {
	const alice: User = {
		id: 'alice',
		householdId: 'home-a',
		name: 'Alice',
		email: 'a@example.test'
	};
	const bob: User = { id: 'bob', householdId: 'home-b', name: 'Bob', email: 'b@example.test' };

	assert.deepEqual(
		resolveLocalAuthTransition({
			previousMode: 'local',
			nextMode: 'local',
			previousUser: alice,
			nextUser: null
		}),
		{
			managedAuth: false,
			modeChanged: false,
			localSessionExpired: true,
			changedIdentity: false
		}
	);
	assert.deepEqual(
		resolveLocalAuthTransition({
			previousMode: 'local',
			nextMode: 'local',
			previousUser: alice,
			nextUser: bob
		}),
		{
			managedAuth: false,
			modeChanged: false,
			localSessionExpired: false,
			changedIdentity: true
		}
	);
	assert.deepEqual(
		resolveLocalAuthTransition({
			previousMode: 'local',
			nextMode: 'local',
			previousUser: alice,
			nextUser: { ...alice }
		}),
		{
			managedAuth: false,
			modeChanged: false,
			localSessionExpired: false,
			changedIdentity: false
		}
	);
	assert.deepEqual(
		resolveLocalAuthTransition({
			previousMode: 'local',
			nextMode: 'local',
			previousUser: alice,
			nextUser: { ...alice, householdId: 'home-reassigned' }
		}),
		{
			managedAuth: false,
			modeChanged: false,
			localSessionExpired: false,
			changedIdentity: true
		}
	);
	assert.deepEqual(
		resolveLocalAuthTransition({
			previousMode: 'oidc',
			nextMode: 'oidc',
			previousUser: alice,
			nextUser: null
		}),
		{
			managedAuth: true,
			modeChanged: false,
			localSessionExpired: false,
			changedIdentity: true
		}
	);

	const guestSaved = createInitialState();
	guestSaved.pantry = [
		{ id: 'guest-rice', name: 'basmati rice', quantity: 5, unit: 'cups', category: 'Grains' }
	];
	const householdState = createInitialState();
	householdState.pantry = [
		{ id: 'secret-truffle', name: 'black truffle', quantity: 2, unit: 'oz', category: 'Produce' }
	];
	const storage = memoryStorage(
		new Map([['flavorithm-guest-kitchen', JSON.stringify(guestSaved)]])
	);
	const seededDuringExpiry = resolveRegistrationGuestSeed(storage, householdState, {
		sessionExpired: true,
		user: alice
	});
	assert.deepEqual(seededDuringExpiry.pantry, guestSaved.pantry);
	assert.equal(
		seededDuringExpiry.pantry.some((item) => item.id === 'secret-truffle'),
		false
	);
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
		shouldPersistGuestKitchen({
			managedAuth: false,
			user: null,
			sessionExpired: false,
			guestPersistenceReady: true
		}),
		true
	);
	assert.equal(
		shouldPersistGuestKitchen({
			managedAuth: false,
			user: null,
			sessionExpired: true,
			guestPersistenceReady: true
		}),
		false
	);
	assert.equal(
		shouldPersistGuestKitchen({
			managedAuth: false,
			user,
			sessionExpired: false,
			guestPersistenceReady: true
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

	assert.equal(isHouseholdViewLocked({ user: null, sessionExpired: false }), false);
	assert.equal(isHouseholdViewLocked({ user: null, sessionExpired: true }), false);
	assert.equal(isHouseholdViewLocked({ user, sessionExpired: false }), false);
	assert.equal(isHouseholdViewLocked({ user, sessionExpired: true }), true);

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

test('sanitizeKitchenState enforces integer servings, trims blank pantry categories, and canonicalizes ratings key order', () => {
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

	assert.equal(sanitizedA.recipes[0].servings, 3);
	assert.equal(Number.isInteger(sanitizedA.recipes[0].servings), true);
	assert.equal(sanitizedA.recipes[0].provenance, 'manual');
	assert.equal(sanitizedA.meals[0].servings, 3);
	assert.equal(Number.isInteger(sanitizedA.meals[0].servings), true);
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
	assert.equal(validateAppState(fractionalRecipeServings), null);
	assert.equal(isKitchenState(fractionalRecipeServings), false);
	assert.equal(isStrictlyNormalizedKitchenState(fractionalRecipeServings), false);

	const fractionalMealServings = structuredClone(sanitizedA);
	fractionalMealServings.meals[0] = {
		...fractionalMealServings.meals[0]!,
		servings: 1.5
	};
	assert.equal(validateAppState(fractionalMealServings), null);
	assert.equal(isKitchenState(fractionalMealServings), false);
	assert.equal(isStrictlyNormalizedKitchenState(fractionalMealServings), false);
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

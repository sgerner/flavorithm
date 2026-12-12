import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { buildShoppingList } from '../src/lib/domain.ts';
import { sanitizeKitchenState } from '../src/lib/guest-storage.ts';
import {
	completeMeal,
	completeRecipe,
	deleteShoppingRow,
	reconcileShoppingList,
	reopenMeal,
	shopMealPlanScope,
	transferPurchasedItemsToPantry,
	upsertMeal
} from '../src/lib/kitchen-workflows.ts';
import {
	captureJournalWriterRefs,
	causallyIncludesDelta,
	clearPendingJournalRecords,
	cloneKitchenValue,
	composePendingKitchenJournalForSync,
	derivePostHandoffBase,
	filterUnfoldedJournalRecords,
	isKitchenState,
	jsonEqual,
	matchesReviewedJournalWriters,
	MAX_QUARANTINED_JOURNAL_ENTRIES,
	mergeKitchenStates,
	mergeKitchenStatesForSync,
	mergePendingKitchenJournal,
	orderPendingJournalRecords,
	readPendingJournal,
	readQuarantinedJournal,
	syncPendingKitchenJournal,
	type PendingJournalRecord,
	writePending,
	writePendingJournal
} from '../src/lib/offline-sync.ts';
import {
	appStateSchema,
	isStrictlyNormalizedKitchenState,
	MAX_MENUS,
	validateKitchenState
} from '../src/lib/state-schema.ts';
import type { AppState, Meal, Recipe } from '../src/lib/types.ts';

function createSeededRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pick<T>(items: readonly T[], rng: () => number): T {
	return items[Math.floor(rng() * items.length)];
}

const PROPERTY_DATES = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];

const PROPERTY_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;

const PROPERTY_UNITS = ['cup', 'piece', 'tbsp', 'lb'] as const;

const PROPERTY_MEAL_IDS = ['meal-0', 'meal-1', 'meal-2', 'meal-3', 'meal-4', 'meal-5'];

const PROPERTY_SHOP_IDS = ['shop-0', 'shop-1', 'shop-2', 'shop-3', 'shop-4', 'shop-5'];

const EXTRA_RECIPE_IDS = ['prop-recipe-4', 'prop-recipe-5'];

function makePropertyRecipe(template: Recipe, id: string, titleSuffix: string): Recipe {
	return {
		...structuredClone(template),
		id,
		title: `Property ${titleSuffix}`,
		saved: true,
		sampleSaved: false
	};
}

function createMealShoppingSeedState(rng: () => number): AppState {
	const starter = createInitialState();
	const state = createNewUserState();
	state.recipes = [0, 1, 2, 3].map((index) =>
		makePropertyRecipe(
			starter.recipes[index % starter.recipes.length],
			`prop-recipe-${index}`,
			`${index}`
		)
	);
	const initialMeals = Math.floor(rng() * 3);
	for (let i = 0; i < initialMeals; i += 1) {
		const id = PROPERTY_MEAL_IDS[i];
		const recipe = pick(state.recipes, rng);
		state.meals.push({
			id,
			date: pick(PROPERTY_DATES, rng),
			slot: pick(PROPERTY_SLOTS, rng),
			recipeId: recipe.id,
			servings: 1 + Math.floor(rng() * 4)
		});
	}
	const initialShop = Math.floor(rng() * 3);
	for (let i = 0; i < initialShop; i += 1) {
		const id = PROPERTY_SHOP_IDS[i];
		state.shopping.push({
			id,
			name: `Item ${i}`,
			quantity: 1 + Math.floor(rng() * 5),
			unit: pick(PROPERTY_UNITS, rng),
			checked: rng() < 0.3,
			...(rng() < 0.4 ? { sourceKey: `week:2026-11-02:${id}` } : {})
		});
	}
	return state;
}

function mutateMealsAndShoppingStep(
	current: AppState,
	baseline: AppState,
	rng: () => number,
	allowRecipeDelete = true
): AppState {
	const next = structuredClone(current);
	const ops = 1 + Math.floor(rng() * 3);
	for (let step = 0; step < ops; step += 1) {
		const action = Math.floor(rng() * 10);
		if (action <= 1) {
			// Plan or replace a meal for an available recipe.
			if (!next.recipes.length) continue;
			const mealId = pick(PROPERTY_MEAL_IDS, rng);
			const recipe = pick(next.recipes, rng);
			const meal: Meal = {
				id: mealId,
				date: pick(PROPERTY_DATES, rng),
				slot: pick(PROPERTY_SLOTS, rng),
				recipeId: recipe.id,
				servings: 1 + Math.floor(rng() * 6),
				...(rng() < 0.25
					? {
							completedAt: `2026-11-0${2 + Math.floor(rng() * 5)}T18:00:00.000Z`,
							leftoverServings: Math.floor(rng() * 3)
						}
					: {})
			};
			const existingIndex = next.meals.findIndex((entry) => entry.id === mealId);
			if (existingIndex === -1) next.meals.push(meal);
			else next.meals[existingIndex] = meal;
		} else if (action === 2 && next.meals.length) {
			// Update meal servings/slot/completion/leftovers.
			const target = pick(next.meals, rng);
			const kind = Math.floor(rng() * 3);
			if (kind === 0) {
				if (target.servings === undefined) continue;
				target.servings = 1 + ((target.servings % 6) + 1);
			} else if (kind === 1) {
				target.slot = pick(PROPERTY_SLOTS, rng);
				target.date = pick(PROPERTY_DATES, rng);
			} else {
				target.completedAt = '2026-11-06T19:30:00.000Z';
				target.leftoverServings = ((target.leftoverServings ?? 0) + 1) % 4;
			}
		} else if (action === 3 && next.meals.length) {
			// Delete a meal.
			const removeIndex = Math.floor(rng() * next.meals.length);
			next.meals.splice(removeIndex, 1);
		} else if (action === 4) {
			// Revert a meal back to baseline state (if its recipe still exists).
			const mealId = pick(PROPERTY_MEAL_IDS, rng);
			const baseMeal = baseline.meals.find((entry) => entry.id === mealId);
			const idx = next.meals.findIndex((entry) => entry.id === mealId);
			if (!baseMeal) {
				if (idx !== -1) next.meals.splice(idx, 1);
			} else if (next.recipes.some((recipe) => recipe.id === baseMeal.recipeId)) {
				if (idx === -1) next.meals.push(structuredClone(baseMeal));
				else next.meals[idx] = structuredClone(baseMeal);
			}
		} else if (action === 5) {
			// Add a recipe (and sometimes plan a meal for it).
			const extraId = pick(EXTRA_RECIPE_IDS, rng);
			if (!next.recipes.some((recipe) => recipe.id === extraId)) {
				const template = createInitialState().recipes[0];
				next.recipes.push(makePropertyRecipe(template, extraId, extraId));
				if (rng() < 0.6) {
					const mealId = pick(PROPERTY_MEAL_IDS, rng);
					const planned: Meal = {
						id: mealId,
						date: pick(PROPERTY_DATES, rng),
						slot: pick(PROPERTY_SLOTS, rng),
						recipeId: extraId,
						servings: 2
					};
					const idx = next.meals.findIndex((entry) => entry.id === mealId);
					if (idx === -1) next.meals.push(planned);
					else next.meals[idx] = planned;
				}
			}
		} else if (action === 6 && allowRecipeDelete && next.recipes.length > 2) {
			// Delete a recipe and locally drop any meals referencing it.
			const removable = next.recipes[Math.floor(rng() * next.recipes.length)];
			next.recipes = next.recipes.filter((recipe) => recipe.id !== removable.id);
			next.meals = next.meals.filter((meal) => meal.recipeId !== removable.id);
		} else if (action === 7) {
			// Add or update a shopping item.
			const shopId = pick(PROPERTY_SHOP_IDS, rng);
			const existing = next.shopping.find((item) => item.id === shopId);
			if (!existing) {
				next.shopping.push({
					id: shopId,
					name: `Ingredient ${shopId}`,
					quantity: 1 + Math.floor(rng() * 6),
					unit: pick(PROPERTY_UNITS, rng),
					checked: rng() < 0.5,
					...(rng() < 0.4 ? { sourceKey: `auto:${shopId}` } : {})
				});
			} else {
				if (rng() < 0.5) existing.checked = !existing.checked;
				else existing.quantity = Math.max(0.5, Math.round((existing.quantity + 1.5) * 10) / 10);
			}
		} else if (action === 8 && next.shopping.length) {
			// Delete a shopping item.
			next.shopping.splice(Math.floor(rng() * next.shopping.length), 1);
		} else {
			// Revert a shopping item back to baseline state.
			const shopId = pick(PROPERTY_SHOP_IDS, rng);
			const baseShop = baseline.shopping.find((item) => item.id === shopId);
			const idx = next.shopping.findIndex((item) => item.id === shopId);
			if (!baseShop) {
				if (idx !== -1) next.shopping.splice(idx, 1);
			} else if (idx === -1) {
				next.shopping.push(structuredClone(baseShop));
			} else {
				next.shopping[idx] = structuredClone(baseShop);
			}
		}
	}
	assert.equal(isKitchenState(next), true);
	return next;
}

function assertSameIdCollection(
	actual: Array<{ id: string }>,
	expected: Array<{ id: string }>,
	label: string
): void {
	assert.equal(
		new Set(actual.map((item) => item.id)).size,
		actual.length,
		`${label} must have unique IDs`
	);
	assert.equal(actual.length, expected.length, `${label} length mismatch`);
	const expectedById = new Map(expected.map((item) => [item.id, item]));
	for (const item of actual) {
		assert.equal(jsonEqual(item, expectedById.get(item.id)), true, `${label}[${item.id}] mismatch`);
	}
}

function assertNoOrphanedMeals(state: AppState): void {
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	for (const meal of state.meals) {
		if (meal.recipeId === undefined) continue;
		assert.ok(
			recipeIds.has(meal.recipeId),
			`Meal ${meal.id} references missing recipe ${meal.recipeId}`
		);
	}
}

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

test('distinct completed meals sum pantry deductions, while manual equal edits conflict and retries stay idempotent', async () => {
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
	assert.equal(result.conflicts.length, 0);
	assert.equal(result.state.pantry[0].quantity, 0);
	assert.deepEqual(
		result.state.meals
			.filter((meal) => meal.completedAt)
			.map((meal) => meal.id)
			.sort(),
		['meal-one', 'meal-two']
	);
	let savedMealsSync = 0;
	const syncedMeals = await syncPendingKitchenJournal(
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
				savedMealsSync += 1;
				return { state, etag: 'saved' };
			}
		}
	);
	assert.equal(syncedMeals.saved, true);
	assert.equal(savedMealsSync, 1);
	assert.equal(syncedMeals.state.pantry[0].quantity, 0);

	const manualLocal = structuredClone(base);
	manualLocal.pantry[0].quantity = 1;
	manualLocal.preferences.maxTime = 25;
	const manualRemote = structuredClone(base);
	manualRemote.pantry[0].quantity = 1;
	manualRemote.preferences.allergies = 'sesame';
	let writes = 0;
	const blocked = await syncPendingKitchenJournal(
		[
			{
				writerId: 'legacy-main',
				pending: {
					userId: 'a',
					householdId: 'home',
					base,
					local: manualLocal,
					etag: 'old',
					updatedAt: 0
				},
				keys: []
			}
		],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({
				state: manualRemote,
				etag: 'current',
				userId: 'a',
				householdId: 'home'
			}),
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

test('merging a checked weekly purchase with a refreshed meal plan keeps the purchase and adds an unchecked shortage row', () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'olive oil', quantity: 1, unit: 'cup' }];
	base.meals = [
		{ id: 'tue-dinner', date: '2026-10-20', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	base.shopping = reconcileShoppingList(
		[],
		buildShoppingList([recipe], base.pantry, base.meals),
		'week:2026-10-19'
	);

	const local = structuredClone(base);
	local.shopping[0].checked = true;

	const remote = structuredClone(base);
	remote.meals[0].servings = 6;
	remote.shopping = reconcileShoppingList(
		remote.shopping,
		buildShoppingList([recipe], remote.pantry, remote.meals),
		'week:2026-10-19'
	);
	assert.equal(remote.shopping[0].id, local.shopping[0].id);
	assert.equal(remote.shopping[0].quantity, 3);

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	const checkedRows = merged.state.shopping.filter((item) => item.checked);
	const uncheckedRows = merged.state.shopping.filter((item) => !item.checked);
	assert.equal(checkedRows.length, 1);
	assert.equal(checkedRows[0].quantity, 1);
	assert.equal(checkedRows[0].sourceKey, 'week:2026-10-19');
	assert.equal(uncheckedRows.length, 1);
	assert.equal(uncheckedRows[0].quantity, 2);
	assert.equal(uncheckedRows[0].sourceKey, 'week:2026-10-19');
	assert.notEqual(checkedRows[0].id, uncheckedRows[0].id);

	const transferredPantry = transferPurchasedItemsToPantry(
		merged.state.pantry,
		merged.state.shopping,
		() => 'oil-lot'
	);
	assert.equal(transferredPantry.length, 1);
	assert.equal(transferredPantry[0].quantity, 1);

	const cancelledRemote = structuredClone(base);
	cancelledRemote.meals = [];
	cancelledRemote.shopping = reconcileShoppingList(cancelledRemote.shopping, [], 'week:2026-10-19');
	const mergedWithRemovedPlan = mergeKitchenStates(base, local, cancelledRemote);
	assert.equal(mergedWithRemovedPlan.conflicts.length, 0);
	assert.equal(mergedWithRemovedPlan.state.shopping.length, 1);
	assert.equal(mergedWithRemovedPlan.state.shopping[0].checked, true);
	assert.equal(mergedWithRemovedPlan.state.shopping[0].quantity, 1);
});

test('incompatible edits to manual or recipe shopping items surface one item conflict', () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'rice', quantity: 1, unit: 'cup' }];
	const recipeRows = reconcileShoppingList(
		[],
		buildShoppingList([recipe], [], undefined),
		`recipe:${recipe.id}`
	);
	base.shopping = [
		{ id: 'manual-milk', name: 'milk', quantity: 1, unit: 'l', checked: false },
		...recipeRows
	];

	const local = structuredClone(base);
	local.shopping[0].checked = true;
	local.shopping[1].checked = true;

	const remote = structuredClone(base);
	remote.shopping[0].quantity = 500;
	remote.shopping[0].unit = 'ml';
	remote.shopping = reconcileShoppingList(
		remote.shopping,
		[{ id: 'next-rice', name: 'rice', quantity: 2, unit: 'cup', checked: false }],
		`recipe:${recipe.id}`
	);

	const merged = mergeKitchenStates(base, local, remote);
	assert.deepEqual(
		merged.conflicts.map((item) => item.path),
		['kitchen.shopping[manual-milk]', `kitchen.shopping[${recipeRows[0].id}]`]
	);
});

test('concurrent meal completion and rescheduling raises one meal conflict, clamps leftovers, and aligns pantry stock', () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 4;
	recipe.ingredients = [{ name: 'flour', quantity: 2, unit: 'cup' }];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 2, unit: 'cup', category: 'Pantry' }];
	base.meals = [
		{ id: 'meal-target', date: '2026-10-22', slot: 'Dinner', recipeId: recipe.id, servings: 4 }
	];

	const local = completeMeal(
		structuredClone(base),
		'meal-target',
		{ deductPantry: true, leftoverServings: 3 },
		new Date('2026-10-22T18:30:00.000Z')
	);
	const remote = structuredClone(base);
	remote.meals[0].date = '2026-10-29';
	remote.meals[0].servings = 2;

	const preview = mergeKitchenStates(base, local, remote);
	assert.equal(preview.conflicts.length, 1);
	assert.equal(preview.conflicts[0].path, 'kitchen.meals[meal-target]');
	assert.equal(preview.state.meals[0].completedAt, undefined);
	assert.equal(preview.state.meals[0].date, '2026-10-29');
	assert.equal(preview.state.meals[0].leftoverServings, undefined);
	assert.equal(preview.state.pantry[0].quantity, 2);

	const resolvedLocal = mergeKitchenStates(base, local, remote, 'local');
	assert.equal(resolvedLocal.state.meals[0].date, '2026-10-22');
	assert.ok(resolvedLocal.state.meals[0].completedAt);
	assert.equal(resolvedLocal.state.meals[0].leftoverServings, 3);
	assert.equal(resolvedLocal.state.pantry[0].quantity, 0);

	const resolvedRemote = mergeKitchenStates(base, local, remote, 'remote');
	assert.equal(resolvedRemote.state.meals[0].date, '2026-10-29');
	assert.equal(resolvedRemote.state.meals[0].completedAt, undefined);
	assert.equal(resolvedRemote.state.pantry[0].quantity, 2);

	const rejectedRemoteCompletion = mergeKitchenStates(base, remote, local, 'local');
	assert.equal(rejectedRemoteCompletion.state.meals[0].date, '2026-10-29');
	assert.equal(rejectedRemoteCompletion.state.meals[0].completedAt, undefined);
	assert.equal(rejectedRemoteCompletion.state.pantry[0].quantity, 2);

	const oversizedLeftovers = structuredClone(local);
	oversizedLeftovers.meals[0].servings = 2;
	oversizedLeftovers.meals[0].leftoverServings = 9;
	const clamped = mergeKitchenStates(base, oversizedLeftovers, base);
	assert.equal(clamped.state.meals[0].leftoverServings, 2);
});

test('post-merge weekly reconciliation updates shortages after distinct meal deductions while subtracting checked purchases', () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'flour', quantity: 1, unit: 'cup' }];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 2, unit: 'cup', category: 'Pantry' }];
	base.meals = [
		{ id: 'prev-a', date: '2026-10-15', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'prev-b', date: '2026-10-16', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'next-week', date: '2026-10-22', slot: 'Dinner', recipeId: recipe.id, servings: 5 }
	];
	const nextWeekMeals = base.meals.filter((meal) => meal.id === 'next-week');
	base.shopping = [
		{
			id: 'bought-flour',
			name: 'flour',
			quantity: 0.25,
			unit: 'cup',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		...reconcileShoppingList(
			[
				{
					id: 'bought-flour',
					name: 'flour',
					quantity: 0.25,
					unit: 'cup',
					checked: true,
					sourceKey: 'week:2026-10-19'
				}
			],
			buildShoppingList([recipe], base.pantry, nextWeekMeals),
			'week:2026-10-19'
		).filter((item) => !item.checked)
	];
	assert.equal(base.shopping.find((item) => !item.checked)?.quantity, 0.25);

	const local = completeMeal(
		structuredClone(base),
		'prev-a',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-15T18:00:00.000Z')
	);
	const remote = completeMeal(
		structuredClone(base),
		'prev-b',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-16T18:00:00.000Z')
	);

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.pantry[0].quantity, 0);
	const checked = merged.state.shopping.find((item) => item.checked);
	const shortage = merged.state.shopping.find((item) => !item.checked);
	assert.equal(checked?.quantity, 0.25);
	assert.equal(shortage?.quantity, 2.25);
	assert.equal(shortage?.sourceKey, 'week:2026-10-19');

	const sharedBase = createNewUserState();
	sharedBase.recipes[0].servings = 2;
	sharedBase.recipes[0].ingredients = [{ name: 'flour', quantity: 1, unit: 'cup' }];
	sharedBase.pantry = [
		{ id: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' }
	];
	sharedBase.meals = [
		{
			id: 'tonight',
			date: '2026-10-15',
			slot: 'Dinner',
			recipeId: sharedBase.recipes[0].id,
			servings: 2
		}
	];
	const plannedBranch = structuredClone(sharedBase);
	plannedBranch.meals.push({
		id: 'planned-thu',
		date: '2026-10-22',
		slot: 'Dinner',
		recipeId: sharedBase.recipes[0].id,
		servings: 2
	});
	plannedBranch.shopping = reconcileShoppingList(
		[],
		buildShoppingList(
			[sharedBase.recipes[0]],
			plannedBranch.pantry,
			plannedBranch.meals.filter((meal) => meal.id === 'planned-thu')
		),
		'week:2026-10-19'
	);
	assert.equal(plannedBranch.shopping.length, 0);
	const cookedBranch = completeMeal(
		structuredClone(sharedBase),
		'tonight',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-15T18:00:00.000Z')
	);
	const combined = mergeKitchenStates(sharedBase, plannedBranch, cookedBranch);
	assert.equal(combined.conflicts.length, 0);
	assert.equal(combined.state.pantry[0].quantity, 0);
	assert.equal(combined.state.shopping.length, 1);
	assert.equal(combined.state.shopping[0].quantity, 1);
	assert.equal(combined.state.shopping[0].sourceKey, 'week:2026-10-19');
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

test('three-way merge preserves unscheduled completed recipes and detects concurrent pantry deductions', () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'olive oil', quantity: 1, unit: 'tbsp' }];
	base.pantry = [{ id: 'oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }];

	const local = completeRecipe(
		structuredClone(base),
		recipe.id,
		{ servings: 2, deductPantry: true, createId: () => 'cook-local' },
		new Date('2026-10-22T18:00:00.000Z')
	);
	const remote = completeRecipe(
		structuredClone(base),
		recipe.id,
		{ servings: 2, deductPantry: true, createId: () => 'cook-remote' },
		new Date('2026-10-23T18:00:00.000Z')
	);
	const merged = mergeKitchenStates(base, local, remote);
	assert.deepEqual(
		merged.state.meals
			.map((meal) => ({ id: meal.id, slot: meal.slot }))
			.sort((a, b) => a.id.localeCompare(b.id)),
		[
			{ id: 'cook-local', slot: 'Unscheduled' },
			{ id: 'cook-remote', slot: 'Unscheduled' }
		]
	);
	assert.ok(merged.conflicts.some((item) => item.path === 'kitchen.pantry[oil].quantity'));

	const remoteDeletedRecipe = structuredClone(base);
	remoteDeletedRecipe.recipes = [];
	const orphanCheck = mergeKitchenStates(base, local, remoteDeletedRecipe);
	assert.ok(
		orphanCheck.conflicts.some((item) => item.path === 'kitchen.meals[cook-local].recipeId')
	);
	assert.ok(orphanCheck.state.recipes.some((item) => item.id === recipe.id));
});

function journalRecord(
	writerId: string,
	base: ReturnType<typeof createNewUserState>,
	local: ReturnType<typeof createNewUserState>,
	createdAt: number
): PendingJournalRecord {
	const pending = {
		userId: 'a',
		householdId: 'home',
		base: structuredClone(base),
		local: structuredClone(local),
		etag: 'v1',
		createdAt,
		updatedAt: createdAt,
		writerId,
		writeId: `${writerId}-${createdAt}`
	};
	return {
		writerId,
		pending,
		keys: [{ key: `flavorithm-pending-journal:v1:a:home:${writerId}`, pending }]
	};
}

test('sequential journal edits crossing a household value emit 1 conflict and send 0 unconfirmed PUTs', async () => {
	const base = createNewUserState();
	base.meals = [
		{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: base.recipes[0].id, servings: 2 }
	];
	const firstStep = structuredClone(base);
	firstStep.meals[0].servings = 4;
	const secondStep = structuredClone(firstStep);
	secondStep.meals[0].servings = 6;
	const remote = structuredClone(base);
	remote.meals[0].servings = 4;

	let puts = 0;
	const records = [
		journalRecord('w1', base, firstStep, 10),
		journalRecord('w2', firstStep, secondStep, 20)
	];
	const result = await syncPendingKitchenJournal(records, {
		identity: { userId: 'a', householdId: 'home' },
		get: async () => ({
			state: structuredClone(remote),
			etag: 'v2',
			userId: 'a',
			householdId: 'home'
		}),
		put: async (state) => {
			puts += 1;
			return { state, etag: 'v3' };
		}
	});
	assert.equal(puts, 0);
	assert.equal(result.saved, false);
	assert.equal(result.conflicts.length, 1);
	assert.deepEqual(result.conflicts[0], {
		path: 'kitchen.meals[dinner].servings',
		local: 6,
		remote: 4
	});
});

test('chained pantry deductions honor prefer = remote while preserving disjoint additions', async () => {
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const stepOne = structuredClone(base);
	stepOne.pantry[0].quantity = 3;
	stepOne.pantry.push({
		id: 'olive-oil',
		name: 'olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});
	const stepTwo = structuredClone(stepOne);
	stepTwo.pantry[0].quantity = 1;

	const server = structuredClone(base);
	server.pantry[0].quantity = 3;
	const records = [
		journalRecord('w1', base, stepOne, 10),
		journalRecord('w2', stepOne, stepTwo, 20)
	];

	const savedStates: Array<ReturnType<typeof createNewUserState>> = [];
	const transport = {
		identity: { userId: 'a', householdId: 'home' },
		get: async () => ({
			state: structuredClone(server),
			etag: 'v2',
			userId: 'a',
			householdId: 'home'
		}),
		put: async (state: ReturnType<typeof createNewUserState>) => {
			savedStates.push(structuredClone(state));
			return { state, etag: 'v3' };
		}
	};
	const preview = await syncPendingKitchenJournal(records, transport);
	assert.equal(preview.saved, false);
	assert.equal(preview.etag, 'v2');
	const resolved = await syncPendingKitchenJournal(records, transport, 'remote', preview.etag);
	assert.equal(resolved.saved, true);
	assert.equal(savedStates.length, 1);
	assert.equal(savedStates[0].pantry.find((item) => item.id === 'flour')?.quantity, 3);
	assert.ok(savedStates[0].pantry.some((item) => item.id === 'olive-oil'));
});

test('reverting an offline pantry edit alongside a new item merges cleanly against a changed server quantity', () => {
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const stepOne = structuredClone(base);
	stepOne.pantry[0].quantity = 3;
	stepOne.pantry.push({
		id: 'garlic',
		name: 'garlic',
		quantity: 2,
		unit: 'bulb',
		category: 'Produce'
	});
	const stepTwo = structuredClone(stepOne);
	stepTwo.pantry[0].quantity = 4;

	const remote = structuredClone(base);
	remote.pantry[0].quantity = 2;

	const merged = mergePendingKitchenJournal(
		[journalRecord('w1', base, stepOne, 10), journalRecord('w2', stepOne, stepTwo, 20)],
		remote
	);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.pantry.find((item) => item.id === 'flour')?.quantity, 2);
	assert.ok(merged.state.pantry.some((item) => item.id === 'garlic'));
});

test('same-timestamp dependent pantry deductions with peer shopping items replay after ancestors', () => {
	const ancestorBase = createNewUserState();
	ancestorBase.pantry = [
		{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }
	];
	const ancestorLocal = structuredClone(ancestorBase);
	ancestorLocal.pantry[0].quantity = 3;

	const dependentBase = structuredClone(ancestorLocal);
	dependentBase.shopping = [
		{ id: 'milk', name: 'milk', quantity: 1, unit: 'carton', checked: false }
	];
	const dependentLocal = structuredClone(dependentBase);
	dependentLocal.pantry[0].quantity = 1;

	// Use writerIds where dependent sorts lexicographically before ancestor at the same timestamp.
	const records = [
		journalRecord('a-dependent', dependentBase, dependentLocal, 1_000),
		journalRecord('z-ancestor', ancestorBase, ancestorLocal, 1_000)
	];

	const cleanRemote = structuredClone(ancestorBase);
	cleanRemote.shopping = structuredClone(dependentBase.shopping);
	const cleanMerged = mergePendingKitchenJournal(records, cleanRemote);
	assert.equal(cleanMerged.conflicts.length, 0);
	assert.equal(cleanMerged.state.pantry[0].quantity, 1);
	assert.equal(cleanMerged.state.shopping.length, 1);

	const competingRemote = structuredClone(cleanRemote);
	competingRemote.pantry[0].quantity = 2;
	const unresolved = mergePendingKitchenJournal(records, competingRemote);
	assert.equal(unresolved.conflicts.length, 1);
	assert.equal(unresolved.conflicts[0].local, 1);
	assert.equal(unresolved.conflicts[0].remote, 2);

	const resolvedLocal = mergePendingKitchenJournal(records, competingRemote, 'local');
	assert.equal(resolvedLocal.state.pantry[0].quantity, 1);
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
	valid.meals.push(
		{
			id: 'sample-meal',
			date: '2026-04-01',
			slot: 'Dinner',
			recipeId: 'cover-recipe',
			servings: 2,
			sample: true
		},
		{
			id: 'completed-meal',
			date: '2026-04-02',
			slot: 'Dinner',
			recipeId: 'cover-recipe',
			servings: 2,
			completedAt: '2026-04-02T18:00:00.000Z',
			pantryDeductions: [{ pantryId: 'sample-pantry', name: 'garlic', quantity: 2, unit: 'clove' }],
			retiredShopping: [
				{
					id: 'retired-tom-1',
					name: 'tomatoes',
					quantity: 500,
					unit: 'g',
					checked: true,
					sourceKey: 'week:2026-03-30',
					requirementKey: 'tomatoes::mass'
				}
			]
		}
	);
	valid.preferences.reasoning = { effort: 'xhigh', enabled: true, budgetTokens: 1024 };
	assert.equal(isKitchenState(valid), true);
	assert.equal(isStrictlyNormalizedKitchenState(valid), true);
	assert.deepEqual(validateAppState(valid), valid);
	assert.deepEqual(validateKitchenState(valid), valid);

	const uncheckedRetired = structuredClone(valid);
	(uncheckedRetired.meals[1].retiredShopping![0] as { checked: boolean }).checked = false;
	assert.equal(isKitchenState(uncheckedRetired), false);
	assert.equal(isStrictlyNormalizedKitchenState(uncheckedRetired), false);
	assert.equal(validateAppState(uncheckedRetired), null);

	const duplicateRetiredId = structuredClone(valid);
	duplicateRetiredId.meals[1].retiredShopping = [
		duplicateRetiredId.meals[1].retiredShopping![0]!,
		{ ...duplicateRetiredId.meals[1].retiredShopping![0]! }
	];
	assert.equal(isKitchenState(duplicateRetiredId), false);
	assert.equal(isStrictlyNormalizedKitchenState(duplicateRetiredId), false);
	assert.equal(validateAppState(duplicateRetiredId), null);

	const uncompletedWithRetired = structuredClone(valid);
	delete uncompletedWithRetired.meals[1].completedAt;
	assert.equal(isStrictlyNormalizedKitchenState(uncompletedWithRetired), false);
	const strippedUncompleted = validateKitchenState(uncompletedWithRetired);
	assert.ok(strippedUncompleted);
	assert.equal(strippedUncompleted.meals[1].pantryDeductions, undefined);
	assert.equal(strippedUncompleted.meals[1].retiredShopping, undefined);

	const badDeductionQuantity = structuredClone(valid);
	badDeductionQuantity.meals[1].pantryDeductions = [
		{ pantryId: 'sample-pantry', name: 'garlic', quantity: -1, unit: 'clove' }
	];
	assert.equal(isKitchenState(badDeductionQuantity), false);
	assert.equal(validateAppState(badDeductionQuantity), null);

	const badDeductionId = structuredClone(valid);
	badDeductionId.meals[1].pantryDeductions = [
		{ pantryId: '', name: 'garlic', quantity: 1, unit: 'clove' }
	];
	assert.equal(isKitchenState(badDeductionId), false);
	assert.equal(validateAppState(badDeductionId), null);

	const badCover = structuredClone(valid);
	badCover.recipes[0].image = `/recipe-covers/${'a'.repeat(64)}`;
	assert.equal(isKitchenState(badCover), false);
	assert.equal(validateAppState(badCover), null);

	const badNote = structuredClone(valid);
	badNote.recipes[0].importNotes = ['a'.repeat(301)];
	assert.equal(isKitchenState(badNote), false);
	assert.equal(validateAppState(badNote), null);

	const validSourceName = structuredClone(valid);
	validSourceName.recipes[0].sourceName = 'Grandma Rose';
	assert.equal(isKitchenState(validSourceName), true);
	assert.deepEqual(validateAppState(validSourceName), validSourceName);

	for (const invalidSourceName of ['   ', 'a'.repeat(201)]) {
		const badSourceName = structuredClone(valid);
		badSourceName.recipes[0].sourceName = invalidSourceName;
		assert.equal(isKitchenState(badSourceName), false);
		assert.equal(validateAppState(badSourceName), null);
	}

	const validNotedSectioned = structuredClone(valid);
	validNotedSectioned.recipes[0].ingredients[0] = {
		...validNotedSectioned.recipes[0].ingredients[0],
		note: 'finely minced',
		section: 'For the base'
	};
	validNotedSectioned.recipes[0].stepSections = ['Prep', 'Simmer'];
	assert.equal(isKitchenState(validNotedSectioned), true);
	const parsedNoted = validateKitchenState(validNotedSectioned)!;
	assert.deepEqual(parsedNoted, validNotedSectioned);
	assert.deepEqual(validateAppState(validNotedSectioned), validNotedSectioned);
	assert.notEqual(parsedNoted.recipes[0].stepSections, validNotedSectioned.recipes[0].stepSections);
	assert.equal(jsonEqual(parsedNoted, validNotedSectioned), true);
	assert.equal(jsonEqual(parsedNoted, valid), false);

	const badIngredientNote = structuredClone(validNotedSectioned);
	badIngredientNote.recipes[0].ingredients[0].note = 'a'.repeat(201);
	assert.equal(isKitchenState(badIngredientNote), false);
	assert.equal(validateAppState(badIngredientNote), null);

	const badIngredientSection = structuredClone(validNotedSectioned);
	badIngredientSection.recipes[0].ingredients[0].section = 'a'.repeat(101);
	assert.equal(isKitchenState(badIngredientSection), false);
	assert.equal(validateAppState(badIngredientSection), null);

	const badStepSection = structuredClone(validNotedSectioned);
	badStepSection.recipes[0].stepSections = ['a'.repeat(101)];
	assert.equal(isKitchenState(badStepSection), false);
	assert.equal(validateAppState(badStepSection), null);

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

	const badReqKey = structuredClone(valid);
	badReqKey.shopping[0].requirementKey = 'k'.repeat(261);
	assert.equal(isKitchenState(badReqKey), false);
	assert.equal(validateAppState(badReqKey), null);

	const badReqQty = structuredClone(valid);
	badReqQty.shopping[0].requirementQuantity = -1;
	assert.equal(isKitchenState(badReqQty), false);
	assert.equal(validateAppState(badReqQty), null);

	const badDismissed = {
		...structuredClone(valid),
		dismissedShopping: { 'week:2026-04-01': { 'lemons::count': 'yes' } }
	};
	assert.equal(isKitchenState(badDismissed), false);
	assert.equal(validateAppState(badDismissed), null);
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

test('parsePending preserves valid foldedFrom through legacy repair and quarantines malformed foldedFrom', () => {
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
	const user = { id: 'fold-u', householdId: 'fold-h', name: 'F', email: 'f@example.test' };
	const legacyBase = createInitialState();
	legacyBase.recipes[0].image = 'http://legacy.example/soup.jpg';
	legacyBase.preferences.reasoning = { effort: 'invalid-legacy' };

	const stepOne = structuredClone(legacyBase);
	stepOne.shopping.push({ id: 'oats', name: 'oats', quantity: 1, unit: 'bag', checked: false });
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base: legacyBase,
		local: stepOne,
		etag: 'v1',
		createdAt: 10,
		updatedAt: 10,
		writerId: 'tab-ancestor',
		writeId: 'w-anc'
	});

	const stepTwo = structuredClone(stepOne);
	stepTwo.shopping.push({ id: 'tea', name: 'tea', quantity: 2, unit: 'box', checked: false });
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base: legacyBase,
		local: stepTwo,
		etag: 'v1',
		createdAt: 20,
		updatedAt: 20,
		writerId: 'tab-compacted',
		writeId: 'w-comp',
		foldedFrom: [{ writerId: 'tab-ancestor', writeId: 'w-anc', updatedAt: 10, createdAt: 10 }]
	});

	const prefix = `flavorithm-pending-journal:v1:${user.id}:${user.householdId}:`;
	storage.setItem(
		`${prefix}tab-bad-fold`,
		JSON.stringify({
			userId: user.id,
			householdId: user.householdId,
			base: legacyBase,
			local: stepTwo,
			etag: 'v1',
			createdAt: 30,
			updatedAt: 30,
			writerId: 'tab-bad-fold',
			writeId: 'w-bad',
			foldedFrom: [{ writerId: '', updatedAt: 10 }]
		})
	);

	const loaded = readPendingJournal(storage, user);
	assert.match(loaded.error, /quarantined/);
	assert.equal(storage.getItem(`${prefix}tab-bad-fold`), null);
	assert.equal(loaded.records.length, 2);
	const compacted = loaded.records.find((record) => record.writerId === 'tab-compacted');
	assert.ok(compacted);
	assert.equal(isKitchenState(compacted.pending.local), true);
	assert.deepEqual(compacted.pending.foldedFrom, [
		{ writerId: 'tab-ancestor', writeId: 'w-anc', updatedAt: 10, createdAt: 10 }
	]);
	assert.deepEqual(
		filterUnfoldedJournalRecords(loaded.records).map((record) => record.writerId),
		['tab-compacted']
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

test('mergePendingKitchenJournal orders millisecond-tied dependent edits across pantry deductions and preferences', () => {
	const base = createNewUserState();
	base.pantry = [
		{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' },
		{ id: 'eggs', name: 'eggs', quantity: 12, unit: 'piece', category: 'Dairy' }
	];
	base.preferences.maxTime = 45;

	const ancestorLocal = structuredClone(base);
	ancestorLocal.pantry[0].quantity = 3;
	ancestorLocal.preferences.maxTime = 30;

	const dependentBase = structuredClone(ancestorLocal);
	const dependentLocal = structuredClone(dependentBase);
	dependentLocal.pantry[0].quantity = 1;
	dependentLocal.preferences.maxTime = 20;

	const peerLocal = structuredClone(base);
	peerLocal.shopping.push({
		id: 'butter',
		name: 'butter',
		quantity: 1,
		unit: 'block',
		checked: false
	});

	const tiedMs = 1_700_000_000_000;
	// Intentionally give the dependent a lexicographically earlier writerId than its ancestor.
	const records: PendingJournalRecord[] = [
		{
			writerId: 'm-dependent',
			pending: {
				userId: 'a',
				householdId: 'home',
				base: dependentBase,
				local: dependentLocal,
				etag: 'etag-1',
				createdAt: tiedMs,
				updatedAt: tiedMs,
				writerId: 'm-dependent'
			},
			keys: []
		},
		{
			writerId: 'z-ancestor',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: ancestorLocal,
				etag: 'etag-1',
				createdAt: tiedMs,
				updatedAt: tiedMs,
				writerId: 'z-ancestor'
			},
			keys: []
		},
		{
			writerId: 'a-independent',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: peerLocal,
				etag: 'etag-1',
				createdAt: tiedMs,
				updatedAt: tiedMs,
				writerId: 'a-independent'
			},
			keys: []
		}
	];

	const merged = mergePendingKitchenJournal(records, structuredClone(base));
	assert.deepEqual(merged.conflicts, []);
	assert.equal(merged.state.pantry.find((item) => item.id === 'flour')?.quantity, 1);
	assert.equal(merged.state.preferences.maxTime, 20);
	assert.deepEqual(
		merged.state.shopping.map((item) => item.id),
		['butter']
	);
});

test('mergePendingKitchenJournal preserves cross-writer equal pantry deduction conflicts, orphaned meals, and reviewedEtag stale-server rejection', async () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'flour', quantity: 1, unit: 'cup' }];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 2, unit: 'cup', category: 'Pantry' }];
	base.meals = [
		{ id: 'meal-one', date: '2026-10-22', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'meal-two', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];

	const writerOneLocal = completeMeal(
		structuredClone(base),
		'meal-one',
		{ deductPantry: false, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00.000Z')
	);
	writerOneLocal.pantry[0].quantity = 1;
	const writerTwoLocal = completeMeal(
		structuredClone(base),
		'meal-two',
		{ deductPantry: false, leftoverServings: 0 },
		new Date('2026-10-23T18:00:00.000Z')
	);
	writerTwoLocal.pantry[0].quantity = 1;

	const deductionRecords: PendingJournalRecord[] = [
		{
			writerId: 'tab-1',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: writerOneLocal,
				etag: 'etag-1',
				createdAt: 10,
				updatedAt: 10,
				writerId: 'tab-1'
			},
			keys: []
		},
		{
			writerId: 'tab-2',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: writerTwoLocal,
				etag: 'etag-1',
				createdAt: 10,
				updatedAt: 10,
				writerId: 'tab-2'
			},
			keys: []
		}
	];

	const deductionPreview = mergePendingKitchenJournal(deductionRecords, structuredClone(base));
	assert.deepEqual(deductionPreview.conflicts, [
		{
			path: 'kitchen.pantry[flour].quantity',
			local: 1,
			remote: 2
		}
	]);
	assert.equal(deductionPreview.state.pantry[0].quantity, 2);
	assert.deepEqual(
		deductionPreview.state.meals
			.filter((meal) => meal.completedAt)
			.map((meal) => meal.id)
			.sort(),
		['meal-one', 'meal-two']
	);
	assert.equal(
		mergePendingKitchenJournal(deductionRecords, structuredClone(base), 'local').state.pantry[0]
			.quantity,
		1
	);

	// Disjoint pantry non-quantity and quantity edits across writers still merge without conflicts.
	const renamePantry = structuredClone(base);
	renamePantry.pantry[0].name = 'bread flour';
	const updateQtyPantry = structuredClone(base);
	updateQtyPantry.pantry[0].quantity = 6;
	const disjointPantry = mergePendingKitchenJournal(
		[
			{
				writerId: 'tab-name',
				pending: {
					userId: 'a',
					householdId: 'home',
					base,
					local: renamePantry,
					etag: 'etag-1',
					createdAt: 1,
					updatedAt: 1,
					writerId: 'tab-name'
				},
				keys: []
			},
			{
				writerId: 'tab-qty',
				pending: {
					userId: 'a',
					householdId: 'home',
					base,
					local: updateQtyPantry,
					etag: 'etag-1',
					createdAt: 2,
					updatedAt: 2,
					writerId: 'tab-qty'
				},
				keys: []
			}
		],
		structuredClone(base)
	);
	assert.deepEqual(disjointPantry.conflicts, []);
	assert.equal(disjointPantry.state.pantry[0].name, 'bread flour');
	assert.equal(disjointPantry.state.pantry[0].quantity, 6);

	// Cross-writer orphaned meal: tab-plan adds a meal while tab-delete removes its recipe.
	const orphanBase = createNewUserState();
	const deletedRecipeId = orphanBase.recipes[0].id;
	const deletedRecipeTitle = orphanBase.recipes[0].title;
	const planWriter = structuredClone(orphanBase);
	planWriter.meals.push({
		id: 'planned-orphan',
		date: '2026-12-01',
		slot: 'Dinner',
		recipeId: deletedRecipeId,
		servings: 2
	});
	const deleteWriter = structuredClone(orphanBase);
	deleteWriter.recipes.shift();

	for (const reverseOrder of [false, true]) {
		const orphanRecords: PendingJournalRecord[] = [
			{
				writerId: reverseOrder ? 'z-plan' : 'a-plan',
				pending: {
					userId: 'a',
					householdId: 'home',
					base: orphanBase,
					local: planWriter,
					etag: 'etag-1',
					createdAt: reverseOrder ? 20 : 10,
					updatedAt: reverseOrder ? 20 : 10,
					writerId: reverseOrder ? 'z-plan' : 'a-plan'
				},
				keys: []
			},
			{
				writerId: reverseOrder ? 'a-delete' : 'z-delete',
				pending: {
					userId: 'a',
					householdId: 'home',
					base: orphanBase,
					local: deleteWriter,
					etag: 'etag-1',
					createdAt: reverseOrder ? 10 : 20,
					updatedAt: reverseOrder ? 10 : 20,
					writerId: reverseOrder ? 'a-delete' : 'z-delete'
				},
				keys: []
			}
		];

		const orphanPreview = mergePendingKitchenJournal(orphanRecords, structuredClone(orphanBase));
		assert.ok(
			orphanPreview.conflicts.some(
				(item) =>
					item.path === 'kitchen.meals[planned-orphan].recipeId' &&
					typeof item.local === 'string' &&
					item.local.startsWith('Meal planned;') &&
					typeof item.remote === 'string' &&
					item.remote.includes(deletedRecipeTitle)
			)
		);
		assert.ok(orphanPreview.state.meals.some((meal) => meal.id === 'planned-orphan'));
		assert.ok(orphanPreview.state.recipes.some((item) => item.id === deletedRecipeId));

		const orphanRemoteChoice = mergePendingKitchenJournal(
			orphanRecords,
			structuredClone(orphanBase),
			'remote'
		);
		assert.equal(
			orphanRemoteChoice.state.meals.some((meal) => meal.id === 'planned-orphan'),
			false
		);
	}

	// Multi-writer prefer sync rejects stale server ETag without PUT and recomputes conflicts.
	let puts = 0;
	const newerRemote = structuredClone(base);
	newerRemote.preferences.allergies = 'sesame';
	const staleMultiWriter = await syncPendingKitchenJournal(
		deductionRecords,
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({
				state: structuredClone(newerRemote),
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
	assert.equal(staleMultiWriter.saved, false);
	assert.equal(staleMultiWriter.staleEtag, true);
	assert.equal(staleMultiWriter.etag, 'etag-3');
	assert.deepEqual(staleMultiWriter.conflicts, [
		{
			path: 'kitchen.pantry[flour].quantity',
			local: 1,
			remote: 2
		}
	]);
});

test('mergePendingKitchenJournal scales linearly across 16 writers on a 308.32 KiB kitchen fixture', () => {
	const fixture = createNewUserState();
	fixture.pantry = Array.from({ length: 400 }, (_, i) => ({
		id: `pantry-${i}`,
		name: `Pantry staple ${i}`,
		quantity: (i % 10) + 1,
		unit: 'cup',
		category: 'Pantry',
		...(i % 2 === 0 ? { expires: '2027-06-01' } : {})
	}));
	fixture.recipes = Array.from({ length: 30 }, (_, r) => ({
		...fixture.recipes[0],
		id: `recipe-${r}`,
		title: `Recipe #${r}`,
		description: 'Rich seasonal stew '.repeat(380)
	}));
	fixture.meals = Array.from({ length: 24 }, (_, m) => ({
		id: `meal-${m}`,
		date: '2026-12-10',
		slot: 'Dinner',
		recipeId: `recipe-${m % fixture.recipes.length}`,
		servings: 2
	}));
	fixture.shopping = Array.from({ length: 50 }, (_, s) => ({
		id: `shop-${s}`,
		name: `Shopping item ${s}`,
		quantity: 1,
		unit: 'piece',
		checked: false
	}));
	const currentBytes = Buffer.byteLength(JSON.stringify(fixture), 'utf8');
	if (currentBytes < 315_720) {
		fixture.recipes[0].description += 'x'.repeat(315_720 - currentBytes);
	}
	assert.equal(isKitchenState(fixture), true);

	const buildRecords = (count: number): PendingJournalRecord[] =>
		Array.from({ length: count }, (_, idx) => {
			const local = structuredClone(fixture);
			local.pantry[idx].quantity += 5;
			local.shopping[idx].checked = true;
			return {
				writerId: `writer-${String(idx).padStart(2, '0')}`,
				pending: {
					userId: 'scale-u',
					householdId: 'scale-h',
					base: structuredClone(fixture),
					local,
					etag: 'etag-1',
					createdAt: 1000 + idx,
					updatedAt: 1000 + idx,
					writerId: `writer-${String(idx).padStart(2, '0')}`,
					writeId: `w-${idx}`
				},
				keys: []
			};
		});

	const remote = structuredClone(fixture);
	remote.pantry[399].quantity = 99;
	const records16 = buildRecords(16);

	const start = performance.now();
	const merged = mergePendingKitchenJournal(records16, remote);
	const elapsedMs = performance.now() - start;

	assert.equal(merged.conflicts.length, 0);
	for (let idx = 0; idx < 16; idx += 1) {
		assert.equal(merged.state.pantry[idx].quantity, fixture.pantry[idx].quantity + 5);
		assert.equal(merged.state.shopping[idx].checked, true);
	}
	assert.equal(merged.state.pantry[399].quantity, 99);
	assert.ok(
		elapsedMs < 500,
		`Expected 16-writer 308.32 KiB journal merge under 500ms, got ${elapsedMs.toFixed(2)}ms`
	);
});

test('jsonEqual ignores key order and undefined properties while preserving JSON null/array/number/toJSON semantics', () => {
	// Key order differs from JSON.stringify, while representing the same JSON object.
	const orderedA = { id: 'p-1', name: 'flour', quantity: 4, nested: { a: 1, b: 2 } };
	const orderedB = { nested: { b: 2, a: 1 }, quantity: 4, name: 'flour', id: 'p-1' };
	assert.notEqual(JSON.stringify(orderedA), JSON.stringify(orderedB));
	assert.equal(jsonEqual(orderedA, orderedB), true);

	// Undefined object properties match omitted properties, but never null or false.
	const withUndefined = { id: 'r-1', rating: undefined, notes: undefined };
	const omitted = { id: 'r-1' };
	assert.equal(jsonEqual(withUndefined, omitted), true);
	assert.equal(jsonEqual(omitted, withUndefined), true);
	assert.equal(jsonEqual(withUndefined, { id: 'r-1', rating: null }), false);
	assert.equal(jsonEqual(withUndefined, { id: 'r-1', rating: false }), false);

	// Arrays and non-finite numbers follow JSON serialization (undefined/NaN/Infinity -> null, -0 === 0).
	assert.equal(
		jsonEqual([1, undefined, NaN, Infinity, -Infinity], [1, null, null, null, null]),
		true
	);
	assert.equal(jsonEqual({ count: -0, bad: NaN }, { count: 0, bad: null }), true);
	assert.equal(jsonEqual([1, 2], [2, 1]), false);

	// Objects with toJSON (such as Date) compare their JSON representation, and Object.prototype keys never collide.
	assert.equal(jsonEqual(new Date(1_000), new Date(2_000)), false);
	assert.equal(jsonEqual(new Date('2026-10-22T00:00:00.000Z'), '2026-10-22T00:00:00.000Z'), true);
	assert.equal(jsonEqual({ toString: 'custom' }, {}), false);
	assert.equal(jsonEqual({}, { constructor: 'custom' }), false);

	// Reordered keys and undefined optional fields do not manufacture diffs in mergeKitchenStates.
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];
	const localReordered = structuredClone(base);
	localReordered.pantry = [
		{
			category: 'Pantry',
			unit: 'cup',
			quantity: 4,
			name: 'flour',
			id: 'flour',
			expires: undefined
		}
	];
	const remoteEdited = structuredClone(base);
	remoteEdited.pantry[0].quantity = 2;
	const merged = mergeKitchenStates(base, localReordered, remoteEdited);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.pantry[0].quantity, 2);
});

test('leftover folded ancestors compose without concurrentPantryQuantity conflicts while preserving newer slot writes', () => {
	const base = createNewUserState();
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 4, unit: 'cup', category: 'Pantry' }];

	const stepOne = structuredClone(base);
	stepOne.pantry[0].quantity = 3;
	const ancestor = journalRecord('z-ancestor', base, stepOne, 1_000);

	// Compacted record written at the same timestamp with lexicographically smaller writerId ('a-compacted' < 'z-ancestor')
	const stepTwo = structuredClone(stepOne);
	stepTwo.pantry.push({ id: 'rice', name: 'rice', quantity: 1, unit: 'bag', category: 'Pantry' });
	const compacted = journalRecord('a-compacted', base, stepTwo, 1_000);
	compacted.pending.foldedFrom = [
		{
			writerId: ancestor.writerId,
			writeId: ancestor.pending.writeId,
			updatedAt: ancestor.pending.updatedAt,
			createdAt: ancestor.pending.createdAt
		}
	];

	assert.deepEqual(
		filterUnfoldedJournalRecords([ancestor, compacted]).map((item) => item.writerId),
		['a-compacted']
	);
	const composed = composePendingKitchenJournalForSync([ancestor, compacted]);
	assert.ok(composed);
	assert.equal(composed.conflicts.length, 0);
	assert.equal(composed.local.pantry.find((item) => item.id === 'flour')?.quantity, 3);
	assert.ok(composed.local.pantry.some((item) => item.id === 'rice'));

	// If z-ancestor later writes a newer version (different writeId), that newer write is not treated as folded.
	const newerAncestorState = structuredClone(stepOne);
	newerAncestorState.shopping.push({
		id: 'tea',
		name: 'tea',
		quantity: 1,
		unit: 'box',
		checked: false
	});
	const newerWrite = journalRecord('z-ancestor', stepOne, newerAncestorState, 1_001);
	const withNewer = mergePendingKitchenJournal([newerWrite, compacted], base);
	assert.equal(withNewer.conflicts.length, 0);
	assert.deepEqual(
		withNewer.state.shopping.map((item) => item.id),
		['tea']
	);
});

test('composePendingKitchenJournalForSync and mergePendingKitchenJournal share orphaned-meal protection across cross-tab recipe deletion', () => {
	const base = createNewUserState();
	const deletedRecipe = structuredClone(base);
	deletedRecipe.recipes.shift();

	const plannedMeal = structuredClone(base);
	plannedMeal.meals.push({
		id: 'dinner',
		date: '2026-10-22',
		slot: 'Dinner',
		recipeId: base.recipes[0].id,
		servings: 2
	});

	const records = [
		journalRecord('tab-delete', base, deletedRecipe, 10),
		journalRecord('tab-plan', base, plannedMeal, 20)
	];
	const composed = composePendingKitchenJournalForSync(records);
	assert.ok(composed);
	assert.equal(composed.conflicts.length, 1);
	assert.equal(composed.conflicts[0].path, 'kitchen.meals[dinner].recipeId');

	const mergedKeepLocal = mergePendingKitchenJournal(records, deletedRecipe, 'local');
	assert.equal(mergedKeepLocal.state.meals.length, 1);
	assert.ok(mergedKeepLocal.state.recipes.some((item) => item.id === base.recipes[0].id));

	const mergedKeepRemote = mergePendingKitchenJournal(records, deletedRecipe, 'remote');
	assert.equal(mergedKeepRemote.state.meals.length, 0);
});

test('same-timestamp meal deletion after peer creation and concurrent shopping edit never resurrects the meal', () => {
	const s0 = createInitialState();
	s0.meals = [];
	s0.shopping = [];

	// Peer P adds a shopping item at t = 5000.
	const peerLocal = structuredClone(s0);
	peerLocal.shopping.push({
		id: 'milk',
		name: 'Milk',
		quantity: 1,
		unit: 'bottle',
		checked: false
	});

	// Writer M plans a meal at t = 5000.
	const mealAdded = structuredClone(s0);
	mealAdded.meals.push({
		id: 'meal-dinner',
		date: '2026-11-04',
		slot: 'Dinner',
		recipeId: s0.recipes[0].id,
		servings: 2
	});

	// Writer A ('writer-a' < 'writer-m' < 'writer-p') sees both Peer P and Writer M at t = 5000 and deletes the meal.
	const bothVisible = structuredClone(mealAdded);
	bothVisible.shopping = structuredClone(peerLocal.shopping);
	const mealDeleted = structuredClone(bothVisible);
	mealDeleted.meals = [];

	const records = [
		journalRecord('writer-a', bothVisible, mealDeleted, 5_000),
		journalRecord('writer-m', s0, mealAdded, 5_000),
		journalRecord('writer-p', s0, peerLocal, 5_000)
	];
	const composed = composePendingKitchenJournalForSync(records);
	assert.ok(composed);
	assert.equal(composed.conflicts.length, 0);
	assert.deepEqual(composed.local.meals, []);
	assert.deepEqual(
		composed.local.shopping.map((item) => item.id),
		['milk']
	);
});

test('orphaned meal reconciliation restores a shared deleted recipe once when multiple meals reference it', () => {
	const base = createInitialState();
	const sharedRecipe = base.recipes[0];
	base.meals = [
		{ id: 'meal-lunch', date: '2026-11-04', slot: 'Lunch', recipeId: sharedRecipe.id, servings: 2 },
		{
			id: 'meal-dinner',
			date: '2026-11-04',
			slot: 'Dinner',
			recipeId: sharedRecipe.id,
			servings: 3
		}
	];
	const local = structuredClone(base);
	local.recipes = local.recipes.filter((recipe) => recipe.id !== sharedRecipe.id);
	local.meals = [];

	const remote = structuredClone(base);
	remote.meals[0].servings = 4;
	remote.meals[1].servings = 5;

	const single = mergeKitchenStates(base, local, remote);
	assert.equal(single.state.recipes.filter((recipe) => recipe.id === sharedRecipe.id).length, 1);
	assert.equal(isKitchenState(single.state), true);

	const journalMerged = mergePendingKitchenJournal(
		[journalRecord('writer-del', base, local, 100)],
		remote
	);
	assert.equal(
		journalMerged.state.recipes.filter((recipe) => recipe.id === sharedRecipe.id).length,
		1
	);
	assert.equal(isKitchenState(journalMerged.state), true);
});

test('property: sequential multi-writer meal and shopping journals match single-delta merges across 200 seeds', () => {
	const writerPool = ['writer-z', 'writer-a', 'writer-m', 'writer-b', 'writer-q', 'writer-c'];
	for (let seed = 1; seed <= 200; seed += 1) {
		const rng = createSeededRng(seed * 977);
		const s0 = createMealShoppingSeedState(rng);
		const stepCount = 3 + Math.floor(rng() * 4);
		const sameTimestamp = seed % 2 === 0;
		const states: AppState[] = [s0];
		for (let i = 0; i < stepCount; i += 1) {
			let candidate = mutateMealsAndShoppingStep(states[states.length - 1], s0, rng, true);
			// At identical timestamps without foldedFrom metadata, an exact A -> B -> A full-snapshot
			// cycle is symmetric with B -> A -> B; monotonic timestamps test full state cycles, while
			// same-timestamp seeds test causal ordering across distinct states (including field reverts).
			if (sameTimestamp) {
				for (let retry = 0; retry < 5; retry += 1) {
					const revisitsPrior = states
						.slice(0, -1)
						.some((prior) => jsonEqual(prior, candidate) && !jsonEqual(states.at(-1), candidate));
					if (!revisitsPrior) break;
					candidate = mutateMealsAndShoppingStep(states[states.length - 1], s0, rng, true);
				}
				if (
					states
						.slice(0, -1)
						.some((prior) => jsonEqual(prior, candidate) && !jsonEqual(states.at(-1), candidate))
				) {
					continue;
				}
			}
			states.push(candidate);
		}
		const actualSteps = states.length - 1;
		if (!actualSteps) continue;
		const sk = states[states.length - 1];
		const records: PendingJournalRecord[] = [];
		for (let i = 0; i < actualSteps; i += 1) {
			const writerId = writerPool[i % writerPool.length];
			const ts = sameTimestamp ? 5_000 : 5_000 + i * 10;
			records.push(journalRecord(writerId, states[i], states[i + 1], ts));
		}
		// Present records in shuffled order when timestamps are distinct or tied to exercise causal ordering.
		const shuffled = [...records].sort(() => rng() - 0.5);

		const composed = composePendingKitchenJournalForSync(shuffled);
		assert.ok(composed, `seed ${seed}: expected non-null composed journal`);
		assert.equal(
			composed.conflicts.length,
			0,
			`seed ${seed}: sequential chain had local conflicts`
		);
		assertSameIdCollection(composed.local.recipes, sk.recipes, `seed ${seed} composed recipes`);
		assertSameIdCollection(composed.local.meals, sk.meals, `seed ${seed} composed meals`);
		assertSameIdCollection(composed.local.shopping, sk.shopping, `seed ${seed} composed shopping`);
		assertNoOrphanedMeals(composed.local);

		// Diverge remote state (including intermediate-state collisions every 5th seed).
		const remote =
			seed % 5 === 0
				? structuredClone(states[1])
				: mutateMealsAndShoppingStep(mutateMealsAndShoppingStep(s0, s0, rng, true), s0, rng, true);

		for (const prefer of [undefined, 'local', 'remote'] as const) {
			const fromJournal = mergePendingKitchenJournal(shuffled, remote, prefer);
			const fromSingleDelta = mergeKitchenStates(s0, sk, remote, prefer);
			assert.equal(
				isKitchenState(fromJournal.state),
				true,
				`seed ${seed} (${prefer}) invalid state`
			);
			assertNoOrphanedMeals(fromJournal.state);
			assertSameIdCollection(
				fromJournal.state.recipes,
				fromSingleDelta.state.recipes,
				`seed ${seed} (${prefer}) merged recipes`
			);
			assertSameIdCollection(
				fromJournal.state.meals,
				fromSingleDelta.state.meals,
				`seed ${seed} (${prefer}) merged meals`
			);
			assertSameIdCollection(
				fromJournal.state.shopping,
				fromSingleDelta.state.shopping,
				`seed ${seed} (${prefer}) merged shopping`
			);
			const sortConflicts = (items: typeof fromJournal.conflicts) =>
				[...items].sort((a, b) => a.path.localeCompare(b.path));
			assert.equal(
				jsonEqual(sortConflicts(fromJournal.conflicts), sortConflicts(fromSingleDelta.conflicts)),
				true,
				`seed ${seed} (${prefer}) conflict mismatch`
			);
		}
	}
});

test('property: concurrent and folded multi-writer meal and shopping DAGs preserve schema and orphan invariants across 150 seeds', async () => {
	for (let seed = 1; seed <= 150; seed += 1) {
		const rng = createSeededRng(seed * 1_301 + 17);
		const s0 = createMealShoppingSeedState(rng);
		const branchA1 = mutateMealsAndShoppingStep(s0, s0, rng, true);
		const branchA2 = mutateMealsAndShoppingStep(branchA1, s0, rng, true);
		const branchB1 = mutateMealsAndShoppingStep(s0, s0, rng, true);
		const remote = mutateMealsAndShoppingStep(s0, s0, rng, true);

		const recA1 = journalRecord('tab-a1', s0, branchA1, 100);
		const recCompactedA = journalRecord('tab-a2', s0, branchA2, 110);
		recCompactedA.pending.foldedFrom = [
			{
				writerId: recA1.writerId,
				writeId: recA1.pending.writeId,
				updatedAt: recA1.pending.updatedAt,
				createdAt: recA1.pending.createdAt
			}
		];
		const recB1 = journalRecord('tab-b1', s0, branchB1, 105);

		// Including leftover folded ancestor recA1 must be idempotent with [recCompactedA, recB1].
		const withoutFolded = [recCompactedA, recB1];
		const withFolded = [recA1, recCompactedA, recB1];

		for (const prefer of [undefined, 'local', 'remote'] as const) {
			const mergedClean = mergePendingKitchenJournal(withoutFolded, remote, prefer);
			const mergedWithLeftover = mergePendingKitchenJournal(withFolded, remote, prefer);
			assert.equal(isKitchenState(mergedClean.state), true, `seed ${seed} (${prefer}) invalid`);
			assertNoOrphanedMeals(mergedClean.state);
			assert.equal(
				jsonEqual(mergedClean, mergedWithLeftover),
				true,
				`seed ${seed} (${prefer}) leftover folded ancestor changed merge output`
			);
		}

		// Syncing with explicit preference must always upload a valid state without orphaned meals.
		const choice = seed % 2 === 0 ? 'local' : 'remote';
		let uploaded: AppState | null = null;
		const synced = await syncPendingKitchenJournal(
			withFolded,
			{
				identity: { userId: 'a', householdId: 'home' },
				get: async () => ({
					state: structuredClone(remote),
					etag: 'etag-r',
					userId: 'a',
					householdId: 'home'
				}),
				put: async (state) => {
					uploaded = validateKitchenState(state);
					assert.ok(uploaded, `seed ${seed}: uploaded state failed schema validation`);
					assertNoOrphanedMeals(uploaded);
					return { state: structuredClone(uploaded), etag: 'etag-next' };
				}
			},
			choice,
			'etag-r'
		);
		assert.equal(synced.saved, true);
		assert.ok(uploaded);
	}
});

test('readPendingJournal isolates cached slot snapshots from caller mutations', () => {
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
	const slotUser = {
		id: 'cache-user',
		householdId: 'cache-home',
		name: 'Cache Chef',
		email: 'cache@example.test'
	};
	const base = createNewUserState();
	const local = structuredClone(base);
	local.pantry.push({
		id: 'olive-oil',
		name: 'olive oil',
		quantity: 2,
		unit: 'bottle',
		category: 'Pantry'
	});
	writePendingJournal(
		storage,
		{
			userId: slotUser.id,
			householdId: slotUser.householdId,
			base,
			local,
			etag: 'etag-1',
			createdAt: 10,
			updatedAt: 10,
			writerId: 'tab-cache',
			writeId: 'w-1'
		},
		{ prevalidated: true }
	);

	const firstRead = readPendingJournal(storage, slotUser);
	assert.equal(firstRead.records.length, 1);
	firstRead.records[0].pending.local.pantry[0].quantity = 999;
	firstRead.records[0].pending.base.preferences.maxTime = 5;

	const secondRead = readPendingJournal(storage, slotUser);
	assert.equal(secondRead.records.length, 1);
	assert.equal(secondRead.records[0].pending.local.pantry[0].quantity, 2);
	assert.equal(secondRead.records[0].pending.base.preferences.maxTime, base.preferences.maxTime);
});

test('mergeKitchenStates merges disjoint prepTime and cookTime edits and reports field conflicts on concurrent edits', () => {
	const base = createNewUserState();
	base.recipes = [
		{
			id: 'chili',
			title: 'Weeknight Chili',
			description: 'Hearty chili.',
			image: '',
			time: 30,
			servings: 4,
			difficulty: 'Easy',
			cuisine: 'American',
			tags: [],
			ingredients: [{ name: 'beans', quantity: 2, unit: 'can' }],
			steps: ['Simmer.'],
			nutrition: {
				calories: 300,
				fat: 8,
				saturatedFat: 2,
				sodium: 400,
				carbs: 40,
				fiber: 10,
				sugar: 4,
				protein: 18
			},
			saved: true
		}
	];

	// 1. Disjoint prepTime + cookTime edits merge cleanly and bump total time if needed.
	const localDisjoint = structuredClone(base);
	localDisjoint.recipes[0].prepTime = 15;
	const remoteDisjoint = structuredClone(base);
	remoteDisjoint.recipes[0].cookTime = 25;

	const mergedDisjoint = mergeKitchenStates(base, localDisjoint, remoteDisjoint);
	assert.equal(mergedDisjoint.conflicts.length, 0);
	assert.equal(mergedDisjoint.state.recipes[0].prepTime, 15);
	assert.equal(mergedDisjoint.state.recipes[0].cookTime, 25);
	assert.equal(mergedDisjoint.state.recipes[0].time, 40);

	// 2. Concurrent conflicting edits to prepTime, cookTime, and time surface distinct paths.
	const localConflict = structuredClone(base);
	localConflict.recipes[0].prepTime = 10;
	localConflict.recipes[0].cookTime = 20;
	localConflict.recipes[0].time = 45;
	const remoteConflict = structuredClone(base);
	remoteConflict.recipes[0].prepTime = 15;
	remoteConflict.recipes[0].cookTime = 25;
	remoteConflict.recipes[0].time = 60;

	const mergedConflict = mergeKitchenStates(base, localConflict, remoteConflict);
	assert.deepEqual(mergedConflict.conflicts.map((c) => c.path).sort(), [
		'kitchen.recipes[chili].cookTime',
		'kitchen.recipes[chili].prepTime',
		'kitchen.recipes[chili].time'
	]);

	// 3. Disjoint high-duration edits (60,000 + 50,000) normalize within 100,000 so merged state stays valid.
	const localHigh = structuredClone(base);
	localHigh.recipes[0].prepTime = 60_000;
	localHigh.recipes[0].time = 60_000;
	const remoteHigh = structuredClone(base);
	remoteHigh.recipes[0].cookTime = 50_000;
	remoteHigh.recipes[0].time = 50_000;

	const mergedHighLocal = mergeKitchenStates(base, localHigh, remoteHigh, 'local');
	assert.equal(isKitchenState(mergedHighLocal.state), true);
	assert.equal(mergedHighLocal.state.recipes[0].prepTime, 60_000);
	assert.equal(mergedHighLocal.state.recipes[0].cookTime, 40_000);
	assert.equal(mergedHighLocal.state.recipes[0].time, 100_000);

	const mergedHighRemote = mergeKitchenStates(base, localHigh, remoteHigh, 'remote');
	assert.equal(isKitchenState(mergedHighRemote.state), true);
	assert.equal(mergedHighRemote.state.recipes[0].prepTime, 50_000);
	assert.equal(mergedHighRemote.state.recipes[0].cookTime, 50_000);
	assert.equal(mergedHighRemote.state.recipes[0].time, 100_000);

	// 4. Pending journal composition, standard-recipe jsonEqual, and fast schema checks honor sub-times.
	const composedJournal = composePendingKitchenJournalForSync([
		{
			writerId: 'tab-a',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: remoteDisjoint,
				etag: 'v1',
				updatedAt: 10
			},
			keys: []
		},
		{
			writerId: 'tab-b',
			pending: {
				userId: 'a',
				householdId: 'home',
				base,
				local: localDisjoint,
				etag: 'v1',
				updatedAt: 20
			},
			keys: []
		}
	]);
	assert.ok(composedJournal);
	assert.equal(composedJournal.conflicts.length, 0);
	assert.equal(composedJournal.local.recipes[0].prepTime, 15);
	assert.equal(composedJournal.local.recipes[0].cookTime, 25);
	assert.equal(composedJournal.local.recipes[0].time, 40);
	assert.equal(isKitchenState(composedJournal.local), true);
	assert.notEqual(validateKitchenState(composedJournal.local), null);

	assert.equal(jsonEqual(localDisjoint, remoteDisjoint), false);
	assert.equal(jsonEqual(mergedDisjoint.state, structuredClone(mergedDisjoint.state)), true);

	const invalidCombined = structuredClone(base);
	invalidCombined.recipes[0].prepTime = 60_000;
	invalidCombined.recipes[0].cookTime = 50_000;
	invalidCombined.recipes[0].time = 100_000;
	assert.equal(isKitchenState(invalidCombined), false);
	assert.equal(validateKitchenState(invalidCombined), null);

	const invalidUnderTotal = structuredClone(base);
	invalidUnderTotal.recipes[0].prepTime = 20;
	invalidUnderTotal.recipes[0].cookTime = 15;
	invalidUnderTotal.recipes[0].time = 30;
	assert.equal(isKitchenState(invalidUnderTotal), false);
	assert.equal(validateKitchenState(invalidUnderTotal), null);
});

test('clamping pantry drift during meal deduction raises a conflict instead of silently disagreeing with stock', async () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'flour', quantity: 1.5, unit: 'cup' }];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 2, unit: 'cup', category: 'Pantry' }];
	base.meals = [
		{ id: 'meal-one', date: '2026-10-22', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'meal-two', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];

	// 1. Completed meal deducts 1.5 cups locally while household manually reduces flour to 1 cup:
	//    1 - 1.5 = -0.5 clamps to 0, so merge surfaces a pantry quantity conflict and reconciles
	//    the deduction record together with the chosen inventory.
	const cookedLocal = completeMeal(
		structuredClone(base),
		'meal-one',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00.000Z')
	);
	const reducedRemote = structuredClone(base);
	reducedRemote.pantry[0].quantity = 1;

	const manualDrift = mergeKitchenStates(base, cookedLocal, reducedRemote);
	assert.deepEqual(manualDrift.conflicts, [
		{
			path: 'kitchen.pantry[flour].quantity',
			local: `0.5 cup remaining; deduct 1.5 cup for 2026-10-22 Dinner (${recipe.title})`,
			remote: `1 cup remaining; no deduction for 2026-10-22 Dinner (${recipe.title})`
		}
	]);
	assert.equal(manualDrift.state.pantry[0].quantity, 1);
	assert.ok(manualDrift.state.meals.find((meal) => meal.id === 'meal-one')?.completedAt);
	assert.equal(
		manualDrift.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		undefined
	);

	const manualChooseLocal = mergeKitchenStates(base, cookedLocal, reducedRemote, 'local');
	assert.equal(manualChooseLocal.state.pantry[0].quantity, 0.5);
	assert.equal(manualChooseLocal.state.pantry[0].restockQuantity, 2);
	assert.deepEqual(
		manualChooseLocal.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' }]
	);

	const manualChooseRemote = mergeKitchenStates(base, cookedLocal, reducedRemote, 'remote');
	assert.equal(manualChooseRemote.state.pantry[0].quantity, 1);
	assert.equal(manualChooseRemote.state.pantry[0].restockQuantity, undefined);
	assert.ok(manualChooseRemote.state.meals.find((meal) => meal.id === 'meal-one')?.completedAt);
	assert.equal(
		manualChooseRemote.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		undefined
	);

	let writes = 0;
	let server = structuredClone(reducedRemote);
	const transport = {
		identity: { userId: 'a', householdId: 'home' },
		get: async () => ({
			state: structuredClone(server),
			etag: 'v2',
			userId: 'a',
			householdId: 'home'
		}),
		put: async (state: typeof server) => {
			writes += 1;
			server = structuredClone(state);
			return { state: structuredClone(server), etag: 'v3' };
		}
	};
	const record: PendingJournalRecord = {
		writerId: 'tab-1',
		pending: {
			userId: 'a',
			householdId: 'home',
			base,
			local: cookedLocal,
			etag: 'v1',
			updatedAt: 1
		},
		keys: []
	};
	const halted = await syncPendingKitchenJournal([record], transport);
	assert.equal(halted.saved, false);
	assert.equal(writes, 0);
	assert.deepEqual(halted.conflicts, [
		{
			path: 'kitchen.pantry[flour].quantity',
			local: `0.5 cup remaining; deduct 1.5 cup for 2026-10-22 Dinner (${recipe.title})`,
			remote: `1 cup remaining; no deduction for 2026-10-22 Dinner (${recipe.title})`
		}
	]);

	const resolvedLocal = await syncPendingKitchenJournal([record], transport, 'local', 'v2');
	assert.equal(resolvedLocal.saved, true);
	assert.equal(writes, 1);
	assert.equal(server.pantry[0].quantity, 0.5);
	assert.deepEqual(server.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions, [
		{ pantryId: 'flour', name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' }
	]);

	// 2. Two concurrent completed meals whose combined deductions (1.5 + 1.5 = 3) exceed stock (2):
	const cookedRemote = completeMeal(
		structuredClone(base),
		'meal-two',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-23T18:00:00.000Z')
	);
	const overConsumed = mergeKitchenStates(base, cookedLocal, cookedRemote);
	assert.deepEqual(overConsumed.conflicts, [
		{
			path: 'kitchen.pantry[flour].quantity',
			local: `0 cup remaining; deduct 1.5 cup for 2026-10-22 Dinner (${recipe.title}); deduct 0.5 of 1.5 cup for 2026-10-23 Dinner (${recipe.title})`,
			remote: `0 cup remaining; deduct 1.5 cup for 2026-10-23 Dinner (${recipe.title}); deduct 0.5 of 1.5 cup for 2026-10-22 Dinner (${recipe.title})`
		}
	]);
	assert.equal(overConsumed.state.pantry[0].quantity, 0);

	const overConsumedLocal = mergeKitchenStates(base, cookedLocal, cookedRemote, 'local');
	assert.equal(overConsumedLocal.state.pantry[0].quantity, 0);
	assert.deepEqual(
		overConsumedLocal.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' }]
	);
	assert.deepEqual(
		overConsumedLocal.state.meals.find((meal) => meal.id === 'meal-two')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 0.5, unit: 'cup', category: 'Pantry' }]
	);

	const overConsumedRemote = mergeKitchenStates(base, cookedLocal, cookedRemote, 'remote');
	assert.equal(overConsumedRemote.state.pantry[0].quantity, 0);
	assert.deepEqual(
		overConsumedRemote.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 0.5, unit: 'cup', category: 'Pantry' }]
	);
	assert.deepEqual(
		overConsumedRemote.state.meals.find((meal) => meal.id === 'meal-two')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' }]
	);

	// 3. Concurrent pantry deletion vs meal deduction raises an item conflict, whereas single-branch
	//    completion + restock deletion merges cleanly with zero conflicts (even with unrelated remote edits).
	const deletedRemote = structuredClone(base);
	deletedRemote.pantry = [];
	const deletedConflict = mergeKitchenStates(base, cookedLocal, deletedRemote);
	assert.equal(deletedConflict.conflicts.length, 1);
	assert.equal(deletedConflict.conflicts[0].path, 'kitchen.pantry[flour]');
	const deletedResolvedLocal = mergeKitchenStates(base, cookedLocal, deletedRemote, 'local');
	assert.equal(deletedResolvedLocal.state.pantry[0]?.quantity, 0.5);
	assert.deepEqual(
		deletedResolvedLocal.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' }]
	);
	const deletedResolvedRemote = mergeKitchenStates(base, cookedLocal, deletedRemote, 'remote');
	assert.equal(deletedResolvedRemote.state.pantry.length, 0);
	assert.ok(deletedResolvedRemote.state.meals.find((meal) => meal.id === 'meal-one')?.completedAt);
	assert.equal(
		deletedResolvedRemote.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		undefined
	);

	const singleBranchDepleted = structuredClone(base);
	singleBranchDepleted.pantry[0].quantity = 1.5;
	const cookedAndDepleted = completeMeal(
		singleBranchDepleted,
		'meal-one',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00.000Z')
	);
	cookedAndDepleted.pantry = [];
	const unrelatedRemote = structuredClone(singleBranchDepleted);
	unrelatedRemote.preferences.maxTime = 30;
	const singleBranchMerged = mergeKitchenStates(
		singleBranchDepleted,
		cookedAndDepleted,
		unrelatedRemote
	);
	assert.equal(singleBranchMerged.conflicts.length, 0);
	assert.equal(singleBranchMerged.state.pantry.length, 0);
	assert.deepEqual(
		singleBranchMerged.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' }]
	);
});

test('both branches consuming the last unit surface a meaningful conflict, keep both cook-history entries, and reconcile competing deductions through sync', async () => {
	const base = createNewUserState();
	const recipe = base.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'flour', quantity: 1, unit: 'cup' }];
	base.pantry = [{ id: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' }];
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
		{ deductPantry: true, leftoverServings: 1 },
		new Date('2026-10-23T19:00:00.000Z')
	);
	assert.equal(local.pantry[0].quantity, 0);
	assert.equal(remote.pantry[0].quantity, 0);

	// Unresolved merge must require a meaningful choice (never 0 vs 0) and never record both 1-cup deductions.
	const unresolved = mergeKitchenStates(base, local, remote);
	assert.equal(unresolved.conflicts.length, 1);
	assert.equal(unresolved.conflicts[0].path, 'kitchen.pantry[flour].quantity');
	assert.notEqual(unresolved.conflicts[0].local, 0);
	assert.notEqual(unresolved.conflicts[0].remote, 0);
	assert.notEqual(unresolved.conflicts[0].local, unresolved.conflicts[0].remote);
	assert.deepEqual(unresolved.conflicts[0], {
		path: 'kitchen.pantry[flour].quantity',
		local: `0 cup remaining; deduct 1 cup for 2026-10-22 Dinner (${recipe.title}); no deduction for 2026-10-23 Dinner (${recipe.title})`,
		remote: `0 cup remaining; deduct 1 cup for 2026-10-23 Dinner (${recipe.title}); no deduction for 2026-10-22 Dinner (${recipe.title})`
	});
	assert.equal(unresolved.state.pantry[0].quantity, 0);
	const unresolvedTotalDeducted = unresolved.state.meals.reduce(
		(sum, meal) =>
			sum +
			(meal.pantryDeductions ?? [])
				.filter((entry) => entry.pantryId === 'flour')
				.reduce((acc, entry) => acc + entry.quantity, 0),
		0
	);
	assert.equal(unresolvedTotalDeducted, 1);

	// End-to-end resolution through createKitchenSync for both 'local' and 'remote' choices.
	for (const choice of ['local', 'remote'] as const) {
		const values = new Map<string, string>();
		const storage = {
			get length() {
				return values.size;
			},
			key: (index: number) => [...values.keys()][index] ?? null,
			getItem: (keyName: string) => values.get(keyName) ?? null,
			setItem: (keyName: string, value: string) => {
				values.set(keyName, value);
			},
			removeItem: (keyName: string) => {
				values.delete(keyName);
			}
		};
		const user = {
			id: `user-${choice}`,
			householdId: `home-${choice}`,
			name: 'Cook',
			email: 'cook@example.test'
		};
		let serverState = structuredClone(remote);
		let serverEtag = 'etag-2';
		let puts = 0;
		let latestConflicts: typeof unresolved.conflicts = [];
		let uiState = structuredClone(base);

		const controller = createKitchenSync({
			storage,
			sessionStorage: null,
			getUser: () => user,
			getState: () => uiState,
			setState: (next) => {
				uiState = next;
			},
			onStatus: (status) => {
				latestConflicts = status.conflicts;
			},
			transport: () => ({
				identity: { userId: user.id, householdId: user.householdId },
				get: async () => ({
					state: structuredClone(serverState),
					etag: serverEtag,
					userId: user.id,
					householdId: user.householdId
				}),
				put: async (state, etag) => {
					if (etag !== serverEtag) {
						throw Object.assign(new Error('Precondition failed'), { status: 412 });
					}
					const validated = validateKitchenState(state);
					assert.ok(validated);
					puts += 1;
					serverState = structuredClone(validated);
					serverEtag = 'etag-3';
					return { state: structuredClone(serverState), etag: serverEtag };
				}
			})
		});

		controller.initialize(user, structuredClone(base), 'etag-1');
		uiState = structuredClone(local);
		controller.stage(local);

		// Initial sync must halt for review before writing whichever deduction could not be honored.
		await controller.sync();
		assert.equal(puts, 0);
		assert.deepEqual(latestConflicts, unresolved.conflicts);

		// Resolve with explicit choice ('local' or 'remote') and verify inventory + cook history + deductions.
		await controller.sync(choice);
		assert.equal(puts, 1);
		assert.deepEqual(latestConflicts, []);
		assert.equal(readPendingJournal(storage, user).records.length, 0);
		assert.equal(isKitchenState(serverState), true);
		assert.equal(serverState.pantry.find((item) => item.id === 'flour')?.quantity, 0);

		const savedMealOne = serverState.meals.find((meal) => meal.id === 'meal-one');
		const savedMealTwo = serverState.meals.find((meal) => meal.id === 'meal-two');
		assert.equal(savedMealOne?.completedAt, '2026-10-22T18:00:00.000Z');
		assert.equal(savedMealOne?.leftoverServings, 0);
		assert.equal(savedMealTwo?.completedAt, '2026-10-23T19:00:00.000Z');
		assert.equal(savedMealTwo?.leftoverServings, 1);

		if (choice === 'local') {
			assert.deepEqual(savedMealOne?.pantryDeductions, [
				{ pantryId: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' }
			]);
			assert.equal(savedMealTwo?.pantryDeductions, undefined);
			assert.equal('pantryDeductions' in savedMealTwo!, false);
		} else {
			assert.equal(savedMealOne?.pantryDeductions, undefined);
			assert.equal('pantryDeductions' in savedMealOne!, false);
			assert.deepEqual(savedMealTwo?.pantryDeductions, [
				{ pantryId: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' }
			]);
		}
		assert.deepEqual(uiState, serverState);
	}

	// Non-conflicting co-ingredients remain recorded on both completed meals while only the contested lot reconciles.
	const multiBase = structuredClone(base);
	multiBase.recipes[0].ingredients = [
		{ name: 'flour', quantity: 1, unit: 'cup' },
		{ name: 'eggs', quantity: 2, unit: 'piece' }
	];
	multiBase.pantry = [
		{ id: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' },
		{ id: 'eggs', name: 'eggs', quantity: 6, unit: 'piece', category: 'Dairy' }
	];
	const multiLocal = completeMeal(
		structuredClone(multiBase),
		'meal-one',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00.000Z')
	);
	const multiRemote = completeMeal(
		structuredClone(multiBase),
		'meal-two',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-23T19:00:00.000Z')
	);
	const multiResolvedRemote = mergeKitchenStates(multiBase, multiLocal, multiRemote, 'remote');
	assert.equal(multiResolvedRemote.state.pantry.find((item) => item.id === 'flour')?.quantity, 0);
	assert.equal(multiResolvedRemote.state.pantry.find((item) => item.id === 'eggs')?.quantity, 2);
	assert.deepEqual(
		multiResolvedRemote.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		[{ pantryId: 'eggs', name: 'eggs', quantity: 2, unit: 'piece', category: 'Dairy' }]
	);
	assert.deepEqual(
		multiResolvedRemote.state.meals.find((meal) => meal.id === 'meal-two')?.pantryDeductions,
		[
			{ pantryId: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' },
			{ pantryId: 'eggs', name: 'eggs', quantity: 2, unit: 'piece', category: 'Dairy' }
		]
	);

	// Concurrent offline tabs consuming the last unit also surface a meaningful conflict and reconcile cleanly.
	const tabRecords = [
		journalRecord('tab-a', base, local, 100),
		journalRecord('tab-b', base, remote, 200)
	];
	const composedTabs = composePendingKitchenJournalForSync(tabRecords);
	assert.ok(composedTabs);
	assert.equal(composedTabs.conflicts.length, 1);
	assert.notEqual(composedTabs.conflicts[0].local, composedTabs.conflicts[0].remote);
	const syncedTabsLocal = mergePendingKitchenJournal(tabRecords, base, 'local');
	assert.equal(syncedTabsLocal.state.pantry[0].quantity, 0);
	assert.equal(
		syncedTabsLocal.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		undefined
	);
	assert.deepEqual(
		syncedTabsLocal.state.meals.find((meal) => meal.id === 'meal-two')?.pantryDeductions,
		[{ pantryId: 'flour', name: 'flour', quantity: 1, unit: 'cup', category: 'Pantry' }]
	);
	const syncedTabsRemote = mergePendingKitchenJournal(tabRecords, base, 'remote');
	assert.equal(syncedTabsRemote.state.pantry[0].quantity, 1);
	assert.equal(
		syncedTabsRemote.state.meals.find((meal) => meal.id === 'meal-one')?.pantryDeductions,
		undefined
	);
	assert.equal(
		syncedTabsRemote.state.meals.find((meal) => meal.id === 'meal-two')?.pantryDeductions,
		undefined
	);
});

test('mergeKitchenStates preserves omitted leftoverServings on completed meals so initialize retires acknowledged journals without a PUT', async () => {
	const base = createNewUserState();
	base.recipes = [
		{
			...createInitialState().recipes[0],
			id: 'soup',
			title: 'Tomato Soup',
			servings: 2,
			ingredients: [{ name: 'tomato', quantity: 2, unit: 'cup' }],
			saved: true
		}
	];
	base.meals = [
		{
			id: 'cooked-no-leftovers',
			date: '2026-10-22',
			slot: 'Dinner',
			recipeId: 'soup',
			servings: 2
		},
		{ id: 'cooked-clamped', date: '2026-10-23', slot: 'Dinner', recipeId: 'soup', servings: 2 },
		{ id: 'planned', date: '2026-10-24', slot: 'Dinner', recipeId: 'soup', servings: 2 }
	];

	const remote = structuredClone(base);
	remote.meals[0].completedAt = '2026-10-22T18:00:00.000Z';

	const local = structuredClone(remote);
	local.meals[1].completedAt = '2026-10-23T18:00:00.000Z';
	local.meals[1].leftoverServings = 9;
	local.meals[2].leftoverServings = 1;

	const normalized = mergeKitchenStates(base, local, remote);
	assert.equal(normalized.conflicts.length, 0);
	assert.equal('leftoverServings' in normalized.state.meals[0], false);
	assert.equal(normalized.state.meals[0].leftoverServings, undefined);
	assert.equal(normalized.state.meals[1].leftoverServings, 2);
	assert.equal('leftoverServings' in normalized.state.meals[2], false);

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
	const user = { id: 'u1', householdId: 'h1', name: 'Cook', email: 'cook@example.test' };
	const acknowledgedRemote = structuredClone(base);
	acknowledgedRemote.meals = [
		{
			id: 'cooked-no-leftovers',
			date: '2026-10-22',
			slot: 'Dinner',
			recipeId: 'soup',
			servings: 2,
			completedAt: '2026-10-22T18:00:00.000Z'
		}
	];
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		writerId: 'tab-ack',
		writeId: 'write-1',
		base: structuredClone(base),
		local: structuredClone(acknowledgedRemote),
		etag: 'v1',
		createdAt: 1,
		updatedAt: 2
	});

	let currentState = createNewUserState();
	let latestPending = true;
	let puts = 0;
	const sync = createKitchenSync({
		storage,
		sessionStorage: null,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = next;
		},
		onStatus: (status) => {
			latestPending = status.pending;
		},
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(acknowledgedRemote),
				etag: 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				puts += 1;
				return { state: structuredClone(state), etag: 'v3' };
			}
		})
	});

	sync.initialize(user, structuredClone(acknowledgedRemote), 'v2');
	assert.equal(readPendingJournal(storage, user).records.length, 0);
	assert.equal(latestPending, false);
	await sync.sync();
	assert.equal(puts, 0);
	assert.equal('leftoverServings' in currentState.meals[0], false);
});

test('edited shopping items validate and converge cleanly across three-way merge and journal retirement', () => {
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
	const user = { id: 'u1', householdId: 'h1', name: 'Alex', email: 'alex@example.test' };
	const base = createNewUserState();
	const avoToast: Recipe = {
		...base.recipes[0],
		id: 'avo-toast',
		title: 'Avocado Toast',
		servings: 2,
		ingredients: [{ name: 'avocado', quantity: 2, unit: 'each' }],
		saved: true
	};
	base.recipes = [avoToast, ...base.recipes.slice(1)];
	base.meals = [
		{ id: 'tue-avo', date: '2026-10-20', slot: 'Lunch', recipeId: avoToast.id, servings: 2 }
	];
	base.shopping = [
		{
			id: 'gen-avo',
			name: 'avocado',
			quantity: 2,
			unit: 'each',
			checked: false,
			category: 'Produce',
			sourceKey: 'week:2026-10-19',
			restockQuantity: 4,
			restockUnit: 'each',
			restockSample: false,
			requirementKey: 'avocado::count',
			requirementQuantity: 2
		}
	];

	const local = structuredClone(base);
	local.shopping[0] = {
		id: 'gen-avo',
		name: 'avocado',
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
	};

	assert.equal(isKitchenState(local), true);
	assert.equal(isStrictlyNormalizedKitchenState(local), true);
	const corruptLegacy = structuredClone(local);
	corruptLegacy.shopping[0].requirementKey = 'avocado\u0000count';
	assert.equal(isKitchenState(corruptLegacy), false);
	assert.equal(isStrictlyNormalizedKitchenState(corruptLegacy), false);

	const serverValidated = validateKitchenState(local);
	assert.ok(serverValidated);
	assert.equal(JSON.stringify(serverValidated), JSON.stringify(local));

	writePending(storage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local,
		etag: 'v1',
		updatedAt: 10
	});
	const loaded = readPendingJournal(storage, user);
	assert.equal(loaded.records.length, 1);

	const mergedWithServer = mergePendingKitchenJournal(loaded.records, serverValidated);
	assert.equal(mergedWithServer.conflicts.length, 0);
	assert.equal(JSON.stringify(mergedWithServer.state), JSON.stringify(serverValidated));

	// Concurrent peer meal plan refresh keeps customized unchecked shopping pin in place without false conflicts.
	const remotePlanned = structuredClone(base);
	remotePlanned.meals[0].servings = 4;
	remotePlanned.shopping = reconcileShoppingList(
		remotePlanned.shopping,
		buildShoppingList([avoToast], remotePlanned.pantry, remotePlanned.meals),
		'week:2026-10-19'
	);
	const mergedWithPlanRefresh = mergeKitchenStates(base, local, remotePlanned);
	assert.equal(mergedWithPlanRefresh.conflicts.length, 0);
	assert.equal(mergedWithPlanRefresh.state.shopping.length, 1);
	assert.equal(mergedWithPlanRefresh.state.shopping[0].quantity, 0.123456);
	assert.equal(mergedWithPlanRefresh.state.shopping[0].unit, 'bag');
	assert.equal(mergedWithPlanRefresh.state.shopping[0].customized, true);
});

test('property: concurrent and folded multi-writer meal and shopping DAGs preserve schema and orphan invariants across 200 seeds', async () => {
	for (let seed = 1; seed <= 200; seed += 1) {
		const rng = createSeededRng(seed * 1_301 + 17);
		const s0 = createMealShoppingSeedState(rng);
		const branchA1 = mutateMealsAndShoppingStep(s0, s0, rng, true);
		const branchA2 = mutateMealsAndShoppingStep(branchA1, s0, rng, true);
		const branchB1 = mutateMealsAndShoppingStep(s0, s0, rng, true);
		const remote = mutateMealsAndShoppingStep(s0, s0, rng, true);

		const recA1 = journalRecord('tab-a1', s0, branchA1, 100);
		const recCompactedA = journalRecord('tab-a2', s0, branchA2, 110);
		recCompactedA.pending.foldedFrom = [
			{
				writerId: recA1.writerId,
				writeId: recA1.pending.writeId,
				updatedAt: recA1.pending.updatedAt,
				createdAt: recA1.pending.createdAt
			}
		];
		const recB1 = journalRecord('tab-b1', s0, branchB1, 105);

		// Including leftover folded ancestor recA1 must be idempotent with [recCompactedA, recB1].
		const withoutFolded = [recCompactedA, recB1];
		const withFolded = [recA1, recCompactedA, recB1];

		for (const prefer of [undefined, 'local', 'remote'] as const) {
			const mergedClean = mergePendingKitchenJournal(withoutFolded, remote, prefer);
			const mergedWithLeftover = mergePendingKitchenJournal(withFolded, remote, prefer);
			assert.equal(isKitchenState(mergedClean.state), true, `seed ${seed} (${prefer}) invalid`);
			assertNoOrphanedMeals(mergedClean.state);
			assert.equal(
				jsonEqual(mergedClean, mergedWithLeftover),
				true,
				`seed ${seed} (${prefer}) leftover folded ancestor changed merge output`
			);
		}

		// Syncing with explicit preference must always upload a valid state without orphaned meals.
		const choice = seed % 2 === 0 ? 'local' : 'remote';
		let uploaded: AppState | null = null;
		const synced = await syncPendingKitchenJournal(
			withFolded,
			{
				identity: { userId: 'a', householdId: 'home' },
				get: async () => ({
					state: structuredClone(remote),
					etag: 'etag-r',
					userId: 'a',
					householdId: 'home'
				}),
				put: async (state) => {
					uploaded = validateKitchenState(state);
					assert.ok(uploaded, `seed ${seed}: uploaded state failed schema validation`);
					assertNoOrphanedMeals(uploaded);
					return { state: structuredClone(uploaded), etag: 'etag-next' };
				}
			},
			choice,
			'etag-r',
			captureJournalWriterRefs(withFolded)
		);
		assert.equal(synced.saved, true);
		assert.ok(uploaded);
	}
});

test('offline journal validates shopping provenance fields and merges disjoint dismissedShopping tombstones', () => {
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
	const user = { id: 'cook', householdId: 'home', name: 'Cook', email: 'cook@example.test' };
	const base = createNewUserState();
	const local = structuredClone(base);
	local.shopping = [
		{
			id: 'generated-oil',
			name: 'olive oil',
			quantity: 1,
			unit: 'cup',
			checked: false,
			category: 'Pantry',
			sourceKey: 'week:2026-10-19',
			requirementKey: 'olive oil::volume',
			requirementQuantity: 15,
			customized: true
		}
	];
	local.dismissedShopping = {
		'week:2026-10-19': { 'garlic::count:clove': true }
	};
	assert.equal(isKitchenState(local), true);
	assert.deepEqual(validateKitchenState(local), local);

	const stepTwo = structuredClone(local);
	stepTwo.dismissedShopping = {
		'week:2026-10-19': {
			'garlic::count:clove': true,
			'shallot::count': true
		}
	};

	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local,
		etag: 'v1',
		createdAt: 1,
		updatedAt: 1,
		writerId: 'tab-provenance'
	});
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base: local,
		local: stepTwo,
		etag: 'v1',
		createdAt: 2,
		updatedAt: 2,
		writerId: 'tab-provenance-followup'
	});
	const journal = readPendingJournal(storage, user);
	assert.equal(journal.error, '');
	assert.equal(journal.records.length, 2);

	const remote = structuredClone(base);
	remote.dismissedShopping = {
		'week:2026-10-19': { 'onion::count': true }
	};
	const merged = mergePendingKitchenJournal(journal.records, remote);
	assert.deepEqual(merged.conflicts, []);
	assert.deepEqual(merged.state.dismissedShopping, {
		'week:2026-10-19': {
			'garlic::count:clove': true,
			'shallot::count': true,
			'onion::count': true
		}
	});
	assert.equal(merged.state.shopping[0]?.customized, true);
	assert.equal(merged.state.shopping[0]?.requirementKey, 'olive oil::volume');

	// Post-merge meal-plan reconciliation (#123) honors dismissedShopping tombstones and retains
	// user-customized rows while a peer updates meals in the same scope.
	const now = new Date('2026-10-20T12:00:00Z');
	const scope = 'week:2026-10-19';
	const recipe: Recipe = {
		...createInitialState().recipes[0],
		id: 'stir-fry',
		servings: 2,
		ingredients: [
			{ name: 'onion', quantity: 2, unit: 'each' },
			{ name: 'green beans', quantity: 12, unit: 'oz' }
		],
		saved: true
	};
	const planBase = createNewUserState();
	planBase.recipes = [recipe];
	planBase.meals = [
		{ id: 'tue', date: '2026-10-20', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	planBase.shopping = reconcileShoppingList(
		[],
		buildShoppingList(planBase.recipes, planBase.pantry, planBase.meals, now),
		scope
	);
	const onionId = planBase.shopping.find((item) => item.name === 'onion')!.id;
	const afterDismiss = deleteShoppingRow(planBase, onionId, now);
	const localCustom: AppState = {
		...structuredClone(planBase),
		shopping: afterDismiss.shopping.map((item) =>
			item.name === 'green beans' ? { ...item, quantity: 1, unit: 'bag', customized: true } : item
		),
		dismissedShopping: afterDismiss.dismissedShopping
	};
	const remoteMealAdded = upsertMeal(
		structuredClone(planBase),
		{ id: 'fri', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		now
	);
	const reconciledMerge = mergeKitchenStates(planBase, localCustom, remoteMealAdded);
	assert.deepEqual(reconciledMerge.conflicts, []);
	assert.deepEqual(reconciledMerge.state.dismissedShopping, {
		[scope]: { 'onion::count': true }
	});
	assert.equal(
		reconciledMerge.state.shopping.some((item) => item.name === 'onion'),
		false
	);
	const mergedBeans = reconciledMerge.state.shopping.find((item) => item.name === 'green beans');
	assert.equal(mergedBeans?.quantity, 1);
	assert.equal(mergedBeans?.unit, 'bag');
	assert.equal(mergedBeans?.customized, true);
});

test('cloneKitchenValue deep-clones plain objects, proxies, Dates, circular graphs, and __proto__ keys safely', () => {
	const parsedWithProto = JSON.parse(
		'{"__proto__":{"polluted":true},"nested":["a",1,null]}'
	) as Record<string, unknown>;
	const clonedProto = cloneKitchenValue(parsedWithProto);
	assert.equal(({} as { polluted?: boolean }).polluted, undefined);
	assert.equal(Object.getPrototypeOf(clonedProto), Object.prototype);
	assert.deepEqual(Object.getOwnPropertyDescriptor(clonedProto, '__proto__')?.value, {
		polluted: true
	});
	assert.notEqual(clonedProto.nested, parsedWithProto.nested);

	const proxied = new Proxy({ id: 'p1', tags: ['quick'] }, {});
	const unproxied = cloneKitchenValue(proxied);
	unproxied.tags.push('saved');
	assert.deepEqual(proxied.tags, ['quick']);

	const stamp = new Date('2026-10-22T18:00:00.000Z');
	const clonedDate = cloneKitchenValue({ stamp });
	assert.ok(clonedDate.stamp instanceof Date);
	assert.notEqual(clonedDate.stamp, stamp);
	assert.equal(clonedDate.stamp.toISOString(), stamp.toISOString());

	const cyclic: Record<string, unknown> = { label: 'loop' };
	cyclic.self = cyclic;
	const clonedCyclic = cloneKitchenValue(cyclic);
	assert.notEqual(clonedCyclic, cyclic);
	assert.equal(clonedCyclic.self, clonedCyclic);
});

test('partial-handoff disjoint edits on offline recipes, pantry items, ratings, and reasoning merge without false Removed conflicts', () => {
	const s0 = createNewUserState();
	delete s0.preferences.ratings;
	delete s0.preferences.reasoning;
	const templateRecipe = createInitialState().recipes[0];

	// Tab 1 creates an offline recipe, pantry item, ratings map, and reasoning map at t = 100.
	const handoff = structuredClone(s0);
	const offlineRecipe: Recipe = {
		...structuredClone(templateRecipe),
		id: 'offline-soup',
		title: 'Offline Miso Soup',
		time: 20,
		servings: 2,
		nutrition: {
			...structuredClone(templateRecipe.nutrition),
			calories: 220,
			protein: 10
		}
	};
	handoff.recipes.push(offlineRecipe);
	handoff.pantry.push({
		id: 'offline-miso',
		name: 'white miso',
		quantity: 1,
		unit: 'tub',
		category: 'Pantry'
	});
	handoff.preferences.ratings = { 'offline-soup': 4 };
	handoff.preferences.reasoning = { effort: 'medium', enabled: true };

	// Tab 1 continues editing disjoint fields of its newly created items (b1 === undefined, b2 is object).
	const tab1Latest = structuredClone(handoff);
	tab1Latest.recipes.find((r) => r.id === 'offline-soup')!.time = 25;
	tab1Latest.recipes.find((r) => r.id === 'offline-soup')!.nutrition.calories = 240;
	tab1Latest.pantry.find((p) => p.id === 'offline-miso')!.unit = 'jar';
	tab1Latest.preferences.ratings = { 'offline-soup': 5 };
	tab1Latest.preferences.reasoning = { effort: 'high', enabled: true };

	// Tab 2 observed the intermediate `handoff` snapshot and edited other fields.
	const tab2Latest = structuredClone(handoff);
	tab2Latest.recipes.find((r) => r.id === 'offline-soup')!.servings = 4;
	tab2Latest.recipes.find((r) => r.id === 'offline-soup')!.nutrition.protein = 14;
	tab2Latest.pantry.find((p) => p.id === 'offline-miso')!.category = 'Refrigerated';
	tab2Latest.preferences.ratings = { 'offline-soup': 4, 'r-extra': 3 };
	tab2Latest.preferences.reasoning = { effort: 'medium', enabled: true, budgetTokens: 2048 };

	const records = [
		journalRecord('tab-1', s0, tab1Latest, 100),
		journalRecord('tab-2', handoff, tab2Latest, 110)
	];
	const composed = composePendingKitchenJournalForSync(records);
	assert.ok(composed);
	assert.equal(composed.conflicts.length, 0);
	assert.equal(
		composed.base.recipes.some((r) => r.id === 'offline-soup'),
		false,
		'composed base must keep offline creation undefined'
	);
	assert.equal(
		composed.base.pantry.some((p) => p.id === 'offline-miso'),
		false
	);
	assert.equal(composed.base.preferences.ratings, undefined);
	assert.equal(composed.base.preferences.reasoning, undefined);

	// Remote has an unrelated household edit and none of the offline creations.
	const remote = structuredClone(s0);
	remote.shopping.push({
		id: 'scallions',
		name: 'scallions',
		quantity: 1,
		unit: 'bunch',
		checked: false
	});

	const merged = mergePendingKitchenJournal(records, remote);
	assert.equal(merged.conflicts.length, 0, 'must raise zero false Removed conflicts');
	assert.equal(isKitchenState(merged.state), true);
	const mergedRecipe = merged.state.recipes.find((r) => r.id === 'offline-soup');
	assert.ok(mergedRecipe);
	assert.equal(mergedRecipe.time, 25);
	assert.equal(mergedRecipe.servings, 4);
	assert.equal(mergedRecipe.nutrition.calories, 240);
	assert.equal(mergedRecipe.nutrition.protein, 14);
	const mergedPantry = merged.state.pantry.find((p) => p.id === 'offline-miso');
	assert.ok(mergedPantry);
	assert.equal(mergedPantry.unit, 'jar');
	assert.equal(mergedPantry.category, 'Refrigerated');
	assert.deepEqual(merged.state.preferences.ratings, { 'offline-soup': 5, 'r-extra': 3 });
	assert.deepEqual(merged.state.preferences.reasoning, {
		effort: 'high',
		enabled: true,
		budgetTokens: 2048
	});
	assert.deepEqual(
		merged.state.shopping.map((item) => item.id),
		['scallions']
	);
});

test('deleting an offline-created item settles with zero conflicts when unedited and displays competing peer values instead of Removed vs Removed', () => {
	const s0 = createNewUserState();
	delete s0.preferences.ratings;
	delete s0.preferences.reasoning;
	const templateRecipe = createInitialState().recipes[0];

	const created = structuredClone(s0);
	created.recipes.push({
		...structuredClone(templateRecipe),
		id: 'temp-recipe',
		title: 'Temp Tart'
	});
	created.preferences.ratings = { 'temp-recipe': 4 };
	created.preferences.reasoning = { effort: 'low' };

	// 1. Unedited offline deletion settles with 0 conflicts and leaves optional maps unset.
	const deletedCleanly = structuredClone(s0);
	const cleanRecords = [
		journalRecord('tab-create', s0, created, 100),
		journalRecord('tab-delete', created, deletedCleanly, 110)
	];
	const cleanMerged = mergePendingKitchenJournal(cleanRecords, s0);
	assert.equal(cleanMerged.conflicts.length, 0);
	assert.equal(
		cleanMerged.state.recipes.some((r) => r.id === 'temp-recipe'),
		false
	);
	assert.equal('ratings' in cleanMerged.state.preferences, false);
	assert.equal('reasoning' in cleanMerged.state.preferences, false);
	assert.equal(jsonEqual(cleanMerged.state, s0), true);

	// 2. Competing edit in Tab 1 vs deletion in Tab 2 displays peer value vs undefined (never Removed vs Removed).
	const editedInTab1 = structuredClone(created);
	editedInTab1.recipes.find((r) => r.id === 'temp-recipe')!.title = 'Updated Temp Tart';
	editedInTab1.preferences.ratings = { 'temp-recipe': 5 };
	const editVsDelete = [
		journalRecord('tab-create', s0, editedInTab1, 100),
		journalRecord('tab-delete', created, deletedCleanly, 110)
	];
	const previewDelete = mergePendingKitchenJournal(editVsDelete, s0);
	assert.ok(previewDelete.conflicts.length >= 2);
	for (const conflict of previewDelete.conflicts) {
		assert.equal(
			conflict.local === undefined && conflict.remote === undefined,
			false,
			`conflict at ${conflict.path} must never show Removed against Removed`
		);
	}
	const recipeConflict = previewDelete.conflicts.find(
		(c) => c.path === 'kitchen.recipes[temp-recipe]'
	);
	assert.ok(recipeConflict);
	assert.equal(recipeConflict.local, undefined);
	assert.equal((recipeConflict.remote as Recipe)?.title, 'Updated Temp Tart');

	const keepLocalDeletion = mergePendingKitchenJournal(editVsDelete, s0, 'local');
	assert.equal(
		keepLocalDeletion.state.recipes.some((r) => r.id === 'temp-recipe'),
		false
	);
	assert.equal('ratings' in keepLocalDeletion.state.preferences, false);

	const keepPeerCreation = mergePendingKitchenJournal(editVsDelete, s0, 'remote');
	assert.equal(
		keepPeerCreation.state.recipes.find((r) => r.id === 'temp-recipe')?.title,
		'Updated Temp Tart'
	);
	assert.deepEqual(keepPeerCreation.state.preferences.ratings, { 'temp-recipe': 5 });

	// 3. Competing deletion in Tab 2 followed by edit in Tab 3 also surfaces peer value vs Removed.
	const editedInTab3 = structuredClone(created);
	editedInTab3.recipes.find((r) => r.id === 'temp-recipe')!.title = 'Tab 3 Tart';
	const deleteThenEdit = [
		journalRecord('tab-1', s0, created, 100),
		journalRecord('tab-2', created, deletedCleanly, 110),
		journalRecord('tab-3', created, editedInTab3, 120)
	];
	const previewEditAfterDelete = mergePendingKitchenJournal(deleteThenEdit, s0);
	const revConflict = previewEditAfterDelete.conflicts.find(
		(c) => c.path === 'kitchen.recipes[temp-recipe]'
	);
	assert.ok(revConflict);
	assert.equal((revConflict.local as Recipe)?.title, 'Tab 3 Tart');
	assert.equal(revConflict.remote, undefined);
	assert.equal(
		mergePendingKitchenJournal(deleteThenEdit, s0, 'remote').state.recipes.some(
			(r) => r.id === 'temp-recipe'
		),
		false
	);
	assert.equal(
		mergePendingKitchenJournal(deleteThenEdit, s0, 'local').state.recipes.find(
			(r) => r.id === 'temp-recipe'
		)?.title,
		'Tab 3 Tart'
	);

	// 4. Offline-only competing edits on a newly created recipe field surface both peer values and apply choice.
	const tab2Servings = structuredClone(created);
	tab2Servings.recipes.find((r) => r.id === 'temp-recipe')!.servings = 6;
	const tab1Servings = structuredClone(created);
	tab1Servings.recipes.find((r) => r.id === 'temp-recipe')!.servings = 8;
	const offlineFieldConflict = [
		journalRecord('tab-1', s0, tab1Servings, 100),
		journalRecord('tab-2', created, tab2Servings, 110)
	];
	const fieldPreview = mergePendingKitchenJournal(offlineFieldConflict, s0);
	assert.deepEqual(fieldPreview.conflicts, [
		{ path: 'kitchen.recipes[temp-recipe].servings', local: 6, remote: 8 }
	]);
	assert.equal(
		mergePendingKitchenJournal(offlineFieldConflict, s0, 'local').state.recipes.find(
			(r) => r.id === 'temp-recipe'
		)?.servings,
		6
	);
	assert.equal(
		mergePendingKitchenJournal(offlineFieldConflict, s0, 'remote').state.recipes.find(
			(r) => r.id === 'temp-recipe'
		)?.servings,
		8
	);
});

test('orderPendingJournalRecords replays cross-timestamp dependent deletions and quantity updates after ancestors without cycle inversion', () => {
	const s0 = createInitialState();
	s0.meals = [];
	s0.pantry = [{ id: 'flour', name: 'flour', quantity: 10, unit: 'cup', category: 'Pantry' }];
	s0.shopping = [];

	// Ancestor has later createdAt = 200; dependent tab had an older slot createdAt = 100,
	// adopted ancestor's meal & quantity, and deleted the meal while deducting flour 6 -> 4.
	const ancestorLocal = structuredClone(s0);
	ancestorLocal.meals.push({
		id: 'peer-meal',
		date: '2026-11-12',
		slot: 'Dinner',
		recipeId: s0.recipes[0].id,
		servings: 2
	});
	ancestorLocal.pantry[0].quantity = 6;

	// Ancestor also added an extra shopping item after dependent branched (partial handoff).
	const ancestorWithExtra = structuredClone(ancestorLocal);
	ancestorWithExtra.shopping.push({
		id: 'yeast',
		name: 'yeast',
		quantity: 1,
		unit: 'packet',
		checked: false
	});

	const dependentLocal = structuredClone(ancestorLocal);
	dependentLocal.meals = [];
	dependentLocal.pantry[0].quantity = 4;

	const dependentRec = journalRecord('a-older-tab', ancestorLocal, dependentLocal, 250);
	dependentRec.pending.createdAt = 100;
	const ancestorRec = journalRecord('z-newer-tab', s0, ancestorWithExtra, 260);
	ancestorRec.pending.createdAt = 200;

	const ordered = orderPendingJournalRecords([dependentRec, ancestorRec]);
	assert.deepEqual(
		ordered.map((record) => record.writerId),
		['z-newer-tab', 'a-older-tab']
	);

	const composed = composePendingKitchenJournalForSync([dependentRec, ancestorRec]);
	assert.ok(composed);
	assert.equal(composed.conflicts.length, 0);
	assert.deepEqual(composed.local.meals, [], 'deleted peer meal must not revive');
	assert.equal(composed.local.pantry[0].quantity, 4);
	assert.deepEqual(
		composed.local.shopping.map((item) => item.id),
		['yeast']
	);
});

test('syncPendingKitchenJournal pins reviewedWriters alongside reviewedEtag and halts when sibling slots change', async () => {
	const base = createNewUserState();
	const localA = structuredClone(base);
	localA.preferences.maxTime = 20;
	const localB = structuredClone(base);
	localB.preferences.allergies = 'sesame';
	const remote = structuredClone(base);
	remote.preferences.maxTime = 50;
	remote.preferences.allergies = 'peanuts';

	const recA = journalRecord('tab-a', base, localA, 100);
	const recB = journalRecord('tab-b', base, localB, 110);
	const pinnedWriters = captureJournalWriterRefs([recA]);
	assert.equal(matchesReviewedJournalWriters([recA], pinnedWriters), true);
	assert.equal(matchesReviewedJournalWriters([recA, recB], pinnedWriters), false);

	let puts = 0;
	const halted = await syncPendingKitchenJournal(
		[recA, recB],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({
				state: structuredClone(remote),
				etag: 'etag-1',
				userId: 'a',
				householdId: 'home'
			}),
			put: async (state) => {
				puts += 1;
				return { state, etag: 'etag-2' };
			}
		},
		'local',
		'etag-1',
		pinnedWriters
	);
	assert.equal(puts, 0);
	assert.equal(halted.saved, false);
	assert.equal(halted.staleEtag, true);
	assert.deepEqual(halted.conflicts.map((item) => item.path).sort(), [
		'kitchen.preferences.allergies',
		'kitchen.preferences.maxTime'
	]);

	const refreshedWriters = captureJournalWriterRefs([recA, recB]);
	const committed = await syncPendingKitchenJournal(
		[recA, recB],
		{
			identity: { userId: 'a', householdId: 'home' },
			get: async () => ({
				state: structuredClone(remote),
				etag: 'etag-1',
				userId: 'a',
				householdId: 'home'
			}),
			put: async (state) => {
				puts += 1;
				return { state: structuredClone(state), etag: 'etag-2' };
			}
		},
		'local',
		'etag-1',
		refreshedWriters
	);
	assert.equal(puts, 1);
	assert.equal(committed.saved, true);
	assert.equal(committed.state.preferences.maxTime, 20);
	assert.equal(committed.state.preferences.allergies, 'sesame');
});

test('property: cross-timestamp partial creations, handoffs, deletions, and competing offline reviews preserve merge invariants across 200 seeds', async () => {
	const template = createInitialState().recipes[0];
	const efforts = ['low', 'medium', 'high'] as const;
	for (let seed = 1; seed <= 200; seed += 1) {
		const rng = createSeededRng(seed * 4_999 + 31);
		const s0 = createMealShoppingSeedState(rng);
		if (rng() < 0.7) delete s0.preferences.ratings;
		else s0.preferences.ratings = { [s0.recipes[0].id]: 1 + Math.floor(rng() * 5) };
		if (rng() < 0.7) delete s0.preferences.reasoning;
		else s0.preferences.reasoning = { effort: pick(efforts, rng), enabled: rng() < 0.5 };

		const createdRecipeId = `offline-rec-${seed}`;
		const createdPantryId = `offline-pan-${seed}`;
		const createdMealId = `offline-meal-${seed}`;

		// Step 1 (creator): creates offline recipe, pantry item, optional ratings/reasoning, and/or meal.
		const handoff = structuredClone(s0);
		handoff.recipes.push({
			...structuredClone(template),
			id: createdRecipeId,
			title: `Offline Dish ${seed}`,
			time: 15 + Math.floor(rng() * 30),
			servings: 2,
			nutrition: { ...structuredClone(template.nutrition), calories: 300, protein: 12 }
		});
		handoff.pantry.push({
			id: createdPantryId,
			name: `Item ${seed}`,
			quantity: 4,
			unit: 'cup',
			category: 'Pantry'
		});
		handoff.preferences.ratings = {
			...(handoff.preferences.ratings ?? {}),
			[createdRecipeId]: 4
		};
		handoff.preferences.reasoning = {
			...(handoff.preferences.reasoning ?? {}),
			effort: pick(efforts, rng)
		};
		if (rng() < 0.6) {
			handoff.meals.push({
				id: createdMealId,
				date: pick(PROPERTY_DATES, rng),
				slot: pick(PROPERTY_SLOTS, rng),
				recipeId: s0.recipes[0].id,
				servings: 2
			});
		}

		const mode = seed % 4;
		const tab1Final = structuredClone(handoff);
		const tab2Final = structuredClone(handoff);

		if (mode === 0) {
			// Disjoint partial-handoff edits across recipe, nutrition, pantry, ratings, and reasoning; plus peer meal delete.
			const r1 = tab1Final.recipes.find((r) => r.id === createdRecipeId)!;
			r1.time += 10;
			r1.nutrition.calories += 50;
			tab1Final.pantry.find((p) => p.id === createdPantryId)!.unit = 'jar';
			tab1Final.preferences.ratings![createdRecipeId] = 5;

			const r2 = tab2Final.recipes.find((r) => r.id === createdRecipeId)!;
			r2.servings = 4;
			r2.nutrition.protein += 6;
			tab2Final.pantry.find((p) => p.id === createdPantryId)!.category = 'Fresh';
			tab2Final.preferences.ratings![s0.recipes[1].id] = 3;
			tab2Final.preferences.reasoning = {
				...tab2Final.preferences.reasoning,
				budgetTokens: 1024 * (1 + Math.floor(rng() * 4))
			};
			tab2Final.meals = tab2Final.meals.filter((m) => m.id !== createdMealId);
		} else if (mode === 1) {
			// Unedited deletion of offline creations in Tab 2 settles with zero conflicts on deleted entities.
			tab2Final.recipes = tab2Final.recipes.filter((r) => r.id !== createdRecipeId);
			tab2Final.pantry = tab2Final.pantry.filter((p) => p.id !== createdPantryId);
			if (!s0.preferences.ratings) delete tab2Final.preferences.ratings;
			else tab2Final.preferences.ratings = structuredClone(s0.preferences.ratings);
			if (!s0.preferences.reasoning) delete tab2Final.preferences.reasoning;
			else tab2Final.preferences.reasoning = structuredClone(s0.preferences.reasoning);
			tab2Final.meals = tab2Final.meals.filter((m) => m.id !== createdMealId);
		} else if (mode === 2) {
			// Competing edit vs delete on offline creation.
			tab1Final.recipes.find((r) => r.id === createdRecipeId)!.title = `Edited ${seed}`;
			tab2Final.recipes = tab2Final.recipes.filter((r) => r.id !== createdRecipeId);
		} else {
			// Offline-only competing field edits on newly created items.
			tab1Final.recipes.find((r) => r.id === createdRecipeId)!.servings = 6;
			tab2Final.recipes.find((r) => r.id === createdRecipeId)!.servings = 8;
		}

		// Randomize distinct or inverted createdAt timestamps to exercise cross-timestamp causal edges.
		const recCreator = journalRecord('writer-creator', s0, tab1Final, 200 + Math.floor(rng() * 40));
		recCreator.pending.createdAt = rng() < 0.5 ? 100 : 220;
		const recDependent = journalRecord(
			'writer-dependent',
			handoff,
			tab2Final,
			250 + Math.floor(rng() * 40)
		);
		recDependent.pending.createdAt = rng() < 0.5 ? 90 : 260;

		const pair = rng() < 0.5 ? [recCreator, recDependent] : [recDependent, recCreator];
		const remote = mutateMealsAndShoppingStep(s0, s0, rng, false);

		for (const prefer of [undefined, 'local', 'remote'] as const) {
			const merged = mergePendingKitchenJournal(pair, remote, prefer);
			assert.equal(isKitchenState(merged.state), true, `seed ${seed} (${prefer}) invalid state`);
			assertNoOrphanedMeals(merged.state);
			for (const conflict of merged.conflicts) {
				assert.equal(
					conflict.local === undefined && conflict.remote === undefined,
					false,
					`seed ${seed} (${prefer}): ${conflict.path} produced Removed vs Removed`
				);
			}
			if (mode === 0) {
				// Offline creations must never surface false conflicts against untouched server state.
				assert.equal(
					merged.conflicts.some(
						(c) =>
							c.path.includes(createdRecipeId) ||
							c.path.includes(createdPantryId) ||
							c.path.startsWith('kitchen.preferences.ratings') ||
							c.path.startsWith('kitchen.preferences.reasoning')
					),
					false,
					`seed ${seed}: unexpected offline creation conflict`
				);
				assert.equal(
					merged.state.meals.some((m) => m.id === createdMealId),
					false,
					`seed ${seed}: deleted peer meal revived`
				);
			}
			if (mode === 1) {
				assert.equal(
					merged.state.recipes.some((r) => r.id === createdRecipeId),
					false
				);
				assert.equal(
					merged.state.pantry.some((p) => p.id === createdPantryId),
					false
				);
				if (!s0.preferences.ratings && !remote.preferences.ratings) {
					assert.equal('ratings' in merged.state.preferences, false);
				}
				if (!s0.preferences.reasoning && !remote.preferences.reasoning) {
					assert.equal('reasoning' in merged.state.preferences, false);
				}
			}
		}
	}
});

test('mergeKitchenStates retains checked range:* purchases, suppresses overlapping week:* scopes, and synthesizes uncovered non-overlapping week:* scopes', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const soup: Recipe = {
		...createInitialState().recipes[0],
		id: 'lentil-soup',
		title: 'Lentil Soup',
		servings: 2,
		ingredients: [{ name: 'red lentils', quantity: 1, unit: 'cup' }],
		saved: true
	};
	const base = shopMealPlanScope(
		{
			...createNewUserState(),
			recipes: [soup],
			pantry: [],
			meals: [
				{ id: 'tue-soup', date: '2026-10-20', slot: 'Dinner', recipeId: soup.id, servings: 2 }
			],
			shopping: []
		},
		'range:2026-10-20..2026-10-25',
		now
	).state;
	assert.equal(base.shopping.length, 1);
	assert.equal(base.shopping[0].sourceKey, 'range:2026-10-20..2026-10-25');
	assert.equal(base.shopping[0].quantity, 1);

	// Local branch checks off the 1 cup purchase; remote branch schedules:
	// - a meal inside the range (2026-10-23),
	// - a meal on uncovered Monday 2026-10-19 whose week overlaps range:2026-10-20..2026-10-25 (must NOT synthesize week:2026-10-19),
	// - and a meal in a future non-overlapping week (2026-10-26, which MUST synthesize week:2026-10-26).
	const local: AppState = {
		...structuredClone(base),
		shopping: base.shopping.map((item) => ({ ...item, checked: true }))
	};
	let remote = upsertMeal(
		structuredClone(base),
		{ id: 'fri-soup', date: '2026-10-23', slot: 'Dinner', recipeId: soup.id, servings: 4 },
		now
	);
	remote = upsertMeal(
		remote,
		{ id: 'mon-overlap', date: '2026-10-19', slot: 'Dinner', recipeId: soup.id, servings: 2 },
		now
	);
	remote = upsertMeal(
		remote,
		{ id: 'mon-next', date: '2026-10-26', slot: 'Dinner', recipeId: soup.id, servings: 2 },
		now
	);

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(
		merged.state.shopping.some((item) => item.sourceKey === 'week:2026-10-19'),
		false
	);
	const nextWeekRow = merged.state.shopping.find(
		(item) => item.sourceKey === 'week:2026-10-26' && !item.checked
	);
	assert.equal(nextWeekRow?.quantity, 1);
	const checkedRow = merged.state.shopping.find(
		(item) => item.sourceKey === 'range:2026-10-20..2026-10-25' && item.checked
	);
	const shortageRow = merged.state.shopping.find(
		(item) => item.sourceKey === 'range:2026-10-20..2026-10-25' && !item.checked
	);
	assert.equal(checkedRow?.quantity, 1);
	assert.equal(shortageRow?.quantity, 2);
});

test('mergeKitchenStatesForSync ignores prior-month checked-only range:* rows when populating week:<monday> deficits and shares pantry stock across disjoint active ranges', () => {
	const now = new Date('2026-12-07T12:00:00Z');
	const soup: Recipe = {
		...createInitialState().recipes[0],
		id: 'winter-broth-soup',
		title: 'Winter Broth Soup',
		servings: 2,
		ingredients: [
			{ name: 'garlic', quantity: 4, unit: 'clove' },
			{ name: 'broth', quantity: 2, unit: 'cup' }
		],
		saved: true
	};

	// 1. Retaining a checked range:* row from a prior month no longer blocks mergeKitchenStatesForSync from populating week:<monday>
	const baseWithHistory: AppState = {
		...createNewUserState(),
		recipes: [soup],
		pantry: [],
		meals: [],
		shopping: [
			{
				id: 'nov-checked-range',
				name: 'olive oil',
				quantity: 1,
				unit: 'bottle',
				checked: true,
				sourceKey: 'range:2026-11-02..2026-11-06'
			}
		]
	};
	const localWithMeal: AppState = {
		...structuredClone(baseWithHistory),
		meals: [{ id: 'm-fri', date: '2026-12-11', slot: 'Dinner', recipeId: soup.id, servings: 2 }]
	};
	const remoteWithPantry: AppState = {
		...structuredClone(baseWithHistory),
		pantry: [{ id: 'p-broth', name: 'broth', quantity: 2, unit: 'cup', category: 'Pantry' }]
	};

	const synced = mergeKitchenStatesForSync(
		baseWithHistory,
		localWithMeal,
		remoteWithPantry,
		undefined,
		now
	);
	assert.equal(synced.conflicts.length, 0);
	assert.equal(
		synced.state.shopping.find(
			(item) => item.sourceKey === 'week:2026-12-07' && item.name === 'garlic' && !item.checked
		)?.quantity,
		4
	);
	assert.equal(
		synced.state.shopping.some((item) => item.name === 'broth' && !item.checked),
		false
	);
	assert.equal(
		synced.state.shopping.some((item) => item.id === 'nov-checked-range' && item.checked),
		true
	);
	assert.notEqual(validateKitchenState(synced.state), null);

	// 2. Two disjoint active range:* scopes share 2 cups of pantry broth once chronologically during sync
	const brothOnlySoup: Recipe = {
		...soup,
		id: 'broth-only',
		ingredients: [
			{ name: 'broth', quantity: 2, unit: 'cup' },
			{ name: 'carrot', quantity: 2, unit: 'each' }
		]
	};
	const baseSplit: AppState = {
		...createNewUserState(),
		recipes: [brothOnlySoup],
		pantry: [{ id: 'p-broth', name: 'broth', quantity: 2, unit: 'cup', category: 'Pantry' }],
		meals: [
			{ id: 'm-tue', date: '2026-12-08', slot: 'Dinner', recipeId: brothOnlySoup.id, servings: 2 }
		],
		shopping: []
	};
	let localEarly: AppState = {
		...structuredClone(baseSplit),
		pantry: [
			...structuredClone(baseSplit.pantry),
			{ id: 'p-salt', name: 'salt', quantity: 1, unit: 'tsp', category: 'Spices' }
		]
	};
	localEarly = shopMealPlanScope(localEarly, 'range:2026-12-07..2026-12-09', now).state;
	let remoteLate: AppState = {
		...structuredClone(baseSplit),
		meals: [
			...structuredClone(baseSplit.meals),
			{ id: 'm-fri', date: '2026-12-11', slot: 'Dinner', recipeId: brothOnlySoup.id, servings: 2 }
		]
	};
	remoteLate = shopMealPlanScope(remoteLate, 'range:2026-12-10..2026-12-13', now).state;
	assert.equal(
		localEarly.shopping.some((item) => item.name === 'broth'),
		false
	);
	assert.equal(
		remoteLate.shopping.some((item) => item.name === 'broth'),
		false
	);

	const mergedSplit = mergeKitchenStatesForSync(baseSplit, localEarly, remoteLate, undefined, now);
	const brothRows = mergedSplit.state.shopping.filter(
		(item) => item.name === 'broth' && !item.checked
	);
	assert.equal(brothRows.length, 1);
	assert.equal(brothRows[0].quantity, 2);
	assert.equal(brothRows[0].sourceKey, 'range:2026-12-10..2026-12-13');
	assert.notEqual(validateKitchenState(mergedSplit.state), null);
});

test('note-only meals merge without orphanedMeal conflicts and retire synced pending journals cleanly', async () => {
	const base: AppState = {
		...createNewUserState(),
		recipes: [structuredClone(createInitialState().recipes[0]!)],
		meals: [],
		shopping: []
	};

	const local: AppState = {
		...structuredClone(base),
		meals: [
			{
				id: 'note-thu',
				date: '2026-12-10',
				slot: 'Dinner',
				note: 'Thai takeout'
			}
		]
	};
	const remote: AppState = {
		...structuredClone(base),
		recipes: [],
		meals: [
			{
				id: 'note-fri',
				date: '2026-12-11',
				slot: 'Lunch',
				note: 'Team lunch downtown'
			}
		]
	};

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.meals.length, 2);
	for (const meal of merged.state.meals) {
		assert.equal('recipeId' in meal, false);
		assert.equal('servings' in meal, false);
	}
	assert.equal(isStrictlyNormalizedKitchenState(merged.state), true);
	assert.ok(validateKitchenState(merged.state));

	// Verify pending journal merge and client-sync retirement when server echoes normalized note meal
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
	const user = {
		id: 'u-note',
		householdId: 'hh-note',
		name: 'Note Chef',
		email: 'note@example.test'
	};
	const acknowledgedRemote: AppState = {
		...structuredClone(base),
		meals: [{ id: 'sync-note-1', date: '2026-12-12', slot: 'Dinner', note: 'Dinner at Sam’s' }]
	};
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		writerId: 'tab-note',
		writeId: 'write-note-1',
		base: structuredClone(base),
		local: structuredClone(acknowledgedRemote),
		etag: 'v1',
		createdAt: 1,
		updatedAt: 2
	});

	const journalBeforeAck = readPendingJournal(storage, user).records;
	assert.equal(journalBeforeAck.length, 1);
	const mergedFromJournal = mergePendingKitchenJournal(journalBeforeAck, acknowledgedRemote);
	assert.equal(mergedFromJournal.conflicts.length, 0);
	assert.equal(jsonEqual(mergedFromJournal.state, acknowledgedRemote), true);

	let currentState = createNewUserState();
	let latestPending = true;
	let puts = 0;
	const sync = createKitchenSync({
		storage,
		sessionStorage: null,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = next;
		},
		onStatus: (status) => {
			latestPending = status.pending;
		},
		transport: () => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: structuredClone(acknowledgedRemote),
				etag: 'v2',
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (state) => {
				puts += 1;
				return { state: structuredClone(state), etag: 'v3' };
			}
		})
	});

	sync.initialize(user, structuredClone(acknowledgedRemote), 'v2');
	assert.equal(readPendingJournal(storage, user).records.length, 0);
	assert.equal(latestPending, false);
	await sync.sync();
	assert.equal(puts, 0);
	assert.deepEqual(currentState.meals, [
		{
			id: 'sync-note-1',
			date: '2026-12-12',
			slot: 'Dinner',
			note: 'Dinner at Sam’s'
		}
	]);
	sync.releaseLease();
});

test('offline sync merges concurrent Recipe.tags and Preferences.pinnedTags via three-way set deltas and supports batch tag mergeKitchenUndo', async () => {
	const { mergeKitchenUndo } = await import('../src/lib/client-workflows.ts');
	const starter = createInitialState();
	const base = createNewUserState();
	base.recipes = [
		{
			...structuredClone(starter.recipes[0]!),
			id: 'shared-dish',
			saved: true,
			sampleSaved: false,
			tags: ['dinner', 'quick', 'summer']
		},
		{
			...structuredClone(starter.recipes[1]!),
			id: 'second-dish',
			saved: true,
			sampleSaved: false,
			tags: ['comfort']
		}
	];
	base.preferences.pinnedTags = ['dinner', 'quick'];

	// Local removes 'quick' and adds 'weeknight' on shared-dish; pins 'weeknight' and unpins 'quick'
	const local = structuredClone(base);
	local.recipes[0]!.tags = ['dinner', 'summer', 'weeknight'];
	local.preferences.pinnedTags = ['dinner', 'weeknight'];

	// Remote concurrently removes 'summer' and adds 'vegetarian' on shared-dish; pins 'vegetarian'
	const remote = structuredClone(base);
	remote.recipes[0]!.tags = ['dinner', 'quick', 'vegetarian'];
	remote.preferences.pinnedTags = ['dinner', 'quick', 'vegetarian'];

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	assert.deepEqual(merged.state.recipes[0]!.tags, ['dinner', 'vegetarian', 'weeknight']);
	assert.deepEqual(merged.state.preferences.pinnedTags, ['dinner', 'vegetarian', 'weeknight']);
	assert.equal(isStrictlyNormalizedKitchenState(merged.state), true);

	// When both local and remote unpin all tags, pinnedTags is omitted (undefined) so jsonEqual holds
	const unpinLocal = structuredClone(base);
	delete unpinLocal.preferences.pinnedTags;
	const unpinRemote = structuredClone(base);
	delete unpinRemote.preferences.pinnedTags;
	const unpinMerged = mergeKitchenStates(base, unpinLocal, unpinRemote);
	assert.equal(unpinMerged.state.preferences.pinnedTags, undefined);
	assert.equal('pinnedTags' in unpinMerged.state.preferences, false);
	assert.equal(jsonEqual(unpinMerged.state, unpinRemote), true);

	// Batch tag undo via mergeKitchenUndo reverts batch tag changes while preserving disjoint edits on untouched entities
	const beforeBatch = structuredClone(base);
	beforeBatch.recipes.push({
		...structuredClone(starter.recipes[2]!),
		id: 'untouched-dish',
		saved: true,
		sampleSaved: false,
		tags: ['brunch']
	});
	const afterBatch = structuredClone(beforeBatch);
	afterBatch.recipes[0]!.tags = ['dinner', 'quick', 'summer', 'batch-prep'];
	afterBatch.recipes[1]!.tags = ['comfort', 'batch-prep'];

	const withDisjointEdit = structuredClone(afterBatch);
	withDisjointEdit.recipes[2]!.rating = 5;
	withDisjointEdit.recipes[2]!.tags = ['brunch', 'weekend'];
	withDisjointEdit.preferences.pinnedTags = ['dinner', 'quick', 'batch-prep'];

	const undone = mergeKitchenUndo(afterBatch, beforeBatch, withDisjointEdit);
	assert.ok(undone);
	assert.deepEqual(undone.recipes[0]!.tags, ['dinner', 'quick', 'summer']);
	assert.deepEqual(undone.recipes[1]!.tags, ['comfort']);
	assert.deepEqual(undone.recipes[2]!.tags, ['brunch', 'weekend']);
	assert.equal(undone.recipes[2]!.rating, 5);
	assert.deepEqual(undone.preferences.pinnedTags, ['dinner', 'quick', 'batch-prep']);

	// Subsequent edits to a touched recipe block mergeKitchenUndo rather than clobbering
	const withTouchedConflict = structuredClone(afterBatch);
	withTouchedConflict.recipes[0]!.tags = ['dinner', 'quick', 'summer', 'batch-prep', 'spicy'];
	assert.equal(mergeKitchenUndo(afterBatch, beforeBatch, withTouchedConflict), null);
});

test('ShoppingItem.note normalizes trimmed notes up to 200 chars, omits empty keys on legacy rows, and merges cleanly across 3-way sync', () => {
	const base = createNewUserState();
	base.shopping = [
		{
			id: 'legacy-milk',
			name: 'milk',
			quantity: 1,
			unit: 'L',
			checked: false,
			sourceKey: 'week:2026-12-07'
		},
		{
			id: 'legacy-butter',
			name: 'butter',
			quantity: 2,
			unit: 'tbsp',
			checked: false,
			sourceKey: 'week:2026-12-07'
		}
	];

	// 1. validateKitchenState trims valid notes, omits blank notes, and rejects notes > 200 chars
	const rawCandidate = structuredClone(base);
	rawCandidate.shopping[0] = { ...rawCandidate.shopping[0], note: '   ' };
	rawCandidate.shopping[1] = { ...rawCandidate.shopping[1], note: '  Costco Kirkland unsalted  ' };
	const validated = validateKitchenState(rawCandidate);
	assert.ok(validated);
	assert.equal('note' in validated.shopping[0], false);
	assert.equal(validated.shopping[1].note, 'Costco Kirkland unsalted');
	assert.equal(isStrictlyNormalizedKitchenState(validated), true);

	// Fast strict check rejects untrimmed, empty-string, >200-char notes, and extra keys
	const untrimmedState = structuredClone(validated);
	untrimmedState.shopping[1].note = ' padded ';
	assert.equal(isStrictlyNormalizedKitchenState(untrimmedState), false);

	const emptyNoteKeyState = structuredClone(validated);
	emptyNoteKeyState.shopping[0] = { ...emptyNoteKeyState.shopping[0], note: '' };
	assert.equal(isStrictlyNormalizedKitchenState(emptyNoteKeyState), false);

	const overlongNoteState = structuredClone(validated);
	overlongNoteState.shopping[1].note = 'x'.repeat(201);
	assert.equal(isStrictlyNormalizedKitchenState(overlongNoteState), false);
	assert.equal(validateKitchenState(overlongNoteState), null);

	// 2. Guest storage sanitizeKitchenState trims up to 200 chars and omits blank note keys
	const guestSanitized = sanitizeKitchenState({
		...structuredClone(base),
		shopping: [
			{ ...base.shopping[0], note: '   \n\t  ' },
			{ ...base.shopping[1], note: `  ${'a'.repeat(220)}  ` }
		]
	});
	assert.ok(guestSanitized);
	assert.equal('note' in guestSanitized.shopping[0], false);
	assert.equal(guestSanitized.shopping[1].note, 'a'.repeat(200));
	assert.equal(isStrictlyNormalizedKitchenState(guestSanitized), true);

	// 3. Omitting empty note keys preserves jsonEqual(merged.state, remoteState) on legacy rows
	const localBlankNormalized = validateKitchenState({
		...structuredClone(base),
		shopping: base.shopping.map((item) => ({ ...item, note: '   ' }))
	})!;
	const remoteLegacy = structuredClone(base);
	remoteLegacy.shopping[0].quantity = 2;
	const legacyMerged = mergeKitchenStates(base, localBlankNormalized, remoteLegacy);
	assert.equal(legacyMerged.conflicts.length, 0);
	assert.equal(jsonEqual(legacyMerged.state, remoteLegacy), true);
	assert.equal('note' in legacyMerged.state.shopping[0], false);

	// 4. Disjoint 3-way merge: local adds shopper note while remote rescales uncustomized quantity
	const localWithNote = structuredClone(base);
	localWithNote.shopping[1].note = 'aisle 4 coupon';
	const remoteRescaled = structuredClone(base);
	remoteRescaled.shopping[1].quantity = 4;
	const disjointMerged = mergeKitchenStates(base, localWithNote, remoteRescaled);
	assert.equal(disjointMerged.conflicts.length, 0);
	assert.equal(disjointMerged.state.shopping[1].note, 'aisle 4 coupon');
	assert.equal(disjointMerged.state.shopping[1].quantity, 4);

	// Clearing a shopper note propagates cleanly across 3-way sync and omits the empty key
	const clearedBase = structuredClone(disjointMerged.state);
	const clearedLocal = structuredClone(clearedBase);
	delete clearedLocal.shopping[1].note;
	const clearedRemote = structuredClone(clearedBase);
	clearedRemote.shopping[0].checked = true;
	const afterClearMerge = mergeKitchenStates(clearedBase, clearedLocal, clearedRemote);
	assert.equal(afterClearMerge.conflicts.length, 0);
	assert.equal('note' in afterClearMerge.state.shopping[1], false);
	assert.equal(afterClearMerge.state.shopping[0].checked, true);
});

test('mergeKitchenStates and composePendingKitchenJournalForSync reconcile signed per-lot pantryDeductions deltas on reopen, reopen-and-recook, and note conversion with concurrent pantry increases', () => {
	const t0 = new Date('2026-12-05T18:00:00.000Z');
	const t1 = new Date('2026-12-05T19:00:00.000Z');
	const initial = createNewUserState();
	const pasta = {
		...createInitialState().recipes[0]!,
		id: 'r-pasta',
		title: 'Rigatoni Pomodoro',
		servings: 2,
		ingredients: [{ name: 'rigatoni', quantity: 500, unit: 'g' }],
		saved: true
	};
	initial.recipes = [pasta];
	initial.pantry = [
		{
			id: 'lot-rigatoni',
			name: 'rigatoni',
			quantity: 1_000,
			unit: 'g',
			category: 'Grains',
			location: 'Pantry shelf'
		}
	];
	initial.meals = [
		{ id: 'm-pasta', date: '2026-12-05', slot: 'Dinner', recipeId: pasta.id, servings: 2 }
	];

	// Base state: meal was already cooked at 2 servings (500 g deducted -> 500 g remaining)
	const base = completeMeal(initial, 'm-pasta', { deductPantry: true, leftoverServings: 0 }, t0);
	assert.equal(base.pantry[0]?.quantity, 500);
	assert.equal(base.meals[0]?.pantryDeductions?.[0]?.location, 'Pantry shelf');

	// Reopen after the source lot was cleared: sync deltas carry the saved location into the restored lot.
	const clearedBase = { ...base, pantry: [] };
	const reopenedAfterClear = reopenMeal(clearedBase, 'm-pasta', t1);
	assert.equal(reopenedAfterClear.pantry[0]?.location, 'Pantry shelf');
	const mergedAfterClear = mergeKitchenStates(clearedBase, reopenedAfterClear, clearedBase);
	assert.equal(mergedAfterClear.conflicts.length, 0);
	assert.equal(mergedAfterClear.state.pantry[0]?.location, 'Pantry shelf');

	// Remote branch: partner buys +400 g more rigatoni (500 -> 900 g)
	const remoteIncreased = structuredClone(base);
	remoteIncreased.pantry[0]!.quantity = 900;
	remoteIncreased.pantry[0]!.restockQuantity = 1_000;

	// 1. Local reopen + upscale recook (2 -> 4 servings = 1,000 g? Let's test 3 servings = 750 g so delta = +250 g -> 900 - 250 = 650 g)
	const reopenedLocal = reopenMeal(base, 'm-pasta', t1);
	assert.equal(reopenedLocal.pantry[0]?.quantity, 1_000);
	const upscaledLocal = completeMeal(
		upsertMeal(reopenedLocal, { ...reopenedLocal.meals[0]!, servings: 3 }, t1),
		'm-pasta',
		{ deductPantry: true, leftoverServings: 1 },
		t1
	);
	assert.equal(upscaledLocal.pantry[0]?.quantity, 250);

	const mergedUpscale = mergeKitchenStates(base, upscaledLocal, remoteIncreased);
	assert.equal(mergedUpscale.conflicts.length, 0);
	assert.equal(mergedUpscale.state.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 650);
	assert.deepEqual(mergedUpscale.state.meals.find((m) => m.id === 'm-pasta')?.pantryDeductions, [
		{
			pantryId: 'lot-rigatoni',
			name: 'rigatoni',
			quantity: 750,
			unit: 'g',
			category: 'Grains',
			location: 'Pantry shelf'
		}
	]);

	// 2. Local reopen + downscale recook (2 -> 1 serving = 250 g, delta = -250 g -> 900 + 250 = 1,150 g)
	const downscaledLocal = completeMeal(
		upsertMeal(reopenedLocal, { ...reopenedLocal.meals[0]!, servings: 1 }, t1),
		'm-pasta',
		{ deductPantry: true, leftoverServings: 0 },
		t1
	);
	assert.equal(downscaledLocal.pantry[0]?.quantity, 750);

	const mergedDownscale = mergeKitchenStates(base, downscaledLocal, remoteIncreased);
	assert.equal(mergedDownscale.conflicts.length, 0);
	assert.equal(mergedDownscale.state.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 1_150);
	assert.deepEqual(mergedDownscale.state.meals.find((m) => m.id === 'm-pasta')?.pantryDeductions, [
		{
			pantryId: 'lot-rigatoni',
			name: 'rigatoni',
			quantity: 250,
			unit: 'g',
			category: 'Grains',
			location: 'Pantry shelf'
		}
	]);

	// 3. Local reopen + same-servings recook (2 -> 2 servings = 500 g, delta = 0 -> 900 g)
	const sameServingsLocal = completeMeal(
		reopenedLocal,
		'm-pasta',
		{ deductPantry: true, leftoverServings: 1 },
		t1
	);
	const mergedSame = mergeKitchenStates(base, sameServingsLocal, remoteIncreased);
	assert.equal(mergedSame.conflicts.length, 0);
	assert.equal(mergedSame.state.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 900);

	// 4. Local reopen-only (delta = -500 g -> 900 + 500 = 1,400 g) and local note conversion
	const mergedReopenOnly = mergeKitchenStates(base, reopenedLocal, remoteIncreased);
	assert.equal(mergedReopenOnly.conflicts.length, 0);
	assert.equal(mergedReopenOnly.state.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 1_400);
	assert.equal(mergedReopenOnly.state.meals[0]?.completedAt, undefined);

	const noteConvertedLocal = upsertMeal(
		base,
		{ id: 'm-pasta', date: '2026-12-05', slot: 'Dinner', note: 'Ordered pizza' },
		t1
	);
	const mergedNoteConversion = mergeKitchenStates(base, noteConvertedLocal, remoteIncreased);
	assert.equal(mergedNoteConversion.conflicts.length, 0);
	assert.equal(
		mergedNoteConversion.state.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity,
		1_400
	);
	assert.equal(mergedNoteConversion.state.meals[0]?.recipeId, undefined);

	// 5. Multi-tab pending journal composition: Tab A reopens & upscales, Tab B tops up pantry
	const composed = composePendingKitchenJournalForSync([
		journalRecord('tab-a', base, upscaledLocal, 100),
		journalRecord('tab-b', base, remoteIncreased, 200)
	]);
	assert.ok(composed);
	assert.equal(composed.conflicts.length, 0);
	assert.equal(composed.local.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 650);
});

test('mergeKitchenStates restores positive meal deduction deltas by pantryId after inline lot renames without double-deducting, while keeping name check on negative reopen deltas', () => {
	const template = createInitialState().recipes[0];
	const recipe = {
		...structuredClone(template),
		id: 'r-pancake',
		title: 'Pancakes',
		servings: 2,
		ingredients: [{ name: 'milk', quantity: 2, unit: 'cup' }],
		saved: true
	};

	const base = createNewUserState();
	base.recipes = [recipe];
	base.pantry = [
		{ id: 'lot-milk', name: 'Milk', quantity: 5, unit: 'cup', category: 'Dairy & eggs' }
	];
	base.meals = [
		{ id: 'm-breakfast', date: '2026-12-06', slot: 'Breakfast', recipeId: 'r-pancake', servings: 2 }
	];

	// Local cooks the meal (-2 cups -> 3 cups) and renames the lot inline to "Whole milk".
	const localCookedAndRenamed = structuredClone(base);
	localCookedAndRenamed.pantry[0] = {
		...localCookedAndRenamed.pantry[0],
		name: 'Whole milk',
		quantity: 3
	};
	localCookedAndRenamed.meals[0] = {
		...localCookedAndRenamed.meals[0],
		completedAt: '2026-12-06T08:30:00.000Z',
		pantryDeductions: [{ pantryId: 'lot-milk', name: 'Milk', quantity: 2, unit: 'cup' }]
	};

	// Remote makes an unrelated pantry addition.
	const remote = structuredClone(base);
	remote.pantry.push({
		id: 'lot-butter',
		name: 'Butter',
		quantity: 1,
		unit: 'stick',
		category: 'Dairy & eggs'
	});

	const mergedCook = mergeKitchenStates(base, localCookedAndRenamed, remote, 'local');
	assert.equal(mergedCook.conflicts.length, 0);
	const mergedMilk = mergedCook.state.pantry.find((p) => p.id === 'lot-milk');
	assert.equal(mergedMilk?.name, 'Whole milk');
	assert.equal(mergedMilk?.quantity, 3);

	// Negative reopen delta still checks target.name so reopening after a lot was repurposed to another ingredient does not corrupt the repurposed lot's quantity.
	const cookedBase = structuredClone(base);
	cookedBase.pantry[0].quantity = 3;
	cookedBase.meals[0] = {
		...cookedBase.meals[0],
		completedAt: '2026-12-06T08:30:00.000Z',
		pantryDeductions: [{ pantryId: 'lot-milk', name: 'Milk', quantity: 2, unit: 'cup' }]
	};

	const localReopenedRenamed = structuredClone(cookedBase);
	localReopenedRenamed.pantry[0] = {
		...localReopenedRenamed.pantry[0],
		name: 'Orange juice',
		quantity: 3
	};
	delete localReopenedRenamed.meals[0].completedAt;
	delete localReopenedRenamed.meals[0].pantryDeductions;

	const remoteUnchanged = structuredClone(cookedBase);
	remoteUnchanged.pantry.push({
		id: 'lot-jam',
		name: 'Jam',
		quantity: 1,
		unit: 'jar',
		category: 'Pantry'
	});

	const mergedReopen = mergeKitchenStates(
		cookedBase,
		localReopenedRenamed,
		remoteUnchanged,
		'local'
	);
	assert.equal(mergedReopen.state.pantry.find((p) => p.id === 'lot-milk')?.name, 'Orange juice');
	assert.equal(mergedReopen.state.pantry.find((p) => p.id === 'lot-milk')?.quantity, 3);
});

test('mergeKitchenStates aligns stepSections across step edits, preserves independent section merges when steps match, and keeps 250-recipe sync valid', () => {
	const base = createNewUserState();
	const recipeBase: Recipe = {
		...structuredClone(createInitialState().recipes[0]),
		id: 'sync-sectioned-recipe',
		saved: true,
		prepTime: 20,
		cookTime: 40,
		time: 60,
		steps: ['Mix ricotta and herbs.', 'Bake until golden.'],
		stepSections: ['Filling', 'Bake']
	};
	base.recipes = [recipeBase];

	// 1. Local inserts Step 1 above Filling and shortens sub-times while remote updates second section
	const localInsert = structuredClone(base);
	localInsert.recipes[0].prepTime = 10;
	localInsert.recipes[0].cookTime = 15;
	localInsert.recipes[0].time = 25;
	localInsert.recipes[0].steps = [
		'Preheat oven to 375°F.',
		'Mix ricotta and herbs.',
		'Bake until golden.'
	];
	localInsert.recipes[0].stepSections = ['', 'Filling', 'Bake'];

	const remoteRenameSection = structuredClone(base);
	remoteRenameSection.recipes[0].stepSections = ['Filling', 'Finish'];

	const mergedAligned = mergeKitchenStates(base, localInsert, remoteRenameSection);
	assert.equal(mergedAligned.conflicts.length, 0);
	assert.equal(mergedAligned.state.recipes[0].prepTime, 10);
	assert.equal(mergedAligned.state.recipes[0].cookTime, 15);
	assert.equal(mergedAligned.state.recipes[0].time, 25);
	assert.deepEqual(mergedAligned.state.recipes[0].stepSections, ['', 'Filling', 'Finish']);
	assert.ok(validateKitchenState(mergedAligned.state));

	// 2. Independent section edits on different step indices merge cleanly when steps match
	const localSec0 = structuredClone(base);
	localSec0.recipes[0].stepSections = ['Cheese Filling', 'Bake'];
	const remoteSec1 = structuredClone(base);
	remoteSec1.recipes[0].stepSections = ['Filling', 'Broil'];

	const mergedIndependent = mergeKitchenStates(base, localSec0, remoteSec1);
	assert.equal(mergedIndependent.conflicts.length, 0);
	assert.deepEqual(mergedIndependent.state.recipes[0].stepSections, ['Cheese Filling', 'Broil']);
	assert.ok(validateKitchenState(mergedIndependent.state));

	// 3. Competing edits to the same step section surface a stepSections conflict
	const remoteSameSlot = structuredClone(base);
	remoteSameSlot.recipes[0].stepSections = ['Herb Ricotta', 'Bake'];
	const mergedConflict = mergeKitchenStates(base, localSec0, remoteSameSlot, 'local');
	assert.deepEqual(
		mergedConflict.conflicts.map((entry) => entry.path),
		['kitchen.recipes[sync-sectioned-recipe].stepSections']
	);
	assert.deepEqual(mergedConflict.state.recipes[0].stepSections, ['Cheese Filling', 'Bake']);
	assert.ok(validateKitchenState(mergedConflict.state));

	// 4. 250-recipe sync with unchanged recipes preserves fast merge budget and schema validity
	const largeBase = createNewUserState();
	largeBase.recipes = Array.from({ length: 250 }, (_, idx) => ({
		...structuredClone(recipeBase),
		id: `bulk-recipe-${idx}`,
		title: `Bulk Recipe ${idx + 1}`
	}));
	const largeLocal = structuredClone(largeBase);
	largeLocal.recipes[0].prepTime = 15;
	largeLocal.recipes[0].cookTime = 25;
	largeLocal.recipes[0].time = 40;
	const largeRemote = structuredClone(largeBase);
	largeRemote.recipes[249].stepSections = ['Prep', 'Roast'];

	const startedAt = performance.now();
	const largeMerged = mergeKitchenStatesForSync(largeBase, largeLocal, largeRemote);
	const elapsedMs = performance.now() - startedAt;
	assert.equal(largeMerged.conflicts.length, 0);
	assert.equal(largeMerged.state.recipes[0].time, 40);
	assert.deepEqual(largeMerged.state.recipes[249].stepSections, ['Prep', 'Roast']);
	assert.ok(elapsedMs < 1_000, `expected 250-recipe merge < 1000ms, took ${elapsedMs}ms`);
	assert.ok(validateKitchenState(largeMerged.state));
});

test('mergeKitchenStates cleanly merges concurrent household menu additions from an undefined base', () => {
	const base = createNewUserState();
	assert.equal(base.menus, undefined);

	const local = structuredClone(base);
	local.menus = [
		{
			id: 'menu-local',
			name: 'Weeknight Favorites',
			days: 2,
			items: [{ dayOffset: 0, slot: 'Dinner', note: 'Pasta night' }]
		}
	];

	const remote = structuredClone(base);
	remote.menus = [
		{
			id: 'menu-remote',
			name: 'Quick Mediterranean',
			days: 3,
			items: [{ dayOffset: 1, slot: 'Lunch', note: 'Greek salad' }]
		}
	];

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	assert.deepEqual(merged.state.menus?.map((m) => m.id).sort(), ['menu-local', 'menu-remote']);
	assert.ok(validateKitchenState(merged.state));
});

test('mergeKitchenStates preserves pantry minQuantity alongside concurrent quantity updates', () => {
	const base = createNewUserState();
	base.pantry = [
		{
			id: 'oil-1',
			name: 'Olive oil',
			quantity: 500,
			unit: 'ml',
			category: 'Oils & condiments'
		}
	];

	const local = structuredClone(base);
	local.pantry[0]!.minQuantity = 500;

	const remote = structuredClone(base);
	remote.pantry[0]!.quantity = 200;

	const merged = mergeKitchenStates(base, local, remote);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.pantry[0]?.quantity, 200);
	assert.equal(merged.state.pantry[0]?.minQuantity, 500);
	assert.ok(validateKitchenState(merged.state));
});

test('mergeKitchenStates handles optional kitchen.menus deletion, empty omission, and MAX_MENUS capacity conflicts', () => {
	const menuA = {
		id: 'menu-a',
		name: 'Weeknight Favorites',
		days: 2,
		items: [{ dayOffset: 0, slot: 'Dinner', note: 'Pasta night' }]
	};
	const menuB = {
		id: 'menu-b',
		name: 'Sunday Prep',
		days: 3,
		items: [{ dayOffset: 1, slot: 'Lunch', note: 'Grain bowls' }]
	};

	// 1. Deleting the last menu on one branch while adding a new menu on another branch merges cleanly
	const baseOne = createNewUserState();
	baseOne.menus = [menuA];
	const localDeletedLast = createNewUserState();
	const remoteAddedSecond = structuredClone(baseOne);
	remoteAddedSecond.menus = [menuA, menuB];

	const mergedDeleteAndAdd = mergeKitchenStates(baseOne, localDeletedLast, remoteAddedSecond);
	assert.equal(mergedDeleteAndAdd.conflicts.length, 0);
	assert.deepEqual(
		mergedDeleteAndAdd.state.menus?.map((m) => m.id),
		['menu-b']
	);
	assert.ok(appStateSchema.safeParse(mergedDeleteAndAdd.state).success);

	// 2. Deleting two different menus concurrently so zero remain omits `menus` from merged AppState
	const baseTwo = createNewUserState();
	baseTwo.menus = [menuA, menuB];
	const localDeletedA = structuredClone(baseTwo);
	localDeletedA.menus = [menuB];
	const remoteDeletedB = structuredClone(baseTwo);
	remoteDeletedB.menus = [menuA];

	const mergedEmpty = mergeKitchenStates(baseTwo, localDeletedA, remoteDeletedB);
	assert.equal(mergedEmpty.conflicts.length, 0);
	assert.equal(Object.hasOwn(mergedEmpty.state, 'menus'), false);
	assert.equal(mergedEmpty.state.menus, undefined);
	assert.ok(appStateSchema.safeParse(mergedEmpty.state).success);

	// 3. Merging 30 local menus and 25 remote menus surfaces a kitchen.menus conflict and stays schema-valid
	const emptyBase = createNewUserState();
	const makeMenus = (prefix: string, count: number) =>
		Array.from({ length: count }, (_, idx) => ({
			id: `${prefix}-${idx}`,
			name: `${prefix} Menu ${idx + 1}`,
			days: 1,
			items: [{ dayOffset: 0, slot: 'Dinner', note: `Meal ${idx + 1}` }]
		}));
	const localThirty = createNewUserState();
	localThirty.menus = makeMenus('local', 30);
	const remoteTwentyFive = createNewUserState();
	remoteTwentyFive.menus = makeMenus('remote', 25);

	const mergedPreferRemote = mergeKitchenStates(emptyBase, localThirty, remoteTwentyFive, 'remote');
	assert.deepEqual(
		mergedPreferRemote.conflicts.map((entry) => entry.path),
		['kitchen.menus']
	);
	assert.equal(mergedPreferRemote.state.menus?.length, 25);
	assert.ok((mergedPreferRemote.state.menus?.length ?? 0) <= MAX_MENUS);
	assert.ok(appStateSchema.safeParse(mergedPreferRemote.state).success);

	const mergedPreferLocal = mergeKitchenStates(emptyBase, localThirty, remoteTwentyFive, 'local');
	assert.deepEqual(
		mergedPreferLocal.conflicts.map((entry) => entry.path),
		['kitchen.menus']
	);
	assert.equal(mergedPreferLocal.state.menus?.length, 30);
	assert.ok((mergedPreferLocal.state.menus?.length ?? 0) <= MAX_MENUS);
	assert.ok(appStateSchema.safeParse(mergedPreferLocal.state).success);
});

test('mergePendingKitchenJournal, causallyIncludesDelta, and derivePostHandoffBase support optional kitchen.menus', () => {
	const menuA = {
		id: 'tab-menu-a',
		name: 'Tab A Menu',
		days: 2,
		items: [{ dayOffset: 0, slot: 'Dinner', note: 'Tacos' }]
	};
	const menuB = {
		id: 'tab-menu-b',
		name: 'Tab B Menu',
		days: 2,
		items: [{ dayOffset: 0, slot: 'Lunch', note: 'Salad' }]
	};
	const menuC = {
		id: 'tab-menu-c',
		name: 'Tab C Menu',
		days: 1,
		items: [{ dayOffset: 0, slot: 'Breakfast', note: 'Pancakes' }]
	};

	// 1. Multi-tab offline menu creations from empty state compose cleanly and preserve both menus
	const emptyBase = createNewUserState();
	const tabALocal = createNewUserState();
	tabALocal.menus = [menuA];
	const tabBLocal = createNewUserState();
	tabBLocal.menus = [menuB];

	const records: PendingJournalRecord[] = [
		{
			writerId: 'tab-a',
			keys: [],
			pending: {
				userId: 'u-1',
				householdId: 'h-1',
				base: emptyBase,
				local: tabALocal,
				etag: '"e1"',
				createdAt: 1000,
				updatedAt: 1000
			}
		},
		{
			writerId: 'tab-b',
			keys: [],
			pending: {
				userId: 'u-1',
				householdId: 'h-1',
				base: emptyBase,
				local: tabBLocal,
				etag: '"e1"',
				createdAt: 2000,
				updatedAt: 2000
			}
		}
	];

	const journalMerged = mergePendingKitchenJournal(records, emptyBase);
	assert.equal(journalMerged.conflicts.length, 0);
	assert.deepEqual(journalMerged.state.menus?.map((m) => m.id).sort(), [
		'tab-menu-a',
		'tab-menu-b'
	]);
	assert.ok(appStateSchema.safeParse(journalMerged.state).success);

	// 2. causallyIncludesDelta handles undefined <-> non-empty transitions without false negatives
	const targetWithAB = createNewUserState();
	targetWithAB.menus = [menuA, menuB];
	assert.equal(causallyIncludesDelta(emptyBase, tabALocal, targetWithAB), true);

	const baseWithA = createNewUserState();
	baseWithA.menus = [menuA];
	const targetWithOnlyB = createNewUserState();
	targetWithOnlyB.menus = [menuB];
	// Local deleted last menu A (menus -> undefined); target has B without A
	assert.equal(causallyIncludesDelta(baseWithA, emptyBase, targetWithOnlyB), true);
	// Target still has A, so deletion is not causally included
	assert.equal(causallyIncludesDelta(baseWithA, emptyBase, targetWithAB), false);

	// 3. derivePostHandoffBase derives a clean base without unnecessary needsPeerSupersede
	const nextLocalABC = createNewUserState();
	nextLocalABC.menus = [menuA, menuB, menuC];
	const handoff = derivePostHandoffBase(emptyBase, tabALocal, targetWithAB, nextLocalABC);
	assert.equal(handoff.needsPeerSupersede, false);
	assert.deepEqual(
		handoff.base.menus?.map((m) => m.id),
		['tab-menu-b']
	);
	assert.ok(appStateSchema.safeParse(handoff.base).success);

	// When derived handoff base has no menus left, menus is omitted
	const handoffEmptyBase = derivePostHandoffBase(emptyBase, tabALocal, tabALocal, tabALocal);
	assert.equal(handoffEmptyBase.needsPeerSupersede, false);
	assert.equal(Object.hasOwn(handoffEmptyBase.base, 'menus'), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import type * as butlerMod from '../src/lib/butler.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import { ButlerCommandSchema, applyButlerCommands } from '../src/lib/butler.ts';
import { createInitialState, createNewUserState, seedRecipes } from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import {
	DIET_OPTIONS,
	evaluateRecipeConflicts,
	normalizeDiet,
	parseAllergies,
	rankPantryRecipes,
	rankRecipes
} from '../src/lib/discovery.ts';
import {
	buildShoppingList,
	indexUsablePantry,
	normalizeName as normalizeDomainName,
	parseIngredientLines,
	unitInfo as domainUnitInfo
} from '../src/lib/domain.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import { adjustPantryItemQuantity, togglePantryItemStock } from '../src/lib/list-editors.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import {
	activeMealPlanScopes,
	addDaysToCalendarKey,
	addedNonExpiredPantryItem,
	addPantryItems,
	affectedMealPlanScopes,
	backfillSampleData,
	CANONICAL_PANTRY_LOCATIONS,
	canonicalizePantryCategory,
	canonicalizePantryLocation,
	canReopenMeal,
	clampLeftoverServings,
	clearOverlappingMealScopeDismissals,
	clearSampleData,
	completeMeal,
	completeRecipe,
	consumePantry,
	convertCompatibleQuantity,
	cookPlannedMeal,
	countRemainingShoppingItems,
	createShoppingAttributionIndex,
	deleteMeal,
	deletePantryItems,
	reopenMeal,
	restoreDeletedMeal,
	restoreReopenedMeal,
	deleteRecipe,
	deleteRecipes,
	deleteShoppingItem,
	deriveShoppingItemAttribution,
	discardExpiredPantryItems,
	expiryStatus,
	extractIngredientCategoryTag,
	filterPantryItems,
	filterShoppingItems,
	formatMealPlanScopeDateLabel,
	formatRangeScopeKey,
	formatShoppingExportText,
	gatePantryIntake,
	groupPantryByCategory,
	groupPantryByLocation,
	hasSampleData,
	inferIngredientCategory,
	isClearableShoppingScope,
	isPantryItemLowStock,
	listPantryCategories,
	listPantryLocations,
	listShoppingSourceScopes,
	MANUAL_SHOPPING_SCOPE,
	MAX_SHOPPING_RANGE_DAYS,
	movePurchasesToPantry,
	normalizeIngredientName,
	normalizePantryDraft,
	pantryQuantityStep,
	parseMealPlanScope,
	promoteSampleBookmark,
	recategorizePantryItems,
	restockSelectedPantryItems,
	setPantryItemsStock,
	promoteSampleIngredient,
	promoteSampleMeal,
	normalizeShoppingItem,
	recipeForEdit,
	recipeNeedsNutritionRefresh,
	reconcileShoppingList,
	refreshMealPlanScope,
	refreshMealPlanScopes,
	resolvePantryRestockBaseline,
	resolveShoppingFilter,
	resolveShoppingRecipeScope,
	resolveShoppingSourceFilter,
	restockDepletedPantryItems,
	restockExpiredPantryItems,
	restockLowStockPantryItems,
	restoreShoppingItem,
	retireCheckedShoppingItems,
	revertShoppingItem,
	saveEditedRecipe,
	savePlannedMealChanges,
	schedulePlannedMeal,
	setShoppingItemChecked,
	scopeCoversDate,
	mealPlanScopesIntersect,
	shopForScope,
	shopMealPlanScope,
	snapshotShoppingItem,
	sortPantryItems,
	sortShoppingItems,
	summarizePantryStock,
	transferPurchasedItemsToPantry,
	upsertMeal,
	upsertRecipe,
	validateShoppingDateRange,
	weekStartForDate,
	type ShoppingDishLink,
	type ShoppingFilter,
	type ShoppingItemAttribution,
	type ShoppingSourceScopeOption
} from '../src/lib/kitchen-workflows.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import { mergeKitchenStates } from '../src/lib/offline-sync.ts';
import { validateAppState } from '../src/lib/server/db.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	Preferences,
	Recipe,
	ShoppingItem,
	User
} from '../src/lib/types.ts';
import {
	clearScopeDismissals,
	deleteShoppingRow,
	dismissedKeysForScope,
	matchRecipePantry,
	MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE,
	MAX_DISMISSED_SHOPPING_SCOPES,
	MAX_MEALS,
	mergePantryAdditions,
	normalizePantryExpiryDate,
	normalizeStagedScanDraft,
	recordShoppingDismissal,
	refreshRecipeShopping,
	restoreShoppingRow,
	stageScannedIngredients
} from '../src/lib/kitchen-workflows.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	defaultMotionStub,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	noopComponentModule,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

function recipe(overrides: Partial<Recipe> = {}): Recipe {
	return {
		id: 'recipe',
		title: 'Test recipe',
		description: '',
		image: '',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: [],
		ingredients: [],
		steps: [],
		nutrition: {
			calories: 0,
			fat: 0,
			saturatedFat: 0,
			sodium: 0,
			carbs: 0,
			fiber: 0,
			sugar: 0,
			protein: 0
		},
		...overrides
	};
}

function preferences(overrides: Partial<Preferences> = {}): Preferences {
	return {
		diet: '',
		allergies: '',
		maxTime: 0,
		complexity: '',
		cuisines: [],
		theme: 'light',
		dark: false,
		provider: '',
		model: '',
		...overrides
	};
}

function pantry(name: string, quantity: number, unit: string, expires?: string): Ingredient {
	return { id: `${name}-${unit}`, name, quantity, unit, category: 'Test', expires };
}

function shopping(
	id: string,
	name: string,
	quantity: number,
	unit: string,
	checked: boolean,
	sourceKey?: string
): ShoppingItem {
	return { id, name, quantity, unit, checked, ...(sourceKey ? { sourceKey } : {}) };
}

function state(overrides: Partial<AppState> = {}): AppState {
	return {
		pantry: [],
		recipes: [],
		meals: [],
		shopping: [],
		preferences: preferences(),
		...overrides
	};
}

test('converts compatible units and rejects cross-dimension conversions', () => {
	assert.ok(Math.abs((convertCompatibleQuantity(1, 'cup', 'tbsp') ?? 0) - 16) < 0.01);
	assert.ok(Math.abs((convertCompatibleQuantity(1, 'pint', 'cups') ?? 0) - 2) < 0.01);
	assert.ok(Math.abs((convertCompatibleQuantity(1, 'quart', 'fl oz') ?? 0) - 32) < 0.01);
	assert.equal(convertCompatibleQuantity(1, 'cup', 'g'), undefined);
	assert.equal(convertCompatibleQuantity(1, 'package', 'cup'), undefined);
	assert.equal(convertCompatibleQuantity(1, 'can', 'each'), undefined);
	assert.equal(normalizeIngredientName('green onions'), normalizeDomainName('green onions'));
	assert.deepEqual(domainUnitInfo('cups'), domainUnitInfo('cup'));
});

test('shopping refresh is idempotent, accounts for checked purchases, and preserves other rows', () => {
	const key = 'recipe:pasta';
	const existing = [
		shopping('manual-bought', 'pepper', 1, 'tsp', true),
		shopping('manual', 'salt', 1, 'tsp', false),
		shopping('other-bought', 'beans', 1, 'can', true, 'plan:week-1'),
		shopping('other', 'rice', 2, 'cups', false, 'plan:week-1'),
		shopping('stale', 'olive oil', 4, 'cups', false, key),
		shopping('bought', 'extra virgin olive oil', 1, 'tbsp', true, key)
	];
	const desired = [shopping('new-oil', 'olive oil', 1, 'cup', false)];
	const refreshed = reconcileShoppingList(existing, desired, key);
	assert.deepEqual(
		refreshed.map((item) => item.id),
		['manual', 'other', 'stale', 'manual-bought', 'other-bought', 'bought']
	);
	assert.deepEqual(
		refreshed.map((item) => item.checked),
		[false, false, false, true, true, true]
	);
	const remainingOil = refreshed.find((item) => item.id === 'stale');
	assert.ok(remainingOil);
	assert.equal(remainingOil.sourceKey, key);
	assert.equal(remainingOil.checked, false);
	assert.ok(Math.abs(remainingOil.quantity - 0.94) < 0.01);
	assert.equal(remainingOil.id, 'stale');
	assert.deepEqual(reconcileShoppingList(refreshed, desired, key), refreshed);
	const concurrentA = reconcileShoppingList([], desired, key);
	const concurrentB = reconcileShoppingList([], [{ ...desired[0], id: 'generated-again' }], key);
	assert.equal(concurrentA[0].id, concurrentB[0].id);
	assert.notEqual(concurrentA[0].id, reconcileShoppingList([], desired, 'recipe:other')[0].id);

	const fullyCovered = reconcileShoppingList(
		[shopping('bought-all', 'olive oil', 1, 'cup', true, key)],
		desired,
		key
	);
	assert.equal(fullyCovered.length, 1);
});

test('a checked generated row keeps its id when a larger requirement creates a remaining row', () => {
	const key = 'recipe:rice';
	const oneCup = [shopping('request-one', 'rice', 1, 'cup', false)];
	const initial = reconcileShoppingList([], oneCup, key);
	const purchased = { ...initial[0], checked: true };
	const twoCups = [shopping('request-two', 'rice', 2, 'cups', false)];
	const refreshed = reconcileShoppingList([purchased], twoCups, key);
	assert.equal(refreshed.length, 2);
	assert.equal(new Set(refreshed.map((item) => item.id)).size, refreshed.length);
	assert.deepEqual(
		refreshed.map((item) => item.checked),
		[false, true]
	);
	assert.equal(refreshed[1].id, purchased.id);
	assert.equal(refreshed[0].quantity, 1);
	assert.notEqual(refreshed[0].id, purchased.id);

	const repeated = reconcileShoppingList(refreshed, twoCups, key);
	assert.deepEqual(repeated, refreshed);
	assert.equal(new Set(repeated.map((item) => item.id)).size, repeated.length);
	assert.equal(repeated[0].quantity, 1);
});

test('deleting checked week rows refreshes deficits, skips unchecked dismissals, and restores undo cleanly', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const weekKey = 'week:2026-10-19';
	const plannedRecipe = recipe({
		id: 'stew',
		servings: 2,
		ingredients: [
			{ name: 'carrot', quantity: 4, unit: 'each' },
			{ name: 'onion', quantity: 2, unit: 'each' }
		]
	});
	const baseState = state({
		recipes: [plannedRecipe],
		meals: [{ id: 'dinner', date: '2026-10-21', slot: 'Dinner', recipeId: 'stew', servings: 2 }]
	});

	// Generate initial weekly items: carrot (4) and onion (2)
	const initial = reconcileShoppingList(
		[],
		[
			shopping('req-carrot', 'carrot', 4, 'each', false),
			shopping('req-onion', 'onion', 2, 'each', false)
		],
		weekKey
	);
	const carrotRow = initial.find((item) => item.name === 'carrot')!;
	const onionRow = initial.find((item) => item.name === 'onion')!;

	// Dismissing an unchecked week:* row does not immediately regenerate the dismissed deficit
	const afterDismissOnion = deleteShoppingItem(
		{ ...baseState, shopping: initial },
		onionRow.id,
		now
	);
	assert.deepEqual(afterDismissOnion, [carrotRow]);

	// Restoring an unchecked dismissed row brings it back without resurrecting other dismissed rows
	const afterUndoOnion = restoreShoppingItem({ ...baseState, shopping: [] }, carrotRow, now);
	assert.deepEqual(afterUndoOnion, [carrotRow]);

	// Checking carrot and deleting it refreshes week:2026-10-19 so the 4-carrot deficit returns
	const checkedCarrot: ShoppingItem = { ...carrotRow, checked: true };
	const afterDeleteChecked = deleteShoppingItem(
		{ ...baseState, shopping: [checkedCarrot] },
		checkedCarrot.id,
		now
	);
	const regeneratedCarrot = afterDeleteChecked.find((item) => item.name === 'carrot');
	assert.ok(regeneratedCarrot);
	assert.equal(regeneratedCarrot.id, checkedCarrot.id);
	assert.equal(regeneratedCarrot.checked, false);
	assert.equal(regeneratedCarrot.quantity, 4);

	// Undoing that checked deletion restores the checked row and removes the colliding unchecked deficit
	const afterUndoChecked = restoreShoppingItem(
		{ ...baseState, shopping: afterDeleteChecked },
		checkedCarrot,
		now
	);
	assert.equal(new Set(afterUndoChecked.map((item) => item.id)).size, afterUndoChecked.length);
	assert.equal(afterUndoChecked.filter((item) => item.name === 'carrot').length, 1);
	assert.deepEqual(
		afterUndoChecked.find((item) => item.name === 'carrot'),
		checkedCarrot
	);
});

test('undoing a checked split purchase reconciles -2 week rows and deducts or re-keys recipe collisions', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const weekKey = 'week:2026-10-19';
	const riceRecipe = recipe({
		id: 'risotto',
		servings: 2,
		ingredients: [{ name: 'rice', quantity: 2, unit: 'cup' }]
	});
	const splitInitial = reconcileShoppingList(
		[],
		[shopping('req-one', 'rice', 1, 'cup', false)],
		weekKey
	);
	const purchasedOne: ShoppingItem = { ...splitInitial[0], checked: true };
	const splitList = reconcileShoppingList(
		[purchasedOne],
		[shopping('req-two', 'rice', 2, 'cup', false)],
		weekKey
	);
	assert.equal(splitList.length, 2);

	const weekState = state({
		recipes: [riceRecipe],
		meals: [{ id: 'dinner', date: '2026-10-21', slot: 'Dinner', recipeId: 'risotto', servings: 2 }],
		shopping: splitList
	});

	// Deleting the checked 1-cup row updates the remaining -2 row to the full 2-cup deficit
	const afterSplitDelete = deleteShoppingItem(weekState, purchasedOne.id, now);
	assert.equal(afterSplitDelete.length, 1);
	assert.equal(afterSplitDelete[0].checked, false);
	assert.equal(afterSplitDelete[0].quantity, 2);

	// Undoing restores the 1-cup checked row and shrinks the -2 row back to 1 cup (not 3 cups total)
	const afterSplitUndo = restoreShoppingItem(
		{ ...weekState, shopping: afterSplitDelete },
		purchasedOne,
		now
	);
	assert.deepEqual(afterSplitUndo, splitList);
	assert.equal(new Set(afterSplitUndo.map((item) => item.id)).size, afterSplitUndo.length);

	// Recipe scope: partial checked purchase deleted, recipe re-shopped with colliding generated-* ID, then undone
	const recipeKey = 'recipe:pasta';
	const recipeInitial = reconcileShoppingList(
		[],
		[shopping('req-oil', 'olive oil', 2, 'cup', false)],
		recipeKey
	);
	const partialOil: ShoppingItem = { ...recipeInitial[0], quantity: 0.5, checked: true };
	const reshoppedOil = reconcileShoppingList(
		[],
		[shopping('req-oil', 'olive oil', 2, 'cup', false)],
		recipeKey
	);
	assert.equal(reshoppedOil[0].id, partialOil.id);

	const restoredPartial = restoreShoppingItem(state({ shopping: reshoppedOil }), partialOil, now);
	assert.equal(restoredPartial.length, 2);
	assert.equal(new Set(restoredPartial.map((item) => item.id)).size, 2);
	assert.deepEqual(
		restoredPartial.find((item) => item.checked),
		partialOil
	);
	assert.equal(restoredPartial.find((item) => !item.checked)?.quantity, 1.5);
	assert.equal(restoredPartial.find((item) => !item.checked)?.id, `${partialOil.id}-2`);

	// Edited bucket mismatch on colliding ID keeps both rows with unique IDs
	const editedChecked: ShoppingItem = {
		...recipeInitial[0],
		name: 'garlic',
		quantity: 3,
		unit: 'clove',
		checked: true
	};
	const restoredEdited = restoreShoppingItem(state({ shopping: reshoppedOil }), editedChecked, now);
	assert.equal(restoredEdited.length, 2);
	assert.equal(new Set(restoredEdited.map((item) => item.id)).size, 2);
	assert.deepEqual(
		restoredEdited.find((item) => item.checked),
		editedChecked
	);
	assert.equal(restoredEdited.find((item) => !item.checked)?.quantity, 2);

	// Guard: identical checked ID already present or restoring past 1,000 items leaves shopping unchanged
	const withCheckedDuplicate = [partialOil];
	assert.equal(
		restoreShoppingItem(state({ shopping: withCheckedDuplicate }), partialOil, now),
		withCheckedDuplicate
	);

	const fullShopping = Array.from({ length: 1_000 }, (_, index) =>
		shopping(`item-${index}`, 'apple', 1, 'each', false)
	);
	assert.equal(
		restoreShoppingItem(
			state({ shopping: fullShopping }),
			shopping('item-overflow', 'pear', 1, 'each', true),
			now
		),
		fullShopping
	);
});

test('reconcileShoppingList preserves sequential tbsp offsets and 0.000001 precision across refreshes', () => {
	const key = 'week:2026-10-19';
	const desiredGallon = buildShoppingList(
		[
			recipe({
				servings: 2,
				ingredients: [{ name: 'broth', quantity: 1, unit: 'gal' }]
			})
		],
		[]
	);
	const afterOneTbsp = reconcileShoppingList(
		[shopping('tbsp-1', 'broth', 1, 'tbsp', true, key)],
		desiredGallon,
		key
	);
	const remainingAfterOne = afterOneTbsp.find((item) => !item.checked);
	assert.ok(remainingAfterOne);
	assert.equal(remainingAfterOne.unit, 'gal');
	assert.equal(remainingAfterOne.quantity, 0.996094);
	assert.deepEqual(reconcileShoppingList(afterOneTbsp, desiredGallon, key), afterOneTbsp);

	const afterTwoTbsp = reconcileShoppingList(
		[
			shopping('tbsp-1', 'broth', 1, 'tbsp', true, key),
			shopping('tbsp-2', 'broth', 1, 'tbsp', true, key)
		],
		desiredGallon,
		key
	);
	const remainingAfterTwo = afterTwoTbsp.find((item) => !item.checked);
	assert.ok(remainingAfterTwo);
	assert.equal(remainingAfterTwo.unit, 'gal');
	assert.equal(remainingAfterTwo.quantity, 0.992188);
	assert.ok(remainingAfterTwo.quantity < remainingAfterOne.quantity);

	const after255Tbsp = reconcileShoppingList(
		[shopping('tbsp-255', 'broth', 255, 'tbsp', true, key)],
		desiredGallon,
		key
	);
	const remainingLastTbsp = after255Tbsp.find((item) => !item.checked);
	assert.ok(remainingLastTbsp);
	assert.equal(remainingLastTbsp.unit, 'tbsp');
	assert.equal(remainingLastTbsp.quantity, 1);

	const after256Tbsp = reconcileShoppingList(
		[shopping('tbsp-256', 'broth', 256, 'tbsp', true, key)],
		desiredGallon,
		key
	);
	assert.equal(
		after256Tbsp.some((item) => !item.checked),
		false
	);

	const microOffsetAdditions = buildShoppingList(
		[recipe({ ingredients: [{ name: 'salt', quantity: 1, unit: 'kg' }] })],
		[pantry('salt', 1, 'g')]
	);
	const microRefreshed = reconcileShoppingList([], microOffsetAdditions, key);
	assert.equal(microRefreshed[0]?.unit, 'kg');
	assert.equal(microRefreshed[0]?.quantity, 0.999);

	const downscaledRemainder = reconcileShoppingList(
		[shopping('bought-flour', 'flour', 0.996, 'kg', true, key)],
		[shopping('desired-flour', 'flour', 1, 'kg', false)],
		key
	);
	const remainingFlour = downscaledRemainder.find((item) => !item.checked);
	assert.ok(remainingFlour);
	assert.equal(remainingFlour.unit, 'g');
	assert.equal(remainingFlour.quantity, 4);

	const recipeScopeKey = 'recipe:bread';
	const recipeFlour = reconcileShoppingList(
		[],
		[shopping('req-flour', 'flour', 1, 'kg', false)],
		recipeScopeKey
	);
	const restoredDownscaled = restoreShoppingItem(
		state({ shopping: recipeFlour }),
		{ ...recipeFlour[0], quantity: 0.996, checked: true },
		new Date('2026-10-20T12:00:00Z')
	);
	const restoredRemainingFlour = restoredDownscaled.find((item) => !item.checked);
	assert.ok(restoredRemainingFlour);
	assert.equal(restoredRemainingFlour.unit, 'g');
	assert.equal(restoredRemainingFlour.quantity, 4);

	// Checked bulk gallon or pound purchases never upscale smaller culinary demand units
	const checkedGallonAgainstTbsp = reconcileShoppingList(
		[shopping('checked-gal', 'broth', 0.0625, 'gal', true, key)],
		[shopping('demand-tbsp', 'broth', 80, 'tbsp', false)],
		key
	);
	const remainingTbsp = checkedGallonAgainstTbsp.find((item) => !item.checked);
	assert.ok(remainingTbsp);
	assert.equal(remainingTbsp.unit, 'tbsp');
	assert.equal(remainingTbsp.quantity, 64);

	const recipeBroth = reconcileShoppingList(
		[],
		[shopping('req-broth', 'broth', 3, 'cup', false)],
		'recipe:risotto'
	);
	const restoredGallonOffset = restoreShoppingItem(
		state({ shopping: recipeBroth }),
		{ ...recipeBroth[0], quantity: 0.125, unit: 'gal', checked: true },
		new Date('2026-10-20T12:00:00Z')
	);
	const remainingCupAfterRestore = restoredGallonOffset.find((item) => !item.checked);
	assert.ok(remainingCupAfterRestore);
	assert.equal(remainingCupAfterRestore.unit, 'cup');
	assert.equal(remainingCupAfterRestore.quantity, 1);
});

test('purchased shopping rows merge aliases and compatible units without changing an expiring lot', () => {
	const merged = transferPurchasedItemsToPantry(
		[pantry('olive oil', 0.25, 'cup')],
		[
			shopping('merge-tbsp', 'extra virgin olive oil', 1, 'tbsp', true),
			shopping('merge-tsp', 'olive oil', 1, 'tsp', true)
		],
		() => 'unused'
	);
	assert.equal(merged.length, 1);
	assert.equal(merged[0].unit, 'cup');
	assert.ok(Math.abs(merged[0].quantity - 1 / 3) < 0.001);

	const result = transferPurchasedItemsToPantry(
		[pantry('olive oil', 0.25, 'cup', '2026-11-05')],
		[
			shopping('oil-tbsp', 'extra virgin olive oil', 1, 'tbsp', true),
			shopping('oil-tsp', 'olive oil', 1, 'tsp', true),
			shopping('oil-not-checked', 'olive oil', 1, 'cup', false),
			shopping('oil-package', 'olive oil', 1, 'package', true)
		],
		(() => {
			let id = 0;
			return () => `purchase-${++id}`;
		})()
	);

	assert.equal(result.length, 3);
	assert.equal(result[0].quantity, 0.25);
	assert.equal(result[0].expires, '2026-11-05');
	const purchasedOil = result.find((item) => item.unit === 'tbsp');
	assert.ok(purchasedOil);
	assert.equal(normalizeIngredientName(purchasedOil.name), 'olive oil');
	assert.ok(Math.abs(purchasedOil.quantity - 1.33) < 0.01);
	assert.equal(result.find((item) => item.unit === 'package')?.quantity, 1);
});

test('pantry transfers clamp negative or null baseline stock, cap quantities at 1,000,000, and bound array size', () => {
	const corruptedPantry: Ingredient[] = [
		pantry('flour', -3, 'cup'),
		pantry('sugar', null as unknown as number, 'cup'),
		pantry('rice', 999_999.5, 'cup')
	];
	const transferred = transferPurchasedItemsToPantry(
		corruptedPantry,
		[
			shopping('buy-flour', 'flour', 2, 'cups', true),
			shopping('buy-sugar', 'sugar', 1.5, 'cups', true),
			shopping('buy-rice', 'rice', 10, 'cups', true),
			shopping('buy-salt', 'salt', 2_500_000, 'g', true),
			shopping('buy-zero', 'pepper', 0, 'tsp', true),
			shopping('buy-blank', '   ', 2, 'tsp', true)
		],
		() => 'new-salt'
	);

	assert.equal(transferred.find((item) => item.name === 'flour')?.quantity, 2);
	assert.equal(transferred.find((item) => item.name === 'sugar')?.quantity, 1.5);
	assert.equal(transferred.find((item) => item.name === 'rice')?.quantity, 1_000_000);
	assert.equal(transferred.find((item) => item.name === 'salt')?.quantity, 1_000_000);
	assert.equal(
		transferred.find((item) => item.name === 'pepper'),
		undefined
	);

	const fullPantry = Array.from({ length: 1_000 }, (_, index) =>
		pantry(`item-${index}`, 1, 'piece')
	);
	const capped = transferPurchasedItemsToPantry(
		fullPantry,
		[
			shopping('merge-existing', 'item-0', 3, 'piece', true),
			shopping('overflow', 'brand-new-ingredient', 2, 'piece', true)
		],
		() => 'unused-overflow'
	);
	assert.equal(capped.length, 1_000);
	assert.equal(capped[0].quantity, 4);
	assert.equal(
		capped.some((item) => item.name === 'brand-new-ingredient'),
		false
	);

	// gatePantryIntake normalizes name/unit/quantity bounds, supports fallbackUnit, keeps unsliced
	// category, ignores invalid rows for skippedCapacity, and reserves free slots for sample/expiring lots.
	const nearFullPantry: Ingredient[] = [
		...Array.from({ length: 997 }, (_, index) => pantry(`stocked-${index}`, 1, 'piece')),
		{ ...pantry('olive oil', 1, 'cup'), sample: true },
		pantry('milk', 1, 'cup', '2026-11-05')
	];
	assert.equal(nearFullPantry.length, 999);

	const rawCategory = `   ${'c'.repeat(100)}extra`;
	const gated = gatePantryIntake(
		nearFullPantry,
		[
			{
				name: `  ${'n'.repeat(230)}  `,
				quantity: 2_500_000,
				unit: `  ${'u'.repeat(55)}  `,
				category: rawCategory
			},
			// Merges into existing unexpired stocked-0 lot even after lot 1,000 is reserved above
			{ name: 'stocked-0', quantity: 2, unit: 'each', category: 'Pantry' },
			// Same normalized bucket as the newly reserved 200-char name above -> merges without extra slot
			{
				name: 'n'.repeat(200),
				quantity: 3,
				unit: 'u'.repeat(40),
				category: 'Pantry'
			},
			// Sample and expiring lots cannot merge, so both exceed the 1,000-lot limit
			{ name: 'extra virgin olive oil', quantity: 1, unit: 'tbsp', category: 'Pantry' },
			{ name: 'milk', quantity: 2, unit: 'cups', category: 'Dairy' },
			// Invalid or sub-0.000001 entries do not reserve capacity or increment skippedCapacity
			{ name: '   ', quantity: 2, unit: '', category: 'Pantry' },
			{ name: 'pepper', quantity: 0, unit: 'tsp', category: 'Spices' },
			{ name: 'nutmeg', quantity: 1e-7, unit: 'tsp', category: 'Spices' }
		],
		{ fallbackUnit: 'each' }
	);
	assert.equal(gated.skippedCapacity, 2);
	assert.equal(gated.accepted.length, 3);
	assert.equal(gated.accepted[0].name, 'n'.repeat(200));
	assert.equal(gated.accepted[0].unit, 'u'.repeat(40));
	assert.equal(gated.accepted[0].quantity, 1_000_000);
	assert.equal(gated.accepted[0].category, rawCategory);

	// Sub-0.01 remainders (0.005, 0.000001) and 6-decimal rounding from #160 pass through cleanly
	const preciseIntake = gatePantryIntake(
		[],
		[
			{ name: ' saffron ', quantity: 0.005, unit: ' tsp ' },
			{ name: ' vanilla ', quantity: 0.000001, unit: ' tsp ' },
			{ name: ' milk ', quantity: 0.5773246, unit: ' cup ' },
			{ name: ' trace ', quantity: 0.0000004, unit: ' tsp ' }
		]
	);
	assert.deepEqual(preciseIntake, {
		accepted: [
			{ name: 'saffron', quantity: 0.005, unit: 'tsp' },
			{ name: 'vanilla', quantity: 0.000001, unit: 'tsp' },
			{ name: 'milk', quantity: 0.577325, unit: 'cup' }
		],
		skippedCapacity: 0
	});

	const withFallback = gatePantryIntake(
		[],
		[
			{ name: ' garlic ', quantity: 4, unit: '   ' },
			{ name: ' basil ', quantity: 1, unit: ' bunch ' }
		],
		{ fallbackUnit: 'each' }
	);
	assert.deepEqual(withFallback, {
		accepted: [
			{ name: 'garlic', quantity: 4, unit: 'each' },
			{ name: 'basil', quantity: 1, unit: 'bunch' }
		],
		skippedCapacity: 0
	});
	assert.deepEqual(gatePantryIntake([], [{ name: 'garlic', quantity: 4, unit: '   ' }]), {
		accepted: [],
		skippedCapacity: 0
	});
});

test('completing a meal deducts compatible pantry quantities once and never goes below zero', () => {
	const plannedRecipe = recipe({
		id: 'soup',
		ingredients: [
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'egg', quantity: 2, unit: 'each' },
			{ name: 'flour', quantity: 1, unit: 'cup' }
		]
	});
	const input = state({
		pantry: [
			pantry('olive oil', 1, 'cup'),
			pantry('eggs', 1, 'piece'),
			pantry('flour', 0.25, 'cup')
		],
		recipes: [plannedRecipe],
		meals: [{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'soup', servings: 2 }]
	});
	const completed = completeMeal(
		input,
		'dinner',
		{ deductPantry: true, leftoverServings: 1 },
		new Date('2026-10-22T18:30:00.000Z')
	);
	assert.notEqual(completed, input);
	assert.equal(completed.meals[0].completedAt, '2026-10-22T18:30:00.000Z');
	assert.equal(completed.meals[0].leftoverServings, 1);
	assert.ok(
		Math.abs((completed.pantry.find((item) => item.name === 'olive oil')?.quantity ?? 0) - 0.875) <
			0.01
	);
	assert.equal(completed.pantry.find((item) => item.name === 'eggs')?.quantity, 0);
	assert.equal(completed.pantry.find((item) => item.name === 'flour')?.quantity, 0);
	assert.equal(input.pantry[0].quantity, 1);
	assert.equal(
		completeMeal(completed, 'dinner', { deductPantry: true, leftoverServings: 0 }),
		completed
	);
});

test('mid-week meal completion deducts pantry first and retires uncovered weekly checked rows', () => {
	const chickenDinner = recipe({
		id: 'roast-chicken',
		servings: 2,
		ingredients: [{ name: 'chicken', quantity: 12, unit: 'oz' }]
	});
	const meals = [
		{ id: 'tuesday', date: '2026-10-20', slot: 'Dinner', recipeId: 'roast-chicken', servings: 2 },
		{ id: 'saturday', date: '2026-10-24', slot: 'Dinner', recipeId: 'roast-chicken', servings: 2 }
	];
	const weekKey = 'week:2026-10-19';
	const now = new Date('2026-10-20T18:00:00.000Z');

	// Case 1: 0 pantry, 12 oz checked for Tuesday + 12 oz unchecked for Saturday (or only 12 oz checked)
	for (const initialShopping of [
		[
			shopping('tue-bought', 'chicken', 12, 'oz', true, weekKey),
			shopping('sat-needed', 'chicken', 12, 'oz', false, weekKey),
			shopping('recipe-scope', 'chicken', 12, 'oz', true, 'recipe:roast-chicken')
		],
		[
			shopping('tue-bought-only', 'chicken', 12, 'oz', true, weekKey),
			shopping('recipe-scope', 'chicken', 12, 'oz', true, 'recipe:roast-chicken')
		]
	]) {
		const completed = completeMeal(
			state({
				pantry: [],
				recipes: [chickenDinner],
				meals,
				shopping: initialShopping
			}),
			'tuesday',
			{ deductPantry: true, leftoverServings: 0 },
			now
		);
		const weekRows = completed.shopping.filter((item) => item.sourceKey === weekKey);
		assert.equal(weekRows.length, 1);
		assert.equal(weekRows[0].checked, false);
		assert.equal(weekRows[0].quantity, 12);
		assert.equal(weekRows[0].unit, 'oz');
		// Independent recipe:<id> scope stays untouched
		assert.equal(completed.shopping.find((item) => item.id === 'recipe-scope')?.quantity, 12);
	}

	// Case 2: 4 oz in pantry + 12 oz checked in week scope -> 4 oz pantry used, 8 oz retired in place
	const partial = completeMeal(
		state({
			pantry: [pantry('chicken', 4, 'oz')],
			recipes: [chickenDinner],
			meals,
			shopping: [
				shopping('checked-pack', 'chicken', 12, 'oz', true, weekKey),
				shopping('remaining-need', 'chicken', 8, 'oz', false, weekKey)
			]
		}),
		'tuesday',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(partial.pantry[0].quantity, 0);
	const keptChecked = partial.shopping.find((item) => item.id === 'checked-pack');
	assert.ok(keptChecked);
	assert.equal(keptChecked.checked, true);
	assert.equal(keptChecked.quantity, 4);
	const remainingUnchecked = partial.shopping.find(
		(item) => item.sourceKey === weekKey && !item.checked
	);
	assert.ok(remainingUnchecked);
	assert.equal(remainingUnchecked.quantity, 8);

	// Case 3: Opting out of pantry deduction (deductPantry: false) leaves both pantry stock
	// and checked weekly purchases unchanged so they cover Saturday
	const externalMeal = completeMeal(
		state({
			pantry: [pantry('chicken', 4, 'oz')],
			recipes: [chickenDinner],
			meals,
			shopping: [
				shopping('tue-bought', 'chicken', 8, 'oz', true, weekKey),
				shopping('sat-needed', 'chicken', 12, 'oz', false, weekKey)
			]
		}),
		'tuesday',
		{ deductPantry: false, leftoverServings: 0 },
		now
	);
	assert.equal(externalMeal.pantry[0].quantity, 4);
	assert.equal(
		externalMeal.shopping.filter((item) => item.sourceKey === weekKey && !item.checked).length,
		0
	);
	assert.equal(externalMeal.shopping.find((item) => item.id === 'tue-bought')?.quantity, 8);
});

test('adding non-expired pantry stock retires checked rows once per scope and refreshes weekly deficits', () => {
	const chickenDinner = recipe({
		id: 'roast-chicken',
		servings: 2,
		ingredients: [{ name: 'chicken', quantity: 12, unit: 'oz' }]
	});
	const meals = [
		{ id: 'tuesday', date: '2026-10-20', slot: 'Dinner', recipeId: 'roast-chicken', servings: 2 },
		{ id: 'saturday', date: '2026-10-24', slot: 'Dinner', recipeId: 'roast-chicken', servings: 2 }
	];
	const weekKey = 'week:2026-10-19';
	const now = new Date('2026-10-20T12:00:00.000Z');

	const chickenStew = recipe({
		id: 'chicken-stew',
		servings: 2,
		ingredients: [{ name: 'chicken', quantity: 16, unit: 'oz' }]
	});
	const shelved = addPantryItems(
		state({
			pantry: [],
			recipes: [chickenDinner, chickenStew],
			meals,
			shopping: [
				shopping('week-checked', 'chicken', 12, 'oz', true, weekKey),
				shopping('week-unchecked', 'chicken', 12, 'oz', false, weekKey),
				shopping('recipe-checked', 'chicken', 12, 'oz', true, 'recipe:roast-chicken'),
				shopping('recipe-unchecked', 'chicken', 12, 'oz', false, 'recipe:roast-chicken'),
				shopping('stew-checked', 'chicken', 12, 'oz', true, 'recipe:chicken-stew'),
				shopping('stew-unchecked', 'chicken', 4, 'oz', false, 'recipe:chicken-stew')
			]
		}),
		[shopping('added-chicken', 'chicken', 12, 'oz', true)],
		now,
		() => 'pantry-chicken'
	);

	assert.equal(shelved.pantry.length, 1);
	assert.equal(shelved.pantry[0].quantity, 12);
	const weekItems = shelved.shopping.filter((item) => item.sourceKey === weekKey);
	assert.equal(weekItems.length, 1);
	assert.equal(weekItems[0].checked, false);
	assert.equal(weekItems[0].quantity, 12);
	// Active recipe:* scopes retire their 12 oz checked rows independently AND reconcile unchecked deficits against pantry stock
	assert.deepEqual(
		shelved.shopping.filter((item) => item.sourceKey === 'recipe:roast-chicken'),
		[]
	);
	const stewItems = shelved.shopping.filter((item) => item.sourceKey === 'recipe:chicken-stew');
	assert.deepEqual(
		stewItems.map(({ id, checked, quantity }) => ({ id, checked, quantity })),
		[{ id: 'stew-unchecked', checked: false, quantity: 4 }]
	);

	// Expired pantry additions never retire checked rows
	const withExpired = retireCheckedShoppingItems(
		[shopping('week-checked', 'chicken', 12, 'oz', true, weekKey)],
		[{ name: 'chicken', quantity: 12, unit: 'oz', expires: '2026-10-01' }],
		now
	);
	assert.equal(withExpired.length, 1);
	assert.equal(withExpired[0].quantity, 12);

	// Small cross-unit retirement preserves 0.000001 shopping precision in place
	const microRetired = retireCheckedShoppingItems(
		[shopping('gal-checked', 'broth', 1, 'gal', true, weekKey)],
		[{ name: 'broth', quantity: 1, unit: 'tbsp' }],
		now
	);
	assert.equal(microRetired.length, 1);
	assert.equal(microRetired[0].unit, 'gal');
	assert.equal(microRetired[0].quantity, 0.996094);

	// Moving purchased items to pantry refreshes active weekly scopes
	const transferred = movePurchasesToPantry(
		state({
			pantry: [],
			recipes: [chickenDinner],
			meals,
			shopping: [shopping('only-checked', 'chicken', 12, 'oz', true, weekKey)]
		}),
		now,
		() => 'moved-chicken'
	);
	assert.equal(transferred.pantry[0].quantity, 12);
	assert.equal(transferred.shopping.length, 1);
	assert.equal(transferred.shopping[0].checked, false);
	assert.equal(transferred.shopping[0].quantity, 12);

	// At 999 pantry lots (including sample and expiring entries), movePurchasesToPantry trims before
	// slicing 100-char categories, merges unexpired user lots, and retains overflowed checked rows.
	const paddedCategory = `   ${'Produce-'.repeat(13)}`; // 3 leading spaces + 104 chars
	const capacityPantry: Ingredient[] = [
		...Array.from({ length: 997 }, (_, index) => pantry(`staple-${index}`, 1, 'each')),
		{ ...pantry('chickpea', 1, 'can'), sample: true },
		pantry('spinach', 2, 'cup', '2026-10-25')
	];
	const cappedMove = movePurchasesToPantry(
		state({
			pantry: capacityPantry,
			shopping: [
				shopping('sub-min-skip', 'saffron', 1e-7, 'tsp', true),
				{
					...shopping('new-avocado', 'avocados', 0.005, 'tsp', true),
					category: paddedCategory
				},
				shopping('merge-staple', 'staple-0', 0.5773246, 'piece', true),
				shopping('overflow-sample-match', 'garbanzo beans', 1, 'can', true),
				shopping('overflow-expiring-match', 'baby spinach', 1, 'cup', true),
				shopping('unchecked-keep', 'lemon', 2, 'each', false)
			]
		}),
		now,
		() => 'moved-avocado'
	);
	assert.equal(cappedMove.pantry.length, 1_000);
	assert.equal(cappedMove.pantry.find((item) => item.id === 'staple-0-each')?.quantity, 1.577325);
	const movedAvocado = cappedMove.pantry.find((item) => item.id === 'moved-avocado');
	assert.ok(movedAvocado);
	assert.equal(movedAvocado.quantity, 0.005);
	assert.equal(movedAvocado.category, paddedCategory.trim().slice(0, 100));
	assert.equal(movedAvocado.category.length, 100);
	assert.deepEqual(
		cappedMove.shopping.map((item) => item.id),
		['sub-min-skip', 'overflow-sample-match', 'overflow-expiring-match', 'unchecked-keep']
	);
});

test('shopForScope clears completed recipe scopes, preserves partial mid-trip rows, and counts unchecked items', () => {
	const pastaRecipe = recipe({
		id: 'pasta',
		servings: 2,
		ingredients: [
			{ name: 'olive oil', quantity: 1, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'cloves' }
		]
	});
	const additions = buildShoppingList([pastaRecipe], []);
	const recipeScope = 'recipe:pasta';

	// Completed recipe scope: all existing rows in recipe:pasta are checked -> cleared and rebuilt fresh
	const completedExisting = [
		shopping('old-oil', 'olive oil', 1, 'cup', true, recipeScope),
		shopping('old-garlic', 'garlic', 2, 'clove', true, recipeScope),
		shopping('week-row', 'olive oil', 1, 'cup', true, 'week:2026-10-19')
	];
	const reshopped = shopForScope(completedExisting, additions, recipeScope);
	assert.equal(reshopped.uncheckedCount, 2);
	assert.equal(
		reshopped.shopping.filter((item) => item.sourceKey === recipeScope && item.checked).length,
		0
	);
	assert.equal(
		reshopped.shopping.filter((item) => item.sourceKey === recipeScope && !item.checked).length,
		2
	);
	assert.equal(reshopped.shopping.find((item) => item.id === 'week-row')?.checked, true);

	// Partial mid-trip recipe scope: unchecked row remains -> checked row preserved and subtracted
	const partialExisting = [
		shopping('mid-oil', 'olive oil', 1, 'cup', true, recipeScope),
		shopping('mid-garlic', 'garlic', 2, 'clove', false, recipeScope)
	];
	const midTrip = shopForScope(partialExisting, additions, recipeScope);
	assert.equal(midTrip.uncheckedCount, 1);
	assert.equal(midTrip.shopping.find((item) => item.id === 'mid-oil')?.checked, true);
	assert.equal(midTrip.shopping.find((item) => item.id === 'mid-garlic')?.checked, false);

	// Weekly scope fully covered by checked rows -> keeps checked rows and reports 0 unchecked
	const weekCovered = shopForScope(
		[shopping('bought-oil', 'olive oil', 1, 'cup', true, 'week:2026-10-19')],
		[shopping('need-oil', 'olive oil', 1, 'cup', false)],
		'week:2026-10-19'
	);
	assert.equal(weekCovered.uncheckedCount, 0);
	assert.equal(weekCovered.shopping.length, 1);
	assert.equal(weekCovered.shopping[0].checked, true);
});

test('completion consumes soonest-expiring usable lots first and skips expired lots', () => {
	const plannedRecipe = recipe({
		id: 'sauce',
		ingredients: [{ name: 'tomato', quantity: 100, unit: 'g' }]
	});
	const input = state({
		pantry: [
			pantry('tomatoes', 100, 'g', '2026-10-21'),
			pantry('tomato', 20, 'g', '2026-10-22'),
			pantry('tomato', 40, 'g', '2026-10-28'),
			pantry('tomato', 50, 'g')
		],
		recipes: [plannedRecipe],
		meals: [{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'sauce', servings: 2 }]
	});
	const completed = completeMeal(
		input,
		'dinner',
		{ deductPantry: true, leftoverServings: 4 },
		new Date(2026, 9, 22)
	);
	assert.equal(completed.pantry[0].quantity, 100);
	assert.equal(completed.pantry[1].quantity, 0);
	assert.equal(completed.pantry[2].quantity, 0);
	assert.equal(completed.pantry[3].quantity, 10);
	assert.equal(completed.meals[0].leftoverServings, 2);
});

test('completion skips malformed expiry dates while consuming ISO and blank expiry lots', () => {
	const plannedRecipe = recipe({
		id: 'sauce',
		ingredients: [{ name: 'tomato', quantity: 60, unit: 'g' }]
	});
	const input = state({
		pantry: [
			{ ...pantry('tomato', 100, 'g'), id: 'bad-feb', expires: '2026-02-30' },
			{ ...pantry('tomato', 100, 'g'), id: 'bad-text', expires: 'next-week' },
			pantry('tomato', 20, 'g', '2026-10-22T00:00:00Z'),
			{ ...pantry('tomato', 50, 'g'), id: 'blank-expires', expires: '' }
		],
		recipes: [plannedRecipe],
		meals: [{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'sauce', servings: 2 }]
	});
	const completed = completeMeal(
		input,
		'dinner',
		{ deductPantry: true, leftoverServings: 0 },
		new Date(2026, 9, 22, 20)
	);
	assert.equal(completed.pantry[0].quantity, 100);
	assert.equal(completed.pantry[1].quantity, 100);
	assert.equal(completed.pantry[2].quantity, 0);
	assert.equal(completed.pantry[3].quantity, 10);
});

test('completion preserves small quantities in large pantry units and handles invalid dates', () => {
	const plannedRecipe = recipe({
		id: 'spice',
		ingredients: [{ name: 'salt', quantity: 1, unit: 'g' }]
	});
	const input = state({
		pantry: [pantry('salt', 1, 'kg')],
		recipes: [plannedRecipe],
		meals: [{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'spice', servings: 2 }]
	});
	const invalidNow = new Date(Number.NaN);
	const completed = completeMeal(
		input,
		'dinner',
		{ deductPantry: true, leftoverServings: 1 },
		invalidNow
	);
	assert.ok(Math.abs((completed.pantry[0].quantity ?? 0) - 0.999) < 0.000001);
	assert.ok(Number.isFinite(new Date(completed.meals[0].completedAt ?? '').getTime()));
	assert.equal(expiryStatus('2026-10-25', invalidNow), 'unknown');

	const fractionalLeftover = completeMeal(
		input,
		'dinner',
		{ deductPantry: false, leftoverServings: 1.234 },
		new Date(2026, 9, 22)
	);
	assert.equal(fractionalLeftover.meals[0].leftoverServings, 1.23);
});

test('expiry uses local calendar dates and treats the next three days as soon', () => {
	const now = new Date(2026, 9, 22, 23, 45);
	assert.equal(expiryStatus(undefined, now), 'unknown');
	assert.equal(expiryStatus('', now), 'unknown');
	assert.equal(expiryStatus('2026-10-21', now), 'expired');
	assert.equal(expiryStatus('2026-10-22', now), 'soon');
	assert.equal(expiryStatus('2026-10-25', now), 'soon');
	assert.equal(expiryStatus('2026-10-26', now), 'fresh');
	assert.equal(expiryStatus('2026-02-30', now), 'unknown');
	assert.equal(expiryStatus('not-a-date', now), 'unknown');
	assert.equal(expiryStatus('2026-11-19T00:00:00Z', new Date(2026, 10, 19, 23, 45)), 'soon');
	assert.equal(expiryStatus('2026-11-19T23:59:59Z', new Date(2026, 10, 20, 0, 15)), 'expired');
});

test('recipe ranking learns ratings and boosts compatible pantry ingredients nearing expiry', () => {
	const favorite = recipe({
		id: 'favorite',
		title: 'Greek lemon bowl',
		cuisine: 'Greek',
		tags: ['bright', 'vegetarian'],
		time: 15,
		difficulty: 'Easy',
		rating: 5
	});
	const disliked = recipe({
		id: 'disliked',
		title: 'Hot curry',
		cuisine: 'Indian',
		tags: ['spicy'],
		time: 60,
		difficulty: 'Hard',
		rating: 1
	});
	const lemonRecipe = recipe({
		id: 'lemon',
		title: 'Lemony greens',
		cuisine: 'Greek',
		tags: ['bright', 'vegetarian'],
		time: 15,
		ingredients: [{ name: 'lemon', quantity: 2, unit: 'each' }]
	});
	const curryRecipe = recipe({
		id: 'curry',
		title: 'Spiced lentils',
		cuisine: 'Indian',
		tags: ['spicy'],
		time: 60,
		difficulty: 'Hard',
		ingredients: [{ name: 'lentil', quantity: 1, unit: 'cup' }]
	});
	const pantryItems = [
		pantry('lemons', 2, 'pieces', '2026-10-24'),
		pantry('lentils', 1, 'cup', '2026-10-21')
	];
	const ranked = rankRecipes(
		[curryRecipe, lemonRecipe, disliked, favorite],
		pantryItems,
		preferences({ cuisines: ['Greek'], maxTime: 25 }),
		new Date(2026, 9, 22)
	);
	assert.equal(ranked[0].id, 'lemon');
	assert.ok(
		ranked.findIndex((item) => item.id === 'lemon') <
			ranked.findIndex((item) => item.id === 'curry')
	);
	assert.ok(
		ranked.findIndex((item) => item.id === 'curry') <
			ranked.findIndex((item) => item.id === 'disliked')
	);
});

test('recipe ranking keeps the original order for equal scores', () => {
	const first = recipe({ id: 'first' });
	const second = recipe({ id: 'second' });
	assert.deepEqual(rankRecipes([first, second], [], preferences()), [first, second]);
});

test('learned time affinity favors candidates near a single rated favorite', () => {
	const far = recipe({ id: 'far', time: 120 });
	const near = recipe({ id: 'near', time: 20 });
	const favorite = recipe({ id: 'favorite-time', time: 20, rating: 5 });
	const ranked = rankRecipes(
		[far, near, favorite],
		[],
		preferences({ maxTime: 1000 }),
		new Date(2026, 9, 22)
	);
	assert.ok(
		ranked.findIndex((item) => item.id === 'near') < ranked.findIndex((item) => item.id === 'far')
	);
});

test('transferring merged weekly purchases moves only the checked quantity and links meal deductions safely', () => {
	const pastaRecipe = recipe({
		id: 'pasta',
		servings: 2,
		ingredients: [{ name: 'olive oil', quantity: 2, unit: 'tbsp' }]
	});
	const base = state({
		pantry: [pantry('olive oil', 0.5, 'cup')],
		recipes: [pastaRecipe],
		meals: [{ id: 'wed', date: '2026-10-21', slot: 'Dinner', recipeId: 'pasta', servings: 10 }]
	});
	base.shopping = reconcileShoppingList(
		[],
		buildShoppingList(base.recipes, base.pantry, base.meals),
		'week:2026-10-19'
	);
	assert.equal(base.shopping.length, 1);
	assert.equal(base.shopping[0].unit, 'tbsp');
	assert.equal(base.shopping[0].quantity, 2);

	const shopper = structuredClone(base);
	shopper.shopping[0].checked = true;

	const planner = structuredClone(base);
	planner.meals[0].servings = 16;
	planner.shopping = reconcileShoppingList(
		planner.shopping,
		buildShoppingList(planner.recipes, planner.pantry, planner.meals),
		'week:2026-10-19'
	);

	const merged = mergeKitchenStates(base, shopper, planner);
	const transferred = transferPurchasedItemsToPantry(
		merged.state.pantry,
		merged.state.shopping,
		() => 'unused'
	);
	assert.equal(transferred.length, 1);
	assert.ok(Math.abs(transferred[0].quantity - 0.625) < 0.001);

	assert.equal(clampLeftoverServings(5, 3), 3);
	assert.equal(clampLeftoverServings(-2, 3), 0);
	assert.equal(clampLeftoverServings(Number.NaN, 3), 0);

	const cookedWithDeduction = completeMeal(
		base,
		'wed',
		{ deductPantry: true, leftoverServings: 2 },
		new Date('2026-10-21T18:00:00.000Z')
	);
	assert.deepEqual(cookedWithDeduction.meals[0].pantryDeductions, [
		{ pantryId: 'olive oil-cup', name: 'olive oil', quantity: 0.5, unit: 'cup', category: 'Test' }
	]);

	const cookedWithPurchase = completeMeal(
		shopper,
		'wed',
		{ deductPantry: true, leftoverServings: 2 },
		new Date('2026-10-21T18:00:00.000Z')
	);
	assert.deepEqual(cookedWithPurchase.meals[0].pantryDeductions, [
		{ pantryId: 'olive oil-cup', name: 'olive oil', quantity: 0.5, unit: 'cup', category: 'Test' }
	]);
	assert.deepEqual(cookedWithPurchase.shopping, []);

	const restockedRemote = structuredClone(shopper);
	restockedRemote.pantry[0].quantity = 1.5;
	const mergedWithRestock = mergeKitchenStates(shopper, cookedWithPurchase, restockedRemote);
	assert.deepEqual(mergedWithRestock.conflicts, []);
	assert.equal(mergedWithRestock.state.pantry[0].quantity, 1);
	assert.deepEqual(mergedWithRestock.state.shopping, []);

	const baseWithStrayDeduction = structuredClone(base);
	baseWithStrayDeduction.meals[0].pantryDeductions = [
		{ pantryId: 'olive oil-cup', name: 'olive oil', quantity: 0.5, unit: 'cup' }
	];
	const cookedWithoutDeduction = completeMeal(
		baseWithStrayDeduction,
		'wed',
		{ deductPantry: false, leftoverServings: 2 },
		new Date('2026-10-21T18:00:00.000Z')
	);
	assert.equal(cookedWithoutDeduction.meals[0].pantryDeductions, undefined);
	assert.equal('pantryDeductions' in cookedWithoutDeduction.meals[0], false);
	assert.equal(cookedWithoutDeduction.pantry[0].quantity, base.pantry[0].quantity);
});

test('normalizes diet values case-insensitively across all canonical lowercase options', () => {
	assert.deepEqual(
		DIET_OPTIONS.map((option) => option.value),
		['none', 'vegetarian', 'vegan', 'pescatarian', 'gluten-free', 'dairy-free', 'low-carb']
	);
	assert.equal(normalizeDiet(''), 'none');
	assert.equal(normalizeDiet('A bit of everything'), 'none');
	assert.equal(normalizeDiet('No dietary restriction'), 'none');
	assert.equal(normalizeDiet('Vegetarian'), 'vegetarian');
	assert.equal(normalizeDiet('VEGAN'), 'vegan');
	assert.equal(normalizeDiet('Pescetarian'), 'pescatarian');
	assert.equal(normalizeDiet('Gluten Free'), 'gluten-free');
	assert.equal(normalizeDiet('Dairy-Free'), 'dairy-free');
	assert.equal(normalizeDiet('Low_Carb'), 'low-carb');
});

test('never truncates allergies at 500 characters: 300 filler entries and 2,000-char strings still flag tail peanut conflicts', () => {
	const fillerPool = [
		'kiwi',
		'mango',
		'papaya',
		'pineapple',
		'guava',
		'lychee',
		'persimmon',
		'fig',
		'plum',
		'apricot'
	];
	const threeHundredFillers = Array.from(
		{ length: 300 },
		(_, index) => fillerPool[index % fillerPool.length]
	);
	const longAllergies = `${threeHundredFillers.join(', ')}, peanut`;
	assert.ok(longAllergies.length > 1_800, `expected >1800 chars, got ${longAllergies.length}`);

	const paddedToTwoThousand = `${'kiwi, '.repeat(332)}peanut`;
	assert.equal(paddedToTwoThousand.length, 1_998);

	const pbRecipe = recipe({
		id: 'pb-toast',
		ingredients: [{ name: 'peanut butter', quantity: 2, unit: 'tbsp' }]
	});
	const safeCucumber = recipe({
		id: 'cucumber-salad',
		ingredients: [{ name: 'cucumber', quantity: 1, unit: 'whole' }]
	});

	for (const allergies of [longAllergies, paddedToTwoThousand]) {
		const pbConflict = evaluateRecipeConflicts(pbRecipe, { diet: 'none', allergies });
		assert.equal(pbConflict.hasConflict, true);
		assert.deepEqual(pbConflict.allergenMatches, ['peanut']);
		assert.deepEqual(pbConflict.matchingIngredientIndices, [0]);

		const safeReport = evaluateRecipeConflicts(safeCucumber, { diet: 'none', allergies });
		assert.equal(safeReport.hasConflict, false);
	}
});

test('parses conversational free-text allergies, medical synonyms, parentheticals, and flags unrecognized text', () => {
	assert.deepEqual(parseAllergies('Avoid soy and sesame\npeanuts, tree nuts, or shellfish'), [
		'soy',
		'sesame',
		'peanut',
		'tree nut',
		'shellfish'
	]);
	assert.deepEqual(parseAllergies('none'), []);
	assert.deepEqual(parseAllergies('No known food allergies'), []);

	const peanutDish = recipe({
		id: 'peanut-noodles',
		ingredients: [{ name: 'peanut butter', quantity: 2, unit: 'tbsp' }]
	});
	for (const phrase of [
		'I am allergic to peanuts',
		'severe peanut allergy',
		'peanuts (severe)',
		'deadly anaphylactic reaction to groundnuts'
	]) {
		const report = evaluateRecipeConflicts(peanutDish, { diet: 'none', allergies: phrase });
		assert.equal(report.hasConflict, true, `expected conflict for "${phrase}"`);
		assert.deepEqual(report.allergenMatches, ['peanut']);
		assert.equal(report.unrecognizedAllergens.length, 0);
	}

	const wheatBread = recipe({
		id: 'wheat-bread',
		ingredients: [{ name: 'all-purpose flour', quantity: 2, unit: 'cup' }]
	});
	for (const celiacInput of ['celiac', 'coeliac disease', 'severe celiac']) {
		const report = evaluateRecipeConflicts(wheatBread, { diet: 'none', allergies: celiacInput });
		assert.equal(report.hasConflict, true, `expected gluten conflict for "${celiacInput}"`);
		assert.deepEqual(report.allergenMatches, ['gluten']);
	}

	const creamySoup = recipe({
		id: 'creamy-soup',
		ingredients: [{ name: 'heavy cream', quantity: 1, unit: 'cup' }]
	});
	const lactoseReport = evaluateRecipeConflicts(creamySoup, {
		diet: 'none',
		allergies: 'lactose intolerant'
	});
	assert.equal(lactoseReport.hasConflict, true);
	assert.deepEqual(lactoseReport.allergenMatches, ['dairy']);

	const prawnBowl = recipe({
		id: 'prawn-bowl',
		ingredients: [{ name: 'tiger shrimp', quantity: 8, unit: 'oz' }]
	});
	for (const shellfishSynonym of ['crustaceans', 'molluscs', 'mollusk allergy']) {
		const report = evaluateRecipeConflicts(prawnBowl, {
			diet: 'none',
			allergies: shellfishSynonym
		});
		assert.equal(report.hasConflict, true, `expected shellfish conflict for "${shellfishSynonym}"`);
		assert.deepEqual(report.allergenMatches, ['shellfish']);
	}

	// Unrecognized / unparsed text must warn to check labels rather than silently reporting safe.
	const plainWater = recipe({
		id: 'plain-water',
		ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }]
	});
	for (const unknownText of ['peantus', 'low histamine protocol', 'severe allergy']) {
		const report = evaluateRecipeConflicts(plainWater, { diet: 'none', allergies: unknownText });
		assert.equal(report.hasConflict, true, `expected warning for "${unknownText}"`);
		assert.equal(report.badge, 'Check labels');
		assert.match(report.summary, /allergy text not understood — check labels/i);
	}

	const peaSafe = recipe({
		id: 'pea-safe',
		ingredients: [
			{ name: 'chickpeas', quantity: 1, unit: 'can' },
			{ name: 'peanut butter', quantity: 1, unit: 'tbsp' }
		]
	});
	assert.equal(
		evaluateRecipeConflicts(peaSafe, { diet: 'none', allergies: 'peas' }).hasConflict,
		false
	);

	const squashAndCoconut = recipe({
		id: 'squash-coconut',
		tags: ['vegan', 'dairy-free'],
		ingredients: [
			{ name: 'butternut squash', quantity: 10, unit: 'oz' },
			{ name: 'light coconut milk', quantity: 1, unit: 'cup' },
			{ name: 'eggplant', quantity: 1, unit: 'whole' },
			{ name: 'oyster mushroom', quantity: 4, unit: 'oz' },
			{ name: 'nutmeg', quantity: 0.25, unit: 'tsp' }
		]
	});
	assert.equal(
		evaluateRecipeConflicts(squashAndCoconut, {
			diet: 'vegan',
			allergies: 'tree nuts, dairy, eggs, and shellfish'
		}).hasConflict,
		false
	);

	// Unified singularization aligns -es/-ies plurals, invariant greens, and 3-letter stopwords.
	const stopwordAllergyText =
		'I was diagnosed its reaction has radishes, peaches, chilies, and greens';
	assert.deepEqual(parseAllergies(stopwordAllergyText), ['radish', 'peach', 'chili', 'greens']);

	const radishSalad = recipe({
		id: 'radish-salad',
		ingredients: [{ name: 'sliced radish', quantity: 4, unit: 'each' }]
	});
	const peachCrisp = recipe({
		id: 'peach-crisp',
		ingredients: [{ name: 'ripe peach', quantity: 2, unit: 'each' }]
	});
	const chiliStew = recipe({
		id: 'chili-stew',
		ingredients: [{ name: 'red chili', quantity: 1, unit: 'each' }]
	});
	const collardDish = recipe({
		id: 'collard-dish',
		ingredients: [{ name: 'collard greens', quantity: 1, unit: 'bunch' }]
	});
	const greenBeansDish = recipe({
		id: 'green-beans-dish',
		ingredients: [{ name: 'green beans', quantity: 8, unit: 'oz' }]
	});

	for (const [candidate, allergyInput, expectedStem] of [
		[radishSalad, 'radishes', 'radish'],
		[peachCrisp, 'peaches', 'peach'],
		[chiliStew, 'chilies', 'chili'],
		[collardDish, 'greens', 'greens']
	] as const) {
		const report = evaluateRecipeConflicts(candidate, {
			diet: 'none',
			allergies: allergyInput
		});
		assert.equal(report.hasConflict, true, `expected "${allergyInput}" to flag "${candidate.id}"`);
		assert.deepEqual(report.allergenMatches, [expectedStem]);
		assert.deepEqual(report.unrecognizedAllergens, []);
	}

	const greenBeansReport = evaluateRecipeConflicts(greenBeansDish, {
		diet: 'none',
		allergies: 'greens'
	});
	assert.equal(greenBeansReport.hasConflict, false);
	assert.deepEqual(greenBeansReport.unrecognizedAllergens, []);

	const plainWaterGreensReport = evaluateRecipeConflicts(plainWater, {
		diet: 'none',
		allergies: 'greens'
	});
	assert.equal(plainWaterGreensReport.hasConflict, false);
	assert.deepEqual(plainWaterGreensReport.unrecognizedAllergens, []);

	const rankedSafe = rankRecipes(
		[radishSalad, peachCrisp, chiliStew, collardDish, greenBeansDish],
		[],
		preferences({
			allergies: stopwordAllergyText
		})
	);
	assert.deepEqual(
		rankedSafe.map((item) => item.id),
		['green-beans-dish']
	);
});

test('covers nut/peanut expansions, span-scoped exemptions, seafood/fish species, dairy/egg/gluten/meat gaps, prepared foods, and oats/buckwheat/soba label checks', () => {
	// `nuts` includes peanuts & groundnuts; both `nuts` and `tree nuts` catch bare nuts, nut butter, nut milk, and pesto.
	for (const peanutIngredient of ['peanut butter', 'groundnut oil']) {
		const item = recipe({
			id: 'nut-peanut',
			ingredients: [{ name: peanutIngredient, quantity: 1, unit: 'tbsp' }]
		});
		assert.equal(
			evaluateRecipeConflicts(item, { diet: 'none', allergies: 'nuts' }).hasConflict,
			true,
			`expected "nuts" to flag "${peanutIngredient}"`
		);
	}
	for (const sharedNutIngredient of [
		'chopped nuts',
		'mixed nut butter',
		'nut milk',
		'basil pesto'
	]) {
		const item = recipe({
			id: 'shared-nut',
			ingredients: [{ name: sharedNutIngredient, quantity: 2, unit: 'tbsp' }]
		});
		assert.equal(
			evaluateRecipeConflicts(item, { diet: 'none', allergies: 'nuts' }).hasConflict,
			true,
			`expected "nuts" to flag "${sharedNutIngredient}"`
		);
		assert.equal(
			evaluateRecipeConflicts(item, { diet: 'none', allergies: 'tree nuts' }).hasConflict,
			true,
			`expected "tree nuts" to flag "${sharedNutIngredient}"`
		);
	}

	// Span-scoped exemptions strip only the exempt span ("coconut") and still catch remaining allergens ("almond").
	const coconutAlmondGranola = recipe({
		id: 'coconut-almond',
		ingredients: [{ name: 'coconut almond granola', quantity: 0.5, unit: 'cup' }]
	});
	const granolaTreeNutReport = evaluateRecipeConflicts(coconutAlmondGranola, {
		diet: 'none',
		allergies: 'tree nuts'
	});
	assert.equal(granolaTreeNutReport.hasConflict, true);
	assert.deepEqual(granolaTreeNutReport.allergenMatches, ['tree nut']);

	const coconutAndHeavyCream = recipe({
		id: 'coconut-heavy-cream',
		ingredients: [{ name: 'coconut milk and heavy cream', quantity: 1, unit: 'cup' }]
	});
	assert.equal(
		evaluateRecipeConflicts(coconutAndHeavyCream, { diet: 'dairy-free', allergies: '' })
			.hasConflict,
		true
	);

	// `seafood` maps to fish + shellfish, and expanded fish species flag under fish allergy & vegetarian.
	for (const marineIngredient of [
		'salmon fillet',
		'jumbo shrimp',
		'grouper',
		'grilled eel',
		'sea bass',
		'yellow perch',
		'northern pike',
		'carp',
		'monkfish tail',
		'mahi-mahi'
	]) {
		const dish = recipe({
			id: `seafood-${marineIngredient}`,
			ingredients: [{ name: marineIngredient, quantity: 6, unit: 'oz' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'seafood' }).hasConflict,
			true,
			`expected seafood allergy to flag "${marineIngredient}"`
		);
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'vegetarian', allergies: '' }).hasConflict,
			true,
			`expected vegetarian diet to flag "${marineIngredient}"`
		);
		if (marineIngredient !== 'jumbo shrimp') {
			assert.equal(
				evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'fish' }).hasConflict,
				true,
				`expected fish allergy to flag "${marineIngredient}"`
			);
		}
	}

	// Dairy & egg culinary gaps (including accented crème fraîche, standalone caseinate, and 21 CFR 101.4(d) non-dairy creamer with sodium caseinate).
	for (const dairyItem of [
		'crème fraîche',
		'creme fraiche',
		'brioche buns',
		'vanilla custard',
		'caseinate',
		'sodium caseinate',
		'calcium caseinate',
		'non-dairy creamer (sodium caseinate)',
		'nondairy creamer (sodium caseinate)',
		'non-dairy sodium caseinate',
		'sodium caseinate (non-dairy)'
	]) {
		const dish = recipe({
			id: `dairy-${dairyItem}`,
			ingredients: [{ name: dairyItem, quantity: 2, unit: 'tbsp' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'dairy-free', allergies: '' }).hasConflict,
			true,
			`expected dairy-free to flag "${dairyItem}"`
		);
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'dairy' }).hasConflict,
			true,
			`expected dairy allergy to flag "${dairyItem}"`
		);
		const milkAllergyReport = evaluateRecipeConflicts(dish, {
			diet: 'none',
			allergies: 'milk'
		});
		assert.equal(
			milkAllergyReport.hasConflict,
			true,
			`expected milk allergy to flag "${dairyItem}"`
		);
		assert.deepEqual(milkAllergyReport.allergenMatches, ['dairy']);
		assert.deepEqual(milkAllergyReport.matchingIngredientIndices, [0]);
		assert.equal(milkAllergyReport.badge, 'Allergen alert');
	}
	const plainNonDairyCreamer = recipe({
		id: 'plain-non-dairy-creamer',
		ingredients: [{ name: 'non-dairy creamer', quantity: 2, unit: 'tbsp' }]
	});
	assert.equal(
		evaluateRecipeConflicts(plainNonDairyCreamer, { diet: 'dairy-free', allergies: 'milk' })
			.hasConflict,
		false
	);
	for (const eggItem of ['brioche', 'challah bread', 'pastry custard']) {
		const dish = recipe({
			id: `egg-${eggItem}`,
			ingredients: [{ name: eggItem, quantity: 1, unit: 'slice' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'vegan', allergies: '' }).dietCategories.includes(
				'egg'
			),
			true,
			`expected vegan egg rule to flag "${eggItem}"`
		);
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'eggs' }).hasConflict,
			true,
			`expected egg allergy to flag "${eggItem}"`
		);
	}

	// Gluten baked-goods / dough / batter gaps.
	for (const glutenItem of [
		'pizza dough',
		'burger bun',
		'soft pretzel',
		'puff pastry',
		'sponge cake',
		'chocolate chip cookies',
		'water crackers',
		'pie crust',
		'pork dumplings',
		'buttermilk pancakes',
		'belgian waffles',
		'breakfast cereal'
	]) {
		const dish = recipe({
			id: `gluten-${glutenItem}`,
			ingredients: [{ name: glutenItem, quantity: 1, unit: 'serving' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'gluten-free', allergies: '' }).hasConflict,
			true,
			`expected gluten-free to flag "${glutenItem}"`
		);
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'gluten' }).hasConflict,
			true,
			`expected gluten allergy to flag "${glutenItem}"`
		);
	}

	// Oats, buckwheat, and soba require checking labels unless explicitly certified gluten-free.
	for (const [itemName, expectedLabel] of [
		['rolled oats', 'oats'],
		['oat flour', 'oats'],
		['toasted buckwheat', 'buckwheat'],
		['soba noodles', 'soba']
	] as const) {
		const unlabeled = recipe({
			id: `check-${itemName}`,
			ingredients: [{ name: itemName, quantity: 1, unit: 'cup' }]
		});
		const gfReport = evaluateRecipeConflicts(unlabeled, { diet: 'gluten-free', allergies: '' });
		assert.equal(gfReport.hasConflict, true, `expected check-label conflict for "${itemName}"`);
		assert.deepEqual(gfReport.labelCheckItems, [expectedLabel]);
		assert.match(gfReport.summary, /check label for gluten/i);

		const celiacReport = evaluateRecipeConflicts(unlabeled, {
			diet: 'none',
			allergies: 'celiac'
		});
		assert.equal(celiacReport.hasConflict, true);
		assert.deepEqual(celiacReport.labelCheckItems, [expectedLabel]);

		const certifiedGf = recipe({
			id: `certified-${itemName}`,
			ingredients: [{ name: `gluten-free ${itemName}`, quantity: 1, unit: 'cup' }]
		});
		assert.equal(
			evaluateRecipeConflicts(certifiedGf, { diet: 'gluten-free', allergies: 'celiac' })
				.hasConflict,
			false,
			`expected gluten-free "${itemName}" to pass`
		);
	}

	// Prepared foods with hidden allergens: satay / pad thai sauce (peanut) and hummus (sesame).
	for (const peanutSauce of ['chicken satay', 'satay sauce', 'pad thai sauce']) {
		const dish = recipe({
			id: `prep-${peanutSauce}`,
			ingredients: [{ name: peanutSauce, quantity: 2, unit: 'tbsp' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'peanuts' }).hasConflict,
			true,
			`expected peanut allergy to flag "${peanutSauce}"`
		);
	}
	const hummusPlate = recipe({
		id: 'hummus-plate',
		ingredients: [{ name: 'classic hummus', quantity: 0.5, unit: 'cup' }]
	});
	assert.equal(
		evaluateRecipeConflicts(hummusPlate, { diet: 'none', allergies: 'sesame' }).hasConflict,
		true
	);

	// Vegetarian meat gaps (while keeping plant "celery ribs" safe).
	for (const meatItem of [
		'baby back ribs',
		'chicken liver',
		'braised oxtail',
		'roast rabbit',
		'beef hotdog',
		'beef jerky',
		'lamb mince'
	]) {
		const dish = recipe({
			id: `meat-${meatItem}`,
			ingredients: [{ name: meatItem, quantity: 6, unit: 'oz' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'vegetarian', allergies: '' }).hasConflict,
			true,
			`expected vegetarian to flag "${meatItem}"`
		);
	}
	const celerySnack = recipe({
		id: 'celery-ribs',
		ingredients: [
			{ name: 'celery ribs', quantity: 3, unit: 'stalk' },
			{ name: '2 ribs of celery', quantity: 2, unit: 'stalk' }
		]
	});
	assert.equal(
		evaluateRecipeConflicts(celerySnack, { diet: 'vegetarian', allergies: '' }).hasConflict,
		false
	);

	// Contractions, curly apostrophes, possessives, and framing stopwords must not leak unrecognized tokens.
	const plainCucumber = recipe({
		id: 'plain-cucumber',
		ingredients: [{ name: 'cucumber', quantity: 1, unit: 'whole' }]
	});
	for (const [input, expected] of [
		["I'm allergic to peanuts", ['peanut']],
		['I\u2019m allergic to peanuts', ['peanut']],
		["can't eat dairy", ['dairy']],
		["don't eat shell-fish", ['shellfish']],
		['sea food allergy', ['seafood']],
		["cow's milk allergy", ['dairy']],
		['severe food allergy to tree nuts', ['tree nut']],
		['non-celiac gluten sensitivity', ['gluten']],
		['diagnosed with celiac', ['gluten']]
	] as const) {
		assert.deepEqual(parseAllergies(input), [...expected]);
		assert.equal(
			evaluateRecipeConflicts(plainCucumber, { diet: 'none', allergies: input }).hasConflict,
			false,
			`expected safe cucumber recipe to stay safe for "${input}"`
		);
	}

	// Compound forms & punctuation: mustard seeds -> dijon mustard, peanut butter != dairy butter, egg whites != white wine, za'atar -> sesame.
	const dijonDressing = recipe({
		id: 'dijon-dressing',
		ingredients: [{ name: 'dijon mustard', quantity: 1, unit: 'tbsp' }]
	});
	assert.equal(
		evaluateRecipeConflicts(dijonDressing, { diet: 'none', allergies: 'mustard seeds' })
			.hasConflict,
		true
	);
	const butteredToast = recipe({
		id: 'buttered-toast',
		ingredients: [{ name: 'unsalted butter', quantity: 1, unit: 'tbsp' }]
	});
	assert.equal(
		evaluateRecipeConflicts(butteredToast, { diet: 'none', allergies: 'peanut butter' })
			.hasConflict,
		false
	);
	const whiteWinePan = recipe({
		id: 'white-wine-pan',
		ingredients: [{ name: 'white wine', quantity: 0.5, unit: 'cup' }]
	});
	const mayoDip = recipe({
		id: 'mayo-dip',
		ingredients: [{ name: 'mayonnaise', quantity: 2, unit: 'tbsp' }]
	});
	assert.equal(
		evaluateRecipeConflicts(whiteWinePan, { diet: 'none', allergies: 'egg whites' }).hasConflict,
		false
	);
	assert.equal(
		evaluateRecipeConflicts(mayoDip, { diet: 'none', allergies: 'egg whites' }).hasConflict,
		true
	);
	const zaatarFlatbread = recipe({
		id: 'zaatar',
		ingredients: [{ name: "za'atar spice blend", quantity: 1, unit: 'tbsp' }]
	});
	assert.equal(
		evaluateRecipeConflicts(zaatarFlatbread, { diet: 'none', allergies: 'sesame' }).hasConflict,
		true
	);

	// Recipe tags are scanned for allergens while honoring *-free tags.
	const taggedPeanut = recipe({
		id: 'tagged-peanut',
		tags: ['thai', 'contains-peanuts'],
		ingredients: [{ name: 'rice noodles', quantity: 4, unit: 'oz' }]
	});
	assert.equal(
		evaluateRecipeConflicts(taggedPeanut, { diet: 'none', allergies: 'peanuts' }).hasConflict,
		true
	);
	const taggedPeanutFree = recipe({
		id: 'tagged-peanut-free',
		tags: ['peanut-free', 'nut-free'],
		ingredients: [{ name: 'rice noodles', quantity: 4, unit: 'oz' }]
	});
	assert.equal(
		evaluateRecipeConflicts(taggedPeanutFree, { diet: 'none', allergies: 'peanuts' }).hasConflict,
		false
	);
});

test('scopes negative labels to the exact product or tag phrase without hiding positive allergens elsewhere in the field', () => {
	// 1. Tag `free-range chicken` contains `free` and `chicken` — must still alert for poultry/chicken allergies and vegetarian/vegan diets.
	const freeRangeChickenTagged = recipe({
		id: 'free-range-chicken-tag',
		tags: ['free-range chicken'],
		ingredients: [{ name: 'jasmine rice', quantity: 1, unit: 'cup' }]
	});
	const poultryTagReport = evaluateRecipeConflicts(freeRangeChickenTagged, {
		diet: 'none',
		allergies: 'poultry'
	});
	assert.equal(poultryTagReport.hasConflict, true);
	assert.deepEqual(poultryTagReport.allergenMatches, ['poultry']);
	assert.equal(poultryTagReport.badge, 'Allergen alert');

	const chickenTagReport = evaluateRecipeConflicts(freeRangeChickenTagged, {
		diet: 'none',
		allergies: 'chicken'
	});
	assert.equal(chickenTagReport.hasConflict, true);
	assert.deepEqual(chickenTagReport.allergenMatches, ['chicken']);
	assert.equal(
		evaluateRecipeConflicts(freeRangeChickenTagged, { diet: 'vegetarian', allergies: '' })
			.hasConflict,
		true
	);

	// Unrelated `*-free`, `no-*`, and `without-*` tags must never short-circuit positive allergen matches.
	for (const [tag, allergy] of [
		['cage-free eggs', 'eggs'],
		['fat-free milk', 'dairy'],
		['lactose-free milk', 'dairy'],
		['sugar-free peanut butter', 'peanuts'],
		['gluten-free chicken', 'poultry'],
		['no-bake peanut butter', 'peanuts'],
		['no-knead wheat bread', 'wheat'],
		['without-sugar almond cake', 'tree nuts'],
		['chicken-free-with-turkey', 'poultry'],
		['fish-free-shrimp', 'seafood'],
		['peanut-free-almond-cake', 'nuts']
	] as const) {
		const taggedDish = recipe({
			id: `tag-${tag}`,
			tags: [tag],
			ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }]
		});
		const report = evaluateRecipeConflicts(taggedDish, { diet: 'none', allergies: allergy });
		assert.equal(
			report.hasConflict,
			true,
			`expected tag "${tag}" to raise conflict for "${allergy}"`
		);
	}

	// Exact negated tags remain safe when no positive allergen appears elsewhere.
	for (const [tag, allergy] of [
		['chicken-free', 'poultry'],
		['poultry-free', 'poultry'],
		['no-peanuts', 'peanuts'],
		['without-peanuts', 'peanuts'],
		['free-from-peanuts', 'peanuts'],
		['peanut-and-nut-free', 'nuts'],
		['gluten-and-dairy-free', 'dairy']
	] as const) {
		const safeTagged = recipe({
			id: `safe-tag-${tag}`,
			tags: [tag],
			ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }]
		});
		assert.equal(
			evaluateRecipeConflicts(safeTagged, { diet: 'none', allergies: allergy }).hasConflict,
			false,
			`expected exact negated tag "${tag}" to stay safe for "${allergy}"`
		);
	}

	// 2. Ingredient `vegan fish sauce with shrimp` scopes `vegan` to `fish sauce` and still flags `shrimp` for seafood/shellfish/shrimp/vegetarian/vegan.
	const veganFishSauceWithShrimp = recipe({
		id: 'vegan-fish-sauce-shrimp',
		ingredients: [{ name: 'vegan fish sauce with shrimp', quantity: 2, unit: 'tbsp' }]
	});
	for (const allergy of ['seafood', 'shellfish', 'shrimp'] as const) {
		const report = evaluateRecipeConflicts(veganFishSauceWithShrimp, {
			diet: 'none',
			allergies: allergy
		});
		assert.equal(report.hasConflict, true, `expected "${allergy}" conflict`);
		assert.deepEqual(report.allergenMatches, [allergy]);
		assert.deepEqual(report.matchingIngredientIndices, [0]);
		assert.equal(report.badge, 'Allergen alert');
	}
	for (const diet of ['vegetarian', 'vegan'] as const) {
		const report = evaluateRecipeConflicts(veganFishSauceWithShrimp, { diet, allergies: '' });
		assert.equal(report.hasConflict, true, `expected "${diet}" diet conflict`);
		assert.deepEqual(report.dietCategories, ['seafood']);
		assert.deepEqual(report.matchingIngredientIndices, [0]);
	}
	// Because the fish sauce itself is vegan and shrimp is shellfish (not finfish), a finfish-only allergy stays safe, while standalone `vegan fish sauce` is safe for seafood too.
	assert.equal(
		evaluateRecipeConflicts(veganFishSauceWithShrimp, { diet: 'none', allergies: 'fish' })
			.hasConflict,
		false
	);
	const standaloneVeganFishSauce = recipe({
		id: 'vegan-fish-sauce-only',
		ingredients: [{ name: 'vegan fish sauce', quantity: 1, unit: 'tbsp' }]
	});
	assert.equal(
		evaluateRecipeConflicts(standaloneVeganFishSauce, { diet: 'vegan', allergies: 'seafood' })
			.hasConflict,
		false
	);

	// Additional compound-ingredient exemptions must scope to the modified product phrase only.
	for (const [ingredientName, prefs, expectConflict] of [
		['vegan fish sauce shrimp', { diet: 'none', allergies: 'shellfish' }, true],
		['shrimp in vegan fish sauce', { diet: 'none', allergies: 'seafood' }, true],
		['vegan butter poached lobster', { diet: 'none', allergies: 'dairy' }, false],
		['vegan butter poached lobster', { diet: 'none', allergies: 'shellfish' }, true],
		['gluten-free soy sauce glazed udon', { diet: 'none', allergies: 'gluten' }, true],
		['gluten-free tamari with rolled oats', { diet: 'gluten-free', allergies: '' }, true],
		['rolled oats (certified gluten-free)', { diet: 'gluten-free', allergies: 'celiac' }, false],
		['rolled oats, gluten-free', { diet: 'gluten-free', allergies: 'celiac' }, false],
		['wheat flour and rolled oats (gluten-free)', { diet: 'none', allergies: 'gluten' }, true],
		['butter (vegan optional)', { diet: 'vegan', allergies: 'dairy' }, true],
		['peanut-free granola with roasted peanuts', { diet: 'none', allergies: 'peanuts' }, true],
		['peanut-free almond granola', { diet: 'none', allergies: 'nuts' }, true],
		['non-vegan cheddar cheese', { diet: 'vegan', allergies: 'dairy' }, true],
		['not gluten-free bread', { diet: 'gluten-free', allergies: 'gluten' }, true],
		['non-dairy creamer (sodium caseinate)', { diet: 'none', allergies: 'milk' }, true],
		['nondairy creamer - sodium caseinate', { diet: 'none', allergies: 'milk' }, true],
		['caseinate-free non-dairy creamer', { diet: 'none', allergies: 'milk' }, false]
	] as const) {
		const dish = recipe({
			id: `scoped-${ingredientName}`,
			ingredients: [{ name: ingredientName, quantity: 1, unit: 'serving' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, prefs).hasConflict,
			expectConflict,
			`unexpected conflict result for "${ingredientName}" with ${JSON.stringify(prefs)}`
		);
	}
});

test('evaluates deterministic meat, poultry, seafood, dairy, egg, honey, gluten, and carb rules', () => {
	const steakBowl = recipe({
		id: 'steak',
		ingredients: [
			{ name: 'ribeye steak', quantity: 8, unit: 'oz' },
			{ name: 'green beans', quantity: 6, unit: 'oz' },
			{ name: 'rice vinegar', quantity: 1, unit: 'tbsp' }
		]
	});
	assert.deepEqual(
		evaluateRecipeConflicts(steakBowl, { diet: 'vegetarian', allergies: '' }).dietCategories,
		['meat']
	);
	assert.deepEqual(
		evaluateRecipeConflicts(steakBowl, { diet: 'pescatarian', allergies: '' }).dietCategories,
		['meat']
	);
	assert.equal(
		evaluateRecipeConflicts(steakBowl, { diet: 'low-carb', allergies: '' }).hasConflict,
		false
	);

	const goatCheeseEgg = recipe({
		id: 'frittata',
		ingredients: [
			{ name: 'eggs', quantity: 3, unit: 'whole' },
			{ name: 'goat cheese', quantity: 2, unit: 'oz' },
			{ name: 'raw honey', quantity: 1, unit: 'tsp' }
		]
	});
	assert.equal(
		evaluateRecipeConflicts(goatCheeseEgg, { diet: 'vegetarian', allergies: '' }).hasConflict,
		false
	);
	assert.deepEqual(
		evaluateRecipeConflicts(goatCheeseEgg, { diet: 'vegan', allergies: '' }).dietCategories,
		['dairy', 'egg', 'honey']
	);
	assert.deepEqual(
		evaluateRecipeConflicts(goatCheeseEgg, { diet: 'dairy-free', allergies: '' }).dietCategories,
		['dairy']
	);

	const orzo = seedRecipes.find((item) => item.id === 'lemon-chickpea-orzo')!;
	const orzoGluten = evaluateRecipeConflicts(orzo, { diet: 'Gluten-Free', allergies: '' });
	assert.equal(orzoGluten.hasConflict, true);
	assert.deepEqual(orzoGluten.dietCategories, ['gluten']);
	assert.deepEqual(orzoGluten.matchingIngredientIndices, [0]);

	const orzoLowCarb = evaluateRecipeConflicts(orzo, { diet: 'low-carb', allergies: '' });
	assert.equal(orzoLowCarb.hasConflict, true);
	assert.deepEqual(orzoLowCarb.dietCategories, ['carb']);
});

test('Mediterranean vegan For you ranking excludes chicken, salmon, feta, yogurt, and parmesan recipes', () => {
	const ranked = rankRecipes(
		seedRecipes,
		[],
		preferences({ cuisines: ['Mediterranean'], diet: 'Vegan', allergies: '' }),
		new Date(2026, 9, 22)
	);
	const ids = ranked.map((item) => item.id);
	assert.deepEqual(ids.sort(), ['coconut-red-lentil-dal', 'maple-chili-tofu']);
	for (const excluded of [
		'lemon-herb-chicken',
		'sesame-salmon-bowls',
		'tomato-butter-beans',
		'lemon-chickpea-orzo',
		'roasted-veg-farro',
		'chicken-shawarma-wraps'
	]) {
		assert.equal(ids.includes(excluded), false, `expected ${excluded} to be excluded`);
	}
});

test('avoiding soy and sesame excludes maple-chili-tofu and sesame-salmon-bowls from For you while search/saved can inspect conflicts', () => {
	const userPrefs = preferences({ diet: 'none', allergies: 'soy and sesame' });
	const ranked = rankRecipes(seedRecipes, [], userPrefs, new Date(2026, 9, 22));
	const ids = ranked.map((item) => item.id);
	assert.equal(ids.includes('maple-chili-tofu'), false);
	assert.equal(ids.includes('sesame-salmon-bowls'), false);
	assert.equal(ids.length, seedRecipes.length - 2);

	const withConflicts = rankRecipes(seedRecipes, [], userPrefs, new Date(2026, 9, 22), {
		includeConflicts: true
	});
	assert.equal(withConflicts.length, seedRecipes.length);
	const tofuReport = evaluateRecipeConflicts(
		seedRecipes.find((item) => item.id === 'maple-chili-tofu')!,
		userPrefs
	);
	assert.equal(tofuReport.hasConflict, true);
	assert.deepEqual(tofuReport.allergenMatches, ['soy', 'sesame']);
	assert.deepEqual(tofuReport.matchingIngredientIndices, [0, 4, 8]);
});

test('schedulePlannedMeal rejects missing recipes without creating orphaned meal entries', () => {
	const existingRecipe = recipe({
		id: 'tacos',
		ingredients: [{ name: 'lime', quantity: 2, unit: 'each' }]
	});
	const initial = state({ recipes: [existingRecipe] });

	const missing = schedulePlannedMeal(initial, {
		id: 'meal-1',
		recipeId: 'removed-recipe',
		date: '2026-10-22',
		slot: 'Dinner',
		servings: 2
	});
	assert.equal(missing.status, 'missing-recipe');
	assert.equal(missing.state, initial);
	assert.equal(missing.state.meals.length, 0);
	assert.equal(missing.state.shopping.length, 0);

	const scheduled = schedulePlannedMeal(initial, {
		id: 'meal-2',
		recipeId: 'tacos',
		date: '2026-10-22',
		slot: 'Dinner',
		servings: 100
	});
	assert.equal(scheduled.status, 'scheduled');
	assert.equal(scheduled.state.meals.length, 1);
	assert.equal(scheduled.state.meals[0].recipeId, 'tacos');
	assert.equal(scheduled.state.meals[0].servings, 100);
	assert.equal(scheduled.state.shopping.length, 1);
	assert.equal(scheduled.state.shopping[0].quantity, 100);

	const outOfRange = schedulePlannedMeal(initial, {
		id: 'meal-3',
		recipeId: 'tacos',
		date: '2026-10-22',
		slot: 'Dinner',
		servings: 10_001
	});
	assert.equal(outOfRange.status, 'invalid-servings');
	assert.equal(outOfRange.state, initial);
});

test('savePlannedMealChanges and cookPlannedMeal guard concurrently completed or removed meals', () => {
	const plannedRecipe = recipe({
		id: 'stew',
		servings: 2,
		ingredients: [{ name: 'olive oil', quantity: 2, unit: 'tbsp' }]
	});
	const openState = state({
		pantry: [pantry('olive oil', 1, 'cup')],
		recipes: [plannedRecipe],
		meals: [{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'stew', servings: 2 }]
	});

	const firstCook = cookPlannedMeal(
		openState,
		{ mealId: 'dinner', deductPantry: true, leftoverServings: 1 },
		new Date('2026-10-22T19:00:00.000Z')
	);
	assert.equal(firstCook.status, 'cooked');
	const completedSnapshot = structuredClone(firstCook.state);
	assert.equal(completedSnapshot.meals[0].completedAt, '2026-10-22T19:00:00.000Z');
	assert.equal(completedSnapshot.meals[0].leftoverServings, 1);
	assert.ok(Math.abs(completedSnapshot.pantry[0].quantity - 0.875) < 0.001);

	// Concurrent edit attempt on an already-cooked meal produces zero mutations:
	const editCompleted = savePlannedMealChanges(firstCook.state, {
		mealId: 'dinner',
		date: '2026-10-24',
		slot: 'Lunch',
		servings: 6
	});
	assert.equal(editCompleted.status, 'completed');
	assert.equal(editCompleted.state, firstCook.state);
	assert.deepEqual(editCompleted.state, completedSnapshot);

	// Concurrent cook attempt on an already-cooked meal produces zero mutations:
	const recookCompleted = cookPlannedMeal(
		firstCook.state,
		{ mealId: 'dinner', deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-22T20:00:00.000Z')
	);
	assert.equal(recookCompleted.status, 'completed');
	assert.equal(recookCompleted.state, firstCook.state);
	assert.deepEqual(recookCompleted.state, completedSnapshot);

	// Concurrent edit/cook attempt on a deleted meal produces zero mutations:
	const deletedMealState = { ...openState, meals: [] };
	const editMissing = savePlannedMealChanges(deletedMealState, {
		mealId: 'dinner',
		date: '2026-10-23',
		slot: 'Dinner',
		servings: 2
	});
	assert.equal(editMissing.status, 'missing');
	assert.equal(editMissing.state, deletedMealState);

	const cookMissing = cookPlannedMeal(deletedMealState, {
		mealId: 'dinner',
		deductPantry: true,
		leftoverServings: 0
	});
	assert.equal(cookMissing.status, 'missing');
	assert.equal(cookMissing.state, deletedMealState);

	// Updating an open planned meal works normally and reconciles shopping:
	const rescheduled = savePlannedMealChanges(openState, {
		mealId: 'dinner',
		date: '2026-10-29',
		slot: 'Lunch',
		servings: 4
	});
	assert.equal(rescheduled.status, 'updated');
	assert.equal(rescheduled.state.meals[0].date, '2026-10-29');
	assert.equal(rescheduled.state.meals[0].slot, 'Lunch');
	assert.equal(rescheduled.state.meals[0].servings, 4);
});

test('preserves parity across span exemptions, compound qualifiers, two-word allergens, and diet scoring', () => {
	// 1. Span exemptions match both raw and plural/singular token spans without masking real allergens.
	const spanSafeDish = recipe({
		id: 'span-exempt-safe',
		ingredients: [
			{ name: 'roasted sweet potatoes', quantity: 2, unit: 'cup' },
			{ name: 'cracked black peppercorns', quantity: 1, unit: 'tsp' },
			{ name: 'acorn squash', quantity: 1, unit: 'whole' },
			{ name: 'cocoa butter', quantity: 1, unit: 'tbsp' },
			{ name: 'butternut squash', quantity: 1, unit: 'cup' },
			{ name: 'charred eggplants', quantity: 2, unit: 'cup' }
		]
	});
	assert.equal(
		evaluateRecipeConflicts(spanSafeDish, {
			diet: 'dairy-free',
			allergies: 'corn and eggs'
		}).hasConflict,
		false
	);
	assert.equal(
		evaluateRecipeConflicts(
			recipe({
				id: 'span-exempt-nightshade-safe',
				ingredients: [
					{ name: 'roasted sweet potatoes', quantity: 2, unit: 'cup' },
					{ name: 'cracked black peppercorns', quantity: 1, unit: 'tsp' }
				]
			}),
			{ diet: 'none', allergies: 'nightshades' }
		).hasConflict,
		false
	);
	assert.equal(
		evaluateRecipeConflicts(
			recipe({
				id: 'span-exempt-mixed-conflict',
				ingredients: [
					{ name: 'roasted sweet potatoes', quantity: 2, unit: 'cup' },
					{ name: 'diced bell peppers', quantity: 1, unit: 'cup' }
				]
			}),
			{ diet: 'none', allergies: 'nightshades' }
		).hasConflict,
		true
	);

	// 2. Compound qualifiers preserve STANDALONE_QUALIFIER_IGNORE, low-carb, QUALIFIER_DISQUALIFIERS, not/non breaks, and <word>-free precedence.
	for (const [ingredientName, prefs, expectConflict] of [
		[
			'yogurt (certified 100% plant-based and dairy-free)',
			{ diet: 'vegan', allergies: 'milk' },
			false
		],
		['granola (verified tree nut free)', { diet: 'none', allergies: 'tree nuts' }, false],
		['bread (low-carb, gluten-free)', { diet: 'low-carb', allergies: 'gluten' }, false],
		['milk (optional free)', { diet: 'dairy-free', allergies: 'milk' }, true],
		['milk (vegan free)', { diet: 'vegan', allergies: 'milk' }, true],
		[
			'dairy-free vegan free-from-soy organic local cheddar cheese',
			{ diet: 'dairy-free', allergies: 'dairy' },
			false
		],
		[
			'dairy-free vegan free-range organic local heritage roast chicken',
			{ diet: 'vegetarian', allergies: 'poultry' },
			true
		],
		['dairy-free non-vegan cheddar cheese', { diet: 'vegan', allergies: 'dairy' }, true]
	] as const) {
		const dish = recipe({
			id: `qualifier-${ingredientName}`,
			nutrition: {
				calories: 220,
				fat: 8,
				saturatedFat: 2,
				sodium: 180,
				carbs: 12,
				fiber: 4,
				sugar: 2,
				protein: 10
			},
			ingredients: [{ name: ingredientName, quantity: 1, unit: 'serving' }]
		});
		assert.equal(
			evaluateRecipeConflicts(dish, prefs).hasConflict,
			expectConflict,
			`unexpected compound qualifier result for "${ingredientName}"`
		);
	}

	// 3. Two-word allergens, rawJoined before SECONDARY_MODIFIER_WORDS, TRAILING_FORM_WORDS, and KNOWN_CULINARY_TERMS indexing.
	assert.deepEqual(
		parseAllergies('sea food, milk protein, almond extract, fresh pine nuts, toasted cumin seeds'),
		['seafood', 'dairy', 'almond', 'pine nut', 'cumin']
	);
	assert.deepEqual(parseAllergies('pine nuts soy sauce fennel seeds cumin seeds'), [
		'pine nut',
		'soy sauce',
		'fennel seed',
		'cumin'
	]);

	const neutralWater = recipe({
		id: 'neutral-water',
		ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }]
	});
	assert.deepEqual(
		evaluateRecipeConflicts(neutralWater, {
			diet: 'none',
			allergies: 'tahini, farro, pomegranate, sodium caseinate'
		}).unrecognizedAllergens,
		[]
	);
	assert.deepEqual(
		evaluateRecipeConflicts(neutralWater, {
			diet: 'none',
			allergies: 'zxqnonexistentallergen'
		}).unrecognizedAllergens,
		['zxqnonexistentallergen']
	);

	// 4. Diet normalization and folded tag/difficulty scoring parity.
	assert.equal(normalizeDiet('  Gluten_Free  '), 'gluten-free');
	assert.equal(normalizeDiet('Pescétarian'), 'pescatarian');

	const ratedVeganMediterranean = recipe({
		id: 'rated-vegan-med',
		cuisine: 'Mediterranean',
		difficulty: 'Moderate',
		rating: 5,
		tags: ['Vegan', 'Sheet-Pan'],
		ingredients: [{ name: 'chickpeas', quantity: 1, unit: 'cup' }]
	});
	const matchingCandidate = recipe({
		id: 'candidate-matching-tag',
		cuisine: 'Mediterranean',
		difficulty: 'Medium',
		tags: ['vegan', 'sheet-pan'],
		ingredients: [{ name: 'lentils', quantity: 1, unit: 'cup' }]
	});
	const plainCandidate = recipe({
		id: 'candidate-plain',
		cuisine: 'Mediterranean',
		difficulty: 'Easy',
		tags: ['quick'],
		ingredients: [{ name: 'lentils', quantity: 1, unit: 'cup' }]
	});
	const conflictingCandidate = recipe({
		id: 'candidate-conflicting-tag',
		cuisine: 'Mediterranean',
		difficulty: 'Moderate',
		tags: ['Contains-Dairy', 'sheet-pan'],
		ingredients: [{ name: 'lentils', quantity: 1, unit: 'cup' }]
	});

	const scored = rankRecipes(
		[conflictingCandidate, plainCandidate, matchingCandidate, ratedVeganMediterranean],
		[],
		preferences({
			cuisines: ['Mediterranean'],
			complexity: 'Moderate',
			diet: 'Dairy-Free',
			allergies: ''
		}),
		new Date(2026, 9, 22),
		{ includeConflicts: true }
	);
	assert.deepEqual(
		scored.map((item) => item.id),
		['rated-vegan-med', 'candidate-matching-tag', 'candidate-plain', 'candidate-conflicting-tag']
	);

	const pantryRanked = rankPantryRecipes(
		[conflictingCandidate, matchingCandidate],
		[pantry('lentils', 1, 'cup')],
		preferences({ diet: 'dairy-free', allergies: '' }),
		undefined,
		new Date(2026, 9, 22)
	);
	assert.deepEqual(
		pantryRanked.map((item) => item.id),
		['candidate-matching-tag', 'candidate-conflicting-tag']
	);
});

test('indexed conflict phrases and single-pass tokenization preserve exact RecipeConflictReport parity and sub-100ms throughput across 250 recipes', () => {
	// 1. Ordering parity when ingredient token order differs from disallowedCategories and parsedAllergens order.
	const multiReasonDish = recipe({
		id: 'multi-reason-ordering',
		tags: ['contains-shellfish', 'free-range chicken'],
		ingredients: [
			{ name: 'honey glazed sesame roasted peanuts with butter', quantity: 2, unit: 'tbsp' },
			{ name: 'vegan fish sauce with shrimp', quantity: 1, unit: 'tbsp' },
			{
				name: 'non-dairy creamer (sodium caseinate, whey, casein, lactose)',
				quantity: 1,
				unit: 'tbsp'
			},
			{ name: 'rolled oats and buckwheat soba', quantity: 1, unit: 'cup' },
			{
				name: 'gluten-free rolled oats, gluten-free buckwheat, gluten-free soba',
				quantity: 1,
				unit: 'cup'
			}
		]
	});
	const complexPrefs = {
		diet: 'vegan',
		allergies: 'peanuts, sesame, milk, celiac, severe allergy'
	};
	const firstReport = evaluateRecipeConflicts(multiReasonDish, complexPrefs);
	assert.deepEqual(firstReport, {
		hasConflict: true,
		diet: 'vegan',
		dietLabel: 'Vegan',
		dietCategories: ['poultry', 'seafood', 'dairy', 'honey'],
		allergenMatches: ['peanut', 'sesame', 'dairy'],
		labelCheckItems: ['oats', 'buckwheat', 'soba'],
		unrecognizedAllergens: ['severe allergy'],
		matchingIngredientIndices: [0, 1, 2, 3],
		ingredientReasons: {
			0: ['dairy', 'honey', 'avoided: peanut', 'avoided: sesame', 'avoided: dairy'],
			1: ['seafood'],
			2: ['dairy', 'avoided: dairy'],
			3: ['check label: oats', 'check label: buckwheat', 'check label: soba']
		},
		badge: 'Diet & allergen alert',
		summary:
			'Conflicts with Vegan (poultry, seafood, dairy, honey) · Contains avoided peanut, sesame, dairy · Check label for gluten (oats, buckwheat, soba) · Allergy text not understood — check labels'
	});

	// Mutating returned report fields or parseAllergies arrays must never corrupt cached preference compilation.
	const expectedSnapshot = structuredClone(firstReport);
	firstReport.dietCategories.push('meat');
	firstReport.allergenMatches.push('soy');
	firstReport.labelCheckItems.push('barley');
	firstReport.unrecognizedAllergens.push('mutated');
	firstReport.matchingIngredientIndices.push(99);
	firstReport.ingredientReasons[0].push('mutated');
	parseAllergies(complexPrefs.allergies).push('mutated');
	assert.deepEqual(evaluateRecipeConflicts(multiReasonDish, complexPrefs), expectedSnapshot);

	// 2. Bounded allergen matcher cache stays accurate across >1,200 arbitrary allergy edits.
	const tailTargetDish = recipe({
		id: 'bounded-cache-tail',
		ingredients: [{ name: 'roasted peanuts', quantity: 1, unit: 'cup' }]
	});
	for (let editIndex = 0; editIndex < 1_200; editIndex++) {
		const res = evaluateRecipeConflicts(tailTargetDish, {
			diet: 'none',
			allergies: `syntheticallergen${editIndex}`
		});
		assert.equal(res.hasConflict, true);
		assert.deepEqual(res.unrecognizedAllergens, [`syntheticallergen${editIndex}`]);
	}
	assert.deepEqual(evaluateRecipeConflicts(multiReasonDish, complexPrefs), expectedSnapshot);

	// 3. 250-recipe collection with 2,000-character allergies: parity + sub-100ms runtime bound.
	const twoThousandCharAllergies = `${'kiwi, '.repeat(328)}mango, soy, sesame, milk, peanut`;
	assert.equal(twoThousandCharAllergies.length, discoveryMod.MAX_ALLERGIES_LENGTH);
	assert.ok(twoThousandCharAllergies.endsWith('soy, sesame, milk, peanut'));

	const recipes250 = Array.from({ length: 250 }, (_, index) => {
		const base = seedRecipes[index % seedRecipes.length];
		return recipe({
			...base,
			id: `${base.id}-${index}`,
			tags: [...base.tags, index % 9 === 0 ? 'free-range chicken' : 'peanut-and-nut-free'],
			ingredients: [
				...base.ingredients,
				...(index === 249 ? [{ name: 'crunchy peanut butter', quantity: 2, unit: 'tbsp' }] : []),
				...(index % 17 === 0
					? [{ name: 'non-dairy creamer (sodium caseinate)', quantity: 1, unit: 'tbsp' }]
					: []),
				...(index % 19 === 0 ? [{ name: 'rolled oats', quantity: 0.5, unit: 'cup' }] : [])
			]
		});
	});

	const stockedPantry = [
		pantry('red lentils', 4, 'cup'),
		pantry('olive oil', 2, 'cup'),
		pantry('garlic', 6, 'clove')
	];
	const benchmarkNow = new Date(2026, 9, 22);
	const benchmarkPrefs = preferences({
		cuisines: ['Mediterranean', 'Japanese'],
		diet: 'vegan',
		allergies: twoThousandCharAllergies
	});

	// Warm up V8 JIT and verify exact report semantics on key rows in the 250-recipe set.
	const warmupRanked = rankRecipes(recipes250, stockedPantry, benchmarkPrefs, benchmarkNow, {
		includeConflicts: true
	});
	const warmupPantryRanked = rankPantryRecipes(
		recipes250,
		stockedPantry,
		benchmarkPrefs,
		undefined,
		benchmarkNow
	);
	assert.equal(warmupRanked.length, 250);
	assert.ok(warmupPantryRanked.length > 0);
	assert.equal(evaluateRecipeConflicts(warmupRanked[0], benchmarkPrefs).hasConflict, false);

	const tailRecipeReport = evaluateRecipeConflicts(recipes250[249], benchmarkPrefs);
	assert.equal(tailRecipeReport.hasConflict, true);
	assert.ok(tailRecipeReport.allergenMatches.includes('peanut'));

	const caseinateRecipeReport = evaluateRecipeConflicts(recipes250[17], benchmarkPrefs);
	assert.equal(caseinateRecipeReport.hasConflict, true);
	assert.ok(caseinateRecipeReport.dietCategories.includes('dairy'));
	assert.ok(caseinateRecipeReport.allergenMatches.includes('dairy'));

	const glutenFreePrefs = preferences({
		diet: 'gluten-free',
		allergies: twoThousandCharAllergies
	});
	evaluateRecipeConflicts(recipes250[19], glutenFreePrefs);

	const conflictStartMs = performance.now();
	const conflictReports = recipes250.map((item) => evaluateRecipeConflicts(item, benchmarkPrefs));
	const rankedForDiscover = rankRecipes(recipes250, stockedPantry, benchmarkPrefs, benchmarkNow, {
		includeConflicts: true
	});
	const elapsedMs = performance.now() - conflictStartMs;

	assert.equal(conflictReports.length, 250);
	assert.deepEqual(
		rankedForDiscover.map((item) => item.id),
		warmupRanked.map((item) => item.id)
	);
	assert.ok(
		elapsedMs < 100,
		`expected 250-recipe vegan + 2,000-char allergy evaluation and ranking under 100ms, got ${elapsedMs.toFixed(2)}ms`
	);
});

test('editing a recipe refreshes scheduled weeks and existing recipe scopes independently while keeping manual and checked rows', () => {
	const now = new Date('2026-10-22T12:00:00Z');
	const pasta = recipe({
		id: 'pasta',
		servings: 2,
		saved: true,
		ingredients: [{ name: 'olive oil', quantity: 2, unit: 'tbsp' }]
	});
	const initial = state({
		pantry: [pantry('olive oil', 1, 'tbsp')],
		recipes: [pasta],
		meals: [{ id: 'dinner', date: '2026-10-23', slot: 'Dinner', recipeId: 'pasta', servings: 4 }],
		shopping: [
			shopping('manual-salt', 'kosher salt', 1, 'box', false),
			shopping('other-recipe', 'lemon', 2, 'each', false, 'recipe:other'),
			shopping('week-bought', 'olive oil', 1, 'tbsp', true, 'week:2026-10-19'),
			shopping('week-open', 'olive oil', 2, 'tbsp', false, 'week:2026-10-19'),
			shopping('recipe-bought', 'olive oil', 1, 'tbsp', true, 'recipe:pasta')
		]
	});

	const edited = saveEditedRecipe(
		initial,
		{
			...pasta,
			servings: 4,
			rating: 5,
			ingredients: [
				{ name: 'olive oil', quantity: 6, unit: 'tbsp' },
				{ name: 'garlic', quantity: 4, unit: 'clove' }
			]
		},
		now
	);

	const updatedRecipe = edited.recipes[0];
	assert.equal(updatedRecipe.nutritionStale, true);
	assert.equal(updatedRecipe.saved, true);
	assert.equal(edited.preferences.ratings?.pasta, 5);

	// Planned meal for 4 servings needs 6 tbsp oil - 1 tbsp pantry - 1 tbsp checked = 4 tbsp, plus 4 garlic cloves.
	const weekItems = edited.shopping.filter((item) => item.sourceKey === 'week:2026-10-19');
	assert.equal(weekItems.find((item) => item.checked && item.name === 'olive oil')?.quantity, 1);
	assert.equal(weekItems.find((item) => !item.checked && item.name === 'olive oil')?.quantity, 4);
	assert.equal(weekItems.find((item) => !item.checked && item.name === 'garlic')?.quantity, 4);

	// Existing recipe:pasta scope uses edited recipe.servings (4) independently without cross-scope deduplication.
	const recipeItems = edited.shopping.filter((item) => item.sourceKey === 'recipe:pasta');
	assert.equal(recipeItems.find((item) => item.checked && item.name === 'olive oil')?.quantity, 1);
	assert.equal(recipeItems.find((item) => !item.checked && item.name === 'olive oil')?.quantity, 4);
	assert.equal(recipeItems.find((item) => !item.checked && item.name === 'garlic')?.quantity, 4);

	// Manual and other recipe scopes remain untouched.
	assert.ok(edited.shopping.some((item) => item.id === 'manual-salt'));
	assert.ok(edited.shopping.some((item) => item.id === 'other-recipe'));

	// Editing a recipe with no existing recipe:<id> scope does not create recipe:<id> rows.
	const withoutRecipeScope = upsertRecipe(
		state({ recipes: [pasta] }),
		{ ...pasta, servings: 4 },
		now
	);
	assert.equal(withoutRecipeScope.shopping.length, 0);
	assert.equal(recipeNeedsNutritionRefresh(pasta, { ...pasta, title: 'Renamed' }), false);
	assert.equal(recipeNeedsNutritionRefresh(pasta, { ...pasta, servings: 4 }), true);

	// Updating quantities alongside non-zero nutrition clears nutritionStale.
	const combinedUpsert = upsertRecipe(
		state({ recipes: [{ ...pasta, nutritionStale: true }] }),
		{
			...pasta,
			servings: 4,
			nutrition: { ...pasta.nutrition, calories: 610, protein: 26 }
		},
		now
	);
	assert.equal(combinedUpsert.recipes[0].nutritionStale, false);

	// preserveNutritionStale keeps pre-computed staleness from 3-way merge intact.
	const preservedStale = saveEditedRecipe(
		state({ recipes: [pasta] }),
		{
			...pasta,
			nutrition: { ...pasta.nutrition, calories: 610, protein: 26 },
			nutritionStale: true
		},
		now,
		{ preserveNutritionStale: true }
	);
	assert.equal(preservedStale.recipes[0].nutritionStale, true);

	// Untouched zero-macro non-manual fixtures keep nutritionStale undefined.
	const zeroNonManual = recipe({
		id: 'zero-fixture',
		provenance: 'web-import',
		nutrition: {
			calories: 0,
			fat: 0,
			saturatedFat: 0,
			sodium: 0,
			carbs: 0,
			fiber: 0,
			sugar: 0,
			protein: 0
		}
	});
	delete zeroNonManual.nutritionStale;
	const untouchedZero = upsertRecipe(
		state({ recipes: [zeroNonManual] }),
		{ ...zeroNonManual, title: 'Renamed Zero Fixture' },
		now
	);
	assert.equal(untouchedZero.recipes[0].nutritionStale, undefined);
});

test('unsaved recipes open for manual editing and save cleanly to the collection', () => {
	const unsaved = recipe({
		id: 'draft-risotto',
		title: 'Mushroom risotto',
		saved: false,
		ingredients: [{ name: 'arborio rice', quantity: 1, unit: 'cup' }],
		steps: ['Toast rice', 'Simmer with stock']
	});
	const initial = state({ recipes: [unsaved] });

	const draft = recipeForEdit(initial, 'draft-risotto');
	assert.ok(draft);
	assert.equal(draft.saved, false);
	draft.title = 'Herbed mushroom risotto';
	draft.ingredients[0].quantity = 2;
	assert.equal(initial.recipes[0].title, 'Mushroom risotto');
	assert.equal(initial.recipes[0].ingredients[0].quantity, 1);

	const savedState = saveEditedRecipe(initial, draft, new Date('2026-10-22T12:00:00Z'));
	assert.equal(savedState.recipes[0].saved, true);
	assert.equal(savedState.recipes[0].title, 'Herbed mushroom risotto');
	assert.equal(savedState.recipes[0].nutritionStale, true);
	assert.equal(recipeForEdit(initial, 'missing'), null);
});

test('UI workflows and Basil commands produce identical shopping and kitchen state across recipe and meal lifecycles', () => {
	const now = new Date('2026-10-22T12:00:00Z');
	const stew = recipe({
		id: 'stew',
		title: 'Bean stew',
		servings: 2,
		saved: true,
		ingredients: [
			{ name: 'carrot', quantity: 4, unit: 'each' },
			{ name: 'onion', quantity: 2, unit: 'each' }
		],
		steps: ['Simmer']
	});
	const base = state({
		pantry: [pantry('carrot', 1, 'each')],
		recipes: [stew],
		shopping: [
			shopping('manual', 'bread', 1, 'loaf', false),
			shopping('recipe-stew', 'carrot', 3, 'each', false, 'recipe:stew')
		]
	});

	// 1. Schedule a meal into an empty week.
	const scheduledMeal = {
		id: 'dinner-1',
		date: '2026-10-23',
		slot: 'Dinner' as const,
		recipeId: 'stew',
		servings: 2
	};
	const uiScheduled = upsertMeal(base, scheduledMeal, now);
	const basilScheduled = applyButlerCommands(
		base,
		[{ type: 'meal.upsert', meal: scheduledMeal }],
		now
	).state;
	assert.deepEqual(uiScheduled, basilScheduled);
	assert.equal(weekStartForDate('2026-10-23'), '2026-10-19');
	assert.ok(uiScheduled.shopping.some((item) => item.sourceKey === 'week:2026-10-19'));

	// 2. Edit the recipe (updates both week:2026-10-19 and recipe:stew).
	const revisedStew = {
		...stew,
		servings: 4,
		ingredients: [
			{ name: 'carrot', quantity: 6, unit: 'each' },
			{ name: 'celery', quantity: 2, unit: 'each' }
		]
	};
	const uiEdited = saveEditedRecipe(uiScheduled, revisedStew, now);
	const basilEdited = applyButlerCommands(
		basilScheduled,
		[{ type: 'recipe.upsert', recipe: { ...revisedStew, saved: true } }],
		now
	).state;
	assert.deepEqual(uiEdited, basilEdited);

	// 3. Move the planned meal to next week (clears old week, populates new week).
	const movedMeal = { ...scheduledMeal, date: '2026-10-28', servings: 4 };
	const uiMoved = upsertMeal(uiEdited, movedMeal, now);
	const basilMoved = applyButlerCommands(
		basilEdited,
		[{ type: 'meal.upsert', meal: movedMeal }],
		now
	).state;
	assert.deepEqual(uiMoved, basilMoved);
	assert.equal(
		uiMoved.shopping.some((item) => item.sourceKey === 'week:2026-10-19'),
		false
	);
	assert.ok(uiMoved.shopping.some((item) => item.sourceKey === 'week:2026-10-26'));

	// 4. Complete the meal (preserves completion if re-upserted, clears completed week's shopping).
	const uiCompleted = completeMeal(
		uiMoved,
		movedMeal.id,
		{ deductPantry: true, leftoverServings: 1 },
		now
	);
	const basilCompleted = applyButlerCommands(
		basilMoved,
		[{ type: 'meal.complete', id: movedMeal.id, deductPantry: true, leftoverServings: 1 }],
		now
	).state;
	assert.deepEqual(uiCompleted, basilCompleted);
	assert.equal(
		uiCompleted.shopping.some((item) => item.sourceKey === 'week:2026-10-26'),
		false
	);
	const preservedCompletion = upsertMeal(uiCompleted, { ...movedMeal, slot: 'Lunch' }, now);
	assert.equal(preservedCompletion.meals[0].completedAt, now.toISOString());
	assert.equal(preservedCompletion.meals[0].leftoverServings, 1);
	const clampedLeftovers = upsertMeal(
		preservedCompletion,
		{ ...preservedCompletion.meals[0], servings: 3, leftoverServings: 9 },
		now
	);
	assert.deepEqual(
		clampedLeftovers,
		applyButlerCommands(
			preservedCompletion,
			[
				{
					type: 'meal.upsert',
					meal: { ...preservedCompletion.meals[0], servings: 3, leftoverServings: 9 }
				}
			],
			now
		).state
	);
	assert.equal(clampedLeftovers.meals[0].leftoverServings, 3);

	// 5. Add another meal then delete it vs delete the recipe.
	const secondMeal = {
		id: 'dinner-2',
		date: '2026-11-04',
		slot: 'Dinner' as const,
		recipeId: 'stew',
		servings: 4
	};
	const withSecond = upsertMeal(uiCompleted, secondMeal, now);
	assert.deepEqual(
		deleteMeal(withSecond, secondMeal.id, now),
		applyButlerCommands(withSecond, [{ type: 'meal.delete', id: secondMeal.id }], now).state
	);
	assert.deepEqual(
		deleteRecipe(withSecond, 'stew', now),
		applyButlerCommands(withSecond, [{ type: 'recipe.delete', id: 'stew' }], now).state
	);

	// 6. Direct recipe completion via UI and Basil produces identical shopping and pantry state.
	const uiRecipeCompleted = completeRecipe(
		withSecond,
		'stew',
		{ servings: 4, deductPantry: true, leftoverServings: 2 },
		now
	);
	const basilRecipeCompleted = applyButlerCommands(
		withSecond,
		[{ type: 'recipe.complete', id: 'stew', servings: 4, deductPantry: true, leftoverServings: 2 }],
		now
	).state;
	assert.deepEqual(
		{
			...uiRecipeCompleted,
			meals: uiRecipeCompleted.meals.map(({ id: _id, ...rest }) => rest)
		},
		{
			...basilRecipeCompleted,
			meals: basilRecipeCompleted.meals.map(({ id: _id, ...rest }) => rest)
		}
	);
});

test('user purchases never merge into sample pantry lots and merge into user-owned lots', () => {
	const initial = createInitialState();
	let nextId = 0;
	const afterFirstPurchase = transferPurchasedItemsToPantry(
		initial.pantry,
		[shopping('buy-oil-1', 'extra virgin olive oil', 2, 'tbsp', true)],
		() => `user-lot-${++nextId}`
	);
	assert.equal(afterFirstPurchase.length, initial.pantry.length + 1);
	const sampleOil = afterFirstPurchase.find((item) => item.id === 'pantry-olive-oil');
	const userOil = afterFirstPurchase.find((item) => item.id === 'user-lot-1');
	assert.ok(sampleOil?.sample);
	assert.equal(sampleOil.quantity, 0.5);
	assert.ok(userOil);
	assert.equal(userOil.sample, undefined);
	assert.equal(userOil.quantity, 2);
	assert.equal(userOil.unit, 'tbsp');

	const afterSecondPurchase = transferPurchasedItemsToPantry(
		afterFirstPurchase,
		[shopping('buy-oil-2', 'olive oil', 1, 'tbsp', true)],
		() => `user-lot-${++nextId}`
	);
	assert.equal(afterSecondPurchase.length, afterFirstPurchase.length);
	assert.equal(afterSecondPurchase.find((item) => item.id === 'user-lot-1')?.quantity, 3);

	const cleaned = clearSampleData({ ...initial, pantry: afterSecondPurchase });
	assert.deepEqual(
		cleaned.pantry.map((item) => ({ id: item.id, quantity: item.quantity, unit: item.unit })),
		[{ id: 'user-lot-1', quantity: 3, unit: 'tbsp' }]
	);
});

test('selective cleanup removes only sample records and snapshot-guarded Undo restores them', () => {
	const guest = createInitialState();
	guest.pantry = transferPurchasedItemsToPantry(
		guest.pantry,
		[shopping('real-pasta', 'orzo', 1, 'cup', true)],
		() => 'user-orzo'
	);
	guest.meals.push({
		id: 'user-wed-dinner',
		date: guest.meals[0].date,
		slot: 'Breakfast',
		recipeId: 'maple-chili-tofu',
		servings: 3
	});
	guest.shopping.push(shopping('manual-tea', 'green tea', 1, 'box', false));
	const userBookmark = guest.recipes.find((item) => item.id === 'maple-chili-tofu')!;
	userBookmark.saved = true;
	const ratedStarter = guest.recipes.find((item) => item.id === 'lemon-herb-chicken')!;
	ratedStarter.rating = 5;
	guest.preferences.ratings = { 'lemon-herb-chicken': 5 };

	assert.equal(hasSampleData(guest), true);
	const previousSnapshot = structuredClone(guest);
	const cleaned = clearSampleData(guest);
	const appliedJson = JSON.stringify(cleaned);

	assert.equal(hasSampleData(cleaned), false);
	assert.deepEqual(
		cleaned.pantry.map((item) => item.id),
		['user-orzo']
	);
	assert.deepEqual(
		cleaned.meals.map((meal) => meal.id),
		['user-wed-dinner']
	);
	assert.deepEqual(
		cleaned.shopping.map((item) => item.id),
		['manual-tea']
	);
	assert.deepEqual(
		cleaned.recipes.filter((item) => item.saved).map((item) => item.id),
		['maple-chili-tofu']
	);
	assert.equal(cleaned.recipes.find((item) => item.id === 'lemon-herb-chicken')?.rating, 5);
	assert.equal(cleaned.preferences.ratings?.['lemon-herb-chicken'], 5);

	// Snapshot-guarded Undo restores removed sample records when unchanged, and refuses after edits.
	let activeKitchen = structuredClone(cleaned);
	if (JSON.stringify(activeKitchen) === appliedJson)
		activeKitchen = structuredClone(previousSnapshot);
	assert.equal(hasSampleData(activeKitchen), true);
	assert.equal(activeKitchen.pantry.length, 8);
	assert.equal(activeKitchen.meals.length, 4);
	assert.equal(activeKitchen.recipes.filter((item) => item.saved).length, 4);

	let mutatedKitchen = structuredClone(cleaned);
	mutatedKitchen.shopping.push(shopping('later-item', 'milk', 1, 'l', false));
	const undoAllowed = JSON.stringify(mutatedKitchen) === appliedJson;
	assert.equal(undoAllowed, false);
});

test('editing or completing sample records promotes them so cleanup keeps them', () => {
	const guest = createInitialState();
	guest.pantry = guest.pantry.map((item) =>
		item.id === 'pantry-eggs' ? promoteSampleIngredient({ ...item, quantity: 6 }) : item
	);
	guest.meals = guest.meals.map((meal) =>
		meal.id === 'meal-week-tue' ? promoteSampleMeal({ ...meal, servings: 4 }) : meal
	);
	guest.recipes = guest.recipes.map((item) =>
		item.id === 'sesame-salmon-bowls' ? promoteSampleBookmark({ ...item, saved: true }) : item
	);
	const afterCook = completeMeal(
		guest,
		'meal-week-thu',
		{ deductPantry: false, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00Z')
	);

	const cleaned = clearSampleData(afterCook);
	assert.deepEqual(
		cleaned.pantry.map((item) => ({ id: item.id, quantity: item.quantity })),
		[{ id: 'pantry-eggs', quantity: 6 }]
	);
	assert.deepEqual(
		cleaned.meals.map((meal) => meal.id),
		['meal-week-tue', 'meal-week-thu']
	);
	assert.deepEqual(
		cleaned.recipes.filter((item) => item.saved).map((item) => item.id),
		['sesame-salmon-bowls']
	);
});

test('legacy backfill tags only exact pantry and bookmark seeds and preserves ambiguous meals', () => {
	const legacy = createInitialState();
	for (const item of legacy.pantry) delete item.sample;
	for (const meal of legacy.meals) delete meal.sample;
	for (const item of legacy.recipes) delete item.sampleSaved;

	// Simulate guest edits prior to sample metadata support.
	legacy.pantry.find((item) => item.id === 'pantry-garlic')!.quantity = 3;
	legacy.pantry.find((item) => item.id === 'pantry-olive-oil')!.name = 'avocado oil';
	legacy.pantry.push({
		id: 'custom-basil',
		name: 'basil',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce'
	});
	const movedMeal = legacy.meals.find((meal) => meal.id === 'meal-week-sat')!;
	const movedDate = new Date(`${movedMeal.date}T12:00:00Z`);
	movedDate.setUTCDate(movedDate.getUTCDate() + 7);
	movedMeal.date = movedDate.toISOString().slice(0, 10);
	legacy.recipes.find((item) => item.id === 'tomato-butter-beans')!.servings = 4;
	legacy.recipes.find((item) => item.id === 'sesame-salmon-bowls')!.description += ' User note.';

	const backfilled = backfillSampleData(legacy);
	assert.equal(backfilled.pantry.filter((item) => item.sample).length, 5);
	assert.equal(backfilled.pantry.find((item) => item.id === 'pantry-garlic')?.sample, undefined);
	assert.equal(backfilled.pantry.find((item) => item.id === 'pantry-olive-oil')?.sample, undefined);
	assert.equal(backfilled.pantry.find((item) => item.id === 'custom-basil')?.sample, undefined);
	assert.equal(backfilled.meals.filter((meal) => meal.sample).length, 0);
	assert.equal(backfilled.meals.find((meal) => meal.id === 'meal-week-sat')?.date, movedMeal.date);
	assert.equal(backfilled.recipes.filter((item) => item.sampleSaved).length, 1);
	assert.equal(
		backfilled.recipes.find((item) => item.id === 'tomato-butter-beans')?.sampleSaved,
		undefined
	);
	assert.equal(
		backfilled.recipes.find((item) => item.id === 'sesame-salmon-bowls')?.sampleSaved,
		undefined
	);

	const cleaned = clearSampleData(backfilled);
	assert.deepEqual(
		cleaned.pantry.map((item) => item.id),
		['pantry-olive-oil', 'pantry-garlic', 'custom-basil']
	);
	assert.deepEqual(
		cleaned.meals.map((meal) => meal.id),
		legacy.meals.map((meal) => meal.id)
	);
	assert.equal(cleaned.recipes.find((item) => item.id === 'tomato-butter-beans')?.saved, true);
	assert.equal(cleaned.recipes.find((item) => item.id === 'sesame-salmon-bowls')?.saved, true);
});

test('registration cleanup strips untouched sample items, validates schemas, and refreshes weekly shopping', () => {
	const untouchedGuest = createInitialState();
	assert.ok(validateAppState(untouchedGuest));
	const cleanUntouched = clearSampleData(untouchedGuest);
	assert.deepEqual(cleanUntouched, createNewUserState());
	assert.ok(validateAppState(cleanUntouched));

	// Legacy snapshots without sample properties remain schema-valid too.
	assert.ok(validateAppState(createNewUserState()));

	// Non-finite meal servings and leftoverServings are rejected by both server and Butler schemas.
	for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		const badServingsState = createInitialState();
		badServingsState.meals[0].servings = nonFinite;
		const parsedStateServings = stateSchemaMod.appStateSchema.safeParse(badServingsState);
		assert.equal(parsedStateServings.success, false);
		assert.equal(parsedStateServings.error.issues[0]?.code, 'invalid_type');
		assert.equal(stateSchemaMod.isKitchenState(badServingsState), false);
		assert.equal(validateAppState(badServingsState), null);

		const badLeftoversState = createInitialState();
		badLeftoversState.meals[0].leftoverServings = nonFinite;
		const parsedStateLeftovers = stateSchemaMod.appStateSchema.safeParse(badLeftoversState);
		assert.equal(parsedStateLeftovers.success, false);
		assert.equal(parsedStateLeftovers.error.issues[0]?.code, 'invalid_type');
		assert.equal(stateSchemaMod.isKitchenState(badLeftoversState), false);
		assert.equal(validateAppState(badLeftoversState), null);

		const parsedButlerServings = ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'meal-non-finite-servings',
				date: '2026-11-18',
				slot: 'Dinner',
				recipeId: 'lemon-herb-chicken',
				servings: nonFinite
			}
		});
		assert.equal(parsedButlerServings.success, false);
		assert.equal(parsedButlerServings.error.issues[0]?.code, 'invalid_type');

		const parsedButlerLeftovers = ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'meal-non-finite-leftovers',
				date: '2026-11-18',
				slot: 'Dinner',
				recipeId: 'lemon-herb-chicken',
				servings: 2,
				leftoverServings: nonFinite
			}
		});
		assert.equal(parsedButlerLeftovers.success, false);
		assert.equal(parsedButlerLeftovers.error.issues[0]?.code, 'invalid_type');
	}

	const fractionalMealState = createInitialState();
	fractionalMealState.meals[0].servings = 1.5;
	fractionalMealState.meals[0].leftoverServings = 0;
	assert.equal(stateSchemaMod.isKitchenState(fractionalMealState), true);
	assert.ok(validateAppState(fractionalMealState));
	const tooLowMealState = createInitialState();
	tooLowMealState.meals[0].servings = 0.1;
	tooLowMealState.meals[0].leftoverServings = 0;
	assert.equal(stateSchemaMod.isKitchenState(tooLowMealState), false);
	assert.equal(validateAppState(tooLowMealState), null);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'meal-fractional-leftovers',
				date: '2026-11-18',
				slot: 'Dinner',
				recipeId: 'lemon-herb-chicken',
				servings: 2,
				leftoverServings: 1.5
			}
		}).success,
		true
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'meal-fractional',
				date: '2026-11-18',
				slot: 'Dinner',
				recipeId: 'lemon-herb-chicken',
				servings: 1.5,
				leftoverServings: 0
			}
		}).success,
		false
	);

	for (const leftoverServings of [0, 1.5]) {
		const validLeftoversState = createInitialState();
		validLeftoversState.meals[0].servings = 2;
		validLeftoversState.meals[0].leftoverServings = leftoverServings;
		assert.equal(stateSchemaMod.isKitchenState(validLeftoversState), true);
		assert.ok(validateAppState(validLeftoversState));
		assert.equal(
			ButlerCommandSchema.safeParse({
				type: 'meal.upsert',
				meal: {
					id: `meal-leftovers-${leftoverServings}`,
					date: '2026-11-18',
					slot: 'Dinner',
					recipeId: 'lemon-herb-chicken',
					servings: 2,
					leftoverServings
				}
			}).success,
			true
		);
	}

	// Guest schedules a real meal in the starter week and generates that week's shopping list.
	const now = new Date(2026, 10, 18, 12);
	const weekStart = '2026-11-16';
	const activeGuest = createInitialState();
	activeGuest.meals = [
		{
			id: 'meal-week-tue',
			date: '2026-11-17',
			slot: 'Dinner',
			recipeId: 'lemon-herb-chicken',
			servings: 2,
			sample: true
		},
		{
			id: 'user-orzo-dinner',
			date: '2026-11-19',
			slot: 'Dinner',
			recipeId: 'lemon-chickpea-orzo',
			servings: 2
		}
	];
	activeGuest.shopping = [
		shopping('manual-berries', 'blueberries', 1, 'pint', false),
		...reconcileShoppingList(
			[],
			buildShoppingList(activeGuest.recipes, activeGuest.pantry, activeGuest.meals, now),
			`week:${weekStart}`
		)
	];
	// Before cleanup, sample chickpeas and olive oil masked the user meal's chickpea/olive oil needs,
	// and sample chicken meal added boneless chicken thighs.
	assert.equal(
		activeGuest.shopping.some((item) => normalizeIngredientName(item.name) === 'chickpea'),
		false
	);
	assert.equal(
		activeGuest.shopping.some((item) => normalizeIngredientName(item.name) === 'chicken thigh'),
		true
	);

	const registeredState = clearSampleData(activeGuest, now);
	assert.ok(validateAppState(registeredState));
	assert.equal(hasSampleData(registeredState), false);
	assert.equal(
		registeredState.shopping.some((item) => item.id === 'manual-berries'),
		true
	);
	assert.equal(
		registeredState.shopping.some((item) => normalizeIngredientName(item.name) === 'chicken thigh'),
		false
	);
	assert.equal(
		registeredState.shopping.some((item) => normalizeIngredientName(item.name) === 'chickpea'),
		true
	);
	assert.equal(
		registeredState.shopping.some((item) => normalizeIngredientName(item.name) === 'olive oil'),
		true
	);
});

test('normalizePantryDraft clamps quantities, trims unit to 40 chars, and normalizes optional expiry', () => {
	assert.deepEqual(
		normalizePantryDraft({
			quantity: null,
			unit: '  cups  ',
			category: '  Grains  ',
			expires: '   '
		}),
		{
			quantity: 0,
			unit: 'cups',
			category: 'Grains'
		}
	);
	assert.deepEqual(
		normalizePantryDraft({
			quantity: '',
			unit: '',
			category: '',
			expires: ' 2026-12-01 '
		}),
		{
			quantity: 0,
			unit: 'piece',
			category: 'Pantry',
			expires: '2026-12-01'
		}
	);
	assert.equal(
		normalizePantryDraft({
			quantity: -12.5,
			unit: 'g',
			category: 'Spices',
			expires: ''
		}).quantity,
		0
	);
	assert.equal(
		normalizePantryDraft({
			quantity: 2_500_000,
			unit: 'g',
			category: 'Spices',
			expires: ''
		}).quantity,
		1_000_000
	);
	const longUnit = normalizePantryDraft({
		quantity: 1.5,
		unit: `  ${'u'.repeat(55)}  `,
		category: `  ${'c'.repeat(120)}  `,
		expires: ''
	});
	assert.equal(longUnit.quantity, 1.5);
	assert.equal(longUnit.unit.length, 40);
	assert.equal(longUnit.category.length, 100);
	assert.equal('name' in longUnit, false);
	assert.equal(
		normalizePantryDraft({
			name: '   ',
			quantity: 1,
			unit: 'each',
			category: 'Pantry',
			expires: ''
		}).name,
		'Ingredient'
	);
	const clampedTrailingSpace = normalizePantryDraft(
		{
			name: `${'n'.repeat(199)}   extra`,
			quantity: 1,
			unit: 'jar',
			category: 'Pantry',
			expires: ''
		},
		{ name: 'Marinara', quantity: 1 }
	);
	assert.equal(clampedTrailingSpace.name, 'n'.repeat(199));
});

test('normalizePantryDraft preserves fallbackQuantity on blank inputs, keeps explicit 0, and normalizes editable names', () => {
	assert.deepEqual(
		normalizePantryDraft(
			{
				name: '  black beans  ',
				quantity: '',
				unit: ' can ',
				category: ' Canned goods ',
				expires: ''
			},
			{ name: '15-oz cans black beans', quantity: 3 }
		),
		{
			name: 'black beans',
			quantity: 3,
			unit: 'can',
			category: 'Canned goods'
		}
	);

	assert.equal(
		normalizePantryDraft({
			name: 'Olive oil',
			fallbackQuantity: 2.5,
			quantity: null,
			unit: 'tbsp',
			category: 'Oils',
			expires: ''
		}).quantity,
		2.5
	);

	assert.equal(
		normalizePantryDraft(
			{
				name: 'Olive oil',
				quantity: '   ',
				unit: 'tbsp',
				category: 'Oils',
				expires: ''
			},
			{ name: 'Olive oil', quantity: 1.25 }
		).quantity,
		1.25
	);

	assert.equal(
		normalizePantryDraft(
			{
				name: 'Olive oil',
				quantity: '0',
				unit: 'tbsp',
				category: 'Oils',
				expires: ''
			},
			{ name: 'Olive oil', quantity: 4 }
		).quantity,
		0
	);

	assert.equal(
		normalizePantryDraft(
			{
				name: 'Olive oil',
				quantity: 0,
				unit: 'tbsp',
				category: 'Oils',
				expires: ''
			},
			{ name: 'Olive oil', quantity: 4 }
		).quantity,
		0
	);

	assert.equal(
		normalizePantryDraft(
			{
				name: '   ',
				quantity: 2,
				unit: 'can',
				category: 'Canned goods',
				expires: ''
			},
			{ name: '15-oz cans black beans', quantity: 2 }
		).name,
		'15-oz cans black beans'
	);

	assert.equal(
		normalizePantryDraft(
			{
				name: `  ${'n'.repeat(240)}  `,
				quantity: 1,
				unit: 'piece',
				category: 'Pantry',
				expires: ''
			},
			{ name: 'Salt', quantity: 1 }
		).name.length,
		200
	);

	const chili = recipe({
		id: 'bean-chili',
		title: 'Black Bean Chili',
		ingredients: [{ name: 'black beans', quantity: 2, unit: 'can' }]
	});
	const beforeRename: Ingredient = {
		id: 'beans-1',
		name: '15-oz cans black beans',
		quantity: 2,
		unit: 'can',
		category: 'Canned goods'
	};
	assert.equal(rankPantryRecipes([chili], [beforeRename], preferences()).length, 0);

	const renamed = normalizePantryDraft(
		{
			name: 'black beans',
			quantity: '',
			unit: beforeRename.unit,
			category: beforeRename.category,
			expires: ''
		},
		{ name: beforeRename.name, quantity: beforeRename.quantity }
	);
	const afterRename: Ingredient = { id: beforeRename.id, ...renamed };
	assert.equal(afterRename.quantity, 2);
	assert.equal(rankPantryRecipes([chili], [afterRename], preferences()).length, 1);
});

test('filterPantryItems and listPantryCategories combine search text, category, and expiry filters', () => {
	const now = new Date(2026, 10, 21, 12, 0);
	const items: Ingredient[] = [
		{
			id: 'oil',
			name: 'olive oil',
			quantity: 0.5,
			unit: 'cup',
			category: 'Oils & condiments'
		},
		{
			id: 'spinach',
			name: 'baby spinach',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-11-23'
		},
		{
			id: 'milk',
			name: 'whole milk',
			quantity: 1,
			unit: 'qt',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		},
		{
			id: 'rice',
			name: 'jasmine rice',
			quantity: 2,
			unit: 'cups',
			category: 'Grains',
			expires: '2027-06-01'
		}
	];

	const categories = listPantryCategories(items);
	assert.deepEqual(
		categories.map((entry) => entry.label),
		['Dairy & eggs', 'Grains', 'Oils & condiments', 'Produce']
	);
	assert.equal(
		listPantryCategories(items, 'Spices').find((entry) => entry.key === 'spices')?.count,
		0
	);

	assert.deepEqual(
		filterPantryItems(items, { query: 'condiment', category: 'all', expiry: 'all' }, now).map(
			(item) => item.id
		),
		['oil']
	);
	assert.deepEqual(
		filterPantryItems(items, { query: '', category: 'Produce', expiry: 'soon' }, now).map(
			(item) => item.id
		),
		['spinach']
	);
	assert.deepEqual(
		filterPantryItems(items, { query: 'rice', category: 'Grains', expiry: 'expired' }, now),
		[]
	);
});

test('transferPurchasedItemsToPantry preserves categories on new lots and merges item/bunch aliases into unexpired stock', () => {
	const existing = [
		{ ...pantry('avocado', 1, 'whole', '2026-10-24'), category: 'Produce' },
		{ ...pantry('cilantro', 1, 'bunch'), category: 'Herbs' }
	];
	const transferred = transferPurchasedItemsToPantry(
		existing,
		[
			{ ...shopping('scan-avocado', 'avocados', 2, 'items', true), category: 'Produce' },
			{ ...shopping('scan-cilantro', 'cilantro', 1, 'bunches', true), category: 'Produce' },
			shopping('manual-flour', 'flour', 1.5, 'cups', true)
		],
		(() => {
			let n = 0;
			return () => `new-lot-${++n}`;
		})()
	);

	assert.equal(transferred.length, 4);
	// Expiring avocado lot stays untouched; new unexpired avocado lot keeps Produce category.
	assert.equal(transferred[0].quantity, 1);
	assert.equal(transferred[0].expires, '2026-10-24');
	const newAvocado = transferred.find((item) => item.id === 'new-lot-1');
	assert.ok(newAvocado);
	assert.equal(newAvocado.unit, 'each');
	assert.equal(newAvocado.quantity, 2);
	assert.equal(newAvocado.category, 'Produce');

	// Unexpired cilantro bunch merges compatible bunches without duplicating lots.
	const cilantro = transferred.find((item) => item.name === 'cilantro');
	assert.ok(cilantro);
	assert.equal(cilantro.quantity, 2);
	assert.equal(cilantro.unit, 'bunch');
	assert.equal(cilantro.category, 'Herbs');

	// Manual lines without category default to Pantry.
	const flour = transferred.find((item) => item.name === 'flour');
	assert.ok(flour);
	assert.equal(flour.category, 'Pantry');
	assert.equal(flour.unit, 'cup');
});

test('recipe ranking skips malformed expiry dates, keeps blank lots usable, and guards invalid now', () => {
	const invalidMatch = recipe({
		id: 'invalid-lot',
		ingredients: [{ name: 'spinach', quantity: 1, unit: 'cup' }]
	});
	const blankMatch = recipe({
		id: 'blank-lot',
		ingredients: [{ name: 'rice', quantity: 1, unit: 'cup' }]
	});
	const isoSoonMatch = recipe({
		id: 'iso-soon-lot',
		ingredients: [{ name: 'avocado', quantity: 1, unit: 'each' }]
	});
	const ranked = rankRecipes(
		[invalidMatch, blankMatch, isoSoonMatch],
		[
			pantry('spinach', 1, 'cup', '2026-02-30'),
			{ ...pantry('spinach', 1, 'cup'), id: 'spinach-bad-text', expires: 'soonish' },
			pantry('rice', 1, 'cup', ''),
			pantry('avocado', 1, 'each', '2026-11-19T00:00:00Z')
		],
		preferences(),
		new Date(2026, 10, 19, 20)
	);
	assert.deepEqual(
		ranked.map((item) => item.id),
		['iso-soon-lot', 'blank-lot', 'invalid-lot']
	);

	const fallbackRanked = rankRecipes(
		[invalidMatch, blankMatch],
		[pantry('spinach', 1, 'cup', '2000-01-01'), pantry('rice', 1, 'cup', '')],
		preferences(),
		new Date(Number.NaN)
	);
	assert.deepEqual(
		fallbackRanked.map((item) => item.id),
		['blank-lot', 'invalid-lot']
	);
});

test('consumePantry scales by servings while skipping expired stock and incompatible units', () => {
	const initial = createInitialState();
	const beans = initial.recipes.find((item) => item.id === 'tomato-butter-beans')!;
	const now = new Date('2026-10-22T18:30:00.000Z');
	const pantryWithExpired = [...initial.pantry, pantry('baby spinach', 5, 'cups', '2026-10-20')];
	const remaining = consumePantry(pantryWithExpired, beans, 4, now);
	// 4 servings of 2-serving recipe => 2 tbsp olive oil (0.125 cup) deducted from 0.5 cup -> 0.375 cup
	assert.equal(remaining.find((item) => item.id === 'pantry-olive-oil')?.quantity, 0.375);
	// 4 cups needed; non-expired 2 cups consumed to 0 while expired 5 cups untouched
	assert.equal(remaining.find((item) => item.id === 'pantry-spinach')?.quantity, 0);
	assert.equal(remaining.find((item) => item.expires === '2026-10-20')?.quantity, 5);
	// garlic in pantry is 'head' vs recipe 'cloves' (incompatible dimension), so untouched
	assert.equal(remaining.find((item) => item.id === 'pantry-garlic')?.quantity, 1);
	assert.deepEqual(consumePantry(initial.pantry, beans, 0, now), initial.pantry);
});

test('completeRecipe records an Unscheduled completed meal, deducts stock, and respects the 1,000-meal limit', () => {
	const initial = createInitialState();
	const now = new Date(2026, 9, 22, 19, 15, 0);
	const completed = completeRecipe(
		initial,
		'tomato-butter-beans',
		{
			servings: 4,
			deductPantry: true,
			leftoverServings: 6,
			createId: () => 'spontaneous-beans'
		},
		now
	);
	assert.equal(completed.meals.length, initial.meals.length + 1);
	const entry = completed.meals.find((meal) => meal.id === 'spontaneous-beans');
	assert.ok(entry);
	assert.equal(entry.slot, 'Unscheduled');
	assert.equal(entry.date, '2026-10-22');
	assert.equal(entry.recipeId, 'tomato-butter-beans');
	assert.equal(entry.servings, 4);
	assert.equal(entry.leftoverServings, 4);
	assert.equal(entry.completedAt, now.toISOString());
	assert.equal(completed.pantry.find((item) => item.id === 'pantry-olive-oil')?.quantity, 0.375);
	assert.equal(completed.pantry.find((item) => item.id === 'pantry-spinach')?.quantity, 0);
	assert.ok(validateAppState(completed));

	const omittedDeduction = completeRecipe(initial, 'tomato-butter-beans', {}, now);
	assert.equal(omittedDeduction.meals.length, initial.meals.length + 1);
	assert.equal(omittedDeduction.meals.at(-1)?.slot, 'Unscheduled');
	assert.deepEqual(omittedDeduction.pantry, initial.pantry);

	const withoutDeduction = completeRecipe(
		initial,
		'tomato-butter-beans',
		{ deductPantry: false, leftoverServings: 1 },
		now
	);
	assert.deepEqual(withoutDeduction.pantry, initial.pantry);
	assert.equal(completeRecipe(initial, 'missing-recipe', {}, now), initial);
	assert.equal(completeRecipe(initial, 'tomato-butter-beans', { servings: 0 }, now), initial);

	const scopedKitchen = state({
		pantry: [pantry('baby spinach', 1, 'cups')],
		recipes: initial.recipes,
		meals: [
			{
				id: 'saturday-beans',
				date: '2026-10-24',
				slot: 'Dinner',
				recipeId: 'tomato-butter-beans',
				servings: 2
			}
		],
		shopping: [
			shopping('recipe-checked', 'baby spinach', 2, 'cups', true, 'recipe:tomato-butter-beans'),
			shopping('week-checked', 'baby spinach', 1, 'cups', true, 'week:2026-10-19')
		]
	});
	const skippedScoped = completeRecipe(
		scopedKitchen,
		'tomato-butter-beans',
		{ servings: 2, deductPantry: false },
		now
	);
	assert.equal(skippedScoped.pantry[0].quantity, 1);
	assert.deepEqual(skippedScoped.shopping, scopedKitchen.shopping);

	const deductedScoped = completeRecipe(
		scopedKitchen,
		'tomato-butter-beans',
		{ servings: 2, deductPantry: true },
		now
	);
	assert.equal(deductedScoped.pantry[0].quantity, 0);
	// 2 cups needed - 1 cup pantry = 1 cup uncovered retired from recipe:tomato-butter-beans checked row
	assert.equal(deductedScoped.shopping.find((item) => item.id === 'recipe-checked')?.quantity, 1);
	// week:2026-10-19 checked row stays intact (1 cup) and Saturday's remaining 1 cup deficit is added unchecked
	assert.equal(deductedScoped.shopping.find((item) => item.id === 'week-checked')?.quantity, 1);
	assert.equal(
		deductedScoped.shopping.find((item) => item.sourceKey === 'week:2026-10-19' && !item.checked)
			?.quantity,
		1
	);

	const fullMeals = state({
		recipes: initial.recipes,
		meals: Array.from({ length: 1_000 }, (_, index) => ({
			id: `meal-${index}`,
			date: '2026-10-22',
			slot: 'Dinner',
			recipeId: 'tomato-butter-beans',
			servings: 2
		}))
	});
	assert.throws(
		() => completeRecipe(fullMeals, 'tomato-butter-beans', { deductPantry: true }, now),
		/storage limit/
	);
});

test('normalizeShoppingItem trims, bounds lengths, preserves sub-cent quantities, and falls back on non-positive or blank edits', () => {
	const blank = shopping('blank', '   ', null as unknown as number, '  ', false, 'recipe:soup');
	normalizeShoppingItem(blank);
	assert.equal(blank.name, 'Shopping item');
	assert.equal(blank.unit, 'piece');
	assert.equal(blank.quantity, 1);

	const oversized = shopping(
		'long',
		`  ${'a'.repeat(240)}  `,
		5_000_000,
		` ${'u'.repeat(50)} `,
		true
	);
	normalizeShoppingItem(oversized);
	assert.equal(oversized.name, 'a'.repeat(200));
	assert.equal(oversized.unit, 'u'.repeat(40));
	assert.equal(oversized.quantity, 1_000_000);

	const zero = shopping('zero', ' garlic ', 0, ' cloves ', false);
	normalizeShoppingItem(zero);
	assert.equal(zero.name, 'garlic');
	assert.equal(zero.unit, 'cloves');
	assert.equal(zero.quantity, 1);

	const negative = shopping('negative', 'onion', -3, 'each', false);
	normalizeShoppingItem(negative);
	assert.equal(negative.quantity, 1);

	const subMicro = shopping('sub-micro', 'saffron', 1e-7, 'tsp', false);
	normalizeShoppingItem(subMicro);
	assert.equal(subMicro.quantity, 0.000001);

	const subCent = shopping('sub-cent', 'saffron', 0.0025, 'tsp', false);
	normalizeShoppingItem(subCent);
	assert.equal(subCent.quantity, 0.0025);

	const sevenDecimals = shopping('precise', 'cumin', 0.1234567, 'tsp', false);
	normalizeShoppingItem(sevenDecimals);
	assert.equal(sevenDecimals.quantity, 0.123457);

	const saffronDraftItem = shopping('saffron', 'saffron', 1, 'tsp', false);
	const subCentDraft = { name: 'saffron', quantity: 0.005, unit: 'tsp' };
	normalizeShoppingItem(saffronDraftItem, subCentDraft);
	assert.equal(saffronDraftItem.quantity, 0.005);
	assert.equal(subCentDraft.quantity, 0.005);

	const emptySubCentDraft = { name: 'saffron', quantity: null, unit: 'tsp' };
	normalizeShoppingItem(saffronDraftItem, emptySubCentDraft);
	assert.equal(saffronDraftItem.quantity, 0.005);
	assert.equal(emptySubCentDraft.quantity, 0.005);

	const sixDecimalDraft = { name: 'milk', quantity: 0.5773246, unit: 'cup' };
	const sixDecimalItem = shopping('milk', 'milk', 1, 'cup', false);
	normalizeShoppingItem(sixDecimalItem, sixDecimalDraft);
	assert.equal(sixDecimalItem.quantity, 0.577325);
	assert.equal(sixDecimalDraft.quantity, 0.577325);

	const nonFinite = shopping('nan', 'salt', Number.NaN, 'tsp', false);
	normalizeShoppingItem(nonFinite);
	assert.equal(nonFinite.quantity, 1);

	const withDraft = shopping('draft-item', 'San Marzano tomatoes', 2.5, 'cans', false);
	const validDraft = { name: '  Roma tomatoes  ', quantity: 0.0025, unit: ' lb ' };
	normalizeShoppingItem(withDraft, validDraft);
	assert.equal(withDraft.name, 'Roma tomatoes');
	assert.equal(withDraft.quantity, 0.0025);
	assert.equal(withDraft.unit, 'lb');
	assert.deepEqual(validDraft, { name: 'Roma tomatoes', quantity: 0.0025, unit: 'lb' });

	const clearedDraft = { name: '   ', quantity: null, unit: '   ' };
	normalizeShoppingItem(withDraft, clearedDraft);
	assert.equal(withDraft.name, 'Roma tomatoes');
	assert.equal(withDraft.quantity, 0.0025);
	assert.equal(withDraft.unit, 'piece');
	assert.deepEqual(clearedDraft, { name: 'Roma tomatoes', quantity: 0.0025, unit: 'piece' });

	const zeroDraft = { name: 'Roma tomatoes', quantity: 0, unit: 'lb' };
	normalizeShoppingItem(withDraft, zeroDraft);
	assert.equal(withDraft.quantity, 0.0025);
	assert.equal(zeroDraft.quantity, 0.0025);

	const negativeDraft = { name: 'Roma tomatoes', quantity: -2, unit: 'lb' };
	normalizeShoppingItem(withDraft, negativeDraft);
	assert.equal(withDraft.quantity, 0.0025);
	assert.equal(negativeDraft.quantity, 0.0025);
});

test('snapshotShoppingItem and revertShoppingItem restore pre-edit fields while keeping row metadata', () => {
	const item = shopping('row-1', 'Olive oil', 2, 'tbsp', false, 'week:2026-10-19');
	const snapshot = snapshotShoppingItem(item);

	item.name = '   ';
	normalizeShoppingItem(item);
	item.name = 'Garlic';
	item.quantity = 12;
	item.unit = 'cloves';
	item.checked = true;

	revertShoppingItem(item, snapshot);
	assert.equal(item.id, 'row-1');
	assert.equal(item.name, 'Olive oil');
	assert.equal(item.quantity, 2);
	assert.equal(item.unit, 'tbsp');
	assert.equal(item.checked, true);
	assert.equal(item.sourceKey, 'week:2026-10-19');

	const tinyItem = shopping('row-tiny', 'Saffron', 0.005, 'tsp', false);
	const tinySnapshot = snapshotShoppingItem(tinyItem);
	tinyItem.quantity = 3;
	revertShoppingItem(tinyItem, tinySnapshot);
	assert.equal(tinyItem.quantity, 0.005);
});

test('restockDepletedPantryItems moves selected or all zero-quantity rows while keeping stored name and unit', () => {
	const initialPantry = [
		pantry('chickpeas', 0, 'can (15 oz)'),
		pantry('baby spinach', 0, 'cups', '2026-10-23'),
		pantry('olive oil', 0.5, 'cup')
	];
	let nextId = 0;
	const createId = () => `restock-${++nextId}`;

	const single = restockDepletedPantryItems(initialPantry, [], ['chickpeas-can (15 oz)'], createId);
	assert.equal(single.restockedCount, 1);
	assert.equal(single.addedCount, 1);
	assert.deepEqual(
		single.pantry.map((item) => item.name),
		['baby spinach', 'olive oil']
	);
	assert.deepEqual(single.shopping, [
		{
			id: 'restock-1',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Test'
		}
	]);
	assert.equal('sourceKey' in single.shopping[0], false);
	assert.equal(initialPantry.length, 3);

	const bulk = restockDepletedPantryItems(
		initialPantry,
		[],
		undefined,
		createId,
		new Date(2026, 9, 22)
	);
	assert.equal(bulk.restockedCount, 2);
	assert.equal(bulk.addedCount, 2);
	assert.deepEqual(
		bulk.pantry.map((item) => item.name),
		['olive oil']
	);
	assert.deepEqual(
		bulk.shopping.map(({ name, quantity, unit, checked, category }) => ({
			name,
			quantity,
			unit,
			checked,
			category
		})),
		[
			{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)', checked: false, category: 'Test' },
			{ name: 'baby spinach', quantity: 1, unit: 'cups', checked: false, category: 'Test' }
		]
	);
});

test('restockDepletedPantryItems deduplicates compatible unchecked entries, attaches scoped floors, skips covered checked buckets on bulk restock, and survives scoped refreshes', () => {
	const existingShopping: ShoppingItem[] = [
		shopping('week-beans', 'garbanzo beans', 2, 'can (15 oz)', false, 'week:2026-10-19'),
		shopping('bought-oil', 'extra virgin olive oil', 1, 'tbsp', true, 'recipe:pasta'),
		shopping('oil-pack', 'olive oil', 1, 'package', false)
	];
	const depletedPantry = [
		pantry('chickpeas', 0, 'can (15 oz)'),
		pantry('olive oil', 0, 'cup'),
		pantry('tomato', 0, 'g', '2026-10-22'),
		pantry('tomatoes', 0, 'oz', '2026-10-25')
	];
	let nextId = 0;
	const result = restockDepletedPantryItems(
		depletedPantry,
		existingShopping,
		undefined,
		() => `restock-${++nextId}`,
		new Date(2026, 9, 22)
	);

	assert.equal(result.pantry.length, 0);
	assert.equal(result.restockedCount, 4);
	assert.equal(result.addedCount, 1);
	assert.equal(result.shopping.length, 4);
	assert.deepEqual(result.shopping[0], {
		...existingShopping[0],
		category: 'Test',
		restockQuantity: 1,
		restockUnit: 'can (15 oz)'
	});
	assert.equal(result.shopping.at(-1)?.id, 'bought-oil');
	const addedTomato = result.shopping.find((item) => item.id === 'restock-1');
	assert.deepEqual(addedTomato, {
		id: 'restock-1',
		name: 'tomato',
		quantity: 500,
		unit: 'g',
		checked: false,
		category: 'Test'
	});

	const refreshedWeek = reconcileShoppingList(
		result.shopping,
		[shopping('next-rice', 'jasmine rice', 1, 'cup', false)],
		'week:2026-10-19'
	);
	assert.ok(
		refreshedWeek.some(
			(item) =>
				item.id === 'week-beans' &&
				item.sourceKey === undefined &&
				item.quantity === 1 &&
				item.unit === 'can (15 oz)' &&
				item.category === 'Test'
		)
	);
	assert.ok(refreshedWeek.some((item) => item.id === 'restock-1' && item.sourceKey === undefined));
});

test('rankPantryRecipes filters to positive pantry matches and supports targeted expiring ingredients', () => {
	const now = new Date(2026, 9, 22);
	const chickpeaOrzo = recipe({
		id: 'orzo',
		title: 'Chickpea spinach orzo',
		ingredients: [
			{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)' },
			{ name: 'baby spinach', quantity: 2, unit: 'cups' }
		]
	});
	const hummus = recipe({
		id: 'hummus',
		title: 'Quick hummus',
		ingredients: [
			{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)' },
			{ name: 'tahini', quantity: 2, unit: 'tbsp' }
		]
	});
	const wiltedGreens = recipe({
		id: 'greens',
		title: 'Wilted spinach',
		ingredients: [{ name: 'spinach', quantity: 2, unit: 'cups' }]
	});
	const lentilSoup = recipe({
		id: 'lentils',
		title: 'Red lentil soup',
		ingredients: [{ name: 'lentils', quantity: 1, unit: 'cup' }]
	});
	const custard = recipe({
		id: 'custard',
		title: 'Baked custard',
		ingredients: [{ name: 'milk', quantity: 1, unit: 'cup' }]
	});

	const expiringSpinach = pantry('baby spinach', 2, 'cups', '2026-10-24');
	const stockedChickpeas = pantry('chickpeas', 1, 'can (15 oz)');
	const depletedLentils = pantry('lentils', 0, 'cup');
	const expiredMilk = pantry('milk', 1, 'cup', '2026-10-20');
	const malformedSpinach = pantry('spinach', 2, 'cups', '2026-02-30');
	const pantryItems = [
		expiringSpinach,
		stockedChickpeas,
		depletedLentils,
		expiredMilk,
		malformedSpinach
	];
	const allRecipes = [lentilSoup, custard, hummus, wiltedGreens, chickpeaOrzo];

	const fromPantry = rankPantryRecipes(allRecipes, pantryItems, preferences(), undefined, now);
	assert.deepEqual(
		fromPantry.map((item) => item.id),
		['greens', 'orzo', 'hummus']
	);

	const useSpinachFirst = rankPantryRecipes(
		allRecipes,
		pantryItems,
		preferences(),
		[expiringSpinach],
		now
	);
	assert.deepEqual(
		useSpinachFirst.map((item) => item.id),
		['greens', 'orzo']
	);

	assert.deepEqual(
		rankPantryRecipes(
			allRecipes,
			[depletedLentils, expiredMilk, malformedSpinach],
			preferences(),
			undefined,
			now
		),
		[]
	);
});

test('filterPantryItems excludes zero-quantity rows from Expiring soon and Expired while keeping them in All ingredients', () => {
	const now = new Date(2026, 10, 21, 12, 0);
	const items: Ingredient[] = [
		{
			id: 'spinach-depleted',
			name: 'baby spinach',
			quantity: 0,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-11-22'
		},
		{
			id: 'milk-depleted-expired',
			name: 'milk',
			quantity: 0,
			unit: 'cup',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		},
		{
			id: 'yogurt-stocked-expired',
			name: 'greek yogurt',
			quantity: 1,
			unit: 'cup',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		},
		{
			id: 'rice-stocked',
			name: 'jasmine rice',
			quantity: 2,
			unit: 'cups',
			category: 'Grains',
			expires: '2026-11-22'
		}
	];

	assert.deepEqual(
		filterPantryItems(items, { query: '', category: 'all', expiry: 'soon' }, now).map(
			(item) => item.id
		),
		['rice-stocked']
	);
	assert.deepEqual(
		filterPantryItems(items, { query: '', category: 'all', expiry: 'expired' }, now).map(
			(item) => item.id
		),
		['yogurt-stocked-expired']
	);
	assert.deepEqual(
		filterPantryItems(items, { query: '', category: 'all', expiry: 'all' }, now).map(
			(item) => item.id
		),
		['spinach-depleted', 'milk-depleted-expired', 'yogurt-stocked-expired', 'rice-stocked']
	);
});

test('weekStartForDate accepts strict YYYY-MM-DD strings, Dates, and undefined and returns empty string for malformed dates', () => {
	assert.equal(weekStartForDate('2026-10-19'), '2026-10-19');
	assert.equal(weekStartForDate('2026-10-22'), '2026-10-19');
	assert.equal(weekStartForDate('2026-10-25'), '2026-10-19');
	assert.equal(weekStartForDate(new Date(2026, 9, 25, 23, 30)), '2026-10-19');
	assert.equal(weekStartForDate('2024-02-29'), '2024-02-26');
	assert.equal(weekStartForDate(undefined), '');

	for (const malformed of [
		'',
		'   ',
		' 2026-10-22 ',
		'2026-1-02',
		'not-a-date',
		'2026-02-29',
		'2026-02-30',
		'2026-13-01',
		'2026-00-10',
		'2026-10-00',
		'2026-10-32',
		'2026/10/22',
		'2026-10-22T00:00:00Z'
	]) {
		assert.equal(weekStartForDate(malformed), '', `expected '' for "${malformed}"`);
	}
	assert.equal(weekStartForDate(new Date(Number.NaN)), '');
});

test('schedulePlannedMeal and savePlannedMealChanges reject malformed calendar dates without mutating state', () => {
	const pasta = recipe({
		id: 'pasta',
		servings: 2,
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }]
	});
	const initial = state({ recipes: [pasta] });

	const missingRecipeAttempt = schedulePlannedMeal(initial, {
		recipeId: 'deleted-recipe',
		date: 'not-a-date',
		slot: 'Dinner',
		servings: 2
	});
	assert.equal(missingRecipeAttempt.status, 'missing-recipe');
	assert.equal(missingRecipeAttempt.state, initial);

	for (const badDate of [
		'',
		'   ',
		' 2026-10-22 ',
		'2026-1-02',
		'not-a-date',
		'2026-02-29',
		'2026-02-30',
		'2026-13-01',
		'2026/10/22',
		'2026-10-22T00:00:00Z'
	]) {
		const attempt = schedulePlannedMeal(initial, {
			recipeId: 'pasta',
			date: badDate,
			slot: 'Dinner',
			servings: 2
		});
		assert.equal(attempt.status, 'invalid-date', `expected invalid-date for "${badDate}"`);
		assert.equal(attempt.state, initial);
		assert.equal(attempt.state.meals.length, 0);
		assert.equal(attempt.state.shopping.length, 0);
	}

	const invalidSlotAttempt = schedulePlannedMeal(initial, {
		recipeId: 'pasta',
		date: '2026-10-22',
		slot: 'Snack',
		servings: 2
	});
	assert.equal(invalidSlotAttempt.status, 'invalid-slot');
	assert.equal(invalidSlotAttempt.state, initial);

	const scheduled = schedulePlannedMeal(initial, {
		id: 'meal-1',
		recipeId: 'pasta',
		date: '2026-10-22',
		slot: 'Dinner',
		servings: 2
	});
	assert.equal(scheduled.status, 'scheduled');
	if (scheduled.status !== 'scheduled') return;
	assert.equal(scheduled.meal.date, '2026-10-22');
	assert.equal(scheduled.state.shopping.length, 1);
	assert.equal(scheduled.state.shopping[0].sourceKey, 'week:2026-10-19');

	for (const badDate of [
		'',
		'   ',
		' 2026-10-22 ',
		'2026-1-02',
		'not-a-date',
		'2026-02-29',
		'2026-02-30',
		'2026-13-01',
		'2026/10/22',
		'2026-10-22T00:00:00Z'
	]) {
		const editAttempt = savePlannedMealChanges(scheduled.state, {
			mealId: 'meal-1',
			date: badDate,
			slot: 'Dinner',
			servings: 4
		});
		assert.equal(editAttempt.status, 'invalid-date', `expected invalid-date for "${badDate}"`);
		assert.equal(editAttempt.state, scheduled.state);
		assert.equal(editAttempt.state.meals[0].date, '2026-10-22');
		assert.equal(editAttempt.state.meals[0].servings, 2);
	}
});

test('weekStartForDate handles undefined and Date/string inputs safely', () => {
	assert.equal(weekStartForDate(undefined), '');
	assert.equal(weekStartForDate('2026-10-23'), '2026-10-19');
	assert.equal(weekStartForDate(new Date(2026, 9, 25, 12, 0, 0)), '2026-10-19');
});

test('rankRecipes and rankPantryRecipes compare hands-on effort against maxTime and learnedTimeSignal without penalizing make-ahead recipes', () => {
	const now = new Date(2026, 9, 22);
	const favoriteQuick = recipe({
		id: 'fav-quick',
		title: 'Quick Stir-Fry',
		time: 20,
		rating: 5,
		ingredients: [{ name: 'soy sauce', quantity: 1, unit: 'tbsp' }]
	});
	const stockedMakeAhead = recipe({
		id: 'marinated-tofu',
		title: 'Marinated Crispy Tofu',
		prepTime: 15,
		cookTime: 10,
		time: 265, // 4h passive marinating, 25m active
		difficulty: 'Easy',
		ingredients: [{ name: 'tofu', quantity: 1, unit: 'block' }]
	});
	const slowCooker = recipe({
		id: 'slow-chili',
		title: 'Slow-Cooker Bean Chili',
		prepTime: 15,
		cookTime: 480,
		time: 495, // 15m active, 8h passive appliance
		difficulty: 'Easy',
		ingredients: [{ name: 'black beans', quantity: 2, unit: 'can' }]
	});
	const longActiveLegacy = recipe({
		id: 'long-legacy',
		title: 'Four-Hour Braised Ragù',
		time: 240, // legacy single time => 240m hands-on
		difficulty: 'Hard',
		ingredients: [{ name: 'tofu', quantity: 1, unit: 'block' }]
	});
	const unstockedQuick = recipe({
		id: 'unstocked-quick',
		title: 'Salmon Bowl',
		time: 25,
		difficulty: 'Easy',
		ingredients: [{ name: 'salmon', quantity: 1, unit: 'lb' }]
	});

	const pantryItems = [
		pantry('tofu', 1, 'block', '2026-10-24'),
		pantry('black beans', 2, 'can', '2026-10-30')
	];
	const prefs = preferences({ maxTime: 30, complexity: 'Easy' });

	const ranked = rankRecipes(
		[longActiveLegacy, unstockedQuick, stockedMakeAhead, slowCooker, favoriteQuick],
		pantryItems,
		prefs,
		now
	);

	// Stocked make-ahead (25m active <= 30m maxTime) and slow-cooker (15m active <= 30m maxTime)
	// avoid the -6 maxTime penalty and beat both unstocked quick and legacy 240m recipes.
	assert.ok(
		ranked.findIndex((r) => r.id === 'marinated-tofu') <
			ranked.findIndex((r) => r.id === 'unstocked-quick')
	);
	assert.ok(
		ranked.findIndex((r) => r.id === 'slow-chili') <
			ranked.findIndex((r) => r.id === 'unstocked-quick')
	);
	assert.ok(
		ranked.findIndex((r) => r.id === 'unstocked-quick') <
			ranked.findIndex((r) => r.id === 'long-legacy')
	);

	const pantryRanked = rankPantryRecipes(
		[longActiveLegacy, stockedMakeAhead],
		pantryItems,
		prefs,
		undefined,
		now
	);
	assert.deepEqual(
		pantryRanked.map((r) => r.id),
		['marinated-tofu', 'long-legacy']
	);
});

test('singular and plural count-scoped containers and herbs reconcile across shopping, pantry transfers, and meal deductions', () => {
	assert.equal(convertCompatibleQuantity(2, 'jars', 'jar'), 2);
	assert.equal(convertCompatibleQuantity(3, 'pkgs', 'package'), 3);
	assert.equal(convertCompatibleQuantity(4, 'sprigs', 'sprig'), 4);
	assert.equal(convertCompatibleQuantity(2, 'tins', 'can'), 2);
	assert.equal(convertCompatibleQuantity(1, 'jar', 'each'), undefined);
	assert.equal(convertCompatibleQuantity(1, 'package', 'oz'), undefined);
	assert.equal(convertCompatibleQuantity(1, 'stick', 'oz'), undefined);
	assert.equal(convertCompatibleQuantity(2, 'cans (14 ounces)', 'can (14 oz)'), 2);
	assert.equal(convertCompatibleQuantity(1, 'can (28 oz)', 'can (14 oz)'), undefined);
	assert.equal(convertCompatibleQuantity(1, 'package (16 oz)', 'package (14 oz)'), undefined);

	const bakedZiti = recipe({
		id: 'baked-ziti',
		servings: 4,
		ingredients: [
			{ name: 'marinara', quantity: 2, unit: 'jar' },
			{ name: 'fresh rosemary', quantity: 3, unit: 'sprig' },
			{ name: 'lasagna noodles', quantity: 1, unit: 'box' },
			{ name: 'baby spinach', quantity: 2, unit: 'bag' }
		]
	});

	const stocked = transferPurchasedItemsToPantry(
		[
			pantry('marinara', 1, 'jars'),
			pantry('rosemary', 5, 'sprigs'),
			pantry('lasagna noodles', 1, 'boxes')
		],
		[
			shopping('buy-marinara', 'marinara', 1, 'jar', true),
			shopping('buy-spinach', 'baby spinach', 2, 'bags', true)
		],
		() => 'spinach-lot'
	);

	assert.equal(stocked.find((item) => item.name === 'marinara')?.quantity, 2);
	assert.equal(stocked.find((item) => item.name === 'marinara')?.unit, 'jars');

	const now = new Date('2026-11-24T12:00:00Z');
	const meals = [
		{ id: 'dinner-ziti', date: '2026-11-24', slot: 'Dinner', recipeId: 'baked-ziti', servings: 4 }
	];
	assert.deepEqual(buildShoppingList([bakedZiti], stocked, meals, now), []);

	const retired = retireCheckedShoppingItems(
		[shopping('wk-jar', 'marinara', 2, 'jars', true, 'week:2026-11-23')],
		[{ name: 'marinara', quantity: 1, unit: 'jar' }],
		now
	);
	assert.equal(retired.length, 1);
	assert.equal(retired[0].quantity, 1);

	const afterMeal = completeMeal(
		state({
			pantry: stocked,
			recipes: [bakedZiti],
			meals
		}),
		'dinner-ziti',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-11-24T19:00:00Z')
	);

	assert.equal(afterMeal.pantry.find((item) => item.name === 'marinara')?.quantity, 0);
	assert.equal(afterMeal.pantry.find((item) => item.name === 'rosemary')?.quantity, 2);
	assert.equal(afterMeal.pantry.find((item) => item.name === 'lasagna noodles')?.quantity, 0);
	assert.equal(afterMeal.pantry.find((item) => item.name === 'baby spinach')?.quantity, 0);

	// Checked shopping offsets, pantry transfers, and completeRecipe never cross-match different package sizes.
	const reconciledDifferentSizes = reconcileShoppingList(
		[
			shopping('chk-28', 'crushed tomatoes', 2, 'can (28 oz)', true, 'week:2026-11-23'),
			shopping('chk-14', 'crushed tomatoes', 1, 'cans (14 ounces)', true, 'week:2026-11-23')
		],
		[{ id: 'gen-14', name: 'crushed tomatoes', quantity: 2, unit: 'can (14 oz)', checked: false }],
		'week:2026-11-23'
	);
	assert.deepEqual(
		reconciledDifferentSizes
			.filter((item) => !item.checked)
			.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[{ name: 'crushed tomatoes', quantity: 1, unit: 'can (14 oz)' }]
	);

	let lotSeq = 0;
	const transferredSized = transferPurchasedItemsToPantry(
		[
			{ ...pantry('crushed tomatoes', 1, 'can (28 oz)'), id: 'p-28' },
			{ ...pantry('crushed tomatoes', 1, 'can (14 oz)'), id: 'p-14' }
		],
		[shopping('buy-14', 'crushed tomatoes', 2, 'cans (14 ounces)', true)],
		() => `new-lot-${++lotSeq}`
	);
	assert.equal(transferredSized.find((item) => item.id === 'p-28')?.quantity, 1);
	assert.equal(transferredSized.find((item) => item.id === 'p-14')?.quantity, 3);

	const tofuStirFry14 = recipe({
		id: 'tofu-14-recipe',
		servings: 2,
		ingredients: [{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)' }]
	});
	const afterDirectSizedCook = completeRecipe(
		state({
			pantry: [{ ...pantry('firm tofu', 2, 'package (16 oz)'), id: 'tofu-16-only' }],
			recipes: [tofuStirFry14],
			meals: []
		}),
		'tofu-14-recipe',
		{ servings: 2, deductPantry: true, leftoverServings: 0, createId: () => 'direct-sized' },
		now
	);
	assert.equal(afterDirectSizedCook.pantry.find((item) => item.id === 'tofu-16-only')?.quantity, 2);
});

test('upsertRecipe preserves omitted source and sourceName while saveEditedRecipe clears blank values to undefined for clean offline-sync retirement and export compatibility', async () => {
	const { isDeepStrictEqual } = await import('node:util');
	const { mergeKitchenStates } = await import('#lib/offline-sync.ts');
	const { sanitizeKitchenState: sanitizeExportState } = await import('#lib/kitchen-export.ts');
	process.env.FLAVORITHM_DB_PATH = ':memory:';
	const { validateAppState } = await import('#lib/server/db.ts');
	const now = new Date('2026-11-29T12:00:00Z');

	const baseRecipe = recipe({
		id: 'family-ragu',
		title: 'Sunday Ragu',
		source: 'https://www.seriouseats.com/slow-cooked-bolognese-sauce-recipe',
		sourceName: 'Nonna Rosa',
		saved: true
	});
	const initial = state({ recipes: [baseRecipe] });

	// 1. Omitted source & sourceName in upsertRecipe preserve existing attribution.
	const partialUpdate = structuredClone(baseRecipe);
	delete partialUpdate.source;
	delete partialUpdate.sourceName;
	partialUpdate.servings = 6;
	const afterUpsert = upsertRecipe(initial, partialUpdate, now);
	assert.equal(
		afterUpsert.recipes[0].source,
		'https://www.seriouseats.com/slow-cooked-bolognese-sauce-recipe'
	);
	assert.equal(afterUpsert.recipes[0].sourceName, 'Nonna Rosa');
	assert.ok(validateAppState(afterUpsert));

	// 2. Clearing source & sourceName in saveEditedRecipe omits both keys (undefined, never "").
	const clearedInEditor = saveEditedRecipe(
		afterUpsert,
		{ ...afterUpsert.recipes[0], source: '   ', sourceName: '' },
		now
	);
	assert.equal(clearedInEditor.recipes[0].source, undefined);
	assert.equal(clearedInEditor.recipes[0].sourceName, undefined);
	assert.equal('source' in clearedInEditor.recipes[0], false);
	assert.equal('sourceName' in clearedInEditor.recipes[0], false);
	assert.ok(validateAppState(clearedInEditor));

	// 3. Offline sync matches server-round-tripped JSON cleanly with zero conflicts.
	const serverRoundTripped = JSON.parse(JSON.stringify(validateAppState(clearedInEditor)));
	assert.equal(isDeepStrictEqual(clearedInEditor, serverRoundTripped), true);
	const merged = mergeKitchenStates(afterUpsert, clearedInEditor, serverRoundTripped);
	assert.deepEqual(merged.conflicts, []);
	assert.equal('source' in merged.state.recipes[0], false);
	assert.equal('sourceName' in merged.state.recipes[0], false);

	// 4. Existing household snapshots without sourceName and new snapshots with sourceName export cleanly.
	const exportedKitchen = sanitizeExportState(afterUpsert);
	const exportedRagu = exportedKitchen.recipes.find((r) => r.id === 'family-ragu');
	assert.equal(exportedRagu?.sourceName, 'Nonna Rosa');
	assert.equal(
		exportedRagu?.source,
		'https://www.seriouseats.com/slow-cooked-bolognese-sauce-recipe'
	);
});

test('parsed pantry lines with thousands commas, prep clauses, multipliers, and container units match explicit deductPantry', () => {
	const now = new Date('2026-10-20T18:00:00Z');
	const parsed = parseIngredientLines(
		[
			'1,500 g boneless chicken thighs, trimmed [Meat]',
			'2 cans chickpeas, drained and rinsed [Pantry]',
			'2x jars marinara sauce [Pantry]',
			'2 large heads of broccoli, cut into florets [Produce]',
			'3-4 medium stalks of celery, finely diced [Produce]'
		].join('\n')
	);
	let counter = 0;
	const stocked = addPantryItems(
		state({ pantry: [] }),
		parsed.map((entry, idx) => ({
			id: `add-${idx + 1}`,
			name: entry.name,
			quantity: entry.quantity,
			unit: entry.unit,
			category: entry.category,
			checked: true
		})),
		now,
		() => `lot-${++counter}`
	).pantry;

	const supper = recipe({
		id: 'traybake',
		title: 'Chicken & Chickpea Traybake',
		servings: 4,
		ingredients: [
			{ name: 'chicken thighs', quantity: 0.5, unit: 'kg' },
			{ name: 'chickpeas', quantity: 1, unit: 'can' },
			{ name: 'marinara sauce', quantity: 1, unit: 'jars' },
			{ name: 'broccoli', quantity: 1, unit: 'head' },
			{ name: 'celery', quantity: 2, unit: 'stalks' }
		]
	});

	const base = state({
		pantry: stocked,
		recipes: [supper],
		meals: [
			{ id: 'dinner-1', date: '2026-10-20', slot: 'Dinner', recipeId: 'traybake', servings: 4 }
		]
	});

	// Explicit deductPantry: false leaves every parsed pantry lot untouched
	const withoutDeduction = completeMeal(
		base,
		'dinner-1',
		{ deductPantry: false, leftoverServings: 0 },
		now
	);
	assert.deepEqual(withoutDeduction.pantry, stocked);

	// Explicit deductPantry: true matches cleaned names and compatible units across mass and count dimensions
	const withDeduction = completeMeal(
		base,
		'dinner-1',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	const byId = new Map(withDeduction.pantry.map((item) => [item.id, item]));
	assert.equal(byId.get('lot-1')?.quantity, 1000);
	assert.equal(byId.get('lot-1')?.unit, 'g');
	assert.equal(byId.get('lot-2')?.quantity, 1);
	assert.equal(byId.get('lot-2')?.unit, 'can');
	assert.equal(byId.get('lot-3')?.quantity, 1);
	assert.equal(byId.get('lot-3')?.unit, 'jar');
	assert.equal(byId.get('lot-4')?.quantity, 1);
	assert.equal(byId.get('lot-4')?.unit, 'head');
	assert.equal(byId.get('lot-5')?.quantity, 1);
	assert.equal(byId.get('lot-5')?.unit, 'stalk');

	// Direct unscheduled recipe completion (#84) respects explicit deductPantry on parsed lots too
	const directWithoutDeduction = completeRecipe(
		state({ pantry: stocked, recipes: [supper], meals: [] }),
		'traybake',
		{ servings: 4, deductPantry: false, leftoverServings: 0, createId: () => 'direct-1' },
		now
	);
	assert.deepEqual(directWithoutDeduction.pantry, stocked);

	const directWithDeduction = completeRecipe(
		state({ pantry: stocked, recipes: [supper], meals: [] }),
		'traybake',
		{ servings: 4, deductPantry: true, leftoverServings: 0, createId: () => 'direct-2' },
		now
	);
	assert.deepEqual(directWithDeduction.pantry, withDeduction.pantry);
});

test('sortPantryItems and groupPantryByCategory order categories, calendar dates, names, and added order without mutating input', () => {
	const items: Ingredient[] = [
		{ id: 'rice', name: 'Jasmine rice', quantity: 2, unit: 'cups', category: 'Grains' },
		{
			id: 'yogurt',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy & eggs',
			expires: '2026-11-23'
		},
		{
			id: 'milk',
			name: 'Almond milk',
			quantity: 1,
			unit: 'carton',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		},
		{
			id: 'basil',
			name: 'Basil',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce',
			expires: '2026-11-23'
		},
		{
			id: 'bad-date',
			name: 'Mystery jar',
			quantity: 1,
			unit: 'jar',
			category: '   ',
			expires: '2026-02-30'
		}
	];
	const snapshot = items.map((item) => item.id);

	assert.deepEqual(
		sortPantryItems(items, 'expires').map((item) => item.id),
		['milk', 'basil', 'yogurt', 'rice', 'bad-date']
	);
	assert.deepEqual(
		sortPantryItems(items, 'name').map((item) => item.id),
		['milk', 'basil', 'yogurt', 'rice', 'bad-date']
	);
	assert.deepEqual(
		sortPantryItems(items, 'category').map((item) => item.id),
		['milk', 'yogurt', 'rice', 'bad-date', 'basil']
	);
	assert.deepEqual(
		sortPantryItems(items, 'added').map((item) => item.id),
		snapshot
	);
	assert.deepEqual(
		items.map((item) => item.id),
		snapshot
	);

	const groups = groupPantryByCategory(items);
	assert.deepEqual(
		groups.map((group) => ({
			label: group.label,
			count: group.count,
			ids: group.items.map((i) => i.id)
		})),
		[
			{ label: 'Dairy & eggs', count: 2, ids: ['milk', 'yogurt'] },
			{ label: 'Grains', count: 1, ids: ['rice'] },
			{ label: 'Pantry', count: 1, ids: ['bad-date'] },
			{ label: 'Produce', count: 1, ids: ['basil'] }
		]
	);
});

test('pantry and shopping sorting reuse module-scoped Intl.Collator instances and match localeCompare ordering', () => {
	const items: Ingredient[] = [
		{ id: 'upper-apple', name: '  Apple ', quantity: 1, unit: 'each', category: 'Produce' },
		{ id: 'lower-apple', name: 'apple', quantity: 2, unit: 'each', category: 'produce' },
		{
			id: 'cafe-accent',
			name: 'Café beans',
			quantity: 1,
			unit: 'bag',
			category: 'Pantry',
			expires: '2026-11-20'
		},
		{
			id: 'cafe-plain',
			name: 'Cafe beans',
			quantity: 1,
			unit: 'bag',
			category: 'Pantry',
			expires: '2026-11-19'
		},
		{ id: 'basil-trimmed', name: '  Basil', quantity: 1, unit: 'bunch', category: 'Produce' },
		{ id: 'almond', name: 'Almond milk', quantity: 1, unit: 'carton', category: 'Dairy & eggs' }
	];
	const shopping: ShoppingItem[] = [
		{ id: 's-1', name: '  Apple ', quantity: 1, unit: 'each', checked: false },
		{ id: 's-2', name: 'apple', quantity: 1, unit: 'each', checked: false },
		{ id: 's-3', name: 'Café beans', quantity: 1, unit: 'bag', checked: false },
		{ id: 's-4', name: 'Cafe beans', quantity: 1, unit: 'bag', checked: false },
		{ id: 's-5', name: 'Almond milk', quantity: 1, unit: 'carton', checked: true }
	];

	const compareRef = (a: string, b: string) =>
		a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b);

	const expectedByName = items
		.map((item, index) => ({ item, index }))
		.sort((a, b) => compareRef(a.item.name.trim(), b.item.name.trim()) || a.index - b.index)
		.map((entry) => entry.item.id);
	const expectedCategories = ['Dairy & eggs', 'Pantry', 'Produce'].sort((a, b) =>
		a.localeCompare(b)
	);
	const expectedShopping = shopping
		.map((item, index) => ({ item, index }))
		.sort(
			(a, b) =>
				(a.item.checked ? 1 : 0) - (b.item.checked ? 1 : 0) ||
				compareRef(a.item.name.trim(), b.item.name.trim()) ||
				a.index - b.index
		)
		.map((entry) => entry.item.id);

	const originalLocaleCompare = String.prototype.localeCompare;
	const originalCollator = Intl.Collator;
	let localeCompareCalls = 0;
	let collatorConstructions = 0;
	String.prototype.localeCompare = function (...args: Parameters<typeof originalLocaleCompare>) {
		localeCompareCalls += 1;
		return originalLocaleCompare.apply(this, args);
	};
	Intl.Collator = new Proxy(originalCollator, {
		construct(target, args, newTarget) {
			collatorConstructions += 1;
			return Reflect.construct(target, args, newTarget);
		}
	});
	try {
		assert.deepEqual(
			sortPantryItems(items, 'name').map((item) => item.id),
			expectedByName
		);
		assert.deepEqual(
			sortPantryItems(items, 'category').map((item) => item.id),
			groupPantryByCategory(items).flatMap((group) => group.items.map((item) => item.id))
		);
		assert.deepEqual(
			listPantryCategories(items).map((option) => option.label),
			expectedCategories
		);
		assert.deepEqual(
			sortShoppingItems(shopping, 'name').map((item) => item.id),
			expectedShopping
		);
	} finally {
		String.prototype.localeCompare = originalLocaleCompare;
		Intl.Collator = originalCollator;
	}

	assert.equal(localeCompareCalls, 0);
	assert.equal(collatorConstructions, 0);
});

test('filterPantryItems stock filter and summarizePantryStock separate active and depleted zero-quantity rows', () => {
	const now = new Date(2026, 10, 21, 12, 0);
	const items: Ingredient[] = [
		{ id: 'oil', name: 'Olive oil', quantity: 0.5, unit: 'cup', category: 'Oils & condiments' },
		{ id: 'beans', name: 'Chickpeas', quantity: 0, unit: 'can', category: 'Canned goods' },
		{
			id: 'spinach',
			name: 'Baby spinach',
			quantity: 0,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-11-18'
		},
		{
			id: 'milk',
			name: 'Whole milk',
			quantity: 1,
			unit: 'qt',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		}
	];

	assert.deepEqual(summarizePantryStock(items), {
		total: 4,
		inStock: 2,
		lowStock: 0,
		depleted: 2
	});
	assert.deepEqual(
		filterPantryItems(
			items,
			{ query: '', category: 'all', expiry: 'all', stock: 'in-stock' },
			now
		).map((item) => item.id),
		['oil', 'milk']
	);
	assert.deepEqual(
		filterPantryItems(
			items,
			{ query: '', category: 'all', expiry: 'all', stock: 'out-of-stock' },
			now
		).map((item) => item.id),
		['beans', 'spinach']
	);
	assert.deepEqual(
		filterPantryItems(
			items,
			{ query: '', category: 'all', expiry: 'expired', stock: 'out-of-stock' },
			now
		).map((item) => item.id),
		[]
	);
});

test('normalizePantryDraft trims edited names to 200 characters and falls back to previous name when blank', () => {
	const renamed = normalizePantryDraft(
		{
			name: '  Smoked paprika  ',
			quantity: 2,
			unit: 'tbsp',
			category: 'Spices',
			expires: ''
		},
		'Paprika'
	);
	assert.equal(renamed.name, 'Smoked paprika');

	const blankFallback = normalizePantryDraft(
		{
			name: '    ',
			quantity: 1,
			unit: 'jar',
			category: 'Spices',
			expires: ''
		},
		'Sweet paprika'
	);
	assert.equal(blankFallback.name, 'Sweet paprika');

	const clamped = normalizePantryDraft(
		{
			name: `  ${'n'.repeat(245)}  `,
			quantity: 1,
			unit: 'bag',
			category: 'Grains',
			expires: ''
		},
		'Rice'
	);
	assert.equal(clamped.name.length, 200);
	assert.equal(clamped.name, 'n'.repeat(200));
});

test('shopping-to-pantry transfer resolves categories from matching pantry lots before inferring canonical categories and bracketed tags', () => {
	assert.equal(canonicalizePantryCategory('dairy'), 'Dairy & eggs');
	assert.equal(canonicalizePantryCategory('condiments'), 'Oils & condiments');
	assert.equal(canonicalizePantryCategory('Baking essentials'), 'Baking essentials');
	assert.deepEqual(extractIngredientCategoryTag('2 Haas avocados [Produce]'), {
		name: '2 Haas avocados',
		category: 'Produce'
	});
	assert.equal(inferIngredientCategory('extra virgin olive oil'), 'Oils & condiments');
	assert.equal(inferIngredientCategory('boneless chicken thighs'), 'Proteins');
	assert.equal(inferIngredientCategory('canned diced tomatoes'), 'Canned goods');
	assert.equal(inferIngredientCategory('ground cumin'), 'Spices');
	assert.equal(inferIngredientCategory('oregano'), 'Spices');
	assert.equal(inferIngredientCategory('dried oregano'), 'Spices');
	assert.equal(inferIngredientCategory('fresh oregano'), 'Produce');
	assert.equal(inferIngredientCategory('fresh sage'), 'Produce');
	assert.equal(inferIngredientCategory('arborio rice'), 'Grains');
	assert.equal(inferIngredientCategory('greek yogurt'), 'Dairy & eggs');
	assert.equal(inferIngredientCategory('baby spinach'), 'Produce');

	const existingPantry: Ingredient[] = [
		// Depleted custom-categorized lot should still supply its category on restock transfer.
		{ id: 'depleted-miso', name: 'white miso', quantity: 0, unit: 'tub', category: 'Ferments' },
		// Expired lot should still supply its category for a fresh lot.
		{
			id: 'expired-milk',
			name: 'oat milk',
			quantity: 1,
			unit: 'carton',
			category: 'Plant dairy',
			expires: '2026-01-10'
		},
		// Sample lot supplies category when no non-sample custom lot exists, but loses to user custom lot.
		{
			id: 'sample-tahini',
			name: 'tahini',
			quantity: 1,
			unit: 'jar',
			category: 'Oils & condiments',
			sample: true
		}
	];

	let seq = 0;
	const nextState = movePurchasesToPantry(
		state({
			pantry: existingPantry,
			shopping: [
				shopping('s-miso', 'White miso', 1, 'jar', true),
				shopping('s-milk', 'oat milk', 2, 'cartons', true),
				shopping('s-tahini', 'tahini', 1, 'bottle', true),
				shopping('s-salmon', 'salmon fillets', 2, 'lb', true),
				shopping('s-tagged', 'nutritional yeast [Spices]', 1, 'bag', true)
			]
		}),
		new Date('2026-10-20T12:00:00Z'),
		() => `moved-${++seq}`
	);

	const movedById = new Map(nextState.pantry.map((item) => [item.id, item]));
	assert.equal(movedById.get('moved-1')?.category, 'Ferments');
	assert.equal(movedById.get('moved-2')?.category, 'Plant dairy');
	assert.equal(movedById.get('moved-3')?.category, 'Oils & condiments');
	assert.equal(movedById.get('moved-4')?.category, 'Proteins');
	assert.equal(movedById.get('moved-5')?.name, 'nutritional yeast');
	assert.equal(movedById.get('moved-5')?.category, 'Spices');
});

test('pure shopping helpers compute remaining counts, filter rows, format exports, and reset empty filters', () => {
	const items = [
		shopping('milk', 'milk', 2, 'cups', false),
		shopping('eggs', 'eggs', 12, 'each', true),
		shopping('lemons', 'lemons', 3, 'each', false)
	];

	assert.equal(countRemainingShoppingItems([]), 0);
	assert.equal(countRemainingShoppingItems(items), 2);
	assert.equal(countRemainingShoppingItems(items.map((item) => ({ ...item, checked: true }))), 0);

	assert.equal(filterShoppingItems(items, 'all'), items);
	assert.deepEqual(
		filterShoppingItems(items, 'unpurchased').map((item) => item.id),
		['milk', 'lemons']
	);

	assert.equal(resolveShoppingFilter(items, 'unpurchased'), 'unpurchased');
	assert.equal(resolveShoppingFilter(items, 'all'), 'all');
	assert.equal(resolveShoppingFilter([], 'unpurchased'), 'all');

	assert.equal(
		formatShoppingExportText(filterShoppingItems(items, 'all')),
		'☐ 2 cups milk\n✓ 12 each eggs\n☐ 3 each lemons'
	);
	assert.equal(
		formatShoppingExportText(filterShoppingItems(items, 'unpurchased')),
		'☐ 2 cups milk\n☐ 3 each lemons'
	);
	assert.equal(
		formatShoppingExportText([
			shopping('milk-cup', 'milk', 0.577325, 'cup', false),
			shopping('saffron-tsp', 'saffron', 0.005, 'tsp', true),
			shopping('eggs-unitless', 'eggs', 0.333333, '', false)
		]),
		'☐ 0.58 cup milk\n✓ 0.005 tsp saffron\n☐ 0.33 eggs'
	);
	assert.equal(formatShoppingExportText([]), '');
});

type ShoppingHarnessApi = {
	kitchen: AppState;
	page: string;
	modal: string;
	scanBusy: boolean;
	pantryInput: string;
	pantryExpires: string;
	stagedScanItems: Array<{
		id: string;
		name: string;
		quantity: number | string | null;
		unit: string;
		category: string;
		expires?: string;
	}>;
	formSubmitted: boolean;
	readonly stagedScanErrors: Map<string, { name: string; quantity: string }>;
	readonly stagedScanExpiryErrors: Map<string, string>;
	readonly pantryFieldError: string;
	readonly pantryExpiresError: string;
	scanReviewOwner: string;
	readonly scanReviewReady: boolean;
	butlerOpen: boolean;
	user: User | null;
	shoppingFilter: ShoppingFilter;
	shoppingSourceFilter: string;
	shoppingText: string;
	deductPantry: boolean;
	readonly checkedCount: number;
	readonly remainingShoppingCount: number;
	readonly visibleShopping: ShoppingItem[];
	readonly shoppingSourceOptions: ShoppingSourceScopeOption[];
	readonly visibleShoppingRows: Array<{
		item: ShoppingItem;
		attribution: ShoppingItemAttribution;
		dishes: Array<ShoppingDishLink & { ariaLabel: string }>;
	}>;
	readonly selected: Recipe | null;
	readonly selectedMealServings: number | undefined;
	readonly toast: string;
	readonly toastUndo: (() => void) | null;
	addShoppingQuickItem: () => void;
	exportList: () => Promise<void>;
	movePurchasedToPantry: () => void;
	removePantryItem: (item: AppState['pantry'][number]) => void;
	removeShoppingItem: (item: ShoppingItem) => void;
	selectShoppingSourceFilter: (nextSource: string) => void;
	clearActiveShoppingScope: () => void;
	openShoppingAttributionRecipe: (dish: ShoppingDishLink) => void;
	commitInlineEdits: () => void;
	shoppingFor: (items: Recipe[], meals: AppState['meals'] | undefined, sourceKey: string) => void;
	freshKitchen: () => void;
	clearHouseholdViewState: () => void;
	openButlerControl: (target: string) => void;
	openCookDialog: (meal: Meal) => void;
	markMealCooked: (event?: SubmitEvent) => Promise<void>;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	removeStagedScanItem: (id: string) => void;
	restockPantryItems: (selectedIds?: string[]) => Promise<void>;
	applyButler: (commands: butlerMod.ButlerCommand[], expectedSnapshot: string) => Promise<string>;
	startEditingShoppingItem: (item: ShoppingItem) => Promise<void>;
	setEditingDraftName: (name: string) => void;
	startEditingShoppingNote: (item: ShoppingItem) => Promise<void>;
	finishEditingShoppingNote: (item: ShoppingItem) => Promise<void>;
	clearEditingShoppingNote: (item: ShoppingItem) => Promise<void>;
	cancelEditingShoppingNote: () => Promise<void>;
	setEditingNoteText: (note: string) => void;
	readonly editingShoppingNoteId: string;
	handleWindowKeydown: (e: {
		key: string;
		defaultPrevented?: boolean;
		target?: unknown;
		preventDefault?: () => void;
	}) => void;
};

function createShoppingPageHarness() {
	const hookedSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onShoppingPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get scanBusy() { return scanBusy; },
		set scanBusy(value: boolean) { scanBusy = value; },
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get pantryExpires() { return pantryExpires; },
		set pantryExpires(value: string) { pantryExpires = value; },
		get stagedScanItems() { return stagedScanItems; },
		set stagedScanItems(value: StagedPantryItem[]) { stagedScanItems = value; },
		get formSubmitted() { return formSubmitted; },
		set formSubmitted(value: boolean) { formSubmitted = value; },
		get stagedScanErrors() { return stagedScanErrors; },
		get stagedScanExpiryErrors() { return stagedScanExpiryErrors; },
		get pantryFieldError() { return pantryFieldError; },
		get pantryExpiresError() { return pantryExpiresError; },
		get scanReviewOwner() { return scanReviewOwner; },
		set scanReviewOwner(value: string) { scanReviewOwner = value; },
		get scanReviewReady() { return scanReviewReady; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(value: boolean) { butlerOpen = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get shoppingFilter() { return shoppingFilter; },
		set shoppingFilter(value: ShoppingFilter) { shoppingFilter = value; },
		get shoppingSourceFilter() { return shoppingSourceFilter; },
		set shoppingSourceFilter(value: string) { shoppingSourceFilter = value; },
		get shoppingText() { return shoppingText; },
		set shoppingText(value: string) { shoppingText = value; },
		get deductPantry() { return deductPantry; },
		set deductPantry(value: boolean) { deductPantry = value; },
		get checkedCount() { return checkedCount; },
		get remainingShoppingCount() { return remainingShoppingCount; },
		get visibleShopping() { return visibleShopping; },
		get shoppingSourceOptions() { return shoppingSourceOptions; },
		get visibleShoppingRows() { return visibleShoppingRows; },
		get selected() { return selected; },
		get selectedMealServings() { return selectedMealServings; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		get toastUndo() {
			return statusStore.state.toast?.undo
				? () => {
						statusStore.runToastUndo(statusOwner);
					}
				: null;
		},
		addShoppingQuickItem,
		exportList,
		movePurchasedToPantry,
		removePantryItem,
		removeShoppingItem,
		selectShoppingSourceFilter,
		clearActiveShoppingScope,
		openShoppingAttributionRecipe,
		commitInlineEdits,
		shoppingFor,
		freshKitchen,
		clearHouseholdViewState,
		openButlerControl,
		openCookDialog,
		markMealCooked,
		addIngredients,
		removeStagedScanItem,
		restockPantryItems,
		applyButler,
		startEditingShoppingItem,
		setEditingDraftName: (nextName: string) => {
			if (editingShoppingDraft) editingShoppingDraft.name = nextName;
		},
		startEditingShoppingNote,
		finishEditingShoppingNote,
		clearEditingShoppingNote,
		cancelEditingShoppingNote,
		setEditingNoteText: (nextNote: string) => {
			if (editingShoppingNoteDraft) editingShoppingNoteDraft.note = nextNote;
		},
		get editingShoppingNoteId() {
			return editingShoppingNoteId;
		},
		handleWindowKeydown
	});
`,
		'src/routes/+page.svelte'
	);
	const serverJs = compileSvelteServer(hookedSource, 'src/routes/+page.svelte');
	const clientScriptJs = compileSvelteClientScript(hookedSource, 'src/routes/+page.svelte');

	const motionOverride = { ...defaultMotionStub, prefersReducedMotion: () => true };
	const ssrAllowlist = createPageModulePreset(
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'#lib/motion.ts': motionOverride,
			'#lib/components/DisclosureButton.svelte': noopComponentModule
		},
		{ mode: 'server' }
	);
	const compileSsrChild = (filename: string) =>
		componentModule(
			loadSvelteServerComponent(
				compileSvelteServer(readRepoFile(filename), filename),
				ssrAllowlist,
				{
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
					RangeError,
					Promise,
					encodeURIComponent
				},
				filename
			)
		);
	ssrAllowlist['#lib/components/DialogCloseButton.svelte'] = compileSsrChild(
		'src/lib/components/DialogCloseButton.svelte'
	);
	ssrAllowlist['#lib/components/FormField.svelte'] = compileSsrChild(
		'src/lib/components/FormField.svelte'
	);
	ssrAllowlist['./FormField.svelte'] = ssrAllowlist['#lib/components/FormField.svelte'];
	ssrAllowlist['#lib/components/MobileDrawer.svelte'] = compileSsrChild(
		'src/lib/components/MobileDrawer.svelte'
	);
	ssrAllowlist['#lib/components/ModalDialog.svelte'] = compileSsrChild(
		'src/lib/components/ModalDialog.svelte'
	);
	ssrAllowlist['#lib/components/PantryView.svelte'] = compileSsrChild(
		'src/lib/components/PantryView.svelte'
	);
	ssrAllowlist['#lib/components/ShoppingView.svelte'] = compileSsrChild(
		'src/lib/components/ShoppingView.svelte'
	);

	const clientAllowlist = createPageModulePreset({
		svelte,
		'svelte/animate': svelteAnimate,
		'#lib/motion.ts': motionOverride
	});

	const renderShoppingHtml = (setup: (api: ShoppingHarnessApi) => void) => {
		let captured!: ShoppingHarnessApi;
		const PageServer = loadSvelteServerComponent(
			serverJs,
			ssrAllowlist,
			{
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
				RangeError,
				Promise,
				URL,
				Response,
				Request,
				AbortController,
				AbortSignal,
				crypto,
				console,
				setTimeout,
				clearTimeout,
				setInterval,
				clearInterval,
				localStorage: makeMemoryStorage(),
				window: { location: { assign: () => {}, reload: () => {} } },
				navigator: { onLine: true },
				__onShoppingPageInit: (api: ShoppingHarnessApi) => {
					captured = api;
					api.page = 'shopping';
					setup(api);
				}
			},
			'src/routes/+page.svelte'
		);
		const rendered = render(PageServer, {
			props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		});
		return { html: rendered.body, api: captured };
	};

	const createReactiveShopping = () => {
		let api!: ShoppingHarnessApi;
		const sharedPayloads: Array<{ title?: string; text?: string }> = [];
		const copiedTexts: string[] = [];
		const downloads: Array<{ filename: string; content: string; type: string }> = [];
		const blobUrls = new Map<string, { content: string; type: string }>();
		const navigatorState: {
			onLine: boolean;
			share?: (data: { title?: string; text?: string }) => Promise<void>;
			canShare?: (data: { title?: string; text?: string }) => boolean;
			clipboard?: { writeText: (text: string) => Promise<void> };
		} = {
			onLine: true,
			clipboard: {
				writeText: async (text: string) => {
					copiedTexts.push(text);
				}
			}
		};
		class RecordedBlob {
			readonly textContent: string;
			readonly type: string;
			constructor(parts: Array<string>, init?: { type?: string }) {
				this.textContent = parts.join('');
				this.type = init?.type ?? '';
			}
		}
		const customUrl = Object.assign(
			function URLProxy(input: string | URL, base?: string | URL) {
				return new URL(input, base);
			},
			{
				createObjectURL: (blob: unknown) => {
					const token = `blob:shopping-${blobUrls.size + 1}`;
					const recorded = blob as RecordedBlob;
					blobUrls.set(token, { content: recorded.textContent, type: recorded.type });
					return token;
				},
				revokeObjectURL: () => {}
			}
		);
		const PageClient = loadSvelteClientComponent(clientScriptJs, {
			allowlist: clientAllowlist,
			globals: {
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
				AbortController,
				AbortSignal,
				Blob: RecordedBlob,
				CSS: { escape: (value: string) => value },
				structuredClone,
				Promise,
				URL: customUrl,
				Response,
				Request,
				crypto,
				console,
				setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
				clearTimeout,
				setInterval,
				clearInterval,
				localStorage: makeMemoryStorage(),
				navigator: navigatorState,
				document: {
					documentElement: { dataset: {}, classList: { toggle: () => {} } },
					querySelector: () => null,
					createElement: (tag: string) => {
						const anchor = {
							tag,
							href: '',
							download: '',
							click: () => {
								const payload = blobUrls.get(anchor.href);
								downloads.push({
									filename: anchor.download,
									content: payload?.content ?? '',
									type: payload?.type ?? ''
								});
							}
						};
						return anchor;
					}
				},
				window: {
					location: { assign: () => {}, reload: () => {} },
					scrollTo: () => {}
				},
				fetch: async () =>
					new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					}),
				__onShoppingPageInit: (instance: ShoppingHarnessApi) => {
					api = instance;
				}
			},
			label: 'src/routes/+page.svelte'
		});
		const dispose = svelteClient.effect_root(() => {
			PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
		});
		return { api, navigatorState, sharedPayloads, copiedTexts, downloads, dispose };
	};

	return { renderShoppingHtml, createReactiveShopping };
}

test('+page.svelte shopping view renders remaining counts, gates 100% completion, and mounts a clean h2 empty state', () => {
	const { renderShoppingHtml } = createShoppingPageHarness();

	// 1. Mixed checked/unchecked list: Hide purchased & nav badge show remaining count (2), not checkedCount (1)
	const partial = renderShoppingHtml((api) => {
		api.kitchen = state({
			shopping: [
				shopping('milk', 'Milk', 2, 'cups', false),
				shopping('eggs', 'Eggs', 12, 'each', true),
				shopping('garlic', 'Garlic', 4, 'cloves', false)
			]
		});
	});
	assert.match(partial.html, /<span>Shopping list<\/span>(?:<!--[^>]*-->)*<small>2<\/small>/);
	assert.match(partial.html, /1 of 3 purchased/);
	assert.match(partial.html, /Show all<span class="filter-count">3<\/span>/);
	assert.match(partial.html, /Hide purchased<span class="filter-count">2<\/span>/);
	assert.doesNotMatch(partial.html, /<button[^>]*disabled[^>]*>[\s\S]*?Share list<\/button>/);
	assert.match(partial.html, /class="text-button shopping-transfer"/);

	// 2. 100% completion under Hide purchased: Share list disabled, .shopping-complete shown, .shopping-transfer omitted
	const completedHidden = renderShoppingHtml((api) => {
		api.kitchen = state({
			shopping: [
				shopping('milk', 'Milk', 2, 'cups', true),
				shopping('eggs', 'Eggs', 12, 'each', true)
			]
		});
		api.shoppingFilter = 'unpurchased';
	});
	assert.doesNotMatch(completedHidden.html, /<span>Shopping list<\/span>(?:<!--[^>]*-->)*<small>/);
	assert.match(completedHidden.html, /Show all<span class="filter-count">2<\/span>/);
	assert.match(completedHidden.html, /Hide purchased<span class="filter-count">0<\/span>/);
	assert.match(completedHidden.html, /<button[^>]*disabled[^>]*>[\s\S]*?Share list<\/button>/);
	assert.match(completedHidden.html, /class="shopping-complete"/);
	assert.doesNotMatch(completedHidden.html, /class="text-button shopping-transfer"/);

	// 3. 100% completion under Show all: Share list remains enabled and .shopping-transfer stays mounted
	const completedAll = renderShoppingHtml((api) => {
		api.kitchen = state({
			shopping: [shopping('milk', 'Milk', 2, 'cups', true)]
		});
		api.shoppingFilter = 'all';
	});
	assert.doesNotMatch(completedAll.html, /<button[^>]*disabled[^>]*>[\s\S]*?Share list<\/button>/);
	assert.match(completedAll.html, /class="text-button shopping-transfer"/);

	// 4. Empty list: progress, filters, and .shopping-transfer unmounted; .inline-add mounted; h2 in .empty-state
	const empty = renderShoppingHtml((api) => {
		api.kitchen = state({ shopping: [] });
	});
	assert.match(empty.html, /<button[^>]*disabled[^>]*>[\s\S]*?Share list<\/button>/);
	assert.doesNotMatch(empty.html, /class="section-line"[\s\S]*?Items to buy/);
	assert.doesNotMatch(empty.html, /class="shopping-progress"/);
	assert.doesNotMatch(empty.html, /class="shopping-filters"/);
	assert.doesNotMatch(empty.html, /class="shopping-complete"/);
	assert.doesNotMatch(empty.html, /class="text-button shopping-transfer"/);
	assert.match(empty.html, /class="inline-add"/);
	assert.match(empty.html, /aria-label="Add shopping item"/);
	assert.match(
		empty.html,
		/<div class="empty-state">[\s\S]*?<h2>Your shopping list is empty<\/h2>/
	);
	assert.doesNotMatch(empty.html, /<h3>Your shopping list is empty<\/h3>/);
});

test('+page.svelte exportList serializes visibleShopping, gates empty views, and resets shoppingFilter when emptied', async () => {
	const { createReactiveShopping } = createShoppingPageHarness();
	const harness = createReactiveShopping();
	try {
		const { api, navigatorState, sharedPayloads, copiedTexts, downloads } = harness;
		api.page = 'shopping';
		api.kitchen = state({
			shopping: [
				shopping('milk', 'Milk', 2, 'cups', false),
				shopping('eggs', 'Eggs', 12, 'each', true),
				shopping('lemons', 'Lemons', 3, 'each', false)
			]
		});

		// Show all exports both unchecked and checked rows in visible sort order (unpurchased-first by default)
		api.shoppingFilter = 'all';
		await api.exportList();
		assert.deepEqual(copiedTexts, ['☐ 2 cups Milk\n☐ 3 each Lemons\n✓ 12 each Eggs']);
		copiedTexts.length = 0;

		// Hide purchased commits inline edits and exports only visible unpurchased rows across clipboard, share, and download
		api.shoppingFilter = 'unpurchased';
		await api.startEditingShoppingItem(api.kitchen.shopping[0]!);
		api.setEditingDraftName('Oat milk');
		await api.exportList();
		assert.deepEqual(copiedTexts, ['☐ 2 cups Oat milk\n☐ 3 each Lemons']);
		copiedTexts.length = 0;

		navigatorState.share = async (data) => {
			sharedPayloads.push({ title: data.title, text: data.text });
		};
		await api.exportList();
		assert.deepEqual(sharedPayloads, [
			{ title: 'Shopping list', text: '☐ 2 cups Oat milk\n☐ 3 each Lemons' }
		]);
		sharedPayloads.length = 0;
		delete navigatorState.share;
		delete navigatorState.clipboard;

		await api.exportList();
		assert.deepEqual(downloads, [
			{
				filename: 'flavorithm-shopping.txt',
				content: '☐ 2 cups Oat milk\n☐ 3 each Lemons',
				type: 'text/plain'
			}
		]);
		downloads.length = 0;

		// Partial transfer to pantry preserves shoppingFilter === 'unpurchased' while unpurchased rows remain
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 2);
		assert.equal(api.shoppingFilter, 'unpurchased');

		// Marking remaining items purchased (100% completion under Hide purchased) gates exportList & Basil export-shopping
		for (const item of api.kitchen.shopping) item.checked = true;
		assert.equal(api.visibleShopping.length, 0);
		await api.exportList();
		api.openButlerControl('export-shopping');
		assert.equal(downloads.length, 0);

		// Switching to Show all at 100% completion exports all checked items
		api.shoppingFilter = 'all';
		await api.exportList();
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0]!.content, '✓ 2 cups Oat milk\n✓ 3 each Lemons');
		downloads.length = 0;

		// Full transfer to pantry empties kitchen.shopping and resets shoppingFilter to 'all'
		api.shoppingFilter = 'unpurchased';
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.shoppingFilter, 'all');

		// Partial deletion keeps 'unpurchased'; deleting the last item resets shoppingFilter to 'all'
		const first = shopping('a', 'Apples', 4, 'each', false);
		const second = shopping('b', 'Bananas', 6, 'each', false);
		api.kitchen = state({ shopping: [first, second] });
		api.shoppingFilter = 'unpurchased';
		api.removeShoppingItem(first);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.shoppingFilter, 'unpurchased');
		api.removeShoppingItem(second);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.shoppingFilter, 'all');

		// Sample cleanup emptying a sample weekly shopping list and session resets restore 'all'
		const sampleRecipe = recipe({
			id: 'sample-soup',
			servings: 2,
			ingredients: [{ name: 'celery', quantity: 2, unit: 'stalk' }]
		});
		api.kitchen = state({
			recipes: [sampleRecipe],
			meals: [
				{
					id: 'sample-dinner',
					date: '2026-10-21',
					slot: 'Dinner',
					recipeId: 'sample-soup',
					servings: 2,
					sample: true
				}
			],
			shopping: [shopping('wk-celery', 'celery', 2, 'stalk', false, 'week:2026-10-19')]
		});
		api.shoppingFilter = 'unpurchased';
		api.freshKitchen();
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.shoppingFilter, 'all');

		api.kitchen = state({ shopping: [shopping('salt', 'Salt', 1, 'box', false)] });
		api.shoppingFilter = 'unpurchased';
		api.clearHouseholdViewState();
		assert.equal(api.shoppingFilter, 'all');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte preserves #79 shopping order and #85/#97 explicit deduction and checked-row behavior across filters and exports', async () => {
	const { createReactiveShopping } = createShoppingPageHarness();
	const harness = createReactiveShopping();
	try {
		const { api, copiedTexts } = harness;
		api.page = 'shopping';
		const pasta = recipe({
			id: 'pasta',
			title: 'Garlic Pasta',
			servings: 2,
			ingredients: [
				{ name: 'pasta', quantity: 200, unit: 'g' },
				{ name: 'garlic', quantity: 4, unit: 'clove' }
			]
		});
		const plannedDinner: Meal = {
			id: 'dinner-1',
			date: '2026-11-30',
			slot: 'Dinner',
			recipeId: 'pasta',
			servings: 2
		};

		api.kitchen = shopMealPlanScope(
			state({
				recipes: [pasta],
				pantry: [
					{ id: 'p-garlic', name: 'garlic', quantity: 6, unit: 'clove', category: 'Produce' }
				],
				meals: [plannedDinner],
				shopping: [
					shopping('manual-bought', 'Butter', 1, 'stick', true),
					shopping('manual-open', 'Lemon', 2, 'each', false)
				]
			}),
			'week:2026-11-30',
			new Date('2026-11-30T12:00:00Z')
		).state;

		// #79: unchecked retained + generated rows precede checked rows; quick-add inserts ahead of checked rows
		api.shoppingText = 'Parsley';
		api.addShoppingQuickItem();
		assert.deepEqual(
			api.kitchen.shopping.map((item) => ({ name: item.name, checked: item.checked })),
			[
				{ name: 'Lemon', checked: false },
				{ name: 'pasta', checked: false },
				{ name: 'Parsley', checked: false },
				{ name: 'Butter', checked: true }
			]
		);

		api.shoppingFilter = 'all';
		await api.exportList();
		assert.deepEqual(copiedTexts, [
			'☐ 2 each Lemon\n☐ 200 g pasta\n☐ 1 each Parsley\n✓ 1 stick Butter'
		]);
		copiedTexts.length = 0;

		// #85/#97: UI openCookDialog defaults deductPantry to false; completing without deduction preserves checked weekly rows
		const pastaRow = api.kitchen.shopping.find((item) => item.name === 'pasta');
		assert.ok(pastaRow);
		pastaRow.checked = true;
		api.shoppingFilter = 'unpurchased';

		api.openCookDialog(plannedDinner);
		assert.equal(api.deductPantry, false);
		await api.markMealCooked();
		assert.equal(api.kitchen.pantry[0]?.quantity, 6);
		assert.ok(api.kitchen.shopping.some((item) => item.name === 'pasta' && item.checked));
		assert.equal(api.shoppingFilter, 'unpurchased');

		// #85/#97: Basil meal.complete requires explicit deductPantry and retires checked rows when pantry stock is replenished
		const secondDinner: Meal = {
			id: 'dinner-2',
			date: '2026-12-01',
			slot: 'Dinner',
			recipeId: 'pasta',
			servings: 2
		};
		api.kitchen = {
			...api.kitchen,
			meals: [...api.kitchen.meals, secondDinner],
			shopping: [shopping('wk-pasta-checked', 'pasta', 400, 'g', true, 'week:2026-11-30')]
		};
		api.shoppingFilter = 'unpurchased';
		await api.applyButler(
			[
				{
					type: 'meal.complete',
					id: 'dinner-2',
					deductPantry: true,
					leftoverServings: 1
				}
			],
			JSON.stringify(api.kitchen)
		);
		assert.equal(api.kitchen.pantry[0]?.quantity, 2);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.kitchen.shopping[0]?.quantity, 200);
		assert.equal(api.kitchen.shopping[0]?.checked, true);
		assert.equal(api.shoppingFilter, 'unpurchased');

		// Replenishing pantry stock via Basil retires the remaining 200g checked weekly row and resets shoppingFilter to 'all'
		await api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: { id: 'p-pasta', name: 'pasta', quantity: 200, unit: 'g', category: 'Pantry' }
				}
			],
			JSON.stringify(api.kitchen)
		);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.shoppingFilter, 'all');

		// #160: weekly scope refresh preserves culinary demand units over larger pantry units and formats remainders in exportList
		const pancakes = recipe({
			id: 'pancakes',
			title: 'Pancakes',
			servings: 2,
			ingredients: [{ name: 'milk', quantity: 1, unit: 'cup' }]
		});
		api.kitchen = shopMealPlanScope(
			state({
				recipes: [pancakes],
				pantry: [
					{ id: 'p-milk', name: 'milk', quantity: 0.026417, unit: 'gal', category: 'Dairy' }
				],
				meals: [
					{
						id: 'breakfast-1',
						date: '2026-12-02',
						slot: 'Breakfast',
						recipeId: 'pancakes',
						servings: 2
					}
				],
				shopping: [shopping('bought-eggs', 'Eggs', 12, 'each', true)]
			}),
			'week:2026-11-30',
			new Date('2026-11-30T12:00:00Z')
		).state;
		assert.equal(api.kitchen.shopping[0]?.unit, 'cup');
		assert.equal(api.kitchen.shopping[0]?.checked, false);
		assert.equal(api.kitchen.shopping[1]?.id, 'bought-eggs');
		api.shoppingFilter = 'unpurchased';
		copiedTexts.length = 0;
		await api.exportList();
		assert.deepEqual(copiedTexts, ['☐ 0.58 cup milk']);
	} finally {
		harness.dispose();
	}
});

test('cooking 500 g pasta, 500 ml broth, and 12 oz chicken across single or multiple meals, restocking, and transferring purchases restores exact amounts and categories', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	const starterSoup = recipe({
		id: 'starter-soup',
		title: 'Starter soup',
		servings: 2,
		ingredients: [
			{ name: 'pasta', quantity: 350, unit: 'g' },
			{ name: 'broth', quantity: 500, unit: 'ml' }
		]
	});
	const finishBowl = recipe({
		id: 'finish-bowl',
		title: 'Finish bowl',
		servings: 2,
		ingredients: [
			{ name: 'pasta', quantity: 150, unit: 'g' },
			{ name: 'chicken', quantity: 12, unit: 'oz' }
		]
	});
	let kitchen = state({
		recipes: [starterSoup, finishBowl],
		pantry: [
			{ id: 'p-pasta', name: 'pasta', quantity: 500, unit: 'g', category: 'Grains' },
			{ id: 'p-broth', name: 'broth', quantity: 500, unit: 'ml', category: 'Canned goods' },
			{ id: 'p-chicken', name: 'chicken', quantity: 12, unit: 'oz', category: 'Protein' }
		],
		meals: [
			{ id: 'm1', date: '2026-10-22', slot: 'Dinner', recipeId: 'starter-soup', servings: 2 },
			{ id: 'm2', date: '2026-10-23', slot: 'Dinner', recipeId: 'finish-bowl', servings: 2 }
		]
	});

	// Meal 1 deducts pasta to a 150 g remainder and broth to 0 ml while preserving 500 baselines
	kitchen = completeMeal(kitchen, 'm1', { deductPantry: true, leftoverServings: 0 }, now);
	assert.equal(kitchen.pantry.find((item) => item.id === 'p-pasta')?.quantity, 150);
	assert.equal(kitchen.pantry.find((item) => item.id === 'p-pasta')?.restockQuantity, 500);
	assert.equal(kitchen.pantry.find((item) => item.id === 'p-broth')?.quantity, 0);
	assert.equal(kitchen.pantry.find((item) => item.id === 'p-broth')?.restockQuantity, 500);

	// Meal 2 finishes the remaining 150 g pasta and 12 oz chicken without shrinking pasta's 500 g baseline
	kitchen = completeMeal(kitchen, 'm2', { deductPantry: true, leftoverServings: 0 }, now);
	assert.deepEqual(
		kitchen.pantry.map(({ id, quantity, unit, category, restockQuantity }) => ({
			id,
			quantity,
			unit,
			category,
			restockQuantity
		})),
		[
			{ id: 'p-pasta', quantity: 0, unit: 'g', category: 'Grains', restockQuantity: 500 },
			{ id: 'p-broth', quantity: 0, unit: 'ml', category: 'Canned goods', restockQuantity: 500 },
			{ id: 'p-chicken', quantity: 0, unit: 'oz', category: 'Protein', restockQuantity: 12 }
		]
	);

	let seq = 0;
	const restocked = restockDepletedPantryItems(
		kitchen.pantry,
		kitchen.shopping,
		undefined,
		() => `restock-${++seq}`,
		now
	);
	assert.equal(restocked.pantry.length, 0);
	assert.deepEqual(restocked.shopping, [
		{
			id: 'restock-1',
			name: 'pasta',
			quantity: 500,
			unit: 'g',
			checked: false,
			category: 'Grains'
		},
		{
			id: 'restock-2',
			name: 'broth',
			quantity: 500,
			unit: 'ml',
			checked: false,
			category: 'Canned goods'
		},
		{
			id: 'restock-3',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: false,
			category: 'Protein'
		}
	]);

	// Round-trip through guest sanitization and server validation before transferring purchases
	const checkedShopping = restocked.shopping.map((item) => ({ ...item, checked: true }));
	const sanitized = guestMod.sanitizeKitchenState({
		...kitchen,
		pantry: restocked.pantry,
		shopping: checkedShopping
	});
	const validated = validateAppState(sanitized);
	assert.ok(validated);
	const restored = movePurchasesToPantry(validated, now, () => `lot-${++seq}`);
	assert.equal(restored.shopping.length, 0);
	assert.deepEqual(restored.pantry, [
		{
			id: 'lot-4',
			name: 'pasta',
			quantity: 500,
			unit: 'g',
			category: 'Grains',
			restockQuantity: 500
		},
		{
			id: 'lot-5',
			name: 'broth',
			quantity: 500,
			unit: 'ml',
			category: 'Canned goods',
			restockQuantity: 500
		},
		{
			id: 'lot-6',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			category: 'Protein',
			restockQuantity: 12
		}
	]);
	for (const entry of restored.pantry) {
		assert.equal(Object.values(entry as Record<string, unknown>).includes(undefined), false);
	}
});

test('legacy zero-quantity lots use readable culinary defaults without inventing container weights and preserve Canned goods across sanitization', () => {
	const now = new Date('2026-10-23T12:00:00Z');
	const legacyPantry: Ingredient[] = [
		{
			id: 'c1',
			name: 'chickpeas',
			quantity: 0,
			unit: 'can (15 oz)',
			category: 'Canned goods'
		},
		{ id: 'c2', name: 'marinara', quantity: 0, unit: 'jar', category: 'Canned goods' },
		{ id: 'c3', name: 'flour', quantity: 0, unit: 'g', category: 'Pantry' },
		{ id: 'c4', name: 'broth', quantity: 0, unit: 'ml', category: 'Pantry' },
		{ id: 'c5', name: 'cheddar', quantity: 0, unit: 'oz', category: 'Dairy & eggs' },
		{ id: 'c6', name: 'vanilla', quantity: 0, unit: 'tsp', category: 'Spices' }
	];
	let seq = 0;
	const restocked = restockDepletedPantryItems(
		legacyPantry,
		[],
		undefined,
		() => `r-${++seq}`,
		now
	);
	assert.deepEqual(restocked.shopping, [
		{
			id: 'r-1',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Canned goods'
		},
		{
			id: 'r-2',
			name: 'marinara',
			quantity: 1,
			unit: 'jar',
			checked: false,
			category: 'Canned goods'
		},
		{ id: 'r-3', name: 'flour', quantity: 500, unit: 'g', checked: false },
		{ id: 'r-4', name: 'broth', quantity: 500, unit: 'ml', checked: false },
		{
			id: 'r-5',
			name: 'cheddar',
			quantity: 16,
			unit: 'oz',
			checked: false,
			category: 'Dairy & eggs'
		},
		{ id: 'r-6', name: 'vanilla', quantity: 12, unit: 'tsp', checked: false, category: 'Spices' }
	]);

	const sanitized = guestMod.sanitizeKitchenState(state({ shopping: restocked.shopping }));
	const validated = stateSchemaMod.validateKitchenState(sanitized);
	assert.ok(validated);
	assert.deepEqual(validated.shopping[0], {
		id: 'r-1',
		name: 'chickpeas',
		quantity: 1,
		unit: 'can (15 oz)',
		checked: false,
		category: 'Canned goods'
	});
});

test('refilling depleted expiring or sample lots retires zero-quantity lots, inherits specific categories, and keeps positive expiring/sample lots separate', () => {
	const now = new Date('2026-10-23T12:00:00Z');

	// 1. Depleted expiring lot refilled via addPantryItems
	const viaAdd = addPantryItems(
		state({
			pantry: [
				{
					id: 'exp-spinach',
					name: 'baby spinach',
					quantity: 0,
					unit: 'cups',
					category: 'Produce',
					expires: '2026-10-24',
					restockQuantity: 4
				}
			]
		}),
		[{ id: 'add-1', name: 'baby spinach', quantity: 4, unit: 'cups', checked: true }],
		now,
		() => 'fresh-spinach'
	);
	assert.deepEqual(viaAdd.pantry, [
		{
			id: 'fresh-spinach',
			name: 'baby spinach',
			quantity: 4,
			unit: 'cup',
			category: 'Produce',
			restockQuantity: 4
		}
	]);
	assert.equal(
		viaAdd.pantry.some((item) => item.quantity <= 0),
		false
	);

	// 2. Depleted sample lot refilled via movePurchasesToPantry
	const viaMove = movePurchasesToPantry(
		state({
			pantry: [
				{
					id: 'seed-oil',
					name: 'olive oil',
					quantity: 0,
					unit: 'tbsp',
					category: 'Oils & condiments',
					sample: true,
					restockQuantity: 4
				}
			],
			shopping: [{ id: 'buy-oil', name: 'olive oil', quantity: 1, unit: 'cup', checked: true }]
		}),
		now,
		() => 'fresh-oil'
	);
	assert.deepEqual(viaMove.pantry, [
		{
			id: 'fresh-oil',
			name: 'olive oil',
			quantity: 1,
			unit: 'cup',
			category: 'Oils & condiments',
			restockQuantity: 1
		}
	]);
	assert.equal(hasSampleData(viaMove), false);

	// 3. Positive expiring and positive sample lots remain separate on transfer
	const keepPositiveSeparate = transferPurchasedItemsToPantry(
		[
			{
				id: 'milk-dated',
				name: 'milk',
				quantity: 2,
				unit: 'cup',
				category: 'Dairy & eggs',
				expires: '2026-10-29'
			},
			{
				id: 'oil-sample',
				name: 'olive oil',
				quantity: 2,
				unit: 'tbsp',
				category: 'Oils & condiments',
				sample: true
			}
		],
		[
			{ id: 'b1', name: 'milk', quantity: 4, unit: 'cup', checked: true },
			{ id: 'b2', name: 'olive oil', quantity: 1, unit: 'cup', checked: true }
		],
		(() => {
			let n = 0;
			return () => `new-${++n}`;
		})()
	);
	assert.equal(keepPositiveSeparate.length, 4);
	assert.equal(keepPositiveSeparate[0]?.expires, '2026-10-29');
	assert.equal(keepPositiveSeparate[0]?.quantity, 2);
	assert.equal(keepPositiveSeparate[1]?.sample, true);
	assert.equal(keepPositiveSeparate[1]?.quantity, 2);
	assert.equal(keepPositiveSeparate[2]?.category, 'Dairy & eggs');
	assert.equal(keepPositiveSeparate[3]?.category, 'Oils & condiments');
});

test('bulk restock skips buckets covered by unexpired stock or checked purchases while still restocking when positive stock is expired', () => {
	const now = new Date('2026-10-23T12:00:00Z');
	const pantryItems: Ingredient[] = [
		{
			id: 'pasta-zero',
			name: 'pasta',
			quantity: 0,
			unit: 'g',
			category: 'Grains',
			restockQuantity: 500
		},
		{ id: 'pasta-fresh', name: 'pasta', quantity: 500, unit: 'g', category: 'Grains' },
		{
			id: 'milk-zero',
			name: 'milk',
			quantity: 0,
			unit: 'cup',
			category: 'Dairy & eggs',
			restockQuantity: 4
		},
		{
			id: 'berries-zero',
			name: 'berries',
			quantity: 0,
			unit: 'cup',
			category: 'Produce',
			restockQuantity: 2
		},
		{
			id: 'berries-expired',
			name: 'berries',
			quantity: 2,
			unit: 'cup',
			category: 'Produce',
			expires: '2026-10-18'
		}
	];
	const shoppingItems: ShoppingItem[] = [
		{ id: 'milk-bought', name: 'milk', quantity: 4, unit: 'cup', checked: true }
	];

	let seq = 0;
	const bulk = restockDepletedPantryItems(
		pantryItems,
		shoppingItems,
		undefined,
		() => `bulk-${++seq}`,
		now
	);
	assert.equal(bulk.restockedCount, 3);
	assert.equal(bulk.addedCount, 1);
	assert.deepEqual(
		bulk.pantry.map((item) => item.id),
		['pasta-fresh', 'berries-expired']
	);
	assert.deepEqual(bulk.shopping, [
		{
			id: 'bulk-1',
			name: 'berries',
			quantity: 2,
			unit: 'cup',
			checked: false,
			category: 'Produce'
		},
		{ id: 'milk-bought', name: 'milk', quantity: 4, unit: 'cup', checked: true }
	]);
});

test('scoped restock floors survive meal deletion, rescheduling, recipe replacement, and recipe deletion as unscoped shopping items', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const pastaRecipe = recipe({
		id: 'pasta-night',
		title: 'Pasta Night',
		servings: 2,
		ingredients: [{ name: 'pasta', quantity: 250, unit: 'g' }]
	});
	const tacoRecipe = recipe({
		id: 'taco-night',
		title: 'Taco Night',
		servings: 2,
		ingredients: [{ name: 'tortillas', quantity: 6, unit: 'each' }]
	});

	const baseMealState = state({
		recipes: [pastaRecipe, tacoRecipe],
		pantry: [
			{
				id: 'p-pasta',
				name: 'pasta',
				quantity: 0,
				unit: 'g',
				category: 'Grains',
				restockQuantity: 500
			}
		],
		meals: [
			{ id: 'm-tue', date: '2026-10-20', slot: 'Dinner', recipeId: 'pasta-night', servings: 2 }
		]
	});
	const withWeeklyList = shopMealPlanScope(baseMealState, 'week:2026-10-19', now).state;
	assert.equal(withWeeklyList.shopping.length, 1);
	assert.equal(withWeeklyList.shopping[0]?.quantity, 250);
	assert.equal(withWeeklyList.shopping[0]?.sourceKey, 'week:2026-10-19');

	// Attach 500 g restock floor to the active week:2026-10-19 row without duplicating
	const restocked = restockDepletedPantryItems(
		withWeeklyList.pantry,
		withWeeklyList.shopping,
		['p-pasta'],
		() => 'unused-id',
		now
	);
	assert.equal(restocked.addedCount, 0);
	assert.equal(restocked.shopping.length, 1);
	assert.equal(restocked.shopping[0]?.sourceKey, 'week:2026-10-19');
	assert.equal(restocked.shopping[0]?.quantity, 500);
	assert.equal(restocked.shopping[0]?.restockQuantity, 500);
	assert.equal(restocked.shopping[0]?.restockUnit, 'g');
	assert.equal(restocked.shopping[0]?.category, 'Grains');

	const activeCombinedState: AppState = {
		...withWeeklyList,
		pantry: restocked.pantry,
		shopping: restocked.shopping
	};

	// 1. Deleting the planned meal keeps an unscoped 500 g pasta shopping item
	const afterMealDelete = deleteMeal(activeCombinedState, 'm-tue', now);
	assert.equal(afterMealDelete.shopping.length, 1);
	assert.equal(afterMealDelete.shopping[0]?.sourceKey, undefined);
	assert.equal(afterMealDelete.shopping[0]?.quantity, 500);
	assert.equal(afterMealDelete.shopping[0]?.unit, 'g');
	assert.equal(afterMealDelete.shopping[0]?.category, 'Grains');
	assert.equal('restockQuantity' in afterMealDelete.shopping[0]!, false);

	// 2. Rescheduling the planned meal to next week converts the week:2026-10-19 floor to an unscoped item
	const afterReschedule = upsertMeal(
		activeCombinedState,
		{ id: 'm-tue', date: '2026-10-28', slot: 'Dinner', recipeId: 'pasta-night', servings: 2 },
		now
	);
	assert.ok(
		afterReschedule.shopping.some(
			(item) =>
				item.sourceKey === undefined &&
				item.name === 'pasta' &&
				item.quantity === 500 &&
				item.unit === 'g' &&
				item.category === 'Grains'
		)
	);

	// 3. Replacing the planned meal with another recipe keeps the unscoped 500 g pasta item alongside the new meal's tortillas
	const afterReplace = upsertMeal(
		activeCombinedState,
		{ id: 'm-tue', date: '2026-10-20', slot: 'Dinner', recipeId: 'taco-night', servings: 2 },
		now
	);
	assert.ok(
		afterReplace.shopping.some(
			(item) =>
				item.sourceKey === undefined &&
				item.name === 'pasta' &&
				item.quantity === 500 &&
				item.category === 'Grains'
		)
	);
	assert.ok(
		afterReplace.shopping.some(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'tortillas'
		)
	);

	// 4. Deleting a recipe converts recipe:<id> restock floor to an unscoped shopping item while keeping scopes independent
	const recipeAdditions = buildShoppingList([pastaRecipe], [], undefined, now);
	const recipeScoped = shopForScope([], recipeAdditions, 'recipe:pasta-night').shopping;
	const recipeRestocked = restockDepletedPantryItems(
		[
			{
				id: 'p-pasta',
				name: 'pasta',
				quantity: 0,
				unit: 'g',
				category: 'Grains',
				restockQuantity: 500
			}
		],
		recipeScoped,
		['p-pasta'],
		() => 'unused',
		now
	);
	assert.equal(recipeRestocked.shopping.length, 1);
	assert.equal(recipeRestocked.shopping[0]?.sourceKey, 'recipe:pasta-night');
	assert.equal(recipeRestocked.shopping[0]?.quantity, 500);
	const afterRecipeDelete = deleteRecipe(
		state({
			recipes: [pastaRecipe, tacoRecipe],
			shopping: recipeRestocked.shopping
		}),
		'pasta-night',
		now
	);
	assert.deepEqual(afterRecipeDelete.shopping, [
		{
			id: recipeRestocked.shopping[0]!.id,
			name: 'pasta',
			quantity: 500,
			unit: 'g',
			checked: false,
			category: 'Grains'
		}
	]);
});

test('sample restocks keep sample status until edited or checked and clearSampleData removes only untouched samples', () => {
	const now = new Date('2026-10-23T12:00:00Z');
	const samplePantry: Ingredient[] = [
		{
			id: 's-oil',
			name: 'olive oil',
			quantity: 0,
			unit: 'tbsp',
			category: 'Oils & condiments',
			sample: true,
			restockQuantity: 4
		},
		{
			id: 's-rice',
			name: 'jasmine rice',
			quantity: 0,
			unit: 'cups',
			category: 'Grains',
			sample: true,
			restockQuantity: 2
		},
		{
			id: 's-beans',
			name: 'chickpeas',
			quantity: 0,
			unit: 'can (15 oz)',
			category: 'Canned goods',
			sample: true,
			restockQuantity: 2
		},
		{
			id: 'u-garlic',
			name: 'garlic',
			quantity: 0,
			unit: 'cloves',
			category: 'Produce',
			restockQuantity: 6
		}
	];
	let seq = 0;
	const restocked = restockDepletedPantryItems(
		samplePantry,
		[],
		undefined,
		() => `item-${++seq}`,
		now
	);
	assert.equal(restocked.shopping[0]?.sample, true);
	assert.equal(restocked.shopping[1]?.sample, true);
	assert.equal(restocked.shopping[2]?.sample, true);
	assert.equal(restocked.shopping[3]?.sample, undefined);

	// Even with empty pantry/meals/recipes, untouched sample restocks keep hasSampleData true
	const onlySampleShopping = state({ shopping: restocked.shopping });
	assert.equal(hasSampleData(onlySampleShopping), true);

	// Cancel/revert after inline edit restores sample: true, while committed edit and check promote out of sample
	const oilItem = restocked.shopping[0]!;
	const oilSnap = snapshotShoppingItem(oilItem);
	normalizeShoppingItem(oilItem, { name: 'olive oil', quantity: 8, unit: 'tbsp' });
	assert.equal(oilItem.sample, undefined);
	revertShoppingItem(oilItem, oilSnap);
	assert.equal(oilItem.sample, true);

	// Commit inline edit on rice (promotes sample) and check beans (promotes sample), leave oil untouched
	const riceItem = restocked.shopping[1]!;
	normalizeShoppingItem(riceItem, { name: 'jasmine rice', quantity: 4, unit: 'cups' });
	assert.equal(riceItem.sample, undefined);

	const beansItem = restocked.shopping[2]!;
	setShoppingItemChecked(beansItem, true);
	assert.equal(beansItem.sample, undefined);
	assert.equal(beansItem.checked, true);

	const cleared = clearSampleData(onlySampleShopping, now);
	assert.deepEqual(
		cleared.shopping.map((item) => item.name),
		['jasmine rice', 'chickpeas', 'garlic']
	);
	assert.equal(hasSampleData(cleared), false);
});

test('resolvePantryRestockBaseline updates positive stock and converts compatible units when marking depleted', () => {
	const initial: Ingredient = {
		id: 'pasta',
		name: 'pasta',
		quantity: 500,
		unit: 'g',
		category: 'Grains'
	};
	assert.equal(
		resolvePantryRestockBaseline({ name: 'pasta', quantity: 750, unit: 'g' }, initial),
		750
	);
	assert.equal(
		resolvePantryRestockBaseline({ name: 'pasta', quantity: 0, unit: 'g' }, initial),
		500
	);
	assert.equal(
		resolvePantryRestockBaseline({ name: 'pasta', quantity: 0, unit: 'kg' }, initial),
		0.5
	);
	assert.equal(
		resolvePantryRestockBaseline({ name: 'pasta', quantity: 0, unit: 'can' }, initial),
		undefined
	);
	assert.equal(
		resolvePantryRestockBaseline({ name: 'saffron', quantity: 0, unit: 'g' }, initial),
		undefined
	);
	assert.equal(
		resolvePantryRestockBaseline(
			{ name: 'pasta', quantity: 0, unit: 'g', restockQuantity: 750 },
			initial
		),
		750
	);
});

test('pantryQuantityStep resolves deterministic unit steps and protects fractional 1-step lots', () => {
	// 0.25 step units (including plural/alias forms)
	for (const unit of [
		'cup',
		'cups',
		'lb',
		'pounds',
		'kg',
		'kilograms',
		'l',
		'liters',
		'qt',
		'quarts',
		'gal',
		'gallons'
	]) {
		assert.equal(pantryQuantityStep(unit, 2), 0.25, `expected 0.25 for ${unit}`);
		assert.equal(pantryQuantityStep(unit, 0.5), 0.25, `expected 0.25 for fractional ${unit}`);
	}

	// 0.5 step units
	for (const unit of ['tbsp', 'tablespoons', 'tsp', 'teaspoons']) {
		assert.equal(pantryQuantityStep(unit, 2), 0.5, `expected 0.5 for ${unit}`);
		assert.equal(pantryQuantityStep(unit, 0.5), 0.5, `expected 0.5 for fractional ${unit}`);
	}

	// Bulk metric units
	for (const unit of ['g', 'grams', 'ml', 'milliliters']) {
		assert.equal(pantryQuantityStep(unit, 500), 50, `expected 50 for ${unit}`);
		assert.equal(pantryQuantityStep(unit, 0.5), 50, `expected 50 for ${unit} below 1`);
	}
	assert.equal(pantryQuantityStep('mg', 1000), 100);
	assert.equal(pantryQuantityStep('milligrams', 250), 100);

	// 1-step units (oz, fl oz, discrete, custom, empty)
	for (const unit of ['oz', 'fl oz', 'whole', 'head', 'can', 'can (15 oz)', 'each', '']) {
		assert.equal(pantryQuantityStep(unit, 4), 1, `expected 1 for ${unit} at quantity 4`);
		assert.equal(pantryQuantityStep(unit, 1), 1, `expected 1 for ${unit} at quantity 1`);
		assert.equal(pantryQuantityStep(unit, 0), 1, `expected 1 for ${unit} at quantity 0`);
		assert.equal(
			pantryQuantityStep(unit, 0.5),
			0.25,
			`expected 0.25 fallback for fractional ${unit} below 1`
		);
		assert.equal(pantryQuantityStep(unit, 0.25), 0.25, `expected 0.25 fallback for 0.25 ${unit}`);
	}

	// Accepts pre-parsed UnitInfo objects
	assert.equal(pantryQuantityStep(domainUnitInfo('cups'), 0.5), 0.25);
	assert.equal(pantryQuantityStep(domainUnitInfo('grams'), 500), 50);
});

test('upsertRecipe preserves omitted metadata on existing recipes without inventing defaults and clears zero ratings', () => {
	const now = new Date('2026-10-22T12:00:00Z');
	const imported = recipe({
		id: 'imported-curry',
		title: 'Coconut Chickpea Curry',
		servings: 4,
		saved: true,
		hidden: true,
		rating: 5,
		source: 'https://example.com/chickpea-curry',
		provenance: 'web-import',
		importNotes: ['Assumed full-fat coconut milk']
	});
	const initial = state({
		recipes: [imported],
		preferences: { ...createInitialState().preferences, ratings: { 'imported-curry': 5 } }
	});

	const minimalUpdate = recipe({
		id: 'imported-curry',
		title: 'Spiced Coconut Chickpea Curry',
		servings: 6
	});
	delete minimalUpdate.saved;
	delete minimalUpdate.hidden;
	delete minimalUpdate.rating;
	delete minimalUpdate.source;
	delete minimalUpdate.provenance;
	delete minimalUpdate.importNotes;

	const preserved = upsertRecipe(initial, minimalUpdate, now);
	const updated = preserved.recipes[0]!;
	assert.equal(updated.saved, true);
	assert.equal(updated.hidden, true);
	assert.equal(updated.rating, 5);
	assert.equal(preserved.preferences.ratings?.['imported-curry'], 5);
	assert.equal(updated.source, 'https://example.com/chickpea-curry');
	assert.equal(updated.provenance, 'web-import');
	assert.deepEqual(updated.importNotes, ['Assumed full-fat coconut milk']);

	const cleared = upsertRecipe(preserved, { ...minimalUpdate, rating: 0 }, now);
	assert.equal('rating' in cleared.recipes[0]!, false);
	assert.equal('ratings' in cleared.preferences, false);
});

test('deleteMeal and restoreDeletedMeal preserve cooked history, leftovers, and weekly shopping without re-adding groceries', () => {
	const now = new Date('2026-10-22T19:00:00.000Z');
	const weekKey = 'week:2026-10-19';
	const chili = recipe({
		id: 'chili',
		servings: 2,
		ingredients: [
			{ name: 'beans', quantity: 2, unit: 'can' },
			{ name: 'onion', quantity: 2, unit: 'each' }
		]
	});
	const pasta = recipe({
		id: 'pasta',
		servings: 2,
		ingredients: [
			{ name: 'garlic', quantity: 4, unit: 'clove' },
			{ name: 'tomato', quantity: 2, unit: 'cup' }
		]
	});
	const cookedChili = {
		id: 'wed-cooked',
		date: '2026-10-21',
		slot: 'Dinner',
		recipeId: 'chili',
		servings: 4,
		completedAt: '2026-10-21T18:30:00.000Z',
		leftoverServings: 3
	};
	const plannedPasta = {
		id: 'fri-planned',
		date: '2026-10-23',
		slot: 'Dinner',
		recipeId: 'pasta',
		servings: 2,
		sample: true
	};
	// Suppose the user generated weekly shopping for Friday's pasta and dismissed tomato, leaving only garlic.
	const garlicOnly = reconcileShoppingList(
		[],
		[shopping('req-garlic', 'garlic', 4, 'clove', false)],
		weekKey
	);
	const initial = state({
		pantry: [pantry('beans', 1, 'can')],
		recipes: [chili, pasta],
		meals: [cookedChili, plannedPasta],
		shopping: garlicOnly
	});

	// Removing a cooked meal leaves weekly shopping (including dismissed deficits) and pantry untouched.
	const afterDeleteCooked = deleteMeal(initial, cookedChili.id, now);
	assert.equal(afterDeleteCooked.meals.length, 1);
	assert.deepEqual(afterDeleteCooked.shopping, garlicOnly);
	assert.deepEqual(afterDeleteCooked.pantry, initial.pantry);

	// Undoing cooked meal removal preserves completedAt and leftoverServings without re-adding chili ingredients or regenerating dismissed rows.
	const afterRestoreCooked = restoreDeletedMeal(afterDeleteCooked, cookedChili, now);
	assert.equal(afterRestoreCooked.meals.length, 2);
	const restoredCooked = afterRestoreCooked.meals.find((meal) => meal.id === cookedChili.id);
	assert.deepEqual(restoredCooked, cookedChili);
	assert.deepEqual(afterRestoreCooked.shopping, garlicOnly);
	assert.deepEqual(afterRestoreCooked.pantry, initial.pantry);

	// Duplicate IDs and deleted recipes are safely ignored.
	assert.equal(restoreDeletedMeal(afterRestoreCooked, cookedChili, now), afterRestoreCooked);
	const withoutChili = { ...afterDeleteCooked, recipes: [pasta] };
	assert.equal(restoreDeletedMeal(withoutChili, cookedChili, now), withoutChili);
	assert.equal(restoreDeletedMeal(withoutChili, cookedChili, now).meals.length, 1);

	// Removing and restoring a planned sample meal refreshes weekly shopping and preserves sample status.
	const afterDeletePlanned = deleteMeal(initial, plannedPasta.id, now);
	assert.equal(afterDeletePlanned.shopping.filter((item) => item.sourceKey === weekKey).length, 0);
	const afterRestorePlanned = restoreDeletedMeal(afterDeletePlanned, plannedPasta, now);
	const restoredPlanned = afterRestorePlanned.meals.find((meal) => meal.id === plannedPasta.id);
	assert.deepEqual(restoredPlanned, plannedPasta);
	assert.equal(afterRestorePlanned.shopping.filter((item) => item.sourceKey === weekKey).length, 2);
});

test('validateShoppingDateRange and parseMealPlanScope validate 1..31 day spans and parse range:* and week:* scopes', () => {
	assert.equal(MAX_SHOPPING_RANGE_DAYS, 31);
	assert.equal(addDaysToCalendarKey('2026-10-29', 4), '2026-11-02');
	assert.equal(addDaysToCalendarKey('invalid', 3), '');

	const singleDay = validateShoppingDateRange('2026-10-24', '2026-10-24');
	assert.deepEqual(singleDay, {
		ok: true,
		startDate: '2026-10-24',
		endDate: '2026-10-24',
		spanDays: 1,
		sourceKey: 'range:2026-10-24..2026-10-24'
	});

	const maxSpan = validateShoppingDateRange('2026-10-01', '2026-10-31');
	assert.equal(maxSpan.ok, true);
	if (maxSpan.ok) {
		assert.equal(maxSpan.spanDays, 31);
		assert.equal(maxSpan.sourceKey, 'range:2026-10-01..2026-10-31');
		assert.ok(maxSpan.sourceKey.length <= 200);
	}

	assert.equal(validateShoppingDateRange('2026-10-25', '2026-10-24').ok, false);
	assert.equal(validateShoppingDateRange('2026-10-01', '2026-11-01').ok, false);
	assert.equal(validateShoppingDateRange('2026-02-29', '2026-03-01').ok, false);
	assert.equal(validateShoppingDateRange('2026-10-1', '2026-10-05').ok, false);

	const parsedRange = parseMealPlanScope('range:2026-10-24..2026-10-29');
	assert.deepEqual(parsedRange, {
		kind: 'range',
		sourceKey: 'range:2026-10-24..2026-10-29',
		startDate: '2026-10-24',
		endDate: '2026-10-29',
		spanDays: 6
	});
	assert.equal(scopeCoversDate(parsedRange!, '2026-10-24'), true);
	assert.equal(scopeCoversDate(parsedRange!, '2026-10-29'), true);
	assert.equal(scopeCoversDate(parsedRange!, '2026-10-23'), false);

	const parsedWeek = parseMealPlanScope('week:2026-10-19');
	assert.deepEqual(parsedWeek, {
		kind: 'week',
		sourceKey: 'week:2026-10-19',
		startDate: '2026-10-19',
		endDate: '2026-10-25',
		spanDays: 7
	});

	assert.equal(parseMealPlanScope('range:2026-10-01..2026-11-01'), undefined);
	assert.equal(parseMealPlanScope('recipe:stew'), undefined);
	assert.equal(parseMealPlanScope(undefined), undefined);

	assert.deepEqual(
		activeMealPlanScopes([
			shopping('r1', 'spinach', 2, 'cup', false, 'range:2026-10-24..2026-10-29'),
			shopping('w1', 'carrot', 3, 'each', false, 'week:2026-10-19'),
			shopping('rec1', 'onion', 1, 'each', false, 'recipe:soup'),
			shopping('bad', 'salt', 1, 'tsp', false, 'range:2026-10-01..2026-11-05')
		]),
		['range:2026-10-24..2026-10-29', 'week:2026-10-19']
	);
});

test('Saturday-through-Thursday custom date range evaluates pantry once across week boundaries and merges conflict-free', () => {
	const now = new Date('2026-10-24T12:00:00Z');
	const saag = recipe({
		id: 'saag',
		title: 'Saag Paneer',
		servings: 2,
		ingredients: [{ name: 'spinach', quantity: 1.5, unit: 'cup' }]
	});
	const pasta = recipe({
		id: 'pasta',
		title: 'Spinach Rigatoni',
		servings: 2,
		ingredients: [{ name: 'spinach', quantity: 2.5, unit: 'cup' }]
	});
	const base = state({
		recipes: [saag, pasta],
		pantry: [
			{
				id: 'p-spinach',
				name: 'spinach',
				quantity: 2,
				unit: 'cup',
				category: 'Produce',
				expires: '2026-10-30'
			}
		],
		meals: [
			{ id: 'sat-dinner', date: '2026-10-24', slot: 'Dinner', recipeId: 'saag', servings: 2 },
			{ id: 'tue-dinner', date: '2026-10-27', slot: 'Dinner', recipeId: 'pasta', servings: 2 }
		],
		shopping: []
	});

	// Separate weekly scopes would subtract the 2-cup pantry lot twice (0 + 0.5 = 0.5 cup).
	// A single contiguous range:2026-10-24..2026-10-29 evaluates buildShoppingList once (4 - 2 = 2 cups).
	const ranged = shopMealPlanScope(base, 'range:2026-10-24..2026-10-29', now).state;
	assert.equal(ranged.shopping.length, 1);
	assert.equal(ranged.shopping[0].name, 'spinach');
	assert.equal(ranged.shopping[0].quantity, 2);
	assert.equal(ranged.shopping[0].unit, 'cup');
	assert.equal(ranged.shopping[0].sourceKey, formatRangeScopeKey('2026-10-24', '2026-10-29'));
	assert.ok(validateAppState(ranged));

	// Deterministic generatedShoppingId keeps 3-way offline sync conflict-free when two devices generate the same range
	const local = shopMealPlanScope(base, 'range:2026-10-24..2026-10-29', now).state;
	const remote = shopMealPlanScope(base, 'range:2026-10-24..2026-10-29', now).state;
	const merged = mergeKitchenStates(base, local, remote);
	assert.deepEqual(merged.conflicts, []);
	assert.equal(merged.state.shopping.length, 1);
	assert.equal(merged.state.shopping[0].id, ranged.shopping[0].id);
});

test('meal, recipe, sample-data, shopping, and pantry workflows reconcile independent range:* and legacy week:* scopes', () => {
	const now = new Date('2026-10-19T12:00:00Z');
	const tacos = recipe({
		id: 'tacos',
		title: 'Black Bean Tacos',
		servings: 2,
		ingredients: [{ name: 'avocado', quantity: 2, unit: 'each' }]
	});
	const curry = recipe({
		id: 'curry',
		title: 'Chickpea Curry',
		servings: 2,
		ingredients: [{ name: 'coconut milk', quantity: 1, unit: 'can' }]
	});

	// Twice-weekly ranges (Mon..Wed and Thu..Sun) plus a legacy next-week scope
	let current = state({
		recipes: [tacos, curry],
		pantry: [],
		meals: [
			{ id: 'm-mon', date: '2026-10-19', slot: 'Dinner', recipeId: 'tacos', servings: 2 },
			{ id: 'm-fri', date: '2026-10-23', slot: 'Dinner', recipeId: 'curry', servings: 2 },
			{ id: 'm-next', date: '2026-10-27', slot: 'Dinner', recipeId: 'tacos', servings: 2 }
		],
		shopping: []
	});
	current = refreshMealPlanScope(current, 'range:2026-10-19..2026-10-21', now);
	current = refreshMealPlanScope(current, 'range:2026-10-22..2026-10-25', now);
	current = refreshMealPlanScope(current, 'week:2026-10-26', now);
	assert.deepEqual(activeMealPlanScopes(current.shopping), [
		'range:2026-10-19..2026-10-21',
		'range:2026-10-22..2026-10-25',
		'week:2026-10-26'
	]);

	// 1. upsertMeal on Tuesday refreshes only range:2026-10-19..2026-10-21 without creating week:2026-10-19
	current = upsertMeal(
		current,
		{ id: 'm-tue', date: '2026-10-20', slot: 'Dinner', recipeId: 'tacos', servings: 2 },
		now
	);
	assert.equal(
		current.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && i.name === 'avocado'
		)?.quantity,
		4
	);
	assert.equal(
		current.shopping.some((i) => i.sourceKey === 'week:2026-10-19'),
		false
	);

	// Moving m-tue to Saturday refreshes both range:2026-10-19..2026-10-21 and range:2026-10-22..2026-10-25
	current = upsertMeal(
		current,
		{ id: 'm-tue', date: '2026-10-24', slot: 'Dinner', recipeId: 'tacos', servings: 2 },
		now
	);
	assert.equal(
		current.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && i.name === 'avocado'
		)?.quantity,
		2
	);
	assert.equal(
		current.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-22..2026-10-25' && i.name === 'avocado'
		)?.quantity,
		2
	);

	// 2. upsertRecipe refreshes both covering range:* and week:* scopes
	current = upsertRecipe(
		current,
		{ ...tacos, ingredients: [{ name: 'avocado', quantity: 3, unit: 'each' }] },
		now
	);
	assert.equal(
		current.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && i.name === 'avocado'
		)?.quantity,
		3
	);
	assert.equal(
		current.shopping.find((i) => i.sourceKey === 'week:2026-10-26' && i.name === 'avocado')
			?.quantity,
		3
	);

	// 3. deleteShoppingItem & restoreShoppingItem reconcile checked range:* rows while keeping unchecked dismissals suppressed
	const monRangeItem = current.shopping.find(
		(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && i.name === 'avocado'
	)!;
	const afterUncheckedDelete = deleteShoppingItem(current, monRangeItem.id, now);
	assert.equal(
		afterUncheckedDelete.some((i) => i.sourceKey === 'range:2026-10-19..2026-10-21'),
		false
	);

	const checkedMonItem = { ...monRangeItem, quantity: 2, checked: true };
	const withCheckedAndRemainder = refreshMealPlanScope(
		{
			...current,
			shopping: current.shopping.map((i) => (i.id === monRangeItem.id ? checkedMonItem : i))
		},
		'range:2026-10-19..2026-10-21',
		now
	);
	assert.equal(
		withCheckedAndRemainder.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && !i.checked
		)?.quantity,
		1
	);
	const afterCheckedDelete = deleteShoppingItem(withCheckedAndRemainder, checkedMonItem.id, now);
	assert.equal(
		afterCheckedDelete.find((i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && !i.checked)
			?.quantity,
		3
	);
	const afterCheckedRestore = restoreShoppingItem(
		{ ...withCheckedAndRemainder, shopping: afterCheckedDelete },
		checkedMonItem,
		now
	);
	assert.equal(
		afterCheckedRestore.find((i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && !i.checked)
			?.quantity,
		1
	);

	// 4. addPantryItems and movePurchasesToPantry retire checked range:* rows and refresh active range:* and week:* scopes
	const afterAddPantry = addPantryItems(
		withCheckedAndRemainder,
		[
			{
				id: 'add-avo',
				name: 'avocado',
				quantity: 2,
				unit: 'each',
				category: 'Produce',
				checked: true
			}
		],
		now,
		() => 'p-avo-1'
	);
	assert.equal(
		afterAddPantry.shopping.some(
			(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && i.checked
		),
		false
	);
	assert.equal(
		afterAddPantry.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-19..2026-10-21' && !i.checked
		)?.quantity,
		1
	);
	// Chronological pantry sharing allocates the 2 added avocados to m-mon (2026-10-19), leaving week:2026-10-26 at 3
	assert.equal(
		afterAddPantry.shopping.find((i) => i.sourceKey === 'week:2026-10-26' && !i.checked)?.quantity,
		3
	);

	const thuCoconut = afterAddPantry.shopping.find(
		(i) => i.sourceKey === 'range:2026-10-22..2026-10-25' && i.name === 'coconut milk'
	)!;
	const movedToPantry = movePurchasesToPantry(
		{
			...afterAddPantry,
			shopping: afterAddPantry.shopping.map((i) =>
				i.id === thuCoconut.id ? { ...i, checked: true } : i
			)
		},
		now,
		() => 'p-coconut'
	);
	assert.equal(
		movedToPantry.shopping.some(
			(i) => i.sourceKey === 'range:2026-10-22..2026-10-25' && i.name === 'coconut milk'
		),
		false
	);

	// 5. completeMeal retires uncovered demand from covering range:* checked rows when deductPantry is true
	const withCheckedSatAvocado = {
		...afterAddPantry,
		shopping: afterAddPantry.shopping.map((i) =>
			i.sourceKey === 'range:2026-10-22..2026-10-25' && i.name === 'avocado'
				? { ...i, quantity: 1, checked: true }
				: i
		)
	};
	const completedMon = completeMeal(
		withCheckedSatAvocado,
		'm-mon',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	// m-mon needed 3 avocados; 2 came from pantry (leaving 0 in pantry), and m-mon does NOT retire Thu..Sun's checked row
	assert.equal(completedMon.pantry.find((p) => p.name === 'avocado')?.quantity, 0);
	assert.equal(
		completedMon.shopping.find((i) => i.sourceKey === 'range:2026-10-22..2026-10-25' && i.checked)
			?.quantity,
		1
	);
	// Completing m-tue (on 2026-10-24) with deductPantry: true retires Thu..Sun's covering checked avocado row
	const completedSat = completeMeal(
		completedMon,
		'm-tue',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(
		completedSat.shopping.some(
			(i) => i.sourceKey === 'range:2026-10-22..2026-10-25' && i.name === 'avocado'
		),
		false
	);

	// 6. deleteMeal, deleteRecipe, and clearSampleData refresh active range:* and week:* scopes
	const afterDeleteMeal = deleteMeal(completedSat, 'm-fri', now);
	assert.equal(
		afterDeleteMeal.shopping.some((i) => i.sourceKey === 'range:2026-10-22..2026-10-25'),
		false
	);
	const afterDeleteRecipe = deleteRecipe(afterDeleteMeal, 'tacos', now);
	assert.equal(
		afterDeleteRecipe.shopping.some((i) => i.sourceKey === 'week:2026-10-26'),
		false
	);

	const withSample = shopMealPlanScope(
		state({
			recipes: [curry],
			pantry: [
				{
					id: 'sample-coconut',
					name: 'coconut milk',
					quantity: 1,
					unit: 'can',
					category: 'Pantry',
					sample: true
				}
			],
			meals: [
				{ id: 'user-meal', date: '2026-10-24', slot: 'Dinner', recipeId: 'curry', servings: 2 },
				{
					id: 'sample-meal',
					date: '2026-10-25',
					slot: 'Dinner',
					recipeId: 'curry',
					servings: 2,
					sample: true
				}
			],
			shopping: []
		}),
		'range:2026-10-24..2026-10-26',
		now
	).state;
	assert.equal(withSample.shopping[0].quantity, 1); // 2 cans needed - 1 sample can = 1
	const clearedSample = clearSampleData(withSample, now);
	assert.equal(clearedSample.meals.length, 1);
	assert.equal(clearedSample.pantry.length, 0);
	assert.equal(clearedSample.shopping.length, 1);
	assert.equal(clearedSample.shopping[0].sourceKey, 'range:2026-10-24..2026-10-26');
	assert.equal(clearedSample.shopping[0].quantity, 1); // 1 user meal remaining, 0 pantry = 1 can

	// 7. completeRecipe deducts pantry stock, retires recipe:* checked rows only, and refreshes active range:* scopes
	const beforeDirectCook = shopMealPlanScope(
		state({
			recipes: [curry],
			pantry: [pantry('coconut milk', 1, 'can')],
			meals: [
				{ id: 'sat-curry', date: '2026-10-24', slot: 'Dinner', recipeId: 'curry', servings: 4 }
			],
			shopping: [
				shopping('recipe-checked', 'coconut milk', 2, 'can', true, 'recipe:curry'),
				shopping('range-checked', 'coconut milk', 1, 'can', true, 'range:2026-10-24..2026-10-29')
			]
		}),
		'range:2026-10-24..2026-10-29',
		now
	).state;
	// sat-curry (4 servings) needs 2 cans; 1 in pantry + 1 range-checked = 0 unchecked deficit initially
	assert.equal(
		beforeDirectCook.shopping.some(
			(i) => i.sourceKey === 'range:2026-10-24..2026-10-29' && !i.checked
		),
		false
	);
	const afterDirectCook = completeRecipe(
		beforeDirectCook,
		'curry',
		{ servings: 4, deductPantry: true, createId: () => 'direct-curry' },
		now
	);
	assert.equal(afterDirectCook.pantry[0].quantity, 0);
	assert.equal(afterDirectCook.shopping.find((i) => i.id === 'recipe-checked')?.quantity, 1);
	assert.equal(afterDirectCook.shopping.find((i) => i.id === 'range-checked')?.quantity, 1);
	assert.equal(
		afterDirectCook.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-24..2026-10-29' && !i.checked
		)?.quantity,
		1
	);
});

test('overlapping range:* scopes keep separate identities from week:* and recipe:* scopes and handle moving meals out of active ranges', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const risotto = recipe({
		id: 'risotto',
		title: 'Mushroom Risotto',
		servings: 2,
		ingredients: [{ name: 'arborio rice', quantity: 2, unit: 'cup' }]
	});
	const soup = recipe({
		id: 'soup',
		title: 'Tomato Soup',
		servings: 2,
		ingredients: [{ name: 'arborio rice', quantity: 1, unit: 'cup' }]
	});

	// Restock depleted pantry item into an unscoped row before generating overlapping ranges
	const restocked = restockDepletedPantryItems(
		[{ id: 'dep-salt', name: 'kosher salt', quantity: 0, unit: 'box', category: 'Spices' }],
		[],
		undefined,
		() => 'restock-salt'
	);
	assert.equal(restocked.shopping.length, 1);
	assert.equal(restocked.shopping[0].sourceKey, undefined);

	// Seed separate week:*, recipe:*, checked historical range:*, and unscoped restock items
	let current = state({
		recipes: [risotto, soup],
		pantry: [
			...restocked.pantry,
			{ id: 'p-rice', name: 'arborio rice', quantity: 1, unit: 'cup', category: 'Grains' }
		],
		meals: [
			{ id: 'm-mon', date: '2026-10-19', slot: 'Dinner', recipeId: 'soup', servings: 2 },
			{ id: 'm-fri', date: '2026-10-23', slot: 'Dinner', recipeId: 'risotto', servings: 2 },
			{ id: 'm-tue-next', date: '2026-10-27', slot: 'Dinner', recipeId: 'soup', servings: 2 }
		],
		shopping: [
			...restocked.shopping,
			shopping('recipe-soup-rice', 'arborio rice', 1, 'cup', false, 'recipe:soup'),
			shopping('hist-range-oil', 'olive oil', 1, 'bottle', true, 'range:2026-09-01..2026-09-05')
		]
	});

	// Legacy week scope covering 2026-10-19..2026-10-25 (m-mon consumes the 1-cup pantry lot; m-fri has 2 uncovered cups)
	current = refreshMealPlanScope(current, 'week:2026-10-19', now);
	// Overlapping custom range A: 2026-10-20..2026-10-25 (m-fri has 2 uncovered cups since m-mon consumed p-rice)
	current = refreshMealPlanScope(current, 'range:2026-10-20..2026-10-25', now);
	// Overlapping custom range B: 2026-10-23..2026-10-28 (m-fri [2] + m-tue-next [1] = 3 uncovered cups; standalone recipe:soup stays independent at 2 - 1 = 1)
	current = refreshMealPlanScope(current, 'range:2026-10-23..2026-10-28', now);

	const weekRow = current.shopping.find((i) => i.sourceKey === 'week:2026-10-19' && !i.checked);
	const rangeARow = current.shopping.find(
		(i) => i.sourceKey === 'range:2026-10-20..2026-10-25' && !i.checked
	);
	const rangeBRow = current.shopping.find(
		(i) => i.sourceKey === 'range:2026-10-23..2026-10-28' && !i.checked
	);
	const recipeRow = current.shopping.find((i) => i.sourceKey === 'recipe:soup' && !i.checked);

	assert.ok(weekRow && rangeARow && rangeBRow && recipeRow);
	assert.equal(new Set([weekRow.id, rangeARow.id, rangeBRow.id, recipeRow.id]).size, 4);
	assert.equal(weekRow.quantity, 2);
	assert.equal(rangeARow.quantity, 2);
	assert.equal(rangeBRow.quantity, 3);
	assert.equal(recipeRow.quantity, 1);

	// Move m-fri (2026-10-23) out of range A & week:2026-10-19 into 2026-10-26 (still inside range B):
	// - range A (2026-10-20..2026-10-25) drops to 0 meals -> unchecked row cleared
	// - week:2026-10-19 drops to m-mon only (1 cup - 1 pantry = 0 deficit) -> unchecked row cleared
	// - range B (2026-10-23..2026-10-28) still covers 2026-10-26 + 2026-10-27 -> 3 uncovered cups (since m-mon on 2026-10-19 consumes p-rice)
	// - no week:2026-10-26 scope is synthesized!
	const movedIntoRangeBOnly = upsertMeal(
		current,
		{ id: 'm-fri', date: '2026-10-26', slot: 'Dinner', recipeId: 'risotto', servings: 2 },
		now
	);
	assert.equal(
		movedIntoRangeBOnly.shopping.some((i) => i.sourceKey === 'range:2026-10-20..2026-10-25'),
		false
	);
	assert.equal(
		movedIntoRangeBOnly.shopping.some((i) => i.sourceKey === 'week:2026-10-19'),
		false
	);
	assert.equal(
		movedIntoRangeBOnly.shopping.some((i) => i.sourceKey === 'week:2026-10-26'),
		false
	);
	assert.equal(
		movedIntoRangeBOnly.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-23..2026-10-28' && !i.checked
		)?.quantity,
		3
	);

	// Check off partial purchase on range B, then move both m-fri and m-tue-next completely out of range B (to 2026-10-30 & 2026-10-31):
	// - unchecked demand on range B clears via reconcileShoppingList
	// - checked purchase on range B and historical checked purchase on range:2026-09-01..2026-09-05 stay preserved
	// - recipe:soup and unscoped restock-salt stay preserved
	// - no week:* scope is synthesized for 2026-10-30 / 2026-10-31
	const withPartialChecked = refreshMealPlanScope(
		{
			...movedIntoRangeBOnly,
			shopping: [
				...movedIntoRangeBOnly.shopping,
				shopping('rangeB-checked', 'arborio rice', 1, 'cup', true, 'range:2026-10-23..2026-10-28')
			]
		},
		'range:2026-10-23..2026-10-28',
		now
	);
	assert.equal(
		withPartialChecked.shopping.find(
			(i) => i.sourceKey === 'range:2026-10-23..2026-10-28' && !i.checked
		)?.quantity,
		1
	);

	let movedFirstOut = upsertMeal(
		withPartialChecked,
		{ id: 'm-fri', date: '2026-10-30', slot: 'Dinner', recipeId: 'risotto', servings: 2 },
		now
	);
	// Moving m-fri out while range B still had an unchecked row did not synthesize week:2026-10-26;
	// range B is now checked-only (covered by rangeB-checked), so subsequent upsertMeal unlocks weekly sync!
	assert.equal(
		movedFirstOut.shopping.some((i) => i.sourceKey?.startsWith('week:')),
		false
	);
	const movedAllOut = upsertMeal(
		movedFirstOut,
		{ id: 'm-tue-next', date: '2026-10-31', slot: 'Dinner', recipeId: 'soup', servings: 2 },
		now
	);
	assert.equal(
		movedAllOut.shopping.some((i) => i.sourceKey === 'range:2026-10-23..2026-10-28' && !i.checked),
		false
	);
	assert.equal(
		movedAllOut.shopping.find((i) => i.id === 'rangeB-checked' && i.checked)?.quantity,
		1
	);
	assert.equal(
		movedAllOut.shopping.find((i) => i.id === 'hist-range-oil' && i.checked)?.quantity,
		1
	);
	assert.equal(
		movedAllOut.shopping.find((i) => i.id === 'recipe-soup-rice' && !i.checked)?.quantity,
		1
	);
	assert.equal(
		movedAllOut.shopping.find((i) => i.id === 'restock-salt' && !i.sourceKey)?.quantity,
		1
	);
	assert.equal(
		movedAllOut.shopping.find((i) => i.sourceKey === 'week:2026-10-26' && !i.checked)?.quantity,
		2
	);
});

test('refreshMealPlanScopes skips checked-only historical range:* scopes, clears stale unchecked range rows, and partitions unchecked before checked', () => {
	const now = new Date('2026-11-18T12:00:00.000Z');
	const curry = recipe({
		id: 'curry',
		servings: 2,
		ingredients: [{ name: 'chickpeas', quantity: 2, unit: 'can' }]
	});

	const historicalRanges: ShoppingItem[] = [];
	for (let i = 0; i < 40; i++) {
		const start = addDaysToCalendarKey('2026-01-01', i * 7);
		const end = addDaysToCalendarKey(start, 4);
		historicalRanges.push(
			shopping(`hist-range-${i}`, `staple-${i}`, 1, 'each', true, `range:${start}..${end}`)
		);
	}

	const staleEmptyRange = 'range:2026-11-01..2026-11-04';
	const activeRange = 'range:2026-11-18..2026-11-22';
	const initial = state({
		recipes: [curry],
		pantry: [pantry('chickpeas', 1, 'can')],
		meals: [
			{ id: 'nov-curry', date: '2026-11-19', slot: 'Dinner', recipeId: 'curry', servings: 2 }
		],
		shopping: [
			...historicalRanges,
			shopping('stale-range-unchecked', 'chickpeas', 3, 'can', false, staleEmptyRange),
			shopping('stale-range-checked', 'rice', 1, 'bag', true, staleEmptyRange),
			shopping('manual-unchecked', 'bread', 1, 'loaf', false)
		]
	});

	assert.equal(refreshMealPlanScopes(initial, []), initial);
	assert.equal(
		refreshMealPlanScopes(initial, ['', 'recipe:curry', 'range:2026-10-01..2026-11-05']),
		initial
	);

	assert.deepEqual(activeMealPlanScopes(initial.shopping, { meals: initial.meals, now }), [
		staleEmptyRange
	]);
	const allScopes = [
		...historicalRanges.map((item) => item.sourceKey!),
		...activeMealPlanScopes(initial.shopping, { meals: initial.meals, now }),
		activeRange
	];
	assert.equal(new Set(allScopes).size, 42);
	const refreshed = refreshMealPlanScopes(initial, allScopes, now);

	// Stale unchecked row in empty range cleared; checked historical purchases preserved
	assert.equal(
		refreshed.shopping.some((item) => item.id === 'stale-range-unchecked'),
		false
	);
	assert.equal(
		refreshed.shopping.some((item) => item.id === 'stale-range-checked' && item.checked),
		true
	);
	assert.equal(
		refreshed.shopping.filter((item) => item.id.startsWith('hist-range-') && item.checked).length,
		40
	);
	assert.equal(
		refreshed.shopping.find((item) => item.sourceKey === activeRange && !item.checked)?.quantity,
		1
	);

	// Unchecked rows precede checked rows even when inert checked ranges appear first in input
	const firstChecked = refreshed.shopping.findIndex((item) => item.checked);
	const lastUnchecked = refreshed.shopping.findLastIndex((item) => !item.checked);
	assert.ok(firstChecked > lastUnchecked);

	const inertOnly = state({
		shopping: [
			shopping('checked-range-first', 'milk', 1, 'l', true, 'range:2026-02-01..2026-02-03'),
			shopping('unchecked-manual-after', 'eggs', 12, 'each', false)
		]
	});
	assert.deepEqual(
		refreshMealPlanScopes(inertOnly, ['range:2026-02-01..2026-02-03'], now).shopping.map(
			(item) => item.id
		),
		['unchecked-manual-after', 'checked-range-first']
	);
});

test('custom range refreshes retain full restock floors while checked purchases stay counted once', () => {
	const now = new Date('2026-12-04T12:00:00Z');
	const pasta = recipe({
		id: 'range-pasta',
		servings: 2,
		ingredients: [{ name: 'pasta', quantity: 250, unit: 'g' }]
	});
	const scope = 'range:2026-12-05..2026-12-06';
	let current = refreshMealPlanScope(
		state({
			recipes: [pasta],
			pantry: [
				{
					id: 'p-pasta',
					name: 'pasta',
					quantity: 0,
					unit: 'g',
					category: 'Grains',
					restockQuantity: 500
				}
			],
			meals: [
				{
					id: 'm-pasta',
					date: '2026-12-05',
					slot: 'Dinner',
					recipeId: pasta.id,
					servings: 2
				}
			]
		}),
		scope,
		now
	);
	current.shopping.push(shopping('checked-pasta', 'pasta', 100, 'g', true, scope));

	const restocked = restockDepletedPantryItems(
		current.pantry,
		current.shopping,
		['p-pasta'],
		() => 'unused',
		now
	);
	current = { ...current, pantry: restocked.pantry, shopping: restocked.shopping };
	let scopedRow = current.shopping.find((item) => item.sourceKey === scope && !item.checked);
	assert.equal(scopedRow?.quantity, 500);
	assert.equal(scopedRow?.restockQuantity, 500);

	current = upsertMeal(current, { ...current.meals[0]!, servings: 1 }, now);
	scopedRow = current.shopping.find((item) => item.sourceKey === scope && !item.checked);
	assert.equal(scopedRow?.quantity, 400);
	assert.equal(scopedRow?.restockQuantity, 500);
	assert.ok(current.shopping.some((item) => item.id === 'checked-pasta' && item.checked));

	current = refreshMealPlanScope(current, scope, now);
	scopedRow = current.shopping.find((item) => item.sourceKey === scope && !item.checked);
	assert.equal(scopedRow?.quantity, 400);
	assert.equal(scopedRow?.restockQuantity, 500);

	current.shopping = current.shopping.map((item) =>
		item.id === 'checked-pasta' ? { ...item, quantity: 400 } : item
	);
	current = refreshMealPlanScope(current, scope, now);
	scopedRow = current.shopping.find((item) => item.sourceKey === scope && !item.checked);
	assert.equal(scopedRow?.quantity, 100);
	assert.equal(scopedRow?.restockQuantity, 500);
	const afterDelete = deleteMeal(current, 'm-pasta', now);
	assert.ok(
		afterDelete.shopping.some(
			(item) =>
				item.id === scopedRow?.id && !item.checked && !item.sourceKey && item.quantity === 100
		)
	);
	assert.ok(
		afterDelete.shopping.some(
			(item) => item.id === 'checked-pasta' && item.checked && item.quantity === 400
		)
	);
});

test('reopenMeal and restoreReopenedMeal reverse and re-apply pantry deductions while refreshing covering week and range scopes', () => {
	const now = new Date('2026-12-05T18:00:00Z');
	const chili = recipe({
		id: 'chili',
		title: 'Weeknight Chili',
		servings: 2,
		ingredients: [
			{ name: 'black beans', quantity: 2, unit: 'can' },
			{ name: 'tomatoes', quantity: 1, unit: 'can' }
		]
	});
	const sundaySoup = recipe({
		id: 'soup',
		title: 'Sunday Soup',
		servings: 2,
		ingredients: [{ name: 'celery', quantity: 2, unit: 'stalk' }]
	});
	const mondayKey = weekStartForDate('2026-12-05');
	const rangeKey = formatRangeScopeKey('2026-12-05', '2026-12-06');

	let current = state({
		recipes: [chili, sundaySoup],
		pantry: [{ id: 'p-beans', name: 'black beans', quantity: 1, unit: 'can', category: 'Pantry' }],
		meals: [
			{
				id: 'm-sat',
				date: '2026-12-05',
				slot: 'Dinner',
				recipeId: chili.id,
				servings: 2,
				sample: true
			},
			{
				id: 'm-sun',
				date: '2026-12-06',
				slot: 'Lunch',
				recipeId: sundaySoup.id,
				servings: 2
			}
		],
		shopping: [shopping('checked-tomato', 'tomatoes', 2, 'can', true, rangeKey)]
	});
	current = refreshMealPlanScope(current, `week:${mondayKey}`, now);
	current = refreshMealPlanScope(current, rangeKey, now);

	// Complete meal with pantry deduction: beans drop 1 -> 0, checked tomato drops 2 -> 1 (1 retired), sample flag cleared
	const completed = completeMeal(
		current,
		'm-sat',
		{ deductPantry: true, leftoverServings: 1 },
		now
	);
	const cookedSnapshot = completed.meals.find((meal) => meal.id === 'm-sat')!;
	assert.equal(canReopenMeal(cookedSnapshot), true);
	assert.equal(completed.pantry.find((item) => item.id === 'p-beans')?.quantity, 0);
	assert.deepEqual(cookedSnapshot.pantryDeductions, [
		{ pantryId: 'p-beans', name: 'black beans', quantity: 1, unit: 'can', category: 'Pantry' }
	]);
	assert.equal(cookedSnapshot.retiredShopping?.length, 1);
	assert.equal(cookedSnapshot.retiredShopping?.[0]?.quantity, 1);

	// Reopening clears completedAt, leftoverServings, pantryDeductions, and retiredShopping, restores pantry 0 -> 1 and checked tomato 1 -> 2, and refreshes both covering scopes
	const reopened = reopenMeal(completed, 'm-sat', now);
	const reopenedMeal = reopened.meals.find((meal) => meal.id === 'm-sat')!;
	assert.equal(reopenedMeal.completedAt, undefined);
	assert.equal(reopenedMeal.leftoverServings, undefined);
	assert.equal(reopenedMeal.pantryDeductions, undefined);
	assert.equal(reopenedMeal.retiredShopping, undefined);
	assert.equal(reopenedMeal.sample, undefined);
	assert.equal(reopened.pantry.find((item) => item.id === 'p-beans')?.quantity, 1);
	assert.equal(reopened.shopping.find((item) => item.id === 'checked-tomato')?.quantity, 2);
	assert.ok(
		reopened.shopping.some(
			(item) =>
				item.sourceKey === `week:${mondayKey}` && item.name === 'black beans' && item.quantity === 1
		)
	);
	assert.ok(
		reopened.shopping.some(
			(item) => item.sourceKey === rangeKey && item.name === 'black beans' && item.quantity === 1
		)
	);
	// Restored checked tomato row in rangeKey covers the 1 can tomato demand in rangeKey
	assert.equal(
		reopened.shopping.some(
			(item) => item.sourceKey === rangeKey && item.name === 'tomatoes' && !item.checked
		),
		false
	);

	// Safe no-ops: uncompleted meal, missing ID, Unscheduled cooked log
	assert.equal(reopenMeal(reopened, 'm-sat', now), reopened);
	assert.equal(reopenMeal(reopened, 'missing', now), reopened);
	const withUnscheduled = completeRecipe(
		reopened,
		chili.id,
		{ servings: 2, deductPantry: false, leftoverServings: 1 },
		now
	);
	const unscheduled = withUnscheduled.meals.find((meal) => meal.slot === 'Unscheduled')!;
	assert.equal(canReopenMeal(unscheduled), false);
	assert.equal(reopenMeal(withUnscheduled, unscheduled.id, now), withUnscheduled);

	// restoreReopenedMeal re-applies cooked metadata, pantry deductions, and checked-row retirement
	const restored = restoreReopenedMeal(reopened, cookedSnapshot, now);
	const restoredMeal = restored.meals.find((meal) => meal.id === 'm-sat')!;
	assert.deepEqual(restoredMeal, cookedSnapshot);
	assert.equal(restored.pantry.find((item) => item.id === 'p-beans')?.quantity, 0);
	assert.equal(restored.shopping.find((item) => item.id === 'checked-tomato')?.quantity, 1);
	assert.equal(
		restored.shopping.some((item) => !item.checked && item.name === 'black beans'),
		false
	);

	// upsertMeal still preserves completedAt, leftoverServings, pantryDeductions, and retiredShopping on routine recipe edits
	const editedCompleted = upsertMeal(
		restored,
		{ ...restoredMeal, slot: 'Lunch', completedAt: undefined },
		now
	);
	const afterUpsert = editedCompleted.meals.find((meal) => meal.id === 'm-sat')!;
	assert.equal(afterUpsert.completedAt, cookedSnapshot.completedAt);
	assert.equal(afterUpsert.leftoverServings, 1);
	assert.deepEqual(afterUpsert.pantryDeductions, cookedSnapshot.pantryDeductions);
	assert.deepEqual(afterUpsert.retiredShopping, cookedSnapshot.retiredShopping);
});

test('deriveShoppingItemAttribution, listShoppingSourceScopes, and source filters derive render-time provenance without schema changes', () => {
	const orzo = recipe({
		id: 'r-orzo',
		title: 'Lemon chickpea orzo',
		servings: 2,
		ingredients: [
			{ name: 'baby spinach', quantity: 4, unit: 'oz' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' }
		]
	});
	const greens = recipe({
		id: 'r-greens',
		title: 'Garlic greens',
		servings: 4,
		ingredients: [
			{ name: 'baby spinach', quantity: 6, unit: 'oz' },
			{ name: 'olive oil', quantity: 3, unit: 'tsp' }
		]
	});
	const duplicateTitle = recipe({
		id: 'r-orzo-2',
		title: 'Lemon chickpea orzo',
		servings: 2,
		ingredients: [{ name: 'lemon', quantity: 1, unit: 'piece' }]
	});
	const recipesById = new Map(
		[orzo, greens, duplicateTitle].map((entry) => [entry.id, entry] as const)
	);

	assert.equal(
		resolveShoppingRecipeScope('recipe:r-orzo', recipesById)?.title,
		'Lemon chickpea orzo'
	);
	assert.equal(resolveShoppingRecipeScope('recipe:missing', recipesById), undefined);
	assert.equal(resolveShoppingRecipeScope('recipe:', recipesById), undefined);
	assert.equal(resolveShoppingRecipeScope('week:2026-12-07', recipesById), undefined);
	assert.equal(resolveShoppingRecipeScope(undefined, recipesById), undefined);

	assert.equal(isClearableShoppingScope('recipe:r-orzo'), true);
	assert.equal(isClearableShoppingScope('recipe:'), false);
	assert.equal(isClearableShoppingScope('week:2026-12-07'), true);
	assert.equal(isClearableShoppingScope('range:2026-12-05..2026-12-08'), true);
	assert.equal(isClearableShoppingScope('week:not-a-date'), false);
	assert.equal(isClearableShoppingScope(undefined), false);

	assert.equal(
		formatMealPlanScopeDateLabel({
			kind: 'week',
			startDate: '2026-12-07',
			endDate: '2026-12-13'
		}),
		'Dec 7 to 13'
	);
	assert.equal(
		formatMealPlanScopeDateLabel({
			kind: 'range',
			startDate: '2026-12-05',
			endDate: '2026-12-08'
		}),
		'Dec 5 to 8'
	);
	assert.equal(
		formatMealPlanScopeDateLabel({
			kind: 'range',
			startDate: '2026-12-05',
			endDate: '2026-12-05'
		}),
		'Dec 5'
	);

	const meals: Meal[] = [
		{ id: 'm-late', date: '2026-12-09', slot: 'Dinner', recipeId: greens.id, servings: 4 },
		{ id: 'm-early', date: '2026-12-07', slot: 'Lunch', recipeId: orzo.id, servings: 3 },
		{ id: 'm-range-1', date: '2026-12-05', slot: 'Dinner', recipeId: orzo.id, servings: 2 },
		{ id: 'm-range-2', date: '2026-12-06', slot: 'Lunch', recipeId: orzo.id, servings: 4 }
	];

	const items: ShoppingItem[] = [
		shopping('manual-milk', 'oat milk', 1, 'cup', false),
		shopping('recipe-oil', 'olive oil', 2, 'tbsp', false, 'recipe:r-orzo'),
		shopping('recipe-dup', 'lemon', 1, 'piece', false, 'recipe:r-orzo-2'),
		shopping('recipe-missing', 'capers', 1, 'tbsp', false, 'recipe:deleted-id'),
		shopping('week-spinach', 'baby spinach', 10, 'oz', false, 'week:2026-12-07'),
		shopping('week-oil', 'olive oil', 3, 'tbsp', false, 'week:2026-12-07'),
		shopping('week-renamed', 'organic Tuscan kale', 1, 'bunch', false, 'week:2026-12-07'),
		shopping('week-checked', 'baby spinach', 4, 'oz', true, 'week:2026-12-07'),
		shopping('range-spinach', 'baby spinach', 8, 'oz', false, 'range:2026-12-05..2026-12-06'),
		shopping('cooked-week', 'baby spinach', 4, 'oz', false, 'week:2026-12-14')
	];

	const mealsWithCookedWeek: Meal[] = [
		...meals,
		{
			id: 'm-cooked',
			date: '2026-12-15',
			slot: 'Dinner',
			recipeId: orzo.id,
			servings: 2,
			completedAt: '2026-12-15T19:00:00Z'
		}
	];

	const index = createShoppingAttributionIndex(items, recipesById, mealsWithCookedWeek);

	// 1. Manual row
	assert.deepEqual(
		deriveShoppingItemAttribution(items[0]!, recipesById, mealsWithCookedWeek, index),
		{
			kind: 'manual',
			label: 'Added by you',
			dishes: []
		}
	);

	// 2. Direct recipe:<id> row and missing recipe:<id> fallback
	assert.deepEqual(
		deriveShoppingItemAttribution(items[1]!, recipesById, mealsWithCookedWeek, index),
		{
			kind: 'recipe',
			sourceKey: 'recipe:r-orzo',
			label: 'Recipe · Lemon chickpea orzo',
			dishes: [{ id: 'r-orzo', title: 'Lemon chickpea orzo' }]
		}
	);
	assert.deepEqual(
		deriveShoppingItemAttribution(items[3]!, recipesById, mealsWithCookedWeek, index),
		{
			kind: 'recipe',
			sourceKey: 'recipe:deleted-id',
			label: 'Recipe',
			dishes: []
		}
	);

	// 3. Multi-dish week:<startDate> row ordered chronologically by meal date and matching compatible volume units (tbsp + tsp)
	assert.deepEqual(
		deriveShoppingItemAttribution(items[4]!, recipesById, mealsWithCookedWeek, index),
		{
			kind: 'meal-plan',
			sourceKey: 'week:2026-12-07',
			scopeKind: 'week',
			dateLabel: 'Dec 7 to 13',
			label: 'Meal plan · Dec 7 to 13 · From Lemon chickpea orzo, Garlic greens',
			dishes: [
				{ id: 'r-orzo', title: 'Lemon chickpea orzo', servings: 3, mealId: 'm-early' },
				{ id: 'r-greens', title: 'Garlic greens', servings: 4, mealId: 'm-late' }
			]
		}
	);
	assert.deepEqual(
		deriveShoppingItemAttribution(items[5]!, recipesById, mealsWithCookedWeek, index).dishes.map(
			(dish) => dish.id
		),
		['r-orzo', 'r-greens']
	);

	// Two active meals sharing a recipe at identical servings keep uniform servings but omit mealId
	const sameServingsMeals: Meal[] = [
		{ id: 'm-dup-1', date: '2026-12-07', slot: 'Lunch', recipeId: orzo.id, servings: 2 },
		{ id: 'm-dup-2', date: '2026-12-08', slot: 'Dinner', recipeId: orzo.id, servings: 2 }
	];
	const sameServingsAttr = deriveShoppingItemAttribution(items[4]!, recipesById, sameServingsMeals);
	assert.deepEqual(sameServingsAttr.dishes, [
		{ id: 'r-orzo', title: 'Lemon chickpea orzo', servings: 2 }
	]);

	// 4. Inline-renamed row, checked weekly row, and cooked-meal week all fall back cleanly to Meal plan · <span>
	for (const fallbackItem of [items[6]!, items[7]!, items[9]!]) {
		const expectedDate = fallbackItem.id === 'cooked-week' ? 'Dec 14 to 20' : 'Dec 7 to 13';
		const attr = deriveShoppingItemAttribution(
			fallbackItem,
			recipesById,
			mealsWithCookedWeek,
			index
		);
		assert.equal(attr.kind, 'meal-plan');
		assert.equal(attr.label, `Meal plan · ${expectedDate}`);
		assert.deepEqual(attr.dishes, []);
	}

	// 5. Custom range:<start>..<end> with same recipe scheduled twice at different servings omits ambiguous servings override
	assert.deepEqual(
		deriveShoppingItemAttribution(items[8]!, recipesById, mealsWithCookedWeek, index),
		{
			kind: 'meal-plan',
			sourceKey: 'range:2026-12-05..2026-12-06',
			scopeKind: 'range',
			dateLabel: 'Dec 5 to 6',
			label: 'Meal plan · Dec 5 to 6 · From Lemon chickpea orzo',
			dishes: [{ id: 'r-orzo', title: 'Lemon chickpea orzo' }]
		}
	);

	// 6. Malformed meal-plan scope degrades safely
	assert.equal(
		deriveShoppingItemAttribution(
			shopping('bad-week', 'salt', 1, 'tsp', false, 'week:invalid'),
			recipesById,
			mealsWithCookedWeek
		).label,
		'Meal plan'
	);

	// 7. Source scope options sort meal-plan -> recipe -> manual and disambiguate duplicate recipe titles
	const options = listShoppingSourceScopes(items, recipesById);
	assert.deepEqual(
		options.map((opt) => ({
			key: opt.key,
			shortLabel: opt.shortLabel,
			count: opt.count,
			uncheckedCount: opt.uncheckedCount,
			clearable: opt.clearable
		})),
		[
			{ key: 'all', shortLabel: 'All', count: 10, uncheckedCount: 9, clearable: false },
			{
				key: 'range:2026-12-05..2026-12-06',
				shortLabel: 'Dec 5 to 6',
				count: 1,
				uncheckedCount: 1,
				clearable: true
			},
			{
				key: 'week:2026-12-07',
				shortLabel: 'Dec 7 to 13',
				count: 4,
				uncheckedCount: 3,
				clearable: true
			},
			{
				key: 'week:2026-12-14',
				shortLabel: 'Dec 14 to 20',
				count: 1,
				uncheckedCount: 1,
				clearable: true
			},
			{
				key: 'recipe:r-orzo',
				shortLabel: 'Lemon chickpea orzo',
				count: 1,
				uncheckedCount: 1,
				clearable: true
			},
			{
				key: 'recipe:r-orzo-2',
				shortLabel: 'Lemon chickpea orzo (2)',
				count: 1,
				uncheckedCount: 1,
				clearable: true
			},
			{
				key: 'recipe:deleted-id',
				shortLabel: 'Recipe',
				count: 1,
				uncheckedCount: 1,
				clearable: true
			},
			{
				key: MANUAL_SHOPPING_SCOPE,
				shortLabel: 'Added by you',
				count: 1,
				uncheckedCount: 1,
				clearable: false
			}
		]
	);

	// 8. Source filtering combines with Show all / Hide purchased and auto-resets missing scopes
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'week:2026-12-07').map((item) => item.id),
		['week-spinach', 'week-oil', 'week-renamed', 'week-checked']
	);
	assert.deepEqual(
		filterShoppingItems(items, 'unpurchased', 'week:2026-12-07').map((item) => item.id),
		['week-spinach', 'week-oil', 'week-renamed']
	);
	assert.deepEqual(
		filterShoppingItems(items, 'all', MANUAL_SHOPPING_SCOPE).map((item) => item.id),
		['manual-milk']
	);
	assert.equal(resolveShoppingSourceFilter(items, 'week:2026-12-07'), 'week:2026-12-07');
	assert.equal(resolveShoppingSourceFilter(items, MANUAL_SHOPPING_SCOPE), MANUAL_SHOPPING_SCOPE);
	assert.equal(resolveShoppingSourceFilter(items, 'recipe:nonexistent'), 'all');
	assert.equal(resolveShoppingSourceFilter([], 'week:2026-12-07'), 'all');

	// 9. AppState schema validation accepts shopping state with zero extra fields on ShoppingItem
	const validated = validateAppState(
		state({
			recipes: [orzo, greens],
			meals: mealsWithCookedWeek,
			shopping: items
		})
	);
	assert.ok(validated);
	assert.equal(validated.shopping.length, items.length);
});

test('+page.svelte shopping attribution links open RecipeDetail without toggling checkboxes, filter by sourceKey, and Clear scope supports Undo', async () => {
	const { renderShoppingHtml, createReactiveShopping } = createShoppingPageHarness();
	const orzo = recipe({
		id: 'r-orzo',
		title: 'Lemon chickpea orzo',
		servings: 2,
		ingredients: [
			{ name: 'baby spinach', quantity: 4, unit: 'oz' },
			{ name: 'lemon', quantity: 2, unit: 'piece' }
		]
	});
	const soup = recipe({
		id: 'r-soup',
		title: 'Tuscan white bean soup',
		servings: 4,
		ingredients: [{ name: 'baby spinach', quantity: 6, unit: 'oz' }]
	});

	const buildShoppingFixture = () =>
		state({
			recipes: [orzo, soup],
			meals: [
				{ id: 'm-orzo', date: '2026-12-07', slot: 'Dinner', recipeId: orzo.id, servings: 3 },
				{ id: 'm-soup', date: '2026-12-08', slot: 'Dinner', recipeId: soup.id, servings: 4 }
			],
			shopping: [
				shopping('manual-bread', 'sourdough loaf', 1, 'loaf', false),
				shopping('rec-spinach', 'baby spinach', 4, 'oz', false, 'recipe:r-orzo'),
				shopping('rec-lemon', 'lemon', 2, 'piece', false, 'recipe:r-orzo'),
				shopping('rec-checked', 'olive oil', 1, 'tbsp', true, 'recipe:r-orzo'),
				shopping('wk-spinach', 'baby spinach', 10, 'oz', false, 'week:2026-12-07'),
				shopping('wk-checked', 'garlic', 3, 'clove', true, 'week:2026-12-07')
			]
		});

	// SSR verification: source selector, prefix-safe dish links outside <label class="check">, fallbacks, and Clear scope visibility
	const ssrAll = renderShoppingHtml((api) => {
		api.kitchen = buildShoppingFixture();
	});
	assert.match(ssrAll.html, /id="shopping-source-select"/);
	assert.match(ssrAll.html, /aria-label="Filter shopping list by source"/);
	assert.match(ssrAll.html, /Source: All \(6\)/);
	assert.match(ssrAll.html, /Source: Dec 7 to 13 \(2\)/);
	assert.match(ssrAll.html, /Source: Lemon chickpea orzo \(3\)/);
	assert.match(ssrAll.html, /Source: Added by you \(1\)/);
	assert.doesNotMatch(ssrAll.html, />Clear scope</);
	// Dish links render as buttons outside <label class="check"> with prefix-safe accessible names
	assert.doesNotMatch(
		ssrAll.html,
		/<label class="check">[\s\S]*?shopping-dish-link[\s\S]*?<\/label>/
	);
	assert.match(ssrAll.html, /aria-label="Lemon chickpea orzo, for baby spinach"/);
	assert.match(
		ssrAll.html,
		/Lemon chickpea orzo<\/button>(?:<!--[^>]*-->)*, (?:<!--[^>]*-->)*<button[^>]*>Tuscan white bean soup<\/button>/
	);
	assert.match(ssrAll.html, /aria-label="Lemon chickpea orzo, for lemon"/);
	assert.match(ssrAll.html, /aria-label="Tuscan white bean soup, for baby spinach"/);
	assert.match(ssrAll.html, /Meal plan · Dec 7 to 13/);
	assert.match(ssrAll.html, /Added by you/);

	const ssrScoped = renderShoppingHtml((api) => {
		api.kitchen = buildShoppingFixture();
		api.shoppingSourceFilter = 'recipe:r-orzo';
	});
	assert.match(ssrScoped.html, /Show all<span class="filter-count">3<\/span>/);
	assert.match(ssrScoped.html, /Hide purchased<span class="filter-count">2<\/span>/);
	assert.match(
		ssrScoped.html,
		/aria-label="Clear scope Lemon chickpea orzo"[^>]*>Clear scope<\/button>/
	);

	// Reactive verification: dish click opens RecipeDetail without toggling checked, live title updates, scoped export, and Clear scope + Undo
	const harness = createReactiveShopping();
	try {
		const { api, copiedTexts } = harness;
		api.page = 'shopping';
		api.kitchen = buildShoppingFixture();
		statusMod.statusStore.reset();
		statusMod.statusStore.setOwner('guest:');

		// Every rendered dish button aria-label starts with its visible title and is unique across the view
		const dishButtons = api.visibleShoppingRows.flatMap((row) => row.dishes);
		assert.equal(dishButtons.length, 5);
		const seenAria = new Set<string>();
		for (const dish of dishButtons) {
			assert.ok(ariaLabelsMod.startsWithVisibleLabel(dish.ariaLabel, dish.title));
			assert.ok(!seenAria.has(dish.ariaLabel), `Duplicate aria-label: ${dish.ariaLabel}`);
			seenAria.add(dish.ariaLabel);
		}

		// Clicking an inline meal-plan dish link opens RecipeDetail with planned servings and leaves checkbox untouched
		const weekRow = api.visibleShoppingRows.find((row) => row.item.id === 'wk-spinach')!;
		assert.equal(weekRow.item.checked, false);
		api.openShoppingAttributionRecipe(weekRow.dishes[0]!);
		assert.equal(api.selected?.id, 'r-orzo');
		assert.equal(api.selectedMealServings, 3);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'wk-spinach')?.checked, false);

		// Live recipe title edits immediately update attribution and source selector options
		api.kitchen.recipes = api.kitchen.recipes.map((entry) =>
			entry.id === 'r-orzo' ? { ...entry, title: 'Herbed lemon orzo' } : entry
		);
		assert.equal(
			api.visibleShoppingRows.find((row) => row.item.id === 'rec-lemon')?.attribution.label,
			'Recipe · Herbed lemon orzo'
		);
		assert.ok(
			api.shoppingSourceOptions.some(
				(opt) => opt.key === 'recipe:r-orzo' && opt.shortLabel === 'Herbed lemon orzo'
			)
		);

		// Inline editing suppresses dish links on the active row and commits edits if scope filter hides the row
		await api.startEditingShoppingItem(
			api.kitchen.shopping.find((item) => item.id === 'rec-lemon')!
		);
		assert.equal(
			api.visibleShoppingRows.find((row) => row.item.id === 'rec-lemon')?.dishes.length,
			0
		);
		api.setEditingDraftName('Meyer lemon');
		api.selectShoppingSourceFilter('week:2026-12-07');
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'rec-lemon')?.name, 'Meyer lemon');
		assert.deepEqual(
			api.visibleShopping.map((item) => item.id),
			['wk-spinach', 'wk-checked']
		);

		// Share list exports only the active source + status filtered items
		api.shoppingFilter = 'unpurchased';
		copiedTexts.length = 0;
		await api.exportList();
		assert.deepEqual(copiedTexts, ['☐ 10 oz baby spinach']);

		// Clear scope reconciles only the active scope's unchecked rows, preserving checked rows, manual rows, and other scopes
		api.shoppingFilter = 'all';
		api.selectShoppingSourceFilter('recipe:r-orzo');
		api.clearActiveShoppingScope();
		assert.deepEqual(
			api.kitchen.shopping.map((item) => item.id),
			['manual-bread', 'wk-spinach', 'rec-checked', 'wk-checked']
		);
		// Checked row in recipe:r-orzo remains, so scope stays selectable with 1 checked item
		assert.equal(api.shoppingSourceFilter, 'recipe:r-orzo');
		assert.equal(
			statusMod.statusStore.state.toast?.message,
			'Cleared 2 items from Herbed lemon orzo.'
		);

		// Undo restores cleared unchecked rows and keeps active scope selected
		assert.equal(statusMod.runToastUndo(), true);
		assert.deepEqual(
			api.kitchen.shopping.filter((item) => item.sourceKey === 'recipe:r-orzo').map((i) => i.id),
			['rec-spinach', 'rec-lemon', 'rec-checked']
		);
		assert.equal(api.shoppingSourceFilter, 'recipe:r-orzo');

		// Clearing a scope that has ONLY unchecked rows removes the scope completely and resets shoppingSourceFilter to 'all', then Undo restores both
		api.kitchen.shopping = api.kitchen.shopping.filter((item) => item.id !== 'wk-checked');
		api.selectShoppingSourceFilter('week:2026-12-07');
		assert.equal(api.shoppingSourceFilter, 'week:2026-12-07');
		api.clearActiveShoppingScope();
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === 'week:2026-12-07'),
			false
		);
		// Trigger reactive effect flush via resolveShoppingSourceFilter check / state read
		assert.equal(
			resolveShoppingSourceFilter(api.kitchen.shopping, api.shoppingSourceFilter),
			'all'
		);
		assert.equal(statusMod.runToastUndo(), true);
		assert.ok(api.kitchen.shopping.some((item) => item.id === 'wk-spinach'));
		assert.equal(api.shoppingSourceFilter, 'week:2026-12-07');

		// Snapshot guard prevents stale Undo from clobbering intervening shopping edits
		api.clearActiveShoppingScope();
		api.shoppingText = '2 avocados';
		api.addShoppingQuickItem();
		assert.equal(statusMod.runToastUndo(), true);
		assert.ok(api.kitchen.shopping.some((item) => item.name === 'avocados'));
		assert.equal(
			statusMod.statusStore.state.toast?.message,
			'Your shopping list changed again. Review the current items before editing.'
		);
	} finally {
		statusMod.statusStore.reset();
		harness.dispose();
	}
});

test('discovery and shared matcher deduct consumed lot stock across split lines and match single-line scores', () => {
	const now = new Date(2026, 9, 22);
	const splitOilRecipe = recipe({
		id: 'split-oil',
		ingredients: [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'extra virgin olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'lemon', quantity: 1, unit: 'whole' }
		]
	});
	const singleOilRecipe = recipe({
		id: 'single-oil',
		ingredients: [
			{ name: 'olive oil', quantity: 3, unit: 'tbsp' },
			{ name: 'lemon', quantity: 1, unit: 'whole' }
		]
	});
	const singleCoveredRecipe = recipe({
		id: 'covered',
		ingredients: [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'lemon', quantity: 1, unit: 'whole' }
		]
	});

	const partialPantry = [pantry('olive oil', 1, 'tbsp', '2026-10-24')];
	const splitMatch = matchRecipePantry(splitOilRecipe, partialPantry, now);
	const singleMatch = matchRecipePantry(singleOilRecipe, partialPantry, now);
	assert.equal(splitMatch.matchedCount, 1);
	assert.equal(splitMatch.available, singleMatch.available);
	assert.equal(splitMatch.expiring, singleMatch.expiring);

	// Equal pantry coverage must keep original input order rather than inflating split lines.
	assert.deepEqual(
		rankRecipes([singleOilRecipe, splitOilRecipe], partialPantry, preferences(), now).map(
			(item) => item.id
		),
		['single-oil', 'split-oil']
	);
	assert.deepEqual(
		rankRecipes([splitOilRecipe, singleOilRecipe], partialPantry, preferences(), now).map(
			(item) => item.id
		),
		['split-oil', 'single-oil']
	);

	// A recipe whose full oil requirement is covered outranks a split recipe whose second line starved.
	const rankedAgainstCovered = rankRecipes(
		[splitOilRecipe, singleCoveredRecipe],
		partialPantry,
		preferences(),
		now
	);
	assert.equal(rankedAgainstCovered[0].id, 'covered');
});

test('meal completion deducts normalized plurals, modifiers, items, and canned stock without touching incompatible garlic heads', () => {
	const plannedRecipe = recipe({
		id: 'dinner-bowl',
		servings: 2,
		ingredients: [
			{ name: 'salmon fillets', quantity: 10, unit: 'oz' },
			{ name: 'minced garlic', quantity: 2, unit: 'cloves' },
			{ name: 'fresh ginger', quantity: 1, unit: 'tbsp' },
			{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)' },
			{ name: 'flatbread', quantity: 2, unit: 'pieces' }
		]
	});
	const input = state({
		pantry: [
			pantry('salmon fillet', 16, 'oz'),
			pantry('garlic', 1, 'head'),
			pantry('garlic', 5, 'cloves'),
			pantry('ginger', 3, 'tsp'),
			pantry('garbanzo beans', 2, 'cans (15 ounces)'),
			pantry('flatbreads', 3, 'items')
		],
		recipes: [plannedRecipe],
		meals: [
			{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'dinner-bowl', servings: 2 }
		]
	});
	const completed = completeMeal(
		input,
		'dinner',
		{ deductPantry: true, leftoverServings: 0 },
		new Date(2026, 9, 22)
	);
	assert.equal(completed.pantry[0].quantity, 6);
	assert.equal(completed.pantry[1].quantity, 1);
	assert.equal(completed.pantry[2].quantity, 3);
	assert.equal(completed.pantry[3].quantity, 0);
	assert.equal(completed.pantry[4].quantity, 1);
	assert.equal(completed.pantry[5].quantity, 1);
	assert.deepEqual(completed.meals[0].pantryDeductions, [
		{
			pantryId: 'salmon fillet-oz',
			name: 'salmon fillet',
			quantity: 10,
			unit: 'oz',
			category: 'Test'
		},
		{ pantryId: 'garlic-cloves', name: 'garlic', quantity: 2, unit: 'cloves', category: 'Test' },
		{ pantryId: 'ginger-tsp', name: 'ginger', quantity: 3, unit: 'tsp', category: 'Test' },
		{
			pantryId: 'garbanzo beans-cans (15 ounces)',
			name: 'garbanzo beans',
			quantity: 1,
			unit: 'cans (15 ounces)',
			category: 'Test'
		},
		{
			pantryId: 'flatbreads-items',
			name: 'flatbreads',
			quantity: 2,
			unit: 'items',
			category: 'Test'
		}
	]);
});

test('structured photo scan staging preserves clean names, valid units, and categories while merging compatible stock', () => {
	let idCounter = 0;
	const nextId = () => `scan-${++idCounter}`;
	const firstBatch = stageScannedIngredients(
		[],
		[
			{ name: 'avocado', quantity: 2, unit: 'item', category: 'Produce' },
			{ name: 'chickpeas', quantity: 1, unit: 'cans (15 ounces)', category: 'Canned goods' },
			{ name: 'fresh cilantro', quantity: 1, unit: 'bunch', category: 'Produce' }
		],
		nextId
	);
	const secondBatch = stageScannedIngredients(
		firstBatch,
		[{ name: 'Greek yogurt', quantity: 500, unit: 'g', category: 'Dairy & eggs' }],
		nextId
	);

	assert.equal(secondBatch.length, 4);
	assert.deepEqual(secondBatch[0], {
		id: 'scan-1',
		name: 'avocado',
		quantity: 2,
		unit: 'each',
		category: 'Produce',
		expires: ''
	});
	assert.deepEqual(secondBatch[1], {
		id: 'scan-2',
		name: 'chickpeas',
		quantity: 1,
		unit: 'can (15 oz)',
		category: 'Canned goods',
		expires: ''
	});
	assert.deepEqual(secondBatch[2], {
		id: 'scan-3',
		name: 'fresh cilantro',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce',
		expires: ''
	});

	const manual = parseIngredientLines('1 whole avocados, 200 g pasta');
	const initialPantry: Ingredient[] = [
		{
			id: 'existing-chickpeas',
			name: 'garbanzo beans',
			quantity: 1,
			unit: 'can (15 oz)',
			category: 'Pantry'
		}
	];
	const merged = mergePantryAdditions(initialPantry, [...secondBatch, ...manual], nextId);

	const avocado = merged.find((item) => item.name === 'avocado');
	assert.ok(avocado);
	assert.equal(avocado.quantity, 3);
	assert.equal(avocado.unit, 'each');
	assert.equal(avocado.category, 'Produce');

	const chickpeas = merged.find((item) => item.id === 'existing-chickpeas');
	assert.ok(chickpeas);
	assert.equal(chickpeas.quantity, 2);
	assert.equal(chickpeas.unit, 'can (15 oz)');
	assert.equal(chickpeas.category, 'Pantry');

	const yogurt = merged.find((item) => item.name === 'Greek yogurt');
	assert.ok(yogurt);
	assert.equal(yogurt.unit, 'g');
	assert.equal(yogurt.category, 'Dairy & eggs');

	const pasta = merged.find((item) => item.name === 'pasta');
	assert.ok(pasta);
	assert.equal(pasta.quantity, 200);
	assert.equal(pasta.unit, 'g');
	assert.equal(pasta.category, 'Pantry');
});

test('deleted unchecked generated rows stay tombstoned across refreshes until undone or rebuilt', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const scope = 'week:2026-10-19';
	const stew = recipe({
		id: 'stew',
		servings: 2,
		ingredients: [
			{ name: 'carrot', quantity: 4, unit: 'each' },
			{ name: 'onion', quantity: 2, unit: 'each' }
		]
	});
	const baseState = state({
		recipes: [stew],
		meals: [{ id: 'wed', date: '2026-10-21', slot: 'Dinner', recipeId: 'stew', servings: 2 }]
	});
	const desired = buildShoppingList(baseState.recipes, baseState.pantry, baseState.meals, now);
	const initial = reconcileShoppingList([], desired, scope);
	const carrotRow = initial.find((item) => item.name === 'carrot')!;
	const onionRow = initial.find((item) => item.name === 'onion')!;

	// Dismissing unchecked onion records a tombstone for week:2026-10-19
	const dismissed = deleteShoppingRow({ ...baseState, shopping: initial }, onionRow.id, now);
	assert.deepEqual(dismissed.shopping, [carrotRow]);
	assert.deepEqual(dismissed.dismissedShopping, {
		[scope]: { 'onion::count': true }
	});

	// Subsequent active-week refreshes (e.g. pantry/recipe/transfer edits) keep onion deleted
	const afterRefresh = reconcileShoppingList(
		dismissed.shopping,
		desired,
		scope,
		dismissedKeysForScope(dismissed.dismissedShopping, scope)
	);
	assert.deepEqual(afterRefresh, [carrotRow]);

	// Checking carrot and deleting it refreshes the week for carrot while keeping onion tombstoned
	const checkedCarrot: ShoppingItem = { ...carrotRow, checked: true };
	const afterCheckedDelete = deleteShoppingRow(
		{
			...baseState,
			shopping: [checkedCarrot],
			dismissedShopping: dismissed.dismissedShopping
		},
		checkedCarrot.id,
		now
	);
	assert.deepEqual(
		afterCheckedDelete.shopping.map((item) => ({
			name: item.name,
			quantity: item.quantity,
			checked: item.checked
		})),
		[{ name: 'carrot', quantity: 4, checked: false }]
	);

	// Undoing onion dismissal restores onion and clears the tombstone
	const restored = restoreShoppingRow(
		{
			...baseState,
			shopping: afterCheckedDelete.shopping,
			dismissedShopping: afterCheckedDelete.dismissedShopping
		},
		onionRow,
		now
	);
	assert.equal(restored.dismissedShopping, undefined);
	assert.deepEqual(restored.shopping.map((item) => item.name).sort(), ['carrot', 'onion']);

	// Explicit scope rebuild clears tombstones so dismissed deficits regenerate
	const reDismissed = deleteShoppingRow(
		{ ...baseState, shopping: restored.shopping },
		onionRow.id,
		now
	);
	const clearedDismissals = clearScopeDismissals(reDismissed.dismissedShopping, scope);
	assert.equal(clearedDismissals, undefined);
	const rebuilt = reconcileShoppingList(
		reDismissed.shopping,
		desired,
		scope,
		dismissedKeysForScope(clearedDismissals, scope)
	);
	assert.deepEqual(rebuilt.map((item) => item.name).sort(), ['carrot', 'onion']);

	// addPantryItems, movePurchasesToPantry, and completeMeal also honor tombstones and retire provenance-customized checked rows
	const twoMealRecipes = [
		recipe({
			id: 'stir-fry',
			servings: 2,
			ingredients: [
				{ name: 'green beans', quantity: 12, unit: 'oz' },
				{ name: 'onion', quantity: 1, unit: 'each' }
			]
		})
	];
	const twoMeals = [
		{ id: 'tue', date: '2026-10-20', slot: 'Dinner', recipeId: 'stir-fry', servings: 2 },
		{ id: 'sat', date: '2026-10-24', slot: 'Dinner', recipeId: 'stir-fry', servings: 2 }
	];
	const generatedWeek = reconcileShoppingList(
		[],
		buildShoppingList(twoMealRecipes, [], twoMeals, now),
		scope
	);
	const dismissedOnion = deleteShoppingRow(
		state({ recipes: twoMealRecipes, meals: twoMeals, shopping: generatedWeek }),
		generatedWeek.find((item) => item.name === 'onion')!.id,
		now
	);
	const beansRow = dismissedOnion.shopping.find((item) => item.name === 'green beans')!;
	// Customize green beans to 2 bags covering the 24 oz weekly requirement, and mark checked
	const customizedCheckedBeans: ShoppingItem = {
		...beansRow,
		quantity: 2,
		unit: 'bag',
		customized: true,
		checked: true
	};
	const afterTueComplete = completeMeal(
		state({
			recipes: twoMealRecipes,
			meals: twoMeals,
			shopping: [customizedCheckedBeans],
			dismissedShopping: dismissedOnion.dismissedShopping
		}),
		'tue',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	// Half of the 2-bag provenance credit was retired by Tuesday's 12 oz meal; 1 bag still covers Saturday, and tombstoned onion stays deleted
	assert.equal(
		afterTueComplete.shopping.some((item) => item.name === 'onion'),
		false
	);
	assert.equal(afterTueComplete.shopping.length, 1);
	assert.equal(afterTueComplete.shopping[0].checked, true);
	assert.equal(afterTueComplete.shopping[0].unit, 'bag');
	assert.equal(afterTueComplete.shopping[0].quantity, 1);
});

test('deleteShoppingRow and recordShoppingDismissal refuse to remove unchecked scoped rows when 200-scope or 1,000-entry tombstone limits are reached', () => {
	const now = new Date('2026-10-21T12:00:00Z');
	const scope = 'week:2026-10-19';
	const stew = recipe({
		id: 'stew',
		servings: 2,
		ingredients: [
			{ name: 'carrot', quantity: 4, unit: 'each' },
			{ name: 'onion', quantity: 2, unit: 'each' },
			{ name: 'garlic', quantity: 3, unit: 'cloves' }
		]
	});
	const meals: Meal[] = [
		{ id: 'wed', date: '2026-10-21', slot: 'Dinner', recipeId: 'stew', servings: 2 }
	];

	// 1. 200-scope limit: adding a 201st scope fails explicitly and leaves the row in place
	const fullScopes: NonNullable<AppState['dismissedShopping']> = {};
	for (let i = 0; i < MAX_DISMISSED_SHOPPING_SCOPES; i++) {
		fullScopes[`recipe:other-${i}`] = { 'salt::mass': true };
	}
	const initialRows = reconcileShoppingList([], buildShoppingList([stew], [], meals, now), scope);
	const onionRow = initialRows.find((item) => item.name === 'onion')!;
	const carrotRow = initialRows.find((item) => item.name === 'carrot')!;
	const manualRow = shopping('manual-tea', 'Green tea', 1, 'box', false);

	const scopeLimitOutcome = recordShoppingDismissal(fullScopes, onionRow);
	assert.deepEqual(scopeLimitOutcome, {
		ok: false,
		limit: 'scopes',
		dismissedShopping: fullScopes
	});

	const blockedAtScopeLimit = deleteShoppingRow(
		state({
			recipes: [stew],
			meals,
			shopping: [...initialRows, manualRow],
			dismissedShopping: fullScopes
		}),
		onionRow.id,
		now
	);
	assert.equal(blockedAtScopeLimit.removed, false);
	assert.equal(blockedAtScopeLimit.dismissalLimit, 'scopes');
	assert.equal(
		blockedAtScopeLimit.shopping.some((item) => item.id === onionRow.id),
		true
	);
	assert.equal(Object.keys(blockedAtScopeLimit.dismissedShopping ?? {}).length, 200);
	assert.ok(
		stateSchemaMod.validateKitchenState(
			state({
				recipes: [stew],
				meals,
				shopping: blockedAtScopeLimit.shopping,
				dismissedShopping: blockedAtScopeLimit.dismissedShopping
			})
		)
	);

	// Refreshing the affected weekly list keeps the un-removed onion row intact without duplicating it
	const refreshedAfterScopeLimit = refreshMealPlanScope(
		state({
			recipes: [stew],
			meals,
			shopping: blockedAtScopeLimit.shopping,
			dismissedShopping: blockedAtScopeLimit.dismissedShopping
		}),
		scope,
		now
	);
	assert.deepEqual(
		refreshedAfterScopeLimit.shopping
			.filter((item) => item.sourceKey === scope)
			.map((item) => ({ id: item.id, name: item.name, quantity: item.quantity })),
		initialRows.map((item) => ({ id: item.id, name: item.name, quantity: item.quantity }))
	);

	// Manual unscoped rows and checked rows can still be removed at the 200-scope limit, and an existing scope can still record new dismissals
	const manualDeleted = deleteShoppingRow(refreshedAfterScopeLimit, manualRow.id, now);
	assert.equal(manualDeleted.removed, true);
	assert.equal(manualDeleted.dismissalLimit, undefined);
	assert.equal(
		manualDeleted.shopping.some((item) => item.id === manualRow.id),
		false
	);

	const existingScopeRecipe = recipe({
		id: 'other-0',
		servings: 2,
		ingredients: [
			{ name: 'salt', quantity: 5, unit: 'g' },
			{ name: 'pepper', quantity: 2, unit: 'tsp' }
		]
	});
	const existingScopePepper = shopping(
		'generated-pepper',
		'pepper',
		2,
		'tsp',
		false,
		'recipe:other-0'
	);
	const deletedInExistingScope = deleteShoppingRow(
		state({
			recipes: [existingScopeRecipe],
			shopping: [existingScopePepper],
			dismissedShopping: fullScopes
		}),
		existingScopePepper.id,
		now
	);
	assert.equal(deletedInExistingScope.removed, true);
	assert.equal(deletedInExistingScope.dismissalLimit, undefined);
	const refreshedExistingRecipeScope = refreshRecipeShopping(
		state({
			recipes: [existingScopeRecipe],
			shopping: deletedInExistingScope.shopping,
			dismissedShopping: deletedInExistingScope.dismissedShopping
		}),
		'other-0',
		now,
		{ force: true }
	);
	assert.deepEqual(refreshedExistingRecipeScope.shopping, []);

	// 2. 1,000-entry-per-scope limit: adding a 1,001st key in the same scope fails explicitly
	const fullEntries: Record<string, boolean> = { 'garlic::count:clove': true };
	for (let i = 1; i < MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE; i++) {
		fullEntries[`extra-${i}::count`] = true;
	}
	const fullScopeDismissals: NonNullable<AppState['dismissedShopping']> = {
		[scope]: fullEntries
	};
	const scopedRowsWithGarlicDismissed = reconcileShoppingList(
		[],
		buildShoppingList([stew], [], meals, now),
		scope,
		dismissedKeysForScope(fullScopeDismissals, scope)
	);
	assert.deepEqual(scopedRowsWithGarlicDismissed.map((item) => item.name).sort(), [
		'carrot',
		'onion'
	]);

	const blockedAtEntryLimit = deleteShoppingRow(
		state({
			recipes: [stew],
			meals,
			shopping: scopedRowsWithGarlicDismissed,
			dismissedShopping: fullScopeDismissals
		}),
		scopedRowsWithGarlicDismissed.find((item) => item.name === 'onion')!.id,
		now
	);
	assert.equal(blockedAtEntryLimit.removed, false);
	assert.equal(blockedAtEntryLimit.dismissalLimit, 'entries');
	assert.deepEqual(blockedAtEntryLimit.shopping.map((item) => item.name).sort(), [
		'carrot',
		'onion'
	]);
	assert.equal(Object.keys(blockedAtEntryLimit.dismissedShopping?.[scope] ?? {}).length, 1_000);

	// Refreshing the affected weekly list keeps un-removed onion in place and keeps tombstoned garlic suppressed
	const refreshedAfterEntryLimit = refreshMealPlanScope(
		state({
			recipes: [stew],
			meals,
			shopping: blockedAtEntryLimit.shopping,
			dismissedShopping: blockedAtEntryLimit.dismissedShopping
		}),
		scope,
		now
	);
	assert.deepEqual(refreshedAfterEntryLimit.shopping.map((item) => item.name).sort(), [
		'carrot',
		'onion'
	]);
	assert.ok(stateSchemaMod.validateKitchenState(refreshedAfterEntryLimit));

	// Deleting a checked row in that scope still succeeds at the 1,000-entry limit and refreshes cleanly
	const checkedCarrotInFullScope: ShoppingItem = { ...carrotRow, checked: true };
	const checkedDeletedAtEntryLimit = deleteShoppingRow(
		state({
			recipes: [stew],
			meals,
			shopping: [
				scopedRowsWithGarlicDismissed.find((item) => item.name === 'onion')!,
				checkedCarrotInFullScope
			],
			dismissedShopping: fullScopeDismissals
		}),
		checkedCarrotInFullScope.id,
		now
	);
	assert.equal(checkedDeletedAtEntryLimit.removed, true);
	assert.deepEqual(
		checkedDeletedAtEntryLimit.shopping.map((item) => ({
			name: item.name,
			checked: item.checked
		})),
		[
			{ name: 'carrot', checked: false },
			{ name: 'onion', checked: false }
		]
	);

	// Rebuilding/clearing the scope frees capacity so onion can now be dismissed persistently across refresh
	const clearedScope = clearScopeDismissals(fullScopeDismissals, scope);
	assert.equal(clearedScope, undefined);
	const dismissedAfterRebuild = deleteShoppingRow(
		state({
			recipes: [stew],
			meals,
			shopping: initialRows,
			dismissedShopping: clearedScope
		}),
		onionRow.id,
		now
	);
	assert.equal(dismissedAfterRebuild.removed, true);
	assert.equal(dismissedAfterRebuild.dismissalLimit, undefined);
	const refreshedAfterRebuildDismissal = refreshMealPlanScope(
		state({
			recipes: [stew],
			meals,
			shopping: dismissedAfterRebuild.shopping,
			dismissedShopping: dismissedAfterRebuild.dismissedShopping
		}),
		scope,
		now
	);
	assert.deepEqual(refreshedAfterRebuildDismissal.shopping.map((item) => item.name).sort(), [
		'carrot',
		'garlic'
	]);
});

test('legacy customized rows lacking requirementKey are kept verbatim while the week is active', () => {
	const scope = 'week:2026-10-19';
	const legacyRenamed: ShoppingItem = {
		id: 'legacy-oil',
		name: 'Spanish extra-virgin olive oil',
		quantity: 1,
		unit: 'bottle',
		checked: false,
		sourceKey: scope,
		customized: true
	};
	const legacyResized: ShoppingItem = {
		id: 'legacy-rice',
		name: 'jasmine rice',
		quantity: 2,
		unit: 'bag',
		checked: false,
		sourceKey: scope,
		customized: true
	};

	const refreshed = reconcileShoppingList(
		[legacyRenamed, legacyResized],
		[
			shopping('req-oil', 'olive oil', 2, 'tbsp', false),
			shopping('req-rice', 'jasmine rice', 1, 'cup', false),
			shopping('req-carrot', 'carrot', 3, 'each', false)
		],
		scope
	);

	assert.deepEqual(
		refreshed.find((item) => item.id === 'legacy-oil'),
		legacyRenamed
	);
	assert.deepEqual(
		refreshed.find((item) => item.id === 'legacy-rice'),
		legacyResized
	);
	assert.equal(refreshed.filter((item) => item.name === 'jasmine rice').length, 1);
	assert.ok(refreshed.some((item) => item.name === 'carrot' && item.quantity === 3));

	// Once the week has no active requirements left, legacy customized rows in that scope retire
	const afterWeekInactive = reconcileShoppingList(refreshed, [], scope, { resetEdits: true });
	assert.deepEqual(afterWeekInactive, []);
});

test('weekly refresh preserves customized unchecked rows while active and credits edited checked rows without duplicates', () => {
	const scope = 'week:2026-10-19';
	const otherScope = 'week:2026-10-26';
	const initial = reconcileShoppingList(
		[shopping('other-week', 'olive oil', 2, 'tbsp', false, otherScope)],
		[
			shopping('req-oil', 'olive oil', 2, 'tbsp', false),
			shopping('req-chickpeas', 'chickpeas', 15, 'oz', false)
		],
		scope
	);

	const edited = initial.map((row) => {
		if (row.sourceKey !== scope) return row;
		if (row.name === 'olive oil') {
			return { ...row, quantity: 1, unit: 'cup', customized: true };
		}
		return { ...row, name: 'canned chickpeas', quantity: 1, unit: 'can', checked: true };
	});

	const afterSecondMeal = reconcileShoppingList(
		edited,
		[
			shopping('req-oil-2', 'olive oil', 3, 'tbsp', false),
			shopping('req-chickpeas-2', 'chickpeas', 15, 'oz', false),
			shopping('req-rice', 'jasmine rice', 1, 'cup', false)
		],
		scope
	);

	const weekRows = afterSecondMeal.filter((item) => item.sourceKey === scope);
	assert.equal(weekRows.length, 3);
	const oilRow = weekRows.find((item) => item.name === 'olive oil');
	assert.ok(oilRow);
	assert.equal(oilRow.quantity, 1);
	assert.equal(oilRow.unit, 'cup');
	assert.equal(oilRow.checked, false);
	assert.equal(oilRow.customized, true);

	const chickpeaRows = weekRows.filter((item) => item.name.includes('chickpea'));
	assert.equal(chickpeaRows.length, 1);
	assert.equal(chickpeaRows[0].checked, true);
	assert.equal(chickpeaRows[0].unit, 'can');

	assert.equal(afterSecondMeal.find((item) => item.sourceKey === otherScope)?.quantity, 2);
	assert.deepEqual(
		reconcileShoppingList(
			afterSecondMeal,
			[
				shopping('req-oil-2', 'olive oil', 3, 'tbsp', false),
				shopping('req-chickpeas-2', 'chickpeas', 15, 'oz', false),
				shopping('req-rice', 'jasmine rice', 1, 'cup', false)
			],
			scope
		),
		afterSecondMeal
	);

	// Covering the olive oil requirement via a checked row in the same scope retires the customized unchecked row.
	const afterCheckedCoversOil = reconcileShoppingList(
		[
			...afterSecondMeal,
			{
				...shopping('bought-oil', 'olive oil', 1, 'cup', true, scope),
				requirementKey: 'olive oil::volume'
			}
		],
		[
			shopping('req-oil-2', 'olive oil', 3, 'tbsp', false),
			shopping('req-chickpeas-2', 'chickpeas', 15, 'oz', false),
			shopping('req-rice', 'jasmine rice', 1, 'cup', false)
		],
		scope
	);
	assert.equal(
		afterCheckedCoversOil.some(
			(item) => item.sourceKey === scope && !item.checked && item.name === 'olive oil'
		),
		false
	);

	// Removing meals that needed olive oil drops the customized unchecked olive oil row while keeping checked items.
	const afterOilMealRemoved = reconcileShoppingList(
		afterSecondMeal,
		[shopping('req-rice', 'jasmine rice', 1, 'cup', false)],
		scope
	);
	const remainingWeekRows = afterOilMealRemoved.filter((item) => item.sourceKey === scope);
	assert.equal(
		remainingWeekRows.some((item) => item.name === 'olive oil'),
		false
	);
	assert.equal(
		remainingWeekRows.some((item) => item.checked && item.unit === 'can'),
		true
	);
});

test('reconcileShoppingList replaces legacy pre-normalization generated rows without duplicates and deducts legacy checked purchases', () => {
	const now = new Date('2026-11-24T12:00:00Z');
	const scope = 'week:2026-11-23';
	const legacyShopping: ShoppingItem[] = [
		shopping(
			'shopping-cannellini-beans-can-15-oz-',
			'cannellini beans',
			1,
			'can (15 oz)',
			false,
			scope
		),
		shopping('generated-legacy-cilantro', 'fresh cilantro, for garnish', 2, 'tbsp', false, scope),
		shopping('generated-legacy-stale', 'old removed ingredient', 1, 'cup', false, scope),
		shopping('generated-legacy-checked', 'chickpeas (15 oz)', 1, 'cans (15 ounces)', true, scope),
		shopping('manual-milk', 'oat milk', 1, 'qt', false)
	];

	const plannedRecipes = [
		recipe({
			id: 'beans-and-orzo',
			servings: 2,
			ingredients: [
				{ name: 'cannellini beans', quantity: 2, unit: 'can' },
				{ name: 'cilantro', quantity: 2, unit: 'tbsp' },
				{ name: 'chickpeas', quantity: 2, unit: 'can (15 oz)' },
				{ name: 'carrots, peeled and diced', quantity: 3, unit: 'whole' }
			]
		})
	];
	const freshAdditions = buildShoppingList(
		plannedRecipes,
		[pantry('carrot', 1, 'small')],
		[{ id: 'm1', date: '2026-11-24', slot: 'Dinner', recipeId: 'beans-and-orzo', servings: 2 }],
		now
	);
	const reconciled = reconcileShoppingList(legacyShopping, freshAdditions, scope);

	// Stale generated rows (including incompatible legacy size units) are replaced cleanly; manual and checked rows are preserved; zero duplicates exist.
	assert.equal(new Set(reconciled.map((item) => item.id)).size, reconciled.length);
	assert.equal(
		reconciled.find((item) => item.name === 'old removed ingredient'),
		undefined
	);
	assert.equal(
		reconciled.find((item) => item.id === 'shopping-cannellini-beans-can-15-oz-'),
		undefined
	);
	assert.ok(reconciled.some((item) => item.id === 'manual-milk' && !item.checked));

	// Legacy unchecked cannellini beans is replaced with a single canonical generated row while compatible cilantro reuses its ID in place.
	const uncheckedBeans = reconciled.filter(
		(item) => !item.checked && normalizeIngredientName(item.name) === 'cannellini bean'
	);
	assert.equal(uncheckedBeans.length, 1);
	assert.match(uncheckedBeans[0].id, /^generated-/);
	assert.equal(uncheckedBeans[0].quantity, 2);
	assert.equal(uncheckedBeans[0].unit, 'can');

	const uncheckedCilantro = reconciled.filter(
		(item) => !item.checked && normalizeIngredientName(item.name) === 'cilantro'
	);
	assert.equal(uncheckedCilantro.length, 1);
	assert.equal(uncheckedCilantro[0].id, 'generated-legacy-cilantro');

	// Legacy checked chickpeas (15 oz) deducts 1 can from the 2-can requirement, leaving 1 unchecked can + 1 checked can.
	const uncheckedChickpeas = reconciled.filter(
		(item) => !item.checked && normalizeIngredientName(item.name) === 'chickpea'
	);
	assert.equal(uncheckedChickpeas.length, 1);
	assert.equal(uncheckedChickpeas[0].quantity, 1);
	assert.equal(reconciled.find((item) => item.id === 'generated-legacy-checked')?.checked, true);

	// Legacy 1 small carrot in pantry deducted from 3 whole carrots, leaving 2 each.
	const carrots = reconciled.find(
		(item) => !item.checked && normalizeIngredientName(item.name) === 'carrot'
	);
	assert.ok(carrots);
	assert.equal(carrots.quantity, 2);
	assert.equal(carrots.unit, 'each');
});

test('shared lot allocator keeps matchRecipePantry, rankPantryRecipes, and opt-in completeMeal deductions aligned', () => {
	const now = new Date(2026, 10, 24, 12);
	const splitRecipe = recipe({
		id: 'split-curry',
		servings: 2,
		ingredients: [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'olive oil, divided', quantity: 1, unit: 'tbsp' },
			{ name: 'chickpeas (15 oz)', quantity: 1, unit: 'can (15 oz)' },
			{ name: 'fresh cilantro, for garnish', quantity: 2, unit: 'tbsp' }
		]
	});
	const stock: Ingredient[] = [
		{
			id: 'oil-expired',
			name: 'olive oil',
			quantity: 4,
			unit: 'tbsp',
			category: 'Oils',
			expires: '2026-11-20'
		},
		{
			id: 'oil-soon',
			name: 'extra virgin olive oil',
			quantity: 1,
			unit: 'tbsp',
			category: 'Oils',
			expires: '2026-11-25'
		},
		{ id: 'oil-unitless', name: 'olive oil', quantity: 4, unit: '   ', category: 'Oils' },
		{ id: 'oil-grams', name: 'olive oil', quantity: 100, unit: 'g', category: 'Oils' },
		{
			id: 'beans-ok',
			name: 'garbanzo beans',
			quantity: 2,
			unit: 'cans (15 oz)',
			category: 'Canned goods'
		}
	];

	const match = matchRecipePantry(splitRecipe, stock, now);
	// First oil line consumes the sole usable 1 tbsp lot; second oil line starves; chickpeas matches; cilantro has no stock.
	assert.equal(match.matchedCount, 2);
	assert.equal(rankPantryRecipes([splitRecipe], stock, preferences(), undefined, now).length, 1);

	const baseState = state({
		pantry: stock,
		recipes: [splitRecipe],
		meals: [
			{ id: 'cook-1', date: '2026-11-24', slot: 'Dinner', recipeId: 'split-curry', servings: 2 }
		]
	});

	// Opt-out (#85 contract): deductPantry: false leaves pantry stock completely untouched.
	const withoutDeduction = completeMeal(
		baseState,
		'cook-1',
		{ deductPantry: false, leftoverServings: 1 },
		now
	);
	assert.equal(withoutDeduction.pantry, baseState.pantry);
	assert.equal(withoutDeduction.meals[0].leftoverServings, 1);

	// Opt-in (#85 contract): deductPantry: true consumes the exact same usable lots matched by matchRecipePantry.
	const withDeduction = completeMeal(
		baseState,
		'cook-1',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(withDeduction.pantry.find((i) => i.id === 'oil-expired')?.quantity, 4);
	assert.equal(withDeduction.pantry.find((i) => i.id === 'oil-soon')?.quantity, 0);
	assert.equal(withDeduction.pantry.find((i) => i.id === 'oil-unitless')?.quantity, 4);
	assert.equal(withDeduction.pantry.find((i) => i.id === 'oil-grams')?.quantity, 100);
	assert.equal(withDeduction.pantry.find((i) => i.id === 'beans-ok')?.quantity, 1);
});

test('normalizeStagedScanDraft leaves empty quantities null on blur instead of clamping to 0.01', () => {
	const clearedNumeric = normalizeStagedScanDraft({
		id: 'scan-empty-null',
		name: '  avocados  ',
		quantity: null,
		unit: '  ',
		category: '  '
	});
	assert.deepEqual(clearedNumeric, {
		id: 'scan-empty-null',
		name: 'avocados',
		quantity: null,
		unit: 'each',
		category: 'Pantry',
		expires: ''
	});

	const clearedString = normalizeStagedScanDraft({
		id: 'scan-empty-str',
		name: '   ',
		quantity: '   ',
		unit: 'can',
		category: 'Canned goods',
		expires: ' 2026-02-30 '
	});
	assert.equal(clearedString.name, '');
	assert.equal(clearedString.quantity, null);
	assert.equal(clearedString.expires, '2026-02-30');

	const whitespaceExpiry = normalizeStagedScanDraft({
		id: 'scan-blank-expiry',
		name: 'oats',
		quantity: 1,
		unit: 'bag',
		category: 'Grains',
		expires: '   '
	});
	assert.equal(whitespaceExpiry.expires, '');

	const boundedPositive = normalizeStagedScanDraft({
		id: 'scan-valid',
		name: 'pasta',
		quantity: 2_500_000,
		unit: 'g',
		category: 'Grains',
		expires: ' 2026-12-11 '
	});
	assert.equal(boundedPositive.quantity, 1_000_000);
	assert.equal(boundedPositive.expires, '2026-12-11');
});

test('normalizePantryExpiryDate and stageScannedIngredients validate YYYY-MM-DD and preserve existing staged expiry dates', () => {
	assert.equal(normalizePantryExpiryDate('2026-12-11'), '2026-12-11');
	assert.equal(normalizePantryExpiryDate('  2026-12-11  '), '2026-12-11');
	assert.equal(normalizePantryExpiryDate(''), '');
	assert.equal(normalizePantryExpiryDate(undefined), '');
	assert.equal(normalizePantryExpiryDate('2026-02-30'), '');
	assert.equal(normalizePantryExpiryDate('2026-12-11T00:00:00Z'), '');
	assert.equal(normalizePantryExpiryDate('not-a-date'), '');

	let idCounter = 0;
	const nextId = () => `exp-scan-${++idCounter}`;
	const first = stageScannedIngredients(
		[],
		[{ name: 'baby spinach', quantity: 200, unit: 'g', category: 'Produce' }],
		nextId
	);
	assert.equal(first[0]?.expires, '');
	first[0]!.expires = '2026-12-11';

	const second = stageScannedIngredients(
		first,
		[{ name: 'rice', quantity: 500, unit: 'g', category: 'Grains' }],
		nextId
	);
	assert.equal(second[0]?.expires, '2026-12-11');
	assert.equal(second[1]?.expires, '');
});

test('legacy aliases coalesce into stored pantry lots while preserving #81 scoped checked-row retirement and meal completion rules', () => {
	const now = new Date('2026-10-20T12:00:00.000Z');
	const weekKey = 'week:2026-10-19';
	const recipeKey = 'recipe:chickpea-stew';
	const stewRecipe = recipe({
		id: 'chickpea-stew',
		servings: 2,
		ingredients: [
			{ name: 'chickpeas (15 oz)', quantity: 2, unit: 'can (15 oz)' },
			{ name: 'carrots, peeled and diced', quantity: 4, unit: 'whole' },
			{ name: 'fresh cilantro, for garnish', quantity: 1, unit: 'bunch' }
		]
	});
	const meals = [
		{ id: 'tue-stew', date: '2026-10-20', slot: 'Dinner', recipeId: 'chickpea-stew', servings: 2 },
		{ id: 'sat-stew', date: '2026-10-24', slot: 'Dinner', recipeId: 'chickpea-stew', servings: 2 }
	];

	// 1. addPantryItems coalesces legacy aliases into existing non-sample pantry lots, preserves
	//    existing non-blank categories, retires matching checked rows once per scope, and refreshes weekly deficits.
	const afterAdd = addPantryItems(
		state({
			pantry: [
				{
					id: 'lot-beans',
					name: 'chickpeas',
					quantity: 1,
					unit: 'can (15 oz)',
					category: 'Legumes'
				},
				{ id: 'lot-carrot', name: 'carrot', quantity: 1, unit: 'medium', category: 'Produce' }
			],
			recipes: [stewRecipe],
			meals,
			shopping: [
				shopping('week-beans-checked', 'garbanzo beans', 2, 'can (15 oz)', true, weekKey),
				shopping('week-beans-unchecked', 'chickpeas', 1, 'can (15 oz)', false, weekKey),
				shopping('week-carrot-checked', 'carrots', 3, 'large', true, weekKey),
				shopping(
					'recipe-beans-checked',
					'chickpeas (15 oz)',
					2,
					'cans (15 ounces)',
					true,
					recipeKey
				),
				shopping('recipe-cilantro-unchecked', 'cilantro', 1, 'bunch', false, recipeKey)
			]
		}),
		[
			{ name: 'garbanzo beans', quantity: 1, unit: 'cans (15 oz)', category: 'Canned goods' },
			{ name: 'carrots, peeled and diced', quantity: 2, unit: 'items', category: 'Root veg' },
			{ name: 'cilantro', quantity: 1, unit: 'bunches', expires: '2026-10-10' }
		],
		now,
		(() => {
			let n = 0;
			return () => `added-${++n}`;
		})()
	);

	// Compatible non-expired additions coalesce without splitting stored lots or overwriting existing categories.
	assert.equal(afterAdd.pantry.filter((i) => !i.expires).length, 2);
	const beansLot = afterAdd.pantry.find((i) => i.id === 'lot-beans')!;
	assert.equal(beansLot.quantity, 2);
	assert.equal(beansLot.category, 'Legumes');
	const carrotLot = afterAdd.pantry.find((i) => i.id === 'lot-carrot')!;
	assert.equal(carrotLot.quantity, 3);
	assert.equal(carrotLot.category, 'Produce');

	// Checked rows retired up to non-expired added amounts independently per scope; expired cilantro retires nothing.
	assert.equal(afterAdd.shopping.find((i) => i.id === 'week-beans-checked')?.quantity, 1);
	assert.equal(afterAdd.shopping.find((i) => i.id === 'recipe-beans-checked')?.quantity, 1);
	assert.equal(afterAdd.shopping.find((i) => i.id === 'week-carrot-checked')?.quantity, 1);
	assert.equal(afterAdd.shopping.find((i) => i.id === 'recipe-cilantro-unchecked')?.quantity, 1);
	// Weekly deficit for chickpeas: 4 cans total - 2 in pantry - 1 remaining checked = 1 can unchecked.
	const weekUncheckedBeans = afterAdd.shopping.find(
		(i) => i.sourceKey === weekKey && !i.checked && normalizeIngredientName(i.name) === 'chickpea'
	);
	assert.equal(weekUncheckedBeans?.quantity, 1);
	// Weekly deficit for carrots: 8 total - 3 in pantry - 1 remaining checked = 4 each unchecked.
	const weekUncheckedCarrot = afterAdd.shopping.find(
		(i) => i.sourceKey === weekKey && !i.checked && normalizeIngredientName(i.name) === 'carrot'
	);
	assert.equal(weekUncheckedCarrot?.quantity, 4);

	// 2. completeMeal with deductPantry: false leaves both pantry stock and week checked rows intact.
	const skippedDeduction = completeMeal(
		afterAdd,
		'tue-stew',
		{ deductPantry: false, leftoverServings: 0 },
		now
	);
	assert.equal(skippedDeduction.pantry.find((i) => i.id === 'lot-beans')?.quantity, 2);
	assert.equal(skippedDeduction.shopping.find((i) => i.id === 'week-beans-checked')?.quantity, 1);
	assert.equal(skippedDeduction.shopping.find((i) => i.id === 'week-carrot-checked')?.quantity, 1);

	// 3. completeMeal with deductPantry: true consumes compatible legacy-unit pantry stock first,
	//    retires only uncovered demand (1 carrot) from week:<startDate> checked rows, and leaves recipe:* untouched.
	const cookedTue = completeMeal(
		afterAdd,
		'tue-stew',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	// 2 cans chickpeas fully covered by lot-beans -> week-beans-checked stays at 1 can to cover half of Saturday!
	assert.equal(cookedTue.pantry.find((i) => i.id === 'lot-beans')?.quantity, 0);
	assert.equal(cookedTue.shopping.find((i) => i.id === 'week-beans-checked')?.quantity, 1);
	// 4 carrots needed: 3 covered by lot-carrot (medium), 1 uncovered -> retires week-carrot-checked completely!
	assert.equal(cookedTue.pantry.find((i) => i.id === 'lot-carrot')?.quantity, 0);
	assert.equal(
		cookedTue.shopping.find((i) => i.id === 'week-carrot-checked'),
		undefined
	);
	// Independent recipe:* checked row stays untouched.
	assert.equal(cookedTue.shopping.find((i) => i.id === 'recipe-beans-checked')?.quantity, 1);

	// 4. movePurchasesToPantry coalesces remaining legacy-aliased checked rows into stored pantry lots.
	const moved = movePurchasesToPantry(cookedTue, now, () => 'unused-new-id');
	assert.equal(moved.pantry.find((i) => i.id === 'lot-beans')?.quantity, 2);
	assert.equal(moved.pantry.find((i) => i.id === 'lot-beans')?.category, 'Legumes');
	assert.equal(
		moved.shopping.some((i) => i.checked),
		false
	);
	// Saturday needs 2 cans chickpeas, and lot-beans now has 2 cans -> 0 chickpea deficit on week scope!
	assert.equal(
		moved.shopping.some(
			(i) => i.sourceKey === weekKey && normalizeIngredientName(i.name) === 'chickpea'
		),
		false
	);
});

test('can (14 oz) and can (28 oz) remain distinct across rankPantryRecipes, pantry intake, meal completion, and weekly shopping', () => {
	const now = new Date('2026-10-20T12:00:00.000Z');
	const weekStart = '2026-10-19';
	const weekKey = `week:${weekStart}`;
	const sauce28 = recipe({
		id: 'sauce-28',
		title: 'Sunday 28 oz Sauce',
		servings: 4,
		ingredients: [{ name: 'san marzano tomatoes', quantity: 1, unit: 'can (28 oz)' }]
	});
	const soup14 = recipe({
		id: 'soup-14',
		title: 'Weeknight 14 oz Tomato Soup',
		servings: 2,
		ingredients: [{ name: 'san marzano tomatoes', quantity: 1, unit: 'can (14 oz)' }]
	});
	const lone14Oz = [
		{
			id: 'lot-14',
			name: 'san marzano tomatoes',
			quantity: 1,
			unit: 'can (14 oz)',
			category: 'Canned goods'
		}
	];

	// Shared matcher & discovery filter: lone 14 oz can matches soup-14, never sauce-28
	assert.equal(matchRecipePantry(sauce28, lone14Oz, now).matchedCount, 0);
	assert.deepEqual(
		rankPantryRecipes([sauce28, soup14], lone14Oz, preferences(), undefined, now).map(
			(item) => item.id
		),
		['soup-14']
	);

	// Weekly shopping demand: planning sauce-28 with only 14 oz stock demands 1 × can (28 oz)
	const plannedState = shopMealPlanScope(
		state({
			pantry: lone14Oz,
			recipes: [sauce28, soup14],
			meals: [
				{ id: 'wed-sauce', date: '2026-10-21', slot: 'Dinner', recipeId: 'sauce-28', servings: 4 }
			]
		}),
		weekKey,
		now
	).state;
	assert.equal(plannedState.shopping.length, 1);
	assert.equal(plannedState.shopping[0].quantity, 1);
	assert.equal(plannedState.shopping[0].unit, 'can (28 oz)');
	assert.equal(plannedState.shopping[0].sourceKey, weekKey);

	// Meal completion deduction: cooking sauce-28 leaves the 14 oz pantry lot untouched and retires only 28 oz checked rows
	const withChecked14And28 = {
		...plannedState,
		meals: [
			...plannedState.meals,
			{ id: 'sat-sauce', date: '2026-10-24', slot: 'Dinner', recipeId: 'sauce-28', servings: 4 }
		],
		shopping: [
			shopping('checked-14', 'san marzano tomatoes', 1, 'can (14 oz)', true, weekKey),
			shopping('checked-28', 'san marzano tomatoes', 1, 'can (28 oz)', true, weekKey)
		]
	};
	const afterCookingWed = completeMeal(
		withChecked14And28,
		'wed-sauce',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(afterCookingWed.pantry.find((item) => item.id === 'lot-14')?.quantity, 1);
	assert.equal(afterCookingWed.shopping.find((item) => item.id === 'checked-14')?.quantity, 1);
	assert.equal(
		afterCookingWed.shopping.find((item) => item.id === 'checked-28'),
		undefined
	);
	const remainingUnchecked28 = afterCookingWed.shopping.find((item) => !item.checked);
	assert.ok(remainingUnchecked28);
	assert.equal(remainingUnchecked28.quantity, 1);
	assert.equal(remainingUnchecked28.unit, 'can (28 oz)');

	// Adding a 28 oz can keeps separate 14 oz and 28 oz pantry lots instead of coalescing across sizes
	const afterAdding28 = addPantryItems(
		afterCookingWed,
		[
			{
				name: 'san marzano tomatoes',
				quantity: 1,
				unit: 'cans (28 ounces)',
				category: 'Canned goods'
			}
		],
		now,
		() => 'lot-28'
	);
	assert.equal(afterAdding28.pantry.length, 2);
	assert.equal(afterAdding28.pantry.find((item) => item.id === 'lot-14')?.unit, 'can (14 oz)');
	assert.equal(afterAdding28.pantry.find((item) => item.id === 'lot-28')?.unit, 'can (28 oz)');
	assert.equal(
		afterAdding28.shopping.some((item) => !item.checked),
		false
	);
});

test('upsertRecipe and Basil recipe.upsert prepend brand-new recipes for Recently added order while updating existing recipes in place', () => {
	const existingOlder = recipe({ id: 'older-recipe', title: 'Older Soup', saved: true });
	const existingMiddle = recipe({ id: 'middle-recipe', title: 'Middle Salad', saved: true });
	const baseState = state({ recipes: [existingOlder, existingMiddle] });

	const brandNew = recipe({ id: 'basil-creation', title: 'Basil Lemon Risotto', saved: true });
	const afterCreate = upsertRecipe(baseState, brandNew);
	assert.deepEqual(
		afterCreate.recipes.map((item) => item.id),
		['basil-creation', 'older-recipe', 'middle-recipe']
	);
	assert.deepEqual(
		recipeCollectionMod.sortRecipes(afterCreate.recipes, 'recent').map((item) => item.id),
		['basil-creation', 'older-recipe', 'middle-recipe']
	);

	// Updating an existing recipe preserves array order
	const afterEdit = upsertRecipe(afterCreate, {
		...existingMiddle,
		title: 'Updated Middle Salad'
	});
	assert.deepEqual(
		afterEdit.recipes.map((item) => item.id),
		['basil-creation', 'older-recipe', 'middle-recipe']
	);
	assert.equal(afterEdit.recipes[2]?.title, 'Updated Middle Salad');

	// Basil recipe.upsert command uses upsertRecipe and prepends brand-new creations
	const basilApplied = applyButlerCommands(afterEdit, [
		{
			type: 'recipe.upsert',
			recipe: {
				...recipe({ id: 'basil-second', title: 'Basil Herb Flatbread' }),
				saved: true
			}
		}
	]);
	assert.deepEqual(
		basilApplied.state.recipes.map((item) => item.id),
		['basil-second', 'basil-creation', 'older-recipe', 'middle-recipe']
	);

	// Promoting an existing unsaved recipe to saved: true moves it to index 0, while unsaving stays in place
	const withUnsavedStarter = state({
		recipes: [
			...basilApplied.state.recipes,
			recipe({ id: 'unsaved-starter', title: 'Starter Tofu Stir-Fry', saved: false })
		]
	});
	const stillUnsavedEdit = upsertRecipe(withUnsavedStarter, {
		...recipe({ id: 'unsaved-starter', title: 'Starter Tofu Stir-Fry (tweaked)', saved: false })
	});
	assert.equal(stillUnsavedEdit.recipes.at(-1)?.id, 'unsaved-starter');

	const promotedStarter = upsertRecipe(stillUnsavedEdit, {
		...recipe({ id: 'unsaved-starter', title: 'Starter Tofu Stir-Fry (tweaked)', saved: true })
	});
	assert.deepEqual(
		promotedStarter.recipes.map((item) => item.id),
		['unsaved-starter', 'basil-second', 'basil-creation', 'older-recipe', 'middle-recipe']
	);

	const unsavedAgain = upsertRecipe(promotedStarter, {
		...recipe({ id: 'older-recipe', title: 'Older Soup', saved: false })
	});
	assert.deepEqual(
		unsavedAgain.recipes.map((item) => item.id),
		['unsaved-starter', 'basil-second', 'basil-creation', 'older-recipe', 'middle-recipe']
	);
	assert.equal(unsavedAgain.recipes[3]?.saved, false);
});

test('upsertMeal and applyButlerCommands enforce MAX_MEALS when inserting a 1,001st meal while allowing updates to existing meals', () => {
	assert.equal(MAX_MEALS, 1_000);
	const pasta = recipe({
		id: 'cap-pasta',
		servings: 2,
		ingredients: [{ name: 'pasta', quantity: 200, unit: 'g' }]
	});
	const fullMeals: Meal[] = Array.from({ length: MAX_MEALS }, (_, index) => ({
		id: `m-${index}`,
		date: '2026-12-05',
		slot: 'Dinner',
		recipeId: pasta.id,
		servings: 2,
		...(index > 0 ? { completedAt: '2026-11-01T18:00:00.000Z' } : {})
	}));
	const atCap = state({
		recipes: [pasta],
		meals: fullMeals
	});

	// Inserting a new 1,001st meal returns the existing state reference unchanged without mutating shopping.
	const overflowAttempt = upsertMeal(atCap, {
		id: 'm-overflow',
		date: '2026-12-06',
		slot: 'Lunch',
		recipeId: pasta.id,
		servings: 4
	});
	assert.equal(overflowAttempt, atCap);
	assert.equal(overflowAttempt.meals.length, MAX_MEALS);

	// Updating an existing meal at the 1,000-meal cap still succeeds.
	const updatedExisting = upsertMeal(atCap, {
		...fullMeals[0]!,
		servings: 6
	});
	assert.equal(updatedExisting.meals.length, MAX_MEALS);
	assert.equal(updatedExisting.meals[0]?.servings, 6);

	// Butler meal.upsert rejects a 1,001st new meal with the storage limit error, while allowing existing meal edits.
	assert.throws(
		() =>
			applyButlerCommands(atCap, [
				{
					type: 'meal.upsert',
					meal: {
						id: 'm-butler-overflow',
						date: '2026-12-06',
						slot: 'Lunch',
						recipeId: pasta.id,
						servings: 2
					}
				}
			]),
		/exceeds the kitchen storage limit/
	);

	const butlerEdited = applyButlerCommands(atCap, [
		{
			type: 'meal.upsert',
			meal: {
				id: 'm-0',
				date: '2026-12-05',
				slot: 'Breakfast',
				recipeId: pasta.id,
				servings: 4
			}
		}
	]);
	assert.equal(butlerEdited.state.meals.length, MAX_MEALS);
	assert.equal(butlerEdited.state.meals[0]?.slot, 'Breakfast');
	assert.equal(butlerEdited.state.meals[0]?.servings, 4);
});

test('custom date-range scopes honor per-scope tombstones, customized provenance, and Butler rebuilds', () => {
	const now = new Date('2026-12-04T12:00:00Z');
	const curry = recipe({
		id: 'range-curry',
		servings: 2,
		ingredients: [
			{ name: 'chickpeas', quantity: 400, unit: 'g' },
			{ name: 'coconut milk', quantity: 400, unit: 'ml' },
			{ name: 'spinach', quantity: 200, unit: 'g' }
		]
	});
	const scope = 'range:2026-12-10..2026-12-12';
	let current = refreshMealPlanScope(
		state({
			recipes: [curry],
			meals: [
				{
					id: 'm-curry',
					date: '2026-12-11',
					slot: 'Dinner',
					recipeId: curry.id,
					servings: 2
				}
			]
		}),
		scope,
		now
	);

	const spinachRow = current.shopping.find(
		(item) => item.sourceKey === scope && item.name.toLowerCase().includes('spinach')
	);
	assert.ok(spinachRow?.requirementKey);

	// Deleting a generated range row records a per-scope tombstone that survives refreshes
	const deleted = deleteShoppingRow(current, spinachRow.id);
	current = {
		...current,
		shopping: deleted.shopping,
		dismissedShopping: deleted.dismissedShopping
	};
	assert.deepEqual(dismissedKeysForScope(current.dismissedShopping, scope), [
		spinachRow.requirementKey
	]);
	current = upsertMeal(current, { ...current.meals[0]!, servings: 4 }, now);
	assert.equal(
		current.shopping.some((item) => item.name.toLowerCase().includes('spinach')),
		false
	);

	// Customizing an unchecked range row preserves user edits across refreshes until pantry covers it
	const coconutRow = current.shopping.find(
		(item) => item.sourceKey === scope && item.name.toLowerCase().includes('coconut')
	);
	assert.ok(coconutRow);
	current = {
		...current,
		shopping: current.shopping.map((item) =>
			item.id === coconutRow.id
				? { ...item, name: 'Organic coconut milk', quantity: 1200, customized: true }
				: item
		)
	};
	current = refreshMealPlanScope(current, scope, now);
	assert.equal(current.shopping.find((item) => item.id === coconutRow.id)?.quantity, 1200);

	// Renamed checked rows still credit their original requirementKey during range refreshes
	const chickpeasRow = current.shopping.find(
		(item) => item.sourceKey === scope && item.name.toLowerCase().includes('chickpeas')
	);
	assert.ok(chickpeasRow);
	current = {
		...current,
		shopping: current.shopping.map((item) =>
			item.id === chickpeasRow.id
				? { ...item, name: '2 cans chickpeas', quantity: 800, checked: true, customized: true }
				: item
		)
	};
	current = refreshMealPlanScope(current, scope, now);
	assert.equal(
		current.shopping.filter(
			(item) => item.sourceKey === scope && item.requirementKey === chickpeasRow.requirementKey
		).length,
		1
	);

	// Adding enough pantry stock retires even customized range rows
	current = refreshMealPlanScope(
		{
			...current,
			pantry: [
				...current.pantry,
				{
					id: 'p-coconut',
					name: 'coconut milk',
					quantity: 1000,
					unit: 'ml',
					category: 'Pantry'
				}
			]
		},
		scope,
		now
	);
	assert.equal(
		current.shopping.some((item) => item.id === coconutRow.id),
		false
	);

	// Explicit Butler shopping.generate for the custom range clears tombstones and restores spinach
	const rebuilt = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', scope: 'range', startDate: '2026-12-10', endDate: '2026-12-12' }],
		now
	);
	assert.deepEqual(dismissedKeysForScope(rebuilt.state.dismissedShopping, scope), []);
	assert.equal(
		rebuilt.state.shopping.some(
			(item) => item.sourceKey === scope && item.name.toLowerCase().includes('spinach')
		),
		true
	);
});

test('edited shopping rows stay pinned across background workflows and reset only on shopForScope', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const weekScope = 'week:2026-10-19';
	const saladRecipe = recipe({
		id: 'salad',
		title: 'Green Salad',
		servings: 2,
		ingredients: [
			{ name: 'avocado', quantity: 2, unit: 'each' },
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'tomato', quantity: 3, unit: 'each' },
			{ name: 'cucumber', quantity: 1, unit: 'each' }
		]
	});
	const pastaRecipe = recipe({
		id: 'pasta',
		title: 'Lemon Pasta',
		servings: 2,
		ingredients: [{ name: 'avocado', quantity: 1, unit: 'each' }]
	});

	const initialMeals = [
		{ id: 'm-salad', date: '2026-10-21', slot: 'Dinner', recipeId: 'salad', servings: 2 },
		{ id: 'm-pasta', date: '2026-10-22', slot: 'Lunch', recipeId: 'pasta', servings: 2 }
	];
	let current = state({
		recipes: [saladRecipe, pastaRecipe],
		meals: initialMeals,
		shopping: [
			...reconcileShoppingList(
				[],
				buildShoppingList([saladRecipe, pastaRecipe], [], initialMeals, now),
				weekScope
			),
			...reconcileShoppingList(
				[],
				buildShoppingList([pastaRecipe], [], undefined, now),
				'recipe:pasta'
			)
		]
	});

	// Unedited generated rows carry requirementKey and requirementQuantity while omitting customized
	for (const item of current.shopping) {
		assert.ok(item.requirementKey && item.requirementKey.includes('::'));
		assert.equal(typeof item.requirementQuantity, 'number');
		assert.equal('customized' in item, false);
	}

	// Edit week avocado -> 3 bag avocado (re-unit), week spinach -> 3 cup baby spinach (quantity+alias),
	// and recipe:pasta avocado -> organic avocado (rename)
	const weekAvocado = current.shopping.find(
		(item) => item.sourceKey === weekScope && item.name === 'avocado'
	)!;
	normalizeShoppingItem(weekAvocado, { name: 'avocado', quantity: 3, unit: 'bag' });
	assert.equal(weekAvocado.customized, true);
	assert.equal(weekAvocado.requirementKey, 'avocado::count');
	assert.equal(weekAvocado.requirementQuantity, 3);
	assert.deepEqual(Object.keys(weekAvocado), [
		'id',
		'name',
		'quantity',
		'unit',
		'checked',
		'sourceKey',
		'requirementKey',
		'requirementQuantity',
		'customized'
	]);

	const weekSpinach = current.shopping.find(
		(item) => item.sourceKey === weekScope && item.name === 'spinach'
	)!;
	normalizeShoppingItem(weekSpinach, { name: 'baby spinach', quantity: 3, unit: 'cup' });
	assert.equal(weekSpinach.customized, true);

	const recipeAvocado = current.shopping.find(
		(item) => item.sourceKey === 'recipe:pasta' && item.name === 'avocado'
	)!;
	normalizeShoppingItem(recipeAvocado, { name: 'organic avocado', quantity: 1, unit: 'each' });
	assert.equal(recipeAvocado.customized, true);

	const assertPinnedRowsIntact = (snapshot: AppState, label: string) => {
		const avo = snapshot.shopping.find((item) => item.id === weekAvocado.id);
		assert.ok(avo, `${label}: week avocado row retained`);
		assert.equal(avo.name, 'avocado');
		assert.equal(avo.quantity, 3);
		assert.equal(avo.unit, 'bag');
		assert.equal(avo.customized, true);

		const spin = snapshot.shopping.find((item) => item.id === weekSpinach.id);
		assert.ok(spin, `${label}: week spinach row retained`);
		assert.equal(spin.name, 'baby spinach');
		assert.equal(spin.quantity, 3);
		assert.equal(spin.unit, 'cup');
		assert.equal(spin.customized, true);

		const organic = snapshot.shopping.find((item) => item.id === recipeAvocado.id);
		assert.ok(organic, `${label}: recipe organic avocado row retained`);
		assert.equal(organic.name, 'organic avocado');
		assert.equal(organic.quantity, 1);
		assert.equal(organic.unit, 'each');
		assert.equal(organic.customized, true);

		assert.equal(
			snapshot.shopping.filter((item) => item.sourceKey === weekScope && /avocado/i.test(item.name))
				.length,
			1,
			`${label}: no duplicate week avocado row`
		);
		assert.equal(
			snapshot.shopping.filter((item) => item.sourceKey === weekScope && /spinach/i.test(item.name))
				.length,
			1,
			`${label}: no duplicate week spinach row`
		);
		assert.equal(
			snapshot.shopping.filter(
				(item) => item.sourceKey === 'recipe:pasta' && /avocado/i.test(item.name)
			).length,
			1,
			`${label}: no duplicate recipe avocado row`
		);
	};

	// 1. movePurchasesToPantry (check tomato and transfer it)
	const tomatoRow = current.shopping.find(
		(item) => item.sourceKey === weekScope && item.name === 'tomato'
	)!;
	tomatoRow.checked = true;
	current = movePurchasesToPantry(current, now, () => 'pantry-tomato');
	assertPinnedRowsIntact(current, 'movePurchasesToPantry');

	// 2. addPantryItems
	current = addPantryItems(
		current,
		[{ id: 'add-lemon', name: 'lemon', quantity: 2, unit: 'each', checked: true }],
		now,
		() => 'pantry-lemon'
	);
	assertPinnedRowsIntact(current, 'addPantryItems');

	// 3. upsertMeal (adjust planned meal servings)
	current = upsertMeal(
		current,
		{ id: 'm-salad', date: '2026-10-21', slot: 'Dinner', recipeId: 'salad', servings: 4 },
		now
	);
	assertPinnedRowsIntact(current, 'upsertMeal');

	// 4. deleteShoppingItem on checked purchase
	const cucumberRow = current.shopping.find(
		(item) => item.sourceKey === weekScope && item.name === 'cucumber'
	)!;
	cucumberRow.checked = true;
	current = {
		...current,
		shopping: deleteShoppingItem(current, cucumberRow.id, now)
	};
	assertPinnedRowsIntact(current, 'deleteShoppingItem');

	// 5. completeMeal on another meal in the same week
	current = completeMeal(current, 'm-pasta', { deductPantry: true, leftoverServings: 0 }, now);
	assertPinnedRowsIntact(current, 'completeMeal');

	// 6. Metadata-only upsertRecipe skips shopping scope recalculation entirely
	const shoppingBeforeMetadataEdit = current.shopping;
	current = upsertRecipe(
		current,
		{ ...saladRecipe, title: 'Crisp Green Salad', description: 'Updated notes', rating: 5 },
		now
	);
	assert.equal(current.shopping, shoppingBeforeMetadataEdit);
	assertPinnedRowsIntact(current, 'metadata-only upsertRecipe');

	// 7. Ingredient-changing upsertRecipe refreshes unpinned rows while preserving pinned rows
	current = upsertRecipe(
		current,
		{
			...saladRecipe,
			ingredients: [...saladRecipe.ingredients, { name: 'radish', quantity: 4, unit: 'each' }]
		},
		now
	);
	assertPinnedRowsIntact(current, 'ingredient upsertRecipe');
	assert.equal(
		current.shopping.find((item) => item.sourceKey === weekScope && item.name === 'radish')
			?.quantity,
		8
	);

	// 8. Explicit shopForScope on weekScope clears unchecked pins in weekScope while keeping recipe:pasta independent
	const remainingMeals = current.meals.filter((meal) => !meal.completedAt);
	const explicitWeek = shopForScope(
		current.shopping,
		buildShoppingList(current.recipes, current.pantry, remainingMeals, now),
		weekScope
	);
	const resetAvocado = explicitWeek.shopping.find(
		(item) => item.sourceKey === weekScope && item.name === 'avocado'
	);
	assert.ok(resetAvocado);
	assert.equal(resetAvocado.quantity, 4);
	assert.equal(resetAvocado.unit, 'each');
	assert.equal(resetAvocado.requirementKey, 'avocado::count');
	assert.equal(resetAvocado.requirementQuantity, 4);
	assert.equal('customized' in resetAvocado, false);
	assert.equal(
		explicitWeek.shopping.find((item) => item.id === recipeAvocado.id)?.name,
		'organic avocado'
	);
});

test('checked generated rows that are renamed or re-united credit their recorded requirementQuantity across refreshes', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const weekScope = 'week:2026-10-19';
	const roast = recipe({
		id: 'roast',
		servings: 2,
		ingredients: [
			{ name: 'baby potatoes', quantity: 2, unit: 'lb' },
			{ name: 'avocado', quantity: 2, unit: 'each' }
		]
	});
	const meals = [{ id: 'm1', date: '2026-10-21', slot: 'Dinner', recipeId: 'roast', servings: 2 }];
	const additions = buildShoppingList([roast], [], meals, now);
	const initial = reconcileShoppingList([], additions, weekScope);

	const potatoRow = initial.find((item) => item.name === 'baby potatoes')!;
	normalizeShoppingItem(potatoRow, { name: 'fresh baby potatoes', quantity: 2, unit: 'lb' });
	potatoRow.checked = true;

	const avocadoRow = initial.find((item) => item.name === 'avocado')!;
	normalizeShoppingItem(avocadoRow, { name: 'ripe avocados', quantity: 1, unit: 'bag' });
	avocadoRow.checked = true;

	// Background refresh never creates duplicate baby potatoes or avocado rows at original 2-serving demand
	const bgRefreshed = reconcileShoppingList([potatoRow, avocadoRow], additions, weekScope);
	assert.equal(bgRefreshed.length, 2);
	assert.deepEqual(
		bgRefreshed.map((item) => ({ name: item.name, checked: item.checked })),
		[
			{ name: 'fresh baby potatoes', checked: true },
			{ name: 'ripe avocados', checked: true }
		]
	);

	// Explicit shopForScope also respects checked renamed/re-united rows without duplicating originals
	const explicitRefreshed = shopForScope([potatoRow, avocadoRow], additions, weekScope);
	assert.equal(explicitRefreshed.uncheckedCount, 0);
	assert.equal(explicitRefreshed.shopping.length, 2);

	// Partial offset: if planned servings double to 4 lb potatoes & 4 each avocados, checked rows offset their 2 lb / 2 each requirement -> 2 lb & 2 each remaining
	const doubledAdditions = buildShoppingList([roast], [], [{ ...meals[0], servings: 4 }], now);
	const partialOffset = shopForScope([potatoRow, avocadoRow], doubledAdditions, weekScope);
	const remainingUnchecked = partialOffset.shopping.filter((item) => !item.checked);
	assert.deepEqual(
		remainingUnchecked.map((item) => ({
			name: item.name,
			quantity: item.quantity,
			unit: item.unit
		})),
		[
			{ name: 'avocado', quantity: 2, unit: 'each' },
			{ name: 'baby potatoes', quantity: 2, unit: 'lb' }
		]
	);
});

test('normalizeShoppingItem, snapshotShoppingItem, and revertShoppingItem keep six-decimal quantities and preserve origin without replacing restock floor metadata', () => {
	const item: ShoppingItem = {
		id: 'floor-saffron',
		name: 'saffron',
		quantity: 0.25,
		unit: 'tsp',
		checked: false,
		category: 'Spices',
		sourceKey: 'week:2026-10-19',
		restockQuantity: 0.5,
		restockUnit: 'tsp',
		restockSample: false
	};

	// Unedited floor-raised row (#257) is reconciled without being misclassified as customized
	const reconciledUnedited = reconcileShoppingList(
		[],
		[{ ...item, sourceKey: undefined }],
		'week:2026-10-19'
	);
	assert.equal(reconciledUnedited.length, 1);
	assert.equal(reconciledUnedited[0].restockQuantity, 0.5);
	assert.equal(reconciledUnedited[0].restockUnit, 'tsp');
	assert.equal(reconciledUnedited[0].restockSample, false);
	assert.equal(reconciledUnedited[0].category, 'Spices');
	assert.equal('customized' in reconciledUnedited[0], false);

	// Editing to a six-decimal quantity records origin provenance while preserving restock floor metadata intact
	const target = reconciledUnedited[0];
	const expectedKey = target.requirementKey;
	const expectedQuantity = target.requirementQuantity;
	normalizeShoppingItem(target, { name: 'spanish saffron', quantity: 0.000125, unit: 'g' });
	assert.equal(target.name, 'spanish saffron');
	assert.equal(target.quantity, 0.000125);
	assert.equal(target.unit, 'g');
	assert.equal(target.category, 'Spices');
	assert.equal(target.restockQuantity, 0.5);
	assert.equal(target.restockUnit, 'tsp');
	assert.equal(target.restockSample, false);
	assert.equal(target.requirementKey, expectedKey);
	assert.equal(target.requirementQuantity, expectedQuantity);
	assert.equal(target.customized, true);

	// Snapshot + revert restores pre-edit customized values and preserves restock floor metadata
	const snapshot = snapshotShoppingItem(target);
	normalizeShoppingItem(target, { name: 'saffron threads', quantity: 88, unit: 'crate' });
	revertShoppingItem(target, snapshot);
	assert.equal(target.name, 'spanish saffron');
	assert.equal(target.quantity, 0.000125);
	assert.equal(target.unit, 'g');
	assert.equal(target.category, 'Spices');
	assert.equal(target.restockQuantity, 0.5);
	assert.equal(target.restockUnit, 'tsp');
	assert.equal(target.restockSample, false);
	assert.equal(target.requirementKey, expectedKey);
	assert.equal(target.requirementQuantity, expectedQuantity);
	assert.equal(target.customized, true);
});

test('empty-week regression: automatic refresh keeps customized edits and checked purchases while explicit regeneration resets unchecked pins', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const weekStart = '2026-10-19';
	const weekScope = `week:${weekStart}`;
	const tacos = recipe({
		id: 'tacos',
		title: 'Street Tacos',
		servings: 2,
		ingredients: [
			{ name: 'avocado', quantity: 2, unit: 'each' },
			{ name: 'lime', quantity: 3, unit: 'each' },
			{ name: 'cilantro', quantity: 1, unit: 'bunch' }
		]
	});
	const plannedMeals = [
		{ id: 'm-tacos', date: '2026-10-21', slot: 'Dinner', recipeId: 'tacos', servings: 2 }
	];
	let current = shopMealPlanScope(
		state({
			recipes: [tacos],
			meals: plannedMeals,
			shopping: []
		}),
		weekScope,
		now
	).state;

	// Customize avocado (unchecked pin), check cilantro (purchased), and leave lime unedited unchecked
	const avo = current.shopping.find((entry) => entry.name === 'avocado')!;
	normalizeShoppingItem(avo, { name: 'organic avocados', quantity: 1, unit: 'bag' });
	const cilantro = current.shopping.find((entry) => entry.name === 'cilantro')!;
	cilantro.checked = true;

	// Automatic refresh when the week's last planned meal is deleted (0 remaining planned meals):
	// clears unedited lime, keeps customized unchecked avocados and checked cilantro
	const afterDeleteMeal = deleteMeal(current, 'm-tacos', now);
	assert.equal(afterDeleteMeal.meals.length, 0);
	assert.deepEqual(
		afterDeleteMeal.shopping.map((entry) => ({
			name: entry.name,
			checked: entry.checked,
			customized: entry.customized
		})),
		[
			{ name: 'organic avocados', checked: false, customized: true },
			{ name: 'cilantro', checked: true, customized: undefined }
		]
	);

	// Automatic refresh when the week's last planned meal is completed also keeps edits and checked purchases
	const afterCompleteMeal = completeMeal(
		current,
		'm-tacos',
		{ deductPantry: false, leftoverServings: 0 },
		now
	);
	assert.deepEqual(
		afterCompleteMeal.shopping.map((entry) => ({
			name: entry.name,
			checked: entry.checked,
			customized: entry.customized
		})),
		[
			{ name: 'organic avocados', checked: false, customized: true },
			{ name: 'cilantro', checked: true, customized: undefined }
		]
	);

	// Explicit regeneration via refreshMealPlanScope(..., { resetEdits: true }), refreshMealPlanScopes(..., { resetEdits: true }),
	// and shopForScope([], weekScope) resets unchecked pins even when the week has no remaining planned meals,
	// while keeping checked cilantro
	const resetViaRefreshWeek = refreshMealPlanScope(afterDeleteMeal, weekScope, now, {
		resetEdits: true
	});
	assert.deepEqual(
		resetViaRefreshWeek.shopping.map((entry) => ({ name: entry.name, checked: entry.checked })),
		[{ name: 'cilantro', checked: true }]
	);

	const resetViaRefreshWeeks = refreshMealPlanScopes(afterCompleteMeal, [weekScope], now, {
		resetEdits: true
	});
	assert.deepEqual(
		resetViaRefreshWeeks.shopping.map((entry) => ({ name: entry.name, checked: entry.checked })),
		[{ name: 'cilantro', checked: true }]
	);

	const resetViaShopForScope = shopForScope(afterDeleteMeal.shopping, [], weekScope);
	assert.equal(resetViaShopForScope.uncheckedCount, 0);
	assert.deepEqual(
		resetViaShopForScope.shopping.map((entry) => ({ name: entry.name, checked: entry.checked })),
		[{ name: 'cilantro', checked: true }]
	);

	// Custom range:* scopes also preserve customized edits and checked purchases on automatic empty-range refresh,
	// while refreshMealPlanScope(..., { resetEdits: true }) and refreshMealPlanScopes(..., { resetEdits: true }) reset unchecked pins
	const rangeScope = 'range:2026-10-20..2026-10-24';
	const initialRange = refreshMealPlanScope(
		state({ recipes: [tacos], meals: plannedMeals, shopping: [] }),
		rangeScope,
		now
	);
	const rangeAvo = initialRange.shopping.find((entry) => entry.name === 'avocado')!;
	normalizeShoppingItem(rangeAvo, { name: 'hass avocados', quantity: 4, unit: 'each' });
	const rangeCilantro = initialRange.shopping.find((entry) => entry.name === 'cilantro')!;
	rangeCilantro.checked = true;
	const afterEmptyRangeDelete = deleteMeal(initialRange, 'm-tacos', now);
	assert.deepEqual(
		afterEmptyRangeDelete.shopping
			.filter((entry) => entry.sourceKey === rangeScope)
			.map((entry) => ({
				name: entry.name,
				checked: entry.checked,
				customized: entry.customized
			})),
		[
			{ name: 'hass avocados', checked: false, customized: true },
			{ name: 'cilantro', checked: true, customized: undefined }
		]
	);
	const resetRange = refreshMealPlanScope(afterEmptyRangeDelete, rangeScope, now, {
		resetEdits: true
	});
	assert.deepEqual(
		resetRange.shopping
			.filter((entry) => entry.sourceKey === rangeScope)
			.map((entry) => ({ name: entry.name, checked: entry.checked })),
		[{ name: 'cilantro', checked: true }]
	);
});

test('+page.svelte shares one scan status banner across page and pantry modal contexts', () => {
	const { renderShoppingHtml } = createShoppingPageHarness();
	for (const view of ['discover', 'pantry', 'shopping'] as const) {
		const rendered = renderShoppingHtml((api) => {
			api.page = view;
			api.modal = '';
			api.scanBusy = true;
		});
		assert.equal((rendered.html.match(/class="scan-status\b[^\"]*"/g) ?? []).length, 1);
		assert.match(rendered.html, /Scanning photo for ingredients…/);
	}
	const modal = renderShoppingHtml((api) => {
		api.page = 'pantry';
		api.modal = 'pantry';
		api.scanBusy = true;
	});
	assert.equal((modal.html.match(/class="scan-status\b[^\"]*"/g) ?? []).length, 1);
	assert.match(modal.html, /Scanning photo for ingredients…/);
});

test('+page.svelte pantry and shopping mutations share undo snapshots and reject stale undo', async () => {
	const { createReactiveShopping } = createShoppingPageHarness();
	const harness = createReactiveShopping();
	try {
		const { api } = harness;
		api.kitchen = state({
			pantry: [
				{
					id: 'dep-oats',
					name: 'Rolled oats',
					quantity: 0,
					restockQuantity: 3,
					unit: 'cups',
					category: 'Grains'
				}
			],
			shopping: []
		});
		await api.restockPantryItems();
		assert.equal(api.toast, '1 depleted item added to your shopping list.');
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.kitchen.shopping.length, 1);
		api.shoppingFilter = 'unpurchased';
		const undoRestock = api.toastUndo;
		assert.ok(undoRestock);
		undoRestock();
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.shoppingFilter, 'all');

		await api.restockPantryItems(['dep-oats']);
		const staleRestockUndo = api.toastUndo;
		assert.ok(staleRestockUndo);
		api.kitchen.shopping[0] = { ...api.kitchen.shopping[0]!, checked: true };
		staleRestockUndo();
		assert.equal(api.toast, 'Your kitchen changed again. Review the current items before editing.');

		api.movePurchasedToPantry();
		const staleMoveUndo = api.toastUndo;
		assert.ok(staleMoveUndo);
		api.kitchen.pantry[0] = { ...api.kitchen.pantry[0]!, quantity: 6 };
		staleMoveUndo();
		assert.equal(
			api.toast,
			'Your kitchen changed again. Review the current values before editing.'
		);

		api.pantryInput = '1 bunch cilantro';
		await api.addIngredients();
		const staleAddUndo = api.toastUndo;
		assert.ok(staleAddUndo);
		api.kitchen.pantry[0] = { ...api.kitchen.pantry[0]!, quantity: 9 };
		staleAddUndo();
		assert.equal(
			api.toast,
			'Your pantry changed again. Review the current quantities before editing.'
		);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('+page.svelte addIngredients blocks invalid staged scan rows, falls back when removed, and reopens or surfaces banner on undo', async () => {
	const { createReactiveShopping, renderShoppingHtml } = createShoppingPageHarness();
	const harness = createReactiveShopping();
	try {
		const { api } = harness;
		api.kitchen = state({ pantry: [], shopping: [] });
		api.modal = 'pantry';
		await svelte.tick();
		api.pantryInput = '';
		api.stagedScanItems = [
			{ id: 'scan-ok', name: 'Eggs', quantity: 6, unit: 'each', category: 'Dairy', expires: '' },
			{ id: 'scan-bad', name: 'Milk', quantity: 0, unit: 'L', category: 'Dairy', expires: '' }
		];

		// Mixed valid and invalid staged rows: block submission without dropping rows
		await api.addIngredients();
		assert.equal(api.formSubmitted, true);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.stagedScanItems.length, 2);
		assert.equal(api.pantryFieldError, '');
		assert.deepEqual(api.stagedScanErrors.get('scan-ok'), { name: '', quantity: '' });
		assert.match(api.stagedScanErrors.get('scan-bad')?.quantity ?? '', /0\.000001 to 1,000,000/);

		// All-invalid staged rows with empty manual input: keep pantryFieldError empty
		api.stagedScanItems = [
			{
				id: 'scan-only-bad',
				name: '   ',
				quantity: -3,
				unit: 'each',
				category: 'Pantry',
				expires: ''
			}
		];
		await api.addIngredients();
		assert.equal(api.formSubmitted, true);
		assert.equal(api.pantryFieldError, '');
		assert.match(api.stagedScanErrors.get('scan-only-bad')?.name ?? '', /ingredient name/i);
		assert.match(
			api.stagedScanErrors.get('scan-only-bad')?.quantity ?? '',
			/0\.000001 to 1,000,000/
		);

		// Removing the last invalid staged row clears staged errors and falls back to manual validation
		api.removeStagedScanItem('scan-only-bad');
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.stagedScanErrors.size, 0);
		assert.match(api.pantryFieldError, /at least one ingredient/i);

		// Invalid per-row best-before date blocks submission with an inline expiry error
		api.stagedScanItems = [
			{
				id: 'scan-bad-expiry',
				name: 'Yogurt',
				quantity: 1,
				unit: 'tub',
				category: 'Dairy',
				expires: '2026-02-30'
			}
		];
		await api.addIngredients();
		assert.equal(api.formSubmitted, true);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(
			api.stagedScanExpiryErrors.get('scan-bad-expiry'),
			'Enter a valid best-before date.'
		);

		// Stale invalid hidden batch expiry does not block a scan-only submit when manual input is empty
		api.pantryInput = '';
		api.pantryExpires = '2026-02-30';
		api.stagedScanItems = [
			{
				id: 'scan-valid-1',
				name: 'Spinach',
				quantity: 200,
				unit: 'g',
				category: 'Produce',
				expires: ''
			}
		];
		assert.equal(api.pantryExpiresError, '');
		await api.addIngredients();
		assert.equal(api.modal, '');
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.kitchen.pantry.length, 1);
		const undoReopen = api.toastUndo;
		assert.ok(undoReopen);
		undoReopen();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.stagedScanItems.length, 1);
		assert.equal(api.stagedScanItems[0]?.name, 'Spinach');
		assert.equal(api.modal, 'pantry');
		assert.equal(api.scanReviewReady, false);

		// When another overlay prevents opening the modal, undo sets scanReviewOwner so the banner surfaces
		await api.addIngredients();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.pantry.length, 1);
		api.butlerOpen = true;
		const undoWithOverlay = api.toastUndo;
		assert.ok(undoWithOverlay);
		undoWithOverlay();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.stagedScanItems.length, 1);
		assert.equal(api.modal, '');
		assert.equal(api.scanReviewReady, true);

		const bannerRendered = renderShoppingHtml((renderApi) => {
			renderApi.page = 'pantry';
			renderApi.modal = '';
			renderApi.stagedScanItems = [
				{
					id: 'scan-valid-1',
					name: 'Spinach',
					quantity: 200,
					unit: 'g',
					category: 'Produce',
					expires: ''
				}
			];
			renderApi.scanReviewOwner = 'guest:';
		});
		assert.match(bannerRendered.html, /Scanned ingredients are ready to review\./);

		// Switching household/user before clicking undo ignores the stale callback
		api.butlerOpen = false;
		api.scanReviewOwner = '';
		api.modal = 'pantry';
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 1);
		const staleOwnerUndo = api.toastUndo;
		assert.ok(staleOwnerUndo);
		api.user = {
			id: 'u-other',
			name: 'Other Chef',
			email: 'other@example.com',
			householdId: 'h-other',
			householdName: 'Other Kitchen'
		};
		staleOwnerUndo();
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.modal, '');
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('shopForScope and shopMealPlanScope supersede intersecting meal-plan scopes, carry checked purchases and restockQuantity floors forward, canonicalize Monday-Sunday spans, and preserve recipe:* and manual rows', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const pasta = recipe({
		id: 'fri-garlic-pasta',
		title: 'Friday Garlic Pasta',
		servings: 2,
		ingredients: [
			{ name: 'garlic', quantity: 4, unit: 'clove' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' }
		]
	});

	assert.equal(
		mealPlanScopesIntersect(
			{ startDate: '2026-12-07', endDate: '2026-12-13' },
			{ startDate: '2026-12-08', endDate: '2026-12-14' }
		),
		true
	);
	assert.equal(
		mealPlanScopesIntersect(
			{ startDate: '2026-12-07', endDate: '2026-12-09' },
			{ startDate: '2026-12-10', endDate: '2026-12-13' }
		),
		false
	);

	// Canonical Monday-Sunday 7-day range maps to week:<monday>, while parseMealPlanScope preserves legacy range:* keys for reconciliation/superseding
	assert.equal(formatRangeScopeKey('2026-12-07', '2026-12-13'), 'week:2026-12-07');
	assert.equal(formatRangeScopeKey('2026-12-08', '2026-12-14'), 'range:2026-12-08..2026-12-14');
	assert.equal(
		parseMealPlanScope('range:2026-12-07..2026-12-13')?.sourceKey,
		'range:2026-12-07..2026-12-13'
	);

	const initial = state({
		recipes: [pasta],
		pantry: [],
		meals: [{ id: 'm-fri', date: '2026-12-11', slot: 'Dinner', recipeId: pasta.id, servings: 2 }],
		dismissedShopping: {
			'week:2026-12-07': { 'garlic::count': true }
		},
		shopping: [
			// Unchecked deficit on Monday week scope -> should be removed when superseded
			shopping('old-week-unchecked', 'garlic', 4, 'clove', false, 'week:2026-12-07'),
			// Checked purchase on superseded scope -> carried forward and deducted from new deficit (2 tbsp demand - 1 tbsp checked = 1 tbsp)
			shopping('old-week-checked-oil', 'olive oil', 1, 'tbsp', true, 'week:2026-12-07'),
			// Covered restock floor (6 cloves > 4 cloves recipe demand) on superseded range -> carried onto new deficit row
			{
				...shopping(
					'old-range-garlic-floor',
					'garlic',
					6,
					'clove',
					false,
					'range:2026-12-07..2026-12-12'
				),
				restockQuantity: 6,
				restockUnit: 'clove'
			},
			// Uncovered restock floor (milk not in Friday meal) on superseded range -> preserved as unscoped restock row
			{
				...shopping('old-range-milk-floor', 'milk', 1, 'l', false, 'range:2026-12-07..2026-12-12'),
				restockQuantity: 1,
				restockUnit: 'l'
			},
			// Disjoint non-overlapping meal-plan scope -> untouched
			shopping('disjoint-range-onion', 'onion', 2, 'each', false, 'range:2026-12-15..2026-12-17'),
			// Standalone recipe:<id> and manual rows -> completely independent
			shopping('recipe-garlic', 'garlic', 2, 'clove', false, `recipe:${pasta.id}`),
			shopping('manual-salt', 'kosher salt', 1, 'box', false)
		]
	});

	const shopped = shopMealPlanScope(initial, 'range:2026-12-08..2026-12-14', now);
	assert.equal(shopped.sourceKey, 'range:2026-12-08..2026-12-14');
	assert.deepEqual(
		new Set(shopped.supersededScopes),
		new Set(['week:2026-12-07', 'range:2026-12-07..2026-12-12'])
	);
	assert.equal(shopped.state.dismissedShopping, undefined);

	// Superseded scopes have no leftover rows
	assert.equal(
		shopped.state.shopping.some(
			(item) =>
				item.sourceKey === 'week:2026-12-07' || item.sourceKey === 'range:2026-12-07..2026-12-12'
		),
		false
	);

	// Target scope carries 6-clove restock floor on garlic and deducts carried 1-tbsp checked oil purchase
	const garlicRow = shopped.state.shopping.find(
		(item) =>
			item.sourceKey === 'range:2026-12-08..2026-12-14' && item.name === 'garlic' && !item.checked
	);
	assert.equal(garlicRow?.quantity, 6);
	assert.equal(garlicRow?.restockQuantity, 6);

	const oilDeficit = shopped.state.shopping.find(
		(item) =>
			item.sourceKey === 'range:2026-12-08..2026-12-14' &&
			item.name === 'olive oil' &&
			!item.checked
	);
	const oilChecked = shopped.state.shopping.find(
		(item) =>
			item.sourceKey === 'range:2026-12-08..2026-12-14' && item.name === 'olive oil' && item.checked
	);
	assert.equal(oilDeficit?.quantity, 1);
	assert.equal(oilChecked?.quantity, 1);

	// Uncovered milk restock floor demoted cleanly to unscoped
	const milkFallback = shopped.state.shopping.find((item) => item.name === 'milk');
	assert.equal(milkFallback?.sourceKey, undefined);
	assert.equal(milkFallback?.quantity, 1);
	assert.equal(milkFallback?.restockQuantity, undefined);

	// Non-active meal-plan rows are retired while standalone recipe:<id> and manual rows remain independent
	assert.equal(
		shopped.state.shopping.some((item) => item.id === 'disjoint-range-onion'),
		false
	);
	assert.equal(shopped.state.shopping.find((item) => item.id === 'recipe-garlic')?.quantity, 2);
	assert.equal(shopped.state.shopping.find((item) => item.id === 'manual-salt')?.quantity, 1);
	assert.ok(validateAppState(shopped.state));
});

test('disjoint ranges share pantry broth once chronologically, meal-plan retirements pool one budget without touching recipe:<id> rows, and prior-month checked ranges do not block weekly sync', () => {
	const now = new Date('2026-12-07T12:00:00Z');
	const soup = recipe({
		id: 'winter-soup',
		title: 'Winter Soup',
		servings: 2,
		ingredients: [
			{ name: 'broth', quantity: 2, unit: 'cup' },
			{ name: 'garlic', quantity: 4, unit: 'clove' }
		]
	});

	// 1. Refreshing two disjoint ranges with 4 cups soup demand and 2 cups broth emits one 2-cup deficit instead of 0 rows
	const splitBase = state({
		recipes: [soup],
		pantry: [pantry('broth', 2, 'cup', '2026-12-20')],
		meals: [
			{ id: 'm-tue', date: '2026-12-08', slot: 'Dinner', recipeId: soup.id, servings: 2 },
			{ id: 'm-fri', date: '2026-12-11', slot: 'Dinner', recipeId: soup.id, servings: 2 }
		],
		shopping: []
	});
	const splitRefreshed = refreshMealPlanScopes(
		splitBase,
		['range:2026-12-07..2026-12-09', 'range:2026-12-10..2026-12-13'],
		now
	);
	const brothRows = splitRefreshed.shopping.filter(
		(item) => item.name === 'broth' && !item.checked
	);
	assert.equal(brothRows.length, 1);
	assert.equal(brothRows[0].quantity, 2);
	assert.equal(brothRows[0].sourceKey, 'range:2026-12-10..2026-12-13');
	assert.equal(splitRefreshed.pantry[0].quantity, 2);

	// 2. Adding 4 cloves retires up to 4 cloves of meal-plan purchases (pooled across week:* and range:*) while recipe:<id> keeps its own independent budget
	const shoppingWithDuplicateMealPlanPurchases: ShoppingItem[] = [
		shopping('wk-garlic-checked', 'garlic', 4, 'clove', true, 'week:2026-12-07'),
		shopping('rng-garlic-checked', 'garlic', 4, 'clove', true, 'range:2026-12-10..2026-12-13'),
		shopping('rec-garlic-checked', 'garlic', 4, 'clove', true, `recipe:${soup.id}`)
	];
	const afterRetireOnAdd = retireCheckedShoppingItems(
		shoppingWithDuplicateMealPlanPurchases,
		[{ name: 'garlic', quantity: 4, unit: 'clove' }],
		now
	);
	const remainingMealPlanGarlic = afterRetireOnAdd
		.filter((item) => Boolean(parseMealPlanScope(item.sourceKey)) && item.name === 'garlic')
		.reduce((sum, item) => sum + item.quantity, 0);
	assert.equal(remainingMealPlanGarlic, 4);

	// 3. Cooking one 4-clove meal retires up to 4 cloves across covering meal-plan scopes without touching recipe:<id> rows
	const beforeCook = state({
		recipes: [soup],
		pantry: [],
		meals: [{ id: 'm-fri', date: '2026-12-11', slot: 'Dinner', recipeId: soup.id, servings: 2 }],
		shopping: [
			shopping('wk-garlic-checked', 'garlic', 3, 'clove', true, 'week:2026-12-07'),
			shopping('rng-garlic-checked', 'garlic', 3, 'clove', true, 'range:2026-12-10..2026-12-13'),
			shopping('rec-garlic-checked', 'garlic', 4, 'clove', true, `recipe:${soup.id}`)
		]
	});
	const afterCook = completeMeal(
		beforeCook,
		'm-fri',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	const survivingMealPlanChecked = afterCook.shopping
		.filter(
			(item) =>
				Boolean(parseMealPlanScope(item.sourceKey)) && item.checked && item.name === 'garlic'
		)
		.reduce((sum, item) => sum + item.quantity, 0);
	assert.equal(survivingMealPlanChecked, 2); // 6 total meal-plan checked cloves - 4 cooked cloves = 2 remaining
	assert.equal(
		afterCook.shopping.find((item) => item.id === 'rec-garlic-checked' && item.checked)?.quantity,
		4
	);

	// 4. Retaining a checked range:* row from a prior month no longer blocks upsertMeal from populating week:<monday>
	const withPriorMonthRange = state({
		recipes: [soup],
		pantry: [pantry('broth', 2, 'cup')],
		meals: [],
		shopping: [
			shopping(
				'prior-month-checked',
				'olive oil',
				1,
				'bottle',
				true,
				'range:2026-11-02..2026-11-06'
			)
		]
	});
	const afterScheduleFuture = upsertMeal(
		withPriorMonthRange,
		{ id: 'm-dec-fri', date: '2026-12-11', slot: 'Dinner', recipeId: soup.id, servings: 2 },
		now
	);
	assert.equal(
		afterScheduleFuture.shopping.find(
			(item) => item.sourceKey === 'week:2026-12-07' && item.name === 'garlic' && !item.checked
		)?.quantity,
		4
	);
	assert.equal(
		afterScheduleFuture.shopping.some((item) => item.id === 'prior-month-checked' && item.checked),
		true
	);

	// Whereas a past range:* with an uncompleted meal inside it STILL counts as active and suppresses unrelated week:* synthesis
	const withPastUncompletedMeal = state({
		recipes: [soup],
		pantry: [],
		meals: [
			{
				id: 'm-nov-uncompleted',
				date: '2026-11-04',
				slot: 'Dinner',
				recipeId: soup.id,
				servings: 2
			}
		],
		shopping: [
			shopping('nov-checked', 'olive oil', 1, 'bottle', true, 'range:2026-11-02..2026-11-06')
		]
	});
	assert.deepEqual(
		activeMealPlanScopes(withPastUncompletedMeal.shopping, {
			meals: withPastUncompletedMeal.meals,
			now
		}),
		['range:2026-11-02..2026-11-06']
	);
});

test('meal note workflows schedule, edit, restore deleted notes, skip shopping scopes, and reject cook completion', () => {
	const now = new Date('2026-12-06T12:00:00Z');
	const soup = recipe({
		id: 'soup-1',
		title: 'Tomato Soup',
		servings: 2,
		ingredients: [{ name: 'crushed tomatoes', quantity: 1, unit: 'can' }]
	});
	const base = state({ recipes: [soup], meals: [], shopping: [] });

	// Rejects empty/overlong notes and past dates
	assert.equal(
		workflowsMod.schedulePlannedMeal(base, { date: '2026-12-06', slot: 'Dinner', note: '   ' }, now)
			.status,
		'invalid-note'
	);
	assert.equal(
		workflowsMod.schedulePlannedMeal(
			base,
			{ date: '2026-12-06', slot: 'Dinner', note: 'a'.repeat(201) },
			now
		).status,
		'invalid-note'
	);

	// Schedules trimmed note without recipeId, servings, or shopping additions
	const scheduled = workflowsMod.schedulePlannedMeal(
		base,
		{ date: '2026-12-06', slot: 'Dinner', note: '  Thai takeout  ' },
		now
	);
	assert.equal(scheduled.status, 'scheduled');
	if (scheduled.status !== 'scheduled') throw new Error('expected scheduled note');
	assert.equal('recipeId' in scheduled.meal, false);
	assert.equal('servings' in scheduled.meal, false);
	assert.equal(scheduled.meal.note, 'Thai takeout');
	assert.equal(scheduled.state.shopping.length, 0);

	// Refreshing range/week shopping with only notes adds zero items
	const refreshed = refreshMealPlanScope(scheduled.state, 'range:2026-12-06..2026-12-12', now);
	assert.equal(refreshed.shopping.length, 0);

	// Editing note reschedules slot/date and updates text cleanly
	const updated = workflowsMod.savePlannedMealChanges(
		scheduled.state,
		{
			mealId: scheduled.meal.id,
			date: '2026-12-07',
			slot: 'Lunch',
			note: 'Dinner at Sam’s'
		},
		now
	);
	assert.equal(updated.status, 'updated');
	if (updated.status !== 'updated') throw new Error('expected updated note');
	assert.deepEqual(updated.state.meals[0], {
		id: scheduled.meal.id,
		date: '2026-12-07',
		slot: 'Lunch',
		note: 'Dinner at Sam’s'
	});

	// Deleting and restoring a note meal works without requiring a recipeId
	const deleted = workflowsMod.deleteMeal(updated.state, scheduled.meal.id, now);
	assert.equal(deleted.meals.length, 0);
	const restored = workflowsMod.restoreDeletedMeal(deleted, updated.state.meals[0]!, now);
	assert.equal(restored.meals.length, 1);
	assert.equal(restored.meals[0]?.note, 'Dinner at Sam’s');

	// Note-only meals cannot be marked cooked or reopened
	assert.equal(
		workflowsMod.completeMeal(restored, scheduled.meal.id, {
			deductPantry: false,
			leftoverServings: 0
		}),
		restored
	);
	assert.equal(
		workflowsMod.cookPlannedMeal(restored, {
			mealId: scheduled.meal.id,
			deductPantry: false,
			leftoverServings: 0
		}).status,
		'missing'
	);
	assert.equal(
		workflowsMod.canReopenMeal({ ...restored.meals[0]!, completedAt: '2026-12-07T18:00:00Z' }),
		false
	);
});

test('shopForScope keeps one meal-plan window while carrying forward checked purchases and restock floors', () => {
	const now = new Date('2026-12-09T12:00:00.000Z');
	const pasta = recipe({
		id: 'pasta',
		title: 'Lemon Pasta',
		servings: 2,
		ingredients: [
			{ name: 'milk', quantity: 2, unit: 'l' },
			{ name: 'garlic', quantity: 3, unit: 'clove' }
		]
	});
	const existing: ShoppingItem[] = [
		// Overlapping week scope (2026-12-07..2026-12-13): has checked milk, unchecked garlic, and floored olive oil + butter
		shopping('week-checked-milk', 'milk', 1, 'l', true, 'week:2026-12-07'),
		shopping('week-unchecked-garlic', 'garlic', 5, 'clove', false, 'week:2026-12-07'),
		{
			...shopping('week-floor-butter', 'butter', 2, 'tbsp', false, 'week:2026-12-07'),
			restockQuantity: 4,
			restockUnit: 'tbsp'
		},
		{
			...shopping(
				'generated-old-salt',
				'kosher salt',
				1,
				'box',
				false,
				'range:2026-12-08..2026-12-10'
			),
			restockQuantity: 1,
			restockUnit: 'box'
		},
		// Other meal-plan windows, past checked history, recipe & manual rows remain independent
		shopping('future-week-onion', 'onion', 2, 'each', false, 'week:2026-12-14'),
		shopping('past-range-checked', 'flour', 1, 'bag', true, 'range:2026-11-20..2026-11-24'),
		shopping('recipe-milk', 'milk', 2, 'l', false, 'recipe:pasta'),
		shopping('manual-napkins', 'napkins', 1, 'pack', false)
	];

	const targetScope = 'range:2026-12-09..2026-12-13';
	const additions = [
		...buildShoppingList(
			[pasta],
			[],
			[{ id: 'fri-pasta', date: '2026-12-11', slot: 'Dinner', recipeId: 'pasta', servings: 2 }],
			now
		),
		shopping('add-butter', 'butter', 1, 'tbsp', false)
	];
	const { shopping: next, uncheckedCount } = shopForScope(existing, additions, targetScope);

	// Zero leftover rows under replaced overlapping week:2026-12-07 or range:2026-12-08..2026-12-10
	assert.equal(
		next.some(
			(item) =>
				item.sourceKey === 'week:2026-12-07' || item.sourceKey === 'range:2026-12-08..2026-12-10'
		),
		false
	);
	// Checked purchase carried forward onto targetScope and deducted from 2 L demand -> 1 L unchecked milk
	const carriedCheckedMilk = next.find((item) => item.id === 'week-checked-milk');
	assert.equal(carriedCheckedMilk?.checked, true);
	assert.equal(carriedCheckedMilk?.sourceKey, targetScope);
	assert.equal(
		next.find((item) => item.sourceKey === targetScope && item.name === 'milk' && !item.checked)
			?.quantity,
		1
	);
	assert.equal(
		next.find((item) => item.sourceKey === targetScope && item.name === 'garlic' && !item.checked)
			?.quantity,
		3
	);
	// Carried-forward restock floor enforced on demanded butter (4 tbsp > 1 tbsp) and emitted unscoped for undemanded salt
	const butterRow = next.find(
		(item) => item.sourceKey === targetScope && item.name === 'butter' && !item.checked
	);
	assert.equal(butterRow?.quantity, 4);
	assert.equal(butterRow?.restockQuantity, 4);
	const fallbackSalt = next.find((item) => !item.sourceKey && item.name === 'kosher salt');
	assert.equal(fallbackSalt?.quantity, 1);
	assert.equal(uncheckedCount, 3);

	// The future unchecked meal-plan window is retired; checked history, recipe, and manual rows remain.
	assert.equal(
		next.some((item) => item.id === 'future-week-onion'),
		false
	);
	assert.equal(
		next.find((item) => item.id === 'past-range-checked')?.sourceKey,
		'range:2026-11-20..2026-11-24'
	);
	assert.equal(next.find((item) => item.id === 'recipe-milk')?.quantity, 2);
	assert.equal(next.find((item) => item.id === 'manual-napkins')?.quantity, 1);

	// clearOverlappingMealScopeDismissals clears overlapping tombstones while preserving disjoint scopes
	const clearedDismissed = clearOverlappingMealScopeDismissals(
		{
			'week:2026-12-07': { 'garlic::count': true },
			'range:2026-12-08..2026-12-10': { 'milk::volume': true },
			'week:2026-12-14': { 'onion::count': true },
			'recipe:pasta': { 'milk::volume': true }
		},
		targetScope
	);
	assert.deepEqual(clearedDismissed, {
		'week:2026-12-14': { 'onion::count': true },
		'recipe:pasta': { 'milk::volume': true }
	});
});

test('affectedMealPlanScopes and upsertMeal auto-create week:<monday> for uncovered non-overlapping weeks while skipping overlapping range weeks', () => {
	const now = new Date('2026-12-05T12:00:00.000Z');
	const curry = recipe({
		id: 'curry',
		servings: 2,
		ingredients: [{ name: 'chickpeas', quantity: 2, unit: 'can' }]
	});
	// Active weekend range for current week: Sat 2026-12-05..Sun 2026-12-06 (inside week:2026-11-30)
	let current = shopMealPlanScope(
		state({
			recipes: [curry],
			pantry: [],
			meals: [
				{ id: 'sat-curry', date: '2026-12-05', slot: 'Dinner', recipeId: 'curry', servings: 2 }
			],
			shopping: []
		}),
		'range:2026-12-05..2026-12-06',
		now
	).state;

	// Uncovered Tuesday 2026-12-01 in the same week overlaps range:2026-12-05..2026-12-06 -> not synthesized
	assert.deepEqual(affectedMealPlanScopes(current.shopping, ['2026-12-01']), []);
	// Uncovered Tuesday 2026-12-08 in next week does NOT overlap range:2026-12-05..2026-12-06 -> synthesizes week:2026-12-07
	assert.deepEqual(affectedMealPlanScopes(current.shopping, ['2026-12-08']), ['week:2026-12-07']);

	current = upsertMeal(
		current,
		{ id: 'next-tue', date: '2026-12-08', slot: 'Dinner', recipeId: 'curry', servings: 4 },
		now
	);
	assert.equal(
		current.shopping.find(
			(item) => item.sourceKey === 'range:2026-12-05..2026-12-06' && !item.checked
		)?.quantity,
		2
	);
	assert.equal(
		current.shopping.find((item) => item.sourceKey === 'week:2026-12-07' && !item.checked)
			?.quantity,
		4
	);
});

test('movePurchasesToPantry, completeMeal, completeRecipe, and normalizeShoppingItem reconcile active recipe scopes, skip checked-only history, and parse culinary fractions', () => {
	const now = new Date('2026-12-06T12:00:00.000Z');
	const soup = recipe({
		id: 'soup',
		title: 'Tomato Soup',
		servings: 2,
		ingredients: [
			{ name: 'tomato', quantity: 2, unit: 'can' },
			{ name: 'onion', quantity: 1, unit: 'each' }
		]
	});
	const archived = recipe({
		id: 'archived',
		title: 'Archived Chili',
		servings: 2,
		ingredients: [{ name: 'tomato', quantity: 3, unit: 'can' }]
	});

	// 1. movePurchasesToPantry refreshes active recipe:soup while skipping checked-only historical recipe:archived
	const afterTransfer = movePurchasesToPantry(
		state({
			recipes: [soup, archived],
			pantry: [],
			meals: [{ id: 'm1', date: '2026-12-06', slot: 'Dinner', recipeId: 'soup', servings: 2 }],
			shopping: [
				shopping('buy-tomato', 'tomato', 2, 'can', true, 'week:2026-11-30'),
				shopping('week-onion', 'onion', 1, 'each', false, 'week:2026-11-30'),
				shopping('rec-tomato', 'tomato', 2, 'can', false, 'recipe:soup'),
				shopping('rec-onion', 'onion', 1, 'each', false, 'recipe:soup'),
				shopping('hist-archived', 'beans', 1, 'can', true, 'recipe:archived')
			]
		}),
		now,
		() => 'p-tom'
	);
	assert.equal(afterTransfer.pantry.find((item) => item.name === 'tomato')?.quantity, 2);
	assert.deepEqual(
		afterTransfer.shopping
			.filter((item) => item.sourceKey === 'recipe:soup')
			.map((item) => ({ name: item.name, quantity: item.quantity })),
		[{ name: 'onion', quantity: 1 }]
	);
	assert.equal(
		afterTransfer.shopping.some((item) => item.sourceKey === 'recipe:archived'),
		false
	);

	// 2. completeMeal with deductPantry refreshes active recipe:soup when pantry stock drops, skipping checked-only recipe:archived
	const withArchivedHistory: AppState = {
		...afterTransfer,
		shopping: [
			...afterTransfer.shopping,
			shopping('hist-archived-keep', 'beans', 1, 'can', true, 'recipe:archived'),
			shopping('hist-week-keep', 'rice', 1, 'bag', true, 'week:2026-10-05'),
			shopping('hist-range-keep', 'pasta', 1, 'box', true, 'range:2026-10-12..2026-10-15')
		]
	};
	const afterCook = completeMeal(
		withArchivedHistory,
		'm1',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(afterCook.pantry.find((item) => item.name === 'tomato')?.quantity, 0);
	assert.equal(
		afterCook.shopping.find(
			(item) => item.sourceKey === 'recipe:soup' && item.name === 'tomato' && !item.checked
		)?.quantity,
		2
	);
	assert.deepEqual(
		afterCook.shopping
			.filter((item) => item.sourceKey === 'recipe:archived')
			.map((item) => item.id),
		['hist-archived-keep']
	);
	assert.equal(
		afterCook.shopping.some((item) => item.id === 'hist-week-keep'),
		true
	);
	assert.equal(
		afterCook.shopping.some((item) => item.id === 'hist-range-keep'),
		true
	);

	// 3. normalizeShoppingItem parses fractions, mixed numbers, Unicode vulgar fractions, and preserves prior quantity on invalid text
	const row = shopping('frac-1', 'heavy cream', 2, 'cup', false, 'recipe:soup');
	normalizeShoppingItem(row, { name: 'heavy cream', quantity: '1/2', unit: 'cup' });
	assert.equal(row.quantity, 0.5);
	normalizeShoppingItem(row, { name: 'heavy cream', quantity: '1 3/4', unit: 'cup' });
	assert.equal(row.quantity, 1.75);
	normalizeShoppingItem(row, { name: 'heavy cream', quantity: '¾', unit: 'cup' });
	assert.equal(row.quantity, 0.75);
	normalizeShoppingItem(row, { name: 'heavy cream', quantity: '', unit: 'cup' });
	assert.equal(row.quantity, 0.75);
	normalizeShoppingItem(row, { name: 'heavy cream', quantity: 'not-a-number', unit: 'cup' });
	assert.equal(row.quantity, 0.75);
});

test('restockDepletedPantryItems preserves first-match duplicate buckets, container units, live multi-lot updates, blank guards, and MAX_SHOPPING_ITEMS', () => {
	const now = new Date('2026-10-23T12:00:00Z');

	// Zero-lookup path clones rows without mutating inputs when no depleted lot reaches bucket lookup.
	const stockedOnlyPantry: Ingredient[] = [
		{ id: 'stocked-rice', name: 'jasmine rice', quantity: 2, unit: 'cup', category: 'Grains' },
		{
			id: 'covered-pasta',
			name: 'pasta',
			quantity: 0,
			unit: 'g',
			category: 'Grains',
			restockQuantity: 500
		}
	];
	const checkedCoverageShopping: ShoppingItem[] = [
		{ id: 'checked-pasta', name: 'pasta', quantity: 500, unit: 'g', checked: true },
		{ id: 'unchecked-milk', name: 'milk', quantity: 1, unit: 'qt', checked: false }
	];
	const zeroLookup = restockDepletedPantryItems(
		stockedOnlyPantry,
		checkedCoverageShopping,
		undefined,
		() => 'unused',
		now
	);
	assert.equal(zeroLookup.restockedCount, 1);
	assert.equal(zeroLookup.addedCount, 0);
	assert.equal(zeroLookup.pantry.length, 1);
	assert.notEqual(zeroLookup.pantry[0], stockedOnlyPantry[0]);
	assert.notEqual(zeroLookup.shopping[0], checkedCoverageShopping[1]);

	// Duplicate unscoped rows, multi-scope rows, container units, blank names, and empty 'piece' units.
	const existingShopping: ShoppingItem[] = [
		{ id: 'blank-row', name: '   ', quantity: 1, unit: '', checked: false },
		{
			id: 'unscoped-beans-1',
			name: 'garbanzo beans',
			quantity: 1,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Pantry',
			sample: true
		},
		{
			id: 'unscoped-beans-2',
			name: 'chickpeas',
			quantity: 3,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Pantry',
			sample: true
		},
		{
			id: 'scoped-beans',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can (15 oz)',
			checked: false,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'scoped-tomato-week',
			name: 'tomato',
			quantity: 200,
			unit: 'g',
			checked: false,
			sourceKey: 'week:2026-10-19',
			category: 'Pantry'
		},
		{
			id: 'scoped-tomato-recipe',
			name: 'tomatoes',
			quantity: 150,
			unit: 'g',
			checked: false,
			sourceKey: 'recipe:chili',
			category: 'Pantry'
		},
		{
			id: 'bought-salt',
			name: 'kosher salt',
			quantity: 1,
			unit: 'box',
			checked: true
		}
	];
	const snapshotBefore = JSON.stringify(existingShopping);

	const depletedLots: Ingredient[] = [
		{ id: 'blank-lot', name: '   ', quantity: 0, unit: 'cup', category: 'Pantry' },
		{
			id: 'beans-15-sample',
			name: 'chickpeas',
			quantity: 0,
			unit: 'can (15 oz)',
			category: 'Pantry',
			sample: true,
			restockQuantity: 2
		},
		{
			id: 'beans-15-real',
			name: 'chickpeas',
			quantity: 0,
			unit: 'cans (15 oz)',
			category: 'Canned goods',
			restockQuantity: 4
		},
		{
			id: 'beans-28',
			name: 'chickpeas',
			quantity: 0,
			unit: 'can (28 oz)',
			category: 'Canned goods',
			restockQuantity: 2
		},
		{
			id: 'tomato-lot-1',
			name: 'tomato',
			quantity: 0,
			unit: 'g',
			category: 'Pantry',
			sample: true,
			restockQuantity: 300
		},
		{
			id: 'tomato-lot-2',
			name: 'tomatoes',
			quantity: 0,
			unit: 'kg',
			category: 'Produce',
			restockQuantity: 1
		},
		{
			id: 'avocado-lot-1',
			name: 'avocado',
			quantity: 0,
			unit: '',
			category: 'Pantry',
			sample: true,
			restockQuantity: 2
		},
		{
			id: 'avocado-lot-2',
			name: 'avocados',
			quantity: 0,
			unit: '   ',
			category: 'Produce',
			restockQuantity: 5
		},
		{
			id: 'literal-shopping-item',
			name: 'shopping item',
			quantity: 0,
			unit: '',
			category: 'Misc',
			restockQuantity: 3
		}
	];

	let seq = 0;
	const restocked = restockDepletedPantryItems(
		depletedLots,
		existingShopping,
		depletedLots.map((item) => item.id),
		() => `added-${++seq}`,
		now
	);

	// Input array was never mutated.
	assert.equal(JSON.stringify(existingShopping), snapshotBefore);
	// Blank pantry lot remained in pantry; all 8 named depleted lots were restocked and 3 new buckets were added.
	assert.deepEqual(
		restocked.pantry.map((item) => item.id),
		['blank-lot']
	);
	assert.equal(restocked.restockedCount, 8);
	assert.equal(restocked.addedCount, 3);

	// First unscoped 15 oz row updated; second duplicate unscoped row and scoped 15 oz row stayed untouched.
	const beans1 = restocked.shopping.find((item) => item.id === 'unscoped-beans-1')!;
	const beans2 = restocked.shopping.find((item) => item.id === 'unscoped-beans-2')!;
	const scopedBeans = restocked.shopping.find((item) => item.id === 'scoped-beans')!;
	assert.equal(beans1.category, 'Canned goods');
	assert.equal('sample' in beans1, false);
	assert.equal(beans2.category, 'Pantry');
	assert.equal(beans2.sample, true);
	assert.equal(scopedBeans.restockQuantity, undefined);

	// First scoped tomato row observed both depleted lots live (300 g sample -> 1 kg non-sample), leaving recipe scope separate.
	const weekTomato = restocked.shopping.find((item) => item.id === 'scoped-tomato-week')!;
	const recipeTomato = restocked.shopping.find((item) => item.id === 'scoped-tomato-recipe')!;
	assert.equal(weekTomato.quantity, 1000);
	assert.equal(weekTomato.restockQuantity, 1);
	assert.equal(weekTomato.restockUnit, 'kg');
	assert.equal(weekTomato.category, 'Produce');
	assert.equal('restockSample' in weekTomato, false);
	assert.equal(recipeTomato.quantity, 150);
	assert.equal(recipeTomato.restockQuantity, undefined);

	// Added rows precede checked rows; 28 oz container stays distinct; empty units normalize to 'piece'; blank row wasn't matched.
	assert.equal(restocked.shopping.at(-1)?.id, 'bought-salt');
	const addedBeans28 = restocked.shopping.find((item) => item.id === 'added-1')!;
	assert.deepEqual(addedBeans28, {
		id: 'added-1',
		name: 'chickpeas',
		quantity: 2,
		unit: 'can (28 oz)',
		checked: false,
		category: 'Canned goods'
	});
	const addedAvocado = restocked.shopping.find((item) => item.id === 'added-2')!;
	assert.deepEqual(addedAvocado, {
		id: 'added-2',
		name: 'avocado',
		quantity: 5,
		unit: 'piece',
		checked: false,
		category: 'Produce'
	});
	const addedShoppingItem = restocked.shopping.find((item) => item.id === 'added-3')!;
	assert.deepEqual(addedShoppingItem, {
		id: 'added-3',
		name: 'shopping item',
		quantity: 3,
		unit: 'piece',
		checked: false,
		category: 'Misc'
	});

	// MAX_SHOPPING_ITEMS (1,000) ceiling allows merging into the 1,000th bucket while keeping a 1,001st bucket in pantry.
	const nearCapShopping: ShoppingItem[] = Array.from({ length: 999 }, (_, index) => ({
		id: `cap-${index}`,
		name: `existing item ${index}`,
		quantity: 1,
		unit: 'each',
		checked: false
	}));
	const capPantry: Ingredient[] = [
		{
			id: 'fit-1',
			name: 'quinoa',
			quantity: 0,
			unit: 'g',
			category: 'Pantry',
			restockQuantity: 250
		},
		{
			id: 'fit-merge',
			name: 'quinoa',
			quantity: 0,
			unit: 'kg',
			category: 'Grains',
			restockQuantity: 1
		},
		{
			id: 'overflow-1',
			name: 'farro',
			quantity: 0,
			unit: 'g',
			category: 'Grains',
			restockQuantity: 500
		}
	];
	const capped = restockDepletedPantryItems(
		capPantry,
		nearCapShopping,
		undefined,
		() => 'slot-1000',
		now
	);
	assert.equal(capped.shopping.length, 1_000);
	assert.equal(capped.addedCount, 1);
	assert.equal(capped.restockedCount, 2);
	assert.deepEqual(capped.shopping.at(-1), {
		id: 'slot-1000',
		name: 'quinoa',
		quantity: 1000,
		unit: 'g',
		checked: false,
		category: 'Grains'
	});
	assert.deepEqual(
		capped.pantry.map((item) => item.id),
		['overflow-1']
	);
});

test('reconcileShoppingList indexes first-match retained unscoped buckets for uncovered restock floors across container and compatible units', () => {
	const existing: ShoppingItem[] = [
		{
			id: 'u-beans-1',
			name: 'garbanzo beans',
			quantity: 1,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Pantry'
		},
		{
			id: 'u-beans-2',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Pantry'
		},
		{
			id: 'u-pasta-1',
			name: 'pasta',
			quantity: 300,
			unit: 'g',
			checked: false,
			category: 'Pantry',
			sample: true
		},
		{
			id: 'u-pasta-2',
			name: 'pasta',
			quantity: 200,
			unit: 'g',
			checked: false,
			category: 'Pantry',
			sample: true
		},
		{
			id: 'u-lemon-1',
			name: 'lemons',
			quantity: 1,
			unit: '   ',
			checked: false
		},
		{
			id: 'other-scope-beans',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can (15 oz)',
			checked: false,
			sourceKey: 'recipe:hummus'
		},
		{
			id: 'wk-beans-15',
			name: 'chickpeas',
			quantity: 3,
			unit: 'can (15 oz)',
			checked: false,
			sourceKey: 'week:2026-10-19',
			restockQuantity: 3,
			restockUnit: 'can (15 oz)',
			category: 'Canned goods'
		},
		{
			id: 'wk-beans-28',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can (28 oz)',
			checked: false,
			sourceKey: 'week:2026-10-19',
			restockQuantity: 2,
			restockUnit: 'can (28 oz)',
			category: 'Canned goods'
		},
		{
			id: 'wk-pasta',
			name: 'pasta',
			quantity: 1,
			unit: 'kg',
			checked: false,
			sourceKey: 'week:2026-10-19',
			restockQuantity: 1,
			restockUnit: 'kg',
			category: 'Grains'
		},
		{
			id: 'wk-lemon',
			name: 'lemon',
			quantity: 4,
			unit: '',
			checked: false,
			sourceKey: 'week:2026-10-19',
			restockQuantity: 4,
			restockUnit: ''
		}
	];
	const beforeJson = JSON.stringify(existing);

	const reconciled = reconcileShoppingList(existing, [], 'week:2026-10-19');
	assert.equal(JSON.stringify(existing), beforeJson);

	// First matching retained unscoped rows were updated; duplicates and other scopes remained untouched.
	assert.deepEqual(
		reconciled.find((item) => item.id === 'u-beans-1'),
		{
			id: 'u-beans-1',
			name: 'garbanzo beans',
			quantity: 3,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Canned goods'
		}
	);
	assert.deepEqual(
		reconciled.find((item) => item.id === 'u-beans-2'),
		existing[1]
	);
	assert.deepEqual(
		reconciled.find((item) => item.id === 'u-pasta-1'),
		{
			id: 'u-pasta-1',
			name: 'pasta',
			quantity: 1000,
			unit: 'g',
			checked: false,
			category: 'Grains'
		}
	);
	assert.deepEqual(
		reconciled.find((item) => item.id === 'u-pasta-2'),
		existing[3]
	);
	assert.deepEqual(
		reconciled.find((item) => item.id === 'u-lemon-1'),
		{
			id: 'u-lemon-1',
			name: 'lemons',
			quantity: 4,
			unit: '   ',
			checked: false
		}
	);
	assert.deepEqual(
		reconciled.find((item) => item.id === 'other-scope-beans'),
		existing[5]
	);
	// Unmatched 28 oz container floor became a fallback unscoped row preserving its floor id.
	assert.deepEqual(
		reconciled.find((item) => item.id === 'wk-beans-28'),
		{
			id: 'wk-beans-28',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can (28 oz)',
			checked: false,
			category: 'Canned goods'
		}
	);
});

test('+page.svelte restock undo snapshots round-trip exact JSON state across duplicate, scoped, and added buckets', async () => {
	const { createReactiveShopping } = createShoppingPageHarness();
	const harness = createReactiveShopping();
	try {
		const { api } = harness;
		const initialKitchen = state({
			pantry: [
				{
					id: 'dep-beans',
					name: 'chickpeas',
					quantity: 0,
					unit: 'can (15 oz)',
					category: 'Canned goods',
					restockQuantity: 2
				},
				{
					id: 'dep-pasta',
					name: 'pasta',
					quantity: 0,
					unit: 'g',
					category: 'Grains',
					restockQuantity: 500
				},
				{
					id: 'dep-garlic',
					name: 'garlic',
					quantity: 0,
					unit: 'cloves',
					category: 'Produce',
					restockQuantity: 6
				}
			],
			shopping: [
				{
					id: 'u-beans-first',
					name: 'garbanzo beans',
					quantity: 1,
					unit: 'can (15 oz)',
					checked: false,
					category: 'Pantry',
					sample: true
				},
				{
					id: 'u-beans-second',
					name: 'chickpeas',
					quantity: 2,
					unit: 'can (15 oz)',
					checked: false,
					category: 'Pantry',
					sample: true
				},
				{
					id: 'wk-pasta',
					name: 'pasta',
					quantity: 250,
					unit: 'g',
					checked: false,
					sourceKey: 'week:2026-10-19'
				},
				{
					id: 'checked-oil',
					name: 'olive oil',
					quantity: 1,
					unit: 'cup',
					checked: true
				}
			]
		});
		const preRestockPantry = JSON.stringify(initialKitchen.pantry);
		const preRestockShopping = JSON.stringify(initialKitchen.shopping);
		api.kitchen = initialKitchen;

		await api.restockPantryItems();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.kitchen.shopping.length, 5);
		assert.equal(api.kitchen.shopping.at(-1)?.id, 'checked-oil');
		assert.equal(api.kitchen.shopping[0]?.category, 'Canned goods');
		assert.equal(api.kitchen.shopping[1]?.sample, true);
		assert.equal(api.kitchen.shopping[2]?.restockQuantity, 500);

		const undo = api.toastUndo;
		assert.ok(undo);
		undo();
		assert.equal(JSON.stringify(api.kitchen.pantry), preRestockPantry);
		assert.equal(JSON.stringify(api.kitchen.shopping), preRestockShopping);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('restockDepletedPantryItems and reconcileShoppingList scale linearly at 1,000-item state ceilings', () => {
	const units = ['g', 'oz', 'cup', 'tbsp', 'each', 'can (15 oz)', 'lb', 'ml'];
	const pantry1000: Ingredient[] = Array.from({ length: 1_000 }, (_, index) => ({
		id: `p-${index}`,
		name: `depleted pantry ingredient ${index}`,
		quantity: 0,
		unit: units[index % units.length]!,
		category: 'Canned goods',
		restockQuantity: 2
	}));
	const shopping1000: ShoppingItem[] = Array.from({ length: 1_000 }, (_, index) => ({
		id: `s-${index}`,
		name: index < 500 ? `depleted pantry ingredient ${index}` : `separate shopping entry ${index}`,
		quantity: 1,
		unit: units[index % units.length]!,
		checked: false,
		...(index % 2 === 1 ? { sourceKey: 'week:2026-10-19' } : {})
	}));

	const validatedState = stateSchemaMod.validateKitchenState(
		state({ pantry: pantry1000, shopping: shopping1000 })
	);
	assert.ok(validatedState);

	// Warm up JIT once on a small slice before timing 1,000-item ceiling runs.
	restockDepletedPantryItems(pantry1000.slice(0, 10), shopping1000.slice(0, 10));
	reconcileShoppingList(shopping1000.slice(0, 10), [], 'week:2026-10-19');

	let idSeq = 0;
	const createId = () => `scaled-${++idSeq}`;

	const tRestockAdded0 = performance.now();
	const addedAll = restockDepletedPantryItems(pantry1000, [], undefined, createId);
	const restockAddedMs = performance.now() - tRestockAdded0;
	assert.equal(addedAll.restockedCount, 1_000);
	assert.equal(addedAll.addedCount, 1_000);
	assert.equal(addedAll.shopping.length, 1_000);
	assert.ok(
		restockAddedMs < 250,
		`Expected 1,000-item added-bucket restock < 250ms, took ${restockAddedMs.toFixed(2)}ms`
	);

	const tRestockMixed0 = performance.now();
	const mixed = restockDepletedPantryItems(
		pantry1000,
		shopping1000,
		pantry1000.map((item) => item.id),
		createId
	);
	const restockMixedMs = performance.now() - tRestockMixed0;
	// First 500 depleted lots match indexed unscoped/scoped rows; remaining 500 stay in pantry because shopping is at MAX_SHOPPING_ITEMS (1,000).
	assert.equal(mixed.restockedCount, 500);
	assert.equal(mixed.addedCount, 0);
	assert.equal(mixed.pantry.length, 500);
	assert.equal(mixed.shopping.length, 1_000);
	assert.ok(
		restockMixedMs < 250,
		`Expected 1,000x1,000 indexed restock < 250ms, took ${restockMixedMs.toFixed(2)}ms`
	);

	const floorShopping1000: ShoppingItem[] = [
		...Array.from({ length: 500 }, (_, index) => ({
			id: `u-${index}`,
			name: `retained manual item ${index}`,
			quantity: 1,
			unit: units[index % units.length]!,
			checked: false
		})),
		...Array.from({ length: 500 }, (_, index) => ({
			id: `f-${index}`,
			name: index < 250 ? `retained manual item ${index}` : `uncovered floor item ${index}`,
			quantity: 3,
			unit: units[index % units.length]!,
			checked: false,
			sourceKey: 'week:2026-10-19',
			restockQuantity: 3,
			restockUnit: units[index % units.length]!,
			category: 'Grains'
		}))
	];

	const tFloor0 = performance.now();
	const reconciledFloors = reconcileShoppingList(floorShopping1000, [], 'week:2026-10-19');
	const floorMs = performance.now() - tFloor0;
	assert.equal(reconciledFloors.length, 750);
	assert.equal(reconciledFloors[0]?.quantity, 3);
	assert.equal(reconciledFloors[0]?.category, 'Grains');
	assert.ok(
		floorMs < 250,
		`Expected 500-floor x 500-retained reconcile < 250ms, took ${floorMs.toFixed(2)}ms`
	);
});

test('shopForScope, resolvePlannerDefaultShoppingWindow, checked-only unlock, and deriveMealPlanScopeBarState maintain one active meal-plan window', () => {
	const now = new Date('2026-12-05T12:00:00Z');
	const stew = recipe({
		id: 'stew',
		title: 'Winter Stew',
		servings: 2,
		ingredients: [{ name: 'carrot', quantity: 3, unit: 'each' }]
	});
	const sideSalad = recipe({
		id: 'salad',
		title: 'Citrus Salad',
		servings: 2,
		ingredients: [{ name: 'carrot', quantity: 2, unit: 'each' }]
	});

	// 1. Scheduling meals in two weeks creates week:* rows, then shopForScope replaces prior unchecked week:* and range:* rows while preserving recipe:*, manual, and checked rows
	let current = state({
		recipes: [stew, sideSalad],
		pantry: [pantry('carrot', 2, 'each')],
		meals: [],
		shopping: [
			shopping('manual-bread', 'sourdough', 1, 'loaf', false),
			shopping('recipe-salad', 'carrot', 2, 'each', false, 'recipe:salad'),
			shopping('checked-prior', 'olive oil', 1, 'bottle', true, 'range:2026-11-20..2026-11-24')
		]
	});
	current = upsertMeal(
		current,
		{ id: 'm-sun', date: '2026-12-06', slot: 'Dinner', recipeId: 'stew', servings: 2 },
		now
	);
	current = upsertMeal(
		current,
		{ id: 'm-thu', date: '2026-12-10', slot: 'Dinner', recipeId: 'stew', servings: 2 },
		now
	);
	assert.deepEqual(activeMealPlanScopes(current.shopping), ['week:2026-11-30', 'week:2026-12-07']);

	// Consolidate uncompleted planned meals from today onward (2026-12-05..2026-12-10) when no unchecked custom range exists
	const defaultWindow = workflowsMod.resolvePlannerDefaultShoppingWindow(
		current,
		'2026-11-30',
		'2026-12-06',
		'2026-12-05'
	);
	assert.deepEqual(defaultWindow, {
		startDate: '2026-12-05',
		endDate: '2026-12-10',
		sourceKey: 'range:2026-12-05..2026-12-10'
	});

	const consolidatedAdditions = buildShoppingList(
		current.recipes,
		current.pantry,
		current.meals,
		now
	);
	const activated = workflowsMod.shopForScope(
		current.shopping,
		consolidatedAdditions,
		defaultWindow.sourceKey
	);
	current = { ...current, shopping: activated.shopping };

	assert.deepEqual(activeMealPlanScopes(current.shopping), ['range:2026-12-05..2026-12-10']);
	// Single-pass pantry deduction: (3 + 3) - 2 = 4 carrots, zero leftover week:* rows
	assert.equal(
		current.shopping.filter((i) => !i.checked && i.sourceKey?.startsWith('week:')).length,
		0
	);
	assert.equal(
		current.shopping.find((i) => !i.checked && i.sourceKey === 'range:2026-12-05..2026-12-10')
			?.quantity,
		4
	);
	assert.ok(current.shopping.some((i) => i.id === 'recipe-salad' && !i.checked));
	assert.ok(current.shopping.some((i) => i.id === 'manual-bread' && !i.checked));
	assert.ok(current.shopping.some((i) => i.id === 'checked-prior' && i.checked));

	// 2. Switching to a narrower custom range replaces prior unchecked range:* rows and surfaces one-tap scope-bar expansion for outside meal
	const narrowMeals = current.meals.filter((m) => m.date <= '2026-12-06');
	const narrowShop = workflowsMod.shopForScope(
		current.shopping,
		buildShoppingList(current.recipes, current.pantry, narrowMeals, now),
		'range:2026-12-05..2026-12-06'
	);
	current = { ...current, shopping: narrowShop.shopping };
	assert.deepEqual(activeMealPlanScopes(current.shopping), ['range:2026-12-05..2026-12-06']);
	assert.equal(
		current.shopping.find((i) => !i.checked && i.sourceKey === 'range:2026-12-05..2026-12-06')
			?.quantity,
		1
	);

	const barWithExpansion = workflowsMod.deriveMealPlanScopeBarState(
		current.shopping,
		current.meals,
		'2026-12-05'
	);
	assert.equal(barWithExpansion.activeScope?.dateLabel, 'Dec 5 to 6');
	assert.deepEqual(barWithExpansion.expansion, {
		startDate: '2026-12-05',
		endDate: '2026-12-10',
		sourceKey: 'range:2026-12-05..2026-12-10',
		dateLabel: 'Dec 5 to 10',
		outsideMealCount: 1
	});

	// 3. Checking off all rows in range:2026-12-05..2026-12-06 unlocks upsertMeal to sync newly scheduled meals
	current = {
		...current,
		shopping: current.shopping.map((item) =>
			item.sourceKey === 'range:2026-12-05..2026-12-06' ? { ...item, checked: true } : item
		)
	};
	assert.deepEqual(activeMealPlanScopes(current.shopping), []);
	const afterPostCheckoffMeal = upsertMeal(
		current,
		{ id: 'm-fri-next', date: '2026-12-11', slot: 'Dinner', recipeId: 'salad', servings: 2 },
		now
	);
	assert.equal(
		afterPostCheckoffMeal.shopping.find((i) => i.sourceKey === 'week:2026-12-07' && !i.checked)
			?.quantity,
		3
	);

	// 4. Cross-month and cross-year concise date span formatting
	assert.equal(
		formatMealPlanScopeDateLabel({ startDate: '2026-12-29', endDate: '2027-01-03' }),
		'Dec 29 to Jan 3'
	);
	assert.equal(
		formatMealPlanScopeDateLabel({ startDate: '2026-11-29', endDate: '2026-12-03' }),
		'Nov 29 to Dec 3'
	);
});

test('createShoppingAttributionIndex and deriveShoppingItemAttribution derive deduplicated live recipe qualifiers up to 200 chars across recipe:*, week:*, and range:* scopes without persisting generated notes', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const toast = recipe({
		id: 'avo-toast',
		title: 'Avocado Toast',
		servings: 2,
		ingredients: [
			{ name: 'avocado', quantity: 2, unit: 'each', note: '  ripe, sliced  ' },
			{ name: 'butter', quantity: 1, unit: 'tbsp', note: 'unsalted' }
		]
	});
	const tacos = recipe({
		id: 'street-tacos',
		title: 'Street Tacos',
		servings: 2,
		ingredients: [
			{ name: 'avocados', quantity: 2, unit: 'each', note: 'Ripe, sliced' },
			{ name: 'butter', quantity: 2, unit: 'tbsp', note: 'softened' },
			{ name: 'cilantro', quantity: 1, unit: 'bunch', note: 'fresh leaves, optional' }
		]
	});
	const pasta = recipe({
		id: 'lemon-pasta',
		title: 'Lemon Pasta',
		servings: 2,
		ingredients: [{ name: 'butter', quantity: 2, unit: 'tbsp', note: 'Unsalted' }]
	});

	const meals: Meal[] = [
		{ id: 'm-1', date: '2026-12-08', slot: 'Breakfast', recipeId: 'avo-toast', servings: 2 },
		{ id: 'm-2', date: '2026-12-09', slot: 'Dinner', recipeId: 'street-tacos', servings: 2 },
		{ id: 'm-3', date: '2026-12-10', slot: 'Dinner', recipeId: 'lemon-pasta', servings: 2 }
	];

	const weekShopping = reconcileShoppingList(
		[],
		buildShoppingList([toast, tacos, pasta], [], meals, now),
		'week:2026-12-07'
	);
	const rangeShopping = reconcileShoppingList(
		[],
		buildShoppingList([toast, tacos], [], meals.slice(0, 2), now),
		'range:2026-12-08..2026-12-09'
	);
	const recipeShopping = reconcileShoppingList(
		[],
		buildShoppingList([tacos], [], undefined, now),
		'recipe:street-tacos'
	);

	// Generated rows never persist RecipeIngredient.note in AppState.shopping
	for (const row of [...weekShopping, ...rangeShopping, ...recipeShopping]) {
		assert.equal('note' in row, false);
	}

	const allShopping: ShoppingItem[] = [
		...weekShopping,
		...rangeShopping,
		...recipeShopping,
		{
			...weekShopping.find((item) => item.name === 'butter')!,
			id: 'checked-butter',
			checked: true
		},
		shopping('manual-milk', 'milk', 1, 'L', false)
	];
	const recipesById = new Map([toast, tacos, pasta].map((entry) => [entry.id, entry]));
	const index = createShoppingAttributionIndex(allShopping, recipesById, meals);

	// week:* deduplicates case-insensitively ('ripe, sliced' + 'Ripe, sliced' -> 'ripe, sliced'; 'unsalted' + 'softened' + 'Unsalted' -> 'unsalted, softened')
	const weekAvocado = weekShopping.find((item) => item.name.startsWith('avocado'))!;
	const weekButter = weekShopping.find((item) => item.name === 'butter')!;
	assert.equal(
		deriveShoppingItemAttribution(weekAvocado, recipesById, meals, index).qualifier,
		'ripe, sliced'
	);
	assert.equal(
		deriveShoppingItemAttribution(weekButter, recipesById, meals, index).qualifier,
		'unsalted, softened'
	);

	// range:* and recipe:* resolve live qualifiers independently
	const rangeButter = rangeShopping.find((item) => item.name === 'butter')!;
	assert.equal(
		deriveShoppingItemAttribution(rangeButter, recipesById, meals, index).qualifier,
		'unsalted, softened'
	);
	const recipeCilantro = recipeShopping.find((item) => item.name === 'cilantro')!;
	assert.equal(
		deriveShoppingItemAttribution(recipeCilantro, recipesById, meals, index).qualifier,
		'fresh leaves, optional'
	);

	// Checked rows and manual rows omit qualifier
	const checkedAttr = deriveShoppingItemAttribution(
		allShopping.find((item) => item.id === 'checked-butter')!,
		recipesById,
		meals,
		index
	);
	assert.equal('qualifier' in checkedAttr, false);
	const manualAttr = deriveShoppingItemAttribution(
		allShopping.find((item) => item.id === 'manual-milk')!,
		recipesById,
		meals,
		index
	);
	assert.equal('qualifier' in manualAttr, false);

	// Editing a linked recipe's ingredient note updates live on next derivation without rebuilding shopping
	const updatedToast = {
		...toast,
		ingredients: [
			{ name: 'avocado', quantity: 2, unit: 'each', note: 'hass, cubed' },
			{ name: 'butter', quantity: 1, unit: 'tbsp', note: `cultured ${'x'.repeat(230)}` }
		]
	};
	const updatedMap = new Map([updatedToast, tacos, pasta].map((entry) => [entry.id, entry]));
	const liveAvocadoAttr = deriveShoppingItemAttribution(weekAvocado, updatedMap, meals);
	assert.equal(liveAvocadoAttr.qualifier, 'hass, cubed, Ripe, sliced');
	const boundedButterAttr = deriveShoppingItemAttribution(weekButter, updatedMap, meals);
	assert.ok(boundedButterAttr.qualifier);
	assert.ok(boundedButterAttr.qualifier.length <= 200);
});

test('shopper notes survive meal-plan refreshes, explicit scope rebuilds, superseding date ranges, and pantry transfers without pinning generated quantities', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const pasta = recipe({
		id: 'butter-pasta',
		title: 'Butter Pasta',
		servings: 2,
		ingredients: [
			{ name: 'butter', quantity: 2, unit: 'tbsp', note: 'unsalted' },
			{ name: 'milk', quantity: 1, unit: 'cup', note: 'whole' }
		]
	});

	let current = shopMealPlanScope(
		state({
			recipes: [pasta],
			pantry: [],
			meals: [
				{ id: 'm-tue', date: '2026-12-08', slot: 'Dinner', recipeId: 'butter-pasta', servings: 2 }
			],
			shopping: []
		}),
		'week:2026-12-07',
		now
	).state;

	const butterRow = current.shopping.find((item) => item.name === 'butter')!;
	const snapBeforeNote = snapshotShoppingItem(butterRow);
	normalizeShoppingItem(butterRow, {
		name: butterRow.name,
		quantity: butterRow.quantity,
		unit: butterRow.unit,
		note: '  Costco Kirkland sticks  '
	});
	assert.equal(butterRow.note, 'Costco Kirkland sticks');
	assert.equal('customized' in butterRow, false);

	// Revert restores pre-edit omitted note without leaving empty note key
	revertShoppingItem(butterRow, snapBeforeNote);
	assert.equal('note' in butterRow, false);

	// Re-apply shopper note on both butter and milk
	normalizeShoppingItem(butterRow, {
		name: butterRow.name,
		quantity: butterRow.quantity,
		unit: butterRow.unit,
		note: 'Costco Kirkland sticks'
	});
	const milkRow = current.shopping.find((item) => item.name === 'milk')!;
	normalizeShoppingItem(milkRow, {
		name: milkRow.name,
		quantity: milkRow.quantity,
		unit: milkRow.unit,
		note: 'aisle 4 lactose-free'
	});
	assert.equal('customized' in butterRow, false);
	assert.equal('customized' in milkRow, false);

	// 1. Automatic meal-plan refresh when servings double (2 -> 4) rescales uncustomized quantities while preserving shopper notes
	current = upsertMeal(
		current,
		{ id: 'm-tue', date: '2026-12-08', slot: 'Dinner', recipeId: 'butter-pasta', servings: 4 },
		now
	);
	const scaledButter = current.shopping.find((item) => item.name === 'butter')!;
	const scaledMilk = current.shopping.find((item) => item.name === 'milk')!;
	assert.equal(scaledButter.quantity, 4);
	assert.equal(scaledButter.note, 'Costco Kirkland sticks');
	assert.equal('customized' in scaledButter, false);
	assert.equal(scaledMilk.quantity, 2);
	assert.equal(scaledMilk.note, 'aisle 4 lactose-free');
	assert.equal('customized' in scaledMilk, false);

	// 2. Ingredient-changing recipe edit rescales quantities again (4 -> 6 tbsp) and preserves shopper notes
	current = upsertRecipe(
		current,
		{
			...pasta,
			ingredients: [
				{ name: 'butter', quantity: 3, unit: 'tbsp', note: 'unsalted, European' },
				{ name: 'milk', quantity: 1, unit: 'cup', note: 'whole' }
			]
		},
		now
	);
	assert.equal(current.shopping.find((item) => item.name === 'butter')?.quantity, 6);
	assert.equal(
		current.shopping.find((item) => item.name === 'butter')?.note,
		'Costco Kirkland sticks'
	);

	// 3. Explicit shopMealPlanScope superseding week:2026-12-07 into range:2026-12-08..2026-12-10 carries shopper notes onto the rebuilt range rows
	const rebuiltRange = shopMealPlanScope(current, 'range:2026-12-08..2026-12-10', now);
	current = rebuiltRange.state;
	const rangeButter = current.shopping.find((item) => item.name === 'butter')!;
	const rangeMilk = current.shopping.find((item) => item.name === 'milk')!;
	assert.equal(rangeButter.sourceKey, 'range:2026-12-08..2026-12-10');
	assert.equal(rangeButter.quantity, 6);
	assert.equal(rangeButter.note, 'Costco Kirkland sticks');
	assert.equal('customized' in rangeButter, false);
	assert.equal(rangeMilk.note, 'aisle 4 lactose-free');

	// 4. Checking off and transferring to pantry merges cleanly into existing pantry stock without polluting pantry names
	current.pantry = [{ id: 'p-milk', name: 'milk', quantity: 1, unit: 'cup', category: 'Dairy' }];
	rangeMilk.checked = true;
	current = movePurchasesToPantry(current, now);
	assert.equal(current.pantry.find((item) => item.name === 'milk')?.quantity, 3);
	assert.equal(
		current.shopping.some((item) => item.name === 'milk'),
		false
	);
});

test('formatShoppingExportText and +page.svelte Share list export both live derived recipe qualifiers and persisted shopper notes', async () => {
	const { createReactiveShopping, renderShoppingHtml } = createShoppingPageHarness();
	const harness = createReactiveShopping();
	try {
		const { api, copiedTexts } = harness;
		const toast = recipe({
			id: 'r-toast',
			title: 'Avocado Toast',
			servings: 2,
			ingredients: [
				{ name: 'avocado', quantity: 2, unit: 'each', note: 'ripe, sliced' },
				{ name: 'butter', quantity: 2, unit: 'tbsp', note: 'unsalted' }
			]
		});
		const now = new Date('2026-12-08T12:00:00Z');
		api.kitchen = shopMealPlanScope(
			state({
				recipes: [toast],
				meals: [
					{ id: 'm-1', date: '2026-12-08', slot: 'Breakfast', recipeId: 'r-toast', servings: 2 }
				],
				shopping: []
			}),
			'week:2026-12-07',
			now
		).state;

		// Quick-add a parenthetical note item
		api.shoppingText = '1 qt milk (lactose-free)';
		api.addShoppingQuickItem();
		const addedMilk = api.kitchen.shopping.find((item) => item.name === 'milk')!;
		assert.ok(addedMilk);
		assert.equal(addedMilk.note, 'lactose-free');

		// Open inline shopper note editor on generated butter row and leave it uncommitted before clicking Share list
		const butterRow = api.kitchen.shopping.find((item) => item.name === 'butter')!;
		await api.startEditingShoppingNote(butterRow);
		api.setEditingNoteText('aisle 4 coupon');

		// SSR renders italic recipe qualifiers, saved shopper note, and open inline note form
		const ssr = renderShoppingHtml((ssrApi) => {
			ssrApi.page = 'shopping';
			ssrApi.kitchen = JSON.parse(JSON.stringify(api.kitchen));
		});
		assert.match(ssr.html, /<i class="shopping-qualifier[^"]*">ripe, sliced<\/i>/);
		assert.match(ssr.html, /<i class="shopping-qualifier[^"]*">unsalted<\/i>/);
		assert.match(ssr.html, /<span class="shopping-note[^"]*"[^>]*>lactose-free<\/span>/);

		// Share list commits the open inline note draft on butter (without customized: true) and exports both qualifiers and shopper notes
		await api.exportList();
		assert.equal(butterRow.note, 'aisle 4 coupon');
		assert.equal('customized' in butterRow, false);
		assert.deepEqual(copiedTexts, [
			[
				'☐ 2 each avocado (ripe, sliced)',
				'☐ 2 tbsp butter (unsalted) — aisle 4 coupon',
				'☐ 1 qt milk — lactose-free'
			].join('\n')
		]);

		// Window-level Escape cancels an active shopper note edit and restores the saved note
		api.page = 'shopping';
		api.modal = '';
		await api.startEditingShoppingNote(butterRow);
		api.setEditingNoteText('discard me');
		let escapedDefaultPrevented = false;
		api.handleWindowKeydown({
			key: 'Escape',
			preventDefault: () => {
				escapedDefaultPrevented = true;
			}
		});
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(escapedDefaultPrevented, true);
		assert.equal(api.editingShoppingNoteId, '');
		assert.equal(butterRow.note, 'aisle 4 coupon');

		// Clearing a saved shopper note shows an undo toast that restores the note
		await api.startEditingShoppingNote(butterRow);
		api.setEditingNoteText('uncommitted change');
		await api.clearEditingShoppingNote(butterRow);
		assert.equal(api.editingShoppingNoteId, '');
		assert.equal('note' in butterRow, false);
		assert.equal(api.toast, 'Note cleared for butter.');
		assert.ok(api.toastUndo);
		api.toastUndo!();
		assert.equal(butterRow.note, 'aisle 4 coupon');

		// Clearing a row that had no previously saved note closes the editor without showing an undo toast
		statusMod.resetStatus();
		const avocadoRow = api.kitchen.shopping.find((item) => item.name === 'avocado')!;
		await api.startEditingShoppingNote(avocadoRow);
		api.setEditingNoteText('temporary unsaved note');
		await api.clearEditingShoppingNote(avocadoRow);
		assert.equal(api.editingShoppingNoteId, '');
		assert.equal('note' in avocadoRow, false);
		assert.equal(api.toast, '');
		assert.equal(api.toastUndo, null);

		// Invoking the cleared-note undo callback after the item has been removed exits safely
		await api.startEditingShoppingNote(butterRow);
		await api.clearEditingShoppingNote(butterRow);
		const staleUndo = (api as ShoppingHarnessApi).toastUndo;
		assert.ok(staleUndo);
		api.kitchen.shopping = api.kitchen.shopping.filter((item) => item.id !== butterRow.id);
		staleUndo();
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === butterRow.id),
			false
		);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('scaleWeekPlannedMeals batch-updates uncompleted recipe meals in a Monday-Sunday week, skips cooked and note entries, promotes samples, and refreshes active shopping scopes', () => {
	const now = new Date('2026-12-01T12:00:00.000Z');
	const pasta = recipe({
		id: 'pasta',
		title: 'Lemon Pasta',
		servings: 2,
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }]
	});
	const tacos = recipe({
		id: 'tacos',
		title: 'Black Bean Tacos',
		servings: 2,
		ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }]
	});

	let current = state({
		recipes: [pasta, tacos],
		pantry: [{ id: 'p-pasta', name: 'spaghetti', quantity: 100, unit: 'g', category: 'Pantry' }],
		meals: [
			{
				id: 'm-mon-sample',
				date: '2026-11-30',
				slot: 'Dinner',
				recipeId: 'pasta',
				servings: 2,
				sample: true
			},
			{
				id: 'm-wed-already-4',
				date: '2026-12-02',
				slot: 'Lunch',
				recipeId: 'tacos',
				servings: 4,
				sample: true
			},
			{
				id: 'm-thu-tacos',
				date: '2026-12-03',
				slot: 'Dinner',
				recipeId: 'tacos',
				servings: 2
			},
			{
				id: 'm-fri-cooked',
				date: '2026-12-04',
				slot: 'Dinner',
				recipeId: 'pasta',
				servings: 2,
				completedAt: '2026-12-04T19:00:00.000Z'
			},
			{
				id: 'm-sat-note',
				date: '2026-12-05',
				slot: 'Dinner',
				note: 'Thai takeout'
			},
			{
				id: 'm-next-week',
				date: '2026-12-07',
				slot: 'Dinner',
				recipeId: 'pasta',
				servings: 2
			}
		],
		shopping: []
	});

	current = workflowsMod.shopMealPlanScope(current, 'week:2026-11-30', now).state;
	// Before scaling: pasta (2 servings = 200g - 100g pantry = 100g), tacos (4 + 2 = 6 servings = 3 cans)
	assert.equal(
		current.shopping.find((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'spaghetti')
			?.quantity,
		100
	);
	assert.equal(
		current.shopping.find((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'black beans')
			?.quantity,
		3
	);

	// Reject out-of-range servings (< 1, > 24, fractional) and non-Monday week bounds
	assert.equal(
		workflowsMod.scaleWeekPlannedMeals(current, { weekStart: '2026-11-30', servings: 0 }, now)
			.status,
		'invalid-servings'
	);
	assert.equal(
		workflowsMod.scaleWeekPlannedMeals(current, { weekStart: '2026-11-30', servings: 25 }, now)
			.status,
		'invalid-servings'
	);
	assert.equal(
		workflowsMod.scaleWeekPlannedMeals(current, { weekStart: '2026-11-30', servings: 2.5 }, now)
			.status,
		'invalid-servings'
	);
	assert.equal(
		workflowsMod.scaleWeekPlannedMeals(current, { weekStart: '2026-12-01', servings: 4 }, now)
			.status,
		'invalid-week'
	);
	assert.equal(
		workflowsMod.scaleWeekPlannedMeals(
			current,
			{ weekStart: '2026-11-30', weekEnd: '2026-12-05', servings: 4 },
			now
		).status,
		'invalid-week'
	);

	// Batch scale visible week 2026-11-30..2026-12-06 to 4 servings
	const scaled = workflowsMod.scaleWeekPlannedMeals(
		current,
		{ weekStart: '2026-11-30', weekEnd: '2026-12-06', servings: 4 },
		now
	);
	assert.equal(scaled.status, 'updated');
	assert.equal(scaled.totalEligible, 3);
	assert.equal(scaled.updatedCount, 2);
	assert.deepEqual(scaled.mutatedDates, ['2026-11-30', '2026-12-03']);

	const byId = new Map(scaled.state.meals.map((meal) => [meal.id, meal]));
	// Mutated sample meal was promoted (sample flag removed) and scaled to 4
	assert.equal(byId.get('m-mon-sample')?.servings, 4);
	assert.equal(byId.get('m-mon-sample')?.sample, undefined);
	// Already-at-4 sample meal was left untouched so three-way Undo only diffs mutated entities
	assert.equal(byId.get('m-wed-already-4')?.servings, 4);
	assert.equal(byId.get('m-wed-already-4')?.sample, true);
	// Other uncompleted recipe meal in week scaled to 4
	assert.equal(byId.get('m-thu-tacos')?.servings, 4);
	// Cooked meal, note-only meal, and next-week meal remained completely unchanged
	assert.equal(byId.get('m-fri-cooked')?.servings, 2);
	assert.equal(byId.get('m-sat-note')?.servings, undefined);
	assert.equal(byId.get('m-sat-note')?.note, 'Thai takeout');
	assert.equal(byId.get('m-next-week')?.servings, 2);

	// Active week:2026-11-30 shopping quantities updated: pasta (4 servings = 400g - 100g = 300g), tacos (4 + 4 = 8 servings = 4 cans)
	assert.equal(
		scaled.state.shopping.find((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'spaghetti')
			?.quantity,
		300
	);
	assert.equal(
		scaled.state.shopping.find((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'black beans')
			?.quantity,
		4
	);

	// Re-applying the same 4 servings reports 'unchanged'
	const unchanged = workflowsMod.scaleWeekPlannedMeals(
		scaled.state,
		{ weekStart: '2026-11-30', weekEnd: '2026-12-06', servings: 4 },
		now
	);
	assert.equal(unchanged.status, 'unchanged');
	assert.equal(unchanged.totalEligible, 3);
	assert.equal(unchanged.updatedCount, 0);

	// Also reconciles active custom range:* scopes covering the week
	let rangedState = workflowsMod.shopMealPlanScope(
		{ ...scaled.state, shopping: [] },
		'range:2026-11-30..2026-12-07',
		now
	).state;
	const scaledRange = workflowsMod.scaleWeekPlannedMeals(
		rangedState,
		{ weekStart: '2026-11-30', weekEnd: '2026-12-06', servings: 6 },
		now
	);
	assert.equal(scaledRange.status, 'updated');
	// Pasta: Mon 6 servings (600g) + next Mon 2 servings (200g) - 100g pantry = 700g
	assert.equal(
		scaledRange.state.shopping.find(
			(i) => i.sourceKey === 'range:2026-11-30..2026-12-07' && i.name === 'spaghetti'
		)?.quantity,
		700
	);

	// Empty week with no uncompleted recipe meals returns 'no-meals'
	const emptyWeek = workflowsMod.scaleWeekPlannedMeals(
		scaled.state,
		{ weekStart: '2026-12-14', weekEnd: '2026-12-20', servings: 4 },
		now
	);
	assert.equal(emptyWeek.status, 'no-meals');
});

test('reopenMeal restores 500 g pantry deductions, prevents double deduction on re-cook, restores retired checked rows without false deficits, and reverses on completed-to-note upsertMeal', () => {
	const now = new Date('2026-12-05T18:00:00Z');
	const pasta = recipe({
		id: 'pasta-bake',
		title: 'Rigatoni Bake',
		servings: 2,
		ingredients: [
			{ name: 'rigatoni', quantity: 500, unit: 'g' },
			{ name: 'crushed tomatoes', quantity: 500, unit: 'g' }
		]
	});
	const mondayKey = weekStartForDate('2026-12-05');
	const weekScope = `week:${mondayKey}`;
	const rangeScope = formatRangeScopeKey('2026-12-05', '2026-12-06');

	// 1. 1,000 g pantry lot + 500 g checked shopping row across week & range scopes
	let current = state({
		recipes: [pasta],
		pantry: [
			{ id: 'lot-rigatoni', name: 'rigatoni', quantity: 1_000, unit: 'g', category: 'Grains' }
		],
		meals: [
			{
				id: 'meal-pasta',
				date: '2026-12-05',
				slot: 'Dinner',
				recipeId: pasta.id,
				servings: 2
			}
		],
		shopping: [
			shopping('chk-week-tom', 'crushed tomatoes', 500, 'g', true, weekScope),
			shopping('chk-range-tom', 'crushed tomatoes', 500, 'g', true, rangeScope)
		]
	});
	current = refreshMealPlanScope(current, weekScope, now);
	current = refreshMealPlanScope(current, rangeScope, now);
	assert.equal(
		current.shopping.some((item) => !item.checked),
		false
	);

	// Cook with deductPantry: true -> rigatoni drops 1,000 -> 500 g, pooled budget retires 500 g checked row
	const cooked = completeMeal(
		current,
		'meal-pasta',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	const cookedMeal = cooked.meals.find((m) => m.id === 'meal-pasta')!;
	assert.equal(cooked.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 500);
	assert.equal(cooked.pantry.find((p) => p.id === 'lot-rigatoni')?.restockQuantity, 1_000);
	assert.equal(cookedMeal.retiredShopping?.length, 1);
	assert.equal(cookedMeal.retiredShopping?.[0]?.checked, true);
	assert.equal(cookedMeal.retiredShopping?.[0]?.quantity, 500);

	// Reopen -> restores rigatoni to 1,000 g and retired 500 g checked row with ZERO false unchecked deficits in week:* and range:*
	const reopened = reopenMeal(cooked, 'meal-pasta', now);
	assert.equal(reopened.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 1_000);
	assert.equal(
		reopened.shopping.filter((item) => item.checked && item.name === 'crushed tomatoes').length,
		2
	);
	assert.equal(
		reopened.shopping.some((item) => !item.checked),
		false,
		'restored checked row prevents false deficits in week:* and range:* scopes'
	);

	// Edit meal (simulating edits that invalidate undoCookCompletion) and re-cook with deductPantry: true -> leaves 500 g, not 0 g!
	const edited = upsertMeal(reopened, { ...reopened.meals[0]!, note: 'Extra basil on top' }, now);
	const recooked = completeMeal(
		edited,
		'meal-pasta',
		{ deductPantry: true, leftoverServings: 1 },
		new Date('2026-12-05T19:30:00Z')
	);
	assert.equal(recooked.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 500);

	// 2. Converting a cooked meal with pantryDeductions + retiredShopping into a note via upsertMeal restores stock and retired checked purchases
	const convertedToNote = upsertMeal(
		recooked,
		{
			id: 'meal-pasta',
			date: '2026-12-05',
			slot: 'Dinner',
			note: 'Went out for pizza instead'
		},
		now
	);
	const noteMeal = convertedToNote.meals.find((m) => m.id === 'meal-pasta')!;
	assert.equal(noteMeal.recipeId, undefined);
	assert.equal(noteMeal.completedAt, undefined);
	assert.equal(noteMeal.pantryDeductions, undefined);
	assert.equal(noteMeal.retiredShopping, undefined);
	assert.equal(convertedToNote.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 1_000);
	assert.equal(
		convertedToNote.shopping.filter((item) => item.checked && item.name === 'crushed tomatoes')
			.length,
		2
	);
});

test('reopenMeal and restoreReopenedMeal handle unit conversions, cleared-lot recreation, collection caps, unique IDs, legacy meals, and stale Undo guards', () => {
	const now = new Date('2026-12-05T18:00:00Z');
	const bake = recipe({
		id: 'bread-bake',
		title: 'Country Loaf',
		servings: 1,
		ingredients: [
			{ name: 'bread flour', quantity: 500, unit: 'g' },
			{ name: 'sea salt', quantity: 10, unit: 'g' }
		]
	});

	let current = state({
		recipes: [bake],
		pantry: [
			{ id: 'lot-flour', name: 'bread flour', quantity: 1_000, unit: 'g', category: 'Baking' },
			{ id: 'lot-salt', name: 'sea salt', quantity: 10, unit: 'g', category: 'Spices' }
		],
		meals: [{ id: 'm-bread', date: '2026-12-05', slot: 'Lunch', recipeId: bake.id, servings: 1 }],
		shopping: []
	});
	const cooked = completeMeal(current, 'm-bread', { deductPantry: true, leftoverServings: 0 }, now);
	const cookedSnapshot = cooked.meals[0]!;

	// Convert lot-flour to kg (0.5 kg) and clear depleted lot-salt before reopening
	const modifiedBeforeReopen = {
		...cooked,
		pantry: [
			{
				id: 'lot-flour',
				name: 'bread flour',
				quantity: 0.5,
				unit: 'kg',
				category: 'Baking',
				restockQuantity: 0.5
			}
		]
	};
	const reopened = reopenMeal(modifiedBeforeReopen, 'm-bread', now);
	const restoredFlour = reopened.pantry.find((p) => p.id === 'lot-flour')!;
	const recreatedSalt = reopened.pantry.find((p) => p.id === 'lot-salt')!;
	assert.equal(restoredFlour.quantity, 1);
	assert.equal(restoredFlour.unit, 'kg');
	assert.equal(restoredFlour.restockQuantity, 1);
	assert.equal(recreatedSalt.quantity, 10);
	assert.equal(recreatedSalt.unit, 'g');
	assert.equal(recreatedSalt.restockQuantity, 10);

	// restoreReopenedMeal guards Undo when pantry stock or checked shopping rows no longer cover the saved deductions
	const insufficientPantry = {
		...reopened,
		pantry: reopened.pantry.map((lot) => (lot.id === 'lot-salt' ? { ...lot, quantity: 4 } : lot))
	};
	assert.equal(restoreReopenedMeal(insufficientPantry, cookedSnapshot, now), insufficientPantry);

	// Cap enforcement: pantry <= 1,000, shopping <= 1,000, quantity <= 1,000,000, and unique IDs on collision
	const fullPantry = Array.from({ length: 1_000 }, (_, i) => ({
		id: i === 0 ? 'lot-salt' : `filler-p-${i}`,
		name: i === 0 ? 'olive oil' : `item-${i}`,
		quantity: 1_000_000,
		unit: 'g',
		category: 'Pantry'
	}));
	const fullShopping = Array.from({ length: 1_000 }, (_, i) =>
		shopping(i === 0 ? 'colliding-shop' : `filler-s-${i}`, `shop-${i}`, 1, 'g', false)
	);
	const cappedCooked = state({
		recipes: [bake],
		pantry: fullPantry,
		meals: [
			{
				...cookedSnapshot,
				pantryDeductions: [
					{ pantryId: 'lot-flour', name: 'item-1', quantity: 500, unit: 'g' },
					{ pantryId: 'lot-salt', name: 'sea salt', quantity: 10, unit: 'g' }
				],
				retiredShopping: [shopping('colliding-shop', 'sea salt', 10, 'g', true, 'week:2026-11-30')]
			}
		],
		shopping: fullShopping
	});
	const reopenedAtCap = reopenMeal(cappedCooked, 'm-bread', now);
	assert.ok(reopenedAtCap.pantry.length <= 1_000);
	assert.ok(reopenedAtCap.shopping.length <= 1_000);
	assert.equal(
		new Set(reopenedAtCap.pantry.map((item) => item.id)).size,
		reopenedAtCap.pantry.length
	);
	assert.equal(
		new Set(reopenedAtCap.shopping.map((item) => item.id)).size,
		reopenedAtCap.shopping.length
	);
	assert.equal(reopenedAtCap.pantry.find((item) => item.id === 'filler-p-1')?.quantity, 1_000_000);

	// Collision when below cap allocates unique IDs cleanly
	const collisionBelowCap = state({
		recipes: [bake],
		pantry: [{ id: 'lot-salt', name: 'olive oil', quantity: 1, unit: 'tbsp', category: 'Pantry' }],
		meals: [
			{
				...cookedSnapshot,
				pantryDeductions: [{ pantryId: 'lot-salt', name: 'sea salt', quantity: 10, unit: 'g' }],
				retiredShopping: [shopping('colliding-shop', 'sea salt', 10, 'g', true, 'week:2026-11-30')]
			}
		],
		shopping: [shopping('colliding-shop', 'olive oil', 1, 'tbsp', false)]
	});
	const reopenedCollision = reopenMeal(collisionBelowCap, 'm-bread', now);
	assert.equal(reopenedCollision.pantry.length, 2);
	assert.equal(
		new Set(reopenedCollision.pantry.map((item) => item.id)).size,
		reopenedCollision.pantry.length
	);
	assert.equal(reopenedCollision.shopping.length, 3);
	assert.equal(
		new Set(reopenedCollision.shopping.map((item) => item.id)).size,
		reopenedCollision.shopping.length
	);

	// Legacy stored completed meal without retiredShopping or deductPantry: false reopens cleanly
	const legacyNoDeductions = state({
		recipes: [bake],
		pantry: [
			{ id: 'lot-flour', name: 'bread flour', quantity: 500, unit: 'g', category: 'Baking' }
		],
		meals: [
			{
				id: 'm-legacy',
				date: '2026-12-05',
				slot: 'Dinner',
				recipeId: bake.id,
				servings: 1,
				completedAt: '2026-12-05T18:00:00.000Z'
			}
		],
		shopping: []
	});
	const reopenedLegacy = reopenMeal(legacyNoDeductions, 'm-legacy', now);
	assert.equal(reopenedLegacy.meals[0]?.completedAt, undefined);
	assert.equal(reopenedLegacy.pantry[0]?.quantity, 500);
});

test('filterShoppingItems matches normalized queries across names, notes, qualifiers, and dish titles including checked rows, while pinning active edits', () => {
	const chicken = recipe({
		id: 'r-chicken',
		title: 'Lemon-herb chicken & crispy potatoes',
		servings: 2,
		ingredients: [
			{ name: 'garlic', quantity: 5, unit: 'cloves', note: 'minced' },
			{ name: 'thyme', quantity: 2, unit: 'sprigs', note: 'fresh sprigs' }
		]
	});
	const toast = recipe({
		id: 'r-toast',
		title: 'Tomato butter beans with garlicky toast',
		servings: 2,
		ingredients: [{ name: 'sourdough bread', quantity: 2, unit: 'slices', note: 'thick-cut' }]
	});
	const recipesById = new Map([
		[chicken.id, chicken],
		[toast.id, toast]
	]);
	const meals: Meal[] = [
		{ id: 'm-1', date: '2026-12-08', slot: 'Dinner', recipeId: chicken.id, servings: 2 }
	];
	const items: ShoppingItem[] = [
		{
			id: 's-garlic',
			name: 'garlic',
			quantity: 5,
			unit: 'cloves',
			checked: false,
			note: 'Check firm organic bulbs',
			sourceKey: 'week:2026-12-07'
		},
		{
			id: 's-thyme-checked',
			name: 'thyme',
			quantity: 2,
			unit: 'sprigs',
			checked: true,
			sourceKey: 'week:2026-12-07'
		},
		{
			id: 's-bread',
			name: 'sourdough bread',
			quantity: 2,
			unit: 'slices',
			checked: false,
			sourceKey: 'recipe:r-toast'
		},
		{
			id: 's-powder',
			name: 'garlic powder',
			quantity: 1,
			unit: 'jar',
			checked: true
		}
	];
	const attributionIndex = createShoppingAttributionIndex(items, recipesById, meals);

	// Blank query returns exact same reference for Show all / all sources
	assert.equal(filterShoppingItems(items, 'all', 'all', { query: '   ' }), items);

	// Matches name, note, qualifier, and dish title (with case/whitespace normalization)
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'all', {
			query: '  GARLIC  ',
			recipesById,
			meals,
			attributionIndex
		}).map((item) => item.id),
		['s-garlic', 's-bread', 's-powder']
	);
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'all', {
			query: 'organic   bulbs',
			recipesById,
			meals,
			attributionIndex
		}).map((item) => item.id),
		['s-garlic']
	);
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'all', {
			query: 'thick-cut',
			recipesById,
			meals,
			attributionIndex
		}).map((item) => item.id),
		['s-bread']
	);

	// Checked meal-plan row still matches its dish title and qualifier during Show all search
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'all', {
			query: 'fresh sprigs',
			recipesById,
			meals,
			attributionIndex
		}).map((item) => item.id),
		['s-thyme-checked']
	);
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'all', {
			query: 'crispy potatoes',
			recipesById,
			meals,
			attributionIndex
		}).map((item) => item.id),
		['s-garlic', 's-thyme-checked']
	);

	// Hide purchased excludes checked matches
	assert.deepEqual(
		filterShoppingItems(items, 'unpurchased', 'all', {
			query: 'crispy potatoes',
			recipesById,
			meals,
			attributionIndex
		}).map((item) => item.id),
		['s-garlic']
	);

	// Pinned editing row stays visible during search when it matches purchase and source filters,
	// but is still excluded when hidden by purchase or source filters
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'all', {
			query: 'no-such-ingredient',
			recipesById,
			meals,
			attributionIndex,
			pinnedIds: ['s-bread']
		}).map((item) => item.id),
		['s-bread']
	);
	assert.deepEqual(
		filterShoppingItems(items, 'unpurchased', 'all', {
			query: 'no-such-ingredient',
			recipesById,
			meals,
			attributionIndex,
			pinnedIds: ['s-thyme-checked']
		}),
		[]
	);
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'week:2026-12-07', {
			query: 'no-such-ingredient',
			recipesById,
			meals,
			attributionIndex,
			pinnedIds: ['s-bread']
		}),
		[]
	);
});

test('sortShoppingItems supports unpurchased-first, case-insensitive name, raw order, and edit-row pinning', () => {
	const items: ShoppingItem[] = [
		shopping('a-checked', 'apples', 2, 'each', true),
		shopping('z-open', 'Zucchini', 1, 'each', false),
		shopping('b-open', 'basil', 1, 'bunch', false),
		shopping('m-checked', 'Milk', 1, 'L', true)
	];

	assert.deepEqual(
		sortShoppingItems(items, 'unpurchased-first').map((item) => item.id),
		['z-open', 'b-open', 'a-checked', 'm-checked']
	);
	assert.deepEqual(
		sortShoppingItems(items, 'name').map((item) => item.id),
		['b-open', 'z-open', 'a-checked', 'm-checked']
	);
	assert.deepEqual(
		sortShoppingItems(items, 'order').map((item) => item.id),
		['a-checked', 'z-open', 'b-open', 'm-checked']
	);

	// Pinning an actively edited row holds it at its pre-edit display index even after being checked or renamed
	const editedChecked = items.map((item) =>
		item.id === 'b-open' ? { ...item, name: 'zaatar', checked: true } : item
	);
	assert.deepEqual(
		sortShoppingItems(editedChecked, 'unpurchased-first', {
			pinnedRow: { id: 'b-open', index: 1 }
		}).map((item) => item.id),
		['z-open', 'b-open', 'a-checked', 'm-checked']
	);
	assert.deepEqual(
		sortShoppingItems(editedChecked, 'name', {
			pinnedRow: { id: 'b-open', index: 0 }
		}).map((item) => item.id),
		['b-open', 'z-open', 'a-checked', 'm-checked']
	);

	// Out-of-bounds pinned index clamps safely to list end
	assert.deepEqual(
		sortShoppingItems(items, 'name', {
			pinnedRow: { id: 'b-open', index: 99 }
		}).map((item) => item.id),
		['z-open', 'a-checked', 'm-checked', 'b-open']
	);
});

test('filterShoppingItems alwaysVisibleIds bypasses source, status, and search filters for pinned quick-added items', () => {
	const items: ShoppingItem[] = [
		{
			id: 's-spinach',
			name: 'spinach',
			quantity: 1,
			unit: 'bunch',
			checked: false,
			sourceKey: 'recipe:r-pasta'
		},
		{
			id: 's-basil',
			name: 'basil',
			quantity: 1,
			unit: 'bunch',
			checked: false
		},
		{
			id: 's-checked-basil',
			name: 'dried basil',
			quantity: 1,
			unit: 'jar',
			checked: true
		}
	];

	// Manual item bypasses non-manual source filter when in alwaysVisibleIds
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'recipe:r-pasta', {
			alwaysVisibleIds: ['s-basil']
		}).map((item) => item.id),
		['s-spinach', 's-basil']
	);

	// Manual item bypasses search query, status filter, and source filter together
	assert.deepEqual(
		filterShoppingItems(items, 'unpurchased', 'recipe:r-pasta', {
			query: 'spinach',
			alwaysVisibleIds: ['s-basil', 's-checked-basil']
		}).map((item) => item.id),
		['s-spinach', 's-basil', 's-checked-basil']
	);

	// Empty query with source filter still returns only matching source items when alwaysVisibleIds is empty
	assert.deepEqual(
		filterShoppingItems(items, 'all', 'recipe:r-pasta', {
			alwaysVisibleIds: []
		}).map((item) => item.id),
		['s-spinach']
	);
});

test('movePurchasesToPantry with selectedIds moves only matching checked items and refreshes active scopes once', () => {
	const now = new Date('2026-12-07T12:00:00Z');
	const soup = recipe({
		id: 'soup',
		title: 'Tomato soup',
		servings: 2,
		ingredients: [
			{ name: 'tomatoes', quantity: 4, unit: 'piece' },
			{ name: 'onion', quantity: 1, unit: 'piece' }
		]
	});
	const state: AppState = {
		...createInitialState(),
		recipes: [soup],
		meals: [],
		pantry: [],
		shopping: [
			{
				id: 's-tomato',
				name: 'tomatoes',
				quantity: 4,
				unit: 'piece',
				checked: true,
				sourceKey: 'recipe:soup'
			},
			{
				id: 's-onion',
				name: 'onion',
				quantity: 1,
				unit: 'piece',
				checked: false,
				sourceKey: 'recipe:soup'
			},
			{
				id: 's-manual-checked',
				name: 'basil',
				quantity: 1,
				unit: 'bunch',
				checked: true
			}
		]
	};

	let seq = 0;
	const updated = movePurchasesToPantry(state, now, () => `lot-${++seq}`, ['s-tomato']);

	// Only selected checked tomato moved to pantry; unchecked onion stays; unselected checked basil stays
	assert.deepEqual(
		updated.pantry.map((item) => ({ name: item.name, quantity: item.quantity })),
		[{ name: 'tomatoes', quantity: 4 }]
	);
	assert.deepEqual(
		updated.shopping.map((item) => ({ id: item.id, checked: item.checked })),
		[
			{ id: 's-onion', checked: false },
			{ id: 's-manual-checked', checked: true }
		]
	);
});

test('restockExpiredPantryItems handles single and bulk restock, deduplication, fresh sibling coverage, and MAX_SHOPPING_ITEMS overflow', () => {
	const now = new Date(2026, 11, 8, 12);
	let seq = 0;
	const createId = () => `exp-shop-${++seq}`;

	const initialPantry: Ingredient[] = [
		{
			id: 'exp-yogurt',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy & eggs',
			expires: '2026-12-03',
			restockQuantity: 2
		},
		{
			id: 'exp-spinach',
			name: 'Baby spinach',
			quantity: 2,
			unit: 'bag',
			category: 'Produce',
			expires: '2026-12-04'
		},
		{
			id: 'exp-milk-old',
			name: 'Whole milk',
			quantity: 1,
			unit: 'carton',
			category: 'Dairy & eggs',
			expires: '2026-12-01'
		},
		{
			id: 'fresh-milk-new',
			name: 'Whole milk',
			quantity: 1,
			unit: 'carton',
			category: 'Dairy & eggs',
			expires: '2026-12-20'
		},
		{
			id: 'exp-garlic',
			name: 'Garlic',
			quantity: 3,
			unit: 'clove',
			category: 'Produce',
			expires: '2026-12-02'
		},
		{
			id: 'exp-broth',
			name: 'Chicken broth',
			quantity: 4,
			unit: 'cup',
			category: 'Canned goods',
			expires: '2026-12-01'
		},
		{
			id: 'soon-lemon',
			name: 'Lemon',
			quantity: 2,
			unit: 'piece',
			category: 'Produce',
			expires: '2026-12-09'
		},
		{
			id: 'depleted-expired',
			name: 'Heavy cream',
			quantity: 0,
			unit: 'cup',
			category: 'Dairy & eggs',
			expires: '2026-12-01'
		}
	];
	const initialShopping: ShoppingItem[] = [
		{
			id: 'shop-garlic',
			name: 'Garlic',
			quantity: 1,
			unit: 'clove',
			checked: false
		},
		{
			id: 'shop-broth-scoped',
			name: 'Chicken broth',
			quantity: 2,
			unit: 'cup',
			checked: false,
			sourceKey: 'week:2026-12-07'
		}
	];

	// 1. Single-row expired restock uses restockQuantity (2 tub) and leaves other expired lots alone
	const single = restockExpiredPantryItems(
		initialPantry,
		initialShopping,
		['exp-yogurt'],
		createId,
		now
	);
	assert.equal(single.restockedCount, 1);
	assert.equal(single.addedCount, 1);
	assert.equal(
		single.pantry.some((item) => item.id === 'exp-yogurt'),
		false
	);
	assert.equal(
		single.pantry.some((item) => item.id === 'exp-spinach'),
		true
	);
	const addedYogurt = single.shopping.find((item) => item.name === 'Greek yogurt');
	assert.ok(addedYogurt);
	assert.equal(addedYogurt.quantity, 2);
	assert.equal(addedYogurt.unit, 'tub');
	assert.equal(addedYogurt.category, 'Dairy & eggs');

	// 2. Bulk expired restock:
	// - exp-spinach -> added with lot quantity (2 bag)
	// - exp-milk-old -> removed without duplicating shopping entry because fresh-milk-new is in stock
	// - exp-garlic -> deduplicated against existing unchecked manual shopping item (not duplicated)
	// - exp-broth -> raises scoped shopping floor to 4 cup without duplicating
	// - soon-lemon, fresh-milk-new, depleted-expired -> untouched
	const bulk = restockExpiredPantryItems(single.pantry, single.shopping, undefined, createId, now);
	assert.equal(bulk.restockedCount, 4);
	assert.equal(bulk.addedCount, 1);
	assert.deepEqual(
		bulk.pantry.map((item) => item.id),
		['fresh-milk-new', 'soon-lemon', 'depleted-expired']
	);
	assert.equal(
		bulk.shopping.some((item) => item.name === 'Whole milk'),
		false
	);
	assert.equal(bulk.shopping.filter((item) => item.name === 'Garlic').length, 1);
	const addedSpinach = bulk.shopping.find((item) => item.name === 'Baby spinach');
	assert.ok(addedSpinach);
	assert.equal(addedSpinach.quantity, 2);
	assert.equal(addedSpinach.unit, 'bag');
	const scopedBroth = bulk.shopping.find((item) => item.id === 'shop-broth-scoped');
	assert.equal(scopedBroth?.quantity, 4);
	assert.equal(scopedBroth?.restockQuantity, 4);

	// 3. MAX_SHOPPING_ITEMS overflow keeps overflow expired lots in pantry instead of dropping them
	const fullShopping: ShoppingItem[] = Array.from({ length: 999 }, (_, index) => ({
		id: `full-${index}`,
		name: `Existing item ${index}`,
		quantity: 1,
		unit: 'piece',
		checked: false
	}));
	const overflowPantry: Ingredient[] = [
		{
			id: 'exp-1',
			name: 'Expired alpha',
			quantity: 1,
			unit: 'piece',
			category: 'Produce',
			expires: '2026-12-01'
		},
		{
			id: 'exp-2',
			name: 'Expired beta',
			quantity: 1,
			unit: 'piece',
			category: 'Produce',
			expires: '2026-12-02'
		}
	];
	const capped = restockExpiredPantryItems(overflowPantry, fullShopping, undefined, createId, now);
	assert.equal(capped.restockedCount, 1);
	assert.equal(capped.addedCount, 1);
	assert.equal(capped.shopping.length, 1_000);
	assert.deepEqual(
		capped.pantry.map((item) => item.id),
		['exp-2']
	);
});

test('discardExpiredPantryItems removes selected or all expired in-stock lots while preserving fresh, soon, and depleted rows', () => {
	const now = new Date(2026, 11, 8, 12);
	const pantryList: Ingredient[] = [
		{
			id: 'exp-1',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy & eggs',
			expires: '2026-12-03'
		},
		{
			id: 'exp-2',
			name: 'Baby spinach',
			quantity: 1,
			unit: 'bag',
			category: 'Produce',
			expires: '2026-12-04'
		},
		{
			id: 'fresh-1',
			name: 'Chickpeas',
			quantity: 2,
			unit: 'can',
			category: 'Canned goods'
		},
		{
			id: 'soon-1',
			name: 'Cilantro',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce',
			expires: '2026-12-09'
		},
		{
			id: 'depleted-past',
			name: 'Cream',
			quantity: 0,
			unit: 'cup',
			category: 'Dairy & eggs',
			expires: '2026-12-01'
		}
	];

	const single = discardExpiredPantryItems(pantryList, ['exp-1'], now);
	assert.equal(single.discardedCount, 1);
	assert.deepEqual(
		single.pantry.map((item) => item.id),
		['exp-2', 'fresh-1', 'soon-1', 'depleted-past']
	);

	const bulk = discardExpiredPantryItems(pantryList, undefined, now);
	assert.equal(bulk.discardedCount, 2);
	assert.deepEqual(
		bulk.pantry.map((item) => item.id),
		['fresh-1', 'soon-1', 'depleted-past']
	);
});

test('restockSelectedPantryItems deduplicates compatible shopping entries and keeps selected items in pantry', () => {
	const now = new Date(2026, 11, 8, 12);
	const pantryList: Ingredient[] = [
		{
			id: 'p-chickpeas',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can',
			category: 'Canned goods',
			sample: true
		},
		{
			id: 'p-yogurt',
			name: 'Greek yogurt',
			quantity: 500,
			unit: 'g',
			category: 'Dairy & eggs'
		},
		{
			id: 'p-rice-depleted',
			name: 'brown rice',
			quantity: 0,
			restockQuantity: 1,
			unit: 'kg',
			category: 'Grains'
		},
		{
			id: 'p-milk-a',
			name: 'milk',
			quantity: 250,
			unit: 'ml',
			category: 'Dairy & eggs'
		},
		{
			id: 'p-milk-b',
			name: 'milk',
			quantity: 1,
			unit: 'l',
			category: 'Dairy & eggs'
		}
	];
	const existingShopping: ShoppingItem[] = [
		{
			id: 'shop-yogurt',
			name: 'Greek yogurt',
			quantity: 200,
			unit: 'g',
			checked: false
		},
		{
			id: 'shop-scoped-rice',
			name: 'brown rice',
			quantity: 0.5,
			unit: 'kg',
			checked: false,
			sourceKey: 'week:2026-12-07'
		}
	];

	const empty = restockSelectedPantryItems(pantryList, existingShopping, [], () => 'unused', now);
	assert.equal(empty.restockedCount, 0);
	assert.equal(empty.addedCount, 0);
	assert.equal(empty.pantry.length, pantryList.length);
	assert.equal(empty.shopping.length, existingShopping.length);

	let seq = 0;
	const result = restockSelectedPantryItems(
		pantryList,
		existingShopping,
		['p-chickpeas', 'p-yogurt', 'p-rice-depleted', 'p-milk-a', 'p-milk-b'],
		() => `gen-${++seq}`,
		now
	);
	assert.equal(result.restockedCount, 5);
	assert.equal(result.addedCount, 2);
	// All selected items (including in-stock and depleted) remain in the pantry
	assert.deepEqual(
		result.pantry.map((item) => item.id),
		['p-chickpeas', 'p-yogurt', 'p-rice-depleted', 'p-milk-a', 'p-milk-b']
	);
	// Chickpeas added once, milk deduplicated across 250 ml and 1 l (max 1000 ml = 1 l)
	const addedChickpeas = result.shopping.find((item) => item.name === 'chickpeas');
	assert.equal(addedChickpeas?.quantity, 2);
	assert.equal(addedChickpeas?.unit, 'can');
	assert.equal(addedChickpeas?.sample, true);
	const addedMilk = result.shopping.filter((item) => item.name === 'milk');
	assert.equal(addedMilk.length, 1);
	assert.equal(addedMilk[0]?.quantity, 1000);
	assert.equal(addedMilk[0]?.unit, 'ml');
	// Existing unscoped Greek yogurt is deduplicated without adding a duplicate row, and gets category backfilled
	const yogurtRows = result.shopping.filter((item) => item.name === 'Greek yogurt');
	assert.equal(yogurtRows.length, 1);
	assert.equal(yogurtRows[0]?.category, 'Dairy & eggs');
	// Scoped brown rice gets its restock floor raised to 1 kg
	const riceRow = result.shopping.find((item) => item.id === 'shop-scoped-rice');
	assert.equal(riceRow?.quantity, 1);
	assert.equal(riceRow?.restockQuantity, 1);
});

test('recategorizePantryItems normalizes to trimmed 100-char categories and promotes sample rows', () => {
	const pantryList: Ingredient[] = [
		{
			id: 'p-1',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can',
			category: 'Canned goods',
			sample: true
		},
		{
			id: 'p-2',
			name: 'oats',
			quantity: 500,
			unit: 'g',
			category: 'Grains'
		}
	];
	const blank = recategorizePantryItems(pantryList, ['p-1'], '   ');
	assert.equal(blank.updatedCount, 0);

	const longCategory = `  ${'A'.repeat(120)}  `;
	const moved = recategorizePantryItems(pantryList, ['p-1', 'p-2'], longCategory);
	assert.equal(moved.updatedCount, 2);
	assert.equal(moved.pantry[0]?.category.length, 100);
	assert.equal(moved.pantry[0]?.sample, undefined);
	assert.equal(moved.pantry[1]?.category, 'A'.repeat(100));

	const same = recategorizePantryItems(moved.pantry, ['p-2'], 'A'.repeat(100));
	assert.equal(same.updatedCount, 0);
});

test('setPantryItemsStock preserves restockQuantity baselines when marking out of stock and restores them when marking in stock', () => {
	const pantryList: Ingredient[] = [
		{
			id: 'p-1',
			name: 'Greek yogurt',
			quantity: 500,
			unit: 'g',
			category: 'Dairy & eggs',
			sample: true
		},
		{
			id: 'p-2',
			name: 'brown rice',
			quantity: 0,
			restockQuantity: 2,
			unit: 'kg',
			category: 'Grains',
			expires: '2026-12-05'
		},
		{
			id: 'p-3',
			name: 'olive oil',
			quantity: 0,
			unit: 'tbsp',
			expires: '2026-12-20',
			category: 'Oils'
		}
	];

	const markedOut = setPantryItemsStock(pantryList, ['p-1', 'p-2'], false);
	assert.equal(markedOut.updatedCount, 1);
	assert.equal(markedOut.pantry[0]?.quantity, 0);
	assert.equal(markedOut.pantry[0]?.restockQuantity, 500);
	assert.equal(markedOut.pantry[0]?.sample, undefined);
	assert.equal(markedOut.pantry[1]?.quantity, 0);

	const markedIn = setPantryItemsStock(
		markedOut.pantry,
		['p-1', 'p-2', 'p-3'],
		true,
		new Date('2026-12-12T12:00:00Z')
	);
	assert.equal(markedIn.updatedCount, 3);
	assert.equal(markedIn.pantry[0]?.quantity, 500);
	assert.equal(markedIn.pantry[0]?.restockQuantity, 500);
	assert.equal(markedIn.pantry[1]?.quantity, 2);
	assert.equal(markedIn.pantry[1]?.restockQuantity, 2);
	assert.equal(markedIn.pantry[1]?.expires, undefined);
	assert.ok((markedIn.pantry[2]?.quantity ?? 0) > 0);
	assert.equal(markedIn.pantry[2]?.expires, '2026-12-20');
});

test('deletePantryItems removes only selected ids and reports deletedCount', () => {
	const pantryList: Ingredient[] = [
		{ id: 'p-1', name: 'chickpeas', quantity: 1, unit: 'can', category: 'Canned goods' },
		{ id: 'p-2', name: 'Greek yogurt', quantity: 500, unit: 'g', category: 'Dairy & eggs' },
		{ id: 'p-3', name: 'brown rice', quantity: 1, unit: 'kg', category: 'Grains' }
	];
	const result = deletePantryItems(pantryList, ['p-1', 'p-3', 'missing']);
	assert.equal(result.deletedCount, 2);
	assert.deepEqual(
		result.pantry.map((item) => item.id),
		['p-2']
	);
});

test('deleteRecipes removes multiple recipes, meals, ratings, recipe shopping scopes, and refreshes meal-plan scopes once', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const week1Scope = 'week:2026-10-19';
	const week2Scope = 'week:2026-10-26';
	const soupRecipe: Recipe = {
		id: 'soup',
		title: 'Tomato Soup',
		description: 'Warm soup',
		image: '',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'American',
		tags: ['Warm'],
		ingredients: [{ name: 'tomatoes', quantity: 4, unit: 'piece' }],
		steps: ['Simmer'],
		nutrition: {
			calories: 250,
			fat: 8,
			saturatedFat: 2,
			sodium: 400,
			carbs: 30,
			fiber: 4,
			sugar: 8,
			protein: 8
		},
		saved: true,
		rating: 5
	};
	const tacosRecipe: Recipe = {
		id: 'tacos',
		title: 'Black Bean Tacos',
		description: 'Crispy tacos',
		image: '',
		time: 25,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Mexican',
		tags: ['Quick'],
		ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }],
		steps: ['Assemble'],
		nutrition: {
			calories: 420,
			fat: 14,
			saturatedFat: 3,
			sodium: 520,
			carbs: 54,
			fiber: 10,
			sugar: 4,
			protein: 16
		},
		saved: true,
		rating: 4
	};
	const pastaRecipe: Recipe = {
		id: 'pasta',
		title: 'Garlic Pasta',
		description: 'Simple pasta',
		image: '',
		time: 15,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['Quick'],
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }],
		steps: ['Boil'],
		nutrition: {
			calories: 500,
			fat: 12,
			saturatedFat: 2,
			sodium: 300,
			carbs: 80,
			fiber: 4,
			sugar: 3,
			protein: 15
		},
		saved: true,
		rating: 5
	};

	const baseState: AppState = {
		...createNewUserState(),
		recipes: [soupRecipe, tacosRecipe, pastaRecipe],
		meals: [
			{
				id: 'm-soup-planned',
				date: '2026-10-20',
				slot: 'Lunch',
				recipeId: 'soup',
				servings: 2
			},
			{
				id: 'm-soup-cooked',
				date: '2026-10-18',
				slot: 'Dinner',
				recipeId: 'soup',
				servings: 2,
				completedAt: '2026-10-18T19:00:00Z'
			},
			{
				id: 'm-tacos-planned',
				date: '2026-10-27',
				slot: 'Dinner',
				recipeId: 'tacos',
				servings: 2
			},
			{
				id: 'm-pasta-planned',
				date: '2026-10-21',
				slot: 'Dinner',
				recipeId: 'pasta',
				servings: 2
			}
		],
		preferences: {
			...createNewUserState().preferences,
			ratings: {
				soup: 5,
				tacos: 4,
				pasta: 5
			}
		},
		shopping: [
			{
				id: 'shop-recipe-soup',
				name: 'tomatoes',
				quantity: 4,
				unit: 'piece',
				checked: false,
				category: 'Produce',
				sourceKey: 'recipe:soup'
			},
			{
				id: 'shop-recipe-tacos',
				name: 'black beans',
				quantity: 1,
				unit: 'can',
				checked: false,
				category: 'Canned goods',
				sourceKey: 'recipe:tacos'
			},
			{
				id: 'shop-recipe-pasta',
				name: 'spaghetti',
				quantity: 200,
				unit: 'g',
				checked: false,
				category: 'Grains',
				sourceKey: 'recipe:pasta'
			},
			{
				id: 'shop-w1-tomatoes',
				name: 'tomatoes',
				quantity: 4,
				unit: 'piece',
				checked: false,
				category: 'Produce',
				sourceKey: week1Scope
			},
			{
				id: 'shop-w1-pasta',
				name: 'spaghetti',
				quantity: 200,
				unit: 'g',
				checked: false,
				category: 'Grains',
				sourceKey: week1Scope
			},
			{
				id: 'shop-w2-beans',
				name: 'black beans',
				quantity: 1,
				unit: 'can',
				checked: false,
				category: 'Canned goods',
				sourceKey: week2Scope
			},
			{
				id: 'shop-manual',
				name: 'olive oil',
				quantity: 1,
				unit: 'bottle',
				checked: false,
				category: 'Oils & condiments'
			}
		],
		dismissedShopping: {
			'recipe:soup': { 'produce|tomatoes|piece': true },
			'recipe:tacos': { 'canned goods|black beans|can': true },
			'recipe:pasta': { 'grains|spaghetti|g': true }
		}
	};

	const emptyResult = deleteRecipes(baseState, ['missing'], now);
	assert.equal(emptyResult.state, baseState);
	assert.equal(emptyResult.deletedCount, 0);
	assert.equal(emptyResult.impactedMealCount, 0);

	const result = deleteRecipes(baseState, ['soup', 'tacos', 'missing'], now);
	assert.equal(result.deletedCount, 2);
	assert.equal(result.impactedMealCount, 3);
	assert.deepEqual(
		result.state.recipes.map((item) => item.id),
		['pasta']
	);
	assert.deepEqual(
		result.state.meals.map((meal) => meal.id),
		['m-pasta-planned']
	);
	assert.deepEqual(result.state.preferences.ratings, { pasta: 5 });
	assert.deepEqual(
		result.state.shopping.map((item) => ({ name: item.name, sourceKey: item.sourceKey })),
		[
			{ name: 'spaghetti', sourceKey: 'recipe:pasta' },
			{ name: 'olive oil', sourceKey: undefined },
			{ name: 'spaghetti', sourceKey: week1Scope }
		]
	);
	assert.deepEqual(result.state.dismissedShopping, {
		'recipe:pasta': { 'grains|spaghetti|g': true }
	});
});

test('listShoppingStores, resolveShoppingStoreFilter, filterShoppingItems, and normalizeShoppingItem handle case-insensitive store views', () => {
	const shopping: AppState['shopping'] = [
		{
			id: 's-1',
			name: 'Olive oil',
			quantity: 1,
			unit: 'bottle',
			checked: false,
			store: 'Costco',
			sourceKey: 'week:2026-12-07',
			requirementKey: 'oils|olive oil|bottle'
		},
		{
			id: 's-2',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			checked: true,
			store: 'costco'
		},
		{
			id: 's-3',
			name: 'Sourdough',
			quantity: 1,
			unit: 'loaf',
			checked: false,
			store: "Trader Joe's"
		},
		{
			id: 's-4',
			name: 'Lemons',
			quantity: 3,
			unit: 'piece',
			checked: false
		}
	];

	const stores = workflowsMod.listShoppingStores(shopping);
	assert.deepEqual(stores, [
		{ key: 'all', label: 'All stores', count: 4, remainingCount: 3 },
		{ key: 'costco', label: 'Costco', count: 2, remainingCount: 1 },
		{ key: "trader joe's", label: "Trader Joe's", count: 1, remainingCount: 1 },
		{
			key: workflowsMod.UNASSIGNED_SHOPPING_STORE,
			label: 'Unassigned',
			count: 1,
			remainingCount: 1
		}
	]);

	// Case-insensitive filtering merges Costco and costco
	const costcoItems = filterShoppingItems(shopping, 'all', 'all', { storeFilter: 'Costco' });
	assert.deepEqual(
		costcoItems.map((i) => i.id),
		['s-1', 's-2']
	);
	const unassignedItems = filterShoppingItems(shopping, 'all', 'all', {
		storeFilter: workflowsMod.UNASSIGNED_SHOPPING_STORE
	});
	assert.deepEqual(
		unassignedItems.map((i) => i.id),
		['s-4']
	);

	// Editing store updates store without changing sourceKey or requirementKey
	normalizeShoppingItem(shopping[0]!, {
		name: shopping[0]!.name,
		quantity: shopping[0]!.quantity,
		unit: shopping[0]!.unit,
		store: '  Whole Foods  '
	});
	assert.equal(shopping[0]!.store, 'Whole Foods');
	assert.equal(shopping[0]!.sourceKey, 'week:2026-12-07');
	assert.equal(shopping[0]!.requirementKey, 'oils|olive oil|bottle');
	assert.equal(shopping[0]!.customized, undefined);

	// Removing all items from a store resets resolveShoppingStoreFilter back to 'all'
	const remainingAfterClear = shopping.filter(
		(item) => workflowsMod.normalizeShoppingStoreKey(item.store) !== 'costco'
	);
	assert.equal(workflowsMod.resolveShoppingStoreFilter(remainingAfterClear, 'costco'), 'all');
	assert.equal(
		workflowsMod.resolveShoppingStoreFilter(remainingAfterClear, "trader joe's"),
		"trader joe's"
	);
});

test('inline refill of depleted expired pantry item retires checked shopping rows, enters usable pantry index, and supports snapshot undo rollback', () => {
	const now = new Date(2026, 11, 10, 12, 0, 0);
	const initialPantry: Ingredient[] = [
		{
			id: 'milk-1',
			name: 'Milk',
			quantity: 0,
			unit: 'carton',
			category: 'Dairy & eggs',
			restockQuantity: 1,
			expires: '2026-12-04'
		},
		{
			id: 'cheese-1',
			name: 'Cheddar',
			quantity: 1,
			unit: 'block',
			category: 'Dairy & eggs',
			expires: '2026-12-01'
		}
	];
	const initialShopping: ShoppingItem[] = [
		{
			id: 'shop-milk',
			name: 'Milk',
			quantity: 1,
			unit: 'carton',
			checked: true,
			category: 'Dairy & eggs'
		},
		{
			id: 'shop-cheese',
			name: 'Cheddar',
			quantity: 1,
			unit: 'block',
			checked: true,
			category: 'Dairy & eggs'
		}
	];

	// Snapshot before mutation (mirrors applyPantryShoppingMutation undo snapshot)
	const snapshotPantry = JSON.parse(JSON.stringify(initialPantry)) as Ingredient[];
	const snapshotShopping = JSON.parse(JSON.stringify(initialShopping)) as ShoppingItem[];

	// Before refill: neither depleted milk nor expired cheddar is usable
	assert.equal(indexUsablePantry(initialPantry, now).size, 0);
	assert.deepEqual(
		filterPantryItems(initialPantry, { stock: 'out-of-stock' }, now).map((item) => item.id),
		['milk-1']
	);

	// 1. Refilling depleted milk via togglePantryItemStock clears expired date, retires checked milk shopping row, and enters usable pantry
	const refilledPantry = togglePantryItemStock(initialPantry, 'milk-1', now);
	const refilledMilk = refilledPantry.find((item) => item.id === 'milk-1')!;
	assert.equal(refilledMilk.quantity, 1);
	assert.equal(refilledMilk.expires, undefined);

	const addedMilk = addedNonExpiredPantryItem(initialPantry[0], refilledMilk, now);
	assert.ok(addedMilk);
	assert.equal(addedMilk.quantity, 1);
	assert.equal(addedMilk.expires, undefined);

	const shoppingAfterMilkRefill = retireCheckedShoppingItems(initialShopping, [addedMilk], now);
	assert.deepEqual(
		shoppingAfterMilkRefill.map((item) => item.id),
		['shop-cheese']
	);
	const usableAfterRefill = indexUsablePantry(refilledPantry, now);
	assert.equal(usableAfterRefill.size, 1);
	assert.equal(usableAfterRefill.has(`milk\u0000${domainUnitInfo('carton').dimension}`), true);
	assert.deepEqual(
		filterPantryItems(refilledPantry, { stock: 'out-of-stock' }, now).map((item) => item.id),
		[]
	);

	// 2. Refilling depleted milk via adjustPantryItemQuantity (+1) behaves identically
	const steppedPantry = adjustPantryItemQuantity(initialPantry, 'milk-1', 1, now);
	const steppedMilk = steppedPantry.find((item) => item.id === 'milk-1')!;
	assert.equal(steppedMilk.quantity, 1);
	assert.equal(steppedMilk.expires, undefined);
	const addedSteppedMilk = addedNonExpiredPantryItem(initialPantry[0], steppedMilk, now);
	assert.ok(addedSteppedMilk);
	assert.deepEqual(
		retireCheckedShoppingItems(initialShopping, [addedSteppedMilk], now).map((item) => item.id),
		['shop-cheese']
	);

	// 3. Incrementing an already in-stock expired item preserves expires and does not retire checked shopping
	const steppedCheesePantry = adjustPantryItemQuantity(initialPantry, 'cheese-1', 1, now);
	const steppedCheese = steppedCheesePantry.find((item) => item.id === 'cheese-1')!;
	assert.equal(steppedCheese.quantity, 2);
	assert.equal(steppedCheese.expires, '2026-12-01');
	assert.equal(addedNonExpiredPantryItem(initialPantry[1], steppedCheese, now), undefined);

	// 4. Undo rollback restores prior depleted row, its expired date, and the checked shopping item
	const restoredPantry = snapshotPantry;
	const restoredShopping = snapshotShopping;
	assert.equal(restoredPantry[0]?.quantity, 0);
	assert.equal(restoredPantry[0]?.expires, '2026-12-04');
	assert.deepEqual(
		restoredShopping.map((item) => item.id),
		['shop-milk', 'shop-cheese']
	);
	assert.equal(indexUsablePantry(restoredPantry, now).size, 0);
});

test('storage location helpers canonicalize, filter, search, list, group, and sort pantry items', () => {
	assert.deepEqual(CANONICAL_PANTRY_LOCATIONS, [
		'Fridge',
		'Freezer',
		'Pantry',
		'Countertop',
		'Spice rack'
	]);
	assert.equal(canonicalizePantryLocation('fridge'), 'Fridge');
	assert.equal(canonicalizePantryLocation('  Deep   Freezer '), 'Freezer');
	assert.equal(canonicalizePantryLocation('cupboard'), 'Pantry');
	assert.equal(canonicalizePantryLocation('counter'), 'Countertop');
	assert.equal(canonicalizePantryLocation('spice cabinet'), 'Spice rack');
	assert.equal(canonicalizePantryLocation('Garage shelf'), 'Garage shelf');
	assert.equal(canonicalizePantryLocation('   '), undefined);
	assert.equal(canonicalizePantryLocation(undefined), undefined);

	const normalizedDraft = normalizePantryDraft({
		quantity: 2,
		unit: 'can',
		category: 'Canned goods',
		location: '  cupboard ',
		expires: ''
	});
	assert.equal(normalizedDraft.location, 'Pantry');

	const clearedDraft = normalizePantryDraft({
		quantity: 2,
		unit: 'can',
		category: 'Canned goods',
		location: '   ',
		expires: ''
	});
	assert.equal('location' in clearedDraft, false);

	const now = new Date('2026-06-01T12:00:00Z');
	const items: Ingredient[] = [
		{
			id: 'oil',
			name: 'Olive oil',
			quantity: 1,
			unit: 'bottle',
			category: 'Oils & condiments',
			location: 'Pantry'
		},
		{
			id: 'yogurt',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy & eggs',
			location: 'Fridge',
			expires: '2026-06-03'
		},
		{
			id: 'spinach',
			name: 'Spinach',
			quantity: 0,
			unit: 'bag',
			category: 'Produce',
			location: 'Fridge'
		},
		{
			id: 'berries',
			name: 'Frozen berries',
			quantity: 1,
			unit: 'bag',
			category: 'Produce',
			location: 'Freezer'
		},
		{
			id: 'wine',
			name: 'Cooking wine',
			quantity: 1,
			unit: 'bottle',
			category: 'Oils & condiments',
			location: 'Cellar'
		},
		{
			id: 'salt',
			name: 'Sea salt',
			quantity: 1,
			unit: 'box',
			category: 'Spices'
		}
	];

	// listPantryLocations orders canonical locations first, then custom, then Unassigned last.
	assert.deepEqual(listPantryLocations(items), [
		{ key: 'fridge', label: 'Fridge', count: 2 },
		{ key: 'freezer', label: 'Freezer', count: 1 },
		{ key: 'pantry', label: 'Pantry', count: 1 },
		{ key: 'cellar', label: 'Cellar', count: 1 },
		{ key: 'unassigned', label: 'Unassigned', count: 1 }
	]);
	assert.deepEqual(listPantryLocations([]), []);

	// filterPantryItems composes location with stock, expiry, category, and text search.
	assert.deepEqual(
		filterPantryItems(items, { location: 'Fridge' }, now).map((i) => i.id),
		['yogurt', 'spinach']
	);
	assert.deepEqual(
		filterPantryItems(items, { location: 'Fridge', stock: 'in-stock', expiry: 'soon' }, now).map(
			(i) => i.id
		),
		['yogurt']
	);
	assert.deepEqual(
		filterPantryItems(items, { location: 'Unassigned' }, now).map((i) => i.id),
		['salt']
	);
	assert.deepEqual(
		filterPantryItems(items, { query: 'cellar' }, now).map((i) => i.id),
		['wine']
	);

	// groupPantryByLocation groups untagged items under Unassigned last and sorts items inside.
	const groups = groupPantryByLocation(items);
	assert.deepEqual(
		groups.map((g) => ({ key: g.key, label: g.label, ids: g.items.map((i) => i.id) })),
		[
			{ key: 'fridge', label: 'Fridge', ids: ['yogurt', 'spinach'] },
			{ key: 'freezer', label: 'Freezer', ids: ['berries'] },
			{ key: 'pantry', label: 'Pantry', ids: ['oil'] },
			{ key: 'cellar', label: 'Cellar', ids: ['wine'] },
			{ key: 'unassigned', label: 'Unassigned', ids: ['salt'] }
		]
	);

	assert.deepEqual(
		sortPantryItems(items, 'location').map((i) => i.id),
		['yogurt', 'spinach', 'berries', 'oil', 'wine', 'salt']
	);
});

test('isPantryItemLowStock, summarizePantryStock, and filterPantryItems classify only non-expired in-stock items below minQuantity', () => {
	const now = new Date(2026, 10, 21, 12, 0);
	const items: Ingredient[] = [
		{
			id: 'oil-low',
			name: 'Olive oil',
			quantity: 200,
			minQuantity: 500,
			unit: 'ml',
			category: 'Oils & condiments'
		},
		{
			id: 'beans-low-soon',
			name: 'Chickpeas',
			quantity: 1,
			minQuantity: 3,
			unit: 'can',
			category: 'Canned goods',
			expires: '2026-11-23'
		},
		{
			id: 'rice-ok',
			name: 'Jasmine rice',
			quantity: 500,
			minQuantity: 500,
			unit: 'g',
			category: 'Grains'
		},
		{
			id: 'milk-expired',
			name: 'Whole milk',
			quantity: 200,
			minQuantity: 1000,
			unit: 'ml',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		},
		{
			id: 'flour-depleted',
			name: 'Flour',
			quantity: 0,
			minQuantity: 500,
			unit: 'g',
			category: 'Baking'
		},
		{
			id: 'salt-no-min',
			name: 'Sea salt',
			quantity: 1,
			unit: 'jar',
			category: 'Spices'
		}
	];

	assert.equal(isPantryItemLowStock(items[0]!, now), true);
	assert.equal(isPantryItemLowStock(items[1]!, now), true);
	assert.equal(isPantryItemLowStock(items[2]!, now), false);
	assert.equal(isPantryItemLowStock(items[3]!, now), false);
	assert.equal(isPantryItemLowStock(items[4]!, now), false);
	assert.equal(isPantryItemLowStock(items[5]!, now), false);

	assert.deepEqual(summarizePantryStock(items, now), {
		total: 6,
		inStock: 5,
		lowStock: 2,
		depleted: 1
	});
	assert.deepEqual(
		filterPantryItems(
			items,
			{ query: '', category: 'all', expiry: 'all', stock: 'low-stock' },
			now
		).map((item) => item.id),
		['oil-low', 'beans-low-soon']
	);
});

test('restockLowStockPantryItems adds exact shortages, keeps pantry lots intact, and raises compatible unchecked shopping entries without duplicating', () => {
	const now = new Date(2026, 10, 21, 12, 0);
	let nextId = 1;
	const createId = () => `shop-${nextId++}`;
	const pantry: Ingredient[] = [
		{
			id: 'oil',
			name: 'Olive oil',
			quantity: 200,
			minQuantity: 500,
			unit: 'ml',
			category: 'Oils & condiments'
		},
		{
			id: 'oats',
			name: 'Rolled oats',
			quantity: 100,
			minQuantity: 500,
			unit: 'g',
			category: 'Grains'
		},
		{
			id: 'beans',
			name: 'Chickpeas',
			quantity: 1,
			minQuantity: 3,
			unit: 'can',
			category: 'Canned goods'
		},
		{
			id: 'milk-expired',
			name: 'Whole milk',
			quantity: 200,
			minQuantity: 1000,
			unit: 'ml',
			category: 'Dairy & eggs',
			expires: '2026-11-18'
		}
	];
	const shopping: ShoppingItem[] = [
		{
			id: 'existing-oats',
			name: 'Rolled oats',
			quantity: 0.2,
			unit: 'kg',
			checked: false
		},
		{
			id: 'existing-beans',
			name: 'Chickpeas',
			quantity: 1,
			unit: 'can',
			checked: false,
			sourceKey: 'recipe:stew'
		}
	];

	const bulk = restockLowStockPantryItems(pantry, shopping, undefined, createId, now);
	assert.equal(bulk.restockedCount, 3);
	assert.equal(bulk.addedCount, 1);
	assert.equal(bulk.updatedCount, 2);
	// Pantry lots remain completely intact (quantities and minQuantity untouched)
	assert.deepEqual(bulk.pantry, pantry);
	// Olive oil added with exact shortage 500 - 200 = 300 ml
	const addedOil = bulk.shopping.find((item) => item.name === 'Olive oil');
	assert.ok(addedOil);
	assert.equal(addedOil.quantity, 300);
	assert.equal(addedOil.unit, 'ml');
	// Rolled oats unscoped entry raised from 0.2 kg (200g) to 0.4 kg (400g shortage) without duplicating
	const oatsEntries = bulk.shopping.filter((item) => item.name === 'Rolled oats');
	assert.equal(oatsEntries.length, 1);
	assert.equal(oatsEntries[0]?.quantity, 0.4);
	assert.equal(oatsEntries[0]?.unit, 'kg');
	// Chickpeas scoped entry raised from 1 can to 2 can shortage with restock floor attached
	const beansEntries = bulk.shopping.filter((item) => item.name === 'Chickpeas');
	assert.equal(beansEntries.length, 1);
	assert.equal(beansEntries[0]?.quantity, 2);
	assert.equal(beansEntries[0]?.restockQuantity, 2);
	// Expired milk was excluded
	assert.equal(
		bulk.shopping.some((item) => item.name === 'Whole milk'),
		false
	);

	// Re-running when shopping already covers the shortage does not duplicate or lower quantities
	const rerun = restockLowStockPantryItems(pantry, bulk.shopping, ['oil'], createId, now);
	assert.equal(rerun.addedCount, 0);
	assert.equal(rerun.updatedCount, 0);
	assert.equal(rerun.shopping.filter((item) => item.name === 'Olive oil').length, 1);
});

test('rankPantryRecipes deduplicates pantryScores when matchIndex === pantryIndex and reuses cached lookup maps with bit-for-bit parity', () => {
	const now = new Date('2026-10-22T12:00:00Z');
	const prefs = preferences({
		cuisines: ['Italian', 'Mediterranean'],
		complexity: 'Easy',
		diet: 'vegetarian',
		allergies: 'peanuts'
	});
	const pantryItems = [
		pantry('lentils', 2, 'cup', '2026-10-23'),
		pantry('spinach', 3, 'cup', '2026-10-24'),
		pantry('olive oil', 4, 'tbsp')
	];
	const priorityItems = [pantryItems[1]];
	const candidates = [
		recipe({
			id: 'rec-lentil-soup',
			title: 'Lentil Soup',
			cuisine: 'Mediterranean',
			difficulty: 'Easy',
			rating: 5,
			tags: ['vegetarian', 'weeknight'],
			ingredients: [
				{ name: 'lentils', quantity: 1, unit: 'cup' },
				{ name: 'olive oil', quantity: 1, unit: 'tbsp' }
			]
		}),
		recipe({
			id: 'rec-spinach-pasta',
			title: 'Spinach Pasta',
			cuisine: 'Italian',
			difficulty: 'Easy',
			rating: 4,
			tags: ['quick'],
			ingredients: [{ name: 'spinach', quantity: 2, unit: 'cup' }]
		}),
		recipe({
			id: 'rec-peanut-spinach',
			title: 'Peanut Spinach Bowl',
			cuisine: 'Thai',
			difficulty: 'Moderate',
			tags: ['spicy'],
			ingredients: [
				{ name: 'spinach', quantity: 1, unit: 'cup' },
				{ name: 'peanuts', quantity: 2, unit: 'tbsp' }
			]
		}),
		recipe({
			id: 'rec-unmatched',
			title: 'Mushroom Risotto',
			cuisine: 'Italian',
			difficulty: 'Moderate',
			tags: ['comfort'],
			ingredients: [{ name: 'arborio rice', quantity: 1, unit: 'cup' }]
		})
	];

	function createCountingIndex(source: ReturnType<typeof indexUsablePantry>) {
		let getCalls = 0;
		const counting = new Map(source);
		const origGet = counting.get.bind(counting);
		counting.get = (key: string) => {
			getCalls += 1;
			return origGet(key);
		};
		return {
			index: counting,
			getCalls: () => getCalls,
			reset: () => {
				getCalls = 0;
			}
		};
	}

	const basePantryIndex = indexUsablePantry(pantryItems, now);
	const basePriorityIndex = indexUsablePantry(priorityItems, now);

	// 1. When matchIndex === pantryIndex without cached maps, rankPantryRecipes invokes matchRecipePantry once per recipe (not twice).
	const singleRecipe = [candidates[1]]; // 1 ingredient: spinach
	const singleCounter = createCountingIndex(basePantryIndex);
	rankPantryRecipes(singleRecipe, pantryItems, prefs, undefined, now, {
		pantryIndex: singleCounter.index,
		matchIndex: singleCounter.index
	});
	assert.equal(singleCounter.getCalls(), 1);

	// 2. When pantryMatches and targetMatches are supplied, rankPantryRecipes and rankRecipes do zero pantry lookups.
	const pantryMatches = new Map(
		candidates.map((item) => [item.id, matchRecipePantry(item, basePantryIndex, now)])
	);
	const priorityMatches = new Map(
		candidates.map((item) => [item.id, matchRecipePantry(item, basePriorityIndex, now)])
	);
	const compiled = discoveryMod.compileConflictPreferences(prefs);
	const conflictReports = new Map(
		candidates.map((item) => [
			item.id,
			discoveryMod.evaluateRecipeConflictsWithCompiled(item, compiled)
		])
	);

	const pantryCounter = createCountingIndex(basePantryIndex);
	const priorityCounter = createCountingIndex(basePriorityIndex);

	const uncachedPantry = rankPantryRecipes(candidates, pantryItems, prefs, undefined, now, {
		pantryIndex: basePantryIndex,
		matchIndex: basePantryIndex
	});
	const cachedPantry = rankPantryRecipes(candidates, pantryItems, prefs, undefined, now, {
		pantryIndex: pantryCounter.index,
		matchIndex: pantryCounter.index,
		pantryMatches,
		targetMatches: pantryMatches,
		conflictReports
	});
	assert.equal(pantryCounter.getCalls(), 0);
	assert.deepEqual(
		cachedPantry.map((item) => item.id),
		uncachedPantry.map((item) => item.id)
	);

	const uncachedPriority = rankPantryRecipes(candidates, pantryItems, prefs, priorityItems, now, {
		pantryIndex: basePantryIndex,
		matchIndex: basePriorityIndex
	});
	const cachedPriority = rankPantryRecipes(candidates, pantryItems, prefs, priorityItems, now, {
		pantryIndex: pantryCounter.index,
		matchIndex: priorityCounter.index,
		pantryMatches,
		targetMatches: priorityMatches,
		conflictReports
	});
	assert.equal(pantryCounter.getCalls(), 0);
	assert.equal(priorityCounter.getCalls(), 0);
	assert.deepEqual(
		cachedPriority.map((item) => item.id),
		uncachedPriority.map((item) => item.id)
	);

	for (const includeConflicts of [false, true]) {
		pantryCounter.reset();
		const uncachedRanked = rankRecipes(candidates, pantryItems, prefs, now, {
			includeConflicts,
			pantryIndex: basePantryIndex
		});
		const cachedRanked = rankRecipes(candidates, pantryItems, prefs, now, {
			includeConflicts,
			pantryIndex: pantryCounter.index,
			pantryMatches,
			conflictReports
		});
		assert.equal(pantryCounter.getCalls(), 0);
		assert.deepEqual(
			cachedRanked.map((item) => item.id),
			uncachedRanked.map((item) => item.id)
		);
	}
});

test('clearWeekPlannedMeals removes uncompleted scheduled meals and notes, preserves cooked and Unscheduled entries, reconciles shopping scopes, and handles invalid or empty ranges', () => {
	const now = new Date('2026-11-30T12:00:00.000Z');
	const pasta = recipe({
		id: 'pasta',
		title: 'Lemon Pasta',
		servings: 2,
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }]
	});
	const tacos = recipe({
		id: 'tacos',
		title: 'Black Bean Tacos',
		servings: 2,
		ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }]
	});

	let current = state({
		recipes: [pasta, tacos],
		pantry: [],
		meals: [
			{
				id: 'm-mon-pasta',
				date: '2026-11-30',
				slot: 'Dinner',
				recipeId: 'pasta',
				servings: 2
			},
			{
				id: 'm-wed-note',
				date: '2026-12-02',
				slot: 'Lunch',
				note: 'Leftovers'
			},
			{
				id: 'm-thu-cooked',
				date: '2026-12-03',
				slot: 'Dinner',
				recipeId: 'tacos',
				servings: 2,
				completedAt: '2026-12-03T19:00:00.000Z'
			},
			{
				id: 'm-fri-unscheduled',
				date: '2026-12-04',
				slot: 'Unscheduled',
				recipeId: 'tacos',
				servings: 2,
				completedAt: '2026-12-04T15:00:00.000Z'
			},
			{
				id: 'm-next-week',
				date: '2026-12-07',
				slot: 'Dinner',
				recipeId: 'tacos',
				servings: 2
			}
		],
		shopping: []
	});

	current = workflowsMod.shopMealPlanScope(current, 'week:2026-11-30', now).state;
	assert.equal(
		current.shopping.some((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'spaghetti'),
		true
	);

	// Reject non-Monday weekStart and mismatched weekEnd
	assert.equal(
		workflowsMod.clearWeekPlannedMeals(current, { weekStart: '2026-12-01' }, now).status,
		'invalid-week'
	);
	assert.equal(
		workflowsMod.clearWeekPlannedMeals(
			current,
			{ weekStart: '2026-11-30', weekEnd: '2026-12-05' },
			now
		).status,
		'invalid-week'
	);

	const cleared = workflowsMod.clearWeekPlannedMeals(
		current,
		{ weekStart: '2026-11-30', weekEnd: '2026-12-06' },
		now
	);
	assert.equal(cleared.status, 'cleared');
	assert.equal(cleared.removedCount, 2);
	assert.equal(cleared.removedMealCount, 1);
	assert.equal(cleared.removedNoteCount, 1);
	assert.deepEqual(cleared.mutatedDates, ['2026-11-30', '2026-12-02']);
	assert.deepEqual(
		cleared.state.meals.map((meal) => meal.id),
		['m-thu-cooked', 'm-fri-unscheduled', 'm-next-week']
	);

	// Active week scope retired its removed spaghetti item
	assert.equal(
		cleared.state.shopping.some((i) => i.sourceKey === 'week:2026-11-30'),
		false
	);

	// Also reconciles active custom range:* scopes covering both this week and next week
	const withRange = workflowsMod.shopMealPlanScope(
		{ ...current, shopping: [] },
		'range:2026-11-30..2026-12-07',
		now
	).state;
	assert.equal(
		withRange.shopping.some(
			(i) => i.sourceKey === 'range:2026-11-30..2026-12-07' && i.name === 'spaghetti'
		),
		true
	);
	const clearedRange = workflowsMod.clearWeekPlannedMeals(
		withRange,
		{ weekStart: '2026-11-30', weekEnd: '2026-12-06' },
		now
	);
	assert.equal(clearedRange.status, 'cleared');
	assert.equal(
		clearedRange.state.shopping.some(
			(i) => i.sourceKey === 'range:2026-11-30..2026-12-07' && i.name === 'spaghetti'
		),
		false
	);
	assert.equal(
		clearedRange.state.shopping.some(
			(i) => i.sourceKey === 'range:2026-11-30..2026-12-07' && i.name === 'black beans'
		),
		true
	);

	// Re-clearing a week with only cooked and Unscheduled entries is a no-op
	const noop = workflowsMod.clearWeekPlannedMeals(
		cleared.state,
		{ weekStart: '2026-11-30', weekEnd: '2026-12-06' },
		now
	);
	assert.equal(noop.status, 'no-meals');
	assert.equal(noop.state, cleared.state);
});

test('clearDayPlannedMeals removes only uncompleted scheduled meals and notes for that day, preserves cooked and other days, and reconciles shopping scopes', () => {
	const now = new Date('2026-12-01T12:00:00.000Z');
	const pasta = recipe({
		id: 'pasta',
		title: 'Lemon Pasta',
		servings: 2,
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }]
	});
	const tacos = recipe({
		id: 'tacos',
		title: 'Black Bean Tacos',
		servings: 2,
		ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }]
	});

	let current = state({
		recipes: [pasta, tacos],
		pantry: [],
		meals: [
			{
				id: 'm-tue-pasta',
				date: '2026-12-01',
				slot: 'Lunch',
				recipeId: 'pasta',
				servings: 2
			},
			{
				id: 'm-tue-note',
				date: '2026-12-01',
				slot: 'Dinner',
				note: 'Pizza night'
			},
			{
				id: 'm-tue-cooked',
				date: '2026-12-01',
				slot: 'Breakfast',
				recipeId: 'pasta',
				servings: 2,
				completedAt: '2026-12-01T08:30:00.000Z'
			},
			{
				id: 'm-tue-unscheduled',
				date: '2026-12-01',
				slot: 'Unscheduled',
				recipeId: 'pasta',
				servings: 2,
				completedAt: '2026-12-01T10:00:00.000Z'
			},
			{
				id: 'm-wed-tacos',
				date: '2026-12-02',
				slot: 'Dinner',
				recipeId: 'tacos',
				servings: 2
			}
		],
		shopping: []
	});

	current = workflowsMod.shopMealPlanScope(current, 'week:2026-11-30', now).state;
	assert.equal(
		current.shopping.some((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'spaghetti'),
		true
	);
	assert.equal(
		current.shopping.some((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'black beans'),
		true
	);

	// Invalid date returns invalid-date
	assert.equal(
		workflowsMod.clearDayPlannedMeals(current, { date: '2026-02-30' }, now).status,
		'invalid-date'
	);

	const cleared = workflowsMod.clearDayPlannedMeals(current, { date: '2026-12-01' }, now);
	assert.equal(cleared.status, 'cleared');
	assert.equal(cleared.removedCount, 2);
	assert.equal(cleared.removedMealCount, 1);
	assert.equal(cleared.removedNoteCount, 1);
	assert.deepEqual(cleared.mutatedDates, ['2026-12-01']);
	assert.deepEqual(
		cleared.state.meals.map((meal) => meal.id),
		['m-tue-cooked', 'm-tue-unscheduled', 'm-wed-tacos']
	);

	// Shopping list refreshed: Tuesday's spaghetti removed, Wednesday's black beans retained
	assert.equal(
		cleared.state.shopping.some((i) => i.sourceKey === 'week:2026-11-30' && i.name === 'spaghetti'),
		false
	);
	assert.equal(
		cleared.state.shopping.some(
			(i) => i.sourceKey === 'week:2026-11-30' && i.name === 'black beans'
		),
		true
	);

	// Re-clearing Tuesday (only cooked + Unscheduled left) and clearing an empty day are no-ops
	const noopCookedOnly = workflowsMod.clearDayPlannedMeals(
		cleared.state,
		{ date: '2026-12-01' },
		now
	);
	assert.equal(noopCookedOnly.status, 'no-meals');
	assert.equal(noopCookedOnly.state, cleared.state);

	const noopEmpty = workflowsMod.clearDayPlannedMeals(cleared.state, { date: '2026-12-05' }, now);
	assert.equal(noopEmpty.status, 'no-meals');
	assert.equal(noopEmpty.state, cleared.state);
});

test('retireCheckedShoppingItems and addPantryItems guard dated additions by planned meal date or scope.endDate fallback', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const weekScope = 'week:2026-12-07'; // 2026-12-07..2026-12-13
	const chowder = recipe({
		id: 'chowder',
		title: 'Corn Chowder',
		ingredients: [{ name: 'Milk', quantity: 2, unit: 'cup' }]
	});
	const meals: Meal[] = [
		{
			id: 'm-sun',
			date: '2026-12-13',
			slot: 'Dinner',
			recipeId: chowder.id,
			servings: 2
		}
	];
	const checkedMilk = shopping('chk-milk', 'Milk', 2, 'cup', true, weekScope);

	// 1. Adding 2 cups of Milk expiring 2026-12-10 via addPantryItems keeps the checked row for 2026-12-13 and creates no unchecked deficit
	const afterShortDatedAdd = addPantryItems(
		state({
			pantry: [],
			recipes: [chowder],
			meals,
			shopping: [checkedMilk]
		}),
		[{ name: 'Milk', quantity: 2, unit: 'cup', category: 'Dairy', expires: '2026-12-10' }],
		now,
		() => 'lot-milk-short'
	);
	assert.equal(afterShortDatedAdd.shopping.length, 1);
	assert.equal(afterShortDatedAdd.shopping[0]?.checked, true);
	assert.equal(afterShortDatedAdd.shopping[0]?.quantity, 2);

	// 2. Adding 2 cups of Milk expiring on or after the 2026-12-13 meal retires the checked row
	const afterUsableAdd = addPantryItems(
		state({
			pantry: [],
			recipes: [chowder],
			meals,
			shopping: [checkedMilk]
		}),
		[{ name: 'Milk', quantity: 2, unit: 'cup', category: 'Dairy', expires: '2026-12-13' }],
		now,
		() => 'lot-milk-usable'
	);
	assert.deepEqual(afterUsableAdd.shopping, []);

	// 3. Three-argument call without meal context falls back to scope.endDate (2026-12-13)
	const withoutContextEarly = retireCheckedShoppingItems(
		[checkedMilk],
		[{ name: 'Milk', quantity: 2, unit: 'cup', expires: '2026-12-10' }],
		now
	);
	assert.equal(withoutContextEarly.length, 1);
	assert.equal(withoutContextEarly[0]?.checked, true);
	assert.equal(withoutContextEarly[0]?.quantity, 2);

	const withoutContextOnEnd = retireCheckedShoppingItems(
		[checkedMilk],
		[{ name: 'Milk', quantity: 2, unit: 'cup', expires: '2026-12-13' }],
		now
	);
	assert.deepEqual(withoutContextOnEnd, []);
});

test('retireCheckedShoppingItems allocates dated lots against dated meal requirements for mixed dates without over-retiring', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const weekScope = 'week:2026-12-07'; // 2026-12-07..2026-12-13
	const pancakes = recipe({
		id: 'pancakes',
		title: 'Pancakes',
		servings: 2,
		ingredients: [{ name: 'Milk', quantity: 1, unit: 'cup' }]
	});
	const bigChowder = recipe({
		id: 'big-chowder',
		title: 'Big Chowder',
		servings: 2,
		ingredients: [{ name: 'Milk', quantity: 5, unit: 'cup' }]
	});
	const meals: Meal[] = [
		{
			id: 'm-thu',
			date: '2026-12-10',
			slot: 'Breakfast',
			recipeId: pancakes.id,
			servings: 2 // 1 cup needed Dec 10
		},
		{
			id: 'm-sun',
			date: '2026-12-13',
			slot: 'Dinner',
			recipeId: bigChowder.id,
			servings: 4 // 10 cups needed Dec 13 (scaled 2x)
		}
	];
	const pooledCheckedMilk = shopping('chk-milk', 'Milk', 11, 'cup', true, weekScope);

	// 1. 10 cups expiring Dec 11 can only cover Dec 10's 1 cup, leaving 10 cups checked for Dec 13 (and no bogus unchecked deficit via addPantryItems)
	const afterMixedDateAdd = addPantryItems(
		state({
			pantry: [],
			recipes: [pancakes, bigChowder],
			meals,
			shopping: [pooledCheckedMilk]
		}),
		[{ name: 'Milk', quantity: 10, unit: 'cup', category: 'Dairy', expires: '2026-12-11' }],
		now,
		() => 'lot-milk-dec11'
	);
	assert.equal(afterMixedDateAdd.shopping.length, 1);
	assert.equal(afterMixedDateAdd.shopping[0]?.checked, true);
	assert.equal(afterMixedDateAdd.shopping[0]?.quantity, 10);
	assert.equal(afterMixedDateAdd.shopping[0]?.unit, 'cup');

	// 2. Unit conversion preserved: adding 2400 ml (= 10 cups) expiring Dec 11 retires only 1 cup (240 ml)
	const afterConvertedAdd = retireCheckedShoppingItems(
		[pooledCheckedMilk],
		[{ name: 'Milk', quantity: 2400, unit: 'ml', expires: '2026-12-11' }],
		now,
		{ meals, recipes: [pancakes, bigChowder] }
	);
	assert.equal(afterConvertedAdd.length, 1);
	assert.equal(afterConvertedAdd[0]?.checked, true);
	assert.equal(afterConvertedAdd[0]?.quantity, 10);
	assert.equal(afterConvertedAdd[0]?.unit, 'cup');

	// 3. Mixed dated + undated lots: Dec 11 lot covers Dec 10 (1 cup) and 4 undated cups cover part of Dec 13 -> 5 cups retired, 6 cups remain
	const afterDatedAndUndated = retireCheckedShoppingItems(
		[pooledCheckedMilk],
		[
			{ name: 'Milk', quantity: 10, unit: 'cup', expires: '2026-12-11' },
			{ name: 'Milk', quantity: 4, unit: 'cup' }
		],
		now,
		{ meals, recipes: [pancakes, bigChowder] }
	);
	assert.equal(afterDatedAndUndated.length, 1);
	assert.equal(afterDatedAndUndated[0]?.quantity, 6);

	// 4. Multiple checked rows in the same scope do not double-count Dec 10's 1-cup requirement
	const splitCheckedRows: ShoppingItem[] = [
		shopping('chk-milk-1', 'Milk', 1, 'cup', true, weekScope),
		shopping('chk-milk-2', 'Milk', 10, 'cup', true, weekScope)
	];
	const afterSplitRows = retireCheckedShoppingItems(
		splitCheckedRows,
		[{ name: 'Milk', quantity: 10, unit: 'cup', expires: '2026-12-11' }],
		now,
		{ meals, recipes: [pancakes, bigChowder] }
	);
	assert.equal(afterSplitRows.length, 1);
	assert.equal(afterSplitRows[0]?.id, 'chk-milk-2');
	assert.equal(afterSplitRows[0]?.quantity, 10);

	// 5. Cross-dimension edited checked row (requirementKey + requirementQuantity) proportionally retires only Dec 10's share
	const cupBase = domainUnitInfo('cup').factor;
	const editedBottleRow: ShoppingItem = {
		...shopping('chk-milk-jug', 'Milk', 11, 'jug', true, weekScope),
		requirementKey: workflowsMod.shoppingRequirementKey('Milk', 'cup'),
		requirementQuantity: 11 * cupBase
	};
	const afterCrossDim = retireCheckedShoppingItems(
		[editedBottleRow],
		[{ name: 'Milk', quantity: 10, unit: 'cup', expires: '2026-12-11' }],
		now,
		{ meals, recipes: [pancakes, bigChowder] }
	);
	assert.equal(afterCrossDim.length, 1);
	assert.equal(afterCrossDim[0]?.quantity, 10);
	assert.equal(afterCrossDim[0]?.unit, 'jug');
	assert.ok(Math.abs((afterCrossDim[0]?.requirementQuantity ?? 0) - 10 * cupBase) < 1e-6);
});

test('reopenMeal and note conversion restore cleared dated lots with expires, category, and minQuantity', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const weekScope = 'week:2026-12-07';
	const roastChicken = recipe({
		id: 'roast-chicken',
		title: 'Roast Chicken',
		ingredients: [{ name: 'Chicken', quantity: 500, unit: 'g' }]
	});
	const initialState = state({
		pantry: [
			{
				id: 'lot-chicken-exp',
				name: 'Chicken',
				quantity: 500,
				unit: 'g',
				category: 'Meat',
				location: 'Freezer',
				expires: '2026-12-09',
				restockQuantity: 500,
				minQuantity: 750
			}
		],
		recipes: [roastChicken],
		meals: [
			{
				id: 'm-tue',
				date: '2026-12-08',
				slot: 'Dinner',
				recipeId: roastChicken.id,
				servings: 2
			},
			{
				id: 'm-sat',
				date: '2026-12-12',
				slot: 'Dinner',
				recipeId: roastChicken.id,
				servings: 2
			}
		],
		shopping: [shopping('shop-chicken', 'Chicken', 500, 'g', false, weekScope)]
	});

	const cooked = completeMeal(
		initialState,
		'm-tue',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	const cookedMeal = cooked.meals.find((m) => m.id === 'm-tue')!;
	assert.deepEqual(cookedMeal.pantryDeductions, [
		{
			pantryId: 'lot-chicken-exp',
			name: 'Chicken',
			quantity: 500,
			unit: 'g',
			category: 'Meat',
			location: 'Freezer',
			expires: '2026-12-09',
			minQuantity: 750
		}
	]);

	// Simulate clearing the depleted lot before reopening
	const clearedPantryState: AppState = { ...cooked, pantry: [] };
	const reopened = reopenMeal(clearedPantryState, 'm-tue', now);
	const restoredLot = reopened.pantry.find((item) => item.id === 'lot-chicken-exp');
	assert.ok(restoredLot);
	assert.equal(restoredLot.expires, '2026-12-09');
	assert.equal(restoredLot.category, 'Meat');
	assert.equal(restoredLot.location, 'Freezer');
	assert.equal(restoredLot.quantity, 500);
	assert.equal(restoredLot.minQuantity, 750);
	// Saturday's 2026-12-12 meal cannot use the 2026-12-09 lot, so the 500 g deficit remains intact
	const uncheckedChicken = reopened.shopping.filter(
		(item) => !item.checked && item.name.toLowerCase() === 'chicken'
	);
	assert.equal(uncheckedChicken.length, 1);
	assert.equal(uncheckedChicken[0]?.quantity, 500);

	// Converting the cooked meal to a note via upsertMeal also restores expires and category
	const asNote = upsertMeal(
		clearedPantryState,
		{ id: 'm-tue', date: '2026-12-08', slot: 'Dinner', note: 'Ate out' },
		now
	);
	const restoredFromNote = asNote.pantry.find((item) => item.id === 'lot-chicken-exp');
	assert.ok(restoredFromNote);
	assert.equal(restoredFromNote.expires, '2026-12-09');
	assert.equal(restoredFromNote.category, 'Meat');
	assert.equal(restoredFromNote.location, 'Freezer');
	assert.equal(restoredFromNote.minQuantity, 750);

	// Dated deductions falling back past directLot never merge into an undated lot
	const undatedOnly: Ingredient[] = [
		{
			id: 'lot-chicken-exp',
			name: 'Chicken',
			quantity: 1,
			unit: 'piece', // incompatible unit forces fallback past directLot
			category: 'Meat'
		},
		{
			id: 'lot-chicken-undated',
			name: 'Chicken',
			quantity: 200,
			unit: 'g',
			category: 'Meat'
		}
	];
	const credited = workflowsMod.creditPantryDeductions(undatedOnly, [
		{
			pantryId: 'lot-chicken-exp',
			name: 'Chicken',
			quantity: 500,
			unit: 'g',
			category: 'Meat',
			expires: '2026-12-09'
		}
	]);
	assert.equal(credited.find((item) => item.id === 'lot-chicken-undated')?.quantity, 200);
	const recreated = credited.find((item) => item.expires === '2026-12-09');
	assert.ok(recreated);
	assert.equal(recreated.quantity, 500);
	assert.equal(recreated.category, 'Meat');
});

test('mergePantryAdditions groups dated additions, purges depleted rows, merges same-date lots, and sets restockQuantity', () => {
	const existing: Ingredient[] = [
		{ id: 'milk-empty', name: 'Milk', quantity: 0, unit: 'ml', category: 'Dairy' },
		{
			id: 'milk-dec20',
			name: 'Milk',
			quantity: 250,
			unit: 'ml',
			category: 'Dairy',
			expires: '2026-12-20',
			restockQuantity: 250
		},
		{
			id: 'milk-dec25',
			name: 'Milk',
			quantity: 500,
			unit: 'ml',
			category: 'Dairy',
			expires: '2026-12-25',
			restockQuantity: 500
		}
	];
	let seq = 0;
	const merged = mergePantryAdditions(
		existing,
		[
			{ name: 'Milk', quantity: 300, unit: 'ml', category: 'Dairy', expires: '2026-12-20' },
			{ name: 'Milk', quantity: 200, unit: 'ml', category: 'Dairy', expires: '2026-12-20' },
			{ name: 'Milk', quantity: 1000, unit: 'ml', category: 'Dairy', expires: '2026-12-30' }
		],
		() => `new-lot-${++seq}`
	);

	// 0 ml row is purged
	assert.equal(
		merged.find((item) => item.id === 'milk-empty'),
		undefined
	);
	// Same-date 2026-12-20 lot receives both grouped additions (250 + 300 + 200 = 750) and updates restockQuantity
	const dec20 = merged.find((item) => item.id === 'milk-dec20');
	assert.ok(dec20);
	assert.equal(dec20.quantity, 750);
	assert.equal(dec20.restockQuantity, 750);
	// Different-date 2026-12-25 lot stays untouched
	assert.equal(merged.find((item) => item.id === 'milk-dec25')?.quantity, 500);
	// New 2026-12-30 lot is created with restockQuantity set
	const dec30 = merged.find((item) => item.expires === '2026-12-30');
	assert.ok(dec30);
	assert.equal(dec30.quantity, 1000);
	assert.equal(dec30.restockQuantity, 1000);
});

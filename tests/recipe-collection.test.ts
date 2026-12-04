import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import { mergeKitchenStates } from '#lib/offline-sync.ts';
import {
	applyEditedRecipe,
	applyNutritionRefresh,
	cloneRecipe,
	createBlankRecipe,
	DEFAULT_RECIPE_FILTER,
	filterTabScrollTarget,
	filterTabsOverflow,
	finalizeManualRecipe,
	hasActiveRecipeFilters,
	hasZeroNutrition,
	insertRecipes,
	MAX_RECIPES,
	measureFilterTabsOverflow,
	mergeEditedRecipe,
	observeFilterTabsOverflow,
	rateRecipeById,
	resetRecipeFilterState,
	scrollActiveFilterTab,
	toggleSavedRecipe
} from '#lib/recipe-collection.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const { validateAppState } = await import('#lib/server/db.ts');
const recipe = (id: string) => ({ ...structuredClone(seedRecipes[0]), id });
const collection = (count: number) =>
	Array.from({ length: count }, (_, i) => recipe(`existing-${i}`));

test('recipe filter helpers detect active filters and reset to defaults', () => {
	const defaults = resetRecipeFilterState();
	assert.deepEqual(defaults, {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false
	});
	assert.equal(hasActiveRecipeFilters(defaults), false);
	assert.equal(hasActiveRecipeFilters({ ...defaults, filter: 'High protein' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, query: 'dal' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, showHiddenRecipes: true }), true);
});

test('filter tab scroll target centers off-screen pills and clamps to scroll bounds', () => {
	assert.equal(
		filterTabScrollTarget({
			clientWidth: 700,
			scrollWidth: 700,
			pillLeft: 436,
			pillWidth: 104
		}),
		0
	);
	assert.equal(
		filterTabScrollTarget({
			clientWidth: 358,
			scrollWidth: 701,
			pillLeft: 0,
			pillWidth: 86
		}),
		0
	);
	const highProteinTarget = filterTabScrollTarget({
		clientWidth: 358,
		scrollWidth: 701,
		pillLeft: 436.6,
		pillWidth: 104
	});
	assert.ok(highProteinTarget > 250 && highProteinTarget < 343);
	assert.equal(
		filterTabScrollTarget({
			clientWidth: 358,
			scrollWidth: 701,
			pillLeft: 550,
			pillWidth: 151
		}),
		343
	);
});

test('filter tab overflow flags reflect left and right scrollable horizontal edges', () => {
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 0, clientWidth: 700, scrollWidth: 700 }), {
		left: false,
		right: false
	});
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 0, clientWidth: 358, scrollWidth: 701 }), {
		left: false,
		right: true
	});
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 310, clientWidth: 358, scrollWidth: 701 }), {
		left: true,
		right: true
	});
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 343, clientWidth: 358, scrollWidth: 701 }), {
		left: true,
		right: false
	});
});

test('measureFilterTabsOverflow handles null containers and reads DOM scroll dimensions', () => {
	assert.deepEqual(measureFilterTabsOverflow(null), { left: false, right: false });
	assert.deepEqual(measureFilterTabsOverflow(undefined), { left: false, right: false });
	assert.deepEqual(
		measureFilterTabsOverflow({ scrollLeft: 0, clientWidth: 340, scrollWidth: 620 }),
		{
			left: false,
			right: true
		}
	);
	assert.deepEqual(
		measureFilterTabsOverflow({ scrollLeft: 180, clientWidth: 340, scrollWidth: 620 }),
		{
			left: true,
			right: true
		}
	);
	assert.deepEqual(
		measureFilterTabsOverflow({ scrollLeft: 280, clientWidth: 340, scrollWidth: 620 }),
		{
			left: true,
			right: false
		}
	);
});

test('scrollActiveFilterTab centers matching pills with smooth or instant motion', () => {
	assert.equal(
		scrollActiveFilterTab(null, { datasetKey: 'filter', targetKey: 'High protein' }),
		false
	);

	const scrollCalls: ScrollToOptions[] = [];
	const containerLeft = 10;
	let scrollLeft = 20;
	const buttons = [
		{
			dataset: { filter: 'For you' },
			getBoundingClientRect: () => ({ left: containerLeft + 0 - scrollLeft, width: 86 })
		},
		{
			dataset: { filter: 'High protein' },
			getBoundingClientRect: () => ({ left: containerLeft + 436 - scrollLeft, width: 104 })
		}
	];
	const container = {
		get scrollLeft() {
			return scrollLeft;
		},
		clientWidth: 358,
		scrollWidth: 701,
		getBoundingClientRect: () => ({ left: containerLeft }),
		querySelectorAll: (selector: 'button') => {
			assert.equal(selector, 'button');
			return buttons;
		},
		scrollTo: (options: ScrollToOptions) => {
			scrollCalls.push(options);
			if (typeof options.left === 'number') scrollLeft = options.left;
		}
	};

	// Unmatched pill does not scroll
	assert.equal(
		scrollActiveFilterTab(container, {
			datasetKey: 'filter',
			targetKey: 'Missing',
			reducedMotion: false
		}),
		false
	);
	assert.equal(scrollCalls.length, 0);

	// Smooth scroll when reducedMotion is false
	assert.equal(
		scrollActiveFilterTab(container, {
			datasetKey: 'filter',
			targetKey: 'High protein',
			reducedMotion: false
		}),
		true
	);
	assert.equal(scrollCalls.length, 1);
	assert.equal(scrollCalls[0]?.behavior, 'smooth');
	assert.equal(scrollCalls[0]?.left, 309);

	// Already centered within 1px threshold skips redundant scrollTo
	assert.equal(
		scrollActiveFilterTab(container, {
			datasetKey: 'filter',
			targetKey: 'High protein',
			reducedMotion: false
		}),
		false
	);
	assert.equal(scrollCalls.length, 1);

	// Instant scroll when reducedMotion is true
	assert.equal(
		scrollActiveFilterTab(container, {
			datasetKey: 'filter',
			targetKey: 'For you',
			reducedMotion: true
		}),
		true
	);
	assert.equal(scrollCalls.length, 2);
	assert.equal(scrollCalls[1]?.behavior, 'instant');
	assert.equal(scrollCalls[1]?.left, 0);
});

test('observeFilterTabsOverflow wires resize, ResizeObserver, font readiness, and cleanup', async () => {
	let syncCount = 0;
	let current = true;
	let resizeListener: EventListenerOrEventListenerObject | null = null;
	let removedListener: EventListenerOrEventListenerObject | null = null;
	let observedTarget: Element | null = null;
	let observerCallback: ResizeObserverCallback | null = null;
	let disconnected = false;
	let resolveFonts!: () => void;
	const fontsReady = new Promise<void>((resolve) => {
		resolveFonts = resolve;
	});

	class MockResizeObserver {
		constructor(callback: ResizeObserverCallback) {
			observerCallback = callback;
		}
		observe(target: Element) {
			observedTarget = target;
		}
		disconnect() {
			disconnected = true;
		}
	}

	const mockContainer = {} as Element;
	const disconnect = observeFilterTabsOverflow(
		mockContainer,
		() => {
			syncCount++;
		},
		{
			isCurrent: () => current,
			env: {
				ResizeObserver: MockResizeObserver,
				window: {
					addEventListener: ((type: string, listener: EventListenerOrEventListenerObject) => {
						assert.equal(type, 'resize');
						resizeListener = listener;
					}) as Window['addEventListener'],
					removeEventListener: ((type: string, listener: EventListenerOrEventListenerObject) => {
						assert.equal(type, 'resize');
						removedListener = listener;
					}) as Window['removeEventListener']
				},
				document: {
					fonts: { ready: fontsReady }
				}
			}
		}
	);

	// Initial measurement runs immediately and registers observers
	assert.equal(syncCount, 1);
	assert.equal(observedTarget, mockContainer);
	assert.ok(observerCallback);
	assert.ok(resizeListener);

	// ResizeObserver and window resize trigger sync while current
	(observerCallback as () => void)();
	assert.equal(syncCount, 2);
	(resizeListener as () => void)();
	assert.equal(syncCount, 3);

	// Font readiness triggers sync while current
	resolveFonts();
	await fontsReady;
	assert.equal(syncCount, 4);

	// Stale container suppresses callbacks
	current = false;
	(observerCallback as () => void)();
	(resizeListener as () => void)();
	assert.equal(syncCount, 4);

	// Cleanup disconnects ResizeObserver and removes window resize listener
	current = true;
	disconnect();
	assert.equal(disconnected, true);
	assert.equal(removedListener, resizeListener);
	(observerCallback as () => void)();
	(resizeListener as () => void)();
	assert.equal(syncCount, 4);

	// Late font readiness after disconnect or without ResizeObserver is safely ignored
	let lateSyncCount = 0;
	let resolveLateFonts!: () => void;
	const lateFontsReady = new Promise<void>((resolve) => {
		resolveLateFonts = resolve;
	});
	const disconnectWithoutObserver = observeFilterTabsOverflow(
		mockContainer,
		() => {
			lateSyncCount++;
		},
		{
			env: {
				ResizeObserver: null,
				window: null,
				document: { fonts: { ready: lateFontsReady } }
			}
		}
	);
	assert.equal(lateSyncCount, 1);
	disconnectWithoutObserver();
	resolveLateFonts();
	await lateFontsReady;
	assert.equal(lateSyncCount, 1);
});

test('the last recipe slot is saveable under the actual household schema', () => {
	const existing = collection(MAX_RECIPES - 1);
	const recipes = insertRecipes(existing, [recipe('imported')]);
	assert.equal(recipes.length, MAX_RECIPES);
	assert.equal(recipes[0].id, 'imported');
	assert.ok(validateAppState({ ...createNewUserState(), recipes }));
	assert.equal(existing.length, MAX_RECIPES - 1);
});

test('a full collection rejects an import without changing the saved kitchen', () => {
	const existing = collection(MAX_RECIPES);
	const before = structuredClone(existing);
	assert.throws(() => insertRecipes(existing, [recipe('imported')]), /250 recipes/);
	assert.deepEqual(existing, before);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: existing }));
	assert.equal(
		validateAppState({ ...createNewUserState(), recipes: [recipe('imported'), ...existing] }),
		null
	);
});

test('generation batches are atomic and replacing an existing ID needs no extra slot', () => {
	const existing = collection(MAX_RECIPES - 2);
	assert.throws(
		() => insertRecipes(existing, [recipe('a'), recipe('b'), recipe('c')]),
		/250 recipes/
	);
	assert.equal(existing.length, MAX_RECIPES - 2);
	const full = insertRecipes(existing, [recipe('a'), recipe('b')]);
	const replacement = { ...recipe('a'), title: 'Updated recipe' };
	const updated = insertRecipes(full, [replacement]);
	assert.equal(updated.length, MAX_RECIPES);
	assert.equal(updated[0].title, 'Updated recipe');
	assert.equal(updated.filter((item) => item.id === 'a').length, 1);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: updated }));
});

test('mergeEditedRecipe keeps live household values on untouched fields so sync ignores stale draft values', () => {
	const base = cloneRecipe({
		...recipe('shared-pasta'),
		saved: true,
		description: '  Original description  ',
		servings: 2,
		image: `/api/recipe-covers/${'1'.repeat(64)}`,
		tags: ['quick', 'weeknight']
	});
	const draft = cloneRecipe({
		...base,
		title: base.title.trim(),
		description: 'Bright lemony weeknight pasta',
		tags: ['quick', 'weeknight']
	});
	const live = cloneRecipe({
		...base,
		servings: 6,
		image: `/api/recipe-covers/${'2'.repeat(64)}`,
		tags: ['family', 'comfort'],
		ingredients: [...base.ingredients, { name: 'parmesan', quantity: 50, unit: 'g' }],
		steps: [...base.steps, 'Finish with grated parmesan.'],
		rating: 5,
		nutritionStale: true
	});

	const result = mergeEditedRecipe(base, draft, live);
	assert.equal(result.status, 'merged');
	assert.equal(result.conflicts.length, 0);
	assert.equal(result.recipe.description, 'Bright lemony weeknight pasta');
	assert.equal(result.recipe.servings, 6);
	assert.equal(result.recipe.image, `/api/recipe-covers/${'2'.repeat(64)}`);
	assert.deepEqual(result.recipe.tags, ['family', 'comfort']);
	assert.deepEqual(result.recipe.ingredients, live.ingredients);
	assert.deepEqual(result.recipe.steps, live.steps);
	assert.equal(result.recipe.rating, 5);
	assert.equal(result.recipe.nutritionStale, true);

	// Simulate client-sync having already advanced context.baseline to live before editor save:
	const advancedBaseline = { ...createNewUserState(), recipes: [live] };
	const localAfterEditorSave = { ...createNewUserState(), recipes: [result.recipe] };
	const mergedSync = mergeKitchenStates(advancedBaseline, localAfterEditorSave, advancedBaseline);
	assert.equal(mergedSync.conflicts.length, 0);
	assert.equal(mergedSync.state.recipes[0].description, 'Bright lemony weeknight pasta');
	assert.equal(mergedSync.state.recipes[0].servings, 6);
	assert.deepEqual(mergedSync.state.recipes[0].ingredients, live.ingredients);
	assert.deepEqual(mergedSync.state.recipes[0].steps, live.steps);
});

test('mergeEditedRecipe surfaces competing field edits and resolves with draft or household choice', () => {
	const base = cloneRecipe({
		...recipe('chili'),
		saved: true,
		title: 'Weeknight Chili',
		description: 'Original notes',
		time: 30
	});
	const draft = cloneRecipe({
		...base,
		title: 'Smoky Chipotle Chili',
		description: 'Added chipotle in adobo',
		nutrition: { ...base.nutrition, calories: 540 }
	});
	const live = cloneRecipe({
		...base,
		title: 'Family Three-Bean Chili',
		time: 45,
		nutrition: { ...base.nutrition, calories: 610 }
	});

	const conflictResult = mergeEditedRecipe(base, draft, live);
	assert.equal(conflictResult.status, 'conflict');
	assert.deepEqual(
		conflictResult.conflicts.map((item) => item.field),
		['title', 'nutrition.calories']
	);
	assert.equal(conflictResult.conflicts[0].draft, 'Smoky Chipotle Chili');
	assert.equal(conflictResult.conflicts[0].household, 'Family Three-Bean Chili');

	const keepDraft = mergeEditedRecipe(base, draft, live, { prefer: 'draft' });
	assert.equal(keepDraft.status, 'merged');
	assert.equal(keepDraft.recipe.title, 'Smoky Chipotle Chili');
	assert.equal(keepDraft.recipe.nutrition.calories, 540);
	assert.equal(keepDraft.recipe.description, 'Added chipotle in adobo');
	assert.equal(keepDraft.recipe.time, 45);

	const keepHousehold = mergeEditedRecipe(base, draft, live, { prefer: 'household' });
	assert.equal(keepHousehold.status, 'merged');
	assert.equal(keepHousehold.recipe.title, 'Family Three-Bean Chili');
	assert.equal(keepHousehold.recipe.nutrition.calories, 610);
	assert.equal(keepHousehold.recipe.description, 'Added chipotle in adobo');
	assert.equal(keepHousehold.recipe.time, 45);
});

test('applyEditedRecipe protects drafts when unsaved or deleted remotely and enforces MAX_RECIPES on re-save', () => {
	const initialCover = `/api/recipe-covers/${'a'.repeat(64)}`;
	const uploadedCover = `/api/recipe-covers/${'f'.repeat(64)}`;
	const base = cloneRecipe({
		...recipe('focaccia'),
		saved: true,
		image: initialCover
	});
	const draft = cloneRecipe({
		...base,
		description: 'Crisp olive oil crust',
		image: uploadedCover
	});

	const unsavedLive = [{ ...cloneRecipe(base), saved: false, time: 55 }];
	const unsavedAttempt = applyEditedRecipe(unsavedLive, base, draft);
	assert.equal(unsavedAttempt.status, 'unsaved');
	assert.equal(unsavedAttempt.recipes, unsavedLive);

	const resavedFromUnsaved = applyEditedRecipe(unsavedLive, base, draft, { resave: true });
	assert.equal(resavedFromUnsaved.status, 'merged');
	assert.equal(resavedFromUnsaved.recipes[0].saved, true);
	assert.equal(resavedFromUnsaved.recipes[0].description, 'Crisp olive oil crust');
	assert.equal(resavedFromUnsaved.recipes[0].time, 55);
	assert.equal(resavedFromUnsaved.recipes[0].image, uploadedCover);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: resavedFromUnsaved.recipes }));

	const deletedAttempt = applyEditedRecipe([], base, draft);
	assert.equal(deletedAttempt.status, 'deleted');
	assert.equal(deletedAttempt.recipes.length, 0);

	const resavedFromDeleted = applyEditedRecipe([], base, draft, { resave: true });
	assert.equal(resavedFromDeleted.status, 'merged');
	assert.equal(resavedFromDeleted.recipes.length, 1);
	assert.equal(resavedFromDeleted.recipes[0].saved, true);
	assert.equal(resavedFromDeleted.recipes[0].image, uploadedCover);

	// Editing a recipe that opened unsaved (#97 openRecipeEditor) saves directly without prompting 'unsaved':
	const unsavedBase = { ...cloneRecipe(base), saved: false, provenance: 'manual' as const };
	const unsavedDraft = { ...cloneRecipe(draft), saved: false, provenance: undefined };
	const unsavedMerged = applyEditedRecipe(
		[{ ...cloneRecipe(unsavedBase), time: 50 }],
		unsavedBase,
		unsavedDraft
	);
	assert.equal(unsavedMerged.status, 'merged');
	assert.equal(unsavedMerged.recipes[0].saved, true);
	assert.equal(unsavedMerged.recipes[0].time, 50);
	assert.equal(unsavedMerged.recipes[0].description, 'Crisp olive oil crust');
	assert.equal(unsavedMerged.recipes[0].provenance, 'manual');

	const resavedManualDeleted = applyEditedRecipe([], unsavedBase, unsavedDraft, { resave: true });
	assert.equal(resavedManualDeleted.status, 'merged');
	assert.equal(resavedManualDeleted.recipes[0].provenance, 'manual');

	const fullKitchen = collection(MAX_RECIPES);
	assert.throws(() => applyEditedRecipe(fullKitchen, base, draft, { resave: true }), /250 recipes/);
});

test('ID-keyed recipe helpers update cloned arrays, skip missing recipes, and detect mid-flight nutrition staleness', () => {
	const state = createNewUserState();
	const initial = [{ ...recipe('soup'), saved: true }];
	const clonedAfterSync = structuredClone(initial);

	const toggled = toggleSavedRecipe(clonedAfterSync, 'soup');
	assert.ok(toggled);
	assert.equal(toggled.saved, false);
	assert.equal(toggled.recipes[0].saved, false);
	assert.equal(toggleSavedRecipe(clonedAfterSync, 'missing'), null);

	const rated = rateRecipeById(clonedAfterSync, state.preferences, 'soup', 4);
	assert.ok(rated);
	assert.equal(rated.recipes[0].rating, 4);
	assert.equal(rated.preferences.ratings?.soup, 4);
	const cleared = rateRecipeById(rated.recipes, rated.preferences, 'soup', undefined);
	assert.ok(cleared);
	assert.equal(cleared.recipes[0].rating, undefined);
	assert.equal('rating' in cleared.recipes[0], false);
	assert.equal(cleared.preferences.ratings?.soup, undefined);
	assert.equal(rateRecipeById(clonedAfterSync, state.preferences, 'missing', 4), null);

	const freshNutrition = {
		calories: 320,
		fat: 12,
		saturatedFat: 3,
		sodium: 480,
		carbs: 38,
		fiber: 6,
		sugar: 5,
		protein: 14
	};
	const requestedSnapshot = cloneRecipe(clonedAfterSync[0]);
	const refreshedClean = applyNutritionRefresh(
		clonedAfterSync,
		'soup',
		requestedSnapshot,
		freshNutrition
	);
	assert.ok(refreshedClean);
	assert.equal(refreshedClean.applied, true);
	assert.equal(refreshedClean.nutritionStale, false);
	assert.deepEqual(refreshedClean.recipes[0].nutrition, freshNutrition);
	assert.equal(refreshedClean.recipes[0].nutritionStale, false);

	// Mid-flight servings change discards stale AI nutrition even when latest.nutritionStale was false:
	const servingsChangedInFlight = [
		{
			...clonedAfterSync[0],
			servings: clonedAfterSync[0].servings + 2,
			nutritionStale: false
		}
	];
	const refreshedServingsStale = applyNutritionRefresh(
		servingsChangedInFlight,
		'soup',
		requestedSnapshot,
		freshNutrition
	);
	assert.ok(refreshedServingsStale);
	assert.equal(refreshedServingsStale.applied, false);
	assert.equal(refreshedServingsStale.reason, 'quantities-changed');
	assert.equal(refreshedServingsStale.nutritionStale, true);
	assert.equal(refreshedServingsStale.recipes[0].nutritionStale, true);
	assert.deepEqual(refreshedServingsStale.recipes[0].nutrition, clonedAfterSync[0].nutrition);

	// Mid-flight ingredients change also discards stale AI nutrition and sets nutritionStale: true:
	const ingredientsChangedInFlight = [
		{
			...clonedAfterSync[0],
			ingredients: [
				...clonedAfterSync[0].ingredients,
				{ name: 'heavy cream', quantity: 0.5, unit: 'cup' }
			],
			nutritionStale: false
		}
	];
	const refreshedIngredientsStale = applyNutritionRefresh(
		ingredientsChangedInFlight,
		'soup',
		requestedSnapshot,
		freshNutrition
	);
	assert.ok(refreshedIngredientsStale);
	assert.equal(refreshedIngredientsStale.applied, false);
	assert.equal(refreshedIngredientsStale.reason, 'quantities-changed');
	assert.equal(refreshedIngredientsStale.nutritionStale, true);
	assert.equal(refreshedIngredientsStale.recipes[0].nutritionStale, true);
	assert.deepEqual(refreshedIngredientsStale.recipes[0].nutrition, clonedAfterSync[0].nutrition);

	// Mid-flight manual nutrition edit keeps newer household nutrition and non-stale flag untouched:
	const manualNutrition = {
		calories: 510,
		fat: 20,
		saturatedFat: 6,
		sodium: 620,
		carbs: 44,
		fiber: 7,
		sugar: 8,
		protein: 29
	};
	const manualNutritionEditedInFlight = [
		{
			...clonedAfterSync[0],
			nutrition: manualNutrition,
			nutritionStale: false
		}
	];
	const refreshedAfterManualNutrition = applyNutritionRefresh(
		manualNutritionEditedInFlight,
		'soup',
		{ ...requestedSnapshot, nutritionStale: true },
		freshNutrition
	);
	assert.ok(refreshedAfterManualNutrition);
	assert.equal(refreshedAfterManualNutrition.applied, false);
	assert.equal(refreshedAfterManualNutrition.reason, 'nutrition-changed');
	assert.equal(refreshedAfterManualNutrition.nutritionStale, false);
	assert.equal(refreshedAfterManualNutrition.recipes, manualNutritionEditedInFlight);
	assert.deepEqual(refreshedAfterManualNutrition.recipes[0].nutrition, manualNutrition);
	assert.equal(refreshedAfterManualNutrition.recipes[0].nutritionStale, false);

	// Mid-flight cleared manual nutrition keeps zeroed values and preserves nutritionStale: true:
	const zeroedNutrition = createBlankRecipe('zero').nutrition;
	const zeroedInFlight = [
		{
			...clonedAfterSync[0],
			provenance: 'manual' as const,
			nutrition: zeroedNutrition,
			nutritionStale: true
		}
	];
	const refreshedAfterZeroedNutrition = applyNutritionRefresh(
		zeroedInFlight,
		'soup',
		{ ...requestedSnapshot, nutritionStale: false },
		freshNutrition
	);
	assert.ok(refreshedAfterZeroedNutrition);
	assert.equal(refreshedAfterZeroedNutrition.applied, false);
	assert.equal(refreshedAfterZeroedNutrition.reason, 'nutrition-changed');
	assert.equal(refreshedAfterZeroedNutrition.nutritionStale, true);
	assert.equal(refreshedAfterZeroedNutrition.recipes, zeroedInFlight);
	assert.deepEqual(refreshedAfterZeroedNutrition.recipes[0].nutrition, zeroedNutrition);
	assert.equal(refreshedAfterZeroedNutrition.recipes[0].nutritionStale, true);

	// Mid-flight nutritionStale flag change alone keeps household state untouched:
	const staleFlagConfirmedInFlight = [{ ...clonedAfterSync[0], nutritionStale: false }];
	const refreshedAfterStaleCleared = applyNutritionRefresh(
		staleFlagConfirmedInFlight,
		'soup',
		{ ...requestedSnapshot, nutritionStale: true },
		freshNutrition
	);
	assert.ok(refreshedAfterStaleCleared);
	assert.equal(refreshedAfterStaleCleared.applied, false);
	assert.equal(refreshedAfterStaleCleared.reason, 'nutrition-changed');
	assert.equal(refreshedAfterStaleCleared.nutritionStale, false);
	assert.deepEqual(refreshedAfterStaleCleared.recipes[0].nutrition, clonedAfterSync[0].nutrition);
	assert.equal(refreshedAfterStaleCleared.recipes[0].nutritionStale, false);

	const staleFlagMarkedInFlight = [{ ...clonedAfterSync[0], nutritionStale: true }];
	const refreshedAfterStaleMarked = applyNutritionRefresh(
		staleFlagMarkedInFlight,
		'soup',
		{ ...requestedSnapshot, nutritionStale: false },
		freshNutrition
	);
	assert.ok(refreshedAfterStaleMarked);
	assert.equal(refreshedAfterStaleMarked.applied, false);
	assert.equal(refreshedAfterStaleMarked.reason, 'nutrition-changed');
	assert.equal(refreshedAfterStaleMarked.nutritionStale, true);
	assert.deepEqual(refreshedAfterStaleMarked.recipes[0].nutrition, clonedAfterSync[0].nutrition);
	assert.equal(refreshedAfterStaleMarked.recipes[0].nutritionStale, true);

	assert.equal(
		applyNutritionRefresh(clonedAfterSync, 'missing', requestedSnapshot, freshNutrition),
		null
	);
});

test('blank recipe starts with expected defaults and zeroed nutrition', () => {
	const blank = createBlankRecipe('manual-blank');
	assert.equal(blank.id, 'manual-blank');
	assert.equal(blank.title, '');
	assert.equal(blank.time, 30);
	assert.equal(blank.servings, 2);
	assert.deepEqual(blank.tags, []);
	assert.deepEqual(blank.ingredients, [{ name: '', quantity: 1, unit: 'piece' }]);
	assert.deepEqual(blank.steps, ['']);
	assert.equal(hasZeroNutrition(blank.nutrition), true);
});

test('finalizeManualRecipe sets manual provenance, saved flag, and stale nutrition only when zeroed', () => {
	const zeroDraft = {
		...createBlankRecipe('grandma-stew'),
		title: 'Grandma’s Beef Stew',
		cuisine: 'Homestyle',
		difficulty: 'Easy',
		tags: ['comfort', 'family'],
		ingredients: [{ name: 'beef chuck', quantity: 2, unit: 'lb' }],
		steps: ['Simmer gently until tender.']
	};
	const savedZero = finalizeManualRecipe(zeroDraft);
	assert.equal(savedZero.provenance, 'manual');
	assert.equal(savedZero.saved, true);
	assert.equal(savedZero.nutritionStale, true);

	const inserted = insertRecipes(collection(2), [savedZero]);
	assert.equal(inserted[0].id, 'grandma-stew');
	assert.ok(validateAppState({ ...createNewUserState(), recipes: inserted }));

	// Entering nutrition values in the editor clears nutritionStale on a manual recipe:
	const enteredNutrition = mergeEditedRecipe(
		cloneRecipe(savedZero),
		{
			...cloneRecipe(savedZero),
			nutrition: { ...savedZero.nutrition, calories: 480, protein: 38 }
		},
		cloneRecipe(savedZero)
	);
	assert.equal(enteredNutrition.status, 'merged');
	assert.equal(enteredNutrition.nutritionNeedsRefresh, false);
	assert.equal(enteredNutrition.recipe.provenance, 'manual');
	assert.equal(enteredNutrition.recipe.nutritionStale, false);

	const withNutrition = finalizeManualRecipe({
		...zeroDraft,
		id: 'grandma-stew-nutrition',
		nutrition: { ...zeroDraft.nutrition, calories: 480, protein: 38 }
	});
	assert.equal(withNutrition.provenance, 'manual');
	assert.equal(withNutrition.saved, true);
	assert.equal(withNutrition.nutritionStale, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [withNutrition] }));

	const full = collection(MAX_RECIPES);
	assert.throws(() => insertRecipes(full, [savedZero]), /250 recipes/);
});

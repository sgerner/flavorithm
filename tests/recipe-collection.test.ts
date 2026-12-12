import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInitialState, createNewUserState, seedRecipes } from '#lib/data.ts';
import {
	COOKING_TIME_VALUES,
	evaluateRecipeConflicts,
	rankPantryRecipes,
	rankRecipes
} from '#lib/discovery.ts';
import { indexUsablePantry, matchRecipePantry } from '#lib/domain.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import {
	completeRecipe,
	cookPlannedMeal,
	deleteMeal,
	reopenMeal,
	saveEditedRecipe,
	upsertRecipe
} from '#lib/kitchen-workflows.ts';
import { mergeKitchenStates } from '#lib/offline-sync.ts';
import { groupRecipeIngredients, groupRecipeSteps } from '#lib/recipe-detail.ts';
import { AIRequestSchema } from '#lib/server/ai.ts';
import { validateKitchenState } from '#lib/state-schema.ts';
import type { Ingredient, Meal, Preferences, Recipe } from '#lib/types.ts';
import {
	applyEditedRecipe,
	applyNutritionRefresh,
	buildRecipeCookHistoryIndex,
	buildRecipeFacetPickerOptions,
	cloneRecipe,
	COPY_RECIPE_SUFFIX,
	createBlankRecipe,
	createDuplicateRecipeDraft,
	createRecipeSortState,
	DEFAULT_RECIPE_FILTER,
	PANTRY_RECIPE_FILTER,
	DEFAULT_VIEW_SORT,
	effectiveRecipeRating,
	filterRecipes,
	filterRecipesByFacets,
	filterTabScrollTarget,
	filterTabsOverflow,
	finalizeManualRecipe,
	formatDuplicateRecipeTitle,
	formatRecentCookDates,
	formatRecipeCookDetailSummary,
	formatRecipeCookMeta,
	formatRecipeMaxTimeLabel,
	formatRecipeRatingFilterLabel,
	formatRecipeShareText,
	formatRelativeCookDate,
	hasActiveRecipeFilters,
	hasZeroNutrition,
	insertRecipes,
	listRecipeCuisines,
	listRecipeTags,
	matchesRecipeSearch,
	MAX_RECIPES,
	measureFilterTabsOverflow,
	mergeEditedRecipe,
	observeFilterTabsOverflow,
	pickRandomRecipe,
	rateRecipeById,
	RECIPE_MAX_TIME_OPTIONS,
	RECIPE_PRESET_FILTERS,
	RECIPE_RATING_FILTER_OPTIONS,
	RECIPE_SORT_OPTIONS,
	recipeShareFilename,
	recipeSourceSearchText,
	resetRecipeFilterState,
	scrollActiveFilterTab,
	setRecipesHidden,
	sharePlainText,
	sortRecipes,
	toggleRecipeCuisineFilter,
	toggleRecipePresetFilter,
	toggleRecipeTagFilter,
	toggleSavedRecipe,
	unsaveRecipes,
	validateDuplicateRecipeScaling,
	visibleRecipesForView
} from '#lib/recipe-collection.ts';
import {
	createDraftBaseline,
	insertDraftStep,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	recipeDetailTimeBadges,
	validateRecipeDraft
} from '#lib/recipe-draft.ts';
import {
	applyRecipeBadgeFilter,
	applyRecipeFacetOption,
	DEFAULT_CARD_TAG_LIMIT,
	isRecipeBrowseView,
	isRecipeCuisineActive,
	isRecipeTagActive,
	removeRecipeTagFilter,
	resolveRecipeBrowseView,
	resolveRecipeCardTags,
	resolveRecipeFacetPickerDisplay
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
		showHiddenRecipes: false,
		tags: [],
		cuisine: '',
		ratingFilter: 'any',
		maxTime: null,
		pantryOnly: false,
		pantryReadiness: 'any',
		presets: []
	});
	assert.equal(hasActiveRecipeFilters(defaults), false);
	assert.equal(hasActiveRecipeFilters({ ...defaults, filter: 'High protein' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, query: 'dal' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, showHiddenRecipes: true }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, tags: ['soup'] }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, cuisine: 'Thai' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, hideConflictingRecipes: true }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, ratingFilter: '4+' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, ratingFilter: 'unrated' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, maxTime: 30 }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, pantryOnly: true }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, presets: ['Plant-powered'] }), true);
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

test('mergeEditedRecipe clears nutritionStale on combined quantity and non-zero macro edits, keeps High protein matches, and flags concurrent quantity mismatches', () => {
	const base = cloneRecipe({
		...recipe('protein-bowl'),
		saved: true,
		servings: 2,
		nutrition: {
			calories: 420,
			fat: 14,
			saturatedFat: 3,
			sodium: 520,
			carbs: 48,
			fiber: 8,
			sugar: 5,
			protein: 20
		},
		nutritionStale: true
	});

	// 1. Scaling servings + ingredients alongside non-zero macro updates clears nutritionStale and passes High protein filter.
	const combinedDraft = cloneRecipe({
		...base,
		servings: 4,
		ingredients: [...base.ingredients, { name: 'grilled chicken', quantity: 300, unit: 'g' }],
		nutrition: {
			...base.nutrition,
			calories: 560,
			protein: 34
		}
	});
	const combined = mergeEditedRecipe(base, combinedDraft, cloneRecipe(base));
	assert.equal(combined.status, 'merged');
	assert.equal(combined.recipe.nutritionStale, false);
	assert.equal(combined.nutritionNeedsRefresh, false);
	const highProteinMatches = filterRecipes([combined.recipe], 'saved', {
		filter: 'High protein',
		query: '',
		showHiddenRecipes: false
	});
	assert.deepEqual(
		highProteinMatches.map((item) => item.id),
		['protein-bowl']
	);

	// 2. Deleted-recipe resave branch also clears nutritionStale on combined quantity + non-zero macro edits.
	const resaved = mergeEditedRecipe(base, combinedDraft, undefined, { resave: true });
	assert.equal(resaved.status, 'merged');
	assert.equal(resaved.recipe.nutritionStale, false);
	assert.equal(resaved.nutritionNeedsRefresh, false);

	// 3. Concurrent household quantity update + local macro edit for older quantities keeps nutritionStale true across saveEditedRecipe({ preserveNutritionStale: true }).
	const liveHouseholdQuantities = cloneRecipe({
		...base,
		servings: 6,
		ingredients: [...base.ingredients, { name: 'tofu', quantity: 250, unit: 'g' }],
		nutritionStale: false
	});
	const localMacroDraft = cloneRecipe({
		...base,
		nutrition: {
			...base.nutrition,
			calories: 510,
			protein: 29
		}
	});
	const concurrent = mergeEditedRecipe(base, localMacroDraft, liveHouseholdQuantities);
	assert.equal(concurrent.status, 'merged');
	assert.equal(concurrent.recipe.servings, 6);
	assert.equal(concurrent.recipe.nutrition.protein, 29);
	assert.equal(concurrent.recipe.nutritionStale, true);
	assert.equal(concurrent.nutritionNeedsRefresh, true);

	const persisted = saveEditedRecipe(
		{ ...createNewUserState(), recipes: [liveHouseholdQuantities] },
		{ ...concurrent.recipe, saved: true },
		new Date('2026-10-22T12:00:00Z'),
		{ preserveNutritionStale: true }
	);
	assert.equal(persisted.recipes[0].nutritionStale, true);

	// 4. Clearing macros to all zero marks nutritionStale true without triggering refresh toast.
	const zeroedDraft = cloneRecipe({
		...base,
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
	const zeroed = mergeEditedRecipe(base, zeroedDraft, cloneRecipe(base));
	assert.equal(zeroed.status, 'merged');
	assert.equal(zeroed.recipe.nutritionStale, true);
	assert.equal(zeroed.nutritionNeedsRefresh, false);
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

test('listRecipeTags and listRecipeCuisines aggregate case-insensitively with view scoping and zero-count active preservation', () => {
	const items = [
		{
			...recipe('r-thai-soup'),
			title: 'Coconut Tom Kha',
			cuisine: 'Thai',
			tags: ['Soup', 'soup', 'Quick'],
			saved: true,
			hidden: false
		},
		{
			...recipe('r-thai-noodles'),
			title: 'Pad Kee Mao',
			cuisine: 'thai',
			tags: ['noodles', 'quick'],
			saved: false,
			hidden: false
		},
		{
			...recipe('r-hidden-mexican'),
			title: 'Birria Tacos',
			cuisine: 'Mexican',
			tags: ['slow-cooked'],
			saved: true,
			hidden: true
		}
	];

	const discoverVisible = visibleRecipesForView(items, 'discover', false);
	assert.equal(discoverVisible.length, 2);
	assert.deepEqual(listRecipeCuisines(discoverVisible), [{ key: 'thai', label: 'Thai', count: 2 }]);
	assert.deepEqual(listRecipeTags(discoverVisible), [
		{ key: 'noodles', label: 'noodles', count: 1 },
		{ key: 'quick', label: 'Quick', count: 2 },
		{ key: 'soup', label: 'Soup', count: 1 }
	]);

	const savedVisible = visibleRecipesForView(items, 'saved', false);
	assert.equal(savedVisible.length, 1);
	assert.deepEqual(listRecipeTags(savedVisible, ['noodles']), [
		{ key: 'noodles', label: 'noodles', count: 0 },
		{ key: 'quick', label: 'Quick', count: 1 },
		{ key: 'soup', label: 'Soup', count: 1 }
	]);
	assert.deepEqual(listRecipeCuisines(savedVisible, 'Italian'), [
		{ key: 'italian', label: 'Italian', count: 0 },
		{ key: 'thai', label: 'Thai', count: 1 }
	]);

	const pickerOptions = buildRecipeFacetPickerOptions(discoverVisible, {
		tags: ['soup'],
		cuisine: 'thai'
	});
	assert.equal(pickerOptions[0]?.id, 'all');
	assert.equal(pickerOptions[0]?.selected, false);
	assert.equal(pickerOptions.find((o) => o.id === 'cuisine:thai')?.selected, true);
	assert.equal(pickerOptions.find((o) => o.id === 'tag:soup')?.selected, true);
	assert.equal(pickerOptions.find((o) => o.id === 'tag:quick')?.detail, 'Tag · 1 recipe');
	assert.equal(
		pickerOptions.find((o) => o.id === 'tag:noodles'),
		undefined
	);

	// Cuisines count across active tags (retaining alternate cuisines), while tags count conjunctively across active cuisine + active tags
	const multiCuisineItems = [
		...discoverVisible,
		{
			...recipe('r-italian-soup'),
			title: 'Tuscan Bean Soup',
			cuisine: 'Italian',
			tags: ['Soup', 'vegetarian'],
			saved: true,
			hidden: false
		},
		{
			...recipe('r-mexican-tacos'),
			title: 'Street Corn Tacos',
			cuisine: 'Mexican',
			tags: ['tacos', 'vegetarian'],
			saved: false,
			hidden: false
		}
	];
	const scopedWithThaiAndSoup = buildRecipeFacetPickerOptions(multiCuisineItems, {
		tags: ['soup'],
		cuisine: 'thai'
	});
	// Alternate cuisine 'Italian' matches active tag 'soup' so it stays visible with count 1; 'Mexican' has 0 'soup' matches so it is omitted
	assert.equal(
		scopedWithThaiAndSoup.find((o) => o.id === 'cuisine:italian')?.detail,
		'Cuisine · 1 recipe'
	);
	assert.equal(
		scopedWithThaiAndSoup.find((o) => o.id === 'cuisine:thai')?.detail,
		'Cuisine · 1 recipe'
	);
	assert.equal(
		scopedWithThaiAndSoup.find((o) => o.id === 'cuisine:mexican'),
		undefined
	);
	// 'vegetarian' only appears on Italian soup, not Thai soup, so conjunctive tag scoping omits it while Thai is selected
	assert.equal(
		scopedWithThaiAndSoup.find((o) => o.id === 'tag:vegetarian'),
		undefined
	);

	// Active zero-match selections remain visible so users can see and toggle them off
	const zeroMatchActive = buildRecipeFacetPickerOptions(multiCuisineItems, {
		tags: ['gluten-free'],
		cuisine: 'French'
	});
	assert.equal(
		zeroMatchActive.find((o) => o.id === 'cuisine:french')?.detail,
		'Cuisine · 0 recipes'
	);
	assert.equal(zeroMatchActive.find((o) => o.id === 'cuisine:french')?.selected, true);
	assert.equal(zeroMatchActive.find((o) => o.id === 'tag:gluten-free')?.detail, 'Tag · 0 recipes');
	assert.equal(zeroMatchActive.find((o) => o.id === 'tag:gluten-free')?.selected, true);
});

test('filterRecipes and sortRecipes support custom tags, cuisines, and all five sort modes', () => {
	assert.deepEqual(DEFAULT_VIEW_SORT, { discover: 'recommended', saved: 'title' });
	assert.deepEqual(createRecipeSortState(), { discover: 'recommended', saved: 'title' });
	assert.deepEqual(
		RECIPE_SORT_OPTIONS.map((o) => o.label),
		[
			'Recommended',
			'Title (A-Z)',
			'Cooking time',
			'Highest rated',
			'Recently added',
			'Recently cooked',
			'Longest since cooked',
			'Most cooked'
		]
	);

	assert.deepEqual(toggleRecipeTagFilter([], 'Soup'), ['Soup']);
	assert.deepEqual(toggleRecipeTagFilter(['Soup'], 'soup', true), []);
	assert.deepEqual(toggleRecipeTagFilter(['Soup'], 'soup', false), ['Soup']);
	assert.equal(toggleRecipeCuisineFilter('', 'Thai'), 'Thai');
	assert.equal(toggleRecipeCuisineFilter('Thai', 'thai', true), '');
	assert.equal(toggleRecipeCuisineFilter('Thai', 'thai', false), 'Thai');

	const base = [
		{
			...recipe('oldest'),
			title: 'Zucchini Fritters',
			cuisine: 'Mediterranean',
			tags: ['vegetarian', 'quick'],
			time: 25,
			rating: 3,
			saved: true
		},
		{
			...recipe('middle'),
			title: 'Apple Galette',
			cuisine: 'French',
			tags: ['baking', 'vegetarian'],
			time: 50,
			rating: 5,
			saved: true
		}
	];
	const newest = {
		...recipe('newest'),
		title: 'Miso Ramen',
		cuisine: 'Japanese',
		tags: ['soup', 'comfort'],
		time: 18,
		rating: undefined,
		saved: true
	};
	const inserted = insertRecipes(base, [newest]);

	// Recently added preserves newest-first insertRecipes order
	assert.deepEqual(
		sortRecipes(inserted, 'recent').map((r) => r.id),
		['newest', 'oldest', 'middle']
	);

	// Title (A-Z) sorts alphabetically
	assert.deepEqual(
		sortRecipes(inserted, 'title').map((r) => r.title),
		['Apple Galette', 'Miso Ramen', 'Zucchini Fritters']
	);

	// Cooking time sorts fastest first
	assert.deepEqual(
		sortRecipes(inserted, 'time').map((r) => r.id),
		['newest', 'oldest', 'middle']
	);

	// Highest rated honors preferences.ratings overrides then recipe.rating
	const preferences = {
		...createNewUserState().preferences,
		ratings: { newest: 4 }
	};
	assert.deepEqual(
		sortRecipes(inserted, 'rating', { preferences }).map((r) => r.id),
		['middle', 'newest', 'oldest']
	);

	// Recommended delegates to rank callback
	assert.deepEqual(
		sortRecipes(inserted, 'recommended', {
			rank: (items) => [...items].reverse()
		}).map((r) => r.id),
		['middle', 'oldest', 'newest']
	);

	// Filtering by custom tag and cuisine (case-insensitive)
	const vegMatches = filterRecipes(inserted, 'saved', {
		...resetRecipeFilterState(),
		tags: ['VEGETARIAN']
	});
	assert.deepEqual(
		vegMatches.map((r) => r.id),
		['oldest', 'middle']
	);

	const frenchVeg = filterRecipes(inserted, 'saved', {
		...resetRecipeFilterState(),
		tags: ['vegetarian'],
		cuisine: 'french'
	});
	assert.deepEqual(
		frenchVeg.map((r) => r.id),
		['middle']
	);
});

test('finalizeManualRecipe normalizes cleared source fields to undefined and matchesRecipeSearch indexes sourceName and URL domain/path tokens without matching https', () => {
	const blanked = finalizeManualRecipe({
		...recipe('manual-cleared'),
		source: '   ',
		sourceName: '   '
	});
	assert.equal(blanked.source, undefined);
	assert.equal(blanked.sourceName, undefined);
	assert.equal('source' in blanked, false);
	assert.equal('sourceName' in blanked, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [blanked] }));

	const attributed = finalizeManualRecipe({
		...recipe('manual-attributed'),
		title: 'Weeknight Braised Beans',
		cuisine: 'Mediterranean',
		tags: ['beans'],
		source: '  https://www.seriouseats.com/braised-white-beans-kale-recipe  ',
		sourceName: '  Salt, Fat, Acid, Heat  '
	});
	assert.equal(attributed.source, 'https://www.seriouseats.com/braised-white-beans-kale-recipe');
	assert.equal(attributed.sourceName, 'Salt, Fat, Acid, Heat');
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [attributed] }));

	assert.equal(matchesRecipeSearch(attributed, 'Salt, Fat'), true);
	assert.equal(matchesRecipeSearch(attributed, 'seriouseats.com'), true);
	assert.equal(matchesRecipeSearch(attributed, 'seriouseats'), true);
	assert.equal(matchesRecipeSearch(attributed, 'braised-white-beans'), true);
	assert.equal(matchesRecipeSearch(attributed, 'white beans kale'), true);
	assert.equal(
		matchesRecipeSearch(attributed, 'https'),
		false,
		'searching "https" must not match all web-imported recipes'
	);
	assert.equal(recipeSourceSearchText('http://insecure.example/recipe'), '');
	assert.equal(recipeSourceSearchText('https://user:pass@recipes.example/secret'), '');

	const accented = finalizeManualRecipe({
		...recipe('manual-accented-source'),
		title: 'Crème Brûlée',
		cuisine: 'French',
		tags: ['dessert'],
		sourceName: 'J. Kenji López-Alt · Bon Appétit'
	});
	assert.equal(matchesRecipeSearch(accented, 'lopez'), true);
	assert.equal(matchesRecipeSearch(accented, 'bon appetit'), true);
	assert.equal(matchesRecipeSearch(accented, 'López-Alt'), true);
	assert.equal(matchesRecipeSearch(accented, 'creme brulee'), true);
});

test('createDuplicateRecipeDraft assigns fresh ID, appends (Copy), scales ingredients, clears personal flags, and clamps editor limits', () => {
	const coverHash = 'a'.repeat(64);
	const source = {
		...structuredClone(seedRecipes[0]),
		id: 'source-dish',
		title: 'Lemon Herb Chicken',
		image: `/api/recipe-covers/${coverHash}`,
		source: 'https://example.com/recipes/lemon-herb-chicken',
		servings: 2,
		ingredients: [
			{ name: 'Chicken thighs', quantity: 12, unit: 'oz' },
			{ name: 'Baking powder', quantity: 0.125, unit: 'tsp' }
		],
		rating: 5,
		hidden: true,
		saved: true,
		sampleSaved: true
	};

	// Unscaled duplicate keeps exact quantities while clearing rating/hidden/saved/sampleSaved
	const unscaled = createDuplicateRecipeDraft(source, { id: 'dup-unscaled' });
	assert.equal(unscaled.id, 'dup-unscaled');
	assert.equal(unscaled.title, 'Lemon Herb Chicken (Copy)');
	assert.equal(unscaled.servings, 2);
	assert.equal(unscaled.ingredients[0].quantity, 12);
	assert.equal(unscaled.ingredients[1].quantity, 0.125);
	assert.equal(unscaled.image, `/api/recipe-covers/${coverHash}`);
	assert.equal(unscaled.source, 'https://example.com/recipes/lemon-herb-chicken');
	assert.equal(unscaled.saved, false);
	assert.equal('rating' in unscaled, false);
	assert.equal('hidden' in unscaled, false);
	assert.equal('sampleSaved' in unscaled, false);

	// Scaled duplicate scales ingredient quantities to target servings
	const scaled = createDuplicateRecipeDraft(source, { id: 'dup-scaled', servings: 5 });
	assert.equal(scaled.servings, 5);
	assert.equal(scaled.ingredients[0].quantity, 30);
	assert.equal(scaled.ingredients[1].quantity, 0.31);

	// Long title, >60 ingredients, >40 steps, >30 tags, and insecure URLs are clamped/sanitized
	const oversizedTitle = 'Spicy Weeknight Sheet-Pan '.repeat(10);
	assert.equal(formatDuplicateRecipeTitle(oversizedTitle).length <= 200, true);
	assert.equal(formatDuplicateRecipeTitle(oversizedTitle).endsWith(COPY_RECIPE_SUFFIX), true);
	assert.equal(formatDuplicateRecipeTitle('   '), 'Recipe (Copy)');

	const oversized = createDuplicateRecipeDraft(
		{
			...source,
			title: oversizedTitle,
			image: 'http://insecure.example/photo.jpg',
			source: 'https://user:secret@example.com/private',
			tags: Array.from({ length: 45 }, (_, i) => `tag-${i}`),
			ingredients: Array.from({ length: 75 }, (_, i) => ({
				name: `Ingredient ${i}`,
				quantity: 1,
				unit: 'cup'
			})),
			steps: Array.from({ length: 55 }, (_, i) => `Step ${i + 1}`)
		},
		{ id: 'dup-clamped' }
	);
	assert.equal(oversized.title.length <= 200, true);
	assert.equal(oversized.title.endsWith(' (Copy)'), true);
	assert.equal(oversized.ingredients.length, MAX_DRAFT_INGREDIENTS);
	assert.equal(oversized.steps.length, MAX_DRAFT_STEPS);
	assert.equal(oversized.tags.length, 30);
	assert.equal(oversized.image, '');
	assert.equal(oversized.source, undefined);
	assert.equal(oversized.nutritionStale, true);

	const finalized = finalizeManualRecipe(scaled, createDraftBaseline(scaled));
	assert.equal(finalized.saved, true);
	assert.equal(finalized.provenance, 'manual');
	assert.equal(finalized.nutritionStale, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [source, finalized] }));

	// Duplicating and sharing a recipe with prepTime and cookTime preserves and formats breakdown
	const timedCopy = createDuplicateRecipeDraft(
		{ ...source, prepTime: 10, cookTime: 0, time: 490 },
		{ id: 'dup-timed' }
	);
	assert.equal(timedCopy.prepTime, 10);
	assert.equal(timedCopy.cookTime, 0);
	assert.equal(timedCopy.time, 490);
	const finalizedTimed = finalizeManualRecipe(timedCopy, createDraftBaseline(timedCopy));
	assert.equal(finalizedTimed.prepTime, 10);
	assert.equal(finalizedTimed.cookTime, 0);
	assert.equal(finalizedTimed.time, 490);
	assert.match(
		formatRecipeShareText(finalizedTimed),
		/Prep 10 min · Cook 0 min · Total 8 hr 10 min · 2 servings/
	);
});

test('duplicating a valid source whose scaled quantity exceeds editor bounds does not silently clip, blocks unreviewed saves, and marks nutritionStale after review', () => {
	// Valid 1-serving source recipe with 600,000 g (<= 1,000,000 schema & editor limit) and current nutrition
	const bulkSource = {
		...structuredClone(seedRecipes[0]),
		id: 'bulk-brine',
		title: 'Bakery Poolish',
		servings: 1,
		ingredients: [
			{ name: 'Water', quantity: 600_000, unit: 'g' },
			{ name: 'Instant yeast', quantity: 500, unit: 'g' }
		],
		nutrition: {
			calories: 240,
			fat: 1,
			saturatedFat: 0,
			sodium: 15,
			carbs: 48,
			fiber: 2,
			sugar: 0,
			protein: 8
		},
		nutritionStale: false,
		saved: true
	};
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [bulkSource] }));

	// Unscaled duplicate (1 serving) stays within bounds and keeps nutrition current
	assert.equal(validateDuplicateRecipeScaling(bulkSource, 1), '');
	const unscaledCopy = createDuplicateRecipeDraft(bulkSource, { id: 'bulk-copy-1x', servings: 1 });
	assert.equal(unscaledCopy.ingredients[0].quantity, 600_000);
	assert.equal(unscaledCopy.nutritionStale, false);
	const savedUnscaled = finalizeManualRecipe(unscaledCopy, createDraftBaseline(unscaledCopy));
	assert.equal(savedUnscaled.nutritionStale, false);

	// Scaling to 2 servings produces 1,200,000 g (> 1,000,000 editor limit): never silently clipped to 1,000,000
	const scalingWarning = validateDuplicateRecipeScaling(bulkSource, 2);
	assert.match(scalingWarning, /Water/);
	assert.match(scalingWarning, /1,200,000 g/);
	assert.match(scalingWarning, /1,000,000/);

	const overflowDraft = createDuplicateRecipeDraft(bulkSource, { id: 'bulk-copy-2x', servings: 2 });
	const overflowBaseline = createDraftBaseline(overflowDraft);
	assert.equal(overflowDraft.servings, 2);
	assert.equal(overflowDraft.ingredients[0].quantity, 1_200_000);
	assert.equal(overflowDraft.ingredients[1].quantity, 1_000);
	assert.equal(overflowDraft.nutritionStale, true);

	// Both validateRecipeDraft and finalizeManualRecipe reject saving the unrepresentable 1,200,000 g draft
	const draftCheck = validateRecipeDraft(overflowDraft, { baseline: overflowBaseline });
	assert.equal(draftCheck.ok, false);
	assert.throws(
		() => finalizeManualRecipe(overflowDraft, overflowBaseline),
		/Ingredient 1 \(1,200,000 g\) exceeds the 1,000,000 limit/
	);

	// Reviewing the ingredient to 1,000,000 g (or converting to 1,200 kg) allows saving and marks nutritionStale: true
	const reviewedClipped = structuredClone(overflowDraft);
	reviewedClipped.ingredients[0].quantity = 1_000_000;
	const savedClipped = finalizeManualRecipe(reviewedClipped, overflowBaseline);
	assert.equal(savedClipped.ingredients[0].quantity, 1_000_000);
	assert.equal(savedClipped.nutritionStale, true);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [bulkSource, savedClipped] }));

	const reviewedConverted = structuredClone(overflowDraft);
	reviewedConverted.ingredients[0] = { name: 'Water', quantity: 1_200, unit: 'kg' };
	const savedConverted = finalizeManualRecipe(reviewedConverted, overflowBaseline);
	assert.equal(savedConverted.ingredients[0].quantity, 1_200);
	assert.equal(savedConverted.ingredients[0].unit, 'kg');
	assert.equal(savedConverted.nutritionStale, true);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [bulkSource, savedConverted] }));

	// Also covers scaled underflow below 0.000001 editor minimum
	const microSource = {
		...bulkSource,
		id: 'micro-batch',
		servings: 100,
		ingredients: [{ name: 'Saffron', quantity: 0.000001, unit: 'g' }]
	};
	assert.match(validateDuplicateRecipeScaling(microSource, 1), /0\.000001/);
	const underflowDraft = createDuplicateRecipeDraft(microSource, {
		id: 'micro-copy-1x',
		servings: 1
	});
	assert.equal(underflowDraft.ingredients[0].quantity, 1e-8);
	assert.equal(underflowDraft.nutritionStale, true);
	assert.throws(
		() => finalizeManualRecipe(underflowDraft, createDraftBaseline(underflowDraft)),
		/below the 0\.000001 minimum/
	);
});

test('finalizeManualRecipe uses draft baseline to mark nutritionStale when servings or ingredients change without nutrition edits', () => {
	const duplicateDraft = createDuplicateRecipeDraft(seedRecipes[0], {
		id: 'dup-nutrition',
		servings: 4
	});
	const baseline = createDraftBaseline(duplicateDraft);

	// Title/step tweak only -> nutritionStale remains false
	const titleTweak = finalizeManualRecipe(
		{ ...duplicateDraft, title: 'Garlicky Lemon Chicken' },
		baseline
	);
	assert.equal(titleTweak.nutritionStale, false);

	// Ingredient edit without nutrition update -> nutritionStale becomes true
	const editedIngredients = structuredClone(duplicateDraft);
	editedIngredients.ingredients[0].quantity += 4;
	const savedStaleFromIngredient = finalizeManualRecipe(editedIngredients, baseline);
	assert.equal(savedStaleFromIngredient.nutritionStale, true);

	// Servings edit inside editor without nutrition update -> nutritionStale becomes true
	const editedServings = { ...structuredClone(duplicateDraft), servings: 6 };
	const savedStaleFromServings = finalizeManualRecipe(editedServings, baseline);
	assert.equal(savedStaleFromServings.nutritionStale, true);

	// Ingredient edit accompanied by updated non-zero nutrition -> nutritionStale stays false
	const editedWithNutrition = structuredClone(editedIngredients);
	editedWithNutrition.nutrition.calories += 90;
	const savedFreshNutrition = finalizeManualRecipe(editedWithNutrition, baseline);
	assert.equal(savedFreshNutrition.nutritionStale, false);
});

test('formatRecipeShareText and sharePlainText format scaled plain text, omit private metadata, and respect share/clipboard/download fallbacks', async () => {
	const dish = {
		...structuredClone(seedRecipes[0]),
		id: 'private-recipe-id-99',
		title: 'Sesame Ginger Noodles',
		description: 'Fast weeknight noodles.',
		image: `/api/recipe-covers/${'b'.repeat(64)}`,
		time: 20,
		servings: 2,
		cuisine: 'Asian-inspired',
		difficulty: 'Easy',
		tags: ['quick', 'vegetarian'],
		ingredients: [
			{ name: 'Rice noodles', quantity: 200, unit: 'g' },
			{ name: 'Sesame oil', quantity: 0.75, unit: 'tbsp' }
		],
		steps: ['Boil the noodles.', 'Toss with sesame dressing.'],
		source: 'https://example.com/sesame-noodles',
		rating: 5,
		hidden: true
	};

	const text = formatRecipeShareText(dish, 3);
	assert.match(text, /^Sesame Ginger Noodles\n\nFast weeknight noodles\./);
	assert.match(text, /20 min · 3 servings · Asian-inspired · Easy/);
	assert.match(text, /Tags: quick, vegetarian/);
	assert.match(text, /Ingredients\n- 300 g Rice noodles\n- 1\.13 tbsp Sesame oil/);
	assert.match(text, /Steps\n1\. Boil the noodles\.\n2\. Toss with sesame dressing\./);
	assert.match(text, /Source: https:\/\/example\.com\/sesame-noodles$/);
	assert.doesNotMatch(text, /private-recipe-id-99|recipe-covers|rating|Hidden|5 stars/i);

	// Credentialed and non-HTTPS URLs are stripped from shared text
	const credentialedText = formatRecipeShareText({
		...dish,
		source: 'https://chef:token123@example.com/secret'
	});
	assert.doesNotMatch(credentialedText, /token123|Source:/);
	const httpText = formatRecipeShareText({
		...dish,
		source: 'http://example.com/unencrypted'
	});
	assert.doesNotMatch(httpText, /unencrypted|Source:/);

	assert.equal(
		recipeShareFilename('Sesame Ginger Noodles!'),
		'flavorithm-sesame-ginger-noodles.txt'
	);
	assert.equal(recipeShareFilename('   ***   '), 'flavorithm-recipe.txt');
	assert.equal(recipeShareFilename(`${'-'.repeat(100)}soup`), 'flavorithm-soup.txt');
	const longSlugFilename = recipeShareFilename('Crispy Garlic Herb '.repeat(10));
	assert.equal(longSlugFilename.endsWith('-.txt'), false);
	assert.equal(longSlugFilename.length <= 'flavorithm-'.length + 80 + '.txt'.length, true);

	const payload = {
		title: dish.title,
		text,
		filename: recipeShareFilename(dish.title)
	};

	// 1. Web Share succeeds first
	const sharedCalls: Array<{ title?: string; text?: string }> = [];
	let clipboardCalls = 0;
	let downloadCalls = 0;
	const sharedOutcome = await sharePlainText(payload, {
		navigator: {
			canShare: () => true,
			share: async (data) => {
				sharedCalls.push(data);
			},
			clipboard: {
				writeText: async () => {
					clipboardCalls += 1;
				}
			}
		},
		download: () => {
			downloadCalls += 1;
		}
	});
	assert.equal(sharedOutcome, 'shared');
	assert.equal(sharedCalls.length, 1);
	assert.equal(clipboardCalls, 0);
	assert.equal(downloadCalls, 0);

	// 2. Native share AbortError exits cleanly without clipboard or download fallback
	const abortedOutcome = await sharePlainText(payload, {
		navigator: {
			share: async () => {
				const abort = new Error('Share sheet dismissed');
				abort.name = 'AbortError';
				throw abort;
			},
			clipboard: {
				writeText: async () => {
					clipboardCalls += 1;
				}
			}
		},
		download: () => {
			downloadCalls += 1;
		}
	});
	assert.equal(abortedOutcome, 'aborted');
	assert.equal(clipboardCalls, 0);
	assert.equal(downloadCalls, 0);

	// 3. Non-AbortError share failure or canShare=false falls back to clipboard
	let copiedText = '';
	const copiedOutcome = await sharePlainText(payload, {
		navigator: {
			canShare: () => false,
			share: async () => {
				throw new Error('Should not run when canShare is false');
			},
			clipboard: {
				writeText: async (value) => {
					copiedText = value;
				}
			}
		},
		download: () => {
			downloadCalls += 1;
		}
	});
	assert.equal(copiedOutcome, 'copied');
	assert.equal(copiedText, text);
	assert.equal(downloadCalls, 0);

	// 4. Clipboard unavailability or rejection falls back to .txt download
	const downloads: Array<{ content: string; filename: string; type: string }> = [];
	const downloadedOutcome = await sharePlainText(payload, {
		navigator: {
			clipboard: {
				writeText: async () => {
					throw new Error('Clipboard permission denied');
				}
			}
		},
		download: (content, filename, type) => {
			downloads.push({ content, filename, type });
		}
	});
	assert.equal(downloadedOutcome, 'downloaded');
	assert.deepEqual(downloads, [
		{ content: text, filename: 'flavorithm-sesame-ginger-noodles.txt', type: 'text/plain' }
	]);
});

test('mergeEditedRecipe three-way merges source links across untouched household updates, clears, and competing edits', () => {
	const base = {
		...recipe('source-merge'),
		saved: true,
		source: 'https://example.com/original'
	};

	// Untouched draft source preserves live household update
	const untouchedDraft = cloneRecipe(base);
	untouchedDraft.title = 'Updated Title';
	const liveUpdatedSource = {
		...cloneRecipe(base),
		source: 'https://example.com/household-source'
	};
	const preserved = mergeEditedRecipe(base, untouchedDraft, liveUpdatedSource);
	assert.equal(preserved.status, 'merged');
	assert.equal(preserved.recipe.title, 'Updated Title');
	assert.equal(preserved.recipe.source, 'https://example.com/household-source');

	// Clearing source in draft omits source property when live source is unchanged
	const clearedDraft = cloneRecipe(base);
	delete clearedDraft.source;
	const cleared = mergeEditedRecipe(base, clearedDraft, cloneRecipe(base));
	assert.equal(cleared.status, 'merged');
	assert.equal(cleared.recipe.source, undefined);
	assert.equal('source' in cleared.recipe, false);

	// Competing source edits surface a Source link conflict
	const editedSourceDraft = {
		...cloneRecipe(base),
		source: 'https://example.com/draft-source'
	};
	const conflict = mergeEditedRecipe(base, editedSourceDraft, liveUpdatedSource);
	assert.equal(conflict.status, 'conflict');
	assert.deepEqual(conflict.conflicts, [
		{
			field: 'source',
			label: 'Source link',
			draft: 'https://example.com/draft-source',
			household: 'https://example.com/household-source'
		}
	]);
});

test('createDuplicateRecipeDraft, finalizeManualRecipe, and formatRecipeShareText preserve ingredient notes and recipe sections', () => {
	const source: Recipe = {
		...structuredClone(seedRecipes[0]),
		id: 'sectioned-source',
		title: 'Braised Chickpea Flatbreads',
		servings: 2,
		ingredients: [
			{
				name: 'chickpeas',
				quantity: 1,
				unit: 'can',
				note: '15-ounce, drained and rinsed',
				section: 'For the braise'
			},
			{
				name: 'plain yogurt',
				quantity: 0.5,
				unit: 'cup',
				note: 'room temperature',
				section: 'For serving'
			}
		],
		steps: ['Simmer chickpeas with spices.', 'Spoon over warm flatbreads with yogurt.'],
		stepSections: ['Braise', 'Serve']
	};

	const duplicated = createDuplicateRecipeDraft(source, { id: 'sectioned-copy', servings: 4 });
	assert.equal(duplicated.title, 'Braised Chickpea Flatbreads (Copy)');
	assert.deepEqual(duplicated.ingredients, [
		{
			name: 'chickpeas',
			quantity: 2,
			unit: 'can',
			note: '15-ounce, drained and rinsed',
			section: 'For the braise'
		},
		{
			name: 'plain yogurt',
			quantity: 1,
			unit: 'cup',
			note: 'room temperature',
			section: 'For serving'
		}
	]);
	assert.deepEqual(duplicated.stepSections, ['Braise', 'Serve']);

	const finalized = finalizeManualRecipe(duplicated);
	assert.equal(finalized.saved, true);
	assert.equal(finalized.provenance, 'manual');
	assert.deepEqual(finalized.ingredients, duplicated.ingredients);
	assert.deepEqual(finalized.stepSections, ['Braise', 'Serve']);

	const shareText = formatRecipeShareText(finalized, 4);
	assert.match(shareText, /For the braise:\n- 2 can chickpeas, 15-ounce, drained and rinsed/);
	assert.match(shareText, /For serving:\n- 1 cup plain yogurt, room temperature/);
	assert.match(shareText, /Braise:\n1\. Simmer chickpeas with spices\./);
	assert.match(shareText, /Serve:\n2\. Spoon over warm flatbreads with yogurt\./);
});

test('pure browse helpers handle bookmark recency, detail badge toggles, cross-view handoffs, and multi-filter display', () => {
	assert.equal(isRecipeBrowseView('discover'), true);
	assert.equal(isRecipeBrowseView('saved'), true);
	assert.equal(isRecipeBrowseView('planner'), false);
	assert.equal(resolveRecipeBrowseView('saved'), 'saved');
	assert.equal(resolveRecipeBrowseView('planner'), 'discover');
	assert.equal(resolveRecipeBrowseView('shopping', 'saved'), 'saved');

	assert.equal(isRecipeTagActive(['Soup', 'Quick'], '  soup '), true);
	assert.equal(isRecipeTagActive(['Soup'], 'pasta'), false);
	assert.deepEqual(removeRecipeTagFilter(['Soup', 'Quick'], 'SOUP'), ['Quick']);
	assert.equal(isRecipeCuisineActive('Mediterranean', ' mediterranean '), true);
	assert.equal(isRecipeCuisineActive('Mediterranean', 'Thai'), false);

	assert.deepEqual(resolveRecipeFacetPickerDisplay({ tags: [], cuisine: '' }), {
		count: 0,
		value: '',
		fallback: ''
	});
	assert.deepEqual(resolveRecipeFacetPickerDisplay({ tags: [], cuisine: 'Mediterranean' }), {
		count: 1,
		value: 'cuisine:mediterranean',
		fallback: ''
	});
	assert.deepEqual(resolveRecipeFacetPickerDisplay({ tags: ['Vegetarian'], cuisine: '' }), {
		count: 1,
		value: 'tag:vegetarian',
		fallback: ''
	});
	assert.deepEqual(
		resolveRecipeFacetPickerDisplay({ tags: ['Vegetarian'], cuisine: 'Mediterranean' }),
		{
			count: 2,
			value: '',
			fallback: '2 filters active'
		}
	);

	const facetItems = [
		{ ...recipe('med-veg'), cuisine: 'Mediterranean', tags: ['vegetarian', 'quick'] }
	];
	const facetOptions = buildRecipeFacetPickerOptions(facetItems);
	const pickedCuisine = applyRecipeFacetOption(facetOptions, 'cuisine:mediterranean', {
		tags: [],
		cuisine: ''
	});
	assert.deepEqual(pickedCuisine, { tags: [], cuisine: 'Mediterranean', changed: true });
	const pickedTag = applyRecipeFacetOption(facetOptions, 'tag:vegetarian', {
		tags: pickedCuisine.tags,
		cuisine: pickedCuisine.cuisine
	});
	assert.deepEqual(pickedTag, {
		tags: ['vegetarian'],
		cuisine: 'Mediterranean',
		changed: true
	});
	assert.deepEqual(applyRecipeFacetOption(facetOptions, 'all', pickedTag), {
		tags: [],
		cuisine: '',
		changed: true
	});
	assert.deepEqual(applyRecipeFacetOption(facetOptions, 'unknown', pickedTag), {
		tags: ['vegetarian'],
		cuisine: 'Mediterranean',
		changed: false
	});

	// Clicking an active badge in RecipeDetail toggles it off and reveals hidden recipes if needed
	const toggledOffFromDetail = applyRecipeBadgeFilter({
		page: 'saved',
		state: {
			filter: 'Quick & easy',
			query: 'pasta',
			showHiddenRecipes: false,
			tags: ['vegetarian', 'quick'],
			cuisine: 'Mediterranean',
			hideConflictingRecipes: true
		},
		kind: 'cuisine',
		value: 'mediterranean',
		fromDetail: true,
		recipeHidden: true
	});
	assert.equal(toggledOffFromDetail.view, 'saved');
	assert.equal(toggledOffFromDetail.crossedViews, false);
	assert.deepEqual(toggledOffFromDetail.state, {
		filter: 'Quick & easy',
		query: 'pasta',
		showHiddenRecipes: true,
		tags: ['vegetarian', 'quick'],
		cuisine: '',
		hideConflictingRecipes: true,
		ratingFilter: 'any',
		maxTime: null,
		pantryOnly: false,
		pantryReadiness: 'any',
		presets: []
	});

	// Leaving a non-browse view (e.g. planner) clears stale query, filter, and hideConflictingRecipes
	const fromPlanner = applyRecipeBadgeFilter({
		page: 'planner',
		state: {
			filter: 'High protein',
			query: 'stale-search',
			showHiddenRecipes: false,
			tags: [],
			cuisine: '',
			hideConflictingRecipes: true,
			ratingFilter: '4+',
			maxTime: 30,
			pantryOnly: true,
			pantryReadiness: 'ready',
			presets: ['Plant-powered']
		},
		kind: 'tag',
		value: 'pasta',
		fromDetail: true,
		recipeHidden: false
	});
	assert.equal(fromPlanner.view, 'discover');
	assert.equal(fromPlanner.crossedViews, true);
	assert.deepEqual(fromPlanner.state, {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false,
		tags: ['pasta'],
		cuisine: '',
		hideConflictingRecipes: false,
		ratingFilter: 'any',
		maxTime: null,
		pantryOnly: false,
		pantryReadiness: 'any',
		presets: []
	});

	// Within a browse view, applyRecipeBadgeFilter preserves pantryReadiness when Pantry is active and clears latent readiness when Pantry is inactive
	const sameViewPantryActive = applyRecipeBadgeFilter({
		page: 'discover',
		state: {
			...resetRecipeFilterState(),
			pantryOnly: true,
			pantryReadiness: 'almost'
		},
		kind: 'tag',
		value: 'quick'
	});
	assert.equal(sameViewPantryActive.state.pantryOnly, true);
	assert.equal(sameViewPantryActive.state.pantryReadiness, 'almost');

	const sameViewLatentReadiness = applyRecipeBadgeFilter({
		page: 'discover',
		state: {
			...resetRecipeFilterState(),
			pantryOnly: false,
			pantryReadiness: 'ready'
		},
		kind: 'tag',
		value: 'quick'
	});
	assert.equal(sameViewLatentReadiness.state.pantryOnly, false);
	assert.equal(sameViewLatentReadiness.state.pantryReadiness, 'any');

	// Bookmarking promotes newly saved recipes to index 0 (removing sampleSaved) while unbookmarking updates in place
	const initialCollection = [
		{ ...recipe('first'), saved: true, sampleSaved: true },
		{ ...recipe('second'), saved: false, sampleSaved: false },
		{ ...recipe('third'), saved: true }
	];
	assert.equal(toggleSavedRecipe(initialCollection, 'missing'), null);

	const bookmarked = toggleSavedRecipe(initialCollection, 'second');
	assert.ok(bookmarked);
	assert.equal(bookmarked.saved, true);
	assert.deepEqual(
		bookmarked.recipes.map((r) => r.id),
		['second', 'first', 'third']
	);
	assert.equal('sampleSaved' in bookmarked.recipes[0]!, false);
	assert.deepEqual(
		sortRecipes(bookmarked.recipes, 'recent').map((r) => r.id),
		['second', 'first', 'third']
	);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: bookmarked.recipes }));

	const unbookmarkedInPlace = toggleSavedRecipe(bookmarked.recipes, 'third');
	assert.ok(unbookmarkedInPlace);
	assert.equal(unbookmarkedInPlace.saved, false);
	assert.deepEqual(
		unbookmarkedInPlace.recipes.map((r) => r.id),
		['second', 'first', 'third']
	);
	assert.equal(unbookmarkedInPlace.recipes[2]?.saved, false);

	const sampleUnbookmarked = toggleSavedRecipe(unbookmarkedInPlace.recipes, 'first');
	assert.ok(sampleUnbookmarked);
	assert.equal(sampleUnbookmarked.saved, false);
	assert.equal('sampleSaved' in sampleUnbookmarked.recipes[1]!, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: sampleUnbookmarked.recipes }));
});

test('sortRecipes demotes dietary conflicts across title, recent, time, and rating sorts and keeps recency within each conflict tier', () => {
	const chicken = seedRecipes.find((r) => r.id === 'lemon-herb-chicken')!;
	const tofu = seedRecipes.find((r) => r.id === 'maple-chili-tofu')!;
	const dal = seedRecipes.find((r) => r.id === 'coconut-red-lentil-dal')!;
	const salmon = seedRecipes.find((r) => r.id === 'sesame-salmon-bowls')!;
	assert.ok(chicken && tofu && dal && salmon);

	const veganPrefs = {
		...createNewUserState().preferences,
		diet: 'vegan' as const,
		ratings: {
			[chicken.id]: 5,
			[salmon.id]: 5,
			[tofu.id]: 4,
			[dal.id]: 3
		}
	};

	const savedList: Recipe[] = [
		{ ...structuredClone(chicken), time: 15, saved: true },
		{ ...structuredClone(tofu), time: 25, saved: true },
		{ ...structuredClone(salmon), time: 18, saved: true },
		{ ...structuredClone(dal), time: 35, saved: true }
	];

	// Title (A-Z): safe vegan dishes precede conflicting dishes even when conflicts sort earlier alphabetically
	assert.deepEqual(
		sortRecipes(savedList, 'title', { preferences: veganPrefs }).map((r) => r.title),
		[dal.title, tofu.title, chicken.title, salmon.title]
	);

	// Cooking time: fastest safe dishes precede faster conflicting dishes
	assert.deepEqual(
		sortRecipes(savedList, 'time', { preferences: veganPrefs }).map((r) => r.id),
		[tofu.id, dal.id, chicken.id, salmon.id]
	);

	// Highest rated: top-rated safe dishes precede 5-star conflicting dishes
	assert.deepEqual(
		sortRecipes(savedList, 'rating', { preferences: veganPrefs }).map((r) => r.id),
		[tofu.id, dal.id, chicken.id, salmon.id]
	);

	// Recently added: preserves newest-first order within safe tier then within conflict tier
	assert.deepEqual(
		sortRecipes(savedList, 'recent', { preferences: veganPrefs }).map((r) => r.id),
		[tofu.id, dal.id, chicken.id, salmon.id]
	);

	// Bookmarking an older conflicting or safe recipe places it at the front of its conflict tier
	const withUnsavedSalmon: Recipe[] = [
		{ ...structuredClone(dal), saved: true },
		{ ...structuredClone(chicken), saved: true },
		{ ...structuredClone(salmon), saved: false },
		{ ...structuredClone(tofu), saved: false }
	];
	const salmonSaved = toggleSavedRecipe(withUnsavedSalmon, salmon.id);
	assert.ok(salmonSaved);
	assert.deepEqual(
		sortRecipes(salmonSaved.recipes, 'recent', { preferences: veganPrefs }).map((r) => r.id),
		[dal.id, tofu.id, salmon.id, chicken.id]
	);
	const tofuSaved = toggleSavedRecipe(salmonSaved.recipes, tofu.id);
	assert.ok(tofuSaved);
	assert.deepEqual(
		sortRecipes(tofuSaved.recipes, 'recent', { preferences: veganPrefs }).map((r) => r.id),
		[tofu.id, dal.id, salmon.id, chicken.id]
	);

	// Without active restrictions, Title (A-Z) and Recently added keep pure alphabetical / array order
	const unrestrictedPrefs = createNewUserState().preferences;
	assert.deepEqual(
		sortRecipes(savedList, 'title', { preferences: unrestrictedPrefs }).map((r) => r.title),
		[dal.title, chicken.title, tofu.title, salmon.title]
	);
	assert.deepEqual(
		sortRecipes(savedList, 'recent', { preferences: unrestrictedPrefs }).map((r) => r.id),
		[chicken.id, tofu.id, salmon.id, dal.id]
	);

	// Saving an unsaved recipe via applyEditedRecipe also promotes it to index 0
	const editTarget = cloneRecipe(tofuSaved.recipes.find((r) => r.id === chicken.id)!);
	editTarget.saved = false;
	const listWithUnsavedTail = [cloneRecipe(dal), cloneRecipe(tofu), cloneRecipe(editTarget)];
	const editedSaved = applyEditedRecipe(listWithUnsavedTail, cloneRecipe(editTarget), {
		...cloneRecipe(editTarget),
		description: 'Saved via editor'
	});
	assert.equal(editedSaved.status, 'merged');
	assert.deepEqual(
		editedSaved.recipes.map((r) => r.id),
		[chicken.id, dal.id, tofu.id]
	);
});

test('resolveRecipeCardTags caps collapsed cards at 4 tags, promotes active tags stably, and expands up to 30 tags', () => {
	assert.equal(DEFAULT_CARD_TAG_LIMIT, 4);

	const shortTags = resolveRecipeCardTags(['vegan', 'soup', 'quick', 'comfort'], [], {
		expanded: true
	});
	assert.equal(shortTags.hasOverflow, false);
	assert.equal(shortTags.expanded, false);
	assert.equal(shortTags.hiddenCount, 0);
	assert.deepEqual(
		shortTags.visible.map((entry) => ({
			tag: entry.tag,
			index: entry.index,
			active: entry.active
		})),
		[
			{ tag: 'vegan', index: 0, active: false },
			{ tag: 'soup', index: 1, active: false },
			{ tag: 'quick', index: 2, active: false },
			{ tag: 'comfort', index: 3, active: false }
		]
	);

	const thirtyTags = Array.from({ length: 30 }, (_, idx) => `tag-${idx + 1}`);
	const collapsedThirty = resolveRecipeCardTags(thirtyTags, ['  TAG-28 ', 'tag-7'], {
		expanded: false
	});
	assert.equal(collapsedThirty.hasOverflow, true);
	assert.equal(collapsedThirty.expanded, false);
	assert.equal(collapsedThirty.hiddenCount, 26);
	assert.deepEqual(collapsedThirty.visible, [
		{ tag: 'tag-7', index: 6, active: true },
		{ tag: 'tag-28', index: 27, active: true },
		{ tag: 'tag-1', index: 0, active: false },
		{ tag: 'tag-2', index: 1, active: false }
	]);

	const expandedThirty = resolveRecipeCardTags(thirtyTags, ['tag-28', 'tag-7'], {
		expanded: true
	});
	assert.equal(expandedThirty.hasOverflow, true);
	assert.equal(expandedThirty.expanded, true);
	assert.equal(expandedThirty.hiddenCount, 26);
	assert.equal(expandedThirty.visible.length, 30);
	assert.deepEqual(expandedThirty.visible.slice(0, 5), [
		{ tag: 'tag-7', index: 6, active: true },
		{ tag: 'tag-28', index: 27, active: true },
		{ tag: 'tag-1', index: 0, active: false },
		{ tag: 'tag-2', index: 1, active: false },
		{ tag: 'tag-3', index: 2, active: false }
	]);
});

test('formatRecipeShareText exports importNotes and valid per-serving Nutrition before Source while omitting stale or zero nutrition', () => {
	const baseDish = {
		...structuredClone(seedRecipes[0]),
		title: 'Herbed White Bean Stew',
		description: 'Cozy lemony stew.',
		time: 30,
		servings: 4,
		cuisine: 'Mediterranean',
		difficulty: 'Easy',
		tags: ['stew', 'vegetarian'],
		ingredients: [
			{ name: 'cannellini beans', quantity: 2, unit: 'can (15 oz)', note: 'drained' },
			{ name: 'vegetable broth', quantity: 3, unit: 'cup' }
		],
		steps: ['Simmer beans with broth and herbs.', 'Finish with lemon zest.'],
		importNotes: [
			'Mash a handful of beans against the pot to thicken the broth.',
			'Keeps refrigerated for up to 4 days.'
		],
		nutrition: {
			calories: 310,
			fat: 7,
			saturatedFat: 1,
			sodium: 480,
			carbs: 46,
			fiber: 11,
			sugar: 3,
			protein: 15
		},
		nutritionStale: false,
		source: 'https://recipes.example.com/white-bean-stew',
		sourceName: ' Mediterranean Pantry '
	};

	const exported = formatRecipeShareText(baseDish, 2);
	assert.match(
		exported,
		/Notes\n- Mash a handful of beans against the pot to thicken the broth\.\n- Keeps refrigerated for up to 4 days\./
	);
	assert.match(
		exported,
		/Nutrition \(per serving\)\n- Calories: 310 kcal\n- Fat: 7 g\n- Saturated fat: 1 g\n- Sodium: 480 mg\n- Carbs: 46 g\n- Fiber: 11 g\n- Sugar: 3 g\n- Protein: 15 g/
	);
	assert.match(
		exported,
		/Source: Mediterranean Pantry \(https:\/\/recipes\.example\.com\/white-bean-stew\)$/
	);

	// Stale or all-zero nutrition is omitted from shared text while Notes and Source remain.
	const staleExport = formatRecipeShareText({ ...baseDish, nutritionStale: true });
	assert.match(staleExport, /Notes\n- Mash a handful/);
	assert.doesNotMatch(staleExport, /Nutrition \(per serving\)/);
	assert.match(
		staleExport,
		/Source: Mediterranean Pantry \(https:\/\/recipes\.example\.com\/white-bean-stew\)$/
	);

	const zeroExport = formatRecipeShareText({
		...baseDish,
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
	assert.doesNotMatch(zeroExport, /Nutrition \(per serving\)/);
});

test('canonical tag variant matching unifies singular, plural, and hyphen/space tags across facets, drafts, pinned pills, and batch tagging', async () => {
	const {
		applyBatchRecipeTagChanges,
		applySingleRecipeTags,
		buildPinnedTagPills,
		collectHouseholdRecipeTags,
		isPinnedRecipeTag,
		MAX_PINNED_TAGS,
		normalizePinnedTags,
		summarizeBatchRecipeTagSelection,
		togglePinnedRecipeTag
	} = await import('#lib/recipe-collection.ts');
	const {
		buildDraftTagPickerOptions,
		listSuggestedDraftTags,
		normalizeRecipeTagMatchKey,
		parseDraftTags,
		resolveCanonicalRecipeTag,
		toggleDraftTagList
	} = await import('#lib/recipe-draft.ts');

	assert.equal(normalizeRecipeTagMatchKey('desserts'), 'dessert');
	assert.equal(normalizeRecipeTagMatchKey('high-protein'), 'high protein');
	assert.equal(normalizeRecipeTagMatchKey('Weeknight Dinners'), 'weeknight dinner');
	assert.equal(normalizeRecipeTagMatchKey('berries'), 'berry');

	const existing = ['dessert', 'high-protein', 'weeknight dinner'];
	assert.equal(resolveCanonicalRecipeTag('desserts', existing), 'dessert');
	assert.equal(resolveCanonicalRecipeTag('high protein', existing), 'high-protein');
	assert.equal(resolveCanonicalRecipeTag('weeknight-dinners', existing), 'weeknight dinner');
	assert.deepEqual(parseDraftTags('desserts, high protein, Quick', existing), [
		'dessert',
		'high-protein',
		'Quick'
	]);

	// Draft validation resolves plural/hyphen variants against existing household tags
	const draft = recipe('draft-canonical');
	const baseline = createDraftBaseline(draft);
	const validated = validateRecipeDraft(draft, {
		baseline,
		tagsText: 'desserts, high protein',
		existingTags: existing
	});
	assert.equal(validated.ok, true);
	if (validated.ok) {
		assert.deepEqual(validated.recipe.tags, ['dessert', 'high-protein']);
	}

	// Facet aggregation unifies plural/hyphen duplicates and prefers canonical singular
	const r1: Recipe = { ...recipe('r-1'), saved: true, tags: ['dessert', 'high-protein'] };
	const r2: Recipe = { ...recipe('r-2'), saved: true, tags: ['desserts', 'high protein'] };
	const r3: Recipe = { ...recipe('r-3'), saved: true, tags: ['weeknight'] };
	const tagsSummary = listRecipeTags([r1, r2, r3]);
	assert.deepEqual(
		tagsSummary.map((item) => [item.label, item.count]),
		[
			['dessert', 2],
			['high-protein', 2],
			['weeknight', 1]
		]
	);

	// Filtering matches singular/plural/hyphen variants in both directions
	const filteredByPlural = filterRecipes([r1, r2, r3], 'saved', {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false,
		tags: ['desserts', 'high protein'],
		cuisine: ''
	});
	assert.deepEqual(
		filteredByPlural.map((item) => item.id),
		['r-1', 'r-2']
	);

	// Pinned tags cap at 24 (1..60 chars), omit empty arrays, and compute saved pill counts
	assert.equal(normalizePinnedTags([]), undefined);
	assert.equal(normalizePinnedTags(['   ', 'x'.repeat(61)]), undefined);
	const household = collectHouseholdRecipeTags([r1, r2, r3]);
	const pin1 = togglePinnedRecipeTag(undefined, 'desserts', household);
	assert.equal(pin1.pinned, true);
	assert.deepEqual(pin1.pinnedTags, ['dessert']);
	assert.equal(isPinnedRecipeTag(pin1.pinnedTags, 'Desserts'), true);

	const pills = buildPinnedTagPills([r1, r2, r3], ['dessert', 'weeknight', 'brunch'], ['desserts']);
	assert.deepEqual(pills, [
		{ key: 'dessert', label: 'dessert', count: 2, active: true },
		{ key: 'weeknight', label: 'weeknight', count: 1, active: false },
		{ key: 'brunch', label: 'brunch', count: 0, active: false }
	]);

	const fullPins = Array.from({ length: MAX_PINNED_TAGS }, (_, idx) => `pin-${idx}`);
	const overCap = togglePinnedRecipeTag(fullPins, 'extra-pin', household);
	assert.equal(overCap.limitReached, true);
	assert.equal(overCap.pinnedTags?.length, MAX_PINNED_TAGS);

	// Draft tag picker options & suggestions
	const pickerOpts = buildDraftTagPickerOptions(household, ['dessert']);
	assert.equal(pickerOpts[0]?.label, 'dessert');
	assert.equal(pickerOpts[0]?.selected, true);
	assert.deepEqual(listSuggestedDraftTags(household, ['dessert']), ['high-protein', 'weeknight']);
	assert.deepEqual(toggleDraftTagList(['dessert'], 'desserts', household), []);

	// Single & batch recipe tagging
	const singleRes = applySingleRecipeTags(
		[r1, r2, r3],
		'r-3',
		['weeknight', 'desserts'],
		household
	);
	assert.equal(singleRes.changed, true);
	assert.deepEqual(singleRes.tags, ['weeknight', 'dessert']);

	const batchSummary = summarizeBatchRecipeTagSelection(
		[r1, r2, r3],
		new Set(['r-1', 'r-3']),
		household
	);
	assert.equal(batchSummary.find((row) => row.key === 'dessert')?.initialState, 'some');
	assert.equal(batchSummary.find((row) => row.key === 'weeknight')?.initialState, 'some');

	const batchApplied = applyBatchRecipeTagChanges(
		[r1, r2, r3],
		['r-1', 'r-3'],
		{ addTags: ['desserts', 'meal-prep'], removeTags: ['high protein'] },
		household
	);
	assert.equal(batchApplied.updatedCount, 2);
	assert.equal(batchApplied.cappedRecipeCount, 0);
	assert.equal(batchApplied.skippedTagCount, 0);
	assert.deepEqual(batchApplied.recipes.find((r) => r.id === 'r-1')?.tags, [
		'dessert',
		'meal-prep'
	]);
	assert.deepEqual(batchApplied.recipes.find((r) => r.id === 'r-3')?.tags, [
		'weeknight',
		'dessert',
		'meal-prep'
	]);
});

test('applyBatchRecipeTagChanges reports cappedRecipeCount and skippedTagCount accurately at MAX_RECIPE_UI_TAGS', async () => {
	const { applyBatchRecipeTagChanges, MAX_RECIPE_UI_TAGS } =
		await import('#lib/recipe-collection.ts');

	const fullTags = Array.from({ length: MAX_RECIPE_UI_TAGS }, (_, idx) => `tag-${idx + 1}`);
	const nearFullTags = fullTags.slice(0, MAX_RECIPE_UI_TAGS - 1);
	const fullRecipe: Recipe = { ...recipe('r-full'), saved: true, tags: [...fullTags] };
	const nearFullRecipe: Recipe = { ...recipe('r-near'), saved: true, tags: [...nearFullTags] };
	const roomyRecipe: Recipe = { ...recipe('r-roomy'), saved: true, tags: ['quick'] };

	// Empty selection returns zero cap metadata
	const emptyResult = applyBatchRecipeTagChanges([fullRecipe], [], { addTags: ['alpha'] });
	assert.equal(emptyResult.updatedCount, 0);
	assert.equal(emptyResult.cappedRecipeCount, 0);
	assert.equal(emptyResult.skippedTagCount, 0);

	// Recipe already at 30 tags: updatedCount is 0, cappedRecipeCount is 1, skippedTagCount is 2
	const allCapped = applyBatchRecipeTagChanges([fullRecipe], ['r-full'], {
		addTags: ['alpha', 'beta']
	});
	assert.equal(allCapped.updatedCount, 0);
	assert.equal(allCapped.cappedRecipeCount, 1);
	assert.equal(allCapped.skippedTagCount, 2);
	assert.equal(allCapped.recipes[0]?.tags?.length, MAX_RECIPE_UI_TAGS);

	// Mixed batch: full (2 skipped), near-full (1 added, 1 skipped), roomy (2 added, 0 skipped)
	const mixed = applyBatchRecipeTagChanges(
		[fullRecipe, nearFullRecipe, roomyRecipe],
		['r-full', 'r-near', 'r-roomy'],
		{ addTags: ['alpha', 'beta'] }
	);
	assert.equal(mixed.updatedCount, 2);
	assert.equal(mixed.cappedRecipeCount, 2);
	assert.equal(mixed.skippedTagCount, 3);
	assert.equal(mixed.recipes.find((r) => r.id === 'r-near')?.tags?.length, MAX_RECIPE_UI_TAGS);
	assert.ok(mixed.recipes.find((r) => r.id === 'r-near')?.tags?.includes('alpha'));
	assert.equal(mixed.recipes.find((r) => r.id === 'r-near')?.tags?.includes('beta'), false);
	assert.deepEqual(mixed.recipes.find((r) => r.id === 'r-roomy')?.tags, ['quick', 'alpha', 'beta']);

	// Adding a tag already present on a 30-tag recipe is deduplicated, not counted as skipped
	const duplicateAtCap = applyBatchRecipeTagChanges([fullRecipe], ['r-full'], {
		addTags: ['tag-1']
	});
	assert.equal(duplicateAtCap.updatedCount, 0);
	assert.equal(duplicateAtCap.cappedRecipeCount, 0);
	assert.equal(duplicateAtCap.skippedTagCount, 0);

	// Removing one tag while adding one new tag on a 30-tag recipe fits without capping
	const swapAtCap = applyBatchRecipeTagChanges([fullRecipe], ['r-full'], {
		addTags: ['alpha'],
		removeTags: ['tag-1']
	});
	assert.equal(swapAtCap.updatedCount, 1);
	assert.equal(swapAtCap.cappedRecipeCount, 0);
	assert.equal(swapAtCap.skippedTagCount, 0);
	assert.equal(swapAtCap.recipes[0]?.tags?.length, MAX_RECIPE_UI_TAGS);
	assert.ok(swapAtCap.recipes[0]?.tags?.includes('alpha'));
	assert.equal(swapAtCap.recipes[0]?.tags?.includes('tag-1'), false);
});

test('reconcileBatchTagDraft preserves overrides, prunes matching initialState, and syncs custom tags', async () => {
	const { reconcileBatchTagDraft, summarizeBatchRecipeTagSelection } =
		await import('#lib/recipe-collection.ts');

	const r1: Recipe = { ...recipe('r-1'), saved: true, tags: ['dinner'] };
	const r2: Recipe = { ...recipe('r-2'), saved: true, tags: ['dinner', 'quick'] };
	const r3: Recipe = { ...recipe('r-3'), saved: true, tags: ['quick'] };
	const household = ['dinner', 'quick', 'vegan'];

	// User selected r1+r2, set quick->all, vegan->all, and added custom tag meal-prep->all
	const draftStates = {
		quick: 'all' as const,
		vegan: 'all' as const,
		'meal prep': 'all' as const
	};
	const customAdded = ['meal-prep', 'unused-custom'];

	// Expanding selection to r1+r2+r3 preserves all three overrides and drops unused custom tag
	const expandedSummary = summarizeBatchRecipeTagSelection(
		[r1, r2, r3],
		new Set(['r-1', 'r-2', 'r-3']),
		[...household, ...customAdded]
	);
	const afterExpand = reconcileBatchTagDraft(expandedSummary, draftStates, customAdded);
	assert.deepEqual(afterExpand.draftStates, {
		quick: 'all',
		vegan: 'all',
		'meal prep': 'all'
	});
	assert.deepEqual(afterExpand.customAddedTags, ['meal-prep']);

	// Narrowing selection to r2+r3 makes quick initialState='all', so quick is pruned while vegan & meal-prep stay
	const narrowedSummary = summarizeBatchRecipeTagSelection([r1, r2, r3], new Set(['r-2', 'r-3']), [
		...household,
		...afterExpand.customAddedTags
	]);
	const afterNarrow = reconcileBatchTagDraft(
		narrowedSummary,
		afterExpand.draftStates,
		afterExpand.customAddedTags
	);
	assert.deepEqual(afterNarrow.draftStates, {
		vegan: 'all',
		'meal prep': 'all'
	});
	assert.deepEqual(afterNarrow.customAddedTags, ['meal-prep']);
});

test('cloneRecipe deep-copies stepSections and upsertRecipe strips undefined stepSections', () => {
	const source = {
		...recipe('clone-sections'),
		steps: ['Mix filling.', 'Bake shells.'],
		stepSections: ['Filling', 'Bake']
	};
	const cloned = cloneRecipe(source);
	assert.deepEqual(cloned.stepSections, ['Filling', 'Bake']);
	assert.notEqual(cloned.stepSections, source.stepSections);
	cloned.stepSections![0] = 'Mutated';
	assert.deepEqual(source.stepSections, ['Filling', 'Bake']);

	const withExplicitUndefined = {
		...recipe('undef-sections'),
		stepSections: undefined
	} as Recipe;
	const clonedUndef = cloneRecipe(withExplicitUndefined);
	assert.equal('stepSections' in clonedUndef, false);

	const state = createNewUserState();
	const upserted = upsertRecipe(state, withExplicitUndefined);
	assert.equal('stepSections' in upserted.recipes[0], false);
	assert.ok(validateKitchenState(upserted));
});

test('editing starter and sectioned recipes preserves split times, keeps inserted Step 1 ungrouped above Filling, and passes validateKitchenState, AIRequestSchema, and reload', () => {
	// 1. Starter recipe edited with prepTime: 10, cookTime: 20, time: 30, and two sections
	const starter = structuredClone(seedRecipes[0]);
	const editedStarterDraft: Recipe = {
		...cloneRecipe(starter),
		prepTime: 10,
		cookTime: 20,
		time: 30,
		ingredients: [
			{ ...starter.ingredients[0], section: 'Sauce', note: 'crushed' },
			...starter.ingredients.slice(1).map((ing) => ({ ...ing, section: 'Base' }))
		],
		steps: [starter.steps[0], ...starter.steps.slice(1)],
		stepSections: ['Sauce', ...starter.steps.slice(1).map(() => 'Finish')]
	};
	const appliedStarter = applyEditedRecipe([structuredClone(starter)], starter, editedStarterDraft);
	assert.equal(appliedStarter.status, 'merged');
	assert.deepEqual(recipeDetailTimeBadges(appliedStarter.recipe), [
		'Prep 10 min',
		'Cook 20 min',
		'Total 30 min'
	]);
	assert.deepEqual(
		groupRecipeIngredients(appliedStarter.recipe.ingredients).map((group) => group.heading),
		['Sauce', 'Base']
	);
	assert.deepEqual(
		groupRecipeSteps(appliedStarter.recipe.steps, appliedStarter.recipe.stepSections).map(
			(group) => group.heading
		),
		['Sauce', 'Finish']
	);

	// 2. Shortening 20/40/60 to 10/15/25 and inserting Step 1 above Filling
	const baseSectioned: Recipe = {
		...recipe('lasagna-bake'),
		saved: true,
		prepTime: 20,
		cookTime: 40,
		time: 60,
		steps: ['Mix ricotta and herbs.', 'Bake until bubbling.'],
		stepSections: ['Filling', 'Bake']
	};
	const inserted = insertDraftStep(baseSectioned.steps, baseSectioned.stepSections, -1, 40)!;
	inserted.steps[0] = 'Preheat oven to 375°F.';
	const shortenedDraft: Recipe = {
		...cloneRecipe(baseSectioned),
		prepTime: 10,
		cookTime: 15,
		time: 25,
		steps: inserted.steps,
		stepSections: inserted.stepSections
	};
	const liveConcurrentTitle: Recipe = {
		...cloneRecipe(baseSectioned),
		description: 'Weeknight pan lasagna.'
	};

	const mergedShortened = mergeEditedRecipe(baseSectioned, shortenedDraft, liveConcurrentTitle);
	assert.equal(mergedShortened.status, 'merged');
	assert.equal(mergedShortened.recipe.prepTime, 10);
	assert.equal(mergedShortened.recipe.cookTime, 15);
	assert.equal(mergedShortened.recipe.time, 25);
	assert.equal(mergedShortened.recipe.description, 'Weeknight pan lasagna.');
	assert.deepEqual(mergedShortened.recipe.stepSections, ['', 'Filling', 'Bake']);
	assert.deepEqual(
		groupRecipeSteps(mergedShortened.recipe.steps, mergedShortened.recipe.stepSections),
		[
			{ startIndex: 0, steps: [{ index: 0, text: 'Preheat oven to 375°F.' }] },
			{
				heading: 'Filling',
				startIndex: 1,
				steps: [{ index: 1, text: 'Mix ricotta and herbs.' }]
			},
			{
				heading: 'Bake',
				startIndex: 2,
				steps: [{ index: 2, text: 'Bake until bubbling.' }]
			}
		]
	);

	const savedState = upsertRecipe(
		{ ...createNewUserState(), recipes: [liveConcurrentTitle] },
		mergedShortened.recipe
	);
	assert.ok(validateKitchenState(savedState));
	assert.equal(
		AIRequestSchema.safeParse({
			action: 'generate',
			recipes: savedState.recipes,
			pantry: savedState.pantry,
			preferences: savedState.preferences
		}).success,
		true
	);
	assert.equal(
		AIRequestSchema.safeParse({
			action: 'nutrition',
			recipe: savedState.recipes[0]
		}).success,
		true
	);

	const reloaded = sanitizeKitchenState(JSON.parse(JSON.stringify(savedState)));
	assert.deepEqual(recipeDetailTimeBadges(reloaded.recipes[0]), [
		'Prep 10 min',
		'Cook 15 min',
		'Total 25 min'
	]);
});

test('mergeEditedRecipe reconciles prepTime, cookTime, stepSections, note/section normalization, total floors, and cleared optionals in live and deleted branches', () => {
	const baseWithWhitespace: Recipe = {
		...recipe('merge-optionals'),
		saved: true,
		prepTime: 15,
		cookTime: 20,
		time: 35,
		source: 'https://recipes.example.com/shells',
		sourceName: 'Sunday Kitchen',
		ingredients: [
			{
				name: 'ricotta cheese',
				quantity: 15,
				unit: 'oz',
				note: ' drained ',
				section: ' Filling '
			}
		],
		steps: ['Mix ricotta.', 'Bake shells.'],
		stepSections: [' Filling ', ' Bake ']
	};

	// Untouched normalized draft preserves concurrent household edits to note, section, prepTime, cookTime, and stepSections
	const normalizedUntouchedDraft: Recipe = {
		...cloneRecipe(baseWithWhitespace),
		title: 'Baked Ricotta Shells',
		ingredients: [
			{
				name: 'ricotta cheese',
				quantity: 15,
				unit: 'oz',
				note: 'drained',
				section: 'Filling'
			}
		],
		stepSections: ['Filling', 'Bake']
	};
	const householdUpdated: Recipe = {
		...cloneRecipe(baseWithWhitespace),
		prepTime: 10,
		cookTime: 30,
		time: 40,
		ingredients: [
			{
				name: 'ricotta cheese',
				quantity: 15,
				unit: 'oz',
				note: 'whole milk, drained',
				section: 'Cheese Filling'
			}
		],
		stepSections: ['Cheese Filling', 'Bake']
	};
	const cleanMerge = mergeEditedRecipe(
		baseWithWhitespace,
		normalizedUntouchedDraft,
		householdUpdated
	);
	assert.equal(cleanMerge.status, 'merged');
	assert.equal(cleanMerge.recipe.title, 'Baked Ricotta Shells');
	assert.equal(cleanMerge.recipe.prepTime, 10);
	assert.equal(cleanMerge.recipe.cookTime, 30);
	assert.equal(cleanMerge.recipe.time, 40);
	assert.equal(cleanMerge.recipe.ingredients[0].note, 'whole milk, drained');
	assert.equal(cleanMerge.recipe.ingredients[0].section, 'Cheese Filling');
	assert.deepEqual(cleanMerge.recipe.stepSections, ['Cheese Filling', 'Bake']);

	// Clearing optional fields removes own keys in both live and deleted branches
	const clearedDraft: Recipe = {
		...cloneRecipe(baseWithWhitespace),
		prepTime: undefined,
		cookTime: undefined,
		stepSections: undefined,
		source: '',
		sourceName: ''
	};
	const liveCleared = mergeEditedRecipe(
		baseWithWhitespace,
		clearedDraft,
		cloneRecipe(baseWithWhitespace)
	);
	assert.equal(liveCleared.status, 'merged');
	for (const key of ['prepTime', 'cookTime', 'stepSections', 'source', 'sourceName'] as const) {
		assert.equal(key in liveCleared.recipe, false, `expected ${key} omitted in live branch`);
	}
	assert.ok(validateKitchenState({ ...createNewUserState(), recipes: [liveCleared.recipe] }));

	const deletedCleared = mergeEditedRecipe(baseWithWhitespace, clearedDraft, undefined, {
		resave: true
	});
	assert.equal(deletedCleared.status, 'merged');
	for (const key of ['prepTime', 'cookTime', 'stepSections', 'source', 'sourceName'] as const) {
		assert.equal(key in deletedCleared.recipe, false, `expected ${key} omitted in deleted branch`);
	}
	assert.ok(validateKitchenState({ ...createNewUserState(), recipes: [deletedCleared.recipe] }));

	// Independent prep + cook increases raise merged total time to cover prepTime + cookTime
	const raisedPrepDraft = { ...cloneRecipe(baseWithWhitespace), prepTime: 25, time: 45 };
	const raisedCookLive = { ...cloneRecipe(baseWithWhitespace), cookTime: 30, time: 45 };
	const floorMerged = mergeEditedRecipe(baseWithWhitespace, raisedPrepDraft, raisedCookLive);
	assert.equal(floorMerged.status, 'merged');
	assert.equal(floorMerged.recipe.prepTime, 25);
	assert.equal(floorMerged.recipe.cookTime, 30);
	assert.equal(floorMerged.recipe.time, 55);
});

test('sortRecipes(recipes, "time") orders recipes by hands-on active time before total time', () => {
	const stovetopNinety: Recipe = {
		...recipe('stovetop-90'),
		title: 'Braised Short Ribs',
		time: 90
	};
	const slowCookerMeal: Recipe = {
		...recipe('slow-cooker-15'),
		title: 'Slow-Cooker Chipotle Chili',
		prepTime: 15,
		cookTime: 360,
		time: 375
	};
	const quickPanMeal: Recipe = {
		...recipe('skillet-15'),
		title: 'Garlic Shrimp Skillet',
		prepTime: 5,
		cookTime: 10,
		time: 15
	};

	const sorted = sortRecipes([stovetopNinety, slowCookerMeal, quickPanMeal], 'time');
	assert.deepEqual(
		sorted.map((item) => item.id),
		['skillet-15', 'slow-cooker-15', 'stovetop-90']
	);
});

test('composable rating, maxTime, pantryOnly, and preset filters intersect accurately across Discover and Saved views', () => {
	assert.deepEqual(
		RECIPE_MAX_TIME_OPTIONS.map((opt) => opt.value),
		[...COOKING_TIME_VALUES]
	);
	assert.deepEqual(
		RECIPE_RATING_FILTER_OPTIONS.map((opt) => opt.id),
		['any', 'unrated', '3+', '4+', '5']
	);
	assert.deepEqual([...RECIPE_PRESET_FILTERS], ['Plant-powered', 'Comfort food', 'High protein']);
	assert.equal(formatRecipeMaxTimeLabel(30), '<= 30 min');
	assert.equal(formatRecipeRatingFilterLabel('4+'), '4+ stars');
	assert.equal(formatRecipeRatingFilterLabel('unrated'), 'Unrated');

	assert.deepEqual(toggleRecipePresetFilter([], 'High protein'), ['High protein']);
	assert.deepEqual(toggleRecipePresetFilter(['High protein'], 'Plant-powered'), [
		'Plant-powered',
		'High protein'
	]);
	assert.deepEqual(toggleRecipePresetFilter(['Plant-powered', 'High protein'], 'High protein'), [
		'Plant-powered'
	]);

	const quickPlantHighProtein: Recipe = {
		...recipe('tofu-stir-fry'),
		title: 'Crispy Tofu Stir-Fry',
		cuisine: 'Asian-inspired',
		tags: ['vegan', 'weeknight'],
		time: 25,
		rating: 4,
		saved: true,
		nutrition: { ...recipe('tofu-stir-fry').nutrition, protein: 28 },
		nutritionStale: false
	};
	const unratedPlantComfort: Recipe = {
		...recipe('lentil-shepherds-pie'),
		title: 'Lentil Shepherd Pie',
		cuisine: 'British',
		tags: ['plant-based', 'comfort'],
		prepTime: 15,
		cookTime: 25,
		time: 40,
		rating: undefined,
		saved: true,
		nutrition: { ...recipe('lentil-shepherds-pie').nutrition, protein: 19 },
		nutritionStale: false
	};
	const slowCookerHighProtein: Recipe = {
		...recipe('slow-chicken-chili'),
		title: 'Slow-Cooker Chicken Chili',
		cuisine: 'Mexican',
		tags: ['comfort', 'high-protein'],
		prepTime: 15,
		cookTime: 360,
		time: 375,
		rating: 2,
		saved: false,
		nutrition: { ...recipe('slow-chicken-chili').nutrition, protein: 36 },
		nutritionStale: false
	};
	const longFiveStar: Recipe = {
		...recipe('braised-short-ribs'),
		title: 'Red Wine Short Ribs',
		cuisine: 'French',
		tags: ['comfort'],
		time: 120,
		rating: 5,
		saved: true,
		nutrition: { ...recipe('braised-short-ribs').nutrition, protein: 42 },
		nutritionStale: false
	};
	const allRecipes = [
		quickPlantHighProtein,
		unratedPlantComfort,
		slowCookerHighProtein,
		longFiveStar
	];
	// preferences.ratings overrides recipe.rating (promotes slow-chicken-chili from 2 -> 5)
	const preferences = {
		...createNewUserState().preferences,
		ratings: { 'slow-chicken-chili': 5 }
	};
	assert.equal(effectiveRecipeRating(slowCookerHighProtein, preferences), 5);
	assert.equal(effectiveRecipeRating(unratedPlantComfort, preferences), 0);

	// Rating filters honor preferences.ratings before recipe.rating
	assert.deepEqual(
		filterRecipes(
			allRecipes,
			'discover',
			{ ...resetRecipeFilterState(), ratingFilter: 'unrated' },
			{ preferences }
		).map((r) => r.id),
		['lentil-shepherds-pie']
	);
	assert.deepEqual(
		filterRecipes(
			allRecipes,
			'discover',
			{ ...resetRecipeFilterState(), ratingFilter: '4+' },
			{ preferences }
		).map((r) => r.id),
		['tofu-stir-fry', 'slow-chicken-chili', 'braised-short-ribs']
	);
	assert.deepEqual(
		filterRecipes(
			allRecipes,
			'discover',
			{ ...resetRecipeFilterState(), ratingFilter: '5' },
			{ preferences }
		).map((r) => r.id),
		['slow-chicken-chili', 'braised-short-ribs']
	);

	// maxTime filters by recipeHandsOnTime(recipe) <= maxTime across COOKING_TIME_VALUES
	assert.deepEqual(
		filterRecipes(allRecipes, 'discover', { ...resetRecipeFilterState(), maxTime: 15 }).map(
			(r) => r.id
		),
		['slow-chicken-chili']
	);
	assert.deepEqual(
		filterRecipes(allRecipes, 'discover', { ...resetRecipeFilterState(), maxTime: 30 }).map(
			(r) => r.id
		),
		['tofu-stir-fry', 'slow-chicken-chili']
	);
	assert.deepEqual(
		filterRecipes(allRecipes, 'discover', { ...resetRecipeFilterState(), maxTime: 45 }).map(
			(r) => r.id
		),
		['tofu-stir-fry', 'lentil-shepherds-pie', 'slow-chicken-chili']
	);
	assert.deepEqual(
		filterRecipes(allRecipes, 'discover', { ...resetRecipeFilterState(), maxTime: 120 }).map(
			(r) => r.id
		),
		['tofu-stir-fry', 'lentil-shepherds-pie', 'slow-chicken-chili', 'braised-short-ribs']
	);

	// Combining pantryOnly + preset + maxTime + ratingFilter intersects all criteria
	const pantryIds = new Set(['tofu-stir-fry', 'lentil-shepherds-pie']);
	const combinedSaved = filterRecipes(
		allRecipes,
		'saved',
		{
			...resetRecipeFilterState(),
			pantryOnly: true,
			presets: ['Plant-powered', 'High protein'],
			maxTime: 30,
			ratingFilter: '4+'
		},
		{
			preferences,
			matchPantry: (items) => items.filter((item) => pantryIds.has(item.id))
		}
	);
	assert.deepEqual(
		combinedSaved.map((r) => r.id),
		['tofu-stir-fry']
	);

	// Unrated + Plant-powered + <= 45 min scenario on Saved view
	const untriedWeeknight = filterRecipes(
		allRecipes,
		'saved',
		{
			...resetRecipeFilterState(),
			presets: ['Plant-powered'],
			maxTime: 45,
			ratingFilter: 'unrated'
		},
		{ preferences }
	);
	assert.deepEqual(
		untriedWeeknight.map((r) => r.id),
		['lentil-shepherds-pie']
	);

	// Facet picker options reflect active rating, maxTime, pantry, and preset filters
	const facetOptions = buildRecipeFacetPickerOptions(untriedWeeknight);
	assert.equal(facetOptions.find((o) => o.id === 'cuisine:british')?.detail, 'Cuisine · 1 recipe');
	assert.equal(
		facetOptions.find((o) => o.id === 'cuisine:french'),
		undefined
	);
	assert.equal(facetOptions.find((o) => o.id === 'tag:comfort')?.detail, 'Tag · 1 recipe');
	assert.equal(
		facetOptions.find((o) => o.id === 'tag:weeknight'),
		undefined
	);
});

test('buildRecipeCookHistoryIndex aggregates valid completed meals, ignores malformed records, memoizes by array, and updates live across cook/reopen/remove workflows', () => {
	const meals: Meal[] = [
		{
			id: 'm-old',
			date: '2026-10-01',
			slot: 'Dinner',
			recipeId: 'r-salmon',
			servings: 2,
			completedAt: '2026-10-01T18:30:00.000Z'
		},
		{
			id: 'm-new',
			date: '2026-11-15',
			slot: 'Dinner',
			recipeId: 'r-salmon',
			servings: 4,
			completedAt: '2026-11-15T19:00:00.000Z'
		},
		{
			id: 'm-planned-only',
			date: '2026-12-09',
			slot: 'Dinner',
			recipeId: 'r-salmon'
		},
		{
			id: 'm-malformed-date',
			date: '2026-11-01',
			slot: 'Lunch',
			recipeId: 'r-salmon',
			completedAt: 'not-a-valid-date'
		},
		{
			id: 'm-blank-recipe',
			date: '2026-11-02',
			slot: 'Lunch',
			recipeId: '   ',
			completedAt: '2026-11-02T12:00:00.000Z'
		},
		{
			id: 'm-note-only',
			date: '2026-11-03',
			slot: 'Lunch',
			note: 'Takeout',
			completedAt: '2026-11-03T12:00:00.000Z'
		}
	];

	const index1 = buildRecipeCookHistoryIndex(meals);
	const index2 = buildRecipeCookHistoryIndex(meals);
	assert.equal(index1, index2, 'expected WeakMap memoization for identical meals array');
	assert.equal(index1.size, 1);

	const salmon = index1.get('r-salmon');
	assert.ok(salmon);
	assert.equal(salmon.cookCount, 2);
	assert.equal(salmon.lastCookedAt, '2026-11-15T19:00:00.000Z');
	assert.deepEqual(
		salmon.recentMeals.map((entry) => entry.mealId),
		['m-new', 'm-old']
	);

	// Cap recentMeals at 5 newest entries even when a recipe is cooked many times
	const manyMeals: Meal[] = Array.from({ length: 8 }, (_, idx) => ({
		id: `m-${idx + 1}`,
		date: `2026-11-0${idx + 1}`,
		slot: 'Dinner',
		recipeId: 'r-beans',
		completedAt: `2026-11-0${idx + 1}T18:00:00.000Z`
	}));
	const manySummary = buildRecipeCookHistoryIndex(manyMeals).get('r-beans');
	assert.ok(manySummary);
	assert.equal(manySummary.cookCount, 8);
	assert.equal(manySummary.lastCookedAt, '2026-11-08T18:00:00.000Z');
	assert.deepEqual(
		manySummary.recentMeals.map((entry) => entry.mealId),
		['m-8', 'm-7', 'm-6', 'm-5', 'm-4']
	);

	// Live derivation across completeRecipe, cookPlannedMeal, reopenMeal, and removeMeal
	const state0 = createNewUserState();
	const targetRecipe = { ...recipe('r-workflow'), saved: true };
	const state1 = {
		...state0,
		recipes: [targetRecipe],
		meals: [
			{
				id: 'planned-1',
				date: '2026-12-08',
				slot: 'Dinner',
				recipeId: targetRecipe.id,
				servings: 2
			}
		]
	};
	assert.equal(buildRecipeCookHistoryIndex(state1.meals).get(targetRecipe.id), undefined);

	const cookedPlanned = cookPlannedMeal(
		state1,
		{ mealId: 'planned-1', deductPantry: false, leftoverServings: 0 },
		new Date('2026-12-08T18:00:00.000Z')
	);
	assert.equal(cookedPlanned.status, 'cooked');
	const afterPlanned = buildRecipeCookHistoryIndex(cookedPlanned.state.meals).get(targetRecipe.id);
	assert.equal(afterPlanned?.cookCount, 1);
	assert.equal(afterPlanned?.lastCookedAt, '2026-12-08T18:00:00.000Z');

	const completedAdHoc = completeRecipe(
		cookedPlanned.state,
		targetRecipe.id,
		{ servings: 2, deductPantry: false, createId: () => 'adhoc-1' },
		new Date('2026-12-08T20:00:00.000Z')
	);
	const afterAdHoc = buildRecipeCookHistoryIndex(completedAdHoc.meals).get(targetRecipe.id);
	assert.equal(afterAdHoc?.cookCount, 2);
	assert.equal(afterAdHoc?.lastCookedAt, '2026-12-08T20:00:00.000Z');

	const reopened = reopenMeal(completedAdHoc, 'planned-1');
	const afterReopen = buildRecipeCookHistoryIndex(reopened.meals).get(targetRecipe.id);
	assert.equal(afterReopen?.cookCount, 1);
	assert.equal(afterReopen?.lastCookedAt, '2026-12-08T20:00:00.000Z');

	const afterRemove = deleteMeal(reopened, 'adhoc-1');
	assert.equal(buildRecipeCookHistoryIndex(afterRemove.meals).get(targetRecipe.id), undefined);
});

test('sortRecipes supports recently-cooked, longest-since-cooked, and most-cooked with deterministic title tie-breaking and dietary conflict grouping', () => {
	const neverA: Recipe = {
		...recipe('never-a'),
		title: 'Apple Crisp',
		ingredients: [{ name: 'Apple', quantity: 2, unit: 'whole' }],
		tags: ['vegan']
	};
	const neverB: Recipe = {
		...recipe('never-b'),
		title: 'Zesty Salad',
		ingredients: [{ name: 'Lettuce', quantity: 1, unit: 'head' }],
		tags: ['vegan']
	};
	const cookedOld: Recipe = {
		...recipe('cooked-old'),
		title: 'Sesame Salmon Bowl',
		ingredients: [{ name: 'Tofu', quantity: 200, unit: 'g' }],
		tags: ['vegan']
	};
	const cookedRecent: Recipe = {
		...recipe('cooked-recent'),
		title: 'Tomato Butter Beans',
		ingredients: [{ name: 'Beans', quantity: 1, unit: 'can' }],
		tags: ['vegan']
	};
	const cookedTie: Recipe = {
		...recipe('cooked-tie'),
		title: 'Avocado Toast',
		ingredients: [{ name: 'Avocado', quantity: 1, unit: 'whole' }],
		tags: ['vegan']
	};
	const conflictRecent: Recipe = {
		...recipe('conflict-recent'),
		title: 'Bacon Carbonara',
		ingredients: [{ name: 'Bacon', quantity: 150, unit: 'g' }],
		tags: ['pasta']
	};

	const meals: Meal[] = [
		// cooked-old: 3 cooks, oldest last-cooked (Nov 10)
		{
			id: 'c1',
			date: '2026-11-01',
			slot: 'Dinner',
			recipeId: 'cooked-old',
			completedAt: '2026-11-01T18:00:00.000Z'
		},
		{
			id: 'c2',
			date: '2026-11-05',
			slot: 'Dinner',
			recipeId: 'cooked-old',
			completedAt: '2026-11-05T18:00:00.000Z'
		},
		{
			id: 'c3',
			date: '2026-11-10',
			slot: 'Dinner',
			recipeId: 'cooked-old',
			completedAt: '2026-11-10T18:00:00.000Z'
		},
		// cooked-recent: 2 cooks, newest non-conflict (Dec 4)
		{
			id: 'c4',
			date: '2026-12-01',
			slot: 'Dinner',
			recipeId: 'cooked-recent',
			completedAt: '2026-12-01T18:00:00.000Z'
		},
		{
			id: 'c5',
			date: '2026-12-04',
			slot: 'Dinner',
			recipeId: 'cooked-recent',
			completedAt: '2026-12-04T18:00:00.000Z'
		},
		// cooked-tie: 2 cooks, same lastCookedAt as cooked-recent (Dec 4) -> title tie-break puts Avocado Toast before Tomato Butter Beans
		{
			id: 'c6',
			date: '2026-11-20',
			slot: 'Lunch',
			recipeId: 'cooked-tie',
			completedAt: '2026-11-20T12:00:00.000Z'
		},
		{
			id: 'c7',
			date: '2026-12-04',
			slot: 'Dinner',
			recipeId: 'cooked-tie',
			completedAt: '2026-12-04T18:00:00.000Z'
		},
		// conflict-recent: 5 cooks, most recent overall (Dec 7), but conflicts with vegan diet
		{
			id: 'c8',
			date: '2026-12-07',
			slot: 'Dinner',
			recipeId: 'conflict-recent',
			completedAt: '2026-12-07T18:00:00.000Z'
		},
		{
			id: 'c9',
			date: '2026-12-06',
			slot: 'Dinner',
			recipeId: 'conflict-recent',
			completedAt: '2026-12-06T18:00:00.000Z'
		},
		{
			id: 'c10',
			date: '2026-12-05',
			slot: 'Dinner',
			recipeId: 'conflict-recent',
			completedAt: '2026-12-05T18:00:00.000Z'
		},
		{
			id: 'c11',
			date: '2026-12-03',
			slot: 'Dinner',
			recipeId: 'conflict-recent',
			completedAt: '2026-12-03T18:00:00.000Z'
		},
		{
			id: 'c12',
			date: '2026-12-02',
			slot: 'Dinner',
			recipeId: 'conflict-recent',
			completedAt: '2026-12-02T18:00:00.000Z'
		}
	];
	const cookHistory = buildRecipeCookHistoryIndex(meals);
	const list = [neverB, cookedOld, cookedRecent, neverA, cookedTie, conflictRecent];

	// Without dietary restrictions
	assert.deepEqual(
		sortRecipes(list, 'recently-cooked', { cookHistory }).map((r) => r.id),
		['conflict-recent', 'cooked-tie', 'cooked-recent', 'cooked-old', 'never-a', 'never-b']
	);
	assert.deepEqual(
		sortRecipes(list, 'longest-since-cooked', { cookHistory }).map((r) => r.id),
		['never-a', 'never-b', 'cooked-old', 'cooked-tie', 'cooked-recent', 'conflict-recent']
	);
	assert.deepEqual(
		sortRecipes(list, 'most-cooked', { cookHistory }).map((r) => r.id),
		['conflict-recent', 'cooked-old', 'cooked-tie', 'cooked-recent', 'never-a', 'never-b']
	);

	// With vegan dietary restriction active, conflict-recent is demoted after all non-conflicting recipes
	const veganPrefs = { ...createNewUserState().preferences, diet: 'Vegan' };
	assert.deepEqual(
		sortRecipes(list, 'recently-cooked', { preferences: veganPrefs, cookHistory }).map((r) => r.id),
		['cooked-tie', 'cooked-recent', 'cooked-old', 'never-a', 'never-b', 'conflict-recent']
	);
	assert.deepEqual(
		sortRecipes(list, 'longest-since-cooked', { preferences: veganPrefs, cookHistory }).map(
			(r) => r.id
		),
		['never-a', 'never-b', 'cooked-old', 'cooked-tie', 'cooked-recent', 'conflict-recent']
	);
	assert.deepEqual(
		sortRecipes(list, 'most-cooked', { preferences: veganPrefs, cookHistory }).map((r) => r.id),
		['cooked-old', 'cooked-tie', 'cooked-recent', 'never-a', 'never-b', 'conflict-recent']
	);
});

test('filterRecipes supports cooked and never-cooked filters composed with search, cuisine, tags, and conflict hiding', () => {
	const defaults = resetRecipeFilterState();
	assert.equal(hasActiveRecipeFilters({ ...defaults, cookStatus: 'all' }), false);
	assert.equal(hasActiveRecipeFilters({ ...defaults, cookStatus: 'cooked' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, cookStatus: 'never-cooked' }), true);

	const rCookedItalian: Recipe = {
		...recipe('r-cooked-it'),
		title: 'Tomato Butter Beans',
		cuisine: 'Italian',
		tags: ['quick', 'vegetarian'],
		saved: true
	};
	const rUncookedItalian: Recipe = {
		...recipe('r-uncooked-it'),
		title: 'Lemon Herb Pasta',
		cuisine: 'Italian',
		tags: ['quick', 'vegetarian'],
		saved: true
	};
	const rCookedConflict: Recipe = {
		...recipe('r-cooked-conflict'),
		title: 'Bacon Pasta',
		cuisine: 'Italian',
		tags: ['quick'],
		saved: true
	};
	const cookHistory = buildRecipeCookHistoryIndex([
		{
			id: 'm1',
			date: '2026-12-04',
			slot: 'Dinner',
			recipeId: rCookedItalian.id,
			completedAt: '2026-12-04T18:00:00.000Z'
		},
		{
			id: 'm2',
			date: '2026-12-05',
			slot: 'Dinner',
			recipeId: rCookedConflict.id,
			completedAt: '2026-12-05T18:00:00.000Z'
		}
	]);
	const all = [rCookedItalian, rUncookedItalian, rCookedConflict];

	assert.deepEqual(
		filterRecipes(all, 'saved', { ...defaults, cookStatus: 'cooked' }, { cookHistory }).map(
			(r) => r.id
		),
		['r-cooked-it', 'r-cooked-conflict']
	);
	assert.deepEqual(
		filterRecipes(all, 'saved', { ...defaults, cookStatus: 'never-cooked' }, { cookHistory }).map(
			(r) => r.id
		),
		['r-uncooked-it']
	);
	// Composes with search, cuisine, tags, and hideConflictingRecipes
	assert.deepEqual(
		filterRecipes(
			all,
			'saved',
			{
				...defaults,
				cookStatus: 'cooked',
				query: 'beans',
				cuisine: 'italian',
				tags: ['quick'],
				hideConflictingRecipes: true
			},
			{
				cookHistory,
				hasConflict: (r) => r.id === 'r-cooked-conflict'
			}
		).map((r) => r.id),
		['r-cooked-it']
	);

	// applyRecipeBadgeFilter preserves cookStatus within browse view and resets across views
	const sameView = applyRecipeBadgeFilter({
		page: 'saved',
		state: { ...defaults, cookStatus: 'never-cooked' },
		kind: 'tag',
		value: 'quick'
	});
	assert.equal(sameView.state.cookStatus, 'never-cooked');

	const crossedView = applyRecipeBadgeFilter({
		page: 'planner',
		state: { ...defaults, cookStatus: 'cooked' },
		kind: 'cuisine',
		value: 'Italian'
	});
	assert.equal(crossedView.state.cookStatus, 'all');
});

test('cook history formatters produce compact card metadata and detail summaries', () => {
	const now = new Date(2026, 11, 8, 12, 0, 0); // Dec 8, 2026 local
	assert.equal(formatRecipeCookMeta(undefined, now), 'Never cooked');
	assert.equal(formatRecipeCookDetailSummary(null, now), 'Never cooked');

	const todayIso = new Date(2026, 11, 8, 9, 0, 0).toISOString();
	const yesterdayIso = new Date(2026, 11, 7, 18, 0, 0).toISOString();
	const fourDaysAgoIso = new Date(2026, 11, 4, 18, 0, 0).toISOString();
	const threeWeeksAgoIso = new Date(2026, 10, 17, 18, 0, 0).toISOString();

	assert.equal(formatRelativeCookDate(todayIso, now), 'today');
	assert.equal(formatRelativeCookDate(yesterdayIso, now), 'yesterday');
	assert.equal(formatRelativeCookDate(fourDaysAgoIso, now), '4 days ago');
	assert.equal(formatRelativeCookDate(threeWeeksAgoIso, now), '3 weeks ago');
	assert.equal(formatRelativeCookDate('invalid-date', now), '');

	const summary = buildRecipeCookHistoryIndex([
		{ id: '1', date: '2026-12-04', slot: 'Dinner', recipeId: 'r1', completedAt: fourDaysAgoIso },
		{ id: '2', date: '2026-11-17', slot: 'Dinner', recipeId: 'r1', completedAt: threeWeeksAgoIso }
	]).get('r1');
	assert.ok(summary);
	assert.equal(formatRecipeCookMeta(summary, now), 'Cooked 4 days ago · 2x');
	assert.match(
		formatRecipeCookDetailSummary(summary, now),
		/^Cooked 2 times · Last cooked 4 days ago \(Dec 4\)$/
	);
	assert.equal(formatRecentCookDates(summary.recentMeals, now), 'Dec 4, Nov 17');
});

test('unsaveRecipes unsaves multiple selected saved recipes and strips sampleSaved in place', () => {
	const initial: Recipe[] = [
		{ ...recipe('sample-saved'), saved: true, sampleSaved: true },
		{ ...recipe('user-saved'), saved: true },
		{ ...recipe('already-unsaved'), saved: false },
		{ ...recipe('keep-saved'), saved: true, sampleSaved: true }
	];

	const empty = unsaveRecipes(initial, []);
	assert.equal(empty.updatedCount, 0);
	assert.equal(empty.recipes, initial);

	const noMatch = unsaveRecipes(initial, ['already-unsaved', 'missing']);
	assert.equal(noMatch.updatedCount, 0);
	assert.equal(noMatch.recipes, initial);

	const unsaved = unsaveRecipes(initial, [
		'sample-saved',
		'user-saved',
		'already-unsaved',
		'missing'
	]);
	assert.equal(unsaved.updatedCount, 2);
	assert.deepEqual(
		unsaved.recipes.map((item) => item.id),
		['sample-saved', 'user-saved', 'already-unsaved', 'keep-saved']
	);
	assert.equal(unsaved.recipes[0]?.saved, false);
	assert.equal('sampleSaved' in unsaved.recipes[0]!, false);
	assert.equal(unsaved.recipes[1]?.saved, false);
	assert.equal(unsaved.recipes[3]?.saved, true);
	assert.equal(unsaved.recipes[3]?.sampleSaved, true);
	assert.ok(validateKitchenState({ ...createNewUserState(), recipes: unsaved.recipes }));
});

test('setRecipesHidden hides mixed selections and restores all-hidden selections with accurate counts', () => {
	const initial: Recipe[] = [
		{ ...recipe('visible-a'), saved: true, hidden: false },
		{ ...recipe('already-hidden'), saved: true, hidden: true },
		{ ...recipe('visible-b'), saved: true },
		{ ...recipe('untouched'), saved: true, hidden: false }
	];

	const hiddenResult = setRecipesHidden(
		initial,
		['visible-a', 'already-hidden', 'visible-b', 'missing'],
		true
	);
	assert.equal(hiddenResult.updatedCount, 2);
	assert.deepEqual(
		hiddenResult.recipes.map((item) => ({ id: item.id, hidden: Boolean(item.hidden) })),
		[
			{ id: 'visible-a', hidden: true },
			{ id: 'already-hidden', hidden: true },
			{ id: 'visible-b', hidden: true },
			{ id: 'untouched', hidden: false }
		]
	);

	const noopHide = setRecipesHidden(hiddenResult.recipes, ['visible-a', 'already-hidden'], true);
	assert.equal(noopHide.updatedCount, 0);
	assert.equal(noopHide.recipes, hiddenResult.recipes);

	const restoredResult = setRecipesHidden(
		hiddenResult.recipes,
		['visible-a', 'already-hidden', 'visible-b'],
		false
	);
	assert.equal(restoredResult.updatedCount, 3);
	assert.deepEqual(
		restoredResult.recipes.map((item) => ({ id: item.id, hidden: Boolean(item.hidden) })),
		[
			{ id: 'visible-a', hidden: false },
			{ id: 'already-hidden', hidden: false },
			{ id: 'visible-b', hidden: false },
			{ id: 'untouched', hidden: false }
		]
	);
	assert.ok(validateKitchenState({ ...createNewUserState(), recipes: restoredResult.recipes }));
});

test('filterRecipesByFacets filters by normalized cuisine and tags without altering order', () => {
	const items: Recipe[] = [
		{ ...recipe('r-1'), cuisine: 'Italian', tags: ['Quick', 'Soups'] },
		{ ...recipe('r-2'), cuisine: 'Indian', tags: ['Vegetarian', 'Soup'] },
		{ ...recipe('r-3'), cuisine: 'italian', tags: ['Vegetarian', 'Quick'] }
	];

	// No active facets returns the same list untouched
	assert.equal(filterRecipesByFacets(items, {}), items);
	assert.equal(filterRecipesByFacets(items, { tags: [], cuisine: '' }), items);

	assert.deepEqual(
		filterRecipesByFacets(items, { cuisine: 'ITALIAN' }).map((item) => item.id),
		['r-1', 'r-3']
	);
	assert.deepEqual(
		filterRecipesByFacets(items, { tags: ['soup'] }).map((item) => item.id),
		['r-1', 'r-2']
	);
	assert.deepEqual(
		filterRecipesByFacets(items, { cuisine: 'Italian', tags: ['quick', 'vegetarian'] }).map(
			(item) => item.id
		),
		['r-3']
	);
});

test('staged browse pipeline matches baseline across filters, facets, conflicts, priority pantry, and sort modes', () => {
	const initial = createInitialState();
	const now = new Date('2026-12-06T12:00:00Z');
	const recipes: Recipe[] = [
		...initial.recipes,
		{
			...recipe('extra-italian-pantry'),
			title: 'Garlic Chickpea Skillet',
			cuisine: 'Italian',
			tags: ['quick', 'vegetarian', 'comfort'],
			saved: true,
			rating: 5,
			time: 20,
			ingredients: [
				{ name: 'chickpeas', quantity: 1, unit: 'can' },
				{ name: 'garlic', quantity: 2, unit: 'cloves' }
			]
		},
		{
			...recipe('extra-indian-conflict'),
			title: 'Creamy Butter Chickpeas',
			cuisine: 'Indian',
			tags: ['comfort'],
			saved: true,
			rating: 4,
			time: 35,
			ingredients: [
				{ name: 'chickpeas', quantity: 1, unit: 'can' },
				{ name: 'heavy cream', quantity: 0.5, unit: 'cup' }
			]
		},
		{
			...recipe('extra-no-pantry'),
			title: 'Saffron Risotto',
			cuisine: 'Italian',
			tags: ['comfort', 'vegetarian'],
			saved: false,
			rating: 5,
			time: 40,
			ingredients: [{ name: 'saffron threads', quantity: 1, unit: 'tsp' }]
		}
	];
	const pantry = [
		...initial.pantry,
		{
			id: 'p-chickpeas',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can',
			category: 'Pantry',
			expires: '2026-12-08'
		},
		{
			id: 'p-garlic',
			name: 'garlic',
			quantity: 6,
			unit: 'cloves',
			category: 'Produce'
		}
	];
	const priorityPantry = [pantry[pantry.length - 2]];
	const preferences = {
		...initial.preferences,
		diet: 'dairy-free',
		allergies: 'peanuts',
		ratings: {
			'extra-italian-pantry': 5,
			'extra-no-pantry': 5
		}
	};

	const views = ['discover', 'saved'] as const;
	const filters = [DEFAULT_RECIPE_FILTER, PANTRY_RECIPE_FILTER, 'Quick & easy'] as const;
	const queries = ['', 'chickpea'];
	const tagCombos: string[][] = [[], ['comfort'], ['quick', 'vegetarian']];
	const cuisines = ['', 'Italian', 'Indian'];
	const conflictFlags = [false, true];
	const prioritySets = [[], priorityPantry];
	const sortModes = RECIPE_SORT_OPTIONS.map((opt) => opt.id);

	const usablePantryIndex = indexUsablePantry(pantry, now);

	for (const view of views) {
		for (const filter of filters) {
			for (const query of queries) {
				for (const selectedTags of tagCombos) {
					for (const selectedCuisine of cuisines) {
						for (const hideConflictingRecipes of conflictFlags) {
							for (const activePriorityPantry of prioritySets) {
								const priorityArg = activePriorityPantry.length ? activePriorityPantry : undefined;

								// Baseline pipeline
								const baselineNonFacet = filterRecipes(
									recipes,
									view,
									{
										filter,
										query,
										showHiddenRecipes: false,
										hideConflictingRecipes
									},
									{
										hasConflict: (item) => evaluateRecipeConflicts(item, preferences).hasConflict
									}
								);
								const baselineFacetScoped =
									filter !== PANTRY_RECIPE_FILTER
										? baselineNonFacet
										: (() => {
												const matched = rankPantryRecipes(
													baselineNonFacet,
													pantry,
													preferences,
													priorityArg,
													now
												);
												const ids = new Set(matched.map((item) => item.id));
												return baselineNonFacet.filter((item) => ids.has(item.id));
											})();
								const baselineBaseFiltered = filterRecipes(
									recipes,
									view,
									{
										filter,
										query,
										showHiddenRecipes: false,
										tags: selectedTags,
										cuisine: selectedCuisine,
										hideConflictingRecipes
									},
									{
										hasConflict: (item) => evaluateRecipeConflicts(item, preferences).hasConflict
									}
								);
								const baselineRankedPantry =
									filter === PANTRY_RECIPE_FILTER
										? rankPantryRecipes(baselineBaseFiltered, pantry, preferences, priorityArg, now)
										: [];
								const baselineMatching =
									filter !== PANTRY_RECIPE_FILTER
										? baselineBaseFiltered
										: (() => {
												const ids = new Set(baselineRankedPantry.map((item) => item.id));
												return baselineBaseFiltered.filter((item) => ids.has(item.id));
											})();
								const baselineFacetOptions = buildRecipeFacetPickerOptions(baselineFacetScoped, {
									tags: selectedTags,
									cuisine: selectedCuisine
								});

								// Staged pipeline
								const pantryMatchIndex = activePriorityPantry.length
									? indexUsablePantry(activePriorityPantry, now)
									: usablePantryIndex;
								const conflictPrefs = hideConflictingRecipes
									? { diet: preferences.diet, allergies: preferences.allergies }
									: undefined;
								const stagedNonFacet = filterRecipes(
									recipes,
									view,
									{
										filter,
										query,
										showHiddenRecipes: false,
										hideConflictingRecipes
									},
									conflictPrefs
										? {
												hasConflict: (item) =>
													evaluateRecipeConflicts(item, conflictPrefs).hasConflict
											}
										: undefined
								);
								const stagedBaseFiltered = filterRecipesByFacets(stagedNonFacet, {
									tags: selectedTags,
									cuisine: selectedCuisine
								});
								const stagedFacetScoped =
									filter !== PANTRY_RECIPE_FILTER
										? stagedNonFacet
										: !pantryMatchIndex.size
											? []
											: stagedNonFacet.filter(
													(item) => matchRecipePantry(item, pantryMatchIndex, now).available > 0
												);
								const stagedMatching =
									filter === PANTRY_RECIPE_FILTER
										? filterRecipesByFacets(stagedFacetScoped, {
												tags: selectedTags,
												cuisine: selectedCuisine
											})
										: stagedBaseFiltered;
								const stagedFacetOptions = buildRecipeFacetPickerOptions(stagedFacetScoped, {
									tags: selectedTags,
									cuisine: selectedCuisine
								});

								assert.deepEqual(
									stagedFacetScoped.map((item) => item.id),
									baselineFacetScoped.map((item) => item.id)
								);
								assert.deepEqual(
									stagedBaseFiltered.map((item) => item.id),
									baselineBaseFiltered.map((item) => item.id)
								);
								assert.deepEqual(
									stagedMatching.map((item) => item.id),
									baselineMatching.map((item) => item.id)
								);
								assert.deepEqual(stagedFacetOptions, baselineFacetOptions);

								for (const activeSort of sortModes) {
									const baselineFinal =
										filter === PANTRY_RECIPE_FILTER && activeSort === 'recommended'
											? baselineRankedPantry
											: activeSort === 'recommended'
												? rankRecipes(baselineMatching, pantry, preferences, now, {
														includeConflicts: true
													})
												: sortRecipes(baselineMatching, activeSort, { preferences });

									const stagedRankedPantry =
										filter === PANTRY_RECIPE_FILTER && activeSort === 'recommended'
											? rankPantryRecipes(
													stagedBaseFiltered,
													pantry,
													preferences,
													priorityArg,
													now,
													{
														pantryIndex: usablePantryIndex,
														matchIndex: pantryMatchIndex
													}
												)
											: [];
									const stagedFinal =
										filter === PANTRY_RECIPE_FILTER && activeSort === 'recommended'
											? stagedRankedPantry
											: activeSort === 'recommended'
												? rankRecipes(stagedMatching, pantry, preferences, now, {
														includeConflicts: true,
														pantryIndex: usablePantryIndex
													})
												: sortRecipes(stagedMatching, activeSort, { preferences });

									assert.deepEqual(
										stagedFinal.map((item) => item.id),
										baselineFinal.map((item) => item.id)
									);
								}
							}
						}
					}
				}
			}
		}
	}
});

test('matchesRecipeSearch caches normalized search text in WeakMap across repeated queries and resolveRecipeCardTags handles Set-based matching', () => {
	let sourceReads = 0;
	const base = {
		...recipe('cached-search-recipe'),
		title: 'Crème Brûlée Tart',
		cuisine: 'French',
		tags: ['dessert', 'make-ahead'],
		sourceName: 'J. Kenji López-Alt'
	};
	Object.defineProperty(base, 'source', {
		enumerable: true,
		configurable: true,
		get() {
			sourceReads += 1;
			return 'https://www.seriouseats.com/recipes/creme-brulee-tart';
		}
	});

	assert.equal(matchesRecipeSearch(base, 'seriouseats'), true);
	assert.equal(sourceReads, 1);
	assert.equal(matchesRecipeSearch(base, 'lopez'), true);
	assert.equal(matchesRecipeSearch(base, 'creme brulee'), true);
	assert.equal(matchesRecipeSearch(base, 'nonexistent'), false);
	assert.equal(
		sourceReads,
		1,
		'expected repeated queries on unchanged recipe reference to hit WeakMap cache without re-reading source'
	);

	const updatedRef = { ...base, title: 'Lemon Posset', source: 'https://example.com/lemon-posset' };
	assert.equal(matchesRecipeSearch(updatedRef, 'lemon posset'), true);
	assert.equal(matchesRecipeSearch(updatedRef, 'seriouseats'), false);

	// Set-based resolveRecipeCardTags preserves empty activeTags fast-path and variant matching.
	const noActive = resolveRecipeCardTags(['quick', 'soup', 'vegan', 'comfort', 'spicy'], []);
	assert.deepEqual(
		noActive.visible.map((entry) => ({ tag: entry.tag, active: entry.active })),
		[
			{ tag: 'quick', active: false },
			{ tag: 'soup', active: false },
			{ tag: 'vegan', active: false },
			{ tag: 'comfort', active: false }
		]
	);
	assert.equal(noActive.hiddenCount, 1);

	const activeNormalized = resolveRecipeCardTags(
		['quick', 'soups', 'vegan', 'comfort', 'weeknight-dinner'],
		['  SOUP ', 'Weeknight Dinner', '']
	);
	assert.deepEqual(
		activeNormalized.visible.map((entry) => ({ tag: entry.tag, active: entry.active })),
		[
			{ tag: 'soups', active: true },
			{ tag: 'weeknight-dinner', active: true },
			{ tag: 'quick', active: false },
			{ tag: 'vegan', active: false }
		]
	);
});

test('saved filter helpers compute live Saved counts, build SearchPicker options and pills, and round-trip RecipeFilterState', async () => {
	const {
		buildSavedFilterCounts,
		buildSavedFilterPickerOptions,
		buildSavedFilterPills,
		countActiveFilterCriteria,
		createSavedRecipeFilterFromState,
		doesRecipeFilterStateMatchSavedFilter,
		savedFilterToRecipeFilterState
	} = await import('#lib/recipe-collection.ts');

	const savedFast: Recipe = {
		...recipe('saved-fast'),
		saved: true,
		time: 25,
		rating: 5,
		tags: ['Weeknight', 'High-Protein'],
		cuisine: 'Mediterranean',
		nutrition: {
			calories: 480,
			fat: 14,
			saturatedFat: 3,
			sodium: 450,
			carbs: 42,
			fiber: 8,
			sugar: 5,
			protein: 32
		}
	};
	const savedSlow: Recipe = {
		...recipe('saved-slow'),
		saved: true,
		time: 55,
		rating: 4,
		tags: ['Weeknight', 'Vegetarian'],
		cuisine: 'Italian',
		nutrition: {
			calories: 520,
			fat: 18,
			saturatedFat: 4,
			sodium: 500,
			carbs: 50,
			fiber: 7,
			sugar: 6,
			protein: 28
		}
	};
	const unsavedFast: Recipe = {
		...recipe('unsaved-fast'),
		saved: false,
		time: 20,
		rating: 5,
		tags: ['Weeknight']
	};

	const activeState = {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false,
		tags: ['Weeknight'],
		cuisine: '',
		ratingFilter: '4+' as const,
		maxTime: 30 as const,
		pantryOnly: false,
		presets: [],
		cookStatus: 'all' as const,
		hideConflictingRecipes: false
	};

	assert.equal(countActiveFilterCriteria(activeState), 3);

	const preset = createSavedRecipeFilterFromState('  Weeknight 30m  ', activeState, 'sf-weeknight');
	assert.ok(preset);
	assert.deepEqual(preset, {
		id: 'sf-weeknight',
		name: 'Weeknight 30m',
		tags: ['Weeknight'],
		ratingFilter: '4+',
		maxTime: 30
	});

	assert.equal(doesRecipeFilterStateMatchSavedFilter(activeState, preset), true);
	assert.equal(
		doesRecipeFilterStateMatchSavedFilter({ ...activeState, maxTime: 45 }, preset),
		false
	);

	const restoredState = savedFilterToRecipeFilterState(preset);
	assert.equal(restoredState.maxTime, 30);
	assert.equal(restoredState.ratingFilter, '4+');
	assert.deepEqual(restoredState.tags, ['Weeknight']);
	assert.equal(doesRecipeFilterStateMatchSavedFilter(restoredState, preset), true);

	const vegPreset = createSavedRecipeFilterFromState(
		'High protein vegetarian',
		{
			...activeState,
			tags: [],
			maxTime: null,
			ratingFilter: 'any',
			presets: ['Plant-powered', 'High protein']
		},
		'sf-hpv'
	);
	assert.ok(vegPreset);

	const counts = buildSavedFilterCounts([savedFast, savedSlow, unsavedFast], [preset, vegPreset]);
	assert.equal(counts.get('sf-weeknight'), 1);
	assert.equal(counts.get('sf-hpv'), 1);

	const pickerOptions = buildSavedFilterPickerOptions([preset, vegPreset], counts, 'sf-weeknight');
	assert.equal(pickerOptions.length, 2);
	assert.equal(pickerOptions[0]?.label, 'Weeknight 30m');
	assert.equal(pickerOptions[0]?.selected, true);
	assert.equal(pickerOptions[0]?.removable, true);
	assert.match(pickerOptions[0]?.detail ?? '', /1 recipe/);
	assert.equal(pickerOptions[1]?.selected, false);

	const pills = buildSavedFilterPills([preset, vegPreset], counts, 'sf-weeknight');
	assert.deepEqual(pills, [
		{ id: 'sf-weeknight', name: 'Weeknight 30m', count: 1, active: true },
		{ id: 'sf-hpv', name: 'High protein vegetarian', count: 1, active: false }
	]);
});

test('rankPantryRecipes filters by pantryReadiness threshold and reuses memoized pantryMatches across full and expiring stock', () => {
	const now = new Date(2026, 9, 22, 12);
	const preferences: Preferences = createInitialState().preferences;
	const pantry: Ingredient[] = [
		{
			id: 'p-spinach',
			name: 'spinach',
			quantity: 4,
			unit: 'cup',
			category: 'Produce',
			expires: '2026-10-23'
		},
		{ id: 'p-garlic', name: 'garlic', quantity: 6, unit: 'clove', category: 'Produce' },
		{ id: 'p-oil', name: 'olive oil', quantity: 6, unit: 'tbsp', category: 'Pantry' },
		{ id: 'p-lemon', name: 'lemon', quantity: 2, unit: 'each', category: 'Produce' }
	];
	const readyDish: Recipe = {
		...recipe('ready-dish'),
		ingredients: [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' }
		]
	};
	const oneMissingDish: Recipe = {
		...recipe('one-missing-dish'),
		ingredients: [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'feta', quantity: 0.5, unit: 'cup' }
		]
	};
	const almostDish: Recipe = {
		...recipe('almost-dish'),
		ingredients: [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'orzo', quantity: 1, unit: 'cup' },
			{ name: 'feta', quantity: 0.5, unit: 'cup' }
		]
	};
	const farDish: Recipe = {
		...recipe('far-dish'),
		ingredients: [
			{ name: 'spinach', quantity: 1, unit: 'cup' },
			{ name: 'coconut milk', quantity: 1, unit: 'cup' },
			{ name: 'curry paste', quantity: 2, unit: 'tbsp' },
			{ name: 'tofu', quantity: 14, unit: 'oz' },
			{ name: 'rice', quantity: 1, unit: 'cup' }
		]
	};
	const noMatchSmallDish: Recipe = {
		...recipe('no-match-small-dish'),
		ingredients: [
			{ name: 'orzo', quantity: 1, unit: 'cup' },
			{ name: 'feta', quantity: 0.5, unit: 'cup' }
		]
	};
	const emptyDish: Recipe = {
		...recipe('empty-dish'),
		ingredients: []
	};

	const corpus = [readyDish, oneMissingDish, almostDish, farDish, noMatchSmallDish, emptyDish];
	const usableIndex = indexUsablePantry(pantry, now);
	const memoizedMatches = new Map(
		corpus.map((item) => [item.id, matchRecipePantry(item, usableIndex, now)])
	);

	// Ready now returns only recipes with totalRequired > 0 and missingCount === 0
	const readyRanked = rankPantryRecipes(corpus, pantry, preferences, undefined, now, {
		pantryIndex: usableIndex,
		matchIndex: usableIndex,
		pantryReadiness: 'ready',
		pantryMatches: memoizedMatches,
		targetMatches: memoizedMatches
	});
	assert.deepEqual(
		readyRanked.map((item) => item.id),
		['ready-dish']
	);

	// Missing 1-2 returns only recipes with available > 0 and 1 <= missingCount <= 2 (excluding ready recipes)
	const almostRanked = rankPantryRecipes(corpus, pantry, preferences, undefined, now, {
		pantryIndex: usableIndex,
		matchIndex: usableIndex,
		pantryReadiness: 'almost',
		pantryMatches: memoizedMatches,
		targetMatches: memoizedMatches
	});
	assert.deepEqual(
		almostRanked.map((item) => item.id),
		['one-missing-dish', 'almost-dish']
	);

	// Any match returns all recipes with available > 0
	const anyRanked = rankPantryRecipes(corpus, pantry, preferences, undefined, now, {
		pantryIndex: usableIndex,
		matchIndex: usableIndex,
		pantryReadiness: 'any',
		pantryMatches: memoizedMatches,
		targetMatches: memoizedMatches
	});
	assert.deepEqual(
		anyRanked.map((item) => item.id),
		['ready-dish', 'one-missing-dish', 'almost-dish', 'far-dish']
	);

	// Targeted expiring ingredient respects full-pantry readiness thresholds
	const expiringTarget = [pantry[0]!];
	const targetIndex = indexUsablePantry(expiringTarget, now);
	const targetMatches = new Map(
		corpus.map((item) => [item.id, matchRecipePantry(item, targetIndex, now)])
	);
	assert.deepEqual(
		rankPantryRecipes(corpus, pantry, preferences, expiringTarget, now, {
			pantryIndex: usableIndex,
			matchIndex: targetIndex,
			pantryReadiness: 'ready',
			pantryMatches: memoizedMatches,
			targetMatches
		}).map((item) => item.id),
		['ready-dish']
	);
	assert.deepEqual(
		rankPantryRecipes(corpus, pantry, preferences, expiringTarget, now, {
			pantryIndex: usableIndex,
			matchIndex: targetIndex,
			pantryReadiness: 'almost',
			pantryMatches: memoizedMatches,
			targetMatches
		}).map((item) => item.id),
		['one-missing-dish', 'almost-dish']
	);
	assert.deepEqual(
		rankPantryRecipes(corpus, pantry, preferences, expiringTarget, now, {
			pantryIndex: usableIndex,
			matchIndex: targetIndex,
			pantryReadiness: 'any',
			pantryMatches: memoizedMatches,
			targetMatches
		}).map((item) => item.id),
		['ready-dish', 'one-missing-dish', 'almost-dish', 'far-dish']
	);
});

test('pickRandomRecipe handles empty lists, single items, deterministic random seeds, and excludeId', () => {
	assert.equal(pickRandomRecipe([]), null);
	assert.equal(pickRandomRecipe([], { excludeId: 'any', random: () => 0.5 }), null);

	const r1 = recipe('r-1');
	const r2 = recipe('r-2');
	const r3 = recipe('r-3');

	// Single recipe returns that recipe even when excludeId matches it.
	assert.equal(pickRandomRecipe([r1], { excludeId: r1.id, random: () => 0.5 }), r1);

	// Deterministic random values pick expected indices without mutating input.
	const list = [r1, r2, r3];
	const snapshotIds = list.map((item) => item.id);
	assert.equal(pickRandomRecipe(list, { random: () => 0 }), r1);
	assert.equal(pickRandomRecipe(list, { random: () => 0.34 }), r2);
	assert.equal(pickRandomRecipe(list, { random: () => 0.99 }), r3);
	// Out-of-range or NaN random values are safely clamped.
	assert.equal(pickRandomRecipe(list, { random: () => 1 }), r3);
	assert.equal(pickRandomRecipe(list, { random: () => -0.5 }), r1);
	assert.equal(pickRandomRecipe(list, { random: () => Number.NaN }), r1);
	assert.deepEqual(
		list.map((item) => item.id),
		snapshotIds
	);

	// excludeId is avoided when two or more recipes exist.
	assert.equal(pickRandomRecipe([r1, r2], { excludeId: r1.id, random: () => 0 }), r2);
	assert.equal(pickRandomRecipe([r1, r2], { excludeId: r1.id, random: () => 0.99 }), r2);
	assert.equal(pickRandomRecipe([r1, r2, r3], { excludeId: r2.id, random: () => 0 }), r1);
	assert.equal(pickRandomRecipe([r1, r2, r3], { excludeId: r2.id, random: () => 0.5 }), r3);
});

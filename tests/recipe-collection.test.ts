import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import {
	buildRecipeFacetPickerOptions,
	createBlankRecipe,
	createRecipeSortState,
	DEFAULT_RECIPE_FILTER,
	DEFAULT_VIEW_SORT,
	filterRecipes,
	filterTabScrollTarget,
	filterTabsOverflow,
	finalizeManualRecipe,
	hasActiveRecipeFilters,
	hasZeroNutrition,
	insertRecipes,
	listRecipeCuisines,
	listRecipeTags,
	MAX_RECIPES,
	RECIPE_SORT_OPTIONS,
	resetRecipeFilterState,
	sortRecipes,
	toggleRecipeCuisineFilter,
	toggleRecipeTagFilter,
	visibleRecipesForView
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
		cuisine: ''
	});
	assert.equal(hasActiveRecipeFilters(defaults), false);
	assert.equal(hasActiveRecipeFilters({ ...defaults, filter: 'High protein' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, query: 'dal' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, showHiddenRecipes: true }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, tags: ['soup'] }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, cuisine: 'Thai' }), true);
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
	assert.equal(pickerOptions.find((o) => o.id === 'tag:quick')?.detail, 'Tag · 2 recipes');
});

test('filterRecipes and sortRecipes support custom tags, cuisines, and all five sort modes', () => {
	assert.deepEqual(DEFAULT_VIEW_SORT, { discover: 'recommended', saved: 'title' });
	assert.deepEqual(createRecipeSortState(), { discover: 'recommended', saved: 'title' });
	assert.deepEqual(
		RECIPE_SORT_OPTIONS.map((o) => o.label),
		['Recommended', 'Title (A-Z)', 'Cooking time', 'Highest rated', 'Recently added']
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

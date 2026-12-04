import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import {
	createBlankRecipe,
	DEFAULT_RECIPE_FILTER,
	filterTabScrollTarget,
	filterTabsOverflow,
	finalizeManualRecipe,
	hasActiveRecipeFilters,
	hasZeroNutrition,
	insertRecipes,
	matchesRecipeSearch,
	MAX_RECIPES,
	measureFilterTabsOverflow,
	observeFilterTabsOverflow,
	recipeSourceSearchText,
	resetRecipeFilterState,
	scrollActiveFilterTab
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
});

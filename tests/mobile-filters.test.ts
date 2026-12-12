import assert from 'node:assert/strict';
import test from 'node:test';
import * as svelte from 'svelte';
import { render } from 'svelte/server';
import {
	countActiveSecondaryRecipeFilters,
	DEFAULT_RECIPE_FILTER,
	resolveActiveFilterTabKey
} from '#lib/recipe-collection.ts';
import * as recipeCollectionMod from '#lib/recipe-collection.ts';
import { extractCssRuleBlocks } from './helpers/css-rules.ts';
import {
	accessibleName,
	assertUniqueIds,
	hasClass,
	parseHtml,
	queryAll
} from './helpers/html-aria.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

const pageSource = readRepoFile('src/routes/+page.svelte');
const appCss = readRepoFile('src/app.css');
const disclosureSource = readRepoFile('src/lib/components/DisclosureButton.svelte');
const toggleSource = readRepoFile('src/lib/components/ToggleButton.svelte');

test('countActiveSecondaryRecipeFilters counts tags, cuisine, maxTime, ratingFilter, and non-default sort per view', () => {
	assert.equal(
		countActiveSecondaryRecipeFilters({
			tags: [],
			cuisine: '',
			maxTime: null,
			ratingFilter: 'any',
			sort: 'recommended',
			view: 'discover'
		}),
		0
	);
	assert.equal(
		countActiveSecondaryRecipeFilters({
			tags: [],
			cuisine: '',
			maxTime: null,
			ratingFilter: 'any',
			sort: 'title',
			view: 'saved'
		}),
		0
	);
	assert.equal(
		countActiveSecondaryRecipeFilters({
			tags: ['quick', 'weeknight', '  '],
			cuisine: 'Italian',
			maxTime: 30,
			ratingFilter: '4+',
			sort: 'rating',
			view: 'discover'
		}),
		6
	);
	assert.equal(
		countActiveSecondaryRecipeFilters({
			tags: [],
			cuisine: '',
			maxTime: null,
			ratingFilter: 'unrated',
			sort: 'recommended',
			view: 'saved'
		}),
		2
	);
});

test('resolveActiveFilterTabKey prefers active preferred pill and falls back to For you', () => {
	assert.equal(
		resolveActiveFilterTabKey({
			preferred: 'cooked',
			filter: DEFAULT_RECIPE_FILTER,
			pantryOnly: true,
			quickAndEasy: false,
			presets: [],
			cookStatus: 'cooked',
			hideConflictingRecipes: false,
			showHiddenRecipes: false
		}),
		'cooked'
	);
	assert.equal(
		resolveActiveFilterTabKey({
			preferred: 'cooked',
			filter: DEFAULT_RECIPE_FILTER,
			pantryOnly: false,
			quickAndEasy: false,
			presets: [],
			cookStatus: 'all',
			hideConflictingRecipes: false,
			showHiddenRecipes: false
		}),
		DEFAULT_RECIPE_FILTER
	);
});

test('+page.svelte syncs For you with ratingFilter and avoids scrolling .filter-tabs on pill toggle-off', async () => {
	const scrollCalls: Array<{ datasetKey: string; targetKey: string }> = [];
	const hookedSource = injectScriptHook(
		pageSource,
		`globalThis.__mobileFiltersApi = {
			get page() { return page; },
			set page(v) { page = v; },
			get ratingFilter() { return ratingFilter; },
			set ratingFilter(v) { ratingFilter = v; },
			get cookStatus() { return cookStatus; },
			set cookStatus(v) { cookStatus = v; },
			get pantryOnly() { return pantryOnly; },
			set pantryOnly(v) { pantryOnly = v; },
			get pantryReadiness() { return pantryReadiness; },
			set pantryReadiness(v) { pantryReadiness = v; },
			get filter() { return filter; },
			set filter(v) { filter = v; },
			get isPantryFilterActive() { return isPantryFilterActive; },
			get isForYouActive() { return isForYouActive; },
			get activeSecondaryFilterCount() { return activeSecondaryFilterCount; },
			get mobileFiltersOpen() { return mobileFiltersOpen; },
			set mobileFiltersOpen(v) { mobileFiltersOpen = v; },
			get pantryCategory() { return pantryCategory; },
			set pantryCategory(v) { pantryCategory = v; },
			setFilterTabs(el) { filterTabs = el; },
			setPantryTabs(el) { pantryCategoryTabs = el; },
			selectForYouFilter,
			resetRecipeFilters,
			applyRecipeFilterState,
			togglePantryFilter,
			clearPantryFilter,
			applyRecipeBadge,
			toggleCooked() {
				const nextActive = cookStatus !== 'cooked';
				cookStatus = nextActive ? 'cooked' : 'all';
				if (nextActive) {
					requestFilterTabScroll('cooked');
				} else {
					clearFilterTabScroll();
				}
			}
		};`,
		'src/routes/+page.svelte'
	);

	const clientJs = compileSvelteClientScript(hookedSource, 'src/routes/+page.svelte');
	let api: any = null;
	const Page = loadSvelteClientComponent(clientJs, {
		allowlist: createPageModulePreset({
			'#lib/recipe-collection.ts': {
				...recipeCollectionMod,
				scrollActiveFilterTab: (
					_container: unknown,
					options: { datasetKey: string; targetKey: string }
				) => {
					scrollCalls.push({ datasetKey: options.datasetKey, targetKey: options.targetKey });
					return true;
				}
			}
		}),
		onSandbox: (sandbox) => {
			Object.defineProperty(sandbox, '__mobileFiltersApi', {
				configurable: true,
				set(value) {
					api = value;
				},
				get() {
					return api;
				}
			});
		}
	});

	const flushAll = async () => {
		svelteClient.flush();
		await Promise.resolve();
		await Promise.resolve();
		svelteClient.flush();
	};

	const fakeFilterTabs = {
		scrollLeft: 0,
		clientWidth: 358,
		scrollWidth: 720,
		querySelectorAll: () => [],
		getBoundingClientRect: () => ({ left: 0, width: 358 }),
		scrollTo: () => {}
	};
	const fakePantryTabs = {
		scrollLeft: 0,
		clientWidth: 358,
		scrollWidth: 640,
		querySelectorAll: () => [],
		getBoundingClientRect: () => ({ left: 0, width: 358 }),
		scrollTo: () => {}
	};

	const cleanup = svelteClient.effect_root(() => {
		Page({}, {});
	});

	try {
		await flushAll();
		assert.ok(api, 'expected test hook API');

		// 1. Rating filter syncs with isForYouActive and selectForYouFilter
		assert.equal(api.isForYouActive, true);
		assert.equal(api.activeSecondaryFilterCount, 0);

		api.ratingFilter = '4+';
		await flushAll();
		assert.equal(api.isForYouActive, false);
		assert.equal(api.activeSecondaryFilterCount, 1);

		api.selectForYouFilter();
		await flushAll();
		assert.equal(api.ratingFilter, 'any');
		assert.equal(api.isForYouActive, true);
		assert.equal(api.activeSecondaryFilterCount, 0);

		// 2. Bind filterTabs container -> initial scroll to For you
		scrollCalls.length = 0;
		api.setFilterTabs(fakeFilterTabs);
		await flushAll();
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: DEFAULT_RECIPE_FILTER }]);

		// 3. Toggling Cooked ON scrolls to 'cooked'
		scrollCalls.length = 0;
		api.toggleCooked();
		await flushAll();
		assert.equal(api.cookStatus, 'cooked');
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: 'cooked' }]);

		// 4. Toggling Cooked OFF does NOT call scrollActiveFilterTab
		scrollCalls.length = 0;
		api.toggleCooked();
		await flushAll();
		assert.equal(api.cookStatus, 'all');
		assert.deepEqual(scrollCalls, []);

		// 5. Toggling From my pantry ON scrolls, toggling OFF clears pantryReadiness and does NOT scroll
		scrollCalls.length = 0;
		api.togglePantryFilter();
		await flushAll();
		assert.equal(api.pantryOnly, true);
		assert.equal(api.pantryReadiness, 'any');
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: 'From my pantry' }]);

		api.pantryReadiness = 'ready';
		await flushAll();
		assert.equal(api.pantryReadiness, 'ready');

		scrollCalls.length = 0;
		api.togglePantryFilter();
		await flushAll();
		assert.equal(api.pantryOnly, false);
		assert.equal(api.pantryReadiness, 'any');
		assert.deepEqual(scrollCalls, []);

		// 5b. clearPantryFilter clears pantryReadiness when Pantry is deactivated
		api.togglePantryFilter();
		api.pantryReadiness = 'almost';
		await flushAll();
		assert.equal(api.isPantryFilterActive, true);
		assert.equal(api.pantryReadiness, 'almost');

		api.clearPantryFilter();
		await flushAll();
		assert.equal(api.isPantryFilterActive, false);
		assert.equal(api.pantryReadiness, 'any');

		// 5c. selectForYouFilter clears pantryReadiness alongside pantryOnly and ratingFilter
		api.togglePantryFilter();
		api.pantryReadiness = 'ready';
		api.ratingFilter = '4+';
		await flushAll();
		assert.equal(api.isForYouActive, false);

		scrollCalls.length = 0;
		api.selectForYouFilter();
		await flushAll();
		assert.equal(api.pantryOnly, false);
		assert.equal(api.pantryReadiness, 'any');
		assert.equal(api.ratingFilter, 'any');
		assert.equal(api.isForYouActive, true);
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: DEFAULT_RECIPE_FILTER }]);

		// 5d. applyRecipeFilterState applies readiness when Pantry is active, resets when omitted or reset, and strips latent readiness when Pantry is inactive
		api.applyRecipeFilterState({
			...recipeCollectionMod.resetRecipeFilterState(),
			pantryOnly: true,
			pantryReadiness: 'ready'
		});
		await flushAll();
		assert.equal(api.pantryOnly, true);
		assert.equal(api.pantryReadiness, 'ready');

		api.applyRecipeFilterState({
			...recipeCollectionMod.resetRecipeFilterState(),
			filter: 'From my pantry',
			pantryReadiness: 'almost'
		});
		await flushAll();
		assert.equal(api.isPantryFilterActive, true);
		assert.equal(api.pantryReadiness, 'almost');

		// Latent readiness with Pantry inactive must be cleared to 'any'
		api.applyRecipeFilterState({
			...recipeCollectionMod.resetRecipeFilterState(),
			pantryOnly: false,
			pantryReadiness: 'ready'
		});
		await flushAll();
		assert.equal(api.isPantryFilterActive, false);
		assert.equal(api.pantryReadiness, 'any');
		assert.equal(api.isForYouActive, true);

		// Omitting pantryReadiness while Pantry is active resets to 'any'
		api.applyRecipeFilterState({
			...recipeCollectionMod.resetRecipeFilterState(),
			pantryOnly: true,
			pantryReadiness: 'ready'
		});
		await flushAll();
		assert.equal(api.pantryReadiness, 'ready');
		api.applyRecipeFilterState({
			filter: DEFAULT_RECIPE_FILTER,
			query: '',
			showHiddenRecipes: false,
			tags: [],
			cuisine: '',
			pantryOnly: true
		});
		await flushAll();
		assert.equal(api.pantryOnly, true);
		assert.equal(api.pantryReadiness, 'any');

		// 5e. applyRecipeBadge preserves readiness when Pantry is active in browse view and clears it on cross-view transition
		api.pantryReadiness = 'almost';
		await flushAll();
		api.applyRecipeBadge('tag', 'quick', false);
		await flushAll();
		assert.equal(api.pantryOnly, true);
		assert.equal(api.pantryReadiness, 'almost');

		api.page = 'planner';
		await flushAll();
		api.applyRecipeBadge('tag', 'pasta', false);
		await flushAll();
		assert.equal(api.page, 'discover');
		assert.equal(api.pantryOnly, false);
		assert.equal(api.pantryReadiness, 'any');

		// 6. Explicit For you selection scrolls back to For you
		scrollCalls.length = 0;
		api.selectForYouFilter();
		await flushAll();
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: DEFAULT_RECIPE_FILTER }]);

		// 7. Reset filters clears pantryReadiness and scrolls back to For you
		api.togglePantryFilter();
		api.pantryReadiness = 'ready';
		await flushAll();
		scrollCalls.length = 0;
		api.resetRecipeFilters();
		await flushAll();
		assert.equal(api.pantryOnly, false);
		assert.equal(api.pantryReadiness, 'any');
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: DEFAULT_RECIPE_FILTER }]);

		// 8. View change to saved scrolls filter strip
		scrollCalls.length = 0;
		api.page = 'saved';
		await flushAll();
		assert.deepEqual(scrollCalls, [{ datasetKey: 'filter', targetKey: DEFAULT_RECIPE_FILTER }]);

		// 9. pantryCategoryTabs keeps existing scroll behavior on category changes
		scrollCalls.length = 0;
		api.page = 'pantry';
		api.setPantryTabs(fakePantryTabs);
		await flushAll();
		assert.deepEqual(scrollCalls, [{ datasetKey: 'category', targetKey: 'all' }]);

		scrollCalls.length = 0;
		api.pantryCategory = 'Produce';
		await flushAll();
		assert.deepEqual(scrollCalls, [{ datasetKey: 'category', targetKey: 'produce' }]);
	} finally {
		cleanup();
	}
});

test('+page.svelte renders Filters DisclosureButton with aria-controls, badge, and responsive mobile CSS rules', () => {
	const coreModMap = createPageModulePreset({ svelte }, { mode: 'server' });
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(disclosureSource, 'DisclosureButton.svelte'),
		coreModMap
	);
	const ToggleButtonServer = loadSvelteServerComponent(
		compileSvelteServer(toggleSource, 'ToggleButton.svelte'),
		coreModMap
	);

	const hookedSource = injectScriptHook(
		pageSource,
		`globalThis.__ssrSetup?.({
			set mobileFiltersOpen(v) { mobileFiltersOpen = v; },
			set ratingFilter(v) { ratingFilter = v; },
			set selectedCuisine(v) { selectedCuisine = v; }
		});`,
		'src/routes/+page.svelte'
	);
	const serverJs = compileSvelteServer(hookedSource, 'src/routes/+page.svelte');
	let currentSsrSetup: ((api: any) => void) | undefined;
	const PageServer = loadSvelteServerComponent(
		serverJs,
		{
			...coreModMap,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
		},
		{
			__ssrSetup: (api: any) => currentSsrSetup?.(api)
		}
	);

	const renderWith = (setup?: (api: any) => void) => {
		currentSsrSetup = setup;
		try {
			const { body } = render(PageServer, { props: { data: {} } });
			return parseHtml(body);
		} finally {
			currentSsrSetup = undefined;
		}
	};

	const collapsedDoc = renderWith();
	const collapsedIds = assertUniqueIds(collapsedDoc);
	const collapsedBtn = queryAll(
		collapsedDoc,
		(el) => el.tag === 'button' && hasClass(el, 'recipe-filters-toggle')
	)[0];
	assert.ok(collapsedBtn, 'expected .recipe-filters-toggle DisclosureButton');
	assert.equal(collapsedBtn.attrs.get('aria-expanded'), 'false');
	assert.equal(collapsedBtn.attrs.get('aria-controls'), 'recipe-filters-panel');
	assert.equal(accessibleName(collapsedBtn, collapsedIds), 'Filters');
	assert.equal(
		queryAll(collapsedBtn, (el) => hasClass(el, 'recipe-filters-badge')).length,
		0,
		'badge should be hidden when no secondary filters are active'
	);

	const panel = collapsedIds.get('recipe-filters-panel');
	assert.ok(panel, 'expected #recipe-filters-panel target');
	assert.equal(hasClass(panel, 'open'), false);
	assert.ok(collapsedIds.get('recipe-max-time-select'));
	assert.ok(collapsedIds.get('recipe-rating-select'));
	assert.ok(collapsedIds.get('recipe-sort-select'));

	const randomBtn = queryAll(
		collapsedDoc,
		(el) => el.tag === 'button' && hasClass(el, 'recipe-random-button')
	)[0];
	assert.ok(randomBtn, 'expected .recipe-random-button to remain rendered in toolbar');
	assert.equal(
		queryAll(panel, (el) => el.tag === 'button' && hasClass(el, 'recipe-random-button')).length,
		0,
		'Pick random button should stay outside the collapsed #recipe-filters-panel'
	);

	const expandedDoc = renderWith((api) => {
		api.mobileFiltersOpen = true;
		api.ratingFilter = '4+';
		api.selectedCuisine = 'Italian';
	});
	const expandedIds = assertUniqueIds(expandedDoc);
	const expandedBtn = queryAll(
		expandedDoc,
		(el) => el.tag === 'button' && hasClass(el, 'recipe-filters-toggle')
	)[0];
	assert.ok(expandedBtn);
	assert.equal(expandedBtn.attrs.get('aria-expanded'), 'true');
	assert.equal(hasClass(expandedBtn, 'has-active'), true);
	assert.equal(accessibleName(expandedBtn, expandedIds), 'Filters 2 active');
	assert.equal(hasClass(expandedIds.get('recipe-filters-panel')!, 'open'), true);

	// Verify desktop & mobile CSS rules in src/app.css
	const rules = extractCssRuleBlocks(appCss, { expandSelectors: true });
	const desktopToggle = rules.find(
		(rule) => rule.media === null && rule.selector === '.recipe-filters-toggle'
	);
	assert.ok(desktopToggle && /display\s*:\s*none\b/.test(desktopToggle.body));

	const desktopSecondary = rules.find(
		(rule) => rule.media === null && rule.selector === '.recipe-toolbar-secondary'
	);
	assert.ok(desktopSecondary && /display\s*:\s*contents\b/.test(desktopSecondary.body));

	const mobileRules = rules.filter(
		(rule) => rule.media !== null && rule.media.includes('max-width: 650px')
	);
	const mobileToggle = mobileRules.find((rule) => rule.selector === '.recipe-filters-toggle');
	assert.ok(mobileToggle && /min-height\s*:\s*44px\b/.test(mobileToggle.body));
	const mobileCollapsed = mobileRules.find((rule) => rule.selector === '.recipe-toolbar-secondary');
	assert.ok(mobileCollapsed && /display\s*:\s*none\b/.test(mobileCollapsed.body));
	const mobileExpanded = mobileRules.find(
		(rule) => rule.selector === '.recipe-toolbar-secondary.open'
	);
	assert.ok(mobileExpanded && /display\s*:\s*grid\b/.test(mobileExpanded.body));
});

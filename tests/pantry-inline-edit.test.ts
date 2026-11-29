import assert from 'node:assert/strict';
import test from 'node:test';
import * as dataMod from '../src/lib/data.ts';
import * as domainMod from '../src/lib/domain.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import { mountReactiveScript, renderComponent } from './helpers/svelte-harness.ts';

type PantryTestApi = {
	kitchen: AppState;
	page: string;
	filter: string;
	readonly recipes: Recipe[];
	readonly availablePantryNames: Set<string>;
	pantryQuery: string;
	pantryCategory: string;
	readonly pantryCategories: Array<{ key: string; label: string; count: number }>;
	pantryDraft: PantryDraft | null;
	readonly pantryCategoryOverflow: { left: boolean; right: boolean };
	setPantryCategoryTabs: (el: HTMLDivElement | null) => void;
	syncPantryCategoryOverflow: () => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<void>;
	cancelPantryEdit: () => Promise<void>;
	handlePantryInputKeydown: (event: KeyboardEvent) => void;
};

const PANTRY_REACTIVE_SCRIPT = `
	import { tick } from 'svelte';
	import { createInitialState } from '#lib/data.ts';
	import { rankPantryRecipes, rankRecipes } from '#lib/discovery.ts';
	import { normalizeName } from '#lib/domain.ts';
	import {
		createPantryEditController,
		expiryStatus,
		listPantryCategories,
		type PantryDraft
	} from '#lib/kitchen-workflows.ts';
	import { prefersReducedMotion } from '#lib/motion.ts';
	import {
		DEFAULT_RECIPE_FILTER,
		filterTabsOverflow,
		scrollActiveFilterTabIntoView
	} from '#lib/recipe-collection.ts';
	import type { AppState } from '#lib/types.ts';

	const PANTRY_FILTER = 'From my pantry';
	let kitchen = $state<AppState>(createInitialState());
	let page = $state('discover');
	let filter = $state(DEFAULT_RECIPE_FILTER);
	let query = $state('');
	let showHiddenRecipes = $state(false);
	let pantryQuery = $state('');
	let pantryCategory = $state('all');
	let pantryDraft = $state<PantryDraft | null>(null);
	let pantryCategoryTabs = $state<HTMLDivElement | null>(null);
	let pantryCategoryOverflow = $state({ left: false, right: false });

	let pantryCategories = $derived(listPantryCategories(kitchen.pantry, pantryCategory));

	let availablePantryNames = $derived(
		new Set(
			kitchen.pantry
				.filter(
					(item) =>
						Number.isFinite(item.quantity) &&
						item.quantity > 0 &&
						expiryStatus(item.expires) !== 'expired' &&
						!(Boolean(item.expires?.trim()) && expiryStatus(item.expires) === 'unknown')
				)
				.map((item) => normalizeName(item.name))
				.filter(Boolean)
		)
	);

	let recipes = $derived.by(() => {
		const matches = kitchen.recipes.filter(
			(r) =>
				(page !== 'saved' || r.saved) &&
				(showHiddenRecipes || !r.hidden) &&
				(!query ||
					\`\${r.title} \${r.cuisine} \${r.tags.join(' ')}\`
						.toLowerCase()
						.includes(query.toLowerCase()))
		);
		if (filter === PANTRY_FILTER) {
			return rankPantryRecipes(matches, kitchen.pantry, kitchen.preferences);
		}
		return filter === 'For you'
			? rankRecipes(matches, kitchen.pantry, kitchen.preferences)
			: matches.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
	});

	function syncPantryCategoryOverflow() {
		if (!pantryCategoryTabs) {
			pantryCategoryOverflow = { left: false, right: false };
			return;
		}
		pantryCategoryOverflow = filterTabsOverflow({
			scrollLeft: pantryCategoryTabs.scrollLeft,
			clientWidth: pantryCategoryTabs.clientWidth,
			scrollWidth: pantryCategoryTabs.scrollWidth
		});
	}

	$effect(() => {
		const currentCategory = pantryCategory;
		const _categories = pantryCategories;
		const container = pantryCategoryTabs;
		if (!container) return;
		void _categories;
		let cancelled = false;
		void tick().then(() => {
			if (cancelled || pantryCategoryTabs !== container) return;
			pantryCategoryOverflow = scrollActiveFilterTabIntoView(
				container,
				currentCategory,
				prefersReducedMotion()
			);
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		if (pantryDraft && !kitchen.pantry.some((item) => item.id === pantryDraft?.id)) {
			pantryDraft = null;
		}
	});

	const editController = createPantryEditController({
		getPantry: () => kitchen.pantry,
		setPantry: (next) => {
			kitchen.pantry = next;
		},
		getDraft: () => pantryDraft,
		setDraft: (next) => {
			pantryDraft = next;
		},
		afterStateChange: () => tick()
	});

	(globalThis as any).__exposeHarness({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		get recipes() { return recipes; },
		get availablePantryNames() { return availablePantryNames; },
		get pantryQuery() { return pantryQuery; },
		set pantryQuery(value: string) { pantryQuery = value; },
		get pantryCategory() { return pantryCategory; },
		set pantryCategory(value: string) { pantryCategory = value; },
		get pantryCategories() { return pantryCategories; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		get pantryCategoryOverflow() { return { left: pantryCategoryOverflow.left, right: pantryCategoryOverflow.right }; },
		setPantryCategoryTabs: (el: HTMLDivElement | null) => { pantryCategoryTabs = el; },
		syncPantryCategoryOverflow,
		startPantryEdit: editController.startPantryEdit,
		savePantryEdit: editController.savePantryEdit,
		cancelPantryEdit: editController.cancelPantryEdit,
		handlePantryInputKeydown: editController.handlePantryInputKeydown
	});
`;

function createPantryHarness() {
	const focusedSelectors: string[] = [];
	const mounted = mountReactiveScript<PantryTestApi>(PANTRY_REACTIVE_SCRIPT, {
		filename: 'pantry-inline-edit-harness.svelte',
		extraGlobals: {
			document: {
				documentElement: {
					dataset: {},
					classList: { toggle: () => {} }
				},
				fonts: { ready: Promise.resolve() },
				querySelector: (selector: string) => ({
					focus: () => focusedSelectors.push(selector)
				}),
				createElement: () => ({ click: () => {} })
			}
		}
	});
	const api = new Proxy(mounted.api, {
		get(target, prop, receiver) {
			const val = Reflect.get(target, prop, receiver);
			if (prop === 'pantryCategoryOverflow' && val && typeof val === 'object') {
				return {
					left: (val as { left: boolean }).left,
					right: (val as { right: boolean }).right
				};
			}
			return val;
		}
	});
	return { api, focusedSelectors, dispose: mounted.dispose };
}

test('PantryView.svelte renders inline name input, search clear button, and category count pills cleanly', () => {
	const rendered = renderComponent('#lib/components/PantryView.svelte', {
		pantry: [
			{ id: 'beans-row', name: 'Black beans', quantity: 2, unit: 'can', category: 'Canned goods' }
		],
		pantryQuery: 'beans',
		pantryDraft: {
			id: 'beans-row',
			name: 'Black beans',
			quantity: 2,
			unit: 'can',
			category: 'Canned goods',
			expires: ''
		}
	});
	assert.match(rendered.html, /pantry-name-input/);
	assert.match(rendered.html, /Clear search/);
	assert.match(rendered.html, /filter-tabs-scroll/);
});

test('switching pantry edit rows auto-saves name and fields, promotes sample status on rename, and updates recipe matches', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'beans-row',
				name: '15-oz cans black beans',
				quantity: 2,
				unit: 'can',
				category: 'Canned goods',
				sample: true
			},
			{
				id: 'oil-row',
				name: 'Olive oil',
				quantity: 4,
				unit: 'tbsp',
				category: 'Oils',
				sample: true
			}
		];
		base.recipes = [
			{
				id: 'black-bean-tacos',
				title: 'Black Bean Tacos',
				description: 'Quick tacos.',
				image: '',
				time: 20,
				servings: 2,
				difficulty: 'Easy',
				cuisine: 'Mexican',
				tags: ['Quick'],
				ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }],
				steps: ['Warm beans and serve.'],
				nutrition: {
					calories: 320,
					fat: 8,
					saturatedFat: 1,
					sodium: 420,
					carbs: 48,
					fiber: 11,
					sugar: 2,
					protein: 14
				}
			}
		];
		api.kitchen = base;
		api.page = 'pantry';
		api.filter = 'From my pantry';

		assert.equal(api.availablePantryNames.has(domainMod.normalizeName('black beans')), false);
		assert.equal(api.recipes.length, 0);

		// Open row A, rename to 'black beans', clear quantity (should retain 2), and switch directly to row B
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		assert.equal(api.pantryDraft?.id, 'beans-row');
		assert.equal(api.pantryDraft?.name, '15-oz cans black beans');
		assert.ok(focusedSelectors.includes('.pantry-row.editing .pantry-name-input'));

		api.pantryDraft!.name = '  black beans  ';
		api.pantryDraft!.quantity = '';
		api.pantryDraft!.unit = 'cans';
		api.pantryDraft!.category = 'Legumes';
		api.pantryDraft!.expires = '2027-03-15';

		await api.startPantryEdit(api.kitchen.pantry[1]!);

		// Row A is saved, promoted out of sample status, and matches recipes; row B is now active
		const savedBeans = api.kitchen.pantry.find((item) => item.id === 'beans-row')!;
		assert.equal(savedBeans.name, 'black beans');
		assert.equal(savedBeans.quantity, 2);
		assert.equal(savedBeans.unit, 'cans');
		assert.equal(savedBeans.category, 'Legumes');
		assert.equal(savedBeans.expires, '2027-03-15');
		assert.equal(savedBeans.sample, undefined);
		assert.equal(api.availablePantryNames.has(domainMod.normalizeName('black beans')), true);
		assert.equal(api.recipes.length, 1);
		assert.equal(api.pantryDraft?.id, 'oil-row');

		// Unchanged row B switched back to row A preserves sample: true
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		const untouchedOil = api.kitchen.pantry.find((item) => item.id === 'oil-row')!;
		assert.equal(untouchedOil.sample, true);
	} finally {
		harness.dispose();
	}
});

test('blank quantity preserves prior stock, explicit 0 depletes stock, and Cancel/Escape roll back active-row edits', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'yogurt',
				name: 'Greek yogurt',
				quantity: 3,
				unit: 'cups',
				category: 'Dairy'
			}
		];
		api.kitchen = base;
		api.page = 'pantry';

		// 1. Blank quantity + blank name fall back to existing quantity (3) and name ('Greek yogurt')
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = '   ';
		api.pantryDraft!.quantity = null;
		await api.savePantryEdit();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 2. Cancel rolls back unsaved edits on active row
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = 'Plain kefir';
		api.pantryDraft!.quantity = 9;
		await api.cancelPantryEdit();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 3. Escape key inside pantry edit input rolls back unsaved edits
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = 'Sour cream';
		api.pantryDraft!.quantity = 1;
		let prevented = false;
		let stopped = false;
		api.handlePantryInputKeydown({
			key: 'Escape',
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {
				stopped = true;
			}
		} as unknown as KeyboardEvent);
		assert.equal(prevented, true);
		assert.equal(stopped, true);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 4. Explicit '0' saves 0 so the row is marked Depleted
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
	} finally {
		harness.dispose();
	}
});

test('syncPantryCategoryOverflow updates left/right cues and auto-scrolls active category pill into view', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{ id: '1', name: 'Apples', quantity: 4, unit: 'each', category: 'Produce' },
			{ id: '2', name: 'Milk', quantity: 1, unit: 'qt', category: 'Dairy & eggs' },
			{ id: '3', name: 'Rice', quantity: 2, unit: 'cups', category: 'Grains' },
			{ id: '4', name: 'Cumin', quantity: 1, unit: 'jar', category: 'Spices' }
		];
		api.kitchen = base;
		api.page = 'pantry';

		let scrollLeft = 0;
		const spicesPill = {
			dataset: { category: 'spices' },
			getBoundingClientRect: () => ({ left: 420, width: 90 })
		};
		const mockTabs = {
			get scrollLeft() {
				return scrollLeft;
			},
			clientWidth: 340,
			scrollWidth: 620,
			getBoundingClientRect: () => ({ left: 0, width: 340 }),
			querySelectorAll: () => [spicesPill],
			scrollTo: ({ left }: { left: number }) => {
				scrollLeft = left;
			}
		} as unknown as HTMLDivElement;

		api.setPantryCategoryTabs(mockTabs);
		api.syncPantryCategoryOverflow();
		assert.deepEqual(api.pantryCategoryOverflow, { left: false, right: true });

		// Selecting 'Spices' auto-scrolls the container and updates overflow cues
		api.pantryCategory = 'Spices';
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.ok(scrollLeft > 0, 'expected active category pill to scroll into view');
		assert.equal(api.pantryCategoryOverflow.left, true);

		// Scrolling to the end clears the right fade while keeping the left fade
		scrollLeft = 280;
		api.syncPantryCategoryOverflow();
		assert.deepEqual(api.pantryCategoryOverflow, { left: true, right: false });
	} finally {
		harness.dispose();
	}
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { render } from 'svelte/server';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as dataMod from '../src/lib/data.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import type { PantryDraft, PantryStockFilter } from '../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	defaultMotionStub,
	iconProxy,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

const hookedPageSource = injectScriptHook(
	readRepoFile('src/routes/+page.svelte'),
	`
	(globalThis as any).__onPantryTestInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		get recipes() { return recipes; },
		get availablePantryNames() {
			return new Set(Array.from(usablePantryIndex.keys(), (key) => key.split('\u0000')[0]));
		},
		get pantryQuery() { return pantryQuery; },
		set pantryQuery(value: string) { pantryQuery = value; },
		get pantryCategory() { return pantryCategory; },
		set pantryCategory(value: string) { pantryCategory = value; },
		get pantryLocation() { return pantryLocation; },
		set pantryLocation(value: string) { pantryLocation = value; },
		get pantrySort() { return pantrySort; },
		set pantrySort(value: PantrySort) { pantrySort = value; },
		get pantryStock() { return pantryStock; },
		set pantryStock(value: PantryStockFilter) { pantryStock = value; },
		get shoppingStoreFilter() { return shoppingStoreFilter; },
		set shoppingStoreFilter(value: string) { shoppingStoreFilter = value; },
		get pantryCategories() { return pantryCategories; },
		get pantryLocations() { return pantryLocations; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		get pantryCategoryOverflow() { return pantryCategoryOverflow; },
		get selectingPantry() { return selectingPantry; },
		set selectingPantry(value: boolean) { selectingPantry = value; },
		get selectedPantryIds() { return selectedPantryIds; },
		set selectedPantryIds(value: Record<string, boolean>) { selectedPantryIds = value; },
		get batchPantryCategoryMenuOpen() { return batchPantryCategoryMenuOpen; },
		set batchPantryCategoryMenuOpen(value: boolean) { batchPantryCategoryMenuOpen = value; },
		setPantryCategoryTabs: (el: HTMLDivElement | null) => { pantryCategoryTabs = el; },
		syncPantryCategoryOverflow,
		startPantryEdit,
		savePantryEdit,
		cancelPantryEdit,
		adjustPantryQuantity,
		togglePantryStock,
		removePantryItem,
		clearDepletedPantryItems,
		restockExpiredPantryItemsHandler,
		restockLowStockPantryItemsHandler,
		discardExpiredPantryItemsHandler,
		batchRestockPantryItems,
		batchRecategorizePantryItems,
		batchSetPantryItemsStock,
		batchDeletePantryItems,
		handleWindowKeydown,
		get toast() { return statusStore.state.toast; },
		shoppingFor,
		handlePantryInputKeydown: (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				void cancelPantryEdit();
			} else if (event.key === 'Enter') {
				event.preventDefault();
				void savePantryEdit();
			}
		}
	});
`,
	'src/routes/+page.svelte'
);
const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

type PantryTestApi = {
	kitchen: AppState;
	page: string;
	filter: string;
	readonly recipes: Recipe[];
	readonly availablePantryNames: Set<string>;
	pantryQuery: string;
	pantryCategory: string;
	pantryLocation: string;
	pantrySort: workflowsMod.PantrySort;
	pantryStock: PantryStockFilter;
	shoppingStoreFilter: string;
	readonly pantryCategories: Array<{ key: string; label: string; count: number }>;
	readonly pantryLocations: Array<{ key: string; label: string; count: number }>;
	pantryDraft: PantryDraft | null;
	readonly pantryCategoryOverflow: { left: boolean; right: boolean };
	selectingPantry: boolean;
	selectedPantryIds: Record<string, boolean>;
	batchPantryCategoryMenuOpen: boolean;
	setPantryCategoryTabs: (el: HTMLDivElement | null) => void;
	syncPantryCategoryOverflow: () => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<boolean>;
	cancelPantryEdit: () => Promise<void>;
	adjustPantryQuantity: (item: AppState['pantry'][number], delta: number) => Promise<void>;
	togglePantryStock: (item: AppState['pantry'][number]) => Promise<void>;
	removePantryItem: (item: AppState['pantry'][number]) => void;
	clearDepletedPantryItems: () => void;
	restockExpiredPantryItemsHandler: (selectedIds?: string[]) => Promise<void>;
	restockLowStockPantryItemsHandler: (selectedIds?: string[]) => Promise<void>;
	discardExpiredPantryItemsHandler: (selectedIds?: string[]) => Promise<void>;
	batchRestockPantryItems: (selectedIds: string[]) => Promise<void>;
	batchRecategorizePantryItems: (selectedIds: string[], category: string) => Promise<void>;
	batchSetPantryItemsStock: (selectedIds: string[], inStock: boolean) => Promise<void>;
	batchDeletePantryItems: (selectedIds: string[]) => Promise<void>;
	handleWindowKeydown: (event: KeyboardEvent) => void;
	readonly toast: { message: string; undo?: () => void } | null;
	shoppingFor: (
		items: Recipe[],
		meals: AppState['meals'] | undefined,
		sourceKey: string,
		now?: Date
	) => void;
	handlePantryInputKeydown: (event: KeyboardEvent) => void;
};

function createPantryHarness(workflowsOverride?: typeof workflowsMod) {
	let api!: PantryTestApi;
	const focusedSelectors: string[] = [];

	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({
			svelte,
			'svelte/animate': svelteAnimate,
			...(workflowsOverride ? { '#lib/kitchen-workflows.ts': workflowsOverride } : {}),
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			}
		}),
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
			AbortSignal,
			CSS: { escape: (value: string) => value },
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: makeMemoryStorage(),
			navigator: { onLine: true },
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
			},
			window: {
				location: { assign: () => {}, reload: () => {} },
				scrollTo: () => {},
				addEventListener: () => {},
				removeEventListener: () => {}
			},
			fetch: async () =>
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				}),
			__onPantryTestInit: (instance: PantryTestApi) => {
				api = instance;
			}
		},
		label: 'src/routes/+page.svelte'
	});
	const dispose = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	return { api, focusedSelectors, dispose };
}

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

		const currentDraft = () => api.pantryDraft;

		// 1. Blank quantity falls back to existing stock; the name remains required.
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = '   ';
		api.pantryDraft!.quantity = null;
		await api.savePantryEdit();
		assert.ok(currentDraft());
		api.pantryDraft!.name = 'Greek yogurt';
		await api.savePantryEdit();
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 2. Cancel rolls back unsaved edits on active row
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = 'Plain kefir';
		api.pantryDraft!.quantity = 9;
		await api.cancelPantryEdit();
		assert.equal(currentDraft(), null);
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

		// 4. Explicit '0' saves 0 so the row is marked Depleted while preserving the prior positive 3-cup baseline
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal(api.kitchen.pantry[0]!.restockQuantity, 3);

		// 5. Updating quantity to a new positive value updates restockQuantity, and incompatible unit on 0 clears stale baseline
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '500';
		api.pantryDraft!.unit = 'g';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 500);
		assert.equal(api.kitchen.pantry[0]!.restockQuantity, 500);

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		api.pantryDraft!.unit = 'kg';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal(api.kitchen.pantry[0]!.restockQuantity, 0.5);

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		api.pantryDraft!.unit = 'tub';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal('restockQuantity' in api.kitchen.pantry[0]!, false);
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

test('inline pantry edits, lot deletions, and depleted clears retire checked rows on positive stock increases and sync active meal and recipe:* scopes while skipping checked-only historical scopes', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const risotto: Recipe = {
			...structuredClone(dataMod.seedRecipes[0]!),
			id: 'risotto',
			title: 'Mushroom Risotto',
			servings: 2,
			ingredients: [
				{ name: 'arborio rice', quantity: 2, unit: 'cup' },
				{ name: 'broth', quantity: 4, unit: 'cup' }
			],
			saved: true
		};
		const archivedSoup: Recipe = {
			...structuredClone(dataMod.seedRecipes[0]!),
			id: 'archived-soup',
			title: 'Archived Soup',
			servings: 2,
			ingredients: [{ name: 'arborio rice', quantity: 3, unit: 'cup' }],
			saved: true
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [risotto, archivedSoup],
			pantry: [
				{ id: 'p-rice', name: 'arborio rice', quantity: 0.5, unit: 'cup', category: 'Grains' },
				{ id: 'p-broth', name: 'broth', quantity: 4, unit: 'cup', category: 'Canned & jarred' }
			],
			meals: [
				{
					id: 'm-risotto',
					date: '2099-12-09',
					slot: 'Dinner',
					recipeId: 'risotto',
					servings: 2
				}
			],
			shopping: [
				{
					id: 'checked-week-rice',
					name: 'arborio rice',
					quantity: 1,
					unit: 'cup',
					checked: true,
					sourceKey: 'week:2099-12-07'
				},
				{
					id: 'unchecked-week-rice',
					name: 'arborio rice',
					quantity: 0.5,
					unit: 'cup',
					checked: false,
					sourceKey: 'week:2099-12-07'
				},
				{
					id: 'checked-rec-rice',
					name: 'arborio rice',
					quantity: 1,
					unit: 'cup',
					checked: true,
					sourceKey: 'recipe:risotto'
				},
				{
					id: 'unchecked-rec-rice',
					name: 'arborio rice',
					quantity: 0.5,
					unit: 'cup',
					checked: false,
					sourceKey: 'recipe:risotto'
				},
				// Checked-only historical scopes must remain archived across pantry mutations
				{
					id: 'hist-recipe-checked',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: 'recipe:archived-soup'
				},
				{
					id: 'hist-week-checked',
					name: 'onion',
					quantity: 1,
					unit: 'each',
					checked: true,
					sourceKey: 'week:2025-05-05'
				},
				{
					id: 'hist-range-checked',
					name: 'celery',
					quantity: 1,
					unit: 'bunch',
					checked: true,
					sourceKey: 'range:2025-05-12..2025-05-15'
				}
			]
		};

		// 1. Positive inline pantry edit (+1.5 cup -> 2.0 cup) retires 1 cup checked rows per scope and clears unchecked rice in both week and recipe:risotto scopes
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = 2;
		assert.equal(await api.savePantryEdit(false), true);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-week-rice'),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-rec-rice'),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === 'week:2099-12-07' && !item.checked),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === 'recipe:risotto' && !item.checked),
			false
		);

		// 2. Depleting rice to 0 and calling clearDepletedPantryItems restores 2-cup deficits in both active scopes while keeping checked-only historical scopes untouched
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = 0;
		assert.equal(await api.savePantryEdit(false), true);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'week:2099-12-07' && item.name === 'arborio rice'
			)?.quantity,
			2
		);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'recipe:risotto' && item.name === 'arborio rice'
			)?.quantity,
			2
		);

		api.clearDepletedPantryItems();
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'p-rice'),
			false
		);

		// 3. Deleting broth lot via removePantryItem immediately adds 4 cups broth to both active week and recipe:risotto scopes
		api.removePantryItem(api.kitchen.pantry.find((item) => item.id === 'p-broth')!);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'week:2099-12-07' && item.name === 'broth' && !item.checked
			)?.quantity,
			4
		);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'recipe:risotto' && item.name === 'broth' && !item.checked
			)?.quantity,
			4
		);

		// Checked-only historical recipe:*, week:*, and range:* scopes never sprouted unchecked rows
		assert.deepEqual(
			api.kitchen.shopping
				.filter((item) => item.sourceKey === 'recipe:archived-soup')
				.map((item) => item.id),
			['hist-recipe-checked']
		);
		assert.deepEqual(
			api.kitchen.shopping
				.filter((item) => item.sourceKey === 'week:2025-05-05')
				.map((item) => item.id),
			['hist-week-checked']
		);
		assert.deepEqual(
			api.kitchen.shopping
				.filter((item) => item.sourceKey === 'range:2025-05-12..2025-05-15')
				.map((item) => item.id),
			['hist-range-checked']
		);
	} finally {
		harness.dispose();
	}
});

test('expired pantry restock and discard handlers support undo, stale-edit guard, scope refresh, and focus handoff', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'exp-yogurt',
				name: 'Greek yogurt',
				quantity: 1,
				unit: 'tub',
				category: 'Dairy & eggs',
				expires: '2020-01-01'
			},
			{
				id: 'exp-spinach',
				name: 'Baby spinach',
				quantity: 1,
				unit: 'bag',
				category: 'Produce',
				expires: '2020-01-02'
			},
			{
				id: 'fresh-rice',
				name: 'Jasmine rice',
				quantity: 2,
				unit: 'cup',
				category: 'Grains'
			}
		];
		api.kitchen = base;
		api.page = 'pantry';

		// 1. Single-row Discard & restock moves Greek yogurt to shopping and hands focus to next surviving row (fresh-rice in category sort: Dairy & eggs -> Grains -> Produce)
		focusedSelectors.length = 0;
		await api.restockExpiredPantryItemsHandler(['exp-yogurt']);
		assert.deepEqual(
			api.kitchen.pantry.map((item) => item.id),
			['exp-spinach', 'fresh-rice']
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.name === 'Greek yogurt' && item.quantity === 1),
			true
		);
		assert.ok(
			focusedSelectors.some((selector) => selector.includes('fresh-rice')),
			`expected focus handoff to next surviving row fresh-rice, got ${JSON.stringify(focusedSelectors)}`
		);
		assert.match(
			api.toast?.message ?? '',
			/Discarded Greek yogurt and added to your shopping list/
		);

		// 2. Undo restores both pantry and shopping list
		api.toast?.undo?.();
		assert.deepEqual(
			api.kitchen.pantry.map((item) => item.id),
			['exp-yogurt', 'exp-spinach', 'fresh-rice']
		);
		assert.equal(api.kitchen.shopping.length, 0);

		// 3. Bulk Discard expired items removes both expired lots and keeps fresh lot; undo restores; stale edit blocks undo
		focusedSelectors.length = 0;
		await api.discardExpiredPantryItemsHandler();
		assert.deepEqual(
			api.kitchen.pantry.map((item) => item.id),
			['fresh-rice']
		);
		assert.match(api.toast?.message ?? '', /Discarded 2 expired items/);
		const staleUndo = api.toast?.undo;
		assert.ok(staleUndo);

		// Mutate pantry before clicking Undo -> stale warning shown instead of overwriting newer edit
		api.kitchen.pantry = [
			...api.kitchen.pantry,
			{ id: 'new-oats', name: 'Oats', quantity: 1, unit: 'box', category: 'Grains' }
		];
		staleUndo();
		assert.deepEqual(
			api.kitchen.pantry.map((item) => item.id),
			['fresh-rice', 'new-oats']
		);
		assert.match(api.toast?.message ?? '', /Your kitchen changed again/);
	} finally {
		harness.dispose();
	}
});

test('PantryView SSR renders expired summary count, bulk expired actions, and per-row Discard & restock buttons alongside steppers and stock toggles', () => {
	const ToggleButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ToggleButton.svelte'),
			'src/lib/components/ToggleButton.svelte'
		),
		{ '#lib/focus.ts': focusMod },
		{},
		'ToggleButton.svelte'
	);
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/DisclosureButton.svelte'),
			'src/lib/components/DisclosureButton.svelte'
		),
		{},
		{},
		'DisclosureButton.svelte'
	);
	const PantryViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/PantryView.svelte'),
			'src/lib/components/PantryView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/kitchen-workflows.ts': workflowsMod,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/recipe-collection.ts': recipeCollectionMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
		},
		{},
		'PantryView.svelte'
	);

	const now = new Date(2026, 11, 8, 12);
	const withExpiredHtml = render(PantryViewServer, {
		props: {
			pantry: [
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
					quantity: 1,
					unit: 'can',
					category: 'Canned goods'
				}
			],
			now,
			hasSampleRecords: false,
			scanBusy: false,
			busy: false,
			voiceBusy: false,
			onAddIngredients: () => {},
			onRestock: () => {},
			onRestockExpired: () => {},
			onDiscardExpired: () => {},
			onRemoveItem: () => {},
			onClearDepleted: () => {},
			onResetFilters: () => {},
			onFreshKitchen: () => {},
			onScanClick: () => {},
			onDictate: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;

	assert.match(withExpiredHtml, /<b>2<\/b> expired/);
	assert.match(withExpiredHtml, /class="[^"]*expired-actions[^"]*"/);
	assert.match(withExpiredHtml, /Restock expired items<\/button>/);
	assert.match(withExpiredHtml, /Discard expired items<\/button>/);
	assert.match(
		withExpiredHtml,
		/data-pantry-restock="exp-1"[^>]*aria-label="Discard &amp; restock Greek yogurt, expires 2026-12-03"[^>]*>.*Discard &amp; restock<\/button>/
	);
	assert.match(
		withExpiredHtml,
		/data-pantry-dec="exp-1"[^>]*aria-label="Decrease Greek yogurt by 1 tub, expires 2026-12-03"[^>]*title="Decrease Greek yogurt by 1 tub, expires 2026-12-03"/
	);
	assert.match(
		withExpiredHtml,
		/data-pantry-inc="exp-1"[^>]*aria-label="Increase Greek yogurt by 1 tub, expires 2026-12-03"[^>]*title="Increase Greek yogurt by 1 tub, expires 2026-12-03"/
	);
	assert.match(
		withExpiredHtml,
		/data-pantry-stock-toggle="exp-1"[^>]*aria-pressed="true"[^>]*aria-label="In stock Greek yogurt, expires 2026-12-03"[^>]*>In stock<\/button>/
	);
	assert.match(
		withExpiredHtml,
		/data-pantry-restock="exp-2"[^>]*aria-label="Discard &amp; restock Baby spinach, expires 2026-12-04"[^>]*>.*Discard &amp; restock<\/button>/
	);
	assert.doesNotMatch(withExpiredHtml, /data-pantry-restock="fresh-1"/);

	const noExpiredHtml = render(PantryViewServer, {
		props: {
			pantry: [
				{
					id: 'fresh-1',
					name: 'Chickpeas',
					quantity: 1,
					unit: 'can',
					category: 'Canned goods'
				}
			],
			now,
			hasSampleRecords: false,
			scanBusy: false,
			busy: false,
			voiceBusy: false,
			onAddIngredients: () => {},
			onRestock: () => {},
			onRestockExpired: () => {},
			onDiscardExpired: () => {},
			onRemoveItem: () => {},
			onClearDepleted: () => {},
			onResetFilters: () => {},
			onFreshKitchen: () => {},
			onScanClick: () => {},
			onDictate: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;

	assert.doesNotMatch(noExpiredHtml, /expired-actions/);
	assert.doesNotMatch(noExpiredHtml, /Restock expired items/);
	assert.doesNotMatch(noExpiredHtml, /Discard expired items/);
});

test('inline pantry steppers and stock toggle commit active drafts, sync shopping scopes, and hand off focus when filters hide a row', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		const risotto: Recipe = {
			...structuredClone(dataMod.seedRecipes[0]!),
			id: 'risotto',
			title: 'Mushroom Risotto',
			servings: 2,
			ingredients: [{ name: 'arborio rice', quantity: 2, unit: 'cup' }],
			saved: true
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [risotto],
			pantry: [
				{
					id: 'p-rice',
					name: 'arborio rice',
					quantity: 0.5,
					unit: 'cup',
					category: 'Grains',
					sample: true
				},
				{
					id: 'p-broth',
					name: 'broth',
					quantity: 2,
					unit: 'cup',
					category: 'Grains',
					sample: true
				}
			],
			shopping: [
				{
					id: 'checked-rec-rice',
					name: 'arborio rice',
					quantity: 1,
					unit: 'cup',
					checked: true,
					sourceKey: 'recipe:risotto'
				},
				{
					id: 'unchecked-rec-rice',
					name: 'arborio rice',
					quantity: 0.5,
					unit: 'cup',
					checked: false,
					sourceKey: 'recipe:risotto'
				}
			]
		};
		api.page = 'pantry';
		api.pantryStock = 'in-stock';

		// Open draft on broth, then step rice up by +1: broth draft auto-commits and rice promotes + retires checked shopping row
		await api.startPantryEdit(api.kitchen.pantry[1]!);
		api.pantryDraft!.quantity = 3;
		await api.adjustPantryQuantity(api.kitchen.pantry[0]!, 1);

		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-broth')?.quantity, 3);
		const riceAfterInc = api.kitchen.pantry.find((item) => item.id === 'p-rice')!;
		assert.equal(riceAfterInc.quantity, 1.5);
		assert.equal(riceAfterInc.restockQuantity, 1.5);
		assert.equal(riceAfterInc.sample, undefined);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-rec-rice'),
			false
		);

		// Toggle rice out of stock while `In stock` filter is active: preserves 1.5 baseline, restores shopping deficit, and focuses surviving broth row
		focusedSelectors.length = 0;
		await api.togglePantryStock(riceAfterInc);
		const riceOut = api.kitchen.pantry.find((item) => item.id === 'p-rice')!;
		assert.equal(riceOut.quantity, 0);
		assert.equal(riceOut.restockQuantity, 1.5);
		assert.equal(
			api.kitchen.shopping.find(
				(item) =>
					item.sourceKey === 'recipe:risotto' && item.name === 'arborio rice' && !item.checked
			)?.quantity,
			2
		);
		assert.ok(
			focusedSelectors.includes('.pantry-row:not([inert]) [data-pantry-stock-toggle="p-broth"]'),
			`expected focus handoff to surviving broth row, got: ${JSON.stringify(focusedSelectors)}`
		);

		// Toggle rice back in stock: restores saved 1.5 baseline
		api.pantryStock = 'out-of-stock';
		focusedSelectors.length = 0;
		await api.togglePantryStock(riceOut);
		const riceRestored = api.kitchen.pantry.find((item) => item.id === 'p-rice')!;
		assert.equal(riceRestored.quantity, 1.5);
		assert.equal(riceRestored.restockQuantity, 1.5);
		assert.ok(
			focusedSelectors.includes('[data-pantry-reset-filters]'),
			`expected empty-filter fallback focus when last out-of-stock row is refilled, got: ${JSON.stringify(focusedSelectors)}`
		);
	} finally {
		harness.dispose();
	}
});

test('stepping or toggling an expired pantry item to zero removes it from expired-in-stock actions and refilling clears the stale date with undo', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'exp-yogurt',
					name: 'Greek yogurt',
					quantity: 1,
					unit: 'tub',
					category: 'Dairy & eggs',
					expires: '2020-01-01'
				},
				{
					id: 'exp-spinach',
					name: 'Baby spinach',
					quantity: 1,
					unit: 'bag',
					category: 'Produce',
					expires: '2020-01-02'
				}
			],
			shopping: [
				{
					id: 'shop-yogurt',
					name: 'Greek yogurt',
					quantity: 1,
					unit: 'tub',
					checked: true
				}
			]
		};
		api.page = 'pantry';

		// Step Greek yogurt down to 0: preserves restockQuantity and expires, and excludes it from bulk expired discard
		await api.adjustPantryQuantity(api.kitchen.pantry[0]!, -1);
		const depletedYogurt = api.kitchen.pantry.find((item) => item.id === 'exp-yogurt');
		assert.equal(depletedYogurt?.quantity, 0);
		assert.equal(depletedYogurt?.restockQuantity, 1);
		assert.equal(depletedYogurt?.expires, '2020-01-01');

		await api.discardExpiredPantryItemsHandler();
		assert.deepEqual(
			api.kitchen.pantry.map((item) => item.id),
			['exp-yogurt']
		);

		// Toggle Greek yogurt back in stock: restores quantity 1, clears stale expired date, retires checked shopping row, and excludes it from expired restock
		await api.togglePantryStock(api.kitchen.pantry[0]!);
		assert.equal(api.kitchen.pantry[0]?.quantity, 1);
		assert.equal(api.kitchen.pantry[0]?.expires, undefined);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'shop-yogurt'),
			false
		);
		assert.equal(api.availablePantryNames.has('greek yogurt'), true);
		assert.ok(api.toast?.undo, 'expected undoable toast when refilling clears an expired date');

		await api.restockExpiredPantryItemsHandler(['exp-yogurt']);
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.kitchen.pantry[0]?.id, 'exp-yogurt');

		// Undo restores the depleted item, its prior expired date, and the checked shopping item
		api.toast?.undo?.();
		const undoneYogurt = api.kitchen.pantry.find((item) => item.id === 'exp-yogurt');
		assert.equal(undoneYogurt?.quantity, 0);
		assert.equal(undoneYogurt?.expires, '2020-01-01');
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'shop-yogurt' && item.checked),
			true
		);
		assert.equal(api.availablePantryNames.has('greek yogurt'), false);
	} finally {
		harness.dispose();
	}
});

test('low-stock pantry restock handler adds exact shortage, keeps pantry lots intact, and supports undo', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'oil-low',
				name: 'Olive oil',
				quantity: 200,
				minQuantity: 500,
				unit: 'ml',
				category: 'Oils & condiments'
			},
			{
				id: 'beans-low',
				name: 'Chickpeas',
				quantity: 1,
				minQuantity: 3,
				unit: 'can',
				category: 'Canned goods'
			},
			{
				id: 'milk-expired',
				name: 'Whole milk',
				quantity: 100,
				minQuantity: 500,
				unit: 'ml',
				category: 'Dairy & eggs',
				expires: '2020-01-01'
			}
		];
		api.kitchen = base;
		api.page = 'pantry';

		// 1. Single-row Restock adds 300 ml shortage and leaves 200 ml in pantry
		await api.restockLowStockPantryItemsHandler(['oil-low']);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'oil-low')?.quantity, 200);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'oil-low')?.minQuantity, 500);
		assert.equal(
			api.kitchen.shopping.some(
				(item) => item.name === 'Olive oil' && item.quantity === 300 && item.unit === 'ml'
			),
			true
		);
		assert.match(api.toast?.message ?? '', /Olive oil added to your shopping list/);

		// 2. Undo removes added shopping row and keeps pantry untouched
		api.toast?.undo?.();
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'oil-low')?.quantity, 200);

		// 3. Bulk Restock low stock adds both non-expired low-stock staples and skips expired milk
		await api.restockLowStockPantryItemsHandler();
		assert.equal(api.kitchen.pantry.length, 3);
		assert.equal(api.kitchen.shopping.length, 2);
		assert.equal(
			api.kitchen.shopping.some((item) => item.name === 'Olive oil' && item.quantity === 300),
			true
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.name === 'Chickpeas' && item.quantity === 2),
			true
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.name === 'Whole milk'),
			false
		);
		assert.match(api.toast?.message ?? '', /2 low-stock items added to your shopping list/);
	} finally {
		harness.dispose();
	}
});

test('pantry batch handlers restock, recategorize, toggle stock, delete with undo and focus handoff, and clear selection on Escape or route change', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{
					id: 'whole-foods-chickpeas',
					name: 'chickpeas',
					quantity: 1,
					unit: 'can',
					checked: false,
					store: 'Whole Foods'
				},
				{
					id: 'costco-coffee',
					name: 'coffee',
					quantity: 1,
					unit: 'bag',
					checked: false,
					store: 'Costco'
				}
			],
			pantry: [
				{
					id: 'p-chickpeas',
					name: 'chickpeas',
					quantity: 1,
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
					id: 'p-rice',
					name: 'brown rice',
					quantity: 1,
					unit: 'kg',
					category: 'Grains'
				}
			]
		};
		api.shoppingStoreFilter = 'costco';
		api.page = 'pantry';
		api.selectingPantry = true;
		api.selectedPantryIds = { 'p-chickpeas': true, 'p-yogurt': true };

		// Commit active inline draft before running a batch action
		await api.startPantryEdit(api.kitchen.pantry[2]!);
		api.pantryDraft!.quantity = 2;
		await api.batchRestockPantryItems(['p-chickpeas', 'p-yogurt']);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-rice')?.quantity, 2);
		// Selected in-stock items stay in pantry and are added to shopping list
		assert.equal(api.kitchen.pantry.length, 3);
		assert.equal(api.kitchen.shopping.length, 4);
		assert.equal(
			api.kitchen.shopping.find((item) => item.id === 'whole-foods-chickpeas')?.store,
			'Whole Foods'
		);
		assert.deepEqual(
			api.kitchen.shopping.filter((item) => item.name === 'chickpeas').map((item) => item.store),
			['Whole Foods', 'Costco']
		);
		assert.equal(
			api.kitchen.shopping.find((item) => item.name === 'Greek yogurt')?.store,
			'Costco'
		);
		assert.deepEqual(
			workflowsMod
				.filterShoppingItems(api.kitchen.shopping, 'all', 'all', { storeFilter: 'costco' })
				.map((item) => item.name)
				.sort(),
			['chickpeas', 'coffee', 'Greek yogurt'].sort()
		);
		const unassignedRestock = workflowsMod.restockSelectedPantryItems(
			[{ id: 'p-milk', name: 'milk', quantity: 1, unit: 'l', category: '' }],
			[
				{
					id: 'milk-costco',
					name: 'milk',
					quantity: 1,
					unit: 'l',
					checked: false,
					store: 'Costco'
				}
			],
			['p-milk'],
			() => 'milk-unassigned',
			new Date('2026-12-08T12:00:00Z'),
			workflowsMod.UNASSIGNED_SHOPPING_STORE
		);
		assert.equal(unassignedRestock.addedCount, 1);
		assert.equal(
			unassignedRestock.shopping.find((item) => item.id === 'milk-unassigned')?.store,
			undefined
		);
		assert.equal(
			workflowsMod.filterShoppingItems(unassignedRestock.shopping, 'all', 'all', {
				storeFilter: workflowsMod.UNASSIGNED_SHOPPING_STORE
			}).length,
			1
		);
		assert.match(api.toast?.message ?? '', /Added 2 pantry items to your shopping list/);
		api.toast?.undo?.();
		assert.equal(api.kitchen.shopping.length, 2);

		// Batch recategorize with undo
		await api.batchRecategorizePantryItems(['p-chickpeas', 'p-yogurt'], '  Staples  ');
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-chickpeas')?.category, 'Staples');
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-yogurt')?.category, 'Staples');
		api.toast?.undo?.();
		assert.equal(
			api.kitchen.pantry.find((item) => item.id === 'p-chickpeas')?.category,
			'Canned goods'
		);

		// Batch mark out of stock preserves restockQuantity and supports undo
		await api.batchSetPantryItemsStock(['p-yogurt'], false);
		const depletedYogurt = api.kitchen.pantry.find((item) => item.id === 'p-yogurt');
		assert.equal(depletedYogurt?.quantity, 0);
		assert.equal(depletedYogurt?.restockQuantity, 500);
		await api.batchSetPantryItemsStock(['p-yogurt'], true);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-yogurt')?.quantity, 500);

		// Batch delete prunes deleted IDs from selection and hands focus to next surviving row
		focusedSelectors.length = 0;
		await api.batchDeletePantryItems(['p-chickpeas', 'p-yogurt']);
		assert.deepEqual(
			api.kitchen.pantry.map((item) => item.id),
			['p-rice']
		);
		assert.deepEqual(Object.keys(api.selectedPantryIds), []);
		assert.ok(
			focusedSelectors.includes('.pantry-row:not([inert]) [data-pantry-select="p-rice"]'),
			`expected focus handoff to surviving row checkbox, got: ${JSON.stringify(focusedSelectors)}`
		);

		// Undo restores deleted rows
		api.toast?.undo?.();
		assert.equal(api.kitchen.pantry.length, 3);

		// Escape closes category popover first, then exits selection mode when no undo toast is active
		api.selectingPantry = true;
		api.selectedPantryIds = { 'p-chickpeas': true };
		api.batchPantryCategoryMenuOpen = true;
		focusedSelectors.length = 0;
		api.handleWindowKeydown({ key: 'Escape', preventDefault: () => {} } as KeyboardEvent);
		assert.equal(api.batchPantryCategoryMenuOpen, false);
		assert.equal(api.selectingPantry, true);

		// Next Escape dismisses active undo toast if present, then exits selection mode
		if (api.toast?.undo) {
			api.handleWindowKeydown({ key: 'Escape', preventDefault: () => {} } as KeyboardEvent);
		}
		api.handleWindowKeydown({ key: 'Escape', preventDefault: () => {} } as KeyboardEvent);
		assert.equal(api.selectingPantry, false);
		assert.deepEqual(Object.keys(api.selectedPantryIds), []);

		// Route change clears selection state
		api.selectingPantry = true;
		api.selectedPantryIds = { 'p-rice': true };
		api.page = 'shopping';
		await svelte.tick();
		assert.equal(api.selectingPantry, false);
		assert.deepEqual(Object.keys(api.selectedPantryIds), []);
	} finally {
		harness.dispose();
	}
});

test('PantryView SSR renders Min stock inline input, Low stock badge, filter tab, summary count, and Restock controls', () => {
	const ToggleButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ToggleButton.svelte'),
			'src/lib/components/ToggleButton.svelte'
		),
		{ '#lib/focus.ts': focusMod },
		{},
		'ToggleButton.svelte'
	);
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/DisclosureButton.svelte'),
			'src/lib/components/DisclosureButton.svelte'
		),
		{},
		{},
		'DisclosureButton.svelte'
	);
	const PantryViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/PantryView.svelte'),
			'src/lib/components/PantryView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/kitchen-workflows.ts': workflowsMod,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/recipe-collection.ts': recipeCollectionMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
		},
		{},
		'PantryView.svelte'
	);

	const now = new Date(2026, 11, 8, 12);
	const pantry = [
		{
			id: 'oil-1',
			name: 'Olive oil',
			quantity: 200,
			minQuantity: 500,
			unit: 'ml',
			category: 'Oils & condiments'
		},
		{
			id: 'beans-1',
			name: 'Chickpeas',
			quantity: 1,
			minQuantity: 3,
			unit: 'can',
			category: 'Canned goods'
		},
		{
			id: 'exp-1',
			name: 'Greek yogurt',
			quantity: 1,
			minQuantity: 2,
			unit: 'tub',
			category: 'Dairy & eggs',
			expires: '2026-12-03'
		}
	];
	const baseProps = {
		pantry,
		now,
		hasSampleRecords: false,
		scanBusy: false,
		busy: false,
		voiceBusy: false,
		onAddIngredients: () => {},
		onRestock: () => {},
		onRestockLowStock: () => {},
		onRestockExpired: () => {},
		onDiscardExpired: () => {},
		onRemoveItem: () => {},
		onClearDepleted: () => {},
		onResetFilters: () => {},
		onFreshKitchen: () => {},
		onScanClick: () => {},
		onDictate: () => {},
		onCancelScan: () => {},
		onUseFirst: () => {},
		onCookFromPantry: () => {},
		onStartEdit: () => {},
		onSaveEdit: () => {},
		onCancelEdit: () => {},
		onAdjustQuantity: () => {},
		onToggleStock: () => {}
	};

	const overviewHtml = render(PantryViewServer, { props: baseProps }).body;
	// Summary shows 2 low stock (excluding expired Greek yogurt) and bulk Restock low stock button
	assert.match(overviewHtml, /<b>2<\/b> low stock/);
	assert.match(
		overviewHtml,
		/class="text-button restock-low-stock[^"]*"[^>]*>.*Restock low stock/s
	);
	// Filter tab shows Low stock 2
	assert.match(overviewHtml, /Low stock.*2/s);
	// Low-stock rows show Low stock badge and row Restock button
	assert.match(overviewHtml, /class="expiry-badge low-stock">Low stock<\/small>/);
	assert.match(
		overviewHtml,
		/data-pantry-restock="oil-1"[^>]*aria-label="Restock Olive oil, 200 ml"/
	);
	// Expired row retains Discard & restock
	assert.match(
		overviewHtml,
		/data-pantry-restock="exp-1"[^>]*aria-label="Discard &amp; restock Greek yogurt, expires 2026-12-03"/
	);

	// Inline editor renders Min stock input and validation error for invalid threshold
	const editingHtml = render(PantryViewServer, {
		props: {
			...baseProps,
			pantryDraft: {
				id: 'oil-1',
				name: 'Olive oil',
				quantity: 200,
				minQuantity: 0,
				unit: 'ml',
				category: 'Oils & condiments',
				expires: ''
			},
			pantryEditSubmitted: true
		}
	}).body;
	assert.match(editingHtml, /for="pantry-min-stock-oil-1"[^>]*><span>Min stock<\/span>/);
	assert.match(editingHtml, /id="pantry-min-stock-oil-1"[^>]*aria-invalid="true"/);
	assert.match(
		editingHtml,
		/id="pantry-min-stock-oil-1-error"[^>]*>Enter a minimum stock greater than 0 up to 1,000,000\./
	);
});

test('pantry stepper, stock toggle, and batch delete run a single grouping pass when grouped by category', async () => {
	let groupCalls = 0;
	let sortCalls = 0;
	const instrumentedWorkflows: typeof workflowsMod = {
		...workflowsMod,
		groupPantryByCategory(pantry) {
			groupCalls += 1;
			return workflowsMod.groupPantryByCategory(pantry);
		},
		sortPantryItems(pantry, sort) {
			sortCalls += 1;
			return workflowsMod.sortPantryItems(pantry, sort);
		}
	};

	const harness = createPantryHarness(instrumentedWorkflows);
	try {
		const { api } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'p-rice', name: 'Arborio rice', quantity: 2, unit: 'cups', category: 'Grains' },
				{ id: 'p-milk', name: 'Almond milk', quantity: 1, unit: 'carton', category: 'Dairy' },
				{ id: 'p-basil', name: 'Basil', quantity: 1, unit: 'bunch', category: 'Produce' }
			]
		};
		api.page = 'pantry';
		// Prime initial derived state before measuring stepper updates
		void api.pantryCategories;
		await api.adjustPantryQuantity(api.kitchen.pantry[0]!, 0.5);

		groupCalls = 0;
		sortCalls = 0;
		await api.adjustPantryQuantity(api.kitchen.pantry[0]!, -0.5);
		assert.equal(groupCalls, 1, 'expected a single groupPantryByCategory pass per stepper tap');
		assert.equal(
			sortCalls,
			0,
			'expected visiblePantry to flatten groupedPantry without re-sorting'
		);

		groupCalls = 0;
		sortCalls = 0;
		await api.togglePantryStock(api.kitchen.pantry[0]!);
		assert.equal(groupCalls, 1, 'expected a single groupPantryByCategory pass per stock toggle');
		assert.equal(sortCalls, 0, 'expected stock toggle not to invoke sortPantryItems when grouped');

		groupCalls = 0;
		sortCalls = 0;
		api.selectingPantry = true;
		api.selectedPantryIds = { 'p-milk': true };
		await api.batchDeletePantryItems(['p-milk']);
		assert.equal(groupCalls, 1, 'expected a single groupPantryByCategory pass per batch delete');
		assert.equal(sortCalls, 0, 'expected batch delete not to invoke sortPantryItems when grouped');
	} finally {
		harness.dispose();
	}
});

test('PantryView SSR renders multi-select toggle, batch bar, hidden-filter notice, category popover, and disambiguated row checkboxes', () => {
	const ToggleButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ToggleButton.svelte'),
			'src/lib/components/ToggleButton.svelte'
		),
		{ '#lib/focus.ts': focusMod },
		{},
		'ToggleButton.svelte'
	);
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/DisclosureButton.svelte'),
			'src/lib/components/DisclosureButton.svelte'
		),
		{},
		{},
		'DisclosureButton.svelte'
	);
	const PantryViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/PantryView.svelte'),
			'src/lib/components/PantryView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer),
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/kitchen-workflows.ts': workflowsMod,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/recipe-collection.ts': recipeCollectionMod
		},
		{},
		'PantryView.svelte'
	);
	const now = new Date(2026, 11, 8, 12);
	const html = render(PantryViewServer, {
		props: {
			pantry: [
				{
					id: 'milk-1',
					name: 'Milk',
					quantity: 1,
					unit: 'l',
					category: 'Dairy & eggs',
					expires: '2026-12-10'
				},
				{
					id: 'milk-2',
					name: 'Milk',
					quantity: 2,
					unit: 'l',
					category: 'Dairy & eggs',
					expires: '2026-12-15'
				},
				{
					id: 'rice-1',
					name: 'Brown rice',
					quantity: 1,
					unit: 'kg',
					category: 'Grains'
				}
			],
			pantryCategory: 'Dairy & eggs',
			selectingPantry: true,
			selectedPantryIds: { 'milk-1': true, 'rice-1': true },
			batchPantryCategoryMenuOpen: true,
			now,
			hasSampleRecords: false,
			scanBusy: false,
			busy: false,
			voiceBusy: false,
			onAddIngredients: () => {},
			onRestock: () => {},
			onRemoveItem: () => {},
			onClearDepleted: () => {},
			onResetFilters: () => {},
			onFreshKitchen: () => {},
			onScanClick: () => {},
			onDictate: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;

	assert.match(html, /data-pantry-select-toggle[^>]*aria-pressed="true"/);
	assert.match(html, /class="batch-pantry-bar"/);
	assert.match(html, /2 pantry items selected/);
	assert.match(html, /1 hidden by filters/);
	assert.match(html, /Drop hidden<\/button>/);
	assert.match(html, /Select visible \(2\)<\/button>/);
	assert.match(html, /Add to shopping<\/button>/);
	assert.match(html, /Move category<\/button>/);
	assert.match(html, /id="batch-pantry-category-popover"/);
	assert.match(html, /Mark out of stock<\/button>/);
	assert.match(html, /Delete<\/button>/);
	assert.match(html, /Cancel selection<\/button>/);
	assert.match(
		html,
		/data-pantry-select="milk-1"[^>]*aria-label="Select Milk, expires 2026-12-10"/
	);
	assert.match(
		html,
		/data-pantry-select="milk-2"[^>]*aria-label="Select Milk, expires 2026-12-15"/
	);
	assert.match(
		html,
		/data-pantry-dec="milk-1"[^>]*aria-label="Decrease Milk by 0\.25 l, expires 2026-12-10"[^>]*title="Decrease Milk by 0\.25 l, expires 2026-12-10"/
	);
	assert.match(
		html,
		/data-pantry-inc="milk-1"[^>]*aria-label="Increase Milk by 0\.25 l, expires 2026-12-10"[^>]*title="Increase Milk by 0\.25 l, expires 2026-12-10"/
	);
	assert.match(
		html,
		/class="pantry-table selecting"[^>]*role="region"[^>]*aria-label="Pantry ingredients table"[^>]*tabindex="0"/
	);

	// Stepping down via unit-aware pantryQuantityStep establishes a monotonic restockQuantity baseline
	// that batch out-of-stock / in-stock and batch restock preserve and restore.
	let steppedPantry: AppState['pantry'] = [
		{ id: 'oil-1', name: 'Olive oil', quantity: 0.5, unit: 'cup', category: 'Oils & condiments' },
		{ id: 'eggs-1', name: 'Eggs', quantity: 4, unit: 'whole', category: 'Dairy & eggs' }
	];
	steppedPantry = listEditorsMod.adjustPantryItemQuantity(
		steppedPantry,
		'oil-1',
		-workflowsMod.pantryQuantityStep('cup', 0.5)
	);
	steppedPantry = listEditorsMod.adjustPantryItemQuantity(
		steppedPantry,
		'eggs-1',
		-workflowsMod.pantryQuantityStep('whole', 4)
	);
	assert.equal(steppedPantry[0]?.quantity, 0.25);
	assert.equal(steppedPantry[0]?.restockQuantity, 0.5);
	assert.equal(steppedPantry[1]?.quantity, 3);
	assert.equal(steppedPantry[1]?.restockQuantity, 4);

	const batchOut = workflowsMod.setPantryItemsStock(steppedPantry, ['oil-1', 'eggs-1'], false);
	assert.equal(batchOut.updatedCount, 2);
	assert.equal(batchOut.pantry[0]?.quantity, 0);
	assert.equal(batchOut.pantry[0]?.restockQuantity, 0.5);
	assert.equal(batchOut.pantry[1]?.quantity, 0);
	assert.equal(batchOut.pantry[1]?.restockQuantity, 4);

	const batchRestocked = workflowsMod.restockSelectedPantryItems(
		batchOut.pantry,
		[],
		['oil-1', 'eggs-1'],
		() => 'shop-id',
		now
	);
	assert.equal(batchRestocked.shopping.find((item) => item.name === 'Olive oil')?.quantity, 0.5);
	assert.equal(batchRestocked.shopping.find((item) => item.name === 'Eggs')?.quantity, 4);

	const batchBackIn = workflowsMod.setPantryItemsStock(batchOut.pantry, ['oil-1', 'eggs-1'], true);
	assert.equal(batchBackIn.updatedCount, 2);
	assert.equal(batchBackIn.pantry[0]?.quantity, 0.5);
	assert.equal(batchBackIn.pantry[0]?.restockQuantity, 0.5);
	assert.equal(batchBackIn.pantry[1]?.quantity, 4);
	assert.equal(batchBackIn.pantry[1]?.restockQuantity, 4);
});

test('PantryView reuses parent-provided derivations without re-sorting and preserves standalone SSR fallback parity', () => {
	let filterCalls = 0;
	let groupCalls = 0;
	let sortCalls = 0;
	let listCategoryCalls = 0;
	const instrumentedWorkflows: typeof workflowsMod = {
		...workflowsMod,
		filterPantryItems(pantry, filters, now) {
			filterCalls += 1;
			return workflowsMod.filterPantryItems(pantry, filters, now);
		},
		groupPantryByCategory(pantry) {
			groupCalls += 1;
			return workflowsMod.groupPantryByCategory(pantry);
		},
		sortPantryItems(pantry, sort) {
			sortCalls += 1;
			return workflowsMod.sortPantryItems(pantry, sort);
		},
		listPantryCategories(pantry, activeCategory) {
			listCategoryCalls += 1;
			return workflowsMod.listPantryCategories(pantry, activeCategory);
		}
	};

	const ToggleButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ToggleButton.svelte'),
			'src/lib/components/ToggleButton.svelte'
		),
		{ '#lib/focus.ts': focusMod },
		{},
		'ToggleButton.svelte'
	);
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/DisclosureButton.svelte'),
			'src/lib/components/DisclosureButton.svelte'
		),
		{},
		{},
		'DisclosureButton.svelte'
	);
	const PantryViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/PantryView.svelte'),
			'src/lib/components/PantryView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/kitchen-workflows.ts': instrumentedWorkflows,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/recipe-collection.ts': recipeCollectionMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
		},
		{},
		'PantryView.svelte'
	);

	const now = new Date(2026, 11, 8, 12);
	const pantry: AppState['pantry'] = [
		{ id: 'p-rice', name: 'Jasmine rice', quantity: 2, unit: 'cups', category: 'Grains' },
		{ id: 'p-milk', name: 'Almond milk', quantity: 1, unit: 'carton', category: 'Dairy & eggs' },
		{ id: 'p-yogurt', name: 'Greek yogurt', quantity: 1, unit: 'tub', category: 'Dairy & eggs' },
		{ id: 'p-basil', name: 'Basil', quantity: 1, unit: 'bunch', category: 'Produce' }
	];
	const baseProps = {
		pantry,
		pantrySort: 'category' as const,
		now,
		hasSampleRecords: false,
		scanBusy: false,
		busy: false,
		voiceBusy: false,
		onAddIngredients: () => {},
		onRestock: () => {},
		onRemoveItem: () => {},
		onClearDepleted: () => {},
		onResetFilters: () => {},
		onFreshKitchen: () => {},
		onScanClick: () => {},
		onDictate: () => {},
		onUseFirst: () => {},
		onCookFromPantry: () => {},
		onStartEdit: () => {},
		onSaveEdit: () => {},
		onCancelEdit: () => {},
		onAdjustQuantity: () => {},
		onToggleStock: () => {}
	};

	// 1. Standalone grouped render (pantrySort = 'category', pantryCategory = 'all'):
	// runs at most one groupPantryByCategory pass and zero sortPantryItems passes.
	const standaloneGroupedBody = render(PantryViewServer, {
		props: { ...baseProps, pantryCategory: 'all' }
	}).body;
	assert.equal(filterCalls, 1);
	assert.equal(groupCalls, 1);
	assert.equal(sortCalls, 0);
	assert.equal(listCategoryCalls, 1);

	// 2. Parent-provided grouped render produces identical HTML with zero redundant passes.
	const preFiltered = workflowsMod.filterPantryItems(pantry, { category: 'all' }, now);
	const preGrouped = workflowsMod.groupPantryByCategory(preFiltered);
	const preVisible = preGrouped.flatMap((group) => group.items);
	const preCategories = workflowsMod.listPantryCategories(pantry, 'all');
	filterCalls = 0;
	groupCalls = 0;
	sortCalls = 0;
	listCategoryCalls = 0;
	const sharedGroupedBody = render(PantryViewServer, {
		props: {
			...baseProps,
			pantryCategory: 'all',
			filteredPantry: preFiltered,
			groupedPantry: preGrouped,
			visiblePantry: preVisible,
			pantryCategories: preCategories
		}
	}).body;
	assert.equal(filterCalls, 0);
	assert.equal(groupCalls, 0);
	assert.equal(sortCalls, 0);
	assert.equal(listCategoryCalls, 0);
	assert.equal(sharedGroupedBody, standaloneGroupedBody);

	// 3. Category-filtered edge case (pantrySort = 'category', pantryCategory != 'all'):
	// shouldGroupPantry is false and visiblePantry still sorts via sortPantryItems.
	filterCalls = 0;
	groupCalls = 0;
	sortCalls = 0;
	listCategoryCalls = 0;
	const standaloneFilteredBody = render(PantryViewServer, {
		props: { ...baseProps, pantryCategory: 'dairy & eggs' }
	}).body;
	assert.equal(filterCalls, 1);
	assert.equal(groupCalls, 0);
	assert.equal(sortCalls, 1);
	assert.ok(
		standaloneFilteredBody.indexOf('Almond milk') < standaloneFilteredBody.indexOf('Greek yogurt'),
		'expected filtered category items to stay sorted alphabetically'
	);
});

test('pantry stepper and stock toggle run a single location grouping pass and preserve focus handoff under location filters', async () => {
	let groupLocationCalls = 0;
	let sortCalls = 0;
	const instrumentedWorkflows: typeof workflowsMod = {
		...workflowsMod,
		groupPantryByLocation(pantry) {
			groupLocationCalls += 1;
			return workflowsMod.groupPantryByLocation(pantry);
		},
		sortPantryItems(pantry, sort) {
			sortCalls += 1;
			return workflowsMod.sortPantryItems(pantry, sort);
		}
	};

	const harness = createPantryHarness(instrumentedWorkflows);
	try {
		const { api, focusedSelectors } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'p-milk',
					name: 'Almond milk',
					quantity: 2,
					unit: 'cartons',
					category: 'Dairy & eggs',
					location: 'Fridge'
				},
				{
					id: 'p-yogurt',
					name: 'Greek yogurt',
					quantity: 1,
					unit: 'tub',
					category: 'Dairy & eggs',
					location: 'Fridge'
				},
				{
					id: 'p-rice',
					name: 'Arborio rice',
					quantity: 2,
					unit: 'cups',
					category: 'Grains',
					location: 'Pantry'
				}
			]
		};
		api.page = 'pantry';
		api.pantrySort = 'location';
		void api.pantryLocations;
		await api.adjustPantryQuantity(api.kitchen.pantry[0]!, 1);

		groupLocationCalls = 0;
		sortCalls = 0;
		await api.adjustPantryQuantity(api.kitchen.pantry[0]!, -1);
		assert.equal(
			groupLocationCalls,
			1,
			'expected a single groupPantryByLocation pass per stepper tap'
		);
		assert.equal(
			sortCalls,
			0,
			'expected visiblePantry to flatten location groupedPantry without re-sorting'
		);

		groupLocationCalls = 0;
		sortCalls = 0;
		await api.togglePantryStock(api.kitchen.pantry[0]!);
		assert.equal(
			groupLocationCalls,
			1,
			'expected a single groupPantryByLocation pass per stock toggle'
		);
		assert.equal(
			sortCalls,
			0,
			'expected stock toggle not to invoke sortPantryItems when grouped by location'
		);

		// Unit-aware stepping preserves monotonic restock baseline and storage location under location grouping
		const riceStep = workflowsMod.pantryQuantityStep('cups', 2);
		assert.equal(riceStep, 0.25);
		await api.adjustPantryQuantity(api.kitchen.pantry[2]!, -riceStep);
		assert.equal(api.kitchen.pantry[2]?.quantity, 1.75);
		assert.equal(api.kitchen.pantry[2]?.restockQuantity, 2);
		assert.equal(api.kitchen.pantry[2]?.location, 'Pantry');

		// Restore milk and verify focus handoff when stock toggle hides a row under active location + stock filters
		await api.togglePantryStock(api.kitchen.pantry[0]!);
		api.pantryLocation = 'Fridge';
		api.pantryStock = 'in-stock';
		focusedSelectors.length = 0;
		await api.togglePantryStock(api.kitchen.pantry[0]!);
		assert.ok(
			focusedSelectors.includes('.pantry-row:not([inert]) [data-pantry-stock-toggle="p-yogurt"]'),
			`expected focus handoff to surviving Fridge row, got: ${JSON.stringify(focusedSelectors)}`
		);
	} finally {
		harness.dispose();
	}
});

test('PantryView reuses parent-provided location derivations without re-sorting and preserves standalone SSR fallback parity', () => {
	let filterCalls = 0;
	let groupLocationCalls = 0;
	let sortCalls = 0;
	let listLocationCalls = 0;
	const instrumentedWorkflows: typeof workflowsMod = {
		...workflowsMod,
		filterPantryItems(pantry, filters, now) {
			filterCalls += 1;
			return workflowsMod.filterPantryItems(pantry, filters, now);
		},
		groupPantryByLocation(pantry) {
			groupLocationCalls += 1;
			return workflowsMod.groupPantryByLocation(pantry);
		},
		sortPantryItems(pantry, sort) {
			sortCalls += 1;
			return workflowsMod.sortPantryItems(pantry, sort);
		},
		listPantryLocations(pantry, activeLocation) {
			listLocationCalls += 1;
			return workflowsMod.listPantryLocations(pantry, activeLocation);
		}
	};

	const ToggleButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ToggleButton.svelte'),
			'src/lib/components/ToggleButton.svelte'
		),
		{ '#lib/focus.ts': focusMod },
		{},
		'ToggleButton.svelte'
	);
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/DisclosureButton.svelte'),
			'src/lib/components/DisclosureButton.svelte'
		),
		{},
		{},
		'DisclosureButton.svelte'
	);
	const PantryViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/PantryView.svelte'),
			'src/lib/components/PantryView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/kitchen-workflows.ts': instrumentedWorkflows,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/recipe-collection.ts': recipeCollectionMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
		},
		{},
		'PantryView.svelte'
	);

	const now = new Date(2026, 11, 8, 12);
	const pantry: AppState['pantry'] = [
		{
			id: 'p-milk',
			name: 'Almond milk',
			quantity: 1,
			unit: 'carton',
			category: 'Dairy & eggs',
			location: 'Fridge'
		},
		{
			id: 'p-rice',
			name: 'Jasmine rice',
			quantity: 2,
			unit: 'cups',
			category: 'Grains',
			location: 'Pantry'
		},
		{ id: 'p-basil', name: 'Basil', quantity: 1, unit: 'bunch', category: 'Produce' }
	];
	const baseProps = {
		pantry,
		pantrySort: 'location' as const,
		now,
		hasSampleRecords: false,
		scanBusy: false,
		busy: false,
		voiceBusy: false,
		commitInlineEdits: () => {},
		onAddIngredients: () => {},
		onRestock: () => {},
		onFreshKitchen: () => {},
		onScanClick: () => {},
		onDictate: () => {},
		onUseFirst: () => {},
		onCookFromPantry: () => {}
	};

	const standaloneBody = render(PantryViewServer, {
		props: { ...baseProps, pantryLocation: 'all' }
	}).body;
	assert.equal(filterCalls, 1);
	assert.equal(groupLocationCalls, 1);
	assert.equal(sortCalls, 0);
	assert.equal(listLocationCalls, 1);

	const preFiltered = workflowsMod.filterPantryItems(pantry, { location: 'all' }, now);
	const preGrouped = workflowsMod.groupPantryByLocation(preFiltered);
	const preVisible = preGrouped.flatMap((group) => group.items);
	const preCategories = workflowsMod.listPantryCategories(pantry, 'all');
	const preLocations = workflowsMod.listPantryLocations(pantry, 'all');
	filterCalls = 0;
	groupLocationCalls = 0;
	sortCalls = 0;
	listLocationCalls = 0;
	const sharedBody = render(PantryViewServer, {
		props: {
			...baseProps,
			pantryLocation: 'all',
			filteredPantry: preFiltered,
			groupedPantry: preGrouped,
			visiblePantry: preVisible,
			pantryCategories: preCategories,
			pantryLocations: preLocations
		}
	}).body;
	assert.equal(filterCalls, 0);
	assert.equal(groupLocationCalls, 0);
	assert.equal(sortCalls, 0);
	assert.equal(listLocationCalls, 0);
	assert.equal(sharedBody, standaloneBody);
	assert.match(
		standaloneBody,
		/data-pantry-dec="p-rice"[^>]*aria-label="Decrease Jasmine rice by 0\.25 cups, 2 cups"[^>]*title="Decrease Jasmine rice by 0\.25 cups, 2 cups"/
	);
	assert.match(standaloneBody, /<span class="location-badge[^"]*">Pantry<\/span>/);
});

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
import {
	escapeSelectorValue,
	focusFirstMatching,
	hasLostFocus,
	isFocusableElement
} from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import {
	adjustPantryItemQuantity,
	applyPantryDraft,
	buildPantryExpiryOptions,
	commitShoppingDraft,
	MAX_SHOPPING_QUANTITY,
	MIN_SHOPPING_QUANTITY,
	pantryFocusSelectors,
	resolveNextSurvivingRowId,
	shoppingFocusSelectors,
	switchPantryDraft,
	switchShoppingDraft,
	togglePantryItemStock
} from '../src/lib/list-editors.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import type { AppState, Ingredient, ShoppingItem, User } from '../src/lib/types.ts';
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

test('switchPantryDraft auto-saves active edits across quantity, unit, category, and expires and promotes sample rows', () => {
	const initialPantry: Ingredient[] = [
		{
			id: 'sample-1',
			name: 'Cherry tomatoes',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-12-05',
			sample: true
		},
		{
			id: 'row-2',
			name: 'Olive oil',
			quantity: 1,
			unit: 'bottle',
			category: 'Oils & condiments',
			sample: true
		}
	];

	const first = switchPantryDraft(initialPantry, null, initialPantry[0]);
	assert.equal(first.pantry, initialPantry);
	assert.equal(first.draft.id, 'sample-1');

	const editedDraft: PantryDraft = {
		id: 'sample-1',
		quantity: 5,
		unit: 'lb',
		category: 'Fresh produce',
		expires: '2026-12-18'
	};

	const second = switchPantryDraft(first.pantry, editedDraft, initialPantry[1]);
	assert.equal(second.draft.id, 'row-2');
	assert.equal(second.pantry[0].quantity, 5);
	assert.equal(second.pantry[0].unit, 'lb');
	assert.equal(second.pantry[0].category, 'Fresh produce');
	assert.equal(second.pantry[0].expires, '2026-12-18');
	assert.equal(second.pantry[0].restockQuantity, 5);
	assert.equal(second.pantry[0].sample, undefined);
	assert.equal(second.pantry[1].sample, true);

	// Depleting quantity to 0 preserves compatible prior positive restockQuantity baseline
	const depleted = applyPantryDraft(second.pantry, {
		...second.draft,
		id: 'sample-1',
		name: 'Cherry tomatoes',
		quantity: '0',
		unit: 'lb',
		category: 'Fresh produce',
		expires: '2026-12-01'
	});
	assert.equal(depleted[0].quantity, 0);
	assert.equal(depleted[0].restockQuantity, 5);

	// Depleted expired items are excluded from the Expired filter count
	const expiryCounts = buildPantryExpiryOptions(depleted, new Date('2026-12-04T12:00:00Z'));
	assert.equal(expiryCounts.find((opt) => opt.id === 'expired')?.count, 0);

	// Unchanged draft preserves sample flag
	const unchanged = applyPantryDraft(second.pantry, second.draft);
	assert.equal(unchanged[1].sample, true);
});

test('switchShoppingDraft and commitShoppingDraft preserve fine fractional quantities and fall back cleanly when cleared', () => {
	const shopping: ShoppingItem[] = [
		{
			id: 'shop-1',
			name: 'Kosher salt',
			quantity: 0.005,
			unit: 'tsp',
			checked: false,
			sourceKey: 'recipe:soup'
		},
		{
			id: 'shop-2',
			name: 'Cream',
			quantity: 0.125,
			unit: 'cup',
			checked: false,
			sourceKey: 'recipe:soup'
		}
	];

	const opened = switchShoppingDraft(shopping, '', null, shopping[0]);
	assert.equal(opened.draft.quantity, 0.005);

	// Clearing the quantity input falls back to existing 0.005 instead of jumping to 1
	opened.draft.quantity = null;
	const switched = switchShoppingDraft(shopping, opened.id, opened.draft, shopping[1]);
	assert.equal(shopping[0].quantity, 0.005);
	assert.equal(switched.draft.quantity, 0.125);

	switched.draft.quantity = 0.000001;
	assert.equal(commitShoppingDraft(shopping, switched.id, switched.draft), true);
	assert.equal(shopping[1].quantity, MIN_SHOPPING_QUANTITY);
});

test('resolveNextSurvivingRowId and focus helpers select next or previous surviving row and skip inert/disabled nodes', () => {
	const previousIds = ['a', 'b', 'c'];
	assert.equal(resolveNextSurvivingRowId(previousIds, 'b', ['a', 'c']), 'c');
	assert.equal(resolveNextSurvivingRowId(previousIds, 'c', ['a', 'b']), 'b');
	assert.equal(resolveNextSurvivingRowId(previousIds, 'b', ['a', 'b', 'c']), 'b');
	assert.equal(resolveNextSurvivingRowId(previousIds, 'a', []), null);

	assert.equal(escapeSelectorValue('id"with\\quotes'), 'id\\"with\\\\quotes');
	assert.deepEqual(pantryFocusSelectors(null, 'remove'), [
		'[data-pantry-reset-filters]',
		'[data-pantry-add]'
	]);
	assert.deepEqual(shoppingFocusSelectors(null, 'remove'), [
		'[data-shopping-reset-search]',
		'[data-shopping-complete-transfer]',
		'[data-shopping-browse]',
		'[data-shopping-quick-add]'
	]);

	let focusedId = '';
	const inertButton = {
		isConnected: true,
		disabled: false,
		getAttribute: () => null,
		closest: (sel: string) => (sel === '[inert]' ? ({} as Element) : null),
		focus: () => {
			focusedId = 'inert';
		}
	} as unknown as HTMLElement;
	const liveButton = {
		isConnected: true,
		disabled: false,
		getAttribute: () => null,
		closest: () => null,
		focus: () => {
			focusedId = 'live';
		}
	} as unknown as HTMLElement;

	assert.equal(isFocusableElement(inertButton), false);
	assert.equal(isFocusableElement(liveButton), true);

	const root = {
		querySelectorAll: (selector: string) =>
			selector === '[data-pantry-edit="b"]' ? [inertButton, liveButton] : []
	} as unknown as ParentNode;
	const focused = focusFirstMatching(pantryFocusSelectors('b', 'remove'), root);
	assert.equal(focused, liveButton);
	assert.equal(focusedId, 'live');

	const mockBody = {} as HTMLElement;
	const mockDoc = {
		body: mockBody,
		documentElement: {} as HTMLElement,
		activeElement: mockBody
	} as unknown as Document;
	assert.equal(hasLostFocus(mockDoc), true);
	const inertDoc = {
		body: mockBody,
		documentElement: {} as HTMLElement,
		activeElement: inertButton
	} as unknown as Document;
	assert.equal(hasLostFocus(inertDoc), true);
	const focusedDoc = {
		body: mockBody,
		documentElement: {} as HTMLElement,
		activeElement: liveButton
	} as unknown as Document;
	assert.equal(hasLostFocus(focusedDoc), false);
});

test('ShoppingView SSR renders text fraction quantity input, Cancel button, and formatted source labels', () => {
	const ShoppingViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ShoppingView.svelte'),
			'src/lib/components/ShoppingView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/kitchen-workflows.ts': workflowsMod,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/planner.ts': plannerMod
		},
		{},
		'ShoppingView.svelte'
	);

	const kitchen = dataMod.createInitialState();
	kitchen.shopping = [
		{
			id: 'cream-1',
			name: 'Heavy cream',
			quantity: 0.125,
			unit: 'cup',
			checked: false,
			sourceKey: 'recipe:soup'
		},
		{
			id: 'salt-1',
			name: 'Kosher salt',
			quantity: 0.005,
			unit: 'tsp',
			checked: false,
			sourceKey: 'recipe:soup'
		}
	];
	const html = render(ShoppingViewServer, {
		props: {
			kitchen,
			editingShoppingId: 'salt-1',
			editingShoppingDraft: {
				id: 'salt-1',
				name: 'Kosher salt',
				quantity: '1/2',
				unit: 'tsp'
			},
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.equal(html.includes('0.125'), false);
	assert.match(html, /0\.13\s+cup/);
	assert.match(
		html,
		/<input[^>]*id="shopping-quantity-salt-1"[^>]*type="text"[^>]*inputmode="decimal"[^>]*data-shopping-quantity="salt-1"[^>]*value="1\/2"/
	);
	assert.match(html, /class="text-button shopping-cancel-button"[^>]*>Cancel<\/button>/);
});

test('PantryView SSR renders inline name input, search-clear button, and scrollable category count pills', () => {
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

	const pantry: Ingredient[] = [
		{ id: 'beans-1', name: 'Black beans', quantity: 2, unit: 'can', category: 'Canned goods' },
		{ id: 'kale-1', name: 'Lacinato kale', quantity: 0.333333, unit: 'bunch', category: 'Produce' }
	];
	const html = render(PantryViewServer, {
		props: {
			pantry,
			pantryDraft: {
				id: 'beans-1',
				name: 'Black beans',
				fallbackQuantity: 2,
				quantity: 2,
				unit: 'can',
				category: 'Canned goods',
				expires: ''
			},
			pantryQuery: '',
			pantryCategoryOverflow: { left: true, right: true },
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
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;

	const searchClearHtml = render(PantryViewServer, {
		props: {
			pantry,
			pantryQuery: 'beans',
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
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;

	assert.match(searchClearHtml, /class="[^"]*search-clear[^"]*"[^>]*aria-label="Clear search"/);
	assert.match(
		html,
		/class="[^"]*filter-tabs-scroll[^"]*can-scroll-left[^"]*can-scroll-right[^"]*"/
	);
	assert.match(html, /class="[^"]*filter-count[^"]*"/);
	assert.match(html, /class="pantry-amount[^"]*">0\.33 bunch<\/span>/);
	assert.doesNotMatch(html, /0\.333333/);
	assert.match(html, /id="pantry-name-beans-1"[^>]*class="[^"]*pantry-name-input[^"]*"/);
	assert.equal(listEditorsMod.shoppingSourceLabel('range:2026-04-01:2026-04-05'), 'Meal plan');

	const errorHtml = render(PantryViewServer, {
		props: {
			pantry: [
				{
					id: 'beans-1',
					name: 'Black beans',
					quantity: 2,
					unit: 'cans',
					category: 'Canned & jarred'
				}
			],
			pantryDraft: {
				id: 'beans-1',
				name: '   ',
				fallbackQuantity: 2,
				quantity: -1,
				unit: '',
				category: 'Canned & jarred',
				expires: ''
			},
			pantryEditSubmitted: true,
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
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;
	assert.match(errorHtml, /id="pantry-name-beans-1"[^>]*aria-invalid="true"/);
	assert.match(errorHtml, /id="pantry-name-beans-1-error">Enter an ingredient name\.<\/small>/);
	assert.match(
		errorHtml,
		/id="pantry-amount-beans-1-error">Enter an amount from 0 to 1,000,000\.<\/small>/
	);
});

test('+page.svelte auto-saves pantryDraft on startPantryEdit row switch and before askButler and generate /api/ai calls', async () => {
	const hooked = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`(globalThis as any).__onListPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		set user(v: User | null) { user = v; },
		set apiKey(v: string) { apiKey = v; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(v: PantryDraft | null) { pantryDraft = v; },
		startPantryEdit,
		askButler,
		generate
	});`,
		'src/routes/+page.svelte'
	);
	const clientScriptJs = compileSvelteClientScript(hooked, 'src/routes/+page.svelte');

	const aiBodies: Array<Record<string, any>> = [];
	let api!: {
		kitchen: AppState;
		user: User | null;
		apiKey: string;
		pantryDraft: PantryDraft | null;
		startPantryEdit: (item: Ingredient) => Promise<void>;
		askButler: (
			message: string,
			history: Array<{ role: 'user' | 'assistant'; content: string }>
		) => Promise<unknown>;
		generate: () => Promise<void>;
	};
	const PageComponent = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({
			svelte,
			'svelte/animate': svelteAnimate,
			'#lib/focus.ts': { ...focusMod, focusTrap: () => ({}) }
		}),
		globals: {
			__onListPageInit: (h: typeof api) => {
				api = h;
			},
			fetch: async (input: string | URL | Request, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith('/api/ai')) {
					const parsed = JSON.parse(String(init?.body ?? '{}'));
					aiBodies.push(parsed);
					if (parsed.action === 'chat') {
						return new Response(JSON.stringify({ reply: 'Stock noted.', proposals: [] }), {
							status: 200,
							headers: { 'content-type': 'application/json' }
						});
					}
					return new Response(JSON.stringify({ recipes: [] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response('{}', {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			},
			localStorage: makeMemoryStorage(),
			document: {
				querySelector: () => null,
				querySelectorAll: () => [],
				documentElement: { dataset: {} }
			},
			window: {
				addEventListener: () => {},
				removeEventListener: () => {},
				matchMedia: () => ({ matches: false, addEventListener: () => {} }),
				location: { assign: () => {}, reload: () => {} }
			},
			navigator: { onLine: true }
		},
		label: 'src/routes/+page.svelte'
	});

	const cleanup = svelteClient.effect_root(() => {
		PageComponent(
			{},
			{
				data: { authMode: 'local', loginUrl: null, logoutUrl: null }
			}
		);
	});

	try {
		api.user = {
			id: 'u-1',
			name: 'Chef',
			email: 'chef@example.com',
			householdId: 'h-1',
			emailVerified: true
		};
		api.apiKey = 'sk-test-key';
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.kitchen.pantry = [
			{
				id: 'p-1',
				name: 'Spinach',
				quantity: 1,
				unit: 'bag',
				category: 'Produce',
				expires: '2099-12-10',
				sample: true
			},
			{
				id: 'p-2',
				name: 'Chickpeas',
				quantity: 2,
				unit: 'cans',
				category: 'Canned goods',
				sample: true
			}
		];

		// 1. Row switch commits active pantryDraft and promotes sample
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft.quantity = 4;
		api.pantryDraft.unit = 'bunches';
		api.pantryDraft.category = 'Greens';
		api.pantryDraft.expires = '2099-12-20';
		await api.startPantryEdit(api.kitchen.pantry[1]);

		assert.equal(api.pantryDraft?.id, 'p-2');
		assert.equal(api.kitchen.pantry[0].quantity, 4);
		assert.equal(api.kitchen.pantry[0].unit, 'bunches');
		assert.equal(api.kitchen.pantry[0].category, 'Greens');
		assert.equal(api.kitchen.pantry[0].expires, '2099-12-20');
		assert.equal(api.kitchen.pantry[0].sample, undefined);

		// 2. askButler commits active pantryDraft before building context snapshot
		api.pantryDraft!.quantity = 7;
		await api.askButler('What can I cook?', []);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[1].quantity, 7);
		assert.equal(api.kitchen.pantry[1].sample, undefined);
		const chatContext = JSON.parse(aiBodies[0].context);
		assert.equal(chatContext.pantry.find((item: Ingredient) => item.id === 'p-2')?.quantity, 7);

		// 3. generate commits active pantryDraft before building normalized /api/ai pantry payload (#183)
		await api.startPantryEdit(api.kitchen.pantry[0]);
		const nextDraft = api.pantryDraft as PantryDraft | null;
		assert.ok(nextDraft);
		nextDraft.quantity = 9;
		await api.generate();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 9);
		const generatedSpinach = aiBodies[1].pantry.find(
			(item: { name: string }) => item.name === 'Spinach'
		);
		assert.equal(generatedSpinach?.quantity, 9);
		assert.equal('id' in (generatedSpinach ?? {}), false);
	} finally {
		cleanup();
	}
});

test('shoppingSourceLabel formats meal-plan date spans and recipe titles, and ShoppingView omits input blur commits', () => {
	const recipes = new Map([
		['r-risotto', { id: 'r-risotto', title: '  Mushroom Risotto  ' }],
		['r-orzo', { id: 'r-orzo', title: 'Lemon Chickpea Orzo' }],
		['r-blank', { id: 'r-blank', title: '   ' }]
	]);
	const recipesArray = [...recipes.values()];
	assert.equal(
		listEditorsMod.shoppingSourceLabel('recipe:r-risotto', recipes),
		'Recipe · Mushroom Risotto'
	);
	assert.equal(
		listEditorsMod.shoppingSourceLabel('recipe:r-orzo', recipesArray),
		'Recipe · Lemon Chickpea Orzo'
	);
	assert.equal(listEditorsMod.shoppingSourceLabel('recipe:r-blank', recipes), 'Recipe');
	assert.equal(listEditorsMod.shoppingSourceLabel('recipe:unknown', recipes), 'Recipe');
	assert.equal(listEditorsMod.shoppingSourceLabel('recipe:r-risotto'), 'Recipe');
	assert.equal(listEditorsMod.shoppingSourceLabel('recipe:missing', recipesArray), 'Recipe');
	assert.equal(
		listEditorsMod.shoppingSourceLabel('week:2026-12-07', recipes),
		'Meal plan · Dec 7 to 13'
	);
	assert.equal(
		listEditorsMod.shoppingSourceLabel('range:2026-12-05..2026-12-05', recipesArray),
		'Meal plan · Dec 5'
	);
	assert.equal(
		listEditorsMod.shoppingSourceLabel('range:2026-12-07..2026-12-13', recipes),
		'Meal plan · Dec 7 to 13'
	);
	assert.equal(
		listEditorsMod.shoppingSourceLabel('range:2026-11-29..2026-12-03', recipesArray),
		'Meal plan · Nov 29 to Dec 3'
	);
	assert.equal(
		listEditorsMod.shoppingSourceLabel('range:2026-12-28..2027-01-03', recipesArray),
		'Meal plan · Dec 28 to Jan 3'
	);
	assert.equal(listEditorsMod.shoppingSourceLabel('week:bad-date', recipes), 'Meal plan');
	assert.equal(listEditorsMod.shoppingSourceLabel('week:invalid', recipesArray), 'Meal plan');
	assert.equal(
		listEditorsMod.shoppingSourceLabel('range:2026-12-10..2026-12-01', recipes),
		'Meal plan'
	);
	assert.equal(listEditorsMod.shoppingSourceLabel(undefined, recipes), 'Added by you');
	assert.equal(listEditorsMod.shoppingSourceLabel('custom:other', recipes), 'Added by you');

	const shoppingViewSource = readRepoFile('src/lib/components/ShoppingView.svelte');
	const formStart = shoppingViewSource.indexOf('class="shopping-edit-form"');
	const formEnd = shoppingViewSource.indexOf('</form>', formStart);
	assert.notEqual(formStart, -1);
	assert.notEqual(formEnd, -1);
	const editFormMarkup = shoppingViewSource.slice(formStart, formEnd);
	assert.equal(editFormMarkup.includes('onblur'), false);
});

test('switchShoppingNoteDraft, commitShoppingNoteDraft, and clearShoppingItemNote manage shopper notes without marking generated quantities customized', () => {
	const items: ShoppingItem[] = [
		{
			id: 'wk-butter',
			name: 'butter',
			quantity: 2,
			unit: 'tbsp',
			checked: false,
			sourceKey: 'week:2026-12-07',
			requirementKey: 'butter::tbsp',
			requirementQuantity: 2
		},
		{
			id: 'sample-milk',
			name: 'milk',
			quantity: 1,
			unit: 'L',
			checked: false,
			sample: true,
			note: 'whole milk'
		}
	];

	assert.deepEqual(shoppingFocusSelectors('wk-butter', 'note'), [
		'[data-shopping-note-toggle="wk-butter"]',
		'[data-shopping-edit="wk-butter"]',
		'[data-shopping-check="wk-butter"]',
		'[data-shopping-reset-search]',
		'[data-shopping-complete-transfer]',
		'[data-shopping-browse]',
		'[data-shopping-quick-add]'
	]);

	// 1. Open note draft on generated week:* row, enter note, and switch to sample-milk -> auto-commits note without customized: true
	const firstSwitch = listEditorsMod.switchShoppingNoteDraft(items, '', null, items[0]);
	assert.equal(firstSwitch.id, 'wk-butter');
	assert.deepEqual(firstSwitch.draft, { id: 'wk-butter', note: '' });
	assert.equal(firstSwitch.snapshot.customized, undefined);

	const secondSwitch = listEditorsMod.switchShoppingNoteDraft(
		items,
		firstSwitch.id,
		{ id: 'wk-butter', note: '  aisle 4 coupon  ' },
		items[1]
	);
	assert.equal(items[0].note, 'aisle 4 coupon');
	assert.equal('customized' in items[0], false);
	assert.equal(secondSwitch.id, 'sample-milk');
	assert.deepEqual(secondSwitch.draft, { id: 'sample-milk', note: 'whole milk' });

	// 2. Editing a sample row's note promotes sample while omitting empty note on clear
	const committed = listEditorsMod.commitShoppingNoteDraft(items, 'sample-milk', {
		id: 'sample-milk',
		note: 'lactose-free'
	});
	assert.equal(committed, true);
	assert.equal(items[1].note, 'lactose-free');
	assert.equal('sample' in items[1], false);

	const cleared = listEditorsMod.clearShoppingItemNote(items, 'sample-milk');
	assert.equal(cleared, true);
	assert.equal('note' in items[1], false);
	assert.equal(listEditorsMod.clearShoppingItemNote(items, 'missing-id'), false);

	// 3. ShoppingView note form renders Save, Cancel, and Clear in order and omits blur auto-commits so Save, Cancel, Clear, and Escape remain explicit
	const shoppingViewSource = readRepoFile('src/lib/components/ShoppingView.svelte');
	const noteFormStart = shoppingViewSource.indexOf('class="shopping-note-form"');
	const noteFormEnd = shoppingViewSource.indexOf('</form>', noteFormStart);
	assert.notEqual(noteFormStart, -1);
	assert.notEqual(noteFormEnd, -1);
	const noteFormMarkup = shoppingViewSource.slice(noteFormStart, noteFormEnd);
	assert.equal(noteFormMarkup.includes('onblur'), false);
	const saveIdx = noteFormMarkup.indexOf('shopping-note-save');
	const cancelIdx = noteFormMarkup.indexOf('shopping-note-cancel');
	const clearIdx = noteFormMarkup.indexOf('shopping-note-clear');
	assert.ok(saveIdx !== -1 && cancelIdx !== -1 && clearIdx !== -1);
	assert.ok(saveIdx < cancelIdx && cancelIdx < clearIdx);
});

test('SHOPPING_SORT_OPTIONS and ShoppingView SSR render search input, sort selector, sorted rows, and Reset search zero-match empty state', () => {
	assert.deepEqual(listEditorsMod.SHOPPING_SORT_OPTIONS, [
		{ id: 'unpurchased-first', label: 'Unpurchased first' },
		{ id: 'name', label: 'Name A to Z' },
		{ id: 'order', label: 'List order' }
	]);

	const ShoppingViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ShoppingView.svelte'),
			'src/lib/components/ShoppingView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/kitchen-workflows.ts': workflowsMod,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/planner.ts': plannerMod
		},
		{},
		'ShoppingView.svelte'
	);

	const kitchen = dataMod.createInitialState();
	kitchen.shopping = [
		{
			id: 'garlic-powder',
			name: 'garlic powder',
			quantity: 1,
			unit: 'jar',
			checked: true
		},
		{
			id: 'garlic-cloves',
			name: 'garlic',
			quantity: 5,
			unit: 'cloves',
			checked: false,
			note: 'Check firm organic bulbs'
		},
		{
			id: 'milk-1',
			name: 'whole milk',
			quantity: 1,
			unit: 'L',
			checked: false
		}
	];

	// 1. Active search + unpurchased-first sort places active match before checked match and renders clear button + sort select
	const matchedHtml = render(ShoppingViewServer, {
		props: {
			kitchen,
			shoppingQuery: 'garlic',
			shoppingSort: 'unpurchased-first',
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.match(
		matchedHtml,
		/<input[^>]*type="search"[^>]*aria-label="Search shopping list"[^>]*value="garlic"/
	);
	assert.match(matchedHtml, /class="search-clear[^"]*"[^>]*aria-label="Clear search"/);
	assert.match(matchedHtml, /<select[^>]*id="shopping-sort-select"/);
	assert.match(matchedHtml, /Unpurchased first/);
	assert.match(matchedHtml, /Name A to Z/);
	assert.match(matchedHtml, /List order/);
	assert.equal(matchedHtml.includes('whole milk'), false);
	assert.ok(
		matchedHtml.indexOf('data-shopping-check="garlic-cloves"') <
			matchedHtml.indexOf('data-shopping-check="garlic-powder"'),
		'expected unpurchased garlic to render before checked garlic powder'
	);

	// 2. Zero-match query renders .filtered-shopping-empty with Reset all filters instead of .shopping-complete,
	//    and keeps the pantry transfer button visible with explicit global count
	const zeroMatchHtml = render(ShoppingViewServer, {
		props: {
			kitchen,
			shoppingQuery: 'saffron',
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.match(zeroMatchHtml, /class="empty-state filtered-shopping-empty"/);
	assert.match(zeroMatchHtml, /data-shopping-reset-search[^>]*>Reset all filters<\/button>/);
	assert.equal(zeroMatchHtml.includes('data-shopping-clear-search'), false);
	assert.match(
		zeroMatchHtml,
		/class="text-button shopping-transfer"[^>]*>Put all 1 purchased item in my pantry/
	);
	assert.equal(zeroMatchHtml.includes('shopping-complete'), false);
	assert.doesNotMatch(zeroMatchHtml, /All \d+ items? purchased/);

	// 2b. Zero-match query combined with additional filters renders both Reset all filters and Clear search
	const multiFilterEmptyHtml = render(ShoppingViewServer, {
		props: {
			kitchen,
			shoppingQuery: 'saffron',
			shoppingFilter: 'unpurchased',
			shoppingSourceFilter: 'recipe:soup',
			activeSourceOption: {
				key: 'recipe:soup',
				optionLabel: 'Recipe · Soup (0)',
				shortLabel: 'Recipe · Soup',
				count: 0,
				uncheckedCount: 0,
				checkedCount: 0,
				clearable: false
			},
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.match(
		multiFilterEmptyHtml,
		/Active filters: search "saffron" · Hide purchased · Recipe · Soup\. /
	);
	assert.match(multiFilterEmptyHtml, /data-shopping-reset-search[^>]*>Reset all filters<\/button>/);
	assert.match(multiFilterEmptyHtml, /data-shopping-clear-search[^>]*>Clear search<\/button>/);

	// 2c. Active search with visible checked item scopes the transfer button label to matching count
	assert.match(
		matchedHtml,
		/class="text-button shopping-transfer"[^>]*>Put 1 matching purchased item in my pantry/
	);

	// 2d. Pinned recentlyAddedShoppingIds renders manual item even when search and source filter would hide it
	const pinnedKitchen = dataMod.createInitialState();
	pinnedKitchen.shopping = [
		{
			id: 'spinach-1',
			name: 'spinach',
			quantity: 1,
			unit: 'bunch',
			checked: false,
			sourceKey: 'recipe:pasta'
		},
		{
			id: 'basil-1',
			name: 'basil',
			quantity: 1,
			unit: 'bunch',
			checked: false
		}
	];
	const pinnedHtml = render(ShoppingViewServer, {
		props: {
			kitchen: pinnedKitchen,
			shoppingQuery: 'spinach',
			shoppingSourceFilter: 'recipe:pasta',
			recentlyAddedShoppingIds: ['basil-1'],
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.match(pinnedHtml, /data-shopping-check="basil-1"/);
	assert.match(pinnedHtml, /data-shopping-check="spinach-1"/);

	// 3. Blank query with all items purchased under Hide purchased renders .shopping-complete
	const allPurchasedKitchen = dataMod.createInitialState();
	allPurchasedKitchen.shopping = [
		{ id: 'done-1', name: 'garlic', quantity: 2, unit: 'cloves', checked: true }
	];
	const completeHtml = render(ShoppingViewServer, {
		props: {
			kitchen: allPurchasedKitchen,
			shoppingFilter: 'unpurchased',
			shoppingQuery: '',
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.match(completeHtml, /class="shopping-complete"/);
	assert.equal(completeHtml.includes('filtered-shopping-empty'), false);
});

test('addQuickShoppingItems returns accepted IDs and formatPinnedQuickAddNotice describes active filters in one sentence', () => {
	const shopping: ShoppingItem[] = [
		{ id: 'checked-1', name: 'milk', quantity: 1, unit: 'L', checked: true }
	];
	const emptyResult = listEditorsMod.addQuickShoppingItems(shopping, '   ', false);
	assert.equal(emptyResult.cleared, false);
	assert.deepEqual(emptyResult.addedIds, []);

	const added = listEditorsMod.addQuickShoppingItems(shopping, '2 bunches basil', false);
	assert.equal(added.cleared, true);
	assert.equal(added.addedIds.length, 1);
	assert.equal(shopping[0].id, added.addedIds[0]);
	assert.equal(shopping[0].name, 'basil');
	assert.equal(shopping[0].sourceKey, undefined);

	assert.equal(
		listEditorsMod.formatPinnedQuickAddNotice([{ name: 'basil' }], { query: 'spinach' }),
		'Added basil — pinned while filtering by "spinach".'
	);
	assert.equal(
		listEditorsMod.formatPinnedQuickAddNotice([{ name: 'basil' }], {
			sourceLabel: 'Recipe · Tomato pasta'
		}),
		'Added basil — pinned while viewing Recipe · Tomato pasta.'
	);
	assert.equal(
		listEditorsMod.formatPinnedQuickAddNotice([{ name: 'basil' }, { name: 'cilantro' }], {
			query: 'spinach',
			sourceLabel: 'Recipe · Tomato pasta'
		}),
		'Added 2 items — pinned while filtering by "spinach" in Recipe · Tomato pasta.'
	);
});

test('adjustPantryItemQuantity and togglePantryItemStock clamp quantities, preserve restock baselines, and promote samples', () => {
	const initial: Ingredient[] = [
		{
			id: 'chickpeas',
			name: 'Chickpeas',
			quantity: 2,
			unit: 'can',
			category: 'Canned goods',
			sample: true
		},
		{
			id: 'butter',
			name: 'Butter',
			quantity: 0.5,
			unit: 'lb',
			category: 'Dairy & eggs',
			sample: true
		},
		{
			id: 'flour',
			name: 'Flour',
			quantity: 0,
			unit: 'g',
			category: 'Baking',
			sample: true
		}
	];

	// Decrementing a positive integer lowers quantity, preserves the pre-decrement baseline, and promotes sample
	const dec1 = adjustPantryItemQuantity(initial, 'chickpeas', -1);
	assert.equal(dec1[0]?.quantity, 1);
	assert.equal(dec1[0]?.restockQuantity, 2);
	assert.equal(dec1[0]?.sample, undefined);
	assert.equal(dec1[1]?.sample, true);

	// Decrementing a fractional quantity by its unit step preserves the high-water baseline through 0
	const decFracStep1 = adjustPantryItemQuantity(
		dec1,
		'butter',
		-workflowsMod.pantryQuantityStep('lb', 0.5)
	);
	assert.equal(decFracStep1[1]?.quantity, 0.25);
	assert.equal(decFracStep1[1]?.restockQuantity, 0.5);
	assert.equal(decFracStep1[1]?.sample, undefined);
	const decFrac = adjustPantryItemQuantity(
		decFracStep1,
		'butter',
		-workflowsMod.pantryQuantityStep('lb', 0.25)
	);
	assert.equal(decFrac[1]?.quantity, 0);
	assert.equal(decFrac[1]?.restockQuantity, 0.5);

	// Decrementing an already-depleted item is a no-op and preserves sample flag
	const decZero = adjustPantryItemQuantity(decFrac, 'flour', -1);
	assert.equal(decZero[2], decFrac[2]);
	assert.equal(decZero[2]?.quantity, 0);
	assert.equal(decZero[2]?.sample, true);

	// Incrementing clamps to MAX_SHOPPING_QUANTITY
	const maxList = adjustPantryItemQuantity(
		[{ id: 'bulk', name: 'Rice', quantity: MAX_SHOPPING_QUANTITY, unit: 'g', category: 'Grains' }],
		'bulk',
		1
	);
	assert.equal(maxList[0]?.quantity, MAX_SHOPPING_QUANTITY);

	// Toggling an in-stock item out of stock sets quantity to 0 and preserves restockQuantity
	const toggledOut = togglePantryItemStock(dec1, 'chickpeas');
	assert.equal(toggledOut[0]?.quantity, 0);
	assert.equal(toggledOut[0]?.restockQuantity, 2);

	// Toggling a depleted item with a restockQuantity baseline restores it
	const toggledBack = togglePantryItemStock(decFrac, 'butter');
	assert.equal(toggledBack[1]?.quantity, 0.5);
	assert.equal(toggledBack[1]?.restockQuantity, 0.5);

	// Toggling a depleted item without a prior baseline falls back to unit-aware defaultRestockQuantity
	const toggledDefault = togglePantryItemStock(decZero, 'flour');
	assert.equal(toggledDefault[2]?.quantity, workflowsMod.defaultRestockQuantity('g'));
	assert.equal(toggledDefault[2]?.quantity, 500);
	assert.equal(toggledDefault[2]?.restockQuantity, 500);
	assert.equal(toggledDefault[2]?.sample, undefined);
});

test('adjustPantryItemQuantity and togglePantryItemStock clear expired dates on 0-to-positive refill while preserving non-expired dates, positive-stock dates, and monotonic restock baselines', () => {
	const now = new Date(2026, 11, 10, 12, 0, 0);
	const initial: Ingredient[] = [
		{
			id: 'milk-depleted-expired',
			name: 'Milk',
			quantity: 0,
			unit: 'carton',
			category: 'Dairy & eggs',
			restockQuantity: 2,
			expires: '2026-12-05'
		},
		{
			id: 'yogurt-depleted-future',
			name: 'Yogurt',
			quantity: 0,
			unit: 'tub',
			category: 'Dairy & eggs',
			restockQuantity: 1,
			expires: '2026-12-15'
		},
		{
			id: 'cream-depleted-today',
			name: 'Heavy cream',
			quantity: 0,
			unit: 'cup',
			category: 'Dairy & eggs',
			restockQuantity: 1,
			expires: '2026-12-10'
		},
		{
			id: 'cheese-instock-expired',
			name: 'Cheddar',
			quantity: 1,
			unit: 'block',
			category: 'Dairy & eggs',
			expires: '2026-12-01'
		},
		{
			id: 'broth-depleted-expired-cup',
			name: 'Broth',
			quantity: 0,
			unit: 'cup',
			category: 'Soups & stocks',
			restockQuantity: 2,
			expires: '2026-12-01'
		}
	];

	// 0 -> >0 via plus stepper clears past expires date while preserving monotonic restockQuantity
	const incExpired = adjustPantryItemQuantity(initial, 'milk-depleted-expired', 1, now);
	assert.equal(incExpired[0]?.quantity, 1);
	assert.equal(incExpired[0]?.restockQuantity, 2);
	assert.equal('expires' in (incExpired[0] ?? {}), false);
	assert.equal(incExpired[0]?.expires, undefined);

	// 0 -> >0 via unit-aware fractional step (0.25 cup) clears past expires date and preserves baseline
	const incExpiredCup = adjustPantryItemQuantity(
		initial,
		'broth-depleted-expired-cup',
		workflowsMod.pantryQuantityStep('cup', 0),
		now
	);
	assert.equal(incExpiredCup[4]?.quantity, 0.25);
	assert.equal(incExpiredCup[4]?.restockQuantity, 2);
	assert.equal('expires' in (incExpiredCup[4] ?? {}), false);
	assert.equal(incExpiredCup[4]?.expires, undefined);

	// 0 -> >0 via stock toggle clears past expires date and restores restockQuantity
	const toggleExpired = togglePantryItemStock(initial, 'milk-depleted-expired', now);
	assert.equal(toggleExpired[0]?.quantity, 2);
	assert.equal(toggleExpired[0]?.restockQuantity, 2);
	assert.equal('expires' in (toggleExpired[0] ?? {}), false);
	assert.equal(toggleExpired[0]?.expires, undefined);

	// 0 -> >0 with future expires date preserves expires for both helpers
	const incFuture = adjustPantryItemQuantity(initial, 'yogurt-depleted-future', 1, now);
	assert.equal(incFuture[1]?.quantity, 1);
	assert.equal(incFuture[1]?.expires, '2026-12-15');

	const toggleFuture = togglePantryItemStock(initial, 'yogurt-depleted-future', now);
	assert.equal(toggleFuture[1]?.quantity, 1);
	assert.equal(toggleFuture[1]?.expires, '2026-12-15');

	// 0 -> >0 with today's expires date (status 'soon', not 'expired') preserves expires
	const toggleToday = togglePantryItemStock(initial, 'cream-depleted-today', now);
	assert.equal(toggleToday[2]?.quantity, 1);
	assert.equal(toggleToday[2]?.expires, '2026-12-10');

	// >0 -> >0 increment on an already in-stock expired item preserves expires
	const incAlreadyInStock = adjustPantryItemQuantity(initial, 'cheese-instock-expired', 1, now);
	assert.equal(incAlreadyInStock[3]?.quantity, 2);
	assert.equal(incAlreadyInStock[3]?.expires, '2026-12-01');

	// >0 -> 0 depletion via stepper and stock toggle preserves expires
	const decToZero = adjustPantryItemQuantity(initial, 'cheese-instock-expired', -1, now);
	assert.equal(decToZero[3]?.quantity, 0);
	assert.equal(decToZero[3]?.expires, '2026-12-01');

	const toggleToZero = togglePantryItemStock(initial, 'cheese-instock-expired', now);
	assert.equal(toggleToZero[3]?.quantity, 0);
	assert.equal(toggleToZero[3]?.expires, '2026-12-01');
});

test('unit-aware inline stepping preserves monotonic baselines across starter staples, bulk items, restock, and explicit edits', () => {
	let pantry: Ingredient[] = [
		{ id: 'oil', name: 'olive oil', quantity: 0.5, unit: 'cup', category: 'Oils & condiments' },
		{
			id: 'soy',
			name: 'low-sodium soy sauce',
			quantity: 0.25,
			unit: 'cup',
			category: 'Oils & condiments'
		},
		{ id: 'flour', name: 'flour', quantity: 500, unit: 'g', category: 'Baking' },
		{ id: 'eggs', name: 'eggs', quantity: 4, unit: 'whole', category: 'Dairy & eggs' }
	];

	// Olive oil: 0.5 cup -> 0.25 cup -> 0 cup, preserving restockQuantity = 0.5
	pantry = adjustPantryItemQuantity(pantry, 'oil', -workflowsMod.pantryQuantityStep('cup', 0.5));
	assert.equal(pantry[0]?.quantity, 0.25);
	assert.equal(pantry[0]?.restockQuantity, 0.5);
	pantry = adjustPantryItemQuantity(pantry, 'oil', -workflowsMod.pantryQuantityStep('cup', 0.25));
	assert.equal(pantry[0]?.quantity, 0);
	assert.equal(pantry[0]?.restockQuantity, 0.5);

	// Soy sauce: 0.25 cup -> 0 cup, preserving restockQuantity = 0.25
	pantry = adjustPantryItemQuantity(pantry, 'soy', -workflowsMod.pantryQuantityStep('cup', 0.25));
	assert.equal(pantry[1]?.quantity, 0);
	assert.equal(pantry[1]?.restockQuantity, 0.25);

	// Flour: 500 g -> 450 g, preserving restockQuantity = 500
	pantry = adjustPantryItemQuantity(pantry, 'flour', -workflowsMod.pantryQuantityStep('g', 500));
	assert.equal(pantry[2]?.quantity, 450);
	assert.equal(pantry[2]?.restockQuantity, 500);

	// Eggs: step 4 whole down 4 times to 0 while keeping restockQuantity = 4
	for (let expected = 3; expected >= 0; expected -= 1) {
		pantry = adjustPantryItemQuantity(
			pantry,
			'eggs',
			-workflowsMod.pantryQuantityStep('whole', expected + 1)
		);
		assert.equal(pantry[3]?.quantity, expected);
		assert.equal(pantry[3]?.restockQuantity, 4);
	}

	// Stepping up from 0 does not shrink the preserved baseline of 4
	const partialRefill = adjustPantryItemQuantity(
		pantry,
		'eggs',
		workflowsMod.pantryQuantityStep('whole', 0)
	);
	assert.equal(partialRefill[3]?.quantity, 1);
	assert.equal(partialRefill[3]?.restockQuantity, 4);

	// Toggling depleted eggs back in stock restores 4 whole
	const toggledEggs = togglePantryItemStock(pantry, 'eggs');
	assert.equal(toggledEggs[3]?.quantity, 4);
	assert.equal(toggledEggs[3]?.restockQuantity, 4);

	// Restocking depleted eggs via restockDepletedPantryItems uses baseline 4
	const restocked = workflowsMod.restockDepletedPantryItems(pantry, [], ['eggs']);
	const restockedEggs = restocked.shopping.find((item) => item.name === 'eggs');
	assert.equal(restockedEggs?.quantity, 4);
	assert.equal(restockedEggs?.unit, 'whole');

	// Stepping past the prior baseline raises both quantity and restockQuantity
	const raisedEggs = adjustPantryItemQuantity(toggledEggs, 'eggs', 1);
	assert.equal(raisedEggs[3]?.quantity, 5);
	assert.equal(raisedEggs[3]?.restockQuantity, 5);

	// Explicit inline Edit save lowers restockQuantity intentionally
	const explicitlyLowered = applyPantryDraft(raisedEggs, {
		id: 'eggs',
		name: 'eggs',
		quantity: '2',
		unit: 'whole',
		category: 'Dairy & eggs',
		expires: ''
	});
	assert.equal(explicitlyLowered[3]?.quantity, 2);
	assert.equal(explicitlyLowered[3]?.restockQuantity, 2);
});

test('pantryFocusSelectors supports dec, inc, and stock-toggle and PantryView SSR renders inline steppers and stock toggles', () => {
	const decSelectors = pantryFocusSelectors('row-1', 'dec');
	assert.equal(decSelectors[0], '.pantry-row:not([inert]) [data-pantry-dec="row-1"]');
	assert.equal(decSelectors[1], '.pantry-row:not([inert]) [data-pantry-inc="row-1"]');
	assert.equal(decSelectors[2], '.pantry-row:not([inert]) [data-pantry-stock-toggle="row-1"]');

	const incSelectors = pantryFocusSelectors('row-1', 'inc');
	assert.equal(incSelectors[0], '.pantry-row:not([inert]) [data-pantry-inc="row-1"]');
	assert.equal(incSelectors[1], '.pantry-row:not([inert]) [data-pantry-stock-toggle="row-1"]');

	const toggleSelectors = pantryFocusSelectors('row-1', 'stock-toggle');
	assert.equal(toggleSelectors[0], '.pantry-row:not([inert]) [data-pantry-stock-toggle="row-1"]');
	assert.equal(toggleSelectors[1], '.pantry-row:not([inert]) [data-pantry-edit="row-1"]');

	const ToggleButtonServer = componentModule(
		loadSvelteServerComponent(
			compileSvelteServer(
				readRepoFile('src/lib/components/ToggleButton.svelte'),
				'src/lib/components/ToggleButton.svelte'
			),
			{ svelte, '#lib/focus.ts': focusMod },
			{},
			'ToggleButton.svelte'
		)
	);
	const DisclosureButtonServer = componentModule(
		loadSvelteServerComponent(
			compileSvelteServer(
				readRepoFile('src/lib/components/DisclosureButton.svelte'),
				'src/lib/components/DisclosureButton.svelte'
			),
			{ svelte },
			{},
			'DisclosureButton.svelte'
		)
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
			'#lib/components/DisclosureButton.svelte': DisclosureButtonServer,
			'#lib/components/ToggleButton.svelte': ToggleButtonServer,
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

	const html = render(PantryViewServer, {
		props: {
			pantry: [
				{
					id: 'beans-in',
					name: 'Chickpeas',
					quantity: 1,
					unit: 'can',
					category: 'Canned goods'
				},
				{
					id: 'oil-frac',
					name: 'olive oil',
					quantity: 0.5,
					unit: 'cup',
					category: 'Oils & condiments'
				},
				{
					id: 'flour-bulk',
					name: 'Flour',
					quantity: 500,
					unit: 'g',
					category: 'Baking'
				},
				{
					id: 'eggs-out',
					name: 'Eggs',
					quantity: 0,
					unit: 'dozen',
					restockQuantity: 1,
					category: 'Dairy & eggs'
				}
			],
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
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {},
			onStartEdit: () => {},
			onSaveEdit: () => {},
			onCancelEdit: () => {},
			onAdjustQuantity: () => {},
			onToggleStock: () => {}
		}
	}).body;

	assert.match(
		html,
		/data-pantry-dec="beans-in"[^>]*aria-label="Decrease Chickpeas by 1 can"[^>]*title="Decrease Chickpeas by 1 can"/
	);
	assert.match(
		html,
		/data-pantry-inc="beans-in"[^>]*aria-label="Increase Chickpeas by 1 can"[^>]*title="Increase Chickpeas by 1 can"/
	);
	assert.match(
		html,
		/data-pantry-dec="oil-frac"[^>]*aria-label="Decrease olive oil by 0\.25 cup, 0\.5 cup"[^>]*title="Decrease olive oil by 0\.25 cup, 0\.5 cup"/
	);
	assert.match(
		html,
		/data-pantry-inc="oil-frac"[^>]*aria-label="Increase olive oil by 0\.25 cup, 0\.5 cup"[^>]*title="Increase olive oil by 0\.25 cup, 0\.5 cup"/
	);
	assert.match(
		html,
		/data-pantry-dec="flour-bulk"[^>]*aria-label="Decrease Flour by 50 g, 500 g"[^>]*title="Decrease Flour by 50 g, 500 g"/
	);
	assert.match(
		html,
		/data-pantry-inc="flour-bulk"[^>]*aria-label="Increase Flour by 50 g, 500 g"[^>]*title="Increase Flour by 50 g, 500 g"/
	);
	assert.match(
		html,
		/data-pantry-stock-toggle="beans-in"[^>]*aria-pressed="true"[^>]*aria-label="In stock Chickpeas, 1 can"[^>]*>In stock<\/button>/
	);
	assert.match(html, /data-pantry-dec="eggs-out"[^>]*disabled/);
	assert.match(
		html,
		/data-pantry-stock-toggle="eggs-out"[^>]*aria-pressed="false"[^>]*aria-label="Out of stock Eggs, 0 dozen"[^>]*>Out of stock<\/button>/
	);
});

test('addQuickShoppingItems attaches normalized store and ShoppingView SSR renders store rail, badges, and store-scoped transfer', () => {
	const shopping: AppState['shopping'] = [];
	const quickRes = listEditorsMod.addQuickShoppingItems(
		shopping,
		'2 bags rolled oats',
		false,
		'  Costco  '
	);
	assert.equal(quickRes.cleared, true);
	assert.equal(shopping.length, 1);
	assert.equal(shopping[0]?.store, 'Costco');

	const switched = listEditorsMod.switchShoppingDraft(shopping, '', null, shopping[0]!);
	assert.equal(switched.draft.store, 'Costco');

	const ShoppingViewServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ShoppingView.svelte'),
			'src/lib/components/ShoppingView.svelte'
		),
		{
			svelte,
			'svelte/animate': svelteAnimate,
			'@lucide/svelte': iconProxy,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/domain.ts': domainMod,
			'#lib/focus.ts': focusMod,
			'#lib/kitchen-workflows.ts': workflowsMod,
			'#lib/list-editors.ts': listEditorsMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/planner.ts': plannerMod
		},
		{},
		'ShoppingView.svelte'
	);

	const kitchen = dataMod.createInitialState();
	kitchen.shopping = [
		{ id: 'c1', name: 'Olive oil', quantity: 1, unit: 'bottle', checked: false, store: 'Costco' },
		{ id: 'c2', name: 'Greek yogurt', quantity: 1, unit: 'tub', checked: true, store: 'costco' },
		{
			id: 'tj1',
			name: 'Sourdough',
			quantity: 1,
			unit: 'loaf',
			checked: false,
			store: "Trader Joe's"
		},
		{ id: 'u1', name: 'Lemons', quantity: 3, unit: 'piece', checked: false }
	];

	const html = render(ShoppingViewServer, {
		props: {
			kitchen,
			shoppingStoreFilter: 'costco',
			quickAddStore: 'Costco',
			voiceBusy: false,
			commitInlineEdits: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {},
			onAddQuickItem: () => {},
			onRemoveItem: () => {},
			onStartEdit: () => {},
			onFinishEdit: () => {},
			onCancelEdit: () => {},
			onStartEditNote: () => {},
			onFinishEditNote: () => {},
			onClearNote: () => {},
			onCancelEditNote: () => {}
		}
	}).body;

	assert.match(html, /class="shopping-store-rail[^"]*"[^>]*aria-label="Store filters"/);
	assert.match(html, /data-shopping-store-option="all"[^>]*>[\s\S]*?All stores[\s\S]*?4/);
	assert.match(html, /aria-current="true"[^>]*data-shopping-store-option="costco"/);
	assert.match(html, /1 of 2 purchased/);
	assert.match(html, /data-shopping-store-badge="c1"[^>]*>Costco<\/span>/);
	assert.equal(html.includes('Sourdough'), false);
	assert.match(html, /Put 1 purchased item from Costco in my pantry/);
});
test('applyPantryDraft, createPantryDraft, validatePantryDraft, and buildPantryLocationSuggestions handle storage locations', () => {
	assert.equal(
		listEditorsMod.PANTRY_SORT_OPTIONS.some(
			(option) => option.id === 'location' && option.label === 'Location sections'
		),
		true
	);

	const initial: Ingredient[] = [
		{
			id: 'chickpeas-1',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can (15 oz)',
			category: 'Canned goods',
			sample: true
		},
		{
			id: 'yogurt-1',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy & eggs',
			location: 'Fridge'
		}
	];

	const untaggedDraft = listEditorsMod.createPantryDraft(initial[0]);
	assert.equal(untaggedDraft.location, '');
	const taggedDraft = listEditorsMod.createPantryDraft(initial[1]);
	assert.equal(taggedDraft.location, 'Fridge');

	// Assigning a canonical alias normalizes and promotes sample rows.
	const assigned = applyPantryDraft(initial, { ...untaggedDraft, location: '  cupboard ' });
	assert.equal(assigned[0].location, 'Pantry');
	assert.equal(assigned[0].sample, undefined);

	// Custom locations are trimmed and preserved.
	const custom = applyPantryDraft(assigned, {
		...listEditorsMod.createPantryDraft(assigned[0]),
		location: '  Basement   shelf  '
	});
	assert.equal(custom[0].location, 'Basement shelf');

	// Clearing location removes the key so strict schema validation passes.
	const cleared = applyPantryDraft(custom, {
		...listEditorsMod.createPantryDraft(custom[0]),
		location: '   '
	});
	assert.equal('location' in cleared[0], false);

	// Validation rejects >100 character locations.
	const invalid = formValidationMod.validatePantryDraft({
		name: 'chickpeas',
		quantity: 1,
		unit: 'can',
		category: 'Canned goods',
		location: 'L'.repeat(101),
		expires: ''
	});
	assert.equal(invalid.location, 'Use 100 characters or fewer.');

	const suggestions = listEditorsMod.buildPantryLocationSuggestions([
		{ key: 'fridge', label: 'Fridge', count: 1 },
		{ key: 'basement shelf', label: 'Basement shelf', count: 1 },
		{ key: 'unassigned', label: 'Unassigned', count: 2 }
	]);
	assert.deepEqual(suggestions, [
		'Fridge',
		'Freezer',
		'Pantry',
		'Countertop',
		'Spice rack',
		'Basement shelf'
	]);
});

test('PantryView SSR renders location filter tabs, row location badges, inline Storage location input, and collapsible location sections', () => {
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

	const pantry: Ingredient[] = [
		{
			id: 'chickpeas-1',
			name: 'chickpeas',
			quantity: 1,
			unit: 'can',
			category: 'Canned goods',
			location: 'Pantry'
		},
		{
			id: 'yogurt-1',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy & eggs',
			location: 'Fridge'
		},
		{
			id: 'salt-1',
			name: 'Sea salt',
			quantity: 1,
			unit: 'box',
			category: 'Spices'
		}
	];

	const baseProps = {
		pantry,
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
		onCancelScan: () => {},
		onUseFirst: () => {},
		onCookFromPantry: () => {}
	};

	const groupedHtml = render(PantryViewServer, {
		props: {
			...baseProps,
			pantrySort: 'location' as const,
			pantryDraft: listEditorsMod.createPantryDraft(pantry[0])
		}
	}).body;

	assert.match(groupedHtml, /aria-label="Filter pantry by storage location"/);
	assert.match(
		groupedHtml,
		/data-location="all"[^>]*aria-pressed="true"[^>]*>(?:<!---->)?All locations/
	);
	assert.match(groupedHtml, /data-location="fridge"/);
	assert.match(groupedHtml, /data-location="pantry"/);
	assert.match(groupedHtml, /data-location="unassigned"/);
	assert.match(groupedHtml, /id="pantry-location-group-fridge"/);
	assert.match(groupedHtml, /id="pantry-location-group-pantry"/);
	assert.match(groupedHtml, /id="pantry-location-group-unassigned"/);
	assert.match(groupedHtml, /class="location-badge[^"]*">Fridge<\/span>/);
	assert.match(
		groupedHtml,
		/id="pantry-location-chickpeas-1"[^>]*list="pantry-location-suggestions"/
	);
	assert.match(groupedHtml, /<datalist id="pantry-location-suggestions">/);
	assert.match(groupedHtml, /<option value="Countertop"><\/option>/);

	const filteredFridgeHtml = render(PantryViewServer, {
		props: {
			...baseProps,
			pantryLocation: 'Fridge'
		}
	}).body;
	assert.match(filteredFridgeHtml, /data-location="fridge"[^>]*aria-pressed="true"/);
	assert.match(filteredFridgeHtml, /Greek yogurt/);
	assert.doesNotMatch(filteredFridgeHtml, /chickpeas/);
	assert.doesNotMatch(filteredFridgeHtml, /Sea salt/);

	const filteredUnassignedHtml = render(PantryViewServer, {
		props: {
			...baseProps,
			pantryLocation: 'Unassigned'
		}
	}).body;
	assert.match(filteredUnassignedHtml, /data-location="unassigned"[^>]*aria-pressed="true"/);
	assert.match(filteredUnassignedHtml, /Sea salt/);
	assert.doesNotMatch(filteredUnassignedHtml, /Greek yogurt/);
});
test('buildPantryStockOptions includes Low stock and createPantryDraft/applyPantryDraft/validatePantryDraft manage minQuantity', () => {
	assert.deepEqual(
		listEditorsMod.buildPantryStockOptions({ total: 5, inStock: 4, lowStock: 2, depleted: 1 }),
		[
			{ id: 'all', label: 'All stock', count: 5 },
			{ id: 'in-stock', label: 'In stock', count: 4 },
			{ id: 'low-stock', label: 'Low stock', count: 2 },
			{ id: 'out-of-stock', label: 'Out of stock', count: 1 }
		]
	);

	const baseItem = {
		id: 'oil-1',
		name: 'Olive oil',
		quantity: 200,
		unit: 'ml',
		category: 'Oils & condiments'
	};
	const initialDraft = listEditorsMod.createPantryDraft(baseItem);
	assert.equal(initialDraft.minQuantity, null);

	// Setting a valid minQuantity saves it on the pantry item
	const withMin = listEditorsMod.applyPantryDraft([baseItem], {
		...initialDraft,
		minQuantity: '500'
	});
	assert.equal(withMin[0]?.minQuantity, 500);

	// Clearing minQuantity omits the property completely
	const clearedDraft = listEditorsMod.createPantryDraft(withMin[0]!);
	assert.equal(clearedDraft.minQuantity, 500);
	const cleared = listEditorsMod.applyPantryDraft(withMin, {
		...clearedDraft,
		minQuantity: ''
	});
	assert.equal('minQuantity' in (cleared[0] ?? {}), false);

	// Validation allows blank and positive values up to 1,000,000, rejects <= 0 or > 1,000,000
	assert.equal(
		formValidationMod.validatePantryDraft({
			...initialDraft,
			name: 'Olive oil',
			minQuantity: ''
		}).minQuantity,
		''
	);
	assert.equal(
		formValidationMod.validatePantryDraft({
			...initialDraft,
			name: 'Olive oil',
			minQuantity: 500
		}).minQuantity,
		''
	);
	assert.match(
		formValidationMod.validatePantryDraft({
			...initialDraft,
			name: 'Olive oil',
			minQuantity: 0
		}).minQuantity,
		/greater than 0/
	);
	assert.match(
		formValidationMod.validatePantryDraft({
			...initialDraft,
			name: 'Olive oil',
			minQuantity: -5
		}).minQuantity,
		/greater than 0/
	);
	assert.match(
		formValidationMod.validatePantryDraft({
			...initialDraft,
			name: 'Olive oil',
			minQuantity: 1_000_001
		}).minQuantity,
		/1,000,000/
	);
});

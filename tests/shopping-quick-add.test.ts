import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as dataMod from '../src/lib/data.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import * as plannerMod from '../src/lib/planner.ts';
import {
	addQuickShoppingItems,
	buildShoppingQuickAddIndex,
	formatSuggestionQuantityLabel,
	parseQuickAddLeadingQuantity,
	rankShoppingQuickAddSuggestions
} from '../src/lib/list-editors.ts';
import type { AppState } from '../src/lib/types.ts';
import {
	compileSvelteServer,
	defaultMotionStub,
	iconProxy,
	loadSvelteServerComponent,
	readRepoFile
} from './helpers/svelte-vm-registry.ts';

function makeKitchen(overrides?: Partial<Pick<AppState, 'pantry' | 'recipes' | 'shopping'>>) {
	const base = dataMod.createInitialState();
	return {
		...base,
		pantry: overrides?.pantry ?? [],
		recipes: overrides?.recipes ?? [],
		shopping: overrides?.shopping ?? []
	};
}

test('buildShoppingQuickAddIndex deduplicates pantry, recipes, and shopping with canonical names, units, and On list labels', () => {
	const kitchen = makeKitchen({
		pantry: [
			{
				id: 'p-milk',
				name: 'Milk',
				quantity: 0,
				unit: 'cartons',
				category: 'Dairy & eggs',
				restockQuantity: 2
			},
			{
				id: 'p-olive',
				name: 'Olive oil',
				quantity: 1,
				unit: 'bottles',
				category: 'Oils & condiments'
			}
		],
		recipes: [
			{
				id: 'r-1',
				title: 'Herb bowl',
				description: '',
				image: '',
				time: 15,
				servings: 2,
				difficulty: 'Easy',
				cuisine: 'Mediterranean',
				tags: [],
				ingredients: [
					{ name: 'milk', quantity: 1, unit: 'cup' },
					{ name: 'Mint leaves', quantity: 1, unit: 'bunches' },
					{ name: 'Olive oil', quantity: 2, unit: 'tbsp' }
				],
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
				}
			},
			{
				id: 'r-hidden',
				title: 'Hidden recipe',
				description: '',
				image: '',
				time: 10,
				servings: 1,
				difficulty: 'Easy',
				cuisine: 'Other',
				tags: [],
				hidden: true,
				ingredients: [{ name: 'Secret spice', quantity: 1, unit: 'tsp' }],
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
				}
			}
		],
		shopping: [
			{
				id: 's-olive',
				name: 'olive oil',
				quantity: 1,
				unit: 'bottle',
				checked: false
			},
			{
				id: 's-bread',
				name: 'Sourdough bread',
				quantity: 1,
				unit: 'loaves',
				checked: false
			}
		]
	});

	const index = buildShoppingQuickAddIndex(kitchen);
	const byId = new Map(index.map((entry) => [entry.id, entry]));

	assert.equal(byId.size, 4);
	assert.equal(byId.has('secret spice'), false);

	const milk = byId.get('milk');
	assert.ok(milk);
	assert.equal(milk.name, 'Milk');
	assert.equal(milk.unit, 'carton');
	assert.equal(milk.category, 'Dairy & eggs');
	assert.equal(milk.sourceLabel, 'Pantry');
	assert.equal(milk.lowStock, true);
	assert.equal(milk.hasRestock, true);
	assert.equal(milk.recipeCount, 1);

	const mint = byId.get('mint leaf');
	assert.ok(mint);
	assert.equal(mint.name, 'Mint leaves');
	assert.equal(mint.unit, 'bunch');
	assert.equal(mint.sourceLabel, 'Recipe');
	assert.equal(mint.category, 'Produce');

	const oliveOil = byId.get('olive oil');
	assert.ok(oliveOil);
	assert.equal(oliveOil.name, 'Olive oil');
	assert.equal(oliveOil.unit, 'bottle');
	assert.equal(oliveOil.onList, true);
	assert.equal(oliveOil.sourceLabel, 'On list');

	const bread = byId.get('sourdough bread');
	assert.ok(bread);
	assert.equal(bread.unit, 'loaf');
	assert.equal(bread.sourceLabel, 'On list');
});

test('parseQuickAddLeadingQuantity preserves integers, decimals, and fractions while ignoring non-positive quantities', () => {
	assert.deepEqual(parseQuickAddLeadingQuantity('2 mi'), {
		quantity: 2,
		rawQuantity: '2',
		query: 'mi'
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('1.5 milk'), {
		quantity: 1.5,
		rawQuantity: '1.5',
		query: 'milk'
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('1/2 cup'), {
		quantity: 0.5,
		rawQuantity: '1/2',
		query: 'cup'
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('½ mi'), {
		quantity: 0.5,
		rawQuantity: '½',
		query: 'mi'
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('2x eggs'), {
		quantity: 2,
		rawQuantity: '2',
		query: 'eggs'
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('2 '), {
		quantity: 2,
		rawQuantity: '2',
		query: ''
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('0 milk'), {
		rawQuantity: '',
		query: '0 milk'
	});
	assert.deepEqual(parseQuickAddLeadingQuantity('olive oil'), {
		rawQuantity: '',
		query: 'olive oil'
	});

	assert.equal(formatSuggestionQuantityLabel('carton'), 'carton');
	assert.equal(formatSuggestionQuantityLabel('carton', 1), '1 carton');
	assert.equal(formatSuggestionQuantityLabel('carton', 2), '2 cartons');
	assert.equal(formatSuggestionQuantityLabel('bunch', 2), '2 bunches');
	assert.equal(formatSuggestionQuantityLabel('tbsp', 2), '2 tbsp');
	assert.equal(formatSuggestionQuantityLabel('each', 2), '2');
});

test('rankShoppingQuickAddSuggestions ranks by prefix relevance first, then boosts low-stock and restock pantry staples, and caps at 5', () => {
	const kitchen = makeKitchen({
		pantry: [
			{
				id: 'p-1',
				name: 'Miso paste',
				quantity: 3,
				unit: 'tbsp',
				category: 'Oils & condiments'
			},
			{
				id: 'p-2',
				name: 'Milk',
				quantity: 0,
				unit: 'carton',
				category: 'Dairy & eggs',
				restockQuantity: 2
			},
			{
				id: 'p-3',
				name: 'Millet',
				quantity: 2,
				unit: 'cup',
				category: 'Grains',
				restockQuantity: 1
			},
			{
				id: 'p-4',
				name: 'Almond milk',
				quantity: 0,
				unit: 'carton',
				category: 'Dairy & eggs',
				restockQuantity: 2
			},
			{
				id: 'p-5',
				name: 'Mini carrots',
				quantity: 1,
				unit: 'bag',
				category: 'Produce'
			},
			{
				id: 'p-6',
				name: 'Mirin',
				quantity: 1,
				unit: 'bottle',
				category: 'Oils & condiments'
			}
		],
		recipes: [
			{
				id: 'r-1',
				title: 'Mint salad',
				description: '',
				image: '',
				time: 10,
				servings: 2,
				difficulty: 'Easy',
				cuisine: 'Other',
				tags: [],
				ingredients: [{ name: 'Mint leaves', quantity: 1, unit: 'bunch' }],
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
				}
			}
		]
	});

	const index = buildShoppingQuickAddIndex(kitchen);
	const ranked = rankShoppingQuickAddSuggestions(index, '2 mi');

	assert.equal(ranked.length, 5);
	// Prefix matches ("mi...") beat word-prefix ("Almond milk") even though Almond milk is low stock
	assert.equal(ranked[0].name, 'Milk');
	assert.equal(ranked[0].quantity, 2);
	assert.equal(ranked[0].quantityLabel, '2 cartons');
	assert.equal(ranked[0].quickAddText, '2 carton Milk');
	assert.equal(ranked[0].sourceLabel, 'Pantry');
	// Next prefix match with restockQuantity beats regular pantry & recipe
	assert.equal(ranked[1].name, 'Millet');
	// Word-prefix "Almond milk" is pushed below the 5 prefix matches
	assert.equal(
		ranked.some((item) => item.name === 'Almond milk'),
		false
	);
});

test('rankShoppingQuickAddSuggestions filters 1,000 pantry items and 1,000 shopping items synchronously under 16ms', () => {
	const pantry = Array.from({ length: 1_000 }, (_, i) => ({
		id: `p-${i}`,
		name: i === 500 ? 'Milk' : `Pantry staple ${i}`,
		quantity: i % 5 === 0 ? 0 : 2,
		unit: i % 2 === 0 ? 'carton' : 'bag',
		category: 'Pantry',
		...(i % 3 === 0 ? { restockQuantity: 2 } : {})
	}));
	const shopping = Array.from({ length: 1_000 }, (_, i) => ({
		id: `s-${i}`,
		name: i === 250 ? 'Olive oil' : `Shopping item ${i}`,
		quantity: 1,
		unit: 'each',
		checked: false
	}));

	const index = buildShoppingQuickAddIndex({ pantry, recipes: [], shopping });
	// Warm up JIT once before measuring
	rankShoppingQuickAddSuggestions(index, '2 pa');

	const start = performance.now();
	const results = rankShoppingQuickAddSuggestions(index, '2 mi');
	const elapsedMs = performance.now() - start;

	assert.equal(results[0]?.name, 'Milk');
	assert.ok(
		elapsedMs < 16,
		`Expected synchronous filtering under 16ms for 2,000 items, took ${elapsedMs.toFixed(2)}ms`
	);
});

test('addQuickShoppingItems preserves canonical suggestion name, unit, category, and leading quantity while keeping free-text and voice parsing intact', () => {
	const shopping: AppState['shopping'] = [
		{ id: 'checked-1', name: 'Eggs', quantity: 1, unit: 'dozen', checked: true }
	];

	const suggestionResult = addQuickShoppingItems(shopping, '2 mi', false, {
		name: 'Milk',
		quantity: 2,
		unit: 'cartons',
		category: 'Dairy & eggs'
	});
	assert.equal(suggestionResult.cleared, true);
	assert.equal(suggestionResult.addedIds.length, 1);
	assert.equal(shopping[0].name, 'Milk');
	assert.equal(shopping[0].quantity, 2);
	assert.equal(shopping[0].unit, 'carton');
	assert.equal(shopping[0].category, 'Dairy & eggs');
	assert.equal(shopping[1].id, 'checked-1');

	// Suggestion selection with store tag attaches normalized store
	const storedSuggestionResult = addQuickShoppingItems(
		shopping,
		'1 butter',
		false,
		{
			name: 'Butter',
			quantity: 1,
			unit: 'lb',
			category: 'Dairy & eggs'
		},
		'  Costco  '
	);
	assert.equal(storedSuggestionResult.cleared, true);
	assert.equal(storedSuggestionResult.addedIds.length, 1);
	const storedButter = shopping.find((item) => item.id === storedSuggestionResult.addedIds[0]);
	assert.equal(storedButter?.name, 'Butter');
	assert.equal(storedButter?.store, 'Costco');

	// Voice dictation multi-item parsing continues to work unchanged
	const voiceResult = addQuickShoppingItems(shopping, '2 lemons, 1 lb pasta', true);
	assert.equal(voiceResult.cleared, true);
	assert.equal(voiceResult.addedIds.length, 2);
	assert.equal(
		shopping.some((item) => item.name === 'lemons' && item.quantity === 2),
		true
	);
	assert.equal(
		shopping.some((item) => item.name === 'pasta' && item.unit === 'lb'),
		true
	);
});

test('ShoppingView compiles with zero warnings, renders accessible combobox attributes, and enforces 44px suggestion rows', () => {
	const source = readRepoFile('src/lib/components/ShoppingView.svelte');
	// Both client and server compiles must have 0 warnings
	assert.equal(
		compile(source, { filename: 'src/lib/components/ShoppingView.svelte', generate: 'client' })
			.warnings.length,
		0
	);
	const ShoppingViewServer = loadSvelteServerComponent(
		compileSvelteServer(source, 'src/lib/components/ShoppingView.svelte'),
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

	const kitchen = makeKitchen({
		pantry: [{ id: 'p-1', name: 'Milk', quantity: 0, unit: 'carton', category: 'Dairy & eggs' }]
	});
	const html = render(ShoppingViewServer, {
		props: {
			kitchen,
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

	assert.match(html, /data-shopping-quick-add/);
	assert.match(html, /role="combobox"/);
	assert.match(html, /aria-autocomplete="list"/);
	assert.match(html, /aria-expanded="false"/);
	// Touch target guardrail: 44px minimum height on suggestion option rows
	assert.match(source, /\.shopping-suggestion-option\s*\{[^}]*min-height:\s*44px/);
});

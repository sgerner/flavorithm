import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createInitialState,
	createNewUserState,
	seedPantry,
	seedRecipes
} from '../src/lib/data.ts';
import {
	cuisineMatchWeight,
	evaluateRecipeConflicts,
	evaluateRecipeConflictsMap,
	formatSavedPreferencesSummary,
	hasActiveDietaryRestrictions,
	normalizeDiet,
	rankPantryRecipes,
	rankRecipes
} from '../src/lib/discovery.ts';
import {
	buildScopedShoppingLists,
	buildShoppingList,
	consumeRecipeFromPantry,
	deductRecipeFromPantry,
	formatRecipeQuantity,
	indexUsablePantry,
	matchesPantryReadiness,
	matchRecipePantry,
	msUntilNextLocalMidnight,
	normalizeName,
	parseCalendarDate,
	parseIngredientBatch,
	parseIngredientLine,
	parseIngredientLines,
	preferenceSummary,
	resolveShoppingQuantity,
	singularizeWord,
	splitIngredientSegments,
	unitInfo
} from '../src/lib/domain.ts';
import {
	addPantryItems,
	clearSampleData,
	completeMeal,
	parseIngredientBatch as workflowParseIngredientBatch,
	splitIngredientSegments as workflowSplitIngredientSegments,
	transferPurchasedItemsToPantry,
	upsertMeal
} from '../src/lib/kitchen-workflows.ts';
import { recipeHandsOnTime } from '../src/lib/recipe-draft.ts';
import type { Ingredient, Meal, Recipe } from '../src/lib/types.ts';

function recipe(overrides: Partial<Recipe> = {}): Recipe {
	return {
		id: 'pasta',
		title: 'Herby pasta',
		description: '',
		image: '',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['quick', 'vegetarian'],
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

function pantry(name: string, quantity: number, unit: string, expires?: string): Ingredient {
	return { id: `${name}-${unit}`, name, quantity, unit, category: 'Test', expires };
}

test('deduplicates common ingredient names and converts compatible units before subtracting pantry', () => {
	const recipes = [
		recipe({
			ingredients: [
				{ name: 'olive oil', quantity: 1, unit: 'cup' },
				{ name: 'green onions', quantity: 2, unit: 'whole' }
			]
		}),
		recipe({
			id: 'soup',
			ingredients: [
				{ name: 'extra virgin olive oil', quantity: 1, unit: 'tbsp' },
				{ name: 'scallions', quantity: 1, unit: 'piece' }
			]
		})
	];
	const result = buildShoppingList(recipes, [
		pantry('olive oil', 0.25, 'cup'),
		pantry('green onion', 1, 'each')
	]);
	const oil = result.find((item) => item.name === 'olive oil');
	const scallions = result.find((item) => item.name === 'green onions');
	assert.ok(oil);
	assert.equal(oil.unit, 'cup');
	assert.ok(Math.abs(oil.quantity - 0.81) < 0.01);
	assert.ok(scallions);
	assert.equal(scallions.quantity, 2);
	assert.equal(scallions.unit, 'each');
});

test('an explicit meal plan scales servings and excludes unplanned recipes', () => {
	const recipes = [
		recipe({ ingredients: [{ name: 'rice', quantity: 1, unit: 'cup' }] }),
		recipe({
			id: 'soup',
			title: 'Soup',
			ingredients: [{ name: 'lentils', quantity: 2, unit: 'cups' }]
		})
	];
	const meals: Meal[] = [
		{ id: 'dinner', date: '2026-10-22', slot: 'Dinner', recipeId: 'pasta', servings: 4 }
	];
	const result = buildShoppingList(recipes, [], meals);
	assert.deepEqual(
		result.map(({ name, quantity }) => ({ name, quantity })),
		[{ name: 'rice', quantity: 2 }]
	);
	assert.deepEqual(buildShoppingList(recipes, [], []), []);
});

test('shopping allocates pantry lots by meal date so expired leftovers do not cover later meals', () => {
	const tomatoRecipe = recipe({
		servings: 2,
		ingredients: [{ name: 'tomato', quantity: 50, unit: 'g' }]
	});
	const result = buildShoppingList(
		[tomatoRecipe],
		[
			pantry('tomato', 100, 'g', '2026-10-24'),
			{ ...pantry('tomatoes', 50, 'g'), expires: '2026-10-31' }
		],
		[
			{ id: 'later', date: '2026-10-26', slot: 'Dinner', recipeId: 'pasta', servings: 4 },
			{ id: 'earlier', date: '2026-10-22', slot: 'Dinner', recipeId: 'pasta', servings: 2 }
		],
		new Date(2026, 9, 20, 12)
	);

	assert.equal(result.length, 1);
	assert.equal(result[0].name, 'tomato');
	assert.equal(result[0].quantity, 50);
	assert.equal(result[0].unit, 'g');
});

test('parseCalendarDate validates real calendar dates and keeps ISO date prefixes across timezones', () => {
	assert.deepEqual(parseCalendarDate('2026-10-22'), { year: 2026, month: 9, day: 22 });
	assert.deepEqual(parseCalendarDate('2024-02-29'), { year: 2024, month: 1, day: 29 });
	assert.deepEqual(parseCalendarDate('2026-11-19T00:00:00Z'), { year: 2026, month: 10, day: 19 });
	assert.deepEqual(parseCalendarDate('2026-11-19T23:59:59.000+05:30'), {
		year: 2026,
		month: 10,
		day: 19
	});
	assert.equal(parseCalendarDate('2026-02-29'), undefined);
	assert.equal(parseCalendarDate('2026-02-30'), undefined);
	assert.equal(parseCalendarDate('2026-02-30T00:00:00Z'), undefined);
	assert.equal(parseCalendarDate('2026-11-19T25:00:00Z'), undefined);
	assert.equal(parseCalendarDate('10/22/2026'), undefined);
	assert.equal(parseCalendarDate('soon'), undefined);
	assert.equal(parseCalendarDate(''), undefined);
});

test('overdue meals enforce a today floor while keeping today-expiring, ISO, and blank lots usable', () => {
	const tomatoRecipe = recipe({
		servings: 2,
		ingredients: [{ name: 'tomato', quantity: 50, unit: 'g' }]
	});
	const now = new Date(2026, 9, 22, 12);

	const expiredAndInvalidSkipped = buildShoppingList(
		[tomatoRecipe],
		[
			pantry('tomato', 50, 'g', '2026-10-21'),
			{ ...pantry('tomato', 50, 'g'), id: 'invalid-feb', expires: '2026-02-30' },
			{ ...pantry('tomato', 50, 'g'), id: 'invalid-text', expires: 'next week' }
		],
		[{ id: 'overdue', date: '2026-10-20', slot: 'Dinner', recipeId: 'pasta', servings: 2 }],
		now
	);
	assert.equal(expiredAndInvalidSkipped.length, 1);
	assert.equal(expiredAndInvalidSkipped[0].quantity, 50);

	const todayFloorAllocation = buildShoppingList(
		[tomatoRecipe],
		[
			{ ...pantry('tomato', 50, 'g'), id: 'today-lot', expires: '2026-10-22' },
			{ ...pantry('tomato', 25, 'g'), id: 'blank-lot', expires: '' }
		],
		[
			{ id: 'future', date: '2026-10-25', slot: 'Dinner', recipeId: 'pasta', servings: 2 },
			{ id: 'overdue', date: '2026-10-20', slot: 'Dinner', recipeId: 'pasta', servings: 2 }
		],
		now
	);
	assert.equal(todayFloorAllocation.length, 1);
	assert.equal(todayFloorAllocation[0].quantity, 25);

	const isoUtcSameDay = buildShoppingList(
		[tomatoRecipe],
		[pantry('tomato', 50, 'g', '2026-11-19T00:00:00Z')],
		[{ id: 'same-day', date: '2026-11-19', slot: 'Dinner', recipeId: 'pasta', servings: 2 }],
		new Date(2026, 10, 19, 20)
	);
	assert.deepEqual(isoUtcSameDay, []);

	const invalidNow = buildShoppingList(
		[tomatoRecipe],
		[pantry('tomato', 50, 'g', '2000-01-01')],
		undefined,
		new Date(Number.NaN)
	);
	assert.equal(invalidNow.length, 1);
	assert.equal(invalidNow[0].quantity, 50);

	// Malformed expiry lots are rejected before unit registration so they never alter unit selection
	const malformedUnitIgnored = buildShoppingList(
		[recipe({ ingredients: [{ name: 'flour', quantity: 1, unit: 'kg' }] })],
		[
			{ ...pantry('flour', 1, 'lb'), id: 'malformed-lb', expires: '2026-02-30' },
			pantry('flour', 0.996, 'kg')
		],
		undefined,
		now
	);
	assert.deepEqual(
		malformedUnitIgnored.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[{ name: 'flour', quantity: 4, unit: 'g' }]
	);
	assert.deepEqual(buildShoppingList([], [pantry('flour', 1, 'kg')]), []);
	assert.deepEqual(
		buildShoppingList(
			[tomatoRecipe],
			[pantry('tomato', 50, 'g')],
			[{ id: 'missing', date: '2026-10-22', slot: 'Dinner', recipeId: 'unknown', servings: 2 }],
			now
		),
		[]
	);
});

test('a blank recipe serving baseline cannot use pantry stock to claim the recipe is covered', () => {
	const recipeWithBlankServings = recipe({
		servings: '' as unknown as number,
		ingredients: [{ name: 'egg', quantity: 2, unit: 'each' }]
	});
	const result = buildShoppingList([recipeWithBlankServings], [pantry('eggs', 2, 'each')]);

	assert.equal(result.length, 1);
	assert.equal(result[0].quantity, 2);
});

test('standard culinary volume units convert while package sizes remain unrelated', () => {
	const recipes = [recipe({ ingredients: [{ name: 'broth', quantity: 1, unit: 'quart' }] })];
	const covered = buildShoppingList(recipes, [pantry('broth', 2, 'pints')]);
	assert.deepEqual(covered, []);

	const packageSizeIsUnknown = buildShoppingList(recipes, [pantry('broth', 1, 'package')]);
	assert.equal(packageSizeIsUnknown.length, 1);
	assert.equal(packageSizeIsUnknown[0].quantity, 1);
	assert.equal(packageSizeIsUnknown[0].unit, 'qt');
});

test('shopping unit selection is invariant to recipe order and downscales small remainders within unit systems', () => {
	const cupRecipe = recipe({
		id: 'cup-oil',
		ingredients: [{ name: 'olive oil', quantity: 1, unit: 'cup' }]
	});
	const tbspRecipe = recipe({
		id: 'tbsp-oil',
		ingredients: [{ name: 'olive oil', quantity: 1, unit: 'tbsp' }]
	});
	const pantryOil = [pantry('olive oil', 0.25, 'cup')];
	const cupFirst = buildShoppingList([cupRecipe, tbspRecipe], pantryOil);
	const tbspFirst = buildShoppingList([tbspRecipe, cupRecipe], pantryOil);
	assert.deepEqual(tbspFirst, cupFirst);
	assert.equal(cupFirst[0]?.unit, 'cup');
	assert.equal(cupFirst[0]?.quantity, 0.8125);

	const gramPantryDeficit = buildShoppingList(
		[recipe({ ingredients: [{ name: 'flour', quantity: 1, unit: 'kg' }] })],
		[pantry('flour', 996, 'g')]
	);
	assert.equal(gramPantryDeficit.length, 1);
	assert.equal(gramPantryDeficit[0].quantity, 4);
	assert.equal(gramPantryDeficit[0].unit, 'g');

	const kilogramOnlyDeficit = buildShoppingList(
		[recipe({ ingredients: [{ name: 'flour', quantity: 1, unit: 'kg' }] })],
		[pantry('flour', 0.996, 'kg')]
	);
	assert.equal(kilogramOnlyDeficit.length, 1);
	assert.equal(kilogramOnlyDeficit[0].quantity, 4);
	assert.equal(kilogramOnlyDeficit[0].unit, 'g');

	const customaryMassDeficit = buildShoppingList(
		[recipe({ ingredients: [{ name: 'butter', quantity: 1, unit: 'lb' }] })],
		[pantry('butter', 0.99, 'lb')]
	);
	assert.equal(customaryMassDeficit.length, 1);
	assert.equal(customaryMassDeficit[0].unit, 'oz');
	assert.equal(customaryMassDeficit[0].quantity, 0.16);

	const metricVolumeDeficit = buildShoppingList(
		[recipe({ ingredients: [{ name: 'milk', quantity: 1, unit: 'l' }] })],
		[pantry('milk', 0.98, 'l')]
	);
	assert.equal(metricVolumeDeficit.length, 1);
	assert.equal(metricVolumeDeficit[0].unit, 'ml');
	assert.equal(metricVolumeDeficit[0].quantity, 20);
});

test('clamps sub-0.00001 base floating-point drift while preserving 1 mg deficits', () => {
	const gallonRecipe = [recipe({ ingredients: [{ name: 'broth', quantity: 1, unit: 'gal' }] })];
	assert.deepEqual(buildShoppingList(gallonRecipe, [pantry('broth', 256, 'tbsp')]), []);

	const milligramDeficit = buildShoppingList(
		[recipe({ ingredients: [{ name: 'saffron', quantity: 1, unit: 'kg' }] })],
		[pantry('saffron', 0.999999, 'kg')]
	);
	assert.equal(milligramDeficit.length, 1);
	assert.equal(milligramDeficit[0].quantity, 1);
	assert.equal(milligramDeficit[0].unit, 'mg');
});

test('keeps tbsp and oz shortages in culinary units across active or expired bulk lots and downscales cup remainders cleanly', () => {
	const now = new Date(2026, 9, 22, 12);

	// Active bulk container lots (gal, lb) never upscale smaller recipe demand units (tbsp, oz)
	const tbspWithGallonPantry = buildShoppingList(
		[recipe({ ingredients: [{ name: 'broth', quantity: 20, unit: 'tbsp' }] })],
		[pantry('broth', 0.015625, 'gal')],
		undefined,
		now
	);
	assert.deepEqual(
		tbspWithGallonPantry.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[{ name: 'broth', quantity: 16, unit: 'tbsp' }]
	);

	const ozWithPoundPantry = buildShoppingList(
		[recipe({ ingredients: [{ name: 'cheddar', quantity: 6, unit: 'oz' }] })],
		[pantry('cheddar', 0.125, 'lb')],
		undefined,
		now
	);
	assert.deepEqual(
		ozWithPoundPantry.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[{ name: 'cheddar', quantity: 4, unit: 'oz' }]
	);

	// Expired bulk or cross-system lots contribute zero stock and never enter offsetUnits
	const tbspWithExpiredGallon = buildShoppingList(
		[recipe({ ingredients: [{ name: 'olive oil', quantity: 4, unit: 'tbsp' }] })],
		[pantry('olive oil', 1, 'gal', '2026-10-01')],
		undefined,
		now
	);
	assert.equal(tbspWithExpiredGallon[0]?.unit, 'tbsp');
	assert.equal(tbspWithExpiredGallon[0]?.quantity, 4);

	const ozWithExpiredPound = buildShoppingList(
		[recipe({ ingredients: [{ name: 'butter', quantity: 4, unit: 'oz' }] })],
		[pantry('butter', 5, 'lb', '2026-10-01')],
		undefined,
		now
	);
	assert.equal(ozWithExpiredPound[0]?.unit, 'oz');
	assert.equal(ozWithExpiredPound[0]?.quantity, 4);

	const cupWithExpiredMetric = buildShoppingList(
		[recipe({ ingredients: [{ name: 'milk', quantity: 0.2, unit: 'cup' }] })],
		[pantry('milk', 100, 'ml', '2026-10-01')],
		undefined,
		now
	);
	assert.equal(cupWithExpiredMetric[0]?.unit, 'tbsp');
	assert.equal(cupWithExpiredMetric[0]?.quantity, 3.2);

	// Per-unit readable thresholds (0.25 for gal/lb/cup/kg/l, 0.5 for qt/pt/tbsp) and skipping pt/fl oz
	const cupToTbsp = buildShoppingList(
		[recipe({ ingredients: [{ name: 'cream', quantity: 1, unit: 'cup' }] })],
		[pantry('cream', 0.875, 'cup')]
	);
	assert.equal(cupToTbsp[0]?.unit, 'tbsp');
	assert.equal(cupToTbsp[0]?.quantity, 2);

	const cupToTsp = buildShoppingList(
		[recipe({ ingredients: [{ name: 'vanilla', quantity: 1, unit: 'cup' }] })],
		[pantry('vanilla', 0.98, 'cup')]
	);
	assert.equal(cupToTsp[0]?.unit, 'tsp');
	assert.equal(cupToTsp[0]?.quantity, 0.96);

	const galToCupSkippingPint = buildShoppingList(
		[recipe({ ingredients: [{ name: 'stock', quantity: 1, unit: 'gal' }] })],
		[pantry('stock', 0.9375, 'gal')]
	);
	assert.equal(galToCupSkippingPint[0]?.unit, 'cup');
	assert.equal(galToCupSkippingPint[0]?.quantity, 1);

	const lbToOzBelowQuarter = buildShoppingList(
		[recipe({ ingredients: [{ name: 'butter', quantity: 1, unit: 'lb' }] })],
		[pantry('butter', 0.875, 'lb')]
	);
	assert.equal(lbToOzBelowQuarter[0]?.unit, 'oz');
	assert.equal(lbToOzBelowQuarter[0]?.quantity, 2);

	const explicitPint = buildShoppingList(
		[recipe({ ingredients: [{ name: 'berries', quantity: 1, unit: 'pt' }] })],
		[pantry('berries', 0.5, 'pt')]
	);
	assert.equal(explicitPint[0]?.unit, 'pt');
	assert.equal(explicitPint[0]?.quantity, 0.5);

	// Cross-system 100 ml against 1 cup retains 0.577325 cup in state and formats as 0.58
	const crossSystemCup = buildShoppingList(
		[recipe({ ingredients: [{ name: 'milk', quantity: 1, unit: 'cup' }] })],
		[pantry('milk', 100, 'ml')]
	);
	assert.equal(crossSystemCup[0]?.unit, 'cup');
	assert.equal(crossSystemCup[0]?.quantity, 0.577325);
	assert.equal(formatRecipeQuantity(crossSystemCup[0]!.quantity), '0.58');

	// Floor units preserve positive remainders down to 0.000001
	const tinyTsp = resolveShoppingQuantity(unitInfo('tsp').factor * 0.005, [unitInfo('tsp')]);
	assert.equal(tinyTsp?.unit.display, 'tsp');
	assert.equal(tinyTsp?.quantity, 0.005);

	const tinyCustom = resolveShoppingQuantity(0.00002, [unitInfo('jar')]);
	assert.equal(tinyCustom?.unit.display, 'jar');
	assert.equal(tinyCustom?.quantity, 0.00002);
});

test('formats scaled recipe quantities cleanly including sub-0.1 values like scaled 0.01 kg', () => {
	assert.equal(formatRecipeQuantity((0.01 * 1) / 4), '0.0025');
	assert.equal(formatRecipeQuantity((0.01 * 1) / 6), '0.0017');
	assert.equal(formatRecipeQuantity((0.01 * 1) / 2), '0.005');
	assert.equal(formatRecipeQuantity(0.01), '0.01');
	assert.equal(formatRecipeQuantity(0.1), '0.1');
	assert.equal(formatRecipeQuantity(1 / 3), '0.33');
	assert.equal(formatRecipeQuantity(2), '2');
	assert.equal(formatRecipeQuantity(0), '0');
	assert.equal(formatRecipeQuantity(5e-7), '0.0000005');
	assert.equal(formatRecipeQuantity(Number.NaN), '—');
});

test('unplanned and blank-date shopping requests check expiry against today', () => {
	const riceRecipe = recipe({
		ingredients: [{ name: 'rice', quantity: 1, unit: 'cup' }]
	});
	const expiredRice = [pantry('rice', 1, 'cup', '2026-10-21')];
	const now = new Date(2026, 9, 22, 12);
	const unplanned = buildShoppingList([riceRecipe], expiredRice, undefined, now);
	const blankDate = buildShoppingList(
		[riceRecipe],
		expiredRice,
		[{ id: 'dinner', date: '', slot: 'Dinner', recipeId: 'pasta', servings: 2 }],
		now
	);

	assert.equal(unplanned[0].quantity, 1);
	assert.equal(blankDate[0].quantity, 1);
});

test('pantry subtraction stays within the same measurement dimension', () => {
	const result = buildShoppingList(
		[recipe({ ingredients: [{ name: 'olive oil', quantity: 1, unit: 'cup' }] })],
		[pantry('olive oil', 10, 'g')]
	);
	assert.equal(result.length, 1);
	assert.equal(result[0].quantity, 1);
	assert.equal(result[0].unit, 'cup');
});

test('ratings produce a compact signal and unscored collections stay neutral', () => {
	assert.match(preferenceSummary([]), /No recipe ratings yet/);
	const summary = preferenceSummary([
		recipe({ title: 'Bright bowl', cuisine: 'Greek', tags: ['vegetarian', 'lemony'], rating: 5 }),
		recipe({ id: 'bland', title: 'Bland stew', rating: 2 })
	]);
	assert.match(summary, /Bright bowl/);
	assert.match(summary, /Greek/);
	assert.match(summary, /Bland stew/);
});

test('starter recipes have distinct Unsplash images, complete cooking directions, and fresh initial state', () => {
	assert.equal(seedRecipes.length, 8);
	assert.equal(new Set(seedRecipes.map((item) => item.image)).size, seedRecipes.length);
	for (const item of seedRecipes) {
		assert.match(item.image, /^https:\/\/images\.unsplash\.com\/photo-/);
		assert.ok(item.ingredients.length >= 8);
		assert.ok(item.steps.length >= 4);
		assert.ok(item.nutrition.calories > 0);
	}
	const first = createInitialState();
	const second = createInitialState();
	assert.equal(first.meals.length, 3);
	first.pantry[0].quantity += 1;
	assert.notEqual(first.pantry[0].quantity, second.pantry[0].quantity);
	assert.notEqual(first.recipes[0].ingredients, second.recipes[0].ingredients);
});

test('normalizes regular plurals, parentheticals, clauses, and prep modifiers while keeping uncountables and compound identities distinct', () => {
	const pairs: Array<[string, string]> = [
		['shallots', 'shallot'],
		['green bean', 'green beans'],
		['cherry tomato', 'cherry tomatoes'],
		['salmon fillet', 'salmon fillets'],
		['red onions', 'red onion'],
		['yellow onions', 'yellow onion'],
		['flatbreads', 'flatbread'],
		['fresh cilantro', 'cilantro'],
		['fresh ginger', 'ginger'],
		['baby kale', 'kale'],
		['minced garlic', 'garlic'],
		['chickpeas (15 oz)', 'chickpeas'],
		['(15 oz) chickpeas', 'chickpea'],
		['chickpeas (drained and rinsed)', 'chickpea'],
		['(chickpeas)', 'chickpea'],
		['kosher salt, to taste', 'kosher salt'],
		['black pepper to taste', 'black pepper'],
		['fresh cilantro, for garnish', 'cilantro'],
		['scallions, thinly sliced, for garnish', 'scallion'],
		['lime wedges, for serving', 'lime wedge'],
		['chili flakes, optional', 'chili flake'],
		['carrots, peeled and diced', 'carrot'],
		['peeled and diced carrots', 'carrot'],
		['olive oil, divided', 'olive oil'],
		['boneless, skinless chicken thighs', 'chicken thigh']
	];
	for (const [left, right] of pairs) {
		assert.equal(normalizeName(left), normalizeName(right), `${left} should match ${right}`);
	}

	assert.notEqual(normalizeName('rice'), normalizeName('rice vinegar'));
	assert.notEqual(normalizeName('butter'), normalizeName('butternut squash'));
	assert.notEqual(normalizeName('red onion'), normalizeName('yellow onion'));
	assert.notEqual(normalizeName('baby corn'), normalizeName('corn'));
	assert.equal(normalizeName('baby corn'), 'baby corn');
	assert.equal(normalizeName(`${'('.repeat(20_000)}chickpeas`), `${'('.repeat(20_000)}chickpea`);
	assert.equal(normalizeName('carrots, peeled and diced'), 'carrot');
	assert.equal(normalizeName('salt and pepper, to taste'), 'salt and pepper');
	assert.equal(normalizeName('hummus'), 'hummus');
	assert.equal(normalizeName('couscous'), 'couscous');
	assert.equal(normalizeName('asparagus'), 'asparagus');
	assert.equal(normalizeName('molasses'), 'molasses');
	assert.equal(normalizeName('rolled oats'), 'rolled oats');
	assert.equal(normalizeName('sea bass'), 'sea bass');
	assert.equal(normalizeName('houmous'), 'houmous');
	assert.equal(normalizeName('collard greens'), 'collard greens');
	assert.equal(normalizeName('pierogies'), 'pierogi');
	assert.equal(normalizeName('blondies'), 'blondie');
	assert.equal(normalizeName('calves'), 'calf');
	assert.equal(normalizeName('bow ties'), 'bow tie');
	assert.equal(singularizeWord('was'), 'was');
	assert.equal(singularizeWord('its'), 'its');
	assert.equal(singularizeWord('has'), 'has');
	assert.equal(singularizeWord('eggs'), 'egg');
	assert.equal(singularizeWord('peas'), 'pea');
	assert.equal(singularizeWord('figs'), 'fig');
	assert.equal(singularizeWord('pies'), 'pie');
	assert.equal(singularizeWord('ties'), 'tie');

	const now = new Date('2026-06-01T12:00:00Z');
	const pantryStock = [
		{
			id: 'p-pierogi',
			name: 'pierogi',
			quantity: 12,
			unit: 'each',
			category: 'Frozen' as const,
			expiry: '2026-06-20'
		},
		{
			id: 'p-blondie',
			name: 'blondie',
			quantity: 4,
			unit: 'each',
			category: 'Pantry' as const,
			expiry: '2026-06-20'
		},
		{
			id: 'p-calf',
			name: 'calf',
			quantity: 1,
			unit: 'lb',
			category: 'Protein' as const,
			expiry: '2026-06-20'
		},
		{
			id: 'p-bowtie',
			name: 'bow tie',
			quantity: 16,
			unit: 'oz',
			category: 'Pantry' as const,
			expiry: '2026-06-20'
		},
		{
			id: 'p-greens',
			name: 'collard greens',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce' as const,
			expiry: '2026-06-20'
		}
	];
	const pluralRecipe = recipe({
		id: 'unified-plurals',
		servings: 2,
		ingredients: [
			{ name: 'pierogies', quantity: 6, unit: 'each' },
			{ name: 'blondies', quantity: 2, unit: 'each' },
			{ name: 'calves', quantity: 0.5, unit: 'lb' },
			{ name: 'bow ties', quantity: 8, unit: 'oz' },
			{ name: 'collard greens', quantity: 1, unit: 'bunch' }
		]
	});
	assert.deepEqual(matchRecipePantry(pluralRecipe, pantryStock, now), {
		matchedCount: 5,
		available: 1,
		expiring: 0,
		totalRequired: 5,
		coveredCount: 5,
		missingCount: 0
	});
});

test('maps item and legacy size units to count while separating bunch, head, clove, and sized package dimensions', () => {
	for (const alias of ['item', 'items', 'small', 'medium', 'large']) {
		assert.deepEqual(unitInfo(alias), {
			dimension: 'count',
			factor: 1,
			display: 'each',
			system: 'count'
		});
	}
	assert.deepEqual(unitInfo('can (drained)'), {
		dimension: 'count:can',
		factor: 1,
		display: 'can',
		system: 'count'
	});
	assert.deepEqual(unitInfo('can (14 oz)'), {
		dimension: 'unit:can (14 oz)',
		factor: 1,
		display: 'can (14 oz)',
		system: 'custom'
	});
	assert.deepEqual(unitInfo('cans (14 ounces)'), {
		dimension: 'unit:can (14 oz)',
		factor: 1,
		display: 'can (14 oz)',
		system: 'custom'
	});
	assert.deepEqual(unitInfo('can (28 oz)'), {
		dimension: 'unit:can (28 oz)',
		factor: 1,
		display: 'can (28 oz)',
		system: 'custom'
	});
	assert.deepEqual(unitInfo('cans (14.5-oz)'), {
		dimension: 'unit:can (14.5 oz)',
		factor: 1,
		display: 'can (14.5 oz)',
		system: 'custom'
	});

	const distinctUnits = [
		'each',
		'bunch',
		'head',
		'clove',
		'can',
		'can (14 oz)',
		'can (14.5 oz)',
		'can (15 oz)',
		'can (28 oz)',
		'slice',
		'pinch',
		'dash',
		'oz'
	];
	const dimensions = distinctUnits.map((unit) => unitInfo(unit).dimension);
	assert.equal(new Set(dimensions).size, distinctUnits.length);
});

test('preserves can (14 oz) and can (28 oz) as distinct units across shared matcher, pantry deduction, and shopping demand', () => {
	const now = new Date(2026, 9, 22, 12);
	const lone14OzCan: Ingredient[] = [pantry('crushed tomatoes', 1, 'can (14 oz)')];
	const recipeNeeding28Oz = recipe({
		id: 'marinara-28',
		servings: 4,
		ingredients: [{ name: 'crushed tomatoes', quantity: 1, unit: 'can (28 oz)' }]
	});
	const recipeNeeding14Oz = recipe({
		id: 'marinara-14',
		servings: 2,
		ingredients: [{ name: 'crushed tomatoes', quantity: 1, unit: 'cans (14 ounces)' }]
	});

	// 1. Shared matcher: 14 oz stock does not match a 28 oz requirement, while matching a 14 oz requirement.
	assert.deepEqual(matchRecipePantry(recipeNeeding28Oz, lone14OzCan, now), {
		matchedCount: 0,
		available: 0,
		expiring: 0,
		totalRequired: 1,
		coveredCount: 0,
		missingCount: 1
	});
	assert.deepEqual(matchRecipePantry(recipeNeeding14Oz, lone14OzCan, now), {
		matchedCount: 1,
		available: 1,
		expiring: 0,
		totalRequired: 1,
		coveredCount: 1,
		missingCount: 0
	});

	// 2. Pantry deduction: cooking the 28 oz recipe leaves the lone 14 oz can untouched and reports full uncovered demand.
	const consumed28 = consumeRecipeFromPantry(lone14OzCan, recipeNeeding28Oz, 4, now);
	assert.equal(consumed28.pantry[0].quantity, 1);
	assert.equal(
		consumed28.uncoveredByBucket.get(`crushed tomato\u0000${unitInfo('can (28 oz)').dimension}`),
		1
	);
	assert.equal(deductRecipeFromPantry(lone14OzCan, recipeNeeding28Oz, 4, now)[0].quantity, 1);

	const completed28 = completeMeal(
		{
			...createInitialState(),
			pantry: lone14OzCan,
			recipes: [recipeNeeding28Oz],
			meals: [
				{
					id: 'cook-28',
					date: '2026-10-22',
					slot: 'Dinner',
					recipeId: 'marinara-28',
					servings: 4
				}
			],
			shopping: [
				{
					id: 'checked-14',
					name: 'crushed tomatoes',
					quantity: 1,
					unit: 'can (14 oz)',
					checked: true,
					sourceKey: 'week:2026-10-19'
				},
				{
					id: 'checked-28',
					name: 'crushed tomatoes',
					quantity: 1,
					unit: 'can (28 oz)',
					checked: true,
					sourceKey: 'week:2026-10-19'
				}
			]
		},
		'cook-28',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(completed28.pantry[0].quantity, 1);
	assert.equal(completed28.shopping.find((item) => item.id === 'checked-14')?.quantity, 1);
	assert.equal(
		completed28.shopping.find((item) => item.id === 'checked-28'),
		undefined
	);

	// 3. Shopping demand: 28 oz requirement against lone 14 oz stock demands 1 × can (28 oz), and vice versa.
	const shoppingFor28 = buildShoppingList([recipeNeeding28Oz], lone14OzCan, undefined, now);
	assert.equal(shoppingFor28.length, 1);
	assert.equal(shoppingFor28[0].quantity, 1);
	assert.equal(shoppingFor28[0].unit, 'can (28 oz)');

	const shoppingFor14Against28 = buildShoppingList(
		[recipeNeeding14Oz],
		[pantry('crushed tomatoes', 1, 'can (28 oz)')],
		undefined,
		now
	);
	assert.equal(shoppingFor14Against28.length, 1);
	assert.equal(shoppingFor14Against28[0].quantity, 1);
	assert.equal(shoppingFor14Against28[0].unit, 'can (14 oz)');

	assert.deepEqual(buildShoppingList([recipeNeeding14Oz], lone14OzCan, undefined, now), []);
});

test('legacy stored small/medium/large pantry rows and parenthetical canned lines match whole/each and same-size pantry stock', () => {
	const parsedCan = parseIngredientLine('1 can (15 oz) chickpeas');
	assert.deepEqual(parsedCan, {
		name: 'chickpeas',
		quantity: 1,
		unit: 'can (15 oz)',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 cans (14.5 oz) of diced tomatoes'), {
		name: 'diced tomatoes',
		quantity: 2,
		unit: 'can (14.5 oz)',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 can (drained) chickpeas'), {
		name: 'chickpeas',
		quantity: 1,
		unit: 'can',
		category: 'Pantry'
	});

	const now = new Date(2026, 9, 22, 12);
	const legacyPantry: Ingredient[] = [
		pantry('red onion', 2, 'small'),
		pantry('tomatoes', 3, 'medium'),
		pantry('eggs', 4, 'large'),
		pantry('chickpeas', 2, 'can (15 oz)')
	];
	const targetRecipe = recipe({
		id: 'legacy-match',
		servings: 2,
		ingredients: [
			{ name: 'red onion', quantity: 1, unit: 'whole' },
			{ name: 'tomato', quantity: 2, unit: 'each' },
			{ name: 'egg', quantity: 2, unit: 'whole' },
			{ name: 'chickpeas (15 oz)', quantity: 1, unit: 'cans (15 ounces)' }
		]
	});

	const match = matchRecipePantry(targetRecipe, legacyPantry, now);
	assert.equal(match.matchedCount, 4);
	assert.equal(match.available, 1);

	const unstocked = recipe({
		id: 'unstocked-legacy',
		ingredients: [{ name: 'farro', quantity: 1, unit: 'cup' }]
	});
	const ranked = rankRecipes(
		[unstocked, targetRecipe],
		legacyPantry,
		createInitialState().preferences,
		now
	);
	assert.equal(ranked[0].id, 'legacy-match');

	assert.deepEqual(buildShoppingList([targetRecipe], legacyPantry, undefined, now), []);

	const completed = completeMeal(
		{
			...createInitialState(),
			pantry: legacyPantry,
			recipes: [targetRecipe],
			meals: [
				{
					id: 'm-legacy',
					date: '2026-10-22',
					slot: 'Dinner',
					recipeId: 'legacy-match',
					servings: 2
				}
			]
		},
		'm-legacy',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(completed.pantry[0].quantity, 1);
	assert.equal(completed.pantry[1].quantity, 1);
	assert.equal(completed.pantry[2].quantity, 2);
	assert.equal(completed.pantry[3].quantity, 1);

	const noon = new Date(2026, 9, 22, 12, 0, 0, 0);
	const expectedMidnight = new Date(2026, 9, 23, 0, 0, 0, 50).getTime() - noon.getTime();
	assert.equal(msUntilNextLocalMidnight(noon), expectedMidnight);
	assert.equal(msUntilNextLocalMidnight(new Date(2026, 9, 22, 23, 59, 59, 950)), 250);
	assert.ok(msUntilNextLocalMidnight(new Date(Number.NaN)) >= 250);
});

test('shared pantry matcher excludes zero, expired, substring-only, and incompatible stock across starter recipes', () => {
	const now = new Date(2026, 9, 22, 12);
	const starterCounts = Object.fromEntries(
		seedRecipes.map((item) => [item.id, matchRecipePantry(item, seedPantry, now).matchedCount])
	);
	assert.deepEqual(starterCounts, {
		'lemon-herb-chicken': 1,
		'sesame-salmon-bowls': 2,
		'tomato-butter-beans': 2,
		'lemon-chickpea-orzo': 3,
		'maple-chili-tofu': 1,
		'roasted-veg-farro': 1,
		'chicken-shawarma-wraps': 0,
		'coconut-red-lentil-dal': 1
	});

	const noisyPantry: Ingredient[] = [
		pantry('rice', 2, 'cups'),
		pantry('butter', 4, 'tbsp'),
		pantry('garlic', 1, 'head'),
		pantry('olive oil', 0, 'cup'),
		pantry('olive oil', 200, 'g'),
		pantry('baby spinach', 2, 'cups', '2026-10-20')
	];
	const countsWithNoisyStock = Object.fromEntries(
		seedRecipes.map((item) => [item.id, matchRecipePantry(item, noisyPantry, now).matchedCount])
	);
	assert.deepEqual(countsWithNoisyStock, {
		'lemon-herb-chicken': 1,
		'sesame-salmon-bowls': 0,
		'tomato-butter-beans': 0,
		'lemon-chickpea-orzo': 0,
		'maple-chili-tofu': 0,
		'roasted-veg-farro': 0,
		'chicken-shawarma-wraps': 0,
		'coconut-red-lentil-dal': 0
	});
});

test('shopping generation deducts normalized plurals, modifiers, item units, and canned stock without head-to-clove conversion', () => {
	const targetRecipes = seedRecipes.filter((item) =>
		['tomato-butter-beans', 'roasted-veg-farro', 'coconut-red-lentil-dal'].includes(item.id)
	);
	const result = buildShoppingList(targetRecipes, [
		pantry('cannellini bean', 1, 'cans (15 ounces, drained)'),
		pantry('cherry tomato', 10, 'oz'),
		pantry('shallots', 1, 'item'),
		pantry('red onions', 1, 'item'),
		pantry('yellow onions', 1, 'items'),
		pantry('kale', 2, 'cups'),
		pantry('fresh cilantro', 2, 'tbsp'),
		pantry('ginger', 1, 'tbsp'),
		pantry('garlic', 2, 'heads')
	]);

	assert.equal(
		result.find((item) => normalizeName(item.name) === 'cannellini bean'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'cherry tomato'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'shallot'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'red onion'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'yellow onion'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'kale'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'cilantro'),
		undefined
	);
	assert.equal(
		result.find((item) => normalizeName(item.name) === 'ginger'),
		undefined
	);
	const garlic = result.find((item) => normalizeName(item.name) === 'garlic');
	assert.ok(garlic);
	assert.equal(garlic.quantity, 5);
	assert.equal(garlic.unit, 'clove');
});

test('createInitialState tags all seven starter staples, three meals, and three bookmarks while new user state has none', () => {
	const initial = createInitialState();
	assert.equal(initial.pantry.length, 7);
	assert.ok(initial.pantry.every((item) => item.sample === true));
	assert.equal(initial.meals.length, 3);
	assert.ok(initial.meals.every((meal) => meal.sample === true));
	assert.equal(initial.recipes.filter((item) => item.saved).length, 3);
	assert.equal(initial.recipes.filter((item) => item.sampleSaved).length, 3);
	assert.ok(initial.recipes.every((item) => Boolean(item.sampleSaved) === Boolean(item.saved)));

	const cleanAccount = createNewUserState();
	assert.deepEqual(cleanAccount.pantry, []);
	assert.deepEqual(cleanAccount.meals, []);
	assert.deepEqual(cleanAccount.shopping, []);
	assert.ok(cleanAccount.recipes.every((item) => !item.saved && !item.sampleSaved));
});

test('shopping deductions and recipe discovery ignore unowned sample stock after sample cleanup', () => {
	const guest = createInitialState();
	// Guest actually owns only extra-firm tofu and broccoli, not the preloaded sample staples.
	guest.pantry.push(
		{ id: 'real-tofu', name: 'extra-firm tofu', quantity: 12, unit: 'oz', category: 'Protein' },
		{ id: 'real-broccoli', name: 'broccoli', quantity: 1, unit: 'large head', category: 'Produce' }
	);
	const orzoRecipe = guest.recipes.find((item) => item.id === 'lemon-chickpea-orzo')!;

	// While sample staples remain, chickpeas and olive oil are subtracted from shopping.
	const skewedShopping = buildShoppingList([orzoRecipe], guest.pantry);
	assert.equal(
		skewedShopping.some((item) => item.name === 'chickpeas'),
		false
	);
	assert.equal(
		skewedShopping.some((item) => item.name === 'olive oil'),
		false
	);

	const cleaned = clearSampleData(guest);
	const accurateShopping = buildShoppingList([orzoRecipe], cleaned.pantry);
	assert.equal(
		accurateShopping.some((item) => item.name === 'chickpeas'),
		true
	);
	assert.equal(
		accurateShopping.some((item) => item.name === 'olive oil'),
		true
	);
	assert.equal(accurateShopping.find((item) => item.name === 'baby spinach')?.quantity, 3);

	// Discovery ranking after cleanup uses only real owned tofu and broccoli rather than sample staples.
	const neutralPreferences = {
		...cleaned.preferences,
		maxTime: 0,
		complexity: '',
		diet: 'none',
		cuisines: []
	};
	const rankedAfterCleanup = rankRecipes(cleaned.recipes, cleaned.pantry, neutralPreferences);
	assert.equal(rankedAfterCleanup[0].id, 'maple-chili-tofu');
});

test('parseIngredientLines parses fractions, connectors, categories, and trailing-name unit rules', () => {
	const parsed = parseIngredientLines(
		[
			'3 item avocado [Produce]',
			'2 tablespoons olive oil',
			'500 grams chicken breast',
			'2 cups of basmati rice',
			'1/2 cup milk',
			'1 1/2 cups flour',
			'2 eggs'
		].join('\n')
	);

	assert.deepEqual(parsed, [
		{ name: 'avocado', quantity: 3, unit: 'each', category: 'Produce' },
		{ name: 'olive oil', quantity: 2, unit: 'tbsp', category: 'Pantry' },
		{ name: 'chicken breast', quantity: 500, unit: 'g', category: 'Pantry' },
		{ name: 'basmati rice', quantity: 2, unit: 'cup', category: 'Pantry' },
		{ name: 'milk', quantity: 0.5, unit: 'cup', category: 'Pantry' },
		{ name: 'flour', quantity: 1.5, unit: 'cup', category: 'Pantry' },
		{ name: 'eggs', quantity: 2, unit: 'each', category: 'Pantry' }
	]);

	assert.deepEqual(parseIngredientLine('½ tsp kosher salt'), {
		name: 'kosher salt',
		quantity: 0.5,
		unit: 'tsp',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1½ cups of rolled oats [Grains]'), {
		name: 'rolled oats',
		quantity: 1.5,
		unit: 'cup',
		category: 'Grains'
	});
	assert.deepEqual(parseIngredientLine('1-1/2 bunches cilantro [Produce]'), {
		name: 'cilantro',
		quantity: 1.5,
		unit: 'bunch',
		category: 'Produce'
	});
	assert.deepEqual(parseIngredientLine('1 large head of broccoli'), {
		name: 'broccoli',
		quantity: 1,
		unit: 'head',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 fluid ounces lemon juice'), {
		name: 'lemon juice',
		quantity: 2,
		unit: 'fl oz',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 green onions'), {
		name: 'green onions',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 cupcakes'), {
		name: 'cupcakes',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLines('spinach, 200g pasta; 2 eggs [Dairy, eggs]'), [
		{ name: 'spinach', quantity: 1, unit: 'each', category: 'Pantry' },
		{ name: 'pasta', quantity: 200, unit: 'g', category: 'Pantry' },
		{ name: 'eggs', quantity: 2, unit: 'each', category: 'Dairy, eggs' }
	]);
	assert.deepEqual(
		parseIngredientLines('2 eggs., and 1 1/2 cups milk..., and 2 cans of black beans.'),
		[
			{ name: 'eggs', quantity: 2, unit: 'each', category: 'Pantry' },
			{ name: 'milk', quantity: 1.5, unit: 'cup', category: 'Pantry' },
			{ name: 'black beans', quantity: 2, unit: 'can', category: 'Pantry' }
		]
	);
	assert.deepEqual(
		parseIngredientLines('1/2 loaf sourdough, 2 loaves brioche, and 1 pkg firm tofu'),
		[
			{ name: 'sourdough', quantity: 0.5, unit: 'loaf', category: 'Pantry' },
			{ name: 'brioche', quantity: 2, unit: 'loaf', category: 'Pantry' },
			{ name: 'firm tofu', quantity: 1, unit: 'package', category: 'Pantry' }
		]
	);
	assert.equal(parseIngredientLine('   '), undefined);
	assert.equal(parseIngredientLine('[Produce]'), undefined);
	assert.equal(parseIngredientLine('0 eggs'), undefined);
	assert.equal(parseIngredientLine('1/0 cup milk'), undefined);
});

test('splitIngredientSegments, parseIngredientBatch, and parseIngredientLine handle nested, unmatched, and empty brackets linearly', () => {
	assert.equal(workflowSplitIngredientSegments, splitIngredientSegments);
	assert.equal(workflowParseIngredientBatch, parseIngredientBatch);

	// Delimiters inside brackets or before an unmatched closing bracket stay unsplit;
	// delimiters after ] or after an unclosed [ without a later ] split normally.
	assert.deepEqual(splitIngredientSegments(''), ['']);
	assert.deepEqual(splitIngredientSegments('spinach, 200g pasta; 2 eggs [Dairy, eggs; fresh]'), [
		'spinach',
		' 200g pasta',
		' 2 eggs [Dairy, eggs; fresh]'
	]);
	assert.deepEqual(splitIngredientSegments('2 eggs, milk ] extra, 3 apples'), [
		'2 eggs, milk ] extra',
		' 3 apples'
	]);
	assert.deepEqual(splitIngredientSegments('2 eggs [Dairy, 3 apples; 1 lemon'), [
		'2 eggs [Dairy',
		' 3 apples',
		' 1 lemon'
	]);

	// Nested, consecutive, empty, and bracket-only category cases
	assert.deepEqual(parseIngredientLine('2 eggs [a [b]]'), {
		name: '[a [b]]',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('spinach [a [b]]'), {
		name: 'spinach [a [b]]',
		quantity: 1,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 eggs [a [b]'), {
		name: '[a',
		quantity: 2,
		unit: 'each',
		category: 'b'
	});
	assert.deepEqual(parseIngredientLine('spinach [a [b]'), {
		name: 'spinach [a',
		quantity: 1,
		unit: 'each',
		category: 'b'
	});
	assert.deepEqual(parseIngredientLine('2 eggs [a] [b]'), {
		name: '[a]',
		quantity: 2,
		unit: 'each',
		category: 'b'
	});
	assert.deepEqual(parseIngredientLine('spinach [a] [b]'), {
		name: 'spinach [a]',
		quantity: 1,
		unit: 'each',
		category: 'b'
	});
	assert.deepEqual(parseIngredientLine('2 eggs []'), {
		name: 'eggs',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 eggs [   ]'), {
		name: 'eggs',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 eggs, [  Dairy   &   Eggs  ].'), {
		name: 'eggs',
		quantity: 2,
		unit: 'each',
		category: 'Dairy & Eggs'
	});
	assert.equal(parseIngredientLine(`2 eggs [${'c'.repeat(80)}]`)?.category.length, 60);
	assert.equal(parseIngredientLine('[]'), undefined);
	assert.equal(parseIngredientLine('[   ]'), undefined);
	assert.equal(parseIngredientLine('- [Produce]'), undefined);
	assert.equal(parseIngredientLine('[,]'), undefined);

	// Batch parsing ignores whitespace-only segments and counts only rejected non-empty segments
	const batch = parseIngredientBatch(
		' , \r\n ;; 3 avocados [Produce] ,, 0 g flour ; [Dairy, eggs] ;\n 2 eggs [] ; 1/0 cup milk ;   '
	);
	assert.deepEqual(batch, {
		items: [
			{ name: 'avocados', quantity: 3, unit: 'each', category: 'Produce' },
			{ name: 'eggs', quantity: 2, unit: 'each', category: 'Pantry' }
		],
		rejectedCount: 3
	});
	assert.deepEqual(parseIngredientBatch(' , ; \r\n '), {
		items: [],
		rejectedCount: 0
	});
});

test('parseIngredientLine recognizes all 112 registered unit aliases while keeping compound egg names intact', () => {
	const allAliases = [
		'g',
		'gram',
		'grams',
		'kg',
		'kilogram',
		'kilograms',
		'mg',
		'milligram',
		'milligrams',
		'oz',
		'ounce',
		'ounces',
		'lb',
		'lbs',
		'pound',
		'pounds',
		'ml',
		'milliliter',
		'milliliters',
		'millilitre',
		'millilitres',
		'l',
		'liter',
		'liters',
		'litre',
		'litres',
		'tsp',
		'teaspoon',
		'teaspoons',
		'tbsp',
		'tablespoon',
		'tablespoons',
		'cup',
		'cups',
		'fl oz',
		'fl. oz',
		'fluid oz',
		'fluid ounce',
		'fluid ounces',
		'pt',
		'pint',
		'pints',
		'qt',
		'quart',
		'quarts',
		'gal',
		'gallon',
		'gallons',
		'ea',
		'each',
		'item',
		'items',
		'piece',
		'pieces',
		'whole',
		'egg',
		'eggs',
		'small',
		'medium',
		'large',
		'bunch',
		'bunches',
		'clove',
		'cloves',
		'head',
		'heads',
		'small head',
		'medium head',
		'large head',
		'small heads',
		'medium heads',
		'large heads',
		'slice',
		'slices',
		'can',
		'cans',
		'pinch',
		'pinches',
		'dash',
		'dashes',
		'stalk',
		'stalks',
		'jar',
		'jars',
		'loaf',
		'loaves',
		'bag',
		'bags',
		'bottle',
		'bottles',
		'box',
		'boxes',
		'package',
		'packages',
		'pkg',
		'pkgs',
		'packet',
		'packets',
		'sprig',
		'sprigs',
		'stick',
		'sticks',
		'carton',
		'cartons',
		'tub',
		'tubs',
		'ear',
		'ears',
		'fillet',
		'fillets',
		'filet',
		'filets'
	];
	assert.equal(allAliases.length, 112);
	for (const alias of allAliases) {
		const parsed = parseIngredientLine(`2 ${alias} test ingredient`);
		assert.ok(parsed, `expected ${alias} to parse`);
		assert.equal(parsed.quantity, 2);
		assert.equal(parsed.unit, unitInfo(alias).display);
		assert.equal(parsed.name, 'test ingredient');
	}
	for (const alias of ['egg', 'eggs']) {
		assert.deepEqual(parseIngredientLine(`2 ${alias} whites`), {
			name: `${alias} whites`,
			quantity: 2,
			unit: 'each',
			category: 'Pantry'
		});
	}
});

test('parseIngredientLines handles thousands commas, preparation clauses, ranges, multipliers, size-modified units, and parenthesized custom units', () => {
	// Thousands commas & preparation clauses
	assert.deepEqual(
		parseIngredientLines(
			[
				'1,500 g chicken breast, finely diced [Protein]',
				'1,000 ml whole milk',
				'1 bell pepper, cored, seeded, and diced [Produce]',
				'1 lb pork shoulder, cut into 1-inch cubes, 2 tbsp olive oil, plus more for the pan'
			].join('\n')
		),
		[
			{ name: 'chicken breast', quantity: 1500, unit: 'g', category: 'Protein' },
			{ name: 'whole milk', quantity: 1000, unit: 'ml', category: 'Pantry' },
			{ name: 'bell pepper', quantity: 1, unit: 'each', category: 'Produce' },
			{ name: 'pork shoulder', quantity: 1, unit: 'lb', category: 'Pantry' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp', category: 'Pantry' }
		]
	);
	assert.deepEqual(parseIngredientLines('2 eggs, crushed tomatoes'), [
		{ name: 'eggs', quantity: 2, unit: 'each', category: 'Pantry' },
		{ name: 'crushed tomatoes', quantity: 1, unit: 'each', category: 'Pantry' }
	]);
	assert.deepEqual(splitIngredientSegments('1 onion, finely chopped, 0 g flour; 1,000 ml milk'), [
		'1 onion, finely chopped',
		' 0 g flour',
		' 1,000 ml milk'
	]);
	assert.deepEqual(parseIngredientBatch('1 onion, finely chopped, 0 g flour; 1,000 ml milk'), {
		items: [
			{ name: 'onion', quantity: 1, unit: 'each', category: 'Pantry' },
			{ name: 'milk', quantity: 1000, unit: 'ml', category: 'Pantry' }
		],
		rejectedCount: 1
	});

	// Hyphen, en-dash, and 'to' ranges vs mixed fractions and hyphenated names
	assert.deepEqual(parseIngredientLine('2-3 cloves garlic'), {
		name: 'garlic',
		quantity: 2,
		unit: 'clove',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2\u20133 stalks celery [Produce]'), {
		name: 'celery',
		quantity: 2,
		unit: 'stalk',
		category: 'Produce'
	});
	assert.deepEqual(parseIngredientLine('1 to 2 lbs chicken thighs'), {
		name: 'chicken thighs',
		quantity: 1,
		unit: 'lb',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1,000-1,500 g chuck roast'), {
		name: 'chuck roast',
		quantity: 1000,
		unit: 'g',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1/2 to 1 cup coconut milk'), {
		name: 'coconut milk',
		quantity: 0.5,
		unit: 'cup',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1-1/2 cups broth'), {
		name: 'broth',
		quantity: 1.5,
		unit: 'cup',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 tofu steaks'), {
		name: 'tofu steaks',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2-liter bottle sparkling water'), {
		name: '2-liter bottle sparkling water',
		quantity: 1,
		unit: 'each',
		category: 'Pantry'
	});
	assert.equal(parseIngredientLine('0-2 eggs'), undefined);
	assert.equal(parseIngredientLine('0,000 ml milk'), undefined);
	assert.equal(parseIngredientLine('1,000'), undefined);
	assert.equal(parseIngredientLine('1-2'), undefined);
	assert.equal(parseIngredientLine('1 to 2'), undefined);

	// Multipliers
	assert.deepEqual(parseIngredientLine('2 x cans black beans'), {
		name: 'black beans',
		quantity: 2,
		unit: 'can',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2x jars marinara sauce'), {
		name: 'marinara sauce',
		quantity: 2,
		unit: 'jar',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('3 \u00d7 avocados'), {
		name: 'avocados',
		quantity: 3,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('4\u00d7 large eggs'), {
		name: 'eggs',
		quantity: 4,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 xanthan gum'), {
		name: 'xanthan gum',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.equal(parseIngredientLine('2 x'), undefined);
	assert.equal(parseIngredientLine('2 \u00d7'), undefined);

	// Egg, compound whole names, and size-modified units
	assert.deepEqual(parseIngredientLine('2 egg whites'), {
		name: 'egg whites',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('3 egg noodles'), {
		name: 'egg noodles',
		quantity: 3,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 whole wheat tortillas'), {
		name: 'whole wheat tortillas',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 whole grain bread'), {
		name: 'whole grain bread',
		quantity: 1,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 whole milk'), {
		name: 'whole milk',
		quantity: 1,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 whole lemons'), {
		name: 'lemons',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 large carrots'), {
		name: 'carrots',
		quantity: 2,
		unit: 'each',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 large heads of broccoli'), {
		name: 'broccoli',
		quantity: 2,
		unit: 'head',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('3 medium stalks of celery'), {
		name: 'celery',
		quantity: 3,
		unit: 'stalk',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 whole loaf of whole wheat bread'), {
		name: 'whole wheat bread',
		quantity: 1,
		unit: 'loaf',
		category: 'Pantry'
	});

	// Parenthesized custom units from vision scans
	assert.deepEqual(parseIngredientLine('2 (punnet) strawberries [Produce]'), {
		name: 'strawberries',
		quantity: 2,
		unit: 'punnet',
		category: 'Produce'
	});
	assert.deepEqual(parseIngredientLine('1 (pack) large tortillas [Bakery]'), {
		name: 'large tortillas',
		quantity: 1,
		unit: 'pack',
		category: 'Bakery'
	});
});

test('quick-add, dictated, and scanned lines match in rankRecipes, buildShoppingList, and completeMeal', () => {
	const quickAddText = '2 tablespoons extra virgin olive oil, 1 1/2 cups of basmati rice';
	const dictatedText = '500 grams boneless chicken breast, 2 bunches fresh parsley';
	const visionItems = [
		{ name: 'avocadoes', quantity: 3, unit: 'items', category: 'Produce' },
		{ name: 'roma tomatoes', quantity: 4, unit: 'each', category: 'Produce' }
	];
	const scannedText = visionItems
		.map((i) => `${i.quantity} ${unitInfo(i.unit).display} ${i.name} [${i.category}]`)
		.join('\n');

	const combinedInput = [[quickAddText, dictatedText].filter(Boolean).join(', '), scannedText].join(
		'\n'
	);
	const parsed = parseIngredientLines(combinedInput);
	const stockedPantry = transferPurchasedItemsToPantry(
		[],
		parsed.map((item, idx) => ({
			id: `add-${idx}`,
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category,
			checked: true
		})),
		(() => {
			let n = 0;
			return () => `lot-${++n}`;
		})()
	);

	assert.equal(
		stockedPantry.find((item) => normalizeName(item.name) === 'avocado')?.category,
		'Produce'
	);
	assert.equal(
		stockedPantry.find((item) => normalizeName(item.name) === 'olive oil')?.category,
		'Pantry'
	);

	const stockedBowl = recipe({
		id: 'stocked-bowl',
		title: 'Chicken avocado rice bowl',
		ingredients: [
			{ name: 'chicken breast', quantity: 400, unit: 'g' },
			{ name: 'basmati rice', quantity: 1, unit: 'cup' },
			{ name: 'avocado', quantity: 2, unit: 'whole' },
			{ name: 'tomato', quantity: 2, unit: 'pieces' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'parsley', quantity: 1, unit: 'bunch' }
		]
	});
	const unstockedStew = recipe({
		id: 'unstocked-stew',
		title: 'Beef barley stew',
		ingredients: [
			{ name: 'beef chuck', quantity: 500, unit: 'g' },
			{ name: 'pearl barley', quantity: 1, unit: 'cup' }
		]
	});

	const initial = createInitialState();
	const ranked = rankRecipes(
		[unstockedStew, stockedBowl],
		stockedPantry,
		initial.preferences,
		new Date('2026-10-22T12:00:00Z')
	);
	assert.equal(ranked[0].id, 'stocked-bowl');

	const shopping = buildShoppingList(
		[stockedBowl],
		stockedPantry,
		undefined,
		new Date('2026-10-22T12:00:00Z')
	);
	assert.deepEqual(shopping, []);

	const afterCooking = completeMeal(
		{
			...initial,
			pantry: stockedPantry,
			recipes: [stockedBowl],
			meals: [
				{ id: 'm1', date: '2026-10-22', slot: 'Dinner', recipeId: 'stocked-bowl', servings: 2 }
			]
		},
		'm1',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-22T18:00:00Z')
	);
	assert.equal(
		afterCooking.pantry.find((i) => normalizeName(i.name) === 'chicken breast')?.quantity,
		100
	);
	assert.equal(
		afterCooking.pantry.find((i) => normalizeName(i.name) === 'basmati rice')?.quantity,
		0.5
	);
	assert.equal(afterCooking.pantry.find((i) => normalizeName(i.name) === 'avocado')?.quantity, 1);
	assert.equal(afterCooking.pantry.find((i) => normalizeName(i.name) === 'olive oil')?.quantity, 1);
	assert.equal(afterCooking.pantry.find((i) => normalizeName(i.name) === 'parsley')?.quantity, 1);
});

test('starter recipes include qualifying pescatarian, vegetarian, gluten-free, and dairy-free tags', () => {
	const byId = new Map(seedRecipes.map((item) => [item.id, item]));
	assert.equal(seedRecipes.length, 8);

	assert.ok(byId.get('lemon-herb-chicken')?.tags.includes('gluten-free'));
	assert.equal(byId.get('lemon-herb-chicken')?.tags.includes('dairy-free'), false);

	assert.ok(byId.get('sesame-salmon-bowls')?.tags.includes('pescatarian'));
	assert.ok(byId.get('sesame-salmon-bowls')?.tags.includes('dairy-free'));
	assert.equal(byId.get('sesame-salmon-bowls')?.tags.includes('gluten-free'), false);

	assert.ok(byId.get('tomato-butter-beans')?.tags.includes('vegetarian'));
	assert.ok(byId.get('tomato-butter-beans')?.tags.includes('pescatarian'));

	assert.ok(byId.get('lemon-chickpea-orzo')?.tags.includes('vegetarian'));
	assert.ok(byId.get('lemon-chickpea-orzo')?.tags.includes('pescatarian'));

	assert.ok(byId.get('maple-chili-tofu')?.tags.includes('vegan'));
	assert.ok(byId.get('maple-chili-tofu')?.tags.includes('vegetarian'));
	assert.ok(byId.get('maple-chili-tofu')?.tags.includes('pescatarian'));
	assert.ok(byId.get('maple-chili-tofu')?.tags.includes('dairy-free'));

	assert.ok(byId.get('roasted-veg-farro')?.tags.includes('vegetarian'));
	assert.ok(byId.get('roasted-veg-farro')?.tags.includes('pescatarian'));

	assert.ok(byId.get('coconut-red-lentil-dal')?.tags.includes('vegan'));
	assert.ok(byId.get('coconut-red-lentil-dal')?.tags.includes('vegetarian'));
	assert.ok(byId.get('coconut-red-lentil-dal')?.tags.includes('pescatarian'));
	assert.ok(byId.get('coconut-red-lentil-dal')?.tags.includes('gluten-free'));
	assert.ok(byId.get('coconut-red-lentil-dal')?.tags.includes('dairy-free'));
});

test('cuisine matching supports *-inspired and regional labels and Adventurous maps to hard difficulty', () => {
	assert.equal(cuisineMatchWeight('Italian', 'Italian-inspired'), 1);
	assert.equal(cuisineMatchWeight('Japanese', 'Japanese-inspired'), 1);
	assert.equal(cuisineMatchWeight('Middle Eastern', 'Middle Eastern-inspired'), 1);
	assert.ok(cuisineMatchWeight('Mediterranean', 'Greek-inspired') >= 0.9);
	assert.ok(cuisineMatchWeight('Indian', 'South Asian-inspired') >= 0.95);
	assert.ok(cuisineMatchWeight('Japanese', 'Asian-inspired') > 0);
	assert.ok(cuisineMatchWeight('Thai', 'Asian-inspired') > 0);
	assert.ok(
		cuisineMatchWeight('Japanese', 'Japanese-inspired') >
			cuisineMatchWeight('Japanese', 'Asian-inspired')
	);

	const initial = createInitialState();
	const easyDish = recipe({ id: 'easy-dish', difficulty: 'Easy', cuisine: 'French' });
	const challengingDish = recipe({
		id: 'challenging-dish',
		difficulty: 'Hard',
		cuisine: 'French'
	});
	const rankedAdventurous = rankRecipes([easyDish, challengingDish], [], {
		...initial.preferences,
		complexity: 'Adventurous',
		cuisines: [],
		diet: 'none',
		maxTime: 60
	});
	assert.equal(rankedAdventurous[0].id, 'challenging-dish');
});

test('vegan diet with soy and sesame allergies ranks coconut-red-lentil-dal ahead of tofu and dairy dishes', () => {
	const initial = createInitialState();
	const veganNoSoySesame = {
		...initial.preferences,
		diet: 'vegan',
		allergies: 'soy, sesame',
		cuisines: []
	};

	const ranked = rankRecipes(initial.recipes, initial.pantry, veganNoSoySesame, new Date(), {
		includeConflicts: true
	});
	assert.equal(ranked.length, initial.recipes.length);
	assert.equal(ranked[0].id, 'coconut-red-lentil-dal');

	const dalReport = evaluateRecipeConflicts(
		initial.recipes.find((r) => r.id === 'coconut-red-lentil-dal')!,
		veganNoSoySesame
	);
	assert.equal(dalReport.hasConflict, false);

	const tofuReport = evaluateRecipeConflicts(
		initial.recipes.find((r) => r.id === 'maple-chili-tofu')!,
		veganNoSoySesame
	);
	assert.equal(tofuReport.hasConflict, true);
	assert.deepEqual(tofuReport.allergenMatches, ['soy', 'sesame']);
	assert.deepEqual(tofuReport.matchingIngredientIndices, [0, 4, 8]);
	assert.deepEqual(tofuReport.ingredientReasons[0], ['avoided: soy']);
	assert.deepEqual(tofuReport.ingredientReasons[4], ['avoided: soy']);
	assert.deepEqual(tofuReport.ingredientReasons[8], ['avoided: sesame']);
	assert.equal(tofuReport.badge, 'Allergen alert');
	assert.equal(tofuReport.summary, 'Contains avoided soy, sesame');

	// Even when tofu and feta are heavily stocked in pantry, rankPantryRecipes keeps compliant dal first.
	const pantryRanked = rankPantryRecipes(
		initial.recipes,
		[
			pantry('red lentils', 1, 'cup'),
			pantry('extra-firm tofu', 24, 'oz'),
			pantry('low-sodium soy sauce', 1, 'cup'),
			pantry('feta', 8, 'oz'),
			pantry('orzo', 2, 'cups')
		],
		veganNoSoySesame
	);
	assert.equal(pantryRanked[0].id, 'coconut-red-lentil-dal');
});

test('pescatarian diet with Japanese + Italian cuisines and chicken allergy ranks salmon and beans ahead of chicken', () => {
	const initial = createInitialState();
	const pescatarianPrefs = {
		...initial.preferences,
		diet: 'pescatarian',
		cuisines: ['Japanese', 'Italian'],
		allergies: 'chicken'
	};

	const ranked = rankRecipes(initial.recipes, initial.pantry, pescatarianPrefs, new Date(), {
		includeConflicts: true
	});
	const topTwo = ranked.slice(0, 2).map((item) => item.id);
	assert.ok(topTwo.includes('sesame-salmon-bowls'));
	assert.ok(topTwo.includes('tomato-butter-beans'));

	const chickenIndex = ranked.findIndex((item) => item.id === 'lemon-herb-chicken');
	const shawarmaIndex = ranked.findIndex((item) => item.id === 'chicken-shawarma-wraps');
	assert.ok(chickenIndex >= 6);
	assert.ok(shawarmaIndex >= 6);

	const chickenReport = evaluateRecipeConflicts(
		initial.recipes.find((r) => r.id === 'lemon-herb-chicken')!,
		pescatarianPrefs
	);
	assert.equal(chickenReport.hasConflict, true);
	assert.deepEqual(chickenReport.allergenMatches, ['chicken']);
	assert.deepEqual(chickenReport.dietCategories, ['poultry']);
	assert.equal(chickenReport.badge, 'Diet & allergen alert');
	assert.equal(
		chickenReport.summary,
		'Conflicts with Pescatarian (poultry) · Contains avoided chicken'
	);
});

test('indexed rated signals preserve exact ranking order, tie-breakers, fractional ratings, and rating overrides', () => {
	const initial = createInitialState();
	const now = new Date('2026-12-05T12:00:00.000Z');
	const foldTagRef = (value: string) =>
		value
			.normalize('NFD')
			.replace(/[\u0300-\u036f]/g, '')
			.toLowerCase()
			.replace(/[\u2018\u2019\u02bc\u2032]/g, "'")
			.replace(/\bza'atar\b/g, 'zaatar')
			.replace(/\b([a-z]+)'s\b/g, '$1')
			.replace(/\b([a-z]+)'(m|re|ve|ll|d|t)\b/g, '$1$2')
			.trim()
			.replace(/\s+/g, ' ');
	const diffKeyRef = (value: string) => {
		const cleaned = foldTagRef(value);
		if (/easy|simple|beginner|low/.test(cleaned)) return 'easy';
		if (/medium|moderate|intermediate/.test(cleaned)) return 'medium';
		if (/hard|challenging|advanced|high|adventurous|ambitious|complex/.test(cleaned)) return 'hard';
		return cleaned;
	};
	const ratingRef = (item: Recipe, prefs: typeof initial.preferences) => {
		const value = prefs.ratings?.[item.id] ?? item.rating;
		return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 5
			? value
			: undefined;
	};
	const referenceRank = (
		items: Recipe[],
		stock: Ingredient[],
		prefs: typeof initial.preferences,
		target?: Ingredient[],
		pantryOnly = false,
		includeConflicts = true
	) => {
		const rated = items.flatMap((item) => {
			const r = ratingRef(item, prefs);
			return r === undefined ? [] : [{ recipe: item, signal: (r - 3) / 2 }];
		});
		const avg = (pred: (other: Recipe) => boolean) => {
			const rel = rated.filter(({ recipe: other }) => pred(other));
			return rel.length ? rel.reduce((sum, entry) => sum + entry.signal, 0) / rel.length : 0;
		};
		const timeSig = (candidate: Recipe) => {
			if (!rated.length) return 0;
			const candidateTime = recipeHandsOnTime(candidate);
			let weighted = 0;
			for (const entry of rated) {
				const distance = Math.abs(candidateTime - recipeHandsOnTime(entry.recipe));
				weighted += entry.signal * (1 / (1 + distance / 20));
			}
			return weighted / rated.length;
		};
		const satisfiesDietRef = (tags: readonly string[], diet: string) => {
			const set = new Set(tags.map((t) => normalizeDiet(t)));
			if (set.has(diet)) return true;
			if (diet === 'vegetarian' && set.has('vegan')) return true;
			if (diet === 'pescatarian' && (set.has('vegan') || set.has('vegetarian'))) return true;
			if (diet === 'dairy-free' && set.has('vegan')) return true;
			return false;
		};
		const matchStock = target ?? stock;
		return items
			.flatMap((item, index) => {
				const targetMatch = matchRecipePantry(item, matchStock, now);
				if (pantryOnly && targetMatch.available <= 0) return [];
				const report = evaluateRecipeConflicts(item, prefs);
				if (!pantryOnly && !includeConflicts && report.hasConflict) return [];
				let score = 0;
				const r = ratingRef(item, prefs);
				if (r !== undefined) score += (r - 3) * 5;
				score += avg((other) => cuisineMatchWeight(other.cuisine, item.cuisine) >= 0.85) * 4.5;
				const candidateTags = new Set(item.tags.map(foldTagRef));
				score += avg((other) => other.tags.some((t) => candidateTags.has(foldTagRef(t)))) * 3;
				score += avg((other) => diffKeyRef(other.difficulty) === diffKeyRef(item.difficulty)) * 2;
				score += timeSig(item) * 2.5;
				let bestCuisine = 0;
				for (const c of prefs.cuisines ?? []) {
					const w = cuisineMatchWeight(c, item.cuisine);
					if (w > bestCuisine) bestCuisine = w;
				}
				score += bestCuisine * 5;
				if (Number.isFinite(prefs.maxTime) && prefs.maxTime > 0) {
					const activeTime = recipeHandsOnTime(item);
					if (activeTime <= prefs.maxTime) score += 2;
					else
						score -= Math.min(6, ((activeTime - prefs.maxTime) / Math.max(15, prefs.maxTime)) * 6);
				}
				const prefDiff = diffKeyRef(prefs.complexity);
				if (prefDiff && !['any', 'flexible', 'no preference'].includes(prefDiff)) {
					if (prefDiff === diffKeyRef(item.difficulty)) score += 2.5;
				}
				const diet = normalizeDiet(prefs.diet);
				if (diet !== 'none') {
					const hasDietConflict =
						report.dietCategories.length > 0 ||
						(diet === 'gluten-free' && report.labelCheckItems.length > 0);
					if (!hasDietConflict) {
						score += satisfiesDietRef(item.tags, diet) ? 6 : item.ingredients.length > 0 ? 5 : 2.5;
					} else {
						score -= 35;
					}
				}
				if (report.allergenMatches.length > 0) {
					score -= 45 + (report.allergenMatches.length - 1) * 10;
				} else if (report.labelCheckItems.length > 0 || report.unrecognizedAllergens.length > 0) {
					score -= 20;
				}
				const pantryMatch = matchRecipePantry(item, stock, now);
				score += pantryMatch.available * 9 + pantryMatch.expiring * 4;
				if (pantryOnly) score += targetMatch.available * 18 + targetMatch.expiring * 8;
				return [{ recipe: item, index, score, hasConflict: report.hasConflict }];
			})
			.sort(
				(a, b) =>
					Number(a.hasConflict) - Number(b.hasConflict) || b.score - a.score || a.index - b.index
			)
			.map(({ recipe: item }) => item.id);
	};

	const cuisines = [
		'Mediterranean',
		'Greek-inspired',
		'Indian',
		'South Asian-inspired',
		'East Asian',
		'Japanese-style',
		'Southeast Asian',
		'Thai',
		'Asian-inspired',
		''
	];
	const difficulties = ['Easy', 'Simple', 'Moderate', 'Intermediate', 'Adventurous', 'Expert'];
	const fractionalRatings = [1.15, 2.35, 3.3, 4.7, 4.85, 3, 1, 5, 0, 5.5, Number.NaN];

	// 40 recipes (> 32 rated entries, crossing 32-bit bitmask word boundaries including bit 31)
	const corpus: Recipe[] = Array.from({ length: 40 }, (_, i) =>
		recipe({
			id: `parity-${i}`,
			title: `Parity Dish ${i}`,
			cuisine: cuisines[i % cuisines.length],
			difficulty: difficulties[i % difficulties.length],
			time: i % 9 === 0 ? 240 : 15 + ((i * 7) % 75),
			prepTime: i % 9 === 0 ? 15 : undefined,
			cookTime: i % 9 === 0 ? 225 : undefined,
			rating: fractionalRatings[i % fractionalRatings.length],
			tags: [
				`Za’atar`,
				i % 2 === 0 ? 'zaatar' : 'Café',
				i % 3 === 0 ? 'cafe' : "Chef's",
				...(i % 4 === 0 ? ['Vegan'] : i % 4 === 1 ? ['Vegetarian'] : []),
				`tag-${i % 6}`,
				`tag-${(i + 2) % 6}`,
				...(i % 5 === 0 ? ['', '   '] : [])
			],
			ingredients:
				i % 7 === 0
					? [{ name: 'chicken thighs', quantity: 1, unit: 'lb' }]
					: i % 2 === 0
						? [{ name: 'chickpeas', quantity: 1, unit: 'cup' }]
						: [{ name: 'olive oil', quantity: 2, unit: 'tbsp' }]
		})
	);
	// Append exact tie-breaker pair with duplicate vs canonical tags to verify denominator & input-index stability
	corpus.push(
		recipe({
			id: 'tie-first',
			cuisine: 'Greek',
			difficulty: 'Moderate',
			time: 30,
			tags: ['Za’atar', 'zaatar', "Za'atar", 'tag-1'],
			ingredients: [{ name: 'chickpeas', quantity: 1, unit: 'cup' }]
		}),
		recipe({
			id: 'tie-second',
			cuisine: 'Greek-inspired',
			difficulty: 'Intermediate',
			time: 30,
			tags: ['zaatar', 'TAG-1'],
			ingredients: [{ name: 'chickpeas', quantity: 1, unit: 'cup' }]
		})
	);

	const overrides: Record<string, number> = {
		'parity-0': 4.95, // overrides 1.15
		'parity-1': 0, // invalid (< 1) clears recipe.rating 2.35 -> unrated
		'parity-8': 3.65, // overrides invalid 0 -> rated
		'parity-9': 6, // invalid (> 5) stays unrated
		'parity-31': 4.45, // exercises bit 31 boundary
		'parity-32': 1.85 // exercises word 1 bit 0 boundary
	};
	const prefs = {
		...initial.preferences,
		diet: 'none',
		allergies: '',
		cuisines: ['Mediterranean', 'Japanese', 'Indian'],
		complexity: 'Moderate',
		maxTime: 40,
		ratings: overrides
	};
	const stock = [pantry('chickpeas', 2, 'cups', '2026-12-06'), pantry('olive oil', 0.5, 'cup')];

	const actualRanked = rankRecipes(corpus, stock, prefs, now, { includeConflicts: true }).map(
		(item) => item.id
	);
	const expectedRanked = referenceRank(corpus, stock, prefs);
	assert.deepEqual(actualRanked, expectedRanked);
	assert.ok(
		actualRanked.indexOf('tie-first') < actualRanked.indexOf('tie-second'),
		'exact score ties must preserve input order even when one recipe has duplicate/accented tags'
	);

	const actualPantryRanked = rankPantryRecipes(
		corpus,
		stock,
		prefs,
		[pantry('chickpeas', 1, 'cup', '2026-12-06')],
		now
	).map((item) => item.id);
	const expectedPantryRanked = referenceRank(
		corpus,
		stock,
		prefs,
		[pantry('chickpeas', 1, 'cup', '2026-12-06')],
		true
	);
	assert.deepEqual(actualPantryRanked, expectedPantryRanked);

	// Empty ratings and zero pantry matches preserve exact behavior
	const unratedPrefs = {
		...prefs,
		ratings: Object.fromEntries(corpus.map((item) => [item.id, 0]))
	};
	assert.deepEqual(
		rankRecipes(corpus, stock, unratedPrefs, now, { includeConflicts: true }).map(
			(item) => item.id
		),
		referenceRank(corpus, stock, unratedPrefs)
	);
	assert.deepEqual(
		rankPantryRecipes(corpus, stock, prefs, [pantry('saffron threads', 1, 'tsp')], now),
		[]
	);

	// Diet tags, allergens, and conflict-excluding passes match reference bit-for-bit
	const dietPrefs = {
		...prefs,
		diet: 'pescatarian',
		allergies: 'chicken'
	};
	assert.deepEqual(
		rankRecipes(corpus, stock, dietPrefs, now, { includeConflicts: true }).map((item) => item.id),
		referenceRank(corpus, stock, dietPrefs, undefined, false, true)
	);
	assert.deepEqual(
		rankRecipes(corpus, stock, dietPrefs, now, { includeConflicts: false }).map((item) => item.id),
		referenceRank(corpus, stock, dietPrefs, undefined, false, false)
	);
	assert.deepEqual(
		rankPantryRecipes(corpus, stock, dietPrefs, undefined, now).map((item) => item.id),
		referenceRank(corpus, stock, dietPrefs, undefined, true, true)
	);
});

test('rankRecipes and rankPantryRecipes scale under 50ms across 250 rated recipes with 8 and 100 tags', () => {
	const initial = createInitialState();
	const now = new Date('2026-12-05T12:00:00.000Z');
	const cuisines = [
		'Mediterranean',
		'Greek-inspired',
		'Indian',
		'South Asian',
		'Japanese',
		'East Asian',
		'Mexican',
		'Thai'
	];
	const difficulties = ['Easy', 'Moderate', 'Adventurous', 'Simple', 'Intermediate', 'Challenging'];
	const buildRatedCollection = (tagCount: number): Recipe[] =>
		Array.from({ length: 250 }, (_, i) =>
			recipe({
				id: `scale-${tagCount}-${i}`,
				title: `Scaled Recipe ${i}`,
				cuisine: cuisines[i % cuisines.length],
				difficulty: difficulties[i % difficulties.length],
				time: 15 + (i % 90),
				prepTime: 10 + (i % 20),
				cookTime: 10 + (i % 45),
				rating: 1 + ((i * 7) % 41) / 10,
				tags: Array.from({ length: tagCount }, (_, t) => `Tàg’s-${(i + t * 3) % 120}`),
				ingredients: [
					{ name: i % 2 === 0 ? 'chickpeas' : 'olive oil', quantity: 1, unit: 'cup' },
					{ name: 'garlic', quantity: 2, unit: 'cloves' }
				]
			})
		);

	const prefs = {
		...initial.preferences,
		diet: 'none',
		allergies: '',
		cuisines: ['Mediterranean', 'Japanese', 'Indian'],
		complexity: 'Moderate',
		maxTime: 45
	};
	const stock = [pantry('chickpeas', 4, 'cups', '2026-12-06'), pantry('garlic', 20, 'cloves')];
	const recipes8Tags = buildRatedCollection(8);
	const recipes100Tags = buildRatedCollection(100);

	const measureMedianMs = (fn: () => Recipe[], expectedLength: number): number => {
		for (let warmup = 0; warmup < 2; warmup += 1) {
			assert.equal(fn().length, expectedLength);
		}
		const samples: number[] = [];
		for (let i = 0; i < 5; i += 1) {
			const start = performance.now();
			const result = fn();
			samples.push(performance.now() - start);
			assert.equal(result.length, expectedLength);
		}
		samples.sort((a, b) => a - b);
		return samples[Math.floor(samples.length / 2)];
	};

	const elapsed8 = measureMedianMs(
		() => rankRecipes(recipes8Tags, stock, prefs, now, { includeConflicts: true }),
		250
	);
	assert.ok(
		elapsed8 < 50,
		`expected 250 rated recipes (8 tags) p50 < 50ms, took ${elapsed8.toFixed(2)}ms`
	);

	const elapsed100 = measureMedianMs(
		() => rankRecipes(recipes100Tags, stock, prefs, now, { includeConflicts: true }),
		250
	);
	assert.ok(
		elapsed100 < 50,
		`expected 250 rated recipes (100 tags) p50 < 50ms, took ${elapsed100.toFixed(2)}ms`
	);

	const elapsedPantry100 = measureMedianMs(
		() => rankPantryRecipes(recipes100Tags, stock, prefs, undefined, now),
		250
	);
	assert.ok(
		elapsedPantry100 < 50,
		`expected rankPantryRecipes on 250 rated recipes (100 tags) p50 < 50ms, took ${elapsedPantry100.toFixed(2)}ms`
	);
});

test('culinary compound ingredient names, uncertain-match handling, and preference summaries stay consistent with #96', () => {
	const initial = createInitialState();
	const trickRecipe = recipe({
		id: 'compound-safe',
		tags: ['vegan', 'gluten-free', 'dairy-free'],
		ingredients: [
			{ name: 'butter beans', quantity: 1, unit: 'can' },
			{ name: 'butternut squash', quantity: 10, unit: 'oz' },
			{ name: 'light coconut milk', quantity: 1, unit: 'cup' },
			{ name: 'chickpeas', quantity: 1, unit: 'can' },
			{ name: 'eggplant', quantity: 1, unit: 'whole' },
			{ name: 'gluten-free buckwheat groats', quantity: 1, unit: 'cup' },
			{ name: 'nutmeg', quantity: 0.25, unit: 'tsp' }
		]
	});

	const safeReport = evaluateRecipeConflicts(trickRecipe, {
		diet: 'vegan',
		allergies: 'dairy, milk, eggs, chicken, wheat, gluten, tree nuts'
	});
	assert.equal(safeReport.hasConflict, false);
	assert.deepEqual(safeReport.matchingIngredientIndices, []);

	// Uncertain gluten cross-contact ingredients (unlabeled buckwheat / oats) surface #96's Check labels guidance.
	const unlabeledBuckwheat = recipe({
		id: 'unlabeled-buckwheat',
		ingredients: [{ name: 'buckwheat groats', quantity: 1, unit: 'cup' }]
	});
	const buckwheatReport = evaluateRecipeConflicts(unlabeledBuckwheat, {
		diet: 'gluten-free',
		allergies: ''
	});
	assert.equal(buckwheatReport.hasConflict, true);
	assert.deepEqual(buckwheatReport.labelCheckItems, ['buckwheat']);
	assert.equal(buckwheatReport.badge, 'Check labels');
	assert.equal(buckwheatReport.summary, 'Check label for gluten (buckwheat)');

	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: '' }), false);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: 'none' }), false);
	assert.equal(
		hasActiveDietaryRestrictions({ diet: 'none', allergies: 'No known food allergies' }),
		false
	);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'Vegan', allergies: '' }), true);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: 'soy' }), true);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: 'peantus' }), true);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: 'severe allergy' }), true);
	assert.equal(
		formatSavedPreferencesSummary({
			...initial.preferences,
			maxTime: 30,
			complexity: 'Adventurous',
			cuisines: ['Japanese', 'Italian'],
			diet: 'Pescatarian',
			allergies: 'chicken, peanuts'
		}),
		'30 minutes · Adventurous · Japanese, Italian · Pescatarian · Avoids: chicken, peanut'
	);
	assert.equal(
		formatSavedPreferencesSummary({
			...initial.preferences,
			maxTime: 45,
			complexity: 'Easy',
			cuisines: [],
			diet: 'none',
			allergies: 'severe allergy'
		}),
		'45 minutes · Easy · Open to every cuisine · No dietary restriction · Avoids: severe allergy'
	);
});

test('ranking and conflict evaluation keep existing recipe records non-destructive including legacy tag sets', () => {
	const initial = createInitialState();
	const legacyRecipes = structuredClone(initial.recipes).map((item) => {
		if (item.id === 'sesame-salmon-bowls') {
			return { ...item, tags: ['high-protein', 'quick', 'dairy-free'], saved: true };
		}
		if (item.id === 'tomato-butter-beans') {
			return { ...item, tags: ['vegetarian', 'quick', 'comfort-food'], saved: true };
		}
		if (item.id === 'coconut-red-lentil-dal') {
			return { ...item, tags: ['vegan', 'comfort-food', 'meal-prep'] };
		}
		return item;
	});
	const snapshotBefore = structuredClone(legacyRecipes);

	const rankedPescatarian = rankRecipes(
		legacyRecipes,
		[],
		{
			...initial.preferences,
			diet: 'pescatarian',
			cuisines: ['Japanese', 'Italian'],
			allergies: 'chicken'
		},
		new Date(),
		{ includeConflicts: true }
	);
	assert.deepEqual(
		rankedPescatarian
			.slice(0, 2)
			.map((item) => item.id)
			.sort(),
		['sesame-salmon-bowls', 'tomato-butter-beans']
	);

	const rankedGlutenFree = rankPantryRecipes(
		legacyRecipes,
		[pantry('red lentils', 1, 'cup'), pantry('orzo', 2, 'cups')],
		{
			...initial.preferences,
			diet: 'gluten-free',
			allergies: 'dairy',
			cuisines: []
		}
	);
	assert.equal(rankedGlutenFree[0].id, 'coconut-red-lentil-dal');
	assert.deepEqual(legacyRecipes, snapshotBefore);
});

test('matches caseinate milk derivatives despite nondairy qualifiers and demotes them in ranking', () => {
	const initial = createInitialState();

	for (const dairyItem of [
		'non-dairy creamer (sodium caseinate)',
		'nondairy creamer (sodium caseinate)',
		'non-dairy sodium caseinate',
		'sodium caseinate (non-dairy)',
		'nondairy creamer - sodium caseinate',
		'caseinate',
		'sodium caseinate',
		'calcium caseinate',
		'crème fraîche'
	]) {
		const dish = recipe({
			id: `caseinate-${dairyItem}`,
			tags: ['dairy-free', 'quick'],
			ingredients: [{ name: dairyItem, quantity: 2, unit: 'tbsp' }]
		});

		const milkReport = evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'milk' });
		assert.equal(milkReport.hasConflict, true, `expected milk allergy to flag "${dairyItem}"`);
		assert.deepEqual(milkReport.allergenMatches, ['dairy']);
		assert.deepEqual(milkReport.matchingIngredientIndices, [0]);
		assert.deepEqual(milkReport.ingredientReasons[0], ['avoided: dairy']);
		assert.equal(milkReport.badge, 'Allergen alert');
		assert.equal(milkReport.summary, 'Contains avoided dairy');

		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'dairy' }).hasConflict,
			true,
			`expected dairy allergy to flag "${dairyItem}"`
		);
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'dairy-free', allergies: '' }).hasConflict,
			true,
			`expected dairy-free diet to flag "${dairyItem}"`
		);
		assert.equal(
			evaluateRecipeConflicts(dish, { diet: 'vegan', allergies: '' }).hasConflict,
			true,
			`expected vegan diet to flag "${dairyItem}"`
		);
	}

	for (const safeCreamer of ['non-dairy creamer', 'caseinate-free non-dairy creamer']) {
		const safeDish = recipe({
			id: `safe-${safeCreamer}`,
			ingredients: [{ name: safeCreamer, quantity: 2, unit: 'tbsp' }]
		});
		const safeReport = evaluateRecipeConflicts(safeDish, {
			diet: 'dairy-free',
			allergies: 'milk'
		});
		assert.equal(safeReport.hasConflict, false, `expected "${safeCreamer}" to stay safe`);
	}

	const caseinateLatte = recipe({
		id: 'caseinate-latte',
		title: 'Spiced creamer coffee',
		tags: ['quick', 'dairy-free'],
		rating: 5,
		ingredients: [
			{ name: 'brewed coffee', quantity: 1, unit: 'cup' },
			{ name: 'non-dairy creamer (sodium caseinate)', quantity: 2, unit: 'tbsp' }
		]
	});
	const safeOatLatte = recipe({
		id: 'safe-oat-latte',
		title: 'Oat creamer coffee',
		tags: ['quick', 'dairy-free'],
		rating: 3,
		ingredients: [
			{ name: 'brewed coffee', quantity: 1, unit: 'cup' },
			{ name: 'non-dairy creamer', quantity: 2, unit: 'tbsp' }
		]
	});
	const dal = initial.recipes.find((item) => item.id === 'coconut-red-lentil-dal')!;
	const milkPrefs = {
		...initial.preferences,
		diet: 'none',
		allergies: 'milk',
		cuisines: []
	};

	const ranked = rankRecipes([caseinateLatte, safeOatLatte, dal], [], milkPrefs, new Date(), {
		includeConflicts: true
	});
	assert.equal(ranked[ranked.length - 1]?.id, 'caseinate-latte');
	assert.ok(ranked.findIndex((item) => item.id === 'safe-oat-latte') < ranked.length - 1);
	assert.ok(ranked.findIndex((item) => item.id === 'coconut-red-lentil-dal') < ranked.length - 1);

	const pantryRanked = rankPantryRecipes(
		[caseinateLatte, safeOatLatte],
		[pantry('brewed coffee', 2, 'cups'), pantry('non-dairy creamer (sodium caseinate)', 8, 'tbsp')],
		milkPrefs
	);
	assert.deepEqual(
		pantryRanked.map((item) => item.id),
		['safe-oat-latte', 'caseinate-latte']
	);
});

test('parseIngredientBatch preserves #97 meal-deduction quantities and #160 culinary shopping units', () => {
	const batch = parseIngredientBatch(
		'1 gallon vegetable broth [Pantry, Stock]; 1 lb cheddar [Dairy, Cheese], 1 1/2 cups whole milk [Dairy], , [Ignored]'
	);
	assert.equal(batch.rejectedCount, 1);
	assert.deepEqual(
		batch.items.map((item) => ({
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category
		})),
		[
			{ name: 'vegetable broth', quantity: 1, unit: 'gal', category: 'Pantry, Stock' },
			{ name: 'cheddar', quantity: 1, unit: 'lb', category: 'Dairy, Cheese' },
			{ name: 'whole milk', quantity: 1.5, unit: 'cup', category: 'Dairy' }
		]
	);

	const soup = recipe({
		id: 'soup',
		title: 'Cheddar chowder',
		servings: 2,
		ingredients: [
			{ name: 'vegetable broth', quantity: 15, unit: 'cup' },
			{ name: 'cheddar', quantity: 15, unit: 'oz' },
			{ name: 'whole milk', quantity: 1.375, unit: 'cup' }
		]
	});
	const panSauce = recipe({
		id: 'pan-sauce',
		title: 'Quick pan sauce',
		servings: 2,
		ingredients: [
			{ name: 'vegetable broth', quantity: 18, unit: 'tbsp' },
			{ name: 'cheddar', quantity: 3, unit: 'oz' },
			{ name: 'whole milk', quantity: 0.25, unit: 'cup' }
		]
	});

	const now = new Date('2026-10-19T12:00:00Z');
	let state = {
		...createNewUserState(),
		recipes: [soup, panSauce]
	};
	state = upsertMeal(
		state,
		{ id: 'm1', date: '2026-10-19', slot: 'Dinner', recipeId: 'soup', servings: 2 },
		now
	);
	state = upsertMeal(
		state,
		{ id: 'm2', date: '2026-10-21', slot: 'Dinner', recipeId: 'pan-sauce', servings: 2 },
		now
	);
	state = addPantryItems(
		state,
		batch.items.map((item, idx) => ({
			id: `pantry-in-${idx}`,
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category,
			checked: true
		})),
		now,
		(() => {
			let n = 0;
			return () => `lot-${++n}`;
		})()
	);

	// Weekly demand across m1 + m2 minus parsed bulk pantry stock stays in #160 culinary units
	assert.deepEqual(
		state.shopping
			.filter((item) => !item.checked)
			.map((item) => ({
				name: normalizeName(item.name),
				quantity: item.quantity,
				formatted: formatRecipeQuantity(item.quantity),
				unit: item.unit
			}))
			.sort((a, b) => a.name.localeCompare(b.name)),
		[
			{ name: 'cheddar', quantity: 2, formatted: '2', unit: 'oz' },
			{ name: 'vegetable broth', quantity: 2, formatted: '2', unit: 'tbsp' },
			{ name: 'whole milk', quantity: 2, formatted: '2', unit: 'tbsp' }
		]
	);

	// Opting out of pantry deduction (#85/#97) keeps parsed stock intact so m2 needs nothing
	const skippedDeduction = completeMeal(
		state,
		'm1',
		{ deductPantry: false, leftoverServings: 0 },
		new Date('2026-10-19T18:00:00Z')
	);
	assert.deepEqual(
		skippedDeduction.pantry.map((item) => ({ quantity: item.quantity, unit: item.unit })),
		[
			{ quantity: 1, unit: 'gal' },
			{ quantity: 1, unit: 'lb' },
			{ quantity: 1.5, unit: 'cup' }
		]
	);
	assert.deepEqual(
		skippedDeduction.shopping.filter((item) => !item.checked),
		[]
	);

	// Opting in (#97) deducts parsed stock and refreshes m2 shortages in #160 culinary units
	const deducted = completeMeal(
		state,
		'm1',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-10-19T18:00:00Z')
	);
	assert.deepEqual(
		deducted.pantry.map((item) => ({ quantity: item.quantity, unit: item.unit })),
		[
			{ quantity: 0.0625, unit: 'gal' },
			{ quantity: 0.0625, unit: 'lb' },
			{ quantity: 0.125, unit: 'cup' }
		]
	);
	assert.deepEqual(
		deducted.shopping
			.filter((item) => !item.checked)
			.map((item) => ({
				name: normalizeName(item.name),
				quantity: item.quantity,
				unit: item.unit
			}))
			.sort((a, b) => a.name.localeCompare(b.name)),
		[
			{ name: 'cheddar', quantity: 2, unit: 'oz' },
			{ name: 'vegetable broth', quantity: 2, unit: 'tbsp' },
			{ name: 'whole milk', quantity: 2, unit: 'tbsp' }
		]
	);
});

test('count-scoped container and herb aliases match singular and plural forms without inventing package weights or stripping quick-add commas', () => {
	const pairs: Array<[string, string, string]> = [
		['jar', 'jars', 'count:jar'],
		['bottle', 'bottles', 'count:bottle'],
		['package', 'packages', 'count:package'],
		['pkg', 'pkgs', 'count:package'],
		['packet', 'packets', 'count:package'],
		['pouch', 'pouches', 'count:pouch'],
		['bag', 'bags', 'count:bag'],
		['box', 'boxes', 'count:box'],
		['carton', 'cartons', 'count:carton'],
		['tub', 'tubs', 'count:tub'],
		['container', 'containers', 'count:container'],
		['stick', 'sticks', 'count:stick'],
		['can', 'tins', 'count:can'],
		['sprig', 'sprigs', 'count:sprig'],
		['stalk', 'stalks', 'count:stalk'],
		['leaf', 'leaves', 'count:leaf'],
		['fillet', 'fillets', 'count:fillet'],
		['sheet', 'sheets', 'count:sheet'],
		['handful', 'handfuls', 'count:handful']
	];

	for (const [singular, plural, expectedDimension] of pairs) {
		const left = unitInfo(singular);
		const right = unitInfo(plural);
		assert.equal(left.dimension, expectedDimension, `dimension mismatch for ${singular}`);
		assert.deepEqual(right, left, `singular/plural mismatch for ${singular} vs ${plural}`);
	}

	const marinaraDinner = recipe({
		servings: 4,
		ingredients: [
			{ name: 'marinara', quantity: 2, unit: 'jar' },
			{ name: 'fresh thyme', quantity: 4, unit: 'sprig' },
			{ name: 'firm tofu', quantity: 1, unit: 'package' }
		]
	});

	// Plural jar/sprig pantry lots cover singular recipe counts, while unweighted package never invents gram/oz weights.
	const shopping = buildShoppingList(
		[marinaraDinner],
		[pantry('marinara', 2, 'jars'), pantry('thyme', 4, 'sprigs'), pantry('firm tofu', 400, 'g')],
		[{ id: 'm1', date: '2026-11-20', slot: 'Dinner', recipeId: marinaraDinner.id, servings: 4 }],
		new Date('2026-11-20T12:00:00Z')
	);
	assert.deepEqual(
		shopping.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[{ name: 'firm tofu', quantity: 1, unit: 'package' }]
	);

	// Pantry quick-add keeps comma splitting and [Category] tags separate from recipe prep-note stripping.
	assert.deepEqual(
		parseIngredientLines('2 jars marinara [Pantry, sauces], 4 sprigs fresh basil [Produce]'),
		[
			{ name: 'marinara', quantity: 2, unit: 'jar', category: 'Pantry, sauces' },
			{ name: 'fresh basil', quantity: 4, unit: 'sprig', category: 'Produce' }
		]
	);
});

test('explicitly sized packages canonicalize equivalent spellings, strip non-quantity modifiers, and never match a different package size by accident', () => {
	// Equivalent package size spellings share one canonical package identity.
	const can14 = unitInfo('can (14 oz)');
	assert.deepEqual(can14, {
		dimension: 'unit:can (14 oz)',
		factor: 1,
		display: 'can (14 oz)',
		system: 'custom'
	});
	assert.deepEqual(unitInfo('cans (14 ounces)'), can14);
	assert.deepEqual(unitInfo('can (14-ounce)'), can14);
	assert.deepEqual(unitInfo('can (14 oz, drained and rinsed)'), can14);
	assert.deepEqual(unitInfo('tins (net wt 14 oz)'), can14);

	const pkg14 = unitInfo('package (14 oz)');
	assert.deepEqual(unitInfo('packages (14-oz)'), pkg14);
	assert.deepEqual(unitInfo('pkgs (14 ounces)'), pkg14);

	// Non-quantity parenthetical modifiers collapse to the base unit rather than inventing a custom size.
	assert.deepEqual(unitInfo('can (drained)'), unitInfo('can'));
	assert.deepEqual(unitInfo('cans (drained and rinsed)'), unitInfo('can'));
	assert.deepEqual(unitInfo('cups (packed)'), unitInfo('cup'));
	assert.equal(normalizeName('chickpeas (15 oz)'), 'chickpea');
	assert.equal(normalizeName('garbanzo beans (15 oz)'), 'chickpea');

	// Different sizes, unsized containers, and raw mass/volume remain distinct dimensions.
	assert.notEqual(unitInfo('can (14 oz)').dimension, unitInfo('can (28 oz)').dimension);
	assert.notEqual(unitInfo('can (14 oz)').dimension, unitInfo('can').dimension);
	assert.notEqual(unitInfo('can (14 oz)').dimension, unitInfo('oz').dimension);
	assert.notEqual(unitInfo('package (14 oz)').dimension, unitInfo('package (16 oz)').dimension);
	assert.notEqual(unitInfo('package (14 oz)').dimension, unitInfo('package').dimension);

	// Quick-add ingredient parser preserves package sizes across post-unit, pre-unit, and adjacent forms.
	assert.deepEqual(parseIngredientLine('2 cans (14 oz) crushed tomatoes [Canned]'), {
		name: 'crushed tomatoes',
		quantity: 2,
		unit: 'can (14 oz)',
		category: 'Canned'
	});
	assert.deepEqual(parseIngredientLine('2 (14-ounce) cans crushed tomatoes'), {
		name: 'crushed tomatoes',
		quantity: 2,
		unit: 'can (14 oz)',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 (15 oz, drained) can chickpeas'), {
		name: 'chickpeas',
		quantity: 1,
		unit: 'can (15 oz)',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 (drained) can chickpeas'), {
		name: 'chickpeas',
		quantity: 1,
		unit: 'can',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('2 14-oz cans crushed tomatoes'), {
		name: 'crushed tomatoes',
		quantity: 2,
		unit: 'can (14 oz)',
		category: 'Pantry'
	});
	assert.deepEqual(parseIngredientLine('1 can (drained) chickpeas'), {
		name: 'chickpeas',
		quantity: 1,
		unit: 'can',
		category: 'Pantry'
	});

	const chili14Oz = recipe({
		id: 'chili-14',
		title: 'Weeknight 14-oz Tomato Chili',
		servings: 4,
		ingredients: [
			{ name: 'crushed tomatoes', quantity: 2, unit: 'can (14 oz)' },
			{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)' }
		]
	});
	const chili28Oz = recipe({
		id: 'chili-28',
		title: 'Sunday 28-oz Tomato Chili',
		servings: 4,
		ingredients: [
			{ name: 'crushed tomatoes', quantity: 2, unit: 'can (28 oz)' },
			{ name: 'firm tofu', quantity: 1, unit: 'package (16 oz)' }
		]
	});

	const now = new Date('2026-11-21T12:00:00Z');
	const initial = createInitialState();

	// Ranking: 28-oz cans + 16-oz package in pantry must NOT satisfy the 14-oz recipe.
	const rankedWithWrongSizes = rankRecipes(
		[chili14Oz, chili28Oz],
		[pantry('crushed tomatoes', 2, 'can (28 oz)'), pantry('firm tofu', 1, 'package (16 oz)')],
		initial.preferences,
		now
	);
	assert.equal(rankedWithWrongSizes[0].id, 'chili-28');

	// Shopping list: 28-oz cans, unsized cans, and raw oz/g lots never cover 14-oz package demand,
	// while an equivalent 'cans (14 ounces)' pantry lot reduces the 14-oz demand by 1.
	const wrongSizeShopping = buildShoppingList(
		[chili14Oz],
		[
			pantry('crushed tomatoes', 3, 'can (28 oz)'),
			pantry('crushed tomatoes', 2, 'can'),
			pantry('crushed tomatoes', 28, 'oz'),
			pantry('firm tofu', 2, 'package (16 oz)'),
			pantry('firm tofu', 500, 'g')
		],
		[{ id: 'm-14', date: '2026-11-21', slot: 'Dinner', recipeId: 'chili-14', servings: 4 }],
		now
	);
	assert.deepEqual(
		wrongSizeShopping
			.map(({ name, quantity, unit }) => ({ name, quantity, unit }))
			.sort((a, b) => a.name.localeCompare(b.name)),
		[
			{ name: 'crushed tomatoes', quantity: 2, unit: 'can (14 oz)' },
			{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)' }
		]
	);

	const matchingVariantShopping = buildShoppingList(
		[chili14Oz],
		[
			pantry('crushed tomatoes', 1, 'cans (14 ounces)'),
			pantry('crushed tomatoes', 2, 'can (28 oz)'),
			pantry('firm tofu', 1, 'packages (14-oz)')
		],
		[{ id: 'm-14', date: '2026-11-21', slot: 'Dinner', recipeId: 'chili-14', servings: 4 }],
		now
	);
	assert.deepEqual(
		matchingVariantShopping.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[{ name: 'crushed tomatoes', quantity: 1, unit: 'can (14 oz)' }]
	);

	// Cooking deduction: completing chili-14 deducts only from the 14-oz lots and leaves 28-oz / 16-oz / unsized lots intact.
	const mixedPantry = [
		{ ...pantry('crushed tomatoes', 2, 'can (28 oz)'), id: 'tom-28' },
		{ ...pantry('crushed tomatoes', 1, 'can'), id: 'tom-unsized' },
		{ ...pantry('crushed tomatoes', 2, 'cans (14 ounces)'), id: 'tom-14' },
		{ ...pantry('firm tofu', 1, 'package (16 oz)'), id: 'tofu-16' },
		{ ...pantry('firm tofu', 1, 'packages (14-oz)'), id: 'tofu-14' }
	];
	const completed = completeMeal(
		{
			...initial,
			pantry: mixedPantry,
			recipes: [chili14Oz],
			meals: [{ id: 'm-14', date: '2026-11-21', slot: 'Dinner', recipeId: 'chili-14', servings: 4 }]
		},
		'm-14',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-11-21T18:00:00Z')
	);
	const byId = new Map(completed.pantry.map((item) => [item.id, item]));
	assert.equal(byId.get('tom-28')?.quantity, 2);
	assert.equal(byId.get('tom-unsized')?.quantity, 1);
	assert.equal(byId.get('tom-14')?.quantity, 0);
	assert.equal(byId.get('tofu-16')?.quantity, 1);
	assert.equal(byId.get('tofu-14')?.quantity, 0);
});

test('consumeRecipeFromPantry preserves 6-decimal fractional deduction precision without base-unit factor drift', () => {
	const fractionalSkillet = recipe({
		id: 'fractional-skillet',
		title: 'Fractional Olive Oil Skillet',
		servings: 4,
		ingredients: [
			{ name: 'extra-virgin olive oil', quantity: 0.333333, unit: 'cups' },
			{ name: 'unsalted butter', quantity: 0.25, unit: 'cup' }
		]
	});
	const initialPantry = [
		{ ...pantry('extra-virgin olive oil', 1, 'cup'), id: 'lot-oil' },
		{ ...pantry('unsalted butter', 16, 'tbsp'), id: 'lot-butter' }
	];
	const now = new Date('2026-12-05T18:30:00.000Z');
	const consumed = consumeRecipeFromPantry(initialPantry, fractionalSkillet, 6, now);
	assert.equal(consumed.uncoveredByBucket.size, 0);
	assert.equal(consumed.pantry[0].quantity, 0.500001);
	assert.equal(consumed.pantry[0].restockQuantity, 1);
	assert.equal(consumed.pantry[1].quantity, 10);
	assert.equal(consumed.pantry[1].restockQuantity, 16);
});

test('buildScopedShoppingLists allocates usable pantry lots once chronologically across disjoint and overlapping scopes without mutating pantry', () => {
	const now = new Date('2026-12-07T12:00:00Z');
	const soup = recipe({
		id: 'broth-soup',
		title: 'Winter Broth Soup',
		servings: 2,
		ingredients: [{ name: 'vegetable broth', quantity: 2, unit: 'cup' }]
	});
	const pantrySnapshot: Ingredient[] = [
		{ ...pantry('vegetable broth', 2, 'cup', '2026-12-20'), id: 'lot-broth' }
	];
	const earlyMeal: Meal = {
		id: 'm-tue',
		date: '2026-12-08',
		slot: 'Dinner',
		recipeId: soup.id,
		servings: 2
	};
	const lateMeal: Meal = {
		id: 'm-fri',
		date: '2026-12-11',
		slot: 'Dinner',
		recipeId: soup.id,
		servings: 2
	};

	// Forward scope order: early range consumes 2 cups broth, late range emits 2-cup shortage
	const forward = buildScopedShoppingLists(
		[soup],
		pantrySnapshot,
		[
			{ scopeKey: 'range:2026-12-07..2026-12-09', meals: [earlyMeal] },
			{ scopeKey: 'range:2026-12-10..2026-12-13', meals: [lateMeal] }
		],
		now
	);
	assert.deepEqual(forward.get('range:2026-12-07..2026-12-09'), []);
	assert.deepEqual(
		forward.get('range:2026-12-10..2026-12-13')?.map(({ name, quantity, unit }) => ({
			name,
			quantity,
			unit
		})),
		[{ name: 'vegetable broth', quantity: 2, unit: 'cup' }]
	);

	// Reverse scope order still allocates chronologically to earlyMeal (2026-12-08) before lateMeal (2026-12-11)
	const reversed = buildScopedShoppingLists(
		[soup],
		pantrySnapshot,
		[
			{ scopeKey: 'range:2026-12-10..2026-12-13', meals: [lateMeal] },
			{ scopeKey: 'range:2026-12-07..2026-12-09', meals: [earlyMeal] }
		],
		now
	);
	assert.deepEqual(reversed.get('range:2026-12-07..2026-12-09'), []);
	assert.deepEqual(
		reversed.get('range:2026-12-10..2026-12-13')?.map(({ name, quantity, unit }) => ({
			name,
			quantity,
			unit
		})),
		[{ name: 'vegetable broth', quantity: 2, unit: 'cup' }]
	);

	// Ephemeral allocation: pantry lot quantity and keys stay untouched
	assert.equal(pantrySnapshot[0].quantity, 2);
	assert.equal('reserved' in pantrySnapshot[0], false);
});

test('buildShoppingList skips note-only meals and adds zero grocery items for notes', () => {
	const tacos = recipe({
		id: 'tacos',
		title: 'Black Bean Tacos',
		servings: 2,
		ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }]
	});
	const now = new Date('2026-12-06T12:00:00Z');

	const noteOnlyList = buildShoppingList(
		[tacos],
		[],
		[
			{ id: 'note-1', date: '2026-12-06', slot: 'Dinner', note: 'Thai takeout' },
			{ id: 'note-2', date: '2026-12-07', slot: 'Lunch', note: 'Leftovers night' }
		],
		now
	);
	assert.deepEqual(noteOnlyList, []);

	const mixedList = buildShoppingList(
		[tacos],
		[],
		[
			{ id: 'note-1', date: '2026-12-06', slot: 'Dinner', note: 'Thai takeout' },
			{ id: 'meal-1', date: '2026-12-08', slot: 'Dinner', recipeId: tacos.id, servings: 4 }
		],
		now
	);
	assert.equal(mixedList.length, 1);
	assert.equal(mixedList[0]?.name, 'black beans');
	assert.equal(mixedList[0]?.quantity, 2);
});

test('rankRecipes and rankPantryRecipes reuse a supplied PantryLotIndex without changing ranked output', () => {
	const initial = createInitialState();
	const now = new Date('2026-12-05T12:00:00.000Z');
	const corpus: Recipe[] = [
		...initial.recipes,
		recipe({
			id: 'chickpea-bowl',
			title: 'Chickpea Bowl',
			cuisine: 'Mediterranean',
			tags: ['quick', 'vegetarian'],
			rating: 4,
			ingredients: [
				{ name: 'chickpeas', quantity: 1, unit: 'cup' },
				{ name: 'olive oil', quantity: 1, unit: 'tbsp' }
			]
		}),
		recipe({
			id: 'garlic-greens',
			title: 'Garlic Greens',
			cuisine: 'Italian',
			tags: ['quick'],
			rating: 5,
			ingredients: [
				{ name: 'spinach', quantity: 2, unit: 'cups' },
				{ name: 'garlic', quantity: 2, unit: 'cloves' }
			]
		})
	];
	const stock: Ingredient[] = [
		pantry('chickpeas', 2, 'cups', '2026-12-06'),
		pantry('olive oil', 0.5, 'cup'),
		pantry('spinach', 3, 'cups', '2026-12-06'),
		pantry('garlic', 6, 'cloves')
	];
	const priorityStock: Ingredient[] = [pantry('spinach', 3, 'cups', '2026-12-06')];
	const prefs = {
		...initial.preferences,
		diet: 'vegetarian',
		allergies: 'peanuts',
		cuisines: ['Mediterranean', 'Italian']
	};

	const pantryIndex = indexUsablePantry(stock, now);
	const priorityMatchIndex = indexUsablePantry(priorityStock, now);

	// rankRecipes matches baseline with precomputed pantryIndex (both includeConflicts modes)
	for (const includeConflicts of [true, false]) {
		const baseline = rankRecipes(corpus, stock, prefs, now, { includeConflicts });
		const withIndex = rankRecipes(corpus, stock, prefs, now, { includeConflicts, pantryIndex });
		assert.deepEqual(
			withIndex.map((item) => item.id),
			baseline.map((item) => item.id)
		);
		// Passing empty pantry array alongside pantryIndex proves the supplied index is reused
		const reusedWithEmptyPantry = rankRecipes(corpus, [], prefs, now, {
			includeConflicts,
			pantryIndex
		});
		assert.deepEqual(
			reusedWithEmptyPantry.map((item) => item.id),
			baseline.map((item) => item.id)
		);
	}

	// rankPantryRecipes matches baseline with precomputed pantryIndex + matchIndex (no priority items)
	const baselinePantry = rankPantryRecipes(corpus, stock, prefs, undefined, now);
	const withPantryIndex = rankPantryRecipes(corpus, stock, prefs, undefined, now, {
		pantryIndex,
		matchIndex: pantryIndex
	});
	assert.deepEqual(
		withPantryIndex.map((item) => item.id),
		baselinePantry.map((item) => item.id)
	);
	const reusedPantryWithEmptyArray = rankPantryRecipes(corpus, [], prefs, undefined, now, {
		pantryIndex,
		matchIndex: pantryIndex
	});
	assert.deepEqual(
		reusedPantryWithEmptyArray.map((item) => item.id),
		baselinePantry.map((item) => item.id)
	);

	// rankPantryRecipes matches baseline with priority targetIngredients and precomputed matchIndex
	const baselinePriority = rankPantryRecipes(corpus, stock, prefs, priorityStock, now);
	const withPriorityIndex = rankPantryRecipes(corpus, stock, prefs, priorityStock, now, {
		pantryIndex,
		matchIndex: priorityMatchIndex
	});
	assert.deepEqual(
		withPriorityIndex.map((item) => item.id),
		baselinePriority.map((item) => item.id)
	);
	const reusedPriorityWithEmptyArrays = rankPantryRecipes(corpus, [], prefs, [], now, {
		pantryIndex,
		matchIndex: priorityMatchIndex
	});
	assert.deepEqual(
		reusedPriorityWithEmptyArrays.map((item) => item.id),
		baselinePriority.map((item) => item.id)
	);
});

test('parseIngredientLine handles shared prep lexicons, adverbs, cut attributes, and sized containers', () => {
	const cases: Array<{
		line: string;
		expected: { name: string; quantity: number; unit: string };
	}> = [
		{
			line: '2 cloves garlic, smashed',
			expected: { name: 'garlic', quantity: 2, unit: 'clove' }
		},
		{
			line: '1 lb chicken breast, boneless, skinless',
			expected: { name: 'chicken breast', quantity: 1, unit: 'lb' }
		},
		{
			line: '1 lb boneless, skinless chicken breasts, cut into bite-sized pieces',
			expected: { name: 'boneless, skinless chicken breasts', quantity: 1, unit: 'lb' }
		},
		{
			line: '1 cup walnuts, pressed',
			expected: { name: 'walnuts', quantity: 1, unit: 'cup' }
		},
		{
			line: '2 tbsp butter, browned',
			expected: { name: 'butter', quantity: 2, unit: 'tbsp' }
		},
		{
			line: '1 cup spinach, tightly packed',
			expected: { name: 'spinach', quantity: 1, unit: 'cup' }
		},
		{
			line: '1 tin (14 oz) tomatoes',
			expected: { name: 'tomatoes', quantity: 1, unit: 'can (14 oz)' }
		}
	];

	for (const { line, expected } of cases) {
		const parsed = parseIngredientLine(line);
		assert.ok(parsed, `expected "${line}" to parse`);
		assert.equal(parsed.name, expected.name, `name mismatch for "${line}"`);
		assert.equal(parsed.quantity, expected.quantity, `quantity mismatch for "${line}"`);
		assert.equal(parsed.unit, expected.unit, `unit mismatch for "${line}"`);
	}
});

test('evaluateRecipeConflictsMap matches evaluateRecipeConflicts and integrates with rankRecipes conflictReports', () => {
	const state = createInitialState();
	const preferences = {
		...state.preferences,
		diet: 'Vegetarian',
		allergies: 'peanuts, shellfish'
	};
	const now = new Date('2026-12-10T12:00:00Z');
	const reports = evaluateRecipeConflictsMap(seedRecipes, preferences);
	assert.equal(reports.size, seedRecipes.length);
	for (const recipe of seedRecipes) {
		assert.deepEqual(reports.get(recipe.id), evaluateRecipeConflicts(recipe, preferences));
	}

	const pantryIndex = indexUsablePantry(seedPantry, now);
	const baselineWithConflicts = rankRecipes(seedRecipes, seedPantry, preferences, now, {
		includeConflicts: true,
		pantryIndex
	});
	const cachedWithConflicts = rankRecipes(seedRecipes, seedPantry, preferences, now, {
		includeConflicts: true,
		pantryIndex,
		conflictReports: reports
	});
	assert.deepEqual(
		cachedWithConflicts.map((recipe) => recipe.id),
		baselineWithConflicts.map((recipe) => recipe.id)
	);

	const baselineExcludingConflicts = rankRecipes(seedRecipes, seedPantry, preferences, now, {
		includeConflicts: false,
		pantryIndex
	});
	const cachedExcludingConflicts = rankRecipes(seedRecipes, seedPantry, preferences, now, {
		includeConflicts: false,
		pantryIndex,
		conflictReports: reports
	});
	assert.deepEqual(
		cachedExcludingConflicts.map((recipe) => recipe.id),
		baselineExcludingConflicts.map((recipe) => recipe.id)
	);
});

test('matchRecipePantry skips lot-consumption allocations while preserving match parity and consumeRecipeFromPantry tracking', () => {
	const now = new Date('2026-10-19T12:00:00Z');
	const splitRecipe = recipe({
		id: 'split-olive-oil',
		title: 'Garlicky Greens',
		servings: 2,
		ingredients: [
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' },
			{ name: 'salt', quantity: 0, unit: 'tsp' }
		]
	});

	// Empty pantry short-circuits matchRecipePantry while preserving totalRequired/missingCount and consumeRecipeFromPantry tracking.
	const emptyIndex = indexUsablePantry([], now);
	assert.deepEqual(matchRecipePantry(splitRecipe, emptyIndex, now), {
		matchedCount: 0,
		available: 0,
		expiring: 0,
		totalRequired: 3,
		coveredCount: 0,
		missingCount: 3
	});
	const emptyConsume = consumeRecipeFromPantry([], splitRecipe, 2, now);
	assert.equal(emptyConsume.pantry.length, 0);
	assert.equal(emptyConsume.uncoveredByBucket.size, 3);

	const pantryLots = [pantry('olive oil', 3, 'tbsp'), pantry('spinach', 2, 'cup', '2026-10-20')];
	const pantryIndex = indexUsablePantry(pantryLots, now);
	const fromArray = matchRecipePantry(splitRecipe, pantryLots, now);
	const fromIndex = matchRecipePantry(splitRecipe, pantryIndex, now);

	assert.deepEqual(fromIndex, fromArray);
	// 3 buckets (olive oil: 3/4, spinach: 1/1 expiring, garlic: 0/1); olive oil matches both split lines + spinach = 3 lines.
	assert.equal(fromIndex.matchedCount, 3);
	assert.equal(fromIndex.totalRequired, 3);
	assert.equal(fromIndex.coveredCount, 1);
	assert.equal(fromIndex.missingCount, 2);
	assert.ok(Math.abs(fromIndex.available - (0.75 + 1 + 0) / 3) < 1e-9);
	assert.ok(Math.abs(fromIndex.expiring - 1 / 3) < 1e-9);

	const consumed = consumeRecipeFromPantry(pantryLots, splitRecipe, 2, now);
	assert.deepEqual(
		consumed.pantry.map((item) => ({ name: item.name, quantity: item.quantity })),
		[
			{ name: 'olive oil', quantity: 0 },
			{ name: 'spinach', quantity: 0 }
		]
	);
	assert.equal(consumed.uncoveredByBucket.size, 2);
});

test('matchRecipePantry reports accurate totalRequired, coveredCount, and missingCount across split and partial ingredients', () => {
	const now = new Date(2026, 9, 22, 12);
	const splitRecipe = recipe({
		id: 'split-lines-recipe',
		servings: 2,
		ingredients: [
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'garlic', quantity: 2, unit: 'clove' },
			{ name: 'pasta', quantity: 8, unit: 'oz' },
			{ name: 'parmesan', quantity: 0.5, unit: 'cup' }
		]
	});

	// Partial oil (2 tbsp vs 3 tbsp total across 2 lines) counts as 1 uncovered bucket out of 4 unique buckets
	const partialStock: Ingredient[] = [
		pantry('olive oil', 2, 'tbsp'),
		pantry('garlic', 4, 'clove'),
		pantry('pasta', 8, 'oz')
	];
	const partialMatch = matchRecipePantry(splitRecipe, partialStock, now);
	assert.equal(partialMatch.totalRequired, 4);
	assert.equal(partialMatch.coveredCount, 2);
	assert.equal(partialMatch.missingCount, 2);
	assert.equal(matchesPantryReadiness(partialMatch, 'ready'), false);
	assert.equal(matchesPantryReadiness(partialMatch, 'almost'), true);
	assert.equal(matchesPantryReadiness(partialMatch, 'any'), true);

	// Full stock covers all 4 buckets even with split olive oil lines
	const fullStock: Ingredient[] = [
		pantry('olive oil', 3, 'tbsp'),
		pantry('garlic', 2, 'clove'),
		pantry('pasta', 8, 'oz'),
		pantry('parmesan', 0.5, 'cup')
	];
	const fullMatch = matchRecipePantry(splitRecipe, fullStock, now);
	assert.equal(fullMatch.totalRequired, 4);
	assert.equal(fullMatch.coveredCount, 4);
	assert.equal(fullMatch.missingCount, 0);
	assert.equal(fullMatch.available, 1);
	assert.equal(matchesPantryReadiness(fullMatch, 'ready'), true);
	assert.equal(matchesPantryReadiness(fullMatch, 'almost'), false);
	assert.equal(matchesPantryReadiness(fullMatch, 'any'), true);

	// Empty recipe has zero required ingredients and is never ready
	const emptyRecipe = recipe({ id: 'empty-recipe', servings: 2, ingredients: [] });
	const emptyMatch = matchRecipePantry(emptyRecipe, fullStock, now);
	assert.equal(emptyMatch.totalRequired, 0);
	assert.equal(emptyMatch.coveredCount, 0);
	assert.equal(emptyMatch.missingCount, 0);
	assert.equal(matchesPantryReadiness(emptyMatch, 'ready'), false);
	assert.equal(matchesPantryReadiness(emptyMatch, 'almost'), false);
	assert.equal(matchesPantryReadiness(emptyMatch, 'any'), false);
});

test('matchesPantryReadiness excludes ready recipes from Missing 1-2 and requires pantry availability', () => {
	const now = new Date(2026, 9, 22, 12);
	const testRecipe = recipe({
		id: 'readiness-regression-recipe',
		servings: 2,
		ingredients: [
			{ name: 'pasta', quantity: 8, unit: 'oz' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'garlic', quantity: 2, unit: 'clove' },
			{ name: 'parmesan', quantity: 0.5, unit: 'cup' }
		]
	});

	// 0 missing (ready): matches 'ready' and 'any', NOT 'almost'
	const readyMatch = matchRecipePantry(
		testRecipe,
		[
			pantry('pasta', 8, 'oz'),
			pantry('olive oil', 2, 'tbsp'),
			pantry('garlic', 2, 'clove'),
			pantry('parmesan', 0.5, 'cup')
		],
		now
	);
	assert.equal(readyMatch.missingCount, 0);
	assert.equal(matchesPantryReadiness(readyMatch, 'ready'), true);
	assert.equal(matchesPantryReadiness(readyMatch, 'almost'), false);
	assert.equal(matchesPantryReadiness(readyMatch, 'any'), true);

	// 1 missing with available > 0: matches 'almost' and 'any', NOT 'ready'
	const oneMissingMatch = matchRecipePantry(
		testRecipe,
		[pantry('pasta', 8, 'oz'), pantry('olive oil', 2, 'tbsp'), pantry('garlic', 2, 'clove')],
		now
	);
	assert.equal(oneMissingMatch.missingCount, 1);
	assert.equal(matchesPantryReadiness(oneMissingMatch, 'ready'), false);
	assert.equal(matchesPantryReadiness(oneMissingMatch, 'almost'), true);
	assert.equal(matchesPantryReadiness(oneMissingMatch, 'any'), true);

	// 2 missing with available > 0: matches 'almost' and 'any', NOT 'ready'
	const twoMissingMatch = matchRecipePantry(
		testRecipe,
		[pantry('pasta', 8, 'oz'), pantry('olive oil', 2, 'tbsp')],
		now
	);
	assert.equal(twoMissingMatch.missingCount, 2);
	assert.equal(matchesPantryReadiness(twoMissingMatch, 'ready'), false);
	assert.equal(matchesPantryReadiness(twoMissingMatch, 'almost'), true);
	assert.equal(matchesPantryReadiness(twoMissingMatch, 'any'), true);

	// 3 missing with available > 0: matches 'any' only
	const threeMissingMatch = matchRecipePantry(testRecipe, [pantry('pasta', 8, 'oz')], now);
	assert.equal(threeMissingMatch.missingCount, 3);
	assert.equal(matchesPantryReadiness(threeMissingMatch, 'ready'), false);
	assert.equal(matchesPantryReadiness(threeMissingMatch, 'almost'), false);
	assert.equal(matchesPantryReadiness(threeMissingMatch, 'any'), true);

	// 2 missing with available === 0 (no pantry match at all): matches none
	const twoIngredientRecipe = recipe({
		id: 'two-ingredient-no-match',
		servings: 2,
		ingredients: [
			{ name: 'orzo', quantity: 1, unit: 'cup' },
			{ name: 'feta', quantity: 0.5, unit: 'cup' }
		]
	});
	const unavailableMatch = matchRecipePantry(twoIngredientRecipe, [pantry('pasta', 8, 'oz')], now);
	assert.equal(unavailableMatch.missingCount, 2);
	assert.equal(unavailableMatch.available, 0);
	assert.equal(matchesPantryReadiness(unavailableMatch, 'ready'), false);
	assert.equal(matchesPantryReadiness(unavailableMatch, 'almost'), false);
	assert.equal(matchesPantryReadiness(unavailableMatch, 'any'), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, createNewUserState, seedRecipes } from '../src/lib/data.ts';
import { rankRecipes } from '../src/lib/discovery.ts';
import {
	buildShoppingList,
	coerceRecipeIngredient,
	formatRecipeQuantity,
	isQualifierUnit,
	normalizeName,
	parseCalendarDate,
	parseIngredientLine,
	parseIngredientLines,
	preferenceSummary,
	resolveShoppingQuantity,
	stripIngredientQualifiers,
	unitInfo
} from '../src/lib/domain.ts';
import {
	clearSampleData,
	completeMeal,
	convertCompatibleQuantity,
	reconcileShoppingList,
	transferPurchasedItemsToPantry
} from '../src/lib/kitchen-workflows.ts';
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
	assert.equal(parseIngredientLine('   '), undefined);
	assert.equal(parseIngredientLine('[Produce]'), undefined);
	assert.equal(parseIngredientLine('0 eggs'), undefined);
	assert.equal(parseIngredientLine('1/0 cup milk'), undefined);
});

test('parseIngredientLine recognizes all 77 registered unit aliases', () => {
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
		'slice',
		'slices',
		'can',
		'cans',
		'pinch',
		'pinches',
		'dash',
		'dashes'
	];
	assert.equal(allAliases.length, 77);
	for (const alias of allAliases) {
		const parsed = parseIngredientLine(`2 ${alias} test ingredient`);
		assert.ok(parsed, `expected ${alias} to parse`);
		assert.equal(parsed.quantity, 2);
		assert.equal(parsed.unit, unitInfo(alias).display);
		assert.equal(parsed.name, 'test ingredient');
	}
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

test('pinch and dash convert as 1/16 and 1/8 tsp volume without downscaling tsp shopping deficits', () => {
	const tsp = unitInfo('tsp');
	const pinch = unitInfo('pinch');
	const dash = unitInfo('dash');
	assert.equal(pinch.dimension, 'volume');
	assert.equal(pinch.system, 'count');
	assert.equal(pinch.factor, tsp.factor / 16);
	assert.equal(dash.dimension, 'volume');
	assert.equal(dash.system, 'count');
	assert.equal(dash.factor, tsp.factor / 8);

	const spiced = recipe({
		id: 'spiced-soup',
		servings: 2,
		ingredients: [
			{ name: 'kosher salt', quantity: 2, unit: 'pinches' },
			{ name: 'cayenne', quantity: 1, unit: 'dash' }
		]
	});
	const stocked = [pantry('salt', 1, 'tsp'), pantry('cayenne', 0.5, 'tsp')];
	assert.deepEqual(buildShoppingList([spiced], stocked), []);

	const initial = createNewUserState();
	const afterCooking = completeMeal(
		{
			...initial,
			pantry: stocked,
			recipes: [spiced],
			meals: [
				{ id: 'm-spice', date: '2026-11-28', slot: 'Dinner', recipeId: 'spiced-soup', servings: 2 }
			]
		},
		'm-spice',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-11-28T18:00:00Z')
	);
	assert.equal(afterCooking.pantry.find((i) => i.name === 'salt')?.quantity, 0.875);
	assert.equal(afterCooking.pantry.find((i) => i.name === 'cayenne')?.quantity, 0.375);

	// Small customary volume deficits keep tsp instead of downscaling into pinches or dashes, even when offset by pinch lots.
	const tinyTspDeficit = buildShoppingList(
		[recipe({ ingredients: [{ name: 'vanilla extract', quantity: 1, unit: 'tsp' }] })],
		[pantry('vanilla extract', 0.98, 'tsp')]
	);
	assert.equal(tinyTspDeficit.length, 1);
	assert.equal(tinyTspDeficit[0].unit, 'tsp');
	assert.equal(tinyTspDeficit[0].quantity, 0.02);

	const tspOffsetByPinches = buildShoppingList(
		[recipe({ ingredients: [{ name: 'cayenne', quantity: 0.1, unit: 'tsp' }] })],
		[pantry('cayenne', 1, 'pinch')]
	);
	assert.equal(tspOffsetByPinches.length, 1);
	assert.equal(tspOffsetByPinches[0].unit, 'tsp');
	assert.equal(tspOffsetByPinches[0].quantity, 0.0375);

	// Mixed standard volume + pinch/dash demand downscales into culinary spoons instead of multi-pinch/dash totals (#160).
	const mixedTbspAndPinch = buildShoppingList(
		[
			recipe({
				id: 'r-tbsp',
				ingredients: [{ name: 'smoked paprika', quantity: 1, unit: 'tbsp' }]
			}),
			recipe({
				id: 'r-pinch',
				ingredients: [{ name: 'smoked paprika', quantity: 1, unit: 'pinch' }]
			})
		],
		[pantry('smoked paprika', 0.6, 'tbsp')]
	);
	assert.equal(mixedTbspAndPinch.length, 1);
	assert.equal(mixedTbspAndPinch[0].unit, 'tsp');
	assert.equal(mixedTbspAndPinch[0].quantity, 1.2625);

	const mixedCupAndDash = buildShoppingList(
		[
			recipe({ id: 'r-cup', ingredients: [{ name: 'vegetable broth', quantity: 1, unit: 'cup' }] }),
			recipe({
				id: 'r-dash',
				ingredients: [{ name: 'vegetable broth', quantity: 1, unit: 'dash' }]
			})
		],
		[pantry('vegetable broth', 0.8, 'cup')]
	);
	assert.equal(mixedCupAndDash.length, 1);
	assert.equal(mixedCupAndDash[0].unit, 'tbsp');
	assert.equal(mixedCupAndDash[0].quantity, 3.241667);

	const reconciledWithCheckedPinch = reconcileShoppingList(
		[
			{
				id: 'chk-pinch',
				name: 'cayenne',
				quantity: 1,
				unit: 'pinch',
				checked: true,
				sourceKey: 'week:2026-11-23'
			}
		],
		[{ id: 'add-tsp', name: 'cayenne', quantity: 0.1, unit: 'tsp', checked: false }],
		'week:2026-11-23'
	);
	const uncheckedCayenne = reconciledWithCheckedPinch.find((item) => !item.checked);
	assert.ok(uncheckedCayenne);
	assert.equal(uncheckedCayenne.unit, 'tsp');
	assert.equal(uncheckedCayenne.quantity, 0.0375);

	// Dash-only floor remainders stay in dash rather than downscaling into pinches.
	const tinyDashDeficit = resolveShoppingQuantity(0.04 * dash.factor, [dash]);
	assert.ok(tinyDashDeficit);
	assert.equal(tinyDashDeficit.unit.display, 'dash');
	assert.equal(tinyDashDeficit.quantity, 0.04);
});

test('coerceRecipeIngredient strips qualifiers, maps staple categories and 0 g defaults, and matches stocked staples', () => {
	assert.equal(isQualifierUnit('to taste'), true);
	assert.equal(isQualifierUnit('to serve'), true);
	assert.equal(isQualifierUnit('for brushing'), true);
	assert.equal(isQualifierUnit('tbsp'), false);

	assert.equal(stripIngredientQualifiers('Olive oil for frying'), 'Olive oil');
	assert.equal(stripIngredientQualifiers('Melted butter, for brushing'), 'Melted butter');
	assert.equal(stripIngredientQualifiers('All-purpose flour for dusting'), 'All-purpose flour');
	assert.equal(stripIngredientQualifiers('Lemon wedges to serve'), 'Lemon wedges');

	assert.deepEqual(
		coerceRecipeIngredient({
			name: 'Extra-virgin olive oil, for drizzling',
			quantity: 1,
			unit: 'for drizzling'
		}).ingredient,
		{ name: 'Extra-virgin olive oil', quantity: 1, unit: 'tbsp' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({
			name: 'Melted butter for brushing',
			quantity: 2,
			unit: 'for brushing'
		}).ingredient,
		{ name: 'Melted butter', quantity: 10, unit: 'g' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({
			name: 'All-purpose flour for dusting',
			quantity: 1,
			unit: 'for dusting'
		}).ingredient,
		{ name: 'All-purpose flour', quantity: 10, unit: 'g' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({ name: 'Kosher salt, to taste', quantity: 0, unit: 'to taste' })
			.ingredient,
		{ name: 'Kosher salt', quantity: 0.25, unit: 'tsp' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({ name: 'Lemon wedges to serve', quantity: 1, unit: 'to serve' })
			.ingredient,
		{ name: 'Lemon wedges', quantity: 1, unit: 'each' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({ name: 'Flour tortillas, to serve', quantity: 1, unit: 'to serve' })
			.ingredient,
		{ name: 'Flour tortillas', quantity: 1, unit: 'each' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({ name: 'plain flour', quantity: 0, unit: 'g' }).ingredient,
		{ name: 'plain flour', quantity: 10, unit: 'g' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({ name: 'chickpeas', quantity: 0, unit: 'can' }).ingredient,
		{ name: 'chickpeas', quantity: 1, unit: 'can' }
	);
	assert.deepEqual(
		coerceRecipeIngredient({ name: 'tofu', quantity: 0, unit: 'package' }).ingredient,
		{ name: 'tofu', quantity: 1, unit: 'package' }
	);

	// Modifier aliases match stocked butter, flour, and salt in compatible dimensions, while tsp salt stays separate from g salt.
	assert.equal(normalizeName('unsalted butter'), 'butter');
	assert.equal(normalizeName('melted butter'), 'butter');
	assert.equal(normalizeName('all-purpose flour'), 'flour');
	assert.equal(normalizeName('kosher salt'), 'salt');
	assert.equal(normalizeName('flaky sea salt'), 'salt');
	assert.equal(convertCompatibleQuantity(100, 'g', 'tsp'), undefined);

	const pastry = recipe({
		id: 'pastry',
		servings: 4,
		ingredients: [
			coerceRecipeIngredient({ name: 'Unsalted butter', quantity: 1, unit: 'for greasing' })
				.ingredient,
			coerceRecipeIngredient({ name: 'All-purpose flour', quantity: 1, unit: 'for dusting' })
				.ingredient,
			coerceRecipeIngredient({ name: 'Kosher salt', quantity: 0, unit: 'to taste' }).ingredient,
			coerceRecipeIngredient({ name: 'Extra-virgin olive oil', quantity: 1, unit: 'for brushing' })
				.ingredient
		]
	});
	const volumeAndMassPantry = [
		pantry('butter', 100, 'g'),
		pantry('flour', 500, 'g'),
		pantry('salt', 2, 'tsp'),
		pantry('olive oil', 4, 'tbsp')
	];
	assert.deepEqual(buildShoppingList([pastry], volumeAndMassPantry), []);

	// Seasonings estimated in tsp remain isolated from mass (g) salt lots.
	const massSaltOnly = buildShoppingList(
		[recipe({ ingredients: [{ name: 'kosher salt', quantity: 0.25, unit: 'tsp' }] })],
		[pantry('salt', 200, 'g')]
	);
	assert.equal(massSaltOnly.length, 1);
	assert.equal(massSaltOnly[0].unit, 'tsp');
	assert.equal(massSaltOnly[0].quantity, 0.25);

	// Pantry deduction scales coerced qualifier quantities, prioritizes soonest non-expired lots across aliases,
	// skips expired or incompatible lots, and leaves stock untouched when deductPantry is false.
	const deductionPantry: Ingredient[] = [
		{
			id: 'butter-expired',
			name: 'butter',
			quantity: 50,
			unit: 'g',
			category: 'Dairy',
			expires: '2026-11-20'
		},
		{
			id: 'butter-soon',
			name: 'butter',
			quantity: 3,
			unit: 'g',
			category: 'Dairy',
			expires: '2026-11-29'
		},
		{
			id: 'butter-fresh',
			name: 'butter',
			quantity: 20,
			unit: 'g',
			category: 'Dairy',
			expires: '2026-12-10'
		},
		{ id: 'butter-volume', name: 'butter', quantity: 4, unit: 'tbsp', category: 'Dairy' },
		{ id: 'flour-mass', name: 'flour', quantity: 100, unit: 'g', category: 'Pantry' },
		{ id: 'salt-mass', name: 'salt', quantity: 200, unit: 'g', category: 'Spices' },
		{ id: 'salt-volume', name: 'salt', quantity: 1, unit: 'tsp', category: 'Spices' },
		{ id: 'oil-volume', name: 'olive oil', quantity: 0.5, unit: 'cup', category: 'Pantry' }
	];
	const cookNow = new Date('2026-11-28T18:00:00Z');
	const cookBase = {
		...createNewUserState(),
		pantry: deductionPantry,
		recipes: [pastry],
		meals: [
			{
				id: 'm-optout',
				date: '2026-11-28',
				slot: 'Lunch' as const,
				recipeId: 'pastry',
				servings: 2
			},
			{
				id: 'm-deduct',
				date: '2026-11-28',
				slot: 'Dinner' as const,
				recipeId: 'pastry',
				servings: 2
			}
		]
	};

	const afterOptOut = completeMeal(
		cookBase,
		'm-optout',
		{ deductPantry: false, leftoverServings: 0 },
		cookNow
	);
	assert.deepEqual(afterOptOut.pantry, deductionPantry);

	// 2 of 4 servings => 5 g butter, 5 g flour, 0.125 tsp salt, 0.5 tbsp (0.03125 cup) olive oil.
	const afterDeduct = completeMeal(
		afterOptOut,
		'm-deduct',
		{ deductPantry: true, leftoverServings: 0 },
		cookNow
	);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'butter-expired')?.quantity, 50);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'butter-soon')?.quantity, 0);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'butter-fresh')?.quantity, 18);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'butter-volume')?.quantity, 4);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'flour-mass')?.quantity, 95);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'salt-mass')?.quantity, 200);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'salt-volume')?.quantity, 0.875);
	assert.equal(afterDeduct.pantry.find((i) => i.id === 'oil-volume')?.quantity, 0.46875);
});

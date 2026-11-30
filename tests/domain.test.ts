import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, createNewUserState, seedRecipes } from '../src/lib/data.ts';
import {
	cuisineMatchWeight,
	evaluateRecipeConflicts,
	formatSavedPreferencesSummary,
	hasActiveDietaryRestrictions,
	rankPantryRecipes,
	rankRecipes
} from '../src/lib/discovery.ts';
import {
	buildShoppingList,
	formatRecipeQuantity,
	normalizeName,
	parseCalendarDate,
	parseIngredientLine,
	parseIngredientLines,
	preferenceSummary,
	resolveShoppingQuantity,
	unitInfo
} from '../src/lib/domain.ts';
import {
	clearSampleData,
	completeMeal,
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

	const ranked = rankRecipes(initial.recipes, initial.pantry, veganNoSoySesame);
	assert.equal(ranked[0].id, 'coconut-red-lentil-dal');

	const dalAdvisory = evaluateRecipeConflicts(
		initial.recipes.find((r) => r.id === 'coconut-red-lentil-dal')!,
		veganNoSoySesame
	);
	assert.equal(dalAdvisory.hasConflict, false);

	const tofuAdvisory = evaluateRecipeConflicts(
		initial.recipes.find((r) => r.id === 'maple-chili-tofu')!,
		veganNoSoySesame
	);
	assert.equal(tofuAdvisory.hasConflict, true);
	assert.deepEqual(tofuAdvisory.matchedAllergens, ['soy', 'sesame']);
	assert.ok(tofuAdvisory.matchedIngredients.includes('extra-firm tofu'));
	assert.ok(tofuAdvisory.matchedIngredients.includes('low-sodium soy sauce'));
	assert.ok(tofuAdvisory.matchedIngredients.includes('sesame oil'));
	assert.doesNotMatch(tofuAdvisory.advisoryNote, /\bsafe\b/i);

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

	const ranked = rankRecipes(initial.recipes, initial.pantry, pescatarianPrefs);
	const topTwo = ranked.slice(0, 2).map((item) => item.id);
	assert.ok(topTwo.includes('sesame-salmon-bowls'));
	assert.ok(topTwo.includes('tomato-butter-beans'));

	const chickenIndex = ranked.findIndex((item) => item.id === 'lemon-herb-chicken');
	const shawarmaIndex = ranked.findIndex((item) => item.id === 'chicken-shawarma-wraps');
	assert.ok(chickenIndex >= 6);
	assert.ok(shawarmaIndex >= 6);

	const chickenAdvisory = evaluateRecipeConflicts(
		initial.recipes.find((r) => r.id === 'lemon-herb-chicken')!,
		pescatarianPrefs
	);
	assert.equal(chickenAdvisory.hasConflict, true);
	assert.deepEqual(chickenAdvisory.matchedAllergens, ['chicken']);
	assert.equal(chickenAdvisory.dietConflict, 'Not pescatarian');
});

test('culinary compound ingredient names avoid false-positive allergen and diet warnings', () => {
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
			{ name: 'buckwheat groats', quantity: 1, unit: 'cup' },
			{ name: 'nutmeg', quantity: 0.25, unit: 'tsp' }
		]
	});

	const advisory = evaluateRecipeConflicts(trickRecipe, {
		diet: 'vegan',
		allergies: 'dairy, butter, milk, eggs, chicken, wheat, gluten, tree nuts'
	});
	assert.equal(advisory.hasConflict, false);
	assert.deepEqual(advisory.matchedIngredients, []);

	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: '' }), false);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'Vegan', allergies: '' }), true);
	assert.equal(hasActiveDietaryRestrictions({ diet: 'none', allergies: 'soy' }), true);
	assert.equal(
		formatSavedPreferencesSummary({
			...initial.preferences,
			maxTime: 30,
			complexity: 'Adventurous',
			cuisines: ['Japanese', 'Italian'],
			diet: 'Pescatarian',
			allergies: 'chicken, peanuts'
		}),
		'30 minutes · Adventurous · Japanese, Italian · Pescatarian · Avoids: chicken, peanuts'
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

	const rankedPescatarian = rankRecipes(legacyRecipes, [], {
		...initial.preferences,
		diet: 'pescatarian',
		cuisines: ['Japanese', 'Italian'],
		allergies: 'chicken'
	});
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

	// 21 CFR 101.4(d) compound label fixture + standalone and nondairy-qualified caseinate variants.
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

		const milkAdvisory = evaluateRecipeConflicts(dish, { diet: 'none', allergies: 'milk' });
		assert.equal(milkAdvisory.hasConflict, true, `expected milk allergy to flag "${dairyItem}"`);
		assert.deepEqual(milkAdvisory.matchedAllergens, ['milk']);
		assert.deepEqual(milkAdvisory.matchedIngredients, [dairyItem]);
		assert.deepEqual(milkAdvisory.badges, ['Advisory: milk']);
		assert.equal(milkAdvisory.ingredientSummary, `Matches: ${dairyItem}`);
		assert.deepEqual(milkAdvisory.ingredientConflicts, [
			{ index: 0, name: dairyItem, reasons: ['milk'] }
		]);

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

	// Plain non-dairy creamer and explicitly caseinate-free non-dairy creamer remain conflict-free.
	for (const safeCreamer of ['non-dairy creamer', 'caseinate-free non-dairy creamer']) {
		const safeDish = recipe({
			id: `safe-${safeCreamer}`,
			ingredients: [{ name: safeCreamer, quantity: 2, unit: 'tbsp' }]
		});
		const safeAdvisory = evaluateRecipeConflicts(safeDish, {
			diet: 'dairy-free',
			allergies: 'milk'
		});
		assert.equal(safeAdvisory.hasConflict, false, `expected "${safeCreamer}" to stay safe`);
		assert.deepEqual(safeAdvisory.badges, []);
	}

	// Ranking demotes a 5-star stocked recipe containing non-dairy creamer (sodium caseinate)
	// below compliant recipes in both rankRecipes and rankPantryRecipes.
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

	const ranked = rankRecipes([caseinateLatte, safeOatLatte, dal], [], milkPrefs);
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

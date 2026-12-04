import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { z } from 'zod';
import { createInitialState } from '../src/lib/data.ts';
import {
	applyButlerCommands,
	ButlerCommandSchema,
	ButlerResponseSchema
} from '../src/lib/butler.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('butler proposals apply atomically and validate references', () => {
	const current = createInitialState();
	const original = structuredClone(current);
	assert.throws(() =>
		applyButlerCommands(current, [
			{ type: 'preferences.update', preferences: { diet: 'vegetarian' } },
			{
				type: 'meal.upsert',
				meal: {
					id: 'missing',
					date: '2026-10-23',
					slot: 'Dinner',
					recipeId: 'missing',
					servings: 2
				}
			}
		])
	);
	assert.deepEqual(current, original);
});
test('butler can create recipes, schedule meals, generate shopping and consume pantry', () => {
	const current = createInitialState();
	current.recipes = [];
	current.meals = [];
	current.shopping = [];
	current.pantry = [];
	const nutrition = {
		calories: 10,
		fat: 0,
		saturatedFat: 0,
		sodium: 0,
		carbs: 0,
		fiber: 0,
		sugar: 0,
		protein: 0
	};
	const result = applyButlerCommands(
		current,
		[
			{
				type: 'recipe.upsert',
				recipe: {
					id: 'soup',
					title: 'Soup',
					description: 'Warm',
					image: '',
					time: 10,
					servings: 2,
					difficulty: 'Easy',
					cuisine: 'British',
					tags: [],
					ingredients: [{ name: 'carrot', quantity: 4, unit: 'each' }],
					steps: ['Cook'],
					nutrition
				}
			},
			{
				type: 'pantry.upsert',
				item: { id: 'carrots', name: 'carrot', quantity: 2, unit: 'each', category: 'Produce' }
			},
			{
				type: 'meal.upsert',
				meal: { id: 'dinner', date: '2026-10-23', slot: 'Dinner', recipeId: 'soup', servings: 2 }
			},
			{ type: 'shopping.generate' },
			{ type: 'recipe.open', id: 'soup' },
			{ type: 'meal.complete', id: 'dinner', deductPantry: true, leftoverServings: 1 }
		],
		new Date('2026-10-23T12:00:00Z')
	);
	assert.equal(result.state.shopping.length, 0);
	assert.equal(result.state.pantry[0].quantity, 0);
	assert.equal(result.state.meals[0].leftoverServings, 1);
	assert.equal(result.effects[0].type, 'recipe.open');
	assert.equal(current.recipes.length, 0);
});
test('recipe deletion cleans meal references and ratings', () => {
	const current = createInitialState();
	const id = current.recipes[0].id;
	current.meals = [{ id: 'meal', recipeId: id, date: '2026-10-23', slot: 'Dinner', servings: 2 }];
	current.preferences.ratings = { [id]: 5 };
	const result = applyButlerCommands(current, [{ type: 'recipe.delete', id }]);
	assert.equal(result.state.meals.length, 0);
	assert.equal(result.state.preferences.ratings?.[id], undefined);
});
test('unsupported actions, unsafe images, invalid calendar dates and preference keys fail', () => {
	const current = createInitialState();
	assert.throws(() => applyButlerCommands(current, [{ type: 'ui', action: 'execute' }]));
	assert.throws(() =>
		applyButlerCommands(current, [
			{ type: 'preferences.update', preferences: { __unknown: 'value' } }
		])
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{
				type: 'meal.upsert',
				meal: {
					id: 'bad',
					date: '2026-02-31',
					slot: 'Dinner',
					recipeId: current.recipes[0].id,
					servings: 1
				}
			}
		])
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{
				type: 'pantry.upsert',
				item: {
					id: 'bad-expiry',
					name: 'milk',
					quantity: 1,
					unit: 'l',
					category: 'Dairy',
					expires: '2026-02-30'
				}
			}
		])
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{
				type: 'pantry.upsert',
				item: {
					id: 'text-expiry',
					name: 'milk',
					quantity: 1,
					unit: 'l',
					category: 'Dairy',
					expires: 'tomorrow'
				}
			}
		])
	);
	const validPantry = applyButlerCommands(current, [
		{
			type: 'pantry.upsert',
			item: {
				id: 'blank-expiry',
				name: 'oats',
				quantity: 1,
				unit: 'kg',
				category: 'Pantry',
				expires: ''
			}
		},
		{
			type: 'pantry.upsert',
			item: {
				id: 'dated-expiry',
				name: 'milk',
				quantity: 1,
				unit: 'l',
				category: 'Dairy',
				expires: '2026-11-19'
			}
		}
	]);
	assert.equal(validPantry.state.pantry.find((item) => item.id === 'blank-expiry')?.expires, '');
	assert.equal(
		validPantry.state.pantry.find((item) => item.id === 'dated-expiry')?.expires,
		'2026-11-19'
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{ type: 'recipe.upsert', recipe: { ...current.recipes[0], image: 'javascript:alert(1)' } }
		])
	);
	assert.doesNotThrow(() => z.toJSONSchema(ButlerResponseSchema));
});

test('ButlerResponseSchema produces expected JSON Schema and rejects non-finite numbers and invalid datetimes', () => {
	const schema = z.toJSONSchema(ButlerResponseSchema) as Record<string, any>;
	assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
	assert.equal(schema.type, 'object');
	assert.deepEqual(schema.required, ['reply', 'commands']);
	assert.equal(schema.additionalProperties, false);
	assert.deepEqual(schema.properties.reply, {
		type: 'string',
		minLength: 1,
		maxLength: 12000
	});
	assert.equal(schema.properties.commands.type, 'array');
	assert.equal(schema.properties.commands.maxItems, 50);

	const variants = schema.properties.commands.items.oneOf as Array<Record<string, any>>;
	assert.equal(variants.length, 14);

	const recipeUpsert = variants.find((item) => item.properties.type.const === 'recipe.upsert')!;
	assert.deepEqual(recipeUpsert.properties.recipe.properties.servings, {
		type: 'integer',
		minimum: 1,
		maximum: 24
	});
	assert.deepEqual(recipeUpsert.properties.recipe.properties.nutrition.properties.calories, {
		type: 'number',
		minimum: 0,
		maximum: 1000000
	});

	const mealUpsert = variants.find((item) => item.properties.type.const === 'meal.upsert')!;
	assert.deepEqual(mealUpsert.properties.meal.properties.servings, {
		type: 'integer',
		minimum: 1,
		maximum: 24
	});
	assert.deepEqual(mealUpsert.properties.meal.properties.leftoverServings, {
		type: 'number',
		minimum: 0,
		maximum: 10000,
		description:
			'Remaining leftover servings on an already-cooked meal (clamped between 0 and servings); ignored on uncompleted meals.'
	});
	const completedAtSchema = mealUpsert.properties.meal.properties.completedAt;
	assert.equal(completedAtSchema.type, 'string');
	assert.equal(completedAtSchema.maxLength, 50);
	assert.equal(completedAtSchema.format, 'date-time');
	assert.equal(new RegExp(completedAtSchema.pattern).test('2026-10-22T12:00:00Z'), true);
	assert.equal(new RegExp(completedAtSchema.pattern).test('2026-10-22 12:00:00'), false);

	const preferencesUpdate = variants.find(
		(item) => item.properties.type.const === 'preferences.update'
	)!;
	assert.deepEqual(preferencesUpdate.properties.preferences.properties.maxTime, {
		type: 'number',
		minimum: 0,
		maximum: 100000
	});
	assert.equal(preferencesUpdate.properties.preferences.additionalProperties, false);

	assert.equal(
		ButlerResponseSchema.safeParse({
			reply: 'Planned dinner.',
			commands: [
				{
					type: 'meal.upsert',
					meal: {
						id: 'dinner',
						date: '2026-10-23',
						slot: 'Dinner',
						recipeId: 'soup',
						servings: 2,
						completedAt: '2026-10-23T18:30:00.000Z'
					}
				}
			]
		}).success,
		true
	);
	assert.equal(
		ButlerResponseSchema.safeParse({
			reply: 'Bad timestamp.',
			commands: [
				{
					type: 'meal.upsert',
					meal: {
						id: 'dinner',
						date: '2026-10-23',
						slot: 'Dinner',
						recipeId: 'soup',
						servings: 2,
						completedAt: '2026-10-23 18:30:00'
					}
				}
			]
		}).success,
		false
	);
	for (const badValue of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		assert.equal(
			ButlerResponseSchema.safeParse({
				reply: 'Non-finite pantry quantity.',
				commands: [
					{
						type: 'pantry.upsert',
						item: {
							id: 'salt',
							name: 'Salt',
							quantity: badValue,
							unit: 'tsp',
							category: 'Spices'
						}
					}
				]
			}).success,
			false
		);
	}

	const configPath = path.join(repoRoot, 'tsconfig.json');
	const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
	const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
	const checkOptions: ts.CompilerOptions = { ...parsedConfig.options, types: [] };
	const schemaFiles = [
		path.join(repoRoot, 'src/lib/state-schema.ts'),
		path.join(repoRoot, 'src/lib/butler.ts')
	];
	const languageService = ts.createLanguageService({
		getScriptFileNames: () => schemaFiles,
		getScriptVersion: () => '1',
		getScriptSnapshot: (fileName) => {
			const text = ts.sys.readFile(fileName);
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
		},
		getCurrentDirectory: () => repoRoot,
		getCompilationSettings: () => checkOptions,
		getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
		fileExists: ts.sys.fileExists,
		readFile: ts.sys.readFile,
		readDirectory: ts.sys.readDirectory,
		directoryExists: ts.sys.directoryExists,
		getDirectories: ts.sys.getDirectories
	});
	try {
		for (const filePath of schemaFiles) {
			const deprecationDiagnostics = languageService
				.getSuggestionDiagnostics(filePath)
				.filter((diag) => diag.code === 6385 || diag.code === 6387);
			assert.deepEqual(deprecationDiagnostics, []);
		}
	} finally {
		languageService.dispose();
	}
});

test('weekly shopping ignores cooked meals and expired pantry and shares the UI scope', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.ingredients = [{ name: 'carrot', quantity: 4, unit: 'each' }];
	current.pantry = [
		{
			id: 'expired',
			name: 'carrot',
			quantity: 99,
			unit: 'each',
			category: 'Produce',
			expires: '2026-10-01'
		}
	];
	current.shopping = [];
	current.meals = [
		{
			id: 'needed',
			recipeId: recipe.id,
			date: '2026-10-23',
			slot: 'Dinner',
			servings: recipe.servings
		},
		{
			id: 'cooked',
			recipeId: recipe.id,
			date: '2026-10-22',
			slot: 'Dinner',
			servings: recipe.servings,
			completedAt: '2026-10-22T12:00:00Z'
		},
		{
			id: 'future',
			recipeId: recipe.id,
			date: '2026-11-20',
			slot: 'Dinner',
			servings: recipe.servings
		}
	];
	const result = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		new Date('2026-10-23T12:00:00Z')
	);
	assert.equal(result.state.shopping[0].quantity, 4);
	assert.equal(result.state.shopping[0].sourceKey, 'week:2026-10-19');
	assert.deepEqual(
		applyButlerCommands(
			result.state,
			[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
			new Date('2026-10-23T12:00:00Z')
		).state.shopping,
		result.state.shopping
	);
});

test('weekly shopping enforces a today floor for overdue uncompleted meals in the week', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.ingredients = [{ name: 'carrot', quantity: 4, unit: 'each' }];
	current.pantry = [
		{
			id: 'expired-yesterday',
			name: 'carrot',
			quantity: 99,
			unit: 'each',
			category: 'Produce',
			expires: '2026-10-22'
		},
		{
			id: 'expires-today',
			name: 'carrot',
			quantity: 2,
			unit: 'each',
			category: 'Produce',
			expires: '2026-10-23'
		}
	];
	current.shopping = [];
	current.meals = [
		{
			id: 'overdue',
			recipeId: recipe.id,
			date: '2026-10-20',
			slot: 'Dinner',
			servings: recipe.servings
		},
		{
			id: 'today',
			recipeId: recipe.id,
			date: '2026-10-23',
			slot: 'Dinner',
			servings: recipe.servings
		}
	];
	const result = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		new Date('2026-10-23T12:00:00Z')
	);
	assert.equal(result.state.shopping[0].quantity, 6);
});
test('recipe edits preserve nutrition staleness and synchronize ratings', () => {
	const current = createInitialState();
	const recipe = structuredClone(current.recipes[0]);
	recipe.servings += 1;
	recipe.rating = 4;
	recipe.nutritionStale = false;
	const result = applyButlerCommands(current, [{ type: 'recipe.upsert', recipe }]);
	assert.equal(result.state.recipes.find((item) => item.id === recipe.id)?.nutritionStale, true);
	assert.equal(result.state.preferences.ratings?.[recipe.id], 4);
});
test('storage overflow and fractional serving proposals fail atomically', () => {
	const current = createInitialState();
	current.pantry = Array.from({ length: 1000 }, (_, index) => ({
		id: String(index),
		name: 'carrot',
		quantity: 1,
		unit: 'each',
		category: 'Produce'
	}));
	assert.throws(
		() =>
			applyButlerCommands(current, [
				{
					type: 'pantry.upsert',
					item: { id: 'overflow', name: 'onion', quantity: 1, unit: 'each', category: 'Produce' }
				}
			]),
		/storage limit/
	);
	assert.equal(current.pantry.length, 1000);
	assert.throws(() =>
		applyButlerCommands(current, [
			{
				type: 'meal.upsert',
				meal: {
					id: 'fraction',
					date: '2026-10-23',
					slot: 'Dinner',
					recipeId: current.recipes[0].id,
					servings: 0.5
				}
			}
		])
	);
});

test('recipe deletion refreshes generated shopping while retaining manual items', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.ingredients = [{ name: 'carrot', quantity: 4, unit: 'each' }];
	current.pantry = [];
	current.meals = [
		{
			id: 'meal',
			recipeId: recipe.id,
			date: '2026-10-23',
			slot: 'Dinner',
			servings: recipe.servings
		}
	];
	current.shopping = [
		{ id: 'manual', name: 'tea', quantity: 1, unit: 'box', checked: false },
		{
			id: 'recipe-generated',
			name: 'carrot',
			quantity: 4,
			unit: 'each',
			checked: false,
			sourceKey: `recipe:${recipe.id}`
		}
	];
	const now = new Date('2026-10-23T12:00:00Z');
	const generated = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.equal(generated.shopping.length, 3);
	const result = applyButlerCommands(generated, [{ type: 'recipe.delete', id: recipe.id }], now);
	assert.deepEqual(result.state.shopping, [
		{ id: 'manual', name: 'tea', quantity: 1, unit: 'box', checked: false }
	]);
});

test('standalone meal.upsert populates shopping for empty weeks and updates both weeks when moving a meal', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [
		{ name: 'carrot', quantity: 4, unit: 'each' },
		{ name: 'garlic', quantity: 2, unit: 'cloves' }
	];
	current.pantry = [
		{ id: 'carrots', name: 'carrot', quantity: 1, unit: 'each', category: 'Produce' }
	];
	current.meals = [];
	current.shopping = [{ id: 'manual', name: 'coffee', quantity: 1, unit: 'bag', checked: false }];
	const now = new Date('2026-10-22T12:00:00Z');

	const scheduled = applyButlerCommands(
		current,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'friday-dinner',
					date: '2026-10-23',
					slot: 'Dinner',
					recipeId: recipe.id,
					servings: 2
				}
			}
		],
		now
	).state;
	const firstWeek = scheduled.shopping.filter((item) => item.sourceKey === 'week:2026-10-19');
	assert.deepEqual(
		firstWeek.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[
			{ name: 'carrot', quantity: 3, unit: 'each' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		]
	);

	// Mark 1 carrot purchased in week:2026-10-19, then move the meal to next week (2026-10-26).
	scheduled.shopping = scheduled.shopping.map((item) =>
		item.sourceKey === 'week:2026-10-19' && item.name === 'carrot'
			? { ...item, quantity: 1, checked: true }
			: item
	);
	const moved = applyButlerCommands(
		scheduled,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'friday-dinner',
					date: '2026-10-28',
					slot: 'Dinner',
					recipeId: recipe.id,
					servings: 4
				}
			}
		],
		now
	).state;

	assert.deepEqual(
		moved.shopping
			.filter((item) => item.sourceKey === 'week:2026-10-19')
			.map(({ name, checked, quantity }) => ({ name, checked, quantity })),
		[{ name: 'carrot', checked: true, quantity: 1 }]
	);
	assert.deepEqual(
		moved.shopping
			.filter((item) => item.sourceKey === 'week:2026-10-26')
			.map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[
			{ name: 'carrot', quantity: 7, unit: 'each' },
			{ name: 'garlic', quantity: 4, unit: 'clove' }
		]
	);
	assert.ok(moved.shopping.some((item) => item.id === 'manual'));
});

test('recipe.upsert refreshes scheduled week and existing recipe scopes, and recipe.open supports unsaved edit mode', () => {
	const current = createInitialState();
	const target = structuredClone(current.recipes[0]);
	target.saved = false;
	target.servings = 2;
	target.ingredients = [{ name: 'tomato', quantity: 2, unit: 'each' }];
	current.recipes = [target];
	current.pantry = [];
	current.meals = [
		{ id: 'tue', date: '2026-10-20', slot: 'Dinner', recipeId: target.id, servings: 4 }
	];
	current.shopping = [
		{
			id: 'recipe-tomato',
			name: 'tomato',
			quantity: 2,
			unit: 'each',
			checked: false,
			sourceKey: `recipe:${target.id}`
		}
	];
	const now = new Date('2026-10-20T12:00:00Z');

	const result = applyButlerCommands(
		current,
		[
			{
				type: 'recipe.upsert',
				recipe: {
					...target,
					ingredients: [{ name: 'tomato', quantity: 3, unit: 'each' }]
				}
			},
			{ type: 'recipe.open', id: target.id, mode: 'edit' }
		],
		now
	);

	assert.equal(
		result.state.shopping.find((item) => item.sourceKey === 'week:2026-10-19')?.quantity,
		6
	);
	assert.equal(
		result.state.shopping.find((item) => item.sourceKey === `recipe:${target.id}`)?.quantity,
		3
	);
	assert.deepEqual(result.effects, [{ type: 'recipe.open', id: target.id, mode: 'edit' }]);
});

test('meal.complete deducts pantry when enabled and retains later weekly deficits', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'spinach', quantity: 2, unit: 'cup' }];
	current.pantry = [
		{ id: 'spinach', name: 'spinach', quantity: 2, unit: 'cup', category: 'Produce' }
	];
	current.meals = [
		{
			id: 'thursday',
			recipeId: recipe.id,
			date: '2026-10-22',
			slot: 'Dinner',
			servings: 2
		},
		{
			id: 'saturday',
			recipeId: recipe.id,
			date: '2026-10-24',
			slot: 'Dinner',
			servings: 2
		}
	];
	const now = new Date('2026-10-22T18:00:00Z');
	const withShopping = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.equal(withShopping.shopping.length, 1);
	assert.equal(withShopping.shopping[0].quantity, 2);

	// deductPantry: true deducts Thursday's 2 cup spinach so Saturday's 2 cup deficit remains
	const afterThursday = applyButlerCommands(
		withShopping,
		[{ type: 'meal.complete', id: 'thursday', deductPantry: true }],
		now
	).state;
	assert.equal(afterThursday.pantry[0].quantity, 0);
	assert.equal(afterThursday.shopping.length, 1);
	assert.equal(afterThursday.shopping[0].checked, false);
	assert.equal(afterThursday.shopping[0].quantity, 2);

	// Explicit deductPantry: false opts out of pantry deduction and preserves checked rows
	const optedOut = applyButlerCommands(
		withShopping,
		[{ type: 'meal.complete', id: 'thursday', deductPantry: false }],
		now
	).state;
	assert.equal(optedOut.pantry[0].quantity, 2);
	assert.equal(optedOut.shopping.length, 0);

	const withCheckedPurchase = structuredClone(withShopping);
	withCheckedPurchase.shopping = [
		{
			...withCheckedPurchase.shopping[0],
			id: 'checked-spinach',
			checked: true,
			quantity: 2
		}
	];
	const optedOutWithChecked = applyButlerCommands(
		withCheckedPurchase,
		[{ type: 'meal.complete', id: 'thursday', deductPantry: false }],
		now
	).state;
	assert.equal(optedOutWithChecked.pantry[0].quantity, 2);
	assert.deepEqual(optedOutWithChecked.shopping, withCheckedPurchase.shopping);
});

test('pantry.upsert retires matching checked rows once per scope and refreshes active and touched weeks regardless of order', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'chicken', quantity: 12, unit: 'oz' }];
	current.pantry = [];
	current.meals = [
		{
			id: 'tuesday',
			recipeId: recipe.id,
			date: '2026-10-20',
			slot: 'Dinner',
			servings: 2
		},
		{
			id: 'saturday',
			recipeId: recipe.id,
			date: '2026-10-24',
			slot: 'Dinner',
			servings: 2
		}
	];
	current.shopping = [
		{
			id: 'week-checked',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'week-unchecked',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: false,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'recipe-checked',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: `recipe:${recipe.id}`
		}
	];
	const now = new Date('2026-10-20T12:00:00Z');
	const pantryCmd = {
		type: 'pantry.upsert' as const,
		item: { id: 'chicken', name: 'chicken', quantity: 12, unit: 'oz', category: 'Meat' }
	};
	const result = applyButlerCommands(current, [pantryCmd], now).state;
	assert.equal(result.pantry[0].quantity, 12);
	assert.equal(result.shopping.length, 1);
	assert.equal(result.shopping[0].sourceKey, 'week:2026-10-19');
	assert.equal(result.shopping[0].checked, false);
	assert.equal(result.shopping[0].quantity, 12);

	// Also order-independent when paired with meal.upsert in another week
	const nextWeekMealCmd = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'monday-next',
			recipeId: recipe.id,
			date: '2026-10-26',
			slot: 'Dinner' as const,
			servings: 2
		}
	};
	const pantryThenMeal = applyButlerCommands(current, [pantryCmd, nextWeekMealCmd], now).state;
	const mealThenPantry = applyButlerCommands(current, [nextWeekMealCmd, pantryCmd], now).state;
	assert.deepEqual(pantryThenMeal.shopping, mealThenPantry.shopping);
});

test('ButlerResponseSchema JSON schema requires deductPantry on meal.complete and describes completion fields', () => {
	const schema = z.toJSONSchema(ButlerResponseSchema) as Record<string, any>;
	const variants: Record<string, any>[] =
		schema.properties?.commands?.items?.oneOf ?? schema.properties?.commands?.items?.anyOf ?? [];
	const completeVariant = variants.find(
		(variant) => variant.properties?.type?.const === 'meal.complete'
	);
	assert.ok(completeVariant);
	assert.ok(completeVariant.required?.includes('deductPantry'));
	assert.match(String(completeVariant.properties?.deductPantry?.description ?? ''), /pantry/i);
	assert.match(
		String(completeVariant.properties?.leftoverServings?.description ?? ''),
		/leftover/i
	);

	const upsertVariant = variants.find(
		(variant) => variant.properties?.type?.const === 'meal.upsert'
	);
	assert.ok(upsertVariant);
	assert.match(
		String(upsertVariant.properties?.meal?.properties?.completedAt?.description ?? ''),
		/meal\.complete/
	);
	assert.match(
		String(upsertVariant.properties?.meal?.properties?.leftoverServings?.description ?? ''),
		/leftover/i
	);

	const current = createInitialState();
	assert.throws(() =>
		applyButlerCommands(current, [{ type: 'meal.complete', id: current.meals[0].id }])
	);
});

test('meal.upsert strips completedAt and leftoverServings on uncompleted meals and clamps cooked leftover updates', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	const plannedId = current.meals[0].id;
	const strippedExisting = applyButlerCommands(current, [
		{
			type: 'meal.upsert',
			meal: {
				...current.meals[0],
				completedAt: '2026-10-23T19:00:00.000Z',
				leftoverServings: 2
			}
		}
	]).state;
	const updatedPlanned = strippedExisting.meals.find((meal) => meal.id === plannedId)!;
	assert.equal(updatedPlanned.completedAt, undefined);
	assert.equal(updatedPlanned.leftoverServings, undefined);

	const strippedNew = applyButlerCommands(current, [
		{
			type: 'meal.upsert',
			meal: {
				id: 'sneaky-complete',
				date: '2026-10-25',
				slot: 'Lunch',
				recipeId: recipe.id,
				servings: 3,
				completedAt: '2026-10-25T13:00:00.000Z',
				leftoverServings: 1
			}
		}
	]).state;
	const createdMeal = strippedNew.meals.find((meal) => meal.id === 'sneaky-complete')!;
	assert.equal(createdMeal.completedAt, undefined);
	assert.equal(createdMeal.leftoverServings, undefined);

	const completedAt = '2026-10-22T18:30:00.000Z';
	const cookedState = applyButlerCommands(
		current,
		[{ type: 'meal.complete', id: plannedId, deductPantry: false, leftoverServings: 2 }],
		new Date(completedAt)
	).state;

	// Omitted leftoverServings keeps existing count and preserves original completedAt
	const omittedLeftovers = applyButlerCommands(cookedState, [
		{
			type: 'meal.upsert',
			meal: {
				id: plannedId,
				date: '2026-10-24',
				slot: 'Dinner',
				recipeId: recipe.id,
				servings: 3,
				completedAt: '2026-10-24T20:00:00.000Z'
			}
		}
	]).state;
	const preservedMeal = omittedLeftovers.meals.find((meal) => meal.id === plannedId)!;
	assert.equal(preservedMeal.completedAt, completedAt);
	assert.equal(preservedMeal.leftoverServings, 2);

	// Explicit partial consumption updates leftovers
	const decremented = applyButlerCommands(omittedLeftovers, [
		{
			type: 'meal.upsert',
			meal: {
				...preservedMeal,
				leftoverServings: 1
			}
		}
	]).state;
	assert.equal(decremented.meals.find((meal) => meal.id === plannedId)?.leftoverServings, 1);

	// Explicit update above servings is clamped within servings
	const clamped = applyButlerCommands(decremented, [
		{
			type: 'meal.upsert',
			meal: {
				...preservedMeal,
				servings: 3,
				leftoverServings: 9
			}
		}
	]).state;
	assert.equal(clamped.meals.find((meal) => meal.id === plannedId)?.leftoverServings, 3);
	assert.equal(clamped.meals.find((meal) => meal.id === plannedId)?.completedAt, completedAt);
});

test('applyButlerCommands rejects duplicate pantry reductions alongside meal.complete with deductPantry true', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	current.pantry = [
		{ id: 'garlic', name: 'garlic', quantity: 8, unit: 'cloves', category: 'Produce' },
		{ id: 'oil', name: 'olive oil', quantity: 1, unit: 'cup', category: 'Oils' },
		{ id: 'coffee', name: 'coffee beans', quantity: 200, unit: 'g', category: 'Pantry' }
	];
	current.meals = [
		{ id: 'tonight', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];

	// Reducing an existing recipe ingredient before meal.complete(deductPantry: true) fails
	assert.throws(
		() =>
			applyButlerCommands(current, [
				{
					type: 'pantry.upsert',
					item: { id: 'garlic', name: 'garlic', quantity: 5, unit: 'cloves', category: 'Produce' }
				},
				{ type: 'meal.complete', id: 'tonight', deductPantry: true }
			]),
		/already deducts recipe ingredients/
	);

	// Reducing via compatible unit conversion (1 cup -> 14 tbsp) fails
	assert.throws(
		() =>
			applyButlerCommands(current, [
				{
					type: 'pantry.upsert',
					item: {
						id: 'oil',
						name: 'extra virgin olive oil',
						quantity: 14,
						unit: 'tbsp',
						category: 'Oils'
					}
				},
				{ type: 'meal.complete', id: 'tonight', deductPantry: true }
			]),
		/already deducts recipe ingredients/
	);

	// Reducing or overwriting after meal.complete(deductPantry: true) also fails
	assert.throws(
		() =>
			applyButlerCommands(current, [
				{ type: 'meal.complete', id: 'tonight', deductPantry: true },
				{
					type: 'pantry.upsert',
					item: { id: 'garlic', name: 'garlic', quantity: 5, unit: 'cloves', category: 'Produce' }
				}
			]),
		/already deducts recipe ingredients/
	);

	// Deleting an existing recipe ingredient alongside meal.complete(deductPantry: true) fails
	assert.throws(
		() =>
			applyButlerCommands(current, [
				{ type: 'pantry.delete', id: 'garlic' },
				{ type: 'meal.complete', id: 'tonight', deductPantry: true }
			]),
		/already deducts recipe ingredients/
	);

	// Adding new stock, increasing existing stock, or reducing unrelated items still succeeds
	const allowed = applyButlerCommands(current, [
		{
			type: 'pantry.upsert',
			item: { id: 'garlic', name: 'garlic', quantity: 10, unit: 'cloves', category: 'Produce' }
		},
		{
			type: 'pantry.upsert',
			item: {
				id: 'new-potatoes',
				name: 'baby potatoes',
				quantity: 16,
				unit: 'oz',
				category: 'Produce'
			}
		},
		{
			type: 'pantry.upsert',
			item: { id: 'coffee', name: 'coffee beans', quantity: 150, unit: 'g', category: 'Pantry' }
		},
		{ type: 'meal.complete', id: 'tonight', deductPantry: true }
	]).state;
	assert.equal(allowed.pantry.find((item) => item.id === 'garlic')?.quantity, 7);
	assert.equal(allowed.pantry.find((item) => item.id === 'new-potatoes')?.quantity, 4);
	assert.equal(allowed.pantry.find((item) => item.id === 'coffee')?.quantity, 150);

	// Manual pantry reduction is permitted when deductPantry is false
	const manualOnly = applyButlerCommands(current, [
		{
			type: 'pantry.upsert',
			item: { id: 'garlic', name: 'garlic', quantity: 7, unit: 'cloves', category: 'Produce' }
		},
		{ type: 'meal.complete', id: 'tonight', deductPantry: false }
	]).state;
	assert.equal(manualOnly.pantry.find((item) => item.id === 'garlic')?.quantity, 7);
	assert.ok(manualOnly.meals[0].completedAt);
});

test('butler accepts manual provenance, preserves it across edits, and emits recipe-new ui effects', () => {
	const current = createInitialState();
	const manualRecipe = {
		...structuredClone(current.recipes[0]),
		id: 'handwritten-pie',
		title: 'Family Apple Pie',
		provenance: 'manual' as const,
		saved: true
	};
	const added = applyButlerCommands(current, [
		{ type: 'recipe.upsert', recipe: manualRecipe },
		{ type: 'ui', action: 'recipe-new' }
	]);
	assert.equal(
		added.state.recipes.find((item) => item.id === 'handwritten-pie')?.provenance,
		'manual'
	);
	assert.deepEqual(added.effects, [{ type: 'ui', action: 'recipe-new' }]);

	const editedWithoutProvenance = {
		...manualRecipe,
		servings: 6,
		provenance: undefined
	};
	const updated = applyButlerCommands(added.state, [
		{ type: 'recipe.upsert', recipe: editedWithoutProvenance },
		{
			type: 'recipe.upsert',
			recipe: {
				...editedWithoutProvenance,
				title: 'Spiced Family Apple Pie',
				provenance: 'ai-generated'
			}
		}
	]);
	const finalRecipe = updated.state.recipes.find((item) => item.id === 'handwritten-pie');
	assert.equal(finalRecipe?.provenance, 'manual');
	assert.equal(finalRecipe?.title, 'Spiced Family Apple Pie');
	assert.equal(finalRecipe?.nutritionStale, true);
});

test('recipe.delete retains checked recipe purchases and shopping.delete refreshes checked week scopes only', () => {
	const now = new Date('2026-10-23T12:00:00Z');
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.ingredients = [
		{ name: 'carrot', quantity: 4, unit: 'each' },
		{ name: 'onion', quantity: 2, unit: 'each' }
	];
	current.pantry = [];
	current.meals = [
		{
			id: 'meal',
			recipeId: recipe.id,
			date: '2026-10-23',
			slot: 'Dinner',
			servings: recipe.servings
		}
	];
	current.shopping = [
		{
			id: 'recipe-bought',
			name: 'olive oil',
			quantity: 1,
			unit: 'cup',
			checked: true,
			sourceKey: `recipe:${recipe.id}`
		},
		{
			id: 'recipe-needed',
			name: 'carrot',
			quantity: 4,
			unit: 'each',
			checked: false,
			sourceKey: `recipe:${recipe.id}`
		}
	];

	const afterRecipeDelete = applyButlerCommands(
		current,
		[{ type: 'recipe.delete', id: recipe.id }],
		now
	).state;
	assert.deepEqual(afterRecipeDelete.shopping, [
		{
			id: 'recipe-bought',
			name: 'olive oil',
			quantity: 1,
			unit: 'cup',
			checked: true,
			sourceKey: `recipe:${recipe.id}`
		}
	]);

	// Weekly shopping: generate week, dismiss unchecked onion, check carrot, then delete checked carrot
	const generated = applyButlerCommands(
		{ ...current, shopping: [] },
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const onion = generated.shopping.find((item) => item.name === 'onion')!;
	const afterDismissOnion = applyButlerCommands(
		generated,
		[{ type: 'shopping.delete', id: onion.id }],
		now
	).state;
	assert.equal(
		afterDismissOnion.shopping.some((item) => item.name === 'onion'),
		false
	);

	const carrot = afterDismissOnion.shopping.find((item) => item.name === 'carrot')!;
	const withCheckedCarrot = applyButlerCommands(
		afterDismissOnion,
		[{ type: 'shopping.upsert', item: { ...carrot, checked: true } }],
		now
	).state;
	const afterDeleteCheckedCarrot = applyButlerCommands(
		withCheckedCarrot,
		[{ type: 'shopping.delete', id: carrot.id }],
		now
	).state;
	const refreshedCarrot = afterDeleteCheckedCarrot.shopping.find((item) => item.name === 'carrot');
	assert.ok(refreshedCarrot);
	assert.equal(refreshedCarrot.checked, false);
	assert.equal(refreshedCarrot.quantity, 4);
	assert.equal(refreshedCarrot.sourceKey, 'week:2026-10-19');
});

test('pantry.upsert and pantry.delete refresh touched and existing shopping scopes regardless of command order', () => {
	const now = new Date('2026-10-23T12:00:00Z');
	const base = createInitialState();
	const recipe = structuredClone(base.recipes[0]);
	recipe.id = 'roast';
	recipe.servings = 2;
	recipe.ingredients = [
		{ name: 'carrot', quantity: 4, unit: 'each' },
		{ name: 'garlic', quantity: 2, unit: 'clove' }
	];
	base.recipes = [recipe];
	base.pantry = [];
	base.meals = [];
	base.shopping = [];

	const pantryCommand = {
		type: 'pantry.upsert' as const,
		item: { id: 'p-carrot', name: 'carrot', quantity: 3, unit: 'each', category: 'Produce' }
	};
	const mealCommand = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'fri-dinner',
			date: '2026-10-23',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		}
	};

	const pantryFirst = applyButlerCommands(base, [pantryCommand, mealCommand], now).state;
	const mealFirst = applyButlerCommands(base, [mealCommand, pantryCommand], now).state;
	assert.deepEqual(pantryFirst.shopping, mealFirst.shopping);
	assert.deepEqual(
		mealFirst.shopping.map(({ name, quantity, unit, sourceKey }) => ({
			name,
			quantity,
			unit,
			sourceKey
		})),
		[
			{ name: 'carrot', quantity: 1, unit: 'each', sourceKey: 'week:2026-10-19' },
			{ name: 'garlic', quantity: 2, unit: 'clove', sourceKey: 'week:2026-10-19' }
		]
	);

	// Standalone pantry.upsert does not invent shopping scopes when shopping is empty
	const emptyShoppingPantryOnly = applyButlerCommands(base, [pantryCommand], now).state;
	assert.deepEqual(emptyShoppingPantryOnly.shopping, []);

	// Standalone pantry.upsert and pantry.delete refresh existing week:* and recipe:* scopes
	const withScopes = structuredClone(mealFirst);
	withScopes.shopping.push(
		{
			id: 'recipe-carrot',
			name: 'carrot',
			quantity: 4,
			unit: 'each',
			checked: false,
			sourceKey: `recipe:${recipe.id}`
		},
		{
			id: 'recipe-garlic',
			name: 'garlic',
			quantity: 2,
			unit: 'clove',
			checked: false,
			sourceKey: `recipe:${recipe.id}`
		}
	);
	const stockedAllCarrots = applyButlerCommands(
		withScopes,
		[
			{
				type: 'pantry.upsert',
				item: { id: 'p-carrot', name: 'carrot', quantity: 4, unit: 'each', category: 'Produce' }
			}
		],
		now
	).state;
	assert.equal(
		stockedAllCarrots.shopping.some((item) => item.name === 'carrot'),
		false
	);
	assert.equal(stockedAllCarrots.shopping.filter((item) => item.name === 'garlic').length, 2);

	const afterDeleteCarrots = applyButlerCommands(
		stockedAllCarrots,
		[{ type: 'pantry.delete', id: 'p-carrot' }],
		now
	).state;
	assert.equal(
		afterDeleteCarrots.shopping.find(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'carrot'
		)?.quantity,
		4
	);
	assert.equal(
		afterDeleteCarrots.shopping.find(
			(item) => item.sourceKey === `recipe:${recipe.id}` && item.name === 'carrot'
		)?.quantity,
		4
	);
});

test('meal.complete rejects omitted deductPantry and keeps pantry unchanged when deductPantry is false', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'garlic', quantity: 2, unit: 'cloves' }];
	current.pantry = [
		{ id: 'p-garlic', name: 'garlic', quantity: 6, unit: 'cloves', category: 'Produce' }
	];
	current.meals = [
		{ id: 'tonight', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	current.shopping = [];
	const snapshot = structuredClone(current);

	assert.equal(
		ButlerCommandSchema.safeParse({ type: 'meal.complete', id: 'tonight' }).success,
		false
	);
	assert.equal(
		ButlerResponseSchema.safeParse({
			reply: 'Marked cooked.',
			commands: [{ type: 'meal.complete', id: 'tonight' }]
		}).success,
		false
	);
	assert.throws(() =>
		applyButlerCommands(current, [{ type: 'meal.complete', id: 'tonight' }], now)
	);
	assert.deepEqual(current, snapshot);

	const withoutDeduction = applyButlerCommands(
		current,
		[{ type: 'meal.complete', id: 'tonight', deductPantry: false }],
		now
	).state;
	assert.equal(withoutDeduction.meals[0].completedAt, now.toISOString());
	assert.equal(withoutDeduction.pantry[0].quantity, 6);
});

test('new Basil recipes default to saved while updates preserve existing saved state', async () => {
	const { createNewUserState } = await import('../src/lib/data.ts');
	const signedIn = createNewUserState();
	assert.equal(signedIn.recipes[0].saved, false);

	const baseRecipe = {
		...signedIn.recipes[0],
		id: 'weeknight-pasta',
		title: 'Weeknight Pasta',
		saved: undefined
	};
	const added = applyButlerCommands(signedIn, [
		{ type: 'recipe.upsert', recipe: baseRecipe }
	]).state;
	assert.equal(added.recipes.find((item) => item.id === 'weeknight-pasta')?.saved, true);

	const explicitlyUnsaved = applyButlerCommands(signedIn, [
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, id: 'scratch-idea', saved: false }
		}
	]).state;
	assert.equal(explicitlyUnsaved.recipes.find((item) => item.id === 'scratch-idea')?.saved, false);

	const updatedSaved = applyButlerCommands(added, [
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, title: 'Updated Weeknight Pasta', saved: undefined }
		}
	]).state;
	assert.equal(updatedSaved.recipes.find((item) => item.id === 'weeknight-pasta')?.saved, true);

	const starter = signedIn.recipes[0];
	const updatedUnsavedStarter = applyButlerCommands(signedIn, [
		{
			type: 'recipe.upsert',
			recipe: { ...starter, title: 'Adapted Starter', saved: undefined }
		}
	]).state;
	assert.equal(updatedUnsavedStarter.recipes.find((item) => item.id === starter.id)?.saved, false);
});

test('recipe and meal servings require whole numbers from 1 to 24', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	for (const badServings of [0, 1.5, 25, -2]) {
		assert.throws(() =>
			applyButlerCommands(current, [
				{ type: 'recipe.upsert', recipe: { ...recipe, servings: badServings } }
			])
		);
		assert.throws(() =>
			applyButlerCommands(current, [
				{
					type: 'meal.upsert',
					meal: {
						id: 'bad-meal',
						date: '2026-10-23',
						slot: 'Dinner',
						recipeId: recipe.id,
						servings: badServings
					}
				}
			])
		);
	}
	const boundary = applyButlerCommands(current, [
		{ type: 'recipe.upsert', recipe: { ...recipe, servings: 24 } },
		{
			type: 'meal.upsert',
			meal: {
				id: 'crowd-dinner',
				date: '2026-10-23',
				slot: 'Dinner',
				recipeId: recipe.id,
				servings: 24
			}
		}
	]).state;
	assert.equal(boundary.recipes.find((item) => item.id === recipe.id)?.servings, 24);
	assert.equal(boundary.meals.find((item) => item.id === 'crowd-dinner')?.servings, 24);
});

test('pantry additions merge aliases and units while keeping expiring lots separate and refreshing weekly shopping', () => {
	const current = createInitialState();
	const recipe = {
		...current.recipes[0],
		id: 'salad',
		servings: 2,
		ingredients: [
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'scallions', quantity: 4, unit: 'each' }
		]
	};
	current.recipes = [recipe];
	current.pantry = [
		{ id: 'oil-stock', name: 'olive oil', quantity: 0.25, unit: 'cup', category: 'Oils' },
		{
			id: 'oil-expiring',
			name: 'olive oil',
			quantity: 0.25,
			unit: 'cup',
			category: 'Oils',
			expires: '2026-10-20'
		}
	];
	current.meals = [
		{ id: 'friday', date: '2026-10-23', slot: 'Dinner', recipeId: 'salad', servings: 2 }
	];
	current.shopping = [];
	const now = new Date('2026-10-21T12:00:00Z');

	const withShopping = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.equal(withShopping.shopping.find((item) => item.name === 'olive oil')?.quantity, 0.25);
	assert.equal(withShopping.shopping.find((item) => item.name === 'scallions')?.quantity, 4);

	// Merge alias + tbsp into non-expiring cup stock, add expiring scallions separately, and refresh week shopping.
	const afterAdd = applyButlerCommands(
		withShopping,
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'added-ev-oil',
					name: 'extra virgin olive oil',
					quantity: 4,
					unit: 'tbsp',
					category: 'Oils'
				}
			},
			{
				type: 'pantry.upsert',
				item: {
					id: 'added-green-onions',
					name: 'green onions',
					quantity: 2,
					unit: 'pieces',
					category: 'Produce'
				}
			},
			{
				type: 'pantry.upsert',
				item: {
					id: 'expiring-scallions',
					name: 'scallions',
					quantity: 1,
					unit: 'each',
					category: 'Produce',
					expires: '2026-10-25'
				}
			}
		],
		now
	).state;

	assert.equal(afterAdd.pantry.length, 4);
	assert.ok(
		Math.abs((afterAdd.pantry.find((item) => item.id === 'oil-stock')?.quantity ?? 0) - 0.5) < 0.001
	);
	assert.equal(afterAdd.pantry.find((item) => item.id === 'oil-expiring')?.quantity, 0.25);
	assert.equal(afterAdd.pantry.find((item) => item.id === 'added-green-onions')?.quantity, 2);
	assert.equal(
		afterAdd.pantry.find((item) => item.id === 'expiring-scallions')?.expires,
		'2026-10-25'
	);
	assert.equal(
		afterAdd.shopping.find((item) => item.name === 'olive oil'),
		undefined
	);
	assert.equal(afterAdd.shopping.find((item) => item.name === 'scallions')?.quantity, 1);

	// Direct update in place on existing ID does not add/merge, and updates weekly shopping immediately.
	const afterDirectEdit = applyButlerCommands(
		afterAdd,
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'added-green-onions',
					name: 'green onions',
					quantity: 1,
					unit: 'each',
					category: 'Produce'
				}
			}
		],
		now
	).state;
	assert.equal(
		afterDirectEdit.pantry.find((item) => item.id === 'added-green-onions')?.quantity,
		1
	);
	assert.equal(afterDirectEdit.shopping.find((item) => item.name === 'scallions')?.quantity, 2);

	// Deleting pantry stock immediately recalculates the active weekly shopping scope.
	const afterDelete = applyButlerCommands(
		afterDirectEdit,
		[{ type: 'pantry.delete', id: 'added-green-onions' }],
		now
	).state;
	assert.equal(afterDelete.shopping.find((item) => item.name === 'scallions')?.quantity, 3);
});

test('combined cards skip already-cleared generated shopping removals but still reject missing manual items', () => {
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.ingredients = [{ name: 'carrot', quantity: 4, unit: 'each' }];
	current.pantry = [];
	current.meals = [
		{ id: 'meal-1', recipeId: recipe.id, date: '2026-10-23', slot: 'Dinner', servings: 2 }
	];
	const now = new Date('2026-10-23T12:00:00Z');
	const withWeek = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const weekItemId = withWeek.shopping[0].id;
	withWeek.shopping.push(
		{
			id: 'recipe-scoped',
			name: 'carrot',
			quantity: 4,
			unit: 'each',
			checked: false,
			sourceKey: `recipe:${recipe.id}`
		},
		{ id: 'manual-milk', name: 'milk', quantity: 1, unit: 'l', checked: false }
	);

	const forwardCommands = [
		{ type: 'recipe.delete', id: recipe.id },
		{ type: 'shopping.generate', weekStart: '2026-10-19' },
		{ type: 'shopping.delete', id: 'recipe-scoped' },
		{ type: 'shopping.delete', id: weekItemId }
	];
	for (const ordered of [forwardCommands, [...forwardCommands].reverse()]) {
		const cleared = applyButlerCommands(withWeek, ordered, now).state;
		assert.deepEqual(cleared.shopping, [
			{ id: 'manual-milk', name: 'milk', quantity: 1, unit: 'l', checked: false }
		]);
	}

	assert.throws(() =>
		applyButlerCommands(withWeek, [{ type: 'shopping.delete', id: 'never-existed' }], now)
	);
	assert.throws(() =>
		applyButlerCommands(
			withWeek,
			[
				{ type: 'shopping.delete', id: 'manual-milk' },
				{ type: 'shopping.delete', id: 'manual-milk' }
			],
			now
		)
	);
});

test('grouped checked shopping removals and recipe-meal batches stay order-independent without double-retiring checked rows', () => {
	const now = new Date('2026-10-20T18:00:00Z');
	const base = createInitialState();
	const recipe = {
		...base.recipes[0],
		id: 'roast-chicken',
		servings: 2,
		ingredients: [{ name: 'chicken', quantity: 12, unit: 'oz' }]
	};
	base.recipes = [recipe];
	base.pantry = [];
	base.meals = [
		{ id: 'tuesday', date: '2026-10-20', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'saturday', date: '2026-10-24', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	base.shopping = [
		{
			id: 'checked-pack-1',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'checked-pack-2',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'checked-recipe-pack',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: `recipe:${recipe.id}`
		}
	];

	// Moving one 12 oz checked pack into pantry alongside shopping.delete('checked-pack-1') or ('checked-pack-2')
	// retires only the targeted pack and checked-recipe-pack once without double-retiring the sibling pack in either order.
	const pantryUpsert = {
		type: 'pantry.upsert' as const,
		item: { id: 'pantry-chicken', name: 'chicken', quantity: 12, unit: 'oz', category: 'Meat' }
	};
	const deleteCheckedPack1 = { type: 'shopping.delete' as const, id: 'checked-pack-1' };
	const deleteCheckedPack2 = { type: 'shopping.delete' as const, id: 'checked-pack-2' };
	const pantryFirst = applyButlerCommands(base, [pantryUpsert, deleteCheckedPack1], now).state;
	const deleteFirst = applyButlerCommands(base, [deleteCheckedPack1, pantryUpsert], now).state;
	assert.deepEqual(deleteFirst, pantryFirst);
	assert.equal(pantryFirst.pantry[0].quantity, 12);
	assert.deepEqual(pantryFirst.shopping, [
		{
			id: 'checked-pack-2',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		}
	]);

	const pantryFirstPack2 = applyButlerCommands(base, [pantryUpsert, deleteCheckedPack2], now).state;
	const deleteFirstPack2 = applyButlerCommands(base, [deleteCheckedPack2, pantryUpsert], now).state;
	assert.deepEqual(deleteFirstPack2, pantryFirstPack2);
	assert.equal(pantryFirstPack2.pantry[0].quantity, 12);
	assert.deepEqual(pantryFirstPack2.shopping, [
		{
			id: 'checked-pack-1',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		}
	]);

	// Completing Tuesday's meal with deductPantry: true alongside shopping.delete('checked-pack-1') or ('checked-pack-2')
	// retires only Tuesday's 12 oz weekly demand from the targeted pack in both command orders.
	const completeTuesday = {
		type: 'meal.complete' as const,
		id: 'tuesday',
		deductPantry: true
	};
	const completeFirst = applyButlerCommands(base, [completeTuesday, deleteCheckedPack1], now).state;
	const deleteBeforeComplete = applyButlerCommands(
		base,
		[deleteCheckedPack1, completeTuesday],
		now
	).state;
	assert.deepEqual(deleteBeforeComplete, completeFirst);
	assert.deepEqual(completeFirst.shopping, [
		{
			id: 'checked-pack-2',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'checked-recipe-pack',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: `recipe:${recipe.id}`
		}
	]);

	const completeFirstPack2 = applyButlerCommands(
		base,
		[completeTuesday, deleteCheckedPack2],
		now
	).state;
	const deleteBeforeCompletePack2 = applyButlerCommands(
		base,
		[deleteCheckedPack2, completeTuesday],
		now
	).state;
	assert.deepEqual(deleteBeforeCompletePack2, completeFirstPack2);
	assert.deepEqual(completeFirstPack2.shopping, [
		{
			id: 'checked-pack-1',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'checked-recipe-pack',
			name: 'chicken',
			quantity: 12,
			unit: 'oz',
			checked: true,
			sourceKey: `recipe:${recipe.id}`
		}
	]);

	// Reversed recipe.upsert + meal.upsert / recipe.open batches succeed identically to forward order.
	const newRecipe = { ...recipe, id: 'sunday-soup', title: 'Sunday Soup' };
	const newMeal = {
		id: 'sunday-dinner',
		date: '2026-10-25',
		slot: 'Dinner' as const,
		recipeId: 'sunday-soup',
		servings: 2
	};
	const forwardPlan = applyButlerCommands(
		base,
		[
			{ type: 'recipe.upsert', recipe: newRecipe },
			{ type: 'meal.upsert', meal: newMeal },
			{ type: 'recipe.open', id: 'sunday-soup', mode: 'detail' }
		],
		now
	);
	const reversePlan = applyButlerCommands(
		base,
		[
			{ type: 'meal.upsert', meal: newMeal },
			{ type: 'recipe.open', id: 'sunday-soup', mode: 'detail' },
			{ type: 'recipe.upsert', recipe: newRecipe }
		],
		now
	);
	assert.deepEqual(reversePlan, forwardPlan);
});

test('validation rejects AI connection mutations and sync-invalid fields while accepted states pass validateAppState', async () => {
	process.env.FLAVORITHM_DB_PATH ||= ':memory:';
	const { validateAppState } = await import('../src/lib/server/db.ts');
	const current = createInitialState();
	current.preferences = {
		...current.preferences,
		provider: 'anthropic',
		model: 'claude-sonnet-4-5',
		reasoning: { effort: 'medium', enabled: true, budgetTokens: 2048 },
		chatgptAccountId: 'acct-123',
		usePersonalAI: true,
		ratings: { [current.recipes[0].id]: 4 }
	};
	const baseRecipe = current.recipes[0];

	for (const forbiddenPreferences of [
		{ provider: 'openai' },
		{ model: 'gpt-4o' },
		{ reasoning: { effort: 'high' } },
		{ chatgptAccountId: 'other-account' },
		{ usePersonalAI: false },
		{ cuisines: [''] }
	]) {
		assert.throws(() =>
			applyButlerCommands(current, [
				{ type: 'preferences.update', preferences: forbiddenPreferences }
			])
		);
	}

	for (const invalidCommand of [
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, source: 'Adapted from Aunt May' } },
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, source: 'http://example.com/recipe' } },
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, source: 'https://user:pass@example.com/recipe' }
		},
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, image: 'http://example.com/cover.jpg' } },
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, image: '/recipe-covers/legacy.jpg' } },
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, image: '/api/recipe-covers/not-a-hash' } },
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, image: 'https://user:pass@example.com/cover.jpg' }
		},
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, importNotes: ['   '] } },
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, importNotes: ['x'.repeat(301)] } },
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, importNotes: Array.from({ length: 31 }, () => 'Note') }
		},
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, time: 100001 } },
		{
			type: 'meal.upsert',
			meal: {
				id: 'bad-leftovers',
				date: '2026-10-23',
				slot: 'Dinner',
				recipeId: baseRecipe.id,
				servings: 2,
				leftoverServings: 10001
			}
		},
		{
			type: 'meal.complete',
			id: current.meals[0].id,
			deductPantry: false,
			leftoverServings: 10001
		}
	]) {
		assert.throws(() => applyButlerCommands(current, [invalidCommand]));
	}

	const coverPath = `/api/recipe-covers/${'a'.repeat(64)}`;
	const accepted = applyButlerCommands(current, [
		{
			type: 'recipe.upsert',
			recipe: {
				...baseRecipe,
				id: 'basil-stew',
				title: 'Basil Stew',
				image: coverPath,
				source: undefined,
				provenance: 'ai-generated',
				importNotes: ['Adapted in conversation with Basil from a family stew.'],
				servings: 4,
				time: 35
			}
		},
		{
			type: 'preferences.update',
			preferences: {
				diet: 'pescatarian',
				allergies: 'peanuts',
				cuisines: ['Mediterranean', 'Japanese'],
				onboardingStatus: 'completed',
				theme: 'pine',
				dark: true,
				ratings: { 'basil-stew': 5 }
			}
		}
	]).state;

	assert.equal(accepted.preferences.provider, 'anthropic');
	assert.equal(accepted.preferences.model, 'claude-sonnet-4-5');
	assert.deepEqual(accepted.preferences.reasoning, {
		effort: 'medium',
		enabled: true,
		budgetTokens: 2048
	});
	assert.equal(accepted.preferences.chatgptAccountId, 'acct-123');
	assert.equal(accepted.preferences.usePersonalAI, true);
	assert.equal(accepted.preferences.ratings?.[baseRecipe.id], 4);
	assert.equal(accepted.preferences.ratings?.['basil-stew'], 5);
	assert.ok(validateAppState(accepted));
});

test('pantry upserts and deletes preserve surviving checked generated rows while retiring alias-merged additions per scope and recalculating weekly deficits', () => {
	const current = createInitialState();
	const recipe = {
		...current.recipes[0],
		id: 'herb-salad',
		servings: 2,
		ingredients: [
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'scallions', quantity: 4, unit: 'each' },
			{ name: 'lemon', quantity: 2, unit: 'each' }
		]
	};
	current.recipes = [recipe];
	current.pantry = [];
	current.meals = [
		{ id: 'friday-salad', date: '2026-10-23', slot: 'Dinner', recipeId: 'herb-salad', servings: 2 }
	];
	current.shopping = [];
	const now = new Date('2026-10-21T12:00:00Z');

	const generated = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const oilItem = generated.shopping.find((item) => item.name === 'olive oil')!;
	const lemonItem = generated.shopping.find((item) => item.name === 'lemon')!;

	// Check off a partial olive oil purchase (0.25 cup of 0.5 cup needed), a full lemon purchase, and recipe-scoped rows.
	const withCheckedRows = applyButlerCommands(
		generated,
		[
			{
				type: 'shopping.upsert',
				item: { ...oilItem, id: 'checked-week-oil', quantity: 0.25, checked: true }
			},
			{
				type: 'shopping.upsert',
				item: { ...lemonItem, checked: true }
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'checked-recipe-oil',
					name: 'olive oil',
					quantity: 0.5,
					unit: 'cup',
					checked: true,
					sourceKey: 'recipe:herb-salad'
				}
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'checked-recipe-pepper',
					name: 'black pepper',
					quantity: 1,
					unit: 'jar',
					checked: true,
					sourceKey: 'recipe:herb-salad'
				}
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'manual-foil',
					name: 'aluminum foil',
					quantity: 1,
					unit: 'roll',
					checked: false
				}
			},
			{ type: 'shopping.generate', weekStart: '2026-10-19' }
		],
		now
	).state;

	const checkedWeekOil = withCheckedRows.shopping.find((item) => item.id === 'checked-week-oil')!;
	const checkedWeekLemon = withCheckedRows.shopping.find((item) => item.id === lemonItem.id)!;
	const checkedRecipePepper = withCheckedRows.shopping.find(
		(item) => item.id === 'checked-recipe-pepper'
	)!;
	assert.equal(checkedWeekOil.checked, true);
	assert.equal(checkedWeekLemon.checked, true);
	assert.equal(
		withCheckedRows.shopping.find((item) => item.name === 'olive oil' && !item.checked)?.quantity,
		0.25
	);

	// Partial alias + compatible-unit pantry addition (2 tbsp = 0.125 cup) retires matching checked rows in place per scope,
	// expired lemon stock never retires checked lemon, and unrelated checked generated + manual rows survive untouched.
	const afterPartialUpsert = applyButlerCommands(
		withCheckedRows,
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-ev-oil',
					name: 'extra virgin olive oil',
					quantity: 2,
					unit: 'tbsp',
					category: 'Oils'
				}
			},
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-scallions',
					name: 'green onions',
					quantity: 2,
					unit: 'each',
					category: 'Produce'
				}
			},
			{
				type: 'pantry.upsert',
				item: {
					id: 'expired-lemons',
					name: 'lemon',
					quantity: 2,
					unit: 'each',
					category: 'Produce',
					expires: '2026-10-01'
				}
			}
		],
		now
	).state;

	assert.deepEqual(
		afterPartialUpsert.shopping.find((item) => item.id === 'checked-week-oil'),
		{
			...checkedWeekOil,
			quantity: 0.125
		}
	);
	assert.deepEqual(
		afterPartialUpsert.shopping.find((item) => item.id === 'checked-recipe-oil'),
		{
			id: 'checked-recipe-oil',
			name: 'olive oil',
			quantity: 0.375,
			unit: 'cup',
			checked: true,
			sourceKey: 'recipe:herb-salad'
		}
	);
	assert.deepEqual(
		afterPartialUpsert.shopping.find((item) => item.id === lemonItem.id),
		checkedWeekLemon
	);
	assert.deepEqual(
		afterPartialUpsert.shopping.find((item) => item.id === 'checked-recipe-pepper'),
		checkedRecipePepper
	);
	assert.equal(
		afterPartialUpsert.shopping.find((item) => item.id === 'manual-foil')?.name,
		'aluminum foil'
	);
	assert.equal(
		afterPartialUpsert.shopping.find(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'olive oil' && !item.checked
		)?.quantity,
		0.25
	);
	assert.equal(
		afterPartialUpsert.shopping.find(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'scallions' && !item.checked
		)?.quantity,
		2
	);
	assert.equal(
		afterPartialUpsert.shopping.find(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'lemon' && !item.checked
		),
		undefined
	);
	assert.equal(
		afterPartialUpsert.shopping.find(
			(item) => item.sourceKey === 'recipe:herb-salad' && item.name === 'olive oil' && !item.checked
		),
		undefined
	);
	assert.equal(
		afterPartialUpsert.shopping.find(
			(item) => item.sourceKey === 'recipe:herb-salad' && item.name === 'lemon' && !item.checked
		)?.quantity,
		2
	);

	// Merging another 6 tbsp (0.375 cup) into pantry-ev-oil retires the remaining matching checked oil rows and clears the weekly oil deficit.
	const afterMergedUpsert = applyButlerCommands(
		afterPartialUpsert,
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'more-ev-oil',
					name: 'olive oil',
					quantity: 6,
					unit: 'tbsp',
					category: 'Oils'
				}
			}
		],
		now
	).state;
	assert.equal(afterMergedUpsert.pantry.find((item) => item.id === 'pantry-ev-oil')?.quantity, 8);
	assert.equal(
		afterMergedUpsert.shopping.find((item) => item.id === 'checked-week-oil'),
		undefined
	);
	assert.equal(
		afterMergedUpsert.shopping.find((item) => item.id === 'checked-recipe-oil'),
		undefined
	);
	assert.equal(
		afterMergedUpsert.shopping.find((item) => item.name === 'olive oil' && !item.checked),
		undefined
	);
	assert.deepEqual(
		afterMergedUpsert.shopping.find((item) => item.id === lemonItem.id),
		checkedWeekLemon
	);
	assert.deepEqual(
		afterMergedUpsert.shopping.find((item) => item.id === 'checked-recipe-pepper'),
		checkedRecipePepper
	);

	// Deleting pantry stock recalculates unchecked deficits while continuing to preserve surviving checked generated rows.
	const afterDelete = applyButlerCommands(
		afterMergedUpsert,
		[{ type: 'pantry.delete', id: 'pantry-scallions' }],
		now
	).state;
	assert.deepEqual(
		afterDelete.shopping.find((item) => item.id === lemonItem.id),
		checkedWeekLemon
	);
	assert.deepEqual(
		afterDelete.shopping.find((item) => item.id === 'checked-recipe-pepper'),
		checkedRecipePepper
	);
	assert.equal(
		afterDelete.shopping.find(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'scallions' && !item.checked
		)?.quantity,
		4
	);
	assert.equal(
		afterDelete.shopping.find(
			(item) => item.sourceKey === 'recipe:herb-salad' && item.name === 'scallions' && !item.checked
		)?.quantity,
		4
	);
});

test('grouped meal removal with shared weekly shopping item preserves remaining week demand in both command orders', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const base = createInitialState();
	const recipe = {
		...base.recipes[0],
		id: 'glazed-carrots',
		servings: 2,
		ingredients: [{ name: 'carrot', quantity: 2, unit: 'each' }]
	};
	base.recipes = [recipe];
	base.pantry = [];
	base.meals = [
		{ id: 'wed-dinner', date: '2026-10-21', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'sat-dinner', date: '2026-10-24', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	base.shopping = [];

	const withWeek = applyButlerCommands(
		base,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const carrotRow = withWeek.shopping.find((item) => item.name === 'carrot')!;
	assert.equal(carrotRow.quantity, 4);

	const mealFirst = applyButlerCommands(
		withWeek,
		[
			{ type: 'meal.delete', id: 'wed-dinner' },
			{ type: 'shopping.delete', id: carrotRow.id }
		],
		now
	).state;
	const deleteFirst = applyButlerCommands(
		withWeek,
		[
			{ type: 'shopping.delete', id: carrotRow.id },
			{ type: 'meal.delete', id: 'wed-dinner' }
		],
		now
	).state;
	assert.deepEqual(deleteFirst, mealFirst);
	assert.equal(mealFirst.shopping.length, 1);
	assert.equal(mealFirst.shopping[0].name, 'carrot');
	assert.equal(mealFirst.shopping[0].quantity, 2);
	assert.equal(mealFirst.shopping[0].sourceKey, 'week:2026-10-19');

	const withMidweekScope = applyButlerCommands(
		base,
		[{ type: 'shopping.generate', weekStart: '2026-10-21' }],
		now
	).state;
	const midweekCarrot = withMidweekScope.shopping.find((item) => item.name === 'carrot')!;
	const midweekMealFirst = applyButlerCommands(
		withMidweekScope,
		[
			{ type: 'meal.delete', id: 'wed-dinner' },
			{ type: 'shopping.delete', id: midweekCarrot.id }
		],
		now
	).state;
	const midweekDeleteFirst = applyButlerCommands(
		withMidweekScope,
		[
			{ type: 'shopping.delete', id: midweekCarrot.id },
			{ type: 'meal.delete', id: 'wed-dinner' }
		],
		now
	).state;
	assert.deepEqual(midweekDeleteFirst, midweekMealFirst);
	assert.equal(
		midweekMealFirst.shopping.find((item) => item.sourceKey === 'week:2026-10-21')?.quantity,
		2
	);
});

test('meal.complete with deductPantry false records leftovers and clears weekly shopping demand without touching pantry', () => {
	const now = new Date('2026-10-23T18:30:00.000Z');
	const current = createInitialState();
	const recipe = {
		...current.recipes[0],
		id: 'garlic-pasta',
		servings: 2,
		ingredients: [
			{ name: 'garlic', quantity: 4, unit: 'cloves' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' }
		]
	};
	current.recipes = [recipe];
	current.pantry = [
		{ id: 'garlic', name: 'garlic', quantity: 6, unit: 'cloves', category: 'Produce' }
	];
	current.meals = [
		{ id: 'dinner-1', date: '2026-10-23', slot: 'Dinner', recipeId: 'garlic-pasta', servings: 2 }
	];
	current.shopping = [];

	const withWeeklyShopping = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const beforeSnapshot = structuredClone(withWeeklyShopping);
	assert.ok(withWeeklyShopping.shopping.some((item) => item.name === 'olive oil'));

	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'meal.complete',
			id: 'dinner-1',
			deductPantry: undefined
		}).success,
		false
	);
	assert.throws(() =>
		applyButlerCommands(withWeeklyShopping, [{ type: 'meal.complete', id: 'dinner-1' }], now)
	);
	assert.deepEqual(withWeeklyShopping, beforeSnapshot);

	const completedWithoutDeduction = applyButlerCommands(
		withWeeklyShopping,
		[{ type: 'meal.complete', id: 'dinner-1', deductPantry: false, leftoverServings: 1 }],
		now
	).state;
	assert.equal(completedWithoutDeduction.meals[0].completedAt, now.toISOString());
	assert.equal(completedWithoutDeduction.meals[0].leftoverServings, 1);
	assert.deepEqual(completedWithoutDeduction.pantry, withWeeklyShopping.pantry);
	assert.equal(completedWithoutDeduction.shopping.length, 0);
});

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
	assert.equal(variants.length, 15);

	const recipeComplete = variants.find((item) => item.properties.type.const === 'recipe.complete')!;
	assert.ok(recipeComplete);
	assert.equal(recipeComplete.properties.servings.minimum, 1);
	assert.equal(recipeComplete.properties.servings.maximum, 10000);

	const recipeUpsert = variants.find((item) => item.properties.type.const === 'recipe.upsert')!;
	assert.deepEqual(recipeUpsert.properties.recipe.properties.servings, {
		type: 'number',
		minimum: 1,
		maximum: 10000
	});
	assert.deepEqual(recipeUpsert.properties.recipe.properties.nutrition.properties.calories, {
		type: 'number',
		minimum: 0,
		maximum: 1000000
	});

	const mealUpsert = variants.find((item) => item.properties.type.const === 'meal.upsert')!;
	assert.deepEqual(mealUpsert.properties.meal.properties.servings, {
		type: 'number',
		minimum: 1,
		maximum: 10000
	});
	assert.deepEqual(mealUpsert.properties.meal.properties.leftoverServings, {
		type: 'number',
		minimum: 0,
		maximum: 1000000,
		description:
			'Remaining leftover servings on an already-cooked meal (clamped between 0 and servings); ignored on uncompleted meals.'
	});
	const completedAtSchema = mealUpsert.properties.meal.properties.completedAt;
	assert.equal(completedAtSchema.type, 'string');
	assert.equal(completedAtSchema.format, 'date-time');
	assert.equal(new RegExp(completedAtSchema.pattern).test('2026-10-22T12:00:00Z'), true);
	assert.equal(new RegExp(completedAtSchema.pattern).test('2026-10-22 12:00:00'), false);

	const preferencesUpdate = variants.find(
		(item) => item.properties.type.const === 'preferences.update'
	)!;
	assert.deepEqual(preferencesUpdate.properties.preferences.properties.allergies, {
		type: 'string',
		maxLength: 2000
	});
	assert.deepEqual(preferencesUpdate.properties.preferences.properties.maxTime, {
		type: 'number',
		minimum: 0,
		maximum: 100000
	});
	assert.equal(preferencesUpdate.properties.preferences.additionalProperties, false);

	const full2000Allergies = `${'kiwi, '.repeat(332)}peanut`;
	assert.equal(full2000Allergies.length, 1998);
	const exact2000Allergies = full2000Allergies.padEnd(2000, ' ');
	const updated2000 = applyButlerCommands(createInitialState(), [
		{ type: 'preferences.update', preferences: { allergies: exact2000Allergies } }
	]);
	assert.equal(updated2000.state.preferences.allergies, exact2000Allergies);
	assert.throws(() =>
		applyButlerCommands(createInitialState(), [
			{ type: 'preferences.update', preferences: { allergies: 'x'.repeat(2001) } }
		])
	);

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

test('butler pantry mutations and cross-week meal moves refresh active and target weekly lists', () => {
	const current = createInitialState();
	const omelette = structuredClone(current.recipes[0]);
	omelette.id = 'omelette';
	omelette.title = 'Omelette';
	omelette.servings = 2;
	omelette.ingredients = [
		{ name: 'eggs', quantity: 3, unit: 'each' },
		{ name: 'butter', quantity: 1, unit: 'tbsp' }
	];
	current.recipes = [omelette];
	current.pantry = [
		{ id: 'pantry-eggs', name: 'eggs', quantity: 3, unit: 'whole', category: 'Dairy & eggs' }
	];
	current.meals = [
		{
			id: 'tue-breakfast',
			date: '2026-10-20',
			slot: 'Breakfast',
			recipeId: 'omelette',
			servings: 2
		}
	];
	current.shopping = [];

	const now = new Date('2026-10-20T09:00:00Z');
	const initialWeek = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.deepEqual(
		initialWeek.shopping.map((item) => item.name),
		['butter']
	);

	// Deleting eggs from pantry immediately surfaces eggs in the active week:2026-10-19 list.
	const afterEggDelete = applyButlerCommands(
		initialWeek,
		[{ type: 'pantry.delete', id: 'pantry-eggs' }],
		now
	).state;
	assert.deepEqual(
		afterEggDelete.shopping.map((item) => ({ name: item.name, quantity: item.quantity })),
		[
			{ name: 'butter', quantity: 1 },
			{ name: 'eggs', quantity: 3 }
		]
	);

	// Moving the meal to next week clears week:2026-10-19 and populates previously empty week:2026-10-26.
	const afterMove = applyButlerCommands(
		afterEggDelete,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'tue-breakfast',
					date: '2026-10-27',
					slot: 'Breakfast',
					recipeId: 'omelette',
					servings: 2
				}
			}
		],
		now
	).state;
	assert.equal(
		afterMove.shopping.some((item) => item.sourceKey === 'week:2026-10-19'),
		false
	);
	assert.deepEqual(
		afterMove.shopping
			.filter((item) => item.sourceKey === 'week:2026-10-26')
			.map((item) => item.name),
		['butter', 'eggs']
	);
});

test('pairing meal or pantry commands with explicit shopping edits or deletions preserves tombstones and provenance', () => {
	const current = createInitialState();
	const pasta = structuredClone(current.recipes[0]);
	pasta.id = 'pasta';
	pasta.servings = 2;
	pasta.ingredients = [
		{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
		{ name: 'garlic', quantity: 3, unit: 'cloves' }
	];
	current.recipes = [pasta];
	current.pantry = [];
	current.meals = [];
	current.shopping = [];

	const now = new Date('2026-10-20T12:00:00Z');
	const scheduled = applyButlerCommands(
		current,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'wed-dinner',
					date: '2026-10-21',
					slot: 'Dinner',
					recipeId: 'pasta',
					servings: 2
				}
			}
		],
		now
	).state;
	const oilItem = scheduled.shopping.find((item) => item.name === 'olive oil')!;
	const garlicItem = scheduled.shopping.find((item) => item.name === 'garlic')!;
	assert.ok(oilItem);
	assert.ok(garlicItem);

	const paired = applyButlerCommands(
		scheduled,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'fri-dinner',
					date: '2026-10-23',
					slot: 'Dinner',
					recipeId: 'pasta',
					servings: 2
				}
			},
			{
				type: 'shopping.upsert',
				item: {
					id: oilItem.id,
					name: 'olive oil',
					quantity: 1,
					unit: 'cup',
					checked: false,
					sourceKey: oilItem.sourceKey
				}
			},
			{
				type: 'shopping.delete',
				id: garlicItem.id
			}
		],
		now
	).state;

	assert.equal(
		paired.shopping.some((item) => item.id === garlicItem.id),
		false
	);
	assert.deepEqual(paired.dismissedShopping, {
		'week:2026-10-19': { 'garlic::count:clove': true }
	});
	const updatedOil = paired.shopping.find((item) => item.id === oilItem.id);
	assert.ok(updatedOil);
	assert.equal(updatedOil.quantity, 1);
	assert.equal(updatedOil.unit, 'cup');
	assert.equal(updatedOil.customized, true);

	// A subsequent refresh triggered by a pantry mutation in a later proposal keeps garlic deleted
	const afterLaterPantryEdit = applyButlerCommands(
		paired,
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-salt',
					name: 'kosher salt',
					quantity: 1,
					unit: 'box',
					category: 'Spices'
				}
			}
		],
		now
	).state;
	assert.equal(
		afterLaterPantryEdit.shopping.some((item) => item.name === 'garlic'),
		false
	);
	assert.equal(afterLaterPantryEdit.shopping.find((item) => item.id === oilItem.id)?.quantity, 1);

	// Explicit shopping.generate clears the week's tombstones and regenerates garlic
	const regenerated = applyButlerCommands(
		afterLaterPantryEdit,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.equal(regenerated.dismissedShopping, undefined);
	assert.equal(regenerated.shopping.find((item) => item.name === 'garlic')?.quantity, 6);
});

test('butler completes unscheduled recipes, refreshes active week:* shopping scopes, and emits cook effects', () => {
	const current = createInitialState();
	const now = new Date('2026-10-23T18:00:00Z');
	const weekStart = current.meals[0].date;
	const monday = new Date(`${weekStart}T12:00:00`);
	monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
	const mondayKey = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;

	const withShopping = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: mondayKey }],
		now
	).state;
	const spinachBefore =
		withShopping.shopping.find(
			(item) => item.sourceKey === `week:${mondayKey}` && item.name === 'baby spinach'
		)?.quantity ?? 0;

	const opened = applyButlerCommands(
		withShopping,
		[{ type: 'recipe.open', id: 'tomato-butter-beans', mode: 'cook' }],
		now
	);
	assert.deepEqual(opened.effects, [
		{ type: 'recipe.open', id: 'tomato-butter-beans', mode: 'cook' }
	]);

	const completed = applyButlerCommands(
		withShopping,
		[
			{
				type: 'recipe.complete',
				id: 'tomato-butter-beans',
				servings: 2,
				deductPantry: true,
				leftoverServings: 1
			}
		],
		now
	);
	const spontaneous = completed.state.meals.find((meal) => meal.recipeId === 'tomato-butter-beans');
	assert.ok(spontaneous);
	assert.equal(spontaneous.slot, 'Unscheduled');
	assert.equal(spontaneous.servings, 2);
	assert.equal(spontaneous.leftoverServings, 1);
	assert.equal(spontaneous.completedAt, now.toISOString());
	assert.equal(
		completed.state.pantry.find((item) => item.id === 'pantry-olive-oil')?.quantity,
		0.4375
	);
	assert.equal(completed.state.pantry.find((item) => item.id === 'pantry-spinach')?.quantity, 0);
	const spinachAfter =
		completed.state.shopping.find(
			(item) => item.sourceKey === `week:${mondayKey}` && item.name === 'baby spinach'
		)?.quantity ?? 0;
	assert.ok(spinachAfter > spinachBefore);

	const withoutDeduction = applyButlerCommands(
		current,
		[{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 2, deductPantry: false }],
		now
	);
	assert.equal(
		withoutDeduction.state.meals.find((meal) => meal.recipeId === 'tomato-butter-beans')?.slot,
		'Unscheduled'
	);
	assert.deepEqual(withoutDeduction.state.pantry, current.pantry);

	const batchCompleted = applyButlerCommands(
		current,
		[
			{
				type: 'recipe.complete',
				id: 'tomato-butter-beans',
				servings: 36,
				deductPantry: false,
				leftoverServings: 12
			}
		],
		now
	);
	assert.equal(
		batchCompleted.state.meals.find((meal) => meal.recipeId === 'tomato-butter-beans')?.servings,
		36
	);

	assert.throws(
		() =>
			applyButlerCommands(current, [
				{
					type: 'pantry.upsert',
					item: {
						id: 'pantry-spinach',
						name: 'baby spinach',
						quantity: 1,
						unit: 'cups',
						category: 'Produce'
					}
				},
				{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 2, deductPantry: true }
			]),
		/already deducts recipe ingredients/
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 2 }
		])
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 1.5, deductPantry: false }
		])
	);
	assert.throws(() =>
		applyButlerCommands(current, [
			{ type: 'recipe.complete', id: 'nonexistent-recipe', deductPantry: false }
		])
	);

	// Multi-command batch with meal.upsert into an initially covered week refreshes shopping regardless of order
	const orderBase = structuredClone(current);
	orderBase.meals = [];
	orderBase.shopping = [];
	const mealCmd = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'friday-beans',
			date: '2026-10-23',
			slot: 'Dinner' as const,
			recipeId: 'tomato-butter-beans',
			servings: 2
		}
	};
	const completeCmd = {
		type: 'recipe.complete' as const,
		id: 'tomato-butter-beans',
		servings: 2,
		deductPantry: true
	};
	const mealThenComplete = applyButlerCommands(orderBase, [mealCmd, completeCmd], now).state;
	const completeThenMeal = applyButlerCommands(orderBase, [completeCmd, mealCmd], now).state;
	assert.deepEqual(mealThenComplete.shopping, completeThenMeal.shopping);
	assert.ok(
		mealThenComplete.shopping.some(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'baby spinach'
		)
	);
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

	const recipeCompleteVariant = variants.find(
		(variant) => variant.properties?.type?.const === 'recipe.complete'
	);
	assert.ok(recipeCompleteVariant);
	assert.ok(recipeCompleteVariant.required?.includes('deductPantry'));
	assert.match(
		String(recipeCompleteVariant.properties?.deductPantry?.description ?? ''),
		/pantry/i
	);

	const current = createInitialState();
	assert.throws(() =>
		applyButlerCommands(current, [{ type: 'meal.complete', id: current.meals[0].id }])
	);
	assert.throws(() =>
		applyButlerCommands(current, [{ type: 'recipe.complete', id: current.recipes[0].id }])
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
	assert.equal(
		afterDeleteCheckedCarrot.shopping.some((item) => item.name === 'onion'),
		false
	);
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

	// 45 retained week:* scopes: checked-only history stays intact, stale unchecked rows clear,
	// unchecked rows precede checked rows, and p50 pantry reconciliation runs under 50 ms.
	const multiWeekKitchen = structuredClone(base);
	const extraRecipes = Array.from({ length: 40 }, (_, index) => ({
		...structuredClone(recipe),
		id: `recipe-${index}`,
		title: `Weeknight Dish ${index}`,
		ingredients: [
			{ name: index === 0 ? 'carrot' : `spice-${index}`, quantity: 2, unit: 'each' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		]
	}));
	multiWeekKitchen.recipes = [recipe, ...extraRecipes];
	multiWeekKitchen.pantry = Array.from({ length: 120 }, (_, index) => ({
		id: `pantry-${index}`,
		name: `staple-${index}`,
		quantity: 2,
		unit: 'cup',
		category: 'Pantry',
		expires: '2027-03-15'
	}));

	const startMonday = new Date('2025-12-15T12:00:00Z');
	for (let w = 0; w < 43; w++) {
		const weekKey = new Date(startMonday.getTime() + w * 7 * 86_400_000).toISOString().slice(0, 10);
		multiWeekKitchen.shopping.push({
			id: `hist-checked-${w}`,
			name: `bought-${w}`,
			quantity: 1,
			unit: 'each',
			checked: true,
			sourceKey: `week:${weekKey}`
		});
		multiWeekKitchen.meals.push({
			id: `cooked-${w}`,
			date: weekKey,
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2,
			completedAt: `${weekKey}T19:00:00.000Z`
		});
	}
	// Week 44: empty week with a stale unchecked deficit and a checked purchase
	multiWeekKitchen.shopping.push(
		{
			id: 'stale-week-unchecked',
			name: 'onion',
			quantity: 2,
			unit: 'each',
			checked: false,
			sourceKey: 'week:2026-10-12'
		},
		{
			id: 'stale-week-checked',
			name: 'onion',
			quantity: 1,
			unit: 'each',
			checked: true,
			sourceKey: 'week:2026-10-12'
		}
	);
	// Week 45: active planned week + trailing manual unchecked item placed after checked history
	multiWeekKitchen.meals.push({
		id: 'active-friday',
		date: '2026-10-23',
		slot: 'Dinner',
		recipeId: recipe.id,
		servings: 2
	});
	multiWeekKitchen.shopping.push(
		{
			id: 'active-carrot',
			name: 'carrot',
			quantity: 4,
			unit: 'each',
			checked: false,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'manual-unchecked-after-checked',
			name: 'coffee beans',
			quantity: 1,
			unit: 'lb',
			checked: false
		}
	);

	const reconciled45 = applyButlerCommands(multiWeekKitchen, [pantryCommand], now).state;
	assert.equal(
		reconciled45.shopping.some((item) => item.id === 'stale-week-unchecked'),
		false
	);
	assert.equal(
		reconciled45.shopping.some((item) => item.id === 'stale-week-checked' && item.checked),
		true
	);
	assert.equal(
		reconciled45.shopping.filter((item) => item.id.startsWith('hist-checked-')).length,
		43
	);
	assert.equal(
		reconciled45.shopping.find(
			(item) => item.sourceKey === 'week:2026-10-19' && item.name === 'carrot'
		)?.quantity,
		1
	);
	const firstChecked = reconciled45.shopping.findIndex((item) => item.checked);
	const lastUnchecked = reconciled45.shopping.findLastIndex((item) => !item.checked);
	assert.ok(firstChecked > lastUnchecked);

	for (let warmup = 0; warmup < 5; warmup++) {
		applyButlerCommands(multiWeekKitchen, [pantryCommand], now);
	}
	const durationsMs: number[] = [];
	for (let sample = 0; sample < 25; sample++) {
		const startedAt = performance.now();
		applyButlerCommands(multiWeekKitchen, [pantryCommand], now);
		durationsMs.push(performance.now() - startedAt);
	}
	durationsMs.sort((a, b) => a - b);
	const p50Ms = durationsMs[Math.floor(durationsMs.length / 2)];
	assert.ok(
		p50Ms < 50,
		`Expected 45-week Butler pantry refresh p50 < 50ms, got ${p50Ms.toFixed(2)}ms`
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

test('pantry commands flush before shopping commands and recipe-scope dismissals survive recipe and pantry refreshes', () => {
	const current = createInitialState();
	const soup = structuredClone(current.recipes[0]);
	soup.id = 'soup';
	soup.servings = 2;
	soup.ingredients = [
		{ name: 'carrot', quantity: 4, unit: 'each' },
		{ name: 'celery', quantity: 2, unit: 'each' }
	];
	current.recipes = [soup];
	current.pantry = [
		{ id: 'pantry-carrot', name: 'carrot', quantity: 4, unit: 'each', category: 'Produce' }
	];
	current.meals = [
		{ id: 'wed', date: '2026-10-21', slot: 'Dinner', recipeId: 'soup', servings: 2 }
	];
	const now = new Date('2026-10-20T12:00:00Z');
	const seeded = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.deepEqual(
		seeded.shopping.map((item) => item.name),
		['celery']
	);

	// Deleting pantry carrots before shopping.upsert flushes the new weekly carrot deficit first
	const withRecipeRows: typeof seeded = {
		...seeded,
		shopping: [
			...seeded.shopping,
			{
				id: 'recipe-celery',
				name: 'celery',
				quantity: 2,
				unit: 'each',
				checked: false,
				sourceKey: 'recipe:soup',
				requirementKey: 'celery::count'
			}
		]
	};
	const afterBatch = applyButlerCommands(
		withRecipeRows,
		[
			{ type: 'pantry.delete', id: 'pantry-carrot' },
			{ type: 'shopping.delete', id: 'recipe-celery' }
		],
		now
	).state;
	assert.ok(
		afterBatch.shopping.some(
			(item) =>
				item.sourceKey === 'week:2026-10-19' && item.name === 'carrot' && item.quantity === 4
		)
	);
	assert.equal(
		afterBatch.shopping.some((item) => item.id === 'recipe-celery'),
		false
	);
	assert.deepEqual(afterBatch.dismissedShopping, {
		'recipe:soup': { 'celery::count': true }
	});

	// Subsequent recipe.upsert and pantry.upsert keep recipe:soup's dismissed celery tombstoned
	const afterRecipeAndPantryRefresh = applyButlerCommands(
		afterBatch,
		[
			{
				type: 'recipe.upsert',
				recipe: {
					...soup,
					ingredients: [
						{ name: 'carrot', quantity: 6, unit: 'each' },
						{ name: 'celery', quantity: 3, unit: 'each' }
					]
				}
			},
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-carrot',
					name: 'carrot',
					quantity: 1,
					unit: 'each',
					category: 'Produce'
				}
			}
		],
		now
	).state;
	assert.equal(
		afterRecipeAndPantryRefresh.shopping.some(
			(item) => item.sourceKey === 'recipe:soup' && item.name === 'celery'
		),
		false
	);
	assert.equal(
		afterRecipeAndPantryRefresh.shopping.find(
			(item) => item.sourceKey === 'recipe:soup' && item.name === 'carrot'
		)?.quantity,
		5
	);

	// Deleting the recipe clears its recipe:<id> dismissal tombstone cleanly
	const afterDeleteRecipe = applyButlerCommands(
		afterRecipeAndPantryRefresh,
		[{ type: 'recipe.delete', id: 'soup' }],
		now
	).state;
	assert.equal('dismissedShopping' in afterDeleteRecipe, false);
});

test('butler shopping.delete fails atomically at 200-scope and 1,000-entry dismissal limits and keeps the list consistent on refresh', async () => {
	const {
		MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE,
		MAX_DISMISSED_SHOPPING_SCOPES,
		shoppingDismissalLimitMessage
	} = await import('../src/lib/kitchen-workflows.ts');
	const now = new Date('2026-10-21T12:00:00Z');
	const base = createInitialState();
	const soup = {
		...base.recipes[0],
		id: 'soup',
		title: 'Soup',
		servings: 2,
		ingredients: [
			{ name: 'carrot', quantity: 4, unit: 'each' },
			{ name: 'celery', quantity: 2, unit: 'each' },
			{ name: 'garlic', quantity: 3, unit: 'cloves' }
		]
	};
	const meals = [{ id: 'wed', date: '2026-10-21', slot: 'Dinner', recipeId: 'soup', servings: 2 }];
	const populated = applyButlerCommands(
		{
			...base,
			recipes: [soup],
			pantry: [
				{ id: 'pantry-carrot', name: 'carrot', quantity: 4, unit: 'each', category: 'Produce' }
			],
			meals,
			shopping: []
		},
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const celeryRow = populated.shopping.find((item) => item.name === 'celery')!;
	assert.ok(celeryRow);

	// 1. 200-scope limit rejects shopping.delete on a 201st scope without mutating caller state
	const fullScopes: NonNullable<typeof populated.dismissedShopping> = {};
	for (let i = 0; i < MAX_DISMISSED_SHOPPING_SCOPES; i++) {
		fullScopes[`recipe:other-${i}`] = { 'salt::mass': true };
	}
	const atScopeLimit = { ...populated, dismissedShopping: fullScopes };
	const snapshotBeforeScopeLimit = structuredClone(atScopeLimit);
	assert.throws(
		() =>
			applyButlerCommands(
				atScopeLimit,
				[
					{ type: 'pantry.delete', id: 'pantry-carrot' },
					{ type: 'shopping.delete', id: celeryRow.id }
				],
				now
			),
		new RegExp(shoppingDismissalLimitMessage('scopes').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
	);
	assert.deepEqual(atScopeLimit, snapshotBeforeScopeLimit);

	// Refreshing the affected weekly list via a pantry mutation keeps celery once and adds carrot
	const refreshedAtScopeLimit = applyButlerCommands(
		atScopeLimit,
		[{ type: 'pantry.delete', id: 'pantry-carrot' }],
		now
	).state;
	assert.deepEqual(refreshedAtScopeLimit.shopping.map((item) => item.name).sort(), [
		'carrot',
		'celery',
		'garlic'
	]);

	// 2. 1,000-entry limit in week:2026-10-19 rejects shopping.delete on a 1,001st key
	const fullEntries: Record<string, boolean> = { 'garlic::count:clove': true };
	for (let i = 1; i < MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE; i++) {
		fullEntries[`extra-${i}::count`] = true;
	}
	const atEntryLimit = {
		...populated,
		shopping: populated.shopping.filter((item) => item.name !== 'garlic'),
		dismissedShopping: { 'week:2026-10-19': fullEntries }
	};
	assert.throws(
		() => applyButlerCommands(atEntryLimit, [{ type: 'shopping.delete', id: celeryRow.id }], now),
		new RegExp(shoppingDismissalLimitMessage('entries').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
	);

	// Refreshing week:2026-10-19 keeps celery once, adds carrot, and keeps tombstoned garlic suppressed
	const refreshedAtEntryLimit = applyButlerCommands(
		atEntryLimit,
		[{ type: 'pantry.delete', id: 'pantry-carrot' }],
		now
	).state;
	assert.deepEqual(refreshedAtEntryLimit.shopping.map((item) => item.name).sort(), [
		'carrot',
		'celery'
	]);

	// Rebuilding week:2026-10-19 via shopping.generate clears the 1,000 tombstones so celery can be persistently deleted
	const afterRebuildAndDelete = applyButlerCommands(
		refreshedAtEntryLimit,
		[
			{ type: 'shopping.generate', weekStart: '2026-10-19' },
			{ type: 'shopping.delete', id: celeryRow.id }
		],
		now
	).state;
	assert.deepEqual(afterRebuildAndDelete.dismissedShopping, {
		'week:2026-10-19': { 'celery::count': true }
	});
	const refreshedAfterRebuildDelete = applyButlerCommands(
		afterRebuildAndDelete,
		[
			{
				type: 'pantry.upsert',
				item: { id: 'pantry-salt', name: 'salt', quantity: 1, unit: 'box', category: 'Spices' }
			}
		],
		now
	).state;
	assert.deepEqual(refreshedAfterRebuildDelete.shopping.map((item) => item.name).sort(), [
		'carrot',
		'garlic'
	]);
});

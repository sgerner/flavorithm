import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { z } from 'zod';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import {
	applyButlerCommands,
	ButlerCommandSchema,
	ButlerResponseSchema
} from '../src/lib/butler.ts';
import { snapshotButlerKitchen } from '../src/lib/butler-chat.ts';
import { addDaysToCalendarKey } from '../src/lib/kitchen-workflows.ts';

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
	assert.equal(variants.length, 19);

	const recipeComplete = variants.find((item) => item.properties.type.const === 'recipe.complete')!;
	assert.ok(recipeComplete);
	assert.equal(recipeComplete.properties.servings.minimum, 1);
	assert.equal(recipeComplete.properties.servings.maximum, 10000);

	const recipeDuplicate = variants.find(
		(item) => item.properties.type.const === 'recipe.duplicate'
	)!;
	assert.deepEqual(recipeDuplicate.required, ['type', 'id']);
	assert.deepEqual(recipeDuplicate.properties.servings, {
		description: 'Optional target whole serving count (1–10,000) to scale the duplicated draft.',
		type: 'integer',
		minimum: 1,
		maximum: 10000
	});

	const recipeShare = variants.find((item) => item.properties.type.const === 'recipe.share')!;
	assert.deepEqual(recipeShare.required, ['type', 'id']);
	assert.deepEqual(recipeShare.properties.servings, {
		description: 'Optional target whole serving count (1–10,000) to scale shared ingredients.',
		type: 'integer',
		minimum: 1,
		maximum: 10000
	});

	const recipeUpsert = variants.find((item) => item.properties.type.const === 'recipe.upsert')!;
	assert.deepEqual(recipeUpsert.properties.recipe.properties.servings, {
		type: 'integer',
		minimum: 1,
		maximum: 24
	});
	assert.deepEqual(recipeUpsert.properties.recipe.properties.time, {
		type: 'number',
		minimum: 0,
		maximum: 100000
	});
	assert.deepEqual(recipeUpsert.properties.recipe.properties.importNotes, {
		type: 'array',
		maxItems: 30,
		items: {
			type: 'string',
			minLength: 1,
			maxLength: 300
		}
	});
	assert.deepEqual(recipeUpsert.properties.recipe.properties.nutrition.properties.calories, {
		type: 'number',
		minimum: 0,
		maximum: 1000000
	});

	const pantryUpsert = variants.find((item) => item.properties.type.const === 'pantry.upsert')!;
	assert.deepEqual(pantryUpsert.properties.item.properties.unit, {
		type: 'string',
		minLength: 1,
		maxLength: 40
	});
	assert.deepEqual(pantryUpsert.properties.item.properties.category, {
		type: 'string',
		minLength: 1,
		maxLength: 100
	});
	assert.deepEqual(pantryUpsert.properties.item.properties.minQuantity, {
		type: 'number',
		exclusiveMinimum: 0,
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
		new Date(2026, 9, 23, 12)
	);
	assert.equal(result.state.shopping[0].quantity, 4);
	assert.equal(result.state.shopping[0].sourceKey, 'week:2026-10-19');
	assert.deepEqual(
		applyButlerCommands(
			result.state,
			[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
			new Date(2026, 9, 23, 12)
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
		new Date(2026, 9, 23, 12)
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
test('Basil recipe.upsert clears nutritionStale when quantities and non-zero macros update together', () => {
	const current = createInitialState();
	const adapted = structuredClone(current.recipes[0]);
	adapted.servings += 2;
	adapted.ingredients.push({ name: 'chickpeas', quantity: 1, unit: 'can' });
	adapted.nutrition = {
		...adapted.nutrition,
		calories: adapted.nutrition.calories + 120,
		protein: Math.max(adapted.nutrition.protein + 10, 28)
	};
	const result = applyButlerCommands(current, [{ type: 'recipe.upsert', recipe: adapted }]);
	const updated = result.state.recipes.find((item) => item.id === adapted.id);
	assert.equal(updated?.nutritionStale, false);
	assert.equal(updated?.nutrition.protein, adapted.nutrition.protein);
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

test('Butler recipe.upsert preserves ingredient notes and sections and deducts clean pantry names on meal.complete', () => {
	const now = new Date('2026-11-28T18:00:00Z');
	const current = createInitialState();
	current.pantry = [
		{ id: 'p-beans', name: 'Black Beans', quantity: 3, unit: 'can', category: 'Pantry' }
	];
	current.meals = [];
	current.shopping = [];

	const schema = z.toJSONSchema(ButlerResponseSchema) as Record<string, any>;
	const variants = schema.properties.commands.items.oneOf as Array<Record<string, any>>;
	const recipeUpsert = variants.find((item) => item.properties.type.const === 'recipe.upsert')!;
	assert.equal(
		recipeUpsert.properties.recipe.properties.ingredients.items.properties.note.maxLength,
		200
	);
	assert.equal(
		recipeUpsert.properties.recipe.properties.ingredients.items.properties.section.maxLength,
		100
	);
	assert.equal(recipeUpsert.properties.recipe.properties.stepSections.items.maxLength, 100);

	const response = ButlerResponseSchema.parse({
		reply: 'I have prepared the black bean tacos with component headings.',
		commands: [
			{
				type: 'recipe.upsert',
				recipe: {
					id: 'bean-tacos',
					title: 'Spiced Black Bean Tacos',
					description: 'Crisp tacos with seasoned beans and crema.',
					image: '',
					time: 20,
					servings: 2,
					difficulty: 'Easy',
					cuisine: 'Mexican',
					tags: ['Dinner'],
					ingredients: [
						{
							name: 'black beans',
							quantity: 1,
							unit: 'can',
							note: '15-ounce, drained and rinsed',
							section: 'Filling'
						}
					],
					steps: ['Warm spiced beans.', 'Assemble tacos.'],
					stepSections: ['Cook filling', 'Assemble'],
					nutrition: {
						calories: 340,
						fat: 8,
						saturatedFat: 2,
						sodium: 410,
						carbs: 52,
						fiber: 11,
						sugar: 3,
						protein: 14
					},
					provenance: 'ai-generated',
					saved: true
				}
			},
			{
				type: 'meal.upsert',
				meal: {
					id: 'meal-tacos',
					date: '2026-11-28',
					slot: 'Dinner',
					recipeId: 'bean-tacos',
					servings: 2
				}
			},
			{
				type: 'meal.complete',
				id: 'meal-tacos',
				deductPantry: true,
				leftoverServings: 0
			}
		]
	});

	const applied = applyButlerCommands(current, response.commands, now).state;
	const saved = applied.recipes.find((r) => r.id === 'bean-tacos')!;
	assert.equal(saved.ingredients[0].note, '15-ounce, drained and rinsed');
	assert.equal(saved.ingredients[0].section, 'Filling');
	assert.deepEqual(saved.stepSections, ['Cook filling', 'Assemble']);
	assert.equal(applied.pantry[0].quantity, 2);

	// Explicit deduction contract: omitted deductPantry is rejected, false leaves pantry unchanged, and duplicate reductions fail
	assert.equal(
		ButlerCommandSchema.safeParse({ type: 'meal.complete', id: 'meal-tacos' }).success,
		false
	);
	const optedOut = applyButlerCommands(
		current,
		[
			response.commands[0],
			response.commands[1],
			{ type: 'meal.complete', id: 'meal-tacos', deductPantry: false, leftoverServings: 0 }
		],
		now
	).state;
	assert.equal(optedOut.pantry[0].quantity, 3);
	assert.ok(optedOut.meals.find((m) => m.id === 'meal-tacos')?.completedAt);

	assert.throws(
		() =>
			applyButlerCommands(
				current,
				[
					response.commands[0],
					response.commands[1],
					{
						type: 'pantry.upsert',
						item: {
							id: 'p-beans',
							name: 'Black Beans',
							quantity: 2,
							unit: 'can',
							category: 'Pantry'
						}
					},
					{ type: 'meal.complete', id: 'meal-tacos', deductPantry: true, leftoverServings: 0 }
				],
				now
			),
		/already deducts recipe ingredients/
	);

	// Direct unscheduled recipe.complete (#84) also deducts clean names and enforces explicit deductPantry
	assert.equal(
		ButlerCommandSchema.safeParse({ type: 'recipe.complete', id: 'bean-tacos', servings: 2 })
			.success,
		false
	);
	const directCooked = applyButlerCommands(
		current,
		[
			response.commands[0],
			{ type: 'recipe.complete', id: 'bean-tacos', servings: 2, deductPantry: true }
		],
		now
	).state;
	assert.equal(directCooked.pantry[0].quantity, 2);

	const directOptedOut = applyButlerCommands(
		current,
		[
			response.commands[0],
			{ type: 'recipe.complete', id: 'bean-tacos', servings: 2, deductPantry: false }
		],
		now
	).state;
	assert.equal(directOptedOut.pantry[0].quantity, 3);

	assert.throws(
		() =>
			applyButlerCommands(
				current,
				[
					response.commands[0],
					{
						type: 'pantry.upsert',
						item: {
							id: 'p-beans',
							name: 'Black Beans',
							quantity: 2,
							unit: 'can',
							category: 'Pantry'
						}
					},
					{ type: 'recipe.complete', id: 'bean-tacos', servings: 2, deductPantry: true }
				],
				now
			),
		/already deducts recipe ingredients/
	);
});

test('ButlerCommandSchema enforces COVER_PATH, public HTTPS URLs, non-blank pantry fields, bounded time/importNotes, and integer servings', () => {
	const current = createInitialState();
	const baseRecipe = structuredClone(current.recipes[0]);
	const validCover = `/api/recipe-covers/${'a'.repeat(64)}`;

	for (const valid of [
		{
			type: 'recipe.upsert',
			recipe: {
				...baseRecipe,
				image: validCover,
				source: 'https://example.com/recipes/stew',
				time: 100_000,
				servings: 4,
				provenance: 'manual',
				importNotes: Array.from({ length: 30 }, (_, i) => `Note ${i + 1}`)
			}
		},
		{
			type: 'recipe.upsert',
			recipe: {
				...baseRecipe,
				image: '',
				source: undefined,
				servings: 1
			}
		},
		{
			type: 'recipe.upsert',
			recipe: {
				...baseRecipe,
				source: 'Family recipe card',
				sourceName: 'Grandma'
			}
		},
		{
			type: 'recipe.upsert',
			recipe: {
				...baseRecipe,
				source: '   '
			}
		},
		{
			type: 'pantry.upsert',
			item: {
				id: 'olive-oil',
				name: 'Olive oil',
				quantity: 500,
				unit: 'ml',
				category: 'x'.repeat(100)
			}
		},
		{
			type: 'meal.upsert',
			meal: {
				id: 'dinner-int',
				date: '2026-10-24',
				slot: 'Dinner',
				recipeId: baseRecipe.id,
				servings: 3
			}
		}
	]) {
		assert.equal(ButlerCommandSchema.safeParse(valid).success, true);
	}

	for (const invalid of [
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, image: '/recipe-covers/legacy-cover.webp' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, image: '/api/recipe-covers/not-64-hex' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, image: 'http://example.com/photo.jpg' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, image: 'https://user:secret@example.com/photo.jpg' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, source: 'http://example.com/recipe' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, source: 'javascript:alert(1)' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, source: 'https://user:secret@example.com/recipe' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, time: 100_001 }
		},
		{
			type: 'recipe.upsert',
			recipe: {
				...baseRecipe,
				importNotes: Array.from({ length: 31 }, (_, i) => `Note ${i + 1}`)
			}
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, importNotes: ['x'.repeat(301)] }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, importNotes: ['   '] }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, servings: 2.5 }
		},
		{
			type: 'meal.upsert',
			meal: {
				id: 'fractional-meal',
				date: '2026-10-24',
				slot: 'Dinner',
				recipeId: baseRecipe.id,
				servings: 1.5
			}
		},
		{
			type: 'pantry.upsert',
			item: { id: 'blank-unit', name: 'Flour', quantity: 1, unit: '', category: 'Baking' }
		},
		{
			type: 'pantry.upsert',
			item: { id: 'space-unit', name: 'Flour', quantity: 1, unit: '   ', category: 'Baking' }
		},
		{
			type: 'pantry.upsert',
			item: { id: 'blank-cat', name: 'Flour', quantity: 1, unit: 'kg', category: '' }
		},
		{
			type: 'pantry.upsert',
			item: { id: 'space-cat', name: 'Flour', quantity: 1, unit: 'kg', category: '   ' }
		},
		{
			type: 'pantry.upsert',
			item: {
				id: 'long-cat',
				name: 'Flour',
				quantity: 1,
				unit: 'kg',
				category: 'x'.repeat(101)
			}
		}
	]) {
		assert.equal(
			ButlerCommandSchema.safeParse(invalid).success,
			false,
			`Expected invalid command to fail: ${JSON.stringify(invalid)}`
		);
	}
});

test('Butler recipe.upsert maps plain-text source to sourceName, preserves omitted attribution, and rejects unsafe URL schemes', async () => {
	process.env.FLAVORITHM_DB_PATH = ':memory:';
	const { validateAppState } = await import('#lib/server/db.ts');
	const { sanitizeKitchenState } = await import('#lib/guest-storage.ts');
	const now = new Date('2026-11-29T12:00:00Z');
	const current = createInitialState();
	const baseRecipe = structuredClone(current.recipes[0]);

	// 1. Plain-text source in recipe.upsert maps to sourceName while leaving source undefined.
	const plainTextResult = applyButlerCommands(
		current,
		[
			{
				type: 'recipe.upsert',
				recipe: {
					...baseRecipe,
					id: 'grandma-pie',
					title: 'Apple Pie',
					source: 'Grandma’s handwritten recipe card'
				}
			}
		],
		now
	);
	const savedPie = plainTextResult.state.recipes.find((item) => item.id === 'grandma-pie')!;
	assert.equal(savedPie.source, undefined);
	assert.equal('source' in savedPie, false);
	assert.equal(savedPie.sourceName, 'Grandma’s handwritten recipe card');
	assert.ok(validateAppState(plainTextResult.state));
	assert.equal(
		sanitizeKitchenState(plainTextResult.state).recipes.find((r) => r.id === 'grandma-pie')
			?.sourceName,
		'Grandma’s handwritten recipe card'
	);

	// 2. Valid public HTTPS URL stays in source, and subsequent edits omitting source/sourceName preserve both.
	const withBoth = applyButlerCommands(
		plainTextResult.state,
		[
			{
				type: 'recipe.upsert',
				recipe: {
					...savedPie,
					source: 'https://www.seriouseats.com/apple-pie-recipe',
					sourceName: 'Grandma & Serious Eats'
				}
			}
		],
		now
	).state;
	const omittedEdit = structuredClone(withBoth.recipes.find((item) => item.id === 'grandma-pie')!);
	delete omittedEdit.source;
	delete omittedEdit.sourceName;
	omittedEdit.servings = 8;
	const afterOmittedEdit = applyButlerCommands(
		withBoth,
		[{ type: 'recipe.upsert', recipe: omittedEdit }],
		now
	).state;
	const editedPie = afterOmittedEdit.recipes.find((item) => item.id === 'grandma-pie')!;
	assert.equal(editedPie.servings, 8);
	assert.equal(editedPie.source, 'https://www.seriouseats.com/apple-pie-recipe');
	assert.equal(editedPie.sourceName, 'Grandma & Serious Eats');
	assert.ok(validateAppState(afterOmittedEdit));

	// 3. Unsafe URL schemes and credentialed URLs fail ButlerCommandSchema.
	for (const unsafeSource of [
		'javascript:alert(1)',
		'JavaScript:alert(document.cookie)',
		'java\nscript:alert(1)',
		'data:text/html,<svg onload=alert(1)>',
		'vbscript:msgbox(1)',
		'http://insecure.example/recipe',
		'file:///etc/passwd',
		'ftp://files.example/recipe.txt',
		'//evil.example/recipe',
		'https://user:pass@recipes.example/pie'
	]) {
		assert.equal(
			ButlerCommandSchema.safeParse({
				type: 'recipe.upsert',
				recipe: { ...baseRecipe, id: 'bad', source: unsafeSource }
			}).success,
			false,
			`expected ButlerCommandSchema to reject ${unsafeSource}`
		);
	}
	assert.doesNotThrow(() => z.toJSONSchema(ButlerResponseSchema));
});

test('butler schemas and commands preserve shopping categories, maintain pantry restock baselines, promote sample shopping edits, and retain scoped restock floors on deletion', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	const current = createInitialState();
	const targetRecipe = current.recipes[0];
	targetRecipe.servings = 2;
	targetRecipe.ingredients = [{ name: 'chickpeas', quantity: 2, unit: 'can (15 oz)' }];
	current.pantry = [];
	current.meals = [];
	current.shopping = [
		{
			id: 'sample-oil',
			name: 'olive oil',
			quantity: 4,
			unit: 'tbsp',
			checked: false,
			category: 'Oils & condiments',
			sample: true
		},
		{
			id: 'scoped-beans',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can (15 oz)',
			checked: false,
			category: 'Canned goods',
			sourceKey: `recipe:${targetRecipe.id}`,
			restockQuantity: 1,
			restockUnit: 'can (15 oz)'
		}
	];

	const parsedShopping = ButlerCommandSchema.safeParse({
		type: 'shopping.upsert',
		item: current.shopping[1]
	});
	assert.equal(parsedShopping.success, true);

	const afterUpserts = applyButlerCommands(
		current,
		[
			{
				type: 'pantry.upsert',
				item: { id: 'p-pasta', name: 'pasta', quantity: 500, unit: 'g', category: 'Grains' }
			},
			{
				type: 'pantry.upsert',
				item: { id: 'p-pasta', name: 'pasta', quantity: 0, unit: 'g', category: 'Grains' }
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'sample-oil',
					name: 'olive oil',
					quantity: 8,
					unit: 'tbsp',
					checked: true,
					category: 'Oils & condiments',
					sample: true
				}
			},
			{ type: 'recipe.delete', id: targetRecipe.id }
		],
		now
	).state;

	const depletedPasta = afterUpserts.pantry.find((item) => item.id === 'p-pasta');
	assert.equal(depletedPasta?.quantity, 0);
	assert.equal(depletedPasta?.restockQuantity, 500);

	const editedOil = afterUpserts.shopping.find((item) => item.id === 'sample-oil');
	assert.equal(editedOil?.category, 'Oils & condiments');
	assert.equal(editedOil?.sample, undefined);

	const unscopedBeans = afterUpserts.shopping.find((item) => item.id === 'scoped-beans');
	assert.deepEqual(unscopedBeans, {
		id: 'scoped-beans',
		name: 'chickpeas',
		quantity: 1,
		unit: 'can (15 oz)',
		checked: false,
		category: 'Canned goods'
	});
});

test('recipe.duplicate and recipe.share validate existing IDs and serving bounds and emit effects without mutating kitchen state', () => {
	const current = createInitialState();
	const snapshot = structuredClone(current);
	const savedTarget = current.recipes[0];
	const unsavedTarget = {
		...structuredClone(current.recipes[1]),
		id: 'unsaved-dish',
		saved: false
	};
	current.recipes.push(unsavedTarget);
	const withUnsavedSnapshot = structuredClone(current);

	const result = applyButlerCommands(current, [
		{ type: 'recipe.duplicate', id: savedTarget.id, servings: 6 },
		{ type: 'recipe.share', id: unsavedTarget.id, servings: 3 },
		{ type: 'recipe.share', id: savedTarget.id }
	]);
	assert.deepEqual(result.state, withUnsavedSnapshot);
	assert.deepEqual(current, withUnsavedSnapshot);
	assert.deepEqual(result.effects, [
		{ type: 'recipe.duplicate', id: savedTarget.id, servings: 6 },
		{ type: 'recipe.share', id: unsavedTarget.id, servings: 3 },
		{ type: 'recipe.share', id: savedTarget.id }
	]);

	// Missing recipe IDs and invalid serving counts fail validation atomically
	assert.throws(() =>
		applyButlerCommands(snapshot, [{ type: 'recipe.duplicate', id: 'missing-recipe' }])
	);
	assert.throws(() =>
		applyButlerCommands(snapshot, [{ type: 'recipe.share', id: 'missing-recipe' }])
	);
	for (const invalidServings of [0, -2, 2.5, 10_001, Number.NaN]) {
		assert.equal(
			ButlerCommandSchema.safeParse({
				type: 'recipe.duplicate',
				id: savedTarget.id,
				servings: invalidServings
			}).success,
			false
		);
		assert.equal(
			ButlerCommandSchema.safeParse({
				type: 'recipe.share',
				id: savedTarget.id,
				servings: invalidServings
			}).success,
			false
		);
	}
});

test('preferences.update writes and clears recipes[].rating while preserving sibling ratings and recipe edits', () => {
	const current = createInitialState();
	const firstId = current.recipes[0].id;
	const secondId = current.recipes[1].id;

	const ratedFirst = applyButlerCommands(current, [
		{ type: 'preferences.update', preferences: { ratings: { [firstId]: 5 } } }
	]).state;
	assert.equal(ratedFirst.recipes.find((r) => r.id === firstId)?.rating, 5);
	assert.equal(ratedFirst.preferences.ratings?.[firstId], 5);

	const ratedSecond = applyButlerCommands(ratedFirst, [
		{
			type: 'preferences.update',
			preferences: { diet: 'vegetarian', ratings: { [secondId]: 4 } }
		}
	]).state;
	assert.equal(ratedSecond.preferences.diet, 'vegetarian');
	assert.equal(ratedSecond.recipes.find((r) => r.id === firstId)?.rating, 5);
	assert.equal(ratedSecond.recipes.find((r) => r.id === secondId)?.rating, 4);
	assert.deepEqual(ratedSecond.preferences.ratings, { [firstId]: 5, [secondId]: 4 });

	// Editing a rated recipe without specifying rating keeps its existing rating
	const targetRecipe = structuredClone(ratedSecond.recipes.find((r) => r.id === secondId)!);
	delete targetRecipe.rating;
	targetRecipe.description = 'Updated notes';
	const afterEdit = applyButlerCommands(ratedSecond, [
		{ type: 'recipe.upsert', recipe: targetRecipe }
	]).state;
	assert.equal(afterEdit.recipes.find((r) => r.id === secondId)?.rating, 4);
	assert.equal(afterEdit.preferences.ratings?.[secondId], 4);

	// Score 0 clears the rating from both recipes[] and preferences.ratings
	const afterClear = applyButlerCommands(afterEdit, [
		{ type: 'preferences.update', preferences: { ratings: { [firstId]: 0 } } }
	]).state;
	const clearedRecipe = afterClear.recipes.find((r) => r.id === firstId)!;
	assert.equal(clearedRecipe.rating, undefined);
	assert.equal('rating' in clearedRecipe, false);
	assert.equal(firstId in (afterClear.preferences.ratings ?? {}), false);
	assert.equal(afterClear.recipes.find((r) => r.id === secondId)?.rating, 4);
	assert.deepEqual(afterClear.preferences.ratings, { [secondId]: 4 });

	// Batch ordering where preferences.update precedes recipe.upsert for a new recipe also applies rating
	const newRecipe = {
		...structuredClone(current.recipes[0]),
		id: 'new-braise',
		title: 'Braised Lentils'
	};
	delete newRecipe.rating;
	const batchRated = applyButlerCommands(afterClear, [
		{ type: 'preferences.update', preferences: { ratings: { 'new-braise': 5 } } },
		{ type: 'recipe.upsert', recipe: newRecipe }
	]).state;
	assert.equal(batchRated.recipes.find((r) => r.id === 'new-braise')?.rating, 5);
	assert.equal(batchRated.preferences.ratings?.['new-braise'], 5);

	// Positive rating targeting a nonexistent recipe ID is ignored without leaving an orphan key
	const ignoredMissing = applyButlerCommands(afterClear, [
		{ type: 'preferences.update', preferences: { ratings: { 'missing-recipe': 5 } } }
	]).state;
	assert.equal('missing-recipe' in (ignoredMissing.preferences.ratings ?? {}), false);
	assert.deepEqual(ignoredMissing.preferences.ratings, { [secondId]: 4 });
});

test('meal.complete with deductPantry true refreshes newly scheduled weeks regardless of command order', () => {
	const base = createInitialState();
	const now = new Date('2026-10-23T18:00:00Z');
	base.meals = [
		{
			id: 'tonight-beans',
			date: '2026-10-23',
			slot: 'Dinner',
			recipeId: 'tomato-butter-beans',
			servings: 2
		}
	];
	base.shopping = [];

	const nextWeekMeal = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'monday-beans',
			date: '2026-10-26',
			slot: 'Dinner' as const,
			recipeId: 'tomato-butter-beans',
			servings: 2
		}
	};
	const completeTonight = {
		type: 'meal.complete' as const,
		id: 'tonight-beans',
		deductPantry: true,
		leftoverServings: 0
	};

	const upsertThenComplete = applyButlerCommands(base, [nextWeekMeal, completeTonight], now).state;
	const completeThenUpsert = applyButlerCommands(base, [completeTonight, nextWeekMeal], now).state;
	assert.deepEqual(upsertThenComplete.shopping, completeThenUpsert.shopping);
	assert.ok(
		upsertThenComplete.shopping.some(
			(item) => item.sourceKey === 'week:2026-10-26' && item.name === 'baby spinach'
		)
	);
});

test('shopping.generate validates custom date ranges (1..31 days), preserves JSON Schema compatibility, and reconciles range:* scopes', () => {
	// Schema validation boundaries
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-10-24',
			endDate: '2026-10-29'
		}).success,
		true
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-10-24',
			endDate: '2026-10-24'
		}).success,
		true
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-10-01',
			endDate: '2026-10-31'
		}).success,
		true
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			weekStart: '2026-10-19'
		}).success,
		true
	);
	assert.equal(ButlerCommandSchema.safeParse({ type: 'shopping.generate' }).success, true);

	// Invalid spans, partial dates, invalid calendar dates, and mixed weekStart + startDate/endDate
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-10-25',
			endDate: '2026-10-24'
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-10-01',
			endDate: '2026-11-01'
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-10-24'
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			endDate: '2026-10-29'
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			weekStart: '2026-10-19',
			startDate: '2026-10-24',
			endDate: '2026-10-29'
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.generate',
			startDate: '2026-02-30',
			endDate: '2026-03-02'
		}).success,
		false
	);

	// Provider JSON Schema compatibility
	const jsonSchema = z.toJSONSchema(ButlerResponseSchema) as Record<string, any>;
	const variants: Record<string, any>[] =
		jsonSchema.properties?.commands?.items?.oneOf ??
		jsonSchema.properties?.commands?.items?.anyOf ??
		[];
	const shoppingGenerateVariant = variants.find(
		(variant) => variant.properties?.type?.const === 'shopping.generate'
	);
	assert.ok(shoppingGenerateVariant);
	assert.equal(shoppingGenerateVariant.additionalProperties, false);
	assert.ok(shoppingGenerateVariant.properties.weekStart);
	assert.ok(shoppingGenerateVariant.properties.startDate);
	assert.ok(shoppingGenerateVariant.properties.endDate);

	// Cross-week Saturday-through-Thursday Butler generation deducts pantry stock once
	const saturdayNow = new Date(2026, 9, 24, 12, 0, 0); // Local 2026-10-24
	const current = createInitialState();
	const recipe = current.recipes[0];
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'carrot', quantity: 3, unit: 'each' }];
	current.pantry = [
		{ id: 'p-carrot', name: 'carrot', quantity: 2, unit: 'each', category: 'Produce' }
	];
	current.meals = [
		{ id: 'tue-skipped', date: '2026-10-20', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'sat-dinner', date: '2026-10-24', slot: 'Dinner', recipeId: recipe.id, servings: 2 },
		{ id: 'thu-dinner', date: '2026-10-29', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	current.shopping = [];

	assert.throws(() =>
		applyButlerCommands(
			current,
			[{ type: 'shopping.generate', startDate: '2026-10-01', endDate: '2026-11-01' }],
			saturdayNow
		)
	);
	assert.throws(() =>
		applyButlerCommands(
			current,
			[{ type: 'shopping.generate', startDate: '2026-10-29', endDate: '2026-10-24' }],
			saturdayNow
		)
	);

	const crossWeek = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-29' }],
		saturdayNow
	).state;
	assert.equal(crossWeek.shopping.length, 1);
	assert.equal(crossWeek.shopping[0].sourceKey, 'range:2026-10-24..2026-10-29');
	assert.equal(crossWeek.shopping[0].quantity, 4); // (3 + 3) - 2 = 4

	// Default omitted-date shopping.generate when no unchecked custom range exists consolidates uncompleted meals from today onward (2026-10-24..2026-10-29), excluding Tuesday
	const defaultToday = applyButlerCommands(
		current,
		[{ type: 'shopping.generate' }],
		saturdayNow
	).state;
	assert.equal(defaultToday.shopping.length, 1);
	assert.equal(defaultToday.shopping[0].sourceKey, 'range:2026-10-24..2026-10-29');
	assert.equal(defaultToday.shopping[0].quantity, 4); // (3 + 3) - 2 = 4 (tue-skipped excluded!)

	// shopping.delete on a checked range:* row reconciles the range scope
	const checkedItem = { ...crossWeek.shopping[0], quantity: 2, checked: true };
	const withChecked = applyButlerCommands(
		{ ...crossWeek, shopping: [checkedItem] },
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-29' }],
		saturdayNow
	).state;
	assert.equal(withChecked.shopping.find((i) => !i.checked)?.quantity, 2);
	const afterCheckedDelete = applyButlerCommands(
		withChecked,
		[{ type: 'shopping.delete', id: checkedItem.id }],
		saturdayNow
	).state;
	assert.equal(afterCheckedDelete.shopping.find((i) => !i.checked)?.quantity, 4);

	// recipe.complete with deductPantry: true refreshes active range:* scopes
	const afterSpontaneousCook = applyButlerCommands(
		crossWeek,
		[{ type: 'recipe.complete', id: recipe.id, servings: 2, deductPantry: true }],
		saturdayNow
	).state;
	assert.equal(afterSpontaneousCook.pantry[0].quantity, 0);
	assert.equal(
		afterSpontaneousCook.shopping.find((i) => i.sourceKey === 'range:2026-10-24..2026-10-29')
			?.quantity,
		6
	);

	// Explicit shopping.generate replaces overlapping meal-plan rows while preserving checked purchases, recipe scopes, manual items, and historical scopes; moving a meal out of the active range clears its stale rows without creating an overlapping week.
	const overlapping = applyButlerCommands(
		{
			...crossWeek,
			shopping: [
				...crossWeek.shopping,
				{
					id: 'hist-checked',
					name: 'olive oil',
					quantity: 1,
					unit: 'bottle',
					checked: true,
					sourceKey: 'range:2026-10-01..2026-10-05'
				},
				{
					id: 'recipe-carrot',
					name: 'carrot',
					quantity: 1,
					unit: 'each',
					checked: false,
					sourceKey: `recipe:${recipe.id}`
				},
				{
					id: 'restock-flour',
					name: 'flour',
					quantity: 1,
					unit: 'bag',
					checked: false
				}
			]
		},
		[{ type: 'shopping.generate', startDate: '2026-10-23', endDate: '2026-10-26' }],
		saturdayNow
	).state;
	assert.equal(
		overlapping.shopping.some((i) => i.sourceKey === 'range:2026-10-24..2026-10-29'),
		false
	);
	assert.equal(
		overlapping.shopping.find((i) => i.sourceKey === 'range:2026-10-23..2026-10-26' && !i.checked)
			?.quantity,
		1
	);
	assert.equal(
		overlapping.shopping.find((i) => i.sourceKey === `recipe:${recipe.id}`)?.quantity,
		1
	);

	// Moving sat-dinner out of the active range:2026-10-23..2026-10-26 while it is still unchecked clears its unchecked row without synthesizing week:*
	const movedSatOut = applyButlerCommands(
		overlapping,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'sat-dinner',
					date: '2026-10-31',
					slot: 'Dinner',
					recipeId: recipe.id,
					servings: 2
				}
			}
		],
		saturdayNow
	).state;
	// sat-dinner moved out of range:2026-10-23..2026-10-26 to uncovered 2026-10-31:
	// - range:2026-10-23..2026-10-26 now has 0 meals -> unchecked row cleared
	// - checked historical purchase, recipe:* item, and unscoped restock item remain intact
	assert.equal(
		movedSatOut.shopping.some((i) => i.sourceKey === 'range:2026-10-23..2026-10-26'),
		false
	);
	assert.equal(
		movedSatOut.shopping.some((i) => i.sourceKey?.startsWith('week:')),
		false
	);
	assert.equal(
		movedSatOut.shopping.some((i) => i.id === 'hist-checked' && i.checked),
		true
	);
	assert.equal(
		movedSatOut.shopping.some(
			(i) => i.id === 'recipe-carrot' && i.sourceKey === `recipe:${recipe.id}`
		),
		true
	);
	assert.equal(
		movedSatOut.shopping.some((i) => i.id === 'restock-flour' && !i.sourceKey),
		true
	);
});

test('RecipeDetail Ask Basil button and ButlerChat pinned recipe banner render accessible mobile-sized controls', async () => {
	const svelte = await import('svelte');
	const { render } = await import('svelte/server');
	const butlerActionsMod = await import('../src/lib/butler-actions.ts');
	const {
		compileSvelteServer,
		componentModule,
		createPageModulePreset,
		loadSvelteServerComponent,
		noopComponentModule,
		readRepoFile
	} = await import('./helpers/svelte-vm-registry.ts');

	const baseSsrAllowlist = createPageModulePreset(
		{
			svelte,
			'#lib/butler-actions.ts': butlerActionsMod,
			'./BasilAvatar.svelte': noopComponentModule,
			'./ChatMarkdown.svelte': noopComponentModule,
			'./StatusRegion.svelte': noopComponentModule
		},
		{ mode: 'server' }
	);

	function compileSsrComponent(filePath: string, modOverrides: Record<string, unknown> = {}) {
		const source = readRepoFile(filePath);
		const Component = loadSvelteServerComponent(
			compileSvelteServer(source, filePath),
			{
				...baseSsrAllowlist,
				...modOverrides
			},
			{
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
				RangeError,
				Promise,
				URL,
				crypto,
				console,
				setTimeout,
				clearTimeout,
				localStorage: {
					getItem: () => null,
					setItem: () => {},
					removeItem: () => {},
					clear: () => {}
				},
				window: { matchMedia: () => ({ matches: true }), innerHeight: 800 }
			},
			filePath
		);
		return { Component, source };
	}

	const kitchen = createInitialState();
	const recipe = structuredClone(kitchen.recipes[0]);
	recipe.title = 'Lemony chickpea orzo with spinach';

	const { Component: DialogCloseButtonServer } = compileSsrComponent(
		'src/lib/components/DialogCloseButton.svelte'
	);
	const { Component: ToggleButtonServer } = compileSsrComponent(
		'src/lib/components/ToggleButton.svelte'
	);
	const { Component: ModalDialogServer } = compileSsrComponent(
		'src/lib/components/ModalDialog.svelte',
		{
			'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButtonServer)
		}
	);
	const { Component: RecipeDetailServer, source: detailSource } = compileSsrComponent(
		'src/lib/components/RecipeDetail.svelte',
		{
			'#lib/components/ModalDialog.svelte': componentModule(ModalDialogServer)
		}
	);
	const detailHtml = render(RecipeDetailServer, {
		props: {
			recipe,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			onaskbasil: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false,
			initialServings: 6
		}
	}).body;
	assert.match(
		detailHtml,
		/<button[^>]*type="button"[^>]*class="secondary recipe-manage-button[^"]*"[^>]*>[\s\S]*?Ask Basil<\/button>/
	);
	assert.match(detailSource, /\.recipe-manage-button\s*\{[\s\S]*?min-height:\s*44px;/);

	const { Component: ButlerChatServer, source: chatSource } = compileSsrComponent(
		'src/lib/components/ButlerChat.svelte',
		{
			'#lib/components/DialogCloseButton.svelte': {
				__esModule: true,
				default: DialogCloseButtonServer
			},
			'#lib/components/ToggleButton.svelte': {
				__esModule: true,
				default: ToggleButtonServer
			}
		}
	);
	const pinnedChatHtml = render(ButlerChatServer, {
		props: {
			kitchen,
			owner: 'user-1:house-1',
			open: true,
			activeRecipe: recipe,
			request: async () => ({ reply: 'At once.', commands: [] }),
			apply: () => snapshotButlerKitchen(kitchen)
		}
	}).body;
	assert.match(
		pinnedChatHtml,
		/class="butler-context-bar[^"]*"[^>]*role="region"[^>]*aria-label="Pinned recipe"/
	);
	assert.match(pinnedChatHtml, /Lemony chickpea orzo with spinach/);
	assert.match(pinnedChatHtml, />Return to recipe<\/button>/);
	assert.match(pinnedChatHtml, />Clear context<\/button>/);
	assert.match(
		chatSource,
		/@media\s*\(max-width:\s*640px\)[\s\S]*?\.butler-context-return,\s*\.butler-context-clear\s*\{\s*min-width:\s*44px;\s*min-height:\s*44px;/
	);
	assert.match(
		chatSource,
		/@media\s*\(pointer:\s*coarse\)[\s\S]*?\.butler-context-return,\s*\.butler-context-clear\s*\{\s*min-width:\s*44px;\s*min-height:\s*44px;/
	);

	const unpinnedChatHtml = render(ButlerChatServer, {
		props: {
			kitchen,
			owner: 'user-1:house-1',
			open: true,
			activeRecipe: null,
			request: async () => ({ reply: 'At once.', commands: [] }),
			apply: () => snapshotButlerKitchen(kitchen)
		}
	}).body;
	assert.doesNotMatch(unpinnedChatHtml, /butler-context-bar/);
});

test('+page.svelte Ask Basil handoff pins recipe context, preserves single-dialog state, applies adaptations, and clears on lifecycle resets', async () => {
	const svelte = await import('svelte');
	const statusMod = await import('../src/lib/status.ts');
	const {
		compileSvelteClientScript,
		createPageModulePreset,
		injectScriptHook,
		loadSvelteClientComponent,
		makeMemoryStorage,
		readRepoFile,
		svelteClient
	} = await import('./helpers/svelte-vm-registry.ts');

	const hookedPageSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onButlerPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: typeof kitchen) { kitchen = v; },
		get user() { return user; },
		set user(v: typeof user) { user = v; },
		get modal() { return modal; },
		set modal(v: string) { modal = v; },
		get apiKey() { return apiKey; },
		set apiKey(v: string) { apiKey = v; },
		get selected() { return selected; },
		set selected(v: typeof selected) { selectedId = v?.id ?? null; },
		get selectedMealServings() { return selectedMealServings; },
		set selectedMealServings(v: number | undefined) { selectedMealServings = v; },
		get selectedDetailTab() { return selectedDetailTab; },
		set selectedDetailTab(v: 'recipe' | 'nutrition') { selectedDetailTab = v; },
		get editingRecipe() { return editingRecipe; },
		get busy() { return busy; },
		get nutritionBusy() { return nutritionBusy; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(v: boolean) { butlerOpen = v; },
		get pinnedButlerRecipeId() { return pinnedButlerRecipeId; },
		get resumeSelectedServings() { return resumeSelectedServings; },
		get activeButlerRecipe() { return activeButlerRecipe; },
		get cookingSteps() { return cookingSteps; },
		set cookingSteps(v: Record<string, number[]>) { cookingSteps = v; },
		set recipeToDelete(v: typeof recipeToDelete) { recipeToDeleteId = v?.id ?? null; },
		set deletePassword(v: string) { deletePassword = v; },
		setButlerChat(v: any) { butlerChat = v; },
		askBasilFromRecipe,
		restorePinnedButlerRecipe,
		clearPinnedButlerRecipe,
		refreshNutrition,
		handleWindowKeydown,
		askButler,
		applyButler,
		closeDialog,
		finishSettings,
		clearHouseholdViewState,
		confirmDeleteRecipe,
		logout,
		deleteAccount
	});
`,
		'src/routes/+page.svelte'
	);

	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

	const aiPayloads: Array<Record<string, any>> = [];
	let abortedSignals = 0;
	let holdNextNutritionRequest = false;
	let api: any;
	const storage = makeMemoryStorage();

	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({ svelte }),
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
			RangeError,
			DOMException,
			AbortController,
			CSS: { escape: (value: string) => value },
			File,
			Blob,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: storage,
			navigator: { onLine: true },
			document: { getElementById: () => null, querySelector: () => null },
			window: {
				location: { assign: () => {}, reload: () => {} },
				scrollTo: () => {},
				matchMedia: () => ({
					matches: false,
					addEventListener: () => {},
					removeEventListener: () => {}
				})
			},
			fetch: async (input: string | URL | Request, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith('/api/ai')) {
					const parsed = JSON.parse(String(init?.body ?? '{}'));
					if (parsed.action === 'nutrition' && holdNextNutritionRequest) {
						holdNextNutritionRequest = false;
						return await new Promise<Response>((_, reject) => {
							init?.signal?.addEventListener(
								'abort',
								() => {
									abortedSignals += 1;
									reject(new DOMException('Aborted', 'AbortError'));
								},
								{ once: true }
							);
						});
					}
					aiPayloads.push(parsed);
					return new Response(
						JSON.stringify({
							reply: 'Use oat cream in step 2, Master Ada.',
							commands: []
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (url.startsWith('/api/auth')) {
					return new Response(
						JSON.stringify({ ok: true, user: api?.user ?? null, authMode: 'local' }),
						{
							status: 200,
							headers: { 'content-type': 'application/json' }
						}
					);
				}
				if (url.endsWith('/api/state')) {
					return new Response(JSON.stringify({ state: api?.kitchen ?? null }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						ok: true,
						providers: [],
						accounts: [],
						configured: false,
						mode: 'unavailable'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			},
			__onButlerPageInit: (instance: any) => {
				api = instance;
			}
		},
		label: 'src/routes/+page.svelte'
	});

	const dispose = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});

	try {
		api.setButlerChat({
			close: async (options?: { restoreRecipe?: boolean }) => {
				api.butlerOpen = false;
				if (options?.restoreRecipe !== false) api.restorePinnedButlerRecipe();
			},
			reopen: async () => {
				api.butlerOpen = true;
			}
		});

		const user = {
			id: 'user-ada',
			householdId: 'house-ada',
			name: 'Ada',
			email: 'ada@example.test'
		};
		api.user = user;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';

		const initialPlain = createInitialState();
		const baseRecipe = structuredClone(initialPlain.recipes[0]);
		baseRecipe.id = 'lemony-chickpea-orzo';
		baseRecipe.title = 'Lemony chickpea orzo with spinach';
		baseRecipe.servings = 4;
		baseRecipe.saved = true;
		const secondRecipe = structuredClone(initialPlain.recipes[1]);
		api.kitchen.recipes = [baseRecipe, secondRecipe];

		// 1. Handoff from RecipeDetail -> ButlerChat with scaled servings and completed steps
		const sessionKey = `${user.id}:${user.householdId}:${baseRecipe.id}`;
		api.selected = baseRecipe;
		api.selectedMealServings = undefined;
		api.selectedDetailTab = 'recipe';
		api.cookingSteps[sessionKey] = [0, 1];

		api.askBasilFromRecipe(baseRecipe, 6);
		await Promise.resolve();
		assert.equal(api.selected, null, 'selected must clear so only ButlerChat focusTrap runs');
		assert.equal(api.butlerOpen, true);
		assert.equal(api.pinnedButlerRecipeId, 'lemony-chickpea-orzo');
		assert.equal(api.resumeSelectedServings, 6);
		assert.equal(api.activeButlerRecipe?.title, 'Lemony chickpea orzo with spinach');

		// askButler includes selectedRecipeId from pinned recipe
		await api.askButler('What dairy-free substitute works in step 2?', []);
		assert.equal(aiPayloads.length, 1);
		const sentContext = JSON.parse(aiPayloads[0].context);
		assert.equal(sentContext.selectedRecipeId, 'lemony-chickpea-orzo');

		// Applying a recipe.upsert adaptation updates activeButlerRecipe and restores updated RecipeDetail on close
		const snapshotBeforeApply = snapshotButlerKitchen(api.kitchen);
		const adaptedRecipe = {
			...baseRecipe,
			tags: [...baseRecipe.tags, 'Vegan'],
			ingredients: [
				...baseRecipe.ingredients,
				{ name: 'nutritional yeast', quantity: 2, unit: 'tbsp' }
			]
		};
		api.applyButler([{ type: 'recipe.upsert', recipe: adaptedRecipe }], snapshotBeforeApply);
		assert.ok(api.activeButlerRecipe?.ingredients.some((i: any) => i.name === 'nutritional yeast'));

		// Closing ButlerChat restores updated recipe, scaled servings (6), and completedSteps ([0, 1])
		await Promise.resolve(); // no-op tick boundary
		api.butlerOpen = false;
		api.restorePinnedButlerRecipe();
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(api.selected?.id, 'lemony-chickpea-orzo');
		assert.ok(api.selected?.ingredients.some((i: any) => i.name === 'nutritional yeast'));
		assert.equal(api.selectedMealServings, 6);
		assert.deepEqual(api.cookingSteps[sessionKey], [0, 1]);

		// 1b. In-flight RecipeDetail nutrition AI request (#127/#222) cancels cleanly on Ask Basil handoff, and Escape (#151) restores RecipeDetail
		holdNextNutritionRequest = true;
		const pendingNutrition = api.refreshNutrition();
		await Promise.resolve();
		await Promise.resolve();
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.busy, false);
		api.askBasilFromRecipe(api.selected, 6);
		await pendingNutrition;
		assert.equal(abortedSignals, 1);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.busy, false);
		assert.equal(api.selected, null);
		assert.equal(api.butlerOpen, true);
		assert.equal(api.pinnedButlerRecipeId, 'lemony-chickpea-orzo');

		api.handleWindowKeydown({ key: 'Escape', defaultPrevented: false } as KeyboardEvent);
		await Promise.resolve();
		assert.equal(api.butlerOpen, false);
		assert.equal(api.selected?.id, 'lemony-chickpea-orzo');
		assert.equal(api.selectedMealServings, 6);
		assert.equal(api.selectedDetailTab, 'nutrition');
		api.selectedDetailTab = 'recipe';

		// 2. Clear context control unpins recipe so askButler omits selectedRecipeId and closing does not reopen RecipeDetail
		api.askBasilFromRecipe(api.selected, 6);
		assert.equal(api.pinnedButlerRecipeId, 'lemony-chickpea-orzo');
		api.clearPinnedButlerRecipe();
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(api.activeButlerRecipe, null);
		await api.askButler('Suggest a quick dessert.', []);
		assert.equal(JSON.parse(aiPayloads[1].context).selectedRecipeId, undefined);
		api.restorePinnedButlerRecipe();
		assert.equal(api.selected, null);

		// 3. needAI() failure on Ask Basil preserves restorable RecipeDetail across Settings dismissal and completion
		api.apiKey = '';
		api.selected = api.kitchen.recipes[0];
		api.selectedDetailTab = 'nutrition';
		api.askBasilFromRecipe(api.selected, 5);
		const setupRedirect = await api.askButler('Scale this for a dinner party.', []);
		assert.equal(setupRedirect, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.butlerOpen, false);
		assert.equal(api.selected, null);

		// Dismissing Settings without AI restores RecipeDetail with servings and tab intact
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'lemony-chickpea-orzo');
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');

		// Dismissing Settings via closeDialog even after connecting AI restores RecipeDetail without reopening ButlerChat
		api.askBasilFromRecipe(api.selected, 5);
		await api.askButler('Make this spicier.', []);
		assert.equal(api.modal, 'settings');
		api.apiKey = 'sk-connected-now';
		api.closeDialog();
		await Promise.resolve();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, false);
		assert.equal(api.selected?.id, 'lemony-chickpea-orzo');
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');

		// Confirming Settings AI setup via finishSettings reopens ButlerChat with pinned recipe still restorable on close
		api.apiKey = '';
		api.askBasilFromRecipe(api.selected, 5);
		await api.askButler('Make this spicier.', []);
		assert.equal(api.modal, 'settings');
		api.apiKey = 'sk-connected-now';
		api.finishSettings();
		await Promise.resolve();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, true);
		assert.equal(api.pinnedButlerRecipeId, 'lemony-chickpea-orzo');
		api.restorePinnedButlerRecipe();
		assert.equal(api.selected?.id, 'lemony-chickpea-orzo');
		assert.equal(api.selectedMealServings, 5);

		// 4. confirmDeleteRecipe clears pinnedButlerRecipeId only when the referenced recipe is deleted
		api.askBasilFromRecipe(api.kitchen.recipes[0], 4);
		api.recipeToDelete = secondRecipe;
		api.confirmDeleteRecipe();
		assert.equal(api.pinnedButlerRecipeId, 'lemony-chickpea-orzo');

		api.recipeToDelete = api.kitchen.recipes[0];
		api.confirmDeleteRecipe();
		assert.equal(api.pinnedButlerRecipeId, undefined);

		// 5. clearHouseholdViewState, logout, and deleteAccount clear pinnedButlerRecipeId
		const freshRecipe = structuredClone(secondRecipe);
		api.kitchen.recipes = [freshRecipe];
		api.askBasilFromRecipe(freshRecipe, 2);
		assert.equal(api.pinnedButlerRecipeId, freshRecipe.id);
		api.clearHouseholdViewState();
		assert.equal(api.pinnedButlerRecipeId, undefined);

		api.askBasilFromRecipe(freshRecipe, 2);
		await api.logout();
		assert.equal(api.pinnedButlerRecipeId, undefined);

		api.user = user;
		api.kitchen.recipes = [freshRecipe];
		api.askBasilFromRecipe(freshRecipe, 2);
		api.deletePassword = 'correct horse battery staple';
		await api.deleteAccount({ preventDefault: () => {} } as unknown as SubmitEvent);
		assert.equal(api.pinnedButlerRecipeId, undefined);
	} finally {
		dispose();
		statusMod.resetStatus();
	}
});

test('new Basil recipes bookmark by default unless saved is explicitly false, and adaptations preserve omitted metadata while honoring explicit flag changes', () => {
	const current = createInitialState();
	const baseTemplate = structuredClone(current.recipes[0]);
	delete baseTemplate.saved;
	delete baseTemplate.sampleSaved;
	delete baseTemplate.rating;
	delete baseTemplate.source;
	delete baseTemplate.importNotes;
	delete baseTemplate.hidden;

	// 1. New recipe with omitted saved defaults to saved: true
	const newDish = {
		...baseTemplate,
		id: 'basil-herb-gnocchi',
		title: 'Brown Butter Herb Gnocchi',
		provenance: 'ai-generated' as const
	};
	const afterNew = applyButlerCommands(current, [{ type: 'recipe.upsert', recipe: newDish }]).state;
	const savedNew = afterNew.recipes.find((item) => item.id === 'basil-herb-gnocchi');
	assert.ok(savedNew);
	assert.equal(savedNew.saved, true);
	assert.equal('hidden' in savedNew, false);
	assert.equal('rating' in savedNew, false);
	assert.equal('source' in savedNew, false);
	assert.equal('importNotes' in savedNew, false);

	// 2. New recipe with explicit saved: false remains unsaved
	const unsavedDraft = {
		...baseTemplate,
		id: 'basil-temp-broth',
		title: 'Quick Stock Study',
		saved: false
	};
	const afterUnsaved = applyButlerCommands(afterNew, [
		{ type: 'recipe.upsert', recipe: unsavedDraft }
	]).state;
	assert.equal(afterUnsaved.recipes.find((item) => item.id === 'basil-temp-broth')?.saved, false);

	// 3. Existing imported recipe keeps omitted saved, rating, source, importNotes, hidden, and provenance
	const importedId = 'imported-ragu';
	const withImported = applyButlerCommands(afterUnsaved, [
		{
			type: 'recipe.upsert',
			recipe: {
				...baseTemplate,
				id: importedId,
				title: 'Sunday Ragu',
				source: 'https://www.seriouseats.com/ragu-recipe',
				provenance: 'web-import',
				importNotes: ['Estimated 2 tbsp olive oil', 'Assumed whole peeled tomatoes'],
				rating: 5,
				saved: true,
				hidden: true
			}
		}
	]).state;

	const adaptedOmittingMetadata = {
		...baseTemplate,
		id: importedId,
		title: 'Sunday Ragu (2x Batch)',
		servings: baseTemplate.servings * 2
	};
	const afterAdapt = applyButlerCommands(withImported, [
		{ type: 'recipe.upsert', recipe: adaptedOmittingMetadata }
	]).state;
	const adapted = afterAdapt.recipes.find((item) => item.id === importedId);
	assert.ok(adapted);
	assert.equal(adapted.saved, true);
	assert.equal(adapted.rating, 5);
	assert.equal(afterAdapt.preferences.ratings?.[importedId], 5);
	assert.equal(adapted.source, 'https://www.seriouseats.com/ragu-recipe');
	assert.deepEqual(adapted.importNotes, [
		'Estimated 2 tbsp olive oil',
		'Assumed whole peeled tomatoes'
	]);
	assert.equal(adapted.hidden, true);
	assert.equal(adapted.provenance, 'web-import');

	// 4. Explicit saved or hidden changes update the target flag as requested
	const unhiddenAndUnsaved = applyButlerCommands(afterAdapt, [
		{
			type: 'recipe.upsert',
			recipe: {
				...adaptedOmittingMetadata,
				saved: false,
				hidden: false
			}
		}
	]).state;
	const toggled = unhiddenAndUnsaved.recipes.find((item) => item.id === importedId);
	assert.ok(toggled);
	assert.equal(toggled.saved, false);
	assert.equal(toggled.hidden, false);
	assert.equal(toggled.rating, 5);
	assert.equal(toggled.source, 'https://www.seriouseats.com/ragu-recipe');

	// 5. Setting rating: 0 in recipe.upsert clears the rating across recipe and preferences
	const clearedViaRecipe = applyButlerCommands(unhiddenAndUnsaved, [
		{
			type: 'recipe.upsert',
			recipe: {
				...adaptedOmittingMetadata,
				rating: 0
			}
		}
	]).state;
	const clearedRecipe = clearedViaRecipe.recipes.find((item) => item.id === importedId)!;
	assert.equal(clearedRecipe.rating, undefined);
	assert.equal('rating' in clearedRecipe, false);
	assert.equal('ratings' in clearedViaRecipe.preferences, false);
});

test('ButlerCommandSchema enforces public HTTPS source URLs and saved-recipe importNotes limits', () => {
	const baseRecipe = structuredClone(createInitialState().recipes[0]);
	delete baseRecipe.sampleSaved;

	// Valid public HTTPS source URL, empty string source, and trimmed 1..300 char importNotes (up to 30)
	const valid = ButlerCommandSchema.safeParse({
		type: 'recipe.upsert',
		recipe: {
			...baseRecipe,
			source: 'https://cooking.nytimes.com/recipes/1234-lemon-chicken',
			importNotes: ['  Assumed kosher salt  ', 'x'.repeat(300)]
		}
	});
	assert.equal(valid.success, true);
	if (valid.success && valid.data.type === 'recipe.upsert') {
		assert.deepEqual(valid.data.recipe.importNotes, ['Assumed kosher salt', 'x'.repeat(300)]);
	}
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, source: '' }
		}).success,
		true
	);

	// Invalid source URLs: http://, javascript:, credentials in URL, malformed URL, >4000 chars
	for (const badSource of [
		'http://example.com/recipe',
		'javascript:alert(1)',
		'https://user:pass@example.com/recipe',
		'https://[not-a-valid-url]',
		`https://example.com/${'a'.repeat(4000)}`
	]) {
		assert.equal(
			ButlerCommandSchema.safeParse({
				type: 'recipe.upsert',
				recipe: { ...baseRecipe, source: badSource }
			}).success,
			false,
			`Expected source "${badSource.slice(0, 40)}" to be rejected`
		);
	}

	// Invalid importNotes: whitespace-only item, >300 chars, >30 items
	for (const badNotes of [
		['   '],
		['x'.repeat(301)],
		Array.from({ length: 31 }, (_, i) => `Note ${i + 1}`)
	]) {
		assert.equal(
			ButlerCommandSchema.safeParse({
				type: 'recipe.upsert',
				recipe: { ...baseRecipe, importNotes: badNotes }
			}).success,
			false
		);
	}
});

test('Basil rating proposals preserve sibling ratings, update recipe stars, clear zero ratings, ignore unknown recipes, and sync cleanly with zero drift', async () => {
	const { preferenceSummary } = await import('../src/lib/domain.ts');
	const { isKitchenState } = await import('../src/lib/state-schema.ts');
	const { createKitchenSync } = await import('../src/lib/client-sync.ts');
	const { jsonEqual } = await import('../src/lib/offline-sync.ts');
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flavorithm-butler-sync-'));
	process.env.FLAVORITHM_DB_PATH ||= path.join(tempDir, 'flavorithm.db');
	const backend = await import('../src/lib/server/db.ts');

	try {
		const account = await backend.registerUser(
			`basil-sync-${Date.now()}`,
			`basil-sync-${Date.now()}@example.com`,
			'correct horse battery staple'
		);
		const initial = backend.getState(account.user)!;
		const initialEtag = backend.getStateEtag(account.user);
		const firstId = initial.recipes[0].id;
		const secondId = initial.recipes[1].id;

		// Seed an initial rating on first recipe
		const withInitialRating = applyButlerCommands(initial, [
			{ type: 'preferences.update', preferences: { ratings: { [firstId]: 4 } } }
		]).state;
		assert.equal(withInitialRating.recipes.find((r) => r.id === firstId)?.rating, 4);
		assert.deepEqual(withInitialRating.preferences.ratings, { [firstId]: 4 });

		// Apply a multi-step Basil workflow:
		// - new recipe (saved by default) + rating even when preferences.update precedes recipe.upsert
		// - adapt first recipe omitting metadata (preserves saved & 4-star rating)
		// - rate second recipe 5 stars while ignoring an unknown recipe ID
		const newRecipeTemplate = structuredClone(initial.recipes[0]);
		delete newRecipeTemplate.saved;
		delete newRecipeTemplate.sampleSaved;
		delete newRecipeTemplate.rating;
		const afterBasil = applyButlerCommands(withInitialRating, [
			{
				type: 'preferences.update',
				preferences: {
					ratings: {
						[secondId]: 5,
						'basil-saffron-pasta': 5,
						'ghost-unknown-recipe': 3
					}
				}
			},
			{
				type: 'recipe.upsert',
				recipe: {
					...newRecipeTemplate,
					id: 'basil-saffron-pasta',
					title: 'Saffron Tagliatelle',
					source: 'https://www.seriouseats.com/saffron-pasta',
					importNotes: ['Used 1 pinch saffron threads'],
					provenance: 'ai-generated'
				}
			},
			{
				type: 'recipe.upsert',
				recipe: {
					...newRecipeTemplate,
					id: firstId,
					servings: newRecipeTemplate.servings + 2
				}
			}
		]).state;

		assert.equal(isKitchenState(afterBasil), true);
		assert.equal(afterBasil.recipes.find((r) => r.id === 'basil-saffron-pasta')?.saved, true);
		assert.equal(afterBasil.recipes.find((r) => r.id === 'basil-saffron-pasta')?.rating, 5);
		assert.equal(afterBasil.recipes.find((r) => r.id === firstId)?.rating, 4);
		assert.equal(afterBasil.recipes.find((r) => r.id === secondId)?.rating, 5);
		assert.deepEqual(afterBasil.preferences.ratings, {
			[firstId]: 4,
			[secondId]: 5,
			'basil-saffron-pasta': 5
		});
		assert.equal('ghost-unknown-recipe' in (afterBasil.preferences.ratings ?? {}), false);

		const summary = preferenceSummary(afterBasil.recipes);
		assert.match(summary, /Ratings from 3 recipes so far/);
		assert.match(summary, /Well-liked: .*Saffron Tagliatelle/);

		// Drive client-sync against SQLite saveStateWithEtag + getState and verify reload has zero pending drift
		const storageMap = new Map<string, string>();
		const memoryStorage = {
			getItem: (key: string) => storageMap.get(key) ?? null,
			setItem: (key: string, value: string) => {
				storageMap.set(key, value);
			},
			removeItem: (key: string) => {
				storageMap.delete(key);
			},
			key: (index: number) => [...storageMap.keys()][index] ?? null,
			get length() {
				return storageMap.size;
			}
		};
		let liveState = structuredClone(initial);
		let latestStatus: any = null;
		const transport = (user: typeof account.user) => ({
			identity: { userId: user.id, householdId: user.householdId },
			get: async () => ({
				state: backend.getState(user)!,
				etag: backend.getStateEtag(user),
				userId: user.id,
				householdId: user.householdId
			}),
			put: async (next: typeof initial, etag: string | null) =>
				backend.saveStateWithEtag(user, next, {
					ifMatch: etag,
					ifNoneMatch: etag ? null : '*'
				})
		});

		const sync = createKitchenSync({
			storage: memoryStorage,
			getUser: () => account.user,
			getState: () => liveState,
			setState: (next) => {
				liveState = next;
			},
			onStatus: (status) => {
				latestStatus = status;
			},
			transport
		});

		sync.initialize(account.user, initial, initialEtag);
		liveState = structuredClone(afterBasil);
		sync.stage(liveState);
		await sync.sync();
		assert.equal(latestStatus?.pending, false);
		assert.equal(latestStatus?.conflicts.length, 0);
		assert.equal(latestStatus?.error, '');

		// Simulate fresh page reload with new sync controller against persisted storage + server
		sync.clearContext();
		const serverReloaded = backend.getState(account.user)!;
		const serverReloadedEtag = backend.getStateEtag(account.user);
		let reloadedState = createInitialState();
		let reloadStatus: any = null;
		const reloadedSync = createKitchenSync({
			storage: memoryStorage,
			getUser: () => account.user,
			getState: () => reloadedState,
			setState: (next) => {
				reloadedState = next;
			},
			onStatus: (status) => {
				reloadStatus = status;
			},
			transport
		});
		reloadedSync.initialize(account.user, serverReloaded, serverReloadedEtag);
		assert.equal(reloadStatus?.pending, false);
		assert.equal(reloadStatus?.conflicts.length, 0);
		assert.equal(jsonEqual(reloadedState, afterBasil), true);

		// Clear all ratings via 0 in preferences.update and verify zero drift after sync + reload
		const clearedAll = applyButlerCommands(reloadedState, [
			{
				type: 'preferences.update',
				preferences: {
					ratings: {
						[firstId]: 0,
						[secondId]: 0,
						'basil-saffron-pasta': 0,
						'unknown-recipe': 0
					}
				}
			}
		]).state;
		assert.equal('ratings' in clearedAll.preferences, false);
		for (const id of [firstId, secondId, 'basil-saffron-pasta']) {
			const r = clearedAll.recipes.find((item) => item.id === id)!;
			assert.equal(r.rating, undefined);
			assert.equal('rating' in r, false);
		}
		reloadedState = structuredClone(clearedAll);
		reloadedSync.stage(reloadedState);
		await reloadedSync.sync();
		assert.equal(reloadStatus?.pending, false);
		assert.equal(reloadStatus?.conflicts.length, 0);
		assert.equal(jsonEqual(backend.getState(account.user)!, clearedAll), true);
		reloadedSync.clearContext();
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
});

test('meal.complete keeps deductPantry explicit and meal.upsert preserves pantryDeductions on cooked meals', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	const current = createInitialState();
	const meal = current.meals[0];
	const recipe = current.recipes.find((item) => item.id === meal.recipeId)!;
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'garlic', quantity: 2, unit: 'clove' }];
	current.pantry = [
		{ id: 'garlic', name: 'garlic', quantity: 6, unit: 'clove', category: 'Produce' }
	];

	assert.throws(() => applyButlerCommands(current, [{ type: 'meal.complete', id: meal.id }], now));

	const cookedNoDeduct = applyButlerCommands(
		current,
		[{ type: 'meal.complete', id: meal.id, deductPantry: false, leftoverServings: 1 }],
		now
	).state;
	assert.equal(cookedNoDeduct.meals[0].pantryDeductions, undefined);

	const cookedWithDeduct = applyButlerCommands(
		current,
		[{ type: 'meal.complete', id: meal.id, deductPantry: true, leftoverServings: 1 }],
		now
	).state;
	assert.deepEqual(cookedWithDeduct.meals[0].pantryDeductions, [
		{ pantryId: 'garlic', name: 'garlic', quantity: 2, unit: 'clove', category: 'Produce' }
	]);

	const afterUpsert = applyButlerCommands(
		cookedWithDeduct,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: meal.id,
					date: meal.date,
					slot: 'Lunch',
					recipeId: meal.recipeId,
					servings: 2,
					leftoverServings: 5
				}
			}
		],
		now
	).state;
	assert.equal(afterUpsert.meals[0].completedAt, now.toISOString());
	assert.equal(afterUpsert.meals[0].leftoverServings, 2);
	assert.deepEqual(afterUpsert.meals[0].pantryDeductions, [
		{ pantryId: 'garlic', name: 'garlic', quantity: 2, unit: 'clove', category: 'Produce' }
	]);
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
	const normalizeUnscheduledIds = (state: typeof base) => ({
		...state,
		meals: state.meals.map((meal) =>
			meal.slot === 'Unscheduled' ? { ...meal, id: 'unscheduled-id' } : meal
		)
	});
	const reverseCompleteRecipe = applyButlerCommands(
		base,
		[
			{
				type: 'recipe.complete',
				id: 'sunday-soup',
				servings: 2,
				deductPantry: true
			},
			{ type: 'recipe.upsert', recipe: newRecipe }
		],
		now
	);
	const forwardCompleteRecipe = applyButlerCommands(
		base,
		[
			{ type: 'recipe.upsert', recipe: newRecipe },
			{
				type: 'recipe.complete',
				id: 'sunday-soup',
				servings: 2,
				deductPantry: true
			}
		],
		now
	);
	assert.deepEqual(
		{ ...reverseCompleteRecipe, state: normalizeUnscheduledIds(reverseCompleteRecipe.state) },
		{ ...forwardCompleteRecipe, state: normalizeUnscheduledIds(forwardCompleteRecipe.state) }
	);

	const completeRecipeCheckedFirst = applyButlerCommands(
		base,
		[
			{
				type: 'recipe.complete',
				id: recipe.id,
				servings: 2,
				deductPantry: true
			},
			{ type: 'shopping.delete', id: 'checked-recipe-pack' }
		],
		now
	).state;
	const deleteCheckedBeforeRecipeComplete = applyButlerCommands(
		base,
		[
			{ type: 'shopping.delete', id: 'checked-recipe-pack' },
			{
				type: 'recipe.complete',
				id: recipe.id,
				servings: 2,
				deductPantry: true
			}
		],
		now
	).state;
	assert.deepEqual(
		normalizeUnscheduledIds(deleteCheckedBeforeRecipeComplete),
		normalizeUnscheduledIds(completeRecipeCheckedFirst)
	);
	assert.equal(
		completeRecipeCheckedFirst.shopping.some((item) => item.id === 'checked-recipe-pack'),
		false
	);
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
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, source: 'javascript:alert(1)' } },
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, source: '//evil.example/recipe' } },
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, source: 'http://example.com/recipe' } },
		{
			type: 'recipe.upsert',
			recipe: { ...baseRecipe, source: 'https://user:pass@example.com/recipe' }
		},
		{ type: 'recipe.upsert', recipe: { ...baseRecipe, sourceName: 'x'.repeat(201) } },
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
				source: 'Adapted from Aunt May',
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

	const acceptedStew = accepted.recipes.find((item) => item.id === 'basil-stew')!;
	assert.equal(acceptedStew.source, undefined);
	assert.equal('source' in acceptedStew, false);
	assert.equal(acceptedStew.sourceName, 'Adapted from Aunt May');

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

test('meal.reopen returns completed scheduled meals to the meal plan while restoring pantry stock and rejects Unscheduled logs', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	let current = createInitialState();
	const meal = current.meals[0]!;
	current.meals = [meal];
	const recipe = current.recipes.find((item) => item.id === meal.recipeId)!;
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'garlic', quantity: 4, unit: 'clove' }];
	current.pantry = [
		{ id: 'garlic', name: 'garlic', quantity: 2, unit: 'clove', category: 'Produce' }
	];
	const rangeKey = `range:${meal.date}..${meal.date}`;
	current.shopping = [
		{
			id: 'checked-oil',
			name: 'olive oil',
			quantity: 1,
			unit: 'tbsp',
			checked: true,
			sourceKey: rangeKey
		}
	];
	current = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', startDate: meal.date, endDate: meal.date }],
		now
	).state;
	assert.equal(current.shopping.find((item) => item.name === 'garlic')?.quantity, 2);

	// Complete with pantry deduction: garlic drops from 2 -> 0 and unchecked shopping deficit clears while checked purchase stays
	const completed = applyButlerCommands(
		current,
		[{ type: 'meal.complete', id: meal.id, deductPantry: true, leftoverServings: 1 }],
		now
	).state;
	assert.equal(completed.pantry.find((item) => item.id === 'garlic')?.quantity, 0);
	assert.equal(
		completed.shopping.some((item) => !item.checked),
		false
	);

	// Reopening clears completion metadata, restores pantry stock from 0 -> 2, and refreshes the covering range scope to 2 cloves deficit
	const reopened = applyButlerCommands(
		completed,
		[{ type: 'meal.reopen', id: meal.id }],
		now
	).state;
	const reopenedMeal = reopened.meals.find((item) => item.id === meal.id)!;
	assert.equal(reopenedMeal.completedAt, undefined);
	assert.equal(reopenedMeal.leftoverServings, undefined);
	assert.equal(reopenedMeal.pantryDeductions, undefined);
	assert.equal(reopened.pantry.find((item) => item.id === 'garlic')?.quantity, 2);
	assert.deepEqual(
		reopened.shopping
			.filter((item) => !item.checked)
			.map(({ name, quantity, unit, sourceKey }) => ({
				name,
				quantity,
				unit,
				sourceKey
			})),
		[{ name: 'garlic', quantity: 2, unit: 'clove', sourceKey: rangeKey }]
	);

	// Unscheduled cooked entries cannot be reopened onto the calendar
	const withUnscheduled = applyButlerCommands(
		reopened,
		[{ type: 'recipe.complete', id: recipe.id, servings: 2, deductPantry: false }],
		now
	).state;
	const unscheduledMeal = withUnscheduled.meals.find((entry) => entry.slot === 'Unscheduled')!;
	assert.ok(unscheduledMeal);
	assert.throws(
		() =>
			applyButlerCommands(withUnscheduled, [{ type: 'meal.reopen', id: unscheduledMeal.id }], now),
		/Unscheduled cooked meals cannot be reopened/
	);
	assert.throws(
		() => applyButlerCommands(withUnscheduled, [{ type: 'meal.reopen', id: 'missing-meal' }], now),
		/no longer exists/i
	);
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

test('applyButlerCommands preserves pinned shopping edits and restock floor metadata across background commands and resets unchecked pins on shopping.generate including empty weeks', () => {
	const now = new Date('2026-10-20T12:00:00Z');
	const current = createInitialState();
	const recipe = structuredClone(current.recipes[0]);
	recipe.id = 'taco-bowl';
	recipe.servings = 2;
	recipe.ingredients = [
		{ name: 'avocado', quantity: 2, unit: 'each' },
		{ name: 'baby potatoes', quantity: 2, unit: 'lb' },
		{ name: 'lime', quantity: 2, unit: 'each' }
	];
	current.recipes = [recipe];
	current.pantry = [];
	current.meals = [
		{ id: 'm-taco', date: '2026-10-21', slot: 'Dinner', recipeId: 'taco-bowl', servings: 2 }
	];
	current.shopping = [];

	// Generate initial weekly list via shopping.generate
	const generated = applyButlerCommands(
		current,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const avo = generated.shopping.find((item) => item.name === 'avocado')!;
	const potato = generated.shopping.find((item) => item.name === 'baby potatoes')!;
	const lime = generated.shopping.find((item) => item.name === 'lime')!;
	assert.equal(avo.requirementKey, 'avocado::count');
	assert.equal(avo.requirementQuantity, 2);
	assert.equal('customized' in avo, false);

	// Attach restock floor metadata (#257) to avocado before editing via shopping.upsert
	avo.category = 'Produce';
	avo.restockQuantity = 4;
	avo.restockUnit = 'each';
	avo.restockSample = false;

	// Reject non-printable or oversized requirementKey or negative requirementQuantity in ButlerCommandSchema
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.upsert',
			item: { ...avo, customized: true, requirementKey: 'bad\u0000origin' }
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.upsert',
			item: { ...avo, customized: true, requirementKey: 'x'.repeat(261) }
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.upsert',
			item: { ...avo, customized: true, requirementQuantity: -1 }
		}).success,
		false
	);

	// Edit avocado -> 0.123456 bag (six-decimal quantity, preserving restock floor metadata), customize lime -> 1 bag organic limes (no restock floor), and rename checked baby potatoes -> fresh baby potatoes
	const afterBackground = applyButlerCommands(
		generated,
		[
			{
				type: 'shopping.upsert',
				item: {
					id: avo.id,
					name: avo.name,
					quantity: 0.123456,
					unit: 'bag',
					checked: false,
					sourceKey: avo.sourceKey
				}
			},
			{
				type: 'shopping.upsert',
				item: { ...lime, name: 'organic limes', quantity: 1, unit: 'bag' }
			},
			{
				type: 'shopping.upsert',
				item: { ...potato, name: 'fresh baby potatoes', checked: true }
			},
			{
				type: 'pantry.upsert',
				item: { id: 'p-salt', name: 'salt', quantity: 1, unit: 'cup', category: 'Spices' }
			},
			{
				type: 'recipe.upsert',
				recipe: { ...recipe, title: 'Crispy Taco Bowl' }
			}
		],
		now
	).state;

	const pinnedAvo = afterBackground.shopping.find((item) => item.id === avo.id);
	assert.ok(pinnedAvo);
	assert.equal(pinnedAvo.quantity, 0.123456);
	assert.equal(pinnedAvo.unit, 'bag');
	assert.equal(pinnedAvo.category, 'Produce');
	assert.equal(pinnedAvo.restockQuantity, 4);
	assert.equal(pinnedAvo.restockUnit, 'each');
	assert.equal('restockSample' in pinnedAvo, false);
	assert.equal(pinnedAvo.requirementKey, 'avocado::count');
	assert.equal(pinnedAvo.requirementQuantity, 2);
	assert.equal(pinnedAvo.customized, true);
	assert.equal(
		afterBackground.shopping.filter((item) => /potato/i.test(item.name)).length,
		1,
		'renamed checked row never duplicates baby potatoes'
	);

	// Deleting the only planned meal in the week keeps customized edits and checked purchases
	const afterMealDelete = applyButlerCommands(
		afterBackground,
		[{ type: 'meal.delete', id: 'm-taco' }],
		now
	).state;
	assert.equal(afterMealDelete.meals.length, 0);
	assert.ok(
		afterMealDelete.shopping.some(
			(item) => item.id === avo.id && item.customized === true && item.quantity === 0.123456
		),
		'automatic empty-week refresh keeps customized unchecked avocado edit'
	);
	assert.ok(
		afterMealDelete.shopping.some(
			(item) => item.id === lime.id && item.customized === true && item.name === 'organic limes'
		),
		'automatic empty-week refresh keeps customized unchecked lime edit'
	);
	assert.ok(
		afterMealDelete.shopping.some(
			(item) => item.name === 'fresh baby potatoes' && item.checked === true
		),
		'automatic empty-week refresh keeps checked purchases'
	);

	// Explicit shopping.generate on the empty week resets unchecked weekly pins (dropping organic limes and demoting avocado's uncovered 4 each restock floor to unscoped) while keeping checked purchases
	const afterEmptyExplicitGenerate = applyButlerCommands(
		afterMealDelete,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.deepEqual(
		afterEmptyExplicitGenerate.shopping.map((item) => ({
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			checked: item.checked,
			sourceKey: item.sourceKey,
			customized: item.customized
		})),
		[
			{
				name: 'avocado',
				quantity: 4,
				unit: 'each',
				checked: false,
				sourceKey: undefined,
				customized: undefined
			},
			{
				name: 'fresh baby potatoes',
				quantity: 2,
				unit: 'lb',
				checked: true,
				sourceKey: 'week:2026-10-19',
				customized: true
			}
		]
	);

	// Explicit shopping.generate when meals remain clears unchecked pins and recalculates avocado (raised to its 4 each restock floor) and lime (2 each)
	const afterExplicitGenerate = applyButlerCommands(
		afterBackground,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const recalculatedAvo = afterExplicitGenerate.shopping.find((item) => item.name === 'avocado');
	assert.ok(recalculatedAvo);
	assert.equal(recalculatedAvo.quantity, 4);
	assert.equal(recalculatedAvo.unit, 'each');
	assert.equal(recalculatedAvo.restockQuantity, 4);
	assert.equal(recalculatedAvo.restockUnit, 'each');
	assert.equal(recalculatedAvo.requirementKey, 'avocado::count');
	assert.equal(recalculatedAvo.requirementQuantity, 2);
	assert.equal('customized' in recalculatedAvo, false);
	const recalculatedLime = afterExplicitGenerate.shopping.find((item) => item.name === 'lime');
	assert.ok(recalculatedLime);
	assert.equal(recalculatedLime.quantity, 2);
	assert.equal(recalculatedLime.unit, 'each');
	assert.equal('customized' in recalculatedLime, false);
	assert.equal(
		afterExplicitGenerate.shopping.filter((item) => /potato/i.test(item.name)).length,
		1
	);
});

test('ButlerCommandSchema accepts share-plan and export-calendar ui actions without mutating kitchen state', () => {
	const kitchen = createInitialState();
	assert.equal(ButlerCommandSchema.options.length, 19);

	for (const action of ['share-plan', 'export-calendar'] as const) {
		const parsed = ButlerCommandSchema.safeParse({ type: 'ui', action });
		assert.equal(parsed.success, true, `expected ui action ${action} to parse`);
	}

	const applied = applyButlerCommands(kitchen, [
		{ type: 'ui', action: 'share-plan' },
		{ type: 'ui', action: 'export-calendar' }
	]);
	assert.deepEqual(applied.state, kitchen);
	assert.deepEqual(applied.effects, [
		{ type: 'ui', action: 'share-plan' },
		{ type: 'ui', action: 'export-calendar' }
	]);
});

test('shopping.generate with recipeId validates bounds, reconciles recipe:<id> via shopForScope with zero duplicates, and preserves scaled servings across batch pantry edits', () => {
	const now = new Date('2026-10-21T12:00:00Z');
	for (const valid of [
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 1 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 10_000 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto' }
	]) {
		assert.equal(ButlerCommandSchema.safeParse(valid).success, true);
	}

	for (const invalid of [
		{ type: 'shopping.generate', servings: 6 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 0 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 10_001 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 2.5 },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', weekStart: '2026-10-19' },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', startDate: '2026-10-20' },
		{ type: 'shopping.generate', recipeId: 'herb-risotto', endDate: '2026-10-22' },
		{
			type: 'shopping.generate',
			recipeId: 'herb-risotto',
			startDate: '2026-10-20',
			endDate: '2026-10-22'
		}
	]) {
		assert.equal(ButlerCommandSchema.safeParse(invalid).success, false);
	}

	const base = createInitialState();
	const risotto = {
		...structuredClone(base.recipes[0]!),
		id: 'herb-risotto',
		title: 'Herb Risotto',
		servings: 2,
		ingredients: [
			{ name: 'Arborio rice', quantity: 1, unit: 'cup' },
			{ name: 'Olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'Vegetable broth', quantity: 4, unit: 'cup' }
		]
	};
	base.recipes = [risotto];
	base.meals = [];
	base.pantry = [
		{
			id: 'pantry-oil',
			name: 'Olive oil',
			quantity: 2,
			unit: 'tbsp',
			category: 'Pantry'
		},
		{
			id: 'pantry-expired-broth',
			name: 'Vegetable broth',
			quantity: 4,
			unit: 'cup',
			category: 'Pantry',
			expires: '2026-10-01'
		}
	];
	base.shopping = [
		{
			id: 'manual-bread',
			name: 'Sourdough loaf',
			quantity: 1,
			unit: 'each',
			category: 'Bakery',
			checked: false
		},
		{
			id: 'week-spinach',
			name: 'Spinach',
			quantity: 1,
			unit: 'bag',
			category: 'Produce',
			checked: false,
			sourceKey: 'week:2026-10-19'
		}
	];
	base.dismissedShopping = {
		'recipe:herb-risotto': { 'arborio rice::volume': true },
		'week:2026-10-19': { 'garlic::count': true }
	};

	assert.throws(() =>
		applyButlerCommands(
			base,
			[{ type: 'shopping.generate', recipeId: 'missing-recipe', servings: 4 }],
			now
		)
	);

	// First run at 6 servings (3x scale): clears recipe:herb-risotto dismissals, subtracts 2 tbsp usable oil, ignores expired broth
	const firstRun = applyButlerCommands(
		base,
		[{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 }],
		now
	).state;
	assert.equal(firstRun.dismissedShopping?.['recipe:herb-risotto'], undefined);
	assert.deepEqual(firstRun.dismissedShopping?.['week:2026-10-19'], { 'garlic::count': true });

	const recipeRows = firstRun.shopping.filter((item) => item.sourceKey === 'recipe:herb-risotto');
	assert.equal(recipeRows.length, 3);
	assert.equal(recipeRows.find((item) => /arborio rice/i.test(item.name))?.quantity, 3);
	assert.equal(recipeRows.find((item) => /olive oil/i.test(item.name))?.quantity, 1);
	assert.equal(recipeRows.find((item) => /vegetable broth/i.test(item.name))?.quantity, 12);
	// Isolated from manual and weekly scopes
	assert.equal(
		firstRun.shopping.some((item) => item.id === 'manual-bread'),
		true
	);
	assert.equal(
		firstRun.shopping.some((item) => item.id === 'week-spinach'),
		true
	);

	// Repeat run produces zero duplicate rows
	const repeatRun = applyButlerCommands(
		firstRun,
		[{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 }],
		now
	).state;
	assert.equal(
		repeatRun.shopping.filter((item) => item.sourceKey === 'recipe:herb-risotto').length,
		3
	);
	assert.equal(repeatRun.shopping.length, firstRun.shopping.length);

	// Batch pantry edit after shopping.generate preserves 6-serving scale via activeRecipeScopes
	const withBatchPantry = applyButlerCommands(
		base,
		[
			{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 },
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-fresh-broth',
					name: 'Vegetable broth',
					quantity: 5,
					unit: 'cup',
					category: 'Pantry'
				}
			}
		],
		now
	).state;
	const updatedBroth = withBatchPantry.shopping.find(
		(item) => item.sourceKey === 'recipe:herb-risotto' && /vegetable broth/i.test(item.name)
	);
	assert.ok(updatedBroth);
	assert.equal(updatedBroth.quantity, 7);

	// Hoists recipe.upsert when shopping.generate precedes it in the same batch
	const newDish = {
		...risotto,
		id: 'garlic-polenta',
		title: 'Garlic Polenta',
		servings: 2,
		ingredients: [{ name: 'Cornmeal', quantity: 1, unit: 'cup' }]
	};
	const hoisted = applyButlerCommands(
		base,
		[
			{ type: 'shopping.generate', recipeId: 'garlic-polenta', servings: 4 },
			{ type: 'recipe.upsert', recipe: newDish }
		],
		now
	).state;
	const polentaRow = hoisted.shopping.find((item) => item.sourceKey === 'recipe:garlic-polenta');
	assert.ok(polentaRow);
	assert.equal(polentaRow.quantity, 2);
});

test('ButlerChat .butler-context-bar renders active serving count and completed step progress as read-only text', async () => {
	const { readFileSync } = await import('node:fs');
	const { createRequire } = await import('node:module');
	const { runInNewContext } = await import('node:vm');
	const svelte = await import('svelte');
	const { compile } = await import('svelte/compiler');
	const { render } = await import('svelte/server');
	const ts = (await import('typescript')).default;

	const nodeRequire = createRequire(import.meta.url);
	const svelteClient = nodeRequire('svelte/internal/client');
	const svelteServer = nodeRequire('svelte/internal/server');
	const noopComponent = () => {};
	const iconProxy = new Proxy({}, { get: () => noopComponent });

	function loadServerComponent(relativePath: string, extraMods: Record<string, unknown> = {}): any {
		const source = readFileSync(relativePath, 'utf8');
		const compiled = compile(source, { filename: relativePath, generate: 'server' });
		const js = ts.transpileModule(compiled.js.code, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText;
		const exports: { default?: any } = {};
		const sandbox: Record<string, unknown> = {
			exports,
			require: (id: string) => {
				if (id in extraMods) return extraMods[id];
				if (id === 'svelte') return svelte;
				if (id === 'svelte/internal/client') return svelteClient;
				if (id === 'svelte/internal/disclose-version' || id === 'svelte/internal/init-operations')
					return {};
				if (id === 'svelte/internal/server') return svelteServer;
				if (id === '@lucide/svelte') return iconProxy;
				if (id === '#lib/focus.ts') {
					return {
						activeFocusedElement: () => null,
						focusTrap: () => ({}),
						busyAction: () => ({}),
						focusHandoff: () => ({})
					};
				}
				if (id.startsWith('./') && id.endsWith('.svelte')) {
					return { __esModule: true, default: noopComponent };
				}
				if (id.startsWith('#lib/')) {
					return nodeRequire(
						new URL(`../src/lib/${id.slice('#lib/'.length)}`, import.meta.url).pathname
					);
				}
				throw new Error(`Unexpected SSR dependency ${id}`);
			},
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
			Promise,
			URL,
			crypto,
			structuredClone,
			console,
			setTimeout,
			clearTimeout
		};
		sandbox.globalThis = sandbox;
		runInNewContext(js, sandbox);
		return exports.default;
	}

	const DialogCloseButtonServer = loadServerComponent(
		'src/lib/components/DialogCloseButton.svelte'
	);
	const ToggleButtonServer = loadServerComponent('src/lib/components/ToggleButton.svelte');
	const ButlerChatServer = loadServerComponent('src/lib/components/ButlerChat.svelte', {
		'#lib/components/DialogCloseButton.svelte': {
			__esModule: true,
			default: DialogCloseButtonServer
		},
		'#lib/components/ToggleButton.svelte': {
			__esModule: true,
			default: ToggleButtonServer
		}
	});

	const kitchen = createInitialState();
	const recipe = {
		...structuredClone(kitchen.recipes[0]!),
		id: 'herb-risotto',
		title: 'Herb Risotto',
		servings: 2,
		steps: ['Warm broth.', 'Toast rice.', 'Ladle stock.', 'Stir herbs.', 'Rest and serve.']
	};

	const html = render(ButlerChatServer, {
		props: {
			kitchen,
			owner: 'user-1:house-1',
			open: true,
			activeRecipe: recipe,
			activeRecipeServings: 6,
			activeRecipeCompletedSteps: [0, 2],
			request: async () => ({ reply: 'At once.', commands: [] }),
			apply: () => snapshotButlerKitchen(kitchen)
		}
	}).body;

	assert.match(
		html,
		/<span class="butler-context-meta[^"]*">6 servings · 2 of 5 steps done<\/span>/
	);
	const contextCopyMatch = html.match(/<div class="butler-context-copy[^"]*">([\s\S]*?)<\/div>/);
	assert.ok(contextCopyMatch);
	assert.doesNotMatch(contextCopyMatch[1], /<button|<input|<select/);
});

test('+page.svelte Ask Basil handoff serializes servings and steps and handles navigate, duplicate, share, and Open recipe exits cleanly', async () => {
	const { readFileSync } = await import('node:fs');
	const { createRequire } = await import('node:module');
	const { runInNewContext } = await import('node:vm');
	const svelte = await import('svelte');
	const svelteAnimate = await import('svelte/animate');
	const { compile } = await import('svelte/compiler');
	const ts = (await import('typescript')).default;
	const importSessionMod = await import('../src/lib/import-session.ts');

	const nodeRequire = createRequire(import.meta.url);
	const svelteClient = nodeRequire('svelte/internal/client') as {
		effect_root: (fn: () => void) => () => void;
	};
	const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
	const noopComponent = () => {};
	const iconProxy = new Proxy({}, { get: () => noopComponent });

	const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	const instanceStart = rawPageSource.indexOf('<script lang="ts">');
	const instanceEnd = rawPageSource.indexOf('</script>', instanceStart);
	const hookedPageSource =
		rawPageSource.slice(0, instanceEnd) +
		`
	(globalThis as any).__onButlerExitPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: typeof kitchen) { kitchen = v; },
		get user() { return user; },
		set user(v: typeof user) { user = v; },
		get page() { return page; },
		set page(v: string) { page = v; },
		get modal() { return modal; },
		set modal(v: string) { modal = v; },
		get apiKey() { return apiKey; },
		set apiKey(v: string) { apiKey = v; },
		get selected() { return selected; },
		set selected(v: typeof selected) { selectedId = v?.id ?? null; },
		get selectedMealServings() { return selectedMealServings; },
		set selectedMealServings(v: number | undefined) { selectedMealServings = v; },
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(v: typeof editingRecipe) { editingRecipe = v; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(v: boolean) { butlerOpen = v; },
		get pinnedButlerRecipeId() { return pinnedButlerRecipeId; },
		get resumeSelectedServings() { return resumeSelectedServings; },
		get activeButlerRecipe() { return activeButlerRecipe; },
		get cookingSteps() { return cookingSteps; },
		set cookingSteps(v: Record<string, number[]>) { cookingSteps = v; },
		setButlerChat(v: any) { butlerChat = v; },
		openInstalledRecipeFromBasil(recipeId: string) {
			const recipe = recipesById.get(recipeId);
			if (!recipe) return;
			clearPinnedButlerRecipe();
			butlerOpen = false;
			generateWorkflow.cancel();
			searchWorkflow.cancel();
			openModal('');
			openRecipeDetail(recipe.id);
		},
		askBasilFromRecipe,
		restorePinnedButlerRecipe,
		clearPinnedButlerRecipe,
		askButler,
		applyButler
	});
` +
		rawPageSource.slice(instanceEnd);

	const scriptEnd =
		hookedPageSource.indexOf('</script>', hookedPageSource.indexOf('<script lang="ts">')) +
		'</script>'.length;
	const clientScriptJs = ts.transpileModule(
		compile(hookedPageSource.slice(0, scriptEnd), {
			filename: 'src/routes/+page.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const aiPayloads: Array<Record<string, any>> = [];
	const sharedPayloads: Array<{ title?: string; text?: string }> = [];
	const closeCalls: Array<{ restoreRecipe?: boolean } | undefined> = [];
	let api: any;
	const store = new Map<string, string>();
	const storage = new Proxy(store, {
		get(target, prop) {
			if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
			if (prop === 'setItem') return (key: string, value: string) => void target.set(key, value);
			if (prop === 'removeItem') return (key: string) => void target.delete(key);
			if (prop === 'clear') return () => target.clear();
			if (typeof prop === 'string') return target.get(prop);
			return undefined;
		}
	});

	const exports: { default?: any } = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id === 'svelte') return svelte;
			if (id === 'svelte/animate') return svelteAnimate;
			if (id === 'svelte/internal/client') return svelteClient;
			if (id === 'svelte/internal/disclose-version' || id === 'svelte/internal/init-operations')
				return {};
			if (id === 'svelte/internal/server') return svelteServer;
			if (id === '@lucide/svelte') return iconProxy;
			if (id === '#lib/focus.ts') {
				return {
					activeFocusedElement: () => null,
					focusTrap: () => ({}),
					busyAction: () => ({}),
					focusHandoff: () => ({})
				};
			}
			if (id === '#lib/motion.ts') {
				return {
					backdropMotion: () => ({}),
					dialogMotion: () => ({}),
					revealMotion: () => ({}),
					fadeMotion: () => ({}),
					motionDuration: () => 0,
					prefersReducedMotion: () => true
				};
			}
			if (id === '#lib/voice-capture.ts') {
				const voiceMod = nodeRequire(
					new URL('../src/lib/voice-capture.ts', import.meta.url).pathname
				);
				return { ...voiceMod, VoiceCapture: class {} };
			}
			if (id === '#lib/components/RecipeImport.svelte') {
				return {
					__esModule: true,
					default: noopComponent,
					emptyImportSession: importSessionMod.emptyImportSession
				};
			}
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			if (id.startsWith('#lib/')) {
				return nodeRequire(
					new URL(`../src/lib/${id.slice('#lib/'.length)}`, import.meta.url).pathname
				);
			}
			throw new Error(`Unexpected page dependency ${id}`);
		},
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
		RangeError,
		DOMException,
		AbortController,
		CSS: { escape: (value: string) => value },
		File,
		Blob,
		Promise,
		URL,
		Response,
		Request,
		crypto,
		structuredClone,
		console,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage: storage,
		navigator: {
			onLine: true,
			canShare: () => true,
			share: async (payload: { title?: string; text?: string }) => {
				sharedPayloads.push(payload);
			}
		},
		document: { getElementById: () => null, querySelector: () => null },
		window: {
			location: { assign: () => {}, reload: () => {} },
			scrollTo: () => {},
			matchMedia: () => ({
				matches: false,
				addEventListener: () => {},
				removeEventListener: () => {}
			})
		},
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				const parsed = JSON.parse(String(init?.body ?? '{}'));
				aiPayloads.push(parsed);
				return new Response(JSON.stringify({ reply: 'At your service.', commands: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.endsWith('/api/auth')) {
				return new Response(
					JSON.stringify({ ok: true, user: api?.user ?? null, authMode: 'local' }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state')) {
				return new Response(JSON.stringify({ state: api?.kitchen ?? null }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					configured: false,
					mode: 'unavailable'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		},
		__onButlerExitPageInit: (instance: any) => {
			api = instance;
		}
	};
	sandbox.globalThis = sandbox;
	runInNewContext(clientScriptJs, sandbox);

	const dispose = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});

	try {
		api.setButlerChat({
			close: async (options?: { restoreRecipe?: boolean }) => {
				closeCalls.push(options ? { ...options } : options);
				api.butlerOpen = false;
				if (options?.restoreRecipe !== false) api.restorePinnedButlerRecipe();
			},
			reopen: async () => {
				api.butlerOpen = true;
			}
		});

		const user = {
			id: 'user-ada',
			householdId: 'house-ada',
			name: 'Ada',
			email: 'ada@example.test'
		};
		api.user = user;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';

		const initialPlain = createInitialState();
		const baseRecipe = {
			...structuredClone(initialPlain.recipes[0]!),
			id: 'herb-risotto',
			title: 'Herb Risotto',
			servings: 2,
			ingredients: [{ name: 'Arborio rice', quantity: 1, unit: 'cup' }],
			steps: ['Warm broth.', 'Toast rice.', 'Ladle stock.', 'Stir herbs.', 'Serve warm.']
		};
		const secondRecipe = {
			...structuredClone(initialPlain.recipes[1]!),
			id: 'sesame-noodles',
			title: 'Sesame Noodles',
			servings: 2,
			ingredients: [{ name: 'Noodles', quantity: 8, unit: 'oz' }]
		};
		api.kitchen.recipes = [baseRecipe, secondRecipe];

		// 1. Pinned recipe at 6 servings with 2 checked steps serializes both in askButler context
		const sessionKey = `${user.id}:${user.householdId}:${baseRecipe.id}`;
		api.cookingSteps[sessionKey] = [2, 0, 99, -1, 2];
		api.selected = baseRecipe;
		api.askBasilFromRecipe(baseRecipe, 6);
		await api.askButler('What step is next and how much stock do I need?', []);
		const pinnedContext = JSON.parse(aiPayloads[0].context);
		assert.equal(pinnedContext.selectedRecipeId, 'herb-risotto');
		assert.equal(pinnedContext.selectedRecipeServings, 6);
		assert.deepEqual(pinnedContext.selectedRecipeCompletedSteps, [0, 2]);

		// 2. navigate clears pinned recipe so closing Basil leaves Pantry active without reopening RecipeDetail
		await api.applyButler(
			[{ type: 'navigate', page: 'pantry' }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.page, 'pantry');
		assert.equal(api.pinnedButlerRecipeId, undefined);
		api.restorePinnedButlerRecipe();
		assert.equal(api.page, 'pantry');
		assert.equal(api.selected, null);

		// 3. recipe.duplicate on a 6-serving pinned recipe closes chat with { restoreRecipe: false } and opens a 6-serving draft without mounting RecipeDetail
		api.selected = baseRecipe;
		api.askBasilFromRecipe(baseRecipe, 6);
		closeCalls.length = 0;
		await api.applyButler(
			[{ type: 'recipe.duplicate', id: 'herb-risotto' }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.deepEqual(closeCalls, [{ restoreRecipe: false }]);
		assert.equal(api.selected, null);
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(api.editingRecipe?.servings, 6);
		assert.equal(api.editingRecipe?.ingredients[0].quantity, 3);
		api.editingRecipe = null;

		// 4. Cross-recipe recipe.share closes chat with { restoreRecipe: false } and does not reopen the pinned recipe
		api.selected = baseRecipe;
		api.askBasilFromRecipe(baseRecipe, 6);
		closeCalls.length = 0;
		sharedPayloads.length = 0;
		await api.applyButler(
			[{ type: 'recipe.share', id: 'sesame-noodles' }],
			snapshotButlerKitchen(api.kitchen)
		);
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(closeCalls, [{ restoreRecipe: false }]);
		assert.equal(api.selected, null);
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(sharedPayloads.length, 1);
		assert.equal(sharedPayloads[0].title, 'Sesame Noodles');
		assert.match(sharedPayloads[0].text ?? '', /2 servings/);
		assert.match(sharedPayloads[0].text ?? '', /- 8 oz Noodles/);

		// 5. Pinned recipe.share without explicit servings shares scaled text for resumeSelectedServings (6)
		api.selected = baseRecipe;
		api.askBasilFromRecipe(baseRecipe, 6);
		closeCalls.length = 0;
		sharedPayloads.length = 0;
		await api.applyButler(
			[{ type: 'recipe.share', id: 'herb-risotto' }],
			snapshotButlerKitchen(api.kitchen)
		);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.selected?.id, 'herb-risotto');
		assert.equal(api.selectedMealServings, 6);
		assert.equal(sharedPayloads.length, 1);
		assert.match(sharedPayloads[0].text ?? '', /6 servings/);
		assert.match(sharedPayloads[0].text ?? '', /- 3 cup Arborio rice/);

		// 6. Opening an applied recipe.upsert card clears pinned context and opens the saved recipe in RecipeDetail
		api.askBasilFromRecipe(baseRecipe, 6);
		const createdRecipe = {
			...baseRecipe,
			id: 'roasted-cauliflower',
			title: 'Roasted Cauliflower'
		};
		await api.applyButler(
			[{ type: 'recipe.upsert', recipe: createdRecipe }],
			snapshotButlerKitchen(api.kitchen)
		);
		api.openInstalledRecipeFromBasil('roasted-cauliflower');
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(api.butlerOpen, false);
		assert.equal(api.selected?.id, 'roasted-cauliflower');
	} finally {
		dispose();
		(
			nodeRequire(new URL('../src/lib/status.ts', import.meta.url).pathname) as {
				resetStatus: () => void;
			}
		).resetStatus();
	}
});

test('shopping.generate ignores checked-only historical range:* rows on dateless requests, canonicalizes Monday-Sunday ranges to week:<monday>, and shares pantry stock across disjoint ranges', () => {
	const now = new Date(2026, 11, 7, 12);
	const soup: Recipe = {
		...createInitialState().recipes[0],
		id: 'garlic-broth-soup',
		title: 'Garlic Broth Soup',
		servings: 2,
		ingredients: [
			{ name: 'garlic', quantity: 4, unit: 'clove' },
			{ name: 'broth', quantity: 2, unit: 'cup' }
		],
		saved: true
	};

	// 1. Retained checked range:* row from a prior month does NOT block dateless shopping.generate from populating week:<monday>
	const withHistoricalRange: AppState = {
		...createNewUserState(),
		recipes: [soup],
		pantry: [{ id: 'p-broth', name: 'broth', quantity: 2, unit: 'cup', category: 'Pantry' }],
		meals: [
			{ id: 'm-next-fri', date: '2026-12-18', slot: 'Dinner', recipeId: soup.id, servings: 2 }
		],
		shopping: [
			{
				id: 'prior-month-checked',
				name: 'olive oil',
				quantity: 1,
				unit: 'bottle',
				checked: true,
				sourceKey: 'range:2026-11-02..2026-11-06'
			}
		]
	};
	const datelessGenerated = applyButlerCommands(
		withHistoricalRange,
		[{ type: 'shopping.generate' }],
		now
	).state;
	const futureGarlic = datelessGenerated.shopping.find(
		(item) => item.name === 'garlic' && !item.checked
	);
	assert.equal(futureGarlic?.sourceKey, 'range:2026-12-07..2026-12-18');
	assert.equal(futureGarlic?.quantity, 4);
	assert.equal(
		datelessGenerated.shopping.some((item) => item.id === 'prior-month-checked' && item.checked),
		true
	);

	// 2. Monday-Sunday 7-day custom range canonicalizes to week:2026-12-07, and disjoint split ranges deduct 2-cup broth once chronologically
	const splitRangesState: AppState = {
		...createNewUserState(),
		recipes: [soup],
		pantry: [{ id: 'p-broth', name: 'broth', quantity: 2, unit: 'cup', category: 'Pantry' }],
		meals: [
			{ id: 'm-tue', date: '2026-12-08', slot: 'Dinner', recipeId: soup.id, servings: 2 },
			{ id: 'm-fri', date: '2026-12-11', slot: 'Dinner', recipeId: soup.id, servings: 2 }
		],
		shopping: []
	};
	const mondaySunday = applyButlerCommands(
		splitRangesState,
		[{ type: 'shopping.generate', startDate: '2026-12-07', endDate: '2026-12-13' }],
		now
	).state;
	assert.equal(
		mondaySunday.shopping.every((item) => item.sourceKey === 'week:2026-12-07'),
		true
	);

	const splitGenerated = applyButlerCommands(
		splitRangesState,
		[
			{ type: 'shopping.generate', startDate: '2026-12-07', endDate: '2026-12-09' },
			{ type: 'shopping.generate', startDate: '2026-12-10', endDate: '2026-12-13' }
		],
		now
	).state;
	const brothDeficits = splitGenerated.shopping.filter(
		(item) => item.name === 'broth' && !item.checked
	);
	assert.equal(brothDeficits.length, 1);
	assert.equal(brothDeficits[0].quantity, 2);
	assert.equal(brothDeficits[0].sourceKey, 'range:2026-12-10..2026-12-13');
});

test('Butler meal.upsert supports optional note-only entries, keeps 19 command variants, and rejects entries lacking recipeId and note', () => {
	assert.equal(ButlerCommandSchema.options.length, 19);

	// Valid note-only meal.upsert
	const validNoteCmd = ButlerCommandSchema.safeParse({
		type: 'meal.upsert',
		meal: {
			id: 'note-fri-dinner',
			date: '2026-12-11',
			slot: 'Dinner',
			note: '  Thai takeout  '
		}
	});
	assert.equal(validNoteCmd.success, true);

	// Rejects meal.upsert missing both recipeId and note
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'empty-meal',
				date: '2026-12-11',
				slot: 'Dinner'
			}
		}).success,
		false
	);

	// Rejects recipe meal.upsert missing integer servings
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'recipe-no-servings',
				date: '2026-12-11',
				slot: 'Dinner',
				recipeId: 'r-1'
			}
		}).success,
		false
	);

	// Rejects note > 200 characters
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'meal.upsert',
			meal: {
				id: 'overlong-note',
				date: '2026-12-11',
				slot: 'Dinner',
				note: 'n'.repeat(201)
			}
		}).success,
		false
	);

	// applyButlerCommands creates/updates note-only entries without generating shopping items and ignores meal.complete on notes
	const now = new Date(2026, 11, 6, 12);
	const initial = createNewUserState();
	initial.recipes = [structuredClone(createInitialState().recipes[0]!)];
	const applied = applyButlerCommands(
		initial,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'note-fri-dinner',
					date: '2026-12-11',
					slot: 'Dinner',
					note: 'Thai takeout'
				}
			},
			{
				type: 'shopping.generate',
				startDate: '2026-12-07',
				endDate: '2026-12-13'
			}
		],
		now
	);
	assert.deepEqual(applied.state.meals, [
		{
			id: 'note-fri-dinner',
			date: '2026-12-11',
			slot: 'Dinner',
			note: 'Thai takeout'
		}
	]);
	assert.equal(applied.state.shopping.length, 0);

	assert.throws(
		() =>
			applyButlerCommands(
				applied.state,
				[{ type: 'meal.complete', id: 'note-fri-dinner', deductPantry: false }],
				now
			),
		/Calendar notes cannot be marked cooked/
	);
});

test('shopping.generate replaces prior unchecked week:* and range:* rows with single pantry deduction and checked-off range:* unlocks meal.upsert sync', () => {
	const saturdayNow = new Date(2026, 11, 5, 12);
	const curry = {
		id: 'curry',
		title: 'Chickpea Curry',
		description: 'Warm spiced chickpeas',
		image: '',
		time: 30,
		prepTime: 10,
		cookTime: 20,
		servings: 2,
		difficulty: 'Easy' as const,
		cuisine: 'Indian',
		tags: [],
		ingredients: [{ name: 'chickpeas', quantity: 2, unit: 'can' }],
		steps: ['Simmer'],
		nutrition: {
			calories: 320,
			fat: 8,
			saturatedFat: 1,
			sodium: 410,
			carbs: 48,
			fiber: 11,
			sugar: 6,
			protein: 14
		},
		saved: true
	};
	const base = createInitialState();
	base.recipes = [curry];
	base.pantry = [
		{ id: 'p-chickpeas', name: 'chickpeas', quantity: 1, unit: 'can', category: 'Canned goods' }
	];
	base.meals = [];
	base.shopping = [
		{
			id: 'rec-item',
			name: 'chickpeas',
			quantity: 2,
			unit: 'can',
			checked: false,
			sourceKey: 'recipe:curry'
		},
		{
			id: 'manual-item',
			name: 'naan',
			quantity: 4,
			unit: 'each',
			checked: false
		},
		{
			id: 'checked-hist',
			name: 'cumin',
			quantity: 1,
			unit: 'jar',
			checked: true,
			sourceKey: 'week:2026-11-23'
		}
	];

	// Schedule two meals across two weeks -> creates two week:* scopes initially
	const withTwoWeeks = applyButlerCommands(
		base,
		[
			{
				type: 'meal.upsert',
				meal: { id: 'm-sun', date: '2026-12-06', slot: 'Dinner', recipeId: 'curry', servings: 2 }
			},
			{
				type: 'meal.upsert',
				meal: { id: 'm-wed', date: '2026-12-09', slot: 'Dinner', recipeId: 'curry', servings: 2 }
			}
		],
		saturdayNow
	).state;
	assert.equal(
		withTwoWeeks.shopping.filter((i) => !i.checked && i.sourceKey?.startsWith('week:')).length,
		2
	);

	// Omitted-date shopping.generate consolidates from today onward into range:2026-12-05..2026-12-09, retiring both week:* scopes and deducting 1 can pantry stock once ((2 + 2) - 1 = 3)
	const consolidated = applyButlerCommands(
		withTwoWeeks,
		[{ type: 'shopping.generate' }],
		saturdayNow
	).state;
	assert.equal(
		consolidated.shopping.some((i) => !i.checked && i.sourceKey?.startsWith('week:')),
		false
	);
	const rangeRow = consolidated.shopping.find(
		(i) => !i.checked && i.sourceKey === 'range:2026-12-05..2026-12-09'
	);
	assert.ok(rangeRow);
	assert.equal(rangeRow.quantity, 3);
	assert.ok(consolidated.shopping.some((i) => i.id === 'rec-item' && !i.checked));
	assert.ok(consolidated.shopping.some((i) => i.id === 'manual-item' && !i.checked));
	assert.ok(consolidated.shopping.some((i) => i.id === 'checked-hist' && i.checked));

	// Check off all rows in range:2026-12-05..2026-12-09 via shopping.upsert, then schedule a new meal via meal.upsert -> syncs week:2026-12-14
	const afterCheckoffAndNewMeal = applyButlerCommands(
		consolidated,
		[
			{
				type: 'shopping.upsert',
				item: { ...rangeRow, checked: true }
			},
			{
				type: 'meal.upsert',
				meal: { id: 'm-mon-2', date: '2026-12-14', slot: 'Dinner', recipeId: 'curry', servings: 2 }
			}
		],
		saturdayNow
	).state;
	assert.equal(
		afterCheckoffAndNewMeal.shopping.find(
			(i) => i.id === rangeRow.id && i.checked && i.sourceKey === 'range:2026-12-05..2026-12-09'
		)?.quantity,
		3
	);
	assert.equal(
		afterCheckoffAndNewMeal.shopping.find((i) => !i.checked && i.sourceKey === 'week:2026-12-14')
			?.quantity,
		1
	);
});

test('shopping.upsert sets, preserves, and clears ShoppingItem.note without pinning generated quantities while keeping all 19 strict command variants', () => {
	const jsonSchema = z.toJSONSchema(ButlerResponseSchema) as Record<string, any>;
	const variants: Record<string, any>[] =
		jsonSchema.properties?.commands?.items?.oneOf ??
		jsonSchema.properties?.commands?.items?.anyOf ??
		[];
	assert.equal(variants.length, 19);
	for (const variant of variants) {
		assert.equal(variant.additionalProperties, false);
	}
	const upsertVariant = variants.find(
		(variant) => variant.properties?.type?.const === 'shopping.upsert'
	);
	assert.ok(upsertVariant);
	assert.equal(upsertVariant.properties?.item?.additionalProperties, false);
	assert.equal(upsertVariant.properties?.item?.properties?.note?.maxLength, 200);

	// Rejects >200 char notes and unknown extra keys
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.upsert',
			item: {
				id: 'milk-1',
				name: 'milk',
				quantity: 1,
				unit: 'L',
				checked: false,
				note: 'x'.repeat(201)
			}
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'shopping.upsert',
			item: {
				id: 'milk-1',
				name: 'milk',
				quantity: 1,
				unit: 'L',
				checked: false,
				extraField: 'nope'
			}
		}).success,
		false
	);

	// Schedule a meal so week:2026-12-07 has an uncustomized generated row
	const now = new Date(2026, 11, 7, 12, 0, 0);
	const initial = createNewUserState();
	const pasta: Recipe = {
		...createInitialState().recipes[0],
		id: 'garlic-pasta',
		title: 'Garlic Butter Pasta',
		servings: 2,
		ingredients: [{ name: 'butter', quantity: 2, unit: 'tbsp', note: 'unsalted' }]
	};
	initial.recipes = [pasta];
	const scheduled = applyButlerCommands(
		initial,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'mon-pasta',
					date: '2026-12-07',
					slot: 'Dinner',
					recipeId: 'garlic-pasta',
					servings: 2
				}
			}
		],
		now
	).state;
	const butterRow = scheduled.shopping.find((item) => item.name === 'butter')!;
	assert.ok(butterRow);
	assert.equal('customized' in butterRow, false);
	assert.equal('note' in butterRow, false);

	// 1. Adding a shopper note via shopping.upsert does NOT mark the generated row customized
	const withNote = applyButlerCommands(
		scheduled,
		[
			{
				type: 'shopping.upsert',
				item: {
					id: butterRow.id,
					name: butterRow.name,
					quantity: butterRow.quantity,
					unit: butterRow.unit,
					checked: false,
					sourceKey: butterRow.sourceKey,
					note: '  Kerrygold foil block  '
				}
			}
		],
		now
	).state;
	const notedButter = withNote.shopping.find((item) => item.id === butterRow.id)!;
	assert.equal(notedButter.note, 'Kerrygold foil block');
	assert.equal('customized' in notedButter, false);

	// 2. Scaling planned meal servings automatically rescales quantity (2 -> 4 tbsp) while keeping note intact
	const rescaled = applyButlerCommands(
		withNote,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: 'mon-pasta',
					date: '2026-12-07',
					slot: 'Dinner',
					recipeId: 'garlic-pasta',
					servings: 4
				}
			}
		],
		now
	).state;
	const rescaledButter = rescaled.shopping.find((item) => item.name === 'butter')!;
	assert.equal(rescaledButter.quantity, 4);
	assert.equal(rescaledButter.note, 'Kerrygold foil block');
	assert.equal('customized' in rescaledButter, false);

	// 3. Omitting note on shopping.upsert (e.g. checking off row) preserves existing note
	const checkedKeepNote = applyButlerCommands(
		rescaled,
		[
			{
				type: 'shopping.upsert',
				item: {
					id: rescaledButter.id,
					name: rescaledButter.name,
					quantity: rescaledButter.quantity,
					unit: rescaledButter.unit,
					checked: true,
					sourceKey: rescaledButter.sourceKey
				}
			}
		],
		now
	).state;
	assert.equal(
		checkedKeepNote.shopping.find((item) => item.id === rescaledButter.id)?.note,
		'Kerrygold foil block'
	);

	// 4. Passing note: "" clears ShoppingItem.note and omits the empty key
	const clearedNote = applyButlerCommands(
		rescaled,
		[
			{
				type: 'shopping.upsert',
				item: {
					id: rescaledButter.id,
					name: rescaledButter.name,
					quantity: rescaledButter.quantity,
					unit: rescaledButter.unit,
					checked: false,
					sourceKey: rescaledButter.sourceKey,
					note: ''
				}
			}
		],
		now
	).state;
	const clearedButter = clearedNote.shopping.find((item) => item.id === rescaledButter.id)!;
	assert.equal('note' in clearedButter, false);
});

test('Ask Basil [meal.reopen, meal.upsert, meal.complete] batch scales a cooked meal from 2 to 4 servings cleanly, keeps duplicate-reduction guard active, and reverses on note conversion', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	let current = createInitialState();
	const meal = { ...current.meals[0]!, servings: 2 };
	current.meals = [meal];
	const recipe = current.recipes.find((item) => item.id === meal.recipeId)!;
	recipe.servings = 2;
	recipe.ingredients = [{ name: 'flour', quantity: 400, unit: 'g' }];
	current.pantry = [
		{ id: 'lot-flour', name: 'flour', quantity: 1_000, unit: 'g', category: 'Baking' }
	];
	current.shopping = [];

	// First cook 2 servings (400 g) -> leaves 600 g
	const cooked2 = applyButlerCommands(
		current,
		[{ type: 'meal.complete', id: meal.id, deductPantry: true, leftoverServings: 0 }],
		now
	).state;
	assert.equal(cooked2.pantry.find((p) => p.id === 'lot-flour')?.quantity, 600);

	// Duplicate-reduction guard still blocks manual duplicate reductions paired with meal.complete (deductPantry: true)
	const rescaleCommands = [
		{ type: 'meal.reopen' as const, id: meal.id },
		{
			type: 'meal.upsert' as const,
			meal: {
				id: meal.id,
				date: meal.date,
				slot: meal.slot as 'Breakfast' | 'Lunch' | 'Dinner',
				recipeId: meal.recipeId,
				servings: 4
			}
		},
		{ type: 'meal.complete' as const, id: meal.id, deductPantry: true, leftoverServings: 1 }
	];
	assert.throws(
		() =>
			applyButlerCommands(
				cooked2,
				[
					...rescaleCommands,
					{
						type: 'pantry.upsert',
						item: { id: 'lot-flour', name: 'flour', quantity: 200, unit: 'g', category: 'Baking' }
					}
				],
				new Date('2026-10-23T19:00:00Z')
			),
		/Meal completion already deducts recipe ingredients from the pantry/
	);

	// Ask Basil scales cooked meal from 2 to 4 servings (800 g) in one batch -> deducts 4 servings ONCE (leaving 200 g)
	const rescaled = applyButlerCommands(cooked2, rescaleCommands, new Date('2026-10-23T19:00:00Z'));
	assert.equal(rescaled.state.pantry.find((p) => p.id === 'lot-flour')?.quantity, 200);
	assert.deepEqual(rescaled.state.meals[0]?.pantryDeductions, [
		{ pantryId: 'lot-flour', name: 'flour', quantity: 800, unit: 'g', category: 'Baking' }
	]);

	// Converting the completed meal into a note via meal.upsert restores the 800 g back to 1,000 g
	const asNote = applyButlerCommands(
		rescaled.state,
		[
			{
				type: 'meal.upsert',
				meal: {
					id: meal.id,
					date: meal.date,
					slot: meal.slot as 'Breakfast' | 'Lunch' | 'Dinner',
					note: 'Dined out instead'
				}
			}
		],
		new Date('2026-10-23T20:00:00Z')
	).state;
	assert.equal(asNote.pantry.find((p) => p.id === 'lot-flour')?.quantity, 1_000);
	assert.equal(asNote.meals[0]?.completedAt, undefined);
	assert.equal(asNote.meals[0]?.pantryDeductions, undefined);
});

test('ButlerChat .butler-context-bar renders bound scheduled meal date, slot, and cooked state without extra controls', async () => {
	const svelte = await import('svelte');
	const { render } = await import('svelte/server');
	const {
		compileSvelteServer,
		componentModule,
		createSvelteRuntimeShims,
		defaultFocusStub,
		iconProxy,
		loadSvelteServerComponent,
		noopComponentModule,
		readRepoFile
	} = await import('./helpers/svelte-vm-registry.ts');

	const baseAllowlist = {
		...createSvelteRuntimeShims('server'),
		svelte,
		'@lucide/svelte': iconProxy,
		'#lib/focus.ts': defaultFocusStub,
		'#lib/action-labels.ts': await import('../src/lib/action-labels.ts'),
		'#lib/ai-continuation.ts': await import('../src/lib/ai-continuation.ts'),
		'#lib/butler-chat.ts': await import('../src/lib/butler-chat.ts'),
		'./BasilAvatar.svelte': noopComponentModule,
		'./ChatMarkdown.svelte': noopComponentModule,
		'./StatusRegion.svelte': noopComponentModule
	};
	const loadServer = (relPath: string, extra: Record<string, unknown> = {}) =>
		loadSvelteServerComponent(
			compileSvelteServer(readRepoFile(relPath), relPath),
			{ ...baseAllowlist, ...extra },
			{},
			relPath
		);
	const DialogCloseButtonServer = loadServer('src/lib/components/DialogCloseButton.svelte');
	const ToggleButtonServer = loadServer('src/lib/components/ToggleButton.svelte');
	const ButlerChatServer = loadServer('src/lib/components/ButlerChat.svelte', {
		'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButtonServer),
		'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
	});

	const kitchen = createInitialState();
	const recipe = {
		...structuredClone(kitchen.recipes[0]!),
		id: 'lemon-herb-chicken',
		title: 'Lemon-Herb Chicken',
		servings: 2,
		steps: ['Season chicken.', 'Sear skin-side down.', 'Roast until golden.']
	};

	const scheduledHtml = render(ButlerChatServer, {
		props: {
			kitchen,
			owner: 'user-1:house-1',
			open: true,
			activeRecipe: recipe,
			activeRecipeServings: 4,
			activeRecipeCompletedSteps: [0],
			activeMealSummary: 'Scheduled · Tue, Dec 8 · Dinner',
			request: async () => ({ reply: 'At once.', commands: [] }),
			apply: () => snapshotButlerKitchen(kitchen)
		}
	}).body;

	assert.match(
		scheduledHtml,
		/<span class="butler-context-meta[^"]*">Scheduled · Tue, Dec 8 · Dinner · 4 servings · 1 of 3 steps done<\/span>/
	);
	const contextCopyMatch = scheduledHtml.match(
		/<div class="butler-context-copy[^"]*">([\s\S]*?)<\/div>/
	);
	assert.ok(contextCopyMatch);
	assert.doesNotMatch(contextCopyMatch[1], /<button|<input|<select/);

	const cookedHtml = render(ButlerChatServer, {
		props: {
			kitchen,
			owner: 'user-1:house-1',
			open: true,
			activeRecipe: recipe,
			activeRecipeServings: 4,
			activeRecipeCompletedSteps: [],
			activeMealSummary: 'Scheduled · Tue, Dec 8 · Dinner · Cooked Dec 8',
			request: async () => ({ reply: 'At once.', commands: [] }),
			apply: () => snapshotButlerKitchen(kitchen)
		}
	}).body;

	assert.match(
		cookedHtml,
		/<span class="butler-context-meta[^"]*">Scheduled · Tue, Dec 8 · Dinner · Cooked Dec 8 · 4 servings · 0 of 3 steps done<\/span>/
	);
});

test('+page.svelte propagates bound meal identity through askButler, cook handoffs, applied-card opens, and clears stale bindings', async () => {
	const svelte = await import('svelte');
	const statusMod = await import('../src/lib/status.ts');
	const {
		compileSvelteClientScript,
		createPageModulePreset,
		injectScriptHook,
		loadSvelteClientComponent,
		makeMemoryStorage,
		readRepoFile,
		svelteClient
	} = await import('./helpers/svelte-vm-registry.ts');

	const hookedPageSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onBoundMealButlerInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: typeof kitchen) { kitchen = v; },
		get user() { return user; },
		set user(v: typeof user) { user = v; },
		get modal() { return modal; },
		set modal(v: string) { modal = v; },
		get apiKey() { return apiKey; },
		set apiKey(v: string) { apiKey = v; },
		get selected() { return selected; },
		get selectedMealId() { return selectedMealId; },
		get selectedMealServings() { return selectedMealServings; },
		get selectedDetailHasCustomServings() { return selectedDetailHasCustomServings; },
		get selectedDetailNutritionMode() { return selectedDetailNutritionMode; },
		get selectedDetailScrollTop() { return selectedDetailScrollTop; },
		get selectedDetailResumeFocusTarget() { return selectedDetailResumeFocusTarget; },
		get selectedDetailTab() { return selectedDetailTab; },
		get cookingMealId() { return cookingMealId; },
		get cookingRecipeId() { return cookingRecipeId; },
		get cookingServings() { return cookingServings; },
		get plannedCookMealId() { return plannedCookMealId; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(v: boolean) { butlerOpen = v; },
		get pinnedButlerRecipeId() { return pinnedButlerRecipeId; },
		get resumeSelectedMealId() { return resumeSelectedMealId; },
		get activeButlerMeal() { return activeButlerMeal; },
		get activeButlerMealSummary() { return activeButlerMealSummary; },
		setRecipeDetail(v: any) { recipeDetail = v; },
		setButlerChat(v: any) { butlerChat = v; },
		openRecipeDetail,
		askBasilFromRecipe,
		openAppliedButlerRecipe,
		askButler,
		applyButler
	});
`,
		'src/routes/+page.svelte'
	);

	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');
	const aiPayloads: Array<Record<string, any>> = [];
	const closeCalls: Array<{ restoreRecipe?: boolean } | undefined> = [];
	let api: any;
	const storage = makeMemoryStorage();

	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({ svelte }),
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
			RangeError,
			DOMException,
			AbortController,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			CSS: { escape: (value: string) => value },
			document: {
				activeElement: null,
				documentElement: {
					dataset: {},
					style: { setProperty() {} }
				},
				getElementById: () => null,
				querySelector: () => null,
				addEventListener() {},
				removeEventListener() {}
			},
			window: {
				innerWidth: 1280,
				location: { assign: () => {}, reload: () => {} },
				matchMedia: () => ({
					matches: false,
					addEventListener() {},
					removeEventListener() {}
				}),
				addEventListener() {},
				removeEventListener() {},
				scrollTo() {}
			},
			navigator: { onLine: true },
			localStorage: storage,
			sessionStorage: storage,
			fetch: async (input: string | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith('/api/ai')) {
					const payload = JSON.parse(String(init?.body ?? '{}'));
					aiPayloads.push(payload);
					return new Response(JSON.stringify({ reply: 'Very good.', commands: [] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				if (url.startsWith('/api/auth')) {
					return new Response(
						JSON.stringify({ ok: true, user: api?.user ?? null, authMode: 'local' }),
						{
							status: 200,
							headers: { 'Content-Type': 'application/json' }
						}
					);
				}
				if (url.endsWith('/api/state')) {
					return new Response(JSON.stringify({ state: api?.kitchen ?? null }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						ok: true,
						providers: [],
						accounts: [],
						configured: false,
						mode: 'unavailable'
					}),
					{
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					}
				);
			},
			__onBoundMealButlerInit(exposed: any) {
				api = exposed;
			}
		}
	});

	const dispose = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});

	try {
		const initial = createInitialState();
		const chicken: Recipe = {
			...structuredClone(initial.recipes[0]!),
			id: 'lemon-herb-chicken',
			title: 'Lemon-Herb Chicken',
			servings: 2,
			steps: ['Season chicken.', 'Roast until golden.']
		};
		const soup: Recipe = {
			...structuredClone(initial.recipes[1]!),
			id: 'tomato-soup',
			title: 'Tomato Soup',
			servings: 2
		};
		const now = new Date();
		const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		const futureDate = addDaysToCalendarKey(today, 2);

		api.user = {
			id: 'u1',
			name: 'Sam',
			email: 'sam@example.com',
			householdId: 'h1',
			role: 'owner'
		};
		api.apiKey = 'sk-test-bound-meal';
		api.setButlerChat({
			close: async (options?: { restoreRecipe?: boolean }) => {
				closeCalls.push(options);
			},
			reopen: async () => {}
		});
		api.kitchen = {
			...structuredClone(initial),
			recipes: [chicken, soup],
			meals: [
				{
					id: 'meal-today-lunch',
					date: today,
					slot: 'Lunch',
					recipeId: chicken.id,
					servings: 2
				},
				{
					id: 'meal-future-dinner',
					date: futureDate,
					slot: 'Dinner',
					recipeId: chicken.id,
					servings: 4
				}
			]
		};

		// 1. Opening Basil from Tuesday's planned meal includes selectedMealId in askButler and formats activeButlerMealSummary
		api.openRecipeDetail(chicken.id, 4, 'recipe', 'meal-future-dinner');
		api.askBasilFromRecipe(chicken, 4);
		assert.equal(api.activeButlerMeal?.id, 'meal-future-dinner');
		assert.match(api.activeButlerMealSummary ?? '', /^Scheduled · .+ · Dinner$/);
		await api.askButler('Adjust the marinade for this meal.', []);
		const firstContext = JSON.parse(aiPayloads[0].context);
		assert.equal(firstContext.selectedRecipeId, chicken.id);
		assert.equal(firstContext.selectedMealId, 'meal-future-dinner');
		assert.equal(firstContext.selectedRecipeServings, 4);

		// 2. recipe.open (mode: cook) with duplicate uncompleted meals targets bound savedMealId via openCookDialog
		await api.applyButler(
			[{ type: 'recipe.open', id: chicken.id, mode: 'cook' }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.modal, 'cookMeal');
		assert.equal(api.cookingMealId, 'meal-future-dinner');
		assert.equal(api.cookingRecipeId, chicken.id);
		assert.equal(api.cookingServings, 4);
		api.modal = '';

		// 3. Applied recipe.upsert card -> Open recipe for the same pinned recipe preserves mealId and scaled servings
		api.openRecipeDetail(chicken.id, 4, 'recipe', 'meal-future-dinner');
		api.askBasilFromRecipe(chicken, 4);
		const dairyFreeChicken: Recipe = {
			...chicken,
			tags: [...chicken.tags, 'Dairy-Free']
		};
		await api.applyButler(
			[{ type: 'recipe.upsert', recipe: dairyFreeChicken }],
			snapshotButlerKitchen(api.kitchen)
		);
		api.openAppliedButlerRecipe(chicken.id);
		assert.equal(api.selected?.id, chicken.id);
		assert.equal(api.selectedMealId, 'meal-future-dinner');
		assert.equal(api.selectedMealServings, 4);

		// 4. Opening a different recipe from an applied card clears the previous meal binding
		api.askBasilFromRecipe(dairyFreeChicken, 4);
		api.openAppliedButlerRecipe(soup.id);
		assert.equal(api.selected?.id, soup.id);
		assert.equal(api.selectedMealId, null);
		assert.equal(api.selectedMealServings, undefined);

		// 5. Completing the bound meal reflects Cooked in activeButlerMealSummary and falls back safely in cook mode
		api.openRecipeDetail(chicken.id, 4, 'recipe', 'meal-future-dinner');
		api.askBasilFromRecipe(chicken, 4);
		await api.applyButler(
			[{ type: 'meal.complete', id: 'meal-future-dinner', deductPantry: false }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.match(api.activeButlerMealSummary ?? '', /Cooked/);
		await api.applyButler(
			[{ type: 'recipe.open', id: chicken.id, mode: 'cook' }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.modal, 'cookMeal');
		assert.equal(api.cookingMealId, '');
		assert.equal(api.plannedCookMealId, 'meal-today-lunch');
		api.modal = '';

		// 6. Reassigning the bound meal to another recipe automatically clears selectedMealId and activeButlerMealSummary
		api.openRecipeDetail(chicken.id, 2, 'recipe', 'meal-today-lunch');
		api.askBasilFromRecipe(chicken, 2);
		assert.equal(api.activeButlerMeal?.id, 'meal-today-lunch');
		await api.applyButler(
			[
				{
					type: 'meal.upsert',
					meal: {
						id: 'meal-today-lunch',
						date: today,
						slot: 'Lunch',
						recipeId: soup.id,
						servings: 2
					}
				}
			],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.activeButlerMeal, null);
		assert.equal(api.activeButlerMealSummary, undefined);
		await api.askButler('What should I cook instead?', []);
		const afterReassignContext = JSON.parse(aiPayloads[1].context);
		assert.equal(afterReassignContext.selectedRecipeId, chicken.id);
		assert.equal(afterReassignContext.selectedMealId, undefined);

		// 7. Deleting the bound meal also clears selectedMealId from askButler context and hides activeButlerMealSummary
		api.openRecipeDetail(soup.id, 2, 'recipe', 'meal-today-lunch');
		api.askBasilFromRecipe(soup, 2);
		assert.equal(api.activeButlerMeal?.id, 'meal-today-lunch');
		await api.applyButler(
			[{ type: 'meal.delete', id: 'meal-today-lunch' }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.activeButlerMeal, null);
		assert.equal(api.activeButlerMealSummary, undefined);
		await api.askButler('Suggest a backup lunch.', []);
		const afterDeleteContext = JSON.parse(aiPayloads[2].context);
		assert.equal(afterDeleteContext.selectedRecipeId, soup.id);
		assert.equal(afterDeleteContext.selectedMealId, undefined);

		// 8. Reopening the pinned recipe via openAppliedButlerRecipe or recipe.open restores scroll, tab, nutrition mode, and meal binding without ask-basil focus
		api.kitchen = {
			...api.kitchen,
			meals: [
				{
					id: 'meal-pinned-restore',
					date: futureDate,
					slot: 'Dinner',
					recipeId: chicken.id,
					servings: 4
				}
			]
		};
		api.openRecipeDetail(chicken.id, 4, 'recipe', 'meal-pinned-restore');
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 4,
				customServings: undefined,
				nutritionMode: 'scaled',
				tab: 'nutrition',
				scrollTop: 740,
				completedSteps: [0]
			})
		});
		api.askBasilFromRecipe(chicken, 4);
		api.openAppliedButlerRecipe(chicken.id);
		assert.equal(api.selected?.id, chicken.id);
		assert.equal(api.selectedDetailScrollTop, 740);
		assert.equal(api.selectedDetailTab, 'nutrition');
		assert.equal(api.selectedDetailNutritionMode, 'scaled');
		assert.equal(api.selectedMealId, 'meal-pinned-restore');
		assert.equal(api.selectedMealServings, 4);
		assert.equal(api.selectedDetailResumeFocusTarget, null);

		api.askBasilFromRecipe(chicken, 4);
		await api.applyButler(
			[{ type: 'recipe.open', id: chicken.id }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.selected?.id, chicken.id);
		assert.equal(api.selectedDetailScrollTop, 740);
		assert.equal(api.selectedDetailTab, 'nutrition');
		assert.equal(api.selectedDetailNutritionMode, 'scaled');
		assert.equal(api.selectedMealId, 'meal-pinned-restore');
		assert.equal(api.selectedMealServings, 4);
		assert.equal(api.selectedDetailResumeFocusTarget, null);

		// 9. Opening a different recipe via openAppliedButlerRecipe or recipe.open resets scroll, tab, and meal binding
		api.askBasilFromRecipe(chicken, 4);
		api.openAppliedButlerRecipe(soup.id);
		assert.equal(api.selected?.id, soup.id);
		assert.equal(api.selectedDetailScrollTop, 0);
		assert.equal(api.selectedDetailTab, 'recipe');
		assert.equal(api.selectedMealId, null);
		assert.equal(api.selectedDetailResumeFocusTarget, null);

		api.openRecipeDetail(chicken.id, 4, 'recipe', 'meal-pinned-restore');
		api.askBasilFromRecipe(chicken, 4);
		await api.applyButler(
			[{ type: 'recipe.open', id: soup.id }],
			snapshotButlerKitchen(api.kitchen)
		);
		assert.equal(api.selected?.id, soup.id);
		assert.equal(api.selectedDetailScrollTop, 0);
		assert.equal(api.selectedDetailTab, 'recipe');
		assert.equal(api.selectedMealId, null);
		assert.equal(api.selectedDetailResumeFocusTarget, null);
	} finally {
		dispose();
		statusMod.resetStatus();
	}
});

test('pantry.upsert supports explicit minQuantity, preserves existing minQuantity when omitted, and keeps thresholds across merges and new items', () => {
	// Command schema rejects non-positive or out-of-range minQuantity values
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'pantry.upsert',
			item: {
				id: 'p-bad-zero',
				name: 'Milk',
				quantity: 1,
				unit: 'l',
				category: 'Dairy',
				minQuantity: 0
			}
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'pantry.upsert',
			item: {
				id: 'p-bad-neg',
				name: 'Milk',
				quantity: 1,
				unit: 'l',
				category: 'Dairy',
				minQuantity: -2
			}
		}).success,
		false
	);
	assert.equal(
		ButlerCommandSchema.safeParse({
			type: 'pantry.upsert',
			item: {
				id: 'p-bad-high',
				name: 'Milk',
				quantity: 1,
				unit: 'l',
				category: 'Dairy',
				minQuantity: 1_000_001
			}
		}).success,
		false
	);

	const initial = createNewUserState();
	initial.pantry = [
		{
			id: 'p-milk',
			name: 'Milk',
			quantity: 2,
			unit: 'l',
			category: 'Dairy',
			minQuantity: 3
		},
		{
			id: 'p-flour',
			name: 'Flour',
			quantity: 500,
			unit: 'g',
			category: 'Baking',
			minQuantity: 1000
		}
	];

	// 1. Omitting minQuantity on an existing ID preserves the saved threshold
	const omitCmd = ButlerCommandSchema.parse({
		type: 'pantry.upsert',
		item: {
			id: 'p-milk',
			name: 'Milk',
			quantity: 1,
			unit: 'l',
			category: 'Dairy'
		}
	});
	const afterOmit = applyButlerCommands(initial, [omitCmd]).state;
	assert.equal(afterOmit.pantry.find((item) => item.id === 'p-milk')?.quantity, 1);
	assert.equal(afterOmit.pantry.find((item) => item.id === 'p-milk')?.minQuantity, 3);

	// 2. Omitting minQuantity while changing to a compatible unit converts and preserves it
	const unitConvertCmd = ButlerCommandSchema.parse({
		type: 'pantry.upsert',
		item: {
			id: 'p-milk',
			name: 'Milk',
			quantity: 500,
			unit: 'ml',
			category: 'Dairy'
		}
	});
	const afterUnitConvert = applyButlerCommands(afterOmit, [unitConvertCmd]).state;
	assert.equal(afterUnitConvert.pantry.find((item) => item.id === 'p-milk')?.minQuantity, 3000);

	// 3. Explicit minQuantity on an existing ID is parsed without stripping and updates the threshold
	const explicitUpdateCmd = ButlerCommandSchema.parse({
		type: 'pantry.upsert',
		item: {
			id: 'p-milk',
			name: 'Milk',
			quantity: 2,
			unit: 'l',
			category: 'Dairy',
			minQuantity: 4
		}
	});
	assert.equal(explicitUpdateCmd.type === 'pantry.upsert' && explicitUpdateCmd.item.minQuantity, 4);
	const afterExplicitUpdate = applyButlerCommands(afterUnitConvert, [explicitUpdateCmd]).state;
	assert.equal(afterExplicitUpdate.pantry.find((item) => item.id === 'p-milk')?.minQuantity, 4);

	// 4. Creating a brand-new undated pantry item with explicit minQuantity retains it
	const createNewCmd = ButlerCommandSchema.parse({
		type: 'pantry.upsert',
		item: {
			id: 'p-oats',
			name: 'Rolled Oats',
			quantity: 2,
			unit: 'cups',
			category: 'Grains',
			minQuantity: 5
		}
	});
	const afterCreate = applyButlerCommands(afterExplicitUpdate, [createNewCmd]).state;
	assert.equal(afterCreate.pantry.find((item) => item.id === 'p-oats')?.minQuantity, 5);

	// 5. Merging a new undated upsert into an existing compatible lot preserves destination minQuantity when omitted
	const mergeOmitCmd = ButlerCommandSchema.parse({
		type: 'pantry.upsert',
		item: {
			id: 'p-flour-more',
			name: 'Flour',
			quantity: 250,
			unit: 'g',
			category: 'Baking'
		}
	});
	const afterMergeOmit = applyButlerCommands(afterCreate, [mergeOmitCmd]).state;
	const flourAfterMergeOmit = afterMergeOmit.pantry.find((item) => item.id === 'p-flour');
	assert.equal(flourAfterMergeOmit?.quantity, 750);
	assert.equal(flourAfterMergeOmit?.minQuantity, 1000);

	// 6. Merging with an explicit minQuantity updates (and converts) the destination threshold
	const mergeExplicitCmd = ButlerCommandSchema.parse({
		type: 'pantry.upsert',
		item: {
			id: 'p-flour-kg',
			name: 'Flour',
			quantity: 0.5,
			unit: 'kg',
			category: 'Baking',
			minQuantity: 1.5
		}
	});
	const afterMergeExplicit = applyButlerCommands(afterMergeOmit, [mergeExplicitCmd]).state;
	const flourAfterMergeExplicit = afterMergeExplicit.pantry.find((item) => item.id === 'p-flour');
	assert.equal(flourAfterMergeExplicit?.quantity, 1250);
	assert.equal(flourAfterMergeExplicit?.minQuantity, 1500);
});

test('pantry.upsert passes meal and recipe context so short-dated additions do not retire checked rows for later meals', () => {
	const now = new Date('2026-12-08T12:00:00Z');
	const base = createNewUserState();
	const recipe = {
		...base.recipes[0]!,
		id: 'r-chowder',
		title: 'Milk Chowder',
		servings: 2,
		ingredients: [{ name: 'Milk', quantity: 2, unit: 'cup' }]
	};
	const current: AppState = {
		...base,
		pantry: [],
		recipes: [recipe],
		meals: [
			{
				id: 'm-sun',
				date: '2026-12-13',
				slot: 'Dinner',
				recipeId: recipe.id,
				servings: 2
			}
		],
		shopping: [
			{
				id: 'chk-milk',
				name: 'Milk',
				quantity: 2,
				unit: 'cup',
				checked: true,
				sourceKey: 'week:2026-12-07'
			}
		]
	};

	const afterShortDated = applyButlerCommands(
		current,
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'lot-milk-short',
					name: 'Milk',
					quantity: 2,
					unit: 'cup',
					category: 'Dairy',
					expires: '2026-12-10'
				}
			}
		],
		now
	).state;
	assert.equal(afterShortDated.shopping.length, 1);
	assert.equal(afterShortDated.shopping[0]?.checked, true);
	assert.equal(afterShortDated.shopping[0]?.quantity, 2);
});

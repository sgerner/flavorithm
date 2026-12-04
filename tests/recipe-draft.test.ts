import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import {
	buildShoppingList,
	formatQuantityText as domainFormatQuantityText,
	parseQuantityText as domainParseQuantityText
} from '#lib/domain.ts';
import { recipeNeedsNutritionRefresh, reconcileShoppingList } from '#lib/kitchen-workflows.ts';
import { createBlankRecipe } from '#lib/recipe-collection.ts';
import {
	applyImportedRecipeSave,
	emptyImportSession,
	type ImportSession
} from '#lib/import-session.ts';
import {
	applyPastedSteps,
	createDraftBaseline,
	describeInvalidControl,
	displayDraftQuantityInput,
	formatDraftQuantityInputs,
	formatIngredientQuantity,
	hasIngredientsOrServingsChanged,
	hasNutritionChanged,
	hasRecipeEditorChanges,
	insertDraftItem,
	isDraftNutritionStale,
	isValidNutrition,
	isValidServings,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	MAX_SERVINGS,
	MAX_SHOPPING_QUANTITY,
	moveDraftItem,
	normalizeDraftQuantityInput,
	NUTRITION_FIELDS,
	openClosedImportNotes,
	parseIngredientQuantity,
	parsePastedSteps,
	shouldOpenDraftNutrition,
	validateRecipeDraft
} from '#lib/recipe-draft.ts';
import { formatQuantityText, parseQuantityText } from '#lib/recipe-scraper.ts';
import type { Recipe } from '#lib/types.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const { validateAppState } = await import('#lib/server/db.ts');

test('insertDraftItem appends, inserts below a row, handles empty lists, and enforces limits', () => {
	const emptyInsert = insertDraftItem<string>([], -1, 'first', MAX_DRAFT_STEPS);
	assert.deepEqual(emptyInsert, { items: ['first'], index: 0 });

	const appended = insertDraftItem(['a', 'b', 'c'], 2, 'd', MAX_DRAFT_STEPS);
	assert.deepEqual(appended, { items: ['a', 'b', 'c', 'd'], index: 3 });

	const insertedBelowFirst = insertDraftItem(['a', 'b', 'c'], 0, 'a2', MAX_DRAFT_STEPS);
	assert.deepEqual(insertedBelowFirst, { items: ['a', 'a2', 'b', 'c'], index: 1 });

	const fullIngredients = Array.from({ length: MAX_DRAFT_INGREDIENTS }, (_, i) => `item-${i}`);
	assert.equal(
		insertDraftItem(fullIngredients, fullIngredients.length - 1, 'extra', MAX_DRAFT_INGREDIENTS),
		null
	);

	const fullSteps = Array.from({ length: MAX_DRAFT_STEPS }, (_, i) => `step-${i}`);
	assert.equal(insertDraftItem(fullSteps, 0, 'extra', MAX_DRAFT_STEPS), null);
});

test('moveDraftItem reorders adjacent rows and rejects boundary moves without mutating source', () => {
	const original = ['step 1', 'step 2', 'step 3', 'step 4'];
	assert.equal(moveDraftItem(original, 0, -1), null);
	assert.equal(moveDraftItem(original, 3, 1), null);

	const movedUp = moveDraftItem(original, 3, -1);
	assert.deepEqual(movedUp, {
		items: ['step 1', 'step 2', 'step 4', 'step 3'],
		index: 2
	});
	assert.deepEqual(original, ['step 1', 'step 2', 'step 3', 'step 4']);

	const movedDown = moveDraftItem(original, 1, 1);
	assert.deepEqual(movedDown, {
		items: ['step 1', 'step 3', 'step 2', 'step 4'],
		index: 2
	});
});

test('hasRecipeEditorChanges detects scalar, tag, list, and nutrition edits and ignores reverted edits', () => {
	const baseDraft = structuredClone(seedRecipes[0]);
	const initial = {
		draft: structuredClone(baseDraft),
		tagsText: baseDraft.tags.join(', ')
	};

	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: structuredClone(baseDraft),
			tagsText: baseDraft.tags.join(', ')
		}),
		false
	);

	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: structuredClone(baseDraft),
			tagsText: `${baseDraft.tags.join(', ')}, quick`
		}),
		true
	);

	const reorderedSteps = structuredClone(baseDraft);
	[reorderedSteps.steps[0], reorderedSteps.steps[1]] = [
		reorderedSteps.steps[1],
		reorderedSteps.steps[0]
	];
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: reorderedSteps,
			tagsText: initial.tagsText
		}),
		true
	);

	const clearedNutrition = structuredClone(baseDraft);
	(clearedNutrition.nutrition as Record<string, unknown>).calories = null;
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: clearedNutrition,
			tagsText: initial.tagsText
		}),
		true
	);

	const appendedIngredient = structuredClone(baseDraft);
	appendedIngredient.ingredients.push({ name: '', quantity: 1, unit: 'piece' });
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: appendedIngredient,
			tagsText: initial.tagsText
		}),
		true
	);
});

test('openClosedImportNotes opens closed ancestor disclosures and describeInvalidControl formats readable alerts', () => {
	const outer = {
		open: false,
		parentElement: null as { closest(selector: string): unknown } | null
	};
	const inner = {
		open: false,
		parentElement: {
			closest: (selector: string) => (selector === 'details.import-notes' ? outer : null)
		}
	};
	const nutritionInput = {
		type: 'number',
		min: '0',
		max: '1000000',
		validity: { rangeUnderflow: true },
		getAttribute: () => null,
		closest: (selector: string) => {
			if (selector === 'details.import-notes') return inner;
			if (selector === 'label') return { textContent: 'Calories (kcal)' };
			return null;
		}
	};

	assert.equal(openClosedImportNotes(nutritionInput), true);
	assert.equal(inner.open, true);
	assert.equal(outer.open, true);
	assert.equal(openClosedImportNotes(nutritionInput), false);
	assert.equal(
		describeInvalidControl(nutritionInput),
		'Enter a number from 0 to 1,000,000 for Calories (kcal).'
	);

	const ingredientInput = {
		type: 'text',
		validity: { valueMissing: true },
		getAttribute: (name: string) => (name === 'aria-label' ? 'Ingredient 3' : null),
		closest: () => null
	};
	assert.equal(describeInvalidControl(ingredientInput), 'Enter a value for Ingredient 3.');
});

test('all 8 nutrition fields enforce 0..1000000 bounds matching server persistence', () => {
	const keys = [
		'calories',
		'fat',
		'saturatedFat',
		'sodium',
		'carbs',
		'fiber',
		'sugar',
		'protein'
	] as const;
	for (const key of keys) {
		const validZero = structuredClone(seedRecipes[0]);
		validZero.nutrition[key] = 0;
		assert.ok(validateAppState({ ...createNewUserState(), recipes: [validZero] }));

		const validMax = structuredClone(seedRecipes[0]);
		validMax.nutrition[key] = 1_000_000;
		assert.ok(validateAppState({ ...createNewUserState(), recipes: [validMax] }));

		const negative = structuredClone(seedRecipes[0]);
		negative.nutrition[key] = -1;
		assert.equal(validateAppState({ ...createNewUserState(), recipes: [negative] }), null);

		const overMax = structuredClone(seedRecipes[0]);
		overMax.nutrition[key] = 1_000_001;
		assert.equal(validateAppState({ ...createNewUserState(), recipes: [overMax] }), null);
	}
});

function sampleDraft(overrides: Partial<Recipe> = {}): Recipe {
	const base = structuredClone(seedRecipes[0]);
	delete base.nutritionStale;
	return {
		...base,
		id: 'imported-draft',
		servings: 4,
		ingredients: [
			{ name: 'Chickpeas', quantity: 2, unit: 'cans' },
			{ name: 'Spinach', quantity: 150, unit: 'g' }
		],
		steps: ['Warm the chickpeas.', 'Fold in spinach and serve.'],
		nutrition: {
			calories: 320,
			fat: 8,
			saturatedFat: 1,
			sodium: 410,
			carbs: 42,
			fiber: 11,
			sugar: 5,
			protein: 18
		},
		...overrides
	};
}

test('unchanged drafts and non-ingredient edits keep nutritionStale false', () => {
	const draft = sampleDraft();
	const baseline = createDraftBaseline(draft);

	draft.title = '  Skillet Chickpeas & Greens  ';
	draft.steps.push('  Season with lemon juice.  ', '   ');
	draft.description = 'Quick pantry supper.';

	assert.equal(hasIngredientsOrServingsChanged(draft, baseline), false);
	assert.equal(hasNutritionChanged(draft.nutrition, baseline.nutrition), false);
	assert.equal(isDraftNutritionStale(draft, baseline), false);

	const result = validateRecipeDraft(draft, {
		baseline,
		assumptions: ['Assumed canned drained chickpeas.']
	});
	assert.equal(result.ok, true);
	if (!result.ok) return;
	assert.equal(result.recipe.title, 'Skillet Chickpeas & Greens');
	assert.equal(result.recipe.steps.length, 3);
	assert.equal(result.recipe.nutritionStale, false);
	assert.deepEqual(result.recipe.importNotes, ['Assumed canned drained chickpeas.']);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [result.recipe] }));
});

test('editing quantities, ingredients, or servings without nutrition edits marks nutritionStale true', () => {
	const original = sampleDraft();
	const baseline = createDraftBaseline(original);

	const quantityEdited = structuredClone(original);
	quantityEdited.ingredients[0].quantity = 3;
	assert.equal(baseline.ingredients[0].quantity, 2);
	assert.equal(isDraftNutritionStale(quantityEdited, baseline), true);
	const savedQuantity = validateRecipeDraft(quantityEdited, { baseline });
	assert.equal(savedQuantity.ok, true);
	if (savedQuantity.ok) assert.equal(savedQuantity.recipe.nutritionStale, true);

	const servingsEdited = structuredClone(original);
	servingsEdited.servings = 6;
	assert.equal(baseline.servings, 4);
	const savedServings = validateRecipeDraft(servingsEdited, { baseline });
	assert.equal(savedServings.ok, true);
	if (savedServings.ok) assert.equal(savedServings.recipe.nutritionStale, true);

	const unitEdited = structuredClone(original);
	unitEdited.ingredients[1].unit = 'oz';
	assert.equal(isDraftNutritionStale(unitEdited, baseline), true);

	const addedIngredient = structuredClone(original);
	addedIngredient.ingredients.push({ name: 'Olive oil', quantity: 1, unit: 'tbsp' });
	assert.equal(isDraftNutritionStale(addedIngredient, baseline), true);
});

test('manual nutrition overrides keep nutritionStale false even when quantities or servings change', () => {
	const draft = sampleDraft();
	const baseline = createDraftBaseline(draft);

	draft.ingredients[0].quantity = 4;
	draft.servings = 6;
	draft.nutrition.calories = 380;
	draft.nutrition.protein = 22;

	assert.equal(hasIngredientsOrServingsChanged(draft, baseline), true);
	assert.equal(hasNutritionChanged(draft.nutrition, baseline.nutrition), true);
	assert.equal(isDraftNutritionStale(draft, baseline), false);

	const result = validateRecipeDraft(draft, { baseline });
	assert.equal(result.ok, true);
	if (!result.ok) return;
	assert.equal(result.recipe.nutritionStale, false);
	assert.equal(result.recipe.nutrition.calories, 380);
	assert.equal(result.recipe.nutrition.protein, 22);
});

test('shouldOpenDraftNutrition opens disclosure for stale or invalid drafts and preserves partial-macro staleness until manually edited', () => {
	assert.equal(shouldOpenDraftNutrition(null, null), false);
	assert.equal(shouldOpenDraftNutrition(undefined, undefined), false);

	const completeDraft = sampleDraft();
	const completeBaseline = createDraftBaseline(completeDraft);
	assert.equal(shouldOpenDraftNutrition(completeDraft, completeBaseline), false);

	const servingsChanged = structuredClone(completeDraft);
	servingsChanged.servings = 6;
	assert.equal(shouldOpenDraftNutrition(servingsChanged, completeBaseline), true);

	const partialMacroImport = sampleDraft({
		nutrition: {
			calories: 280,
			fat: 0,
			saturatedFat: 0,
			sodium: 0,
			carbs: 0,
			fiber: 0,
			sugar: 0,
			protein: 32
		},
		nutritionStale: true
	});
	const partialBaseline = createDraftBaseline(partialMacroImport);
	assert.equal(shouldOpenDraftNutrition(partialMacroImport, partialBaseline), true);

	const uneditedValidation = validateRecipeDraft(partialMacroImport, {
		baseline: partialBaseline
	});
	assert.equal(uneditedValidation.ok, true);
	if (!uneditedValidation.ok) return;
	assert.equal(uneditedValidation.recipe.nutritionStale, true);

	const session: ImportSession = {
		...emptyImportSession(),
		draft: structuredClone(partialMacroImport),
		baseline: partialBaseline,
		reviewingDraft: true
	};
	const savedUnedited = applyImportedRecipeSave(
		createNewUserState(),
		session,
		uneditedValidation.recipe
	);
	assert.equal(savedUnedited.saved.nutritionStale, true);
	assert.equal(
		!savedUnedited.saved.nutritionStale && savedUnedited.saved.nutrition.protein >= 25,
		false
	);

	const manuallyCompleted = structuredClone(partialMacroImport);
	manuallyCompleted.nutrition.fat = 7;
	manuallyCompleted.nutrition.carbs = 24;
	assert.equal(shouldOpenDraftNutrition(manuallyCompleted, partialBaseline), false);
	const editedValidation = validateRecipeDraft(manuallyCompleted, { baseline: partialBaseline });
	assert.equal(editedValidation.ok, true);
	if (!editedValidation.ok) return;
	assert.equal(editedValidation.recipe.nutritionStale, false);

	const invalidMacroDraft = sampleDraft();
	invalidMacroDraft.nutrition.calories = -5;
	assert.equal(shouldOpenDraftNutrition(invalidMacroDraft, completeBaseline), true);
});

test('invalid nutrition values fail validation and flag nutritionInvalid to open details', () => {
	for (const [key] of NUTRITION_FIELDS) {
		for (const badValue of [
			Number.NaN,
			-1,
			1_000_001,
			Number.POSITIVE_INFINITY,
			null as unknown as number
		]) {
			const draft = sampleDraft();
			draft.nutrition[key] = badValue;
			assert.equal(isValidNutrition(draft.nutrition), false);
			const result = validateRecipeDraft(draft, { baseline: createDraftBaseline(sampleDraft()) });
			assert.equal(result.ok, false);
			if (result.ok) continue;
			assert.equal(result.nutritionInvalid, true);
			assert.match(result.error, /nutrition/i);
		}
	}
});

test('rejects fractional or out-of-range servings and supports whole yields up to 10,000', () => {
	for (const invalid of [0, -2, 1.5, 2.25, 10_001, Number.NaN, null as unknown as number]) {
		assert.equal(isValidServings(invalid), false);
		const draft = sampleDraft({ servings: invalid });
		const result = validateRecipeDraft(draft, { baseline: createDraftBaseline(sampleDraft()) });
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(result.nutritionInvalid, false);
	}

	for (const valid of [1, 24, 25, 100, MAX_SERVINGS]) {
		assert.equal(isValidServings(valid), true);
		const draft = sampleDraft({ servings: valid });
		const baseline = createDraftBaseline(draft);
		const result = validateRecipeDraft(draft, { baseline });
		assert.equal(result.ok, true);
		if (!result.ok) continue;
		assert.equal(result.recipe.servings, valid);
		assert.equal(result.recipe.nutritionStale, false);
		assert.ok(
			validateAppState({
				...createNewUserState(),
				recipes: [result.recipe],
				meals: [
					{
						id: `meal-${valid}`,
						date: '2026-11-21',
						slot: 'Dinner',
						recipeId: result.recipe.id,
						servings: valid
					}
				]
			})
		);
	}
});

test('shopping reconciliation clamps scaled high-yield totals to 1,000,000 for state schema parity', () => {
	const highScaleRecipe = sampleDraft({
		id: 'bakery-batch',
		servings: 1,
		ingredients: [{ name: 'Bread flour', quantity: 500, unit: 'g' }]
	});
	const meals = [
		{
			id: 'catering-dinner',
			date: '2026-11-21',
			slot: 'Dinner',
			recipeId: highScaleRecipe.id,
			servings: MAX_SERVINGS
		}
	];
	const additions = buildShoppingList([highScaleRecipe], [], meals);
	assert.equal(additions[0]?.quantity, 5_000_000);

	const shopping = reconcileShoppingList([], additions, 'week:2026-11-16');
	assert.equal(shopping.length, 1);
	assert.equal(shopping[0].quantity, MAX_SHOPPING_QUANTITY);
	assert.ok(
		validateAppState({
			...createNewUserState(),
			recipes: [highScaleRecipe],
			meals,
			shopping
		})
	);
});

test('fraction parsing and formatting share one domain parser across edit and import forms and reject out-of-range values', () => {
	assert.equal(parseQuantityText, domainParseQuantityText);
	assert.equal(formatQuantityText, domainFormatQuantityText);

	const validCases: readonly [string, number, string][] = [
		['1/2', 0.5, '1/2'],
		['1 1/2', 1.5, '1 1/2'],
		['¾', 0.75, '3/4'],
		['2 1/4', 2.25, '2 1/4'],
		['1/3', 0.333333, '1/3'],
		['⅔', 0.666667, '2/3'],
		['0.5', 0.5, '1/2'],
		['1-3/8', 1.375, '1 3/8'],
		['⅛', 0.125, '1/8'],
		['0.3', 0.3, '0.3'],
		['1000000', 1_000_000, '1000000']
	];
	for (const [raw, expectedNumeric, expectedFormatted] of validCases) {
		assert.equal(parseQuantityText(raw), expectedNumeric, `parseQuantityText(${raw})`);
		assert.equal(parseIngredientQuantity(raw), expectedNumeric, `parseIngredientQuantity(${raw})`);
		assert.equal(formatQuantityText(expectedNumeric), expectedFormatted);
		assert.equal(formatIngredientQuantity(expectedNumeric), expectedFormatted);
		assert.equal(displayDraftQuantityInput(`  ${raw}  `, expectedNumeric), `  ${raw}  `);
		assert.deepEqual(normalizeDraftQuantityInput(`  ${raw}  `), {
			quantity: expectedNumeric,
			text: raw
		});

		const draft = sampleDraft({
			ingredients: [{ name: 'Flour', quantity: raw as unknown as number, unit: 'cup' }]
		});
		const validated = validateRecipeDraft(draft);
		assert.equal(validated.ok, true, `validateRecipeDraft should accept ${raw}`);
		if (validated.ok) {
			assert.equal(validated.recipe.ingredients[0].quantity, expectedNumeric);
			assert.ok(validateAppState({ ...createNewUserState(), recipes: [validated.recipe] }));
		}
	}

	for (const invalid of ['0', '-2', '1/0', 'abc', '1000001', '', '1 2/0']) {
		assert.equal(
			parseIngredientQuantity(invalid),
			null,
			`expected null for invalid quantity "${invalid}"`
		);
		const draft = sampleDraft({
			ingredients: [{ name: 'Flour', quantity: invalid as unknown as number, unit: 'cup' }]
		});
		const validated = validateRecipeDraft(draft);
		assert.equal(validated.ok, false);

		const invalidControl = {
			type: 'text',
			value: invalid,
			className: 'ingredient-quantity',
			getAttribute: (name: string) => {
				if (name === 'aria-label') return 'Quantity for ingredient 1';
				if (name === 'inputmode') return 'decimal';
				if (name === 'class') return 'ingredient-quantity';
				return null;
			},
			closest: () => null
		};
		assert.equal(
			describeInvalidControl(invalidControl),
			'Enter a quantity greater than 0 and up to 1,000,000 for Quantity for ingredient 1.'
		);
	}
});

test('typing 1/2 over 0.5 keeps hasRecipeEditorChanges false and preserves baseline nutritionStale state', () => {
	const base = sampleDraft({
		ingredients: [
			{ name: 'Butter', quantity: 0.5, unit: 'cup' },
			{ name: 'Milk', quantity: 1 / 3, unit: 'cup' }
		],
		nutritionStale: false
	});
	const baseline = createDraftBaseline(base);
	const initialSnapshot = {
		draft: structuredClone(base),
		tagsText: base.tags.join(', '),
		quantityInputs: ['0.5', '1/3']
	};

	const editedEquivalent = structuredClone(base);
	editedEquivalent.ingredients[0].quantity = parseIngredientQuantity('1/2')!;
	editedEquivalent.ingredients[1].quantity = parseIngredientQuantity('1/3')!;

	assert.equal(
		hasRecipeEditorChanges(initialSnapshot, {
			draft: editedEquivalent,
			tagsText: base.tags.join(', '),
			quantityInputs: ['1/2', '1/3']
		}),
		false
	);
	assert.equal(isDraftNutritionStale(editedEquivalent, baseline), false);
	assert.equal(recipeNeedsNutritionRefresh(base, editedEquivalent), false);

	const staleBase = { ...structuredClone(base), nutritionStale: true };
	const staleEdited = { ...structuredClone(editedEquivalent), nutritionStale: true };
	assert.equal(isDraftNutritionStale(staleEdited, createDraftBaseline(staleBase)), true);

	const invalidSnapshotDraft = structuredClone(base);
	invalidSnapshotDraft.ingredients[0].quantity = Number.NaN;
	assert.equal(
		hasRecipeEditorChanges(initialSnapshot, {
			draft: invalidSnapshotDraft,
			tagsText: base.tags.join(', '),
			quantityInputs: ['abc', '1/3']
		}),
		true
	);
});

test('parsePastedSteps and applyPastedSteps parse multi-line steps, skip #177/#226 group headers, replace blank rows, and enforce the 40-step limit without silent truncation', () => {
	const blank = createBlankRecipe();
	const sixStepPaste = [
		'Directions:',
		'For the batter:',
		'[Dry mix]',
		'1. Whisk the flour, baking powder, salt, and sugar in a large bowl.',
		'2) Make a well in the center and pour in milk, beaten eggs, melted butter, and vanilla.',
		'Step 3: Whisk until the batter is mostly smooth with a few small lumps.',
		'--- For cooking ---',
		'[Griddle]',
		'4. Heat a lightly oiled griddle over medium-high heat.',
		'5 - Pour 1/4 cup batter per pancake onto the griddle.',
		'6. Cook until bubbles form and flip until golden brown on both sides.'
	].join('\n');

	assert.equal(parsePastedSteps(sixStepPaste).length, 6);
	const pastedSteps = applyPastedSteps(blank.steps, sixStepPaste);
	assert.equal(pastedSteps.ok, true);
	if (!pastedSteps.ok) return;
	assert.equal(pastedSteps.firstInsertedIndex, 0);
	assert.equal(pastedSteps.steps.length, 6);
	assert.equal(
		pastedSteps.steps[0],
		'Whisk the flour, baking powder, salt, and sugar in a large bowl.'
	);
	assert.equal(
		pastedSteps.steps[1],
		'Make a well in the center and pour in milk, beaten eggs, melted butter, and vanilla.'
	);
	assert.equal(
		pastedSteps.steps[2],
		'Whisk until the batter is mostly smooth with a few small lumps.'
	);

	// Direct row paste replaces a blank middle step or inserts after a non-blank step
	const replacedBlankMid = applyPastedSteps(
		['Preheat oven.', '   ', 'Serve warm.'],
		'1. Mix.\n2. Bake.',
		{
			replaceIndex: 1
		}
	);
	assert.deepEqual(replacedBlankMid, {
		ok: true,
		steps: ['Preheat oven.', 'Mix.', 'Bake.', 'Serve warm.'],
		firstInsertedIndex: 1
	});

	const insertedAfterNonBlank = applyPastedSteps(
		['Preheat oven.', 'Serve warm.'],
		'1. Mix.\n2. Bake.',
		{
			replaceIndex: 0
		}
	);
	assert.deepEqual(insertedAfterNonBlank, {
		ok: true,
		steps: ['Preheat oven.', 'Mix.', 'Bake.', 'Serve warm.'],
		firstInsertedIndex: 1
	});

	// Empty or header-only paste returns an explicit error
	assert.deepEqual(applyPastedSteps(blank.steps, '   \nDirections:\n[Sauce]\nFor garnish:'), {
		ok: false,
		error: 'Enter at least one cooking step to add.'
	});

	// Exceeding MAX_DRAFT_STEPS returns an explicit error instead of silently truncating
	const nearStepCap = Array.from({ length: MAX_DRAFT_STEPS - 1 }, (_, idx) => `Step ${idx + 1}`);
	assert.deepEqual(applyPastedSteps(nearStepCap, '1. Finish dish.'), {
		ok: true,
		steps: [...nearStepCap, 'Finish dish.'],
		firstInsertedIndex: MAX_DRAFT_STEPS - 1
	});
	assert.deepEqual(applyPastedSteps(nearStepCap, '1. Finish dish.\n2. Overflow step.'), {
		ok: false,
		error: `Use ${MAX_DRAFT_STEPS} steps or fewer.`
	});

	const extendedHeadingSteps = applyPastedSteps(
		blank.steps,
		'Cooking directions:\n1. Toast spices.\n### Step-by-step instructions\n2. Simmer sauce.'
	);
	assert.deepEqual(extendedHeadingSteps, {
		ok: true,
		steps: ['Toast spices.', 'Simmer sauce.'],
		firstInsertedIndex: 0
	});

	// Uncommitted pasteStepsText marks RecipeEditor dirty
	const baseSnap = {
		draft: structuredClone(seedRecipes[0]),
		tagsText: seedRecipes[0].tags.join(', '),
		pasteStepsText: ''
	};
	assert.equal(
		hasRecipeEditorChanges(baseSnap, { ...baseSnap, pasteStepsText: '1. Garnish with herbs.' }),
		true
	);
	assert.equal(hasRecipeEditorChanges(baseSnap, { ...baseSnap, pasteStepsText: '   ' }), false);
});

test('formatQuantityText preserves exact 6-decimal quantities without snapping to nearby fractions or dirtying drafts', () => {
	const exactDecimals: readonly [number, string][] = [
		[0.333, '0.333'],
		[0.1254, '0.1254'],
		[0.577325, '0.577325'],
		[0.005, '0.005'],
		[0.000001, '0.000001'],
		[1.667, '1.667'],
		[0.8754, '0.8754']
	];
	for (const [quantity, expectedText] of exactDecimals) {
		assert.equal(formatQuantityText(quantity), expectedText);
		assert.equal(formatIngredientQuantity(quantity), expectedText);
		assert.equal(parseIngredientQuantity(expectedText), quantity);
	}

	const standardFractions: readonly [number, string][] = [
		[0.125, '1/8'],
		[0.166667, '1/6'],
		[0.25, '1/4'],
		[0.333333, '1/3'],
		[0.375, '3/8'],
		[0.5, '1/2'],
		[0.625, '5/8'],
		[0.666667, '2/3'],
		[0.75, '3/4'],
		[0.833333, '5/6'],
		[0.875, '7/8']
	];
	for (const [quantity, expectedFraction] of standardFractions) {
		assert.equal(formatIngredientQuantity(quantity), expectedFraction);
		assert.equal(parseIngredientQuantity(expectedFraction), quantity);
	}

	const preciseRecipe = sampleDraft({
		ingredients: [
			{ name: 'Yeast', quantity: 0.333, unit: 'tsp' },
			{ name: 'Saffron', quantity: 0.1254, unit: 'g' },
			{ name: 'Cream', quantity: 0.333333, unit: 'cup' }
		],
		nutritionStale: false
	});
	const baseline = createDraftBaseline(preciseRecipe);
	const initialInputs = formatDraftQuantityInputs(preciseRecipe.ingredients);
	assert.deepEqual(initialInputs, ['0.333', '0.1254', '1/3']);

	const blurredDraft = structuredClone(preciseRecipe);
	const blurredInputs = initialInputs.map((raw, idx) => {
		const displayed = displayDraftQuantityInput(raw, blurredDraft.ingredients[idx].quantity);
		const normalized = normalizeDraftQuantityInput(displayed)!;
		blurredDraft.ingredients[idx].quantity = normalized.quantity;
		return normalized.text;
	});
	assert.deepEqual(blurredInputs, ['0.333', '0.1254', '1/3']);

	assert.equal(
		hasRecipeEditorChanges(
			{
				draft: structuredClone(preciseRecipe),
				tagsText: preciseRecipe.tags.join(', '),
				quantityInputs: initialInputs
			},
			{
				draft: blurredDraft,
				tagsText: preciseRecipe.tags.join(', '),
				quantityInputs: blurredInputs
			}
		),
		false
	);
	assert.equal(isDraftNutritionStale(blurredDraft, baseline), false);
	assert.equal(recipeNeedsNutritionRefresh(preciseRecipe, blurredDraft), false);
});

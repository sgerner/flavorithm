import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import { buildShoppingList } from '#lib/domain.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { exportKitchenArchive } from '#lib/kitchen-export.ts';
import { recipeNeedsNutritionRefresh, reconcileShoppingList } from '#lib/kitchen-workflows.ts';
import { mergeKitchenStates } from '#lib/offline-sync.ts';
import {
	applyImportedRecipeSave,
	emptyImportSession,
	type ImportSession
} from '#lib/import-session.ts';
import {
	applyBatchRecipeTagChanges,
	applyPastedIngredientLines,
	applyPastedSteps,
	buildDraftTagPickerOptions,
	canonicalizeRecipeTagList,
	createDraftBaseline,
	createDraftTimeSyncState,
	describeInvalidControl,
	findMatchingSavedRecipe,
	formatAutoSyncedTotalTimeHelp,
	formatDraftQuantityInput,
	hasIngredientsOrServingsChanged,
	hasNutritionChanged,
	hasRecipeEditorChanges,
	insertDraftItem,
	insertDraftStep,
	isDraftNutritionStale,
	isHttpsUrl,
	isPublicHttpsHost,
	isPublicHttpsUrl,
	isPublicIpAddress,
	isValidNutrition,
	isValidServings,
	listSuggestedDraftTags,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	MAX_SERVINGS,
	MAX_SHOPPING_QUANTITY,
	moveDraftItem,
	moveDraftStep,
	normalizePinnedTags,
	resolveRecipeNutritionStale,
	normalizeRecipeSourceUrl,
	NUTRITION_FIELDS,
	openClosedImportNotes,
	formatCompactRecipeTime,
	parseDraftIngredientLines,
	parseDraftIngredientQuantity,
	parseDraftTags,
	parseHttpsUrl,
	parsePastedSteps,
	recipeDetailTimeBadges,
	recipeHandsOnTime,
	reconcileMergedRecipeDurations,
	reconcileMergedStepSections,
	recordManualDraftTotalTime,
	removeDraftStep,
	resolveCanonicalRecipeTag,
	setDraftStepSection,
	shouldOpenDraftNutrition,
	toggleDraftTagList,
	validateHttpsUrl,
	syncDraftTimeFromSubTimes,
	validateRecipeDraft
} from '#lib/recipe-draft.ts';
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

test('resolveRecipeNutritionStale handles combined edits, zero macros, untouched fixtures, and mismatched macro sources', () => {
	const zeroNutrition = {
		calories: 0,
		fat: 0,
		saturatedFat: 0,
		sodium: 0,
		carbs: 0,
		fiber: 0,
		sugar: 0,
		protein: 0
	};
	const nonZeroNutrition = {
		...zeroNutrition,
		calories: 480,
		protein: 32
	};

	// Combined quantity + non-zero macro update clears staleness when quantities match macro source.
	assert.equal(
		resolveRecipeNutritionStale({
			nutrition: nonZeroNutrition,
			previousStale: true,
			quantitiesChanged: true,
			nutritionChanged: true
		}),
		false
	);

	// Quantity-only edit marks nutrition stale.
	assert.equal(
		resolveRecipeNutritionStale({
			nutrition: nonZeroNutrition,
			previousStale: false,
			quantitiesChanged: true,
			nutritionChanged: false
		}),
		true
	);

	// Concurrent household quantity mismatch keeps nutrition stale even when non-zero macros changed.
	assert.equal(
		resolveRecipeNutritionStale({
			nutrition: nonZeroNutrition,
			previousStale: false,
			quantitiesChanged: false,
			nutritionChanged: true,
			quantitiesMismatchNutritionSource: true
		}),
		true
	);

	// All-zero macros mark stale when manual or when macros were cleared, while preserving undefined on untouched non-manual fixtures.
	assert.equal(
		resolveRecipeNutritionStale({
			nutrition: zeroNutrition,
			provenance: 'manual',
			quantitiesChanged: false,
			nutritionChanged: false
		}),
		true
	);
	assert.equal(
		resolveRecipeNutritionStale({
			nutrition: zeroNutrition,
			provenance: 'web-import',
			quantitiesChanged: false,
			nutritionChanged: true
		}),
		true
	);
	assert.equal(
		resolveRecipeNutritionStale({
			nutrition: zeroNutrition,
			provenance: 'web-import',
			previousStale: undefined,
			quantitiesChanged: false,
			nutritionChanged: false
		}),
		undefined
	);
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

test('rejects out-of-range servings and supports fractional and whole yields from 0.25 to 10,000', () => {
	for (const invalid of [0, -2, 0.24, 10_001, Number.NaN, null as unknown as number]) {
		assert.equal(isValidServings(invalid), false);
		const draft = sampleDraft({ servings: invalid });
		const result = validateRecipeDraft(draft, { baseline: createDraftBaseline(sampleDraft()) });
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(result.nutritionInvalid, false);
	}

	for (const valid of [0.25, 0.5, 1, 1.5, 2.25, 24, 25, 100, MAX_SERVINGS]) {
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

test('notes and sections track dirty edits, synchronize across step edits, and round-trip through guest storage, offline sync, and exports', async () => {
	const base = structuredClone(seedRecipes[0]);
	const initial = { draft: structuredClone(base), tagsText: base.tags.join(', ') };

	// Empty string vs undefined optional note/section/stepSections stays clean
	const withBlankOptionals = structuredClone(base);
	withBlankOptionals.ingredients[0].note = '';
	withBlankOptionals.ingredients[0].section = '';
	withBlankOptionals.stepSections = withBlankOptionals.steps.map(() => '');
	assert.equal(
		hasRecipeEditorChanges(initial, { draft: withBlankOptionals, tagsText: initial.tagsText }),
		false
	);

	// Editing ingredient.note, ingredient.section, or stepSections marks editor dirty
	const withNote = structuredClone(base);
	withNote.ingredients[0].note = '15-ounce, drained and rinsed';
	assert.equal(
		hasRecipeEditorChanges(initial, { draft: withNote, tagsText: initial.tagsText }),
		true
	);

	const withIngSection = structuredClone(base);
	withIngSection.ingredients[0].section = 'For the sauce';
	assert.equal(
		hasRecipeEditorChanges(initial, { draft: withIngSection, tagsText: initial.tagsText }),
		true
	);

	const withStepSection = structuredClone(base);
	withStepSection.stepSections = setDraftStepSection(
		undefined,
		withStepSection.steps.length,
		0,
		'Prep & sear'
	);
	assert.equal(
		hasRecipeEditorChanges(initial, { draft: withStepSection, tagsText: initial.tagsText }),
		true
	);

	// Step insert, move, and remove keep stepSections aligned
	const inserted = insertDraftStep(['Mix dough.', 'Bake.'], ['Dough', 'Bake'], 0)!;
	assert.deepEqual(inserted.steps, ['Mix dough.', '', 'Bake.']);
	assert.deepEqual(inserted.stepSections, ['Dough', '', 'Bake']);

	const moved = moveDraftStep(inserted.steps, inserted.stepSections, 2, -1)!;
	assert.deepEqual(moved.steps, ['Mix dough.', 'Bake.', '']);
	assert.deepEqual(moved.stepSections, ['Dough', 'Bake', '']);

	const removed = removeDraftStep(moved.steps, moved.stepSections, 1);
	assert.deepEqual(removed.steps, ['Mix dough.', '']);
	assert.deepEqual(removed.stepSections, ['Dough', '']);

	// Editing notes/sections alone does not mark nutritionStale
	const baseline = createDraftBaseline(base);
	const richDraft: Recipe = {
		...structuredClone(base),
		ingredients: base.ingredients.map((item, idx) => ({
			...item,
			...(idx === 0 ? { note: '  finely diced  ', section: '  Base  ' } : { note: '   ' })
		})),
		steps: [base.steps[0], '   ', ...base.steps.slice(1)],
		stepSections: ['  Sear  ', 'Ignored empty step', ...base.steps.slice(1).map(() => 'Simmer')]
	};
	const validated = validateRecipeDraft(richDraft, { baseline });
	assert.equal(validated.ok, true);
	if (!validated.ok) return;
	assert.equal(validated.recipe.nutritionStale, false);
	assert.equal(validated.recipe.ingredients[0].note, 'finely diced');
	assert.equal(validated.recipe.ingredients[0].section, 'Base');
	assert.equal('note' in validated.recipe.ingredients[1], false);
	assert.deepEqual(validated.recipe.stepSections, [
		'Sear',
		...base.steps.slice(1).map(() => 'Simmer')
	]);

	// Enforce 200-char note and 100-char section caps in validateRecipeDraft
	const overlongNote = structuredClone(base);
	overlongNote.ingredients[0].note = 'x'.repeat(201);
	assert.equal(validateRecipeDraft(overlongNote).ok, false);

	const overlongSection = structuredClone(base);
	overlongSection.ingredients[0].section = 's'.repeat(101);
	assert.equal(validateRecipeDraft(overlongSection).ok, false);

	const overlongStepSection = structuredClone(base);
	overlongStepSection.stepSections = ['h'.repeat(101)];
	assert.equal(validateRecipeDraft(overlongStepSection).ok, false);

	// Guest storage, offline sync, and kitchen export round-trip preservation + legacy compatibility
	const stateWithSections = createNewUserState();
	stateWithSections.recipes = [validated.recipe, structuredClone(seedRecipes[1])];
	assert.ok(validateAppState(stateWithSections));

	const restoredGuest = sanitizeKitchenState(JSON.parse(JSON.stringify(stateWithSections)));
	assert.deepEqual(restoredGuest.recipes[0].ingredients[0], validated.recipe.ingredients[0]);
	assert.deepEqual(restoredGuest.recipes[0].stepSections, validated.recipe.stepSections);
	assert.equal('stepSections' in restoredGuest.recipes[1], false);

	const legacyBase = createNewUserState();
	legacyBase.recipes = [structuredClone(seedRecipes[0])];
	const localEdited = structuredClone(legacyBase);
	localEdited.recipes[0] = { ...validated.recipe, id: legacyBase.recipes[0].id };
	const remoteEdited = structuredClone(legacyBase);
	remoteEdited.pantry.push({
		id: 'p-salt',
		name: 'Kosher salt',
		quantity: 1,
		unit: 'box',
		category: 'Pantry'
	});
	const merged = mergeKitchenStates(legacyBase, localEdited, remoteEdited);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.recipes[0].ingredients[0].note, 'finely diced');
	assert.equal(merged.state.recipes[0].ingredients[0].section, 'Base');
	assert.deepEqual(merged.state.recipes[0].stepSections, validated.recipe.stepSections);

	const exported = await exportKitchenArchive({
		state: merged.state,
		now: new Date('2026-11-29T00:00:00.000Z')
	});
	const parsedExport = JSON.parse(exported.json) as { state: typeof merged.state };
	const rehydrated = sanitizeKitchenState(parsedExport.state);
	assert.deepEqual(rehydrated.recipes[0].ingredients[0], merged.state.recipes[0].ingredients[0]);
	assert.deepEqual(rehydrated.recipes[0].stepSections, merged.state.recipes[0].stepSections);
});

test('parseDraftIngredientQuantity parses common fractions, mixed numbers, unicode fractions, and decimals while rejecting invalid inputs', () => {
	assert.equal(parseDraftIngredientQuantity('1/2'), 0.5);
	assert.equal(parseDraftIngredientQuantity('3/4'), 0.75);
	assert.equal(parseDraftIngredientQuantity('1 1/2'), 1.5);
	assert.equal(parseDraftIngredientQuantity('1-1/2'), 1.5);
	assert.equal(parseDraftIngredientQuantity('½'), 0.5);
	assert.equal(parseDraftIngredientQuantity('1½'), 1.5);
	assert.equal(parseDraftIngredientQuantity('2/3'), 0.666667);
	assert.equal(parseDraftIngredientQuantity('.5'), 0.5);
	assert.equal(parseDraftIngredientQuantity('2.25'), 2.25);
	assert.equal(parseDraftIngredientQuantity(4), 4);
	assert.equal(formatDraftQuantityInput(0.5), '0.5');
	assert.equal(formatDraftQuantityInput(Number.NaN), '');

	for (const bad of ['', '   ', '0', '-1', '1/0', '1/', '/2', '2 cups', 'abc', 0, -2, Number.NaN]) {
		assert.equal(parseDraftIngredientQuantity(bad), undefined);
	}
});

test('parseDraftIngredientLines and applyPastedIngredientLines parse multi-line pastes, replace untouched blank rows, and enforce limits', () => {
	const raw = '1/2 cup olive oil\n2 cloves garlic';
	assert.deepEqual(parseDraftIngredientLines(raw), [
		{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
		{ name: 'garlic', quantity: 2, unit: 'clove' }
	]);

	const fromBlank = applyPastedIngredientLines([{ name: '', quantity: 1, unit: 'piece' }], raw);
	assert.deepEqual(fromBlank, {
		ok: true,
		ingredients: [
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		],
		firstInsertedIndex: 0
	});

	const appended = applyPastedIngredientLines([{ name: 'lemon', quantity: 1, unit: 'piece' }], raw);
	assert.deepEqual(appended, {
		ok: true,
		ingredients: [
			{ name: 'lemon', quantity: 1, unit: 'piece' },
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		],
		firstInsertedIndex: 1
	});

	const replacedEmptyRow = applyPastedIngredientLines(
		[
			{ name: 'lemon', quantity: 1, unit: 'piece' },
			{ name: '', quantity: 1, unit: 'piece' },
			{ name: 'parsley', quantity: 0.25, unit: 'cup' }
		],
		raw,
		{ replaceIndex: 1 }
	);
	assert.deepEqual(replacedEmptyRow, {
		ok: true,
		ingredients: [
			{ name: 'lemon', quantity: 1, unit: 'piece' },
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' },
			{ name: 'parsley', quantity: 0.25, unit: 'cup' }
		],
		firstInsertedIndex: 1
	});

	const emptyPaste = applyPastedIngredientLines([], '   \n , ; ');
	assert.equal(emptyPaste.ok, false);

	const zeroPaste = applyPastedIngredientLines([], '0 g salt');
	assert.equal(zeroPaste.ok, false);

	const fullExisting = Array.from({ length: MAX_DRAFT_INGREDIENTS - 1 }, (_, i) => ({
		name: `item-${i}`,
		quantity: 1,
		unit: 'piece'
	}));
	const overLimit = applyPastedIngredientLines(fullExisting, raw);
	assert.equal(overLimit.ok, false);
	if (!overLimit.ok) assert.match(overLimit.error, /60 ingredients/);

	// Multi-line pastes with colon section headers and preparation notes keep canonical names and inherit empty-row sections
	const sectionedRaw = [
		'For the sauce:',
		'1 (15-ounce) can crushed tomatoes, drained',
		'2 cloves garlic, finely minced',
		'For serving:',
		'1/4 cup fresh basil, torn'
	].join('\n');
	assert.deepEqual(parseDraftIngredientLines(sectionedRaw), [
		{
			name: 'crushed tomatoes',
			quantity: 1,
			unit: 'can (15 oz)',
			note: 'drained',
			section: 'For the sauce'
		},
		{
			name: 'garlic',
			quantity: 2,
			unit: 'clove',
			note: 'finely minced',
			section: 'For the sauce'
		},
		{
			name: 'fresh basil',
			quantity: 0.25,
			unit: 'cup',
			note: 'torn',
			section: 'For serving'
		}
	]);

	const inheritedSectionPaste = applyPastedIngredientLines(
		[{ name: '', quantity: 1, unit: 'piece', section: 'Garnish' }],
		'1 lime, cut into wedges',
		{ replaceIndex: 0 }
	);
	assert.deepEqual(inheritedSectionPaste, {
		ok: true,
		ingredients: [
			{
				name: 'lime',
				quantity: 1,
				unit: 'each',
				note: 'cut into wedges',
				section: 'Garnish'
			}
		],
		firstInsertedIndex: 0
	});
});

test('isPublicHttpsUrl, hasRecipeEditorChanges, and validateRecipeDraft enforce HTTPS source, cover/URL images, and tag parity with persistence', () => {
	assert.equal(isPublicHttpsUrl('https://example.com/recipes/soup'), true);
	assert.equal(isPublicHttpsUrl('http://example.com/recipes/soup'), false);
	assert.equal(isPublicHttpsUrl('javascript:alert(1)'), false);
	assert.equal(isPublicHttpsUrl('https://user:pass@example.com/recipes/soup'), false);
	assert.equal(isPublicHttpsUrl(''), false);

	const base = sampleDraft({ source: undefined });
	const initial = { draft: structuredClone(base), tagsText: base.tags.join(', '), pasteText: '' };
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: { ...structuredClone(base), source: '' },
			tagsText: initial.tagsText,
			pasteText: '   '
		}),
		false
	);
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: { ...structuredClone(base), source: 'https://example.com/original' },
			tagsText: initial.tagsText
		}),
		true
	);
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: structuredClone(base),
			tagsText: initial.tagsText,
			pasteText: '1/2 cup olive oil'
		}),
		true
	);

	const coverPath = `/api/recipe-covers/${'a'.repeat(64)}`;
	const edited = sampleDraft({
		image: coverPath,
		source: '  https://example.com/family-recipe  '
	});
	const saved = validateRecipeDraft(edited, {
		baseline: createDraftBaseline(edited),
		tagsText: ' weeknight, vegetarian, weeknight '
	});
	assert.equal(saved.ok, true);
	if (!saved.ok) return;
	assert.deepEqual(saved.recipe.tags, ['weeknight', 'vegetarian']);
	assert.equal(saved.recipe.image, coverPath);
	assert.equal(saved.recipe.source, 'https://example.com/family-recipe');
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [saved.recipe] }));
	assert.equal(
		sanitizeKitchenState({ ...createNewUserState(), recipes: [saved.recipe] }).recipes[0]?.source,
		'https://example.com/family-recipe'
	);

	const clearedSource = sampleDraft({ source: '   ' });
	const clearedResult = validateRecipeDraft(clearedSource, {
		baseline: createDraftBaseline(clearedSource)
	});
	assert.equal(clearedResult.ok, true);
	if (!clearedResult.ok) return;
	assert.equal('source' in clearedResult.recipe, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [clearedResult.recipe] }));

	const insecureSource = sampleDraft({ source: 'http://example.com/insecure' });
	assert.equal(validateRecipeDraft(insecureSource).ok, false);
});

test('hasRecipeEditorChanges and validateRecipeDraft handle optional prepTime and cookTime, cleared number inputs, and total >= prep + cook', () => {
	const base = sampleDraft({ time: 265 });
	const initialSnap = { draft: structuredClone(base), tagsText: base.tags.join(', ') };

	// Cleared number input (null) vs initial undefined is not considered dirty.
	const clearedNullDraft = {
		...structuredClone(base),
		prepTime: null as unknown as number,
		cookTime: undefined
	};
	assert.equal(
		hasRecipeEditorChanges(initialSnap, {
			draft: clearedNullDraft,
			tagsText: base.tags.join(', ')
		}),
		false
	);

	// Setting prepTime or cookTime marks the editor dirty.
	assert.equal(
		hasRecipeEditorChanges(initialSnap, {
			draft: { ...structuredClone(base), prepTime: 15 },
			tagsText: base.tags.join(', ')
		}),
		true
	);
	assert.equal(
		hasRecipeEditorChanges(initialSnap, {
			draft: { ...structuredClone(base), cookTime: 0 },
			tagsText: base.tags.join(', ')
		}),
		true
	);

	// Clearing an existing prepTime to null marks the editor dirty.
	const withPrepSnap = {
		draft: sampleDraft({ prepTime: 15, cookTime: 10, time: 265 }),
		tagsText: base.tags.join(', ')
	};
	assert.equal(
		hasRecipeEditorChanges(withPrepSnap, {
			draft: { ...structuredClone(withPrepSnap.draft), prepTime: null as unknown as number },
			tagsText: base.tags.join(', ')
		}),
		true
	);

	// Valid prep=15, cook=10, total=265 passes and persists cleanly through SQLite state schema.
	const chillResult = validateRecipeDraft(sampleDraft({ prepTime: 15, cookTime: 10, time: 265 }));
	assert.equal(chillResult.ok, true);
	if (chillResult.ok) {
		assert.equal(chillResult.recipe.prepTime, 15);
		assert.equal(chillResult.recipe.cookTime, 10);
		assert.equal(chillResult.recipe.time, 265);
		assert.ok(validateAppState({ ...createNewUserState(), recipes: [chillResult.recipe] }));
	}

	// Valid PT0M no-cook overnight recipe (prepTime: 10, cookTime: 0, time: 490) passes.
	const overnightResult = validateRecipeDraft(
		sampleDraft({ prepTime: 10, cookTime: 0, time: 490 })
	);
	assert.equal(overnightResult.ok, true);
	if (overnightResult.ok) {
		assert.equal(overnightResult.recipe.prepTime, 10);
		assert.equal(overnightResult.recipe.cookTime, 0);
		assert.equal(overnightResult.recipe.time, 490);
	}

	// Cleared null inputs are stripped so SQLite/state schema never sees null on optional fields.
	const strippedNulls = validateRecipeDraft(clearedNullDraft);
	assert.equal(strippedNulls.ok, true);
	if (strippedNulls.ok) {
		assert.equal('prepTime' in strippedNulls.recipe, false);
		assert.equal('cookTime' in strippedNulls.recipe, false);
		assert.ok(validateAppState({ ...createNewUserState(), recipes: [strippedNulls.recipe] }));
	}

	// Rejects time < (prepTime ?? 0) + (cookTime ?? 0), prepTime + cookTime > 100,000, and non-integer or out-of-range sub-times.
	const tooShortTotal = validateRecipeDraft(sampleDraft({ prepTime: 20, cookTime: 15, time: 30 }));
	assert.equal(tooShortTotal.ok, false);
	if (!tooShortTotal.ok) {
		assert.match(tooShortTotal.error, /35 minutes/);
	}

	const overflowSubTimes = validateRecipeDraft(
		sampleDraft({ prepTime: 60_000, cookTime: 50_000, time: 100_000 })
	);
	assert.equal(overflowSubTimes.ok, false);
	if (!overflowSubTimes.ok) {
		assert.match(overflowSubTimes.error, /cannot exceed 100,000 minutes/i);
	}
	assert.equal(
		validateAppState({
			...createNewUserState(),
			recipes: [sampleDraft({ prepTime: 60_000, cookTime: 50_000, time: 100_000 })]
		}),
		null
	);

	for (const badSubTime of [-1, 2.5, 100_001, Number.NaN]) {
		assert.equal(validateRecipeDraft(sampleDraft({ prepTime: badSubTime, time: 60 })).ok, false);
		assert.equal(validateRecipeDraft(sampleDraft({ cookTime: badSubTime, time: 60 })).ok, false);
	}
});

test('recipeHandsOnTime, formatCompactRecipeTime, and recipeDetailTimeBadges handle legacy, make-ahead, and slow-cooker recipes', () => {
	const legacy = sampleDraft({ time: 90 });
	assert.equal(recipeHandsOnTime(legacy), 90);
	assert.equal(formatCompactRecipeTime(legacy), '1 hr 30 min');
	assert.deepEqual(recipeDetailTimeBadges(legacy), ['90 min']);

	const chilled = sampleDraft({ prepTime: 15, cookTime: 10, time: 265 });
	assert.equal(recipeHandsOnTime(chilled), 25);
	assert.equal(formatCompactRecipeTime(chilled), '25 min active · 4 hr 25 min total');
	assert.deepEqual(recipeDetailTimeBadges(chilled), [
		'Prep 15 min',
		'Cook 10 min',
		'Total 4 hr 25 min'
	]);

	const overnight = sampleDraft({ prepTime: 10, cookTime: 0, time: 490 });
	assert.equal(recipeHandsOnTime(overnight), 10);
	assert.equal(formatCompactRecipeTime(overnight), '10 min active · 8 hr 10 min total');
	assert.deepEqual(recipeDetailTimeBadges(overnight), [
		'Prep 10 min',
		'Cook 0 min',
		'Total 8 hr 10 min'
	]);

	const slowCooker = sampleDraft({
		title: 'Slow-Cooker Chili',
		prepTime: 15,
		cookTime: 480,
		time: 495
	});
	assert.equal(recipeHandsOnTime(slowCooker), 15);
	assert.equal(formatCompactRecipeTime(slowCooker), '15 min active · 8 hr 15 min total');
	assert.deepEqual(recipeDetailTimeBadges(slowCooker), [
		'Prep 15 min',
		'Cook 8 hr',
		'Total 8 hr 15 min'
	]);

	const directStovetop = sampleDraft({ prepTime: 10, cookTime: 20, time: 30 });
	assert.equal(recipeHandsOnTime(directStovetop), 30);
	assert.equal(formatCompactRecipeTime(directStovetop), '30 min');
	assert.deepEqual(recipeDetailTimeBadges(directStovetop), [
		'Prep 10 min',
		'Cook 20 min',
		'Total 30 min'
	]);
});

test('parseDraftIngredientQuantity and formatDraftQuantityInput round-trip six-decimal quantities, slash variants, and unicode fractions without dirtying drafts or marking nutrition stale', () => {
	assert.equal(parseDraftIngredientQuantity('1/8'), 0.125);
	assert.equal(parseDraftIngredientQuantity('1/4'), 0.25);
	assert.equal(parseDraftIngredientQuantity('1/3'), 0.333333);
	assert.equal(parseDraftIngredientQuantity('3/8'), 0.375);
	assert.equal(parseDraftIngredientQuantity('5/8'), 0.625);
	assert.equal(parseDraftIngredientQuantity('7/8'), 0.875);
	assert.equal(parseDraftIngredientQuantity('1\u20442'), 0.5);
	assert.equal(parseDraftIngredientQuantity('⅐'), 0.142857);
	assert.equal(parseDraftIngredientQuantity('⅑'), 0.111111);
	assert.equal(parseDraftIngredientQuantity('⅒'), 0.1);

	const preciseQuantities = [0.333, 0.1254, 0.577325, 0.005, 0.000001, 0.5];
	const preciseRecipe = sampleDraft({
		ingredients: preciseQuantities.map((quantity, idx) => ({
			name: `spice-${idx + 1}`,
			quantity,
			unit: 'tsp'
		}))
	});
	const baseline = createDraftBaseline(preciseRecipe);
	const roundTripped = structuredClone(preciseRecipe);
	roundTripped.ingredients = roundTripped.ingredients.map((item, idx) => {
		const formatted = idx === 5 ? '1/2' : formatDraftQuantityInput(item.quantity);
		const parsed = parseDraftIngredientQuantity(formatted);
		assert.equal(parsed, preciseQuantities[idx]);
		return { ...item, quantity: parsed! };
	});

	assert.equal(
		hasRecipeEditorChanges(
			{ draft: preciseRecipe, tagsText: preciseRecipe.tags.join(', ') },
			{ draft: roundTripped, tagsText: roundTripped.tags.join(', ') }
		),
		false
	);
	assert.equal(isDraftNutritionStale(roundTripped, baseline), false);
	const validated = validateRecipeDraft(roundTripped, { baseline });
	assert.equal(validated.ok, true);
	if (!validated.ok) return;
	assert.equal(validated.recipe.nutritionStale, false);
	assert.equal(recipeNeedsNutritionRefresh(preciseRecipe, validated.recipe), false);
	assert.deepEqual(
		validated.recipe.ingredients.map((item) => item.quantity),
		preciseQuantities
	);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [validated.recipe] }));
});

test('parsePastedSteps and applyPastedSteps split numbered and bulleted steps, strip section headers, replace starter blanks, and enforce the 40-step cap', () => {
	const raw = [
		'Instructions:',
		'[For the tofu]',
		'1. Press tofu for 15 minutes.',
		'2) Toss cubes with cornstarch and roast.',
		'---',
		'## Sauce',
		'For the glaze:',
		'- [Glaze]',
		'[]',
		'Step 3: Whisk tamari, ginger, and maple syrup.',
		'• Toss roasted tofu in warm glaze.'
	].join('\n');

	assert.deepEqual(parsePastedSteps(raw), [
		'Press tofu for 15 minutes.',
		'Toss cubes with cornstarch and roast.',
		'Whisk tamari, ginger, and maple syrup.',
		'Toss roasted tofu in warm glaze.'
	]);

	const fromStarter = applyPastedSteps([''], '1. Boil water.\n2. Cook noodles.');
	assert.deepEqual(fromStarter, {
		ok: true,
		steps: ['Boil water.', 'Cook noodles.'],
		firstInsertedIndex: 0
	});

	const appended = applyPastedSteps(['Prep greens.'], '1. Boil water.\n2. Cook noodles.');
	assert.deepEqual(appended, {
		ok: true,
		steps: ['Prep greens.', 'Boil water.', 'Cook noodles.'],
		firstInsertedIndex: 1
	});

	const replacedMiddle = applyPastedSteps(
		['Prep greens.', '   ', 'Serve warm.'],
		'1. Boil water.\n2. Cook noodles.',
		{ replaceIndex: 1 }
	);
	assert.deepEqual(replacedMiddle, {
		ok: true,
		steps: ['Prep greens.', 'Boil water.', 'Cook noodles.', 'Serve warm.'],
		firstInsertedIndex: 1
	});

	const sectionedPaste = applyPastedSteps(
		['Mix dough.', '   ', 'Spread frosting.'],
		'1. Shape rolls.\nFor the glaze:\n2. Brush warm glaze.',
		{ replaceIndex: 1, stepSections: ['Dough', 'Bake', 'Frosting'] }
	);
	assert.deepEqual(sectionedPaste, {
		ok: true,
		steps: ['Mix dough.', 'Shape rolls.', 'Brush warm glaze.', 'Spread frosting.'],
		stepSections: ['Dough', 'Bake', 'For the glaze', 'Frosting'],
		firstInsertedIndex: 1
	});

	const headersOnly = applyPastedSteps([''], 'Instructions:\n[Sauce]\n---\n   ');
	assert.deepEqual(headersOnly, {
		ok: false,
		error: 'Enter at least one cooking step to add.'
	});

	const fullSteps = Array.from({ length: MAX_DRAFT_STEPS - 1 }, (_, i) => `Step ${i + 1}`);
	const overCap = applyPastedSteps(fullSteps, '1. Extra one.\n2. Extra two.');
	assert.deepEqual(overCap, {
		ok: false,
		error: `Use ${MAX_DRAFT_STEPS} steps or fewer.`
	});

	const base = sampleDraft();
	const initial = {
		draft: structuredClone(base),
		tagsText: base.tags.join(', '),
		pasteText: '',
		pasteStepsText: ''
	};
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: structuredClone(base),
			tagsText: initial.tagsText,
			pasteStepsText: '   '
		}),
		false
	);
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: structuredClone(base),
			tagsText: initial.tagsText,
			pasteStepsText: '1. Whisk dressing.'
		}),
		true
	);

	// Single-pass decoding preserves literal encoded angle brackets in both parsePastedSteps and applyPastedSteps
	const encodedTagsPaste =
		'For the crust:\n1. Keep &lt;b&gt;crispy&lt;/b&gt; edges &amp; bake < 425°F.';
	assert.deepEqual(parsePastedSteps(encodedTagsPaste), [
		'Keep <b>crispy</b> edges & bake < 425°F.'
	]);
	assert.deepEqual(applyPastedSteps([''], encodedTagsPaste, { stepSections: [''] }), {
		ok: true,
		steps: ['Keep <b>crispy</b> edges & bake < 425°F.'],
		stepSections: ['For the crust'],
		firstInsertedIndex: 0
	});

	// Unclosed 20,000-character HTML step paste completes in linear time
	const unclosedStepPaste = `1. Simmer sauce <span ${' '.repeat(19_980)}`;
	const pasteStart = performance.now();
	const unclosedPasteResult = applyPastedSteps([''], unclosedStepPaste);
	const unclosedParsedSteps = parsePastedSteps(unclosedStepPaste);
	assert.ok(
		performance.now() - pasteStart < 200,
		'expected linear-time applyPastedSteps and parsePastedSteps on 20,000-char unclosed HTML input'
	);
	assert.equal(unclosedPasteResult.ok, true);
	if (unclosedPasteResult.ok) {
		assert.deepEqual(unclosedPasteResult.steps, ['Simmer sauce <span']);
	}
	assert.deepEqual(unclosedParsedSteps, ['Simmer sauce <span']);
});

test('hasRecipeEditorChanges and validateRecipeDraft handle sourceName and source URL validation, dirty tracking, and undefined normalization', () => {
	const base = sampleDraft({ source: undefined, sourceName: undefined });
	const initial = { draft: structuredClone(base), tagsText: base.tags.join(', ') };

	// Empty string and undefined match when untouched/reverted
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: { ...structuredClone(base), source: '', sourceName: '' },
			tagsText: initial.tagsText
		}),
		false
	);

	// Editing sourceName or source marks editor dirty
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: { ...structuredClone(base), sourceName: 'Salt, Fat, Acid, Heat' },
			tagsText: initial.tagsText
		}),
		true
	);
	assert.equal(
		hasRecipeEditorChanges(initial, {
			draft: { ...structuredClone(base), source: 'https://www.seriouseats.com/chili' },
			tagsText: initial.tagsText
		}),
		true
	);

	// Clearing existing sourceName or source marks editor dirty
	const withAttribution = {
		draft: sampleDraft({
			source: 'https://www.seriouseats.com/chili',
			sourceName: 'J. Kenji López-Alt'
		}),
		tagsText: base.tags.join(', ')
	};
	assert.equal(
		hasRecipeEditorChanges(withAttribution, {
			draft: { ...structuredClone(withAttribution.draft), source: '' },
			tagsText: withAttribution.tagsText
		}),
		true
	);
	assert.equal(
		hasRecipeEditorChanges(withAttribution, {
			draft: { ...structuredClone(withAttribution.draft), sourceName: '' },
			tagsText: withAttribution.tagsText
		}),
		true
	);

	// validateRecipeDraft trims valid attribution and omits cleared values as undefined
	const validWithBoth = validateRecipeDraft(
		sampleDraft({
			source: '  https://www.seriouseats.com/chili  ',
			sourceName: '  Salt, Fat, Acid, Heat, p. 214  '
		})
	);
	assert.equal(validWithBoth.ok, true);
	if (!validWithBoth.ok) return;
	assert.equal(validWithBoth.recipe.source, 'https://www.seriouseats.com/chili');
	assert.equal(validWithBoth.recipe.sourceName, 'Salt, Fat, Acid, Heat, p. 214');
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [validWithBoth.recipe] }));

	const clearedBoth = validateRecipeDraft(sampleDraft({ source: '   ', sourceName: '   ' }));
	assert.equal(clearedBoth.ok, true);
	if (!clearedBoth.ok) return;
	assert.equal(clearedBoth.recipe.source, undefined);
	assert.equal(clearedBoth.recipe.sourceName, undefined);
	assert.equal('source' in clearedBoth.recipe, false);
	assert.equal('sourceName' in clearedBoth.recipe, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [clearedBoth.recipe] }));

	// Rejects >200-char sourceName and unsafe/invalid source URLs
	const tooLongName = validateRecipeDraft(sampleDraft({ sourceName: 'A'.repeat(201) }));
	assert.equal(tooLongName.ok, false);

	for (const badUrl of [
		'http://insecure.example/recipe',
		'https://chef:secret@recipes.example/chili',
		'javascript:alert(1)',
		'not-a-url',
		`https://recipes.example/${'a'.repeat(4_000)}`
	]) {
		const rejected = validateRecipeDraft(sampleDraft({ source: badUrl }));
		assert.equal(rejected.ok, false, `expected ${badUrl.slice(0, 40)} to fail`);
	}
});

test('normalizeRecipeSourceUrl strips hashes, trailing slashes, tracking params, and a single leading www. on public HTTPS URLs', () => {
	assert.equal(
		normalizeRecipeSourceUrl(
			'HTTPS://Recipes.Example.COM/tomato-butter-beans/?utm_source=newsletter&UTM_MEDIUM=email&fbclid=abc123&gclid=xyz&servings=4&page=2#recipe-card'
		),
		'https://recipes.example.com/tomato-butter-beans?page=2&servings=4'
	);
	assert.equal(
		normalizeRecipeSourceUrl('https://www.example.com/tomato-butter-beans/'),
		'https://example.com/tomato-butter-beans'
	);
	assert.equal(
		normalizeRecipeSourceUrl('HTTPS://WWW.Example.COM:443/tomato-butter-beans/?utm_source=test'),
		'https://example.com/tomato-butter-beans'
	);
	assert.equal(
		normalizeRecipeSourceUrl(
			'https://www.example.com:8443/tomato-butter-beans/?b=2&utm_campaign=fall&a=1#steps'
		),
		'https://example.com:8443/tomato-butter-beans?a=1&b=2'
	);
	assert.equal(
		normalizeRecipeSourceUrl('https://www.www.example.com/recipe'),
		'https://www.example.com/recipe'
	);
	assert.equal(
		normalizeRecipeSourceUrl('https://m.example.com/recipe'),
		'https://m.example.com/recipe'
	);
	assert.equal(
		normalizeRecipeSourceUrl('https://cooking.nytimes.com/recipes/123'),
		'https://cooking.nytimes.com/recipes/123'
	);
	assert.equal(normalizeRecipeSourceUrl('https://www.com/recipe'), 'https://www.com/recipe');
	assert.equal(
		normalizeRecipeSourceUrl('https://recipes.example.com/tomato-butter-beans///'),
		'https://recipes.example.com/tomato-butter-beans'
	);
	assert.equal(
		normalizeRecipeSourceUrl('https://recipes.example.com/'),
		'https://recipes.example.com'
	);
	assert.equal(normalizeRecipeSourceUrl('http://recipes.example.com/tomato-butter-beans'), null);
	assert.equal(normalizeRecipeSourceUrl('http://www.example.com/tomato-butter-beans'), null);
	assert.equal(normalizeRecipeSourceUrl('https://localhost/recipe'), null);
	assert.equal(normalizeRecipeSourceUrl('https://127.0.0.1/recipe'), null);
	assert.equal(normalizeRecipeSourceUrl('https://user:pass@recipes.example.com/recipe'), null);
	assert.equal(normalizeRecipeSourceUrl('not a url'), null);
	assert.equal(normalizeRecipeSourceUrl(''), null);
	assert.equal(normalizeRecipeSourceUrl(undefined), null);
});

test('findMatchingSavedRecipe matches saved recipes by normalized URL or title and ignores unsaved entries', () => {
	const savedUrlRecipe = sampleDraft({
		id: 'saved-beans',
		title: 'Tomato butter beans with garlicky toast',
		source: 'https://recipes.example.com/tomato-butter-beans/',
		saved: true
	});
	const savedWwwUrlRecipe = sampleDraft({
		id: 'saved-www-soup',
		title: 'Golden Lentil Soup',
		source: 'https://www.example.com/golden-lentil-soup',
		saved: true
	});
	const savedTitleRecipe = sampleDraft({
		id: 'saved-chili',
		title: 'Weeknight Smoky Black Bean Chili',
		source: undefined,
		saved: true
	});
	const unsavedSeedRecipe = sampleDraft({
		id: 'unsaved-pasta',
		title: 'Lemon Garlic Pasta',
		source: 'https://recipes.example.com/lemon-garlic-pasta',
		saved: false
	});
	const recipes = [unsavedSeedRecipe, savedUrlRecipe, savedWwwUrlRecipe, savedTitleRecipe];

	// Matches saved URL ignoring hash, trailing slash, and tracking parameters
	const byUrl = findMatchingSavedRecipe(recipes, {
		url: 'https://recipes.example.com/tomato-butter-beans?utm_source=ig&fbclid=999#steps'
	});
	assert.deepEqual(byUrl, { recipe: savedUrlRecipe, matchedBy: 'url' });

	// Matches www. and apex URLs symmetrically while keeping non-www subdomains distinct
	assert.deepEqual(
		findMatchingSavedRecipe(recipes, {
			url: 'https://www.recipes.example.com/tomato-butter-beans'
		}),
		{ recipe: savedUrlRecipe, matchedBy: 'url' }
	);
	assert.deepEqual(
		findMatchingSavedRecipe(recipes, {
			url: 'https://example.com/golden-lentil-soup/'
		}),
		{ recipe: savedWwwUrlRecipe, matchedBy: 'url' }
	);
	assert.equal(
		findMatchingSavedRecipe(recipes, {
			url: 'https://m.example.com/golden-lentil-soup'
		}),
		null
	);

	// Prefers URL match when URL and title point to different saved recipes
	const urlPriority = findMatchingSavedRecipe(recipes, {
		url: 'https://recipes.example.com/tomato-butter-beans',
		title: 'Weeknight Smoky Black Bean Chili'
	});
	assert.deepEqual(urlPriority, { recipe: savedUrlRecipe, matchedBy: 'url' });

	// Matches normalized title with brand suffix, case, and whitespace differences
	const byTitle = findMatchingSavedRecipe(recipes, {
		title: '  weeknight   smoky black bean chili | Example Kitchen '
	});
	assert.deepEqual(byTitle, { recipe: savedTitleRecipe, matchedBy: 'title' });

	// Ignores unsaved recipes even when URL and title match
	assert.equal(
		findMatchingSavedRecipe(recipes, {
			url: 'https://recipes.example.com/lemon-garlic-pasta',
			title: 'Lemon Garlic Pasta'
		}),
		null
	);

	// Returns null when nothing matches
	assert.equal(
		findMatchingSavedRecipe(recipes, {
			url: 'https://recipes.example.com/brand-new-dish',
			title: 'Brand New Dish'
		}),
		null
	);
});

test('shared parameterized HTTPS URL and IP helpers preserve client and server validation parity', () => {
	// Default client host rules accept 192.0.1.1, 3fff::1, 2001:100::1, 2001:dbf::1
	assert.equal(isPublicHttpsHost('192.0.1.1'), true);
	assert.equal(isPublicHttpsHost('[3fff::1]'), true);
	assert.equal(isPublicHttpsHost('[2001:100::1]'), true);
	assert.equal(isPublicHttpsHost('[2001:dbf::1]'), true);
	assert.equal(isPublicHttpsHost('192.0.2.1'), false);
	assert.equal(isPublicHttpsHost('[2001:db8::1]'), false);
	assert.equal(isPublicHttpsHost('[2001::1]'), false);
	assert.equal(isPublicHttpsHost('[2002::1]'), false);

	// Server host options block 192.0.0.0/16 and extended IPv6 reserved/documentation prefixes
	const serverOpts = {
		blockIpv4Reserved192_0_0_16: true,
		blockExtendedIpv6Reserved: true
	};
	assert.equal(isPublicHttpsHost('192.0.1.1', serverOpts), false);
	assert.equal(isPublicHttpsHost('[3fff::1]', serverOpts), false);
	assert.equal(isPublicHttpsHost('[2001:100::1]', serverOpts), false);
	assert.equal(isPublicHttpsHost('[2001:dbf::1]', serverOpts), false);
	assert.equal(isPublicHttpsHost('93.184.216.34', serverOpts), true);
	assert.equal(isPublicHttpsHost('[2606:4700:4700::1111]', serverOpts), true);

	// isPublicIpAddress accepts only valid public IP literals, never domain names
	assert.equal(isPublicIpAddress('93.184.216.34', serverOpts), true);
	assert.equal(isPublicIpAddress('2606:4700:4700::1111', serverOpts), true);
	assert.equal(isPublicIpAddress('example.com', serverOpts), false);
	assert.equal(isPublicIpAddress('127.0.0.1', serverOpts), false);
	assert.equal(isPublicIpAddress('192.0.1.1', serverOpts), false);
	assert.equal(isPublicIpAddress('3fff::1', serverOpts), false);
	assert.equal(isPublicIpAddress('010.0.0.1', serverOpts), false);

	// validateHttpsUrl reports exact failure reasons
	assert.deepEqual(validateHttpsUrl(''), { ok: false, reason: 'empty' });
	assert.deepEqual(validateHttpsUrl('   ', { trim: true, allowEmpty: true }), {
		ok: true,
		url: null
	});
	assert.deepEqual(validateHttpsUrl('https://example.com/abcdef', { maxLength: 10 }), {
		ok: false,
		reason: 'too_long'
	});
	assert.deepEqual(validateHttpsUrl('not-a-url'), { ok: false, reason: 'invalid' });
	assert.deepEqual(validateHttpsUrl('http://example.com'), { ok: false, reason: 'protocol' });
	assert.deepEqual(validateHttpsUrl('https://user:pass@example.com'), {
		ok: false,
		reason: 'credentials'
	});
	assert.deepEqual(validateHttpsUrl('https://example.com:8443', { requireStandardPort: true }), {
		ok: false,
		reason: 'port'
	});
	assert.equal(validateHttpsUrl('https://example.com:443', { requireStandardPort: true }).ok, true);
	assert.deepEqual(validateHttpsUrl('https://localhost/recipe'), { ok: false, reason: 'host' });

	// Hostless mode accepts localhost/private hosts while still enforcing https and no credentials
	assert.equal(isHttpsUrl('https://localhost:8443/recipe', { requirePublicHost: false }), true);
	assert.equal(
		isHttpsUrl('https://user:pass@localhost/recipe', { requirePublicHost: false }),
		false
	);
	assert.equal(isHttpsUrl('http://localhost/recipe', { requirePublicHost: false }), false);
	assert.equal(
		parseHttpsUrl('https://127.0.0.1:8443/path', { requirePublicHost: false })?.hostname,
		'127.0.0.1'
	);
	assert.equal(parseHttpsUrl('https://127.0.0.1:8443/path'), null);
});

test('reconcileMergedRecipeDurations, reconcileMergedStepSections, and draft total-time auto-sync helpers enforce total floors, cap overflow, and align sections', () => {
	// Duration normalizer enforces prep + cook <= 100_000 and time >= prep + cook
	assert.deepEqual(
		reconcileMergedRecipeDurations(
			{ time: 30, prepTime: 20, cookTime: 25 },
			{
				base: { prepTime: 10, cookTime: 15 },
				primary: { prepTime: 20, cookTime: 15 },
				secondary: { prepTime: 10, cookTime: 25 },
				prefer: 'primary'
			}
		),
		{ time: 45, prepTime: 20, cookTime: 25 }
	);
	assert.deepEqual(
		reconcileMergedRecipeDurations(
			{ time: 90_000, prepTime: 70_000, cookTime: 60_000 },
			{
				base: { prepTime: 10_000, cookTime: 10_000 },
				primary: { prepTime: 70_000, cookTime: 10_000 },
				secondary: { prepTime: 10_000, cookTime: 60_000 },
				prefer: 'primary'
			}
		),
		{ time: 100_000, prepTime: 70_000, cookTime: 30_000 }
	);
	assert.deepEqual(
		reconcileMergedRecipeDurations(
			{ time: 90_000, prepTime: 70_000, cookTime: 60_000 },
			{
				base: { prepTime: 10_000, cookTime: 10_000 },
				primary: { prepTime: 70_000, cookTime: 10_000 },
				secondary: { prepTime: 10_000, cookTime: 60_000 },
				prefer: 'secondary'
			}
		),
		{ time: 100_000, prepTime: 40_000, cookTime: 60_000 }
	);

	// Step section alignment across inserted/moved steps and independent section edits when steps match
	const insertedAboveSection = reconcileMergedStepSections({
		baseSteps: ['Mix ricotta', 'Bake until golden'],
		baseSections: ['Filling', 'Bake'],
		primarySteps: ['Preheat oven', 'Mix ricotta', 'Bake until golden'],
		primarySections: ['', 'Filling', 'Bake'],
		secondarySteps: ['Mix ricotta', 'Bake until golden'],
		secondarySections: ['Filling', 'Finish'],
		mergedSteps: ['Preheat oven', 'Mix ricotta', 'Bake until golden'],
		prefer: 'primary'
	});
	assert.deepEqual(insertedAboveSection, {
		stepSections: ['', 'Filling', 'Finish'],
		conflict: null
	});

	const independentMatchingSteps = reconcileMergedStepSections({
		baseSteps: ['Mix ricotta', 'Simmer marinara', 'Bake'],
		baseSections: ['Prep', 'Sauce', 'Oven'],
		primarySteps: ['Mix ricotta', 'Simmer marinara', 'Bake'],
		primarySections: ['Filling', 'Sauce', 'Oven'],
		secondarySteps: ['Mix ricotta', 'Simmer marinara', 'Bake'],
		secondarySections: ['Prep', 'Sauce', 'Bake'],
		mergedSteps: ['Mix ricotta', 'Simmer marinara', 'Bake'],
		prefer: 'primary'
	});
	assert.deepEqual(independentMatchingSteps, {
		stepSections: ['Filling', 'Sauce', 'Bake'],
		conflict: null
	});

	// Draft total-time auto-sync avoids 30-min blank trap while preserving higher manual resting totals
	const blankDraft = {
		time: 30,
		prepTime: undefined as number | undefined,
		cookTime: undefined as number | undefined
	};
	let syncState = createDraftTimeSyncState(blankDraft);
	blankDraft.prepTime = 15;
	syncState.hasCustomHigherTotal = syncDraftTimeFromSubTimes(blankDraft, syncState);
	blankDraft.cookTime = 25;
	syncState.hasCustomHigherTotal = syncDraftTimeFromSubTimes(blankDraft, syncState);
	assert.equal(blankDraft.time, 40);
	assert.equal(
		formatAutoSyncedTotalTimeHelp(blankDraft, syncState.hasCustomHigherTotal),
		'Auto-synced to 15 min prep + 25 min cook'
	);

	const quickDraft = {
		time: 30,
		prepTime: undefined as number | undefined,
		cookTime: undefined as number | undefined
	};
	let quickSync = createDraftTimeSyncState(quickDraft);
	quickDraft.prepTime = 5;
	quickSync.hasCustomHigherTotal = syncDraftTimeFromSubTimes(quickDraft, quickSync);
	quickDraft.cookTime = 10;
	quickSync.hasCustomHigherTotal = syncDraftTimeFromSubTimes(quickDraft, quickSync);
	assert.equal(quickDraft.time, 15);
	assert.equal(
		formatAutoSyncedTotalTimeHelp(quickDraft, quickSync.hasCustomHigherTotal),
		'Auto-synced to 5 min prep + 10 min cook'
	);

	// Manual higher total for resting time is preserved when sub-times change below it
	quickDraft.time = 75;
	quickSync = recordManualDraftTotalTime(quickDraft, quickSync);
	assert.equal(quickSync.hasCustomHigherTotal, true);
	assert.equal(formatAutoSyncedTotalTimeHelp(quickDraft, quickSync.hasCustomHigherTotal), '');
	quickDraft.prepTime = 10;
	quickSync.hasCustomHigherTotal = syncDraftTimeFromSubTimes(quickDraft, quickSync);
	assert.equal(quickDraft.time, 75);
});

test('pre-indexed canonical tag lookups preserve exact-over-variant precedence, first-match tie breaking, separator-only tags, non-string filtering, and batch retained-vs-household precedence', () => {
	// Exact case-insensitive match beats earlier stem variant
	const variantBeforeExact = ['desserts', 'Dessert', 'high-protein', 'High Protein'];
	assert.equal(resolveCanonicalRecipeTag('dessert', variantBeforeExact), 'Dessert');
	assert.deepEqual(canonicalizeRecipeTagList(['dessert', 'high_protein'], variantBeforeExact), [
		'Dessert',
		'high-protein'
	]);
	assert.deepEqual(parseDraftTags('dessert, DESSERTS, high protein', variantBeforeExact), [
		'Dessert',
		'High Protein'
	]);
	assert.deepEqual(normalizePinnedTags(['dessert', 'high_protein'], variantBeforeExact), [
		'Dessert',
		'high-protein'
	]);
	assert.deepEqual(toggleDraftTagList([], 'dessert', variantBeforeExact), ['Dessert']);

	// First-seen tie-breaking for both exact lowercase and variant match keys
	const tieBreakExisting = ['Dessert', 'dessert', 'high-protein', 'high protein'];
	assert.deepEqual(canonicalizeRecipeTagList(['DESSERT', 'high_protein'], tieBreakExisting), [
		'Dessert',
		'high-protein'
	]);

	// Separator-only tags return normalized label unchanged when match key is empty
	assert.equal(resolveCanonicalRecipeTag('  ---  ', ['dessert', '---']), '---');
	assert.deepEqual(canonicalizeRecipeTagList(['  ---  ', '---', '___', 'dessert'], ['Dessert']), [
		'---',
		'___',
		'Dessert'
	]);
	const separatorPicker = buildDraftTagPickerOptions(['---', 'Dessert'], ['---']);
	assert.deepEqual(
		separatorPicker.map((opt) => ({ label: opt.label, selected: opt.selected })),
		[
			{ label: '---', selected: true },
			{ label: 'Dessert', selected: false }
		]
	);
	assert.deepEqual(listSuggestedDraftTags(['---', 'Dessert', 'Quick'], ['---']), [
		'Dessert',
		'Quick'
	]);

	// Non-string and empty entries in rawTags and existingTags are ignored safely
	const mixedExisting = [
		null as unknown as string,
		undefined as unknown as string,
		42 as unknown as string,
		'   ',
		'Weeknight Dinner'
	];
	const mixedRaw = [
		null as unknown as string,
		123 as unknown as string,
		'   ',
		'weeknight-dinners',
		'Fresh'
	];
	assert.deepEqual(canonicalizeRecipeTagList(mixedRaw, mixedExisting), [
		'Weeknight Dinner',
		'Fresh'
	]);
	assert.deepEqual(normalizePinnedTags(mixedRaw, mixedExisting), ['Weeknight Dinner', 'Fresh']);

	// applyBatchRecipeTagChanges preserves two-tier retained-vs-household precedence
	const r1 = sampleDraft({ id: 'batch-1', tags: ['desserts', 'high-protein'] });
	const r2 = sampleDraft({ id: 'batch-2', tags: ['weeknight'] });
	const household = ['Dessert', 'High Protein', 'meal-prep'];
	const batchResult = applyBatchRecipeTagChanges(
		[r1, r2],
		['batch-1', 'batch-2'],
		{ addTags: ['dessert', 'meal prep'], removeTags: [] },
		household
	);
	assert.equal(batchResult.updatedCount, 2);
	// r1 keeps its retained labels ('desserts', 'high-protein') and resolves new addition via household ('meal-prep')
	assert.deepEqual(batchResult.recipes[0]?.tags, ['desserts', 'high-protein', 'meal-prep']);
	// r2 resolves both additions via household ('Dessert', 'meal-prep')
	assert.deepEqual(batchResult.recipes[1]?.tags, ['weeknight', 'Dessert', 'meal-prep']);

	// Retained exact match beats household exact match, while household exact beats retained variant when resolving additions
	const r3 = sampleDraft({ id: 'batch-3', tags: ['  dessert  '] });
	const r3Applied = applyBatchRecipeTagChanges([r3], ['batch-3'], { addTags: ['quick-meals'] }, [
		'Dessert',
		'Quick Meal'
	]);
	assert.equal(r3Applied.updatedCount, 1);
	assert.deepEqual(r3Applied.recipes[0]?.tags, ['dessert', 'Quick Meal']);
});

test('canonical tag helpers scale linearly at 500 and 1,000 household tags', () => {
	for (const tagCount of [500, 1000]) {
		const householdTags = Array.from({ length: tagCount }, (_, idx) => `household-tag-${idx}`);
		const tagsText = `${householdTags.slice(0, 12).join(', ')}, household tag 15, brand-new-tag`;
		const recipes = Array.from({ length: 50 }, (_, idx) =>
			sampleDraft({
				id: `scale-recipe-${idx}`,
				tags: Array.from(
					{ length: 10 },
					(_, t) => householdTags[(idx * 7 + t) % householdTags.length]!
				)
			})
		);
		const targetIds = recipes.map((r) => r.id);

		const start = performance.now();
		const parsed = parseDraftTags(tagsText, householdTags);
		const pickerOptions = buildDraftTagPickerOptions(householdTags, parsed);
		const suggestions = listSuggestedDraftTags(householdTags, parsed, 10);
		const batch = applyBatchRecipeTagChanges(
			recipes,
			targetIds,
			{ addTags: ['household tag 1', 'batch-added-tag'], removeTags: ['household-tag-0'] },
			householdTags
		);
		const elapsedMs = performance.now() - start;

		assert.equal(parsed.length, 14);
		assert.equal(parsed[12], 'household-tag-15');
		assert.equal(pickerOptions.length, tagCount + 1);
		assert.equal(pickerOptions.filter((opt) => opt.selected).length, 14);
		assert.equal(suggestions.length, 10);
		assert.equal(batch.updatedCount, 50);
		assert.equal(batch.cappedRecipeCount, 0);
		assert.equal(batch.skippedTagCount, 0);
		assert.ok(
			elapsedMs < 500,
			`expected indexed canonical tag operations for ${tagCount} household tags to finish in <500ms, took ${elapsedMs.toFixed(1)}ms`
		);
	}

	// Pre-indexed batch tag updates still report accurate cappedRecipeCount/skippedTagCount and retained-vs-household precedence
	const bigHousehold = Array.from({ length: 1000 }, (_, idx) => `Household-${idx}`);
	bigHousehold.push('Dessert', 'Quick Meal');
	const fullRetained = ['desserts', ...Array.from({ length: 29 }, (_, idx) => `household-${idx}`)];
	const cappedRecipe = sampleDraft({ id: 'indexed-cap', tags: fullRetained });
	const roomyRecipe = sampleDraft({ id: 'indexed-roomy', tags: ['household-0'] });
	const combinedCap = applyBatchRecipeTagChanges(
		[cappedRecipe, roomyRecipe],
		['indexed-cap', 'indexed-roomy'],
		{ addTags: ['dessert', 'quick-meals', 'extra-new'] },
		bigHousehold
	);
	assert.equal(combinedCap.updatedCount, 1);
	assert.equal(combinedCap.cappedRecipeCount, 1);
	assert.equal(combinedCap.skippedTagCount, 2);
	// 'dessert' was deduplicated against retained 'desserts' (not counted as skipped)
	assert.equal(combinedCap.recipes[0]?.tags?.[0], 'desserts');
	assert.deepEqual(combinedCap.recipes[1]?.tags, [
		'household-0',
		'Dessert',
		'Quick Meal',
		'extra-new'
	]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_SERVINGS } from '../src/lib/recipe-draft.ts';
import {
	applyEditedRecipe,
	beginDeleteSavedRecipe,
	beginEditSavedRecipe,
	beginPlanRecipe,
	cancelEditSavedRecipe,
	clearRecipeSubflowState,
	closeModalDialog,
	completePlanMeal,
	confirmDeleteSavedRecipe,
	dismissEscapeLayer,
	isRecipeDetailInert,
	pickRecipeForPlan,
	resolveClosedRecipeDetail,
	resolveSelectedRecipe,
	type EscapeLayerState,
	type ParentModal
} from '../src/lib/recipe-subflows.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
	return {
		id: 'lemon-pasta',
		title: 'Lemon Herb Pasta',
		description: 'Bright weeknight pasta.',
		image: '',
		time: 25,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['vegetarian', 'quick'],
		ingredients: [
			{ name: 'spaghetti', quantity: 400, unit: 'g' },
			{ name: 'lemon', quantity: 2, unit: 'whole' }
		],
		steps: ['Boil pasta.', 'Toss with lemon and herbs.'],
		nutrition: {
			calories: 480,
			fat: 12,
			saturatedFat: 2,
			sodium: 310,
			carbs: 76,
			fiber: 4,
			sugar: 3,
			protein: 14
		},
		saved: true,
		...overrides
	};
}

function makeKitchen(overrides: Partial<AppState> = {}): AppState {
	return {
		pantry: [],
		recipes: [],
		meals: [],
		shopping: [],
		preferences: {
			diet: 'none',
			allergies: '',
			maxTime: 45,
			complexity: 'Easy',
			cuisines: [],
			theme: 'nosh',
			dark: false,
			provider: 'openai',
			model: 'gpt-4.1-mini'
		},
		...overrides
	};
}

function makeEscapeState(overrides: Partial<EscapeLayerState> = {}): EscapeLayerState {
	return {
		modal: '',
		editingRecipe: null,
		selectedId: null,
		selectedMealServings: undefined,
		mobileNav: false,
		plannedRecipeId: null,
		recipeToDeleteId: null,
		editingMealId: '',
		cookingMealId: '',
		memberToRemove: null,
		inviteCode: '',
		currentInviteId: '',
		resumeDialog: '',
		onboardingStatus: 'completed',
		...overrides
	};
}

test('resolveSelectedRecipe reflects live kitchen recipes across replacements and deletions', () => {
	const initial = makeRecipe({ title: 'Initial Title', servings: 4 });
	const other = makeRecipe({ id: 'chili', title: 'Smoky Chili' });

	assert.equal(resolveSelectedRecipe([initial, other], null), null);
	assert.equal(resolveSelectedRecipe([initial, other], initial.id), initial);

	// Replacing kitchen.recipes with synced/undo state returns the updated Recipe object.
	const synced = makeRecipe({ title: 'Synced Title', servings: 6, rating: 5 });
	assert.equal(resolveSelectedRecipe([synced, other], initial.id), synced);

	// Replacing kitchen.recipes without the recipe resolves to null instead of keeping a stale object.
	assert.equal(resolveSelectedRecipe([other], initial.id), null);
});

test('editing an open saved recipe preserves selectedId on cancel and updates saved recipe + nutritionStale on save', () => {
	const original = makeRecipe({ sampleSaved: true });
	const other = makeRecipe({ id: 'chili', title: 'Smoky Chili' });
	const recipes = [original, other];

	// Open RecipeEditor from RecipeDetail: selectedId stays set and wrapper becomes inert.
	const started = beginEditSavedRecipe(recipes, original.id, original.id);
	assert.ok(started);
	assert.equal(started.selectedId, original.id);
	assert.equal(started.editingRecipeMode, 'edit');
	assert.notEqual(started.editingRecipe, original);
	assert.equal(isRecipeDetailInert('', started.editingRecipe), true);

	// Mutating draft does not mutate open selected recipe if user cancels.
	started.editingRecipe.title = 'Abandoned Title';
	started.editingRecipe.ingredients[0].quantity = 999;
	assert.equal(original.title, 'Lemon Herb Pasta');
	assert.equal(original.ingredients[0].quantity, 400);

	const canceled = cancelEditSavedRecipe(started.selectedId);
	assert.equal(canceled.selectedId, original.id);
	assert.equal(canceled.editingRecipe, null);
	assert.equal(canceled.editingRecipeMode, 'edit');
	assert.equal(isRecipeDetailInert('', canceled.editingRecipe), false);

	// Saving non-ingredient/non-serving changes updates recipe without marking nutrition stale.
	const renamed = applyEditedRecipe(recipes, original.id, {
		...original,
		title: 'Weeknight Lemon Pasta'
	});
	assert.equal(renamed.editingRecipe, null);
	assert.equal(renamed.nutritionNeedsRefresh, false);
	assert.equal(renamed.selectedId, original.id);
	const renamedSelected = resolveSelectedRecipe(renamed.recipes, renamed.selectedId);
	assert.equal(renamedSelected?.title, 'Weeknight Lemon Pasta');
	assert.equal(renamedSelected?.nutritionStale, undefined);
	assert.equal('sampleSaved' in renamed.saved!, false);

	// Saving serving or ingredient changes updates recipes[0] and marks nutritionStale true.
	const rescaled = applyEditedRecipe(renamed.recipes, renamed.selectedId, {
		...renamed.saved!,
		servings: 6
	});
	assert.equal(rescaled.editingRecipe, null);
	assert.equal(rescaled.editingRecipeMode, 'edit');
	assert.equal(rescaled.nutritionNeedsRefresh, true);
	const rescaledSelected = resolveSelectedRecipe(rescaled.recipes, rescaled.selectedId);
	assert.equal(rescaledSelected?.servings, 6);
	assert.equal(rescaledSelected?.nutritionStale, true);
	assert.equal(rescaled.recipes[0], rescaledSelected);

	// Manual recipes with zero nutrition keep nutritionStale true until non-zero nutrition is entered.
	const manualZero = makeRecipe({
		id: 'manual-stew',
		provenance: 'manual',
		nutritionStale: true,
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
	});
	const manualRenamed = applyEditedRecipe([manualZero], manualZero.id, {
		...manualZero,
		title: 'Hearty Manual Stew'
	});
	assert.equal(manualRenamed.nutritionNeedsRefresh, false);
	assert.equal(
		resolveSelectedRecipe(manualRenamed.recipes, manualRenamed.selectedId)?.nutritionStale,
		true
	);

	const manualWithNutrition = applyEditedRecipe(manualRenamed.recipes, manualRenamed.selectedId, {
		...manualRenamed.saved!,
		nutrition: { ...manualRenamed.saved!.nutrition, calories: 420, protein: 28 }
	});
	assert.equal(manualWithNutrition.nutritionNeedsRefresh, false);
	assert.equal(
		resolveSelectedRecipe(manualWithNutrition.recipes, manualWithNutrition.selectedId)
			?.nutritionStale,
		false
	);

	// Combined quantity and non-zero macro edits clear nutritionStale and nutritionNeedsRefresh.
	const combinedRescaleAndMacros = applyEditedRecipe(rescaled.recipes, rescaled.selectedId, {
		...rescaled.saved!,
		servings: 8,
		ingredients: [
			...rescaled.saved!.ingredients,
			{ name: 'chicken breast', quantity: 400, unit: 'g' }
		],
		nutrition: { ...rescaled.saved!.nutrition, calories: 580, protein: 35 }
	});
	assert.equal(combinedRescaleAndMacros.nutritionNeedsRefresh, false);
	assert.equal(
		resolveSelectedRecipe(combinedRescaleAndMacros.recipes, combinedRescaleAndMacros.selectedId)
			?.nutritionStale,
		false
	);
});

test('Basil edit subflow with selectedId === null keeps selectedId null on cancel and promotes saved or unsaved recipes on save', () => {
	const savedRecipe = makeRecipe();
	const unsavedAiRecipe = makeRecipe({
		id: 'unsaved-ai',
		saved: false,
		provenance: 'ai-generated'
	});
	const starterUnsaved = makeRecipe({ id: 'starter-unsaved', saved: false });
	const recipes = [savedRecipe, unsavedAiRecipe, starterUnsaved];

	assert.equal(beginEditSavedRecipe(recipes, null, 'missing'), null);
	assert.equal(
		applyEditedRecipe(recipes, null, makeRecipe({ id: 'missing', saved: false })).saved,
		null
	);

	const startedUnsaved = beginEditSavedRecipe(recipes, unsavedAiRecipe.id, unsavedAiRecipe.id);
	assert.ok(startedUnsaved);
	assert.equal(startedUnsaved.selectedId, unsavedAiRecipe.id);
	assert.equal(startedUnsaved.editingRecipe.saved, false);
	startedUnsaved.editingRecipe.title = 'Discarded AI Edit';
	const canceledUnsaved = cancelEditSavedRecipe(startedUnsaved.selectedId);
	assert.equal(canceledUnsaved.selectedId, unsavedAiRecipe.id);
	assert.equal(canceledUnsaved.editingRecipe, null);
	assert.equal(unsavedAiRecipe.saved, false);
	assert.equal(unsavedAiRecipe.title, 'Lemon Herb Pasta');

	const promotedAi = applyEditedRecipe(recipes, startedUnsaved.selectedId, {
		...unsavedAiRecipe,
		title: 'Promoted AI Pasta',
		ingredients: [
			...unsavedAiRecipe.ingredients,
			{ name: 'chili flakes', quantity: 1, unit: 'tsp' }
		]
	});
	assert.equal(promotedAi.editingRecipe, null);
	assert.equal(promotedAi.nutritionNeedsRefresh, true);
	assert.equal(promotedAi.selectedId, unsavedAiRecipe.id);
	assert.equal(promotedAi.saved?.saved, true);
	assert.equal(promotedAi.saved?.provenance, 'ai-generated');
	assert.equal(promotedAi.saved?.nutritionStale, true);

	const startedStarter = beginEditSavedRecipe(recipes, starterUnsaved.id, starterUnsaved.id);
	assert.ok(startedStarter);
	const promotedStarter = applyEditedRecipe(recipes, startedStarter.selectedId, {
		...startedStarter.editingRecipe,
		title: 'Crispy Starter Pasta'
	});
	assert.equal(promotedStarter.saved?.saved, true);
	assert.equal(promotedStarter.nutritionNeedsRefresh, false);
	assert.equal(promotedStarter.saved?.nutritionStale, undefined);

	const started = beginEditSavedRecipe(recipes, null, savedRecipe.id);
	assert.ok(started);
	assert.equal(started.selectedId, null);

	const canceled = cancelEditSavedRecipe(started.selectedId);
	assert.equal(canceled.selectedId, null);
	assert.equal(canceled.editingRecipe, null);

	const applied = applyEditedRecipe(recipes, started.selectedId, {
		...started.editingRecipe,
		ingredients: [
			...started.editingRecipe.ingredients,
			{ name: 'parmesan', quantity: 40, unit: 'g' }
		]
	});
	assert.equal(applied.editingRecipe, null);
	assert.equal(applied.nutritionNeedsRefresh, true);
	assert.equal(applied.selectedId, savedRecipe.id);
	assert.equal(resolveSelectedRecipe(applied.recipes, applied.selectedId)?.nutritionStale, true);
});

test('delete subflow accepts saved and unsaved recipes, keeps selectedId on Keep recipe, and clears selectedId + kitchen references on confirm', () => {
	const target = makeRecipe({ rating: 5 });
	const keptRecipe = makeRecipe({ id: 'soup', title: 'Tomato Soup' });
	const unsaved = makeRecipe({ id: 'draft', saved: false, provenance: 'ai-generated' });
	const starterUnsaved = makeRecipe({ id: 'starter', saved: false });
	const kitchen = makeKitchen({
		recipes: [target, keptRecipe, unsaved, starterUnsaved],
		meals: [
			{ id: 'm1', date: '2026-11-18', slot: 'Dinner', recipeId: target.id, servings: 4 },
			{ id: 'm2', date: '2026-11-19', slot: 'Lunch', recipeId: keptRecipe.id, servings: 2 }
		],
		shopping: [
			{
				id: 's1',
				name: 'spaghetti',
				quantity: 400,
				unit: 'g',
				checked: false,
				sourceKey: `recipe:${target.id}`
			},
			{
				id: 's1-checked',
				name: 'lemon',
				quantity: 2,
				unit: 'whole',
				checked: true,
				sourceKey: `recipe:${target.id}`
			},
			{
				id: 's2',
				name: 'tomatoes',
				quantity: 4,
				unit: 'whole',
				checked: false,
				sourceKey: `recipe:${keptRecipe.id}`
			}
		],
		preferences: {
			...makeKitchen().preferences,
			ratings: { [target.id]: 5, [keptRecipe.id]: 4 }
		}
	});

	assert.equal(beginDeleteSavedRecipe(kitchen.recipes, target.id, 'missing'), null);

	const askedUnsaved = beginDeleteSavedRecipe(kitchen.recipes, unsaved.id, unsaved.id);
	assert.deepEqual(askedUnsaved, {
		selectedId: unsaved.id,
		recipeToDeleteId: unsaved.id,
		modal: 'deleteRecipe'
	});
	const askedStarter = beginDeleteSavedRecipe(
		kitchen.recipes,
		starterUnsaved.id,
		starterUnsaved.id
	);
	assert.deepEqual(askedStarter, {
		selectedId: starterUnsaved.id,
		recipeToDeleteId: starterUnsaved.id,
		modal: 'deleteRecipe'
	});
	const deletedUnsaved = confirmDeleteSavedRecipe(
		kitchen,
		unsaved.id,
		4,
		unsaved.id,
		() => '2026-11-16'
	);
	assert.ok(deletedUnsaved);
	assert.equal(deletedUnsaved.selectedId, null);
	assert.deepEqual(
		deletedUnsaved.recipes.map((r) => r.id),
		[target.id, keptRecipe.id, starterUnsaved.id]
	);

	const asked = beginDeleteSavedRecipe(kitchen.recipes, target.id, target.id);
	assert.ok(asked);
	assert.equal(asked.selectedId, target.id);
	assert.equal(asked.recipeToDeleteId, target.id);
	assert.equal(asked.modal, 'deleteRecipe');
	assert.equal(isRecipeDetailInert(asked.modal, null), true);

	// Clicking "Keep recipe" runs closeModalDialog: clears delete dialog and preserves selectedId.
	const kept = closeModalDialog(
		makeEscapeState({
			modal: asked.modal,
			selectedId: asked.selectedId,
			selectedMealServings: 6,
			recipeToDeleteId: asked.recipeToDeleteId
		})
	);
	assert.equal(kept.modal, '');
	assert.equal(kept.recipeToDeleteId, null);
	assert.equal(kept.selectedId, target.id);
	assert.equal(kept.selectedMealServings, 6);
	assert.equal(isRecipeDetailInert(kept.modal, null), false);

	// Confirming delete removes recipe, meals, shopping items, rating, and clears selectedId.
	const deleted = confirmDeleteSavedRecipe(kitchen, target.id, 6, target.id, () => '2026-11-16');
	assert.ok(deleted);
	assert.equal(deleted.selectedId, null);
	assert.equal(deleted.selectedMealServings, undefined);
	assert.equal(deleted.recipeToDeleteId, null);
	assert.equal(deleted.modal, '');
	assert.equal(deleted.impactedMealsCount, 1);
	assert.deepEqual(deleted.affectedWeeks, ['2026-11-16']);
	assert.deepEqual(
		deleted.recipes.map((r) => r.id),
		[keptRecipe.id, unsaved.id, starterUnsaved.id]
	);
	assert.deepEqual(
		deleted.meals.map((m) => m.id),
		['m2']
	);
	assert.deepEqual(
		deleted.shopping.map((s) => s.id),
		['s1-checked', 's2']
	);
	assert.deepEqual(deleted.ratings, { [keptRecipe.id]: 4 });
});

test('meal scheduling separates plannedRecipeId from selectedId across RecipeDetail and planner pickRecipe flows', () => {
	const openRecipe = makeRecipe();
	const pickedRecipe = makeRecipe({ id: 'curry', title: 'Chickpea Curry', servings: 3 });
	const recipes = [openRecipe, pickedRecipe];

	// 1. Plan from open RecipeDetail with custom servings, then cancel -> selectedId stays open.
	const fromDetail = beginPlanRecipe(openRecipe.id, openRecipe, 6, '2026-11-21');
	assert.equal(fromDetail.selectedId, openRecipe.id);
	assert.equal(fromDetail.plannedRecipeId, openRecipe.id);
	assert.equal(fromDetail.plannedServings, 6);
	assert.equal(fromDetail.modal, 'plan');

	const canceledFromDetail = closeModalDialog(
		makeEscapeState({
			modal: fromDetail.modal,
			selectedId: fromDetail.selectedId,
			selectedMealServings: 5,
			plannedRecipeId: fromDetail.plannedRecipeId
		})
	);
	assert.equal(canceledFromDetail.modal, '');
	assert.equal(canceledFromDetail.plannedRecipeId, null);
	assert.equal(canceledFromDetail.selectedId, openRecipe.id);
	assert.equal(canceledFromDetail.selectedMealServings, 5);

	// Confirming addMeal intentionally closes RecipeDetail and schedules plannedRecipeId.
	assert.deepEqual(
		completePlanMeal(recipes, openRecipe.id, '2026-11-21', 'Snack', 4, () => 'meal-1'),
		{
			ok: false,
			reason: 'missing'
		}
	);
	for (const badServings of [0, 0.24, -1, MAX_SERVINGS + 1]) {
		assert.deepEqual(
			completePlanMeal(recipes, openRecipe.id, '2026-11-21', 'Dinner', badServings, () => 'meal-1'),
			{
				ok: false,
				reason: 'invalidServings'
			}
		);
	}
	const fractionalYield = completePlanMeal(
		recipes,
		openRecipe.id,
		'2026-11-21',
		'Dinner',
		1.5,
		() => 'meal-frac'
	);
	assert.equal(fractionalYield.ok, true);
	if (fractionalYield.ok) assert.equal(fractionalYield.meal.servings, 1.5);
	const highYield = completePlanMeal(
		recipes,
		openRecipe.id,
		'2026-11-21',
		'Dinner',
		MAX_SERVINGS,
		() => 'meal-max'
	);
	assert.equal(highYield.ok, true);
	if (highYield.ok) assert.equal(highYield.meal.servings, MAX_SERVINGS);
	const scheduledFromDetail = completePlanMeal(
		recipes,
		fromDetail.plannedRecipeId,
		fromDetail.mealDate,
		'Dinner',
		fromDetail.plannedServings,
		() => 'meal-1'
	);
	assert.equal(scheduledFromDetail.ok, true);
	if (scheduledFromDetail.ok) {
		assert.deepEqual(scheduledFromDetail.meal, {
			id: 'meal-1',
			date: '2026-11-21',
			slot: 'Dinner',
			recipeId: openRecipe.id,
			servings: 6
		});
		assert.equal(scheduledFromDetail.plannedRecipeId, null);
		assert.equal(scheduledFromDetail.selectedId, null);
		assert.equal(scheduledFromDetail.selectedMealServings, undefined);
		assert.equal(scheduledFromDetail.modal, '');
		assert.equal(scheduledFromDetail.page, 'planner');
	}

	// 2. Plan via planner pickRecipe: selectedId stays null so canceling returns to planner.
	const fromPicker = pickRecipeForPlan(null, pickedRecipe, '', '2026-11-22');
	assert.equal(fromPicker.selectedId, null);
	assert.equal(fromPicker.plannedRecipeId, pickedRecipe.id);
	assert.equal(fromPicker.plannedServings, 3);
	assert.equal(fromPicker.mealDate, '2026-11-22');
	assert.equal(fromPicker.modal, 'plan');

	const canceledFromPicker = closeModalDialog(
		makeEscapeState({
			modal: fromPicker.modal,
			selectedId: fromPicker.selectedId,
			plannedRecipeId: fromPicker.plannedRecipeId
		})
	);
	assert.equal(canceledFromPicker.modal, '');
	assert.equal(canceledFromPicker.plannedRecipeId, null);
	assert.equal(canceledFromPicker.selectedId, null);
});

test('settings, onboarding, resumeDialog, and identity reset helpers preserve or clear recipe state appropriately', () => {
	const activeRecipe = makeRecipe({ nutritionStale: true });

	// Settings opened from RecipeDetail (e.g. Refresh nutrition -> needAI) keeps RecipeDetail inert, then restores on Done.
	assert.equal(isRecipeDetailInert('settings', null), true);
	const closedSettings = closeModalDialog(
		makeEscapeState({
			modal: 'settings',
			selectedId: activeRecipe.id,
			selectedMealServings: 4
		})
	);
	assert.equal(closedSettings.modal, '');
	assert.equal(closedSettings.selectedId, activeRecipe.id);
	assert.equal(isRecipeDetailInert(closedSettings.modal, null), false);

	// Settings -> Onboarding dismissed via closeModalDialog records skipped onboarding without dropping selectedId.
	const closedOnboarding = closeModalDialog(
		makeEscapeState({
			modal: 'onboarding',
			selectedId: activeRecipe.id,
			onboardingStatus: undefined
		})
	);
	assert.equal(closedOnboarding.modal, '');
	assert.equal(closedOnboarding.onboardingStatus, 'skipped');
	assert.equal(closedOnboarding.selectedId, activeRecipe.id);

	// Settings or auth opened during recipe import or pantry dictation resumes target dialog when closed.
	const resumedImport = closeModalDialog(
		makeEscapeState({
			modal: 'settings',
			resumeDialog: 'import',
			selectedId: null
		})
	);
	assert.equal(resumedImport.modal, 'import');
	assert.equal(resumedImport.resumeDialog, '');

	const resumedPantry = closeModalDialog(
		makeEscapeState({
			modal: 'auth',
			resumeDialog: 'pantry',
			selectedId: activeRecipe.id
		})
	);
	assert.equal(resumedPantry.modal, 'pantry');
	assert.equal(resumedPantry.resumeDialog, '');
	assert.equal(resumedPantry.selectedId, activeRecipe.id);

	const closedPantry = closeModalDialog(
		makeEscapeState({
			modal: 'pantry',
			resumeDialog: 'pantry',
			selectedId: activeRecipe.id
		})
	);
	assert.equal(closedPantry.modal, '');
	assert.equal(closedPantry.resumeDialog, '');
	assert.equal(closedPantry.selectedId, activeRecipe.id);

	// Unauthenticated dismissal of auth, recover, settings, or onboarding clears resumeDialog === 'household'.
	const guestClosedAuth = closeModalDialog(
		makeEscapeState({
			modal: 'auth',
			resumeDialog: 'household',
			signedIn: false
		})
	);
	assert.equal(guestClosedAuth.modal, '');
	assert.equal(guestClosedAuth.resumeDialog, '');

	const guestEscapeAuth = dismissEscapeLayer(
		{ key: 'Escape' },
		makeEscapeState({
			modal: 'auth',
			resumeDialog: 'household',
			signedIn: false
		})
	);
	assert.equal(guestEscapeAuth.dismissed, 'modal');
	assert.equal(guestEscapeAuth.state.modal, '');
	assert.equal(guestEscapeAuth.state.resumeDialog, '');

	const guestClosedRecover = closeModalDialog(
		makeEscapeState({
			modal: 'recover',
			resumeDialog: 'household',
			signedIn: false
		})
	);
	assert.equal(guestClosedRecover.modal, '');
	assert.equal(guestClosedRecover.resumeDialog, '');

	const guestClosedOnboarding = closeModalDialog(
		makeEscapeState({
			modal: 'onboarding',
			resumeDialog: 'household',
			signedIn: false
		})
	);
	assert.equal(guestClosedOnboarding.modal, '');
	assert.equal(guestClosedOnboarding.resumeDialog, '');

	// Signed-in close of auth resumes household.
	const signedInClosedAuth = closeModalDialog(
		makeEscapeState({
			modal: 'auth',
			resumeDialog: 'household',
			signedIn: true
		})
	);
	assert.equal(signedInClosedAuth.modal, 'household');
	assert.equal(signedInClosedAuth.resumeDialog, '');

	// Account, household, and freshKitchen reset helper clears all transient recipe state.
	assert.deepEqual(clearRecipeSubflowState(), {
		selectedId: null,
		selectedMealId: null,
		selectedMealServings: undefined,
		detailReturnDialog: '',
		editingRecipe: null,
		editingRecipeMode: 'edit',
		recipeToDeleteId: null,
		plannedRecipeId: null
	});

	// Closing RecipeDetail restores search only when return target is 'search' and results exist.
	assert.deepEqual(resolveClosedRecipeDetail('search', true), {
		detailReturnDialog: '',
		modal: 'search'
	});
	assert.deepEqual(resolveClosedRecipeDetail('search', false), {
		detailReturnDialog: '',
		modal: ''
	});
	assert.deepEqual(resolveClosedRecipeDetail('', true), {
		detailReturnDialog: '',
		modal: ''
	});
});

test('layered Escape ignores defaultPrevented and dismisses modal, editingRecipe, selectedId, mobileNav, then pantryDraft', () => {
	const activeRecipe = makeRecipe();
	const draft = makeRecipe({ title: 'Draft Edit' });
	const pantryEdit = { id: 'p1', quantity: 2, unit: 'g', category: 'Pantry', expires: '' };

	let state = makeEscapeState({
		modal: 'deleteRecipe',
		recipeToDeleteId: activeRecipe.id,
		editingRecipe: draft,
		editingRecipeMode: 'create',
		selectedId: activeRecipe.id,
		selectedMealServings: 6,
		butlerOpen: true,
		mobileNav: true,
		shoppingVoiceActive: true,
		shoppingEditActive: true,
		shoppingNoteEditActive: true,
		pantryDraft: pantryEdit,
		renamingMenuId: 'menu-1',
		menusPanelOpen: true
	});

	// Non-Escape keys and defaultPrevented Escape (e.g. ButlerChat or pantry input) are ignored.
	assert.equal(dismissEscapeLayer({ key: 'Enter' }, state).dismissed, 'none');
	assert.equal(
		dismissEscapeLayer({ key: 'Escape', defaultPrevented: true }, state).dismissed,
		'none'
	);

	// 1st Escape dismisses modal only.
	let step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'modal');
	state = step.state;
	assert.equal(state.modal, '');
	assert.equal(state.recipeToDeleteId, null);
	assert.equal(state.editingRecipe, draft);
	assert.equal(state.selectedId, activeRecipe.id);
	assert.equal(state.selectedMealServings, 6);
	assert.equal(state.butlerOpen, true);
	assert.equal(state.mobileNav, true);
	assert.equal(state.shoppingVoiceActive, true);
	assert.equal(state.shoppingEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 2nd Escape dismisses editingRecipe only and resets editingRecipeMode.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'editingRecipe');
	state = step.state;
	assert.equal(state.editingRecipe, null);
	assert.equal(state.editingRecipeMode, 'edit');
	assert.equal(state.selectedId, activeRecipe.id);
	assert.equal(state.selectedMealServings, 6);
	assert.equal(state.butlerOpen, true);
	assert.equal(state.mobileNav, true);
	assert.equal(state.shoppingVoiceActive, true);
	assert.equal(state.shoppingEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 3rd Escape dismisses selectedId and clears selectedMealServings, keeping butlerOpen, mobileNav, and inline states.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'selected');
	state = step.state;
	assert.equal(state.selectedId, null);
	assert.equal(state.selectedMealServings, undefined);
	assert.equal(state.butlerOpen, true);
	assert.equal(state.mobileNav, true);
	assert.equal(state.shoppingVoiceActive, true);
	assert.equal(state.shoppingEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 4th Escape dismisses butlerOpen, keeping mobileNav, shopping inline states, and pantryDraft intact.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'butler');
	state = step.state;
	assert.equal(state.butlerOpen, false);
	assert.equal(state.mobileNav, true);
	assert.equal(state.shoppingVoiceActive, true);
	assert.equal(state.shoppingEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 5th Escape dismisses mobileNav, keeping shopping inline states and pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'mobileNav');
	state = step.state;
	assert.equal(state.mobileNav, false);
	assert.equal(state.shoppingVoiceActive, true);
	assert.equal(state.shoppingEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 6th Escape dismisses shoppingVoiceActive before shoppingEditActive and pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'shoppingVoice');
	state = step.state;
	assert.equal(state.shoppingVoiceActive, false);
	assert.equal(state.shoppingEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 7th Escape dismisses shoppingEditActive before shoppingNoteEditActive and pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'shoppingEdit');
	state = step.state;
	assert.equal(state.shoppingEditActive, false);
	assert.equal(state.shoppingNoteEditActive, true);
	assert.equal(state.pantryDraft, pantryEdit);

	// 8th Escape dismisses shoppingNoteEditActive before pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'shoppingNoteEdit');
	state = step.state;
	assert.equal(state.shoppingNoteEditActive, false);
	assert.equal(state.pantryDraft, pantryEdit);

	// 9th Escape dismisses pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'pantryDraft');
	state = step.state;
	assert.equal(state.pantryDraft, null);
	assert.equal(state.renamingMenuId, 'menu-1');
	assert.equal(state.menusPanelOpen, true);

	// 10th Escape cancels inline menu rename without closing menusPanel.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'menuRename');
	state = step.state;
	assert.equal(state.renamingMenuId, '');
	assert.equal(state.menusPanelOpen, true);

	// 11th Escape closes menusPanel.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'menusPanel');
	state = step.state;
	assert.equal(state.menusPanelOpen, false);

	// 12th Escape with nothing open is a no-op.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'none');
});

test('closeModalDialog and dismissEscapeLayer restore parentModal on onboarding, delete, confirmJoin, removeMember, and leave exits', () => {
	const cases: Array<{
		modal: string;
		parentModal: ParentModal;
		expectedModal: string;
	}> = [
		{ modal: 'onboarding', parentModal: 'settings', expectedModal: 'settings' },
		{ modal: 'onboarding', parentModal: 'taste', expectedModal: 'taste' },
		{ modal: 'onboarding', parentModal: '', expectedModal: '' },
		{ modal: 'delete', parentModal: 'settings', expectedModal: 'settings' },
		{ modal: 'delete', parentModal: '', expectedModal: '' },
		{ modal: 'confirmJoin', parentModal: 'household', expectedModal: 'household' },
		{ modal: 'confirmJoin', parentModal: '', expectedModal: '' },
		{ modal: 'removeMember', parentModal: 'household', expectedModal: 'household' },
		{ modal: 'removeMember', parentModal: '', expectedModal: '' },
		{ modal: 'leave', parentModal: 'household', expectedModal: 'household' },
		{ modal: 'leave', parentModal: '', expectedModal: '' }
	];

	for (const { modal, parentModal, expectedModal } of cases) {
		const initial = makeEscapeState({
			modal,
			parentModal,
			memberToRemove: modal === 'removeMember' ? { id: 'member-2', name: 'Sam' } : null,
			onboardingStatus: modal === 'onboarding' ? undefined : 'completed'
		});
		const closed = closeModalDialog(initial);
		assert.equal(closed.modal, expectedModal, `${modal} with parentModal=${parentModal}`);
		assert.equal(closed.parentModal, '');
		if (modal === 'removeMember') {
			assert.equal(closed.memberToRemove, null);
		}
		if (modal === 'onboarding') {
			assert.equal(closed.onboardingStatus, 'skipped');
		}

		const escaped = dismissEscapeLayer({ key: 'Escape' }, initial);
		assert.equal(escaped.dismissed, 'modal');
		assert.equal(escaped.state.modal, expectedModal);
		assert.equal(escaped.state.parentModal, '');
	}
});

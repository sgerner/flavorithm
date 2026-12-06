import assert from 'node:assert/strict';
import test from 'node:test';
import {
	beginDeleteSavedRecipe,
	beginPlanRecipe,
	clearRecipeSubflowState,
	closeModalDialog,
	dismissEscapeLayer,
	isRecipeDetailInert,
	pickRecipeForPlan,
	resolveSelectedRecipe,
	type EscapeLayerState,
	type ParentModal
} from '../src/lib/recipe-subflows.ts';
import type { Recipe } from '../src/lib/types.ts';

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

test('delete subflow keeps selectedId on Keep recipe', () => {
	const target = makeRecipe({ rating: 5 });
	const keptRecipe = makeRecipe({ id: 'soup', title: 'Tomato Soup' });
	const unsaved = makeRecipe({ id: 'draft', saved: false });
	const recipes = [target, keptRecipe, unsaved];

	assert.equal(beginDeleteSavedRecipe(recipes, target.id, unsaved.id), null);

	const asked = beginDeleteSavedRecipe(recipes, target.id, target.id);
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
});

test('meal scheduling separates plannedRecipeId from selectedId across RecipeDetail and planner pickRecipe flows', () => {
	const openRecipe = makeRecipe();
	const pickedRecipe = makeRecipe({ id: 'curry', title: 'Chickpea Curry', servings: 3 });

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

	// Settings opened from RecipeDetail (e.g. Refresh nutrition -> needAI) or an active RecipeEditor keeps RecipeDetail inert, then restores on Done.
	assert.equal(isRecipeDetailInert('', activeRecipe), true);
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
		selectedMealServings: undefined,
		editingRecipe: null,
		editingRecipeMode: 'edit',
		recipeToDeleteId: null,
		plannedRecipeId: null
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
		pantryDraft: pantryEdit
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

	// 7th Escape dismisses shoppingEditActive before pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'shoppingEdit');
	state = step.state;
	assert.equal(state.shoppingEditActive, false);
	assert.equal(state.pantryDraft, pantryEdit);

	// 8th Escape dismisses pantryDraft.
	step = dismissEscapeLayer({ key: 'Escape' }, state);
	assert.equal(step.dismissed, 'pantryDraft');
	state = step.state;
	assert.equal(state.pantryDraft, null);

	// 9th Escape with nothing open is a no-op.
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

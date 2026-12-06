import type { Recipe } from '#lib/types.ts';
import { resolveClosedDialog, type ResumeDialog } from '#lib/voice-config.ts';

export type RecipeSubflowReset = {
	selectedId: null;
	selectedMealServings: undefined;
	editingRecipe: null;
	editingRecipeMode: 'edit';
	recipeToDeleteId: null;
	plannedRecipeId: null;
};

export type ParentModal = '' | 'settings' | 'taste' | 'household';

export type ModalDialogState<TMember = unknown> = {
	modal: string;
	parentModal?: ParentModal;
	selectedId: string | null;
	selectedMealServings?: number;
	plannedRecipeId: string | null;
	recipeToDeleteId: string | null;
	editingMealId: string;
	cookingMealId: string;
	memberToRemove: TMember | null;
	inviteCode: string;
	currentInviteId: string;
	resumeDialog: ResumeDialog;
	signedIn?: boolean;
	onboardingStatus?: 'completed' | 'skipped';
};

export type EscapeLayerState<
	TMember = unknown,
	TPantryDraft = unknown
> = ModalDialogState<TMember> & {
	editingRecipe: Recipe | null;
	editingRecipeMode?: 'create' | 'edit';
	butlerOpen?: boolean;
	mobileNav: boolean;
	shoppingVoiceActive?: boolean;
	shoppingEditActive?: boolean;
	pantryDraft?: TPantryDraft | null;
};

export function isRecipeDetailInert(modal: string, editingRecipe: Recipe | null): boolean {
	return Boolean(modal || editingRecipe);
}

export function resolveSelectedRecipe(recipes: Recipe[], selectedId: string | null): Recipe | null {
	if (!selectedId) return null;
	return recipes.find((item) => item.id === selectedId) ?? null;
}

export function clearRecipeSubflowState(): RecipeSubflowReset {
	return {
		selectedId: null,
		selectedMealServings: undefined,
		editingRecipe: null,
		editingRecipeMode: 'edit',
		recipeToDeleteId: null,
		plannedRecipeId: null
	};
}

export function beginDeleteSavedRecipe(
	recipes: Recipe[],
	selectedId: string | null,
	recipeId: string
): {
	selectedId: string | null;
	recipeToDeleteId: string;
	modal: 'deleteRecipe';
} | null {
	const saved = recipes.find((item) => item.id === recipeId && item.saved);
	if (!saved) return null;
	return {
		selectedId,
		recipeToDeleteId: saved.id,
		modal: 'deleteRecipe'
	};
}

export function beginPlanRecipe(
	selectedId: string | null,
	recipe: Recipe,
	servings: number | undefined,
	todayDate: string
): {
	selectedId: string | null;
	plannedRecipeId: string;
	plannedServings: number;
	mealDate: string;
	modal: 'plan';
} {
	return {
		selectedId,
		plannedRecipeId: recipe.id,
		plannedServings: servings ?? recipe.servings,
		mealDate: todayDate,
		modal: 'plan'
	};
}

export function pickRecipeForPlan(
	selectedId: string | null,
	recipe: Recipe,
	mealDate: string,
	todayDate: string
): {
	selectedId: string | null;
	plannedRecipeId: string;
	plannedServings: number;
	mealDate: string;
	modal: 'plan';
} {
	return {
		selectedId,
		plannedRecipeId: recipe.id,
		plannedServings: recipe.servings,
		mealDate: mealDate || todayDate,
		modal: 'plan'
	};
}

export function closeModalDialog<TMember = unknown>(
	state: ModalDialogState<TMember>
): ModalDialogState<TMember> {
	const next: ModalDialogState<TMember> = { ...state };
	const parentModal: ParentModal = state.parentModal ?? '';
	if (state.modal === 'plan') next.plannedRecipeId = null;
	if (state.modal === 'editMeal') next.editingMealId = '';
	if (state.modal === 'cookMeal') next.cookingMealId = '';
	if (state.modal === 'deleteRecipe') next.recipeToDeleteId = null;
	if (state.modal === 'removeMember') next.memberToRemove = null;
	if (state.modal === 'household') {
		next.inviteCode = '';
		next.currentInviteId = '';
	}
	next.parentModal = '';
	if (state.modal === 'onboarding') {
		if (!next.onboardingStatus) next.onboardingStatus = 'skipped';
		if (next.resumeDialog === 'household' && !state.signedIn) next.resumeDialog = '';
		next.modal = parentModal;
	} else if (
		state.modal === 'delete' ||
		state.modal === 'confirmJoin' ||
		state.modal === 'removeMember' ||
		state.modal === 'leave'
	) {
		next.modal = parentModal;
	} else {
		const resolved = resolveClosedDialog(state.modal, state.resumeDialog, Boolean(state.signedIn));
		next.resumeDialog = resolved.resumeDialog;
		next.modal = resolved.modal;
	}
	return next;
}

export function dismissEscapeLayer<TMember = unknown, TPantryDraft = unknown>(
	event: { key: string; defaultPrevented?: boolean },
	state: EscapeLayerState<TMember, TPantryDraft>
): {
	dismissed:
		| 'none'
		| 'modal'
		| 'editingRecipe'
		| 'selected'
		| 'butler'
		| 'mobileNav'
		| 'shoppingVoice'
		| 'shoppingEdit'
		| 'pantryDraft';
	state: EscapeLayerState<TMember, TPantryDraft>;
} {
	if (event.key !== 'Escape' || event.defaultPrevented) {
		return { dismissed: 'none', state };
	}
	if (state.modal) {
		return {
			dismissed: 'modal',
			state: {
				...state,
				...closeModalDialog(state)
			}
		};
	}
	if (state.editingRecipe) {
		return {
			dismissed: 'editingRecipe',
			state: {
				...state,
				editingRecipe: null,
				editingRecipeMode: 'edit'
			}
		};
	}
	if (state.selectedId) {
		return {
			dismissed: 'selected',
			state: {
				...state,
				selectedId: null,
				selectedMealServings: undefined
			}
		};
	}
	if (state.butlerOpen) {
		return {
			dismissed: 'butler',
			state: {
				...state,
				butlerOpen: false
			}
		};
	}
	if (state.mobileNav) {
		return {
			dismissed: 'mobileNav',
			state: {
				...state,
				mobileNav: false
			}
		};
	}
	if (state.shoppingVoiceActive) {
		return {
			dismissed: 'shoppingVoice',
			state: {
				...state,
				shoppingVoiceActive: false
			}
		};
	}
	if (state.shoppingEditActive) {
		return {
			dismissed: 'shoppingEdit',
			state: {
				...state,
				shoppingEditActive: false
			}
		};
	}
	if (state.pantryDraft) {
		return {
			dismissed: 'pantryDraft',
			state: {
				...state,
				pantryDraft: null
			}
		};
	}
	return { dismissed: 'none', state };
}

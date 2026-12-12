export const SCAN_INGREDIENTS_LABEL = 'Scan ingredients';
export const SCANNING_INGREDIENTS_LABEL = 'Scanning ingredients…';
export const CHOOSE_ANOTHER_PHOTO_LABEL = 'Choose another photo';
export const DICTATE_INGREDIENTS_LABEL = 'Dictate ingredients';
export const ADD_INGREDIENTS_LABEL = 'Add ingredients';
export const GENERATE_RECIPES_LABEL = 'Generate recipes';
export const GENERATING_RECIPES_LABEL = 'Generating recipes…';
export const EDIT_RECIPE_PREFERENCES_LABEL = 'Edit recipe preferences';
export const CLOSE_DIALOG_LABEL = 'Close dialog';
export const BASIL_CHAT_LABEL = 'Basil kitchen chat';
export const MY_HOUSEHOLD_LABEL = 'My household';
export const SHARE_MEAL_PLAN_LABEL = 'Share meal plan';
export const EXPORT_CALENDAR_LABEL = 'Export calendar';
export const CLEAR_WEEK_LABEL = 'Clear week';

export const ACTION_LABELS = {
	scanIngredients: SCAN_INGREDIENTS_LABEL,
	scanningIngredients: SCANNING_INGREDIENTS_LABEL,
	chooseAnotherPhoto: CHOOSE_ANOTHER_PHOTO_LABEL,
	dictateIngredients: DICTATE_INGREDIENTS_LABEL,
	addIngredients: ADD_INGREDIENTS_LABEL,
	generateRecipes: GENERATE_RECIPES_LABEL,
	generatingRecipes: GENERATING_RECIPES_LABEL,
	editRecipePreferences: EDIT_RECIPE_PREFERENCES_LABEL,
	closeDialog: CLOSE_DIALOG_LABEL,
	basilChat: BASIL_CHAT_LABEL,
	myHousehold: MY_HOUSEHOLD_LABEL,
	shareMealPlan: SHARE_MEAL_PLAN_LABEL,
	exportCalendar: EXPORT_CALENDAR_LABEL,
	clearWeek: CLEAR_WEEK_LABEL
} as const;

export function scanIngredientsLabel(busy: boolean): string {
	return busy ? SCANNING_INGREDIENTS_LABEL : SCAN_INGREDIENTS_LABEL;
}

export function pantryPhotoPickerLabel(busy: boolean, hasStagedPhoto = false): string {
	return hasStagedPhoto ? CHOOSE_ANOTHER_PHOTO_LABEL : scanIngredientsLabel(busy);
}

export function generateRecipesLabel(busy: boolean): string {
	return busy ? GENERATING_RECIPES_LABEL : GENERATE_RECIPES_LABEL;
}

export type AccountControlCopy = {
	initial: string;
	title: string;
	subtitle: string;
	label: string;
};

export function accountControlCopy(
	user: { name: string } | null | undefined,
	managedAuth = false,
	sessionExpired = false
): AccountControlCopy {
	if (user) {
		const trimmed = user.name.trim();
		const title = trimmed || 'Account';
		const initial = title.slice(0, 1).toUpperCase();
		const subtitle = sessionExpired ? 'Session expired · Sign in' : 'Account settings';
		return {
			initial,
			title,
			subtitle,
			label: `${initial} ${title} ${subtitle}`
		};
	}
	const title = managedAuth ? 'Managed by provider' : 'Sign in';
	const subtitle = managedAuth ? 'Organization access' : 'Save your pantry and recipes';
	const initial = 'Y';
	return {
		initial,
		title,
		subtitle,
		label: `${initial} ${title} ${subtitle}`
	};
}

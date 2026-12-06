import {
	validateLeftoverServings,
	validateMealDate,
	validatePlannedServings
} from './form-validation.ts';
import {
	addDaysToCalendarKey,
	deleteMeal,
	MAX_MEALS,
	upsertMeal,
	weekStartForDate
} from './kitchen-workflows.ts';
import { isValidServings, MAX_SERVINGS } from './recipe-draft.ts';
import type { AppState, Ingredient, Meal, ShoppingItem } from './types.ts';

export const MEAL_STORAGE_LIMIT_MESSAGE =
	'This proposal exceeds the kitchen storage limit. Please make room first.';
export const MEAL_PLAN_CHANGED_MESSAGE =
	'Meal plan changed again. Review the current schedule before editing.';
export const KITCHEN_CHANGED_MESSAGE =
	'Your kitchen changed again. Review the current values before editing.';

export type CookUndoSnapshot = {
	completedMeal: Meal;
	previousMeal?: Meal;
	previousPantry: Ingredient[];
	previousShopping: ShoppingItem[];
	appliedPantry: string;
	appliedShopping: string;
};

export type CalendarScrollMetrics = {
	dayLeft: number;
	gridLeft: number;
	clientLeft: number;
	scrollLeft: number;
	scrollPaddingStart: number;
	scrollWidth: number;
	clientWidth: number;
};

export type CalendarDayPosition = {
	date: string;
	dayLeft: number;
};

export type VisibleCalendarDayInput = {
	days: ReadonlyArray<CalendarDayPosition>;
	gridLeft: number;
	clientLeft: number;
	scrollPaddingStart?: number;
	scrollWidth: number;
	clientWidth: number;
};

export type MealSnapshotShape = {
	id: string;
	date: string;
	slot: string;
	recipeId: string;
	servings: number;
	sample?: boolean;
	completedAt?: string;
	leftoverServings?: number;
};
export type PlannerRangePreset = 'upcoming' | 'next7' | 'visibleWeek';

/** Compute the integer week offset between two YYYY-MM-DD Monday date keys. */
export function weekOffsetFromStarts(targetWeekStart: string, currentWeekStart: string): number {
	const targetMonday = new Date(`${targetWeekStart}T12:00:00`);
	const todayMonday = new Date(`${currentWeekStart}T12:00:00`);
	if (Number.isNaN(targetMonday.getTime()) || Number.isNaN(todayMonday.getTime())) return 0;
	return Math.round((targetMonday.getTime() - todayMonday.getTime()) / (7 * 86_400_000));
}

/** Calculate horizontal scrollLeft for a day card while preserving inline scroll padding and bounds. */
export function calendarDayScrollLeft(metrics: CalendarScrollMetrics): number {
	const scrollportLeft = metrics.gridLeft + metrics.clientLeft;
	const rawLeft =
		metrics.dayLeft - scrollportLeft + metrics.scrollLeft - (metrics.scrollPaddingStart || 0);
	const maxLeft = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
	return Math.max(0, Math.min(rawLeft, maxLeft));
}

/** Resolve the YYYY-MM-DD date of the visible .calendar-day card closest to the inline snap start. */
export function visibleCalendarDayDate(input: VisibleCalendarDayInput): string | undefined {
	if (input.scrollWidth <= input.clientWidth || input.days.length === 0) return undefined;
	const anchorLeft = input.gridLeft + input.clientLeft + (input.scrollPaddingStart || 0);
	let closestDate: string | undefined;
	let closestDistance = Number.POSITIVE_INFINITY;
	for (const day of input.days) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !Number.isFinite(day.dayLeft)) continue;
		const distance = Math.abs(day.dayLeft - anchorLeft);
		if (distance < closestDistance) {
			closestDistance = distance;
			closestDate = day.date;
		}
	}
	return closestDate;
}

/** Resolve the default meal scheduling date from the viewed card or week start, clamped to >= todayKey. */
export function defaultPlannerMealDate(input: {
	visibleDate?: string;
	weekStart?: string;
	todayKey: string;
}): string {
	const candidate = input.visibleDate || input.weekStart || input.todayKey;
	return candidate < input.todayKey ? input.todayKey : candidate;
}

/** Resolve the minimum selectable YYYY-MM-DD date for scheduling or editing a meal. */
export function minPlannerMealDate(todayKey: string, originalDate?: string): string {
	return originalDate && originalDate < todayKey ? originalDate : todayKey;
}

/** Verify a meal record still matches the post-mutation snapshot before applying an undo callback. */
export function mealMatchesSnapshot(
	current: MealSnapshotShape | undefined,
	expected: MealSnapshotShape
): boolean {
	if (!current) return false;
	return (
		current.id === expected.id &&
		current.recipeId === expected.recipeId &&
		current.date === expected.date &&
		current.slot === expected.slot &&
		current.servings === expected.servings &&
		Boolean(current.sample) === Boolean(expected.sample) &&
		current.completedAt === expected.completedAt &&
		current.leftoverServings === expected.leftoverServings
	);
}
/**
 * Compute the default planner shopping window for a visible Monday-through-Sunday week:
 * starts at `todayKey` when viewing the current week (excluding uncompleted past meals),
 * or uses the full visible week when viewing a past or future week.
 */
export function defaultPlannerShoppingRange(
	visibleWeekStart: string,
	visibleWeekEnd: string,
	todayKey: string
): { startDate: string; endDate: string } {
	const monday = weekStartForDate(visibleWeekStart) || visibleWeekStart;
	const sunday = addDaysToCalendarKey(monday, 6) || visibleWeekEnd;
	if (todayKey >= monday && todayKey <= sunday) {
		return { startDate: todayKey, endDate: sunday };
	}
	return { startDate: monday, endDate: sunday };
}

/**
 * Resolve one of the planner's quick date-range presets:
 * - 'upcoming': today through Sunday of the current week
 * - 'next7': rolling 7-day window from today through today + 6 days
 * - 'visibleWeek': Monday through Sunday of the currently displayed week
 */
export function resolvePlannerShoppingPreset(
	preset: PlannerRangePreset,
	visibleWeekStart: string,
	visibleWeekEnd: string,
	todayKey: string
): { startDate: string; endDate: string } {
	switch (preset) {
		case 'upcoming': {
			const currentMonday = weekStartForDate(todayKey);
			const currentSunday = addDaysToCalendarKey(currentMonday, 6) || todayKey;
			return { startDate: todayKey, endDate: currentSunday };
		}
		case 'next7': {
			const end = addDaysToCalendarKey(todayKey, 6) || todayKey;
			return { startDate: todayKey, endDate: end };
		}
		case 'visibleWeek': {
			const monday = weekStartForDate(visibleWeekStart) || visibleWeekStart;
			const sunday = addDaysToCalendarKey(monday, 6) || visibleWeekEnd;
			return { startDate: monday, endDate: sunday };
		}
	}
}

/** Return true when a YYYY-MM-DD slot date precedes the minimum selectable scheduling date. */
export function isPastPlannerDate(date: string, todayKey: string): boolean {
	return Boolean(date) && date < minPlannerMealDate(todayKey);
}

/** Check whether the kitchen has room for an additional meal entry under the 1,000-meal cap. */
export function hasPlannerMealCapacity(mealCount: number, maxMeals = MAX_MEALS): boolean {
	return mealCount < maxMeals;
}

/** Validate a direct calendar slot pick against minimum date and 1,000-meal capacity bounds. */
export function validatePlannerSlotPick(input: {
	date: string;
	todayKey: string;
	mealCount: number;
	maxMeals?: number;
}): string {
	const dateError = validateMealDate(input.date, minPlannerMealDate(input.todayKey));
	if (dateError) return dateError;
	if (!hasPlannerMealCapacity(input.mealCount, input.maxMeals)) {
		return MEAL_STORAGE_LIMIT_MESSAGE;
	}
	return '';
}

/** Filter hidden recipes from planner pickers and edit selects while keeping an already-assigned recipe. */
export function visiblePlannerRecipes<T extends { id: string; hidden?: boolean }>(
	recipes: ReadonlyArray<T>,
	assignedRecipeId?: string
): T[] {
	return recipes.filter(
		(recipe) => !recipe.hidden || (Boolean(assignedRecipeId) && recipe.id === assignedRecipeId)
	);
}

/** Resolve the upper bound for leftover servings from cooked servings or a meal fallback. */
export function resolveCookMaxServings(
	cookingServings: unknown,
	fallbackServings?: number
): number {
	if (typeof cookingServings === 'number' && isValidServings(cookingServings)) {
		return cookingServings;
	}
	if (typeof fallbackServings === 'number' && isValidServings(fallbackServings)) {
		return fallbackServings;
	}
	return MAX_SERVINGS;
}

/** Validate cooked servings, optional planned-target check, and leftover servings for markMealCooked. */
export function validateCookCompletionForm(input: {
	cookingServings: unknown;
	leftoverServings: unknown;
	plannedTargetError?: string;
	fallbackServings?: number;
}): boolean {
	if (validatePlannedServings(input.cookingServings) || typeof input.cookingServings !== 'number') {
		return false;
	}
	if (input.plannedTargetError) return false;
	const maxLeftovers = resolveCookMaxServings(input.cookingServings, input.fallbackServings);
	if (
		validateLeftoverServings(input.leftoverServings, maxLeftovers) ||
		typeof input.leftoverServings !== 'number'
	) {
		return false;
	}
	return true;
}

/** Undo a newly scheduled meal only when its post-schedule snapshot remains unchanged. */
export function undoScheduledMeal(
	state: AppState,
	appliedSnapshot: Meal | null | undefined,
	now?: Date
): AppState | null {
	if (!appliedSnapshot) return null;
	const existing = state.meals.find((entry) => entry.id === appliedSnapshot.id);
	if (!mealMatchesSnapshot(existing, appliedSnapshot)) return null;
	return deleteMeal(state, appliedSnapshot.id, now);
}

/** Undo an edited planned meal only when its post-edit snapshot and previous recipe remain intact. */
export function undoEditedMeal(
	state: AppState,
	previousMeal: Meal,
	appliedSnapshot: Meal | null | undefined,
	now?: Date
): AppState | null {
	if (!appliedSnapshot) return null;
	const current = state.meals.find((entry) => entry.id === previousMeal.id);
	if (
		!mealMatchesSnapshot(current, appliedSnapshot) ||
		!state.recipes.some((recipe) => recipe.id === previousMeal.recipeId)
	) {
		return null;
	}
	return upsertMeal(state, previousMeal, now, { preserveSample: true });
}

/** Capture meal, pantry, and shopping snapshots before and after completing a meal or recipe. */
export function captureCookUndoSnapshot(
	before: Pick<AppState, 'meals' | 'pantry' | 'shopping'>,
	after: Pick<AppState, 'meals' | 'pantry' | 'shopping'>,
	targetMealId?: string
): CookUndoSnapshot | null {
	const previousMeal = targetMealId
		? before.meals.find((meal) => meal.id === targetMealId)
		: undefined;
	const existingIds = targetMealId ? undefined : new Set(before.meals.map((meal) => meal.id));
	const completedMeal = targetMealId
		? after.meals.find((meal) => meal.id === targetMealId)
		: after.meals.find((meal) => !existingIds?.has(meal.id));
	if (!completedMeal) return null;
	return {
		completedMeal: JSON.parse(JSON.stringify(completedMeal)) as Meal,
		...(previousMeal ? { previousMeal: JSON.parse(JSON.stringify(previousMeal)) as Meal } : {}),
		previousPantry: JSON.parse(JSON.stringify(before.pantry)) as Ingredient[],
		previousShopping: JSON.parse(JSON.stringify(before.shopping)) as ShoppingItem[],
		appliedPantry: JSON.stringify(after.pantry),
		appliedShopping: JSON.stringify(after.shopping)
	};
}

/** Restore a completed meal, pantry stock, and retired shopping rows if none changed afterward. */
export function undoCookCompletion(state: AppState, snapshot: CookUndoSnapshot): AppState | null {
	const currentMeal = state.meals.find((meal) => meal.id === snapshot.completedMeal.id);
	if (!mealMatchesSnapshot(currentMeal, snapshot.completedMeal)) return null;
	if (JSON.stringify(state.pantry) !== snapshot.appliedPantry) return null;
	if (JSON.stringify(state.shopping) !== snapshot.appliedShopping) return null;
	if (
		snapshot.previousMeal &&
		!state.recipes.some((recipe) => recipe.id === snapshot.previousMeal!.recipeId)
	) {
		return null;
	}
	const meals = snapshot.previousMeal
		? state.meals.map((meal) =>
				meal.id === snapshot.completedMeal.id
					? (JSON.parse(JSON.stringify(snapshot.previousMeal)) as Meal)
					: meal
			)
		: state.meals.filter((meal) => meal.id !== snapshot.completedMeal.id);
	return {
		...state,
		meals,
		pantry: JSON.parse(JSON.stringify(snapshot.previousPantry)) as Ingredient[],
		shopping: JSON.parse(JSON.stringify(snapshot.previousShopping)) as ShoppingItem[]
	};
}

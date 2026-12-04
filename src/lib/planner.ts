import { addDaysToCalendarKey, weekStartForDate } from './kitchen-workflows.ts';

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
	if (todayKey >= visibleWeekStart && todayKey <= visibleWeekEnd) {
		return { startDate: todayKey, endDate: visibleWeekEnd };
	}
	return { startDate: visibleWeekStart, endDate: visibleWeekEnd };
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
		case 'visibleWeek':
			return { startDate: visibleWeekStart, endDate: visibleWeekEnd };
	}
}

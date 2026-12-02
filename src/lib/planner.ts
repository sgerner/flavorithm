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

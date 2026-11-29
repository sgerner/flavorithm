import type { Meal, Recipe } from '#lib/types.ts';

export const COOKED_HISTORY_PAGE_SIZE = 20;
export const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];
export const MOBILE_CALENDAR_MEDIA_QUERY =
	'(max-width: 650px), (max-height: 500px) and (orientation: landscape)';

export const weekdayFormatter = new Intl.DateTimeFormat('en', { weekday: 'short' });
export const cookedBadgeFormatter = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric'
});
export const historyDateFormatter = new Intl.DateTimeFormat('en', {
	weekday: 'short',
	month: 'short',
	day: 'numeric'
});

export type CalendarScrollMetrics = {
	dayLeft: number;
	gridLeft: number;
	clientLeft: number;
	scrollLeft: number;
	scrollPaddingStart: number;
	scrollWidth: number;
	clientWidth: number;
};

export type PlannerMealBuckets = {
	mealsByDateSlot: Map<string, Meal[]>;
	completedMeals: Meal[];
	hasSampleMeal: boolean;
};

export type PlannerMealPartition = PlannerMealBuckets & {
	renderableCompletedMeals: Meal[];
	visibleCompletedMeals: Meal[];
};

export function isMealSlot(slot: string): slot is MealSlot {
	return (MEAL_SLOTS as readonly string[]).includes(slot);
}

export function mealSlotKey(date: string, slot: string): string {
	return `${date}:${slot}`;
}

export function dateKey(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function weekDatesForOffset(weekOffset: number, now = new Date()): Date[] {
	const d = new Date(now);
	d.setHours(12, 0, 0, 0);
	d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + weekOffset * 7);
	return Array.from({ length: 7 }, (_, i) => {
		const date = new Date(d);
		date.setDate(d.getDate() + i);
		return date;
	});
}

export function formatCompletedDate(
	value: string | undefined,
	formatter: Intl.DateTimeFormat,
	fallback = 'Unknown date'
): string {
	if (!value) return fallback;
	const timestamp = Date.parse(value);
	if (!Number.isFinite(timestamp)) return fallback;
	return formatter.format(timestamp);
}

/**
 * Partition all meals in a single pass into date/slot buckets, descending completed meals,
 * and a sample-meal flag.
 */
export function partitionMealsSinglePass(meals: Iterable<Meal>): PlannerMealBuckets {
	const byDateSlot = new Map<string, Meal[]>();
	const completed: Meal[] = [];
	let hasSampleMeal = false;
	for (const meal of meals) {
		if (meal.sample) hasSampleMeal = true;
		const slotKey = mealSlotKey(meal.date, meal.slot);
		const bucket = byDateSlot.get(slotKey);
		if (bucket) bucket.push(meal);
		else byDateSlot.set(slotKey, [meal]);
		if (meal.completedAt) completed.push(meal);
	}
	completed.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
	return { mealsByDateSlot: byDateSlot, completedMeals: completed, hasSampleMeal };
}

export function filterRenderableCompletedMeals(
	completedMeals: readonly Meal[],
	recipesById: ReadonlyMap<string, Recipe>
): Meal[] {
	return completedMeals.filter((meal) => recipesById.has(meal.recipeId));
}

export function sliceVisibleCompletedMeals(
	renderableCompletedMeals: readonly Meal[],
	cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE
): Meal[] {
	return renderableCompletedMeals.slice(0, cookedHistoryLimit);
}

export function partitionPlannerMeals(
	meals: Iterable<Meal>,
	recipesById: ReadonlyMap<string, Recipe>,
	cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE
): PlannerMealPartition {
	const buckets = partitionMealsSinglePass(meals);
	const renderableCompletedMeals = filterRenderableCompletedMeals(
		buckets.completedMeals,
		recipesById
	);
	const visibleCompletedMeals = sliceVisibleCompletedMeals(
		renderableCompletedMeals,
		cookedHistoryLimit
	);
	return {
		...buckets,
		renderableCompletedMeals,
		visibleCompletedMeals
	};
}

type MatchMediaWindow = {
	matchMedia?: unknown;
};

type MediaQueryListLike = {
	readonly matches: boolean;
	addEventListener?: (type: 'change', listener: () => void) => void;
	removeEventListener?: (type: 'change', listener: () => void) => void;
};

export function isMobileCalendarViewport(win?: MatchMediaWindow | null): boolean {
	const target = win === undefined ? (typeof window !== 'undefined' ? window : null) : win;
	return Boolean(
		target &&
		typeof target.matchMedia === 'function' &&
		(target.matchMedia as (query: string) => MediaQueryListLike)(MOBILE_CALENDAR_MEDIA_QUERY)
			?.matches
	);
}

export function observeMobileCalendar(
	onChange: (matches: boolean) => void,
	win?: MatchMediaWindow | null
): () => void {
	const target = win === undefined ? (typeof window !== 'undefined' ? window : null) : win;
	const calendarMedia =
		target && typeof target.matchMedia === 'function'
			? (target.matchMedia as (query: string) => MediaQueryListLike)(MOBILE_CALENDAR_MEDIA_QUERY)
			: null;
	const calendarMediaChanged = () => {
		onChange(Boolean(calendarMedia?.matches));
	};
	calendarMediaChanged();
	calendarMedia?.addEventListener?.('change', calendarMediaChanged);
	return () => {
		calendarMedia?.removeEventListener?.('change', calendarMediaChanged);
	};
}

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

export type ScrollableCalendarDay = {
	readonly getBoundingClientRect: () => { readonly left: number };
};

export type ScrollableCalendarGrid = {
	readonly clientLeft: number;
	readonly scrollLeft: number;
	readonly scrollWidth: number;
	readonly clientWidth: number;
	readonly getBoundingClientRect: () => { readonly left: number };
	readonly querySelectorAll: (selector: string) => Iterable<ScrollableCalendarDay>;
	readonly querySelector: (selector: string) => ScrollableCalendarDay | null;
	readonly scrollTo: (options: { left: number; behavior: 'instant' | 'smooth' }) => void;
};

/** Locate a target YYYY-MM-DD day card inside a scrollable calendar grid and scroll it into view. */
export function scrollCalendarGridToDate(
	calendarGrid: ScrollableCalendarGrid,
	targetDate: string,
	options: {
		todayDateKey: string;
		styles?: {
			readonly scrollPaddingInlineStart?: string;
			readonly scrollPaddingLeft?: string;
		} | null;
		instant?: boolean;
	}
): boolean {
	const dayCard =
		Array.from(calendarGrid.querySelectorAll('.calendar-day')).find(
			(day) => (day as { dataset?: { date?: string } }).dataset?.date === targetDate
		) ??
		(targetDate === options.todayDateKey
			? calendarGrid.querySelector('.calendar-day.today')
			: null);
	if (!dayCard) return false;
	const gridRect = calendarGrid.getBoundingClientRect();
	const dayRect = dayCard.getBoundingClientRect();
	const scrollPaddingStart =
		Number.parseFloat(options.styles?.scrollPaddingInlineStart ?? '') ||
		Number.parseFloat(options.styles?.scrollPaddingLeft ?? '') ||
		0;
	const left = calendarDayScrollLeft({
		dayLeft: dayRect.left,
		gridLeft: gridRect.left,
		clientLeft: calendarGrid.clientLeft,
		scrollLeft: calendarGrid.scrollLeft,
		scrollPaddingStart,
		scrollWidth: calendarGrid.scrollWidth,
		clientWidth: calendarGrid.clientWidth
	});
	calendarGrid.scrollTo({
		left,
		behavior: options.instant ? 'instant' : 'smooth'
	});
	return true;
}

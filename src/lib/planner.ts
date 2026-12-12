import { formatRecipeQuantity, parseCalendarDate } from './domain.ts';
import {
	validateLeftoverServings,
	validateMealDate,
	validatePlannedServings
} from './form-validation.ts';
import {
	addDaysToCalendarKey,
	affectedMealPlanScopes,
	deleteMeal,
	MAX_MEALS,
	MAX_SHOPPING_RANGE_DAYS,
	refreshMealPlanScopes,
	upsertMeal,
	validateShoppingDateRange,
	weekStartForDate
} from './kitchen-workflows.ts';
import {
	isHttpsUrl,
	isValidServings,
	MAX_RECIPE_SOURCE_URL_LENGTH,
	MAX_SERVINGS
} from './recipe-draft.ts';
import { MAX_MENUS, MAX_MENU_ITEMS, MAX_MENU_NAME_LENGTH } from './state-schema.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	MealMenu,
	MenuEntry,
	Recipe,
	ShoppingItem
} from './types.ts';

export { MAX_MENUS, MAX_MENU_ITEMS, MAX_MENU_NAME_LENGTH };

export const MEAL_STORAGE_LIMIT_MESSAGE =
	'Your meal plan reached the kitchen storage limit. Remove some meals to make room first.';
export const MEAL_PLAN_CHANGED_MESSAGE =
	'Meal plan changed again. Review the current schedule before editing.';
export const KITCHEN_CHANGED_MESSAGE =
	'Your kitchen changed again. Review the current values before editing.';
export const MIN_QUICK_PLANNER_SERVINGS = 1;
export const MAX_QUICK_PLANNER_SERVINGS = 24;
export const DEFAULT_WEEK_SERVINGS = 4;
export const QUICK_WEEK_SERVING_PRESETS = [2, 4, 6, 8] as const;
export const QUICK_PLANNER_SERVINGS_ERROR = 'Enter a whole number of servings from 1 to 24.';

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
	recipeId?: string;
	servings?: number;
	note?: string;
	sample?: boolean;
	completedAt?: string;
	leftoverServings?: number;
};
export type PlannerRangePreset = 'upcoming' | 'next7' | 'nextWeek' | 'visibleWeek';

export type MealPlanRecipeInfo = Pick<Recipe, 'id' | 'title'> &
	Partial<Pick<Recipe, 'time' | 'description' | 'source' | 'sourceName'>>;

export type MealPlanEntry = Pick<Meal, 'id' | 'date' | 'slot' | 'recipeId' | 'servings'> &
	Partial<Pick<Meal, 'note' | 'completedAt'>>;

export type MealPlanFormatInput = {
	weekStart: string;
	meals: ReadonlyArray<MealPlanEntry>;
	recipes: ReadonlyArray<MealPlanRecipeInfo> | ReadonlyMap<string, MealPlanRecipeInfo>;
};

export type MealPlanIcsInput = MealPlanFormatInput & {
	dtstamp?: Date | string;
};

export type ScheduledWeekMeal = {
	meal: MealPlanEntry;
	recipe?: MealPlanRecipeInfo;
	date: string;
	slot: string;
	title: string;
	servings?: number;
	note?: string;
};

const ICS_MAX_LINE_OCTETS = 75;
const utf8Encoder = new TextEncoder();
const shareMonthDayFormatter = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	month: 'short',
	day: 'numeric'
});
const shareMonthDayYearFormatter = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	month: 'short',
	day: 'numeric',
	year: 'numeric'
});
const shareDayHeadingFormatter = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	weekday: 'long',
	month: 'short',
	day: 'numeric'
});

function parseExactCalendarKeyUtcNoon(value: string): Date | undefined {
	const trimmed = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || addDaysToCalendarKey(trimmed, 0) !== trimmed) {
		return undefined;
	}
	const year = Number(trimmed.slice(0, 4));
	const month = Number(trimmed.slice(5, 7));
	const day = Number(trimmed.slice(8, 10));
	return new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
}

function slotSortRank(slot: string): number {
	switch (slot) {
		case 'Breakfast':
			return 0;
		case 'Lunch':
			return 1;
		case 'Dinner':
			return 2;
		default:
			return 3;
	}
}

function formatWeekRangeHeading(weekStart: string, weekEnd: string): string {
	const start = parseExactCalendarKeyUtcNoon(weekStart);
	const end = parseExactCalendarKeyUtcNoon(weekEnd);
	if (!start || !end) return weekStart;
	const startYear = start.getUTCFullYear();
	const endYear = end.getUTCFullYear();
	if (startYear !== endYear) {
		return `${shareMonthDayYearFormatter.format(start)} – ${shareMonthDayYearFormatter.format(end)}`;
	}
	if (start.getUTCMonth() !== end.getUTCMonth()) {
		return `${shareMonthDayFormatter.format(start)} – ${shareMonthDayFormatter.format(end)}, ${endYear}`;
	}
	return `${shareMonthDayFormatter.format(start)} – ${end.getUTCDate()}, ${endYear}`;
}

function formatUtcIcsTimestamp(value?: Date | string): string {
	const candidate =
		value instanceof Date
			? value
			: typeof value === 'string' && value.trim()
				? new Date(value)
				: new Date();
	const date = Number.isFinite(candidate.getTime()) ? candidate : new Date();
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	return (
		`${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T` +
		`${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
	);
}

function sanitizeIcsUidToken(raw: string): string {
	let out = '';
	let prevDash = false;
	for (let i = 0; i < raw.length && out.length < 120; i++) {
		const code = raw.charCodeAt(i);
		const isAlphaNum =
			(code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
		if (isAlphaNum || code === 46 || code === 95 || code === 45) {
			out += raw.charAt(i);
			prevDash = code === 45;
		} else if (!prevDash && out.length > 0) {
			out += '-';
			prevDash = true;
		}
	}
	while (out.endsWith('-')) out = out.slice(0, -1);
	return out || 'meal';
}

/** Collect scheduled meals and notes for a 7-day week starting on `weekStart`, skipping `'Unscheduled'` logs, blank notes, and missing recipes. */
export function scheduledMealsForWeek(input: MealPlanFormatInput): ScheduledWeekMeal[] {
	const startKey = input.weekStart.trim();
	if (!parseExactCalendarKeyUtcNoon(startKey)) return [];
	const dayRank = new Map<string, number>();
	for (let offset = 0; offset < 7; offset++) {
		const dayKey = addDaysToCalendarKey(startKey, offset);
		if (!dayKey) return [];
		dayRank.set(dayKey, offset);
	}
	const recipeLookup: (id: string) => MealPlanRecipeInfo | undefined =
		typeof (input.recipes as ReadonlyMap<string, MealPlanRecipeInfo>).get === 'function'
			? (id) => (input.recipes as ReadonlyMap<string, MealPlanRecipeInfo>).get(id)
			: (() => {
					const byId = new Map<string, MealPlanRecipeInfo>();
					for (const recipe of input.recipes as ReadonlyArray<MealPlanRecipeInfo>) {
						byId.set(recipe.id, recipe);
					}
					return (id: string) => byId.get(id);
				})();

	const indexed: Array<{ entry: ScheduledWeekMeal; dayIndex: number; order: number }> = [];
	for (let index = 0; index < input.meals.length; index++) {
		const meal = input.meals[index]!;
		const date = meal.date.trim();
		const dayIndex = dayRank.get(date);
		if (dayIndex === undefined) continue;
		const slot = meal.slot.trim();
		if (!slot || slot.toLowerCase() === 'unscheduled') continue;
		const note = typeof meal.note === 'string' ? meal.note.trim() || undefined : undefined;
		if (meal.recipeId === undefined) {
			if (meal.completedAt || !note) continue;
			indexed.push({
				entry: { meal, date, slot, title: note, note },
				dayIndex,
				order: index
			});
			continue;
		}
		const recipe = recipeLookup(meal.recipeId);
		if (!recipe) continue;
		const title = recipe.title.trim() || 'Recipe';
		const servings =
			typeof meal.servings === 'number' && Number.isFinite(meal.servings) && meal.servings > 0
				? Math.round(meal.servings * 100) / 100
				: 1;
		indexed.push({
			entry: {
				meal,
				recipe,
				date,
				slot,
				title,
				servings,
				...(note ? { note } : {})
			},
			dayIndex,
			order: index
		});
	}
	indexed.sort(
		(a, b) =>
			a.dayIndex - b.dayIndex ||
			slotSortRank(a.entry.slot) - slotSortRank(b.entry.slot) ||
			a.order - b.order
	);
	return indexed.map((item) => item.entry);
}

/** Build a stable plain-text filename for a weekly meal plan. */
export function mealPlanShareFilename(weekStart: string): string {
	const trimmed = weekStart.trim();
	return parseExactCalendarKeyUtcNoon(trimmed)
		? `flavorithm-meal-plan-${trimmed}.txt`
		: 'flavorithm-meal-plan.txt';
}

/** Format scheduled weekly meals grouped by day with dish titles and servings for plain-text sharing. */
export function formatMealPlanShareText(input: MealPlanFormatInput): string {
	const scheduled = scheduledMealsForWeek(input);
	if (scheduled.length === 0) return '';
	const startKey = input.weekStart.trim();
	const endKey = addDaysToCalendarKey(startKey, 6) || startKey;
	const sections: string[] = [`Meal plan · ${formatWeekRangeHeading(startKey, endKey)}`];

	const byDate = new Map<string, ScheduledWeekMeal[]>();
	for (const entry of scheduled) {
		const bucket = byDate.get(entry.date);
		if (bucket) bucket.push(entry);
		else byDate.set(entry.date, [entry]);
	}

	for (const [date, entries] of byDate) {
		const dayDate = parseExactCalendarKeyUtcNoon(date);
		const dayHeading = dayDate ? shareDayHeadingFormatter.format(dayDate) : date;
		const lines = entries.map((entry) => {
			if (!entry.recipe) {
				return `- ${entry.slot}: ${entry.title}`;
			}
			const servings = entry.servings ?? 1;
			const qty = formatRecipeQuantity(servings);
			const unitLabel = servings === 1 ? 'serving' : 'servings';
			const noteSuffix = entry.note ? ` — ${entry.note}` : '';
			return `- ${entry.slot}: ${entry.title} (${qty} ${unitLabel})${noteSuffix}`;
		});
		sections.push(`${dayHeading}\n${lines.join('\n')}`);
	}

	return sections.join('\n\n');
}

/** Build a stable `.ics` filename for a weekly meal plan. */
export function mealPlanIcsFilename(weekStart: string): string {
	const trimmed = weekStart.trim();
	return parseExactCalendarKeyUtcNoon(trimmed)
		? `flavorithm-meal-plan-${trimmed}.ics`
		: 'flavorithm-meal-plan.ics';
}

/** Escape RFC 5545 TEXT property characters (`\\`, `;`, `,`, and newlines). */
export function escapeIcsText(value: string): string {
	return value
		.replace(/\r\n?/g, '\n')
		.replace(/\\/g, '\\\\')
		.replace(/;/g, '\\;')
		.replace(/,/g, '\\,')
		.replace(/\n/g, '\\n');
}

/** Fold an iCalendar content line at 75 UTF-8 octets using CRLF + SPACE without splitting multi-byte code points. */
export function foldIcsLine(line: string): string {
	const sanitized = line.replace(/\r\n?/g, '');
	if (utf8Encoder.encode(sanitized).byteLength <= ICS_MAX_LINE_OCTETS) return sanitized;
	const segments: string[] = [];
	let current = '';
	let currentBytes = 0;
	for (const char of sanitized) {
		const charBytes = utf8Encoder.encode(char).byteLength;
		if (current.length > 0 && currentBytes + charBytes > ICS_MAX_LINE_OCTETS) {
			segments.push(current);
			current = ` ${char}`;
			currentBytes = 1 + charBytes;
		} else {
			current += char;
			currentBytes += charBytes;
		}
	}
	if (current.length > 0) segments.push(current);
	return segments.join('\r\n');
}

/** Serialize scheduled weekly meals as an RFC 5545 `VCALENDAR` document with all-day `VEVENT` entries. */
export function formatMealPlanIcs(input: MealPlanIcsInput): string {
	const scheduled = scheduledMealsForWeek(input);
	const dtstamp = formatUtcIcsTimestamp(input.dtstamp);
	const lines: string[] = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//Flavorithm//Meal Planner//EN',
		'CALSCALE:GREGORIAN',
		'X-WR-CALNAME:Flavorithm Meal Plan'
	];

	const usedUids = new Set<string>();
	for (const entry of scheduled) {
		const baseToken = sanitizeIcsUidToken(`${entry.meal.id}-${entry.date}`);
		let uidToken = baseToken;
		let ordinal = 2;
		while (usedUids.has(uidToken)) {
			uidToken = `${baseToken}-${ordinal}`;
			ordinal += 1;
		}
		usedUids.add(uidToken);

		const startDate = entry.date.replace(/-/g, '');
		const nextDateKey = addDaysToCalendarKey(entry.date, 1) || entry.date;
		const endDate = nextDateKey.replace(/-/g, '');

		const descriptionParts: string[] = [];
		if (entry.recipe) {
			const servings = entry.servings ?? 1;
			const qty = formatRecipeQuantity(servings);
			descriptionParts.push(`${qty} ${servings === 1 ? 'serving' : 'servings'}`);
			if (
				typeof entry.recipe.time === 'number' &&
				Number.isFinite(entry.recipe.time) &&
				entry.recipe.time > 0
			) {
				descriptionParts.push(`Time: ${Math.round(entry.recipe.time)} min`);
			}
			const recipeDescription = entry.recipe.description?.trim();
			if (recipeDescription) descriptionParts.push(recipeDescription);
			const trimmedSource = entry.recipe.source?.trim();
			if (
				isHttpsUrl(trimmedSource, {
					maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
					requirePublicHost: false
				})
			) {
				descriptionParts.push(`Source: ${trimmedSource}`);
			}
		}
		if (entry.note) {
			descriptionParts.push(`Note: ${entry.note}`);
		}

		lines.push(
			'BEGIN:VEVENT',
			`UID:${uidToken}@flavorithm`,
			`DTSTAMP:${dtstamp}`,
			`DTSTART;VALUE=DATE:${startDate}`,
			`DTEND;VALUE=DATE:${endDate}`,
			'TRANSP:TRANSPARENT',
			`SUMMARY:${escapeIcsText(`${entry.slot}: ${entry.title}`)}`,
			`DESCRIPTION:${escapeIcsText(descriptionParts.join('\n'))}`,
			`CATEGORIES:${escapeIcsText(entry.slot)}`,
			'END:VEVENT'
		);
	}

	lines.push('END:VCALENDAR');
	return `${lines.map((line) => foldIcsLine(line)).join('\r\n')}\r\n`;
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
		current.note === expected.note &&
		Boolean(current.sample) === Boolean(expected.sample) &&
		current.completedAt === expected.completedAt &&
		current.leftoverServings === expected.leftoverServings
	);
}
/**
 * Compute the default planner shopping window for a visible Monday-through-Sunday week:
 * starts at `todayKey` when viewing the current week, or uses the full visible week
 * when viewing a past or future week.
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
 * - 'nextWeek': Monday through Sunday of next week relative to `todayKey`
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
		case 'nextWeek': {
			const currentMonday = weekStartForDate(todayKey);
			const nextMonday = addDaysToCalendarKey(currentMonday, 7) || todayKey;
			const nextSunday = addDaysToCalendarKey(nextMonday, 6) || nextMonday;
			return { startDate: nextMonday, endDate: nextSunday };
		}
		case 'visibleWeek': {
			const monday = weekStartForDate(visibleWeekStart) || visibleWeekStart;
			const sunday = addDaysToCalendarKey(monday, 6) || visibleWeekEnd;
			return { startDate: monday, endDate: sunday };
		}
	}
}

/** Return true when an entire visible Monday-through-Sunday week precedes `todayKey`. */
export function isPastPlannerWeek(visibleWeekEnd: string, todayKey: string): boolean {
	return Boolean(visibleWeekEnd) && visibleWeekEnd < todayKey;
}

/** Resolve the default quick-range preset corresponding to the currently displayed week. */
export function defaultPlannerRangePreset(
	visibleWeekStart: string,
	visibleWeekEnd: string,
	todayKey: string
): PlannerRangePreset {
	if (visibleWeekEnd < todayKey || (todayKey >= visibleWeekStart && todayKey <= visibleWeekEnd)) {
		return 'upcoming';
	}
	const nextMonday = addDaysToCalendarKey(weekStartForDate(todayKey), 7);
	if (nextMonday && visibleWeekStart === nextMonday) {
		return 'nextWeek';
	}
	return 'visibleWeek';
}

/**
 * Recompute active shopping range dates and preset when `visibleWeekStart` changes or when
 * opening the picker, while preserving custom manual edits (`preset === ''` with non-empty dates).
 */
export function syncPlannerShoppingRange(input: {
	visibleWeekStart: string;
	visibleWeekEnd: string;
	todayKey: string;
	preset: PlannerRangePreset | '';
	startDate: string;
	endDate: string;
}): { startDate: string; endDate: string; preset: PlannerRangePreset | '' } {
	if (input.preset === '' && Boolean(input.startDate || input.endDate)) {
		return {
			startDate: input.startDate,
			endDate: input.endDate,
			preset: ''
		};
	}
	const { startDate, endDate } = defaultPlannerShoppingRange(
		input.visibleWeekStart,
		input.visibleWeekEnd,
		input.todayKey
	);
	const preset = defaultPlannerRangePreset(
		input.visibleWeekStart,
		input.visibleWeekEnd,
		input.todayKey
	);
	return { startDate, endDate, preset };
}

/** Compute the contextual toolbar shop label for the visible week. */
export function plannerWeekShopLabel(
	visibleWeekStart: string,
	visibleWeekEnd: string,
	todayKey: string
): string {
	if (todayKey >= visibleWeekStart && todayKey <= visibleWeekEnd) {
		return 'Shop this week';
	}
	const nextMonday = addDaysToCalendarKey(weekStartForDate(todayKey), 7);
	if (nextMonday && visibleWeekStart === nextMonday) {
		return 'Shop next week';
	}
	return 'Shop visible week';
}

/** Compute the inclusive 31-day upper bound (`max`) for `#shopping-range-end` from `startDate`. */
export function maxPlannerShoppingEndDate(startDate: string): string | undefined {
	const trimmed = startDate.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || !parseCalendarDate(trimmed)) {
		return undefined;
	}
	return addDaysToCalendarKey(trimmed, MAX_SHOPPING_RANGE_DAYS - 1) || undefined;
}

/** Compute field-specific `aria-invalid` states for `#shopping-range-start` and `#shopping-range-end`. */
export function plannerShoppingRangeInvalidFields(
	startDate: string,
	endDate: string,
	hasSubmittedError = false
): { startInvalid: boolean; endInvalid: boolean } {
	const trimmedStart = startDate.trim();
	const trimmedEnd = endDate.trim();
	if (!hasSubmittedError && !trimmedStart && !trimmedEnd) {
		return { startInvalid: false, endInvalid: false };
	}
	const startValid =
		/^\d{4}-\d{2}-\d{2}$/.test(trimmedStart) && Boolean(parseCalendarDate(trimmedStart));
	const endValid = /^\d{4}-\d{2}-\d{2}$/.test(trimmedEnd) && Boolean(parseCalendarDate(trimmedEnd));
	if (!startValid || !endValid) {
		return {
			startInvalid: !startValid,
			endInvalid: !endValid
		};
	}
	const check = validateShoppingDateRange(trimmedStart, trimmedEnd);
	if (!check.ok) {
		return { startInvalid: false, endInvalid: true };
	}
	return { startInvalid: false, endInvalid: false };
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
		(previousMeal.recipeId !== undefined &&
			!state.recipes.some((recipe) => recipe.id === previousMeal.recipeId))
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
		snapshot.previousMeal.recipeId !== undefined &&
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

const pickerSlotDayFormatter = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	weekday: 'short',
	month: 'short',
	day: 'numeric'
});

/** Check whether a quick planner serving count is an integer from 1 to 24. */
export function isValidQuickPlannerServings(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= MIN_QUICK_PLANNER_SERVINGS &&
		value <= MAX_QUICK_PLANNER_SERVINGS
	);
}

/** Clamp a finite numeric candidate into the 1 to 24 quick-planner integer range. */
export function clampQuickPlannerServings(value: unknown, fallback = 2): number {
	const safeFallback =
		typeof fallback === 'number' && Number.isFinite(fallback)
			? Math.min(
					MAX_QUICK_PLANNER_SERVINGS,
					Math.max(MIN_QUICK_PLANNER_SERVINGS, Math.round(fallback))
				)
			: 2;
	if (typeof value !== 'number' || !Number.isFinite(value)) return safeFallback;
	return Math.min(
		MAX_QUICK_PLANNER_SERVINGS,
		Math.max(MIN_QUICK_PLANNER_SERVINGS, Math.round(value))
	);
}

/** Step a quick-planner serving value by -1 or +1 within the 1 to 24 range. */
export function stepQuickPlannerServings(
	current: number | null | undefined,
	delta: -1 | 1,
	fallbackBase = 2
): number {
	const base =
		typeof current === 'number' && Number.isFinite(current)
			? clampQuickPlannerServings(current, fallbackBase)
			: clampQuickPlannerServings(fallbackBase);
	return clampQuickPlannerServings(base + delta, fallbackBase);
}

/** Validate a required quick-planner serving count (integer 1 to 24). */
export function validateQuickPlannerServings(value: unknown): string {
	if (value === null || value === undefined || value === '') {
		return QUICK_PLANNER_SERVINGS_ERROR;
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return QUICK_PLANNER_SERVINGS_ERROR;
		if (!/^[+-]?\d+$/.test(trimmed)) return QUICK_PLANNER_SERVINGS_ERROR;
		const parsed = Number(trimmed);
		return isValidQuickPlannerServings(parsed) ? '' : QUICK_PLANNER_SERVINGS_ERROR;
	}
	return isValidQuickPlannerServings(value) ? '' : QUICK_PLANNER_SERVINGS_ERROR;
}

/**
 * Parse the optional session picker servings input:
 * - blank string -> recipe-default mode (`value: null, error: ''`)
 * - integer 1..24 -> custom session serving mode (`value: n, error: ''`)
 * - any other text -> error (`value: null, error: QUICK_PLANNER_SERVINGS_ERROR`)
 */
export function parseQuickPlannerServingsInput(raw: string | number | null | undefined): {
	mode: 'default' | 'custom' | 'invalid';
	value: number | null;
	error: string;
} {
	if (raw === null || raw === undefined) {
		return { mode: 'default', value: null, error: '' };
	}
	if (typeof raw === 'number') {
		if (Number.isNaN(raw)) {
			return { mode: 'default', value: null, error: '' };
		}
		return isValidQuickPlannerServings(raw)
			? { mode: 'custom', value: raw, error: '' }
			: { mode: 'invalid', value: null, error: QUICK_PLANNER_SERVINGS_ERROR };
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return { mode: 'default', value: null, error: '' };
	}
	if (!/^[+-]?\d+$/.test(trimmed)) {
		return { mode: 'invalid', value: null, error: QUICK_PLANNER_SERVINGS_ERROR };
	}
	const parsed = Number(trimmed);
	return isValidQuickPlannerServings(parsed)
		? { mode: 'custom', value: parsed, error: '' }
		: { mode: 'invalid', value: null, error: QUICK_PLANNER_SERVINGS_ERROR };
}

/**
 * Resolve the serving count for a calendar `+` slot pick:
 * uses the active 1..24 session override when set, or falls back to the recipe's own valid yield
 * (including recipe yields above 24) or 2.
 */
export function resolveSlotPickerServings(
	recipeServings: number | undefined,
	sessionServings: number | null | undefined
): number {
	if (isValidQuickPlannerServings(sessionServings)) {
		return sessionServings;
	}
	return isValidServings(recipeServings) ? recipeServings : 2;
}

/** Count uncompleted recipe-backed planned meals in an inclusive `[weekStart, weekEnd]` window. */
export function countUncompletedWeekRecipeMeals(
	meals: ReadonlyArray<Pick<Meal, 'date' | 'recipeId' | 'completedAt'>>,
	weekStart: string,
	weekEnd: string
): number {
	if (!weekStart || !weekEnd || weekEnd < weekStart) return 0;
	let count = 0;
	for (const meal of meals) {
		if (meal.completedAt) continue;
		if (!meal.recipeId || !meal.recipeId.trim()) continue;
		if (meal.date >= weekStart && meal.date <= weekEnd) {
			count += 1;
		}
	}
	return count;
}

/** Suggest an initial 1..24 week-servings draft from session state or visible planned meals. */
export function resolveInitialWeekServingsDraft(
	meals: ReadonlyArray<Pick<Meal, 'date' | 'recipeId' | 'completedAt' | 'servings'>>,
	weekStart: string,
	weekEnd: string,
	sessionServings?: number | null,
	currentDraft?: number | null
): number {
	if (isValidQuickPlannerServings(currentDraft)) return currentDraft;
	if (isValidQuickPlannerServings(sessionServings)) return sessionServings;
	let sharedServings: number | undefined;
	for (const meal of meals) {
		if (meal.completedAt || !meal.recipeId?.trim()) continue;
		if (meal.date < weekStart || meal.date > weekEnd) continue;
		if (!isValidQuickPlannerServings(meal.servings)) {
			sharedServings = undefined;
			break;
		}
		if (sharedServings === undefined) {
			sharedServings = meal.servings;
		} else if (sharedServings !== meal.servings) {
			sharedServings = undefined;
			break;
		}
	}
	return sharedServings ?? DEFAULT_WEEK_SERVINGS;
}

/** Format contextual subtitle `Planning <Slot> · <Weekday, Mon D>` for slot-mode `Choose a recipe`. */
export function formatPickerSlotSubtitle(slot: string, date: string): string {
	const cleanSlot = slot.trim() || 'Meal';
	const parsed = parseExactCalendarKeyUtcNoon(date);
	const formattedDate = parsed ? pickerSlotDayFormatter.format(parsed) : date.trim();
	return formattedDate ? `Planning ${cleanSlot} · ${formattedDate}` : `Planning ${cleanSlot}`;
}

/** Format a calendar key as `<Weekday, Mon D>` (e.g. `Tue, Dec 8`), falling back to the trimmed key. */
export function formatPlannedMealDate(date: string): string {
	const trimmed = date.trim();
	const parsed = parseExactCalendarKeyUtcNoon(trimmed);
	return parsed ? pickerSlotDayFormatter.format(parsed) : trimmed;
}

/** Format the `#cook-todays-plan` checkbox label, preserving today's wording when `date === todayDate`. */
export function formatPlannedCookOptionLabel(
	slot: string,
	date: string,
	todayDate: string
): string {
	const slotLabel = (slot.trim() || 'meal').toLowerCase();
	const trimmedDate = date.trim();
	if (!trimmedDate || trimmedDate === todayDate.trim()) {
		return `Complete today’s planned ${slotLabel}`;
	}
	return `Complete planned ${slotLabel} for ${formatPlannedMealDate(trimmedDate)}`;
}

/** Format the subject phrase used in `validatePlannedCookTarget` errors, preserving today's wording. */
export function formatPlannedCookSubject(slot: string, date: string, todayDate: string): string {
	const slotLabel = (slot.trim() || 'meal').toLowerCase();
	const trimmedDate = date.trim();
	if (!trimmedDate || trimmedDate === todayDate.trim()) {
		return `Today’s planned ${slotLabel}`;
	}
	return `Planned ${slotLabel} for ${formatPlannedMealDate(trimmedDate)}`;
}

/** Format a compact scheduled-slot context line such as `Scheduled · Tue, Dec 8 · Dinner · 2 servings`. */
export function formatScheduledMealContext(
	date: string,
	slot: string,
	servings?: number,
	todayDate?: string
): string {
	const trimmedDate = date.trim();
	const cleanSlot = slot.trim() || 'Meal';
	const datePart =
		trimmedDate && todayDate && trimmedDate === todayDate.trim()
			? 'Today'
			: formatPlannedMealDate(trimmedDate);
	const servingsPart =
		typeof servings === 'number' && Number.isFinite(servings) && servings > 0
			? `${servings} ${servings === 1 ? 'serving' : 'servings'}`
			: '';
	return ['Scheduled', datePart, cleanSlot, servingsPart].filter(Boolean).join(' · ');
}

export type MenuApplyConflictMode = 'keep' | 'replace';

export type MenuApplyUndoSnapshot = {
	previousMeals: Meal[];
	appliedMeals: Meal[];
	mutatedDates: string[];
};

export type CaptureWeekMenuResult =
	{ ok: true; menu: MealMenu; truncatedCount: number } | { ok: false; error: string };

export type ApplyMenuResult =
	| {
			ok: true;
			state: AppState;
			addedCount: number;
			replacedCount: number;
			skippedMissingRecipes: number;
			skippedPastDates: number;
			mutatedDates: string[];
			undoSnapshot: MenuApplyUndoSnapshot;
	  }
	| {
			ok: false;
			reason: 'invalid-date' | 'capacity' | 'empty';
			error: string;
			skippedMissingRecipes: number;
			skippedPastDates: number;
	  };

function cloneMealEntry(meal: Meal): Meal {
	return JSON.parse(JSON.stringify(meal)) as Meal;
}

/** Validate a reusable menu name (trimmed non-empty, up to MAX_MENU_NAME_LENGTH characters). */
export function validateMenuName(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return 'Enter a menu name.';
	if (trimmed.length > MAX_MENU_NAME_LENGTH) {
		return `Menu name must be ${MAX_MENU_NAME_LENGTH} characters or fewer.`;
	}
	return '';
}

/** Capture scheduled meals from the visible 7-day week as a reusable relative-day menu. */
export function captureWeekAsMenu(input: {
	id: string;
	name: string;
	weekStart: string;
	meals: ReadonlyArray<MealPlanEntry>;
	recipes: ReadonlyArray<MealPlanRecipeInfo> | ReadonlyMap<string, MealPlanRecipeInfo>;
}): CaptureWeekMenuResult {
	const nameError = validateMenuName(input.name);
	if (nameError) return { ok: false, error: nameError };
	const startKey = input.weekStart.trim();
	if (!parseExactCalendarKeyUtcNoon(startKey)) {
		return { ok: false, error: 'Choose a valid week before saving a menu.' };
	}
	const dayOffsets = new Map<string, number>();
	for (let offset = 0; offset < 7; offset += 1) {
		const dayKey = addDaysToCalendarKey(startKey, offset);
		if (!dayKey) return { ok: false, error: 'Choose a valid week before saving a menu.' };
		dayOffsets.set(dayKey, offset);
	}
	const scheduled = scheduledMealsForWeek({
		weekStart: startKey,
		meals: input.meals,
		recipes: input.recipes
	});
	if (scheduled.length === 0) {
		return { ok: false, error: 'Plan at least one meal in this week before saving a menu.' };
	}
	const allItems: MenuEntry[] = [];
	for (const entry of scheduled) {
		const dayOffset = dayOffsets.get(entry.date);
		if (dayOffset === undefined) continue;
		const slot = entry.slot.trim();
		if (!slot) continue;
		if (entry.meal.recipeId !== undefined) {
			const rawServings =
				typeof entry.meal.servings === 'number' && Number.isFinite(entry.meal.servings)
					? Math.round(entry.meal.servings)
					: 1;
			const servings = Math.max(1, Math.min(10_000, rawServings));
			allItems.push({
				dayOffset,
				slot,
				recipeId: entry.meal.recipeId,
				servings,
				...(entry.note ? { note: entry.note } : {})
			});
		} else if (entry.note) {
			allItems.push({
				dayOffset,
				slot,
				note: entry.note
			});
		}
	}
	if (allItems.length === 0) {
		return { ok: false, error: 'Plan at least one meal in this week before saving a menu.' };
	}
	const truncatedCount = Math.max(0, allItems.length - MAX_MENU_ITEMS);
	const sliced = allItems.slice(0, MAX_MENU_ITEMS);
	const minDayOffset = sliced.reduce(
		(min, item) => Math.min(min, item.dayOffset),
		Number.POSITIVE_INFINITY
	);
	const items =
		Number.isFinite(minDayOffset) && minDayOffset > 0
			? sliced.map((item) => ({ ...item, dayOffset: item.dayOffset - minDayOffset }))
			: sliced;
	const days = Math.max(1, Math.min(7, new Set(items.map((item) => item.dayOffset)).size));
	return {
		ok: true,
		menu: {
			id: input.id,
			name: input.name.trim(),
			days,
			items
		},
		truncatedCount
	};
}

/** Save a new reusable menu into AppState while enforcing the MAX_MENUS cap. */
export function saveMenuToState(
	state: AppState,
	menu: MealMenu
): { ok: true; state: AppState } | { ok: false; error: string } {
	const existing = state.menus ?? [];
	if (existing.length >= MAX_MENUS) {
		return {
			ok: false,
			error: `You can save up to ${MAX_MENUS} menus. Delete an older menu first.`
		};
	}
	return {
		ok: true,
		state: {
			...state,
			menus: [...existing, menu]
		}
	};
}

/** Rename an existing saved menu in AppState. */
export function renameMenuInState(
	state: AppState,
	menuId: string,
	nextName: string
): { ok: true; state: AppState; menu: MealMenu } | { ok: false; error: string } {
	const nameError = validateMenuName(nextName);
	if (nameError) return { ok: false, error: nameError };
	const existing = state.menus ?? [];
	const index = existing.findIndex((menu) => menu.id === menuId);
	if (index < 0) return { ok: false, error: 'Saved menu not found.' };
	const updatedMenu: MealMenu = {
		...existing[index]!,
		name: nextName.trim()
	};
	const menus = existing.slice();
	menus[index] = updatedMenu;
	return {
		ok: true,
		state: { ...state, menus },
		menu: updatedMenu
	};
}

export type MenuDeleteUndoSnapshot = {
	menu: MealMenu;
	index: number;
};

export type UndoDeletedMenuResult =
	| { ok: true; state: AppState; menu: MealMenu }
	| { ok: false; reason: 'invalid' | 'duplicate' | 'capacity'; error: string };

function cloneMealMenu(menu: MealMenu): MealMenu {
	return {
		id: menu.id,
		name: menu.name,
		days: menu.days,
		items: menu.items.map((item) => ({
			dayOffset: item.dayOffset,
			slot: item.slot,
			...(item.recipeId !== undefined ? { recipeId: item.recipeId } : {}),
			...(item.servings !== undefined ? { servings: item.servings } : {}),
			...(item.note !== undefined ? { note: item.note } : {})
		}))
	};
}

/** Delete a saved menu from AppState, omitting `menus` when the collection becomes empty. */
export function deleteMenuFromState(state: AppState, menuId: string): AppState {
	if (!state.menus?.length) return state;
	const nextMenus = state.menus.filter((menu) => menu.id !== menuId);
	if (nextMenus.length === state.menus.length) return state;
	if (nextMenus.length === 0) {
		const { menus: _removed, ...rest } = state;
		return rest;
	}
	return { ...state, menus: nextMenus };
}

/** Delete a saved menu and capture a reversible snapshot with its original list index. */
export function deleteMenuWithUndo(
	state: AppState,
	menuId: string
): { state: AppState; undoSnapshot: MenuDeleteUndoSnapshot | null } {
	const existing = state.menus ?? [];
	const index = existing.findIndex((menu) => menu.id === menuId);
	if (index < 0) return { state, undoSnapshot: null };
	return {
		state: deleteMenuFromState(state, menuId),
		undoSnapshot: {
			menu: cloneMealMenu(existing[index]!),
			index
		}
	};
}

/** Restore a deleted saved menu at its prior index when capacity allows and its ID is still absent. */
export function undoDeletedMenu(
	state: AppState,
	snapshot: MenuDeleteUndoSnapshot | null | undefined,
	maxMenus = MAX_MENUS
): UndoDeletedMenuResult {
	if (!snapshot || !snapshot.menu || !snapshot.menu.id) {
		return {
			ok: false,
			reason: 'invalid',
			error: 'Could not restore the deleted menu.'
		};
	}
	const existing = state.menus ?? [];
	if (existing.some((menu) => menu.id === snapshot.menu.id)) {
		return {
			ok: false,
			reason: 'duplicate',
			error: `Menu “${snapshot.menu.name}” already exists.`
		};
	}
	if (existing.length >= maxMenus) {
		return {
			ok: false,
			reason: 'capacity',
			error: `Cannot restore “${snapshot.menu.name}”: you already have ${maxMenus} saved menus.`
		};
	}
	const restoredMenu = cloneMealMenu(snapshot.menu);
	const insertIndex = Math.max(0, Math.min(snapshot.index, existing.length));
	const nextMenus = existing.slice();
	nextMenus.splice(insertIndex, 0, restoredMenu);
	return {
		ok: true,
		state: { ...state, menus: nextMenus },
		menu: restoredMenu
	};
}

/** Restore a deleted saved menu into AppState at its prior index while enforcing MAX_MENUS. */
export function restoreMenuToState(
	state: AppState,
	menu: MealMenu,
	index?: number
): { ok: true; state: AppState } | { ok: false; error: string } {
	const existing = state.menus ?? [];
	if (existing.some((item) => item.id === menu.id)) {
		return { ok: true, state };
	}
	const clonedMenu = cloneMealMenu(menu);
	const saved = saveMenuToState(state, clonedMenu);
	if (!saved.ok) return saved;
	if (index === undefined || !Number.isInteger(index) || index < 0 || index >= existing.length) {
		return saved;
	}
	const nextMenus = existing.slice();
	nextMenus.splice(index, 0, clonedMenu);
	return {
		ok: true,
		state: {
			...state,
			menus: nextMenus
		}
	};
}
/** Check whether applying a menu fits within MAX_MEALS after accounting for any replaced meals. */
export function hasMenuApplyCapacity(
	currentMealCount: number,
	incomingCount: number,
	replacedCount = 0,
	maxMeals = MAX_MEALS
): boolean {
	return currentMealCount - replacedCount + incomingCount <= maxMeals;
}

/**
 * Apply a saved menu starting at `startDate` using `keep` or `replace` conflict handling.
 * Skips deleted recipes, guards against past dates before `todayKey` unless `allowPastDates` is true,
 * rejects applications exceeding `MAX_MEALS` before mutating state, and refreshes active shopping scopes.
 */
export function applyMenuToState(
	state: AppState,
	options: {
		menu: MealMenu;
		startDate: string;
		mode: MenuApplyConflictMode;
		todayKey: string;
		allowPastDates?: boolean;
		now?: Date;
		activeScopes?: Iterable<string>;
		createId: () => string;
		maxMeals?: number;
	}
): ApplyMenuResult {
	const startKey = options.startDate.trim();
	if (!parseExactCalendarKeyUtcNoon(startKey)) {
		return {
			ok: false,
			reason: 'invalid-date',
			error: 'Choose a valid start date.',
			skippedMissingRecipes: 0,
			skippedPastDates: 0
		};
	}
	const recipeIds = new Set(state.recipes.map((recipe) => recipe.id));
	const validEntries: MenuEntry[] = [];
	const candidates: Array<{ date: string; entry: MenuEntry }> = [];
	let skippedMissingRecipes = 0;
	let skippedPastDates = 0;

	for (const entry of options.menu.items) {
		if (entry.recipeId !== undefined && !recipeIds.has(entry.recipeId)) {
			skippedMissingRecipes += 1;
			continue;
		}
		validEntries.push(entry);
	}

	const baseOffset = validEntries.reduce(
		(min, entry) => (Number.isFinite(entry.dayOffset) ? Math.min(min, entry.dayOffset) : min),
		Number.POSITIVE_INFINITY
	);
	const offsetShift = Number.isFinite(baseOffset) && baseOffset > 0 ? baseOffset : 0;

	for (const entry of validEntries) {
		const targetDate = addDaysToCalendarKey(startKey, entry.dayOffset - offsetShift);
		if (!targetDate) continue;
		if (!options.allowPastDates && isPastPlannerDate(targetDate, options.todayKey)) {
			skippedPastDates += 1;
			continue;
		}
		candidates.push({ date: targetDate, entry });
	}

	if (candidates.length === 0) {
		const error =
			skippedMissingRecipes > 0 && skippedPastDates === 0
				? 'All recipes in this menu were deleted from your collection.'
				: skippedPastDates > 0
					? 'Choose today or a future start date to apply this menu.'
					: 'This menu has no meals to apply.';
		return {
			ok: false,
			reason: 'empty',
			error,
			skippedMissingRecipes,
			skippedPastDates
		};
	}

	let keptMeals: Meal[];
	const replacedMeals: Meal[] = [];
	if (options.mode === 'replace') {
		const targetSlots = new Set(
			candidates.map((item) => `${item.date}\0${item.entry.slot.trim().toLowerCase()}`)
		);
		keptMeals = [];
		for (const meal of state.meals) {
			const slotKey = `${meal.date.trim()}\0${meal.slot.trim().toLowerCase()}`;
			if (!meal.completedAt && targetSlots.has(slotKey)) {
				replacedMeals.push(meal);
			} else {
				keptMeals.push(meal);
			}
		}
	} else {
		keptMeals = state.meals.slice();
	}

	const maxMeals = options.maxMeals ?? MAX_MEALS;
	if (
		!hasMenuApplyCapacity(state.meals.length, candidates.length, replacedMeals.length, maxMeals)
	) {
		return {
			ok: false,
			reason: 'capacity',
			error: MEAL_STORAGE_LIMIT_MESSAGE,
			skippedMissingRecipes,
			skippedPastDates
		};
	}

	const usedIds = new Set(keptMeals.map((meal) => meal.id));
	const createdMeals: Meal[] = [];
	for (const { date, entry } of candidates) {
		let nextId = options.createId();
		let suffix = 2;
		while (!nextId || usedIds.has(nextId)) {
			nextId = `${nextId || 'meal'}-${suffix++}`;
		}
		usedIds.add(nextId);
		createdMeals.push({
			id: nextId,
			date,
			slot: entry.slot,
			...(entry.recipeId !== undefined ? { recipeId: entry.recipeId } : {}),
			...(entry.servings !== undefined ? { servings: entry.servings } : {}),
			...(entry.note !== undefined ? { note: entry.note } : {})
		});
	}

	const nextMeals = [...keptMeals, ...createdMeals];
	const mutatedDateSet = new Set<string>();
	for (const meal of createdMeals) mutatedDateSet.add(meal.date);
	for (const meal of replacedMeals) mutatedDateSet.add(meal.date);
	const mutatedDates = [...mutatedDateSet].sort();

	const safeNow = options.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
	const nextBaseState: AppState = { ...state, meals: nextMeals };
	const scopes = affectedMealPlanScopes(state.shopping, mutatedDates, {
		meals: [...state.meals, ...nextMeals],
		now: safeNow
	});
	const nextState = scopes.length
		? refreshMealPlanScopes(
				nextBaseState,
				scopes,
				safeNow,
				options.activeScopes ? { activeScopes: options.activeScopes } : undefined
			)
		: nextBaseState;

	return {
		ok: true,
		state: nextState,
		addedCount: createdMeals.length,
		replacedCount: replacedMeals.length,
		skippedMissingRecipes,
		skippedPastDates,
		mutatedDates,
		undoSnapshot: {
			previousMeals: state.meals.map(cloneMealEntry),
			appliedMeals: nextMeals.map(cloneMealEntry),
			mutatedDates
		}
	};
}

/** Restore the exact prior `meals` array and refresh affected shopping scopes after applying a menu. */
export function undoAppliedMenu(
	state: AppState,
	snapshot: MenuApplyUndoSnapshot | null | undefined,
	now: Date = new Date(),
	activeScopes?: Iterable<string>
): AppState | null {
	if (!snapshot) return null;
	if (state.meals.length !== snapshot.appliedMeals.length) return null;
	for (let index = 0; index < state.meals.length; index += 1) {
		if (!mealMatchesSnapshot(state.meals[index], snapshot.appliedMeals[index])) {
			return null;
		}
	}
	const restoredMeals = snapshot.previousMeals.map(cloneMealEntry);
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const nextBaseState: AppState = { ...state, meals: restoredMeals };
	const scopes = affectedMealPlanScopes(state.shopping, snapshot.mutatedDates, {
		meals: [...state.meals, ...restoredMeals],
		now: safeNow
	});
	return scopes.length
		? refreshMealPlanScopes(
				nextBaseState,
				scopes,
				safeNow,
				activeScopes ? { activeScopes } : undefined
			)
		: nextBaseState;
}

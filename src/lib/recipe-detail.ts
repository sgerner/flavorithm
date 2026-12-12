import { formatRecipeQuantity } from './domain.ts';
import {
	formatCompactRecipeTime,
	formatDurationMinutes,
	isPublicHttpsSourceUrl,
	isValidServings,
	MAX_RECIPE_SOURCE_NAME_LENGTH,
	MAX_SERVINGS,
	MIN_SERVINGS,
	isValidNutrition,
	recipeDetailTimeBadges,
	recipeHandsOnTime
} from './recipe-draft.ts';
import type { Recipe, RecipeIngredient } from './types.ts';

export {
	formatCompactRecipeTime,
	formatDurationMinutes,
	isValidServings,
	recipeDetailTimeBadges,
	recipeHandsOnTime
};

export const NUTRITION_COMPARISON_ROWS: readonly {
	key: keyof Recipe['nutrition'];
	label: string;
	unit: string;
}[] = [
	{ key: 'calories', label: 'Calories', unit: '' },
	{ key: 'fat', label: 'Total Fat', unit: 'g' },
	{ key: 'saturatedFat', label: 'Saturated Fat', unit: 'g' },
	{ key: 'sodium', label: 'Sodium', unit: 'mg' },
	{ key: 'carbs', label: 'Total Carbohydrate', unit: 'g' },
	{ key: 'fiber', label: 'Dietary Fiber', unit: 'g' },
	{ key: 'sugar', label: 'Total Sugars', unit: 'g' },
	{ key: 'protein', label: 'Protein', unit: 'g' }
];

export function parseNutritionEstimate(value: unknown): Recipe['nutrition'] | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const candidate = value as Partial<Recipe['nutrition']>;
	if (!isValidNutrition(candidate as Recipe['nutrition'])) return null;
	return {
		calories: candidate.calories!,
		fat: candidate.fat!,
		saturatedFat: candidate.saturatedFat!,
		sodium: candidate.sodium!,
		carbs: candidate.carbs!,
		fiber: candidate.fiber!,
		sugar: candidate.sugar!,
		protein: candidate.protein!
	};
}

export function formatNutritionDelta(current: number, estimated: number, unit = ''): string {
	const diff = estimated - current;
	if (diff === 0) return 'No change';
	return `${diff > 0 ? '+' : ''}${diff}${unit}`;
}

export const MIN_RECIPE_SERVINGS = MIN_SERVINGS;
export const MAX_RECIPE_SERVINGS = MAX_SERVINGS;
export const SERVING_MULTIPLIERS = [0.5, 1, 1.5, 2] as const;
export type ServingMultiplier = (typeof SERVING_MULTIPLIERS)[number];

export const RECIPE_TABS = ['recipe', 'nutrition'] as const;
export type RecipeTab = (typeof RECIPE_TABS)[number];

export type NutritionMode = 'serving' | 'scaled' | 'recipe';

export const RATING_STARS = [1, 2, 3, 4, 5] as const;

export function clampServings(value: number): number {
	if (!Number.isFinite(value)) return MIN_RECIPE_SERVINGS;
	const rounded = Math.round(value * 100) / 100;
	return Math.min(MAX_RECIPE_SERVINGS, Math.max(MIN_RECIPE_SERVINGS, rounded));
}

export function scaleServingsByMultiplier(recipeServings: number, multiplier: number): number {
	const baseline =
		Number.isFinite(recipeServings) && recipeServings > 0 ? recipeServings : MIN_RECIPE_SERVINGS;
	if (!Number.isFinite(multiplier) || multiplier <= 0) {
		return clampServings(baseline);
	}
	return clampServings(baseline * multiplier);
}

export function activeServingMultiplier(
	recipeServings: number,
	currentServings: number | null | undefined
): ServingMultiplier | null {
	if (!isValidServings(currentServings)) return null;
	const baseline =
		Number.isFinite(recipeServings) && recipeServings > 0 ? recipeServings : MIN_RECIPE_SERVINGS;
	for (const multiplier of SERVING_MULTIPLIERS) {
		const target = Math.round(baseline * multiplier * 100) / 100;
		if (currentServings === target) {
			return multiplier;
		}
	}
	return null;
}

export function resolveServingsFallback(
	candidate: number | null | undefined,
	recipeServings: number
): number {
	if (isValidServings(candidate)) return candidate;
	if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
		return clampServings(candidate);
	}
	if (Number.isFinite(recipeServings) && recipeServings > 0) {
		return clampServings(recipeServings);
	}
	return MIN_RECIPE_SERVINGS;
}

export function resolveActiveServings(
	servingCount: number | null | undefined,
	lastValidServings: number
): number {
	return isValidServings(servingCount) ? servingCount : clampServings(lastValidServings);
}

export function stepServings(
	current: number | null | undefined,
	delta: -1 | 1,
	lastValidServings: number
): number {
	if (isValidServings(current)) {
		return clampServings(current + delta);
	}
	if (typeof current === 'number' && Number.isFinite(current)) {
		return clampServings(current + delta);
	}
	return clampServings(lastValidServings + delta);
}

export function scaleIngredientQuantity(
	quantity: number,
	recipeServings: number,
	targetServings: number
): number {
	const baseline = Number.isFinite(recipeServings) && recipeServings > 0 ? recipeServings : 1;
	const scaled = (quantity * targetServings) / baseline;
	if (!Number.isFinite(scaled) || scaled <= 0) return 0;
	return scaled >= 0.1 ? +scaled.toFixed(2) : Number(scaled.toPrecision(2));
}

export function formatScaledIngredientQuantity(
	quantity: number,
	recipeServings: number,
	targetServings: number
): string {
	const baseline = Number.isFinite(recipeServings) && recipeServings > 0 ? recipeServings : 1;
	return formatRecipeQuantity((quantity * targetServings) / baseline);
}

export function nutritionMultiplierFor(
	mode: NutritionMode,
	recipeServings: number,
	scaledServings: number
): number {
	if (mode === 'recipe') return recipeServings;
	if (mode === 'scaled') return scaledServings;
	return 1;
}

export function nutritionServingSizeLabel(mode: NutritionMode, scaledServings: number): string {
	if (mode === 'recipe') return 'Whole recipe';
	if (mode === 'scaled') {
		return `${scaledServings} ${scaledServings === 1 ? 'serving' : 'servings'}`;
	}
	return '1 serving';
}

export function nutritionAmountHeading(mode: NutritionMode, scaledServings: number): string {
	if (mode === 'recipe') return 'Amount per recipe';
	if (mode === 'scaled') {
		return `Amount per ${scaledServings} ${scaledServings === 1 ? 'serving' : 'servings'}`;
	}
	return 'Amount per serving';
}

export function scaleNutritionValue(perServingValue: number, multiplier: number): number {
	return Math.round(perServingValue * multiplier);
}

export function nextRecipeTabForKey(current: RecipeTab, key: string): RecipeTab | undefined {
	const index = RECIPE_TABS.indexOf(current);
	const safeIndex = index >= 0 ? index : 0;
	if (key === 'ArrowRight') return RECIPE_TABS[(safeIndex + 1) % RECIPE_TABS.length];
	if (key === 'ArrowLeft') {
		return RECIPE_TABS[(safeIndex - 1 + RECIPE_TABS.length) % RECIPE_TABS.length];
	}
	if (key === 'Home') return RECIPE_TABS[0];
	if (key === 'End') return RECIPE_TABS[RECIPE_TABS.length - 1];
	return undefined;
}

export function bookmarkLabel(saved: boolean | undefined): string {
	return saved ? 'Unsave recipe' : 'Save recipe';
}

export function starRatingLabel(stars: number): string {
	return stars === 1 ? 'Rate 1 star' : `Rate ${stars} stars`;
}

export function ratingTabIndex(currentRating: number | undefined, star: number): 0 | -1 {
	const selected = RATING_STARS.find((value) => value === currentRating) ?? RATING_STARS[0];
	return star === selected ? 0 : -1;
}

export function toggleRecipeRating(
	currentRating: number | undefined,
	selectedStar: number
): number | undefined {
	return currentRating === selectedStar ? undefined : selectedStar;
}

export function nextRatingStarForKey(focusedStar: number, key: string): number | undefined {
	const index = RATING_STARS.indexOf(focusedStar as (typeof RATING_STARS)[number]);
	const safeIndex = index >= 0 ? index : 0;
	if (key === 'ArrowRight' || key === 'ArrowDown') {
		return RATING_STARS[(safeIndex + 1) % RATING_STARS.length];
	}
	if (key === 'ArrowLeft' || key === 'ArrowUp') {
		return RATING_STARS[(safeIndex - 1 + RATING_STARS.length) % RATING_STARS.length];
	}
	if (key === 'Home') return RATING_STARS[0];
	if (key === 'End') return RATING_STARS[RATING_STARS.length - 1];
	return undefined;
}

export function applyRecipeRating(
	recipe: Pick<Recipe, 'id' | 'rating'>,
	ratings: Record<string, number> | undefined,
	nextRating: number | undefined
): Record<string, number> | undefined {
	if (nextRating === undefined || nextRating <= 0) {
		delete recipe.rating;
		if (!ratings) return undefined;
		const updated = { ...ratings };
		delete updated[recipe.id];
		return Object.keys(updated).length > 0 ? updated : undefined;
	}
	recipe.rating = nextRating;
	return { ...(ratings ?? {}), [recipe.id]: nextRating };
}

export type IngredientSectionGroup = {
	heading?: string;
	startIndex: number;
	items: RecipeIngredient[];
};

export function groupRecipeIngredients(
	ingredients: readonly RecipeIngredient[]
): IngredientSectionGroup[] {
	if (!ingredients.length) return [];
	const groups: IngredientSectionGroup[] = [];
	let activeHeading = '';
	for (let index = 0; index < ingredients.length; index += 1) {
		const item = ingredients[index];
		const rawSection = item.section?.trim() ?? '';
		const effectiveHeading = rawSection || activeHeading;
		if (rawSection) activeHeading = rawSection;
		const last = groups.at(-1);
		if (!last || (last.heading ?? '') !== effectiveHeading) {
			groups.push({
				...(effectiveHeading ? { heading: effectiveHeading } : {}),
				startIndex: index,
				items: [item]
			});
		} else {
			last.items.push(item);
		}
	}
	return groups;
}

export type StepSectionGroup = {
	heading?: string;
	startIndex: number;
	steps: Array<{ index: number; text: string }>;
};

export function groupRecipeSteps(
	steps: readonly string[],
	stepSections?: readonly string[]
): StepSectionGroup[] {
	if (!steps.length) return [];
	const groups: StepSectionGroup[] = [];
	let activeHeading = '';
	for (let index = 0; index < steps.length; index += 1) {
		const rawSection = stepSections?.[index]?.trim() ?? '';
		const effectiveHeading = rawSection || activeHeading;
		if (rawSection) activeHeading = rawSection;
		const last = groups.at(-1);
		if (!last || (last.heading ?? '') !== effectiveHeading) {
			groups.push({
				...(effectiveHeading ? { heading: effectiveHeading } : {}),
				startIndex: index,
				steps: [{ index, text: steps[index] }]
			});
		} else {
			last.steps.push({ index, text: steps[index] });
		}
	}
	return groups;
}

export function safeRecipeSourceUrl(source: string | undefined): string | undefined {
	const trimmed = typeof source === 'string' ? source.trim() : '';
	if (!trimmed || !isPublicHttpsSourceUrl(trimmed)) return undefined;
	return trimmed;
}

export function cleanRecipeSourceName(sourceName: string | undefined): string | undefined {
	const trimmed =
		typeof sourceName === 'string' ? sourceName.trim().slice(0, MAX_RECIPE_SOURCE_NAME_LENGTH) : '';
	return trimmed || undefined;
}

export type RecipeCookHistoryEntry = {
	mealId: string;
	completedAt: string;
	completedTime: number;
	date: string;
	slot: string;
	servings?: number;
};

export type RecipeCookSummary = {
	recipeId: string;
	cookCount: number;
	lastCookedAt: string;
	lastCookedTime: number;
	recentMeals: RecipeCookHistoryEntry[];
};

export type RecipeCookHistoryIndex = ReadonlyMap<string, RecipeCookSummary>;

const MS_PER_DAY = 86_400_000;
const shortCookDateFormatter = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric'
});
const shortCookDateWithYearFormatter = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric',
	year: 'numeric'
});

function resolveReferenceDate(now?: Date | number): Date {
	if (now instanceof Date && Number.isFinite(now.getTime())) return now;
	if (typeof now === 'number' && Number.isFinite(now)) return new Date(now);
	return new Date();
}

function startOfLocalDayMs(date: Date): number {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatRelativeCookDate(completedAt: string, now?: Date | number): string {
	if (!completedAt || typeof completedAt !== 'string') return '';
	const parsed = Date.parse(completedAt);
	if (!Number.isFinite(parsed)) return '';
	const refDate = resolveReferenceDate(now);
	const cookedDate = new Date(parsed);
	const diffDays = Math.round(
		(startOfLocalDayMs(refDate) - startOfLocalDayMs(cookedDate)) / MS_PER_DAY
	);
	if (diffDays <= 0) return 'today';
	if (diffDays === 1) return 'yesterday';
	if (diffDays < 7) return `${diffDays} days ago`;
	if (diffDays < 30) {
		const weeks = Math.floor(diffDays / 7);
		return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
	}
	if (diffDays < 365) {
		const months = Math.floor(diffDays / 30);
		return months === 1 ? '1 month ago' : `${months} months ago`;
	}
	const years = Math.floor(diffDays / 365);
	return years === 1 ? '1 year ago' : `${years} years ago`;
}

export function formatShortCookDate(completedAt: string, now?: Date | number): string {
	if (!completedAt || typeof completedAt !== 'string') return '';
	const parsed = Date.parse(completedAt);
	if (!Number.isFinite(parsed)) return '';
	const refDate = resolveReferenceDate(now);
	const cookedDate = new Date(parsed);
	return cookedDate.getFullYear() === refDate.getFullYear()
		? shortCookDateFormatter.format(cookedDate)
		: shortCookDateWithYearFormatter.format(cookedDate);
}

export function formatRecipeCookMeta(
	summary: RecipeCookSummary | null | undefined,
	now?: Date | number
): string {
	if (!summary || summary.cookCount <= 0) return 'Never cooked';
	const recency = formatRelativeCookDate(summary.lastCookedAt, now);
	return recency ? `Cooked ${recency} · ${summary.cookCount}x` : `Cooked ${summary.cookCount}x`;
}

export function formatRecipeCookDetailSummary(
	summary: RecipeCookSummary | null | undefined,
	now?: Date | number
): string {
	if (!summary || summary.cookCount <= 0) return 'Never cooked';
	const countLabel = `Cooked ${summary.cookCount} ${summary.cookCount === 1 ? 'time' : 'times'}`;
	const recency = formatRelativeCookDate(summary.lastCookedAt, now);
	const shortDate = formatShortCookDate(summary.lastCookedAt, now);
	if (recency && shortDate) {
		return `${countLabel} · Last cooked ${recency} (${shortDate})`;
	}
	if (recency) return `${countLabel} · Last cooked ${recency}`;
	if (shortDate) return `${countLabel} · Last cooked ${shortDate}`;
	return countLabel;
}

export function formatRecentCookDates(
	entries: readonly RecipeCookHistoryEntry[],
	now?: Date | number,
	limit = 3
): string {
	const labels: string[] = [];
	const max = Math.max(0, Math.floor(limit));
	for (const entry of entries) {
		if (labels.length >= max) break;
		const formatted = formatShortCookDate(entry.completedAt, now);
		if (formatted) labels.push(formatted);
	}
	return labels.join(', ');
}

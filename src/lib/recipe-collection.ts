import {
	COVER_PATH,
	formatRecipeQuantity,
	hasZeroNutrition,
	MAX_RECIPES,
	type PantryReadinessFilter
} from '#lib/domain.ts';
import {
	COOKING_TIME_OPTIONS,
	COOKING_TIME_VALUES,
	evaluateRecipeConflicts,
	hasActiveDietaryRestrictions,
	type CookingTimeOption
} from '#lib/discovery.ts';
import { validateRecipeDraftFields } from '#lib/form-validation.ts';
import { prefersReducedMotion } from '#lib/motion.ts';
import {
	applyRecipeRating,
	formatRecentCookDates,
	formatRecipeCookDetailSummary,
	formatRecipeCookMeta,
	formatRelativeCookDate,
	formatScaledIngredientQuantity,
	formatShortCookDate,
	groupRecipeIngredients,
	groupRecipeSteps,
	isValidServings,
	resolveServingsFallback,
	scaleIngredientQuantity,
	type RecipeCookHistoryEntry,
	type RecipeCookHistoryIndex,
	type RecipeCookSummary
} from '#lib/recipe-detail.ts';
import {
	applyBatchRecipeTagChanges,
	canonicalizeRecipeTagList,
	clampSubTimesWithinMax,
	collectHouseholdRecipeTags,
	hasIngredientsOrServingsChanged,
	isDraftNutritionStale,
	isHttpsUrl,
	isValidNutrition,
	MAX_COOKING_TIME,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	MAX_INGREDIENT_NOTE_LENGTH,
	MAX_INGREDIENT_QUANTITY,
	MAX_PINNED_TAG_LENGTH,
	MAX_PINNED_TAGS,
	MAX_SAVED_FILTER_NAME_LENGTH,
	MAX_SAVED_FILTERS,
	MAX_RECIPE_SECTION_LENGTH,
	MAX_RECIPE_SOURCE_URL_LENGTH,
	MAX_RECIPE_TAG_LENGTH,
	MAX_RECIPE_UI_TAGS,
	MIN_INGREDIENT_QUANTITY,
	normalizeOptionalMinutes,
	normalizePinnedTags,
	normalizeRecipeTagLabel,
	normalizeRecipeTagMatchKey,
	normalizeSavedFilterName,
	normalizeSavedRecipeFilter,
	normalizeSavedRecipeFilters,
	parseHttpsUrl,
	prefersCanonicalTagLabel,
	recipeDetailTimeBadges,
	recipeHandsOnTime,
	reconcileMergedRecipeDurations,
	reconcileMergedStepSections,
	resolveCanonicalRecipeTag,
	resolveRecipeNutritionStale,
	normalizeDraftIngredients,
	normalizeDraftStepsAndSections,
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import type { PickerOption } from '#lib/search-picker.ts';
import type { Meal, Preferences, Recipe, SavedRecipeFilter } from '#lib/types.ts';

export {
	applyBatchRecipeTagChanges,
	canonicalizeRecipeTagList,
	collectHouseholdRecipeTags,
	formatRecentCookDates,
	formatRecipeCookDetailSummary,
	formatRecipeCookMeta,
	formatRelativeCookDate,
	formatShortCookDate,
	hasZeroNutrition,
	MAX_PINNED_TAG_LENGTH,
	MAX_PINNED_TAGS,
	MAX_SAVED_FILTER_NAME_LENGTH,
	MAX_SAVED_FILTERS,
	MAX_RECIPE_TAG_LENGTH,
	MAX_RECIPE_UI_TAGS,
	MAX_RECIPES,
	normalizePinnedTags,
	normalizeRecipeTagLabel,
	normalizeRecipeTagMatchKey,
	normalizeSavedFilterName,
	normalizeSavedRecipeFilter,
	normalizeSavedRecipeFilters,
	resolveCanonicalRecipeTag,
	type RecipeCookHistoryEntry,
	type RecipeCookHistoryIndex,
	type RecipeCookSummary
};
export const DEFAULT_RECIPE_FILTER = 'For you';
export const PANTRY_RECIPE_FILTER = 'From my pantry';
export const QUICK_AND_EASY_FILTER = 'Quick & easy';
export const QUICK_AND_EASY_MAX_TIME: CookingTimeOption = 30;
export const RECIPE_PRESET_FILTERS = ['Plant-powered', 'Comfort food', 'High protein'] as const;
export type RecipePresetFilter = (typeof RECIPE_PRESET_FILTERS)[number];
export type RecipeRatingFilter = 'any' | 'unrated' | '3+' | '4+' | '5';

export const RECIPE_RATING_FILTER_OPTIONS: ReadonlyArray<{
	id: RecipeRatingFilter;
	label: string;
	shortLabel: string;
}> = [
	{ id: 'any', label: 'Rating: Any', shortLabel: 'Any' },
	{ id: 'unrated', label: 'Rating: Unrated', shortLabel: 'Unrated' },
	{ id: '3+', label: 'Rating: 3+ stars', shortLabel: '3+ stars' },
	{ id: '4+', label: 'Rating: 4+ stars', shortLabel: '4+ stars' },
	{ id: '5', label: 'Rating: 5 stars', shortLabel: '5 stars' }
];

export const RECIPE_MAX_TIME_OPTIONS: ReadonlyArray<{
	value: CookingTimeOption;
	label: string;
	shortLabel: string;
}> = COOKING_TIME_OPTIONS.map((option) => ({
	value: option.value,
	label: `Max time: <= ${option.shortLabel}`,
	shortLabel: `<= ${option.shortLabel}`
}));

export function isRecipePresetFilter(value: string): value is RecipePresetFilter {
	return (RECIPE_PRESET_FILTERS as readonly string[]).includes(value);
}

export function isRecipeRatingFilter(value: string): value is RecipeRatingFilter {
	return (
		value === 'any' || value === 'unrated' || value === '3+' || value === '4+' || value === '5'
	);
}

export function isRecipeMaxTimeOption(value: number): value is CookingTimeOption {
	return (COOKING_TIME_VALUES as readonly number[]).includes(value);
}

export function toggleRecipePresetFilter(
	presets: readonly RecipePresetFilter[],
	preset: RecipePresetFilter
): RecipePresetFilter[] {
	const active = new Set(presets);
	if (active.has(preset)) active.delete(preset);
	else active.add(preset);
	return RECIPE_PRESET_FILTERS.filter((entry) => active.has(entry));
}

export function formatRecipeRatingFilterLabel(ratingFilter: RecipeRatingFilter): string {
	return (
		RECIPE_RATING_FILTER_OPTIONS.find((option) => option.id === ratingFilter)?.shortLabel ?? ''
	);
}

export function formatRecipeMaxTimeLabel(maxTime: CookingTimeOption): string {
	return `<= ${maxTime} min`;
}

export const COPY_RECIPE_SUFFIX = ' (Copy)';
const MAX_RECIPE_TITLE_LENGTH = 200;
const RECENT_COOK_HISTORY_LIMIT = 5;

const cookHistoryCache = new WeakMap<readonly Meal[], RecipeCookHistoryIndex>();

function compareCookEntriesDesc(a: RecipeCookHistoryEntry, b: RecipeCookHistoryEntry): number {
	return (
		b.completedTime - a.completedTime ||
		b.completedAt.localeCompare(a.completedAt) ||
		b.mealId.localeCompare(a.mealId)
	);
}

export function buildRecipeCookHistoryIndex(meals: readonly Meal[]): RecipeCookHistoryIndex {
	const cached = cookHistoryCache.get(meals);
	if (cached) return cached;

	const index = new Map<string, RecipeCookSummary>();
	for (const meal of meals) {
		const recipeId = typeof meal.recipeId === 'string' ? meal.recipeId : '';
		if (!recipeId.trim()) continue;
		const completedAt = typeof meal.completedAt === 'string' ? meal.completedAt.trim() : '';
		if (!completedAt) continue;
		const completedTime = Date.parse(completedAt);
		if (!Number.isFinite(completedTime)) continue;

		const entry: RecipeCookHistoryEntry = {
			mealId: meal.id,
			completedAt,
			completedTime,
			date: meal.date,
			slot: meal.slot,
			...(typeof meal.servings === 'number' && Number.isFinite(meal.servings)
				? { servings: meal.servings }
				: {})
		};

		const existing = index.get(recipeId);
		if (!existing) {
			index.set(recipeId, {
				recipeId,
				cookCount: 1,
				lastCookedAt: completedAt,
				lastCookedTime: completedTime,
				recentMeals: [entry]
			});
			continue;
		}

		existing.cookCount += 1;
		if (
			completedTime > existing.lastCookedTime ||
			(completedTime === existing.lastCookedTime && completedAt > existing.lastCookedAt)
		) {
			existing.lastCookedAt = completedAt;
			existing.lastCookedTime = completedTime;
		}

		// Insert into bounded top-K newest entries in O(1) time (K = RECENT_COOK_HISTORY_LIMIT)
		const recent = existing.recentMeals;
		let insertAt = recent.length;
		for (let i = 0; i < recent.length; i += 1) {
			if (compareCookEntriesDesc(entry, recent[i]!) < 0) {
				insertAt = i;
				break;
			}
		}
		if (insertAt < RECENT_COOK_HISTORY_LIMIT) {
			recent.splice(insertAt, 0, entry);
			if (recent.length > RECENT_COOK_HISTORY_LIMIT) {
				recent.length = RECENT_COOK_HISTORY_LIMIT;
			}
		}
	}

	cookHistoryCache.set(meals, index);
	return index;
}

export type RecipeView = 'discover' | 'saved';

export type RecipeSortMode =
	| 'recommended'
	| 'title'
	| 'time'
	| 'rating'
	| 'recent'
	| 'recently-cooked'
	| 'longest-since-cooked'
	| 'most-cooked';

export const RECIPE_SORT_OPTIONS: ReadonlyArray<{ id: RecipeSortMode; label: string }> = [
	{ id: 'recommended', label: 'Recommended' },
	{ id: 'title', label: 'Title (A-Z)' },
	{ id: 'time', label: 'Cooking time' },
	{ id: 'rating', label: 'Highest rated' },
	{ id: 'recent', label: 'Recently added' },
	{ id: 'recently-cooked', label: 'Recently cooked' },
	{ id: 'longest-since-cooked', label: 'Longest since cooked' },
	{ id: 'most-cooked', label: 'Most cooked' }
];

export type RecipeViewSortState = Record<RecipeView, RecipeSortMode>;

export const DEFAULT_VIEW_SORT: Readonly<RecipeViewSortState> = {
	discover: 'recommended',
	saved: 'title'
};

export function createRecipeSortState(): RecipeViewSortState {
	return { ...DEFAULT_VIEW_SORT };
}

export type RecipeCookStatusFilter = 'all' | 'cooked' | 'never-cooked';

export type { PantryReadinessFilter };

export const PANTRY_READINESS_OPTIONS: readonly {
	value: PantryReadinessFilter;
	label: string;
}[] = [
	{ value: 'ready', label: 'Ready now' },
	{ value: 'almost', label: 'Missing 1-2' },
	{ value: 'any', label: 'Any match' }
];

export function formatPantryReadinessLabel(readiness: PantryReadinessFilter): string {
	if (readiness === 'ready') return 'Ready now';
	if (readiness === 'almost') return 'Missing 1-2';
	return 'Any match';
}

export type RecipeFilterState = {
	filter: string;
	query: string;
	showHiddenRecipes: boolean;
	tags: string[];
	cuisine: string;
	hideConflictingRecipes?: boolean;
	ratingFilter?: RecipeRatingFilter;
	maxTime?: CookingTimeOption | null;
	pantryOnly?: boolean;
	pantryReadiness?: PantryReadinessFilter;
	presets?: RecipePresetFilter[];
	cookStatus?: RecipeCookStatusFilter;
};

export type RecipeFacetOption = {
	key: string;
	label: string;
	count: number;
};

export type FilterTabsOverflowState = {
	left: boolean;
	right: boolean;
};

export type FilterTabButtonLike = {
	dataset: { readonly [key: string]: string | undefined };
	getBoundingClientRect: () => { left: number; width: number };
};

export type FilterTabsScrollContainer = {
	scrollLeft: number;
	clientWidth: number;
	scrollWidth: number;
	getBoundingClientRect: () => { left: number };
	querySelectorAll: (
		selector: 'button'
	) => ArrayLike<FilterTabButtonLike> | Iterable<FilterTabButtonLike>;
	scrollTo: (options: ScrollToOptions) => void;
};

export type FilterTabsObserverEnvironment = {
	window?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
	document?: { fonts?: { ready?: PromiseLike<unknown> } | null } | null;
	ResizeObserver?:
		| (new (callback: ResizeObserverCallback) => Pick<ResizeObserver, 'observe' | 'disconnect'>)
		| null;
};

export function normalizeRecipeFacetLabel(value: string): string {
	return value.trim().replace(/\s+/g, ' ');
}

export function normalizeRecipeFacetKey(value: string): string {
	return normalizeRecipeFacetLabel(value).toLowerCase();
}

export function hasActiveRecipeFilters(
	state: Pick<RecipeFilterState, 'filter' | 'query' | 'showHiddenRecipes'> &
		Partial<
			Pick<
				RecipeFilterState,
				| 'tags'
				| 'cuisine'
				| 'hideConflictingRecipes'
				| 'ratingFilter'
				| 'maxTime'
				| 'pantryOnly'
				| 'pantryReadiness'
				| 'presets'
				| 'cookStatus'
			>
		>
): boolean {
	return (
		state.filter !== DEFAULT_RECIPE_FILTER ||
		state.query.length > 0 ||
		state.showHiddenRecipes ||
		Boolean(state.hideConflictingRecipes) ||
		(state.ratingFilter !== undefined && state.ratingFilter !== 'any') ||
		state.maxTime != null ||
		Boolean(state.pantryOnly) ||
		(state.presets?.length ?? 0) > 0 ||
		state.cookStatus === 'cooked' ||
		state.cookStatus === 'never-cooked' ||
		(state.tags?.some((tag) => normalizeRecipeFacetKey(tag).length > 0) ?? false) ||
		normalizeRecipeFacetKey(state.cuisine ?? '').length > 0
	);
}

export function countActiveSecondaryRecipeFilters(state: {
	tags: readonly string[];
	cuisine: string;
	maxTime: CookingTimeOption | null;
	ratingFilter: RecipeRatingFilter;
	sort: RecipeSortMode;
	view: RecipeView;
}): number {
	let count = 0;
	count += state.tags.filter((tag) => normalizeRecipeFacetKey(tag).length > 0).length;
	if (normalizeRecipeFacetKey(state.cuisine).length > 0) count += 1;
	if (state.maxTime !== null) count += 1;
	if (state.ratingFilter !== 'any') count += 1;
	if (state.sort !== DEFAULT_VIEW_SORT[state.view]) count += 1;
	return count;
}

export function resolveActiveFilterTabKey(state: {
	preferred: string | null;
	filter: string;
	pantryOnly: boolean;
	quickAndEasy: boolean;
	presets: readonly RecipePresetFilter[];
	cookStatus: RecipeCookStatusFilter;
	hideConflictingRecipes: boolean;
	showHiddenRecipes: boolean;
	pantryFilterKey?: string;
}): string {
	const pantryKey = state.pantryFilterKey ?? 'From my pantry';
	const isKeyActive = (key: string) =>
		key === 'hide-conflicts'
			? state.hideConflictingRecipes
			: key === 'hidden'
				? state.showHiddenRecipes
				: key === pantryKey
					? state.pantryOnly
					: key === QUICK_AND_EASY_FILTER
						? state.quickAndEasy
						: key === 'cooked'
							? state.cookStatus === 'cooked'
							: key === 'never-cooked'
								? state.cookStatus === 'never-cooked'
								: state.presets.some((preset) => preset === key) || state.filter === key;
	if (
		state.preferred &&
		state.preferred !== DEFAULT_RECIPE_FILTER &&
		isKeyActive(state.preferred)
	) {
		return state.preferred;
	}
	if (state.pantryOnly) return pantryKey;
	if (state.quickAndEasy) return QUICK_AND_EASY_FILTER;
	if (state.presets.length > 0) return state.presets[0]!;
	if (state.filter !== DEFAULT_RECIPE_FILTER) return state.filter;
	if (state.cookStatus !== 'all') return state.cookStatus;
	if (state.hideConflictingRecipes) return 'hide-conflicts';
	if (state.showHiddenRecipes) return 'hidden';
	return DEFAULT_RECIPE_FILTER;
}

export function resetRecipeFilterState(): RecipeFilterState {
	return {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false,
		tags: [],
		cuisine: '',
		ratingFilter: 'any',
		maxTime: null,
		pantryOnly: false,
		pantryReadiness: 'any',
		presets: []
	};
}

export function visibleRecipesForView(
	recipes: Recipe[],
	view: RecipeView,
	showHiddenRecipes = false
): Recipe[] {
	return recipes.filter(
		(recipe) => (view !== 'saved' || Boolean(recipe.saved)) && (showHiddenRecipes || !recipe.hidden)
	);
}

export function listRecipeCuisines(recipes: Recipe[], activeCuisine = ''): RecipeFacetOption[] {
	const byKey = new Map<string, RecipeFacetOption>();
	for (const recipe of recipes) {
		const label = normalizeRecipeFacetLabel(recipe.cuisine ?? '');
		if (!label) continue;
		const key = label.toLowerCase();
		const existing = byKey.get(key);
		if (existing) existing.count += 1;
		else byKey.set(key, { key, label, count: 1 });
	}
	const activeLabel = normalizeRecipeFacetLabel(activeCuisine);
	const activeKey = activeLabel.toLowerCase();
	if (activeLabel && !byKey.has(activeKey)) {
		byKey.set(activeKey, { key: activeKey, label: activeLabel, count: 0 });
	}
	return Array.from(byKey.values()).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
	);
}

export function listRecipeTags(recipes: Recipe[], activeTags: string[] = []): RecipeFacetOption[] {
	const byMatchKey = new Map<string, RecipeFacetOption>();
	for (const recipe of recipes) {
		const seenInRecipe = new Set<string>();
		for (const rawTag of recipe.tags ?? []) {
			const label = normalizeRecipeFacetLabel(rawTag);
			if (!label) continue;
			const matchKey = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
			if (seenInRecipe.has(matchKey)) continue;
			seenInRecipe.add(matchKey);
			const existing = byMatchKey.get(matchKey);
			if (existing) {
				existing.count += 1;
				if (prefersCanonicalTagLabel(existing.label, label)) {
					existing.label = label;
					existing.key = label.toLowerCase();
				}
			} else {
				byMatchKey.set(matchKey, { key: label.toLowerCase(), label, count: 1 });
			}
		}
	}
	for (const rawActive of activeTags) {
		const activeLabel = normalizeRecipeFacetLabel(rawActive);
		if (!activeLabel) continue;
		const activeMatchKey = normalizeRecipeTagMatchKey(activeLabel) || activeLabel.toLowerCase();
		if (!byMatchKey.has(activeMatchKey)) {
			byMatchKey.set(activeMatchKey, {
				key: activeLabel.toLowerCase(),
				label: activeLabel,
				count: 0
			});
		}
	}
	return Array.from(byMatchKey.values()).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
	);
}

export function buildRecipeFacetPickerOptions(
	recipes: Recipe[],
	active: { tags?: string[]; cuisine?: string } = {}
): PickerOption[] {
	const activeTagKeys = Array.from(
		new Set(
			(active.tags ?? [])
				.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag))
				.filter(Boolean)
		)
	);
	const activeTagSet = new Set(activeTagKeys);
	const activeCuisineKey = normalizeRecipeFacetKey(active.cuisine ?? '');
	const cuisineScopedRecipes =
		activeTagKeys.length > 0
			? recipes.filter((recipe) => {
					const recipeTagKeys = new Set(
						(recipe.tags ?? []).map(
							(tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag)
						)
					);
					return activeTagKeys.every((key) => recipeTagKeys.has(key));
				})
			: recipes;
	const tagScopedRecipes = activeCuisineKey
		? cuisineScopedRecipes.filter(
				(recipe) => normalizeRecipeFacetKey(recipe.cuisine ?? '') === activeCuisineKey
			)
		: cuisineScopedRecipes;
	const cuisines = listRecipeCuisines(cuisineScopedRecipes, active.cuisine ?? '');
	const tags = listRecipeTags(tagScopedRecipes, active.tags ?? []);
	const hasActive = activeTagSet.size > 0 || Boolean(activeCuisineKey);
	const options: PickerOption[] = [
		{
			id: 'all',
			label: 'All tags & cuisines',
			detail: hasActive
				? 'Clear active tag and cuisine filters'
				: `${recipes.length} ${recipes.length === 1 ? 'recipe' : 'recipes'}`,
			searchText: 'all clear reset tags cuisines',
			selected: !hasActive
		}
	];
	for (const cuisine of cuisines) {
		options.push({
			id: `cuisine:${cuisine.key}`,
			label: cuisine.label,
			detail: `Cuisine · ${cuisine.count} ${cuisine.count === 1 ? 'recipe' : 'recipes'}`,
			searchText: `cuisine ${cuisine.label}`,
			selected: activeCuisineKey === cuisine.key
		});
	}
	for (const tag of tags) {
		const tagMatchKey = normalizeRecipeTagMatchKey(tag.label) || tag.key;
		options.push({
			id: `tag:${tag.key}`,
			label: tag.label,
			detail: `Tag · ${tag.count} ${tag.count === 1 ? 'recipe' : 'recipes'}`,
			searchText: `tag ${tag.label} ${tagMatchKey}`,
			selected: activeTagSet.has(tagMatchKey)
		});
	}
	return options;
}

export function isRecipeBrowseView(page: string): page is RecipeView {
	return page === 'discover' || page === 'saved';
}

export function resolveRecipeBrowseView(
	page: string,
	fallbackView: RecipeView = 'discover'
): RecipeView {
	return isRecipeBrowseView(page) ? page : fallbackView;
}

export function removeRecipeTagFilter(tags: string[], rawTag: string): string[] {
	const targetKey = normalizeRecipeTagMatchKey(rawTag) || normalizeRecipeFacetKey(rawTag);
	if (!targetKey) return [...tags];
	return tags.filter(
		(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) !== targetKey
	);
}

export function isRecipeTagActive(tags: string[], rawTag: string): boolean {
	const targetKey = normalizeRecipeTagMatchKey(rawTag) || normalizeRecipeFacetKey(rawTag);
	return Boolean(
		targetKey &&
		tags.some(
			(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) === targetKey
		)
	);
}

export const DEFAULT_CARD_TAG_LIMIT = 4;

export type RecipeCardTagEntry = {
	tag: string;
	index: number;
	active: boolean;
};

export type RecipeCardTagDisplay = {
	ordered: RecipeCardTagEntry[];
	visible: RecipeCardTagEntry[];
	hiddenCount: number;
	hasOverflow: boolean;
	expanded: boolean;
};

export function resolveRecipeCardTags(
	tags: string[],
	activeTags: string[],
	options?: { expanded?: boolean; limit?: number }
): RecipeCardTagDisplay {
	const limit = Math.max(1, Math.trunc(options?.limit ?? DEFAULT_CARD_TAG_LIMIT));
	const activeTagKeys = new Set<string>();
	for (const entry of activeTags) {
		const key = normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry);
		if (key) activeTagKeys.add(key);
	}
	const activeEntries: RecipeCardTagEntry[] = [];
	const inactiveEntries: RecipeCardTagEntry[] = [];
	for (let index = 0; index < tags.length; index += 1) {
		const tag = tags[index]!;
		const tagKey =
			activeTagKeys.size > 0 ? normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag) : '';
		const active = Boolean(tagKey && activeTagKeys.has(tagKey));
		const entry: RecipeCardTagEntry = { tag, index, active };
		if (active) activeEntries.push(entry);
		else inactiveEntries.push(entry);
	}
	const ordered = activeEntries.length ? [...activeEntries, ...inactiveEntries] : inactiveEntries;
	const hasOverflow = ordered.length > limit;
	const expanded = hasOverflow && Boolean(options?.expanded);
	const visible = !hasOverflow || expanded ? ordered : ordered.slice(0, limit);
	const hiddenCount = hasOverflow ? ordered.length - limit : 0;
	return {
		ordered,
		visible,
		hiddenCount,
		hasOverflow,
		expanded
	};
}

export function isRecipeCuisineActive(activeCuisine: string, rawCuisine: string): boolean {
	const targetKey = normalizeRecipeFacetKey(rawCuisine);
	return Boolean(targetKey && normalizeRecipeFacetKey(activeCuisine) === targetKey);
}

export function resolveRecipeFacetPickerDisplay(
	active: { tags?: string[]; cuisine?: string },
	options?: readonly PickerOption[]
): {
	count: number;
	value: string;
	fallback: string;
} {
	const activeTags = (active.tags ?? []).filter((tag) => normalizeRecipeFacetKey(tag).length > 0);
	const activeCuisineKey = normalizeRecipeFacetKey(active.cuisine ?? '');
	const count = (activeCuisineKey ? 1 : 0) + activeTags.length;
	let value = '';
	if (count === 1) {
		if (activeCuisineKey) {
			value = `cuisine:${activeCuisineKey}`;
		} else {
			const singleTag = activeTags[0] ?? '';
			const matchKey = normalizeRecipeTagMatchKey(singleTag) || normalizeRecipeFacetKey(singleTag);
			const matchedOption = options?.find(
				(opt) =>
					opt.id.startsWith('tag:') &&
					(normalizeRecipeTagMatchKey(opt.label) || normalizeRecipeFacetKey(opt.label)) === matchKey
			);
			value = matchedOption ? matchedOption.id : `tag:${normalizeRecipeFacetKey(singleTag)}`;
		}
	}
	const fallback = count > 1 ? `${count} filters active` : '';
	return { count, value, fallback };
}

export function applyRecipeFacetOption(
	options: PickerOption[],
	optionId: string,
	active: { tags: string[]; cuisine: string }
): { tags: string[]; cuisine: string; changed: boolean } {
	if (optionId === 'all') {
		return {
			tags: [],
			cuisine: '',
			changed: true
		};
	}
	const match = options.find((item) => item.id === optionId);
	if (!match) {
		return {
			tags: [...active.tags],
			cuisine: active.cuisine,
			changed: false
		};
	}
	if (optionId.startsWith('cuisine:')) {
		return {
			tags: [...active.tags],
			cuisine: toggleRecipeCuisineFilter(active.cuisine, match.label, true),
			changed: true
		};
	}
	if (optionId.startsWith('tag:')) {
		return {
			tags: toggleRecipeTagFilter(active.tags, match.label, true),
			cuisine: active.cuisine,
			changed: true
		};
	}
	return {
		tags: [...active.tags],
		cuisine: active.cuisine,
		changed: false
	};
}

export type RecipeBadgeTransitionInput = {
	page: string;
	state: RecipeFilterState;
	kind: 'tag' | 'cuisine';
	value: string;
	fromDetail?: boolean;
	recipeHidden?: boolean;
	fallbackView?: RecipeView;
};

export type RecipeBadgeTransitionResult = {
	view: RecipeView;
	crossedViews: boolean;
	state: Required<Omit<RecipeFilterState, 'cookStatus'>> & Pick<RecipeFilterState, 'cookStatus'>;
};

export function applyRecipeBadgeFilter(
	input: RecipeBadgeTransitionInput
): RecipeBadgeTransitionResult {
	const crossedViews = !isRecipeBrowseView(input.page);
	const view = resolveRecipeBrowseView(input.page, input.fallbackView ?? 'discover');
	const showHiddenRecipes =
		input.state.showHiddenRecipes || Boolean(input.fromDetail && input.recipeHidden);
	const tags =
		input.kind === 'tag'
			? toggleRecipeTagFilter(input.state.tags, input.value, true)
			: [...input.state.tags];
	const cuisine =
		input.kind === 'cuisine'
			? toggleRecipeCuisineFilter(input.state.cuisine, input.value, true)
			: input.state.cuisine;
	const nextFilter = crossedViews ? DEFAULT_RECIPE_FILTER : input.state.filter;
	const nextPantryOnly = crossedViews ? false : Boolean(input.state.pantryOnly);
	const nextPantryActive = nextPantryOnly || nextFilter === PANTRY_RECIPE_FILTER;
	return {
		view,
		crossedViews,
		state: {
			filter: nextFilter,
			query: crossedViews ? '' : input.state.query,
			showHiddenRecipes,
			tags,
			cuisine,
			hideConflictingRecipes: crossedViews ? false : Boolean(input.state.hideConflictingRecipes),
			ratingFilter: crossedViews ? 'any' : (input.state.ratingFilter ?? 'any'),
			maxTime: crossedViews ? null : (input.state.maxTime ?? null),
			pantryOnly: nextPantryOnly,
			pantryReadiness: nextPantryActive ? (input.state.pantryReadiness ?? 'any') : 'any',
			presets: crossedViews ? [] : [...(input.state.presets ?? [])],
			...(input.state.cookStatus !== undefined
				? { cookStatus: crossedViews ? 'all' : input.state.cookStatus }
				: {})
		}
	};
}

export function toggleSavedRecipe(
	recipes: Recipe[],
	recipeId: string
): { recipes: Recipe[]; saved: boolean } | null {
	const index = recipes.findIndex((item) => item.id === recipeId);
	if (index === -1) return null;
	const current = recipes[index]!;
	const saved = !current.saved;
	const { sampleSaved: _sampleSaved, ...rest } = current;
	const updated: Recipe = { ...rest, saved };
	if (saved) {
		return {
			recipes: [updated, ...recipes.slice(0, index), ...recipes.slice(index + 1)],
			saved: true
		};
	}
	return {
		recipes: recipes.map((item, i) => (i === index ? updated : item)),
		saved: false
	};
}

export function unsaveRecipes(
	recipes: Recipe[],
	recipeIds: Iterable<string>
): { recipes: Recipe[]; updatedCount: number } {
	const targetIds = new Set(recipeIds);
	if (targetIds.size === 0) return { recipes, updatedCount: 0 };
	let updatedCount = 0;
	const nextRecipes = recipes.map((item) => {
		if (!targetIds.has(item.id) || !item.saved) return item;
		updatedCount += 1;
		const { sampleSaved: _sampleSaved, ...rest } = item;
		return { ...rest, saved: false };
	});
	if (updatedCount === 0) return { recipes, updatedCount: 0 };
	return { recipes: nextRecipes, updatedCount };
}

export function setRecipesHidden(
	recipes: Recipe[],
	recipeIds: Iterable<string>,
	hidden: boolean
): { recipes: Recipe[]; updatedCount: number } {
	const targetIds = new Set(recipeIds);
	if (targetIds.size === 0) return { recipes, updatedCount: 0 };
	let updatedCount = 0;
	const nextRecipes = recipes.map((item) => {
		if (!targetIds.has(item.id) || Boolean(item.hidden) === hidden) return item;
		updatedCount += 1;
		return { ...item, hidden };
	});
	if (updatedCount === 0) return { recipes, updatedCount: 0 };
	return { recipes: nextRecipes, updatedCount };
}

export function toggleRecipeTagFilter(tags: string[], rawTag: string, toggle = true): string[] {
	const label = normalizeRecipeFacetLabel(rawTag);
	if (!label) return [...tags];
	const key = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
	const exists = tags.some(
		(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) === key
	);
	if (exists) {
		return toggle
			? tags.filter(
					(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) !== key
				)
			: [...tags];
	}
	return [...tags, label];
}

export function toggleRecipeCuisineFilter(
	currentCuisine: string,
	rawCuisine: string,
	toggle = true
): string {
	const label = normalizeRecipeFacetLabel(rawCuisine);
	if (!label) return '';
	if (normalizeRecipeFacetKey(currentCuisine) === label.toLowerCase()) {
		return toggle ? '' : normalizeRecipeFacetLabel(currentCuisine);
	}
	return label;
}

export function isPinnedRecipeTag(
	pinnedTags: readonly string[] | undefined,
	rawTag: string
): boolean {
	if (!pinnedTags?.length) return false;
	const targetKey = normalizeRecipeTagMatchKey(rawTag) || normalizeRecipeFacetKey(rawTag);
	if (!targetKey) return false;
	return pinnedTags.some(
		(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) === targetKey
	);
}

export function togglePinnedRecipeTag(
	pinnedTags: readonly string[] | undefined,
	rawTag: string,
	existingTags?: Iterable<string>
): { pinnedTags: string[] | undefined; pinned: boolean; limitReached: boolean } {
	const current = normalizePinnedTags(pinnedTags ? [...pinnedTags] : [], existingTags) ?? [];
	const trimmed = normalizeRecipeTagLabel(rawTag).slice(0, MAX_PINNED_TAG_LENGTH);
	if (!trimmed) {
		return {
			pinnedTags: current.length > 0 ? current : undefined,
			pinned: false,
			limitReached: false
		};
	}
	const resolvedCandidate = existingTags
		? resolveCanonicalRecipeTag(trimmed, existingTags)
		: trimmed;
	const label =
		resolvedCandidate.length >= 1 && resolvedCandidate.length <= MAX_PINNED_TAG_LENGTH
			? resolvedCandidate
			: trimmed;
	const targetKey = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
	const exists = current.some(
		(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) === targetKey
	);
	if (exists) {
		const next = current.filter(
			(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeRecipeFacetKey(entry)) !== targetKey
		);
		return {
			pinnedTags: next.length > 0 ? next : undefined,
			pinned: false,
			limitReached: false
		};
	}
	if (current.length >= MAX_PINNED_TAGS) {
		return {
			pinnedTags: current.length > 0 ? current : undefined,
			pinned: false,
			limitReached: true
		};
	}
	return {
		pinnedTags: [...current, label],
		pinned: true,
		limitReached: false
	};
}

export type PinnedTagPill = {
	key: string;
	label: string;
	count: number;
	active: boolean;
};

export function buildPinnedTagPills(
	recipes: readonly Recipe[],
	pinnedTags: readonly string[] | undefined,
	activeTags: readonly string[] = []
): PinnedTagPill[] {
	const normalized = normalizePinnedTags(pinnedTags ? [...pinnedTags] : []);
	if (!normalized?.length) return [];
	const counts = new Map<string, number>();
	for (const recipe of recipes) {
		const seen = new Set<string>();
		for (const rawTag of recipe.tags ?? []) {
			const key = normalizeRecipeTagMatchKey(rawTag) || normalizeRecipeFacetKey(rawTag);
			if (!key || seen.has(key)) continue;
			seen.add(key);
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	return normalized.map((label) => {
		const matchKey = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
		return {
			key: matchKey,
			label,
			count: counts.get(matchKey) ?? 0,
			active: isRecipeTagActive([...activeTags], label)
		};
	});
}

export type SavedFilterPill = {
	id: string;
	name: string;
	count: number;
	active: boolean;
};

export function savedFilterToRecipeFilterState(
	saved: SavedRecipeFilter,
	options?: { showHiddenRecipes?: boolean }
): RecipeFilterState {
	return {
		filter: DEFAULT_RECIPE_FILTER,
		query: saved.query ?? '',
		showHiddenRecipes: Boolean(options?.showHiddenRecipes),
		tags: saved.tags ? [...saved.tags] : [],
		cuisine: saved.cuisine ?? '',
		hideConflictingRecipes: Boolean(saved.hideConflictingRecipes),
		ratingFilter: saved.ratingFilter ?? 'any',
		maxTime: saved.maxTime ?? null,
		pantryOnly: Boolean(saved.pantryOnly),
		presets: saved.presets ? [...saved.presets] : [],
		cookStatus: saved.cookStatus ?? 'all'
	};
}

export function createSavedRecipeFilterFromState(
	name: string,
	state: RecipeFilterState,
	id: string
): SavedRecipeFilter | null {
	const legacyQuickCap = state.filter === QUICK_AND_EASY_FILTER ? QUICK_AND_EASY_MAX_TIME : null;
	const effectiveMaxTime =
		state.maxTime != null && legacyQuickCap != null
			? (Math.min(state.maxTime, legacyQuickCap) as CookingTimeOption)
			: (state.maxTime ?? legacyQuickCap);
	const presets = new Set<RecipePresetFilter>(state.presets ?? []);
	if (isRecipePresetFilter(state.filter)) {
		presets.add(state.filter);
	}
	const pantryOnly = Boolean(state.pantryOnly) || state.filter === PANTRY_RECIPE_FILTER;
	return normalizeSavedRecipeFilter({
		id,
		name,
		query: state.query,
		tags: state.tags,
		cuisine: state.cuisine,
		ratingFilter: state.ratingFilter ?? 'any',
		maxTime: effectiveMaxTime,
		pantryOnly,
		presets: Array.from(presets),
		cookStatus: state.cookStatus ?? 'all',
		hideConflictingRecipes: Boolean(state.hideConflictingRecipes)
	});
}

export function doesRecipeFilterStateMatchSavedFilter(
	state: RecipeFilterState,
	saved: SavedRecipeFilter
): boolean {
	const current = createSavedRecipeFilterFromState(saved.name, state, saved.id);
	const normalizedSaved = normalizeSavedRecipeFilter(saved);
	if (!current || !normalizedSaved) return false;
	if ((current.query ?? '') !== (normalizedSaved.query ?? '')) return false;
	if (
		normalizeRecipeFacetKey(current.cuisine ?? '') !==
		normalizeRecipeFacetKey(normalizedSaved.cuisine ?? '')
	) {
		return false;
	}
	if ((current.ratingFilter ?? 'any') !== (normalizedSaved.ratingFilter ?? 'any')) return false;
	if ((current.maxTime ?? null) !== (normalizedSaved.maxTime ?? null)) return false;
	if (Boolean(current.pantryOnly) !== Boolean(normalizedSaved.pantryOnly)) return false;
	if ((current.cookStatus ?? 'all') !== (normalizedSaved.cookStatus ?? 'all')) return false;
	if (Boolean(current.hideConflictingRecipes) !== Boolean(normalizedSaved.hideConflictingRecipes)) {
		return false;
	}
	const currentPresets = current.presets ?? [];
	const savedPresets = normalizedSaved.presets ?? [];
	if (currentPresets.length !== savedPresets.length) return false;
	for (let i = 0; i < currentPresets.length; i += 1) {
		if (currentPresets[i] !== savedPresets[i]) return false;
	}
	const currentTagKeys = (current.tags ?? [])
		.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag))
		.sort();
	const savedTagKeys = (normalizedSaved.tags ?? [])
		.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag))
		.sort();
	if (currentTagKeys.length !== savedTagKeys.length) return false;
	for (let i = 0; i < currentTagKeys.length; i += 1) {
		if (currentTagKeys[i] !== savedTagKeys[i]) return false;
	}
	return true;
}

export function countActiveFilterCriteria(state: RecipeFilterState): number {
	let count = 0;
	if (state.query.trim()) count += 1;
	const legacyQuickCap = state.filter === QUICK_AND_EASY_FILTER ? QUICK_AND_EASY_MAX_TIME : null;
	if (state.maxTime != null || legacyQuickCap != null) count += 1;
	if (state.ratingFilter && state.ratingFilter !== 'any') count += 1;
	if (Boolean(state.pantryOnly) || state.filter === PANTRY_RECIPE_FILTER) count += 1;
	const presets = new Set<RecipePresetFilter>(state.presets ?? []);
	if (isRecipePresetFilter(state.filter)) presets.add(state.filter);
	count += presets.size;
	if (state.cookStatus === 'cooked' || state.cookStatus === 'never-cooked') count += 1;
	if (normalizeRecipeFacetKey(state.cuisine ?? '')) count += 1;
	const tagKeys = new Set(
		(state.tags ?? [])
			.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag))
			.filter(Boolean)
	);
	count += tagKeys.size;
	if (state.hideConflictingRecipes) count += 1;
	return count;
}

export function buildSavedFilterCounts(
	recipes: Recipe[],
	savedFilters: readonly SavedRecipeFilter[] | undefined,
	options?: {
		hasConflict?: (recipe: Recipe) => boolean;
		matchPantry?: (recipes: Recipe[]) => Recipe[];
		preferences?: Preferences;
		cookHistory?: RecipeCookHistoryIndex;
		showHiddenRecipes?: boolean;
	}
): Map<string, number> {
	const counts = new Map<string, number>();
	if (!savedFilters?.length) return counts;
	for (const preset of savedFilters) {
		const matched = filterRecipes(
			recipes,
			'saved',
			savedFilterToRecipeFilterState(preset, {
				showHiddenRecipes: options?.showHiddenRecipes
			}),
			options
		);
		counts.set(preset.id, matched.length);
	}
	return counts;
}

export function buildSavedFilterPickerOptions(
	savedFilters: readonly SavedRecipeFilter[] | undefined,
	counts: ReadonlyMap<string, number>,
	activeSavedFilterId: string | null = null
): PickerOption[] {
	if (!savedFilters?.length) return [];
	return savedFilters.map((preset) => {
		const count = counts.get(preset.id) ?? 0;
		const summaryParts: string[] = [`${count} ${count === 1 ? 'recipe' : 'recipes'}`];
		if (preset.maxTime != null) summaryParts.push(formatRecipeMaxTimeLabel(preset.maxTime));
		if (preset.ratingFilter && preset.ratingFilter !== 'any') {
			summaryParts.push(formatRecipeRatingFilterLabel(preset.ratingFilter));
		}
		if (preset.tags?.length) summaryParts.push(preset.tags.join(', '));
		if (preset.cuisine) summaryParts.push(preset.cuisine);
		if (preset.presets?.length) summaryParts.push(preset.presets.join(', '));
		if (preset.pantryOnly) summaryParts.push(PANTRY_RECIPE_FILTER);
		if (preset.cookStatus === 'cooked') summaryParts.push('Cooked');
		else if (preset.cookStatus === 'never-cooked') summaryParts.push('Never cooked');
		if (preset.query) summaryParts.push(`"${preset.query}"`);
		return {
			id: preset.id,
			label: preset.name,
			detail: summaryParts.join(' · '),
			searchText: [
				preset.name,
				preset.query ?? '',
				preset.cuisine ?? '',
				...(preset.tags ?? []),
				...(preset.presets ?? [])
			]
				.filter(Boolean)
				.join(' '),
			selected: preset.id === activeSavedFilterId,
			removable: true,
			removeLabel: `Delete cookbook ${preset.name}`
		};
	});
}

export function buildSavedFilterPills(
	savedFilters: readonly SavedRecipeFilter[] | undefined,
	counts: ReadonlyMap<string, number>,
	activeSavedFilterId: string | null = null
): SavedFilterPill[] {
	if (!savedFilters?.length) return [];
	return savedFilters.map((preset) => ({
		id: preset.id,
		name: preset.name,
		count: counts.get(preset.id) ?? 0,
		active: preset.id === activeSavedFilterId
	}));
}

export type BatchTagSelectionState = 'all' | 'some' | 'none';

export type BatchTagSummaryOption = {
	key: string;
	label: string;
	count: number;
	total: number;
	initialState: BatchTagSelectionState;
};

export function summarizeBatchRecipeTagSelection(
	recipes: readonly Recipe[],
	selectedIds: ReadonlySet<string>,
	availableTags: readonly string[] = []
): BatchTagSummaryOption[] {
	const selectedRecipes = recipes.filter((recipe) => selectedIds.has(recipe.id));
	const total = selectedRecipes.length;
	const byKey = new Map<string, { label: string; count: number }>();
	for (const rawTag of availableTags) {
		const label = normalizeRecipeTagLabel(rawTag);
		if (!label || label.length > MAX_RECIPE_TAG_LENGTH) continue;
		const key = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
		if (!byKey.has(key)) byKey.set(key, { label, count: 0 });
	}
	for (const recipe of selectedRecipes) {
		const seen = new Set<string>();
		for (const rawTag of recipe.tags ?? []) {
			const label = normalizeRecipeTagLabel(rawTag);
			if (!label || label.length > MAX_RECIPE_TAG_LENGTH) continue;
			const key = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			const existing = byKey.get(key);
			if (existing) existing.count += 1;
			else byKey.set(key, { label, count: 1 });
		}
	}
	return Array.from(byKey.entries())
		.map(([key, entry]) => {
			const initialState: BatchTagSelectionState =
				total > 0 && entry.count === total ? 'all' : entry.count > 0 ? 'some' : 'none';
			return {
				key,
				label: entry.label,
				count: entry.count,
				total,
				initialState
			};
		})
		.sort((a, b) => {
			const rank = (s: BatchTagSelectionState) => (s === 'all' ? 0 : s === 'some' ? 1 : 2);
			return (
				rank(a.initialState) - rank(b.initialState) ||
				a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
			);
		});
}

export function reconcileBatchTagDraft(
	summary: readonly BatchTagSummaryOption[],
	draftStates: Readonly<Record<string, BatchTagSelectionState>>,
	customAddedTags: readonly string[]
): { draftStates: Record<string, BatchTagSelectionState>; customAddedTags: string[] } {
	const summaryByKey = new Map(summary.map((row) => [row.key, row]));
	const nextDraftStates: Record<string, BatchTagSelectionState> = {};
	for (const [key, desired] of Object.entries(draftStates)) {
		const row = summaryByKey.get(key);
		if (!row || desired === row.initialState) continue;
		nextDraftStates[key] = desired;
	}
	const seenCustomKeys = new Set<string>();
	const nextCustomAddedTags: string[] = [];
	for (const rawTag of customAddedTags) {
		const label = normalizeRecipeTagLabel(rawTag);
		if (!label || label.length > MAX_RECIPE_TAG_LENGTH) continue;
		const key = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
		if (seenCustomKeys.has(key) || !(key in nextDraftStates)) continue;
		seenCustomKeys.add(key);
		nextCustomAddedTags.push(label);
	}
	return {
		draftStates: nextDraftStates,
		customAddedTags: nextCustomAddedTags
	};
}

export function applySingleRecipeTags(
	recipes: readonly Recipe[],
	recipeId: string,
	nextTags: readonly string[],
	existingTags?: Iterable<string>,
	maxTags = MAX_RECIPE_UI_TAGS
): { recipes: Recipe[]; tags: string[]; changed: boolean } {
	const current = recipes.find((item) => item.id === recipeId);
	if (!current) return { recipes: [...recipes], tags: [], changed: false };
	const canonical = canonicalizeRecipeTagList(
		nextTags
			.map((tag) => normalizeRecipeTagLabel(tag))
			.filter((tag) => tag.length >= 1 && tag.length <= MAX_RECIPE_TAG_LENGTH),
		existingTags,
		maxTags
	);
	if (
		current.tags.length === canonical.length &&
		current.tags.every((val, idx) => val === canonical[idx])
	) {
		return { recipes: [...recipes], tags: [...current.tags], changed: false };
	}
	return {
		recipes: recipes.map((item) => (item.id === recipeId ? { ...item, tags: canonical } : item)),
		tags: canonical,
		changed: true
	};
}

function matchesRecipeRatingFilter(rating: number, ratingFilter: RecipeRatingFilter): boolean {
	if (ratingFilter === 'any') return true;
	if (ratingFilter === 'unrated') return rating === 0;
	if (ratingFilter === '3+') return rating >= 3;
	if (ratingFilter === '4+') return rating >= 4;
	return rating === 5;
}

function normalizeActiveFacetFilters(
	facets: Partial<Pick<RecipeFilterState, 'tags' | 'cuisine'>>
): { activeCuisineKey: string; activeTagKeys: string[] } {
	const activeCuisineKey = normalizeRecipeFacetKey(facets.cuisine ?? '');
	const activeTagKeys = (facets.tags ?? [])
		.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag))
		.filter(Boolean);
	return { activeCuisineKey, activeTagKeys };
}

function matchesRecipeFacets(
	recipe: Recipe,
	activeCuisineKey: string,
	activeTagKeys: string[]
): boolean {
	if (activeCuisineKey && normalizeRecipeFacetKey(recipe.cuisine) !== activeCuisineKey) {
		return false;
	}
	if (activeTagKeys.length > 0) {
		const recipeTagKeys = new Set(
			recipe.tags.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeFacetKey(tag))
		);
		if (!activeTagKeys.every((key) => recipeTagKeys.has(key))) return false;
	}
	return true;
}

export function filterRecipesByFacets(
	recipes: Recipe[],
	facets: Partial<Pick<RecipeFilterState, 'tags' | 'cuisine'>>
): Recipe[] {
	const { activeCuisineKey, activeTagKeys } = normalizeActiveFacetFilters(facets);
	if (!activeCuisineKey && activeTagKeys.length === 0) return recipes;
	return recipes.filter((recipe) => matchesRecipeFacets(recipe, activeCuisineKey, activeTagKeys));
}

export function filterRecipes(
	recipes: Recipe[],
	view: RecipeView,
	state: Pick<RecipeFilterState, 'filter' | 'query' | 'showHiddenRecipes'> &
		Partial<
			Pick<
				RecipeFilterState,
				| 'tags'
				| 'cuisine'
				| 'hideConflictingRecipes'
				| 'ratingFilter'
				| 'maxTime'
				| 'pantryOnly'
				| 'pantryReadiness'
				| 'presets'
				| 'cookStatus'
			>
		>,
	options?: {
		hasConflict?: (recipe: Recipe) => boolean;
		matchPantry?: (recipes: Recipe[]) => Recipe[];
		preferences?: Preferences;
		cookHistory?: RecipeCookHistoryIndex;
	}
): Recipe[] {
	const search = state.query.trim().toLowerCase();
	const { activeCuisineKey, activeTagKeys } = normalizeActiveFacetFilters(state);
	const ratingFilter = state.ratingFilter ?? 'any';
	const legacyQuickCap = state.filter === QUICK_AND_EASY_FILTER ? QUICK_AND_EASY_MAX_TIME : null;
	const effectiveMaxTime =
		state.maxTime != null && legacyQuickCap != null
			? Math.min(state.maxTime, legacyQuickCap)
			: (state.maxTime ?? legacyQuickCap);
	const activePresets = new Set<RecipePresetFilter>(state.presets ?? []);
	if (isRecipePresetFilter(state.filter)) {
		activePresets.add(state.filter);
	}
	const pantryActive = Boolean(state.pantryOnly) || state.filter === PANTRY_RECIPE_FILTER;

	const matched = visibleRecipesForView(recipes, view, state.showHiddenRecipes).filter((recipe) => {
		if (search && !matchesRecipeSearch(recipe, search)) {
			return false;
		}
		if (!matchesRecipeFacets(recipe, activeCuisineKey, activeTagKeys)) {
			return false;
		}
		if (effectiveMaxTime != null && recipeHandsOnTime(recipe) > effectiveMaxTime) {
			return false;
		}
		if (
			ratingFilter !== 'any' &&
			!matchesRecipeRatingFilter(effectiveRecipeRating(recipe, options?.preferences), ratingFilter)
		) {
			return false;
		}
		if (
			activePresets.has('Plant-powered') &&
			!recipe.tags.some((tag) => /vegetarian|vegan|plant/i.test(tag))
		) {
			return false;
		}
		if (activePresets.has('Comfort food') && !recipe.tags.some((tag) => /comfort/i.test(tag))) {
			return false;
		}
		if (
			activePresets.has('High protein') &&
			(recipe.nutritionStale || recipe.nutrition.protein < 25)
		) {
			return false;
		}
		if (state.cookStatus === 'cooked') {
			if ((options?.cookHistory?.get(recipe.id)?.cookCount ?? 0) <= 0) return false;
		} else if (state.cookStatus === 'never-cooked') {
			if ((options?.cookHistory?.get(recipe.id)?.cookCount ?? 0) > 0) return false;
		}
		if (state.hideConflictingRecipes && options?.hasConflict?.(recipe)) {
			return false;
		}
		return true;
	});

	if (pantryActive && options?.matchPantry) {
		const pantryIds = new Set(options.matchPantry(matched).map((item) => item.id));
		return matched.filter((item) => pantryIds.has(item.id));
	}
	return matched;
}

export function effectiveRecipeRating(recipe: Recipe, preferences?: Preferences): number {
	const value = preferences?.ratings?.[recipe.id] ?? recipe.rating;
	return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 5
		? value
		: 0;
}

function compareRecipeTitles(a: Recipe, b: Recipe): number {
	return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
}

export function sortRecipes(
	recipes: Recipe[],
	sort: RecipeSortMode,
	options?: {
		preferences?: Preferences;
		rank?: (items: Recipe[]) => Recipe[];
		cookHistory?: RecipeCookHistoryIndex;
	}
): Recipe[] {
	if (sort === 'recommended' && options?.rank) {
		return options.rank(recipes);
	}
	const preferences = options?.preferences;
	const cookHistory = options?.cookHistory;
	const checkConflicts = Boolean(preferences && hasActiveDietaryRestrictions(preferences));
	if ((sort === 'recent' || sort === 'recommended') && !checkConflicts) {
		return [...recipes];
	}
	const indexed = recipes.map((recipe, index) => {
		const summary = cookHistory?.get(recipe.id);
		return {
			recipe,
			index,
			handsOn: sort === 'time' ? recipeHandsOnTime(recipe) : 0,
			cookCount: summary?.cookCount ?? 0,
			lastCookedTime: summary ? summary.lastCookedTime : null,
			conflict:
				checkConflicts && preferences && evaluateRecipeConflicts(recipe, preferences).hasConflict
					? 1
					: 0
		};
	});
	if (sort === 'recent' || sort === 'recommended') {
		return indexed
			.sort((a, b) => a.conflict - b.conflict || a.index - b.index)
			.map(({ recipe }) => recipe);
	}
	if (sort === 'title') {
		return indexed
			.sort(
				(a, b) =>
					a.conflict - b.conflict || compareRecipeTitles(a.recipe, b.recipe) || a.index - b.index
			)
			.map(({ recipe }) => recipe);
	}
	if (sort === 'time') {
		return indexed
			.sort(
				(a, b) =>
					a.conflict - b.conflict ||
					a.handsOn - b.handsOn ||
					a.recipe.time - b.recipe.time ||
					compareRecipeTitles(a.recipe, b.recipe) ||
					a.index - b.index
			)
			.map(({ recipe }) => recipe);
	}
	if (sort === 'recently-cooked') {
		return indexed
			.sort((a, b) => {
				if (a.conflict !== b.conflict) return a.conflict - b.conflict;
				const aCooked = a.lastCookedTime !== null ? 0 : 1;
				const bCooked = b.lastCookedTime !== null ? 0 : 1;
				if (aCooked !== bCooked) return aCooked - bCooked;
				if (a.lastCookedTime !== null && b.lastCookedTime !== null) {
					const diff = b.lastCookedTime - a.lastCookedTime;
					if (diff !== 0) return diff;
				}
				return compareRecipeTitles(a.recipe, b.recipe) || a.index - b.index;
			})
			.map(({ recipe }) => recipe);
	}
	if (sort === 'longest-since-cooked') {
		return indexed
			.sort((a, b) => {
				if (a.conflict !== b.conflict) return a.conflict - b.conflict;
				const aNever = a.lastCookedTime === null ? 0 : 1;
				const bNever = b.lastCookedTime === null ? 0 : 1;
				if (aNever !== bNever) return aNever - bNever;
				if (a.lastCookedTime !== null && b.lastCookedTime !== null) {
					const diff = a.lastCookedTime - b.lastCookedTime;
					if (diff !== 0) return diff;
				}
				return compareRecipeTitles(a.recipe, b.recipe) || a.index - b.index;
			})
			.map(({ recipe }) => recipe);
	}
	if (sort === 'most-cooked') {
		return indexed
			.sort(
				(a, b) =>
					a.conflict - b.conflict ||
					b.cookCount - a.cookCount ||
					compareRecipeTitles(a.recipe, b.recipe) ||
					a.index - b.index
			)
			.map(({ recipe }) => recipe);
	}
	return indexed
		.sort(
			(a, b) =>
				a.conflict - b.conflict ||
				effectiveRecipeRating(b.recipe, preferences) -
					effectiveRecipeRating(a.recipe, preferences) ||
				compareRecipeTitles(a.recipe, b.recipe) ||
				a.index - b.index
		)
		.map(({ recipe }) => recipe);
}

export function pickRandomRecipe(
	recipes: readonly Recipe[],
	options?: {
		excludeId?: string | null;
		random?: () => number;
	}
): Recipe | null {
	if (recipes.length === 0) return null;
	const excludeId = options?.excludeId ?? null;
	const filtered = excludeId ? recipes.filter((recipe) => recipe.id !== excludeId) : recipes;
	const pool = filtered.length > 0 ? filtered : recipes;
	const raw = (options?.random ?? Math.random)();
	const normalized = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1 - Number.EPSILON) : 0;
	const index = Math.floor(normalized * pool.length);
	return pool[Math.min(index, pool.length - 1)] ?? null;
}

export function filterTabScrollTarget(metrics: {
	clientWidth: number;
	scrollWidth: number;
	pillLeft: number;
	pillWidth: number;
}): number {
	const maxScroll = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
	if (maxScroll <= 0) return 0;
	const centered = metrics.pillLeft - (metrics.clientWidth - metrics.pillWidth) / 2;
	return Math.min(maxScroll, Math.max(0, centered));
}

export function filterTabsOverflow(metrics: {
	scrollLeft: number;
	clientWidth: number;
	scrollWidth: number;
}): FilterTabsOverflowState {
	const maxScroll = metrics.scrollWidth - metrics.clientWidth;
	if (maxScroll <= 1) return { left: false, right: false };
	return {
		left: metrics.scrollLeft > 1,
		right: metrics.scrollLeft + metrics.clientWidth < metrics.scrollWidth - 1
	};
}

export function measureFilterTabsOverflow(
	container: Pick<HTMLElement, 'scrollLeft' | 'clientWidth' | 'scrollWidth'> | null | undefined
): FilterTabsOverflowState {
	if (!container) return { left: false, right: false };
	return filterTabsOverflow({
		scrollLeft: container.scrollLeft,
		clientWidth: container.clientWidth,
		scrollWidth: container.scrollWidth
	});
}

export function scrollActiveFilterTab(
	container: FilterTabsScrollContainer | null | undefined,
	options: {
		datasetKey: string;
		targetKey: string;
		reducedMotion?: boolean;
	}
): boolean {
	if (!container) return false;
	const buttons = Array.from(container.querySelectorAll('button'));
	const pill = buttons.find((button) => button.dataset[options.datasetKey] === options.targetKey);
	if (!pill) return false;
	const containerRect = container.getBoundingClientRect();
	const pillRect = pill.getBoundingClientRect();
	const pillLeft = pillRect.left - containerRect.left + container.scrollLeft;
	const left = filterTabScrollTarget({
		clientWidth: container.clientWidth,
		scrollWidth: container.scrollWidth,
		pillLeft,
		pillWidth: pillRect.width
	});
	if (Math.abs(container.scrollLeft - left) <= 1) return false;
	const reducedMotion = options.reducedMotion ?? prefersReducedMotion();
	container.scrollTo({
		left,
		behavior: reducedMotion ? 'instant' : 'smooth'
	});
	return true;
}

export function observeFilterTabsOverflow(
	container: Element | null | undefined,
	onSync: () => void,
	options: {
		isCurrent?: () => boolean;
		env?: FilterTabsObserverEnvironment;
	} = {}
): () => void {
	onSync();
	if (!container) return () => {};
	let disposed = false;
	const syncIfCurrent = () => {
		if (disposed) return;
		if (options.isCurrent && !options.isCurrent()) return;
		onSync();
	};
	const ResizeObserverCtor =
		options.env && 'ResizeObserver' in options.env
			? options.env.ResizeObserver
			: typeof ResizeObserver !== 'undefined'
				? ResizeObserver
				: undefined;
	const observer =
		typeof ResizeObserverCtor === 'function' ? new ResizeObserverCtor(() => syncIfCurrent()) : null;
	observer?.observe(container);
	const win =
		options.env && 'window' in options.env
			? options.env.window
			: typeof window !== 'undefined'
				? window
				: undefined;
	const handleResize = () => syncIfCurrent();
	win?.addEventListener('resize', handleResize);
	const doc =
		options.env && 'document' in options.env
			? options.env.document
			: typeof document !== 'undefined'
				? document
				: undefined;
	void doc?.fonts?.ready?.then(() => {
		syncIfCurrent();
	});
	return () => {
		disposed = true;
		observer?.disconnect();
		win?.removeEventListener('resize', handleResize);
	};
}

export type RecipeFieldConflict = {
	field: string;
	label: string;
	draft: unknown;
	household: unknown;
};

export type RecipeMergePreference = 'draft' | 'household';

export type RecipeMergeOptions = {
	prefer?: RecipeMergePreference;
	resave?: boolean;
};

export type RecipeEditorSaveResult =
	| { status: 'saved' }
	| { status: 'conflict'; conflicts: RecipeFieldConflict[] }
	| { status: 'unsaved' | 'deleted'; conflicts?: RecipeFieldConflict[] }
	| { status: 'error'; error: string };

export type MergedRecipeResult =
	| {
			status: 'merged';
			recipe: Recipe;
			conflicts: [];
			nutritionNeedsRefresh: boolean;
	  }
	| {
			status: 'conflict';
			recipe: Recipe;
			conflicts: RecipeFieldConflict[];
			nutritionNeedsRefresh: boolean;
	  }
	| {
			status: 'unsaved' | 'deleted';
			recipe: Recipe;
			conflicts: RecipeFieldConflict[];
			nutritionNeedsRefresh: boolean;
	  };

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function cloneRecipe(recipe: Recipe): Recipe {
	const cloned: Recipe = {
		...recipe,
		tags: [...recipe.tags],
		ingredients: recipe.ingredients.map((item) => ({ ...item })),
		steps: [...recipe.steps],
		...(recipe.stepSections ? { stepSections: [...recipe.stepSections] } : {}),
		nutrition: { ...recipe.nutrition },
		...(recipe.importNotes ? { importNotes: [...recipe.importNotes] } : {})
	};
	if (cloned.stepSections === undefined) delete cloned.stepSections;
	return cloned;
}

function normalizeRecipeSource(value: string | undefined): string | undefined {
	const trimmed = typeof value === 'string' ? value.trim() : '';
	return trimmed ? trimmed : undefined;
}

function normalizeRecipeSourceName(value: string | undefined): string | undefined {
	const trimmed = typeof value === 'string' ? value.trim().slice(0, 200) : '';
	return trimmed ? trimmed : undefined;
}

function normalizeEditorComparable(recipe: Recipe) {
	const { steps, stepSections } = normalizeDraftStepsAndSections(recipe.steps, recipe.stepSections);
	return {
		title: recipe.title.trim(),
		description: recipe.description.trim().slice(0, 10000),
		image: recipe.image.trim(),
		source: normalizeRecipeSource(recipe.source),
		sourceName: normalizeRecipeSourceName(recipe.sourceName),
		prepTime: normalizeOptionalMinutes(recipe.prepTime),
		cookTime: normalizeOptionalMinutes(recipe.cookTime),
		time: recipe.time,
		servings: recipe.servings,
		difficulty: recipe.difficulty.trim().slice(0, 80),
		cuisine: recipe.cuisine.trim().slice(0, 100),
		tags: [
			...new Set(
				recipe.tags
					.join(', ')
					.split(',')
					.map((tag) => tag.trim())
					.filter(Boolean)
			)
		],
		ingredients: normalizeDraftIngredients(recipe.ingredients),
		steps,
		stepSections,
		nutrition: { ...recipe.nutrition }
	};
}

const nutritionConflictLabels: [keyof Recipe['nutrition'], string][] = [
	['calories', 'Calories'],
	['fat', 'Fat'],
	['saturatedFat', 'Saturated fat'],
	['sodium', 'Sodium'],
	['carbs', 'Carbohydrates'],
	['fiber', 'Fiber'],
	['sugar', 'Sugar'],
	['protein', 'Protein']
];

export function createBlankRecipe(id: string = crypto.randomUUID()): Recipe {
	return {
		id,
		title: '',
		description: '',
		image: '',
		time: 30,
		servings: 2,
		difficulty: '',
		cuisine: '',
		tags: [],
		ingredients: [{ name: '', quantity: 1, unit: 'piece' }],
		steps: [''],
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
	};
}

export function formatDuplicateRecipeTitle(title: string): string {
	const base = title.trim() || 'Recipe';
	const maxBaseLength = MAX_RECIPE_TITLE_LENGTH - COPY_RECIPE_SUFFIX.length;
	const clampedBase =
		base.length > maxBaseLength ? base.slice(0, maxBaseLength).trimEnd() || 'Recipe' : base;
	return `${clampedBase}${COPY_RECIPE_SUFFIX}`;
}

export function isRepresentableIngredientQuantity(quantity: unknown): quantity is number {
	return (
		typeof quantity === 'number' &&
		Number.isFinite(quantity) &&
		quantity >= MIN_INGREDIENT_QUANTITY &&
		quantity <= MAX_INGREDIENT_QUANTITY
	);
}

export function validateDuplicateRecipeScaling(recipe: Recipe, servings?: number): string {
	const targetServings = isValidServings(servings)
		? servings
		: resolveServingsFallback(servings, recipe.servings);
	if (targetServings === recipe.servings) return '';
	const servingsLabel = `${targetServings.toLocaleString('en-US')} ${targetServings === 1 ? 'serving' : 'servings'}`;
	for (let index = 0; index < recipe.ingredients.length; index++) {
		const item = recipe.ingredients[index];
		if (
			typeof item.quantity !== 'number' ||
			!Number.isFinite(item.quantity) ||
			item.quantity <= 0
		) {
			continue;
		}
		const scaled = scaleIngredientQuantity(item.quantity, recipe.servings, targetServings);
		const label = item.name.trim() || `ingredient ${index + 1}`;
		const unit = item.unit.trim();
		const unitLabel = unit ? ` ${unit}` : '';
		if (!Number.isFinite(scaled) || scaled > MAX_INGREDIENT_QUANTITY) {
			const formattedQty = Number.isFinite(scaled)
				? scaled.toLocaleString('en-US', { maximumFractionDigits: 2 })
				: 'an out-of-range value';
			return `Scaling "${label}" to ${servingsLabel} produces ${formattedQty}${unitLabel}, above the 1,000,000 editor limit. Convert to a larger unit in the editor or lower servings.`;
		}
		if (scaled < MIN_INGREDIENT_QUANTITY) {
			const formattedQty = formatRecipeQuantity(scaled);
			return `Scaling "${label}" to ${servingsLabel} produces ${formattedQty}${unitLabel}, below the 0.000001 editor minimum. Convert to a smaller unit in the editor or increase servings.`;
		}
	}
	return '';
}

export function createDuplicateRecipeDraft(
	recipe: Recipe,
	options?: { id?: string; servings?: number }
): Recipe {
	const id = options?.id ?? crypto.randomUUID();
	const targetServings = isValidServings(options?.servings)
		? options.servings
		: resolveServingsFallback(options?.servings, recipe.servings);
	const shouldScale = targetServings !== recipe.servings;
	const truncatedIngredients = recipe.ingredients.length > MAX_DRAFT_INGREDIENTS;
	let hasUnrepresentableQuantity = false;
	const mappedIngredients = recipe.ingredients.slice(0, MAX_DRAFT_INGREDIENTS).map((item) => {
		const rawQuantity = shouldScale
			? scaleIngredientQuantity(item.quantity, recipe.servings, targetServings)
			: item.quantity;
		const quantity =
			typeof rawQuantity === 'number' && Number.isFinite(rawQuantity) && rawQuantity >= 0
				? rawQuantity
				: 0;
		if (!isRepresentableIngredientQuantity(quantity)) {
			hasUnrepresentableQuantity = true;
		}
		const note = item.note?.trim().slice(0, MAX_INGREDIENT_NOTE_LENGTH);
		const section = item.section?.trim().slice(0, MAX_RECIPE_SECTION_LENGTH);
		return {
			name: item.name.trim().slice(0, 100),
			quantity,
			unit: item.unit.trim().slice(0, 40),
			...(note ? { note } : {}),
			...(section ? { section } : {})
		};
	});
	const ingredients = mappedIngredients.length
		? mappedIngredients
		: [{ name: '', quantity: 1, unit: 'piece' }];
	const nutritionStale =
		truncatedIngredients || hasUnrepresentableQuantity || !mappedIngredients.length
			? true
			: recipe.nutritionStale;
	const clampedSteps: string[] = [];
	const clampedStepSections: string[] = [];
	for (let i = 0; i < recipe.steps.length && clampedSteps.length < MAX_DRAFT_STEPS; i++) {
		const step = recipe.steps[i].trim().slice(0, 10_000);
		if (!step) continue;
		clampedSteps.push(step);
		clampedStepSections.push(
			(recipe.stepSections?.[i] ?? '').trim().slice(0, MAX_RECIPE_SECTION_LENGTH)
		);
	}
	const steps = clampedSteps.length ? clampedSteps : [''];
	const stepSections =
		clampedSteps.length && clampedStepSections.some(Boolean) ? clampedStepSections : undefined;
	const tags = [
		...new Set(recipe.tags.map((tag) => tag.trim().slice(0, 100)).filter(Boolean))
	].slice(0, 30);
	const trimmedImage = recipe.image.trim();
	const image =
		COVER_PATH.test(trimmedImage) ||
		isHttpsUrl(trimmedImage, {
			maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
			requirePublicHost: false
		})
			? trimmedImage
			: '';
	const trimmedSource = recipe.source?.trim();
	const source = isHttpsUrl(trimmedSource, {
		maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
		requirePublicHost: false
	})
		? trimmedSource
		: undefined;
	const trimmedSourceName = recipe.sourceName?.trim().slice(0, 200);
	const sourceName = trimmedSourceName || undefined;
	const importNotes = recipe.importNotes
		?.map((note) => note.trim().slice(0, 300))
		.filter(Boolean)
		.slice(0, 30);
	const subTimes = clampSubTimesWithinMax(recipe.prepTime, recipe.cookTime, MAX_COOKING_TIME);
	const minTotalTime = Math.max(1, (subTimes.prepTime ?? 0) + (subTimes.cookTime ?? 0));
	const baseTime =
		typeof recipe.time === 'number' && Number.isFinite(recipe.time) && recipe.time >= 1
			? Math.min(MAX_COOKING_TIME, Math.round(recipe.time))
			: 30;
	const time = Math.min(MAX_COOKING_TIME, Math.max(baseTime, minTotalTime));
	return {
		id,
		title: formatDuplicateRecipeTitle(recipe.title),
		description: recipe.description.trim().slice(0, 10_000),
		image,
		...(subTimes.prepTime !== undefined ? { prepTime: subTimes.prepTime } : {}),
		...(subTimes.cookTime !== undefined ? { cookTime: subTimes.cookTime } : {}),
		time,
		servings: targetServings,
		difficulty: recipe.difficulty.trim().slice(0, 80),
		cuisine: recipe.cuisine.trim().slice(0, 100),
		tags,
		ingredients,
		steps,
		...(stepSections ? { stepSections } : {}),
		nutrition: { ...recipe.nutrition },
		...(source ? { source } : {}),
		...(sourceName ? { sourceName } : {}),
		...(importNotes?.length ? { importNotes } : {}),
		...(nutritionStale !== undefined ? { nutritionStale } : {}),
		provenance: 'manual',
		saved: false
	};
}

export function finalizeManualRecipe(draft: Recipe, baseline?: RecipeDraftBaseline | null): Recipe {
	const check = validateRecipeDraftFields(draft, {
		checkImage: true,
		coverPathPattern: COVER_PATH
	});
	if (check.hasErrors) {
		const ingredientError = check.ingredients
			.map((row) => row.quantity || row.name || row.unit || row.note || row.section)
			.find(Boolean);
		throw new Error(ingredientError || check.summary);
	}
	const {
		rating: _rating,
		hidden: _hidden,
		sampleSaved: _sampleSaved,
		prepTime: rawPrep,
		cookTime: rawCook,
		stepSections: _ignoredStepSections,
		source: rawSource,
		sourceName: rawSourceName,
		...clean
	} = draft;
	const prepTime = normalizeOptionalMinutes(rawPrep);
	const cookTime = normalizeOptionalMinutes(rawCook);
	const source = normalizeRecipeSource(rawSource);
	const sourceName = normalizeRecipeSourceName(rawSourceName);
	const ingredients = normalizeDraftIngredients(draft.ingredients);
	const { steps, stepSections } = normalizeDraftStepsAndSections(draft.steps, draft.stepSections);
	return {
		...clean,
		...(prepTime !== undefined ? { prepTime } : {}),
		...(cookTime !== undefined ? { cookTime } : {}),
		...(source !== undefined ? { source } : {}),
		...(sourceName !== undefined ? { sourceName } : {}),
		title: draft.title.trim(),
		description: draft.description.trim().slice(0, 10_000),
		image: draft.image.trim(),
		cuisine: draft.cuisine.trim().slice(0, 100),
		difficulty: draft.difficulty.trim().slice(0, 80),
		ingredients,
		steps,
		...(stepSections ? { stepSections } : {}),
		saved: true,
		provenance: 'manual',
		nutritionStale:
			hasZeroNutrition(draft.nutrition) ||
			isDraftNutritionStale({ ...draft, ingredients }, baseline)
	};
}

function safeDecodeUrlPart(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

export function recipeSourceSearchText(source: string | undefined): string {
	const trimmed = typeof source === 'string' ? source.trim() : '';
	if (!trimmed) return '';
	const url = parseHttpsUrl(trimmed, { requirePublicHost: false });
	if (!url) return '';
	const raw = [url.hostname, safeDecodeUrlPart(url.pathname)].filter(Boolean).join(' ');
	const tokenized = raw.replace(/[./?&=_-]+/g, ' ');
	return `${raw} ${tokenized}`.trim();
}

function normalizeRecipeSearchText(value: string): string {
	return value
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase();
}

const recipeSearchTextCache = new WeakMap<Recipe, string>();

function buildRecipeSearchText(recipe: Recipe): string {
	return normalizeRecipeSearchText(
		[
			recipe.title,
			recipe.cuisine,
			recipe.tags.join(' '),
			recipe.sourceName ?? '',
			recipeSourceSearchText(recipe.source)
		]
			.filter(Boolean)
			.join(' ')
	);
}

export function matchesRecipeSearch(recipe: Recipe, query: string): boolean {
	const needle = normalizeRecipeSearchText(query.trim());
	if (!needle) return true;
	let haystack = recipeSearchTextCache.get(recipe);
	if (haystack === undefined) {
		haystack = buildRecipeSearchText(recipe);
		recipeSearchTextCache.set(recipe, haystack);
	}
	return haystack.includes(needle);
}

export function formatRecipeShareText(recipe: Recipe, servings?: number): string {
	const title = recipe.title.trim() || 'Recipe';
	const targetServings = isValidServings(servings)
		? servings
		: resolveServingsFallback(servings, recipe.servings);
	const sections: string[] = [title];
	const description = recipe.description.trim();
	if (description) sections.push(description);

	const hasSubTimes =
		(typeof recipe.prepTime === 'number' && Number.isFinite(recipe.prepTime)) ||
		(typeof recipe.cookTime === 'number' && Number.isFinite(recipe.cookTime));
	const timeParts = hasSubTimes
		? recipeDetailTimeBadges({
				prepTime: recipe.prepTime,
				cookTime: recipe.cookTime,
				time: Number.isFinite(recipe.time) && recipe.time > 0 ? Math.round(recipe.time) : 0
			})
		: Number.isFinite(recipe.time) && recipe.time > 0
			? [`${Math.round(recipe.time)} min`]
			: [];
	const metaParts = [
		...timeParts,
		`${targetServings} ${targetServings === 1 ? 'serving' : 'servings'}`,
		recipe.cuisine.trim(),
		recipe.difficulty.trim()
	].filter(Boolean);
	const tags = recipe.tags.map((tag) => tag.trim()).filter(Boolean);
	const metaLines = [metaParts.join(' · '), tags.length ? `Tags: ${tags.join(', ')}` : ''].filter(
		Boolean
	);
	if (metaLines.length) sections.push(metaLines.join('\n'));

	const nonEmptyIngredients = recipe.ingredients.filter((item) => item.name.trim().length > 0);
	const ingredientLines: string[] = [];
	for (const group of groupRecipeIngredients(nonEmptyIngredients)) {
		if (group.heading) ingredientLines.push(`${group.heading}:`);
		for (const item of group.items) {
			const name = item.name.trim();
			const quantity = formatScaledIngredientQuantity(
				item.quantity,
				recipe.servings,
				targetServings
			);
			const unit = item.unit.trim();
			const note = item.note?.trim();
			const baseLine = [quantity, unit, name].filter(Boolean).join(' ');
			ingredientLines.push(`- ${note ? `${baseLine}, ${note}` : baseLine}`);
		}
	}
	if (ingredientLines.length) {
		sections.push(`Ingredients\n${ingredientLines.join('\n')}`);
	}

	const { steps: nonEmptySteps, stepSections: alignedStepSections } =
		normalizeDraftStepsAndSections(recipe.steps, recipe.stepSections);
	const stepLines: string[] = [];
	for (const group of groupRecipeSteps(nonEmptySteps, alignedStepSections)) {
		if (group.heading) stepLines.push(`${group.heading}:`);
		for (const entry of group.steps) {
			stepLines.push(`${entry.index + 1}. ${entry.text}`);
		}
	}
	if (stepLines.length) {
		sections.push(`Steps\n${stepLines.join('\n')}`);
	}

	const noteLines = (recipe.importNotes ?? [])
		.map((note) => note.replace(/\s+/g, ' ').trim())
		.filter(Boolean);
	if (noteLines.length) {
		sections.push(`Notes\n${noteLines.map((note) => `- ${note}`).join('\n')}`);
	}

	if (
		!recipe.nutritionStale &&
		isValidNutrition(recipe.nutrition) &&
		!hasZeroNutrition(recipe.nutrition)
	) {
		const n = recipe.nutrition;
		const formatMacro = (value: number) => String(Math.round(value * 100) / 100);
		sections.push(
			[
				'Nutrition (per serving)',
				`- Calories: ${formatMacro(n.calories)} kcal`,
				`- Fat: ${formatMacro(n.fat)} g`,
				`- Saturated fat: ${formatMacro(n.saturatedFat)} g`,
				`- Sodium: ${formatMacro(n.sodium)} mg`,
				`- Carbs: ${formatMacro(n.carbs)} g`,
				`- Fiber: ${formatMacro(n.fiber)} g`,
				`- Sugar: ${formatMacro(n.sugar)} g`,
				`- Protein: ${formatMacro(n.protein)} g`
			].join('\n')
		);
	}

	const trimmedSourceName = recipe.sourceName?.trim().slice(0, 200) || '';
	const trimmedSource = recipe.source?.trim();
	const safeSource = isHttpsUrl(trimmedSource, {
		maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
		requirePublicHost: false
	})
		? trimmedSource
		: '';
	if (trimmedSourceName && safeSource) {
		sections.push(`Source: ${trimmedSourceName} (${safeSource})`);
	} else if (trimmedSourceName) {
		sections.push(`Source: ${trimmedSourceName}`);
	} else if (safeSource) {
		sections.push(`Source: ${safeSource}`);
	}

	return sections.join('\n\n');
}

export function recipeShareFilename(title: string): string {
	const words = title
		.trim()
		.slice(0, 120)
		.toLowerCase()
		.match(/[a-z0-9]+/g);
	let slug = '';
	for (const word of words ?? []) {
		const next = slug ? `${slug}-${word}` : word;
		if (next.length > 80) {
			if (!slug) slug = word.slice(0, 80);
			break;
		}
		slug = next;
	}
	return `flavorithm-${slug || 'recipe'}.txt`;
}

export type SharePlainTextOutcome = 'shared' | 'aborted' | 'copied' | 'downloaded';

export type SharePlainTextPayload = {
	title?: string;
	text?: string;
};

export type SharePlainTextNavigator = {
	share?: (data: SharePlainTextPayload) => Promise<void>;
	canShare?: (data?: SharePlainTextPayload) => boolean;
	clipboard?: {
		writeText?: (data: string) => Promise<void>;
	};
};

export async function sharePlainText(
	payload: { title: string; text: string; filename: string },
	deps: {
		navigator?: SharePlainTextNavigator;
		download: (content: string, filename: string, type: string) => void;
	}
): Promise<SharePlainTextOutcome> {
	const nav =
		deps.navigator ??
		(typeof navigator !== 'undefined' ? (navigator as SharePlainTextNavigator) : undefined);
	const shareData: SharePlainTextPayload = { title: payload.title, text: payload.text };
	if (
		typeof nav?.share === 'function' &&
		(typeof nav.canShare !== 'function' || nav.canShare(shareData))
	) {
		try {
			await nav.share(shareData);
			return 'shared';
		} catch (error) {
			if ((error as { name?: string })?.name === 'AbortError') return 'aborted';
		}
	}
	if (typeof nav?.clipboard?.writeText === 'function') {
		try {
			await nav.clipboard.writeText(payload.text);
			return 'copied';
		} catch {
			/* Fall back to file download when clipboard access is unavailable. */
		}
	}
	deps.download(payload.text, payload.filename, 'text/plain');
	return 'downloaded';
}

/** Apply a batch atomically, preserving existing recipes when it cannot fit. */
export function insertRecipes(existing: Recipe[], incoming: Recipe[]): Recipe[] {
	const additions = new Map(incoming.map((recipe) => [recipe.id, recipe]));
	const recipes = [
		...additions.values(),
		...existing.filter((recipe) => !additions.has(recipe.id))
	];
	if (recipes.length > MAX_RECIPES) {
		throw new Error(
			`Your kitchen can hold up to ${MAX_RECIPES} recipes. There isn’t enough room to save this.`
		);
	}
	return recipes;
}

/**
 * Three-way merge an open RecipeEditor draft against its immutable opening baseline and the
 * current live recipe in kitchen.recipes, keeping live household values for untouched fields.
 */
export function mergeEditedRecipe(
	base: Recipe,
	draft: Recipe,
	live: Recipe | undefined,
	options?: RecipeMergeOptions | RecipeMergePreference
): MergedRecipeResult {
	const resolved: RecipeMergeOptions =
		typeof options === 'string' ? { prefer: options } : (options ?? {});
	const draftSource = normalizeRecipeSource(draft.source);
	const draftSourceName = normalizeRecipeSourceName(draft.sourceName);
	const draftPrepTime = normalizeOptionalMinutes(draft.prepTime);
	const draftCookTime = normalizeOptionalMinutes(draft.cookTime);

	if (!live) {
		const quantitiesChanged = hasIngredientsOrServingsChanged(draft, base);
		const nutritionChanged = !equal(base.nutrition, draft.nutrition);
		const zeroNutrition = hasZeroNutrition(draft.nutrition);
		const provenance =
			base.provenance === 'manual' || draft.provenance === 'manual'
				? 'manual'
				: (draft.provenance ?? base.provenance);
		const nutritionStale = resolveRecipeNutritionStale({
			nutrition: draft.nutrition,
			provenance,
			previousStale: base.nutritionStale,
			quantitiesChanged,
			nutritionChanged
		});
		const nutritionNeedsRefresh = Boolean(nutritionStale) && !zeroNutrition;
		const {
			prepTime: _basePrepTime,
			cookTime: _baseCookTime,
			stepSections: _baseStepSections,
			source: _baseSource,
			sourceName: _baseSourceName,
			...restBase
		} = base;
		const {
			prepTime: _draftPrepTime,
			cookTime: _draftCookTime,
			stepSections: rawDraftStepSections,
			source: _draftSource,
			sourceName: _draftSourceName,
			...restDraft
		} = draft;
		const deletedDurations = reconcileMergedRecipeDurations(
			{
				time: draft.time,
				...(draftPrepTime !== undefined ? { prepTime: draftPrepTime } : {}),
				...(draftCookTime !== undefined ? { cookTime: draftCookTime } : {})
			},
			{
				base,
				primary: { prepTime: draftPrepTime, cookTime: draftCookTime },
				prefer: 'primary'
			}
		);
		const cleanedDeletedSections = rawDraftStepSections
			?.slice(0, draft.steps.length)
			.map((entry) => (typeof entry === 'string' ? entry.trim() : ''));
		const hasDeletedSections = Boolean(cleanedDeletedSections?.some((entry) => entry.length > 0));
		const candidate = cloneRecipe({
			...restBase,
			...restDraft,
			time: deletedDurations.time,
			...(deletedDurations.prepTime !== undefined ? { prepTime: deletedDurations.prepTime } : {}),
			...(deletedDurations.cookTime !== undefined ? { cookTime: deletedDurations.cookTime } : {}),
			...(hasDeletedSections ? { stepSections: cleanedDeletedSections } : {}),
			...(draftSource !== undefined ? { source: draftSource } : {}),
			...(draftSourceName !== undefined ? { sourceName: draftSourceName } : {}),
			saved: true,
			...(provenance !== undefined ? { provenance } : {}),
			...(nutritionStale !== undefined ? { nutritionStale } : {})
		});
		delete candidate.sampleSaved;
		if (deletedDurations.prepTime === undefined) delete candidate.prepTime;
		if (deletedDurations.cookTime === undefined) delete candidate.cookTime;
		if (!hasDeletedSections) delete candidate.stepSections;
		if (draftSource === undefined) delete candidate.source;
		if (draftSourceName === undefined) delete candidate.sourceName;
		if (provenance === undefined) delete candidate.provenance;
		if (nutritionStale === undefined) delete candidate.nutritionStale;
		if (!resolved.resave) {
			return {
				status: 'deleted',
				recipe: candidate,
				conflicts: [],
				nutritionNeedsRefresh
			};
		}
		return {
			status: 'merged',
			recipe: candidate,
			conflicts: [],
			nutritionNeedsRefresh
		};
	}

	const normalizedBase = normalizeEditorComparable(base);
	const conflicts: RecipeFieldConflict[] = [];

	function mergeField<T>(
		field: string,
		label: string,
		oldVal: T,
		normalizedOldVal: T,
		draftVal: T,
		liveVal: T,
		cloneVal: (val: T) => T
	): T {
		if (equal(draftVal, liveVal)) return cloneVal(liveVal);
		if (equal(draftVal, oldVal) || equal(draftVal, normalizedOldVal)) return cloneVal(liveVal);
		if (equal(liveVal, oldVal)) return cloneVal(draftVal);
		conflicts.push({
			field,
			label,
			draft: cloneVal(draftVal),
			household: cloneVal(liveVal)
		});
		return cloneVal(resolved.prefer === 'household' ? liveVal : draftVal);
	}

	const title = mergeField(
		'title',
		'Title',
		base.title,
		normalizedBase.title,
		draft.title,
		live.title,
		(v) => v
	);
	const description = mergeField(
		'description',
		'Description',
		base.description,
		normalizedBase.description,
		draft.description,
		live.description,
		(v) => v
	);
	const image = mergeField(
		'image',
		'Cover photo',
		base.image,
		normalizedBase.image,
		draft.image,
		live.image,
		(v) => v
	);
	const source = mergeField(
		'source',
		'Source link',
		base.source,
		normalizedBase.source,
		draftSource,
		live.source,
		(v) => v
	);
	const sourceName = mergeField(
		'sourceName',
		'Source',
		base.sourceName,
		normalizedBase.sourceName,
		draftSourceName,
		live.sourceName,
		(v) => v
	);
	const prepTime = mergeField(
		'prepTime',
		'Prep time',
		base.prepTime,
		normalizedBase.prepTime,
		draftPrepTime,
		live.prepTime,
		(v) => v
	);
	const cookTime = mergeField(
		'cookTime',
		'Cook time',
		base.cookTime,
		normalizedBase.cookTime,
		draftCookTime,
		live.cookTime,
		(v) => v
	);
	const rawTime = mergeField(
		'time',
		'Total time',
		base.time,
		normalizedBase.time,
		draft.time,
		live.time,
		(v) => v
	);
	const reconciledDurations = reconcileMergedRecipeDurations(
		{
			time: rawTime,
			...(prepTime !== undefined ? { prepTime } : {}),
			...(cookTime !== undefined ? { cookTime } : {})
		},
		{
			base,
			primary: { prepTime: draftPrepTime, cookTime: draftCookTime },
			secondary: live,
			prefer: resolved.prefer === 'household' ? 'secondary' : 'primary'
		}
	);
	const time = reconciledDurations.time;
	const servings = mergeField(
		'servings',
		'Servings',
		base.servings,
		normalizedBase.servings,
		draft.servings,
		live.servings,
		(v) => v
	);
	const difficulty = mergeField(
		'difficulty',
		'Difficulty',
		base.difficulty,
		normalizedBase.difficulty,
		draft.difficulty,
		live.difficulty,
		(v) => v
	);
	const cuisine = mergeField(
		'cuisine',
		'Cuisine',
		base.cuisine,
		normalizedBase.cuisine,
		draft.cuisine,
		live.cuisine,
		(v) => v
	);
	const tags = mergeField(
		'tags',
		'Tags',
		base.tags,
		normalizedBase.tags,
		draft.tags,
		live.tags,
		(v) => [...v]
	);
	const ingredients = mergeField(
		'ingredients',
		'Ingredients',
		base.ingredients,
		normalizedBase.ingredients,
		draft.ingredients,
		live.ingredients,
		(v) => v.map((item) => ({ ...item }))
	);
	const steps = mergeField(
		'steps',
		'Steps',
		base.steps,
		normalizedBase.steps,
		draft.steps,
		live.steps,
		(v) => [...v]
	);
	const stepSectionsResult = reconcileMergedStepSections({
		baseSteps: base.steps,
		normalizedBaseSteps: normalizedBase.steps,
		baseSections: base.stepSections,
		normalizedBaseSections: normalizedBase.stepSections,
		primarySteps: draft.steps,
		primarySections: draft.stepSections,
		secondarySteps: live.steps,
		secondarySections: live.stepSections,
		mergedSteps: steps,
		prefer: resolved.prefer === 'household' ? 'secondary' : 'primary'
	});
	if (stepSectionsResult.conflict) {
		conflicts.push({
			field: 'stepSections',
			label: 'Step sections',
			draft: stepSectionsResult.conflict.primary
				? [...stepSectionsResult.conflict.primary]
				: undefined,
			household: stepSectionsResult.conflict.secondary
				? [...stepSectionsResult.conflict.secondary]
				: undefined
		});
	}

	const nutrition = { ...live.nutrition };
	for (const [key, label] of nutritionConflictLabels) {
		nutrition[key] = mergeField(
			`nutrition.${key}`,
			label,
			base.nutrition[key],
			normalizedBase.nutrition[key],
			draft.nutrition[key],
			live.nutrition[key],
			(v) => v
		);
	}

	const changedFromLive = hasIngredientsOrServingsChanged({ servings, ingredients }, live);
	const changedFromBaseWithoutNewNutrition =
		hasIngredientsOrServingsChanged({ servings, ingredients }, base) &&
		equal(nutrition, base.nutrition);
	const quantitiesChanged = changedFromLive || changedFromBaseWithoutNewNutrition;
	const draftContributedNutrition = !equal(live.nutrition, nutrition);
	const liveContributedNutrition = !equal(draft.nutrition, nutrition);
	const mergedMatchesDraftQuantities = !hasIngredientsOrServingsChanged(
		{ servings, ingredients },
		draft
	);
	const mergedMatchesLiveQuantities = !hasIngredientsOrServingsChanged(
		{ servings, ingredients },
		live
	);
	const quantitiesMismatchNutritionSource =
		(draftContributedNutrition && !mergedMatchesDraftQuantities) ||
		(liveContributedNutrition && !mergedMatchesLiveQuantities);
	const zeroNutrition = hasZeroNutrition(nutrition);
	const provenance =
		live.provenance === 'manual' || base.provenance === 'manual' || draft.provenance === 'manual'
			? 'manual'
			: (live.provenance ?? draft.provenance ?? base.provenance);
	const nutritionStale = resolveRecipeNutritionStale({
		nutrition,
		provenance,
		previousStale: live.nutritionStale,
		quantitiesChanged,
		nutritionChanged: draftContributedNutrition,
		quantitiesMismatchNutritionSource
	});
	const nutritionNeedsRefresh = Boolean(nutritionStale) && !zeroNutrition;

	const merged: Recipe = cloneRecipe({
		...live,
		id: live.id,
		title,
		description,
		image,
		time,
		servings,
		difficulty,
		cuisine,
		tags,
		ingredients,
		steps,
		nutrition,
		saved: true
	});
	delete merged.sampleSaved;
	if (reconciledDurations.prepTime !== undefined) merged.prepTime = reconciledDurations.prepTime;
	else delete merged.prepTime;
	if (reconciledDurations.cookTime !== undefined) merged.cookTime = reconciledDurations.cookTime;
	else delete merged.cookTime;
	if (stepSectionsResult.stepSections !== undefined)
		merged.stepSections = [...stepSectionsResult.stepSections];
	else delete merged.stepSections;
	if (source !== undefined) merged.source = source;
	else delete merged.source;
	if (sourceName !== undefined) merged.sourceName = sourceName;
	else delete merged.sourceName;
	if (provenance !== undefined) merged.provenance = provenance;
	else delete merged.provenance;
	if (nutritionStale !== undefined) merged.nutritionStale = nutritionStale;
	else delete merged.nutritionStale;

	if (base.saved && !live.saved && !resolved.resave) {
		return {
			status: 'unsaved',
			recipe: merged,
			conflicts,
			nutritionNeedsRefresh
		};
	}

	if (conflicts.length && !resolved.prefer) {
		return {
			status: 'conflict',
			recipe: merged,
			conflicts,
			nutritionNeedsRefresh
		};
	}

	return {
		status: 'merged',
		recipe: merged,
		conflicts: [],
		nutritionNeedsRefresh
	};
}

export function applyEditedRecipe(
	recipes: Recipe[],
	base: Recipe,
	draft: Recipe,
	options?: RecipeMergeOptions | RecipeMergePreference
): MergedRecipeResult & { recipes: Recipe[] } {
	const live = recipes.find((item) => item.id === draft.id);
	const result = mergeEditedRecipe(base, draft, live, options);
	if (result.status !== 'merged') {
		return { ...result, recipes };
	}
	const nextRecipes = !live
		? insertRecipes(recipes, [result.recipe])
		: !live.saved && result.recipe.saved
			? [result.recipe, ...recipes.filter((item) => item.id !== result.recipe.id)]
			: recipes.map((item) => (item.id === result.recipe.id ? result.recipe : item));
	return { ...result, recipes: nextRecipes };
}

export function rateRecipeById(
	recipes: Recipe[],
	preferences: Preferences,
	recipeId: string,
	rating: number | undefined
): { recipes: Recipe[]; preferences: Preferences } | null {
	const current = recipes.find((item) => item.id === recipeId);
	if (!current) return null;
	const nextRecipe = { ...current };
	const nextRatings = applyRecipeRating(nextRecipe, preferences.ratings, rating);
	const nextPreferences: Preferences = { ...preferences };
	if (nextRatings === undefined) delete nextPreferences.ratings;
	else nextPreferences.ratings = nextRatings;
	return {
		recipes: recipes.map((item) => (item.id === recipeId ? nextRecipe : item)),
		preferences: nextPreferences
	};
}

export type AppliedNutritionRefresh = {
	recipes: Recipe[];
	applied: boolean;
	nutritionStale: boolean;
	reason?: 'quantities-changed' | 'nutrition-changed';
};

/**
 * Apply a completed per-serving nutrition refresh by recipe ID.
 *
 * Compares `servings`, `ingredients`, `nutrition`, and `nutritionStale` on the live recipe
 * against the `requested` snapshot captured when the AI request started:
 * - If `nutrition` values changed (or only the `nutritionStale` flag changed), keeps the
 *   household's newer `nutrition` and `nutritionStale` untouched (`applied: false`,
 *   `reason: 'nutrition-changed'`).
 * - Otherwise, if `servings` or `ingredients` changed while the request was in flight, discards
 *   the stale AI estimate, keeps `latest.nutrition` untouched, and sets `nutritionStale: true`
 *   (`applied: false`, `reason: 'quantities-changed'`).
 * - Otherwise, writes the refreshed `nutrition` and sets `nutritionStale: false` (`applied: true`).
 */
export function applyNutritionRefresh(
	recipes: Recipe[],
	recipeId: string,
	requested: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition' | 'nutritionStale'>,
	nutrition: Recipe['nutrition']
): AppliedNutritionRefresh | null {
	const latest = recipes.find((item) => item.id === recipeId);
	if (!latest) return null;
	const quantitiesChanged =
		latest.servings !== requested.servings || !equal(latest.ingredients, requested.ingredients);
	const nutritionValuesChanged = !equal(latest.nutrition, requested.nutrition);
	const staleFlagChanged = Boolean(latest.nutritionStale) !== Boolean(requested.nutritionStale);
	if (nutritionValuesChanged || (!quantitiesChanged && staleFlagChanged)) {
		return {
			recipes,
			applied: false,
			nutritionStale: Boolean(latest.nutritionStale),
			reason: 'nutrition-changed'
		};
	}
	if (quantitiesChanged) {
		const nextRecipes =
			latest.nutritionStale === true
				? recipes
				: recipes.map((item) =>
						item.id === recipeId
							? {
									...item,
									nutrition: { ...item.nutrition },
									nutritionStale: true
								}
							: item
					);
		return {
			recipes: nextRecipes,
			applied: false,
			nutritionStale: true,
			reason: 'quantities-changed'
		};
	}
	return {
		recipes: recipes.map((item) =>
			item.id === recipeId
				? {
						...item,
						nutrition: { ...nutrition },
						nutritionStale: false
					}
				: item
		),
		applied: true,
		nutritionStale: false
	};
}

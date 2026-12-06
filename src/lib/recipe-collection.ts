import { COVER_PATH } from '#lib/cover-upload.ts';
import { formatRecipeQuantity } from '#lib/domain.ts';
import { validateRecipeDraftFields } from '#lib/form-validation.ts';
import { prefersReducedMotion } from '#lib/motion.ts';
import {
	formatScaledIngredientQuantity,
	isValidServings,
	resolveServingsFallback,
	scaleIngredientQuantity
} from '#lib/recipe-detail.ts';
import {
	isDraftNutritionStale,
	MAX_COOKING_TIME,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	MAX_INGREDIENT_QUANTITY,
	MIN_INGREDIENT_QUANTITY,
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import type { PickerOption } from '#lib/search-picker.ts';
import type { Preferences, Recipe } from '#lib/types.ts';

export const MAX_RECIPES = 250;
export const DEFAULT_RECIPE_FILTER = 'For you';
export const PANTRY_RECIPE_FILTER = 'From my pantry';
export const COPY_RECIPE_SUFFIX = ' (Copy)';
const MAX_RECIPE_TITLE_LENGTH = 200;

export type RecipeView = 'discover' | 'saved';

export type RecipeSortMode = 'recommended' | 'title' | 'time' | 'rating' | 'recent';

export const RECIPE_SORT_OPTIONS: ReadonlyArray<{ id: RecipeSortMode; label: string }> = [
	{ id: 'recommended', label: 'Recommended' },
	{ id: 'title', label: 'Title (A-Z)' },
	{ id: 'time', label: 'Cooking time' },
	{ id: 'rating', label: 'Highest rated' },
	{ id: 'recent', label: 'Recently added' }
];

export type RecipeViewSortState = Record<RecipeView, RecipeSortMode>;

export const DEFAULT_VIEW_SORT: Readonly<RecipeViewSortState> = {
	discover: 'recommended',
	saved: 'title'
};

export function createRecipeSortState(): RecipeViewSortState {
	return { ...DEFAULT_VIEW_SORT };
}

export type RecipeFilterState = {
	filter: string;
	query: string;
	showHiddenRecipes: boolean;
	tags: string[];
	cuisine: string;
	hideConflictingRecipes?: boolean;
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
		Partial<Pick<RecipeFilterState, 'tags' | 'cuisine' | 'hideConflictingRecipes'>>
): boolean {
	return (
		state.filter !== DEFAULT_RECIPE_FILTER ||
		state.query.length > 0 ||
		state.showHiddenRecipes ||
		Boolean(state.hideConflictingRecipes) ||
		(state.tags?.some((tag) => normalizeRecipeFacetKey(tag).length > 0) ?? false) ||
		normalizeRecipeFacetKey(state.cuisine ?? '').length > 0
	);
}

export function resetRecipeFilterState(): RecipeFilterState {
	return {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false,
		tags: [],
		cuisine: ''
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
	const byKey = new Map<string, RecipeFacetOption>();
	for (const recipe of recipes) {
		const seenInRecipe = new Set<string>();
		for (const rawTag of recipe.tags ?? []) {
			const label = normalizeRecipeFacetLabel(rawTag);
			if (!label) continue;
			const key = label.toLowerCase();
			if (seenInRecipe.has(key)) continue;
			seenInRecipe.add(key);
			const existing = byKey.get(key);
			if (existing) existing.count += 1;
			else byKey.set(key, { key, label, count: 1 });
		}
	}
	for (const rawActive of activeTags) {
		const activeLabel = normalizeRecipeFacetLabel(rawActive);
		const activeKey = activeLabel.toLowerCase();
		if (activeLabel && !byKey.has(activeKey)) {
			byKey.set(activeKey, { key: activeKey, label: activeLabel, count: 0 });
		}
	}
	return Array.from(byKey.values()).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
	);
}

export function buildRecipeFacetPickerOptions(
	recipes: Recipe[],
	active: { tags?: string[]; cuisine?: string } = {}
): PickerOption[] {
	const activeTagKeys = new Set((active.tags ?? []).map(normalizeRecipeFacetKey).filter(Boolean));
	const activeCuisineKey = normalizeRecipeFacetKey(active.cuisine ?? '');
	const cuisines = listRecipeCuisines(recipes, active.cuisine ?? '');
	const tags = listRecipeTags(recipes, active.tags ?? []);
	const hasActive = activeTagKeys.size > 0 || Boolean(activeCuisineKey);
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
		options.push({
			id: `tag:${tag.key}`,
			label: tag.label,
			detail: `Tag · ${tag.count} ${tag.count === 1 ? 'recipe' : 'recipes'}`,
			searchText: `tag ${tag.label}`,
			selected: activeTagKeys.has(tag.key)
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
	const targetKey = normalizeRecipeFacetKey(rawTag);
	if (!targetKey) return [...tags];
	return tags.filter((entry) => normalizeRecipeFacetKey(entry) !== targetKey);
}

export function isRecipeTagActive(tags: string[], rawTag: string): boolean {
	const targetKey = normalizeRecipeFacetKey(rawTag);
	return Boolean(targetKey && tags.some((entry) => normalizeRecipeFacetKey(entry) === targetKey));
}

export function isRecipeCuisineActive(activeCuisine: string, rawCuisine: string): boolean {
	const targetKey = normalizeRecipeFacetKey(rawCuisine);
	return Boolean(targetKey && normalizeRecipeFacetKey(activeCuisine) === targetKey);
}

export function resolveRecipeFacetPickerDisplay(active: { tags?: string[]; cuisine?: string }): {
	count: number;
	value: string;
	fallback: string;
} {
	const activeTags = (active.tags ?? []).filter((tag) => normalizeRecipeFacetKey(tag).length > 0);
	const activeCuisineKey = normalizeRecipeFacetKey(active.cuisine ?? '');
	const count = (activeCuisineKey ? 1 : 0) + activeTags.length;
	const value =
		count === 1
			? activeCuisineKey
				? `cuisine:${activeCuisineKey}`
				: `tag:${normalizeRecipeFacetKey(activeTags[0] ?? '')}`
			: '';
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
	state: Required<RecipeFilterState>;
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
	return {
		view,
		crossedViews,
		state: {
			filter: crossedViews ? DEFAULT_RECIPE_FILTER : input.state.filter,
			query: crossedViews ? '' : input.state.query,
			showHiddenRecipes,
			tags,
			cuisine,
			hideConflictingRecipes: crossedViews ? false : Boolean(input.state.hideConflictingRecipes)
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

export function toggleRecipeTagFilter(tags: string[], rawTag: string, toggle = true): string[] {
	const label = normalizeRecipeFacetLabel(rawTag);
	if (!label) return [...tags];
	const key = label.toLowerCase();
	const exists = tags.some((entry) => normalizeRecipeFacetKey(entry) === key);
	if (exists) {
		return toggle ? tags.filter((entry) => normalizeRecipeFacetKey(entry) !== key) : [...tags];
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

export function filterRecipes(
	recipes: Recipe[],
	view: RecipeView,
	state: Pick<RecipeFilterState, 'filter' | 'query' | 'showHiddenRecipes'> &
		Partial<Pick<RecipeFilterState, 'tags' | 'cuisine' | 'hideConflictingRecipes'>>,
	options?: {
		hasConflict?: (recipe: Recipe) => boolean;
		matchPantry?: (recipes: Recipe[]) => Recipe[];
	}
): Recipe[] {
	const search = state.query.trim().toLowerCase();
	const activeCuisineKey = normalizeRecipeFacetKey(state.cuisine ?? '');
	const activeTagKeys = (state.tags ?? []).map(normalizeRecipeFacetKey).filter(Boolean);

	const matched = visibleRecipesForView(recipes, view, state.showHiddenRecipes).filter((recipe) => {
		if (search && !matchesRecipeSearch(recipe, search)) {
			return false;
		}
		if (activeCuisineKey && normalizeRecipeFacetKey(recipe.cuisine) !== activeCuisineKey) {
			return false;
		}
		if (activeTagKeys.length > 0) {
			const recipeTagKeys = new Set(recipe.tags.map(normalizeRecipeFacetKey));
			if (!activeTagKeys.every((key) => recipeTagKeys.has(key))) return false;
		}
		if (state.filter === 'Quick & easy' && recipe.time > 30) return false;
		if (
			state.filter === 'Plant-powered' &&
			!recipe.tags.some((tag) => /vegetarian|vegan|plant/i.test(tag))
		) {
			return false;
		}
		if (state.filter === 'Comfort food' && !recipe.tags.some((tag) => /comfort/i.test(tag))) {
			return false;
		}
		if (
			state.filter === 'High protein' &&
			(recipe.nutritionStale || recipe.nutrition.protein < 25)
		) {
			return false;
		}
		if (state.hideConflictingRecipes && options?.hasConflict?.(recipe)) {
			return false;
		}
		return true;
	});

	if (state.filter === PANTRY_RECIPE_FILTER && options?.matchPantry) {
		const pantryIds = new Set(options.matchPantry(matched).map((item) => item.id));
		return matched.filter((item) => pantryIds.has(item.id));
	}
	return matched;
}

function effectiveRecipeRating(recipe: Recipe, preferences?: Preferences): number {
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
	}
): Recipe[] {
	if (sort === 'recommended') {
		return options?.rank ? options.rank(recipes) : [...recipes];
	}
	if (sort === 'recent') {
		return [...recipes];
	}
	const indexed = recipes.map((recipe, index) => ({ recipe, index }));
	if (sort === 'title') {
		return indexed
			.sort((a, b) => compareRecipeTitles(a.recipe, b.recipe) || a.index - b.index)
			.map(({ recipe }) => recipe);
	}
	if (sort === 'time') {
		return indexed
			.sort(
				(a, b) =>
					a.recipe.time - b.recipe.time ||
					compareRecipeTitles(a.recipe, b.recipe) ||
					a.index - b.index
			)
			.map(({ recipe }) => recipe);
	}
	return indexed
		.sort(
			(a, b) =>
				effectiveRecipeRating(b.recipe, options?.preferences) -
					effectiveRecipeRating(a.recipe, options?.preferences) ||
				compareRecipeTitles(a.recipe, b.recipe) ||
				a.index - b.index
		)
		.map(({ recipe }) => recipe);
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

export function hasZeroNutrition(nutrition: Recipe['nutrition']): boolean {
	return (
		nutrition.calories === 0 &&
		nutrition.fat === 0 &&
		nutrition.saturatedFat === 0 &&
		nutrition.sodium === 0 &&
		nutrition.carbs === 0 &&
		nutrition.fiber === 0 &&
		nutrition.sugar === 0 &&
		nutrition.protein === 0
	);
}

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

function isPublicHttpsLink(value: string | undefined): value is string {
	if (!value || value.length > 4_000) return false;
	try {
		const parsed = new URL(value);
		return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
	} catch {
		return false;
	}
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
		return {
			name: item.name.trim().slice(0, 100),
			quantity,
			unit: item.unit.trim().slice(0, 40)
		};
	});
	const ingredients = mappedIngredients.length
		? mappedIngredients
		: [{ name: '', quantity: 1, unit: 'piece' }];
	const nutritionStale =
		truncatedIngredients || hasUnrepresentableQuantity || !mappedIngredients.length
			? true
			: recipe.nutritionStale;
	const clampedSteps = recipe.steps
		.map((step) => step.trim().slice(0, 10_000))
		.filter(Boolean)
		.slice(0, MAX_DRAFT_STEPS);
	const steps = clampedSteps.length ? clampedSteps : [''];
	const tags = [
		...new Set(recipe.tags.map((tag) => tag.trim().slice(0, 100)).filter(Boolean))
	].slice(0, 30);
	const trimmedImage = recipe.image.trim();
	const image =
		COVER_PATH.test(trimmedImage) || isPublicHttpsLink(trimmedImage) ? trimmedImage : '';
	const trimmedSource = recipe.source?.trim();
	const source = isPublicHttpsLink(trimmedSource) ? trimmedSource : undefined;
	const trimmedSourceName = recipe.sourceName?.trim().slice(0, 200);
	const sourceName = trimmedSourceName || undefined;
	const importNotes = recipe.importNotes
		?.map((note) => note.trim().slice(0, 300))
		.filter(Boolean)
		.slice(0, 30);
	const time =
		typeof recipe.time === 'number' && Number.isFinite(recipe.time) && recipe.time >= 1
			? Math.min(MAX_COOKING_TIME, Math.round(recipe.time))
			: 30;
	return {
		id,
		title: formatDuplicateRecipeTitle(recipe.title),
		description: recipe.description.trim().slice(0, 10_000),
		image,
		time,
		servings: targetServings,
		difficulty: recipe.difficulty.trim().slice(0, 80),
		cuisine: recipe.cuisine.trim().slice(0, 100),
		tags,
		ingredients,
		steps,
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
			.map((row) => row.quantity || row.name || row.unit)
			.find(Boolean);
		throw new Error(ingredientError || check.summary);
	}
	const {
		rating: _rating,
		hidden: _hidden,
		sampleSaved: _sampleSaved,
		source: rawSource,
		sourceName: rawSourceName,
		...clean
	} = draft;
	const source = typeof rawSource === 'string' ? rawSource.trim() : '';
	const sourceName = typeof rawSourceName === 'string' ? rawSourceName.trim().slice(0, 200) : '';
	const ingredients = draft.ingredients.map((item) => ({
		...item,
		name: item.name.trim(),
		unit: item.unit.trim()
	}));
	const steps = draft.steps.map((step) => step.trim()).filter(Boolean);
	return {
		...clean,
		...(source ? { source } : {}),
		...(sourceName ? { sourceName } : {}),
		title: draft.title.trim(),
		description: draft.description.trim().slice(0, 10_000),
		image: draft.image.trim(),
		cuisine: draft.cuisine.trim().slice(0, 100),
		difficulty: draft.difficulty.trim().slice(0, 80),
		ingredients,
		steps,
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
	try {
		const url = new URL(trimmed);
		if (url.protocol !== 'https:' || url.username || url.password) return '';
		const raw = [url.hostname, safeDecodeUrlPart(url.pathname)].filter(Boolean).join(' ');
		const tokenized = raw.replace(/[./?&=_-]+/g, ' ');
		return `${raw} ${tokenized}`.trim();
	} catch {
		return '';
	}
}

export function matchesRecipeSearch(recipe: Recipe, query: string): boolean {
	const needle = query.trim().toLowerCase();
	if (!needle) return true;
	const haystack = [
		recipe.title,
		recipe.cuisine,
		recipe.tags.join(' '),
		recipe.sourceName ?? '',
		recipeSourceSearchText(recipe.source)
	]
		.filter(Boolean)
		.join(' ')
		.toLowerCase();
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

	const metaParts = [
		Number.isFinite(recipe.time) && recipe.time > 0 ? `${Math.round(recipe.time)} min` : '',
		`${targetServings} ${targetServings === 1 ? 'serving' : 'servings'}`,
		recipe.cuisine.trim(),
		recipe.difficulty.trim()
	].filter(Boolean);
	const tags = recipe.tags.map((tag) => tag.trim()).filter(Boolean);
	const metaLines = [metaParts.join(' · '), tags.length ? `Tags: ${tags.join(', ')}` : ''].filter(
		Boolean
	);
	if (metaLines.length) sections.push(metaLines.join('\n'));

	const ingredientLines = recipe.ingredients
		.map((item) => {
			const name = item.name.trim();
			if (!name) return '';
			const quantity = formatScaledIngredientQuantity(
				item.quantity,
				recipe.servings,
				targetServings
			);
			const unit = item.unit.trim();
			return `- ${[quantity, unit, name].filter(Boolean).join(' ')}`;
		})
		.filter(Boolean);
	if (ingredientLines.length) {
		sections.push(`Ingredients\n${ingredientLines.join('\n')}`);
	}

	const stepLines = recipe.steps
		.map((step) => step.trim())
		.filter(Boolean)
		.map((step, index) => `${index + 1}. ${step}`);
	if (stepLines.length) {
		sections.push(`Steps\n${stepLines.join('\n')}`);
	}

	const trimmedSourceName = recipe.sourceName?.trim().slice(0, 200) || '';
	const trimmedSource = recipe.source?.trim();
	const safeSource = isPublicHttpsLink(trimmedSource) ? trimmedSource : '';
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

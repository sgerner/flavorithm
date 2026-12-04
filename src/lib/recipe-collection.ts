import { prefersReducedMotion } from '#lib/motion.ts';
import type { PickerOption } from '#lib/search-picker.ts';
import type { Preferences, Recipe } from '#lib/types.ts';

export const MAX_RECIPES = 250;
export const DEFAULT_RECIPE_FILTER = 'For you';
export const PANTRY_RECIPE_FILTER = 'From my pantry';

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
		Partial<Pick<RecipeFilterState, 'tags' | 'cuisine'>>
): boolean {
	return (
		state.filter !== DEFAULT_RECIPE_FILTER ||
		state.query.length > 0 ||
		state.showHiddenRecipes ||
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
		Partial<Pick<RecipeFilterState, 'tags' | 'cuisine'>>
): Recipe[] {
	const search = state.query.trim().toLowerCase();
	const activeCuisineKey = normalizeRecipeFacetKey(state.cuisine ?? '');
	const activeTagKeys = (state.tags ?? []).map(normalizeRecipeFacetKey).filter(Boolean);

	return visibleRecipesForView(recipes, view, state.showHiddenRecipes).filter((recipe) => {
		if (
			search &&
			!`${recipe.title} ${recipe.cuisine} ${recipe.tags.join(' ')}`.toLowerCase().includes(search)
		) {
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
		return true;
	});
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

export function finalizeManualRecipe(draft: Recipe): Recipe {
	return {
		...draft,
		saved: true,
		provenance: 'manual',
		nutritionStale: hasZeroNutrition(draft.nutrition)
	};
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

import { prefersReducedMotion } from '#lib/motion.ts';
import type { Recipe } from '#lib/types.ts';

export const MAX_RECIPES = 250;
export const DEFAULT_RECIPE_FILTER = 'For you';

export type RecipeFilterState = {
	filter: string;
	query: string;
	showHiddenRecipes: boolean;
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

export function hasActiveRecipeFilters(state: RecipeFilterState): boolean {
	return (
		state.filter !== DEFAULT_RECIPE_FILTER || state.query.length > 0 || state.showHiddenRecipes
	);
}

export function resetRecipeFilterState(): RecipeFilterState {
	return {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false
	};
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
	const { source: rawSource, sourceName: rawSourceName, ...rest } = draft;
	const source = typeof rawSource === 'string' ? rawSource.trim() : '';
	const sourceName = typeof rawSourceName === 'string' ? rawSourceName.trim().slice(0, 200) : '';
	return {
		...rest,
		...(source ? { source } : {}),
		...(sourceName ? { sourceName } : {}),
		saved: true,
		provenance: 'manual',
		nutritionStale: hasZeroNutrition(draft.nutrition)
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
		const raw = [url.hostname, safeDecodeUrlPart(url.pathname), safeDecodeUrlPart(url.search)]
			.filter(Boolean)
			.join(' ');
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

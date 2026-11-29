import { COVER_PATH } from '#lib/cover-upload.ts';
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
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import type { Recipe } from '#lib/types.ts';

export const MAX_RECIPES = 250;
export const DEFAULT_RECIPE_FILTER = 'For you';
export const COPY_RECIPE_SUFFIX = ' (Copy)';
const MAX_RECIPE_TITLE_LENGTH = 200;

export type RecipeFilterState = {
	filter: string;
	query: string;
	showHiddenRecipes: boolean;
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
}): { left: boolean; right: boolean } {
	const maxScroll = metrics.scrollWidth - metrics.clientWidth;
	if (maxScroll <= 1) return { left: false, right: false };
	return {
		left: metrics.scrollLeft > 1,
		right: metrics.scrollLeft + metrics.clientWidth < metrics.scrollWidth - 1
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

function isPublicShareLink(value: string | undefined): value is string {
	if (!value || value.length > 4_000) return false;
	try {
		const parsed = new URL(value);
		return (
			(parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
			!parsed.username &&
			!parsed.password
		);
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

export function createDuplicateRecipeDraft(
	recipe: Recipe,
	options?: { id?: string; servings?: number }
): Recipe {
	const id = options?.id ?? crypto.randomUUID();
	const targetServings = isValidServings(options?.servings)
		? options.servings
		: resolveServingsFallback(options?.servings, recipe.servings);
	const shouldScale = targetServings !== recipe.servings;
	const clampedIngredients = recipe.ingredients.slice(0, MAX_DRAFT_INGREDIENTS).map((item) => {
		const rawQuantity = shouldScale
			? scaleIngredientQuantity(item.quantity, recipe.servings, targetServings)
			: item.quantity;
		const safeQuantity =
			typeof rawQuantity === 'number' && Number.isFinite(rawQuantity) && rawQuantity > 0
				? Math.min(MAX_INGREDIENT_QUANTITY, Math.max(0.000001, rawQuantity))
				: 1;
		return {
			name: item.name.trim().slice(0, 100),
			quantity: safeQuantity,
			unit: item.unit.trim().slice(0, 40)
		};
	});
	const ingredients = clampedIngredients.length
		? clampedIngredients
		: [{ name: '', quantity: 1, unit: 'piece' }];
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
		...(importNotes?.length ? { importNotes } : {}),
		...(recipe.nutritionStale !== undefined ? { nutritionStale: recipe.nutritionStale } : {}),
		provenance: 'manual',
		saved: false
	};
}

export function finalizeManualRecipe(draft: Recipe, baseline?: RecipeDraftBaseline | null): Recipe {
	const { rating: _rating, hidden: _hidden, sampleSaved: _sampleSaved, ...clean } = draft;
	return {
		...clean,
		saved: true,
		provenance: 'manual',
		nutritionStale: hasZeroNutrition(draft.nutrition) || isDraftNutritionStale(draft, baseline)
	};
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

	const trimmedSource = recipe.source?.trim();
	if (isPublicShareLink(trimmedSource)) {
		sections.push(`Source: ${trimmedSource}`);
	}

	return sections.join('\n\n');
}

export function recipeShareFilename(title: string): string {
	const slug = title
		.trim()
		.slice(0, 120)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.replace(/-+$/, '')
		.slice(0, 80)
		.replace(/-+$/, '');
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

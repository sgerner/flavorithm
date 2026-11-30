import { buildAIPayload, type ConnectionModel } from './ai-connections.ts';
import { dateOrdinal, parseCalendarDate } from './domain.ts';
import { expiryStatus } from './kitchen-workflows.ts';
import type { Ingredient, Preferences, Recipe } from './types.ts';

export const DIET_OPTIONS = [
	{ value: 'none', label: 'No dietary restriction' },
	{ value: 'vegetarian', label: 'Vegetarian' },
	{ value: 'vegan', label: 'Vegan' },
	{ value: 'pescatarian', label: 'Pescatarian' },
	{ value: 'gluten-free', label: 'Gluten-free' },
	{ value: 'dairy-free', label: 'Dairy-free' },
	{ value: 'low-carb', label: 'Low-carb' }
] as const;

export type CanonicalDiet = (typeof DIET_OPTIONS)[number]['value'];

export const MAX_TIME_OPTIONS = [15, 30, 45, 60, 120] as const;

export type CanonicalMaxTime = (typeof MAX_TIME_OPTIONS)[number];

export const DEFAULT_MAX_TIME: CanonicalMaxTime = 45;
export const MAX_PERSISTED_ALLERGIES_LENGTH = 2_000;
export const MAX_AI_ALLERGIES_LENGTH = MAX_PERSISTED_ALLERGIES_LENGTH;
export const MAX_AI_PROMPT_LENGTH = 2_000;
export const MAX_AI_PANTRY_ITEMS = 300;
export const MAX_AI_RATED_RECIPES = 30;
export const DEFAULT_SEARCH_QUERY = 'seasonal weeknight recipes';

export type PreferenceDraft = {
	maxTime: CanonicalMaxTime;
	diet: CanonicalDiet;
	allergies: string;
};

const NONE_DIET_ALIASES = new Set([
	'',
	'none',
	'any',
	'flexible',
	'no-preference',
	'no-dietary-restriction',
	'a-bit-of-everything'
]);

const CANONICAL_DIET_SET = new Set<string>(DIET_OPTIONS.map((option) => option.value));

export function normalizeDiet(value: unknown): CanonicalDiet {
	if (typeof value !== 'string') return 'none';
	const cleaned = value
		.trim()
		.toLowerCase()
		.split(/[\s_]+/)
		.join('-');
	if (NONE_DIET_ALIASES.has(cleaned)) return 'none';
	if (CANONICAL_DIET_SET.has(cleaned)) return cleaned as CanonicalDiet;
	return 'none';
}

export function normalizeMaxTime(value: unknown): CanonicalMaxTime {
	const numeric =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_MAX_TIME;
	let best: CanonicalMaxTime = MAX_TIME_OPTIONS[0];
	let bestDistance = Math.abs(numeric - best);
	for (let i = 1; i < MAX_TIME_OPTIONS.length; i++) {
		const candidate = MAX_TIME_OPTIONS[i];
		const distance = Math.abs(numeric - candidate);
		if (distance <= bestDistance) {
			best = candidate;
			bestDistance = distance;
		}
	}
	return best;
}

export function validateGenerateAllergies(allergies: unknown): string {
	const trimmed = typeof allergies === 'string' ? allergies.trim() : '';
	if (trimmed.length > MAX_AI_ALLERGIES_LENGTH) {
		return 'Allergies and ingredients to avoid must be 2,000 characters or fewer so none of your restrictions are cut off. Shorten your notes before generating recipes.';
	}
	return '';
}

export function createPreferenceDraft(
	preferences: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): PreferenceDraft {
	return {
		maxTime: normalizeMaxTime(preferences.maxTime),
		diet: normalizeDiet(preferences.diet),
		allergies: typeof preferences.allergies === 'string' ? preferences.allergies : ''
	};
}

export function commitPreferenceDraft<
	T extends Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
>(target: T, draft: PreferenceDraft): T {
	const allergiesError = validateGenerateAllergies(draft.allergies);
	if (allergiesError) {
		throw new Error(allergiesError);
	}
	target.maxTime = normalizeMaxTime(draft.maxTime);
	target.diet = normalizeDiet(draft.diet);
	target.allergies = typeof draft.allergies === 'string' ? draft.allergies.trim() : '';
	return target;
}

export function buildUseFirstPrompt(
	pantry: readonly Ingredient[],
	requestedItems: readonly Pick<Ingredient, 'id'>[],
	now: Date = new Date()
): { targets: Ingredient[]; prompt: string } | null {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const targetIds = new Set(requestedItems.map((item) => item.id));
	const targets = pantry.filter(
		(item) =>
			targetIds.has(item.id) &&
			expiryStatus(item.expires, safeNow) === 'soon' &&
			Number.isFinite(item.quantity) &&
			item.quantity > 0 &&
			item.name.trim().length > 0
	);
	if (!targets.length) return null;
	const prefix = 'Use these ingredients first, prioritizing them because they are expiring: ';
	const suffix =
		'. Build a practical recipe that uses as much of them as possible while following my preferences.';
	const maxNamesLength = Math.max(1, MAX_AI_PROMPT_LENGTH - prefix.length - suffix.length);
	let names = '';
	for (const item of targets) {
		const name = item.name.trim().slice(0, 100).trim();
		if (!name) continue;
		const next = names ? `${names}, ${name}` : name;
		if (next.length > maxNamesLength) {
			if (!names) names = name.slice(0, maxNamesLength).trim();
			break;
		}
		names = next;
	}
	if (!names) return null;
	return {
		targets,
		prompt: `${prefix}${names}${suffix}`
	};
}

export type ProjectedPantryItem = {
	name: string;
	quantity: number;
	unit: string;
	category: string;
	expires?: string;
};

export type ProjectedPreferences = {
	diet: string;
	allergies: string;
	maxTime: number;
	complexity: string;
	cuisines?: string[];
	theme: string;
	dark: boolean;
	provider: string;
	model: string;
};

export type ProjectedRecipe = {
	id: string;
	title: string;
	description: string;
	image: string;
	time: number;
	servings: number;
	difficulty: string;
	cuisine: string;
	tags: string[];
	ingredients: Array<{ name: string; quantity: number; unit: string }>;
	steps: string[];
	nutrition: Recipe['nutrition'];
	source?: string;
	rating?: number;
	saved?: boolean;
};

export function projectGeneratePantry(
	pantry: readonly Ingredient[],
	now: Date = new Date()
): ProjectedPantryItem[] {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const candidates: Array<{
		item: ProjectedPantryItem;
		expiryOrdinal: number;
		index: number;
	}> = [];

	for (let index = 0; index < pantry.length; index++) {
		const raw = pantry[index];
		if (!Number.isFinite(raw.quantity) || raw.quantity <= 0) continue;
		const rawExpires = typeof raw.expires === 'string' ? raw.expires.trim() : '';
		if (expiryStatus(rawExpires, safeNow) === 'expired') continue;
		const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 100).trim() : '';
		if (!name) continue;
		const unit = typeof raw.unit === 'string' ? raw.unit.trim().slice(0, 40) : '';
		const category = typeof raw.category === 'string' ? raw.category.trim().slice(0, 60) : '';
		const expires = rawExpires ? rawExpires.slice(0, 40) : undefined;
		const parsedExpiry = rawExpires ? parseCalendarDate(rawExpires) : undefined;
		const expiryOrdinal = parsedExpiry ? dateOrdinal(parsedExpiry) : Number.MAX_SAFE_INTEGER;

		candidates.push({
			item: {
				name,
				quantity: raw.quantity,
				unit,
				category,
				...(expires ? { expires } : {})
			},
			expiryOrdinal,
			index
		});
	}

	return candidates
		.sort((a, b) => a.expiryOrdinal - b.expiryOrdinal || a.index - b.index)
		.slice(0, MAX_AI_PANTRY_ITEMS)
		.map(({ item }) => item);
}

export function projectGeneratePreferences(preferences: Preferences): ProjectedPreferences {
	const allergiesError = validateGenerateAllergies(preferences.allergies);
	if (allergiesError) {
		throw new Error(allergiesError);
	}
	const cuisines = Array.isArray(preferences.cuisines)
		? preferences.cuisines
				.filter((item): item is string => typeof item === 'string')
				.map((item) => item.trim().slice(0, 80))
				.filter(Boolean)
				.slice(0, 8)
		: undefined;
	const maxTime =
		typeof preferences.maxTime === 'number' &&
		Number.isFinite(preferences.maxTime) &&
		preferences.maxTime >= 0
			? Math.min(100_000, preferences.maxTime)
			: DEFAULT_MAX_TIME;

	return {
		diet: (typeof preferences.diet === 'string' ? preferences.diet : 'none').slice(0, 200),
		allergies: typeof preferences.allergies === 'string' ? preferences.allergies.trim() : '',
		maxTime,
		complexity: (typeof preferences.complexity === 'string' ? preferences.complexity : '').slice(
			0,
			100
		),
		...(cuisines !== undefined ? { cuisines } : {}),
		theme: (typeof preferences.theme === 'string' ? preferences.theme : '').slice(0, 100),
		dark: Boolean(preferences.dark),
		provider: (typeof preferences.provider === 'string' ? preferences.provider : '').slice(0, 100),
		model: (typeof preferences.model === 'string' ? preferences.model : '').slice(0, 200)
	};
}

function clampNutritionMetric(value: number): number {
	return Number.isFinite(value) ? Math.min(1_000_000, Math.max(0, value)) : 0;
}

export function projectAIRecipe(recipe: Recipe): ProjectedRecipe {
	const id = (typeof recipe.id === 'string' ? recipe.id.trim().slice(0, 100) : '') || 'recipe';
	const title =
		(typeof recipe.title === 'string' ? recipe.title.trim().slice(0, 200).trim() : '') ||
		'Untitled recipe';
	const description =
		typeof recipe.description === 'string' ? recipe.description.slice(0, 10_000) : '';
	const image = typeof recipe.image === 'string' ? recipe.image.slice(0, 4_000) : '';
	const time =
		typeof recipe.time === 'number' && Number.isFinite(recipe.time)
			? Math.min(100_000, Math.max(0, recipe.time))
			: 0;
	const servings =
		typeof recipe.servings === 'number' && Number.isFinite(recipe.servings)
			? Math.min(10_000, Math.max(1, recipe.servings))
			: 2;
	const difficulty = typeof recipe.difficulty === 'string' ? recipe.difficulty.slice(0, 80) : '';
	const cuisine = typeof recipe.cuisine === 'string' ? recipe.cuisine.slice(0, 100) : '';
	const tags = Array.isArray(recipe.tags)
		? recipe.tags
				.filter((tag): tag is string => typeof tag === 'string')
				.map((tag) => tag.slice(0, 100))
				.slice(0, 100)
		: [];
	const ingredients = Array.isArray(recipe.ingredients)
		? recipe.ingredients
				.flatMap((ingredient) => {
					const name =
						typeof ingredient.name === 'string' ? ingredient.name.trim().slice(0, 200).trim() : '';
					if (!name) return [];
					const quantity =
						typeof ingredient.quantity === 'number' && Number.isFinite(ingredient.quantity)
							? Math.min(1_000_000, Math.max(0, ingredient.quantity))
							: 0;
					const unit = typeof ingredient.unit === 'string' ? ingredient.unit.slice(0, 40) : '';
					return [{ name, quantity, unit }];
				})
				.slice(0, 250)
		: [];
	const steps = Array.isArray(recipe.steps)
		? recipe.steps
				.filter((step): step is string => typeof step === 'string')
				.map((step) => step.slice(0, 10_000))
				.slice(0, 200)
		: [];
	const rawNutrition = recipe.nutrition ?? ({} as Recipe['nutrition']);
	const nutrition: Recipe['nutrition'] = {
		calories: clampNutritionMetric(rawNutrition.calories),
		fat: clampNutritionMetric(rawNutrition.fat),
		saturatedFat: clampNutritionMetric(rawNutrition.saturatedFat),
		sodium: clampNutritionMetric(rawNutrition.sodium),
		carbs: clampNutritionMetric(rawNutrition.carbs),
		fiber: clampNutritionMetric(rawNutrition.fiber),
		sugar: clampNutritionMetric(rawNutrition.sugar),
		protein: clampNutritionMetric(rawNutrition.protein)
	};
	const source =
		typeof recipe.source === 'string' && recipe.source ? recipe.source.slice(0, 4_000) : undefined;
	const rating =
		typeof recipe.rating === 'number' && Number.isFinite(recipe.rating)
			? Math.min(5, Math.max(0, recipe.rating))
			: undefined;
	const saved = typeof recipe.saved === 'boolean' ? recipe.saved : undefined;

	return {
		id,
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
		...(source !== undefined ? { source } : {}),
		...(rating !== undefined ? { rating } : {}),
		...(saved !== undefined ? { saved } : {})
	};
}

export function projectGenerateRecipes(recipes: readonly Recipe[]): ProjectedRecipe[] {
	return recipes
		.filter((recipe) => Boolean(recipe.rating))
		.slice(0, MAX_AI_RATED_RECIPES)
		.map(projectAIRecipe);
}

export function buildSearchQuery(searchQuery: unknown): string {
	const trimmed =
		typeof searchQuery === 'string' ? searchQuery.trim().slice(0, MAX_AI_PROMPT_LENGTH) : '';
	return trimmed || DEFAULT_SEARCH_QUERY;
}

export function clampGeneratePrompt(prompt: unknown): string {
	return typeof prompt === 'string' ? prompt.trim().slice(0, MAX_AI_PROMPT_LENGTH) : '';
}

export type AIConnectionConfig = {
	hostMode: boolean;
	hostModel?: string | null;
	preferences: Pick<Preferences, 'provider' | 'model' | 'chatgptAccountId' | 'reasoning'>;
	apiKey: string;
	selectedModel?: ConnectionModel;
};

function finalizeConnectionPayload(payload: Record<string, unknown>): Record<string, unknown> {
	if ('connectionId' in payload && !payload.connectionId) {
		delete payload.connectionId;
	}
	return payload;
}

export function buildAIRequestPayload(args: {
	action: string;
	connection: AIConnectionConfig;
	pantry?: readonly Ingredient[];
	preferences?: Preferences;
	recipes?: readonly Recipe[];
	generatePrompt?: string;
	searchQuery?: string;
	extra?: Record<string, unknown>;
	now?: Date;
}): Record<string, unknown> {
	const extra = args.extra ?? {};
	const useHost = Boolean(args.connection.hostMode && args.connection.hostModel);
	const baseOptions = {
		preferences: args.connection.preferences as Preferences,
		apiKey: args.connection.apiKey,
		selectedModel: useHost ? undefined : args.connection.selectedModel,
		hostModel: useHost ? (args.connection.hostModel ?? undefined) : undefined,
		usePersonalAI: !useHost
	};

	switch (args.action) {
		case 'search': {
			const querySource = 'searchQuery' in extra ? extra.searchQuery : args.searchQuery;
			return buildAIPayload('search', {
				...baseOptions,
				extra: { prompt: buildSearchQuery(querySource) }
			});
		}
		case 'vision': {
			return finalizeConnectionPayload(
				buildAIPayload('vision', {
					...baseOptions,
					extra: typeof extra.image === 'string' ? { image: extra.image } : {}
				})
			);
		}
		case 'nutrition': {
			const rawRecipe = extra.recipe as Recipe | undefined;
			return finalizeConnectionPayload(
				buildAIPayload('nutrition', {
					...baseOptions,
					extra: rawRecipe ? { recipe: projectAIRecipe(rawRecipe) } : {}
				})
			);
		}
		case 'generate': {
			const promptSource = 'prompt' in extra ? extra.prompt : args.generatePrompt;
			const trimmedPrompt = clampGeneratePrompt(promptSource);
			const projectedPreferences = args.preferences
				? projectGeneratePreferences(args.preferences)
				: undefined;
			const payload = finalizeConnectionPayload(
				buildAIPayload('generate', {
					...baseOptions,
					pantry: projectGeneratePantry(args.pantry ?? [], args.now) as Ingredient[],
					recipes: projectGenerateRecipes(args.recipes ?? []) as Recipe[],
					extra: {
						...(projectedPreferences ? { preferences: projectedPreferences } : {}),
						...(trimmedPrompt ? { prompt: trimmedPrompt } : {})
					}
				})
			);
			if (!projectedPreferences) {
				delete payload.preferences;
			}
			return payload;
		}
		default: {
			return finalizeConnectionPayload(
				buildAIPayload(args.action, {
					...baseOptions,
					extra
				})
			);
		}
	}
}

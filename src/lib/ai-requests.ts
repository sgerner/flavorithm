import { MAX_ALLERGIES_LENGTH, normalizeDiet } from '#lib/discovery.ts';
import { expiryStatus } from '#lib/kitchen-workflows.ts';
import type { AppState, Ingredient, Preferences, Recipe } from '#lib/types.ts';

export const AI_PROMPT_MAX_LENGTH = 2_000;
export const AI_ALLERGIES_MAX_LENGTH = MAX_ALLERGIES_LENGTH;
export const AI_PANTRY_MAX_ITEMS = 300;
export const AI_INGREDIENT_NAME_MAX_LENGTH = 100;
export const AI_INGREDIENT_CATEGORY_MAX_LENGTH = 60;
export const AI_INGREDIENT_UNIT_MAX_LENGTH = 40;
export const AI_INGREDIENT_EXPIRES_MAX_LENGTH = 40;
export const AI_RECENT_RECIPES_MAX_ITEMS = 30;
export const DEFAULT_SEARCH_QUERY = 'seasonal weeknight recipes';

export type NormalizedPantryIngredient = Omit<
	Ingredient,
	'id' | 'sample' | 'restockQuantity' | 'minQuantity'
>;

export type NormalizedGeneratePreferences = Pick<
	Preferences,
	| 'diet'
	| 'allergies'
	| 'maxTime'
	| 'complexity'
	| 'cuisines'
	| 'theme'
	| 'dark'
	| 'provider'
	| 'model'
>;

export type NormalizedGenerateContext = {
	pantry: NormalizedPantryIngredient[];
	preferences: NormalizedGeneratePreferences;
	recipes: Recipe[];
	prompt: string;
};

export function clampText(value: string, maxLength: number): string {
	if (value.length <= maxLength) return value;
	let end = maxLength;
	if (end > 0) {
		const code = value.charCodeAt(end - 1);
		if (code >= 0xd800 && code <= 0xdbff) end -= 1;
	}
	return value.slice(0, end);
}

export function hasOversizedGenerateAllergies(allergies: string): boolean {
	return allergies.length > AI_ALLERGIES_MAX_LENGTH;
}

export function validateGenerateAllergies(allergies: string): string {
	if (!hasOversizedGenerateAllergies(allergies)) return '';
	return `Your saved allergy notes are ${allergies.length.toLocaleString('en-US')} characters. Edit them to ${AI_ALLERGIES_MAX_LENGTH.toLocaleString('en-US')} characters or fewer so every avoidance requirement is sent when generating recipes.`;
}

export function normalizeSearchPrompt(searchQuery: string): string {
	const trimmed = clampText(searchQuery.trim(), AI_PROMPT_MAX_LENGTH).trim();
	return trimmed || DEFAULT_SEARCH_QUERY;
}

function joinBoundedList(
	names: string[],
	prefix: string,
	suffix: string,
	maxLength = AI_PROMPT_MAX_LENGTH
): string {
	const cleaned = names.map((name) => name.trim()).filter(Boolean);
	if (!cleaned.length) return '';
	const full = `${prefix}${cleaned.join(', ')}${suffix}`;
	if (full.length <= maxLength) return full;

	const budget = maxLength - prefix.length - suffix.length;
	if (budget <= 0) return clampText(full, maxLength);

	const selected: string[] = [];
	let used = 0;
	for (const name of cleaned) {
		const separator = selected.length ? 2 : 0;
		if (selected.length === 0 && name.length > budget) {
			selected.push(clampText(name, budget).trim());
			break;
		}
		if (used + separator + name.length > budget) break;
		selected.push(name);
		used += separator + name.length;
	}
	return clampText(`${prefix}${selected.join(', ')}${suffix}`, maxLength);
}

export function buildUseFirstPrompt(names: string[]): string {
	return joinBoundedList(
		names,
		'Use these ingredients first, prioritizing them because they are expiring: ',
		'. Build a practical recipe that uses as much of them as possible while following my preferences.'
	);
}

export function buildCookFromPantryPrompt(stockedNames: string[]): string {
	const topNames = stockedNames
		.map((name) => name.trim())
		.filter(Boolean)
		.slice(0, 12);
	if (!topNames.length) return '';
	return joinBoundedList(
		topNames,
		'Build practical recipes around what is currently in my pantry: ',
		'.'
	);
}

function pantryPriorityRank(
	item: Ingredient,
	priorityIds: ReadonlySet<string>,
	now?: Date
): { tier: number; expiresKey: string } {
	const status = expiryStatus(item.expires, now);
	const expiresKey = item.expires?.trim() ?? '';
	if (priorityIds.has(item.id)) return { tier: 0, expiresKey };
	if (status === 'soon') return { tier: 1, expiresKey };
	if (status === 'fresh') return { tier: 2, expiresKey };
	return { tier: 3, expiresKey: '' };
}

export function normalizeGeneratePantry(
	pantry: Ingredient[],
	priorityPantryIds: string[] = [],
	now?: Date
): NormalizedPantryIngredient[] {
	const prioritySet = new Set(priorityPantryIds);
	const candidates = pantry
		.map((item, index) => ({ item, index }))
		.filter(
			({ item }) =>
				Number.isFinite(item.quantity) &&
				item.quantity > 0 &&
				expiryStatus(item.expires, now) !== 'expired' &&
				item.name.trim().length > 0
		);

	if (candidates.length > AI_PANTRY_MAX_ITEMS || prioritySet.size > 0) {
		candidates.sort((left, right) => {
			const a = pantryPriorityRank(left.item, prioritySet, now);
			const b = pantryPriorityRank(right.item, prioritySet, now);
			if (a.tier !== b.tier) return a.tier - b.tier;
			if ((a.tier === 1 || a.tier === 2) && a.expiresKey !== b.expiresKey) {
				return a.expiresKey.localeCompare(b.expiresKey);
			}
			return left.index - right.index;
		});
	}

	const normalized: NormalizedPantryIngredient[] = [];
	for (const { item } of candidates) {
		if (normalized.length >= AI_PANTRY_MAX_ITEMS) break;
		const name = clampText(item.name.trim(), AI_INGREDIENT_NAME_MAX_LENGTH).trim();
		if (!name) continue;
		const unit = clampText(item.unit ?? '', AI_INGREDIENT_UNIT_MAX_LENGTH);
		const category = clampText(item.category ?? '', AI_INGREDIENT_CATEGORY_MAX_LENGTH);
		const trimmedExpires = item.expires?.trim() ?? '';
		const expires = trimmedExpires
			? clampText(trimmedExpires, AI_INGREDIENT_EXPIRES_MAX_LENGTH)
			: undefined;
		normalized.push({
			name,
			quantity: Math.max(0, item.quantity),
			unit,
			category,
			...(expires ? { expires } : {})
		});
	}
	return normalized;
}

export function normalizeGeneratePreferences(
	preferences: Preferences
): NormalizedGeneratePreferences {
	const rawAllergies = preferences.allergies ?? '';
	const allergiesError = validateGenerateAllergies(rawAllergies);
	if (allergiesError) {
		throw new Error(allergiesError);
	}
	const cuisines = preferences.cuisines
		?.map((cuisine) => clampText(cuisine.trim(), 80).trim())
		.filter(Boolean)
		.slice(0, 8);
	return {
		diet: clampText(normalizeDiet(preferences.diet), 200),
		allergies: rawAllergies,
		maxTime:
			Number.isFinite(preferences.maxTime) && preferences.maxTime >= 0
				? Math.min(preferences.maxTime, 100_000)
				: 45,
		complexity: clampText(preferences.complexity ?? 'Simple', 80),
		...(cuisines ? { cuisines } : {}),
		theme: clampText(preferences.theme ?? 'nosh', 80),
		dark: Boolean(preferences.dark),
		provider: clampText(preferences.provider ?? '', 100),
		model: clampText(preferences.model ?? '', 200)
	};
}

export function normalizeGenerateContext(
	kitchen: Pick<AppState, 'pantry' | 'preferences' | 'recipes'>,
	generationPrompt: string,
	priorityPantryIds: string[] = [],
	now?: Date
): NormalizedGenerateContext {
	return {
		pantry: normalizeGeneratePantry(kitchen.pantry, priorityPantryIds, now),
		preferences: normalizeGeneratePreferences(kitchen.preferences),
		recipes: kitchen.recipes
			.filter((recipe) => Boolean(recipe.rating))
			.slice(0, AI_RECENT_RECIPES_MAX_ITEMS),
		prompt: clampText(generationPrompt.trim(), AI_PROMPT_MAX_LENGTH).trim()
	};
}

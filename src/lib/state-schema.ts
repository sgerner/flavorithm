import { z } from 'zod';
import { COVER_PATH } from '#lib/cover-upload.ts';
import { MAX_RECIPES } from '#lib/recipe-collection.ts';
import type { AppState } from '#lib/types.ts';

const validPublicHttpsUrls = new Set<string>();

function isPublicHttpsUrl(value: string): boolean {
	if (!value || validPublicHttpsUrls.has(value)) return true;
	try {
		const url = new URL(value);
		const valid = url.protocol === 'https:' && !url.username && !url.password;
		if (valid && validPublicHttpsUrls.size < 1_024) {
			validPublicHttpsUrls.add(value);
		}
		return valid;
	} catch {
		return false;
	}
}

export const publicUrlSchema = z
	.string()
	.max(4_000)
	.refine(isPublicHttpsUrl, 'Only public HTTPS URLs are allowed');

export const nutritionSchema = z.object({
	calories: z.number().min(0).max(1_000_000),
	fat: z.number().min(0).max(1_000_000),
	saturatedFat: z.number().min(0).max(1_000_000),
	sodium: z.number().min(0).max(1_000_000),
	carbs: z.number().min(0).max(1_000_000),
	fiber: z.number().min(0).max(1_000_000),
	sugar: z.number().min(0).max(1_000_000),
	protein: z.number().min(0).max(1_000_000)
});

export const recipeIngredientSchema = z.object({
	name: z.string().trim().min(1).max(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40)
});

export const recipeSchema = z.object({
	id: z.string().min(1).max(100),
	title: z.string().trim().min(1).max(200),
	description: z.string().max(10_000),
	image: z.union([publicUrlSchema, z.string().regex(COVER_PATH)]),
	time: z.number().min(0).max(100_000),
	servings: z.number().min(1).max(10_000),
	difficulty: z.string().max(80),
	cuisine: z.string().max(100),
	tags: z.array(z.string().max(100)).max(100),
	ingredients: z.array(recipeIngredientSchema).max(250),
	steps: z.array(z.string().max(10_000)).max(200),
	nutrition: nutritionSchema,
	source: publicUrlSchema.optional(),
	sourceName: z.string().trim().min(1).max(200).optional(),
	provenance: z.enum(['web-import', 'ai-generated', 'manual']).optional(),
	importNotes: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
	nutritionStale: z.boolean().optional(),
	rating: z.number().min(0).max(5).optional(),
	saved: z.boolean().optional(),
	sampleSaved: z.boolean().optional(),
	hidden: z.boolean().optional()
});

export const preferencesSchema = z.object({
	diet: z.string().max(200),
	allergies: z.string().max(2_000),
	maxTime: z.number().min(0).max(100_000),
	complexity: z.string().max(100),
	cuisines: z.array(z.string().trim().min(1).max(80)).max(8).optional(),
	onboardingStatus: z.enum(['completed', 'skipped']).optional(),
	theme: z.string().max(100),
	dark: z.boolean(),
	provider: z.string().max(100),
	model: z.string().max(200),
	reasoning: z
		.object({
			effort: z
				.string()
				.regex(/^[a-z_]{1,24}$/)
				.optional(),
			enabled: z.boolean().optional(),
			budgetTokens: z.number().int().min(0).max(32_768).optional()
		})
		.optional(),
	chatgptAccountId: z.string().max(100).optional(),
	usePersonalAI: z.boolean().optional(),
	ratings: z.record(z.string().min(1).max(100), z.number().min(0).max(5)).optional()
});

export const appStateSchema = z.object({
	pantry: z
		.array(
			z.object({
				id: z.string().min(1).max(100),
				name: z.string().trim().min(1).max(200),
				quantity: z.number().min(0).max(1_000_000),
				unit: z.string().max(40),
				category: z.string().max(100),
				expires: z.string().max(50).optional(),
				sample: z.boolean().optional(),
				restockQuantity: z.number().positive().max(1_000_000).optional()
			})
		)
		.max(1_000),
	recipes: z.array(recipeSchema).max(MAX_RECIPES),
	meals: z
		.array(
			z.object({
				id: z.string().min(1).max(100),
				date: z.string().max(50),
				slot: z.string().max(100),
				recipeId: z.string().max(100),
				servings: z.number().min(1).max(10_000),
				completedAt: z.string().max(50).optional(),
				leftoverServings: z.number().min(0).max(10_000).optional(),
				pantryDeductions: z
					.array(
						z.object({
							pantryId: z.string().min(1).max(100),
							name: z.string().trim().min(1).max(200),
							quantity: z.number().min(0).max(1_000_000),
							unit: z.string().max(40)
						})
					)
					.max(250)
					.optional(),
				sample: z.boolean().optional()
			})
		)
		.max(1_000),
	shopping: z
		.array(
			z.object({
				id: z.string().min(1).max(100),
				name: z.string().trim().min(1).max(200),
				quantity: z.number().min(0).max(1_000_000),
				unit: z.string().max(40),
				checked: z.boolean(),
				category: z.string().max(100).optional(),
				sourceKey: z.string().max(200).optional(),
				sample: z.boolean().optional(),
				restockQuantity: z.number().positive().max(1_000_000).optional(),
				restockUnit: z.string().max(40).optional(),
				restockSample: z.boolean().optional()
			})
		)
		.max(1_000),
	preferences: preferencesSchema
});

export function validateKitchenState(value: unknown): AppState | null {
	const parsed = appStateSchema.safeParse(value);
	return parsed.success ? (parsed.data as AppState) : null;
}

const REASONING_EFFORT_RE = /^[a-z_]{1,24}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function isBoundedString(value: unknown, min: number, max: number): value is string {
	return typeof value === 'string' && value.length >= min && value.length <= max;
}

function isTrimmedString(value: unknown, min: number, max: number): value is string {
	if (typeof value !== 'string') return false;
	const trimmed = value.trim();
	return trimmed.length >= min && trimmed.length <= max;
}

function isBoundedNumber(value: unknown, min: number, max: number): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isFastPublicUrl(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 4_000 && isPublicHttpsUrl(value);
}

function isFastValidRecipe(recipe: unknown): boolean {
	if (!isPlainObject(recipe)) return false;
	if (
		!isBoundedString(recipe.id, 1, 100) ||
		!isTrimmedString(recipe.title, 1, 200) ||
		!isBoundedString(recipe.description, 0, 10_000) ||
		typeof recipe.image !== 'string' ||
		!(isFastPublicUrl(recipe.image) || COVER_PATH.test(recipe.image)) ||
		!isBoundedNumber(recipe.time, 0, 100_000) ||
		!isBoundedNumber(recipe.servings, 1, 10_000) ||
		!isBoundedString(recipe.difficulty, 0, 80) ||
		!isBoundedString(recipe.cuisine, 0, 100)
	) {
		return false;
	}
	if (!Array.isArray(recipe.tags) || recipe.tags.length > 100) return false;
	for (let i = 0; i < recipe.tags.length; i += 1) {
		if (!isBoundedString(recipe.tags[i], 0, 100)) return false;
	}
	if (!Array.isArray(recipe.ingredients) || recipe.ingredients.length > 250) return false;
	for (let i = 0; i < recipe.ingredients.length; i += 1) {
		const ing = recipe.ingredients[i];
		if (
			!isPlainObject(ing) ||
			!isTrimmedString(ing.name, 1, 200) ||
			!isBoundedNumber(ing.quantity, 0, 1_000_000) ||
			!isBoundedString(ing.unit, 0, 40)
		) {
			return false;
		}
	}
	if (!Array.isArray(recipe.steps) || recipe.steps.length > 200) return false;
	for (let i = 0; i < recipe.steps.length; i += 1) {
		if (!isBoundedString(recipe.steps[i], 0, 10_000)) return false;
	}
	const n = recipe.nutrition;
	if (
		!isPlainObject(n) ||
		!isBoundedNumber(n.calories, 0, 1_000_000) ||
		!isBoundedNumber(n.fat, 0, 1_000_000) ||
		!isBoundedNumber(n.saturatedFat, 0, 1_000_000) ||
		!isBoundedNumber(n.sodium, 0, 1_000_000) ||
		!isBoundedNumber(n.carbs, 0, 1_000_000) ||
		!isBoundedNumber(n.fiber, 0, 1_000_000) ||
		!isBoundedNumber(n.sugar, 0, 1_000_000) ||
		!isBoundedNumber(n.protein, 0, 1_000_000)
	) {
		return false;
	}
	if (recipe.source !== undefined && !isFastPublicUrl(recipe.source)) return false;
	if (
		recipe.provenance !== undefined &&
		recipe.provenance !== 'web-import' &&
		recipe.provenance !== 'ai-generated' &&
		recipe.provenance !== 'manual'
	) {
		return false;
	}
	if (recipe.importNotes !== undefined) {
		if (!Array.isArray(recipe.importNotes) || recipe.importNotes.length > 30) return false;
		for (let i = 0; i < recipe.importNotes.length; i += 1) {
			if (!isTrimmedString(recipe.importNotes[i], 1, 300)) return false;
		}
	}
	if (recipe.nutritionStale !== undefined && typeof recipe.nutritionStale !== 'boolean') {
		return false;
	}
	if (recipe.rating !== undefined && !isBoundedNumber(recipe.rating, 0, 5)) return false;
	if (recipe.saved !== undefined && typeof recipe.saved !== 'boolean') return false;
	if (recipe.sampleSaved !== undefined && typeof recipe.sampleSaved !== 'boolean') return false;
	if (recipe.hidden !== undefined && typeof recipe.hidden !== 'boolean') return false;
	return true;
}

function isFastValidKitchenState(value: unknown): boolean {
	if (!isPlainObject(value)) return false;
	if (!Array.isArray(value.pantry) || value.pantry.length > 1_000) return false;
	for (let i = 0; i < value.pantry.length; i += 1) {
		const item = value.pantry[i];
		if (
			!isPlainObject(item) ||
			!isBoundedString(item.id, 1, 100) ||
			!isTrimmedString(item.name, 1, 200) ||
			!isBoundedNumber(item.quantity, 0, 1_000_000) ||
			!isBoundedString(item.unit, 0, 40) ||
			!isBoundedString(item.category, 0, 100) ||
			(item.expires !== undefined && !isBoundedString(item.expires, 0, 50)) ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isBoundedNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0))
		) {
			return false;
		}
	}
	if (!Array.isArray(value.recipes) || value.recipes.length > MAX_RECIPES) return false;
	for (let i = 0; i < value.recipes.length; i += 1) {
		if (!isFastValidRecipe(value.recipes[i])) return false;
	}
	if (!Array.isArray(value.meals) || value.meals.length > 1_000) return false;
	for (let i = 0; i < value.meals.length; i += 1) {
		const meal = value.meals[i];
		if (
			!isPlainObject(meal) ||
			!isBoundedString(meal.id, 1, 100) ||
			!isBoundedString(meal.date, 0, 50) ||
			!isBoundedString(meal.slot, 0, 100) ||
			!isBoundedString(meal.recipeId, 0, 100) ||
			!isBoundedNumber(meal.servings, 1, 10_000) ||
			(meal.completedAt !== undefined && !isBoundedString(meal.completedAt, 0, 50)) ||
			(meal.leftoverServings !== undefined && !isBoundedNumber(meal.leftoverServings, 0, 10_000)) ||
			(meal.sample !== undefined && typeof meal.sample !== 'boolean')
		) {
			return false;
		}
		if (meal.pantryDeductions !== undefined) {
			if (!Array.isArray(meal.pantryDeductions) || meal.pantryDeductions.length > 250) return false;
			for (let j = 0; j < meal.pantryDeductions.length; j += 1) {
				const ded = meal.pantryDeductions[j];
				if (
					!isPlainObject(ded) ||
					!isBoundedString(ded.pantryId, 1, 100) ||
					!isTrimmedString(ded.name, 1, 200) ||
					!isBoundedNumber(ded.quantity, 0, 1_000_000) ||
					!isBoundedString(ded.unit, 0, 40)
				) {
					return false;
				}
			}
		}
	}
	if (!Array.isArray(value.shopping) || value.shopping.length > 1_000) return false;
	for (let i = 0; i < value.shopping.length; i += 1) {
		const item = value.shopping[i];
		if (
			!isPlainObject(item) ||
			!isBoundedString(item.id, 1, 100) ||
			!isTrimmedString(item.name, 1, 200) ||
			!isBoundedNumber(item.quantity, 0, 1_000_000) ||
			!isBoundedString(item.unit, 0, 40) ||
			typeof item.checked !== 'boolean' ||
			(item.category !== undefined && !isBoundedString(item.category, 0, 100)) ||
			(item.sourceKey !== undefined && !isBoundedString(item.sourceKey, 0, 200)) ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isBoundedNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0)) ||
			(item.restockUnit !== undefined && !isBoundedString(item.restockUnit, 0, 40)) ||
			(item.restockSample !== undefined && typeof item.restockSample !== 'boolean')
		) {
			return false;
		}
	}
	const prefs = value.preferences;
	if (
		!isPlainObject(prefs) ||
		!isBoundedString(prefs.diet, 0, 200) ||
		!isBoundedString(prefs.allergies, 0, 2_000) ||
		!isBoundedNumber(prefs.maxTime, 0, 100_000) ||
		!isBoundedString(prefs.complexity, 0, 100) ||
		!isBoundedString(prefs.theme, 0, 100) ||
		typeof prefs.dark !== 'boolean' ||
		!isBoundedString(prefs.provider, 0, 100) ||
		!isBoundedString(prefs.model, 0, 200) ||
		(prefs.onboardingStatus !== undefined &&
			prefs.onboardingStatus !== 'completed' &&
			prefs.onboardingStatus !== 'skipped') ||
		(prefs.chatgptAccountId !== undefined && !isBoundedString(prefs.chatgptAccountId, 0, 100)) ||
		(prefs.usePersonalAI !== undefined && typeof prefs.usePersonalAI !== 'boolean')
	) {
		return false;
	}
	if (prefs.cuisines !== undefined) {
		if (!Array.isArray(prefs.cuisines) || prefs.cuisines.length > 8) return false;
		for (let i = 0; i < prefs.cuisines.length; i += 1) {
			if (!isTrimmedString(prefs.cuisines[i], 1, 80)) return false;
		}
	}
	if (prefs.reasoning !== undefined) {
		const r = prefs.reasoning;
		if (
			!isPlainObject(r) ||
			(r.effort !== undefined &&
				(typeof r.effort !== 'string' || !REASONING_EFFORT_RE.test(r.effort))) ||
			(r.enabled !== undefined && typeof r.enabled !== 'boolean') ||
			(r.budgetTokens !== undefined &&
				(!isBoundedNumber(r.budgetTokens, 0, 32_768) || !Number.isInteger(r.budgetTokens)))
		) {
			return false;
		}
	}
	if (prefs.ratings !== undefined) {
		if (!isPlainObject(prefs.ratings)) return false;
		for (const [k, v] of Object.entries(prefs.ratings)) {
			if (!isBoundedString(k, 1, 100) || !isBoundedNumber(v, 0, 5)) return false;
		}
	}
	return true;
}

export function isKitchenState(value: unknown): value is AppState {
	return isFastValidKitchenState(value) || appStateSchema.safeParse(value).success;
}

export function isKitchenStateShape(value: unknown): value is AppState {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const state = value as Partial<AppState>;
	return (
		Array.isArray(state.pantry) &&
		Array.isArray(state.recipes) &&
		Array.isArray(state.meals) &&
		Array.isArray(state.shopping) &&
		!!state.preferences &&
		typeof state.preferences === 'object' &&
		!Array.isArray(state.preferences)
	);
}

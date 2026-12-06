import { z } from 'zod';
import { COVER_PATH } from '#lib/cover-upload.ts';
import { MAX_RECIPES } from '#lib/recipe-collection.ts';
import type { AppState } from '#lib/types.ts';

const validPublicHttpsUrls = new Set<string>();

function isPublicHttpsUrl(value: string): boolean {
	if (!value || validPublicHttpsUrls.has(value)) return true;
	if (!/^[\u0000-\u0020]*https:/i.test(value)) return false;
	try {
		const url = new URL(value);
		const valid = url.protocol === 'https:' && !url.username && !url.password;
		if (valid) {
			if (validPublicHttpsUrls.size >= 1_024) validPublicHttpsUrls.clear();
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
	unit: z.string().max(40),
	note: z.string().max(200).optional(),
	section: z.string().max(100).optional()
});

export const recipeSchema = z
	.object({
		id: z.string().min(1).max(100),
		title: z.string().trim().min(1).max(200),
		description: z.string().max(10_000),
		image: z.union([publicUrlSchema, z.string().regex(COVER_PATH)]),
		time: z.number().min(0).max(100_000),
		prepTime: z.number().int().min(0).max(100_000).optional(),
		cookTime: z.number().int().min(0).max(100_000).optional(),
		servings: z.number().int().min(1).max(10_000),
		difficulty: z.string().max(80),
		cuisine: z.string().max(100),
		tags: z.array(z.string().max(100)).max(100),
		ingredients: z.array(recipeIngredientSchema).max(250),
		steps: z.array(z.string().max(10_000)).max(200),
		stepSections: z.array(z.string().max(100)).max(200).optional(),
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
	})
	.refine(
		(recipe) =>
			(recipe.prepTime ?? 0) + (recipe.cookTime ?? 0) <= 100_000 &&
			recipe.time >= (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0),
		'Recipe total time must cover prep and cook time within 100,000 minutes.'
	);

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
	ratings: z.record(z.string().min(1).max(100), z.number().min(0).max(5)).optional(),
	chatgptAccountId: z.string().max(100).optional(),
	usePersonalAI: z.boolean().optional()
});

export const MAX_MEAL_NOTE_LENGTH = 200;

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
			z
				.object({
					id: z.string().min(1).max(100),
					date: z.string().max(50),
					slot: z.string().max(100),
					recipeId: z.string().min(1).max(100).optional(),
					servings: z.number().int().min(1).max(10_000).optional(),
					note: z.string().trim().min(1).max(MAX_MEAL_NOTE_LENGTH).optional(),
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
				.superRefine((meal, ctx) => {
					if (!meal.recipeId && !meal.note) {
						ctx.addIssue({
							code: 'custom',
							path: ['note'],
							message: 'Planned meal requires a recipe or note.'
						});
					}
					if (meal.recipeId !== undefined && meal.servings === undefined) {
						ctx.addIssue({
							code: 'custom',
							path: ['servings'],
							message: 'Recipe meals require whole-number servings.'
						});
					}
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
				requirementKey: z
					.string()
					.max(260)
					.refine((key) => !/[\u0000-\u001f\u007f-\u009f]/.test(key))
					.optional(),
				requirementQuantity: z.number().min(0).max(10_000_000_000).optional(),
				customized: z.boolean().optional(),
				sample: z.boolean().optional(),
				restockQuantity: z.number().positive().max(1_000_000).optional(),
				restockUnit: z.string().max(40).optional(),
				restockSample: z.boolean().optional()
			})
		)
		.max(1_000),
	dismissedShopping: z
		.record(z.string().min(1).max(200), z.record(z.string().min(1).max(260), z.boolean()))
		.refine((scopes) => Object.keys(scopes).length <= 200)
		.refine((scopes) =>
			Object.values(scopes).every((entries) => Object.keys(entries).length <= 1_000)
		)
		.optional(),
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

function isPrintableRequirementKey(value: unknown): value is string {
	return isBoundedString(value, 0, 260) && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

function isTrimmedString(value: unknown, min: number, max: number): value is string {
	if (typeof value !== 'string') return false;
	const trimmed = value.trim();
	return trimmed.length >= min && trimmed.length <= max;
}

function isBoundedNumber(value: unknown, min: number, max: number): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isBoundedInt(value: unknown, min: number, max: number): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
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
		(recipe.prepTime !== undefined && !isBoundedInt(recipe.prepTime, 0, 100_000)) ||
		(recipe.cookTime !== undefined && !isBoundedInt(recipe.cookTime, 0, 100_000)) ||
		!isBoundedNumber(recipe.servings, 1, 10_000) ||
		!Number.isInteger(recipe.servings) ||
		!isBoundedString(recipe.difficulty, 0, 80) ||
		!isBoundedString(recipe.cuisine, 0, 100)
	) {
		return false;
	}
	const combinedSubTimes = (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0);
	if (combinedSubTimes > 100_000 || recipe.time < combinedSubTimes) return false;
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
			!isBoundedString(ing.unit, 0, 40) ||
			(ing.note !== undefined && !isBoundedString(ing.note, 0, 200)) ||
			(ing.section !== undefined && !isBoundedString(ing.section, 0, 100))
		) {
			return false;
		}
	}
	if (!Array.isArray(recipe.steps) || recipe.steps.length > 200) return false;
	for (let i = 0; i < recipe.steps.length; i += 1) {
		if (!isBoundedString(recipe.steps[i], 0, 10_000)) return false;
	}
	if (recipe.stepSections !== undefined) {
		if (!Array.isArray(recipe.stepSections) || recipe.stepSections.length > 200) return false;
		for (let i = 0; i < recipe.stepSections.length; i += 1) {
			if (!isBoundedString(recipe.stepSections[i], 0, 100)) return false;
		}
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
	if (recipe.sourceName !== undefined && !isTrimmedString(recipe.sourceName, 1, 200)) {
		return false;
	}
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

function isFastValidDismissedShopping(value: unknown): boolean {
	if (!isPlainObject(value)) return false;
	const scopeKeys = Object.keys(value);
	if (scopeKeys.length > 200) return false;
	for (let i = 0; i < scopeKeys.length; i += 1) {
		const scopeKey = scopeKeys[i];
		if (!isBoundedString(scopeKey, 1, 200)) return false;
		const entries = value[scopeKey];
		if (!isPlainObject(entries)) return false;
		const entryKeys = Object.keys(entries);
		if (entryKeys.length > 1_000) return false;
		for (let j = 0; j < entryKeys.length; j += 1) {
			const entryKey = entryKeys[j];
			if (!isBoundedString(entryKey, 1, 260) || typeof entries[entryKey] !== 'boolean') {
				return false;
			}
		}
	}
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
	if (!validatedImmutableRecipes.has(value.recipes)) {
		for (let i = 0; i < value.recipes.length; i += 1) {
			if (!isFastValidRecipe(value.recipes[i])) return false;
		}
	}
	if (!Array.isArray(value.meals) || value.meals.length > 1_000) return false;
	for (let i = 0; i < value.meals.length; i += 1) {
		const meal = value.meals[i];
		const hasMealRecipe = meal.recipeId !== undefined;
		const hasMealNote = meal.note !== undefined;
		if (
			!isPlainObject(meal) ||
			!isBoundedString(meal.id, 1, 100) ||
			!isBoundedString(meal.date, 0, 50) ||
			!isBoundedString(meal.slot, 0, 100) ||
			(!hasMealRecipe && !hasMealNote) ||
			(hasMealRecipe && !isBoundedString(meal.recipeId, 1, 100)) ||
			(hasMealRecipe && meal.servings === undefined) ||
			(meal.servings !== undefined &&
				(!isBoundedNumber(meal.servings, 1, 10_000) || !Number.isInteger(meal.servings))) ||
			(hasMealNote && !isTrimmedString(meal.note, 1, MAX_MEAL_NOTE_LENGTH)) ||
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
			(item.requirementKey !== undefined && !isPrintableRequirementKey(item.requirementKey)) ||
			(item.requirementQuantity !== undefined &&
				!isBoundedNumber(item.requirementQuantity, 0, 10_000_000_000)) ||
			(item.customized !== undefined && typeof item.customized !== 'boolean') ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isBoundedNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0)) ||
			(item.restockUnit !== undefined && !isBoundedString(item.restockUnit, 0, 40)) ||
			(item.restockSample !== undefined && typeof item.restockSample !== 'boolean')
		) {
			return false;
		}
	}
	if (
		value.dismissedShopping !== undefined &&
		!isFastValidDismissedShopping(value.dismissedShopping)
	) {
		return false;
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

function isAlreadyTrimmedString(value: unknown, min: number, max: number): value is string {
	return (
		typeof value === 'string' &&
		value.length >= min &&
		value.length <= max &&
		value.trim() === value
	);
}

function isObjectPrototypeClean(): boolean {
	for (const _ in Object.prototype) return false;
	return true;
}

function hasExactOptionalKeys(
	obj: Record<string, unknown>,
	requiredKeys: readonly string[],
	optionalKeys: readonly string[],
	cleanProto: boolean
): boolean {
	for (let i = 0; i < requiredKeys.length; i += 1) {
		const key = requiredKeys[i];
		if (!(key in obj) || obj[key] === undefined) return false;
	}
	let expected = requiredKeys.length;
	for (let i = 0; i < optionalKeys.length; i += 1) {
		const key = optionalKeys[i];
		if (key in obj) {
			if (obj[key] === undefined) return false;
			expected += 1;
		}
	}
	if (cleanProto) {
		let count = 0;
		for (const _ in obj) {
			count += 1;
			if (count > expected) return false;
		}
		return count === expected;
	}
	return Object.keys(obj).length === expected;
}

const ROOT_KEYS = ['pantry', 'recipes', 'meals', 'shopping', 'preferences'] as const;
const ROOT_OPT = ['dismissedShopping'] as const;
const PANTRY_REQ = ['id', 'name', 'quantity', 'unit', 'category'] as const;
const PANTRY_OPT = ['expires', 'sample', 'restockQuantity'] as const;
const RECIPE_REQ = [
	'id',
	'title',
	'description',
	'image',
	'time',
	'servings',
	'difficulty',
	'cuisine',
	'tags',
	'ingredients',
	'steps',
	'nutrition'
] as const;
const RECIPE_OPT = [
	'prepTime',
	'cookTime',
	'stepSections',
	'source',
	'sourceName',
	'provenance',
	'importNotes',
	'nutritionStale',
	'rating',
	'saved',
	'sampleSaved',
	'hidden'
] as const;
const ING_REQ = ['name', 'quantity', 'unit'] as const;
const ING_OPT = ['note', 'section'] as const;
const NUTRITION_REQ = [
	'calories',
	'fat',
	'saturatedFat',
	'sodium',
	'carbs',
	'fiber',
	'sugar',
	'protein'
] as const;
const MEAL_REQ = ['id', 'date', 'slot'] as const;
const MEAL_OPT = [
	'recipeId',
	'servings',
	'note',
	'completedAt',
	'leftoverServings',
	'pantryDeductions',
	'sample'
] as const;
const DED_REQ = ['pantryId', 'name', 'quantity', 'unit'] as const;
const SHOPPING_REQ = ['id', 'name', 'quantity', 'unit', 'checked'] as const;
const SHOPPING_OPT = [
	'category',
	'sourceKey',
	'requirementKey',
	'requirementQuantity',
	'customized',
	'sample',
	'restockQuantity',
	'restockUnit',
	'restockSample'
] as const;
const PREFS_REQ = [
	'diet',
	'allergies',
	'maxTime',
	'complexity',
	'theme',
	'dark',
	'provider',
	'model'
] as const;
const PREFS_OPT = [
	'cuisines',
	'onboardingStatus',
	'reasoning',
	'chatgptAccountId',
	'usePersonalAI',
	'ratings'
] as const;
const REASONING_OPT = ['effort', 'enabled', 'budgetTokens'] as const;
const EMPTY_KEYS: readonly string[] = [];

function isFastStrictlyNormalizedKitchenState(value: unknown): value is AppState {
	const cleanProto = isObjectPrototypeClean();
	if (!isPlainObject(value) || !hasExactOptionalKeys(value, ROOT_KEYS, ROOT_OPT, cleanProto))
		return false;
	if (!Array.isArray(value.pantry) || value.pantry.length > 1_000) return false;
	for (let i = 0; i < value.pantry.length; i += 1) {
		const item = value.pantry[i];
		if (
			!isPlainObject(item) ||
			!hasExactOptionalKeys(item, PANTRY_REQ, PANTRY_OPT, cleanProto) ||
			!isBoundedString(item.id, 1, 100) ||
			!isAlreadyTrimmedString(item.name, 1, 200) ||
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
	if (!validatedImmutableRecipes.has(value.recipes)) {
		for (let i = 0; i < value.recipes.length; i += 1) {
			const recipe = value.recipes[i];
			if (
				!isPlainObject(recipe) ||
				!hasExactOptionalKeys(recipe, RECIPE_REQ, RECIPE_OPT, cleanProto) ||
				!isBoundedString(recipe.id, 1, 100) ||
				!isAlreadyTrimmedString(recipe.title, 1, 200) ||
				!isBoundedString(recipe.description, 0, 10_000) ||
				typeof recipe.image !== 'string' ||
				!(isFastPublicUrl(recipe.image) || COVER_PATH.test(recipe.image)) ||
				!isBoundedNumber(recipe.time, 0, 100_000) ||
				(recipe.prepTime !== undefined && !isBoundedInt(recipe.prepTime, 0, 100_000)) ||
				(recipe.cookTime !== undefined && !isBoundedInt(recipe.cookTime, 0, 100_000)) ||
				!isBoundedNumber(recipe.servings, 1, 10_000) ||
				!Number.isInteger(recipe.servings) ||
				!isBoundedString(recipe.difficulty, 0, 80) ||
				!isBoundedString(recipe.cuisine, 0, 100)
			) {
				return false;
			}
			const combinedSubTimes = (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0);
			if (combinedSubTimes > 100_000 || recipe.time < combinedSubTimes) return false;
			if (!Array.isArray(recipe.tags) || recipe.tags.length > 100) return false;
			for (let j = 0; j < recipe.tags.length; j += 1) {
				if (!isBoundedString(recipe.tags[j], 0, 100)) return false;
			}
			if (!Array.isArray(recipe.ingredients) || recipe.ingredients.length > 250) return false;
			for (let j = 0; j < recipe.ingredients.length; j += 1) {
				const ing = recipe.ingredients[j];
				if (
					!isPlainObject(ing) ||
					!hasExactOptionalKeys(ing, ING_REQ, ING_OPT, cleanProto) ||
					!isAlreadyTrimmedString(ing.name, 1, 200) ||
					!isBoundedNumber(ing.quantity, 0, 1_000_000) ||
					!isBoundedString(ing.unit, 0, 40) ||
					(ing.note !== undefined && !isBoundedString(ing.note, 0, 200)) ||
					(ing.section !== undefined && !isBoundedString(ing.section, 0, 100))
				) {
					return false;
				}
			}
			if (!Array.isArray(recipe.steps) || recipe.steps.length > 200) return false;
			for (let j = 0; j < recipe.steps.length; j += 1) {
				if (!isBoundedString(recipe.steps[j], 0, 10_000)) return false;
			}
			if (recipe.stepSections !== undefined) {
				if (!Array.isArray(recipe.stepSections) || recipe.stepSections.length > 200) return false;
				for (let j = 0; j < recipe.stepSections.length; j += 1) {
					if (!isBoundedString(recipe.stepSections[j], 0, 100)) return false;
				}
			}
			const n = recipe.nutrition;
			if (
				!isPlainObject(n) ||
				!hasExactOptionalKeys(n, NUTRITION_REQ, EMPTY_KEYS, cleanProto) ||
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
			if (recipe.sourceName !== undefined && !isAlreadyTrimmedString(recipe.sourceName, 1, 200)) {
				return false;
			}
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
				for (let j = 0; j < recipe.importNotes.length; j += 1) {
					if (!isAlreadyTrimmedString(recipe.importNotes[j], 1, 300)) return false;
				}
			}
			if (recipe.nutritionStale !== undefined && typeof recipe.nutritionStale !== 'boolean') {
				return false;
			}
			if (recipe.rating !== undefined && !isBoundedNumber(recipe.rating, 0, 5)) return false;
			if (recipe.saved !== undefined && typeof recipe.saved !== 'boolean') return false;
			if (recipe.sampleSaved !== undefined && typeof recipe.sampleSaved !== 'boolean') return false;
			if (recipe.hidden !== undefined && typeof recipe.hidden !== 'boolean') return false;
		}
	}
	if (!Array.isArray(value.meals) || value.meals.length > 1_000) return false;
	for (let i = 0; i < value.meals.length; i += 1) {
		const meal = value.meals[i];
		if (
			!isPlainObject(meal) ||
			!hasExactOptionalKeys(meal, MEAL_REQ, MEAL_OPT, cleanProto) ||
			!isBoundedString(meal.id, 1, 100) ||
			!isBoundedString(meal.date, 0, 50) ||
			!isBoundedString(meal.slot, 0, 100) ||
			(meal.recipeId === undefined && meal.note === undefined) ||
			(meal.recipeId !== undefined && !isBoundedString(meal.recipeId, 1, 100)) ||
			(meal.recipeId !== undefined && meal.servings === undefined) ||
			(meal.servings !== undefined &&
				(!isBoundedNumber(meal.servings, 1, 10_000) || !Number.isInteger(meal.servings))) ||
			(meal.note !== undefined && !isAlreadyTrimmedString(meal.note, 1, MAX_MEAL_NOTE_LENGTH)) ||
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
					!hasExactOptionalKeys(ded, DED_REQ, EMPTY_KEYS, cleanProto) ||
					!isBoundedString(ded.pantryId, 1, 100) ||
					!isAlreadyTrimmedString(ded.name, 1, 200) ||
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
			!hasExactOptionalKeys(item, SHOPPING_REQ, SHOPPING_OPT, cleanProto) ||
			!isBoundedString(item.id, 1, 100) ||
			!isAlreadyTrimmedString(item.name, 1, 200) ||
			!isBoundedNumber(item.quantity, 0, 1_000_000) ||
			!isBoundedString(item.unit, 0, 40) ||
			typeof item.checked !== 'boolean' ||
			(item.category !== undefined && !isBoundedString(item.category, 0, 100)) ||
			(item.sourceKey !== undefined && !isBoundedString(item.sourceKey, 0, 200)) ||
			(item.requirementKey !== undefined && !isPrintableRequirementKey(item.requirementKey)) ||
			(item.requirementQuantity !== undefined &&
				!isBoundedNumber(item.requirementQuantity, 0, 10_000_000_000)) ||
			(item.customized !== undefined && typeof item.customized !== 'boolean') ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isBoundedNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0)) ||
			(item.restockUnit !== undefined && !isBoundedString(item.restockUnit, 0, 40)) ||
			(item.restockSample !== undefined && typeof item.restockSample !== 'boolean')
		) {
			return false;
		}
	}
	if (
		value.dismissedShopping !== undefined &&
		!isFastValidDismissedShopping(value.dismissedShopping)
	) {
		return false;
	}
	const prefs = value.preferences;
	if (
		!isPlainObject(prefs) ||
		!hasExactOptionalKeys(prefs, PREFS_REQ, PREFS_OPT, cleanProto) ||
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
			if (!isAlreadyTrimmedString(prefs.cuisines[i], 1, 80)) return false;
		}
	}
	if (prefs.reasoning !== undefined) {
		const r = prefs.reasoning;
		if (
			!isPlainObject(r) ||
			!hasExactOptionalKeys(r, EMPTY_KEYS, REASONING_OPT, cleanProto) ||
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
		if (cleanProto) {
			for (const k in prefs.ratings) {
				if (!isBoundedString(k, 1, 100) || !isBoundedNumber(prefs.ratings[k], 0, 5)) return false;
			}
		} else {
			for (const [k, v] of Object.entries(prefs.ratings)) {
				if (!isBoundedString(k, 1, 100) || !isBoundedNumber(v, 0, 5)) return false;
			}
		}
	}
	return true;
}

function cloneNormalizedState(state: AppState): AppState {
	return {
		pantry: state.pantry.map((item) => ({ ...item })),
		recipes: state.recipes.map((recipe) => ({
			...recipe,
			tags: recipe.tags.slice(),
			ingredients: recipe.ingredients.map((ing) => ({ ...ing })),
			steps: recipe.steps.slice(),
			...(recipe.stepSections !== undefined ? { stepSections: recipe.stepSections.slice() } : {}),
			nutrition: { ...recipe.nutrition },
			...(recipe.importNotes !== undefined ? { importNotes: recipe.importNotes.slice() } : {})
		})),
		meals: state.meals.map((meal) => ({
			...meal,
			...(meal.pantryDeductions !== undefined
				? { pantryDeductions: meal.pantryDeductions.map((ded) => ({ ...ded })) }
				: {})
		})),
		shopping: state.shopping.map((item) => ({ ...item })),
		...(state.dismissedShopping !== undefined
			? {
					dismissedShopping: Object.fromEntries(
						Object.entries(state.dismissedShopping).map(([scopeKey, entries]) => [
							scopeKey,
							{ ...entries }
						])
					)
				}
			: {}),
		preferences: {
			...state.preferences,
			...(state.preferences.cuisines !== undefined
				? { cuisines: state.preferences.cuisines.slice() }
				: {}),
			...(state.preferences.reasoning !== undefined
				? { reasoning: { ...state.preferences.reasoning } }
				: {}),
			...(state.preferences.ratings !== undefined
				? { ratings: { ...state.preferences.ratings } }
				: {})
		}
	};
}

export const validatedImmutableRecipes = new WeakSet<readonly unknown[]>();

export function isStrictlyNormalizedKitchenState(value: unknown): value is AppState {
	return !isKitchenValidationSpied() && isFastStrictlyNormalizedKitchenState(value);
}

const rawZodSafeParse = appStateSchema.safeParse.bind(appStateSchema);
appStateSchema.safeParse = ((value: unknown, params?: unknown) => {
	if (params === undefined && isFastStrictlyNormalizedKitchenState(value)) {
		return { success: true, data: cloneNormalizedState(value) } as ReturnType<
			typeof rawZodSafeParse
		>;
	}
	return rawZodSafeParse(value, params as never);
}) as typeof appStateSchema.safeParse;

const defaultAppStateSafeParse = appStateSchema.safeParse;

export function isKitchenValidationSpied(): boolean {
	return appStateSchema.safeParse !== defaultAppStateSafeParse;
}

export function isKitchenState(value: unknown): value is AppState {
	if (isKitchenValidationSpied()) {
		return appStateSchema.safeParse(value).success;
	}
	return isFastValidKitchenState(value) || rawZodSafeParse(value).success;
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

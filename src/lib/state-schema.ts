import { z } from 'zod';
import { HOST_CONNECTION_ID } from '#lib/ai-connections.ts';
import { COVER_PATH } from '#lib/cover-upload.ts';
import { MAX_RECIPES } from '#lib/recipe-collection.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	Preferences,
	Recipe,
	RecipeIngredient,
	ShoppingItem
} from '#lib/types.ts';

function normalizeZero(value: number): number {
	return Object.is(value, -0) ? 0 : value;
}

const URL_VALIDATION_CACHE_LIMIT = 512;
const publicHttpsUrlCache = new Map<string, boolean>();

function isPublicHttpsUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return true;
	const cached = publicHttpsUrlCache.get(trimmed);
	if (cached !== undefined) return cached;
	let valid = false;
	try {
		const url = new URL(trimmed);
		valid = url.protocol === 'https:' && !url.username && !url.password;
	} catch {
		valid = false;
	}
	if (publicHttpsUrlCache.size >= URL_VALIDATION_CACHE_LIMIT) {
		const oldestKey = publicHttpsUrlCache.keys().next().value;
		if (oldestKey !== undefined) publicHttpsUrlCache.delete(oldestKey);
	}
	publicHttpsUrlCache.set(trimmed, valid);
	return valid;
}

function isValidRecipeImage(value: string): boolean {
	const trimmed = value.trim();
	return !trimmed || COVER_PATH.test(trimmed) || isPublicHttpsUrl(trimmed);
}

const rawPublicUrlSchema = z
	.string()
	.max(4_000)
	.refine(isPublicHttpsUrl, 'Only public HTTPS URLs are allowed');

export const publicUrlSchema = rawPublicUrlSchema.transform((value) => value.trim());

const rawNutritionSchema = z.object({
	calories: z.number().min(0).max(1_000_000),
	fat: z.number().min(0).max(1_000_000),
	saturatedFat: z.number().min(0).max(1_000_000),
	sodium: z.number().min(0).max(1_000_000),
	carbs: z.number().min(0).max(1_000_000),
	fiber: z.number().min(0).max(1_000_000),
	sugar: z.number().min(0).max(1_000_000),
	protein: z.number().min(0).max(1_000_000)
});

function normalizeNutrition(nutrition: z.output<typeof rawNutritionSchema>): Recipe['nutrition'] {
	return {
		calories: normalizeZero(nutrition.calories),
		fat: normalizeZero(nutrition.fat),
		saturatedFat: normalizeZero(nutrition.saturatedFat),
		sodium: normalizeZero(nutrition.sodium),
		carbs: normalizeZero(nutrition.carbs),
		fiber: normalizeZero(nutrition.fiber),
		sugar: normalizeZero(nutrition.sugar),
		protein: normalizeZero(nutrition.protein)
	};
}

export const nutritionSchema = rawNutritionSchema.transform(normalizeNutrition);

function trimmedNonEmptyString(maxLength: number) {
	return z.string().refine((value) => {
		const len = value.trim().length;
		return len >= 1 && len <= maxLength;
	});
}

const rawRecipeIngredientSchema = z.object({
	name: trimmedNonEmptyString(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40)
});

function normalizeRecipeIngredient(
	ingredient: z.output<typeof rawRecipeIngredientSchema>
): RecipeIngredient {
	return {
		name: ingredient.name.trim(),
		quantity: normalizeZero(ingredient.quantity),
		unit: ingredient.unit
	};
}

export const recipeIngredientSchema =
	rawRecipeIngredientSchema.transform(normalizeRecipeIngredient);

const rawRecipeSchema = z.object({
	id: z.string().min(1).max(100),
	title: trimmedNonEmptyString(200),
	description: z.string().max(10_000),
	image: z
		.string()
		.max(4_000)
		.refine(isValidRecipeImage, 'Only public HTTPS URLs or recipe cover paths are allowed'),
	time: z.number().min(0).max(100_000),
	servings: z.number().min(1).max(10_000),
	difficulty: z.string().max(80),
	cuisine: z.string().max(100),
	tags: z.array(z.string().max(100)).max(100),
	ingredients: z.array(rawRecipeIngredientSchema).max(250),
	steps: z.array(z.string().max(10_000)).max(200),
	nutrition: rawNutritionSchema,
	source: rawPublicUrlSchema.optional(),
	sourceName: z
		.string()
		.max(1_000)
		.refine((value) => value.trim().length <= 200)
		.optional(),
	provenance: z.enum(['web-import', 'ai-generated', 'manual']).optional(),
	importNotes: z.array(trimmedNonEmptyString(300)).max(30).optional(),
	nutritionStale: z.boolean().optional(),
	rating: z.number().min(0).max(5).optional(),
	saved: z.boolean().optional(),
	sampleSaved: z.boolean().optional(),
	hidden: z.boolean().optional()
});

function normalizeRecipe(raw: z.output<typeof rawRecipeSchema>): Recipe {
	const source = raw.source?.trim() || undefined;
	const sourceName = raw.sourceName?.trim() || undefined;
	return {
		id: raw.id,
		title: raw.title.trim(),
		description: raw.description,
		image: raw.image.trim(),
		time: normalizeZero(raw.time),
		servings: normalizeZero(raw.servings),
		difficulty: raw.difficulty,
		cuisine: raw.cuisine,
		tags: raw.tags,
		ingredients: raw.ingredients.map(normalizeRecipeIngredient),
		steps: raw.steps,
		nutrition: normalizeNutrition(raw.nutrition),
		...(source !== undefined ? { source } : {}),
		...(sourceName !== undefined ? { sourceName } : {}),
		...(raw.provenance !== undefined ? { provenance: raw.provenance } : {}),
		...(raw.importNotes !== undefined
			? { importNotes: raw.importNotes.map((note) => note.trim()) }
			: {}),
		...(raw.nutritionStale !== undefined ? { nutritionStale: raw.nutritionStale } : {}),
		...(raw.rating !== undefined ? { rating: normalizeZero(raw.rating) } : {}),
		...(raw.saved !== undefined ? { saved: raw.saved } : {}),
		...(raw.sampleSaved !== undefined ? { sampleSaved: raw.sampleSaved } : {}),
		...(raw.hidden !== undefined ? { hidden: raw.hidden } : {})
	};
}

export const recipeSchema = rawRecipeSchema.transform((recipe) => normalizeRecipe(recipe));

export const preferencesSchema = z
	.object({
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
	})
	.transform((raw): Preferences => {
		const theme = raw.theme.trim() || 'nosh';
		const rawChatgptAccountId = raw.chatgptAccountId?.trim() || undefined;
		const isHostAccount = rawChatgptAccountId === HOST_CONNECTION_ID;
		const chatgptAccountId = isHostAccount ? undefined : rawChatgptAccountId;
		const model = isHostAccount && raw.provider === 'chatgpt' ? '' : raw.model;

		let reasoning: Preferences['reasoning'] | undefined;
		if (raw.reasoning) {
			const { effort, enabled, budgetTokens } = raw.reasoning;
			if (effort !== undefined || enabled !== undefined || budgetTokens !== undefined) {
				reasoning = {
					...(effort !== undefined ? { effort } : {}),
					...(enabled !== undefined ? { enabled } : {}),
					...(budgetTokens !== undefined ? { budgetTokens: normalizeZero(budgetTokens) } : {})
				};
			}
		}

		let ratings: Record<string, number> | undefined;
		if (raw.ratings !== undefined) {
			ratings = {};
			for (const [key, score] of Object.entries(raw.ratings)) {
				ratings[key] = normalizeZero(score);
			}
		}

		return {
			diet: raw.diet,
			allergies: raw.allergies,
			maxTime: normalizeZero(raw.maxTime),
			complexity: raw.complexity,
			...(raw.cuisines !== undefined ? { cuisines: raw.cuisines } : {}),
			...(raw.onboardingStatus !== undefined ? { onboardingStatus: raw.onboardingStatus } : {}),
			theme,
			dark: raw.dark,
			provider: raw.provider,
			model,
			...(reasoning !== undefined ? { reasoning } : {}),
			...(chatgptAccountId !== undefined ? { chatgptAccountId } : {}),
			...(raw.usePersonalAI !== undefined ? { usePersonalAI: raw.usePersonalAI } : {}),
			...(ratings !== undefined ? { ratings } : {})
		};
	});

const rawPantryItemSchema = z.object({
	id: z.string().min(1).max(100),
	name: z.string().trim().min(1).max(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40),
	category: z.string().max(100),
	expires: z.string().max(50).optional(),
	sample: z.boolean().optional(),
	restockQuantity: z.number().positive().max(1_000_000).optional()
});

const rawMealSchema = z.object({
	id: z.string().min(1).max(100),
	date: z.string().max(50),
	slot: z.string().max(100),
	recipeId: z.string().max(100),
	servings: z.number().min(1).max(10_000),
	completedAt: z.string().max(50).optional(),
	leftoverServings: z.number().min(0).max(10_000).optional(),
	sample: z.boolean().optional()
});

const rawShoppingItemSchema = z.object({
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
});

function reportDuplicateEntityIds(
	items: ReadonlyArray<{ id: string }>,
	collection: 'pantry' | 'recipes' | 'meals' | 'shopping',
	ctx: z.RefinementCtx
): void {
	const seen = new Set<string>();
	for (let index = 0; index < items.length; index += 1) {
		const { id } = items[index];
		if (seen.has(id)) {
			ctx.addIssue({
				code: 'custom',
				path: [collection, index, 'id'],
				message: `Duplicate ${collection} id "${id}".`
			});
		} else {
			seen.add(id);
		}
	}
}

export const appStateSchema = z
	.object({
		pantry: z.array(rawPantryItemSchema).max(1_000),
		recipes: z.array(rawRecipeSchema).max(MAX_RECIPES),
		meals: z.array(rawMealSchema).max(1_000),
		shopping: z.array(rawShoppingItemSchema).max(1_000),
		preferences: preferencesSchema
	})
	.superRefine((raw, ctx) => {
		reportDuplicateEntityIds(raw.pantry, 'pantry', ctx);
		reportDuplicateEntityIds(raw.recipes, 'recipes', ctx);
		reportDuplicateEntityIds(raw.meals, 'meals', ctx);
		reportDuplicateEntityIds(raw.shopping, 'shopping', ctx);
	})
	.transform((raw): AppState => {
		const pantry: Ingredient[] = raw.pantry.map((item) => {
			const expires = item.expires?.trim() || undefined;
			const restockQuantity =
				item.restockQuantity !== undefined ? normalizeZero(item.restockQuantity) : undefined;
			return {
				id: item.id,
				name: item.name,
				quantity: normalizeZero(item.quantity),
				unit: item.unit.trim() || 'piece',
				category: item.category.trim() || 'Pantry',
				...(expires !== undefined ? { expires } : {}),
				...(item.sample !== undefined ? { sample: item.sample } : {}),
				...(restockQuantity !== undefined ? { restockQuantity } : {})
			};
		});

		const recipes: Recipe[] = raw.recipes.map((recipe) => normalizeRecipe(recipe));

		const meals: Meal[] = raw.meals.map((meal) => {
			const completedAt = meal.completedAt?.trim() || undefined;
			return {
				id: meal.id,
				date: meal.date,
				slot: meal.slot,
				recipeId: meal.recipeId,
				servings: normalizeZero(meal.servings),
				...(completedAt !== undefined ? { completedAt } : {}),
				...(meal.leftoverServings !== undefined
					? { leftoverServings: normalizeZero(meal.leftoverServings) }
					: {}),
				...(meal.sample !== undefined ? { sample: meal.sample } : {})
			};
		});

		const shopping: ShoppingItem[] = raw.shopping.map((item) => {
			const category = item.category?.trim() || undefined;
			const sourceKey = item.sourceKey?.trim() ? item.sourceKey : undefined;
			const restockQuantity =
				item.restockQuantity !== undefined ? normalizeZero(item.restockQuantity) : undefined;
			const restockUnit =
				restockQuantity !== undefined ? item.restockUnit?.trim() || undefined : undefined;
			const restockSample = restockQuantity !== undefined ? item.restockSample : undefined;
			return {
				id: item.id,
				name: item.name,
				quantity: normalizeZero(item.quantity),
				unit: item.unit.trim() || 'piece',
				checked: item.checked,
				...(category !== undefined ? { category } : {}),
				...(sourceKey !== undefined ? { sourceKey } : {}),
				...(item.sample !== undefined ? { sample: item.sample } : {}),
				...(restockQuantity !== undefined ? { restockQuantity } : {}),
				...(restockUnit !== undefined ? { restockUnit } : {}),
				...(restockSample !== undefined ? { restockSample } : {})
			};
		});

		return {
			pantry,
			recipes,
			meals,
			shopping,
			preferences: raw.preferences
		};
	});

export function isCanonicallyEqual(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (typeof left !== typeof right || left === null || right === null) return false;
	if (Array.isArray(left) || Array.isArray(right)) {
		if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
		for (let index = 0; index < left.length; index += 1) {
			if (!isCanonicallyEqual(left[index], right[index])) return false;
		}
		return true;
	}
	if (typeof left === 'object' && typeof right === 'object') {
		const leftRecord = left as Record<string, unknown>;
		const rightRecord = right as Record<string, unknown>;
		const leftKeys = Object.keys(leftRecord);
		const rightKeys = Object.keys(rightRecord);
		if (leftKeys.length !== rightKeys.length) return false;
		let deferredLargeArrays: string[] | null = null;
		for (let index = 0; index < leftKeys.length; index += 1) {
			const key = leftKeys[index];
			if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
			const lv = leftRecord[key];
			const rv = rightRecord[key];
			if (Object.is(lv, rv)) continue;
			if (lv === null || rv === null || typeof lv !== 'object' || typeof rv !== 'object') {
				return false;
			}
			if (Array.isArray(lv) || Array.isArray(rv)) {
				if (!Array.isArray(lv) || !Array.isArray(rv) || lv.length !== rv.length) return false;
				if (lv.length > 8) {
					deferredLargeArrays ??= [];
					deferredLargeArrays.push(key);
					continue;
				}
			}
			if (!isCanonicallyEqual(lv, rv)) return false;
		}
		if (deferredLargeArrays) {
			for (let index = 0; index < deferredLargeArrays.length; index += 1) {
				const key = deferredLargeArrays[index];
				if (!isCanonicallyEqual(leftRecord[key], rightRecord[key])) return false;
			}
		}
		return true;
	}
	return false;
}

export function validateKitchenState(value: unknown): AppState | null {
	const parsed = appStateSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

export function isKitchenState(value: unknown): value is AppState {
	const validated = validateKitchenState(value);
	return validated !== null && isCanonicallyEqual(validated, value);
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

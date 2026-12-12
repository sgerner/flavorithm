import { z } from 'zod';
import { HOST_CONNECTION_ID } from '#lib/ai-connections.ts';
import { COVER_PATH, MAX_RECIPES } from '#lib/domain.ts';
import {
	MAX_SERVINGS,
	MIN_SERVINGS,
	isHttpsUrl,
	MAX_PINNED_TAG_LENGTH,
	MAX_SAVED_FILTER_CUISINE_LENGTH,
	MAX_SAVED_FILTER_NAME_LENGTH,
	MAX_SAVED_FILTER_QUERY_LENGTH,
	MAX_SAVED_FILTER_TAGS,
	MAX_SAVED_FILTERS,
	normalizePinnedTags,
	normalizeRecipeTagLabel,
	normalizeRecipeTagMatchKey,
	normalizeSavedFilterName,
	normalizeSavedRecipeFilters,
	SAVED_FILTER_COOK_STATUSES,
	SAVED_FILTER_MAX_TIMES,
	SAVED_FILTER_PRESETS,
	SAVED_FILTER_RATINGS
} from '#lib/recipe-draft.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	MealMenu,
	MenuEntry,
	PantryDeduction,
	Preferences,
	Recipe,
	RecipeIngredient,
	SavedRecipeFilter,
	ShoppingItem
} from '#lib/types.ts';

function normalizeZero(value: number): number {
	return Object.is(value, -0) ? 0 : value;
}

const URL_VALIDATION_CACHE_LIMIT = 1_024;
const publicHttpsUrlCache = new Map<string, boolean>();

function isPublicHttpsUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return true;
	const cached = publicHttpsUrlCache.get(trimmed);
	if (cached !== undefined) return cached;
	const valid = isHttpsUrl(trimmed, { requirePublicHost: false });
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
	unit: z.string().max(40),
	note: z.string().max(200).optional(),
	section: z.string().max(100).optional()
});

function normalizeRecipeIngredient(
	ingredient: z.output<typeof rawRecipeIngredientSchema>
): RecipeIngredient {
	return {
		name: ingredient.name.trim(),
		quantity: normalizeZero(ingredient.quantity),
		unit: ingredient.unit,
		...(ingredient.note !== undefined ? { note: ingredient.note } : {}),
		...(ingredient.section !== undefined ? { section: ingredient.section } : {})
	};
}

export const recipeIngredientSchema =
	rawRecipeIngredientSchema.transform(normalizeRecipeIngredient);

const rawRecipeSchema = z
	.object({
		id: z.string().min(1).max(100),
		title: trimmedNonEmptyString(200),
		description: z.string().max(10_000),
		image: z
			.string()
			.max(4_000)
			.refine(isValidRecipeImage, 'Only public HTTPS URLs or recipe cover paths are allowed'),
		time: z.number().min(0).max(100_000),
		prepTime: z.number().int().min(0).max(100_000).optional(),
		cookTime: z.number().int().min(0).max(100_000).optional(),
		servings: z.number().min(MIN_SERVINGS).max(MAX_SERVINGS),
		difficulty: z.string().max(80),
		cuisine: z.string().max(100),
		tags: z.array(z.string().max(100)).max(100),
		ingredients: z.array(rawRecipeIngredientSchema).max(250),
		steps: z.array(z.string().max(10_000)).max(200),
		stepSections: z.array(z.string().max(100)).max(200).optional(),
		nutrition: rawNutritionSchema,
		source: rawPublicUrlSchema.optional(),
		sourceName: trimmedNonEmptyString(200).optional(),
		provenance: z.enum(['web-import', 'ai-generated', 'manual']).optional(),
		importNotes: z.array(trimmedNonEmptyString(300)).max(30).optional(),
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

function normalizeRecipe(raw: z.output<typeof rawRecipeSchema>): Recipe {
	const source = raw.source?.trim() || undefined;
	const sourceName = raw.sourceName?.trim() || undefined;
	return {
		id: raw.id,
		title: raw.title.trim(),
		description: raw.description,
		image: raw.image.trim(),
		time: normalizeZero(raw.time),
		...(raw.prepTime !== undefined ? { prepTime: raw.prepTime } : {}),
		...(raw.cookTime !== undefined ? { cookTime: raw.cookTime } : {}),
		servings: normalizeZero(raw.servings),
		difficulty: raw.difficulty,
		cuisine: raw.cuisine,
		tags: raw.tags,
		ingredients: raw.ingredients.map(normalizeRecipeIngredient),
		steps: raw.steps,
		...(raw.stepSections !== undefined ? { stepSections: raw.stepSections.slice() } : {}),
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

const rawSavedRecipeFilterSchema = z.object({
	id: z
		.string()
		.min(1)
		.max(100)
		.refine((value) => value.trim().length > 0, 'Saved filter id must not be blank'),
	name: z.string().trim().min(1).max(MAX_SAVED_FILTER_NAME_LENGTH),
	query: z.string().max(MAX_SAVED_FILTER_QUERY_LENGTH).optional(),
	tags: z
		.array(z.string().trim().min(1).max(MAX_PINNED_TAG_LENGTH))
		.max(MAX_SAVED_FILTER_TAGS)
		.optional(),
	cuisine: z.string().trim().max(MAX_SAVED_FILTER_CUISINE_LENGTH).optional(),
	ratingFilter: z.enum(SAVED_FILTER_RATINGS).optional(),
	maxTime: z
		.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60), z.literal(120), z.null()])
		.optional(),
	pantryOnly: z.boolean().optional(),
	presets: z.array(z.enum(SAVED_FILTER_PRESETS)).max(SAVED_FILTER_PRESETS.length).optional(),
	cookStatus: z.enum(SAVED_FILTER_COOK_STATUSES).optional(),
	hideConflictingRecipes: z.boolean().optional()
});

export const preferencesSchema = z
	.object({
		diet: z.string().max(200),
		allergies: z.string().max(2_000),
		maxTime: z.number().min(0).max(100_000),
		complexity: z.string().max(100),
		cuisines: z.array(z.string().trim().min(1).max(80)).max(8).optional(),
		pinnedTags: z.array(z.string().trim().min(1).max(60)).max(24).optional(),
		savedFilters: z
			.array(rawSavedRecipeFilterSchema)
			.max(MAX_SAVED_FILTERS)
			.refine(
				(items) => new Set(items.map((item) => item.id)).size === items.length,
				'Duplicate saved filter id'
			)
			.optional(),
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
			ratings = Object.fromEntries(
				Object.entries(raw.ratings)
					.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
					.map(([key, score]) => [key, normalizeZero(score)])
			);
		}

		const pinnedTags = normalizePinnedTags(raw.pinnedTags);
		const savedFilters = normalizeSavedRecipeFilters(raw.savedFilters);

		return {
			diet: raw.diet,
			allergies: raw.allergies,
			maxTime: normalizeZero(raw.maxTime),
			complexity: raw.complexity,
			...(raw.cuisines !== undefined ? { cuisines: raw.cuisines } : {}),
			...(pinnedTags !== undefined ? { pinnedTags } : {}),
			...(savedFilters !== undefined ? { savedFilters } : {}),
			...(raw.onboardingStatus !== undefined ? { onboardingStatus: raw.onboardingStatus } : {}),
			theme,
			dark: raw.dark,
			provider: raw.provider,
			model,
			...(reasoning !== undefined ? { reasoning } : {}),
			...(ratings !== undefined ? { ratings } : {}),
			...(chatgptAccountId !== undefined ? { chatgptAccountId } : {}),
			...(raw.usePersonalAI !== undefined ? { usePersonalAI: raw.usePersonalAI } : {})
		};
	});

const rawPantryItemSchema = z.object({
	id: z.string().min(1).max(100),
	name: z.string().trim().min(1).max(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40),
	category: z.string().max(100),
	location: z.string().max(100).optional(),
	expires: z.string().max(50).optional(),
	sample: z.boolean().optional(),
	restockQuantity: z.number().positive().max(1_000_000).optional(),
	minQuantity: z.number().positive().max(1_000_000).optional()
});

const rawPantryDeductionSchema = z.object({
	pantryId: z.string().min(1).max(100),
	name: trimmedNonEmptyString(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40),
	category: z.string().max(100).optional(),
	location: z.string().max(100).optional(),
	expires: z.string().max(50).optional(),
	minQuantity: z.number().positive().max(1_000_000).optional()
});

const rawShoppingItemSchema = z.object({
	id: z.string().min(1).max(100),
	name: z.string().trim().min(1).max(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40),
	checked: z.boolean(),
	note: z.string().max(200).optional(),
	store: z.string().max(80).optional(),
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
});

const rawRetiredShoppingItemSchema = rawShoppingItemSchema.extend({
	checked: z.literal(true)
});

export const MAX_MEAL_NOTE_LENGTH = 200;
export const MAX_MENUS = 50;
export const MAX_MENU_ITEMS = 42;
export const MAX_MENU_NAME_LENGTH = 100;

const rawMenuEntrySchema = z
	.object({
		dayOffset: z.number().int().min(0).max(6),
		slot: z.string().trim().min(1).max(100),
		recipeId: z.string().min(1).max(100).optional(),
		servings: z.number().min(MIN_SERVINGS).max(MAX_SERVINGS).optional(),
		note: z.string().trim().min(1).max(MAX_MEAL_NOTE_LENGTH).optional()
	})
	.superRefine((entry, ctx) => {
		if (!entry.recipeId && !entry.note) {
			ctx.addIssue({
				code: 'custom',
				path: ['note'],
				message: 'Menu entry requires a recipe or note.'
			});
		}
		if (entry.recipeId !== undefined && entry.servings === undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['servings'],
				message: 'Recipe menu entries require servings.'
			});
		}
	});

const rawMenuSchema = z.object({
	id: z.string().min(1).max(100),
	name: z.string().trim().min(1).max(MAX_MENU_NAME_LENGTH),
	days: z.number().int().min(1).max(7),
	items: z.array(rawMenuEntrySchema).min(1).max(MAX_MENU_ITEMS)
});

const rawMealSchema = z
	.object({
		id: z.string().min(1).max(100),
		date: z.string().max(50),
		slot: z.string().max(100),
		recipeId: z.string().min(1).max(100).optional(),
		servings: z.number().min(MIN_SERVINGS).max(MAX_SERVINGS).optional(),
		note: z.string().trim().min(1).max(MAX_MEAL_NOTE_LENGTH).optional(),
		completedAt: z.string().max(50).optional(),
		leftoverServings: z.number().min(0).max(10_000).optional(),
		pantryDeductions: z.array(rawPantryDeductionSchema).max(250).optional(),
		retiredShopping: z.array(rawRetiredShoppingItemSchema).max(1_000).optional(),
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
				message: 'Recipe meals require servings.'
			});
		}
		if (meal.retiredShopping) {
			const seen = new Set<string>();
			for (let index = 0; index < meal.retiredShopping.length; index += 1) {
				const { id } = meal.retiredShopping[index];
				if (seen.has(id)) {
					ctx.addIssue({
						code: 'custom',
						path: ['retiredShopping', index, 'id'],
						message: `Duplicate retiredShopping id "${id}".`
					});
				} else {
					seen.add(id);
				}
			}
		}
	});

function reportDuplicateEntityIds(
	items: ReadonlyArray<{ id: string }>,
	collection: 'pantry' | 'recipes' | 'meals' | 'shopping' | 'menus',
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
		dismissedShopping: z
			.record(z.string().min(1).max(200), z.record(z.string().min(1).max(260), z.boolean()))
			.refine((scopes) => Object.keys(scopes).length <= 200)
			.refine((scopes) =>
				Object.values(scopes).every((entries) => Object.keys(entries).length <= 1_000)
			)
			.optional(),
		menus: z.array(rawMenuSchema).max(MAX_MENUS).optional(),
		preferences: preferencesSchema
	})
	.superRefine((raw, ctx) => {
		reportDuplicateEntityIds(raw.pantry, 'pantry', ctx);
		reportDuplicateEntityIds(raw.recipes, 'recipes', ctx);
		reportDuplicateEntityIds(raw.meals, 'meals', ctx);
		reportDuplicateEntityIds(raw.shopping, 'shopping', ctx);
		if (raw.menus) {
			reportDuplicateEntityIds(raw.menus, 'menus', ctx);
		}
	})
	.transform((raw): AppState => {
		const pantry: Ingredient[] = raw.pantry.map((item) => {
			const location = item.location?.trim() || undefined;
			const expires = item.expires?.trim() || undefined;
			const restockQuantity =
				item.restockQuantity !== undefined ? normalizeZero(item.restockQuantity) : undefined;
			const minQuantity =
				item.minQuantity !== undefined ? normalizeZero(item.minQuantity) : undefined;
			return {
				id: item.id,
				name: item.name,
				quantity: normalizeZero(item.quantity),
				unit: item.unit.trim() || 'piece',
				category: item.category.trim() || 'Pantry',
				...(location !== undefined ? { location } : {}),
				...(expires !== undefined ? { expires } : {}),
				...(item.sample !== undefined ? { sample: item.sample } : {}),
				...(restockQuantity !== undefined ? { restockQuantity } : {}),
				...(minQuantity !== undefined ? { minQuantity } : {})
			};
		});

		const recipes: Recipe[] = raw.recipes.map((recipe) => normalizeRecipe(recipe));

		const normalizeRawShoppingItem = (
			item: z.infer<typeof rawShoppingItemSchema>
		): ShoppingItem => {
			const note = item.note?.trim() || undefined;
			const store = item.store?.trim() || undefined;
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
				...(note !== undefined ? { note } : {}),
				...(store !== undefined ? { store } : {}),
				...(category !== undefined ? { category } : {}),
				...(sourceKey !== undefined ? { sourceKey } : {}),
				...(item.sample !== undefined ? { sample: item.sample } : {}),
				...(restockQuantity !== undefined ? { restockQuantity } : {}),
				...(restockUnit !== undefined ? { restockUnit } : {}),
				...(restockSample !== undefined ? { restockSample } : {}),
				...(item.requirementKey !== undefined ? { requirementKey: item.requirementKey } : {}),
				...(item.requirementQuantity !== undefined
					? { requirementQuantity: normalizeZero(item.requirementQuantity) }
					: {}),
				...(item.customized !== undefined ? { customized: item.customized } : {})
			};
		};

		const meals: Meal[] = raw.meals.map((meal) => {
			const completedAt = meal.completedAt?.trim() || undefined;
			const pantryDeductions: PantryDeduction[] | undefined =
				completedAt !== undefined && meal.pantryDeductions?.length
					? meal.pantryDeductions.map((ded) => {
							const category = ded.category?.trim() || undefined;
							const location = ded.location?.trim() || undefined;
							const expires = ded.expires?.trim() || undefined;
							const minQuantity =
								ded.minQuantity !== undefined ? normalizeZero(ded.minQuantity) : undefined;
							return {
								pantryId: ded.pantryId,
								name: ded.name.trim(),
								quantity: normalizeZero(ded.quantity),
								unit: ded.unit,
								...(category !== undefined ? { category } : {}),
								...(location !== undefined ? { location } : {}),
								...(expires !== undefined ? { expires } : {}),
								...(minQuantity !== undefined ? { minQuantity } : {})
							};
						})
					: undefined;
			const retiredShopping: ShoppingItem[] | undefined =
				completedAt !== undefined && meal.retiredShopping?.length
					? meal.retiredShopping.map((item) => normalizeRawShoppingItem(item))
					: undefined;
			return {
				id: meal.id,
				date: meal.date,
				slot: meal.slot,
				...(meal.recipeId !== undefined ? { recipeId: meal.recipeId } : {}),
				...(meal.servings !== undefined ? { servings: normalizeZero(meal.servings) } : {}),
				...(meal.note !== undefined ? { note: meal.note } : {}),
				...(completedAt !== undefined ? { completedAt } : {}),
				...(meal.leftoverServings !== undefined
					? { leftoverServings: normalizeZero(meal.leftoverServings) }
					: {}),
				...(pantryDeductions !== undefined ? { pantryDeductions } : {}),
				...(retiredShopping !== undefined ? { retiredShopping } : {}),
				...(meal.sample !== undefined ? { sample: meal.sample } : {})
			};
		});

		const shopping: ShoppingItem[] = raw.shopping.map((item) => normalizeRawShoppingItem(item));

		const menus: MealMenu[] | undefined = raw.menus
			? raw.menus.map((menu) => ({
					id: menu.id,
					name: menu.name,
					days: normalizeZero(menu.days),
					items: menu.items.map((entry) => ({
						dayOffset: normalizeZero(entry.dayOffset),
						slot: entry.slot,
						...(entry.recipeId !== undefined ? { recipeId: entry.recipeId } : {}),
						...(entry.servings !== undefined ? { servings: normalizeZero(entry.servings) } : {}),
						...(entry.note !== undefined ? { note: entry.note } : {})
					}))
				}))
			: undefined;

		return {
			pantry,
			recipes,
			meals,
			shopping,
			...(raw.dismissedShopping !== undefined
				? {
						dismissedShopping: Object.fromEntries(
							Object.entries(raw.dismissedShopping).map(([scope, entries]) => [
								scope,
								{ ...entries }
							])
						)
					}
				: {}),
			...(menus !== undefined ? { menus } : {}),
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

const REASONING_EFFORT_RE = /^[a-z_]{1,24}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function isBoundedString(value: unknown, min: number, max: number): value is string {
	return typeof value === 'string' && value.length >= min && value.length <= max;
}

function isAlreadyTrimmedString(value: unknown, min: number, max: number): value is string {
	return (
		typeof value === 'string' &&
		value.length >= min &&
		value.length <= max &&
		value.trim() === value
	);
}

function isCanonicalNumber(value: unknown, min: number, max: number): value is number {
	return (
		typeof value === 'number' &&
		Number.isFinite(value) &&
		!Object.is(value, -0) &&
		value >= min &&
		value <= max
	);
}

function isCanonicalRecipeImage(value: unknown): value is string {
	if (typeof value !== 'string' || value.length > 4_000 || value.trim() !== value) return false;
	return value === '' || COVER_PATH.test(value) || isPublicHttpsUrl(value);
}

function isCanonicalPublicUrl(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length >= 1 &&
		value.length <= 4_000 &&
		value.trim() === value &&
		isPublicHttpsUrl(value)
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

function hasUniqueEntityIds(items: ReadonlyArray<{ id: string }>): boolean {
	const len = items.length;
	if (len <= 1) return true;
	if (len <= 8) {
		for (let i = 1; i < len; i += 1) {
			const id = items[i].id;
			for (let j = 0; j < i; j += 1) {
				if (items[j].id === id) return false;
			}
		}
		return true;
	}
	const seen = new Set<string>();
	for (let i = 0; i < len; i += 1) {
		const { id } = items[i];
		if (seen.has(id)) return false;
		seen.add(id);
	}
	return true;
}

const ROOT_KEYS = ['pantry', 'recipes', 'meals', 'shopping', 'preferences'] as const;
const ROOT_OPT = ['dismissedShopping', 'menus'] as const;
const MENU_REQ = ['id', 'name', 'days', 'items'] as const;
const MENU_ITEM_REQ = ['dayOffset', 'slot'] as const;
const MENU_ITEM_OPT = ['recipeId', 'servings', 'note'] as const;
const PANTRY_REQ = ['id', 'name', 'quantity', 'unit', 'category'] as const;
const PANTRY_OPT = ['location', 'expires', 'sample', 'restockQuantity', 'minQuantity'] as const;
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
	'retiredShopping',
	'sample'
] as const;
const DED_REQ = ['pantryId', 'name', 'quantity', 'unit'] as const;
const DED_OPT = ['category', 'location', 'expires', 'minQuantity'] as const;
const SHOPPING_REQ = ['id', 'name', 'quantity', 'unit', 'checked'] as const;
const SHOPPING_OPT = [
	'note',
	'store',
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
	'pinnedTags',
	'savedFilters',
	'onboardingStatus',
	'reasoning',
	'chatgptAccountId',
	'usePersonalAI',
	'ratings'
] as const;
const SAVED_FILTER_REQ = ['id', 'name'] as const;
const SAVED_FILTER_OPT = [
	'query',
	'tags',
	'cuisine',
	'ratingFilter',
	'maxTime',
	'pantryOnly',
	'presets',
	'cookStatus',
	'hideConflictingRecipes'
] as const;
const REASONING_OPT = ['effort', 'enabled', 'budgetTokens'] as const;
const EMPTY_KEYS = [] as const;

type RequiredKeysOf<T> = {
	[K in keyof T]-?: Record<never, never> extends Pick<T, K> ? never : K;
}[keyof T];

type OptionalKeysOf<T> = {
	[K in keyof T]-?: Record<never, never> extends Pick<T, K> ? K : never;
}[keyof T];

type AssertExactKeys<Expected, Actual> = [Expected] extends [Actual]
	? [Actual] extends [Expected]
		? true
		: { expected: Expected; actual: Actual }
	: { expected: Expected; actual: Actual };

type AssertTrue<T extends true> = T;

export type _StateSchemaKeyParity = [
	AssertTrue<AssertExactKeys<RequiredKeysOf<AppState>, (typeof ROOT_KEYS)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<AppState>, (typeof ROOT_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<Ingredient>, (typeof PANTRY_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<Ingredient>, (typeof PANTRY_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<Recipe>, (typeof RECIPE_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<Recipe>, (typeof RECIPE_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<RecipeIngredient>, (typeof ING_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<RecipeIngredient>, (typeof ING_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<Recipe['nutrition']>, (typeof NUTRITION_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<Recipe['nutrition']>, (typeof EMPTY_KEYS)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<Meal>, (typeof MEAL_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<Meal>, (typeof MEAL_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<PantryDeduction>, (typeof DED_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<PantryDeduction>, (typeof DED_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<ShoppingItem>, (typeof SHOPPING_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<ShoppingItem>, (typeof SHOPPING_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<MealMenu>, (typeof MENU_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<MealMenu>, (typeof EMPTY_KEYS)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<MenuEntry>, (typeof MENU_ITEM_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<MenuEntry>, (typeof MENU_ITEM_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<Preferences>, (typeof PREFS_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<Preferences>, (typeof PREFS_OPT)[number]>>,
	AssertTrue<AssertExactKeys<RequiredKeysOf<SavedRecipeFilter>, (typeof SAVED_FILTER_REQ)[number]>>,
	AssertTrue<AssertExactKeys<OptionalKeysOf<SavedRecipeFilter>, (typeof SAVED_FILTER_OPT)[number]>>,
	AssertTrue<
		AssertExactKeys<
			RequiredKeysOf<NonNullable<Preferences['reasoning']>>,
			(typeof EMPTY_KEYS)[number]
		>
	>,
	AssertTrue<
		AssertExactKeys<
			OptionalKeysOf<NonNullable<Preferences['reasoning']>>,
			(typeof REASONING_OPT)[number]
		>
	>
];

function isFastNormalizedShoppingItem(item: unknown, cleanProto: boolean): item is ShoppingItem {
	return !(
		!isPlainObject(item) ||
		!hasExactOptionalKeys(item, SHOPPING_REQ, SHOPPING_OPT, cleanProto) ||
		!isBoundedString(item.id, 1, 100) ||
		!isAlreadyTrimmedString(item.name, 1, 200) ||
		!isCanonicalNumber(item.quantity, 0, 1_000_000) ||
		!isAlreadyTrimmedString(item.unit, 1, 40) ||
		typeof item.checked !== 'boolean' ||
		(item.note !== undefined && !isAlreadyTrimmedString(item.note, 1, 200)) ||
		(item.store !== undefined && !isAlreadyTrimmedString(item.store, 1, 80)) ||
		(item.category !== undefined && !isAlreadyTrimmedString(item.category, 1, 100)) ||
		(item.sourceKey !== undefined &&
			!(isBoundedString(item.sourceKey, 1, 200) && item.sourceKey.trim().length > 0)) ||
		(item.requirementKey !== undefined &&
			(!isBoundedString(item.requirementKey, 1, 260) ||
				/[\u0000-\u001f\u007f-\u009f]/.test(item.requirementKey))) ||
		(item.requirementQuantity !== undefined &&
			!isCanonicalNumber(item.requirementQuantity, 0, 10_000_000_000)) ||
		(item.customized !== undefined && typeof item.customized !== 'boolean') ||
		(item.sample !== undefined && typeof item.sample !== 'boolean') ||
		(item.restockQuantity !== undefined &&
			!(isCanonicalNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0)) ||
		(item.restockUnit !== undefined &&
			(item.restockQuantity === undefined || !isAlreadyTrimmedString(item.restockUnit, 1, 40))) ||
		(item.restockSample !== undefined &&
			(item.restockQuantity === undefined || typeof item.restockSample !== 'boolean'))
	);
}

function isFastStrictlyNormalizedKitchenState(value: unknown): value is AppState {
	const cleanProto = isObjectPrototypeClean();
	if (!isPlainObject(value) || !hasExactOptionalKeys(value, ROOT_KEYS, ROOT_OPT, cleanProto))
		return false;
	if (value.dismissedShopping !== undefined) {
		const scopes = value.dismissedShopping;
		if (!isPlainObject(scopes) || Object.keys(scopes).length > 200) return false;
		for (const [scope, entries] of Object.entries(scopes)) {
			if (!isBoundedString(scope, 1, 200) || !isPlainObject(entries)) return false;
			const keys = Object.keys(entries);
			if (keys.length > 1_000) return false;
			for (const key of keys) {
				if (!isBoundedString(key, 1, 260) || typeof entries[key] !== 'boolean') return false;
			}
		}
	}
	if (!Array.isArray(value.pantry) || value.pantry.length > 1_000) return false;
	for (let i = 0; i < value.pantry.length; i += 1) {
		const item = value.pantry[i];
		if (
			!isPlainObject(item) ||
			!hasExactOptionalKeys(item, PANTRY_REQ, PANTRY_OPT, cleanProto) ||
			!isBoundedString(item.id, 1, 100) ||
			!isAlreadyTrimmedString(item.name, 1, 200) ||
			!isCanonicalNumber(item.quantity, 0, 1_000_000) ||
			!isAlreadyTrimmedString(item.unit, 1, 40) ||
			!isAlreadyTrimmedString(item.category, 1, 100) ||
			(item.location !== undefined && !isAlreadyTrimmedString(item.location, 1, 100)) ||
			(item.expires !== undefined && !isAlreadyTrimmedString(item.expires, 1, 50)) ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isCanonicalNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0)) ||
			(item.minQuantity !== undefined &&
				!(isCanonicalNumber(item.minQuantity, 0, 1_000_000) && item.minQuantity > 0))
		) {
			return false;
		}
	}
	if (!hasUniqueEntityIds(value.pantry as ReadonlyArray<{ id: string }>)) return false;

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
				!isCanonicalRecipeImage(recipe.image) ||
				!isCanonicalNumber(recipe.time, 0, 100_000) ||
				(recipe.prepTime !== undefined &&
					(!isCanonicalNumber(recipe.prepTime, 0, 100_000) ||
						!Number.isInteger(recipe.prepTime))) ||
				(recipe.cookTime !== undefined &&
					(!isCanonicalNumber(recipe.cookTime, 0, 100_000) ||
						!Number.isInteger(recipe.cookTime))) ||
				(recipe.prepTime ?? 0) + (recipe.cookTime ?? 0) > 100_000 ||
				recipe.time < (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0) ||
				!isCanonicalNumber(recipe.servings, MIN_SERVINGS, MAX_SERVINGS) ||
				!isBoundedString(recipe.difficulty, 0, 80) ||
				!isBoundedString(recipe.cuisine, 0, 100)
			) {
				return false;
			}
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
					!isCanonicalNumber(ing.quantity, 0, 1_000_000) ||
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
				!isCanonicalNumber(n.calories, 0, 1_000_000) ||
				!isCanonicalNumber(n.fat, 0, 1_000_000) ||
				!isCanonicalNumber(n.saturatedFat, 0, 1_000_000) ||
				!isCanonicalNumber(n.sodium, 0, 1_000_000) ||
				!isCanonicalNumber(n.carbs, 0, 1_000_000) ||
				!isCanonicalNumber(n.fiber, 0, 1_000_000) ||
				!isCanonicalNumber(n.sugar, 0, 1_000_000) ||
				!isCanonicalNumber(n.protein, 0, 1_000_000)
			) {
				return false;
			}
			if (recipe.source !== undefined && !isCanonicalPublicUrl(recipe.source)) return false;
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
			if (recipe.rating !== undefined && !isCanonicalNumber(recipe.rating, 0, 5)) return false;
			if (recipe.saved !== undefined && typeof recipe.saved !== 'boolean') return false;
			if (recipe.sampleSaved !== undefined && typeof recipe.sampleSaved !== 'boolean') return false;
			if (recipe.hidden !== undefined && typeof recipe.hidden !== 'boolean') return false;
		}
		if (!hasUniqueEntityIds(value.recipes as ReadonlyArray<{ id: string }>)) return false;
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
				!isCanonicalNumber(meal.servings, MIN_SERVINGS, MAX_SERVINGS)) ||
			(meal.note !== undefined && !isAlreadyTrimmedString(meal.note, 1, MAX_MEAL_NOTE_LENGTH)) ||
			(meal.completedAt !== undefined && !isAlreadyTrimmedString(meal.completedAt, 1, 50)) ||
			(meal.leftoverServings !== undefined &&
				!isCanonicalNumber(meal.leftoverServings, 0, 10_000)) ||
			(meal.sample !== undefined && typeof meal.sample !== 'boolean')
		) {
			return false;
		}
		if (meal.pantryDeductions !== undefined) {
			if (
				meal.completedAt === undefined ||
				!Array.isArray(meal.pantryDeductions) ||
				meal.pantryDeductions.length < 1 ||
				meal.pantryDeductions.length > 250
			) {
				return false;
			}
			for (let j = 0; j < meal.pantryDeductions.length; j += 1) {
				const ded = meal.pantryDeductions[j];
				if (
					!isPlainObject(ded) ||
					!hasExactOptionalKeys(ded, DED_REQ, DED_OPT, cleanProto) ||
					!isBoundedString(ded.pantryId, 1, 100) ||
					!isAlreadyTrimmedString(ded.name, 1, 200) ||
					!isCanonicalNumber(ded.quantity, 0, 1_000_000) ||
					!isBoundedString(ded.unit, 0, 40) ||
					(ded.category !== undefined && !isAlreadyTrimmedString(ded.category, 1, 100)) ||
					(ded.location !== undefined && !isAlreadyTrimmedString(ded.location, 1, 100)) ||
					(ded.expires !== undefined && !isAlreadyTrimmedString(ded.expires, 1, 50)) ||
					(ded.minQuantity !== undefined &&
						!(isCanonicalNumber(ded.minQuantity, 0, 1_000_000) && ded.minQuantity > 0))
				) {
					return false;
				}
			}
		}
		if (meal.retiredShopping !== undefined) {
			if (
				meal.completedAt === undefined ||
				!Array.isArray(meal.retiredShopping) ||
				meal.retiredShopping.length < 1 ||
				meal.retiredShopping.length > 1_000
			) {
				return false;
			}
			for (let j = 0; j < meal.retiredShopping.length; j += 1) {
				const retiredItem = meal.retiredShopping[j];
				if (
					!isFastNormalizedShoppingItem(retiredItem, cleanProto) ||
					retiredItem.checked !== true
				) {
					return false;
				}
			}
			if (!hasUniqueEntityIds(meal.retiredShopping as ReadonlyArray<{ id: string }>)) {
				return false;
			}
		}
	}
	if (!hasUniqueEntityIds(value.meals as ReadonlyArray<{ id: string }>)) return false;

	if (!Array.isArray(value.shopping) || value.shopping.length > 1_000) return false;
	for (let i = 0; i < value.shopping.length; i += 1) {
		if (!isFastNormalizedShoppingItem(value.shopping[i], cleanProto)) {
			return false;
		}
	}
	if (!hasUniqueEntityIds(value.shopping as ReadonlyArray<{ id: string }>)) return false;

	if (value.menus !== undefined) {
		if (!Array.isArray(value.menus) || value.menus.length > MAX_MENUS) return false;
		for (let i = 0; i < value.menus.length; i += 1) {
			const menu = value.menus[i];
			if (
				!isPlainObject(menu) ||
				!hasExactOptionalKeys(menu, MENU_REQ, EMPTY_KEYS, cleanProto) ||
				!isBoundedString(menu.id, 1, 100) ||
				!isAlreadyTrimmedString(menu.name, 1, MAX_MENU_NAME_LENGTH) ||
				!isCanonicalNumber(menu.days, 1, 7) ||
				!Number.isInteger(menu.days) ||
				!Array.isArray(menu.items) ||
				menu.items.length < 1 ||
				menu.items.length > MAX_MENU_ITEMS
			) {
				return false;
			}
			for (let j = 0; j < menu.items.length; j += 1) {
				const entry = menu.items[j];
				if (
					!isPlainObject(entry) ||
					!hasExactOptionalKeys(entry, MENU_ITEM_REQ, MENU_ITEM_OPT, cleanProto) ||
					!isCanonicalNumber(entry.dayOffset, 0, 6) ||
					!Number.isInteger(entry.dayOffset) ||
					!isAlreadyTrimmedString(entry.slot, 1, 100) ||
					(entry.recipeId === undefined && entry.note === undefined) ||
					(entry.recipeId !== undefined && !isBoundedString(entry.recipeId, 1, 100)) ||
					(entry.recipeId !== undefined && entry.servings === undefined) ||
					(entry.servings !== undefined &&
						!isCanonicalNumber(entry.servings, MIN_SERVINGS, MAX_SERVINGS)) ||
					(entry.note !== undefined && !isAlreadyTrimmedString(entry.note, 1, MAX_MEAL_NOTE_LENGTH))
				) {
					return false;
				}
			}
		}
		if (!hasUniqueEntityIds(value.menus as ReadonlyArray<{ id: string }>)) return false;
	}

	const prefs = value.preferences;
	if (
		!isPlainObject(prefs) ||
		!hasExactOptionalKeys(prefs, PREFS_REQ, PREFS_OPT, cleanProto) ||
		!isBoundedString(prefs.diet, 0, 200) ||
		!isBoundedString(prefs.allergies, 0, 2_000) ||
		!isCanonicalNumber(prefs.maxTime, 0, 100_000) ||
		!isBoundedString(prefs.complexity, 0, 100) ||
		!isAlreadyTrimmedString(prefs.theme, 1, 100) ||
		typeof prefs.dark !== 'boolean' ||
		!isBoundedString(prefs.provider, 0, 100) ||
		!isBoundedString(prefs.model, 0, 200) ||
		(prefs.onboardingStatus !== undefined &&
			prefs.onboardingStatus !== 'completed' &&
			prefs.onboardingStatus !== 'skipped') ||
		(prefs.chatgptAccountId !== undefined &&
			(!isAlreadyTrimmedString(prefs.chatgptAccountId, 1, 100) ||
				prefs.chatgptAccountId === HOST_CONNECTION_ID)) ||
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
	if (prefs.pinnedTags !== undefined) {
		if (
			!Array.isArray(prefs.pinnedTags) ||
			prefs.pinnedTags.length === 0 ||
			prefs.pinnedTags.length > 24
		) {
			return false;
		}
		const seenKeys = new Set<string>();
		for (let i = 0; i < prefs.pinnedTags.length; i += 1) {
			const tag = prefs.pinnedTags[i];
			if (!isAlreadyTrimmedString(tag, 1, 60) || normalizeRecipeTagLabel(tag) !== tag) {
				return false;
			}
			const key = normalizeRecipeTagMatchKey(tag) || tag.toLowerCase();
			if (seenKeys.has(key)) return false;
			seenKeys.add(key);
		}
	}
	if (prefs.savedFilters !== undefined) {
		if (
			!Array.isArray(prefs.savedFilters) ||
			prefs.savedFilters.length === 0 ||
			prefs.savedFilters.length > MAX_SAVED_FILTERS
		) {
			return false;
		}
		for (let i = 0; i < prefs.savedFilters.length; i += 1) {
			const entry = prefs.savedFilters[i];
			if (
				!isPlainObject(entry) ||
				!hasExactOptionalKeys(entry, SAVED_FILTER_REQ, SAVED_FILTER_OPT, cleanProto) ||
				!isBoundedString(entry.id, 1, 100) ||
				entry.id.trim().length === 0 ||
				!isAlreadyTrimmedString(entry.name, 1, MAX_SAVED_FILTER_NAME_LENGTH) ||
				normalizeSavedFilterName(entry.name) !== entry.name ||
				(entry.query !== undefined &&
					!isAlreadyTrimmedString(entry.query, 1, MAX_SAVED_FILTER_QUERY_LENGTH)) ||
				(entry.cuisine !== undefined &&
					(!isAlreadyTrimmedString(entry.cuisine, 1, MAX_SAVED_FILTER_CUISINE_LENGTH) ||
						normalizeSavedFilterName(entry.cuisine) !== entry.cuisine)) ||
				(entry.ratingFilter !== undefined &&
					entry.ratingFilter !== 'unrated' &&
					entry.ratingFilter !== '3+' &&
					entry.ratingFilter !== '4+' &&
					entry.ratingFilter !== '5') ||
				(entry.maxTime !== undefined &&
					(typeof entry.maxTime !== 'number' ||
						!(SAVED_FILTER_MAX_TIMES as readonly number[]).includes(entry.maxTime))) ||
				(entry.pantryOnly !== undefined && entry.pantryOnly !== true) ||
				(entry.cookStatus !== undefined &&
					entry.cookStatus !== 'cooked' &&
					entry.cookStatus !== 'never-cooked') ||
				(entry.hideConflictingRecipes !== undefined && entry.hideConflictingRecipes !== true)
			) {
				return false;
			}
			if (entry.tags !== undefined) {
				if (
					!Array.isArray(entry.tags) ||
					entry.tags.length === 0 ||
					entry.tags.length > MAX_SAVED_FILTER_TAGS
				) {
					return false;
				}
				const seenTagKeys = new Set<string>();
				for (let j = 0; j < entry.tags.length; j += 1) {
					const tag = entry.tags[j];
					if (
						!isAlreadyTrimmedString(tag, 1, MAX_PINNED_TAG_LENGTH) ||
						normalizeRecipeTagLabel(tag) !== tag
					) {
						return false;
					}
					const tagKey = normalizeRecipeTagMatchKey(tag) || tag.toLowerCase();
					if (seenTagKeys.has(tagKey)) return false;
					seenTagKeys.add(tagKey);
				}
			}
			if (entry.presets !== undefined) {
				if (
					!Array.isArray(entry.presets) ||
					entry.presets.length === 0 ||
					entry.presets.length > SAVED_FILTER_PRESETS.length
				) {
					return false;
				}
				let prevIdx = -1;
				for (let j = 0; j < entry.presets.length; j += 1) {
					const preset = entry.presets[j];
					if (typeof preset !== 'string') return false;
					const idx = (SAVED_FILTER_PRESETS as readonly string[]).indexOf(preset);
					if (idx < 0 || idx <= prevIdx) return false;
					prevIdx = idx;
				}
			}
		}
		if (!hasUniqueEntityIds(prefs.savedFilters as ReadonlyArray<{ id: string }>)) {
			return false;
		}
	}
	if (prefs.reasoning !== undefined) {
		const r = prefs.reasoning;
		if (
			!isPlainObject(r) ||
			!hasExactOptionalKeys(r, EMPTY_KEYS, REASONING_OPT, cleanProto) ||
			(r.effort === undefined && r.enabled === undefined && r.budgetTokens === undefined) ||
			(r.effort !== undefined &&
				(typeof r.effort !== 'string' || !REASONING_EFFORT_RE.test(r.effort))) ||
			(r.enabled !== undefined && typeof r.enabled !== 'boolean') ||
			(r.budgetTokens !== undefined &&
				(!isCanonicalNumber(r.budgetTokens, 0, 32_768) || !Number.isInteger(r.budgetTokens)))
		) {
			return false;
		}
	}
	if (prefs.ratings !== undefined) {
		if (!isPlainObject(prefs.ratings)) return false;
		let previousKey = '';
		if (cleanProto) {
			for (const k in prefs.ratings) {
				if (
					!isBoundedString(k, 1, 100) ||
					(k !== Object.keys(prefs.ratings)[0] && k < previousKey) ||
					!isCanonicalNumber(prefs.ratings[k], 0, 5)
				) {
					return false;
				}
				previousKey = k;
			}
		} else {
			for (const [k, v] of Object.entries(prefs.ratings)) {
				if (
					!isBoundedString(k, 1, 100) ||
					(k !== Object.keys(prefs.ratings)[0] && k < previousKey) ||
					!isCanonicalNumber(v, 0, 5)
				) {
					return false;
				}
				previousKey = k;
			}
		}
	}
	return true;
}

function cloneNormalizedShoppingItem(item: ShoppingItem): ShoppingItem {
	return {
		id: item.id,
		name: item.name,
		quantity: item.quantity,
		unit: item.unit,
		checked: item.checked,
		...(item.note !== undefined ? { note: item.note } : {}),
		...(item.store !== undefined ? { store: item.store } : {}),
		...(item.category !== undefined ? { category: item.category } : {}),
		...(item.sourceKey !== undefined ? { sourceKey: item.sourceKey } : {}),
		...(item.sample !== undefined ? { sample: item.sample } : {}),
		...(item.restockQuantity !== undefined ? { restockQuantity: item.restockQuantity } : {}),
		...(item.restockUnit !== undefined ? { restockUnit: item.restockUnit } : {}),
		...(item.restockSample !== undefined ? { restockSample: item.restockSample } : {}),
		...(item.requirementKey !== undefined ? { requirementKey: item.requirementKey } : {}),
		...(item.requirementQuantity !== undefined
			? { requirementQuantity: item.requirementQuantity }
			: {}),
		...(item.customized !== undefined ? { customized: item.customized } : {})
	};
}

function cloneNormalizedState(state: AppState): AppState {
	return {
		pantry: state.pantry.map((item) => ({
			id: item.id,
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category,
			...(item.location !== undefined ? { location: item.location } : {}),
			...(item.expires !== undefined ? { expires: item.expires } : {}),
			...(item.sample !== undefined ? { sample: item.sample } : {}),
			...(item.restockQuantity !== undefined ? { restockQuantity: item.restockQuantity } : {}),
			...(item.minQuantity !== undefined ? { minQuantity: item.minQuantity } : {})
		})),
		recipes: state.recipes.map((recipe) => ({
			id: recipe.id,
			title: recipe.title,
			description: recipe.description,
			image: recipe.image,
			time: recipe.time,
			...(recipe.prepTime !== undefined ? { prepTime: recipe.prepTime } : {}),
			...(recipe.cookTime !== undefined ? { cookTime: recipe.cookTime } : {}),
			servings: recipe.servings,
			difficulty: recipe.difficulty,
			cuisine: recipe.cuisine,
			tags: recipe.tags.slice(),
			ingredients: recipe.ingredients.map((ing) => ({
				name: ing.name,
				quantity: ing.quantity,
				unit: ing.unit,
				...(ing.note !== undefined ? { note: ing.note } : {}),
				...(ing.section !== undefined ? { section: ing.section } : {})
			})),
			steps: recipe.steps.slice(),
			...(recipe.stepSections !== undefined ? { stepSections: recipe.stepSections.slice() } : {}),
			nutrition: {
				calories: recipe.nutrition.calories,
				fat: recipe.nutrition.fat,
				saturatedFat: recipe.nutrition.saturatedFat,
				sodium: recipe.nutrition.sodium,
				carbs: recipe.nutrition.carbs,
				fiber: recipe.nutrition.fiber,
				sugar: recipe.nutrition.sugar,
				protein: recipe.nutrition.protein
			},
			...(recipe.source !== undefined ? { source: recipe.source } : {}),
			...(recipe.sourceName !== undefined ? { sourceName: recipe.sourceName } : {}),
			...(recipe.provenance !== undefined ? { provenance: recipe.provenance } : {}),
			...(recipe.importNotes !== undefined ? { importNotes: recipe.importNotes.slice() } : {}),
			...(recipe.nutritionStale !== undefined ? { nutritionStale: recipe.nutritionStale } : {}),
			...(recipe.rating !== undefined ? { rating: recipe.rating } : {}),
			...(recipe.saved !== undefined ? { saved: recipe.saved } : {}),
			...(recipe.sampleSaved !== undefined ? { sampleSaved: recipe.sampleSaved } : {}),
			...(recipe.hidden !== undefined ? { hidden: recipe.hidden } : {})
		})),
		meals: state.meals.map((meal) => ({
			id: meal.id,
			date: meal.date,
			slot: meal.slot,
			...(meal.recipeId !== undefined ? { recipeId: meal.recipeId } : {}),
			...(meal.servings !== undefined ? { servings: meal.servings } : {}),
			...(meal.note !== undefined ? { note: meal.note } : {}),
			...(meal.completedAt !== undefined ? { completedAt: meal.completedAt } : {}),
			...(meal.leftoverServings !== undefined ? { leftoverServings: meal.leftoverServings } : {}),
			...(meal.pantryDeductions !== undefined
				? {
						pantryDeductions: meal.pantryDeductions.map((ded) => ({
							pantryId: ded.pantryId,
							name: ded.name,
							quantity: ded.quantity,
							unit: ded.unit,
							...(ded.category !== undefined ? { category: ded.category } : {}),
							...(ded.location !== undefined ? { location: ded.location } : {}),
							...(ded.expires !== undefined ? { expires: ded.expires } : {}),
							...(ded.minQuantity !== undefined ? { minQuantity: ded.minQuantity } : {})
						}))
					}
				: {}),
			...(meal.retiredShopping !== undefined
				? {
						retiredShopping: meal.retiredShopping.map((item) => cloneNormalizedShoppingItem(item))
					}
				: {}),
			...(meal.sample !== undefined ? { sample: meal.sample } : {})
		})),
		shopping: state.shopping.map((item) => cloneNormalizedShoppingItem(item)),
		...(state.dismissedShopping !== undefined
			? {
					dismissedShopping: Object.fromEntries(
						Object.entries(state.dismissedShopping).map(([scope, entries]) => [
							scope,
							{ ...entries }
						])
					)
				}
			: {}),
		...(state.menus !== undefined
			? {
					menus: state.menus.map((menu) => ({
						id: menu.id,
						name: menu.name,
						days: menu.days,
						items: menu.items.map((entry) => ({
							dayOffset: entry.dayOffset,
							slot: entry.slot,
							...(entry.recipeId !== undefined ? { recipeId: entry.recipeId } : {}),
							...(entry.servings !== undefined ? { servings: entry.servings } : {}),
							...(entry.note !== undefined ? { note: entry.note } : {})
						}))
					}))
				}
			: {}),
		preferences: {
			diet: state.preferences.diet,
			allergies: state.preferences.allergies,
			maxTime: state.preferences.maxTime,
			complexity: state.preferences.complexity,
			...(state.preferences.cuisines !== undefined
				? { cuisines: state.preferences.cuisines.slice() }
				: {}),
			...(state.preferences.pinnedTags !== undefined
				? { pinnedTags: state.preferences.pinnedTags.slice() }
				: {}),
			...(state.preferences.savedFilters !== undefined
				? {
						savedFilters: state.preferences.savedFilters.map((entry) => ({
							...entry,
							...(entry.tags !== undefined ? { tags: entry.tags.slice() } : {}),
							...(entry.presets !== undefined ? { presets: entry.presets.slice() } : {})
						}))
					}
				: {}),
			...(state.preferences.onboardingStatus !== undefined
				? { onboardingStatus: state.preferences.onboardingStatus }
				: {}),
			theme: state.preferences.theme,
			dark: state.preferences.dark,
			provider: state.preferences.provider,
			model: state.preferences.model,
			...(state.preferences.reasoning !== undefined
				? {
						reasoning: {
							...(state.preferences.reasoning.effort !== undefined
								? { effort: state.preferences.reasoning.effort }
								: {}),
							...(state.preferences.reasoning.enabled !== undefined
								? { enabled: state.preferences.reasoning.enabled }
								: {}),
							...(state.preferences.reasoning.budgetTokens !== undefined
								? { budgetTokens: state.preferences.reasoning.budgetTokens }
								: {})
						}
					}
				: {}),
			...(state.preferences.ratings !== undefined
				? {
						ratings: Object.fromEntries(
							Object.entries(state.preferences.ratings).sort(([a], [b]) =>
								a < b ? -1 : a > b ? 1 : 0
							)
						)
					}
				: {}),
			...(state.preferences.chatgptAccountId !== undefined
				? { chatgptAccountId: state.preferences.chatgptAccountId }
				: {}),
			...(state.preferences.usePersonalAI !== undefined
				? { usePersonalAI: state.preferences.usePersonalAI }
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

export function validateKitchenState(value: unknown): AppState | null {
	const parsed = appStateSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

export function validateKitchenStateInPlace(value: unknown): AppState | null {
	if (isKitchenValidationSpied()) {
		return validateKitchenState(value);
	}
	if (isFastStrictlyNormalizedKitchenState(value)) {
		return value;
	}
	const parsed = rawZodSafeParse(value);
	return parsed.success ? parsed.data : null;
}

export function isKitchenState(value: unknown): value is AppState {
	if (isKitchenValidationSpied()) {
		const validated = validateKitchenState(value);
		return validated !== null && isCanonicallyEqual(validated, value);
	}
	if (isFastStrictlyNormalizedKitchenState(value)) return true;
	const parsed = rawZodSafeParse(value);
	return parsed.success && isCanonicallyEqual(parsed.data, value);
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

import { z } from 'zod';
import { HOST_CONNECTION_ID } from '#lib/ai-connections.ts';
import { COVER_PATH } from '#lib/cover-upload.ts';
import { MAX_RECIPES } from '#lib/recipe-collection.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	PantryDeduction,
	Preferences,
	Recipe,
	RecipeIngredient,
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
	let valid = false;
	if (/^https:/i.test(trimmed)) {
		try {
			const url = new URL(trimmed);
			valid = url.protocol === 'https:' && !url.username && !url.password;
		} catch {
			valid = false;
		}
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
	unit: z.string().max(40),
	note: z.string().max(200).optional(),
	section: z.string().max(100).optional()
});

function normalizeRecipeIngredient(
	ingredient: z.output<typeof rawRecipeIngredientSchema>
): RecipeIngredient {
	const note = ingredient.note?.trim() || undefined;
	const section = ingredient.section?.trim() || undefined;
	return {
		name: ingredient.name.trim(),
		quantity: normalizeZero(ingredient.quantity),
		unit: ingredient.unit,
		...(note !== undefined ? { note } : {}),
		...(section !== undefined ? { section } : {})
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
		servings: z.number().int().min(1).max(10_000),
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
	let stepSections: string[] | undefined;
	if (raw.stepSections !== undefined && raw.steps.length > 0) {
		const normalizedSections = raw.stepSections
			.slice(0, raw.steps.length)
			.map((entry) => entry.trim());
		if (normalizedSections.some(Boolean)) {
			stepSections = normalizedSections;
		}
	}
	const source = raw.source?.trim() || undefined;
	const sourceName = raw.sourceName?.trim() || undefined;
	return {
		id: raw.id,
		title: raw.title.trim(),
		description: raw.description,
		image: raw.image.trim(),
		time: normalizeZero(raw.time),
		...(raw.prepTime !== undefined ? { prepTime: normalizeZero(raw.prepTime) } : {}),
		...(raw.cookTime !== undefined ? { cookTime: normalizeZero(raw.cookTime) } : {}),
		servings: normalizeZero(raw.servings),
		difficulty: raw.difficulty,
		cuisine: raw.cuisine,
		tags: raw.tags,
		ingredients: raw.ingredients.map(normalizeRecipeIngredient),
		steps: raw.steps,
		...(stepSections !== undefined ? { stepSections } : {}),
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
		ratings: z.record(z.string().min(1).max(100), z.number().min(0).max(5)).optional(),
		chatgptAccountId: z.string().max(100).optional(),
		usePersonalAI: z.boolean().optional()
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
			const entries = Object.entries(raw.ratings).map(([key, score]): [string, number] => [
				key,
				normalizeZero(score)
			]);
			entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
			ratings = Object.fromEntries(entries);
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
	expires: z.string().max(50).optional(),
	sample: z.boolean().optional(),
	restockQuantity: z.number().positive().max(1_000_000).optional()
});

const rawPantryDeductionSchema = z.object({
	pantryId: z.string().min(1).max(100),
	name: trimmedNonEmptyString(200),
	quantity: z.number().min(0).max(1_000_000),
	unit: z.string().max(40)
});

const rawMealSchema = z.object({
	id: z.string().min(1).max(100),
	date: z.string().max(50),
	slot: z.string().max(100),
	recipeId: z.string().max(100),
	servings: z.number().int().min(1).max(10_000),
	completedAt: z.string().max(50).optional(),
	leftoverServings: z.number().min(0).max(10_000).optional(),
	pantryDeductions: z.array(rawPantryDeductionSchema).max(250).optional(),
	sample: z.boolean().optional()
});

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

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
	restockSample: z.boolean().optional(),
	requirementKey: z
		.string()
		.max(260)
		.refine((key) => !CONTROL_CHAR_RE.test(key))
		.optional(),
	requirementQuantity: z.number().min(0).max(10_000_000_000).optional(),
	customized: z.boolean().optional()
});

const rawDismissedShoppingSchema = z
	.record(z.string().min(1).max(200), z.record(z.string().min(1).max(260), z.boolean()))
	.refine((scopes) => Object.keys(scopes).length <= 200)
	.refine((scopes) =>
		Object.values(scopes).every((entries) => Object.keys(entries).length <= 1_000)
	);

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
		dismissedShopping: rawDismissedShoppingSchema.optional(),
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
			const pantryDeductions: PantryDeduction[] | undefined =
				completedAt !== undefined && meal.pantryDeductions?.length
					? meal.pantryDeductions.map((ded) => ({
							pantryId: ded.pantryId,
							name: ded.name.trim(),
							quantity: normalizeZero(ded.quantity),
							unit: ded.unit
						}))
					: undefined;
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
				...(pantryDeductions !== undefined ? { pantryDeductions } : {}),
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
			const requirementKey = item.requirementKey?.trim() || undefined;
			const requirementQuantity =
				item.requirementQuantity !== undefined
					? normalizeZero(item.requirementQuantity)
					: undefined;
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
				...(restockSample !== undefined ? { restockSample } : {}),
				...(requirementKey !== undefined ? { requirementKey } : {}),
				...(requirementQuantity !== undefined ? { requirementQuantity } : {}),
				...(item.customized !== undefined ? { customized: item.customized } : {})
			};
		});

		let dismissedShopping: AppState['dismissedShopping'];
		if (raw.dismissedShopping !== undefined) {
			const scopes: Record<string, Record<string, boolean>> = {};
			for (const [rawScope, rawEntries] of Object.entries(raw.dismissedShopping)) {
				const scope = rawScope.trim();
				if (!scope) continue;
				const entries: Record<string, boolean> = {};
				for (const [rawKey, dismissed] of Object.entries(rawEntries)) {
					const key = rawKey.trim();
					if (!key || dismissed !== true) continue;
					entries[key] = true;
				}
				if (Object.keys(entries).length > 0) {
					scopes[scope] = entries;
				}
			}
			if (Object.keys(scopes).length > 0) {
				dismissedShopping = scopes;
			}
		}

		return {
			pantry,
			recipes,
			meals,
			shopping,
			...(dismissedShopping !== undefined ? { dismissedShopping } : {}),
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

function isCanonicalRequirementKey(value: unknown): value is string {
	return isAlreadyTrimmedString(value, 1, 260) && !CONTROL_CHAR_RE.test(value);
}

function isCanonicalDismissedShopping(
	value: unknown
): value is NonNullable<AppState['dismissedShopping']> {
	if (!isPlainObject(value)) return false;
	const scopeKeys = Object.keys(value);
	if (scopeKeys.length === 0 || scopeKeys.length > 200) return false;
	for (let i = 0; i < scopeKeys.length; i += 1) {
		const scopeKey = scopeKeys[i];
		if (!isAlreadyTrimmedString(scopeKey, 1, 200)) return false;
		const entries = value[scopeKey];
		if (!isPlainObject(entries)) return false;
		const entryKeys = Object.keys(entries);
		if (entryKeys.length === 0 || entryKeys.length > 1_000) return false;
		for (let j = 0; j < entryKeys.length; j += 1) {
			const entryKey = entryKeys[j];
			if (!isAlreadyTrimmedString(entryKey, 1, 260) || entries[entryKey] !== true) {
				return false;
			}
		}
	}
	return true;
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

function isCanonicalInt(value: unknown, min: number, max: number): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		!Object.is(value, -0) &&
		value >= min &&
		value <= max
	);
}

function isArrayIndexKey(key: string): boolean {
	if (key.length === 0 || key.length > 10) return false;
	const first = key.charCodeAt(0);
	if (first < 48 || first > 57) return false;
	if (first === 48) return key.length === 1;
	const parsed = Number(key);
	return (
		Number.isInteger(parsed) && parsed >= 0 && parsed < 4_294_967_295 && String(parsed) === key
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
const MEAL_REQ = ['id', 'date', 'slot', 'recipeId', 'servings'] as const;
const MEAL_OPT = ['completedAt', 'leftoverServings', 'pantryDeductions', 'sample'] as const;
const DED_REQ = ['pantryId', 'name', 'quantity', 'unit'] as const;
const SHOPPING_REQ = ['id', 'name', 'quantity', 'unit', 'checked'] as const;
const SHOPPING_OPT = [
	'category',
	'sourceKey',
	'sample',
	'restockQuantity',
	'restockUnit',
	'restockSample',
	'requirementKey',
	'requirementQuantity',
	'customized'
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
	'ratings',
	'chatgptAccountId',
	'usePersonalAI'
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
			!isCanonicalNumber(item.quantity, 0, 1_000_000) ||
			!isAlreadyTrimmedString(item.unit, 1, 40) ||
			!isAlreadyTrimmedString(item.category, 1, 100) ||
			(item.expires !== undefined && !isAlreadyTrimmedString(item.expires, 1, 50)) ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isCanonicalNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0))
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
				(recipe.prepTime !== undefined && !isCanonicalInt(recipe.prepTime, 0, 100_000)) ||
				(recipe.cookTime !== undefined && !isCanonicalInt(recipe.cookTime, 0, 100_000)) ||
				!isCanonicalInt(recipe.servings, 1, 10_000) ||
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
					!isCanonicalNumber(ing.quantity, 0, 1_000_000) ||
					!isBoundedString(ing.unit, 0, 40) ||
					(ing.note !== undefined && !isAlreadyTrimmedString(ing.note, 1, 200)) ||
					(ing.section !== undefined && !isAlreadyTrimmedString(ing.section, 1, 100))
				) {
					return false;
				}
			}
			if (!Array.isArray(recipe.steps) || recipe.steps.length > 200) return false;
			for (let j = 0; j < recipe.steps.length; j += 1) {
				if (!isBoundedString(recipe.steps[j], 0, 10_000)) return false;
			}
			if (recipe.stepSections !== undefined) {
				if (
					recipe.steps.length === 0 ||
					!Array.isArray(recipe.stepSections) ||
					recipe.stepSections.length === 0 ||
					recipe.stepSections.length > recipe.steps.length
				) {
					return false;
				}
				let hasNonEmptySection = false;
				for (let j = 0; j < recipe.stepSections.length; j += 1) {
					const sec = recipe.stepSections[j];
					if (!isAlreadyTrimmedString(sec, 0, 100)) return false;
					if (sec.length > 0) hasNonEmptySection = true;
				}
				if (!hasNonEmptySection) return false;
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
			!isBoundedString(meal.recipeId, 0, 100) ||
			!isCanonicalInt(meal.servings, 1, 10_000) ||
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
					!hasExactOptionalKeys(ded, DED_REQ, EMPTY_KEYS, cleanProto) ||
					!isBoundedString(ded.pantryId, 1, 100) ||
					!isAlreadyTrimmedString(ded.name, 1, 200) ||
					!isCanonicalNumber(ded.quantity, 0, 1_000_000) ||
					!isBoundedString(ded.unit, 0, 40)
				) {
					return false;
				}
			}
		}
	}
	if (!hasUniqueEntityIds(value.meals as ReadonlyArray<{ id: string }>)) return false;

	if (!Array.isArray(value.shopping) || value.shopping.length > 1_000) return false;
	for (let i = 0; i < value.shopping.length; i += 1) {
		const item = value.shopping[i];
		if (
			!isPlainObject(item) ||
			!hasExactOptionalKeys(item, SHOPPING_REQ, SHOPPING_OPT, cleanProto) ||
			!isBoundedString(item.id, 1, 100) ||
			!isAlreadyTrimmedString(item.name, 1, 200) ||
			!isCanonicalNumber(item.quantity, 0, 1_000_000) ||
			!isAlreadyTrimmedString(item.unit, 1, 40) ||
			typeof item.checked !== 'boolean' ||
			(item.category !== undefined && !isAlreadyTrimmedString(item.category, 1, 100)) ||
			(item.sourceKey !== undefined &&
				!(isBoundedString(item.sourceKey, 1, 200) && item.sourceKey.trim().length > 0)) ||
			(item.sample !== undefined && typeof item.sample !== 'boolean') ||
			(item.restockQuantity !== undefined &&
				!(isCanonicalNumber(item.restockQuantity, 0, 1_000_000) && item.restockQuantity > 0)) ||
			(item.restockUnit !== undefined &&
				(item.restockQuantity === undefined || !isAlreadyTrimmedString(item.restockUnit, 1, 40))) ||
			(item.restockSample !== undefined &&
				(item.restockQuantity === undefined || typeof item.restockSample !== 'boolean')) ||
			(item.requirementKey !== undefined && !isCanonicalRequirementKey(item.requirementKey)) ||
			(item.requirementQuantity !== undefined &&
				!isCanonicalNumber(item.requirementQuantity, 0, 10_000_000_000)) ||
			(item.customized !== undefined && typeof item.customized !== 'boolean')
		) {
			return false;
		}
	}
	if (!hasUniqueEntityIds(value.shopping as ReadonlyArray<{ id: string }>)) return false;
	if (
		value.dismissedShopping !== undefined &&
		!isCanonicalDismissedShopping(value.dismissedShopping)
	) {
		return false;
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
	if (prefs.reasoning !== undefined) {
		const r = prefs.reasoning;
		if (
			!isPlainObject(r) ||
			!hasExactOptionalKeys(r, EMPTY_KEYS, REASONING_OPT, cleanProto) ||
			(r.effort === undefined && r.enabled === undefined && r.budgetTokens === undefined) ||
			(r.effort !== undefined &&
				(typeof r.effort !== 'string' || !REASONING_EFFORT_RE.test(r.effort))) ||
			(r.enabled !== undefined && typeof r.enabled !== 'boolean') ||
			(r.budgetTokens !== undefined && !isCanonicalInt(r.budgetTokens, 0, 32_768))
		) {
			return false;
		}
	}
	if (prefs.ratings !== undefined) {
		if (!isPlainObject(prefs.ratings)) return false;
		let prevNonIndexKey: string | undefined;
		for (const [k, v] of Object.entries(prefs.ratings)) {
			if (!isBoundedString(k, 1, 100) || !isCanonicalNumber(v, 0, 5)) return false;
			if (!isArrayIndexKey(k)) {
				if (prevNonIndexKey !== undefined && k < prevNonIndexKey) return false;
				prevNonIndexKey = k;
			}
		}
	}
	return true;
}

function cloneNormalizedState(state: AppState): AppState {
	return {
		pantry: state.pantry.map((item) => ({
			id: item.id,
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category,
			...(item.expires !== undefined ? { expires: item.expires } : {}),
			...(item.sample !== undefined ? { sample: item.sample } : {}),
			...(item.restockQuantity !== undefined ? { restockQuantity: item.restockQuantity } : {})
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
			recipeId: meal.recipeId,
			servings: meal.servings,
			...(meal.completedAt !== undefined ? { completedAt: meal.completedAt } : {}),
			...(meal.leftoverServings !== undefined ? { leftoverServings: meal.leftoverServings } : {}),
			...(meal.pantryDeductions !== undefined
				? {
						pantryDeductions: meal.pantryDeductions.map((ded) => ({
							pantryId: ded.pantryId,
							name: ded.name,
							quantity: ded.quantity,
							unit: ded.unit
						}))
					}
				: {}),
			...(meal.sample !== undefined ? { sample: meal.sample } : {})
		})),
		shopping: state.shopping.map((item) => ({
			id: item.id,
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			checked: item.checked,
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
		})),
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
			diet: state.preferences.diet,
			allergies: state.preferences.allergies,
			maxTime: state.preferences.maxTime,
			complexity: state.preferences.complexity,
			...(state.preferences.cuisines !== undefined
				? { cuisines: state.preferences.cuisines.slice() }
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
				? { ratings: { ...state.preferences.ratings } }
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

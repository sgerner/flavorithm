import { HOST_CONNECTION_ID } from './ai-connections.ts';
import { COVER_PATH } from './cover-upload.ts';
import { createInitialState, defaultPreferences } from './data.ts';
import { MAX_RECIPES } from './recipe-collection.ts';
import type {
	AppState,
	Ingredient,
	Meal,
	PantryDeduction,
	Preferences,
	Recipe,
	RecipeIngredient,
	ShoppingItem
} from './types.ts';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type RemovableStorage = Pick<Storage, 'removeItem'>;

const GUEST_KITCHEN_KEY = 'flavorithm-guest-kitchen';
const GUEST_STARTED_KEY = 'flavorithm-started';

/** Preserve ambiguous pre-isolation data without exposing it as a guest kitchen. */
export function quarantineLegacyKitchen(storage: StorageLike): void {
	try {
		const legacy = storage.getItem('flavorithm-kitchen');
		if (!legacy) return;
		const backup = storage.getItem('flavorithm-legacy-kitchen-backup');
		if (backup && backup !== legacy) return;
		if (!backup) storage.setItem('flavorithm-legacy-kitchen-backup', legacy);
		storage.removeItem('flavorithm-kitchen');
	} catch {
		// A failed backup must leave the original available for manual recovery.
	}
}

/** Remove saved guest kitchen state once it has been staged into an account or discarded. */
export function clearGuestKitchen(storage: RemovableStorage): void {
	try {
		storage.removeItem(GUEST_KITCHEN_KEY);
	} catch {
		// Restricted storage must not block account transitions.
	}
}

/** Clear all guest-only browser keys, including the sample-kitchen dismissal flag. */
export function clearGuestData(storage: RemovableStorage): void {
	clearGuestKitchen(storage);
	try {
		storage.removeItem(GUEST_STARTED_KEY);
	} catch {
		// Restricted storage must not block account transitions.
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseFiniteNumber(value: unknown): number | undefined {
	const numeric =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(numeric)) return undefined;
	return Object.is(numeric, -0) ? 0 : numeric;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	const parsed = parseFiniteNumber(value);
	if (parsed === undefined) return fallback;
	const clamped = Math.min(max, Math.max(min, parsed));
	return Object.is(clamped, -0) ? 0 : clamped;
}

function clampString(value: unknown, max: number, fallback = ''): string {
	return typeof value === 'string' ? value.slice(0, max) : fallback;
}

function sanitizeId(value: unknown, prefix: string, index: number, usedIds: Set<string>): string {
	const base =
		(typeof value === 'string' ? value.trim().slice(0, 100) : '') || `${prefix}-${index + 1}`;
	let candidate = base;
	let suffix = 2;
	while (usedIds.has(candidate)) {
		const tag = `-${suffix++}`;
		candidate = `${base.slice(0, Math.max(1, 100 - tag.length))}${tag}`;
	}
	usedIds.add(candidate);
	return candidate;
}

function isPublicHttpsUrl(value: string): boolean {
	if (!value || value.length > 4_000) return false;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && !url.username && !url.password;
	} catch {
		return false;
	}
}

function sanitizeImage(value: unknown): string {
	if (typeof value !== 'string') return '';
	const trimmed = value.trim();
	if (!trimmed) return '';
	if (COVER_PATH.test(trimmed) || isPublicHttpsUrl(trimmed)) return trimmed;
	return '';
}

function sanitizePantry(value: unknown, fallback: Ingredient[]): Ingredient[] {
	if (!Array.isArray(value)) return structuredClone(fallback);
	const result: Ingredient[] = [];
	const usedIds = new Set<string>();
	for (let i = 0; i < value.length && result.length < 1_000; i++) {
		const raw = value[i];
		if (!isRecord(raw)) continue;
		const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 200) : '';
		if (!name) continue;
		const id = sanitizeId(raw.id, 'pantry', i, usedIds);
		const quantity = clampNumber(raw.quantity, 0, 1_000_000, 0);
		const unit = (typeof raw.unit === 'string' ? raw.unit.trim().slice(0, 40) : '') || 'piece';
		const category =
			typeof raw.category === 'string' ? raw.category.trim().slice(0, 100) || 'Pantry' : 'Pantry';
		const expires = typeof raw.expires === 'string' ? raw.expires.trim().slice(0, 50) : '';
		const sample = typeof raw.sample === 'boolean' ? raw.sample : undefined;
		const parsedRestock = parseFiniteNumber(raw.restockQuantity);
		const restockQuantity =
			parsedRestock !== undefined && parsedRestock > 0
				? Math.min(1_000_000, parsedRestock)
				: undefined;
		result.push({
			id,
			name,
			quantity,
			unit,
			category,
			...(expires ? { expires } : {}),
			...(sample !== undefined ? { sample } : {}),
			...(restockQuantity !== undefined ? { restockQuantity } : {})
		});
	}
	return result;
}

function sanitizeRecipeIngredient(value: unknown): RecipeIngredient | null {
	if (!isRecord(value)) return null;
	const name = typeof value.name === 'string' ? value.name.trim().slice(0, 200) : '';
	if (!name) return null;
	const note = typeof value.note === 'string' ? value.note.trim().slice(0, 200) : '';
	const section = typeof value.section === 'string' ? value.section.trim().slice(0, 100) : '';
	return {
		name,
		quantity: clampNumber(value.quantity, 0, 1_000_000, 0),
		unit: clampString(value.unit, 40),
		...(note ? { note } : {}),
		...(section ? { section } : {})
	};
}

function sanitizeOptionalMinutes(value: unknown): number | undefined {
	const parsed = parseFiniteNumber(value);
	if (parsed === undefined) return undefined;
	return Math.min(100_000, Math.max(0, Math.round(parsed)));
}

function sanitizeStepSections(value: unknown, stepCount: number): string[] | undefined {
	if (!Array.isArray(value) || stepCount === 0) return undefined;
	const normalized = value
		.slice(0, Math.min(stepCount, 200))
		.map((entry) => (typeof entry === 'string' ? entry.trim().slice(0, 100) : ''));
	return normalized.some(Boolean) ? normalized : undefined;
}

function sanitizeRecipes(value: unknown, fallback: Recipe[]): Recipe[] {
	if (!Array.isArray(value)) return structuredClone(fallback);
	const result: Recipe[] = [];
	const usedIds = new Set<string>();
	for (let i = 0; i < value.length && result.length < MAX_RECIPES; i++) {
		const raw = value[i];
		if (!isRecord(raw)) continue;
		const id = sanitizeId(raw.id, 'recipe', i, usedIds);
		const title =
			(typeof raw.title === 'string' ? raw.title.trim().slice(0, 200) : '') || 'Untitled recipe';
		const description = clampString(raw.description, 10_000);
		const image = sanitizeImage(raw.image);
		const prepTime = sanitizeOptionalMinutes(raw.prepTime);
		const rawCookTime = sanitizeOptionalMinutes(raw.cookTime);
		const cookTime =
			rawCookTime !== undefined ? Math.min(100_000 - (prepTime ?? 0), rawCookTime) : undefined;
		const combinedSubTimes = (prepTime ?? 0) + (cookTime ?? 0);
		const time = Math.max(clampNumber(raw.time, 0, 100_000, 0), combinedSubTimes);
		const servings = Math.round(clampNumber(raw.servings, 1, 10_000, 2));
		const difficulty = clampString(raw.difficulty, 80);
		const cuisine = clampString(raw.cuisine, 100);
		const tags = Array.isArray(raw.tags)
			? raw.tags
					.filter((tag): tag is string => typeof tag === 'string')
					.map((tag) => tag.slice(0, 100))
					.slice(0, 100)
			: [];
		const ingredients: RecipeIngredient[] = [];
		if (Array.isArray(raw.ingredients)) {
			for (const entry of raw.ingredients) {
				if (ingredients.length >= 250) break;
				const sanitized = sanitizeRecipeIngredient(entry);
				if (sanitized) ingredients.push(sanitized);
			}
		}
		const steps = Array.isArray(raw.steps)
			? raw.steps
					.filter((step): step is string => typeof step === 'string')
					.map((step) => step.slice(0, 10_000))
					.slice(0, 200)
			: [];
		const stepSections = sanitizeStepSections(raw.stepSections, steps.length);
		const rawNutrition = isRecord(raw.nutrition) ? raw.nutrition : {};
		const nutrition = {
			calories: clampNumber(rawNutrition.calories, 0, 1_000_000, 0),
			fat: clampNumber(rawNutrition.fat, 0, 1_000_000, 0),
			saturatedFat: clampNumber(rawNutrition.saturatedFat, 0, 1_000_000, 0),
			sodium: clampNumber(rawNutrition.sodium, 0, 1_000_000, 0),
			carbs: clampNumber(rawNutrition.carbs, 0, 1_000_000, 0),
			fiber: clampNumber(rawNutrition.fiber, 0, 1_000_000, 0),
			sugar: clampNumber(rawNutrition.sugar, 0, 1_000_000, 0),
			protein: clampNumber(rawNutrition.protein, 0, 1_000_000, 0)
		};
		const sourceTrimmed = typeof raw.source === 'string' ? raw.source.trim() : '';
		const source =
			sourceTrimmed && sourceTrimmed.length <= 4_000 && isPublicHttpsUrl(sourceTrimmed)
				? sourceTrimmed
				: undefined;
		const sourceNameTrimmed =
			typeof raw.sourceName === 'string' ? raw.sourceName.trim().slice(0, 200) : '';
		const sourceName = sourceNameTrimmed || undefined;
		const provenance =
			raw.provenance === 'web-import' ||
			raw.provenance === 'ai-generated' ||
			raw.provenance === 'manual'
				? raw.provenance
				: undefined;
		const importNotes = Array.isArray(raw.importNotes)
			? raw.importNotes
					.filter((note): note is string => typeof note === 'string')
					.map((note) => note.trim().slice(0, 300))
					.filter(Boolean)
					.slice(0, 30)
			: undefined;
		const nutritionStale = typeof raw.nutritionStale === 'boolean' ? raw.nutritionStale : undefined;
		const parsedRating = parseFiniteNumber(raw.rating);
		const rating = parsedRating !== undefined ? Math.min(5, Math.max(0, parsedRating)) : undefined;
		const saved = typeof raw.saved === 'boolean' ? raw.saved : undefined;
		const sampleSaved = typeof raw.sampleSaved === 'boolean' ? raw.sampleSaved : undefined;
		const hidden = typeof raw.hidden === 'boolean' ? raw.hidden : undefined;

		result.push({
			id,
			title,
			description,
			image,
			time,
			...(prepTime !== undefined ? { prepTime } : {}),
			...(cookTime !== undefined ? { cookTime } : {}),
			servings,
			difficulty,
			cuisine,
			tags,
			ingredients,
			steps,
			...(stepSections !== undefined ? { stepSections } : {}),
			nutrition,
			...(source !== undefined ? { source } : {}),
			...(sourceName !== undefined ? { sourceName } : {}),
			...(provenance !== undefined ? { provenance } : {}),
			...(importNotes !== undefined ? { importNotes } : {}),
			...(nutritionStale !== undefined ? { nutritionStale } : {}),
			...(rating !== undefined ? { rating } : {}),
			...(saved !== undefined ? { saved } : {}),
			...(sampleSaved !== undefined ? { sampleSaved } : {}),
			...(hidden !== undefined ? { hidden } : {})
		});
	}
	return result;
}

function sanitizePantryDeduction(value: unknown): PantryDeduction | null {
	if (!isRecord(value)) return null;
	const pantryId = typeof value.pantryId === 'string' ? value.pantryId.trim().slice(0, 100) : '';
	const name = typeof value.name === 'string' ? value.name.trim().slice(0, 200) : '';
	if (!pantryId || !name) return null;
	return {
		pantryId,
		name,
		quantity: clampNumber(value.quantity, 0, 1_000_000, 0),
		unit: clampString(value.unit, 40)
	};
}

function sanitizeMeals(value: unknown, fallback: Meal[]): Meal[] {
	if (!Array.isArray(value)) return structuredClone(fallback);
	const result: Meal[] = [];
	const usedIds = new Set<string>();
	for (let i = 0; i < value.length && result.length < 1_000; i++) {
		const raw = value[i];
		if (!isRecord(raw)) continue;
		const rawRecipeId = typeof raw.recipeId === 'string' ? raw.recipeId.trim().slice(0, 100) : '';
		const recipeId = rawRecipeId || undefined;
		const rawNote = typeof raw.note === 'string' ? raw.note.trim().slice(0, 200) : '';
		const note = rawNote || undefined;
		if (!recipeId && !note) continue;
		const id = sanitizeId(raw.id, 'meal', i, usedIds);
		const date = clampString(raw.date, 50);
		const slot = clampString(raw.slot, 100, 'Dinner');
		const parsedServings = parseFiniteNumber(raw.servings);
		const servings =
			recipeId !== undefined
				? Math.round(clampNumber(raw.servings, 1, 10_000, 2))
				: parsedServings !== undefined
					? Math.round(Math.min(10_000, Math.max(1, parsedServings)))
					: undefined;
		const completedAt =
			recipeId !== undefined && typeof raw.completedAt === 'string' && raw.completedAt.trim()
				? raw.completedAt.trim().slice(0, 50)
				: undefined;
		const parsedLeftovers =
			recipeId !== undefined ? parseFiniteNumber(raw.leftoverServings) : undefined;
		const leftoverServings =
			parsedLeftovers !== undefined ? Math.min(10_000, Math.max(0, parsedLeftovers)) : undefined;
		let pantryDeductions: PantryDeduction[] | undefined;
		if (completedAt !== undefined && Array.isArray(raw.pantryDeductions)) {
			pantryDeductions = [];
			for (const entry of raw.pantryDeductions) {
				if (pantryDeductions.length >= 250) break;
				const deduction = sanitizePantryDeduction(entry);
				if (deduction) pantryDeductions.push(deduction);
			}
			if (!pantryDeductions.length) pantryDeductions = undefined;
		}
		const sample = typeof raw.sample === 'boolean' ? raw.sample : undefined;
		result.push({
			id,
			date,
			slot,
			...(recipeId !== undefined ? { recipeId } : {}),
			...(servings !== undefined ? { servings } : {}),
			...(note !== undefined ? { note } : {}),
			...(completedAt !== undefined ? { completedAt } : {}),
			...(leftoverServings !== undefined ? { leftoverServings } : {}),
			...(pantryDeductions !== undefined ? { pantryDeductions } : {}),
			...(sample !== undefined ? { sample } : {})
		});
	}
	return result;
}

function sanitizeShopping(value: unknown, fallback: ShoppingItem[]): ShoppingItem[] {
	if (!Array.isArray(value)) return structuredClone(fallback);
	const result: ShoppingItem[] = [];
	const usedIds = new Set<string>();
	for (let i = 0; i < value.length && result.length < 1_000; i++) {
		const raw = value[i];
		if (!isRecord(raw)) continue;
		const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 200) : '';
		if (!name) continue;
		const id = sanitizeId(raw.id, 'shopping', i, usedIds);
		const quantity = clampNumber(raw.quantity, 0, 1_000_000, 0);
		const unit = (typeof raw.unit === 'string' ? raw.unit.trim().slice(0, 40) : '') || 'piece';
		const checked = Boolean(raw.checked);
		const category =
			typeof raw.category === 'string' && raw.category.trim()
				? raw.category.trim().slice(0, 100)
				: undefined;
		const sourceKey =
			typeof raw.sourceKey === 'string' && raw.sourceKey.trim()
				? raw.sourceKey.trim().slice(0, 200)
				: undefined;
		const sample = typeof raw.sample === 'boolean' ? raw.sample : undefined;
		const parsedRestock = parseFiniteNumber(raw.restockQuantity);
		const restockQuantity =
			parsedRestock !== undefined && parsedRestock > 0
				? Math.min(1_000_000, parsedRestock)
				: undefined;
		const restockUnit =
			restockQuantity !== undefined && typeof raw.restockUnit === 'string' && raw.restockUnit.trim()
				? raw.restockUnit.trim().slice(0, 40)
				: undefined;
		const restockSample =
			restockQuantity !== undefined && typeof raw.restockSample === 'boolean'
				? raw.restockSample
				: undefined;
		const cleanedRequirementKey =
			typeof raw.requirementKey === 'string'
				? raw.requirementKey
						.replace(/\u0000/g, '::')
						.replace(/[\u0001-\u001f\u007f-\u009f]+/g, ' ')
						.trim()
						.slice(0, 260)
						.trim()
				: '';
		const requirementKey = cleanedRequirementKey || undefined;
		const parsedRequirementQuantity = parseFiniteNumber(raw.requirementQuantity);
		const requirementQuantity =
			parsedRequirementQuantity !== undefined
				? Math.min(10_000_000_000, Math.max(0, parsedRequirementQuantity))
				: undefined;
		const customized = typeof raw.customized === 'boolean' ? raw.customized : undefined;
		result.push({
			id,
			name,
			quantity,
			unit,
			checked,
			...(category !== undefined ? { category } : {}),
			...(sourceKey !== undefined ? { sourceKey } : {}),
			...(sample !== undefined ? { sample } : {}),
			...(restockQuantity !== undefined ? { restockQuantity } : {}),
			...(restockUnit !== undefined ? { restockUnit } : {}),
			...(restockSample !== undefined ? { restockSample } : {}),
			...(requirementKey !== undefined ? { requirementKey } : {}),
			...(requirementQuantity !== undefined ? { requirementQuantity } : {}),
			...(customized !== undefined ? { customized } : {})
		});
	}
	return result;
}

function sanitizePreferences(value: unknown, fallback: Preferences): Preferences {
	if (!isRecord(value)) return structuredClone(fallback);
	const diet = clampString(value.diet, 200, fallback.diet);
	const allergies = clampString(value.allergies, 2_000, fallback.allergies);
	const maxTime = clampNumber(value.maxTime, 0, 100_000, fallback.maxTime);
	const complexity = clampString(value.complexity, 100, fallback.complexity);
	const cuisines = Array.isArray(value.cuisines)
		? value.cuisines
				.filter((item): item is string => typeof item === 'string')
				.map((item) => item.trim().slice(0, 80))
				.filter(Boolean)
				.slice(0, 8)
		: undefined;
	const onboardingStatus =
		value.onboardingStatus === 'completed' || value.onboardingStatus === 'skipped'
			? value.onboardingStatus
			: undefined;
	const theme =
		typeof value.theme === 'string' && value.theme.trim()
			? value.theme.trim().slice(0, 100)
			: fallback.theme;
	const dark = typeof value.dark === 'boolean' ? value.dark : fallback.dark;
	const provider = clampString(value.provider, 100, fallback.provider);
	const rawChatgptAccountId =
		typeof value.chatgptAccountId === 'string' && value.chatgptAccountId
			? value.chatgptAccountId.slice(0, 100)
			: undefined;
	const isHostAccount = rawChatgptAccountId === HOST_CONNECTION_ID;
	const chatgptAccountId = isHostAccount ? undefined : rawChatgptAccountId;
	const model =
		isHostAccount && provider === 'chatgpt' ? '' : clampString(value.model, 200, fallback.model);
	const usePersonalAI = typeof value.usePersonalAI === 'boolean' ? value.usePersonalAI : undefined;

	let reasoning: Preferences['reasoning'] | undefined;
	if (isRecord(value.reasoning)) {
		const effort =
			typeof value.reasoning.effort === 'string' && /^[a-z_]{1,24}$/.test(value.reasoning.effort)
				? value.reasoning.effort
				: undefined;
		const enabled =
			typeof value.reasoning.enabled === 'boolean' ? value.reasoning.enabled : undefined;
		const parsedBudget = parseFiniteNumber(value.reasoning.budgetTokens);
		const budgetTokens =
			parsedBudget !== undefined
				? Math.min(32_768, Math.max(0, Math.round(parsedBudget)))
				: undefined;
		if (effort !== undefined || enabled !== undefined || budgetTokens !== undefined) {
			reasoning = {
				...(effort !== undefined ? { effort } : {}),
				...(enabled !== undefined ? { enabled } : {}),
				...(budgetTokens !== undefined ? { budgetTokens } : {})
			};
		}
	}

	let ratings: Record<string, number> | undefined;
	if (isRecord(value.ratings)) {
		const entries: Array<[string, number]> = [];
		for (const [rawKey, rawScore] of Object.entries(value.ratings)) {
			const key = rawKey.trim().slice(0, 100);
			const parsed = parseFiniteNumber(rawScore);
			if (!key || parsed === undefined) continue;
			entries.push([key, Math.min(5, Math.max(0, parsed))]);
		}
		entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		ratings = Object.fromEntries(entries);
	}

	return {
		diet,
		allergies,
		maxTime,
		complexity,
		...(cuisines !== undefined ? { cuisines } : {}),
		...(onboardingStatus !== undefined ? { onboardingStatus } : {}),
		theme,
		dark,
		provider,
		model,
		...(reasoning !== undefined ? { reasoning } : {}),
		...(ratings !== undefined ? { ratings } : {}),
		...(chatgptAccountId !== undefined ? { chatgptAccountId } : {}),
		...(usePersonalAI !== undefined ? { usePersonalAI } : {})
	};
}

function sanitizeDismissedShopping(value: unknown): AppState['dismissedShopping'] {
	if (!isRecord(value)) return undefined;
	const scopes: Record<string, Record<string, boolean>> = {};
	for (const [rawScope, rawEntries] of Object.entries(value)) {
		if (Object.keys(scopes).length >= 200) break;
		const scope = rawScope.trim().slice(0, 200);
		if (!scope || !isRecord(rawEntries)) continue;
		const entries: Record<string, boolean> = {};
		for (const [rawKey, dismissed] of Object.entries(rawEntries)) {
			if (Object.keys(entries).length >= 1_000) break;
			const key = rawKey.trim().slice(0, 260);
			if (!key || dismissed !== true) continue;
			entries[key] = true;
		}
		if (Object.keys(entries).length > 0) {
			scopes[scope] = entries;
		}
	}
	return Object.keys(scopes).length > 0 ? scopes : undefined;
}

/** Clamp a guest or client kitchen snapshot to match server persistence bounds. */
export function sanitizeKitchenState(value: unknown): AppState {
	if (!isRecord(value)) return createInitialState();
	const defaults = createInitialState();
	const dismissedShopping = sanitizeDismissedShopping(value.dismissedShopping);
	return {
		pantry: sanitizePantry(value.pantry, defaults.pantry),
		recipes: sanitizeRecipes(value.recipes, defaults.recipes),
		meals: sanitizeMeals(value.meals, defaults.meals),
		shopping: sanitizeShopping(value.shopping, defaults.shopping),
		...(dismissedShopping !== undefined ? { dismissedShopping } : {}),
		preferences: sanitizePreferences(value.preferences, defaultPreferences)
	};
}

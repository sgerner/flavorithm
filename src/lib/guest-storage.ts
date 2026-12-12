import { HOST_CONNECTION_ID } from './ai-connections.ts';
import { clearCachedCovers } from './cover-cache.ts';
import { createInitialState, defaultPreferences, themes } from './data.ts';
import { backfillSampleData } from './kitchen-workflows.ts';
import { readCoverUploadQueue, readPendingJournal } from './offline-sync.ts';
import { COVER_PATH, MAX_RECIPES } from './domain.ts';
import {
	isHttpsUrl,
	MAX_RECIPE_SOURCE_URL_LENGTH,
	MAX_SERVINGS,
	MIN_SERVINGS,
	normalizePinnedTags,
	normalizeSavedRecipeFilters
} from './recipe-draft.ts';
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
	ShoppingItem,
	User
} from './types.ts';
import {
	MAX_MEAL_NOTE_LENGTH,
	MAX_MENUS,
	MAX_MENU_ITEMS,
	MAX_MENU_NAME_LENGTH
} from './state-schema.ts';

type StorageLike = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
	key?(index: number): string | null;
	readonly length?: number;
};
type RemovableStorage = {
	removeItem(key: string): void;
};

const GUEST_KITCHEN_KEY = 'flavorithm-guest-kitchen';
const GUEST_STARTED_KEY = 'flavorithm-started';
const validThemes = new Set<string>(themes);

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

function isObjectCollection(value: unknown): value is Record<string, unknown>[] {
	return Array.isArray(value) && value.every(isRecord);
}

function parseGuestState(raw: string | null): AppState | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) return null;
		if (
			!isObjectCollection(parsed.pantry) ||
			!isObjectCollection(parsed.recipes) ||
			!isObjectCollection(parsed.meals) ||
			!isObjectCollection(parsed.shopping) ||
			!isRecord(parsed.preferences)
		) {
			return null;
		}
		const sanitized = sanitizeKitchenState(parsed);
		sanitized.preferences.theme = validThemes.has(sanitized.preferences.theme)
			? sanitized.preferences.theme
			: defaultPreferences.theme;
		return sanitized;
	} catch {
		return null;
	}
}

/** Restore a validated guest kitchen snapshot or fall back to a badged sample kitchen. */
export function restoreGuestKitchen(storage: StorageLike): {
	kitchen: AppState;
	showStarter: boolean;
} {
	quarantineLegacyKitchen(storage);
	let raw: string | null = null;
	try {
		raw = storage.getItem('flavorithm-guest-kitchen');
	} catch {
		raw = null;
	}
	const guest = parseGuestState(raw);
	if (guest) {
		let started = false;
		try {
			started = storage.getItem('flavorithm-started') === 'yes';
		} catch {
			started = false;
		}
		return {
			kitchen: started ? guest : backfillSampleData(guest),
			showStarter: !started
		};
	}
	try {
		storage.removeItem('flavorithm-started');
	} catch {
		// Ignore storage write errors while falling back to the sample kitchen.
	}
	return {
		kitchen: createInitialState(),
		showStarter: true
	};
}

export function teardownToGuestKitchen(options: {
	storage: StorageLike;
	preserveLastAccount?: boolean;
	preserveCachedCovers?: boolean;
	clearSyncContext?: () => void;
	clearAIConnectionState?: () => void;
	clearCachedCovers?: () => void | Promise<void>;
}): {
	kitchen: AppState;
	showStarter: boolean;
} {
	const guest = restoreGuestKitchen(options.storage);
	options.clearAIConnectionState?.();
	options.clearSyncContext?.();
	if (!options.preserveCachedCovers) {
		const clearCovers = options.clearCachedCovers ?? clearCachedCovers;
		try {
			void Promise.resolve(clearCovers()).catch(() => {});
		} catch {
			// Restricted storage or IndexedDB failures must not block guest teardown.
		}
	}
	if (!options.preserveLastAccount) {
		try {
			options.storage.removeItem('flavorithm-last-account');
		} catch {
			// Ignore storage removal failures while restoring guest state.
		}
	}
	return guest;
}

export function readCachedAccount(storage: StorageLike): User | null {
	try {
		const parsed: unknown = JSON.parse(storage.getItem('flavorithm-last-account') || 'null');
		if (
			!isRecord(parsed) ||
			typeof parsed.id !== 'string' ||
			!parsed.id ||
			typeof parsed.householdId !== 'string' ||
			!parsed.householdId ||
			typeof parsed.name !== 'string' ||
			typeof parsed.email !== 'string'
		) {
			return null;
		}
		return {
			id: parsed.id,
			name: parsed.name,
			email: parsed.email,
			householdId: parsed.householdId,
			...(typeof parsed.householdName === 'string' ? { householdName: parsed.householdName } : {}),
			...(typeof parsed.emailVerified === 'boolean' ? { emailVerified: parsed.emailVerified } : {})
		};
	} catch {
		return null;
	}
}

/** Restore the last local account in expired-session mode when unsynced journal deltas or queued cover uploads exist. */
export function restoreExpiredSessionAccount(storage: StorageLike): User | null {
	const cached = readCachedAccount(storage);
	if (!cached) return null;
	const journal = readPendingJournal(storage, cached);
	if (journal.records.length > 0) return cached;
	const coverQueue = readCoverUploadQueue(storage, cached);
	return coverQueue.ids.length > 0 ? cached : null;
}

export const SESSION_EXPIRED_CODE = 'session_expired';
export const SESSION_EXPIRED_MESSAGE =
	'Your session expired. Sign in again to sync edits saved on this device.';
export const HOUSEHOLD_LOCKED_EDIT_MESSAGE =
	'Your session expired. Sign in again to view or edit your household kitchen.';
export const HOUSEHOLD_LOCKED_EXPORT_MESSAGE = 'Sign in again to export your kitchen.';

export function shouldStageHouseholdKitchen(options: {
	user: User | null;
	sessionExpired: boolean;
}): boolean {
	return Boolean(options.user) && !options.sessionExpired;
}

export function isLocalSessionExpiredResponse(options: {
	status: number;
	managedAuth: boolean;
	user: User | null;
	data: unknown;
}): boolean {
	return (
		options.status === 401 &&
		!options.managedAuth &&
		Boolean(options.user) &&
		isRecord(options.data) &&
		options.data.code === SESSION_EXPIRED_CODE
	);
}

export type LocalStartupAuthFailure = 'session_expired' | 'recover_cached';

/** Classify startup /api/auth?hydrate=1 failures in local auth mode before locking a cached household. */
export function classifyLocalStartupAuthFailure(error: unknown): LocalStartupAuthFailure {
	return isRecord(error) && error.status === 401 ? 'session_expired' : 'recover_cached';
}

export function shouldScheduleAutoSync(options: {
	user: User | null;
	sessionExpired: boolean;
	pendingSync: boolean;
	syncing: boolean;
	syncErrors: string;
	online: boolean;
}): boolean {
	return (
		Boolean(options.user) &&
		!options.sessionExpired &&
		options.pendingSync &&
		!options.syncing &&
		!options.syncErrors &&
		options.online
	);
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
	const base = (typeof value === 'string' ? value.slice(0, 100) : '') || `${prefix}-${index + 1}`;
	let candidate = base;
	let suffix = 2;
	while (usedIds.has(candidate)) {
		const tag = `-${suffix++}`;
		candidate = `${base.slice(0, Math.max(1, 100 - tag.length))}${tag}`;
	}
	usedIds.add(candidate);
	return candidate;
}

function sanitizeImage(value: unknown): string {
	if (typeof value !== 'string') return '';
	const trimmed = value.trim();
	if (!trimmed) return '';
	if (
		COVER_PATH.test(trimmed) ||
		isHttpsUrl(trimmed, { maxLength: MAX_RECIPE_SOURCE_URL_LENGTH, requirePublicHost: false })
	) {
		return trimmed;
	}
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
		const location =
			typeof raw.location === 'string' ? raw.location.trim().slice(0, 100).trim() : '';
		const expires = typeof raw.expires === 'string' ? raw.expires.trim().slice(0, 50) : '';
		const sample = typeof raw.sample === 'boolean' ? raw.sample : undefined;
		const parsedRestock = parseFiniteNumber(raw.restockQuantity);
		const restockQuantity =
			parsedRestock !== undefined && parsedRestock > 0
				? Math.min(1_000_000, parsedRestock)
				: undefined;
		const parsedMinQuantity = parseFiniteNumber(raw.minQuantity);
		const minQuantity =
			parsedMinQuantity !== undefined && parsedMinQuantity > 0
				? Math.min(1_000_000, parsedMinQuantity)
				: undefined;
		result.push({
			id,
			name,
			quantity,
			unit,
			category,
			...(location ? { location } : {}),
			...(expires ? { expires } : {}),
			...(sample !== undefined ? { sample } : {}),
			...(restockQuantity !== undefined ? { restockQuantity } : {}),
			...(minQuantity !== undefined ? { minQuantity } : {})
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
		const servings =
			Math.round(clampNumber(raw.servings, MIN_SERVINGS, MAX_SERVINGS, 2) * 100) / 100;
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
		const source = isHttpsUrl(sourceTrimmed, {
			maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
			requirePublicHost: false
		})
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
	const pantryId = typeof value.pantryId === 'string' ? value.pantryId.slice(0, 100) : '';
	const name = typeof value.name === 'string' ? value.name.trim().slice(0, 200) : '';
	if (!pantryId || !name) return null;
	const category =
		typeof value.category === 'string' && value.category.trim()
			? value.category.trim().slice(0, 100)
			: undefined;
	const location =
		typeof value.location === 'string' && value.location.trim()
			? value.location.trim().slice(0, 100)
			: undefined;
	const expires =
		typeof value.expires === 'string' && value.expires.trim()
			? value.expires.trim().slice(0, 50)
			: undefined;
	const parsedMinQuantity = parseFiniteNumber(value.minQuantity);
	const minQuantity =
		parsedMinQuantity !== undefined && parsedMinQuantity > 0
			? Math.min(1_000_000, parsedMinQuantity)
			: undefined;
	return {
		pantryId,
		name,
		quantity: clampNumber(value.quantity, 0, 1_000_000, 0),
		unit: clampString(value.unit, 40),
		...(category !== undefined ? { category } : {}),
		...(location !== undefined ? { location } : {}),
		...(expires !== undefined ? { expires } : {}),
		...(minQuantity !== undefined ? { minQuantity } : {})
	};
}

function sanitizeMeals(value: unknown, fallback: Meal[]): Meal[] {
	if (!Array.isArray(value)) return structuredClone(fallback);
	const result: Meal[] = [];
	const usedIds = new Set<string>();
	for (let i = 0; i < value.length && result.length < 1_000; i++) {
		const raw = value[i];
		if (!isRecord(raw)) continue;
		const rawRecipeId = typeof raw.recipeId === 'string' ? raw.recipeId.slice(0, 100) : '';
		const recipeId = rawRecipeId.trim() ? rawRecipeId : undefined;
		const rawNote = typeof raw.note === 'string' ? raw.note.trim().slice(0, 200) : '';
		const note = rawNote || undefined;
		if (!recipeId && !note) continue;
		const id = sanitizeId(raw.id, 'meal', i, usedIds);
		const date = clampString(raw.date, 50);
		const slot = clampString(raw.slot, 100, 'Dinner');
		const parsedServings = parseFiniteNumber(raw.servings);
		const servings =
			recipeId !== undefined
				? Math.round(clampNumber(raw.servings, MIN_SERVINGS, MAX_SERVINGS, 2) * 100) / 100
				: parsedServings !== undefined
					? Math.round(Math.min(MAX_SERVINGS, Math.max(MIN_SERVINGS, parsedServings)) * 100) / 100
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
		let retiredShopping: ShoppingItem[] | undefined;
		if (completedAt !== undefined && Array.isArray(raw.retiredShopping)) {
			retiredShopping = [];
			const usedRetiredIds = new Set<string>();
			for (let j = 0; j < raw.retiredShopping.length && retiredShopping.length < 1_000; j++) {
				const entry = raw.retiredShopping[j];
				if (!isRecord(entry) || entry.checked !== true) continue;
				const item = sanitizeShoppingItemRecord(entry, j, usedRetiredIds, 'retired-shopping');
				if (item && item.checked) retiredShopping.push(item);
			}
			if (!retiredShopping.length) retiredShopping = undefined;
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
			...(retiredShopping !== undefined ? { retiredShopping } : {}),
			...(sample !== undefined ? { sample } : {})
		});
	}
	return result;
}

function sanitizeShoppingItemRecord(
	raw: unknown,
	index: number,
	usedIds: Set<string>,
	idPrefix = 'shopping'
): ShoppingItem | null {
	if (!isRecord(raw)) return null;
	const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 200) : '';
	if (!name) return null;
	const id = sanitizeId(raw.id, idPrefix, index, usedIds);
	const quantity = clampNumber(raw.quantity, 0, 1_000_000, 0);
	const unit = (typeof raw.unit === 'string' ? raw.unit.trim().slice(0, 40) : '') || 'piece';
	const checked = Boolean(raw.checked);
	const note =
		typeof raw.note === 'string' && raw.note.trim()
			? raw.note.trim().slice(0, 200).trim()
			: undefined;
	const category =
		typeof raw.category === 'string' && raw.category.trim()
			? raw.category.trim().slice(0, 100)
			: undefined;
	const sourceKey =
		typeof raw.sourceKey === 'string' && raw.sourceKey.trim()
			? raw.sourceKey.slice(0, 200)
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
	return {
		id,
		name,
		quantity,
		unit,
		checked,
		...(note !== undefined ? { note } : {}),
		...(category !== undefined ? { category } : {}),
		...(sourceKey !== undefined ? { sourceKey } : {}),
		...(sample !== undefined ? { sample } : {}),
		...(restockQuantity !== undefined ? { restockQuantity } : {}),
		...(restockUnit !== undefined ? { restockUnit } : {}),
		...(restockSample !== undefined ? { restockSample } : {}),
		...(requirementKey !== undefined ? { requirementKey } : {}),
		...(requirementQuantity !== undefined ? { requirementQuantity } : {}),
		...(customized !== undefined ? { customized } : {})
	};
}

function sanitizeShopping(value: unknown, fallback: ShoppingItem[]): ShoppingItem[] {
	if (!Array.isArray(value)) return structuredClone(fallback);
	const result: ShoppingItem[] = [];
	const usedIds = new Set<string>();
	for (let i = 0; i < value.length && result.length < 1_000; i++) {
		const item = sanitizeShoppingItemRecord(value[i], i, usedIds);
		if (item) result.push(item);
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
	const pinnedTags = normalizePinnedTags(value.pinnedTags);
	const savedFilters = normalizeSavedRecipeFilters(value.savedFilters);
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
		typeof value.chatgptAccountId === 'string' && value.chatgptAccountId.trim()
			? value.chatgptAccountId.trim().slice(0, 100)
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
			const key = rawKey.slice(0, 100);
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
		...(pinnedTags !== undefined ? { pinnedTags } : {}),
		...(savedFilters !== undefined ? { savedFilters } : {}),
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
	let scopeCount = 0;
	for (const [rawScope, rawEntries] of Object.entries(value)) {
		if (scopeCount >= 200) break;
		const scope = rawScope.trim().slice(0, 200);
		if (!scope || scope === '__proto__' || !isRecord(rawEntries)) continue;
		const entries: Record<string, boolean> = {};
		let entryCount = 0;
		for (const [rawKey, dismissed] of Object.entries(rawEntries)) {
			if (entryCount >= 1_000) break;
			const key = rawKey.trim().slice(0, 260);
			if (!key || dismissed !== true) continue;
			const hadKey = Object.hasOwn(entries, key);
			entries[key] = true;
			if (!hadKey && Object.hasOwn(entries, key)) {
				entryCount += 1;
			}
		}
		if (entryCount > 0) {
			const hadScope = Object.hasOwn(scopes, scope);
			scopes[scope] = entries;
			if (!hadScope && Object.hasOwn(scopes, scope)) {
				scopeCount += 1;
			}
		}
	}
	return scopeCount > 0 ? scopes : undefined;
}

const SANITIZED_KITCHEN_SNAPSHOTS = new WeakMap<AppState, string>();

function kitchenStateFingerprint(value: AppState): string | null {
	try {
		return JSON.stringify(value);
	} catch {
		return null;
	}
}

export function isSanitizedKitchenState(value: AppState): boolean {
	const fingerprint = kitchenStateFingerprint(value);
	return fingerprint !== null && SANITIZED_KITCHEN_SNAPSHOTS.get(value) === fingerprint;
}

function sanitizeMenus(value: unknown): MealMenu[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const seenIds = new Set<string>();
	const menus: MealMenu[] = [];
	for (const rawMenu of value) {
		if (menus.length >= MAX_MENUS) break;
		if (!isRecord(rawMenu)) continue;
		const id = typeof rawMenu.id === 'string' ? rawMenu.id.slice(0, 100) : '';
		if (!id || seenIds.has(id)) continue;
		const name =
			typeof rawMenu.name === 'string' ? rawMenu.name.trim().slice(0, MAX_MENU_NAME_LENGTH) : '';
		if (!name) continue;
		if (!Array.isArray(rawMenu.items)) continue;
		const items: MenuEntry[] = [];
		for (const rawItem of rawMenu.items) {
			if (items.length >= MAX_MENU_ITEMS) break;
			if (!isRecord(rawItem)) continue;
			const rawOffset = parseFiniteNumber(rawItem.dayOffset);
			if (rawOffset === undefined) continue;
			const dayOffset = Math.trunc(rawOffset);
			if (dayOffset !== rawOffset || dayOffset < 0 || dayOffset > 6) continue;
			const slot = typeof rawItem.slot === 'string' ? rawItem.slot.trim().slice(0, 100) : '';
			if (!slot) continue;
			const recipeId =
				typeof rawItem.recipeId === 'string' && rawItem.recipeId.length > 0
					? rawItem.recipeId.slice(0, 100)
					: undefined;
			const note =
				typeof rawItem.note === 'string'
					? rawItem.note.trim().slice(0, MAX_MEAL_NOTE_LENGTH) || undefined
					: undefined;
			const rawServings = parseFiniteNumber(rawItem.servings);
			const servings =
				rawServings !== undefined && rawServings >= MIN_SERVINGS && rawServings <= MAX_SERVINGS
					? Math.round(rawServings * 100) / 100
					: undefined;
			if (recipeId !== undefined) {
				if (servings === undefined) continue;
				items.push({
					dayOffset,
					slot,
					recipeId,
					servings,
					...(note !== undefined ? { note } : {})
				});
			} else if (note !== undefined) {
				items.push({
					dayOffset,
					slot,
					...(servings !== undefined ? { servings } : {}),
					note
				});
			}
		}
		if (items.length === 0) continue;
		const rawDays = parseFiniteNumber(rawMenu.days);
		const derivedDays = new Set(items.map((item) => item.dayOffset)).size;
		const days =
			rawDays !== undefined && Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= 7
				? rawDays
				: Math.max(1, Math.min(7, derivedDays));
		seenIds.add(id);
		menus.push({ id, name, days, items });
	}
	return menus.length > 0 ? menus : undefined;
}

/** Clamp a guest or client kitchen snapshot to match server persistence bounds. */
export function sanitizeKitchenState(value: unknown): AppState {
	if (!isRecord(value)) {
		const initial = createInitialState();
		const fingerprint = kitchenStateFingerprint(initial);
		if (fingerprint !== null) SANITIZED_KITCHEN_SNAPSHOTS.set(initial, fingerprint);
		return initial;
	}
	const defaults = createInitialState();
	const dismissedShopping = sanitizeDismissedShopping(value.dismissedShopping);
	const menus = sanitizeMenus(value.menus);
	const sanitized: AppState = {
		pantry: sanitizePantry(value.pantry, defaults.pantry),
		recipes: sanitizeRecipes(value.recipes, defaults.recipes),
		meals: sanitizeMeals(value.meals, defaults.meals),
		shopping: sanitizeShopping(value.shopping, defaults.shopping),
		...(dismissedShopping !== undefined ? { dismissedShopping } : {}),
		...(menus !== undefined ? { menus } : {}),
		preferences: sanitizePreferences(value.preferences, defaultPreferences)
	};
	const fingerprint = kitchenStateFingerprint(sanitized);
	if (fingerprint !== null) SANITIZED_KITCHEN_SNAPSHOTS.set(sanitized, fingerprint);
	return sanitized;
}

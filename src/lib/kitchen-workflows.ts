import type {
	AppState,
	Ingredient,
	Meal,
	PantryDeduction,
	Preferences,
	Recipe,
	ShoppingItem
} from './types.ts';
import {
	buildScopedShoppingLists,
	buildShoppingList,
	CANONICAL_PANTRY_LOCATIONS,
	canonicalizePantryLocation,
	consumeRecipeFromPantry,
	dateOrdinal,
	expiryStatus,
	extractIngredientCategoryTag,
	formatRecipeQuantity,
	inferIngredientCategory,
	normalizeName,
	parseCalendarDate,
	resolveShoppingQuantity,
	roundShoppingQuantity,
	unitInfo,
	type ScopedMealPlanInput,
	type UnitInfo
} from './domain.ts';
import {
	hasNutritionChanged,
	isValidServings,
	MAX_SHOPPING_QUANTITY,
	parseDraftIngredientQuantity,
	resolveRecipeNutritionStale
} from './recipe-draft.ts';
import { applyRecipeRating } from './recipe-detail.ts';
import { seedPantry, seedRecipes } from './data.ts';
export {
	buildScopedShoppingLists,
	CANONICAL_PANTRY_CATEGORIES,
	CANONICAL_PANTRY_LOCATIONS,
	canonicalizePantryCategory,
	canonicalizePantryLocation,
	consumeRecipeFromPantry,
	deductRecipeFromPantry,
	expiryStatus,
	extractIngredientCategoryTag,
	indexUsablePantry,
	inferIngredientCategory,
	matchRecipePantry,
	msUntilNextLocalMidnight,
	normalizeName,
	normalizeName as normalizeIngredientName,
	parseIngredientBatch,
	parseIngredientLine,
	parseIngredientLines,
	splitIngredientSegments,
	unitInfo,
	type ExpiryStatus,
	type PantryLotIndex,
	type ParsedIngredient,
	type ParsedIngredientBatch,
	type RecipePantryMatch
} from './domain.ts';

/** Convert a quantity when both units are in the same dimension, otherwise return undefined. */
export function convertCompatibleQuantity(
	quantity: number,
	fromUnit: string,
	toUnit: string
): number | undefined {
	if (!Number.isFinite(quantity)) return undefined;
	const from = unitInfo(fromUnit);
	const to = unitInfo(toUnit);
	if (from.dimension !== to.dimension) return undefined;
	return (quantity * from.factor) / to.factor;
}

function roundQuantity(value: number): number {
	const rounded = Math.round(value * 100) / 100;
	return Object.is(rounded, -0) ? 0 : rounded;
}

export function roundPantryQuantity(value: number): number {
	const rounded = Math.round(value * 1_000_000) / 1_000_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

const REQUIREMENT_KEY_SEPARATOR = '::';
const PRINTABLE_ORIGIN_STRIP_RE = /[\u0000-\u001f\u007f-\u009f]+/g;

type IndexedShoppingBucket = {
	item: ShoppingItem;
	unitInfo: UnitInfo;
};

function bucketKeyForUnit(name: string, parsedUnit: UnitInfo): string {
	const ingredient =
		normalizeName(name)
			.replace(PRINTABLE_ORIGIN_STRIP_RE, ' ')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 200) || 'shopping item';
	const dimension =
		parsedUnit.dimension.replace(PRINTABLE_ORIGIN_STRIP_RE, ' ').trim().slice(0, 50) || 'count';
	return `${ingredient}${REQUIREMENT_KEY_SEPARATOR}${dimension}`;
}

function bucketKey(name: string, unit: string): string {
	return bucketKeyForUnit(name, unitInfo(unit));
}

/** Build the printable provenance key for a generated shopping requirement. */
export function shoppingRequirementKey(name: string, unit: string): string {
	return bucketKey(name, unit).slice(0, 260);
}

function normalizeLegacyBucketKey(key: string): string {
	const nullSep = key.indexOf('\u0000');
	const converted =
		nullSep !== -1
			? `${key.slice(0, nullSep)}${REQUIREMENT_KEY_SEPARATOR}${key.slice(nullSep + 1)}`
			: key;
	const sep = converted.lastIndexOf(REQUIREMENT_KEY_SEPARATOR);
	let normalized = converted;
	if (sep !== -1) {
		const dimension = converted.slice(sep + REQUIREMENT_KEY_SEPARATOR.length);
		if (dimension.startsWith('unit:')) {
			const rawUnit = dimension.slice('unit:'.length);
			if (rawUnit) {
				normalized = `${converted.slice(0, sep)}${REQUIREMENT_KEY_SEPARATOR}${unitInfo(rawUnit).dimension}`;
			}
		}
	}
	return normalized
		.replace(PRINTABLE_ORIGIN_STRIP_RE, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 260);
}

function splitBucketKey(key: string): { ingredient: string; dimension: string } | undefined {
	const normalized = normalizeLegacyBucketKey(key);
	const sep = normalized.lastIndexOf(REQUIREMENT_KEY_SEPARATOR);
	if (sep === -1) return undefined;
	const ingredient = normalized.slice(0, sep);
	const dimension = normalized.slice(sep + REQUIREMENT_KEY_SEPARATOR.length);
	if (!ingredient || !dimension) return undefined;
	return { ingredient, dimension };
}

function normalizeBucketBudget(budget: ReadonlyMap<string, number>): Map<string, number> {
	return new Map([...budget].map(([key, quantity]) => [normalizeLegacyBucketKey(key), quantity]));
}

function specificCategory(category?: string): string | undefined {
	const trimmed = category?.trim().slice(0, 100);
	return trimmed && trimmed.toLowerCase() !== 'pantry' ? trimmed : undefined;
}

export const MAX_SHOPPING_STORE_LENGTH = 80;
export const UNASSIGNED_SHOPPING_STORE = '__unassigned__';

function normalizeShoppingNote(note: string | undefined): string | undefined {
	if (typeof note !== 'string') return undefined;
	const trimmed = note.trim().slice(0, 200).trim();
	return trimmed || undefined;
}

/** Trim and clamp an optional shopping store label to 1..80 characters. */
export function normalizeShoppingStore(store: string | null | undefined): string | undefined {
	if (typeof store !== 'string') return undefined;
	const trimmed = store.trim().slice(0, MAX_SHOPPING_STORE_LENGTH).trim();
	return trimmed || undefined;
}

/** Return the case-insensitive canonical key for a shopping store label. */
export function normalizeShoppingStoreKey(store: string | null | undefined): string {
	return normalizeShoppingStore(store)?.toLowerCase() ?? '';
}

/** Normalize a shopping item into canonical property order without undefined keys. */
export function toCanonicalShoppingItem(item: ShoppingItem): ShoppingItem {
	const note = normalizeShoppingNote(item.note);
	const store = normalizeShoppingStore(item.store);
	const category = item.category?.trim() ? item.category.trim().slice(0, 100) : undefined;
	const sourceKey = item.sourceKey?.trim() ? item.sourceKey.trim().slice(0, 200) : undefined;
	const restockQuantity =
		item.restockQuantity !== undefined &&
		Number.isFinite(item.restockQuantity) &&
		item.restockQuantity > 0
			? Math.min(MAX_SHOPPING_QUANTITY, item.restockQuantity)
			: undefined;
	const restockUnit =
		restockQuantity !== undefined && item.restockUnit?.trim()
			? item.restockUnit.trim().slice(0, 40)
			: undefined;
	const restockSample =
		restockQuantity !== undefined && item.restockSample !== undefined
			? item.restockSample
			: undefined;
	const requirementKey = item.requirementKey
		? normalizeLegacyBucketKey(item.requirementKey) || undefined
		: undefined;
	const requirementQuantity =
		item.requirementQuantity !== undefined &&
		Number.isFinite(item.requirementQuantity) &&
		item.requirementQuantity >= 0
			? Math.min(10_000_000_000, item.requirementQuantity)
			: undefined;
	return {
		id: item.id,
		name: item.name,
		quantity: item.quantity,
		unit: item.unit,
		checked: item.checked,
		...(note !== undefined ? { note } : {}),
		...(store !== undefined ? { store } : {}),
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
}

function syncShoppingItemKeys(target: ShoppingItem, values: ShoppingItem): ShoppingItem {
	const canonical = toCanonicalShoppingItem(values);
	for (const key of Object.keys(target) as Array<keyof ShoppingItem>) delete target[key];
	Object.assign(target, canonical);
	return target;
}

const DEFAULT_RESTOCK_BY_UNIT: Record<string, number> = {
	mg: 1_000,
	g: 500,
	oz: 16,
	ml: 500,
	'fl oz': 16,
	tsp: 12,
	tbsp: 4
};

const PANTRY_STEP_BY_UNIT: Record<string, number> = {
	cup: 0.25,
	lb: 0.25,
	kg: 0.25,
	l: 0.25,
	qt: 0.25,
	gal: 0.25,
	tbsp: 0.5,
	tsp: 0.5,
	g: 50,
	ml: 50,
	mg: 100
};

export function defaultRestockQuantity(unit: string | UnitInfo): number {
	const parsedUnit = typeof unit === 'string' ? unitInfo(unit) : unit;
	return DEFAULT_RESTOCK_BY_UNIT[parsedUnit.display] ?? 1;
}

/**
 * Resolve a deterministic inline pantry stepper increment for `unit` and current `quantity`.
 * Uses unit-appropriate step sizes and falls back to `0.25` for `1`-step units currently holding
 * a positive fractional quantity below `1` so a single decrement does not clamp straight to `0`.
 */
export function pantryQuantityStep(unit: string | UnitInfo, quantity?: number): number {
	const parsedUnit = typeof unit === 'string' ? unitInfo(unit) : unit;
	const baseStep = PANTRY_STEP_BY_UNIT[parsedUnit.display] ?? 1;
	if (
		baseStep === 1 &&
		quantity !== undefined &&
		Number.isFinite(quantity) &&
		quantity > 0 &&
		quantity < 1
	) {
		return 0.25;
	}
	return baseStep;
}

/**
 * Resolve the positive restock baseline (in `next.unit`) when adding or editing a pantry lot.
 * Positive stock updates the baseline to the new quantity; zero stock preserves any prior
 * positive baseline across compatible units so marking a lot depleted keeps its refill size.
 */
export function resolvePantryRestockBaseline(
	next: Pick<Ingredient, 'name' | 'quantity' | 'unit' | 'restockQuantity'>,
	previous?: Ingredient
): number | undefined {
	if (Number.isFinite(next.quantity) && next.quantity > 0) {
		const clamped = roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, next.quantity));
		return clamped > 0 ? clamped : undefined;
	}
	if (
		next.restockQuantity !== undefined &&
		Number.isFinite(next.restockQuantity) &&
		next.restockQuantity > 0
	) {
		const clamped = roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, next.restockQuantity));
		return clamped > 0 ? clamped : undefined;
	}
	if (previous && normalizeName(previous.name) === normalizeName(next.name)) {
		const priorBaseline =
			previous.restockQuantity !== undefined &&
			Number.isFinite(previous.restockQuantity) &&
			previous.restockQuantity > 0
				? previous.restockQuantity
				: Number.isFinite(previous.quantity) && previous.quantity > 0
					? previous.quantity
					: undefined;
		if (priorBaseline !== undefined) {
			const converted =
				previous.unit.trim() === next.unit.trim()
					? priorBaseline
					: convertCompatibleQuantity(priorBaseline, previous.unit, next.unit);
			if (converted !== undefined && Number.isFinite(converted) && converted > 0) {
				const clamped = roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, converted));
				return clamped > 0 ? clamped : undefined;
			}
		}
	}
	return undefined;
}

function stableHash(value: string): string {
	let hash = 0xcbf29ce484222325n;
	for (const byte of new TextEncoder().encode(value)) {
		hash ^= BigInt(byte);
		hash = BigInt.asUintN(64, hash * 0x100000001b3n);
	}
	return hash.toString(36);
}

function generatedShoppingId(sourceKey: string, key: string): string {
	const parts = splitBucketKey(key);
	const hashInput = parts ? `${parts.ingredient}\u0000${parts.dimension}` : key;
	return `generated-${stableHash(`${sourceKey}\u0000${hashInput}`)}`;
}

function nextFreeGeneratedId(sourceKey: string, key: string, usedIds: Set<string>): string {
	const baseId = generatedShoppingId(sourceKey, key);
	let candidate = baseId;
	let suffix = 2;
	while (usedIds.has(candidate)) candidate = `${baseId}-${suffix++}`;
	usedIds.add(candidate);
	return candidate;
}

function shoppingTombstoneKey(
	item: Pick<ShoppingItem, 'name' | 'unit' | 'requirementKey'>
): string {
	return item.requirementKey
		? normalizeLegacyBucketKey(item.requirementKey)
		: bucketKey(item.name, item.unit);
}

export const MAX_DISMISSED_SHOPPING_SCOPES = 200;
export const MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE = 1_000;

export type ShoppingDismissalLimit = 'scopes' | 'entries';

export type ShoppingDismissalResult =
	| {
			ok: true;
			recorded: boolean;
			dismissedShopping: AppState['dismissedShopping'];
	  }
	| {
			ok: false;
			limit: ShoppingDismissalLimit;
			dismissedShopping: AppState['dismissedShopping'];
	  };

export type DeleteShoppingRowResult = {
	shopping: ShoppingItem[];
	dismissedShopping: AppState['dismissedShopping'];
	removed: boolean;
	dismissalLimit?: ShoppingDismissalLimit;
};

export function shoppingDismissalLimitMessage(limit: ShoppingDismissalLimit): string {
	return limit === 'scopes'
		? `Your kitchen can remember dismissed items across up to ${MAX_DISMISSED_SHOPPING_SCOPES} lists. Rebuild an older list to make room.`
		: `This list can remember up to ${MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE.toLocaleString('en-US')} dismissed items. Rebuild this list to make room.`;
}

/** Return whether a scoped shopping row matches an active dismissal tombstone. */
export function isShoppingItemDismissed(
	dismissedShopping: AppState['dismissedShopping'],
	item: Pick<ShoppingItem, 'sourceKey' | 'name' | 'unit' | 'requirementKey'>
): boolean {
	if (!item.sourceKey) return false;
	const dismissedKeys = dismissedKeysForScope(dismissedShopping, item.sourceKey);
	if (dismissedKeys.length === 0) return false;
	return dismissedKeys.includes(shoppingTombstoneKey(item));
}

/**
 * Build a per-scope cached matcher for active shopping dismissal tombstones so repeated
 * lookups across many shopping rows avoid rebuilding normalized key arrays on every call.
 */
export function createShoppingDismissalMatcher(
	dismissedShopping: AppState['dismissedShopping']
): (item: Pick<ShoppingItem, 'sourceKey' | 'name' | 'unit' | 'requirementKey'>) => boolean {
	if (!dismissedShopping) {
		return () => false;
	}
	const scopeCache = new Map<string, ReadonlySet<string>>();
	return (item) => {
		if (!item.sourceKey) return false;
		const scope = item.sourceKey.trim();
		if (!scope) return false;
		let dismissedSet = scopeCache.get(scope);
		if (dismissedSet === undefined) {
			dismissedSet = new Set(dismissedKeysForScope(dismissedShopping, scope));
			scopeCache.set(scope, dismissedSet);
		}
		if (dismissedSet.size === 0) return false;
		return dismissedSet.has(shoppingTombstoneKey(item));
	};
}

/** Return normalized requirement keys tombstoned in a shopping scope. */
export function dismissedKeysForScope(
	dismissedShopping: AppState['dismissedShopping'],
	sourceKey: string
): string[] {
	const scope = sourceKey.trim();
	const scopeEntries = scope ? dismissedShopping?.[scope] : undefined;
	if (!scopeEntries) return [];
	return Object.entries(scopeEntries)
		.filter(([, dismissed]) => dismissed === true)
		.map(([key]) => normalizeLegacyBucketKey(key));
}

/**
 * Record a per-scope tombstone for an unchecked generated shopping row so refreshes do not
 * regenerate it, returning an explicit capacity failure when 200 scopes or 1,000 entries in a
 * scope would be exceeded.
 */
export function recordShoppingDismissal(
	dismissedShopping: AppState['dismissedShopping'],
	item: Pick<ShoppingItem, 'checked' | 'sourceKey' | 'name' | 'unit' | 'requirementKey'>
): ShoppingDismissalResult {
	if (item.checked || !item.sourceKey) {
		return { ok: true, recorded: false, dismissedShopping };
	}
	const scope = item.sourceKey.trim();
	const key = shoppingTombstoneKey(item);
	if (!scope || !key) {
		return { ok: true, recorded: false, dismissedShopping };
	}
	if (scope.length > 200) {
		return { ok: false, limit: 'scopes', dismissedShopping };
	}
	if (key.length > 260) {
		return { ok: false, limit: 'entries', dismissedShopping };
	}
	const nextScopes: Record<string, Record<string, boolean>> = {};
	for (const [existingScope, entries] of Object.entries(dismissedShopping ?? {})) {
		const active = Object.fromEntries(Object.entries(entries).filter(([, v]) => v === true));
		if (Object.keys(active).length > 0) nextScopes[existingScope] = active;
	}
	const existingEntries = nextScopes[scope] ?? {};
	const matchingLegacyKey = Object.keys(existingEntries).find(
		(existingKey) => normalizeLegacyBucketKey(existingKey) === key
	);
	if (!nextScopes[scope] && Object.keys(nextScopes).length >= MAX_DISMISSED_SHOPPING_SCOPES) {
		return { ok: false, limit: 'scopes', dismissedShopping };
	}
	if (
		!existingEntries[key] &&
		!matchingLegacyKey &&
		Object.keys(existingEntries).length >= MAX_DISMISSED_SHOPPING_KEYS_PER_SCOPE
	) {
		return { ok: false, limit: 'entries', dismissedShopping };
	}
	if (matchingLegacyKey && matchingLegacyKey !== key) {
		const { [matchingLegacyKey]: _legacy, ...restEntries } = existingEntries;
		nextScopes[scope] = { ...restEntries, [key]: true };
	} else {
		nextScopes[scope] = { ...existingEntries, [key]: true };
	}
	return { ok: true, recorded: true, dismissedShopping: nextScopes };
}

/** Clear a per-scope tombstone when a dismissed shopping row is undone or explicitly upserted. */
export function clearShoppingDismissal(
	dismissedShopping: AppState['dismissedShopping'],
	item: Pick<ShoppingItem, 'sourceKey' | 'name' | 'unit' | 'requirementKey'>
): AppState['dismissedShopping'] {
	if (!dismissedShopping || !item.sourceKey) return dismissedShopping;
	const scope = item.sourceKey.trim();
	if (!dismissedShopping[scope]) return dismissedShopping;
	const targetKey = shoppingTombstoneKey(item);
	const nextScopes: Record<string, Record<string, boolean>> = {};
	for (const [existingScope, entries] of Object.entries(dismissedShopping)) {
		const filtered = Object.fromEntries(
			Object.entries(entries).filter(
				([key, dismissed]) =>
					dismissed === true &&
					!(existingScope === scope && normalizeLegacyBucketKey(key) === targetKey)
			)
		);
		if (Object.keys(filtered).length > 0) nextScopes[existingScope] = filtered;
	}
	return Object.keys(nextScopes).length > 0 ? nextScopes : undefined;
}

/** Clear all tombstones for a scope when the user explicitly rebuilds that shopping list. */
export function clearScopeDismissals(
	dismissedShopping: AppState['dismissedShopping'],
	sourceKey: string
): AppState['dismissedShopping'] {
	const scope = sourceKey.trim();
	if (!scope || !dismissedShopping || !dismissedShopping[scope]) return dismissedShopping;
	const nextScopes: Record<string, Record<string, boolean>> = {};
	for (const [existingScope, entries] of Object.entries(dismissedShopping)) {
		if (existingScope === scope) continue;
		const filtered = Object.fromEntries(
			Object.entries(entries).filter(([, dismissed]) => dismissed === true)
		);
		if (Object.keys(filtered).length > 0) nextScopes[existingScope] = filtered;
	}
	return Object.keys(nextScopes).length > 0 ? nextScopes : undefined;
}

export type PantrySort = 'category' | 'location' | 'expires' | 'name' | 'added';
export type PantryStockFilter = 'all' | 'in-stock' | 'low-stock' | 'out-of-stock';

export const UNASSIGNED_PANTRY_LOCATION_KEY = 'unassigned';
export const UNASSIGNED_PANTRY_LOCATION_LABEL = 'Unassigned';

export type PantryDraft = {
	id: string;
	name?: string;
	fallbackQuantity?: number;
	quantity: number | string | null;
	minQuantity?: number | string | null;
	unit: string;
	category: string;
	location?: string;
	expires: string;
};

export type PantryDraftFallback = {
	name?: string;
	quantity?: number;
};

export type PantryCategoryOption = {
	key: string;
	label: string;
	count: number;
};

export type PantryCategoryGroup = {
	key: string;
	label: string;
	count: number;
	items: Ingredient[];
};

export type PantryLocationOption = {
	key: string;
	label: string;
	count: number;
};

export type PantryLocationGroup = {
	key: string;
	label: string;
	count: number;
	items: Ingredient[];
};

export type PantryStockSummary = {
	total: number;
	inStock: number;
	lowStock: number;
	depleted: number;
};

export function isPantryItemLowStock(item: Ingredient, now: Date = new Date()): boolean {
	if (!Number.isFinite(item.quantity) || item.quantity <= 0) return false;
	if (
		item.minQuantity === undefined ||
		!Number.isFinite(item.minQuantity) ||
		item.minQuantity <= 0
	) {
		return false;
	}
	if (expiryStatus(item.expires, now) === 'expired') return false;
	return item.quantity < item.minQuantity;
}

export function normalizePantryDraft(
	draft: Pick<PantryDraft, 'quantity' | 'unit' | 'category' | 'expires'> & {
		name: string;
		location?: string | null;
		fallbackQuantity?: number;
		minQuantity?: number | string | null;
	},
	fallback?: PantryDraftFallback | string
): Pick<
	Ingredient,
	'name' | 'quantity' | 'unit' | 'category' | 'location' | 'expires' | 'minQuantity'
>;
export function normalizePantryDraft(
	draft: Pick<PantryDraft, 'quantity' | 'unit' | 'category' | 'expires'> & {
		name?: string | null;
		location?: string | null;
		fallbackQuantity?: number;
		minQuantity?: number | string | null;
	},
	fallback: string | { name: string; quantity?: number }
): Pick<
	Ingredient,
	'name' | 'quantity' | 'unit' | 'category' | 'location' | 'expires' | 'minQuantity'
>;
export function normalizePantryDraft(
	draft: Pick<PantryDraft, 'quantity' | 'unit' | 'category' | 'expires'> & {
		location?: string | null;
		minQuantity?: number | string | null;
	}
): Pick<Ingredient, 'quantity' | 'unit' | 'category' | 'location' | 'expires' | 'minQuantity'>;
export function normalizePantryDraft(
	draft: Pick<PantryDraft, 'quantity' | 'unit' | 'category' | 'expires'> & {
		name?: string | null;
		location?: string | null;
		fallbackQuantity?: number;
		minQuantity?: number | string | null;
	},
	fallback?: PantryDraftFallback | string
): Pick<Ingredient, 'quantity' | 'unit' | 'category' | 'location' | 'expires' | 'minQuantity'> & {
	name?: string;
};
export function normalizePantryDraft(
	draft: Pick<PantryDraft, 'quantity' | 'unit' | 'category' | 'expires'> & {
		name?: string | null;
		location?: string | null;
		fallbackQuantity?: number;
		minQuantity?: number | string | null;
	},
	fallback?: PantryDraftFallback | string
): Pick<Ingredient, 'quantity' | 'unit' | 'category' | 'location' | 'expires' | 'minQuantity'> & {
	name?: string;
} {
	const fallbackObj: PantryDraftFallback | undefined =
		typeof fallback === 'string' ? { name: fallback } : fallback;
	const rawFallbackQuantity = fallbackObj?.quantity ?? draft.fallbackQuantity;
	const clampedFallbackQuantity =
		typeof rawFallbackQuantity === 'number' && Number.isFinite(rawFallbackQuantity)
			? Math.max(0, Math.min(rawFallbackQuantity, 1_000_000))
			: 0;
	const defaultQuantity = Object.is(clampedFallbackQuantity, -0) ? 0 : clampedFallbackQuantity;
	const parsedQuantity =
		draft.quantity === null ||
		draft.quantity === undefined ||
		(typeof draft.quantity === 'string' && draft.quantity.trim() === '')
			? Number.NaN
			: Number(draft.quantity);
	const clampedQuantity = Number.isFinite(parsedQuantity)
		? Math.max(0, Math.min(parsedQuantity, 1_000_000))
		: defaultQuantity;
	const quantity = Object.is(clampedQuantity, -0) ? 0 : clampedQuantity;
	const parsedMinQuantity =
		draft.minQuantity === null ||
		draft.minQuantity === undefined ||
		(typeof draft.minQuantity === 'string' && draft.minQuantity.trim() === '')
			? Number.NaN
			: Number(draft.minQuantity);
	const minQuantity =
		Number.isFinite(parsedMinQuantity) && parsedMinQuantity > 0
			? Math.min(parsedMinQuantity, 1_000_000)
			: undefined;
	const unit = (draft.unit ?? '').trim().slice(0, 40) || 'piece';
	const category = (draft.category ?? '').trim().slice(0, 100) || 'Pantry';
	const location =
		typeof draft.location === 'string' ? canonicalizePantryLocation(draft.location) : undefined;
	const expires = (draft.expires ?? '').trim().slice(0, 50) || undefined;
	const hasName = draft.name !== undefined || fallbackObj?.name !== undefined;
	const fallbackName = (fallbackObj?.name ?? '').trim().slice(0, 200).trim();
	const trimmedDraftName =
		typeof draft.name === 'string' ? draft.name.trim().slice(0, 200).trim() : '';
	const name = hasName ? trimmedDraftName || fallbackName || 'Ingredient' : undefined;
	return {
		...(name !== undefined ? { name } : {}),
		quantity,
		unit,
		category,
		...(location ? { location } : {}),
		...(expires ? { expires } : {}),
		...(minQuantity !== undefined ? { minQuantity } : {})
	};
}

export function summarizePantryStock(
	pantry: Ingredient[],
	now: Date = new Date()
): PantryStockSummary {
	let inStock = 0;
	let lowStock = 0;
	let depleted = 0;
	for (const item of pantry) {
		if (Number.isFinite(item.quantity) && item.quantity > 0) {
			inStock += 1;
			if (isPantryItemLowStock(item, now)) lowStock += 1;
		} else {
			depleted += 1;
		}
	}
	return { total: pantry.length, inStock, lowStock, depleted };
}

export function listPantryCategories(
	pantry: Ingredient[],
	activeCategory = 'all'
): PantryCategoryOption[] {
	const byKey = new Map<string, PantryCategoryOption>();
	for (const item of pantry) {
		const label = item.category?.trim() || 'Pantry';
		const key = label.toLowerCase();
		const existing = byKey.get(key);
		if (existing) existing.count += 1;
		else byKey.set(key, { key, label, count: 1 });
	}
	const activeTrimmed = activeCategory.trim();
	const activeKey = activeTrimmed.toLowerCase();
	if (activeTrimmed && activeKey !== 'all' && !byKey.has(activeKey)) {
		byKey.set(activeKey, { key: activeKey, label: activeTrimmed, count: 0 });
	}
	return Array.from(byKey.values()).sort((a, b) => pantryDefaultCollator.compare(a.label, b.label));
}

const canonicalLocationOrder = new Map<string, number>(
	CANONICAL_PANTRY_LOCATIONS.map((label, index) => [label.toLowerCase(), index])
);

function comparePantryLocationLabels(a: string, b: string): number {
	const rankA = canonicalLocationOrder.get(a.toLowerCase());
	const rankB = canonicalLocationOrder.get(b.toLowerCase());
	if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
	if (rankA !== undefined) return -1;
	if (rankB !== undefined) return 1;
	return comparePantryText(a, b);
}

export function listPantryLocations(
	pantry: Ingredient[],
	activeLocation = 'all'
): PantryLocationOption[] {
	const byKey = new Map<string, PantryLocationOption>();
	let unassignedCount = 0;
	for (const item of pantry) {
		const label = item.location?.trim();
		if (!label) {
			unassignedCount += 1;
			continue;
		}
		const key = label.toLowerCase();
		if (key === UNASSIGNED_PANTRY_LOCATION_KEY) {
			unassignedCount += 1;
			continue;
		}
		const existing = byKey.get(key);
		if (existing) existing.count += 1;
		else byKey.set(key, { key, label, count: 1 });
	}
	const activeTrimmed = activeLocation.trim();
	const activeKey = activeTrimmed.toLowerCase();
	if (
		activeTrimmed &&
		activeKey !== 'all' &&
		activeKey !== UNASSIGNED_PANTRY_LOCATION_KEY &&
		!byKey.has(activeKey)
	) {
		byKey.set(activeKey, { key: activeKey, label: activeTrimmed, count: 0 });
	}
	const options = Array.from(byKey.values()).sort((a, b) =>
		comparePantryLocationLabels(a.label, b.label)
	);
	if (pantry.length > 0 || activeKey === UNASSIGNED_PANTRY_LOCATION_KEY) {
		options.push({
			key: UNASSIGNED_PANTRY_LOCATION_KEY,
			label: UNASSIGNED_PANTRY_LOCATION_LABEL,
			count: unassignedCount
		});
	}
	return options;
}

export function filterPantryItems(
	pantry: Ingredient[],
	filters: {
		query?: string;
		category?: string;
		location?: string;
		expiry?: string;
		stock?: string;
	},
	now: Date = new Date()
): Ingredient[] {
	const search = (filters.query ?? '').trim().toLowerCase();
	const selectedCategory = (filters.category ?? 'all').trim().toLowerCase() || 'all';
	const selectedLocation = (filters.location ?? 'all').trim().toLowerCase() || 'all';
	const selectedExpiry = (filters.expiry ?? 'all').trim().toLowerCase() || 'all';
	const selectedStock = (filters.stock ?? 'all').trim().toLowerCase() || 'all';
	return pantry.filter((item) => {
		const itemCategory = item.category?.trim() || 'Pantry';
		const itemLocation = item.location?.trim() || '';
		const isInStock = Number.isFinite(item.quantity) && item.quantity > 0;
		if (selectedStock === 'in-stock' && !isInStock) {
			return false;
		}
		if (selectedStock === 'low-stock' && !isPantryItemLowStock(item, now)) {
			return false;
		}
		if ((selectedStock === 'out-of-stock' || selectedStock === 'depleted') && isInStock) {
			return false;
		}
		if ((selectedExpiry === 'soon' || selectedExpiry === 'expired') && !isInStock) {
			return false;
		}
		if (selectedExpiry !== 'all' && expiryStatus(item.expires, now) !== selectedExpiry) {
			return false;
		}
		if (selectedCategory !== 'all' && itemCategory.toLowerCase() !== selectedCategory) {
			return false;
		}
		if (selectedLocation === UNASSIGNED_PANTRY_LOCATION_KEY) {
			if (itemLocation && itemLocation.toLowerCase() !== UNASSIGNED_PANTRY_LOCATION_KEY) {
				return false;
			}
		} else if (selectedLocation !== 'all' && itemLocation.toLowerCase() !== selectedLocation) {
			return false;
		}
		if (
			search &&
			!`${item.name} ${itemCategory} ${itemLocation} ${item.unit}`.toLowerCase().includes(search)
		) {
			return false;
		}
		return true;
	});
}

function pantryExpiryOrdinal(expires?: string): number {
	if (!expires?.trim()) return Number.MAX_SAFE_INTEGER;
	const parsed = parseCalendarDate(expires);
	return parsed ? dateOrdinal(parsed) : Number.MAX_SAFE_INTEGER;
}

const pantryBaseCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
const pantryDefaultCollator = new Intl.Collator();

function comparePantryText(a: string, b: string): number {
	return pantryBaseCollator.compare(a, b) || pantryDefaultCollator.compare(a, b);
}

export function groupPantryByCategory(pantry: Ingredient[]): PantryCategoryGroup[] {
	const byKey = new Map<
		string,
		{
			key: string;
			label: string;
			entries: Array<{
				item: Ingredient;
				index: number;
				expiryOrdinal: number;
				trimmedName: string;
			}>;
		}
	>();
	pantry.forEach((item, index) => {
		const label = item.category?.trim() || 'Pantry';
		const key = label.toLowerCase();
		const expiryOrdinal = pantryExpiryOrdinal(item.expires);
		const trimmedName = item.name.trim();
		const existing = byKey.get(key);
		if (existing) {
			existing.entries.push({ item, index, expiryOrdinal, trimmedName });
		} else {
			byKey.set(key, {
				key,
				label,
				entries: [{ item, index, expiryOrdinal, trimmedName }]
			});
		}
	});
	return Array.from(byKey.values())
		.sort((a, b) => comparePantryText(a.label, b.label))
		.map((group) => {
			const items = [...group.entries]
				.sort(
					(a, b) =>
						comparePantryText(a.trimmedName, b.trimmedName) ||
						a.expiryOrdinal - b.expiryOrdinal ||
						a.index - b.index
				)
				.map((entry) => entry.item);
			return {
				key: group.key,
				label: group.label,
				count: items.length,
				items
			};
		});
}

export function groupPantryByLocation(pantry: Ingredient[]): PantryLocationGroup[] {
	const byKey = new Map<
		string,
		{
			key: string;
			label: string;
			entries: Array<{
				item: Ingredient;
				index: number;
				expiryOrdinal: number;
				trimmedName: string;
			}>;
		}
	>();
	const unassignedEntries: Array<{
		item: Ingredient;
		index: number;
		expiryOrdinal: number;
		trimmedName: string;
	}> = [];
	pantry.forEach((item, index) => {
		const label = item.location?.trim() || '';
		const expiryOrdinal = pantryExpiryOrdinal(item.expires);
		const trimmedName = item.name.trim();
		if (!label || label.toLowerCase() === UNASSIGNED_PANTRY_LOCATION_KEY) {
			unassignedEntries.push({ item, index, expiryOrdinal, trimmedName });
			return;
		}
		const key = label.toLowerCase();
		const existing = byKey.get(key);
		if (existing) {
			existing.entries.push({ item, index, expiryOrdinal, trimmedName });
		} else {
			byKey.set(key, { key, label, entries: [{ item, index, expiryOrdinal, trimmedName }] });
		}
	});
	const sortEntries = (
		entries: Array<{
			item: Ingredient;
			index: number;
			expiryOrdinal: number;
			trimmedName: string;
		}>
	) =>
		[...entries]
			.sort(
				(a, b) =>
					comparePantryText(a.trimmedName, b.trimmedName) ||
					a.expiryOrdinal - b.expiryOrdinal ||
					a.index - b.index
			)
			.map((entry) => entry.item);
	const groups: PantryLocationGroup[] = Array.from(byKey.values())
		.sort((a, b) => comparePantryLocationLabels(a.label, b.label))
		.map((group) => {
			const items = sortEntries(group.entries);
			return {
				key: group.key,
				label: group.label,
				count: items.length,
				items
			};
		});
	if (unassignedEntries.length > 0) {
		const items = sortEntries(unassignedEntries);
		groups.push({
			key: UNASSIGNED_PANTRY_LOCATION_KEY,
			label: UNASSIGNED_PANTRY_LOCATION_LABEL,
			count: items.length,
			items
		});
	}
	return groups;
}

export function sortPantryItems(pantry: Ingredient[], sort: PantrySort = 'category'): Ingredient[] {
	if (sort === 'added') return [...pantry];
	if (sort === 'category') {
		return groupPantryByCategory(pantry).flatMap((group) => group.items);
	}
	if (sort === 'location') {
		return groupPantryByLocation(pantry).flatMap((group) => group.items);
	}
	const indexed = pantry.map((item, index) => ({
		item,
		index,
		expiryOrdinal: pantryExpiryOrdinal(item.expires),
		trimmedName: item.name.trim()
	}));
	if (sort === 'expires') {
		indexed.sort(
			(a, b) =>
				a.expiryOrdinal - b.expiryOrdinal ||
				comparePantryText(a.trimmedName, b.trimmedName) ||
				a.index - b.index
		);
	} else {
		indexed.sort(
			(a, b) =>
				comparePantryText(a.trimmedName, b.trimmedName) ||
				a.expiryOrdinal - b.expiryOrdinal ||
				a.index - b.index
		);
	}
	return indexed.map((entry) => entry.item);
}

function isCustomizedRow(
	item: ShoppingItem,
	checkedByBucket?: ReadonlyMap<string, { quantityBase: number }>
): boolean {
	if (item.customized === true) return true;
	if (item.customized === false) return false;
	if (!item.requirementKey) return false;
	const expectedKey = normalizeLegacyBucketKey(item.requirementKey);
	if (bucketKey(item.name, item.unit) !== expectedKey) return true;
	if (
		item.requirementQuantity !== undefined &&
		Number.isFinite(item.requirementQuantity) &&
		Number.isFinite(item.quantity)
	) {
		const itemUnit = unitInfo(item.unit);
		const expectedReqQuantity = Math.min(
			MAX_SHOPPING_QUANTITY,
			roundShoppingQuantity(item.requirementQuantity / itemUnit.factor)
		);
		if (
			item.restockQuantity !== undefined &&
			Number.isFinite(item.restockQuantity) &&
			item.restockQuantity > 0
		) {
			const floorUnit =
				item.restockUnit?.trim().slice(0, 40) || item.unit.trim().slice(0, 40) || 'piece';
			const floorBase = item.restockQuantity * unitInfo(floorUnit).factor;
			const floorInItemUnit = roundShoppingQuantity(
				Math.min(MAX_SHOPPING_QUANTITY, floorBase / itemUnit.factor)
			);
			const maxExpected = Math.max(expectedReqQuantity, floorInItemUnit);
			if ((checkedByBucket?.get(expectedKey)?.quantityBase ?? 0) > 0) {
				if (item.quantity + 1e-6 < expectedReqQuantity || item.quantity - 1e-6 > maxExpected) {
					return true;
				}
			} else if (
				Math.abs(item.quantity - expectedReqQuantity) > 1e-6 &&
				Math.abs(item.quantity - floorInItemUnit) > 1e-6
			) {
				return true;
			}
		} else if (Math.abs(item.quantity - expectedReqQuantity) > 1e-6) {
			return true;
		}
	}
	return false;
}

/**
 * Replace one generated shopping-list scope while retaining manual entries, other scopes,
 * customized active rows, and checked purchases, and suppressing tombstoned `dismissedKeys`:
 * - Customized unchecked rows with `requirementKey` stay in place while their ingredient bucket
 *   still has a positive uncovered remainder (`rawRemainingBase > 0` after pantry stock and
 *   checked purchases in the same scope), and are retired once their requirement becomes inactive
 *   or is fully covered by checked rows in the same scope.
 * - Legacy customized unchecked rows lacking `requirementKey` cannot be mapped reliably back to
 *   their pre-edit ingredient bucket after a name/unit edit, so they are kept verbatim while the
 *   scope remains active (`additionBuckets.size > 0`).
 * - Checked purchases credit `item.requirementKey` and follow unchecked items.
 */
export function reconcileShoppingList(
	existing: ShoppingItem[],
	additions: ShoppingItem[],
	sourceKey: string,
	dismissedKeysOrOptions?:
		| Iterable<string>
		| {
				resetEdits?: boolean;
				floorItems?: Iterable<ShoppingItem>;
				noteItems?: Iterable<ShoppingItem>;
		  },
	options?: {
		resetEdits?: boolean;
		floorItems?: Iterable<ShoppingItem>;
		noteItems?: Iterable<ShoppingItem>;
	}
): ShoppingItem[] {
	const isDismissedKeyIterable =
		dismissedKeysOrOptions !== undefined &&
		typeof (dismissedKeysOrOptions as Iterable<string>)[Symbol.iterator] === 'function';
	const dismissedKeys = isDismissedKeyIterable
		? (dismissedKeysOrOptions as Iterable<string>)
		: undefined;
	const resolvedOptions =
		options ??
		(isDismissedKeyIterable
			? undefined
			: (dismissedKeysOrOptions as
					| {
							resetEdits?: boolean;
							floorItems?: Iterable<ShoppingItem>;
							noteItems?: Iterable<ShoppingItem>;
					  }
					| undefined));
	const resetEdits = Boolean(resolvedOptions?.resetEdits);
	const dismissedSet = new Set(Array.from(dismissedKeys ?? [], normalizeLegacyBucketKey));
	const floorsByBucket = new Map<
		string,
		{
			id: string;
			name: string;
			quantityBase: number;
			unit: string;
			unitInfo: UnitInfo;
			category?: string;
			sample?: boolean;
			restockSample?: boolean;
		}
	>();
	for (const item of [
		...existing.filter((entry) => entry.sourceKey === sourceKey),
		...(resolvedOptions?.floorItems ?? []),
		...additions
	]) {
		if (
			item.restockQuantity !== undefined &&
			Number.isFinite(item.restockQuantity) &&
			item.restockQuantity > 0
		) {
			const floorUnit =
				item.restockUnit?.trim().slice(0, 40) || item.unit.trim().slice(0, 40) || 'piece';
			const floorUnitInfo = unitInfo(floorUnit);
			const originName =
				item.customized && item.requirementKey
					? (splitBucketKey(normalizeLegacyBucketKey(item.requirementKey))?.ingredient ?? item.name)
					: item.name;
			const floorKey = bucketKeyForUnit(originName, floorUnitInfo);
			const floorBase = item.restockQuantity * floorUnitInfo.factor;
			const cat = specificCategory(item.category);
			const restockSample =
				item.restockSample !== undefined ? item.restockSample : item.sample ? true : undefined;
			const prevFloor = floorsByBucket.get(floorKey);
			if (!prevFloor) {
				floorsByBucket.set(floorKey, {
					id: item.id,
					name: originName,
					quantityBase: floorBase,
					unit: floorUnit,
					unitInfo: floorUnitInfo,
					...(cat ? { category: cat } : {}),
					...(restockSample !== undefined ? { restockSample } : {}),
					...(restockSample ? { sample: true } : {})
				});
			} else {
				if (floorBase > prevFloor.quantityBase) {
					prevFloor.quantityBase = floorBase;
					prevFloor.unit = floorUnit;
					prevFloor.unitInfo = floorUnitInfo;
				}
				if (!prevFloor.category && cat) prevFloor.category = cat;
				if (prevFloor.restockSample === true && restockSample !== true) {
					prevFloor.restockSample = restockSample;
					delete prevFloor.sample;
				}
			}
		}
	}
	const additionBuckets = new Map<
		string,
		{
			item: ShoppingItem;
			normalizedName: string;
			units: UnitInfo[];
			quantityBase: number;
		}
	>();
	for (const addition of additions) {
		if (!Number.isFinite(addition.quantity) || addition.quantity <= 0) continue;
		const normalizedName = normalizeName(addition.name);
		const key = bucketKey(addition.name, addition.unit);
		const unit = unitInfo(addition.unit);
		const bucket = additionBuckets.get(key) ?? {
			item: addition,
			normalizedName,
			units: [],
			quantityBase: 0
		};
		bucket.quantityBase += addition.quantity * unit.factor;
		bucket.units.push(unit);
		additionBuckets.set(key, bucket);
	}

	const checked = existing.filter((item) => item.sourceKey === sourceKey && item.checked);
	const checkedByBucket = new Map<string, { quantityBase: number; units: UnitInfo[] }>();
	for (const item of checked) {
		if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
		const currentKey = bucketKey(item.name, item.unit);
		const currentUnit = unitInfo(item.unit);
		const targetKey = item.requirementKey
			? normalizeLegacyBucketKey(item.requirementKey)
			: currentKey;
		const targetDimension = splitBucketKey(targetKey)?.dimension;
		const checkedBucket = checkedByBucket.get(targetKey) ?? { quantityBase: 0, units: [] };
		let creditBase: number;
		if (targetDimension === undefined || currentUnit.dimension === targetDimension) {
			creditBase = item.quantity * currentUnit.factor;
			checkedBucket.units.push(currentUnit);
		} else if (
			item.requirementQuantity !== undefined &&
			Number.isFinite(item.requirementQuantity) &&
			item.requirementQuantity > 0
		) {
			creditBase = item.requirementQuantity;
		} else {
			creditBase = additionBuckets.get(targetKey)?.quantityBase ?? 0;
		}
		checkedBucket.quantityBase += creditBase;
		checkedByBucket.set(targetKey, checkedBucket);
	}

	const resolveBucketRemainder = (
		key: string,
		bucket: { units: UnitInfo[]; quantityBase: number }
	) => {
		const checkedBucket = checkedByBucket.get(key);
		const rawRemainingBase = bucket.quantityBase - (checkedBucket?.quantityBase ?? 0);
		const resolved = resolveShoppingQuantity(rawRemainingBase, bucket.units, checkedBucket?.units);
		return resolved ? { rawRemainingBase, resolved } : undefined;
	};

	const existingUncheckedIds = new Map<string, string>();
	const existingUncheckedNotes = new Map<string, string>();
	const existingUncheckedStores = new Map<string, string>();
	const recordUncheckedNote = (item: ShoppingItem) => {
		const origKey = item.requirementKey
			? normalizeLegacyBucketKey(item.requirementKey)
			: bucketKey(item.name, item.unit);
		const currentKey = bucketKey(item.name, item.unit);
		const existingNote = normalizeShoppingNote(item.note);
		if (existingNote) {
			if (!existingUncheckedNotes.has(origKey)) existingUncheckedNotes.set(origKey, existingNote);
			if (!existingUncheckedNotes.has(currentKey)) {
				existingUncheckedNotes.set(currentKey, existingNote);
			}
		}
		const existingStore = normalizeShoppingStore(item.store);
		if (existingStore) {
			if (!existingUncheckedStores.has(origKey)) {
				existingUncheckedStores.set(origKey, existingStore);
			}
			if (!existingUncheckedStores.has(currentKey)) {
				existingUncheckedStores.set(currentKey, existingStore);
			}
		}
	};
	const retained: ShoppingItem[] = [];
	const coveredByCustomized = new Set<string>();
	const coveredFloorKeys = new Set<string>();

	for (const item of existing) {
		if (item.sourceKey !== sourceKey || item.checked) {
			retained.push(item);
			continue;
		}
		recordUncheckedNote(item);
		if (!resetEdits && isCustomizedRow(item, checkedByBucket)) {
			const itemFloorKey =
				item.restockQuantity !== undefined &&
				Number.isFinite(item.restockQuantity) &&
				item.restockQuantity > 0
					? bucketKey(
							item.name,
							item.restockUnit?.trim().slice(0, 40) || item.unit.trim().slice(0, 40) || 'piece'
						)
					: undefined;
			if (!item.requirementKey) {
				// Legacy edited rows stay pinned during automatic refreshes, including an empty week.
				// If the name still matches an active requirement, suppress generating a duplicate row.
				if (additionBuckets.size === 0) {
					retained.push({ ...item });
				} else {
					const currentKey = bucketKey(item.name, item.unit);
					const currentIngredient = normalizeName(item.name);
					if (additionBuckets.has(currentKey)) {
						coveredByCustomized.add(currentKey);
						coveredFloorKeys.add(currentKey);
					} else {
						for (const [candidateKey, candidateBucket] of additionBuckets) {
							if (candidateBucket.normalizedName === currentIngredient) {
								coveredByCustomized.add(candidateKey);
								coveredFloorKeys.add(candidateKey);
								break;
							}
						}
					}
					if (itemFloorKey) coveredFloorKeys.add(itemFloorKey);
					retained.push({ ...item });
				}
				continue;
			}

			const origKey = normalizeLegacyBucketKey(item.requirementKey);
			// Keep a pinned row while an automatic refresh finds no active requirements. Explicit
			// regeneration sets resetEdits and reaches the generated/floor paths below instead.
			if (additionBuckets.size === 0) {
				retained.push({ ...item, customized: true, requirementKey: origKey });
				continue;
			}

			// Customized rows with provenance stay while their ingredient bucket has an uncovered deficit.
			const origIngredient = splitBucketKey(origKey)?.ingredient ?? normalizeName(item.name);
			let matchedKey: string | undefined;
			const origBucket = additionBuckets.get(origKey);
			let matchedRemainder = origBucket ? resolveBucketRemainder(origKey, origBucket) : undefined;
			if (matchedRemainder) {
				matchedKey = origKey;
			} else {
				for (const [candidateKey, candidateBucket] of additionBuckets) {
					if (candidateBucket.normalizedName !== origIngredient) continue;
					const candidateRemainder = resolveBucketRemainder(candidateKey, candidateBucket);
					if (candidateRemainder) {
						matchedKey = candidateKey;
						matchedRemainder = candidateRemainder;
						break;
					}
				}
			}
			if (matchedKey && matchedRemainder) {
				coveredByCustomized.add(matchedKey);
				coveredFloorKeys.add(matchedKey);
				if (itemFloorKey) coveredFloorKeys.add(itemFloorKey);
				retained.push({
					...item,
					customized: true,
					requirementKey: matchedKey,
					requirementQuantity: matchedRemainder.rawRemainingBase
				});
			}
			continue;
		}
		if (additionBuckets.size > 0) {
			const origKey = item.requirementKey
				? normalizeLegacyBucketKey(item.requirementKey)
				: bucketKey(item.name, item.unit);
			if (!existingUncheckedIds.has(origKey)) existingUncheckedIds.set(origKey, item.id);
		}
	}

	for (const carryItem of [
		...(resolvedOptions?.noteItems ?? []),
		...(resolvedOptions?.floorItems ?? [])
	]) {
		if (!carryItem.checked) recordUncheckedNote(carryItem);
	}

	const uncheckedRetained = retained.filter((item) => !item.checked).map((item) => ({ ...item }));
	const checkedRetained = retained.filter((item) => item.checked);
	const usedIds = new Set(retained.map((item) => item.id));
	const generated: ShoppingItem[] = [];
	for (const [key, bucket] of additionBuckets) {
		if (coveredByCustomized.has(key)) continue;
		if (dismissedSet.has(key)) {
			coveredFloorKeys.add(key);
			continue;
		}
		const checkedBucket = checkedByBucket.get(key);
		const checkedBase = checkedBucket?.quantityBase ?? 0;
		const rawRemainingBase = bucket.quantityBase - checkedBase;
		const floor = floorsByBucket.get(key);
		const uncoveredFloorBase = floor ? Math.max(0, floor.quantityBase - checkedBase) : 0;
		const uncoveredFloorQty =
			floor && uncoveredFloorBase > 0
				? roundShoppingQuantity(
						Math.min(MAX_SHOPPING_QUANTITY, uncoveredFloorBase / floor.unitInfo.factor)
					)
				: 0;
		const resolved = resolveShoppingQuantity(rawRemainingBase, bucket.units, checkedBucket?.units);
		if (!resolved && uncoveredFloorQty < MIN_SHOPPING_QUANTITY) continue;
		coveredFloorKeys.add(key);
		const reusableId = existingUncheckedIds.get(key);
		let id: string;
		if (reusableId && !usedIds.has(reusableId)) {
			id = reusableId;
			usedIds.add(id);
		} else {
			id = nextFreeGeneratedId(sourceKey, key, usedIds);
		}
		const outputUnit = resolved?.unit ?? floor!.unitInfo;
		let quantity = resolved ? Math.min(MAX_SHOPPING_QUANTITY, resolved.quantity) : 0;
		if (uncoveredFloorBase > 0) {
			const floorInResolvedUnit = roundShoppingQuantity(
				Math.min(MAX_SHOPPING_QUANTITY, uncoveredFloorBase / outputUnit.factor)
			);
			if (floorInResolvedUnit > quantity) quantity = floorInResolvedUnit;
		}
		const cat = specificCategory(bucket.item.category) ?? floor?.category;
		const { customized: _ignored, ...baseItem } = bucket.item;
		const nextRow: ShoppingItem = {
			...baseItem,
			id,
			quantity,
			unit: outputUnit.display,
			checked: false,
			sourceKey,
			requirementKey: key,
			requirementQuantity: Math.max(
				0,
				Math.min(rawRemainingBase, MAX_SHOPPING_QUANTITY * outputUnit.factor)
			)
		};
		delete nextRow.sample;
		const preservedNote =
			normalizeShoppingNote(bucket.item.note) ?? existingUncheckedNotes.get(key);
		if (preservedNote) nextRow.note = preservedNote;
		else delete nextRow.note;
		const preservedStore =
			normalizeShoppingStore(bucket.item.store) ?? existingUncheckedStores.get(key);
		if (preservedStore) nextRow.store = preservedStore;
		else delete nextRow.store;
		if (cat) nextRow.category = cat;
		else delete nextRow.category;
		if (floor && uncoveredFloorQty >= MIN_SHOPPING_QUANTITY) {
			nextRow.restockQuantity = roundShoppingQuantity(
				Math.min(MAX_SHOPPING_QUANTITY, floor.quantityBase / floor.unitInfo.factor)
			);
			nextRow.restockUnit = floor.unit;
			if (floor.restockSample !== undefined) nextRow.restockSample = floor.restockSample;
			else delete nextRow.restockSample;
		} else {
			delete nextRow.restockQuantity;
			delete nextRow.restockUnit;
			delete nextRow.restockSample;
		}
		generated.push(nextRow);
	}

	const fallbackUnscoped: ShoppingItem[] = [];
	let unscopedRetainedByBucket: Map<string, IndexedShoppingBucket> | undefined;
	for (const [key, floor] of floorsByBucket) {
		if (coveredFloorKeys.has(key)) continue;
		const checkedBase = checkedByBucket.get(key)?.quantityBase ?? 0;
		const uncoveredFloorBase = floor.quantityBase - checkedBase;
		const uncoveredQty =
			uncoveredFloorBase > 0
				? roundShoppingQuantity(
						Math.min(MAX_SHOPPING_QUANTITY, uncoveredFloorBase / floor.unitInfo.factor)
					)
				: 0;
		if (uncoveredQty < MIN_SHOPPING_QUANTITY) continue;

		if (!unscopedRetainedByBucket) {
			unscopedRetainedByBucket = new Map();
			for (const entry of uncheckedRetained) {
				if (entry.sourceKey) continue;
				const entryUnit = unitInfo(entry.unit.trim() || 'piece');
				const entryKey = bucketKeyForUnit(entry.name, entryUnit);
				if (!unscopedRetainedByBucket.has(entryKey)) {
					unscopedRetainedByBucket.set(entryKey, { item: entry, unitInfo: entryUnit });
				}
			}
		}

		const existingUnscopedEntry = unscopedRetainedByBucket.get(key);
		if (existingUnscopedEntry) {
			const existingUnscoped = existingUnscopedEntry.item;
			const targetUnit = existingUnscopedEntry.unitInfo;
			const floorInTargetUnit = roundShoppingQuantity(
				Math.min(MAX_SHOPPING_QUANTITY, uncoveredFloorBase / targetUnit.factor)
			);
			if (floorInTargetUnit > existingUnscoped.quantity) {
				existingUnscoped.quantity = floorInTargetUnit;
			}
			if (!specificCategory(existingUnscoped.category) && floor.category) {
				existingUnscoped.category = floor.category;
			}
			const floorNote = existingUncheckedNotes.get(key);
			if (!normalizeShoppingNote(existingUnscoped.note) && floorNote) {
				existingUnscoped.note = floorNote;
			}
			const floorStore = existingUncheckedStores.get(key);
			if (!normalizeShoppingStore(existingUnscoped.store) && floorStore) {
				existingUnscoped.store = floorStore;
			}
			if (existingUnscoped.sample && !floor.sample) {
				delete existingUnscoped.sample;
			}
			continue;
		}

		let id: string;
		if (!usedIds.has(floor.id)) {
			id = floor.id;
			usedIds.add(id);
		} else {
			id = nextFreeItemId(
				{
					id: floor.id,
					name: floor.name,
					quantity: uncoveredQty,
					unit: floor.unit,
					checked: false
				},
				usedIds
			);
		}
		const fallbackNote = existingUncheckedNotes.get(key);
		fallbackUnscoped.push({
			id,
			name: floor.name,
			quantity: uncoveredQty,
			unit: floor.unit,
			checked: false,
			...(fallbackNote ? { note: fallbackNote } : {}),
			...(floor.category ? { category: floor.category } : {}),
			...(floor.sample ? { sample: true } : {})
		});
	}

	return [...uncheckedRetained, ...fallbackUnscoped, ...generated, ...checkedRetained].slice(
		0,
		1_000
	);
}

export type ShoppingItemSnapshot = Pick<
	ShoppingItem,
	| 'name'
	| 'quantity'
	| 'unit'
	| 'note'
	| 'store'
	| 'category'
	| 'sample'
	| 'restockQuantity'
	| 'restockUnit'
	| 'restockSample'
	| 'requirementKey'
	| 'requirementQuantity'
	| 'customized'
>;

export interface ShoppingItemDraft {
	name: string;
	quantity: number | string | null;
	unit: string;
	note?: string;
	store?: string;
}

export const MIN_SHOPPING_QUANTITY = 0.000001;

/** Normalize inline shopping edits while retaining generated-row provenance and restock floors. */
export function normalizeShoppingItem(
	item: ShoppingItem,
	draft?: ShoppingItemDraft | null
): ShoppingItem {
	const prevName = item.name;
	const prevQuantity = item.quantity;
	const prevUnit = item.unit;
	const prevNote = normalizeShoppingNote(item.note);
	const prevStore = normalizeShoppingStore(item.store);
	const wasCustomized = Boolean(item.customized);
	const fallbackName = item.name.trim().slice(0, 200) || 'Shopping item';
	const name = (draft ? draft.name : item.name).trim().slice(0, 200) || fallbackName;
	const unit = (draft ? draft.unit : item.unit).trim().slice(0, 40) || 'piece';
	const note = draft && draft.note !== undefined ? normalizeShoppingNote(draft.note) : prevNote;
	const store =
		draft && draft.store !== undefined ? normalizeShoppingStore(draft.store) : prevStore;
	const rawQuantity: unknown = draft ? draft.quantity : item.quantity;
	const parsed =
		typeof rawQuantity === 'number' ||
		typeof rawQuantity === 'string' ||
		rawQuantity === null ||
		rawQuantity === undefined
			? (parseDraftIngredientQuantity(rawQuantity) ?? Number.NaN)
			: Number.NaN;
	const fallbackQuantity =
		Number.isFinite(item.quantity) &&
		item.quantity >= MIN_SHOPPING_QUANTITY &&
		item.quantity <= MAX_SHOPPING_QUANTITY
			? roundShoppingQuantity(item.quantity)
			: 1;
	const quantity =
		Number.isFinite(parsed) && parsed > 0
			? roundShoppingQuantity(
					Math.max(MIN_SHOPPING_QUANTITY, Math.min(parsed, MAX_SHOPPING_QUANTITY))
				)
			: fallbackQuantity;
	const changed = name !== prevName || quantity !== prevQuantity || unit !== prevUnit;
	const noteChanged = note !== prevNote;
	const storeChanged = store !== prevStore;

	let sample = item.sample;
	let restockSample = item.restockSample;
	if (draft && (changed || noteChanged || storeChanged)) {
		sample = undefined;
		if (restockSample === true) restockSample = undefined;
	}

	let requirementKey = item.requirementKey
		? normalizeLegacyBucketKey(item.requirementKey) || undefined
		: undefined;
	let requirementQuantity = item.requirementQuantity;
	let customized = item.customized;
	if (item.sourceKey && (changed || wasCustomized)) {
		const originName = prevName.trim() ? prevName : name;
		const originUnit = prevUnit.trim() ? prevUnit : unit;
		if (!requirementKey) requirementKey = shoppingRequirementKey(originName, originUnit);
		if (
			requirementQuantity === undefined &&
			item.restockQuantity === undefined &&
			!wasCustomized &&
			Number.isFinite(prevQuantity) &&
			prevQuantity > 0
		) {
			requirementQuantity = Math.min(10_000_000_000, prevQuantity * unitInfo(originUnit).factor);
		}
		customized = true;
	}

	syncShoppingItemKeys(item, {
		id: item.id,
		name,
		quantity,
		unit,
		checked: item.checked,
		note,
		store,
		category: item.category,
		sourceKey: item.sourceKey,
		sample,
		restockQuantity: item.restockQuantity,
		restockUnit: item.restockUnit,
		restockSample,
		requirementKey,
		requirementQuantity,
		customized
	});
	if (draft) {
		draft.name = name;
		draft.unit = unit;
		draft.quantity = quantity;
		if (draft.note !== undefined) {
			if (note !== undefined) draft.note = note;
			else delete draft.note;
		}
		if (draft.store !== undefined) {
			if (store !== undefined) draft.store = store;
			else delete draft.store;
		}
	}
	return item;
}

/** Toggle a shopping item's checked state and promote sample provenance once checked. */
export function setShoppingItemChecked(item: ShoppingItem, checked = !item.checked): ShoppingItem {
	item.checked = checked;
	if (checked) {
		delete item.sample;
		delete item.restockSample;
	}
	return item;
}

/** Capture editable fields and provenance before inline editing begins. */
export function snapshotShoppingItem(item: ShoppingItem): ShoppingItemSnapshot {
	const note = normalizeShoppingNote(item.note);
	const store = normalizeShoppingStore(item.store);
	return {
		name: item.name,
		quantity: item.quantity,
		unit: item.unit,
		...(note !== undefined ? { note } : {}),
		...(store !== undefined ? { store } : {}),
		...(item.category !== undefined ? { category: item.category } : {}),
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

/** Restore editable fields and provenance from a pre-edit snapshot. */
export function revertShoppingItem(
	item: ShoppingItem,
	snapshot: ShoppingItemSnapshot
): ShoppingItem {
	const name = snapshot.name.trim().slice(0, 200) || 'Shopping item';
	const unit = snapshot.unit.trim().slice(0, 40) || 'piece';
	const quantity =
		Number.isFinite(snapshot.quantity) && snapshot.quantity > 0
			? roundShoppingQuantity(
					Math.max(MIN_SHOPPING_QUANTITY, Math.min(snapshot.quantity, MAX_SHOPPING_QUANTITY))
				)
			: 1;
	return syncShoppingItemKeys(item, {
		id: item.id,
		name,
		quantity,
		unit,
		checked: item.checked,
		note: snapshot.note,
		store: snapshot.store,
		category: snapshot.category,
		sourceKey: item.sourceKey,
		sample: snapshot.sample,
		restockQuantity: snapshot.restockQuantity,
		restockUnit: snapshot.restockUnit,
		restockSample: snapshot.restockSample,
		requirementKey: snapshot.requirementKey,
		requirementQuantity: snapshot.requirementQuantity,
		customized: snapshot.customized
	});
}

export type ShoppingFilter = 'all' | 'unpurchased';

export const MANUAL_SHOPPING_SCOPE = 'manual';

export type ShoppingDishLink = {
	id: string;
	title: string;
	servings?: number;
	mealId?: string;
};

export type ShoppingItemAttribution =
	| {
			kind: 'manual';
			label: string;
			dishes: ShoppingDishLink[];
			qualifier?: string;
	  }
	| {
			kind: 'recipe';
			sourceKey: string;
			label: string;
			dishes: ShoppingDishLink[];
			qualifier?: string;
	  }
	| {
			kind: 'meal-plan';
			sourceKey: string;
			scopeKind: 'week' | 'range';
			dateLabel: string;
			label: string;
			dishes: ShoppingDishLink[];
			qualifier?: string;
	  };

export type ShoppingSourceScopeOption = {
	key: string;
	shortLabel: string;
	optionLabel: string;
	count: number;
	uncheckedCount: number;
	clearable: boolean;
};

export type ShoppingAttributionBucket = {
	dishes: ShoppingDishLink[];
	qualifier?: string;
};

export type ShoppingAttributionIndex = ReadonlyMap<
	string,
	ReadonlyMap<string, ShoppingAttributionBucket>
>;

const shoppingShortDateFormatter = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC'
});

/** Count remaining unpurchased rows in a shopping list. */
export function countRemainingShoppingItems(
	shopping: readonly Pick<ShoppingItem, 'checked'>[]
): number {
	let remaining = 0;
	for (const item of shopping) {
		if (!item.checked) remaining += 1;
	}
	return remaining;
}

export type ShoppingSort = 'unpurchased-first' | 'name' | 'order';

export type FilterShoppingOptions = {
	query?: string;
	storeFilter?: string;
	recipesById?: ReadonlyMap<
		string,
		Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
	>;
	meals?: readonly Meal[];
	attributionIndex?: ShoppingAttributionIndex;
	pinnedIds?: Iterable<string>;
	alwaysVisibleIds?: Iterable<string>;
};

export type SortShoppingOptions = {
	pinnedRow?: { id: string; index: number } | null;
};

function normalizeShoppingSearchText(raw: string | undefined): string {
	return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().toLowerCase() : '';
}

function shoppingItemMatchesQuery(
	item: ShoppingItem,
	normalizedQuery: string,
	recipesById?: ReadonlyMap<
		string,
		Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
	>,
	attributionIndex?: ShoppingAttributionIndex
): boolean {
	if (normalizeShoppingSearchText(item.name).includes(normalizedQuery)) return true;
	if (item.note && normalizeShoppingSearchText(item.note).includes(normalizedQuery)) return true;
	if (item.store && normalizeShoppingSearchText(item.store).includes(normalizedQuery)) return true;
	const sourceKey = item.sourceKey;
	if (!sourceKey) return false;
	if (sourceKey.startsWith('recipe:')) {
		const recipe = recipesById ? resolveShoppingRecipeScope(sourceKey, recipesById) : undefined;
		if (recipe && normalizeShoppingSearchText(recipe.title).includes(normalizedQuery)) return true;
		const scopeMap = attributionIndex?.get(sourceKey);
		if (scopeMap && item.name.trim()) {
			const bucket = scopeMap.get(bucketKey(item.name, item.unit.trim() || 'piece'));
			if (bucket) {
				if (
					bucket.qualifier &&
					normalizeShoppingSearchText(bucket.qualifier).includes(normalizedQuery)
				) {
					return true;
				}
				for (const dish of bucket.dishes) {
					if (normalizeShoppingSearchText(dish.title).includes(normalizedQuery)) return true;
				}
			}
		}
		return false;
	}
	const scope = parseMealPlanScope(sourceKey);
	if (!scope) return false;
	const scopeMap = attributionIndex?.get(scope.sourceKey);
	if (!scopeMap || !item.name.trim()) return false;
	const bucket = scopeMap.get(bucketKey(item.name, item.unit.trim() || 'piece'));
	if (!bucket) return false;
	if (bucket.qualifier && normalizeShoppingSearchText(bucket.qualifier).includes(normalizedQuery)) {
		return true;
	}
	for (const dish of bucket.dishes) {
		if (normalizeShoppingSearchText(dish.title).includes(normalizedQuery)) return true;
	}
	return false;
}

/** Filter shopping rows according to purchase status, source scope, store bucket, and optional search query. */
export function filterShoppingItems(
	shopping: ShoppingItem[],
	filter: ShoppingFilter,
	sourceFilter = 'all',
	options?: FilterShoppingOptions
): ShoppingItem[] {
	const normalizedSource = sourceFilter.trim() || 'all';
	const rawStoreFilter = options?.storeFilter?.trim() || 'all';
	const normalizedStore =
		rawStoreFilter === 'all' || rawStoreFilter === UNASSIGNED_SHOPPING_STORE
			? rawStoreFilter
			: normalizeShoppingStoreKey(rawStoreFilter) || 'all';
	const normalizedQuery = normalizeShoppingSearchText(options?.query);
	const alwaysVisibleSet = new Set<string>();
	if (options?.alwaysVisibleIds) {
		for (const id of options.alwaysVisibleIds) {
			if (id) alwaysVisibleSet.add(id);
		}
	}
	if (
		normalizedSource === 'all' &&
		normalizedStore === 'all' &&
		filter === 'all' &&
		!normalizedQuery
	) {
		return shopping;
	}

	const pinnedSet = new Set<string>();
	if (options?.pinnedIds) {
		for (const id of options.pinnedIds) {
			if (id) pinnedSet.add(id);
		}
	}

	const matchesSource = (item: ShoppingItem): boolean =>
		normalizedSource === 'all'
			? true
			: normalizedSource === MANUAL_SHOPPING_SCOPE
				? !item.sourceKey
				: item.sourceKey === normalizedSource;

	const matchesStore = (item: ShoppingItem): boolean =>
		normalizedStore === 'all'
			? true
			: normalizedStore === UNASSIGNED_SHOPPING_STORE
				? !normalizeShoppingStore(item.store)
				: normalizeShoppingStoreKey(item.store) === normalizedStore;

	const matchesStatus = (item: ShoppingItem): boolean =>
		filter === 'unpurchased' ? !item.checked : true;

	if (!normalizedQuery) {
		if (alwaysVisibleSet.size === 0) {
			const byScope =
				normalizedSource === 'all' && normalizedStore === 'all'
					? shopping
					: shopping.filter((item) => matchesSource(item) && matchesStore(item));
			return filter === 'unpurchased' ? byScope.filter((item) => !item.checked) : byScope;
		}
		return shopping.filter(
			(item) =>
				alwaysVisibleSet.has(item.id) ||
				(matchesSource(item) && matchesStore(item) && matchesStatus(item))
		);
	}

	const attributionIndex =
		options?.attributionIndex ??
		(options?.recipesById
			? createShoppingAttributionIndex(shopping, options.recipesById, options.meals ?? [])
			: undefined);

	return shopping.filter((item) => {
		if (alwaysVisibleSet.has(item.id)) return true;
		if (!matchesSource(item) || !matchesStore(item) || !matchesStatus(item)) return false;
		return (
			pinnedSet.has(item.id) ||
			shoppingItemMatchesQuery(item, normalizedQuery, options?.recipesById, attributionIndex)
		);
	});
}

/** Sort shopping rows for display while optionally pinning an actively edited row at its pre-edit index. */
export function sortShoppingItems(
	items: readonly ShoppingItem[],
	sort: ShoppingSort = 'unpurchased-first',
	options?: SortShoppingOptions
): ShoppingItem[] {
	const pinnedRow = options?.pinnedRow;
	let pinnedItem: ShoppingItem | undefined;
	let sortable: readonly ShoppingItem[] = items;
	if (pinnedRow && pinnedRow.id) {
		const foundIndex = items.findIndex((item) => item.id === pinnedRow.id);
		if (foundIndex !== -1) {
			pinnedItem = items[foundIndex];
			sortable = items.filter((item) => item.id !== pinnedRow.id);
		}
	}

	let sorted: ShoppingItem[];
	if (sort === 'order') {
		sorted = [...sortable];
	} else {
		const indexed = sortable.map((item, index) => ({
			item,
			index,
			trimmedName: sort === 'name' ? item.name.trim() : ''
		}));
		if (sort === 'name') {
			indexed.sort(
				(a, b) =>
					(a.item.checked ? 1 : 0) - (b.item.checked ? 1 : 0) ||
					comparePantryText(a.trimmedName, b.trimmedName) ||
					a.index - b.index
			);
		} else {
			indexed.sort(
				(a, b) => (a.item.checked ? 1 : 0) - (b.item.checked ? 1 : 0) || a.index - b.index
			);
		}
		sorted = indexed.map((entry) => entry.item);
	}

	if (pinnedItem && pinnedRow) {
		const targetIndex = Math.max(0, Math.min(pinnedRow.index, sorted.length));
		sorted.splice(targetIndex, 0, pinnedItem);
	}
	return sorted;
}

/** Reset the shopping filter to 'all' whenever the shopping list is empty. */
export function resolveShoppingFilter(
	shopping: readonly Pick<ShoppingItem, 'checked'>[],
	filter: ShoppingFilter
): ShoppingFilter {
	return shopping.length === 0 ? 'all' : filter;
}

/** Reset the shopping source scope filter to 'all' whenever the shopping list or selected scope is empty. */
export function resolveShoppingSourceFilter(
	shopping: readonly Pick<ShoppingItem, 'sourceKey'>[],
	sourceFilter: string
): string {
	const normalized = sourceFilter.trim();
	if (!normalized || normalized === 'all' || shopping.length === 0) return 'all';
	if (normalized === MANUAL_SHOPPING_SCOPE) {
		return shopping.some((item) => !item.sourceKey) ? MANUAL_SHOPPING_SCOPE : 'all';
	}
	return shopping.some((item) => item.sourceKey === normalized) ? normalized : 'all';
}

export type ShoppingStoreOption = {
	key: string;
	label: string;
	count: number;
	remainingCount: number;
};

/** Derive dynamic case-insensitive store buckets (`All stores`, distinct stores, and `Unassigned`) from shopping items. */
export function listShoppingStores(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'store'>[]
): ShoppingStoreOption[] {
	const allRemaining = countRemainingShoppingItems(shopping);
	const options: ShoppingStoreOption[] = [
		{
			key: 'all',
			label: 'All stores',
			count: shopping.length,
			remainingCount: allRemaining
		}
	];
	if (shopping.length === 0) return options;

	const buckets = new Map<string, ShoppingStoreOption>();
	let unassignedCount = 0;
	let unassignedRemaining = 0;

	for (const item of shopping) {
		const storeLabel = normalizeShoppingStore(item.store);
		if (!storeLabel) {
			unassignedCount += 1;
			if (!item.checked) unassignedRemaining += 1;
			continue;
		}
		const key = storeLabel.toLowerCase();
		const existing = buckets.get(key);
		if (existing) {
			existing.count += 1;
			if (!item.checked) existing.remainingCount += 1;
		} else {
			buckets.set(key, {
				key,
				label: storeLabel,
				count: 1,
				remainingCount: item.checked ? 0 : 1
			});
		}
	}

	const sortedStores = [...buckets.values()].sort((a, b) => comparePantryText(a.label, b.label));
	options.push(...sortedStores);
	if (unassignedCount > 0) {
		options.push({
			key: UNASSIGNED_SHOPPING_STORE,
			label: 'Unassigned',
			count: unassignedCount,
			remainingCount: unassignedRemaining
		});
	}
	return options;
}

/** Reset the shopping store filter to 'all' whenever the shopping list or selected store bucket is empty. */
export function resolveShoppingStoreFilter(
	shopping: readonly Pick<ShoppingItem, 'store'>[],
	storeFilter: string
): string {
	const trimmed = storeFilter.trim();
	if (!trimmed || trimmed === 'all' || shopping.length === 0) return 'all';
	if (trimmed === UNASSIGNED_SHOPPING_STORE) {
		return shopping.some((item) => !normalizeShoppingStore(item.store))
			? UNASSIGNED_SHOPPING_STORE
			: 'all';
	}
	const key = normalizeShoppingStoreKey(trimmed);
	if (!key) return 'all';
	return shopping.some((item) => normalizeShoppingStoreKey(item.store) === key) ? key : 'all';
}

/** Resolve a `recipe:<id>` shopping scope key against a live `recipesById` lookup map. */
export function resolveShoppingRecipeScope<T extends Pick<Recipe, 'id' | 'title'>>(
	sourceKey: string | undefined,
	recipesById: ReadonlyMap<string, T>
): T | undefined {
	if (!sourceKey || !sourceKey.startsWith('recipe:')) return undefined;
	const recipeId = sourceKey.slice('recipe:'.length);
	if (!recipeId) return undefined;
	return recipesById.get(recipeId);
}

/** Return true when a shopping `sourceKey` represents a clearable recipe or meal-plan scope. */
export function isClearableShoppingScope(sourceKey: string | undefined): boolean {
	if (!sourceKey) return false;
	if (sourceKey.startsWith('recipe:')) return sourceKey.length > 'recipe:'.length;
	return Boolean(parseMealPlanScope(sourceKey));
}

function formatShoppingCalendarDay(value: string): string | undefined {
	const parts = parseCalendarKey(value);
	if (!parts) return undefined;
	return shoppingShortDateFormatter.format(Date.UTC(parts.year, parts.month, parts.day, 12, 0, 0));
}

/** Format a `week:<startDate>` or `range:<start>..<end>` meal-plan scope into a concise date span. */
export function formatMealPlanScopeDateLabel(
	scope: Pick<MealPlanScope, 'startDate' | 'endDate'> & Partial<Pick<MealPlanScope, 'kind'>>
): string {
	const startLabel = formatShoppingCalendarDay(scope.startDate) ?? scope.startDate;
	if (scope.startDate === scope.endDate) return startLabel;
	const startParts = parseCalendarKey(scope.startDate);
	const endParts = parseCalendarKey(scope.endDate);
	if (
		startParts &&
		endParts &&
		startParts.year === endParts.year &&
		startParts.month === endParts.month
	) {
		return `${startLabel} to ${endParts.day}`;
	}
	const endLabel = formatShoppingCalendarDay(scope.endDate) ?? scope.endDate;
	return `${startLabel} to ${endLabel}`;
}

const MAX_RECIPE_QUALIFIER_LENGTH = 200;

function cleanRecipeQualifierToken(raw: string | undefined): string | undefined {
	if (typeof raw !== 'string') return undefined;
	const cleaned = raw.replace(/\s+/g, ' ').trim();
	return cleaned || undefined;
}

function recordRecipeBucketQualifier(
	qualifiersByBucket: Map<string, string[]>,
	seenByBucket: Map<string, Set<string>>,
	key: string,
	rawNote: string | undefined
): void {
	const token = cleanRecipeQualifierToken(rawNote);
	if (!token) return;
	const lower = token.toLowerCase();
	let seen = seenByBucket.get(key);
	if (!seen) {
		seen = new Set<string>();
		seenByBucket.set(key, seen);
	}
	if (seen.has(lower)) return;
	seen.add(lower);
	const list = qualifiersByBucket.get(key);
	if (list) list.push(token);
	else qualifiersByBucket.set(key, [token]);
}

function joinRecipeQualifiers(notes: readonly string[] | undefined): string | undefined {
	if (!notes || notes.length === 0) return undefined;
	let combined = '';
	for (const token of notes) {
		if (!token) continue;
		if (!combined) {
			if (token.length <= MAX_RECIPE_QUALIFIER_LENGTH) {
				combined = token;
			} else {
				combined = `${token.slice(0, MAX_RECIPE_QUALIFIER_LENGTH - 1).trimEnd()}…`;
				break;
			}
			continue;
		}
		const candidate = `${combined}, ${token}`;
		if (candidate.length <= MAX_RECIPE_QUALIFIER_LENGTH) {
			combined = candidate;
			continue;
		}
		const remaining = MAX_RECIPE_QUALIFIER_LENGTH - combined.length - 3;
		if (remaining >= 4) {
			combined = `${combined}, ${token.slice(0, remaining).trimEnd()}…`;
		}
		break;
	}
	return combined || undefined;
}

function buildRecipeScopeBucketMap(
	recipe: Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
): Map<string, ShoppingAttributionBucket> {
	const byBucket = new Map<string, ShoppingAttributionBucket>();
	if (!recipe.ingredients || recipe.ingredients.length === 0) return byBucket;
	const title = recipe.title.trim() || 'Recipe';
	const dish: ShoppingDishLink = { id: recipe.id, title };
	const qualifiersByBucket = new Map<string, string[]>();
	const seenQualifiersByBucket = new Map<string, Set<string>>();
	const keys = new Set<string>();
	for (const ingredient of recipe.ingredients) {
		if (
			!ingredient.name.trim() ||
			!Number.isFinite(ingredient.quantity) ||
			!(ingredient.quantity > 0) ||
			!ingredient.unit.trim()
		) {
			continue;
		}
		const key = bucketKey(ingredient.name, ingredient.unit);
		keys.add(key);
		recordRecipeBucketQualifier(qualifiersByBucket, seenQualifiersByBucket, key, ingredient.note);
	}
	for (const key of keys) {
		const qualifier = joinRecipeQualifiers(qualifiersByBucket.get(key));
		byBucket.set(key, {
			dishes: [dish],
			...(qualifier ? { qualifier } : {})
		});
	}
	return byBucket;
}

function buildMealPlanScopeBucketMap(
	scope: MealPlanScope,
	recipesById: ReadonlyMap<
		string,
		Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
	>,
	meals: readonly Meal[]
): Map<string, ShoppingAttributionBucket> {
	const activeMeals: Array<{ meal: Meal & { recipeId: string; servings: number }; index: number }> =
		[];
	for (let index = 0; index < meals.length; index += 1) {
		const meal = meals[index];
		if (
			meal.completedAt ||
			!meal.recipeId ||
			typeof meal.servings !== 'number' ||
			!Number.isFinite(meal.servings) ||
			!(meal.servings > 0) ||
			!scopeCoversDate(scope, meal.date)
		) {
			continue;
		}
		activeMeals.push({
			meal: meal as Meal & { recipeId: string; servings: number },
			index
		});
	}
	if (activeMeals.length === 0) return new Map();

	activeMeals.sort((a, b) => a.meal.date.localeCompare(b.meal.date) || a.index - b.index);

	const servingsByRecipeId = new Map<string, number | null>();
	const mealIdByRecipeId = new Map<string, string | null>();
	for (const { meal } of activeMeals) {
		const prev = servingsByRecipeId.get(meal.recipeId);
		if (prev === undefined) {
			servingsByRecipeId.set(meal.recipeId, meal.servings);
			mealIdByRecipeId.set(meal.recipeId, meal.id);
		} else {
			mealIdByRecipeId.set(meal.recipeId, null);
			if (prev !== null && prev !== meal.servings) {
				servingsByRecipeId.set(meal.recipeId, null);
			}
		}
	}

	const dishesByBucket = new Map<string, ShoppingDishLink[]>();
	const qualifiersByBucket = new Map<string, string[]>();
	const seenQualifiersByBucket = new Map<string, Set<string>>();
	const seenRecipeIds = new Set<string>();
	for (const { meal } of activeMeals) {
		if (seenRecipeIds.has(meal.recipeId)) continue;
		const recipe = recipesById.get(meal.recipeId);
		if (!recipe || !recipe.ingredients) continue;
		seenRecipeIds.add(meal.recipeId);
		const title = recipe.title.trim() || 'Recipe';
		const uniformServings = servingsByRecipeId.get(meal.recipeId);
		const singleMealId = mealIdByRecipeId.get(meal.recipeId);
		const dish: ShoppingDishLink = {
			id: recipe.id,
			title,
			...(typeof uniformServings === 'number' ? { servings: uniformServings } : {}),
			...(singleMealId ? { mealId: singleMealId } : {})
		};
		const seenBucketsForRecipe = new Set<string>();
		for (const ingredient of recipe.ingredients) {
			if (
				!ingredient.name.trim() ||
				!Number.isFinite(ingredient.quantity) ||
				!(ingredient.quantity > 0) ||
				!ingredient.unit.trim()
			) {
				continue;
			}
			const key = bucketKey(ingredient.name, ingredient.unit);
			recordRecipeBucketQualifier(qualifiersByBucket, seenQualifiersByBucket, key, ingredient.note);
			if (seenBucketsForRecipe.has(key)) continue;
			seenBucketsForRecipe.add(key);
			const existing = dishesByBucket.get(key);
			if (existing) existing.push(dish);
			else dishesByBucket.set(key, [dish]);
		}
	}

	const byBucket = new Map<string, ShoppingAttributionBucket>();
	for (const [key, dishes] of dishesByBucket) {
		const qualifier = joinRecipeQualifiers(qualifiersByBucket.get(key));
		byBucket.set(key, {
			dishes,
			...(qualifier ? { qualifier } : {})
		});
	}
	return byBucket;
}

/** Pre-index recipe and meal-plan buckets across checked and unchecked rows so attribution and search run in O(1) per row. */
export function createShoppingAttributionIndex(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[],
	recipesById: ReadonlyMap<
		string,
		Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
	>,
	meals: readonly Meal[]
): ShoppingAttributionIndex {
	const index = new Map<string, ReadonlyMap<string, ShoppingAttributionBucket>>();
	for (const item of shopping) {
		if (!item.sourceKey) continue;
		if (item.sourceKey.startsWith('recipe:')) {
			if (index.has(item.sourceKey)) continue;
			const recipe = resolveShoppingRecipeScope(item.sourceKey, recipesById);
			if (recipe) {
				index.set(item.sourceKey, buildRecipeScopeBucketMap(recipe));
			}
			continue;
		}
		const scope = parseMealPlanScope(item.sourceKey);
		if (!scope || index.has(scope.sourceKey)) continue;
		index.set(scope.sourceKey, buildMealPlanScopeBucketMap(scope, recipesById, meals));
	}
	return index;
}

/** Derive render-time recipe or meal-plan dish attribution and live recipe qualifiers without schema changes. */
export function deriveShoppingItemAttribution(
	item: Pick<ShoppingItem, 'name' | 'quantity' | 'unit' | 'checked' | 'sourceKey'>,
	recipesById: ReadonlyMap<
		string,
		Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
	>,
	meals: readonly Meal[],
	index?: ShoppingAttributionIndex
): ShoppingItemAttribution {
	const sourceKey = item.sourceKey;
	if (!sourceKey) {
		return { kind: 'manual', label: 'Added by you', dishes: [] };
	}
	if (sourceKey.startsWith('recipe:')) {
		const recipe = resolveShoppingRecipeScope(sourceKey, recipesById);
		if (recipe) {
			const title = recipe.title.trim() || 'Recipe';
			let qualifier: string | undefined;
			if (
				!item.checked &&
				item.name.trim() &&
				Number.isFinite(item.quantity) &&
				item.quantity > 0
			) {
				const scopeMap = index?.has(sourceKey)
					? index.get(sourceKey)
					: buildRecipeScopeBucketMap(recipe);
				const key = bucketKey(item.name, item.unit.trim() || 'piece');
				qualifier = scopeMap?.get(key)?.qualifier;
			}
			return {
				kind: 'recipe',
				sourceKey,
				label: `Recipe · ${title}`,
				dishes: [{ id: recipe.id, title }],
				...(qualifier ? { qualifier } : {})
			};
		}
		return { kind: 'recipe', sourceKey, label: 'Recipe', dishes: [] };
	}
	const scope = parseMealPlanScope(sourceKey);
	if (scope) {
		const dateLabel = formatMealPlanScopeDateLabel(scope);
		const fallbackLabel = `Meal plan · ${dateLabel}`;
		if (
			item.checked ||
			!item.name.trim() ||
			!Number.isFinite(item.quantity) ||
			!(item.quantity > 0)
		) {
			return {
				kind: 'meal-plan',
				sourceKey: scope.sourceKey,
				scopeKind: scope.kind,
				dateLabel,
				label: fallbackLabel,
				dishes: []
			};
		}
		const scopeMap = index?.has(scope.sourceKey)
			? index.get(scope.sourceKey)
			: buildMealPlanScopeBucketMap(scope, recipesById, meals);
		const key = bucketKey(item.name, item.unit.trim() || 'piece');
		const bucket = scopeMap?.get(key);
		const dishes = bucket?.dishes ?? [];
		const qualifier = bucket?.qualifier;
		if (dishes.length > 0) {
			return {
				kind: 'meal-plan',
				sourceKey: scope.sourceKey,
				scopeKind: scope.kind,
				dateLabel,
				label: `Meal plan · ${dateLabel} · From ${dishes.map((dish) => dish.title).join(', ')}`,
				dishes: [...dishes],
				...(qualifier ? { qualifier } : {})
			};
		}
		return {
			kind: 'meal-plan',
			sourceKey: scope.sourceKey,
			scopeKind: scope.kind,
			dateLabel,
			label: fallbackLabel,
			dishes: [],
			...(qualifier ? { qualifier } : {})
		};
	}
	if (sourceKey.startsWith('week:') || sourceKey.startsWith('range:')) {
		return {
			kind: 'meal-plan',
			sourceKey,
			scopeKind: sourceKey.startsWith('range:') ? 'range' : 'week',
			dateLabel: '',
			label: 'Meal plan',
			dishes: []
		};
	}
	return { kind: 'manual', label: 'Added by you', dishes: [] };
}

/** Build compact source-scope selector options from the active shopping list and live recipe map. */
export function listShoppingSourceScopes(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[],
	recipesById: ReadonlyMap<string, Pick<Recipe, 'id' | 'title'>>
): ShoppingSourceScopeOption[] {
	const allUnchecked = countRemainingShoppingItems(shopping);
	const options: ShoppingSourceScopeOption[] = [
		{
			key: 'all',
			shortLabel: 'All',
			optionLabel: `Source: All (${shopping.length})`,
			count: shopping.length,
			uncheckedCount: allUnchecked,
			clearable: false
		}
	];
	if (shopping.length === 0) return options;

	type ScopeBucket = {
		key: string;
		orderGroup: number;
		sortDate: string;
		firstIndex: number;
		baseLabel: string;
		count: number;
		uncheckedCount: number;
		clearable: boolean;
	};

	const buckets = new Map<string, ScopeBucket>();
	shopping.forEach((item, index) => {
		const rawKey = item.sourceKey;
		const key = rawKey ? rawKey : MANUAL_SHOPPING_SCOPE;
		const existing = buckets.get(key);
		if (existing) {
			existing.count += 1;
			if (!item.checked) existing.uncheckedCount += 1;
			return;
		}
		if (!rawKey) {
			buckets.set(key, {
				key,
				orderGroup: 3,
				sortDate: '',
				firstIndex: index,
				baseLabel: 'Added by you',
				count: 1,
				uncheckedCount: item.checked ? 0 : 1,
				clearable: false
			});
			return;
		}
		const mealScope = parseMealPlanScope(rawKey);
		if (mealScope) {
			buckets.set(key, {
				key,
				orderGroup: 0,
				sortDate: `${mealScope.startDate}..${mealScope.endDate}`,
				firstIndex: index,
				baseLabel: formatMealPlanScopeDateLabel(mealScope),
				count: 1,
				uncheckedCount: item.checked ? 0 : 1,
				clearable: true
			});
			return;
		}
		if (rawKey.startsWith('recipe:')) {
			const recipe = resolveShoppingRecipeScope(rawKey, recipesById);
			buckets.set(key, {
				key,
				orderGroup: 1,
				sortDate: '',
				firstIndex: index,
				baseLabel: recipe?.title.trim() || 'Recipe',
				count: 1,
				uncheckedCount: item.checked ? 0 : 1,
				clearable: isClearableShoppingScope(rawKey)
			});
			return;
		}
		buckets.set(key, {
			key,
			orderGroup: 2,
			sortDate: '',
			firstIndex: index,
			baseLabel:
				rawKey.startsWith('week:') || rawKey.startsWith('range:') ? 'Meal plan' : 'Added by you',
			count: 1,
			uncheckedCount: item.checked ? 0 : 1,
			clearable: false
		});
	});

	const sorted = [...buckets.values()].sort(
		(a, b) =>
			a.orderGroup - b.orderGroup ||
			(a.orderGroup === 0 ? a.sortDate.localeCompare(b.sortDate) : 0) ||
			a.firstIndex - b.firstIndex
	);

	const labelCounts = new Map<string, number>();
	const usedLabels = new Set<string>(['All']);
	for (const bucket of sorted) {
		const base = bucket.baseLabel.replace(/\s+/g, ' ').trim() || 'Source';
		let nextOrdinal = (labelCounts.get(base) ?? 0) + 1;
		let shortLabel = nextOrdinal === 1 && !usedLabels.has(base) ? base : `${base} (${nextOrdinal})`;
		while (usedLabels.has(shortLabel)) {
			nextOrdinal += 1;
			shortLabel = `${base} (${nextOrdinal})`;
		}
		labelCounts.set(base, nextOrdinal);
		usedLabels.add(shortLabel);
		options.push({
			key: bucket.key,
			shortLabel,
			optionLabel: `Source: ${shortLabel} (${bucket.count})`,
			count: bucket.count,
			uncheckedCount: bucket.uncheckedCount,
			clearable: bucket.clearable
		});
	}

	return options;
}

export type ShoppingExportOptions = {
	recipesById?: ReadonlyMap<
		string,
		Pick<Recipe, 'id' | 'title'> & Partial<Pick<Recipe, 'ingredients'>>
	>;
	meals?: readonly Meal[];
	attributionIndex?: ShoppingAttributionIndex;
};

/** Format visible shopping rows for plain-text sharing, clipboard copy, or file download. */
export function formatShoppingExportText(
	items: readonly (Pick<ShoppingItem, 'checked' | 'quantity' | 'unit' | 'name'> &
		Partial<Pick<ShoppingItem, 'note' | 'sourceKey'>>)[],
	options?: ShoppingExportOptions
): string {
	const recipesById = options?.recipesById;
	const meals = options?.meals ?? [];
	const attributionIndex =
		options?.attributionIndex ??
		(recipesById
			? createShoppingAttributionIndex(
					items.map((item) => ({ checked: item.checked, sourceKey: item.sourceKey })),
					recipesById,
					meals
				)
			: undefined);
	return items
		.map((item) => {
			const base = `${item.checked ? '✓' : '☐'} ${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''} ${item.name}`;
			const qualifier =
				recipesById && item.sourceKey
					? deriveShoppingItemAttribution(
							{
								name: item.name,
								quantity: item.quantity,
								unit: item.unit,
								checked: item.checked,
								sourceKey: item.sourceKey
							},
							recipesById,
							meals,
							attributionIndex
						).qualifier
					: undefined;
			const shopperNote = normalizeShoppingNote(item.note);
			return `${base}${qualifier ? ` (${qualifier})` : ''}${shopperNote ? ` — ${shopperNote}` : ''}`;
		})
		.join('\n');
}

const MAX_SHOPPING_ITEMS = 1_000;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseCalendarKey(value: string): { year: number; month: number; day: number } | undefined {
	if (!DATE_KEY_RE.test(value)) return undefined;
	return parseCalendarDate(value);
}

function formatCalendarKey(date: { year: number; month: number; day: number }): string {
	return `${String(date.year).padStart(4, '0')}-${String(date.month + 1).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

function addDaysToParts(parts: { year: number; month: number; day: number }, days: number): string {
	const day = new Date(0);
	day.setUTCFullYear(parts.year, parts.month, parts.day + days);
	day.setUTCHours(12, 0, 0, 0);
	return formatCalendarKey({
		year: day.getUTCFullYear(),
		month: day.getUTCMonth(),
		day: day.getUTCDate()
	});
}

function mondayKeyForParts(parts: { year: number; month: number; day: number }): string {
	const day = new Date(0);
	day.setUTCFullYear(parts.year, parts.month, parts.day);
	day.setUTCHours(12, 0, 0, 0);
	return addDaysToParts(parts, -((day.getUTCDay() + 6) % 7));
}

/** Add an integer day offset to a YYYY-MM-DD calendar key without timezone drift. */
export function addDaysToCalendarKey(value: string, days: number): string {
	const parsed = parseCalendarKey(value);
	if (!parsed || !Number.isFinite(days)) return '';
	return addDaysToParts(parsed, Math.trunc(days));
}

/** Return the Monday YYYY-MM-DD calendar key for a strict YYYY-MM-DD string or Date, or '' if invalid. */
export function weekStartForDate(value: string | Date | undefined): string {
	if (!value) return '';
	if (typeof value === 'string') {
		const parsed = parseCalendarKey(value);
		if (!parsed) return '';
		return mondayKeyForParts(parsed);
	}
	if (!Number.isFinite(value.getTime())) return '';
	return mondayKeyForParts({
		year: value.getFullYear(),
		month: value.getMonth(),
		day: value.getDate()
	});
}

export const MAX_SHOPPING_RANGE_DAYS = 31;

export type MealPlanScope = {
	kind: 'week' | 'range';
	sourceKey: string;
	startDate: string;
	endDate: string;
	spanDays: number;
};

export type ShoppingDateRangeValidation =
	| {
			ok: true;
			startDate: string;
			endDate: string;
			spanDays: number;
			sourceKey: string;
	  }
	| {
			ok: false;
			error: string;
	  };

/**
 * Build a deterministic meal-plan shopping scope key, canonicalizing Monday-through-Sunday
 * 7-day spans (`spanDays === 7` starting on Monday) to `week:<monday>`.
 */
export function formatRangeScopeKey(startDate: string, endDate: string): string {
	const trimmedStart = startDate.trim();
	const trimmedEnd = endDate.trim();
	const startParts = parseCalendarKey(trimmedStart);
	const endParts = parseCalendarKey(trimmedEnd);
	if (startParts && endParts) {
		const spanDays = dateOrdinal(endParts) - dateOrdinal(startParts) + 1;
		if (spanDays === 7 && mondayKeyForParts(startParts) === trimmedStart) {
			return `week:${trimmedStart}`;
		}
	}
	return `range:${trimmedStart}..${trimmedEnd}`;
}

/** Validate an inclusive shopping date range from 1 to 31 calendar days. */
export function validateShoppingDateRange(
	startDate: string | undefined,
	endDate: string | undefined
): ShoppingDateRangeValidation {
	const trimmedStart = (startDate ?? '').trim();
	const trimmedEnd = (endDate ?? '').trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedStart) || !/^\d{4}-\d{2}-\d{2}$/.test(trimmedEnd)) {
		return { ok: false, error: 'Choose valid start and end dates in YYYY-MM-DD format.' };
	}
	const startParts = parseCalendarKey(trimmedStart);
	const endParts = parseCalendarKey(trimmedEnd);
	if (!startParts || !endParts) {
		return { ok: false, error: 'Choose valid calendar start and end dates.' };
	}
	const spanDays = dateOrdinal(endParts) - dateOrdinal(startParts) + 1;
	if (spanDays < 1) {
		return { ok: false, error: 'Start date must be on or before end date.' };
	}
	if (spanDays > MAX_SHOPPING_RANGE_DAYS) {
		return {
			ok: false,
			error: `Choose a date range of up to ${MAX_SHOPPING_RANGE_DAYS} days.`
		};
	}
	return {
		ok: true,
		startDate: trimmedStart,
		endDate: trimmedEnd,
		spanDays,
		sourceKey: formatRangeScopeKey(trimmedStart, trimmedEnd)
	};
}

/** Parse a meal-plan shopping scope key (range:<start>..<end> or week:<start>). */
export function parseMealPlanScope(sourceKey: string | undefined): MealPlanScope | undefined {
	if (!sourceKey) return undefined;
	const weekMatch = /^week:(\d{4}-\d{2}-\d{2})$/.exec(sourceKey);
	if (weekMatch) {
		const startParts = parseCalendarKey(weekMatch[1]);
		if (!startParts) return undefined;
		return {
			kind: 'week',
			sourceKey,
			startDate: weekMatch[1],
			endDate: addDaysToParts(startParts, 6),
			spanDays: 7
		};
	}
	const rangeMatch = /^range:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(sourceKey);
	if (rangeMatch) {
		const validated = validateShoppingDateRange(rangeMatch[1], rangeMatch[2]);
		if (!validated.ok) return undefined;
		return {
			kind: 'range',
			sourceKey: `range:${validated.startDate}..${validated.endDate}`,
			startDate: validated.startDate,
			endDate: validated.endDate,
			spanDays: validated.spanDays
		};
	}
	return undefined;
}

function isExactCalendarKey(value: string): boolean {
	return /^\d{4}-\d{2}-\d{2}$/.test(value) && Boolean(parseCalendarKey(value));
}

/** Return true when a YYYY-MM-DD calendar date falls within a meal-plan scope's inclusive span. */
export function scopeCoversDate(
	scope: Pick<MealPlanScope, 'startDate' | 'endDate'>,
	date: string
): boolean {
	return isExactCalendarKey(date) && date >= scope.startDate && date <= scope.endDate;
}

/** Return true when two meal-plan scopes share at least one calendar day. */
export function mealPlanScopesIntersect(
	a: Pick<MealPlanScope, 'startDate' | 'endDate'>,
	b: Pick<MealPlanScope, 'startDate' | 'endDate'>
): boolean {
	return a.startDate <= b.endDate && b.startDate <= a.endDate;
}

export const mealPlanScopesOverlap = mealPlanScopesIntersect;

/** Clear tombstones for a scope and, when it is a meal-plan window, any overlapping meal-plan scopes. */
export function clearOverlappingMealScopeDismissals(
	dismissedShopping: AppState['dismissedShopping'],
	sourceKey: string
): AppState['dismissedShopping'] {
	let next = clearScopeDismissals(dismissedShopping, sourceKey);
	const targetScope = parseMealPlanScope(sourceKey);
	if (!targetScope || !next) return next;
	for (const existingScope of Object.keys(next)) {
		const parsed = parseMealPlanScope(existingScope);
		if (parsed && mealPlanScopesOverlap(targetScope, parsed)) {
			next = clearScopeDismissals(next, existingScope);
			if (!next) break;
		}
	}
	return next;
}

/**
 * Extract live sourceKeys for active `range:*` and `week:*` meal-plan scopes in `shopping`,
 * filtering out checked-only historical `range:*` scopes (`endDate < todayKey` with zero
 * unchecked rows and zero uncompleted meals).
 */
export function activeMealPlanScopes(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[],
	options?: { meals?: readonly Meal[]; now?: Date }
): string[] {
	const safeNow = options?.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
	const todayKey = localCalendarKey(safeNow);
	const uncheckedScopes = new Set<string>();
	for (const item of shopping) {
		if (!item.checked && item.sourceKey) uncheckedScopes.add(item.sourceKey);
	}
	const uncompletedMeals = options?.meals ? options.meals.filter((meal) => !meal.completedAt) : [];
	const scopes = new Set<string>();
	for (const item of shopping) {
		const parsed = parseMealPlanScope(item.sourceKey);
		if (!parsed || scopes.has(parsed.sourceKey)) continue;
		if (
			item.checked &&
			parsed.kind === 'range' &&
			(parsed.endDate >= todayKey ||
				!uncompletedMeals.some((meal) => scopeCoversDate(parsed, meal.date)))
		) {
			continue;
		}
		if (
			parsed.kind === 'range' &&
			parsed.endDate < todayKey &&
			!uncheckedScopes.has(parsed.sourceKey) &&
			!uncompletedMeals.some((meal) => scopeCoversDate(parsed, meal.date))
		) {
			continue;
		}
		scopes.add(parsed.sourceKey);
	}
	return [...scopes];
}

/** Extract recipe IDs for active recipe:<id> scopes that still have at least one unchecked row. */
export function activeRecipeScopeIds(
	shopping: ShoppingItem[],
	recipes?: ReadonlyArray<Pick<Recipe, 'id'>>
): string[] {
	const validRecipeIds = recipes ? new Set(recipes.map((recipe) => recipe.id)) : undefined;
	const ids = new Set<string>();
	for (const item of shopping) {
		if (item.checked) continue;
		const recipeId = item.sourceKey?.match(/^recipe:(.+)$/)?.[1];
		if (!recipeId) continue;
		if (validRecipeIds && !validRecipeIds.has(recipeId)) continue;
		ids.add(recipeId);
	}
	return [...ids];
}

function checkedOnlyMealPlanScopes(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[]
): MealPlanScope[] {
	const uncheckedKeys = new Set(activeMealPlanScopes(shopping));
	const seen = new Set<string>();
	const scopes: MealPlanScope[] = [];
	for (const item of shopping) {
		if (!item.checked) continue;
		const parsed = parseMealPlanScope(item.sourceKey);
		if (!parsed || uncheckedKeys.has(parsed.sourceKey) || seen.has(parsed.sourceKey)) continue;
		seen.add(parsed.sourceKey);
		scopes.push(parsed);
	}
	return scopes;
}

/**
 * Return meal-plan scopes to refresh after a pantry stock mutation: all active unchecked scopes,
 * or — when no unchecked scope exists — any checked-only meal-plan scope covering an uncompleted meal.
 */
export function pantryAffectedMealPlanScopes(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[],
	meals: readonly Pick<Meal, 'date' | 'completedAt'>[]
): string[] {
	const active = activeMealPlanScopes(shopping);
	if (active.length > 0) return active;
	const checkedScopes = checkedOnlyMealPlanScopes(shopping);
	if (checkedScopes.length === 0) return [];
	const covering: string[] = [];
	for (const scope of checkedScopes) {
		if (meals.some((meal) => !meal.completedAt && scopeCoversDate(scope, meal.date.trim()))) {
			covering.push(scope.sourceKey);
		}
	}
	return covering;
}

/**
 * Retire unchecked rows from every meal-plan scope (`week:*` or `range:*`) other than
 * `targetScopeKey`, preserving checked purchase rows, `recipe:*` rows, manual unscoped items,
 * and demoting uncovered `restockQuantity` floors to unscoped rows.
 */
export function retireOtherMealPlanScopes(
	shopping: ShoppingItem[],
	targetScopeKey: string,
	dismissedShopping?: AppState['dismissedShopping'],
	options?: { resetEdits?: boolean }
): ShoppingItem[] {
	const canonicalScopesToRetire = new Set<string>();
	const malformedScopesToRetire = new Set<string>();
	for (const item of shopping) {
		if (item.checked || !item.sourceKey) continue;
		const parsed = parseMealPlanScope(item.sourceKey);
		if (parsed) {
			if (parsed.sourceKey !== targetScopeKey) canonicalScopesToRetire.add(parsed.sourceKey);
		} else if (
			(item.sourceKey.startsWith('week:') || item.sourceKey.startsWith('range:')) &&
			item.sourceKey !== targetScopeKey
		) {
			malformedScopesToRetire.add(item.sourceKey);
		}
	}
	let next = shopping;
	if (malformedScopesToRetire.size > 0) {
		next = next.filter(
			(item) => item.checked || !item.sourceKey || !malformedScopesToRetire.has(item.sourceKey)
		);
	}
	for (const scopeKey of canonicalScopesToRetire) {
		next = reconcileShoppingList(
			next,
			[],
			scopeKey,
			dismissedKeysForScope(dismissedShopping, scopeKey),
			options ?? { resetEdits: true }
		);
	}
	return next;
}

export type MealPlanScopeExpansion = {
	startDate: string;
	endDate: string;
	sourceKey: string;
	dateLabel: string;
	outsideMealCount: number;
};

export type MealPlanScopeBarState = {
	activeScope: (MealPlanScope & { dateLabel: string; mealCount: number }) | null;
	upcomingMealCount: number;
	expansion: MealPlanScopeExpansion | null;
};

/**
 * Derive inline scope-bar state for ShoppingView: the active unchecked meal-plan window (if any)
 * and a one-tap expansion target when uncompleted scheduled meals fall outside an active custom range.
 */
export function deriveMealPlanScopeBarState(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[],
	meals: readonly Pick<Meal, 'date' | 'servings' | 'completedAt'>[],
	todayKey: string
): MealPlanScopeBarState {
	const activeScopes = activeMealPlanScopes(shopping)
		.map((key) => parseMealPlanScope(key))
		.filter((scope): scope is MealPlanScope => Boolean(scope));
	const primary = activeScopes.find((scope) => scope.kind === 'range') ?? activeScopes[0] ?? null;
	const validMeals = meals.filter(
		(meal) =>
			!meal.completedAt &&
			typeof meal.servings === 'number' &&
			Number.isFinite(meal.servings) &&
			meal.servings > 0 &&
			isExactCalendarKey(meal.date.trim())
	);
	const upcomingMealCount = isExactCalendarKey(todayKey)
		? validMeals.filter((meal) => meal.date.trim() >= todayKey).length
		: validMeals.length;

	if (!primary) {
		return {
			activeScope: null,
			upcomingMealCount,
			expansion: null
		};
	}

	const mealCount = validMeals.filter((meal) => scopeCoversDate(primary, meal.date.trim())).length;
	let expansion: MealPlanScopeExpansion | null = null;
	if (primary.kind === 'range') {
		const minEligibleDate =
			isExactCalendarKey(todayKey) && todayKey < primary.startDate ? todayKey : primary.startDate;
		const floorDate = isExactCalendarKey(todayKey) ? todayKey : minEligibleDate;
		const outsideMeals = validMeals.filter((meal) => {
			const d = meal.date.trim();
			return d >= floorDate && !scopeCoversDate(primary, d);
		});
		if (outsideMeals.length > 0) {
			const outsideDates = outsideMeals.map((meal) => meal.date.trim()).sort();
			const candidateStart =
				outsideDates[0]! < primary.startDate ? outsideDates[0]! : primary.startDate;
			const maxEnd =
				addDaysToCalendarKey(candidateStart, MAX_SHOPPING_RANGE_DAYS - 1) || primary.endDate;
			if (primary.endDate <= maxEnd) {
				const reachableOutside = outsideMeals.filter((meal) => {
					const d = meal.date.trim();
					return d >= candidateStart && d <= maxEnd;
				});
				if (reachableOutside.length > 0) {
					const latestOutside = reachableOutside.reduce(
						(latest, meal) => (meal.date.trim() > latest ? meal.date.trim() : latest),
						primary.endDate
					);
					const candidateEnd = latestOutside > primary.endDate ? latestOutside : primary.endDate;
					const validated = validateShoppingDateRange(candidateStart, candidateEnd);
					if (validated.ok && validated.sourceKey !== primary.sourceKey) {
						expansion = {
							startDate: validated.startDate,
							endDate: validated.endDate,
							sourceKey: validated.sourceKey,
							dateLabel: formatMealPlanScopeDateLabel(validated),
							outsideMealCount: reachableOutside.length
						};
					}
				}
			}
		}
	}

	return {
		activeScope: {
			...primary,
			dateLabel: formatMealPlanScopeDateLabel(primary),
			mealCount
		},
		upcomingMealCount,
		expansion
	};
}

function partitionShoppingByChecked(shopping: ShoppingItem[]): ShoppingItem[] {
	const unchecked: ShoppingItem[] = [];
	const checked: ShoppingItem[] = [];
	for (const item of shopping) {
		if (item.checked) checked.push(item);
		else unchecked.push(item);
	}
	return [...unchecked, ...checked].slice(0, MAX_SHOPPING_ITEMS);
}

function scopeDates(scope: MealPlanScope): Set<string> | undefined {
	const startParts = parseCalendarKey(scope.startDate);
	if (!startParts) return undefined;
	const dates = new Set<string>();
	for (let offset = 0; offset < scope.spanDays; offset++) {
		dates.add(addDaysToParts(startParts, offset));
	}
	return dates;
}

export type RefreshMealPlanOptions = {
	resetEdits?: boolean;
	activeScopes?: Iterable<string>;
};

function refreshMealPlanScopesShopping(
	state: Pick<AppState, 'recipes' | 'pantry' | 'meals' | 'shopping'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	scopeKeys: Iterable<string>,
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
): ShoppingItem[] | undefined {
	const requestedScopes: Array<{ scope: MealPlanScope; dates: Set<string> }> = [];
	const seenRequested = new Set<string>();
	for (const rawKey of scopeKeys) {
		const scope = parseMealPlanScope(rawKey);
		if (!scope || seenRequested.has(scope.sourceKey)) continue;
		const dates = scopeDates(scope);
		if (!dates) continue;
		seenRequested.add(scope.sourceKey);
		requestedScopes.push({ scope, dates });
	}
	if (requestedScopes.length === 0) return undefined;

	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const uncompletedMealsByDate = new Map<string, Array<{ meal: Meal; index: number }>>();
	for (let index = 0; index < state.meals.length; index++) {
		const meal = state.meals[index];
		if (meal.completedAt) continue;
		const bucket = uncompletedMealsByDate.get(meal.date);
		if (bucket) bucket.push({ meal, index });
		else uncompletedMealsByDate.set(meal.date, [{ meal, index }]);
	}

	const collectMealsForDates = (dates: Set<string>): Meal[] => {
		const matchedEntries: Array<{ meal: Meal; index: number }> = [];
		let matchedDateCount = 0;
		for (const date of dates) {
			const entries = uncompletedMealsByDate.get(date);
			if (!entries) continue;
			matchedDateCount += 1;
			matchedEntries.push(...entries);
		}
		if (matchedDateCount > 1) {
			matchedEntries.sort((a, b) => a.index - b.index);
		}
		return matchedEntries.map((entry) => entry.meal);
	};

	const uncheckedSourceKeys = new Set<string>();
	for (const item of state.shopping) {
		if (!item.checked && item.sourceKey) uncheckedSourceKeys.add(item.sourceKey);
	}

	const peerScopes: Array<{ scope: MealPlanScope; meals: Meal[] }> = [];
	const seenPeers = new Set<string>(seenRequested);
	for (const activeKey of [
		...activeMealPlanScopes(state.shopping, {
			meals: state.meals,
			now: safeNow
		}),
		...(options?.activeScopes ?? [])
	]) {
		const parsed = parseMealPlanScope(activeKey);
		if (!parsed || seenPeers.has(parsed.sourceKey)) continue;
		seenPeers.add(parsed.sourceKey);
		const dates = scopeDates(parsed);
		if (!dates) continue;
		const peerMeals = collectMealsForDates(dates);
		if (peerMeals.length > 0) {
			peerScopes.push({ scope: parsed, meals: peerMeals });
		}
	}

	const requestedWithMeals = requestedScopes.map(({ scope, dates }) => ({
		scope,
		meals: collectMealsForDates(dates)
	}));

	const scopedInputs: ScopedMealPlanInput[] = [];
	for (const entry of requestedWithMeals) {
		if (entry.meals.length > 0) {
			scopedInputs.push({ scopeKey: entry.scope.sourceKey, meals: entry.meals });
		}
	}
	for (const peer of peerScopes) {
		scopedInputs.push({ scopeKey: peer.scope.sourceKey, meals: peer.meals });
	}

	const additionsByScope =
		scopedInputs.length > 0
			? buildScopedShoppingLists(state.recipes, state.pantry, scopedInputs, safeNow)
			: new Map<string, ShoppingItem[]>();

	let shopping = state.shopping;
	let partitioned = false;

	for (const { scope, meals } of requestedWithMeals) {
		const sourceKey = scope.sourceKey;
		if (meals.length === 0) {
			if (!uncheckedSourceKeys.has(sourceKey)) {
				if (!partitioned) {
					shopping = partitionShoppingByChecked(shopping);
					partitioned = true;
				}
				continue;
			}
			shopping = reconcileShoppingList(
				shopping,
				[],
				sourceKey,
				dismissedKeysForScope(state.dismissedShopping, sourceKey),
				options
			);
			partitioned = true;
			continue;
		}

		const additions = additionsByScope.get(sourceKey) ?? [];
		if (additions.length === 0 && !uncheckedSourceKeys.has(sourceKey)) {
			if (!partitioned) {
				shopping = partitionShoppingByChecked(shopping);
				partitioned = true;
			}
			continue;
		}
		shopping = reconcileShoppingList(
			shopping,
			additions,
			sourceKey,
			dismissedKeysForScope(state.dismissedShopping, sourceKey),
			options
		);
		partitioned = true;
	}

	// Reconcile sibling active scopes whose shared chronological pantry allocation shifted
	for (const { scope } of peerScopes) {
		const sourceKey = scope.sourceKey;
		const additions = additionsByScope.get(sourceKey) ?? [];
		if (additions.length === 0 && !uncheckedSourceKeys.has(sourceKey)) continue;
		const candidate = reconcileShoppingList(
			shopping,
			additions,
			sourceKey,
			dismissedKeysForScope(state.dismissedShopping, sourceKey)
		);
		if (!shoppingScopeRowsEqual(shopping, candidate, sourceKey)) {
			shopping = candidate;
			partitioned = true;
		}
	}

	return shopping;
}

function shoppingScopeRowsEqual(
	before: ShoppingItem[],
	after: ShoppingItem[],
	sourceKey: string
): boolean {
	const prevRows = before.filter((item) => item.sourceKey === sourceKey);
	const nextRows = after.filter((item) => item.sourceKey === sourceKey);
	if (prevRows.length !== nextRows.length) return false;
	for (let index = 0; index < prevRows.length; index++) {
		const a = prevRows[index];
		const b = nextRows[index];
		if (
			a.id !== b.id ||
			a.name !== b.name ||
			a.quantity !== b.quantity ||
			a.unit !== b.unit ||
			a.checked !== b.checked ||
			a.note !== b.note ||
			a.store !== b.store ||
			a.sourceKey !== b.sourceKey ||
			Boolean(a.customized) !== Boolean(b.customized) ||
			a.requirementKey !== b.requirementKey ||
			a.requirementQuantity !== b.requirementQuantity ||
			a.restockQuantity !== b.restockQuantity
		) {
			return false;
		}
	}
	return true;
}

function refreshMealPlanScopeItems(
	state: Pick<AppState, 'recipes' | 'pantry' | 'meals' | 'shopping'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	sourceKey: string | undefined,
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
): ShoppingItem[] | undefined {
	const scope = parseMealPlanScope(sourceKey);
	if (!scope) return undefined;
	return refreshMealPlanScopesShopping(state, [scope.sourceKey], now, options);
}

/** Refresh one meal-plan shopping scope (range:<start>..<end> or week:<start>) from incomplete planned meals. */
export function refreshMealPlanScope(
	state: AppState,
	sourceKey: string | undefined,
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
): AppState {
	const shopping = refreshMealPlanScopeItems(state, sourceKey, now, options);
	return shopping ? { ...state, shopping } : state;
}

/**
 * Refresh multiple meal-plan shopping scopes (`range:<start>..<end>` and `week:<start>`) while
 * skipping checked-only historical scopes with zero uncompleted meals and allocating usable
 * pantry lots once chronologically across all active meal-plan scopes.
 */
export function refreshMealPlanScopes(
	state: AppState,
	scopeKeys: Iterable<string>,
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
): AppState {
	const shopping = refreshMealPlanScopesShopping(state, scopeKeys, now, options);
	return shopping ? { ...state, shopping } : state;
}

function nextFreeItemId(item: ShoppingItem, usedIds: Set<string>): string {
	if (item.sourceKey) {
		const key = item.requirementKey
			? normalizeLegacyBucketKey(item.requirementKey)
			: bucketKey(item.name, item.unit);
		return nextFreeGeneratedId(item.sourceKey, key, usedIds);
	}
	let suffix = 2;
	let suffixText = `-${suffix}`;
	let candidate = `${item.id.slice(0, 100 - suffixText.length)}${suffixText}`;
	while (usedIds.has(candidate)) {
		suffixText = `-${++suffix}`;
		candidate = `${item.id.slice(0, 100 - suffixText.length)}${suffixText}`;
	}
	usedIds.add(candidate);
	return candidate;
}

function reconcileMealPlanScope(
	shopping: ShoppingItem[],
	state: Pick<AppState, 'recipes' | 'pantry' | 'meals'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	sourceKey: string | undefined,
	now: Date
): ShoppingItem[] {
	return refreshMealPlanScopeItems({ ...state, shopping }, sourceKey, now) ?? shopping;
}

/**
 * Remove one shopping row by ID and refresh its meal-plan scope when a checked
 * purchase is deleted. Unchecked deletions skip reconciliation so dismissed
 * deficits do not immediately reappear.
 */
export function deleteShoppingItem(
	state: Pick<AppState, 'shopping' | 'recipes' | 'pantry' | 'meals'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	itemId: string,
	now: Date = new Date()
): ShoppingItem[] {
	const removed = state.shopping.find((item) => item.id === itemId);
	if (!removed) return state.shopping;
	const remaining = state.shopping.filter((item) => item.id !== itemId);
	if (!removed.checked) return remaining;
	const reconciled = reconcileMealPlanScope(remaining, state, removed.sourceKey, now);
	return reconciled.length > MAX_SHOPPING_ITEMS ? remaining : reconciled;
}

/**
 * Remove one shopping row by ID and record a per-scope tombstone when an unchecked
 * generated row is dismissed so future weekly or recipe refreshes do not regenerate it.
 * When tombstone capacity is reached, leaves the row in place and reports `dismissalLimit`
 * explicitly instead of promising a persistent removal that was never recorded.
 */
export function deleteShoppingRow(
	state: Pick<AppState, 'shopping' | 'recipes' | 'pantry' | 'meals'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	itemId: string,
	now: Date = new Date()
): DeleteShoppingRowResult {
	const removed = state.shopping.find((item) => item.id === itemId);
	if (!removed) {
		return { shopping: state.shopping, dismissedShopping: state.dismissedShopping, removed: false };
	}
	if (!removed.checked && removed.sourceKey) {
		const dismissal = recordShoppingDismissal(state.dismissedShopping, removed);
		if (!dismissal.ok) {
			return {
				shopping: state.shopping,
				dismissedShopping: state.dismissedShopping,
				removed: false,
				dismissalLimit: dismissal.limit
			};
		}
		const shopping = deleteShoppingItem(
			{ ...state, dismissedShopping: dismissal.dismissedShopping },
			itemId,
			now
		);
		return { shopping, dismissedShopping: dismissal.dismissedShopping, removed: true };
	}
	const shopping = deleteShoppingItem(state, itemId, now);
	return { shopping, dismissedShopping: state.dismissedShopping, removed: true };
}

/**
 * Restore a deleted shopping row while preserving unique IDs, checked purchases, and the
 * 1,000-item kitchen limit. Colliding unchecked rows in the same scope have a restored
 * checked purchase deducted or are re-keyed, and weekly scopes are reconciled so split
 * remainder rows do not duplicate deficits.
 */
export function restoreShoppingItem(
	state: Pick<AppState, 'shopping' | 'recipes' | 'pantry' | 'meals'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	removed: ShoppingItem,
	now: Date = new Date()
): ShoppingItem[] {
	const existing = state.shopping;
	if (existing.some((entry) => entry.id === removed.id && entry.checked)) return existing;

	const collisionIndex = existing.findIndex((entry) => entry.id === removed.id);
	const restoredItem: ShoppingItem = { ...removed };
	let next: ShoppingItem[];

	if (collisionIndex === -1) {
		next = [...existing, restoredItem];
	} else {
		const colliding = existing[collisionIndex];
		const usedIds = new Set(existing.map((entry) => entry.id));
		usedIds.add(restoredItem.id);

		const replacement: ShoppingItem[] = [restoredItem];
		if (colliding.sourceKey === restoredItem.sourceKey) {
			if (restoredItem.checked) {
				if (
					bucketKey(colliding.name, colliding.unit) ===
					bucketKey(restoredItem.name, restoredItem.unit)
				) {
					const collidingUnit = unitInfo(colliding.unit);
					const restoredUnit = unitInfo(restoredItem.unit);
					const collidingBase =
						Number.isFinite(colliding.quantity) && colliding.quantity > 0
							? colliding.quantity * collidingUnit.factor
							: 0;
					const restoredBase =
						Number.isFinite(restoredItem.quantity) && restoredItem.quantity > 0
							? restoredItem.quantity * restoredUnit.factor
							: 0;
					const resolved = resolveShoppingQuantity(
						collidingBase - restoredBase,
						[collidingUnit],
						[restoredUnit]
					);
					if (resolved) {
						replacement.push({
							...colliding,
							id: nextFreeItemId(colliding, usedIds),
							quantity: Math.min(MAX_SHOPPING_QUANTITY, resolved.quantity),
							unit: resolved.unit.display,
							...(colliding.requirementQuantity !== undefined && !colliding.customized
								? {
										requirementQuantity: Math.min(
											collidingBase - restoredBase,
											MAX_SHOPPING_QUANTITY * resolved.unit.factor
										)
									}
								: {})
						});
					}
				} else {
					replacement.push({
						...colliding,
						id: nextFreeItemId(colliding, usedIds)
					});
				}
			}
		} else {
			replacement.push({
				...colliding,
				id: nextFreeItemId(colliding, usedIds)
			});
		}

		next = [
			...existing.slice(0, collisionIndex),
			...replacement,
			...existing.slice(collisionIndex + 1)
		];
	}

	const reconciled = restoredItem.checked
		? reconcileMealPlanScope(next, state, restoredItem.sourceKey, now)
		: next;
	return reconciled.length > MAX_SHOPPING_ITEMS ? existing : reconciled;
}

export type RecognizedPantryItem = {
	name: string;
	quantity: number;
	unit: string;
	category: string;
};

export type StagedPantryItem = {
	id: string;
	name: string;
	quantity: number | string | null;
	unit: string;
	category: string;
	expires?: string;
};

/** Normalize a manual or staged pantry best-before date to strict YYYY-MM-DD or empty string. */
export function normalizePantryExpiryDate(value?: string): string {
	const trimmed = (value ?? '').trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return '';
	return parseCalendarDate(trimmed) ? trimmed : '';
}

export type PantryAddition = {
	id?: string;
	name: string;
	quantity: number | string | null;
	unit: string;
	category?: string;
	expires?: string;
	checked?: boolean;
	sourceKey?: string;
	scope?: string;
	dismissed?: boolean;
	restockQuantity?: number;
	restockUnit?: string;
	restockSample?: boolean;
	sample?: boolean;
};

/** Normalize a staged scan row on blur without clamping empty quantities or clearing invalid dates. */
export function normalizeStagedScanDraft(item: StagedPantryItem): StagedPantryItem {
	item.name = (item.name ?? '').trim().slice(0, 100);
	item.unit = (item.unit ?? '').trim().slice(0, 40) || 'each';
	item.category = (item.category ?? '').trim().slice(0, 60) || 'Pantry';
	const trimmedExpires = (item.expires ?? '').trim();
	item.expires = trimmedExpires ? normalizePantryExpiryDate(trimmedExpires) || trimmedExpires : '';
	if (
		item.quantity === null ||
		item.quantity === undefined ||
		(typeof item.quantity === 'string' && item.quantity.trim() === '')
	) {
		item.quantity = null;
		return item;
	}
	const parsed = Number(item.quantity);
	item.quantity =
		Number.isFinite(parsed) && parsed > 0
			? roundPantryQuantity(Math.min(parsed, 1_000_000))
			: parsed === 0
				? 0
				: null;
	return item;
}

/** Stage recognized AI vision ingredients for review with clean names, units, and categories. */
export function stageScannedIngredients(
	existing: StagedPantryItem[],
	recognized: RecognizedPantryItem[],
	createId: () => string = () => globalThis.crypto.randomUUID()
): StagedPantryItem[] {
	const staged = existing.map((item) => ({ ...item }));
	const usedIds = new Set(staged.map((item) => item.id));
	for (const item of recognized) {
		const name = item.name.trim().slice(0, 100);
		if (!name || !Number.isFinite(item.quantity) || !(item.quantity > 0) || !item.unit.trim())
			continue;
		const baseId = createId();
		let id = baseId;
		let suffix = 2;
		while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
		usedIds.add(id);
		staged.push({
			id,
			name,
			quantity: roundPantryQuantity(item.quantity),
			unit: unitInfo(item.unit).display.slice(0, 40) || 'each',
			category: item.category.trim().slice(0, 60) || 'Pantry',
			expires: ''
		});
	}
	return staged;
}

/**
 * Restore a deleted shopping row and clear any per-scope tombstone recorded when it was dismissed.
 */
export function restoreShoppingRow(
	state: Pick<AppState, 'shopping' | 'recipes' | 'pantry' | 'meals'> &
		Partial<Pick<AppState, 'dismissedShopping'>>,
	removed: ShoppingItem,
	now: Date = new Date()
): { shopping: ShoppingItem[]; dismissedShopping: AppState['dismissedShopping'] } {
	const nextDismissed =
		!removed.checked && removed.sourceKey
			? clearShoppingDismissal(state.dismissedShopping, removed)
			: state.dismissedShopping;
	const shopping = restoreShoppingItem(
		{ ...state, dismissedShopping: nextDismissed },
		removed,
		now
	);
	if (shopping === state.shopping) {
		return { shopping: state.shopping, dismissedShopping: state.dismissedShopping };
	}
	return { shopping, dismissedShopping: nextDismissed };
}

/**
 * Reconcile explicit user shopping for a recipe, week, or custom date-range scope.
 * Clears a recipe:<id> scope first when all of its existing rows are already checked,
 * while preserving partial mid-trip checked rows when unchecked rows remain.
 * For meal-plan windows (`week:*` or `range:*`), replaces unchecked rows from any
 * overlapping meal-plan scope while carrying forward checked purchases and restock floors,
 * then retires any remaining unchecked meal-plan rows outside the active window.
 */
export function shopForScope(
	existing: ShoppingItem[],
	additions: ShoppingItem[],
	sourceKey: string,
	dismissedKeys?: Iterable<string>
): { shopping: ShoppingItem[]; uncheckedCount: number } {
	const targetScope = parseMealPlanScope(sourceKey);
	if (targetScope) {
		const effectiveSourceKey =
			targetScope.kind === 'range'
				? formatRangeScopeKey(targetScope.startDate, targetScope.endDate)
				: targetScope.sourceKey;
		const baseline: ShoppingItem[] = [];
		const floorItems: ShoppingItem[] = [];
		const noteItems: ShoppingItem[] = [];
		for (const item of existing) {
			const itemScope = parseMealPlanScope(item.sourceKey);
			if (
				!itemScope ||
				item.sourceKey === effectiveSourceKey ||
				!mealPlanScopesIntersect(itemScope, targetScope)
			) {
				baseline.push(item);
				continue;
			}
			if (item.checked) {
				baseline.push({ ...item, sourceKey: effectiveSourceKey });
				continue;
			}
			if (normalizeShoppingNote(item.note)) {
				noteItems.push(item);
			}
			if (
				item.restockQuantity !== undefined &&
				Number.isFinite(item.restockQuantity) &&
				item.restockQuantity > 0
			) {
				floorItems.push(item);
			}
		}
		const retiredBaseline = retireOtherMealPlanScopes(baseline, effectiveSourceKey, undefined, {
			resetEdits: true
		});
		const shopping = reconcileShoppingList(
			retiredBaseline,
			additions,
			effectiveSourceKey,
			dismissedKeys,
			{
				resetEdits: true,
				floorItems,
				noteItems
			}
		);
		const uncheckedCount = shopping.filter(
			(item) => item.sourceKey === effectiveSourceKey && !item.checked
		).length;
		return { shopping, uncheckedCount };
	}

	const mealPlanScope = parseMealPlanScope(sourceKey);
	const canonicalSourceKey = mealPlanScope ? mealPlanScope.sourceKey : sourceKey;
	const scopeItems = existing.filter((item) => item.sourceKey === canonicalSourceKey);
	const clearCompletedRecipeScope =
		canonicalSourceKey.startsWith('recipe:') &&
		scopeItems.length > 0 &&
		scopeItems.every((item) => item.checked);
	let baseline = clearCompletedRecipeScope
		? existing.filter((item) => item.sourceKey !== canonicalSourceKey)
		: existing;
	if (
		mealPlanScope ||
		canonicalSourceKey.startsWith('week:') ||
		canonicalSourceKey.startsWith('range:')
	) {
		baseline = retireOtherMealPlanScopes(baseline, canonicalSourceKey, undefined, {
			resetEdits: true
		});
	}
	const shopping = reconcileShoppingList(baseline, additions, canonicalSourceKey, dismissedKeys, {
		resetEdits: true
	});
	const uncheckedCount = shopping.filter(
		(item) => item.sourceKey === canonicalSourceKey && !item.checked
	).length;
	return { shopping, uncheckedCount };
}

/**
 * Run explicit meal-plan shopping for a `week:*` or `range:*` window: canonicalizes Monday–Sunday
 * 7-day ranges to `week:<monday>`, clears tombstones on the target and superseded intersecting
 * scopes, replaces intersecting meal-plan scopes while carrying checked purchases and restock
 * floors forward, and allocates usable pantry stock once chronologically across all active
 * non-overlapping meal-plan scopes.
 */
export function shopMealPlanScope(
	state: AppState,
	sourceKey: string,
	now: Date = new Date(),
	options?: { activeScopes?: Iterable<string> }
): {
	state: AppState;
	sourceKey: string;
	uncheckedCount: number;
	supersededScopes: string[];
} {
	const rawScope = parseMealPlanScope(sourceKey);
	if (!rawScope) {
		return { state, sourceKey, uncheckedCount: 0, supersededScopes: [] };
	}
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const effectiveKey =
		rawScope.kind === 'range'
			? formatRangeScopeKey(rawScope.startDate, rawScope.endDate)
			: rawScope.sourceKey;
	const targetScope = parseMealPlanScope(effectiveKey) ?? rawScope;

	const supersededSet = new Set<string>();
	const recordIfSuperseded = (candidateKey: string | undefined) => {
		const parsed = parseMealPlanScope(candidateKey);
		if (
			parsed &&
			parsed.sourceKey !== effectiveKey &&
			mealPlanScopesIntersect(parsed, targetScope)
		) {
			supersededSet.add(parsed.sourceKey);
		}
	};
	for (const item of state.shopping) recordIfSuperseded(item.sourceKey);
	for (const key of Object.keys(state.dismissedShopping ?? {})) recordIfSuperseded(key);
	for (const key of options?.activeScopes ?? []) recordIfSuperseded(key);

	let nextDismissed = clearScopeDismissals(state.dismissedShopping, effectiveKey);
	for (const supKey of supersededSet) {
		nextDismissed = clearScopeDismissals(nextDismissed, supKey);
	}

	const peerScopes: MealPlanScope[] = [];
	const seenPeerKeys = new Set<string>([effectiveKey]);
	for (const candidateKey of [
		...activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow }),
		...(options?.activeScopes ?? [])
	]) {
		const parsed = parseMealPlanScope(candidateKey);
		if (!parsed || seenPeerKeys.has(parsed.sourceKey)) continue;
		if (mealPlanScopesIntersect(parsed, targetScope)) continue;
		seenPeerKeys.add(parsed.sourceKey);
		peerScopes.push(parsed);
	}

	const targetMeals = state.meals.filter(
		(meal) => !meal.completedAt && scopeCoversDate(targetScope, meal.date)
	);
	const peerScopesWithMeals = peerScopes
		.map((scope) => ({
			scope,
			meals: state.meals.filter((meal) => !meal.completedAt && scopeCoversDate(scope, meal.date))
		}))
		.filter((entry) => entry.meals.length > 0);
	const scopedInputs: ScopedMealPlanInput[] = [
		{ scopeKey: targetScope.sourceKey, meals: targetMeals },
		...peerScopesWithMeals.map(({ scope, meals }) => ({ scopeKey: scope.sourceKey, meals }))
	];
	const additionsByScope = buildScopedShoppingLists(
		state.recipes,
		state.pantry,
		scopedInputs,
		safeNow
	);

	let { shopping } = shopForScope(
		state.shopping,
		additionsByScope.get(effectiveKey) ?? [],
		effectiveKey,
		dismissedKeysForScope(nextDismissed, effectiveKey)
	);

	for (const { scope: peer } of peerScopesWithMeals) {
		const peerAdditions = additionsByScope.get(peer.sourceKey) ?? [];
		const hasPeerUnchecked = shopping.some(
			(item) => !item.checked && item.sourceKey === peer.sourceKey
		);
		if (peerAdditions.length === 0 && !hasPeerUnchecked) continue;
		const candidate = reconcileShoppingList(
			shopping,
			peerAdditions,
			peer.sourceKey,
			dismissedKeysForScope(nextDismissed, peer.sourceKey)
		);
		if (!shoppingScopeRowsEqual(shopping, candidate, peer.sourceKey)) {
			shopping = candidate;
		}
	}

	const uncheckedCount = shopping.filter(
		(item) => item.sourceKey === effectiveKey && !item.checked
	).length;
	const { dismissedShopping: _prevDismissed, ...restState } = state;
	const nextState: AppState = nextDismissed
		? { ...restState, shopping, dismissedShopping: nextDismissed }
		: { ...restState, shopping };

	return {
		state: nextState,
		sourceKey: effectiveKey,
		uncheckedCount,
		supersededScopes: [...supersededSet]
	};
}

function retireCheckedByScopeBudgetDetailed(
	shopping: ShoppingItem[],
	budgetForScope: (scopeKey: string) => Map<string, number> | undefined
): { shopping: ShoppingItem[]; retired: ShoppingItem[] } {
	const result: ShoppingItem[] = [];
	const retired: ShoppingItem[] = [];
	const usedRetiredIds = new Set<string>();
	const recordRetired = (item: ShoppingItem) => {
		if (retired.length >= MAX_SHOPPING_ITEMS) return;
		if (!Number.isFinite(item.quantity) || !(item.quantity > 0)) return;
		const canonical = toCanonicalShoppingItem({
			...item,
			checked: true,
			quantity: roundShoppingQuantity(Math.min(MAX_SHOPPING_QUANTITY, item.quantity))
		});
		if (!(canonical.quantity > 0)) return;
		const id = usedRetiredIds.has(canonical.id)
			? nextFreeItemId(canonical, usedRetiredIds)
			: (usedRetiredIds.add(canonical.id), canonical.id);
		retired.push(id === canonical.id ? canonical : { ...canonical, id });
	};
	for (const item of shopping) {
		if (
			!item.checked ||
			!Number.isFinite(item.quantity) ||
			!(item.quantity > 0) ||
			!item.unit.trim()
		) {
			result.push({ ...item });
			continue;
		}
		const scopeBudget = budgetForScope(item.sourceKey ?? '');
		if (!scopeBudget) {
			result.push({ ...item });
			continue;
		}
		const currentKey = bucketKey(item.name, item.unit);
		const currentUnit = unitInfo(item.unit);
		const provKey = item.requirementKey ? normalizeLegacyBucketKey(item.requirementKey) : undefined;
		const matchKey =
			(scopeBudget.get(currentKey) ?? 0) > 0
				? currentKey
				: provKey && (scopeBudget.get(provKey) ?? 0) > 0
					? provKey
					: undefined;
		if (!matchKey) {
			result.push({ ...item });
			continue;
		}
		const availableBase = scopeBudget.get(matchKey) ?? 0;
		const matchDimension = splitBucketKey(matchKey)?.dimension;
		if (matchDimension === undefined || currentUnit.dimension === matchDimension) {
			const itemBase = item.quantity * currentUnit.factor;
			const retiredBase = Math.min(itemBase, availableBase);
			scopeBudget.set(matchKey, Math.max(0, availableBase - retiredBase));
			const remainingBase = Math.max(0, itemBase - retiredBase);
			const remainingQuantity =
				remainingBase > 0.00001 ? roundShoppingQuantity(remainingBase / currentUnit.factor) : 0;
			if (remainingQuantity > 0) {
				result.push({ ...item, quantity: remainingQuantity });
				const retiredQuantity = roundShoppingQuantity(
					Math.max(0, item.quantity - remainingQuantity)
				);
				if (retiredQuantity > 0) {
					const { requirementQuantity: _reqQty, ...partialItem } = item;
					recordRetired({ ...partialItem, quantity: retiredQuantity });
				}
			} else {
				recordRetired(item);
			}
			continue;
		}
		if (
			item.requirementQuantity !== undefined &&
			Number.isFinite(item.requirementQuantity) &&
			item.requirementQuantity > 0
		) {
			const itemBase = item.requirementQuantity;
			const retiredBase = Math.min(itemBase, availableBase);
			scopeBudget.set(matchKey, Math.max(0, availableBase - retiredBase));
			const remainingBase = Math.max(0, itemBase - retiredBase);
			const remainingQuantity =
				remainingBase > 0.00001
					? roundShoppingQuantity(item.quantity * (remainingBase / itemBase))
					: 0;
			if (remainingQuantity > 0) {
				result.push({
					...item,
					quantity: remainingQuantity,
					requirementQuantity: remainingBase
				});
				const retiredQuantity = roundShoppingQuantity(
					Math.max(0, item.quantity - remainingQuantity)
				);
				if (retiredQuantity > 0) {
					recordRetired({
						...item,
						quantity: retiredQuantity,
						requirementQuantity: Math.max(0, itemBase - remainingBase)
					});
				}
			} else {
				recordRetired(item);
			}
			continue;
		}
		result.push({ ...item });
	}
	return { shopping: result, retired };
}

function retireCheckedByScopeBudget(
	shopping: ShoppingItem[],
	budgetForScope: (scopeKey: string) => Map<string, number> | undefined
): ShoppingItem[] {
	return retireCheckedByScopeBudgetDetailed(shopping, budgetForScope).shopping;
}

export type RetireCheckedShoppingContext = {
	meals?: readonly Meal[];
	recipes?: readonly Recipe[];
};

/**
 * Retire matching checked shopping rows in place up to the added non-expired pantry
 * quantities, sharing one pooled meal-plan budget across `week:*` and `range:*` scopes
 * (prioritizing active scopes ahead of historical checked-only scopes) while keeping
 * standalone `recipe:<id>` scopes and manual unscoped rows independent.
 *
 * For `week:*` and `range:*` scopes, dated additions are allocated in chronological meal
 * order (soonest-expiring lots first) against uncompleted planned meal requirements in the
 * scope so short-dated lots only retire quantities for meals they can serve (falling back
 * to `scope.endDate` when meal context is omitted), while undated additions remain eligible
 * for any checked quantity in the scope.
 */
export function retireCheckedShoppingItems(
	shopping: ShoppingItem[],
	additions: Array<Pick<Ingredient, 'name' | 'quantity' | 'unit' | 'expires'>>,
	now: Date = new Date(),
	context?: RetireCheckedShoppingContext
): ShoppingItem[] {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const addedByBucket = new Map<string, number>();
	type RetirementLot = { remainingBase: number; expiryOrdinal?: number };
	const mealPlanLotsByBucket = new Map<string, RetirementLot[]>();
	for (const item of additions) {
		if (!Number.isFinite(item.quantity) || !(item.quantity > 0) || !item.unit.trim()) continue;
		const status = expiryStatus(item.expires, safeNow);
		if (status === 'expired' || (Boolean(item.expires?.trim()) && status === 'unknown')) continue;
		const normalizedName = normalizeName(item.name);
		if (!normalizedName) continue;
		const rawExpires = item.expires?.trim();
		let expiryOrdinal: number | undefined;
		if (rawExpires) {
			const parsedExpiry = parseCalendarDate(rawExpires);
			if (!parsedExpiry) continue;
			expiryOrdinal = dateOrdinal(parsedExpiry);
		}
		const unit = unitInfo(item.unit);
		const key = bucketKeyForUnit(item.name, unit);
		const quantityBase = item.quantity * unit.factor;
		addedByBucket.set(key, (addedByBucket.get(key) ?? 0) + quantityBase);
		const lots = mealPlanLotsByBucket.get(key) ?? [];
		lots.push({ remainingBase: quantityBase, expiryOrdinal });
		mealPlanLotsByBucket.set(key, lots);
	}
	if (addedByBucket.size === 0) return shopping.map((item) => ({ ...item }));

	for (const lots of mealPlanLotsByBucket.values()) {
		lots.sort(
			(a, b) =>
				(a.expiryOrdinal ?? Number.MAX_SAFE_INTEGER) - (b.expiryOrdinal ?? Number.MAX_SAFE_INTEGER)
		);
	}

	const hasMealContext = context?.meals !== undefined && context?.recipes !== undefined;
	const recipesById = hasMealContext
		? new Map(context.recipes!.map((recipe) => [recipe.id, recipe]))
		: undefined;
	const todayKey = localCalendarKey(safeNow);
	const parsedToday = parseCalendarDate(todayKey);
	const todayOrdinal = parsedToday ? dateOrdinal(parsedToday) : 0;
	type DatedMealRequirement = {
		remainingBase: number;
		mealOrdinal: number;
		chronologicalOrdinal: number;
		slotRank: number;
	};
	const mealRequirementsByScope = new Map<string, Map<string, DatedMealRequirement[]>>();
	const scopeEndOrdinalCache = new Map<string, number | undefined>();

	const getScopeMealRequirements = (scope: MealPlanScope, key: string): DatedMealRequirement[] => {
		let scopeMap = mealRequirementsByScope.get(scope.sourceKey);
		if (!scopeMap) {
			scopeMap = new Map<string, DatedMealRequirement[]>();
			for (const meal of context?.meals ?? []) {
				if (
					meal.completedAt ||
					!meal.recipeId ||
					meal.servings === undefined ||
					!Number.isFinite(meal.servings) ||
					meal.servings <= 0
				) {
					continue;
				}
				const mealDate = meal.date.trim();
				if (!scopeCoversDate(scope, mealDate)) continue;
				const parsedMealDate = parseCalendarDate(mealDate);
				if (!parsedMealDate) continue;
				const rawMealOrdinal = dateOrdinal(parsedMealDate);
				const mealOrdinal = Math.max(todayOrdinal, rawMealOrdinal);
				const recipe = recipesById?.get(meal.recipeId);
				if (!recipe) continue;
				const hasServingBaseline = Number.isFinite(recipe.servings) && recipe.servings > 0;
				if (!hasServingBaseline) continue;
				const scale = meal.servings / recipe.servings;
				const slotRank =
					meal.slot === 'Breakfast'
						? 0
						: meal.slot === 'Lunch'
							? 1
							: meal.slot === 'Dinner'
								? 2
								: 3;
				for (const ing of recipe.ingredients) {
					if (!Number.isFinite(ing.quantity) || !(ing.quantity > 0) || !ing.unit.trim()) continue;
					const ingUnit = unitInfo(ing.unit);
					const ingKey = bucketKeyForUnit(ing.name, ingUnit);
					const list = scopeMap.get(ingKey) ?? [];
					list.push({
						remainingBase: ing.quantity * scale * ingUnit.factor,
						mealOrdinal,
						chronologicalOrdinal: rawMealOrdinal,
						slotRank
					});
					scopeMap.set(ingKey, list);
				}
			}
			for (const list of scopeMap.values()) {
				list.sort(
					(a, b) => a.chronologicalOrdinal - b.chronologicalOrdinal || a.slotRank - b.slotRank
				);
			}
			mealRequirementsByScope.set(scope.sourceKey, scopeMap);
		}
		return scopeMap.get(key) ?? [];
	};

	const getScopeEndOrdinal = (scope: MealPlanScope): number | undefined => {
		if (!scopeEndOrdinalCache.has(scope.sourceKey)) {
			const parsedEnd = parseCalendarDate(scope.endDate);
			scopeEndOrdinalCache.set(scope.sourceKey, parsedEnd ? dateOrdinal(parsedEnd) : undefined);
		}
		return scopeEndOrdinalCache.get(scope.sourceKey);
	};

	const isLotEligibleWithoutContext = (lot: RetirementLot, scope: MealPlanScope): boolean => {
		if (lot.expiryOrdinal === undefined) return true;
		const scopeEndOrdinal = getScopeEndOrdinal(scope);
		return scopeEndOrdinal !== undefined && lot.expiryOrdinal >= scopeEndOrdinal;
	};

	const computeEligibleMealPlanBase = (
		lots: readonly RetirementLot[],
		scope: MealPlanScope,
		key: string
	): number => {
		if (!hasMealContext) {
			let eligibleSum = 0;
			for (const lot of lots) {
				if (lot.remainingBase > 0 && isLotEligibleWithoutContext(lot, scope)) {
					eligibleSum += lot.remainingBase;
				}
			}
			return eligibleSum;
		}
		const requirements = getScopeMealRequirements(scope, key);
		const lotRem = lots.map((lot) => lot.remainingBase);
		let eligibleSum = 0;
		for (const req of requirements) {
			let need = req.remainingBase;
			if (!(need > 0)) continue;
			for (let i = 0; i < lots.length; i++) {
				if (!(need > 0)) break;
				const avail = lotRem[i]!;
				if (!(avail > 0)) continue;
				const lotExpiry = lots[i]!.expiryOrdinal;
				if (lotExpiry !== undefined && lotExpiry < req.mealOrdinal) continue;
				const taken = Math.min(need, avail);
				lotRem[i] = avail - taken;
				need -= taken;
				eligibleSum += taken;
			}
		}
		for (let i = 0; i < lots.length; i++) {
			if (lots[i]!.expiryOrdinal === undefined && lotRem[i]! > 0) {
				eligibleSum += lotRem[i]!;
			}
		}
		return eligibleSum;
	};

	const consumeEligibleMealPlanBase = (
		lots: RetirementLot[],
		scope: MealPlanScope,
		key: string,
		usedBase: number
	): void => {
		let used = usedBase;
		if (!(used > 0)) return;
		if (!hasMealContext) {
			for (const lot of lots) {
				if (!(used > 0)) break;
				if (!(lot.remainingBase > 0) || !isLotEligibleWithoutContext(lot, scope)) continue;
				const taken = Math.min(used, lot.remainingBase);
				lot.remainingBase -= taken;
				used -= taken;
			}
			return;
		}
		const requirements = getScopeMealRequirements(scope, key);
		for (const req of requirements) {
			if (!(used > 0)) break;
			if (!(req.remainingBase > 0)) continue;
			for (const lot of lots) {
				if (!(used > 0) || !(req.remainingBase > 0)) break;
				if (!(lot.remainingBase > 0)) continue;
				if (lot.expiryOrdinal !== undefined && lot.expiryOrdinal < req.mealOrdinal) continue;
				const taken = Math.min(used, req.remainingBase, lot.remainingBase);
				if (taken > 0) {
					lot.remainingBase -= taken;
					req.remainingBase -= taken;
					used -= taken;
				}
			}
		}
		for (const lot of lots) {
			if (!(used > 0)) break;
			if (lot.expiryOrdinal !== undefined || !(lot.remainingBase > 0)) continue;
			const taken = Math.min(used, lot.remainingBase);
			if (taken > 0) {
				lot.remainingBase -= taken;
				used -= taken;
			}
		}
	};

	const uncheckedScopeKeys = new Set<string>();
	for (const item of shopping) {
		if (!item.checked && item.sourceKey) uncheckedScopeKeys.add(item.sourceKey);
	}

	const budgetsByScope = new Map<string, Map<string, number>>();
	const indexed = shopping.map((item, index) => {
		const scope = parseMealPlanScope(item.sourceKey);
		const isHistoricalMealPlan = Boolean(
			item.checked && scope && scope.endDate < todayKey && !uncheckedScopeKeys.has(scope.sourceKey)
		);
		return { item, index, isHistoricalMealPlan };
	});
	const prioritized = [
		...indexed.filter((entry) => !entry.isHistoricalMealPlan),
		...indexed.filter((entry) => entry.isHistoricalMealPlan)
	];
	const retiredEntries: Array<{ index: number; item: ShoppingItem }> = [];
	for (const entry of prioritized) {
		if (!entry.item.checked) {
			retiredEntries.push({ index: entry.index, item: { ...entry.item } });
			continue;
		}
		const scope = parseMealPlanScope(entry.item.sourceKey);
		if (scope) {
			const currentKey = bucketKey(entry.item.name, entry.item.unit);
			const provKey = entry.item.requirementKey
				? normalizeLegacyBucketKey(entry.item.requirementKey)
				: undefined;
			const candidateKeys =
				provKey && provKey !== currentKey ? [currentKey, provKey] : [currentKey];
			const eligibleBudget = new Map<string, number>();
			const initialEligible = new Map<string, number>();
			for (const key of candidateKeys) {
				const lots = mealPlanLotsByBucket.get(key);
				if (!lots) continue;
				const eligibleSum = computeEligibleMealPlanBase(lots, scope, key);
				if (eligibleSum > 0) {
					eligibleBudget.set(key, eligibleSum);
					initialEligible.set(key, eligibleSum);
				}
			}
			const [surviving] = retireCheckedByScopeBudget([entry.item], () => eligibleBudget);
			for (const [key, initial] of initialEligible) {
				const used = initial - (eligibleBudget.get(key) ?? 0);
				if (!(used > 0)) continue;
				const lots = mealPlanLotsByBucket.get(key);
				if (!lots) continue;
				consumeEligibleMealPlanBase(lots, scope, key, used);
			}
			if (surviving) {
				retiredEntries.push({ index: entry.index, item: surviving });
			}
			continue;
		}
		const [surviving] = retireCheckedByScopeBudget([entry.item], (scopeKey) => {
			let budget = budgetsByScope.get(scopeKey);
			if (!budget) {
				budget = new Map(addedByBucket);
				budgetsByScope.set(scopeKey, budget);
			}
			return budget;
		});
		if (surviving) {
			retiredEntries.push({ index: entry.index, item: surviving });
		}
	}
	retiredEntries.sort((a, b) => a.index - b.index);
	return retiredEntries.map((entry) => entry.item);
}

const MAX_PANTRY_ITEMS = 1_000;

function isMergeablePantryLot(item: Pick<Ingredient, 'sample' | 'expires'>): boolean {
	return !item.sample && !item.expires?.trim();
}

export type PantryMergeIndex = {
	find(name: string, unit: string): Ingredient | undefined;
	add(item: Ingredient): void;
};

/**
 * Build a first-match bucket index for user-owned, non-expiring pantry lots so repeated
 * merge lookups avoid linearly rescanning `pantry`.
 */
export function createPantryMergeIndex(pantry: readonly Ingredient[]): PantryMergeIndex {
	const byBucket = new Map<string, Ingredient>();
	const add = (item: Ingredient): void => {
		if (!isMergeablePantryLot(item)) return;
		const key = bucketKey(item.name, item.unit);
		if (!byBucket.has(key)) {
			byBucket.set(key, item);
		}
	};
	for (const item of pantry) {
		add(item);
	}
	return {
		find(name: string, unit: string): Ingredient | undefined {
			if (!name.trim() || !unit.trim()) return undefined;
			return byBucket.get(bucketKey(name, unit));
		},
		add
	};
}

/** Find an existing user-owned, non-expiring pantry row matching an ingredient's normalized name and unit dimension. */
export function findPantryMergeDestination(
	pantry: readonly Ingredient[],
	name: string,
	unit: string
): Ingredient | undefined {
	if (!name.trim() || !unit.trim()) return undefined;
	const key = bucketKey(name, unit);
	return pantry.find(
		(item) => isMergeablePantryLot(item) && bucketKey(item.name, item.unit) === key
	);
}

function findDatedPantryMergeDestination(
	pantry: readonly Ingredient[],
	name: string,
	unit: string,
	expires: string
): Ingredient | undefined {
	const trimmedExpires = expires.trim();
	if (!name.trim() || !unit.trim() || !trimmedExpires) return undefined;
	const key = bucketKey(name, unit);
	return pantry.find(
		(item) =>
			!item.sample &&
			item.expires?.trim() === trimmedExpires &&
			bucketKey(item.name, item.unit) === key
	);
}

/**
 * Resolve a transferred shopping item's pantry category:
 * 1. Explicit non-empty item.category on the ShoppingItem
 * 2. Optional trailing [Category] tag on item.name
 * 3. Matching pantry lot (active, expired, depleted, or sample) with the same normalized name
 * 4. Canonical ingredient-name dictionary fallback (or 'Pantry')
 */
export function resolveTransferredPantryCategory(
	pantry: Ingredient[],
	item: Pick<ShoppingItem, 'name' | 'unit' | 'category'>
): string {
	const explicit = item.category?.trim().slice(0, 100);
	if (explicit) return explicit;

	const tagged = extractIngredientCategoryTag(item.name);
	if (tagged.category) return tagged.category.slice(0, 100);

	const normalizedName = normalizeName(tagged.name);
	if (normalizedName) {
		const userLot = pantry.find((lot) => {
			const category = lot.category?.trim();
			return (
				!lot.sample &&
				Boolean(category) &&
				category!.toLowerCase() !== 'pantry' &&
				normalizeName(lot.name) === normalizedName
			);
		});
		if (userLot) return userLot.category.trim().slice(0, 100);

		const sampleLot = pantry.find((lot) => {
			const category = lot.category?.trim();
			return (
				Boolean(lot.sample) &&
				Boolean(category) &&
				category!.toLowerCase() !== 'pantry' &&
				normalizeName(lot.name) === normalizedName
			);
		});
		if (sampleLot) return sampleLot.category.trim().slice(0, 100);
	}

	return inferIngredientCategory(tagged.name, item.unit).slice(0, 100) || 'Pantry';
}

/**
 * Gate incoming pantry items against the 1,000-lot ceiling while normalizing name,
 * unit (with optional fallback), and 6-decimal quantity bounds. Mergeable unexpired
 * non-sample buckets pass even at full capacity; new buckets reserve remaining slots.
 */
export function gatePantryIntake<T extends Pick<ShoppingItem, 'name' | 'quantity' | 'unit'>>(
	pantry: readonly Ingredient[],
	items: readonly T[],
	options?: { fallbackUnit?: string }
): { accepted: T[]; skippedCapacity: number } {
	const existingKeys = new Set(
		pantry
			.filter(
				(item) =>
					isMergeablePantryLot(item) || (Number.isFinite(item.quantity) && item.quantity <= 0)
			)
			.map((item) => bucketKey(item.name, item.unit))
	);
	const fallbackUnit = options?.fallbackUnit?.trim().slice(0, 40) ?? '';
	let lotCount = pantry.length;
	let skippedCapacity = 0;
	const accepted: T[] = [];
	for (const item of items) {
		const trimmedName = item.name.trim();
		const tagged = trimmedName.endsWith(']')
			? extractIngredientCategoryTag(trimmedName)
			: undefined;
		const name = (tagged ? tagged.name : trimmedName).slice(0, 200);
		const unit = item.unit.trim().slice(0, 40) || fallbackUnit;
		if (!name || !unit || !Number.isFinite(item.quantity) || item.quantity < MIN_SHOPPING_QUANTITY)
			continue;
		if (!normalizeName(name)) continue;
		const hasExpiry = Boolean((item as { expires?: string }).expires?.trim());
		const key = bucketKey(name, unit);
		if (hasExpiry || !existingKeys.has(key)) {
			if (lotCount >= MAX_PANTRY_ITEMS) {
				skippedCapacity += 1;
				continue;
			}
			if (!hasExpiry) existingKeys.add(key);
			lotCount += 1;
		}
		const existingCategory = (item as { category?: string }).category;
		accepted.push({
			...item,
			name,
			unit,
			quantity: roundShoppingQuantity(Math.min(MAX_SHOPPING_QUANTITY, item.quantity)),
			...(!existingCategory?.trim() && tagged?.category ? { category: tagged.category } : {})
		});
	}
	return { accepted, skippedCapacity };
}

/** Merge structured or manual additions into pantry stock while preserving recognized categories. */
export function mergePantryAdditions(
	pantry: Ingredient[],
	additions: PantryAddition[],
	createId: () => string = () => globalThis.crypto.randomUUID()
): Ingredient[] {
	let result = pantry.map((item) => ({ ...item }));
	const buckets = new Map<
		string,
		{
			rawUnit: string;
			name: string;
			unit: ReturnType<typeof unitInfo>;
			quantityBase: number;
			category: string;
		}
	>();
	const datedBuckets = new Map<
		string,
		{
			key: string;
			rawUnit: string;
			name: string;
			unit: ReturnType<typeof unitInfo>;
			quantityBase: number;
			category: string;
			expires: string;
		}
	>();
	for (const item of additions) {
		const tagged = extractIngredientCategoryTag(item.name);
		const trimmedName = tagged.name.trim().slice(0, 200);
		const quantity = Number(item.quantity);
		const trimmedUnit = item.unit.trim();
		if (
			!trimmedName ||
			!Number.isFinite(quantity) ||
			quantity < MIN_SHOPPING_QUANTITY ||
			!trimmedUnit
		)
			continue;
		const normalizedName = normalizeName(trimmedName);
		if (!normalizedName) continue;
		const unit = unitInfo(trimmedUnit);
		const category = resolveTransferredPantryCategory(pantry, {
			name: item.name,
			unit: trimmedUnit,
			category: item.category
		});
		const expires = item.expires?.trim().slice(0, 50);
		const key = bucketKey(trimmedName, trimmedUnit);
		if (expires) {
			const datedKey = `${key}\u0000${expires}`;
			const bucket = datedBuckets.get(datedKey) ?? {
				key,
				rawUnit: trimmedUnit,
				name: trimmedName,
				unit,
				quantityBase: 0,
				category,
				expires
			};
			bucket.quantityBase += quantity * unit.factor;
			if (!specificCategory(bucket.category) && Boolean(specificCategory(category))) {
				bucket.category = category;
			}
			datedBuckets.set(datedKey, bucket);
			continue;
		}
		const bucket = buckets.get(key) ?? {
			rawUnit: trimmedUnit,
			name: trimmedName,
			unit,
			quantityBase: 0,
			category
		};
		bucket.quantityBase += quantity * unit.factor;
		if (!specificCategory(bucket.category) && Boolean(specificCategory(category))) {
			bucket.category = category;
		}
		buckets.set(key, bucket);
	}

	const usedIds = new Set(result.map((item) => item.id));
	const allocateId = () => {
		const baseId = createId();
		let id = baseId;
		let suffix = 2;
		while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
		usedIds.add(id);
		return id;
	};

	for (const [key, bucket] of buckets) {
		const quantity = Math.min(
			MAX_SHOPPING_QUANTITY,
			roundPantryQuantity(bucket.quantityBase / bucket.unit.factor)
		);
		if (quantity < MIN_SHOPPING_QUANTITY) continue;

		const destination = findPantryMergeDestination(result, bucket.name, bucket.rawUnit);
		let inheritedCategory = specificCategory(bucket.category);
		if (!inheritedCategory) {
			for (const item of result) {
				if (bucketKey(item.name, item.unit) !== key) continue;
				if (Number.isFinite(item.quantity) && item.quantity <= 0) {
					const cat = specificCategory(item.category);
					if (cat) {
						inheritedCategory = cat;
						break;
					}
				}
			}
			if (!inheritedCategory) {
				for (const item of result) {
					if (bucketKey(item.name, item.unit) !== key) continue;
					const cat = specificCategory(item.category);
					if (cat) {
						inheritedCategory = cat;
						break;
					}
				}
			}
		}

		result = result.filter((item) => {
			if (item === destination) return true;
			if (bucketKey(item.name, item.unit) !== key) return true;
			return !(Number.isFinite(item.quantity) && item.quantity <= 0);
		});

		if (destination) {
			const baseline = Number.isFinite(destination.quantity)
				? Math.max(0, destination.quantity)
				: 0;
			destination.quantity = Math.min(
				MAX_SHOPPING_QUANTITY,
				roundPantryQuantity(baseline + bucket.quantityBase / unitInfo(destination.unit).factor)
			);
			if (destination.quantity > 0) {
				destination.restockQuantity = destination.quantity;
			}
			if (!destination.category?.trim()) {
				destination.category = (inheritedCategory ?? bucket.category) || 'Pantry';
			} else if (baseline <= 0 && !specificCategory(destination.category) && inheritedCategory) {
				destination.category = inheritedCategory;
			}
			continue;
		}
		if (result.length >= MAX_PANTRY_ITEMS) continue;

		result.push({
			id: allocateId(),
			name: bucket.name,
			quantity,
			unit: bucket.unit.display.slice(0, 40),
			category: (inheritedCategory ?? bucket.category)?.slice(0, 100) || 'Pantry',
			restockQuantity: quantity
		});
	}

	for (const bucket of datedBuckets.values()) {
		const quantity = Math.min(
			MAX_SHOPPING_QUANTITY,
			roundPantryQuantity(bucket.quantityBase / bucket.unit.factor)
		);
		if (quantity < MIN_SHOPPING_QUANTITY) continue;

		const destination = findDatedPantryMergeDestination(
			result,
			bucket.name,
			bucket.rawUnit,
			bucket.expires
		);
		let inheritedCategory = specificCategory(bucket.category);
		if (!inheritedCategory) {
			for (const item of result) {
				if (bucketKey(item.name, item.unit) !== bucket.key) continue;
				if (Number.isFinite(item.quantity) && item.quantity <= 0) {
					const cat = specificCategory(item.category);
					if (cat) {
						inheritedCategory = cat;
						break;
					}
				}
			}
			if (!inheritedCategory) {
				for (const item of result) {
					if (bucketKey(item.name, item.unit) !== bucket.key) continue;
					const cat = specificCategory(item.category);
					if (cat) {
						inheritedCategory = cat;
						break;
					}
				}
			}
		}

		result = result.filter((item) => {
			if (item === destination) return true;
			if (bucketKey(item.name, item.unit) !== bucket.key) return true;
			return !(Number.isFinite(item.quantity) && item.quantity <= 0);
		});

		if (destination) {
			const baseline = Number.isFinite(destination.quantity)
				? Math.max(0, destination.quantity)
				: 0;
			destination.quantity = Math.min(
				MAX_SHOPPING_QUANTITY,
				roundPantryQuantity(baseline + bucket.quantityBase / unitInfo(destination.unit).factor)
			);
			if (destination.quantity > 0) {
				destination.restockQuantity = destination.quantity;
			}
			if (!destination.category?.trim()) {
				destination.category = (inheritedCategory ?? bucket.category) || 'Pantry';
			} else if (baseline <= 0 && !specificCategory(destination.category) && inheritedCategory) {
				destination.category = inheritedCategory;
			}
			continue;
		}
		if (result.length >= MAX_PANTRY_ITEMS) continue;

		result.push({
			id: allocateId(),
			name: bucket.name,
			quantity,
			unit: bucket.unit.display.slice(0, 40),
			category: (inheritedCategory ?? bucket.category)?.slice(0, 100) || 'Pantry',
			expires: bucket.expires,
			restockQuantity: quantity
		});
	}

	return result;
}

/** Move checked purchases into pantry stock, merging aliases and compatible units safely. */
export function transferPurchasedItemsToPantry(
	pantry: Ingredient[],
	purchases: ShoppingItem[],
	createId: () => string = () => globalThis.crypto.randomUUID()
): Ingredient[] {
	return mergePantryAdditions(
		pantry,
		purchases
			.filter((item) => item.checked)
			.map((item) => {
				const tagged = extractIngredientCategoryTag(item.name);
				return {
					name: tagged.name,
					quantity: item.quantity,
					unit: item.unit,
					category: resolveTransferredPantryCategory(pantry, item)
				};
			}),
		createId
	);
}

function isUsablePantryLotExpiry(expires: string | undefined, now: Date): boolean {
	const status = expiryStatus(expires, now);
	return status !== 'expired' && (!expires?.trim() || status !== 'unknown');
}

/** Compute the positive non-expired stock increase between a previous and saved pantry lot. */
export function addedNonExpiredPantryItem(
	previous: Ingredient | undefined,
	next: Ingredient,
	now: Date = new Date()
): Ingredient | undefined {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	if (!isUsablePantryLotExpiry(next.expires, safeNow)) return undefined;
	if (!Number.isFinite(next.quantity) || !(next.quantity > 0) || !next.unit.trim()) {
		return undefined;
	}
	if (!previous || !isUsablePantryLotExpiry(previous.expires, safeNow)) return { ...next };
	if (
		normalizeName(previous.name) !== normalizeName(next.name) ||
		unitInfo(previous.unit).dimension !== unitInfo(next.unit).dimension
	) {
		return { ...next };
	}
	const previousInNextUnit =
		convertCompatibleQuantity(previous.quantity, previous.unit, next.unit) ?? 0;
	const delta = next.quantity - Math.max(0, previousInNextUnit);
	return delta > 0 ? { ...next, quantity: delta } : undefined;
}

function refreshActiveRecipeScopes(
	state: AppState,
	recipeIds: Iterable<string>,
	now: Date
): AppState {
	let next = state;
	const seen = new Set<string>();
	for (const recipeId of recipeIds) {
		if (!recipeId || seen.has(recipeId)) continue;
		seen.add(recipeId);
		if (next.recipes.some((recipe) => recipe.id === recipeId)) {
			next = refreshRecipeShopping(next, recipeId, now, { force: true });
		}
	}
	return next;
}

/**
 * Add pantry entries, retire matching checked shopping rows per scope up to non-expired
 * added quantities, and refresh active meal-plan and recipe:* scopes once.
 */
export function addPantryItems(
	state: AppState,
	additions: PantryAddition[],
	now: Date = new Date(),
	createId: () => string = () => globalThis.crypto.randomUUID()
): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const normalized = additions
		.filter((item) => item.checked !== false)
		.map((item) => ({
			...item,
			quantity:
				item.quantity === null ||
				item.quantity === undefined ||
				(typeof item.quantity === 'string' && item.quantity.trim() === '')
					? Number.NaN
					: Number(item.quantity)
		}));
	const { accepted } = gatePantryIntake(state.pantry, normalized);
	const scopes = activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow });
	if (scopes.length === 0)
		scopes.push(...pantryAffectedMealPlanScopes(state.shopping, state.meals));
	const recipeIds = activeRecipeScopeIds(state.shopping, state.recipes);
	const pantry = mergePantryAdditions(state.pantry, accepted, createId);
	const shopping = retireCheckedShoppingItems(state.shopping, accepted, safeNow, {
		meals: state.meals,
		recipes: state.recipes
	});
	const refreshedMeals = refreshMealPlanScopes({ ...state, pantry, shopping }, scopes, safeNow);
	return refreshActiveRecipeScopes(refreshedMeals, recipeIds, safeNow);
}

/**
 * Move selected or all checked shopping purchases into pantry, remove those checked rows,
 * and refresh active meal-plan and recipe:* scopes once.
 */
export function movePurchasesToPantry(
	state: AppState,
	now: Date = new Date(),
	createId: () => string = () => globalThis.crypto.randomUUID(),
	selectedIds?: Iterable<string>
): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const selection = selectedIds ? new Set(selectedIds) : undefined;
	const checked = state.shopping.filter(
		(item) => item.checked && (!selection || selection.has(item.id))
	);
	const { accepted } = gatePantryIntake(state.pantry, checked);
	const acceptedIds = new Set(accepted.map((item) => item.id));
	const scopes = activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow });
	if (scopes.length === 0)
		scopes.push(...pantryAffectedMealPlanScopes(state.shopping, state.meals));
	const recipeIds = activeRecipeScopeIds(state.shopping, state.recipes);
	const pantry = transferPurchasedItemsToPantry(state.pantry, accepted, createId);
	const shopping = state.shopping.filter((item) => !acceptedIds.has(item.id));
	const refreshedMeals = refreshMealPlanScopes({ ...state, pantry, shopping }, scopes, safeNow);
	return refreshActiveRecipeScopes(refreshedMeals, recipeIds, safeNow);
}

function restockPantryLots(
	pantry: Ingredient[],
	shopping: ShoppingItem[],
	matchesLot: (item: Ingredient, safeNow: Date) => boolean,
	selectedIds?: Iterable<string>,
	createId: () => string = () => globalThis.crypto.randomUUID(),
	now: Date = new Date(),
	options?: {
		keepMatchedLots?: boolean;
		skipStockedBuckets?: boolean;
		raiseUnscopedQuantity?: boolean;
		resolveQuantity?: (item: Ingredient, lotUnit: UnitInfo) => number;
		targetStore?: string;
	}
): {
	pantry: Ingredient[];
	shopping: ShoppingItem[];
	restockedCount: number;
	addedCount: number;
	updatedCount: number;
} {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const keepMatchedLots = options?.keepMatchedLots ?? false;
	const skipStockedBuckets = options?.skipStockedBuckets ?? true;
	const raiseUnscopedQuantity = options?.raiseUnscopedQuantity ?? false;
	const selection = selectedIds ? new Set(selectedIds) : undefined;
	const storeFilter = options?.targetStore?.trim();
	const filterByStore = Boolean(storeFilter && storeFilter !== 'all');
	const targetStoreKey =
		storeFilter === UNASSIGNED_SHOPPING_STORE ? '' : normalizeShoppingStoreKey(storeFilter);
	const normalizedTargetStore =
		filterByStore && storeFilter !== UNASSIGNED_SHOPPING_STORE
			? normalizeShoppingStore(storeFilter)
			: undefined;
	const nextPantry: Ingredient[] = [];
	const uncheckedShopping = shopping.filter((item) => !item.checked).map((item) => ({ ...item }));
	const checkedShopping = shopping.filter((item) => item.checked).map((item) => ({ ...item }));
	const addedShopping: ShoppingItem[] = [];
	const usedIds = new Set(shopping.map((item) => item.id));

	const stockedBuckets = new Set<string>();
	const checkedBuckets = new Set<string>();
	if (!selection) {
		if (skipStockedBuckets) {
			for (const lot of pantry) {
				if (!lot.name.trim() || !Number.isFinite(lot.quantity) || !(lot.quantity > 0)) continue;
				const status = expiryStatus(lot.expires, safeNow);
				if (status === 'expired' || (Boolean(lot.expires?.trim()) && status === 'unknown'))
					continue;
				stockedBuckets.add(bucketKey(lot.name, lot.unit.trim() || 'piece'));
			}
		}
		for (const entry of checkedShopping) {
			if (!entry.name.trim() || !Number.isFinite(entry.quantity) || !(entry.quantity > 0)) continue;
			checkedBuckets.add(bucketKey(entry.name, entry.unit.trim() || 'piece'));
		}
	}

	let addedByBucket: Map<string, IndexedShoppingBucket> | undefined;
	let unscopedUncheckedByBucket: Map<string, IndexedShoppingBucket> | undefined;
	let scopedUncheckedByBucket: Map<string, IndexedShoppingBucket> | undefined;

	let restockedCount = 0;
	let addedCount = 0;
	let updatedCount = 0;
	for (const item of pantry) {
		const isSelected = !selection || selection.has(item.id);
		const name = item.name.trim().slice(0, 200);
		if (!isSelected || !matchesLot(item, safeNow) || !name) {
			nextPantry.push({ ...item });
			continue;
		}
		if (keepMatchedLots) {
			nextPantry.push({ ...item });
		}

		const unit = item.unit.trim().slice(0, 40) || 'piece';
		const lotUnit = unitInfo(unit);
		const key = bucketKeyForUnit(name, lotUnit);
		if (!selection && (stockedBuckets.has(key) || checkedBuckets.has(key))) {
			restockedCount++;
			continue;
		}

		if (!addedByBucket || !unscopedUncheckedByBucket || !scopedUncheckedByBucket) {
			addedByBucket = new Map();
			unscopedUncheckedByBucket = new Map();
			scopedUncheckedByBucket = new Map();
			for (const entry of uncheckedShopping) {
				if (!entry.name.trim()) continue;
				if (filterByStore && normalizeShoppingStoreKey(entry.store) !== targetStoreKey) {
					continue;
				}
				const targetMap = entry.sourceKey ? scopedUncheckedByBucket : unscopedUncheckedByBucket;
				const entryUnit = unitInfo(entry.unit.trim() || 'piece');
				const entryKey = bucketKeyForUnit(entry.name, entryUnit);
				if (!targetMap.has(entryKey)) {
					targetMap.set(entryKey, { item: entry, unitInfo: entryUnit });
				}
			}
		}

		const quantity = options?.resolveQuantity
			? options.resolveQuantity(item, lotUnit)
			: (() => {
					const rawQuantity =
						item.restockQuantity !== undefined &&
						Number.isFinite(item.restockQuantity) &&
						item.restockQuantity > 0
							? item.restockQuantity
							: Number.isFinite(item.quantity) && item.quantity > 0
								? item.quantity
								: undefined;
					return rawQuantity !== undefined
						? roundShoppingQuantity(Math.min(MAX_SHOPPING_QUANTITY, rawQuantity))
						: defaultRestockQuantity(lotUnit);
				})();
		if (!Number.isFinite(quantity) || !(quantity > 0)) {
			continue;
		}
		const category = specificCategory(item.category);
		const isSample = Boolean(item.sample);

		const existingAddedEntry = addedByBucket.get(key);
		if (existingAddedEntry) {
			const existingAdded = existingAddedEntry.item;
			const incomingBase = quantity * lotUnit.factor;
			const targetUnit = existingAddedEntry.unitInfo;
			const incomingInTargetUnit = roundShoppingQuantity(
				Math.min(MAX_SHOPPING_QUANTITY, incomingBase / targetUnit.factor)
			);
			if (incomingInTargetUnit > existingAdded.quantity) {
				existingAdded.quantity = incomingInTargetUnit;
			}
			if (!specificCategory(existingAdded.category) && category) {
				existingAdded.category = category;
			}
			if (existingAdded.sample && !isSample) {
				delete existingAdded.sample;
			}
			restockedCount++;
			continue;
		}

		const existingUnscopedEntry = unscopedUncheckedByBucket.get(key);
		if (existingUnscopedEntry) {
			const existingUnscoped = existingUnscopedEntry.item;
			if (raiseUnscopedQuantity) {
				const incomingBase = quantity * lotUnit.factor;
				const targetUnit = existingUnscopedEntry.unitInfo;
				const incomingInTargetUnit = roundShoppingQuantity(
					Math.min(MAX_SHOPPING_QUANTITY, incomingBase / targetUnit.factor)
				);
				if (incomingInTargetUnit > existingUnscoped.quantity) {
					existingUnscoped.quantity = incomingInTargetUnit;
					updatedCount++;
				}
			}
			if (!specificCategory(existingUnscoped.category) && category) {
				existingUnscoped.category = category;
			}
			if (existingUnscoped.sample && !isSample) {
				delete existingUnscoped.sample;
			}
			restockedCount++;
			continue;
		}

		const existingScopedEntry = scopedUncheckedByBucket.get(key);
		if (existingScopedEntry) {
			const existingScoped = existingScopedEntry.item;
			const incomingBase = quantity * lotUnit.factor;
			const hadFloor =
				existingScoped.restockQuantity !== undefined &&
				Number.isFinite(existingScoped.restockQuantity) &&
				existingScoped.restockQuantity > 0;
			const prevFloorUnit =
				existingScoped.restockUnit?.trim().slice(0, 40) ||
				existingScoped.unit.trim().slice(0, 40) ||
				'piece';
			const prevFloorBase = hadFloor
				? (existingScoped.restockQuantity ?? 0) * unitInfo(prevFloorUnit).factor
				: 0;
			if (!hadFloor || incomingBase > prevFloorBase) {
				existingScoped.restockQuantity = quantity;
				existingScoped.restockUnit = unit;
			}
			const floorBase = Math.max(incomingBase, prevFloorBase);
			const scopedUnit = existingScopedEntry.unitInfo;
			const floorInScopedUnit = roundShoppingQuantity(
				Math.min(MAX_SHOPPING_QUANTITY, floorBase / scopedUnit.factor)
			);
			if (floorInScopedUnit > existingScoped.quantity) {
				existingScoped.quantity = floorInScopedUnit;
				updatedCount++;
			}
			if (!specificCategory(existingScoped.category) && category) {
				existingScoped.category = category;
			}
			if (!hadFloor) {
				if (isSample) existingScoped.restockSample = true;
				else delete existingScoped.restockSample;
			} else if (existingScoped.restockSample && !isSample) {
				delete existingScoped.restockSample;
			}
			restockedCount++;
			continue;
		}

		if (
			uncheckedShopping.length + checkedShopping.length + addedShopping.length >=
			MAX_SHOPPING_ITEMS
		) {
			if (!keepMatchedLots) {
				nextPantry.push({ ...item });
			}
			continue;
		}
		const baseId = createId();
		let id = baseId;
		let suffix = 2;
		while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
		usedIds.add(id);
		const addedItem: ShoppingItem = {
			id,
			name,
			quantity,
			unit,
			checked: false,
			...(normalizedTargetStore ? { store: normalizedTargetStore } : {}),
			...(category ? { category } : {}),
			...(isSample ? { sample: true } : {})
		};
		addedShopping.push(addedItem);
		if (!addedByBucket.has(key)) {
			addedByBucket.set(key, { item: addedItem, unitInfo: lotUnit });
		}
		addedCount++;
		restockedCount++;
	}

	return {
		pantry: nextPantry,
		shopping: [...uncheckedShopping, ...addedShopping, ...checkedShopping],
		restockedCount,
		addedCount,
		updatedCount
	};
}

/** Move selected or all depleted pantry items into the shopping list without duplicating compatible unchecked entries. */
export function restockDepletedPantryItems(
	pantry: Ingredient[],
	shopping: ShoppingItem[],
	selectedIds?: Iterable<string>,
	createId: () => string = () => globalThis.crypto.randomUUID(),
	now: Date = new Date()
): { pantry: Ingredient[]; shopping: ShoppingItem[]; restockedCount: number; addedCount: number } {
	const {
		pantry: nextPantry,
		shopping: nextShopping,
		restockedCount,
		addedCount
	} = restockPantryLots(
		pantry,
		shopping,
		(item) => Number.isFinite(item.quantity) && item.quantity <= 0,
		selectedIds,
		createId,
		now
	);
	return { pantry: nextPantry, shopping: nextShopping, restockedCount, addedCount };
}

/** Move selected or all expired in-stock pantry items into the shopping list without duplicating compatible unchecked entries. */
export function restockExpiredPantryItems(
	pantry: Ingredient[],
	shopping: ShoppingItem[],
	selectedIds?: Iterable<string>,
	createId: () => string = () => globalThis.crypto.randomUUID(),
	now: Date = new Date()
): { pantry: Ingredient[]; shopping: ShoppingItem[]; restockedCount: number; addedCount: number } {
	const {
		pantry: nextPantry,
		shopping: nextShopping,
		restockedCount,
		addedCount
	} = restockPantryLots(
		pantry,
		shopping,
		(item, safeNow) =>
			Number.isFinite(item.quantity) &&
			item.quantity > 0 &&
			expiryStatus(item.expires, safeNow) === 'expired',
		selectedIds,
		createId,
		now
	);
	return { pantry: nextPantry, shopping: nextShopping, restockedCount, addedCount };
}

/** Add shortages for selected or all low-stock in-stock pantry items to the shopping list while leaving pantry lots intact. */
export function restockLowStockPantryItems(
	pantry: Ingredient[],
	shopping: ShoppingItem[],
	selectedIds?: Iterable<string>,
	createId: () => string = () => globalThis.crypto.randomUUID(),
	now: Date = new Date()
): {
	pantry: Ingredient[];
	shopping: ShoppingItem[];
	restockedCount: number;
	addedCount: number;
	updatedCount: number;
} {
	return restockPantryLots(
		pantry,
		shopping,
		(item, safeNow) => isPantryItemLowStock(item, safeNow),
		selectedIds,
		createId,
		now,
		{
			keepMatchedLots: true,
			skipStockedBuckets: false,
			raiseUnscopedQuantity: true,
			resolveQuantity: (item) =>
				roundShoppingQuantity(
					Math.min(MAX_SHOPPING_QUANTITY, (item.minQuantity ?? 0) - item.quantity)
				)
		}
	);
}

/** Remove selected or all expired in-stock pantry items. */
export function discardExpiredPantryItems(
	pantry: Ingredient[],
	selectedIds?: Iterable<string>,
	now: Date = new Date()
): { pantry: Ingredient[]; discardedCount: number } {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const selection = selectedIds ? new Set(selectedIds) : undefined;
	const nextPantry: Ingredient[] = [];
	let discardedCount = 0;
	for (const item of pantry) {
		const isSelected = !selection || selection.has(item.id);
		const isExpiredInStock =
			Number.isFinite(item.quantity) &&
			item.quantity > 0 &&
			expiryStatus(item.expires, safeNow) === 'expired';
		if (isSelected && isExpiredInStock) {
			discardedCount++;
			continue;
		}
		nextPantry.push({ ...item });
	}
	return { pantry: nextPantry, discardedCount };
}

/** Add arbitrary selected pantry items to the shopping list without duplicating compatible unchecked entries, keeping selected items in the pantry. */
export function restockSelectedPantryItems(
	pantry: Ingredient[],
	shopping: ShoppingItem[],
	selectedIds: Iterable<string>,
	createId: () => string = () => globalThis.crypto.randomUUID(),
	now: Date = new Date(),
	targetStore?: string
): { pantry: Ingredient[]; shopping: ShoppingItem[]; restockedCount: number; addedCount: number } {
	const selection = new Set(selectedIds);
	if (selection.size === 0) {
		return {
			pantry: pantry.map((item) => ({ ...item })),
			shopping: shopping.map((item) => ({ ...item })),
			restockedCount: 0,
			addedCount: 0
		};
	}
	const {
		pantry: nextPantry,
		shopping: nextShopping,
		restockedCount,
		addedCount
	} = restockPantryLots(pantry, shopping, () => true, selection, createId, now, {
		keepMatchedLots: true,
		targetStore
	});
	return { pantry: nextPantry, shopping: nextShopping, restockedCount, addedCount };
}

/** Move selected pantry items to a normalized category (trimmed, max 100 chars). */
export function recategorizePantryItems(
	pantry: Ingredient[],
	selectedIds: Iterable<string>,
	category: string
): { pantry: Ingredient[]; updatedCount: number } {
	const normalizedCategory = category.trim().slice(0, 100);
	const selection = new Set(selectedIds);
	if (!normalizedCategory || selection.size === 0) {
		return { pantry: pantry.map((item) => ({ ...item })), updatedCount: 0 };
	}
	let updatedCount = 0;
	const nextPantry = pantry.map((item) => {
		if (!selection.has(item.id)) return { ...item };
		const currentCategory = item.category.trim();
		if (currentCategory === normalizedCategory && item.category === normalizedCategory) {
			return { ...item };
		}
		updatedCount++;
		return {
			...promoteSampleIngredient(item),
			category: normalizedCategory
		};
	});
	return { pantry: nextPantry, updatedCount };
}

/** Mark selected pantry items in stock or out of stock while preserving restockQuantity baselines. */
export function setPantryItemsStock(
	pantry: Ingredient[],
	selectedIds: Iterable<string>,
	inStock: boolean,
	now: Date = new Date()
): { pantry: Ingredient[]; updatedCount: number } {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const selection = new Set(selectedIds);
	if (selection.size === 0) {
		return { pantry: pantry.map((item) => ({ ...item })), updatedCount: 0 };
	}
	let updatedCount = 0;
	const nextPantry = pantry.map((item) => {
		if (!selection.has(item.id)) return { ...item };
		const depleted = Number.isFinite(item.quantity) && item.quantity <= 0;
		if (inStock ? !depleted : depleted) {
			return { ...item };
		}
		const nextQuantity = inStock
			? (resolvePantryRestockBaseline(
					{
						name: item.name,
						quantity: 0,
						unit: item.unit,
						restockQuantity: item.restockQuantity
					},
					item
				) ?? defaultRestockQuantity(item.unit))
			: 0;
		const restockQuantity = resolvePantryRestockBaseline(
			{ name: item.name, quantity: nextQuantity, unit: item.unit },
			item
		);
		const updated: Ingredient = {
			...promoteSampleIngredient(item),
			quantity: nextQuantity
		};
		if (inStock && nextQuantity > 0 && expiryStatus(item.expires, safeNow) === 'expired') {
			delete updated.expires;
		}
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		updatedCount++;
		return updated;
	});
	return { pantry: nextPantry, updatedCount };
}

/** Delete arbitrary selected pantry items. */
export function deletePantryItems(
	pantry: Ingredient[],
	selectedIds: Iterable<string>
): { pantry: Ingredient[]; deletedCount: number } {
	const selection = new Set(selectedIds);
	if (selection.size === 0) {
		return { pantry: pantry.map((item) => ({ ...item })), deletedCount: 0 };
	}
	const nextPantry: Ingredient[] = [];
	let deletedCount = 0;
	for (const item of pantry) {
		if (selection.has(item.id)) {
			deletedCount++;
			continue;
		}
		nextPantry.push({ ...item });
	}
	return { pantry: nextPantry, deletedCount };
}

function recipeForMeal(state: AppState, meal: Meal): Recipe | undefined {
	if (!meal.recipeId) return undefined;
	return state.recipes.find((recipe) => recipe.id === meal.recipeId);
}

export const MAX_MEALS = 1_000;

function localCalendarKey(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function consumePantryDetailed(
	pantry: Ingredient[],
	recipe: Recipe,
	servings: number,
	now: Date = new Date()
): { pantry: Ingredient[]; deductions: PantryDeduction[]; uncoveredByBucket: Map<string, number> } {
	const consumed = consumeRecipeFromPantry(pantry, recipe, servings, now);
	const deductions: PantryDeduction[] = [];
	for (let index = 0; index < pantry.length; index += 1) {
		const before = pantry[index];
		const after = consumed.pantry[index];
		if (!before || !after) continue;
		const deducted = roundPantryQuantity(before.quantity - after.quantity);
		if (Number.isFinite(deducted) && deducted > 0) {
			const category = before.category.trim().slice(0, 100);
			const location = canonicalizePantryLocation(before.location);
			const expires = before.expires?.trim().slice(0, 50);
			deductions.push({
				pantryId: before.id,
				name: before.name,
				quantity: deducted,
				unit: before.unit,
				...(category ? { category } : {}),
				...(location ? { location } : {}),
				...(expires ? { expires } : {}),
				...(before.minQuantity !== undefined ? { minQuantity: before.minQuantity } : {})
			});
		}
	}
	return {
		pantry: consumed.pantry,
		deductions,
		uncoveredByBucket: consumed.uncoveredByBucket
	};
}

/** Clamp leftover servings between 0 and the meal's valid serving count. */
export function clampLeftoverServings(
	leftoverServings: number | undefined,
	servings: number
): number {
	const servingsLimit = Number.isFinite(servings) ? Math.max(0, servings) : 0;
	return Number.isFinite(leftoverServings)
		? roundQuantity(Math.min(servingsLimit, Math.max(0, leftoverServings as number)))
		: 0;
}

/** Deduct compatible non-expired pantry stock for a recipe scaled to cooked servings. */
export function consumePantry(
	pantry: Ingredient[],
	recipe: Recipe,
	servings: number,
	now: Date = new Date()
): Ingredient[] {
	return consumePantryDetailed(pantry, recipe, servings, now).pantry;
}

/**
 * Return meal-plan scope keys impacted by changes on `dates`: every active `range:*` or `week:*`
 * scope whose span covers a target date, creating `week:<monday>` for uncovered dates whenever
 * that week overlaps no active `range:*` scope in `shopping`.
 */
export function affectedMealPlanScopes(
	shopping: readonly Pick<ShoppingItem, 'checked' | 'sourceKey'>[],
	dates: Iterable<string>,
	options?: { meals?: readonly Meal[]; now?: Date }
): string[] {
	const targetDates = [
		...new Set([...dates].map((date) => date.trim()).filter((date) => isExactCalendarKey(date)))
	];
	const existingScopes = activeMealPlanScopes(shopping, options)
		.map((key) => parseMealPlanScope(key))
		.filter((scope): scope is MealPlanScope => Boolean(scope));
	const rangeScopes = existingScopes.filter((scope) => scope.kind === 'range');
	const checkedScopes = checkedOnlyMealPlanScopes(shopping).filter(
		(checkedScope) =>
			!rangeScopes.some((rangeScope) => mealPlanScopesOverlap(checkedScope, rangeScope))
	);
	const scopes = new Set<string>();
	for (const date of targetDates) {
		let covered = false;
		for (const scope of existingScopes) {
			if (scopeCoversDate(scope, date)) {
				scopes.add(scope.sourceKey);
				covered = true;
			}
		}
		if (!covered) {
			const start = weekStartForDate(date);
			const weekScope = parseMealPlanScope(`week:${start}`);
			const weekKey = `week:${start}`;
			const checkedWeek = checkedScopes.find(
				(scope) => scope.sourceKey === weekKey && scopeCoversDate(scope, date)
			);
			const checkedRange = [...checkedScopes]
				.reverse()
				.find((scope) => scope.kind === 'range' && scopeCoversDate(scope, date));
			if (checkedRange) {
				scopes.add(checkedRange.sourceKey);
			} else if (checkedWeek) {
				scopes.add(checkedWeek.sourceKey);
			} else if (
				weekScope &&
				!rangeScopes.some((rangeScope) => mealPlanScopesOverlap(weekScope, rangeScope))
			) {
				scopes.add(weekScope.sourceKey);
			}
		}
	}
	return [...scopes];
}

/**
 * Resolve the default planner shopping window (`Shop this week`), consolidating uncompleted
 * planned meals from `todayKey` onward (up to 31 days) into one active scope when viewing the
 * current week and no unchecked custom `range:*` exists.
 */
export function resolvePlannerDefaultShoppingWindow(
	state: Pick<AppState, 'meals' | 'shopping'>,
	visibleWeekStart: string,
	visibleWeekEnd: string,
	todayKey: string
): { startDate: string; endDate: string; sourceKey: string } {
	const isCurrentWeek = todayKey >= visibleWeekStart && todayKey <= visibleWeekEnd;
	const startDate = isCurrentWeek ? todayKey : visibleWeekStart;
	let endDate = visibleWeekEnd;
	const hasUncheckedRange = activeMealPlanScopes(state.shopping).some(
		(key) => parseMealPlanScope(key)?.kind === 'range'
	);
	if (isCurrentWeek && !hasUncheckedRange && isExactCalendarKey(todayKey)) {
		const maxEnd = addDaysToCalendarKey(todayKey, MAX_SHOPPING_RANGE_DAYS - 1) || visibleWeekEnd;
		const checkedScopes = checkedOnlyMealPlanScopes(state.shopping);
		for (const meal of state.meals) {
			if (meal.completedAt) continue;
			const d = meal.date.trim();
			if (!isExactCalendarKey(d) || d < todayKey || d > maxEnd) continue;
			if (checkedScopes.some((scope) => scopeCoversDate(scope, d))) continue;
			if (d > endDate) endDate = d;
		}
	}
	return {
		startDate,
		endDate,
		sourceKey: formatRangeScopeKey(startDate, endDate)
	};
}

export type ConsolidatedMealPlanResolution =
	| { kind: 'custom-range'; scopes: string[] }
	| { kind: 'single'; scopeKey: string }
	| { kind: 'none' };

/**
 * Resolve the single active meal-plan shopping scope from uncompleted planned meals from today
 * onward when no unchecked custom `range:*` exists, or respect active unchecked `range:*` locks.
 */
export function resolveConsolidatedMealPlanScope(
	state: Pick<AppState, 'meals' | 'shopping'>,
	options?: {
		mutatedDates?: Iterable<string>;
		now?: Date;
		preferTodayRange?: boolean;
	}
): ConsolidatedMealPlanResolution {
	const safeNow = options?.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
	const todayKey = localCalendarKey(safeNow);
	const mutatedDates = new Set(
		[...(options?.mutatedDates ?? [])]
			.map((date) => date.trim())
			.filter((date) => isExactCalendarKey(date))
	);
	const uncheckedScopes = activeMealPlanScopes(state.shopping)
		.map((key) => parseMealPlanScope(key))
		.filter((scope): scope is MealPlanScope => Boolean(scope));
	const hasUncheckedRange = uncheckedScopes.some((scope) => scope.kind === 'range');
	if (!options?.preferTodayRange && hasUncheckedRange) {
		return {
			kind: 'custom-range',
			scopes: affectedMealPlanScopes(state.shopping as ShoppingItem[], mutatedDates)
		};
	}

	const checkedScopes = checkedOnlyMealPlanScopes(state.shopping);
	const untouchedCheckedScopes = checkedScopes.filter(
		(scope) => ![...mutatedDates].some((date) => scopeCoversDate(scope, date))
	);
	const touchedCheckedScopes = checkedScopes.filter((scope) =>
		[...mutatedDates].some((date) => scopeCoversDate(scope, date))
	);

	const uncompletedDates = [
		...new Set(
			state.meals
				.filter((meal) => !meal.completedAt && isExactCalendarKey(meal.date.trim()))
				.map((meal) => meal.date.trim())
		)
	].sort();

	if (uncompletedDates.length === 0) {
		if (options?.preferTodayRange) {
			const mondayKey = weekStartForDate(todayKey);
			const sundayKey = addDaysToCalendarKey(mondayKey, 6) || todayKey;
			return { kind: 'single', scopeKey: formatRangeScopeKey(todayKey, sundayKey) };
		}
		return { kind: 'none' };
	}

	const isCoveredByUntouchedChecked = (date: string) =>
		untouchedCheckedScopes.some((scope) => scopeCoversDate(scope, date));

	const upcomingDates = uncompletedDates.filter(
		(date) => date >= todayKey && !isCoveredByUntouchedChecked(date)
	);

	if (upcomingDates.length === 0) {
		if (options?.preferTodayRange) {
			const mondayKey = weekStartForDate(todayKey);
			const sundayKey = addDaysToCalendarKey(mondayKey, 6) || todayKey;
			return { kind: 'single', scopeKey: formatRangeScopeKey(todayKey, sundayKey) };
		}
		const hasAnyUpcomingMeal = uncompletedDates.some((date) => date >= todayKey);
		if (hasAnyUpcomingMeal) {
			return { kind: 'none' };
		}
		const pastUncovered = uncompletedDates.filter((date) => !isCoveredByUntouchedChecked(date));
		if (pastUncovered.length === 0) return { kind: 'none' };
		const firstPast = pastUncovered[0]!;
		const maxPastEnd = addDaysToCalendarKey(firstPast, MAX_SHOPPING_RANGE_DAYS - 1) || firstPast;
		const boundedPast = pastUncovered.filter((date) => date <= maxPastEnd);
		const lastPast = boundedPast[boundedPast.length - 1]!;
		const firstWeek = weekStartForDate(firstPast);
		const lastWeek = weekStartForDate(lastPast);
		if (firstWeek && firstWeek === lastWeek) {
			return { kind: 'single', scopeKey: `week:${firstWeek}` };
		}
		return { kind: 'single', scopeKey: formatRangeScopeKey(firstPast, lastPast) };
	}

	if (
		!options?.preferTodayRange &&
		touchedCheckedScopes.length === 1 &&
		upcomingDates.every((date) => scopeCoversDate(touchedCheckedScopes[0]!, date))
	) {
		return { kind: 'single', scopeKey: touchedCheckedScopes[0]!.sourceKey };
	}

	const firstDate = upcomingDates[0]!;
	const maxEnd = addDaysToCalendarKey(firstDate, MAX_SHOPPING_RANGE_DAYS - 1) || firstDate;
	const boundedDates = upcomingDates.filter((date) => date <= maxEnd);
	const lastDate = boundedDates[boundedDates.length - 1]!;
	const firstWeek = weekStartForDate(firstDate);
	const lastWeek = weekStartForDate(lastDate);

	if (!options?.preferTodayRange && firstWeek && firstWeek === lastWeek) {
		const singleWeekKey = `week:${firstWeek}`;
		const singleWeekEnd = addDaysToCalendarKey(firstWeek, 6) || firstWeek;
		const alreadyActiveWeek = uncheckedScopes.some((scope) => scope.sourceKey === singleWeekKey);
		const hasSkippedPastInWeek = uncompletedDates.some(
			(date) => date >= firstWeek && date < todayKey
		);
		const overlapsUntouchedChecked = untouchedCheckedScopes.some(
			(scope) => scope.startDate <= singleWeekEnd && scope.endDate >= firstWeek
		);
		if (alreadyActiveWeek || (!hasSkippedPastInWeek && !overlapsUntouchedChecked)) {
			return { kind: 'single', scopeKey: singleWeekKey };
		}
	}

	const currentWeekStart = weekStartForDate(todayKey);
	const currentWeekEnd = addDaysToCalendarKey(currentWeekStart, 6) || todayKey;
	const hasCheckedBeforeFirst = untouchedCheckedScopes.some(
		(scope) => scope.endDate >= todayKey && scope.startDate < firstDate
	);
	const maxFromToday = addDaysToCalendarKey(todayKey, MAX_SHOPPING_RANGE_DAYS - 1) || todayKey;
	const canStartToday =
		!hasCheckedBeforeFirst &&
		(firstWeek === currentWeekStart || Boolean(options?.preferTodayRange)) &&
		lastDate <= maxFromToday;
	const startDate = canStartToday ? todayKey : firstDate;
	const hasCheckedAfterLastInCurrentWeek = untouchedCheckedScopes.some(
		(scope) => scope.startDate > lastDate && scope.startDate <= currentWeekEnd
	);
	const rawEndDate =
		lastDate < currentWeekEnd && startDate <= currentWeekEnd && !hasCheckedAfterLastInCurrentWeek
			? currentWeekEnd
			: lastDate;
	const clampedEndMax = addDaysToCalendarKey(startDate, MAX_SHOPPING_RANGE_DAYS - 1) || rawEndDate;
	const endDate = rawEndDate <= clampedEndMax ? rawEndDate : clampedEndMax;
	return { kind: 'single', scopeKey: formatRangeScopeKey(startDate, endDate) };
}

/**
 * Refresh a single-recipe shopping scope when that recipe already has generated items in the list,
 * scaling from the recipe's current servings baseline while preserving manual and checked rows.
 */
export function refreshRecipeShopping(
	state: AppState,
	recipeId: string,
	now: Date = new Date(),
	options?: { force?: boolean; servings?: number }
): AppState {
	const sourceKey = `recipe:${recipeId}`;
	if (!options?.force && !state.shopping.some((item) => item.sourceKey === sourceKey)) return state;
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const target = state.recipes.find((recipe) => recipe.id === recipeId);
	const meals =
		target && options?.servings !== undefined
			? [
					{
						id: sourceKey,
						date: '',
						slot: 'Dinner' as const,
						recipeId: target.id,
						servings: options.servings
					}
				]
			: undefined;
	const additions = target ? buildShoppingList([target], state.pantry, meals, safeNow) : [];
	const shopping = reconcileShoppingList(
		state.shopping,
		additions,
		sourceKey,
		dismissedKeysForScope(state.dismissedShopping, sourceKey)
	);
	return { ...state, shopping };
}

function cloneRecipe(recipe: Recipe): Recipe {
	const { stepSections, importNotes, ...rest } = recipe;
	const normalizedStepSections = stepSections
		? stepSections.slice(0, recipe.steps.length).map((entry) => entry.trim().slice(0, 100))
		: undefined;
	return {
		...rest,
		tags: [...recipe.tags],
		ingredients: recipe.ingredients.map(({ note, section, ...item }) => {
			const trimmedNote = note?.trim();
			const trimmedSection = section?.trim();
			return {
				...item,
				...(trimmedNote ? { note: trimmedNote } : {}),
				...(trimmedSection ? { section: trimmedSection } : {})
			};
		}),
		steps: [...recipe.steps],
		...(normalizedStepSections?.some(Boolean) ? { stepSections: normalizedStepSections } : {}),
		nutrition: { ...recipe.nutrition },
		...(importNotes ? { importNotes: [...importNotes] } : {})
	};
}

/** Return true when servings or ingredient entries changed compared to the previous recipe. */
export function recipeNeedsNutritionRefresh(
	previous: Recipe | undefined,
	updated: Recipe
): boolean {
	if (!previous) return false;
	if (previous.servings !== updated.servings) return true;
	if (previous.ingredients.length !== updated.ingredients.length) return true;
	return previous.ingredients.some((item, index) => {
		const next = updated.ingredients[index];
		return item.name !== next.name || item.quantity !== next.quantity || item.unit !== next.unit;
	});
}

/** Clone a saved or unsaved recipe from state for manual editing. */
export function recipeForEdit(state: AppState, recipeId: string): Recipe | null {
	const target = state.recipes.find((recipe) => recipe.id === recipeId);
	return target ? cloneRecipe(target) : null;
}

function withPreferencesRatings(
	preferences: Preferences,
	ratings: Record<string, number> | undefined
): Preferences {
	const { ratings: _prevRatings, ...rest } = preferences;
	return ratings && Object.keys(ratings).length > 0 ? { ...rest, ratings } : rest;
}

function stripUndefinedRecipeOptionals(recipe: Recipe): Recipe {
	for (const key of [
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
	] as const) {
		if (recipe[key] === undefined) delete recipe[key];
	}
	return recipe;
}

/**
 * Sync personal recipe rating preferences and refresh any scheduled weekly or existing
 * single-recipe shopping scopes affected by saving `updated` into `recipes`.
 */
export function reconcileSavedRecipe(
	state: AppState,
	recipes: Recipe[],
	updated: Recipe,
	now: Date = new Date()
): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const previous = state.recipes.find((recipe) => recipe.id === updated.id);
	const shoppingDemandChanged =
		!previous ||
		previous.saved !== updated.saved ||
		previous.servings !== updated.servings ||
		previous.ingredients.length !== updated.ingredients.length ||
		previous.ingredients.some((ingredient, index) => {
			const nextIngredient = updated.ingredients[index];
			return (
				ingredient.name !== nextIngredient?.name ||
				ingredient.quantity !== nextIngredient?.quantity ||
				ingredient.unit !== nextIngredient?.unit
			);
		});
	let preferences = state.preferences;
	if (updated.rating !== undefined) {
		const nextRatings = applyRecipeRating(
			updated,
			state.preferences.ratings,
			updated.rating > 0 ? updated.rating : undefined
		);
		preferences = withPreferencesRatings(state.preferences, nextRatings);
	}

	let next: AppState = { ...state, recipes, preferences };
	if (!shoppingDemandChanged) return next;
	const plannedMealDates = next.meals
		.filter((meal) => !meal.completedAt && meal.recipeId === updated.id)
		.map((meal) => meal.date);
	next = refreshMealPlanScopes(
		next,
		affectedMealPlanScopes(next.shopping, plannedMealDates, { meals: next.meals, now: safeNow }),
		safeNow
	);
	next = refreshRecipeShopping(next, updated.id, safeNow);
	return next;
}

/**
 * Insert or update a recipe, track provenance, nutrition staleness, and ratings, and refresh
 * affected weekly and existing single-recipe shopping scopes.
 */
export function upsertRecipe(
	state: AppState,
	recipe: Recipe,
	now: Date = new Date(),
	options?: { replaceSource?: boolean; preserveNutritionStale?: boolean }
): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const previous = state.recipes.find((item) => item.id === recipe.id);
	const updated = stripUndefinedRecipeOptionals(promoteSampleBookmark(cloneRecipe(recipe)));
	if (previous) {
		if (recipe.saved === undefined && previous.saved !== undefined) {
			updated.saved = previous.saved;
		}
		if (recipe.importNotes === undefined && previous.importNotes !== undefined) {
			updated.importNotes = [...previous.importNotes];
		}
		if (recipe.hidden === undefined && previous.hidden !== undefined) {
			updated.hidden = previous.hidden;
		}
	}
	if (!updated.source) delete updated.source;
	if (previous?.provenance === 'manual') updated.provenance = 'manual';
	else if (updated.provenance === undefined && previous?.provenance) {
		updated.provenance = previous.provenance;
	}
	if (recipe.source === undefined) {
		if (!options?.replaceSource && previous?.source) updated.source = previous.source;
		else delete updated.source;
	} else {
		const trimmedSource = recipe.source.trim();
		if (trimmedSource) updated.source = trimmedSource;
		else delete updated.source;
	}
	if (recipe.sourceName === undefined) {
		if (!options?.replaceSource && previous?.sourceName) updated.sourceName = previous.sourceName;
		else delete updated.sourceName;
	} else {
		const trimmedSourceName = recipe.sourceName.trim().slice(0, 200);
		if (trimmedSourceName) updated.sourceName = trimmedSourceName;
		else delete updated.sourceName;
	}
	if (!options?.preserveNutritionStale) {
		const quantitiesChanged = recipeNeedsNutritionRefresh(previous, updated);
		const nutritionChanged = Boolean(
			previous && hasNutritionChanged(updated.nutrition, previous.nutrition)
		);
		const nutritionStale = resolveRecipeNutritionStale({
			nutrition: updated.nutrition,
			provenance: updated.provenance,
			previousStale: previous?.nutritionStale ?? updated.nutritionStale,
			quantitiesChanged,
			nutritionChanged
		});
		if (nutritionStale !== undefined) updated.nutritionStale = nutritionStale;
		else delete updated.nutritionStale;
	}
	let preferences = state.preferences;
	if (recipe.rating !== undefined) {
		const nextRatings = applyRecipeRating(
			updated,
			state.preferences.ratings,
			recipe.rating > 0 ? recipe.rating : undefined
		);
		preferences = withPreferencesRatings(state.preferences, nextRatings);
	} else if (previous) {
		const existingRating = previous.rating ?? state.preferences.ratings?.[updated.id];
		if (existingRating !== undefined && existingRating > 0) {
			const nextRatings = applyRecipeRating(updated, state.preferences.ratings, existingRating);
			preferences = withPreferencesRatings(state.preferences, nextRatings);
		} else {
			delete updated.rating;
		}
	} else {
		delete updated.rating;
	}
	const recipes = !previous
		? [updated, ...state.recipes]
		: !previous.saved && Boolean(updated.saved)
			? [updated, ...state.recipes.filter((item) => item.id !== updated.id)]
			: state.recipes.map((item) => (item.id === updated.id ? updated : item));
	return reconcileSavedRecipe({ ...state, preferences }, recipes, updated, safeNow);
}

/** Save an edited recipe (whether previously saved or unsaved) into the recipe collection. */
export function saveEditedRecipe(
	state: AppState,
	updated: Recipe,
	now: Date = new Date(),
	options?: { preserveNutritionStale?: boolean }
): AppState {
	return upsertRecipe(state, { ...updated, saved: true }, now, {
		replaceSource: true,
		...(options?.preserveNutritionStale ? { preserveNutritionStale: true } : {})
	});
}

/** Delete a recipe, its scheduled/completed meals, rating, and recipe shopping scope, then refresh meal-plan scopes. */
export function deleteRecipe(state: AppState, recipeId: string, now: Date = new Date()): AppState {
	if (!state.recipes.some((recipe) => recipe.id === recipeId)) return state;
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const impactedMeals = state.meals.filter((meal) => meal.recipeId === recipeId);
	const impactedDates = impactedMeals.filter((meal) => !meal.completedAt).map((meal) => meal.date);
	const scopesToRefresh = affectedMealPlanScopes(state.shopping, impactedDates, {
		meals: state.meals,
		now: safeNow
	});
	const recipes = state.recipes.filter((recipe) => recipe.id !== recipeId);
	const meals = state.meals.filter((meal) => meal.recipeId !== recipeId);
	const shopping = reconcileShoppingList(
		state.shopping,
		[],
		`recipe:${recipeId}`,
		dismissedKeysForScope(state.dismissedShopping, `recipe:${recipeId}`),
		{ resetEdits: true }
	);
	const dismissedShopping = clearScopeDismissals(state.dismissedShopping, `recipe:${recipeId}`);
	let preferences = state.preferences;
	if (state.preferences.ratings && recipeId in state.preferences.ratings) {
		const ratings = { ...state.preferences.ratings };
		delete ratings[recipeId];
		preferences = withPreferencesRatings(state.preferences, ratings);
	}
	const { dismissedShopping: _prevDismissed, ...restState } = state;
	const nextBase: AppState = {
		...restState,
		recipes,
		meals,
		shopping,
		...(dismissedShopping ? { dismissedShopping } : {}),
		preferences
	};
	if (impactedDates.length === 0) return nextBase;
	return refreshMealPlanScopes(nextBase, scopesToRefresh, safeNow);
}

/** Delete multiple recipes, their meals, ratings, and recipe shopping scopes, then refresh affected meal-plan scopes once. */
export function deleteRecipes(
	state: AppState,
	recipeIds: Iterable<string>,
	now: Date = new Date()
): { state: AppState; deletedCount: number; impactedMealCount: number } {
	const requestedIds = new Set(recipeIds);
	if (requestedIds.size === 0) {
		return { state, deletedCount: 0, impactedMealCount: 0 };
	}
	const deletedIds = new Set(
		state.recipes.filter((recipe) => requestedIds.has(recipe.id)).map((recipe) => recipe.id)
	);
	if (deletedIds.size === 0) {
		return { state, deletedCount: 0, impactedMealCount: 0 };
	}
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const impactedMeals = state.meals.filter((meal) =>
		Boolean(meal.recipeId && deletedIds.has(meal.recipeId))
	);
	const impactedDates = impactedMeals.filter((meal) => !meal.completedAt).map((meal) => meal.date);
	const scopesToRefresh = affectedMealPlanScopes(state.shopping, impactedDates, {
		meals: state.meals,
		now: safeNow
	});
	const recipes = state.recipes.filter((recipe) => !deletedIds.has(recipe.id));
	const meals = state.meals.filter((meal) => !meal.recipeId || !deletedIds.has(meal.recipeId));
	let shopping = state.shopping;
	let dismissedShopping = state.dismissedShopping;
	for (const recipeId of deletedIds) {
		const scopeKey = `recipe:${recipeId}`;
		shopping = reconcileShoppingList(
			shopping,
			[],
			scopeKey,
			dismissedKeysForScope(dismissedShopping, scopeKey),
			{ resetEdits: true }
		);
		dismissedShopping = clearScopeDismissals(dismissedShopping, scopeKey);
	}
	let preferences = state.preferences;
	if (state.preferences.ratings) {
		let ratingsChanged = false;
		const ratings = { ...state.preferences.ratings };
		for (const recipeId of deletedIds) {
			if (recipeId in ratings) {
				delete ratings[recipeId];
				ratingsChanged = true;
			}
		}
		if (ratingsChanged) {
			preferences = withPreferencesRatings(state.preferences, ratings);
		}
	}
	const { dismissedShopping: _prevDismissed, ...restState } = state;
	const nextBase: AppState = {
		...restState,
		recipes,
		meals,
		shopping,
		...(dismissedShopping ? { dismissedShopping } : {}),
		preferences
	};
	const nextState =
		impactedDates.length === 0
			? nextBase
			: refreshMealPlanScopes(nextBase, scopesToRefresh, safeNow);
	return {
		state: nextState,
		deletedCount: deletedIds.size,
		impactedMealCount: impactedMeals.length
	};
}

/**
 * Add or update a meal (preserving completion metadata on already-cooked meals, clamping
 * leftover updates, and stripping completion fields on uncompleted meals) and refresh both
 * previous and target meal-plan scopes when planned meals change.
 */
export function upsertMeal(
	state: AppState,
	meal: Meal,
	now: Date = new Date(),
	options?: { preserveSample?: boolean }
): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const previous = state.meals.find((item) => item.id === meal.id);
	if (!previous && state.meals.length >= MAX_MEALS) return state;
	const sourceMeal = options?.preserveSample ? meal : promoteSampleMeal(meal);
	const normalizedRecipeId =
		typeof sourceMeal.recipeId === 'string'
			? sourceMeal.recipeId.trim().slice(0, 100) || undefined
			: undefined;
	const normalizedNote =
		typeof sourceMeal.note === 'string'
			? sourceMeal.note.trim().slice(0, 200) || undefined
			: undefined;
	if (!normalizedRecipeId && !normalizedNote) return state;
	const normalizedServings =
		normalizedRecipeId !== undefined
			? typeof sourceMeal.servings === 'number' && Number.isFinite(sourceMeal.servings)
				? Math.round(Math.min(10_000, Math.max(1, sourceMeal.servings)))
				: 2
			: typeof sourceMeal.servings === 'number' && Number.isFinite(sourceMeal.servings)
				? Math.round(Math.min(10_000, Math.max(1, sourceMeal.servings)))
				: undefined;
	const requestedLeftovers = sourceMeal.leftoverServings;
	const baseMeal: Meal = {
		id: sourceMeal.id,
		date: sourceMeal.date,
		slot: sourceMeal.slot,
		...(normalizedRecipeId !== undefined ? { recipeId: normalizedRecipeId } : {}),
		...(normalizedServings !== undefined ? { servings: normalizedServings } : {}),
		...(normalizedNote !== undefined ? { note: normalizedNote } : {}),
		...(sourceMeal.sample !== undefined ? { sample: sourceMeal.sample } : {})
	};
	if (previous?.completedAt && normalizedRecipeId !== undefined) {
		const rawLeftovers = requestedLeftovers ?? previous.leftoverServings;
		const leftoverServings =
			rawLeftovers === undefined || !Number.isFinite(rawLeftovers)
				? undefined
				: clampLeftoverServings(rawLeftovers, baseMeal.servings ?? 2);
		const nextMeal: Meal = {
			...baseMeal,
			completedAt: previous.completedAt,
			...(leftoverServings !== undefined ? { leftoverServings } : {}),
			...(previous.pantryDeductions ? { pantryDeductions: previous.pantryDeductions } : {}),
			...(previous.retiredShopping ? { retiredShopping: previous.retiredShopping } : {})
		};
		const meals = state.meals.map((item) => (item.id === nextMeal.id ? nextMeal : item));
		return { ...state, meals };
	}
	const nextMeal: Meal = { ...baseMeal };
	const meals = previous
		? state.meals.map((item) => (item.id === nextMeal.id ? nextMeal : item))
		: [...state.meals, nextMeal];
	const dates = previous ? [previous.date, nextMeal.date] : [nextMeal.date];
	if (previous?.completedAt) {
		const reversed = reverseCompletedMealConsumption(state.pantry, state.shopping, previous);
		const pantryChanged = reversed.pantry !== state.pantry;
		const activeRecipeIds = pantryChanged
			? activeRecipeScopeIds(reversed.shopping, state.recipes)
			: [];
		const nextBase: AppState = {
			...state,
			meals,
			pantry: reversed.pantry,
			shopping: reversed.shopping
		};
		const withRecipesRefreshed =
			activeRecipeIds.length > 0
				? refreshActiveRecipeScopes(nextBase, activeRecipeIds, safeNow)
				: nextBase;
		const scopesToRefresh = new Set<string>([
			...affectedMealPlanScopes(withRecipesRefreshed.shopping, dates, {
				meals: [...state.meals, nextMeal],
				now: safeNow
			}),
			...(pantryChanged
				? [
						...activeMealPlanScopes(withRecipesRefreshed.shopping, { meals, now: safeNow }),
						...pantryAffectedMealPlanScopes(withRecipesRefreshed.shopping, meals)
					]
				: [])
		]);
		return refreshMealPlanScopes(withRecipesRefreshed, scopesToRefresh, safeNow);
	}
	const scopesToRefresh = affectedMealPlanScopes(state.shopping, dates, {
		meals: [...state.meals, nextMeal],
		now: safeNow
	});
	return refreshMealPlanScopes({ ...state, meals }, scopesToRefresh, safeNow);
}

/** Remove a planned or completed meal and refresh its covering meal-plan scopes. */
export function deleteMeal(state: AppState, mealId: string, now: Date = new Date()): AppState {
	const removed = state.meals.find((meal) => meal.id === mealId);
	if (!removed) return state;
	const meals = state.meals.filter((meal) => meal.id !== mealId);
	if (removed.completedAt) return { ...state, meals };
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const scopesToRefresh = affectedMealPlanScopes(state.shopping, [removed.date], {
		meals: state.meals,
		now: safeNow
	});
	return refreshMealPlanScopes({ ...state, meals }, scopesToRefresh, safeNow);
}

/** Restore a removed meal without reapplying any deductions from its original completion. */
export function restoreDeletedMeal(state: AppState, meal: Meal, now: Date = new Date()): AppState {
	const hasRecipe = Boolean(meal.recipeId);
	const hasNote = Boolean(meal.note?.trim());
	if (
		state.meals.length >= MAX_MEALS ||
		(!hasRecipe && !hasNote) ||
		(hasRecipe && !state.recipes.some((recipe) => recipe.id === meal.recipeId)) ||
		state.meals.some((entry) => entry.id === meal.id)
	) {
		return state;
	}
	if (meal.completedAt && hasRecipe) return { ...state, meals: [...state.meals, meal] };
	return upsertMeal(state, meal, now, { preserveSample: true });
}

const SCHEDULED_MEAL_SLOTS = new Set(['Breakfast', 'Lunch', 'Dinner']);

/** Return true when a meal record is a completed scheduled slot eligible for `reopenMeal`. */
export function canReopenMeal(
	meal: Pick<Meal, 'completedAt' | 'slot' | 'date' | 'recipeId'>
): boolean {
	return (
		Boolean(meal.completedAt) &&
		Boolean(meal.recipeId) &&
		SCHEDULED_MEAL_SLOTS.has(meal.slot) &&
		isExactCalendarKey(meal.date.trim())
	);
}

function allocateRestoredPantryId(baseId: string, usedIds: Set<string>): string {
	const cleanedBase = baseId.trim().slice(0, 100) || 'pantry-restored';
	if (!usedIds.has(cleanedBase)) {
		usedIds.add(cleanedBase);
		return cleanedBase;
	}
	const prefix = cleanedBase.slice(0, 90) || 'pantry-restored';
	let suffix = 2;
	let suffixText = `-${suffix}`;
	let candidate = `${prefix.slice(0, 100 - suffixText.length)}${suffixText}`;
	while (usedIds.has(candidate)) {
		suffix += 1;
		suffixText = `-${suffix}`;
		candidate = `${prefix.slice(0, 100 - suffixText.length)}${suffixText}`;
	}
	usedIds.add(candidate);
	return candidate;
}

/**
 * Credit recorded per-lot `pantryDeductions` back onto `pantry`, converting compatible units,
 * restoring `restockQuantity` baselines, and recreating cleared lots within the 1,000-lot cap.
 */
export function creditPantryDeductions(
	pantry: Ingredient[],
	deductions: readonly PantryDeduction[] | undefined
): Ingredient[] {
	if (!deductions?.length) return pantry;
	const nextPantry = pantry.map((item) => ({ ...item }));
	const usedIds = new Set(nextPantry.map((item) => item.id));
	let changed = false;

	const creditExistingLot = (lot: Ingredient, addedInLotUnit: number) => {
		const baseQty = Number.isFinite(lot.quantity) ? Math.max(0, lot.quantity) : 0;
		const nextQty = roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, baseQty + addedInLotUnit));
		const prevRestock =
			lot.restockQuantity !== undefined &&
			Number.isFinite(lot.restockQuantity) &&
			lot.restockQuantity > 0
				? lot.restockQuantity
				: 0;
		const nextRestock = roundPantryQuantity(
			Math.min(MAX_SHOPPING_QUANTITY, Math.max(prevRestock, nextQty))
		);
		if (nextQty !== lot.quantity || (nextRestock > 0 && nextRestock !== lot.restockQuantity)) {
			lot.quantity = nextQty;
			if (nextRestock > 0) lot.restockQuantity = nextRestock;
			changed = true;
		}
	};

	for (const deduction of deductions) {
		const trimmedName = deduction.name.trim().slice(0, 200);
		const trimmedUnit = deduction.unit.trim().slice(0, 40);
		if (
			!trimmedName ||
			!trimmedUnit ||
			!Number.isFinite(deduction.quantity) ||
			!(deduction.quantity > 0)
		) {
			continue;
		}
		const normalizedDeductionName = normalizeName(trimmedName);
		if (!normalizedDeductionName) continue;
		const clampedQty = roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, deduction.quantity));
		if (!(clampedQty > 0)) continue;
		const deductionCategory = deduction.category?.trim().slice(0, 100) || undefined;
		const deductionLocation = canonicalizePantryLocation(deduction.location);
		const deductionExpires = deduction.expires?.trim().slice(0, 50) || undefined;

		const directLot = nextPantry.find((lot) => lot.id === deduction.pantryId);
		if (directLot && normalizeName(directLot.name) === normalizedDeductionName) {
			const converted = convertCompatibleQuantity(clampedQty, trimmedUnit, directLot.unit);
			if (converted !== undefined && Number.isFinite(converted) && converted > 0) {
				creditExistingLot(directLot, converted);
				continue;
			}
		}

		if (!directLot && nextPantry.length < MAX_PANTRY_ITEMS) {
			const id = allocateRestoredPantryId(deduction.pantryId, usedIds);
			nextPantry.push({
				id,
				name: trimmedName,
				quantity: clampedQty,
				unit: trimmedUnit,
				category:
					deductionCategory ??
					resolveTransferredPantryCategory(nextPantry, {
						name: trimmedName,
						unit: trimmedUnit
					}),
				...(deductionLocation !== undefined ? { location: deductionLocation } : {}),
				...(deductionExpires !== undefined ? { expires: deductionExpires } : {}),
				...(deduction.minQuantity !== undefined &&
				Number.isFinite(deduction.minQuantity) &&
				deduction.minQuantity > 0
					? { minQuantity: Math.min(1_000_000, deduction.minQuantity) }
					: {}),
				restockQuantity: clampedQty
			});
			changed = true;
			continue;
		}

		const mergeDest = deductionExpires
			? findDatedPantryMergeDestination(nextPantry, trimmedName, trimmedUnit, deductionExpires)
			: findPantryMergeDestination(nextPantry, trimmedName, trimmedUnit);
		if (mergeDest) {
			const converted = convertCompatibleQuantity(clampedQty, trimmedUnit, mergeDest.unit);
			if (converted !== undefined && Number.isFinite(converted) && converted > 0) {
				creditExistingLot(mergeDest, converted);
				continue;
			}
		}

		if (nextPantry.length < MAX_PANTRY_ITEMS) {
			const id = allocateRestoredPantryId(`${deduction.pantryId.slice(0, 90)}-restored`, usedIds);
			nextPantry.push({
				id,
				name: trimmedName,
				quantity: clampedQty,
				unit: trimmedUnit,
				category:
					deductionCategory ??
					resolveTransferredPantryCategory(nextPantry, {
						name: trimmedName,
						unit: trimmedUnit
					}),
				...(deductionLocation !== undefined ? { location: deductionLocation } : {}),
				...(deductionExpires !== undefined ? { expires: deductionExpires } : {}),
				...(deduction.minQuantity !== undefined &&
				Number.isFinite(deduction.minQuantity) &&
				deduction.minQuantity > 0
					? { minQuantity: Math.min(1_000_000, deduction.minQuantity) }
					: {}),
				restockQuantity: clampedQty
			});
			changed = true;
		}
	}

	return changed ? nextPantry : pantry;
}

function restoreRetiredShoppingRows(
	shopping: ShoppingItem[],
	retiredShopping: readonly ShoppingItem[] | undefined
): ShoppingItem[] {
	if (!retiredShopping?.length) return shopping;
	const nextShopping = shopping.map((item) => ({ ...item }));
	const usedIds = new Set(nextShopping.map((item) => item.id));
	let changed = false;

	const mergeIntoCheckedRow = (targetIndex: number, retiredItem: ShoppingItem): boolean => {
		const target = nextShopping[targetIndex];
		if (!target || !target.checked) return false;
		if ((target.sourceKey ?? '') !== (retiredItem.sourceKey ?? '')) return false;
		if (normalizeName(target.name) !== normalizeName(retiredItem.name)) return false;
		const addedQty = convertCompatibleQuantity(retiredItem.quantity, retiredItem.unit, target.unit);
		if (addedQty === undefined || !Number.isFinite(addedQty) || !(addedQty > 0)) return false;
		const baseQty = Number.isFinite(target.quantity) ? Math.max(0, target.quantity) : 0;
		const nextQty = roundShoppingQuantity(Math.min(MAX_SHOPPING_QUANTITY, baseQty + addedQty));
		const nextReqQty =
			target.requirementQuantity !== undefined && retiredItem.requirementQuantity !== undefined
				? Math.min(10_000_000_000, target.requirementQuantity + retiredItem.requirementQuantity)
				: target.requirementQuantity;
		nextShopping[targetIndex] = toCanonicalShoppingItem({
			...target,
			quantity: nextQty,
			...(nextReqQty !== undefined ? { requirementQuantity: nextReqQty } : {})
		});
		changed = true;
		return true;
	};

	for (const rawRetired of retiredShopping) {
		const trimmedName = rawRetired.name.trim().slice(0, 200);
		const trimmedUnit = rawRetired.unit.trim().slice(0, 40);
		if (
			!trimmedName ||
			!trimmedUnit ||
			!Number.isFinite(rawRetired.quantity) ||
			!(rawRetired.quantity > 0)
		) {
			continue;
		}
		const clampedQty = roundShoppingQuantity(Math.min(MAX_SHOPPING_QUANTITY, rawRetired.quantity));
		if (!(clampedQty > 0)) continue;
		const retiredItem = toCanonicalShoppingItem({
			...rawRetired,
			name: trimmedName,
			unit: trimmedUnit,
			quantity: clampedQty,
			checked: true
		});

		const sameIdIndex = nextShopping.findIndex((item) => item.id === retiredItem.id);
		if (sameIdIndex !== -1) {
			if (mergeIntoCheckedRow(sameIdIndex, retiredItem)) continue;
			const compatibleIndex = nextShopping.findIndex(
				(item, index) =>
					index !== sameIdIndex &&
					item.checked &&
					(item.sourceKey ?? '') === (retiredItem.sourceKey ?? '') &&
					normalizeName(item.name) === normalizeName(retiredItem.name) &&
					convertCompatibleQuantity(retiredItem.quantity, retiredItem.unit, item.unit) !== undefined
			);
			if (nextShopping.length >= MAX_SHOPPING_ITEMS) {
				if (compatibleIndex !== -1) mergeIntoCheckedRow(compatibleIndex, retiredItem);
				continue;
			}
			const freshId = nextFreeItemId(retiredItem, usedIds);
			nextShopping.push({ ...retiredItem, id: freshId });
			changed = true;
			continue;
		}

		if (nextShopping.length < MAX_SHOPPING_ITEMS) {
			usedIds.add(retiredItem.id);
			nextShopping.push(retiredItem);
			changed = true;
			continue;
		}

		const compatibleIndex = nextShopping.findIndex(
			(item) =>
				item.checked &&
				(item.sourceKey ?? '') === (retiredItem.sourceKey ?? '') &&
				normalizeName(item.name) === normalizeName(retiredItem.name) &&
				convertCompatibleQuantity(retiredItem.quantity, retiredItem.unit, item.unit) !== undefined
		);
		if (compatibleIndex !== -1) {
			mergeIntoCheckedRow(compatibleIndex, retiredItem);
		}
	}

	return changed ? nextShopping : shopping;
}

function reverseCompletedMealConsumption(
	pantry: Ingredient[],
	shopping: ShoppingItem[],
	meal: Pick<Meal, 'pantryDeductions' | 'retiredShopping'>
): { pantry: Ingredient[]; shopping: ShoppingItem[] } {
	return {
		pantry: creditPantryDeductions(pantry, meal.pantryDeductions),
		shopping: restoreRetiredShoppingRows(shopping, meal.retiredShopping)
	};
}

/**
 * Reopen a completed scheduled meal back onto the meal plan by clearing completion metadata,
 * crediting recorded pantry deductions back to pantry stock, restoring retired checked shopping
 * rows, and refreshing covering meal-plan and active recipe shopping scopes.
 */
export function reopenMeal(state: AppState, mealId: string, now: Date = new Date()): AppState {
	const target = state.meals.find((meal) => meal.id === mealId);
	if (!target || !canReopenMeal(target)) {
		return state;
	}
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const reversed = reverseCompletedMealConsumption(state.pantry, state.shopping, target);
	const pantryChanged = reversed.pantry !== state.pantry;
	const {
		completedAt: _completedAt,
		leftoverServings: _leftoverServings,
		pantryDeductions: _pantryDeductions,
		retiredShopping: _retiredShopping,
		...reopenedMeal
	} = promoteSampleMeal(target);
	const meals = state.meals.map((meal) => (meal.id === mealId ? reopenedMeal : meal));
	const activeRecipeIds = pantryChanged
		? activeRecipeScopeIds(reversed.shopping, state.recipes)
		: [];
	const baseReopened: AppState = {
		...state,
		meals,
		pantry: reversed.pantry,
		shopping: reversed.shopping
	};
	const withRecipesRefreshed =
		activeRecipeIds.length > 0
			? refreshActiveRecipeScopes(baseReopened, activeRecipeIds, safeNow)
			: baseReopened;
	const scopesToRefresh = new Set<string>([
		...affectedMealPlanScopes(withRecipesRefreshed.shopping, [target.date], {
			meals,
			now: safeNow
		}),
		...(pantryChanged
			? [
					...activeMealPlanScopes(withRecipesRefreshed.shopping, { meals, now: safeNow }),
					...pantryAffectedMealPlanScopes(withRecipesRefreshed.shopping, meals)
				]
			: [])
	]);
	return refreshMealPlanScopes(withRecipesRefreshed, scopesToRefresh, safeNow);
}

/**
 * Restore a previously completed scheduled meal when undoing `reopenMeal`, re-applying saved
 * pantry deductions and checked-purchase retirements only when affected meal, pantry, and
 * shopping state still supports the reversal cleanly.
 */
export function restoreReopenedMeal(state: AppState, meal: Meal, now: Date = new Date()): AppState {
	if (
		!meal.completedAt ||
		!meal.recipeId ||
		!state.recipes.some((recipe) => recipe.id === meal.recipeId)
	) {
		return state;
	}
	const current = state.meals.find((entry) => entry.id === meal.id);
	if (
		!current ||
		current.completedAt !== undefined ||
		current.recipeId !== meal.recipeId ||
		current.date !== meal.date ||
		current.slot !== meal.slot ||
		current.servings !== meal.servings ||
		current.note !== meal.note
	) {
		return state;
	}

	let pantry = state.pantry;
	if (meal.pantryDeductions?.length) {
		const nextPantry = state.pantry.map((lot) => ({ ...lot }));
		for (const deduction of meal.pantryDeductions) {
			if (!Number.isFinite(deduction.quantity) || !(deduction.quantity > 0)) continue;
			const lot = nextPantry.find((item) => item.id === deduction.pantryId);
			if (!lot || normalizeName(lot.name) !== normalizeName(deduction.name)) {
				return state;
			}
			const deductInLotUnit = convertCompatibleQuantity(
				deduction.quantity,
				deduction.unit,
				lot.unit
			);
			if (
				deductInLotUnit === undefined ||
				!Number.isFinite(deductInLotUnit) ||
				!Number.isFinite(lot.quantity) ||
				lot.quantity + 0.000001 < deductInLotUnit
			) {
				return state;
			}
			const baseline = Math.max(
				lot.restockQuantity !== undefined && Number.isFinite(lot.restockQuantity)
					? lot.restockQuantity
					: 0,
				roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, lot.quantity))
			);
			lot.quantity = roundPantryQuantity(Math.max(0, lot.quantity - deductInLotUnit));
			if (baseline > 0) lot.restockQuantity = baseline;
		}
		pantry = nextPantry;
	}

	let shopping = state.shopping;
	if (meal.retiredShopping?.length) {
		const nextShopping = state.shopping.map((item) => ({ ...item }));
		for (const retired of meal.retiredShopping) {
			if (!Number.isFinite(retired.quantity) || !(retired.quantity > 0)) continue;
			const rowIndex = nextShopping.findIndex(
				(item) =>
					item.id === retired.id &&
					item.checked &&
					(item.sourceKey ?? '') === (retired.sourceKey ?? '') &&
					normalizeName(item.name) === normalizeName(retired.name)
			);
			if (rowIndex === -1) return state;
			const row = nextShopping[rowIndex];
			const retireInRowUnit = convertCompatibleQuantity(retired.quantity, retired.unit, row.unit);
			if (
				retireInRowUnit === undefined ||
				!Number.isFinite(retireInRowUnit) ||
				!Number.isFinite(row.quantity) ||
				row.quantity + 0.00001 < retireInRowUnit
			) {
				return state;
			}
			const remainingQty = roundShoppingQuantity(Math.max(0, row.quantity - retireInRowUnit));
			if (remainingQty <= 0.00001) {
				nextShopping.splice(rowIndex, 1);
			} else {
				const nextReqQty =
					row.requirementQuantity !== undefined && retired.requirementQuantity !== undefined
						? Math.max(0, row.requirementQuantity - retired.requirementQuantity)
						: row.requirementQuantity;
				nextShopping[rowIndex] = toCanonicalShoppingItem({
					...row,
					quantity: remainingQty,
					...(nextReqQty !== undefined ? { requirementQuantity: nextReqQty } : {})
				});
			}
		}
		shopping = nextShopping;
	}

	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const {
		pantryDeductions: rawDeductions,
		retiredShopping: rawRetiredShopping,
		...mealCore
	} = meal;
	const restoredMeal: Meal = {
		...mealCore,
		...(rawDeductions?.length ? { pantryDeductions: rawDeductions.map((d) => ({ ...d })) } : {}),
		...(rawRetiredShopping?.length
			? {
					retiredShopping: rawRetiredShopping.map((item) =>
						toCanonicalShoppingItem({ ...item, checked: true })
					)
				}
			: {})
	};
	const meals = state.meals.map((entry) => (entry.id === meal.id ? restoredMeal : entry));
	const pantryChanged = pantry !== state.pantry;
	const activeRecipeIds = pantryChanged ? activeRecipeScopeIds(shopping, state.recipes) : [];
	const baseRestored: AppState = { ...state, meals, pantry, shopping };
	const withRecipesRefreshed =
		activeRecipeIds.length > 0
			? refreshActiveRecipeScopes(baseRestored, activeRecipeIds, safeNow)
			: baseRestored;
	const scopesToRefresh = new Set<string>([
		...affectedMealPlanScopes(state.shopping, [meal.date], { meals: state.meals, now: safeNow }),
		...affectedMealPlanScopes(withRecipesRefreshed.shopping, [meal.date], {
			meals,
			now: safeNow
		}),
		...(pantryChanged
			? [
					...activeMealPlanScopes(withRecipesRefreshed.shopping, { meals, now: safeNow }),
					...pantryAffectedMealPlanScopes(withRecipesRefreshed.shopping, meals)
				]
			: [])
	]);
	return refreshMealPlanScopes(withRecipesRefreshed, scopesToRefresh, safeNow);
}

/**
 * Mark a planned meal complete and refresh affected meal-plan shopping scopes. When
 * `options.deductPantry` is opted in (`true`), consumes non-expired pantry stock first
 * (soonest-expiry order) and retires any uncovered demand in place from covering `range:*`
 * or `week:*` checked rows using a single pooled meal-plan budget, refreshing active meal-plan
 * scopes for updated pantry stock. When `options.deductPantry` is `false` (e.g., takeout,
 * dining out, or leaving stock untouched), both pantry quantities and checked purchases stay
 * intact so unconsumed groceries continue to cover later planned meals when scopes refresh.
 */
export function completeMeal(
	state: AppState,
	mealId: string,
	options: { deductPantry: boolean; leftoverServings: number },
	now: Date = new Date()
): AppState {
	const target = state.meals.find((meal) => meal.id === mealId);
	if (!target || target.completedAt || !target.recipeId) return state;

	const recipe = recipeForMeal(state, target);
	const targetServings =
		typeof target.servings === 'number' && Number.isFinite(target.servings) ? target.servings : 1;
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const leftoverServings = clampLeftoverServings(options.leftoverServings, targetServings);

	const targetDate = target.date.trim();
	const scopesToRefresh = [
		...affectedMealPlanScopes(state.shopping, [targetDate], { meals: state.meals, now: safeNow }),
		...(options.deductPantry && recipe
			? activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow })
			: [])
	];

	let pantry = state.pantry;
	let shopping = state.shopping;
	let deductions: PantryDeduction[] = [];
	let retiredShopping: ShoppingItem[] = [];

	// Intentionally gate meal-plan checked-row retirement alongside pantry deduction:
	// checked rows represent unconsumed groceries on hand, and uncovered demand is only
	// defined after deducting pantry stock. When deductPantry is false, neither pantry
	// stock nor checked groceries were consumed by this meal.
	const activeRecipeIds =
		options.deductPantry && recipe ? activeRecipeScopeIds(state.shopping, state.recipes) : [];
	if (options.deductPantry && recipe) {
		const consumed = consumePantryDetailed(state.pantry, recipe, targetServings, safeNow);
		pantry = consumed.pantry;
		deductions = consumed.deductions;
		if (isExactCalendarKey(targetDate) && consumed.uncoveredByBucket.size > 0) {
			const mealPlanBudget = normalizeBucketBudget(consumed.uncoveredByBucket);
			const retiredResult = retireCheckedByScopeBudgetDetailed(shopping, (scopeKey) => {
				const scope = parseMealPlanScope(scopeKey);
				if (!scope || !scopeCoversDate(scope, targetDate)) return undefined;
				return mealPlanBudget;
			});
			shopping = retiredResult.shopping;
			retiredShopping = retiredResult.retired;
		}
	}

	const meals = state.meals.map((meal) => {
		if (meal.id !== mealId) return meal;
		const {
			sample: _sample,
			pantryDeductions: _pantryDeductions,
			retiredShopping: _retiredShopping,
			...userMeal
		} = meal;
		return {
			...userMeal,
			completedAt: safeNow.toISOString(),
			leftoverServings,
			...(options.deductPantry && deductions.length ? { pantryDeductions: deductions } : {}),
			...(options.deductPantry && retiredShopping.length ? { retiredShopping } : {})
		};
	});

	const baseCompleted: AppState = { ...state, meals, pantry, shopping };
	const withRecipesRefreshed =
		activeRecipeIds.length > 0
			? refreshActiveRecipeScopes(baseCompleted, activeRecipeIds, safeNow)
			: baseCompleted;
	const pantryScopes =
		options.deductPantry && recipe ? pantryAffectedMealPlanScopes(shopping, meals) : [];
	return refreshMealPlanScopes(
		withRecipesRefreshed,
		new Set([...scopesToRefresh, ...pantryScopes]),
		safeNow
	);
}

export function schedulePlannedMeal(
	state: AppState,
	input: {
		id?: string;
		recipeId?: string | null;
		date: string;
		slot: string;
		servings?: number;
		note?: string;
	},
	now: Date = new Date()
):
	| { status: 'scheduled'; state: AppState; meal: Meal }
	| { status: 'missing-recipe'; state: AppState }
	| { status: 'invalid-note'; state: AppState }
	| { status: 'invalid-date'; state: AppState }
	| { status: 'invalid-slot'; state: AppState }
	| { status: 'invalid-servings'; state: AppState }
	| { status: 'at-capacity'; state: AppState } {
	const rawRecipeId = typeof input.recipeId === 'string' ? input.recipeId.trim() : '';
	const hasRequestedRecipe = Boolean(rawRecipeId);
	const recipe = hasRequestedRecipe
		? state.recipes.find((item) => item.id === rawRecipeId)
		: undefined;
	if (hasRequestedRecipe && !recipe) return { status: 'missing-recipe', state };
	const rawNote = typeof input.note === 'string' ? input.note.trim() : '';
	if (!recipe) {
		if (!rawNote || rawNote.length > 200) {
			return { status: 'invalid-note', state };
		}
	} else if (input.note !== undefined && rawNote.length > 200) {
		return { status: 'invalid-note', state };
	}
	const date = typeof input.date === 'string' ? input.date : '';
	const weekStart = weekStartForDate(date);
	if (!weekStart) {
		return { status: 'invalid-date', state };
	}
	if (!['Breakfast', 'Lunch', 'Dinner'].includes(input.slot)) {
		return { status: 'invalid-slot', state };
	}
	if (recipe) {
		if (!isValidServings(input.servings)) {
			return { status: 'invalid-servings', state };
		}
	} else if (input.servings !== undefined && !isValidServings(input.servings)) {
		return { status: 'invalid-servings', state };
	}
	const targetId = input.id ?? globalThis.crypto.randomUUID();
	if (!state.meals.some((item) => item.id === targetId) && state.meals.length >= MAX_MEALS) {
		return { status: 'at-capacity', state };
	}
	const meal: Meal = {
		id: targetId,
		date,
		slot: input.slot,
		...(recipe ? { recipeId: recipe.id } : {}),
		...(input.servings !== undefined
			? { servings: Math.round(input.servings) }
			: recipe
				? { servings: Math.round(input.servings!) }
				: {}),
		...(rawNote ? { note: rawNote } : {})
	};
	return { status: 'scheduled', state: upsertMeal(state, meal, now), meal };
}

export function savePlannedMealChanges(
	state: AppState,
	input: {
		mealId: string;
		recipeId?: string | null;
		date: string;
		slot: string;
		servings?: number;
		note?: string | null;
	},
	now: Date = new Date()
):
	| { status: 'updated'; state: AppState }
	| { status: 'missing'; state: AppState }
	| { status: 'completed'; state: AppState }
	| { status: 'missing-recipe'; state: AppState }
	| { status: 'invalid-note'; state: AppState }
	| { status: 'invalid-date'; state: AppState }
	| { status: 'invalid-slot'; state: AppState }
	| { status: 'invalid-servings'; state: AppState } {
	const meal = state.meals.find((item) => item.id === input.mealId);
	if (!meal) return { status: 'missing', state };
	if (meal.completedAt) return { status: 'completed', state };
	const nextRecipeId =
		input.recipeId === null
			? undefined
			: input.recipeId !== undefined
				? input.recipeId.trim() || meal.recipeId
				: meal.recipeId;
	if (nextRecipeId !== undefined && !state.recipes.some((recipe) => recipe.id === nextRecipeId)) {
		return { status: 'missing-recipe', state };
	}
	const nextNote =
		input.note === null
			? undefined
			: input.note !== undefined
				? input.note.trim() || undefined
				: meal.note;
	if (input.note !== undefined && input.note !== null && input.note.trim().length > 200) {
		return { status: 'invalid-note', state };
	}
	if (!nextRecipeId && !nextNote) {
		return {
			status: nextRecipeId === undefined && meal.recipeId ? 'missing-recipe' : 'invalid-note',
			state
		};
	}
	const date = typeof input.date === 'string' ? input.date : '';
	const nextWeek = weekStartForDate(date);
	if (!nextWeek) {
		return { status: 'invalid-date', state };
	}
	if (!['Breakfast', 'Lunch', 'Dinner'].includes(input.slot)) {
		return { status: 'invalid-slot', state };
	}
	const nextServings =
		nextRecipeId !== undefined ? (input.servings ?? meal.servings) : input.servings;
	if (nextRecipeId !== undefined) {
		if (!isValidServings(nextServings)) {
			return { status: 'invalid-servings', state };
		}
	} else if (nextServings !== undefined && !isValidServings(nextServings)) {
		return { status: 'invalid-servings', state };
	}
	const updatedMeal: Meal = {
		id: meal.id,
		date,
		slot: input.slot,
		...(nextRecipeId !== undefined ? { recipeId: nextRecipeId } : {}),
		...(nextServings !== undefined ? { servings: Math.round(nextServings) } : {}),
		...(nextNote !== undefined ? { note: nextNote } : {}),
		...(meal.sample !== undefined ? { sample: meal.sample } : {})
	};
	const nextState = upsertMeal(state, updatedMeal, now);
	return { status: 'updated', state: nextState };
}

/**
 * Batch-update uncompleted recipe-backed planned meals in a Monday-through-Sunday week to an
 * integer serving count from 1 to 24, skipping cooked meals and note-only entries while
 * reconciling affected meal-plan shopping scopes.
 */
export function scaleWeekPlannedMeals(
	state: AppState,
	input: {
		weekStart: string;
		weekEnd?: string;
		servings: number;
	},
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
):
	| {
			status: 'updated';
			state: AppState;
			updatedCount: number;
			totalEligible: number;
			mutatedDates: string[];
	  }
	| {
			status: 'unchanged';
			state: AppState;
			updatedCount: 0;
			totalEligible: number;
			mutatedDates: [];
	  }
	| { status: 'no-meals'; state: AppState; updatedCount: 0; totalEligible: 0; mutatedDates: [] }
	| { status: 'invalid-week'; state: AppState; updatedCount: 0; totalEligible: 0; mutatedDates: [] }
	| {
			status: 'invalid-servings';
			state: AppState;
			updatedCount: 0;
			totalEligible: 0;
			mutatedDates: [];
	  } {
	if (
		typeof input.servings !== 'number' ||
		!Number.isInteger(input.servings) ||
		input.servings < 1 ||
		input.servings > 24
	) {
		return {
			status: 'invalid-servings',
			state,
			updatedCount: 0,
			totalEligible: 0,
			mutatedDates: []
		};
	}
	const startDate = typeof input.weekStart === 'string' ? input.weekStart.trim() : '';
	if (!isExactCalendarKey(startDate) || weekStartForDate(startDate) !== startDate) {
		return {
			status: 'invalid-week',
			state,
			updatedCount: 0,
			totalEligible: 0,
			mutatedDates: []
		};
	}
	const expectedEnd = addDaysToCalendarKey(startDate, 6);
	const endDate =
		input.weekEnd !== undefined
			? typeof input.weekEnd === 'string'
				? input.weekEnd.trim()
				: ''
			: expectedEnd;
	if (!expectedEnd || endDate !== expectedEnd) {
		return {
			status: 'invalid-week',
			state,
			updatedCount: 0,
			totalEligible: 0,
			mutatedDates: []
		};
	}

	const targetServings = input.servings;
	let totalEligible = 0;
	let updatedCount = 0;
	const mutatedDateSet = new Set<string>();

	const nextMeals = state.meals.map((meal) => {
		if (meal.completedAt) return meal;
		const normalizedRecipeId = typeof meal.recipeId === 'string' ? meal.recipeId.trim() : undefined;
		if (!normalizedRecipeId) return meal;
		const date = typeof meal.date === 'string' ? meal.date.trim() : '';
		if (!isExactCalendarKey(date) || date < startDate || date > endDate) return meal;
		totalEligible += 1;
		if (meal.servings === targetServings) return meal;
		updatedCount += 1;
		mutatedDateSet.add(date);
		const promoted = promoteSampleMeal(meal);
		return {
			...promoted,
			servings: targetServings
		};
	});

	if (totalEligible === 0) {
		return {
			status: 'no-meals',
			state,
			updatedCount: 0,
			totalEligible: 0,
			mutatedDates: []
		};
	}
	if (updatedCount === 0) {
		return {
			status: 'unchanged',
			state,
			updatedCount: 0,
			totalEligible,
			mutatedDates: []
		};
	}

	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const mutatedDates = [...mutatedDateSet];
	const scopesToRefresh = affectedMealPlanScopes(state.shopping, mutatedDates, {
		meals: [...state.meals, ...nextMeals],
		now: safeNow
	});
	const nextState = refreshMealPlanScopes(
		{ ...state, meals: nextMeals },
		scopesToRefresh,
		safeNow,
		options
	);
	return {
		status: 'updated',
		state: nextState,
		updatedCount,
		totalEligible,
		mutatedDates
	};
}

type ClearPlannedMealsRangeResult =
	| {
			status: 'cleared';
			state: AppState;
			removedCount: number;
			removedMealCount: number;
			removedNoteCount: number;
			mutatedDates: string[];
	  }
	| {
			status: 'no-meals';
			state: AppState;
			removedCount: 0;
			removedMealCount: 0;
			removedNoteCount: 0;
			mutatedDates: [];
	  };

function clearPlannedMealsInRange(
	state: AppState,
	startDate: string,
	endDate: string,
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
): ClearPlannedMealsRangeResult {
	let removedMealCount = 0;
	let removedNoteCount = 0;
	const mutatedDateSet = new Set<string>();
	const nextMeals: Meal[] = [];

	for (const meal of state.meals) {
		const date = typeof meal.date === 'string' ? meal.date.trim() : '';
		const slot = typeof meal.slot === 'string' ? meal.slot.trim() : '';
		const hasRecipe = Boolean(typeof meal.recipeId === 'string' && meal.recipeId.trim());
		const hasNote = Boolean(typeof meal.note === 'string' && meal.note.trim());
		const isClearable =
			!meal.completedAt &&
			Boolean(slot) &&
			slot.toLowerCase() !== 'unscheduled' &&
			(hasRecipe || hasNote) &&
			isExactCalendarKey(date) &&
			date >= startDate &&
			date <= endDate;
		if (!isClearable) {
			nextMeals.push(meal);
			continue;
		}
		if (hasRecipe) removedMealCount += 1;
		else removedNoteCount += 1;
		mutatedDateSet.add(date);
	}

	const removedCount = removedMealCount + removedNoteCount;
	if (removedCount === 0) {
		return {
			status: 'no-meals',
			state,
			removedCount: 0,
			removedMealCount: 0,
			removedNoteCount: 0,
			mutatedDates: []
		};
	}

	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const mutatedDates = [...mutatedDateSet];
	const scopesToRefresh = affectedMealPlanScopes(state.shopping, mutatedDates, {
		meals: state.meals,
		now: safeNow
	});
	const nextState = refreshMealPlanScopes(
		{ ...state, meals: nextMeals },
		scopesToRefresh,
		safeNow,
		options
	);
	return {
		status: 'cleared',
		state: nextState,
		removedCount,
		removedMealCount,
		removedNoteCount,
		mutatedDates
	};
}

/**
 * Remove all uncompleted scheduled meals and planned notes within a Monday–Sunday week
 * while preserving cooked meals and `'Unscheduled'` logs, then reconcile covering
 * meal-plan shopping scopes.
 */
export function clearWeekPlannedMeals(
	state: AppState,
	input: {
		weekStart: string;
		weekEnd?: string;
	},
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
):
	| ClearPlannedMealsRangeResult
	| {
			status: 'invalid-week';
			state: AppState;
			removedCount: 0;
			removedMealCount: 0;
			removedNoteCount: 0;
			mutatedDates: [];
	  } {
	const startDate = typeof input.weekStart === 'string' ? input.weekStart.trim() : '';
	if (!isExactCalendarKey(startDate) || weekStartForDate(startDate) !== startDate) {
		return {
			status: 'invalid-week',
			state,
			removedCount: 0,
			removedMealCount: 0,
			removedNoteCount: 0,
			mutatedDates: []
		};
	}
	const expectedEnd = addDaysToCalendarKey(startDate, 6);
	const endDate =
		input.weekEnd !== undefined
			? typeof input.weekEnd === 'string'
				? input.weekEnd.trim()
				: ''
			: expectedEnd;
	if (!expectedEnd || endDate !== expectedEnd) {
		return {
			status: 'invalid-week',
			state,
			removedCount: 0,
			removedMealCount: 0,
			removedNoteCount: 0,
			mutatedDates: []
		};
	}
	return clearPlannedMealsInRange(state, startDate, endDate, now, options);
}

/**
 * Remove all uncompleted scheduled meals and planned notes on a single calendar date
 * while preserving cooked meals and `'Unscheduled'` logs, then reconcile covering
 * meal-plan shopping scopes.
 */
export function clearDayPlannedMeals(
	state: AppState,
	input: {
		date: string;
	},
	now: Date = new Date(),
	options?: RefreshMealPlanOptions
):
	| ClearPlannedMealsRangeResult
	| {
			status: 'invalid-date';
			state: AppState;
			removedCount: 0;
			removedMealCount: 0;
			removedNoteCount: 0;
			mutatedDates: [];
	  } {
	const targetDate = typeof input.date === 'string' ? input.date.trim() : '';
	if (!isExactCalendarKey(targetDate)) {
		return {
			status: 'invalid-date',
			state,
			removedCount: 0,
			removedMealCount: 0,
			removedNoteCount: 0,
			mutatedDates: []
		};
	}
	return clearPlannedMealsInRange(state, targetDate, targetDate, now, options);
}

export function cookPlannedMeal(
	state: AppState,
	input: {
		mealId: string;
		deductPantry: boolean;
		leftoverServings: number;
	},
	now: Date = new Date()
):
	| { status: 'cooked'; state: AppState; meal: Meal; recipe: Recipe | undefined }
	| { status: 'missing'; state: AppState }
	| { status: 'completed'; state: AppState }
	| { status: 'invalid-leftovers'; state: AppState; meal: Meal } {
	const meal = state.meals.find((item) => item.id === input.mealId);
	if (!meal || !meal.recipeId) return { status: 'missing', state };
	if (meal.completedAt) return { status: 'completed', state };
	const maxServings =
		typeof meal.servings === 'number' && Number.isFinite(meal.servings) ? meal.servings : 0;
	if (
		!Number.isInteger(input.leftoverServings) ||
		input.leftoverServings < 0 ||
		input.leftoverServings > maxServings
	) {
		return { status: 'invalid-leftovers', state, meal };
	}
	const completed = completeMeal(
		state,
		meal.id,
		{
			deductPantry: input.deductPantry,
			leftoverServings: Math.round(input.leftoverServings)
		},
		now
	);
	const recipe = completed.recipes.find((item) => item.id === meal.recipeId);
	return { status: 'cooked', state: completed, meal, recipe };
}

/** Record an unscheduled cooked recipe and optionally deduct its ingredient quantities from pantry. */
export function completeRecipe(
	state: AppState,
	recipeId: string,
	options: {
		servings?: number;
		deductPantry?: boolean;
		leftoverServings?: number;
		createId?: () => string;
	} = {},
	now: Date = new Date()
): AppState {
	const recipe = state.recipes.find((item) => item.id === recipeId);
	if (!recipe) return state;
	if (
		options.servings !== undefined &&
		(!Number.isFinite(options.servings) || options.servings < 1)
	) {
		return state;
	}
	if (state.meals.length >= MAX_MEALS) {
		throw new Error('This proposal exceeds the kitchen storage limit. Please make room first.');
	}

	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const rawServings = options.servings ?? recipe.servings;
	const servings =
		Number.isFinite(rawServings) && rawServings >= 1
			? roundQuantity(Math.min(10_000, rawServings))
			: 1;
	const leftoverServings = Number.isFinite(options.leftoverServings)
		? roundQuantity(Math.min(servings, Math.max(0, options.leftoverServings!)))
		: 0;
	const deductPantry = options.deductPantry ?? false;
	const createId = options.createId ?? (() => globalThis.crypto.randomUUID());

	const usedIds = new Set(state.meals.map((meal) => meal.id));
	const baseId = (createId().trim() || globalThis.crypto.randomUUID()).slice(0, 90);
	let id = baseId;
	let suffix = 2;
	while (usedIds.has(id)) id = `${baseId}-${suffix++}`;

	const completedMeal: Meal = {
		id,
		date: localCalendarKey(safeNow),
		slot: 'Unscheduled',
		recipeId: recipe.id,
		servings,
		completedAt: safeNow.toISOString(),
		leftoverServings
	};
	const meals = [...state.meals, completedMeal];
	if (!deductPantry) {
		return { ...state, meals };
	}

	const scopes = activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow });
	if (scopes.length === 0) scopes.push(...pantryAffectedMealPlanScopes(state.shopping, meals));
	const activeRecipeIds = activeRecipeScopeIds(state.shopping, state.recipes);
	const recipeScopeKey = `recipe:${recipe.id}`;
	const consumed = consumePantryDetailed(state.pantry, recipe, servings, safeNow);
	const pantry = consumed.pantry;
	let shopping = state.shopping;
	if (consumed.uncoveredByBucket.size > 0) {
		const recipeBudget = normalizeBucketBudget(consumed.uncoveredByBucket);
		shopping = retireCheckedByScopeBudget(shopping, (scopeKey) =>
			scopeKey === recipeScopeKey ? recipeBudget : undefined
		);
	}
	const baseCompleted: AppState = { ...state, meals, pantry, shopping };
	const withRecipesRefreshed =
		activeRecipeIds.length > 0
			? refreshActiveRecipeScopes(baseCompleted, activeRecipeIds, safeNow)
			: baseCompleted;
	return refreshMealPlanScopes(withRecipesRefreshed, scopes, safeNow);
}

const seedPantryById = new Map(seedPantry.map((item) => [item.id, item]));
const seedSavedRecipesById = new Map(
	seedRecipes.filter((recipe) => recipe.saved).map((recipe) => [recipe.id, recipe])
);

/** Check whether the kitchen currently contains any untouched sample staples, meals, bookmarks, or restocks. */
export function hasSampleData(
	state: Pick<AppState, 'pantry' | 'meals' | 'recipes'> & {
		shopping?: readonly Pick<ShoppingItem, 'sample' | 'restockSample'>[];
	},
	hasSampleMeal?: boolean
): boolean {
	return (
		state.pantry.some((item) => Boolean(item.sample)) ||
		(hasSampleMeal ?? state.meals.some((meal) => Boolean(meal.sample))) ||
		state.recipes.some((recipe) => Boolean(recipe.saved && recipe.sampleSaved)) ||
		Boolean(state.shopping?.some((item) => Boolean(item.sample || item.restockSample)))
	);
}

/** Promote an edited sample pantry ingredient to user-owned stock. */
export function promoteSampleIngredient(item: Ingredient): Ingredient {
	const { sample: _sample, ...promoted } = item;
	return promoted;
}

/** Promote an edited sample meal entry to user-owned status. */
export function promoteSampleMeal(meal: Meal): Meal {
	const { sample: _sample, ...promoted } = meal;
	return promoted;
}

/** Promote an edited or toggled recipe bookmark out of sample status. */
export function promoteSampleBookmark(recipe: Recipe): Recipe {
	const { sampleSaved: _sampleSaved, ...promoted } = recipe;
	return promoted;
}

function stableDataSnapshot(value: unknown): string | undefined {
	return JSON.stringify(value, (_key, entry) => {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
		return Object.fromEntries(
			Object.entries(entry)
				.filter(([, item]) => item !== undefined)
				.sort(([a], [b]) => a.localeCompare(b))
		);
	});
}

/**
 * Backfill only exact legacy pantry and bookmark seed records. Older guest snapshots have no
 * provenance for planned meals, so their IDs and dates cannot safely distinguish a starter from
 * a user-rescheduled meal.
 */
export function backfillSampleData(state: AppState): AppState {
	if (
		!state ||
		typeof state !== 'object' ||
		!Array.isArray(state.pantry) ||
		!Array.isArray(state.meals) ||
		!Array.isArray(state.recipes)
	) {
		return state;
	}
	const alreadyTagged =
		state.pantry.some((item) => item?.sample !== undefined) ||
		state.meals.some((meal) => meal?.sample !== undefined) ||
		state.recipes.some((recipe) => recipe?.sampleSaved !== undefined);
	if (alreadyTagged) return state;

	const pantry = state.pantry.map((item) => {
		const seed = seedPantryById.get(item.id);
		if (seed && stableDataSnapshot(item) === stableDataSnapshot(seed)) {
			return { ...item, sample: true };
		}
		return { ...item };
	});

	const meals = state.meals.map((meal) => ({ ...meal }));

	const recipes = state.recipes.map((recipe) => {
		const seed = seedSavedRecipesById.get(recipe.id);
		if (seed && stableDataSnapshot(recipe) === stableDataSnapshot(seed)) {
			return { ...recipe, sampleSaved: true };
		}
		return { ...recipe };
	});

	return { ...state, pantry, meals, recipes };
}

/**
 * Remove untouched sample staples, meals, and bookmarks while keeping all user-added or
 * promoted kitchen data and refreshing generated meal-plan shopping lists.
 */
export function clearSampleData(state: AppState, now: Date = new Date()): AppState {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const pantry = state.pantry.filter((item) => !item.sample).map((item) => ({ ...item }));
	const meals = state.meals.filter((meal) => !meal.sample).map((meal) => ({ ...meal }));
	const recipes = state.recipes.map((recipe) => {
		const { sampleSaved, ...rest } = recipe;
		return sampleSaved ? { ...rest, saved: false } : { ...rest };
	});
	const scopes = activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow });
	if (scopes.length === 0) scopes.push(...pantryAffectedMealPlanScopes(state.shopping, meals));
	const activeRecipeIds = activeRecipeScopeIds(state.shopping, recipes);
	const dismissedShopping = state.dismissedShopping;
	const strippedRecipeIds = new Set<string>();
	let shopping = state.shopping
		.filter((item) => !item.sample)
		.map((item) => {
			if (!item.restockSample) return { ...item };
			const recipeId = item.sourceKey?.match(/^recipe:(.+)$/)?.[1];
			if (recipeId) strippedRecipeIds.add(recipeId);
			const {
				restockQuantity: _restockQuantity,
				restockUnit: _restockUnit,
				restockSample: _restockSample,
				...clean
			} = item;
			if (
				!clean.checked &&
				!clean.customized &&
				clean.requirementQuantity !== undefined &&
				Number.isFinite(clean.requirementQuantity)
			) {
				const restoredQty = Math.min(
					MAX_SHOPPING_QUANTITY,
					roundShoppingQuantity(clean.requirementQuantity / unitInfo(clean.unit).factor)
				);
				if (restoredQty >= MIN_SHOPPING_QUANTITY) {
					clean.quantity = restoredQty;
				}
			}
			return clean;
		});
	for (const recipeId of new Set([...strippedRecipeIds, ...activeRecipeIds])) {
		const scopeKey = `recipe:${recipeId}`;
		const target = recipes.find((recipe) => recipe.id === recipeId);
		const additions = target ? buildShoppingList([target], pantry, undefined, safeNow) : [];
		shopping = reconcileShoppingList(
			shopping,
			additions,
			scopeKey,
			dismissedKeysForScope(dismissedShopping, scopeKey)
		);
	}
	const { dismissedShopping: _prevDismissed, ...restState } = state;
	return refreshMealPlanScopes(
		{
			...restState,
			pantry,
			recipes,
			meals,
			shopping,
			...(dismissedShopping ? { dismissedShopping } : {}),
			preferences: structuredClone(state.preferences)
		},
		scopes,
		safeNow
	);
}

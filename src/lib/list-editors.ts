import {
	formatRecipeQuantity,
	inferIngredientCategory,
	normalizeName,
	roundShoppingQuantity,
	unitInfo
} from './domain.ts';
import { escapeSelectorValue } from './focus.ts';
import {
	CANONICAL_PANTRY_CATEGORIES,
	CANONICAL_PANTRY_LOCATIONS,
	countRemainingShoppingItems,
	defaultRestockQuantity,
	expiryStatus,
	filterShoppingItems,
	formatMealPlanScopeDateLabel,
	MIN_SHOPPING_QUANTITY,
	normalizePantryDraft,
	normalizeShoppingItem,
	normalizeShoppingStore,
	parseMealPlanScope,
	promoteSampleIngredient,
	resolvePantryRestockBaseline,
	resolveShoppingFilter,
	resolveShoppingRecipeScope,
	roundPantryQuantity,
	snapshotShoppingItem,
	sortShoppingItems,
	UNASSIGNED_PANTRY_LOCATION_KEY,
	type ExpiryStatus,
	type PantryCategoryOption,
	type PantryDraft,
	type PantryLocationOption,
	type PantrySort,
	type PantryStockFilter,
	type PantryStockSummary,
	type ShoppingFilter,
	type ShoppingItemDraft,
	type ShoppingItemSnapshot,
	type ShoppingSort
} from './kitchen-workflows.ts';
import { MAX_SHOPPING_QUANTITY } from './recipe-draft.ts';
import { activeOptionId, stepPickerActive } from './search-picker.ts';
import type { AppState, Ingredient, Recipe, ShoppingItem } from './types.ts';
import { parseQuickShoppingItems } from './voice-config.ts';

export {
	activeOptionId,
	countRemainingShoppingItems,
	filterShoppingItems,
	MIN_SHOPPING_QUANTITY,
	MAX_SHOPPING_QUANTITY,
	resolveShoppingFilter,
	sortShoppingItems,
	stepPickerActive,
	type ShoppingFilter,
	type ShoppingSort
};

export const DEFAULT_PANTRY_CATEGORY_SUGGESTIONS = CANONICAL_PANTRY_CATEGORIES;
export const DEFAULT_PANTRY_LOCATION_SUGGESTIONS = CANONICAL_PANTRY_LOCATIONS;

export const PANTRY_SORT_OPTIONS: ReadonlyArray<{ id: PantrySort; label: string }> = [
	{ id: 'category', label: 'Category sections' },
	{ id: 'location', label: 'Location sections' },
	{ id: 'expires', label: 'Best before' },
	{ id: 'name', label: 'Name A to Z' },
	{ id: 'added', label: 'Date added' }
];

export const SHOPPING_SORT_OPTIONS: ReadonlyArray<{ id: ShoppingSort; label: string }> = [
	{ id: 'unpurchased-first', label: 'Unpurchased first' },
	{ id: 'name', label: 'Name A to Z' },
	{ id: 'order', label: 'List order' }
];

export type PantryStockOption = {
	id: PantryStockFilter;
	label: string;
	count: number;
};

export function buildPantryStockOptions(summary: PantryStockSummary): PantryStockOption[] {
	return [
		{ id: 'all', label: 'All stock', count: summary.total },
		{ id: 'in-stock', label: 'In stock', count: summary.inStock },
		{ id: 'low-stock', label: 'Low stock', count: summary.lowStock },
		{ id: 'out-of-stock', label: 'Out of stock', count: summary.depleted }
	];
}

export type ShoppingDraftWithId = ShoppingItemDraft & { id: string };

export type ShoppingNoteDraft = {
	id: string;
	note: string;
};

export type PantryExpiryOption = {
	id: 'all' | 'soon' | 'expired';
	label: string;
	count: number;
};

export function createPantryDraft(item: Ingredient): PantryDraft {
	return {
		id: item.id,
		name: item.name,
		fallbackQuantity: item.quantity,
		quantity: item.quantity,
		minQuantity: item.minQuantity ?? null,
		unit: item.unit,
		category: item.category.trim() || 'Pantry',
		location: item.location?.trim() ?? '',
		expires: item.expires ?? ''
	};
}

/**
 * Commit an inline pantry draft into the pantry array, promoting sample ingredients
 * whenever any editable field (including name) changed and falling back to each row's
 * existing name and quantity when cleared.
 */
export function applyPantryDraft(pantry: readonly Ingredient[], draft: PantryDraft): Ingredient[] {
	return pantry.map((item) => {
		if (item.id !== draft.id) return item;
		const normalized = normalizePantryDraft(draft, {
			name: item.name,
			quantity: item.quantity
		});
		const resolvedName = normalized.name ?? item.name;
		const currentCategory = item.category.trim() || 'Pantry';
		const currentLocation = item.location?.trim().slice(0, 100).trim() || undefined;
		const resolvedLocation = draft.location !== undefined ? normalized.location : currentLocation;
		const currentExpires = item.expires?.trim().slice(0, 50) || undefined;
		const changed =
			item.name !== resolvedName ||
			item.quantity !== normalized.quantity ||
			item.minQuantity !== normalized.minQuantity ||
			item.unit !== normalized.unit ||
			currentCategory !== normalized.category ||
			currentLocation !== resolvedLocation ||
			currentExpires !== normalized.expires;
		if (!changed) return item;
		const restockQuantity = resolvePantryRestockBaseline(
			{ ...normalized, name: resolvedName },
			item
		);
		const updated: Ingredient = {
			...promoteSampleIngredient(item),
			id: item.id,
			name: resolvedName,
			quantity: normalized.quantity,
			unit: normalized.unit,
			category: normalized.category
		};
		if (resolvedLocation) updated.location = resolvedLocation;
		else delete updated.location;
		if (normalized.expires) updated.expires = normalized.expires;
		else delete updated.expires;
		if (normalized.minQuantity !== undefined) updated.minQuantity = normalized.minQuantity;
		else delete updated.minQuantity;
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		return updated;
	});
}

/**
 * Adjust a pantry item's quantity by `delta`, clamping to `[0, MAX_SHOPPING_QUANTITY]`,
 * promoting sample ingredients on change, preserving a monotonic high-water `restockQuantity`
 * baseline across decrements and partial refills, and clearing past `expires` dates when
 * refilling from `<= 0` to a positive quantity.
 */
export function adjustPantryItemQuantity(
	pantry: readonly Ingredient[],
	itemId: string,
	delta: number,
	now: Date = new Date()
): Ingredient[] {
	if (!Number.isFinite(delta) || delta === 0) return [...pantry];
	return pantry.map((item) => {
		if (item.id !== itemId) return item;
		const currentQuantity = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 0;
		const nextQuantity = roundPantryQuantity(
			Math.min(MAX_SHOPPING_QUANTITY, Math.max(0, currentQuantity + delta))
		);
		if (nextQuantity === item.quantity) return item;
		const existingRestock =
			item.restockQuantity !== undefined &&
			Number.isFinite(item.restockQuantity) &&
			item.restockQuantity > 0
				? item.restockQuantity
				: 0;
		const rawBaseline =
			delta < 0
				? Math.max(existingRestock, currentQuantity)
				: Math.max(existingRestock, nextQuantity);
		const clampedBaseline = roundPantryQuantity(Math.min(MAX_SHOPPING_QUANTITY, rawBaseline));
		const restockQuantity = clampedBaseline > 0 ? clampedBaseline : undefined;
		const updated: Ingredient = {
			...promoteSampleIngredient(item),
			quantity: nextQuantity
		};
		if (currentQuantity <= 0 && nextQuantity > 0 && expiryStatus(item.expires, now) === 'expired') {
			delete updated.expires;
		}
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		return updated;
	});
}

/**
 * Toggle a pantry item between in-stock and out-of-stock (`0`), preserving `restockQuantity`
 * when depleting, restoring it (or falling back to `defaultRestockQuantity`) when refilling,
 * and clearing past `expires` dates when refilling from `<= 0` to a positive quantity.
 */
export function togglePantryItemStock(
	pantry: readonly Ingredient[],
	itemId: string,
	now: Date = new Date()
): Ingredient[] {
	return pantry.map((item) => {
		if (item.id !== itemId) return item;
		const depleted = Number.isFinite(item.quantity) && item.quantity <= 0;
		const nextQuantity = depleted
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
		if (depleted && nextQuantity > 0 && expiryStatus(item.expires, now) === 'expired') {
			delete updated.expires;
		}
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		return updated;
	});
}

/**
 * Build an undoable toast message for an inline pantry quantity/stock update when it clears
 * a past expiry date, retires checked shopping rows, or removes the row from the active filter.
 */
export function buildPantryQuickUpdateMessage(
	previousItem: Ingredient,
	savedItem: Ingredient,
	clearedExpiredDate: boolean,
	retiredCheckedShopping: boolean,
	removedFromFilter: boolean
): string {
	if (!clearedExpiredDate && !retiredCheckedShopping && !removedFromFilter) return '';
	const wasDepleted = !Number.isFinite(previousItem.quantity) || previousItem.quantity <= 0;
	const isNowDepleted = !Number.isFinite(savedItem.quantity) || savedItem.quantity <= 0;
	const { name } = savedItem;
	if (wasDepleted && !isNowDepleted) {
		if (clearedExpiredDate && retiredCheckedShopping) {
			return `Refilled ${name}, cleared expired date, and updated your shopping list.`;
		}
		return `Refilled ${name}${
			clearedExpiredDate
				? ' and cleared its expired date'
				: retiredCheckedShopping
					? ' and updated your shopping list'
					: ''
		}.`;
	}
	if (!wasDepleted && isNowDepleted) return `Marked ${name} out of stock.`;
	return `Updated ${name}${retiredCheckedShopping ? ' and your shopping list' : ''}.`;
}

/**
 * Auto-save any active pantry draft for a different row before opening `nextItem` for editing.
 */
export function switchPantryDraft(
	pantry: Ingredient[],
	currentDraft: PantryDraft | null,
	nextItem: Ingredient
): { pantry: Ingredient[]; draft: PantryDraft } {
	const nextPantry =
		currentDraft && currentDraft.id !== nextItem.id
			? applyPantryDraft(pantry, currentDraft)
			: pantry;
	const target = nextPantry.find((entry) => entry.id === nextItem.id) ?? nextItem;
	return {
		pantry: nextPantry,
		draft: createPantryDraft(target)
	};
}

export function buildPantryCategorySuggestions(
	categories: readonly PantryCategoryOption[]
): string[] {
	return [...DEFAULT_PANTRY_CATEGORY_SUGGESTIONS, ...categories.map((entry) => entry.label)].filter(
		(label, index, all) =>
			all.findIndex((candidate) => candidate.toLowerCase() === label.toLowerCase()) === index
	);
}

export function buildPantryLocationSuggestions(
	locations: readonly PantryLocationOption[]
): string[] {
	return [
		...DEFAULT_PANTRY_LOCATION_SUGGESTIONS,
		...locations
			.filter((entry) => entry.key !== UNASSIGNED_PANTRY_LOCATION_KEY)
			.map((entry) => entry.label)
	].filter(
		(label, index, all) =>
			all.findIndex((candidate) => candidate.toLowerCase() === label.toLowerCase()) === index
	);
}

export function buildPantryExpiryOptions(
	pantry: readonly Ingredient[],
	now: Date = new Date()
): PantryExpiryOption[] {
	return [
		{ id: 'all', label: 'All ingredients', count: pantry.length },
		{
			id: 'soon',
			label: 'Expiring soon',
			count: pantry.filter(
				(item) => item.quantity > 0 && expiryStatus(item.expires, now) === 'soon'
			).length
		},
		{
			id: 'expired',
			label: 'Expired',
			count: pantry.filter(
				(item) => item.quantity > 0 && expiryStatus(item.expires, now) === 'expired'
			).length
		}
	];
}

export function expiryBadgeLabel(status: ExpiryStatus): string {
	if (status === 'expired') return 'Expired';
	if (status === 'soon') return 'Use soon';
	if (status === 'fresh') return 'In date';
	return 'No date';
}

export function ingredientEmoji(name: string): string {
	if (/tomato/i.test(name)) return '🍅';
	if (/lemon/i.test(name)) return '🍋';
	if (/spinach|basil|kale/i.test(name)) return '🌿';
	if (/egg/i.test(name)) return '🥚';
	return '✳';
}

export function countPurchasedItems(shopping: readonly ShoppingItem[]): number {
	return shopping.length - countRemainingShoppingItems(shopping);
}

export type ShoppingQuickAddSource = 'on-list' | 'pantry' | 'recipe';

export type ShoppingQuickAddCandidate = {
	id: string;
	name: string;
	normalizedName: string;
	nameLower: string;
	unit: string;
	category: string;
	source: ShoppingQuickAddSource;
	sourceLabel: 'On list' | 'Pantry' | 'Recipe';
	fromPantry: boolean;
	onList: boolean;
	lowStock: boolean;
	hasRestock: boolean;
	restockQuantity?: number;
	recipeCount: number;
};

export type ShoppingQuickAddSuggestion = ShoppingQuickAddCandidate & {
	quantity: number;
	quantityLabel: string;
	quickAddText: string;
};

export type ShoppingQuickAddSelection = {
	name: string;
	quantity: number;
	unit: string;
	category?: string;
};

const QUICK_ADD_UNICODE_FRACTIONS: Record<string, number> = {
	'¼': 0.25,
	'½': 0.5,
	'¾': 0.75,
	'⅐': 1 / 7,
	'⅑': 1 / 9,
	'⅒': 0.1,
	'⅓': 1 / 3,
	'⅔': 2 / 3,
	'⅕': 0.2,
	'⅖': 0.4,
	'⅗': 0.6,
	'⅘': 0.8,
	'⅙': 1 / 6,
	'⅚': 5 / 6,
	'⅛': 0.125,
	'⅜': 0.375,
	'⅝': 0.625,
	'⅞': 0.875
};

const PLURAL_UNIT_FORMS: Record<string, string> = {
	bag: 'bags',
	bar: 'bars',
	bottle: 'bottles',
	box: 'boxes',
	bulb: 'bulbs',
	bunch: 'bunches',
	can: 'cans',
	carton: 'cartons',
	clove: 'cloves',
	container: 'containers',
	cup: 'cups',
	dash: 'dashes',
	dozen: 'dozen',
	ear: 'ears',
	fillet: 'fillets',
	handful: 'handfuls',
	head: 'heads',
	jar: 'jars',
	leaf: 'leaves',
	link: 'links',
	loaf: 'loaves',
	pack: 'packs',
	package: 'packages',
	packet: 'packets',
	patty: 'patties',
	piece: 'pieces',
	pinch: 'pinches',
	pint: 'pints',
	pod: 'pods',
	pouch: 'pouches',
	rack: 'racks',
	rib: 'ribs',
	roll: 'rolls',
	scoop: 'scoops',
	sheet: 'sheets',
	slice: 'slices',
	sprig: 'sprigs',
	stalk: 'stalks',
	stick: 'sticks',
	strip: 'strips',
	tin: 'tins',
	tub: 'tubs',
	tube: 'tubes',
	wedge: 'wedges'
};

function parseQuickAddQuantityToken(token: string): number | undefined {
	const trimmed = token.trim();
	if (!trimmed) return undefined;
	if (trimmed in QUICK_ADD_UNICODE_FRACTIONS) {
		return QUICK_ADD_UNICODE_FRACTIONS[trimmed];
	}
	const mixedUnicode = /^(\d+)\s*([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])$/.exec(trimmed);
	if (mixedUnicode) {
		const whole = Number(mixedUnicode[1]);
		const frac = QUICK_ADD_UNICODE_FRACTIONS[mixedUnicode[2]];
		if (Number.isFinite(whole) && frac !== undefined) return whole + frac;
	}
	const mixedSlash = /^(\d+)\s+(\d+)\s*[/⁄]\s*(\d+)$/.exec(trimmed);
	if (mixedSlash) {
		const whole = Number(mixedSlash[1]);
		const num = Number(mixedSlash[2]);
		const den = Number(mixedSlash[3]);
		if (Number.isFinite(whole) && Number.isFinite(num) && den > 0) return whole + num / den;
	}
	const slash = /^(\d+)\s*[/⁄]\s*(\d+)$/.exec(trimmed);
	if (slash) {
		const num = Number(slash[1]);
		const den = Number(slash[2]);
		if (Number.isFinite(num) && den > 0) return num / den;
	}
	if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
		const parsed = Number(trimmed);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

export function parseQuickAddLeadingQuantity(rawInput: string): {
	quantity?: number;
	rawQuantity: string;
	query: string;
} {
	const trimmed = rawInput.trimStart();
	if (!trimmed) return { rawQuantity: '', query: '' };
	const match =
		/^((?:\d+\s+\d+\s*[/⁄]\s*\d+|\d+\s*[/⁄]\s*\d+|\d+\s*[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|\d+(?:\.\d+)?|\.\d+))(?:\s*(?:[xX]\b|×))?(?:\s+(.*)|$)/.exec(
			trimmed
		);
	if (!match) {
		return { rawQuantity: '', query: trimmed.trim() };
	}
	const parsed = parseQuickAddQuantityToken(match[1]);
	if (parsed === undefined || !(parsed > 0)) {
		return { rawQuantity: '', query: trimmed.trim() };
	}
	const rounded = Math.min(MAX_SHOPPING_QUANTITY, roundShoppingQuantity(parsed) || parsed);
	return {
		quantity: rounded,
		rawQuantity: match[1].trim(),
		query: (match[2] ?? '').trim()
	};
}

export function formatSuggestionQuantityLabel(unit: string, quantity?: number): string {
	const canonicalUnit = unitInfo(unit).display;
	if (quantity === undefined) {
		return canonicalUnit;
	}
	const qtyLabel = formatRecipeQuantity(quantity);
	if (canonicalUnit === 'each') return qtyLabel;
	const displayUnit =
		quantity !== 1 ? (PLURAL_UNIT_FORMS[canonicalUnit] ?? canonicalUnit) : canonicalUnit;
	return `${qtyLabel} ${displayUnit}`;
}

export function formatSuggestionQuickAddText(
	candidate: Pick<ShoppingQuickAddCandidate, 'name' | 'unit'>,
	quantity?: number
): string {
	const canonicalUnit = unitInfo(candidate.unit).display;
	const name = candidate.name.trim();
	if (quantity === undefined) {
		return canonicalUnit === 'each' ? name : `1 ${canonicalUnit} ${name}`;
	}
	const qtyLabel = formatRecipeQuantity(quantity);
	return canonicalUnit === 'each' ? `${qtyLabel} ${name}` : `${qtyLabel} ${canonicalUnit} ${name}`;
}

export function buildShoppingQuickAddIndex(
	kitchen: Pick<AppState, 'pantry' | 'recipes' | 'shopping'>
): ShoppingQuickAddCandidate[] {
	const byKey = new Map<string, ShoppingQuickAddCandidate>();

	for (const item of kitchen.pantry ?? []) {
		const displayName = item.name.trim();
		const key = normalizeName(displayName);
		if (!displayName || !key) continue;
		const canonicalUnit = unitInfo(item.unit).display;
		const category = item.category?.trim() || inferIngredientCategory(displayName, canonicalUnit);
		const restock =
			item.restockQuantity !== undefined &&
			Number.isFinite(item.restockQuantity) &&
			item.restockQuantity > 0
				? item.restockQuantity
				: undefined;
		const lowStock = item.quantity <= 0 || (restock !== undefined && item.quantity < restock);
		const existing = byKey.get(key);
		if (!existing) {
			byKey.set(key, {
				id: key,
				name: displayName,
				normalizedName: key,
				nameLower: displayName.toLowerCase(),
				unit: canonicalUnit,
				category,
				source: 'pantry',
				sourceLabel: 'Pantry',
				fromPantry: true,
				onList: false,
				lowStock,
				hasRestock: restock !== undefined,
				...(restock !== undefined ? { restockQuantity: restock } : {}),
				recipeCount: 0
			});
		} else {
			existing.lowStock = existing.lowStock || lowStock;
			existing.hasRestock = existing.hasRestock || restock !== undefined;
			if (
				restock !== undefined &&
				(existing.restockQuantity === undefined || restock > existing.restockQuantity)
			) {
				existing.restockQuantity = restock;
			}
		}
	}

	for (const recipe of kitchen.recipes ?? []) {
		if (recipe.hidden) continue;
		const seenInRecipe = new Set<string>();
		for (const ingredient of recipe.ingredients ?? []) {
			const displayName = ingredient.name.trim();
			const key = normalizeName(displayName);
			if (!displayName || !key || seenInRecipe.has(key)) continue;
			seenInRecipe.add(key);
			const existing = byKey.get(key);
			if (existing) {
				existing.recipeCount += 1;
				continue;
			}
			const canonicalUnit = unitInfo(ingredient.unit).display;
			const category = inferIngredientCategory(displayName, canonicalUnit);
			byKey.set(key, {
				id: key,
				name: displayName,
				normalizedName: key,
				nameLower: displayName.toLowerCase(),
				unit: canonicalUnit,
				category,
				source: 'recipe',
				sourceLabel: 'Recipe',
				fromPantry: false,
				onList: false,
				lowStock: false,
				hasRestock: false,
				recipeCount: 1
			});
		}
	}

	for (const item of kitchen.shopping ?? []) {
		const displayName = item.name.trim();
		const key = normalizeName(displayName);
		if (!displayName || !key) continue;
		const existing = byKey.get(key);
		if (existing) {
			existing.onList = true;
			existing.source = 'on-list';
			existing.sourceLabel = 'On list';
			continue;
		}
		const canonicalUnit = unitInfo(item.unit).display;
		const category = item.category?.trim() || inferIngredientCategory(displayName, canonicalUnit);
		byKey.set(key, {
			id: key,
			name: displayName,
			normalizedName: key,
			nameLower: displayName.toLowerCase(),
			unit: canonicalUnit,
			category,
			source: 'on-list',
			sourceLabel: 'On list',
			fromPantry: false,
			onList: true,
			lowStock: false,
			hasRestock: false,
			recipeCount: 0
		});
	}

	return [...byKey.values()];
}

function hasWordPrefix(text: string, query: string): boolean {
	let idx = text.indexOf(query);
	while (idx !== -1) {
		if (idx === 0 || text[idx - 1] === ' ' || text[idx - 1] === '-') return true;
		idx = text.indexOf(query, idx + 1);
	}
	return false;
}

function scoreQuickAddMatch(
	candidate: ShoppingQuickAddCandidate,
	queryLower: string,
	queryNorm: string
): number {
	if (!queryLower) return 1;
	if (
		candidate.nameLower === queryLower ||
		candidate.normalizedName === queryLower ||
		(queryNorm && candidate.normalizedName === queryNorm)
	) {
		return 4;
	}
	if (
		candidate.nameLower.startsWith(queryLower) ||
		candidate.normalizedName.startsWith(queryLower) ||
		(queryNorm && candidate.normalizedName.startsWith(queryNorm))
	) {
		return 3;
	}
	if (
		hasWordPrefix(candidate.nameLower, queryLower) ||
		hasWordPrefix(candidate.normalizedName, queryLower) ||
		(queryNorm && hasWordPrefix(candidate.normalizedName, queryNorm))
	) {
		return 2;
	}
	if (
		candidate.nameLower.includes(queryLower) ||
		candidate.normalizedName.includes(queryLower) ||
		(queryNorm && candidate.normalizedName.includes(queryNorm))
	) {
		return 1;
	}
	return 0;
}

function quickAddBoostScore(candidate: ShoppingQuickAddCandidate): number {
	let boost = 0;
	if (candidate.lowStock) boost += 40;
	if (candidate.hasRestock) boost += 20;
	if (candidate.fromPantry) boost += 10;
	boost += Math.min(candidate.recipeCount, 9);
	return boost;
}

export function rankShoppingQuickAddSuggestions(
	index: readonly ShoppingQuickAddCandidate[],
	rawInput: string,
	limit = 5
): ShoppingQuickAddSuggestion[] {
	if (limit <= 0 || !index.length) return [];
	const parsed = parseQuickAddLeadingQuantity(rawInput);
	const queryLower = parsed.query.toLowerCase();
	const queryNorm = queryLower ? normalizeName(queryLower) : '';

	const scored: Array<{
		candidate: ShoppingQuickAddCandidate;
		matchTier: number;
		boost: number;
	}> = [];
	for (let i = 0; i < index.length; i += 1) {
		const candidate = index[i];
		const matchTier = scoreQuickAddMatch(candidate, queryLower, queryNorm);
		if (matchTier === 0) continue;
		scored.push({
			candidate,
			matchTier,
			boost: quickAddBoostScore(candidate)
		});
	}

	scored.sort((a, b) => {
		if (b.matchTier !== a.matchTier) return b.matchTier - a.matchTier;
		if (b.boost !== a.boost) return b.boost - a.boost;
		return a.candidate.nameLower.localeCompare(b.candidate.nameLower);
	});

	const quantity = parsed.quantity ?? 1;
	return scored.slice(0, limit).map(({ candidate }) => ({
		...candidate,
		quantity,
		quantityLabel: formatSuggestionQuantityLabel(candidate.unit, parsed.quantity),
		quickAddText: formatSuggestionQuickAddText(candidate, parsed.quantity)
	}));
}

export function createShoppingItemFromSuggestion(
	selection: ShoppingQuickAddSelection,
	createId: () => string = () => globalThis.crypto.randomUUID()
): ShoppingItem | undefined {
	const name = selection.name.trim().slice(0, 200);
	if (!name) return undefined;
	const rawQuantity =
		Number.isFinite(selection.quantity) && selection.quantity > 0 ? selection.quantity : 1;
	const quantity = Math.min(
		MAX_SHOPPING_QUANTITY,
		roundShoppingQuantity(rawQuantity) || rawQuantity
	);
	const unit = unitInfo(selection.unit).display.slice(0, 40) || 'each';
	const category = selection.category?.trim() || inferIngredientCategory(name, unit);
	return {
		id: createId(),
		name,
		quantity,
		unit,
		checked: false,
		...(category ? { category } : {})
	};
}

export function addQuickShoppingItems(
	shopping: ShoppingItem[],
	rawText: string,
	splitVoiceInput: boolean,
	selectionOrStore?: ShoppingQuickAddSelection | string,
	store?: string
): { cleared: boolean; addedIds: string[]; notice?: string } {
	const selection = typeof selectionOrStore === 'string' ? undefined : selectionOrStore;
	const resolvedStore = typeof selectionOrStore === 'string' ? selectionOrStore : store;
	let additions: ShoppingItem[];
	if (selection) {
		const item = createShoppingItemFromSuggestion(selection);
		if (!item) return { cleared: false, addedIds: [] };
		additions = [item];
	} else {
		const raw = rawText.trim();
		if (!raw) return { cleared: false, addedIds: [] };
		const parsed = parseQuickShoppingItems(raw, { split: splitVoiceInput });
		if (parsed.error) return { cleared: false, addedIds: [], notice: parsed.error };
		additions = parsed.items;
		if (!additions.length) return { cleared: false, addedIds: [] };
	}
	const normalizedStore = normalizeShoppingStore(resolvedStore);
	if (normalizedStore) {
		additions = additions.map((item) => ({ ...item, store: normalizedStore }));
	}
	if (shopping.length >= 1_000) {
		return {
			cleared: false,
			addedIds: [],
			notice: 'Your shopping list can hold up to 1,000 items.'
		};
	}
	const available = 1_000 - shopping.length;
	const accepted = additions.slice(0, available);
	const firstCheckedIndex = shopping.findIndex((item) => item.checked);
	if (firstCheckedIndex === -1) {
		shopping.push(...accepted);
	} else {
		shopping.splice(firstCheckedIndex, 0, ...accepted);
	}
	return {
		cleared: true,
		addedIds: accepted.map((item) => item.id),
		notice:
			accepted.length < additions.length
				? 'Your shopping list can hold up to 1,000 items.'
				: undefined
	};
}

export function formatPinnedQuickAddNotice(
	addedItems: readonly Pick<ShoppingItem, 'name'>[],
	options?: {
		query?: string;
		sourceLabel?: string;
		storeLabel?: string;
		capped?: boolean;
	}
): string {
	const count = addedItems.length;
	const subject = count === 1 ? addedItems[0]?.name.trim() || 'item' : `${count} items`;
	const trimmedQuery = options?.query?.trim() ?? '';
	const sourceLabel = options?.sourceLabel?.trim() ?? '';
	const storeLabel = options?.storeLabel?.trim() ?? '';
	const scopeLabel =
		storeLabel && sourceLabel ? `${storeLabel} · ${sourceLabel}` : storeLabel || sourceLabel;
	const capNote = options?.capped ? ' (1,000-item limit reached)' : '';
	if (trimmedQuery && scopeLabel) {
		return `Added ${subject}${capNote} — pinned while filtering by "${trimmedQuery}" in ${scopeLabel}.`;
	}
	if (trimmedQuery) {
		return `Added ${subject}${capNote} — pinned while filtering by "${trimmedQuery}".`;
	}
	if (scopeLabel) {
		return `Added ${subject}${capNote} — pinned while viewing ${scopeLabel}.`;
	}
	return `Added ${subject}${capNote} — pinned while filters are active.`;
}

export function shoppingProgressPercent(checkedCount: number, totalCount: number): number {
	return totalCount > 0 ? (checkedCount / totalCount) * 100 : 0;
}

export function shoppingSourceLabel(
	sourceKey?: string,
	recipes?:
		ReadonlyMap<string, Pick<Recipe, 'id' | 'title'>> | readonly Pick<Recipe, 'id' | 'title'>[]
): string {
	if (sourceKey?.startsWith('recipe:')) {
		if (recipes) {
			const recipesById = Array.isArray(recipes)
				? new Map(recipes.map((recipe) => [recipe.id, recipe] as const))
				: (recipes as ReadonlyMap<string, Pick<Recipe, 'id' | 'title'>>);
			const resolved = resolveShoppingRecipeScope(sourceKey, recipesById);
			const title = resolved?.title.trim();
			if (title) return `Recipe · ${title}`;
		}
		return 'Recipe';
	}
	if (sourceKey?.startsWith('week:') || sourceKey?.startsWith('range:')) {
		const scope = parseMealPlanScope(sourceKey);
		if (scope) return `Meal plan · ${formatMealPlanScopeDateLabel(scope)}`;
		return 'Meal plan';
	}
	return 'Added by you';
}

export function commitShoppingDraft(
	shopping: ShoppingItem[],
	activeId: string,
	activeDraft: ShoppingDraftWithId | null
): boolean {
	if (!activeId) return false;
	const item = shopping.find((entry) => entry.id === activeId);
	if (!item) return false;
	normalizeShoppingItem(item, activeDraft?.id === item.id ? activeDraft : null);
	return true;
}

export function switchShoppingDraft(
	shopping: ShoppingItem[],
	activeId: string,
	activeDraft: ShoppingDraftWithId | null,
	nextItem: ShoppingItem
): {
	id: string;
	draft: ShoppingDraftWithId;
	snapshot: ShoppingItemSnapshot;
} {
	if (activeId && activeId !== nextItem.id) {
		commitShoppingDraft(shopping, activeId, activeDraft);
	}
	return {
		id: nextItem.id,
		snapshot: snapshotShoppingItem(nextItem),
		draft: {
			id: nextItem.id,
			name: nextItem.name,
			quantity: nextItem.quantity,
			unit: nextItem.unit,
			store: nextItem.store ?? ''
		}
	};
}

export function commitShoppingNoteDraft(
	shopping: ShoppingItem[],
	activeNoteId: string,
	activeNoteDraft: ShoppingNoteDraft | null
): boolean {
	if (!activeNoteId) return false;
	const item = shopping.find((entry) => entry.id === activeNoteId);
	if (!item) return false;
	if (activeNoteDraft?.id === item.id) {
		normalizeShoppingItem(item, {
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			note: activeNoteDraft.note
		});
	}
	return true;
}

export function clearShoppingItemNote(shopping: ShoppingItem[], itemId: string): boolean {
	if (!itemId) return false;
	const item = shopping.find((entry) => entry.id === itemId);
	if (!item) return false;
	normalizeShoppingItem(item, {
		name: item.name,
		quantity: item.quantity,
		unit: item.unit,
		note: ''
	});
	return true;
}

export function switchShoppingNoteDraft(
	shopping: ShoppingItem[],
	activeNoteId: string,
	activeNoteDraft: ShoppingNoteDraft | null,
	nextItem: ShoppingItem
): {
	id: string;
	draft: ShoppingNoteDraft;
	snapshot: ShoppingItemSnapshot;
} {
	if (activeNoteId && activeNoteId !== nextItem.id) {
		commitShoppingNoteDraft(shopping, activeNoteId, activeNoteDraft);
	}
	return {
		id: nextItem.id,
		snapshot: snapshotShoppingItem(nextItem),
		draft: {
			id: nextItem.id,
			note: nextItem.note ?? ''
		}
	};
}

/**
 * Resolve the next surviving row ID before/after an action that may unmount `targetId`.
 * Prefers `targetId` itself if still visible, then the next surviving row after `targetId`,
 * then the nearest surviving row before `targetId`, or `null` when no rows remain visible.
 */
export function resolveNextSurvivingRowId(
	previousVisibleIds: readonly string[],
	targetId: string,
	survivingIds: Iterable<string>
): string | null {
	const surviving = survivingIds instanceof Set ? survivingIds : new Set(survivingIds);
	if (surviving.size === 0) return null;
	if (targetId && surviving.has(targetId)) return targetId;
	const index = targetId ? previousVisibleIds.indexOf(targetId) : -1;
	if (index !== -1) {
		for (let i = index + 1; i < previousVisibleIds.length; i += 1) {
			if (surviving.has(previousVisibleIds[i])) return previousVisibleIds[i];
		}
		for (let i = index - 1; i >= 0; i -= 1) {
			if (surviving.has(previousVisibleIds[i])) return previousVisibleIds[i];
		}
	}
	for (const id of previousVisibleIds) {
		if (surviving.has(id)) return id;
	}
	for (const id of surviving) return id;
	return null;
}

export type PantryFocusKind =
	'edit' | 'restock' | 'remove' | 'dec' | 'inc' | 'stock-toggle' | 'select';

export function pantryFocusSelectors(
	nextRowId: string | null,
	kind: PantryFocusKind = 'edit'
): string[] {
	const fallbacks =
		kind === 'select'
			? [
					'.pantry-summary [data-pantry-select-toggle]',
					'.pantry-summary button',
					'[data-pantry-reset-filters]',
					'[data-pantry-add]'
				]
			: ['[data-pantry-reset-filters]', '[data-pantry-add]'];
	if (!nextRowId) return fallbacks;
	const escaped = escapeSelectorValue(nextRowId);
	if (kind === 'select') {
		return [
			`.pantry-row:not([inert]) [data-pantry-select="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-edit="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-remove="${escaped}"]`,
			`[data-pantry-select="${escaped}"]`,
			`[data-pantry-edit="${escaped}"]`,
			`[data-pantry-remove="${escaped}"]`,
			...fallbacks
		];
	}
	if (kind === 'restock') {
		return [
			`.pantry-row:not([inert]) [data-pantry-restock="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-edit="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-remove="${escaped}"]`,
			`[data-pantry-restock="${escaped}"]`,
			`[data-pantry-edit="${escaped}"]`,
			`[data-pantry-remove="${escaped}"]`,
			...fallbacks
		];
	}
	if (kind === 'dec') {
		return [
			`.pantry-row:not([inert]) [data-pantry-dec="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-inc="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-stock-toggle="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-edit="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-remove="${escaped}"]`,
			`[data-pantry-dec="${escaped}"]`,
			`[data-pantry-inc="${escaped}"]`,
			`[data-pantry-stock-toggle="${escaped}"]`,
			`[data-pantry-edit="${escaped}"]`,
			`[data-pantry-remove="${escaped}"]`,
			...fallbacks
		];
	}
	if (kind === 'inc') {
		return [
			`.pantry-row:not([inert]) [data-pantry-inc="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-stock-toggle="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-edit="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-remove="${escaped}"]`,
			`[data-pantry-inc="${escaped}"]`,
			`[data-pantry-stock-toggle="${escaped}"]`,
			`[data-pantry-edit="${escaped}"]`,
			`[data-pantry-remove="${escaped}"]`,
			...fallbacks
		];
	}
	if (kind === 'stock-toggle') {
		return [
			`.pantry-row:not([inert]) [data-pantry-stock-toggle="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-edit="${escaped}"]`,
			`.pantry-row:not([inert]) [data-pantry-remove="${escaped}"]`,
			`[data-pantry-stock-toggle="${escaped}"]`,
			`[data-pantry-edit="${escaped}"]`,
			`[data-pantry-remove="${escaped}"]`,
			...fallbacks
		];
	}
	return [
		`.pantry-row:not([inert]) [data-pantry-edit="${escaped}"]`,
		`.pantry-row:not([inert]) [data-pantry-remove="${escaped}"]`,
		`[data-pantry-edit="${escaped}"]`,
		`[data-pantry-remove="${escaped}"]`,
		...fallbacks
	];
}

export function shoppingFocusSelectors(
	nextRowId: string | null,
	kind: 'check' | 'edit' | 'note' | 'remove' = 'edit'
): string[] {
	const fallbacks = [
		'[data-shopping-reset-search]',
		'[data-shopping-complete-transfer]',
		'[data-shopping-browse]',
		'[data-shopping-quick-add]'
	];
	if (!nextRowId) return fallbacks;
	const escaped = escapeSelectorValue(nextRowId);
	if (kind === 'check') {
		return [
			`[data-shopping-check="${escaped}"]`,
			`[data-shopping-edit="${escaped}"]`,
			`[data-shopping-remove="${escaped}"]`,
			...fallbacks
		];
	}
	if (kind === 'note') {
		return [
			`[data-shopping-note-toggle="${escaped}"]`,
			`[data-shopping-edit="${escaped}"]`,
			`[data-shopping-check="${escaped}"]`,
			...fallbacks
		];
	}
	if (kind === 'remove') {
		return [
			`[data-shopping-edit="${escaped}"]`,
			`[data-shopping-check="${escaped}"]`,
			`[data-shopping-remove="${escaped}"]`,
			...fallbacks
		];
	}
	return [`[data-shopping-edit="${escaped}"]`, `[data-shopping-check="${escaped}"]`, ...fallbacks];
}

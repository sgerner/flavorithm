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
import type { Ingredient, Recipe, ShoppingItem } from './types.ts';
import { parseQuickShoppingItems } from './voice-config.ts';

export {
	countRemainingShoppingItems,
	filterShoppingItems,
	MIN_SHOPPING_QUANTITY,
	MAX_SHOPPING_QUANTITY,
	resolveShoppingFilter,
	sortShoppingItems,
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
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		return updated;
	});
}

/**
 * Adjust a pantry item's quantity by `delta`, clamping to `[0, MAX_SHOPPING_QUANTITY]`,
 * promoting sample ingredients on change, and preserving `restockQuantity` when reaching `0`.
 */
export function adjustPantryItemQuantity(
	pantry: readonly Ingredient[],
	itemId: string,
	delta: number
): Ingredient[] {
	if (!Number.isFinite(delta) || delta === 0) return [...pantry];
	return pantry.map((item) => {
		if (item.id !== itemId) return item;
		const currentQuantity = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 0;
		const nextQuantity = roundPantryQuantity(
			Math.min(MAX_SHOPPING_QUANTITY, Math.max(0, currentQuantity + delta))
		);
		if (nextQuantity === item.quantity) return item;
		const restockQuantity = resolvePantryRestockBaseline(
			{ name: item.name, quantity: nextQuantity, unit: item.unit },
			item
		);
		const updated: Ingredient = {
			...promoteSampleIngredient(item),
			quantity: nextQuantity
		};
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		return updated;
	});
}

/**
 * Toggle a pantry item between in-stock and out-of-stock (`0`), preserving `restockQuantity`
 * when depleting and restoring it (or falling back to `defaultRestockQuantity`) when refilling.
 */
export function togglePantryItemStock(pantry: readonly Ingredient[], itemId: string): Ingredient[] {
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
		if (restockQuantity !== undefined) updated.restockQuantity = restockQuantity;
		else delete updated.restockQuantity;
		return updated;
	});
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

export function addQuickShoppingItems(
	shopping: ShoppingItem[],
	rawText: string,
	splitVoiceInput: boolean
): { cleared: boolean; addedIds: string[]; notice?: string } {
	const raw = rawText.trim();
	if (!raw) return { cleared: false, addedIds: [] };
	const parsed = parseQuickShoppingItems(raw, { split: splitVoiceInput });
	if (parsed.error) return { cleared: false, addedIds: [], notice: parsed.error };
	const additions = parsed.items;
	if (!additions.length) return { cleared: false, addedIds: [] };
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
		capped?: boolean;
	}
): string {
	const count = addedItems.length;
	const subject = count === 1 ? addedItems[0]?.name.trim() || 'item' : `${count} items`;
	const trimmedQuery = options?.query?.trim() ?? '';
	const sourceLabel = options?.sourceLabel?.trim() ?? '';
	const capNote = options?.capped ? ' (1,000-item limit reached)' : '';
	if (trimmedQuery && sourceLabel) {
		return `Added ${subject}${capNote} — pinned while filtering by "${trimmedQuery}" in ${sourceLabel}.`;
	}
	if (trimmedQuery) {
		return `Added ${subject}${capNote} — pinned while filtering by "${trimmedQuery}".`;
	}
	if (sourceLabel) {
		return `Added ${subject}${capNote} — pinned while viewing ${sourceLabel}.`;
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
			unit: nextItem.unit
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

export type PantryFocusKind = 'edit' | 'restock' | 'remove' | 'dec' | 'inc' | 'stock-toggle';

export function pantryFocusSelectors(
	nextRowId: string | null,
	kind: PantryFocusKind = 'edit'
): string[] {
	const fallbacks = ['[data-pantry-reset-filters]', '[data-pantry-add]'];
	if (!nextRowId) return fallbacks;
	const escaped = escapeSelectorValue(nextRowId);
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

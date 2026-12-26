<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import {
		Camera,
		Carrot,
		Check,
		ChevronDown,
		Mic,
		Minus,
		Plus,
		Search,
		ShoppingBasket,
		Sparkles,
		SquareCheck,
		X
	} from '@lucide/svelte';
	import { ACTION_LABELS, scanIngredientsLabel } from '#lib/action-labels.ts';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel
	} from '#lib/aria-labels.ts';
	import DisclosureButton from '#lib/components/DisclosureButton.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import { busyAction, focusFirstMatching, focusHandoff, hasLostFocus } from '#lib/focus.ts';
	import { fieldAria, validatePantryDraft } from '#lib/form-validation.ts';
	import {
		deletePantryItems,
		expiryStatus,
		filterPantryItems,
		groupPantryByCategory,
		groupPantryByLocation,
		isPantryItemLowStock,
		listPantryCategories,
		listPantryLocations,
		pantryQuantityStep,
		recategorizePantryItems,
		setPantryItemsStock,
		sortPantryItems,
		summarizePantryStock,
		type PantryCategoryGroup,
		type PantryCategoryOption,
		type PantryLocationGroup,
		type PantryLocationOption,
		type PantryDraft,
		type PantrySort,
		type PantryStockFilter
	} from '#lib/kitchen-workflows.ts';
	import {
		buildPantryCategorySuggestions,
		buildPantryExpiryOptions,
		buildPantryLocationSuggestions,
		buildPantryStockOptions,
		expiryBadgeLabel,
		ingredientEmoji,
		PANTRY_SORT_OPTIONS,
		pantryFocusSelectors,
		resolveNextSurvivingRowId
	} from '#lib/list-editors.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
	import { measureFilterTabsOverflow } from '#lib/recipe-collection.ts';
	import type { AppState } from '#lib/types.ts';

	let {
		pantry = $bindable<AppState['pantry']>([]),
		pantryDraft = $bindable<PantryDraft | null>(null),
		pantryEditSubmitted = $bindable(false),
		pantryEditForm = $bindable<HTMLFormElement | undefined>(undefined),
		pantryFilter = $bindable('all'),
		pantryStock = $bindable<PantryStockFilter>('all'),
		pantrySort = $bindable<PantrySort>('category'),
		pantryQuery = $bindable(''),
		pantryCategory = $bindable('all'),
		pantryLocation = $bindable('all'),
		collapsedPantryCategories = $bindable<Record<string, boolean>>({}),
		collapsedPantryLocations = $bindable<Record<string, boolean>>({}),
		pantryCategoryTabs = $bindable<HTMLDivElement | null>(null),
		pantryCategoryOverflow = $bindable(measureFilterTabsOverflow(null)),
		selectingPantry = $bindable(false),
		selectedPantryIds = $bindable<Record<string, boolean>>({}),
		batchPantryCategoryMenuOpen = $bindable(false),
		pantryLocationTabs = $bindable<HTMLDivElement | null>(null),
		pantryLocationOverflow = $bindable(measureFilterTabsOverflow(null)),
		filteredPantry: providedFilteredPantry,
		groupedPantry: providedGroupedPantry,
		visiblePantry: providedVisiblePantry,
		pantryCategories: providedPantryCategories,
		pantryLocations: providedPantryLocations,
		now = new Date(),
		hasSampleRecords,
		scanBusy,
		busy,
		voiceBusy,
		onSyncCategoryOverflow,
		onSyncLocationOverflow,
		onAnnounceFilter,
		onAddIngredients,
		onRestock,
		onRestockLowStock,
		onRestockExpired,
		onDiscardExpired,
		onBatchRestock,
		onBatchRecategorize,
		onBatchSetStock,
		onBatchDelete,
		onRemoveItem,
		onClearDepleted,
		onResetFilters,
		onFreshKitchen,
		onScanClick,
		onDictate,
		onUseFirst,
		onCookFromPantry,
		onStartEdit,
		onSaveEdit,
		onCancelEdit,
		onAdjustQuantity,
		onToggleStock
	}: {
		pantry: AppState['pantry'];
		pantryDraft?: PantryDraft | null;
		pantryEditSubmitted?: boolean;
		pantryEditForm?: HTMLFormElement | undefined;
		pantryFilter?: string;
		pantryStock?: PantryStockFilter;
		pantrySort?: PantrySort;
		pantryQuery?: string;
		pantryCategory?: string;
		pantryLocation?: string;
		collapsedPantryCategories?: Record<string, boolean>;
		collapsedPantryLocations?: Record<string, boolean>;
		pantryCategoryTabs?: HTMLDivElement | null;
		pantryCategoryOverflow?: { left: boolean; right: boolean };
		selectingPantry?: boolean;
		selectedPantryIds?: Record<string, boolean>;
		batchPantryCategoryMenuOpen?: boolean;
		pantryLocationTabs?: HTMLDivElement | null;
		pantryLocationOverflow?: { left: boolean; right: boolean };
		filteredPantry?: AppState['pantry'];
		groupedPantry?: Array<PantryCategoryGroup | PantryLocationGroup>;
		visiblePantry?: AppState['pantry'];
		pantryCategories?: PantryCategoryOption[];
		pantryLocations?: PantryLocationOption[];
		now?: Date;
		hasSampleRecords: boolean;
		scanBusy: boolean;
		busy: boolean;
		voiceBusy: boolean;
		onSyncCategoryOverflow?: () => void;
		onSyncLocationOverflow?: () => void;
		onAnnounceFilter?: (debounced?: boolean) => void;
		onAddIngredients: () => void;
		onRestock: (selectedIds?: string[]) => void | Promise<void>;
		onRestockLowStock?: (selectedIds?: string[]) => void | Promise<void>;
		onRestockExpired?: (selectedIds?: string[]) => void | Promise<void>;
		onDiscardExpired?: (selectedIds?: string[]) => void | Promise<void>;
		onBatchRestock?: (selectedIds: string[]) => void | Promise<void>;
		onBatchRecategorize?: (selectedIds: string[], category: string) => void | Promise<void>;
		onBatchSetStock?: (selectedIds: string[], inStock: boolean) => void | Promise<void>;
		onBatchDelete?: (selectedIds: string[]) => void | Promise<void>;
		onRemoveItem: (item: AppState['pantry'][number]) => void | Promise<void>;
		onClearDepleted: () => void | Promise<void>;
		onResetFilters: () => void;
		onFreshKitchen: () => void;
		onScanClick: () => void;
		onDictate: () => void;
		onCancelScan?: () => void;
		onUseFirst: (items: AppState['pantry']) => void;
		onCookFromPantry: () => void;
		onStartEdit: (item: AppState['pantry'][number]) => void | Promise<void>;
		onSaveEdit: (restoreFocus?: boolean) => boolean | void | Promise<boolean | void>;
		onCancelEdit: () => void | Promise<void>;
		onAdjustQuantity: (item: AppState['pantry'][number], delta: number) => void | Promise<void>;
		onToggleStock: (item: AppState['pantry'][number]) => void | Promise<void>;
	} = $props();

	let pantryEditErrors = $derived(
		pantryEditSubmitted && pantryDraft
			? validatePantryDraft({ ...pantryDraft, name: pantryDraft.name ?? '' })
			: undefined
	);

	let pantryStockSummary = $derived(summarizePantryStock(pantry, now));
	let stockOptions = $derived(buildPantryStockOptions(pantryStockSummary));
	let filteredPantry = $derived(
		providedFilteredPantry ??
			filterPantryItems(
				pantry,
				{
					query: pantryQuery,
					category: pantryCategory,
					location: pantryLocation,
					expiry: pantryFilter,
					stock: pantryStock
				},
				now
			)
	);
	let shouldGroupByCategory = $derived(pantrySort === 'category' && pantryCategory === 'all');
	let shouldGroupByLocation = $derived(pantrySort === 'location' && pantryLocation === 'all');
	let shouldGroupPantry = $derived(shouldGroupByCategory || shouldGroupByLocation);
	let groupedPantry = $derived(
		providedGroupedPantry ??
			(shouldGroupByCategory
				? groupPantryByCategory(filteredPantry)
				: shouldGroupByLocation
					? groupPantryByLocation(filteredPantry)
					: [])
	);
	let visiblePantry = $derived(
		providedVisiblePantry ??
			(shouldGroupPantry
				? groupedPantry.flatMap((group) => group.items)
				: sortPantryItems(filteredPantry, pantrySort))
	);
	let pantryRowLabels = $derived.by(() => {
		const disambiguateSelect = createLabelDisambiguator();
		const disambiguateUseFirst = createLabelDisambiguator();
		const disambiguateRestock = createLabelDisambiguator();
		const disambiguateDiscardRestock = createLabelDisambiguator();
		const disambiguateDec = createLabelDisambiguator();
		const disambiguateInc = createLabelDisambiguator();
		const disambiguateStockToggle = createLabelDisambiguator();
		const disambiguateEdit = createLabelDisambiguator();
		const disambiguateRemove = createLabelDisambiguator();
		const map = new Map<
			string,
			{
				select?: string;
				useFirst?: string;
				restock?: string;
				discardRestock?: string;
				dec?: string;
				inc?: string;
				stockToggle?: string;
				edit?: string;
				remove: string;
			}
		>();
		const orderedItems = shouldGroupPantry
			? groupedPantry.flatMap((group) => group.items)
			: visiblePantry;
		for (const item of orderedItems) {
			const name = normalizeLabelPart(item.name) || 'ingredient';
			const editing = pantryDraft?.id === item.id;
			const depleted = Number.isFinite(item.quantity) && item.quantity <= 0;
			const expiry = expiryStatus(item.expires, now);
			const lowStock = isPantryItemLowStock(item, now);
			const expiresText = item.expires?.trim();
			const amountText =
				`${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`.trim();
			const lotQualifier = expiresText ? `expires ${expiresText}` : amountText || undefined;
			const step = pantryQuantityStep(item.unit, item.quantity);
			const unitText = normalizeLabelPart(item.unit);
			const stepText = `${formatRecipeQuantity(step)}${unitText ? ` ${unitText}` : ''}`;
			const stepQualifier = lotQualifier && lotQualifier !== stepText ? lotQualifier : undefined;
			map.set(item.id, {
				select: !editing
					? disambiguateSelect(prefixSafeLabel('Select', name, lotQualifier))
					: undefined,
				useFirst:
					!editing && !depleted && expiry === 'soon' && item.quantity > 0
						? disambiguateUseFirst(prefixSafeLabel('Use first', name, lotQualifier))
						: undefined,
				restock:
					!editing && depleted
						? disambiguateRestock(prefixSafeLabel('Restock', name))
						: !editing && lowStock
							? disambiguateRestock(prefixSafeLabel('Restock', name, lotQualifier))
							: undefined,
				discardRestock:
					!editing && !depleted && expiry === 'expired' && item.quantity > 0
						? disambiguateDiscardRestock(prefixSafeLabel('Discard & restock', name, lotQualifier))
						: undefined,
				dec: !editing
					? disambiguateDec(prefixSafeLabel('Decrease', `${name} by ${stepText}`, stepQualifier))
					: undefined,
				inc: !editing
					? disambiguateInc(prefixSafeLabel('Increase', `${name} by ${stepText}`, stepQualifier))
					: undefined,
				stockToggle: !editing
					? disambiguateStockToggle(
							prefixSafeLabel(depleted ? 'Out of stock' : 'In stock', name, lotQualifier)
						)
					: undefined,
				edit: !editing ? disambiguateEdit(prefixSafeLabel('Edit', name)) : undefined,
				remove: disambiguateRemove(prefixSafeLabel('Remove', name))
			});
		}
		return map;
	});
	let pantryCategories = $derived(
		providedPantryCategories ?? listPantryCategories(pantry, pantryCategory)
	);
	let pantryCategorySuggestions = $derived(buildPantryCategorySuggestions(pantryCategories));
	let pantryLocations = $derived(
		providedPantryLocations ?? listPantryLocations(pantry, pantryLocation)
	);
	let pantryLocationSuggestions = $derived(buildPantryLocationSuggestions(pantryLocations));
	let expiryOptions = $derived(buildPantryExpiryOptions(pantry, now));
	let expiredInStockCount = $derived(
		expiryOptions.find((option) => option.id === 'expired')?.count ?? 0
	);

	let batchCategoryQuery = $state('');
	let selectPantryButton = $state<HTMLButtonElement | null>(null);
	let batchMoveCategoryButton = $state<HTMLButtonElement | null>(null);
	let batchCategoryInput = $state<HTMLInputElement | null>(null);
	let batchCategoryMenuAnchor = $state<HTMLDivElement | null>(null);

	let visiblePantryIdSet = $derived(new Set(visiblePantry.map((item) => item.id)));
	let selectedPantryItems = $derived(pantry.filter((item) => Boolean(selectedPantryIds[item.id])));
	let selectedPantryCount = $derived(selectedPantryItems.length);
	let hiddenSelectedPantryCount = $derived(
		selectedPantryItems.filter((item) => !visiblePantryIdSet.has(item.id)).length
	);
	let allSelectedOutOfStock = $derived(
		selectedPantryCount > 0 &&
			selectedPantryItems.every((item) => Number.isFinite(item.quantity) && item.quantity <= 0)
	);
	let filteredCategorySuggestions = $derived.by(() => {
		const trimmed = batchCategoryQuery.trim().toLowerCase();
		if (!trimmed) return pantryCategorySuggestions;
		return pantryCategorySuggestions.filter((label) => label.toLowerCase().includes(trimmed));
	});
	let customCategoryCandidate = $derived.by(() => {
		const cleaned = batchCategoryQuery.trim().slice(0, 100);
		if (!cleaned) return '';
		if (pantryCategorySuggestions.some((label) => label.toLowerCase() === cleaned.toLowerCase())) {
			return '';
		}
		return cleaned;
	});

	$effect(() => {
		const validIds = new Set(pantry.map((item) => item.id));
		const currentKeys = Object.keys(selectedPantryIds);
		if (currentKeys.some((id) => !validIds.has(id) || !selectedPantryIds[id])) {
			const next: Record<string, boolean> = {};
			for (const id of currentKeys) {
				if (validIds.has(id) && selectedPantryIds[id]) next[id] = true;
			}
			selectedPantryIds = next;
		}
		if (pantry.length === 0 && (selectingPantry || batchPantryCategoryMenuOpen)) {
			selectingPantry = false;
			batchPantryCategoryMenuOpen = false;
			batchCategoryQuery = '';
		}
	});

	$effect(() => {
		if (selectedPantryCount === 0 && batchPantryCategoryMenuOpen) {
			batchPantryCategoryMenuOpen = false;
			batchCategoryQuery = '';
		}
	});

	$effect(() => {
		if (!batchPantryCategoryMenuOpen || typeof document === 'undefined') return;
		const onDocumentPointerDown = (event: PointerEvent) => {
			const target = event.target as
				(Node & { closest?: (selector: string) => Element | null }) | null;
			if (
				target &&
				(batchCategoryMenuAnchor?.contains?.(target) ||
					target.closest?.('.batch-category-menu-anchor'))
			) {
				return;
			}
			closeBatchCategoryMenu(false);
		};
		document.addEventListener('pointerdown', onDocumentPointerDown);
		return () => {
			document.removeEventListener('pointerdown', onDocumentPointerDown);
		};
	});

	function closeBatchCategoryMenu(restoreFocus = false) {
		batchPantryCategoryMenuOpen = false;
		batchCategoryQuery = '';
		if (restoreFocus) {
			batchMoveCategoryButton?.focus({ preventScroll: true });
		}
	}

	function cancelPantrySelection(restoreFocus = false) {
		selectingPantry = false;
		batchPantryCategoryMenuOpen = false;
		batchCategoryQuery = '';
		selectedPantryIds = {};
		if (restoreFocus) {
			void tick().then(() => selectPantryButton?.focus({ preventScroll: true }));
		}
	}

	async function toggleSelectingPantry() {
		if (selectingPantry) {
			cancelPantrySelection(false);
			return;
		}
		if (pantryDraft) {
			if (!(await savePantryEdit(false))) return;
		}
		selectingPantry = true;
		batchPantryCategoryMenuOpen = false;
		batchCategoryQuery = '';
		selectedPantryIds = {};
	}

	function togglePantryItemSelection(id: string) {
		if (selectedPantryIds[id]) {
			const next = { ...selectedPantryIds };
			delete next[id];
			selectedPantryIds = next;
		} else {
			selectedPantryIds = { ...selectedPantryIds, [id]: true };
		}
	}

	function selectAllVisiblePantry() {
		const next = { ...selectedPantryIds };
		for (const item of visiblePantry) {
			next[item.id] = true;
		}
		selectedPantryIds = next;
	}

	function dropHiddenPantrySelection() {
		const next: Record<string, boolean> = {};
		for (const item of visiblePantry) {
			if (selectedPantryIds[item.id]) next[item.id] = true;
		}
		selectedPantryIds = next;
	}

	async function openOrToggleBatchCategoryMenu() {
		if (selectedPantryCount === 0) return;
		if (batchPantryCategoryMenuOpen) {
			closeBatchCategoryMenu(false);
			return;
		}
		batchPantryCategoryMenuOpen = true;
		batchCategoryQuery = '';
		await tick();
		batchCategoryInput?.focus({ preventScroll: true });
	}

	async function ensureDraftCommittedForBatch(): Promise<boolean> {
		if (pantryDraft) {
			return await savePantryEdit(false);
		}
		return true;
	}

	function currentSelectedPantryIdList(): string[] {
		return selectedPantryItems.map((item) => item.id);
	}

	async function runBatchRestock() {
		const ids = currentSelectedPantryIdList();
		if (!ids.length) return;
		if (!(await ensureDraftCommittedForBatch())) return;
		if (onBatchRestock) {
			await onBatchRestock(ids);
		} else {
			await onRestock(ids);
		}
	}

	async function runBatchRecategorize(category: string) {
		const ids = currentSelectedPantryIdList();
		const normalized = category.trim().slice(0, 100);
		if (!ids.length || !normalized) return;
		if (!(await ensureDraftCommittedForBatch())) return;
		closeBatchCategoryMenu(true);
		const targetKey = normalized.toLowerCase();
		if (collapsedPantryCategories[targetKey]) {
			const next = { ...collapsedPantryCategories };
			delete next[targetKey];
			collapsedPantryCategories = next;
		}
		if (onBatchRecategorize) {
			await onBatchRecategorize(ids, normalized);
			return;
		}
		const result = recategorizePantryItems(pantry, ids, normalized);
		if (result.updatedCount > 0) {
			pantry = result.pantry;
		}
	}

	function handleBatchCategoryKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeBatchCategoryMenu(true);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const trimmed = batchCategoryQuery.trim().slice(0, 100);
			if (trimmed) {
				const exact = pantryCategorySuggestions.find(
					(label) => label.toLowerCase() === trimmed.toLowerCase()
				);
				void runBatchRecategorize(exact ?? trimmed);
			}
		}
	}

	async function runBatchSetStock() {
		const ids = currentSelectedPantryIdList();
		if (!ids.length) return;
		if (!(await ensureDraftCommittedForBatch())) return;
		const nextInStock = allSelectedOutOfStock;
		if (onBatchSetStock) {
			await onBatchSetStock(ids, nextInStock);
			return;
		}
		const result = setPantryItemsStock(pantry, ids, nextInStock);
		if (result.updatedCount > 0) {
			pantry = result.pantry;
		}
	}

	async function runBatchDelete() {
		const ids = currentSelectedPantryIdList();
		if (!ids.length) return;
		if (!(await ensureDraftCommittedForBatch())) return;
		closeBatchCategoryMenu(false);
		const previousIds = visiblePantry.map((entry) => entry.id);
		const selectedSet = new Set(ids);
		const targetId = previousIds.find((id) => selectedSet.has(id)) ?? ids[0] ?? '';
		if (onBatchDelete) {
			await onBatchDelete(ids);
			return;
		}
		const result = deletePantryItems(pantry, ids);
		if (!result.deletedCount) return;
		pantry = result.pantry;
		selectedPantryIds = {};
		const survivingIds = computeSurvivingIds(result.pantry);
		if (!survivingIds.length) onAnnounceFilter?.();
		const nextRowId = resolveNextSurvivingRowId(previousIds, targetId, survivingIds);
		await tick();
		focusFirstMatching(
			pantryFocusSelectors(nextRowId, selectingPantry ? 'select' : 'edit'),
			activeFocusDoc()
		);
	}

	function togglePantryCategorySection(key: string) {
		if (collapsedPantryCategories[key]) {
			const next = { ...collapsedPantryCategories };
			delete next[key];
			collapsedPantryCategories = next;
		} else {
			collapsedPantryCategories = { ...collapsedPantryCategories, [key]: true };
		}
	}

	function togglePantryLocationSection(key: string) {
		if (collapsedPantryLocations[key]) {
			const next = { ...collapsedPantryLocations };
			delete next[key];
			collapsedPantryLocations = next;
		} else {
			collapsedPantryLocations = { ...collapsedPantryLocations, [key]: true };
		}
	}

	function handleCategoryScroll() {
		if (onSyncCategoryOverflow) {
			onSyncCategoryOverflow();
			return;
		}
		pantryCategoryOverflow = measureFilterTabsOverflow(pantryCategoryTabs);
	}

	function handleLocationScroll() {
		if (onSyncLocationOverflow) {
			onSyncLocationOverflow();
			return;
		}
		pantryLocationOverflow = measureFilterTabsOverflow(pantryLocationTabs);
	}

	function activeFocusDoc() {
		return typeof document !== 'undefined' ? document : null;
	}

	function firstMatchingTarget(...selectors: string[]): HTMLElement | null {
		const doc = activeFocusDoc();
		if (!doc || typeof doc.querySelector !== 'function') return null;
		for (const selector of selectors) {
			const el = doc.querySelector<HTMLElement>(selector);
			if (el) return el;
		}
		return null;
	}

	const pantryEditFallback = () =>
		firstMatchingTarget(
			'.filtered-pantry-empty button',
			'.pantry-table .pantry-row:not([inert]) .pantry-edit-button',
			'[data-pantry-reset-filters]',
			'[data-pantry-add]',
			'.pantry-search input',
			'.pantry-footer button'
		);
	const pantryRemoveFallback = () =>
		firstMatchingTarget(
			'.filtered-pantry-empty button',
			'.pantry-table .pantry-row:not([inert]) .pantry-edit-button',
			'.pantry-table .pantry-row:not([inert]) .pantry-remove-button',
			'[data-pantry-reset-filters]',
			'[data-pantry-add]',
			'.pantry-footer button',
			'.page-heading button'
		);
	const pantryRestockFallback = () =>
		firstMatchingTarget(
			'.filtered-pantry-empty button',
			'.pantry-table .pantry-row:not([inert]) .restock-item',
			'.pantry-table .pantry-row:not([inert]) .pantry-edit-button',
			'[data-pantry-reset-filters]',
			'[data-pantry-add]',
			'.pantry-footer button',
			'.page-heading button'
		);

	function computeSurvivingIds(nextPantry: AppState['pantry']): string[] {
		return sortPantryItems(
			filterPantryItems(
				nextPantry,
				{
					query: pantryQuery,
					category: pantryCategory,
					location: pantryLocation,
					expiry: pantryFilter,
					stock: pantryStock
				},
				now
			),
			pantrySort
		).map((entry) => entry.id);
	}

	async function startPantryEdit(item: AppState['pantry'][number]) {
		await onStartEdit(item);
	}

	async function savePantryEdit(restoreFocus = true): Promise<boolean> {
		const result = await onSaveEdit(restoreFocus);
		return result !== false;
	}

	async function cancelPantryEdit() {
		await onCancelEdit();
	}

	async function adjustPantryQuantity(item: AppState['pantry'][number], delta: number) {
		await onAdjustQuantity(item, delta);
	}

	async function togglePantryStock(item: AppState['pantry'][number]) {
		await onToggleStock(item);
	}

	function handlePantryInputKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			void cancelPantryEdit();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			void savePantryEdit();
		}
	}

	async function removePantryItem(item: AppState['pantry'][number]) {
		await onRemoveItem(item);
		const survivingIds = computeSurvivingIds(pantry);
		const nextRowId = resolveNextSurvivingRowId(
			visiblePantry.map((entry) => entry.id),
			item.id,
			survivingIds
		);
		await tick();
		focusFirstMatching(pantryFocusSelectors(nextRowId, 'remove'), activeFocusDoc());
	}

	async function clearDepletedItems() {
		const previousIds = visiblePantry.map((entry) => entry.id);
		const firstDepletedId =
			visiblePantry.find((item) => Number.isFinite(item.quantity) && item.quantity <= 0)?.id ?? '';
		await onClearDepleted();
		const survivingIds = computeSurvivingIds(pantry);
		const nextRowId = resolveNextSurvivingRowId(previousIds, firstDepletedId, survivingIds);
		await tick();
		const doc = activeFocusDoc();
		if (hasLostFocus(doc)) focusFirstMatching(pantryFocusSelectors(nextRowId, 'edit'), doc);
	}
</script>

{#snippet pantryRowContent(item: AppState['pantry'][number])}
	{const expiry = $derived(expiryStatus(item.expires, now))}{const itemDomId = $derived(
		encodeURIComponent(item.id)
	)}{const depleted = $derived(
		Number.isFinite(item.quantity) && item.quantity <= 0
	)}{const lowStock = $derived(isPantryItemLowStock(item, now))}{const rowLabels = $derived(
		pantryRowLabels.get(item.id)
	)}{const step = $derived(pantryQuantityStep(item.unit, item.quantity))}{const unitText = $derived(
		normalizeLabelPart(item.unit)
	)}{const stepText = $derived(
		`${formatRecipeQuantity(step)}${unitText ? ` ${unitText}` : ''}`
	)}{const fallbackName = $derived(normalizeLabelPart(item.name) || 'ingredient')}{const decLabel =
		$derived(
			rowLabels?.dec ?? prefixSafeLabel('Decrease', `${fallbackName} by ${stepText}`)
		)}{const incLabel = $derived(
		rowLabels?.inc ?? prefixSafeLabel('Increase', `${fallbackName} by ${stepText}`)
	)}
	{#if pantryDraft?.id === item.id}<form
			class="pantry-edit-form"
			bind:this={pantryEditForm}
			novalidate
			onsubmit={(event) => {
				event.preventDefault();
				void savePantryEdit();
			}}
		>
			<div class="pantry-edit-header">
				<div class="pantry-ingredient pantry-edit-name-wrap">
					<span class="ingredient-symbol" aria-hidden="true">
						{ingredientEmoji(pantryDraft?.name?.trim() || item.name)}
					</span>
					<div class="pantry-field pantry-name-field">
						<label class="pantry-field-label" for={`pantry-name-${itemDomId}`}>
							<span>Ingredient name</span><span class="visually-hidden">
								{` for `}<span id={`pantry-item-${itemDomId}`}>{item.name}</span>
							</span>
						</label><input
							{...fieldAria(`pantry-name-${itemDomId}`, { error: pantryEditErrors?.name }).props}
							class="pantry-name-input"
							type="text"
							maxlength="200"
							bind:value={
								() => pantryDraft?.name ?? item.name,
								(value) => {
									if (pantryDraft) pantryDraft.name = value;
								}
							}
							{@attach fromAction(focusHandoff, () => ({
								row: '.pantry-row',
								target: '.pantry-edit-button',
								fallback: pantryEditFallback
							}))}
							onkeydown={handlePantryInputKeydown}
						/>{#if pantryEditErrors?.name}<small
								class="field-error"
								id={`pantry-name-${itemDomId}-error`}
							>
								{pantryEditErrors.name}
							</small>{/if}
					</div>
					{#if item.sample}<small class="sample-badge">Sample</small>{/if}
				</div>
			</div>
			<div class="pantry-edit-fields" role="group" aria-labelledby={`pantry-item-${itemDomId}`}>
				<div class="pantry-field">
					<label class="pantry-field-label" for={`pantry-amount-${itemDomId}`}>
						<span>Amount</span><span class="visually-hidden">{` of ${item.name}`}</span>
					</label><input
						{...fieldAria(`pantry-amount-${itemDomId}`, {
							error: pantryEditErrors?.quantity
						}).props}
						type="number"
						min="0"
						max="1000000"
						step="any"
						bind:value={
							() => pantryDraft?.quantity ?? null,
							(value) => {
								if (pantryDraft) pantryDraft.quantity = value;
							}
						}
						{@attach fromAction(focusHandoff, () => ({
							row: '.pantry-row',
							target: '.pantry-edit-button',
							fallback: pantryEditFallback
						}))}
						onkeydown={handlePantryInputKeydown}
					/>{#if pantryEditErrors?.quantity}<small
							class="field-error"
							id={`pantry-amount-${itemDomId}-error`}
						>
							{pantryEditErrors.quantity}
						</small>{/if}
				</div>
				<div class="pantry-field">
					<label class="pantry-field-label" for={`pantry-min-stock-${itemDomId}`}>
						<span>Min stock</span><span class="visually-hidden">{` for ${item.name}`}</span>
					</label><input
						{...fieldAria(`pantry-min-stock-${itemDomId}`, {
							error: pantryEditErrors?.minQuantity
						}).props}
						type="number"
						min="0"
						max="1000000"
						step="any"
						placeholder="Optional"
						bind:value={
							() => pantryDraft?.minQuantity ?? null,
							(value) => {
								if (pantryDraft) pantryDraft.minQuantity = value;
							}
						}
						{@attach fromAction(focusHandoff, () => ({
							row: '.pantry-row',
							target: '.pantry-edit-button',
							fallback: pantryEditFallback
						}))}
						onkeydown={handlePantryInputKeydown}
					/>{#if pantryEditErrors?.minQuantity}<small
							class="field-error"
							id={`pantry-min-stock-${itemDomId}-error`}
						>
							{pantryEditErrors.minQuantity}
						</small>{/if}
				</div>
				<div class="pantry-field">
					<label class="pantry-field-label" for={`pantry-unit-${itemDomId}`}>
						<span>Unit</span><span class="visually-hidden">{` for ${item.name}`}</span>
					</label><input
						{...fieldAria(`pantry-unit-${itemDomId}`, { error: pantryEditErrors?.unit }).props}
						type="text"
						maxlength="40"
						bind:value={
							() => pantryDraft?.unit ?? '',
							(value) => {
								if (pantryDraft) pantryDraft.unit = value;
							}
						}
						{@attach fromAction(focusHandoff, () => ({
							row: '.pantry-row',
							target: '.pantry-edit-button',
							fallback: pantryEditFallback
						}))}
						onkeydown={handlePantryInputKeydown}
					/>{#if pantryEditErrors?.unit}<small
							class="field-error"
							id={`pantry-unit-${itemDomId}-error`}
						>
							{pantryEditErrors.unit}
						</small>{/if}
				</div>
				<div class="pantry-field">
					<label class="pantry-field-label" for={`pantry-category-${itemDomId}`}>
						<span>Category</span><span class="visually-hidden">{` for ${item.name}`}</span>
					</label><input
						{...fieldAria(`pantry-category-${itemDomId}`, {
							error: pantryEditErrors?.category
						}).props}
						type="text"
						maxlength="100"
						list="pantry-category-suggestions"
						bind:value={
							() => pantryDraft?.category ?? '',
							(value) => {
								if (pantryDraft) pantryDraft.category = value;
							}
						}
						{@attach fromAction(focusHandoff, () => ({
							row: '.pantry-row',
							target: '.pantry-edit-button',
							fallback: pantryEditFallback
						}))}
						onkeydown={handlePantryInputKeydown}
					/>{#if pantryEditErrors?.category}<small
							class="field-error"
							id={`pantry-category-${itemDomId}-error`}
						>
							{pantryEditErrors.category}
						</small>{/if}
				</div>
				<div class="pantry-field">
					<label class="pantry-field-label" for={`pantry-location-${itemDomId}`}>
						<span>Storage location</span><span class="visually-hidden">{` for ${item.name}`}</span>
					</label><input
						{...fieldAria(`pantry-location-${itemDomId}`, {
							error: pantryEditErrors?.location
						}).props}
						type="text"
						maxlength="100"
						list="pantry-location-suggestions"
						placeholder="Optional"
						bind:value={
							() => pantryDraft?.location ?? '',
							(value) => {
								if (pantryDraft) pantryDraft.location = value;
							}
						}
						{@attach fromAction(focusHandoff, () => ({
							row: '.pantry-row',
							target: '.pantry-edit-button',
							fallback: pantryEditFallback
						}))}
						onkeydown={handlePantryInputKeydown}
					/>{#if pantryEditErrors?.location}<small
							class="field-error"
							id={`pantry-location-${itemDomId}-error`}
						>
							{pantryEditErrors.location}
						</small>{/if}
				</div>
				<div class="pantry-field">
					<label class="pantry-field-label" for={`pantry-expiry-${itemDomId}`}>
						<span>Best before</span><span class="visually-hidden">{` for ${item.name}`}</span>
					</label><input
						{...fieldAria(`pantry-expiry-${itemDomId}`, {
							error: pantryEditErrors?.expires
						}).props}
						type="date"
						bind:value={
							() => pantryDraft?.expires ?? '',
							(value) => {
								if (pantryDraft) pantryDraft.expires = value;
							}
						}
						{@attach fromAction(focusHandoff, () => ({
							row: '.pantry-row',
							target: '.pantry-edit-button',
							fallback: pantryEditFallback
						}))}
						onkeydown={handlePantryInputKeydown}
					/>{#if pantryEditErrors?.expires}<small
							class="field-error"
							id={`pantry-expiry-${itemDomId}-error`}
						>
							{pantryEditErrors.expires}
						</small>{/if}
				</div>
			</div>
			<div class="pantry-edit-actions">
				<button
					type="submit"
					class="primary pantry-done-button"
					{@attach fromAction(focusHandoff, () => ({
						row: '.pantry-row',
						target: '.pantry-edit-button',
						fallback: pantryEditFallback
					}))}
				>
					Done
				</button><button
					type="button"
					class="secondary pantry-cancel-button"
					{@attach fromAction(focusHandoff, () => ({
						row: '.pantry-row',
						target: '.pantry-edit-button',
						fallback: pantryEditFallback
					}))}
					onclick={() => void cancelPantryEdit()}
				>
					Cancel
				</button><button
					type="button"
					class="icon-button pantry-remove-button"
					data-pantry-remove={item.id}
					aria-label={rowLabels?.remove ?? prefixSafeLabel('Remove', item.name)}
					{@attach fromAction(focusHandoff, () => ({
						row: '.pantry-row',
						target: '.pantry-edit-button, .pantry-remove-button',
						fallback: pantryRemoveFallback
					}))}
					onclick={() => void removePantryItem(item)}
				>
					<X size={16} aria-hidden="true" />
				</button>
			</div>
		</form>{:else}{#if selectingPantry}<label class="pantry-select-cell">
				<input
					type="checkbox"
					data-pantry-select={item.id}
					checked={Boolean(selectedPantryIds[item.id])}
					aria-label={rowLabels?.select ?? prefixSafeLabel('Select', item.name)}
					onchange={() => togglePantryItemSelection(item.id)}
				/><span class="pantry-select-box" aria-hidden="true">
					{#if selectedPantryIds[item.id]}<Check size={13} />{/if}
				</span>
			</label>{/if}<span class="pantry-ingredient">
			<span class="ingredient-symbol" aria-hidden="true">{ingredientEmoji(item.name)}</span><span
				class="ingredient-meta"
			>
				<span class="ingredient-title-line">
					<b id={`pantry-item-${itemDomId}`} class="pantry-name">
						{item.name}
					</b>{#if item.sample}<small class="sample-badge">Sample</small>{/if}
				</span><span class="ingredient-tags">
					<span class="category-badge">
						{item.category.trim() || 'Pantry'}
					</span>{#if item.location?.trim()}<span class="location-badge">
							{item.location.trim()}
						</span>{/if}{#if depleted}<button
							type="button"
							class="text-button restock-item"
							data-pantry-restock={item.id}
							aria-label={rowLabels?.restock ?? prefixSafeLabel('Restock', item.name)}
							{@attach fromAction(focusHandoff, () => ({
								row: '.pantry-row',
								target: '.restock-item, .pantry-edit-button',
								fallback: pantryRestockFallback
							}))}
							onclick={() => void onRestock([item.id])}
						>
							<ShoppingBasket size={14} />Restock
						</button>{:else if expiry === 'expired' && item.quantity > 0}<button
							type="button"
							class="text-button restock-item"
							data-pantry-restock={item.id}
							aria-label={rowLabels?.discardRestock ??
								prefixSafeLabel('Discard & restock', item.name)}
							{@attach fromAction(focusHandoff, () => ({
								row: '.pantry-row',
								target: '.restock-item, .pantry-edit-button',
								fallback: pantryRestockFallback
							}))}
							onclick={() => void onRestockExpired?.([item.id])}
						>
							<ShoppingBasket size={14} aria-hidden="true" />Discard &amp; restock
						</button>{:else}{#if lowStock}<button
								type="button"
								class="text-button restock-item"
								data-pantry-restock={item.id}
								aria-label={rowLabels?.restock ?? prefixSafeLabel('Restock', item.name)}
								{@attach fromAction(focusHandoff, () => ({
									row: '.pantry-row',
									target: '.restock-item, .pantry-edit-button',
									fallback: pantryRestockFallback
								}))}
								onclick={() => void onRestockLowStock?.([item.id])}
							>
								<ShoppingBasket size={14} aria-hidden="true" />Restock
							</button>{/if}{#if expiry === 'soon' && item.quantity > 0}<button
								type="button"
								class="text-button use-first"
								aria-label={rowLabels?.useFirst ?? prefixSafeLabel('Use first', item.name)}
								{@attach fromAction(focusHandoff, () => ({
									target: '.discover-pantry-bar button, .filter-tabs button.active',
									fallback: '#kitchen-content'
								}))}
								onclick={() => onUseFirst([item])}
							>
								<Sparkles size={14} aria-hidden="true" />Use first
							</button>{/if}{/if}
				</span>
			</span>
		</span>
		<div class="pantry-amount-stepper">
			<button
				type="button"
				class="pantry-step-button"
				data-pantry-dec={item.id}
				disabled={depleted}
				aria-label={decLabel}
				title={decLabel}
				onclick={() => void adjustPantryQuantity(item, -step)}
			>
				<Minus size={14} aria-hidden="true" />
			</button><span class={['pantry-amount', { depleted }]}>
				{formatRecipeQuantity(item.quantity)}{item.unit ? ` ${item.unit}` : ''}
			</span><button
				type="button"
				class="pantry-step-button"
				data-pantry-inc={item.id}
				aria-label={incLabel}
				title={incLabel}
				onclick={() => void adjustPantryQuantity(item, step)}
			>
				<Plus size={14} aria-hidden="true" />
			</button>
		</div>
		<span class="pantry-expiry">
			{#if depleted}<small class="expiry-badge depleted">Depleted</small>{:else}{#if lowStock}<small
						class="expiry-badge low-stock"
					>
						Low stock
					</small>{/if}{#if !lowStock || expiry === 'soon' || expiry === 'expired'}<small
						class={['expiry-badge', { expired: expiry === 'expired', soon: expiry === 'soon' }]}
					>
						{expiryBadgeLabel(expiry)}
					</small>{/if}{/if}{#if item.expires}<small class="pantry-date">{item.expires}</small>{/if}
		</span>
		<div class="pantry-row-actions" role="group" aria-labelledby={`pantry-item-${itemDomId}`}>
			<button
				type="button"
				class={['pantry-stock-toggle', { 'in-stock': !depleted, 'out-of-stock': depleted }]}
				data-pantry-stock-toggle={item.id}
				aria-pressed={!depleted}
				aria-label={rowLabels?.stockToggle ??
					prefixSafeLabel(depleted ? 'Out of stock' : 'In stock', item.name)}
				{@attach fromAction(focusHandoff, () => ({
					row: '.pantry-row',
					target: '.pantry-stock-toggle, .pantry-edit-button',
					fallback: pantryEditFallback
				}))}
				onclick={() => void togglePantryStock(item)}
			>
				{depleted ? 'Out of stock' : 'In stock'}
			</button><button
				type="button"
				class="text-button pantry-edit-button"
				data-pantry-edit={item.id}
				aria-label={rowLabels?.edit ?? prefixSafeLabel('Edit', item.name)}
				{@attach fromAction(focusHandoff, () => ({
					within: '.pantry-row',
					target: '.pantry-name-input, input[type="number"]'
				}))}
				onclick={() => void startPantryEdit(item)}
			>
				Edit
			</button><button
				type="button"
				class="icon-button pantry-remove-button"
				data-pantry-remove={item.id}
				aria-label={rowLabels?.remove ?? prefixSafeLabel('Remove', item.name)}
				{@attach fromAction(focusHandoff, () => ({
					row: '.pantry-row',
					target: '.pantry-edit-button, .pantry-remove-button',
					fallback: pantryRemoveFallback
				}))}
				onclick={() => void removePantryItem(item)}
			>
				<X size={16} aria-hidden="true" />
			</button>
		</div>{/if}
{/snippet}

<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
	<div>
		<h1>Your pantry<span class="heading-spark" aria-hidden="true">✳</span></h1>
		<p>Track ingredients and quantities you have on hand.</p>
	</div>
	<button class="primary" data-pantry-add onclick={onAddIngredients}>
		<Plus size={18} aria-hidden="true" />
		{ACTION_LABELS.addIngredients}
	</button>
</section>
<div class="pantry-summary">
	<span class="pantry-summary-meta">
		<span class="pantry-summary-counts">
			<span>
				<b>{pantryStockSummary.inStock}</b> in stock
			</span>{#if pantryStockSummary.lowStock > 0}<span
					class="pantry-summary-divider"
					aria-hidden="true"
				>
					·
				</span><span><b>{pantryStockSummary.lowStock}</b> low stock</span>{/if}<span
				class="pantry-summary-divider"
				aria-hidden="true"
			>
				·
			</span><span>
				<b>{pantryStockSummary.depleted}</b> depleted
			</span>{#if expiredInStockCount > 0}<span class="pantry-summary-divider" aria-hidden="true">
					·
				</span><span><b>{expiredInStockCount}</b> expired</span>{/if}
		</span>{#if pantryStockSummary.lowStock > 0}<span class="low-stock-actions">
				<button
					type="button"
					class="text-button restock-low-stock"
					{@attach fromAction(focusHandoff, () => ({
						within: '.pantry-summary',
						target: 'button'
					}))}
					onclick={() => void onRestockLowStock?.()}
				>
					<ShoppingBasket size={16} aria-hidden="true" />Restock low stock
				</button>
			</span>{/if}{#if pantryStockSummary.depleted > 0}<span class="depleted-actions">
				<button
					class="text-button restock-depleted"
					{@attach fromAction(focusHandoff, () => ({
						within: '.pantry-summary',
						target: 'button'
					}))}
					onclick={() => void onRestock()}
				>
					<ShoppingBasket size={16} />Restock depleted items
				</button><button
					class="text-button"
					{@attach fromAction(focusHandoff, () => ({
						within: '.pantry-summary',
						target: 'button'
					}))}
					onclick={() => void clearDepletedItems()}
				>
					Clear depleted items
				</button>
			</span>{/if}{#if expiredInStockCount > 0}<span class="expired-actions">
				<button
					type="button"
					class="text-button restock-expired"
					{@attach fromAction(focusHandoff, () => ({
						within: '.pantry-summary',
						target: 'button'
					}))}
					onclick={() => void onRestockExpired?.()}
				>
					<ShoppingBasket size={16} aria-hidden="true" />Restock expired items
				</button><button
					type="button"
					class="text-button discard-expired"
					{@attach fromAction(focusHandoff, () => ({
						within: '.pantry-summary',
						target: 'button'
					}))}
					onclick={() => void onDiscardExpired?.()}
				>
					Discard expired items
				</button>
			</span>{/if}{#if hasSampleRecords}<button
				class="text-button"
				aria-label={prefixSafeLabel('Clear sample data', 'across the kitchen')}
				{@attach fromAction(focusHandoff, () => ({ within: '.pantry-summary', target: 'button' }))}
				onclick={onFreshKitchen}
			>
				Clear sample data
			</button>{/if}
	</span>
	<div>
		<button
			class="secondary"
			type="button"
			aria-busy={scanBusy}
			{@attach fromAction(busyAction, () => scanBusy || busy || voiceBusy)}
			onclick={() => {
				if (!scanBusy && !busy && !voiceBusy) onScanClick();
			}}
		>
			<Camera size={17} aria-hidden="true" />
			{scanIngredientsLabel(scanBusy)}
		</button><button
			class="secondary"
			type="button"
			{@attach fromAction(busyAction, () => scanBusy || busy || voiceBusy)}
			onclick={() => {
				if (!scanBusy && !busy && !voiceBusy) onDictate();
			}}
		>
			<Mic size={17} aria-hidden="true" />
			{ACTION_LABELS.dictateIngredients}
		</button>{#if pantry.length > 0}<button
				bind:this={selectPantryButton}
				class={['secondary select-pantry-button', { active: selectingPantry }]}
				type="button"
				data-pantry-select-toggle
				aria-pressed={selectingPantry}
				onclick={() => void toggleSelectingPantry()}
			>
				<SquareCheck size={17} aria-hidden="true" /> Select
			</button>{/if}
	</div>
</div>
<div class="pantry-controls">
	<div class="pantry-filter-bar">
		<div class={['search-box pantry-search', { 'has-clear': pantryQuery.length > 0 }]}>
			<Search size={17} aria-hidden="true" /><input
				type="search"
				aria-label="Search pantry"
				placeholder="Search pantry"
				bind:value={pantryQuery}
				oninput={() => onAnnounceFilter?.(true)}
			/>{#if pantryQuery}<button
					type="button"
					class="search-clear"
					aria-label="Clear search"
					{@attach fromAction(focusHandoff, () => ({ within: '.search-box', target: 'input' }))}
					onclick={() => {
						pantryQuery = '';
						onAnnounceFilter?.();
					}}
				>
					<X size={16} aria-hidden="true" />
				</button>{/if}
		</div>
		<div class="pantry-sort">
			<label class="pantry-sort-label" for="pantry-sort-select">Sort by</label><select
				id="pantry-sort-select"
				class="pantry-sort-select"
				bind:value={pantrySort}
				onchange={() => onAnnounceFilter?.()}
			>
				{#each PANTRY_SORT_OPTIONS as option (option.id)}<option value={option.id}>
						{option.label}
					</option>{/each}
			</select>
		</div>
	</div>
	<div class="pantry-status-bars">
		<div class="stock-filters" role="group" aria-label="Filter pantry by stock status">
			{#each stockOptions as option (option.id)}<ToggleButton
					class={{ active: pantryStock === option.id }}
					pressed={pantryStock === option.id}
					onclick={() => {
						pantryStock = option.id;
						onAnnounceFilter?.();
					}}
				>
					<span>{option.label}</span><span class="visually-hidden">{', '}</span><span
						class="filter-count"
					>
						{option.count}<span class="visually-hidden">
							{` ${option.count === 1 ? 'item' : 'items'}`}
						</span>
					</span>
				</ToggleButton>{/each}
		</div>
		<div class="expiry-filters" role="group" aria-label="Filter pantry by expiry">
			{#each expiryOptions as option (option.id)}<ToggleButton
					class={{ active: pantryFilter === option.id }}
					pressed={pantryFilter === option.id}
					onclick={() => {
						pantryFilter = option.id;
						onAnnounceFilter?.();
					}}
				>
					<span>{option.label}</span><span class="visually-hidden">{', '}</span><span
						class="filter-count"
					>
						{option.count}<span class="visually-hidden">
							{` ${option.count === 1 ? 'item' : 'items'}`}
						</span>
					</span>
				</ToggleButton>{/each}
		</div>
	</div>
	{#if pantryLocations.length}<div
			class={[
				'filter-tabs-scroll',
				{
					'can-scroll-left': pantryLocationOverflow.left,
					'can-scroll-right': pantryLocationOverflow.right
				}
			]}
		>
			<div
				class="filter-tabs pantry-locations"
				role="group"
				aria-label="Filter pantry by storage location"
				bind:this={pantryLocationTabs}
				onscroll={handleLocationScroll}
			>
				<ToggleButton
					data-location="all"
					class={{ active: pantryLocation === 'all' }}
					pressed={pantryLocation === 'all'}
					onclick={() => {
						pantryLocation = 'all';
						onAnnounceFilter?.();
					}}
				>
					All locations
				</ToggleButton>{#each pantryLocations as location (location.key)}<ToggleButton
						data-location={location.key}
						class={{ active: pantryLocation.toLowerCase() === location.key }}
						pressed={pantryLocation.toLowerCase() === location.key}
						onclick={() => {
							pantryLocation =
								pantryLocation.toLowerCase() === location.key ? 'all' : location.label;
							onAnnounceFilter?.();
						}}
					>
						<span>{location.label}</span><span class="visually-hidden">{', '}</span><span
							class="filter-count"
						>
							{location.count}<span class="visually-hidden">
								{` ${location.count === 1 ? 'item' : 'items'}`}
							</span>
						</span>
					</ToggleButton>{/each}
			</div>
		</div>{/if}
	{#if pantryCategories.length}<div
			class={[
				'filter-tabs-scroll',
				{
					'can-scroll-left': pantryCategoryOverflow.left,
					'can-scroll-right': pantryCategoryOverflow.right
				}
			]}
		>
			<div
				class="filter-tabs pantry-categories"
				role="group"
				aria-label="Filter pantry by category"
				bind:this={pantryCategoryTabs}
				onscroll={handleCategoryScroll}
			>
				<ToggleButton
					data-category="all"
					class={{ active: pantryCategory === 'all' }}
					pressed={pantryCategory === 'all'}
					onclick={() => {
						pantryCategory = 'all';
						onAnnounceFilter?.();
					}}
				>
					All categories
				</ToggleButton>{#each pantryCategories as category (category.key)}<ToggleButton
						data-category={category.key}
						class={{ active: pantryCategory.toLowerCase() === category.key }}
						pressed={pantryCategory.toLowerCase() === category.key}
						onclick={() => {
							pantryCategory =
								pantryCategory.toLowerCase() === category.key ? 'all' : category.label;
							onAnnounceFilter?.();
						}}
					>
						<span>{category.label}</span><span class="visually-hidden">{', '}</span><span
							class="filter-count"
						>
							{category.count}<span class="visually-hidden">
								{` ${category.count === 1 ? 'item' : 'items'}`}
							</span>
						</span>
					</ToggleButton>{/each}
			</div>
		</div>{/if}
</div>
{#if selectingPantry}<div
		class="batch-pantry-bar"
		role="region"
		aria-label="Batch pantry selection"
	>
		<div class="batch-pantry-summary">
			<span class="batch-count-badge" aria-hidden="true">{selectedPantryCount}</span>
			<strong>
				{selectedPantryCount > 0
					? `${selectedPantryCount} pantry ${selectedPantryCount === 1 ? 'item' : 'items'} selected`
					: 'Select pantry items below to add to shopping, move category, change stock, or delete'}
			</strong>
			{#if hiddenSelectedPantryCount > 0}<span class="batch-hidden-note">
					· {hiddenSelectedPantryCount} hidden by filters
				</span>{/if}
		</div>
		<div class="batch-pantry-actions">
			{#if hiddenSelectedPantryCount > 0}<button
					type="button"
					class="text-button batch-drop-hidden"
					{@attach fromAction(focusHandoff, () => ({
						within: '.batch-pantry-actions',
						target: '.batch-action-button',
						fallback: '.batch-cancel-selection'
					}))}
					onclick={dropHiddenPantrySelection}
				>
					Drop hidden
				</button>{/if}
			{#if visiblePantry.length > 0 && visiblePantry.some((item) => !selectedPantryIds[item.id])}<button
					type="button"
					class="text-button batch-select-visible"
					{@attach fromAction(focusHandoff, () => ({
						within: '.batch-pantry-actions',
						target: '.batch-action-button',
						fallback: '.batch-cancel-selection'
					}))}
					onclick={selectAllVisiblePantry}
				>
					Select visible ({visiblePantry.length})
				</button>{/if}
			<button
				type="button"
				class="secondary batch-action-button"
				disabled={selectedPantryCount === 0}
				onclick={() => void runBatchRestock()}
			>
				Add to shopping
			</button>
			<div class="batch-category-menu-anchor" bind:this={batchCategoryMenuAnchor}>
				<button
					bind:this={batchMoveCategoryButton}
					type="button"
					class={[
						'secondary batch-action-button batch-move-category-button',
						{ active: batchPantryCategoryMenuOpen }
					]}
					disabled={selectedPantryCount === 0}
					aria-expanded={batchPantryCategoryMenuOpen}
					aria-controls={batchPantryCategoryMenuOpen && selectedPantryCount > 0
						? 'batch-pantry-category-popover'
						: undefined}
					onclick={() => void openOrToggleBatchCategoryMenu()}
				>
					Move category
				</button>
				{#if batchPantryCategoryMenuOpen && selectedPantryCount > 0}<div
						id="batch-pantry-category-popover"
						class="batch-tag-popover batch-category-popover"
						role="region"
						aria-label="Move selected pantry items to category"
					>
						<div class="batch-tag-popover-header">
							<span class="batch-tag-popover-title">Move category</span>
							<button
								type="button"
								class="icon-button batch-tag-popover-close"
								aria-label="Close move category menu"
								onclick={() => closeBatchCategoryMenu(true)}
							>
								<X size={18} aria-hidden="true" />
							</button>
						</div>
						<label class="visually-hidden" for="batch-pantry-category-input">
							Search or enter a category
						</label>
						<div class="batch-tag-search-box">
							<Search size={15} aria-hidden="true" /><input
								bind:this={batchCategoryInput}
								id="batch-pantry-category-input"
								type="text"
								maxlength="100"
								bind:value={batchCategoryQuery}
								placeholder="Search or enter a category…"
								onkeydown={handleBatchCategoryKeydown}
							/>
						</div>
						{#if customCategoryCandidate}<button
								type="button"
								class="secondary batch-add-new-tag"
								onclick={() => void runBatchRecategorize(customCategoryCandidate)}
							>
								<Plus size={14} aria-hidden="true" />Move to "{customCategoryCandidate}"
							</button>{/if}
						<div class="batch-tag-section-label">Categories</div>
						{#if filteredCategorySuggestions.length > 0}<div
								class="batch-tag-chips"
								role="group"
								aria-label="Pantry category suggestions"
							>
								{#each filteredCategorySuggestions as suggestion (suggestion)}<button
										type="button"
										class="batch-tag-chip"
										onclick={() => void runBatchRecategorize(suggestion)}
									>
										<span>{suggestion}</span>
									</button>{/each}
							</div>{:else if !customCategoryCandidate}<p class="muted batch-tag-empty">
								Type a category name above to move selected items.
							</p>{/if}
					</div>{/if}
			</div>
			<button
				type="button"
				class="secondary batch-action-button"
				disabled={selectedPantryCount === 0}
				onclick={() => void runBatchSetStock()}
			>
				{allSelectedOutOfStock ? 'Mark in stock' : 'Mark out of stock'}
			</button>
			<button
				type="button"
				class="secondary batch-action-button batch-delete-button"
				disabled={selectedPantryCount === 0}
				onclick={() => void runBatchDelete()}
			>
				Delete
			</button>
			<button
				type="button"
				class="text-button batch-cancel-selection"
				onclick={() => cancelPantrySelection(true)}
			>
				Cancel selection
			</button>
		</div>
	</div>{/if}
<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable pantry table needs keyboard focus at tablet widths.) -->
<div
	class={['pantry-table', { selecting: selectingPantry }]}
	role={visiblePantry.length ? 'region' : undefined}
	aria-label={visiblePantry.length ? 'Pantry ingredients table' : undefined}
	tabindex={visiblePantry.length ? 0 : undefined}
>
	{#if pantryDraft}<datalist id="pantry-category-suggestions">
			{#each pantryCategorySuggestions as suggestion}<option value={suggestion}></option>{/each}
		</datalist><datalist id="pantry-location-suggestions">
			{#each pantryLocationSuggestions as suggestion}<option value={suggestion}></option>{/each}
		</datalist>{/if}
	{#if filteredPantry.length}<div
			class={['table-head', { selecting: selectingPantry }]}
			aria-hidden="true"
		>
			{#if selectingPantry}<span></span>{/if}<span>INGREDIENT</span><span>AMOUNT</span><span>
				BEST BEFORE
			</span><span></span>
		</div>
		{#if shouldGroupPantry}<div class="pantry-sections">
				{#each groupedPantry as group (group.key)}{const hasEditingItem = $derived(
						group.items.some((entry) => pantryDraft?.id === entry.id)
					)}{const isCollapsed = $derived(
						shouldGroupByLocation
							? Boolean(collapsedPantryLocations[group.key])
							: Boolean(collapsedPantryCategories[group.key])
					)}{const isExpanded = $derived(!isCollapsed || hasEditingItem)}{const groupPanelId =
						$derived(
							shouldGroupByLocation
								? `pantry-location-group-${encodeURIComponent(group.key)}`
								: `pantry-group-${encodeURIComponent(group.key)}`
						)}
					<section class="pantry-category-section">
						<h2 class="pantry-section-heading">
							<DisclosureButton
								class="pantry-section-toggle"
								expanded={isExpanded}
								controls={isExpanded ? groupPanelId : undefined}
								onclick={() =>
									shouldGroupByLocation
										? togglePantryLocationSection(group.key)
										: togglePantryCategorySection(group.key)}
							>
								<span class="pantry-section-title">{group.label}</span><span
									class="visually-hidden"
								>
									{', '}
								</span><span class="pantry-section-count">
									{group.count}<span class="visually-hidden">
										{` ${group.count === 1 ? 'item' : 'items'} section`}
									</span>
								</span><ChevronDown
									size={16}
									aria-hidden="true"
									class={`pantry-section-chevron${isExpanded ? ' expanded' : ''}`}
								/>
							</DisclosureButton>
						</h2>
						{#if isExpanded}<div
								id={groupPanelId}
								class="pantry-list"
								role="list"
								aria-label={`${group.label} ingredients`}
							>
								{#each group.items as item (item.id)}
									<div
										class={[
											'pantry-row',
											{
												selecting: selectingPantry,
												'batch-selected': selectingPantry && Boolean(selectedPantryIds[item.id]),
												editing: pantryDraft?.id === item.id
											}
										]}
										role="listitem"
										animate:flip={{ duration: motionDuration(200) }}
										in:revealMotion|global={{ y: 8, duration: 200 }}
										out:fadeMotion={{ duration: 120 }}
									>
										{@render pantryRowContent(item)}
									</div>{/each}
							</div>{/if}
					</section>{/each}
			</div>{:else}<div class="pantry-list" role="list" aria-label="Pantry ingredients">
				{#each visiblePantry as item (item.id)}
					<div
						class={[
							'pantry-row',
							{
								selecting: selectingPantry,
								'batch-selected': selectingPantry && Boolean(selectedPantryIds[item.id]),
								editing: pantryDraft?.id === item.id
							}
						]}
						role="listitem"
						animate:flip={{ duration: motionDuration(200) }}
						in:revealMotion|global={{ y: 8, duration: 200 }}
						out:fadeMotion={{ duration: 120 }}
					>
						{@render pantryRowContent(item)}
					</div>{/each}
			</div>{/if}{/if}
</div>
{#if !pantry.length}<div class="empty-state">
		<Carrot size={40} />
		<h2>No ingredients yet</h2>
		<p>Add a few things from your fridge to get started.</p>
	</div>{:else if !filteredPantry.length}<div class="empty-state filtered-pantry-empty">
		<Carrot size={34} />
		<h2>No matching ingredients</h2>
		<p>Try another search, stock, location, category, or expiry filter.</p>
		<button
			type="button"
			class="secondary"
			data-pantry-reset-filters
			{@attach fromAction(focusHandoff, () => ({
				target: '.pantry-search input, .stock-filters button.active, .expiry-filters button.active',
				fallback: '#kitchen-content'
			}))}
			onclick={() => {
				onResetFilters();
				onAnnounceFilter?.();
			}}
		>
			Reset filters
		</button>
	</div>{/if}
<div class="pantry-footer">
	<button
		class="primary"
		{@attach fromAction(focusHandoff, () => ({
			target: '.discover-pantry-bar button, .filter-tabs button.active',
			fallback: '#kitchen-content'
		}))}
		onclick={onCookFromPantry}
	>
		<Sparkles size={17} /> Cook from my pantry
	</button>
</div>

<style>
	.pantry-controls {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin: 18px 0 10px;
		min-width: 0;
	}
	.pantry-filter-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	.pantry-search {
		flex: 1 1 220px;
		max-width: 320px;
		min-height: 44px;
	}
	.pantry-search input {
		flex: 1 1 auto;
		width: 100%;
		min-width: 0;
		font-size: 14px;
		padding: 9px 10px;
	}
	.pantry-categories,
	.pantry-locations {
		position: relative;
		padding-bottom: 4px;
	}
	.pantry-categories :global(button),
	.pantry-locations :global(button) {
		min-width: 44px;
		min-height: 44px;
		justify-content: center;
	}
	.pantry-sort {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.pantry-sort-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--muted);
		white-space: nowrap;
	}
	.pantry-sort-select {
		min-height: 44px;
		min-width: 170px;
		padding: 8px 12px;
		font-size: 14px;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--control-border);
	}
	.pantry-status-bars {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px 16px;
		flex-wrap: wrap;
	}
	.pantry-summary-meta {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 18px;
	}
	.pantry-summary-counts {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}
	.pantry-summary-divider {
		color: var(--muted);
	}
	.pantry-summary-meta > button {
		min-height: 44px;
		min-width: 44px;
	}
	.pantry-sections {
		display: flex;
		flex-direction: column;
	}
	.pantry-category-section {
		display: flex;
		flex-direction: column;
	}
	.pantry-section-heading {
		margin: 0;
		font-size: 15px;
		font-weight: 650;
	}
	.pantry-section-heading :global(.pantry-section-toggle) {
		width: 100%;
		min-height: 44px;
		min-width: 44px;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 10px 12px;
		background: var(--wash);
		color: var(--ink);
		border-bottom: 1px solid var(--line);
		text-align: left;
		font-family: 'Manrope', sans-serif;
		font-size: 15px;
		font-weight: 650;
	}
	.pantry-section-title {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.pantry-section-count {
		min-width: 24px;
		padding: 1px 7px;
		background: var(--surface);
		color: var(--muted);
		border: 1px solid var(--line);
		font-family: 'DM Sans', sans-serif;
		font-size: 12px;
		font-weight: 600;
		text-align: center;
	}
	.pantry-section-heading :global(.pantry-section-chevron) {
		margin-left: auto;
		color: var(--muted);
		transition: transform 0.16s ease;
	}
	.pantry-section-heading :global(.pantry-section-chevron.expanded) {
		transform: rotate(180deg);
	}
	@media (prefers-reduced-motion: reduce) {
		.pantry-section-heading :global(.pantry-section-chevron) {
			transition: none;
		}
	}
	.pantry-ingredient {
		min-width: 0;
	}
	.ingredient-meta {
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
	}
	.ingredient-title-line {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}
	.sample-badge {
		padding: 1px 6px;
		border: 1px solid var(--line);
		background: var(--wash);
		color: var(--muted);
		font-size: 11px;
		font-weight: 500;
		letter-spacing: 0.4px;
		text-transform: uppercase;
	}
	.pantry-name {
		overflow-wrap: anywhere;
	}
	.ingredient-tags {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px 8px;
	}
	.category-badge,
	.location-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 7px;
		background: var(--wash);
		color: var(--muted);
		font-size: 12px;
		line-height: 1.35;
	}
	.pantry-amount-stepper {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.pantry-step-button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		flex-shrink: 0;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		cursor: pointer;
	}
	.pantry-step-button:hover:not(:disabled) {
		background: var(--wash);
	}
	.pantry-step-button:disabled {
		border-color: var(--line);
		background: var(--wash);
		color: var(--muted);
		opacity: 0.55;
		cursor: not-allowed;
	}
	.pantry-amount {
		font-weight: 500;
		overflow-wrap: anywhere;
		white-space: nowrap;
	}
	.pantry-amount.depleted {
		color: var(--muted);
	}
	.pantry-expiry {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		min-width: 0;
	}
	.pantry-date {
		font-size: 12px;
		color: var(--muted);
	}
	.use-first,
	.restock-item {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 44px;
		min-width: 44px;
		padding: 6px 0;
		font-size: 13px;
	}
	.low-stock-actions,
	.depleted-actions,
	.expired-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 14px;
	}
	.low-stock-actions button,
	.depleted-actions button,
	.expired-actions button {
		min-height: 44px;
		min-width: 44px;
	}
	.pantry-row-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 8px;
	}
	.pantry-stock-toggle {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 4px 10px;
		font-size: 12px;
		font-weight: 500;
		line-height: 1.35;
		white-space: nowrap;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		cursor: pointer;
	}
	.pantry-stock-toggle.in-stock {
		border-color: var(--chip-active-border);
		background: var(--chip-active-bg);
		color: var(--ink);
		font-weight: 600;
	}
	.pantry-stock-toggle.in-stock:hover {
		background: var(--wash);
	}
	.pantry-stock-toggle.out-of-stock:hover {
		background: var(--wash);
	}
	.pantry-edit-button {
		padding: 6px 8px;
		font-size: 14px;
	}
	.pantry-remove-button {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
	}
	.pantry-edit-form {
		display: flex;
		flex-direction: column;
		gap: 12px;
		width: 100%;
	}
	.pantry-edit-header {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.pantry-edit-name-wrap {
		display: flex;
		align-items: flex-end;
		gap: 12px;
		flex: 1 1 240px;
		min-width: 0;
	}
	.pantry-name-field {
		flex: 1 1 180px;
	}
	.pantry-name-input {
		font-weight: 500;
	}
	.pantry-edit-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.pantry-done-button,
	.pantry-cancel-button {
		min-height: 38px;
		padding: 7px 12px;
		font-size: 14px;
	}
	.pantry-edit-fields {
		display: grid;
		grid-template-columns:
			minmax(80px, 0.7fr) minmax(85px, 0.8fr) minmax(85px, 0.85fr) minmax(110px, 1.05fr)
			minmax(110px, 1.05fr) minmax(130px, 1.1fr);
		gap: 10px;
	}
	.pantry-field {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 4px;
		min-width: 0;
		font-size: 12px;
		font-weight: 500;
		color: var(--muted);
	}
	.pantry-field input {
		width: 100%;
		max-width: none;
		min-width: 0;
		min-height: 40px;
		padding: 7px 9px;
		font-size: 14px;
		font-weight: 400;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--control-border);
	}
	.pantry-field .field-error {
		color: var(--danger-ink);
		font-size: 12px;
		font-weight: 400;
		line-height: 1.4;
	}
	.filtered-pantry-empty {
		padding: 32px 12px;
	}
	.filtered-pantry-empty button {
		min-height: 44px;
		padding: 8px 14px;
	}
	@media (max-width: 650px) {
		.pantry-controls {
			gap: 8px;
			margin: 12px 0 6px;
		}
		.pantry-filter-bar {
			flex-direction: column;
			align-items: stretch;
			gap: 8px;
		}
		.pantry-search {
			flex: 0 0 auto;
			max-width: none;
			width: 100%;
		}
		.pantry-search input {
			font-size: 16px;
		}
		.pantry-sort {
			width: 100%;
			justify-content: space-between;
		}
		.pantry-sort-select {
			flex: 1 1 auto;
			min-height: 44px;
			min-width: 44px;
			font-size: 16px;
		}
		.pantry-status-bars {
			flex-direction: column;
			align-items: stretch;
			gap: 8px;
		}
		.pantry-section-heading :global(.pantry-section-toggle) {
			min-height: 44px;
			padding: 10px 8px;
		}
		.ingredient-meta {
			flex-direction: row;
			flex-wrap: wrap;
			align-items: center;
			gap: 3px 7px;
		}
		.pantry-amount-stepper {
			gap: 6px;
		}
		.pantry-step-button {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
		.pantry-amount {
			font-size: 13px;
			white-space: nowrap;
		}
		.pantry-expiry {
			flex-direction: row;
			align-items: center;
			flex-wrap: wrap;
			gap: 5px;
		}
		.use-first,
		.restock-item {
			min-height: 44px;
			min-width: 44px;
			padding: 6px 4px;
		}
		.pantry-row-actions {
			gap: 6px;
			flex-wrap: wrap;
		}
		.pantry-stock-toggle {
			min-width: 44px;
			min-height: 44px;
			padding: 8px 12px;
			font-size: 13px;
		}
		.pantry-edit-button,
		.pantry-done-button,
		.pantry-cancel-button {
			min-width: 44px;
			min-height: 44px;
			padding: 8px 10px;
		}
		.pantry-remove-button {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
		.pantry-edit-header {
			align-items: stretch;
		}
		.pantry-edit-name-wrap {
			flex-basis: 100%;
		}
		.pantry-edit-actions {
			margin-left: 0;
			justify-content: flex-end;
			width: 100%;
		}
		.pantry-name-input {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
		}
		.pantry-edit-fields {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 8px 10px;
		}
		.pantry-field input {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
		}
	}
	@media (pointer: coarse) {
		.pantry-search input {
			font-size: 16px;
		}
		.pantry-step-button {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
		.pantry-stock-toggle {
			min-width: 44px;
			min-height: 44px;
			padding: 8px 12px;
		}
		.use-first,
		.restock-item {
			min-height: 44px;
			min-width: 44px;
			padding: 6px 4px;
		}
		.pantry-edit-button,
		.pantry-done-button,
		.pantry-cancel-button {
			min-width: 44px;
			min-height: 44px;
			padding: 8px 10px;
		}
		.pantry-remove-button {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
		.pantry-sort-select,
		.pantry-name-input,
		.pantry-field input {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
		}
	}
	@media (forced-colors: active) {
		.pantry-section-heading :global(.pantry-section-toggle) {
			border-bottom: 1px solid CanvasText;
		}
		.pantry-section-count {
			border: 1px solid CanvasText;
		}
		.pantry-step-button,
		.pantry-stock-toggle {
			border: 1px solid ButtonText;
		}
		.pantry-stock-toggle.in-stock {
			border: 2px solid Highlight;
		}
	}
</style>

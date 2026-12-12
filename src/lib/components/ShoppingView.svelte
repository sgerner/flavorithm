<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import {
		ArrowRight,
		CalendarDays,
		Check,
		Mic,
		Plus,
		Search,
		Share2,
		ShoppingBasket,
		X
	} from '@lucide/svelte';
	import {
		busyAction,
		escapeSelectorValue,
		focusFirstMatching,
		focusHandoff,
		hasLostFocus
	} from '#lib/focus.ts';
	import {
		createLabelDisambiguator,
		prefixSafeLabel,
		shoppingNoteLabels,
		shoppingRowLabels,
		type ShoppingNoteLabels,
		type ShoppingRowLabels
	} from '#lib/aria-labels.ts';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import {
		countRemainingShoppingItems,
		createShoppingAttributionIndex,
		deleteShoppingItem,
		deriveMealPlanScopeBarState,
		deriveShoppingItemAttribution,
		filterShoppingItems,
		listShoppingStores,
		MAX_SHOPPING_RANGE_DAYS,
		MAX_SHOPPING_STORE_LENGTH,
		normalizeShoppingItem,
		normalizeShoppingStore,
		revertShoppingItem,
		resolveShoppingFilter,
		resolveShoppingStoreFilter,
		restoreShoppingItem,
		setShoppingItemChecked,
		sortShoppingItems,
		UNASSIGNED_SHOPPING_STORE,
		validateShoppingDateRange,
		type MealPlanScopeBarState,
		type ShoppingDishLink,
		type ShoppingFilter,
		type ShoppingItemAttribution,
		type ShoppingItemSnapshot,
		type ShoppingSort,
		type ShoppingSourceScopeOption,
		type ShoppingStoreOption
	} from '#lib/kitchen-workflows.ts';
	import {
		activeOptionId,
		addQuickShoppingItems,
		buildShoppingQuickAddIndex,
		clearShoppingItemNote,
		commitShoppingDraft,
		commitShoppingNoteDraft,
		formatPinnedQuickAddNotice,
		rankShoppingQuickAddSuggestions,
		resolveNextSurvivingRowId,
		SHOPPING_SORT_OPTIONS,
		shoppingFocusSelectors,
		shoppingProgressPercent,
		shoppingSourceLabel,
		stepPickerActive,
		switchShoppingDraft,
		switchShoppingNoteDraft,
		type ShoppingDraftWithId,
		type ShoppingNoteDraft,
		type ShoppingQuickAddSelection,
		type ShoppingQuickAddSuggestion
	} from '#lib/list-editors.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
	import { maxPlannerShoppingEndDate, plannerShoppingRangeInvalidFields } from '#lib/planner.ts';
	import type { AppState } from '#lib/types.ts';

	let {
		kitchen = $bindable<AppState>(),
		shoppingFilter = $bindable<ShoppingFilter>('all'),
		shoppingQuery = $bindable(''),
		shoppingSort = $bindable<ShoppingSort>('unpurchased-first'),
		pinnedShoppingRow = $bindable<{ id: string; index: number } | null>(null),
		recentlyAddedShoppingIds = $bindable<string[]>([]),
		shoppingText = $bindable(''),
		shoppingVoiceInput = $bindable(false),
		shoppingMicButton = $bindable<HTMLButtonElement | undefined>(undefined),
		editingShoppingId = $bindable(''),
		editingShoppingDraft = $bindable<ShoppingDraftWithId | null>(null),
		editingShoppingSnapshot = $bindable<ShoppingItemSnapshot | null>(null),
		editingShoppingNoteId = $bindable(''),
		editingShoppingNoteDraft = $bindable<ShoppingNoteDraft | null>(null),
		editingShoppingNoteSnapshot = $bindable<ShoppingItemSnapshot | null>(null),
		shoppingSourceFilter = $bindable('all'),
		shoppingStoreFilter = $bindable('all'),
		quickAddStore = $bindable(''),
		sourceOptions = [],
		activeSourceOption,
		storeOptions,
		activeStoreOption,
		rowLabels: rowLabelsInput,
		noteLabels: noteLabelsInput,
		visibleShoppingRows,
		scopedShoppingItems,
		scopedRemainingCount: scopedRemainingCountInput,
		scopedCheckedCount: scopedCheckedCountInput,
		checkedCount: checkedCountInput,
		scanBusy = false,
		voiceBusy,
		showVoiceBanner = false,
		voiceSession,
		commitInlineEdits,
		notify,
		onAnnounceFilter,
		onExportList,
		onDictateShopping,
		onMovePurchasedToPantry,
		onBrowseRecipes,
		onAddQuickItem,
		onShoppingInput,
		onRemoveItem,
		onStartEdit,
		onFinishEdit,
		onCancelEdit,
		onStartEditNote,
		onFinishEditNote,
		onClearNote,
		onCancelEditNote,
		onSelectSource,
		onSelectStore,
		onClearScope,
		onOpenAttributionRecipe,
		scopeBar: scopeBarInput,
		scopeRangeOpen = false,
		scopeRangeStart = $bindable(''),
		scopeRangeEnd = $bindable(''),
		scopeRangeError = '',
		scopeRangeMealCount = 0,
		scopeRangeToggleEl = $bindable<HTMLButtonElement | undefined>(undefined),
		scopeRangeFormEl = $bindable<HTMLFormElement | undefined>(undefined),
		activeScopePreset = '',
		onToggleScopePicker,
		onCloseScopePicker,
		onApplyScopePreset,
		onScopeDateInput,
		onSubmitScopeRange,
		onExpandScopeRange
	}: {
		kitchen: AppState;
		shoppingFilter?: ShoppingFilter;
		shoppingQuery?: string;
		shoppingSort?: ShoppingSort;
		pinnedShoppingRow?: { id: string; index: number } | null;
		recentlyAddedShoppingIds?: string[];
		shoppingText?: string;
		shoppingVoiceInput?: boolean;
		shoppingMicButton?: HTMLButtonElement | undefined;
		editingShoppingId?: string;
		editingShoppingDraft?: ShoppingDraftWithId | null;
		editingShoppingSnapshot?: ShoppingItemSnapshot | null;
		editingShoppingNoteId?: string;
		editingShoppingNoteDraft?: ShoppingNoteDraft | null;
		editingShoppingNoteSnapshot?: ShoppingItemSnapshot | null;
		shoppingSourceFilter?: string;
		shoppingStoreFilter?: string;
		quickAddStore?: string;
		sourceOptions?: ShoppingSourceScopeOption[];
		activeSourceOption?: ShoppingSourceScopeOption;
		storeOptions?: ShoppingStoreOption[];
		activeStoreOption?: ShoppingStoreOption;
		rowLabels?: ReadonlyMap<string, ShoppingRowLabels>;
		noteLabels?: ReadonlyMap<string, ShoppingNoteLabels>;
		visibleShoppingRows?: Array<{
			item: AppState['shopping'][number];
			attribution: ShoppingItemAttribution;
			dishes: Array<ShoppingDishLink & { ariaLabel: string }>;
		}>;
		scopedShoppingItems?: AppState['shopping'];
		scopedRemainingCount?: number;
		scopedCheckedCount?: number;
		checkedCount?: number;
		scanBusy?: boolean;
		voiceBusy: boolean;
		showVoiceBanner?: boolean;
		voiceSession?: Snippet;
		commitInlineEdits: () => void;
		notify: (message: string, undo?: () => void) => void;
		onAnnounceFilter?: (debounced?: boolean) => void;
		onExportList: () => void;
		onDictateShopping: () => void;
		onMovePurchasedToPantry: (selectedIds?: string[]) => void;
		onBrowseRecipes: () => void;
		onAddQuickItem?: (selection?: ShoppingQuickAddSelection) => void;
		onShoppingInput?: (value: string) => void;
		onRemoveItem?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onStartEdit?: (
			item: AppState['shopping'][number],
			field?: 'name' | 'quantity' | 'unit' | 'store'
		) => void | Promise<void>;
		onFinishEdit?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onCancelEdit?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onStartEditNote?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onFinishEditNote?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onClearNote?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onCancelEditNote?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onSelectSource?: (sourceKey: string) => void;
		onSelectStore?: (storeKey: string) => void;
		onClearScope?: () => void;
		onOpenAttributionRecipe?: (dish: ShoppingDishLink) => void;
		scopeBar?: MealPlanScopeBarState;
		scopeRangeOpen?: boolean;
		scopeRangeStart?: string;
		scopeRangeEnd?: string;
		scopeRangeError?: string;
		scopeRangeMealCount?: number;
		scopeRangeToggleEl?: HTMLButtonElement | undefined;
		scopeRangeFormEl?: HTMLFormElement | undefined;
		activeScopePreset?: '' | 'upcoming' | 'next7' | 'visibleWeek';
		onToggleScopePicker?: () => void;
		onCloseScopePicker?: (restoreFocus?: boolean) => void;
		onApplyScopePreset?: (preset: 'upcoming' | 'next7' | 'visibleWeek') => void;
		onScopeDateInput?: () => void;
		onSubmitScopeRange?: (event?: SubmitEvent) => void;
		onExpandScopeRange?: () => void;
	} = $props();

	let remainingShoppingCount = $derived(countRemainingShoppingItems(kitchen.shopping));
	let checkedCount = $derived(
		checkedCountInput ?? kitchen.shopping.length - remainingShoppingCount
	);
	let resolvedStoreOptions = $derived(storeOptions ?? listShoppingStores(kitchen.shopping));
	let resolvedActiveStoreOption = $derived(
		activeStoreOption ??
			resolvedStoreOptions.find((option) => option.key === shoppingStoreFilter) ??
			resolvedStoreOptions[0]
	);
	let storeSuggestions = $derived(
		resolvedStoreOptions
			.filter((option) => option.key !== 'all' && option.key !== UNASSIGNED_SHOPPING_STORE)
			.map((option) => option.label)
	);
	let storeScopedItems = $derived(
		filterShoppingItems(kitchen.shopping, 'all', 'all', { storeFilter: shoppingStoreFilter })
	);
	let storeScopedRemainingCount = $derived(countRemainingShoppingItems(storeScopedItems));
	let storeScopedCheckedCount = $derived(storeScopedItems.length - storeScopedRemainingCount);
	let progressTotalCount = $derived(
		shoppingStoreFilter !== 'all' ? storeScopedItems.length : kitchen.shopping.length
	);
	let progressCheckedCount = $derived(
		shoppingStoreFilter !== 'all' ? storeScopedCheckedCount : checkedCount
	);
	let scopedItems = $derived(
		scopedShoppingItems ??
			filterShoppingItems(kitchen.shopping, 'all', shoppingSourceFilter, {
				storeFilter: shoppingStoreFilter
			})
	);
	let scopedRemainingCount = $derived(
		scopedRemainingCountInput ?? countRemainingShoppingItems(scopedItems)
	);
	let scopedCheckedCount = $derived(
		scopedCheckedCountInput ?? scopedItems.length - scopedRemainingCount
	);
	let recipesById = $derived(new Map(kitchen.recipes.map((recipe) => [recipe.id, recipe])));
	let attributionIndex = $derived(
		createShoppingAttributionIndex(kitchen.shopping, recipesById, kitchen.meals)
	);
	let activePinnedIds = $derived([editingShoppingId, editingShoppingNoteId].filter(Boolean));
	let hasShoppingQuery = $derived(shoppingQuery.trim().length > 0);
	let hasAdditionalShoppingFilters = $derived(
		shoppingFilter !== 'all' || shoppingSourceFilter !== 'all' || shoppingStoreFilter !== 'all'
	);
	let activeShoppingFilterSummary = $derived.by(() => {
		const parts: string[] = [];
		const trimmed = shoppingQuery.trim();
		if (trimmed) parts.push(`search "${trimmed}"`);
		if (shoppingFilter === 'unpurchased') parts.push('Hide purchased');
		if (shoppingStoreFilter !== 'all' && resolvedActiveStoreOption) {
			parts.push(resolvedActiveStoreOption.label);
		}
		if (shoppingSourceFilter !== 'all') {
			parts.push(activeSourceOption?.shortLabel || shoppingSourceLabel(shoppingSourceFilter));
		}
		return parts;
	});
	let computedVisibleShopping = $derived(
		sortShoppingItems(
			filterShoppingItems(kitchen.shopping, shoppingFilter, shoppingSourceFilter, {
				query: shoppingQuery,
				storeFilter: shoppingStoreFilter,
				recipesById,
				meals: kitchen.meals,
				attributionIndex,
				pinnedIds: activePinnedIds,
				alwaysVisibleIds: recentlyAddedShoppingIds
			}),
			shoppingSort,
			{ pinnedRow: pinnedShoppingRow }
		)
	);
	let visibleShopping = $derived(
		visibleShoppingRows ? visibleShoppingRows.map((row) => row.item) : computedVisibleShopping
	);
	let showShoppingComplete = $derived(
		kitchen.shopping.length > 0 &&
			!visibleShopping.length &&
			!hasShoppingQuery &&
			scopedItems.length > 0 &&
			scopedRemainingCount === 0
	);
	let visibleCheckedItems = $derived(visibleShopping.filter((item) => item.checked));
	let activeScopeSummaryLabel = $derived.by(() => {
		const storeLabel =
			shoppingStoreFilter !== 'all' ? resolvedActiveStoreOption?.label || shoppingStoreFilter : '';
		const sourceLabel =
			shoppingSourceFilter !== 'all'
				? activeSourceOption?.shortLabel || shoppingSourceLabel(shoppingSourceFilter)
				: '';
		return storeLabel && sourceLabel ? `${storeLabel} · ${sourceLabel}` : storeLabel || sourceLabel;
	});
	let transferPlan = $derived.by(() => {
		const storeLabel =
			shoppingStoreFilter !== 'all' ? resolvedActiveStoreOption?.label || shoppingStoreFilter : '';
		const scopeLabel = activeScopeSummaryLabel;
		if (visibleCheckedItems.length > 0) {
			const count = visibleCheckedItems.length;
			const noun = count === 1 ? 'item' : 'items';
			if (hasShoppingQuery) {
				return {
					count,
					selectedIds: visibleCheckedItems.map((item) => item.id),
					label: `Put ${count} matching purchased ${noun} in my pantry`
				};
			}
			if (scopeLabel) {
				return {
					count,
					selectedIds: visibleCheckedItems.map((item) => item.id),
					label: `Put ${count} purchased ${noun} from ${scopeLabel} in my pantry`
				};
			}
			return {
				count,
				selectedIds: undefined,
				label: `Put ${count} purchased ${noun} in my pantry`
			};
		}
		if (shoppingStoreFilter !== 'all') {
			if (!hasShoppingQuery && scopedCheckedCount > 0) {
				const count = scopedCheckedCount;
				const noun = count === 1 ? 'item' : 'items';
				return {
					count,
					selectedIds: scopedItems.filter((item) => item.checked).map((item) => item.id),
					label: `Put ${count} purchased ${noun} from ${scopeLabel} in my pantry`
				};
			}
			return {
				count: 0,
				selectedIds: [] as string[],
				label: `Put purchased items from ${storeLabel} in my pantry`
			};
		}
		if (checkedCount > 0) {
			if (!hasShoppingQuery && shoppingSourceFilter !== 'all' && scopedCheckedCount > 0) {
				const count = scopedCheckedCount;
				const noun = count === 1 ? 'item' : 'items';
				return {
					count,
					selectedIds: scopedItems.filter((item) => item.checked).map((item) => item.id),
					label: `Put ${count} purchased ${noun} from ${scopeLabel} in my pantry`
				};
			}
			const count = checkedCount;
			const noun = count === 1 ? 'item' : 'items';
			if (hasShoppingQuery || shoppingSourceFilter !== 'all') {
				return {
					count,
					selectedIds: undefined,
					label: `Put all ${count} purchased ${noun} in my pantry`
				};
			}
			return {
				count,
				selectedIds: undefined,
				label: `Put ${count} purchased ${noun} in my pantry`
			};
		}
		return {
			count: 0,
			selectedIds: undefined,
			label: 'Put purchased items in my pantry'
		};
	});
	let visibleRows = $derived.by(() => {
		if (visibleShoppingRows) return visibleShoppingRows;
		const nextDishLabel = createLabelDisambiguator();
		return computedVisibleShopping.map((item) => {
			const attribution = deriveShoppingItemAttribution(
				item,
				recipesById,
				kitchen.meals,
				attributionIndex
			);
			const isEditing = editingShoppingId === item.id && editingShoppingDraft?.id === item.id;
			const dishes = isEditing
				? []
				: attribution.dishes.map((dish) => ({
						...dish,
						ariaLabel: nextDishLabel(prefixSafeLabel(dish.title, undefined, `for ${item.name}`))
					}));
			return { item, attribution, dishes };
		});
	});
	let shoppingLabels = $derived(
		rowLabelsInput ??
			shoppingRowLabels(
				visibleRows.map(({ item }) => ({
					id: item.id,
					name: item.name,
					source: shoppingSourceLabel(item.sourceKey),
					quantity: formatRecipeQuantity(item.quantity),
					unit: item.unit,
					checked: item.checked,
					editing: editingShoppingId === item.id && editingShoppingDraft?.id === item.id
				}))
			)
	);
	let shoppingNoteLabelMap = $derived(
		noteLabelsInput ??
			shoppingNoteLabels(
				visibleRows.map(({ item }) => ({
					id: item.id,
					name: item.name,
					source: shoppingSourceLabel(item.sourceKey),
					quantity: formatRecipeQuantity(item.quantity),
					unit: item.unit,
					checked: item.checked,
					hasNote: Boolean(item.note),
					editing: editingShoppingId === item.id && editingShoppingDraft?.id === item.id,
					editingNote: editingShoppingNoteId === item.id && editingShoppingNoteDraft?.id === item.id
				}))
			)
	);
	let progressPercent = $derived(shoppingProgressPercent(progressCheckedCount, progressTotalCount));
	let scopeBar = $derived(
		scopeBarInput ?? deriveMealPlanScopeBarState(kitchen.shopping, kitchen.meals ?? [], '')
	);
	let showScopeBar = $derived(
		Boolean(
			scopeBar.activeScope ||
			scopeBar.upcomingMealCount > 0 ||
			scopeRangeOpen ||
			onToggleScopePicker
		)
	);
	let scopeRangeCheck = $derived(
		scopeRangeStart || scopeRangeEnd
			? validateShoppingDateRange(scopeRangeStart, scopeRangeEnd)
			: null
	);
	let scopeRangeInvalid = $derived(
		Boolean(scopeRangeError || (scopeRangeCheck && !scopeRangeCheck.ok))
	);
	let scopeRangeFieldErrors = $derived(
		plannerShoppingRangeInvalidFields(scopeRangeStart, scopeRangeEnd, Boolean(scopeRangeError))
	);
	let scopeRangeEndMax = $derived(maxPlannerShoppingEndDate(scopeRangeStart));

	function selectSource(sourceKey: string) {
		if (sourceKey !== shoppingSourceFilter && recentlyAddedShoppingIds.length > 0) {
			recentlyAddedShoppingIds = [];
		}
		if (onSelectSource) onSelectSource(sourceKey);
		else shoppingSourceFilter = sourceKey;
	}

	function selectStore(storeKey: string) {
		const resolved = resolveShoppingStoreFilter(kitchen.shopping, storeKey);
		if (resolved !== shoppingStoreFilter && recentlyAddedShoppingIds.length > 0) {
			recentlyAddedShoppingIds = [];
		}
		if (onSelectStore) {
			onSelectStore(resolved);
		} else {
			shoppingStoreFilter = resolved;
			if (resolved === 'all' || resolved === UNASSIGNED_SHOPPING_STORE) {
				quickAddStore = '';
			} else {
				const match = resolvedStoreOptions.find((option) => option.key === resolved);
				quickAddStore = match?.label ?? '';
			}
			onAnnounceFilter?.();
		}
	}

	function resetShoppingFilters() {
		shoppingQuery = '';
		shoppingFilter = 'all';
		shoppingSourceFilter = 'all';
		shoppingStoreFilter = 'all';
		quickAddStore = '';
		recentlyAddedShoppingIds = [];
	}

	function clearSourceScope() {
		if (onClearScope) onClearScope();
	}

	function openAttributionRecipe(dish: ShoppingDishLink) {
		if (onOpenAttributionRecipe) onOpenAttributionRecipe(dish);
	}

	function applyShoppingEdit(item: AppState['shopping'][number]) {
		normalizeShoppingItem(item, editingShoppingDraft?.id === item.id ? editingShoppingDraft : null);
	}

	function clearEditingShoppingState() {
		editingShoppingId = '';
		editingShoppingDraft = null;
		editingShoppingSnapshot = null;
		if (!editingShoppingNoteId) pinnedShoppingRow = null;
	}

	function applyShoppingNoteEdit(item: AppState['shopping'][number]) {
		commitShoppingNoteDraft(kitchen.shopping, item.id, editingShoppingNoteDraft);
	}

	function clearEditingShoppingNoteState() {
		editingShoppingNoteId = '';
		editingShoppingNoteDraft = null;
		editingShoppingNoteSnapshot = null;
		if (!editingShoppingId) pinnedShoppingRow = null;
	}

	function capturePinnedShoppingRow(itemId: string) {
		if (pinnedShoppingRow?.id === itemId) return;
		const index = visibleShopping.findIndex((entry) => entry.id === itemId);
		pinnedShoppingRow = index >= 0 ? { id: itemId, index } : null;
	}

	function computeSurvivingShoppingIds(): string[] {
		const pinnedIds = [editingShoppingId, editingShoppingNoteId].filter(Boolean);
		const filtered = filterShoppingItems(kitchen.shopping, shoppingFilter, shoppingSourceFilter, {
			query: shoppingQuery,
			storeFilter: shoppingStoreFilter,
			recipesById,
			meals: kitchen.meals,
			attributionIndex,
			pinnedIds,
			alwaysVisibleIds: recentlyAddedShoppingIds
		});
		return sortShoppingItems(filtered, shoppingSort, { pinnedRow: pinnedShoppingRow }).map(
			(entry) => entry.id
		);
	}

	function activeFocusDoc() {
		return typeof document !== 'undefined' ? document : null;
	}

	async function startEditingShoppingItem(
		item: AppState['shopping'][number],
		field: 'name' | 'quantity' | 'unit' | 'store' = 'quantity'
	) {
		if (onStartEdit) {
			await onStartEdit(item, field);
			return;
		}
		capturePinnedShoppingRow(item.id);
		if (editingShoppingNoteId) {
			commitShoppingNoteDraft(kitchen.shopping, editingShoppingNoteId, editingShoppingNoteDraft);
			editingShoppingNoteId = '';
			editingShoppingNoteDraft = null;
			editingShoppingNoteSnapshot = null;
		}
		const switched = switchShoppingDraft(
			kitchen.shopping,
			editingShoppingId,
			editingShoppingDraft,
			item
		);
		editingShoppingSnapshot = switched.snapshot;
		editingShoppingId = switched.id;
		editingShoppingDraft = switched.draft;
		await tick();
		focusFirstMatching(
			[`[data-shopping-${field}="${escapeSelectorValue(item.id)}"]`],
			activeFocusDoc()
		);
	}

	async function startEditingShoppingNote(item: AppState['shopping'][number]) {
		if (onStartEditNote) {
			await onStartEditNote(item);
			return;
		}
		capturePinnedShoppingRow(item.id);
		if (editingShoppingId) {
			commitShoppingDraft(kitchen.shopping, editingShoppingId, editingShoppingDraft);
			editingShoppingId = '';
			editingShoppingDraft = null;
			editingShoppingSnapshot = null;
		}
		const switched = switchShoppingNoteDraft(
			kitchen.shopping,
			editingShoppingNoteId,
			editingShoppingNoteDraft,
			item
		);
		editingShoppingNoteSnapshot = switched.snapshot;
		editingShoppingNoteId = switched.id;
		editingShoppingNoteDraft = switched.draft;
		await tick();
		focusFirstMatching(
			[`[data-shopping-note="${escapeSelectorValue(item.id)}"]`],
			activeFocusDoc()
		);
	}

	async function finishEditingShoppingNote(item: AppState['shopping'][number]) {
		if (onFinishEditNote) {
			await onFinishEditNote(item);
			return;
		}
		const id = item.id;
		applyShoppingNoteEdit(item);
		clearEditingShoppingNoteState();
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'note'), activeFocusDoc());
	}

	async function clearShoppingNote(item: AppState['shopping'][number]) {
		if (onClearNote) {
			await onClearNote(item);
			return;
		}
		const id = item.id;
		const previousNote = (
			(editingShoppingNoteId === id ? editingShoppingNoteSnapshot?.note : undefined) ??
			item.note ??
			''
		).trim();
		const cleared = clearShoppingItemNote(kitchen.shopping, id);
		clearEditingShoppingNoteState();
		if (cleared && previousNote) {
			notify(`Note cleared for ${item.name}.`, () => {
				const current = kitchen.shopping.find((entry) => entry.id === id);
				if (!current) return;
				if (editingShoppingNoteId === id) clearEditingShoppingNoteState();
				normalizeShoppingItem(current, {
					name: current.name,
					quantity: current.quantity,
					unit: current.unit,
					note: previousNote
				});
			});
		}
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'note'), activeFocusDoc());
	}

	async function cancelEditingShoppingNote(item: AppState['shopping'][number]) {
		if (onCancelEditNote) {
			await onCancelEditNote(item);
			return;
		}
		const id = editingShoppingNoteId;
		if (id !== item.id) return;
		if (editingShoppingNoteSnapshot) revertShoppingItem(item, editingShoppingNoteSnapshot);
		clearEditingShoppingNoteState();
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'note'), activeFocusDoc());
	}

	async function finishEditingShoppingItem(item: AppState['shopping'][number]) {
		if (onFinishEdit) {
			await onFinishEdit(item);
			return;
		}
		const id = item.id;
		applyShoppingEdit(item);
		clearEditingShoppingState();
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'edit'), activeFocusDoc());
	}

	async function cancelEditingShoppingItem(item: AppState['shopping'][number]) {
		if (onCancelEdit) {
			await onCancelEdit(item);
			return;
		}
		const id = editingShoppingId;
		if (id !== item.id) return;
		if (editingShoppingSnapshot) revertShoppingItem(item, editingShoppingSnapshot);
		clearEditingShoppingState();
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'edit'), activeFocusDoc());
	}

	async function toggleShoppingItemChecked(item: AppState['shopping'][number]) {
		const previousIds = visibleShopping.map((entry) => entry.id);
		const nextChecked = !item.checked;
		const willUnmount = shoppingFilter === 'unpurchased' && nextChecked;
		setShoppingItemChecked(item, nextChecked);
		if (willUnmount && recentlyAddedShoppingIds.includes(item.id)) {
			recentlyAddedShoppingIds = recentlyAddedShoppingIds.filter((id) => id !== item.id);
		}
		if (willUnmount && editingShoppingId === item.id) {
			applyShoppingEdit(item);
			clearEditingShoppingState();
		}
		if (willUnmount && editingShoppingNoteId === item.id) {
			applyShoppingNoteEdit(item);
			clearEditingShoppingNoteState();
		}
		if (!willUnmount) return;
		const survivingIds = computeSurvivingShoppingIds();
		const nextRowId = resolveNextSurvivingRowId(previousIds, item.id, survivingIds);
		await tick();
		focusFirstMatching(shoppingFocusSelectors(nextRowId, 'check'), activeFocusDoc());
	}

	async function removeShoppingItem(item: AppState['shopping'][number]) {
		if (onRemoveItem) {
			await onRemoveItem(item);
			return;
		}
		const previousIds = visibleShopping.map((entry) => entry.id);
		if (editingShoppingId === item.id) clearEditingShoppingState();
		if (editingShoppingNoteId === item.id) clearEditingShoppingNoteState();
		if (recentlyAddedShoppingIds.includes(item.id)) {
			recentlyAddedShoppingIds = recentlyAddedShoppingIds.filter((id) => id !== item.id);
		}
		const removed = structuredClone($state.snapshot(item));
		kitchen.shopping = deleteShoppingItem(kitchen, removed.id);
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		if (
			editingShoppingNoteId &&
			!kitchen.shopping.some((entry) => entry.id === editingShoppingNoteId)
		)
			clearEditingShoppingNoteState();
		shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		shoppingStoreFilter = resolveShoppingStoreFilter(kitchen.shopping, shoppingStoreFilter);
		if (kitchen.shopping.length === 0 && shoppingQuery) shoppingQuery = '';
		notify(`${item.name} removed.`, () => {
			if (editingShoppingId === removed.id) clearEditingShoppingState();
			if (editingShoppingNoteId === removed.id) clearEditingShoppingNoteState();
			kitchen.shopping = restoreShoppingItem(kitchen, removed);
			if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
				clearEditingShoppingState();
			if (
				editingShoppingNoteId &&
				!kitchen.shopping.some((entry) => entry.id === editingShoppingNoteId)
			)
				clearEditingShoppingNoteState();
			shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
			shoppingStoreFilter = resolveShoppingStoreFilter(kitchen.shopping, shoppingStoreFilter);
		});
		const survivingIds = computeSurvivingShoppingIds();
		const nextRowId = resolveNextSurvivingRowId(previousIds, removed.id, survivingIds);
		await tick();
		focusFirstMatching(shoppingFocusSelectors(nextRowId, 'remove'), activeFocusDoc());
	}

	const quickAddComboboxId = $props.id();
	let quickAddListEl = $state<HTMLDivElement>();
	let quickAddOpen = $state(false);
	let activeSuggestionIndex = $state(-1);
	let quickAddIndex = $derived(buildShoppingQuickAddIndex(kitchen));
	let quickAddSuggestions = $derived(
		rankShoppingQuickAddSuggestions(quickAddIndex, shoppingText, 5)
	);
	let trimmedQuickAddText = $derived(shoppingText.trim());
	let showAddNewFallback = $derived(
		trimmedQuickAddText.length > 0 &&
			quickAddSuggestions.length > 0 &&
			!quickAddSuggestions.some(
				(item) =>
					item.nameLower === trimmedQuickAddText.toLowerCase() ||
					item.quickAddText.toLowerCase() === trimmedQuickAddText.toLowerCase()
			)
	);
	let showQuickAddSuggestions = $derived(
		quickAddOpen && !voiceBusy && quickAddSuggestions.length > 0
	);
	let quickAddComboboxOptions = $derived([
		...quickAddSuggestions.map((item) => ({ id: item.id, label: item.name })),
		...(showAddNewFallback ? [{ id: '__quick-add-new__', label: trimmedQuickAddText }] : [])
	]);

	$effect(() => {
		if (voiceBusy) {
			quickAddOpen = false;
			activeSuggestionIndex = -1;
		}
	});

	function closeQuickAddSuggestions() {
		quickAddOpen = false;
		activeSuggestionIndex = -1;
	}

	function selectQuickAddSuggestion(suggestion: ShoppingQuickAddSuggestion) {
		closeQuickAddSuggestions();
		shoppingText = suggestion.quickAddText;
		addShoppingQuickItem({
			name: suggestion.name,
			quantity: suggestion.quantity,
			unit: suggestion.unit,
			category: suggestion.category
		});
	}

	async function handleQuickAddKeydown(event: KeyboardEvent) {
		if (voiceBusy) return;
		if (event.key === 'Escape') {
			if (!showQuickAddSuggestions) return;
			event.preventDefault();
			event.stopPropagation();
			closeQuickAddSuggestions();
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			if (!quickAddSuggestions.length) return;
			event.preventDefault();
			quickAddOpen = true;
			activeSuggestionIndex = stepPickerActive(
				quickAddComboboxOptions,
				activeSuggestionIndex,
				event.key
			);
			if (activeSuggestionIndex < 0) return;
			await tick();
			quickAddListEl
				?.querySelector(
					`#${escapeSelectorValue(`${quickAddComboboxId}-option-${activeSuggestionIndex}`)}`
				)
				?.scrollIntoView({ block: 'nearest' });
			return;
		}
		if (event.key === 'Enter' && showQuickAddSuggestions && activeSuggestionIndex >= 0) {
			event.preventDefault();
			if (activeSuggestionIndex < quickAddSuggestions.length) {
				selectQuickAddSuggestion(quickAddSuggestions[activeSuggestionIndex]);
			} else {
				closeQuickAddSuggestions();
				addShoppingQuickItem();
			}
		}
	}

	function addShoppingQuickItem(selection?: ShoppingQuickAddSelection) {
		closeQuickAddSuggestions();
		if (onAddQuickItem) {
			onAddQuickItem(selection);
			return;
		}
		const normalizedStore = normalizeShoppingStore(quickAddStore);
		const result = addQuickShoppingItems(
			kitchen.shopping,
			shoppingText,
			shoppingVoiceInput,
			selection,
			normalizedStore
		);
		if (result.cleared) {
			shoppingText = '';
			shoppingVoiceInput = false;
		}
		if (result.addedIds.length > 0) {
			const addedIdSet = new Set(result.addedIds);
			const addedItems = kitchen.shopping.filter((entry) => addedIdSet.has(entry.id));
			const visibleAddedIds = new Set(
				filterShoppingItems(addedItems, shoppingFilter, shoppingSourceFilter, {
					query: shoppingQuery,
					storeFilter: shoppingStoreFilter,
					recipesById,
					meals: kitchen.meals,
					attributionIndex
				}).map((entry) => entry.id)
			);
			const hiddenAdded = addedItems.filter((entry) => !visibleAddedIds.has(entry.id));
			if (hiddenAdded.length > 0) {
				const mergedPinned = new Set(recentlyAddedShoppingIds);
				for (const entry of hiddenAdded) mergedPinned.add(entry.id);
				recentlyAddedShoppingIds = [...mergedPinned];
				const sourceLabel =
					shoppingSourceFilter !== 'all'
						? activeSourceOption?.shortLabel || shoppingSourceLabel(shoppingSourceFilter)
						: undefined;
				const storeLabel =
					shoppingStoreFilter !== 'all' ? resolvedActiveStoreOption?.label : undefined;
				notify(
					formatPinnedQuickAddNotice(hiddenAdded, {
						query: shoppingQuery,
						sourceLabel,
						storeLabel,
						capped: Boolean(result.notice)
					})
				);
				return;
			}
		}
		if (result.notice) notify(result.notice);
	}

	async function handleMovePurchased() {
		commitInlineEdits();
		onMovePurchasedToPantry(transferPlan.selectedIds);
		await tick();
		const doc = activeFocusDoc();
		if (hasLostFocus(doc)) {
			const survivingIds = computeSurvivingShoppingIds();
			focusFirstMatching(shoppingFocusSelectors(survivingIds[0] ?? null, 'check'), doc);
		}
	}
</script>

{#snippet shoppingTransferButton(transfer = false, complete = false)}
	<button
		class="text-button"
		class:shopping-transfer={transfer}
		data-shopping-complete-transfer={complete ? '' : undefined}
		use:focusHandoff={{
			target: '.empty-state button',
			fallback: '.inline-add input'
		}}
		onclick={() => void handleMovePurchased()}>{transferPlan.label} <ArrowRight size={16} /></button
	>
{/snippet}

<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
	<div>
		<h1>Shopping list<span class="heading-spark" aria-hidden="true">✴</span></h1>
		<p>
			Generated rows show their recipe or meal-plan source. Edited rows stay pinned while a need
			remains, and deleted rows stay dismissed until that list is rebuilt.
		</p>
	</div>
	<button class="secondary" disabled={!visibleShopping.length} onclick={onExportList}
		><Share2 size={17} /> Share list</button
	>
</section>
<div class="shopping-layout" class:has-store-rail={kitchen.shopping.length > 0}>
	{#if kitchen.shopping.length > 0}
		<aside class="shopping-store-rail" aria-label="Store filters">
			<div class="shopping-store-rail-header">Stores</div>
			<ul class="shopping-store-list">
				{#each resolvedStoreOptions as option (option.key)}
					<li>
						<button
							type="button"
							class="shopping-store-item"
							class:active={shoppingStoreFilter === option.key}
							aria-current={shoppingStoreFilter === option.key ? 'true' : undefined}
							data-shopping-store-option={option.key}
							onclick={() => selectStore(option.key)}
						>
							<span class="shopping-store-name">{option.label}</span>
							<span class="shopping-store-count">{option.count}</span>
						</button>
					</li>
				{/each}
			</ul>
		</aside>
	{/if}
	<div class="shopping-main">
		{#if kitchen.shopping.length}
			<div class="section-line">
				<h2>Items to buy</h2>
				<span class="muted">{progressCheckedCount} of {progressTotalCount} purchased</span>
			</div>
			<div
				class="shopping-progress"
				role="progressbar"
				aria-label="Shopping progress"
				aria-valuemin={0}
				aria-valuemax={progressTotalCount}
				aria-valuenow={progressCheckedCount}
			>
				<span style={`width:${progressPercent}%`}></span>
			</div>
			<div class="shopping-search-bar">
				<div class="search-box shopping-search" class:has-clear={shoppingQuery.length > 0}>
					<Search size={17} aria-hidden="true" /><input
						type="search"
						aria-label="Search shopping list"
						placeholder="Search shopping list"
						bind:value={shoppingQuery}
						oninput={() => {
							if (recentlyAddedShoppingIds.length > 0) recentlyAddedShoppingIds = [];
							onAnnounceFilter?.(true);
						}}
					/>{#if shoppingQuery}<button
							type="button"
							class="search-clear"
							aria-label="Clear search"
							use:focusHandoff={{ within: '.search-box', target: 'input' }}
							onclick={() => {
								shoppingQuery = '';
								if (recentlyAddedShoppingIds.length > 0) recentlyAddedShoppingIds = [];
								onAnnounceFilter?.();
							}}><X size={16} aria-hidden="true" /></button
						>{/if}
				</div>
				<div class="shopping-sort">
					<label class="shopping-sort-label" for="shopping-sort-select">Sort by</label><select
						id="shopping-sort-select"
						class="shopping-sort-select"
						bind:value={shoppingSort}
						onchange={() => onAnnounceFilter?.()}
					>
						{#each SHOPPING_SORT_OPTIONS as option (option.id)}<option value={option.id}
								>{option.label}</option
							>{/each}
					</select>
				</div>
			</div>
			<div class="shopping-filter-bar">
				<div class="shopping-filters" role="group" aria-label="Filter shopping list">
					{#each [{ id: 'all' as const, label: 'Show all', count: scopedItems.length }, { id: 'unpurchased' as const, label: 'Hide purchased', count: scopedRemainingCount }] as option}<button
							type="button"
							class:active={shoppingFilter === option.id}
							aria-pressed={shoppingFilter === option.id}
							onclick={() => {
								if (option.id === 'unpurchased' && editingShoppingId) {
									const active = kitchen.shopping.find((entry) => entry.id === editingShoppingId);
									if (active?.checked) {
										applyShoppingEdit(active);
										clearEditingShoppingState();
									}
								}
								if (option.id === 'unpurchased' && editingShoppingNoteId) {
									const activeNote = kitchen.shopping.find(
										(entry) => entry.id === editingShoppingNoteId
									);
									if (activeNote?.checked) {
										applyShoppingNoteEdit(activeNote);
										clearEditingShoppingNoteState();
									}
								}
								shoppingFilter = option.id;
								onAnnounceFilter?.();
							}}>{option.label}<span class="filter-count">{option.count}</span></button
						>{/each}
				</div>
				<select
					id="shopping-store-select"
					class="shopping-store-select"
					aria-label="Filter shopping list by store"
					value={shoppingStoreFilter}
					onchange={(event) => selectStore(event.currentTarget.value)}
				>
					{#each resolvedStoreOptions as option (option.key)}<option value={option.key}
							>Store: {option.label} ({option.count})</option
						>{/each}
				</select>
				{#if sourceOptions.length > 1}<div class="shopping-scope-controls">
						<select
							id="shopping-source-select"
							class="shopping-source-select"
							aria-label="Filter shopping list by source"
							value={shoppingSourceFilter}
							onchange={(event) => selectSource(event.currentTarget.value)}
						>
							{#each sourceOptions as option (option.key)}<option value={option.key}
									>{option.optionLabel}</option
								>{/each}
						</select>
						{#if activeSourceOption?.clearable}<button
								type="button"
								class="text-button shopping-clear-scope"
								disabled={!activeSourceOption.uncheckedCount}
								aria-label={`Clear scope ${activeSourceOption.shortLabel}`}
								onclick={clearSourceScope}>Clear scope</button
							>{/if}
					</div>{/if}
			</div>
		{/if}
		{#if showScopeBar}
			<div class="shopping-scope-bar" data-shopping-scope-bar>
				<span class="shopping-scope-summary">
					{#if scopeBar.activeScope}
						Meal plan · <b>{scopeBar.activeScope.dateLabel}</b>
					{:else if scopeBar.upcomingMealCount > 0}
						Meal plan · {scopeBar.upcomingMealCount} planned {scopeBar.upcomingMealCount === 1
							? 'meal'
							: 'meals'}
					{:else}
						Meal plan · No active dates
					{/if}
				</span>
				<div class="shopping-scope-bar-actions">
					{#if scopeBar.expansion && onExpandScopeRange}
						<button
							type="button"
							class="text-button shopping-scope-expand"
							data-shopping-scope-expand
							use:focusHandoff={{
								within: '.shopping-scope-bar',
								target: '.shopping-scope-picker-toggle',
								fallback: '#kitchen-content'
							}}
							onclick={() => onExpandScopeRange()}
							>Include {scopeBar.expansion.outsideMealCount}
							{scopeBar.expansion.outsideMealCount === 1 ? 'meal' : 'meals'} ({scopeBar.expansion
								.dateLabel})</button
						>
					{/if}
					{#if onToggleScopePicker}
						<button
							type="button"
							class="text-button shopping-scope-picker-toggle"
							class:active={scopeRangeOpen}
							aria-expanded={scopeRangeOpen}
							aria-controls={scopeRangeOpen ? 'shopping-scope-range' : undefined}
							bind:this={scopeRangeToggleEl}
							onclick={() => onToggleScopePicker()}><CalendarDays size={15} /> Date range</button
						>
					{/if}
				</div>
			</div>
			{#if scopeRangeOpen && onSubmitScopeRange}
				<form
					id="shopping-scope-range"
					class="shopping-range-panel shopping-scope-range-panel"
					aria-label="Meal plan shopping dates"
					bind:this={scopeRangeFormEl}
					novalidate
					onsubmit={(e) => onSubmitScopeRange(e)}
					in:revealMotion={{ y: -6, duration: 180 }}
				>
					{#if onApplyScopePreset}
						<div class="shopping-range-presets" role="group" aria-label="Quick date ranges">
							<button
								type="button"
								class:active={activeScopePreset === 'upcoming'}
								aria-pressed={activeScopePreset === 'upcoming'}
								onclick={() => onApplyScopePreset('upcoming')}>Upcoming this week</button
							>
							<button
								type="button"
								class:active={activeScopePreset === 'next7'}
								aria-pressed={activeScopePreset === 'next7'}
								onclick={() => onApplyScopePreset('next7')}>Next 7 days</button
							>
							<button
								type="button"
								class:active={activeScopePreset === 'visibleWeek'}
								aria-pressed={activeScopePreset === 'visibleWeek'}
								onclick={() => onApplyScopePreset('visibleWeek')}>Visible week</button
							>
						</div>
					{/if}
					<div class="shopping-range-fields">
						<label class="field" for="shopping-scope-start">
							<span>Start date</span>
							<input
								id="shopping-scope-start"
								type="date"
								bind:value={scopeRangeStart}
								aria-invalid={scopeRangeFieldErrors.startInvalid ? 'true' : undefined}
								aria-describedby="shopping-scope-feedback"
								oninput={() => onScopeDateInput?.()}
							/>
						</label>
						<label class="field" for="shopping-scope-end">
							<span>End date</span>
							<input
								id="shopping-scope-end"
								type="date"
								min={scopeRangeStart || undefined}
								max={scopeRangeEndMax}
								bind:value={scopeRangeEnd}
								aria-invalid={scopeRangeFieldErrors.endInvalid ? 'true' : undefined}
								aria-describedby="shopping-scope-feedback"
								oninput={() => onScopeDateInput?.()}
							/>
						</label>
						<div class="shopping-range-actions">
							<button type="submit" class="primary"><ShoppingBasket size={16} /> Update list</button
							>
							<button type="button" class="text-button" onclick={() => onCloseScopePicker?.(true)}
								>Close</button
							>
						</div>
					</div>
					<p
						id="shopping-scope-feedback"
						class={scopeRangeInvalid ? 'error' : 'shopping-range-summary'}
						role={scopeRangeError ? 'alert' : undefined}
					>
						{#if scopeRangeError}
							{scopeRangeError}
						{:else if scopeRangeCheck && !scopeRangeCheck.ok}
							{scopeRangeCheck.error}
						{:else if scopeRangeCheck?.ok}
							{scopeRangeCheck.spanDays} day{scopeRangeCheck.spanDays === 1 ? '' : 's'} selected (up to
							{MAX_SHOPPING_RANGE_DAYS} days) · {scopeRangeMealCount} planned meal{scopeRangeMealCount ===
							1
								? ''
								: 's'}
						{:else}
							Select up to {MAX_SHOPPING_RANGE_DAYS} days to combine into one pantry-adjusted shopping
							list.
						{/if}
					</p>
				</form>
			{/if}
		{/if}
		{#if showVoiceBanner && voiceSession}{@render voiceSession()}{/if}
		<form
			class="inline-add"
			onsubmit={(e) => {
				e.preventDefault();
				addShoppingQuickItem();
			}}
		>
			<Plus size={18} />
			<div class="shopping-quick-add-combobox">
				<input
					data-shopping-quick-add
					role="combobox"
					aria-autocomplete="list"
					aria-expanded={showQuickAddSuggestions}
					aria-controls={showQuickAddSuggestions ? `${quickAddComboboxId}-list` : undefined}
					aria-activedescendant={activeOptionId(
						quickAddComboboxId,
						showQuickAddSuggestions,
						voiceBusy,
						quickAddComboboxOptions,
						activeSuggestionIndex
					)}
					aria-label="Add shopping item"
					placeholder="Add shopping item…"
					maxlength="2000"
					autocomplete="off"
					bind:value={shoppingText}
					onfocus={() => {
						if (!voiceBusy) {
							quickAddOpen = true;
							activeSuggestionIndex = -1;
						}
					}}
					onclick={() => {
						if (!voiceBusy && !quickAddOpen) {
							quickAddOpen = true;
							activeSuggestionIndex = -1;
						}
					}}
					onblur={() => {
						closeQuickAddSuggestions();
					}}
					oninput={() => {
						if (!shoppingText.trim()) shoppingVoiceInput = false;
						onShoppingInput?.(shoppingText);
						if (!voiceBusy) {
							quickAddOpen = true;
							activeSuggestionIndex = -1;
						}
					}}
					onkeydown={handleQuickAddKeydown}
				/>
				{#if showQuickAddSuggestions}
					<div
						bind:this={quickAddListEl}
						id={`${quickAddComboboxId}-list`}
						class="shopping-suggestions"
						role="listbox"
						aria-label="Shopping item suggestions"
					>
						{#each quickAddSuggestions as suggestion, index (suggestion.id)}
							<button
								type="button"
								id={`${quickAddComboboxId}-option-${index}`}
								role="option"
								aria-selected={activeSuggestionIndex === index}
								tabindex="-1"
								class="shopping-suggestion-option"
								class:active={activeSuggestionIndex === index}
								onpointerdown={(event) => event.preventDefault()}
								onclick={() => selectQuickAddSuggestion(suggestion)}
							>
								<span class="shopping-suggestion-main">
									<span class="shopping-suggestion-name">{suggestion.name}</span>
									<span class="shopping-suggestion-meta">{suggestion.quantityLabel}</span>
								</span>
								<span
									class="shopping-suggestion-source"
									class:on-list={suggestion.source === 'on-list'}>{suggestion.sourceLabel}</span
								>
							</button>
						{/each}
						{#if showAddNewFallback}
							<button
								type="button"
								id={`${quickAddComboboxId}-option-${quickAddSuggestions.length}`}
								role="option"
								aria-selected={activeSuggestionIndex === quickAddSuggestions.length}
								tabindex="-1"
								class="shopping-suggestion-option shopping-suggestion-fallback"
								class:active={activeSuggestionIndex === quickAddSuggestions.length}
								onpointerdown={(event) => event.preventDefault()}
								onclick={() => {
									closeQuickAddSuggestions();
									addShoppingQuickItem();
								}}
							>
								<Plus size={15} aria-hidden="true" />
								<span class="shopping-suggestion-name">Add “{trimmedQuickAddText}” as new item</span
								>
							</button>
						{/if}
					</div>
				{/if}
			</div>
			<div class="shopping-quick-store">
				<label for="shopping-quick-store-input">Store:</label><input
					id="shopping-quick-store-input"
					data-shopping-quick-store
					type="text"
					list="shopping-store-suggestions"
					aria-label="Store for new shopping item"
					placeholder="Any store"
					maxlength={MAX_SHOPPING_STORE_LENGTH}
					bind:value={quickAddStore}
				/>
			</div>
			<button
				bind:this={shoppingMicButton}
				type="button"
				class="icon-button"
				aria-label="Dictate shopping items"
				aria-disabled={scanBusy || voiceBusy || undefined}
				use:busyAction={scanBusy || voiceBusy}
				onclick={() => {
					if (!scanBusy && !voiceBusy) {
						closeQuickAddSuggestions();
						onDictateShopping();
					}
				}}><Mic size={18} /></button
			><button type="submit" class="text-button">Add</button>
		</form>
		<datalist id="shopping-store-suggestions">
			{#each storeSuggestions as storeName (storeName)}<option value={storeName}></option>{/each}
		</datalist>
		{#each visibleRows as row (row.item.id)}{@const item = row.item}{@const labels =
				shoppingLabels.get(item.id)}{@const noteLabels = shoppingNoteLabelMap.get(
				item.id
			)}{@const isEditingNote =
				editingShoppingNoteId === item.id && editingShoppingNoteDraft?.id === item.id}
			<div
				class:checked={item.checked}
				class="shopping-row"
				role="group"
				aria-label={labels?.group}
				animate:flip={{ duration: motionDuration(200) }}
				in:revealMotion|global={{ y: 8, duration: 200 }}
				out:fadeMotion={{ duration: 120 }}
			>
				<button
					type="button"
					role="checkbox"
					aria-checked={item.checked}
					class="check-box"
					class:checked={item.checked}
					data-shopping-check={item.id}
					aria-label={labels?.check}
					use:focusHandoff={{
						row: '.shopping-row',
						target: '.check-box',
						fallback:
							'[data-shopping-reset-search], [data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
					}}
					onclick={() => void toggleShoppingItemChecked(item)}
					>{#if item.checked}<Check size={16} />{/if}</button
				>
				{#if editingShoppingId === item.id && editingShoppingDraft?.id === item.id}<form
						class="shopping-edit-form"
						novalidate
						onsubmit={(e) => {
							e.preventDefault();
							void finishEditingShoppingItem(item);
						}}
					>
						<div class="shopping-edit-fields" role="group" aria-label={item.name}>
							<div class="shopping-edit-field shopping-edit-name">
								<label for={`shopping-name-${item.id}`}
									><span>Item</span><span class="visually-hidden">{` name for ${item.name}`}</span
									></label
								>
								<input
									id={`shopping-name-${item.id}`}
									aria-label={labels?.editName}
									class="shopping-name"
									data-shopping-name={item.id}
									type="text"
									bind:value={
										() => editingShoppingDraft?.name ?? '',
										(value) => {
											if (editingShoppingDraft) editingShoppingDraft.name = value;
										}
									}
									maxlength="200"
								/>
							</div>
							<div class="shopping-edit-field">
								<label for={`shopping-quantity-${item.id}`}
									><span>Quantity</span><span class="visually-hidden">{` of ${item.name}`}</span
									></label
								>
								<input
									id={`shopping-quantity-${item.id}`}
									aria-label={labels?.editQuantity}
									type="text"
									inputmode="decimal"
									data-shopping-quantity={item.id}
									bind:value={
										() =>
											editingShoppingDraft?.quantity === null ||
											editingShoppingDraft?.quantity === undefined
												? ''
												: String(editingShoppingDraft.quantity),
										(value) => {
											if (editingShoppingDraft) editingShoppingDraft.quantity = value;
										}
									}
								/>
							</div>
							<div class="shopping-edit-field shopping-edit-unit">
								<label for={`shopping-unit-${item.id}`}
									><span>Unit</span><span class="visually-hidden">{` for ${item.name}`}</span
									></label
								>
								<input
									id={`shopping-unit-${item.id}`}
									aria-label={labels?.editUnit}
									data-shopping-unit={item.id}
									type="text"
									bind:value={
										() => editingShoppingDraft?.unit ?? '',
										(value) => {
											if (editingShoppingDraft) editingShoppingDraft.unit = value;
										}
									}
									maxlength="40"
								/>
							</div>
							<div class="shopping-edit-field shopping-edit-store">
								<label for={`shopping-store-${item.id}`}
									><span>Store</span><span class="visually-hidden">{` for ${item.name}`}</span
									></label
								>
								<input
									id={`shopping-store-${item.id}`}
									aria-label={labels?.editStore}
									data-shopping-store={item.id}
									type="text"
									list="shopping-store-suggestions"
									placeholder="Unassigned"
									bind:value={
										() => editingShoppingDraft?.store ?? '',
										(value) => {
											if (editingShoppingDraft) editingShoppingDraft.store = value;
										}
									}
									maxlength={MAX_SHOPPING_STORE_LENGTH}
								/>
							</div>
						</div>
						<small class="shopping-source"
							>{#if row.attribution.qualifier}<i class="shopping-qualifier"
									>{row.attribution.qualifier}</i
								>{' · '}{/if}{row.attribution.label}</small
						>
						<div class="shopping-edit-actions">
							<button type="submit" class="text-button shopping-done-button">Done</button>
							<button
								type="button"
								class="text-button shopping-cancel-button"
								onclick={() => void cancelEditingShoppingItem(item)}>Cancel</button
							>
							<button
								type="button"
								class="icon-button shopping-remove-button"
								aria-label={labels?.remove}
								onclick={() => void removeShoppingItem(item)}><X size={15} /></button
							>
						</div>
					</form>
				{:else}
					<div class="shopping-item-edit">
						<button
							type="button"
							tabindex="-1"
							class="shopping-name"
							aria-label={labels?.toggle}
							onclick={() => void toggleShoppingItemChecked(item)}>{item.name}</button
						>{#if isEditingNote}<form
								class="shopping-note-form"
								novalidate
								onsubmit={(e) => {
									e.preventDefault();
									void finishEditingShoppingNote(item);
								}}
							>
								<label class="visually-hidden" for={`shopping-note-${item.id}`}
									>{noteLabels?.noteInput ?? `Shopper note for ${item.name}`}</label
								><input
									id={`shopping-note-${item.id}`}
									aria-label={noteLabels?.noteInput}
									class="shopping-note-input"
									data-shopping-note={item.id}
									type="text"
									placeholder="Shopper note"
									maxlength="200"
									bind:value={
										() => editingShoppingNoteDraft?.note ?? '',
										(value) => {
											if (editingShoppingNoteDraft) editingShoppingNoteDraft.note = value;
										}
									}
									onkeydown={(e) => {
										if (e.key === 'Escape') {
											e.preventDefault();
											e.stopPropagation();
											void cancelEditingShoppingNote(item);
										}
									}}
								/><button
									type="submit"
									class="text-button shopping-note-save"
									aria-label={noteLabels?.noteSave}>Save</button
								><button
									type="button"
									class="text-button shopping-note-cancel"
									aria-label={noteLabels?.noteCancel}
									onclick={() => void cancelEditingShoppingNote(item)}>Cancel</button
								><button
									type="button"
									class="text-button shopping-note-clear"
									aria-label={noteLabels?.noteClear}
									onclick={() => void clearShoppingNote(item)}>Clear</button
								>
							</form>{:else if item.note}<span
								class="shopping-note"
								data-shopping-saved-note={item.id}>{item.note}</span
							>{/if}<small class="shopping-source"
							>{#if item.store}<span
									class="shopping-store-badge"
									data-shopping-store-badge={item.id}>{item.store}</span
								>{' · '}{/if}{#if row.attribution.qualifier}<i class="shopping-qualifier"
									>{row.attribution.qualifier}</i
								>{' · '}{/if}{#if row.attribution.kind === 'recipe' && row.dishes.length > 0}Recipe
								· <button
									type="button"
									class="shopping-dish-link"
									aria-label={row.dishes[0].ariaLabel}
									onclick={() => openAttributionRecipe(row.dishes[0])}>{row.dishes[0].title}</button
								>{:else if row.attribution.kind === 'meal-plan' && row.dishes.length > 0}Meal plan · {row
									.attribution.dateLabel} · From {#each row.dishes as dish, index (dish.id)}{#if index > 0}{', '}{/if}<button
										type="button"
										class="shopping-dish-link"
										aria-label={dish.ariaLabel}
										onclick={() => openAttributionRecipe(dish)}>{dish.title}</button
									>{/each}{:else}{row.attribution.label}{/if}</small
						>
					</div>
					{#if isEditingNote}<span class="shopping-quantity"
							>{formatRecipeQuantity(item.quantity)}{item.unit ? ` ${item.unit}` : ''}<button
								type="button"
								class="text-button"
								data-shopping-edit={item.id}
								aria-label={labels?.edit}
								use:focusHandoff={{
									within: '.shopping-row',
									target: 'input.shopping-name'
								}}
								onclick={() => void startEditingShoppingItem(item)}>Edit</button
							></span
						>{:else}<span class="shopping-quantity"
							>{formatRecipeQuantity(item.quantity)}{item.unit ? ` ${item.unit}` : ''}<button
								type="button"
								class="text-button shopping-note-toggle"
								data-shopping-note-toggle={item.id}
								aria-label={noteLabels?.noteToggle}
								use:focusHandoff={{
									within: '.shopping-row',
									target: 'input.shopping-note-input'
								}}
								onclick={() => void startEditingShoppingNote(item)}
								>{item.note ? 'Edit note' : 'Add note'}</button
							><button
								type="button"
								class="text-button"
								data-shopping-edit={item.id}
								aria-label={labels?.edit}
								use:focusHandoff={{
									within: '.shopping-row',
									target: 'input.shopping-name'
								}}
								onclick={() => void startEditingShoppingItem(item)}>Edit</button
							></span
						>{/if}
					<button
						type="button"
						class="icon-button"
						data-shopping-remove={item.id}
						aria-label={labels?.remove}
						use:focusHandoff={{
							row: '.shopping-row',
							target: '[data-shopping-edit], :scope > .icon-button',
							fallback:
								'[data-shopping-reset-search], [data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
						}}
						onclick={() => void removeShoppingItem(item)}><X size={15} /></button
					>
				{/if}
			</div>{/each}{#if !kitchen.shopping.length}<div class="empty-state">
				<ShoppingBasket size={40} />
				<h2>Your shopping list is empty</h2>
				<p>Add a recipe or shop your meal plan to make a list.</p>
				<button class="secondary" data-shopping-browse onclick={onBrowseRecipes}
					>Browse recipes <ArrowRight size={16} /></button
				>
			</div>{:else if !visibleShopping.length}{#if showShoppingComplete}<div
					class="shopping-complete"
				>
					<p>
						<Check size={16} />All {shoppingSourceFilter !== 'all' || shoppingStoreFilter !== 'all'
							? scopedCheckedCount
							: checkedCount}
						{(shoppingSourceFilter !== 'all' || shoppingStoreFilter !== 'all'
							? scopedCheckedCount
							: checkedCount) === 1
							? 'item'
							: 'items'} purchased{activeScopeSummaryLabel ? ` in ${activeScopeSummaryLabel}` : ''}.
					</p>
					{@render shoppingTransferButton(false, true)}
				</div>{:else}<div class="empty-state filtered-shopping-empty">
					<Search size={34} aria-hidden="true" />
					<h2>No matching shopping items</h2>
					<p>
						{#if activeShoppingFilterSummary.length > 0}Active filters: {activeShoppingFilterSummary.join(
								' · '
							)}.{' '}{/if}Try another search or reset filters to see your shopping list.
					</p>
					<div class="filtered-shopping-actions">
						<button
							type="button"
							class="secondary"
							data-shopping-reset-search
							use:focusHandoff={{
								target: '.shopping-search input, .shopping-filters button.active',
								fallback: '#kitchen-content'
							}}
							onclick={() => {
								resetShoppingFilters();
								onAnnounceFilter?.();
							}}>Reset all filters</button
						>{#if hasShoppingQuery && hasAdditionalShoppingFilters}<button
								type="button"
								class="text-button"
								data-shopping-clear-search
								use:focusHandoff={{
									target: '.shopping-search input, .shopping-filters button.active',
									fallback: '#kitchen-content'
								}}
								onclick={() => {
									shoppingQuery = '';
									if (recentlyAddedShoppingIds.length > 0) recentlyAddedShoppingIds = [];
									onAnnounceFilter?.();
								}}>Clear search</button
							>{/if}
					</div>
				</div>{/if}{/if}
		{#if (visibleShopping.length || (shoppingStoreFilter === 'all' ? checkedCount > 0 : scopedCheckedCount > 0)) && !showShoppingComplete}{@render shoppingTransferButton(
				true
			)}{/if}
	</div>
</div>

<style>
	.shopping-layout.has-store-rail {
		grid-template-columns: 210px minmax(0, 1fr);
		align-items: start;
		gap: 24px;
	}
	.shopping-main {
		min-width: 0;
	}
	.shopping-store-rail {
		border: 1px solid var(--line);
		background: var(--wash);
		min-width: 0;
	}
	.shopping-store-rail-header {
		padding: 10px 14px 8px;
		font-size: 12px;
		font-weight: 600;
		color: var(--muted);
		border-bottom: 1px solid var(--line);
	}
	.shopping-store-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.shopping-store-list li + li {
		border-top: 1px solid var(--line);
	}
	.shopping-store-item {
		width: 100%;
		min-height: 44px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 14px;
		border: 0;
		border-left: 3px solid transparent;
		background: transparent;
		color: var(--ink);
		font-size: 13.5px;
		text-align: left;
		cursor: pointer;
	}
	.shopping-store-item:hover {
		background: color-mix(in srgb, var(--ink) 4%, transparent);
	}
	.shopping-store-item.active {
		background: var(--chip-active-bg);
		border-left-color: var(--green);
		font-weight: 600;
	}
	.shopping-store-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.shopping-store-count {
		flex-shrink: 0;
		font-size: 12px;
		color: var(--muted);
	}
	.shopping-store-item.active .shopping-store-count {
		color: var(--green);
		font-weight: 600;
	}
	.shopping-store-select {
		display: none;
		flex: 0 1 200px;
		min-height: 44px;
		min-width: 130px;
		max-width: 100%;
		padding: 8px 28px 8px 10px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		font-size: 13px;
		text-overflow: ellipsis;
	}
	.shopping-quick-store {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex: 0 0 180px;
		min-width: 165px;
		padding: 0 8px;
		min-height: 40px;
		border: 1px solid var(--control-border);
		background: var(--wash);
		color: var(--muted);
		font-size: 13px;
	}
	.shopping-quick-store label {
		flex-shrink: 0;
		color: var(--muted);
		font-size: 12.5px;
	}
	.shopping-quick-store input {
		border: 0;
		background: transparent;
		padding: 6px 2px;
		min-width: 0;
		width: 100%;
		font-size: 13px;
		color: var(--ink);
	}
	:global(.inline-add > input) {
		flex: 1 1 180px;
		min-width: 0;
	}
	.shopping-store-badge {
		color: var(--ink);
		font-weight: 500;
	}
	.shopping-scope-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px 10px;
		padding: 3px 10px;
		margin: 0 0 8px;
		border: 1px solid var(--line);
		background: var(--wash);
		font-size: 13px;
		min-width: 0;
	}
	.shopping-scope-summary {
		color: var(--muted);
		line-height: 1.35;
		min-width: 0;
	}
	.shopping-scope-summary b {
		color: var(--ink);
		font-weight: 600;
	}
	.shopping-scope-bar-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px 10px;
		margin-left: auto;
	}
	.shopping-scope-expand,
	.shopping-scope-picker-toggle {
		min-height: 40px;
		padding: 6px 4px;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 13px;
		white-space: nowrap;
	}
	.shopping-scope-expand {
		padding: 5px 9px;
		border: 1px solid var(--chip-active-border);
		background: var(--chip-active-bg);
		color: var(--ink);
		font-weight: 600;
	}
	.shopping-scope-picker-toggle.active {
		color: var(--ink);
		font-weight: 700;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.shopping-scope-range-panel {
		margin: 0 0 12px;
	}
	.shopping-search-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		margin: 0 0 10px;
		min-width: 0;
	}
	.shopping-search {
		flex: 1 1 220px;
		max-width: 320px;
		min-height: 44px;
	}
	.shopping-search input {
		flex: 1 1 auto;
		width: 100%;
		min-width: 0;
		font-size: 14px;
		padding: 9px 10px;
	}
	.shopping-sort {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.shopping-sort-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--muted);
		white-space: nowrap;
	}
	.shopping-sort-select {
		min-height: 44px;
		min-width: 170px;
		padding: 8px 12px;
		font-size: 14px;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--control-border);
	}
	.shopping-filter-bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		margin: 0 0 6px;
		min-width: 0;
	}
	.shopping-filter-bar .shopping-filters {
		margin: 0;
	}
	.shopping-scope-controls {
		display: flex;
		align-items: center;
		flex: 1 1 180px;
		gap: 8px;
		min-width: 0;
		max-width: 100%;
	}
	.shopping-source-select {
		flex: 0 1 210px;
		width: auto;
		min-height: 44px;
		min-width: 130px;
		max-width: 100%;
		padding: 8px 28px 8px 10px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		font-size: 13px;
		text-overflow: ellipsis;
	}
	.shopping-clear-scope {
		margin-left: auto;
		min-height: 44px;
		min-width: 44px;
		padding: 8px 4px;
		font-size: 13px;
		color: var(--muted);
		white-space: nowrap;
	}
	.shopping-clear-scope:hover:not(:disabled),
	.shopping-clear-scope:focus-visible {
		color: var(--ink);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.shopping-clear-scope:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.filtered-shopping-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 10px 14px;
		margin-top: 4px;
	}
	.filtered-shopping-actions .text-button {
		min-height: 44px;
		padding: 8px 6px;
	}
	.shopping-edit-form {
		flex: 1 1 0;
		min-width: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: end;
		gap: 6px 12px;
	}
	.shopping-edit-fields {
		grid-column: 1;
		grid-row: 1;
		min-width: 0;
		display: flex;
		align-items: end;
		gap: 8px;
	}
	.shopping-edit-form .shopping-source {
		grid-column: 1 / -1;
		grid-row: 2;
	}
	.shopping-edit-field {
		min-width: 70px;
		flex: 0 1 110px;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.shopping-edit-name {
		min-width: 110px;
		flex: 1 1 160px;
	}
	.shopping-edit-store {
		min-width: 100px;
		flex: 0 1 140px;
	}
	.shopping-edit-field label {
		padding-left: 5px;
		color: var(--muted);
		font-size: 11px;
	}
	.shopping-edit-actions {
		grid-column: 2;
		grid-row: 1;
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.shopping-item-edit {
		min-width: 100px;
		flex: 1 1 180px;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	button.shopping-name {
		width: 100%;
		min-width: 0;
		min-height: 44px;
		padding: 8px 5px;
		display: flex;
		align-items: center;
		text-align: left;
		font-weight: 500;
		overflow-wrap: anywhere;
	}
	.shopping-row.checked button.shopping-name {
		color: var(--muted);
	}
	input.shopping-name {
		width: 100%;
		min-width: 0;
		min-height: 44px;
		padding: 7px 5px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		font-size: 16px;
		font-weight: 500;
	}
	.shopping-note {
		padding-left: 5px;
		color: var(--muted);
		font-size: 12.5px;
		line-height: 1.45;
		overflow-wrap: anywhere;
	}
	.shopping-note-form {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px 8px;
		padding-left: 5px;
		max-width: 560px;
	}
	.shopping-note-input {
		flex: 1 1 200px;
		min-width: 140px;
		min-height: 44px;
		padding: 6px 9px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		font-size: 13px;
	}
	.shopping-note-save {
		color: var(--green);
		font-weight: 600;
	}
	.shopping-note-cancel,
	.shopping-note-clear {
		color: var(--muted);
	}
	.shopping-note-cancel:hover,
	.shopping-note-cancel:focus-visible,
	.shopping-note-clear:hover,
	.shopping-note-clear:focus-visible {
		color: var(--ink);
	}
	.shopping-note-toggle {
		color: var(--muted);
	}
	.shopping-note-toggle:hover,
	.shopping-note-toggle:focus-visible {
		color: var(--ink);
	}
	.shopping-qualifier {
		font-style: italic;
		font-synthesis: style;
	}
	.shopping-source {
		padding-left: 5px;
		color: var(--muted);
		font-size: 12px;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.shopping-dish-link {
		display: inline;
		padding: 1px 0;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.shopping-dish-link:hover,
	.shopping-dish-link:focus-visible {
		color: var(--ink);
	}
	.shopping-row .shopping-quantity {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 5px;
		white-space: nowrap;
	}
	.shopping-edit-field input {
		min-width: 0;
		min-height: 44px;
		width: 100%;
		padding: 7px 5px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		font-size: 16px;
	}
	.shopping-edit-field:not(.shopping-edit-name) input {
		text-align: right;
	}
	.shopping-edit-field.shopping-edit-unit input,
	.shopping-edit-field.shopping-edit-store input {
		text-align: left;
	}
	.shopping-quick-add-combobox {
		position: relative;
		flex: 1 1 auto;
		min-width: 0;
	}
	.shopping-suggestions {
		position: absolute;
		top: 100%;
		left: 0;
		right: 0;
		z-index: 30;
		background: var(--surface);
		border: 1px solid var(--control-border);
		border-top: 0;
		box-shadow: 0 6px 16px color-mix(in srgb, var(--ink) 12%, transparent);
		max-height: min(320px, 50dvh);
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.shopping-suggestion-option {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		width: 100%;
		min-height: 44px;
		padding: 6px 12px;
		text-align: left;
		color: var(--ink);
		background: transparent;
		border: 0;
		border-bottom: 1px solid var(--line);
		cursor: pointer;
	}
	.shopping-suggestion-option:last-child {
		border-bottom: 0;
	}
	.shopping-suggestion-option:hover,
	.shopping-suggestion-option.active {
		background: var(--wash);
	}
	.shopping-suggestion-main {
		display: flex;
		flex-direction: column;
		min-width: 0;
		line-height: 1.25;
	}
	.shopping-suggestion-name {
		font-size: 14px;
		font-weight: 500;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.shopping-suggestion-meta {
		font-size: 12px;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.shopping-suggestion-source {
		flex-shrink: 0;
		font-size: 12px;
		color: var(--muted);
		white-space: nowrap;
	}
	.shopping-suggestion-source.on-list {
		color: var(--ink);
		font-weight: 600;
	}
	.shopping-suggestion-fallback {
		justify-content: flex-start;
		gap: 8px;
		border-top: 1px solid var(--control-border);
		color: var(--ink);
	}
	.shopping-suggestion-fallback :global(svg) {
		flex-shrink: 0;
		color: var(--muted);
	}
	@media (forced-colors: active) {
		.shopping-suggestion-option.active {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}
	@media (max-width: 900px) {
		.shopping-layout.has-store-rail {
			grid-template-columns: minmax(0, 1fr);
		}
		.shopping-store-rail {
			display: none;
		}
		.shopping-store-select {
			display: block;
		}
	}
	@media (max-width: 650px) {
		.shopping-scope-bar {
			padding: 2px 8px;
			margin: 0 0 6px;
		}
		.shopping-scope-expand,
		.shopping-scope-picker-toggle {
			min-height: 44px;
		}
		.shopping-search {
			max-width: none;
			width: 100%;
		}
		.shopping-search input {
			font-size: 16px;
		}
		.shopping-sort {
			width: 100%;
			justify-content: space-between;
		}
		.shopping-sort-select {
			flex: 1 1 auto;
			min-height: 44px;
			min-width: 44px;
			font-size: 16px;
		}
		.shopping-filter-bar {
			flex-direction: column;
			align-items: stretch;
			gap: 8px;
			margin: 0 0 4px;
		}
		.shopping-filter-bar .shopping-filters {
			width: 100%;
		}
		.shopping-scope-controls {
			flex: 0 0 auto;
			width: 100%;
		}
		.shopping-note-input {
			flex: 1 1 100%;
			font-size: 16px;
		}
		.shopping-note-save,
		.shopping-note-cancel,
		.shopping-note-clear {
			min-height: 44px;
		}
		.shopping-source-select {
			flex: 1 1 0;
			width: 0;
			min-width: 0;
			max-width: 100%;
			min-height: 44px;
			font-size: 16px;
		}
		.shopping-store-select {
			flex: 0 0 auto;
			width: 100%;
			min-width: 0;
			max-width: 100%;
			min-height: 44px;
			font-size: 16px;
		}
		:global(.inline-add) {
			flex-wrap: wrap;
		}
		.shopping-quick-store {
			flex: 1 1 100%;
			order: 4;
			min-width: 0;
			min-height: 44px;
		}
		.shopping-quick-store input {
			font-size: 16px;
		}
		.shopping-edit-fields {
			flex-wrap: wrap;
		}
		.shopping-row {
			flex-wrap: wrap;
			align-items: center;
		}
		.shopping-edit-form {
			flex: 1 1 320px;
			grid-template-columns: minmax(0, 1fr);
		}
		.shopping-edit-actions {
			grid-column: 1;
			grid-row: 3;
		}
		.shopping-item-edit {
			flex-basis: calc(100% - 66px);
		}
		.shopping-quantity {
			flex: 1 1 auto;
			margin-left: 44px !important;
		}
	}
	@media (pointer: coarse) {
		.shopping-scope-expand,
		.shopping-scope-picker-toggle,
		.shopping-note-save,
		.shopping-note-cancel,
		.shopping-note-clear {
			min-height: 44px;
		}
		.shopping-search input,
		.shopping-sort-select,
		.shopping-note-input,
		.shopping-source-select,
		.shopping-store-select,
		.shopping-quick-store input {
			min-height: 44px;
			font-size: 16px;
		}
		.shopping-dish-link {
			display: inline-flex;
			align-items: center;
			min-width: 44px;
			min-height: 44px;
			padding: 6px 2px;
		}
	}
</style>

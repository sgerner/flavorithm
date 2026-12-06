<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import {
		ArrowRight,
		CalendarDays,
		Check,
		Mic,
		Plus,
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
	import { prefixSafeLabel, shoppingRowLabels, type ShoppingRowLabels } from '#lib/aria-labels.ts';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import {
		countRemainingShoppingItems,
		deleteShoppingItem,
		deriveMealPlanScopeBarState,
		filterShoppingItems,
		MAX_SHOPPING_RANGE_DAYS,
		normalizeShoppingItem,
		revertShoppingItem,
		resolveShoppingFilter,
		restoreShoppingItem,
		setShoppingItemChecked,
		validateShoppingDateRange,
		type MealPlanScopeBarState,
		type ShoppingDishLink,
		type ShoppingFilter,
		type ShoppingItemAttribution,
		type ShoppingItemSnapshot,
		type ShoppingSourceScopeOption
	} from '#lib/kitchen-workflows.ts';
	import {
		addQuickShoppingItems,
		MIN_SHOPPING_QUANTITY,
		MAX_SHOPPING_QUANTITY,
		resolveNextSurvivingRowId,
		shoppingFocusSelectors,
		shoppingProgressPercent,
		shoppingSourceCategoryLabel,
		shoppingSourceLabel,
		switchShoppingDraft,
		type ShoppingDraftWithId
	} from '#lib/list-editors.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
	import type { PlannerRangePreset } from '#lib/planner.ts';
	import type { AppState } from '#lib/types.ts';

	let {
		kitchen = $bindable<AppState>(),
		shoppingFilter = $bindable<ShoppingFilter>('all'),
		shoppingText = $bindable(''),
		shoppingVoiceInput = $bindable(false),
		shoppingMicButton = $bindable<HTMLButtonElement | undefined>(undefined),
		editingShoppingId = $bindable(''),
		editingShoppingDraft = $bindable<ShoppingDraftWithId | null>(null),
		editingShoppingSnapshot = $bindable<ShoppingItemSnapshot | null>(null),
		shoppingSourceFilter = $bindable('all'),
		sourceOptions = [],
		activeSourceOption,
		rowLabels: rowLabelsInput,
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
		onSelectSource,
		onClearScope,
		onOpenAttributionRecipe,
		scopeBar: scopeBarInput,
		scopeRangeOpen = false,
		scopeRangeStart = $bindable(''),
		scopeRangeEnd = $bindable(''),
		scopeRangeError = '',
		scopeRangeMealCount = 0,
		scopeRangeToggleEl = $bindable<HTMLButtonElement | undefined>(undefined),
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
		shoppingText?: string;
		shoppingVoiceInput?: boolean;
		shoppingMicButton?: HTMLButtonElement | undefined;
		editingShoppingId?: string;
		editingShoppingDraft?: ShoppingDraftWithId | null;
		editingShoppingSnapshot?: ShoppingItemSnapshot | null;
		shoppingSourceFilter?: string;
		sourceOptions?: ShoppingSourceScopeOption[];
		activeSourceOption?: ShoppingSourceScopeOption;
		rowLabels?: ReadonlyMap<string, ShoppingRowLabels>;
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
		onAnnounceFilter?: () => void;
		onExportList: () => void;
		onDictateShopping: () => void;
		onMovePurchasedToPantry: () => void;
		onBrowseRecipes: () => void;
		onAddQuickItem?: () => void;
		onShoppingInput?: (value: string) => void;
		onRemoveItem?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onStartEdit?: (
			item: AppState['shopping'][number],
			field?: 'name' | 'quantity' | 'unit'
		) => void | Promise<void>;
		onFinishEdit?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onCancelEdit?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onSelectSource?: (sourceKey: string) => void;
		onClearScope?: () => void;
		onOpenAttributionRecipe?: (dish: ShoppingDishLink) => void;
		scopeBar?: MealPlanScopeBarState;
		scopeRangeOpen?: boolean;
		scopeRangeStart?: string;
		scopeRangeEnd?: string;
		scopeRangeError?: string;
		scopeRangeMealCount?: number;
		scopeRangeToggleEl?: HTMLButtonElement | undefined;
		activeScopePreset?: '' | PlannerRangePreset;
		onToggleScopePicker?: () => void;
		onCloseScopePicker?: (restoreFocus?: boolean) => void;
		onApplyScopePreset?: (preset: PlannerRangePreset) => void;
		onScopeDateInput?: () => void;
		onSubmitScopeRange?: (event?: SubmitEvent) => void;
		onExpandScopeRange?: () => void;
	} = $props();

	let remainingShoppingCount = $derived(countRemainingShoppingItems(kitchen.shopping));
	let checkedCount = $derived(
		checkedCountInput ?? kitchen.shopping.length - remainingShoppingCount
	);
	let scopedItems = $derived(
		scopedShoppingItems ?? filterShoppingItems(kitchen.shopping, 'all', shoppingSourceFilter)
	);
	let scopedRemainingCount = $derived(
		scopedRemainingCountInput ?? countRemainingShoppingItems(scopedItems)
	);
	let scopedCheckedCount = $derived(
		scopedCheckedCountInput ?? scopedItems.length - scopedRemainingCount
	);
	let visibleShopping = $derived(
		filterShoppingItems(kitchen.shopping, shoppingFilter, shoppingSourceFilter)
	);
	let visibleRows = $derived(
		visibleShoppingRows ??
			visibleShopping.map((item) => ({
				item,
				attribution: {
					kind: 'manual' as const,
					label: shoppingSourceLabel(item.sourceKey, kitchen.recipes),
					dishes: []
				},
				dishes: []
			}))
	);
	let shoppingLabels = $derived(
		rowLabelsInput ??
			shoppingRowLabels(
				visibleRows.map(({ item }) => ({
					id: item.id,
					name: item.name,
					source: shoppingSourceCategoryLabel(item.sourceKey),
					quantity: formatRecipeQuantity(item.quantity),
					unit: item.unit,
					checked: item.checked,
					editing: editingShoppingId === item.id && editingShoppingDraft?.id === item.id
				}))
			)
	);
	let progressPercent = $derived(shoppingProgressPercent(checkedCount, kitchen.shopping.length));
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

	function selectSource(sourceKey: string) {
		if (onSelectSource) onSelectSource(sourceKey);
		else shoppingSourceFilter = sourceKey;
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
	}

	function activeFocusDoc() {
		return typeof document !== 'undefined' ? document : null;
	}

	async function startEditingShoppingItem(
		item: AppState['shopping'][number],
		field: 'name' | 'quantity' | 'unit' = 'quantity'
	) {
		if (onStartEdit) {
			await onStartEdit(item, field);
			return;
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
		if (willUnmount && editingShoppingId === item.id) {
			applyShoppingEdit(item);
			clearEditingShoppingState();
		}
		if (!willUnmount) return;
		const survivingIds = filterShoppingItems(kitchen.shopping, shoppingFilter).map(
			(entry) => entry.id
		);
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
		const removed = structuredClone($state.snapshot(item));
		kitchen.shopping = deleteShoppingItem(kitchen, removed.id);
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		notify(`${item.name} removed.`, () => {
			if (editingShoppingId === removed.id) clearEditingShoppingState();
			kitchen.shopping = restoreShoppingItem(kitchen, removed);
			if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
				clearEditingShoppingState();
			shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		});
		const survivingIds = filterShoppingItems(kitchen.shopping, shoppingFilter).map(
			(entry) => entry.id
		);
		const nextRowId = resolveNextSurvivingRowId(previousIds, removed.id, survivingIds);
		await tick();
		focusFirstMatching(shoppingFocusSelectors(nextRowId, 'remove'), activeFocusDoc());
	}

	function addShoppingQuickItem() {
		if (onAddQuickItem) {
			onAddQuickItem();
			return;
		}
		const result = addQuickShoppingItems(kitchen.shopping, shoppingText, shoppingVoiceInput);
		if (result.cleared) {
			shoppingText = '';
			shoppingVoiceInput = false;
		}
		if (result.notice) notify(result.notice);
	}

	async function handleMovePurchased() {
		commitInlineEdits();
		onMovePurchasedToPantry();
		await tick();
		const doc = activeFocusDoc();
		if (hasLostFocus(doc)) {
			const survivingIds = filterShoppingItems(kitchen.shopping, shoppingFilter).map(
				(entry) => entry.id
			);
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
		onclick={() => void handleMovePurchased()}
		>Put purchased items in my pantry <ArrowRight size={16} /></button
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
<div class="shopping-layout">
	<div>
		{#if kitchen.shopping.length}
			<div class="section-line">
				<h2>Items to buy</h2>
				<span class="muted">{checkedCount} of {kitchen.shopping.length} purchased</span>
			</div>
			<div
				class="shopping-progress"
				role="progressbar"
				aria-label="Shopping progress"
				aria-valuemin={0}
				aria-valuemax={kitchen.shopping.length}
				aria-valuenow={checkedCount}
			>
				<span style={`width:${progressPercent}%`}></span>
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
								shoppingFilter = option.id;
								onAnnounceFilter?.();
							}}>{option.label}<span class="filter-count">{option.count}</span></button
						>{/each}
				</div>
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
								aria-label={prefixSafeLabel('Next week', undefined, 'date range')}
								class:active={activeScopePreset === 'nextWeek'}
								aria-pressed={activeScopePreset === 'nextWeek'}
								onclick={() => onApplyScopePreset('nextWeek')}>Next week</button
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
								aria-invalid={scopeRangeInvalid ? 'true' : undefined}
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
								bind:value={scopeRangeEnd}
								aria-invalid={scopeRangeInvalid ? 'true' : undefined}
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
			<Plus size={18} /><input
				data-shopping-quick-add
				aria-label="Add shopping item"
				placeholder="Add shopping item…"
				maxlength="2000"
				bind:value={shoppingText}
				oninput={() => {
					if (!shoppingText.trim()) shoppingVoiceInput = false;
					onShoppingInput?.(shoppingText);
				}}
			/><button
				bind:this={shoppingMicButton}
				type="button"
				class="icon-button"
				aria-label="Dictate shopping items"
				aria-disabled={scanBusy || voiceBusy || undefined}
				use:busyAction={scanBusy || voiceBusy}
				onclick={() => {
					if (!scanBusy && !voiceBusy) onDictateShopping();
				}}><Mic size={18} /></button
			><button type="submit" class="text-button">Add</button>
		</form>
		{#each visibleRows as row (row.item.id)}{@const item = row.item}{@const labels =
				shoppingLabels.get(item.id)}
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
							'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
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
									onblur={() => {
										if (editingShoppingId === item.id) applyShoppingEdit(item);
									}}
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
									type="number"
									data-shopping-quantity={item.id}
									min={MIN_SHOPPING_QUANTITY}
									max={MAX_SHOPPING_QUANTITY}
									step="any"
									bind:value={
										() => editingShoppingDraft?.quantity ?? null,
										(value) => {
											if (editingShoppingDraft) editingShoppingDraft.quantity = value;
										}
									}
									onblur={() => {
										if (editingShoppingId === item.id) applyShoppingEdit(item);
									}}
								/>
							</div>
							<div class="shopping-edit-field">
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
									onblur={() => {
										if (editingShoppingId === item.id) applyShoppingEdit(item);
									}}
								/>
							</div>
						</div>
						<small class="shopping-source">{row.attribution.label}</small>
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
						><small class="shopping-source"
							>{#if row.attribution.kind === 'recipe' && row.dishes.length > 0}Recipe · <button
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
					<span class="shopping-quantity"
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
					>
					<button
						type="button"
						class="icon-button"
						data-shopping-remove={item.id}
						aria-label={labels?.remove}
						use:focusHandoff={{
							row: '.shopping-row',
							target: '[data-shopping-edit], :scope > .icon-button',
							fallback:
								'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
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
			</div>{:else if !visibleShopping.length}<div class="shopping-complete">
				<p>
					<Check size={16} />All {shoppingSourceFilter !== 'all'
						? scopedCheckedCount
						: checkedCount}
					{(shoppingSourceFilter !== 'all' ? scopedCheckedCount : checkedCount) === 1
						? 'item'
						: 'items'} purchased{shoppingSourceFilter !== 'all' && activeSourceOption
						? ` in ${activeSourceOption.shortLabel}`
						: ''}.
				</p>
				{@render shoppingTransferButton(false, true)}
			</div>{/if}
		{#if visibleShopping.length}{@render shoppingTransferButton(true)}{/if}
	</div>
</div>

<style>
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
	.shopping-edit-form {
		display: contents;
	}
	.shopping-edit-fields {
		flex: 1 1 320px;
		min-width: 0;
		display: flex;
		align-items: end;
		gap: 8px;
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
	.shopping-edit-field label {
		padding-left: 5px;
		color: var(--muted);
		font-size: 11px;
	}
	.shopping-edit-actions {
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
	.shopping-edit-field:last-child input {
		text-align: left;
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
			width: 100%;
		}
		.shopping-source-select {
			flex: 1 1 0;
			width: 0;
			min-width: 0;
			max-width: 100%;
			min-height: 44px;
			font-size: 16px;
		}
		.shopping-row {
			flex-wrap: wrap;
			align-items: center;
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
		.shopping-dish-link {
			display: inline-flex;
			align-items: center;
			min-width: 44px;
			min-height: 44px;
			padding: 6px 2px;
		}
	}
</style>

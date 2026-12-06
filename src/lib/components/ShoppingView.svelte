<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import { ArrowRight, Check, Mic, Plus, Share2, ShoppingBasket, X } from '@lucide/svelte';
	import {
		busyAction,
		escapeSelectorValue,
		focusFirstMatching,
		focusHandoff,
		hasLostFocus
	} from '#lib/focus.ts';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import {
		countRemainingShoppingItems,
		deleteShoppingRow,
		filterShoppingItems,
		normalizeShoppingItem,
		revertShoppingItem,
		resolveShoppingFilter,
		restoreShoppingRow,
		setShoppingItemChecked,
		shoppingDismissalLimitMessage,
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
		shoppingSourceLabel,
		switchShoppingDraft,
		type ShoppingDraftWithId
	} from '#lib/list-editors.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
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
		onOpenAttributionRecipe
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
				attribution: { kind: 'manual' as const, label: shoppingSourceLabel(), dishes: [] },
				dishes: []
			}))
	);
	let progressPercent = $derived(shoppingProgressPercent(checkedCount, kitchen.shopping.length));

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

	function handleShoppingInputKeydown(event: KeyboardEvent, item: AppState['shopping'][number]) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			void cancelEditingShoppingItem(item);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			void finishEditingShoppingItem(item);
		}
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
		const survivingIds = filterShoppingItems(
			kitchen.shopping,
			shoppingFilter,
			shoppingSourceFilter
		).map((entry) => entry.id);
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
		const snapshot = editingShoppingId === item.id ? editingShoppingSnapshot : null;
		const rawRemoved = structuredClone($state.snapshot(item));
		const removed = snapshot ? revertShoppingItem(rawRemoved, snapshot) : rawRemoved;
		const next = deleteShoppingRow(kitchen, removed.id);
		if (!next.removed) {
			if (next.dismissalLimit) notify(shoppingDismissalLimitMessage(next.dismissalLimit));
			return;
		}
		if (editingShoppingId === item.id) clearEditingShoppingState();
		if (next.dismissedShopping) kitchen.dismissedShopping = next.dismissedShopping;
		else delete kitchen.dismissedShopping;
		kitchen.shopping = next.shopping;
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		notify(`${removed.name} removed.`, () => {
			if (editingShoppingId === removed.id) clearEditingShoppingState();
			const restored = restoreShoppingRow(kitchen, removed);
			if (restored.dismissedShopping) kitchen.dismissedShopping = restored.dismissedShopping;
			else delete kitchen.dismissedShopping;
			kitchen.shopping = restored.shopping;
			if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
				clearEditingShoppingState();
			shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		});
		const survivingIds = filterShoppingItems(
			kitchen.shopping,
			shoppingFilter,
			shoppingSourceFilter
		).map((entry) => entry.id);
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
				placeholder="Anything else for the basket?"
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
		{#each visibleRows as row (row.item.id)}{@const item = row.item}{@const itemDomId =
				encodeURIComponent(item.id)}{@const editingRow =
				editingShoppingId === item.id && editingShoppingDraft?.id === item.id}
			<div
				class:checked={item.checked}
				class:editing={editingRow}
				class="shopping-row"
				animate:flip={{ duration: motionDuration(200) }}
				in:revealMotion|global={{ y: 8, duration: 200 }}
				out:fadeMotion={{ duration: 120 }}
			>
				{#if editingRow && editingShoppingDraft}<form
						class="shopping-edit-form"
						novalidate
						onsubmit={(e) => {
							e.preventDefault();
							void finishEditingShoppingItem(item);
						}}
					>
						<div class="shopping-edit-header">
							<div class="shopping-edit-identity">
								<button
									type="button"
									role="checkbox"
									aria-checked={item.checked}
									class="check-box"
									class:checked={item.checked}
									data-shopping-check={item.id}
									aria-label={`Mark ${item.name} ${item.checked ? 'needed' : 'purchased'}`}
									use:focusHandoff={{
										row: '.shopping-row',
										target: '.check-box',
										fallback:
											'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
									}}
									onclick={() => void toggleShoppingItemChecked(item)}
									>{#if item.checked}<Check size={16} />{/if}</button
								>
								<div class="shopping-edit-meta">
									<span id={`shopping-item-${itemDomId}`} class="shopping-edit-title"
										>{item.name}</span
									><small class="shopping-source">{row.attribution.label}</small>
								</div>
							</div>
							<div class="shopping-edit-controls">
								<div class="shopping-edit-actions">
									<button
										type="submit"
										class="primary shopping-done-button"
										use:focusHandoff={{
											row: '.shopping-row',
											target: '[data-shopping-edit]',
											fallback:
												'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
										}}>Done</button
									><button
										type="button"
										class="secondary shopping-cancel-button"
										use:focusHandoff={{
											row: '.shopping-row',
											target: '[data-shopping-edit]',
											fallback:
												'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
										}}
										onclick={() => void cancelEditingShoppingItem(item)}>Cancel</button
									>
								</div>
								<button
									type="button"
									class="icon-button shopping-remove-button"
									data-shopping-remove={item.id}
									aria-label={`Remove ${item.name}`}
									use:focusHandoff={{
										row: '.shopping-row',
										target: '[data-shopping-edit], .shopping-remove-button',
										fallback:
											'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
									}}
									onclick={() => void removeShoppingItem(item)}
									><X size={16} aria-hidden="true" /></button
								>
							</div>
						</div>
						<div
							class="shopping-edit-fields"
							role="group"
							aria-labelledby={`shopping-item-${itemDomId}`}
						>
							<div class="shopping-field shopping-field-name">
								<label class="shopping-field-label" for={`shopping-name-${itemDomId}`}
									><span>Item</span><span class="visually-hidden">{` name for ${item.name}`}</span
									></label
								><input
									id={`shopping-name-${itemDomId}`}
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
									use:focusHandoff={{
										row: '.shopping-row',
										target: '[data-shopping-edit]',
										fallback:
											'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
									}}
									onkeydown={(event) => handleShoppingInputKeydown(event, item)}
								/>
							</div>
							<div class="shopping-field">
								<label class="shopping-field-label" for={`shopping-quantity-${itemDomId}`}
									><span>Quantity</span><span class="visually-hidden">{` of ${item.name}`}</span
									></label
								><input
									id={`shopping-quantity-${itemDomId}`}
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
									use:focusHandoff={{
										row: '.shopping-row',
										target: '[data-shopping-edit]',
										fallback:
											'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
									}}
									onkeydown={(event) => handleShoppingInputKeydown(event, item)}
								/>
							</div>
							<div class="shopping-field">
								<label class="shopping-field-label" for={`shopping-unit-${itemDomId}`}
									><span>Unit</span><span class="visually-hidden">{` for ${item.name}`}</span
									></label
								><input
									id={`shopping-unit-${itemDomId}`}
									data-shopping-unit={item.id}
									type="text"
									bind:value={
										() => editingShoppingDraft?.unit ?? '',
										(value) => {
											if (editingShoppingDraft) editingShoppingDraft.unit = value;
										}
									}
									maxlength="40"
									use:focusHandoff={{
										row: '.shopping-row',
										target: '[data-shopping-edit]',
										fallback:
											'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
									}}
									onkeydown={(event) => handleShoppingInputKeydown(event, item)}
								/>
							</div>
						</div>
					</form>
				{:else}
					<button
						type="button"
						role="checkbox"
						aria-checked={item.checked}
						class="check-box"
						class:checked={item.checked}
						data-shopping-check={item.id}
						aria-label={`Mark ${item.name} ${item.checked ? 'needed' : 'purchased'}`}
						use:focusHandoff={{
							row: '.shopping-row',
							target: '.check-box',
							fallback:
								'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
						}}
						onclick={() => void toggleShoppingItemChecked(item)}
						>{#if item.checked}<Check size={16} />{/if}</button
					>
					<div class="shopping-item-edit">
						<button
							type="button"
							tabindex="-1"
							class="shopping-name"
							onclick={() => void toggleShoppingItemChecked(item)}>{item.name}</button
						><small class="shopping-source"
							>{#if row.attribution.kind === 'recipe' && row.dishes.length > 0}Recipe · <button
									type="button"
									class="shopping-dish-link"
									aria-label={row.dishes[0].ariaLabel}
									onclick={() => openAttributionRecipe(row.dishes[0])}>{row.dishes[0].title}</button
								>{:else if row.attribution.kind === 'meal-plan' && row.dishes.length > 0}{row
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
							aria-label={`Edit ${item.name}`}
							use:focusHandoff={{
								within: '.shopping-row',
								target: 'input[type="number"]'
							}}
							onclick={() => void startEditingShoppingItem(item, 'quantity')}>Edit</button
						></span
					>
					<button
						type="button"
						class="icon-button shopping-remove-button"
						data-shopping-remove={item.id}
						aria-label={`Remove ${item.name}`}
						use:focusHandoff={{
							row: '.shopping-row',
							target: '[data-shopping-edit], .shopping-remove-button',
							fallback:
								'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
						}}
						onclick={() => void removeShoppingItem(item)}><X size={15} aria-hidden="true" /></button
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
	.shopping-layout > div {
		min-width: 0;
	}
	.shopping-row.editing {
		display: block;
	}
	.shopping-edit-form {
		display: flex;
		flex-direction: column;
		gap: 12px;
		width: 100%;
	}
	.shopping-edit-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.shopping-edit-identity {
		display: flex;
		align-items: center;
		gap: 12px;
		flex: 1 1 160px;
		min-width: 0;
	}
	.shopping-edit-meta {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.shopping-edit-title {
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.shopping-edit-meta .shopping-source {
		padding-left: 0;
	}
	.shopping-edit-controls {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-left: auto;
	}
	.shopping-edit-actions {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.shopping-done-button,
	.shopping-cancel-button {
		min-width: 44px;
		min-height: 44px;
		padding: 8px 12px;
		font-size: 14px;
	}
	.shopping-remove-button {
		display: grid;
		place-items: center;
		width: 44px;
		min-width: 44px;
		height: 44px;
		min-height: 44px;
	}
	.shopping-edit-controls .shopping-remove-button {
		margin-left: 2px;
	}
	.shopping-edit-fields {
		display: grid;
		grid-template-columns: minmax(180px, 1.8fr) minmax(96px, 0.7fr) minmax(110px, 0.9fr);
		gap: 10px;
	}
	.shopping-field {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 4px;
		min-width: 0;
		font-size: 12px;
		font-weight: 500;
		color: var(--muted);
	}
	.shopping-field input {
		width: 100%;
		max-width: none;
		min-width: 0;
		min-height: 44px;
		padding: 7px 9px;
		font-size: 14px;
		font-weight: 400;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--control-border);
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
		font-weight: 500;
		text-decoration: none;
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
	@media (max-width: 650px) {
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
		.shopping-row:not(.editing) {
			flex-wrap: wrap;
			align-items: center;
		}
		.shopping-row.editing {
			padding: 12px 0;
		}
		.shopping-edit-form {
			gap: 10px;
		}
		.shopping-edit-header {
			gap: 8px;
		}
		.shopping-edit-identity {
			gap: 8px;
			flex: 1 1 120px;
		}
		.shopping-edit-controls {
			gap: 8px;
		}
		.shopping-done-button,
		.shopping-cancel-button {
			min-width: 44px;
			min-height: 44px;
			padding: 8px 10px;
		}
		.shopping-edit-fields {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 8px 10px;
		}
		.shopping-field-name {
			grid-column: 1 / -1;
		}
		.shopping-field input {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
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
		.shopping-source-select,
		.shopping-field input {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
		}
		.shopping-done-button,
		.shopping-cancel-button {
			min-width: 44px;
			min-height: 44px;
			padding: 8px 10px;
		}
		.shopping-remove-button {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
		.shopping-clear-scope {
			min-width: 44px;
			min-height: 44px;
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

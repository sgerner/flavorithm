<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import { ArrowRight, Check, Mic, Plus, Share2, ShoppingBasket, X } from '@lucide/svelte';
	import { prefixSafeLabel } from '#lib/aria-labels.ts';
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
		createShoppingAttributionIndex,
		deleteShoppingItem,
		filterShoppingItems,
		listShoppingSourceScopes,
		normalizeShoppingItem,
		reconcileShoppingList,
		resolveShoppingFilter,
		resolveShoppingSourceFilter,
		restoreShoppingItem,
		setShoppingItemChecked,
		type ShoppingDishLink,
		type ShoppingFilter,
		type ShoppingItemSnapshot,
		type ShoppingSourceScopeOption
	} from '#lib/kitchen-workflows.ts';
	import {
		addQuickShoppingItems,
		buildVisibleShoppingRows,
		MIN_SHOPPING_QUANTITY,
		MAX_SHOPPING_QUANTITY,
		resolveNextSurvivingRowId,
		shoppingFocusSelectors,
		shoppingProgressPercent,
		shoppingSourceLabel,
		switchShoppingDraft,
		type ShoppingDraftWithId,
		type ShoppingViewRow
	} from '#lib/list-editors.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
	import type { AppState } from '#lib/types.ts';

	let {
		kitchen = $bindable<AppState>(),
		shoppingFilter = $bindable<ShoppingFilter>('all'),
		shoppingSourceFilter = $bindable('all'),
		shoppingText = $bindable(''),
		shoppingVoiceInput = $bindable(false),
		shoppingMicButton = $bindable<HTMLButtonElement | undefined>(undefined),
		editingShoppingId = $bindable(''),
		editingShoppingDraft = $bindable<ShoppingDraftWithId | null>(null),
		editingShoppingSnapshot = $bindable<ShoppingItemSnapshot | null>(null),
		shoppingSourceOptions,
		activeShoppingScopeOption,
		visibleShoppingRows,
		scanBusy = false,
		voiceBusy,
		voiceBlocking = false,
		showVoiceBanner = false,
		voiceSession,
		commitInlineEdits,
		notify,
		onAnnounceFilter,
		onExportList,
		onDictateShopping,
		onShoppingInput,
		onWarmVoice,
		onMovePurchasedToPantry,
		onBrowseRecipes,
		onAddQuickItem,
		onRemoveItem,
		onStartEdit,
		onFinishEdit,
		onSelectSourceFilter,
		onClearActiveScope,
		onOpenAttributionRecipe
	}: {
		kitchen: AppState;
		shoppingFilter?: ShoppingFilter;
		shoppingSourceFilter?: string;
		shoppingText?: string;
		shoppingVoiceInput?: boolean;
		shoppingMicButton?: HTMLButtonElement | undefined;
		editingShoppingId?: string;
		editingShoppingDraft?: ShoppingDraftWithId | null;
		editingShoppingSnapshot?: ShoppingItemSnapshot | null;
		shoppingSourceOptions?: ShoppingSourceScopeOption[];
		activeShoppingScopeOption?: ShoppingSourceScopeOption;
		visibleShoppingRows?: ShoppingViewRow[];
		scanBusy?: boolean;
		voiceBusy: boolean;
		voiceBlocking?: boolean;
		showVoiceBanner?: boolean;
		voiceSession?: Snippet;
		commitInlineEdits: () => void;
		notify: (message: string, undo?: () => void) => void;
		onAnnounceFilter?: () => void;
		onExportList: () => void;
		onDictateShopping: () => void;
		onShoppingInput?: (value: string) => void;
		onWarmVoice?: () => void;
		onMovePurchasedToPantry: () => void;
		onBrowseRecipes: () => void;
		onAddQuickItem?: () => void;
		onRemoveItem?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onStartEdit?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onFinishEdit?: (item: AppState['shopping'][number]) => void | Promise<void>;
		onSelectSourceFilter?: (nextSource: string) => void;
		onClearActiveScope?: () => void;
		onOpenAttributionRecipe?: (dish: ShoppingDishLink) => void;
	} = $props();

	let remainingShoppingCount = $derived(countRemainingShoppingItems(kitchen.shopping));
	let checkedCount = $derived(kitchen.shopping.length - remainingShoppingCount);
	let scopedShoppingItems = $derived(
		filterShoppingItems(kitchen.shopping, 'all', shoppingSourceFilter)
	);
	let scopedRemainingCount = $derived(countRemainingShoppingItems(scopedShoppingItems));
	let scopedCheckedCount = $derived(scopedShoppingItems.length - scopedRemainingCount);
	let visibleShopping = $derived(
		filterShoppingItems(kitchen.shopping, shoppingFilter, shoppingSourceFilter)
	);
	let progressPercent = $derived(shoppingProgressPercent(checkedCount, kitchen.shopping.length));
	let fallbackRecipesById = $derived(
		new Map((kitchen.recipes ?? []).map((recipe) => [recipe.id, recipe]))
	);
	let resolvedSourceOptions = $derived(
		shoppingSourceOptions ?? listShoppingSourceScopes(kitchen.shopping, fallbackRecipesById)
	);
	let resolvedActiveScope = $derived(
		activeShoppingScopeOption ??
			resolvedSourceOptions.find((option) => option.key === shoppingSourceFilter) ??
			resolvedSourceOptions[0]
	);
	let fallbackAttributionIndex = $derived(
		visibleShoppingRows
			? new Map()
			: createShoppingAttributionIndex(kitchen.shopping, fallbackRecipesById, kitchen.meals ?? [])
	);
	let resolvedRows = $derived(
		visibleShoppingRows ??
			buildVisibleShoppingRows(
				visibleShopping,
				fallbackRecipesById,
				kitchen.meals ?? [],
				fallbackAttributionIndex,
				editingShoppingId,
				editingShoppingDraft?.id
			)
	);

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

	function pruneShoppingState() {
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		shoppingSourceFilter = resolveShoppingSourceFilter(kitchen.shopping, shoppingSourceFilter);
	}

	function selectSourceFilter(nextSource: string) {
		if (onSelectSourceFilter) {
			onSelectSourceFilter(nextSource);
			return;
		}
		const resolved = resolveShoppingSourceFilter(kitchen.shopping, nextSource);
		if (editingShoppingId) {
			const stillVisible = filterShoppingItems(kitchen.shopping, shoppingFilter, resolved).some(
				(entry) => entry.id === editingShoppingId
			);
			if (!stillVisible) {
				const active = kitchen.shopping.find((entry) => entry.id === editingShoppingId);
				if (active) applyShoppingEdit(active);
				clearEditingShoppingState();
			}
		}
		shoppingSourceFilter = resolved;
		onAnnounceFilter?.();
	}

	async function handleClearActiveScope() {
		if (onClearActiveScope) {
			onClearActiveScope();
		} else {
			commitInlineEdits();
			const activeScope = resolvedActiveScope;
			if (!activeScope?.clearable) return;
			const clearedScopeKey = activeScope.key;
			const clearedLabel = activeScope.shortLabel || shoppingSourceLabel(clearedScopeKey);
			const removedCount = kitchen.shopping.filter(
				(item) => item.sourceKey === clearedScopeKey && !item.checked
			).length;
			if (!removedCount) return;
			const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
			kitchen.shopping = reconcileShoppingList(kitchen.shopping, [], clearedScopeKey);
			pruneShoppingState();
			const appliedShopping = JSON.stringify(kitchen.shopping);
			notify(
				`Cleared ${removedCount} ${removedCount === 1 ? 'item' : 'items'} from ${clearedLabel}.`,
				() => {
					if (JSON.stringify(kitchen.shopping) === appliedShopping) {
						commitInlineEdits();
						kitchen.shopping = JSON.parse(JSON.stringify(previousShopping)) as AppState['shopping'];
						shoppingSourceFilter = resolveShoppingSourceFilter(kitchen.shopping, clearedScopeKey);
						pruneShoppingState();
					} else {
						notify('Your shopping list changed again. Review the current items before editing.');
					}
				}
			);
		}
		await tick();
		const doc = activeFocusDoc();
		if (hasLostFocus(doc)) {
			focusFirstMatching(
				['#shopping-source-select', '.shopping-filters button.active', '[data-shopping-quick-add]'],
				doc
			);
		}
	}

	async function startEditingShoppingItem(item: AppState['shopping'][number]) {
		if (onStartEdit) {
			await onStartEdit(item);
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
			[`[data-shopping-name="${escapeSelectorValue(item.id)}"]`],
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
		if (editingShoppingId === item.id) clearEditingShoppingState();
		const removed = structuredClone($state.snapshot(item));
		kitchen.shopping = deleteShoppingItem(kitchen, removed.id);
		pruneShoppingState();
		notify(`${item.name} removed.`, () => {
			if (editingShoppingId === removed.id) clearEditingShoppingState();
			kitchen.shopping = restoreShoppingItem(kitchen, removed);
			pruneShoppingState();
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
			const survivingIds = filterShoppingItems(
				kitchen.shopping,
				shoppingFilter,
				shoppingSourceFilter
			).map((entry) => entry.id);
			focusFirstMatching(shoppingFocusSelectors(survivingIds[0] ?? null, 'check'), doc);
		}
	}
</script>

<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
	<div>
		<h1>Shopping list<span class="heading-spark" aria-hidden="true">✴</span></h1>
		<p>
			Generated rows show their recipe or meal-plan source. Editing a row keeps your changes visible
			until that source is refreshed.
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
					{#each [{ id: 'all' as const, label: 'Show all', count: scopedShoppingItems.length }, { id: 'unpurchased' as const, label: 'Hide purchased', count: scopedRemainingCount }] as option}<button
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
				<div class="shopping-scope-controls">
					<select
						id="shopping-source-select"
						class="shopping-source-select"
						aria-label="Filter shopping list by source"
						value={shoppingSourceFilter}
						onchange={(event) => selectSourceFilter(event.currentTarget.value)}
					>
						{#each resolvedSourceOptions as option (option.key)}<option value={option.key}
								>{option.optionLabel}</option
							>{/each}
					</select>
					{#if resolvedActiveScope?.clearable}<button
							type="button"
							class="text-button shopping-clear-scope"
							disabled={!resolvedActiveScope.uncheckedCount}
							aria-label={prefixSafeLabel('Clear scope', resolvedActiveScope.shortLabel)}
							use:focusHandoff={{
								target: '#shopping-source-select, .shopping-filters button.active',
								fallback: '.inline-add input'
							}}
							onclick={() => void handleClearActiveScope()}>Clear scope</button
						>{/if}
				</div>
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
					if (onShoppingInput) {
						onShoppingInput(shoppingText);
					} else if (!shoppingText.trim()) {
						shoppingVoiceInput = false;
					}
				}}
			/><button
				bind:this={shoppingMicButton}
				type="button"
				class="icon-button"
				aria-label="Dictate shopping items"
				aria-disabled={scanBusy || voiceBusy || undefined}
				use:busyAction={scanBusy || voiceBusy}
				onpointerenter={() => onWarmVoice?.()}
				onfocusin={() => onWarmVoice?.()}
				onclick={() => {
					if (!scanBusy && !voiceBusy) onDictateShopping();
				}}><Mic size={18} /></button
			><button
				type="submit"
				class="text-button"
				disabled={voiceBusy && !shoppingText.trim()}
				use:busyAction={voiceBlocking}>Add</button
			>
		</form>
		{#each resolvedRows as row (row.item.id)}{@const item = row.item}
			<div
				class:checked={item.checked}
				class="shopping-row"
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
				{#if editingShoppingId === item.id && editingShoppingDraft?.id === item.id}<form
						class="shopping-edit-form"
						novalidate
						onsubmit={(e) => {
							e.preventDefault();
							void finishEditingShoppingItem(item);
						}}
					>
						<div class="shopping-item-edit">
							<input
								class="shopping-name"
								data-shopping-name={item.id}
								aria-label="Shopping item name"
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
							/><small class="shopping-source">{row.attribution.label}</small>
						</div>
						<span class="shopping-quantity"
							><input
								aria-label={`Quantity of ${item.name}`}
								type="number"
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
							/><input
								aria-label={`Unit for ${item.name}`}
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
							/></span
						>
						<button
							type="submit"
							class="text-button"
							use:focusHandoff={{
								within: '.shopping-row',
								target: '.shopping-quantity button'
							}}>Done</button
						>
					</form>
				{:else}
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
									onclick={() => onOpenAttributionRecipe?.(row.dishes[0])}
									>{row.dishes[0].title}</button
								>{:else if row.attribution.kind === 'meal-plan' && row.dishes.length > 0}{row
									.attribution.dateLabel} · From {#each row.dishes as dish, idx (dish.id)}{#if idx > 0}{', '}{/if}<button
										type="button"
										class="shopping-dish-link"
										aria-label={dish.ariaLabel}
										onclick={() => onOpenAttributionRecipe?.(dish)}>{dish.title}</button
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
								target: 'input.shopping-name'
							}}
							onclick={() => void startEditingShoppingItem(item)}>Edit</button
						></span
					>
				{/if}
				<button
					type="button"
					class="icon-button"
					data-shopping-remove={item.id}
					aria-label={`Remove ${item.name}`}
					use:focusHandoff={{
						row: '.shopping-row',
						target: '[data-shopping-edit], :scope > .icon-button',
						fallback:
							'[data-shopping-complete-transfer], [data-shopping-browse], [data-shopping-quick-add]'
					}}
					onclick={() => void removeShoppingItem(item)}><X size={15} /></button
				>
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
						: 'items'} purchased{shoppingSourceFilter !== 'all' && resolvedActiveScope
						? ` in ${resolvedActiveScope.shortLabel}`
						: ''}.
				</p>
				<button
					class="text-button"
					data-shopping-complete-transfer
					use:focusHandoff={{
						target: '.empty-state button',
						fallback: '.inline-add input'
					}}
					onclick={() => void handleMovePurchased()}
					>Put purchased items in my pantry <ArrowRight size={16} /></button
				>
			</div>{/if}
		{#if visibleShopping.length}<button
				class="text-button shopping-transfer"
				use:focusHandoff={{
					target: '.empty-state button',
					fallback: '.inline-add input'
				}}
				onclick={() => void handleMovePurchased()}
				>Put purchased items in my pantry <ArrowRight size={16} /></button
			>{/if}
	</div>
</div>

<style>
	.shopping-edit-form {
		display: contents;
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
	.shopping-layout > div {
		min-width: 0;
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
	.shopping-quantity input {
		min-width: 0;
		min-height: 44px;
		width: 72px;
		padding: 7px 5px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		text-align: right;
		font-size: 16px;
	}
	.shopping-quantity input:last-child {
		width: 70px;
		text-align: left;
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
		.shopping-source-select {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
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

<script lang="ts">
	import { tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import {
		Camera,
		Carrot,
		Mic,
		Plus,
		RefreshCw,
		Search,
		ShoppingBasket,
		Sparkles,
		X
	} from '@lucide/svelte';
	import { ACTION_LABELS, scanIngredientsLabel } from '#lib/action-labels.ts';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel
	} from '#lib/aria-labels.ts';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import { busyAction, focusFirstMatching, focusHandoff, hasLostFocus } from '#lib/focus.ts';
	import {
		expiryStatus,
		filterPantryItems,
		listPantryCategories,
		type PantryDraft
	} from '#lib/kitchen-workflows.ts';
	import {
		applyPantryDraft,
		buildPantryCategorySuggestions,
		buildPantryExpiryOptions,
		expiryBadgeLabel,
		ingredientEmoji,
		pantryFocusSelectors,
		resolveNextSurvivingRowId,
		switchPantryDraft
	} from '#lib/list-editors.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
	import { measureFilterTabsOverflow } from '#lib/recipe-collection.ts';
	import type { AppState } from '#lib/types.ts';

	let {
		pantry = $bindable<AppState['pantry']>([]),
		pantryDraft = $bindable<PantryDraft | null>(null),
		pantryFilter = $bindable('all'),
		pantryQuery = $bindable(''),
		pantryCategory = $bindable('all'),
		pantryCategoryTabs = $bindable<HTMLDivElement | null>(null),
		pantryCategoryOverflow = $bindable(measureFilterTabsOverflow(null)),
		hasSampleRecords,
		scanBusy,
		busy,
		voiceBusy,
		commitInlineEdits,
		onSyncCategoryOverflow,
		onAnnounceFilter,
		onAddIngredients,
		onRestock,
		onFreshKitchen,
		onScanClick,
		onDictate,
		onCancelScan,
		onUseFirst,
		onCookFromPantry,
		onStartEdit,
		onSaveEdit,
		onCancelEdit
	}: {
		pantry: AppState['pantry'];
		pantryDraft?: PantryDraft | null;
		pantryFilter?: string;
		pantryQuery?: string;
		pantryCategory?: string;
		pantryCategoryTabs?: HTMLDivElement | null;
		pantryCategoryOverflow?: { left: boolean; right: boolean };
		hasSampleRecords: boolean;
		scanBusy: boolean;
		busy: boolean;
		voiceBusy: boolean;
		commitInlineEdits: () => void;
		onSyncCategoryOverflow?: () => void;
		onAnnounceFilter?: (debounced?: boolean) => void;
		onAddIngredients: () => void;
		onRestock: (selectedIds?: string[]) => void | Promise<void>;
		onFreshKitchen: () => void;
		onScanClick: () => void;
		onDictate: () => void;
		onCancelScan: () => void;
		onUseFirst: (items: AppState['pantry']) => void;
		onCookFromPantry: () => void;
		onStartEdit?: (item: AppState['pantry'][number]) => void | Promise<void>;
		onSaveEdit?: (restoreFocus?: boolean) => void | Promise<void>;
		onCancelEdit?: () => void | Promise<void>;
	} = $props();

	let visiblePantry = $derived(
		filterPantryItems(pantry, {
			query: pantryQuery,
			category: pantryCategory,
			expiry: pantryFilter
		})
	);
	let pantryRowLabels = $derived.by(() => {
		const disambiguateUseFirst = createLabelDisambiguator();
		const disambiguateRestock = createLabelDisambiguator();
		const disambiguateEdit = createLabelDisambiguator();
		const disambiguateRemove = createLabelDisambiguator();
		const map = new Map<
			string,
			{ useFirst?: string; restock?: string; edit?: string; remove: string }
		>();
		for (const item of visiblePantry) {
			const name = normalizeLabelPart(item.name) || 'ingredient';
			const editing = pantryDraft?.id === item.id;
			const depleted = Number.isFinite(item.quantity) && item.quantity <= 0;
			const expiry = expiryStatus(item.expires);
			const expiresText = item.expires?.trim();
			const amountText = `${item.quantity}${item.unit ? ` ${item.unit}` : ''}`.trim();
			const lotQualifier = expiresText ? `expires ${expiresText}` : amountText || undefined;
			map.set(item.id, {
				useFirst:
					!editing && !depleted && expiry === 'soon' && item.quantity > 0
						? disambiguateUseFirst(prefixSafeLabel('Use first', name, lotQualifier))
						: undefined,
				restock:
					!editing && depleted ? disambiguateRestock(prefixSafeLabel('Restock', name)) : undefined,
				edit: !editing ? disambiguateEdit(prefixSafeLabel('Edit', name)) : undefined,
				remove: disambiguateRemove(prefixSafeLabel('Remove', name))
			});
		}
		return map;
	});
	let pantryCategories = $derived(listPantryCategories(pantry, pantryCategory));
	let pantryCategorySuggestions = $derived(buildPantryCategorySuggestions(pantryCategories));
	let expiryOptions = $derived(buildPantryExpiryOptions(pantry));

	function handleCategoryScroll() {
		if (onSyncCategoryOverflow) {
			onSyncCategoryOverflow();
			return;
		}
		pantryCategoryOverflow = measureFilterTabsOverflow(pantryCategoryTabs);
	}

	function activeFocusDoc() {
		return typeof document !== 'undefined' ? document : null;
	}

	async function startPantryEdit(item: AppState['pantry'][number]) {
		if (onStartEdit) {
			await onStartEdit(item);
			return;
		}
		const switched = switchPantryDraft(pantry, pantryDraft, item);
		if (switched.pantry !== pantry) pantry = switched.pantry;
		pantryDraft = switched.draft;
		await tick();
		focusFirstMatching(
			['.pantry-row.editing .pantry-name-input', '.pantry-row.editing input[type="number"]'],
			activeFocusDoc()
		);
	}

	async function savePantryEdit(restoreFocus = true) {
		if (onSaveEdit) {
			await onSaveEdit(restoreFocus);
			return;
		}
		const draft = pantryDraft;
		if (!draft) return;
		const editedId = draft.id;
		const previousIds = visiblePantry.map((entry) => entry.id);
		const nextPantry = applyPantryDraft(pantry, draft);
		pantry = nextPantry;
		pantryDraft = null;
		if (!restoreFocus) return;
		const survivingIds = filterPantryItems(nextPantry, {
			query: pantryQuery,
			category: pantryCategory,
			expiry: pantryFilter
		}).map((entry) => entry.id);
		if (!survivingIds.length) onAnnounceFilter?.();
		const nextRowId = resolveNextSurvivingRowId(previousIds, editedId, survivingIds);
		await tick();
		focusFirstMatching(pantryFocusSelectors(nextRowId, 'edit'), activeFocusDoc());
	}

	async function cancelPantryEdit() {
		if (onCancelEdit) {
			await onCancelEdit();
			return;
		}
		const editedId = pantryDraft?.id;
		pantryDraft = null;
		if (editedId) {
			await tick();
			focusFirstMatching(pantryFocusSelectors(editedId, 'edit'), activeFocusDoc());
		}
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
		const previousIds = visiblePantry.map((entry) => entry.id);
		if (pantryDraft?.id === item.id) pantryDraft = null;
		const nextPantry = pantry.filter((entry) => entry.id !== item.id);
		pantry = nextPantry;
		const survivingIds = filterPantryItems(nextPantry, {
			query: pantryQuery,
			category: pantryCategory,
			expiry: pantryFilter
		}).map((entry) => entry.id);
		if (!survivingIds.length) onAnnounceFilter?.();
		const nextRowId = resolveNextSurvivingRowId(previousIds, item.id, survivingIds);
		await tick();
		focusFirstMatching(pantryFocusSelectors(nextRowId, 'remove'), activeFocusDoc());
	}

	async function clearDepletedItems() {
		commitInlineEdits();
		const previousIds = visiblePantry.map((entry) => entry.id);
		const firstDepletedId =
			visiblePantry.find((item) => Number.isFinite(item.quantity) && item.quantity <= 0)?.id ?? '';
		const nextPantry = pantry.filter(
			(item) => !(Number.isFinite(item.quantity) && item.quantity <= 0)
		);
		pantry = nextPantry;
		onAnnounceFilter?.();
		const survivingIds = filterPantryItems(nextPantry, {
			query: pantryQuery,
			category: pantryCategory,
			expiry: pantryFilter
		}).map((entry) => entry.id);
		const nextRowId = resolveNextSurvivingRowId(previousIds, firstDepletedId, survivingIds);
		await tick();
		const doc = activeFocusDoc();
		if (hasLostFocus(doc)) {
			focusFirstMatching(pantryFocusSelectors(nextRowId, 'edit'), doc);
		}
	}

	function resetPantryFilters() {
		pantryQuery = '';
		pantryCategory = 'all';
		pantryFilter = 'all';
	}
</script>

<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
	<div>
		<h1>Your pantry<span class="heading-spark" aria-hidden="true">✳</span></h1>
		<p>Track ingredients and quantities you have on hand.</p>
	</div>
	<button class="primary" data-pantry-add onclick={onAddIngredients}
		><Plus size={18} aria-hidden="true" /> {ACTION_LABELS.addIngredients}</button
	>
</section>
<div class="pantry-summary">
	<span class="pantry-summary-meta"
		><span><b>{pantry.length}</b> ingredients</span
		>{#if pantry.some((item) => Number.isFinite(item.quantity) && item.quantity <= 0)}<span
				class="depleted-actions"
				><button
					class="text-button restock-depleted"
					use:focusHandoff={{ within: '.pantry-summary', target: 'button' }}
					onclick={() => void onRestock()}
					><ShoppingBasket size={16} />Restock depleted items</button
				><button
					class="text-button"
					use:focusHandoff={{ within: '.pantry-summary', target: 'button' }}
					onclick={() => void clearDepletedItems()}>Clear depleted items</button
				></span
			>{/if}{#if hasSampleRecords}<button
				class="text-button"
				aria-label={prefixSafeLabel('Clear sample data', 'across the kitchen')}
				use:focusHandoff={{ within: '.pantry-summary', target: 'button' }}
				onclick={onFreshKitchen}>Clear sample data</button
			>{/if}</span
	>
	<div>
		<button
			class="secondary"
			type="button"
			aria-busy={scanBusy}
			use:busyAction={scanBusy || busy || voiceBusy}
			onclick={() => {
				if (!scanBusy && !busy && !voiceBusy) onScanClick();
			}}><Camera size={17} aria-hidden="true" /> {scanIngredientsLabel(scanBusy)}</button
		><button
			class="secondary"
			type="button"
			use:busyAction={busy || voiceBusy}
			onclick={() => {
				if (!busy && !voiceBusy) onDictate();
			}}><Mic size={17} aria-hidden="true" /> {ACTION_LABELS.dictateIngredients}</button
		>
	</div>
</div>
{#if scanBusy}<div class="scan-status" in:revealMotion>
		<span><RefreshCw size={17} class="scan-spin" />Scanning photo for ingredients…</span>
		<button
			class="secondary"
			type="button"
			use:focusHandoff={{
				target: '.pantry-summary div button',
				fallback: '#kitchen-content'
			}}
			onclick={onCancelScan}>Cancel</button
		>
	</div>{/if}
<div class="pantry-controls">
	<div class="pantry-filter-bar">
		<div class="search-box pantry-search" class:has-clear={pantryQuery.length > 0}>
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
					use:focusHandoff={{ within: '.search-box', target: 'input' }}
					onclick={() => {
						pantryQuery = '';
						onAnnounceFilter?.();
					}}><X size={16} aria-hidden="true" /></button
				>{/if}
		</div>
		<div class="expiry-filters" role="group" aria-label="Filter pantry by expiry">
			{#each expiryOptions as option}<ToggleButton
					class={{ active: pantryFilter === option.id }}
					pressed={pantryFilter === option.id}
					onclick={() => {
						pantryFilter = option.id;
						onAnnounceFilter?.();
					}}
					><span>{option.label}</span><span class="visually-hidden">{', '}</span><span
						class="filter-count"
						>{option.count}<span class="visually-hidden"
							>{` ${option.count === 1 ? 'item' : 'items'}`}</span
						></span
					></ToggleButton
				>{/each}
		</div>
	</div>
	{#if pantryCategories.length}<div
			class="filter-tabs-scroll"
			class:can-scroll-left={pantryCategoryOverflow.left}
			class:can-scroll-right={pantryCategoryOverflow.right}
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
					}}>All categories</ToggleButton
				>{#each pantryCategories as category (category.key)}<ToggleButton
						data-category={category.key}
						class={{ active: pantryCategory.toLowerCase() === category.key }}
						pressed={pantryCategory.toLowerCase() === category.key}
						onclick={() => {
							pantryCategory =
								pantryCategory.toLowerCase() === category.key ? 'all' : category.label;
							onAnnounceFilter?.();
						}}
						><span>{category.label}</span><span class="visually-hidden">{', '}</span><span
							class="filter-count"
							>{category.count}<span class="visually-hidden"
								>{` ${category.count === 1 ? 'item' : 'items'}`}</span
							></span
						></ToggleButton
					>{/each}
			</div>
		</div>{/if}
</div>
<div class="pantry-table">
	{#if pantryDraft}<datalist id="pantry-category-suggestions">
			{#each pantryCategorySuggestions as suggestion}<option value={suggestion}></option>{/each}
		</datalist>{/if}
	{#if visiblePantry.length}<div class="table-head" aria-hidden="true">
			<span>INGREDIENT</span><span>AMOUNT</span><span>BEST BEFORE</span><span></span>
		</div>
		<div class="pantry-list" role="list" aria-label="Pantry ingredients">
			{#each visiblePantry as item (item.id)}{@const expiry = expiryStatus(
					item.expires
				)}{@const itemDomId = encodeURIComponent(item.id)}{@const depleted =
					Number.isFinite(item.quantity) && item.quantity <= 0}{@const rowLabels =
					pantryRowLabels.get(item.id)}
				<div
					class="pantry-row"
					class:editing={pantryDraft?.id === item.id}
					role="listitem"
					animate:flip={{ duration: motionDuration(200) }}
					in:revealMotion|global={{ y: 8, duration: 200 }}
					out:fadeMotion={{ duration: 120 }}
				>
					{#if pantryDraft?.id === item.id}<form
							class="pantry-edit-form"
							novalidate
							onsubmit={(event) => {
								event.preventDefault();
								void savePantryEdit();
							}}
						>
							<div class="pantry-edit-header">
								<span class="pantry-ingredient">
									<span class="ingredient-symbol" aria-hidden="true"
										>{ingredientEmoji(pantryDraft?.name?.trim() || item.name)}</span
									><span class="ingredient-title-line"
										><label class="visually-hidden" for={`pantry-name-${itemDomId}`}
											>Ingredient name for <span id={`pantry-item-${itemDomId}`}>{item.name}</span
											></label
										><input
											id={`pantry-name-${itemDomId}`}
											class="pantry-name-input"
											type="text"
											maxlength="200"
											bind:value={
												() => pantryDraft?.name ?? '',
												(value) => {
													if (pantryDraft) pantryDraft.name = value;
												}
											}
											use:focusHandoff={{
												row: '.pantry-row',
												target: '.pantry-edit-button',
												fallback:
													'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
											}}
											onkeydown={handlePantryInputKeydown}
										/>{#if item.sample}<small class="sample-badge">Sample</small>{/if}</span
									>
								</span>
								<div class="pantry-edit-actions">
									<button
										type="submit"
										class="primary pantry-done-button"
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
										}}>Done</button
									><button
										type="button"
										class="secondary pantry-cancel-button"
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
										}}
										onclick={() => void cancelPantryEdit()}>Cancel</button
									><button
										type="button"
										class="icon-button pantry-remove-button"
										data-pantry-remove={item.id}
										aria-label={rowLabels?.remove ?? prefixSafeLabel('Remove', item.name)}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button, .pantry-remove-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-footer button'
										}}
										onclick={() => void removePantryItem(item)}
										><X size={16} aria-hidden="true" /></button
									>
								</div>
							</div>
							<div
								class="pantry-edit-fields"
								role="group"
								aria-labelledby={`pantry-item-${itemDomId}`}
							>
								<div class="pantry-field">
									<label class="pantry-field-label" for={`pantry-amount-${itemDomId}`}
										><span>Amount</span><span class="visually-hidden">{` of ${item.name}`}</span
										></label
									><input
										id={`pantry-amount-${itemDomId}`}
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
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
										}}
										onkeydown={handlePantryInputKeydown}
									/>
								</div>
								<div class="pantry-field">
									<label class="pantry-field-label" for={`pantry-unit-${itemDomId}`}
										><span>Unit</span><span class="visually-hidden">{` for ${item.name}`}</span
										></label
									><input
										id={`pantry-unit-${itemDomId}`}
										type="text"
										maxlength="40"
										bind:value={
											() => pantryDraft?.unit ?? '',
											(value) => {
												if (pantryDraft) pantryDraft.unit = value;
											}
										}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
										}}
										onkeydown={handlePantryInputKeydown}
									/>
								</div>
								<div class="pantry-field">
									<label class="pantry-field-label" for={`pantry-category-${itemDomId}`}
										><span>Category</span><span class="visually-hidden">{` for ${item.name}`}</span
										></label
									><input
										id={`pantry-category-${itemDomId}`}
										type="text"
										maxlength="100"
										list="pantry-category-suggestions"
										bind:value={
											() => pantryDraft?.category ?? '',
											(value) => {
												if (pantryDraft) pantryDraft.category = value;
											}
										}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
										}}
										onkeydown={handlePantryInputKeydown}
									/>
								</div>
								<div class="pantry-field">
									<label class="pantry-field-label" for={`pantry-expiry-${itemDomId}`}
										><span>Best before</span><span class="visually-hidden"
											>{` for ${item.name}`}</span
										></label
									><input
										id={`pantry-expiry-${itemDomId}`}
										type="date"
										bind:value={
											() => pantryDraft?.expires ?? '',
											(value) => {
												if (pantryDraft) pantryDraft.expires = value;
											}
										}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'[data-pantry-reset-filters], [data-pantry-add], .pantry-search input, .pantry-footer button'
										}}
										onkeydown={handlePantryInputKeydown}
									/>
								</div>
							</div>
						</form>{:else}<span class="pantry-ingredient">
							<span class="ingredient-symbol" aria-hidden="true">{ingredientEmoji(item.name)}</span
							><span class="ingredient-meta"
								><span class="ingredient-title-line"
									><b id={`pantry-item-${itemDomId}`} class="pantry-name">{item.name}</b
									>{#if item.sample}<small class="sample-badge">Sample</small>{/if}</span
								><span class="ingredient-tags"
									><span class="category-badge">{item.category.trim() || 'Pantry'}</span
									>{#if depleted}<button
											type="button"
											class="text-button restock-item"
											data-pantry-restock={item.id}
											aria-label={rowLabels?.restock ?? prefixSafeLabel('Restock', item.name)}
											use:focusHandoff={{
												row: '.pantry-row',
												target: '.restock-item, .pantry-edit-button',
												fallback:
													'[data-pantry-reset-filters], [data-pantry-add], .pantry-footer button'
											}}
											onclick={() => void onRestock([item.id])}
											><ShoppingBasket size={14} />Restock</button
										>{:else if expiry === 'soon' && item.quantity > 0}<button
											type="button"
											class="text-button use-first"
											aria-label={rowLabels?.useFirst ?? prefixSafeLabel('Use first', item.name)}
											use:focusHandoff={{
												target: '.discover-pantry-bar button, .filter-tabs button.active',
												fallback: '#kitchen-content'
											}}
											onclick={() => onUseFirst([item])}
											><Sparkles size={14} aria-hidden="true" />Use first</button
										>{/if}</span
								></span
							>
						</span><span class="pantry-amount"
							>{formatRecipeQuantity(item.quantity)}{item.unit ? ` ${item.unit}` : ''}</span
						><span class="pantry-expiry"
							><small
								class="expiry-badge"
								class:depleted
								class:expired={!depleted && expiry === 'expired'}
								class:soon={!depleted && expiry === 'soon'}
								>{depleted ? 'Depleted' : expiryBadgeLabel(expiry)}</small
							>{#if item.expires}<small class="pantry-date">{item.expires}</small>{/if}</span
						>
						<div
							class="pantry-row-actions"
							role="group"
							aria-labelledby={`pantry-item-${itemDomId}`}
						>
							<button
								type="button"
								class="text-button pantry-edit-button"
								data-pantry-edit={item.id}
								aria-label={rowLabels?.edit ?? prefixSafeLabel('Edit', item.name)}
								use:focusHandoff={{
									within: '.pantry-row',
									target: '.pantry-name-input, input[type="number"]'
								}}
								onclick={() => void startPantryEdit(item)}>Edit</button
							><button
								type="button"
								class="icon-button pantry-remove-button"
								data-pantry-remove={item.id}
								aria-label={rowLabels?.remove ?? prefixSafeLabel('Remove', item.name)}
								use:focusHandoff={{
									row: '.pantry-row',
									target: '.pantry-edit-button, .pantry-remove-button',
									fallback: '[data-pantry-reset-filters], [data-pantry-add], .pantry-footer button'
								}}
								onclick={() => void removePantryItem(item)}
								><X size={16} aria-hidden="true" /></button
							>
						</div>{/if}
				</div>{/each}
		</div>{/if}
</div>
{#if !pantry.length}<div class="empty-state">
		<Carrot size={40} />
		<h2>No ingredients yet</h2>
		<p>Add a few things from your fridge to get started.</p>
	</div>{:else if !visiblePantry.length}<div class="empty-state filtered-pantry-empty">
		<Carrot size={34} />
		<h2>No matching ingredients</h2>
		<p>Try another search, category, or expiry filter.</p>
		<button
			type="button"
			class="secondary"
			data-pantry-reset-filters
			use:focusHandoff={{
				target: '.pantry-search input, .expiry-filters button.active',
				fallback: '#kitchen-content'
			}}
			onclick={() => {
				resetPantryFilters();
				onAnnounceFilter?.();
			}}>Reset filters</button
		>
	</div>{/if}
<div class="pantry-footer">
	<button
		class="primary"
		use:focusHandoff={{
			target: '.discover-pantry-bar button, .filter-tabs button.active',
			fallback: '#kitchen-content'
		}}
		onclick={onCookFromPantry}><Sparkles size={17} /> Cook from my pantry</button
	>
</div>

<style>
	.scan-status {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 12px 14px;
		margin: 14px 0 16px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-left: 3px solid var(--green);
		font-size: 14px;
	}
	.scan-status > span {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
		font-weight: 500;
	}
	.scan-status button {
		min-width: 46px;
		min-height: 46px;
		padding: 10px 16px;
		background: var(--surface);
	}
	.scan-status :global(.scan-spin) {
		animation: gentle-turn 1.4s linear infinite;
	}
	@media (prefers-reduced-motion: reduce) {
		.scan-status :global(.scan-spin) {
			animation: none;
		}
	}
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
	.pantry-categories {
		position: relative;
		padding-bottom: 4px;
	}
	.pantry-categories :global(button) {
		min-width: 44px;
		min-height: 44px;
	}
	.pantry-summary-meta {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 18px;
	}
	.pantry-summary-meta > button {
		min-height: 44px;
		min-width: 44px;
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
	.category-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 7px;
		background: var(--wash);
		color: var(--muted);
		font-size: 12px;
		line-height: 1.35;
	}
	.pantry-amount {
		font-weight: 500;
		overflow-wrap: anywhere;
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
	.depleted-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 14px;
	}
	.depleted-actions button {
		min-height: 44px;
		min-width: 44px;
	}
	.pantry-row-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 4px;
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
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.pantry-edit-header > .pantry-ingredient {
		flex: 1 1 220px;
		min-width: 0;
	}
	.pantry-edit-header .ingredient-title-line {
		flex: 1 1 auto;
		min-width: 0;
	}
	.pantry-name-input {
		flex: 1 1 160px;
		min-width: 0;
		min-height: 40px;
		padding: 7px 9px;
		font-size: 14px;
		font-weight: 500;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--control-border);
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
		grid-template-columns: minmax(90px, 0.8fr) minmax(100px, 1fr) minmax(130px, 1.2fr) minmax(
				140px,
				1.2fr
			);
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
		.ingredient-meta {
			flex-direction: row;
			flex-wrap: wrap;
			align-items: center;
			gap: 3px 7px;
		}
		.pantry-amount {
			font-size: 13px;
			color: var(--ink);
			white-space: nowrap;
		}
		.pantry-expiry {
			flex-direction: row;
			align-items: center;
			flex-wrap: wrap;
			gap: 5px;
		}
		.pantry-expiry::before {
			content: '·';
			color: var(--muted);
			font-size: 12px;
		}
		.use-first,
		.restock-item {
			min-height: 44px;
			min-width: 44px;
			padding: 6px 4px;
		}
		.pantry-row-actions {
			gap: 2px;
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
		.pantry-edit-header > .pantry-ingredient {
			flex: 1 1 100%;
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
		.pantry-name-input,
		.pantry-field input {
			min-height: 44px;
			padding: 8px;
			font-size: 16px;
		}
	}
</style>

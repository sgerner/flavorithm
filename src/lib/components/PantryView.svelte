<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import { Camera, Carrot, Mic, Plus, Search, ShoppingBasket, Sparkles, X } from '@lucide/svelte';
	import { ACTION_LABELS, scanIngredientsLabel } from '#lib/action-labels.ts';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel
	} from '#lib/aria-labels.ts';
	import PantryExpiryToggles from '#lib/components/PantryExpiryToggles.svelte';
	import ScanStatusBanner from '#lib/components/ScanStatusBanner.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import {
		createPantryEditController,
		expiryStatus,
		filterPantryItems,
		listPantryCategories,
		type PantryDraft
	} from '#lib/kitchen-workflows.ts';
	import { fadeMotion, motionDuration, prefersReducedMotion, revealMotion } from '#lib/motion.ts';
	import {
		measureFilterTabsOverflow,
		observeFilterTabsOverflow,
		scrollActiveFilterTabIntoView
	} from '#lib/recipe-collection.ts';
	import type { Ingredient } from '#lib/types.ts';

	interface Props {
		pantry?: Ingredient[];
		pantryFilter?: string;
		pantryQuery?: string;
		pantryCategory?: string;
		pantryDraft?: PantryDraft | null;
		hasSampleRecords?: boolean;
		scanBusy?: boolean;
		busy?: boolean;
		voiceBusy?: boolean;
		expiryFilters?: Snippet;
		onOpenAddModal?: () => void;
		onRestock?: (ids?: string[]) => void;
		onClearSample?: () => void;
		onScanPhotoClick?: () => void;
		onCancelScan?: () => void;
		onDictate?: () => void;
		onUseFirst?: (items: Ingredient[]) => void;
		onCookFromPantry?: () => void;
	}

	let {
		pantry = $bindable<Ingredient[]>([]),
		pantryFilter = $bindable('all'),
		pantryQuery = $bindable(''),
		pantryCategory = $bindable('all'),
		pantryDraft = $bindable<PantryDraft | null>(null),
		hasSampleRecords = false,
		scanBusy = false,
		busy = false,
		voiceBusy = false,
		expiryFilters,
		onOpenAddModal = () => {},
		onRestock = () => {},
		onClearSample = () => {},
		onScanPhotoClick = () => {},
		onCancelScan = () => {},
		onDictate = () => {},
		onUseFirst = () => {},
		onCookFromPantry = () => {}
	}: Props = $props();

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
	let pantryCategorySuggestions = $derived(
		[
			'Produce',
			'Grains',
			'Oils & condiments',
			'Canned goods',
			'Dairy & eggs',
			'Spices',
			'Pantry',
			...pantryCategories.map((entry) => entry.label)
		].filter(
			(label, index, all) =>
				all.findIndex((candidate) => candidate.toLowerCase() === label.toLowerCase()) === index
		)
	);

	let pantryCategoryTabs = $state<HTMLDivElement | null>(null);
	let pantryCategoryOverflow = $state(measureFilterTabsOverflow(null));

	export function syncPantryCategoryOverflow() {
		pantryCategoryOverflow = measureFilterTabsOverflow(pantryCategoryTabs);
	}

	export function setPantryCategoryTabsForTest(el: HTMLDivElement | null) {
		pantryCategoryTabs = el;
	}

	export function getPantryCategoryOverflow() {
		return pantryCategoryOverflow;
	}

	export function getPantryCategories() {
		return pantryCategories;
	}

	$effect(() => {
		const currentCategory = pantryCategory;
		const _categories = pantryCategories;
		const container = pantryCategoryTabs;
		if (!container) return;
		void _categories;
		let cancelled = false;
		void tick().then(() => {
			if (cancelled || pantryCategoryTabs !== container) return;
			pantryCategoryOverflow = scrollActiveFilterTabIntoView(
				container,
				currentCategory,
				prefersReducedMotion()
			);
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		const container = pantryCategoryTabs;
		if (!container || typeof window === 'undefined') {
			pantryCategoryOverflow = measureFilterTabsOverflow(null);
			return;
		}
		return observeFilterTabsOverflow(container, syncPantryCategoryOverflow, {
			isCurrent: () => pantryCategoryTabs === container,
			env: {
				window,
				document: typeof document !== 'undefined' ? document : undefined,
				ResizeObserver: typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined
			}
		});
	});

	$effect(() => {
		if (pantryDraft && !pantry.some((item) => item.id === pantryDraft?.id)) {
			pantryDraft = null;
		}
	});

	function ingredientEmoji(name: string) {
		return /tomato/i.test(name)
			? '🍅'
			: /lemon/i.test(name)
				? '🍋'
				: /spinach|basil|kale/i.test(name)
					? '🌿'
					: /egg/i.test(name)
						? '🥚'
						: '✳';
	}

	function expiryBadgeLabel(status: ReturnType<typeof expiryStatus>) {
		return status === 'expired'
			? 'Expired'
			: status === 'soon'
				? 'Use soon'
				: status === 'fresh'
					? 'In date'
					: 'No date';
	}

	export function resetPantryFilters() {
		pantryQuery = '';
		pantryCategory = 'all';
		pantryFilter = 'all';
	}

	const editController = createPantryEditController({
		getPantry: () => pantry,
		setPantry: (next) => {
			pantry = next;
		},
		getDraft: () => pantryDraft,
		setDraft: (next) => {
			pantryDraft = next;
		},
		afterStateChange: () => tick()
	});

	export const startPantryEdit = editController.startPantryEdit;
	export const savePantryEdit = editController.savePantryEdit;
	export const cancelPantryEdit = editController.cancelPantryEdit;
	export const handlePantryInputKeydown = editController.handlePantryInputKeydown;

	function removePantryItem(item: Ingredient) {
		if (pantryDraft?.id === item.id) pantryDraft = null;
		pantry = pantry.filter((entry) => entry.id !== item.id);
	}

	function clearDepletedItems() {
		if (pantryDraft) void savePantryEdit(false);
		pantry = pantry.filter((item) => !(Number.isFinite(item.quantity) && item.quantity <= 0));
	}
</script>

<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
	<div>
		<h1>Your pantry<span class="heading-spark" aria-hidden="true">✳</span></h1>
		<p>Track ingredients and quantities you have on hand.</p>
	</div>
	<button class="primary" onclick={onOpenAddModal}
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
					onclick={() => onRestock()}><ShoppingBasket size={16} />Restock depleted items</button
				><button
					class="text-button"
					use:focusHandoff={{ within: '.pantry-summary', target: 'button' }}
					onclick={clearDepletedItems}>Clear depleted items</button
				></span
			>{/if}{#if hasSampleRecords}<button
				class="text-button"
				aria-label={prefixSafeLabel('Clear sample data', 'across the kitchen')}
				use:focusHandoff={{ within: '.pantry-summary', target: 'button' }}
				onclick={onClearSample}>Clear sample data</button
			>{/if}</span
	>
	<div>
		<button
			class="secondary"
			type="button"
			aria-busy={scanBusy}
			use:busyAction={scanBusy || busy || voiceBusy}
			onclick={onScanPhotoClick}
			><Camera size={17} aria-hidden="true" /> {scanIngredientsLabel(scanBusy)}</button
		><button class="secondary" type="button" use:busyAction={busy || voiceBusy} onclick={onDictate}
			><Mic size={17} aria-hidden="true" /> {ACTION_LABELS.dictateIngredients}</button
		>
	</div>
</div>
{#if scanBusy}<ScanStatusBanner
		handoffTarget=".pantry-summary div button"
		handoffFallback="#kitchen-content"
		oncancel={onCancelScan}
	/>{/if}
<div class="pantry-controls">
	<div class="pantry-filter-bar">
		<div class="search-box pantry-search" class:has-clear={pantryQuery.length > 0}>
			<Search size={17} aria-hidden="true" /><input
				type="search"
				aria-label="Search pantry"
				placeholder="Search pantry"
				bind:value={pantryQuery}
			/>{#if pantryQuery}<button
					type="button"
					class="search-clear"
					aria-label="Clear search"
					use:focusHandoff={{ within: '.search-box', target: 'input' }}
					onclick={() => (pantryQuery = '')}><X size={16} aria-hidden="true" /></button
				>{/if}
		</div>
		{#if expiryFilters}
			{@render expiryFilters()}
		{:else}
			<div class="expiry-filters" role="group" aria-label="Filter pantry by expiry">
				<PantryExpiryToggles {pantry} bind:pantryFilter />
			</div>
		{/if}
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
				onscroll={syncPantryCategoryOverflow}
			>
				<ToggleButton
					data-category="all"
					class={{ active: pantryCategory === 'all' }}
					pressed={pantryCategory === 'all'}
					onclick={() => (pantryCategory = 'all')}>All categories</ToggleButton
				>{#each pantryCategories as category (category.key)}<ToggleButton
						data-category={category.key}
						class={{ active: pantryCategory.toLowerCase() === category.key }}
						pressed={pantryCategory.toLowerCase() === category.key}
						onclick={() =>
							(pantryCategory =
								pantryCategory.toLowerCase() === category.key ? 'all' : category.label)}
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
										>{ingredientEmoji(pantryDraft.name || item.name)}</span
									><span class="ingredient-title-line"
										><label class="visually-hidden" for={`pantry-name-${itemDomId}`}
											>Ingredient name for <span id={`pantry-item-${itemDomId}`}>{item.name}</span
											></label
										><input
											id={`pantry-name-${itemDomId}`}
											class="pantry-name-input"
											type="text"
											maxlength="200"
											bind:value={pantryDraft.name}
											use:focusHandoff={{
												row: '.pantry-row',
												target: '.pantry-edit-button',
												fallback:
													'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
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
												'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
										}}>Done</button
									><button
										type="button"
										class="secondary pantry-cancel-button"
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
										}}
										onclick={() => cancelPantryEdit()}>Cancel</button
									><button
										type="button"
										class="icon-button pantry-remove-button"
										aria-label={rowLabels?.remove ?? prefixSafeLabel('Remove', item.name)}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-remove-button',
											fallback:
												'.filtered-pantry-empty button, .pantry-footer button, .page-heading button'
										}}
										onclick={() => removePantryItem(item)}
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
										bind:value={pantryDraft.quantity}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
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
										bind:value={pantryDraft.unit}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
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
										bind:value={pantryDraft.category}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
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
										bind:value={pantryDraft.expires}
										use:focusHandoff={{
											row: '.pantry-row',
											target: '.pantry-edit-button',
											fallback:
												'.filtered-pantry-empty button, .pantry-search input, .pantry-footer button'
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
											aria-label={rowLabels?.restock ?? prefixSafeLabel('Restock', item.name)}
											use:focusHandoff={{
												row: '.pantry-row',
												target: '.restock-item, .pantry-edit-button',
												fallback:
													'.filtered-pantry-empty button, .pantry-footer button, .page-heading button'
											}}
											onclick={() => onRestock([item.id])}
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
								onclick={() => startPantryEdit(item)}>Edit</button
							><button
								type="button"
								class="icon-button pantry-remove-button"
								aria-label={rowLabels?.remove ?? prefixSafeLabel('Remove', item.name)}
								use:focusHandoff={{
									row: '.pantry-row',
									target: '.pantry-remove-button',
									fallback:
										'.filtered-pantry-empty button, .pantry-footer button, .page-heading button'
								}}
								onclick={() => removePantryItem(item)}><X size={16} aria-hidden="true" /></button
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
			use:focusHandoff={{
				target: '.pantry-search input, .expiry-filters button.active',
				fallback: '#kitchen-content'
			}}
			onclick={resetPantryFilters}>Reset filters</button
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

<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import { Camera, Carrot, Mic, Plus, Search, ShoppingBasket, Sparkles, X } from '@lucide/svelte';
	import PantryExpiryToggles from '#lib/components/PantryExpiryToggles.svelte';
	import ScanStatusBanner from '#lib/components/ScanStatusBanner.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import {
		applyPantryDraft,
		expiryStatus,
		filterPantryItems,
		listPantryCategories,
		type PantryDraft
	} from '#lib/kitchen-workflows.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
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

	function resetPantryFilters() {
		pantryQuery = '';
		pantryCategory = 'all';
		pantryFilter = 'all';
	}

	async function startPantryEdit(item: Ingredient) {
		pantryDraft = {
			id: item.id,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category.trim() || 'Pantry',
			expires: item.expires ?? ''
		};
		await tick();
		document.querySelector<HTMLInputElement>('.pantry-row.editing input[type="number"]')?.focus();
	}

	async function savePantryEdit(restoreFocus = true) {
		const draft = pantryDraft;
		if (!draft) return;
		pantry = applyPantryDraft(pantry, draft);
		const editedId = draft.id;
		pantryDraft = null;
		if (!restoreFocus) return;
		await tick();
		document
			.querySelector<HTMLButtonElement>(`[data-pantry-edit="${CSS.escape(editedId)}"]`)
			?.focus();
	}

	async function cancelPantryEdit() {
		const editedId = pantryDraft?.id;
		pantryDraft = null;
		if (editedId) {
			await tick();
			document
				.querySelector<HTMLButtonElement>(`[data-pantry-edit="${CSS.escape(editedId)}"]`)
				?.focus();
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
	<button class="primary" onclick={onOpenAddModal}><Plus size={18} /> Add ingredients</button>
</section>
<div class="pantry-summary">
	<span class="pantry-summary-meta"
		><span><b>{pantry.length}</b> ingredients</span
		>{#if pantry.some((item) => Number.isFinite(item.quantity) && item.quantity <= 0)}<span
				class="depleted-actions"
				><button class="text-button restock-depleted" onclick={() => onRestock()}
					><ShoppingBasket size={16} />Restock depleted items</button
				><button class="text-button" onclick={clearDepletedItems}>Clear depleted items</button
				></span
			>{/if}{#if hasSampleRecords}<button class="text-button" onclick={onClearSample}
				>Clear sample data</button
			>{/if}</span
	>
	<div>
		<button
			class="secondary"
			type="button"
			aria-busy={scanBusy}
			disabled={scanBusy || busy || voiceBusy}
			onclick={onScanPhotoClick}
			><Camera size={17} /> {scanBusy ? 'Scanning photo…' : 'Scan a photo'}</button
		><button class="secondary" type="button" disabled={busy || voiceBusy} onclick={onDictate}
			><Mic size={17} /> Tell us what you have</button
		>
	</div>
</div>
{#if scanBusy}<ScanStatusBanner oncancel={onCancelScan} />{/if}
<div class="pantry-controls">
	<div class="pantry-filter-bar">
		<label class="search-box pantry-search">
			<Search size={17} aria-hidden="true" /><span class="visually-hidden">Search pantry</span
			><input type="search" placeholder="Search pantry" bind:value={pantryQuery} />
		</label>
		{#if expiryFilters}
			{@render expiryFilters()}
		{:else}
			<div class="expiry-filters" role="group" aria-label="Filter pantry by expiry">
				<PantryExpiryToggles {pantry} bind:pantryFilter />
			</div>
		{/if}
	</div>
	{#if pantryCategories.length}<div
			class="filter-tabs pantry-categories"
			role="group"
			aria-label="Filter pantry by category"
		>
			<ToggleButton
				class={{ active: pantryCategory === 'all' }}
				pressed={pantryCategory === 'all'}
				onclick={() => (pantryCategory = 'all')}>All categories</ToggleButton
			>{#each pantryCategories as category (category.key)}<ToggleButton
					class={{ active: pantryCategory.toLowerCase() === category.key }}
					pressed={pantryCategory.toLowerCase() === category.key}
					onclick={() =>
						(pantryCategory =
							pantryCategory.toLowerCase() === category.key ? 'all' : category.label)}
					>{category.label}</ToggleButton
				>{/each}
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
					Number.isFinite(item.quantity) && item.quantity <= 0}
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
										>{ingredientEmoji(item.name)}</span
									><span class="ingredient-title-line"
										><b id={`pantry-item-${itemDomId}`} class="pantry-name">{item.name}</b
										>{#if item.sample}<small class="sample-badge">Sample</small>{/if}</span
									>
								</span>
								<div class="pantry-edit-actions">
									<button type="submit" class="primary pantry-done-button">Done</button><button
										type="button"
										class="secondary pantry-cancel-button"
										onclick={() => cancelPantryEdit()}>Cancel</button
									><button
										type="button"
										class="icon-button pantry-remove-button"
										aria-label={`Remove ${item.name}`}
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
											aria-label={`Restock ${item.name}`}
											onclick={() => onRestock([item.id])}
											><ShoppingBasket size={14} />Restock</button
										>{:else if expiry === 'soon' && item.quantity > 0}<button
											type="button"
											class="text-button use-first"
											onclick={() => onUseFirst([item])}
											><Sparkles size={14} aria-hidden="true" />Use first</button
										>{/if}</span
								></span
							>
						</span><span class="pantry-amount"
							>{item.quantity}{item.unit ? ` ${item.unit}` : ''}</span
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
								aria-label={`Edit ${item.name}`}
								onclick={() => startPantryEdit(item)}>Edit</button
							><button
								type="button"
								class="icon-button pantry-remove-button"
								aria-label={`Remove ${item.name}`}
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
		<button type="button" class="secondary" onclick={resetPantryFilters}>Reset filters</button>
	</div>{/if}
<div class="pantry-footer">
	<button class="primary" onclick={onCookFromPantry}
		><Sparkles size={17} /> Cook from my pantry</button
	>
</div>

<style>
	.pantry-controls {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin: 18px 0 10px;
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
		width: 100%;
		min-width: 0;
		font-size: 14px;
		padding: 9px 10px;
	}
	.pantry-categories {
		padding-bottom: 4px;
	}
	.expiry-filters {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		margin: 0;
	}
	.expiry-filters :global(button) {
		min-height: 44px;
		display: inline-flex;
		align-items: center;
		gap: 9px;
		padding: 8px 12px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		font-size: 14px;
	}
	.expiry-filters :global(button.active) {
		padding: 7px 11px;
		background: var(--chip-active-bg);
		color: var(--ink);
		border: 2px solid var(--chip-active-border);
		font-weight: 700;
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
		.expiry-filters {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			width: 100%;
		}
		.expiry-filters :global(button) {
			justify-content: center;
			gap: 5px;
			padding-inline: 6px;
			font-size: 12px;
		}
		.expiry-filters :global(button.active) {
			padding-inline: 5px;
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
	@media (forced-colors: active) {
		.expiry-filters :global(button.active) {
			background: Highlight;
			color: HighlightText;
			border: 1px solid Highlight;
			forced-color-adjust: none;
		}
	}
</style>

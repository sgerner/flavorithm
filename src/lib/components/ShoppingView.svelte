<script lang="ts">
	import type { Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import { ArrowRight, Check, Mic, Plus, Share2, ShoppingBasket, X } from '@lucide/svelte';
	import { formatRecipeQuantity } from '#lib/domain.ts';
	import { focusHandoff } from '#lib/focus.ts';
	import {
		countRemainingShoppingItems,
		filterShoppingItems,
		type ShoppingFilter,
		type ShoppingItemDraft
	} from '#lib/kitchen-workflows.ts';
	import { fadeMotion, motionDuration, revealMotion } from '#lib/motion.ts';
	import type { ShoppingItem } from '#lib/types.ts';

	interface Props {
		shopping?: ShoppingItem[];
		shoppingFilter?: ShoppingFilter;
		shoppingText?: string;
		shoppingVoiceInput?: boolean;
		editingShoppingId?: string;
		editingShoppingDraft?: (ShoppingItemDraft & { id: string }) | null;
		shoppingMicButton?: HTMLButtonElement | undefined;
		voiceBusy?: boolean;
		showVoiceSession?: boolean;
		voiceSession?: Snippet;
		onExportList?: () => void;
		onAddQuickItem?: () => void;
		onDictateShopping?: () => void;
		onApplyShoppingEdit?: (item: ShoppingItem) => void;
		onClearEditingShoppingState?: () => void;
		onStartEditingShoppingItem?: (item: ShoppingItem) => void;
		onFinishEditingShoppingItem?: (item: ShoppingItem) => void;
		onRemoveShoppingItem?: (item: ShoppingItem) => void;
		onMovePurchasedToPantry?: () => void;
		onBrowseRecipes?: () => void;
	}

	let {
		shopping = $bindable<ShoppingItem[]>([]),
		shoppingFilter = $bindable<ShoppingFilter>('all'),
		shoppingText = $bindable(''),
		shoppingVoiceInput = $bindable(false),
		editingShoppingId = $bindable(''),
		editingShoppingDraft = $bindable<(ShoppingItemDraft & { id: string }) | null>(null),
		shoppingMicButton = $bindable<HTMLButtonElement | undefined>(undefined),
		voiceBusy = false,
		showVoiceSession = false,
		voiceSession,
		onExportList = () => {},
		onAddQuickItem = () => {},
		onDictateShopping = () => {},
		onApplyShoppingEdit = () => {},
		onClearEditingShoppingState = () => {},
		onStartEditingShoppingItem = () => {},
		onFinishEditingShoppingItem = () => {},
		onRemoveShoppingItem = () => {},
		onMovePurchasedToPantry = () => {},
		onBrowseRecipes = () => {}
	}: Props = $props();

	let remainingShoppingCount = $derived(countRemainingShoppingItems(shopping));
	let checkedCount = $derived(shopping.length - remainingShoppingCount);
	let visibleShopping = $derived(filterShoppingItems(shopping, shoppingFilter));

	function shoppingSourceLabel(sourceKey?: string) {
		if (sourceKey?.startsWith('recipe:')) return 'Recipe';
		if (sourceKey?.startsWith('week:')) return 'Meal plan';
		return 'Added by you';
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
		{#if shopping.length}
			<div class="section-line">
				<h2>Items to buy</h2>
				<span class="muted">{checkedCount} of {shopping.length} purchased</span>
			</div>
			<div
				class="shopping-progress"
				role="progressbar"
				aria-label="Shopping progress"
				aria-valuemin={0}
				aria-valuemax={shopping.length}
				aria-valuenow={checkedCount}
			>
				<span style={`width:${shopping.length ? (checkedCount / shopping.length) * 100 : 0}%`}
				></span>
			</div>
			<div class="shopping-filters" role="group" aria-label="Filter shopping list">
				{#each [{ id: 'all' as const, label: 'Show all', count: shopping.length }, { id: 'unpurchased' as const, label: 'Hide purchased', count: remainingShoppingCount }] as option}<button
						type="button"
						class:active={shoppingFilter === option.id}
						aria-pressed={shoppingFilter === option.id}
						onclick={() => {
							if (option.id === 'unpurchased' && editingShoppingId) {
								const active = shopping.find((entry) => entry.id === editingShoppingId);
								if (active?.checked) {
									onApplyShoppingEdit(active);
									onClearEditingShoppingState();
								}
							}
							shoppingFilter = option.id;
						}}>{option.label}<span class="filter-count">{option.count}</span></button
					>{/each}
			</div>
		{/if}
		{#if showVoiceSession && voiceSession}{@render voiceSession()}{/if}
		<form
			class="inline-add"
			onsubmit={(e) => {
				e.preventDefault();
				onAddQuickItem();
			}}
		>
			<Plus size={18} /><input
				aria-label="Add shopping item"
				placeholder="Anything else for the basket?"
				maxlength="2000"
				bind:value={shoppingText}
				oninput={() => {
					if (!shoppingText.trim()) shoppingVoiceInput = false;
				}}
			/><button
				bind:this={shoppingMicButton}
				type="button"
				class="icon-button"
				aria-label="Dictate shopping items"
				aria-disabled={voiceBusy || undefined}
				onclick={onDictateShopping}><Mic size={18} /></button
			><button type="submit" class="text-button">Add</button>
		</form>
		{#each visibleShopping as item (item.id)}<div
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
					aria-label={`Mark ${item.name} ${item.checked ? 'needed' : 'purchased'}`}
					use:focusHandoff={{
						row: '.shopping-row',
						target: '.check-box',
						fallback: '.shopping-complete button'
					}}
					onclick={() => {
						item.checked = !item.checked;
						if (shoppingFilter === 'unpurchased' && item.checked && editingShoppingId === item.id) {
							onApplyShoppingEdit(item);
							onClearEditingShoppingState();
						}
					}}
					>{#if item.checked}<Check size={16} />{/if}</button
				>
				{#if editingShoppingId === item.id && editingShoppingDraft?.id === item.id}<form
						class="shopping-edit-form"
						novalidate
						onsubmit={(e) => {
							e.preventDefault();
							onFinishEditingShoppingItem(item);
						}}
					>
						<div class="shopping-item-edit">
							<input
								class="shopping-name"
								data-shopping-name={item.id}
								aria-label="Shopping item name"
								bind:value={editingShoppingDraft.name}
								maxlength="200"
								onblur={() => {
									if (editingShoppingId === item.id) onApplyShoppingEdit(item);
								}}
							/><small class="shopping-source">{shoppingSourceLabel(item.sourceKey)}</small>
						</div>
						<span class="shopping-quantity"
							><input
								aria-label={`Quantity of ${item.name}`}
								type="number"
								min="0.000001"
								max="1000000"
								step="any"
								bind:value={editingShoppingDraft.quantity}
								onblur={() => {
									if (editingShoppingId === item.id) onApplyShoppingEdit(item);
								}}
							/><input
								aria-label={`Unit for ${item.name}`}
								bind:value={editingShoppingDraft.unit}
								maxlength="40"
								onblur={() => {
									if (editingShoppingId === item.id) onApplyShoppingEdit(item);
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
							onclick={() => (item.checked = !item.checked)}>{item.name}</button
						><small class="shopping-source">{shoppingSourceLabel(item.sourceKey)}</small>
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
							onclick={() => onStartEditingShoppingItem(item)}>Edit</button
						></span
					>
				{/if}
				<button
					type="button"
					class="icon-button"
					aria-label={`Remove ${item.name}`}
					use:focusHandoff={{
						row: '.shopping-row',
						target: ':scope > .icon-button',
						fallback: '.inline-add input'
					}}
					onclick={() => onRemoveShoppingItem(item)}><X size={15} /></button
				>
			</div>{/each}{#if !shopping.length}<div class="empty-state">
				<ShoppingBasket size={40} />
				<h2>Your shopping list is empty</h2>
				<p>Add a recipe or shop your meal plan to make a list.</p>
				<button class="secondary" onclick={onBrowseRecipes}
					>Browse recipes <ArrowRight size={16} /></button
				>
			</div>{:else if !visibleShopping.length}<div class="shopping-complete">
				<p>
					<Check size={16} />All {checkedCount}
					{checkedCount === 1 ? 'item' : 'items'} purchased.
				</p>
				<button
					class="text-button"
					use:focusHandoff={{
						target: '.empty-state button',
						fallback: '.inline-add input'
					}}
					onclick={onMovePurchasedToPantry}
					>Put purchased items in my pantry <ArrowRight size={16} /></button
				>
			</div>{/if}
		{#if visibleShopping.length}<button
				class="text-button shopping-transfer"
				use:focusHandoff={{
					target: '.empty-state button',
					fallback: '.inline-add input'
				}}
				onclick={onMovePurchasedToPantry}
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
	.shopping-source {
		padding-left: 5px;
		color: var(--muted);
		font-size: 12px;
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
</style>

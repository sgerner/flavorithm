<script lang="ts">
	import { CalendarDays, Check, Plus } from '@lucide/svelte';
	import FormField from '#lib/components/FormField.svelte';
	import {
		validateLeftoverServings,
		validateMealDate,
		validatePlannedServings
	} from '#lib/form-validation.ts';
	import { recipeImageError, recipePlaceholder } from '#lib/recipe-cover.ts';
	import { MAX_SERVINGS } from '#lib/recipe-draft.ts';
	import type { Meal, Recipe } from '#lib/types.ts';

	interface Props {
		modal: 'plan' | 'editMeal' | 'cookMeal' | 'pickRecipe';
		recipes?: readonly Recipe[];
		meals?: readonly Meal[];
		recipesById?: ReadonlyMap<string, Recipe>;
		selectedRecipe?: Recipe | null;
		editingMealId?: string;
		cookingMealId?: string;
		mealDate?: string;
		mealSlot?: string;
		plannedServings?: number | null;
		deductPantry?: boolean;
		leftoverServings?: number | null;
		formSubmitted?: boolean;
		formEl?: HTMLFormElement | undefined;
		onAddMeal?: (event: SubmitEvent) => void;
		onSaveMealChanges?: (event: SubmitEvent) => void;
		onMarkMealCooked?: (event: SubmitEvent) => void;
		onChoosePickedRecipe?: (recipe: Recipe) => void;
		onCancel?: () => void;
	}

	let {
		modal,
		recipes = [],
		meals = [],
		recipesById: providedRecipesById,
		selectedRecipe = null,
		editingMealId = '',
		cookingMealId = '',
		mealDate = $bindable(''),
		mealSlot = $bindable('Dinner'),
		plannedServings = $bindable<number | null>(2),
		deductPantry = $bindable(false),
		leftoverServings = $bindable<number | null>(0),
		formSubmitted = false,
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onAddMeal = (event: SubmitEvent) => event.preventDefault(),
		onSaveMealChanges = (event: SubmitEvent) => event.preventDefault(),
		onMarkMealCooked = (event: SubmitEvent) => event.preventDefault(),
		onChoosePickedRecipe = () => {},
		onCancel = () => {}
	}: Props = $props();

	let effectiveRecipesById = $derived(
		providedRecipesById ?? new Map(recipes.map((recipe) => [recipe.id, recipe]))
	);
	let editingMeal = $derived(meals.find((meal) => meal.id === editingMealId));
	let editingMealRecipe = $derived(
		editingMeal ? effectiveRecipesById.get(editingMeal.recipeId) : undefined
	);
	let cookingMeal = $derived(meals.find((meal) => meal.id === cookingMealId));
	let cookingRecipe = $derived(
		cookingMeal ? effectiveRecipesById.get(cookingMeal.recipeId) : undefined
	);

	let mealDateError = $derived(
		formSubmitted && (modal === 'plan' || modal === 'editMeal') ? validateMealDate(mealDate) : ''
	);
	let mealServingsError = $derived(
		formSubmitted && (modal === 'plan' || modal === 'editMeal')
			? validatePlannedServings(plannedServings)
			: ''
	);
	let leftoverError = $derived(
		formSubmitted && modal === 'cookMeal'
			? validateLeftoverServings(leftoverServings, cookingMeal?.servings ?? MAX_SERVINGS)
			: ''
	);
</script>

{#if modal === 'editMeal'}
	<h2>Edit planned meal</h2>
	<p class="muted">{editingMealRecipe?.title}</p>
	<form novalidate bind:this={formEl} onsubmit={onSaveMealChanges}>
		<FormField id="edit-meal-date" label="When are we cooking?" error={mealDateError} alert>
			{#snippet children(field)}
				<input type="date" bind:value={mealDate} {...field} />
			{/snippet}
		</FormField>
		<FormField id="edit-meal-slot" label="Meal">
			{#snippet children(field)}
				<select bind:value={mealSlot} {...field}
					><option>Breakfast</option><option>Lunch</option><option>Dinner</option></select
				>
			{/snippet}
		</FormField>
		<FormField
			id="edit-meal-servings"
			label="Servings"
			help={`Enter a whole number from 1 to ${MAX_SERVINGS.toLocaleString('en-US')} servings.`}
			error={mealServingsError}
			alert={!mealDateError}
		>
			{#snippet children(field)}
				<input
					type="number"
					min="1"
					max={MAX_SERVINGS}
					step="1"
					bind:value={plannedServings}
					{...field}
				/>
			{/snippet}
		</FormField>
		<div class="dialog-actions">
			<button type="button" class="secondary" onclick={onCancel}>Cancel</button><button
				type="submit"
				class="primary">Save meal</button
			>
		</div>
	</form>
{:else if modal === 'cookMeal'}
	<h2>Mark meal cooked</h2>
	<p class="muted">{cookingRecipe?.title}</p>
	<form novalidate bind:this={formEl} onsubmit={onMarkMealCooked}>
		<label class="cook-option" for="cook-deduct"
			><input
				id="cook-deduct"
				type="checkbox"
				aria-describedby="cook-deduct-help"
				aria-invalid="false"
				bind:checked={deductPantry}
			/><span
				><b>Deduct ingredients from pantry</b><small id="cook-deduct-help"
					>Uses the planned serving amount and available matching stock.</small
				></span
			></label
		>
		<FormField
			id="cook-leftovers"
			label="Leftover servings"
			help={`Enter a whole number from 0 to ${(cookingMeal?.servings ?? MAX_SERVINGS).toLocaleString('en-US')} servings. Enter 0 if there are no leftovers.`}
			error={leftoverError}
			alert
		>
			{#snippet children(field)}
				<input
					type="number"
					min="0"
					max={cookingMeal?.servings ?? MAX_SERVINGS}
					step="1"
					bind:value={leftoverServings}
					{...field}
				/>
			{/snippet}
		</FormField>
		<div class="dialog-actions">
			<button type="button" class="secondary" onclick={onCancel}>Cancel</button><button
				type="submit"
				class="primary"><Check size={17} /> Mark cooked</button
			>
		</div>
	</form>
{:else if modal === 'plan'}
	<h2>Schedule a recipe</h2>
	<p class="muted">{selectedRecipe?.title}</p>
	<form novalidate bind:this={formEl} onsubmit={onAddMeal}>
		<FormField id="plan-date" label="When are we cooking?" error={mealDateError} alert>
			{#snippet children(field)}
				<input type="date" bind:value={mealDate} {...field} />
			{/snippet}
		</FormField>
		<FormField id="plan-slot" label="Meal">
			{#snippet children(field)}
				<select bind:value={mealSlot} {...field}
					><option>Breakfast</option><option>Lunch</option><option>Dinner</option></select
				>
			{/snippet}
		</FormField>
		<FormField
			id="plan-servings"
			label="Servings"
			help={`Enter a whole number from 1 to ${MAX_SERVINGS.toLocaleString('en-US')} servings.`}
			error={mealServingsError}
			alert={!mealDateError}
		>
			{#snippet children(field)}
				<input
					type="number"
					min="1"
					max={MAX_SERVINGS}
					step="1"
					bind:value={plannedServings}
					{...field}
				/>
			{/snippet}
		</FormField>
		<button type="submit" class="primary full"
			><CalendarDays size={17} /> Put it on the calendar</button
		>
	</form>
{:else if modal === 'pickRecipe'}
	<h2>Choose a recipe</h2>
	<div class="pick-list">
		{#each recipes as recipe}<button type="button" onclick={() => onChoosePickedRecipe(recipe)}
				><img
					src={recipe.image || recipePlaceholder(recipe)}
					onerror={(event) => recipeImageError(event, recipe)}
					alt=""
					width="75"
					height="60"
					loading="lazy"
					decoding="async"
				/><span><b>{recipe.title}</b><small>{recipe.time} min · {recipe.cuisine}</small></span><Plus
					size={17}
				/></button
			>{/each}
	</div>
{/if}

<style>
	.cook-option {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		min-height: 44px;
		padding: 12px 14px;
		margin: 22px 0;
		border: 1px solid var(--control-border);
		background: var(--surface);
		cursor: pointer;
		font-size: 14px;
	}
	.cook-option input {
		width: 24px;
		height: 24px;
		flex: 0 0 24px;
		margin-top: 1px;
		accent-color: var(--ink);
	}
	.cook-option span {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.cook-option small {
		color: var(--muted);
		line-height: 1.5;
	}
</style>

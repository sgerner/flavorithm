<script lang="ts">
	import { CalendarDays, Check, Plus } from '@lucide/svelte';
	import { validatePlannedCookTarget } from '#lib/client-workflows.ts';
	import FormField from '#lib/components/FormField.svelte';
	import { evaluateRecipeConflicts } from '#lib/discovery.ts';
	import {
		describeBy,
		validateLeftoverServings,
		validateMealDate,
		validatePlannedServings
	} from '#lib/form-validation.ts';
	import { MEAL_SLOTS } from '#lib/planner.ts';
	import { recipeCover, recipePlaceholder } from '#lib/recipe-cover.ts';
	import { MAX_SERVINGS, isValidServings } from '#lib/recipe-draft.ts';
	import type { Meal, Preferences, Recipe } from '#lib/types.ts';

	interface Props {
		modal: 'plan' | 'editMeal' | 'cookMeal' | 'pickRecipe';
		recipes?: readonly Recipe[];
		meals?: readonly Meal[];
		recipesById?: ReadonlyMap<string, Recipe>;
		preferences?: Pick<Preferences, 'diet' | 'allergies'>;
		selectedRecipe?: Recipe | null;
		editingMealId?: string;
		cookingMealId?: string;
		cookingRecipeId?: string;
		cookingServings?: number | null;
		plannedCookMealId?: string;
		plannedCookMealDate?: string;
		plannedCookMealSlot?: string;
		completeTodaysPlan?: boolean;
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
		preferences = { diet: 'none', allergies: '' },
		selectedRecipe = null,
		editingMealId = '',
		cookingMealId = '',
		cookingRecipeId = '',
		cookingServings = $bindable<number | null>(2),
		plannedCookMealId = '',
		plannedCookMealDate = '',
		plannedCookMealSlot = '',
		completeTodaysPlan = $bindable(false),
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
	let cookingMeal = $derived(
		cookingMealId ? meals.find((meal) => meal.id === cookingMealId) : undefined
	);
	let targetRecipeId = $derived(cookingMeal?.recipeId ?? cookingRecipeId);
	let cookingRecipe = $derived(
		targetRecipeId ? effectiveRecipesById.get(targetRecipeId) : undefined
	);
	let plannedCookSlotLabel = $derived((plannedCookMealSlot.trim() || 'meal').toLowerCase());
	let displayCookServings = $derived(
		typeof cookingServings === 'number' && isValidServings(cookingServings)
			? cookingServings
			: (cookingRecipe?.servings ?? 1)
	);
	let effectiveCookMaxServings = $derived(
		cookingMeal
			? cookingMeal.servings
			: typeof cookingServings === 'number' && isValidServings(cookingServings)
				? cookingServings
				: MAX_SERVINGS
	);

	let mealDateError = $derived(
		formSubmitted && (modal === 'plan' || modal === 'editMeal') ? validateMealDate(mealDate) : ''
	);
	let mealServingsError = $derived(
		formSubmitted && (modal === 'plan' || modal === 'editMeal')
			? validatePlannedServings(plannedServings)
			: ''
	);
	let cookingServingsError = $derived(
		formSubmitted && modal === 'cookMeal' && !cookingMeal
			? validatePlannedServings(cookingServings)
			: ''
	);
	let cookPlanError = $derived(
		formSubmitted && modal === 'cookMeal' && !cookingMeal && completeTodaysPlan
			? validatePlannedCookTarget(
					meals,
					plannedCookMealId,
					targetRecipeId,
					plannedCookMealDate,
					plannedCookMealSlot
				).error
			: ''
	);
	let leftoverError = $derived(
		formSubmitted && modal === 'cookMeal'
			? validateLeftoverServings(leftoverServings, effectiveCookMaxServings)
			: ''
	);

	function setCompleteTodaysPlan(next: boolean) {
		if (completeTodaysPlan === next) return;
		completeTodaysPlan = next;
		deductPantry = false;
	}
</script>

{#snippet mealPlanFields(idPrefix: 'edit-meal' | 'plan')}
	<FormField id={`${idPrefix}-date`} label="When are we cooking?" error={mealDateError} alert>
		{#snippet children(field)}
			<input type="date" bind:value={mealDate} {...field} />
		{/snippet}
	</FormField>
	<FormField id={`${idPrefix}-slot`} label="Meal">
		{#snippet children(field)}
			<select bind:value={mealSlot} {...field}
				>{#each MEAL_SLOTS as slot}<option>{slot}</option>{/each}</select
			>
		{/snippet}
	</FormField>
	<FormField
		id={`${idPrefix}-servings`}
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
{/snippet}

{#if modal === 'editMeal'}
	<h2>Edit planned meal</h2>
	<p class="muted">{editingMealRecipe?.title}</p>
	<form novalidate bind:this={formEl} onsubmit={onSaveMealChanges}>
		{@render mealPlanFields('edit-meal')}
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
		{#if !cookingMeal}<FormField
				id="cook-servings"
				label="Servings cooked"
				help={`Enter a whole number from 1 to ${MAX_SERVINGS.toLocaleString('en-US')} servings.`}
				error={cookingServingsError}
				alert
			>
				{#snippet children(field)}
					<input
						type="number"
						min="1"
						max={MAX_SERVINGS}
						step="1"
						bind:value={cookingServings}
						{...field}
					/>
				{/snippet}
			</FormField>{/if}
		{#if !cookingMeal && (plannedCookMealId || completeTodaysPlan)}<label
				class="cook-option"
				for="cook-todays-plan"
				><input
					id="cook-todays-plan"
					type="checkbox"
					aria-describedby={describeBy(
						'cook-todays-plan-help',
						cookPlanError && 'cook-todays-plan-error'
					)}
					aria-invalid={cookPlanError ? 'true' : 'false'}
					bind:checked={() => completeTodaysPlan, setCompleteTodaysPlan}
				/><span
					><b>Complete today’s planned {plannedCookSlotLabel}</b><small id="cook-todays-plan-help"
						>Marks your scheduled meal cooked instead of adding a duplicate history entry.</small
					></span
				></label
			>{#if cookPlanError}<p
					class="error cook-option-error"
					id="cook-todays-plan-error"
					role="alert"
				>
					{cookPlanError}
				</p>{/if}{/if}
		<label class="cook-option" for="cook-deduct"
			><input
				id="cook-deduct"
				type="checkbox"
				aria-describedby="cook-deduct-help"
				aria-invalid="false"
				bind:checked={deductPantry}
			/><span
				><b>Deduct ingredients from pantry</b><small id="cook-deduct-help"
					>Uses {cookingMeal
						? 'the planned serving amount'
						: `${displayCookServings} cooked ${displayCookServings === 1 ? 'serving' : 'servings'}`}
					and available matching stock.</small
				></span
			></label
		>
		<FormField
			id="cook-leftovers"
			label="Leftover servings"
			help={`Enter a whole number from 0 to ${effectiveCookMaxServings.toLocaleString('en-US')} servings. Enter 0 if there are no leftovers.`}
			error={leftoverError}
			alert
		>
			{#snippet children(field)}
				<input
					type="number"
					min="0"
					max={effectiveCookMaxServings}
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
		{@render mealPlanFields('plan')}
		<button type="submit" class="primary full"
			><CalendarDays size={17} /> Put it on the calendar</button
		>
	</form>
{:else if modal === 'pickRecipe'}
	<h2>Choose a recipe</h2>
	<div class="pick-list">
		{#each recipes as recipe}{@const conflict = evaluateRecipeConflicts(recipe, preferences)}<button
				type="button"
				use:recipeCover={recipe}
				onclick={() => onChoosePickedRecipe(recipe)}
				><img
					src={recipe.image || recipePlaceholder(recipe)}
					alt=""
					width="75"
					height="60"
					loading="lazy"
					decoding="async"
				/><span
					><b>{recipe.title}</b><small>{recipe.time} min · {recipe.cuisine}</small
					>{#if conflict.hasConflict}<small class="picker-conflict-warning"
							><span class="conflict-pill">{conflict.badge}</span>
							{conflict.summary} · Check labels</small
						>{/if}</span
				><Plus size={17} /></button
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
	.cook-option-error {
		margin: -12px 0 22px;
	}
	.conflict-pill {
		padding: 1px 6px;
		background: var(--danger-fill);
		color: var(--on-danger-fill);
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.5px;
		text-transform: uppercase;
	}
	.pick-list small.picker-conflict-warning {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		margin-top: 6px;
		color: var(--danger-ink);
		font-size: 12px;
		line-height: 1.45;
	}
	@media (forced-colors: active) {
		.conflict-pill {
			border: 1px solid CanvasText;
		}
	}
</style>

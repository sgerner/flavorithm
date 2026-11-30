<script lang="ts">
	import { recipePlaceholder } from '#lib/recipe-cover.ts';
	import { MAX_SERVINGS } from '#lib/recipe-draft.ts';
	import { untrack } from 'svelte';
	import { busyAction, focusHandoff, type FocusTrapOptions } from '#lib/focus.ts';
	import ModalDialog from '#lib/components/ModalDialog.svelte';
	import { describeBy, fieldAria, validatePlannedServings } from '#lib/form-validation.ts';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { fadeMotion, revealMotion } from '#lib/motion.ts';
	import {
		RATING_STARS,
		bookmarkLabel,
		formatScaledIngredientQuantity,
		isValidServings,
		nextRatingStarForKey,
		nextRecipeTabForKey,
		nutritionAmountHeading,
		nutritionMultiplierFor,
		nutritionServingSizeLabel,
		ratingTabIndex,
		resolveActiveServings,
		resolveServingsFallback,
		scaleNutritionValue,
		starRatingLabel,
		stepServings,
		toggleRecipeRating,
		type NutritionMode,
		type RecipeTab
	} from '#lib/recipe-detail.ts';
	import type { Recipe } from '#lib/types.ts';
	import {
		Clock,
		Users,
		Bookmark,
		ShoppingBasket,
		CalendarPlus,
		Star,
		ArrowUpRight,
		ChefHat,
		Check
	} from '@lucide/svelte';
	let {
		recipe,
		close,
		save,
		shop,
		plan,
		rate,
		nutrition,
		oncancel,
		edit,
		remove,
		toggleHidden,
		filterByTag,
		filterByCuisine,
		activeTags = [],
		activeCuisine = '',
		busy,
		initialServings,
		returnFocus,
		fallbackFocus,
		completedSteps = $bindable<number[]>([]),
		tab = $bindable<RecipeTab>('recipe')
	}: {
		recipe: Recipe;
		close: () => void;
		save: () => void;
		shop: (servings: number) => void;
		plan: (servings: number) => void;
		rate: (n: number | undefined) => void;
		nutrition: () => void;
		oncancel?: () => void;
		edit: () => void;
		remove: () => void;
		toggleHidden: () => void;
		filterByTag?: (tag: string) => void;
		filterByCuisine?: (cuisine: string) => void;
		activeTags?: string[];
		activeCuisine?: string;
		busy: boolean;
		initialServings?: number;
		returnFocus?: FocusTrapOptions['returnFocus'];
		fallbackFocus?: FocusTrapOptions['fallbackFocus'];
		completedSteps?: number[];
		tab?: RecipeTab;
	} = $props();
	let nutritionMode = $state<NutritionMode>('serving');
	let completed = $derived(
		completedSteps.filter(
			(step) => Number.isInteger(step) && step >= 0 && step < recipe.steps.length
		)
	);
	const initialCount = untrack(() => initialServings ?? recipe.servings);
	let servingCount = $state<number | null | undefined>(initialCount);
	let lastValidServings = $state<number>(
		untrack(() => resolveServingsFallback(initialCount, recipe.servings))
	);
	let previousRecipeId = untrack(() => recipe.id);
	let previousRecipeServings = untrack(() => recipe.servings);
	let previousInitialServings = untrack(() => initialServings);
	$effect(() => {
		if (
			recipe.id !== previousRecipeId ||
			recipe.servings !== previousRecipeServings ||
			initialServings !== previousInitialServings
		) {
			previousRecipeId = recipe.id;
			previousRecipeServings = recipe.servings;
			previousInitialServings = initialServings;
			const nextServings = initialServings ?? recipe.servings;
			servingCount = nextServings;
			lastValidServings = resolveServingsFallback(nextServings, recipe.servings);
		} else if (isValidServings(servingCount)) {
			lastValidServings = servingCount;
		}
	});
	let servingsError = $derived(validatePlannedServings(servingCount));
	let validServings = $derived(isValidServings(servingCount));
	let servingsAria = $derived(
		fieldAria('recipe-servings', { helpIds: ['servings-help'], error: servingsError })
	);
	let activeServings = $derived(resolveActiveServings(servingCount, lastValidServings));
	let nutritionMultiplier = $derived(
		nutritionMultiplierFor(nutritionMode, recipe.servings, activeServings)
	);
	let recipeTabButton = $state<HTMLButtonElement | null>(null);
	let nutritionTabButton = $state<HTMLButtonElement | null>(null);
	let starButtons = $state<Array<HTMLButtonElement | null>>([]);

	function adjustServings(delta: -1 | 1) {
		const next = stepServings(servingCount, delta, lastValidServings);
		servingCount = next;
		lastValidServings = next;
	}

	function handleTabKeydown(event: KeyboardEvent) {
		const nextTab = nextRecipeTabForKey(tab, event.key);
		if (!nextTab) return;
		event.preventDefault();
		tab = nextTab;
		(nextTab === 'recipe' ? recipeTabButton : nutritionTabButton)?.focus();
	}

	function handleRatingKeydown(event: KeyboardEvent, currentStar: number) {
		const nextStar = nextRatingStarForKey(currentStar, event.key);
		if (nextStar === undefined) return;
		event.preventDefault();
		rate(nextStar);
		starButtons[nextStar - 1]?.focus();
	}

	function normalizeFacetKey(value: string): string {
		return value.trim().replace(/\s+/g, ' ').toLowerCase();
	}

	function isCuisineActive(cuisine: string): boolean {
		const target = normalizeFacetKey(cuisine);
		return Boolean(target) && normalizeFacetKey(activeCuisine) === target;
	}

	function isTagActive(tag: string): boolean {
		const target = normalizeFacetKey(tag);
		return Boolean(target) && activeTags.some((entry) => normalizeFacetKey(entry) === target);
	}
</script>

<ModalDialog
	dialogClass="recipe-dialog"
	closeClass="icon-button close-detail"
	closeIconSize={22}
	label={recipe.title}
	{returnFocus}
	{fallbackFocus}
	onclose={close}
>
	<div
		class="detail-photo"
		style:background-image={`url(${JSON.stringify(recipe.image || recipePlaceholder(recipe))}), url(${JSON.stringify(recipePlaceholder(recipe))})`}
	></div>
	<div class="detail-body">
		{#if recipe.cuisine || recipe.difficulty}<div class="eyebrow">
				{#if recipe.cuisine.trim()}<button
						type="button"
						class="cuisine-badge"
						class:active={isCuisineActive(recipe.cuisine)}
						aria-pressed={isCuisineActive(recipe.cuisine)}
						onclick={() => filterByCuisine?.(recipe.cuisine)}>{recipe.cuisine}</button
					>{/if}{#if recipe.cuisine.trim() && recipe.difficulty}<span aria-hidden="true">·</span
					>{/if}{#if recipe.difficulty}<span>{recipe.difficulty}</span>{/if}
			</div>{/if}
		<h2>{recipe.title}</h2>
		<p class="muted">{recipe.description}</p>
		{#if recipe.importNotes?.length}<details class="import-notes">
				<summary>Import notes ({recipe.importNotes.length})</summary>
				<ul>
					{#each recipe.importNotes as note}<li>{note}</li>{/each}
				</ul>
			</details>{/if}
		<div class="detail-meta">
			<span><Clock size={16} />{recipe.time} min</span><span
				><Users size={16} />{recipe.servings} servings</span
			>{#if recipe.difficulty}<span><ChefHat size={16} />{recipe.difficulty}</span>{/if}
		</div>
		{#if recipe.hidden || recipe.tags.length}<ul class="recipe-tags">
				{#if recipe.hidden}<li class="recipe-badge">Hidden</li>{/if}
				{#each recipe.tags as tag}<li>
						<button
							type="button"
							class="recipe-badge"
							class:active={isTagActive(tag)}
							aria-pressed={isTagActive(tag)}
							onclick={() => filterByTag?.(tag)}>{tag}</button
						>
					</li>{/each}
			</ul>{/if}
		<div class="detail-actions">
			<button
				class="primary"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) plan(servingCount);
				}}><CalendarPlus size={17} /> Plan a meal</button
			><button
				class="secondary"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) shop(servingCount);
				}}><ShoppingBasket size={17} /> Shopping list</button
			><button
				class:active={recipe.saved}
				class="icon-button"
				onclick={save}
				aria-pressed={Boolean(recipe.saved)}
				aria-label={bookmarkLabel(recipe.saved)}
				><Bookmark size={19} fill={recipe.saved ? 'currentColor' : 'none'} /></button
			>
			<button class="secondary recipe-manage-button" onclick={toggleHidden}
				>{recipe.hidden ? 'Restore' : 'Hide'}</button
			>
			{#if recipe.saved}<button class="secondary recipe-manage-button" onclick={edit}>Edit</button
				><button class="text-button recipe-manage-button" onclick={remove}>Delete</button>{/if}
		</div>
		<p class="field-help" id="servings-help">
			Enter 1–{MAX_SERVINGS.toLocaleString('en-US')} whole servings to scale ingredients, plan, or shop.
		</p>
		{#if servingsError}<p class="error" id={servingsAria.errorId} role="alert">
				{servingsError}
			</p>{/if}
		<div class="tabs" role="tablist" aria-label="Recipe details">
			<button
				bind:this={recipeTabButton}
				type="button"
				id="recipe-tab-recipe"
				role="tab"
				aria-selected={tab === 'recipe'}
				aria-controls="recipe-panel-recipe"
				tabindex={tab === 'recipe' ? 0 : -1}
				class:active={tab === 'recipe'}
				onclick={() => (tab = 'recipe')}
				onkeydown={handleTabKeydown}>The recipe</button
			><button
				bind:this={nutritionTabButton}
				type="button"
				id="recipe-tab-nutrition"
				role="tab"
				aria-selected={tab === 'nutrition'}
				aria-controls="recipe-panel-nutrition"
				tabindex={tab === 'nutrition' ? 0 : -1}
				class:active={tab === 'nutrition'}
				onclick={() => (tab = 'nutrition')}
				onkeydown={handleTabKeydown}>Nutrition facts</button
			>
		</div>
		{#if tab === 'recipe'}<div
				id="recipe-panel-recipe"
				role="tabpanel"
				aria-labelledby="recipe-tab-recipe"
				class="recipe-columns"
				in:revealMotion|global
			>
				<div>
					<div class="section-line">
						<h3>Ingredients</h3>
						<div class="servings" role="group" aria-label="Adjust servings">
							<label for={servingsAria.id}>Servings</label><button
								type="button"
								aria-label="Decrease servings"
								onclick={() => adjustServings(-1)}>-</button
							><input
								type="number"
								inputmode="numeric"
								min="1"
								max={MAX_SERVINGS}
								step="1"
								bind:value={servingCount}
								{...servingsAria.props}
							/><button
								type="button"
								aria-label="Increase servings"
								onclick={() => adjustServings(1)}>+</button
							>
						</div>
					</div>
					<ul class="ingredients-list">
						{#each recipe.ingredients as item}<li>
								<span
									>{formatScaledIngredientQuantity(item.quantity, recipe.servings, activeServings)}
									{item.unit}</span
								>{item.name}
							</li>{/each}
					</ul>
				</div>
				<div>
					<h3>Let's make it</h3>
					<ol class="steps-list">
						{#each recipe.steps as step, i}{@const stepNumber = String(i + 1).padStart(
								2,
								'0'
							)}{@const isDone = completed.includes(i)}
							<li>
								<ToggleButton
									class={{ done: isDone }}
									pressed={isDone}
									onclick={() =>
										(completedSteps = isDone
											? completed.filter((n) => n !== i)
											: [...completed, i])}
									><span class="visually-hidden">{`Step ${stepNumber}`}</span>{#if isDone}<span
											transition:fadeMotion
											aria-hidden="true"><Check size={16} /></span
										>{:else}<span transition:fadeMotion aria-hidden="true">{stepNumber}</span
										>{/if}</ToggleButton
								>
								<p class:muted={isDone}>{step}</p>
							</li>{/each}
					</ol>
				</div>
			</div>
		{:else}<div
				id="recipe-panel-nutrition"
				role="tabpanel"
				aria-labelledby="recipe-tab-nutrition"
				class="nutrition-panel"
				in:revealMotion|global
			>
				{#if recipe.nutritionStale}<p class="nutrition-stale" role="status">
						{Object.values(recipe.nutrition).every((value) => value === 0)
							? 'Nutrition values have not been entered yet. Edit the recipe or refresh this estimate before relying on it.'
							: 'Ingredients or servings changed. Refresh this estimate before relying on it.'}
					</p>{/if}
				<label class="servings nutrition-selector" for="recipe-nutrition-mode"
					>Show nutrition for<select
						id="recipe-nutrition-mode"
						aria-invalid="false"
						bind:value={nutritionMode}
						><option value="serving">One serving</option><option value="scaled"
							>Scaled servings</option
						><option value="recipe">Whole recipe</option></select
					></label
				>
				<div class="nutrition-label">
					<h3>Nutrition Facts</h3>
					<div>{recipe.servings} servings per recipe</div>
					<div class="nutrition-row thick">
						<b>Serving size</b><b>{nutritionServingSizeLabel(nutritionMode, activeServings)}</b>
					</div>
					<b class="small">{nutritionAmountHeading(nutritionMode, activeServings)}</b>
					<div class="calories">
						<b>Calories</b><strong
							>{scaleNutritionValue(recipe.nutrition.calories, nutritionMultiplier)}</strong
						>
					</div>
					<div class="nutrition-row">
						<b>Total Fat</b><span
							>{scaleNutritionValue(recipe.nutrition.fat, nutritionMultiplier)}g</span
						>
					</div>
					<div class="nutrition-row">
						<span>Saturated Fat</span><span
							>{scaleNutritionValue(recipe.nutrition.saturatedFat, nutritionMultiplier)}g</span
						>
					</div>
					<div class="nutrition-row">
						<b>Sodium</b><span
							>{scaleNutritionValue(recipe.nutrition.sodium, nutritionMultiplier)}mg</span
						>
					</div>
					<div class="nutrition-row">
						<b>Total Carbohydrate</b><span
							>{scaleNutritionValue(recipe.nutrition.carbs, nutritionMultiplier)}g</span
						>
					</div>
					<div class="nutrition-row">
						<span>Dietary Fiber</span><span
							>{scaleNutritionValue(recipe.nutrition.fiber, nutritionMultiplier)}g</span
						>
					</div>
					<div class="nutrition-row">
						<span>Total Sugars</span><span
							>{scaleNutritionValue(recipe.nutrition.sugar, nutritionMultiplier)}g</span
						>
					</div>
					<div class="nutrition-row thick">
						<b>Protein</b><span
							>{scaleNutritionValue(recipe.nutrition.protein, nutritionMultiplier)}g</span
						>
					</div>
					<p>
						Estimated values. Actual nutrition varies with ingredients and preparation. Not a lab
						analysis.
					</p>
				</div>
				{#if busy && oncancel}<button
						class="secondary full"
						type="button"
						use:focusHandoff={{ within: '.nutrition-panel', target: 'button.full' }}
						onclick={oncancel}>Cancel nutrition refresh</button
					>{:else}<button
						class="text-button full"
						use:busyAction={busy}
						use:focusHandoff={{ within: '.nutrition-panel', target: 'button.full' }}
						onclick={() => {
							if (!busy) nutrition();
						}}
						>{busy
							? 'Refreshing nutrition estimate…'
							: 'Refresh nutrition estimate with AI'}</button
					>{/if}
			</div>{/if}
		<div class="rating-box">
			<div>
				<h3 id="recipe-rating-heading">Rate this recipe</h3>
				<p class="muted">Ratings personalize future recipes.</p>
			</div>
			<div class="rating-controls">
				<div class="stars" role="radiogroup" aria-labelledby="recipe-rating-heading">
					{#each RATING_STARS as n, index}<button
							bind:this={starButtons[index]}
							type="button"
							role="radio"
							tabindex={ratingTabIndex(recipe.rating, n)}
							aria-checked={recipe.rating === n}
							aria-label={starRatingLabel(n)}
							onclick={() => rate(toggleRecipeRating(recipe.rating, n))}
							onkeydown={(event) => handleRatingKeydown(event, n)}
							><Star size={25} fill={(recipe.rating ?? 0) >= n ? 'currentColor' : 'none'} /></button
						>{/each}
				</div>
				{#if recipe.rating !== undefined}<button
						type="button"
						class="text-button clear-rating"
						onclick={() => {
							rate(undefined);
							starButtons[0]?.focus();
						}}>Clear rating</button
					>{/if}
			</div>
		</div>
		{#if recipe.source}<a class="source-link" href={recipe.source} target="_blank" rel="noreferrer"
				>View original recipe <ArrowUpRight size={15} /></a
			>{/if}
	</div>
</ModalDialog>

<style>
	.recipe-manage-button {
		min-height: 44px;
		padding-inline: 12px;
		white-space: nowrap;
	}
	.servings input {
		width: 76px;
	}
	.nutrition-stale {
		padding: 10px 12px;
		margin-bottom: 14px;
		background: var(--wash);
		color: var(--muted);
		font-size: 14px;
	}
</style>

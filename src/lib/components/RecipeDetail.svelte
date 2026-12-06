<script lang="ts">
	import { recipePlaceholder } from '#lib/recipe-cover.ts';
	import { MAX_SERVINGS } from '#lib/recipe-draft.ts';
	import { untrack } from 'svelte';
	import { busyAction, focusHandoff, type FocusTrapOptions } from '#lib/focus.ts';
	import ModalDialog from '#lib/components/ModalDialog.svelte';
	import { describeBy, fieldAria, validatePlannedServings } from '#lib/form-validation.ts';
	import StatusRegion from '#lib/components/StatusRegion.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { evaluateRecipeConflicts, normalizeDiet, parseAllergies } from '#lib/discovery.ts';
	import { fadeMotion, revealMotion } from '#lib/motion.ts';
	import {
		RATING_STARS,
		bookmarkLabel,
		cleanRecipeSourceName,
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
		safeRecipeSourceUrl,
		scaleNutritionValue,
		starRatingLabel,
		stepServings,
		toggleRecipeRating,
		type NutritionMode,
		type RecipeTab
	} from '#lib/recipe-detail.ts';
	import type { Preferences, Recipe } from '#lib/types.ts';
	import {
		Clock,
		Users,
		Bookmark,
		ShoppingBasket,
		CalendarPlus,
		Share2,
		Copy,
		Star,
		ArrowUpRight,
		ChefHat,
		Check,
		MessageSquare
	} from '@lucide/svelte';
	let {
		recipe,
		close,
		save,
		shop,
		plan,
		cook = () => {},
		share = () => {},
		duplicate = () => {},
		rate,
		nutrition,
		edit,
		remove,
		toggleHidden,
		filterByTag,
		filterByCuisine,
		activeTags = [],
		activeCuisine = '',
		onaskbasil,
		busy,
		readOnly = false,
		initialServings,
		focusRating = false,
		preferences,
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
		cook?: (servings: number) => void;
		share?: (servings: number) => void;
		duplicate?: (servings: number) => void;
		rate: (n: number | undefined) => void;
		nutrition: () => void;
		edit: () => void;
		remove: () => void;
		toggleHidden: () => void;
		filterByTag?: (tag: string) => void;
		filterByCuisine?: (cuisine: string) => void;
		activeTags?: string[];
		activeCuisine?: string;
		onaskbasil?: (servings: number) => void;
		busy: boolean;
		readOnly?: boolean;
		initialServings?: number;
		focusRating?: boolean;
		preferences?: Pick<Preferences, 'diet' | 'allergies'>;
		returnFocus?: FocusTrapOptions['returnFocus'];
		fallbackFocus?: FocusTrapOptions['fallbackFocus'];
		completedSteps?: number[];
		tab?: RecipeTab;
	} = $props();
	let nutritionMode = $state<NutritionMode>('serving');
	let cancelHandler = $derived(cancelNutrition ?? oncancel);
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
	let sourceName = $derived(cleanRecipeSourceName(recipe.sourceName));
	let sourceUrl = $derived(safeRecipeSourceUrl(recipe.source));
	let nutritionMultiplier = $derived(
		nutritionMultiplierFor(nutritionMode, recipe.servings, activeServings)
	);
	let conflict = $derived(preferences ? evaluateRecipeConflicts(recipe, preferences) : null);
	let hasActiveGuidance = $derived(
		Boolean(
			preferences &&
			(normalizeDiet(preferences.diet) !== 'none' ||
				Boolean(conflict?.hasConflict) ||
				parseAllergies(preferences.allergies).length > 0)
		)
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
		if (readOnly) return;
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
					if (isValidServings(servingCount)) cook(servingCount);
				}}><Check size={17} /> Mark cooked</button
			><button
				class="secondary"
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
				class="secondary recipe-manage-button"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) share(servingCount);
				}}><Share2 size={17} /> Share</button
			><button
				class="secondary recipe-manage-button"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) duplicate(servingCount);
				}}><Copy size={17} /> Duplicate</button
			><button
				type="button"
				class="secondary recipe-manage-button"
				onclick={() => onaskbasil?.(activeServings)}
				><MessageSquare size={17} aria-hidden="true" /> Ask Basil</button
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
		<div class="detail-body">
			{#if recipe.cuisine || recipe.difficulty}<div class="eyebrow">
					{[recipe.cuisine, recipe.difficulty].filter(Boolean).join(' · ')}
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
					{#each recipe.tags as tag}<li class="recipe-badge">{tag}</li>{/each}
				</ul>{/if}
			<div class="detail-actions">
				<button
					class="primary"
					disabled={readOnly || !validServings}
					aria-describedby={!validServings
						? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
						: undefined}
					onclick={() => {
						if (!readOnly && isValidServings(servingCount)) plan(servingCount);
					}}><CalendarPlus size={17} /> Plan a meal</button
				><button
					class="secondary"
					disabled={readOnly || !validServings}
					aria-describedby={!validServings
						? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
						: undefined}
					onclick={() => {
						if (!readOnly && isValidServings(servingCount)) shop(servingCount);
					}}><ShoppingBasket size={17} /> Shopping list</button
				><button
					class:active={recipe.saved}
					class="icon-button"
					disabled={readOnly}
					onclick={save}
					aria-pressed={Boolean(recipe.saved)}
					aria-label={bookmarkLabel(recipe.saved)}
					><Bookmark size={19} fill={recipe.saved ? 'currentColor' : 'none'} /></button
				>
				<button class="secondary recipe-manage-button" disabled={readOnly} onclick={toggleHidden}
					>{recipe.hidden ? 'Restore' : 'Hide'}</button
				>
				{#if recipe.saved}<button
						class="secondary recipe-manage-button"
						disabled={readOnly}
						onclick={edit}>Edit</button
					><button class="text-button recipe-manage-button" disabled={readOnly} onclick={remove}
						>Delete</button
					>{/if}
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
										>{formatScaledIngredientQuantity(
											item.quantity,
											recipe.servings,
											activeServings
										)}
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
				<p>
					Checks ingredients and tags only — recipe steps and notes are not scanned. Culinary
					guidance only, not medical certification{recipe.provenance
						? ' (especially for imported or AI-generated recipes)'
						: ''}; always verify every ingredient, substitution, and package label before cooking.
				</p>
			</div>{/if}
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
					<button class="text-button full" onclick={nutrition} disabled={busy || readOnly}
						>Refresh nutrition estimate with AI</button
					>
				</div>{/if}
			<div class="rating-box">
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
				<div class="rating-controls">
					<div class="stars" role="radiogroup" aria-labelledby="recipe-rating-heading">
						{#each RATING_STARS as n, index}<button
								bind:this={starButtons[index]}
								type="button"
								role="radio"
								disabled={readOnly}
								tabindex={ratingTabIndex(recipe.rating, n)}
								aria-checked={recipe.rating === n}
								aria-label={starRatingLabel(n)}
								onclick={() => rate(toggleRecipeRating(recipe.rating, n))}
								onkeydown={(event) => handleRatingKeydown(event, n)}
								><Star
									size={25}
									fill={(recipe.rating ?? 0) >= n ? 'currentColor' : 'none'}
								/></button
							>{/each}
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
				<div class="nutrition-actions">
					<button
						type="button"
						class="text-button full nutrition-refresh-button"
						aria-busy={busy}
						use:busyAction={busy}
						onclick={() => {
							if (!busy) nutrition();
						}}
						>{busy
							? 'Refreshing nutrition estimate…'
							: 'Refresh nutrition estimate with AI'}</button
					>
					{#if busy && cancelHandler}<button
							type="button"
							class="text-button clear-rating"
							disabled={readOnly}
							onclick={() => {
								rate(undefined);
								starButtons[0]?.focus();
							}}>Clear rating</button
						>{/if}
				</div>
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
							data-dialog-initial-focus={focusRating && ratingTabIndex(recipe.rating, n) === 0
								? ''
								: undefined}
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
		{#if sourceName}<p class="muted recipe-source-credit">Source: {sourceName}</p>{/if}
		{#if sourceUrl}<a class="source-link" href={sourceUrl} target="_blank" rel="noreferrer"
				>View original recipe <ArrowUpRight size={15} /></a
			>{/if}
		<StatusRegion modal />
	</div>
</ModalDialog>

<style>
	.detail-actions {
		flex-wrap: wrap;
		align-items: center;
	}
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
	.recipe-source-credit {
		margin: 20px 0 0;
		font-size: 14px;
		overflow-wrap: anywhere;
	}
	.recipe-source-credit + .source-link {
		margin-top: 8px;
	}
	.nutrition-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		margin-top: 14px;
	}
	.nutrition-refresh-button {
		flex: 1 1 220px;
		width: auto;
		min-height: 44px;
		margin-top: 0;
		justify-content: flex-start;
	}
	.nutrition-cancel-button {
		min-width: 44px;
		min-height: 44px;
		flex: 0 0 auto;
	}
	@media (max-width: 650px) {
		.nutrition-cancel-button {
			flex: 1 1 100%;
		}
	}
	.conflict-banner {
		padding: 14px 16px;
		margin: 0 0 22px;
		background: var(--danger-surface);
		border-left: 3px solid var(--danger-ink);
		color: var(--danger-ink);
		font-size: 14px;
	}
	.conflict-banner-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-bottom: 6px;
	}
	.conflict-banner-badge {
		padding: 2px 7px;
		background: var(--danger-fill);
		color: var(--on-danger-fill);
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.6px;
		text-transform: uppercase;
	}
	.conflict-banner p {
		font-size: 13px;
		line-height: 1.6;
	}
	.ingredients-list li.conflict-ingredient {
		padding-inline: 8px;
		background: var(--danger-surface);
		border-left: 2px solid var(--danger-ink);
	}
	.ingredients-list li.conflict-ingredient span {
		color: var(--ink);
	}
	.ingredients-list li span.ingredient-line-name {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		color: var(--ink);
		min-width: 0;
	}
	.ingredient-conflict-tag {
		padding: 1px 6px;
		background: var(--danger-fill);
		color: var(--on-danger-fill);
		font-size: 12px;
		font-weight: 600;
	}
	.label-check-note {
		margin-top: 10px;
		font-size: 13px;
		line-height: 1.6;
		color: var(--muted);
	}
	@media (forced-colors: active) {
		.conflict-banner,
		.conflict-banner-badge,
		.ingredient-conflict-tag {
			border: 1px solid CanvasText;
		}
	}
</style>

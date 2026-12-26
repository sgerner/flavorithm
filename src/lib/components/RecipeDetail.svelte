<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { recipePlaceholder } from '#lib/recipe-cover.ts';
	import {
		MAX_DRAFT_TAG_LENGTH,
		MAX_DRAFT_UI_TAGS,
		MAX_SERVINGS,
		canonicalizeRecipeTagList,
		normalizeRecipeTagLabel,
		normalizeRecipeTagMatchKey,
		resolveCanonicalRecipeTag,
		toggleDraftTagList
	} from '#lib/recipe-draft.ts';
	import { tick, untrack } from 'svelte';
	import { busyAction, focusHandoff, type FocusTrapOptions } from '#lib/focus.ts';
	import type { ResumeFocusTarget } from '#lib/cooking-session.ts';
	import ModalDialog from '#lib/components/ModalDialog.svelte';
	import { describeBy, fieldAria, validatePlannedServings } from '#lib/form-validation.ts';
	import StatusRegion from '#lib/components/StatusRegion.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { evaluateRecipeConflicts, normalizeDiet, parseAllergies } from '#lib/discovery.ts';
	import { fadeMotion, revealMotion } from '#lib/motion.ts';
	import {
		MIN_RECIPE_SERVINGS,
		NUTRITION_COMPARISON_ROWS,
		RATING_STARS,
		SERVING_MULTIPLIERS,
		activeServingMultiplier,
		bookmarkLabel,
		cleanRecipeSourceName,
		formatNutritionDelta,
		formatRecentCookDates,
		formatRecipeCookDetailSummary,
		formatScaledIngredientQuantity,
		groupRecipeIngredients,
		groupRecipeSteps,
		isValidServings,
		nextRatingStarForKey,
		nextRecipeTabForKey,
		nutritionAmountHeading,
		nutritionMultiplierFor,
		nutritionServingSizeLabel,
		ratingTabIndex,
		recipeDetailTimeBadges,
		resolveActiveServings,
		resolveServingsFallback,
		safeRecipeSourceUrl,
		scaleNutritionValue,
		scaleServingsByMultiplier,
		starRatingLabel,
		stepServings,
		toggleRecipeRating,
		type NutritionMode,
		type RecipeCookSummary,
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
		RotateCcwClock,
		MessageSquare,
		Plus,
		Tag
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
		householdTags = [],
		onUpdateTags,
		onaskbasil,
		busy,
		cancelNutrition,
		oncancel,
		pendingNutrition = null,
		applyNutrition,
		discardNutrition,
		initialServings,
		hasCustomServings = false,
		initialNutritionMode = 'serving',
		initialScrollTop = 0,
		resumeFocusTarget = null,
		scheduledMeal = null,
		cookSummary = null,
		onreopen,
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
		householdTags?: string[];
		onUpdateTags?: (tags: string[]) => void;
		onaskbasil?: (servings: number) => void;
		busy: boolean;
		cancelNutrition?: () => void;
		oncancel?: () => void;
		pendingNutrition?: Recipe['nutrition'] | null;
		applyNutrition?: () => void;
		discardNutrition?: () => void;
		initialServings?: number;
		hasCustomServings?: boolean;
		initialNutritionMode?: NutritionMode;
		initialScrollTop?: number;
		resumeFocusTarget?: ResumeFocusTarget;
		scheduledMeal?: {
			label: string;
			note?: string;
			cookedLabel?: string;
			canReopen?: boolean;
			reopenLabel?: string;
		} | null;
		cookSummary?: RecipeCookSummary | null;
		onreopen?: () => void;
		focusRating?: boolean;
		preferences?: Pick<Preferences, 'diet' | 'allergies'>;
		returnFocus?: FocusTrapOptions['returnFocus'];
		fallbackFocus?: FocusTrapOptions['fallbackFocus'];
		completedSteps?: number[];
		tab?: RecipeTab;
	} = $props();
	let nutritionMode = $state<NutritionMode>(untrack(() => initialNutritionMode));
	let dialogEl = $state<HTMLElement | null>(null);
	let currentScrollTop = $state<number>(untrack(() => Math.max(0, Math.round(initialScrollTop))));
	let customServingsTouched = $state<boolean>(untrack(() => hasCustomServings));
	let baselineServings = untrack(() => initialServings ?? recipe.servings);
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
	let editingTags = $state(false);
	let tagQuery = $state('');
	let editTagsButton = $state<HTMLButtonElement | null>(null);
	let tagSearchInput = $state<HTMLInputElement | null>(null);
	$effect(() => {
		const recipeChanged = recipe.id !== previousRecipeId;
		if (
			recipeChanged ||
			recipe.servings !== previousRecipeServings ||
			initialServings !== previousInitialServings
		) {
			previousRecipeId = recipe.id;
			previousRecipeServings = recipe.servings;
			previousInitialServings = initialServings;
			if (recipeChanged) {
				editingTags = false;
				tagQuery = '';
				nutritionMode = initialNutritionMode;
				currentScrollTop = Math.max(0, Math.round(initialScrollTop));
				customServingsTouched = hasCustomServings;
			}
			const nextServings = initialServings ?? recipe.servings;
			baselineServings = nextServings;
			servingCount = nextServings;
			lastValidServings = resolveServingsFallback(nextServings, recipe.servings);
		} else if (isValidServings(servingCount)) {
			lastValidServings = servingCount;
			if (servingCount !== baselineServings) {
				customServingsTouched = true;
			}
		}
	});
	let servingsError = $derived(validatePlannedServings(servingCount));
	let validServings = $derived(isValidServings(servingCount));
	let servingsAria = $derived(
		fieldAria('recipe-servings', { helpIds: ['servings-help'], error: servingsError })
	);
	let activeServings = $derived(resolveActiveServings(servingCount, lastValidServings));
	let activeMultiplier = $derived(activeServingMultiplier(recipe.servings, servingCount));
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
		customServingsTouched = true;
	}

	function applyMultiplier(multiplier: number) {
		const next = scaleServingsByMultiplier(recipe.servings, multiplier);
		servingCount = next;
		lastValidServings = next;
		customServingsTouched = true;
	}

	export function getSessionSnapshot() {
		const liveScrollTop = dialogEl ? dialogEl.scrollTop : currentScrollTop;
		return {
			servingCount: activeServings,
			customServings: customServingsTouched ? activeServings : undefined,
			nutritionMode,
			tab,
			scrollTop: Math.max(0, Math.round(liveScrollTop)),
			completedSteps: [...completed]
		};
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
		const target = normalizeRecipeTagMatchKey(tag) || normalizeFacetKey(tag);
		return (
			Boolean(target) &&
			activeTags.some(
				(entry) => (normalizeRecipeTagMatchKey(entry) || normalizeFacetKey(entry)) === target
			)
		);
	}

	let allKnownTags = $derived(
		canonicalizeRecipeTagList(
			[...recipe.tags, ...householdTags],
			[...householdTags, ...recipe.tags]
		)
	);
	let selectedTagKeys = $derived(
		new Set(
			recipe.tags
				.map((entry) => normalizeRecipeTagMatchKey(entry) || normalizeFacetKey(entry))
				.filter(Boolean)
		)
	);
	let filteredChecklistTags = $derived.by(() => {
		const lowered = tagQuery.trim().toLowerCase();
		if (!lowered) return allKnownTags;
		const queryKey = normalizeRecipeTagMatchKey(tagQuery);
		return allKnownTags.filter(
			(tag) =>
				tag.toLowerCase().includes(lowered) ||
				(Boolean(queryKey) && normalizeRecipeTagMatchKey(tag).includes(queryKey))
		);
	});
	let newTagCandidate = $derived.by(() => {
		const cleaned = normalizeRecipeTagLabel(tagQuery).slice(0, MAX_DRAFT_TAG_LENGTH);
		if (!cleaned) return '';
		const resolved = resolveCanonicalRecipeTag(cleaned, [...householdTags, ...recipe.tags]);
		const key = normalizeRecipeTagMatchKey(resolved) || resolved.toLowerCase();
		if (selectedTagKeys.has(key)) return '';
		if (
			allKnownTags.some(
				(entry) => (normalizeRecipeTagMatchKey(entry) || entry.toLowerCase()) === key
			)
		) {
			return '';
		}
		return resolved;
	});
	let canAddMoreTags = $derived(recipe.tags.length < MAX_DRAFT_UI_TAGS);
	let canEditTags = $derived(Boolean(onUpdateTags));

	async function toggleTagEditor() {
		editingTags = !editingTags;
		if (!editingTags) {
			tagQuery = '';
			return;
		}
		await tick();
		tagSearchInput?.focus({ preventScroll: true });
	}

	function commitTagToggle(rawTag: string, clearQuery = false) {
		if (!onUpdateTags) return;
		const next = toggleDraftTagList(recipe.tags, rawTag, householdTags);
		onUpdateTags(next);
		if (clearQuery) {
			tagQuery = '';
			tagSearchInput?.focus({ preventScroll: true });
		}
	}

	function handleTagQueryKeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter') return;
		const cleaned = normalizeRecipeTagLabel(tagQuery).slice(0, MAX_DRAFT_TAG_LENGTH);
		if (!cleaned) return;
		event.preventDefault();
		const exactExisting = filteredChecklistTags.find(
			(entry) =>
				(normalizeRecipeTagMatchKey(entry) || entry.toLowerCase()) ===
				(normalizeRecipeTagMatchKey(cleaned) || cleaned.toLowerCase())
		);
		if (exactExisting) {
			const key = normalizeRecipeTagMatchKey(exactExisting) || exactExisting.toLowerCase();
			if (!selectedTagKeys.has(key) && !canAddMoreTags) return;
			commitTagToggle(exactExisting, true);
			return;
		}
		if (newTagCandidate && canAddMoreTags) {
			commitTagToggle(newTagCandidate, true);
		}
	}

	export function handleEscape(event?: {
		defaultPrevented?: boolean;
		repeat?: boolean;
		preventDefault?: () => void;
	}) {
		if (event?.defaultPrevented) return;
		event?.preventDefault?.();
		if (event?.repeat) return;
		if (editingTags) {
			editingTags = false;
			tagQuery = '';
			editTagsButton?.focus({ preventScroll: true });
			return;
		}
		close();
	}
</script>

<ModalDialog
	dialogClass="recipe-dialog"
	closeClass="icon-button close-detail"
	closeIconSize={22}
	label={recipe.title}
	{returnFocus}
	{fallbackFocus}
	{initialScrollTop}
	bind:dialogElement={dialogEl}
	onscroll={(top) => {
		currentScrollTop = Math.max(0, Math.round(top));
	}}
	onclose={close}
	onescape={handleEscape}
>
	<div
		class="detail-photo"
		style:background-image={`url(${JSON.stringify(recipe.image || recipePlaceholder(recipe))}), url(${JSON.stringify(recipePlaceholder(recipe))})`}
	></div>
	<div class="detail-body">
		{#if recipe.cuisine || recipe.difficulty}<div class="eyebrow">
				{#if recipe.cuisine.trim()}{#if filterByCuisine}<button
							type="button"
							class={['cuisine-badge', { active: isCuisineActive(recipe.cuisine) }]}
							aria-pressed={isCuisineActive(recipe.cuisine)}
							onclick={() => filterByCuisine(recipe.cuisine)}
						>
							{recipe.cuisine}
						</button>{:else}<span class="cuisine-badge">
							{recipe.cuisine}
						</span>{/if}{/if}{#if recipe.cuisine.trim() && recipe.difficulty}<span
						aria-hidden="true"
					>
						·
					</span>{/if}{#if recipe.difficulty}<span>{recipe.difficulty}</span>{/if}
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
			{#each recipeDetailTimeBadges(recipe) as badge}<span>
					<Clock size={16} />{badge}
				</span>{/each}<span>
				<Users size={16} />{recipe.servings} servings
			</span>{#if recipe.difficulty}<span><ChefHat size={16} />{recipe.difficulty}</span>{/if}<span
				class="detail-cook-history"
			>
				<RotateCcwClock size={16} aria-hidden="true" />{formatRecipeCookDetailSummary(cookSummary)}
			</span>{#if cookSummary && cookSummary.recentMeals.length > 1}{const recentDates = $derived(
					formatRecentCookDates(cookSummary.recentMeals)
				)}{#if recentDates}<span class="detail-recent-cooks">
						Recent: {recentDates}
					</span>{/if}{/if}
		</div>
		{#if recipe.hidden || recipe.tags.length || canEditTags}<div class="detail-tags-bar">
				{#if recipe.hidden || recipe.tags.length}<ul class="recipe-tags">
						{#if recipe.hidden}<li class="recipe-badge">Hidden</li>{/if}
						{#each recipe.tags as tag}<li>
								{#if filterByTag}<button
										type="button"
										class={['recipe-badge', { active: isTagActive(tag) }]}
										aria-pressed={isTagActive(tag)}
										onclick={() => filterByTag(tag)}
									>
										{tag}
									</button>{:else}<span class="recipe-badge">{tag}</span>{/if}
							</li>{/each}
					</ul>{/if}
				{#if canEditTags}<button
						bind:this={editTagsButton}
						type="button"
						class="secondary edit-recipe-tags-button"
						aria-expanded={editingTags}
						aria-controls={editingTags ? 'recipe-detail-tags-editor' : undefined}
						onclick={() => void toggleTagEditor()}
					>
						<Tag size={14} aria-hidden="true" />{editingTags ? 'Done editing tags' : 'Edit tags'}
					</button>{/if}
			</div>{/if}
		{#if editingTags && canEditTags}<div
				id="recipe-detail-tags-editor"
				class="detail-tags-editor"
				role="region"
				aria-label="Edit recipe tags"
			>
				<label class="detail-tag-search-label" for="recipe-detail-tag-query">
					Search or add tags
				</label>
				<div class="detail-tag-search-row">
					<input
						bind:this={tagSearchInput}
						id="recipe-detail-tag-query"
						type="text"
						maxlength={MAX_DRAFT_TAG_LENGTH}
						bind:value={tagQuery}
						placeholder="Search household tags or type a new tag…"
						onkeydown={handleTagQueryKeydown}
					/>
					{#if newTagCandidate}<button
							type="button"
							class="secondary detail-add-tag-button"
							disabled={!canAddMoreTags}
							onclick={() => commitTagToggle(newTagCandidate, true)}
						>
							<Plus size={15} aria-hidden="true" />Add "{newTagCandidate}"
						</button>{/if}
				</div>
				{#if filteredChecklistTags.length > 0}<div
						class="detail-tag-checklist"
						role="group"
						aria-label="Available tags"
					>
						{#each filteredChecklistTags as tag (tag)}{const selected = $derived(
								selectedTagKeys.has(normalizeRecipeTagMatchKey(tag) || normalizeFacetKey(tag))
							)}<ToggleButton
								class={{ 'detail-tag-option': true, active: selected }}
								pressed={selected}
								disabled={!selected && !canAddMoreTags}
								handoff={{
									row: '.detail-tag-option',
									target: '.detail-tag-option',
									within: '#recipe-detail-tags-editor',
									fallback: '#recipe-detail-tag-query'
								}}
								onclick={() => commitTagToggle(tag, false)}
							>
								{#if selected}<Check size={14} aria-hidden="true" />{:else}<Plus
										size={14}
										aria-hidden="true"
									/>{/if}<span>{tag}</span>
							</ToggleButton>{/each}
					</div>{:else if !newTagCandidate}<p class="muted detail-tag-empty">
						Type a tag name above to add your first tag.
					</p>{/if}
				{#if !canAddMoreTags}<p class="field-help detail-tag-limit">
						Up to {MAX_DRAFT_UI_TAGS} tags can be applied from the quick editor.
					</p>{/if}
			</div>{/if}
		{#if scheduledMeal}{const scheduledMealNote = $derived(scheduledMeal.note?.trim() ?? '')}
			<div class="detail-scheduled-strip">
				<div class="detail-scheduled-copy">
					<span class="detail-scheduled-label">
						{scheduledMeal.label}
					</span>{#if scheduledMeal.cookedLabel}<span class="detail-scheduled-badge">
							{scheduledMeal.cookedLabel}
						</span>{/if}{#if scheduledMealNote}<p class="detail-scheduled-note">
							{scheduledMealNote}
						</p>{/if}
				</div>
				{#if scheduledMeal.canReopen && onreopen}<button
						type="button"
						class="secondary detail-reopen-button"
						aria-label={scheduledMeal.reopenLabel}
						{@attach fromAction(focusHandoff, () => ({
							within: '.recipe-dialog',
							target: '.detail-actions button.primary',
							fallback: '.close-detail'
						}))}
						onclick={() => onreopen()}
					>
						Reopen
					</button>{/if}
			</div>{/if}
		<div class="detail-actions">
			<button
				class="primary"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) cook(servingCount);
				}}
			>
				<Check size={17} /> Mark cooked
			</button><button
				class="secondary"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) plan(servingCount);
				}}
			>
				<CalendarPlus size={17} /> Plan a meal
			</button><button
				class="secondary"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) shop(servingCount);
				}}
			>
				<ShoppingBasket size={17} /> Shopping list
			</button><button
				class="secondary recipe-manage-button"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) share(servingCount);
				}}
			>
				<Share2 size={17} /> Share
			</button><button
				class="secondary recipe-manage-button"
				disabled={!validServings}
				aria-describedby={!validServings
					? describeBy('servings-help', servingsError ? servingsAria.errorId : undefined)
					: undefined}
				onclick={() => {
					if (isValidServings(servingCount)) duplicate(servingCount);
				}}
			>
				<Copy size={17} /> Duplicate
			</button><button
				type="button"
				class="secondary recipe-manage-button"
				data-dialog-initial-focus={!focusRating && resumeFocusTarget === 'ask-basil'
					? 'prevent-scroll'
					: undefined}
				onclick={() => onaskbasil?.(activeServings)}
			>
				<MessageSquare size={17} aria-hidden="true" /> Ask Basil
			</button><button
				class={['icon-button', { active: recipe.saved }]}
				onclick={save}
				aria-pressed={Boolean(recipe.saved)}
				aria-label={bookmarkLabel(recipe.saved)}
			>
				<Bookmark size={19} fill={recipe.saved ? 'currentColor' : 'none'} />
			</button>
			<button class="secondary recipe-manage-button" onclick={toggleHidden}>
				{recipe.hidden ? 'Restore' : 'Hide'}
			</button>
			<button class="secondary recipe-manage-button" onclick={edit}>Edit</button>
			<button class="text-button recipe-manage-button" onclick={remove}>Delete</button>
		</div>
		<p class="field-help" id="servings-help">
			Enter {MIN_RECIPE_SERVINGS}–{MAX_SERVINGS.toLocaleString('en-US')} servings or pick a multiplier
			to scale ingredients, cook, plan, shop, share, or duplicate.
		</p>
		{#if servingsError}<p class="error" id={servingsAria.errorId} role="alert">
				{servingsError}
			</p>{/if}
		{#if conflict?.hasConflict}<div
				class="conflict-banner"
				role="region"
				aria-label="Dietary and allergen guidance"
			>
				<div class="conflict-banner-header">
					<span class="conflict-banner-badge">{conflict.badge}</span>
					<strong>{conflict.summary}</strong>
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
				class={{ active: tab === 'recipe' }}
				onclick={() => (tab = 'recipe')}
				onkeydown={handleTabKeydown}
			>
				The recipe
			</button><button
				bind:this={nutritionTabButton}
				type="button"
				id="recipe-tab-nutrition"
				role="tab"
				aria-selected={tab === 'nutrition'}
				aria-controls="recipe-panel-nutrition"
				tabindex={tab === 'nutrition' ? 0 : -1}
				class={{ active: tab === 'nutrition' }}
				onclick={() => (tab = 'nutrition')}
				onkeydown={handleTabKeydown}
			>
				Nutrition facts
			</button>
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
						<div class="servings-controls">
							<div class="servings" role="group" aria-label="Adjust servings">
								<label for={servingsAria.id}>Servings</label><button
									type="button"
									aria-label="Decrease servings"
									onclick={() => adjustServings(-1)}
								>
									-
								</button><input
									type="number"
									inputmode="decimal"
									min={MIN_RECIPE_SERVINGS}
									max={MAX_SERVINGS}
									step="any"
									bind:value={servingCount}
									{...servingsAria.props}
								/><button
									type="button"
									aria-label="Increase servings"
									onclick={() => adjustServings(1)}
								>
									+
								</button>
							</div>
							<div class="servings-multipliers" role="group" aria-label="Servings multipliers">
								{#each SERVING_MULTIPLIERS as multiplier}{const active = $derived(
										activeMultiplier === multiplier
									)}<button
										type="button"
										class={['servings-multiplier-button', { active }]}
										aria-pressed={active}
										aria-label={`Scale recipe by ${multiplier}×`}
										onclick={() => applyMultiplier(multiplier)}
									>
										{multiplier}×
									</button>{/each}
							</div>
						</div>
					</div>
					{#each groupRecipeIngredients(recipe.ingredients) as group}
						{#if group.heading}<h4 class="recipe-section-subheading">{group.heading}</h4>{/if}
						<ul class="ingredients-list">
							{#each group.items as item, itemIdx}{const idx = $derived(
									group.startIndex + itemIdx
								)}{const reasons = $derived(conflict?.ingredientReasons[idx])}
								<li class={{ 'conflict-ingredient': Boolean(reasons) }}>
									<span>
										{formatScaledIngredientQuantity(item.quantity, recipe.servings, activeServings)}
										{item.unit}
									</span>
									<div class="ingredient-line-body">
										<span class="ingredient-line-name">
											{item.name}{#if reasons?.length}<small class="ingredient-conflict-tag">
													{reasons.join(', ')}
												</small>{/if}
										</span>{#if item.note}{' '}<small class="ingredient-note">
												{item.note}
											</small>{/if}
									</div>
								</li>{/each}
						</ul>
					{/each}
					{#if hasActiveGuidance}<p class="label-check-note">
							Checks ingredients and tags only (steps and notes are not scanned). Check package
							labels and sub-ingredients before cooking; dietary and allergy flags are culinary
							guidance, not medical certification.
						</p>{/if}
				</div>
				<div>
					<h3>Let's make it</h3>
					{#each groupRecipeSteps(recipe.steps, recipe.stepSections) as group}
						{#if group.heading}<h4 class="recipe-section-subheading">{group.heading}</h4>{/if}
						<ol class="steps-list" start={group.startIndex + 1}>
							{#each group.steps as entry}{const i = $derived(entry.index)}{const stepNumber =
									$derived(String(i + 1).padStart(2, '0'))}{const isDone = $derived(
									completed.includes(i)
								)}
								<li>
									<ToggleButton
										class={{ done: isDone }}
										pressed={isDone}
										onclick={() =>
											(completedSteps = isDone
												? completed.filter((n) => n !== i)
												: [...completed, i])}
									>
										<span class="visually-hidden">{`Step ${stepNumber}`}</span>{#if isDone}<span
												transition:fadeMotion
												aria-hidden="true"
											>
												<Check size={16} />
											</span>{:else}<span transition:fadeMotion aria-hidden="true">
												{stepNumber}
											</span>{/if}
									</ToggleButton>
									<p class={{ muted: isDone }}>{entry.text}</p>
								</li>{/each}
						</ol>
					{/each}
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
				<label class="servings nutrition-selector" for="recipe-nutrition-mode">
					Show nutrition for<select
						id="recipe-nutrition-mode"
						aria-invalid="false"
						bind:value={nutritionMode}
					>
						<option value="serving">One serving</option><option value="scaled">
							Scaled servings
						</option><option value="recipe">Whole recipe</option>
					</select>
				</label>
				{#if pendingNutrition && !busy}<section
						class="nutrition-diff"
						aria-labelledby="nutrition-diff-heading"
					>
						<div class="nutrition-diff-header">
							<h3 id="nutrition-diff-heading">Review AI nutrition estimate</h3>
							<p class="nutrition-diff-caption">
								{nutritionAmountHeading(nutritionMode, activeServings)}: current vs. estimated
							</p>
						</div>
						<ul class="nutrition-diff-list">
							{#each NUTRITION_COMPARISON_ROWS as row}{const currentVal = $derived(
									scaleNutritionValue(recipe.nutrition[row.key], nutritionMultiplier)
								)}{const estimatedVal = $derived(
									scaleNutritionValue(pendingNutrition[row.key], nutritionMultiplier)
								)}
								<li class="nutrition-diff-row">
									<b>{row.label}</b>
									<span class="nutrition-diff-values">
										{currentVal}{row.unit} → <strong>{estimatedVal}{row.unit}</strong>
									</span>
									<span class="nutrition-diff-delta">
										{formatNutritionDelta(currentVal, estimatedVal, row.unit)}
									</span>
								</li>{/each}
						</ul>
						<div class="nutrition-diff-actions">
							<button
								type="button"
								class="primary"
								{@attach fromAction(focusHandoff, () => ({
									within: '.nutrition-panel',
									target: '.nutrition-refresh-button'
								}))}
								onclick={applyNutrition}
							>
								Apply estimate
							</button><button
								type="button"
								class="secondary"
								{@attach fromAction(focusHandoff, () => ({
									within: '.nutrition-panel',
									target: '.nutrition-refresh-button'
								}))}
								onclick={discardNutrition}
							>
								Discard
							</button>
						</div>
					</section>{/if}
				<div class="nutrition-label">
					<h3>Nutrition Facts</h3>
					<div>{recipe.servings} servings per recipe</div>
					<div class="nutrition-row thick">
						<b>Serving size</b><b>{nutritionServingSizeLabel(nutritionMode, activeServings)}</b>
					</div>
					<b class="small">{nutritionAmountHeading(nutritionMode, activeServings)}</b>
					<div class="calories">
						<b>Calories</b><strong>
							{scaleNutritionValue(recipe.nutrition.calories, nutritionMultiplier)}
						</strong>
					</div>
					<div class="nutrition-row">
						<b>Total Fat</b><span>
							{scaleNutritionValue(recipe.nutrition.fat, nutritionMultiplier)}g
						</span>
					</div>
					<div class="nutrition-row">
						<span>Saturated Fat</span><span>
							{scaleNutritionValue(recipe.nutrition.saturatedFat, nutritionMultiplier)}g
						</span>
					</div>
					<div class="nutrition-row">
						<b>Sodium</b><span>
							{scaleNutritionValue(recipe.nutrition.sodium, nutritionMultiplier)}mg
						</span>
					</div>
					<div class="nutrition-row">
						<b>Total Carbohydrate</b><span>
							{scaleNutritionValue(recipe.nutrition.carbs, nutritionMultiplier)}g
						</span>
					</div>
					<div class="nutrition-row">
						<span>Dietary Fiber</span><span>
							{scaleNutritionValue(recipe.nutrition.fiber, nutritionMultiplier)}g
						</span>
					</div>
					<div class="nutrition-row">
						<span>Total Sugars</span><span>
							{scaleNutritionValue(recipe.nutrition.sugar, nutritionMultiplier)}g
						</span>
					</div>
					<div class="nutrition-row thick">
						<b>Protein</b><span>
							{scaleNutritionValue(recipe.nutrition.protein, nutritionMultiplier)}g
						</span>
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
						{@attach fromAction(busyAction, () => busy)}
						onclick={() => {
							if (!busy) nutrition();
						}}
					>
						{busy ? 'Refreshing nutrition estimate…' : 'Refresh nutrition estimate with AI'}
					</button>
					{#if busy && cancelHandler}<button
							type="button"
							class="secondary nutrition-cancel-button"
							{@attach fromAction(focusHandoff, () => ({
								within: '.nutrition-actions',
								target: '.nutrition-refresh-button'
							}))}
							onclick={cancelHandler}
						>
							Cancel
						</button>{/if}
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
						>
							<Star size={25} fill={(recipe.rating ?? 0) >= n ? 'currentColor' : 'none'} />
						</button>{/each}
				</div>
				{#if recipe.rating !== undefined}<button
						type="button"
						class="text-button clear-rating"
						onclick={() => {
							rate(undefined);
							starButtons[0]?.focus();
						}}
					>
						Clear rating
					</button>{/if}
			</div>
		</div>
		{#if sourceName}<p class="muted recipe-source-credit">Source: {sourceName}</p>{/if}
		{#if sourceUrl}<a class="source-link" href={sourceUrl} target="_blank" rel="noreferrer">
				View original recipe <ArrowUpRight size={15} />
			</a>{/if}
		<StatusRegion modal />
	</div>
</ModalDialog>

<style>
	.detail-actions {
		flex-wrap: wrap;
		align-items: center;
	}
	.detail-scheduled-strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px 14px;
		margin-top: 16px;
		padding: 10px 14px;
		background: var(--wash);
		border: 1px solid var(--line);
	}
	.detail-scheduled-copy {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
		flex: 1 1 200px;
		min-width: 0;
	}
	.detail-scheduled-label {
		font-size: 13px;
		color: var(--muted);
	}
	.detail-scheduled-badge {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink);
	}
	.detail-scheduled-note {
		flex: 1 0 100%;
		margin: 0;
		font-size: 13px;
		line-height: 1.45;
		color: var(--ink);
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.detail-reopen-button {
		min-width: 44px;
		min-height: 44px;
		padding: 6px 12px;
		font-size: 13px;
		white-space: nowrap;
	}
	.detail-tags-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-top: 14px;
	}
	.detail-tags-bar :global(.recipe-tags) {
		margin-top: 0;
	}
	.edit-recipe-tags-button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 44px;
		min-height: 44px;
		padding: 6px 12px;
		font-size: 13px;
		font-weight: 600;
	}
	.detail-tags-editor {
		margin-top: 12px;
		padding: 14px;
		background: var(--wash);
		border: 1px solid var(--line);
		display: grid;
		gap: 10px;
	}
	.detail-tag-search-label {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink);
	}
	.detail-tag-search-row {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	.detail-tag-search-row input {
		flex: 1 1 200px;
		min-width: 0;
		min-height: 44px;
		padding: 9px 12px;
		font-size: 14px;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--control-border);
	}
	.detail-add-tag-button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 44px;
		min-height: 44px;
		padding: 8px 12px;
		font-size: 13px;
		font-weight: 600;
		background: var(--surface);
	}
	.detail-tag-checklist {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.detail-tags-editor :global(.detail-tag-option) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 44px;
		min-height: 44px;
		padding: 6px 11px;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--control-border);
		font-size: 13px;
	}
	.detail-tags-editor :global(.detail-tag-option.active) {
		background: var(--chip-active-bg);
		color: var(--ink);
		border: 2px solid var(--chip-active-border);
		font-weight: 700;
		padding: 5px 10px;
	}
	.detail-tag-empty,
	.detail-tag-limit {
		margin: 0;
	}
	.recipe-manage-button {
		min-height: 44px;
		padding-inline: 12px;
		white-space: nowrap;
	}
	.servings-controls {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 6px;
	}
	.servings-multipliers {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px;
	}
	.servings-multiplier-button {
		min-width: 44px;
		min-height: 36px;
		padding: 4px 10px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		font-size: 13px;
		font-weight: 500;
		line-height: 1;
		font-variant-numeric: tabular-nums;
	}
	.servings-multiplier-button:hover {
		background: var(--wash);
	}
	.servings-multiplier-button.active {
		background: var(--chip-active-bg);
		color: var(--ink);
		border: 2px solid var(--chip-active-border);
		font-weight: 700;
		padding: 3px 9px;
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
	.nutrition-diff {
		padding: 14px;
		margin-bottom: 14px;
		background: var(--wash);
		border: 1px solid var(--line);
	}
	.nutrition-diff-header h3 {
		margin: 0 0 4px;
		font-size: 16px;
	}
	.nutrition-diff-caption {
		margin: 0 0 10px;
		font-size: 13px;
		color: var(--muted);
	}
	.nutrition-diff-list {
		display: grid;
		gap: 6px;
		margin: 0 0 14px;
		padding: 0;
		list-style: none;
	}
	.nutrition-diff-row {
		display: grid;
		grid-template-columns: minmax(0, 1.3fr) auto auto;
		gap: 10px;
		align-items: baseline;
		padding: 6px 8px;
		background: var(--surface);
		border: 1px solid var(--line);
		font-size: 14px;
	}
	.nutrition-diff-row > b {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.nutrition-diff-values {
		min-width: 0;
		color: var(--ink);
		font-variant-numeric: tabular-nums;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.nutrition-diff-delta {
		min-width: 0;
		color: var(--muted);
		font-size: 13px;
		font-variant-numeric: tabular-nums;
		white-space: normal;
		overflow-wrap: anywhere;
		text-align: right;
	}
	.nutrition-diff-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.nutrition-diff-actions button {
		min-width: 44px;
		min-height: 44px;
		flex: 1 1 140px;
		justify-content: center;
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
		.servings-controls {
			align-items: flex-start;
		}
		.servings-multipliers {
			justify-content: flex-start;
		}
		.nutrition-diff-row {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			justify-content: space-between;
			gap: 4px 10px;
		}
		.nutrition-diff-row > b {
			flex: 1 0 100%;
		}
		.nutrition-diff-delta {
			text-align: left;
		}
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
	.ingredients-list li.conflict-ingredient span,
	.ingredients-list li.conflict-ingredient .ingredient-note {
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
	@media (pointer: coarse) {
		.detail-tag-search-row input {
			min-height: 44px;
			font-size: 16px;
		}
		.servings-multiplier-button {
			min-height: 44px;
		}
	}
	@media (forced-colors: active) {
		.conflict-banner,
		.conflict-banner-badge,
		.ingredient-conflict-tag {
			border: 1px solid CanvasText;
		}
	}
</style>

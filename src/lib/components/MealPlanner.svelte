<script lang="ts">
	import { onMount } from 'svelte';
	import { Check, ChevronLeft, ChevronRight, Plus, ShoppingBasket, Star, X } from '@lucide/svelte';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel
	} from '#lib/aria-labels.ts';
	import { focusHandoff } from '#lib/focus.ts';
	import { revealMotion } from '#lib/motion.ts';
	import {
		COOKED_HISTORY_PAGE_SIZE,
		MEAL_SLOTS,
		cookedBadgeFormatter,
		dateKey,
		filterRenderableCompletedMeals,
		formatCompletedDate,
		historyDateFormatter,
		isMobileCalendarViewport,
		mealSlotKey,
		observeMobileCalendar,
		partitionMealsSinglePass,
		sliceVisibleCompletedMeals,
		weekDatesForOffset,
		weekdayFormatter,
		type PlannerMealBuckets
	} from '#lib/planner.ts';
	import { recipeCover, recipePlaceholder } from '#lib/recipe-cover.ts';
	import type { Meal, Recipe } from '#lib/types.ts';

	interface Props {
		recipes: Recipe[];
		meals: Iterable<Meal>;
		recipesById?: ReadonlyMap<string, Recipe>;
		mealBuckets?: PlannerMealBuckets;
		weekOffset?: number;
		cookedHistoryLimit?: number;
		calendarGrid?: HTMLDivElement | undefined;
		onPlanMeal?: (slotTarget?: { date: string; slot: string }) => void;
		onShowCurrentWeek?: () => void;
		onShopWeek?: (recipes: Recipe[], meals: Meal[], sourceKey: string) => void;
		onEmptyWeekShop?: () => void;
		onOpenRecipe?: (recipe: Recipe, servings?: number) => void;
		onEditMeal?: (meal: Meal) => void;
		onCookMeal?: (meal: Meal) => void;
		onRemoveMeal?: (meal: Meal) => void;
		onUseLeftover?: (meal: Meal) => void;
		onClearLeftovers?: (meal: Meal) => void;
	}

	let {
		recipes,
		meals,
		recipesById: providedRecipesById,
		mealBuckets: providedMealBuckets,
		weekOffset = $bindable(0),
		cookedHistoryLimit = $bindable(COOKED_HISTORY_PAGE_SIZE),
		calendarGrid = $bindable<HTMLDivElement | undefined>(undefined),
		onPlanMeal = () => {},
		onShowCurrentWeek = () => {
			weekOffset = 0;
		},
		onShopWeek = () => {},
		onEmptyWeekShop = () => {},
		onOpenRecipe = () => {},
		onEditMeal = () => {},
		onCookMeal = () => {},
		onRemoveMeal = () => {},
		onUseLeftover = () => {},
		onClearLeftovers = () => {}
	}: Props = $props();

	let mobileCalendar = $state(isMobileCalendarViewport());

	onMount(() =>
		observeMobileCalendar((matches) => {
			mobileCalendar = matches;
		})
	);

	let week = $derived(weekDatesForOffset(weekOffset));
	let effectiveRecipesById = $derived(
		providedRecipesById ?? new Map(recipes.map((recipe) => [recipe.id, recipe]))
	);
	let effectiveBuckets = $derived(providedMealBuckets ?? partitionMealsSinglePass(meals));
	let mealsByDateSlot = $derived(effectiveBuckets.mealsByDateSlot);
	let completedMeals = $derived(effectiveBuckets.completedMeals);
	let renderableCompletedMeals = $derived(
		filterRenderableCompletedMeals(completedMeals, effectiveRecipesById)
	);
	let visibleCompletedMeals = $derived(
		sliceVisibleCompletedMeals(renderableCompletedMeals, cookedHistoryLimit)
	);
	let cookedHistoryLabels = $derived.by(() => {
		const disambiguateUse = createLabelDisambiguator();
		const disambiguateClear = createLabelDisambiguator();
		const disambiguateRating = createLabelDisambiguator();
		const map = new Map<
			string,
			{
				completedDate: string;
				useLeftover?: string;
				clearLeftovers?: string;
				rating: string;
			}
		>();
		for (const meal of visibleCompletedMeals) {
			const recipe = effectiveRecipesById.get(meal.recipeId);
			if (!recipe) continue;
			const title = normalizeLabelPart(recipe.title) || 'Untitled recipe';
			const completedDate = formatCompletedDate(meal.completedAt, historyDateFormatter);
			const hasLeftovers = Boolean(meal.leftoverServings);
			const ratingPrefix = recipe.rating ? 'View rating' : 'Rate recipe';
			map.set(meal.id, {
				completedDate,
				useLeftover: hasLeftovers
					? disambiguateUse(prefixSafeLabel('Use 1 leftover', title, completedDate))
					: undefined,
				clearLeftovers: hasLeftovers
					? disambiguateClear(prefixSafeLabel('Clear leftovers', title, completedDate))
					: undefined,
				rating: disambiguateRating(prefixSafeLabel(ratingPrefix, title, completedDate))
			});
		}
		return map;
	});
	let todayKey = $derived.by(() => {
		void weekOffset;
		return dateKey(new Date());
	});

	function handleShopWeek() {
		const weekKeys = new Set(week.map((day) => dateKey(day)));
		const weekMeals: Meal[] = [];
		for (const [slotKey, slotMeals] of mealsByDateSlot) {
			const colonIdx = slotKey.indexOf(':');
			const slotDate = colonIdx === -1 ? slotKey : slotKey.slice(0, colonIdx);
			if (!weekKeys.has(slotDate)) continue;
			for (const meal of slotMeals) {
				if (!meal.completedAt) weekMeals.push(meal);
			}
		}
		if (!weekMeals.length) {
			onEmptyWeekShop();
			return;
		}
		const recipeIds = new Set(weekMeals.map((meal) => meal.recipeId));
		onShopWeek(
			recipes.filter((recipe) => recipeIds.has(recipe.id)),
			weekMeals,
			`week:${dateKey(week[0])}`
		);
	}
</script>

<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
	<div>
		<h1>Meal planner<span class="heading-spark" aria-hidden="true">✷</span></h1>
		<p>Schedule meals and build your weekly shopping list.</p>
	</div>
	<button class="primary" onclick={() => onPlanMeal()}><Plus size={17} /> Plan a meal</button>
</section>
<div class="calendar-toolbar">
	<div>
		<button class="icon-button" onclick={() => weekOffset--} aria-label="Previous week"
			><ChevronLeft size={20} /></button
		>
		<h2>
			{week[0].toLocaleDateString('en', { month: 'long', day: 'numeric' })} – {week[6].toLocaleDateString(
				'en',
				{
					month: week[0].getMonth() !== week[6].getMonth() ? 'short' : undefined,
					day: 'numeric'
				}
			)}
		</h2>
		<button class="icon-button" onclick={() => weekOffset++} aria-label="Next week"
			><ChevronRight size={20} /></button
		><button class="text-button" onclick={onShowCurrentWeek}>This week</button>
	</div>
	<button class="secondary" onclick={handleShopWeek}
		><ShoppingBasket size={17} /> Shop this week</button
	>
</div>
{#key weekOffset}<div
		bind:this={calendarGrid}
		class="calendar-grid"
		in:revealMotion|global={{ y: 8, duration: 220 }}
	>
		{#each week as day}{@const dayKey = dateKey(day)}
			<div data-date={dayKey} class:today={dayKey === todayKey} class="calendar-day">
				<div class="day-heading">
					<span>{weekdayFormatter.format(day)}</span><b>{day.getDate()}</b>
				</div>
				{#each MEAL_SLOTS as slot}<div class="meal-slot">
						<span class="meal-label">{slot}</span
						>{#each mealsByDateSlot.get(mealSlotKey(dayKey, slot)) ?? [] as meal}{@const recipe =
								effectiveRecipesById.get(meal.recipeId)}{#if recipe}<div class="calendar-meal">
									<button
										class="meal-open"
										use:recipeCover={recipe}
										onclick={() => onOpenRecipe(recipe, meal.servings)}
										>{#if !mobileCalendar}<img
												src={recipe.image || recipePlaceholder(recipe)}
												alt=""
												width="180"
												height="65"
												loading="lazy"
												decoding="async"
											/>{/if}<b>{recipe.title}</b><small
											>{recipe.time} min · {meal.servings} servings</small
										></button
									>
									<div class="calendar-meal-actions">
										{#if meal.completedAt}{@const cookedDate = formatCompletedDate(
												meal.completedAt,
												cookedBadgeFormatter,
												''
											)}<small class="cooked-badge"
												>{cookedDate ? `Cooked ${cookedDate}` : 'Cooked'}</small
											>{:else}<button class="text-button" onclick={() => onEditMeal(meal)}
												>Edit</button
											><button class="text-button" onclick={() => onCookMeal(meal)}>Cooked</button
											>{/if}
										<button
											class="remove-meal"
											aria-label="Remove planned meal"
											use:focusHandoff={{
												row: '.calendar-meal',
												target: '.remove-meal',
												within: '.meal-slot',
												fallback: '.add-meal'
											}}
											onclick={() => onRemoveMeal(meal)}><X size={13} /></button
										>
									</div>
								</div>{/if}{/each}<button
							class="add-meal"
							onclick={() => onPlanMeal({ date: dayKey, slot })}
							aria-label={`Plan ${slot} for ${day.toDateString()}`}><Plus size={17} /></button
						>
					</div>{/each}
			</div>{/each}
	</div>{/key}
<section class="cooked-history">
	<div class="section-line">
		<h2>Cooked history</h2>
		<span class="muted">{completedMeals.length} meals</span>
	</div>
	{#if renderableCompletedMeals.length}<div class="cooked-history-list">
			{#each visibleCompletedMeals as meal (meal.id)}{@const recipe = effectiveRecipesById.get(
					meal.recipeId
				)}{@const historyLabels = cookedHistoryLabels.get(meal.id)}{#if recipe}<article
						class="cooked-history-row"
						use:recipeCover={recipe}
					>
						<img
							src={recipe.image || recipePlaceholder(recipe)}
							alt=""
							width="54"
							height="48"
							loading="lazy"
							decoding="async"
						/>
						<div>
							<b>{recipe.title}</b><span
								>{historyLabels?.completedDate ??
									formatCompletedDate(meal.completedAt, historyDateFormatter)} · {meal.servings}
								servings{meal.leftoverServings ? ` · ${meal.leftoverServings} leftover` : ''}</span
							>
						</div>
						<div class="cooked-history-actions">
							{#if meal.leftoverServings}<button
									class="text-button"
									aria-label={historyLabels?.useLeftover}
									use:focusHandoff={{
										within: '.cooked-history-actions',
										target: 'button'
									}}
									onclick={() => onUseLeftover(meal)}>Use 1 leftover</button
								><button
									class="text-button"
									aria-label={historyLabels?.clearLeftovers}
									use:focusHandoff={{
										within: '.cooked-history-actions',
										target: 'button'
									}}
									onclick={() => onClearLeftovers(meal)}>Clear leftovers <Check size={15} /></button
								>{/if}<button
								class="text-button"
								aria-label={historyLabels?.rating}
								onclick={() => onOpenRecipe(recipe)}
								>{recipe.rating ? 'View rating' : 'Rate recipe'} <Star size={15} /></button
							>
						</div>
					</article>{/if}{/each}
		</div>
		{#if renderableCompletedMeals.length > cookedHistoryLimit}<button
				type="button"
				class="secondary history-more"
				use:focusHandoff={{ within: '.cooked-history', fallback: '#kitchen-content' }}
				onclick={() => (cookedHistoryLimit += COOKED_HISTORY_PAGE_SIZE)}>Show more</button
			>{/if}{:else}<p class="muted history-empty">
			Meals marked cooked will appear here. You can add leftovers and update pantry stock when you
			finish a meal.
		</p>{/if}
</section>

<style>
	.calendar-meal-actions {
		min-height: 34px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 2px;
		padding: 2px 6px 0;
	}
	.calendar-meal-actions .text-button {
		min-height: 32px;
		padding: 3px 2px;
		font-size: 12px;
	}
	.calendar-meal-actions .remove-meal {
		position: static;
		min-width: 30px;
		min-height: 30px;
		display: grid;
		place-items: center;
	}
	.cooked-badge {
		color: var(--green);
		font-size: 12px;
		font-weight: 600;
	}
	.cooked-history {
		margin: 38px 0 12px;
	}
	.cooked-history .section-line {
		padding-bottom: 12px;
		border-bottom: 1px solid var(--line);
	}
	.cooked-history .section-line h2 {
		font-size: 20px;
	}
	.cooked-history-list {
		display: flex;
		flex-direction: column;
	}
	.cooked-history-row {
		display: grid;
		grid-template-columns: 54px minmax(0, 1fr) auto;
		align-items: center;
		gap: 12px;
		padding: 12px 0;
		border-bottom: 1px solid var(--line);
	}
	.cooked-history-row img {
		width: 54px;
		height: 48px;
		object-fit: cover;
	}
	.cooked-history-row > div {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.cooked-history-row b {
		font-weight: 600;
	}
	.cooked-history-row span,
	.history-empty {
		color: var(--muted);
		font-size: 14px;
	}
	.cooked-history-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 8px;
	}
	.cooked-history-actions button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 44px;
	}
	.history-empty {
		margin-top: 12px;
	}
	.history-more {
		margin-top: 16px;
		min-height: 44px;
	}
	@media (max-width: 650px) {
		.cooked-history-row {
			grid-template-columns: 46px minmax(0, 1fr);
			gap: 8px 10px;
		}
		.cooked-history-row img {
			width: 46px;
			height: 44px;
		}
		.cooked-history-actions {
			grid-column: 2;
			justify-content: flex-start;
		}
	}
	@media (pointer: coarse) {
		.calendar-meal-actions .text-button {
			min-width: 44px;
			min-height: 44px;
			padding: 6px 8px;
		}
		.calendar-meal-actions .remove-meal {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
	}
</style>

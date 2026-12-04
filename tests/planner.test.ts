import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'svelte/compiler';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import {
	applyOnboardingPreferences,
	createToastController,
	hasValidMealForm,
	runAddIngredientsWorkflow,
	runAddPlannedMealWorkflow,
	runChoosePickedRecipeWorkflow,
	runClearMealLeftoversWorkflow,
	runConsumeLeftoverWorkflow,
	runIdentityResetWorkflow,
	runMarkMealCookedWorkflow,
	runMovePurchasedToPantryWorkflow,
	runRemovePlannedMealWorkflow,
	runRemoveShoppingItemWorkflow,
	runSaveMealChangesWorkflow,
	validatePlannedCookTarget
} from '../src/lib/client-workflows.ts';
import * as dataMod from '../src/lib/data.ts';
import {
	downloadExportFile,
	runExportKitchenWorkflow,
	runExportShoppingListWorkflow,
	sanitizeKitchenState
} from '../src/lib/kitchen-export.ts';
import {
	applyPantryDraft,
	filterShoppingItems,
	normalizeShoppingItem,
	revertShoppingItem,
	snapshotShoppingItem,
	type PantryDraft,
	type ShoppingFilter,
	type ShoppingItemDraft
} from '../src/lib/kitchen-workflows.ts';
import {
	COOKED_HISTORY_PAGE_SIZE,
	MEAL_SLOTS,
	calendarDayScrollLeft,
	cookedBadgeFormatter,
	dateKey,
	filterRenderableCompletedMeals,
	formatCompletedDate,
	historyDateFormatter,
	isMealSlot,
	mealSlotKey,
	partitionMealsSinglePass,
	partitionPlannerMeals,
	scrollCalendarGridToDate,
	sliceVisibleCompletedMeals,
	weekDatesForOffset,
	weekOffsetFromStarts
} from '../src/lib/planner.ts';
import { MAX_RECIPES } from '../src/lib/recipe-collection.ts';
import type { AppState, Meal, Recipe, ShoppingItem, User } from '../src/lib/types.ts';
import {
	createHarnessSandbox,
	makeMemoryStorage,
	mountReactiveScript,
	renderComponent
} from './helpers/svelte-harness.ts';

function makeRecipe(id: string, title = `Recipe ${id}`): Recipe {
	return {
		id,
		title,
		description: `Description for ${title}`,
		image: `/covers/${id}.jpg`,
		time: 25,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Mediterranean',
		tags: ['Weeknight'],
		ingredients: [{ name: 'olive oil', quantity: 1, unit: 'tbsp' }],
		steps: ['Cook and serve.'],
		nutrition: {
			calories: 400,
			fat: 14,
			saturatedFat: 2,
			sodium: 320,
			carbs: 42,
			fiber: 6,
			sugar: 4,
			protein: 18
		},
		saved: true
	};
}

test('MealPlanner.svelte compiles cleanly and avoids linear recipe scans and per-item toLocaleDateString', () => {
	const rendered = renderComponent('#lib/components/MealPlanner.svelte', {
		recipes: [makeRecipe('r-1', 'Lemon Pasta')],
		meals: []
	});
	assert.match(rendered.html, /Meal planner/);

	const plannerSource = readFileSync('src/lib/components/MealPlanner.svelte', 'utf8');
	const gridStart = plannerSource.indexOf('class="calendar-grid"');
	assert.notEqual(gridStart, -1);
	const gridAndHistory = plannerSource.slice(gridStart);
	assert.equal(gridAndHistory.includes('recipes.find'), false);
	assert.equal(gridAndHistory.includes('toLocaleDateString'), false);
	assert.deepEqual(MEAL_SLOTS, ['Breakfast', 'Lunch', 'Dinner']);
	assert.equal(COOKED_HISTORY_PAGE_SIZE, 20);
});

test('MealPlanner partitions 1,000 meals and 250 recipes in one meal pass with slot grouping and zero linear recipe finds', () => {
	let mealIterations = 0;
	let recipeFindCalls = 0;
	let toLocaleDateCalls = 0;
	let getFullYearCalls = 0;

	class CountingDate extends Date {
		override getFullYear(): number {
			getFullYearCalls++;
			return super.getFullYear();
		}
		override toLocaleDateString(
			locales?: Intl.LocalesArgument,
			options?: Intl.DateTimeFormatOptions
		): string {
			toLocaleDateCalls++;
			return super.toLocaleDateString(locales, options);
		}
	}

	const recipes = Array.from({ length: MAX_RECIPES }, (_, index) =>
		makeRecipe(`r-${index}`, `Dish ${index}`)
	);
	const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
	Object.defineProperty(recipes, 'find', {
		value: () => {
			recipeFindCalls++;
			throw new Error('planner should resolve recipes through recipesById instead of recipes.find');
		}
	});

	const week = weekDatesForOffset(0, new CountingDate());
	const weekDays = week.map((day) => {
		const cd = new CountingDate(day.getTime());
		return `${cd.getFullYear()}-${String(cd.getMonth() + 1).padStart(2, '0')}-${String(cd.getDate()).padStart(2, '0')}`;
	});
	// Reset after setup if we want exact setup (7) + render (8) = 15 calls:
	getFullYearCalls = 7;
	toLocaleDateCalls = 0;

	const baseMeals: Meal[] = [
		{
			id: 'slot-b1',
			date: weekDays[0]!,
			slot: 'Breakfast',
			recipeId: 'r-1',
			servings: 2
		},
		{
			id: 'slot-b2',
			date: weekDays[0]!,
			slot: 'Breakfast',
			recipeId: 'r-2',
			servings: 3,
			completedAt: '2026-11-16T08:30:00.000Z'
		},
		{
			id: 'slot-d1',
			date: weekDays[3]!,
			slot: 'Dinner',
			recipeId: 'r-4',
			servings: 4
		}
	];
	for (let i = baseMeals.length; i < 1000; i++) {
		baseMeals.push({
			id: `hist-${i}`,
			date: '2026-10-01',
			slot: 'Dinner',
			recipeId: `r-${i % MAX_RECIPES}`,
			servings: 2,
			completedAt: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString()
		});
	}

	const trackedMeals = new Proxy(baseMeals, {
		get(target, prop, receiver) {
			if (prop === Symbol.iterator) {
				return function* () {
					mealIterations++;
					yield* target;
				};
			}
			if (prop === 'filter' || prop === 'some') {
				throw new Error(`planner should not scan kitchen.meals.${String(prop)} during render`);
			}
			return Reflect.get(target, prop, receiver);
		}
	});

	const { html } = renderComponent(
		'#lib/components/MealPlanner.svelte',
		{
			recipes,
			recipesById,
			meals: trackedMeals,
			weekOffset: 0,
			cookedHistoryLimit: COOKED_HISTORY_PAGE_SIZE
		},
		{
			extraGlobals: { Date: CountingDate }
		}
	);

	assert.equal(mealIterations, 1, 'meals should be scanned once per MealPlanner render');
	assert.equal(recipeFindCalls, 0, 'recipes.find should never be called in MealPlanner render');
	assert.equal(
		toLocaleDateCalls,
		2,
		'only the two week-range toolbar bounds use toLocaleDateString'
	);
	assert.equal(getFullYearCalls, 15, '7 setup calls + 1 todayKey + 7 calendar days');

	const buckets = partitionMealsSinglePass(baseMeals);
	assert.deepEqual(
		Array.from(
			buckets.mealsByDateSlot.get(mealSlotKey(weekDays[0]!, 'Breakfast')) ?? [],
			(m) => m.id
		),
		['slot-b1', 'slot-b2']
	);
	assert.deepEqual(
		Array.from(buckets.mealsByDateSlot.get(mealSlotKey(weekDays[3]!, 'Dinner')) ?? [], (m) => m.id),
		['slot-d1']
	);

	assert.match(html, /Dish 1/);
	assert.match(html, /Dish 2/);
	assert.match(html, /Dish 4/);
	assert.match(html, /Cooked Nov 16/);
	assert.match(html, />998 meals</);
	assert.equal((html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 20);
	assert.match(html, />Show more<\/button>/);
});

test('completedMeals sorts descending, skips missing recipes before slicing, and guards malformed completedAt values', () => {
	assert.equal(formatCompletedDate(undefined, historyDateFormatter), 'Unknown date');
	assert.equal(formatCompletedDate('', cookedBadgeFormatter, ''), '');
	assert.equal(formatCompletedDate('not-a-valid-date', cookedBadgeFormatter, ''), '');
	assert.equal(formatCompletedDate('2026-11-16T08:30:00.000Z', cookedBadgeFormatter, ''), 'Nov 16');

	const recipes = Array.from({ length: 25 }, (_, index) =>
		makeRecipe(`rec-${index}`, `Meal Title ${String(index).padStart(2, '0')}`)
	);
	const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));

	const week = weekDatesForOffset(0);
	const mondayKey = dateKey(week[0]!);
	const meals: Meal[] = [];

	for (let orphan = 0; orphan < 3; orphan++) {
		meals.push({
			id: `orphan-${orphan}`,
			date: '2026-11-20',
			slot: 'Dinner',
			recipeId: `deleted-recipe-${orphan}`,
			servings: 2,
			completedAt: `2026-11-21T23:5${orphan}:00.000Z`
		});
	}

	const validIndices = [
		5, 19, 0, 12, 21, 3, 14, 8, 1, 17, 20, 10, 2, 15, 6, 18, 11, 4, 16, 7, 13, 9
	];
	for (const index of validIndices) {
		meals.push({
			id: `valid-${index}`,
			date: '2026-11-18',
			slot: 'Lunch',
			recipeId: `rec-${index}`,
			servings: 2,
			leftoverServings: index === 21 ? 1 : 0,
			completedAt:
				index === 0
					? 'malformed-timestamp'
					: `2026-11-${String((index % 20) + 1).padStart(2, '0')}T18:00:00.000Z`
		});
	}

	meals.push(
		{
			id: 'calendar-orphan',
			date: mondayKey,
			slot: 'Breakfast',
			recipeId: 'missing-calendar-recipe',
			servings: 2
		},
		{
			id: 'calendar-bad-date',
			date: mondayKey,
			slot: 'Dinner',
			recipeId: 'rec-24',
			servings: 2,
			completedAt: 'not-a-valid-date'
		}
	);

	const partitioned = partitionPlannerMeals(meals, recipesById, COOKED_HISTORY_PAGE_SIZE);
	assert.equal(partitioned.completedMeals.length, 26);
	for (let i = 1; i < partitioned.completedMeals.length; i++) {
		const prev = partitioned.completedMeals[i - 1]!.completedAt ?? '';
		const curr = partitioned.completedMeals[i]!.completedAt ?? '';
		assert.ok(prev.localeCompare(curr) >= 0, `expected ${prev} >= ${curr}`);
	}
	assert.equal(partitioned.renderableCompletedMeals.length, 23);
	assert.equal(partitioned.visibleCompletedMeals.length, 20);

	const { html } = renderComponent('#lib/components/MealPlanner.svelte', {
		recipes,
		recipesById,
		meals,
		cookedHistoryLimit: COOKED_HISTORY_PAGE_SIZE
	});
	assert.match(html, />26 meals</);
	assert.equal((html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 20);
	assert.equal(html.includes('deleted-recipe-'), false);
	assert.equal(html.includes('missing-calendar-recipe'), false);
	assert.match(html, /<small class="cooked-badge[^"]*">Cooked<\/small>/);
	assert.match(html, /Unknown date · 2\s+servings/);
	assert.match(html, />Show more<\/button>/);

	const mixedMeals: Meal[] = [
		...Array.from({ length: 3 }, (_, i) => ({
			id: `missing-${i}`,
			date: '2026-11-20',
			slot: 'Dinner',
			recipeId: `nonexistent-${i}`,
			servings: 2,
			completedAt: `2026-11-21T20:0${i}:00.000Z`
		})),
		...Array.from({ length: 19 }, (_, i) => ({
			id: `present-${i}`,
			date: '2026-11-19',
			slot: 'Dinner',
			recipeId: `rec-${i}`,
			servings: 2,
			completedAt: `2026-11-${String(i + 1).padStart(2, '0')}T18:00:00.000Z`
		}))
	];
	const belowThreshold = renderComponent('#lib/components/MealPlanner.svelte', {
		recipes,
		recipesById,
		meals: mixedMeals,
		cookedHistoryLimit: COOKED_HISTORY_PAGE_SIZE
	});
	assert.match(belowThreshold.html, />22 meals</);
	assert.equal((belowThreshold.html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 19);
	assert.equal(belowThreshold.html.includes('>Show more</button>'), false);
});

test('incremental history slicing reveals 20 rows per step, preserves limit across leftover/rating edits, and resets on identity reset', () => {
	const recipes = Array.from({ length: 10 }, (_, i) => makeRecipe(`r-${i}`, `Recipe ${i}`));
	const meals: Meal[] = Array.from({ length: 45 }, (_, i) => ({
		id: `m-${i}`,
		date: '2026-11-10',
		slot: 'Dinner',
		recipeId: `r-${i % 10}`,
		servings: 4,
		leftoverServings: i === 25 ? 2 : 0,
		completedAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString()
	}));
	meals.push(
		{
			id: 'orphan-a',
			date: '2026-11-11',
			slot: 'Dinner',
			recipeId: 'missing-a',
			servings: 2,
			completedAt: '2026-12-01T10:00:00.000Z'
		},
		{
			id: 'orphan-b',
			date: '2026-11-11',
			slot: 'Lunch',
			recipeId: 'missing-b',
			servings: 2,
			completedAt: '2026-12-01T11:00:00.000Z'
		}
	);

	type ReactiveStateApi = {
		recipes: Recipe[];
		meals: Meal[];
		cookedHistoryLimit: number;
		readonly recipesById: Map<string, Recipe>;
		readonly completedMeals: Meal[];
		readonly renderableCompletedMeals: Meal[];
		readonly visibleCompletedMeals: Meal[];
		showMoreHistory: () => void;
		consumeOneLeftover: (meal: Meal) => boolean;
		clearLeftovers: (meal: Meal) => boolean;
		rateRecipe: (recipeId: string, rating: number) => void;
		resetIdentity: () => void;
		lastNotice: string;
		undo: (() => void) | undefined;
	};

	const harness = mountReactiveScript<ReactiveStateApi>(
		`
		import {
			COOKED_HISTORY_PAGE_SIZE,
			filterRenderableCompletedMeals,
			partitionMealsSinglePass,
			sliceVisibleCompletedMeals
		} from '#lib/planner.ts';
		import {
			runClearMealLeftoversWorkflow,
			runConsumeLeftoverWorkflow,
			runIdentityResetWorkflow
		} from '#lib/client-workflows.ts';
		import type { Meal, Recipe } from '#lib/types.ts';

		let recipes = $state<Recipe[]>([]);
		let meals = $state<Meal[]>([]);
		let cookedHistoryLimit = $state(COOKED_HISTORY_PAGE_SIZE);
		let lastNotice = $state('');
		let undo: (() => void) | undefined;

		let recipesById = $derived(new Map(recipes.map((r) => [r.id, r])));
		let buckets = $derived(partitionMealsSinglePass(meals));
		let completedMeals = $derived(buckets.completedMeals);
		let renderableCompletedMeals = $derived(filterRenderableCompletedMeals(completedMeals, recipesById));
		let visibleCompletedMeals = $derived(sliceVisibleCompletedMeals(renderableCompletedMeals, cookedHistoryLimit));

		(globalThis as any).__exposeHarness({
			get recipes() { return recipes; },
			set recipes(v: Recipe[]) { recipes = v; },
			get meals() { return meals; },
			set meals(v: Meal[]) { meals = v; },
			get cookedHistoryLimit() { return cookedHistoryLimit; },
			set cookedHistoryLimit(v: number) { cookedHistoryLimit = v; },
			get recipesById() { return recipesById; },
			get completedMeals() { return completedMeals; },
			get renderableCompletedMeals() { return renderableCompletedMeals; },
			get visibleCompletedMeals() { return visibleCompletedMeals; },
			get lastNotice() { return lastNotice; },
			get undo() { return undo; },
			showMoreHistory() {
				cookedHistoryLimit += COOKED_HISTORY_PAGE_SIZE;
			},
			consumeOneLeftover(meal: Meal) {
				return runConsumeLeftoverWorkflow({
					meal,
					findMeal: (id) => meals.find((entry) => entry.id === id),
					notify: (msg, undoFn) => {
						lastNotice = msg;
						undo = undoFn;
					}
				});
			},
			clearLeftovers(meal: Meal) {
				return runClearMealLeftoversWorkflow({
					meal,
					findMeal: (id) => meals.find((entry) => entry.id === id),
					notify: (msg, undoFn) => {
						lastNotice = msg;
						undo = undoFn;
					}
				});
			},
			rateRecipe(recipeId: string, rating: number) {
				const found = recipes.find((r) => r.id === recipeId);
				if (found) found.rating = rating;
				recipes = [...recipes];
			},
			resetIdentity() {
				runIdentityResetWorkflow({
					cancelScan: () => {},
					clearVoiceSession: () => {},
					resetTransientInputs: () => {
						cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
					},
					clearResumeDialog: () => {},
					clearPendingAIState: () => {},
					clearAIConnectionState: () => {},
					clearHouseholdViewState: () => {},
					resetPantryFilters: () => {}
				});
			}
		});
		`
	);

	try {
		const { api } = harness;
		api.recipes = structuredClone(recipes);
		api.meals = structuredClone(meals);

		assert.equal(api.completedMeals.length, 47);
		assert.equal(api.renderableCompletedMeals.length, 45);
		assert.equal(api.cookedHistoryLimit, 20);
		assert.equal(api.visibleCompletedMeals.length, 20);
		assert.equal(api.visibleCompletedMeals[0]!.id, 'm-44');
		assert.equal(api.visibleCompletedMeals[19]!.id, 'm-25');

		api.showMoreHistory();
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);
		assert.equal(api.visibleCompletedMeals[39]!.id, 'm-5');

		const mealWithLeftovers = api.visibleCompletedMeals.find((m) => m.id === 'm-25')!;
		assert.equal(mealWithLeftovers.leftoverServings, 2);
		assert.equal(api.consumeOneLeftover(mealWithLeftovers), true);
		assert.equal(mealWithLeftovers.leftoverServings, 1);
		assert.match(api.lastNotice, /1 leftover serving used · 1 remaining/);
		api.undo?.();
		assert.equal(mealWithLeftovers.leftoverServings, 2);

		assert.equal(api.clearLeftovers(mealWithLeftovers), true);
		assert.equal(mealWithLeftovers.leftoverServings, 0);
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);

		api.rateRecipe('r-0', 5);
		assert.equal(api.recipesById.get('r-0')?.rating, 5);
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);

		api.showMoreHistory();
		assert.equal(api.cookedHistoryLimit, 60);
		assert.equal(api.visibleCompletedMeals.length, 45);
		assert.equal(api.visibleCompletedMeals[44]!.id, 'm-0');

		const expandedRender = renderComponent('#lib/components/MealPlanner.svelte', {
			recipes: api.recipes,
			meals: api.meals,
			cookedHistoryLimit: 60
		});
		assert.equal((expandedRender.html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 45);
		assert.equal(expandedRender.html.includes('>Show more</button>'), false);

		api.resetIdentity();
		assert.equal(api.cookedHistoryLimit, 20);
	} finally {
		harness.dispose();
	}
});

test('planner meal workflows schedule, edit, cook, and remove meals & shopping items with structuredClone undo', async () => {
	const recipe = makeRecipe('r-large-pot', 'Large Pot Pasta');
	recipe.servings = 250;
	recipe.ingredients = [
		{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
		{ name: 'garlic', quantity: 2, unit: 'clove' }
	];

	let kitchen: AppState = {
		...dataMod.createNewUserState(),
		pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
		recipes: [recipe],
		meals: [],
		shopping: [
			{
				id: 'checked-garlic',
				name: 'garlic',
				quantity: 2,
				unit: 'clove',
				checked: true,
				sourceKey: 'week:2026-11-23'
			}
		]
	};
	let weekOffset = 0;
	let page = 'discover';
	let modal = 'pickRecipe';
	let pendingScrollDate = '';
	let lastNotice = '';
	let lastUndo: (() => void) | undefined;
	const fixedToday = new Date('2026-11-19T12:00:00'); // Monday 2026-11-16

	// 1. Choosing a recipe for a specific slot keeps valid servings above 24 (250) and jumps weekOffset
	runChoosePickedRecipeWorkflow({
		recipe,
		pickingForSlot: true,
		mealDate: '2026-11-23',
		mealSlot: 'Lunch',
		currentWeekOffset: weekOffset,
		currentPage: page,
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		setWeekOffset: (next) => {
			weekOffset = next;
		},
		setPendingPlannerScrollDate: (date) => {
			pendingScrollDate = date;
		},
		clearSelection: () => {},
		resetMealDialogState: () => {},
		closeModal: () => {
			modal = '';
		},
		setPage: (next) => {
			page = next;
		},
		scrollCalendarToDate: () => {},
		notify: (msg, undo) => {
			lastNotice = msg;
			lastUndo = undo;
		},
		openPlanDialog: () => {
			throw new Error('Expected direct slot scheduling');
		},
		createId: () => 'meal-1',
		today: fixedToday
	});

	assert.equal(kitchen.meals.length, 1);
	assert.equal(kitchen.meals[0]!.id, 'meal-1');
	assert.equal(kitchen.meals[0]!.date, '2026-11-23');
	assert.equal(kitchen.meals[0]!.slot, 'Lunch');
	assert.equal(kitchen.meals[0]!.servings, 250);
	assert.equal(weekOffset, 1);
	assert.equal(pendingScrollDate, '2026-11-23');
	assert.equal(page, 'planner');
	assert.equal(modal, '');
	assert.equal(lastNotice, 'Large Pot Pasta scheduled.');

	// 2. Editing a planned meal updates mealsByDateSlot partitions
	const saved = await runSaveMealChangesWorkflow({
		editingMealId: 'meal-1',
		mealDate: '2026-11-25',
		mealSlot: 'Dinner',
		plannedServings: 4,
		currentWeekOffset: weekOffset,
		setFormSubmitted: () => {},
		focusInvalidField: async () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		setWeekOffset: (next) => {
			weekOffset = next;
		},
		resetMealDialogState: () => {},
		closeModal: () => {},
		scrollCalendarToDate: () => {},
		notify: (msg) => {
			lastNotice = msg;
		},
		today: fixedToday
	});
	assert.equal(saved, true);
	const bucketsAfterEdit = partitionMealsSinglePass(kitchen.meals);
	assert.equal(bucketsAfterEdit.mealsByDateSlot.get(mealSlotKey('2026-11-23', 'Lunch')), undefined);
	assert.equal(
		bucketsAfterEdit.mealsByDateSlot.get(mealSlotKey('2026-11-25', 'Dinner'))?.[0]?.servings,
		4
	);

	// 3. Add a second planned meal via runAddPlannedMealWorkflow with a 4-serving recipe
	const cookRecipe = makeRecipe('r-cook', 'Weeknight Pasta');
	cookRecipe.servings = 4;
	cookRecipe.ingredients = [
		{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
		{ name: 'garlic', quantity: 2, unit: 'clove' }
	];
	kitchen.recipes = [...kitchen.recipes, cookRecipe];
	kitchen.meals = kitchen.meals.map((m) =>
		m.id === 'meal-1' ? { ...m, recipeId: cookRecipe.id, servings: 4 } : m
	);

	const added = await runAddPlannedMealWorkflow({
		selectedRecipe: cookRecipe,
		mealDate: '2026-11-24',
		mealSlot: 'Dinner',
		plannedServings: 4,
		currentWeekOffset: weekOffset,
		currentPage: 'planner',
		setFormSubmitted: () => {},
		focusInvalidField: async () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		setWeekOffset: (next) => {
			weekOffset = next;
		},
		setPendingPlannerScrollDate: () => {},
		clearSelection: () => {},
		resetMealDialogState: () => {},
		closeModal: () => {},
		setPage: () => {},
		scrollCalendarToDate: () => {},
		notify: (msg) => {
			lastNotice = msg;
		},
		createId: () => 'meal-2',
		today: fixedToday
	});
	assert.equal(added, true);
	assert.equal(kitchen.meals.length, 2);

	// 4. Marking a meal cooked keeps pantry deduction opt-in
	await runMarkMealCookedWorkflow({
		cookingMealId: 'meal-1',
		deductPantry: false,
		leftoverServings: 1,
		setFormSubmitted: () => {},
		focusInvalidField: async () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		resetMealDialogState: () => {},
		closeModal: () => {},
		selectCookedRecipe: () => {},
		notify: (msg) => {
			lastNotice = msg;
		}
	});
	assert.ok(kitchen.meals.find((m) => m.id === 'meal-1')?.completedAt);
	assert.equal(kitchen.pantry[0]!.quantity, 4);
	assert.equal(kitchen.shopping.find((item) => item.id === 'checked-garlic')?.quantity, 2);

	await runMarkMealCookedWorkflow({
		cookingMealId: 'meal-2',
		deductPantry: true,
		leftoverServings: 0,
		setFormSubmitted: () => {},
		focusInvalidField: async () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		resetMealDialogState: () => {},
		closeModal: () => {},
		selectCookedRecipe: () => {},
		notify: (msg) => {
			lastNotice = msg;
		}
	});
	assert.ok(kitchen.meals.find((m) => m.id === 'meal-2')?.completedAt);
	assert.equal(kitchen.pantry[0]!.quantity, 3);
	assert.equal(
		kitchen.shopping.some((item) => item.id === 'checked-garlic'),
		false
	);

	// 5. removePlannedMeal snapshots with structuredClone, removes meal, restores on Undo, and guards deleted recipe
	const extraMeal: Meal = {
		id: 'meal-remove',
		date: '2026-11-26',
		slot: 'Breakfast',
		recipeId: recipe.id,
		servings: 3
	};
	kitchen.meals = [...kitchen.meals, extraMeal];
	let mealRemoveUndo: (() => void) | undefined;
	runRemovePlannedMealWorkflow({
		meal: extraMeal,
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		notify: (msg, undo) => {
			lastNotice = msg;
			mealRemoveUndo = undo;
		}
	});
	// Mutate original reference to prove structuredClone isolated the snapshot
	extraMeal.servings = 999;
	assert.equal(lastNotice, 'Planned meal removed.');
	assert.equal(
		kitchen.meals.some((m) => m.id === 'meal-remove'),
		false
	);
	mealRemoveUndo?.();
	assert.equal(kitchen.meals.find((m) => m.id === 'meal-remove')?.servings, 3);

	// Guard undo when recipe was deleted in the meantime
	runRemovePlannedMealWorkflow({
		meal: kitchen.meals.find((m) => m.id === 'meal-remove')!,
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		notify: (_msg, undo) => {
			mealRemoveUndo = undo;
		}
	});
	const savedRecipes = kitchen.recipes;
	kitchen.recipes = [];
	mealRemoveUndo?.();
	assert.equal(
		kitchen.meals.some((m) => m.id === 'meal-remove'),
		false
	);
	kitchen.recipes = savedRecipes;

	// 6. removeShoppingItem snapshots with structuredClone, clears active edit state, and restores on Undo
	const lemonItem: ShoppingItem = {
		id: 'shop-lemons',
		name: 'Lemons',
		quantity: 3,
		unit: 'whole',
		checked: false
	};
	kitchen.shopping = [lemonItem];
	let editingShoppingId = 'shop-lemons';
	let shoppingUndo: (() => void) | undefined;
	runRemoveShoppingItemWorkflow({
		item: lemonItem,
		getKitchen: () => kitchen,
		setShopping: (shopping) => {
			kitchen = { ...kitchen, shopping };
		},
		getEditingShoppingId: () => editingShoppingId,
		clearEditingShoppingState: () => {
			editingShoppingId = '';
		},
		notify: (msg, undo) => {
			lastNotice = msg;
			shoppingUndo = undo;
		}
	});
	lemonItem.quantity = 99;
	assert.equal(editingShoppingId, '');
	assert.equal(lastNotice, 'Lemons removed.');
	assert.equal(kitchen.shopping.length, 0);
	shoppingUndo?.();
	assert.equal(kitchen.shopping.length, 1);
	assert.equal(kitchen.shopping[0]!.quantity, 3);
	assert.equal(
		applyOnboardingPreferences(kitchen.preferences, {
			maxTime: 30,
			complexity: 'Moderate',
			cuisines: ['Italian'],
			diet: 'Vegetarian',
			allergies: ' peanuts '
		}).allergies,
		'peanuts'
	);
	void lastUndo;
});

test('meal handlers enforce slot guards, focus invalid fields, and reset post-schedule UI state cleanly', async () => {
	assert.equal(isMealSlot('Breakfast'), true);
	assert.equal(isMealSlot('Lunch'), true);
	assert.equal(isMealSlot('Dinner'), true);
	assert.equal(isMealSlot('Brunch'), false);
	assert.equal(hasValidMealForm('2026-11-30', 2), true);
	assert.equal(hasValidMealForm('', 2), false);
	assert.equal(hasValidMealForm('2026-11-30', 0), false);
	assert.equal(hasValidMealForm('2026-11-30', null), false);

	type MealWorkflowReactiveApi = {
		kitchen: AppState;
		page: string;
		modal: string;
		selected: Recipe | null;
		selectedMealServings: number | undefined;
		selectedDetailTab: 'recipe' | 'nutrition';
		weekOffset: number;
		readonly week: Date[];
		mealDate: string;
		mealSlot: string;
		plannedServings: number | null;
		pickingForSlot: boolean;
		readonly editingMealId: string;
		readonly formSubmitted: boolean;
		dialogFormEl: HTMLFormElement | undefined;
		calendarGrid: (HTMLDivElement & { isConnected: boolean }) | undefined;
		editingShoppingId: string;
		readonly toast: string;
		readonly toastUndo: (() => void) | null;
		dateKey: (date: Date) => string;
		openRecipePicker: (slotTarget?: { date: string; slot: string }) => void;
		choosePickedRecipe: (recipe: Recipe) => void;
		planRecipe: (recipe: Recipe, servings?: number) => void;
		addMeal: () => Promise<boolean>;
		editPlannedMeal: (meal: Meal) => void;
		saveMealChanges: () => Promise<boolean>;
		setPlannedDraft: (date: string, slot: string, servings: number | null) => void;
		flushTicks: () => Promise<void>;
	};

	let mobileViewport = false;
	const harness = mountReactiveScript<MealWorkflowReactiveApi>(
		`
		import { tick, untrack } from 'svelte';
		import { createNewUserState } from '#lib/data.ts';
		import { focusFirstInvalid } from '#lib/form-validation.ts';
		import {
			runAddPlannedMealWorkflow,
			runChoosePickedRecipeWorkflow,
			runSaveMealChangesWorkflow
		} from '#lib/client-workflows.ts';
		import {
			dateKey,
			scrollCalendarGridToDate,
			weekDatesForOffset,
			type ScrollableCalendarGrid
		} from '#lib/planner.ts';
		import type { AppState, Meal, Recipe } from '#lib/types.ts';

		let kitchen = $state<AppState>(createNewUserState());
		let page = $state('planner');
		let previousPage = 'planner';
		let modal = $state('');
		let selected = $state<Recipe | null>(null);
		let selectedMealServings = $state<number | undefined>(undefined);
		let selectedDetailTab = $state<'recipe' | 'nutrition'>('recipe');
		let weekOffset = $state(0);
		let week = $derived(weekDatesForOffset(weekOffset));
		let pickingForSlot = $state(false);
		let mealDate = $state('');
		let mealSlot = $state('Dinner');
		let plannedServings = $state<number | null>(2);
		let editingMealId = $state('');
		let formSubmitted = $state(false);
		let dialogFormEl = $state<HTMLFormElement | undefined>(undefined);
		let calendarGrid = $state<(ScrollableCalendarGrid & { isConnected: boolean }) | undefined>(undefined);
		let pendingPlannerScrollDate = '';
		let calendarScrollToken = 0;
		let editingShoppingId = $state('');
		let toast = $state('');
		let toastUndo = $state<(() => void) | null>(null);

		function notify(message: string, undo?: () => void) {
			toast = message;
			toastUndo = undo ?? null;
		}
		function pruneEditingShoppingState() {
			if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId)) {
				editingShoppingId = '';
			}
		}
		function resetMealDialogState() {
			pickingForSlot = false;
			mealDate = '';
			mealSlot = 'Dinner';
			plannedServings = 2;
			editingMealId = '';
		}
		async function focusInvalidDialogField() {
			await tick();
			focusFirstInvalid(dialogFormEl);
		}
		async function scrollCalendarToDate(targetDate: string, instant = false) {
			const token = ++calendarScrollToken;
			await tick();
			if (
				token !== calendarScrollToken ||
				page !== 'planner' ||
				!calendarGrid?.isConnected ||
				!window.matchMedia('(max-width: 900px), (max-height: 500px) and (orientation: landscape)').matches ||
				calendarGrid.scrollWidth <= calendarGrid.clientWidth
			) {
				return;
			}
			scrollCalendarGridToDate(calendarGrid, targetDate, {
				todayDateKey: dateKey(new Date()),
				styles: window.getComputedStyle(calendarGrid as unknown as Element),
				instant
			});
		}

		$effect(() => {
			const currentPage = page;
			const enteringPlanner = currentPage === 'planner' && previousPage !== 'planner';
			previousPage = currentPage;
			if (!enteringPlanner) return;
			if (pendingPlannerScrollDate) {
				pendingPlannerScrollDate = '';
				return;
			}
			if (untrack(() => weekOffset === 0)) {
				void scrollCalendarToDate(dateKey(new Date()), true);
			}
		});

		function planRecipe(r: Recipe, servings = r.servings) {
			resetMealDialogState();
			plannedServings = servings;
			selected = r;
			mealDate = dateKey(new Date());
			mealSlot = 'Dinner';
			formSubmitted = false;
			modal = 'plan';
		}
		function openRecipePicker(slotTarget?: { date: string; slot: string }) {
			resetMealDialogState();
			selected = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
			if (slotTarget) {
				pickingForSlot = true;
				mealDate = slotTarget.date;
				mealSlot = slotTarget.slot;
			} else {
				mealDate = dateKey(new Date());
				mealSlot = 'Dinner';
			}
			modal = 'pickRecipe';
		}
		function choosePickedRecipe(recipe: Recipe) {
			runChoosePickedRecipeWorkflow({
				recipe,
				pickingForSlot,
				mealDate,
				mealSlot,
				currentWeekOffset: weekOffset,
				currentPage: page,
				getKitchen: () => kitchen,
				setKitchen: (next) => { kitchen = next; },
				pruneEditingShoppingState,
				setWeekOffset: (offset) => { weekOffset = offset; },
				setPendingPlannerScrollDate: (date) => { pendingPlannerScrollDate = date; },
				clearSelection: () => {
					selectedMealServings = undefined;
					selectedDetailTab = 'recipe';
					selected = null;
				},
				resetMealDialogState,
				closeModal: () => { modal = ''; },
				setPage: (nextPage) => { page = nextPage; },
				scrollCalendarToDate,
				notify,
				openPlanDialog: planRecipe
			});
		}
		function editPlannedMeal(meal: Meal) {
			if (meal.completedAt) return;
			resetMealDialogState();
			editingMealId = meal.id;
			mealDate = meal.date;
			mealSlot = meal.slot;
			plannedServings = meal.servings;
			formSubmitted = false;
			modal = 'editMeal';
		}
		async function addMeal() {
			return runAddPlannedMealWorkflow({
				selectedRecipe: selected,
				mealDate,
				mealSlot,
				plannedServings,
				currentWeekOffset: weekOffset,
				currentPage: page,
				setFormSubmitted: (submitted) => { formSubmitted = submitted; },
				focusInvalidField: focusInvalidDialogField,
				getKitchen: () => kitchen,
				setKitchen: (next) => { kitchen = next; },
				pruneEditingShoppingState,
				setWeekOffset: (offset) => { weekOffset = offset; },
				setPendingPlannerScrollDate: (date) => { pendingPlannerScrollDate = date; },
				clearSelection: () => {
					selectedMealServings = undefined;
					selectedDetailTab = 'recipe';
					selected = null;
				},
				resetMealDialogState,
				closeModal: () => { modal = ''; },
				setPage: (nextPage) => { page = nextPage; },
				scrollCalendarToDate,
				notify
			});
		}
		async function saveMealChanges() {
			return runSaveMealChangesWorkflow({
				editingMealId,
				mealDate,
				mealSlot,
				plannedServings,
				currentWeekOffset: weekOffset,
				setFormSubmitted: (submitted) => { formSubmitted = submitted; },
				focusInvalidField: focusInvalidDialogField,
				getKitchen: () => kitchen,
				setKitchen: (next) => { kitchen = next; },
				pruneEditingShoppingState,
				setWeekOffset: (offset) => { weekOffset = offset; },
				resetMealDialogState,
				closeModal: () => { modal = ''; },
				scrollCalendarToDate,
				notify
			});
		}

		(globalThis as any).__exposeHarness({
			get kitchen() { return kitchen; },
			set kitchen(v: AppState) { kitchen = v; },
			get page() { return page; },
			set page(v: string) { page = v; },
			get modal() { return modal; },
			set modal(v: string) { modal = v; },
			get selected() { return selected; },
			set selected(v: Recipe | null) { selected = v; },
			get selectedMealServings() { return selectedMealServings; },
			set selectedMealServings(v: number | undefined) { selectedMealServings = v; },
			get selectedDetailTab() { return selectedDetailTab; },
			set selectedDetailTab(v: 'recipe' | 'nutrition') { selectedDetailTab = v; },
			get weekOffset() { return weekOffset; },
			set weekOffset(v: number) { weekOffset = v; },
			get week() { return week; },
			get mealDate() { return mealDate; },
			set mealDate(v: string) { mealDate = v; },
			get mealSlot() { return mealSlot; },
			set mealSlot(v: string) { mealSlot = v; },
			get plannedServings() { return plannedServings; },
			set plannedServings(v: number | null) { plannedServings = v; },
			get pickingForSlot() { return pickingForSlot; },
			set pickingForSlot(v: boolean) { pickingForSlot = v; },
			get editingMealId() { return editingMealId; },
			get formSubmitted() { return formSubmitted; },
			set dialogFormEl(v: HTMLFormElement | undefined) { dialogFormEl = v; },
			set calendarGrid(v: (ScrollableCalendarGrid & { isConnected: boolean }) | undefined) { calendarGrid = v; },
			get editingShoppingId() { return editingShoppingId; },
			set editingShoppingId(v: string) { editingShoppingId = v; },
			get toast() { return toast; },
			get toastUndo() { return toastUndo; },
			dateKey,
			openRecipePicker,
			choosePickedRecipe,
			planRecipe,
			addMeal,
			editPlannedMeal,
			saveMealChanges,
			setPlannedDraft: (d: string, s: string, sv: number | null) => {
				mealDate = d;
				mealSlot = s;
				plannedServings = sv;
			},
			flushTicks: async () => {
				await tick();
				await tick();
			}
		});
		`,
		{ matchMedia: false }
	);
	(harness.sandbox.context.window as Record<string, unknown>).matchMedia = (query: string) => ({
		matches: mobileViewport && query.includes('(max-width: 900px)')
	});
	(harness.sandbox.context.window as Record<string, unknown>).getComputedStyle = () => ({
		scrollPaddingInlineStart: '16px',
		scrollPaddingLeft: '16px'
	});

	try {
		const { api } = harness;
		const recipe = makeRecipe('r-schedule', 'Roasted Squash');
		recipe.servings = 2;
		recipe.ingredients = [{ name: 'butternut squash', quantity: 2, unit: 'each' }];
		const otherRecipe = makeRecipe('r-other', 'Herb Focaccia');
		const monday = api.dateKey(api.week[0]!);
		const friday = api.dateKey(api.week[4]!);
		const nextWeekMondayDate = new Date(api.week[0]!);
		nextWeekMondayDate.setDate(nextWeekMondayDate.getDate() + 7);
		const nextMonday = api.dateKey(nextWeekMondayDate);
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [],
			recipes: [recipe, otherRecipe],
			meals: [],
			shopping: []
		};

		let focusedCount = 0;
		api.dialogFormEl = {
			querySelector: () => ({
				closest: () => null,
				scrollIntoView: () => {},
				focus: () => {
					focusedCount += 1;
				}
			})
		} as unknown as HTMLFormElement;

		// 1. Invalid slot in choosePickedRecipe skips direct scheduling and opens the plan modal on Dinner.
		api.page = 'discover';
		api.openRecipePicker({ date: friday, slot: 'Brunch' });
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'plan');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.pickingForSlot, false);
		assert.equal(api.selected?.id, recipe.id);

		// 2. Invalid slot in addMeal is ignored without mutating meals or closing the modal.
		api.mealSlot = 'Snack';
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'plan');

		// 3. Invalid date/servings in addMeal marks formSubmitted and focuses the first invalid control.
		api.mealSlot = 'Dinner';
		api.mealDate = '';
		api.plannedServings = 0;
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.formSubmitted, true);
		assert.equal(api.modal, 'plan');
		assert.equal(focusedCount, 1);

		// 4. Valid addMeal updates meals synchronously, clears selection/dialog state, navigates to planner,
		// and sets pendingPlannerScrollDate before page='planner' so target-day scroll is not cancelled.
		const scrolledLefts: number[] = [];
		mobileViewport = true;
		const targetScrollDate = friday === api.dateKey(new Date()) ? monday : friday;
		const todayDate = api.dateKey(new Date());
		api.calendarGrid = {
			isConnected: true,
			clientLeft: 0,
			scrollLeft: 0,
			scrollWidth: 2460,
			clientWidth: 390,
			getBoundingClientRect: () => ({ left: 0 }),
			querySelectorAll: () => [
				{ dataset: { date: todayDate }, getBoundingClientRect: () => ({ left: 16 }) },
				{ dataset: { date: targetScrollDate }, getBoundingClientRect: () => ({ left: 1060 }) }
			],
			querySelector: () => ({
				dataset: { date: todayDate },
				getBoundingClientRect: () => ({ left: 16 })
			}),
			scrollTo: ({ left }: { left: number }) => {
				scrolledLefts.push(left);
			}
		} as unknown as HTMLDivElement & { isConnected: boolean };

		api.page = 'discover';
		api.editingShoppingId = 'stale-shopping-item';
		api.selectedMealServings = 6;
		api.selectedDetailTab = 'nutrition';
		api.mealDate = targetScrollDate;
		api.mealSlot = 'Breakfast';
		api.plannedServings = 3;

		const addPromise = api.addMeal();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]!.date, targetScrollDate);
		assert.equal(api.kitchen.meals[0]!.slot, 'Breakfast');
		assert.equal(api.kitchen.meals[0]!.servings, 3);
		assert.deepEqual(
			Array.from(api.kitchen.shopping, ({ name, quantity, sourceKey }) => ({
				name,
				quantity,
				sourceKey
			})),
			[{ name: 'butternut squash', quantity: 3, sourceKey: `week:${monday}` }]
		);
		assert.equal(api.formSubmitted, false);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.selectedDetailTab, 'recipe');
		assert.equal(api.mealDate, '');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.plannedServings, 2);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, 'Meal scheduled.');
		await addPromise;
		await api.flushTicks();
		assert.deepEqual(scrolledLefts, [1044]);

		// 5. saveMealChanges enforces slot guard + invalid-field focus, promotes sample meals and refreshes
		// both vacated and target weeks (#97), resets dialog state on valid save, and preserves selected/page.
		api.kitchen.meals[0]!.sample = true;
		const scheduledMeal = api.kitchen.meals[0]!;
		api.editingShoppingId = api.kitchen.shopping[0]!.id;
		api.page = 'recipes';
		api.selected = otherRecipe;
		api.selectedMealServings = 5;
		api.selectedDetailTab = 'nutrition';
		api.editPlannedMeal(scheduledMeal);
		api.setPlannedDraft(nextMonday, 'Midnight', 4);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0]!.slot, 'Breakfast');
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft('', 'Lunch', null);
		await api.saveMealChanges();
		assert.equal(api.formSubmitted, true);
		assert.equal(focusedCount, 2);
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft(nextMonday, 'Lunch', 5);
		void api.saveMealChanges();
		assert.equal(api.kitchen.meals[0]!.date, nextMonday);
		assert.equal(api.kitchen.meals[0]!.slot, 'Lunch');
		assert.equal(api.kitchen.meals[0]!.servings, 5);
		assert.equal(api.kitchen.meals[0]!.sample, undefined);
		assert.deepEqual(
			Array.from(api.kitchen.shopping, ({ name, quantity, sourceKey }) => ({
				name,
				quantity,
				sourceKey
			})),
			[{ name: 'butternut squash', quantity: 5, sourceKey: `week:${nextMonday}` }]
		);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.editingMealId, '');
		assert.equal(api.mealDate, '');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.plannedServings, 2);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'recipes');
		assert.equal(api.selected?.id, otherRecipe.id);
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');

		// 6. choosePickedRecipe resets dialog/selection state, navigates to planner, populates target week
		// shopping (#97), and supports Undo (reconciling weekly shopping even if the meal was moved).
		api.openRecipePicker({ date: friday, slot: 'Dinner' });
		api.page = 'recipes';
		api.selected = otherRecipe;
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(
			api.kitchen.shopping.find((item) => item.sourceKey === `week:${monday}`)?.quantity,
			2
		);
		assert.equal(api.pickingForSlot, false);
		assert.equal(api.mealDate, '');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.plannedServings, 2);
		assert.equal(api.selected, null);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, `${recipe.title} scheduled.`);
		assert.equal(typeof api.toastUndo, 'function');
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === `week:${monday}`),
			false
		);
	} finally {
		harness.dispose();
	}
});

function dateKeyForTest(date: Date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function weekStartForTest(value: string) {
	const date = new Date(`${value}T12:00:00`);
	if (Number.isNaN(date.getTime())) return value;
	date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
	return dateKeyForTest(date);
}

test('weekOffsetFromStarts computes Monday-relative week offsets across weekdays and DST boundaries', () => {
	const todayMonday = weekStartForTest('2026-11-19');
	assert.equal(todayMonday, '2026-11-16');

	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-16'), todayMonday), 0);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-22'), todayMonday), 0);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-24'), todayMonday), 1);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-15'), todayMonday), -1);

	assert.equal(
		weekOffsetFromStarts(weekStartForTest('2026-11-04'), weekStartForTest('2026-10-28')),
		1
	);
	assert.equal(
		weekOffsetFromStarts(weekStartForTest('2026-03-11'), weekStartForTest('2026-03-04')),
		1
	);

	assert.equal(weekOffsetFromStarts('not-a-date', todayMonday), 0);
});

test('calendarDayScrollLeft preserves phone 16px inline snap gutter and clamps tablet cards', () => {
	const phoneMetrics = {
		gridLeft: 0,
		clientLeft: 0,
		scrollPaddingStart: 16,
		scrollWidth: 2460,
		clientWidth: 390
	};

	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 16 }), 0);
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 1060 }), 1044);
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 2070, dayLeft: -1010 }), 1044);
	assert.equal(
		calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 16 + 6 * 348 }),
		2070
	);

	const tabletMetrics = {
		gridLeft: 218,
		clientLeft: 1,
		scrollPaddingStart: 0,
		scrollWidth: 1148,
		clientWidth: 520
	};
	assert.equal(calendarDayScrollLeft({ ...tabletMetrics, scrollLeft: 0, dayLeft: 547 }), 328);
	assert.equal(
		calendarDayScrollLeft({ ...tabletMetrics, scrollLeft: 0, dayLeft: 219 + 6 * 164 }),
		628
	);
});

test('runExportKitchenWorkflow commits inline edits, merges account state, guards concurrency, and distinguishes 401/timeout/offline modes', async () => {
	const sandbox = createHarnessSandbox();
	const storage = makeMemoryStorage();
	let exporting = false;
	let user: User | null = null;
	let kitchen: AppState = dataMod.createInitialState();
	let pantryDraft: PantryDraft | null = null;
	let ready = true;
	let managedAuth = false;
	let kitchenLoaded = false;
	let online = true;
	let pendingSync = false;
	let toast = '';
	let fetchCalls = 0;
	let fetcher: typeof fetch = (async () => {
		fetchCalls += 1;
		throw new Error('Guest export must not call fetch');
	}) as typeof fetch;

	let kitchenSync: ReturnType<typeof createKitchenSync> | undefined;

	const sandboxExportMod = sandbox.requireModule('#lib/kitchen-export.ts') as {
		downloadExportFile: typeof downloadExportFile;
	};
	const runExport = () =>
		runExportKitchenWorkflow({
			isExporting: () => exporting,
			setExporting: (next) => {
				exporting = next;
			},
			commitInlineEdits: () => {
				if (pantryDraft) {
					kitchen.pantry = applyPantryDraft(kitchen.pantry, pantryDraft);
					pantryDraft = null;
				}
			},
			getUser: () => user,
			getState: () => kitchen,
			isReady: () => ready,
			isManagedAuth: () => managedAuth,
			isKitchenLoaded: () => kitchenLoaded,
			stageKitchen: (sanitized) => kitchenSync?.stage(sanitized),
			isOnline: () => online,
			getPendingSnapshot: () => kitchenSync?.snapshot() ?? null,
			getQuarantined: () => kitchenSync?.quarantined(),
			hasPendingSync: () => pendingSync,
			getStorage: () => storage,
			fetcher: (...args) => fetcher(...args),
			download: (content, filename, type) =>
				sandboxExportMod.downloadExportFile(content, filename, type),
			notify: (msg) => {
				toast = msg;
			}
		});

	// Concurrency guard returns null immediately when already exporting
	exporting = true;
	assert.equal(await runExport(), null);
	exporting = false;

	// 1. Guest export: zero network calls, source='guest', guest toast
	kitchen.pantry = [{ id: 'mint', name: 'Mint', quantity: 1, unit: 'bunch', category: 'Produce' }];
	await runExport();
	assert.equal(fetchCalls, 0);
	assert.equal(sandbox.downloads.length, 1);
	assert.equal(sandbox.downloads[0]!.filename, 'flavorithm-kitchen.json');
	const guestEnvelope = JSON.parse(sandbox.downloads[0]!.content);
	assert.equal(guestEnvelope.source, 'guest');
	assert.equal(guestEnvelope.hasPendingChanges, false);
	assert.equal(guestEnvelope.state.pantry[0]?.id, 'mint');
	assert.match(toast, /guest kitchen data exported/i);

	// 2. Signed-in online export with uncommitted inline pantry draft: commits draft, stages, merges with /api/export
	const signedInUser: User = {
		id: 'page-cook',
		name: 'Page Cook',
		email: 'page@example.test',
		householdId: 'page-home'
	};
	const baseline = dataMod.createNewUserState();
	baseline.pantry = [
		{ id: 'beans', name: 'Black beans', quantity: 2, unit: 'can', category: 'Canned goods' }
	];
	user = signedInUser;
	kitchen = structuredClone(baseline);
	kitchenLoaded = true;
	kitchenSync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => sanitizeKitchenState(kitchen),
		setState: (state) => {
			kitchen = sanitizeKitchenState(state);
		},
		onStatus: (status) => {
			pendingSync = status.pending;
		},
		transport: () => {
			throw new Error('Unused transport in export test');
		}
	});
	kitchenSync.initialize(signedInUser, baseline, 'etag-page-1');

	pantryDraft = {
		id: 'beans',
		quantity: 9,
		unit: 'can',
		category: 'Canned goods',
		expires: ''
	};

	const serverState = structuredClone(baseline);
	serverState.shopping = [
		{ id: 'cilantro', name: 'Cilantro', quantity: 1, unit: 'bunch', checked: false }
	];
	let exportCalls = 0;
	fetcher = (async (input, init) => {
		if (input !== '/api/export') return Response.json({ ok: true });
		exportCalls += 1;
		assert.equal(init?.redirect, 'manual');
		return Response.json({
			exportedAt: '2026-11-24T18:00:00.000Z',
			user: { ...signedInUser, emailVerified: true },
			state: serverState
		});
	}) as typeof fetch;

	await runExport();
	assert.equal(pantryDraft, null);
	assert.equal(exportCalls, 1);
	assert.equal(sandbox.downloads.length, 2);
	const accountEnvelope = JSON.parse(sandbox.downloads[1]!.content);
	assert.equal(accountEnvelope.source, 'account');
	assert.equal(accountEnvelope.hasPendingChanges, true);
	assert.equal(accountEnvelope.state.pantry[0]?.quantity, 9);
	assert.equal(accountEnvelope.state.shopping[0]?.id, 'cilantro');
	assert.match(toast, /merged account and kitchen data exported/i);

	// 3. Expired session (401) while online: no retry, distinct session-expired toast
	let auth401Calls = 0;
	fetcher = (async () => {
		auth401Calls += 1;
		return Response.json({ error: 'Authentication required' }, { status: 401 });
	}) as typeof fetch;

	await runExport();
	assert.equal(auth401Calls, 1);
	assert.equal(sandbox.downloads.length, 3);
	const expiredEnvelope = JSON.parse(sandbox.downloads[2]!.content);
	assert.equal(expiredEnvelope.source, 'offline');
	assert.match(toast, /session expired/i);
	assert.doesNotMatch(toast, /offline device kitchen data/i);

	// 4. Slow/timed-out /api/export retries once and shows distinct timeout toast on fallback
	let timeoutAttempts = 0;
	fetcher = (async (input) => {
		if (input !== '/api/export') return Response.json({ ok: true });
		timeoutAttempts += 1;
		throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
	}) as typeof fetch;

	await runExport();
	assert.equal(timeoutAttempts, 2);
	assert.equal(sandbox.downloads.length, 4);
	assert.equal(JSON.parse(sandbox.downloads[3]!.content).source, 'offline');
	assert.match(toast, /took too long/i);

	// 5. Offline mode skips network calls and shows offline backup toast
	online = false;
	let offlineCalls = 0;
	fetcher = (async () => {
		offlineCalls += 1;
		throw new Error('Offline mode must not call fetch');
	}) as typeof fetch;

	await runExport();
	assert.equal(offlineCalls, 0);
	assert.equal(sandbox.downloads.length, 5);
	assert.equal(JSON.parse(sandbox.downloads[4]!.content).source, 'offline');
	assert.match(toast, /offline device kitchen data/i);
	assert.equal(exporting, false);
});

test('ShoppingView.svelte and runExportShoppingListWorkflow format shopping rows and exports while allowing 0.005 tsp and 6-decimal inline edits', async () => {
	const shoppingItems: ShoppingItem[] = [
		{
			id: 'milk-cup',
			name: 'milk',
			quantity: 0.577325,
			unit: 'cup',
			checked: false,
			sourceKey: 'week:2026-11-23'
		},
		{
			id: 'saffron-tsp',
			name: 'saffron',
			quantity: 0.005,
			unit: 'tsp',
			checked: true
		}
	];

	const renderedDisplay = renderComponent('#lib/components/ShoppingView.svelte', {
		shopping: structuredClone(shoppingItems)
	});
	assert.equal(renderedDisplay.html.includes('0.577325'), false);
	assert.match(renderedDisplay.html, /0\.58\s+cup/);
	assert.match(renderedDisplay.html, /0\.005\s+tsp/);

	const renderedEdit = renderComponent('#lib/components/ShoppingView.svelte', {
		shopping: structuredClone(shoppingItems),
		editingShoppingId: shoppingItems[0]!.id,
		editingShoppingDraft: {
			id: shoppingItems[0]!.id,
			name: shoppingItems[0]!.name,
			quantity: shoppingItems[0]!.quantity,
			unit: shoppingItems[0]!.unit
		}
	});
	assert.match(
		renderedEdit.html,
		/<input[^>]*aria-label="Quantity of milk"[^>]*type="number"[^>]*min="0\.000001"[^>]*max="1000000"[^>]*step="any"/
	);

	const sandbox = createHarnessSandbox({ mode: 'client' });
	const sandboxExportMod = sandbox.requireModule('#lib/kitchen-export.ts') as {
		downloadExportFile: typeof downloadExportFile;
	};
	const shopping = structuredClone(shoppingItems);
	await runExportShoppingListWorkflow({
		shopping,
		navigator: {},
		download: (content, filename, type) =>
			sandboxExportMod.downloadExportFile(content, filename, type),
		notify: () => {}
	});
	assert.equal(sandbox.downloads.length, 1);
	assert.equal(sandbox.downloads[0]!.filename, 'flavorithm-shopping.txt');
	assert.equal(sandbox.downloads[0]!.content, '☐ 0.58 cup milk\n✓ 0.005 tsp saffron');
	// Plain-text export formats quantities without mutating 6-decimal internal precision
	assert.equal(shopping[0]!.quantity, 0.577325);

	// Inline edit preserves sub-0.01 quantities (0.005 tsp) and rounds to 6 decimal places
	const saffron = shopping[1]!;
	let draft: ShoppingItemDraft = {
		name: saffron.name,
		quantity: 0.005,
		unit: saffron.unit
	};
	normalizeShoppingItem(saffron, draft);
	assert.equal(saffron.quantity, 0.005);

	const snapshot = snapshotShoppingItem(saffron);
	draft = { name: saffron.name, quantity: 2, unit: saffron.unit };
	normalizeShoppingItem(saffron, draft);
	revertShoppingItem(saffron, snapshot);
	assert.equal(saffron.quantity, 0.005);

	const milk = shopping[0]!;
	normalizeShoppingItem(milk, { name: milk.name, quantity: 0.5773246, unit: milk.unit });
	assert.equal(milk.quantity, 0.577325);
});

test('closeRecipeDetail and closeRecipeEditor isolate state from modal closeDialog branches', () => {
	const pageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	assert.match(pageSource, /<RecipeDetail[\s\S]*?\bclose=\{closeRecipeDetail\}/);
	assert.match(pageSource, /<RecipeEditor[\s\S]*?\bcancel=\{closeRecipeEditor\}/);
	assert.match(pageSource, /<RecipeEditor[\s\S]*?\bbind:this=\{recipeEditor\}/);

	type IsolationApi = {
		modal: string;
		resumeDialog: string;
		selected: Recipe | null;
		selectedMealServings: number | undefined;
		editingRecipe: Recipe | null;
		editingRecipeMode: 'create' | 'edit';
		recipeToDelete: Recipe | null;
		closeRecipeDetail: () => void;
		closeRecipeEditor: () => void;
		closeDialog: () => void;
	};

	const { api, dispose } = mountReactiveScript<IsolationApi>(`
		import { resolveClosedDialog } from '#lib/voice-capture.ts';
		import type { Recipe } from '#lib/types.ts';

		let modal = $state('');
		let resumeDialog = $state('');
		let selected = $state<Recipe | null>(null);
		let selectedMealServings = $state<number | undefined>(undefined);
		let selectedDetailTab = $state<'recipe' | 'nutrition'>('recipe');
		let editingRecipe = $state<Recipe | null>(null);
		let editingRecipeMode = $state<'create' | 'edit'>('edit');
		let recipeToDelete = $state<Recipe | null>(null);

		function closeRecipeDetail() {
			selected = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}

		function closeRecipeEditor() {
			editingRecipe = null;
			editingRecipeMode = 'edit';
		}

		function closeDialog() {
			if (modal === 'plan') {
				selected = null;
				selectedMealServings = undefined;
				selectedDetailTab = 'recipe';
			}
			if (modal === 'deleteRecipe') recipeToDelete = null;
			if (modal) {
				const next = resolveClosedDialog(modal, resumeDialog);
				resumeDialog = next.resumeDialog;
				modal = next.modal;
			}
		}

		(globalThis as any).__exposeHarness({
			get modal() { return modal; },
			set modal(v: string) { modal = v; },
			get resumeDialog() { return resumeDialog; },
			set resumeDialog(v: string) { resumeDialog = v; },
			get selected() { return selected; },
			set selected(v: Recipe | null) { selected = v; },
			get selectedMealServings() { return selectedMealServings; },
			set selectedMealServings(v: number | undefined) { selectedMealServings = v; },
			get editingRecipe() { return editingRecipe; },
			set editingRecipe(v: Recipe | null) { editingRecipe = v; },
			get editingRecipeMode() { return editingRecipeMode; },
			set editingRecipeMode(v: 'create' | 'edit') { editingRecipeMode = v; },
			get recipeToDelete() { return recipeToDelete; },
			set recipeToDelete(v: Recipe | null) { recipeToDelete = v; },
			closeRecipeDetail,
			closeRecipeEditor,
			closeDialog
		});
	`);

	try {
		const detailRecipe = makeRecipe('detail-1', 'Lemon Orzo');
		const draftRecipe = makeRecipe('draft-1', 'Draft Focaccia');
		const deleteTarget = { ...makeRecipe('delete-1', 'Saved Tart'), saved: true };

		// Closing RecipeDetail clears only selected/selectedMealServings even if a modal or editor is open
		api.selected = detailRecipe;
		api.selectedMealServings = 6;
		api.modal = 'plan';
		api.resumeDialog = 'settings';
		api.editingRecipe = draftRecipe;
		api.editingRecipeMode = 'create';

		api.closeRecipeDetail();
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.modal, 'plan');
		assert.equal(api.resumeDialog, 'settings');
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.editingRecipeMode, 'create');

		// Closing RecipeEditor clears only editingRecipe/editingRecipeMode without touching modal or selected
		api.selected = detailRecipe;
		api.selectedMealServings = 4;
		api.closeRecipeEditor();
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.modal, 'plan');
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.selectedMealServings, 4);

		// closeDialog on modal === 'plan' clears both modal and selected (matching main)
		api.resumeDialog = '';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);

		// closeDialog on non-plan modals (e.g. deleteRecipe) clears modal/recipeToDelete without clearing selected
		api.selected = detailRecipe;
		api.selectedMealServings = 5;
		api.recipeToDelete = deleteTarget;
		api.modal = 'deleteRecipe';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.recipeToDelete, null);
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.selectedMealServings, 5);
	} finally {
		dispose();
	}
});

test('handleWindowKeydown dismisses one Escape layer at a time in strict precedence order', async () => {
	type EscapeHarnessApi = {
		kitchen: AppState;
		page: string;
		modal: string;
		resumeDialog: string;
		selected: Recipe | null;
		selectedMealServings: number | undefined;
		editingRecipe: Recipe | null;
		editingRecipeMode: 'create' | 'edit';
		butlerOpen: boolean;
		mobileNav: boolean;
		pantryDraft: PantryDraft | null;
		readonly editingShoppingId: string;
		readonly voiceTarget: 'pantry' | 'import' | 'shopping' | '';
		readonly voiceBusy: boolean;
		setRecipeEditor: (value: { requestCancel: () => void | Promise<void> } | undefined) => void;
		setButlerChat: (value: { close: () => void | Promise<void> } | undefined) => void;
		setPantryVoiceButton: (el: HTMLButtonElement | undefined) => void;
		setVoiceStateForTest: (next: {
			target?: 'pantry' | 'import' | 'shopping' | '';
			starting?: boolean;
			retained?: boolean;
		}) => void;
		startEditingShoppingItem: (item: ShoppingItem) => Promise<void>;
		scheduleVoiceIdleFocus: (
			endedTarget: 'pantry' | 'import' | 'shopping' | '',
			restoreEl: HTMLElement | null
		) => void;
		handleWindowKeydown: (event: KeyboardEvent) => void;
	};

	const { api, dispose } = mountReactiveScript<EscapeHarnessApi>(`
		import { tick } from 'svelte';
		import { resolveClosedDialog } from '#lib/voice-capture.ts';
		import {
			resolveVoiceIdleFocusElement,
			runEscapeKeydownWorkflow
		} from '#lib/client-workflows.ts';
		import { createInitialState } from '#lib/data.ts';
		import {
			revertShoppingItem,
			snapshotShoppingItem,
			type PantryDraft,
			type ShoppingItemSnapshot
		} from '#lib/kitchen-workflows.ts';
		import type { AppState, Recipe, ShoppingItem } from '#lib/types.ts';

		let kitchen = $state<AppState>(createInitialState());
		let page = $state('discover');
		let modal = $state('');
		let resumeDialog = $state('');
		let selected = $state<Recipe | null>(null);
		let selectedMealServings = $state<number | undefined>(undefined);
		let editingRecipe = $state<Recipe | null>(null);
		let editingRecipeMode = $state<'create' | 'edit'>('edit');
		let recipeEditor = $state<{ requestCancel: () => void | Promise<void> } | undefined>(undefined);
		let butlerOpen = $state(false);
		let butlerChat = $state<{ close: () => void | Promise<void> } | undefined>(undefined);
		let mobileNav = $state(false);
		let pantryDraft = $state<PantryDraft | null>(null);
		let editingShoppingId = $state('');
		let editingShoppingSnapshot = $state<ShoppingItemSnapshot | null>(null);
		let voiceTarget = $state<'pantry' | 'import' | 'shopping' | ''>('');
		let voiceStarting = $state(false);
		let voiceRetained = $state(false);
		let voiceBusy = $derived(voiceStarting);
		let pantryVoiceButton = $state<HTMLButtonElement | undefined>(undefined);
		let toast = $state('');

		function closeRecipeDetail() {
			selected = null;
			selectedMealServings = undefined;
		}

		function closeRecipeEditor() {
			editingRecipe = null;
			editingRecipeMode = 'edit';
		}

		function closeDialog() {
			if (modal === 'plan') closeRecipeDetail();
			if ((modal === 'pantry' || modal === 'import') && voiceTarget === modal) {
				clearVoiceSession();
			}
			if (modal) {
				const next = resolveClosedDialog(modal, resumeDialog);
				resumeDialog = next.resumeDialog;
				modal = next.modal;
			}
		}

		function clearVoiceSession() {
			voiceTarget = '';
			voiceStarting = false;
			voiceRetained = false;
		}

		async function startEditingShoppingItem(item: ShoppingItem) {
			editingShoppingId = item.id;
			editingShoppingSnapshot = snapshotShoppingItem(item);
			await tick();
		}

		function cancelEditingShoppingItem() {
			const id = editingShoppingId;
			if (!id) return;
			const active = kitchen.shopping.find((entry) => entry.id === id);
			if (active && editingShoppingSnapshot) revertShoppingItem(active, editingShoppingSnapshot);
			editingShoppingId = '';
			editingShoppingSnapshot = null;
		}

		function scheduleVoiceIdleFocus(
			endedTarget: 'pantry' | 'import' | 'shopping' | '',
			restoreEl: HTMLElement | null
		) {
			void tick().then(() => {
				resolveVoiceIdleFocusElement({
					endedTarget,
					restoreEl,
					modal,
					page,
					pantryVoiceButton,
					shoppingVoiceButton: null
				})?.focus();
			});
		}

		function handleWindowKeydown(e: KeyboardEvent) {
			runEscapeKeydownWorkflow({
				key: e.key,
				defaultPrevented: e.defaultPrevented,
				preventDefault: () => e.preventDefault?.(),
				target: e.target,
				hasToast: Boolean(toast),
				isFocusInToast: () => false,
				dismissToast: () => {
					toast = '';
				},
				modal,
				hasSelected: Boolean(selected),
				hasEditingRecipe: Boolean(editingRecipe),
				butlerOpen,
				mobileNav,
				voiceTarget,
				voiceBusy,
				hasPantryDraft: Boolean(pantryDraft),
				page,
				hasEditingShopping: Boolean(editingShoppingId),
				clearVoiceSession,
				cancelPantryEdit: () => {
					pantryDraft = null;
				},
				closeMobileNav: () => {
					mobileNav = false;
				},
				closeDialog,
				closeEditingRecipe: () => {
					if (recipeEditor) void recipeEditor.requestCancel();
					else closeRecipeEditor();
				},
				closeSelectedRecipe: closeRecipeDetail,
				closeButler: () => {
					if (butlerChat?.close) void butlerChat.close();
					else butlerOpen = false;
				},
				cancelEditingShoppingItem
			});
		}

		(globalThis as any).__exposeHarness({
			get kitchen() { return kitchen; },
			set kitchen(v: AppState) { kitchen = v; },
			get page() { return page; },
			set page(v: string) { page = v; },
			get modal() { return modal; },
			set modal(v: string) { modal = v; },
			get resumeDialog() { return resumeDialog; },
			set resumeDialog(v: string) { resumeDialog = v; },
			get selected() { return selected; },
			set selected(v: Recipe | null) { selected = v; },
			get selectedMealServings() { return selectedMealServings; },
			set selectedMealServings(v: number | undefined) { selectedMealServings = v; },
			get editingRecipe() { return editingRecipe; },
			set editingRecipe(v: Recipe | null) { editingRecipe = v; },
			get editingRecipeMode() { return editingRecipeMode; },
			set editingRecipeMode(v: 'create' | 'edit') { editingRecipeMode = v; },
			get butlerOpen() { return butlerOpen; },
			set butlerOpen(v: boolean) { butlerOpen = v; },
			get mobileNav() { return mobileNav; },
			set mobileNav(v: boolean) { mobileNav = v; },
			get pantryDraft() { return pantryDraft; },
			set pantryDraft(v: PantryDraft | null) { pantryDraft = v; },
			get editingShoppingId() { return editingShoppingId; },
			get voiceTarget() { return voiceTarget; },
			get voiceBusy() { return voiceBusy; },
			setRecipeEditor: (v) => { recipeEditor = v; },
			setButlerChat: (v) => { butlerChat = v; },
			setPantryVoiceButton: (el) => { pantryVoiceButton = el; },
			setVoiceStateForTest: (next) => {
				if (next.target !== undefined) voiceTarget = next.target;
				if (next.starting !== undefined) voiceStarting = next.starting;
				if (next.retained !== undefined) voiceRetained = next.retained;
			},
			startEditingShoppingItem,
			scheduleVoiceIdleFocus,
			handleWindowKeydown
		});
	`);

	try {
		const detailRecipe = makeRecipe('esc-detail', 'Herbed Polenta');
		const draftRecipe = makeRecipe('esc-draft', 'Draft Gnocchi');
		const lot = api.kitchen.pantry[0];
		assert.ok(lot);

		let butlerCloseCalls = 0;
		api.setButlerChat({
			close: () => {
				butlerCloseCalls += 1;
				api.butlerOpen = false;
			}
		});

		api.editingRecipe = draftRecipe;
		api.editingRecipeMode = 'create';
		api.modal = 'auth';
		api.resumeDialog = 'settings';
		api.selected = detailRecipe;
		api.selectedMealServings = 3;
		api.butlerOpen = true;
		api.mobileNav = true;
		api.pantryDraft = {
			id: lot.id,
			quantity: String(lot.quantity),
			unit: lot.unit,
			category: lot.category ?? 'Pantry',
			expires: lot.expires ?? ''
		};

		const makeKeyEvent = (key: string, prePrevented = false) => {
			let prevented = prePrevented;
			return {
				key,
				get defaultPrevented() {
					return prevented;
				},
				preventDefault() {
					prevented = true;
				}
			} as unknown as KeyboardEvent;
		};

		// Already-handled Escape (e.g. open SearchPicker or inner dialog stop/preventDefault) is ignored
		api.handleWindowKeydown(makeKeyEvent('Escape', true));
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.modal, 'auth');

		// Non-Escape key is ignored
		api.handleWindowKeydown(makeKeyEvent('Enter'));
		assert.equal(api.editingRecipe?.id, draftRecipe.id);

		// 1. Steps topmost modal from auth back to resumeDialog ('settings') without touching underlying editingRecipe
		const esc1 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc1);
		assert.equal(esc1.defaultPrevented, true);
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, '');
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.butlerOpen, true);
		assert.equal(api.mobileNav, true);
		assert.ok(api.pantryDraft);

		// 2. Dismisses modal ('settings' -> '') while keeping editingRecipe intact
		const esc2 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc2);
		assert.equal(esc2.defaultPrevented, true);
		assert.equal(api.modal, '');
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.selected?.id, detailRecipe.id);

		// 3. Dismisses editingRecipe next
		const esc3 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc3);
		assert.equal(esc3.defaultPrevented, true);
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.butlerOpen, true);

		// 4. Dismisses selected RecipeDetail
		const esc4 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc4);
		assert.equal(esc4.defaultPrevented, true);
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.butlerOpen, true);
		assert.equal(api.mobileNav, true);

		// 5. Closes ButlerChat
		const esc5 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc5);
		assert.equal(esc5.defaultPrevented, true);
		assert.equal(butlerCloseCalls, 1);
		assert.equal(api.butlerOpen, false);
		assert.equal(api.mobileNav, true);
		assert.ok(api.pantryDraft);

		api.page = 'shopping';
		if (api.kitchen.shopping.length === 0) {
			api.kitchen.shopping = [
				{ id: 'shop-1', name: 'Lemons', quantity: 3, unit: 'pieces', checked: false }
			];
		}
		await api.startEditingShoppingItem(api.kitchen.shopping[0]!);
		api.kitchen.shopping[0]!.name = 'Edited lemons';
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0]!.id);

		// 6. Closes mobileNav drawer before inline voice or row edits
		const esc6 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc6);
		assert.equal(esc6.defaultPrevented, true);
		assert.equal(api.mobileNav, false);
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0]!.id);
		assert.ok(api.pantryDraft);

		// 6b. Cancels active inline shopping voice session before cancelling shopping row edit
		api.setVoiceStateForTest({ target: 'shopping', starting: true });
		assert.equal(api.voiceBusy, true);
		const escVoice = makeKeyEvent('Escape');
		api.handleWindowKeydown(escVoice);
		assert.equal(escVoice.defaultPrevented, true);
		assert.equal(api.voiceTarget, '');
		assert.equal(api.voiceBusy, false);
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0]!.id);
		assert.ok(api.pantryDraft);

		// 7. Cancels active shopping row edit when on the shopping page
		const esc7 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc7);
		assert.equal(esc7.defaultPrevented, true);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping[0]!.name, 'Lemons');
		assert.ok(api.pantryDraft);

		// 8. Cancels inline pantryDraft edit last
		const esc8 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc8);
		assert.equal(esc8.defaultPrevented, true);
		assert.equal(api.pantryDraft, null);
		await Promise.resolve();
		await Promise.resolve();

		// Also delegates editingRecipe window Escape to RecipeEditor.requestCancel when mounted
		let requestCancelCalls = 0;
		api.editingRecipe = draftRecipe;
		api.setRecipeEditor({
			requestCancel: () => {
				requestCancelCalls += 1;
			}
		});
		const escGuard = makeKeyEvent('Escape');
		api.handleWindowKeydown(escGuard);
		assert.equal(escGuard.defaultPrevented, true);
		assert.equal(requestCancelCalls, 1);
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		api.editingRecipe = null;

		// scheduleVoiceIdleFocus skips inert/disconnected background triggers when dictation opened modal='pantry'
		api.modal = 'pantry';
		let inertFocusCalls = 0;
		let modalVoiceFocusCalls = 0;
		const inertDiscoverTrigger = {
			isConnected: true,
			disabled: false,
			closest: (selector: string) => (selector.includes('[inert]') ? ({} as Element) : null),
			focus: () => {
				inertFocusCalls += 1;
			}
		} as unknown as HTMLElement;
		const modalVoiceBtn = {
			isConnected: true,
			disabled: false,
			closest: () => null,
			focus: () => {
				modalVoiceFocusCalls += 1;
			}
		} as unknown as HTMLButtonElement;
		api.setPantryVoiceButton(modalVoiceBtn);
		api.scheduleVoiceIdleFocus('pantry', inertDiscoverTrigger);
		await Promise.resolve();
		await Promise.resolve();
		assert.equal(inertFocusCalls, 0);
		assert.equal(modalVoiceFocusCalls, 1);
	} finally {
		dispose();
	}
});

test('runAddIngredientsWorkflow and runMovePurchasedToPantryWorkflow enforce 1,000-lot capacity toasts and restore undo snapshots', async () => {
	let kitchen = dataMod.createNewUserState();
	let modal = '';
	let pantryInput = '';
	let stagedScanFile: File | null = null;
	let formSubmitted = false;
	let toast = '';
	let toastActionLabel = 'Undo';
	let toastUndo: (() => void) | null = null;
	const getToastUndo = () => toastUndo;

	const toastController = createToastController({
		getToast: () => toast,
		setToast: (value) => {
			toast = value;
		},
		setToastUndo: (value) => {
			toastUndo = value;
		},
		setToastActionLabel: (value) => {
			toastActionLabel = value;
		},
		getDocument: () => undefined,
		scheduleTimeout: () => 0
	});

	const addIngredients = async () => {
		await runAddIngredientsWorkflow({
			pantryInput,
			setFormSubmitted: (submitted) => {
				formSubmitted = submitted;
			},
			focusInvalidField: () => {},
			commitInlineEdits: () => {},
			getKitchen: () => kitchen,
			setPantryAndShopping: (pantry, shopping) => {
				kitchen.pantry = pantry;
				kitchen.shopping = shopping;
			},
			pruneEditingShoppingState: () => {},
			onAccepted: () => {
				pantryInput = '';
				stagedScanFile = null;
				modal = '';
			},
			notify: toastController.notify
		});
	};

	const movePurchasedToPantry = () => {
		runMovePurchasedToPantryWorkflow({
			commitInlineEdits: () => {},
			getKitchen: () => kitchen,
			setPantryAndShopping: (pantry, shopping) => {
				kitchen.pantry = pantry;
				kitchen.shopping = shopping;
			},
			pruneEditingShoppingState: () => {},
			notify: toastController.notify
		});
	};

	const makeFullPantry = (): AppState['pantry'] => [
		...Array.from({ length: 998 }, (_, index) => ({
			id: `lot-${index}`,
			name: `staple-${index}`,
			quantity: 1,
			unit: 'each',
			category: 'Pantry'
		})),
		{
			id: 'lot-sample',
			name: 'olive oil',
			quantity: 1,
			unit: 'cup',
			category: 'Pantry',
			sample: true
		},
		{
			id: 'lot-expiring',
			name: 'milk',
			quantity: 1,
			unit: 'cup',
			category: 'Dairy',
			expires: '2026-12-05'
		}
	];

	// 1. addIngredients full overflow: shows capacity toast without mutating kitchen, pantryInput, stagedScanFile, or modal.
	const stagedFile = { name: 'receipt.jpg' } as File;
	kitchen = {
		...dataMod.createNewUserState(),
		pantry: makeFullPantry(),
		shopping: [{ id: 's-oil', name: 'olive oil', quantity: 1, unit: 'tbsp', checked: true }]
	};
	modal = 'pantry';
	stagedScanFile = stagedFile;
	pantryInput = '1 tbsp extra virgin olive oil, 1 cup milk, 2 avocados';
	await addIngredients();

	assert.equal(formSubmitted, false);
	assert.equal(toastActionLabel, 'Undo');
	assert.equal(toast, 'Your pantry can hold up to 1,000 ingredients.');
	assert.equal(toastUndo, null);
	assert.equal(kitchen.pantry.length, 1_000);
	assert.equal(kitchen.pantry.find((item) => item.id === 'lot-sample')?.quantity, 1);
	assert.equal(kitchen.pantry.find((item) => item.id === 'lot-expiring')?.quantity, 1);
	assert.equal(pantryInput, '1 tbsp extra virgin olive oil, 1 cup milk, 2 avocados');
	assert.equal(stagedScanFile?.name, 'receipt.jpg');
	assert.equal(modal, 'pantry');

	// 2. addIngredients partial acceptance at 1,000 lots: preserves sub-0.01 quantities (0.005 tsp), merges
	// unexpired non-sample lot with 6-decimal precision, slices 100-char category, retires matching checked
	// shopping row, clears modal/input/stagedScanFile, and Undo restores both pantry & shopping.
	kitchen = {
		...dataMod.createNewUserState(),
		pantry: makeFullPantry().slice(0, 999),
		shopping: [
			{ id: 'checked-saffron', name: 'saffron', quantity: 0.005, unit: 'tsp', checked: true }
		]
	};
	const longBracketCategory = 'Spices'.padEnd(60, 'x');
	pantryInput = `0.005 tsp saffron [${longBracketCategory}], 0.5773246 staple-0, 1 tbsp olive oil`;
	await addIngredients();

	assert.equal(toast, '2 ingredients added to your pantry (1,000-ingredient limit reached).');
	assert.equal(pantryInput, '');
	assert.equal(stagedScanFile, null);
	assert.equal(modal, '');
	assert.equal(kitchen.pantry.length, 1_000);
	assert.equal(kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1.577325);
	const addedSaffron = kitchen.pantry.find((item) => item.name === 'saffron');
	assert.ok(addedSaffron);
	assert.equal(addedSaffron.quantity, 0.005);
	assert.equal(addedSaffron.unit, 'tsp');
	assert.equal(addedSaffron.category, longBracketCategory);
	assert.equal(kitchen.shopping.length, 0);
	const undoAdd = getToastUndo();
	assert.ok(undoAdd);

	undoAdd();
	assert.equal(kitchen.pantry.length, 999);
	assert.equal(kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1);
	assert.equal(kitchen.shopping.length, 1);
	assert.equal(kitchen.shopping[0]!.id, 'checked-saffron');

	// 3. movePurchasedToPantry full overflow vs zero/sub-minimum quantity early returns (even at 1,000 lots),
	// then partial move with 0.005 / 6-decimal precision + Undo snapshot restoration.
	kitchen = {
		...dataMod.createNewUserState(),
		pantry: makeFullPantry(),
		shopping: [
			{
				id: 'buy-sample-oil',
				name: 'extra virgin olive oil',
				quantity: 2,
				unit: 'tbsp',
				checked: true
			},
			{ id: 'buy-expiring-milk', name: 'milk', quantity: 1, unit: 'cup', checked: true }
		]
	};
	movePurchasedToPantry();
	assert.equal(toast, 'Your pantry can hold up to 1,000 ingredients.');
	assert.equal(toastUndo, null);
	assert.equal(kitchen.shopping.length, 2);

	kitchen = {
		...dataMod.createNewUserState(),
		pantry: makeFullPantry(),
		shopping: [{ id: 'buy-zero', name: 'staple-0', quantity: 0, unit: 'each', checked: true }]
	};
	movePurchasedToPantry();
	assert.equal(toast, 'Enter a quantity above zero before moving purchased items.');
	assert.equal(toastUndo, null);
	assert.equal(kitchen.shopping.length, 1);

	kitchen = {
		...dataMod.createNewUserState(),
		pantry: makeFullPantry().slice(0, 999),
		shopping: [
			{ id: 'buy-saffron', name: 'saffron', quantity: 0.005, unit: 'tsp', checked: true },
			{
				id: 'buy-staple',
				name: 'staple-0',
				quantity: 0.5773246,
				unit: 'pieces',
				checked: true
			},
			{ id: 'buy-overflow', name: 'fresh basil', quantity: 1, unit: 'bunch', checked: true },
			{ id: 'keep-unchecked', name: 'lemon', quantity: 2, unit: 'each', checked: false }
		]
	};
	movePurchasedToPantry();
	assert.equal(toast, '2 purchased items moved to your pantry.');
	assert.equal(kitchen.pantry.length, 1_000);
	assert.equal(kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1.577325);
	assert.equal(kitchen.pantry.find((item) => item.name === 'saffron')?.quantity, 0.005);
	assert.deepEqual(
		kitchen.shopping.map((item) => item.id),
		['buy-overflow', 'keep-unchecked']
	);
	const undoMove = getToastUndo();
	assert.ok(undoMove);

	undoMove();
	assert.equal(kitchen.pantry.length, 999);
	assert.equal(kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1);
	assert.deepEqual(
		kitchen.shopping.map((item) => item.id),
		['buy-saffron', 'buy-staple', 'buy-overflow', 'keep-unchecked']
	);
});

test('direct recipe cook completion keeps pantry deduction opt-in and records Unscheduled history', async () => {
	const recipe = makeRecipe('r-direct-cook', 'Spontaneous Skillet');
	let kitchen: AppState = {
		...dataMod.createNewUserState(),
		recipes: [recipe],
		pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
		meals: []
	};
	let deductPantry = false;

	await runMarkMealCookedWorkflow({
		cookingMealId: '',
		cookingRecipeId: recipe.id,
		cookingServings: 4,
		plannedCookMealId: '',
		completeTodaysPlan: false,
		deductPantry,
		leftoverServings: 0,
		setFormSubmitted: () => {},
		focusInvalidField: async () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		resetMealDialogState: () => {
			deductPantry = false;
		},
		closeModal: () => {},
		selectCookedRecipe: () => {},
		notify: () => {}
	});
	assert.equal(kitchen.meals.length, 1);
	assert.equal(kitchen.meals[0]!.slot, 'Unscheduled');
	assert.equal(kitchen.meals[0]!.servings, 4);
	assert.ok(kitchen.meals[0]!.completedAt);
	assert.equal(kitchen.pantry[0]!.quantity, 4);

	assert.equal(deductPantry, false);
	deductPantry = true;
	await runMarkMealCookedWorkflow({
		cookingMealId: '',
		cookingRecipeId: recipe.id,
		cookingServings: 4,
		plannedCookMealId: '',
		completeTodaysPlan: false,
		deductPantry,
		leftoverServings: 0,
		setFormSubmitted: () => {},
		focusInvalidField: async () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		pruneEditingShoppingState: () => {},
		resetMealDialogState: () => {
			deductPantry = false;
		},
		closeModal: () => {},
		selectCookedRecipe: () => {},
		notify: () => {}
	});
	assert.equal(kitchen.meals.length, 2);
	assert.equal(kitchen.pantry[0]!.quantity, 3);
});

test('direct recipe cook dialog revalidates the captured planned meal ID on remote completion, move, or delete without falling through or picking another plan', async () => {
	type DirectCookHarnessApi = {
		kitchen: AppState;
		modal: string;
		cookingMealId: string;
		cookingRecipeId: string;
		cookingServings: number | null;
		readonly plannedCookMealId: string;
		readonly plannedCookMealDate: string;
		readonly plannedCookMealSlot: string;
		completeTodaysPlan: boolean;
		deductPantry: boolean;
		leftoverServings: number | null;
		formSubmitted: boolean;
		dialogFormEl: HTMLFormElement | undefined;
		readonly cookPlanError: string;
		dateKey: (date: Date) => string;
		openRecipeCookDialog: (recipe: Recipe, servings?: number) => void;
		markMealCooked: () => Promise<void>;
	};

	const harness = mountReactiveScript<DirectCookHarnessApi>(`
		import { tick } from 'svelte';
		import {
			runMarkMealCookedWorkflow,
			validatePlannedCookTarget
		} from '#lib/client-workflows.ts';
		import { createNewUserState } from '#lib/data.ts';
		import { focusFirstInvalid } from '#lib/form-validation.ts';
		import { dateKey } from '#lib/planner.ts';
		import { isValidServings } from '#lib/recipe-draft.ts';
		import type { AppState, Recipe } from '#lib/types.ts';

		let kitchen = $state<AppState>(createNewUserState());
		let modal = $state('');
		let cookingMealId = $state('');
		let cookingRecipeId = $state('');
		let cookingServings = $state<number | null>(2);
		let plannedCookMealId = $state('');
		let plannedCookMealDate = $state('');
		let plannedCookMealSlot = $state('');
		let completeTodaysPlan = $state(false);
		let deductPantry = $state(false);
		let leftoverServings = $state<number | null>(0);
		let formSubmitted = $state(false);
		let dialogFormEl = $state<HTMLFormElement | undefined>(undefined);

		let cookPlanError = $derived(
			formSubmitted && modal === 'cookMeal' && !cookingMealId && completeTodaysPlan
				? validatePlannedCookTarget(
						kitchen.meals,
						plannedCookMealId,
						cookingRecipeId,
						plannedCookMealDate,
						plannedCookMealSlot
					).error
				: ''
		);

		function setCompleteTodaysPlan(next: boolean) {
			if (completeTodaysPlan === next) return;
			completeTodaysPlan = next;
			deductPantry = false;
		}

		function resetMealDialogState() {
			cookingMealId = '';
			cookingRecipeId = '';
			cookingServings = 2;
			plannedCookMealId = '';
			plannedCookMealDate = '';
			plannedCookMealSlot = '';
			completeTodaysPlan = false;
			deductPantry = false;
			leftoverServings = 0;
			formSubmitted = false;
		}

		function openRecipeCookDialog(recipe: Recipe, servings = recipe.servings) {
			resetMealDialogState();
			const today = dateKey(new Date());
			const matchingTodayMeal = kitchen.meals.find(
				(meal) => !meal.completedAt && meal.date === today && meal.recipeId === recipe.id
			);
			cookingRecipeId = recipe.id;
			plannedCookMealId = matchingTodayMeal?.id ?? '';
			plannedCookMealDate = matchingTodayMeal?.date ?? '';
			plannedCookMealSlot = matchingTodayMeal?.slot ?? '';
			completeTodaysPlan = Boolean(matchingTodayMeal);
			cookingServings =
				typeof servings === 'number' && isValidServings(servings) ? servings : recipe.servings;
			deductPantry = false;
			leftoverServings = 0;
			modal = 'cookMeal';
		}

		async function focusInvalidDialogField() {
			await tick();
			focusFirstInvalid(dialogFormEl);
		}

		async function markMealCooked() {
			await runMarkMealCookedWorkflow({
				cookingMealId,
				cookingRecipeId,
				cookingServings,
				plannedCookMealId,
				plannedCookMealDate,
				plannedCookMealSlot,
				completeTodaysPlan,
				deductPantry,
				leftoverServings,
				setFormSubmitted: (v) => { formSubmitted = v; },
				focusInvalidField: focusInvalidDialogField,
				getKitchen: () => kitchen,
				setKitchen: (next) => { kitchen = next; },
				pruneEditingShoppingState: () => {},
				resetMealDialogState,
				closeModal: () => { modal = ''; },
				selectCookedRecipe: () => {},
				notify: () => {}
			});
		}

		(globalThis as any).__exposeHarness({
			get kitchen() { return kitchen; },
			set kitchen(v: AppState) { kitchen = v; },
			get modal() { return modal; },
			set modal(v: string) { modal = v; },
			get cookingMealId() { return cookingMealId; },
			set cookingMealId(v: string) { cookingMealId = v; },
			get cookingRecipeId() { return cookingRecipeId; },
			set cookingRecipeId(v: string) { cookingRecipeId = v; },
			get cookingServings() { return cookingServings; },
			set cookingServings(v: number | null) { cookingServings = v; },
			get plannedCookMealId() { return plannedCookMealId; },
			get plannedCookMealDate() { return plannedCookMealDate; },
			get plannedCookMealSlot() { return plannedCookMealSlot; },
			get completeTodaysPlan() { return completeTodaysPlan; },
			set completeTodaysPlan(v: boolean) { setCompleteTodaysPlan(v); },
			get deductPantry() { return deductPantry; },
			set deductPantry(v: boolean) { deductPantry = v; },
			get leftoverServings() { return leftoverServings; },
			set leftoverServings(v: number | null) { leftoverServings = v; },
			get formSubmitted() { return formSubmitted; },
			set formSubmitted(v: boolean) { formSubmitted = v; },
			set dialogFormEl(v: HTMLFormElement | undefined) { dialogFormEl = v; },
			get cookPlanError() { return cookPlanError; },
			dateKey,
			openRecipeCookDialog,
			markMealCooked
		});
	`);

	try {
		const { api } = harness;
		const recipe = makeRecipe('r-stale-plan', 'Herbed Skillet');
		recipe.ingredients = [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		];
		const today = api.dateKey(new Date());
		const tomorrowDate = new Date(`${today}T12:00:00`);
		tomorrowDate.setDate(tomorrowDate.getDate() + 1);
		const tomorrow = dateKeyForTest(tomorrowDate);
		const todayWeek = weekStartForTest(today);

		const firstPlan: Meal = {
			id: 'meal-today-lunch',
			date: today,
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 4
		};
		const secondPlan: Meal = {
			id: 'meal-today-dinner',
			date: today,
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 4
		};

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
			meals: [firstPlan, secondPlan],
			shopping: [
				{
					id: 'checked-week-garlic',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: `week:${todayWeek}`
				},
				{
					id: 'checked-recipe-garlic',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: `recipe:${recipe.id}`
				}
			]
		};

		let focusedId = '';
		const planCheckboxStub = {
			focus: () => {
				focusedId = 'cook-todays-plan';
			},
			closest: () => null,
			scrollIntoView: () => {}
		};
		api.dialogFormEl = {
			querySelector: (selector: string) =>
				selector.includes('aria-invalid="true"') && api.cookPlanError ? planCheckboxStub : null
		} as unknown as HTMLFormElement;

		// 1. Remote completion while dialog is open (with a second matching uncompleted plan today).
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.modal, 'cookMeal');
		assert.equal(api.deductPantry, false);
		assert.equal(api.completeTodaysPlan, true);
		assert.equal(api.plannedCookMealId, firstPlan.id);

		api.deductPantry = true;
		api.kitchen = {
			...api.kitchen,
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 3, unit: 'tbsp', category: 'Pantry' }],
			meals: api.kitchen.meals.map((meal) =>
				meal.id === firstPlan.id
					? { ...meal, completedAt: '2026-11-29T12:15:00.000Z', leftoverServings: 0 }
					: meal
			)
		};
		const mealsBeforeSubmit = JSON.stringify(api.kitchen.meals);
		const pantryBeforeSubmit = JSON.stringify(api.kitchen.pantry);
		const shoppingBeforeSubmit = JSON.stringify(api.kitchen.shopping);

		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /already marked cooked/i);
		assert.equal(focusedId, 'cook-todays-plan');
		assert.equal(JSON.stringify(api.kitchen.meals), mealsBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);

		focusedId = '';
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.equal(focusedId, 'cook-todays-plan');
		assert.equal(JSON.stringify(api.kitchen.meals), mealsBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);

		// Verify #cook-todays-plan template checkbox in MealModals.svelte binds through setCompleteTodaysPlan.
		const mealModalsAst = parse(readFileSync('src/lib/components/MealModals.svelte', 'utf8'), {
			modern: true
		});
		let foundCookTodaysPlanSetter = false;
		const walkAst = (node: unknown) => {
			if (!node || typeof node !== 'object') return;
			if (Array.isArray(node)) {
				for (const item of node) walkAst(item);
				return;
			}
			const record = node as Record<string, any>;
			if (record.type === 'RegularElement' && record.name === 'input') {
				const idAttr = (record.attributes ?? []).find(
					(attr: any) => attr.type === 'Attribute' && attr.name === 'id'
				);
				const idVal = Array.isArray(idAttr?.value) ? idAttr.value[0]?.data : idAttr?.value?.data;
				if (idVal === 'cook-todays-plan') {
					const bindAttr = (record.attributes ?? []).find(
						(attr: any) => attr.type === 'BindDirective' && attr.name === 'checked'
					);
					if (
						bindAttr?.expression?.type === 'SequenceExpression' &&
						bindAttr.expression.expressions?.[1]?.name === 'setCompleteTodaysPlan'
					) {
						foundCookTodaysPlanSetter = true;
					}
				}
			}
			for (const value of Object.values(record)) {
				if (value && typeof value === 'object') walkAst(value);
			}
		};
		walkAst(mealModalsAst.fragment);
		assert.equal(foundCookTodaysPlanSetter, true);

		// Verify rendered dialog keeps the captured lunch checkbox visible (never disappearing or switching to dinner).
		const staleCapturedHtml = renderComponent('#lib/components/MealModals.svelte', {
			modal: 'cookMeal',
			recipes: api.kitchen.recipes,
			meals: api.kitchen.meals,
			cookingRecipeId: api.cookingRecipeId,
			plannedCookMealId: api.plannedCookMealId,
			plannedCookMealDate: api.plannedCookMealDate,
			plannedCookMealSlot: api.plannedCookMealSlot,
			completeTodaysPlan: api.completeTodaysPlan,
			cookingServings: api.cookingServings,
			deductPantry: api.deductPantry,
			leftoverServings: api.leftoverServings,
			formSubmitted: true
		}).html;
		assert.ok(staleCapturedHtml.includes('id="cook-todays-plan"'));
		assert.ok(staleCapturedHtml.includes('Complete today’s planned lunch'));
		assert.equal(staleCapturedHtml.includes('Complete today’s planned dinner'), false);
		assert.ok(staleCapturedHtml.includes('id="cook-todays-plan-error"'));
		assert.match(staleCapturedHtml, /<input[^>]*id="cook-deduct"[^>]*checked/);

		// Switch from the stale plan and submit WITHOUT touching deductPantry:
		// changing the completion target clears deductPantry so pantry stock and checked rows stay preserved.
		assert.equal(api.deductPantry, true);
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);
		assert.equal(api.cookPlanError, '');

		const switchedTargetHtml = renderComponent('#lib/components/MealModals.svelte', {
			modal: 'cookMeal',
			recipes: api.kitchen.recipes,
			meals: api.kitchen.meals,
			cookingRecipeId: api.cookingRecipeId,
			plannedCookMealId: api.plannedCookMealId,
			plannedCookMealDate: api.plannedCookMealDate,
			plannedCookMealSlot: api.plannedCookMealSlot,
			completeTodaysPlan: api.completeTodaysPlan,
			cookingServings: api.cookingServings,
			deductPantry: api.deductPantry,
			leftoverServings: api.leftoverServings,
			formSubmitted: true
		}).html;
		assert.doesNotMatch(switchedTargetHtml, /<input[^>]*id="cook-deduct"[^>]*checked/);

		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 3);
		assert.equal(api.kitchen.meals[2]!.slot, 'Unscheduled');
		assert.ok(api.kitchen.meals[2]!.completedAt);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);

		// Cover a fresh opt-in separately after switching from a stale plan to an unscheduled cook.
		const staleOptInPlan: Meal = {
			id: 'meal-today-snack',
			date: today,
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 4
		};
		api.kitchen = {
			...api.kitchen,
			meals: [api.kitchen.meals[0]!, staleOptInPlan, secondPlan, api.kitchen.meals[2]!]
		};
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.plannedCookMealId, staleOptInPlan.id);
		assert.equal(api.completeTodaysPlan, true);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((meal) =>
				meal.id === staleOptInPlan.id
					? { ...meal, completedAt: '2026-11-29T12:20:00.000Z', leftoverServings: 0 }
					: meal
			)
		};
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /already marked cooked/i);

		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		api.completeTodaysPlan = true;
		assert.equal(api.deductPantry, false);
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);

		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 5);
		assert.equal(api.kitchen.meals[4]!.slot, 'Unscheduled');
		assert.ok(api.kitchen.meals[4]!.completedAt);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);
		assert.equal(api.kitchen.pantry[0]!.quantity, 2);
		assert.equal(
			api.kitchen.shopping.find((item) => item.id === 'checked-week-garlic')?.quantity,
			2
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-recipe-garlic'),
			false
		);

		const pantryAfterFreshOptIn = JSON.stringify(api.kitchen.pantry);
		const shoppingAfterFreshOptIn = JSON.stringify(api.kitchen.shopping);

		// 2. Remote move (date or slot changed) while dialog is open alongside another matching meal today.
		const extraPlan: Meal = {
			id: 'meal-today-breakfast',
			date: today,
			slot: 'Breakfast',
			recipeId: recipe.id,
			servings: 4
		};
		api.kitchen = {
			...api.kitchen,
			meals: [...api.kitchen.meals, extraPlan]
		};
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.plannedCookMealId, secondPlan.id);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;

		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((meal) =>
				meal.id === secondPlan.id ? { ...meal, slot: 'Breakfast' } : meal
			)
		};
		const slotMovedMealsSnapshot = JSON.stringify(api.kitchen.meals);
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /was moved/i);
		assert.equal(JSON.stringify(api.kitchen.meals), slotMovedMealsSnapshot);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryAfterFreshOptIn);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingAfterFreshOptIn);

		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((meal) =>
				meal.id === secondPlan.id ? { ...meal, date: tomorrow, slot: 'Dinner' } : meal
			)
		};
		const movedMealsSnapshot = JSON.stringify(api.kitchen.meals);
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /was moved/i);
		assert.equal(JSON.stringify(api.kitchen.meals), movedMealsSnapshot);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryAfterFreshOptIn);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingAfterFreshOptIn);

		// 3. Remote deletion while dialog is open alongside another matching meal today.
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.plannedCookMealId, extraPlan.id);
		api.deductPantry = true;

		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.filter((meal) => meal.id !== extraPlan.id)
		};
		const deletedMealsSnapshot = JSON.stringify(api.kitchen.meals);
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /was deleted/i);
		assert.equal(JSON.stringify(api.kitchen.meals), deletedMealsSnapshot);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryAfterFreshOptIn);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingAfterFreshOptIn);
	} finally {
		harness.dispose();
	}
});

test('PantryView and ShoppingView format quantities, render sub-cent shopping input bounds, and disable Share list when visibleShopping is empty', () => {
	const pantryItems: AppState['pantry'] = [
		{ id: 'oil', name: 'Olive oil', quantity: 0.333333, unit: 'cup', category: 'Pantry' },
		{ id: 'saffron', name: 'Saffron', quantity: 0.0025, unit: 'tsp', category: 'Spices' },
		{ id: 'flour', name: 'Flour', quantity: 1.004, unit: 'cup', category: 'Baking' }
	];
	const pantryHtml = renderComponent('#lib/components/PantryView.svelte', {
		pantry: pantryItems
	}).html;
	assert.match(pantryHtml, /class="pantry-amount[^"]*">0\.33 cup<\/span>/);
	assert.match(pantryHtml, /class="pantry-amount[^"]*">0\.0025 tsp<\/span>/);
	assert.match(pantryHtml, /class="pantry-amount[^"]*">1 cup<\/span>/);
	assert.doesNotMatch(pantryHtml, /0\.333333|1\.004/);
	assert.equal(pantryItems[0]?.quantity, 0.333333);
	assert.equal(pantryItems[2]?.quantity, 1.004);

	const shoppingItems: AppState['shopping'] = [
		{ id: 's1', name: 'Milk', quantity: 1.666667, unit: 'L', checked: false },
		{ id: 's2', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: true },
		{ id: 's3', name: 'Flour', quantity: 1.001, unit: 'cup', checked: false }
	];
	const shoppingReadHtml = renderComponent('#lib/components/ShoppingView.svelte', {
		shopping: shoppingItems,
		shoppingFilter: 'all'
	}).html;
	assert.match(shoppingReadHtml, /class="shopping-quantity[^"]*">1\.67 L<button/);
	assert.match(shoppingReadHtml, /class="shopping-quantity[^"]*">0\.0025 tsp<button/);
	assert.match(shoppingReadHtml, /class="shopping-quantity[^"]*">1 cup<button/);
	assert.doesNotMatch(shoppingReadHtml, /1\.666667|1\.001/);
	assert.equal(shoppingItems[2]?.quantity, 1.001);
	const enabledShareIdx = shoppingReadHtml.indexOf('Share list</button>');
	assert.notEqual(enabledShareIdx, -1);
	const enabledShareButton = shoppingReadHtml.slice(
		shoppingReadHtml.lastIndexOf('<button', enabledShareIdx),
		enabledShareIdx
	);
	assert.equal(enabledShareButton.includes('disabled'), false);

	const editItem: ShoppingItem = {
		id: 's1',
		name: 'Saffron',
		quantity: 0.0025,
		unit: 'tsp',
		checked: false
	};
	const shoppingEditHtml = renderComponent('#lib/components/ShoppingView.svelte', {
		shopping: [editItem],
		shoppingFilter: 'all',
		editingShoppingId: editItem.id,
		editingShoppingDraft: {
			id: editItem.id,
			name: editItem.name,
			quantity: editItem.quantity,
			unit: editItem.unit
		}
	}).html;
	assert.match(
		shoppingEditHtml,
		/<input[^>]*aria-label="Quantity of Saffron"[^>]*type="number"[^>]*min="0\.000001"[^>]*max="1000000"[^>]*step="any"/
	);

	const allPurchasedHiddenHtml = renderComponent('#lib/components/ShoppingView.svelte', {
		shopping: [{ id: 'done-1', name: 'Garlic', quantity: 2, unit: 'clove', checked: true }],
		shoppingFilter: 'unpurchased'
	}).html;
	const disabledShareIdx = allPurchasedHiddenHtml.indexOf('Share list</button>');
	assert.notEqual(disabledShareIdx, -1);
	const disabledShareButton = allPurchasedHiddenHtml.slice(
		allPurchasedHiddenHtml.lastIndexOf('<button', disabledShareIdx),
		disabledShareIdx
	);
	assert.equal(disabledShareButton.includes('disabled'), true);
});

test('shopping inline edits preserve sub-cent quantities and runExportShoppingListWorkflow filters by visibleShopping', async () => {
	const shopping: AppState['shopping'] = [
		{ id: 'oil', name: 'Olive oil', quantity: 0.333333, unit: 'cup', checked: false },
		{ id: 'saffron', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: true }
	];
	let shoppingFilter: ShoppingFilter = 'all';

	const editRow = (quantity: number | null) => {
		const item = shopping[1]!;
		const draft: ShoppingItemDraft = { name: item.name, quantity, unit: item.unit };
		normalizeShoppingItem(item, draft);
	};

	editRow(0.000001);
	assert.equal(shopping[1]!.quantity, 0.000001);

	editRow(0.0025);
	assert.equal(shopping[1]!.quantity, 0.0025);

	for (const invalidQty of [null, 0, -4]) {
		editRow(invalidQty);
		assert.equal(shopping[1]!.quantity, 0.0025);
	}

	const copiedTexts: string[] = [];
	const downloads: Array<{ filename: string; content: string; type: string }> = [];
	const fakeNavigator = {
		clipboard: {
			writeText: async (text: string) => {
				copiedTexts.push(text);
			}
		}
	};

	const exportVisible = async () => {
		await runExportShoppingListWorkflow({
			shopping: filterShoppingItems(shopping, shoppingFilter),
			navigator: fakeNavigator,
			download: (content, filename, type) => {
				downloads.push({ filename, content, type });
			},
			notify: () => {}
		});
	};

	shoppingFilter = 'all';
	await exportVisible();
	assert.deepEqual(copiedTexts, ['☐ 0.33 cup Olive oil\n✓ 0.0025 tsp Saffron']);
	assert.equal(shopping[0]!.quantity, 0.333333);

	shoppingFilter = 'unpurchased';
	await exportVisible();
	assert.equal(copiedTexts.length, 2);
	assert.equal(copiedTexts[1], '☐ 0.33 cup Olive oil');

	shopping[0]!.checked = true;
	assert.equal(filterShoppingItems(shopping, shoppingFilter).length, 0);
	await exportVisible();
	assert.equal(copiedTexts.length, 2);
	assert.equal(downloads.length, 0);
});

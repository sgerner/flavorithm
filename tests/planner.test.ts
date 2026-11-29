import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import {
	applyOnboardingPreferences,
	runAddPlannedMealWorkflow,
	runChoosePickedRecipeWorkflow,
	runClearMealLeftoversWorkflow,
	runConsumeLeftoverWorkflow,
	runIdentityResetWorkflow,
	runMarkMealCookedWorkflow,
	runRemovePlannedMealWorkflow,
	runRemoveShoppingItemWorkflow,
	runSaveMealChangesWorkflow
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
	normalizeShoppingItem,
	revertShoppingItem,
	snapshotShoppingItem,
	type PantryDraft,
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
	mealSlotKey,
	partitionMealsSinglePass,
	partitionPlannerMeals,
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

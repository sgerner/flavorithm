import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as svelte from 'svelte';
import { applyButlerCommands } from '../src/lib/butler.ts';
import {
	findCookingSessionMeal,
	isCookingSessionActive,
	pickLatestActiveCookingSession,
	reconcileCompletedSteps,
	resolveCookingSessionServings,
	type ActiveCookingSession
} from '../src/lib/cooking-session.ts';
import { createInitialState } from '../src/lib/data.ts';
import { focusTrap } from '../src/lib/focus.ts';
import { applyEditedRecipe } from '../src/lib/recipe-subflows.ts';
import { snapshotButlerKitchen } from '../src/lib/butler-chat.ts';
import {
	compileSvelteClientScript,
	createPageModulePreset,
	injectScriptHook,
	loadSvelteClientComponent,
	makeMemoryStorage,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

test('reconcileCompletedSteps remaps checked 0-based indices only onto unchanged normalized step text', () => {
	const base = ['Boil water', 'Add pasta', 'Drain and toss with sauce', 'Serve warm'];

	// Insert step at beginning and middle
	assert.deepEqual(
		reconcileCompletedSteps(
			base,
			[
				'Salt pot',
				'Boil water',
				'Warm bowls',
				'Add pasta',
				'Drain and toss with sauce',
				'Serve warm'
			],
			[0, 2]
		),
		[1, 4]
	);

	// Delete checked step 1 and unchecked step 0
	assert.deepEqual(
		reconcileCompletedSteps(base, ['Drain and toss with sauce', 'Serve warm'], [1, 2, 3]),
		[0, 1]
	);

	// Edit checked step 1 -> unchecks edited step, preserves unchanged steps 0 and 3
	assert.deepEqual(
		reconcileCompletedSteps(
			base,
			['Boil water', 'Add rigatoni and cook 10 min', 'Drain and toss with sauce', 'Serve warm'],
			[0, 1, 3]
		),
		[0, 3]
	);

	// Whitespace and casing normalization preserves unchanged step text
	assert.deepEqual(
		reconcileCompletedSteps(['  Boil   Water ', 'Add pasta'], ['boil water', 'Add pasta'], [0]),
		[0]
	);

	// Duplicate step texts: deleting the first duplicate does not shift its checkmark onto the second
	assert.deepEqual(
		reconcileCompletedSteps(
			['Stir well', 'Bake 20 min', 'Stir well'],
			['Bake 20 min', 'Stir well'],
			[0]
		),
		[]
	);
	assert.deepEqual(
		reconcileCompletedSteps(
			['Stir well', 'Bake 20 min', 'Stir well'],
			['Bake 20 min', 'Stir well'],
			[2]
		),
		[1]
	);

	// Reordering unchanged steps preserves checkmarks on moved steps
	assert.deepEqual(
		reconcileCompletedSteps(['Prep herbs', 'Toast nuts'], ['Toast nuts', 'Prep herbs'], [0]),
		[1]
	);
});

test('applyEditedRecipe in recipe-subflows reconciles completedSteps across step edits', () => {
	const kitchen = createInitialState();
	const original = {
		...structuredClone(kitchen.recipes[0]),
		steps: ['Chop garlic', 'Saute onions', 'Simmer sauce']
	};
	const edited = {
		...structuredClone(original),
		steps: ['Preheat pan', 'Chop garlic', 'Saute onions until golden', 'Simmer sauce']
	};
	const result = applyEditedRecipe([original], original.id, edited, [0, 1, 2]);
	assert.ok(result.saved);
	// Step 0 ("Chop garlic") moved to 1, Step 1 was edited (dropped), Step 2 ("Simmer sauce") moved to 3
	assert.deepEqual(result.completedSteps, [1, 3]);
});

test('applyButlerCommands emits cooking-session.clear effects for recipe.complete, meal.complete, and recipe.delete', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	kitchen.meals = [
		{ id: 'meal-1', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 4 }
	];

	const recipeComplete = applyButlerCommands(structuredClone(kitchen), [
		{ type: 'recipe.complete', id: recipe.id, servings: 4, deductPantry: false }
	]);
	assert.deepEqual(recipeComplete.effects, [
		{ type: 'cooking-session.clear', recipeId: recipe.id, reason: 'recipe.complete' }
	]);

	const mealComplete = applyButlerCommands(structuredClone(kitchen), [
		{ type: 'meal.complete', id: 'meal-1', deductPantry: false }
	]);
	assert.deepEqual(mealComplete.effects, [
		{ type: 'cooking-session.clear', recipeId: recipe.id, reason: 'meal.complete' }
	]);

	const recipeDelete = applyButlerCommands(structuredClone(kitchen), [
		{ type: 'recipe.delete', id: recipe.id }
	]);
	assert.deepEqual(recipeDelete.effects, [
		{ type: 'cooking-session.clear', recipeId: recipe.id, reason: 'recipe.delete' }
	]);
});

test('resolveCookingSessionServings and pickLatestActiveCookingSession enforce meal servings, scaling, and owner scoping', () => {
	const kitchen = createInitialState();
	const recipeA = kitchen.recipes[0];
	const recipeB = kitchen.recipes[1];
	const recipesById = new Map([
		[recipeA.id, recipeA],
		[recipeB.id, recipeB]
	]);

	// Untouched planned meal uses meal.servings
	assert.equal(resolveCookingSessionServings(undefined, 2, 4), 2);
	// Active session without customServings still honors meal.servings
	const stepOnlySession: ActiveCookingSession = {
		recipeId: recipeA.id,
		completedSteps: [0],
		nutritionMode: 'serving',
		tab: 'recipe',
		scrollTop: 400,
		resumeFocusTarget: null,
		updatedAt: 100
	};
	assert.equal(isCookingSessionActive(stepOnlySession), true);
	assert.equal(resolveCookingSessionServings(stepOnlySession, 2, 4), 2);

	// Scaled session overrides meal.servings until dismissed or completed
	const scaledSession: ActiveCookingSession = {
		...stepOnlySession,
		customServings: 6,
		updatedAt: 200
	};
	assert.equal(resolveCookingSessionServings(scaledSession, 2, 4), 6);

	// Owner scoping hides other owners and deleted recipes
	const sessions: Record<string, ActiveCookingSession> = {
		[`user-a:hh-1:${recipeA.id}`]: scaledSession,
		[`user-b:hh-2:${recipeB.id}`]: {
			...scaledSession,
			recipeId: recipeB.id,
			updatedAt: 999
		},
		['user-a:hh-1:deleted-recipe']: {
			...scaledSession,
			recipeId: 'deleted-recipe',
			updatedAt: 1000
		}
	};
	const pickedA = pickLatestActiveCookingSession(sessions, 'user-a:hh-1:', recipesById);
	assert.equal(pickedA?.recipe.id, recipeA.id);
	const pickedB = pickLatestActiveCookingSession(sessions, 'user-b:hh-2:', recipesById);
	assert.equal(pickedB?.recipe.id, recipeB.id);
	const pickedGuest = pickLatestActiveCookingSession(sessions, 'guest::', recipesById);
	assert.equal(pickedGuest, null);
});

test('findCookingSessionMeal and pickLatestActiveCookingSession resolve live bound meal servings in precedence order', () => {
	const kitchen = createInitialState();
	const recipeA = { ...structuredClone(kitchen.recipes[0]), servings: 4 };
	const recipeB = { ...structuredClone(kitchen.recipes[1]), servings: 6 };
	const recipesById = new Map([
		[recipeA.id, recipeA],
		[recipeB.id, recipeB]
	]);
	const meals = [
		{ id: 'meal-a', date: '2026-10-23', slot: 'Dinner', recipeId: recipeA.id, servings: 2 },
		{ id: 'meal-b', date: '2026-10-24', slot: 'Lunch', recipeId: recipeB.id, servings: 3 }
	];

	assert.equal(findCookingSessionMeal(meals, 'meal-a', recipeA.id)?.servings, 2);
	assert.equal(findCookingSessionMeal(meals, 'meal-b', recipeA.id), null);
	assert.equal(findCookingSessionMeal(meals, 'missing-meal', recipeA.id), null);
	assert.equal(findCookingSessionMeal(meals, null, recipeA.id), null);

	const unscaledMealSession: ActiveCookingSession = {
		recipeId: recipeA.id,
		completedSteps: [0],
		nutritionMode: 'serving',
		tab: 'recipe',
		scrollTop: 300,
		resumeFocusTarget: null,
		mealId: 'meal-a',
		updatedAt: 100
	};
	const sessions: Record<string, ActiveCookingSession> = {
		[`user-a:hh-1:${recipeA.id}`]: unscaledMealSession
	};

	const match = pickLatestActiveCookingSession(sessions, 'user-a:hh-1:', recipesById, meals);
	assert.equal(match?.meal?.id, 'meal-a');
	assert.equal(
		resolveCookingSessionServings(match?.session, match?.meal?.servings, recipeA.servings),
		2
	);

	// Live meal edit updates resolved servings without mutating the session snapshot
	const updatedMeals = [{ ...meals[0], servings: 3 }, meals[1]];
	const updatedMatch = pickLatestActiveCookingSession(
		sessions,
		'user-a:hh-1:',
		recipesById,
		updatedMeals
	);
	assert.equal(
		resolveCookingSessionServings(
			updatedMatch?.session,
			updatedMatch?.meal?.servings,
			recipeA.servings
		),
		3
	);

	// Manual customServings still takes precedence over live bound meal servings
	const scaledSessions: Record<string, ActiveCookingSession> = {
		[`user-a:hh-1:${recipeA.id}`]: { ...unscaledMealSession, customServings: 6 }
	};
	const scaledMatch = pickLatestActiveCookingSession(
		scaledSessions,
		'user-a:hh-1:',
		recipesById,
		updatedMeals
	);
	assert.equal(
		resolveCookingSessionServings(
			scaledMatch?.session,
			scaledMatch?.meal?.servings,
			recipeA.servings
		),
		6
	);

	// Deleted or reassigned meal falls back cleanly to recipe default servings
	const reassignedMeals = [{ ...meals[0], recipeId: recipeB.id }, meals[1]];
	const reassignedMatch = pickLatestActiveCookingSession(
		sessions,
		'user-a:hh-1:',
		recipesById,
		reassignedMeals
	);
	assert.equal(
		resolveCookingSessionServings(
			reassignedMatch?.session,
			reassignedMatch?.meal?.servings,
			recipeA.servings
		),
		4
	);
	assert.equal(reassignedMatch?.meal, null);
});

test('focusTrap honors data-dialog-initial-focus="prevent-scroll" without breaking default scrolling focus', async () => {
	class MockEl {
		tagName: string;
		attrs = new Map<string, string>();
		children: MockEl[] = [];
		parentElement: MockEl | null = null;
		isConnected = true;
		hidden = false;
		inert = false;
		disabled = false;
		style: Record<string, string> = {};
		lastFocusOptions: { preventScroll?: boolean } | undefined;
		constructor(tag: string) {
			this.tagName = tag.toUpperCase();
		}
		appendChild(child: MockEl) {
			child.parentElement = this;
			this.children.push(child);
			return child;
		}
		setAttribute(name: string, value: string) {
			this.attrs.set(name, value);
		}
		getAttribute(name: string) {
			return this.attrs.get(name) ?? null;
		}
		hasAttribute(name: string) {
			return this.attrs.has(name);
		}
		removeAttribute(name: string) {
			this.attrs.delete(name);
		}
		closest(selector: string): MockEl | null {
			const parts = selector.split(',').map((s) => s.trim());
			let cur: MockEl | null = this;
			while (cur) {
				for (const part of parts) {
					if (part === '[hidden]' && cur.hidden) return cur;
					if (part === '[inert]' && cur.inert) return cur;
				}
				cur = cur.parentElement;
			}
			return null;
		}
		contains(other: MockEl | null): boolean {
			let cur = other;
			while (cur) {
				if (cur === this) return true;
				cur = cur.parentElement;
			}
			return false;
		}
		querySelectorAll(_selector: string): MockEl[] {
			const out: MockEl[] = [];
			const walk = (node: MockEl) => {
				for (const child of node.children) {
					if (child.tagName === 'BUTTON') out.push(child);
					walk(child);
				}
			};
			walk(this);
			return out;
		}
		getClientRects() {
			return [{ width: 44, height: 44 }];
		}
		getBoundingClientRect() {
			return { width: 44, height: 44 };
		}
		addEventListener() {}
		removeEventListener() {}
		focus(options?: { preventScroll?: boolean }) {
			this.lastFocusOptions = options;
			(globalThis as any).document.activeElement = this;
		}
	}

	const prevDoc = (globalThis as any).document;
	const prevWin = (globalThis as any).window;
	const prevHTMLElement = (globalThis as any).HTMLElement;
	try {
		const body = new MockEl('body');
		(globalThis as any).HTMLElement = MockEl;
		(globalThis as any).document = { body, activeElement: body };
		(globalThis as any).window = {
			getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
		};

		const dialog = new MockEl('div');
		const closeBtn = new MockEl('button');
		const askBasilBtn = new MockEl('button');
		askBasilBtn.setAttribute('data-dialog-initial-focus', 'prevent-scroll');
		dialog.appendChild(closeBtn);
		dialog.appendChild(askBasilBtn);
		body.appendChild(dialog);

		const trap = focusTrap(dialog as unknown as HTMLElement);
		await Promise.resolve();
		await Promise.resolve();
		assert.equal((globalThis as any).document.activeElement, askBasilBtn);
		assert.deepEqual(askBasilBtn.lastFocusOptions, { preventScroll: true });
		trap.destroy();
	} finally {
		(globalThis as any).document = prevDoc;
		(globalThis as any).window = prevWin;
		(globalThis as any).HTMLElement = prevHTMLElement;
	}
});

test('+page.svelte in-memory cooking session snapshot, resume bar, Ask Basil restore, step reconciliation, and undo', async () => {
	const hookedPageSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onCookingPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: typeof kitchen) { kitchen = v; },
		get user() { return user; },
		set user(v: typeof user) { user = v; },
		get selected() { return selected; },
		get selectedId() { return selectedId; },
		get selectedMealId() { return selectedMealId; },
		get selectedMealServings() { return selectedMealServings; },
		get selectedDetailHasCustomServings() { return selectedDetailHasCustomServings; },
		get selectedDetailNutritionMode() { return selectedDetailNutritionMode; },
		get selectedDetailScrollTop() { return selectedDetailScrollTop; },
		get selectedDetailResumeFocusTarget() { return selectedDetailResumeFocusTarget; },
		get selectedDetailTab() { return selectedDetailTab; },
		get detailReturnDialog() { return detailReturnDialog; },
		get detailReturnFocus() { return detailReturnFocus; },
		set detailReturnFocus(v: typeof detailReturnFocus) { detailReturnFocus = v; },
		get pinnedButlerRecipeId() { return pinnedButlerRecipeId; },
		get searchResults() { return searchResults; },
		set searchResults(v: typeof searchResults) { searchResults = v; },
		set modalReturnFocus(v: typeof modalReturnFocus) { modalReturnFocus = v; },
		get activeCookingBarSession() { return activeCookingBarSession; },
		get cookingSessions() { return cookingSessions; },
		get cookingSteps() { return cookingSteps; },
		get toast() { return statusStore.state.toast; },
		runToastUndo: () => statusStore.runToastUndo(),
		setRecipeDetail(v: any) { recipeDetail = v; },
		setButlerChat(v: any) { butlerChat = v; },
		openRecipeDetail,
		closeRecipeDetail,
		openSavedRecipe,
		resumeCookingSession,
		dismissCookingSession,
		askBasilFromRecipe,
		restorePinnedButlerRecipe,
		openRecipeEditor,
		saveEditedRecipe,
		applyButler,
		openRecipeCookDialog,
		markMealCooked,
		clearHouseholdViewState,
		sessionKeyForRecipe
	});
`,
		'src/routes/+page.svelte'
	);

	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');
	const localStore = makeMemoryStorage();
	const sessionStore = makeMemoryStorage();
	let api: any;

	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({ svelte }),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			DOMException,
			AbortController,
			CSS: { escape: (value: string) => value },
			crypto: { randomUUID: () => 'uuid-cooking-test' },
			localStorage: localStore,
			sessionStorage: sessionStore,
			window: {
				localStorage: localStore,
				sessionStorage: sessionStore,
				matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
				addEventListener() {},
				removeEventListener() {},
				location: { href: 'http://localhost/', pathname: '/', search: '', hash: '' },
				history: { replaceState() {} },
				scrollTo() {}
			},
			document: {
				documentElement: {
					dataset: {},
					classList: { toggle() {}, add() {}, remove() {} },
					style: { setProperty() {} }
				},
				body: { style: {} },
				activeElement: null,
				title: '',
				querySelector: () => null,
				getElementById: () => null,
				addEventListener() {},
				removeEventListener() {}
			},
			navigator: { onLine: true },
			setTimeout,
			clearTimeout,
			queueMicrotask,
			fetch: async () => new Response('{}', { status: 200 }),
			__onCookingPageInit(hooks: any) {
				api = hooks;
			}
		}
	});

	const cleanup = svelteClient.effect_root(() => {
		PageClient({}, { data: {} });
	});

	try {
		assert.ok(api, 'expected +page.svelte hooks');
		const initial = createInitialState();
		const recipe = {
			...structuredClone(initial.recipes[0]),
			servings: 4,
			steps: ['Boil water', 'Cook pasta', 'Toss with sauce', 'Serve']
		};
		initial.recipes[0] = recipe;
		initial.meals = [
			{ id: 'meal-dinner', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
		];
		api.user = { id: 'u1', householdId: 'h1', name: 'Cook', email: 'cook@example.com' };
		api.kitchen = initial;
		api.setButlerChat({ close: async () => {}, reopen: () => {} });

		// 1. Untouched planned meal opens at meal.servings (2)
		api.openRecipeDetail(recipe.id, 2, 'recipe', 'meal-dinner');
		assert.equal(api.selectedMealServings, 2);

		// 2. Scale to 6 servings, check steps 0 and 2, set nutritionMode 'scaled', scrollTop 1080, close
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'scaled',
				tab: 'recipe',
				scrollTop: 1080,
				completedSteps: [0, 2]
			})
		});
		api.closeRecipeDetail();
		assert.equal(api.selected, null);
		assert.ok(
			api.activeCookingBarSession,
			'expected active cooking bar after closing scaled session'
		);
		assert.equal(api.activeCookingBarSession.recipe.id, recipe.id);
		assert.equal(api.activeCookingBarSession.session.customServings, 6);
		assert.deepEqual([...api.activeCookingBarSession.session.completedSteps], [0, 2]);

		// Verify nothing was persisted to localStorage or sessionStorage
		assert.equal(localStore.length, 0);
		assert.equal(sessionStore.length, 0);

		// 3. Reopening planned meal keeps user-scaled servings (6)
		api.openRecipeDetail(recipe.id, 2, 'recipe', 'meal-dinner');
		assert.equal(api.selectedMealServings, 6);
		api.closeRecipeDetail();

		// 4. Resume from bar restores servings, nutritionMode, tab, scrollTop, and completedSteps
		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selected?.id, recipe.id);
		assert.equal(api.selectedMealServings, 6);
		assert.equal(api.selectedDetailNutritionMode, 'scaled');
		assert.equal(api.selectedDetailScrollTop, 1080);
		assert.equal(api.selectedDetailResumeFocusTarget, null);

		// 5. Ask Basil unmounts RecipeDetail and records resumeFocusTarget: 'ask-basil'
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'recipe',
				tab: 'nutrition',
				scrollTop: 1240,
				completedSteps: [0, 2]
			})
		});
		api.askBasilFromRecipe(recipe, 6);
		assert.equal(api.selected, null);
		api.restorePinnedButlerRecipe();
		assert.equal(api.selected?.id, recipe.id);
		assert.equal(api.selectedDetailScrollTop, 1240);
		assert.equal(api.selectedDetailNutritionMode, 'recipe');
		assert.equal(api.selectedDetailTab, 'nutrition');
		assert.equal(api.selectedDetailResumeFocusTarget, 'ask-basil');

		// 6. Editing steps via RecipeEditor reconciles completedSteps onto unchanged step text
		api.openRecipeEditor(api.kitchen.recipes[0]);
		const edited = {
			...JSON.parse(JSON.stringify(api.kitchen.recipes[0])),
			steps: ['Salt water', 'Boil water', 'Cook pasta al dente', 'Toss with sauce', 'Serve']
		};
		const saveResult = api.saveEditedRecipe(edited);
		assert.equal(saveResult.status, 'saved');
		const key = api.sessionKeyForRecipe(recipe.id);
		assert.deepEqual([...api.cookingSteps[key]], [1, 3]);
		assert.deepEqual([...api.cookingSessions[key].completedSteps], [1, 3]);

		// 7. Basil recipe.upsert reconciles steps, and meal.complete clears session + supports Undo
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'recipe',
				tab: 'recipe',
				scrollTop: 500,
				completedSteps: [...api.cookingSteps[key]]
			})
		});
		api.closeRecipeDetail();
		const snap1 = snapshotButlerKitchen(api.kitchen);
		await api.applyButler(
			[
				{
					type: 'recipe.upsert',
					recipe: {
						...JSON.parse(JSON.stringify(api.kitchen.recipes[0])),
						steps: ['Boil water', 'Toss with sauce', 'Serve']
					}
				}
			],
			snap1
		);
		assert.deepEqual([...api.cookingSteps[key]], [0, 1]);

		const snap2 = snapshotButlerKitchen(api.kitchen);
		await api.applyButler(
			[{ type: 'meal.complete', id: 'meal-dinner', deductPantry: false }],
			snap2
		);
		assert.equal(
			api.activeCookingBarSession,
			null,
			'step 7: meal.complete should clear activeCookingBarSession'
		);
		assert.equal(api.cookingSessions[key], undefined);
		assert.equal(api.cookingSteps[key], undefined);

		// Toast Undo restores the cleared cooking session and steps
		assert.equal(api.runToastUndo(), true, 'expected toast Undo after Basil meal.complete');
		assert.ok(api.activeCookingBarSession, 'expected active cooking bar restored on Undo');
		assert.deepEqual([...(api.cookingSteps[key] ?? [])], [0, 1]);

		// 8. markMealCooked clears session and supports Undo
		api.openRecipeCookDialog(api.kitchen.recipes[0], 6);
		await api.markMealCooked();
		assert.equal(api.cookingSessions[key], undefined);
		assert.deepEqual([...(api.cookingSteps[key] ?? [])], []);
		assert.equal(api.runToastUndo(), true, 'expected toast Undo after markMealCooked');
		assert.ok(
			api.cookingSessions[key],
			'expected cooking session restored after markMealCooked Undo'
		);
		assert.deepEqual([...(api.cookingSteps[key] ?? [])], [0, 1]);

		// 9. Dismiss clears session and hides bar; clearHouseholdViewState clears on sign-out
		api.closeRecipeDetail();
		assert.ok(api.activeCookingBarSession);
		api.dismissCookingSession(api.activeCookingBarSession);
		assert.equal(
			api.activeCookingBarSession,
			null,
			'step 9: dismiss should clear activeCookingBarSession'
		);
		// Untouched planned meal now opens at meal.servings (2) again
		api.openRecipeDetail(recipe.id, 2, 'recipe', 'meal-dinner');
		assert.equal(api.selectedMealServings, 2);

		api.clearHouseholdViewState();
		assert.equal(Object.keys(api.cookingSessions).length, 0);
		assert.equal(localStore.length, 0);
		assert.equal(sessionStore.length, 0);

		// 10. Ask Basil without custom servings preserves scrollTop & resumeFocusTarget when Basil deletes the only checked step
		const otherRecipe = {
			...structuredClone(initial.recipes[1]),
			id: 'other-soup',
			title: 'Other Soup',
			servings: 2,
			steps: ['Simmer broth.', 'Serve hot.']
		};
		api.kitchen = {
			...api.kitchen,
			recipes: [recipe, otherRecipe]
		};
		api.openRecipeDetail(recipe.id);
		api.cookingSteps[key] = [0];
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: recipe.servings,
				customServings: undefined,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 840,
				completedSteps: [0]
			})
		});
		api.askBasilFromRecipe(recipe, recipe.servings);
		assert.equal(api.pinnedButlerRecipeId, recipe.id);
		const snapBeforeStepDelete = snapshotButlerKitchen(api.kitchen);
		await api.applyButler(
			[
				{
					type: 'recipe.upsert',
					recipe: {
						...JSON.parse(JSON.stringify(recipe)),
						steps: ['Cook pasta', 'Toss with sauce', 'Serve']
					}
				}
			],
			snapBeforeStepDelete
		);
		const pinnedSession = api.cookingSessions[key] as Record<string, unknown> | undefined;
		assert.ok(
			pinnedSession,
			'pinned Basil session should survive when last checked step is removed'
		);
		assert.equal(pinnedSession.scrollTop, 840);
		assert.equal(pinnedSession.resumeFocusTarget, 'ask-basil');
		api.restorePinnedButlerRecipe();
		assert.equal(api.selected?.id, recipe.id);
		assert.equal(api.selectedDetailScrollTop, 840);
		assert.equal(api.selectedDetailResumeFocusTarget, 'ask-basil');

		// 11. openSavedRecipe snapshots open cooking session, resets/restores detail state, and preserves detailReturnFocus/Dialog
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'scaled',
				tab: 'nutrition',
				scrollTop: 620,
				completedSteps: [1]
			})
		});
		const savedReturnBtn = { focus() {} };
		api.searchResults = [{ title: 'Other Soup', url: 'https://example.com/soup', description: '' }];
		api.modalReturnFocus = savedReturnBtn;
		api.openSavedRecipe(otherRecipe.id, { returnToSearch: true });
		assert.equal(api.selected?.id, otherRecipe.id);
		assert.equal(api.detailReturnFocus, savedReturnBtn);
		assert.equal(api.detailReturnDialog, 'search');
		assert.equal(api.selectedDetailHasCustomServings, false);
		assert.equal(api.selectedDetailNutritionMode, 'serving');
		assert.equal(api.selectedDetailScrollTop, 0);
		assert.equal(api.selectedDetailResumeFocusTarget, null);
		const snapshottedSession = api.cookingSessions[key] as Record<string, unknown> | undefined;
		assert.equal(snapshottedSession?.customServings, 6);
		assert.equal(snapshottedSession?.scrollTop, 620);

		// 12. Basil recipe.open resets detail scroll/focus/nutritionMode cleanly while preserving detailReturnFocus
		api.setRecipeDetail(null);
		api.openRecipeDetail(recipe.id);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'scaled',
				tab: 'nutrition',
				scrollTop: 500,
				completedSteps: [0]
			})
		});
		api.askBasilFromRecipe(recipe, 6);
		api.restorePinnedButlerRecipe();
		assert.equal(api.selectedDetailScrollTop, 500);
		assert.equal(api.selectedDetailResumeFocusTarget, 'ask-basil');
		api.detailReturnFocus = savedReturnBtn;
		const snapBeforeOpen = snapshotButlerKitchen(api.kitchen);
		await api.applyButler([{ type: 'recipe.open', id: otherRecipe.id }], snapBeforeOpen);
		assert.equal(api.selected?.id, otherRecipe.id);
		assert.equal(api.detailReturnFocus, savedReturnBtn);
		assert.equal(api.selectedDetailHasCustomServings, false);
		assert.equal(api.selectedDetailNutritionMode, 'serving');
		assert.equal(api.selectedDetailScrollTop, 0);
		assert.equal(api.selectedDetailResumeFocusTarget, null);

		// 13. Pausing an unscaled scheduled meal preserves planned servings in the resume bar and on Resume
		api.clearHouseholdViewState();
		api.kitchen = {
			...api.kitchen,
			recipes: [recipe, otherRecipe],
			meals: [
				{ id: 'meal-dinner', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
			]
		};
		api.openRecipeDetail(recipe.id, 2, 'recipe', 'meal-dinner');
		assert.equal(api.selectedMealId, 'meal-dinner');
		assert.equal(api.selectedMealServings, 2);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 2,
				customServings: undefined,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 360,
				completedSteps: [0]
			})
		});
		api.closeRecipeDetail();
		assert.ok(api.activeCookingBarSession, 'expected resume bar for unscaled scheduled meal');
		assert.equal(api.activeCookingBarSession.meal?.id, 'meal-dinner');
		assert.equal(api.activeCookingBarSession.meal?.servings, 2);
		assert.equal(
			resolveCookingSessionServings(
				api.activeCookingBarSession.session,
				api.activeCookingBarSession.meal?.servings,
				api.activeCookingBarSession.recipe.servings
			),
			2
		);
		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selected?.id, recipe.id);
		assert.equal(api.selectedMealId, 'meal-dinner');
		assert.equal(api.selectedMealServings, 2);
		assert.equal(api.selectedDetailHasCustomServings, false);
		assert.equal(api.selectedDetailScrollTop, 360);

		// 14. Editing planned meal servings while paused propagates live to the resume bar and Resume
		api.closeRecipeDetail();
		api.kitchen = {
			...api.kitchen,
			meals: [
				{ id: 'meal-dinner', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 3 }
			]
		};
		assert.equal(api.activeCookingBarSession?.meal?.servings, 3);
		assert.equal(
			resolveCookingSessionServings(
				api.activeCookingBarSession.session,
				api.activeCookingBarSession.meal?.servings,
				api.activeCookingBarSession.recipe.servings
			),
			3
		);
		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selected?.id, recipe.id);
		assert.equal(api.selectedMealId, 'meal-dinner');
		assert.equal(api.selectedMealServings, 3);
		assert.equal(api.selectedDetailHasCustomServings, false);
		assert.equal(api.selectedDetailScrollTop, 360);
	} finally {
		cleanup();
	}
});

test('+page.svelte resolves linked meal servings on resume and restores dismissed cooking session via Undo toast', async () => {
	const hookedPageSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onCookingMealUndoInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: typeof kitchen) { kitchen = v; },
		get user() { return user; },
		set user(v: typeof user) { user = v; },
		get selected() { return selected; },
		get selectedMealId() { return selectedMealId; },
		get selectedMealDetail() { return selectedMealDetail; },
		get selectedMealServings() { return selectedMealServings; },
		get selectedDetailHasCustomServings() { return selectedDetailHasCustomServings; },
		get selectedDetailNutritionMode() { return selectedDetailNutritionMode; },
		get selectedDetailScrollTop() { return selectedDetailScrollTop; },
		get selectedDetailTab() { return selectedDetailTab; },
		get activeCookingBarSession() { return activeCookingBarSession; },
		get cookingSessions() { return cookingSessions; },
		get cookingSteps() { return cookingSteps; },
		get toast() { return statusStore.state.toast; },
		runToastUndo: () => statusStore.runToastUndo(),
		setRecipeDetail(v: any) { recipeDetail = v; },
		openRecipeDetail,
		closeRecipeDetail,
		resumeCookingSession,
		dismissCookingSession,
		sessionKeyForRecipe
	});
`,
		'src/routes/+page.svelte'
	);

	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');
	const localStore = makeMemoryStorage();
	const sessionStore = makeMemoryStorage();
	let api: any;

	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({ svelte }),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			DOMException,
			AbortController,
			CSS: { escape: (value: string) => value },
			crypto: { randomUUID: () => 'uuid-cooking-meal-undo' },
			localStorage: localStore,
			sessionStorage: sessionStore,
			window: {
				localStorage: localStore,
				sessionStorage: sessionStore,
				matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
				addEventListener() {},
				removeEventListener() {},
				location: { href: 'http://localhost/', pathname: '/', search: '', hash: '' },
				history: { replaceState() {} },
				scrollTo() {}
			},
			document: {
				documentElement: {
					dataset: {},
					classList: { toggle() {}, add() {}, remove() {} },
					style: { setProperty() {} }
				},
				body: { style: {} },
				activeElement: null,
				title: '',
				querySelector: () => null,
				getElementById: () => null,
				addEventListener() {},
				removeEventListener() {}
			},
			navigator: { onLine: true },
			setTimeout,
			clearTimeout,
			queueMicrotask,
			fetch: async () => new Response('{}', { status: 200 }),
			__onCookingMealUndoInit(hooks: any) {
				api = hooks;
			}
		}
	});

	const cleanup = svelteClient.effect_root(() => {
		PageClient({}, { data: {} });
	});

	try {
		assert.ok(api, 'expected +page.svelte hooks');
		const initial = createInitialState();
		const recipe = {
			...structuredClone(initial.recipes[0]),
			title: 'Lemon Herb Pasta',
			servings: 4,
			steps: ['Boil water', 'Cook pasta', 'Whisk sauce', 'Serve']
		};
		initial.recipes = [recipe];
		initial.meals = [
			{ id: 'meal-dinner', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
		];
		api.user = { id: 'u1', householdId: 'h1', name: 'Cook', email: 'cook@example.com' };
		api.kitchen = initial;
		const key = api.sessionKeyForRecipe(recipe.id);

		// 1. Untouched scheduled meal: check steps without scaling, close, verify bar & resume servings match meal.servings (2)
		api.openRecipeDetail(recipe.id, 2, 'recipe', 'meal-dinner');
		assert.equal(api.selectedMealServings, 2);
		assert.equal(api.selectedMealId, 'meal-dinner');
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 2,
				customServings: undefined,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 320,
				completedSteps: [0, 1]
			})
		});
		api.closeRecipeDetail();
		assert.ok(api.activeCookingBarSession);
		assert.equal(api.activeCookingBarSession.session.customServings, undefined);
		assert.equal(api.activeCookingBarSession.session.mealId, 'meal-dinner');
		assert.equal(api.activeCookingBarSession.meal?.id, 'meal-dinner');
		assert.equal(
			resolveCookingSessionServings(
				api.activeCookingBarSession.session,
				api.activeCookingBarSession.meal?.servings,
				api.activeCookingBarSession.recipe.servings
			),
			2
		);

		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selected?.id, recipe.id);
		assert.equal(api.selectedMealServings, 2);
		assert.equal(api.selectedMealId, 'meal-dinner');
		assert.equal(api.selectedDetailHasCustomServings, false);
		assert.ok(api.selectedMealDetail?.label.includes('2 servings'));
		assert.equal(api.selectedDetailScrollTop, 320);

		// 2. Editing planned servings from 2 -> 3 in Meal Planner updates untouched session bar & resume
		api.closeRecipeDetail();
		api.kitchen = {
			...api.kitchen,
			meals: [{ ...api.kitchen.meals[0], servings: 3 }]
		};
		assert.equal(api.activeCookingBarSession.meal?.servings, 3);
		assert.equal(
			resolveCookingSessionServings(
				api.activeCookingBarSession.session,
				api.activeCookingBarSession.meal?.servings,
				api.activeCookingBarSession.recipe.servings
			),
			3
		);
		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selectedMealServings, 3);
		assert.equal(api.selectedDetailHasCustomServings, false);

		// 3. Scaling servings to 6 sets customServings and takes precedence without mutating meal.servings
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'scaled',
				tab: 'nutrition',
				scrollTop: 740,
				completedSteps: [0, 1]
			})
		});
		api.closeRecipeDetail();
		assert.equal(api.kitchen.meals[0].servings, 3);
		assert.equal(api.activeCookingBarSession.session.customServings, 6);
		assert.equal(
			resolveCookingSessionServings(
				api.activeCookingBarSession.session,
				api.activeCookingBarSession.meal?.servings,
				api.activeCookingBarSession.recipe.servings
			),
			6
		);
		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selectedMealServings, 6);
		assert.equal(api.selectedDetailHasCustomServings, true);
		api.closeRecipeDetail();

		// 4. Dismiss emits an Undo toast and Undo restores the exact session snapshot and cookingSteps
		api.dismissCookingSession(api.activeCookingBarSession);
		assert.equal(api.activeCookingBarSession, null);
		assert.equal(api.cookingSessions[key], undefined);
		assert.equal(api.cookingSteps[key], undefined);
		assert.ok(api.toast, 'expected undo toast after dismissing cooking session');
		assert.ok(
			api.toast.message.includes('Lemon Herb Pasta'),
			`expected toast message to name recipe, got: ${api.toast.message}`
		);
		assert.equal(api.toast.actionLabel, 'Undo');

		assert.equal(api.runToastUndo(), true, 'expected Undo toast action to run');
		assert.ok(api.activeCookingBarSession, 'expected cooking bar restored on Undo');
		const restoredSession = api.cookingSessions[key] as ActiveCookingSession | undefined;
		assert.equal(restoredSession?.customServings, 6);
		assert.equal(restoredSession?.scrollTop, 740);
		assert.equal(restoredSession?.nutritionMode, 'scaled');
		assert.equal(restoredSession?.tab, 'nutrition');
		assert.equal(restoredSession?.mealId, 'meal-dinner');
		assert.deepEqual([...(restoredSession?.completedSteps ?? [])], [0, 1]);
		assert.deepEqual([...(api.cookingSteps[key] ?? [])], [0, 1]);

		// 5. Deleting the scheduled meal falls back to recipe.servings and clears mealId on resume
		api.resumeCookingSession(api.activeCookingBarSession);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 3,
				customServings: undefined,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 120,
				completedSteps: [0]
			})
		});
		api.closeRecipeDetail();
		api.kitchen = { ...api.kitchen, meals: [] };
		assert.equal(api.activeCookingBarSession.meal, null);
		assert.equal(
			resolveCookingSessionServings(
				api.activeCookingBarSession.session,
				api.activeCookingBarSession.meal?.servings,
				api.activeCookingBarSession.recipe.servings
			),
			4
		);
		api.resumeCookingSession(api.activeCookingBarSession);
		assert.equal(api.selectedMealId, null);
		assert.equal(api.selectedMealServings, undefined);
		api.closeRecipeDetail();

		// 6. Undo guard prevents stale restoration after switching households
		api.dismissCookingSession(api.activeCookingBarSession);
		assert.equal(api.activeCookingBarSession, null);
		api.user = { id: 'u1', householdId: 'h2', name: 'Cook', email: 'cook@example.com' };
		api.runToastUndo();
		assert.equal(api.cookingSessions[key], undefined);
		assert.equal(api.cookingSteps[key], undefined);
		assert.equal(api.activeCookingBarSession, null);

		// 7. Undo guard does not overwrite a newer cooking session started for the same recipe
		api.user = { id: 'u1', householdId: 'h1', name: 'Cook', email: 'cook@example.com' };
		api.openRecipeDetail(recipe.id);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 6,
				customServings: 6,
				nutritionMode: 'scaled',
				tab: 'nutrition',
				scrollTop: 500,
				completedSteps: [0, 1]
			})
		});
		api.closeRecipeDetail();
		assert.ok(api.activeCookingBarSession);
		api.dismissCookingSession(api.activeCookingBarSession);
		assert.equal(api.activeCookingBarSession, null);

		// Start a newer cooking session for the same recipe before clicking Undo
		api.openRecipeDetail(recipe.id);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 8,
				customServings: 8,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 150,
				completedSteps: [2, 3]
			})
		});
		api.closeRecipeDetail();
		assert.ok(api.activeCookingBarSession);
		assert.equal(api.runToastUndo(), true, 'expected stale Undo toast action to execute safely');
		const newerSession = api.cookingSessions[key] as ActiveCookingSession | undefined;
		assert.equal(newerSession?.customServings, 8);
		assert.equal(newerSession?.nutritionMode, 'serving');
		assert.equal(newerSession?.tab, 'recipe');
		assert.equal(newerSession?.scrollTop, 150);
		assert.deepEqual([...(newerSession?.completedSteps ?? [])], [2, 3]);
		assert.deepEqual([...(api.cookingSteps[key] ?? [])], [2, 3]);
		assert.equal(api.activeCookingBarSession?.session.customServings, 8);

		// Also verify Undo does not restore while the same recipe is reopened in RecipeDetail
		api.dismissCookingSession(api.activeCookingBarSession);
		assert.equal(api.activeCookingBarSession, null);
		api.openRecipeDetail(recipe.id);
		assert.equal(api.selected?.id, recipe.id);
		api.runToastUndo();
		assert.equal(api.cookingSessions[key], undefined);
		assert.notDeepEqual([...(api.cookingSteps[key] ?? [])], [2, 3]);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 4,
				customServings: undefined,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 0,
				completedSteps: []
			})
		});
		api.closeRecipeDetail();
		assert.equal(api.activeCookingBarSession, null);

		// 8. Undo guard prevents stale restoration after deleting the recipe
		api.openRecipeDetail(recipe.id);
		api.setRecipeDetail({
			getSessionSnapshot: () => ({
				servingCount: 4,
				customServings: undefined,
				nutritionMode: 'serving',
				tab: 'recipe',
				scrollTop: 80,
				completedSteps: [0]
			})
		});
		api.closeRecipeDetail();
		assert.ok(api.activeCookingBarSession);
		api.dismissCookingSession(api.activeCookingBarSession);
		api.kitchen = { ...api.kitchen, recipes: [] };
		api.runToastUndo();
		assert.equal(api.cookingSessions[key], undefined);
		assert.equal(api.cookingSteps[key], undefined);
		assert.equal(api.activeCookingBarSession, null);

		// Verify in-memory rule: nothing persisted to storage
		assert.equal(localStore.length, 0);
		assert.equal(sessionStore.length, 0);
	} finally {
		cleanup();
	}
});

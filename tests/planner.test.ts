import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { compile, parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as plannerMod from '../src/lib/planner.ts';
import {
	calendarDayScrollLeft,
	defaultPlannerShoppingRange,
	resolvePlannerShoppingPreset,
	weekOffsetFromStarts,
	type PlannerRangePreset
} from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Meal, Recipe, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const { MAX_RECIPES } = recipeCollectionMod;

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
	flush: (fn?: () => void) => void;
	untrack: <T>(fn: () => T) => T;
	user_effect: (fn: () => void | (() => void)) => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

// Compile and execute the real planner inside src/routes/+page.svelte rather than a copy of its logic.
const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectPlannerHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts"> in +page.svelte');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script> for instance script');
	const hook = `
	(globalThis as any).__onPlannerInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get runtimeAuthMode() { return runtimeAuthMode; },
		set runtimeAuthMode(value: 'local' | 'oidc' | 'proxy' | 'invalid' | null) { runtimeAuthMode = value; },
		get runtimeLogoutUrl() { return runtimeLogoutUrl; },
		set runtimeLogoutUrl(value: string | null) { runtimeLogoutUrl = value; },
		get authMetadataLoaded() { return authMetadataLoaded; },
		set authMetadataLoaded(value: boolean) { authMetadataLoaded = value; },
		get week() { return week; },
		get weekOffset() { return weekOffset; },
		set weekOffset(value: number) { weekOffset = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get selectedId() { return selectedId; },
		set selectedId(value: string | null) { selectedId = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selectedId = value?.id ?? null; },
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(value: Recipe | null) { editingRecipe = value; },
		get recipeToDelete() { return recipeToDelete; },
		set recipeToDelete(value: Recipe | null) { recipeToDeleteId = value?.id ?? null; },
		get plannedRecipe() { return plannedRecipe; },
		set plannedRecipe(value: Recipe | null) { plannedRecipeId = value?.id ?? null; },
		get detailReturnFocus() { return detailReturnFocus; },
		get editorReturnFocus() { return editorReturnFocus; },
		get modalReturnFocus() { return modalReturnFocus; },
		get deductPantry() { return deductPantry; },
		set deductPantry(value: boolean) { deductPantry = value; },
		get plannedCookMealId() { return plannedCookMealId; },
		get completeTodaysPlan() { return completeTodaysPlan; },
		set completeTodaysPlan(value: boolean) { setCompleteTodaysPlan(value); },
		setCompleteTodaysPlan,
		get cookPlanError() { return cookPlanError; },
		get cookedHistoryLimit() { return cookedHistoryLimit; },
		set cookedHistoryLimit(value: number) { cookedHistoryLimit = value; },
		get recipesById() { return recipesById; },
		get mealsByDateSlot() { return mealsByDateSlot; },
		get completedMeals() { return completedMeals; },
		get renderableCompletedMeals() { return renderableCompletedMeals; },
		get visibleCompletedMeals() { return visibleCompletedMeals; },
		dateKey,
		mealSlotKey,
		formatCompletedDate,
		openRecipeDetail,
		adoptKitchen,
		replaceKitchen,
		editSavedRecipe,
		closeRecipeEditor,
		saveEditedRecipe,
		askDeleteRecipe,
		handleWindowKeydown,
		openRecipePicker,
		choosePickedRecipe,
		planRecipe,
		addMeal,
		closeDialog,
		openCookDialog,
		openRecipeCookDialog,
		markMealCooked,
		showMoreHistory: () => { cookedHistoryLimit += COOKED_HISTORY_PAGE_SIZE; },
		editPlannedMeal,
		saveMealChanges,
		stepWeek,
		showCurrentWeek,
		navigate,
		clearHouseholdViewState,
		recordCalendarScroll,
		setPlannedDraft: (
			date: string,
			slot: string,
			servings: number | null,
			recipeId?: string
		) => {
			mealDate = date;
			mealSlot = slot;
			plannedServings = servings;
			if (recipeId !== undefined) editingMealRecipeId = recipeId;
		},
		get selectedMealServings() { return selectedMealServings; },
		set selectedMealServings(value: number | undefined) { selectedMealServings = value; },
		get selectedDetailTab() { return selectedDetailTab; },
		set selectedDetailTab(value: 'recipe' | 'nutrition') { selectedDetailTab = value; },
		get mealDate() { return mealDate; },
		set mealDate(value: string) { mealDate = value; },
		get mealSlot() { return mealSlot; },
		set mealSlot(value: string) { mealSlot = value; },
		get plannedServings() { return plannedServings; },
		set plannedServings(value: number | null) { plannedServings = value; },
		get editingMealRecipeId() { return editingMealRecipeId; },
		set editingMealRecipeId(value: string) { editingMealRecipeId = value; },
		get pickingForSlot() { return pickingForSlot; },
		set pickingForSlot(value: boolean) { pickingForSlot = value; },
		get editingMealId() { return editingMealId; },
		get formSubmitted() { return formSubmitted; },
		set formSubmitted(value: boolean) { formSubmitted = value; },
		get mealDateError() { return mealDateError; },
		set dialogFormEl(value: HTMLFormElement | undefined) { dialogFormEl = value; },
		set calendarGrid(value: HTMLDivElement | undefined) { calendarGrid = value; },
		setCalendarGridForTest: (value: HTMLDivElement | undefined) => {
			calendarGrid = value;
		},
		getPlannerScrollMapForTest: () => new Map(plannerScrollByWeek),
		getPlannerVisitedForTest: () => plannerVisited,
		get editingShoppingId() { return editingShoppingId; },
		set editingShoppingId(value: string) { editingShoppingId = value; },
		get toastUndo() {
			return statusStore.state.toast?.undo
				? () => {
						statusStore.runToastUndo(statusOwner);
					}
				: null;
		},
		useLeftovers: (meal: Meal) => { meal.leftoverServings = 0; },
		rateRecipe: (recipe: Recipe, rating: number) => {
			recipe.rating = rating;
			kitchen.preferences.ratings = { ...(kitchen.preferences.ratings ?? {}), [recipe.id]: rating };
			kitchen.recipes = [...kitchen.recipes];
		},
		get pendingExport() { return pendingExport; },
		set pendingExport(value: 'kitchen' | 'shopping' | 'pending' | null) { pendingExport = value; },
		get statusOwner() { return statusOwner; },
		notify,
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(value: 'create' | 'edit') { editingRecipeMode = value; },
		get pendingSync() { return pendingSync; },
		set pendingSync(value: boolean) { pendingSync = value; },
		setPendingSyncSnapshot: (localState: AppState | null) => {
			const plainLocal = localState ? (JSON.parse(JSON.stringify(localState)) as AppState) : null;
			kitchenSync = plainLocal
				? ({
						snapshot: () => ({
							userId: user?.id ?? 'u-1',
							householdId: user?.householdId ?? 'h-1',
							local: plainLocal,
							base: createNewUserState(),
							etag: 'etag-1',
							updatedAt: '2026-11-24T12:00:00.000Z'
						}),
						clearContext: () => {},
						quarantined: () => [],
						stage: () => {},
						flush: async () => {}
					} as any)
				: null;
		},
		setApiKey: (value: string) => {
			apiKey = value;
		},
		askButler,
		applyButler,
		openButlerControl,
		confirmPendingExport,
		openNewRecipe,
		logout,
		set deletePassword(value: string) { deletePassword = value; },
		deleteAccount,
		freshKitchen,
		clearEditingBaseline: () => {
			editingRecipeBase = null;
		},
		leaveHousehold,
		refreshAuth,
function createSimpleEventTarget() {
	const listeners = new Map<string, Set<(event?: any) => void>>();
	return {
		addEventListener(type: string, fn: (event?: any) => void) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener(type: string, fn: (event?: any) => void) {
			listeners.get(type)?.delete(fn);
		},
		dispatch(type: string, event?: unknown) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
		}
	};
}

function createMountedPageHarness(options: {
	fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	online?: boolean;
}) {
	const modMap = createModuleMap();
	modMap.svelte = {
		...svelte,
		untrack: svelteClient.untrack,
		onMount: (fn: () => void | (() => void)) => {
			svelteClient.user_effect(() => {
				const cleanup = svelteClient.untrack(fn);
				return typeof cleanup === 'function' ? cleanup : undefined;
			});
		}
	};
	const exports: { default?: any } = {};
	let api!: PlannerHarnessApi;
	let isOnline = options.online ?? true;
	const storageStore = new Map<string, string>();
	const journalWrites: string[] = [];
	const guestWrites: string[] = [];
	const storage = new Proxy(storageStore, {
		get(target, prop) {
			if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
			if (prop === 'setItem')
				return (key: string, value: string) => {
					if (key.startsWith('flavorithm-pending-journal:')) journalWrites.push(value);
					if (key === 'flavorithm-guest-kitchen') guestWrites.push(value);
					target.set(key, value);
				};
			if (prop === 'removeItem') return (key: string) => void target.delete(key);
			if (prop === 'clear') return () => target.clear();
			if (prop === 'length') return target.size;
			if (prop === 'key') return (index: number) => [...target.keys()][index] ?? null;
			if (typeof prop === 'string') return target.get(prop);
			return undefined;
		},
		ownKeys(target) {
			return [...target.keys()];
		},
		getOwnPropertyDescriptor(target, prop) {
			if (typeof prop === 'string' && target.has(prop)) {
				return { enumerable: true, configurable: true, value: target.get(prop) };
			}
			return undefined;
		}
	});
	const winEvents = createSimpleEventTarget();
	const docEvents = createSimpleEventTarget();
	const darkClasses = new Set<string>();
	const documentMock = {
		visibilityState: 'visible',
		documentElement: {
			dataset: {} as Record<string, string>,
			classList: {
				toggle(cls: string, force?: boolean) {
					const shouldHave = force === undefined ? !darkClasses.has(cls) : Boolean(force);
					if (shouldHave) darkClasses.add(cls);
					else darkClasses.delete(cls);
					return shouldHave;
				},
				contains: (cls: string) => darkClasses.has(cls)
			}
		},
		addEventListener: docEvents.addEventListener,
		removeEventListener: docEvents.removeEventListener,
		getElementById: () => null
	};
	const unrefSetInterval = (fn: () => void, ms?: number) => setInterval(fn, ms).unref();
	const windowMock = {
		localStorage: storage,
		location: {
			href: 'http://127.0.0.1:4173/',
			assign: () => {},
			reload: () => {}
		},
		history: {
			replaceState: () => {}
		},
		scrollTo: () => {},
		setTimeout,
		clearTimeout,
		setInterval: unrefSetInterval,
		clearInterval,
		addEventListener: winEvents.addEventListener,
		removeEventListener: winEvents.removeEventListener
	};
	const navigatorMock = {
		get onLine() {
			return isOnline;
		}
	};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected planner dependency ${id}`);
		},
		Date,
		Intl,
		Map,
		Set,
		WeakSet,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		Error,
		TypeError,
		RangeError,
		DOMException,
		AbortController,
		AbortSignal,
		CSS: { escape: (value: string) => value },
		Promise,
		URL,
		Response,
		Request,
		crypto,
		console,
		queueMicrotask,
		setTimeout,
		clearTimeout,
		setInterval: unrefSetInterval,
		clearInterval,
		localStorage: storage,
		navigator: navigatorMock,
		window: windowMock,
		document: documentMock,
		fetch: options.fetch
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPlannerInit = (instance: PlannerHarnessApi) => {
		api = instance;
	};
	statusMod.resetStatus();
	runInNewContext(clientScriptJs, sandbox);
	const disposeEffect = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	const dispose = () => {
		disposeEffect();
		statusMod.resetStatus();
	};
	svelteClient.flush();
	return {
		api,
		storage: storage as unknown as Storage,
		storageStore,
		journalWrites,
		guestWrites,
		documentMock,
		winEvents,
		docEvents,
		setOnline(next: boolean) {
			isOnline = next;
			winEvents.dispatch(next ? 'online' : 'offline');
			svelteClient.flush();
		},
		flush() {
			svelteClient.flush();
		},
		async flushTick() {
			svelteClient.flush();
			await Promise.resolve();
			svelteClient.flush();
		},
		dispose
	};
}

async function flushAsyncTurns(turns = 6) {
	for (let i = 0; i < turns; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		svelteClient.flush();
		await Promise.resolve();
	}
}

test('adoptionToken section watchers skip clean adoptions, preserve same-flush edits, coalesce multi-section completeMeal into one journal write, and coalesce network PUTs', async () => {
	const signedInUser: User = {
		id: 'u-sync',
		name: 'Chef Ada',
		email: 'ada@example.test',
		householdId: 'h-sync'
	};
	const recipe = {
		...makeRecipe('r-1', 'Lemon Chickpea Orzo'),
		image: '',
		servings: 2,
		ingredients: [
			{ name: 'chickpeas', quantity: 1, unit: 'can' },
			{ name: 'orzo', quantity: 2, unit: 'cup' }
		]
	};
	let serverState: AppState = {
		...dataMod.createNewUserState(),
		pantry: [{ id: 'p-1', name: 'chickpeas', quantity: 3, unit: 'can', category: 'Pantry' }],
		recipes: [recipe],
		meals: [
			{
				id: 'm-1',
				date: '2026-11-26',
				slot: 'Dinner',
				recipeId: 'r-1',
				servings: 2
			}
		],
		shopping: [{ id: 's-1', name: 'parsley', quantity: 1, unit: 'bunch', checked: false }]
	};
	let serverEtag = 'etag-1';
	const putPayloads: AppState[] = [];

	const mounted = createMountedPageHarness({
		fetch: async (input, init) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			const method = (init?.method ?? 'GET').toUpperCase();
			if (url.pathname === '/api/auth') {
				return new Response(
					JSON.stringify({
						user: signedInUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.pathname === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: structuredClone(serverState),
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: serverEtag } }
				);
			}
			if (url.pathname === '/api/state' && method === 'PUT') {
				const body = JSON.parse(String(init?.body ?? '{}')) as { state: AppState };
				putPayloads.push(structuredClone(body.state));
				serverState = structuredClone(body.state);
				serverEtag = `etag-${putPayloads.length + 1}`;
				return new Response(JSON.stringify({ state: structuredClone(serverState) }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: serverEtag }
				});
			}
			if (url.pathname === '/api/models') {
				return Response.json({ providers: [] });
			}
			if (url.pathname === '/api/voice') {
				return Response.json({ localAvailable: false });
			}
			return new Response(
				JSON.stringify({ configured: false, mode: 'unavailable', accounts: [] }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});

	try {
		await flushAsyncTurns();
		assert.equal(mounted.api.syncReady, true);
		assert.equal(mounted.api.pendingSync, false);
		assert.equal(
			mounted.journalWrites.length,
			0,
			'initial hydration does not stage a dirty journal'
		);
		assert.equal(putPayloads.length, 0);

		// 1. Adopting a remote household update without subsequent edits marks sections clean and skips staging.
		const remoteUpdate: AppState = {
			...structuredClone(serverState),
			pantry: [{ id: 'p-1', name: 'chickpeas', quantity: 5, unit: 'can', category: 'Pantry' }]
		};
		serverState = structuredClone(remoteUpdate);
		mounted.api.adoptKitchen(remoteUpdate);
		await mounted.flushTick();
		await flushAsyncTurns(2);
		assert.equal(mounted.api.kitchen.pantry[0]?.quantity, 5);
		assert.equal(mounted.api.pendingSync, false);
		assert.equal(
			mounted.journalWrites.length,
			0,
			'remote adoption does not schedule or write a stage'
		);
		assert.equal(putPayloads.length, 0);

		// 2. Genuine edit landing in the EXACT SAME flush as adoptKitchen (before mounted.flush()) is NOT dropped!
		const secondRemoteUpdate: AppState = {
			...structuredClone(serverState),
			pantry: [{ id: 'p-1', name: 'chickpeas', quantity: 6, unit: 'can', category: 'Pantry' }]
		};
		serverState = structuredClone(secondRemoteUpdate);
		mounted.api.adoptKitchen(secondRemoteUpdate);
		// Mutate in place before Svelte flushes the adoption effects!
		mounted.api.kitchen.pantry[0].quantity = 9;
		await mounted.flushTick();
		assert.equal(
			mounted.journalWrites.length,
			1,
			'genuine edit in the same flush as remote adoption is preserved and durably staged'
		);
		assert.equal(
			JSON.parse(mounted.journalWrites[0])?.local?.pantry?.[0]?.quantity,
			9,
			'staged journal holds the post-adoption edit'
		);
		assert.equal(mounted.api.pendingSync, true);

		// 3. Multi-section edit (completeMeal: pantry + meals + shopping) coalesces into ONE sanitize + ONE journal write per tick with zero stale sections.
		mounted.journalWrites.length = 0;
		const mealToCook = mounted.api.kitchen.meals[0];
		assert.ok(mealToCook);
		mounted.api.openCookDialog(mealToCook);
		mounted.api.deductPantry = true;
		await mounted.api.markMealCooked();
		await mounted.flushTick();
		assert.equal(
			mounted.journalWrites.length,
			1,
			'completeMeal touching pantry+meals+shopping writes a single coalesced journal snapshot'
		);
		const cookedSnapshot = JSON.parse(mounted.journalWrites[0])?.local as AppState;
		assert.equal(cookedSnapshot.pantry[0]?.quantity, 8, 'pantry deduction is present in snapshot');
		assert.ok(cookedSnapshot.meals[0]?.completedAt, 'completed meal is present in snapshot');
		assert.equal(
			cookedSnapshot.shopping.some((item) => item.name === 'orzo'),
			false,
			'refreshed weekly shopping list removed completed meal shortage in the same snapshot'
		);
		assert.equal(
			cookedSnapshot.recipes[0]?.id,
			'r-1',
			'unchanged recipes remain intact in getSanitizedKitchen cache'
		);

		// 4. Rapid typing burst writes durably on each tick and coalesces network PUTs into one request.
		mounted.journalWrites.length = 0;
		for (const allergy of ['s', 'se', 'ses', 'sesa', 'sesam', 'sesame']) {
			mounted.api.kitchen.preferences.allergies = allergy;
			await mounted.flushTick();
		}
		assert.equal(
			mounted.journalWrites.length,
			6,
			'every keystroke tick writes durably to the journal'
		);
		assert.equal(putPayloads.length, 0, 'network sync remains coalesced during rapid edits');

		await new Promise((resolve) => setTimeout(resolve, syncMod.DEFAULT_SYNC_COALESCE_MS + 80));
		await flushAsyncTurns();
		assert.equal(putPayloads.length, 1, 'rapid burst coalesces into a single PUT /api/state');
		assert.equal(putPayloads[0]?.pantry[0]?.quantity, 8);
		assert.ok(putPayloads[0]?.meals[0]?.completedAt);
		assert.equal(putPayloads[0]?.preferences.allergies, 'sesame');
		assert.equal(mounted.api.pendingSync, false);

		// 5. Sample cleanup (freshKitchen + Undo) and shared auth hydration (refreshAuth) keep getSanitizedKitchen() fresh.
		const samplePantryItem = structuredClone(dataMod.createInitialState().pantry[0]);
		const stateWithSample: AppState = {
			...structuredClone(serverState),
			pantry: [...structuredClone(serverState.pantry), samplePantryItem]
		};
		serverState = structuredClone(stateWithSample);
		mounted.api.adoptKitchen(stateWithSample);
		await mounted.flushTick();
		mounted.journalWrites.length = 0;

		mounted.api.freshKitchen();
		await mounted.flushTick();
		assert.equal(
			mounted.journalWrites.length,
			1,
			'freshKitchen sample cleanup stages a single sanitized snapshot'
		);
		const resetSnapshot = JSON.parse(mounted.journalWrites[0])?.local as AppState;
		assert.equal(
			resetSnapshot.pantry.some((item) => item.id === samplePantryItem.id),
			false,
			'sample pantry item removed in staged snapshot'
		);
		assert.equal(resetSnapshot.pantry[0]?.id, 'p-1', 'user pantry item preserved');

		mounted.api.runToastAction();
		await mounted.flushTick();
		assert.equal(
			mounted.api.pendingSync,
			false,
			'Undo restore runs stage(restored), retiring the reverted journal entry back to baseline'
		);
		assert.equal(
			mounted.api.kitchen.pantry.some((item) => item.id === samplePantryItem.id),
			true,
			'Undo restored sample pantry item'
		);

		// Re-hydrating via refreshAuth cancels/flushes cleanly without stale cached sections leaking into the next edit.
		serverState = {
			...dataMod.createNewUserState(),
			pantry: [{ id: 'p-auth', name: 'tahini', quantity: 2, unit: 'jar', category: 'Pantry' }],
			recipes: [recipe]
		};
		serverEtag = 'etag-refresh';
		mounted.api.adoptKitchen(serverState);
		await mounted.api.refreshAuth();
		await mounted.flushTick();
		mounted.journalWrites.length = 0;
		mounted.api.kitchen.shopping.push({
			id: 's-after-refresh',
			name: 'sumac',
			quantity: 1,
			unit: 'jar',
			checked: false
		});
		await mounted.flushTick();
		assert.equal(mounted.journalWrites.length, 1);
		const postRefreshSnapshot = JSON.parse(mounted.journalWrites[0])?.local as AppState;
		assert.equal(
			postRefreshSnapshot.pantry[0]?.id,
			'p-auth',
			'sanitized cache reflects newly hydrated pantry rather than pre-refresh state'
		);
		assert.equal(postRefreshSnapshot.shopping.at(-1)?.id, 's-after-refresh');
	} finally {
		mounted.dispose();
	}
});

test('guest edits in the initial window before /api/auth resolves persist both for guests and before local signed-in adoption', async () => {
	// Case A: /api/auth resolves with user: null (guest).
	let resolveGuestAuth!: (response: Response) => void;
	const guestAuthPromise = new Promise<Response>((resolve) => {
		resolveGuestAuth = resolve;
	});
	const guestHarness = createMountedPageHarness({
		fetch: async (input) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			if (url.pathname === '/api/auth') return guestAuthPromise;
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});
	try {
		guestHarness.api.kitchen.preferences.allergies = 'tree nuts';
		guestHarness.flush();
		assert.equal(
			guestHarness.guestWrites.length,
			0,
			'waits for /api/auth before writing guest key'
		);

		resolveGuestAuth(
			new Response(
				JSON.stringify({
					user: null,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		await flushAsyncTurns();
		assert.equal(guestHarness.guestWrites.length, 1);
		assert.equal(
			JSON.parse(guestHarness.storageStore.get('flavorithm-guest-kitchen') || 'null')?.preferences
				.allergies,
			'tree nuts'
		);
	} finally {
		guestHarness.dispose();
	}

	// Case B: /api/auth resolves with a signed-in local user; pre-auth guest edit is flushed before cancel().
	const returningUser: User = {
		id: 'u-local',
		name: 'Chef Sam',
		email: 'sam@example.test',
		householdId: 'h-local'
	};
	let resolveReturningAuth!: (response: Response) => void;
	const returningAuthPromise = new Promise<Response>((resolve) => {
		resolveReturningAuth = resolve;
	});
	const switchHarness = createMountedPageHarness({
		fetch: async (input) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			if (url.pathname === '/api/auth') return returningAuthPromise;
			if (url.pathname === '/api/state') {
				return new Response(
					JSON.stringify({
						state: dataMod.createNewUserState(),
						userId: returningUser.id,
						householdId: returningUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: 'v1' } }
				);
			}
			if (url.pathname === '/api/models') {
				return Response.json({ providers: [] });
			}
			if (url.pathname === '/api/voice') {
				return Response.json({ localAvailable: false });
			}
			return new Response(
				JSON.stringify({ configured: false, mode: 'unavailable', accounts: [] }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});
	try {
		switchHarness.api.kitchen.preferences.allergies = 'cashews';
		switchHarness.flush();
		assert.equal(switchHarness.guestWrites.length, 0);

		resolveReturningAuth(
			new Response(
				JSON.stringify({
					user: returningUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		await flushAsyncTurns();
		assert.equal(
			JSON.parse(switchHarness.storageStore.get('flavorithm-guest-kitchen') || 'null')?.preferences
				.allergies,
			'cashews',
			'guest edit made before /api/auth resolved is flushed before switching to signed-in user'
		);
	} finally {
		switchHarness.dispose();
	}
});

test('reconnect sync runs and uploads offline-staged edits when window online fires', async () => {
	const signedInUser: User = {
		id: 'u-reconnect',
		name: 'Chef Lin',
		email: 'lin@example.test',
		householdId: 'h-reconnect'
	};
	let serverState = dataMod.createNewUserState();
	let serverEtag = 'etag-1';
	const putStates: AppState[] = [];

	const mounted = createMountedPageHarness({
		fetch: async (input, init) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			const method = (init?.method ?? 'GET').toUpperCase();
			if (url.pathname === '/api/auth') {
				return new Response(
					JSON.stringify({
						user: signedInUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.pathname === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: structuredClone(serverState),
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: serverEtag } }
				);
			}
			if (url.pathname === '/api/state' && method === 'PUT') {
				const body = JSON.parse(String(init?.body ?? '{}')) as { state: AppState };
				putStates.push(structuredClone(body.state));
				serverState = structuredClone(body.state);
				serverEtag = 'etag-2';
				return new Response(JSON.stringify({ state: structuredClone(serverState) }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: serverEtag }
				});
			}
			if (url.pathname === '/api/models') {
				return Response.json({ providers: [] });
			}
			if (url.pathname === '/api/voice') {
				return Response.json({ localAvailable: false });
			}
			return new Response(
				JSON.stringify({ configured: false, mode: 'unavailable', accounts: [] }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});

	try {
		await flushAsyncTurns();
		assert.equal(mounted.api.syncReady, true);

		mounted.setOnline(false);
		assert.equal(mounted.api.online, false);

		mounted.api.kitchen.shopping.push({
			id: 'offline-lemons',
			name: 'Meyer lemons',
			quantity: 4,
			unit: 'piece',
			checked: false
		});
		await mounted.flushTick();
		assert.equal(mounted.api.pendingSync, true);
		assert.equal(mounted.journalWrites.length, 1);

		await new Promise((resolve) => setTimeout(resolve, syncMod.DEFAULT_SYNC_COALESCE_MS + 60));
		assert.equal(putStates.length, 0, 'no PUT attempted while offline');

		mounted.setOnline(true);
		await flushAsyncTurns(10);
		assert.equal(
			putStates.length,
			1,
			'reconnectKitchen syncs pending journal immediately on online'
		);
		assert.equal(putStates[0]?.shopping[0]?.id, 'offline-lemons');
		assert.equal(mounted.api.pendingSync, false);
	} finally {
		mounted.dispose();
	}
	});

test('saveEditedRecipe refuses to downgrade to a 2-way merge when editingRecipeBase is null', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const saved = { ...makeRecipe('r-editor', 'Original Title'), saved: true };
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [saved] };

		api.editSavedRecipe(saved);
		api.clearEditingBaseline();

		const draft = { ...saved, title: 'Edited Title' };
		const result = api.saveEditedRecipe(draft);
		assert.equal(result.status, 'error');
		assert.match(result.error ?? '', /original recipe baseline/i);
		assert.equal(api.kitchen.recipes[0].title, 'Original Title');

		// Unsaved recipes opened via openRecipeEditor save cleanly and refresh scheduled weekly shopping:
		const unsaved = {
			...makeRecipe('r-unsaved', 'Draft Stew'),
			saved: false,
			servings: 2,
			ingredients: [{ name: 'carrot', quantity: 2, unit: 'each' }]
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [unsaved],
			meals: [
				{
					id: 'm-unsaved',
					date: '2026-11-24',
					slot: 'Dinner',
					recipeId: unsaved.id,
					servings: 2
				}
			]
		};
		api.openRecipeEditor(unsaved);
		const savedResult = api.saveEditedRecipe({
			...unsaved,
			title: 'Saved Stew',
			ingredients: [{ name: 'carrot', quantity: 5, unit: 'each' }]
		});
		assert.equal(savedResult.status, 'saved');
		assert.equal(api.kitchen.recipes[0].saved, true);
		assert.equal(api.kitchen.recipes[0].title, 'Saved Stew');
		assert.equal(
			api.kitchen.shopping.find((item) => item.sourceKey === 'week:2026-11-23')?.quantity,
			5
		);
	} finally {
		harness.dispose();
	}
});

test('markMealCooked leaves pantry untouched by default and ignores meals completed concurrently', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = {
			...makeRecipe('r-pantry-guard', 'Garlic Pasta'),
			servings: 2,
			ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }]
		};
		const meal: Meal = {
			id: 'meal-guard',
			date: '2026-11-23',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'p-spaghetti', name: 'spaghetti', quantity: 500, unit: 'g', category: 'Grains' }
			],
			recipes: [recipe],
			meals: [meal]
		};

		api.openCookDialog(meal);
		assert.equal(api.deductPantry, false);
		await api.markMealCooked();

		assert.ok(api.kitchen.meals[0].completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 500);

		// Simulate opening the dialog before a peer household member completes the meal with leftovers:
		const secondMeal: Meal = {
			id: 'meal-concurrent',
			date: '2026-11-24',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		};
		api.kitchen = {
			...api.kitchen,
			meals: [secondMeal]
		};
		api.openCookDialog(secondMeal);
		const peerCompletedAt = '2026-11-24T18:00:00.000Z';
		api.kitchen = {
			...api.kitchen,
			pantry: [
				{ id: 'p-spaghetti', name: 'spaghetti', quantity: 300, unit: 'g', category: 'Grains' }
			],
			meals: [{ ...secondMeal, completedAt: peerCompletedAt, leftoverServings: 1 }]
		};

		await api.markMealCooked();
		assert.equal(api.kitchen.meals[0].completedAt, peerCompletedAt);
		assert.equal(api.kitchen.meals[0].leftoverServings, 1);
		assert.equal(api.kitchen.pantry[0].quantity, 300);
	} finally {
		harness.dispose();
	}
});

test('addMeal and saveMealChanges reject malformed calendar dates in the planner shell', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-strict-date', 'Roasted Carrots');
		api.stepWeek(1);
		const futureMonday = api.dateKey(api.week[0]);
		const futureTuesday = api.dateKey(api.week[1]);
		const impossibleFutureDate = `${Number(futureMonday.slice(0, 4)) + 1}-02-30`;
		api.showCurrentWeek();
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [recipe], meals: [] };

		api.planRecipe(recipe, 2);
		svelteClient.flush();
		api.setPlannedDraft(impossibleFutureDate, 'Dinner', 2);
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.match(api.mealDateError, /valid calendar date/i);

		api.setPlannedDraft(futureMonday, 'Dinner', 2);
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 1);

		api.editPlannedMeal(api.kitchen.meals[0]);
		svelteClient.flush();
		api.setPlannedDraft(` ${futureTuesday} `, 'Dinner', 4);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].date, futureMonday);
		assert.equal(api.kitchen.meals[0].servings, 2);
		assert.match(api.mealDateError, /valid calendar date/i);
	} finally {
		harness.dispose();
	}
});

test('Butler sign-out modal, export confirmation modal, and undo-toast presence render accurately in +page.svelte', () => {
	// 1. Sign-out modal for signed-in local user
	const signedInSignOut = renderPlannerHtml((planner) => {
		planner.user = {
			id: 'u-local',
			name: 'Alex',
			email: 'alex@example.test',
			householdId: 'h-local'
		};
		planner.runtimeAuthMode = 'local';
		planner.applyButler([{ type: 'ui', action: 'sign-out' }], JSON.stringify(planner.kitchen));
	});
	assert.equal(signedInSignOut.api.modal, 'signOut');
	assert.equal(signedInSignOut.api.toastUndo, null);
	assert.match(signedInSignOut.html, /Sign out of your kitchen\?/);
	assert.match(signedInSignOut.html, />Stay signed in<\/button>/);
	assert.match(signedInSignOut.html, /Sign out<\/button>/);
	assert.doesNotMatch(signedInSignOut.html, />Undo<\/button>/);

	// 2. Sign-out modal for managed proxy user without logout URL and signed-out guest
	const proxySignOut = renderPlannerHtml((planner) => {
		planner.user = {
			id: 'u-proxy',
			name: 'Pat',
			email: 'pat@example.test',
			householdId: 'h-proxy'
		};
		planner.runtimeAuthMode = 'proxy';
		planner.runtimeLogoutUrl = null;
		planner.modal = 'signOut';
	});
	assert.match(proxySignOut.html, /Sign-out is managed by your organization's access proxy\./);

	const guestSignOut = renderPlannerHtml((planner) => {
		planner.user = null;
		planner.modal = 'signOut';
	});
	assert.match(guestSignOut.html, /You are already signed out on this device\./);

	// 3. Export modal across shopping, kitchen, and pending (disabled vs enabled)
	const shoppingExport = renderPlannerHtml((planner) => {
		planner.kitchen.shopping = [
			{ id: 's-1', name: 'Lemons', quantity: 3, unit: 'each', checked: false }
		];
		planner.applyButler(
			[{ type: 'ui', action: 'export-shopping' }],
			JSON.stringify(planner.kitchen)
		);
	});
	assert.equal(shoppingExport.api.modal, 'export');
	assert.equal(shoppingExport.api.pendingExport, 'shopping');
	assert.equal(shoppingExport.api.toastUndo, null);
	assert.match(shoppingExport.html, /Export shopping list\?/);
	assert.match(shoppingExport.html, /flavorithm-shopping\.txt/);
	assert.doesNotMatch(shoppingExport.html, />Undo<\/button>/);

	const kitchenExport = renderPlannerHtml((planner) => {
		planner.applyButler(
			[{ type: 'ui', action: 'export-kitchen' }],
			JSON.stringify(planner.kitchen)
		);
	});
	assert.equal(kitchenExport.api.modal, 'export');
	assert.equal(kitchenExport.api.pendingExport, 'kitchen');
	assert.match(kitchenExport.html, /Export kitchen data\?/);
	assert.match(kitchenExport.html, /flavorithm-kitchen\.json/);

	const emptyPendingExport = renderPlannerHtml((planner) => {
		planner.pendingSync = false;
		planner.applyButler(
			[{ type: 'ui', action: 'export-pending' }],
			JSON.stringify(planner.kitchen)
		);
	});
	assert.match(
		emptyPendingExport.html,
		/There are no unsynced pending changes to export right now\./
	);
	const emptyPendingDialog = emptyPendingExport.html.slice(
		emptyPendingExport.html.indexOf('aria-label="Export data"')
	);
	assert.equal(emptyPendingDialog.includes('<button class="primary" disabled'), true);
	assert.equal(emptyPendingDialog.includes('Export pending changes</button>'), true);

	const activePendingExport = renderPlannerHtml((planner) => {
		planner.pendingSync = true;
		planner.applyButler(
			[{ type: 'ui', action: 'export-pending' }],
			JSON.stringify(planner.kitchen)
		);
	});
	assert.match(activePendingExport.html, /flavorithm-kitchen\.json/);
	const activePendingDialog = activePendingExport.html.slice(
		activePendingExport.html.indexOf('aria-label="Export data"')
	);
	assert.equal(activePendingDialog.includes('<button class="primary" disabled'), false);
	assert.equal(activePendingDialog.includes('Export pending changes</button>'), true);

	const snapshotPendingExport = renderPlannerHtml((planner) => {
		planner.pendingSync = false;
		planner.setPendingSyncSnapshot(planner.kitchen);
		planner.applyButler(
			[{ type: 'ui', action: 'export-pending' }],
			JSON.stringify(planner.kitchen)
		);
	});
	const snapshotPendingDialog = snapshotPendingExport.html.slice(
		snapshotPendingExport.html.indexOf('aria-label="Export data"')
	);
	assert.equal(snapshotPendingDialog.includes('<button class="primary" disabled'), false);
	assert.equal(snapshotPendingDialog.includes('Export pending changes</button>'), true);

	// 4. Undo-toast presence: mutation shows Undo button, navigation omits Undo button
	const mutationRender = renderPlannerHtml((planner) => {
		planner.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: { id: 'p-salt', name: 'Kosher salt', quantity: 1, unit: 'box', category: 'Spices' }
				}
			],
			JSON.stringify(planner.kitchen)
		);
	});
	assert.equal(typeof mutationRender.api.toastUndo, 'function');
	assert.match(mutationRender.html, /Basil’s changes applied\./);
	assert.match(mutationRender.html, />Undo<\/button>/);

	const navRender = renderPlannerHtml((planner) => {
		planner.applyButler([{ type: 'navigate', page: 'shopping' }], JSON.stringify(planner.kitchen));
	});
	assert.equal(navRender.api.toastUndo, null);
	assert.match(navRender.html, /Opened in your kitchen\./);
	assert.doesNotMatch(navRender.html, />Undo<\/button>/);
	statusMod.resetStatus();
});

test('applyButler gates sign-out and confirmPendingExport downloads and preserves create-mode recipe drafts on undo', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, downloads } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('r-existing', 'Existing Soup')],
			shopping: [{ id: 'shop-milk', name: 'Milk', quantity: 2, unit: 'L', checked: false }]
		};
		api.user = {
			id: 'u-1',
			name: 'Alex',
			email: 'alex@example.test',
			householdId: 'h-1'
		};

		// Sign-out UI command opens confirmation modal without ending the session or offering Undo.
		api.applyButler([{ type: 'ui', action: 'sign-out' }], JSON.stringify(api.kitchen));
		assert.equal(api.modal, 'signOut');
		assert.equal(api.user?.id, 'u-1');
		assert.equal(api.toast, 'Confirm this action to continue.');
		assert.equal(api.toastUndo, null);
		api.closeDialog();
		assert.equal(api.modal, '');

		// Export shopping opens confirmation modal without downloading until confirmPendingExport runs.
		api.applyButler([{ type: 'ui', action: 'export-shopping' }], JSON.stringify(api.kitchen));
		assert.equal(api.modal, 'export');
		assert.equal(api.pendingExport, 'shopping');
		assert.equal(downloads.length, 0);
		await api.confirmPendingExport();
		assert.equal(api.modal, '');
		assert.equal(api.pendingExport, null);
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-shopping.txt');
		assert.match(downloads[0].content, /☐ 2 L Milk/);

		// Export kitchen fetches /api/export only upon confirmation.
		api.applyButler([{ type: 'ui', action: 'export-kitchen' }], JSON.stringify(api.kitchen));
		assert.equal(api.modal, 'export');
		assert.equal(api.pendingExport, 'kitchen');
		assert.equal(downloads.length, 1);
		await api.confirmPendingExport();
		assert.equal(downloads.length, 2);
		assert.equal(downloads[1].filename, 'flavorithm-kitchen.json');
		assert.equal(JSON.parse(downloads[1].content).source, 'account');

		// Export pending downloads staged local state when present, and notifies when absent.
		api.setPendingSyncSnapshot(api.kitchen);
		api.applyButler([{ type: 'ui', action: 'export-pending' }], JSON.stringify(api.kitchen));
		await api.confirmPendingExport();
		assert.equal(downloads.length, 3);
		assert.equal(downloads[2].filename, 'flavorithm-kitchen.json');
		assert.equal(JSON.parse(downloads[2].content).hasPendingChanges, true);

		api.setPendingSyncSnapshot(null);
		api.pendingSync = false;
		api.pendingExport = 'pending';
		await api.confirmPendingExport();
		assert.equal(downloads.length, 3);
		assert.equal(api.toast, 'There are no pending changes to export.');

		// Open a create-mode recipe editor draft, edit its title, apply an unrelated Basil mutation, and undo.
		api.openNewRecipe();
		assert.equal(api.editingRecipeMode, 'create');
		assert.ok(api.editingRecipe);
		const draftId = api.editingRecipe.id;
		api.editingRecipe.title = 'My Unsaved Focaccia Draft';

		api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-rosemary',
						name: 'Rosemary',
						quantity: 2,
						unit: 'sprigs',
						category: 'Produce'
					}
				}
			],
			JSON.stringify(api.kitchen)
		);
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.editingRecipeMode, 'create');
		assert.equal(api.editingRecipe?.id, draftId);
		assert.equal(api.editingRecipe?.title, 'My Unsaved Focaccia Draft');

		// Conversely, undoing a compound recipe upsert + open closes the newly created recipe view.
		const createdRecipe = { ...makeRecipe('r-basil-new', 'Basil Risotto'), image: '' };
		api.applyButler(
			[
				{ type: 'recipe.upsert', recipe: createdRecipe },
				{ type: 'recipe.open', id: createdRecipe.id, mode: 'edit' }
			],
			JSON.stringify(api.kitchen)
		);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.editingRecipe?.id, createdRecipe.id);
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(
			api.kitchen.recipes.some((item) => item.id === createdRecipe.id),
			false
		);
		assert.equal(api.editingRecipe, null);

		// Verify createButlerChat + askButler controller integration preserves droppedCommands warnings,
		// frozen details, and split [User applied]/[User opened] paired history.
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.setApiKey('sk-test-key');

		let chatDraft = '';
		let chatMessages: butlerChatMod.ButlerChatMessage[] = [];
		let chatDrafts: Recipe[] = [];
		let chatBusy = false;
		let chatError = '';
		let chatFailedPrompt = '';
		const controller = butlerChatMod.createButlerChat({
			getKitchen: () => JSON.parse(JSON.stringify(api.kitchen)) as AppState,
			getOwner: () => `${api.user?.id ?? ''}:${api.user?.householdId ?? ''}`,
			isWorking: () => chatBusy,
			getDraft: () => chatDraft,
			setDraft: (value) => {
				chatDraft = value;
			},
			getMessages: () => chatMessages,
			setMessages: (value) => {
				chatMessages = value;
			},
			getRecipeDrafts: () => chatDrafts,
			setRecipeDrafts: (value) => {
				chatDrafts = value;
			},
			setBusy: (value) => {
				chatBusy = value;
			},
			setError: (value) => {
				chatError = value;
			},
			getFailedPrompt: () => chatFailedPrompt,
			setFailedPrompt: (value) => {
				chatFailedPrompt = value;
			},
			request: (prompt, history, signal, recipeDrafts) =>
				api.askButler(prompt, history, signal, recipeDrafts)
		});

		harness.setAiResponse({
			reply: 'Added thyme and prepared your shopping export.',
			commands: [
				{
					type: 'pantry.upsert',
					item: { id: 'p-thyme', name: 'Thyme', quantity: 1, unit: 'bunch', category: 'Produce' }
				},
				{ type: 'ui', action: 'export-shopping' }
			],
			droppedCommands: 1
		});
		chatDraft = 'Add thyme and export shopping';
		await controller.send();
		assert.equal(chatError, '');
		assert.equal(chatMessages.length, 2);
		assert.equal(chatMessages[1].warning, '1 invalid action was omitted from this reply.');
		assert.equal(chatMessages[1].actions?.length, 2);

		const firstCard = chatMessages[1].actions![0];
		const secondCard = chatMessages[1].actions![1];
		chatMessages[1].snapshot = api.applyButler(firstCard.commands, chatMessages[1].snapshot!);
		firstCard.status = 'applied';
		chatMessages[1].snapshot = api.applyButler(secondCard.commands, chatMessages[1].snapshot!);
		secondCard.status = 'applied';
		api.closeDialog();

		harness.setAiResponse({ reply: 'All set.', commands: [] });
		chatDraft = 'Follow up';
		await controller.send();
		const secondPayload = harness.aiRequests.at(-1) as {
			messages: butlerChatMod.ButlerTurn[];
		};
		assert.deepEqual(secondPayload.messages, [
			{ role: 'user', content: 'Add thyme and export shopping' },
			{
				role: 'assistant',
				content:
					'Added thyme and prepared your shopping export.\n\n[User applied: Thyme]\n[User opened: Export shopping list]'
			},
			{ role: 'user', content: 'Follow up' }
		]);
		controller.destroy();
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('applyButler scopes undo to command mutations across navigation-only and mutating+navigation actions with active inline drafts', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('r-soup', 'Tomato Soup')],
			pantry: [{ id: 'p-milk', name: 'Milk', quantity: 1, unit: 'L', category: 'Dairy' }],
			shopping: [{ id: 's-eggs', name: 'Eggs', quantity: 6, unit: 'each', checked: false }]
		};

		// 1. Navigation-only action with an active pantry draft commits the draft without offering Undo.
		api.page = 'pantry';
		const navPantrySnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('4');
		assert.equal(api.kitchen.pantry[0].quantity, 1);

		const afterPantryNavSnapshot = api.applyButler(
			[{ type: 'navigate', page: 'planner' }],
			navPantrySnapshot
		);
		assert.equal(api.page, 'planner');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 4);
		assert.equal(api.toast, 'Opened in your kitchen.');
		assert.equal(api.toastUndo, null);
		assert.equal(afterPantryNavSnapshot, JSON.stringify(api.kitchen));

		// 2. Navigation-only action with an active shopping draft commits the draft without offering Undo.
		api.page = 'shopping';
		const navShoppingSnapshot = JSON.stringify(api.kitchen);
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(12);
		assert.equal(api.kitchen.shopping[0].quantity, 6);

		api.applyButler([{ type: 'navigate', page: 'pantry' }], navShoppingSnapshot);
		assert.equal(api.page, 'pantry');
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping[0].quantity, 12);
		assert.equal(api.toast, 'Opened in your kitchen.');
		assert.equal(api.toastUndo, null);

		// 3. Mutating action followed by navigation with an active pantry draft commits the draft,
		// offers Undo for Basil's command mutation, and Undo preserves the user's inline pantry commit.
		api.page = 'pantry';
		const mutateWithPantryDraftSnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('6');
		assert.equal(api.kitchen.pantry[0].quantity, 4);

		api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-garlic',
						name: 'Garlic',
						quantity: 5,
						unit: 'cloves',
						category: 'Produce'
					}
				},
				{ type: 'navigate', page: 'planner' }
			],
			mutateWithPantryDraftSnapshot
		);
		assert.equal(api.page, 'planner');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 6);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-garlic')?.quantity, 5);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'p-garlic'),
			false
		);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 6);

		// 4. Mutating action followed by navigation with an active shopping draft commits the draft,
		// offers Undo for Basil's command mutation, and Undo preserves the user's inline shopping commit.
		api.page = 'shopping';
		const mutateWithShoppingDraftSnapshot = JSON.stringify(api.kitchen);
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(18);
		assert.equal(api.kitchen.shopping[0].quantity, 12);

		api.applyButler(
			[
				{
					type: 'shopping.upsert',
					item: { id: 's-lemons', name: 'Lemons', quantity: 4, unit: 'each', checked: false }
				},
				{ type: 'navigate', page: 'discover' }
			],
			mutateWithShoppingDraftSnapshot
		);
		assert.equal(api.page, 'discover');
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-eggs')?.quantity, 18);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-lemons')?.quantity, 4);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 's-lemons'),
			false
		);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-eggs')?.quantity, 18);

		// 5. Sequential mutating card followed by navigation card with an active pantry draft
		// commits the draft on navigation without turning the navigation card into an Undo toast.
		api.page = 'pantry';
		const seqInitialSnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('9');
		const afterMutateCardSnapshot = api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-thyme',
						name: 'Thyme',
						quantity: 2,
						unit: 'sprigs',
						category: 'Produce'
					}
				}
			],
			seqInitialSnapshot
		);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');
		assert.equal((api.pantryDraft as workflowsMod.PantryDraft | null)?.id, 'p-milk');

		api.applyButler([{ type: 'navigate', page: 'planner' }], afterMutateCardSnapshot);
		assert.equal(api.page, 'planner');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.toast, 'Opened in your kitchen.');
		assert.equal(api.toastUndo, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 9);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-thyme')?.quantity, 2);

		// 6. When Basil's command directly mutates the item open in pantryDraft followed by navigate,
		// the stale draft does not clobber Basil's command and Undo restores the pre-command quantity.
		api.page = 'pantry';
		const sameRowSnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry.find((item) => item.id === 'p-milk')!);
		assert.equal((api.pantryDraft as workflowsMod.PantryDraft | null)?.quantity, 9);

		api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: { id: 'p-milk', name: 'Milk', quantity: 3, unit: 'L', category: 'Dairy' }
				},
				{ type: 'navigate', page: 'planner' }
			],
			sameRowSnapshot
		);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 3);
		assert.equal(typeof api.toastUndo, 'function');
		api.toastUndo!();
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 9);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('page notify scopes undo toasts to userId:householdId and suppresses undo across account, household, logout, and deleteAccount changes', async () => {
	statusMod.resetStatus();
	const currentToast = () => statusMod.statusStore.state.toast;
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.user = {
			id: 'u-alpha',
			name: 'Alpha',
			email: 'alpha@example.test',
			householdId: 'house-1'
		};
		svelteClient.flush();
		assert.equal(api.statusOwner, 'u-alpha:house-1');

		let alphaUndoCalls = 0;
		api.notify(
			'Device storage is full. Export your kitchen before leaving.',
			() => {
				alphaUndoCalls += 1;
			},
			'Export now'
		);
		assert.equal(currentToast()?.owner, 'u-alpha:house-1');
		assert.equal(api.toastActionLabel, 'Export now');

		// Household change clears/hides the previous household toast and blocks old undo callbacks.
		api.user = {
			...api.user,
			householdId: 'house-2'
		};
		svelteClient.flush();
		assert.equal(api.statusOwner, 'u-alpha:house-2');
		assert.equal(currentToast(), null);
		assert.equal(api.toastActionLabel, 'Undo');
		assert.equal(statusMod.runToastUndo('u-alpha:house-1'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(alphaUndoCalls, 0);

		// Account switch clears/hides the previous account toast and blocks old undo callbacks.
		let house2UndoCalls = 0;
		api.notify('Removed tomatoes', () => {
			house2UndoCalls += 1;
		});
		assert.equal(currentToast()?.owner, 'u-alpha:house-2');

		api.user = {
			id: 'u-beta',
			name: 'Beta',
			email: 'beta@example.test',
			householdId: 'house-2'
		};
		svelteClient.flush();
		assert.equal(api.statusOwner, 'u-beta:house-2');
		assert.equal(currentToast(), null);
		assert.equal(statusMod.runToastUndo('u-alpha:house-2'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(house2UndoCalls, 0);

		// Logout clears untimed undo toast and blocks old undo callbacks.
		let betaUndoCalls = 0;
		api.notify('Removed olive oil', () => {
			betaUndoCalls += 1;
		});
		assert.equal(currentToast()?.owner, 'u-beta:house-2');
		await api.logout();
		svelteClient.flush();
		assert.equal(api.statusOwner, 'guest:');
		assert.equal(currentToast()?.undo ?? null, null);
		assert.equal(statusMod.runToastUndo('u-beta:house-2'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(betaUndoCalls, 0);

		// deleteAccount clears untimed undo toast and blocks old undo callbacks.
		api.user = {
			id: 'u-gamma',
			name: 'Gamma',
			email: 'gamma@example.test',
			householdId: 'house-3'
		};
		svelteClient.flush();
		api.deletePassword = 'valid-delete-password';
		let gammaUndoCalls = 0;
		api.notify('Removed garlic', () => {
			gammaUndoCalls += 1;
		});
		assert.equal(currentToast()?.owner, 'u-gamma:house-3');
		await api.deleteAccount({ preventDefault: () => {} } as SubmitEvent);
		svelteClient.flush();
		assert.equal(api.statusOwner, 'guest:');
		assert.equal(currentToast()?.undo ?? null, null);
		assert.equal(statusMod.runToastUndo('u-gamma:house-3'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(gammaUndoCalls, 0);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('closeRecipeDetail and closeRecipeEditor isolate state from modal closeDialog branches', () => {
	assert.match(rawPageSource, /<RecipeDetail[\s\S]*?\bclose=\{closeRecipeDetail\}/);
	assert.match(rawPageSource, /<RecipeEditor[\s\S]*?\bcancel=\{closeRecipeEditor\}/);

	const { api, dispose } = createReactivePlanner();
	try {
		const detailRecipe = makeRecipe('detail-1', 'Lemon Orzo');
		const draftRecipe = makeRecipe('draft-1', 'Draft Focaccia');
		const deleteTarget = { ...makeRecipe('delete-1', 'Saved Tart'), saved: true };
		api.kitchen = {
			...api.kitchen,
			recipes: [...api.kitchen.recipes, detailRecipe, deleteTarget]
		};

		// Closing RecipeDetail clears only selected/selectedMealServings even if a modal or editor is open
		api.selected = detailRecipe;
		api.selectedMealServings = 6;
		api.plannedRecipe = detailRecipe;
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

		// closeDialog on modal === 'plan' clears modal and plannedRecipe while preserving open selected RecipeDetail
		api.resumeDialog = '';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.plannedRecipe, null);
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.selectedMealServings, 4);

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
	const { api, dispose } = createReactivePlanner();
	try {
		const detailRecipe = makeRecipe('esc-detail', 'Herbed Polenta');
		const draftRecipe = makeRecipe('esc-draft', 'Draft Gnocchi');
		api.kitchen = {
			...api.kitchen,
			recipes: [...api.kitchen.recipes, detailRecipe]
		};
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
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.kitchen.shopping[0].name = 'Edited lemons';
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0].id);

		// 6. Closes mobileNav drawer before inline voice or row edits
		const esc6 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc6);
		assert.equal(esc6.defaultPrevented, true);
		assert.equal(api.mobileNav, false);
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0].id);
		assert.ok(api.pantryDraft);

		// 6b. Cancels active inline shopping voice session before cancelling shopping row edit
		api.setVoiceStateForTest({ target: 'shopping', starting: true });
		assert.equal(api.voiceBusy, true);
		const escVoice = makeKeyEvent('Escape');
		api.handleWindowKeydown(escVoice);
		assert.equal(escVoice.defaultPrevented, true);
		assert.equal(api.voiceTarget, '');
		assert.equal(api.voiceBusy, false);
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0].id);
		assert.ok(api.pantryDraft);

		// 7. Cancels active shopping row edit when on the shopping page
		const esc7 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc7);
		assert.equal(esc7.defaultPrevented, true);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping[0].name, 'Lemons');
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
		statusMod.resetStatus();
	}
});

test('+page.svelte exportKitchen commits inline edits, merges account state, and distinguishes 401 expiry and offline modes', async () => {
	statusMod.resetStatus();
	let fetchCalls = 0;
	const harness = createReactivePlanner({
		fetch: (async () => {
			fetchCalls += 1;
			throw new Error('Guest export must not call fetch');
		}) as typeof fetch
	});

	try {
		const { api, downloads, navigatorState, setFetch } = harness;

		// 1. Guest export: zero network calls, source='guest', guest toast.
		api.user = null;
		const guestState = dataMod.createInitialState();
		guestState.pantry = [
			{ id: 'mint', name: 'Mint', quantity: 1, unit: 'bunch', category: 'Produce' }
		];
		api.kitchen = guestState;
		await api.exportKitchen();

		assert.equal(fetchCalls, 0);
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-kitchen.json');
		const guestEnvelope = JSON.parse(downloads[0].content);
		assert.equal(guestEnvelope.source, 'guest');
		assert.equal(guestEnvelope.hasPendingChanges, false);
		assert.equal(guestEnvelope.state.pantry[0]?.id, 'mint');
		assert.match(api.toast, /guest kitchen data exported/i);

		// 2. Signed-in online export with uncommitted inline pantry draft: commits draft, stages, merges with /api/export.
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
		api.user = signedInUser;
		api.online = true;
		navigatorState.onLine = true;
		api.kitchenLoaded = true;
		api.initKitchenSyncForTest(signedInUser, baseline, 'etag-page-1');
		api.ready = true;

		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('9');

		const serverState = structuredClone(baseline);
		serverState.shopping = [
			{ id: 'cilantro', name: 'Cilantro', quantity: 1, unit: 'bunch', checked: false }
		];
		let exportCalls = 0;
		setFetch((async (input, init) => {
			if (input !== '/api/export') {
				return Response.json({ ok: true });
			}
			exportCalls += 1;
			assert.equal(init?.redirect, 'manual');
			return Response.json({
				exportedAt: '2026-11-24T18:00:00.000Z',
				user: { ...signedInUser, emailVerified: true },
				state: serverState
			});
		}) as typeof fetch);

		await api.exportKitchen();
		assert.equal(exportCalls, 1);
		assert.equal(downloads.length, 2);
		const accountEnvelope = JSON.parse(downloads[1].content);
		assert.equal(accountEnvelope.source, 'account');
		assert.equal(accountEnvelope.hasPendingChanges, true);
		assert.equal(accountEnvelope.state.pantry[0]?.quantity, 9);
		assert.equal(accountEnvelope.state.shopping[0]?.id, 'cilantro');
		assert.match(api.toast, /merged account and kitchen data exported/i);

		// 3. Expired session (401) while online via exportPendingChanges: no retry, distinct session-expired toast.
		let auth401Calls = 0;
		setFetch((async () => {
			auth401Calls += 1;
			return Response.json({ error: 'Authentication required' }, { status: 401 });
		}) as typeof fetch);

		api.exportPendingChanges();
		// Wait for async exportKitchen triggered by exportPendingChanges.
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));

		assert.equal(auth401Calls, 1);
		assert.equal(downloads.length, 3);
		const expiredEnvelope = JSON.parse(downloads[2].content);
		assert.equal(expiredEnvelope.source, 'offline');
		assert.match(api.toast, /session expired/i);
		assert.doesNotMatch(api.toast, /offline device kitchen data/i);

		// 4. Slow/timed-out /api/export retries once and shows distinct timeout toast on fallback.
		let timeoutAttempts = 0;
		setFetch((async (input) => {
			if (input !== '/api/export') return Response.json({ ok: true });
			timeoutAttempts += 1;
			throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
		}) as typeof fetch);

		await api.exportKitchen();
		assert.equal(timeoutAttempts, 2);
		assert.equal(downloads.length, 4);
		assert.equal(JSON.parse(downloads[3].content).source, 'offline');
		assert.match(api.toast, /took too long/i);

		// 5. Offline mode skips network calls and shows offline backup toast.
		navigatorState.onLine = false;
		let offlineCalls = 0;
		setFetch((async () => {
			offlineCalls += 1;
			throw new Error('Offline mode must not call fetch');
		}) as typeof fetch);

		await api.exportKitchen();
		assert.equal(offlineCalls, 0);
		assert.equal(downloads.length, 5);
		assert.equal(JSON.parse(downloads[4].content).source, 'offline');
		assert.match(api.toast, /offline device kitchen data/i);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('mounted +page.svelte preserves conflicted journal entries across unmodified setState echo and flushes microtasks before releasing writer lease on unmount', async () => {
	const signedInUser: User = {
		id: 'u-echo',
		name: 'Chef Grace',
		email: 'grace@example.test',
		householdId: 'h-echo'
	};
	const base = dataMod.createNewUserState();
	base.preferences.maxTime = 45;
	let serverState = structuredClone(base);
	let serverEtag = '"etag-1"';
	let logoutCalls = 0;

	const harness = createMountedPageHarness({
		fetch: async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const method = (init?.method || 'GET').toUpperCase();
			if (url.endsWith('/api/auth') && method === 'GET') {
				return Response.json({
					authMode: 'local',
					user: signedInUser,
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/auth') && method === 'POST') {
				logoutCalls += 1;
				return Response.json({ ok: true });
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ connected: false, accounts: [] });
			}
			if (url.includes('/api/models')) {
				return Response.json({ providers: [] });
			}
			if (url.endsWith('/api/voice')) {
				return Response.json({ localAvailable: false });
			}
			if (url.endsWith('/api/state') && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json', etag: serverEtag }
					}
				);
			}
			throw new Error(`Unexpected fetch ${method} ${url}`);
		}
	});

	try {
		await flushAsyncTurns(8);
		assert.equal(harness.api.user?.id, signedInUser.id);
		assert.equal(harness.api.kitchen.preferences.maxTime, 45);

		const peerSync = syncMod.createKitchenSync({
			storage: harness.storage,
			getUser: () => signedInUser,
			getState: () => structuredClone(serverState),
			setState: () => {},
			onStatus: () => {},
			transport: () => {
				throw new Error('Unused peer transport');
			}
		});
		peerSync.initialize(signedInUser, structuredClone(base), '"etag-1"');

		// Go offline and stage maxTime = 20 on this tab.
		harness.setOnline(false);
		harness.api.kitchen.preferences.maxTime = 20;
		await harness.flushTick();

		// Simulate the concurrent leased peer tab staging maxTime = 60 and the server also advancing to 60.
		await new Promise((resolve) => setTimeout(resolve, 5));
		const peerEdit = structuredClone(base);
		peerEdit.preferences.maxTime = 60;
		peerSync.stage(peerEdit);

		serverState = structuredClone(base);
		serverState.preferences.maxTime = 60;
		serverEtag = '"etag-2"';

		// Re-adopt remote state via adoptKitchen -> initialize -> setState (viewState becomes 60 while own slot stays 20).
		harness.setOnline(true);
		harness.api.adoptKitchen(serverState);
		await flushAsyncTurns(4);
		assert.equal(harness.api.kitchen.preferences.maxTime, 60);
		const journalKeysBeforeLogout = [...harness.storageStore.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		);
		assert.equal(journalKeysBeforeLogout.length, 2);

		// Calling logout() without modifying kitchen runs flushKitchen() with { echo: true }, preserving own slot (20) and blocking logout on unresolved conflict.
		await harness.api.logout();
		assert.equal(logoutCalls, 0);
		assert.equal(
			[...harness.storageStore.keys()].filter((key) =>
				key.startsWith('flavorithm-pending-journal:')
			).length,
			2,
			'unmodified sync echo must not retire conflicted own journal slot during flushKitchen()'
		);

		// Schedule a microtask edit right before unmount: dispose() must flush the edit into the journal AND still release this tab's writer lease.
		peerSync.releaseLease();
		harness.api.kitchen.preferences.allergies = 'sesame';
		harness.flush();
	} finally {
		harness.dispose();
	}

	const remainingLeases = [...harness.storageStore.keys()].filter((key) =>
		key.startsWith('flavorithm-writer-lease:')
	);
	assert.equal(
		remainingLeases.length,
		0,
		'unmount must flush pending persistence before releasing writer lease so no orphaned lease remains'
	);
	const savedOwnRecords = [...harness.storageStore.entries()]
		.filter(([key]) => key.startsWith('flavorithm-pending-journal:'))
		.map(([, raw]) => JSON.parse(raw));
	assert.equal(
		savedOwnRecords.some((entry) => entry.local?.preferences?.allergies === 'sesame'),
		true,
		'unmount flush durably stages pending microtask edit'
	);
});

test('+page.svelte pantry grouping, sorting, stock filters, and collapse controls remain client-only and render flat lists for single-category or non-grouped sorts', () => {
	let syncWrites = 0;
	const harness = createReactivePlanner({
		fetch: (async (input, init) => {
			if (input === '/api/state' && init?.method === 'PUT') {
				syncWrites += 1;
			}
			return Response.json({ ok: true });
		}) as typeof fetch
	});

	try {
		const { api } = harness;
		const signedInUser: User = {
			id: 'pantry-cook',
			name: 'Pantry Cook',
			email: 'pantry@example.test',
			householdId: 'pantry-home'
		};
		const baseline = dataMod.createNewUserState();
		baseline.pantry = [
			{ id: 'rice', name: 'Jasmine rice', quantity: 2, unit: 'cups', category: 'Grains' },
			{
				id: 'milk',
				name: 'Whole milk',
				quantity: 1,
				unit: 'qt',
				category: 'Dairy & eggs',
				expires: '2026-10-18'
			},
			{
				id: 'spinach',
				name: 'Baby spinach',
				quantity: 2,
				unit: 'cups',
				category: 'Produce',
				expires: '2026-10-22'
			},
			{ id: 'beans', name: 'Chickpeas', quantity: 0, unit: 'can', category: 'Canned goods' }
		];
		api.user = signedInUser;
		api.kitchen = structuredClone(baseline);
		api.kitchenLoaded = true;
		api.initKitchenSyncForTest(signedInUser, baseline, 'etag-pantry-1');
		api.ready = true;
		api.page = 'pantry';

		assert.equal(api.pantrySort, 'category');
		assert.equal(api.pantryStock, 'all');
		assert.equal(api.shouldGroupPantry, true);
		assert.deepEqual(api.pantryStockSummary, {
			total: 4,
			inStock: 3,
			depleted: 1
		});
		assert.deepEqual(
			api.groupedPantry.map((group) => `${group.label} (${group.count})`),
			['Canned goods (1)', 'Dairy & eggs (1)', 'Grains (1)', 'Produce (1)']
		);

		// Collapsing a category section and switching stock/sort modes never mutates kitchen.pantry or sends PUT /api/state.
		api.togglePantryCategorySection('grains');
		assert.equal(Boolean(api.collapsedPantryCategories.grains), true);
		api.togglePantryCategorySection('grains');
		assert.equal(Boolean(api.collapsedPantryCategories.grains), false);

		// Single category pill switches to flat list.
		api.pantryCategory = 'Produce';
		assert.equal(api.shouldGroupPantry, false);
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['spinach']
		);

		// Best before sort under All categories switches to flat list with expired/soonest dates first and undated last.
		api.pantryCategory = 'all';
		api.pantrySort = 'expires';
		assert.equal(api.shouldGroupPantry, false);
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['milk', 'spinach', 'beans', 'rice']
		);

		// Stock-status filters isolate active and depleted zero-quantity rows.
		api.pantrySort = 'added';
		api.pantryStock = 'in-stock';
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['rice', 'milk', 'spinach']
		);
		api.pantryStock = 'out-of-stock';
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['beans']
		);

		// resetPantryFilters restores defaults cleanly.
		api.pantryQuery = 'bean';
		api.togglePantryCategorySection('produce');
		api.resetPantryFilters();
		assert.equal(api.pantryQuery, '');
		assert.equal(api.pantryCategory, 'all');
		assert.equal(api.pantryFilter, 'all');
		assert.equal(api.pantryStock, 'all');
		assert.equal(api.pantrySort, 'category');
		assert.equal(Object.keys(api.collapsedPantryCategories).length, 0);
		assert.equal(syncWrites, 0);

		// SSR renders separate active and depleted summary counts plus Sort by and Filter pantry by stock status controls.
		const { html } = renderPlannerHtml((ssrApi) => {
			ssrApi.page = 'pantry';
			ssrApi.kitchen = structuredClone(baseline);
		});
		assert.match(html, /<b>3<\/b>\s*in stock/);
		assert.match(html, /<b>1<\/b>\s*depleted/);
		assert.match(html, /Clear depleted items/);
		assert.match(html, /Filter pantry by stock status/);
		assert.match(html, /Category sections/);
		assert.match(html, /Best before/);
		assert.match(html, /Name A to Z/);
		assert.match(html, /Date added/);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte inline pantry edit keeps invalid drafts open, preserves id, and restores trigger focus', async () => {
	const focusedSelectors: string[] = [];
	const harness = createReactivePlanner({
		querySelector: (selector) => ({
			focus: () => {
				focusedSelectors.push(selector);
			}
		})
	});

	try {
		const { api } = harness;
		const initial = dataMod.createNewUserState();
		initial.pantry = [
			{ id: 'lot-paprika', name: 'Paprika', quantity: 1, unit: 'jar', category: 'Spices' }
		];
		api.kitchen = initial;
		api.page = 'pantry';

		// 1. Rename + move to a collapsed category -> auto-expands category, preserves id, focuses edit trigger.
		api.togglePantryCategorySection('herbs');
		assert.equal(Boolean(api.collapsedPantryCategories.herbs), true);
		focusedSelectors.length = 0;

		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.equal(api.pantryDraft?.name, 'Paprika');
		api.setPantryDraftFields({
			name: `  Smoked paprika ${'x'.repeat(210)}  `,
			category: 'Herbs'
		});
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0].name, 'Paprika');
		assert.ok(api.pantryDraft);

		api.setPantryDraftFields({ name: `Smoked paprika ${'x'.repeat(185)}` });
		await api.savePantryEdit();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].id, 'lot-paprika');
		assert.equal(api.kitchen.pantry[0].name.length, 200);
		assert.match(api.kitchen.pantry[0].name, /^Smoked paprika x+$/);
		assert.equal(api.kitchen.pantry[0].category, 'Herbs');
		assert.equal(Boolean(api.collapsedPantryCategories.herbs), false);
		assert.equal(
			focusedSelectors.at(-1),
			'.pantry-row:not([inert]) [data-pantry-edit="lot-paprika"]'
		);

		// 2. A blank name keeps the editor open without overwriting the item.
		const previousName = api.kitchen.pantry[0].name;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftFields({ name: '   ' });
		await api.savePantryEdit();
		assert.ok(api.pantryDraft);
		assert.equal(api.kitchen.pantry[0].name, previousName);

		// 3. Cancel restores focus to the row edit trigger without mutating the item.
		focusedSelectors.length = 0;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftFields({ name: 'Temporary draft name' });
		await api.cancelPantryEdit();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].name, previousName);
		assert.equal(
			focusedSelectors.at(-1),
			'.pantry-row:not([inert]) [data-pantry-edit="lot-paprika"]'
		);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte shopping quick-add and movePurchasedToPantry infer pantry categories from existing lots, names, and [Category] tags', () => {
	const harness = createReactivePlanner();

	try {
		const { api } = harness;
		const initial = dataMod.createNewUserState();
		initial.pantry = [
			{ id: 'depleted-kimchi', name: 'Kimchi', quantity: 0, unit: 'jar', category: 'Ferments' }
		];
		api.kitchen = initial;
		api.page = 'shopping';

		api.shoppingText = '2 jars kimchi';
		api.addShoppingQuickItem();
		api.shoppingText = '1 qt whole milk';
		api.addShoppingQuickItem();
		api.shoppingText = 'nutritional yeast [Spices]';
		api.addShoppingQuickItem();

		assert.equal(api.kitchen.shopping.length, 3);
		assert.equal(api.kitchen.shopping[2].name, 'nutritional yeast');
		assert.equal(api.kitchen.shopping[2].category, 'Spices');

		for (const item of api.kitchen.shopping) {
			item.checked = true;
		}
		api.movePurchasedToPantry();

		assert.equal(api.kitchen.shopping.length, 0);
		const activeLots = api.kitchen.pantry.filter((item) => item.quantity > 0);
		assert.deepEqual(
			activeLots.map((item) => ({ name: item.name, category: item.category })),
			[
				{ name: 'Kimchi', category: 'Ferments' },
				{ name: 'whole milk', category: 'Dairy & eggs' },
				{ name: 'nutritional yeast', category: 'Spices' }
			]
		);
	} finally {
		harness.dispose();
	}
});

test('Quick & easy filters by hands-on effort and cards, planner slots, and meal picker render compact active-plus-total times', () => {
	const overnight = {
		...makeRecipe('overnight-oats', 'Overnight Chia Oats'),
		prepTime: 10,
		cookTime: 0,
		time: 490
	};
	const marinated = {
		...makeRecipe('marinated-chicken', 'Marinated Lemon Chicken'),
		prepTime: 15,
		cookTime: 12,
		time: 267
	};
	const slowCooker = {
		...makeRecipe('slow-chili', 'Slow-Cooker Chili'),
		prepTime: 15,
		cookTime: 480,
		time: 495
	};
	const legacyQuick = {
		...makeRecipe('quick-pasta', 'Weeknight Pasta'),
		time: 25
	};
	const legacyLong = {
		...makeRecipe('long-braise', 'Long Braise'),
		time: 95
	};

	const { html: discoverHtml } = renderPlannerHtml((api) => {
		api.kitchen.recipes = [overnight, marinated, slowCooker, legacyQuick, legacyLong];
		api.page = 'discover';
		api.filter = 'Quick & easy';
		assert.deepEqual(api.recipes.map((r) => r.id).sort(), [
			'marinated-chicken',
			'overnight-oats',
			'quick-pasta',
			'slow-chili'
		]);
	});
	assert.match(discoverHtml, /10 min active · 8 hr 10 min total/);
	assert.match(discoverHtml, /27 min active · 4 hr 27 min total/);
	assert.match(discoverHtml, /15 min active · 8 hr 15 min total/);
	assert.match(discoverHtml, /25 min/);
	assert.doesNotMatch(discoverHtml, /Long Braise/);

	const { html: plannerHtml } = renderPlannerHtml((api) => {
		api.kitchen.recipes = [marinated, legacyQuick];
		const targetDay = api.dateKey(api.week[0]);
		api.kitchen.meals = [
			{ id: 'm-marinated', date: targetDay, slot: 'Dinner', recipeId: marinated.id, servings: 4 },
			{ id: 'm-legacy', date: targetDay, slot: 'Lunch', recipeId: legacyQuick.id, servings: 2 }
		];
		api.page = 'planner';
	});
	assert.match(plannerHtml, /27 min active · 4 hr 27 min total · 4 servings/);
	assert.match(plannerHtml, /25 min · 2 servings/);

	const { html: pickerHtml } = renderPlannerHtml((api) => {
		api.kitchen.recipes = [slowCooker, legacyQuick];
		api.openRecipePicker({ date: '2026-11-24', slot: 'Dinner' });
	});
	assert.match(pickerHtml, /15 min active · 8 hr 15 min total · Mediterranean/);
	assert.match(pickerHtml, /25 min · Mediterranean/);
});

test('+page.svelte duplicates saved and unsaved recipes non-destructively, enforces 250-recipe limit, marks stale nutrition, and executes share/Butler flows', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, downloads, navigatorState } = harness;
		const cloneRecipe = (value: Recipe): Recipe => JSON.parse(JSON.stringify(value)) as Recipe;
		const coverHash = 'c'.repeat(64);
		const originalSaved: Recipe = {
			...makeRecipe('tonight-chicken'),
			title: 'Herb Chicken',
			image: `/api/recipe-covers/${coverHash}`,
			source: 'https://example.com/herb-chicken',
			servings: 2,
			ingredients: [
				{ name: 'Chicken thighs', quantity: 12, unit: 'oz' },
				{ name: 'Olive oil', quantity: 1, unit: 'tbsp' }
			],
			steps: ['Roast chicken until golden.'],
			rating: 5,
			hidden: true,
			saved: true,
			nutritionStale: false
		};
		const unsavedDiscovery: Recipe = {
			...makeRecipe('unsaved-starter'),
			title: 'Sesame Bowls',
			servings: 2,
			ingredients: [{ name: 'Salmon', quantity: 10, unit: 'oz' }],
			steps: ['Broil salmon and serve over rice.'],
			saved: false,
			nutritionStale: false
		};
		const scheduledMeal: Meal = {
			id: 'meal-tonight',
			date: '2026-11-28',
			slot: 'Dinner',
			recipeId: originalSaved.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [originalSaved, unsavedDiscovery],
			meals: [scheduledMeal],
			preferences: {
				...dataMod.defaultPreferences,
				ratings: { [originalSaved.id]: 5 }
			}
		};

		// 1. Duplicate saved recipe at scaled servings (4): fresh ID, (Copy), scaled ingredients, cleared rating/hidden, preserved cover & source
		api.openDuplicateRecipe(originalSaved, 4);
		assert.equal(api.editingRecipeMode, 'create');
		assert.ok(api.editingRecipe);
		assert.notEqual(api.editingRecipe.id, originalSaved.id);
		assert.equal(api.editingRecipe.title, 'Herb Chicken (Copy)');
		assert.equal(api.editingRecipe.servings, 4);
		assert.equal(api.editingRecipe.ingredients[0].quantity, 24);
		assert.equal(api.editingRecipe.ingredients[1].quantity, 2);
		assert.equal(api.editingRecipe.image, `/api/recipe-covers/${coverHash}`);
		assert.equal(api.editingRecipe.source, 'https://example.com/herb-chicken');
		assert.equal('rating' in api.editingRecipe, false);
		assert.equal('hidden' in api.editingRecipe, false);

		// Save without changing draft ingredients/servings -> nutritionStale stays false, original recipe & scheduled meal untouched
		const duplicateId = api.editingRecipe.id;
		api.saveEditedRecipe(cloneRecipe(api.editingRecipe));
		assert.equal(api.editingRecipe, null);
		assert.equal(api.page, 'saved');
		const savedDuplicate = api.kitchen.recipes.find((item) => item.id === duplicateId)!;
		assert.ok(savedDuplicate);
		assert.equal(savedDuplicate.saved, true);
		assert.equal(savedDuplicate.provenance, 'manual');
		assert.equal(savedDuplicate.nutritionStale, false);
		assert.equal(savedDuplicate.image, `/api/recipe-covers/${coverHash}`);
		assert.deepEqual(
			cloneRecipe(api.kitchen.recipes.find((item) => item.id === originalSaved.id)!),
			originalSaved
		);
		assert.deepEqual(JSON.parse(JSON.stringify(api.kitchen.meals)), [scheduledMeal]);
		assert.equal(api.kitchen.preferences.ratings?.[duplicateId], undefined);
		assert.equal(api.kitchen.preferences.ratings?.[originalSaved.id], 5);

		// 2. Duplicate unsaved recipe and edit an ingredient without editing nutrition -> nutritionStale becomes true
		api.openDuplicateRecipe(unsavedDiscovery, 2);
		const openedUnsavedCopy = api.editingRecipe as Recipe | null;
		assert.ok(openedUnsavedCopy);
		const unsavedCopyDraft = cloneRecipe(openedUnsavedCopy);
		unsavedCopyDraft.title = 'Spicy Sesame Bowls';
		unsavedCopyDraft.ingredients.push({ name: 'Chili crisp', quantity: 1, unit: 'tbsp' });
		api.saveEditedRecipe(unsavedCopyDraft);
		const savedVariation = api.kitchen.recipes.find((item) => item.id === unsavedCopyDraft.id)!;
		assert.equal(savedVariation.saved, true);
		assert.equal(savedVariation.provenance, 'manual');
		assert.equal(savedVariation.nutritionStale, true);
		assert.match(api.toast, /refresh its nutrition estimate/i);
		assert.equal(api.kitchen.recipes.find((item) => item.id === unsavedDiscovery.id)?.saved, false);

		// 3. 250-recipe limit throws and keeps editingRecipe open
		const fullRecipes = Array.from({ length: MAX_RECIPES }, (_, index) =>
			makeRecipe(`full-${index}`)
		);
		api.kitchen = { ...api.kitchen, recipes: fullRecipes };
		api.openDuplicateRecipe(fullRecipes[0], 4);
		const openedBlockedDraft = api.editingRecipe as Recipe | null;
		assert.ok(openedBlockedDraft);
		const blockedDraft = cloneRecipe(openedBlockedDraft);
		assert.throws(() => api.saveEditedRecipe(blockedDraft), /250 recipes/);
		assert.ok(api.editingRecipe, 'editor remains open when 250-recipe storage limit is reached');
		assert.equal(api.kitchen.recipes.length, MAX_RECIPES);
		api.editingRecipe = null;

		// 3b. Valid 1-serving source (600,000 g) duplicated to 2 servings (1,200,000 g) does not clip silently,
		// rejects saving until the overflowing ingredient is reviewed, and marks nutritionStale on save
		const highMassSource: Recipe = {
			...makeRecipe('high-mass-source', 'Bulk Dough'),
			servings: 1,
			ingredients: [{ name: 'Bread flour', quantity: 600_000, unit: 'g' }],
			nutritionStale: false,
			saved: true
		};
		api.kitchen = { ...api.kitchen, recipes: [highMassSource] };
		api.openDuplicateRecipe(highMassSource, 2);
		const openedOverflowDraft = api.editingRecipe as Recipe | null;
		assert.ok(openedOverflowDraft);
		assert.equal(openedOverflowDraft.servings, 2);
		assert.equal(openedOverflowDraft.ingredients[0].quantity, 1_200_000);
		assert.throws(
			() => api.saveEditedRecipe(cloneRecipe(openedOverflowDraft)),
			/1,200,000 g.*exceeds the 1,000,000 limit/
		);
		assert.ok(api.editingRecipe, 'editor remains open when scaled ingredient exceeds editor limit');
		assert.equal(api.kitchen.recipes.length, 1);

		const reviewedOverflowDraft = cloneRecipe(openedOverflowDraft);
		reviewedOverflowDraft.ingredients[0].quantity = 1_000_000;
		api.saveEditedRecipe(reviewedOverflowDraft);
		assert.equal(api.editingRecipe, null);
		const savedReviewedCopy = api.kitchen.recipes.find(
			(item) => item.id === reviewedOverflowDraft.id
		)!;
		assert.ok(savedReviewedCopy);
		assert.equal(savedReviewedCopy.ingredients[0].quantity, 1_000_000);
		assert.equal(savedReviewedCopy.nutritionStale, true);
		assert.match(api.toast, /refresh its nutrition estimate/i);
		assert.equal(
			api.kitchen.recipes.find((item) => item.id === highMassSource.id)?.ingredients[0].quantity,
			600_000
		);

		// 4. Plain-text sharing: Web Share -> AbortError -> Clipboard toast -> .txt download
		api.kitchen = { ...api.kitchen, recipes: [originalSaved, unsavedDiscovery] };
		const webShared: Array<{ title?: string; text?: string }> = [];
		navigatorState.canShare = () => true;
		navigatorState.share = async (payload) => {
			webShared.push(payload);
		};
		await api.shareRecipe(originalSaved, 6);
		assert.equal(webShared.length, 1);
		assert.equal(webShared[0].title, 'Herb Chicken');
		assert.match(webShared[0].text ?? '', /6 servings/);
		assert.match(webShared[0].text ?? '', /- 36 oz Chicken thighs/);
		assert.equal(downloads.length, 0);

		let clipboardCopied = '';
		navigatorState.share = async () => {
			const abort = new Error('Cancelled');
			abort.name = 'AbortError';
			throw abort;
		};
		navigatorState.clipboard = {
			writeText: async (text) => {
				clipboardCopied = text;
			}
		};
		await api.shareRecipe(originalSaved, 6);
		assert.equal(clipboardCopied, '');
		assert.equal(downloads.length, 0);

		delete navigatorState.share;
		delete navigatorState.canShare;
		await api.shareRecipe(unsavedDiscovery, 4);
		assert.match(clipboardCopied, /Sesame Bowls/);
		assert.match(clipboardCopied, /- 20 oz Salmon/);
		assert.equal(api.toast, 'Recipe copied.');
		assert.equal(downloads.length, 0);

		navigatorState.clipboard = {
			writeText: async () => {
				throw new Error('Clipboard blocked');
			}
		};
		await api.shareRecipe(originalSaved, 4);
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-herb-chicken.txt');
		assert.equal(downloads[0].type, 'text/plain');
		assert.match(downloads[0].content, /- 24 oz Chicken thighs/);

		// 5. Basil applyButler executes recipe.duplicate and recipe.share effects after confirmation
		const snapshotBeforeButler = JSON.stringify(api.kitchen);
		api.applyButler(
			[{ type: 'recipe.duplicate', id: unsavedDiscovery.id, servings: 6 }],
			snapshotBeforeButler
		);
		const butlerDuplicate = api.editingRecipe as Recipe | null;
		assert.ok(butlerDuplicate);
		assert.equal(butlerDuplicate.title, 'Sesame Bowls (Copy)');
		assert.equal(butlerDuplicate.servings, 6);
		assert.equal(butlerDuplicate.ingredients[0].quantity, 30);
		api.editingRecipe = null;

		const snapshotBeforeButlerShare = JSON.stringify(api.kitchen);
		api.applyButler(
			[{ type: 'recipe.share', id: unsavedDiscovery.id, servings: 4 }],
			snapshotBeforeButlerShare
		);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(downloads.length, 2);
		assert.equal(downloads[1].filename, 'flavorithm-sesame-bowls.txt');
		assert.match(downloads[1].content, /- 20 oz Salmon/);

		// 6. Duplicating while an in-flight Host AI nutrition refresh is active cancels the request and protects the duplicate
		const chefUser: User = {
			id: 'user-1',
			name: 'Chef',
			email: 'chef@example.com',
			householdId: 'household-1'
		};
		api.user = chefUser;
		api.initKitchenSyncForTest(chefUser, api.kitchen, '"etag-dup"');
		api.hostAIModel = 'gpt-5.4';
		let abortedSignal = false;
		let resolveNutritionFetch!: (response: Response) => void;
		harness.setFetch((async (url, init) => {
			if (String(url) === '/api/ai') {
				init?.signal?.addEventListener('abort', () => {
					abortedSignal = true;
				});
				return await new Promise<Response>((resolve) => {
					resolveNutritionFetch = resolve;
				});
			}
			return new Response(JSON.stringify({ etag: '"etag-dup-2"' }), {
				status: 200,
				headers: { 'content-type': 'application/json', etag: '"etag-dup-2"' }
			});
		}) as typeof fetch);

		api.selected = originalSaved;
		const pendingNutrition = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.busy, false);

		api.openDuplicateRecipe(originalSaved, 4);
		assert.equal(abortedSignal, true);
		assert.equal(api.nutritionBusy, false);
		const guardedDraft = cloneRecipe(api.editingRecipe!);
		guardedDraft.ingredients.push({ name: 'Lemon zest', quantity: 1, unit: 'tsp' });
		api.saveEditedRecipe(guardedDraft);
		assert.equal(api.selected?.id, guardedDraft.id);
		assert.equal(api.selected?.nutritionStale, true);

		resolveNutritionFetch(
			new Response(
				JSON.stringify({
					nutrition: {
						calories: 999,
						fat: 40,
						saturatedFat: 10,
						sodium: 800,
						carbs: 20,
						fiber: 2,
						sugar: 3,
						protein: 88
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		await pendingNutrition;
		assert.equal(api.selected?.id, guardedDraft.id);
		assert.equal(api.selected?.nutritionStale, true);
		assert.notEqual(api.selected?.nutrition.calories, 999);
	} finally {
		harness.dispose();
	}
});

test('recipe views default Discover to Recommended and Saved to Title (A-Z), keep Saved stable on pantry/rating edits, and preserve tag/cuisine/sort across view switches', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const ziti = {
			...makeRecipe('ziti', 'Zesty Baked Ziti'),
			cuisine: 'Italian',
			tags: ['pasta', 'comfort'],
			time: 45,
			ingredients: [{ name: 'rigatoni', quantity: 1, unit: 'lb' }],
			saved: true
		};
		const soup = {
			...makeRecipe('soup', 'Coconut Lime Soup'),
			cuisine: 'Thai',
			tags: ['Soup', 'quick'],
			time: 20,
			ingredients: [{ name: 'coconut milk', quantity: 1, unit: 'can' }],
			saved: true
		};
		const tacos = {
			...makeRecipe('tacos', 'Black Bean Tacos'),
			cuisine: 'Mexican',
			tags: ['quick', 'vegan'],
			time: 15,
			ingredients: [{ name: 'black beans', quantity: 2, unit: 'can' }],
			saved: false
		};
		api.kitchen.recipes = recipeCollectionMod.insertRecipes([ziti, soup], [tacos]);
		api.kitchen.pantry = [
			{ id: 'p-1', name: 'rigatoni', quantity: 2, unit: 'lb', category: 'Grains' }
		];

		// 1. Discover defaults to Recommended (stocked rigatoni boosts Zesty Baked Ziti first)
		api.navigate('discover');
		assert.equal(api.sortByView.discover, 'recommended');
		assert.equal(api.sortByView.saved, 'title');
		assert.equal(api.recipes[0]?.id, 'ziti');

		// 2. Recipe collection defaults to alphabetical Title (A-Z) and never reshuffles on pantry or rating changes
		api.navigate('saved');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.title),
			['Coconut Lime Soup', 'Zesty Baked Ziti']
		);
		api.kitchen.pantry = [
			{ id: 'p-1', name: 'rigatoni', quantity: 10, unit: 'lb', category: 'Grains' }
		];
		api.rateRecipe(ziti, 5);
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.title),
			['Coconut Lime Soup', 'Zesty Baked Ziti']
		);

		// 3. Switching sort modes on Saved works across all 5 options and persists across view switches
		api.setViewSort('saved', 'rating');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['ziti', 'soup']
		);
		api.setViewSort('saved', 'time');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['soup', 'ziti']
		);
		api.setViewSort('saved', 'recent');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['ziti', 'soup']
		);

		// 4. Picker selects custom tag/cuisine, preserves across view switches, and resets cleanly
		api.navigate('discover');
		assert.ok(api.facetPickerOptions.some((o) => o.id === 'cuisine:thai'));
		assert.ok(api.facetPickerOptions.some((o) => o.id === 'tag:soup'));
		api.selectFacetOption('tag:vegan');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['tacos']
		);
		assert.equal(api.activeRecipeFilters, true);

		// Switch to Saved -> vegan has 0 saved matches (filtered empty state), sort choice 'recent' still preserved
		api.navigate('saved');
		assert.equal(api.sortByView.saved, 'recent');
		assert.deepEqual(Array.from(api.selectedTags), ['vegan']);
		assert.equal(api.recipes.length, 0);
		assert.equal(api.activeRecipeFilters, true);

		api.resetRecipeFilters();
		assert.equal(api.activeRecipeFilters, false);
		assert.equal(api.recipes.length, 2);

		// 5. Clicking a badge in RecipeDetail closes the detail dialog and applies that filter
		api.selected = soup;
		api.applyCuisineBadge('Thai', true);
		assert.equal(api.selected, null);
		assert.equal(api.selectedCuisine, 'Thai');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['soup']
		);

		api.selected = ziti;
		api.resetRecipeFilters();
		api.selected = ziti;
		api.applyTagBadge('pasta', true);
		assert.equal(api.selected, null);
		assert.deepEqual(Array.from(api.selectedTags), ['pasta']);
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['ziti']
		);
	} finally {
		harness.dispose();
	}
});

function createAbortPendingResponse(signal?: AbortSignal) {
	let resolveResponse!: (response: Response) => void;
	const promise = new Promise<Response>((resolve, reject) => {
		resolveResponse = resolve;
		const onAbort = () => {
			reject(new DOMException('The operation was aborted.', 'AbortError'));
		};
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener('abort', onAbort, { once: true });
	});
	return { promise, resolveResponse };
}

test('generate() scopes generateBusy, aborts on Cancel and closeDialog(), keeps pantry additions unblocked, and prevents post-logout guest leaks', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setFetch, storage } = harness;
		const signedInUser: User = {
			id: 'user-gen',
			householdId: 'home-gen',
			name: 'Ada Lovelace',
			email: 'ada@example.test'
		};
		api.user = { ...signedInUser };
		api.ready = true;
		api.kitchenLoaded = true;
		api.guestPersistenceReady = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';

		const aiSignals: AbortSignal[] = [];
		let pendingAI: ReturnType<typeof createAbortPendingResponse> | null = null;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				assert.ok(init?.signal, 'expected AbortSignal forwarded to /api/ai');
				aiSignals.push(init.signal);
				pendingAI = createAbortPendingResponse(init.signal);
				return pendingAI.promise;
			}
			if (url === '/api/auth') {
				return Response.json({ authMode: 'local', user: null });
			}
			if (url === '/api/household') {
				return Response.json({ ok: true, members: [], invites: [], canManage: true });
			}
			if (url === '/api/state') {
				return Response.json({ state: dataMod.createInitialState() });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. Cancel button aborts request, preserves prompt, suppresses error/toast, and never blocks pantry entry.
		api.page = 'pantry';
		api.modal = 'generate';
		api.prompt = 'Herby lemon couscous';
		const run1 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		assert.equal(api.busy, false);
		assert.equal(aiSignals.length, 1);
		assert.equal(aiSignals[0]?.aborted, false);

		// Manual pantry addition succeeds while generate() is in flight!
		api.pantryInput = '2 lemons';
		await api.addIngredients();
		assert.equal(
			api.kitchen.pantry.some((item) => /lemon/i.test(item.name)),
			true
		);

		// Restore modal = 'generate' for explicit Cancel check if addIngredients closed dialog;
		// note addIngredients set modal = '' which already triggered abort-on-dismiss!
		await run1;
		assert.equal(aiSignals[0]?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.prompt, 'Herby lemon couscous');
		assert.equal(api.error, '');

		// Explicit Cancel click inside open Generate modal keeps prompt and suppresses errors.
		api.modal = 'generate';
		const run2 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		api.cancelGenerate();
		await run2;
		assert.equal(aiSignals[1]?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Herby lemon couscous');
		assert.equal(api.error, '');

		// 2. closeDialog() aborts pending generate(), preserves prompt, and keeps current page.
		api.page = 'shopping';
		api.modal = 'generate';
		const run3 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		api.closeDialog();
		await run3;
		assert.equal(aiSignals[2]?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'shopping');
		assert.equal(api.prompt, 'Herby lemon couscous');
		assert.equal(api.error, '');

		// 3. logout() mid-request aborts /api/ai, prevents view hijack, and keeps signed-in recipes out of guest storage.
		storage.removeItem('flavorithm-guest-kitchen');
		api.page = 'planner';
		api.modal = 'generate';
		const run4 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		await api.logout();
		await run4;
		assert.equal(aiSignals[3]?.aborted, true);
		assert.equal(api.user, null);
		assert.equal(api.page, 'planner');
		const guestSnapshot = storage.getItem('flavorithm-guest-kitchen');
		if (guestSnapshot) {
			const parsedGuest = JSON.parse(guestSnapshot) as AppState;
			assert.equal(
				parsedGuest.recipes.some((recipe) => recipe.id === 'private-generated-recipe'),
				false
			);
		}

		// 4. Even if fetch resolves right as identity changes via refreshAuth(), owner guard blocks recipe insertion and guest storage leak.
		api.user = { ...signedInUser };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.modal = 'generate';
		api.page = 'planner';
		storage.removeItem('flavorithm-guest-kitchen');
		let releaseLateResponse!: () => void;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiSignals.push(init!.signal!);
				return new Promise<Response>((resolve) => {
					releaseLateResponse = () =>
						resolve(
							Response.json({
								recipes: [makeRecipe('private-generated-recipe', 'Secret Household Stew')]
							})
						);
				});
			}
			if (url === '/api/auth') {
				return Response.json({ authMode: 'local', user: null });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		const run5 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		await api.refreshAuth();
		assert.equal(aiSignals[4]?.aborted, true);
		releaseLateResponse();
		await run5;
		assert.equal(api.user, null);
		assert.equal(api.page, 'planner');
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === 'private-generated-recipe'),
			false
		);
		const afterRefreshGuest = storage.getItem('flavorithm-guest-kitchen');
		if (afterRefreshGuest) {
			const parsed = JSON.parse(afterRefreshGuest) as AppState;
			assert.equal(
				parsed.recipes.some((recipe) => recipe.id === 'private-generated-recipe'),
				false
			);
		}

		// 5. deleteAccount() and leaveHousehold() also abort active generate() requests.
		api.user = { ...signedInUser };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.modal = 'generate';
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiSignals.push(init!.signal!);
				return createAbortPendingResponse(init!.signal!).promise;
			}
			if (url === '/api/household') {
				return Response.json({ ok: true, members: [], invites: [], canManage: true });
			}
			if (url === '/api/auth') {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				if (body?.action === 'deleteAccount') return Response.json({ ok: true });
				return Response.json({
					authMode: 'local',
					user: { ...signedInUser, householdId: 'home-solo' }
				});
			}
			if (url === '/api/state') {
				return Response.json({ state: dataMod.createInitialState() });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		const runLeave = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		await api.leaveHousehold();
		await runLeave;
		assert.equal(aiSignals[5]?.aborted, true);
		assert.equal(api.generateBusy, false);

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.modal = 'generate';
		const runDelete = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		api.deletePassword = 'valid-delete-password';
		await api.deleteAccount({ preventDefault() {} } as SubmitEvent);
		await runDelete;
		assert.equal(aiSignals[6]?.aborted, true);
		assert.equal(api.generateBusy, false);
	} finally {
		harness.dispose();
	}
});

test('refreshNutrition() aborts on RecipeDetail close, recipe switch, or delete without TypeError toasts or cross-recipe overwrites', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setFetch } = harness;
		api.user = {
			id: 'user-nutr',
			householdId: 'home-nutr',
			name: 'Grace Hopper',
			email: 'grace@example.test'
		};
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';

		const recipeA = makeRecipe('focaccia', 'Rosemary Focaccia');
		recipeA.nutrition.calories = 310;
		recipeA.nutritionStale = true;
		const recipeB = makeRecipe('lentil-soup', 'Red Lentil Soup');
		recipeB.nutrition.calories = 240;
		recipeB.nutritionStale = false;
		api.kitchen.recipes = [recipeA, recipeB];

		const signals: AbortSignal[] = [];
		let currentPending: ReturnType<typeof createAbortPendingResponse> | null = null;
		setFetch((async (input, init) => {
			if (String(input) === '/api/ai') {
				signals.push(init!.signal!);
				currentPending = createAbortPendingResponse(init!.signal!);
				return currentPending.promise;
			}
			if (String(input).startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. Closing RecipeDetail aborts nutrition call with zero TypeError toast.
		api.modal = '';
		api.selected = recipeA;
		const closeRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.busy, false);

		api.cancelNutrition();
		api.selected = null;
		await closeRun;
		assert.equal(signals[0]?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.toast, '');
		assert.equal(api.kitchen.recipes[0]?.nutrition.calories, 310);

		// 2. Switching selected to a second recipe aborts pending nutrition refresh and leaves second recipe untouched.
		api.selected = recipeA;
		const switchRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.nutritionBusy, true);
		api.selected = recipeB;
		await new Promise((resolve) => setImmediate(resolve));
		await switchRun;
		assert.equal(signals[1]?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.toast, '');
		assert.equal(api.selected?.id, 'lentil-soup');
		assert.equal(api.kitchen.recipes[1]?.nutrition.calories, 240);

		// 3. Deleting the recipe aborts pending nutrition refresh cleanly.
		api.selected = recipeA;
		const deleteRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		api.askDeleteRecipe(recipeA);
		api.confirmDeleteRecipe();
		await deleteRun;
		assert.equal(signals[2]?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.doesNotMatch(api.toast, /cannot set properties|typeerror/i);

		// 4. Completing while target recipe remains open updates only that recipe and clears nutritionStale.
		const freshA = makeRecipe('focaccia-2', 'Olive Focaccia');
		freshA.nutritionStale = true;
		api.kitchen.recipes = [freshA, recipeB];
		api.modal = '';
		api.selected = freshA;
		const successRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		currentPending!.resolveResponse(
			Response.json({
				nutrition: {
					calories: 455,
					fat: 16,
					saturatedFat: 2,
					sodium: 390,
					carbs: 62,
					fiber: 4,
					sugar: 3,
					protein: 11
				}
			})
		);
		await successRun;
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.selected?.nutrition.calories, 455);
		assert.equal(api.selected?.nutritionStale, false);
		assert.equal(api.kitchen.recipes[1]?.nutrition.calories, 240);
		assert.equal(api.toast, 'Nutrition estimate refreshed, per serving.');
	} finally {
		harness.dispose();
	}
});

test('internetSearch() and non-device connectChatGPT() cancel cleanly on Cancel and dialog dismiss', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, popups, setFetch } = harness;
		api.user = {
			id: 'user-search',
			householdId: 'home-search',
			name: 'Katherine Johnson',
			email: 'kj@example.test'
		};
		api.capabilities = { emailDelivery: false, recipeSearch: true };

		const searchSignals: AbortSignal[] = [];
		let connectionPollCalls = 0;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				searchSignals.push(init!.signal!);
				return createAbortPendingResponse(init!.signal!).promise;
			}
			if (url === '/api/connections/chatgpt') {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				if (body?.action === 'start') {
					return Response.json({
						kind: 'browser',
						authorizationUrl: 'http://127.0.0.1:1455/oauth/authorize',
						expiresAt: Date.now() + 60_000
					});
				}
				connectionPollCalls += 1;
				return Response.json({
					configured: true,
					mode: 'local',
					accounts: []
				});
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. internetSearch() Cancel button and closeDialog() abort request, preserve prompt, and suppress error.
		api.modal = 'search';
		api.prompt = 'crispy tofu noodles';
		const search1 = api.internetSearch();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.searchBusy, true);
		assert.equal(api.busy, false);
		api.cancelSearch();
		await search1;
		assert.equal(searchSignals[0]?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.prompt, 'crispy tofu noodles');
		assert.equal(api.error, '');

		const search2 = api.internetSearch();
		await new Promise((resolve) => setImmediate(resolve));
		api.closeDialog();
		await search2;
		assert.equal(searchSignals[1]?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.modal, '');
		assert.equal(api.prompt, 'crispy tofu noodles');
		assert.equal(api.error, '');

		// 2. Non-device connectChatGPT() starts local browser polling and cancelChatGPTDevice() stops polling, closes popup, and resets connectionBusy.
		api.modal = 'settings';
		api.chatGPT = { configured: true, mode: 'local', accounts: [] };
		await api.connectChatGPT();
		assert.equal(api.connectionBusy, true);
		assert.equal(api.connectionActive, true);
		assert.equal(api.chatGPTAuthorizationUrl, 'http://127.0.0.1:1455/oauth/authorize');
		assert.equal(popups.length, 1);
		assert.equal(popups[0]?.closed, false);

		await api.cancelChatGPTDevice();
		assert.equal(api.connectionBusy, false);
		assert.equal(api.connectionActive, false);
		assert.equal(api.chatGPTAuthorizationUrl, '');
		assert.equal(popups[0]?.closed, true);
		const callsAtCancel = connectionPollCalls;
		await new Promise((resolve) => setTimeout(resolve, 25));
		assert.equal(connectionPollCalls, callsAtCancel);
	} finally {
		harness.dispose();
	}
});

test('SSR renders aria-busy="true", loading copy, and Cancel buttons across generate, search, RecipeDetail nutrition, and non-device AIConnection', () => {
	// 1. +page.svelte Generate dialog busy state
	const { html: generateHtml } = renderPlannerHtml((api) => {
		api.modal = 'generate';
		api.generateBusy = true;
	});
	assert.match(generateHtml, /aria-busy="true"[^>]*>[\s\S]*?Generating recipes…/);
	assert.match(generateHtml, /class="secondary cancel-workflow-button[^"]*"[^>]*>Cancel<\/button>/);

	// 2. +page.svelte Search dialog busy state
	const { html: searchHtml } = renderPlannerHtml((api) => {
		api.modal = 'search';
		api.capabilities = { emailDelivery: false, recipeSearch: true };
		api.searchBusy = true;
	});
	assert.match(searchHtml, /aria-busy="true"[^>]*>[\s\S]*?Looking for something good…/);
	assert.match(searchHtml, /class="secondary cancel-workflow-button[^"]*"[^>]*>Cancel<\/button>/);

	// 3. RecipeDetail.svelte Nutrition tab busy state
	const detailSource = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const detailServerJs = ts.transpileModule(
		compile(detailSource, {
			filename: 'src/lib/components/RecipeDetail.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const detailExports: { default?: any } = {};
	const modMap = createModuleMap();
	const detailSandbox: Record<string, unknown> = {
		exports: detailExports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected RecipeDetail dependency ${id}`);
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math
	};
	detailSandbox.globalThis = detailSandbox;
	runInNewContext(detailServerJs, detailSandbox);
	const detailRendered = render(detailExports.default, {
		props: {
			recipe: makeRecipe('focaccia', 'Rosemary Focaccia'),
			tab: 'nutrition',
			busy: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			cancelNutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		}
	}).body;
	assert.match(detailRendered, /aria-busy="true"[^>]*>Refreshing nutrition estimate…<\/button>/);
	assert.match(
		detailRendered,
		/class="secondary nutrition-cancel-button[^"]*"[^>]*>Cancel<\/button>/
	);
	const detailLegacyCancelRendered = render(detailExports.default, {
		props: {
			recipe: makeRecipe('focaccia', 'Rosemary Focaccia'),
			tab: 'nutrition',
			busy: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			oncancel: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		}
	}).body;
	assert.match(
		detailLegacyCancelRendered,
		/class="secondary nutrition-cancel-button[^"]*"[^>]*>Cancel<\/button>/
	);
	const detailWithoutCancelRendered = render(detailExports.default, {
		props: {
			recipe: makeRecipe('focaccia', 'Rosemary Focaccia'),
			tab: 'nutrition',
			busy: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		}
	}).body;
	assert.doesNotMatch(detailWithoutCancelRendered, /nutrition-cancel-button/);

	// 4. AIConnection.svelte non-device busy state renders Cancel beside Connecting…
	const aiConnSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
	const aiConnServerJs = ts.transpileModule(
		compile(aiConnSource, {
			filename: 'src/lib/components/AIConnection.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const aiConnExports: { default?: any } = {};
	const aiConnSandbox: Record<string, unknown> = {
		exports: aiConnExports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('./') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected AIConnection dependency ${id}`);
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math
	};
	aiConnSandbox.globalThis = aiConnSandbox;
	runInNewContext(aiConnServerJs, aiConnSandbox);
	const aiConnRendered = render(aiConnExports.default, {
		props: {
			preferences: { ...dataMod.defaultPreferences, provider: 'chatgpt', usePersonalAI: true },
			apiKey: '',
			providers: [],
			accountModels: [],
			chatGPT: { configured: true, mode: 'local', accounts: [] },
			activeAccount: undefined,
			signedIn: true,
			managedAuth: false,
			busy: true,
			loading: false,
			catalogError: '',
			authorizationUrl: 'http://127.0.0.1:1455/oauth/authorize',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	assert.match(aiConnRendered, /aria-busy="true"[^>]*>[\s\S]*?Connecting…/);
	assert.match(aiConnRendered, /class="secondary cancel-action[^"]*"[^>]*>Cancel<\/button>/);
});

test('ai() preserves Host AI fallback when active but short-circuits fallback and Settings if cancelled during refreshConnections()', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setFetch } = harness;
		api.user = {
			id: 'user-host-fallback',
			householdId: 'home-host-fallback',
			name: 'Barbara Liskov',
			email: 'liskov@example.test'
		};
		api.ready = true;
		api.kitchenLoaded = true;
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-mini' },
			accounts: []
		};
		api.kitchen.preferences.usePersonalAI = false;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-fallback';

		let aiCalls = 0;
		let releaseRefreshConnections!: () => void;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiCalls += 1;
				if (aiCalls === 1) {
					return Response.json(
						{ error: 'Shared Host AI is unavailable.', code: 'host_ai_unavailable' },
						{ status: 503 }
					);
				}
				const body = init?.body ? JSON.parse(String(init.body)) : {};
				assert.equal(body.provider, 'openai');
				assert.equal(body.apiKey, 'sk-personal-fallback');
				return Response.json({
					recipes: [makeRecipe('fallback-skillet', 'Personal Fallback Skillet')]
				});
			}
			if (url === '/api/connections/chatgpt') {
				return new Promise<Response>((resolve) => {
					releaseRefreshConnections = () =>
						resolve(
							Response.json({
								configured: true,
								mode: 'local',
								host: null,
								accounts: []
							})
						);
				});
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. Cancelling while refreshConnections() is probing Host AI status suppresses personal-AI retry and Settings popup.
		api.modal = 'generate';
		api.prompt = 'Quick chickpea curry';
		const cancelledRun = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(aiCalls, 1);
		api.cancelGenerate();
		releaseRefreshConnections();
		await cancelledRun;
		assert.equal(aiCalls, 1, 'must not retry with personal AI after cancellation');
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Quick chickpea curry');
		assert.equal(api.error, '');

		// 2. Non-cancelled Host AI unavailability still falls back to ready personal AI and clears custom prompt on success (#100/#127).
		aiCalls = 0;
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-mini' },
			accounts: []
		};
		const fallbackRun = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(aiCalls, 1);
		releaseRefreshConnections();
		await fallbackRun;
		assert.equal(aiCalls, 2, 'expected fallback retry with personal AI when not cancelled');
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === 'fallback-skillet'),
			true
		);
		assert.equal(api.prompt, '');
		assert.equal(api.modal, '');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte formats pantry and shopping quantities, renders sub-cent shopping input bounds, and disables Share list when visibleShopping is empty', async () => {
	const pantryRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'pantry';
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'oil', name: 'Olive oil', quantity: 0.333333, unit: 'cup', category: 'Pantry' },
				{ id: 'saffron', name: 'Saffron', quantity: 0.0025, unit: 'tsp', category: 'Spices' },
				{ id: 'flour', name: 'Flour', quantity: 1.004, unit: 'cup', category: 'Baking' }
			]
		};
	});
	assert.match(pantryRender.html, /class="pantry-amount[^"]*">0\.33 cup<\/span>/);
	assert.match(pantryRender.html, /class="pantry-amount[^"]*">0\.0025 tsp<\/span>/);
	assert.match(pantryRender.html, /class="pantry-amount[^"]*">1 cup<\/span>/);
	assert.doesNotMatch(pantryRender.html, /0\.333333|1\.004/);
	assert.equal(pantryRender.api.kitchen.pantry[0]?.quantity, 0.333333);
	assert.equal(pantryRender.api.kitchen.pantry[2]?.quantity, 1.004);

	const shoppingReadRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'shopping';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{ id: 's1', name: 'Milk', quantity: 1.666667, unit: 'L', checked: false },
				{ id: 's2', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: true },
				{ id: 's3', name: 'Flour', quantity: 1.001, unit: 'cup', checked: false }
			]
		};
	});
	assert.match(shoppingReadRender.html, /class="shopping-quantity[^"]*">1\.67 L<button/);
	assert.match(shoppingReadRender.html, /class="shopping-quantity[^"]*">0\.0025 tsp<button/);
	assert.match(shoppingReadRender.html, /class="shopping-quantity[^"]*">1 cup<button/);
	assert.doesNotMatch(shoppingReadRender.html, /1\.666667|1\.001/);
	assert.equal(shoppingReadRender.api.kitchen.shopping[2]?.quantity, 1.001);
	const enabledShareIdx = shoppingReadRender.html.indexOf('Share list</button>');
	assert.notEqual(enabledShareIdx, -1);
	const enabledShareButton = shoppingReadRender.html.slice(
		shoppingReadRender.html.lastIndexOf('<button', enabledShareIdx),
		enabledShareIdx
	);
	assert.equal(enabledShareButton.includes('disabled'), false);

	let editInitPromise: Promise<void> | undefined;
	const shoppingEditRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'shopping';
		const item = { id: 's1', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: false };
		api.kitchen = { ...dataMod.createNewUserState(), shopping: [item] };
		editInitPromise = api.startEditingShoppingItem(api.kitchen.shopping[0]);
	});
	await editInitPromise;
	assert.match(
		shoppingEditRender.html,
		/<input[^>]*aria-label="Quantity of Saffron"[^>]*type="number"[^>]*min="0\.000001"[^>]*max="1000000"[^>]*step="any"/
	);

	const allPurchasedHiddenRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'shopping';
		api.shoppingFilter = 'unpurchased';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [{ id: 'done-1', name: 'Garlic', quantity: 2, unit: 'clove', checked: true }]
		};
	});
	assert.equal(allPurchasedHiddenRender.api.visibleShopping.length, 0);
	const disabledShareIdx = allPurchasedHiddenRender.html.indexOf('Share list</button>');
	assert.notEqual(disabledShareIdx, -1);
	const disabledShareButton = allPurchasedHiddenRender.html.slice(
		allPurchasedHiddenRender.html.lastIndexOf('<button', disabledShareIdx),
		disabledShareIdx
	);
	assert.equal(disabledShareButton.includes('disabled'), true);
});

test('+page.svelte preserves sub-cent inline shopping edits and filters exportList by visibleShopping', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, downloads, navigatorState } = harness;
		api.ready = true;
		api.page = 'shopping';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{ id: 'oil', name: 'Olive oil', quantity: 0.333333, unit: 'cup', checked: false },
				{ id: 'saffron', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: true }
			]
		};

		// Sub-cent inline edit preserved and 7+ decimal edit rounded with roundShoppingQuantity.
		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraft({ quantity: 0.000001 });
		await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
		assert.equal(api.kitchen.shopping[1].quantity, 0.000001);

		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraft({ quantity: 0.0025 });
		await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
		assert.equal(api.kitchen.shopping[1].quantity, 0.0025);

		// Blank, zero, and negative edits fall back to prior valid quantity (0.0025).
		for (const invalidQty of [null, 0, -4]) {
			await api.startEditingShoppingItem(api.kitchen.shopping[1]);
			api.setShoppingDraft({ quantity: invalidQty });
			await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
			assert.equal(api.kitchen.shopping[1].quantity, 0.0025);
		}

		// Show all ('all') exports both unchecked and checked rows with formatted quantities while keeping 6-decimal state.
		const copiedTexts: string[] = [];
		navigatorState.clipboard = {
			writeText: async (text: string) => {
				copiedTexts.push(text);
			}
		};
		api.shoppingFilter = 'all';
		await api.exportList();
		assert.deepEqual(copiedTexts, ['☐ 0.33 cup Olive oil\n✓ 0.0025 tsp Saffron']);
		assert.equal(api.kitchen.shopping[0].quantity, 0.333333);

		// Hide purchased ('unpurchased') exports only visibleShopping (unpurchased rows).
		api.shoppingFilter = 'unpurchased';
		await api.exportList();
		assert.equal(copiedTexts.length, 2);
		assert.equal(copiedTexts[1], '☐ 0.33 cup Olive oil');

		// When all rows are checked under 'unpurchased', visibleShopping is empty and exportList / export-shopping no-op.
		api.kitchen.shopping[0].checked = true;
		assert.equal(api.visibleShopping.length, 0);
		await api.exportList();
		api.openButlerControl('export-shopping');
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(copiedTexts.length, 2);
		assert.equal(downloads.length, 0);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte formats shopping rows and exports while allowing 0.005 tsp and 6-decimal inline edits', async () => {
	const shoppingItems: AppState['shopping'] = [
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

	const renderedDisplay = renderPlannerHtml((planner) => {
		planner.page = 'shopping';
		planner.kitchen = {
			...dataMod.createNewUserState(),
			shopping: structuredClone(shoppingItems)
		};
	});
	assert.equal(renderedDisplay.html.includes('0.577325'), false);
	assert.match(renderedDisplay.html, /0\.58\s+cup/);
	assert.match(renderedDisplay.html, /0\.005\s+tsp/);

	const renderedEdit = renderPlannerHtml((planner) => {
		planner.page = 'shopping';
		planner.kitchen = {
			...dataMod.createNewUserState(),
			shopping: structuredClone(shoppingItems)
		};
		planner.setShoppingEditingForSsr(planner.kitchen.shopping[0]);
	});
	assert.match(
		renderedEdit.html,
		/<input[^>]*aria-label="Quantity of milk"[^>]*type="number"[^>]*min="0\.000001"[^>]*max="1000000"[^>]*step="any"/
	);

	const harness = createReactivePlanner();
	try {
		const { api, downloads } = harness;
		api.page = 'shopping';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: structuredClone(shoppingItems)
		};

		await api.exportList();
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-shopping.txt');
		assert.equal(downloads[0].content, '☐ 0.58 cup milk\n✓ 0.005 tsp saffron');
		// Plain-text export formats quantities without mutating 6-decimal internal precision
		assert.equal(api.kitchen.shopping[0].quantity, 0.577325);

		// Inline edit preserves sub-0.01 quantities (0.005 tsp) and rounds to 6 decimal places
		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraftQuantity(0.005);
		await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
		assert.equal(api.kitchen.shopping[1].quantity, 0.005);

		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraftQuantity(2);
		await api.cancelEditingShoppingItem();
		assert.equal(api.kitchen.shopping[1].quantity, 0.005);

		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(0.5773246);
		await api.finishEditingShoppingItem(api.kitchen.shopping[0]);
		assert.equal(api.kitchen.shopping[0].quantity, 0.577325);

		// Moving checked sub-0.01 / 6-decimal purchases into pantry preserves 6-decimal precision,
		// infers canonical categories, and preserves #173 blank-quantity fallback & row-switch auto-save in grouped view.
		api.kitchen.shopping[0].checked = true;
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 0);

		api.page = 'pantry';
		const milkLot = api.kitchen.pantry.find((item) => item.name === 'milk')!;
		const saffronLot = api.kitchen.pantry.find((item) => item.name === 'saffron')!;
		assert.equal(milkLot.quantity, 0.577325);
		assert.equal(milkLot.category, 'Dairy & eggs');
		assert.equal(saffronLot.quantity, 0.005);
		assert.equal(saffronLot.category, 'Spices');

		// Clearing quantity while renaming and switching rows auto-saves without zeroing 0.005 tsp stock;
		// explicit '0' depletes the second row and updates stock filter counts.
		await api.startPantryEdit(saffronLot);
		api.setPantryDraftFields({ name: 'Spanish saffron', quantity: '' });
		await api.startPantryEdit(milkLot);
		assert.equal(
			api.kitchen.pantry.find((item) => item.id === saffronLot.id)?.name,
			'Spanish saffron'
		);
		assert.equal(api.kitchen.pantry.find((item) => item.id === saffronLot.id)?.quantity, 0.005);

		api.setPantryDraftQuantity('0');
		await api.savePantryEdit(false);
		assert.equal(api.kitchen.pantry.find((item) => item.id === milkLot.id)?.quantity, 0);
		assert.deepEqual(api.pantryStockSummary, { total: 2, inStock: 1, depleted: 1 });
	} finally {
		harness.dispose();
	}
});

test('mounted RecipeDetail and RecipeEditor enforce serving validation on Share/Duplicate and surface 250-recipe limit alerts inline', async () => {
	// 1. Real RecipeDetail SSR for saved and unsaved recipes across valid and invalid servings
	const detailServerJs = ts.transpileModule(
		compile(readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8'), {
			filename: 'src/lib/components/RecipeDetail.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const dialogCloseServerJs = ts.transpileModule(
		compile(readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8'), {
			filename: 'src/lib/components/DialogCloseButton.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const modalDialogServerJs = ts.transpileModule(
		compile(readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'), {
			filename: 'src/lib/components/ModalDialog.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const toggleServerJs = ts.transpileModule(
		compile(readFileSync('src/lib/components/ToggleButton.svelte', 'utf8'), {
			filename: 'src/lib/components/ToggleButton.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const baseModMap = createModuleMap();
	const dialogCloseExports: { __esModule?: boolean; default?: any } = { __esModule: true };
	runInNewContext(dialogCloseServerJs, {
		exports: dialogCloseExports,
		Boolean,
		require: (id: string) => baseModMap[id]
	});
	const modalDialogExports: { __esModule?: boolean; default?: any } = { __esModule: true };
	runInNewContext(modalDialogServerJs, {
		exports: modalDialogExports,
		Boolean,
		require: (id: string) =>
			id === '#lib/components/DialogCloseButton.svelte' ? dialogCloseExports : baseModMap[id]
	});
	const toggleExports: { __esModule?: boolean; default?: any } = { __esModule: true };
	runInNewContext(toggleServerJs, {
		exports: toggleExports,
		require: (id: string) => baseModMap[id]
	});
	const detailExports: { default?: any } = {};
	runInNewContext(detailServerJs, {
		exports: detailExports,
		require: (id: string) => {
			if (id === '#lib/components/ModalDialog.svelte') return modalDialogExports;
			if (id === '#lib/components/ToggleButton.svelte') return toggleExports;
			return baseModMap[id];
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		JSON
	});

	const unsavedRecipe = { ...makeRecipe('unsaved-card', 'Crispy Tofu'), saved: false };
	const validDetailHtml = render(detailExports.default, {
		props: {
			recipe: unsavedRecipe,
			initialServings: 4,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			share: () => {},
			duplicate: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;
	assert.match(validDetailHtml, />\s*Share<\/button>/);
	assert.match(validDetailHtml, />\s*Duplicate<\/button>/);
	assert.doesNotMatch(validDetailHtml, />\s*Edit<\/button>/);

	const invalidDetailHtml = render(detailExports.default, {
		props: {
			recipe: unsavedRecipe,
			initialServings: 0,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			share: () => {},
			duplicate: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;
	assert.match(
		invalidDetailHtml,
		/<button[^>]*disabled=""[^>]*aria-describedby="servings-help recipe-servings-error"[^>]*>[\s\S]*?Share<\/button>/
	);
	assert.match(
		invalidDetailHtml,
		/<button[^>]*disabled=""[^>]*aria-describedby="servings-help recipe-servings-error"[^>]*>[\s\S]*?Duplicate<\/button>/
	);

	// 2. Real RecipeEditor client VM + SSR verifying inline storage limit alert when save throws
	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const hookedEditor = rawEditor.replace(
		'</script>',
		`
	(globalThis as any).__onEditorMount?.({
		submit: (event: SubmitEvent) => saveDraft(event),
		get uploadError() { return uploadError; }
	});
</script>`
	);
	const editorClientJs = ts.transpileModule(
		compile(hookedEditor.slice(0, hookedEditor.indexOf('</script>') + '</script>'.length), {
			filename: 'src/lib/components/RecipeEditor.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const editorExports: { default?: any } = {};
	let editorApi!: { submit: (event: SubmitEvent) => Promise<void>; readonly uploadError: string };
	const editorSandbox: Record<string, unknown> = {
		exports: editorExports,
		require: (id: string) =>
			id === './FormField.svelte' ? { default: noopComponent } : baseModMap[id],
		Error,
		Set,
		Array,
		Object,
		String,
		Number,
		Boolean,
		URL
	};
	editorSandbox.globalThis = editorSandbox;
	editorSandbox.__onEditorMount = (instance: typeof editorApi) => {
		editorApi = instance;
	};
	runInNewContext(editorClientJs, editorSandbox);

	const fullCollection = Array.from({ length: MAX_RECIPES }, (_, index) =>
		makeRecipe(`existing-${index}`)
	);
	const duplicateDraft = recipeCollectionMod.createDuplicateRecipeDraft(fullCollection[0], {
		id: 'overflow-copy',
		servings: 4
	});
	const disposeEditor = svelteClient.effect_root(() => {
		editorExports.default(null, {
			recipe: duplicateDraft,
			mode: 'create',
			canUploadCover: false,
			cancel: () => {},
			save: (draft: Recipe) => {
				const finalized = recipeCollectionMod.finalizeManualRecipe(draft);
				recipeCollectionMod.insertRecipes(fullCollection, [finalized]);
			}
		});
	});
	try {
		await editorApi.submit({ preventDefault: () => {} } as SubmitEvent);
		assert.match(editorApi.uploadError, /250 recipes/);
	} finally {
		disposeEditor();
	}

	// 3. Real RecipeEditor SSR + client VM immediately surfaces actionable validation for scaled >1,000,000 quantities and blocks submit
	const editorServerJs = ts.transpileModule(
		compile(rawEditor, {
			filename: 'src/lib/components/RecipeEditor.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const formFieldServerJs = ts.transpileModule(
		compile(readFileSync('src/lib/components/FormField.svelte', 'utf8'), {
			filename: 'src/lib/components/FormField.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const formFieldExports: { __esModule?: boolean; default?: any } = { __esModule: true };
	runInNewContext(formFieldServerJs, {
		exports: formFieldExports,
		Boolean,
		require: (id: string) => baseModMap[id]
	});
	const editorServerExports: { default?: any } = {};
	runInNewContext(editorServerJs, {
		exports: editorServerExports,
		require: (id: string) => {
			if (id === '#lib/components/ModalDialog.svelte') return modalDialogExports;
			if (id === './FormField.svelte') return formFieldExports;
			return baseModMap[id];
		},
		Error,
		Set,
		Array,
		Object,
		String,
		Number,
		Boolean,
		URL
	});

	const overflowSource: Recipe = {
		...makeRecipe('overflow-source', 'Poolish Starter'),
		servings: 1,
		ingredients: [{ name: 'Water', quantity: 600_000, unit: 'g' }]
	};
	const overflowDuplicateDraft = recipeCollectionMod.createDuplicateRecipeDraft(overflowSource, {
		id: 'overflow-scaled-draft',
		servings: 2
	});
	const overflowEditorHtml = render(editorServerExports.default, {
		props: {
			recipe: overflowDuplicateDraft,
			mode: 'create',
			canUploadCover: false,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	assert.match(overflowEditorHtml, /id="editor-ingredient-0-quantity"[^>]*aria-invalid="true"/);
	assert.match(
		overflowEditorHtml,
		/Ingredient 1 \(1,200,000 g\) exceeds the 1,000,000 limit\. Enter a quantity from 0\.000001 to 1,000,000/
	);
	assert.match(
		overflowEditorHtml,
		/<p class="error" role="alert">\s*Fix Quantity for ingredient 1 before saving\.\s*<\/p>/
	);

	let savedFromOverflowEditor = false;
	const disposeOverflowEditor = svelteClient.effect_root(() => {
		editorExports.default(null, {
			recipe: overflowDuplicateDraft,
			mode: 'create',
			canUploadCover: false,
			cancel: () => {},
			save: () => {
				savedFromOverflowEditor = true;
			}
		});
	});
	try {
		await editorApi.submit({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedFromOverflowEditor, false);
	} finally {
		disposeOverflowEditor();
	}
});

function createMockMobileCalendarGrid(dates: string[], initialScrollLeft = 0) {
	let scrollLeft = initialScrollLeft;
	const scrollCalls: Array<{ left: number; behavior?: string }> = [];
	const stride = 348; // 340px card + 8px gap on 390x844
	const clientWidth = 390;
	const scrollWidth = 16 + dates.length * 340 + Math.max(0, dates.length - 1) * 8 + 16; // 2460px
	const cards = dates.map((date, index) => ({
		dataset: { date },
		getBoundingClientRect: () => ({
			left: 16 + index * stride - scrollLeft,
			width: 340
		})
	}));
	return {
		isConnected: true,
		clientLeft: 0,
		clientWidth,
		scrollWidth,
		get scrollLeft() {
			return scrollLeft;
		},
		set scrollLeft(value: number) {
			scrollLeft = value;
		},
		scrollTo(opts: { left?: number; behavior?: string }) {
			if (typeof opts?.left === 'number') {
				scrollLeft = opts.left;
				scrollCalls.push({ left: opts.left, behavior: opts.behavior });
			}
		},
		getBoundingClientRect: () => ({ left: 0, width: clientWidth }),
		querySelectorAll: () => cards,
		querySelector: (selector: string) => (selector.includes('.today') ? (cards[0] ?? null) : null),
		scrollCalls
	};
}

test('pure planner helpers resolve visible day, default scheduling date, min bounds, and meal snapshots', () => {
	const weekDates = [
		'2026-11-23',
		'2026-11-24',
		'2026-11-25',
		'2026-11-26',
		'2026-11-27',
		'2026-11-28',
		'2026-11-29'
	];
	// Non-scrollable desktop grid returns undefined so weekStart / todayKey fallback applies.
	assert.equal(
		plannerMod.visibleCalendarDayDate({
			days: weekDates.map((date, i) => ({ date, dayLeft: i * 180 })),
			gridLeft: 0,
			clientLeft: 0,
			scrollPaddingStart: 0,
			scrollWidth: 1260,
			clientWidth: 1260
		}),
		undefined
	);

	// Swiped to Saturday (scrollLeft = 1740px on 390x844, Saturday card at x = 16px).
	assert.equal(
		plannerMod.visibleCalendarDayDate({
			days: weekDates.map((date, i) => ({ date, dayLeft: 16 + i * 348 - 1740 })),
			gridLeft: 0,
			clientLeft: 0,
			scrollPaddingStart: 16,
			scrollWidth: 2460,
			clientWidth: 390
		}),
		'2026-11-28'
	);

	// Clamped Sunday at maxLeft = 2070px resolves Sunday.
	assert.equal(
		plannerMod.visibleCalendarDayDate({
			days: weekDates.map((date, i) => ({ date, dayLeft: 16 + i * 348 - 2070 })),
			gridLeft: 0,
			clientLeft: 0,
			scrollPaddingStart: 16,
			scrollWidth: 2460,
			clientWidth: 390
		}),
		'2026-11-29'
	);

	// Default scheduling date clamps past days to todayKey and preserves future cards/weeks.
	assert.equal(
		plannerMod.defaultPlannerMealDate({
			visibleDate: '2026-11-28',
			weekStart: '2026-11-23',
			todayKey: '2026-11-25'
		}),
		'2026-11-28'
	);
	assert.equal(
		plannerMod.defaultPlannerMealDate({
			visibleDate: '2026-11-23',
			weekStart: '2026-11-23',
			todayKey: '2026-11-25'
		}),
		'2026-11-25'
	);
	assert.equal(
		plannerMod.defaultPlannerMealDate({
			visibleDate: undefined,
			weekStart: '2026-11-30',
			todayKey: '2026-11-25'
		}),
		'2026-11-30'
	);

	// Minimum date bounds: todayKey for new meals, min(originalDate, todayKey) for edits.
	assert.equal(plannerMod.minPlannerMealDate('2026-11-28'), '2026-11-28');
	assert.equal(plannerMod.minPlannerMealDate('2026-11-28', '2026-11-23'), '2026-11-23');
	assert.equal(plannerMod.minPlannerMealDate('2026-11-28', '2026-12-02'), '2026-11-28');

	const baseMeal = {
		id: 'm1',
		date: '2026-11-28',
		slot: 'Dinner',
		recipeId: 'r1',
		servings: 4
	};
	assert.equal(plannerMod.mealMatchesSnapshot({ ...baseMeal }, baseMeal), true);
	assert.equal(plannerMod.mealMatchesSnapshot({ ...baseMeal, servings: 2 }, baseMeal), false);
	assert.equal(plannerMod.mealMatchesSnapshot({ ...baseMeal, sample: true }, baseMeal), false);
});

test('+ Plan a meal pre-fills viewed future week or Saturday card, clamps past cards, and keeps weekOffset on submit', async () => {
	const harness = createReactivePlanner({ mobileViewport: true });
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-context', 'Weekend Focaccia');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: []
		};
		api.page = 'planner';
		await svelte.tick();

		// 1. On Next week (weekOffset = 1), + Plan a meal pre-fills Next week date and keeps weekOffset = 1 on submit.
		api.stepWeek(1);
		assert.equal(api.weekOffset, 1);
		const nextWeekDates = api.week.map((day) => api.dateKey(day));
		const nextGrid = createMockMobileCalendarGrid(nextWeekDates, 0);
		api.setCalendarGridForTest(nextGrid);

		api.openRecipePicker();
		assert.equal(api.mealDate, nextWeekDates[0]);
		api.choosePickedRecipe(recipe);
		assert.equal(api.modal, 'plan');
		assert.equal(api.mealDate, nextWeekDates[0]);

		await api.addMeal();
		assert.equal(api.weekOffset, 1);
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.date, nextWeekDates[0]);

		// 2. Swiped to Saturday of This week (or Next week when today is Sunday): pre-fills Saturday when >= todayKey, clamps past days to todayKey.
		const todayKey = api.dateKey(new Date());
		api.showCurrentWeek();
		const thisWeekDates = api.week.map((day) => api.dateKey(day));
		const saturdayThisWeek = thisWeekDates[5];
		const thisGrid = createMockMobileCalendarGrid(thisWeekDates, 1740);
		api.setCalendarGridForTest(thisGrid);

		api.openRecipePicker();
		api.choosePickedRecipe(recipe);
		assert.equal(api.mealDate, saturdayThisWeek < todayKey ? todayKey : saturdayThisWeek);

		// Swiped to Monday of Previous week clamps to todayKey.
		api.stepWeek(-1);
		const prevWeekDates = api.week.map((day) => api.dateKey(day));
		const prevGrid = createMockMobileCalendarGrid(prevWeekDates, 0);
		api.setCalendarGridForTest(prevGrid);
		api.openRecipePicker();
		api.choosePickedRecipe(recipe);
		assert.equal(api.mealDate, todayKey);
	} finally {
		harness.dispose();
	}
});

test('week controls, view-switch scroll restoration, and clearHouseholdViewState preserve and reset scroll cleanly', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner({ mobileViewport: true });
	try {
		const { api } = harness;
		api.kitchen = dataMod.createNewUserState();
		const todayKey = api.dateKey(new Date());

		// First entry into Meal planner centers today on weekOffset = 0.
		const initialDates = api.week.map((day) => api.dateKey(day));
		const todayIndex = initialDates.indexOf(todayKey);
		const expectedTodayScroll = Math.min(todayIndex * 348, 2460 - 390);
		const grid0 = createMockMobileCalendarGrid(initialDates, 0);
		api.setCalendarGridForTest(grid0);
		api.navigate('planner');
		await flushEffects();
		assert.equal(api.getPlannerVisitedForTest(), true);
		assert.equal(grid0.scrollLeft, expectedTodayScroll);

		// Swipe to Saturday (scrollLeft = 1740px), visit My pantry and Shopping list, and return to Meal planner.
		grid0.scrollLeft = 1740;
		api.recordCalendarScroll();
		api.navigate('pantry');
		await flushEffects();

		const remountedCurrentGrid = createMockMobileCalendarGrid(initialDates, 0);
		api.setCalendarGridForTest(remountedCurrentGrid);
		api.navigate('planner');
		await flushEffects();
		assert.equal(remountedCurrentGrid.scrollLeft, 1740);

		// Same restoration across Shopping list, Discover, and Saved recipes on Next week (weekOffset = 1).
		api.stepWeek(1);
		const nextDates = api.week.map((day) => api.dateKey(day));
		const futureGrid = createMockMobileCalendarGrid(nextDates, 1740);
		api.setCalendarGridForTest(futureGrid);
		api.recordCalendarScroll();

		for (const otherView of ['shopping', 'discover', 'saved']) {
			api.navigate(otherView);
			await flushEffects();
			const remountedFutureGrid = createMockMobileCalendarGrid(nextDates, 0);
			api.setCalendarGridForTest(remountedFutureGrid);
			api.navigate('planner');
			await flushEffects();
			assert.equal(remountedFutureGrid.scrollLeft, 1740);
		}

		// Stepping Previous week back to weekOffset === 0 centers today instead of leaving scrollLeft = 0.
		const steppedBackGrid = createMockMobileCalendarGrid(initialDates, 0);
		api.setCalendarGridForTest(steppedBackGrid);
		api.stepWeek(-1);
		assert.equal(api.weekOffset, 0);
		await flushEffects();
		assert.equal(steppedBackGrid.scrollLeft, expectedTodayScroll);

		// Tapping This week (showCurrentWeek) while swiped to Saturday re-centers today.
		steppedBackGrid.scrollLeft = 1740;
		api.recordCalendarScroll();
		api.showCurrentWeek();
		await flushEffects();
		assert.equal(steppedBackGrid.scrollLeft, expectedTodayScroll);

		// clearHouseholdViewState resets weekOffset, plannerVisited, and saved scroll positions.
		api.stepWeek(2);
		steppedBackGrid.scrollLeft = 1740;
		api.recordCalendarScroll();
		api.clearHouseholdViewState();
		assert.equal(api.weekOffset, 0);
		assert.equal(api.getPlannerVisitedForTest(), false);
		assert.equal(api.getPlannerScrollMapForTest().size, 0);
	} finally {
		harness.dispose();
	}
});

test('This week button SSR renders aria-current="date" and active class only when weekOffset === 0', () => {
	const currentHtml = renderPlannerHtml((api) => {
		api.weekOffset = 0;
	}).html;
	assert.match(
		currentHtml,
		/<button[^>]*class="text-button active"[^>]*aria-current="date"[^>]*>This week<\/button>/
	);

	const nextHtml = renderPlannerHtml((api) => {
		api.weekOffset = 1;
	}).html;
	assert.doesNotMatch(nextHtml, /aria-current="date"/);
	assert.match(nextHtml, /<button[^>]*class="text-button"[^>]*>This week<\/button>/);
});

test('addMeal and saveMealChanges support recipe swaps, min date guards, shopping reconciliation, and snapshot-guarded Undo', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const pasta = makeRecipe('r-pasta', 'Lemon Pasta');
		pasta.ingredients = [{ name: 'spaghetti', quantity: 200, unit: 'g' }];
		const tacos = makeRecipe('r-tacos', 'Black Bean Tacos');
		tacos.ingredients = [{ name: 'tortillas', quantity: 6, unit: 'item' }];

		const todayKey = api.dateKey(new Date());
		api.stepWeek(1);
		const futureMonday = api.dateKey(api.week[0]);
		const futureWednesday = api.dateKey(api.week[2]);
		api.showCurrentWeek();

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [pasta, tacos],
			meals: [],
			shopping: [
				{
					id: 'seed-week',
					name: 'placeholder',
					quantity: 1,
					unit: 'item',
					checked: false,
					sourceKey: `week:${futureMonday}`
				}
			]
		};

		// 1. Rejects past date like 2026-11-10 in addMeal, accepts >= todayKey, and exposes Undo that removes meal + refreshes shopping.
		api.planRecipe(pasta, 4, '2026-11-10');
		await flushEffects();
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.formSubmitted, true);
		assert.match(api.mealDateError, /today or a later date/i);

		api.mealDate = futureMonday;
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.toast, 'Meal scheduled.');
		assert.equal(typeof api.toastUndo, 'function');
		assert.ok(api.kitchen.shopping.some((item) => /spaghetti/i.test(item.name)));

		// Undo removes unchanged scheduled meal and clears its weekly shopping contribution.
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(
			api.kitchen.shopping.some((item) => /spaghetti/i.test(item.name)),
			false
		);

		// 2. Edit planned meal swaps recipeId, promotes sample, reconciles shopping, rejects dates < min(originalDate, todayKey), and reverts all fields on Undo.
		const sampleMeal: Meal = {
			id: 'meal-sample',
			date: futureMonday,
			slot: 'Lunch',
			recipeId: pasta.id,
			servings: 2,
			sample: true
		};
		api.kitchen = {
			...api.kitchen,
			meals: [sampleMeal],
			shopping: [
				{
					id: 'spaghetti-row',
					name: 'spaghetti',
					quantity: 100,
					unit: 'g',
					checked: false,
					sourceKey: `week:${futureMonday}`
				}
			]
		};

		api.editPlannedMeal(api.kitchen.meals[0]);
		await flushEffects();
		assert.equal(api.editingMealRecipeId, pasta.id);

		// Past date 2026-11-10 fails validation in editMeal.
		api.setPlannedDraft('2026-11-10', 'Dinner', 6, tacos.id);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0]?.recipeId, pasta.id);
		assert.match(api.mealDateError, /today or a later date/i);

		// Valid future Wednesday swap updates recipeId, slot, servings, strips sample, and refreshes weekly shopping.
		api.setPlannedDraft(futureWednesday, 'Dinner', 6, tacos.id);
		await api.saveMealChanges();
		const edited = api.kitchen.meals[0];
		assert.equal(edited?.recipeId, tacos.id);
		assert.equal(edited?.date, futureWednesday);
		assert.equal(edited?.slot, 'Dinner');
		assert.equal(edited?.servings, 6);
		assert.equal(edited?.sample, undefined);
		assert.equal(
			api.mealsByDateSlot.get(api.mealSlotKey(futureWednesday, 'Dinner'))?.[0]?.recipeId,
			tacos.id
		);
		assert.ok(api.kitchen.shopping.some((item) => /tortillas/i.test(item.name)));
		assert.equal(typeof api.toastUndo, 'function');

		// Undo restores recipeId, date, slot, servings, AND sample flag, and refreshes weekly shopping.
		api.toastUndo?.();
		const restored = api.kitchen.meals[0];
		assert.equal(restored?.recipeId, pasta.id);
		assert.equal(restored?.date, futureMonday);
		assert.equal(restored?.slot, 'Lunch');
		assert.equal(restored?.servings, 2);
		assert.equal(restored?.sample, true);
		assert.ok(api.kitchen.shopping.some((item) => /spaghetti/i.test(item.name)));
		assert.equal(
			api.kitchen.shopping.some((item) => /tortillas/i.test(item.name)),
			false
		);

		// Snapshot guard: if meal changed again after saveMealChanges, Undo refuses to clobber intervening edits.
		api.editPlannedMeal(api.kitchen.meals[0]);
		await flushEffects();
		api.setPlannedDraft(futureWednesday, 'Dinner', 4, tacos.id);
		await api.saveMealChanges();
		const staleUndo = api.toastUndo;
		api.kitchen.meals[0].servings = 8;
		staleUndo?.();
		assert.equal(api.kitchen.meals[0]?.servings, 8);
		assert.match(api.toast, /changed again/i);
		assert.ok(todayKey.length === 10);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte addIngredients and movePurchasedToPantry enforce 1,000-lot capacity toasts and restore undo snapshots', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const readToastUndo = () => api.toastUndo;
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
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry(),
			shopping: [{ id: 's-oil', name: 'olive oil', quantity: 1, unit: 'tbsp', checked: true }]
		};
		api.modal = 'pantry';
		api.stagedScanFile = stagedFile;
		api.pantryInput = '1 tbsp extra virgin olive oil, 1 cup milk, 2 avocados';
		await api.addIngredients();

		assert.equal(api.toast, 'Your pantry can hold up to 1,000 ingredients.');
		assert.equal(readToastUndo(), null);
		assert.equal(api.kitchen.pantry.length, 1_000);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-sample')?.quantity, 1);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-expiring')?.quantity, 1);
		assert.equal(api.pantryInput, '1 tbsp extra virgin olive oil, 1 cup milk, 2 avocados');
		assert.equal(api.stagedScanFile?.name, 'receipt.jpg');
		assert.equal(api.modal, 'pantry');

		// 2. addIngredients partial acceptance at 1,000 lots: preserves sub-0.01 quantities (0.005 tsp), merges
		// unexpired non-sample lot with 6-decimal precision, slices 100-char category, retires matching checked
		// shopping row, clears modal/input/stagedScanFile, and Undo restores both pantry & shopping.
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry().slice(0, 999),
			shopping: [
				{ id: 'checked-saffron', name: 'saffron', quantity: 0.005, unit: 'tsp', checked: true }
			]
		};
		const longBracketCategory = 'Spices'.padEnd(60, 'x');
		api.pantryInput = `0.005 tsp saffron [${longBracketCategory}], 0.5773246 staple-0, 1 tbsp olive oil`;
		await api.addIngredients();

		assert.equal(api.toast, '2 ingredients added to your pantry (1,000-ingredient limit reached).');
		assert.equal(api.pantryInput, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.pantry.length, 1_000);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1.577325);
		const addedSaffron = api.kitchen.pantry.find((item) => item.name === 'saffron');
		assert.ok(addedSaffron);
		assert.equal(addedSaffron.quantity, 0.005);
		assert.equal(addedSaffron.unit, 'tsp');
		assert.equal(addedSaffron.category, longBracketCategory);
		assert.equal(api.kitchen.shopping.length, 0);
		const undoAdd = readToastUndo();
		assert.ok(undoAdd);

		undoAdd();
		assert.equal(api.kitchen.pantry.length, 999);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.kitchen.shopping[0].id, 'checked-saffron');

		// 3. movePurchasedToPantry full overflow vs zero/sub-minimum quantity early returns (even at 1,000 lots),
		// then partial move with 0.005 / 6-decimal precision + Undo snapshot restoration.
		api.kitchen = {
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
		api.movePurchasedToPantry();
		assert.equal(api.toast, 'Your pantry can hold up to 1,000 ingredients.');
		assert.equal(readToastUndo(), null);
		assert.equal(api.kitchen.shopping.length, 2);

		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry(),
			shopping: [{ id: 'buy-zero', name: 'staple-0', quantity: 0, unit: 'each', checked: true }]
		};
		api.movePurchasedToPantry();
		assert.equal(api.toast, 'Enter a quantity above zero before moving purchased items.');
		assert.equal(readToastUndo(), null);
		assert.equal(api.kitchen.shopping.length, 1);

		api.kitchen = {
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
		api.movePurchasedToPantry();
		assert.equal(api.toast, '2 purchased items moved to your pantry.');
		assert.equal(api.kitchen.pantry.length, 1_000);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1.577325);
		assert.equal(api.kitchen.pantry.find((item) => item.name === 'saffron')?.quantity, 0.005);
		assert.deepEqual(
			api.kitchen.shopping.map((item) => item.id),
			['buy-overflow', 'keep-unchecked']
		);
		const undoMove = readToastUndo();
		assert.ok(undoMove);

		undoMove();
		assert.equal(api.kitchen.pantry.length, 999);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1);
		assert.deepEqual(
			api.kitchen.shopping.map((item) => item.id),
			['buy-saffron', 'buy-staple', 'buy-overflow', 'keep-unchecked']
		);
	} finally {
		harness.dispose();
	}
});

test('saveMealChanges rejects recipe and servings edits after a remote completion while editMeal stays open', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const pasta = makeRecipe('r-pasta-cooked', 'Garlic Spaghetti');
		pasta.servings = 2;
		pasta.ingredients = [{ name: 'spaghetti', quantity: 200, unit: 'g' }];
		const tacos = makeRecipe('r-tacos-swap', 'Crispy Fish Tacos');
		tacos.servings = 4;
		tacos.ingredients = [{ name: 'corn tortillas', quantity: 8, unit: 'item' }];

		api.stepWeek(1);
		const futureMonday = api.dateKey(api.week[0]);
		const futureWednesday = api.dateKey(api.week[2]);
		api.showCurrentWeek();

		const plannedMeal: Meal = {
			id: 'meal-remote-cook',
			date: futureMonday,
			slot: 'Dinner',
			recipeId: pasta.id,
			servings: 4
		};
		const baseline: AppState = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'pantry-spaghetti',
					name: 'spaghetti',
					quantity: 500,
					unit: 'g',
					category: 'Grains & pasta'
				}
			],
			recipes: [pasta, tacos],
			meals: [plannedMeal],
			shopping: [
				{
					id: 'week-seed',
					name: 'olive oil',
					quantity: 1,
					unit: 'bottle',
					checked: true,
					sourceKey: `week:${futureMonday}`
				}
			]
		};
		const testUser: User = {
			id: 'user-1',
			name: 'Alex',
			email: 'alex@example.com',
			householdId: 'house-1'
		};
		api.user = testUser;
		api.kitchen = structuredClone(baseline);
		api.ready = true;
		api.kitchenLoaded = true;

		const completedTimestamp = new Date('2026-11-30T02:20:00.000Z');
		const remoteCompletedState = workflowsMod.completeMeal(
			structuredClone(baseline),
			plannedMeal.id,
			{ deductPantry: true, leftoverServings: 1 },
			completedTimestamp
		);
		api.initKitchenSyncForTest(testUser, structuredClone(baseline), 'etag-v1');

		// 1. Open Edit planned meal before remote completion arrives.
		const staleUncompletedCopy: Meal = { ...api.kitchen.meals[0] };
		api.editPlannedMeal(api.kitchen.meals[0]);
		await flushEffects();
		assert.equal(api.modal, 'editMeal');
		assert.equal(api.editingMealId, plannedMeal.id);
		assert.equal(api.editingMealRecipeId, pasta.id);

		// 2. Apply remote completion while the edit dialog stays open (4 servings consume 400g spaghetti -> 100g left).
		api.adoptKitchen(remoteCompletedState);
		await flushEffects();
		assert.equal(api.modal, 'editMeal');
		assert.equal(api.kitchen.meals[0]?.completedAt, completedTimestamp.toISOString());
		assert.equal(api.kitchen.meals[0]?.leftoverServings, 1);
		assert.equal(api.kitchen.pantry[0]?.quantity, 100);

		// 3. Select a different recipe, date, slot, and servings in the still-open dialog and submit.
		api.setPlannedDraft(futureWednesday, 'Lunch', 6, tacos.id);
		await api.saveMealChanges();
		await flushEffects();

		// 4. Save is rejected: recorded cook recipe, servings, completion metadata, pantry deductions, and shopping stay intact.
		const afterSubmit = api.kitchen.meals[0];
		assert.equal(afterSubmit?.recipeId, pasta.id);
		assert.equal(afterSubmit?.servings, 4);
		assert.equal(afterSubmit?.date, futureMonday);
		assert.equal(afterSubmit?.slot, 'Dinner');
		assert.equal(afterSubmit?.completedAt, completedTimestamp.toISOString());
		assert.equal(afterSubmit?.leftoverServings, 1);
		assert.equal(api.kitchen.pantry[0]?.quantity, 100);
		assert.equal(
			api.kitchen.shopping.some((item) => /tortillas/i.test(item.name)),
			false
		);
		assert.equal(api.modal, '');
		assert.equal(api.editingMealId, '');
		assert.equal(api.editingMealRecipeId, '');
		assert.equal(api.formSubmitted, false);
		assert.equal(api.toast, 'This meal was already marked cooked.');
		assert.equal(api.toastUndo, null);

		// 5. Even a stale uncompleted meal object reference cannot reopen the editor once kitchen.meals marks it cooked.
		api.editPlannedMeal(staleUncompletedCopy);
		assert.equal(api.modal, '');
		assert.equal(api.editingMealId, '');
	} finally {
		harness.dispose();
	}
});

test('defaultPlannerShoppingRange and resolvePlannerShoppingPreset compute upcoming, rolling 7-day, and visible-week spans', () => {
	// Current week on Saturday 2026-10-24 (Mon 2026-10-19 .. Sun 2026-10-25)
	assert.deepEqual(defaultPlannerShoppingRange('2026-10-19', '2026-10-25', '2026-10-24'), {
		startDate: '2026-10-24',
		endDate: '2026-10-25'
	});
	// Future week (Mon 2026-10-26 .. Sun 2026-11-01) viewed on Saturday 2026-10-24
	assert.deepEqual(defaultPlannerShoppingRange('2026-10-26', '2026-11-01', '2026-10-24'), {
		startDate: '2026-10-26',
		endDate: '2026-11-01'
	});

	assert.deepEqual(
		resolvePlannerShoppingPreset('upcoming', '2026-10-26', '2026-11-01', '2026-10-24'),
		{ startDate: '2026-10-24', endDate: '2026-10-25' }
	);
	assert.deepEqual(
		resolvePlannerShoppingPreset('next7', '2026-10-19', '2026-10-25', '2026-10-24'),
		{ startDate: '2026-10-24', endDate: '2026-10-30' }
	);
	assert.deepEqual(
		resolvePlannerShoppingPreset('visibleWeek', '2026-10-26', '2026-11-01', '2026-10-24'),
		{ startDate: '2026-10-26', endDate: '2026-11-01' }
	);
});

test('+page.svelte planner shopping omits past uncompleted meals on Saturday, builds custom cross-week ranges, and renders Meal plan badges', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';

		const visibleMonday = api.dateKey(api.week[0]);
		const visibleTuesday = api.dateKey(api.week[1]);
		const visibleSaturday = api.dateKey(api.week[5]);
		const visibleSunday = api.dateKey(api.week[6]);
		const nextThursday = workflowsMod.addDaysToCalendarKey(visibleSaturday, 5);
		const saturdayNow = new Date(`${visibleSaturday}T12:00:00`);
		const nextExpiry = workflowsMod.addDaysToCalendarKey(visibleSunday, 2);

		const tuesdayTakeout = makeRecipe('r-tue', 'Skipped Stir Fry');
		tuesdayTakeout.servings = 2;
		tuesdayTakeout.ingredients = [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'ginger', quantity: 1, unit: 'tbsp' }
		];
		const sundayRoast = makeRecipe('r-sun', 'Sunday Roast');
		sundayRoast.servings = 2;
		sundayRoast.ingredients = [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'potato', quantity: 4, unit: 'each' }
		];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [tuesdayTakeout, sundayRoast],
			pantry: [
				{
					id: 'p-spinach',
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					category: 'Produce',
					expires: nextExpiry
				}
			],
			meals: [
				{
					id: 'm-tue',
					date: visibleTuesday,
					slot: 'Dinner',
					recipeId: tuesdayTakeout.id,
					servings: 2
				},
				{
					id: 'm-sun',
					date: visibleSunday,
					slot: 'Dinner',
					recipeId: sundayRoast.id,
					servings: 2
				}
			],
			shopping: []
		};

		// 1. Default Shop this week on Saturday starts at Saturday, omits uncompleted Tuesday, and retains spinach for Sunday
		api.shopPlannerDefault(saturdayNow);
		assert.equal(api.page, 'shopping');
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, unit, sourceKey }) => ({
				name,
				quantity,
				unit,
				sourceKey
			})),
			[
				{
					name: 'potato',
					quantity: 4,
					unit: 'each',
					sourceKey: `range:${visibleSaturday}..${visibleSunday}`
				}
			]
		);
		assert.equal(
			api.shoppingSourceLabel(`range:${visibleSaturday}..${visibleSunday}`),
			'Meal plan'
		);
		assert.equal(api.shoppingSourceLabel(`week:${visibleMonday}`), 'Meal plan');
		assert.equal(api.shoppingSourceLabel('recipe:r-sun'), 'Recipe');
		assert.equal(api.shoppingSourceLabel(undefined), 'Added by you');

		// 2. Date range picker presets, validation, Escape dismissal, and cross-week Saturday..Thursday submission
		api.page = 'planner';
		let toggleFocused = 0;
		api.setShoppingRangeToggleEl({
			focus: () => {
				toggleFocused++;
			}
		} as unknown as HTMLButtonElement);

		api.toggleShoppingRangePicker(saturdayNow);
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(api.shoppingRangeStart, visibleSaturday);
		assert.equal(api.shoppingRangeEnd, visibleSunday);

		api.applyShoppingRangePreset('next7', saturdayNow);
		assert.equal(api.shoppingRangeStart, visibleSaturday);
		assert.equal(api.shoppingRangeEnd, workflowsMod.addDaysToCalendarKey(visibleSaturday, 6));

		api.applyShoppingRangePreset('visibleWeek', saturdayNow);
		assert.equal(api.shoppingRangeStart, visibleMonday);
		assert.equal(api.shoppingRangeEnd, visibleSunday);

		// Invalid > 31 day range surfaces error and stays on planner
		api.shoppingRangeStart = '2026-10-01';
		api.shoppingRangeEnd = '2026-11-01';
		api.submitShoppingRange(undefined, saturdayNow);
		assert.match(api.shoppingRangeError, /up to 31 days/);
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(api.page, 'planner');

		// Escape closes the open date-range picker and restores focus to the toggle button
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(toggleFocused, 1);

		// Cross-week Saturday through next Thursday consolidates Sunday + Thursday meals with single-pass pantry offset
		api.kitchen.meals = [
			...api.kitchen.meals,
			{
				id: 'm-next-thu',
				date: nextThursday,
				slot: 'Dinner',
				recipeId: sundayRoast.id,
				servings: 2
			}
		];
		api.kitchen.shopping = [];
		api.toggleShoppingRangePicker(saturdayNow);
		api.shoppingRangeStart = visibleSaturday;
		api.shoppingRangeEnd = nextThursday;
		api.submitShoppingRange(undefined, saturdayNow);
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(api.page, 'shopping');
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, unit, sourceKey }) => ({
				name,
				quantity,
				unit,
				sourceKey
			})),
			[
				{
					name: 'potato',
					quantity: 8,
					unit: 'each',
					sourceKey: `range:${visibleSaturday}..${nextThursday}`
				},
				{
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					sourceKey: `range:${visibleSaturday}..${nextThursday}`
				}
			]
		);
	} finally {
		harness.dispose();
	}

	// 3. SSR rendering verifies open date-range picker controls and Meal plan badge on range:* shopping rows
	const { html: plannerHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.shoppingRangeOpen = true;
		ssrApi.shoppingRangeStart = '2026-10-24';
		ssrApi.shoppingRangeEnd = '2026-10-29';
	});
	assert.match(plannerHtml, /id="planner-shopping-range"/);
	assert.match(plannerHtml, /Upcoming this week/);
	assert.match(plannerHtml, /Next 7 days/);
	assert.match(plannerHtml, /Visible week/);
	assert.match(plannerHtml, /Start date/);
	assert.match(plannerHtml, /End date/);
	assert.match(plannerHtml, /Build shopping list/);

	const { html: shoppingHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'shopping';
		ssrApi.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{
					id: 'range-row',
					name: 'baby spinach',
					quantity: 2,
					unit: 'cup',
					checked: false,
					sourceKey: 'range:2026-10-24..2026-10-29'
				}
			]
		};
	});
	assert.match(shoppingHtml, /baby spinach/);
	assert.match(shoppingHtml, /Meal plan/);
});

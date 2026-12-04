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
import { calendarDayScrollLeft, weekOffsetFromStarts } from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import type { AppState, Meal, Recipe, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const { MAX_RECIPES } = recipeCollectionMod;

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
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
		openRecipePicker,
		choosePickedRecipe,
		planRecipe,
		addMeal,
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
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selected = value; },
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
		get toastUndo() { return toastUndo; },
		useLeftovers: (meal: Meal) => { meal.leftoverServings = 0; },
		rateRecipe: (recipe: Recipe, rating: number) => {
			recipe.rating = rating;
			kitchen.preferences.ratings = { ...(kitchen.preferences.ratings ?? {}), [recipe.id]: rating };
			kitchen.recipes = [...kitchen.recipes];
		},
		logout,
		set deletePassword(value: string) { deletePassword = value; },
		deleteAccount,
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(value: Recipe | null) { editingRecipe = value; },
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(value: 'create' | 'edit') { editingRecipeMode = value; },
		setRecipeEditor: (value: { requestCancel: () => void | Promise<void> } | undefined) => {
			recipeEditor = value as any;
		},
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(value: string) { resumeDialog = value; },
		get recipeToDelete() { return recipeToDelete; },
		set recipeToDelete(value: Recipe | null) { recipeToDelete = value; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(value: boolean) { butlerOpen = value; },
		setButlerChat: (value: { close: () => void | Promise<void> } | undefined) => {
			butlerChat = value as any;
		},
		get mobileNav() { return mobileNav; },
		set mobileNav(value: boolean) { mobileNav = value; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		closeRecipeDetail,
		closeRecipeEditor,
		closeDialog,
		handleWindowKeydown,
		askDeleteRecipe,
		scheduleVoiceIdleFocus,
		setVoiceStateForTest: (next: {
			target?: 'pantry' | 'import' | 'shopping' | '';
			starting?: boolean;
			retained?: boolean;
		}) => {
			if (next.target !== undefined) voiceTarget = next.target;
			if (next.starting !== undefined) voiceStarting = next.starting;
			if (next.retained !== undefined) voiceRetained = next.retained;
		},
		get voiceTarget() { return voiceTarget; },
		get voiceBusy() { return voiceBusy; },
		setPantryVoiceButton: (el: HTMLButtonElement | undefined) => {
			pantryVoiceButton = el;
		},
		exportKitchen,
		exportPendingChanges,
		exportList,
		openButlerControl,
		get shoppingFilter() { return shoppingFilter; },
		set shoppingFilter(value: 'all' | 'unpurchased') { shoppingFilter = value; },
		get visibleShopping() { return visibleShopping; },
		get editingShoppingDraft() { return editingShoppingDraft; },
		startEditingShoppingItem,
		finishEditingShoppingItem,
		applyShoppingEdit,
		cancelEditingShoppingItem,
		setShoppingDraft: (patch: Partial<{ name: string; quantity: number | null; unit: string }>) => {
			if (editingShoppingDraft) Object.assign(editingShoppingDraft, patch);
		},
		setShoppingDraftQuantity: (value: number | null) => {
			if (editingShoppingDraft) editingShoppingDraft.quantity = value;
		},
		setShoppingEditingForSsr: (item: AppState['shopping'][number]) => {
			editingShoppingId = item.id;
			editingShoppingDraft = {
				id: item.id,
				name: item.name,
				quantity: item.quantity,
				unit: item.unit
			};
		},
		startPantryEdit,
		savePantryEdit,
		cancelPantryEdit,
		handlePantryInputKeydown,
		commitInlineEdits,
		clearDepletedPantryItemsForTest: () => {
			if (!commitInlineEdits()) return;
			kitchen.pantry = kitchen.pantry.filter(
				(item) => !(Number.isFinite(item.quantity) && item.quantity <= 0)
			);
		},
		restockPantryItems,
		freshKitchen,
		flushKitchen,
		askButler,
		applyButler,
		generate,
		scanPantryPhoto,
		ai,
		get pantryDraftSubmitted() { return pantryDraftSubmitted; },
		get pantryDraftErrors() { return pantryDraftErrors; },
		set apiKey(value: string) { apiKey = value; },
		set prompt(value: string) { prompt = value; },
		set guestPersistenceReady(value: boolean) { guestPersistenceReady = value; },
		triggerToastUndo: () => { toastUndo?.(); },
		setPantryDraftQuantity: (value: string) => {
			if (pantryDraft) pantryDraft.quantity = value;
		},
		setPantryDraftName: (value: string) => {
			if (pantryDraft) pantryDraft.name = value;
		},
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get stagedScanFile() { return stagedScanFile; },
		set stagedScanFile(value: File | null) { stagedScanFile = value; },
		addIngredients,
		movePurchasedToPantry,
		get toast() { return toast; },
		get toastActionLabel() { return toastActionLabel; },
		get syncing() { return syncing; },
		get online() { return online; },
		set online(value: boolean) { online = value; },
		get ready() { return ready; },
		set ready(value: boolean) { ready = value; },
		get kitchenLoaded() { return kitchenLoaded; },
		set kitchenLoaded(value: boolean) { kitchenLoaded = value; },
		adoptKitchen,
		initKitchenSyncForTest: (initialUser: User, baseline: AppState, etag = 'etag-test') => {
			kitchenSync = createKitchenSync({
				storage: localStorage,
				getUser: () => user,
				getState: () => persistedKitchenSnapshot(),
				setState: (state) => {
					kitchen = sanitizeKitchenState(state);
				},
				onStatus: (status) => {
					syncReady = status.ready;
					pendingSync = status.pending;
					sendingSync = status.syncing;
					conflicts = status.conflicts;
					reviewedEtag = status.reviewedEtag;
					syncErrors = status.error;
				},
				transport: () => {
					throw new Error('Unused transport in export test');
				}
			});
			kitchenSync.initialize(initialUser, baseline, etag);
		}
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectPlannerHook(rawPageSource);
const serverJs = ts.transpileModule(
	compile(hookedPageSource, { filename: 'src/routes/+page.svelte', generate: 'server' }).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

const scriptEnd =
	hookedPageSource.indexOf('</script>', hookedPageSource.indexOf('<script lang="ts">')) +
	'</script>'.length;
const clientScriptJs = ts.transpileModule(
	compile(hookedPageSource.slice(0, scriptEnd), {
		filename: 'src/routes/+page.svelte',
		generate: 'client'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

type PlannerHarnessApi = {
	kitchen: AppState;
	page: string;
	user: User | null;
	runtimeAuthMode: 'local' | 'oidc' | 'proxy' | 'invalid' | null;
	runtimeLogoutUrl: string | null;
	authMetadataLoaded: boolean;
	readonly week: Date[];
	weekOffset: number;
	deductPantry: boolean;
	readonly plannedCookMealId: string;
	completeTodaysPlan: boolean;
	setCompleteTodaysPlan: (next: boolean) => void;
	readonly cookPlanError: string;
	cookedHistoryLimit: number;
	readonly recipesById: Map<string, Recipe>;
	readonly mealsByDateSlot: Map<string, Meal[]>;
	readonly completedMeals: Meal[];
	readonly renderableCompletedMeals: Meal[];
	readonly visibleCompletedMeals: Meal[];
	dateKey: (date: Date) => string;
	mealSlotKey: (date: string, slot: string) => string;
	formatCompletedDate: (
		value: string | undefined,
		formatter: Intl.DateTimeFormat,
		fallback?: string
	) => string;
	openRecipePicker: (slotTarget?: { date: string; slot: string }) => void;
	choosePickedRecipe: (recipe: Recipe) => void;
	planRecipe: (recipe: Recipe, servings?: number, initialDate?: string) => void;
	addMeal: (event?: SubmitEvent) => Promise<void>;
	openCookDialog: (meal: Meal) => void;
	openRecipeCookDialog: (recipe: Recipe, servings?: number) => void;
	markMealCooked: (event?: SubmitEvent) => Promise<void>;
	showMoreHistory: () => void;
	editPlannedMeal: (meal: Meal) => void;
	saveMealChanges: (event?: SubmitEvent) => Promise<void>;
	stepWeek: (delta: number) => void;
	showCurrentWeek: () => void;
	navigate: (id: string) => void;
	clearHouseholdViewState: () => void;
	recordCalendarScroll: () => void;
	setPlannedDraft: (date: string, slot: string, servings: number | null, recipeId?: string) => void;
	modal: string;
	selected: Recipe | null;
	selectedMealServings: number | undefined;
	selectedDetailTab: 'recipe' | 'nutrition';
	mealDate: string;
	mealSlot: string;
	plannedServings: number | null;
	editingMealRecipeId: string;
	pickingForSlot: boolean;
	readonly editingMealId: string;
	formSubmitted: boolean;
	readonly mealDateError: string;
	dialogFormEl: HTMLFormElement | undefined;
	calendarGrid: HTMLDivElement | undefined;
	setCalendarGridForTest: (value: any) => void;
	getPlannerScrollMapForTest: () => Map<number, number>;
	getPlannerVisitedForTest: () => boolean;
	editingShoppingId: string;
	readonly toastUndo: (() => void) | null;
	useLeftovers: (meal: Meal) => void;
	rateRecipe: (recipe: Recipe, rating: number) => void;
	logout: () => Promise<void>;
	deletePassword: string;
	deleteAccount: (event: SubmitEvent) => Promise<void>;
	editingRecipe: Recipe | null;
	editingRecipeMode: 'create' | 'edit';
	setRecipeEditor: (value: { requestCancel: () => void | Promise<void> } | undefined) => void;
	resumeDialog: string;
	recipeToDelete: Recipe | null;
	butlerOpen: boolean;
	setButlerChat: (value: { close: () => void | Promise<void> } | undefined) => void;
	mobileNav: boolean;
	pantryDraft: workflowsMod.PantryDraft | null;
	closeRecipeDetail: () => void;
	closeRecipeEditor: () => void;
	closeDialog: () => void;
	handleWindowKeydown: (event: KeyboardEvent) => void;
	askDeleteRecipe: (recipe: Recipe) => void;
	scheduleVoiceIdleFocus: (
		endedTarget: 'pantry' | 'import' | 'shopping' | '',
		restoreEl: HTMLElement | null
	) => void;
	setVoiceStateForTest: (next: {
		target?: 'pantry' | 'import' | 'shopping' | '';
		starting?: boolean;
		retained?: boolean;
	}) => void;
	readonly voiceTarget: 'pantry' | 'import' | 'shopping' | '';
	readonly voiceBusy: boolean;
	setPantryVoiceButton: (el: HTMLButtonElement | undefined) => void;
	exportKitchen: () => Promise<void>;
	exportPendingChanges: () => void;
	exportList: () => Promise<void>;
	openButlerControl: (target: string) => void;
	shoppingFilter: 'all' | 'unpurchased';
	readonly visibleShopping: AppState['shopping'];
	readonly editingShoppingDraft: {
		id: string;
		name: string;
		quantity: number | null;
		unit: string;
	} | null;
	startEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	finishEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	applyShoppingEdit: (item: AppState['shopping'][number]) => void;
	cancelEditingShoppingItem: () => Promise<void>;
	setShoppingDraft: (
		patch: Partial<{ name: string; quantity: number | null; unit: string }>
	) => void;
	setShoppingDraftQuantity: (value: number | null) => void;
	setShoppingEditingForSsr: (item: AppState['shopping'][number]) => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<boolean>;
	cancelPantryEdit: () => Promise<void>;
	handlePantryInputKeydown: (event: KeyboardEvent) => void;
	commitInlineEdits: () => boolean;
	clearDepletedPantryItemsForTest: () => void;
	restockPantryItems: (selectedIds?: string[]) => void;
	freshKitchen: () => void;
	flushKitchen: () => Promise<void>;
	askButler: (
		message: string,
		history: { role: 'user' | 'assistant'; content: string }[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<butlerChatMod.ButlerChatResult | null>;
	applyButler: (commands: unknown[], expectedSnapshot: string) => string;
	generate: (event?: SubmitEvent) => Promise<void>;
	scanPantryPhoto: (file: File, fromContinuation?: boolean) => Promise<void>;
	ai: (action: string, extra?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
	readonly pantryDraftSubmitted: boolean;
	readonly pantryDraftErrors: formValidationMod.PantryDraftValidation | null;
	apiKey: string;
	prompt: string;
	guestPersistenceReady: boolean;
	triggerToastUndo: () => void;
	setPantryDraftQuantity: (value: string) => void;
	setPantryDraftName: (value: string) => void;
	pantryInput: string;
	stagedScanFile: File | null;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	movePurchasedToPantry: () => void;
	readonly toast: string;
	readonly toastActionLabel: string;
	readonly syncing: boolean;
	online: boolean;
	ready: boolean;
	kitchenLoaded: boolean;
	adoptKitchen: (state: AppState) => void;
	initKitchenSyncForTest: (initialUser: User, baseline: AppState, etag?: string) => void;
};

const noopComponent = () => {};
const noopComponentModule = Object.assign(noopComponent, {
	__esModule: true,
	default: noopComponent
});
const iconProxy = new Proxy({}, { get: () => noopComponent });

function createModuleMap() {
	return {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': noopComponentModule,
		'#lib/components/DialogCloseButton.svelte': noopComponentModule,
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/components/ModalDialog.svelte': noopComponentModule,
		'#lib/components/MobileDrawer.svelte': noopComponentModule,
		'#lib/components/ToggleButton.svelte': noopComponentModule,
		'#lib/components/DisclosureButton.svelte': noopComponentModule,
		'#lib/components/RecipeDetail.svelte': noopComponentModule,
		'#lib/components/ButlerChat.svelte': noopComponentModule,
		'#lib/components/RecipeEditor.svelte': noopComponentModule,
		'#lib/components/SyncStatus.svelte': noopComponentModule,
		'#lib/components/AIConnection.svelte': noopComponentModule,
		'#lib/components/VoiceSettings.svelte': noopComponentModule,
		'#lib/components/RecipeImport.svelte': {
			__esModule: true,
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	} as Record<string, unknown>;
}

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'> {
	const store = new Map<string, string>();
	return new Proxy(store, {
		get(target, prop) {
			if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
			if (prop === 'setItem') return (key: string, value: string) => void target.set(key, value);
			if (prop === 'removeItem') return (key: string) => void target.delete(key);
			if (prop === 'clear') return () => target.clear();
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
	}) as unknown as Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>;
}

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

const modalDialogServerJs = ts.transpileModule(
	compile(readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'), {
		filename: 'src/lib/components/ModalDialog.svelte',
		generate: 'server'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

function renderPlannerHtml(setup: (api: PlannerHarnessApi) => void, customDate?: unknown) {
	const modMap = createModuleMap();
	const modalDialogExports: { default?: any } = {};
	runInNewContext(modalDialogServerJs, {
		exports: modalDialogExports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected ModalDialog dependency ${id}`);
		}
	});
	modMap['#lib/components/ModalDialog.svelte'] = modalDialogExports;
	const exports: { default?: any } = {};
	let captured!: PlannerHarnessApi;
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected planner dependency ${id}`);
		},
		Date: customDate ?? Date,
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
		Promise,
		URL,
		Response,
		Request,
		AbortController,
		AbortSignal,
		crypto,
		console,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage: makeMemoryStorage(),
		CSS: { escape: (value: string) => value },
		document: { querySelector: () => null },
		window: { location: { assign: () => {}, reload: () => {} } },
		navigator: { onLine: true }
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPlannerInit = (api: PlannerHarnessApi) => {
		captured = api;
		api.page = 'planner';
		setup(api);
	};
	runInNewContext(serverJs, sandbox);
	const rendered = render(exports.default, {
		props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
	});
	return { html: rendered.body, api: captured };
}

function createReactivePlanner(options?: {
	fetch?: typeof fetch;
	onLine?: boolean;
	mount?: boolean;
	mobileViewport?: boolean;
}) {
	const modMap = createModuleMap();
	const mountCleanups: Array<() => void> = [];
	if (options?.mount) {
		modMap.svelte = {
			...svelte,
			onMount: (fn: () => void | (() => void)) => {
				const cleanup = fn();
				if (typeof cleanup === 'function') mountCleanups.push(cleanup);
			}
		};
	}
	const exports: { default?: any } = {};
	let api!: PlannerHarnessApi;
	const assignedUrls: string[] = [];
	const focusedSelectors: string[] = [];
	const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
	const downloads: Array<{ filename: string; content: string; type: string }> = [];
	const blobUrls = new Map<string, { content: string; type: string }>();
	const storage = makeMemoryStorage();
	const navigatorState: Record<string, unknown> & { onLine: boolean } = {
		onLine: options?.onLine ?? true
	};
	let mobileViewport = Boolean(options?.mobileViewport);
	let fetchImpl: typeof fetch =
		options?.fetch ??
		(async () =>
			new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			}));
	const customUrl = Object.assign(
		function URLProxy(input: string | URL, base?: string | URL) {
			return new URL(input, base);
		},
		{
			createObjectURL: (blob: Blob) => {
				const token = `blob:test-${blobUrls.size + 1}`;
				blobUrls.set(token, { content: '', type: blob.type });
				void blob.text().then((text) => {
					const existing = blobUrls.get(token);
					if (existing) existing.content = text;
				});
				return token;
			},
			revokeObjectURL: () => {}
		}
	);
	class RecordedBlob {
		readonly textContent: string;
		readonly type: string;
		constructor(parts: Array<string>, init?: { type?: string }) {
			this.textContent = parts.join('');
			this.type = init?.type ?? '';
		}
		async text() {
			return this.textContent;
		}
	}
	customUrl.createObjectURL = (blob: unknown) => {
		const token = `blob:test-${blobUrls.size + 1}`;
		const recorded = blob as RecordedBlob;
		blobUrls.set(token, {
			content: typeof recorded?.textContent === 'string' ? recorded.textContent : '',
			type: typeof recorded?.type === 'string' ? recorded.type : ''
		});
		return token;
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
		Blob: RecordedBlob,
		CSS: { escape: (value: string) => value },
		Promise,
		URL: customUrl,
		Response,
		Request,
		AbortController,
		AbortSignal,
		crypto,
		console,
		setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
		clearTimeout,
		setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
		clearInterval,
		localStorage: storage,
		navigator: navigatorState,
		document: {
			visibilityState: 'visible',
			documentElement: {
				dataset: {},
				classList: { toggle: () => {} }
			},
			addEventListener: () => {},
			removeEventListener: () => {},
			getElementById: () => null,
			querySelector: (selector: string) => {
				if (
					selector.includes('[data-pantry-edit=') ||
					selector === '.pantry-row.editing .pantry-name-input' ||
					selector === '.pantry-row.editing input[type="number"]'
				) {
					return {
						focus: () => {
							focusedSelectors.push(selector);
						}
					};
				}
				if (selector === '.pantry-edit-form') {
					return {
						querySelector: (inner: string) =>
							api?.pantryDraftSubmitted
								? {
										closest: () => null,
										focus: () => {
											focusedSelectors.push(`.pantry-edit-form -> ${inner}`);
										}
									}
								: null
					};
				}
				return null;
			},
			createElement: (tag: string) => {
				const anchor = {
					tag,
					href: '',
					download: '',
					click: () => {
						const payload = blobUrls.get(anchor.href);
						downloads.push({
							filename: anchor.download,
							content: payload?.content ?? '',
							type: payload?.type ?? ''
						});
					}
				};
				return anchor;
			}
		},
		window: {
			localStorage: storage,
			location: {
				href: 'https://flavorithm.example/',
				pathname: '/',
				search: '',
				hash: '',
				assign: (url: string) => assignedUrls.push(url),
				reload: () => {}
			},
			history: {
				replaceState: () => {}
			},
			scrollTo: () => {},
			matchMedia: (query: string) => ({
				matches: mobileViewport && (query.includes('900px') || query.includes('650px')),
				media: query,
				addEventListener: () => {},
				removeEventListener: () => {}
			}),
			getComputedStyle: () => ({
				scrollPaddingInlineStart: '16px',
				scrollPaddingLeft: '16px'
			}),
			setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
			clearInterval,
			addEventListener: (type: string, handler: (...args: unknown[]) => void) => {
				const set = windowListeners.get(type) ?? new Set();
				set.add(handler);
				windowListeners.set(type, set);
			},
			removeEventListener: (type: string, handler: (...args: unknown[]) => void) => {
				windowListeners.get(type)?.delete(handler);
			}
		},
		fetch: (...args: Parameters<typeof fetch>) => fetchImpl(...args)
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPlannerInit = (instance: PlannerHarnessApi) => {
		api = instance;
	};
	runInNewContext(clientScriptJs, sandbox);
	const disposeEffects = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	return {
		api,
		assignedUrls,
		focusedSelectors,
		dispatchWindowEvent: (type: string, event: unknown = {}) => {
			for (const handler of windowListeners.get(type) ?? []) {
				handler(event);
			}
		},
		hasWindowListener: (type: string) => (windowListeners.get(type)?.size ?? 0) > 0,
		downloads,
		navigatorState,
		setFetch: (next: typeof fetch) => {
			fetchImpl = next;
		},
		setMobileViewport: (next: boolean) => {
			mobileViewport = next;
		},
		storage,
		dispose: () => {
			for (const cleanup of mountCleanups.splice(0)) cleanup();
			disposeEffects();
		}
	};
}

test('unmodified +page.svelte compiles cleanly and avoids linear recipe scans and per-item toLocaleDateString in planner', () => {
	const compiled = compile(rawPageSource, {
		filename: 'src/routes/+page.svelte',
		generate: 'server'
	});
	assert.equal(compiled.warnings.length, 0);

	const plannerStart = rawPageSource.indexOf("{:else if page === 'planner'}");
	const shoppingStart = rawPageSource.indexOf("{:else if page === 'shopping'}");
	assert.notEqual(plannerStart, -1);
	assert.notEqual(shoppingStart, -1);
	const plannerMarkup = rawPageSource.slice(plannerStart, shoppingStart);

	// Calendar slots and cooked history should not run linear recipes.find or per-row toLocaleDateString.
	const gridStart = plannerMarkup.indexOf('class="calendar-grid"');
	assert.notEqual(gridStart, -1);
	const gridAndHistory = plannerMarkup.slice(gridStart);
	assert.equal(gridAndHistory.includes('recipes.find'), false);
	assert.equal(gridAndHistory.includes('toLocaleDateString'), false);
});

test('planner partitions 1,000 meals and 250 recipes in one meal pass with slot grouping and zero linear recipe finds', () => {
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
	Object.defineProperty(recipes, 'find', {
		value: () => {
			recipeFindCalls++;
			throw new Error('planner should resolve recipes through recipesById instead of recipes.find');
		}
	});

	const { html, api } = renderPlannerHtml((planner) => {
		const weekDays = planner.week.map((day) => planner.dateKey(day));
		const baseMeals: Meal[] = [
			{
				id: 'slot-b1',
				date: weekDays[0],
				slot: 'Breakfast',
				recipeId: 'r-1',
				servings: 2
			},
			{
				id: 'slot-b2',
				date: weekDays[0],
				slot: 'Breakfast',
				recipeId: 'r-2',
				servings: 3,
				completedAt: '2026-11-16T08:30:00.000Z'
			},
			{
				id: 'slot-d1',
				date: weekDays[3],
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
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals: trackedMeals
		};
	}, CountingDate);

	assert.equal(mealIterations, 1, 'kitchen.meals should be scanned once per planner render');
	assert.equal(recipeFindCalls, 0, 'recipes.find should never be called in planner render');
	// Only the two week-range bounds in the toolbar heading use toLocaleDateString.
	assert.equal(toLocaleDateCalls, 2);
	// setup called dateKey 7 times; render called dateKey once for todayKey and once per day (7) = 15 total.
	assert.equal(getFullYearCalls, 15);

	const mondayKey = api.dateKey(api.week[0]);
	const thursdayKey = api.dateKey(api.week[3]);
	assert.deepEqual(
		Array.from(api.mealsByDateSlot.get(api.mealSlotKey(mondayKey, 'Breakfast')) ?? [], (m) => m.id),
		['slot-b1', 'slot-b2']
	);
	assert.deepEqual(
		Array.from(api.mealsByDateSlot.get(api.mealSlotKey(thursdayKey, 'Dinner')) ?? [], (m) => m.id),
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
	const recipes = Array.from({ length: 25 }, (_, index) =>
		makeRecipe(`rec-${index}`, `Meal Title ${String(index).padStart(2, '0')}`)
	);

	const meals: Meal[] = [];
	// Add 3 orphaned completed meals with the newest timestamps so they sit inside the top 20 of completedMeals.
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
	// Add 22 valid completed meals in scrambled order, including one malformed completedAt string.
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

	const { html, api } = renderPlannerHtml((planner) => {
		// Also place an orphaned meal and a malformed-timestamp cooked meal in the active calendar week.
		const todayKey = planner.dateKey(planner.week[0]);
		meals.push(
			{
				id: 'calendar-orphan',
				date: todayKey,
				slot: 'Breakfast',
				recipeId: 'missing-calendar-recipe',
				servings: 2
			},
			{
				id: 'calendar-bad-date',
				date: todayKey,
				slot: 'Dinner',
				recipeId: 'rec-24',
				servings: 2,
				completedAt: 'not-a-valid-date'
			}
		);
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals
		};
	});

	// Total completedMeals includes 3 orphaned + 22 valid + 1 calendar-bad-date = 26.
	assert.equal(api.completedMeals.length, 26);
	assert.match(html, />26 meals</);

	// Verify descending completedAt sort order.
	for (let i = 1; i < api.completedMeals.length; i++) {
		const prev = api.completedMeals[i - 1].completedAt ?? '';
		const curr = api.completedMeals[i].completedAt ?? '';
		assert.ok(prev.localeCompare(curr) >= 0, `expected ${prev} >= ${curr}`);
	}

	// Renderable completed meals exclude the 3 orphaned entries (23 renderable), so initial slice still has a full 20 rows.
	assert.equal(api.renderableCompletedMeals.length, 23);
	assert.equal(api.visibleCompletedMeals.length, 20);
	assert.equal((html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 20);
	assert.equal(html.includes('deleted-recipe-'), false);
	assert.equal(html.includes('missing-calendar-recipe'), false);

	// Malformed completedAt strings render safe fallbacks without throwing RangeError.
	assert.match(html, /<small class="cooked-badge[^"]*">Cooked<\/small>/);
	assert.match(html, /Unknown date · 2\s+servings/);
	assert.match(html, />Show more<\/button>/);

	// When total completedMeals > 20 (22) but renderable rows <= 20 (19), header shows 22 meals and hides Show more.
	const belowThreshold = renderPlannerHtml((planner) => {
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
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals: mixedMeals
		};
	});
	assert.match(belowThreshold.html, />22 meals</);
	assert.equal((belowThreshold.html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 19);
	assert.equal(belowThreshold.html.includes('>Show more</button>'), false);
});

test('incremental history slicing reveals 20 rows per click, preserves limit across edits, and resets on logout and deleteAccount', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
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
		// Include 2 orphaned meals at the very top to confirm reactive slicing still yields 20 -> 40 -> 45.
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

		api.page = 'planner';
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals
		};

		assert.equal(api.completedMeals.length, 47);
		assert.equal(api.renderableCompletedMeals.length, 45);
		assert.equal(api.cookedHistoryLimit, 20);
		assert.equal(api.visibleCompletedMeals.length, 20);
		assert.equal(api.visibleCompletedMeals[0].id, 'm-44');
		assert.equal(api.visibleCompletedMeals[19].id, 'm-25');

		// First "Show more" click reveals 20 older rows (40 total).
		api.showMoreHistory();
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);
		assert.equal(api.visibleCompletedMeals[39].id, 'm-5');

		// Leftover and rating edits preserve the expanded 40-row limit.
		const mealWithLeftovers = api.visibleCompletedMeals.find((m) => m.id === 'm-25')!;
		assert.equal(mealWithLeftovers.leftoverServings, 2);
		api.useLeftovers(mealWithLeftovers);
		assert.equal(mealWithLeftovers.leftoverServings, 0);
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);

		const targetRecipe = api.recipesById.get('r-0')!;
		api.rateRecipe(targetRecipe, 5);
		assert.equal(api.recipesById.get('r-0')?.rating, 5);
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);

		// Second "Show more" click reveals remaining 5 rows (limit 60, 45 visible).
		api.showMoreHistory();
		assert.equal(api.cookedHistoryLimit, 60);
		assert.equal(api.visibleCompletedMeals.length, 45);
		assert.equal(api.visibleCompletedMeals[44].id, 'm-0');

		// Verify SSR hides "Show more" once cookedHistoryLimit >= renderableCompletedMeals.length.
		const expandedRender = renderPlannerHtml((planner) => {
			planner.kitchen = { ...dataMod.createNewUserState(), recipes, meals };
			planner.cookedHistoryLimit = 60;
		});
		assert.equal((expandedRender.html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 45);
		assert.equal(expandedRender.html.includes('>Show more</button>'), false);

		// Local logout resets cookedHistoryLimit back to 20.
		api.user = {
			id: 'u-1',
			name: 'Alex',
			email: 'alex@example.test',
			householdId: 'h-1'
		};
		await api.logout();
		assert.equal(api.cookedHistoryLimit, 20);

		// Managed-auth logout also resets cookedHistoryLimit back to 20.
		api.cookedHistoryLimit = 60;
		api.runtimeAuthMode = 'oidc';
		api.runtimeLogoutUrl = 'https://idp.example.test/logout';
		api.authMetadataLoaded = true;
		await api.logout();
		assert.equal(api.cookedHistoryLimit, 20);
		assert.deepEqual(harness.assignedUrls, ['https://idp.example.test/logout']);

		// deleteAccount resets cookedHistoryLimit back to 20.
		api.runtimeAuthMode = 'local';
		api.cookedHistoryLimit = 40;
		api.user = {
			id: 'u-2',
			name: 'Sam',
			email: 'sam@example.test',
			householdId: 'h-2'
		};
		api.deletePassword = 'valid-password';
		await api.deleteAccount({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(api.cookedHistoryLimit, 20);
	} finally {
		harness.dispose();
	}
});

test('editing a planned meal updates mealsByDateSlot reactively', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-move', 'Moveable Pasta');
		const monday = api.dateKey(api.week[0]);
		const wednesday = api.dateKey(api.week[2]);
		const meal: Meal = {
			id: 'meal-move',
			date: monday,
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: [meal]
		};

		assert.equal(api.mealsByDateSlot.get(api.mealSlotKey(monday, 'Lunch'))?.length, 1);
		assert.equal(api.mealsByDateSlot.get(api.mealSlotKey(wednesday, 'Dinner')), undefined);

		api.editPlannedMeal(api.kitchen.meals[0]);
		api.setPlannedDraft(wednesday, 'Dinner', 4);
		api.saveMealChanges();

		assert.equal(api.mealsByDateSlot.get(api.mealSlotKey(monday, 'Lunch')), undefined);
		const moved = api.mealsByDateSlot.get(api.mealSlotKey(wednesday, 'Dinner'));
		assert.equal(moved?.length, 1);
		assert.equal(moved?.[0].servings, 4);
	} finally {
		harness.dispose();
	}
});

test('choosing a recipe for a planner slot keeps valid servings above 24', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-large-pot', 'Large Pot Pasta');
		recipe.servings = 250;
		const scheduledDate = '2026-11-23';
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [recipe], meals: [] };

		api.openRecipePicker({ date: scheduledDate, slot: 'Lunch' });
		api.choosePickedRecipe(recipe);

		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].date, scheduledDate);
		assert.equal(api.kitchen.meals[0].slot, 'Lunch');
		assert.equal(api.kitchen.meals[0].recipeId, recipe.id);
		assert.equal(api.kitchen.meals[0].servings, 250);
	} finally {
		harness.dispose();
	}
});

test('meal handlers enforce slot guards, focus invalid fields, and reset post-schedule UI state cleanly', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setMobileViewport } = harness;
		const recipe = makeRecipe('r-schedule', 'Roasted Squash');
		recipe.servings = 2;
		recipe.ingredients = [{ name: 'butternut squash', quantity: 2, unit: 'each' }];
		const otherRecipe = makeRecipe('r-other', 'Herb Focaccia');
		const monday = api.dateKey(api.week[0]);
		const friday = api.dateKey(api.week[4]);
		const nextWeekMondayDate = new Date(api.week[0]);
		nextWeekMondayDate.setDate(nextWeekMondayDate.getDate() + 7);
		const nextMonday = api.dateKey(nextWeekMondayDate);
		const nextWeekFridayDate = new Date(nextWeekMondayDate);
		nextWeekFridayDate.setDate(nextWeekFridayDate.getDate() + 4);
		const nextFriday = api.dateKey(nextWeekFridayDate);
		const twoWeeksMondayDate = new Date(nextWeekMondayDate);
		twoWeeksMondayDate.setDate(twoWeeksMondayDate.getDate() + 7);
		const twoWeeksMonday = api.dateKey(twoWeeksMondayDate);
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [],
			recipes: [recipe, otherRecipe],
			meals: [],
			shopping: []
		};

		let focusedCount = 0;
		const fakeForm = {
			querySelector: () => ({
				closest: () => null,
				scrollIntoView: () => {},
				focus: () => {
					focusedCount += 1;
				}
			})
		} as unknown as HTMLFormElement;
		api.dialogFormEl = fakeForm;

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
		setMobileViewport(true);
		const todayDate = api.dateKey(new Date());
		const targetScrollDate = friday > todayDate ? friday : nextFriday;
		const initialScheduledWeek = targetScrollDate === friday ? monday : nextMonday;
		const movedScheduledMonday = targetScrollDate === friday ? nextMonday : twoWeeksMonday;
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
		} as unknown as HTMLDivElement;

		api.page = 'discover';
		api.editingShoppingId = 'stale-shopping-item';
		api.selectedMealServings = 6;
		api.selectedDetailTab = 'nutrition';
		api.mealDate = targetScrollDate;
		api.mealSlot = 'Breakfast';
		api.plannedServings = 3;

		const addPromise = api.addMeal();
		// Synchronous state updates happen before any microtask yield, including #97's weekly shopping scope creation.
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].date, targetScrollDate);
		assert.equal(api.kitchen.meals[0].slot, 'Breakfast');
		assert.equal(api.kitchen.meals[0].servings, 3);
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, sourceKey }) => ({ name, quantity, sourceKey })),
			[{ name: 'butternut squash', quantity: 3, sourceKey: `week:${initialScheduledWeek}` }]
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
		await svelte.tick();
		await svelte.tick();
		assert.deepEqual(scrolledLefts, [1044]);

		// 5. saveMealChanges enforces slot guard + invalid-field focus, promotes sample meals and refreshes
		// both vacated and target weeks (#97), resets dialog state on valid save, and preserves selected/page.
		api.kitchen.meals[0].sample = true;
		const scheduledMeal = api.kitchen.meals[0];
		api.editingShoppingId = api.kitchen.shopping[0].id;
		api.page = 'recipes';
		api.selected = otherRecipe;
		api.selectedMealServings = 5;
		api.selectedDetailTab = 'nutrition';
		api.editPlannedMeal(scheduledMeal);
		api.setPlannedDraft(movedScheduledMonday, 'Midnight', 4);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].slot, 'Breakfast');
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft('', 'Lunch', null);
		await api.saveMealChanges();
		assert.equal(api.formSubmitted, true);
		assert.equal(focusedCount, 2);
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft(movedScheduledMonday, 'Lunch', 5);
		void api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].date, movedScheduledMonday);
		assert.equal(api.kitchen.meals[0].slot, 'Lunch');
		assert.equal(api.kitchen.meals[0].servings, 5);
		assert.equal(api.kitchen.meals[0].sample, undefined);
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, sourceKey }) => ({ name, quantity, sourceKey })),
			[{ name: 'butternut squash', quantity: 5, sourceKey: `week:${movedScheduledMonday}` }]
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

test('marking a meal cooked keeps pantry deduction opt-in', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-cook', 'Weeknight Pasta');
		recipe.ingredients = [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		];
		const firstMeal: Meal = {
			id: 'meal-cook-1',
			date: '2026-11-23',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: recipe.servings
		};
		const secondMeal: Meal = {
			id: 'meal-cook-2',
			date: '2026-11-24',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: recipe.servings
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
			recipes: [recipe],
			meals: [firstMeal, secondMeal],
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

		api.openCookDialog(firstMeal);
		assert.equal(api.deductPantry, false);

		await api.markMealCooked();
		assert.ok(api.kitchen.meals.find((item) => item.id === firstMeal.id)?.completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 4);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'checked-garlic')?.quantity, 2);
		assert.equal(api.deductPantry, false);

		api.openCookDialog(secondMeal);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		assert.equal(api.deductPantry, true);

		api.openCookDialog(secondMeal);
		assert.equal(api.deductPantry, false);

		api.deductPantry = true;
		await api.markMealCooked();
		assert.ok(api.kitchen.meals.find((item) => item.id === secondMeal.id)?.completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 3);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-garlic'),
			false
		);
		assert.equal(api.deductPantry, false);
	} finally {
		harness.dispose();
	}
});

test('direct recipe cook completion keeps pantry deduction opt-in and records Unscheduled history', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-direct-cook', 'Spontaneous Skillet');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
			meals: []
		};

		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.deductPantry, false);

		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].slot, 'Unscheduled');
		assert.equal(api.kitchen.meals[0].servings, 4);
		assert.ok(api.kitchen.meals[0].completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 4);

		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(api.kitchen.pantry[0].quantity, 3);
	} finally {
		harness.dispose();
	}
});

test('direct recipe cook dialog revalidates the captured planned meal ID on remote completion, move, or delete without falling through or picking another plan', async () => {
	const harness = createReactivePlanner();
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

		// User leaves "Complete today's planned lunch" selected and opts in to pantry deduction.
		api.deductPantry = true;

		// Sync marks firstPlan cooked while the dialog is open (after deducting 1 tbsp oil remotely).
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

		// Retrying submit without explicitly switching still blocks with zero state changes.
		focusedId = '';
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.equal(focusedId, 'cook-todays-plan');
		assert.equal(JSON.stringify(api.kitchen.meals), mealsBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);

		// Verify #cook-todays-plan template checkbox binds through setCompleteTodaysPlan (not raw completeTodaysPlan).
		const pageAst = parse(rawPageSource, { modern: true });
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
		walkAst(pageAst.fragment);
		assert.equal(foundCookTodaysPlanSetter, true);

		// Verify rendered dialog keeps the captured lunch checkbox visible (never disappearing or switching to dinner).
		const staleCapturedRender = renderPlannerHtml((planner) => {
			planner.kitchen = {
				...JSON.parse(JSON.stringify(api.kitchen)),
				meals: [{ ...firstPlan }, { ...secondPlan }]
			};
			planner.openRecipeCookDialog(recipe, 4);
			planner.deductPantry = true;
			planner.kitchen = JSON.parse(JSON.stringify(api.kitchen));
			planner.formSubmitted = true;
		});
		assert.ok(staleCapturedRender.html.includes('id="cook-todays-plan"'));
		assert.ok(staleCapturedRender.html.includes('Complete today’s planned lunch'));
		assert.equal(staleCapturedRender.html.includes('Complete today’s planned dinner'), false);
		assert.ok(staleCapturedRender.html.includes('id="cook-todays-plan-error"'));
		assert.match(staleCapturedRender.html, /<input[^>]*id="cook-deduct"[^>]*checked/);

		// Switching the completion target in rendered dialog clears #cook-deduct without touching deductPantry.
		const switchedTargetRender = renderPlannerHtml((planner) => {
			planner.kitchen = {
				...JSON.parse(JSON.stringify(api.kitchen)),
				meals: [{ ...firstPlan }, { ...secondPlan }]
			};
			planner.openRecipeCookDialog(recipe, 4);
			planner.deductPantry = true;
			planner.kitchen = JSON.parse(JSON.stringify(api.kitchen));
			planner.formSubmitted = true;
			planner.completeTodaysPlan = false;
		});
		assert.doesNotMatch(switchedTargetRender.html, /<input[^>]*id="cook-deduct"[^>]*checked/);

		// Switch from the stale plan and submit WITHOUT touching deductPantry:
		// changing the completion target clears deductPantry so pantry stock and checked rows stay preserved.
		assert.equal(api.deductPantry, true);
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);
		assert.equal(api.cookPlanError, '');
		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 3);
		assert.equal(api.kitchen.meals[2].slot, 'Unscheduled');
		assert.ok(api.kitchen.meals[2].completedAt);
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
			meals: [api.kitchen.meals[0], staleOptInPlan, secondPlan, api.kitchen.meals[2]]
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

		// Switching clears deductPantry; toggling back to planned also clears any unscheduled opt-in.
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		api.completeTodaysPlan = true;
		assert.equal(api.deductPantry, false);
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);

		// Explicit fresh opt-in on the unscheduled cook deducts pantry stock and retires uncovered recipe:* checked rows.
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 5);
		assert.equal(api.kitchen.meals[4].slot, 'Unscheduled');
		assert.ok(api.kitchen.meals[4].completedAt);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);
		assert.equal(api.kitchen.pantry[0].quantity, 2);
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
	const todayMonday = weekStartForTest('2026-11-19'); // Thursday -> 2026-11-16
	assert.equal(todayMonday, '2026-11-16');

	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-16'), todayMonday), 0);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-22'), todayMonday), 0);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-24'), todayMonday), 1);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-15'), todayMonday), -1);

	// Across US fall-back DST boundary (2026-11-01) and spring-forward DST boundary (2026-03-08)
	assert.equal(
		weekOffsetFromStarts(weekStartForTest('2026-11-04'), weekStartForTest('2026-10-28')),
		1
	);
	assert.equal(
		weekOffsetFromStarts(weekStartForTest('2026-03-11'), weekStartForTest('2026-03-04')),
		1
	);

	// Invalid date strings fall back safely to 0
	assert.equal(weekOffsetFromStarts('not-a-date', todayMonday), 0);
});

test('calendarDayScrollLeft preserves phone 16px inline snap gutter and handles existing scrollLeft', () => {
	// 390px phone viewport: grid has margin 0 -16px, padding 0 16px, scroll-padding-inline 16px,
	// 340px cards with 8px gap -> stride 348px; scrollWidth = 16 + 7*340 + 6*8 + 16 = 2460, clientWidth = 390
	const phoneMetrics = {
		gridLeft: 0,
		clientLeft: 0,
		scrollPaddingStart: 16,
		scrollWidth: 2460,
		clientWidth: 390
	};

	// Monday (index 0) at scrollLeft = 0 -> left = 0
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 16 }), 0);

	// Thursday (index 3) at scrollLeft = 0 -> dayLeft = 16 + 3*348 = 1060 -> left = 1044
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 1060 }), 1044);

	// Returning to Thursday when currently scrolled to Sunday (scrollLeft = 2070):
	// dayLeft in viewport is 1060 - 2070 = -1010 -> still computes exact left = 1044
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 2070, dayLeft: -1010 }), 1044);

	// Sunday (index 6) clamps cleanly to maxLeft = 2460 - 390 = 2070
	assert.equal(
		calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 16 + 6 * 348 }),
		2070
	);
});

test('calendarDayScrollLeft aligns tablet cards inside border-left and clamps at max scroll', () => {
	// 768px tablet viewport: 1px border-left, 0 inline padding, 164px cards, 0 gap
	const tabletMetrics = {
		gridLeft: 218,
		clientLeft: 1,
		scrollPaddingStart: 0,
		scrollWidth: 1148,
		clientWidth: 520
	};

	// Wednesday (index 2): dayLeft = 219 + 2*164 = 547 -> left = 328
	assert.equal(calendarDayScrollLeft({ ...tabletMetrics, scrollLeft: 0, dayLeft: 547 }), 328);

	// Sunday (index 6): rawLeft = 984 -> clamped to 1148 - 520 = 628
	assert.equal(
		calendarDayScrollLeft({ ...tabletMetrics, scrollLeft: 0, dayLeft: 219 + 6 * 164 }),
		628
	);
});

test('closeRecipeDetail and closeRecipeEditor isolate state from modal closeDialog branches', () => {
	assert.match(rawPageSource, /<RecipeDetail[\s\S]*?\bclose=\{closeRecipeDetail\}/);
	assert.match(rawPageSource, /<RecipeEditor[\s\S]*?\bcancel=\{closeRecipeEditor\}/);

	const { api, dispose } = createReactivePlanner();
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
	const { api, dispose } = createReactivePlanner();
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
	}
});

test('+page.svelte exportKitchen commits inline edits, merges account state, and distinguishes 401 expiry and offline modes', async () => {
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
	}
});

test('+page.svelte startPantryEdit and savePantryEdit commit valid row switches, merge undated lots, keep explicit 0 depleted, and block or cancel invalid drafts', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, focusedSelectors } = harness;
		api.page = 'pantry';
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'oil-base',
					name: 'Olive Oil',
					quantity: 8,
					unit: 'tbsp',
					category: 'Pantry'
				},
				{
					id: 'oil-dup',
					name: 'olive oil',
					quantity: 0.5,
					unit: 'cup',
					category: 'Oils & condiments',
					sample: true
				},
				{
					id: 'milk-dated',
					name: 'Whole milk',
					quantity: 2,
					unit: 'cups',
					category: 'Dairy',
					expires: '2026-12-20'
				}
			]
		};

		// 1. Editing oil-dup (sample -> 1 cup = 16 tbsp) and switching to milk-dated commits & merges into oil-base (24 tbsp).
		await api.startPantryEdit(api.kitchen.pantry[1]);
		api.setPantryDraftQuantity('1');
		await api.startPantryEdit(api.kitchen.pantry[2]);

		assert.equal(api.pantryDraft?.id, 'milk-dated');
		assert.equal(api.kitchen.pantry.length, 2);
		assert.deepEqual(api.kitchen.pantry[0], {
			id: 'oil-base',
			name: 'Olive Oil',
			quantity: 24,
			unit: 'tbsp',
			category: 'Oils & condiments'
		});

		// 2. Blank quantity blocks switching rows, keeps active draft open, and focuses invalid input.
		api.setPantryDraftQuantity('');
		focusedSelectors.length = 0;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.equal(api.pantryDraft?.id, 'milk-dated');
		assert.equal(api.pantryDraftSubmitted, true);
		assert.equal(api.pantryDraftErrors?.quantity, 'Enter an amount from 0 to 1,000,000.');
		assert.equal(
			focusedSelectors.some((sel) => sel.startsWith('.pantry-edit-form ->')),
			true
		);

		// 3. Escape / Cancel discards invalid draft and clears error state without changing kitchen.pantry.
		focusedSelectors.length = 0;
		api.handlePantryInputKeydown({
			key: 'Escape',
			preventDefault: () => {},
			stopPropagation: () => {}
		} as unknown as KeyboardEvent);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.pantryDraft, null);
		assert.equal(api.pantryDraftSubmitted, false);
		assert.equal(api.pantryDraftErrors, null);
		assert.equal(api.kitchen.pantry[1]?.quantity, 2);
		assert.ok(
			focusedSelectors.includes('.pantry-row:not([inert]) [data-pantry-edit="milk-dated"]')
		);

		// 4. Explicit 0 saves cleanly as depleted without merging, and savePantryEdit restores focus to surviving row on merge.
		await api.startPantryEdit(api.kitchen.pantry[1]);
		api.setPantryDraftQuantity('0');
		const savedZero = await api.savePantryEdit(true);
		assert.equal(savedZero, true);
		assert.equal(api.kitchen.pantry[1]?.quantity, 0);

		api.kitchen.pantry.push({
			id: 'oil-extra',
			name: 'olive oil',
			quantity: 0.25,
			unit: 'cup',
			category: 'Oils & condiments'
		});
		focusedSelectors.length = 0;
		await api.startPantryEdit(api.kitchen.pantry[2]);
		const savedMerge = await api.savePantryEdit(true);
		assert.equal(savedMerge, true);
		assert.equal(api.kitchen.pantry.length, 2);
		assert.equal(api.kitchen.pantry[0]?.quantity, 28);
		assert.ok(focusedSelectors.includes('.pantry-row:not([inert]) [data-pantry-edit="oil-base"]'));
	} finally {
		harness.dispose();
	}
});

test('+page.svelte workflows abort on blank pantryDraft and commit valid drafts before sample cleanup Undo', async () => {
	let fetchCalls = 0;
	const harness = createReactivePlanner({
		fetch: (async () => {
			fetchCalls += 1;
			return Response.json({ ok: true });
		}) as typeof fetch
	});
	try {
		const { api, downloads } = harness;
		api.page = 'pantry';
		api.kitchen = dataMod.createInitialState();
		api.kitchen.pantry.push({
			id: 'depleted-pepper',
			name: 'black pepper',
			quantity: 0,
			unit: 'tsp',
			category: 'Spices'
		});

		const eggs = api.kitchen.pantry.find((item) => item.id === 'pantry-eggs')!;
		await api.startPantryEdit(eggs);
		api.setPantryDraftQuantity('');

		// Blank draft aborts Clear depleted items, restockPantryItems, freshKitchen, exportKitchen, flushKitchen, navigate, generate, scanPantryPhoto, and askButler
		api.clearDepletedPantryItemsForTest();
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'depleted-pepper'),
			true
		);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'pantry-eggs')?.quantity, 4);

		api.restockPantryItems();
		assert.equal(api.kitchen.shopping.length, 0);

		api.freshKitchen();
		assert.equal(workflowsMod.hasSampleData(api.kitchen), true);

		await api.exportKitchen();
		assert.equal(downloads.length, 0);

		await assert.rejects(
			() => api.flushKitchen(),
			/Fix the highlighted pantry item before continuing/
		);

		api.navigate('discover');
		assert.equal(api.page, 'pantry');

		await api.generate();
		await api.scanPantryPhoto({ type: 'image/png', size: 128 } as File);
		const butlerAborted = await api.askButler('Plan dinner', []);
		assert.equal(butlerAborted, null);
		assert.equal(fetchCalls, 0);

		// Valid edit on sample eggs (4 -> 12) commits and promotes before freshKitchen, and Undo restores both promoted eggs and cleared samples
		api.setPantryDraftQuantity('12');
		api.freshKitchen();
		assert.equal(api.pantryDraft, null);
		assert.equal(workflowsMod.hasSampleData(api.kitchen), false);
		assert.deepEqual(
			api.kitchen.pantry.map((item) => ({ id: item.id, quantity: item.quantity })),
			[
				{ id: 'pantry-eggs', quantity: 12 },
				{ id: 'depleted-pepper', quantity: 0 }
			]
		);

		api.triggerToastUndo();
		assert.equal(workflowsMod.hasSampleData(api.kitchen), true);
		const restoredEggs = api.kitchen.pantry.find((item) => item.id === 'pantry-eggs');
		assert.equal(restoredEggs?.quantity, 12);
		assert.equal(restoredEggs?.sample, undefined);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte overlays valid pantryDraft during guest persistence and pagehide while ignoring invalid drafts on reload', async () => {
	const harness = createReactivePlanner({
		mount: true,
		fetch: (async (input) => {
			if (input === '/api/auth') {
				return Response.json({ user: null, authMode: 'local', loginUrl: null, logoutUrl: null });
			}
			return Response.json({ providers: [] });
		}) as typeof fetch
	});
	try {
		const { api, storage, dispatchWindowEvent, hasWindowListener } = harness;
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));

		assert.equal(hasWindowListener('pagehide'), true);
		api.user = null;
		api.ready = true;
		api.guestPersistenceReady = true;
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'rice-1', name: 'Jasmine rice', quantity: 2, unit: 'cups', category: 'Grains' },
				{ id: 'rice-2', name: 'jasmine rice', quantity: 1, unit: 'cup', category: 'Grains' }
			]
		};
		svelte.flushSync();

		// 1. Typing a valid draft (without saving) overlays merged pantry into guest storage & pagehide while keeping pantryDraft open
		await api.startPantryEdit(api.kitchen.pantry[1]);
		api.setPantryDraftQuantity('3');
		svelte.flushSync();
		dispatchWindowEvent('pagehide');

		assert.equal(api.pantryDraft?.id, 'rice-2');
		assert.equal(api.kitchen.pantry.length, 2, 'live rows stay unmerged while editing');
		const persistedValid = JSON.parse(storage.getItem('flavorithm-guest-kitchen') ?? 'null');
		assert.equal(persistedValid?.pantry?.length, 1);
		assert.equal(persistedValid?.pantry?.[0]?.id, 'rice-1');
		assert.equal(persistedValid?.pantry?.[0]?.quantity, 5);

		// 2. Clearing draft to blank (invalid) ignores invalid draft on reload / pagehide and persists baseline kitchen
		api.setPantryDraftQuantity('');
		svelte.flushSync();
		dispatchWindowEvent('pagehide');

		const persistedInvalid = JSON.parse(storage.getItem('flavorithm-guest-kitchen') ?? 'null');
		assert.equal(persistedInvalid?.pantry?.length, 2);
		assert.equal(persistedInvalid?.pantry?.[0]?.quantity, 2);
		assert.equal(persistedInvalid?.pantry?.[1]?.quantity, 1);
	} finally {
		harness.dispose();
	}
	assert.equal(harness.hasWindowListener('pagehide'), false);
});

test('+page.svelte stages valid signed-in pantryDraft on pagehide before releasing the sync writer lease', async () => {
	const initialState = {
		...dataMod.createNewUserState(),
		pantry: [{ id: 'oats-1', name: 'Rolled oats', quantity: 2, unit: 'cups', category: 'Grains' }]
	};
	const harness = createReactivePlanner({
		mount: true,
		fetch: (async (input) => {
			if (input === '/api/auth') {
				return Response.json({
					user: {
						id: 'chef-1',
						name: 'Chef',
						email: 'chef@example.test',
						householdId: 'home-1',
						emailVerified: true
					},
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (input === '/api/state') {
				return new Response(
					JSON.stringify({
						state: initialState,
						userId: 'chef-1',
						householdId: 'home-1'
					}),
					{
						status: 200,
						headers: { 'Content-Type': 'application/json', etag: '"etag-1"' }
					}
				);
			}
			if (input === '/api/connections/chatgpt') {
				return Response.json({ connected: false, accounts: [] });
			}
			return Response.json({ providers: [] });
		}) as typeof fetch
	});
	try {
		const { api, storage, dispatchWindowEvent, navigatorState } = harness;
		for (let i = 0; i < 6; i += 1) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		svelte.flushSync();

		const leaseKeys = () =>
			Object.keys(storage).filter((key) => key.startsWith('flavorithm-writer-lease:v1:'));
		assert.equal(leaseKeys().length, 1, 'active writer lease held after hydration');
		assert.equal(storage.getItem('flavorithm-pending:chef-1:home-1'), null);

		// Unmodified signed-in pagehide treats state as sync echo and releases the writer lease
		dispatchWindowEvent('pagehide');
		assert.equal(storage.getItem('flavorithm-pending:chef-1:home-1'), null);
		assert.equal(leaseKeys().length, 0, 'writer lease released on pagehide');

		// Restoring tab and editing a valid pantryDraft stages the draft on pagehide and still releases lease
		dispatchWindowEvent('pageshow');
		assert.equal(leaseKeys().length, 1);
		navigatorState.onLine = false;
		dispatchWindowEvent('offline');

		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('4.5');
		dispatchWindowEvent('pagehide');

		const pending = JSON.parse(storage.getItem('flavorithm-pending:chef-1:home-1') ?? 'null');
		assert.equal(pending?.local?.pantry?.[0]?.quantity, 4.5);
		assert.equal(leaseKeys().length, 0, 'writer lease released after staging draft on pagehide');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte commits valid pantryDraft before askButler and reconciles open pantryDraft across applyButler and Undo', async () => {
	const aiBodies: Array<Record<string, any>> = [];
	const harness = createReactivePlanner({
		fetch: (async (input, init) => {
			if (input === '/api/ai') {
				const parsed = JSON.parse(String(init?.body));
				aiBodies.push(parsed);
				return Response.json({ reply: 'Done.', commands: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch
	});
	try {
		const { api } = harness;
		api.user = {
			id: 'chef-1',
			name: 'Chef',
			email: 'chef@example.test',
			householdId: 'home-1'
		};
		api.apiKey = 'sk-test';
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'oil', name: 'olive oil', quantity: 1, unit: 'cup', category: 'Oils' },
				{ id: 'garlic', name: 'garlic', quantity: 3, unit: 'cloves', category: 'Produce' }
			]
		};

		// 1. askButler commits valid inline pantryDraft before capturing kitchen context
		const getDraft = () => api.pantryDraft;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('2.5');
		await api.askButler('What can I cook?', []);
		assert.equal(getDraft(), null);
		assert.equal(api.kitchen.pantry[0]?.quantity, 2.5);
		const butlerContext = JSON.parse(aiBodies[0]!.context);
		assert.equal(butlerContext.pantry[0]?.quantity, 2.5);

		// 2. If user opens pantryDraft after Basil replies and Basil updates that row, applyButler syncs pantryDraft and Undo restores pre-apply draft
		const snapshotBeforeUpdate = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('4');
		api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: { id: 'oil', name: 'olive oil', quantity: 6, unit: 'cup', category: 'Oils' }
				}
			],
			snapshotBeforeUpdate
		);
		assert.equal(api.kitchen.pantry[0]?.quantity, 6);
		assert.equal(getDraft()?.id, 'oil');
		assert.equal(getDraft()?.quantity, 6);

		api.triggerToastUndo();
		assert.equal(api.kitchen.pantry[0]?.quantity, 2.5);
		assert.equal(getDraft()?.id, 'oil');
		assert.equal(getDraft()?.quantity, '4');

		// 3. If Basil deletes the row currently in pantryDraft, applyButler clears pantryDraft and Undo restores both
		const snapshotBeforeDelete = JSON.stringify(api.kitchen);
		api.applyButler([{ type: 'pantry.delete', id: 'oil' }], snapshotBeforeDelete);
		assert.equal(getDraft(), null);
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'oil'),
			false
		);

		api.triggerToastUndo();
		assert.equal(api.kitchen.pantry[0]?.id, 'oil');
		assert.equal(getDraft()?.id, 'oil');
		assert.equal(getDraft()?.quantity, '4');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte integrates pantryDraft validation and commit across #84 direct recipe cook, #162 precision, #226 intake, movePurchasedToPantry, and 100-char categories', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const risotto: Recipe = {
			...makeRecipe('risotto', 'Saffron Risotto'),
			servings: 2,
			ingredients: [{ name: 'saffron', quantity: 0.25, unit: 'tsp' }]
		};
		const longCategory = 'C'.repeat(100);
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [risotto],
			pantry: [
				{
					id: 'saffron-lot',
					name: 'saffron',
					quantity: 0.333333,
					unit: 'tsp',
					category: longCategory
				}
			],
			shopping: [
				{
					id: 'bought-broth',
					name: 'vegetable broth',
					quantity: 4,
					unit: 'cup',
					checked: true
				}
			]
		};

		// 1. #162 + 100-char persisted category: opening & saving a row with a 100-char category and 6-decimal quantity succeeds without truncation or validation error.
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		assert.equal(api.pantryDraft?.quantity, 0.333333);
		assert.equal(api.pantryDraft?.category.length, 100);
		const savedHundredChar = await api.savePantryEdit(false);
		assert.equal(savedHundredChar, true);
		assert.equal(api.kitchen.pantry[0]?.quantity, 0.333333);
		assert.equal(api.kitchen.pantry[0]?.category, longCategory);

		// 2. #226 addIngredients & movePurchasedToPantry block on invalid pantryDraft and commit valid pantryDraft.
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('');
		api.pantryInput = '2 lemons [Produce, Citrus]';
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 1, 'invalid pantryDraft blocks addIngredients');
		assert.equal(api.pantryDraftSubmitted, true);

		api.movePurchasedToPantry();
		assert.equal(
			api.kitchen.shopping.length,
			1,
			'invalid pantryDraft blocks movePurchasedToPantry'
		);

		api.setPantryDraftQuantity('0.5');
		await api.addIngredients();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'saffron-lot')?.quantity, 0.5);
		assert.equal(
			api.kitchen.pantry.find((item) => domainMod.normalizeName(item.name) === 'lemon')?.category,
			'Produce, Citrus'
		);

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('0.75');
		api.movePurchasedToPantry();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'saffron-lot')?.quantity, 0.75);
		assert.equal(api.kitchen.shopping.length, 0);

		// 3. #84 openRecipeCookDialog defaults deductPantry to false, blocks on invalid pantryDraft, commits valid pantryDraft, and respects opt-in deductPantry=true.
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('');
		api.openRecipeCookDialog(risotto, 2);
		assert.equal(api.deductPantry, false, 'openRecipeCookDialog defaults deductPantry to false');
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 0, 'invalid pantryDraft blocks direct recipe cook');
		assert.equal(api.pantryDraftSubmitted, true);
		await api.cancelPantryEdit();

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('1');
		api.openRecipeCookDialog(risotto, 2);
		assert.equal(api.deductPantry, false);
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 1);
		assert.ok(api.kitchen.meals[0]?.completedAt);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'saffron-lot')?.quantity, 1);

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('0.6');
		api.openRecipeCookDialog(risotto, 2);
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'saffron-lot')?.quantity, 0.35);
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

		// exportList commits an open shopping draft first and blocks on an invalid pantryDraft
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(1.25);
		await api.exportList();
		assert.equal(downloads.length, 2);
		assert.equal(downloads[1].content, '☐ 1.25 cup milk\n✓ 0.005 tsp saffron');

		api.kitchen = {
			...api.kitchen,
			pantry: [{ id: 'salt-1', name: 'kosher salt', quantity: 2, unit: 'tbsp', category: 'Spices' }]
		};
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('');
		await api.exportList();
		assert.equal(downloads.length, 2, 'invalid pantryDraft blocks exportList');
		assert.equal(api.page, 'pantry');
		assert.equal(api.pantryDraftSubmitted, true);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte guards cooking, meal scheduling, and logout with commitInlineEdits while preserving opt-in deductPantry, #160 culinary units, and #173 inline renames', async () => {
	const harness = createReactivePlanner({
		fetch: (async (input) => {
			if (input === '/api/auth') {
				return Response.json({ ok: true });
			}
			return Response.json({ ok: true });
		}) as typeof fetch
	});
	try {
		const { api } = harness;
		api.stepWeek(1);
		const mondayKey = api.dateKey(api.week[0]);
		const tuesdayKey = api.dateKey(api.week[1]);
		const wednesdayKey = api.dateKey(api.week[2]);
		api.showCurrentWeek();
		const recipe: Recipe = {
			...makeRecipe('crepes', 'Weeknight Crepes'),
			servings: 2,
			ingredients: [{ name: 'milk', quantity: 2, unit: 'cup' }]
		};

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			pantry: [
				{
					id: 'milk-sample',
					name: 'oat milk',
					quantity: 8,
					unit: 'tbsp',
					category: 'Dairy',
					sample: true
				}
			]
		};

		// 1. Meal scheduling commits #173 inline pantry rename + quantity edit before computing #160 culinary unit shopping remainder
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftName('milk');
		api.setPantryDraftQuantity('8'); // 8 tbsp = 0.5 cup -> 2 cup recipe leaves 1.5 cup shortage
		api.openRecipePicker({ date: mondayKey, slot: 'Dinner' });
		api.choosePickedRecipe(recipe);

		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0]?.name, 'milk');
		assert.equal(api.kitchen.pantry[0]?.sample, undefined);
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.kitchen.shopping[0]?.unit, 'cup');
		assert.equal(api.kitchen.shopping[0]?.quantity, 1.5);

		// Invalid pantryDraft blocks addMeal without adding a meal
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('');
		api.planRecipe(recipe, 2);
		api.setPlannedDraft(tuesdayKey, 'Dinner', 2);
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.pantryDraftSubmitted, true);
		await api.cancelPantryEdit();

		// 2. openCookDialog defaults deductPantry to false; invalid pantryDraft blocks markMealCooked
		const firstMeal = api.kitchen.meals[0]!;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftName('   ');
		api.openCookDialog(firstMeal);
		assert.equal(api.deductPantry, false, 'ordinary UI opens cook dialog with deductPantry=false');
		await api.markMealCooked();
		assert.equal(api.kitchen.meals[0]?.completedAt, undefined);
		assert.equal(api.kitchen.pantry[0]?.quantity, 8);
		assert.equal(api.pantryDraftSubmitted, true);
		await api.cancelPantryEdit();

		// 3. Valid pantryDraft commits before markMealCooked; default deductPantry=false preserves pantry stock
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('24'); // 24 tbsp = 1.5 cup
		api.openCookDialog(api.kitchen.meals[0]!);
		assert.equal(api.deductPantry, false);
		await api.markMealCooked();
		assert.ok(api.kitchen.meals[0]?.completedAt);
		assert.equal(api.pantryDraft, null);
		assert.equal(
			api.kitchen.pantry[0]?.quantity,
			24,
			'deductPantry=false leaves committed stock intact'
		);

		// 4. Explicit opt-in deductPantry=true deducts against newly committed pantryDraft stock
		api.openRecipePicker({ date: wednesdayKey, slot: 'Dinner' });
		api.choosePickedRecipe(recipe);
		const secondMeal = api.kitchen.meals.find((entry) => entry.date === wednesdayKey)!;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('40'); // 40 tbsp = 2.5 cup; cooking 2 cup deducts 32 tbsp -> 8 tbsp left
		api.openCookDialog(secondMeal);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		await api.markMealCooked();
		assert.ok(api.kitchen.meals.find((entry) => entry.id === secondMeal.id)?.completedAt);
		assert.equal(api.kitchen.pantry[0]?.quantity, 8);

		// 5. logout resets syncing to false when flushKitchen aborts on invalid pantryDraft
		api.user = {
			id: 'chef-logout',
			name: 'Chef',
			email: 'chef@example.test',
			householdId: 'home-logout'
		};
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('-1');
		await api.logout();
		assert.equal(api.syncing, false);
		assert.equal(api.user?.id, 'chef-logout');
		assert.equal(api.toast, 'Fix the highlighted pantry item before continuing.');
	} finally {
		harness.dispose();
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

		// 4. Inline pantryDraft commits before gatePantryIntake: invalid draft aborts without capacity toast,
		// while valid edit promoting a sample lot at 1,000 lots lets addIngredients merge into it.
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry(),
			shopping: [{ id: 'buy-oil', name: 'olive oil', quantity: 8, unit: 'tbsp', checked: true }]
		};
		api.pantryInput = '8 tbsp extra virgin olive oil';
		const sampleOilLot = api.kitchen.pantry.find((item) => item.id === 'lot-sample')!;
		await api.startPantryEdit(sampleOilLot);
		api.setPantryDraftQuantity('-1');
		await api.addIngredients();
		assert.equal(api.pantryDraftSubmitted, true);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-sample')?.sample, true);
		assert.equal(api.pantryInput, '8 tbsp extra virgin olive oil');
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 1);

		api.setPantryDraftQuantity('2'); // promotes lot-sample to 2 cup user-owned undated stock
		await api.addIngredients();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.length, 1_000);
		const promotedOil = api.kitchen.pantry.find((item) => item.id === 'lot-sample');
		assert.ok(promotedOil);
		assert.equal(promotedOil.sample, undefined);
		assert.equal(promotedOil.quantity, 2.5);
		assert.equal(api.kitchen.shopping.length, 0);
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

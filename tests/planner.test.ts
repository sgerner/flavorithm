import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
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
		markMealCooked,
		showMoreHistory: () => { cookedHistoryLimit += COOKED_HISTORY_PAGE_SIZE; },
		editPlannedMeal,
		saveMealChanges,
		setPlannedDraft: (date: string, slot: string, servings: number | null) => {
			mealDate = date;
			mealSlot = slot;
			plannedServings = servings;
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
		get pickingForSlot() { return pickingForSlot; },
		set pickingForSlot(value: boolean) { pickingForSlot = value; },
		get editingMealId() { return editingMealId; },
		get formSubmitted() { return formSubmitted; },
		set dialogFormEl(value: HTMLFormElement | undefined) { dialogFormEl = value; },
		set calendarGrid(value: HTMLDivElement | undefined) { calendarGrid = value; },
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
		exportList,
		exportPendingChanges,
		startPantryEdit,
		setPantryDraftQuantity: (value: string) => {
			if (pantryDraft) pantryDraft.quantity = value;
		},
		startEditingShoppingItem,
		finishEditingShoppingItem,
		cancelEditingShoppingItem,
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
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get stagedScanFile() { return stagedScanFile; },
		set stagedScanFile(value: File | null) { stagedScanFile = value; },
		addIngredients,
		movePurchasedToPantry,
		get toast() { return toast; },
		get toastActionLabel() { return toastActionLabel; },
		get error() { return error; },
		set error(value: string) { error = value; },
		get chatGPT() { return chatGPT; },
		set chatGPT(value: typeof chatGPT) { chatGPT = value; },
		get apiKey() { return apiKey; },
		set apiKey(value: string) { apiKey = value; },
		get capabilities() { return capabilities; },
		set capabilities(value: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = value; },
		get prompt() { return prompt; },
		set prompt(value: string) { prompt = value; },
		get pantryPrompt() { return pantryPrompt; },
		set pantryPrompt(value: string) { pantryPrompt = value; },
		get pantryGenerationMode() { return pantryGenerationMode; },
		set pantryGenerationMode(value: boolean) { pantryGenerationMode = value; },
		get searchQuery() { return searchQuery; },
		set searchQuery(value: string) { searchQuery = value; },
		get searchResults() { return searchResults; },
		set searchResults(value: { title: string; url: string; description: string }[]) { searchResults = value; },
		get generateBusy() { return generateBusy; },
		get nutritionBusy() { return nutritionBusy; },
		get nutritionRecipeId() { return nutritionRecipeId; },
		get searchBusy() { return searchBusy; },
		get authBusy() { return authBusy; },
		get householdBusy() { return householdBusy; },
		set authForm(value: { authMode: string; name: string; email: string; password: string }) {
			authMode = value.authMode;
			name = value.name;
			email = value.email;
			password = value.password;
		},
		set joinCode(value: string) { joinCode = value; },
		get joinCode() { return joinCode; },
		generate,
		cancelGenerate,
		refreshNutrition,
		cancelNutrition,
		internetSearch,
		cancelSearch,
		openImport,
		confirmDeleteRecipe,
		useFirstIngredients,
		cookFromPantry,
		authenticate,
		join,
		leaveHousehold,
		get online() { return online; },
		set online(value: boolean) { online = value; },
		get ready() { return ready; },
		set ready(value: boolean) { ready = value; },
		get kitchenLoaded() { return kitchenLoaded; },
		set kitchenLoaded(value: boolean) { kitchenLoaded = value; },
		initKitchenSyncForTest: (initialUser: User, baseline: AppState, etag = 'etag-test') => {
			kitchenSync = createKitchenSync({
				storage: localStorage,
				getUser: () => user,
				getState: () => sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))),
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
	planRecipe: (recipe: Recipe, servings?: number) => void;
	addMeal: (event?: SubmitEvent) => Promise<void>;
	openCookDialog: (meal: Meal) => void;
	markMealCooked: (event?: SubmitEvent) => Promise<void>;
	showMoreHistory: () => void;
	editPlannedMeal: (meal: Meal) => void;
	saveMealChanges: (event?: SubmitEvent) => Promise<void>;
	setPlannedDraft: (date: string, slot: string, servings: number | null) => void;
	modal: string;
	selected: Recipe | null;
	selectedMealServings: number | undefined;
	selectedDetailTab: 'recipe' | 'nutrition';
	mealDate: string;
	mealSlot: string;
	plannedServings: number | null;
	pickingForSlot: boolean;
	readonly editingMealId: string;
	readonly formSubmitted: boolean;
	dialogFormEl: HTMLFormElement | undefined;
	calendarGrid: HTMLDivElement | undefined;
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
	exportList: () => Promise<void>;
	exportPendingChanges: () => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	setPantryDraftQuantity: (value: string) => void;
	startEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	finishEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	cancelEditingShoppingItem: () => Promise<void>;
	setShoppingDraftQuantity: (value: number | null) => void;
	setShoppingEditingForSsr: (item: AppState['shopping'][number]) => void;
	pantryInput: string;
	stagedScanFile: File | null;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	movePurchasedToPantry: () => void;
	readonly toast: string;
	readonly toastActionLabel: string;
	error: string;
	chatGPT: {
		hostAdmin?: boolean;
		host?: { model: string } | null;
		configured: boolean;
		mode: string;
		safeReason?: string;
		accounts: Array<{
			id: string;
			label: string;
			planEnabled: boolean;
			connected: boolean;
			updatedAt?: number;
		}>;
	};
	apiKey: string;
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	prompt: string;
	pantryPrompt: string;
	pantryGenerationMode: boolean;
	searchQuery: string;
	searchResults: { title: string; url: string; description: string }[];
	readonly generateBusy: boolean;
	readonly nutritionBusy: boolean;
	readonly nutritionRecipeId: string;
	readonly searchBusy: boolean;
	readonly authBusy: boolean;
	readonly householdBusy: boolean;
	authForm: { authMode: string; name: string; email: string; password: string };
	joinCode: string;
	generate: (event?: SubmitEvent) => Promise<void>;
	cancelGenerate: () => void;
	refreshNutrition: () => Promise<void>;
	cancelNutrition: () => void;
	internetSearch: (event?: SubmitEvent) => Promise<void>;
	cancelSearch: () => void;
	openImport: (text?: string) => void;
	confirmDeleteRecipe: () => void;
	useFirstIngredients: (items: AppState['pantry']) => void;
	cookFromPantry: () => void;
	authenticate: (event: SubmitEvent) => Promise<void>;
	join: (eventOrConfirm?: SubmitEvent | boolean) => Promise<void>;
	leaveHousehold: () => Promise<void>;
	online: boolean;
	ready: boolean;
	kitchenLoaded: boolean;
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
		'#lib/components/FormField.svelte': { default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { default: noopComponent },
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/ai-continuation.ts': aiContinuationMod,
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
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	} as Record<string, unknown>;
}

function makeMemoryStorage() {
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
	});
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

function renderPlannerHtml(setup: (api: PlannerHarnessApi) => void, customDate?: unknown) {
	const modMap = createModuleMap();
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
		DOMException,
		AbortController,
		AbortSignal,
		Promise,
		URL,
		Response,
		Request,
		crypto,
		console,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage: makeMemoryStorage(),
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

function createReactivePlanner(options?: { fetch?: typeof fetch; onLine?: boolean }) {
	const modMap = createModuleMap();
	const exports: { default?: any } = {};
	let api!: PlannerHarnessApi;
	const assignedUrls: string[] = [];
	const downloads: Array<{ filename: string; content: string; type: string }> = [];
	const blobUrls = new Map<string, { content: string; type: string }>();
	const storage = makeMemoryStorage();
	const navigatorState = { onLine: options?.onLine ?? true };
	let mobileViewport = false;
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
		setInterval,
		clearInterval,
		localStorage: storage,
		navigator: navigatorState,
		document: {
			documentElement: {
				dataset: {},
				classList: { toggle: () => {} }
			},
			querySelector: () => null,
			getElementById: () => null,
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
			location: {
				assign: (url: string) => assignedUrls.push(url),
				reload: () => {}
			},
			scrollTo: () => {},
			matchMedia: (query: string) => ({
				matches: mobileViewport && query.includes('(max-width: 900px)'),
				addEventListener: () => {},
				removeEventListener: () => {}
			}),
			getComputedStyle: () => ({
				scrollPaddingInlineStart: '16px',
				scrollPaddingLeft: '16px'
			})
		},
		fetch: (...args: Parameters<typeof fetch>) => fetchImpl(...args)
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPlannerInit = (instance: PlannerHarnessApi) => {
		api = instance;
	};
	runInNewContext(clientScriptJs, sandbox);
	const dispose = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	return {
		api,
		assignedUrls,
		downloads,
		navigatorState,
		setFetch: (next: typeof fetch) => {
			fetchImpl = next;
		},
		setMobileViewport: (next: boolean) => {
			mobileViewport = next;
		},
		storage,
		dispose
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
		api.setPlannedDraft(nextMonday, 'Midnight', 4);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].slot, 'Breakfast');
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft('', 'Lunch', null);
		await api.saveMealChanges();
		assert.equal(api.formSubmitted, true);
		assert.equal(focusedCount, 2);
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft(nextMonday, 'Lunch', 5);
		void api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].date, nextMonday);
		assert.equal(api.kitchen.meals[0].slot, 'Lunch');
		assert.equal(api.kitchen.meals[0].servings, 5);
		assert.equal(api.kitchen.meals[0].sample, undefined);
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, sourceKey }) => ({ name, quantity, sourceKey })),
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

test('+page.svelte refreshNutrition updates 8 macros without zero-clamping, guards closed/switched selected, and blocks diverged edits', async () => {
	const toasts: string[] = [];
	const harness = createReactivePlanner();
	const { api, setFetch } = harness;

	try {
		const testUser: User = {
			id: 'chef-nut',
			householdId: 'house-nut',
			name: 'Julia Child',
			email: 'julia@example.test'
		};
		api.user = testUser;
		api.ready = true;
		api.kitchenLoaded = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.apiKey = 'sk-test-nut';

		const recipeA: Recipe = JSON.parse(JSON.stringify(api.kitchen.recipes[0]!));
		recipeA.id = 'soup-a';
		recipeA.nutritionStale = true;
		const recipeB: Recipe = JSON.parse(JSON.stringify(api.kitchen.recipes[1]!));
		recipeB.id = 'salad-b';
		api.kitchen.recipes = [recipeA, recipeB];

		const freshNutrition = {
			calories: 485,
			fat: 16,
			saturatedFat: 3.5,
			sodium: 520,
			carbs: 58,
			fiber: 11,
			sugar: 6,
			protein: 24
		};

		// 1. Closing RecipeDetail (selected = null) mid-flight updates soup-a with zero TypeError toasts.
		let resolveClosedCall!: (res: Response) => void;
		setFetch(((input: RequestInfo | URL) => {
			if (String(input) === '/api/ai') {
				return new Promise<Response>((resolve) => {
					resolveClosedCall = resolve;
				});
			}
			return Promise.resolve(Response.json({ ok: true }));
		}) as typeof fetch);

		api.selected = api.kitchen.recipes[0]!;
		const closedRun = api.refreshNutrition();
		await Promise.resolve();
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.nutritionRecipeId, 'soup-a');

		// User closes RecipeDetail before /api/ai resolves
		api.selected = null;
		resolveClosedCall(Response.json({ nutrition: freshNutrition }));
		await closedRun;
		toasts.push(api.toast);

		assert.equal(api.nutritionBusy, false);
		assert.equal(api.selected, null);
		assert.doesNotMatch(api.toast, /TypeError|cannot set|undefined/i);
		assert.equal(api.toast, 'Nutrition estimate refreshed, per serving.');
		const updatedA = api.kitchen.recipes.find((item) => item.id === 'soup-a')!;
		assert.deepEqual({ ...updatedA.nutrition }, freshNutrition);
		assert.equal(updatedA.nutritionStale, false);
		const sanitized = guestMod.sanitizeKitchenState(JSON.parse(JSON.stringify(api.kitchen)));
		assert.deepEqual(
			sanitized.recipes.find((item) => item.id === 'soup-a')?.nutrition,
			freshNutrition
		);

		// 2. Switching selected to salad-b mid-flight updates soup-a without overwriting salad-b.
		const updatedMacros2 = { ...freshNutrition, calories: 530, protein: 29 };
		let resolveSwitchedCall!: (res: Response) => void;
		setFetch(((input: RequestInfo | URL) => {
			if (String(input) === '/api/ai') {
				return new Promise<Response>((resolve) => {
					resolveSwitchedCall = resolve;
				});
			}
			return Promise.resolve(Response.json({ ok: true }));
		}) as typeof fetch);

		api.selected = api.kitchen.recipes[0]!;
		const switchedRun = api.refreshNutrition();
		await Promise.resolve();
		api.selected = api.kitchen.recipes[1]!;
		const originalB = { ...api.kitchen.recipes[1]!.nutrition };
		resolveSwitchedCall(Response.json({ nutrition: updatedMacros2 }));
		await switchedRun;

		assert.equal(api.selected?.id, 'salad-b');
		assert.deepEqual({ ...api.selected!.nutrition }, originalB);
		assert.deepEqual(
			{ ...api.kitchen.recipes.find((item) => item.id === 'soup-a')!.nutrition },
			updatedMacros2
		);

		// 3. Editing ingredients or servings while refreshNutrition runs blocks stale write.
		let resolveEditedCall!: (res: Response) => void;
		setFetch(((input: RequestInfo | URL) => {
			if (String(input) === '/api/ai') {
				return new Promise<Response>((resolve) => {
					resolveEditedCall = resolve;
				});
			}
			return Promise.resolve(Response.json({ ok: true }));
		}) as typeof fetch);

		api.selected = api.kitchen.recipes[0]!;
		const editedRun = api.refreshNutrition();
		await Promise.resolve();
		// Recipe servings edited mid-flight
		api.kitchen.recipes = api.kitchen.recipes.map((item) =>
			item.id === 'soup-a' ? { ...item, servings: item.servings + 2, nutritionStale: true } : item
		);
		api.selected = api.kitchen.recipes[0]!;
		resolveEditedCall(
			Response.json({ nutrition: { ...freshNutrition, calories: 999, protein: 99 } })
		);
		await editedRun;

		const preservedAfterEdit = api.kitchen.recipes.find((item) => item.id === 'soup-a')!;
		assert.deepEqual({ ...preservedAfterEdit.nutrition }, updatedMacros2);
		assert.equal(preservedAfterEdit.nutritionStale, true);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte logout, deleteAccount, join, and leaveHousehold call cancelAll and block guest or cross-household AI writes', async () => {
	const user1: User = {
		id: 'u-alpha',
		householdId: 'house-1',
		name: 'Alpha Chef',
		email: 'alpha@example.test'
	};
	let serverAuthUser: User | null = { ...user1 };
	const nextHouseholdState = dataMod.createInitialState();
	nextHouseholdState.recipes = [
		{ ...structuredClone(nextHouseholdState.recipes[0]!), id: 'shared-only', title: 'Shared Soup' }
	];

	type InFlightAI = {
		action: string;
		signal: AbortSignal | null | undefined;
		resolve: (res: Response) => void;
	};
	let inflight: InFlightAI[] = [];

	const harness = createReactivePlanner();
	const { api, storage, setFetch } = harness;

	const generatedPayload = {
		recipes: [
			{
				...structuredClone(dataMod.createInitialState().recipes[0]!),
				id: 'leaked-generated-recipe',
				title: 'Leaked Recipe'
			}
		]
	};
	const nutritionPayload = {
		nutrition: {
			calories: 888,
			fat: 30,
			saturatedFat: 8,
			sodium: 900,
			carbs: 90,
			fiber: 10,
			sugar: 12,
			protein: 45
		}
	};
	const searchPayload = {
		results: [{ title: 'Leaked Search', url: 'https://example.com/leaked', description: 'Nope' }]
	};

	setFetch(((input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === '/api/ai') {
			const parsed = JSON.parse(String(init?.body ?? '{}'));
			return new Promise<Response>((resolve) => {
				inflight.push({ action: parsed.action, signal: init?.signal, resolve });
			});
		}
		if (url === '/api/auth' && (!init?.method || init.method === 'GET')) {
			return Promise.resolve(
				Response.json({
					user: serverAuthUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: true, recipeSearch: true }
				})
			);
		}
		if (url === '/api/auth' && init?.method === 'POST') {
			const body = JSON.parse(String(init.body ?? '{}'));
			if (body.action === 'logout' || body.action === 'deleteAccount') {
				serverAuthUser = null;
			}
			return Promise.resolve(Response.json({ ok: true }));
		}
		if (url === '/api/household' && init?.method === 'POST') {
			const body = JSON.parse(String(init.body ?? '{}'));
			if (body.action === 'join') {
				serverAuthUser = { ...user1, householdId: 'house-2' };
			} else if (body.action === 'leave') {
				serverAuthUser = { ...user1, householdId: 'house-solo' };
			}
			return Promise.resolve(
				Response.json({
					members: [{ id: user1.id, name: user1.name, email: user1.email, role: 'owner' }],
					invites: [],
					canManage: true
				})
			);
		}
		if (url === '/api/state') {
			return Promise.resolve(
				Response.json(
					{ state: structuredClone(nextHouseholdState) },
					{ headers: { etag: '"etag-next"' } }
				)
			);
		}
		return Promise.resolve(Response.json({ ok: true }));
	}) as typeof fetch);

	async function startThreeAIRequests() {
		inflight = [];
		api.capabilities = { emailDelivery: true, recipeSearch: true };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.apiKey = 'sk-active';
		api.selected = api.kitchen.recipes[0]!;
		api.prompt = 'Private household craving';
		api.searchQuery = 'Private search query';

		const t1 = api.generate();
		const t2 = api.refreshNutrition();
		const t3 = api.internetSearch();
		await Promise.resolve();
		await Promise.resolve();
		assert.equal(inflight.length, 3);
		assert.equal(api.generateBusy, true);
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.searchBusy, true);
		return {
			captured: [...inflight],
			settleAll: async () => {
				for (const item of inflight) {
					if (item.action === 'generate') item.resolve(Response.json(generatedPayload));
					else if (item.action === 'nutrition') item.resolve(Response.json(nutritionPayload));
					else item.resolve(Response.json(searchPayload));
				}
				await Promise.all([t1, t2, t3]);
			}
		};
	}

	try {
		api.ready = true;

		// 1. logout
		serverAuthUser = { ...user1 };
		api.user = { ...user1 };
		api.kitchenLoaded = true;
		let batch = await startThreeAIRequests();
		await api.logout();
		for (const req of batch.captured)
			assert.equal(req.signal?.aborted, true, `logout:${req.action}`);
		assert.equal(api.generateBusy, false);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.searchBusy, false);
		await batch.settleAll();
		assert.equal(
			api.kitchen.recipes.some((r) => r.id === 'leaked-generated-recipe'),
			false
		);
		assert.equal(
			api.kitchen.recipes.some((r) => r.nutrition.calories === 888),
			false
		);
		assert.equal(api.searchResults.length, 0);
		const guestSavedAfterLogout = (storage as unknown as Storage).getItem(
			'flavorithm-guest-kitchen'
		);
		if (guestSavedAfterLogout) {
			assert.doesNotMatch(guestSavedAfterLogout, /leaked-generated-recipe|888/);
		}

		// 2. deleteAccount
		serverAuthUser = { ...user1 };
		api.user = { ...user1 };
		api.kitchenLoaded = true;
		batch = await startThreeAIRequests();
		api.deletePassword = 'ValidDeletePassword123!';
		await api.deleteAccount({ preventDefault: () => {} } as unknown as SubmitEvent);
		for (const req of batch.captured)
			assert.equal(req.signal?.aborted, true, `deleteAccount:${req.action}`);
		await batch.settleAll();
		assert.equal(
			api.kitchen.recipes.some((r) => r.id === 'leaked-generated-recipe'),
			false
		);
		assert.equal(api.searchResults.length, 0);

		// 3. join household
		serverAuthUser = { ...user1 };
		api.user = { ...user1 };
		api.kitchenLoaded = true;
		batch = await startThreeAIRequests();
		api.joinCode = 'ABCD-EFGH-IJKL';
		await api.join(true);
		for (const req of batch.captured) assert.equal(req.signal?.aborted, true, `join:${req.action}`);
		await batch.settleAll();
		assert.equal(api.user?.householdId, 'house-2');
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['shared-only']
		);
		assert.equal(api.kitchen.recipes[0]?.nutrition.calories === 888, false);
		assert.equal(api.searchResults.length, 0);

		// 4. leaveHousehold
		batch = await startThreeAIRequests();
		await api.leaveHousehold();
		for (const req of batch.captured)
			assert.equal(req.signal?.aborted, true, `leaveHousehold:${req.action}`);
		await batch.settleAll();
		assert.equal(api.user?.householdId, 'house-solo');
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['shared-only']
		);
		assert.equal(api.searchResults.length, 0);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte cancel handlers preserve user inputs, scoped busy flags lock Use first, and prompts/payloads stay isolated', async () => {
	type ObservedAICall = {
		body: Record<string, unknown>;
		signal: AbortSignal | null | undefined;
		resolve: (res: Response) => void;
	};
	const aiCalls: ObservedAICall[] = [];
	let resolveAuth!: (res: Response) => void;

	const harness = createReactivePlanner();
	const { api, setFetch } = harness;

	setFetch(((input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === '/api/ai') {
			const body = JSON.parse(String(init?.body ?? '{}'));
			return new Promise<Response>((resolve) => {
				aiCalls.push({ body, signal: init?.signal, resolve });
			});
		}
		if (url === '/api/auth' && init?.method === 'POST') {
			return new Promise<Response>((resolve) => {
				resolveAuth = resolve;
			});
		}
		return Promise.resolve(
			Response.json({
				ok: true,
				state: null,
				providers: [],
				accounts: [],
				configured: false,
				mode: 'unavailable'
			})
		);
	}) as typeof fetch);

	try {
		// 1. Overlapping authBusy stays independent from AI operations.
		api.authForm = {
			authMode: 'login',
			name: '',
			email: 'chef@example.test',
			password: 'ValidPassword123!'
		};
		const authPromise = api.authenticate({ preventDefault: () => {} } as unknown as SubmitEvent);
		await Promise.resolve();
		assert.equal(api.authBusy, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.searchBusy, false);
		assert.equal(api.nutritionBusy, false);
		resolveAuth(
			Response.json({
				user: {
					id: 'chef-1',
					householdId: 'house-1',
					name: 'Chef One',
					email: 'chef@example.test'
				}
			})
		);
		await authPromise;
		assert.equal(api.authBusy, false);

		api.capabilities = { emailDelivery: true, recipeSearch: true };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.apiKey = 'sk-isolated';

		// Add an expiring soon pantry item
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const expiresSoon = api.dateKey(tomorrow);
		const spinach = {
			id: 'exp-spinach',
			name: 'Baby spinach',
			quantity: 2,
			unit: 'cup',
			category: 'Produce',
			expires: expiresSoon
		};
		api.kitchen.pantry = [spinach];

		// 2. Clicking Use first sets transient pantryPrompt without overwriting prompt or polluting searchQuery.
		api.prompt = 'Saved custom craving';
		api.searchQuery = '';
		api.useFirstIngredients([spinach]);
		assert.equal(api.prompt, 'Saved custom craving');
		assert.equal(api.searchQuery, '');
		assert.match(api.pantryPrompt, /Baby spinach/);

		// Online search sends ONLY searchQuery (or default) without pantry/preferences/recipes/pantryPrompt.
		api.searchQuery = 'lemony orzo soup';
		const searchTask = api.internetSearch();
		await Promise.resolve();
		assert.equal(api.searchBusy, true);
		assert.equal(api.generateBusy, false);
		const searchCall = aiCalls.at(-1)!;
		assert.deepEqual(searchCall.body, {
			action: 'search',
			prompt: 'lemony orzo soup'
		});
		searchCall.resolve(
			Response.json({
				results: [{ title: 'Orzo Soup', url: 'https://example.com/orzo', description: 'Bright' }]
			})
		);
		await searchTask;
		assert.equal(api.searchBusy, false);
		assert.equal(api.searchResults.length, 1);

		// 3. Generation from Use first sends transient pantryPrompt, locks Use first while running,
		//    and finishing nutrition or search never unlocks generateBusy!
		const genTask = api.generate();
		await Promise.resolve();
		assert.equal(api.generateBusy, true);
		const genCall1 = aiCalls.at(-1)!;
		assert.equal(genCall1.body.action, 'generate');
		assert.match(String(genCall1.body.prompt), /Baby spinach/);
		assert.ok(Array.isArray(genCall1.body.pantry));
		assert.ok(genCall1.body.preferences);

		// Start nutrition refresh while generate is still busy
		api.selected = api.kitchen.recipes[0]!;
		const nutTask = api.refreshNutrition();
		await Promise.resolve();
		assert.equal(api.nutritionBusy, true);
		const nutCall = aiCalls.at(-1)!;
		assert.equal(nutCall.body.action, 'nutrition');
		assert.equal('pantry' in nutCall.body, false);
		assert.equal('preferences' in nutCall.body, false);
		assert.equal('recipes' in nutCall.body, false);
		assert.equal('prompt' in nutCall.body, false);

		// Finishing nutrition leaves generateBusy locked and Use first blocked!
		nutCall.resolve(Response.json({ nutrition: api.selected.nutrition }));
		await nutTask;
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.generateBusy, true);

		// Clicking useFirstIngredients while generateBusy is true is a no-op
		api.page = 'pantry';
		api.useFirstIngredients([spinach]);
		assert.equal(api.page, 'pantry');

		// 4. Cancelling generate aborts signal while keeping prompt intact!
		api.modal = 'generate';
		api.cancelGenerate();
		assert.equal(genCall1.signal?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.prompt, 'Saved custom craving');
		genCall1.resolve(Response.json({ recipes: [] }));
		await genTask;

		// 5. Entering a custom craving in Generate recipes sends only custom prompt (no stale expiring prompt) and clears prompt on success (#127).
		api.prompt = 'Crispy Sichuan eggplant';
		api.pantryGenerationMode = false;
		const customGenTask = api.generate();
		await Promise.resolve();
		const genCall2 = aiCalls.at(-1)!;
		assert.equal(genCall2.body.prompt, 'Crispy Sichuan eggplant');
		genCall2.resolve(Response.json({ recipes: [] }));
		await customGenTask;
		assert.equal(api.generateBusy, false);
		assert.equal(api.prompt, '');

		// 6. Cancelling search and nutrition preserves searchQuery, searchResults, and selected recipe.
		const searchTask2 = api.internetSearch();
		await Promise.resolve();
		const searchCall2 = aiCalls.at(-1)!;
		api.cancelSearch();
		assert.equal(searchCall2.signal?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.searchQuery, 'lemony orzo soup');
		assert.equal(api.searchResults.length, 1);
		searchCall2.resolve(Response.json({ results: [] }));
		await searchTask2;
		assert.equal(api.searchResults.length, 1);

		const nutTask2 = api.refreshNutrition();
		await Promise.resolve();
		const nutCall2 = aiCalls.at(-1)!;
		api.cancelNutrition();
		assert.equal(nutCall2.signal?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.ok(api.selected);
		nutCall2.resolve(Response.json({ nutrition: api.selected!.nutrition }));
		await nutTask2;
	} finally {
		harness.dispose();
	}
});

test('RecipeDetail and +page.svelte render active Cancel controls and keep dialog navigation enabled during nutrition refresh', () => {
	const rawDetailSource = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const cjsDetail = ts.transpileModule(
		compile(rawDetailSource, {
			filename: 'src/lib/components/RecipeDetail.svelte',
			generate: 'server'
		}).js.code,
		{
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.CommonJS
			}
		}
	).outputText;
	const rawModalSource = readFileSync('src/lib/components/ModalDialog.svelte', 'utf8');
	const cjsModal = ts.transpileModule(
		compile(rawModalSource, {
			filename: 'src/lib/components/ModalDialog.svelte',
			generate: 'server'
		}).js.code,
		{
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.CommonJS
			}
		}
	).outputText;
	const rawCloseSource = readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8');
	const cjsClose = ts.transpileModule(
		compile(rawCloseSource, {
			filename: 'src/lib/components/DialogCloseButton.svelte',
			generate: 'server'
		}).js.code,
		{
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.CommonJS
			}
		}
	).outputText;
	const baseModuleMap = createModuleMap();
	const closeExports: { default?: any } = {};
	const closeSandbox: Record<string, unknown> = {
		exports: closeExports,
		module: { exports: closeExports },
		Boolean,
		require: (id: string) => (id in baseModuleMap ? baseModuleMap[id] : nodeRequire(id)),
		URL
	};
	closeSandbox.globalThis = closeSandbox;
	runInNewContext(cjsClose, closeSandbox, { filename: 'DialogCloseButton.ssr.cjs' });
	const modalModuleMap: Record<string, unknown> = {
		...baseModuleMap,
		'#lib/components/DialogCloseButton.svelte': closeExports
	};
	const modalExports: { default?: any } = {};
	runInNewContext(
		cjsModal,
		{
			exports: modalExports,
			module: { exports: modalExports },
			require: (id: string) => (id in modalModuleMap ? modalModuleMap[id] : nodeRequire(id)),
			URL
		},
		{ filename: 'ModalDialog.ssr.cjs' }
	);
	const detailModuleMap: Record<string, unknown> = {
		...baseModuleMap,
		'#lib/components/ModalDialog.svelte': modalExports,
		'#lib/components/ToggleButton.svelte': { default: noopComponent }
	};
	const detailExports: { default?: any } = {};
	const detailSandbox = {
		exports: detailExports,
		module: { exports: detailExports },
		require: (id: string) => {
			if (id in detailModuleMap) return detailModuleMap[id];
			return nodeRequire(id);
		},
		URL
	};
	runInNewContext(cjsDetail, detailSandbox, { filename: 'RecipeDetail.ssr.cjs' });

	const recipe: Recipe = { ...dataMod.createInitialState().recipes[0]!, saved: true };
	const renderedBusy = render(detailSandbox.module.exports.default, {
		props: {
			recipe,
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
	});

	assert.match(
		renderedBusy.body,
		/<div class="nutrition-actions[^"]*">[\s\S]*?<button type="button" class="secondary nutrition-cancel-button[^"]*">\s*Cancel\s*<\/button>[\s\S]*?class="text-button full nutrition-refresh-button[^"]*"[^>]*aria-busy="true"(?![^>]*\bdisabled\b)[\s\S]*?Refreshing nutrition estimate…/
	);
	for (const label of ['Plan a meal', 'Shopping list', 'Hide', 'Edit', 'Delete']) {
		const btnMatch = renderedBusy.body.match(
			new RegExp(`<button[^>]*>[\\s\\S]*?${label}[\\s\\S]*?<\\/button>`)
		);
		assert.ok(btnMatch, `expected button "${label}" in RecipeDetail`);
		assert.doesNotMatch(btnMatch[0], /\bdisabled\b/, `expected "${label}" to stay enabled`);
	}
	assert.match(renderedBusy.body, /aria-label="Unsave recipe"(?![^>]*\bdisabled\b)/);
	assert.match(renderedBusy.body, /aria-label="Close dialog"(?![^>]*\bdisabled\b)/);

	assert.match(rawPageSource, /class="text-button use-first"\s+use:busyAction=\{generateBusy\}/);
	assert.match(
		rawPageSource,
		/class="secondary cancel-workflow-button"\s+use:focusHandoff=\{\{\s*within:\s*'\.ai-form-actions',\s*target:\s*'button\[type="submit"\]'\s*\}\}\s+onclick=\{cancelGenerate\}\s*>\s*Cancel\s*<\/button\s*>/
	);
	assert.match(
		rawPageSource,
		/class="secondary cancel-workflow-button"\s+use:focusHandoff=\{\{\s*within:\s*'\.ai-form-actions',\s*target:\s*'button\[type="submit"\]'\s*\}\}\s+onclick=\{cancelSearch\}\s*>\s*Cancel\s*<\/button\s*>/
	);
});

test('+page.svelte preserves #100/#127 host-AI fallback while short-circuiting on abort, aborts silently on dialog dismiss, and coordinates #222 nutrition/delete guards', async () => {
	const harness = createReactivePlanner();
	const { api, setFetch } = harness;

	try {
		api.user = {
			id: 'coord-chef',
			householdId: 'coord-home',
			name: 'Coord Chef',
			email: 'coord@example.test'
		};
		api.capabilities = { emailDelivery: true, recipeSearch: true };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.kitchen.preferences.usePersonalAI = false;
		api.apiKey = 'sk-personal-fallback';
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};

		// 1. Aborting an active Host AI request never triggers refreshConnections() or personal AI fallback retry.
		let aiAttempts = 0;
		let connectionRefreshCalls = 0;
		const signals: AbortSignal[] = [];
		setFetch(((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiAttempts += 1;
				const sig = init?.signal!;
				signals.push(sig);
				return new Promise<Response>((_resolve, reject) => {
					sig.addEventListener(
						'abort',
						() =>
							reject(
								Object.assign(new Error('The AI request was cancelled.'), {
									status: 400,
									code: 'host_ai_unavailable'
								})
							),
						{ once: true }
					);
				});
			}
			if (url === '/api/connections/chatgpt') {
				connectionRefreshCalls += 1;
				return Promise.resolve(
					Response.json({ configured: true, mode: 'local', host: null, accounts: [] })
				);
			}
			return Promise.resolve(Response.json({ ok: true, providers: [] }));
		}) as typeof fetch);

		api.modal = 'generate';
		api.prompt = 'Smoky mushroom risotto';
		const abortedHostGen = api.generate();
		await Promise.resolve();
		assert.equal(aiAttempts, 1);
		api.closeDialog();
		await abortedHostGen;
		assert.equal(signals[0]?.aborted, true);
		assert.equal(aiAttempts, 1, 'aborted host request must not retry with personal AI');
		assert.equal(connectionRefreshCalls, 0, 'aborted host request must not refresh connections');
		assert.equal(api.modal, '');
		assert.equal(api.prompt, 'Smoky mushroom risotto');
		assert.equal(api.error, '');

		// 2. Non-aborted host_ai_unavailable refreshes connections and falls back to personal AI (#100/#127).
		const observedPayloads: Array<Record<string, unknown>> = [];
		setFetch(((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === '/api/ai') {
				const body = JSON.parse(String(init?.body ?? '{}'));
				observedPayloads.push(body);
				if (observedPayloads.length === 1) {
					return Promise.resolve(
						new Response(
							JSON.stringify({
								error: 'Host AI is unavailable.',
								code: 'host_ai_unavailable'
							}),
							{ status: 503, headers: { 'content-type': 'application/json' } }
						)
					);
				}
				return Promise.resolve(Response.json({ recipes: [] }));
			}
			if (url === '/api/connections/chatgpt') {
				connectionRefreshCalls += 1;
				return Promise.resolve(
					Response.json({ configured: true, mode: 'local', host: null, accounts: [] })
				);
			}
			return Promise.resolve(Response.json({ ok: true, providers: [] }));
		}) as typeof fetch);

		api.modal = 'generate';
		await api.generate();
		assert.equal(connectionRefreshCalls, 1);
		assert.equal(observedPayloads.length, 2);
		assert.equal(observedPayloads[0]?.usePersonalAI, false);
		assert.equal(observedPayloads[1]?.usePersonalAI, true);
		assert.equal(observedPayloads[1]?.apiKey, 'sk-personal-fallback');
		assert.equal(api.prompt, '');

		// 3. Dismissing search via closeDialog() or openImport() aborts search silently and preserves searchQuery.
		const searchSignals: AbortSignal[] = [];
		setFetch(((input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === '/api/ai') {
				const sig = init?.signal!;
				searchSignals.push(sig);
				return new Promise<Response>((_resolve, reject) => {
					sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
						once: true
					});
				});
			}
			return Promise.resolve(Response.json({ ok: true, providers: [] }));
		}) as typeof fetch);

		api.modal = 'search';
		api.searchQuery = 'roasted cauliflower shawarma';
		const dismissedSearch1 = api.internetSearch();
		await Promise.resolve();
		api.closeDialog();
		await dismissedSearch1;
		assert.equal(searchSignals[0]?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.searchQuery, 'roasted cauliflower shawarma');
		assert.equal(api.error, '');

		api.modal = 'search';
		const dismissedSearch2 = api.internetSearch();
		await Promise.resolve();
		api.openImport();
		await dismissedSearch2;
		assert.equal(searchSignals[1]?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.modal, 'import');
		assert.equal(api.searchQuery, 'roasted cauliflower shawarma');

		// 4. confirmDeleteRecipe() aborts active nutrition refresh for that recipe, and flat macro responses also apply cleanly (#222 parity).
		const savedRecipe: Recipe = {
			...JSON.parse(JSON.stringify(api.kitchen.recipes[0]!)),
			id: 'deletable-soup',
			saved: true,
			nutritionStale: true
		};
		const secondRecipe: Recipe = {
			...JSON.parse(JSON.stringify(api.kitchen.recipes[1]!)),
			id: 'flat-macro-salad',
			saved: true,
			nutritionStale: true
		};
		api.kitchen.recipes = [savedRecipe, secondRecipe];

		let resolveFlatNutrition!: (res: Response) => void;
		const nutSignals: AbortSignal[] = [];
		setFetch(((input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === '/api/ai') {
				const sig = init?.signal!;
				nutSignals.push(sig);
				return new Promise<Response>((resolve, reject) => {
					resolveFlatNutrition = resolve;
					sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
						once: true
					});
				});
			}
			return Promise.resolve(Response.json({ ok: true, providers: [] }));
		}) as typeof fetch);

		api.modal = '';
		api.selected = savedRecipe;
		const deletedNutRun = api.refreshNutrition();
		await Promise.resolve();
		assert.equal(api.nutritionBusy, true);
		api.askDeleteRecipe(savedRecipe);
		api.confirmDeleteRecipe();
		await deletedNutRun;
		assert.equal(nutSignals[0]?.aborted, true);
		assert.equal(api.nutritionBusy, false);

		api.selected = secondRecipe;
		const flatNutRun = api.refreshNutrition();
		await Promise.resolve();
		resolveFlatNutrition(
			Response.json({
				calories: 340,
				fat: 12,
				saturatedFat: 2,
				sodium: 310,
				carbs: 40,
				fiber: 8,
				sugar: 5,
				protein: 17
			})
		);
		await flatNutRun;
		assert.equal(api.selected?.nutrition.calories, 340);
		assert.equal(api.selected?.nutritionStale, false);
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

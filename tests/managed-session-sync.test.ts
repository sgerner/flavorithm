import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';

process.env.FLAVORITHM_DB_PATH = ':memory:';

import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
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
import * as identityHeadersMod from '../src/lib/identity-headers.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as offlineMod from '../src/lib/offline-sync.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import { createPageModulePreset } from './helpers/svelte-vm-registry.ts';
import type { SyncConflict } from '../src/lib/offline-sync.ts';
import type { PantryDraft, ShoppingItemDraft } from '../src/lib/kitchen-workflows.ts';
import type { AppState, Meal, Recipe, User } from '../src/lib/types.ts';

const backend = await import('../src/lib/server/db.ts');
const stateRoute = await import('../src/routes/api/state/+server.ts');

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

// ---------------------------------------------------------------------------
// SyncStatus SSR helper
// ---------------------------------------------------------------------------

const syncStatusServerJs = ts.transpileModule(
	compile(readFileSync('src/lib/components/SyncStatus.svelte', 'utf8'), {
		filename: 'src/lib/components/SyncStatus.svelte',
		generate: 'server'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

function renderSyncStatusHtml(props: {
	kitchen: AppState;
	online: boolean;
	ready: boolean;
	pending: boolean;
	syncing: boolean;
	conflicts: SyncConflict[];
	quarantined?: boolean;
	error?: string;
	sessionExpired?: boolean;
	signIn?: () => void;
}): string {
	const exports: { default?: any } = {};
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/components/DisclosureButton.svelte': noopComponent
	};
	runInNewContext(syncStatusServerJs, {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected SyncStatus dependency ${id}`);
		},
		Map,
		Object,
		Array,
		String,
		Boolean,
		RegExp
	});
	return render(exports.default, {
		props: {
			...props,
			retry: () => {},
			resolve: () => {},
			exportPending: () => {}
		}
	}).body;
}

// ---------------------------------------------------------------------------
// ButlerChat reactive VM helper
// ---------------------------------------------------------------------------

function compileHookedClientScript(
	filename: string,
	rawSource: string,
	hookName: string,
	hookBody: string
): string {
	const instanceStart = rawSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, `expected <script lang="ts"> in ${filename}`);
	const instanceEnd = rawSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, `expected closing </script> in ${filename}`);
	const hooked =
		rawSource.slice(0, instanceEnd) +
		`\n(globalThis as any).${hookName}?.(${hookBody});\n` +
		rawSource.slice(instanceEnd);
	const scriptOnly = hooked.slice(
		0,
		hooked.indexOf('</script>', instanceStart) + '</script>'.length
	);
	return ts.transpileModule(compile(scriptOnly, { filename, generate: 'client' }).js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
}

const butlerClientJs = compileHookedClientScript(
	'src/lib/components/ButlerChat.svelte',
	readFileSync('src/lib/components/ButlerChat.svelte', 'utf8'),
	'__onButlerInit',
	`{
		get draft() { return draft; },
		set draft(value: string) { draft = value; },
		get messages() { return messages; },
		set messages(value: any[]) { messages = value; },
		get recipeDrafts() { return recipeDrafts; },
		set recipeDrafts(value: Recipe[]) { recipeDrafts = value; },
		get open() { return open; },
		set open(value: boolean) { open = value; },
		get currentOwner() { return currentOwner; }
	}`
);

const pageSourceRaw = readFileSync('src/routes/+page.svelte', 'utf8');
const pageHookBody = `{
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get ready() { return ready; },
		set ready(value: boolean) { ready = value; },
		get kitchenLoaded() { return kitchenLoaded; },
		set kitchenLoaded(value: boolean) { kitchenLoaded = value; },
		get online() { return online; },
		get syncReady() { return syncReady; },
		get syncEditable() { return syncEditable; },
		get pendingSync() { return pendingSync; },
		get sendingSync() { return sendingSync; },
		get syncErrors() { return syncErrors; },
		get sessionExpired() { return sessionExpired; },
		set sessionExpired(value: boolean) { sessionExpired = value; },
		get householdLocked() { return householdLocked; },
		get quarantinedSync() { return quarantinedSync; },
		get conflicts() { return conflicts; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selectedId = value?.id ?? null; },
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(value: Recipe | null) { editingRecipe = value; },
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(value: 'create' | 'edit') { editingRecipeMode = value; },
		get importSession() { return importSession; },
		set importSession(value: any) { importSession = value; },
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		get shoppingText() { return shoppingText; },
		set shoppingText(value: string) { shoppingText = value; },
		get editingShoppingId() { return editingShoppingId; },
		set editingShoppingId(value: string) { editingShoppingId = value; },
		get editingShoppingDraft() { return editingShoppingDraft; },
		set editingShoppingDraft(value: (ShoppingItemDraft & { id: string }) | null) { editingShoppingDraft = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get authFormMode() { return authMode; },
		set authFormMode(value: 'login' | 'register') { authMode = value; },
		get email() { return email; },
		set email(value: string) { email = value; },
		get password() { return password; },
		set password(value: string) { password = value; },
		get name() { return name; },
		set name(value: string) { name = value; },
		get butlerOwner() { return \`\${user?.id ?? 'guest'}:\${user?.householdId ?? ''}\`; },
		get syncBannerError() { return syncErrors || (sessionExpired ? SESSION_EXPIRED_MESSAGE : ''); },
		get kitchenSync() { return kitchenSync; },
		flushKitchen: () => kitchenPersistence?.flush(),
		get toast() { return statusStore.state.toast?.message ?? ''; },
		request,
		refreshAuth,
		reconnectKitchen,
		retrySync,
		startSessionRenewal,
		authenticate,
		logout,
		exportKitchen,
		exportPendingChanges,
		exportList,
		shareRecipe,
		addIngredients,
		startPantryEdit,
		savePantryEdit,
		removePantryItem,
		restockPantryItems,
		cookFromPantry,
		saveRecipe,
		toggleRecipeHidden,
		openNewRecipe,
		openDuplicateRecipe,
		openRecipeEditor,
		saveEditedRecipe,
		askDeleteRecipe,
		confirmDeleteRecipe,
		openImport,
		importRecipe,
		captureImport,
		saveImportedRecipe,
		generate,
		refreshNutrition,
		openRecipePicker,
		choosePickedRecipe,
		planRecipe,
		addMeal,
		editPlannedMeal,
		saveMealChanges,
		openCookDialog,
		openRecipeCookDialog,
		markMealCooked,
		removePlannedMeal,
		consumeLeftoverServing,
		clearMealLeftovers,
		addShoppingQuickItem,
		toggleShoppingChecked: (item: AppState['shopping'][number]) => {
			if (!requireActiveHouseholdSession()) return;
			item.checked = !item.checked;
		},
		startEditingShoppingItem,
		applyShoppingEdit,
		removeShoppingItem,
		movePurchasedToPantry,
		shoppingFor,
		dismissPreferencePrompt,
		dismissOnboarding,
		finishOnboarding,
		freshKitchen,
		askButler,
		applyButler,
		openButlerControl,
		askBasilFromRecipe,
		household,
		refreshHousehold,
		invite,
		join,
		leaveHousehold,
		sendEmailVerification,
		saveAccountProfile,
		submitPasswordChange,
		openSettings,
		refreshAISettings,
		openCookedRecipe,
		isAIReady
	}`;

const pageClientJs = compileHookedClientScript(
	'src/routes/+page.svelte',
	pageSourceRaw,
	'__onManagedPageInit',
	pageHookBody
);

const pageServerJs = (() => {
	const instanceStart = pageSourceRaw.indexOf('<script lang="ts">');
	const instanceEnd = pageSourceRaw.indexOf('</script>', instanceStart);
	const hooked =
		pageSourceRaw.slice(0, instanceEnd) +
		`\n(globalThis as any).__onManagedPageSsrInit?.(${pageHookBody});\n` +
		pageSourceRaw.slice(instanceEnd);
	return ts.transpileModule(
		compile(hooked, { filename: 'src/routes/+page.svelte', generate: 'server' }).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
})();

function renderPageSsrHtml(
	dataProps: {
		authMode: 'local' | 'oidc' | 'proxy';
		loginUrl?: string | null;
		logoutUrl?: string | null;
	},
	setup: (api: ManagedPageApi) => void
): string {
	const syncExports: { default?: any } = {};
	const syncModMap: Record<string, unknown> = {
		svelte,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/components/DisclosureButton.svelte': noopComponent
	};
	runInNewContext(syncStatusServerJs, {
		exports: syncExports,
		require: (id: string) => syncModMap[id] ?? noopComponent,
		Map,
		Object,
		Array,
		String,
		Boolean,
		RegExp
	});

	const compileSsrStub = (name: string, svelteMarkup: string) => {
		const stubJs = ts.transpileModule(
			compile(svelteMarkup, { filename: `${name}.svelte`, generate: 'server' }).js.code,
			{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
		).outputText;
		const stubExports: { default?: any } = {};
		runInNewContext(stubJs, {
			exports: stubExports,
			require: (id: string) => syncModMap[id] ?? noopComponent
		});
		return Object.assign(stubExports.default, { __esModule: true, default: stubExports.default });
	};
	const markerComponent = (tag: string) =>
		compileSsrStub(`Marker_${tag}`, `<div data-test-marker="${tag}"></div>`);
	const passthroughDialog = compileSsrStub(
		'PassthroughDialog',
		`<script>let { header, children } = $props();</script><div role="dialog">{@render header?.()}{@render children()}</div>`
	);
	const noopModule = Object.assign(() => {}, { __esModule: true, default: noopComponent });
	const modMap: Record<string, unknown> = {
		...createPageModulePreset({}, { mode: 'server' }),
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/focus.ts': {
			activeFocusedElement: () => null,
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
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
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/identity-headers.ts': identityHeadersMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/offline-sync.ts': offlineMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/components/AccountDialogs.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/HouseholdDialogs.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/FormField.svelte': noopModule,
		'#lib/components/DialogCloseButton.svelte': noopModule,
		'#lib/components/ModalDialog.svelte': passthroughDialog,
		'#lib/components/MobileDrawer.svelte': noopModule,
		'#lib/components/ToggleButton.svelte': noopModule,
		'#lib/components/DisclosureButton.svelte': noopModule,
		'#lib/components/SegmentedRadioGroup.svelte': noopModule,
		'#lib/components/TabList.svelte': noopModule,
		'#lib/components/Combobox.svelte': noopModule,
		'#lib/components/SearchPicker.svelte': noopModule,
		'#lib/components/StatusRegion.svelte': noopModule,
		'./StatusRegion.svelte': noopModule,
		'#lib/components/SyncStatus.svelte': { __esModule: true, default: syncExports.default },
		'#lib/components/ButlerChat.svelte': markerComponent('butler-chat'),
		'#lib/components/RecipeDetail.svelte': markerComponent('recipe-detail'),
		'#lib/components/RecipeEditor.svelte': markerComponent('recipe-editor'),
		'#lib/components/AIConnection.svelte': markerComponent('ai-connection'),
		'#lib/components/VoiceSettings.svelte': markerComponent('voice-settings'),
		'#lib/components/RecipeImport.svelte': {
			__esModule: true,
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};
	const pageExports: { default?: any } = {};
	const { storage } = makeEnumerableStorage();
	const ctx: Record<string, unknown> = {
		exports: pageExports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected SSR import: ${id}`);
		},
		__onManagedPageSsrInit: setup,
		localStorage: storage,
		sessionStorage: storage,
		navigator: { onLine: true },
		URL,
		URLSearchParams,
		Headers,
		Request,
		Response,
		AbortController,
		AbortSignal,
		DOMException,
		RangeError,
		Blob,
		File,
		CSS: { escape: (v: string) => v },
		crypto,
		structuredClone,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		queueMicrotask,
		Promise,
		JSON,
		Math,
		Date,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Map,
		Set,
		RegExp,
		Error,
		TypeError,
		Intl
	};
	ctx.globalThis = ctx;
	runInNewContext(pageServerJs, ctx);
	return render(pageExports.default, {
		props: {
			data: {
				authMode: dataProps.authMode,
				loginUrl:
					dataProps.loginUrl !== undefined
						? dataProps.loginUrl
						: dataProps.authMode === 'oidc'
							? '/auth/login'
							: null,
				logoutUrl:
					dataProps.logoutUrl !== undefined
						? dataProps.logoutUrl
						: dataProps.authMode === 'oidc'
							? '/auth/logout'
							: null
			}
		}
	}).body;
}

function makeEnumerableStorage() {
	const store = new Map<string, string>();
	return {
		store,
		storage: new Proxy(store, {
			get(target, prop) {
				if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
				if (prop === 'setItem')
					return (key: string, value: string) => void target.set(key, String(value));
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
		}) as unknown as Storage
	};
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

type ManagedPageApi = {
	user: User | null;
	kitchen: AppState;
	ready: boolean;
	kitchenLoaded: boolean;
	readonly online: boolean;
	readonly syncReady: boolean;
	readonly syncEditable: boolean;
	readonly pendingSync: boolean;
	readonly sendingSync: boolean;
	readonly syncErrors: string;
	sessionExpired: boolean;
	readonly householdLocked: boolean;
	readonly quarantinedSync: boolean;
	readonly conflicts: SyncConflict[];
	page: string;
	selected: Recipe | null;
	editingRecipe: Recipe | null;
	editingRecipeMode: 'create' | 'edit';
	importSession: {
		url: string;
		text: string;
		photo: string;
		photoName: string;
		draft: Recipe | null;
		baseline: Recipe | null;
		assumptions: string[];
	};
	pantryInput: string;
	pantryDraft: PantryDraft | null;
	shoppingText: string;
	editingShoppingId: string;
	editingShoppingDraft: (ShoppingItemDraft & { id: string }) | null;
	modal: string;
	authFormMode: 'login' | 'register';
	email: string;
	password: string;
	name: string;
	readonly butlerOwner: string;
	readonly syncBannerError: string;
	readonly kitchenSync: ReturnType<typeof syncMod.createKitchenSync> | undefined;
	flushKitchen: () => void;
	readonly toast: string;
	request: (url: string, body?: unknown, method?: string, signal?: AbortSignal) => Promise<any>;
	refreshAuth: () => Promise<any>;
	reconnectKitchen: () => Promise<void>;
	retrySync: (prefer?: 'local' | 'remote', expectedEtag?: string | null) => Promise<void>;
	startSessionRenewal: () => void;
	authenticate: (event: SubmitEvent) => Promise<void>;
	logout: (eventOrOptions?: Event | { discardUnsynced?: boolean }) => Promise<void>;
	exportKitchen: () => Promise<void>;
	exportPendingChanges: () => void;
	exportList: () => Promise<void>;
	shareRecipe: (recipe: Recipe, servings?: number) => Promise<void>;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<void>;
	removePantryItem: (item: AppState['pantry'][number]) => void;
	restockPantryItems: (selectedIds?: string[]) => void;
	cookFromPantry: () => void;
	saveRecipe: (r: Recipe) => void;
	toggleRecipeHidden: (recipe: Recipe) => void;
	openNewRecipe: () => void;
	openDuplicateRecipe: (recipe: Recipe, servings?: number) => void;
	openRecipeEditor: (recipe: Recipe) => void;
	saveEditedRecipe: (updated: Recipe) => void;
	askDeleteRecipe: (recipe: Recipe) => void;
	confirmDeleteRecipe: () => void;
	openImport: (text?: string) => void;
	importRecipe: (url: string) => void;
	captureImport: (
		input: { url?: string; prompt: string; image?: string },
		signal: AbortSignal
	) => Promise<any>;
	saveImportedRecipe: (recipe: Recipe) => void;
	generate: (event?: SubmitEvent) => Promise<void>;
	refreshNutrition: () => Promise<void>;
	openRecipePicker: (slotTarget?: { date: string; slot: string }) => void;
	choosePickedRecipe: (recipe: Recipe) => void;
	planRecipe: (r: Recipe, servings?: number, initialDate?: string) => void;
	addMeal: (event?: SubmitEvent) => Promise<void>;
	editPlannedMeal: (meal: Meal) => void;
	saveMealChanges: (event?: SubmitEvent) => Promise<void>;
	openCookDialog: (meal: Meal) => void;
	openRecipeCookDialog: (recipe: Recipe, servings?: number) => void;
	markMealCooked: (event?: SubmitEvent) => Promise<void>;
	removePlannedMeal: (meal: Meal) => void;
	consumeLeftoverServing: (meal: Meal) => void;
	clearMealLeftovers: (meal: Meal) => void;
	addShoppingQuickItem: () => void;
	toggleShoppingChecked: (item: AppState['shopping'][number]) => void;
	startEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	applyShoppingEdit: (item: AppState['shopping'][number]) => void;
	removeShoppingItem: (item: AppState['shopping'][number]) => void;
	movePurchasedToPantry: () => void;
	shoppingFor: (items: Recipe[], meals: AppState['meals'] | undefined, sourceKey: string) => void;
	dismissPreferencePrompt: () => void;
	dismissOnboarding: () => void;
	finishOnboarding: (event: SubmitEvent) => void;
	freshKitchen: () => void;
	askButler: (
		question: string,
		history: Array<{ role: 'user' | 'assistant'; content: string }>,
		signal?: AbortSignal
	) => Promise<any>;
	applyButler: (commands: unknown[], expectedSnapshot: string) => string;
	openButlerControl: (target: string) => void;
	askBasilFromRecipe: (recipe: Recipe, servings: number) => void;
	household: () => Promise<void>;
	refreshHousehold: () => Promise<any>;
	invite: () => Promise<void>;
	join: (eventOrOptions?: Event | { discardUnsynced?: boolean }) => Promise<void>;
	leaveHousehold: (eventOrOptions?: Event | { discardUnsynced?: boolean }) => Promise<void>;
	sendEmailVerification: () => Promise<void>;
	saveAccountProfile: (event: SubmitEvent) => Promise<void>;
	submitPasswordChange: (event: SubmitEvent) => Promise<void>;
	openSettings: (focusTarget?: boolean | 'ai' | 'voice') => Promise<void>;
	refreshAISettings: () => Promise<void>;
	openCookedRecipe: (recipe: Recipe, servings: number, focusRating: boolean) => void;
	isAIReady: () => boolean;
};

type ButlerApi = {
	draft: string;
	messages: Array<{ id: number; role: 'user' | 'assistant'; content: string }>;
	recipeDrafts: Recipe[];
	open: boolean;
	readonly currentOwner: string;
};

function flushMicrotasks(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 15));
}

async function mountManagedHarness(options: {
	authMode: 'oidc' | 'proxy' | 'local';
	loginUrl?: string | null;
	logoutUrl?: string | null;
	initialOnline?: boolean;
	seedLocalStorage?: Record<string, string>;
	blockStorage?: boolean;
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}) {
	const { store: localStore, storage: localStorage } = makeEnumerableStorage();
	for (const [key, value] of Object.entries(options.seedLocalStorage ?? {})) {
		localStore.set(key, value);
	}
	const { storage: sessionStorage } = makeEnumerableStorage();
	const windowListeners = new Map<string, Set<EventListener>>();
	const assignedUrls: string[] = [];
	let reloadCount = 0;
	let navigatorOnline = options.initialOnline ?? true;
	const downloads: Array<{ filename: string; text: string }> = [];
	const blobContents = new Map<string, string>();

	const mountCallbacks: Array<() => void | (() => void)> = [];
	const destroyCallbacks: Array<() => void> = [];
	const svelteWithLifecycle = {
		...svelte,
		onMount: (fn: () => void | (() => void)) => {
			mountCallbacks.push(fn);
		},
		onDestroy: (fn: () => void) => {
			destroyCallbacks.push(fn);
		}
	};

	const windowStub = {
		localStorage,
		sessionStorage,
		location: {
			href: 'https://kitchen.example.test/',
			origin: 'https://kitchen.example.test',
			pathname: '/',
			search: '',
			hash: '',
			assign: (url: string) => {
				assignedUrls.push(url);
			},
			reload: () => {
				reloadCount += 1;
			}
		},
		history: {
			replaceState: () => {}
		},
		matchMedia: () => ({
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {}
		}),
		addEventListener: (type: string, fn: EventListener) => {
			if (!windowListeners.has(type)) windowListeners.set(type, new Set());
			windowListeners.get(type)!.add(fn);
		},
		removeEventListener: (type: string, fn: EventListener) => {
			windowListeners.get(type)?.delete(fn);
		},
		scrollTo: () => {},
		open: () => null,
		setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
		clearInterval
	};
	if (options.blockStorage) {
		for (const prop of ['localStorage', 'sessionStorage'] as const) {
			Object.defineProperty(windowStub, prop, {
				configurable: true,
				get() {
					throw new DOMException('Access is denied for this document.', 'SecurityError');
				}
			});
		}
	}

	const documentStub = {
		documentElement: {
			dataset: {} as Record<string, string>,
			classList: { toggle: () => {} }
		},
		visibilityState: 'visible',
		activeElement: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		getElementById: () => null,
		querySelector: () => null,
		createElement: (tag: string) => {
			if (tag === 'a') {
				const anchor = {
					href: '',
					download: '',
					click: () => {
						downloads.push({
							filename: anchor.download,
							text: blobContents.get(anchor.href) ?? ''
						});
					}
				};
				return anchor;
			}
			return {};
		}
	};

	const navigatorStub = {
		get onLine() {
			return navigatorOnline;
		}
	};

	const urlStub = Object.assign(
		function URLWrapper(input: string | URL, base?: string | URL) {
			return new URL(input, base);
		},
		{
			createObjectURL: (blob: Blob) => {
				const id = `blob:test/${blobContents.size + 1}`;
				void blob.text().then((text) => blobContents.set(id, text));
				return id;
			},
			revokeObjectURL: () => {}
		}
	);

	// Capture Blob text synchronously for deterministic export assertions
	class SyncBlob extends Blob {
		readonly __rawText: string;
		constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
			super(parts, opts);
			this.__rawText = (parts ?? []).map((part) => String(part)).join('');
		}
	}
	urlStub.createObjectURL = (blob: Blob) => {
		const id = `blob:test/${blobContents.size + 1}`;
		blobContents.set(id, (blob as SyncBlob).__rawText ?? '');
		return id;
	};

	const modMap: Record<string, unknown> = {
		...createPageModulePreset(),
		svelte: svelteWithLifecycle,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'./BasilAvatar.svelte': noopComponent,
		'./ChatMarkdown.svelte': noopComponent,
		'./StatusRegion.svelte': { __esModule: true, default: noopComponent },
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': {
			activeFocusedElement: () => null,
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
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
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/identity-headers.ts': identityHeadersMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/offline-sync.ts': offlineMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/FormField.svelte': { default: noopComponent },
		'#lib/components/ModalDialog.svelte': { default: noopComponent },
		'#lib/components/MobileDrawer.svelte': { default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { default: noopComponent },
		'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		},
		'#lib/components/ToggleButton.svelte': { default: noopComponent },
		'#lib/components/DisclosureButton.svelte': { default: noopComponent },
		'#lib/components/SegmentedRadioGroup.svelte': { default: noopComponent },
		'#lib/components/TabList.svelte': { default: noopComponent },
		'#lib/components/Combobox.svelte': { default: noopComponent },
		'#lib/components/SearchPicker.svelte': { default: noopComponent }
	};

	let capturedPage: ManagedPageApi | undefined;
	let capturedButler: ButlerApi | undefined;

	const vmGlobals: Record<string, unknown> = {
		exports: {},
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected VM import: ${id}`);
		},
		__onManagedPageInit: (api: ManagedPageApi) => {
			capturedPage = api;
		},
		__onButlerInit: (api: ButlerApi) => {
			capturedButler = api;
		},
		window: windowStub,
		document: documentStub,
		...(options.blockStorage ? {} : { localStorage, sessionStorage }),
		navigator: navigatorStub,
		fetch: (input: string | URL | Request, init?: RequestInit) => options.fetchImpl(input, init),
		URL: urlStub,
		URLSearchParams,
		Headers,
		Request,
		Response,
		AbortController,
		AbortSignal,
		DOMException,
		RangeError,
		Blob: SyncBlob,
		File,
		CSS: { escape: (v: string) => v },
		crypto,
		structuredClone,
		setTimeout,
		clearTimeout,
		setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
		clearInterval,
		queueMicrotask,
		Promise,
		JSON,
		Math,
		Date,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Map,
		Set,
		RegExp,
		Error,
		TypeError
	};
	vmGlobals.globalThis = vmGlobals;
	const defineBlockedStorage = (ctx: Record<string, unknown>) => {
		if (!options.blockStorage) return;
		for (const prop of ['localStorage', 'sessionStorage'] as const) {
			Object.defineProperty(ctx, prop, {
				configurable: true,
				get() {
					throw new DOMException('Access is denied for this document.', 'SecurityError');
				}
			});
		}
	};

	const pageModuleExports: { default?: (anchor: unknown, props: unknown) => void } = {};
	const pageContext: Record<string, unknown> = { ...vmGlobals, exports: pageModuleExports };
	defineBlockedStorage(pageContext);
	pageContext.globalThis = pageContext;
	runInNewContext(pageClientJs, pageContext);

	const butlerModuleExports: { default?: (anchor: unknown, props: unknown) => void } = {};
	const butlerContext: Record<string, unknown> = { ...vmGlobals, exports: butlerModuleExports };
	defineBlockedStorage(butlerContext);
	butlerContext.globalThis = butlerContext;
	runInNewContext(butlerClientJs, butlerContext);

	const cleanups: Array<() => void> = [];
	const disposeRoot = svelteClient.effect_root(() => {
		pageModuleExports.default?.(
			{},
			{
				data: {
					authMode: options.authMode,
					loginUrl:
						options.loginUrl !== undefined
							? options.loginUrl
							: options.authMode === 'oidc'
								? '/auth/login'
								: null,
					logoutUrl:
						options.logoutUrl !== undefined
							? options.logoutUrl
							: options.authMode === 'oidc'
								? '/auth/logout'
								: null
				}
			}
		);
		butlerModuleExports.default?.(
			{},
			{
				get kitchen() {
					return capturedPage!.kitchen;
				},
				get owner() {
					return capturedPage!.butlerOwner;
				},
				get userName() {
					return capturedPage!.user?.name ?? '';
				},
				get syncing() {
					return capturedPage!.sendingSync;
				},
				get pendingSync() {
					return capturedPage!.pendingSync;
				},
				request: async () => null,
				apply: () => ''
			}
		);
	});

	for (const fn of mountCallbacks) {
		const cleanup = fn();
		if (typeof cleanup === 'function') cleanups.push(cleanup);
	}
	await flushMicrotasks();

	assert.ok(capturedPage, 'expected +page.svelte VM instance');
	assert.ok(capturedButler, 'expected ButlerChat.svelte VM instance');

	return {
		page: capturedPage,
		butler: capturedButler,
		localStore,
		assignedUrls,
		get reloadCount() {
			return reloadCount;
		},
		downloads,
		setOnline(value: boolean) {
			navigatorOnline = value;
			const type = value ? 'online' : 'offline';
			for (const listener of windowListeners.get(type) ?? []) {
				listener(new Event(type));
			}
		},
		renderSyncBanner() {
			if (!capturedPage?.user) return '';
			return renderSyncStatusHtml({
				kitchen: capturedPage.kitchen,
				online: capturedPage.online,
				ready: capturedPage.syncReady,
				pending: capturedPage.pendingSync,
				syncing: capturedPage.sendingSync,
				conflicts: capturedPage.conflicts,
				quarantined: capturedPage.quarantinedSync,
				error: capturedPage.syncBannerError,
				sessionExpired: capturedPage.sessionExpired,
				signIn: capturedPage.startSessionRenewal
			});
		},
		dispose() {
			for (const cleanup of cleanups) cleanup();
			for (const destroy of destroyCallbacks) destroy();
			disposeRoot();
			statusMod.resetStatus();
		}
	};
}

const userAlice: User = {
	id: 'oidc-alice',
	name: 'Alice Chef',
	email: 'alice@example.test',
	householdId: 'house-alice',
	emailVerified: true
};

const userBob: User = {
	id: 'oidc-bob',
	name: 'Bob Baker',
	email: 'bob@example.test',
	householdId: 'house-bob',
	emailVerified: true
};

for (const authMode of ['oidc', 'proxy'] as const) {
	test(`going offline in ${authMode} mode retains SyncStatus, ButlerChat, and open drafts, stages journal edits without flavorithm-last-account, and reconciles on reconnect`, async () => {
		let serverState = dataMod.createNewUserState();
		serverState.pantry = [
			{ id: 'server-garlic', name: 'Garlic', quantity: 3, unit: 'clove', category: 'Produce' }
		];
		let serverEtag = '"etag-1"';
		let offlineFetchBlocked = false;

		const harness = await mountManagedHarness({
			authMode,
			fetchImpl: async (input, init) => {
				if (offlineFetchBlocked) throw new TypeError('Failed to fetch');
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
				if (url.includes('/api/auth')) {
					return Response.json({
						user: userAlice,
						authMode,
						loginUrl: authMode === 'oidc' ? '/auth/login' : null,
						logoutUrl: authMode === 'oidc' ? '/auth/logout' : null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					});
				}
				if (url.endsWith('/api/connections/chatgpt')) {
					return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
				}
				if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
					return Response.json(
						{ state: serverState, userId: userAlice.id, householdId: userAlice.householdId },
						{ headers: { ETag: serverEtag } }
					);
				}
				if (url.endsWith('/api/state') && init?.method === 'PUT') {
					if (new Headers(init.headers).get('If-Match') !== serverEtag) {
						return Response.json({ error: 'Precondition failed' }, { status: 412 });
					}
					const body = JSON.parse(String(init.body));
					assert.equal(body.expectedUserId, userAlice.id);
					assert.equal(body.expectedHouseholdId, userAlice.householdId);
					serverState = guestMod.sanitizeKitchenState(body.state);
					serverEtag = '"etag-2"';
					return Response.json({ state: serverState }, { headers: { ETag: serverEtag } });
				}
				throw new Error(`Unexpected request in ${authMode} offline test: ${url}`);
			}
		});

		try {
			const { page, butler, localStore, downloads } = harness;
			assert.equal(page.user?.id, userAlice.id);
			assert.equal(page.syncReady, true);
			assert.equal(localStore.has('flavorithm-last-account'), false);

			// Seed active ButlerChat conversation and open drafts before going offline.
			butler.open = true;
			butler.messages = [
				{ id: 1, role: 'user', content: 'What can I make with garlic?' },
				{ id: 2, role: 'assistant', content: 'Aglio e olio is ready in 15 minutes.' }
			];
			butler.draft = 'Scale it to 4 servings';
			butler.recipeDrafts = [makeRecipe('butler-draft', 'Garlic Pasta')];
			const openDraftRecipe = makeRecipe('draft-focaccia', 'Rosemary Focaccia');
			page.editingRecipe = openDraftRecipe;
			page.editingRecipeMode = 'create';
			page.importSession = {
				...page.importSession,
				text: '2 cups flour, 1 tsp yeast'
			};
			page.pantryInput = '2 lemons';

			// Transition offline.
			offlineFetchBlocked = true;
			harness.setOnline(false);
			await flushMicrotasks();

			assert.equal(page.online, false);
			assert.equal(page.householdLocked, false, 'offline outage must never lock household');
			assert.equal(
				page.user?.id,
				userAlice.id,
				'verified user stays active in memory while offline'
			);
			assert.equal(
				localStore.has('flavorithm-last-account'),
				false,
				'managed mode never writes flavorithm-last-account'
			);
			assert.equal(butler.open, true, 'ButlerChat stays open offline');
			assert.equal(butler.messages.length, 2, 'ButlerChat transcript survives going offline');
			assert.equal(
				butler.draft,
				'Scale it to 4 servings',
				'ButlerChat input draft survives going offline'
			);
			assert.equal(butler.recipeDrafts.length, 1, 'ButlerChat recipeDrafts survive going offline');
			assert.equal(
				page.editingRecipe?.id,
				'draft-focaccia',
				'open recipe editor draft survives going offline'
			);
			assert.equal(
				page.importSession.text,
				'2 cups flour, 1 tsp yeast',
				'open import draft survives going offline'
			);
			assert.equal(page.pantryInput, '2 lemons', 'open pantry input survives going offline');

			const offlineBannerInitial = harness.renderSyncBanner();
			assert.match(offlineBannerInitial, /Offline/);

			// Edit kitchen while offline: must stage into account+household journal.
			page.kitchen.pantry = [
				...page.kitchen.pantry,
				{
					id: 'offline-olive-oil',
					name: 'Olive oil',
					quantity: 500,
					unit: 'ml',
					category: 'Pantry'
				}
			];
			page.flushKitchen();
			await flushMicrotasks();

			assert.equal(page.pendingSync, true);
			const journalPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}:`;
			const journalKeys = [...localStore.keys()].filter((key) => key.startsWith(journalPrefix));
			assert.equal(
				journalKeys.length,
				1,
				'offline edit stages into account+household scoped journal'
			);
			assert.equal(localStore.has('flavorithm-last-account'), false);

			const offlineBannerPending = harness.renderSyncBanner();
			assert.match(offlineBannerPending, /Offline · Changes pending on this device/);
			assert.match(offlineBannerPending, /Back up my changes/);

			// Offline export backs up the signed-in household state rather than guest sample data.
			await page.exportKitchen();
			assert.equal(downloads.length, 1);
			const exported = JSON.parse(downloads[0].text);
			assert.ok(
				exported.state.pantry.some((item: { id: string }) => item.id === 'offline-olive-oil'),
				'offline export includes staged managed-session pantry edit'
			);

			// Concurrent household update on server before reconnect; reconnect merges both!
			serverState = {
				...serverState,
				shopping: [
					{
						id: 'remote-parsley',
						name: 'Parsley',
						quantity: 1,
						unit: 'bunch',
						category: 'Produce',
						checked: false
					}
				]
			};
			serverEtag = '"etag-3"';
			offlineFetchBlocked = false;
			harness.setOnline(true);
			await flushMicrotasks();
			await flushMicrotasks();

			assert.equal(page.syncErrors, '');
			assert.equal(page.pendingSync, false, 'pending journal flushes cleanly on reconnect');
			assert.equal(page.syncReady, true);
			assert.ok(serverState.pantry.some((item) => item.id === 'offline-olive-oil'));
			assert.ok(page.kitchen.shopping.some((item) => item.id === 'remote-parsley'));
			assert.equal(butler.messages.length, 2, 'ButlerChat state remains intact across reconnect');
			assert.equal(
				page.editingRecipe?.id,
				'draft-focaccia',
				'open draft remains intact across reconnect'
			);
			assert.match(harness.renderSyncBanner(), /Kitchen saved/);
		} finally {
			harness.dispose();
		}
	});
}

test('503 errors in reconnectKitchen and retrySync keep SyncStatus visible with Retry sync and stage subsequent edits', async () => {
	let serverState = dataMod.createNewUserState();
	let authStatus: 200 | 503 = 200;
	let stateStatus: 200 | 503 = 200;
	let plainText503 = false;

	const harness = await mountManagedHarness({
		authMode: 'oidc',
		fetchImpl: async (input, init) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				if (authStatus === 503) {
					return plainText503
						? new Response('Authentication is unavailable', {
								status: 503,
								headers: { 'Content-Type': 'text/plain; charset=utf-8' }
							})
						: Response.json({ error: 'Authentication is unavailable' }, { status: 503 });
				}
				return Response.json({
					user: userAlice,
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state')) {
				if (stateStatus === 503) {
					return plainText503
						? new Response('Service temporarily unavailable', {
								status: 503,
								headers: { 'Content-Type': 'text/plain; charset=utf-8' }
							})
						: Response.json(
								{ error: 'Kitchen storage is temporarily unavailable' },
								{ status: 503 }
							);
				}
				if (init?.method === 'PUT') {
					serverState = JSON.parse(String(init.body)).state;
					return Response.json({ state: serverState }, { headers: { ETag: '"etag-ok"' } });
				}
				return Response.json(
					{ state: serverState, userId: userAlice.id, householdId: userAlice.householdId },
					{ headers: { ETag: '"etag-initial"' } }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	});

	try {
		const { page, localStore, assignedUrls } = harness;
		assert.equal(page.user?.id, userAlice.id);

		// 1. Plain-text 503 during reconnectKitchen (GET /api/auth -> 503 text/plain)
		authStatus = 503;
		plainText503 = true;
		await page.reconnectKitchen();
		await flushMicrotasks();

		assert.equal(page.user?.id, userAlice.id, '503 in reconnectKitchen does not clear user');
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false, '503 outage must never lock household');
		assert.deepEqual(assignedUrls, [], '503 must not redirect to /auth/login');
		assert.equal(page.syncErrors, 'Authentication is unavailable');
		const reconnect503Banner = harness.renderSyncBanner();
		assert.match(reconnect503Banner, /Authentication is unavailable/);
		assert.match(reconnect503Banner, /Retry sync/);
		assert.match(reconnect503Banner, /Back up my changes/);

		// Later edit stages into durable journal and keeps SyncStatus mounted
		page.kitchen.shopping = [
			{
				id: 'post-503-milk',
				name: 'Oat milk',
				quantity: 1,
				unit: 'carton',
				category: 'Dairy & eggs',
				checked: false
			}
		];
		await flushMicrotasks();
		assert.equal(page.pendingSync, true);

		// 2. JSON 503 during retrySync (GET/PUT /api/state -> 503)
		authStatus = 200;
		stateStatus = 503;
		plainText503 = false;
		await page.retrySync();
		await flushMicrotasks();

		assert.equal(page.user?.id, userAlice.id, '503 in retrySync does not clear user');
		assert.equal(page.pendingSync, true);
		assert.equal(page.syncErrors, 'Kitchen storage is temporarily unavailable');
		const retry503Banner = harness.renderSyncBanner();
		assert.match(retry503Banner, /Kitchen sync failed\. Your changes are pending\./);
		assert.match(retry503Banner, /Kitchen storage is temporarily unavailable/);
		assert.match(retry503Banner, /Retry sync/);

		// Subsequent edit while degraded also stages into the journal
		page.kitchen.shopping = [
			...page.kitchen.shopping,
			{
				id: 'post-503-bread',
				name: 'Sourdough bread',
				quantity: 1,
				unit: 'loaf',
				category: 'Bakery',
				checked: false
			}
		];
		await flushMicrotasks();
		const journalPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}:`;
		const journalKey = [...localStore.keys()].find((key) => key.startsWith(journalPrefix));
		assert.ok(journalKey);
		const staged = JSON.parse(localStore.get(journalKey)!);
		assert.equal(staged.local.shopping.length, 2);

		// Once 503 clears, reconnectKitchen flushes both staged edits cleanly
		stateStatus = 200;
		await page.reconnectKitchen();
		await flushMicrotasks();
		assert.equal(page.pendingSync, false);
		assert.equal(page.syncErrors, '');
		assert.equal(serverState.shopping.length, 2);
	} finally {
		harness.dispose();
	}
});

test('expired session returning 401 stages pre-expiry committed changes, locks household view (#107), clears active drafts, and waits for manual sign-in renewal', async () => {
	let serverState = dataMod.createNewUserState();
	serverState.pantry = [
		{ id: 'p-1', name: 'Chickpeas', quantity: 2, unit: 'can', category: 'Canned goods' }
	];
	let expired = false;

	const harness = await mountManagedHarness({
		authMode: 'oidc',
		fetchImpl: async (input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: expired ? null : userAlice,
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state')) {
				if (expired) {
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				return Response.json(
					{ state: serverState, userId: userAlice.id, householdId: userAlice.householdId },
					{ headers: { ETag: '"etag-1"' } }
				);
			}
			if (url.endsWith('/api/household')) {
				return Response.json(
					{ error: 'Authentication required', code: 'session_expired' },
					{ status: 401 }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	});

	try {
		const { page, butler, localStore, assignedUrls } = harness;
		assert.equal(page.user?.id, userAlice.id);

		// Commit a kitchen change and open in-progress household overlays/drafts
		page.kitchen.shopping = [
			{
				id: 'shop-1',
				name: 'Tahini',
				quantity: 1,
				unit: 'jar',
				category: 'Oils & condiments',
				checked: false
			}
		];
		const draftRecipe = makeRecipe('open-draft-recipe', 'Unfinished Braise');
		page.editingRecipe = draftRecipe;
		page.editingRecipeMode = 'create';
		page.selected = draftRecipe;
		page.importSession = {
			...page.importSession,
			text: 'Draft import notes in progress'
		};
		page.pantryInput = '3 bunches cilantro';
		page.pantryDraft = {
			id: 'p-1',
			name: 'Roasted chickpeas',
			quantity: 5,
			unit: 'can',
			category: 'Canned goods',
			expires: ''
		};
		page.editingShoppingId = 'shop-1';
		page.editingShoppingDraft = {
			id: 'shop-1',
			name: 'Organic tahini',
			quantity: 2,
			unit: 'jar'
		};
		butler.open = true;
		butler.messages = [{ id: 1, role: 'user', content: 'Keep this thread open' }];
		butler.draft = 'Half-typed butler question';
		statusMod.notifyStatus('Olive oil removed.', () => {});
		await flushMicrotasks();

		// Session expires on the server and retrySync receives 401
		expired = true;
		await page.retrySync();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true, '401 locks household view (#107)');
		assert.equal(page.user?.id, userAlice.id, '401 keeps user active until manual sign-in renewal');
		assert.deepEqual(assignedUrls, [], '401 must not auto-redirect without user action');
		assert.equal(page.editingRecipe, null, 'recipe editor closes when household locks');
		assert.equal(page.selected, null, 'recipe detail closes when household locks');
		assert.equal(page.importSession.text, '', 'import draft clears when household locks');
		assert.equal(page.pantryInput, '', 'pantry input clears when household locks');
		assert.equal(page.pantryDraft, null, 'inline pantry draft clears when household locks');
		assert.equal(
			page.editingShoppingDraft,
			null,
			'inline shopping draft clears when household locks'
		);
		assert.equal(
			statusMod.statusStore.state.toast,
			null,
			'undo toast dismisses on 401 so expired household cannot be mutated via undo'
		);

		const journalPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}:`;
		const journalKey = [...localStore.keys()].find((key) => key.startsWith(journalPrefix));
		assert.ok(
			journalKey,
			'pre-expiry committed kitchen changes are staged into the journal on 401'
		);
		const stagedOn401 = JSON.parse(localStore.get(journalKey)!);
		assert.equal(stagedOn401.local.shopping[0]?.name, 'Tahini');
		assert.equal(
			stagedOn401.local.pantry.find((item: { id: string }) => item.id === 'p-1')?.quantity,
			2,
			'uncommitted inline pantry draft is not committed after session expiry'
		);

		// Reconnect check while still expired keeps household locked and avoids redirect loop
		await page.reconnectKitchen();
		await flushMicrotasks();
		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);
		assert.equal(page.user?.id, userAlice.id);
		assert.deepEqual(assignedUrls, []);

		const expiredBanner = harness.renderSyncBanner();
		assert.match(expiredBanner, /role="status" aria-live="polite" aria-atomic="true"/);
		assert.match(expiredBanner, /Session expired · Changes saved on this device/);
		assert.match(expiredBanner, /Sign in to unlock/);
		assert.doesNotMatch(
			expiredBanner,
			/Back up my changes/,
			'expired session hides household backup export action until re-authenticated'
		);
		assert.doesNotMatch(expiredBanner, /Retry sync/);

		// Starting sign-in renewal clears tab state and navigates once to /auth/login while preserving Alice's pre-expiry journal
		page.startSessionRenewal();
		await flushMicrotasks();

		assert.deepEqual(assignedUrls, ['/auth/login']);
		assert.equal(page.user, null);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.ok(localStore.has(journalKey), 'pre-expiry journal remains safely stored for Alice');
	} finally {
		harness.dispose();
	}
});

test('switching SSO account or household clears prior tab context and PUT /api/state blocks cross-household uploads with 409', async () => {
	// Provision two real SSO users/households in SQLite to verify the server 409 boundary alongside client isolation.
	const realAlice = backend.resolveExternalIdentity({
		issuer: 'https://idp.example.test/',
		subject: 'switch-alice',
		email: 'switch-alice@example.test',
		name: 'Switch Alice',
		emailVerified: true
	});
	const realBob = backend.resolveExternalIdentity({
		issuer: 'https://idp.example.test/',
		subject: 'switch-bob',
		email: 'switch-bob@example.test',
		name: 'Switch Bob',
		emailVerified: true
	});

	let activeServerUser: User = realAlice;

	const harness = await mountManagedHarness({
		authMode: 'oidc',
		fetchImpl: async (input, init) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: activeServerUser,
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
				return stateRoute.GET({ locals: { user: activeServerUser, authMode: 'oidc' } } as never);
			}
			if (url.endsWith('/api/state') && init?.method === 'PUT') {
				const request = new Request('https://kitchen.example.test/api/state', {
					method: 'PUT',
					headers: {
						Origin: 'https://kitchen.example.test',
						...(init.headers as Record<string, string>)
					},
					body: init.body
				});
				return stateRoute.PUT({
					request,
					locals: { user: activeServerUser, authMode: 'oidc' }
				} as never);
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	});

	try {
		const { page, butler, localStore } = harness;
		assert.equal(page.user?.id, realAlice.id);

		// Direct server check: attempting to upload Alice's state under Bob's session returns 409.
		const bobGet = await stateRoute.GET({ locals: { user: realBob, authMode: 'oidc' } } as never);
		const bobEtag = bobGet.headers.get('etag') ?? '';
		const crossAccountPut = await stateRoute.PUT({
			request: new Request('https://kitchen.example.test/api/state', {
				method: 'PUT',
				headers: {
					Origin: 'https://kitchen.example.test',
					'Content-Type': 'application/json',
					'If-Match': bobEtag
				},
				body: JSON.stringify({
					state: page.kitchen,
					expectedUserId: realAlice.id,
					expectedHouseholdId: realAlice.householdId
				})
			}),
			locals: { user: realBob, authMode: 'oidc' }
		} as never);
		assert.equal(crossAccountPut.status, 409);

		// Stage an offline edit, Undo toast (#119), and open drafts/ButlerChat under Alice
		harness.setOnline(false);
		statusMod.notifyStatus('Truffles removed.', () => {});
		assert.equal(
			statusMod.statusStore.state.toast?.owner,
			`${realAlice.id}:${realAlice.householdId}`
		);
		page.kitchen.shopping = [
			{
				id: 'alice-private-item',
				name: 'Alice Secret Truffles',
				quantity: 1,
				unit: 'jar',
				category: 'Pantry',
				checked: false
			}
		];
		page.editingRecipeMode = 'create';
		page.editingRecipe = makeRecipe('alice-draft', 'Alice Private Recipe');
		page.importSession = { ...page.importSession, text: 'Alice private import' };
		page.pantryInput = 'Alice pantry text';
		butler.open = true;
		butler.messages = [{ id: 1, role: 'user', content: 'Alice private message' }];
		butler.draft = 'Alice unfinished prompt';
		await flushMicrotasks();

		// SSO session switches to Bob while reconnecting
		activeServerUser = realBob;
		harness.setOnline(true);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.user?.id, realBob.id, 'tab transitions to new SSO user');
		assert.equal(page.user?.householdId, realBob.householdId);
		assert.equal(
			page.kitchen.shopping.some((item) => item.id === 'alice-private-item'),
			false,
			"Alice's staged items must never appear in or upload to Bob's household"
		);
		assert.equal(
			backend.getState(realBob)?.shopping.some((item) => item.id === 'alice-private-item') ?? false,
			false,
			"Bob's server household state remains untouched by Alice's journal"
		);
		assert.equal(page.editingRecipe, null, 'switching SSO account clears open recipe editor');
		assert.equal(page.importSession.text, '', 'switching SSO account clears open import session');
		assert.equal(page.pantryInput, '', 'switching SSO account clears pantry input');
		assert.equal(butler.open, false, 'switching SSO account closes ButlerChat');
		assert.equal(butler.messages.length, 0, 'switching SSO account clears ButlerChat transcript');
		assert.equal(butler.draft, '', 'switching SSO account clears ButlerChat draft');
		assert.equal(
			statusMod.statusStore.state.toast,
			null,
			'switching SSO account clears prior Undo toast'
		);

		// Alice's durable journal entry remains safely scoped to Alice's key in localStorage
		const aliceJournalPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(realAlice.id)}:${encodeURIComponent(realAlice.householdId)}:`;
		assert.ok([...localStore.keys()].some((key) => key.startsWith(aliceJournalPrefix)));
		assert.equal(localStore.has('flavorithm-last-account'), false);

		// Switching household for the same user (realBob -> realAlice.householdId) also clears prior tab context
		page.editingRecipeMode = 'create';
		page.editingRecipe = makeRecipe('bob-personal-draft', 'Bob Personal Draft');
		butler.open = true;
		butler.messages = [{ id: 2, role: 'user', content: 'Bob personal household chat' }];
		backend
			.getDatabase()
			.prepare('UPDATE users SET household_id = ? WHERE id = ?')
			.run(realAlice.householdId, realBob.id);
		activeServerUser = { ...userBob, id: realBob.id, householdId: realAlice.householdId };
		await page.refreshAuth();
		await flushMicrotasks();

		assert.equal(page.user?.householdId, realAlice.householdId);
		assert.equal(page.editingRecipe, null, 'switching household clears open recipe editor');
		assert.equal(butler.messages.length, 0, 'switching household clears ButlerChat transcript');
	} finally {
		harness.dispose();
	}
});

test('AI provider credential errors (#101 409/502/503 and bare local 401) never mark the app session expired or clear user/drafts', async () => {
	const serverState = dataMod.createNewUserState();
	for (const authMode of ['oidc', 'local'] as const) {
		let nextAiResponse: () => Response = () =>
			Response.json(
				{ error: 'Reconnect ChatGPT in Settings to continue.', code: 'chatgpt_reauth_required' },
				{ status: 409 }
			);

		const harness = await mountManagedHarness({
			authMode,
			fetchImpl: async (input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
				if (url.includes('/api/auth')) {
					return Response.json({
						user: userAlice,
						authMode,
						loginUrl: authMode === 'oidc' ? '/auth/login' : null,
						logoutUrl: authMode === 'oidc' ? '/auth/logout' : null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					});
				}
				if (url.endsWith('/api/connections/chatgpt')) {
					return Response.json({ configured: true, mode: 'self-service', accounts: [] });
				}
				if (url.endsWith('/api/state')) {
					return Response.json(
						{ state: serverState, userId: userAlice.id, householdId: userAlice.householdId },
						{ headers: { ETag: '"etag-ai"' } }
					);
				}
				if (url.endsWith('/api/butler')) {
					return nextAiResponse();
				}
				throw new Error(`Unexpected URL: ${url}`);
			}
		});

		try {
			const { page, butler, assignedUrls } = harness;
			page.editingRecipeMode = 'create';
			page.editingRecipe = makeRecipe('ai-draft', 'Lemon Risotto');
			butler.open = true;
			butler.draft = 'What herbs pair well with lemon risotto?';

			const providerCases: Array<{
				status: number;
				code?: string;
				body?: Record<string, string>;
				plainText?: string;
			}> = [
				{
					status: 409,
					code: 'chatgpt_reauth_required',
					body: {
						error: 'Reconnect ChatGPT in Settings to continue.',
						code: 'chatgpt_reauth_required'
					}
				},
				{
					status: 409,
					code: 'provider_auth',
					body: { error: 'Provider API key was rejected.', code: 'provider_auth' }
				},
				{
					status: 503,
					code: 'chatgpt_refresh_not_ready',
					body: {
						error: 'Refreshing your ChatGPT connection. Try again in a few seconds.',
						code: 'chatgpt_refresh_not_ready'
					}
				},
				{
					status: 503,
					code: 'host_ai_unavailable',
					body: {
						error: 'Hosted ChatGPT is temporarily unavailable.',
						code: 'host_ai_unavailable'
					}
				},
				{
					status: 502,
					code: 'chatgpt_refresh_failed',
					body: {
						error: 'Could not refresh your ChatGPT connection right now.',
						code: 'chatgpt_refresh_failed'
					}
				},
				// Structured JSON 401 with a provider/account reauth code (not session_expired / 'Authentication required')
				{
					status: 401,
					code: 'provider_auth',
					body: { error: 'Upstream model rejected credentials.', code: 'provider_auth' }
				},
				{
					status: 401,
					code: 'chatgpt_account_reauth_required',
					body: {
						error: 'Reconnect this ChatGPT account to continue.',
						code: 'chatgpt_account_reauth_required'
					}
				}
			];
			if (authMode === 'local') {
				providerCases.push({
					status: 401,
					plainText: 'Upstream gateway unauthorized'
				});
			}

			for (const entry of providerCases) {
				nextAiResponse = () =>
					entry.plainText !== undefined
						? new Response(entry.plainText, {
								status: entry.status,
								headers: { 'Content-Type': 'text/plain; charset=utf-8' }
							})
						: Response.json(entry.body, { status: entry.status });

				await assert.rejects(
					() => page.request('/api/butler', { prompt: 'Help' }),
					(err: any) => {
						assert.equal(err.status, entry.status);
						if (entry.code) assert.equal(err.code, entry.code);
						return true;
					}
				);
				assert.equal(page.sessionExpired, false, `status ${entry.status} must not expire session`);
				assert.equal(page.householdLocked, false, `status ${entry.status} must not lock household`);
				assert.equal(page.user?.id, userAlice.id);
				assert.equal(page.editingRecipe?.id, 'ai-draft');
				assert.equal(butler.draft, 'What herbs pair well with lemon risotto?');
				assert.deepEqual(assignedUrls, []);
			}
		} finally {
			harness.dispose();
		}
	}
});

test('quarantined journal backups (#129) during 503, blocked expired-session exports (#107), and blocked Web Storage (#129) work cleanly in managed SSO mode', async () => {
	const quarantinedKey = `flavorithm-quarantined-journal:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}:corrupt-1`;
	const quarantinedPayload = JSON.stringify({
		reason: 'unparseable pending journal',
		raw: '{"corrupt":true'
	});
	let state503 = true;
	let session401 = false;
	let exportFetchCalls = 0;

	const harness = await mountManagedHarness({
		authMode: 'oidc',
		seedLocalStorage: { [quarantinedKey]: quarantinedPayload },
		fetchImpl: async (input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: session401 ? null : userAlice,
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state')) {
				if (session401) {
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				if (state503) {
					return Response.json(
						{ error: 'Kitchen storage is temporarily unavailable' },
						{ status: 503 }
					);
				}
				return Response.json(
					{
						state: dataMod.createNewUserState(),
						userId: userAlice.id,
						householdId: userAlice.householdId
					},
					{ headers: { ETag: '"etag-q"' } }
				);
			}
			if (url.endsWith('/api/export')) {
				exportFetchCalls += 1;
				if (session401) {
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				return Response.json(
					{ error: 'Kitchen storage is temporarily unavailable' },
					{ status: 503 }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	});

	try {
		const { page, downloads } = harness;
		assert.equal(page.user?.id, userAlice.id);
		assert.equal(page.quarantinedSync, true);
		assert.equal(page.householdLocked, false);
		assert.equal(
			page.syncErrors,
			'Kitchen storage is temporarily unavailable',
			'initial 503 load overwrites syncErrors while quarantined backup remains tracked'
		);
		const bannerAfter503 = harness.renderSyncBanner();
		assert.match(
			bannerAfter503,
			/Back up my changes/,
			'quarantined journal keeps Back up my changes visible during 503 outage'
		);

		// During 503 outage (not expired), exportKitchen falls back to device data including quarantined journal (#129)
		await page.exportKitchen();
		assert.equal(downloads.length, 1);
		const archive = JSON.parse(downloads[0].text);
		assert.notEqual(archive.source, 'account');
		assert.equal(archive.quarantined?.length, 1);
		assert.equal(archive.quarantined?.[0]?.key, quarantinedKey);

		// When /api/export returns 401 while online before reconnectKitchen ran, exportKitchen fails fast (1 call, no retry), locks the household, and downloads nothing
		exportFetchCalls = 0;
		state503 = false;
		session401 = true;
		await page.exportKitchen();
		assert.equal(exportFetchCalls, 1, '401 on /api/export fails fast without retry');
		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);
		assert.equal(page.toast, 'Sign in again to export your kitchen.');
		assert.equal(downloads.length, 1, '401 on /api/export must not download household data');

		// Once sessionExpired is true, subsequent exportKitchen calls block immediately before hitting /api/export
		await page.exportKitchen();
		assert.equal(exportFetchCalls, 1, 'locked household blocks export before network request');
		assert.equal(downloads.length, 1);
		const lockedBanner = harness.renderSyncBanner();
		assert.match(lockedBanner, /Sign in to unlock/);
		assert.doesNotMatch(lockedBanner, /Back up my changes/);
	} finally {
		harness.dispose();
	}

	// Blocked localStorage + sessionStorage (SecurityError getters) in managed SSO mode
	const blockedHarness = await mountManagedHarness({
		authMode: 'proxy',
		blockStorage: true,
		fetchImpl: async (input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: userAlice,
					authMode: 'proxy',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state')) {
				return Response.json(
					{
						state: dataMod.createNewUserState(),
						userId: userAlice.id,
						householdId: userAlice.householdId
					},
					{ headers: { ETag: '"etag-blocked"' } }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	});

	try {
		assert.equal(blockedHarness.page.user?.id, userAlice.id);
		assert.equal(blockedHarness.page.syncReady, true);
		blockedHarness.setOnline(false);
		blockedHarness.page.kitchen.pantry = [
			{ id: 'mem-salt', name: 'Sea salt', quantity: 1, unit: 'box', category: 'Spices' }
		];
		await flushMicrotasks();
		assert.equal(
			blockedHarness.page.pendingSync,
			true,
			'in-memory fallback stages offline edits when browser storage throws SecurityError'
		);
	} finally {
		blockedHarness.dispose();
	}
});

test('SSR locked household view (#107) hides household contents, ButlerChat, overlays, and Settings data exports on confirmed expiry', () => {
	const secretRecipe = makeRecipe('secret-ragu', 'Secret Nonna Ragu');
	const populateSensitiveKitchen = (api: ManagedPageApi) => {
		api.ready = true;
		api.kitchenLoaded = true;
		api.user = userAlice;
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'aged-balsamic',
					name: 'Private Aged Balsamic',
					quantity: 1,
					unit: 'bottle',
					category: 'Pantry'
				}
			],
			recipes: [secretRecipe],
			meals: [
				{ id: 'meal-1', date: '2026-12-05', slot: 'Dinner', recipeId: secretRecipe.id, servings: 4 }
			],
			shopping: [
				{
					id: 'truffle-butter',
					name: 'Private Truffle Butter',
					quantity: 2,
					unit: 'pack',
					category: 'Dairy & eggs',
					checked: false
				}
			]
		};
		api.selected = secretRecipe;
		api.editingRecipe = secretRecipe;
	};

	const unlockedHtml = renderPageSsrHtml({ authMode: 'oidc' }, (api) => {
		populateSensitiveKitchen(api);
		api.sessionExpired = false;
	});
	assert.doesNotMatch(unlockedHtml, /Household kitchen locked/);
	assert.match(unlockedHtml, /Secret Nonna Ragu/);
	assert.match(unlockedHtml, /Basil kitchen chat/);
	assert.match(unlockedHtml, /<h2>Secret Nonna Ragu<\/h2>/);
	assert.match(unlockedHtml, /<h2 id="recipe-editor-title">Edit saved recipe<\/h2>/);

	for (const pageId of ['recipes', 'pantry', 'planner', 'shopping'] as const) {
		const lockedHtml = renderPageSsrHtml({ authMode: 'oidc' }, (api) => {
			populateSensitiveKitchen(api);
			api.page = pageId;
			api.sessionExpired = true;
		});
		assert.match(lockedHtml, /class="locked-household\b/);
		assert.match(lockedHtml, /Household kitchen locked/);
		assert.match(lockedHtml, /Sign in to unlock/);
		assert.doesNotMatch(lockedHtml, /Secret Nonna Ragu/);
		assert.doesNotMatch(lockedHtml, /Private Aged Balsamic/);
		assert.doesNotMatch(lockedHtml, /Private Truffle Butter/);
		assert.doesNotMatch(lockedHtml, /Back up my changes/);
		assert.doesNotMatch(lockedHtml, /data-test-marker="butler-chat"/);
		assert.doesNotMatch(lockedHtml, /data-test-marker="recipe-detail"/);
		assert.doesNotMatch(lockedHtml, /data-test-marker="recipe-editor"/);
	}

	const lockedSettingsHtml = renderPageSsrHtml({ authMode: 'local' }, (api) => {
		populateSensitiveKitchen(api);
		api.sessionExpired = true;
		api.modal = 'settings';
	});
	assert.match(lockedSettingsHtml, /Household kitchen locked/);
	assert.match(lockedSettingsHtml, /Sign in to unlock/);
	assert.match(lockedSettingsHtml, /Sign out to guest kitchen/);
	assert.doesNotMatch(lockedSettingsHtml, /Export my data/);
	assert.doesNotMatch(lockedSettingsHtml, /Your profile/);
	assert.doesNotMatch(lockedSettingsHtml, /Update password/);
	assert.doesNotMatch(lockedSettingsHtml, /Delete account/);
	assert.doesNotMatch(lockedSettingsHtml, /data-test-marker="voice-settings"/);
	assert.doesNotMatch(lockedSettingsHtml, /data-test-marker="ai-connection"/);
});

test('confirmed expiry blocks all household edits and exports until the same identity is authenticated again across local and OIDC modes', async () => {
	const initialRecipe = makeRecipe('heirloom-pie', 'Heirloom Tomato Galette');
	const initialMeal: Meal = {
		id: 'meal-galette',
		date: '2026-12-06',
		slot: 'Dinner',
		recipeId: initialRecipe.id,
		servings: 4,
		completedAt: '2026-12-06T18:30:00.000Z',
		leftoverServings: 2
	};
	let aliceServerState: AppState = {
		...dataMod.createNewUserState(),
		pantry: [
			{
				id: 'pantry-flour',
				name: 'Bread Flour',
				quantity: 1,
				unit: 'bag',
				category: 'Baking'
			},
			{
				id: 'pantry-butter',
				name: 'Cultured Butter',
				quantity: 0,
				unit: 'block',
				category: 'Dairy & eggs'
			}
		],
		recipes: [initialRecipe],
		meals: [initialMeal],
		shopping: [
			{
				id: 'shop-thyme',
				name: 'Fresh Thyme',
				quantity: 1,
				unit: 'bunch',
				category: 'Produce',
				checked: true
			}
		]
	};
	const bobServerState: AppState = {
		...dataMod.createNewUserState(),
		pantry: [
			{ id: 'bob-rice', name: 'Bob Jasmine Rice', quantity: 2, unit: 'kg', category: 'Grains' }
		]
	};
	const userAliceReassigned: User = {
		...userAlice,
		householdId: 'hh-reassigned'
	};
	let reassignedServerState: AppState = {
		...dataMod.createNewUserState(),
		pantry: [
			{
				id: 'reassigned-oats',
				name: 'Reassigned Rolled Oats',
				quantity: 1,
				unit: 'bag',
				category: 'Grains'
			}
		]
	};

	let stateOutage503 = false;
	let sessionExpiredOnServer = false;
	let activeServerUser: User = userAlice;
	let apiCallCountWhileLocked = 0;
	let settingsBackgroundCallsWhileLocked = 0;

	const stateForServerUser = (target: User): AppState => {
		if (target.id === userBob.id) return bobServerState;
		if (target.householdId === userAliceReassigned.householdId) return reassignedServerState;
		return aliceServerState;
	};

	const harness = await mountManagedHarness({
		authMode: 'local',
		fetchImpl: async (input, init) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}'));
				if (body.password === 'wrong-password-123') {
					return Response.json({ error: 'Invalid credentials' }, { status: 401 });
				}
				if (body.email === userBob.email) {
					sessionExpiredOnServer = false;
					activeServerUser = userBob;
					return Response.json({ user: userBob });
				}
				if (body.password === 'reassigned-household-password') {
					sessionExpiredOnServer = false;
					activeServerUser = userAliceReassigned;
					return Response.json({ user: userAliceReassigned });
				}
				sessionExpiredOnServer = false;
				activeServerUser = userAlice;
				return Response.json({ user: userAlice });
			}
			if (url.includes('/api/auth')) {
				return Response.json({
					user: sessionExpiredOnServer ? null : activeServerUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: true, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				if (sessionExpiredOnServer) settingsBackgroundCallsWhileLocked += 1;
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state')) {
				if (sessionExpiredOnServer) {
					apiCallCountWhileLocked += 1;
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				if (stateOutage503) {
					return Response.json(
						{ error: 'Kitchen storage is temporarily unavailable' },
						{ status: 503 }
					);
				}
				if (init?.method === 'PUT') {
					const parsed = JSON.parse(String(init.body));
					assert.equal(parsed.expectedUserId, activeServerUser.id);
					assert.equal(parsed.expectedHouseholdId, activeServerUser.householdId);
					if (
						activeServerUser.id === userAlice.id &&
						activeServerUser.householdId === userAlice.householdId
					) {
						aliceServerState = guestMod.sanitizeKitchenState(parsed.state);
						return Response.json({ state: aliceServerState }, { headers: { ETag: '"alice-2"' } });
					}
					if (activeServerUser.householdId === userAliceReassigned.householdId) {
						reassignedServerState = guestMod.sanitizeKitchenState(parsed.state);
						return Response.json(
							{ state: reassignedServerState },
							{ headers: { ETag: '"reassigned-2"' } }
						);
					}
					return Response.json({ state: bobServerState }, { headers: { ETag: '"bob-2"' } });
				}
				const targetState = stateForServerUser(activeServerUser);
				return Response.json(
					{
						state: targetState,
						userId: activeServerUser.id,
						householdId: activeServerUser.householdId
					},
					{
						headers: {
							ETag:
								activeServerUser.id === userBob.id
									? '"bob-1"'
									: activeServerUser.householdId === userAliceReassigned.householdId
										? '"reassigned-1"'
										: '"alice-1"'
						}
					}
				);
			}
			if (url.endsWith('/api/export')) {
				if (sessionExpiredOnServer) {
					apiCallCountWhileLocked += 1;
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				const targetState = stateForServerUser(activeServerUser);
				return Response.json({
					exportedAt: '2026-12-04T18:00:00.000Z',
					user: activeServerUser,
					state: targetState
				});
			}
			if (url.endsWith('/api/voice')) {
				if (sessionExpiredOnServer) settingsBackgroundCallsWhileLocked += 1;
				return Response.json({ available: false });
			}
			if (url.includes('/api/models')) {
				if (sessionExpiredOnServer) settingsBackgroundCallsWhileLocked += 1;
				return Response.json({ providers: [], accountModels: [] });
			}
			if (!sessionExpiredOnServer && url.endsWith('/api/household')) {
				return Response.json({
					members: [
						{
							id: activeServerUser.id,
							name: activeServerUser.name,
							email: activeServerUser.email,
							role: 'owner'
						}
					],
					invites: [],
					canManage: true
				});
			}
			if (sessionExpiredOnServer) {
				apiCallCountWhileLocked += 1;
				return Response.json(
					{ error: 'Authentication required', code: 'session_expired' },
					{ status: 401 }
				);
			}
			throw new Error(`Unexpected URL while unlocked: ${url}`);
		}
	});

	try {
		const { page, localStore, downloads } = harness;
		assert.equal(page.user?.id, userAlice.id);
		assert.equal(page.householdLocked, false);

		// Stage a pre-expiry edit under Alice during a transient 503 outage (household stays unlocked!), then transition to confirmed 401 expiry -> household locks
		stateOutage503 = true;
		page.kitchen.pantry = [
			...page.kitchen.pantry,
			{
				id: 'pre-expiry-saffron',
				name: 'Pre-expiry Saffron',
				quantity: 1,
				unit: 'tin',
				category: 'Spices'
			}
		];
		await flushMicrotasks();
		await page.retrySync();
		await flushMicrotasks();
		assert.equal(page.householdLocked, false, '503 outage keeps household unlocked');

		const aliceJournalPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}:`;
		const aliceJournalKey = [...localStore.keys()].find((key) =>
			key.startsWith(aliceJournalPrefix)
		);
		assert.ok(aliceJournalKey, 'pre-expiry edit is staged under Alice journal key');

		stateOutage503 = false;
		sessionExpiredOnServer = true;
		await page.retrySync();
		await flushMicrotasks();
		await page.reconnectKitchen();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);
		assert.equal(page.user?.id, userAlice.id);

		const snapshotOnLock = JSON.stringify(page.kitchen);
		const journalOnLock = localStore.get(aliceJournalKey);
		const fakeSubmit = { preventDefault() {} } as unknown as SubmitEvent;
		apiCallCountWhileLocked = 0;

		// Attempt every household edit pathway while locked -> all must be rejected with zero state or journal mutation
		page.pantryInput = '5 avocados';
		await page.addIngredients(fakeSubmit);
		await page.startPantryEdit(page.kitchen.pantry[0]);
		await page.savePantryEdit();
		page.removePantryItem(page.kitchen.pantry[0]);
		page.restockPantryItems(['pantry-butter']);
		page.cookFromPantry();

		page.saveRecipe(makeRecipe('injected-recipe', 'Injected Recipe'));
		page.toggleRecipeHidden(initialRecipe);
		page.openNewRecipe();
		page.openDuplicateRecipe(initialRecipe);
		page.openRecipeEditor(initialRecipe);
		page.saveEditedRecipe({ ...initialRecipe, title: 'Mutated Title' });
		page.askDeleteRecipe(initialRecipe);
		page.confirmDeleteRecipe();
		page.openImport('Injected text');
		page.importRecipe('https://recipes.example/secret');
		await page.captureImport({ prompt: 'Injected' }, new AbortController().signal);
		page.saveImportedRecipe(makeRecipe('imported-locked', 'Imported While Locked'));
		await page.generate(fakeSubmit);
		await page.refreshNutrition();

		page.openRecipePicker();
		page.choosePickedRecipe(initialRecipe);
		page.planRecipe(initialRecipe);
		await page.addMeal(fakeSubmit);
		page.editPlannedMeal(initialMeal);
		await page.saveMealChanges(fakeSubmit);
		page.openCookDialog(initialMeal);
		page.openRecipeCookDialog(initialRecipe);
		await page.markMealCooked(fakeSubmit);
		page.consumeLeftoverServing(initialMeal);
		page.clearMealLeftovers(initialMeal);
		page.removePlannedMeal(initialMeal);

		page.shoppingText = 'Injected Milk';
		page.addShoppingQuickItem();
		page.toggleShoppingChecked(page.kitchen.shopping[0]);
		await page.startEditingShoppingItem(page.kitchen.shopping[0]);
		page.applyShoppingEdit(page.kitchen.shopping[0]);
		page.movePurchasedToPantry();
		page.removeShoppingItem(page.kitchen.shopping[0]);
		page.shoppingFor([initialRecipe], undefined, 'locked-test');

		page.dismissPreferencePrompt();
		page.dismissOnboarding();
		page.finishOnboarding(fakeSubmit);
		page.freshKitchen();

		await assert.rejects(
			() => page.askButler('Mutate my kitchen', []),
			/Sign in again to view or edit your household kitchen/
		);
		assert.throws(
			() =>
				page.applyButler(
					[{ action: 'add_shopping', items: [{ name: 'Leak', quantity: 1, unit: 'pc' }] }],
					''
				),
			/Sign in again to view or edit your household kitchen/
		);
		page.openButlerControl('import');
		page.askBasilFromRecipe(initialRecipe, 4);

		await page.household();
		await page.refreshHousehold();
		await page.invite();
		await page.join(fakeSubmit);
		await page.leaveHousehold(fakeSubmit);
		await page.sendEmailVerification();
		await page.saveAccountProfile(fakeSubmit);
		await page.submitPasswordChange(fakeSubmit);
		page.openCookedRecipe(initialRecipe, 4, true);
		await page.refreshAISettings();
		await page.retrySync();
		await flushMicrotasks();

		assert.equal(page.selected, null, 'openCookedRecipe is blocked while household is locked');
		assert.equal(page.isAIReady(), false, 'AI readiness is false while household is locked');
		assert.equal(
			JSON.stringify(page.kitchen),
			snapshotOnLock,
			'every edit pathway is blocked while sessionExpired locks the household'
		);
		assert.equal(
			localStore.get(aliceJournalKey) ?? null,
			journalOnLock,
			'post-expiry edit attempts never write to Alice durable journal'
		);
		assert.equal(apiCallCountWhileLocked, 0, 'locked mutators short-circuit before network calls');
		assert.equal(page.modal, 'auth', 'locked edit prompt directs user to re-authenticate');

		// Opening Settings while locked checks /api/auth only and suppresses /api/connections/chatgpt, /api/models, and /api/voice
		settingsBackgroundCallsWhileLocked = 0;
		await page.openSettings();
		await flushMicrotasks();
		assert.equal(page.modal, 'settings');
		assert.equal(page.householdLocked, true);
		assert.equal(
			settingsBackgroundCallsWhileLocked,
			0,
			'openSettings while locked makes zero /api/connections/chatgpt, /api/models, or /api/voice requests'
		);

		// Attempt every export/share pathway while locked -> zero downloads
		await page.exportKitchen();
		page.exportPendingChanges();
		await flushMicrotasks();
		await page.exportList();
		await page.shareRecipe(initialRecipe, 4);
		assert.equal(downloads.length, 0, 'expired household cannot be exported via any pathway');
		assert.equal(page.toast, 'Sign in again to export your kitchen.');

		// Wrong password (401 on POST /api/auth) keeps household locked under Alice
		page.modal = 'auth';
		page.authFormMode = 'login';
		page.email = userAlice.email;
		page.password = 'wrong-password-123';
		await page.authenticate(fakeSubmit);
		await flushMicrotasks();
		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);
		assert.equal(page.user?.id, userAlice.id);

		// Signing in as the SAME user.id in a DIFFERENT household (userAliceReassigned) must NOT expose, edit, or export the old household
		page.authFormMode = 'login';
		page.email = userAlice.email;
		page.password = 'reassigned-household-password';
		await page.authenticate(fakeSubmit);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.user?.id, userAlice.id);
		assert.equal(page.user?.householdId, userAliceReassigned.householdId);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.deepEqual(
			page.kitchen.pantry.map((item) => item.id),
			['reassigned-oats'],
			'same user.id in a reassigned household never exposes the old household state or pre-expiry journal'
		);
		assert.equal(
			localStore.get(aliceJournalKey) ?? null,
			null,
			'old household journal is detached from active storage when the same user.id changes households'
		);
		assert.ok(
			localStore.get(
				`flavorithm-detached-recovery:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}`
			),
			'old household journal remains recoverable under its original identity'
		);
		await page.exportKitchen();
		assert.equal(downloads.length, 1);
		const reassignedExport = JSON.parse(downloads[0].text);
		assert.deepEqual(
			reassignedExport.state.pantry.map((item: { id: string }) => item.id),
			['reassigned-oats'],
			'exporting from reassigned household never leaks old household items'
		);
		downloads.length = 0;

		// Signing in as a DIFFERENT user (Bob) also keeps Alice's old household and journal isolated
		page.authFormMode = 'login';
		page.email = userBob.email;
		page.password = 'valid-bob-password';
		await page.authenticate(fakeSubmit);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.user?.id, userBob.id);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(
			page.kitchen.pantry.some(
				(item) => item.id === 'pantry-flour' || item.id === 'pre-expiry-saffron'
			),
			false,
			"authenticating as Bob never exposes Alice's locked household or pre-expiry journal"
		);
		assert.equal(page.kitchen.pantry[0]?.id, 'bob-rice');
		assert.equal(
			localStore.get(aliceJournalKey) ?? null,
			null,
			"Alice's pre-expiry journal stays detached while Bob uses the tab"
		);

		// Re-authenticating as the SAME (user.id, householdId) unlocks Alice's original household and flushes pre-expiry journal
		activeServerUser = userAlice;
		sessionExpiredOnServer = false;
		await page.refreshAuth();
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.user?.id, userAlice.id);
		assert.equal(page.user?.householdId, userAlice.householdId);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.ok(
			aliceServerState.pantry.some((item) => item.id === 'pre-expiry-saffron'),
			'same-identity authentication unlocks Alice household and flushes pre-expiry journal to server'
		);

		// Verify first-contact local-mode offline edit -> server session expiry -> online reconnectKitchen() (GET /api/auth -> { user: null } without prior 401 on /api/state) locks household instead of wiping tab identity
		harness.setOnline(false);
		page.kitchen.pantry = [
			...page.kitchen.pantry,
			{
				id: 'offline-cardamom',
				name: 'Offline Cardamom',
				quantity: 2,
				unit: 'jar',
				category: 'Spices'
			}
		];
		await flushMicrotasks();
		sessionExpiredOnServer = true;
		apiCallCountWhileLocked = 0;
		harness.setOnline(true);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(
			page.sessionExpired,
			true,
			'local reconnect with GET /api/auth returning null marks sessionExpired'
		);
		assert.equal(
			page.householdLocked,
			true,
			'local reconnect with GET /api/auth returning null locks the household view'
		);
		assert.equal(
			page.user?.id,
			userAlice.id,
			'local reconnect expiry retains tab user identity instead of dropping to guest kitchen'
		);
		assert.equal(
			apiCallCountWhileLocked,
			0,
			'local reconnect expiry locks before hitting /api/state'
		);

		// Attempt export while locked from local reconnect expiry -> blocked; also lock check on 401 /api/export fallback
		await page.exportKitchen();
		assert.equal(downloads.length, 0);

		page.startSessionRenewal();
		assert.equal(page.modal, 'auth');
		assert.equal(page.email, userAlice.email);
		page.password = 'valid-alice-password';
		await page.authenticate(fakeSubmit);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(page.user?.id, userAlice.id);
		assert.ok(
			aliceServerState.pantry.some((item) => item.id === 'offline-cardamom'),
			're-authenticating as same (user.id, householdId) flushes offline edit staged prior to local reconnect expiry'
		);

		// Editing and exporting work again now that the same identity is authenticated
		page.shoppingText = 'Unlocked Olive Oil';
		page.addShoppingQuickItem();
		await flushMicrotasks();
		assert.ok(
			page.kitchen.shopping.some((item) => item.name.toLowerCase().includes('unlocked olive oil')),
			'same-identity re-authentication restores household editing'
		);

		await page.exportKitchen();
		await page.exportList();
		assert.equal(
			downloads.length,
			2,
			'same-identity re-authentication restores kitchen and list exports'
		);
		const unlockedExport = JSON.parse(downloads[0].text);
		assert.equal(unlockedExport.source, 'account');
		assert.ok(
			unlockedExport.state.pantry.some((item: { id: string }) => item.id === 'pre-expiry-saffron')
		);
		assert.ok(
			unlockedExport.state.pantry.some((item: { id: string }) => item.id === 'offline-cardamom')
		);
	} finally {
		harness.dispose();
	}

	// Verify OIDC managed-auth mode: reconnect/refreshAuth with expired session locks household, blocks edits & exports, rejects cross-account leaks, and unlocks when same OIDC identity authenticates again
	let oidcExpired = false;
	let oidcUser: User = userAlice;
	let oidcAliceState: AppState = {
		...dataMod.createNewUserState(),
		pantry: [
			{ id: 'oidc-pesto', name: 'OIDC Basil Pesto', quantity: 2, unit: 'jar', category: 'Pantry' }
		]
	};
	const oidcHarness = await mountManagedHarness({
		authMode: 'oidc',
		fetchImpl: async (input, init) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: oidcExpired ? null : oidcUser,
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state')) {
				if (oidcExpired) {
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				if (init?.method === 'PUT') {
					const parsed = JSON.parse(String(init.body));
					assert.equal(parsed.expectedUserId, oidcUser.id);
					assert.equal(parsed.expectedHouseholdId, oidcUser.householdId);
					if (oidcUser.id === userAlice.id && oidcUser.householdId === userAlice.householdId) {
						oidcAliceState = guestMod.sanitizeKitchenState(parsed.state);
						return Response.json({ state: oidcAliceState }, { headers: { ETag: '"oidc-a2"' } });
					}
					if (oidcUser.householdId === userAliceReassigned.householdId) {
						reassignedServerState = guestMod.sanitizeKitchenState(parsed.state);
						return Response.json(
							{ state: reassignedServerState },
							{ headers: { ETag: '"oidc-r2"' } }
						);
					}
					return Response.json({ state: bobServerState }, { headers: { ETag: '"oidc-b2"' } });
				}
				const st =
					oidcUser.id === userAlice.id && oidcUser.householdId === userAlice.householdId
						? oidcAliceState
						: oidcUser.householdId === userAliceReassigned.householdId
							? reassignedServerState
							: bobServerState;
				return Response.json(
					{ state: st, userId: oidcUser.id, householdId: oidcUser.householdId },
					{ headers: { ETag: '"oidc-1"' } }
				);
			}
			if (url.endsWith('/api/export')) {
				if (oidcExpired) {
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				return Response.json({
					exportedAt: '2026-12-04T19:00:00.000Z',
					user: oidcUser,
					state:
						oidcUser.id === userAlice.id && oidcUser.householdId === userAlice.householdId
							? oidcAliceState
							: oidcUser.householdId === userAliceReassigned.householdId
								? reassignedServerState
								: bobServerState
				});
			}
			return Response.json({ available: false });
		}
	});

	try {
		const { page, downloads } = oidcHarness;
		assert.equal(page.user?.id, userAlice.id);

		// Stage pre-expiry edit, then OIDC session expires on reconnect
		oidcHarness.setOnline(false);
		page.kitchen.shopping = [
			{
				id: 'oidc-capers',
				name: 'OIDC Capers',
				quantity: 1,
				unit: 'jar',
				category: 'Pantry',
				checked: false
			}
		];
		await flushMicrotasks();

		oidcExpired = true;
		oidcHarness.setOnline(true);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);

		// Edits and exports are blocked while OIDC session is expired
		const lockedSnapshot = JSON.stringify(page.kitchen);
		page.shoppingText = 'Blocked Item';
		page.addShoppingQuickItem();
		await page.exportKitchen();
		await page.exportList();
		assert.equal(JSON.stringify(page.kitchen), lockedSnapshot);
		assert.equal(downloads.length, 0);

		// Re-authenticating via OIDC as same user.id in a reassigned household does NOT expose or sync the old OIDC household
		oidcExpired = false;
		oidcUser = userAliceReassigned;
		await page.refreshAuth();
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.user?.id, userAlice.id);
		assert.equal(page.user?.householdId, userAliceReassigned.householdId);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(
			page.kitchen.pantry.some((item) => item.id === 'oidc-pesto'),
			false,
			'OIDC reassigned household does not expose old household pantry'
		);
		assert.equal(
			page.kitchen.shopping.some((item) => item.id === 'oidc-capers'),
			false,
			'OIDC reassigned household does not replay old household journal'
		);
		assert.equal(
			oidcAliceState.shopping.some((item) => item.id === 'oidc-capers'),
			false,
			'old OIDC household server state remains untouched until same (userId, householdId) authenticates'
		);

		// Same OIDC (user.id, householdId) authenticates again -> unlocks old household, syncs pre-expiry journal, and restores edits & exports
		oidcUser = userAlice;
		await page.refreshAuth();
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.ok(oidcAliceState.shopping.some((item) => item.id === 'oidc-capers'));

		await page.exportKitchen();
		assert.equal(downloads.length, 1);
		const oidcExport = JSON.parse(downloads[0].text);
		assert.ok(oidcExport.state.shopping.some((item: { id: string }) => item.id === 'oidc-capers'));
	} finally {
		oidcHarness.dispose();
	}
});

function seedLocalPendingKitchen(user: User, baseState: AppState, localState: AppState) {
	const { store, storage } = makeEnumerableStorage();
	storage.setItem('flavorithm-last-account', JSON.stringify(user));
	offlineMod.writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base: baseState,
		local: localState,
		etag: '"etag-local-1"',
		createdAt: 1_000,
		updatedAt: 1_200,
		writerId: 'tab-offline',
		writeId: 'write-offline-1'
	});
	return Object.fromEntries(store);
}

const localUserAda: User = {
	id: 'local-ada',
	name: 'Ada Local',
	email: 'ada@local.test',
	householdId: 'house-local-ada',
	emailVerified: true
};

test('local auth offline reload with pending edits stays unlocked, allows export and offline logout protection, and syncs on valid reconnect', async () => {
	const baseState = dataMod.createNewUserState();
	baseState.pantry = [
		{ id: 'p-flour', name: 'Flour', quantity: 2, unit: 'kg', category: 'Pantry' }
	];
	const pendingState = structuredClone(baseState);
	pendingState.pantry.push({
		id: 'p-offline-basil',
		name: 'Fresh basil',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce'
	});

	let serverState = structuredClone(baseState);
	serverState.shopping = [
		{
			id: 's-remote-lemons',
			name: 'Lemons',
			quantity: 4,
			unit: 'whole',
			category: 'Produce',
			checked: false
		}
	];
	let serverEtag = '"etag-local-2"';
	let offline = true;

	const harness = await mountManagedHarness({
		authMode: 'local',
		initialOnline: false,
		seedLocalStorage: seedLocalPendingKitchen(localUserAda, baseState, pendingState),
		fetchImpl: async (input, init) => {
			if (offline) throw new TypeError('Failed to fetch');
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: localUserAda,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ configured: false, mode: 'unavailable', accounts: [] });
			}
			if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
				return Response.json(
					{
						state: serverState,
						userId: localUserAda.id,
						householdId: localUserAda.householdId
					},
					{ headers: { ETag: serverEtag } }
				);
			}
			if (url.endsWith('/api/state') && init?.method === 'PUT') {
				if (new Headers(init.headers).get('If-Match') !== serverEtag) {
					return Response.json({ error: 'Precondition failed' }, { status: 412 });
				}
				const body = JSON.parse(String(init.body));
				assert.equal(body.expectedUserId, localUserAda.id);
				assert.equal(body.expectedHouseholdId, localUserAda.householdId);
				serverState = guestMod.sanitizeKitchenState(body.state);
				serverEtag = '"etag-local-3"';
				return Response.json({ state: serverState }, { headers: { ETag: serverEtag } });
			}
			throw new Error(`Unexpected local offline-reload request: ${url}`);
		}
	});

	try {
		const { page, localStore, downloads } = harness;
		assert.equal(page.online, false);
		assert.equal(page.user?.id, localUserAda.id);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(page.syncEditable, true);
		assert.equal(page.pendingSync, true);
		assert.equal(page.toast, 'Working locally. Pending edits will retry when you reconnect.');
		assert.ok(
			page.kitchen.pantry.some((item) => item.id === 'p-offline-basil'),
			'pending pantry edit is restored into unlocked kitchen'
		);

		const offlineBanner = harness.renderSyncBanner();
		assert.match(offlineBanner, /Offline · Changes pending on this device/);
		assert.match(offlineBanner, /Back up my changes/);

		// Backup export works while offline instead of failing with HOUSEHOLD_LOCKED_EXPORT_MESSAGE.
		await page.exportKitchen();
		assert.equal(downloads.length, 1);
		assert.notEqual(page.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);
		const exported = JSON.parse(downloads[0].text);
		assert.ok(
			exported.state.pantry.some((item: { id: string }) => item.id === 'p-offline-basil'),
			'offline export includes pending household edit'
		);

		// Offline logout protection keeps the user signed in and retains flavorithm-last-account.
		await page.logout({ discardUnsynced: true });
		assert.equal(page.user?.id, localUserAda.id);
		assert.equal(localStore.has('flavorithm-last-account'), true);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);

		// Reconnecting online with a valid session syncs pending edits cleanly.
		offline = false;
		harness.setOnline(true);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.online, true);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(page.pendingSync, false);
		assert.equal(page.syncReady, true);
		assert.ok(serverState.pantry.some((item) => item.id === 'p-offline-basil'));
		assert.ok(page.kitchen.shopping.some((item) => item.id === 's-remote-lemons'));
	} finally {
		harness.dispose();
	}
});

test('local auth reconnect after offline reload locks the kitchen and preserves pending edits when /api/auth returns user: null', async () => {
	const baseState = dataMod.createNewUserState();
	const pendingState = structuredClone(baseState);
	pendingState.pantry = [
		{ id: 'p-expired-save', name: 'Saffron', quantity: 1, unit: 'pinch', category: 'Spices' }
	];
	let offline = true;

	const harness = await mountManagedHarness({
		authMode: 'local',
		initialOnline: false,
		seedLocalStorage: seedLocalPendingKitchen(localUserAda, baseState, pendingState),
		fetchImpl: async (input) => {
			if (offline) throw new TypeError('Failed to fetch');
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth')) {
				return Response.json({
					user: null,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			throw new Error(`Unexpected request on expired reconnect: ${url}`);
		}
	});

	try {
		const { page, localStore } = harness;
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(page.syncEditable, true);

		offline = false;
		harness.setOnline(true);
		await flushMicrotasks();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);
		assert.equal(page.pendingSync, true);
		assert.equal(page.toast, guestMod.SESSION_EXPIRED_MESSAGE);
		assert.ok(
			[...localStore.keys()].some((key) =>
				key.startsWith(
					`flavorithm-pending-journal:v1:${encodeURIComponent(localUserAda.id)}:${encodeURIComponent(localUserAda.householdId)}:`
				)
			),
			'pending edits remain preserved in localStorage until sign-in'
		);
	} finally {
		harness.dispose();
	}
});

test('local auth online HTTP 503 startup failure with pending edits keeps kitchen unlocked, reports load error in SyncStatus, and allows export', async () => {
	const baseState = dataMod.createNewUserState();
	const pendingState = structuredClone(baseState);
	pendingState.pantry = [
		{ id: 'p-503-thyme', name: 'Thyme', quantity: 2, unit: 'sprig', category: 'Produce' }
	];

	const harness = await mountManagedHarness({
		authMode: 'local',
		initialOnline: true,
		seedLocalStorage: seedLocalPendingKitchen(localUserAda, baseState, pendingState),
		fetchImpl: async (input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth?hydrate=1')) {
				return Response.json({ error: 'Database temporarily unavailable' }, { status: 503 });
			}
			throw new Error(`Unexpected request in 503 startup test: ${url}`);
		}
	});

	try {
		const { page, downloads } = harness;
		assert.equal(page.online, true);
		assert.equal(page.user?.id, localUserAda.id);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.householdLocked, false);
		assert.equal(page.syncEditable, true);
		assert.equal(page.pendingSync, true);
		assert.equal(page.syncBannerError, 'Database temporarily unavailable');
		assert.match(harness.renderSyncBanner(), /Database temporarily unavailable/);

		await page.exportKitchen();
		assert.equal(downloads.length, 1);
		const exported = JSON.parse(downloads[0].text);
		assert.ok(exported.state.pantry.some((item: { id: string }) => item.id === 'p-503-thyme'));
	} finally {
		harness.dispose();
	}
});

test('local auth confirmed HTTP 401 startup failure with pending edits locks the kitchen and shows only SESSION_EXPIRED_MESSAGE', async () => {
	const baseState = dataMod.createNewUserState();
	const pendingState = structuredClone(baseState);
	pendingState.pantry = [
		{ id: 'p-401-mint', name: 'Mint', quantity: 1, unit: 'bunch', category: 'Produce' }
	];

	const harness = await mountManagedHarness({
		authMode: 'local',
		initialOnline: true,
		seedLocalStorage: seedLocalPendingKitchen(localUserAda, baseState, pendingState),
		fetchImpl: async (input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
			if (url.includes('/api/auth?hydrate=1')) {
				return Response.json(
					{ error: 'Authentication required', code: guestMod.SESSION_EXPIRED_CODE },
					{ status: 401 }
				);
			}
			throw new Error(`Unexpected request in 401 startup test: ${url}`);
		}
	});

	try {
		const { page, downloads } = harness;
		assert.equal(page.user?.id, localUserAda.id);
		assert.equal(page.sessionExpired, true);
		assert.equal(page.householdLocked, true);
		assert.equal(page.pendingSync, true);
		assert.equal(page.toast, guestMod.SESSION_EXPIRED_MESSAGE);

		await page.exportKitchen();
		assert.equal(downloads.length, 0);
	} finally {
		harness.dispose();
	}
});

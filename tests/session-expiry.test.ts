import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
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
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as identityHeadersMod from '../src/lib/identity-headers.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import { readPendingJournal } from '../src/lib/offline-sync.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import { createPageModulePreset } from './helpers/svelte-vm-registry.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
process.env.FLAVORITHM_AUTH_MODE = 'local';

registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith('.svelte')) {
			const filename = fileURLToPath(url);
			let source = readFileSync(filename, 'utf8');
			if (filename.endsWith('src/routes/+page.svelte')) {
				const instanceStart = source.indexOf('<script lang="ts">');
				const instanceEnd = source.indexOf('</script>', instanceStart);
				const ssrHook = `
	const __ssrOverride = (globalThis as any).__ssrSessionPageOverride;
	if (__ssrOverride) {
		if ('ready' in __ssrOverride) ready = __ssrOverride.ready;
		if ('user' in __ssrOverride) user = __ssrOverride.user;
		if ('kitchen' in __ssrOverride) kitchen = __ssrOverride.kitchen;
		if ('showStarter' in __ssrOverride) showStarter = __ssrOverride.showStarter;
		if ('sessionExpired' in __ssrOverride) sessionExpired = __ssrOverride.sessionExpired;
		if ('pendingSync' in __ssrOverride) pendingSync = __ssrOverride.pendingSync;
		if ('sendingSync' in __ssrOverride) sendingSync = __ssrOverride.sendingSync;
		if ('conflicts' in __ssrOverride) conflicts = __ssrOverride.conflicts;
		if ('online' in __ssrOverride) online = __ssrOverride.online;
		if ('page' in __ssrOverride) page = __ssrOverride.page;
		if ('modal' in __ssrOverride) modal = __ssrOverride.modal;
		if ('selected' in __ssrOverride) {
			const v = __ssrOverride.selected;
			if (v && !kitchen.recipes.some((r) => r.id === v.id)) {
				kitchen.recipes = [v, ...kitchen.recipes];
			}
			selectedId = v?.id ?? null;
		}
		if ('editingRecipe' in __ssrOverride) editingRecipe = __ssrOverride.editingRecipe;
		if ('butlerOpen' in __ssrOverride) butlerOpen = __ssrOverride.butlerOpen;
	}
`;
				source = source.slice(0, instanceEnd) + ssrHook + source.slice(instanceEnd);
			}
			const { js } = compile(source, { filename, generate: 'server' });
			return { format: 'module', shortCircuit: true, source: js.code };
		}
		return nextLoad(url, context);
	}
});

const backend = await import('../src/lib/server/db.ts');
const oauthStorage = await import('../src/lib/server/oauth-storage.ts');
const { AIRequestError, runAIRequest } = await import('../src/lib/server/ai.ts');
const hooksServer = await import('../src/hooks.server.ts');
const authRoute = await import('../src/routes/api/auth/+server.ts');
const stateRoute = await import('../src/routes/api/state/+server.ts');
const aiRoute = await import('../src/routes/api/ai/+server.ts');
const modelsRoute = await import('../src/routes/api/models/+server.ts');
const connectionsRoute = await import('../src/routes/api/connections/chatgpt/+server.ts');
const exportRoute = await import('../src/routes/api/export/+server.ts');
const voiceRoute = await import('../src/routes/api/voice/+server.ts');
const syncStatusPath: string = '../src/lib/components/SyncStatus.svelte';
const { default: SyncStatus } = await import(syncStatusPath);
const pageSsrPath: string = '../src/routes/+page.svelte';
const { default: PageSsr } = await import(pageSsrPath);

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
	flush: (fn?: () => void) => void;
	tick: () => Promise<void>;
	untrack: <T>(fn: () => T) => T;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

// Compile and run the real src/routes/+page.svelte client script rather than copying page logic.
const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectPageHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts"> in +page.svelte');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script> for instance script');
	const hook = `
	(globalThis as any).__onSessionPageInit?.({
		get user() { return user; },
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get showStarter() { return showStarter; },
		get sessionExpired() { return sessionExpired; },
		get householdLocked() { return householdLocked; },
		get pendingSync() { return pendingSync; },
		get syncReady() { return syncReady; },
		get syncErrors() { return syncErrors; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		get toastVersion() { return statusStore.state.version; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) {
			if (value && !kitchen.recipes.some((r) => r.id === value.id)) {
				kitchen.recipes = [value, ...kitchen.recipes];
			}
			selectedId = value?.id ?? null;
		},
		get editingRecipe() { return editingRecipe; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(value: boolean) { butlerOpen = value; },
		set pantryInput(value: string) { pantryInput = value; },
		set shoppingText(value: string) { shoppingText = value; },
		set pickerQuery(value: string) { pickerQuery = value; },
		set householdNameDraft(value: string) { householdNameDraft = value; },
		set authMode(value: 'login' | 'register') { authMode = value; },
		set name(value: string) { name = value; },
		set email(value: string) { email = value; },
		set password(value: string) { password = value; },
		set deletePassword(value: string) { deletePassword = value; },
		get profileName() { return profileName; },
		set profileName(value: string) { profileName = value; },
		get profileEmail() { return profileEmail; },
		set profileEmail(value: string) { profileEmail = value; },
		set profileCurrentPassword(value: string) { profileCurrentPassword = value; },
		get profileError() { return profileError; },
		set currentPassword(value: string) { currentPassword = value; },
		set newPassword(value: string) { newPassword = value; },
		set confirmNewPassword(value: string) { confirmNewPassword = value; },
		get passwordError() { return passwordError; },
		request,
		ai,
		loadModelCatalog,
		retrySync,
		refreshAuth,
		reconnectKitchen,
		revalidateKitchen,
		syncKitchenNow,
		saveHouseholdName,
		openSettings,
		authenticate,
		logout,
		deleteAccount,
		saveAccountProfile,
		submitPasswordChange,
		addIngredients,
		removePantryItem,
		freshKitchen,
		saveRecipe,
		openNewRecipe,
		openRecipeEditor,
		openDuplicateRecipe,
		shareRecipe,
		shareMealPlan,
		exportMealPlanCalendar,
		addPickerNote,
		openImport,
		openPantryPhotoScan,
		openButlerControl,
		planRecipe,
		addShoppingQuickItem,
		removeShoppingItem,
		exportKitchen,
		exportPendingChanges,
		exportList
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectPageHook(rawPageSource);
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

type SessionPageApi = {
	readonly user: User | null;
	kitchen: AppState;
	readonly showStarter: boolean;
	readonly sessionExpired: boolean;
	readonly householdLocked: boolean;
	readonly pendingSync: boolean;
	readonly syncReady: boolean;
	readonly syncErrors: string;
	readonly toast: string;
	readonly toastVersion: number;
	modal: string;
	selected: AppState['recipes'][number] | null;
	readonly editingRecipe: AppState['recipes'][number] | null;
	butlerOpen: boolean;
	pantryInput: string;
	shoppingText: string;
	pickerQuery: string;
	householdNameDraft: string;
	authMode: 'login' | 'register';
	name: string;
	email: string;
	password: string;
	deletePassword: string;
	profileName: string;
	profileEmail: string;
	profileCurrentPassword: string;
	readonly profileError: string;
	currentPassword: string;
	newPassword: string;
	confirmNewPassword: string;
	readonly passwordError: string;
	request: (url: string, body?: unknown, method?: string, signal?: AbortSignal) => Promise<any>;
	ai: (action: string, extra?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
	loadModelCatalog: (connectionsTask?: Promise<void>, force?: boolean) => Promise<void>;
	retrySync: (prefer?: 'local' | 'remote', expectedEtag?: string | null) => Promise<void>;
	refreshAuth: () => Promise<any>;
	reconnectKitchen: () => Promise<void>;
	revalidateKitchen: (options?: { force?: boolean }) => Promise<void>;
	syncKitchenNow: () => Promise<void>;
	saveHouseholdName: (event?: Event) => Promise<void>;
	openSettings: (focusModel?: boolean) => Promise<void>;
	authenticate: (event: SubmitEvent) => Promise<void>;
	logout: () => Promise<void>;
	deleteAccount: (event: SubmitEvent) => Promise<void>;
	saveAccountProfile: (event: SubmitEvent) => Promise<void>;
	submitPasswordChange: (event: SubmitEvent) => Promise<void>;
	addIngredients: () => void;
	removePantryItem: (id: string) => void;
	freshKitchen: () => void;
	saveRecipe: (id: string) => void;
	openNewRecipe: () => void;
	openRecipeEditor: (recipe: AppState['recipes'][number]) => void;
	openDuplicateRecipe: (recipe: AppState['recipes'][number]) => void;
	shareRecipe: (recipe: AppState['recipes'][number]) => Promise<void>;
	shareMealPlan: () => Promise<void>;
	exportMealPlanCalendar: () => void;
	addPickerNote: (event?: SubmitEvent) => Promise<void>;
	openImport: () => void;
	openPantryPhotoScan: () => void;
	openButlerControl: () => void;
	planRecipe: (recipe: AppState['recipes'][number]) => void;
	addShoppingQuickItem: () => void;
	removeShoppingItem: (id: string) => void;
	exportKitchen: () => Promise<void>;
	exportPendingChanges: () => Promise<void>;
	exportList: () => void;
};

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

function createStorage(initial: Iterable<[string, string]> = []) {
	const values = new Map<string, string>(initial);
	const base = {
		values,
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
		removeItem: (key: string) => {
			values.delete(key);
		},
		clear: () => {
			values.clear();
		}
	};
	return new Proxy(base, {
		get(target, prop, receiver) {
			if (prop in target) return Reflect.get(target, prop, receiver);
			if (typeof prop === 'string') return values.get(prop);
			return undefined;
		},
		ownKeys(target) {
			return [...Reflect.ownKeys(target), ...values.keys()];
		},
		getOwnPropertyDescriptor(target, prop) {
			if (typeof prop === 'string' && values.has(prop)) {
				return { enumerable: true, configurable: true, value: values.get(prop) };
			}
			return Reflect.getOwnPropertyDescriptor(target, prop);
		}
	});
}

function createServerClient() {
	let sessionToken: string | undefined;
	let clientIp = '127.0.0.1';
	let externalFetcher: typeof fetch = async (input) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (url === 'https://models.dev/api.json') {
			return Response.json({
				openai: {
					name: 'OpenAI',
					env: ['OPENAI_API_KEY'],
					models: {
						'gpt-4o-mini': {
							id: 'gpt-4o-mini',
							name: 'GPT-4o mini',
							attachment: true,
							tool_call: true
						}
					}
				}
			});
		}
		return Response.json({ localAvailable: false }, { status: 503 });
	};
	let customRouteInterceptor: ((url: URL, request: Request) => Response | null) | null = null;

	const cookies = {
		get: (name: string) => (name === 'flavorithm_session' ? sessionToken : undefined),
		set: (name: string, value: string) => {
			if (name === 'flavorithm_session') sessionToken = value;
		},
		delete: (name: string) => {
			if (name === 'flavorithm_session') sessionToken = undefined;
		}
	};

	async function dispatch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
		const rawUrl =
			typeof input === 'string'
				? new URL(input, 'https://flavorithm.example')
				: input instanceof URL
					? input
					: new URL(input.url);
		const headers = new Headers(input instanceof Request ? input.headers : undefined);
		if (init?.headers) {
			for (const [k, v] of new Headers(init.headers)) headers.set(k, v);
		}
		const method = (
			init?.method || (input instanceof Request ? input.method : 'GET')
		).toUpperCase();
		if (method !== 'GET' && method !== 'HEAD' && !headers.has('origin')) {
			headers.set('origin', 'https://flavorithm.example');
		}
		const request = new Request(rawUrl.href, {
			method,
			headers,
			body: init?.body ?? null,
			signal: init?.signal
		});

		if (customRouteInterceptor) {
			const intercepted = customRouteInterceptor(rawUrl, request);
			if (intercepted) return intercepted;
		}

		const event: any = {
			url: rawUrl,
			request,
			cookies,
			locals: {},
			fetch: externalFetcher,
			getClientAddress: () => clientIp
		};

		return hooksServer.handle({
			event,
			resolve: async (resolvedEvent: any) => {
				const path = resolvedEvent.url.pathname;
				if (path === '/api/auth') {
					return method === 'POST' ? authRoute.POST(resolvedEvent) : authRoute.GET(resolvedEvent);
				}
				if (path === '/api/state') {
					return method === 'PUT' ? stateRoute.PUT(resolvedEvent) : stateRoute.GET(resolvedEvent);
				}
				if (path === '/api/ai' && method === 'POST') {
					return aiRoute.POST(resolvedEvent);
				}
				if (path === '/api/models' && method === 'GET') {
					return modelsRoute.GET(resolvedEvent);
				}
				if (path === '/api/connections/chatgpt') {
					return method === 'POST'
						? connectionsRoute.POST(resolvedEvent)
						: connectionsRoute.GET(resolvedEvent);
				}
				if (path === '/api/voice' && method === 'GET') {
					return voiceRoute.GET(resolvedEvent);
				}
				if (path === '/api/export' && method === 'GET') {
					return exportRoute.GET(resolvedEvent);
				}
				return Response.json({ error: `Unhandled route ${method} ${path}` }, { status: 404 });
			}
		});
	}

	return {
		setIp(ip: string) {
			clientIp = ip;
		},
		setExternalFetcher(fetcher: typeof fetch) {
			externalFetcher = fetcher;
		},
		setInterceptor(interceptor: ((url: URL, request: Request) => Response | null) | null) {
			customRouteInterceptor = interceptor;
		},
		getSessionToken() {
			return sessionToken;
		},
		setSessionToken(token: string | undefined) {
			sessionToken = token;
		},
		expireSession() {
			if (sessionToken) backend.deleteSession(sessionToken);
		},
		dispatch,
		async postAuth(body: Record<string, unknown>, ip = '127.0.0.1') {
			const previousIp = clientIp;
			clientIp = ip;
			try {
				const response = await dispatch('/api/auth', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body)
				});
				return { status: response.status, data: await response.json() };
			} finally {
				clientIp = previousIp;
			}
		},
		async getState() {
			const response = await dispatch('/api/state');
			return {
				status: response.status,
				etag: response.headers.get('etag') || '',
				data: await response.json()
			};
		}
	};
}

async function settleAsyncWork() {
	for (let i = 0; i < 6; i += 1) {
		svelteClient.flush();
		await new Promise((resolve) => setImmediate(resolve));
	}
	svelteClient.flush();
}

function createPageInstance(
	server: ReturnType<typeof createServerClient>,
	storage = createStorage(),
	initialOnline = true
) {
	const mountCallbacks: Array<() => void> = [];
	let onlineFlag = initialOnline;
	let autoSyncCount = 0;
	let nextTimerId = 1;
	const activeTimers = new Set<number>();
	const activeAutoSyncTimers = new Set<number>();
	const autoSyncCallbacks = new Map<number, () => void>();
	const downloads: Array<{ filename: string; content: string; type: string }> = [];
	const blobUrls = new Map<string, { content: string; type: string }>();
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
	const customUrl = Object.assign(
		function URLProxy(input: string | URL, base?: string | URL) {
			return new URL(input, base);
		},
		{
			createObjectURL: (blob: unknown) => {
				const token = `blob:test-${blobUrls.size + 1}`;
				const recorded = blob as RecordedBlob;
				blobUrls.set(token, {
					content: typeof recorded?.textContent === 'string' ? recorded.textContent : '',
					type: typeof recorded?.type === 'string' ? recorded.type : ''
				});
				return token;
			},
			revokeObjectURL: () => {}
		}
	);
	let api!: SessionPageApi;
	const instanceStatusStore = statusMod.createStatusStore();

	const modMap: Record<string, unknown> = {
		...createPageModulePreset(),
		svelte: {
			...svelte,
			onMount: (fn: () => void) => {
				mountCallbacks.push(fn);
			},
			tick: svelteClient.tick,
			untrack: svelteClient.untrack
		},
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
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
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/identity-headers.ts': identityHeadersMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/status.ts': {
			...statusMod,
			statusStore: instanceStatusStore,
			setStatusDomEnv: instanceStatusStore.setDomEnv,
			announce: instanceStatusStore.announce,
			announceDeferred: instanceStatusStore.announceDeferred,
			setStatusOwner: instanceStatusStore.setOwner,
			notifyStatus: instanceStatusStore.notify,
			dismissToast: instanceStatusStore.dismissToast,
			runToastUndo: instanceStatusStore.runToastUndo,
			isFocusInToast: instanceStatusStore.isFocusInToast,
			rememberToastReturnFocus: instanceStatusStore.rememberToastReturnFocus,
			handleToastWindowFocusIn: instanceStatusStore.handleWindowFocusIn,
			trackToastClearance: instanceStatusStore.trackToastClearance,
			setToastHovered: instanceStatusStore.setToastHovered,
			setToastFocused: instanceStatusStore.setToastFocused,
			resetStatus: instanceStatusStore.reset
		},
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/DialogCloseButton.svelte': { default: noopComponent },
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
	};

	const documentDataset: Record<string, string> = {};
	const documentDarkClasses = new Set<string>();
	const exports: { default?: any } = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected +page.svelte dependency ${id}`);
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
		RangeError,
		TypeError,
		DOMException,
		Blob: RecordedBlob,
		CSS: { escape: (value: string) => value },
		Promise,
		URL: customUrl,
		URLSearchParams,
		Headers,
		Response,
		Request,
		AbortController,
		AbortSignal,
		structuredClone,
		encodeURIComponent,
		decodeURIComponent,
		crypto,
		console,
		queueMicrotask,
		setTimeout: (fn: () => void, ms?: number) => {
			const id = nextTimerId++;
			activeTimers.add(id);
			if (ms === syncMod.DEFAULT_SYNC_COALESCE_MS) {
				autoSyncCount += 1;
				activeAutoSyncTimers.add(id);
				autoSyncCallbacks.set(id, fn);
			}
			return id;
		},
		clearTimeout: (id: number) => {
			activeTimers.delete(id);
			activeAutoSyncTimers.delete(id);
			autoSyncCallbacks.delete(id);
		},
		setInterval: () => nextTimerId++,
		clearInterval: () => {},
		localStorage: storage,
		sessionStorage: createStorage(),
		document: {
			visibilityState: 'visible',
			activeElement: null,
			body: {},
			addEventListener: () => {},
			removeEventListener: () => {},
			documentElement: {
				dataset: documentDataset,
				style: { setProperty: () => {}, removeProperty: () => {} },
				classList: {
					toggle: (cls: string, force?: boolean) => {
						if (force === undefined) {
							if (documentDarkClasses.has(cls)) documentDarkClasses.delete(cls);
							else documentDarkClasses.add(cls);
						} else if (force) {
							documentDarkClasses.add(cls);
						} else {
							documentDarkClasses.delete(cls);
						}
					}
				}
			},
			createElement: (tag: string) => ({
				tag,
				href: '',
				download: '',
				click() {
					const payload = blobUrls.get(this.href);
					downloads.push({
						filename: this.download,
						content: payload?.content ?? '',
						type: payload?.type ?? ''
					});
				}
			})
		},
		navigator: {
			get onLine() {
				return onlineFlag;
			}
		},
		window: {
			location: {
				href: 'https://flavorithm.example/',
				assign: () => {},
				reload: () => {}
			},
			history: {
				replaceState: () => {}
			},
			setInterval: () => nextTimerId++,
			clearInterval: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			scrollTo: () => {}
		},
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			if (!onlineFlag) throw new TypeError('Failed to fetch');
			return server.dispatch(input, init);
		}
	};
	sandbox.globalThis = sandbox;
	sandbox.__onSessionPageInit = (instance: SessionPageApi) => {
		api = instance;
	};

	runInNewContext(clientScriptJs, sandbox);
	const disposeEffectRoot = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	const dispose = () => {
		instanceStatusStore.reset();
		disposeEffectRoot();
	};
	svelteClient.flush();

	return {
		storage,
		dispose,
		get user() {
			return api.user;
		},
		get kitchen() {
			return api.kitchen;
		},
		get showStarter() {
			return api.showStarter;
		},
		get sessionExpired() {
			return api.sessionExpired;
		},
		get householdLocked() {
			return api.householdLocked;
		},
		get pendingSync() {
			return api.pendingSync;
		},
		get syncErrors() {
			return api.syncErrors;
		},
		get toast() {
			return api.toast;
		},
		get toastVersion() {
			return api.toastVersion;
		},
		get modal() {
			return api.modal;
		},
		set modal(value: string) {
			api.modal = value;
			svelteClient.flush();
		},
		get selected() {
			return api.selected;
		},
		set selected(value: AppState['recipes'][number] | null) {
			api.selected = value;
			svelteClient.flush();
		},
		get editingRecipe() {
			return api.editingRecipe;
		},
		get butlerOpen() {
			return api.butlerOpen;
		},
		set butlerOpen(value: boolean) {
			api.butlerOpen = value;
			svelteClient.flush();
		},
		get documentTheme() {
			return documentDataset.theme;
		},
		get documentDark() {
			return documentDarkClasses.has('dark');
		},
		get profileName() {
			return api.profileName;
		},
		get profileEmail() {
			return api.profileEmail;
		},
		get profileError() {
			return api.profileError;
		},
		get passwordError() {
			return api.passwordError;
		},
		get autoSyncCount() {
			return autoSyncCount;
		},
		get activeAutoSyncTimers() {
			return activeAutoSyncTimers.size;
		},
		set online(value: boolean) {
			onlineFlag = value;
		},
		async mount() {
			for (const fn of mountCallbacks) fn();
			await settleAsyncWork();
		},
		mutateKitchen(mutator: (draft: AppState) => void) {
			const next = structuredClone(JSON.parse(JSON.stringify(api.kitchen)) as AppState);
			mutator(next);
			api.kitchen = next;
			svelteClient.flush();
		},
		async flushKitchen() {
			for (let iteration = 0; iteration < 5 && autoSyncCallbacks.size; iteration += 1) {
				const callbacks = [...autoSyncCallbacks.entries()];
				for (const [id, callback] of callbacks) {
					autoSyncCallbacks.delete(id);
					activeTimers.delete(id);
					activeAutoSyncTimers.delete(id);
					callback();
				}
				await settleAsyncWork();
			}
		},
		async authenticate(args: {
			action: 'login' | 'register';
			name?: string;
			email: string;
			password: string;
			ip?: string;
		}) {
			if (args.ip) server.setIp(args.ip);
			api.authMode = args.action;
			if (args.name !== undefined) api.name = args.name;
			api.email = args.email;
			api.password = args.password;
			await api.authenticate({ preventDefault: () => {} } as SubmitEvent);
			await settleAsyncWork();
		},
		async logout() {
			await api.logout();
			await settleAsyncWork();
		},
		async deleteAccount(password: string) {
			api.deletePassword = password;
			await api.deleteAccount({ preventDefault: () => {} } as SubmitEvent);
			await settleAsyncWork();
		},
		async refreshAuth() {
			const result = await api.refreshAuth();
			await settleAsyncWork();
			return result;
		},
		async reconnectKitchen() {
			await api.reconnectKitchen();
			await settleAsyncWork();
		},
		async openSettings() {
			await api.openSettings();
			await settleAsyncWork();
		},
		async retrySync() {
			await api.retrySync();
			await settleAsyncWork();
		},
		async callAI(body: Record<string, unknown>, fetcher?: typeof fetch) {
			if (fetcher) server.setExternalFetcher(fetcher);
			try {
				return await api.request('/api/ai', body, 'POST');
			} finally {
				await settleAsyncWork();
			}
		},
		async callModels(search = '', fetcher?: typeof fetch) {
			if (fetcher) server.setExternalFetcher(fetcher);
			try {
				return await api.request(`/api/models${search}`);
			} finally {
				await settleAsyncWork();
			}
		},
		get downloads() {
			return downloads;
		},
		addIngredients(input: string) {
			api.pantryInput = input;
			api.addIngredients();
			svelteClient.flush();
		},
		removePantryItem(id: string) {
			api.removePantryItem(id);
			svelteClient.flush();
		},
		freshKitchen() {
			api.freshKitchen();
			svelteClient.flush();
		},
		saveRecipe(id: string) {
			api.saveRecipe(id);
			svelteClient.flush();
		},
		openNewRecipe() {
			api.openNewRecipe();
			svelteClient.flush();
		},
		openRecipeEditor(recipe: AppState['recipes'][number]) {
			api.openRecipeEditor(recipe);
			svelteClient.flush();
		},
		openDuplicateRecipe(recipe: AppState['recipes'][number]) {
			api.openDuplicateRecipe(recipe);
			svelteClient.flush();
		},
		async shareRecipe(recipe: AppState['recipes'][number]) {
			await api.shareRecipe(recipe);
			await settleAsyncWork();
		},
		openImport() {
			api.openImport();
			svelteClient.flush();
		},
		openPantryPhotoScan() {
			api.openPantryPhotoScan();
			svelteClient.flush();
		},
		openButlerControl() {
			api.openButlerControl();
			svelteClient.flush();
		},
		planRecipe(recipe: AppState['recipes'][number]) {
			api.planRecipe(recipe);
			svelteClient.flush();
		},
		async addPickerNote(note: string) {
			api.pickerQuery = note;
			await api.addPickerNote();
			await settleAsyncWork();
		},
		async revalidateKitchen(options?: { force?: boolean }) {
			await api.revalidateKitchen(options);
			await settleAsyncWork();
		},
		async syncKitchenNow() {
			await api.syncKitchenNow();
			await settleAsyncWork();
		},
		async saveHouseholdName(name: string) {
			api.householdNameDraft = name;
			await api.saveHouseholdName({ preventDefault: () => {} } as unknown as Event);
			await settleAsyncWork();
		},
		async shareMealPlan() {
			await api.shareMealPlan();
			await settleAsyncWork();
		},
		exportMealPlanCalendar() {
			api.exportMealPlanCalendar();
			svelteClient.flush();
		},
		addShoppingQuickItem(input: string) {
			api.shoppingText = input;
			api.addShoppingQuickItem();
			svelteClient.flush();
		},
		removeShoppingItem(id: string) {
			api.removeShoppingItem(id);
			svelteClient.flush();
		},
		exportList() {
			api.exportList();
			svelteClient.flush();
		},
		async exportKitchen() {
			await api.exportKitchen();
			await settleAsyncWork();
		},
		async exportPendingChanges() {
			await api.exportPendingChanges();
			await settleAsyncWork();
		},
		renderHtml(
			overrides: {
				page?: 'discover' | 'saved' | 'pantry' | 'planner' | 'shopping';
				modal?: string;
				online?: boolean;
				conflicts?: Array<Record<string, unknown>>;
				selected?: AppState['recipes'][number] | null;
				editingRecipe?: AppState['recipes'][number] | null;
				butlerOpen?: boolean;
			} = {}
		) {
			(globalThis as any).__ssrSessionPageOverride = {
				ready: true,
				user: api.user,
				kitchen: api.kitchen,
				showStarter: api.showStarter,
				sessionExpired: api.sessionExpired,
				pendingSync: api.pendingSync,
				sendingSync: false,
				conflicts: [],
				online: onlineFlag,
				page: 'pantry',
				modal: api.modal,
				selected: api.selected,
				editingRecipe: api.editingRecipe,
				butlerOpen: api.butlerOpen,
				...overrides
			};
			try {
				return render(PageSsr, {
					props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
				}).body;
			} finally {
				delete (globalThis as any).__ssrSessionPageOverride;
				statusMod.resetStatus();
			}
		},
		async saveAccountProfile(args: { name: string; email: string; currentPassword?: string }) {
			api.profileName = args.name;
			api.profileEmail = args.email;
			api.profileCurrentPassword = args.currentPassword ?? '';
			await api.saveAccountProfile({ preventDefault: () => {} } as SubmitEvent);
			await settleAsyncWork();
		},
		async submitPasswordChange(args: {
			currentPassword: string;
			newPassword: string;
			confirmNewPassword?: string;
		}) {
			api.currentPassword = args.currentPassword;
			api.newPassword = args.newPassword;
			api.confirmNewPassword = args.confirmNewPassword ?? args.newPassword;
			await api.submitPasswordChange({ preventDefault: () => {} } as SubmitEvent);
			await settleAsyncWork();
		}
	};
}

test('real +page.svelte logout and deleteAccount preserve custom flavorithm-guest-kitchen entries and match showStarter', async () => {
	const customGuest = createInitialState();
	customGuest.pantry = [
		{ id: 'guest-pantry-1', name: 'tahini', quantity: 1, unit: 'jar', category: 'Condiments' }
	];
	customGuest.meals = [
		{
			id: 'guest-meal-1',
			date: '2026-11-24',
			slot: 'Lunch',
			recipeId: 'lemon-chickpea-orzo',
			servings: 3
		}
	];
	customGuest.shopping = [
		{ id: 'guest-shop-1', name: 'pita bread', quantity: 6, unit: 'pieces', checked: false }
	];
	const server = createServerClient();
	const storage = createStorage([
		['flavorithm-guest-kitchen', JSON.stringify(customGuest)],
		['flavorithm-started', 'yes']
	]);
	const app = createPageInstance(server, storage);
	try {
		await app.mount();
		assert.equal(app.showStarter, false);
		assert.equal(app.kitchen.pantry[0].name, 'tahini');

		const password = 'A very strong test password 123!';
		await server.postAuth(
			{ action: 'register', name: 'Household Chef', email: 'chef1@example.test', password },
			'10.0.0.1'
		);
		await server.postAuth({ action: 'logout' }, '10.0.0.1');

		await app.authenticate({
			action: 'login',
			email: 'chef1@example.test',
			password,
			ip: '10.0.0.1'
		});
		app.mutateKitchen((draft) => {
			draft.pantry = [
				{ id: 'home-saffron', name: 'saffron', quantity: 2, unit: 'grams', category: 'Spices' }
			];
		});
		await app.retrySync();
		assert.equal(JSON.parse(storage.getItem('flavorithm-guest-kitchen')!).pantry[0].name, 'tahini');

		await app.logout();
		assert.equal(app.user, null);
		assert.equal(app.showStarter, false);
		assert.equal(storage.values.has('flavorithm-last-account'), false);
		assert.equal(app.kitchen.pantry[0].id, 'guest-pantry-1');
		assert.equal(app.kitchen.meals[0].id, 'guest-meal-1');
		assert.equal(app.kitchen.shopping[0].id, 'guest-shop-1');

		await app.authenticate({
			action: 'login',
			email: 'chef1@example.test',
			password,
			ip: '10.0.0.1'
		});
		await app.deleteAccount(password);
		assert.equal(app.user, null);
		assert.equal(app.showStarter, false);
		assert.equal(app.kitchen.pantry[0].id, 'guest-pantry-1');
		assert.equal(app.kitchen.meals[0].id, 'guest-meal-1');
		assert.equal(app.kitchen.shopping[0].id, 'guest-shop-1');
		assert.equal(
			JSON.parse(storage.getItem('flavorithm-guest-kitchen')!).pantry[0].id,
			'guest-pantry-1'
		);

		// Registering a new account from that saved guest kitchen moves the data into the account
		// and clears guest storage so logging out does not resurrect a stale copy.
		await app.authenticate({
			action: 'register',
			name: 'Registered Guest',
			email: 'registered-guest@example.test',
			password,
			ip: '10.0.0.1'
		});
		assert.equal(app.kitchen.pantry[0].id, 'guest-pantry-1');
		assert.equal(storage.values.has('flavorithm-guest-kitchen'), false);
		assert.equal(storage.values.has('flavorithm-started'), false);

		await app.logout();
		assert.equal(app.user, null);
		assert.equal(app.showStarter, true);
		assert.equal(app.kitchen.pantry.length, createInitialState().pantry.length);
		assert.equal(
			app.kitchen.pantry.some((item) => item.id === 'guest-pantry-1'),
			false
		);
	} finally {
		app.dispose();
	}
});

test('real +page.svelte tearing down without a valid guest snapshot restores createInitialState with showStarter = true', async () => {
	const server = createServerClient();
	const storage = createStorage([['flavorithm-started', 'yes']]);
	const app = createPageInstance(server, storage);
	try {
		await app.mount();
		const password = 'A very strong test password 123!';
		await server.postAuth(
			{ action: 'register', name: 'No Guest User', email: 'noguest@example.test', password },
			'10.0.0.2'
		);
		await app.authenticate({
			action: 'login',
			email: 'noguest@example.test',
			password,
			ip: '10.0.0.2'
		});
		assert.equal(app.showStarter, false);

		storage.removeItem('flavorithm-guest-kitchen');
		storage.setItem('flavorithm-started', 'yes');
		await app.logout();
		assert.equal(app.showStarter, true);
		assert.equal(storage.values.has('flavorithm-started'), false);
		assert.equal(app.kitchen.pantry.length, createInitialState().pantry.length);
	} finally {
		app.dispose();
	}
});

test('real +page.svelte local session expiry locks household view, pauses auto-sync, restores offline/online in locked state without guest replacement, and unlocks + merges pending edits on same-account recovery', async () => {
	const customGuest = createInitialState();
	customGuest.pantry = [
		{ id: 'guest-only', name: 'maple syrup', quantity: 1, unit: 'bottle', category: 'Pantry' }
	];
	const server = createServerClient();
	const storage = createStorage([
		['flavorithm-guest-kitchen', JSON.stringify(customGuest)],
		['flavorithm-started', 'yes']
	]);
	const app = createPageInstance(server, storage);
	let offlineReload: ReturnType<typeof createPageInstance> | undefined;
	let offlineNoBaselineReload: ReturnType<typeof createPageInstance> | undefined;
	let onlineExpiredReload: ReturnType<typeof createPageInstance> | undefined;
	let onlineNoPendingReload: ReturnType<typeof createPageInstance> | undefined;
	try {
		await app.mount();

		const password = 'A very strong test password 123!';
		await server.postAuth(
			{ action: 'register', name: 'Ada Lovelace', email: 'ada@example.test', password },
			'10.0.0.3'
		);
		await app.authenticate({
			action: 'login',
			email: 'ada@example.test',
			password,
			ip: '10.0.0.3'
		});
		app.mutateKitchen((draft) => {
			draft.pantry = [
				{ id: 'p-flour', name: 'bread flour', quantity: 4, unit: 'cups', category: 'Baking' }
			];
			draft.preferences.theme = 'terracotta';
			draft.preferences.dark = true;
			draft.preferences.allergies = 'Secret cashew allergy';
		});
		await app.retrySync();
		assert.equal(app.householdLocked, false);
		assert.equal(app.documentTheme, 'terracotta');
		assert.equal(app.documentDark, true);
		const accountUser = structuredClone(JSON.parse(JSON.stringify(app.user)) as User);
		accountUser.householdName = 'Ada Lovelace’s household';

		// Stage offline household edits BEFORE session expiry so pending edits exist under accountUser.
		app.online = false;
		app.mutateKitchen((draft) => {
			draft.pantry[0].quantity = 9;
			draft.meals.push({
				id: 'expired-meal-1',
				date: '2026-11-25',
				slot: 'Dinner',
				recipeId: 'lemon-herb-chicken',
				servings: 2
			});
			draft.shopping.push({
				id: 'expired-shop-1',
				name: 'meyer lemons',
				quantity: 4,
				unit: 'whole',
				checked: false
			});
		});
		await app.flushKitchen();
		assert.equal(app.pendingSync, true);
		const journalRecordsBeforeExpiry = readPendingJournal(storage, accountUser).records;
		assert.equal(journalRecordsBeforeExpiry.length, 1);

		// Open household UI surfaces before expiry to verify markSessionExpired closes them.
		app.selected = app.kitchen.recipes[0];
		app.butlerOpen = true;
		app.openNewRecipe();
		assert.ok(app.editingRecipe);

		// Reconnect with an expired server session: household view locks, open household panels close, and theme resets.
		app.online = true;
		const toastVersionBeforeExpiry = app.toastVersion;
		server.expireSession();
		await app.openSettings();
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);
		assert.equal(app.selected, null);
		assert.equal(app.editingRecipe, null);
		assert.equal(app.butlerOpen, false);
		assert.equal(app.documentTheme, 'nosh');
		assert.equal(app.documentDark, false);
		assert.deepEqual(JSON.parse(JSON.stringify(app.user)), accountUser);
		assert.ok(storage.getItem('flavorithm-last-account'));
		assert.equal(app.toastVersion, toastVersionBeforeExpiry + 1);
		assert.equal(app.toast, guestMod.SESSION_EXPIRED_MESSAGE);

		await app.reconnectKitchen();
		assert.equal(app.toastVersion, toastVersionBeforeExpiry + 1);
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);

		// Verify rendered HTML hides household contents across every tab and Settings while showing the locked household recovery card.
		for (const page of ['discover', 'saved', 'pantry', 'planner', 'shopping'] as const) {
			const html = app.renderHtml({
				page,
				modal: 'settings',
				selected: app.kitchen.recipes[0],
				editingRecipe: app.kitchen.recipes[0],
				butlerOpen: true,
				conflicts: [
					{
						id: 'c-1',
						kind: 'pantry',
						label: 'bread flour',
						localSummary: '9 cups',
						remoteSummary: '4 cups'
					}
				]
			});
			assert.match(html, /Household kitchen locked/);
			assert.match(html, /Sign in to unlock/);
			assert.match(html, /Sign out to guest kitchen/);
			assert.match(html, /Session expired · Sign in/);
			assert.doesNotMatch(html, /bread flour/i);
			assert.doesNotMatch(html, /meyer lemons/i);
			assert.doesNotMatch(html, /Secret cashew allergy/);
			assert.doesNotMatch(html, /Back up my changes/);
			assert.doesNotMatch(html, /Review conflict/);
			assert.doesNotMatch(html, /aria-label="Cooking assistant"/);
			assert.doesNotMatch(html, /Basil kitchen chat/);
		}

		// SyncStatus hides export backup and conflict review when sessionExpired is true.
		const renderedSyncStatus = render(SyncStatus, {
			props: {
				kitchen: app.kitchen,
				online: true,
				pending: app.pendingSync,
				syncing: false,
				conflicts: [
					{
						id: 'c-1',
						kind: 'pantry',
						label: 'bread flour',
						localSummary: '9 cups',
						remoteSummary: '4 cups'
					}
				],
				sessionExpired: app.sessionExpired,
				signIn: () => {},
				retry: () => {},
				resolve: () => {},
				exportPending: () => {}
			}
		});
		assert.match(renderedSyncStatus.body, /Session expired/);
		assert.match(
			renderedSyncStatus.body,
			/<button class="primary" type="button">Sign in to unlock<\/button>/
		);
		assert.doesNotMatch(renderedSyncStatus.body, /Back up my changes/);
		assert.doesNotMatch(renderedSyncStatus.body, /Sync now/);
		assert.doesNotMatch(renderedSyncStatus.body, /bread flour/);

		// Household editing and export entrypoints are gated while locked and never stage post-expiry edits or download household data.
		const syncCountBefore = app.autoSyncCount;
		app.modal = '';
		app.addIngredients('2 bottles truffle oil');
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EDIT_MESSAGE);
		assert.equal(
			app.kitchen.pantry.some((item) => /truffle/i.test(item.name)),
			false
		);

		app.modal = '';
		app.addShoppingQuickItem('champagne');
		assert.equal(app.modal, 'auth');
		assert.equal(
			app.kitchen.shopping.some((item) => /champagne/i.test(item.name)),
			false
		);

		app.modal = '';
		app.openNewRecipe();
		assert.equal(app.editingRecipe, null);
		assert.equal(app.modal, 'auth');

		app.modal = '';
		app.openDuplicateRecipe(app.kitchen.recipes[0]);
		assert.equal(app.editingRecipe, null);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EDIT_MESSAGE);

		app.modal = '';
		await app.shareRecipe(app.kitchen.recipes[0]);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, 'Sign in again to export your kitchen.');

		app.modal = '';
		await app.shareMealPlan();
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);

		app.modal = '';
		app.exportMealPlanCalendar();
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);

		app.modal = '';
		const mealsBeforePickerNote = app.kitchen.meals.length;
		await app.addPickerNote('Thai takeout');
		assert.equal(app.kitchen.meals.length, mealsBeforePickerNote);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EDIT_MESSAGE);

		await app.revalidateKitchen();
		await app.revalidateKitchen({ force: true });
		assert.equal(app.autoSyncCount, syncCountBefore);

		app.modal = '';
		await app.syncKitchenNow();
		assert.equal(app.autoSyncCount, syncCountBefore);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EDIT_MESSAGE);

		app.modal = '';
		await app.saveHouseholdName('Renamed While Locked');
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EDIT_MESSAGE);

		app.modal = '';
		app.openImport();
		assert.equal(app.modal, 'auth');

		app.modal = '';
		app.freshKitchen();
		assert.equal(app.kitchen.pantry[0].quantity, 9);
		assert.equal(app.modal, 'auth');

		app.modal = '';
		app.exportList();
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, 'Sign in again to share your shopping list.');

		app.modal = '';
		await app.exportKitchen();
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);

		app.modal = '';
		await app.exportPendingChanges();
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);

		assert.equal(app.autoSyncCount, syncCountBefore);
		const journalRecordsAfterGatedAttempts = readPendingJournal(storage, accountUser).records;
		assert.equal(journalRecordsAfterGatedAttempts.length, 1);
		assert.equal(journalRecordsAfterGatedAttempts[0].pending.local.pantry.length, 1);
		assert.equal(journalRecordsAfterGatedAttempts[0].pending.local.pantry[0].quantity, 9);
		assert.equal(
			JSON.parse(storage.getItem('flavorithm-guest-kitchen')!).pantry[0].id,
			'guest-only'
		);

		// Offline reload restores journal even when confirmed baseline key is evicted.
		const journalOnlyStorage = createStorage(
			[...storage.values.entries()].filter(([key]) => !key.startsWith('flavorithm-confirmed:v1:'))
		);
		offlineReload = createPageInstance(server, journalOnlyStorage, false);
		await offlineReload.mount();
		assert.deepEqual(JSON.parse(JSON.stringify(offlineReload.user)), accountUser);
		assert.equal(offlineReload.kitchen.pantry[0].quantity, 9);
		assert.equal(offlineReload.kitchen.meals.length, 1);
		assert.equal(offlineReload.kitchen.shopping.length, 1);

		// Even when restore() returns false (cached account with no baseline and no journal), offline +page.svelte keeps cached user and never loads guest snapshot.
		const noBaselineNoJournalStorage = createStorage([
			['flavorithm-guest-kitchen', JSON.stringify(customGuest)],
			['flavorithm-started', 'yes'],
			['flavorithm-last-account', JSON.stringify(accountUser)]
		]);
		offlineNoBaselineReload = createPageInstance(server, noBaselineNoJournalStorage, false);
		await offlineNoBaselineReload.mount();
		assert.deepEqual(JSON.parse(JSON.stringify(offlineNoBaselineReload.user)), accountUser);
		assert.equal(
			offlineNoBaselineReload.kitchen.pantry.some((item) => item.id === 'guest-only'),
			false
		);
		assert.deepEqual(offlineNoBaselineReload.kitchen.pantry, createNewUserState().pantry);

		// Online reload without pending journal edits restores the saved guest kitchen unlocked.
		onlineNoPendingReload = createPageInstance(
			server,
			createStorage(noBaselineNoJournalStorage.values)
		);
		await onlineNoPendingReload.mount();
		assert.equal(onlineNoPendingReload.user, null);
		assert.equal(onlineNoPendingReload.sessionExpired, false);
		assert.equal(onlineNoPendingReload.householdLocked, false);
		assert.equal(onlineNoPendingReload.kitchen.pantry[0].id, 'guest-only');
		assert.equal(onlineNoPendingReload.showStarter, false);

		// Online reload while still expired WITH pending edits restores flavorithm-last-account in locked sessionExpired mode.
		onlineExpiredReload = createPageInstance(server, storage);
		await onlineExpiredReload.mount();
		assert.equal(onlineExpiredReload.sessionExpired, true);
		assert.equal(onlineExpiredReload.householdLocked, true);
		assert.deepEqual(JSON.parse(JSON.stringify(onlineExpiredReload.user)), accountUser);
		const reloadedLockedHtml = onlineExpiredReload.renderHtml({ page: 'pantry' });
		assert.match(reloadedLockedHtml, /Household kitchen locked/);
		assert.doesNotMatch(reloadedLockedHtml, /bread flour/i);
		onlineExpiredReload.addIngredients('1 cup polenta');
		assert.equal(onlineExpiredReload.modal, 'auth');
		await onlineExpiredReload.exportKitchen();
		assert.equal(onlineExpiredReload.downloads.length, 0);
		assert.equal(
			JSON.parse(storage.getItem('flavorithm-guest-kitchen')!).pantry[0].id,
			'guest-only'
		);

		// Same-account recovery unlocks household view, merges pending edits, syncs them to /api/state, and re-enables editing + export.
		await onlineExpiredReload.authenticate({
			action: 'login',
			email: 'ada@example.test',
			password,
			ip: '10.0.0.3'
		});
		assert.equal(onlineExpiredReload.sessionExpired, false);
		assert.equal(onlineExpiredReload.householdLocked, false);
		assert.equal(onlineExpiredReload.pendingSync, false);
		assert.equal(readPendingJournal(storage, accountUser).records.length, 0);
		const unlockedHtml = onlineExpiredReload.renderHtml({ page: 'pantry' });
		assert.doesNotMatch(unlockedHtml, /Household kitchen locked/);
		assert.match(unlockedHtml, /bread flour/i);

		const serverState = await server.getState();
		assert.equal(serverState.status, 200);
		assert.equal(serverState.data.state.pantry[0].quantity, 9);
		assert.equal(serverState.data.state.meals[0].id, 'expired-meal-1');
		assert.equal(serverState.data.state.shopping[0].id, 'expired-shop-1');

		onlineExpiredReload.addIngredients('2 cups arborio rice');
		await onlineExpiredReload.retrySync();
		assert.equal(
			onlineExpiredReload.kitchen.pantry.some((item) => /arborio rice/i.test(item.name)),
			true
		);
		await onlineExpiredReload.exportKitchen();
		assert.equal(onlineExpiredReload.downloads.length, 1);
		assert.equal(JSON.parse(onlineExpiredReload.downloads[0].content).source, 'account');

		// Cross-tab same-account re-authentication via refreshAuth also unlocks household view and syncs pending edits.
		onlineExpiredReload.online = false;
		onlineExpiredReload.mutateKitchen((draft) => {
			draft.pantry[0].quantity = 14;
		});
		onlineExpiredReload.online = true;
		server.expireSession();
		await onlineExpiredReload.refreshAuth();
		assert.equal(onlineExpiredReload.sessionExpired, true);
		assert.equal(onlineExpiredReload.householdLocked, true);

		// Simulate signing back in from another browser tab (setting a fresh valid session cookie) and focusing this tab.
		await server.postAuth({ action: 'login', email: 'ada@example.test', password }, '10.0.0.3');
		await onlineExpiredReload.refreshAuth();
		assert.equal(onlineExpiredReload.sessionExpired, false);
		assert.equal(onlineExpiredReload.householdLocked, false);
		assert.equal(onlineExpiredReload.pendingSync, false);
		assert.equal((await server.getState()).data.state.pantry[0].quantity, 14);
	} finally {
		offlineReload?.dispose();
		offlineNoBaselineReload?.dispose();
		onlineNoPendingReload?.dispose();
		onlineExpiredReload?.dispose();
		app.dispose();
	}
});

test('real +page.svelte switching accounts, household reassignment, registering, and explicit sign-out during sessionExpired isolate identity-scoped journals and restore saved guest kitchen', async () => {
	const customGuest = createInitialState();
	customGuest.pantry = [
		{ id: 'guest-tea', name: 'earl grey tea', quantity: 1, unit: 'tin', category: 'Beverages' }
	];
	const server = createServerClient();
	const storage = createStorage([
		['flavorithm-guest-kitchen', JSON.stringify(customGuest)],
		['flavorithm-started', 'yes']
	]);
	const app = createPageInstance(server, storage);
	try {
		await app.mount();

		const password = 'A very strong test password 123!';
		await server.postAuth(
			{ action: 'register', name: 'Alice Chef', email: 'alice-switch@example.test', password },
			'10.0.0.4'
		);
		await server.postAuth({ action: 'logout' }, '10.0.0.4');
		await server.postAuth(
			{ action: 'register', name: 'Bob Baker', email: 'bob-switch@example.test', password },
			'10.0.0.4'
		);
		await server.postAuth({ action: 'logout' }, '10.0.0.4');

		// 1. Alice signs in, stages offline pending edits, and then hits session expiry.
		await app.authenticate({
			action: 'login',
			email: 'alice-switch@example.test',
			password,
			ip: '10.0.0.4'
		});
		const alice = structuredClone(JSON.parse(JSON.stringify(app.user)) as User);
		app.online = false;
		app.mutateKitchen((draft) => {
			draft.pantry = [
				{
					id: 'alice-caviar',
					name: 'osetra caviar',
					quantity: 2,
					unit: 'tins',
					category: 'Seafood'
				}
			];
		});
		await app.flushKitchen();
		assert.equal(readPendingJournal(storage, alice).records.length, 1);

		app.online = true;
		server.expireSession();
		await app.refreshAuth();
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);
		assert.doesNotMatch(app.renderHtml({ page: 'pantry' }), /osetra caviar/i);

		// 2. Explicit sign-out from locked expired state restores the saved guest kitchen and keeps Alice's pending journal scoped to Alice.
		await app.logout();
		assert.equal(app.user, null);
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		assert.equal(app.showStarter, false);
		assert.equal(app.kitchen.pantry[0].id, 'guest-tea');
		assert.equal(
			app.kitchen.pantry.some((item) => item.id === 'alice-caviar'),
			false
		);
		assert.equal(readPendingJournal(storage, alice).records.length, 1);
		assert.equal(storage.values.has('flavorithm-last-account'), false);
		// Guest editing and guest export work normally after explicit sign-out.
		await app.exportKitchen();
		assert.equal(app.downloads.length, 1);
		assert.equal(JSON.parse(app.downloads[0].content).source, 'guest');

		// 3. Reload into Alice's pending edits by logging in as Alice, expiring again, then switching directly to Bob!
		await app.authenticate({
			action: 'login',
			email: 'alice-switch@example.test',
			password,
			ip: '10.0.0.4'
		});
		assert.equal(app.kitchen.pantry[0].id, 'alice-caviar');
		assert.equal(readPendingJournal(storage, alice).records.length, 0);

		// Stage a second offline edit for Alice before expiring and switching directly to Bob.
		app.online = false;
		app.mutateKitchen((draft) => {
			draft.pantry = [
				{
					id: 'alice-truffle',
					name: 'white alba truffle',
					quantity: 3,
					unit: 'oz',
					category: 'Produce'
				}
			];
		});
		await app.flushKitchen();
		assert.equal(readPendingJournal(storage, alice).records.length, 1);
		app.online = true;
		server.expireSession();
		await app.refreshAuth();
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);

		await app.authenticate({
			action: 'login',
			email: 'bob-switch@example.test',
			password,
			ip: '10.0.0.4'
		});
		const bob = structuredClone(JSON.parse(JSON.stringify(app.user)) as User);
		assert.notEqual(bob.id, alice.id);
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		assert.equal(
			app.kitchen.pantry.some(
				(item) =>
					item.id === 'alice-truffle' || item.id === 'alice-caviar' || item.id === 'guest-tea'
			),
			false
		);
		assert.equal(readPendingJournal(storage, alice).records.length, 1);
		assert.equal(readPendingJournal(storage, bob).records.length, 0);
		assert.equal((await server.getState()).data.state.pantry.length, 0);

		// 4. Same user ID with a different householdId on login (e.g. Alice joined Bob's household on another device while a roommate remained in Alice's original household) does NOT merge the old household's pending journal.
		await server.postAuth(
			{ action: 'register', name: 'Roommate', email: 'roommate-switch@example.test', password },
			'10.0.0.4'
		);
		const roommateAuth = await server.postAuth(
			{ action: 'login', email: 'roommate-switch@example.test', password },
			'10.0.0.4'
		);
		await server.postAuth({ action: 'logout' }, '10.0.0.4');
		const aliceHomeInvite = backend.createHouseholdInvite(alice);
		const roommateInAliceHome = backend.joinHousehold(
			roommateAuth.data.user as User,
			aliceHomeInvite.inviteCode,
			true
		);

		const bobHomeInvite = backend.createHouseholdInvite(bob);
		const aliceInBobHome = backend.joinHousehold(alice, bobHomeInvite.inviteCode, true);
		assert.equal(aliceInBobHome.householdId, bob.householdId);

		await app.logout();
		await app.authenticate({
			action: 'login',
			email: 'alice-switch@example.test',
			password,
			ip: '10.0.0.4'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		const reassignedUser = app.user as User | null;
		assert.equal(reassignedUser?.id, alice.id);
		assert.equal(reassignedUser?.householdId, bob.householdId);
		assert.equal(
			app.kitchen.pantry.some((item) => item.id === 'alice-truffle'),
			false
		);
		// Alice's old household journal is detached until she rejoins that exact household.
		assert.equal(readPendingJournal(storage, alice).records.length, 0);
		assert.ok(
			storage.getItem(
				`flavorithm-detached-recovery:v1:${encodeURIComponent(alice.id)}:${encodeURIComponent(alice.householdId)}`
			)
		);
		assert.equal((await server.getState()).data.state.pantry.length, 0);

		// 5. When Alice rejoins her original { id, householdId } and signs back in, her pending truffle edit recovers and syncs!
		const returnToAliceHomeInvite = backend.createHouseholdInvite(roommateInAliceHome);
		const aliceRestored = backend.joinHousehold(
			aliceInBobHome,
			returnToAliceHomeInvite.inviteCode,
			true
		);
		assert.equal(aliceRestored.householdId, alice.householdId);

		await app.logout();
		await app.authenticate({
			action: 'login',
			email: 'alice-switch@example.test',
			password,
			ip: '10.0.0.4'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		assert.equal(app.kitchen.pantry[0].id, 'alice-truffle');
		assert.equal(readPendingJournal(storage, alice).records.length, 0);
		assert.equal(
			storage.getItem(
				`flavorithm-detached-recovery:v1:${encodeURIComponent(alice.id)}:${encodeURIComponent(alice.householdId)}`
			),
			null
		);
		assert.equal((await server.getState()).data.state.pantry[0].id, 'alice-truffle');

		// 6. Registering a new account while Alice is locked in sessionExpired seeds from flavorithm-guest-kitchen without leaking Alice's household data.
		app.online = false;
		app.mutateKitchen((draft) => {
			draft.shopping = [
				{ id: 'alice-shop', name: 'saffron threads', quantity: 1, unit: 'jar', checked: false }
			];
		});
		app.online = true;
		server.expireSession();
		await app.refreshAuth();
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);
		assert.equal(readPendingJournal(storage, alice).records.length, 1);

		await app.authenticate({
			action: 'register',
			name: 'New Owner',
			email: 'new-owner@example.test',
			password,
			ip: '10.0.0.4'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		const registeredUser = app.user as User | null;
		assert.equal(registeredUser?.email, 'new-owner@example.test');
		assert.equal(app.kitchen.pantry[0].id, 'guest-tea');
		assert.equal(
			app.kitchen.pantry.some((item) => item.id === 'alice-truffle'),
			false
		);
		assert.deepEqual(app.kitchen.shopping, []);
		assert.equal(readPendingJournal(storage, alice).records.length, 1);
		assert.equal(storage.values.has('flavorithm-guest-kitchen'), false);
		assert.equal(storage.values.has('flavorithm-started'), false);

		// Explicit sign-out when no guest snapshot remains restores createInitialState with showStarter = true.
		const newOwner = structuredClone(JSON.parse(JSON.stringify(app.user)) as User);
		app.online = false;
		app.mutateKitchen((draft) => {
			draft.shopping = [
				{ id: 'new-owner-shop', name: 'coffee beans', quantity: 1, unit: 'bag', checked: false }
			];
		});
		app.online = true;
		server.expireSession();
		await app.reconnectKitchen();
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);

		await app.logout();
		assert.equal(app.user, null);
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		assert.equal(app.showStarter, true);
		assert.equal(app.kitchen.pantry.length, createInitialState().pantry.length);
		assert.equal(
			app.kitchen.pantry.some((item) => item.id === 'guest-tea' || item.id === 'alice-truffle'),
			false
		);
		assert.deepEqual(app.kitchen.shopping, []);
		assert.equal(readPendingJournal(storage, alice).records.length, 1);
		assert.equal(readPendingJournal(storage, newOwner).records.length, 1);
	} finally {
		app.dispose();
	}
});

test('real +page.svelte keeps sessionExpired false and sync active on /api/ai and /api/models provider errors or unmarked 401s while pausing sync on session_expired 401s', async () => {
	const server = createServerClient();
	const storage = createStorage();
	const app = createPageInstance(server, storage);
	try {
		await app.mount();

		const password = 'A very strong test password 123!';
		await server.postAuth(
			{
				action: 'register',
				name: 'Provider Tester',
				email: 'provider-auth@example.test',
				password
			},
			'10.0.0.5'
		);
		await app.authenticate({
			action: 'login',
			email: 'provider-auth@example.test',
			password,
			ip: '10.0.0.5'
		});
		assert.equal(app.sessionExpired, false);

		// 1. Missing ChatGPT connection context throws 401 in runAIRequest, which /api/ai remaps via ai-route-errors.ts — and even an unmarked 401 from /api/ai never expires the Flavorithm session.
		await assert.rejects(
			() =>
				runAIRequest({
					action: 'vision',
					provider: 'chatgpt',
					model: 'gpt-4o-mini',
					image: 'data:image/png;base64,aGVsbG8='
				}),
			(err: unknown) =>
				err instanceof AIRequestError &&
				err.status === 401 &&
				/Connect a ChatGPT account/i.test(err.message)
		);

		// 2. Hard rule: a provider 401 or main's provider_auth / host_ai_unavailable codes from /api/ai never expire the Flavorithm session.
		for (const simulated of [
			{ status: 401, body: { error: 'Connect a ChatGPT account before using your plan.' } },
			{
				status: 409,
				body: { error: 'Connect a ChatGPT account before using your plan.', code: 'provider_auth' }
			},
			{
				status: 503,
				body: { error: 'Host AI is temporarily unavailable.', code: 'host_ai_unavailable' }
			}
		]) {
			server.setInterceptor((url) =>
				url.pathname === '/api/ai'
					? Response.json(simulated.body, { status: simulated.status })
					: null
			);
			await assert.rejects(
				() =>
					app.callAI({
						action: 'vision',
						usePersonalAI: true,
						provider: 'chatgpt',
						model: 'gpt-4o-mini',
						image: 'data:image/png;base64,aGVsbG8='
					}),
				{
					status: simulated.status,
					message: simulated.body.error
				}
			);
			assert.equal(app.sessionExpired, false);
		}
		server.setInterceptor(null);

		// 3. Non-ChatGPT API-key upstream 401 on /api/ai maps through #127 + mapSignedInAIRouteError to 409 provider_auth (and upstream 500 to 502) without expiring the session.
		await assert.rejects(
			() =>
				app.callAI(
					{
						action: 'vision',
						usePersonalAI: true,
						provider: 'openai',
						model: 'gpt-4o-mini',
						apiKey: 'sk-invalid-key',
						image: 'data:image/png;base64,aGVsbG8='
					},
					async (input) => {
						const url =
							typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
						if (url === 'https://models.dev/api.json') {
							return Response.json({
								openai: {
									name: 'OpenAI',
									env: ['OPENAI_API_KEY'],
									models: {
										'gpt-4o-mini': {
											id: 'gpt-4o-mini',
											name: 'GPT-4o mini',
											attachment: true,
											tool_call: true
										}
									}
								}
							});
						}
						return Response.json({ error: { message: 'Incorrect API key' } }, { status: 401 });
					}
				),
			{
				status: 409,
				code: 'provider_auth',
				message:
					'AI provider rejected your API key. Enter a valid API key in Settings → AI connection.'
			}
		);
		assert.equal(app.sessionExpired, false);

		await assert.rejects(
			() =>
				app.callAI(
					{
						action: 'vision',
						usePersonalAI: true,
						provider: 'openai',
						model: 'gpt-4o-mini',
						apiKey: 'sk-valid-key',
						image: 'data:image/png;base64,aGVsbG8='
					},
					async (input) => {
						const url =
							typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
						if (url === 'https://models.dev/api.json') {
							return Response.json({
								openai: {
									name: 'OpenAI',
									env: ['OPENAI_API_KEY'],
									models: {
										'gpt-4o-mini': {
											id: 'gpt-4o-mini',
											name: 'GPT-4o mini',
											attachment: true,
											tool_call: true
										}
									}
								}
							});
						}
						return Response.json({ error: { message: 'Upstream outage' } }, { status: 500 });
					}
				),
			{
				status: 502,
				message: 'AI provider request failed with status 500. Please try again.'
			}
		);
		assert.equal(app.sessionExpired, false);

		// 4. Expired ChatGPT OAuth token returns 409 chatgpt_reauth_required on /api/ai and /api/models without expiring the Flavorithm session.
		const expiredAccount = oauthStorage.saveChatGPTAccount({
			userId: app.user!.id,
			mode: 'local',
			clientId: 'dynamic_agent_client',
			subject: 'expired-oauth-subject',
			email: 'provider-auth@example.test',
			scopes: ['openid', 'chatgpt.tokens.use.direct'],
			credentials: {
				accessToken: 'expired-access-token',
				refreshToken: '',
				idToken: 'expired-id-token'
			},
			expiresAt: Date.now() - 60_000,
			earliestRefreshAt: 0
		});

		await assert.rejects(
			() =>
				app.callAI({
					action: 'vision',
					usePersonalAI: true,
					provider: 'chatgpt',
					connectionId: expiredAccount.id,
					model: 'gpt-4o-mini',
					image: 'data:image/png;base64,aGVsbG8='
				}),
			{
				status: 409,
				code: 'chatgpt_reauth_required',
				message: 'Reconnect this ChatGPT account to continue.'
			}
		);
		assert.equal(app.sessionExpired, false);

		await assert.rejects(
			() =>
				app.callModels(`?connection=chatgpt&accountId=${encodeURIComponent(expiredAccount.id)}`),
			{
				status: 409,
				code: 'chatgpt_reauth_required',
				message: 'Reconnect this ChatGPT account to continue.'
			}
		);
		assert.equal(app.sessionExpired, false);

		// 5. Upstream OpenAI 401 with an active local token (and unrefreshable grant) maps to 409 chatgpt_reauth_required on /api/ai without expiring the Flavorithm session.
		const liveAccount = oauthStorage.saveChatGPTAccount({
			userId: app.user!.id,
			mode: 'local',
			clientId: 'dynamic_agent_client_live',
			subject: 'live-oauth-subject',
			email: 'provider-auth@example.test',
			scopes: ['openid', 'chatgpt.tokens.use.direct'],
			credentials: {
				accessToken: 'live-access-token',
				refreshToken: '',
				idToken: 'live-id-token'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		await assert.rejects(
			() =>
				app.callAI(
					{
						action: 'vision',
						usePersonalAI: true,
						provider: 'chatgpt',
						connectionId: liveAccount.id,
						model: 'gpt-4o-mini',
						image: 'data:image/png;base64,aGVsbG8='
					},
					async () => Response.json({ error: { message: 'upstream 401' } }, { status: 401 })
				),
			{
				status: 409,
				code: 'chatgpt_reauth_required'
			}
		);
		assert.equal(app.sessionExpired, false);

		// 6. #127 missing-account 404 (chatgpt_account_not_found) and 429 Retry-After quota errors leave sessionExpired false and format wait times cleanly.
		await assert.rejects(
			() =>
				app.callAI({
					action: 'vision',
					usePersonalAI: true,
					provider: 'chatgpt',
					connectionId: 'missing-chatgpt-account',
					model: 'gpt-4o-mini',
					image: 'data:image/png;base64,aGVsbG8='
				}),
			{
				status: 404,
				code: 'chatgpt_account_not_found'
			}
		);
		assert.equal(app.sessionExpired, false);

		server.setInterceptor((url) =>
			url.pathname === '/api/ai'
				? Response.json(
						{ error: 'AI quota reached for this hour.', code: 'rate_limited' },
						{ status: 429, headers: { 'Retry-After': '120' } }
					)
				: null
		);
		try {
			await assert.rejects(
				() =>
					app.callAI({
						action: 'vision',
						usePersonalAI: true,
						provider: 'chatgpt',
						connectionId: liveAccount.id,
						model: 'gpt-4o-mini',
						image: 'data:image/png;base64,aGVsbG8='
					}),
				{
					status: 429,
					code: 'rate_limited',
					retryAfter: 120,
					message: 'AI quota reached for this hour. Try again in 2 minutes.'
				}
			);
			assert.equal(app.sessionExpired, false);
		} finally {
			server.setInterceptor(null);
		}

		// Kitchen sync continues scheduling and syncing edits after provider errors.
		const syncCountBeforeEdit = app.autoSyncCount;
		app.mutateKitchen((draft) => {
			draft.pantry = [
				{
					id: 'synced-olive-oil',
					name: 'olive oil',
					quantity: 1,
					unit: 'bottle',
					category: 'Pantry'
				}
			];
		});
		await app.flushKitchen();
		assert.ok(app.autoSyncCount > syncCountBeforeEdit);
		assert.equal(app.activeAutoSyncTimers, 1);
		await app.retrySync();
		assert.equal(app.pendingSync, false);
		const persisted = await server.getState();
		assert.equal(persisted.status, 200);
		assert.equal(persisted.data.state.pantry[0].id, 'synced-olive-oil');

		// 5. Genuine Flavorithm session expiry on GET /api/export (when session expires right before export) locks household view and suppresses download.
		server.expireSession();
		await app.exportKitchen();
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);

		// Re-login and verify /api/ai session_expired 401 also locks household view, pauses auto-sync, and gates export + staging.
		await app.authenticate({
			action: 'login',
			email: 'provider-auth@example.test',
			password,
			ip: '10.0.0.5'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);

		const toastsBeforeExpiry = app.toastVersion;
		server.expireSession();
		await assert.rejects(
			() =>
				app.callAI({
					action: 'vision',
					usePersonalAI: true,
					provider: 'chatgpt',
					connectionId: liveAccount.id,
					model: 'gpt-4o-mini',
					image: 'data:image/png;base64,aGVsbG8='
				}),
			{
				status: 401,
				code: 'session_expired',
				message: 'Authentication required'
			}
		);
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);
		assert.equal(app.activeAutoSyncTimers, 0);
		assert.equal(app.toastVersion, toastsBeforeExpiry + 1);
		assert.equal(app.toast, guestMod.SESSION_EXPIRED_MESSAGE);

		const syncCountDuringExpired = app.autoSyncCount;
		app.addIngredients('3 bottles olive oil');
		assert.equal(app.autoSyncCount, syncCountDuringExpired);
		assert.equal(app.activeAutoSyncTimers, 0);
		assert.equal(app.pendingSync, false);
		assert.equal(app.kitchen.pantry[0].quantity, 1);

		// Exporting while sessionExpired is gated until re-authenticated.
		app.modal = '';
		await app.exportKitchen();
		assert.equal(app.downloads.length, 0);
		assert.equal(app.modal, 'auth');
		assert.equal(app.toast, guestMod.HOUSEHOLD_LOCKED_EXPORT_MESSAGE);
	} finally {
		app.dispose();
	}
});

test('real +page.svelte account profile and password controls keep sync active on wrong-password 401s, pause on session_expired 401s, and rotate sessions cleanly', async () => {
	const server = createServerClient();
	const app = createPageInstance(server);
	try {
		await app.mount();
		await app.authenticate({
			action: 'register',
			name: 'Chef Avery',
			email: 'avery-account-controls@example.com',
			password: 'very-secure-password',
			ip: '10.0.0.14'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.profileName, 'Chef Avery');
		assert.equal(app.profileEmail, 'avery-account-controls@example.com');

		// 1. Incorrect current password on email update or password change returns 401 without code: 'session_expired', keeping sessionExpired false and sync active.
		await app.saveAccountProfile({
			name: 'Chef Avery',
			email: 'avery-wrong-pw@example.com',
			currentPassword: 'incorrect-current-password'
		});
		assert.equal(app.profileError, 'Current password is incorrect');
		assert.equal(app.sessionExpired, false);

		await app.submitPasswordChange({
			currentPassword: 'incorrect-current-password',
			newPassword: 'rotated-secure-password'
		});
		assert.equal(app.passwordError, 'Current password is incorrect');
		assert.equal(app.sessionExpired, false);

		// 2. Expiring the server session causes /api/auth updateAccountProfile to return 401 code: 'session_expired', marking sessionExpired true and pausing auto-sync.
		server.expireSession();
		await app.saveAccountProfile({
			name: 'Chef Avery Updated',
			email: 'avery-account-controls@example.com'
		});
		assert.equal(app.sessionExpired, true);
		assert.equal(app.householdLocked, true);
		assert.equal(app.profileError, 'Authentication required');

		// 3. While sessionExpired is true, saveAccountProfile and submitPasswordChange redirect to sign-in.
		await app.submitPasswordChange({
			currentPassword: 'very-secure-password',
			newPassword: 'rotated-secure-password'
		});
		assert.equal(app.modal, 'auth');
		assert.match(app.toast, /Sign in again to change your password/i);

		// 4. Re-authenticating clears sessionExpired and lets profile updates and password rotation succeed while resetting forms on logout.
		await app.authenticate({
			action: 'login',
			email: 'avery-account-controls@example.com',
			password: 'very-secure-password',
			ip: '10.0.0.15'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.householdLocked, false);
		await app.saveAccountProfile({
			name: 'Chef Avery Renamed',
			email: 'avery-renamed@example.com',
			currentPassword: 'very-secure-password'
		});
		assert.equal(app.user?.name, 'Chef Avery Renamed');
		assert.equal(app.user?.email, 'avery-renamed@example.com');
		await app.submitPasswordChange({
			currentPassword: 'very-secure-password',
			newPassword: 'rotated-secure-password'
		});
		assert.equal(app.sessionExpired, false);
		assert.equal(app.passwordError, '');

		await app.logout();
		assert.equal(app.user, null);
		assert.equal(app.profileName, '');
		assert.equal(app.profileEmail, '');
	} finally {
		app.dispose();
	}
});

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
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as offlineMod from '../src/lib/offline-sync.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as statusMod from '../src/lib/status.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import type { SyncConflict } from '../src/lib/offline-sync.ts';
import type { PantryDraft, ShoppingItemDraft } from '../src/lib/kitchen-workflows.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';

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

const pageClientJs = compileHookedClientScript(
	'src/routes/+page.svelte',
	readFileSync('src/routes/+page.svelte', 'utf8'),
	'__onManagedPageInit',
	`{
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get ready() { return ready; },
		get kitchenLoaded() { return kitchenLoaded; },
		get online() { return online; },
		get syncReady() { return syncReady; },
		get pendingSync() { return pendingSync; },
		get sendingSync() { return sendingSync; },
		get syncErrors() { return syncErrors; },
		get sessionExpired() { return sessionExpired; },
		get quarantinedSync() { return quarantinedSync; },
		get conflicts() { return conflicts; },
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
		get editingShoppingId() { return editingShoppingId; },
		set editingShoppingId(value: string) { editingShoppingId = value; },
		get editingShoppingDraft() { return editingShoppingDraft; },
		set editingShoppingDraft(value: (ShoppingItemDraft & { id: string }) | null) { editingShoppingDraft = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get butlerOwner() { return \`\${user?.id ?? 'guest'}:\${user?.householdId ?? ''}\`; },
		get syncBannerError() { return syncErrors || (sessionExpired ? SESSION_EXPIRED_MESSAGE : ''); },
		get kitchenSync() { return kitchenSync; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		request,
		refreshAuth,
		reconnectKitchen,
		retrySync,
		startSessionRenewal,
		exportKitchen
	}`
);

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
	readonly ready: boolean;
	readonly kitchenLoaded: boolean;
	readonly online: boolean;
	readonly syncReady: boolean;
	readonly pendingSync: boolean;
	readonly sendingSync: boolean;
	readonly syncErrors: string;
	readonly sessionExpired: boolean;
	readonly quarantinedSync: boolean;
	readonly conflicts: SyncConflict[];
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
	editingShoppingId: string;
	editingShoppingDraft: (ShoppingItemDraft & { id: string }) | null;
	modal: string;
	readonly butlerOwner: string;
	readonly syncBannerError: string;
	readonly kitchenSync: ReturnType<typeof syncMod.createKitchenSync> | undefined;
	readonly toast: string;
	request: (url: string, body?: unknown, method?: string, signal?: AbortSignal) => Promise<any>;
	refreshAuth: () => Promise<any>;
	reconnectKitchen: () => Promise<void>;
	retrySync: (prefer?: 'local' | 'remote', expectedEtag?: string | null) => Promise<void>;
	startSessionRenewal: () => void;
	exportKitchen: () => Promise<void>;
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
	let navigatorOnline = true;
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
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/offline-sync.ts': offlineMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/action-labels.ts': actionLabelsMod,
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
		'#lib/components/Combobox.svelte': { default: noopComponent }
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
				if (url.endsWith('/api/auth')) {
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
			if (url.endsWith('/api/auth')) {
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

test('expired session returning 401 stages committed kitchen changes, holds open drafts, and waits for manual sign-in renewal', async () => {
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
			if (url.endsWith('/api/auth')) {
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

		// Commit a kitchen change and open multiple in-progress drafts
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
		await flushMicrotasks();

		// Session expires on the server and retrySync receives 401
		expired = true;
		await page.retrySync();
		await flushMicrotasks();

		assert.equal(page.sessionExpired, true);
		assert.equal(page.user?.id, userAlice.id, '401 keeps user active until manual sign-in renewal');
		assert.deepEqual(assignedUrls, [], '401 must not auto-redirect while drafts are open');
		assert.equal(
			page.editingRecipe?.id,
			'open-draft-recipe',
			'recipe editor draft stays open on 401'
		);
		assert.equal(
			page.importSession.text,
			'Draft import notes in progress',
			'import draft stays open on 401'
		);
		assert.equal(page.pantryInput, '3 bunches cilantro', 'pantry modal input stays open on 401');
		assert.equal(page.pantryDraft?.quantity, 5, 'inline pantry draft stays open on 401');
		assert.equal(
			page.editingShoppingDraft?.name,
			'Organic tahini',
			'inline shopping draft stays open on 401'
		);
		assert.equal(butler.open, true);
		assert.equal(butler.messages.length, 1);
		assert.equal(butler.draft, 'Half-typed butler question');

		const journalPrefix = `flavorithm-pending-journal:v1:${encodeURIComponent(userAlice.id)}:${encodeURIComponent(userAlice.householdId)}:`;
		const journalKey = [...localStore.keys()].find((key) => key.startsWith(journalPrefix));
		assert.ok(journalKey, 'committed kitchen changes are staged into the journal on 401');
		const stagedOn401 = JSON.parse(localStore.get(journalKey)!);
		assert.equal(stagedOn401.local.shopping[0]?.name, 'Tahini');
		assert.equal(
			stagedOn401.local.pantry.find((item: { id: string }) => item.id === 'p-1')?.quantity,
			2,
			'uncommitted inline pantry draft is held open rather than prematurely committed'
		);

		// Reconnect check while still expired also preserves drafts and manual sign-in banner
		await page.reconnectKitchen();
		await flushMicrotasks();
		assert.equal(page.sessionExpired, true);
		assert.equal(page.user?.id, userAlice.id);
		assert.deepEqual(assignedUrls, []);

		const expiredBanner = harness.renderSyncBanner();
		assert.match(expiredBanner, /role="status" aria-live="polite" aria-atomic="true"/);
		assert.match(expiredBanner, /Session expired · Changes saved on this device/);
		assert.match(expiredBanner, /Sign in to sync/);
		assert.match(expiredBanner, /Back up my changes/);
		assert.doesNotMatch(expiredBanner, /Retry sync/);

		// Persistent Undo toast (#119) stays owned by Alice while sessionExpired holds tab state, then clears on renewal
		statusMod.notifyStatus('Olive oil removed.', () => {});
		assert.equal(
			statusMod.statusStore.state.toast?.owner,
			`${userAlice.id}:${userAlice.householdId}`
		);

		// Starting sign-in renewal commits inline edits into the journal, clears tab state, and navigates to /auth/login
		page.startSessionRenewal();
		await flushMicrotasks();

		assert.deepEqual(assignedUrls, ['/auth/login']);
		assert.equal(page.user, null);
		assert.equal(statusMod.statusStore.state.toast, null);
		assert.equal(page.sessionExpired, false);
		assert.equal(page.editingRecipe, null);
		assert.equal(page.importSession.text, '');
		assert.equal(page.pantryInput, '');
		assert.equal(butler.messages.length, 0);

		const stagedBeforeRedirect = JSON.parse(localStore.get(journalKey)!);
		const committedPantry = stagedBeforeRedirect.local.pantry.find(
			(item: { id: string }) => item.id === 'p-1'
		);
		assert.equal(
			committedPantry?.quantity,
			5,
			'starting sign-in renewal commits inline pantry draft into the durable journal before redirecting'
		);
		assert.equal(
			committedPantry?.name,
			'Roasted chickpeas',
			'starting sign-in renewal commits inline pantry name draft (#173) into the durable journal'
		);
		assert.equal(
			stagedBeforeRedirect.local.shopping.find((item: { id: string }) => item.id === 'shop-1')
				?.name,
			'Organic tahini',
			'starting sign-in renewal commits inline shopping draft into the durable journal before redirecting'
		);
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
			if (url.endsWith('/api/auth')) {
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
				if (url.endsWith('/api/auth')) {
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

test('quarantined journal backups (#129), fast-fail expired-session exports (#126), and blocked Web Storage (#129) work cleanly in managed SSO mode', async () => {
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
			if (url.endsWith('/api/auth')) {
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
				return Response.json(
					{ error: 'Authentication required', code: 'session_expired' },
					{ status: 401 }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		}
	});

	try {
		const { page, downloads } = harness;
		assert.equal(page.user?.id, userAlice.id);
		assert.equal(page.quarantinedSync, true);
		assert.equal(
			page.syncErrors,
			'Kitchen storage is temporarily unavailable',
			'initial 503 load overwrites syncErrors while quarantined backup remains tracked'
		);
		const bannerAfter503 = harness.renderSyncBanner();
		assert.match(
			bannerAfter503,
			/Back up my changes/,
			'quarantined journal keeps Back up my changes visible even after 503 overwrites error text'
		);

		// Session expires (401); clicking Retry sync (reconnectKitchen) detects expired session, and exportKitchen fast-fails /api/export without retrying and includes quarantined data (#126 + #129)
		state503 = false;
		session401 = true;
		await page.reconnectKitchen();
		await flushMicrotasks();
		assert.equal(page.sessionExpired, true);

		await page.exportKitchen();
		assert.equal(exportFetchCalls, 1, '401 on /api/export fails fast without retry');
		assert.equal(
			page.toast,
			'Your session expired, so device kitchen data was exported. Sign in again to include account data.'
		);
		assert.equal(downloads.length, 1);
		const archive = JSON.parse(downloads[0].text);
		assert.notEqual(archive.source, 'account');
		assert.equal(archive.quarantined?.length, 1);
		assert.equal(archive.quarantined?.[0]?.key, quarantinedKey);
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
			if (url.endsWith('/api/auth')) {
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

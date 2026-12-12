import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';

process.env.FLAVORITHM_DB_PATH = ':memory:';

import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { exportKitchenArchive, type ParsedKitchenBackup } from '../src/lib/kitchen-export.ts';
import {
	coverUploadQueueStorageKey,
	detachHouseholdStorage,
	enqueueCoverUploadIds,
	purgeHouseholdStorage,
	readCoverUploadQueue,
	readDetachedHouseholdRecovery,
	writePendingJournal
} from '../src/lib/offline-sync.ts';
import { runToastUndo, statusStore } from '../src/lib/status.ts';
import type { PantryDraft, ShoppingItemDraft } from '../src/lib/kitchen-workflows.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';

type HouseholdMember = { id: string; name: string; email: string; role: string };
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	defaultFocusStub,
	evaluateCommonJsModule,
	iconProxy,
	injectScriptHook,
	loadSvelteServerComponent,
	readRepoFile
} from './helpers/svelte-vm-registry.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};

type BackupPageApi = {
	user: User | null;
	kitchen: AppState;
	ready: boolean;
	kitchenLoaded: boolean;
	online: boolean;
	syncReady: boolean;
	pendingSync: boolean;
	sendingSync: boolean;
	syncErrors: string;
	quarantinedSync: boolean;
	detachedRecovery: boolean;
	modal: string;
	members: HouseholdMember[];
	canManageHousehold: boolean;
	backupImportError: string;
	backupImportNotice: string;
	coverRestoreActive: boolean;
	coverRestoreTotal: number;
	coverRestoreUploaded: number;
	coverPendingIds: string[];
	coverRestoreFailedIds: string[];
	coverRestoreFailureReasons: Record<string, string>;
	coverRestoreMissingIds: string[];
	coverRestoreError: string;
	coverSyncIssues: Array<{
		coverId: string;
		recipeTitles: string[];
		reason: string;
		kind: 'upload-failed' | 'missing-local';
		retryable: boolean;
	}>;
	retryMissingCovers: () => void;
	dismissMissingCovers: () => void;
	reconnectKitchen: () => Promise<void>;
	revalidateKitchen: (options?: { force?: boolean }) => Promise<void>;
	retrySync: () => Promise<void>;
	syncKitchenNow: () => Promise<void>;
	clearManagedIdentity: () => void;
	recipeToDeleteId: string | null;
	confirmDeleteRecipe: () => void;
	authMode: 'login' | 'register';
	name: string;
	email: string;
	password: string;
	authenticate: (event?: Event) => Promise<void>;
	pendingBackupReplace: {
		filename: string;
		backup: Extract<ParsedKitchenBackup, { ok: true }>;
	} | null;
	pantryDraft: PantryDraft | null;
	editingShoppingId: string;
	editingShoppingDraft: (ShoppingItemDraft & { id: string }) | null;
	openSettings: (focusTarget?: boolean | 'ai' | 'voice') => Promise<void>;
	handleMergeBackupInput: (event: Event) => Promise<void>;
	handleReplaceBackupInput: (event: Event) => Promise<void>;
	confirmBackupReplace: () => Promise<void>;
	cancelBackupReplace: () => void;
	discardRecovery: () => void;
	exportKitchen: () => Promise<void>;
	startEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
};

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
	set online(value: boolean) { online = value; },
	get syncReady() { return syncReady; },
	set syncReady(value: boolean) { syncReady = value; },
	get pendingSync() { return pendingSync; },
	set pendingSync(value: boolean) { pendingSync = value; },
	get sendingSync() { return sendingSync; },
	set sendingSync(value: boolean) { sendingSync = value; },
	get syncErrors() { return syncErrors; },
	set syncErrors(value: string) { syncErrors = value; },
	get quarantinedSync() { return quarantinedSync; },
	set quarantinedSync(value: boolean) { quarantinedSync = value; },
	get detachedRecovery() { return detachedRecovery; },
	set detachedRecovery(value: boolean) { detachedRecovery = value; },
	get modal() { return modal; },
	set modal(value: string) { modal = value; },
	get members() { return members; },
	set members(value: HouseholdMember[]) { members = value; },
	get canManageHousehold() { return canManageHousehold; },
	set canManageHousehold(value: boolean) { canManageHousehold = value; },
	get backupImportError() { return backupImportError; },
	set backupImportError(value: string) { backupImportError = value; },
	get backupImportNotice() { return backupImportNotice; },
	set backupImportNotice(value: string) { backupImportNotice = value; },
	get coverRestoreActive() { return coverRestoreActive; },
	set coverRestoreActive(value: boolean) { coverRestoreActive = value; },
	get coverRestoreTotal() { return coverRestoreTotal; },
	set coverRestoreTotal(value: number) { coverRestoreTotal = value; },
	get coverRestoreUploaded() { return coverRestoreUploaded; },
	set coverRestoreUploaded(value: number) { coverRestoreUploaded = value; },
	get coverPendingIds() { return coverPendingIds; },
	set coverPendingIds(value: string[]) { coverPendingIds = value; },
	get coverRestoreFailedIds() { return coverRestoreFailedIds; },
	set coverRestoreFailedIds(value: string[]) { coverRestoreFailedIds = value; },
	get coverRestoreFailureReasons() { return coverRestoreFailureReasons; },
	set coverRestoreFailureReasons(value: Record<string, string>) { coverRestoreFailureReasons = value; },
	get coverRestoreMissingIds() { return coverRestoreMissingIds; },
	set coverRestoreMissingIds(value: string[]) { coverRestoreMissingIds = value; },
	get coverRestoreError() { return coverRestoreError; },
	set coverRestoreError(value: string) { coverRestoreError = value; },
	get coverSyncIssues() { return coverSyncIssues; },
	retryMissingCovers,
	dismissMissingCovers,
	reconnectKitchen,
	revalidateKitchen,
	retrySync,
	syncKitchenNow,
	clearManagedIdentity,
	get recipeToDeleteId() { return recipeToDeleteId; },
	set recipeToDeleteId(value: string | null) { recipeToDeleteId = value; },
	confirmDeleteRecipe,
	get authMode() { return authMode; },
	set authMode(value: 'login' | 'register') { authMode = value; },
	get name() { return name; },
	set name(value: string) { name = value; },
	get email() { return email; },
	set email(value: string) { email = value; },
	get password() { return password; },
	set password(value: string) { password = value; },
	authenticate,
	get pendingBackupReplace() { return pendingBackupReplace; },
	set pendingBackupReplace(value: any) { pendingBackupReplace = value; },
	get pantryDraft() { return pantryDraft; },
	set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
	get editingShoppingId() { return editingShoppingId; },
	set editingShoppingId(value: string) { editingShoppingId = value; },
	get editingShoppingDraft() { return editingShoppingDraft; },
	set editingShoppingDraft(value: (ShoppingItemDraft & { id: string }) | null) { editingShoppingDraft = value; },
	openSettings,
	handleMergeBackupInput,
	handleReplaceBackupInput,
	confirmBackupReplace,
	cancelBackupReplace,
	discardRecovery,
	exportKitchen,
	startEditingShoppingItem
}`;

const pageSource = readRepoFile('src/routes/+page.svelte');
const hookedClientJs = compileSvelteClientScript(
	injectScriptHook(
		pageSource,
		`(globalThis as any).__onBackupPageInit?.(${pageHookBody});`,
		'src/routes/+page.svelte'
	),
	'src/routes/+page.svelte'
);
const hookedServerJs = compileSvelteServer(
	injectScriptHook(
		pageSource,
		`(globalThis as any).__onBackupPageSsrInit?.(${pageHookBody});`,
		'src/routes/+page.svelte'
	),
	'src/routes/+page.svelte'
);
const syncStatusServerJs = compileSvelteServer(
	injectScriptHook(
		readRepoFile('src/lib/components/SyncStatus.svelte'),
		`\tif ((globalThis as any).__ssrOpenCoverReview) coverReview = true;`,
		'src/lib/components/SyncStatus.svelte'
	),
	'src/lib/components/SyncStatus.svelte'
);
const passthroughModalServerJs = compileSvelteServer(
	`<script>let { header, children } = $props();</script><div role="dialog">{@render header?.()}{@render children()}</div>`,
	'PassthroughModalDialog.svelte'
);

function renderPageSsr(
	setup: (api: BackupPageApi) => void,
	options?: { openCoverReview?: boolean }
): string {
	const DisclosureButtonServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/DisclosureButton.svelte'),
			'src/lib/components/DisclosureButton.svelte'
		),
		{},
		{},
		'DisclosureButton.svelte'
	);
	const SyncStatusServer = loadSvelteServerComponent(
		syncStatusServerJs,
		{
			'@lucide/svelte': iconProxy,
			'#lib/focus.ts': defaultFocusStub,
			'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer)
		},
		{
			Map,
			Object,
			Array,
			String,
			Boolean,
			RegExp,
			__ssrOpenCoverReview: Boolean(options?.openCoverReview)
		},
		'SyncStatus.svelte'
	);
	const PassthroughDialogServer = loadSvelteServerComponent(
		passthroughModalServerJs,
		{},
		{},
		'PassthroughModalDialog.svelte'
	);
	const modMap: Record<string, unknown> = {
		...createPageModulePreset({ svelte, 'svelte/animate': svelteAnimate }, { mode: 'server' }),
		'#lib/components/SyncStatus.svelte': componentModule(SyncStatusServer),
		'#lib/components/ModalDialog.svelte': componentModule(PassthroughDialogServer)
	};
	const { storage } = makeEnumerableStorage();
	const globals: Record<string, unknown> = {
		__onBackupPageSsrInit: setup,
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
	globals.globalThis = globals;
	const PageServer = loadSvelteServerComponent(
		hookedServerJs,
		modMap,
		globals,
		'src/routes/+page.svelte'
	);
	return render(PageServer, {
		props: {
			data: {
				authMode: 'local',
				loginUrl: null,
				logoutUrl: null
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
		image: '',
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

function makeFileInputEvent(filename: string, contents: string): Event {
	const file = new File([contents], filename, { type: 'application/json' });
	const input = {
		files: [file],
		value: `C:\\fakepath\\${filename}`
	};
	return { currentTarget: input, target: input } as unknown as Event;
}

function flushAsync(ms = 25): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mountBackupPageHarness(options: {
	seedLocalStorage?: Record<string, string>;
	initialOnline?: boolean;
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}) {
	statusStore.reset();
	const { store: localStore, storage: localStorage } = makeEnumerableStorage();
	for (const [key, value] of Object.entries(options.seedLocalStorage ?? {})) {
		localStore.set(key, value);
	}
	const { storage: sessionStorage } = makeEnumerableStorage();
	const downloads: Array<{ filename: string; blob?: Blob }> = [];
	const blobObjects = new Map<string, Blob>();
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
			assign: () => {},
			reload: () => {}
		},
		history: { replaceState: () => {} },
		matchMedia: () => ({
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {}
		}),
		addEventListener: () => {},
		removeEventListener: () => {},
		scrollTo: () => {},
		open: () => null,
		setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
		clearInterval
	};

	const documentStub = {
		documentElement: {
			dataset: {} as Record<string, string>,
			classList: { toggle: () => {} }
		},
		visibilityState: 'visible',
		hidden: false,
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
							blob: blobObjects.get(anchor.href)
						});
					}
				};
				return anchor;
			}
			return {};
		}
	};

	const urlWithBlobs = Object.assign(
		function URLProxy(url: string | URL, base?: string | URL) {
			return new URL(url, base);
		},
		{
			prototype: URL.prototype,
			createObjectURL: (blob: Blob) => {
				const id = `blob:test/${blobObjects.size + 1}`;
				blobObjects.set(id, blob);
				return id;
			},
			revokeObjectURL: () => {}
		}
	);

	const modMap = createPageModulePreset({
		svelte: svelteWithLifecycle,
		'svelte/animate': svelteAnimate
	});

	let api!: BackupPageApi;
	const navigatorStub = { onLine: options.initialOnline ?? true };
	const globals: Record<string, unknown> = {
		__onBackupPageInit: (captured: BackupPageApi) => {
			api = captured;
		},
		window: windowStub,
		document: documentStub,
		localStorage,
		sessionStorage,
		navigator: navigatorStub,
		fetch: options.fetchImpl,
		URL: urlWithBlobs,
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
		TextEncoder,
		TextDecoder,
		CSS: { escape: (v: string) => v },
		crypto,
		structuredClone,
		setTimeout,
		clearTimeout,
		setInterval: windowStub.setInterval,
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
		WeakMap,
		WeakSet,
		RegExp,
		Error,
		TypeError,
		Intl
	};
	globals.globalThis = globals;

	const PageModule = evaluateCommonJsModule<{ default: (anchor: unknown, props: unknown) => void }>(
		hookedClientJs,
		{
			mode: 'client-script',
			allowlist: modMap,
			globals,
			label: 'src/routes/+page.svelte'
		}
	);

	const cleanups: Array<() => void> = [];
	const disposeEffects = svelteClient.effect_root(() => {
		PageModule.default({}, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
		for (const fn of mountCallbacks) {
			const cleanup = fn();
			if (typeof cleanup === 'function') cleanups.push(cleanup);
		}
	});
	await flushAsync();

	return {
		api,
		localStore,
		localStorage,
		navigatorStub,
		downloads,
		cleanup: () => {
			for (const fn of cleanups) fn();
			for (const fn of destroyCallbacks) fn();
			disposeEffects();
			statusStore.reset();
		}
	};
}

test('guest Merge backup commits inline edits before snapshotting, keeps personal preferences unchanged, persists to localStorage, and rolls back cleanly on Undo', async () => {
	const harness = await mountBackupPageHarness({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.startsWith('/api/auth')) {
				return Response.json({ user: null, authMode: 'local', loginUrl: null, logoutUrl: null });
			}
			throw new Error(`Unexpected guest fetch: ${url}`);
		}
	});

	try {
		const { api, localStore } = harness;
		api.kitchen.preferences.theme = 'catppuccin';
		api.kitchen.preferences.dark = true;
		api.kitchen.preferences.provider = 'anthropic';
		api.kitchen.preferences.model = 'claude-sonnet-4-6';
		api.kitchen.preferences.allergies = 'tree nuts';
		api.kitchen.pantry.push({
			id: 'existing-capers',
			name: 'Capers',
			quantity: 1,
			unit: 'jar',
			category: 'Pantry'
		});
		api.kitchen.shopping.push({
			id: 'inline-shop-1',
			name: 'Lemons',
			quantity: 2,
			unit: 'piece',
			checked: false
		});

		// Begin an inline shopping edit that has NOT been committed yet.
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		assert.ok(api.editingShoppingDraft);
		api.editingShoppingDraft.name = 'Meyer lemons';
		api.editingShoppingDraft.quantity = 5;

		const backupState = createNewUserState();
		backupState.preferences = {
			...backupState.preferences,
			theme: 'dracula',
			dark: false,
			provider: 'openai',
			model: 'gpt-5',
			allergies: 'shellfish'
		};
		backupState.pantry = [
			{ id: 'backup-tahini', name: 'Tahini', quantity: 1, unit: 'jar', category: 'Pantry' }
		];
		backupState.recipes = [makeRecipe('backup-shakshuka', 'Green Shakshuka')];
		backupState.meals = [
			{
				id: 'backup-meal-1',
				date: '2026-12-09',
				slot: 'Dinner',
				recipeId: 'backup-shakshuka',
				servings: 2
			}
		];
		const archive = await exportKitchenArchive({
			user: null,
			state: backupState,
			online: false
		});

		await api.handleMergeBackupInput(makeFileInputEvent('flavorithm-kitchen.json', archive.json));

		assert.equal(api.backupImportError, '');
		assert.match(
			api.backupImportNotice,
			/Merged 1 recipe, 1 pantry item, and 1 planned meal from flavorithm-kitchen\.json\./
		);
		// Inline shopping edit was committed before snapshotting and preserved through merge.
		assert.equal(api.editingShoppingId, '');
		const mergedLemon = api.kitchen.shopping.find((item) => item.id === 'inline-shop-1');
		assert.equal(mergedLemon?.name, 'Meyer lemons');
		assert.equal(mergedLemon?.quantity, 5);
		// Existing distinct items and imported items both exist.
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'existing-capers'),
			true
		);
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'backup-tahini'),
			true
		);
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === 'backup-shakshuka'),
			true
		);
		// Personal preferences stayed unchanged.
		assert.equal(api.kitchen.preferences.theme, 'catppuccin');
		assert.equal(api.kitchen.preferences.dark, true);
		assert.equal(api.kitchen.preferences.provider, 'anthropic');
		assert.equal(api.kitchen.preferences.model, 'claude-sonnet-4-6');
		assert.equal(api.kitchen.preferences.allergies, 'tree nuts');
		// Saved to guest localStorage immediately.
		const savedGuest = JSON.parse(localStore.get('flavorithm-guest-kitchen') || '{}') as AppState;
		assert.equal(
			savedGuest.recipes.some((recipe) => recipe.id === 'backup-shakshuka'),
			true
		);
		// Untimed mergeKitchenUndo toast is active.
		assert.ok(statusStore.state.toast);
		assert.equal(typeof statusStore.state.toast?.undo, 'function');

		// Make an unrelated post-import pantry addition; mergeKitchenUndo must preserve it on Undo!
		api.kitchen.pantry.push({
			id: 'post-import-parsley',
			name: 'Flat-leaf parsley',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce'
		});

		assert.equal(runToastUndo(), true);
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'backup-tahini'),
			false
		);
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === 'backup-shakshuka'),
			false
		);
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'existing-capers'),
			true
		);
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'post-import-parsley'),
			true
		);
		assert.equal(
			api.kitchen.shopping.find((item) => item.id === 'inline-shop-1')?.name,
			'Meyer lemons'
		);
		const revertedGuest = JSON.parse(
			localStore.get('flavorithm-guest-kitchen') || '{}'
		) as AppState;
		assert.equal(
			revertedGuest.recipes.some((recipe) => recipe.id === 'backup-shakshuka'),
			false
		);
	} finally {
		harness.cleanup();
	}
});

test('Replace from backup blocks non-owner members of a shared multi-member household, prompts for confirmation on populated kitchens, and syncs on confirm with Undo', async () => {
	const signedInUser: User = {
		id: 'cook-1',
		name: 'Sam',
		email: 'sam@example.test',
		householdId: 'shared-home-1'
	};
	let serverState = createNewUserState();
	serverState.pantry = [
		{ id: 'server-salt', name: 'Kosher salt', quantity: 1, unit: 'box', category: 'Spices' }
	];
	let householdRole: 'member' | 'owner' = 'member';
	const putBodies: AppState[] = [];

	const harness = await mountBackupPageHarness({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: '"etag-1"' } }
				);
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				putBodies.push(parsed.state);
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: {
						'content-type': 'application/json',
						etag: `"etag-${putBodies.length + 1}"`
					}
				});
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			if (url === '/api/household' && method === 'GET') {
				return Response.json({
					householdName: 'Shared Kitchen',
					canManageHousehold: householdRole === 'owner',
					members: [
						{
							id: 'owner-99',
							name: 'Alex',
							email: 'alex@example.test',
							role: householdRole === 'owner' ? 'member' : 'owner'
						},
						{
							id: signedInUser.id,
							name: signedInUser.name,
							email: signedInUser.email,
							role: householdRole
						}
					],
					invites: []
				});
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}
	});

	try {
		const { api } = harness;
		await flushAsync(40);
		assert.equal(api.user?.id, signedInUser.id);
		assert.equal(api.kitchen.pantry[0]?.id, 'server-salt');

		const replacementState = createNewUserState();
		replacementState.preferences.theme = 'cerberus';
		replacementState.preferences.allergies = 'sesame';
		replacementState.pantry = [
			{
				id: 'replaced-olive-oil',
				name: 'Olive oil',
				quantity: 2,
				unit: 'bottle',
				category: 'Pantry'
			}
		];
		replacementState.recipes = [makeRecipe('replaced-focaccia', 'Rosemary Focaccia')];
		const serverExportJson = JSON.stringify({
			exportedAt: '2026-12-06T12:00:00.000Z',
			user: signedInUser,
			state: replacementState
		});

		// 1. Non-owner member of a 2-member shared household is blocked immediately.
		await api.handleReplaceBackupInput(
			makeFileInputEvent('flavorithm-data.json', serverExportJson)
		);
		assert.match(api.backupImportError, /only a household owner can replace a shared household/i);
		assert.equal(api.pendingBackupReplace, null);
		assert.equal(putBodies.length, 0);
		assert.equal(api.kitchen.pantry[0]?.id, 'server-salt');

		// 2. Promote to household owner: populated kitchen requires inline confirmation before replacing.
		householdRole = 'owner';
		api.members = [];
		api.canManageHousehold = false;
		await api.handleReplaceBackupInput(
			makeFileInputEvent('flavorithm-data.json', serverExportJson)
		);
		assert.equal(api.backupImportError, '');
		const stagedPending = api.pendingBackupReplace as { filename: string } | null;
		assert.equal(stagedPending?.filename, 'flavorithm-data.json');
		assert.equal(putBodies.length, 0);
		assert.equal(api.kitchen.pantry[0]?.id, 'server-salt');

		// Verify SSR Settings dialog renders the inline confirmation banner and file inputs.
		const confirmHtml = renderPageSsr((ssrApi) => {
			ssrApi.user = signedInUser;
			ssrApi.modal = 'settings';
			ssrApi.pendingBackupReplace = {
				filename: 'flavorithm-data.json',
				backup: {
					ok: true,
					format: 'server-export',
					exportedAt: '2026-12-06T12:00:00.000Z',
					state: replacementState
				}
			};
		});
		assert.match(confirmHtml, /accept="\.json,application\/json"/);
		assert.match(confirmHtml, /Merge backup/);
		assert.match(confirmHtml, /Replace from backup\.\.\./);
		assert.match(confirmHtml, /Replace your current kitchen with <b>flavorithm-data\.json<\/b>\?/);
		assert.match(confirmHtml, />Replace kitchen<\/button>/);

		// Confirm replacement -> overwrites state, syncs via PUT /api/state, and supports Undo.
		await api.confirmBackupReplace();
		await flushAsync(40);
		assert.equal(api.pendingBackupReplace, null);
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.kitchen.pantry[0]?.id, 'replaced-olive-oil');
		assert.equal(api.kitchen.preferences.theme, 'cerberus');
		assert.equal(api.kitchen.preferences.allergies, 'sesame');
		assert.equal(putBodies.length, 1);
		assert.equal(putBodies[0].pantry[0]?.id, 'replaced-olive-oil');

		assert.equal(runToastUndo(), true);
		await flushAsync(40);
		assert.equal(api.kitchen.pantry[0]?.id, 'server-salt');
		assert.equal(putBodies.length, 2);
		assert.equal(putBodies[1].pantry[0]?.id, 'server-salt');
	} finally {
		harness.cleanup();
	}
});

test('Settings Your data surfaces inline role="alert" errors for .paprikarecipes, malformed JSON, and oversized backups without mutating kitchen state', async () => {
	const harness = await mountBackupPageHarness({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.startsWith('/api/auth')) {
				return Response.json({ user: null, authMode: 'local', loginUrl: null, logoutUrl: null });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}
	});

	try {
		const { api } = harness;
		const beforeSnapshot = JSON.parse(JSON.stringify(api.kitchen)) as AppState;

		await api.handleMergeBackupInput(
			makeFileInputEvent('dinner.paprikarecipes', 'PK\u0003\u0004binary')
		);
		assert.match(api.backupImportError, /paprika/i);
		assert.deepEqual(JSON.parse(JSON.stringify(api.kitchen)), beforeSnapshot);

		const oversizedRecipesState = createNewUserState();
		oversizedRecipesState.recipes = Array.from({ length: 251 }, (_, index) =>
			makeRecipe(`r-${index + 1}`)
		);
		await api.handleReplaceBackupInput(
			makeFileInputEvent(
				'flavorithm-data.json',
				JSON.stringify({ exportedAt: '2026-12-06T00:00:00.000Z', state: oversizedRecipesState })
			)
		);
		assert.match(api.backupImportError, /250-recipe limit/i);
		assert.equal(api.pendingBackupReplace, null);
		assert.deepEqual(JSON.parse(JSON.stringify(api.kitchen)), beforeSnapshot);

		const errorHtml = renderPageSsr((ssrApi) => {
			ssrApi.modal = 'settings';
			ssrApi.backupImportError = api.backupImportError;
		});
		assert.match(
			errorHtml,
			/<p class="error backup-import-error[^"]*" role="alert">[^<]*250-recipe limit[^<]*<\/p>/
		);
	} finally {
		harness.cleanup();
	}
});

test('mounting +page.svelte with active detachedRecovery or quarantinedSync renders SyncStatus recovery actions instead of "Kitchen saved" and wires discardRecovery', async () => {
	const signedInUser: User = {
		id: 'cook-rec',
		name: 'Riley',
		email: 'riley@example.test',
		householdId: 'current-home'
	};
	const serverState = createNewUserState();

	// 1. Seed detached household recovery in localStorage before mounting +page.svelte.
	const seedStorage = makeEnumerableStorage();
	writePendingJournal(seedStorage.storage, {
		userId: signedInUser.id,
		householdId: 'previous-home',
		base: createNewUserState(),
		local: createInitialState(),
		etag: '"old-etag"',
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		writerId: 'old-tab',
		writeId: 'old-write-1'
	});
	detachHouseholdStorage(
		seedStorage.storage,
		{ id: signedInUser.id, householdId: 'previous-home' },
		{ now: 1_700_000_000_000 }
	);

	const detachedHarness = await mountBackupPageHarness({
		seedLocalStorage: Object.fromEntries(seedStorage.store.entries()),
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/export') {
				return Response.json({
					exportedAt: '2026-12-06T12:00:00.000Z',
					user: signedInUser,
					state: serverState
				});
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}
	});

	try {
		const { api, localStorage, downloads } = detachedHarness;
		await flushAsync(40);
		assert.equal(api.detachedRecovery, true);
		assert.equal(api.syncReady, true);

		const detachedHtml = renderPageSsr((ssrApi) => {
			ssrApi.user = signedInUser;
			ssrApi.online = true;
			ssrApi.syncReady = true;
			ssrApi.detachedRecovery = api.detachedRecovery;
		});
		assert.doesNotMatch(detachedHtml, /Kitchen saved/);
		assert.match(detachedHtml, /Unsynced data from a previous household is saved on this device\./);
		assert.match(detachedHtml, /Back up my changes<\/button>/);
		assert.match(detachedHtml, /Review recovery data/);
		assert.doesNotMatch(detachedHtml, />Discard recovery data<\/button>/);

		await api.exportKitchen();
		await flushAsync(20);
		assert.equal(downloads.length, 1);
		const downloadedText = (await downloads[0].blob?.text()) ?? '';
		const exportedEnvelope = JSON.parse(downloadedText) as {
			detachedHouseholds?: Array<{ householdId: string }>;
		};
		assert.equal(exportedEnvelope.detachedHouseholds?.[0]?.householdId, 'previous-home');

		api.discardRecovery();
		assert.equal(api.detachedRecovery, false);
		assert.equal(readDetachedHouseholdRecovery(localStorage, signedInUser).length, 0);
	} finally {
		detachedHarness.cleanup();
	}

	// 2. Seed an existing quarantined offline journal key in localStorage before mounting +page.svelte.
	const quarantinedSlot = `flavorithm-quarantined-journal:v1:${encodeURIComponent(signedInUser.id)}:${encodeURIComponent(signedInUser.householdId)}:slot-corrupt`;
	const quarantinedEntry = JSON.stringify({
		key: `flavorithm-pending-journal:v1:${encodeURIComponent(signedInUser.id)}:${encodeURIComponent(signedInUser.householdId)}:corrupt-writer`,
		slot: quarantinedSlot,
		raw: '{corrupt-json'
	});
	const quarantinedHarness = await mountBackupPageHarness({
		seedLocalStorage: {
			[quarantinedSlot]: quarantinedEntry
		},
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}
	});

	try {
		const { api } = quarantinedHarness;
		await flushAsync(40);
		assert.equal(api.quarantinedSync, true);
		assert.equal(api.syncErrors, '');

		const quarantinedHtml = renderPageSsr((ssrApi) => {
			ssrApi.user = signedInUser;
			ssrApi.online = true;
			ssrApi.syncReady = true;
			ssrApi.quarantinedSync = api.quarantinedSync;
			ssrApi.syncErrors = api.syncErrors;
		});
		assert.doesNotMatch(quarantinedHtml, /Kitchen saved/);
		assert.match(quarantinedHtml, /Kitchen storage or sync needs attention\./);
		assert.match(
			quarantinedHtml,
			/A saved offline journal entry could not be read safely and was quarantined\./
		);
		assert.match(quarantinedHtml, /Back up my changes<\/button>/);
	} finally {
		quarantinedHarness.cleanup();
	}
});

test('Settings Your data previews embedded cover counts, uploads covers with 3-way concurrency, and aborts in-flight uploads on Undo', async () => {
	const { default: sharp } = await import('sharp');
	const { createHash } = await import('node:crypto');
	const { clearMemoryCoverCacheForTests, getCachedCoverSync } =
		await import('../src/lib/cover-cache.ts');

	clearMemoryCoverCacheForTests();
	const signedInUser: User = {
		id: 'cook-cover-restore',
		name: 'Jordan',
		email: 'jordan@example.test',
		householdId: 'shared-home-9'
	};
	const serverState = createNewUserState();
	serverState.pantry = [
		{ id: 'existing-item', name: 'Sea salt', quantity: 1, unit: 'jar', category: 'pantry' }
	];

	const coverColors = ['#a14d3a', '#3d6e52', '#4a5d8a', '#9c7a32'];
	const covers: Record<string, string> = {};
	const coverIds: string[] = [];
	for (const color of coverColors) {
		const jpeg = await sharp({
			create: { width: 24, height: 24, channels: 3, background: color }
		})
			.jpeg()
			.toBuffer();
		const id = createHash('sha256').update(jpeg).digest('hex');
		covers[id] = Buffer.from(jpeg).toString('base64');
		coverIds.push(id);
	}

	const backupState = createNewUserState();
	backupState.recipes = coverIds.map((id, index) => ({
		...makeRecipe(`cover-rec-${index + 1}`),
		image: `/api/recipe-covers/${id}`
	}));
	const archiveJson = JSON.stringify({
		exportedAt: '2026-10-31T12:00:00.000Z',
		source: 'account',
		hasPendingChanges: false,
		user: signedInUser,
		state: backupState,
		covers
	});

	// 1. SSR Settings replace confirmation card lists embedded cover photos.
	const previewHtml = renderPageSsr((ssrApi) => {
		ssrApi.user = signedInUser;
		ssrApi.modal = 'settings';
		ssrApi.syncReady = true;
		ssrApi.pendingBackupReplace = {
			filename: 'flavorithm-kitchen.json',
			backup: {
				ok: true,
				format: 'kitchen-archive',
				exportedAt: '2026-10-31T12:00:00.000Z',
				source: 'account',
				hasPendingChanges: false,
				state: backupState,
				covers
			}
		};
		ssrApi.coverRestoreActive = true;
		ssrApi.coverRestoreTotal = 4;
		ssrApi.coverRestoreUploaded = 2;
	});
	assert.match(previewHtml, /4 cover photos/);
	assert.match(previewHtml, /exported Oct 31, 2026/);
	assert.match(previewHtml, /Uploading cover photos \(2 of 4\)/);

	const retryHtml = renderPageSsr((ssrApi) => {
		ssrApi.user = signedInUser;
		ssrApi.kitchen = backupState;
		ssrApi.modal = 'settings';
		ssrApi.syncReady = true;
		ssrApi.coverRestoreActive = false;
		ssrApi.coverRestoreFailedIds = [coverIds[3]];
		ssrApi.coverRestoreFailureReasons = { [coverIds[3]]: 'Temporary server error.' };
		ssrApi.coverRestoreError = 'Temporary server error.';
	});
	assert.match(retryHtml, /1 recipe cover photo could not be synced\./);
	assert.match(retryHtml, /Review cover uploads/);
	assert.doesNotMatch(retryHtml, />Retry covers<\/button>/);

	// 2. Client import uploads with <= 3 concurrent requests, supports retries, and aborts on Undo.
	let activeUploads = 0;
	let maxConcurrentUploads = 0;
	let failLastCoverOnce = true;
	const uploadedHeaders: string[] = [];
	const abortedSignals: boolean[] = [];
	let holdUploads = false;
	const pendingResolvers: Array<() => void> = [];

	const harness = await mountBackupPageHarness({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-cov-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/household') {
				return Response.json({
					household: { id: signedInUser.householdId, name: 'Jordan Kitchen' },
					members: [{ ...signedInUser, role: 'owner' }],
					invites: []
				});
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				return new Response(JSON.stringify({ state: parsed.state }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-cov-2"' }
				});
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				const hdrs = new Headers(init?.headers);
				const coverId = hdrs.get('x-flavorithm-cover-id') ?? '';
				uploadedHeaders.push(coverId);
				activeUploads += 1;
				maxConcurrentUploads = Math.max(maxConcurrentUploads, activeUploads);
				if (holdUploads) {
					await new Promise<void>((resolve, reject) => {
						const onAbort = () => {
							abortedSignals.push(true);
							reject(new DOMException('Aborted', 'AbortError'));
						};
						if (init?.signal?.aborted) {
							onAbort();
							return;
						}
						init?.signal?.addEventListener('abort', onAbort, { once: true });
						pendingResolvers.push(() => {
							init?.signal?.removeEventListener('abort', onAbort);
							resolve();
						});
					}).finally(() => {
						activeUploads -= 1;
					});
				} else {
					await new Promise((resolve) => setTimeout(resolve, 15));
					activeUploads -= 1;
				}
				if (coverId === coverIds[3] && failLastCoverOnce) {
					failLastCoverOnce = false;
					return Response.json({ error: 'Temporary cover error' }, { status: 503 });
				}
				return Response.json({ image: `/api/recipe-covers/${coverId}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}
	});

	try {
		const { api } = harness;
		await flushAsync(40);

		await api.handleMergeBackupInput(makeFileInputEvent('flavorithm-kitchen.json', archiveJson));
		await flushAsync(120);

		// All 4 covers staged in cache immediately, max concurrency bounded to 3, 1 failed for retry.
		for (const id of coverIds) {
			assert.equal(getCachedCoverSync(id), id === coverIds[3] ? covers[id] : null);
		}
		assert.ok(
			maxConcurrentUploads <= 3,
			`expected <= 3 concurrent uploads, got ${maxConcurrentUploads}`
		);
		assert.equal(api.coverRestoreActive, false);
		assert.equal(api.coverRestoreUploaded, 3);
		assert.deepEqual(Array.from(api.coverRestoreFailedIds), [coverIds[3]]);

		// Clicking Retry missing covers uploads the remaining cover.
		api.retryMissingCovers();
		await flushAsync(80);
		assert.equal(api.coverRestoreActive, false);
		assert.deepEqual(Array.from(api.coverRestoreFailedIds), []);
		assert.equal(api.coverRestoreUploaded, 1);
		assert.equal(getCachedCoverSync(coverIds[3]), null);

		// Undo while uploads are in flight aborts active requests cleanly.
		holdUploads = true;
		await api.handleMergeBackupInput(makeFileInputEvent('flavorithm-kitchen.json', archiveJson));
		await flushAsync(30);
		assert.equal(api.coverRestoreActive, true);
		assert.equal(runToastUndo(), true);
		await flushAsync(40);
		assert.equal(api.coverRestoreActive, false);
		assert.equal(api.coverRestoreTotal, 0);
		assert.ok(abortedSignals.length > 0, 'expected in-flight cover uploads to be aborted on Undo');
	} finally {
		for (const release of pendingResolvers) release();
		harness.cleanup();
		clearMemoryCoverCacheForTests();
	}
});

test('importing an archive exported via Back up my changes recovers detachedHouseholds items in Settings Merge backup and supports Undo', async () => {
	const signedInUser: User = {
		id: 'cook-detached-roundtrip',
		name: 'Morgan',
		email: 'morgan@example.test',
		householdId: 'new-home'
	};
	let serverState = createNewUserState();
	const putBodies: AppState[] = [];

	// Seed unsynced edits from a former household into detached recovery storage.
	const formerBase = createNewUserState();
	const formerLocal = createNewUserState();
	formerLocal.recipes = [makeRecipe('former-lasagna', 'Former Household Lasagna')];
	formerLocal.pantry = [
		{ id: 'former-ricotta', name: 'Ricotta', quantity: 2, unit: 'cup', category: 'Dairy & eggs' }
	];
	formerLocal.meals = [
		{
			id: 'former-meal-1',
			date: '2026-12-11',
			slot: 'Dinner',
			recipeId: 'former-lasagna',
			servings: 4
		}
	];
	formerLocal.shopping = [
		{ id: 'former-shop-1', name: 'Basil', quantity: 1, unit: 'bunch', checked: false }
	];

	const seedStorage = makeEnumerableStorage();
	writePendingJournal(seedStorage.storage, {
		userId: signedInUser.id,
		householdId: 'former-home',
		base: formerBase,
		local: formerLocal,
		etag: '"former-etag"',
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		writerId: 'former-tab',
		writeId: 'former-write-1'
	});
	detachHouseholdStorage(
		seedStorage.storage,
		{ id: signedInUser.id, householdId: 'former-home' },
		{ now: 1_700_000_000_000 }
	);

	const harness = await mountBackupPageHarness({
		seedLocalStorage: Object.fromEntries(seedStorage.store.entries()),
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/export') {
				return Response.json({
					exportedAt: '2026-12-07T12:00:00.000Z',
					user: signedInUser,
					state: serverState
				});
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				putBodies.push(parsed.state);
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: `"etag-${putBodies.length + 1}"` }
				});
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}
	});

	try {
		const { api, downloads } = harness;
		await flushAsync(40);
		assert.equal(api.detachedRecovery, true);

		// 1. Export via Back up my changes, then discard local recovery data.
		await api.exportKitchen();
		await flushAsync(20);
		assert.equal(downloads.length, 1);
		const exportedJson = (await downloads[0].blob?.text()) ?? '';
		api.discardRecovery();
		assert.equal(api.detachedRecovery, false);

		// 2. Import flavorithm-kitchen.json via Settings Merge backup.
		await api.handleMergeBackupInput(makeFileInputEvent('flavorithm-kitchen.json', exportedJson));
		await flushAsync(40);

		assert.equal(api.backupImportError, '');
		assert.match(
			api.backupImportNotice,
			/Recovered 1 recipe, 1 pantry item, 1 planned meal, and 1 shopping item from detached household data\./
		);
		assert.equal(
			api.kitchen.recipes.some((r) => r.id === 'former-lasagna'),
			true
		);
		assert.equal(
			api.kitchen.pantry.some((p) => p.id === 'former-ricotta' && p.quantity === 2),
			true
		);
		assert.equal(
			api.kitchen.meals.some((m) => m.id === 'former-meal-1'),
			true
		);
		assert.equal(
			api.kitchen.shopping.some((s) => s.id === 'former-shop-1'),
			true
		);

		// 3. Undo cleanly reverts the recovered detached items via mergeKitchenUndo.
		assert.equal(runToastUndo(), true);
		await flushAsync(40);
		assert.equal(
			api.kitchen.recipes.some((r) => r.id === 'former-lasagna'),
			false
		);
		assert.equal(
			api.kitchen.pantry.some((p) => p.id === 'former-ricotta'),
			false
		);
		assert.equal(
			api.kitchen.meals.some((m) => m.id === 'former-meal-1'),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((s) => s.id === 'former-shop-1'),
			false
		);
	} finally {
		harness.cleanup();
	}
});

test('offline backup import persists durable cover queue across reload, hydrates SyncStatus without flashing Kitchen saved, and drains automatically on reconnect', async () => {
	const { clearMemoryCoverCacheForTests, putCachedCovers } =
		await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();
	const signedInUser: User = {
		id: 'cook-offline-cover',
		name: 'Casey',
		email: 'casey@example.test',
		householdId: 'home-offline-cover'
	};
	const coverIds = ['11'.repeat(32), '22'.repeat(32)];
	const sampleJpegBase64 = Buffer.from([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9
	]).toString('base64');
	const covers: Record<string, string> = {
		[coverIds[0]]: sampleJpegBase64,
		[coverIds[1]]: sampleJpegBase64
	};
	let serverState = createNewUserState();
	const backupState = createNewUserState();
	backupState.recipes = coverIds.map((id, idx) => ({
		...makeRecipe(`offline-cov-${idx}`, `Offline Cover Dish ${idx}`),
		image: `/api/recipe-covers/${id}`
	}));
	const archiveJson = JSON.stringify({
		exportedAt: '2026-12-01T12:00:00.000Z',
		source: 'account',
		hasPendingChanges: false,
		user: signedInUser,
		state: backupState,
		covers
	});

	// 1. Mount online, then go offline and import backup with embedded covers.
	const firstHarness = await mountBackupPageHarness({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-off-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch while offline: ${method} ${url}`);
		}
	});

	let persistedStorage: Record<string, string> = {};
	try {
		await flushAsync(40);
		firstHarness.navigatorStub.onLine = false;
		firstHarness.api.online = false;

		await firstHarness.api.handleMergeBackupInput(
			makeFileInputEvent('flavorithm-kitchen.json', archiveJson)
		);
		await flushAsync(40);

		const queueAfterOfflineImport = readCoverUploadQueue(firstHarness.localStorage, signedInUser);
		assert.deepEqual(queueAfterOfflineImport.ids, coverIds);
		assert.deepEqual(Array.from(firstHarness.api.coverPendingIds), coverIds);
		assert.equal(firstHarness.api.coverRestoreActive, false);
		persistedStorage = Object.fromEntries(firstHarness.localStore.entries());
	} finally {
		firstHarness.cleanup();
	}

	// 2. Verify SyncStatus SSR never displays "Kitchen saved" while covers are pending offline,
	//    uploading, or failed, and renders progress + Retry covers.
	const offlineSyncHtml = renderPageSsr((ssrApi) => {
		ssrApi.user = signedInUser;
		ssrApi.online = false;
		ssrApi.syncReady = true;
		ssrApi.coverPendingIds = [...coverIds];
	});
	assert.doesNotMatch(offlineSyncHtml, /Kitchen saved/);
	assert.match(offlineSyncHtml, /2 cover photos pending on this device/);

	const uploadingSyncHtml = renderPageSsr((ssrApi) => {
		ssrApi.user = signedInUser;
		ssrApi.online = true;
		ssrApi.syncReady = true;
		ssrApi.coverPendingIds = [...coverIds];
		ssrApi.coverRestoreActive = true;
		ssrApi.coverRestoreUploaded = 1;
		ssrApi.coverRestoreTotal = 2;
	});
	assert.doesNotMatch(uploadingSyncHtml, /Kitchen saved/);
	assert.match(uploadingSyncHtml, /Uploading cover photos \(1 of 2\)/);

	const failedSyncHtml = renderPageSsr(
		(ssrApi) => {
			ssrApi.user = signedInUser;
			ssrApi.kitchen = backupState;
			ssrApi.online = true;
			ssrApi.syncReady = true;
			ssrApi.coverPendingIds = [coverIds[1]];
			ssrApi.coverRestoreFailedIds = [coverIds[1]];
			ssrApi.coverRestoreFailureReasons = { [coverIds[1]]: 'Temporary server error.' };
			ssrApi.coverRestoreError = 'Temporary server error.';
		},
		{ openCoverReview: true }
	);
	assert.doesNotMatch(failedSyncHtml, /Kitchen saved/);
	assert.match(failedSyncHtml, /1 recipe cover photo could not be synced\./);
	assert.match(failedSyncHtml, /Review cover uploads/);
	assert.match(failedSyncHtml, /Retry covers/);

	// 3. Reload page while still offline, verify durable queue hydrates synchronously,
	//    then go online and reconnect to drain all queued covers automatically.
	await putCachedCovers(covers, { persist: true });
	const uploadedIds: string[] = [];
	let reloadedOnline = false;
	const reloadedHarness = await mountBackupPageHarness({
		seedLocalStorage: persistedStorage,
		initialOnline: false,
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (!reloadedOnline) {
				throw new TypeError('Failed to fetch');
			}
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-off-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: '"etag-off-1"' } }
				);
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-off-2"' }
				});
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				const coverId = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
				uploadedIds.push(coverId);
				return Response.json({ image: `/api/recipe-covers/${coverId}` });
			}
			if (url === '/api/recipe-covers/missing' && method === 'POST') {
				return Response.json({ missing: coverIds });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch on reload: ${method} ${url}`);
		}
	});

	try {
		await flushAsync(40);
		assert.deepEqual(Array.from(reloadedHarness.api.coverPendingIds), coverIds);
		assert.equal(uploadedIds.length, 0);

		reloadedHarness.navigatorStub.onLine = true;
		reloadedOnline = true;
		reloadedHarness.api.online = true;
		await reloadedHarness.api.reconnectKitchen();
		await flushAsync(100);

		assert.deepEqual([...uploadedIds].sort(), [...coverIds].sort());
		assert.deepEqual(Array.from(reloadedHarness.api.coverPendingIds), []);
		assert.deepEqual(Array.from(reloadedHarness.api.coverRestoreFailedIds), []);
		assert.equal(
			reloadedHarness.localStorage.getItem(coverUploadQueueStorageKey(signedInUser)),
			null
		);
	} finally {
		reloadedHarness.cleanup();
		clearMemoryCoverCacheForTests();
	}
});

test('guest-to-account promotion enqueues covers durably, retains failed cover across reload, and retries via Retry covers', async () => {
	const { clearMemoryCoverCacheForTests, getCachedCoverSync } =
		await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();
	const coverId = '33'.repeat(32);
	const sampleJpegBase64 = Buffer.from([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9
	]).toString('base64');
	const guestKitchen = createInitialState();
	guestKitchen.recipes = [
		{
			...makeRecipe('guest-promoted', 'Guest Promoted Tart'),
			image: `/api/recipe-covers/${coverId}`
		}
	];
	const archiveJson = JSON.stringify({
		exportedAt: '2026-12-01T12:00:00.000Z',
		source: 'guest',
		hasPendingChanges: false,
		state: guestKitchen,
		covers: { [coverId]: sampleJpegBase64 }
	});
	const promotedUser: User = {
		id: 'cook-guest-promo',
		name: 'Taylor',
		email: 'taylor@example.test',
		householdId: 'home-guest-promo'
	};
	let serverState = createNewUserState();
	let failCoverUpload = true;
	const uploadAttempts: string[] = [];

	const harness = await mountBackupPageHarness({
		seedLocalStorage: {
			'flavorithm-started': 'yes',
			'flavorithm-guest-kitchen': JSON.stringify(guestKitchen)
		},
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth') && method === 'GET') {
				return Response.json({
					user: null,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/auth' && method === 'POST') {
				return Response.json({ user: promotedUser });
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: promotedUser.id,
						householdId: promotedUser.householdId
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json', etag: '"etag-promo-0"' }
					}
				);
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-promo-1"' }
				});
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				const cid = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
				uploadAttempts.push(cid);
				if (failCoverUpload) {
					return Response.json({ error: 'Cover storage busy' }, { status: 503 });
				}
				return Response.json({ image: `/api/recipe-covers/${cid}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch during promotion: ${method} ${url}`);
		}
	});

	let persistedAfterFailure: Record<string, string> = {};
	try {
		await flushAsync(40);
		await harness.api.handleMergeBackupInput(
			makeFileInputEvent('flavorithm-kitchen.json', archiveJson)
		);
		await flushAsync(40);
		assert.equal(getCachedCoverSync(coverId), sampleJpegBase64);
		harness.api.authMode = 'register';
		harness.api.name = 'Taylor';
		harness.api.email = 'taylor@example.test';
		harness.api.password = 'secret-passphrase-123';
		await harness.api.authenticate();
		await flushAsync(100);
		assert.deepEqual(uploadAttempts, [coverId]);
		assert.deepEqual(Array.from(harness.api.coverPendingIds), [coverId]);
		assert.deepEqual(Array.from(harness.api.coverRestoreFailedIds), [coverId]);
		assert.match(harness.api.coverRestoreError, /Cover storage busy/);
		persistedAfterFailure = Object.fromEntries(harness.localStore.entries());
	} finally {
		harness.cleanup();
	}

	// Reload while server still returns 503 once, verify failed ID survives reload, then click Retry covers to succeed.
	let allowSuccess = false;
	const retryHarness = await mountBackupPageHarness({
		seedLocalStorage: persistedAfterFailure,
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: promotedUser,
					state: serverState,
					etag: '"etag-promo-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				const cid = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
				if (!allowSuccess) {
					return Response.json({ error: 'Still busy' }, { status: 503 });
				}
				return Response.json({ image: `/api/recipe-covers/${cid}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch on retry reload: ${method} ${url}`);
		}
	});

	try {
		await flushAsync(100);
		assert.deepEqual(Array.from(retryHarness.api.coverPendingIds), [coverId]);
		assert.deepEqual(Array.from(retryHarness.api.coverRestoreFailedIds), [coverId]);

		allowSuccess = true;
		retryHarness.api.retryMissingCovers();
		await flushAsync(100);

		assert.deepEqual(Array.from(retryHarness.api.coverPendingIds), []);
		assert.deepEqual(Array.from(retryHarness.api.coverRestoreFailedIds), []);
		assert.equal(retryHarness.localStorage.getItem(coverUploadQueueStorageKey(promotedUser)), null);
	} finally {
		retryHarness.cleanup();
		clearMemoryCoverCacheForTests();
	}
});

test('409 identity mismatch during uploadStagedCovers clears the departing household queue and cover cache', async () => {
	const { clearMemoryCoverCacheForTests } = await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();
	const signedInUser: User = {
		id: 'cook-409-covers',
		name: 'Devon',
		email: 'devon@example.test',
		householdId: 'home-409-a'
	};
	const coverIds = ['44'.repeat(32), '55'.repeat(32), '66'.repeat(32), '77'.repeat(32)];
	const sampleJpegBase64 = Buffer.from([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9
	]).toString('base64');
	const covers = Object.fromEntries(coverIds.map((id) => [id, sampleJpegBase64]));
	const backupState = createNewUserState();
	backupState.recipes = coverIds.map((id, idx) => ({
		...makeRecipe(`cov-409-${idx}`, `Mismatch Dish ${idx}`),
		image: `/api/recipe-covers/${id}`
	}));
	const archiveJson = JSON.stringify({
		exportedAt: '2026-12-01T12:00:00.000Z',
		source: 'account',
		hasPendingChanges: false,
		user: signedInUser,
		state: backupState,
		covers
	});

	let serverState = createNewUserState();
	const pendingResolvers: Array<() => void> = [];
	const harness = await mountBackupPageHarness({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-409-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-409-2"' }
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: '"etag-409-2"' } }
				);
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				const coverId = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
				if (coverId === coverIds[0]) {
					return Response.json(
						{ code: 'identity_mismatch', error: 'Your household changed in another tab.' },
						{ status: 409 }
					);
				}
				// Keep concurrent workers in-flight until aborted by the 409 handler.
				await new Promise<void>((_, reject) => {
					const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
					if (init?.signal?.aborted) {
						onAbort();
						return;
					}
					init?.signal?.addEventListener('abort', onAbort, { once: true });
					pendingResolvers.push(() => {
						init?.signal?.removeEventListener('abort', onAbort);
						reject(new DOMException('Aborted', 'AbortError'));
					});
				});
				return Response.json({ image: `/api/recipe-covers/${coverId}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch in 409 test: ${method} ${url}`);
		}
	});

	try {
		await flushAsync(40);
		await harness.api.handleMergeBackupInput(
			makeFileInputEvent('flavorithm-kitchen.json', archiveJson)
		);
		await flushAsync(100);

		const retained = readCoverUploadQueue(harness.localStorage, signedInUser);
		assert.deepEqual(retained.ids, []);
		assert.deepEqual(retained.failedIds, []);
		assert.equal(harness.localStorage.getItem(coverUploadQueueStorageKey(signedInUser)), null);
	} finally {
		harness.cleanup();
		for (const release of pendingResolvers) release();
		clearMemoryCoverCacheForTests();
	}
});

test('clearManagedIdentity aborts in-flight cover uploads, purgeHouseholdStorage deletes cover queue, and Undo removes unreferenced covers', async () => {
	const {
		clearMemoryCachedCovers,
		clearMemoryCoverCacheForTests,
		getCachedCover,
		putCachedCovers
	} = await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();
	const signedInUser: User = {
		id: 'cook-cleanup-covers',
		name: 'Avery',
		email: 'avery@example.test',
		householdId: 'home-cleanup'
	};
	const existingCoverId = '88'.repeat(32);
	const importedCoverId = '99'.repeat(32);
	const sampleJpegBase64 = Buffer.from([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9
	]).toString('base64');

	// 1. purgeHouseholdStorage removes the household cover queue key.
	const { storage: purgeStore } = makeEnumerableStorage();
	enqueueCoverUploadIds(purgeStore, signedInUser, [existingCoverId, importedCoverId]);
	assert.ok(purgeStore.getItem(coverUploadQueueStorageKey(signedInUser)));
	purgeHouseholdStorage(purgeStore, signedInUser);
	assert.equal(purgeStore.getItem(coverUploadQueueStorageKey(signedInUser)), null);

	// 2. Undo removes unreferenced cover IDs while retaining previously queued referenced cover IDs,
	//    and clearManagedIdentity aborts in-flight uploads cleanly.
	let serverState = createNewUserState();
	serverState.recipes = [
		{
			...makeRecipe('existing-rec', 'Existing Dish'),
			image: `/api/recipe-covers/${existingCoverId}`
		}
	];
	const backupState = createNewUserState();
	backupState.recipes = [
		{
			...makeRecipe('imported-rec', 'Imported Dish'),
			image: `/api/recipe-covers/${importedCoverId}`
		}
	];
	const archiveJson = JSON.stringify({
		exportedAt: '2026-12-01T12:00:00.000Z',
		source: 'account',
		hasPendingChanges: false,
		user: signedInUser,
		state: backupState,
		covers: { [importedCoverId]: sampleJpegBase64 }
	});

	const abortedSignals: boolean[] = [];
	const harness = await mountBackupPageHarness({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-clean-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-clean-2"' }
				});
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				await new Promise<void>((_, reject) => {
					const onAbort = () => {
						abortedSignals.push(true);
						reject(new DOMException('Aborted', 'AbortError'));
					};
					if (init?.signal?.aborted) {
						onAbort();
						return;
					}
					init?.signal?.addEventListener('abort', onAbort, { once: true });
				});
				return Response.json({ image: `/api/recipe-covers/${importedCoverId}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch in cleanup test: ${method} ${url}`);
		}
	});

	try {
		await flushAsync(40);
		// Seed a previously queued cover offline, then import another offline and Undo.
		harness.navigatorStub.onLine = false;
		harness.api.online = false;
		enqueueCoverUploadIds(harness.localStorage, signedInUser, [existingCoverId]);

		await harness.api.handleMergeBackupInput(
			makeFileInputEvent('flavorithm-kitchen.json', archiveJson)
		);
		await flushAsync(20);
		assert.deepEqual(readCoverUploadQueue(harness.localStorage, signedInUser).ids, [
			existingCoverId,
			importedCoverId
		]);

		assert.equal(runToastUndo(), true);
		await flushAsync(20);
		assert.deepEqual(readCoverUploadQueue(harness.localStorage, signedInUser).ids, [
			existingCoverId
		]);
		await putCachedCovers({ [existingCoverId]: sampleJpegBase64 }, { persist: true });
		harness.api.recipeToDeleteId = 'existing-rec';
		harness.api.confirmDeleteRecipe();
		await flushAsync(20);
		assert.deepEqual(readCoverUploadQueue(harness.localStorage, signedInUser).ids, []);
		assert.equal(harness.localStorage.getItem(coverUploadQueueStorageKey(signedInUser)), null);
		clearMemoryCachedCovers();
		assert.equal(await getCachedCover(existingCoverId), null);

		// Go online, start an in-flight upload, and verify clearManagedIdentity aborts it.
		harness.navigatorStub.onLine = true;
		harness.api.online = true;
		await harness.api.handleMergeBackupInput(
			makeFileInputEvent('flavorithm-kitchen.json', archiveJson)
		);
		await flushAsync(30);
		assert.equal(harness.api.coverRestoreActive, true);

		harness.api.clearManagedIdentity();
		await flushAsync(30);
		assert.equal(harness.api.coverRestoreActive, false);
		assert.ok(
			abortedSignals.length > 0,
			'expected clearManagedIdentity to abort active cover upload'
		);
	} finally {
		harness.cleanup();
		clearMemoryCoverCacheForTests();
	}
});

test('missing IndexedDB cover bytes surface a clear error, avoid infinite reconnect loops, and allow dismissal', async () => {
	const { clearMemoryCoverCacheForTests } = await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();
	const signedInUser: User = {
		id: 'cook-missing-idb',
		name: 'Riley',
		email: 'riley@example.test',
		householdId: 'home-missing-idb'
	};
	const missingCoverId = 'aa'.repeat(32);
	const serverState = createNewUserState();
	serverState.recipes = [
		{
			...makeRecipe('missing-rec', 'Missing Cover Dish'),
			image: `/api/recipe-covers/${missingCoverId}`
		}
	];
	const { store: seedStore, storage: seedStorage } = makeEnumerableStorage();
	enqueueCoverUploadIds(seedStorage, signedInUser, [missingCoverId]);

	let uploadCalls = 0;
	const harness = await mountBackupPageHarness({
		seedLocalStorage: Object.fromEntries(seedStore.entries()),
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-miss-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: '"etag-miss-1"' } }
				);
			}
			if (url === '/api/recipe-covers/missing' && method === 'POST') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { ids: string[] };
				return Response.json({ missing: parsed.ids });
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				uploadCalls += 1;
				return Response.json({ image: `/api/recipe-covers/${missingCoverId}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch in missing-bytes test: ${method} ${url}`);
		}
	});

	try {
		await flushAsync(80);
		assert.equal(uploadCalls, 0);
		assert.deepEqual(Array.from(harness.api.coverRestoreMissingIds), [missingCoverId]);
		assert.match(harness.api.coverRestoreError, /not available on this device/);

		// Reconnecting again must not infinite-loop on missing bytes.
		await harness.api.reconnectKitchen();
		await flushAsync(50);
		assert.equal(harness.api.coverRestoreActive, false);
		assert.deepEqual(Array.from(harness.api.coverRestoreMissingIds), [missingCoverId]);

		// Dismissing clears the missing cover from the durable queue.
		harness.api.dismissMissingCovers();
		assert.deepEqual(Array.from(harness.api.coverPendingIds), []);
		assert.deepEqual(Array.from(harness.api.coverRestoreMissingIds), []);
		assert.equal(harness.localStorage.getItem(coverUploadQueueStorageKey(signedInUser)), null);
	} finally {
		harness.cleanup();
		clearMemoryCoverCacheForTests();
	}
});

test('cover-cache pruneOverflow protects queued cover IDs from LRU eviction above 50 MB', async () => {
	const { clearMemoryCoverCacheForTests, getCachedCover, putCachedCovers } =
		await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();

	const protectedId = 'bb'.repeat(32);
	const evictableId = 'cc'.repeat(32);
	const newestId = 'dd'.repeat(32);
	const sampleJpegBase64 = Buffer.from([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9
	]).toString('base64');

	// Minimal in-memory IndexedDB mock with oversized byteLength records to trigger pruneOverflow.
	const records = new Map<
		string,
		{ id: string; base64: string; byteLength: number; updatedAt: number }
	>([
		[
			protectedId,
			{ id: protectedId, base64: sampleJpegBase64, byteLength: 30_000_000, updatedAt: 100 }
		],
		[
			evictableId,
			{ id: evictableId, base64: sampleJpegBase64, byteLength: 30_000_000, updatedAt: 200 }
		]
	]);

	const makeRequest = <T>(result: T) => {
		const req: Record<string, unknown> = { result };
		queueMicrotask(() => {
			if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
		});
		return req as unknown as IDBRequest<T>;
	};
	const fakeDb = {
		objectStoreNames: { contains: () => true },
		transaction: () => {
			const tx: Record<string, unknown> = {
				objectStore: () => ({
					getAll: () => makeRequest(Array.from(records.values())),
					get: (id: string) => makeRequest(records.get(id)),
					put: (rec: { id: string; base64: string; byteLength: number; updatedAt: number }) => {
						records.set(rec.id, rec);
						return makeRequest(rec.id);
					},
					delete: (id: string) => {
						records.delete(id);
						return makeRequest(undefined);
					}
				})
			};
			queueMicrotask(() => {
				if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
			});
			return tx as unknown as IDBTransaction;
		}
	};
	const fakeIdb = {
		open: () => makeRequest(fakeDb)
	};

	const { storage: testLocalStorage } = makeEnumerableStorage();
	enqueueCoverUploadIds(testLocalStorage, { id: 'cook-lru', householdId: 'home-lru' }, [
		protectedId
	]);

	const previousIdb = (globalThis as Record<string, unknown>).indexedDB;
	const previousLocalStorage = (globalThis as Record<string, unknown>).localStorage;
	(globalThis as Record<string, unknown>).indexedDB = fakeIdb;
	(globalThis as Record<string, unknown>).localStorage = testLocalStorage;

	try {
		await putCachedCovers({ [newestId]: sampleJpegBase64 }, { persist: true });
		await flushAsync(20);
		assert.equal(
			records.has(protectedId),
			true,
			'queued cover must be protected from LRU eviction'
		);
		assert.equal(records.has(evictableId), false, 'unprotected older cover should be evicted');
		assert.equal(await getCachedCover(protectedId), sampleJpegBase64);
	} finally {
		if (previousIdb === undefined) delete (globalThis as Record<string, unknown>).indexedDB;
		else (globalThis as Record<string, unknown>).indexedDB = previousIdb;
		if (previousLocalStorage === undefined) {
			delete (globalThis as Record<string, unknown>).localStorage;
		} else {
			(globalThis as Record<string, unknown>).localStorage = previousLocalStorage;
		}
		clearMemoryCoverCacheForTests();
	}
});
test('discardRecovery supports toast Undo restoration, invalidates on account change, and Settings replace confirmation separates primary and detached counts', async () => {
	const signedInUser: User = {
		id: 'u-undo-recovery',
		name: 'Riley',
		email: 'riley@example.com',
		householdId: 'current-undo-home',
		householdName: 'Current Undo Home'
	};
	const formerHomeUser: User = {
		...signedInUser,
		householdId: 'former-undo-home'
	};
	const formerState = createNewUserState();
	formerState.recipes.push({
		...formerState.recipes[0],
		id: 'undo-former-recipe',
		title: 'Undo Former Stew'
	});
	const seededStorage = makeEnumerableStorage().storage;
	detachHouseholdStorage(seededStorage, formerHomeUser, {
		now: 1_760_000_000_000,
		baseline: { state: createNewUserState(), etag: '"etag-former-undo"' },
		memoryRecords: [
			{
				writerId: 'writer-undo',
				pending: {
					userId: formerHomeUser.id,
					householdId: formerHomeUser.householdId,
					base: createNewUserState(),
					local: formerState,
					etag: '"etag-former-undo"',
					updatedAt: 1_760_000_000_000
				},
				keys: []
			}
		]
	});
	const seedLocalStorage: Record<string, string> = {};
	for (let i = 0; i < (seededStorage.length ?? 0); i += 1) {
		const k = seededStorage.key?.(i);
		if (k) {
			const v = seededStorage.getItem(k);
			if (v !== null) seedLocalStorage[k] = v;
		}
	}

	const harness = await mountBackupPageHarness({
		seedLocalStorage,
		fetchImpl: async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.startsWith('/api/auth')) {
				return Response.json({ user: signedInUser, authMode: 'local' });
			}
			if (url.startsWith('/api/state')) {
				return new Response(JSON.stringify({ state: createNewUserState() }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-1"' }
				});
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}
	});

	try {
		const { api, localStorage } = harness;
		await flushAsync(40);
		assert.equal(api.detachedRecovery, true);
		assert.equal(readDetachedHouseholdRecovery(localStorage, signedInUser).length, 1);

		// 1. Discard clears storage and detachedRecovery, and Undo restores them cleanly.
		api.discardRecovery();
		assert.equal(api.detachedRecovery, false);
		assert.equal(readDetachedHouseholdRecovery(localStorage, signedInUser).length, 0);
		assert.equal(statusStore.state.toast?.message, 'Previous household recovery data discarded.');
		assert.equal(typeof statusStore.state.toast?.undo, 'function');

		assert.equal(runToastUndo(), true);
		await flushAsync(20);
		assert.equal(api.detachedRecovery, true);
		const restoredEntries = readDetachedHouseholdRecovery(localStorage, signedInUser);
		assert.equal(restoredEntries.length, 1);
		assert.equal(restoredEntries[0]?.householdId, 'former-undo-home');
		assert.equal(statusStore.state.toast?.message, 'Previous household recovery data restored.');

		// 2. Switching user invalidates any pending discard undo callback so stale data cannot be restored.
		api.discardRecovery();
		assert.equal(api.detachedRecovery, false);
		const staleUndo = statusStore.state.toast?.undo;
		assert.equal(typeof staleUndo, 'function');
		api.user = {
			...signedInUser,
			id: 'other-user-id',
			email: 'other@example.com',
			householdId: 'other-home'
		};
		await flushAsync(20);
		staleUndo?.();
		assert.equal(readDetachedHouseholdRecovery(localStorage, signedInUser).length, 0);
		assert.equal(readDetachedHouseholdRecovery(localStorage, { id: 'other-user-id' }).length, 0);

		// 3. Settings replace confirmation banner renders separate primary and detached preview rows.
		const replaceConfirmHtml = renderPageSsr((ssrApi) => {
			ssrApi.user = signedInUser;
			ssrApi.modal = 'settings';
			ssrApi.pendingBackupReplace = {
				filename: 'flavorithm-kitchen.json',
				backup: {
					ok: true,
					format: 'kitchen-archive',
					source: 'account',
					hasPendingChanges: true,
					exportedAt: '2026-12-07T00:00:00.000Z',
					state: createNewUserState(),
					detachedHouseholds: restoredEntries
				}
			};
		});
		assert.match(replaceConfirmHtml, /class="backup-replace-summary\b/);
		assert.match(replaceConfirmHtml, /Archive contents:/);
		assert.match(replaceConfirmHtml, /class="backup-replace-warning\b[^>]*>[\s\S]*saved\s+menus/);
		assert.match(replaceConfirmHtml, /class="backup-replace-detached\b/);
		assert.match(
			replaceConfirmHtml,
			/Also folds in 1 recipe from previous household recovery data\./
		);
	} finally {
		harness.cleanup();
	}
});
test('offline backup import reconciles missing covers via POST /api/recipe-covers/missing on reconnect, surfaces failed uploads in coverSyncIssues, and avoids retrying unavailable covers', async () => {
	const { createHash } = await import('node:crypto');
	const sharp = (await import('sharp')).default;
	const { clearMemoryCoverCacheForTests } = await import('../src/lib/cover-cache.ts');
	clearMemoryCoverCacheForTests();

	const signedInUser: User = {
		id: 'u-reconcile',
		name: 'Sam',
		email: 'sam@example.com',
		householdId: 'hh-reconcile'
	};
	const jpegA = await sharp({
		create: { width: 16, height: 16, channels: 3, background: '#3a5a40' }
	})
		.jpeg()
		.toBuffer();
	const jpegB = await sharp({
		create: { width: 16, height: 16, channels: 3, background: '#bc4749' }
	})
		.jpeg()
		.toBuffer();
	const coverIdA = createHash('sha256').update(jpegA).digest('hex');
	const coverIdB = createHash('sha256').update(jpegB).digest('hex');
	const missingLocalId = 'f'.repeat(64);

	const backupState = createNewUserState();
	backupState.recipes.push(
		{
			...makeRecipe('rec-reconcile-a', 'Basil Pesto Pasta'),
			image: `/api/recipe-covers/${coverIdA}`
		},
		{
			...makeRecipe('rec-reconcile-b', 'Roasted Tomato Soup'),
			image: `/api/recipe-covers/${coverIdB}`
		},
		{
			...makeRecipe('rec-missing-local', 'Missing Device Photo Cake'),
			image: `/api/recipe-covers/${missingLocalId}`
		}
	);

	const archiveJson = JSON.stringify({
		exportedAt: '2026-12-07T00:00:00.000Z',
		source: 'offline',
		hasPendingChanges: false,
		user: signedInUser,
		state: backupState,
		covers: {
			[coverIdA]: jpegA.toString('base64'),
			[coverIdB]: jpegB.toString('base64')
		}
	});

	let serverState = createNewUserState();
	const serverCovers = new Set<string>();
	let manifestCalls = 0;
	let failBOuce = true;

	const harness = await mountBackupPageHarness({
		fetchImpl: async (input, init) => {
			const url = typeof input === 'string' ? input : input.toString();
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth')) {
				return Response.json({
					user: signedInUser,
					state: serverState,
					etag: '"etag-rec-1"',
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-rec-1"' }
				});
			}
			if (url === '/api/state' && method === 'PUT') {
				const parsed = JSON.parse(String(init?.body || '{}')) as { state: AppState };
				serverState = parsed.state;
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-rec-2"' }
				});
			}
			if (url === '/api/recipe-covers/missing' && method === 'POST') {
				manifestCalls += 1;
				const parsed = JSON.parse(String(init?.body || '{}')) as { ids: string[] };
				const missing = parsed.ids.filter((id) => !serverCovers.has(id));
				return Response.json({ missing });
			}
			if (url === '/api/recipe-covers' && method === 'POST') {
				const hdrs = new Headers(init?.headers);
				const coverId = hdrs.get('x-flavorithm-cover-id') ?? '';
				if (coverId === coverIdB && failBOuce) {
					failBOuce = false;
					return Response.json(
						{ error: 'This household has reached its cover photo storage limit.' },
						{ status: 413 }
					);
				}
				serverCovers.add(coverId);
				return Response.json({ image: `/api/recipe-covers/${coverId}` });
			}
			if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
				return Response.json({ connected: false, accounts: [], providers: [] });
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}
	});

	try {
		const { api } = harness;
		await flushAsync(40);

		// 1. Go offline and import backup: no cover uploads or manifest calls while offline.
		api.online = false;
		await api.handleMergeBackupInput(makeFileInputEvent('flavorithm-kitchen.json', archiveJson));
		await flushAsync(40);
		assert.equal(manifestCalls, 0);
		assert.equal(serverCovers.size, 0);

		// 2. Reconnect online: manifest check runs, uploads coverIdA, records coverIdB failure and missingLocalId unavailable.
		api.online = true;
		await api.reconnectKitchen();
		await flushAsync(80);
		assert.ok(manifestCalls >= 1);
		assert.equal(serverCovers.has(coverIdA), true);
		assert.equal(serverCovers.has(coverIdB), false);

		const issuesAfterReconnect = api.coverSyncIssues;
		const failedIssue = issuesAfterReconnect.find(
			(i: { coverId: string }) => i.coverId === coverIdB
		);
		const missingLocalIssue = issuesAfterReconnect.find(
			(i: { coverId: string }) => i.coverId === missingLocalId
		);
		assert.ok(failedIssue);
		assert.deepEqual(failedIssue.recipeTitles, ['Roasted Tomato Soup']);
		assert.equal(failedIssue.reason, 'This household has reached its cover photo storage limit.');
		assert.equal(failedIssue.retryable, true);
		assert.ok(missingLocalIssue);
		assert.deepEqual(missingLocalIssue.recipeTitles, ['Missing Device Photo Cake']);
		assert.equal(missingLocalIssue.retryable, false);

		// 3. A subsequent non-forced revalidateKitchen poll retries the transient failed cover (coverIdB)
		//    without re-checking verified or unavailable covers, and recovers it cleanly.
		const manifestCallsBeforeRetryPoll = manifestCalls;
		await api.revalidateKitchen();
		await flushAsync(60);
		assert.equal(manifestCalls, manifestCallsBeforeRetryPoll + 1);
		assert.equal(serverCovers.has(coverIdB), true);
		assert.equal(
			api.coverSyncIssues.some((i: { coverId: string }) => i.coverId === coverIdB),
			false
		);

		// 4. Once coverIdB is verified, repeated non-forced revalidateKitchen polls do NOT trigger
		//    redundant manifest checks for verified or unavailable covers.
		const manifestCallsAfterRecovery = manifestCalls;
		await api.revalidateKitchen();
		await flushAsync(40);
		assert.equal(manifestCalls, manifestCallsAfterRecovery);
	} finally {
		harness.cleanup();
		clearMemoryCoverCacheForTests();
	}
});

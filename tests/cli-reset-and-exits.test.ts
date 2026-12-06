import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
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
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import { RESET_TOKEN_SESSION_KEY } from '../src/lib/client-workflows.ts';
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
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as modalPreloaderMod from '../src/lib/modal-preloader.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import * as voiceControllerMod from '../src/lib/voice-controller.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as Record<string, any>;
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, any>;

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

function makeEnumerableStorage() {
	const store = new Map<string, string>();
	return new Proxy(store, {
		get(target, prop) {
			if (prop === 'length') return target.size;
			if (prop === 'key') return (index: number) => [...target.keys()][index] ?? null;
			if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
			if (prop === 'setItem')
				return (key: string, value: string) => void target.set(key, String(value));
			if (prop === 'removeItem') return (key: string) => void target.delete(key);
			if (prop === 'clear') return () => target.clear();
			if (prop === 'valuesMap') return target;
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
	}) as unknown as Storage & { valuesMap: Map<string, string> };
}

function injectScriptHook(svelteSource: string, hookCode: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts">');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script>');
	return svelteSource.slice(0, instanceEnd) + `\n${hookCode}\n` + svelteSource.slice(instanceEnd);
}

const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
const pageHookCode = `
	(globalThis as any).__onPageTestInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get authMode() { return authMode; },
		set authMode(value: string) { authMode = value; },
		get email() { return email; },
		set email(value: string) { email = value; },
		get password() { return password; },
		set password(value: string) { password = value; },
		get resetToken() { return resetToken; },
		set resetToken(value: string) { resetToken = value; },
		get cliRecoverCopied() { return cliRecoverCopied; },
		set cliRecoverCopied(value: boolean) { cliRecoverCopied = value; },
		get cliRecoverCommand() { return cliRecoverCommand; },
		get pendingUnsyncedExit() { return pendingUnsyncedExit; },
		set pendingUnsyncedExit(value: null | { kind: 'logout' | 'join' | 'leave'; confirmJoinReplace?: boolean }) { pendingUnsyncedExit = value; },
		get joinCode() { return joinCode; },
		set joinCode(value: string) { joinCode = value; },
		get members() { return members; },
		set members(value: Array<{ id: string; name: string; email: string; role: string }>) { members = value; },
		get canManageHousehold() { return canManageHousehold; },
		set canManageHousehold(value: boolean) { canManageHousehold = value; },
		get capabilities() { return capabilities; },
		set capabilities(value: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = value; },
		get online() { return online; },
		set online(value: boolean) { online = value; },
		get syncing() { return syncing; },
		get pendingSync() { return pendingSync; },
		get syncErrors() { return syncErrors; },
		get error() { return error; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		get kitchenSync() { return kitchenSync; },
		openAuthentication,
		closeDialog,
		copyCliRecoverCommand,
		clearPendingResetToken,
		cancelUnsyncedExit,
		recover,
		exportKitchen,
		logout,
		join,
		leaveHousehold
	});
`;

const hookedPageSource = injectScriptHook(rawPageSource, pageHookCode);

function compileServerModule(
	filename: string,
	source: string,
	extraModules: Record<string, unknown> = {}
): Record<string, any> {
	const compiled = compile(source, { filename, generate: 'server' }).js.code;
	const cjs = ts.transpileModule(compiled, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'./ToggleButton.svelte': noopComponent,
		'#lib/components/ToggleButton.svelte': noopComponent,
		'#lib/components/DisclosureButton.svelte': noopComponent,
		'#lib/components/BasilAvatar.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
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
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/search-picker.ts': searchPickerMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/identity-headers.ts': identityHeadersMod,
		'#lib/client-sync.ts': syncMod,
		...extraModules
	};
	const exports: Record<string, any> = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected module import ${id} while compiling ${filename}`);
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
		localStorage: makeEnumerableStorage(),
		sessionStorage: makeEnumerableStorage(),
		window: { location: { assign: () => {}, reload: () => {} } },
		navigator: { onLine: true }
	};
	sandbox.globalThis = sandbox;
	runInNewContext(cjs, sandbox);
	return { exports, sandbox };
}

const formFieldMod = compileServerModule(
	'src/lib/components/FormField.svelte',
	readFileSync('src/lib/components/FormField.svelte', 'utf8')
).exports;
const dialogCloseButtonSsrMod = compileServerModule(
	'src/lib/components/DialogCloseButton.svelte',
	readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8')
).exports;
const modalDialogSsrMod = compileServerModule(
	'src/lib/components/ModalDialog.svelte',
	readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
	{ '#lib/components/DialogCloseButton.svelte': dialogCloseButtonSsrMod }
).exports;
const mobileDrawerSsrMod = compileServerModule(
	'src/lib/components/MobileDrawer.svelte',
	readFileSync('src/lib/components/MobileDrawer.svelte', 'utf8')
).exports;
const accountDialogsSsrMod = compileServerModule(
	'src/lib/components/AccountDialogs.svelte',
	readFileSync('src/lib/components/AccountDialogs.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;
const householdDialogsSsrMod = compileServerModule(
	'src/lib/components/HouseholdDialogs.svelte',
	readFileSync('src/lib/components/HouseholdDialogs.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;

const pageSsrCompiled = compileServerModule('src/routes/+page.svelte', hookedPageSource, {
	'#lib/components/ModalDialog.svelte': modalDialogSsrMod,
	'#lib/components/AccountDialogs.svelte': accountDialogsSsrMod,
	'#lib/components/HouseholdDialogs.svelte': householdDialogsSsrMod,
	'#lib/components/MobileDrawer.svelte': mobileDrawerSsrMod,
	'#lib/components/FormField.svelte': formFieldMod,
	'#lib/components/ToggleButton.svelte': noopComponent,
	'#lib/components/DisclosureButton.svelte': noopComponent,
	'#lib/components/RecipeDetail.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/SearchPicker.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/SyncStatus.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/AIConnection.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/VoiceSessionBanner.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/VoiceSettings.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/RecipeImport.svelte': {
		default: noopComponent,
		emptyImportSession: importSessionMod.emptyImportSession
	},
	'#lib/status.ts': statusMod
});

type PageTestApi = {
	kitchen: AppState;
	user: User | null;
	modal: string;
	authMode: string;
	email: string;
	password: string;
	resetToken: string;
	cliRecoverCopied: boolean;
	readonly cliRecoverCommand: string;
	pendingUnsyncedExit: null | {
		kind: 'logout' | 'join' | 'leave';
		confirmJoinReplace?: boolean;
	};
	joinCode: string;
	members: Array<{ id: string; name: string; email: string; role: string }>;
	canManageHousehold: boolean;
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	online: boolean;
	readonly syncing: boolean;
	readonly pendingSync: boolean;
	readonly syncErrors: string;
	readonly error: string;
	readonly toast: string;
	readonly kitchenSync: ReturnType<typeof syncMod.createKitchenSync> | undefined;
	openAuthentication: () => void;
	closeDialog: () => void;
	copyCliRecoverCommand: () => void;
	clearPendingResetToken: () => void;
	cancelUnsyncedExit: () => void;
	recover: (event: SubmitEvent) => Promise<void>;
	exportKitchen: () => Promise<void>;
	logout: (options?: { discardUnsynced?: boolean }) => Promise<void>;
	join: (
		eventOrConfirm?: SubmitEvent | boolean,
		options?: { discardUnsynced?: boolean }
	) => Promise<void>;
	leaveHousehold: (options?: { discardUnsynced?: boolean }) => Promise<void>;
};

function renderPageSsr(setup: (api: PageTestApi) => void): string {
	pageSsrCompiled.sandbox.__onPageTestInit = setup;
	return render(pageSsrCompiled.exports.default, {
		props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
	}).body;
}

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

function mountClientPage(options: {
	href?: string;
	localStorage?: ReturnType<typeof makeEnumerableStorage>;
	sessionStorage?: ReturnType<typeof makeEnumerableStorage>;
	onLine?: boolean;
	clipboardWrite?: (text: string) => Promise<void>;
	fetchHandler: (url: string, init?: RequestInit) => Promise<Response>;
}) {
	const localStorage = options.localStorage ?? makeEnumerableStorage();
	const sessionStorage = options.sessionStorage ?? makeEnumerableStorage();
	let currentHref = options.href ?? 'http://localhost:3000/';
	let navigatorOnline = options.onLine ?? true;
	const replacedUrls: string[] = [];
	const downloads: Array<{ filename: string }> = [];
	const mountedCallbacks: Array<() => void | (() => void)> = [];
	const cleanups: Array<() => void> = [];
	const listeners = new Map<string, Set<(...args: any[]) => void>>();

	const mockSvelte = {
		...svelte,
		onMount: (fn: () => void | (() => void)) => {
			mountedCallbacks.push(fn);
		}
	};

	const modMap: Record<string, unknown> = {
		svelte: mockSvelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': {
			activeFocusedElement: () => null,
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': { default: noopComponent },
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
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/search-picker.ts': searchPickerMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/identity-headers.ts': identityHeadersMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/status.ts': statusMod,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/BasilAvatar.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/AccountDialogs.svelte': { default: noopComponent },
		'#lib/components/HouseholdDialogs.svelte': { default: noopComponent },
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/SearchPicker.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/StatusRegion.svelte': { default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/VoiceSessionBanner.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const windowMock = {
		localStorage,
		sessionStorage,
		get location() {
			return {
				href: currentHref,
				assign: (next: string) => {
					currentHref = next;
				},
				reload: () => {}
			};
		},
		history: {
			replaceState: (_state: unknown, _title: string, url: string) => {
				replacedUrls.push(url);
				currentHref = new URL(url, currentHref).href;
			}
		},
		matchMedia: () => ({
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {}
		}),
		addEventListener: (event: string, cb: (...args: any[]) => void) => {
			if (!listeners.has(event)) listeners.set(event, new Set());
			listeners.get(event)!.add(cb);
		},
		removeEventListener: (event: string, cb: (...args: any[]) => void) => {
			listeners.get(event)?.delete(cb);
		},
		scrollTo: () => {},
		requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		setInterval,
		clearInterval
	};

	const urlMock = Object.assign(
		function URLProxy(input: string | URL, base?: string | URL) {
			return new URL(input, base);
		},
		{
			createObjectURL: () => 'blob:flavorithm-backup',
			revokeObjectURL: () => {}
		}
	);

	const documentMock = {
		visibilityState: 'visible',
		documentElement: {
			dataset: {} as Record<string, string>,
			classList: {
				toggle: () => {},
				add: () => {},
				remove: () => {}
			}
		},
		addEventListener: () => {},
		removeEventListener: () => {},
		createElement: (tag: string) => {
			let downloadName = '';
			return {
				tagName: tag.toUpperCase(),
				href: '',
				get download() {
					return downloadName;
				},
				set download(value: string) {
					downloadName = value;
				},
				click: () => {
					downloads.push({ filename: downloadName });
				}
			};
		}
	};

	const exports: { default?: any } = {};
	let api!: PageTestApi;
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected module ${id}`);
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
		Promise,
		URL: urlMock,
		Blob,
		Response,
		Request,
		Headers,
		crypto,
		structuredClone,
		queueMicrotask,
		console,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage,
		sessionStorage,
		window: windowMock,
		document: documentMock,
		navigator: {
			get onLine() {
				return navigatorOnline;
			},
			clipboard: options.clipboardWrite ? { writeText: options.clipboardWrite } : undefined
		},
		fetch: options.fetchHandler
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPageTestInit = (captured: PageTestApi) => {
		api = captured;
	};
	runInNewContext(clientScriptJs, sandbox);

	const disposeRoot = svelteClient.effect_root(() => {
		exports.default(
			{},
			{
				data: { authMode: 'local', loginUrl: null, logoutUrl: null }
			}
		);
	});

	for (const fn of mountedCallbacks) {
		const cleanup = fn();
		if (typeof cleanup === 'function') cleanups.push(cleanup);
	}

	return {
		api,
		localStorage,
		sessionStorage,
		replacedUrls,
		downloads,
		get currentHref() {
			return currentHref;
		},
		setOnline(next: boolean) {
			navigatorOnline = next;
			const eventName = next ? 'online' : 'offline';
			for (const cb of listeners.get(eventName) ?? []) cb();
		},
		dispose() {
			for (const fn of cleanups) fn();
			disposeRoot();
		}
	};
}

async function flushAsync(turns = 6) {
	for (let i = 0; i < turns; i += 1) {
		await svelte.tick();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
}

test('CLI recovery view wraps long commands on desktop/mobile CSS and copies with confirmation feedback', async () => {
	const css = readFileSync('src/app.css', 'utf8');
	assert.match(css, /\.invite-code\s*\{[^}]*gap:\s*12px;[^}]*overflow-wrap:\s*anywhere;/s);
	assert.match(
		css,
		/\.invite-code code\s*\{[^}]*min-width:\s*0;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s
	);
	assert.match(css, /\.invite-code > button\s*\{[^}]*flex-shrink:\s*0;/s);

	let copiedText = '';
	const instance = mountClientPage({
		clipboardWrite: async (text) => {
			copiedText = text;
		},
		fetchHandler: async (url) => {
			if (url.includes('/api/auth')) {
				return new Response(
					JSON.stringify({
						user: null,
						authMode: 'local',
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}
	});

	try {
		await flushAsync();
		instance.api.modal = 'recover';
		instance.api.email = 'very.long.operator.account.address@kitchen-subdomain.example.com';
		await svelte.tick();

		const initialHtml = renderPageSsr((ssr) => {
			ssr.capabilities = { emailDelivery: false, recipeSearch: false };
			ssr.modal = 'recover';
			ssr.email = instance.api.email;
		});
		assert.match(initialHtml, /aria-label="Copy reset command"/);
		assert.match(initialHtml, /aria-describedby="cli-recover-command-help"/);

		instance.api.copyCliRecoverCommand();
		await flushAsync();
		assert.equal(
			copiedText,
			"npm run auth:reset-password -- --email 'very.long.operator.account.address@kitchen-subdomain.example.com' --password-stdin"
		);
		assert.equal(instance.api.cliRecoverCopied, true);
		assert.equal(instance.api.toast, 'Reset command copied.');

		instance.api.email = "owner's.kitchen@example.com";
		await svelte.tick();
		instance.api.copyCliRecoverCommand();
		await flushAsync();
		assert.equal(
			copiedText,
			String.raw`npm run auth:reset-password -- --email 'owner'\''s.kitchen@example.com' --password-stdin`
		);

		const copiedHtml = renderPageSsr((ssr) => {
			ssr.capabilities = { emailDelivery: false, recipeSearch: false };
			ssr.modal = 'recover';
			ssr.email = instance.api.email;
			ssr.cliRecoverCopied = true;
		});
		assert.match(copiedHtml, /aria-label="Reset command copied"/);
		assert.match(copiedHtml, /Reset command copied to clipboard\./);

		instance.api.closeDialog();
		assert.equal(instance.api.cliRecoverCopied, false);
	} finally {
		instance.dispose();
	}
});

test('password reset links scrub ?reset from URL, preserve tab-scoped reopen across close and reload, and clear signed-in zombie state on completion', async () => {
	const sharedLocalStorage = makeEnumerableStorage();
	const sharedSessionStorage = makeEnumerableStorage();
	const activeUser: User = {
		id: 'user-zombie-1',
		householdId: 'home-shared-1',
		name: 'Ada Lovelace',
		email: 'ada@example.test',
		emailVerified: true
	};
	const serverState = createNewUserState();
	serverState.pantry.push({
		id: 'shared-butter',
		name: 'Butter',
		quantity: 2,
		unit: 'stick',
		category: 'Dairy'
	});

	const firstLoad = mountClientPage({
		href: 'http://localhost:3000/?reset=secret-reset-token-999#top',
		localStorage: sharedLocalStorage,
		sessionStorage: sharedSessionStorage,
		fetchHandler: async (url) => {
			if (url.includes('/api/auth')) {
				return new Response(
					JSON.stringify({
						user: activeUser,
						authMode: 'local',
						capabilities: { emailDelivery: true, recipeSearch: false }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/state') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: activeUser.id,
						householdId: activeUser.householdId
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: '"etag-1"' } }
				);
			}
			if (url === '/api/connections/chatgpt') {
				return new Response(JSON.stringify({ configured: false, mode: 'popup', accounts: [] }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			if (url === '/api/models') {
				return new Response(JSON.stringify({ providers: [] }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}
	});

	try {
		await flushAsync();
		assert.equal(firstLoad.api.modal, 'reset');
		assert.equal(firstLoad.api.resetToken, 'secret-reset-token-999');
		assert.deepEqual(firstLoad.replacedUrls, ['/#top']);
		assert.equal(firstLoad.currentHref, 'http://localhost:3000/#top');
		assert.equal(sharedSessionStorage.getItem(RESET_TOKEN_SESSION_KEY), 'secret-reset-token-999');
		// Never persist reset tokens in localStorage across browser restarts.
		for (const [key, val] of sharedLocalStorage.valuesMap.entries()) {
			assert.equal(key.includes('reset'), false);
			assert.equal(val.includes('secret-reset-token-999'), false);
		}

		// Closing the reset dialog keeps the reopen control available in Sign in.
		firstLoad.api.closeDialog();
		assert.equal(firstLoad.api.modal, '');
		assert.equal(firstLoad.api.resetToken, 'secret-reset-token-999');
		firstLoad.api.openAuthentication();
		assert.equal(firstLoad.api.modal, 'auth');
		assert.equal(firstLoad.api.authMode, 'login');

		const authReopenHtml = renderPageSsr((ssr) => {
			ssr.modal = 'auth';
			ssr.authMode = 'login';
			ssr.resetToken = firstLoad.api.resetToken;
		});
		assert.match(authReopenHtml, /Reopen password reset/);
		assert.match(authReopenHtml, /Dismiss/);
	} finally {
		firstLoad.dispose();
	}

	// Simulate reloading the same tab after ?reset was scrubbed from window.location.
	let resetApiCalled = false;
	const reloadedTab = mountClientPage({
		href: 'http://localhost:3000/#top',
		localStorage: sharedLocalStorage,
		sessionStorage: sharedSessionStorage,
		fetchHandler: async (url, init) => {
			if (url.includes('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: activeUser,
						authMode: 'local',
						capabilities: { emailDelivery: true, recipeSearch: false }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url.includes('/api/auth') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
				assert.equal(body.action, 'resetPassword');
				assert.equal(body.token, 'secret-reset-token-999');
				resetApiCalled = true;
				return new Response(JSON.stringify({ user: null }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			if (url === '/api/state') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: activeUser.id,
						householdId: activeUser.householdId
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: '"etag-1"' } }
				);
			}
			return new Response(JSON.stringify({ accounts: [], providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});

	try {
		await flushAsync();
		assert.equal(reloadedTab.api.user?.id, activeUser.id);
		assert.ok(sharedLocalStorage.getItem('flavorithm-last-account'));
		assert.equal(reloadedTab.api.resetToken, 'secret-reset-token-999');

		reloadedTab.api.members = [
			{ id: activeUser.id, name: activeUser.name, email: activeUser.email, role: 'owner' }
		];
		reloadedTab.api.canManageHousehold = true;
		reloadedTab.api.openAuthentication();
		assert.equal(reloadedTab.api.modal, 'auth');
		assert.equal(reloadedTab.api.authMode, 'login');

		// Reopen the reset form and submit a new password while signed in.
		reloadedTab.api.modal = 'reset';
		reloadedTab.api.password = 'brand-new-secure-password';
		await reloadedTab.api.recover({ preventDefault: () => {} } as SubmitEvent);
		await flushAsync();

		assert.equal(resetApiCalled, true);
		assert.equal(reloadedTab.api.user, null);
		assert.equal(reloadedTab.api.members.length, 0);
		assert.equal(reloadedTab.api.canManageHousehold, false);
		assert.equal(reloadedTab.api.kitchenSync?.snapshot() ?? null, null);
		assert.equal(sharedLocalStorage.getItem('flavorithm-last-account'), null);
		assert.equal(sharedSessionStorage.getItem(RESET_TOKEN_SESSION_KEY), null);
		assert.equal(reloadedTab.api.resetToken, '');
		assert.equal(reloadedTab.api.modal, 'auth');
		assert.equal(reloadedTab.api.authMode, 'login');
		assert.equal(reloadedTab.api.toast, 'Password reset. Sign in with your new password.');
	} finally {
		reloadedTab.dispose();
	}
});

test('exporting a backup unblocks household transitions and offline sign-out stays authenticated until reconnect', async () => {
	const localStorage = makeEnumerableStorage();
	localStorage.setItem('flavorithm-guest-kitchen', JSON.stringify(createInitialState()));
	const otherHouseholdPendingKey =
		'flavorithm-pending-journal:v1:chef-exit:home-other:writer-other';
	localStorage.setItem(otherHouseholdPendingKey, '{"preserved":true}');

	let currentUser: User | null = {
		id: 'chef-exit',
		householdId: 'home-1',
		name: 'Grace Hopper',
		email: 'grace@example.test',
		emailVerified: true
	};
	let remoteState = createNewUserState();
	remoteState.preferences.diet = 'vegetarian';
	let remoteEtag = '"etag-initial"';
	let conflictMode = false;
	let requireConfirmReplace = false;

	const tab = mountClientPage({
		localStorage,
		fetchHandler: async (url, init) => {
			if (url.includes('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: currentUser,
						authMode: 'local',
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url.includes('/api/auth') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
				if (body.action === 'logout') {
					if (!tab.api.online) throw new TypeError('Failed to fetch');
					currentUser = null;
					return new Response(JSON.stringify({ user: null }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					});
				}
			}
			if (url === '/api/state' && (!init?.method || init.method === 'GET')) {
				if (!tab.api.online) throw new TypeError('Failed to fetch');
				const stateToReturn = structuredClone(remoteState);
				if (conflictMode) {
					stateToReturn.preferences.diet = 'vegan';
					remoteEtag = '"etag-conflict"';
				}
				return new Response(
					JSON.stringify({
						state: stateToReturn,
						userId: currentUser?.id,
						householdId: currentUser?.householdId
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: remoteEtag } }
				);
			}
			if (url === '/api/state' && init?.method === 'PUT') {
				if (!tab.api.online) throw new TypeError('Failed to fetch');
				if (conflictMode) {
					return new Response(JSON.stringify({ error: 'Precondition failed' }), {
						status: 412,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				const body = JSON.parse(String(init.body ?? '{}')) as { state: AppState };
				remoteState = structuredClone(body.state);
				remoteEtag = '"etag-saved"';
				return new Response(JSON.stringify({ state: remoteState }), {
					status: 200,
					headers: { 'Content-Type': 'application/json', etag: remoteEtag }
				});
			}
			if (url === '/api/household' && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
				if (body.action === 'join') {
					if (requireConfirmReplace && !body.confirmReplace) {
						return new Response(
							JSON.stringify({
								error: 'Confirm replacing your personal kitchen.',
								code: 'confirm_replace'
							}),
							{ status: 409, headers: { 'Content-Type': 'application/json' } }
						);
					}
					currentUser = { ...currentUser!, householdId: 'home-2' };
					conflictMode = false;
					remoteState = createNewUserState();
					remoteEtag = '"etag-home-2"';
					return new Response(
						JSON.stringify({
							members: [
								{
									id: currentUser.id,
									name: currentUser.name,
									email: currentUser.email,
									role: 'member'
								}
							],
							invites: [],
							canManage: false
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				if (body.action === 'leave') {
					currentUser = { ...currentUser!, householdId: 'home-solo' };
					conflictMode = false;
					remoteState = createNewUserState();
					remoteEtag = '"etag-solo"';
					return new Response(
						JSON.stringify({
							members: [
								{
									id: currentUser.id,
									name: currentUser.name,
									email: currentUser.email,
									role: 'owner'
								}
							],
							invites: [],
							canManage: true
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
			}
			return new Response(JSON.stringify({ accounts: [], providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});

	try {
		const readPendingExit = () => tab.api.pendingUnsyncedExit;
		await flushAsync();
		assert.equal(tab.api.user?.householdId, 'home-1');

		// 1. Conflict-stalled household join: blocked without backup -> inline prompt -> unlocked after backup -> invalidated by newer edit -> unlocked via explicit discard across confirm_replace.
		conflictMode = true;
		tab.api.kitchen.preferences.diet = 'pescatarian';
		await flushAsync();
		tab.api.modal = 'household';
		tab.api.joinCode = 'ABCD-EFGH-JKLM';
		await tab.api.join();
		assert.equal(readPendingExit()?.kind, 'join');

		const joinPromptHtml = renderPageSsr((ssr) => {
			ssr.user = tab.api.user;
			ssr.modal = 'household';
			ssr.joinCode = tab.api.joinCode;
			ssr.pendingUnsyncedExit = { kind: 'join' };
		});
		assert.match(joinPromptHtml, /Discard changes and join/);

		// Exporting a backup clears the prompt; adding a newer edit after backup invalidates the backup match!
		await tab.api.exportKitchen();
		assert.equal(tab.downloads.length, 1);
		assert.equal(readPendingExit(), null);
		assert.equal(tab.api.kitchenSync?.hasMatchingBackup(), true);

		tab.api.kitchen.pantry = [
			...tab.api.kitchen.pantry,
			{ id: 'unbacked-herb', name: 'Basil', quantity: 1, unit: 'bunch', category: 'Produce' }
		];
		await flushAsync();
		assert.equal(tab.api.kitchenSync?.hasMatchingBackup(), false);

		// Confirming explicit discard carries through 409 confirm_replace and discards ONLY home-1 pending entries upon joining home-2.
		requireConfirmReplace = true;
		await tab.api.join(false, { discardUnsynced: true });
		assert.equal(tab.api.modal, 'confirmJoin');
		await tab.api.join(true);
		await flushAsync();
		assert.equal(tab.api.user?.householdId, 'home-2');
		for (const key of localStorage.valuesMap.keys()) {
			assert.equal(
				key.startsWith('flavorithm-pending') && key.includes('home-1'),
				false,
				`Expected departing household home-1 pending key ${key} to be discarded`
			);
		}
		assert.equal(localStorage.getItem(otherHouseholdPendingKey), null);
		assert.ok(
			localStorage.getItem(
				`flavorithm-detached-recovery:v1:${encodeURIComponent(currentUser!.id)}:home-other`
			),
			'other household edits remain recoverable under their original identity'
		);
		assert.ok(localStorage.getItem('flavorithm-guest-kitchen'));

		// 2. Conflict-stalled household leave: blocked -> export backup -> immediate leave without needing discard.
		conflictMode = true;
		tab.api.kitchen.preferences.diet = 'keto';
		await flushAsync();
		tab.api.modal = 'leave';
		await tab.api.leaveHousehold();
		assert.equal(readPendingExit()?.kind, 'leave');
		await tab.api.exportKitchen();
		assert.equal(tab.downloads.length, 2);
		await tab.api.leaveHousehold();
		await flushAsync();
		assert.equal(tab.api.user?.householdId, 'home-solo');
		assert.equal(tab.api.modal, '');

		// 3. Offline sign-out: block until backup, then keep auth active until the server confirms logout.
		tab.setOnline(false);
		tab.api.kitchen.pantry = [
			{ id: 'offline-flour', name: 'Flour', quantity: 500, unit: 'g', category: 'Baking' }
		];
		await flushAsync();
		tab.api.modal = 'settings';
		await tab.api.logout();
		assert.equal(readPendingExit()?.kind, 'logout');
		assert.equal(tab.api.user?.id, 'chef-exit');

		const settingsPromptHtml = renderPageSsr((ssr) => {
			ssr.user = tab.api.user;
			ssr.modal = 'settings';
			ssr.pendingUnsyncedExit = { kind: 'logout' };
		});
		assert.match(settingsPromptHtml, /Discard changes and sign out/);

		await tab.api.exportKitchen();
		assert.equal(tab.downloads.length, 3);
		await tab.api.logout();
		await flushAsync();
		assert.equal(tab.api.user?.id, 'chef-exit');
		assert.equal(tab.api.modal, 'settings');
		assert.match(tab.api.error, /Backup saved\. Reconnect to finish signing out/);
		assert.match(tab.api.error, /remain signed in until the server confirms/);

		tab.setOnline(true);
		await tab.api.logout();
		await flushAsync();
		assert.equal(tab.api.user, null);
		assert.equal(tab.api.modal, '');
	} finally {
		tab.dispose();
	}
});

test('reconnecting online and editing the kitchen after a blocked sign-out attempt triggers automatic background sync within debounce window', async () => {
	const signedInUser: User = {
		id: 'chef-autosync',
		householdId: 'home-autosync',
		name: 'Katherine Johnson',
		email: 'katherine@example.test',
		emailVerified: true
	};
	let serverState = createNewUserState();
	let putCalls = 0;

	const tab = mountClientPage({
		fetchHandler: async (url, init) => {
			if (url.includes('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: signedInUser,
						authMode: 'local',
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/state' && (!init?.method || init.method === 'GET')) {
				if (!tab.api.online) throw new TypeError('Failed to fetch');
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: '"v1"' } }
				);
			}
			if (url === '/api/state' && init?.method === 'PUT') {
				if (!tab.api.online) throw new TypeError('Failed to fetch');
				putCalls += 1;
				const body = JSON.parse(String(init.body ?? '{}')) as { state: AppState };
				serverState = structuredClone(body.state);
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'Content-Type': 'application/json', etag: `"v${putCalls + 1}"` }
				});
			}
			return new Response(JSON.stringify({ accounts: [], providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});

	try {
		await flushAsync();
		assert.equal(tab.api.user?.id, signedInUser.id);

		// Go offline, edit kitchen, and attempt sign-out (which blocks with unsynced changes).
		tab.setOnline(false);
		tab.api.kitchen.pantry = [
			{ id: 'offline-oats', name: 'Oats', quantity: 400, unit: 'g', category: 'Grains' }
		];
		await flushAsync();
		await tab.api.logout();
		assert.equal(tab.api.pendingUnsyncedExit?.kind, 'logout');
		assert.equal(tab.api.syncing, false);
		assert.equal(tab.api.syncErrors, '');

		// Cancel sign-out, flip online, and make a new edit — auto-sync must fire within the 500ms debounce window!
		tab.api.cancelUnsyncedExit();
		const putsBeforeEdit = putCalls;
		tab.api.online = true;
		tab.api.kitchen.pantry = [
			...tab.api.kitchen.pantry,
			{ id: 'online-honey', name: 'Honey', quantity: 1, unit: 'jar', category: 'Pantry' }
		];
		await svelte.tick();

		await new Promise((resolve) => setTimeout(resolve, 650));
		await flushAsync();

		assert.ok(
			putCalls > putsBeforeEdit,
			'Expected debounced background sync PUT after blocked sign-out'
		);
		assert.equal(tab.api.pendingSync, false);
		assert.deepEqual(
			serverState.pantry.map((item) => item.id),
			['offline-oats', 'online-honey']
		);
	} finally {
		tab.dispose();
	}
});

test('account exit flows preserve pending local edits and signed-in tab identity on 409 identity_mismatch until the server confirms an account transition', async () => {
	const userA: User = {
		id: 'chef-stale-a',
		householdId: 'home-stale-a',
		name: 'Ada Lovelace',
		email: 'ada@example.test',
		emailVerified: true
	};
	const userAInSharedHome: User = {
		...userA,
		householdId: 'home-shared-a'
	};
	const userB: User = {
		id: 'chef-active-b',
		householdId: 'home-active-b',
		name: 'Grace Hopper',
		email: 'grace@example.test',
		emailVerified: true
	};
	const stateA = createNewUserState();
	const stateAShared = createNewUserState();
	stateAShared.pantry = [
		{ id: 'shared-olive-oil', name: 'Olive oil', quantity: 1, unit: 'bottle', category: 'Pantry' }
	];
	const stateB = createNewUserState();
	stateB.pantry = [
		{ id: 'user-b-beans', name: 'Black beans', quantity: 2, unit: 'can', category: 'Canned goods' }
	];

	const localStorage = makeEnumerableStorage();
	let activeServerUser: User = userA;
	let holdAuthDiscovery = false;
	let releaseAuthDiscovery: () => void = () => {};
	const logoutAttempts: Array<{ userId: string | null }> = [];
	const householdPostAttempts: Array<{ userId: string | null; householdId: string | null }> = [];

	const tab = mountClientPage({
		localStorage,
		fetchHandler: async (url, init) => {
			const method = init?.method ?? 'GET';
			const headers = new Headers(init?.headers);
			if (url.includes('/api/auth') && method === 'GET') {
				if (holdAuthDiscovery) {
					await new Promise<void>((resolve) => {
						releaseAuthDiscovery = resolve;
					});
				}
				return new Response(
					JSON.stringify({
						user: activeServerUser,
						authMode: 'local',
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url.includes('/api/auth') && method === 'POST') {
				const reqUserId = headers.get('X-Flavorithm-User-Id');
				logoutAttempts.push({ userId: reqUserId });
				if (reqUserId && reqUserId !== activeServerUser.id) {
					return new Response(
						JSON.stringify({
							error: identityHeadersMod.IDENTITY_MISMATCH_MESSAGE,
							code: identityHeadersMod.IDENTITY_MISMATCH_CODE
						}),
						{ status: 409, headers: { 'Content-Type': 'application/json' } }
					);
				}
				return new Response(JSON.stringify({ user: null }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			if (url === '/api/household' && method === 'POST') {
				const reqUserId = headers.get('X-Flavorithm-User-Id');
				const reqHouseholdId = headers.get('X-Flavorithm-Household-Id');
				householdPostAttempts.push({ userId: reqUserId, householdId: reqHouseholdId });
				return new Response(
					JSON.stringify({
						error: identityHeadersMod.IDENTITY_MISMATCH_MESSAGE,
						code: identityHeadersMod.IDENTITY_MISMATCH_CODE
					}),
					{ status: 409, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/state' && (method === 'GET' || method === 'PUT')) {
				const reqUserId = headers.get('X-Flavorithm-User-Id');
				const reqHouseholdId = headers.get('X-Flavorithm-Household-Id');
				if (
					(reqUserId && reqUserId !== activeServerUser.id) ||
					(reqHouseholdId && reqHouseholdId !== activeServerUser.householdId)
				) {
					return new Response(
						JSON.stringify({
							error: identityHeadersMod.IDENTITY_MISMATCH_MESSAGE,
							code: identityHeadersMod.IDENTITY_MISMATCH_CODE
						}),
						{ status: 409, headers: { 'Content-Type': 'application/json' } }
					);
				}
				const currentState =
					activeServerUser.id === userB.id
						? stateB
						: activeServerUser.householdId === userAInSharedHome.householdId
							? stateAShared
							: stateA;
				return new Response(
					JSON.stringify({
						state: currentState,
						userId: activeServerUser.id,
						householdId: activeServerUser.householdId
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: '"v1"' } }
				);
			}
			return new Response(JSON.stringify({ accounts: [], providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});

	try {
		await flushAsync();
		assert.equal(tab.api.user?.id, userA.id);

		// Stage offline local edits for User A in home-stale-a and verify they persist in User A's pending journal.
		tab.setOnline(false);
		tab.api.kitchen.pantry = [
			{ id: 'unsynced-saffron', name: 'Saffron', quantity: 2, unit: 'g', category: 'Spices' }
		];
		await flushAsync();
		const hasPendingInStorage = (userId: string, householdId: string) =>
			[...localStorage.valuesMap.keys()].some(
				(key) =>
					key.startsWith('flavorithm-pending-journal:v1:') &&
					key.includes(userId) &&
					key.includes(householdId)
			) ||
			Boolean(
				localStorage.getItem(
					`flavorithm-detached-recovery:v1:${encodeURIComponent(userId)}:${encodeURIComponent(householdId)}`
				)
			);
		assert.equal(hasPendingInStorage(userA.id, userA.householdId), true);

		// 1) Same user moved to another household in Tab B while Tab A tries regular logout() AND
		//    logout({ discardUnsynced: true }). Neither attempt may misclassify 409 identity_mismatch
		//    as unsynced_changes, revoke User A's active session via POST /api/auth, or discard home-stale-a edits.
		activeServerUser = userAInSharedHome;
		holdAuthDiscovery = true;
		tab.setOnline(true);

		await tab.api.logout();
		assert.equal(tab.api.pendingUnsyncedExit, null);
		assert.equal(logoutAttempts.length, 0);
		assert.equal(tab.api.user?.id, userA.id);
		assert.equal(tab.api.user?.householdId, userA.householdId);
		assert.equal(hasPendingInStorage(userA.id, userA.householdId), true);

		holdAuthDiscovery = false;
		releaseAuthDiscovery?.();
		await flushAsync();
		assert.equal(tab.api.user?.id, userA.id);
		assert.equal(tab.api.user?.householdId, userAInSharedHome.householdId);
		assert.equal(tab.api.kitchen.pantry[0]?.id, 'shared-olive-oil');
		assert.equal(hasPendingInStorage(userA.id, userA.householdId), true);

		// Stage offline local edits in home-shared-a, then switch the server back to home-stale-a in Tab B
		// while Tab A clicks "Discard changes and sign out".
		tab.setOnline(false);
		tab.api.kitchen.pantry = [
			...tab.api.kitchen.pantry,
			{ id: 'unsynced-capers', name: 'Capers', quantity: 1, unit: 'jar', category: 'Pantry' }
		];
		await flushAsync();
		assert.equal(hasPendingInStorage(userA.id, userAInSharedHome.householdId), true);

		activeServerUser = userA;
		holdAuthDiscovery = true;
		tab.setOnline(true);

		await tab.api.logout({ discardUnsynced: true });
		assert.equal(logoutAttempts.length, 0);
		assert.equal(tab.api.pendingUnsyncedExit, null);
		assert.equal(tab.api.user?.id, userA.id);
		assert.equal(tab.api.user?.householdId, userAInSharedHome.householdId);
		assert.equal(hasPendingInStorage(userA.id, userAInSharedHome.householdId), true);

		// 2) Cross-account switch to User B while Tab A attempts leaveHousehold({ discardUnsynced: true })
		//    and logout({ discardUnsynced: true }). Hold GET /api/auth to inspect pre-confirmation state.
		activeServerUser = userB;
		holdAuthDiscovery = false;
		releaseAuthDiscovery?.();
		await flushAsync();
		assert.equal(tab.api.user?.id, userB.id);

		// Re-seat Tab A as User A with offline pending edits, then switch server to User B.
		activeServerUser = userAInSharedHome;
		await tab.api.kitchenSync?.sync();
		// Trigger reconnect to User A in shared home
		tab.setOnline(false);
		tab.setOnline(true);
		await flushAsync();
		assert.equal(tab.api.user?.id, userA.id);
		assert.equal(tab.api.user?.householdId, userAInSharedHome.householdId);

		tab.setOnline(false);
		tab.api.kitchen.pantry = [
			...tab.api.kitchen.pantry,
			{ id: 'unsynced-sumac', name: 'Sumac', quantity: 1, unit: 'jar', category: 'Spices' }
		];
		await flushAsync();
		assert.equal(hasPendingInStorage(userA.id, userAInSharedHome.householdId), true);

		activeServerUser = userB;
		holdAuthDiscovery = true;
		tab.setOnline(true);

		await tab.api.leaveHousehold({ discardUnsynced: true });
		assert.equal(householdPostAttempts.length, 0);
		assert.equal(tab.api.pendingUnsyncedExit, null);
		assert.equal(tab.api.user?.id, userA.id);
		assert.equal(hasPendingInStorage(userA.id, userAInSharedHome.householdId), true);

		await tab.api.logout({ discardUnsynced: true });

		// Before GET /api/auth confirms the server transition:
		// 1) Tab A still holds User A's signed-in tab identity (not prematurely cleared to null).
		// 2) User A's local pending edits were NOT discarded because flushKitchen detected 409 identity_mismatch.
		// 3) Zero POST /api/auth or POST /api/household mutations were sent after flushKitchen hit 409.
		assert.equal(tab.api.user?.id, userA.id);
		assert.equal(hasPendingInStorage(userA.id, userA.householdId), true);
		assert.equal(hasPendingInStorage(userA.id, userAInSharedHome.householdId), true);
		assert.equal(logoutAttempts.length, 0);
		assert.equal(householdPostAttempts.length, 0);

		// Once GET /api/auth responds with User B, Tab A transitions to User B's kitchen while still
		// preserving User A's pending edits in localStorage for later sign-in.
		holdAuthDiscovery = false;
		releaseAuthDiscovery?.();
		await flushAsync();

		assert.equal(tab.api.user?.id, userB.id);
		assert.equal(tab.api.kitchen.pantry[0]?.id, 'user-b-beans');
		assert.equal(hasPendingInStorage(userA.id, userA.householdId), true);
		assert.equal(hasPendingInStorage(userA.id, userAInSharedHome.householdId), true);
		assert.equal(tab.api.syncing, false);
	} finally {
		releaseAuthDiscovery?.();
		tab.dispose();
	}
});

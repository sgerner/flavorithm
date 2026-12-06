import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import {
	CHATGPT_OAUTH_POLL_INTERVAL_MS,
	CHATGPT_OAUTH_TTL_MS,
	HOST_CONNECTION_ID,
	type ConnectionModel,
	type ConnectionPollHandle,
	type ConnectionPollOptions,
	type ConnectionProvider
} from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import type { PendingAIContinuation } from '../src/lib/ai-continuation.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as modalPreloaderMod from '../src/lib/modal-preloader.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import type { ResumeDialog } from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import * as voiceControllerMod from '../src/lib/voice-controller.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

type ChatGPTAccountFixture = {
	id: string;
	label: string;
	email?: string;
	subject?: string;
	planEnabled: boolean;
	connected: boolean;
	updatedAt?: number;
};

type ChatGPTStateFixture = {
	hostAdmin?: boolean;
	host?: { model: string } | null;
	configured: boolean;
	mode: string;
	safeReason?: string;
	accounts: ChatGPTAccountFixture[];
};

type ChatGPTDeviceFixture = {
	loginId: string;
	userCode: string;
	verificationUrl: string;
	expiresAt: number;
	interval: number;
};

type MockPopup = {
	url: string;
	name: string;
	features: string;
	closed: boolean;
	closeCalls: number;
	location: { href: string };
	close: () => void;
};

type ConnectionHarnessApi = {
	kitchen: AppState;
	user: User | null;
	modal: string;
	error: string;
	apiKey: string;
	providers: ConnectionProvider[];
	accountModels: ConnectionModel[];
	readonly catalogLoading: boolean;
	readonly catalogError: string;
	chatGPT: ChatGPTStateFixture;
	connectionBusy: boolean;
	connectionActive: boolean;
	chatGPTAuthorizationUrl: string;
	chatGPTDevice: ChatGPTDeviceFixture | null;
	readonly connectionPoll: ConnectionPollHandle | undefined;
	readonly connectionPopup: MockPopup | null;
	readonly connectionAttempt: number;
	readonly generateBusy: boolean;
	readonly nutritionBusy: boolean;
	readonly searchBusy: boolean;
	readonly generateWorkflow: clientWorkflowsMod.ScopedWorkflow;
	readonly nutritionWorkflow: clientWorkflowsMod.ScopedWorkflow<string>;
	readonly searchWorkflow: clientWorkflowsMod.ScopedWorkflow;
	pendingAIContinuation: PendingAIContinuation | null;
	resumeDialog: ResumeDialog;
	readonly importSession: {
		url: string;
		text: string;
		photo: string;
		photoName: string;
		draft: unknown;
		baseline: unknown;
		assumptions: string[];
	};
	readonly toast: string;
	clearPendingAIState: () => void;
	clearAIConnectionState: () => void;
	refreshConnections: () => Promise<void>;
	refreshAISettings: () => Promise<void>;
	openSettings: (focusTarget?: boolean | 'ai' | 'voice') => Promise<void>;
	changeConnection: (providerId?: string) => Promise<void>;
	connectChatGPT: (accountId?: string, reconsent?: boolean) => Promise<void>;
	cancelChatGPTDevice: () => Promise<void>;
	copyChatGPTDeviceCode: () => Promise<void>;
	disconnectChatGPT: () => Promise<void>;
	closeDialog: () => void;
	isAIReady: () => boolean;
};

function injectConnectionHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts"> in +page.svelte');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script> for instance script');
	const hook = `
	(globalThis as any).__onConnectionHarnessInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get error() { return error; },
		set error(value: string) { error = value; },
		get apiKey() { return apiKey; },
		set apiKey(value: string) { apiKey = value; },
		get providers() { return providers; },
		set providers(value: ConnectionProvider[]) { providers = value; },
		get accountModels() { return accountModels; },
		set accountModels(value: ConnectionModel[]) { accountModels = value; },
		get catalogLoading() { return catalogLoading; },
		get catalogError() { return catalogError; },
		get chatGPT() { return chatGPT; },
		set chatGPT(value: any) { chatGPT = value; },
		get connectionBusy() { return connectionBusy; },
		set connectionBusy(value: boolean) { connectionBusy = value; },
		get connectionActive() { return connectionActive; },
		set connectionActive(value: boolean) { connectionActive = value; },
		get chatGPTAuthorizationUrl() { return chatGPTAuthorizationUrl; },
		set chatGPTAuthorizationUrl(value: string) { chatGPTAuthorizationUrl = value; },
		get chatGPTDevice() { return chatGPTDevice; },
		set chatGPTDevice(value: any) { chatGPTDevice = value; },
		get connectionPoll() { return connectionPoll; },
		get connectionPopup() { return connectionPopup; },
		get connectionAttempt() { return connectionAttempt; },
		get generateBusy() { return generateBusy; },
		get nutritionBusy() { return nutritionBusy; },
		get searchBusy() { return searchBusy; },
		get generateWorkflow() { return generateWorkflow; },
		get nutritionWorkflow() { return nutritionWorkflow; },
		get searchWorkflow() { return searchWorkflow; },
		get pendingAIContinuation() { return pendingAIContinuation; },
		set pendingAIContinuation(value: PendingAIContinuation | null) { pendingAIContinuation = value; },
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(value: ResumeDialog) { resumeDialog = value; },
		get importSession() { return importSession; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		clearPendingAIState,
		clearAIConnectionState,
		refreshConnections,
		refreshAISettings,
		openSettings,
		changeConnection,
		connectChatGPT,
		cancelChatGPTDevice,
		copyChatGPTDeviceCode,
		disconnectChatGPT,
		closeDialog,
		isAIReady
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectConnectionHook(rawPageSource);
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

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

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

function createPollEnvironment(initialNow = 10_000) {
	let currentNow = initialNow;
	let hidden = false;
	let nextId = 1;
	const intervals = new Map<number, { fn: () => void; intervalMs: number }>();
	const listeners = new Set<() => void>();

	const document = {
		get hidden() {
			return hidden;
		},
		addEventListener(type: string, listener: () => void) {
			if (type === 'visibilitychange') listeners.add(listener);
		},
		removeEventListener(type: string, listener: () => void) {
			if (type === 'visibilitychange') listeners.delete(listener);
		},
		documentElement: {
			dataset: {},
			classList: { toggle: () => {} }
		},
		querySelector: () => null,
		getElementById: () => null,
		createElement: () => ({ href: '', download: '', click: () => {} })
	};

	const setIntervalFn = ((fn: () => void, intervalMs?: number) => {
		const id = nextId++;
		intervals.set(id, { fn, intervalMs: Number(intervalMs) });
		return id as unknown as ReturnType<typeof setInterval>;
	}) as typeof setInterval;

	const clearIntervalFn = ((id: ReturnType<typeof setInterval>) => {
		intervals.delete(Number(id));
	}) as typeof clearInterval;

	return {
		document,
		intervals,
		listeners,
		now: () => currentNow,
		advanceTime(ms: number) {
			currentNow += ms;
		},
		setHidden(value: boolean) {
			hidden = value;
			for (const listener of [...listeners]) listener();
		},
		async tickAll() {
			for (const entry of [...intervals.values()]) {
				entry.fn();
			}
			await flushAsync();
		},
		setInterval: setIntervalFn,
		clearInterval: clearIntervalFn
	};
}

async function flushAsync(turns = 4) {
	for (let i = 0; i < turns; i++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

type RecordedRequest = {
	url: string;
	method: string;
	body: Record<string, unknown> | undefined;
};

const TEST_USER: User = {
	id: 'user-1',
	name: 'Ada Lovelace',
	email: 'ada@example.com',
	householdId: 'household-1'
};

function createConnectionHarness(options?: {
	initialNow?: number;
	authMode?: 'local' | 'proxy' | 'oidc';
	blockPopups?: boolean;
	fetch?: (req: RecordedRequest) => Promise<Response> | Response;
}) {
	const pollEnv = createPollEnvironment(options?.initialNow ?? 10_000);
	const requests: RecordedRequest[] = [];
	const popups: MockPopup[] = [];
	const assignedUrls: string[] = [];
	let reloads = 0;

	const CustomDate = new Proxy(Date, {
		construct(target, args) {
			return args.length === 0 ? new target(pollEnv.now()) : Reflect.construct(target, args);
		},
		apply(_target, _thisArg, args) {
			return args.length === 0
				? new Date(pollEnv.now()).toString()
				: new Date(...(args as [string | number | Date])).toString();
		},
		get(target, prop, receiver) {
			if (prop === 'now') return () => pollEnv.now();
			return Reflect.get(target, prop, receiver);
		}
	});

	let handler =
		options?.fetch ??
		(async (req: RecordedRequest) => {
			if (req.url === '/api/models') return jsonResponse({ providers: [] });
			if (req.url.startsWith('/api/models?')) {
				return jsonResponse({ providers: [{ models: [] }] });
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				return jsonResponse({ configured: true, mode: 'device', accounts: [] });
			}
			return jsonResponse({ ok: true });
		});

	const modMap: Record<string, unknown> = {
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
		'#lib/focus.ts': focusMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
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
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/ai-connections.ts': {
			...aiConnectionsMod,
			startConnectionPoll: (pollOptions: ConnectionPollOptions) =>
				aiConnectionsMod.startConnectionPoll({
					document: pollEnv.document,
					now: pollEnv.now,
					setInterval: pollEnv.setInterval,
					clearInterval: pollEnv.clearInterval,
					...pollOptions
				})
		},
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/AccountDialogs.svelte': { default: noopComponent },
		'#lib/components/HouseholdDialogs.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const exports: { default?: any } = {};
	let api!: ConnectionHarnessApi;
	const storage = makeMemoryStorage();
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected +page.svelte dependency ${id}`);
		},
		Date: CustomDate,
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
		AbortController,
		AbortSignal,
		CSS: { escape: (value: string) => value },
		Promise,
		URL,
		Response,
		Request,
		crypto,
		console,
		setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
		clearTimeout,
		setInterval: pollEnv.setInterval,
		clearInterval: pollEnv.clearInterval,
		localStorage: storage,
		navigator: {
			onLine: true,
			clipboard: {
				writeText: async () => {}
			}
		},
		document: pollEnv.document,
		window: {
			location: {
				assign: (url: string) => assignedUrls.push(url),
				reload: () => {
					reloads++;
				}
			},
			scrollTo: () => {},
			open: (url: string, name: string, features: string) => {
				if (options?.blockPopups) return null;
				const popup: MockPopup = {
					url,
					name,
					features,
					closed: false,
					closeCalls: 0,
					location: { href: url },
					close() {
						popup.closeCalls++;
						popup.closed = true;
					}
				};
				popups.push(popup);
				return popup;
			}
		},
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			const body =
				typeof init?.body === 'string'
					? (JSON.parse(init.body) as Record<string, unknown>)
					: undefined;
			const recorded: RecordedRequest = { url, method, body };
			requests.push(recorded);
			return handler(recorded);
		}
	};
	sandbox.globalThis = sandbox;
	sandbox.__onConnectionHarnessInit = (instance: ConnectionHarnessApi) => {
		api = instance;
	};
	runInNewContext(clientScriptJs, sandbox);
	const dispose = svelteClient.effect_root(() => {
		exports.default(null, {
			data: {
				authMode: options?.authMode ?? 'local',
				loginUrl: null,
				logoutUrl: null
			}
		});
	});

	return {
		api,
		pollEnv,
		requests,
		popups,
		assignedUrls,
		get reloads() {
			return reloads;
		},
		setFetchHandler(next: (req: RecordedRequest) => Promise<Response> | Response) {
			handler = next;
		},
		dispose() {
			api.connectionPoll?.stop();
			dispose();
			statusMod.resetStatus();
		}
	};
}

test('reset and cancel helpers teardown polls, popups, and pending device logins while preserving PendingAIContinuation', async (t) => {
	const harness = createConnectionHarness({
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				if (harness.api.chatGPT.mode === 'device') {
					return jsonResponse({
						kind: 'device',
						loginId: `login-${harness.requests.filter((r) => r.body?.action === 'start').length}`,
						userCode: 'ABCD-1234',
						verificationUrl: 'https://auth.openai.com/codex/device',
						expiresAt: harness.pollEnv.now() + 60_000,
						interval: 5
					});
				}
				return jsonResponse({
					kind: 'oauth',
					authorizationUrl: 'https://auth.openai.com/authorize?state=1',
					expiresAt: harness.pollEnv.now() + CHATGPT_OAUTH_TTL_MS
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'cancel') {
				if (req.body.loginId === 'login-2') {
					return jsonResponse({ error: 'Session expired' }, 401);
				}
				return jsonResponse({ cancelled: true });
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'disconnect') {
				return jsonResponse({ remoteRevoked: true });
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				return jsonResponse(harness.api.chatGPT);
			}
			if (req.url === '/api/models') {
				return jsonResponse({
					providers: [{ id: 'openai', name: 'OpenAI', supported: true, models: [] }]
				});
			}
			return jsonResponse({ providers: [{ models: [] }] });
		}
	});
	t.after(() => harness.dispose());

	const continuation: PendingAIContinuation = { kind: 'import' };
	harness.api.user = TEST_USER;
	harness.api.modal = 'settings';
	harness.api.importSession.url = 'https://recipes.example/soup';
	harness.api.pendingAIContinuation = continuation;
	harness.api.kitchen.preferences.provider = 'chatgpt';
	harness.api.kitchen.preferences.model = 'gpt-5-codex';
	harness.api.kitchen.preferences.reasoning = { effort: 'high' };
	harness.api.chatGPT = { configured: true, mode: 'device', accounts: [] };

	// 1. Start device login -> changeConnection captures loginId, stops poll, cancels device, preserves continuation
	await harness.api.connectChatGPT();
	assert.equal(harness.api.connectionActive, true);
	assert.equal(harness.api.connectionBusy, true);
	assert.equal(harness.api.chatGPTDevice?.loginId, 'login-1');
	assert.equal(harness.api.connectionPoll?.active, true);
	const attemptAfterFirstStart = harness.api.connectionAttempt;

	// Selecting the already-active provider is a no-op
	await harness.api.changeConnection('chatgpt');
	assert.equal(harness.api.connectionAttempt, attemptAfterFirstStart);
	assert.equal(harness.api.chatGPTDevice?.loginId, 'login-1');

	// Changing to 'openai' resets attempt state, stops poll, and detaches cancel
	await harness.api.changeConnection('openai');
	await flushAsync();
	assert.equal(harness.api.connectionAttempt, attemptAfterFirstStart + 1);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTDevice, null);
	assert.equal(harness.api.connectionPoll, undefined);
	assert.equal(harness.api.kitchen.preferences.provider, 'openai');
	assert.equal(harness.api.kitchen.preferences.model, '');
	assert.equal(harness.api.kitchen.preferences.reasoning, undefined);
	assert.deepEqual(harness.api.pendingAIContinuation, continuation);
	assert.ok(
		harness.requests.some((r) => r.body?.action === 'cancel' && r.body.loginId === 'login-1')
	);

	const readApi = () => harness.api;

	// 2. cancelChatGPTDevice awaits cancel and ignores 401 errors while resetting state
	await harness.api.connectChatGPT();
	assert.equal(readApi().chatGPTDevice?.loginId, 'login-2');
	await harness.api.cancelChatGPTDevice();
	assert.equal(readApi().connectionActive, false);
	assert.equal(readApi().connectionBusy, false);
	assert.equal(readApi().chatGPTDevice, null);
	assert.equal(readApi().connectionPoll, undefined);
	assert.equal(readApi().error, '');
	assert.deepEqual(readApi().pendingAIContinuation, continuation);
	assert.ok(
		harness.requests.some((r) => r.body?.action === 'cancel' && r.body.loginId === 'login-2')
	);

	// 3. disconnectChatGPT omits optional reset flags so active polls and connectionActive stay untouched
	harness.api.chatGPT = {
		configured: true,
		mode: 'oauth',
		accounts: [
			{
				id: 'acct-1',
				label: 'Personal',
				planEnabled: true,
				connected: true,
				updatedAt: 100
			}
		]
	};
	harness.api.kitchen.preferences.provider = 'chatgpt';
	harness.api.kitchen.preferences.chatgptAccountId = 'acct-1';
	await harness.api.connectChatGPT();
	assert.equal(harness.popups.length, 1);
	assert.equal(readApi().connectionActive, true);
	assert.equal(readApi().connectionPoll?.active, true);
	const attemptDuringOAuth = readApi().connectionAttempt;

	await harness.api.disconnectChatGPT();
	assert.equal(readApi().connectionBusy, false);
	assert.equal(readApi().chatGPTAuthorizationUrl, '');
	assert.equal(readApi().chatGPTDevice, null);
	assert.equal(readApi().connectionActive, true);
	assert.equal(readApi().connectionAttempt, attemptDuringOAuth);
	assert.equal(readApi().connectionPoll?.active, true);
	assert.equal(harness.popups[0]?.closeCalls, 0);

	// 4. clearAIConnectionState stops poll, closes popup, and aborts active scoped workflows while keeping clearPendingAIState separate
	harness.api.apiKey = 'sk-secret';
	const owner = { userId: 'user-1', householdId: 'house-1' };
	const genAttempt = harness.api.generateWorkflow.start(owner, undefined);
	const nutAttempt = harness.api.nutritionWorkflow.start(owner, 'recipe-1');
	const searchAttempt = harness.api.searchWorkflow.start(owner, undefined);
	assert.ok(genAttempt && nutAttempt && searchAttempt);
	assert.equal(genAttempt.signal.aborted, false);
	assert.equal(nutAttempt.signal.aborted, false);
	assert.equal(searchAttempt.signal.aborted, false);
	assert.equal(readApi().generateBusy, true);
	assert.equal(readApi().nutritionBusy, true);
	assert.equal(readApi().searchBusy, true);
	harness.api.clearAIConnectionState();
	assert.equal(genAttempt.signal.aborted, true);
	assert.equal(nutAttempt.signal.aborted, true);
	assert.equal(searchAttempt.signal.aborted, true);
	assert.equal(readApi().generateBusy, false);
	assert.equal(readApi().nutritionBusy, false);
	assert.equal(readApi().searchBusy, false);
	assert.equal(readApi().connectionAttempt, attemptDuringOAuth + 1);
	assert.equal(readApi().connectionActive, false);
	assert.equal(readApi().connectionBusy, false);
	assert.equal(readApi().connectionPoll, undefined);
	assert.equal(readApi().connectionPopup, null);
	assert.equal(harness.popups[0]?.closeCalls, 1);
	assert.equal(readApi().apiKey, '');
	assert.deepEqual(JSON.parse(JSON.stringify(readApi().chatGPT)), {
		configured: false,
		mode: 'unavailable',
		accounts: []
	});
	assert.deepEqual(readApi().pendingAIContinuation, continuation);

	// 5. closeDialog from settings cancels active attempt and restores PendingAIContinuation when AI is ready
	harness.api.chatGPT = {
		configured: true,
		mode: 'device',
		accounts: [
			{ id: 'acct-ready', label: 'Ready', planEnabled: true, connected: true, updatedAt: 300 }
		]
	};
	harness.api.kitchen.preferences.provider = 'chatgpt';
	harness.api.kitchen.preferences.chatgptAccountId = 'acct-ready';
	harness.api.kitchen.preferences.model = 'gpt-5-codex';
	await harness.api.connectChatGPT('acct-ready');
	assert.equal(readApi().chatGPTDevice?.loginId, 'login-4');
	harness.api.closeDialog();
	await flushAsync();
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.chatGPTDevice, null);
	assert.ok(
		harness.requests.some((r) => r.body?.action === 'cancel' && r.body.loginId === 'login-4')
	);
	assert.equal(harness.api.modal, 'import');
	assert.equal(harness.api.importSession.url, 'https://recipes.example/soup');
	assert.equal(harness.api.pendingAIContinuation, null);

	harness.api.pendingAIContinuation = continuation;
	harness.api.clearPendingAIState();
	assert.equal(harness.api.pendingAIContinuation, null);
});

test('device login retries network/429/5xx outages before expiry, reconciles models on reconnect, and stops on 4xx or expiry', async (t) => {
	let pollAttempt = 0;
	let connectedAccountId = 'acct-same';
	let serverAccounts: ChatGPTAccountFixture[] = [
		{
			id: 'acct-same',
			label: 'Ada Personal',
			planEnabled: true,
			connected: true,
			updatedAt: 50
		}
	];
	let catalogModels: ConnectionModel[] = [
		{
			id: 'codex-mini',
			name: 'Codex Mini',
			vision: true,
			reasoning: { efforts: ['low', 'high'], toggle: false, budgetMin: 1024, budgetMax: 4096 }
		}
	];

	const harness = createConnectionHarness({
		initialNow: 1_000,
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				return jsonResponse({
					kind: 'device',
					loginId: 'dev-1',
					userCode: 'WXYZ-9999',
					verificationUrl: 'https://auth.openai.com/codex/device',
					expiresAt: harness.pollEnv.now() + 60_000,
					interval: 5
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'poll') {
				pollAttempt++;
				if (pollAttempt === 1) throw new TypeError('Failed to fetch');
				if (pollAttempt === 2) return jsonResponse({ error: 'Rate limited' }, 429);
				if (pollAttempt === 3) return jsonResponse({ error: 'Bad gateway' }, 502);
				if (pollAttempt === 4) return jsonResponse({ connected: false });
				return jsonResponse({ connected: true, accountId: connectedAccountId });
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				return jsonResponse({
					configured: true,
					mode: 'device',
					accounts: serverAccounts
				});
			}
			if (req.url === '/api/models') return jsonResponse({ providers: [] });
			if (req.url.startsWith('/api/models?connection=chatgpt')) {
				return jsonResponse({ providers: [{ models: catalogModels }] });
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => harness.dispose());

	harness.api.user = TEST_USER;
	harness.api.modal = 'settings';
	harness.api.chatGPT = { configured: true, mode: 'device', accounts: serverAccounts };
	harness.api.kitchen.preferences.provider = 'chatgpt';
	harness.api.kitchen.preferences.chatgptAccountId = 'acct-same';
	harness.api.kitchen.preferences.model = 'codex-mini';
	harness.api.kitchen.preferences.reasoning = {
		enabled: true, // unsupported (toggle: false) -> pruned
		effort: 'high', // supported -> kept
		budgetTokens: 9999 // > budgetMax -> pruned
	};

	await harness.api.connectChatGPT('acct-same');
	assert.equal(harness.popups.length, 0, 'device mode should not open a popup');
	const initialAttempt = harness.api.connectionAttempt;

	// Outage 1 (network TypeError without status), Outage 2 (429), Outage 3 (502), Poll 4 (not yet connected)
	for (let step = 1; step <= 4; step++) {
		await harness.pollEnv.tickAll();
		assert.equal(harness.api.connectionPoll?.active, true, `poll stays active on step ${step}`);
		assert.equal(harness.api.connectionActive, true);
		assert.equal(harness.api.connectionBusy, true);
		assert.equal(harness.api.chatGPTDevice?.loginId, 'dev-1');
		assert.equal(harness.api.error, '');
	}

	// Poll 5 succeeds -> keeps connectionAttempt unchanged, refreshes connections, reconciles model & reasoning
	await harness.pollEnv.tickAll();
	assert.equal(harness.api.connectionPoll?.active, false);
	assert.equal(harness.api.connectionAttempt, initialAttempt);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTDevice, null);
	assert.equal(harness.api.kitchen.preferences.chatgptAccountId, 'acct-same');
	assert.equal(harness.api.kitchen.preferences.model, 'codex-mini');
	assert.deepEqual(JSON.parse(JSON.stringify(harness.api.kitchen.preferences.reasoning)), {
		effort: 'high'
	});
	assert.equal(harness.api.toast, 'ChatGPT reconnected.');

	// Connecting a brand-new account (no accountId argument) resets previous model & reasoning
	connectedAccountId = 'acct-new';
	serverAccounts = [
		...serverAccounts,
		{ id: 'acct-new', label: 'Work', planEnabled: true, connected: true, updatedAt: 200 }
	];
	pollAttempt = 4;
	await harness.api.connectChatGPT();
	await harness.pollEnv.tickAll();
	assert.equal(harness.api.kitchen.preferences.chatgptAccountId, 'acct-new');
	assert.equal(harness.api.kitchen.preferences.model, '');
	assert.equal(harness.api.kitchen.preferences.reasoning, undefined);
	assert.equal(harness.api.toast, 'ChatGPT connected. Choose a model.');

	// Expiry stops polling with device expiration message
	harness.setFetchHandler(async (req) => {
		if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
			return jsonResponse({
				kind: 'device',
				loginId: 'dev-expire',
				userCode: 'EXPR-0001',
				verificationUrl: 'https://auth.openai.com/codex/device',
				expiresAt: harness.pollEnv.now() + 10_000,
				interval: 5
			});
		}
		if (req.url === '/api/connections/chatgpt' && req.body?.action === 'poll') {
			return jsonResponse({ connected: false });
		}
		return jsonResponse({ ok: true });
	});
	await harness.api.connectChatGPT();
	harness.pollEnv.advanceTime(10_000);
	await harness.pollEnv.tickAll();
	assert.equal(harness.api.connectionPoll?.active, false);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTDevice, null);
	assert.equal(harness.api.error, 'ChatGPT authorization expired. Start again.');

	// Non-retryable 400 error stops polling immediately
	harness.setFetchHandler(async (req) => {
		if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
			return jsonResponse({
				kind: 'device',
				loginId: 'dev-400',
				userCode: 'FAIL-0400',
				verificationUrl: 'https://auth.openai.com/codex/device',
				expiresAt: harness.pollEnv.now() + 60_000,
				interval: 5
			});
		}
		if (req.url === '/api/connections/chatgpt' && req.body?.action === 'poll') {
			return jsonResponse({ error: 'Device login invalidated.' }, 400);
		}
		return jsonResponse({ ok: true });
	});
	await harness.api.connectChatGPT();
	await harness.pollEnv.tickAll();
	assert.equal(harness.api.connectionPoll?.active, false);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTDevice, null);
	assert.equal(harness.api.error, 'Device login invalidated.');
});

test('OAuth popup polling handles personal account connection, manual close, host-only updates, expiry, and errors', async (t) => {
	let accounts: ChatGPTAccountFixture[] = [];
	let failRefresh = false;

	const harness = createConnectionHarness({
		initialNow: 5_000,
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				return jsonResponse({
					kind: 'oauth',
					authorizationUrl: 'https://auth.openai.com/oauth/authorize?client_id=test',
					expiresAt: harness.pollEnv.now() + CHATGPT_OAUTH_TTL_MS
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				if (failRefresh) return jsonResponse({ error: 'Connection check failed.' }, 503);
				return jsonResponse({
					configured: true,
					mode: 'oauth',
					accounts
				});
			}
			if (req.url === '/api/models') return jsonResponse({ providers: [] });
			if (req.url.startsWith('/api/models?connection=chatgpt')) {
				return jsonResponse({
					providers: [{ models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }] }]
				});
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => harness.dispose());

	harness.api.user = TEST_USER;
	harness.api.modal = 'settings';
	harness.api.chatGPT = { configured: true, mode: 'oauth', accounts: [] };

	// 1. Personal account connects (planEnabled: false) -> closes popup and notifies plan-disabled message
	await harness.api.connectChatGPT();
	const popup1 = harness.popups[0]!;
	assert.equal(popup1.location.href, 'https://auth.openai.com/oauth/authorize?client_id=test');
	assert.equal(
		harness.api.chatGPTAuthorizationUrl,
		'https://auth.openai.com/oauth/authorize?client_id=test'
	);
	assert.equal(harness.pollEnv.intervals.size, 1);
	assert.equal(
		[...harness.pollEnv.intervals.values()][0]?.intervalMs,
		CHATGPT_OAUTH_POLL_INTERVAL_MS
	);

	accounts = [
		{ id: 'acct-oauth', label: 'Ada', planEnabled: false, connected: true, updatedAt: 10 }
	];
	await harness.pollEnv.tickAll();
	assert.equal(popup1.closeCalls, 1);
	assert.equal(harness.api.connectionPopup, null);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTAuthorizationUrl, '');
	assert.equal(harness.api.kitchen.preferences.chatgptAccountId, 'acct-oauth');
	assert.equal(harness.api.toast, 'ChatGPT signed in. Enable plan usage to generate recipes.');

	// 2. Manual popup close without connectionChanged -> nulls connectionPopup without calling close()
	harness.api.chatGPT = { configured: true, mode: 'oauth', accounts };
	await harness.api.connectChatGPT();
	const popup2 = harness.popups[1]!;
	popup2.closed = true;
	await harness.pollEnv.tickAll();
	assert.equal(popup2.closeCalls, 0);
	assert.equal(harness.api.connectionPopup, null);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTAuthorizationUrl, '');
	assert.equal(
		harness.api.toast,
		'The authorization window closed. Your previous connection is unchanged.'
	);

	// 3. Host-only account change does not close popup prematurely or select HOST_CONNECTION_ID
	accounts = [
		...accounts,
		{ id: HOST_CONNECTION_ID, label: 'Host', planEnabled: true, connected: false, updatedAt: 20 }
	];
	harness.api.chatGPT = { configured: true, mode: 'oauth', accounts: accounts.slice(0, 1) };
	await harness.api.connectChatGPT();
	const popup3 = harness.popups[2]!;
	await harness.pollEnv.tickAll();
	assert.equal(popup3.closeCalls, 0);
	assert.equal(harness.api.connectionPopup, popup3);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.kitchen.preferences.chatgptAccountId, 'acct-oauth');

	// 4. OAuth timeout closes popup and surfaces timeout error
	harness.api.chatGPT = { configured: true, mode: 'oauth', accounts };
	await harness.api.connectChatGPT();
	const popup4 = harness.popups[3]!;
	harness.pollEnv.advanceTime(CHATGPT_OAUTH_TTL_MS);
	await harness.pollEnv.tickAll();
	assert.equal(popup4.closeCalls, 1);
	assert.equal(harness.api.connectionPopup, null);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTAuthorizationUrl, '');
	assert.equal(harness.api.error, 'The connection window timed out. Try connecting again.');

	// 5. OAuth poll error (unlike device flow) does not retry 503; stops and closes popup
	await harness.api.connectChatGPT();
	const popup5 = harness.popups[4]!;
	failRefresh = true;
	await harness.pollEnv.tickAll();
	assert.equal(popup5.closeCalls, 1);
	assert.equal(harness.api.connectionPopup, null);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.error, 'Connection check failed.');
});

test('superseding attempts and identity changes isolate local popups and guard stale device cancellations', async (t) => {
	const deferredStarts: Array<{
		resolve: (res: Response) => void;
		reject: (err: Error) => void;
	}> = [];

	const harness = createConnectionHarness({
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				return new Promise<Response>((resolve, reject) => {
					deferredStarts.push({ resolve, reject });
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'cancel') {
				return jsonResponse({ cancelled: true });
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => harness.dispose());

	harness.api.user = TEST_USER;
	harness.api.modal = 'settings';
	harness.api.chatGPT = { configured: true, mode: 'oauth', accounts: [] };

	// 1. Two overlapping OAuth start calls: late failure of first closes only popup1, preserving popup2
	const firstAttempt = harness.api.connectChatGPT();
	const popup1 = harness.popups[0]!;
	assert.equal(harness.api.connectionPopup, popup1);

	const secondAttempt = harness.api.connectChatGPT();
	const popup2 = harness.popups[1]!;
	assert.equal(popup1.closeCalls, 1, 'second connectChatGPT closes previous connectionPopup');
	assert.equal(harness.api.connectionPopup, popup2);

	deferredStarts[0]!.reject(new Error('Stale start failed'));
	await firstAttempt;
	assert.equal(popup2.closeCalls, 0, 'newer popup2 stays open when stale attempt fails');
	assert.equal(harness.api.connectionPopup, popup2);
	assert.equal(harness.api.connectionActive, true);
	assert.equal(harness.api.connectionBusy, true);
	assert.equal(harness.api.error, '');

	deferredStarts[1]!.resolve(
		jsonResponse({
			kind: 'oauth',
			authorizationUrl: 'https://auth.openai.com/oauth/authorize?attempt=2',
			expiresAt: harness.pollEnv.now() + CHATGPT_OAUTH_TTL_MS
		})
	);
	await secondAttempt;
	assert.equal(popup2.location.href, 'https://auth.openai.com/oauth/authorize?attempt=2');
	await harness.api.cancelChatGPTDevice();

	// 2. Stale device start cancels loginId when same owner is signed in, but skips cancel on owner change
	harness.api.chatGPT = { configured: true, mode: 'device', accounts: [] };
	const staleSameOwner = harness.api.connectChatGPT();
	harness.api.modal = ''; // leaving settings triggers effect -> cancelChatGPTDevice advances attempt
	svelte.flushSync?.();
	await flushAsync();

	deferredStarts[2]!.resolve(
		jsonResponse({
			kind: 'device',
			loginId: 'stale-same-owner',
			userCode: 'SAME-1111',
			verificationUrl: 'https://auth.openai.com/codex/device',
			expiresAt: harness.pollEnv.now() + 60_000,
			interval: 5
		})
	);
	await staleSameOwner;
	await flushAsync();
	assert.ok(
		harness.requests.some(
			(r) => r.body?.action === 'cancel' && r.body.loginId === 'stale-same-owner'
		),
		'cancels late device start when initiating owner is still signed in'
	);

	harness.api.modal = 'settings';
	const staleDifferentOwner = harness.api.connectChatGPT();
	harness.api.user = {
		id: 'user-2',
		name: 'Grace Hopper',
		email: 'grace@example.com',
		householdId: 'household-2'
	};
	deferredStarts[3]!.resolve(
		jsonResponse({
			kind: 'device',
			loginId: 'stale-other-owner',
			userCode: 'DIFF-2222',
			verificationUrl: 'https://auth.openai.com/codex/device',
			expiresAt: harness.pollEnv.now() + 60_000,
			interval: 5
		})
	);
	await staleDifferentOwner;
	await flushAsync();
	assert.equal(
		harness.requests.some(
			(r) => r.body?.action === 'cancel' && r.body.loginId === 'stale-other-owner'
		),
		false,
		'must not cancel previous user loginId under a different signed-in user'
	);
});

test('managed-auth session vs provider errors and blocked-popup OAuth preserve #101 invariants', async (t) => {
	let accounts: ChatGPTAccountFixture[] = [];
	let pollStatus: 'ok' | 'reauth_409' | 'host_503' | 'session_401' = 'ok';

	const blockedHarness = createConnectionHarness({
		authMode: 'proxy',
		blockPopups: true,
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				return jsonResponse({
					kind: 'oauth',
					authorizationUrl: 'https://auth.openai.com/oauth/authorize?blocked=1',
					expiresAt: blockedHarness.pollEnv.now() + CHATGPT_OAUTH_TTL_MS
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				if (pollStatus === 'reauth_409') {
					return jsonResponse(
						{ error: 'Reconnect your ChatGPT account.', code: 'chatgpt_reauth_required' },
						409
					);
				}
				if (pollStatus === 'host_503') {
					return jsonResponse(
						{ error: 'Host AI is temporarily unavailable.', code: 'host_ai_unavailable' },
						503
					);
				}
				if (pollStatus === 'session_401') {
					return jsonResponse({ error: 'Authentication required', code: 'session_expired' }, 401);
				}
				return jsonResponse({ configured: true, mode: 'oauth', accounts });
			}
			if (req.url === '/api/models') return jsonResponse({ providers: [] });
			if (req.url.startsWith('/api/models?connection=chatgpt')) {
				return jsonResponse({
					providers: [{ models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }] }]
				});
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => blockedHarness.dispose());

	blockedHarness.api.user = TEST_USER;
	blockedHarness.api.modal = 'settings';
	blockedHarness.api.importSession.url = 'https://recipes.example/focaccia';
	blockedHarness.api.chatGPT = { configured: true, mode: 'oauth', accounts: [] };

	// 1. Blocked popup keeps chatGPTAuthorizationUrl visible without navigating or clearing drafts
	await blockedHarness.api.connectChatGPT();
	assert.equal(blockedHarness.popups.length, 0);
	assert.equal(blockedHarness.api.connectionPopup, null);
	assert.equal(
		blockedHarness.api.chatGPTAuthorizationUrl,
		'https://auth.openai.com/oauth/authorize?blocked=1'
	);
	assert.deepEqual(blockedHarness.assignedUrls, []);
	assert.equal(blockedHarness.reloads, 0);
	assert.equal(blockedHarness.api.importSession.url, 'https://recipes.example/focaccia');

	accounts = [
		{ id: 'acct-blocked', label: 'Ada', planEnabled: true, connected: true, updatedAt: 42 }
	];
	await blockedHarness.pollEnv.tickAll();
	assert.equal(blockedHarness.api.connectionActive, false);
	assert.equal(blockedHarness.api.connectionBusy, false);
	assert.equal(blockedHarness.api.chatGPTAuthorizationUrl, '');
	assert.equal(blockedHarness.api.kitchen.preferences.chatgptAccountId, 'acct-blocked');
	assert.equal(blockedHarness.api.importSession.url, 'https://recipes.example/focaccia');
	assert.equal(blockedHarness.reloads, 0);

	// 2. Provider 409 / 503 errors under managedAuth preserve user and drafts with zero session reloads
	for (const nextStatus of ['reauth_409', 'host_503'] as const) {
		pollStatus = nextStatus;
		await blockedHarness.api.connectChatGPT('acct-blocked');
		await blockedHarness.pollEnv.tickAll();
		assert.equal(blockedHarness.api.user?.id, TEST_USER.id);
		assert.equal(blockedHarness.api.importSession.url, 'https://recipes.example/focaccia');
		assert.equal(blockedHarness.reloads, 0);
		assert.equal(blockedHarness.api.connectionPoll?.active, false);
	}

	// 3. True 401 session_expired under managedAuth clears identity, stops poll, closes popup, and reloads once
	const popupHarness = createConnectionHarness({
		authMode: 'proxy',
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				return jsonResponse({
					kind: 'oauth',
					authorizationUrl: 'https://auth.openai.com/oauth/authorize?session=1',
					expiresAt: popupHarness.pollEnv.now() + CHATGPT_OAUTH_TTL_MS
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				return jsonResponse({ error: 'Authentication required', code: 'session_expired' }, 401);
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => popupHarness.dispose());

	popupHarness.api.user = TEST_USER;
	popupHarness.api.modal = 'settings';
	popupHarness.api.chatGPT = { configured: true, mode: 'oauth', accounts: [] };

	await popupHarness.api.connectChatGPT();
	const sessionPopup = popupHarness.popups[0]!;
	await popupHarness.pollEnv.tickAll();
	assert.equal(popupHarness.api.user, null);
	assert.equal(popupHarness.reloads, 1);
	assert.equal(sessionPopup.closeCalls, 1);
	assert.equal(popupHarness.api.connectionPopup, null);
	assert.equal(popupHarness.api.connectionPoll, undefined);
	assert.equal(popupHarness.pollEnv.intervals.size, 0);
	assert.equal(popupHarness.pollEnv.listeners.size, 0);
});

test('connectChatGPT preserves #104 hidden-tab pause, visibility-return check, post-expiry completion, and modal-exit cleanup', async (t) => {
	let devicePolls = 0;
	let deviceConnected = false;

	const harness = createConnectionHarness({
		initialNow: 20_000,
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'start') {
				if (harness.api.chatGPT.mode === 'device') {
					return jsonResponse({
						kind: 'device',
						loginId: 'dev-vis',
						userCode: 'VISI-0104',
						verificationUrl: 'https://auth.openai.com/codex/device',
						expiresAt: harness.pollEnv.now() + 30_000,
						interval: 5
					});
				}
				return jsonResponse({
					kind: 'oauth',
					authorizationUrl: 'https://auth.openai.com/oauth/authorize?vis=1',
					expiresAt: harness.pollEnv.now() + CHATGPT_OAUTH_TTL_MS
				});
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'poll') {
				devicePolls++;
				return jsonResponse(
					deviceConnected ? { connected: true, accountId: 'acct-vis' } : { connected: false }
				);
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'cancel') {
				return jsonResponse({ cancelled: true });
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				return jsonResponse({
					configured: true,
					mode: harness.api.chatGPT.mode,
					accounts: deviceConnected
						? [{ id: 'acct-vis', label: 'Ada', planEnabled: true, connected: true, updatedAt: 99 }]
						: []
				});
			}
			if (req.url === '/api/models') return jsonResponse({ providers: [] });
			if (req.url.startsWith('/api/models?connection=chatgpt')) {
				return jsonResponse({
					providers: [{ models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }] }]
				});
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => harness.dispose());

	harness.api.user = TEST_USER;
	harness.api.modal = 'settings';
	harness.api.chatGPT = { configured: true, mode: 'device', accounts: [] };

	// 1. Hidden tab skips background interval ticks; returning after expiresAt runs final check and completes login
	await harness.api.connectChatGPT();
	assert.equal(harness.pollEnv.intervals.size, 1);
	assert.equal(harness.pollEnv.listeners.size, 1);

	harness.pollEnv.setHidden(true);
	await harness.pollEnv.tickAll();
	await harness.pollEnv.tickAll();
	assert.equal(devicePolls, 0, 'no background polls while document.hidden is true');

	deviceConnected = true;
	harness.pollEnv.advanceTime(45_000); // past 30s expiresAt while user was in the OpenAI tab
	harness.pollEnv.setHidden(false);
	await flushAsync(8);

	assert.equal(devicePolls, 1, 'runs immediate check upon returning to tab');
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTDevice, null);
	assert.equal(harness.api.error, '');
	assert.equal(harness.api.kitchen.preferences.chatgptAccountId, 'acct-vis');
	assert.equal(harness.pollEnv.intervals.size, 0);
	assert.equal(harness.pollEnv.listeners.size, 0);

	// 2. Transitioning modal out of settings (e.g. to 'delete') closes OAuth popup and clears poll + listener
	harness.api.chatGPT = { configured: true, mode: 'oauth', accounts: [] };
	await harness.api.connectChatGPT();
	const oauthPopup = harness.popups[0]!;
	assert.equal(harness.pollEnv.intervals.size, 1);
	assert.equal(harness.pollEnv.listeners.size, 1);

	harness.api.modal = 'delete';
	svelte.flushSync?.();
	await flushAsync();

	assert.equal(oauthPopup.closeCalls, 1);
	assert.equal(harness.api.connectionPopup, null);
	assert.equal(harness.api.connectionActive, false);
	assert.equal(harness.api.connectionBusy, false);
	assert.equal(harness.api.chatGPTAuthorizationUrl, '');
	assert.equal(harness.pollEnv.intervals.size, 0);
	assert.equal(harness.pollEnv.listeners.size, 0);
});

test('AIConnection stages inline confirmations for personal disconnect and host disable, preserves state on cancel/prop changes, and invokes disconnectChatGPT or setHost(false) only on confirm', async (t) => {
	let connectedAccounts: ChatGPTAccountFixture[] = [
		{ id: 'acct-1', label: 'Ada Personal', planEnabled: true, connected: true, updatedAt: 10 },
		{ id: 'acct-2', label: 'Ada Team', planEnabled: true, connected: true, updatedAt: 20 }
	];
	let hostState: { model: string } | null = { model: 'gpt-5-codex' };
	let failHostDisable: string | null = null;
	const hostPayloads: Array<Record<string, unknown>> = [];
	const disconnectPayloads: Array<Record<string, unknown>> = [];

	const harness = createConnectionHarness({
		fetch: async (req) => {
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'disconnect') {
				disconnectPayloads.push(req.body);
				const targetId = String(req.body.accountId ?? '');
				connectedAccounts = connectedAccounts.map((acct) =>
					acct.id === targetId ? { ...acct, connected: false } : acct
				);
				return jsonResponse({ ok: true, remoteRevoked: true });
			}
			if (req.url === '/api/connections/chatgpt' && req.body?.action === 'host') {
				hostPayloads.push(req.body);
				if (failHostDisable) return jsonResponse({ error: failHostDisable }, 500);
				hostState = req.body.model ? { model: String(req.body.model) } : null;
				return jsonResponse({ ok: true, host: hostState });
			}
			if (req.url === '/api/connections/chatgpt' && req.method === 'GET') {
				return jsonResponse({
					configured: true,
					mode: 'device',
					hostAdmin: true,
					host: hostState,
					accounts: connectedAccounts
				});
			}
			if (req.url === '/api/models') return jsonResponse({ providers: [] });
			if (req.url.startsWith('/api/models?connection=chatgpt')) {
				return jsonResponse({
					providers: [{ models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }] }]
				});
			}
			return jsonResponse({ ok: true });
		}
	});
	t.after(() => harness.dispose());

	const rawAiSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
	const aiInstanceStart = rawAiSource.indexOf('<script lang="ts">');
	const aiInstanceEnd = rawAiSource.indexOf('</script>', aiInstanceStart);
	const hookedAiSource =
		rawAiSource.slice(0, aiInstanceEnd) +
		`
	(globalThis as any).__onAIConnectionTestInit?.({
		get confirmingDisconnect() { return confirmingDisconnect; },
		set confirmingDisconnect(v: boolean) { confirmingDisconnect = v; },
		get confirmingHostDisable() { return confirmingHostDisable; },
		set confirmingHostDisable(v: boolean) { confirmingHostDisable = v; },
		get hostBusy() { return hostBusy; },
		get hostError() { return hostError; },
		setHost
	});
` +
		rawAiSource.slice(aiInstanceEnd);

	// 1. Verify rendered SSR banners and focusHandoff target/fallback contracts in AIConnection.svelte
	const ssrFocusTargets: Array<Record<string, unknown>> = [];
	const aiSsrJs = ts.transpileModule(
		compile(hookedAiSource, {
			filename: 'src/lib/components/AIConnection.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const aiSsrExports: { default?: any } = {};
	const aiSsrModMap: Record<string, unknown> = {
		svelte,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': {},
		'@lucide/svelte': iconProxy,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/focus.ts': focusMod,
		'#lib/form-validation.ts': formValidationMod,
		'#lib/motion.ts': { revealMotion: () => ({}) },
		'./FormField.svelte': { __esModule: true, default: noopComponent },
		'./HostAIDefault.svelte': { __esModule: true, default: noopComponent },
		'./SearchPicker.svelte': { __esModule: true, default: noopComponent }
	};
	const aiSsrSandbox: Record<string, unknown> = {
		exports: aiSsrExports,
		require: (id: string) => {
			if (id in aiSsrModMap) return aiSsrModMap[id];
			throw new Error(`Unexpected AIConnection SSR module ${id}`);
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		Error
	};
	aiSsrSandbox.globalThis = aiSsrSandbox;
	runInNewContext(aiSsrJs, aiSsrSandbox);
	const { render } = nodeRequire('svelte/server') as typeof import('svelte/server');

	aiSsrSandbox.__onAIConnectionTestInit = (ai: {
		confirmingDisconnect: boolean;
		confirmingHostDisable: boolean;
	}) => {
		ai.confirmingDisconnect = true;
		ai.confirmingHostDisable = true;
	};
	const stagedHtml = render(aiSsrExports.default, {
		props: {
			preferences: {
				...dataMod.createInitialState().preferences,
				provider: 'chatgpt',
				chatgptAccountId: 'acct-1',
				model: 'gpt-5-codex',
				usePersonalAI: true
			},
			apiKey: '',
			providers: [],
			accountModels: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }],
			chatGPT: {
				configured: true,
				mode: 'device',
				hostAdmin: true,
				host: { model: 'gpt-5-codex' },
				accounts: connectedAccounts
			},
			activeAccount: connectedAccounts[0],
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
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
	aiSsrSandbox.__onAIConnectionTestInit = undefined;
	assert.match(stagedHtml, /class="unsynced-exit-confirm" role="status"/);
	assert.match(
		stagedHtml,
		/Disable the host ChatGPT connection\? Stored host credentials will be removed/
	);
	assert.match(stagedHtml, /Keep host connection/);
	assert.match(
		stagedHtml,
		/Disconnect Ada Personal\? Stored ChatGPT\s+credentials will be removed/
	);
	assert.match(stagedHtml, /Keep connection/);
	assert.match(stagedHtml, /Disconnect account/);

	assert.match(
		rawAiSource,
		/within:\s*'\.device-login',\s*target:\s*'\.unsynced-exit-actions \.secondary',\s*fallback:\s*'#ai-connection-heading'/
	);
	assert.match(
		rawAiSource,
		/within:\s*'\.connection-setup',\s*target:\s*'\.connection-actions button\.danger',\s*fallback:\s*'\.connection-actions button'/
	);
	assert.match(
		rawAiSource,
		/within:\s*'\.connection-setup',\s*target:\s*'\.connection-actions button',\s*fallback:\s*'#ai-connection-heading'/
	);
	void ssrFocusTargets;

	// 2. Reactive AIConnection script state resets confirmingDisconnect / confirmingHostDisable when props change and executes mutations on confirm
	const aiScriptEnd = hookedAiSource.indexOf('</script>', aiInstanceStart) + '</script>'.length;
	const aiClientJs = ts.transpileModule(
		compile(hookedAiSource.slice(0, aiScriptEnd), {
			filename: 'src/lib/components/AIConnection.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	type AIClientApi = {
		confirmingDisconnect: boolean;
		confirmingHostDisable: boolean;
		readonly hostBusy: boolean;
		readonly hostError: string;
		setHost: (enabled: boolean) => Promise<void>;
	};
	let aiApi!: AIClientApi;
	const aiClientExports: { default?: any } = {};
	const aiClientModMap: Record<string, unknown> = {
		svelte,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/focus.ts': focusMod,
		'#lib/form-validation.ts': formValidationMod,
		'#lib/motion.ts': { revealMotion: () => ({}) },
		'./FormField.svelte': { __esModule: true, default: noopComponent },
		'./HostAIDefault.svelte': { __esModule: true, default: noopComponent },
		'./SearchPicker.svelte': { __esModule: true, default: noopComponent }
	};
	const aiClientSandbox: Record<string, unknown> = {
		exports: aiClientExports,
		require: (id: string) => {
			if (id in aiClientModMap) return aiClientModMap[id];
			throw new Error(`Unexpected AIConnection client module ${id}`);
		},
		fetch: async (url: string, init?: RequestInit) => {
			const body = init?.body
				? (JSON.parse(String(init.body)) as Record<string, unknown>)
				: undefined;
			hostPayloads.push(body ?? {});
			if (failHostDisable) return jsonResponse({ error: failHostDisable }, 500);
			hostState = body?.model ? { model: String(body.model) } : null;
			return jsonResponse({ ok: true, host: hostState });
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		Error
	};
	aiClientSandbox.globalThis = aiClientSandbox;
	aiClientSandbox.__onAIConnectionTestInit = (captured: AIClientApi) => {
		aiApi = captured;
	};
	runInNewContext(aiClientJs, aiClientSandbox);

	harness.api.user = TEST_USER;
	harness.api.modal = 'settings';
	harness.api.chatGPT = {
		configured: true,
		mode: 'device',
		hostAdmin: true,
		host: hostState,
		accounts: connectedAccounts
	};
	harness.api.kitchen.preferences.provider = 'chatgpt';
	harness.api.kitchen.preferences.chatgptAccountId = 'acct-1';
	harness.api.kitchen.preferences.model = 'gpt-5-codex';
	harness.api.kitchen.preferences.reasoning = { effort: 'high' };
	harness.api.kitchen.preferences.usePersonalAI = true;

	const svelteInternal = nodeRequire('svelte/internal/client') as {
		proxy: <T>(v: T) => T;
		get: <T>(s: unknown) => T;
		set: (s: unknown, v: unknown) => void;
		state: <T>(v: T) => unknown;
		effect_root: (fn: () => void) => () => void;
		flush: (fn?: () => void) => void;
	};
	const signedInSignal = svelteInternal.state(true);
	const activeAccountSignal = svelteInternal.state<ChatGPTAccountFixture | undefined>(
		connectedAccounts[0]
	);
	const chatGPTSignal = svelteInternal.state<ChatGPTStateFixture>({
		configured: true,
		mode: 'device',
		hostAdmin: true,
		host: hostState,
		accounts: connectedAccounts
	});
	const prefsProxy = svelteInternal.proxy({
		...dataMod.createInitialState().preferences,
		provider: 'chatgpt',
		chatgptAccountId: 'acct-1',
		model: 'gpt-5-codex',
		reasoning: { effort: 'high' },
		usePersonalAI: true
	});

	const disposeAi = svelteInternal.effect_root(() => {
		const props = {
			get preferences() {
				return prefsProxy;
			},
			set preferences(v) {
				Object.assign(prefsProxy, v);
			},
			apiKey: '',
			providers: [],
			accountModels: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }],
			get chatGPT() {
				return svelteInternal.get(chatGPTSignal);
			},
			get activeAccount() {
				return svelteInternal.get(activeAccountSignal);
			},
			get signedIn() {
				return svelteInternal.get(signedInSignal);
			},
			managedAuth: false,
			get busy() {
				return harness.api.connectionBusy;
			},
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => harness.api.disconnectChatGPT(),
			onrefresh: () => void harness.api.refreshAISettings(),
			onsignin: () => {}
		};
		aiClientExports.default({}, props);
	});
	t.after(() => disposeAi());
	svelteInternal.flush();

	// Staging and cancelling keeps credentials, model, and reasoning intact with zero network mutations
	aiApi.confirmingDisconnect = true;
	aiApi.confirmingHostDisable = true;
	svelteInternal.flush();
	assert.equal(aiApi.confirmingDisconnect, true);
	assert.equal(aiApi.confirmingHostDisable, true);
	assert.equal(disconnectPayloads.length, 0);
	assert.equal(hostPayloads.length, 0);

	aiApi.confirmingDisconnect = false;
	aiApi.confirmingHostDisable = false;
	svelteInternal.flush();
	assert.equal(harness.api.kitchen.preferences.model, 'gpt-5-codex');
	assert.deepEqual(JSON.parse(JSON.stringify(harness.api.kitchen.preferences.reasoning)), {
		effort: 'high'
	});

	// Switching ChatGPT accounts resets confirmingDisconnect
	aiApi.confirmingDisconnect = true;
	svelteInternal.flush();
	assert.equal(aiApi.confirmingDisconnect, true);
	svelteInternal.set(activeAccountSignal, connectedAccounts[1]);
	svelteInternal.flush();
	assert.equal(aiApi.confirmingDisconnect, false);

	// Switching back and changing provider resets confirmingDisconnect
	svelteInternal.set(activeAccountSignal, connectedAccounts[0]);
	svelteInternal.flush();
	aiApi.confirmingDisconnect = true;
	svelteInternal.flush();
	prefsProxy.provider = 'openai';
	svelteInternal.flush();
	assert.equal(aiApi.confirmingDisconnect, false);
	prefsProxy.provider = 'chatgpt';
	svelteInternal.flush();

	// Signing out resets both confirmingDisconnect and confirmingHostDisable
	aiApi.confirmingDisconnect = true;
	aiApi.confirmingHostDisable = true;
	svelteInternal.flush();
	svelteInternal.set(signedInSignal, false);
	svelteInternal.flush();
	assert.equal(aiApi.confirmingDisconnect, false);
	assert.equal(aiApi.confirmingHostDisable, false);
	svelteInternal.set(signedInSignal, true);
	svelteInternal.flush();

	// Host disable failure keeps confirmingHostDisable open and surfaces hostError; confirmed retry clears host
	aiApi.confirmingHostDisable = true;
	failHostDisable = 'Host credential store busy.';
	await aiApi.setHost(false);
	svelteInternal.flush();
	assert.equal(hostPayloads.length, 1);
	assert.equal(aiApi.hostError, 'Host credential store busy.');
	assert.equal(aiApi.confirmingHostDisable, true);

	failHostDisable = null;
	await aiApi.setHost(false);
	await flushAsync();
	svelteInternal.set(chatGPTSignal, {
		configured: true,
		mode: 'device',
		hostAdmin: true,
		host: null,
		accounts: connectedAccounts
	});
	svelteInternal.flush();
	assert.equal(hostPayloads.length, 2);
	assert.equal(aiApi.hostError, '');
	assert.equal(aiApi.confirmingHostDisable, false);
	assert.equal(harness.api.chatGPT.host, null);

	// Confirmed personal disconnect revokes credentials, clears preferences.model and preferences.reasoning, and resets confirmingDisconnect
	aiApi.confirmingDisconnect = true;
	svelteInternal.flush();
	await harness.api.disconnectChatGPT();
	svelteInternal.set(
		activeAccountSignal,
		connectedAccounts.find((a) => a.id === 'acct-1')
	);
	svelteInternal.flush();
	assert.equal(disconnectPayloads.length, 1);
	assert.equal(disconnectPayloads[0]?.accountId, 'acct-1');
	assert.equal(harness.api.kitchen.preferences.model, '');
	assert.equal(harness.api.kitchen.preferences.reasoning, undefined);
	assert.equal(aiApi.confirmingDisconnect, false);
});

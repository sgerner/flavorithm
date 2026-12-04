import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compile, parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import ts from 'typescript';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import {
	SCAN_PHOTO_ACCEPT,
	SCAN_PHOTO_MIME_TYPES,
	applyGenerateGuestFilters,
	captureGenerateGuestFilters,
	hasAIConnection,
	isSupportedScanPhotoType,
	resolvePostSetupAction,
	shouldOpenPantryOnScanError,
	shouldOpenPantryOnScanSuccess,
	transitionButlerOwner,
	type PendingAIContinuation
} from '../src/lib/ai-continuation.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import { defaultPreferences } from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import type { ResumeDialog } from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const userA: User = {
	id: 'user-a',
	householdId: 'house-a',
	name: 'Ada Lovelace',
	email: 'ada@example.test'
};

const userB: User = {
	id: 'user-b',
	householdId: 'house-b',
	name: 'Grace Hopper',
	email: 'grace@example.test'
};

test('hasAIConnection enforces sign-in, model selection, and active key or ChatGPT plan', () => {
	assert.equal(
		hasAIConnection({
			user: null,
			preferences: { provider: 'openai', model: 'gpt-4o-mini' },
			apiKey: 'sk-test'
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: { provider: 'openai', model: 'gpt-4o-mini' },
			apiKey: ''
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: { provider: 'openai', model: '' },
			apiKey: 'sk-test'
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: { provider: 'openai', model: 'gpt-4o-mini' },
			apiKey: 'sk-test'
		}),
		true
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: { provider: 'chatgpt', model: 'gpt-5-codex' },
			apiKey: '',
			activeChatGPTAccount: { connected: true, planEnabled: false }
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: { provider: 'chatgpt', model: 'gpt-5-codex' },
			apiKey: '',
			activeChatGPTAccount: { connected: true, planEnabled: true }
		}),
		true
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: { provider: 'openai', model: '' },
			apiKey: '',
			usingHostAI: true
		}),
		true
	);
	assert.equal(
		hasAIConnection({
			user: null,
			preferences: { provider: 'openai', model: '' },
			apiKey: '',
			usingHostAI: true
		}),
		false
	);
});

test('resolvePostSetupAction chains Settings when AI is unready and resumes all five workflows when ready', () => {
	assert.equal(resolvePostSetupAction(null, false), 'none');
	assert.equal(resolvePostSetupAction(null, true), 'none');

	const continuations: PendingAIContinuation[] = [
		{ kind: 'import' },
		{ kind: 'generate', prompt: 'Spicy tofu stir-fry', guestFilters: { diet: 'Vegan' } },
		{ kind: 'butler', prompt: 'Plan dinners for the week using my pantry.' },
		{ kind: 'scan', returnToPantryModal: true },
		{ kind: 'nutrition', recipeId: 'lemon-herb-chicken', servings: 4 }
	];

	for (const continuation of continuations) {
		assert.equal(resolvePostSetupAction(continuation, false), 'settings');
		assert.equal(resolvePostSetupAction(continuation, true), 'resume');
	}
});

test('scan MIME allowlist matches hidden file input accept attribute and excludes gif', () => {
	assert.deepEqual(SCAN_PHOTO_MIME_TYPES, ['image/jpeg', 'image/png', 'image/webp']);
	assert.equal(SCAN_PHOTO_ACCEPT, 'image/jpeg,image/png,image/webp');
	assert.equal(isSupportedScanPhotoType('image/jpeg'), true);
	assert.equal(isSupportedScanPhotoType('IMAGE/PNG'), true);
	assert.equal(isSupportedScanPhotoType('image/webp'), true);
	assert.equal(isSupportedScanPhotoType('image/gif'), false);
	assert.equal(isSupportedScanPhotoType(''), false);
	assert.equal(isSupportedScanPhotoType('application/pdf'), false);
});

test('shouldOpenPantryOnScanError guards unrelated modals, overlays, aborts, and non-pantry pages', () => {
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: true,
			modal: 'pantry',
			page: 'pantry',
			hasOverlay: false,
			fromContinuation: true
		}),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: false,
			modal: 'pantry',
			page: 'discover',
			hasOverlay: false,
			fromContinuation: false
		}),
		true
	);
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: false,
			modal: 'settings',
			page: 'pantry',
			hasOverlay: false,
			fromContinuation: true
		}),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: false,
			modal: '',
			page: 'pantry',
			hasOverlay: true,
			fromContinuation: true
		}),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: false,
			modal: '',
			page: 'pantry',
			hasOverlay: false,
			fromContinuation: false
		}),
		true
	);
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: false,
			modal: '',
			page: 'discover',
			hasOverlay: false,
			fromContinuation: false
		}),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanError({
			aborted: false,
			modal: '',
			page: 'discover',
			hasOverlay: false,
			fromContinuation: true
		}),
		true
	);
});

test('guest dietary filter overrides in Generate recipes preserve customized fields without clobbering saved account preferences', () => {
	assert.equal(captureGenerateGuestFilters(defaultPreferences, defaultPreferences), undefined);

	const guestEdited = {
		maxTime: 30,
		diet: 'Vegan',
		allergies: defaultPreferences.allergies
	};
	const captured = captureGenerateGuestFilters(guestEdited, defaultPreferences);
	assert.deepEqual(captured, { maxTime: 30, diet: 'Vegan' });

	const savedAccountPreferences = {
		maxTime: 60,
		diet: 'none',
		allergies: 'shellfish, peanuts'
	};
	applyGenerateGuestFilters(savedAccountPreferences, captured);
	assert.deepEqual(savedAccountPreferences, {
		maxTime: 30,
		diet: 'Vegan',
		allergies: 'shellfish, peanuts'
	});
});

test('transitionButlerOwner preserves only pending prompt from guest to signed-in owner and clears transcripts', () => {
	const fromDraft = transitionButlerOwner('guest:', 'user-a:house-a', {
		messages: [{ id: 1, role: 'user', content: 'Old guest turn' }],
		recipeDrafts: [{ id: 'draft-1' }],
		draft: 'What can I cook with chickpeas tonight?',
		error: 'Sign in first',
		failedPrompt: 'Fallback prompt',
		applying: '1:a'
	});
	assert.deepEqual(fromDraft, {
		messages: [],
		recipeDrafts: [],
		draft: 'What can I cook with chickpeas tonight?',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const fromFailedPrompt = transitionButlerOwner('guest:', 'user-a:house-a', {
		messages: [{ id: 1, role: 'user', content: 'Plan dinners for the week.' }],
		recipeDrafts: [{ id: 'draft-1' }],
		draft: '',
		error: 'Sign in and connect a model in Settings to speak with Basil.',
		failedPrompt: 'Plan dinners for the week.',
		applying: ''
	});
	assert.deepEqual(fromFailedPrompt, {
		messages: [],
		recipeDrafts: [],
		draft: 'Plan dinners for the week.',
		error: '',
		failedPrompt: '',
		applying: ''
	});
});

test('transitionButlerOwner wipes messages, draft, failedPrompt, and recipeDrafts when switching between signed-in accounts or signing out', () => {
	const populated = {
		messages: [
			{ id: 1, role: 'user', content: 'Private recipe request' },
			{ id: 2, role: 'assistant', content: 'Private reply', actions: [{ id: 'act-1' }] }
		],
		recipeDrafts: [{ id: 'secret-recipe' }],
		draft: 'Unfinished private prompt',
		error: 'Temporary error',
		failedPrompt: 'Failed private prompt',
		applying: '2:act-1'
	};

	const switchedAccount = transitionButlerOwner('user-a:house-a', 'user-b:house-b', populated);
	assert.deepEqual(switchedAccount, {
		messages: [],
		recipeDrafts: [],
		draft: '',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const switchedHousehold = transitionButlerOwner('user-a:house-a', 'user-a:house-b', populated);
	assert.deepEqual(switchedHousehold, {
		messages: [],
		recipeDrafts: [],
		draft: '',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const signedOut = transitionButlerOwner('user-a:house-a', 'guest:', populated);
	assert.deepEqual(signedOut, {
		messages: [],
		recipeDrafts: [],
		draft: '',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const nextUserAfterSignOut = transitionButlerOwner('guest:', 'user-b:house-b', signedOut);
	assert.deepEqual(nextUserAfterSignOut, {
		messages: [],
		recipeDrafts: [],
		draft: '',
		error: '',
		failedPrompt: '',
		applying: ''
	});
});

// ---------------------------------------------------------------------------
// Reactive +page.svelte VM harness for integration coverage of page workflows
// ---------------------------------------------------------------------------

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectContinuationHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts"> in +page.svelte');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script> for instance script');
	const hook = `
	(globalThis as any).__onPageContinuationInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get mobileNav() { return mobileNav; },
		set mobileNav(value: boolean) { mobileNav = value; },
		get prompt() { return prompt; },
		set prompt(value: string) { prompt = value; },
		get apiKey() { return apiKey; },
		set apiKey(value: string) { apiKey = value; },
		get pendingAIContinuation() { return pendingAIContinuation; },
		set pendingAIContinuation(value: PendingAIContinuation | null) { pendingAIContinuation = value; },
		get stagedScanFile() { return stagedScanFile; },
		set stagedScanFile(value: File | null) { stagedScanFile = value; },
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		get importSession() { return importSession; },
		set importSession(value: any) { importSession = value; },
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(value: ResumeDialog) { resumeDialog = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selected = value; },
		get selectedMealServings() { return selectedMealServings; },
		set selectedMealServings(value: number | undefined) { selectedMealServings = value; },
		get selectedDetailTab() { return selectedDetailTab; },
		set selectedDetailTab(value: 'recipe' | 'nutrition') { selectedDetailTab = value; },
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(value: Recipe | null) { editingRecipe = value; },
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(value: 'create' | 'edit') { editingRecipeMode = value; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(value: boolean) { butlerOpen = value; },
		get scanBusy() { return scanBusy; },
		set scanBusy(value: boolean) { scanBusy = value; },
		get voiceBusy() { return voiceBusy; },
		get voiceStarting() { return voiceStarting; },
		get voiceTarget() { return voiceTarget; },
		get voiceRetained() { return voiceRetained; },
		set voiceRetained(value: boolean) { voiceRetained = value; },
		setVoiceCapture(value: any) { voiceCapture = value; },
		get editingShoppingDraft() { return editingShoppingDraft; },
		set editingShoppingDraft(value: any) { editingShoppingDraft = value; },
		setButlerChat(value: any) { butlerChat = value; },
		setRecipeEditor(value: any) { recipeEditor = value; },
		setImageInput(value: any) { imageInput = value; },
		get runtimeAuthMode() { return runtimeAuthMode; },
		set runtimeAuthMode(value: 'local' | 'oidc' | 'proxy' | 'invalid' | null) { runtimeAuthMode = value; },
		get runtimeLogoutUrl() { return runtimeLogoutUrl; },
		set runtimeLogoutUrl(value: string | null) { runtimeLogoutUrl = value; },
		get authMetadataLoaded() { return authMetadataLoaded; },
		set authMetadataLoaded(value: boolean) { authMetadataLoaded = value; },
		get toastMessage() { return toast; },
		get toastUndo() { return toastUndo; },
		get toastActionLabel() { return toastActionLabel; },
		get editingShoppingId() { return editingShoppingId; },
		get error() { return error; },
		set error(value: string) { error = value; },
		get busy() { return busy; },
		set busy(value: boolean) { busy = value; },
		get householdBusy() { return householdBusy; },
		set householdBusy(value: boolean) { householdBusy = value; },
		get syncing() { return syncing; },
		get formSubmitted() { return formSubmitted; },
		set formSubmitted(value: boolean) { formSubmitted = value; },
		get stateEtag() { return stateEtag; },
		set stateEtag(value: string | null) { stateEtag = value; },
		get members() { return members; },
		set members(value: HouseholdMember[]) { members = value; },
		get householdInvites() { return householdInvites; },
		set householdInvites(value: HouseholdInvite[]) { householdInvites = value; },
		get canManageHousehold() { return canManageHousehold; },
		set canManageHousehold(value: boolean) { canManageHousehold = value; },
		get memberToRemove() { return memberToRemove; },
		set memberToRemove(value: HouseholdMember | null) { memberToRemove = value; },
		get inviteCode() { return inviteCode; },
		set inviteCode(value: string) { inviteCode = value; },
		get currentInviteId() { return currentInviteId; },
		set currentInviteId(value: string) { currentInviteId = value; },
		get joinCode() { return joinCode; },
		set joinCode(value: string) { joinCode = value; },
		setDialogFormEl(value: any) { dialogFormEl = value; },
		setKitchenSync(value: any) { kitchenSync = value; },
		notify,
		dismissToast,
		trackToastClearance,
		startEditingShoppingItem,
		handleWindowFocusIn,
		isAIReady,
		restoreAIContinuation,
		dismissAIContinuation,
		closeDialog,
		generate,
		askButler,
		captureImport,
		refreshNutrition,
		scan,
		scanPantryPhoto,
		cancelScan,
		addIngredients,
		savePantryEdit,
		startPantryEdit,
		navigate,
		restockPantryItems,
		applyButler,
		openButlerControl,
		commitInlineEdits,
		dictate,
		dictateRecipe,
		dictateShopping,
		startDictation,
		retryVoiceTranscription,
		logout,
		set deletePassword(value: string) { deletePassword = value; },
		deleteAccount,
		clearManagedIdentity,
		refreshAuth,
		handleWindowKeydown,
		applyHouseholdRoster,
		refreshHousehold,
		household,
		invite,
		revokeInvite,
		askRemoveMember,
		confirmRemoveMember,
		openLeaveHousehold,
		join,
		leaveHousehold
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectContinuationHook(rawPageSource);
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

type PageContinuationApi = {
	kitchen: AppState;
	user: User | null;
	page: string;
	modal: string;
	mobileNav: boolean;
	prompt: string;
	apiKey: string;
	pendingAIContinuation: PendingAIContinuation | null;
	stagedScanFile: File | null;
	pantryInput: string;
	pantryDraft: PantryDraft | null;
	importSession: {
		url: string;
		text: string;
		photo: string;
		photoName: string;
		draft: Recipe | null;
		baseline: Recipe | null;
		assumptions: string[];
	};
	resumeDialog: ResumeDialog;
	selected: Recipe | null;
	selectedMealServings: number | undefined;
	selectedDetailTab: 'recipe' | 'nutrition';
	editingRecipe: Recipe | null;
	editingRecipeMode: 'create' | 'edit';
	butlerOpen: boolean;
	scanBusy: boolean;
	readonly voiceBusy: boolean;
	readonly voiceStarting: boolean;
	readonly voiceTarget: string;
	voiceRetained: boolean;
	setVoiceCapture: (value: unknown) => void;
	editingShoppingDraft: {
		id: string;
		name: string;
		quantity: number | null;
		unit: string;
	} | null;
	setButlerChat: (value: {
		close?: () => Promise<void>;
		reopen?: (prompt?: string) => Promise<void>;
	}) => void;
	setRecipeEditor: (value: { requestCancel?: () => Promise<void> } | undefined) => void;
	setImageInput: (value: { value: string; files?: File[]; click?: () => void }) => void;
	runtimeAuthMode: 'local' | 'oidc' | 'proxy' | 'invalid' | null;
	runtimeLogoutUrl: string | null;
	authMetadataLoaded: boolean;
	readonly toastMessage: string;
	readonly toastUndo: (() => void) | null;
	readonly toastActionLabel: string;
	readonly editingShoppingId: string;
	error: string;
	busy: boolean;
	householdBusy: boolean;
	readonly syncing: boolean;
	formSubmitted: boolean;
	stateEtag: string | null;
	members: { id: string; name: string; email: string; role: string }[];
	householdInvites: { inviteId: string; expiresAt: number }[];
	canManageHousehold: boolean;
	memberToRemove: { id: string; name: string; email: string; role: string } | null;
	inviteCode: string;
	currentInviteId: string;
	joinCode: string;
	setDialogFormEl: (value: unknown) => void;
	setKitchenSync: (value: unknown) => void;
	notify: (message: string, undo?: () => void, actionLabel?: string) => void;
	dismissToast: (forceRestoreFocus?: boolean, restoreFromBody?: boolean) => void;
	trackToastClearance: (
		node: HTMLElement,
		message?: string
	) => { update: () => void; destroy: () => void };
	startEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	handleWindowFocusIn: (event: FocusEvent) => void;
	isAIReady: () => boolean;
	restoreAIContinuation: () => void;
	dismissAIContinuation: () => void;
	closeDialog: () => void;
	generate: () => Promise<void>;
	askButler: (
		message: string,
		history: { role: 'user' | 'assistant'; content: string }[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<{ reply: string; commands: unknown[] } | null>;
	captureImport: (
		input: { url?: string; prompt: string; image?: string },
		signal: AbortSignal
	) => Promise<unknown>;
	refreshNutrition: () => Promise<void>;
	scan: (event: Event) => Promise<void>;
	scanPantryPhoto: (file: File, fromContinuation?: boolean) => Promise<void>;
	cancelScan: (silent?: boolean) => void;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<void>;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	navigate: (id: string) => void;
	restockPantryItems: (selectedIds?: string[]) => void;
	applyButler: (commands: unknown[], expectedSnapshot: string) => string;
	openButlerControl: (target: string) => void;
	commitInlineEdits: () => void;
	dictate: () => void;
	dictateRecipe: () => void;
	dictateShopping: () => void;
	startDictation: (target: 'pantry' | 'import' | 'shopping') => Promise<void>;
	retryVoiceTranscription: () => Promise<void>;
	logout: () => Promise<void>;
	deletePassword: string;
	deleteAccount: (event: SubmitEvent) => Promise<void>;
	clearManagedIdentity: () => void;
	refreshAuth: () => Promise<unknown>;
	handleWindowKeydown: (event: KeyboardEvent) => void;
	applyHouseholdRoster: (data: {
		members?: { id: string; name: string; email: string; role: string }[];
		invites?: { inviteId: string; expiresAt: number }[];
		canManage?: boolean;
	}) => void;
	refreshHousehold: () => Promise<unknown>;
	household: () => Promise<void>;
	invite: () => Promise<void>;
	revokeInvite: (inviteId: string) => Promise<void>;
	askRemoveMember: (member: { id: string; name: string; email: string; role: string }) => void;
	confirmRemoveMember: () => Promise<void>;
	openLeaveHousehold: () => Promise<void>;
	join: (eventOrConfirm?: SubmitEvent | boolean) => Promise<void>;
	leaveHousehold: () => Promise<void>;
};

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

function createReactivePage(options?: {
	fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	preparePhotoImpl?: (file: File, opts?: { signal?: AbortSignal }) => Promise<string>;
	documentImpl?: Record<string, unknown>;
	windowImpl?: Record<string, unknown>;
	ResizeObserverImpl?: unknown;
}) {
	const preparePhoto =
		options?.preparePhotoImpl ??
		(async (_file: File, opts?: { signal?: AbortSignal }) => {
			opts?.signal?.throwIfAborted();
			return 'data:image/jpeg;base64,dGVzdA==';
		});
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/cover-upload.ts': {
			...coverUploadMod,
			prepareAIPhoto: preparePhoto
		},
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
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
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

	const exports: { default?: any } = {};
	let api!: PageContinuationApi;
	const assignedUrls: string[] = [];
	const reopenedPrompts: string[] = [];
	let butlerCloseCalls = 0;
	const imageInputStub = { value: '', files: [] as File[] };
	const storage = makeMemoryStorage();
	const defaultFetch = async (input: string | URL | Request) => {
		const url = String(input);
		if (url.endsWith('/api/auth')) {
			return new Response(
				JSON.stringify({
					user: api?.user ?? null,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
		if (url.endsWith('/api/state')) {
			return new Response(JSON.stringify({ state: api?.kitchen ?? null }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		return new Response(
			JSON.stringify({
				ok: true,
				providers: [],
				accounts: [],
				configured: false,
				mode: 'unavailable'
			}),
			{
				status: 200,
				headers: { 'content-type': 'application/json' }
			}
		);
	};

	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected page dependency ${id}`);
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
		DOMException,
		AbortController,
		AbortSignal,
		CSS: { escape: (value: string) => value },
		File,
		Blob,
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
		localStorage: storage,
		navigator: { onLine: true },
		document: options?.documentImpl ?? {
			getElementById: () => null,
			querySelector: () => null
		},
		window: options?.windowImpl ?? {
			location: {
				assign: (url: string) => assignedUrls.push(url),
				reload: () => {}
			},
			scrollTo: () => {}
		},
		...(options?.ResizeObserverImpl !== undefined
			? { ResizeObserver: options.ResizeObserverImpl }
			: {}),
		fetch: options?.fetchImpl ?? defaultFetch
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPageContinuationInit = (instance: PageContinuationApi) => {
		api = instance;
	};
	runInNewContext(clientScriptJs, sandbox);
	const dispose = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	api.setImageInput(imageInputStub);
	api.setButlerChat({
		close: async () => {
			butlerCloseCalls++;
			api.butlerOpen = false;
		},
		reopen: async (fallbackPrompt = '') => {
			reopenedPrompts.push(fallbackPrompt);
			api.butlerOpen = true;
		}
	});
	return {
		api,
		assignedUrls,
		reopenedPrompts,
		getButlerCloseCalls: () => butlerCloseCalls,
		imageInputStub,
		storage,
		dispose
	};
}

test('+page.svelte file input binds accept to SCAN_PHOTO_ACCEPT', () => {
	assert.match(rawPageSource, /type="file"\s+accept=\{SCAN_PHOTO_ACCEPT\}/);
});

test('restoreAIContinuation and closeDialog resume all five workflows when AI is ready', async () => {
	let aiCalls = 0;
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				aiCalls++;
				return new Response(
					JSON.stringify({
						ingredients: [
							{ name: 'Roma tomatoes', quantity: 4, unit: 'whole', category: 'Produce' }
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					configured: false,
					mode: 'unavailable'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});

	try {
		const { api, reopenedPrompts } = harness;
		const recipe = makeRecipe('herb-pasta', 'Herb Pasta');
		api.kitchen.recipes = [recipe];
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready-key';
		assert.equal(api.isAIReady(), true);

		// 1. import continuation
		api.importSession = {
			...api.importSession,
			url: 'https://example.test/pasta',
			text: '200g pasta'
		};
		api.pendingAIContinuation = { kind: 'import' };
		api.modal = 'settings';
		api.closeDialog();
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importSession.url, 'https://example.test/pasta');

		// 2. generate continuation
		api.prompt = '';
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Smoky lentil tacos' };
		api.modal = 'settings';
		api.closeDialog();
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Smoky lentil tacos');
		assert.equal(api.pendingAIContinuation, null);

		// 3. butler continuation
		api.butlerOpen = false;
		api.pendingAIContinuation = { kind: 'butler', prompt: 'Plan three quick dinners.' };
		api.modal = 'settings';
		api.closeDialog();
		await Promise.resolve();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, true);
		assert.deepEqual(reopenedPrompts, ['Plan three quick dinners.']);
		assert.equal(api.pendingAIContinuation, null);
		api.butlerOpen = false;

		// 4. scan continuation auto-runs vision recognition and populates pantryInput
		const photo = new File([new Uint8Array([1, 2, 3])], 'farmers-market.jpg', {
			type: 'image/jpeg'
		});
		api.stagedScanFile = photo;
		api.pantryInput = '';
		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: false };
		api.modal = 'settings';
		api.closeDialog();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 1);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.pendingAIContinuation, null);
		assert.match(api.pantryInput, /4 each Roma tomatoes \[Produce\]/);

		// 5. nutrition continuation restores RecipeDetail on Nutrition facts tab
		api.selected = null;
		api.selectedMealServings = undefined;
		api.selectedDetailTab = 'recipe';
		api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'herb-pasta', servings: 6 };
		api.modal = 'settings';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal((api.selected as Recipe | null)?.id, 'herb-pasta');
		assert.equal(api.selectedMealServings, 6);
		assert.equal(api.selectedDetailTab, 'nutrition');
		assert.equal(api.pendingAIContinuation, null);

		// Missing recipe ID falls back safely
		api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'deleted-recipe', servings: 3 };
		api.modal = 'settings';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.selectedDetailTab, 'recipe');
	} finally {
		harness.dispose();
	}
});

test('closeDialog guards pending continuations when Settings or Auth closes without AI readiness', async () => {
	const harness = createReactivePage();
	try {
		const { api, reopenedPrompts } = harness;
		const recipe = makeRecipe('lemon-salmon', 'Lemon Salmon');
		api.kitchen.recipes = [recipe];
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = '';
		assert.equal(api.isAIReady(), false);

		// generate: preserves prompt in state without trapping user back in Generate modal
		api.prompt = 'Crisp chickpea flatbread';
		api.modal = 'generate';
		await api.generate();
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt: 'Crisp chickpea flatbread'
		});
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.prompt, 'Crisp chickpea flatbread');
		assert.equal(api.pendingAIContinuation, null);

		// butler: closes Settings cleanly without reopening AI-only Basil drawer
		api.butlerOpen = true;
		const butlerResult = await api.askButler('Suggest a soup.', []);
		assert.equal(butlerResult, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.butlerOpen, false);
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, false);
		assert.deepEqual(reopenedPrompts, []);
		assert.equal(api.pendingAIContinuation, null);

		// scan initiated outside pantry modal: clears stagedScanFile and closes to ''
		const inlinePhoto = new File([new Uint8Array([9, 8, 7])], 'counter.png', { type: 'image/png' });
		api.page = 'pantry';
		api.modal = '';
		await api.scanPantryPhoto(inlinePhoto);
		assert.equal(api.modal, 'settings');
		assert.equal(api.stagedScanFile, inlinePhoto);
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.pendingAIContinuation, null);

		// scan initiated from inside Add ingredients modal: returns to pantry modal with staged file intact
		const dialogPhoto = new File([new Uint8Array([4, 5, 6])], 'fridge.webp', {
			type: 'image/webp'
		});
		api.modal = 'pantry';
		await api.scanPantryPhoto(dialogPhoto);
		assert.equal(api.modal, 'settings');
		api.closeDialog();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, dialogPhoto);
		assert.equal(api.pendingAIContinuation, null);
		api.stagedScanFile = null;

		// import: returns to import modal so manual draft / URL scraper work stays accessible
		api.modal = 'import';
		api.importSession = { ...api.importSession, text: '1 cup flour' };
		const captureResult = await api.captureImport(
			{ prompt: '1 cup flour' },
			new AbortController().signal
		);
		assert.equal(captureResult, null);
		assert.equal(api.modal, 'settings');
		api.closeDialog();
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.text, '1 cup flour');
		assert.equal(api.pendingAIContinuation, null);

		// nutrition: returns to RecipeDetail on Nutrition facts tab
		api.modal = '';
		api.selected = recipe;
		api.selectedMealServings = 3;
		api.selectedDetailTab = 'recipe';
		await api.refreshNutrition();
		assert.equal(api.modal, 'settings');
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'lemon-salmon');
		assert.equal(api.selectedMealServings, 3);
		assert.equal(api.selectedDetailTab, 'nutrition');
		assert.equal(api.pendingAIContinuation, null);
	} finally {
		harness.dispose();
	}
});

test('scan staging validates MIME/size, resets file inputs immediately, and guards catch modal switching', async () => {
	let rejectVisionWith: Error | null = null;
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				if (rejectVisionWith) {
					return new Response(JSON.stringify({ error: rejectVisionWith.message }), {
						status: 502,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({ ingredients: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					configured: false,
					mode: 'unavailable'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});

	try {
		const { api, imageInputStub } = harness;

		// 1. Unsupported GIF is rejected before needAI(), clears both input values immediately, and does not stage
		api.user = null;
		api.modal = '';
		const gifFile = new File([new Uint8Array([71, 73, 70])], 'anim.gif', { type: 'image/gif' });
		const eventInput = { value: 'C:\\fakepath\\anim.gif', files: [gifFile] };
		imageInputStub.value = 'C:\\fakepath\\anim.gif';
		await api.scan({ currentTarget: eventInput, target: eventInput } as unknown as Event);
		assert.equal(eventInput.value, '');
		assert.equal(imageInputStub.value, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, '');
		assert.equal(api.toastMessage, 'Choose a JPG, PNG, or WebP photo.');

		// 2. Oversized > 20 MB photo is rejected before needAI() and clears input values immediately
		const hugePhoto = new File([new Uint8Array(1)], 'huge.jpg', { type: 'image/jpeg' });
		Object.defineProperty(hugePhoto, 'size', {
			value: coverUploadMod.MAX_AI_PHOTO_INPUT_BYTES + 1
		});
		eventInput.value = 'C:\\fakepath\\huge.jpg';
		eventInput.files = [hugePhoto];
		imageInputStub.value = 'C:\\fakepath\\huge.jpg';
		await api.scan({ currentTarget: eventInput, target: eventInput } as unknown as Event);
		assert.equal(eventInput.value, '');
		assert.equal(imageInputStub.value, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, '');
		assert.equal(api.toastMessage, 'Choose a photo under 20 MB.');

		// 3. Valid photo when guest stages file, clears input immediately, and records scan continuation
		const validPhoto = new File([new Uint8Array([1, 2, 3])], 'groceries.png', {
			type: 'image/png'
		});
		eventInput.value = 'C:\\fakepath\\groceries.png';
		eventInput.files = [validPhoto];
		imageInputStub.value = 'C:\\fakepath\\groceries.png';
		await api.scan({ currentTarget: eventInput, target: eventInput } as unknown as Event);
		assert.equal(eventInput.value, '');
		assert.equal(imageInputStub.value, '');
		assert.equal(api.stagedScanFile, validPhoto);
		assert.equal(api.modal, 'auth');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});

		// cancelScan clears stagedScanFile
		api.cancelScan(true);
		assert.equal(api.stagedScanFile, null);
		api.pendingAIContinuation = null;

		// 4. Error while an unrelated modal (e.g. 'generate') opened mid-scan does NOT pull user into 'pantry'
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		api.page = 'pantry';
		api.modal = '';
		rejectVisionWith = new Error('Upstream vision timeout.');
		let unblockScan!: () => void;
		const gate = new Promise<void>((resolve) => {
			unblockScan = resolve;
		});

		const gatedHarness = createReactivePage({
			fetchImpl: async (input) => {
				if (String(input).endsWith('/api/ai')) {
					await gate;
					return new Response(JSON.stringify({ error: 'Vision gateway failed.' }), {
						status: 502,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						ok: true,
						providers: [],
						accounts: [],
						configured: false,
						mode: 'unavailable'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
		});
		try {
			const g = gatedHarness.api;
			g.user = { ...userA };
			g.kitchen.preferences.provider = 'openai';
			g.kitchen.preferences.model = 'gpt-4o-mini';
			g.apiKey = 'sk-ready';
			g.page = 'pantry';
			g.modal = '';

			const scanTask = g.scanPantryPhoto(validPhoto);
			// User opens unrelated modal while scan is in flight
			g.modal = 'generate';
			unblockScan();
			await scanTask;
			assert.equal(g.modal, 'generate');
			assert.equal(g.toastMessage, 'Vision gateway failed.');
		} finally {
			gatedHarness.dispose();
		}

		// 5. Error when user navigated away to Discover without continuation does NOT open 'pantry'
		api.page = 'discover';
		api.modal = '';
		await api.scanPantryPhoto(validPhoto, false);
		assert.equal(api.modal, '');
		assert.equal(api.toastMessage, 'Upstream vision timeout.');

		// 6. Error when current surface IS pantry opens 'pantry' so staged photo retry bar is shown
		api.page = 'pantry';
		api.modal = '';
		await api.scanPantryPhoto(validPhoto, false);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, validPhoto);

		// Adding manual ingredients clears stagedScanFile
		api.pantryInput = '2 lemons';
		await api.addIngredients();
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, '');
	} finally {
		harness.dispose();
	}
});

test('logout, deleteAccount, clearManagedIdentity, and refreshAuth identity switches wipe pending AI state and staged scans', async () => {
	let currentAuthUser: User | null = { ...userA };
	let logoutCalled = 0;
	let deleteCalled = 0;

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: currentAuthUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/auth') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}'));
				if (body.action === 'logout') logoutCalled++;
				if (body.action === 'deleteAccount') deleteCalled++;
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.endsWith('/api/state')) {
				return new Response(JSON.stringify({ state: null }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					configured: false,
					mode: 'unavailable'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});

	function seedSensitiveSessionState(api: PageContinuationApi, imageInputStub: { value: string }) {
		const recipe = makeRecipe('private-stew', 'Private Stew');
		api.kitchen.recipes = [recipe];
		api.apiKey = 'sk-private-session';
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Secret family recipe' };
		api.stagedScanFile = new File([new Uint8Array([1, 2])], 'private-receipt.jpg', {
			type: 'image/jpeg'
		});
		imageInputStub.value = 'C:\\fakepath\\private-receipt.jpg';
		api.selected = recipe;
		api.selectedMealServings = 5;
		api.selectedDetailTab = 'nutrition';
		api.editingRecipe = recipe;
		api.editingRecipeMode = 'create';
		api.pantryInput = '3 shallots';
		api.importSession = {
			...api.importSession,
			url: 'https://private.example/recipe',
			text: 'Private notes'
		};
		api.resumeDialog = 'import';
	}

	function assertClearedSessionState(api: PageContinuationApi, imageInputStub: { value: string }) {
		assert.equal(api.apiKey, '');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.stagedScanFile, null);
		assert.equal(imageInputStub.value, '');
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.selectedDetailTab, 'recipe');
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.pantryInput, '');
		assert.equal(api.importSession.url, '');
		assert.equal(api.importSession.text, '');
		assert.equal(api.resumeDialog, '');
	}

	try {
		const { api, imageInputStub, assignedUrls } = harness;

		// 1. Local logout()
		api.user = { ...userA };
		seedSensitiveSessionState(api, imageInputStub);
		await api.logout();
		assert.equal(logoutCalled, 1);
		assert.equal(api.user, null);
		assertClearedSessionState(api, imageInputStub);

		// 2. Managed logout() -> clearManagedIdentity()
		api.runtimeAuthMode = 'oidc';
		api.runtimeLogoutUrl = 'https://idp.example.test/logout';
		api.authMetadataLoaded = true;
		api.user = { ...userA };
		seedSensitiveSessionState(api, imageInputStub);
		await api.logout();
		assert.equal(api.user, null);
		assert.deepEqual(assignedUrls, ['https://idp.example.test/logout']);
		assertClearedSessionState(api, imageInputStub);
		api.runtimeAuthMode = 'local';
		api.runtimeLogoutUrl = null;

		// 3. deleteAccount()
		api.user = { ...userA };
		seedSensitiveSessionState(api, imageInputStub);
		api.deletePassword = 'TestablePassword123!';
		await api.deleteAccount({ preventDefault: () => {} } as unknown as SubmitEvent);
		assert.equal(deleteCalled, 1);
		assert.equal(api.user, null);
		assertClearedSessionState(api, imageInputStub);

		// 4. refreshAuth() identity switch: userA -> userB
		api.user = { ...userA };
		seedSensitiveSessionState(api, imageInputStub);
		currentAuthUser = { ...userB };
		await api.refreshAuth();
		assert.equal(api.user?.id, 'user-b');
		assertClearedSessionState(api, imageInputStub);

		// 5. refreshAuth() household switch: userB (house-b) -> userB (house-shared)
		seedSensitiveSessionState(api, imageInputStub);
		currentAuthUser = { ...userB, householdId: 'house-shared' };
		await api.refreshAuth();
		assert.equal(api.user?.householdId, 'house-shared');
		assertClearedSessionState(api, imageInputStub);

		// 6. refreshAuth() session expiry / sign-out: signed-in -> null
		seedSensitiveSessionState(api, imageInputStub);
		currentAuthUser = null;
		await api.refreshAuth();
		assert.equal(api.user, null);
		assertClearedSessionState(api, imageInputStub);
	} finally {
		harness.dispose();
	}
});

test('handleWindowKeydown Escape dismisses one UI layer at a time instead of clearing underlying state', async () => {
	const harness = createReactivePage();
	try {
		const { api } = harness;
		const recipe = makeRecipe('roast-squash', 'Roast Squash');
		api.kitchen.recipes = [recipe];
		api.user = { ...userA };

		// 1. Escape on Settings layered over RecipeDetail (Nutrition facts) closes Settings only;
		//    a second Escape closes RecipeDetail and resets selectedDetailTab.
		api.selected = recipe;
		api.selectedMealServings = 4;
		api.selectedDetailTab = 'nutrition';
		api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'roast-squash', servings: 4 };
		api.modal = 'settings';

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'roast-squash');
		assert.equal(api.selectedMealServings, 4);
		assert.equal(api.selectedDetailTab, 'nutrition');

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.selectedDetailTab, 'recipe');

		// 2. Escape when modal is layered over editingRecipe closes modal first, then editingRecipe
		api.editingRecipe = recipe;
		api.editingRecipeMode = 'create';
		api.modal = 'settings';

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, '');
		assert.equal(api.editingRecipe?.id, 'roast-squash');
		assert.equal(api.editingRecipeMode, 'create');

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');

		// 3. Escape when mobileNav is open over pantryDraft and toast closes mobileNav, then pantryDraft, then toast
		api.notify('Chickpeas restocked.', () => {}, 'Undo');
		api.pantryDraft = {
			id: 'p-1',
			quantity: 2,
			unit: 'can',
			category: 'Pantry',
			expires: ''
		};
		api.mobileNav = true;

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.mobileNav, false);
		assert.equal(api.pantryDraft?.id, 'p-1');
		assert.equal(api.toastMessage, 'Chickpeas restocked.');

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.toastMessage, 'Chickpeas restocked.');

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.toastMessage, '');
		assert.equal(api.toastUndo, null);
		assert.equal(api.toastActionLabel, 'Undo');

		// 4. Escape closes modals, RecipeDetail, RecipeEditor, Basil drawer, and shopping inline edits before toast
		api.notify('Shopping list ready.');
		api.selected = recipe;
		api.modal = 'settings';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'roast-squash');
		assert.equal(api.toastMessage, 'Shopping list ready.');
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.selected, null);
		assert.equal(api.toastMessage, 'Shopping list ready.');
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.toastMessage, '');

		api.notify('Basil’s changes applied.');
		api.butlerOpen = true;
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await Promise.resolve();
		assert.equal(api.butlerOpen, false);
		assert.equal(api.toastMessage, 'Basil’s changes applied.');
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.toastMessage, '');

		const shoppingItem = {
			id: 'shop-olive-oil',
			name: 'Olive oil',
			quantity: 1,
			unit: 'bottle',
			checked: false,
			sourceKey: 'manual'
		};
		api.page = 'shopping';
		api.kitchen.shopping = [shoppingItem];
		await api.startEditingShoppingItem(shoppingItem);
		api.notify('Tomatoes removed.');
		assert.equal(api.editingShoppingId, 'shop-olive-oil');

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.toastMessage, 'Tomatoes removed.');

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.toastMessage, '');
		await new Promise((resolve) => setTimeout(resolve, 0));
	} finally {
		harness.dispose();
	}
});

const serverPageJs = ts.transpileModule(
	compile(hookedPageSource, {
		filename: 'src/routes/+page.svelte',
		generate: 'server'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

function compileSvelteServerComponent(
	filename: string,
	source: string,
	extraMods: Record<string, unknown> = {}
) {
	const code = ts.transpileModule(compile(source, { filename, generate: 'server' }).js.code, {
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
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/action-labels.ts': actionLabelsMod,
		...extraMods
	};
	const exports: Record<string, any> = {};
	const sandbox: Record<string, any> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if ((id.startsWith('#lib/components/') || id.startsWith('./')) && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected server component dependency ${id}`);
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
		AbortController,
		AbortSignal,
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
	runInNewContext(code, sandbox);
	return { exports, sandbox };
}

const dialogCloseButtonServer = compileSvelteServerComponent(
	'src/lib/components/DialogCloseButton.svelte',
	readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8')
).exports.default;
const modalDialogServer = compileSvelteServerComponent(
	'src/lib/components/ModalDialog.svelte',
	readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
	{
		'#lib/components/DialogCloseButton.svelte': {
			__esModule: true,
			default: dialogCloseButtonServer
		}
	}
).exports.default;
const mobileDrawerServer = compileSvelteServerComponent(
	'src/lib/components/MobileDrawer.svelte',
	readFileSync('src/lib/components/MobileDrawer.svelte', 'utf8')
).exports.default;
const formFieldServer = compileSvelteServerComponent(
	'src/lib/components/FormField.svelte',
	readFileSync('src/lib/components/FormField.svelte', 'utf8')
).exports.default;

function renderContinuationPage(setup: (api: PageContinuationApi) => void): string {
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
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
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/DialogCloseButton.svelte': {
			__esModule: true,
			default: dialogCloseButtonServer
		},
		'#lib/components/ModalDialog.svelte': { __esModule: true, default: modalDialogServer },
		'#lib/components/MobileDrawer.svelte': { __esModule: true, default: mobileDrawerServer },
		'#lib/components/FormField.svelte': { __esModule: true, default: formFieldServer },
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
	const exports: { default?: any } = {};
	const sandbox: Record<string, any> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected page SSR dependency ${id}`);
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
		AbortController,
		AbortSignal,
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
	sandbox.__onPageContinuationInit = (api: PageContinuationApi) => {
		setup(api);
	};
	runInNewContext(serverPageJs, sandbox);
	return render(exports.default, {
		props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
	}).body;
}

test('shouldOpenPantryOnScanSuccess gates pantry dialog opening against overlays, other modals, and undo toasts', () => {
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: '', hasOverlay: false, hasUndoToast: false }),
		true
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: 'pantry', hasOverlay: false, hasUndoToast: false }),
		true
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: 'import', hasOverlay: false, hasUndoToast: false }),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: 'settings', hasOverlay: false, hasUndoToast: false }),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: '', hasOverlay: true, hasUndoToast: false }),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: '', hasOverlay: false, hasUndoToast: true }),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({ modal: 'pantry', hasOverlay: false, hasUndoToast: true }),
		false
	);
});

test('shared .scan-status banner renders across all five views while modal !== pantry and scanBusy disables dictation and submit buttons', () => {
	for (const view of ['discover', 'pantry', 'planner', 'shopping', 'saved'] as const) {
		const html = renderContinuationPage((api) => {
			api.page = view;
			api.scanBusy = true;
			api.modal = '';
		});
		const mainStart = html.indexOf('<div class="main-content"');
		const mainEnd = html.indexOf('</main>', mainStart);
		assert.notEqual(mainStart, -1, `expected .main-content on ${view}`);
		const mainHtml = html.slice(mainStart, mainEnd);
		const bannerMatches = mainHtml.match(/class="scan-status\b/g) ?? [];
		assert.equal(
			bannerMatches.length,
			1,
			`expected exactly one .scan-status banner in .main-content on ${view}`
		);
		assert.match(mainHtml, /Scanning photo for ingredients…/);
		assert.match(mainHtml, />Cancel<\/button>/);

		const nativeDisabledAttr = /(?:^|\s)disabled(?=[\s=>])/;
		if (view === 'discover') {
			const dictateButtons = [
				...mainHtml.matchAll(/<button[^>]*aria-label="Dictate ingredients"[^>]*>/g)
			];
			assert.equal(dictateButtons.length, 2);
			for (const [tag] of dictateButtons) {
				assert.doesNotMatch(tag, nativeDisabledAttr);
			}
		}
		if (view === 'pantry') {
			const [pantryDictate] =
				mainHtml.match(/<button[^>]*>[\s\S]*?Dictate ingredients<\/button>/) ?? [];
			assert.ok(pantryDictate, 'expected pantry Dictate ingredients button');
			assert.doesNotMatch(pantryDictate, nativeDisabledAttr);
		}
		if (view === 'shopping') {
			const [shoppingMicTag] =
				mainHtml.match(/<button[^>]*aria-label="Dictate shopping items"[^>]*>/) ?? [];
			assert.ok(shoppingMicTag, 'expected shopping mic button');
			assert.doesNotMatch(shoppingMicTag, nativeDisabledAttr);
			assert.match(shoppingMicTag, /aria-disabled="true"/);
		}
	}

	const nativeDisabledAttr = /(?:^|\s)disabled(?=[\s=>])/;
	// When modal === 'pantry', .main-content omits .scan-status while the dialog renders one and keeps Dictate ingredients + Add ingredients focusable for busyAction
	const pantryModalHtml = renderContinuationPage((api) => {
		api.page = 'discover';
		api.scanBusy = true;
		api.modal = 'pantry';
	});
	const mainStart = pantryModalHtml.indexOf('<div class="main-content"');
	const mainEnd = pantryModalHtml.indexOf('</main>', mainStart);
	const mainHtml = pantryModalHtml.slice(mainStart, mainEnd);
	assert.equal(
		(mainHtml.match(/class="scan-status\b/g) ?? []).length,
		0,
		'expected zero .scan-status banners in .main-content when modal === pantry'
	);
	const dialogHtml = pantryModalHtml.slice(mainEnd);
	assert.equal((dialogHtml.match(/class="scan-status\b/g) ?? []).length, 1);
	const [dialogDictate] =
		dialogHtml.match(/<button[^>]*>[\s\S]*?Dictate ingredients<\/button>/) ?? [];
	assert.ok(dialogDictate);
	assert.doesNotMatch(dialogDictate, nativeDisabledAttr);
	const [dialogSubmit] =
		dialogHtml.match(/<button[^>]*type="submit"[^>]*>[\s\S]*?Add ingredients[\s\S]*?<\/button>/) ??
		[];
	assert.ok(dialogSubmit);
	assert.doesNotMatch(dialogSubmit, nativeDisabledAttr);

	// RecipeImport keeps Use voice focusable (no native disabled) and wires scanBusy into use:busyAction + onclick guard
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const importMod = compileSvelteServerComponent(
		'src/lib/components/RecipeImport.svelte',
		rawImport
	);
	const importScanBusyHtml = render(importMod.exports.default, {
		props: {
			session: importMod.exports.emptyImportSession(),
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			voiceBusy: false,
			scanBusy: true
		}
	}).body;
	const [busyUseVoice] = importScanBusyHtml.match(/<button[^>]*>[\s\S]*?Use voice<\/button>/) ?? [];
	assert.ok(busyUseVoice);
	assert.doesNotMatch(busyUseVoice, nativeDisabledAttr);

	// Verify Svelte 5 AST wires use:busyAction={...scanBusy...} across +page.svelte and RecipeImport.svelte
	const collectButtons = (source: string) => {
		const ast = parse(source, { modern: true });
		const buttons: Array<{ snippet: string; attrs: any[] }> = [];
		const visit = (node: any) => {
			if (!node || typeof node !== 'object') return;
			if (node.type === 'RegularElement' && node.name === 'button') {
				buttons.push({
					snippet: source.slice(node.start, node.end),
					attrs: node.attributes ?? []
				});
			}
			for (const value of Object.values(node)) {
				if (Array.isArray(value)) value.forEach(visit);
				else if (value && typeof value === 'object') visit(value);
			}
		};
		visit(ast.fragment);
		return buttons;
	};
	const hasScanBusyAction = (button: { snippet: string; attrs: any[] }) =>
		button.attrs.some(
			(attr) =>
				attr.type === 'UseDirective' &&
				attr.name === 'busyAction' &&
				attr.expression &&
				/\bscanBusy\b/.test(button.snippet)
		);

	const pageButtons = collectButtons(rawPageSource);
	const dictateIngredientButtons = pageButtons.filter((b) =>
		b.snippet.includes('ACTION_LABELS.dictateIngredients')
	);
	assert.equal(dictateIngredientButtons.length, 4, 'expected 4 Dictate ingredients buttons');
	for (const btn of dictateIngredientButtons) {
		assert.equal(hasScanBusyAction(btn), true, `expected scanBusy busyAction on ${btn.snippet}`);
	}
	const shoppingDictateBtn = pageButtons.find((b) =>
		b.snippet.includes('aria-label="Dictate shopping items"')
	);
	assert.ok(shoppingDictateBtn);
	assert.equal(hasScanBusyAction(shoppingDictateBtn), true);
	const voiceRetryBtn = pageButtons.find((b) => b.snippet.includes('Retry transcription'));
	assert.ok(voiceRetryBtn);
	assert.equal(hasScanBusyAction(voiceRetryBtn), true);
	const pantrySubmitBtn = pageButtons.find(
		(b) => b.snippet.includes('type="submit"') && b.snippet.includes('ACTION_LABELS.addIngredients')
	);
	assert.ok(pantrySubmitBtn);
	assert.equal(hasScanBusyAction(pantrySubmitBtn), true);
	const sharedScanCancelBtn = pageButtons.find(
		(b) => b.snippet.includes('cancelScan()') && b.snippet.includes('pantry-summary div button')
	);
	assert.ok(sharedScanCancelBtn, 'expected focusHandoff on shared .scan-status Cancel button');

	const importButtons = collectButtons(rawImport);
	const importVoiceBtn = importButtons.find((b) => b.snippet.includes('Use voice'));
	assert.ok(importVoiceBtn);
	assert.equal(hasScanBusyAction(importVoiceBtn), true);
	assert.match(importVoiceBtn.snippet, /!scanBusy/);

	// Verify real focusMod.busyAction sets aria-disabled="true" and blocks click when scanBusy is true, then re-enables when false
	const attrs = new Map<string, string>();
	const listeners = new Map<string, Array<(e: any) => void>>();
	const mockButton = {
		tagName: 'BUTTON',
		type: 'button',
		getAttribute: (k: string) => attrs.get(k) ?? null,
		setAttribute: (k: string, v: string) => {
			attrs.set(k, v);
		},
		removeAttribute: (k: string) => {
			attrs.delete(k);
		},
		closest: () => null,
		addEventListener: (type: string, fn: (e: any) => void) => {
			listeners.set(type, [...(listeners.get(type) ?? []), fn]);
		},
		removeEventListener: () => {}
	} as unknown as HTMLElement;
	const action = focusMod.busyAction(mockButton, true);
	assert.equal(attrs.get('aria-disabled'), 'true');
	let clickPrevented = false;
	for (const fn of listeners.get('click') ?? []) {
		fn({
			preventDefault: () => {
				clickPrevented = true;
			},
			stopImmediatePropagation: () => {}
		});
	}
	assert.equal(clickPrevented, true);
	action.update(false);
	assert.equal(attrs.has('aria-disabled'), false);
	action.destroy();
});

test('scanBusy blocks addIngredients and dictation entry points, and Undo restores pantryInput only when no newer text exists', async () => {
	const harness = createReactivePage();
	try {
		const { api } = harness;
		api.kitchen.pantry = [];
		api.kitchen.shopping = [];
		api.pantryInput = '3 roma tomatoes, 200 g feta';
		api.modal = 'pantry';
		api.scanBusy = true;

		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.pantryInput, '3 roma tomatoes, 200 g feta');
		assert.equal(api.modal, 'pantry');

		api.modal = '';
		api.dictate();
		api.dictateRecipe();
		api.dictateShopping();
		await api.startDictation('pantry');
		assert.equal(api.voiceStarting, false);
		assert.equal(api.voiceTarget, '');
		assert.equal(api.modal, '');

		// Retained voice retry is also blocked while scanBusy is true
		let retried = false;
		api.voiceRetained = true;
		api.setVoiceCapture({
			hasRetainedAudio: true,
			retry: async () => {
				retried = true;
			}
		});
		await api.retryVoiceTranscription();
		assert.equal(retried, false);
		api.voiceRetained = false;
		api.setVoiceCapture(undefined);

		// Once scan finishes, manual addIngredients succeeds and Undo restores pantry, shopping, and pantryInput
		api.scanBusy = false;
		api.modal = 'pantry';
		api.kitchen.shopping = [
			{
				id: 'shop-tomato',
				name: 'roma tomatoes',
				quantity: 2,
				unit: 'each',
				category: 'Produce',
				checked: true
			}
		];
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 2);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.pantryInput, '');
		assert.equal(api.modal, '');
		assert.ok(api.toastUndo, 'expected Undo callback after addIngredients');

		api.toastUndo();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.pantryInput, '3 roma tomatoes, 200 g feta');

		// If newer text was entered before Undo, Undo restores pantry and shopping without overwriting newer text
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 2);
		assert.equal(api.pantryInput, '');
		api.pantryInput = '1 bunch cilantro';
		assert.ok(api.toastUndo);
		api.toastUndo();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.pantryInput, '1 bunch cilantro');
	} finally {
		harness.dispose();
	}
});

test('scanPantryPhoto stages recognized ingredients without opening pantry dialog over RecipeEditor, RecipeDetail, ButlerChat, other modals, or active toastUndo', async () => {
	let detectedName = 'avocado';
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				return Response.json({
					ingredients: [{ name: detectedName, quantity: 2, unit: 'each', category: 'Produce' }]
				});
			}
			return Response.json({
				ok: true,
				providers: [],
				accounts: [],
				configured: false,
				mode: 'unavailable'
			});
		}
	});
	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		const recipe = makeRecipe('squash-soup', 'Squash Soup');
		api.kitchen.recipes = [recipe];

		const makePhoto = (name: string) => new File(['photo'], name, { type: 'image/jpeg' });

		// 1. RecipeEditor active -> stages pantryInput, keeps modal closed
		api.pantryInput = '';
		api.editingRecipe = recipe;
		detectedName = 'butternut squash';
		await api.scanPantryPhoto(makePhoto('editor.jpg'));
		assert.equal(api.modal, '');
		assert.equal(api.stagedScanFile, null);
		assert.match(api.pantryInput, /2 each butternut squash \[Produce\]/);
		api.editingRecipe = null;

		// 2. RecipeDetail active -> stages pantryInput, keeps modal closed
		api.pantryInput = '';
		api.selected = recipe;
		detectedName = 'fresh sage';
		await api.scanPantryPhoto(makePhoto('detail.jpg'));
		assert.equal(api.modal, '');
		assert.match(api.pantryInput, /2 each fresh sage \[Produce\]/);
		api.selected = null;

		// 3. ButlerChat active -> stages pantryInput, keeps modal closed
		api.pantryInput = '';
		api.butlerOpen = true;
		detectedName = 'shallots';
		await api.scanPantryPhoto(makePhoto('butler.jpg'));
		assert.equal(api.modal, '');
		assert.match(api.pantryInput, /2 each shallots \[Produce\]/);
		api.butlerOpen = false;

		// 4. Another modal active -> stages pantryInput, keeps active modal untouched
		api.pantryInput = '';
		api.modal = 'settings';
		detectedName = 'lemons';
		await api.scanPantryPhoto(makePhoto('settings.jpg'));
		assert.equal(api.modal, 'settings');
		assert.match(api.pantryInput, /2 each lemons \[Produce\]/);
		api.modal = '';

		// 5. Active toastUndo -> stages pantryInput, keeps modal closed, and preserves toastUndo + undo toast message
		api.kitchen.pantry = [];
		api.pantryInput = '4 garlic cloves';
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.modal, '');
		const undoBeforeScan = api.toastUndo;
		const toastBeforeScan = api.toastMessage;
		assert.ok(undoBeforeScan);
		detectedName = 'flat-leaf parsley';
		await api.scanPantryPhoto(makePhoto('undo.jpg'));
		assert.equal(api.modal, '');
		assert.match(api.pantryInput, /2 each flat-leaf parsley \[Produce\]/);
		assert.equal(api.toastUndo, undoBeforeScan);
		assert.equal(api.toastMessage, toastBeforeScan);
		api.toastUndo?.();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.match(api.pantryInput, /flat-leaf parsley/);

		// 6. No overlay, modal, or undo toast -> opens modal = 'pantry'
		api.pantryInput = '';
		detectedName = 'cherry tomatoes';
		await api.scanPantryPhoto(makePhoto('idle.jpg'));
		assert.equal(api.modal, 'pantry');
		assert.match(api.pantryInput, /2 each cherry tomatoes \[Produce\]/);
		assert.equal(api.toastMessage, 'Review what we spotted before adding it.');
	} finally {
		harness.dispose();
	}
});

test('handleWindowKeydown Escape invokes RecipeEditor.requestCancel so unsaved drafts open the discard prompt', async () => {
	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const scriptEndIndex =
		rawEditor.indexOf('</script>', rawEditor.indexOf('<script lang="ts">')) + '</script>'.length;
	const editorScriptOnly = rawEditor.slice(0, scriptEndIndex).replace(
		'</script>',
		`
	(globalThis as any).__onRecipeEditorClientInit?.({
		get draft() { return draft; },
		get confirmingDiscard() { return confirmingDiscard; },
		requestCancel
	});
</script>`
	);
	const editorClientJs = ts.transpileModule(
		compile(editorScriptOnly, {
			filename: 'src/lib/components/RecipeEditor.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const harness = createReactivePage();
	let disposeEditor: (() => void) | undefined;
	try {
		const { api } = harness;
		const recipe = makeRecipe('herb-gnocchi', 'Herb Gnocchi');
		api.editingRecipe = recipe;
		api.editingRecipeMode = 'edit';

		const mountEditor = () => {
			disposeEditor?.();
			const exports: { default?: any } = {};
			let internal!: {
				draft: Recipe;
				confirmingDiscard: boolean;
				requestCancel: () => Promise<void>;
			};
			const sandbox: Record<string, any> = {
				exports,
				require: (id: string) => {
					if (id === 'svelte') return svelte;
					if (id === 'svelte/internal/client') return svelteClient;
					if (id === 'svelte/internal/disclose-version' || id === 'svelte/internal/init-operations')
						return {};
					if (id === '@lucide/svelte') return iconProxy;
					if (id === '#lib/aria-labels.ts') return ariaLabelsMod;
					if (id === '#lib/cover-upload.ts') return coverUploadMod;
					if (id === '#lib/focus.ts')
						return { focusTrap: () => ({}), busyAction: () => ({}), focusHandoff: () => ({}) };
					if (id === '#lib/form-validation.ts') return formValidationMod;
					if (id === '#lib/motion.ts')
						return {
							backdropMotion: () => ({}),
							dialogMotion: () => ({}),
							revealMotion: () => ({})
						};
					if (id === '#lib/recipe-collection.ts') return recipeCollectionMod;
					if (id === '#lib/recipe-cover.ts') return coverMod;
					if (id === '#lib/recipe-draft.ts') return recipeDraftMod;
					if (id === './FormField.svelte' || id === '#lib/components/ModalDialog.svelte')
						return { default: noopComponent };
					throw new Error(`Unexpected RecipeEditor client dependency ${id}`);
				},
				Number,
				String,
				Boolean,
				Array,
				Object,
				Math,
				JSON,
				Error,
				Promise,
				crypto,
				console
			};
			sandbox.globalThis = sandbox;
			sandbox.__onRecipeEditorClientInit = (value: typeof internal) => {
				internal = value;
			};
			runInNewContext(editorClientJs, sandbox);
			let exportedInstance: { requestCancel: () => Promise<void> } | undefined;
			disposeEditor = svelteClient.effect_root(() => {
				exportedInstance = exports.default(null, {
					recipe,
					mode: 'edit',
					canUploadCover: false,
					cancel: () => {
						api.editingRecipe = null;
						api.editingRecipeMode = 'edit';
					},
					save: () => {}
				});
			});
			assert.equal(typeof exportedInstance?.requestCancel, 'function');
			api.setRecipeEditor(exportedInstance);
			return internal;
		};

		// 1. Clean RecipeEditor closes immediately on Escape
		const cleanEditor = mountEditor();
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(cleanEditor.confirmingDiscard, false);
		assert.equal(api.editingRecipe, null);

		// 2. Dirty RecipeEditor keeps editingRecipe open and opens discard prompt on Escape
		api.editingRecipe = recipe;
		api.editingRecipeMode = 'create';
		const dirtyEditor = mountEditor();
		dirtyEditor.draft.title = 'Brown Butter Herb Gnocchi';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(dirtyEditor.confirmingDiscard, true);
		assert.equal(api.editingRecipe?.id, 'herb-gnocchi');
		assert.equal(api.editingRecipeMode, 'create');
	} finally {
		disposeEditor?.();
		harness.dispose();
	}
});

test('editing pantryDraft commits before ButlerChat, askButler, applyButler, openButlerControl, and generate while preserving undo', async () => {
	const rawButler = readFileSync('src/lib/components/ButlerChat.svelte', 'utf8');
	const butlerScriptEnd =
		rawButler.indexOf('</script>', rawButler.indexOf('<script lang="ts">')) + '</script>'.length;
	const butlerScriptOnly = rawButler.slice(0, butlerScriptEnd).replace(
		'</script>',
		`
	(globalThis as any).__onButlerChatClientInit?.({
		get messages() { return messages; },
		send,
		applyAction,
		toggle
	});
</script>`
	);
	const butlerClientJs = ts.transpileModule(
		compile(butlerScriptOnly, {
			filename: 'src/lib/components/ButlerChat.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const aiCalls: Array<{ action: string; body: Record<string, any> }> = [];
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				const body = JSON.parse(String(init?.body ?? '{}'));
				aiCalls.push({ action: body.action, body });
				if (body.action === 'chat') {
					return Response.json({
						reply: 'Using olive oil and opening your meal plan.',
						commands: [
							{
								type: 'pantry.upsert',
								item: {
									id: 'p-oil',
									name: 'olive oil',
									quantity: 2,
									unit: 'tbsp',
									category: 'Pantry',
									expires: '2026-12-15'
								}
							},
							{ type: 'navigate', page: 'planner' }
						]
					});
				}
				if (body.action === 'generate') {
					return Response.json({ recipes: [makeRecipe('gen-pasta', 'Lemon Olive Pasta')] });
				}
			}
			return Response.json({
				ok: true,
				providers: [],
				accounts: [],
				configured: false,
				mode: 'unavailable'
			});
		}
	});

	let disposeButler: (() => void) | undefined;
	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		api.page = 'pantry';
		api.kitchen.pantry = [
			{
				id: 'p-oil',
				name: 'olive oil',
				quantity: 1,
				unit: 'tbsp',
				category: 'Pantry'
			}
		];

		// Mount ButlerChat.svelte bound to api.kitchen, api.askButler, api.applyButler, and api.commitInlineEdits
		const butlerExports: { default?: any } = {};
		let butlerInternal!: {
			messages: Array<{ id: number; role: string; snapshot?: string; actions?: any[] }>;
			send: (prompt?: string) => Promise<void>;
			applyAction: (message: any, action: any) => Promise<void>;
			toggle: () => Promise<void>;
		};
		const butlerSandbox: Record<string, any> = {
			exports: butlerExports,
			require: (id: string) => {
				if (id === 'svelte') return { ...svelte, onDestroy: () => {} };
				if (id === 'svelte/internal/client') return svelteClient;
				if (id === 'svelte/internal/disclose-version' || id === 'svelte/internal/init-operations')
					return {};
				if (id === '@lucide/svelte') return iconProxy;
				if (
					id === './BasilAvatar.svelte' ||
					id === './ChatMarkdown.svelte' ||
					id === '#lib/components/DialogCloseButton.svelte' ||
					id === '#lib/components/ToggleButton.svelte'
				)
					return { default: noopComponent };
				if (id === '#lib/action-labels.ts') return actionLabelsMod;
				if (id === '#lib/ai-continuation.ts') return aiContinuationMod;
				if (id === '#lib/butler-actions.ts') return butlerActionsMod;
				if (id === '#lib/butler-chat.ts') return butlerChatMod;
				if (id === '#lib/focus.ts')
					return { focusTrap: () => ({}), busyAction: () => ({}), focusHandoff: () => ({}) };
				throw new Error(`Unexpected ButlerChat client dependency ${id}`);
			},
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			Error,
			AbortController,
			Promise,
			setTimeout,
			clearTimeout,
			localStorage: makeMemoryStorage(),
			window: { matchMedia: () => ({ matches: true }) },
			console
		};
		butlerSandbox.globalThis = butlerSandbox;
		butlerSandbox.__onButlerChatClientInit = (value: typeof butlerInternal) => {
			butlerInternal = value;
		};
		runInNewContext(butlerClientJs, butlerSandbox);
		disposeButler = svelteClient.effect_root(() => {
			const props = {
				get kitchen() {
					return api.kitchen;
				},
				get owner() {
					return `${api.user?.id ?? 'guest'}:${api.user?.householdId ?? ''}`;
				},
				request: api.askButler,
				apply: api.applyButler,
				commitInlineEdits: api.commitInlineEdits
			};
			butlerExports.default(null, props);
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		// 1. ButlerChat.send + applyAction commits pantryDraft before snapshot and preserves Basil Undo
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.pantryDraft = {
			id: 'p-oil',
			quantity: 6,
			unit: 'tbsp',
			category: 'Pantry',
			expires: '2026-12-15'
		};
		await butlerInternal.send('Use 4 tbsp of olive oil and open my meal plan');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 6);
		assert.equal(api.kitchen.pantry[0].expires, '2026-12-15');
		const sentContext = JSON.parse(aiCalls.at(-1)!.body.context);
		assert.equal(sentContext.pantry[0].quantity, 6);

		const assistantMsg = butlerInternal.messages.find((m) => m.role === 'assistant');
		assert.equal(assistantMsg?.actions?.length, 2);
		await butlerInternal.applyAction(assistantMsg, assistantMsg!.actions[0]);
		assert.equal(assistantMsg!.actions[0].status, 'applied');
		assert.equal(api.kitchen.pantry[0].quantity, 2);
		assert.ok(api.toastUndo, 'expected Basil undo callback');
		api.toastUndo();
		assert.equal(api.kitchen.pantry[0].quantity, 6);
		assert.equal(api.kitchen.pantry[0].expires, '2026-12-15');

		// Combined applyButler with pantry.upsert + navigate effect also preserves Basil's pantry update and Undo
		const combinedSnapshot = JSON.stringify(api.kitchen);
		api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-oil',
						name: 'olive oil',
						quantity: 3,
						unit: 'tbsp',
						category: 'Pantry',
						expires: '2026-12-15'
					}
				},
				{ type: 'navigate', page: 'planner' }
			],
			combinedSnapshot
		);
		assert.equal(api.page, 'planner');
		assert.equal(
			api.kitchen.pantry[0].quantity,
			3,
			'navigate inside applyButler must not overwrite Basil pantry update'
		);
		assert.ok(api.toastUndo);
		api.toastUndo();
		assert.equal(api.kitchen.pantry[0].quantity, 6);
		assert.equal(api.kitchen.pantry[0].expires, '2026-12-15');

		// 2. Intervening pantryDraft edit after snapshot is committed first so conservative snapshot check rejects stale applyButler
		const snapshotAtSix = JSON.stringify(api.kitchen);
		api.pantryDraft = {
			id: 'p-oil',
			quantity: 9,
			unit: 'tbsp',
			category: 'Pantry',
			expires: '2026-12-15'
		};
		assert.throws(
			() =>
				api.applyButler(
					[
						{
							type: 'pantry.upsert',
							item: {
								id: 'p-oil',
								name: 'olive oil',
								quantity: 1,
								unit: 'tbsp',
								category: 'Pantry'
							}
						}
					],
					snapshotAtSix
				),
			/Your kitchen changed since this proposal/
		);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 9);

		// 3. Direct askButler commits pantryDraft first
		api.pantryDraft = {
			id: 'p-oil',
			quantity: 11,
			unit: 'tbsp',
			category: 'Pantry',
			expires: '2026-12-20'
		};
		await api.askButler('What can I cook?', []);
		assert.equal(api.pantryDraft, null);
		assert.equal(JSON.parse(aiCalls.at(-1)!.body.context).pantry[0].quantity, 11);

		// 4. openButlerControl commits pantryDraft first
		api.pantryDraft = {
			id: 'p-oil',
			quantity: 12,
			unit: 'tbsp',
			category: 'Pantry',
			expires: '2026-12-20'
		};
		api.openButlerControl('generate');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 12);
		assert.equal(api.modal, 'generate');

		// 5. generate commits both pantryDraft and inline shopping edits before sending inventory to AI
		api.kitchen.shopping = [
			{
				id: 's-lemon',
				name: 'lemons',
				quantity: 2,
				unit: 'each',
				category: 'Produce',
				checked: false
			}
		];
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.editingShoppingDraft = {
			id: 's-lemon',
			name: 'meyer lemons',
			quantity: 5,
			unit: 'each'
		};
		api.pantryDraft = {
			id: 'p-oil',
			quantity: 14,
			unit: 'tbsp',
			category: 'Pantry',
			expires: '2026-12-22'
		};
		await api.generate();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.pantry[0].quantity, 14);
		assert.equal(api.kitchen.shopping[0].name, 'meyer lemons');
		assert.equal(api.kitchen.shopping[0].quantity, 5);
		assert.equal(aiCalls.at(-1)!.action, 'generate');
		assert.equal(aiCalls.at(-1)!.body.pantry[0].quantity, 14);
	} finally {
		disposeButler?.();
		harness.dispose();
	}
});

test('clearing pantryDraft.quantity keeps stocked item.quantity across savePantryEdit, navigate, Clear depleted items, and restockPantryItems while zero marks depleted', async () => {
	const harness = createReactivePage();
	try {
		const { api } = harness;
		api.page = 'pantry';
		api.kitchen.shopping = [];
		api.kitchen.pantry = [
			{
				id: 'rice',
				name: 'jasmine rice',
				quantity: 4,
				unit: 'cups',
				category: 'Grains'
			},
			{
				id: 'milk',
				name: 'whole milk',
				quantity: 0,
				unit: 'qt',
				category: 'Dairy & eggs'
			}
		];

		// 1. savePantryEdit with blank quantity keeps 4
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft = { ...api.pantryDraft, quantity: null };
		await api.savePantryEdit(false);
		assert.equal(api.kitchen.pantry[0].quantity, 4);

		// 2. navigate with blank string quantity keeps 4
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft = { ...api.pantryDraft, quantity: '   ' };
		api.navigate('planner');
		assert.equal(api.page, 'planner');
		assert.equal(Boolean(api.pantryDraft), false);
		assert.equal(api.kitchen.pantry[0].quantity, 4);

		// 3. Clear depleted items commits blank quantity as 4 and removes only actual zero-stock milk
		api.navigate('pantry');
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft = { ...api.pantryDraft, quantity: '' };
		api.commitInlineEdits();
		api.kitchen.pantry = api.kitchen.pantry.filter(
			(item) => !(Number.isFinite(item.quantity) && item.quantity <= 0)
		);
		assert.deepEqual(
			api.kitchen.pantry.map((item) => ({ id: item.id, quantity: item.quantity })),
			[{ id: 'rice', quantity: 4 }]
		);

		// 4. restockPantryItems commits blank quantity on stocked rice as 4 and restocks only depleted broth
		api.kitchen.pantry.push({
			id: 'broth',
			name: 'vegetable broth',
			quantity: 0,
			unit: 'cups',
			category: 'Pantry'
		});
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft = { ...api.pantryDraft, quantity: null };
		api.restockPantryItems();
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'rice')?.quantity, 4);
		assert.deepEqual(
			api.kitchen.shopping.map((item) => item.name),
			['vegetable broth']
		);

		// 5. Entering 0 marks stock depleted and makes it eligible for restockPantryItems
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft = { ...api.pantryDraft, quantity: 0 };
		await api.savePantryEdit(false);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'rice')?.quantity, 0);
		api.restockPantryItems(['rice']);
		assert.equal(
			api.kitchen.shopping.some((item) => item.name === 'jasmine rice'),
			true
		);
	} finally {
		harness.dispose();
	}
});

test('Escape toast dismissal preserves active focus, restores non-inert focus from inside .toast, and measures wrapped toast clearance', async () => {
	type MockFocusable = {
		id: string;
		isConnected: boolean;
		inert?: boolean;
		disabled?: boolean;
		inToast?: boolean;
		inInertTree?: boolean;
		focusCalls: Array<{ preventScroll?: boolean } | undefined>;
		focus: (opts?: { preventScroll?: boolean }) => void;
		closest: (selector: string) => unknown;
		hasAttribute: (attr: string) => boolean;
	};

	let activeElement: MockFocusable | Record<string, never> | null = null;
	const docBody = {};
	const docElementStyleProps = new Map<string, string>();
	const docElement = {
		style: {
			setProperty: (prop: string, value: string) => {
				docElementStyleProps.set(prop, value);
			},
			removeProperty: (prop: string) => {
				docElementStyleProps.delete(prop);
			}
		}
	};

	const makeControl = (
		id: string,
		opts: { inToast?: boolean; isConnected?: boolean; inInertTree?: boolean; inert?: boolean } = {}
	): MockFocusable => {
		const ctrl: MockFocusable = {
			id,
			isConnected: opts.isConnected ?? true,
			inert: opts.inert ?? false,
			inToast: opts.inToast ?? false,
			inInertTree: opts.inInertTree ?? false,
			focusCalls: [],
			focus(focusOpts) {
				ctrl.focusCalls.push(focusOpts);
				activeElement = ctrl;
			},
			closest(selector: string) {
				if (selector === '.toast') return ctrl.inToast ? { className: 'toast' } : null;
				if (selector === '[inert]') return ctrl.inInertTree ? { inert: true } : null;
				return null;
			},
			hasAttribute(attr: string) {
				return attr === 'inert' && Boolean(ctrl.inert);
			}
		};
		return ctrl;
	};

	const editButtons = new Map<string, MockFocusable>();
	const resizeCallbacks: Array<() => void> = [];
	let resizeDisconnected = 0;

	class MockResizeObserver {
		callback: () => void;
		constructor(cb: () => void) {
			this.callback = cb;
			resizeCallbacks.push(cb);
		}
		observe() {}
		disconnect() {
			resizeDisconnected++;
		}
	}

	let computedToastBottom = '25px';
	const harness = createReactivePage({
		documentImpl: {
			body: docBody,
			documentElement: docElement,
			get activeElement() {
				return activeElement;
			},
			getElementById: () => null,
			querySelector: (selector: string) => {
				const shoppingEditMatch = selector.match(/^\[data-shopping-edit="(.+)"\]$/);
				if (shoppingEditMatch) return editButtons.get(shoppingEditMatch[1]) ?? null;
				return null;
			}
		},
		windowImpl: {
			location: { assign: () => {}, reload: () => {} },
			scrollTo: () => {},
			getComputedStyle: () => ({ bottom: computedToastBottom }),
			addEventListener: () => {},
			removeEventListener: () => {}
		},
		ResizeObserverImpl: MockResizeObserver
	});

	try {
		const { api } = harness;

		// 1. Escape outside .toast dismisses toast while keeping focus on the current list control
		const triggerBtn = makeControl('restock-trigger');
		const nextRowBtn = makeControl('next-row-edit');
		activeElement = triggerBtn;
		api.notify('Spinach added to your shopping list.', () => {}, 'Undo');
		nextRowBtn.focus();
		assert.equal(activeElement, nextRowBtn);

		api.handleWindowKeydown({
			key: 'Escape',
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.toastMessage, '');
		assert.equal(api.toastUndo, null);
		assert.equal(activeElement, nextRowBtn);
		assert.equal(triggerBtn.focusCalls.length, 0);

		// 2. Escape while focus sits inside .toast closes .toast BEFORE inline edit and restores prior focus
		const shoppingEditBtn = makeControl('shopping-edit-garlic');
		editButtons.set('shop-garlic', shoppingEditBtn);
		const shoppingInput = makeControl('shopping-input-garlic');
		const toastUndoBtn = makeControl('toast-undo', { inToast: true });

		const garlic = {
			id: 'shop-garlic',
			name: 'Garlic',
			quantity: 2,
			unit: 'head',
			checked: false,
			sourceKey: 'manual'
		};
		api.page = 'shopping';
		api.kitchen.shopping = [garlic];
		await api.startEditingShoppingItem(garlic);
		shoppingInput.focus();
		api.notify('Parsley removed.', () => {}, 'Undo');

		toastUndoBtn.focus();
		assert.equal(activeElement, toastUndoBtn);

		let defaultPrevented = false;
		api.handleWindowKeydown({
			key: 'Escape',
			target: toastUndoBtn,
			preventDefault: () => {
				defaultPrevented = true;
			}
		} as unknown as KeyboardEvent);
		assert.equal(defaultPrevented, true);
		assert.equal(api.toastMessage, '');
		assert.equal(api.editingShoppingId, 'shop-garlic');
		assert.equal(activeElement, shoppingInput);
		assert.equal(shoppingInput.focusCalls.at(-1)?.preventScroll, true);

		// Next Escape cancels the shopping inline edit and returns focus to shoppingEditBtn
		api.handleWindowKeydown({
			key: 'Escape',
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.editingShoppingId, '');
		assert.equal(activeElement, shoppingEditBtn);

		// 3. Disconnected and [inert] return targets are skipped safely
		const deletedRowBtn = makeControl('deleted-row', { isConnected: true });
		const toastDismissBtn = makeControl('toast-dismiss', { inToast: true });
		deletedRowBtn.focus();
		api.notify('Row deleted.');
		deletedRowBtn.isConnected = false;
		toastDismissBtn.focus();
		api.handleWindowKeydown({
			key: 'Escape',
			target: toastDismissBtn,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.toastMessage, '');
		assert.equal(deletedRowBtn.focusCalls.length, 1);

		const inertBackgroundBtn = makeControl('background-btn', { isConnected: true });
		inertBackgroundBtn.focus();
		api.notify('Saved before modal.');
		inertBackgroundBtn.inInertTree = true;
		api.modal = 'settings';
		toastDismissBtn.focus();
		api.handleWindowKeydown({
			key: 'Escape',
			target: toastDismissBtn,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.toastMessage, '');
		assert.equal(api.modal, 'settings');
		assert.equal(inertBackgroundBtn.focusCalls.length, 1);
		api.modal = '';

		// 4. trackToastClearance writes --toast-clearance, expands on wrapped ResizeObserver updates, and cleans up
		let mockToastHeight = 67;
		computedToastBottom = '25px';
		const mockToastNode = {
			get offsetHeight() {
				return mockToastHeight;
			},
			getBoundingClientRect: () => ({ height: mockToastHeight }),
			contains: (candidate: unknown) => candidate === toastDismissBtn,
			addEventListener: () => {},
			removeEventListener: () => {}
		} as unknown as HTMLElement;

		const action = api.trackToastClearance(mockToastNode, 'Short toast.');
		assert.equal(docElementStyleProps.get('--toast-clearance'), '104px');

		// Simulate mobile 40dvh wrapped toast (e.g. 338px tall at 12px bottom offset)
		mockToastHeight = 338;
		computedToastBottom = '12px';
		assert.equal(resizeCallbacks.length, 1, 'Expected ResizeObserver callback');
		resizeCallbacks[0]();
		assert.equal(docElementStyleProps.get('--toast-clearance'), '362px');

		action.destroy();
		assert.equal(resizeDisconnected, 1);
		assert.equal(docElementStyleProps.has('--toast-clearance'), false);
	} finally {
		harness.dispose();
	}
});

test('join and leaveHousehold consolidate transitions, 409 confirmation, pre-flight sync, and partial-failure modal recovery', async () => {
	const events: string[] = [];
	let currentAuthUser: User | null = { ...userA };
	let remoteKitchenState: AppState = dataMod.createNewUserState();
	let remoteStateEtag = '"etag-shared-1"';
	let failAuthError: string | null = null;
	let failStateError: string | null = null;
	let failJoinPreMutation: { status: number; error: string; code?: string } | null = null;
	let failLeavePreMutation: string | null = null;
	let pendingSyncSnapshot: AppState | null = null;

	const sharedRoster = {
		members: [
			{ id: userB.id, name: userB.name, email: userB.email, role: 'owner' },
			{ id: userA.id, name: userA.name, email: userA.email, role: 'member' }
		],
		invites: [{ inviteId: 'inv-other-active-0123456789abcdef', expiresAt: 1_900_000_000_000 }],
		canManage: false
	};
	const personalRoster = {
		members: [{ id: userA.id, name: userA.name, email: userA.email, role: 'owner' }],
		invites: [],
		canManage: true
	};

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url.endsWith('/api/household') && method === 'POST') {
				const body = JSON.parse(String(init?.body ?? '{}'));
				events.push(`POST /api/household:${body.action}${body.confirmReplace ? ':confirmed' : ''}`);
				if (body.action === 'join') {
					if (failJoinPreMutation) {
						return new Response(
							JSON.stringify({
								error: failJoinPreMutation.error,
								...(failJoinPreMutation.code ? { code: failJoinPreMutation.code } : {})
							}),
							{
								status: failJoinPreMutation.status,
								headers: { 'content-type': 'application/json' }
							}
						);
					}
					if (!body.confirmReplace) {
						return new Response(
							JSON.stringify({
								error: 'Confirm replacing your personal kitchen.',
								code: 'confirm_replace'
							}),
							{ status: 409, headers: { 'content-type': 'application/json' } }
						);
					}
					currentAuthUser = { ...userA, householdId: 'house-shared' };
					return new Response(JSON.stringify(sharedRoster), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				if (body.action === 'leave') {
					if (failLeavePreMutation) {
						return new Response(JSON.stringify({ error: failLeavePreMutation }), {
							status: 400,
							headers: { 'content-type': 'application/json' }
						});
					}
					currentAuthUser = { ...userA, householdId: 'house-personal-new' };
					return new Response(JSON.stringify(personalRoster), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
			}
			if (url.endsWith('/api/auth') && method === 'GET') {
				events.push('GET /api/auth');
				if (failAuthError) {
					return new Response(JSON.stringify({ error: failAuthError }), {
						status: 503,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						user: currentAuthUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state') && method === 'GET') {
				events.push('GET /api/state');
				if (failStateError) {
					return new Response(JSON.stringify({ error: failStateError }), {
						status: 502,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({ state: remoteKitchenState }), {
					status: 200,
					headers: {
						'content-type': 'application/json',
						etag: remoteStateEtag
					}
				});
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					configured: false,
					mode: 'unavailable'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});

	try {
		const { api } = harness;
		let invalidFocusCalls = 0;
		const invalidInputStub = {
			focus: () => {
				invalidFocusCalls++;
			},
			closest: () => null,
			scrollIntoView: () => {}
		};
		api.setDialogFormEl({
			querySelector: () => invalidInputStub
		});

		const syncStub = {
			stage: () => {
				events.push('sync:stage');
			},
			sync: async () => {
				events.push('sync:flush');
			},
			snapshot: () => pendingSyncSnapshot,
			clearContext: () => {
				events.push('sync:clearContext');
			},
			prepare: (nextUser: User) => {
				events.push(`sync:prepare:${nextUser.householdId}`);
			},
			initialize: (nextUser: User, nextState: AppState, etag: string) => {
				events.push(`sync:initialize:${nextUser.householdId}:${etag}`);
				api.kitchen = nextState;
			},
			failLoad: (msg: string) => {
				events.push(`sync:failLoad:${msg}`);
			}
		};
		api.setKitchenSync(syncStub);

		// 1. Blank invite code fails validation, sets modal = 'household', and focuses invalid field without network calls
		api.user = { ...userA };
		api.modal = '';
		api.joinCode = '   ';
		let prevented = false;
		await api.join({
			preventDefault: () => {
				prevented = true;
			}
		} as unknown as SubmitEvent);
		assert.equal(prevented, true);
		assert.equal(api.modal, 'household');
		assert.equal(invalidFocusCalls, 1);
		assert.deepEqual(events, []);

		// Submitting blank code when already on modal === 'household' keeps formSubmitted = true across tick()
		await api.join();
		assert.equal(api.modal, 'household');
		assert.equal(api.formSubmitted, true);
		assert.equal(invalidFocusCalls, 2);
		assert.deepEqual(events, []);

		// 2. Unsynced pre-flight snapshot aborts join before POST /api/household and focuses household input
		const localRecipe = makeRecipe('local-soup', 'Local Soup');
		api.kitchen.recipes = [localRecipe];
		api.joinCode = '  INV-SHARED-CODE  ';
		pendingSyncSnapshot = api.kitchen;
		events.length = 0;
		await api.join();
		assert.deepEqual(events, ['sync:stage', 'sync:flush']);
		assert.equal(
			api.error,
			'Sync or back up your pending kitchen changes before switching accounts or households.'
		);
		assert.equal(api.modal, 'household');
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);
		assert.equal(api.kitchen.recipes[0]?.id, 'local-soup');
		assert.equal(invalidFocusCalls, 3);
		pendingSyncSnapshot = null;

		// 3. First unconfirmed join hits 409 confirm_replace -> opens confirmJoin without setting error or clearing state
		api.apiKey = 'sk-personal-key';
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Personal prompt' };
		api.selected = localRecipe;
		api.inviteCode = 'PERSONAL-INV';
		api.currentInviteId = 'inv-personal-123';
		api.stateEtag = '"etag-old"';
		events.length = 0;
		await api.join();
		assert.deepEqual(events, ['sync:stage', 'sync:flush', 'POST /api/household:join']);
		assert.equal(api.modal, 'confirmJoin');
		assert.equal(api.error, '');
		assert.equal(api.joinCode, '  INV-SHARED-CODE  ');
		assert.equal(api.inviteCode, 'PERSONAL-INV');
		assert.equal(api.currentInviteId, 'inv-personal-123');
		assert.equal(api.apiKey, 'sk-personal-key');
		assert.equal(api.selected?.id, 'local-soup');
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);

		// 4. Pre-mutation error during confirmed join(true) from confirmJoin stays on confirmJoin without focusing household form
		failJoinPreMutation = { status: 400, error: 'Invitation expired.' };
		events.length = 0;
		const focusBeforeConfirmErr = invalidFocusCalls;
		await api.join(true);
		assert.deepEqual(events, ['sync:stage', 'sync:flush', 'POST /api/household:join:confirmed']);
		assert.equal(api.modal, 'confirmJoin');
		assert.equal(api.error, 'Invitation expired.');
		assert.equal(invalidFocusCalls, focusBeforeConfirmErr);
		assert.equal(api.selected?.id, 'local-soup');
		failJoinPreMutation = null;

		// 5. Confirmed join(true) succeeds: clears context/AI/view/invite/joinCode, applies roster, adopts shared kitchen, notifies
		const sharedRecipe = makeRecipe('shared-paella', 'Shared Paella');
		remoteKitchenState = { ...dataMod.createNewUserState(), recipes: [sharedRecipe] };
		remoteStateEtag = '"etag-shared-2"';
		events.length = 0;
		await api.join(true);
		assert.deepEqual(events, [
			'sync:stage',
			'sync:flush',
			'POST /api/household:join:confirmed',
			'sync:clearContext',
			'GET /api/auth',
			'sync:clearContext',
			'sync:prepare:house-shared',
			'GET /api/state',
			'sync:initialize:house-shared:"etag-shared-2"'
		]);
		assert.equal(api.modal, 'household');
		assert.equal(api.error, '');
		assert.equal(api.toastMessage, 'Welcome to your shared kitchen.');
		assert.equal(api.user?.householdId, 'house-shared');
		assert.equal(api.kitchen.recipes[0]?.id, 'shared-paella');
		assert.equal(api.joinCode, '');
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.apiKey, '');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.selected, null);
		assert.equal(api.canManageHousehold, false);
		assert.equal(api.members.length, 2);
		assert.equal(api.householdInvites.length, 1);
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);

		// 6. Partial failure on join(true) AFTER server mutation recovers modal = 'household' and focuses invalid field
		currentAuthUser = { ...userA };
		api.user = { ...userA };
		api.modal = 'confirmJoin';
		api.joinCode = 'INV-PARTIAL-FAIL';
		api.inviteCode = 'OLD-INV';
		api.currentInviteId = 'inv-old';
		failAuthError = 'Temporary auth outage.';
		events.length = 0;
		const focusBeforePartialJoin = invalidFocusCalls;
		await api.join(true);
		assert.deepEqual(events, [
			'sync:stage',
			'sync:flush',
			'POST /api/household:join:confirmed',
			'sync:clearContext',
			'GET /api/auth'
		]);
		assert.equal(api.modal, 'household');
		assert.equal(api.error, 'Temporary auth outage.');
		assert.equal(api.joinCode, '');
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);
		assert.equal(invalidFocusCalls, focusBeforePartialJoin + 1);
		failAuthError = null;

		// 7. leaveHousehold guards busy || householdBusy and keeps modal = 'leave' on pre-mutation error
		api.user = { ...userA, householdId: 'house-shared' };
		api.modal = 'leave';
		api.memberToRemove = { id: userB.id, name: userB.name, email: userB.email, role: 'member' };
		api.busy = true;
		events.length = 0;
		await api.leaveHousehold();
		assert.deepEqual(events, []);
		api.busy = false;

		failLeavePreMutation = 'Cannot leave household right now.';
		await api.leaveHousehold();
		assert.equal(api.modal, 'leave');
		assert.equal(api.error, 'Cannot leave household right now.');
		assert.equal(api.memberToRemove?.id, userB.id);
		assert.equal(api.busy, false);
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);
		failLeavePreMutation = null;

		// 8. Partial failure in leaveHousehold AFTER server mutation recovers modal = 'household' and clears memberToRemove + invites
		api.modal = 'leave';
		api.inviteCode = 'SHARED-INV';
		api.currentInviteId = 'inv-shared';
		api.joinCode = 'LEFTOVER-JOIN';
		failStateError = 'Could not load new personal kitchen.';
		events.length = 0;
		await api.leaveHousehold();
		assert.deepEqual(events, [
			'sync:stage',
			'sync:flush',
			'POST /api/household:leave',
			'sync:clearContext',
			'GET /api/auth',
			'sync:clearContext',
			'sync:prepare:house-personal-new',
			'GET /api/state',
			'sync:failLoad:Could not load new personal kitchen.'
		]);
		assert.equal(api.modal, 'household');
		assert.equal(api.error, 'Could not load new personal kitchen.');
		assert.equal(api.memberToRemove, null);
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.joinCode, '');
		assert.equal(api.canManageHousehold, true);
		assert.equal(api.busy, false);
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);
		failStateError = null;

		// 9. Successful leaveHousehold adopts personal kitchen, resets busy + householdBusy, closes modal, and notifies
		api.user = { ...userA, householdId: 'house-shared' };
		api.modal = 'leave';
		api.memberToRemove = { id: userB.id, name: userB.name, email: userB.email, role: 'member' };
		api.inviteCode = 'ACTIVE-INV';
		api.currentInviteId = 'inv-active';
		const personalRecipe = makeRecipe('solo-omelet', 'Solo Omelet');
		remoteKitchenState = { ...dataMod.createNewUserState(), recipes: [personalRecipe] };
		remoteStateEtag = '"etag-personal-1"';
		events.length = 0;
		await api.leaveHousehold();
		assert.deepEqual(events, [
			'sync:stage',
			'sync:flush',
			'POST /api/household:leave',
			'sync:clearContext',
			'GET /api/auth',
			'sync:clearContext',
			'sync:prepare:house-personal-new',
			'GET /api/state',
			'sync:initialize:house-personal-new:"etag-personal-1"'
		]);
		assert.equal(api.modal, '');
		assert.equal(api.error, '');
		assert.equal(api.toastMessage, 'You now have your own kitchen.');
		assert.equal(api.user?.householdId, 'house-personal-new');
		assert.equal(api.kitchen.recipes[0]?.id, 'solo-omelet');
		assert.equal(api.memberToRemove, null);
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.canManageHousehold, true);
		assert.equal(api.members.length, 1);
		assert.equal(api.busy, false);
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);
	} finally {
		harness.dispose();
	}
});

test('household roster mutations, openLeaveHousehold, and clearActiveInvite preserve busy, error, and invite reset behavior', async () => {
	const ownerMember = { id: userA.id, name: userA.name, email: userA.email, role: 'owner' };
	const guestMember = { id: userB.id, name: userB.name, email: userB.email, role: 'member' };
	let rosterMembers = [ownerMember, guestMember];
	let rosterInvites: { inviteId: string; expiresAt: number }[] = [];
	let rosterCanManage = true;
	let failGetHousehold: string | null = null;
	let failPostAction: Record<string, string> = {};
	let inviteCounter = 0;

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url.endsWith('/api/household') && method === 'GET') {
				if (failGetHousehold) {
					return new Response(JSON.stringify({ error: failGetHousehold }), {
						status: 500,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						members: rosterMembers,
						invites: rosterInvites,
						canManage: rosterCanManage
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/household') && method === 'POST') {
				const body = JSON.parse(String(init?.body ?? '{}'));
				const errMessage = failPostAction[body.action];
				if (errMessage) {
					return new Response(JSON.stringify({ error: errMessage }), {
						status: 400,
						headers: { 'content-type': 'application/json' }
					});
				}
				if (body.action === 'createInvite') {
					inviteCounter++;
					const created = {
						inviteId: `inv-created-${inviteCounter}-0123456789abcdef`,
						inviteCode: `CODE-${inviteCounter}`
					};
					rosterInvites = [
						...rosterInvites,
						{ inviteId: created.inviteId, expiresAt: 1_900_000_000_000 + inviteCounter }
					];
					return new Response(JSON.stringify(created), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				if (body.action === 'revokeInvite') {
					rosterInvites = rosterInvites.filter((item) => item.inviteId !== body.inviteId);
					return new Response(
						JSON.stringify({
							members: rosterMembers,
							invites: rosterInvites,
							canManage: rosterCanManage
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (body.action === 'removeMember') {
					rosterMembers = rosterMembers.filter((item) => item.id !== body.memberId);
					return new Response(
						JSON.stringify({
							members: rosterMembers,
							invites: rosterInvites,
							canManage: rosterCanManage
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					configured: false,
					mode: 'unavailable'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});

	try {
		const { api } = harness;

		// 1. household() opens auth for guests and refreshes roster for signed-in users via runHouseholdMutation
		api.user = null;
		api.mobileNav = true;
		await api.household();
		assert.equal(api.mobileNav, false);
		assert.equal(api.modal, 'auth');

		api.user = { ...userA };
		api.error = 'Stale error';
		failGetHousehold = 'Household service unavailable.';
		await api.household();
		assert.equal(api.modal, 'household');
		assert.equal(api.error, 'Household service unavailable.');
		assert.equal(api.householdBusy, false);

		failGetHousehold = null;
		await api.household();
		assert.equal(api.modal, 'household');
		assert.equal(api.error, '');
		assert.equal(api.canManageHousehold, true);
		assert.equal(api.members.length, 2);
		assert.equal(api.householdBusy, false);

		// 2. invite() creates active invite, refreshes roster, and handles mutation errors cleanly
		failPostAction = { createInvite: 'Invite limit reached.' };
		await api.invite();
		assert.equal(api.error, 'Invite limit reached.');
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.householdBusy, false);

		failPostAction = {};
		await api.invite();
		const firstInviteId = api.currentInviteId;
		assert.equal(api.inviteCode, 'CODE-1');
		assert.match(firstInviteId, /^inv-created-1-/);
		assert.equal(api.householdInvites.length, 1);
		assert.equal(api.error, '');
		assert.equal(api.toastMessage, 'Invite ready. Share it with someone you cook with.');

		// Create a second invite so we can verify selective vs matching revoke resets
		await api.invite();
		const secondInviteId = api.currentInviteId;
		assert.equal(api.inviteCode, 'CODE-2');
		assert.equal(api.householdInvites.length, 2);

		// 3. revokeInvite() preserves active invite when revoking another invite, and clears via clearActiveInvite when matching
		await api.revokeInvite(firstInviteId);
		assert.equal(api.inviteCode, 'CODE-2');
		assert.equal(api.currentInviteId, secondInviteId);
		assert.equal(api.householdInvites.length, 1);
		assert.equal(api.toastMessage, 'Invitation revoked.');

		await api.revokeInvite(secondInviteId);
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.householdInvites.length, 0);

		// 4. applyHouseholdRoster clears stale currentInviteId/inviteCode when server no longer lists it
		await api.invite();
		assert.equal(api.inviteCode, 'CODE-3');
		api.applyHouseholdRoster({
			members: rosterMembers,
			invites: rosterInvites,
			canManage: true
		});
		assert.equal(api.inviteCode, 'CODE-3');

		api.applyHouseholdRoster({
			members: rosterMembers,
			invites: [],
			canManage: true
		});
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');

		// 5. closeDialog() on modal === 'household' clears active invite via clearActiveInvite()
		rosterInvites = [];
		await api.invite();
		assert.equal(api.inviteCode, 'CODE-4');
		api.modal = 'household';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');

		// 6. askRemoveMember and confirmRemoveMember guard owner/self, record errors on failure, and clear memberToRemove on success
		api.askRemoveMember(ownerMember);
		assert.equal(api.memberToRemove, null);
		api.askRemoveMember(guestMember);
		assert.equal(api.modal, 'removeMember');
		assert.equal((api.memberToRemove as { id: string } | null)?.id, guestMember.id);

		failPostAction = { removeMember: 'Could not remove member.' };
		await api.confirmRemoveMember();
		assert.equal(api.modal, 'removeMember');
		assert.equal(api.error, 'Could not remove member.');
		assert.equal((api.memberToRemove as { id: string } | null)?.id, guestMember.id);
		assert.equal(api.householdBusy, false);

		failPostAction = {};
		await api.confirmRemoveMember();
		assert.equal(api.modal, 'household');
		assert.equal(api.error, '');
		assert.equal(api.memberToRemove, null);
		assert.equal(api.members.length, 1);
		assert.equal(api.toastMessage, 'Member removed from the household.');
		assert.equal(api.householdBusy, false);

		// 7. openLeaveHousehold stays separate: solo household opens 'household' with toast, multi-member opens 'leave', and catch opens 'household'
		api.modal = '';
		await api.openLeaveHousehold();
		assert.equal(api.modal, 'household');
		assert.equal(api.toastMessage, 'You already have your own personal kitchen.');

		rosterMembers = [ownerMember, guestMember];
		api.modal = '';
		await api.openLeaveHousehold();
		assert.equal(api.modal, 'leave');
		assert.equal(api.error, '');

		api.modal = '';
		failGetHousehold = 'Unable to check household members.';
		await api.openLeaveHousehold();
		assert.equal(api.modal, 'household');
		assert.equal(api.error, 'Unable to check household members.');
		assert.equal(api.householdBusy, false);
	} finally {
		harness.dispose();
	}
});

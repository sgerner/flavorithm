import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as svelte from 'svelte';
import { render } from 'svelte/server';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import {
	SCAN_PHOTO_ACCEPT,
	SCAN_PHOTO_MIME_TYPES,
	applyGenerateGuestFilters,
	captureGenerateGuestFilters,
	hasAIConnection,
	isHostAIFallbackError,
	isSupportedScanPhotoType,
	resolveContinuationDialogExit,
	resolveDismissedScanModal,
	resolvePostSetupAction,
	shouldOpenPantryOnScanError,
	shouldOpenPantryOnScanSuccess,
	transitionButlerOwner,
	type PendingAIContinuation
} from '../src/lib/ai-continuation.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import { defaultPreferences } from '../src/lib/data.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as identityHeadersMod from '../src/lib/identity-headers.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import type { ResumeDialog } from '../src/lib/voice-config.ts';
import type { StagedPantryItem } from '../src/lib/kitchen-workflows.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	createPageModulePreset,
	defaultFocusStub,
	defaultMotionStub,
	evaluateCommonJsModule,
	iconProxy,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	noopComponentModule,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

function stagedPantrySummary(items: StagedPantryItem[]) {
	return Array.from(items, ({ name, quantity, unit, category }) => ({
		name,
		quantity,
		unit,
		category
	}));
}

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

	// Thinking budget readiness checks
	const budgetReasoning = {
		supportsReasoning: true,
		kind: 'budget' as const,
		budgetMin: 1024,
		budgetMax: 16384
	};
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: {
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				reasoning: { enabled: true, budgetTokens: 2048 }
			},
			apiKey: 'sk-ant',
			modelReasoning: budgetReasoning
		}),
		true
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: {
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				reasoning: { enabled: true, budgetTokens: 50000 }
			},
			apiKey: 'sk-ant',
			modelReasoning: budgetReasoning
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: {
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				reasoning: { enabled: true, budgetTokens: 512 }
			},
			apiKey: 'sk-ant',
			modelReasoning: budgetReasoning
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: {
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				reasoning: { enabled: true, budgetTokens: 1024.5 }
			},
			apiKey: 'sk-ant',
			modelReasoning: budgetReasoning
		}),
		false
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: {
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				reasoning: { enabled: false, budgetTokens: 50000 }
			},
			apiKey: 'sk-ant',
			modelReasoning: budgetReasoning
		}),
		true
	);
	assert.equal(
		hasAIConnection({
			user: userA,
			preferences: {
				provider: 'anthropic',
				model: 'claude-sonnet-4-5',
				reasoning: { enabled: true, budgetTokens: 2048 }
			},
			apiKey: 'sk-ant',
			modelReasoning: budgetReasoning,
			hasInvalidSettings: true
		}),
		false
	);
});

test('resolvePostSetupAction chains Settings when AI is unready and resumes all five workflows when ready', () => {
	assert.equal(resolvePostSetupAction(null, false), 'none');
	assert.equal(resolvePostSetupAction(null, true), 'none');
	assert.equal(resolvePostSetupAction(null, false, true), 'settings');
	assert.equal(resolvePostSetupAction(null, true, true), 'settings');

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
		assert.equal(resolvePostSetupAction(continuation, false, true), 'settings');
		assert.equal(resolvePostSetupAction(continuation, true, true), 'settings');
	}

	assert.equal(
		resolvePostSetupAction({ kind: 'search', query: 'chickpea curry' }, false),
		'resume'
	);
	assert.equal(resolvePostSetupAction({ kind: 'search', query: 'chickpea curry' }, true), 'resume');
});

test('resolveContinuationDialogExit, resolveDismissedScanModal, and isHostAIFallbackError separate confirmation from dismissal', () => {
	const continuations: PendingAIContinuation[] = [
		{ kind: 'import' },
		{ kind: 'generate', prompt: 'Herb frittata' },
		{ kind: 'butler', prompt: 'Scale this recipe', recipeId: 'r-1', servings: 6 },
		{ kind: 'scan', returnToPantryModal: false },
		{ kind: 'nutrition', recipeId: 'r-1', servings: 4 }
	];

	// Recover dismissal always returns to Sign in without consuming continuation
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'recover',
			intent: 'dismiss',
			continuation: { kind: 'scan', returnToPantryModal: false },
			aiReady: false
		}),
		{ action: 'return-to-login' }
	);
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'recover',
			intent: 'dismiss',
			continuation: null,
			aiReady: true
		}),
		{ action: 'return-to-login' }
	);

	// Delete account cancellation returns to Settings when a continuation is pending
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'delete',
			intent: 'dismiss',
			continuation: { kind: 'import' },
			aiReady: true
		}),
		{ action: 'return-to-settings' }
	);
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'delete',
			intent: 'dismiss',
			continuation: null,
			aiReady: true
		}),
		{ action: 'close' }
	);

	// Settings confirm resumes AI workflows only when aiReady, and always resumes online search
	for (const continuation of continuations) {
		assert.deepEqual(
			resolveContinuationDialogExit({
				modal: 'settings',
				intent: 'confirm',
				continuation,
				aiReady: false
			}),
			{ action: 'dismiss' }
		);
		assert.deepEqual(
			resolveContinuationDialogExit({
				modal: 'settings',
				intent: 'confirm',
				continuation,
				aiReady: true
			}),
			{ action: 'resume' }
		);
		// Dismissing Settings or Auth never executes a pending continuation even when AI is ready
		assert.deepEqual(
			resolveContinuationDialogExit({
				modal: 'settings',
				intent: 'dismiss',
				continuation,
				aiReady: true
			}),
			{ action: 'dismiss' }
		);
		assert.deepEqual(
			resolveContinuationDialogExit({
				modal: 'auth',
				intent: 'dismiss',
				continuation,
				aiReady: true
			}),
			{ action: 'dismiss' }
		);
	}

	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'settings',
			intent: 'confirm',
			continuation: { kind: 'search', query: 'miso soup' },
			aiReady: false
		}),
		{ action: 'resume' }
	);
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'settings',
			intent: 'confirm',
			continuation: null,
			aiReady: true
		}),
		{ action: 'close' }
	);

	// Staged scan dismissal opens Pantry whenever a staged file exists or scan started in Pantry modal
	assert.equal(resolveDismissedScanModal(true, false), 'pantry');
	assert.equal(resolveDismissedScanModal(false, true), 'pantry');
	assert.equal(resolveDismissedScanModal(true, true), 'pantry');
	assert.equal(resolveDismissedScanModal(false, false), '');

	// Host AI fallback classification matches 400, 503, and host_ai_unavailable
	assert.equal(isHostAIFallbackError({ status: 400 }), true);
	assert.equal(isHostAIFallbackError({ status: 503 }), true);
	assert.equal(isHostAIFallbackError({ status: 502, code: 'host_ai_unavailable' }), true);
	assert.equal(isHostAIFallbackError({ status: 429 }), false);
	assert.equal(isHostAIFallbackError({ status: 422 }), false);
	assert.equal(isHostAIFallbackError(null), false);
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

const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectContinuationHook(svelteSource: string): string {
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
		get chatGPT() { return chatGPT; },
		set chatGPT(value: any) { chatGPT = value; },
		get pendingAIContinuation() { return pendingAIContinuation; },
		set pendingAIContinuation(value: PendingAIContinuation | null) { pendingAIContinuation = value; },
		get stagedScanFile() { return stagedScanFile; },
		set stagedScanFile(value: File | null) { stagedScanFile = value; },
		get stagedScanUntried() { return stagedScanUntried; },
		set stagedScanUntried(value: boolean) { stagedScanUntried = value; },
		get stagedScanPreview() { return stagedScanPreview; },
		set stagedScanPreview(value: string) { stagedScanPreview = value; },
		get stagedScanItems() { return stagedScanItems; },
		set stagedScanItems(value: StagedPantryItem[]) { stagedScanItems = value; },
		get stagedScanExpiryErrors() { return stagedScanExpiryErrors; },
		normalizeStagedScanItem,
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get pantryExpires() { return pantryExpires; },
		set pantryExpires(value: string) { pantryExpires = value; },
		get pantryExpiresError() { return pantryExpiresError; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		get importSession() { return importSession; },
		set importSession(value: any) { importSession = value; },
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(value: ResumeDialog) { resumeDialog = value; },
		get query() { return query; },
		set query(value: string) { query = value; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		get selectedTags() { return selectedTags; },
		set selectedTags(value: string[]) { selectedTags = value; },
		get selectedCuisine() { return selectedCuisine; },
		set selectedCuisine(value: string) { selectedCuisine = value; },
		get priorityPantryIds() { return priorityPantryIds; },
		set priorityPantryIds(value: string[]) { priorityPantryIds = value; },
		get sessionExpired() { return sessionExpired; },
		set sessionExpired(value: boolean) { sessionExpired = value; },
		get householdLocked() { return householdLocked; },
		get searchQuery() { return searchQuery; },
		set searchQuery(value: string) { searchQuery = value; },
		get searchedQuery() { return searchedQuery; },
		set searchedQuery(value: string) { searchedQuery = value; },
		get searchResults() { return searchResults; },
		set searchResults(value: { title: string; url: string; description: string }[]) { searchResults = value; },
		get capabilities() { return capabilities; },
		set capabilities(value: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = value; },
		get importFromSearch() { return importFromSearch; },
		get autoStartImport() { return autoStartImport; },
		set autoStartImport(value: boolean) { autoStartImport = value; },
		get authMode() { return authMode; },
		set authMode(value: 'login' | 'register') { authMode = value; },
		set name(value: string) { name = value; },
		set email(value: string) { email = value; },
		set password(value: string) { password = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selectedId = value?.id ?? null; },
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
		setButlerChat(value: any) { butlerChat = value; },
		setImageInput(value: any) { imageInput = value; },
		get runtimeAuthMode() { return runtimeAuthMode; },
		set runtimeAuthMode(value: 'local' | 'oidc' | 'proxy' | 'invalid' | null) { runtimeAuthMode = value; },
		get runtimeLogoutUrl() { return runtimeLogoutUrl; },
		set runtimeLogoutUrl(value: string | null) { runtimeLogoutUrl = value; },
		get authMetadataLoaded() { return authMetadataLoaded; },
		set authMetadataLoaded(value: boolean) { authMetadataLoaded = value; },
		get settingsSubmitted() { return settingsSubmitted; },
		set settingsSubmitted(value: boolean) { settingsSubmitted = value; },
		get aiBudgetInvalid() { return aiBudgetInvalid; },
		set aiBudgetInvalid(value: boolean) { aiBudgetInvalid = value; },
		get profileName() { return profileName; },
		set profileName(value: string) { profileName = value; },
		get profileSubmitted() { return profileSubmitted; },
		get newPassword() { return newPassword; },
		set newPassword(value: string) { newPassword = value; },
		get passwordSubmitted() { return passwordSubmitted; },
		get accountFormsDirty() { return accountFormsDirty; },
		get pendingSettingsDiscard() { return pendingSettingsDiscard; },
		discardSettingsAccountEdits,
		keepEditingAccountForms,
		get voiceProvider() { return voice.provider; },
		set voiceProvider(value: 'auto' | 'browser' | 'local' | 'groq' | 'deepgram') { voiceController.setProvider(value); },
		get voiceModel() { return voice.model; },
		set voiceModel(value: string) { voiceController.setModel(value); },
		get voiceApiKey() { return voice.apiKey; },
		set voiceApiKey(value: string) { voiceController.setApiKey(value); },
		get providers() { return providers; },
		set providers(value: any[]) { providers = value; },
		get dialogEl() { return dialogEl; },
		set dialogEl(value: HTMLDivElement) { dialogEl = value; },
		get error() { return error; },
		set error(value: string) { error = value; },
		get toastMessage() { return statusStore.state.toast?.message ?? ''; },
		get toastUndo() {
			return statusStore.state.toast?.undo ? () => { runToastUndo(statusOwner); } : null;
		},
		get toastActionLabel() { return statusStore.state.toast?.actionLabel ?? 'Undo'; },
		get editingShoppingId() { return editingShoppingId; },
		get generatedBatch() { return generatedBatch; },
		set generatedBatch(value: any) { generatedBatch = value; },
		get pendingNutrition() { return pendingNutrition; },
		set pendingNutrition(value: any) { pendingNutrition = value; },
		get busy() { return busy; },
		set busy(value: boolean) { busy = value; },
		get generateBusy() { return generateBusy; },
		get nutritionBusy() { return nutritionBusy; },
		get searchBusy() { return searchBusy; },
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
		get confirmingInviteId() { return confirmingInviteId; },
		set confirmingInviteId(value: string) { confirmingInviteId = value; },
		get inviteCopied() { return inviteCopied; },
		set inviteCopied(value: boolean) { inviteCopied = value; },
		get confirmCloseUncopiedInvite() { return confirmCloseUncopiedInvite; },
		set confirmCloseUncopiedInvite(value: boolean) { confirmCloseUncopiedInvite = value; },
		closeHouseholdWithoutCopyingInvite,
		get joinCode() { return joinCode; },
		set joinCode(value: string) { joinCode = value; },
		get pendingUnsyncedExit() { return pendingUnsyncedExit; },
		setDialogFormEl(value: any) { dialogFormEl = value; },
		setKitchenSync(value: any) { kitchenSync = value; },
		notify,
		dismissToast,
		startEditingShoppingItem,
		handleWindowFocusIn,
		isAIReady,
		restoreAIContinuation,
		dismissAIContinuation,
		finishSettings,
		openSettings,
		changeConnection,
		confirmSettings,
		closeDialog,
		useFirstIngredients,
		cookFromPantry,
		openOnlineSearch,
		clearSearchDialog,
		authenticate,
		openImport,
		importRecipe,
		returnFromImportToSearch,
		openOnboarding,
		openGenerate,
		get generateMaxTime() { return generateMaxTime; },
		set generateMaxTime(value: number) { generateMaxTime = value as any; },
		get generateDiet() { return generateDiet; },
		set generateDiet(value: string) { generateDiet = value as any; },
		get generateAllergies() { return generateAllergies; },
		set generateAllergies(value: string) { generateAllergies = value; },
		generate,
		cancelGenerate,
		saveGeneratedBatch,
		discardGeneratedBatch,
		internetSearch,
		askButler,
		openImportAISettings,
		captureImport,
		refreshNutrition,
		cancelNutrition,
		applyStagedNutrition,
		discardStagedNutrition,
		openRecipeEditor,
		saveEditedRecipe,
		scan,
		scanPantryPhoto,
		cancelScan,
		get scanBusy() { return scanBusy; },
		set scanBusy(value: boolean) { scanBusy = value; },
		get online() { return online; },
		set online(value: boolean) { online = value; },
		get scanReviewOwner() { return scanReviewOwner; },
		set scanReviewOwner(value: string) { scanReviewOwner = value; },
		get scanReviewReady() { return scanReviewReady; },
		openScanReview,
		dismissScanReview,
		openStagedScan,
		dismissStagedScan,
		dictate,
		dictateRecipe,
		dictateShopping,
		startDictation: (target: any) => voiceController.start(target),
		retryVoiceTranscription: () => voiceController.retry(),
		get voiceTarget() { return voice.target; },
		set voiceTarget(value: any) {
			voiceController.setStateForTest({ target: value, retained: Boolean(value) });
		},
		setVoiceCapture(value: any) {
			voiceController.setStateForTest({ capture: value });
		},
		setRecipeEditor(value: any) { recipeEditor = value; },
		setRecipeImportComponent(value: any) { RecipeImportComponent = value; },
		addIngredients,
		startPantryEdit,
		savePantryEdit,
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
		askRevokeInvite: (inviteId: string) => {
			if (!canManageHousehold || householdBusy) return;
			if (!householdInvites.some((invite) => invite.inviteId === inviteId)) return;
			confirmingInviteId = inviteId;
			error = '';
		},
		cancelRevokeInvite: () => {
			if (householdBusy) return;
			confirmingInviteId = '';
		},
		revokeInvite,
		askRemoveMember,
		confirmRemoveMember,
		openLeaveHousehold,
		join,
		leaveHousehold
	});
`;
	return injectScriptHook(svelteSource, hook, 'src/routes/+page.svelte');
}

const hookedPageSource = injectContinuationHook(rawPageSource);
const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

type PageContinuationApi = {
	kitchen: AppState;
	user: User | null;
	page: string;
	modal: string;
	mobileNav: boolean;
	prompt: string;
	apiKey: string;
	chatGPT: {
		hostAdmin?: boolean;
		host?: { model: string } | null;
		configured: boolean;
		mode: string;
		safeReason?: string;
		accounts: unknown[];
	};
	pendingAIContinuation: PendingAIContinuation | null;
	stagedScanFile: File | null;
	stagedScanUntried: boolean;
	stagedScanPreview: string;
	stagedScanItems: StagedPantryItem[];
	readonly stagedScanExpiryErrors: Map<string, string>;
	normalizeStagedScanItem: (item: StagedPantryItem) => void;
	pantryInput: string;
	pantryExpires: string;
	readonly pantryExpiresError: string;
	pantryDraft: PantryDraft | null;
	importSession: importSessionMod.ImportSession;
	resumeDialog: ResumeDialog;
	query: string;
	filter: string;
	selectedTags: string[];
	selectedCuisine: string;
	priorityPantryIds: string[];
	sessionExpired: boolean;
	readonly householdLocked: boolean;
	searchQuery: string;
	searchedQuery: string;
	searchResults: { title: string; url: string; description: string }[];
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	readonly importFromSearch: boolean;
	autoStartImport: boolean;
	authMode: 'login' | 'register';
	name: string;
	email: string;
	password: string;
	selected: Recipe | null;
	selectedMealServings: number | undefined;
	selectedDetailTab: 'recipe' | 'nutrition';
	editingRecipe: Recipe | null;
	editingRecipeMode: 'create' | 'edit';
	butlerOpen: boolean;
	setButlerChat: (value: {
		close?: () => Promise<void>;
		reopen?: (prompt?: string) => Promise<void>;
	}) => void;
	setImageInput: (value: { value: string; files?: File[]; click?: () => void }) => void;
	runtimeAuthMode: 'local' | 'oidc' | 'proxy' | 'invalid' | null;
	runtimeLogoutUrl: string | null;
	authMetadataLoaded: boolean;
	settingsSubmitted: boolean;
	aiBudgetInvalid: boolean;
	profileName: string;
	readonly profileSubmitted: boolean;
	newPassword: string;
	readonly passwordSubmitted: boolean;
	readonly accountFormsDirty: boolean;
	readonly pendingSettingsDiscard: null | 'confirm' | 'dismiss';
	discardSettingsAccountEdits: () => void;
	keepEditingAccountForms: () => Promise<void>;
	voiceProvider: 'auto' | 'browser' | 'local' | 'groq' | 'deepgram';
	voiceModel: string;
	voiceApiKey: string;
	providers: any[];
	dialogEl: HTMLDivElement;
	error: string;
	readonly toastMessage: string;
	readonly toastUndo: (() => void) | null;
	readonly toastActionLabel: string;
	readonly editingShoppingId: string;
	generatedBatch: importSessionMod.GeneratedRecipeBatch;
	pendingNutrition: {
		recipeId: string;
		nutrition: Recipe['nutrition'];
		requested: importSessionMod.NutritionRefreshSnapshot;
	} | null;
	busy: boolean;
	readonly generateBusy: boolean;
	readonly nutritionBusy: boolean;
	readonly searchBusy: boolean;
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
	confirmingInviteId: string;
	inviteCopied: boolean;
	confirmCloseUncopiedInvite: boolean;
	closeHouseholdWithoutCopyingInvite: () => void;
	joinCode: string;
	readonly pendingUnsyncedExit: null | {
		kind: 'logout' | 'join' | 'leave';
		confirmJoinReplace?: boolean;
	};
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
	restoreAIContinuation: () => Promise<void>;
	dismissAIContinuation: () => void;
	finishSettings: () => void;
	openSettings: (focusTarget?: boolean | 'ai' | 'voice') => Promise<void>;
	changeConnection: (providerId?: string) => Promise<void>;
	confirmSettings: () => Promise<void>;
	closeDialog: () => void;
	useFirstIngredients: (items?: AppState['pantry']) => void;
	cookFromPantry: () => void;
	openOnlineSearch: (initialQuery?: string) => void;
	clearSearchDialog: () => void;
	authenticate: (event: SubmitEvent) => Promise<void>;
	openImport: (text?: string, options?: { fromSearch?: boolean; autoCapture?: boolean }) => void;
	importRecipe: (url: string) => void;
	returnFromImportToSearch: () => void;
	openOnboarding: () => void;
	openGenerate: () => void;
	generateMaxTime: number;
	generateDiet: string;
	generateAllergies: string;
	generate: () => Promise<void>;
	cancelGenerate: (clearBatch?: boolean) => void;
	saveGeneratedBatch: () => void;
	discardGeneratedBatch: () => void;
	internetSearch: (event?: SubmitEvent) => Promise<void>;
	askButler: (
		message: string,
		history: { role: 'user' | 'assistant'; content: string }[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<{ reply: string; commands: unknown[] } | null>;
	openImportAISettings: () => void;
	captureImport: (
		input: { url?: string; prompt: string; adjustments?: string; image?: string },
		signal: AbortSignal
	) => Promise<unknown>;
	refreshNutrition: () => Promise<void>;
	cancelNutrition: (clearStaged?: boolean) => void;
	applyStagedNutrition: () => void;
	discardStagedNutrition: () => void;
	openRecipeEditor: (recipe: Recipe) => void;
	saveEditedRecipe: (updated: Recipe, options?: unknown) => { status: string };
	scan: (event: Event) => Promise<void>;
	scanPantryPhoto: (file: File, fromContinuation?: boolean) => Promise<void>;
	cancelScan: (silent?: boolean) => void;
	scanBusy: boolean;
	online: boolean;
	scanReviewOwner: string;
	readonly scanReviewReady: boolean;
	openScanReview: (expectedOwner?: string) => void;
	dismissScanReview: () => void;
	openStagedScan: () => void;
	dismissStagedScan: () => void;
	dictate: () => void;
	dictateRecipe: () => void;
	dictateShopping: () => void;
	startDictation: (target: 'pantry' | 'import' | 'shopping') => Promise<void>;
	retryVoiceTranscription: () => Promise<void>;
	voiceTarget: '' | 'pantry' | 'import' | 'shopping';
	setVoiceCapture: (value: unknown) => void;
	setRecipeEditor: (value: {
		handleEscape?: (event: KeyboardEvent) => void;
		requestCancel?: () => Promise<void> | void;
	}) => void;
	setRecipeImportComponent: (value: unknown) => void;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<void>;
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
	askRevokeInvite: (inviteId: string) => void;
	cancelRevokeInvite: () => void;
	revokeInvite: (inviteId: string) => Promise<void>;
	askRemoveMember: (member: { id: string; name: string; email: string; role: string }) => void;
	confirmRemoveMember: () => Promise<void>;
	openLeaveHousehold: () => Promise<void>;
	join: (eventOrConfirm?: SubmitEvent | boolean) => Promise<void>;
	leaveHousehold: () => Promise<void>;
};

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
	preparePreviewImpl?: (file: File, opts?: { signal?: AbortSignal }) => Promise<string>;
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
	const preparePreview =
		options?.preparePreviewImpl ??
		(async (_file: File, opts?: { signal?: AbortSignal }) => {
			opts?.signal?.throwIfAborted();
			return 'data:image/jpeg;base64,cHJldmlldw==';
		});
	const modMap = createPageModulePreset({
		svelte,
		'#lib/cover-upload.ts': {
			...coverUploadMod,
			prepareAIPhoto: preparePhoto,
			preparePhotoPreview: preparePreview
		},
		'#lib/motion.ts': {
			...defaultMotionStub,
			prefersReducedMotion: () => true
		}
	});

	let api!: PageContinuationApi;
	const assignedUrls: string[] = [];
	const reopenedPrompts: string[] = [];
	const focusedElementIds: string[] = [];
	let butlerCloseCalls = 0;
	const imageInputStub = { value: '', files: [] as File[] };
	const storage = makeMemoryStorage();
	const defaultFetch = async (input: string | URL | Request) => {
		const url = String(input);
		if (url.startsWith('/api/auth')) {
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

	statusMod.resetStatus();
	statusMod.setStatusDomEnv(undefined);
	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'src/routes/+page.svelte',
		allowlist: modMap,
		globals: {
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
				getElementById: (id: string) => ({
					focus: () => {
						focusedElementIds.push(id);
					}
				}),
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
			fetch: options?.fetchImpl ?? defaultFetch,
			__onPageContinuationInit: (instance: PageContinuationApi) => {
				api = instance;
			}
		}
	});
	const disposeEffectRoot = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	const dispose = () => {
		disposeEffectRoot();
		statusMod.resetStatus();
		statusMod.setStatusDomEnv(undefined);
	};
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
		focusedElementIds,
		getButlerCloseCalls: () => butlerCloseCalls,
		imageInputStub,
		storage,
		dispose
	};
}

test('+page.svelte file input binds accept to SCAN_PHOTO_ACCEPT', () => {
	assert.match(rawPageSource, /type="file"\s+accept=\{SCAN_PHOTO_ACCEPT\}/);
});

test('finishSettings resumes all five AI workflows when ready while closeDialog and Escape dismiss without executing', async () => {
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

		// Dismissing Settings via closeDialog or Escape when AI is ready does NOT execute AI calls or reopen Generate/Butler
		const dismissedPhoto = new File([new Uint8Array([7, 8, 9])], 'dismissed.jpg', {
			type: 'image/jpeg'
		});
		api.stagedScanFile = dismissedPhoto;
		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: false };
		api.modal = 'settings';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 0);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, dismissedPhoto);
		assert.equal(api.pendingAIContinuation, null);
		api.stagedScanFile = null;

		api.pendingAIContinuation = { kind: 'generate', prompt: 'Saved prompt on Escape' };
		api.modal = 'settings';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.prompt, 'Saved prompt on Escape');
		assert.equal(api.pendingAIContinuation, null);

		// 1. import continuation via finishSettings (Done)
		api.importSession = {
			...api.importSession,
			url: 'https://example.test/pasta',
			text: '200g pasta'
		};
		api.pendingAIContinuation = { kind: 'import' };
		api.modal = 'settings';
		api.finishSettings();
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importSession.url, 'https://example.test/pasta');

		// 2. generate continuation via finishSettings (Done)
		api.prompt = '';
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Smoky lentil tacos' };
		api.modal = 'settings';
		api.finishSettings();
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Smoky lentil tacos');
		assert.equal(api.pendingAIContinuation, null);

		// 3. butler continuation via finishSettings (Done)
		api.butlerOpen = false;
		api.pendingAIContinuation = { kind: 'butler', prompt: 'Plan three quick dinners.' };
		api.modal = 'settings';
		api.finishSettings();
		await Promise.resolve();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, true);
		assert.deepEqual(reopenedPrompts, ['Plan three quick dinners.']);
		assert.equal(api.pendingAIContinuation, null);
		api.butlerOpen = false;

		// 4. scan continuation via finishSettings (Done) auto-runs vision recognition and populates pantryInput
		const photo = new File([new Uint8Array([1, 2, 3])], 'farmers-market.jpg', {
			type: 'image/jpeg'
		});
		api.stagedScanFile = photo;
		api.pantryInput = '';
		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: false };
		api.modal = 'settings';
		api.finishSettings();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 1);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.pendingAIContinuation, null);
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'Roma tomatoes', quantity: 4, unit: 'each', category: 'Produce' }
		]);

		// 5. nutrition continuation via finishSettings (Done) restores RecipeDetail on Nutrition facts tab
		api.selected = null;
		api.selectedMealServings = undefined;
		api.selectedDetailTab = 'recipe';
		api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'herb-pasta', servings: 6 };
		api.modal = 'settings';
		api.finishSettings();
		assert.equal(api.modal, '');
		assert.equal((api.selected as Recipe | null)?.id, 'herb-pasta');
		assert.equal(api.selectedMealServings, 6);
		assert.equal(api.selectedDetailTab, 'nutrition');
		assert.equal(api.pendingAIContinuation, null);

		// Missing recipe ID falls back safely
		api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'deleted-recipe', servings: 3 };
		api.modal = 'settings';
		api.finishSettings();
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

		// scan initiated outside pantry modal: keeps stagedScanFile in Add ingredients modal for retry or removal
		const inlinePhoto = new File([new Uint8Array([9, 8, 7])], 'counter.png', { type: 'image/png' });
		api.page = 'pantry';
		api.modal = '';
		await api.scanPantryPhoto(inlinePhoto);
		assert.equal(api.modal, 'settings');
		assert.equal(api.stagedScanFile, inlinePhoto);
		api.closeDialog();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, inlinePhoto);
		assert.equal(api.pendingAIContinuation, null);
		api.stagedScanFile = null;

		// scan continuation without stagedScanFile and returnToPantryModal=false closes cleanly to ''
		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: false };
		api.modal = 'settings';
		api.closeDialog();
		assert.equal(api.modal, '');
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

		// 3. Valid photo stages the local file without an auth detour until the user confirms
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
		assert.equal(api.modal, 'pantry');
		assert.equal(api.pendingAIContinuation, null);

		await api.scanPantryPhoto(validPhoto);
		assert.equal(api.modal, 'auth');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: true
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
			if (url.startsWith('/api/auth') && (!init?.method || init.method === 'GET')) {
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
			if (url.startsWith('/api/auth') && init?.method === 'POST') {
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

		// 6. Confirmed expiry keeps the tab identity so the household can stay locked.
		seedSensitiveSessionState(api, imageInputStub);
		currentAuthUser = null;
		await api.refreshAuth();
		assert.equal(api.user?.id, 'user-b');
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

test('generate stages candidates without mutating kitchen or forcing discover, saves only selected items with 250-cap check, and supports snapshot-checked undo', async () => {
	let aiSignals: AbortSignal[] = [];
	const generatedCandidates = [
		makeRecipe('gen-1', 'Smoky Chickpea Skillet'),
		makeRecipe('gen-2', 'Herbed Orzo Salad')
	];
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				if (init?.signal) aiSignals.push(init.signal);
				return new Response(JSON.stringify({ recipes: generatedCandidates }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								configured: false,
								models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }]
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true, state: null, user: userA }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});
	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-5';
		api.apiKey = 'sk-personal-test';
		const baselineRecipe = makeRecipe('base-1', 'Existing Soup');
		api.kitchen.recipes = [baselineRecipe];
		api.page = 'planner';
		api.modal = 'generate';
		api.prompt = 'high-protein Mediterranean dinner';

		await api.generate();

		assert.equal(aiSignals.length, 1);
		assert.equal(aiSignals[0]?.aborted, false);
		// Must NOT mutate kitchen.recipes or redirect page to 'discover' before approval
		assert.deepEqual(
			api.kitchen.recipes.map((item) => item.id),
			['base-1']
		);
		assert.equal(api.page, 'planner');
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, true);
		assert.equal(api.generatedBatch.candidates.length, 2);
		assert.deepEqual(api.generatedBatch.selectedIds, ['gen-1', 'gen-2']);

		// Select only gen-1
		api.generatedBatch.selectedIds = importSessionMod.toggleGeneratedCandidate(
			api.generatedBatch.selectedIds,
			'gen-2'
		);
		assert.deepEqual(api.generatedBatch.selectedIds, ['gen-1']);

		// Enforce 250-recipe cap inline without losing staged batch
		api.kitchen.recipes = Array.from({ length: 250 }, (_, idx) =>
			makeRecipe(`full-${idx}`, `Full ${idx}`)
		);
		api.saveGeneratedBatch();
		assert.match(api.error, /250 recipes/);
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, true);

		// Restore room and save selected candidate
		api.kitchen.recipes = [baselineRecipe];
		api.saveGeneratedBatch();
		assert.equal(api.error, '');
		assert.equal(api.modal, '');
		assert.equal(api.page, 'planner');
		assert.deepEqual(
			api.kitchen.recipes.map((item) => item.id),
			['gen-1', 'base-1']
		);
		assert.equal(api.kitchen.recipes[0]?.saved, true);
		assert.ok(api.toastUndo, 'expected Undo callback after saving generated batch');

		// Undo restores kitchen.recipes, prompt, and reopens modal='generate' with staged batch
		api.prompt = '';
		api.toastUndo!();
		assert.deepEqual(
			api.kitchen.recipes.map((item) => item.id),
			['base-1']
		);
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, true);
		assert.equal(api.generatedBatch.candidates.length, 2);
		assert.deepEqual(api.generatedBatch.selectedIds, ['gen-1']);
		assert.equal(api.prompt, 'high-protein Mediterranean dinner');

		// Save again, mutate kitchen before Undo, and verify conservative stale-snapshot rejection
		api.saveGeneratedBatch();
		assert.ok(api.toastUndo);
		api.kitchen.pantry = [
			{ id: 'p-1', name: 'Lemon', quantity: 2, unit: 'each', category: 'Produce' }
		];
		api.toastUndo!();
		assert.equal(
			api.toastMessage,
			'Your kitchen changed again. Review the current values before editing.'
		);
		assert.deepEqual(
			api.kitchen.recipes.map((item) => item.id),
			['gen-1', 'base-1']
		);
		assert.equal(api.kitchen.pantry.length, 1);
	} finally {
		harness.dispose();
	}
});

test('Cancel, Escape, closeDialog, logout, deleteAccount, and household transitions abort active generate without error toasts or recipe writes', async () => {
	let activeSignal: AbortSignal | undefined;
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				activeSignal = init?.signal ?? undefined;
				return await new Promise<Response>((_resolve, reject) => {
					const onAbort = () =>
						reject(new DOMException('The operation was aborted.', 'AbortError'));
					if (init?.signal?.aborted) {
						onAbort();
						return;
					}
					init?.signal?.addEventListener('abort', onAbort, { once: true });
				});
			}
			if (url.endsWith('/api/household')) {
				return new Response(JSON.stringify({ ok: true, members: [], invites: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								configured: false,
								models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }]
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(
				JSON.stringify({
					ok: true,
					user: null,
					state: null,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});
	try {
		const { api } = harness;
		const configureReadyUser = () => {
			api.user = { ...userA };
			api.kitchen.preferences.usePersonalAI = true;
			api.kitchen.preferences.provider = 'openai';
			api.kitchen.preferences.model = 'gpt-5';
			api.apiKey = 'sk-personal-test';
			api.kitchen.recipes = [makeRecipe('keep-1', 'Keep Dish')];
			api.page = 'planner';
			api.modal = 'generate';
			api.prompt = 'cozy autumn squash';
		};

		// 1. Clicking Cancel while generating
		configureReadyUser();
		const runCancel = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.generateBusy, true);
		api.cancelGenerate(false);
		await runCancel;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.toastMessage, '');
		assert.equal(api.error, '');
		assert.equal(api.prompt, 'cozy autumn squash');
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['keep-1']
		);

		// 2. Pressing Escape while generating keeps Meal planner active and prompt intact
		configureReadyUser();
		const runEscape = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await runEscape;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'planner');
		assert.equal(api.prompt, 'cozy autumn squash');
		assert.equal(api.toastMessage, '');

		// 3. Calling closeDialog() while generating
		configureReadyUser();
		const runClose = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		api.closeDialog();
		await runClose;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.toastMessage, '');
		assert.equal(api.prompt, 'cozy autumn squash');

		// 4. logout() aborts active generate and clears staged batch
		configureReadyUser();
		api.generatedBatch = importSessionMod.stageGeneratedRecipes([
			makeRecipe('staged-1', 'Staged Dish')
		]);
		const runLogout = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await api.logout();
		await runLogout;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.generatedBatch.candidates.length, 0);
		assert.equal(api.generatedBatch.reviewing, false);

		// 5. deleteAccount() aborts active generate and clears staged batch
		configureReadyUser();
		api.generatedBatch = importSessionMod.stageGeneratedRecipes([
			makeRecipe('staged-2', 'Staged Dish 2')
		]);
		api.deletePassword = 'TestablePassword123!';
		const runDelete = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await api.deleteAccount({ preventDefault: () => {} } as unknown as SubmitEvent);
		await runDelete;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.generatedBatch.candidates.length, 0);

		// 6. leaveHousehold() aborts active generate and clears staged batch
		configureReadyUser();
		api.generatedBatch = importSessionMod.stageGeneratedRecipes([
			makeRecipe('staged-3', 'Staged Dish 3')
		]);
		const runLeave = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await api.leaveHousehold();
		await runLeave;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.generatedBatch.candidates.length, 0);
	} finally {
		harness.dispose();
	}
});

test('refreshNutrition validates flat NutritionSchema, stages diff for captured recipe.id, aborts on Cancel/Escape/recipe switch, and supports snapshot-checked undo', async () => {
	let pendingMode = false;
	let activeSignal: AbortSignal | undefined;
	const flatNutritionResponse: Recipe['nutrition'] = {
		calories: 510,
		fat: 19,
		saturatedFat: 4,
		sodium: 430,
		carbs: 55,
		fiber: 8,
		sugar: 5,
		protein: 28
	};
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				activeSignal = init?.signal ?? undefined;
				if (pendingMode) {
					return await new Promise<Response>((_resolve, reject) => {
						const onAbort = () =>
							reject(new DOMException('The operation was aborted.', 'AbortError'));
						if (init?.signal?.aborted) {
							onAbort();
							return;
						}
						init?.signal?.addEventListener('abort', onAbort, { once: true });
					});
				}
				return new Response(JSON.stringify(flatNutritionResponse), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								configured: false,
								models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }]
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true, state: null, user: userA }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});
	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-5';
		api.apiKey = 'sk-personal-test';

		const pasta = { ...makeRecipe('pasta-1', 'Garlic Pasta'), nutritionStale: true };
		const soup = { ...makeRecipe('soup-2', 'Miso Soup'), nutritionStale: false };
		const originalPastaNutrition = structuredClone(pasta.nutrition);
		const originalSoupNutrition = structuredClone(soup.nutrition);
		api.kitchen.recipes = [pasta, soup];

		// 1. Cancel button aborts active refreshNutrition silently
		pendingMode = true;
		api.selected = api.kitchen.recipes[0]!;
		const runCancel = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.nutritionBusy, true);
		api.cancelNutrition(false);
		await runCancel;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.toastMessage, '');
		assert.deepEqual(api.kitchen.recipes[0]?.nutrition, originalPastaNutrition);

		// 2. Escape dismisses RecipeDetail and aborts active refreshNutrition silently
		api.selected = api.kitchen.recipes[0]!;
		const runEscape = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await runEscape;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.selected, null);
		assert.equal(api.toastMessage, '');

		// 3. Switching recipes while refreshNutrition runs aborts silently without cross-recipe mutation
		api.selected = api.kitchen.recipes[0]!;
		const runSwitch = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		api.selected = api.kitchen.recipes[1]!;
		svelte.flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await runSwitch;
		assert.equal(activeSignal?.aborted, true);
		assert.equal(api.toastMessage, '');
		assert.equal(api.pendingNutrition, null);
		assert.deepEqual(api.kitchen.recipes[0]?.nutrition, originalPastaNutrition);
		assert.deepEqual(api.kitchen.recipes[1]?.nutrition, originalSoupNutrition);

		// 4. Flat NutritionSchema response stages diff for captured recipe.id without mutating until Apply estimate
		pendingMode = false;
		api.selected = api.kitchen.recipes[0]!;
		await api.refreshNutrition();
		assert.equal(api.nutritionBusy, false);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingNutrition)), {
			recipeId: 'pasta-1',
			nutrition: flatNutritionResponse,
			requested: {
				servings: api.kitchen.recipes[0]!.servings,
				ingredients: JSON.parse(JSON.stringify(api.kitchen.recipes[0]!.ingredients)),
				nutrition: originalPastaNutrition,
				nutritionStale: true
			}
		});
		assert.deepEqual(JSON.parse(JSON.stringify(api.selected?.nutrition)), originalPastaNutrition);
		assert.equal(api.selected?.nutritionStale, true);

		// Apply estimate updates kitchen.recipes + selected, clears nutritionStale, and registers snapshot-checked Undo
		api.applyStagedNutrition();
		assert.equal(api.pendingNutrition, null);
		assert.deepEqual(
			JSON.parse(JSON.stringify(api.kitchen.recipes[0]?.nutrition)),
			flatNutritionResponse
		);
		assert.equal(api.kitchen.recipes[0]?.nutritionStale, false);
		assert.deepEqual(JSON.parse(JSON.stringify(api.selected?.nutrition)), flatNutritionResponse);
		assert.equal(api.selected?.nutritionStale, false);
		assert.ok(api.toastUndo, 'expected Undo callback after applying nutrition estimate');

		// Undo restores prior nutrition + nutritionStale and re-stages the estimate
		api.toastUndo!();
		assert.deepEqual(
			JSON.parse(JSON.stringify(api.kitchen.recipes[0]?.nutrition)),
			originalPastaNutrition
		);
		assert.equal(api.kitchen.recipes[0]?.nutritionStale, true);
		assert.deepEqual(JSON.parse(JSON.stringify(api.selected?.nutrition)), originalPastaNutrition);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingNutrition)), {
			recipeId: 'pasta-1',
			nutrition: flatNutritionResponse,
			requested: {
				servings: api.kitchen.recipes[0]!.servings,
				ingredients: JSON.parse(JSON.stringify(api.kitchen.recipes[0]!.ingredients)),
				nutrition: originalPastaNutrition,
				nutritionStale: true
			}
		});

		// Apply again, mutate kitchen before Undo, and verify conservative stale-snapshot guard
		api.applyStagedNutrition();
		assert.ok(api.toastUndo);
		api.kitchen.pantry = [
			{ id: 'p-olive', name: 'Olive oil', quantity: 1, unit: 'bottle', category: 'Pantry' }
		];
		api.toastUndo!();
		assert.equal(
			api.toastMessage,
			'Your kitchen changed again. Review the current values before editing.'
		);
		assert.deepEqual(
			JSON.parse(JSON.stringify(api.kitchen.recipes[0]?.nutrition)),
			flatNutritionResponse
		);
		assert.equal(api.kitchen.pantry.length, 1);
	} finally {
		harness.dispose();
	}
});

test('captureImport routes URLs with notes and share strings to /api/recipe-import, and RecipeImport HTTP 422 Open Settings recovers via { kind: "import" }', async () => {
	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const compiledImportJs = compileSvelteClientScript(
		injectScriptHook(
			rawImportSource,
			`(globalThis as any).__onRecipeImportInit?.({
				get error() { return error; },
				get showSettingsRecovery() { return showSettingsRecovery; },
				get retryAvailable() { return retryAvailable; },
				prepare,
				triggerOpenSettings() { openSettings?.(); }
			});`,
			'src/lib/components/RecipeImport.svelte'
		),
		'src/lib/components/RecipeImport.svelte'
	);

	const recipeImportBodies: Record<string, unknown>[] = [];
	let importErrorResponse: { status: number; body: Record<string, unknown> } | null = null;
	let hostReportedByConnections: { model: string } | null = null;
	const structuredRecipe = makeRecipe('smashed-potatoes', 'Crispy Smashed Potatoes');
	structuredRecipe.saved = false;
	structuredRecipe.provenance = 'web-import';
	structuredRecipe.source = 'https://recipes.example.test/smashed-potatoes';

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.startsWith('/api/auth')) {
				return new Response(
					JSON.stringify({
						user: userA,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(
					JSON.stringify({
						configured: Boolean(hostReportedByConnections),
						mode: 'local',
						host: hostReportedByConnections,
						accounts: []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/recipe-import')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				recipeImportBodies.push(body);
				if (importErrorResponse) {
					const nextError = importErrorResponse;
					importErrorResponse = null;
					return new Response(JSON.stringify(nextError.body), {
						status: nextError.status,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						recipe: structuredRecipe,
						assumptions: body.notes ? [`User note: ${body.notes}`] : []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				throw new Error(
					'/api/ai must not be called when photo-free URL import routes to /api/recipe-import'
				);
			}
			if (url.endsWith('/api/models')) {
				return new Response(
					JSON.stringify({
						ok: true,
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								models: [
									{
										id: 'gpt-4o-mini',
										name: 'GPT-4o mini',
										reasoning: { efforts: [], toggle: false }
									},
									{
										id: 'o3-mini',
										name: 'o3-mini',
										reasoning: { efforts: ['low', 'medium', 'high'], toggle: false }
									}
								]
							}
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

	let importApi!: {
		readonly error: string;
		readonly showSettingsRecovery: boolean;
		readonly retryAvailable: boolean;
		prepare: (event: SubmitEvent) => Promise<void>;
		triggerOpenSettings: () => void;
	};
	const importDestroyers: Array<() => void> = [];
	const importExports = {
		default: loadSvelteClientComponent(compiledImportJs, {
			label: 'src/lib/components/RecipeImport.svelte',
			allowlist: {
				svelte: {
					...svelte,
					onDestroy: (fn: () => void) => {
						importDestroyers.push(fn);
					}
				},
				'@lucide/svelte': iconProxy,
				'#lib/cover-upload.ts': coverUploadMod,
				'#lib/identity-headers.ts': identityHeadersMod,
				'#lib/focus.ts': defaultFocusStub,
				'#lib/form-validation.ts': formValidationMod,
				'#lib/import-session.ts': importSessionMod,
				'#lib/motion.ts': defaultMotionStub,
				'#lib/recipe-cover.ts': coverMod,
				'#lib/recipe-draft.ts': recipeDraftMod,
				'#lib/recipe-scraper.ts': scraperMod,
				'./FormField.svelte': noopComponentModule
			},
			globals: {
				AbortController,
				Boolean,
				Error,
				Number,
				Object,
				Promise,
				RegExp,
				String,
				URL,
				console,
				__onRecipeImportInit: (instance: typeof importApi) => {
					importApi = instance;
				}
			}
		})
	};

	let disposeImport = () => {};
	try {
		const { api, focusedElementIds } = harness;
		api.user = { ...userA };
		api.apiKey = '';
		assert.equal(api.isAIReady(), false);

		// 1. Structured URL + user notes routes to /api/recipe-import without AI and records notes in assumptions.
		api.modal = 'import';
		api.importSession = {
			...importSessionMod.emptyImportSession(),
			url: 'https://recipes.example.test/smashed-potatoes',
			text: 'Halve the salt'
		};

		disposeImport = svelteClient.effect_root(() => {
			importExports.default(null, {
				get session() {
					return api.importSession;
				},
				set session(value) {
					api.importSession = value;
				},
				capture: api.captureImport,
				save: () => {},
				dictate: () => {},
				openSettings: api.openImportAISettings
			});
		});

		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(recipeImportBodies.length, 1);
		assert.deepEqual(recipeImportBodies[0], {
			url: 'https://recipes.example.test/smashed-potatoes',
			notes: 'Halve the salt',
			usePersonalAI: true
		});
		assert.equal(api.importSession.draft?.title, 'Crispy Smashed Potatoes');
		assert.deepEqual(api.importSession.assumptions, ['User note: Halve the salt']);

		// 2. Mobile share string in Recipe text or notes routes to /api/recipe-import without AI.
		disposeImport();
		api.importSession = {
			...importSessionMod.emptyImportSession(),
			url: '',
			text: 'Crispy Smashed Potatoes https://recipes.example.test/smashed-potatoes'
		};
		disposeImport = svelteClient.effect_root(() => {
			importExports.default(null, {
				get session() {
					return api.importSession;
				},
				set session(value) {
					api.importSession = value;
				},
				capture: api.captureImport,
				save: () => {},
				dictate: () => {},
				openSettings: api.openImportAISettings
			});
		});

		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(recipeImportBodies.length, 2);
		assert.deepEqual(recipeImportBodies[1], {
			url: 'https://recipes.example.test/smashed-potatoes',
			notes: 'Crispy Smashed Potatoes',
			usePersonalAI: true
		});

		// 3. HTTP 422 on unstructured page shows Open Settings, invokes openSettings('ai') + { kind: 'import' },
		//    and closing Settings (both unready and ready) reopens Import a recipe with url and text intact.
		disposeImport();
		const unstructured422 = {
			status: 422,
			body: {
				error:
					'This page does not publish structured recipe data. Connect a model in Settings to extract it, or paste the recipe text.'
			}
		};
		importErrorResponse = unstructured422;
		api.importSession = {
			...importSessionMod.emptyImportSession(),
			url: 'https://blog.example.test/unstructured-chili',
			text: 'Make it vegetarian'
		};
		disposeImport = svelteClient.effect_root(() => {
			importExports.default(null, {
				get session() {
					return api.importSession;
				},
				set session(value) {
					api.importSession = value;
				},
				capture: api.captureImport,
				save: () => {},
				dictate: () => {},
				openSettings: api.openImportAISettings
			});
		});

		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(importApi.showSettingsRecovery, true);
		assert.equal(importApi.retryAvailable, true);
		assert.match(importApi.error, /Connect a model in Settings/i);

		focusedElementIds.length = 0;
		importApi.triggerOpenSettings();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		assert.ok(
			focusedElementIds.includes('ai-connection-heading'),
			`expected openSettings('ai') to focus #ai-connection-heading, got: ${JSON.stringify(focusedElementIds)}`
		);

		// Closing Settings via Close dialog without connecting AI still restores Import with inputs intact
		api.closeDialog();
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importSession.url, 'https://blog.example.test/unstructured-chili');
		assert.equal(api.importSession.text, 'Make it vegetarian');

		// Clicking Open Settings again, connecting AI, and clicking Done restores Import with inputs intact
		importApi.triggerOpenSettings();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-connected-after-422';
		assert.equal(api.isAIReady(), true);

		api.finishSettings();
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importSession.url, 'https://blog.example.test/unstructured-chili');
		assert.equal(api.importSession.text, 'Make it vegetarian');

		// 4. Stale Host AI (host_ai_unavailable after host was disabled) refreshes connections and retries with personal AI.
		disposeImport();
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};
		api.kitchen.preferences.usePersonalAI = false;
		hostReportedByConnections = null;
		importErrorResponse = {
			status: 503,
			body: {
				error: 'Host AI is temporarily unavailable. Try again or use a personal model in Settings.',
				code: 'host_ai_unavailable'
			}
		};
		api.importSession = {
			...importSessionMod.emptyImportSession(),
			url: 'https://blog.example.test/unstructured-chili',
			text: 'Make it vegetarian'
		};
		disposeImport = svelteClient.effect_root(() => {
			importExports.default(null, {
				get session() {
					return api.importSession;
				},
				set session(value) {
					api.importSession = value;
				},
				capture: api.captureImport,
				save: () => {},
				dictate: () => {},
				openSettings: api.openImportAISettings
			});
		});
		const beforeStaleRetryCount = recipeImportBodies.length;
		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(recipeImportBodies.length, beforeStaleRetryCount + 2);
		assert.deepEqual(recipeImportBodies[beforeStaleRetryCount], {
			url: 'https://blog.example.test/unstructured-chili',
			notes: 'Make it vegetarian',
			usePersonalAI: false,
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			connectionId: aiConnectionsMod.HOST_CONNECTION_ID
		});
		assert.deepEqual(recipeImportBodies[beforeStaleRetryCount + 1], {
			url: 'https://blog.example.test/unstructured-chili',
			notes: 'Make it vegetarian',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'sk-connected-after-422'
		});
		assert.equal(api.importSession.draft?.title, 'Crispy Smashed Potatoes');

		// 5. 422 output_truncated does NOT falsely trigger Open Settings, whereas 409 provider_auth DOES offer Open Settings.
		disposeImport();
		importErrorResponse = {
			status: 422,
			body: {
				error: 'The model stopped before finishing its response. Try again or shorten the request.',
				code: 'output_truncated'
			}
		};
		api.importSession = {
			...importSessionMod.emptyImportSession(),
			url: 'https://blog.example.test/unstructured-chili',
			text: ''
		};
		disposeImport = svelteClient.effect_root(() => {
			importExports.default(null, {
				get session() {
					return api.importSession;
				},
				set session(value) {
					api.importSession = value;
				},
				capture: api.captureImport,
				save: () => {},
				dictate: () => {},
				openSettings: api.openImportAISettings
			});
		});
		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(importApi.showSettingsRecovery, false);

		importErrorResponse = {
			status: 409,
			body: {
				error: 'OpenAI rejected the API key or model access.',
				code: 'provider_auth'
			}
		};
		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(importApi.showSettingsRecovery, true);

		// 6. Reasoning-capable models under Model default attach reasoning: {}, whereas empty-controls models omit reasoning.
		api.kitchen.preferences.model = 'o3-mini';
		api.kitchen.preferences.reasoning = undefined;
		await importApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.deepEqual(recipeImportBodies.at(-1), {
			url: 'https://blog.example.test/unstructured-chili',
			usePersonalAI: true,
			provider: 'openai',
			model: 'o3-mini',
			apiKey: 'sk-connected-after-422',
			reasoning: {}
		});
	} finally {
		disposeImport();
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

		const action = statusMod.trackToastClearance(mockToastNode, 'Short toast.');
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

test('confirmSettings blocks Done when AI or Voice settings are invalid, preserves pendingAIContinuation and live theme previews, and allows clean close via X or Escape', async () => {
	let aiRequestCalls = 0;
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				aiRequestCalls += 1;
				return new Response(JSON.stringify({ recipes: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;
		let focusedCount = 0;
		api.dialogEl = {
			querySelector: (selector: string) =>
				selector.includes('aria-invalid="true"')
					? {
							closest: () => null,
							scrollIntoView: () => {},
							focus: () => {
								focusedCount += 1;
							}
						}
					: null
		} as unknown as HTMLDivElement;

		api.user = { ...userA };
		api.providers = [
			{
				id: 'anthropic',
				name: 'Anthropic',
				supported: true,
				models: [
					{
						id: 'claude-sonnet-4-5',
						name: 'Claude Sonnet 4.5',
						vision: true,
						reasoning: {
							efforts: [],
							toggle: true,
							budgetMin: 1024,
							budgetMax: 16384
						}
					}
				]
			}
		];
		api.kitchen.preferences.provider = 'anthropic';
		api.kitchen.preferences.model = 'claude-sonnet-4-5';
		api.kitchen.preferences.reasoning = { enabled: true, budgetTokens: 2048 };
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Herb roasted salmon' };
		api.modal = 'settings';
		await svelte.tick();

		// 1. Missing API key blocks Done, focuses first invalid control, keeps Settings open & continuation intact, suppresses toast
		api.apiKey = '';
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(api.settingsSubmitted, true);
		assert.equal(focusedCount, 1);
		assert.deepEqual(api.pendingAIContinuation, {
			kind: 'generate',
			prompt: 'Herb roasted salmon'
		});
		assert.notEqual(api.toastMessage, 'Preferences saved.');
		assert.equal(aiRequestCalls, 0);

		// 2. Live theme and dark-mode previews still apply while invalid thinking budget draft blocks Done
		api.apiKey = 'sk-ant-valid';
		api.aiBudgetInvalid = true;
		api.kitchen.preferences.theme = 'terracotta';
		api.kitchen.preferences.dark = true;
		assert.equal(api.isAIReady(), false);
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(focusedCount, 2);
		assert.equal(api.kitchen.preferences.theme, 'terracotta');
		assert.equal(api.kitchen.preferences.dark, true);
		assert.equal(api.kitchen.preferences.reasoning?.budgetTokens, 2048);
		assert.notEqual(api.toastMessage, 'Preferences saved.');

		// 3. Cloud voice provider (groq / deepgram) without voice API key blocks Done
		api.aiBudgetInvalid = false;
		api.voiceProvider = 'groq';
		api.voiceModel = 'whisper-large-v3-turbo';
		api.voiceApiKey = '   ';
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(focusedCount, 3);
		assert.notEqual(api.toastMessage, 'Preferences saved.');

		// 4. Closing via X (closeDialog) with invalid budget closes cleanly without "Preferences saved." and dismisses unready continuation
		api.voiceProvider = 'auto';
		api.aiBudgetInvalid = true;
		api.closeDialog();
		await svelte.tick();
		assert.equal(api.modal, '');
		assert.equal(api.pendingAIContinuation, null);
		assert.notEqual(api.toastMessage, 'Preferences saved.');
		assert.equal(aiRequestCalls, 0);

		// 5. Escape also closes Settings cleanly without "Preferences saved."
		api.modal = 'settings';
		await svelte.tick();
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await svelte.tick();
		assert.equal(api.modal, '');
		assert.notEqual(api.toastMessage, 'Preferences saved.');

		// 6. Valid settings allow Done to close cleanly without announcing "Preferences saved."
		api.aiBudgetInvalid = false;
		api.modal = 'settings';
		await svelte.tick();
		await api.confirmSettings();
		assert.equal(api.modal, '');
		assert.notEqual(api.toastMessage, 'Preferences saved.');
	} finally {
		harness.dispose();
	}
});

test('confirmSettings preserves #134 explicit personal-AI selection without credentials, allows reload-safe non-AI Settings saves, and guards openSettings(ai/voice) and #103/#130 account forms', async () => {
	const recipeImportPayloads: Array<Record<string, unknown>> = [];
	let serverChatGPT = {
		configured: true,
		mode: 'device',
		host: { model: 'gpt-5.4' } as { model: string } | null,
		accounts: [] as unknown[]
	};
	const providerCatalog = [
		{
			id: 'openai',
			name: 'OpenAI',
			supported: true,
			models: [{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true }]
		},
		{
			id: 'anthropic',
			name: 'Anthropic',
			supported: true,
			models: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', vision: true }]
		}
	];
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.startsWith('/api/auth')) {
				return new Response(
					JSON.stringify({
						user: harness.api?.user ?? null,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state')) {
				return new Response(JSON.stringify({ state: harness.api?.kitchen ?? null }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(JSON.stringify(serverChatGPT), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/api/models')) {
				return new Response(JSON.stringify({ providers: providerCatalog }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.endsWith('/api/recipe-import')) {
				recipeImportPayloads.push(
					JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
				);
				return new Response(JSON.stringify({ recipe: makeRecipe('imp-1', 'Toast') }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;
		let focusedCount = 0;
		api.dialogEl = {
			querySelector: (selector: string) =>
				selector.includes('aria-invalid="true"')
					? {
							closest: () => null,
							scrollIntoView: () => {},
							focus: () => {
								focusedCount += 1;
							}
						}
					: null
		} as unknown as HTMLDivElement;

		await svelte.tick();
		await new Promise((resolve) => setTimeout(resolve, 0));

		(harness.storage as unknown as Storage).setItem(
			`flavorithm-voice:${userA.id}`,
			JSON.stringify({ provider: 'groq', model: 'whisper-large-v3-turbo' })
		);
		api.user = { ...userA };
		api.apiKey = '';
		api.voiceApiKey = '';
		await svelte.tick();
		assert.equal(api.voiceProvider, 'groq');
		assert.equal(api.voiceModel, 'whisper-large-v3-turbo');

		// 1. Default without personal-AI override: when Host AI is active and usePersonalAI is unset,
		//    captureImport routes with Host AI (#134).
		serverChatGPT = { configured: true, mode: 'device', host: { model: 'gpt-5.4' }, accounts: [] };
		api.chatGPT = { configured: true, mode: 'device', host: { model: 'gpt-5.4' }, accounts: [] };
		api.kitchen.preferences.usePersonalAI = undefined;
		await api.captureImport(
			{ url: 'https://recipes.example.com/unstructured-ricotta-toast', prompt: '' },
			new AbortController().signal
		);
		assert.deepEqual(recipeImportPayloads.at(-1), {
			url: 'https://recipes.example.com/unstructured-ricotta-toast',
			usePersonalAI: false,
			provider: 'chatgpt',
			model: 'gpt-5.4',
			connectionId: aiConnectionsMod.HOST_CONNECTION_ID
		});

		// 2. Host AI active + signed-in user opens Settings, checks "Use a personal AI connection instead" (#134)
		//    without personal AI credentials, and clicks Done -> succeeds and sends usePersonalAI: true on import.
		serverChatGPT = { configured: true, mode: 'device', host: { model: 'gpt-5.4' }, accounts: [] };
		await api.openSettings(false);
		await svelte.tick();
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.dark = true;
		await api.confirmSettings();
		assert.equal(api.modal, '');
		assert.equal(api.settingsSubmitted, false);
		assert.equal(api.kitchen.preferences.usePersonalAI, true);
		assert.equal(api.kitchen.preferences.dark, true);
		assert.notEqual(api.toastMessage, 'Preferences saved.');

		await api.captureImport(
			{ url: 'https://recipes.example.com/unstructured-ricotta-toast', prompt: '' },
			new AbortController().signal
		);
		assert.deepEqual(recipeImportPayloads.at(-1), {
			url: 'https://recipes.example.com/unstructured-ricotta-toast',
			usePersonalAI: true
		});

		// 3. Opening Settings specifically for AI (openSettings(true)) or Voice (openSettings('voice'))
		//    or actively changing connection requires missing tab-memory API keys before Done.
		await api.openSettings(true);
		await svelte.tick();
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(api.settingsSubmitted, true);
		assert.equal(focusedCount, 1);
		api.closeDialog();

		await api.openSettings('voice');
		await svelte.tick();
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(api.settingsSubmitted, true);
		assert.equal(focusedCount, 2);
		api.closeDialog();

		await api.openSettings(false);
		await svelte.tick();
		await api.changeConnection('anthropic');
		await svelte.tick();
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(focusedCount, 3);
		api.closeDialog();

		// 4. Dirty Account profile or Change password inputs intercept Done with pendingSettingsDiscard without wiping edits or announcing "Preferences saved."
		api.kitchen.preferences.usePersonalAI = false;
		await api.openSettings(false);
		await svelte.tick();
		api.profileName = 'A';
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(api.accountFormsDirty, true);
		assert.equal(api.pendingSettingsDiscard, 'confirm');
		assert.equal(api.profileName, 'A');
		assert.notEqual(api.toastMessage, 'Preferences saved.');

		api.profileName = userA.name;
		api.newPassword = 'short';
		await api.confirmSettings();
		assert.equal(api.modal, 'settings');
		assert.equal(api.accountFormsDirty, true);
		assert.equal(api.pendingSettingsDiscard, 'confirm');
		assert.equal(api.newPassword, 'short');
		assert.notEqual(api.toastMessage, 'Preferences saved.');

		api.discardSettingsAccountEdits();
		await svelte.tick();
		assert.equal(api.newPassword, '');
		assert.equal(api.modal, '');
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
			if (url.startsWith('/api/auth') && method === 'GET') {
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

		// 2. Unsynced pre-flight snapshot aborts join before POST /api/household and opens inline unsynced-exit confirmation
		const localRecipe = makeRecipe('local-soup', 'Local Soup');
		api.kitchen.recipes = [localRecipe];
		api.joinCode = '  INV-SHARED-CODE  ';
		pendingSyncSnapshot = api.kitchen;
		events.length = 0;
		await api.join();
		assert.deepEqual(events, ['sync:stage', 'sync:flush']);
		assert.equal(api.pendingUnsyncedExit?.kind, 'join');
		assert.equal(api.pendingUnsyncedExit?.confirmJoinReplace, false);
		assert.equal(api.error, '');
		assert.equal(api.modal, 'household');
		assert.equal(api.householdBusy, false);
		assert.equal(api.syncing, false);
		assert.equal(api.kitchen.recipes[0]?.id, 'local-soup');
		assert.equal(invalidFocusCalls, 2);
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
		assert.equal(api.pendingUnsyncedExit, null);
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

		// 3. Staged invite confirmation (askRevokeInvite / cancelRevokeInvite) preserves invites on cancel/Escape/close and clears confirmingInviteId on revoke
		api.error = 'Previous error';
		api.askRevokeInvite('inv-nonexistent');
		assert.equal(api.confirmingInviteId, '');
		assert.equal(api.error, 'Previous error');

		api.askRevokeInvite(firstInviteId);
		assert.equal(api.confirmingInviteId, firstInviteId);
		assert.equal(api.error, '');
		assert.equal(api.householdInvites.length, 2);

		api.householdBusy = true;
		api.cancelRevokeInvite();
		assert.equal(api.confirmingInviteId, firstInviteId);
		api.householdBusy = false;

		api.cancelRevokeInvite();
		assert.equal(api.confirmingInviteId, '');
		assert.equal(api.householdInvites.length, 2);
		assert.equal(api.inviteCode, 'CODE-2');

		// Escape and closeDialog clear confirmingInviteId without revoking active invitations
		api.modal = 'household';
		api.askRevokeInvite(firstInviteId);
		assert.equal(api.confirmingInviteId, firstInviteId);
		api.inviteCopied = true;
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, '');
		assert.equal(api.confirmingInviteId, '');
		assert.equal(api.householdInvites.length, 2);

		await api.invite();
		const thirdInviteId = api.currentInviteId;
		assert.equal(api.inviteCode, 'CODE-3');
		assert.equal(api.householdInvites.length, 3);

		// Failed revokeInvite preserves confirmingInviteId so inline confirmation stays mounted; confirmed revokeInvite clears it
		api.modal = 'household';
		api.askRevokeInvite(firstInviteId);
		failPostAction = { revokeInvite: 'Unable to revoke invitation right now.' };
		await api.revokeInvite(firstInviteId);
		assert.equal(api.error, 'Unable to revoke invitation right now.');
		assert.equal(api.confirmingInviteId, firstInviteId);
		assert.equal(api.householdInvites.length, 3);

		failPostAction = {};
		await api.revokeInvite(firstInviteId);
		assert.equal(api.confirmingInviteId, '');
		assert.equal(api.inviteCode, 'CODE-3');
		assert.equal(api.currentInviteId, thirdInviteId);
		assert.equal(api.householdInvites.length, 2);
		assert.equal(api.toastMessage, 'Invitation revoked.');

		api.askRevokeInvite(secondInviteId);
		await api.revokeInvite(secondInviteId);
		assert.equal(api.confirmingInviteId, '');
		assert.equal(api.inviteCode, 'CODE-3');
		assert.equal(api.householdInvites.length, 1);

		api.askRevokeInvite(thirdInviteId);
		await api.revokeInvite(thirdInviteId);
		assert.equal(api.confirmingInviteId, '');
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.householdInvites.length, 0);

		// 4. applyHouseholdRoster clears stale currentInviteId/inviteCode and confirmingInviteId when server no longer lists it or canManage drops
		await api.invite();
		const fourthInviteId = api.currentInviteId;
		assert.equal(api.inviteCode, 'CODE-4');
		api.askRevokeInvite(fourthInviteId);
		assert.equal(api.confirmingInviteId, fourthInviteId);
		api.applyHouseholdRoster({
			members: rosterMembers,
			invites: rosterInvites,
			canManage: true
		});
		assert.equal(api.inviteCode, 'CODE-4');
		assert.equal(api.confirmingInviteId, fourthInviteId);

		api.applyHouseholdRoster({
			members: rosterMembers,
			invites: rosterInvites,
			canManage: false
		});
		assert.equal(api.confirmingInviteId, '');

		api.applyHouseholdRoster({
			members: rosterMembers,
			invites: [],
			canManage: true
		});
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');

		// 5. closeDialog() on modal === 'household' guards an uncopied invite before clearing it
		rosterInvites = [];
		await api.invite();
		assert.equal(api.inviteCode, 'CODE-5');
		assert.equal(api.inviteCopied, false);
		api.modal = 'household';
		api.askRevokeInvite(api.currentInviteId);
		assert.equal(api.confirmingInviteId, api.currentInviteId);
		api.closeDialog();
		assert.equal(api.modal, 'household');
		assert.equal(api.confirmCloseUncopiedInvite, true);
		assert.equal(api.inviteCode, 'CODE-5');
		api.closeHouseholdWithoutCopyingInvite();
		assert.equal(api.modal, '');
		assert.equal(api.confirmCloseUncopiedInvite, false);
		assert.equal(api.inviteCode, '');
		assert.equal(api.currentInviteId, '');
		assert.equal(api.confirmingInviteId, '');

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

test('refreshNutrition delayed response keeps newer manual nutrition and stale flag untouched when only nutrition changes in flight', async () => {
	const pendingNutritionResponses: Array<(nutrition: Recipe['nutrition']) => void> = [];
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				const nutrition = await new Promise<Recipe['nutrition']>((resolve) => {
					pendingNutritionResponses.push(resolve);
				});
				return new Response(JSON.stringify({ nutrition }), {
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
		const { api } = harness;
		const initial = {
			...makeRecipe('lemon-salmon', 'Lemon Salmon'),
			provenance: 'manual' as const,
			nutritionStale: true
		};
		api.kitchen.recipes = [initial];
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready-key';
		assert.equal(api.isAIReady(), true);

		const delayedAiEstimate: Recipe['nutrition'] = {
			calories: 310,
			fat: 11,
			saturatedFat: 2,
			sodium: 290,
			carbs: 18,
			fiber: 3,
			sugar: 2,
			protein: 28
		};

		// 1. Household manual nutrition edit syncs while refreshNutrition is pending -> keeps newer nutrition and nutritionStale: false
		api.selected = api.kitchen.recipes[0];
		const inFlightManualEdit = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(pendingNutritionResponses.length, 1);

		const manualOverride: Recipe['nutrition'] = {
			calories: 560,
			fat: 24,
			saturatedFat: 5,
			sodium: 490,
			carbs: 34,
			fiber: 6,
			sugar: 5,
			protein: 42
		};
		api.kitchen = workflowsMod.saveEditedRecipe(
			JSON.parse(JSON.stringify(api.kitchen)) as AppState,
			{
				...recipeCollectionMod.cloneRecipe(api.kitchen.recipes[0]),
				nutrition: manualOverride
			}
		);
		assert.deepEqual(api.kitchen.recipes[0].nutrition, manualOverride);
		assert.equal(api.kitchen.recipes[0].nutritionStale, false);

		pendingNutritionResponses.shift()!(delayedAiEstimate);
		await inFlightManualEdit;

		assert.deepEqual(api.kitchen.recipes[0].nutrition, manualOverride);
		assert.equal(api.kitchen.recipes[0].nutritionStale, false);
		assert.equal(
			api.toastMessage,
			'Nutrition changed while refreshing. Kept newer nutrition values.'
		);

		// 2. Household manual nutrition cleared to zero while refreshNutrition is pending -> keeps zeroed values and preserves nutritionStale: true
		api.selected = api.kitchen.recipes[0];
		const inFlightZeroClear = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(pendingNutritionResponses.length, 1);

		const zeroNutrition: Recipe['nutrition'] = {
			calories: 0,
			fat: 0,
			saturatedFat: 0,
			sodium: 0,
			carbs: 0,
			fiber: 0,
			sugar: 0,
			protein: 0
		};
		api.kitchen = workflowsMod.saveEditedRecipe(
			JSON.parse(JSON.stringify(api.kitchen)) as AppState,
			{
				...recipeCollectionMod.cloneRecipe(api.kitchen.recipes[0]),
				nutrition: zeroNutrition
			}
		);
		assert.deepEqual(api.kitchen.recipes[0].nutrition, zeroNutrition);
		assert.equal(api.kitchen.recipes[0].nutritionStale, true);

		api.selected = api.kitchen.recipes[0];
		pendingNutritionResponses.shift()!(delayedAiEstimate);
		await inFlightZeroClear;

		assert.deepEqual(api.kitchen.recipes[0].nutrition, zeroNutrition);
		assert.equal(api.kitchen.recipes[0].nutritionStale, true);
		assert.deepEqual(api.selected?.nutrition, zeroNutrition);
		assert.equal(api.selected?.nutritionStale, true);
		assert.equal(
			api.toastMessage,
			'Nutrition changed while refreshing. Kept newer nutrition values.'
		);

		// 2b. Opening RecipeEditor locally while refreshNutrition is pending cancels the in-flight request and preserves the local manual edit
		api.selected = api.kitchen.recipes[0];
		const inFlightLocalEditor = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(pendingNutritionResponses.length, 1);

		api.openRecipeEditor(api.kitchen.recipes[0]);
		const localSave = api.saveEditedRecipe({
			...recipeCollectionMod.cloneRecipe(api.kitchen.recipes[0]),
			nutrition: manualOverride
		});
		assert.equal(localSave.status, 'saved');
		pendingNutritionResponses.shift()!(delayedAiEstimate);
		await inFlightLocalEditor;
		assert.deepEqual(api.kitchen.recipes[0].nutrition, manualOverride);
		assert.equal(api.kitchen.recipes[0].nutritionStale, false);

		// 3. Only nutritionStale changes via household sync while refreshNutrition is pending -> keeps household state untouched
		api.kitchen.recipes = [
			{
				...api.kitchen.recipes[0],
				nutrition: manualOverride,
				nutritionStale: true
			}
		];
		api.selected = api.kitchen.recipes[0];
		const inFlightStaleFlagOnly = api.refreshNutrition();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(pendingNutritionResponses.length, 1);

		api.kitchen.recipes = [
			{
				...api.kitchen.recipes[0],
				nutritionStale: false
			}
		];

		pendingNutritionResponses.shift()!(delayedAiEstimate);
		await inFlightStaleFlagOnly;

		assert.deepEqual(api.kitchen.recipes[0].nutrition, manualOverride);
		assert.equal(api.kitchen.recipes[0].nutritionStale, false);
		assert.equal(
			api.toastMessage,
			'Nutrition changed while refreshing. Kept newer nutrition values.'
		);
	} finally {
		harness.dispose();
	}
});

test('dismissing Generate preserves saved preferences and submitting carries the entire saved or buffered allergy value', async () => {
	const aiPayloads: Array<Record<string, any>> = [];
	const putPayloads: Array<Record<string, any>> = [];
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>;
				aiPayloads.push(body);
				if (body.action === 'generate') {
					return new Response(JSON.stringify({ recipes: [makeRecipe('gen-dal', 'Coconut Dal')] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				if (body.action === 'search') {
					return new Response(
						JSON.stringify({
							results: [
								{
									title: 'Dal Recipe',
									url: 'https://example.test/dal',
									description: 'Spiced lentils.'
								}
							]
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (body.action === 'nutrition') {
					return new Response(
						JSON.stringify({
							calories: 380,
							fat: 12,
							saturatedFat: 6,
							sodium: 410,
							carbs: 48,
							fiber: 9,
							sugar: 5,
							protein: 16
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (body.action === 'vision') {
					return new Response(
						JSON.stringify({
							ingredients: [{ name: 'ginger', quantity: 1, unit: 'piece', category: 'Produce' }]
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (body.action === 'capture') {
					return new Response(
						JSON.stringify({ recipe: makeRecipe('cap-1', 'Captured Dal'), assumptions: [] }),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (body.action === 'chat') {
					return new Response(JSON.stringify({ reply: 'Ready to cook.', commands: [] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
			}
			if (url.endsWith('/api/state') && init?.method === 'PUT') {
				putPayloads.push(JSON.parse(String(init?.body ?? '{}')));
				return new Response(JSON.stringify({ state: null }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"v2"' }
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
		const { api, storage } = harness;
		const prefix = 'salmon, sesame, soy, ';
		const tail = 'severe peanut & tree nut allergy';
		const fullSavedAllergies =
			`${prefix.repeat(Math.floor((2_000 - tail.length) / prefix.length))}`.padEnd(
				2_000 - tail.length,
				' '
			) + tail;
		assert.equal(fullSavedAllergies.length, 2_000);

		const savedRecipe = makeRecipe('herb-rice', 'Herb Rice');
		api.kitchen.recipes = [savedRecipe];
		api.kitchen.preferences.diet = 'Vegetarian';
		api.kitchen.preferences.maxTime = 45;
		api.kitchen.preferences.allergies = fullSavedAllergies;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test';
		api.user = { ...userA };
		api.capabilities = { emailDelivery: false, recipeSearch: true };

		// 1. Opening Generate initializes buffered draft without mutating kitchen.preferences.
		api.openGenerate();
		assert.equal(api.modal, 'generate');
		assert.equal(api.generateDiet, 'vegetarian');
		assert.equal(api.generateMaxTime, 45);
		assert.equal(api.generateAllergies, fullSavedAllergies);
		assert.equal(api.kitchen.preferences.diet, 'Vegetarian');

		const snapshotStorage = () =>
			JSON.stringify(
				Object.keys(storage).map((key) => [key, (storage as unknown as Storage).getItem(key)])
			);
		const storageBeforeCancel = snapshotStorage();
		api.generateMaxTime = 120;
		api.generateDiet = 'vegan';
		api.generateAllergies = 'peanuts, shellfish';

		// Dismissing via closeDialog() preserves saved preferences, storage, and /api/state.
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.maxTime, 45);
		assert.equal(api.kitchen.preferences.diet, 'Vegetarian');
		assert.equal(api.kitchen.preferences.allergies, fullSavedAllergies);
		assert.equal(snapshotStorage(), storageBeforeCancel);
		assert.equal(putPayloads.length, 0);

		// Dismissing via Escape also preserves saved preferences and resets the draft on next open.
		api.openGenerate();
		assert.equal(api.generateMaxTime, 45);
		assert.equal(api.generateDiet, 'vegetarian');
		assert.equal(api.generateAllergies, fullSavedAllergies);
		api.generateMaxTime = 15;
		api.generateDiet = 'low-carb';
		api.generateAllergies = 'cashews';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.maxTime, 45);
		assert.equal(api.kitchen.preferences.diet, 'Vegetarian');
		assert.equal(api.kitchen.preferences.allergies, fullSavedAllergies);

		// 2. Submitting Generate carries the entire 2,000-char saved allergy value alongside buffered overrides without mutating saved preferences.
		api.openGenerate();
		api.prompt = 'Quick coconut curry';
		api.generateMaxTime = 120;
		api.generateDiet = 'dairy-free';
		await api.generate();
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, true);
		api.saveGeneratedBatch();
		assert.equal(api.modal, '');
		assert.equal(aiPayloads.length, 1);
		assert.equal(aiPayloads[0].action, 'generate');
		assert.equal(aiPayloads[0].preferences.maxTime, 120);
		assert.equal(aiPayloads[0].preferences.diet, 'dairy-free');
		assert.equal(aiPayloads[0].preferences.allergies.length, 2_000);
		assert.equal(aiPayloads[0].preferences.allergies, fullSavedAllergies);
		assert.ok(aiPayloads[0].preferences.allergies.endsWith(tail));
		assert.equal(api.kitchen.preferences.maxTime, 45);
		assert.equal(api.kitchen.preferences.diet, 'Vegetarian');
		assert.equal(api.kitchen.preferences.allergies, fullSavedAllergies);

		// 3. Submitting Generate with an edited 2,000-char buffered allergy value carries the entire override while keeping saved preferences intact.
		const overrideTail = 'mustard seed & lupin';
		const fullBufferedOverride =
			`${'celery, sesame, '.repeat(Math.floor((2_000 - overrideTail.length) / 16))}`.padEnd(
				2_000 - overrideTail.length,
				'x'
			) + overrideTail;
		assert.equal(fullBufferedOverride.length, 2_000);
		api.openGenerate();
		api.prompt = 'Herb lentil soup';
		api.generateAllergies = fullBufferedOverride;
		await api.generate();
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, true);
		assert.deepEqual(api.generatedBatch.selectedIds, []);
		api.generatedBatch.selectedIds = importSessionMod.toggleGeneratedCandidate(
			api.generatedBatch.selectedIds,
			api.generatedBatch.candidates[0]!.id
		);
		api.saveGeneratedBatch();
		assert.equal(api.modal, '');
		assert.equal(aiPayloads.length, 2);
		assert.equal(aiPayloads[1].preferences.allergies.length, 2_000);
		assert.equal(aiPayloads[1].preferences.allergies, fullBufferedOverride);
		assert.equal(api.kitchen.preferences.allergies, fullSavedAllergies);

		// 4. Non-generate AI calls omit top-level preferences while chat forwards the full saved allergy value in context.
		api.prompt = 'red lentil dal';
		await api.internetSearch();
		api.selected = savedRecipe;
		await api.refreshNutrition();
		const photo = new File([new Uint8Array([1, 2, 3])], 'fridge.jpg', { type: 'image/jpeg' });
		await api.scanPantryPhoto(photo);
		await api.captureImport(
			{ prompt: '1 cup lentils, simmer 20 min' },
			new AbortController().signal
		);
		await api.askButler('What can I cook tonight?', []);

		const nonGenerateActions = aiPayloads.slice(2).map((payload) => payload.action);
		assert.deepEqual(nonGenerateActions, ['search', 'nutrition', 'vision', 'capture', 'chat']);
		for (const payload of aiPayloads.slice(2)) {
			assert.equal(
				'preferences' in payload,
				false,
				`expected ${payload.action} payload to omit top-level preferences`
			);
		}
		const chatPayload = aiPayloads.at(-1)!;
		assert.equal(JSON.parse(chatPayload.context).preferences.allergies, fullSavedAllergies);
	} finally {
		harness.dispose();
	}
});

test('scanPantryPhoto wraps custom units, addIngredients counts rejected segments accurately, and savePantryEdit updates or falls back names', async () => {
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			if (String(input).endsWith('/api/ai')) {
				return new Response(
					JSON.stringify({
						ingredients: [
							{ name: 'strawberries', quantity: 2, unit: 'punnet', category: 'Produce' },
							{ name: 'marinara sauce', quantity: 3, unit: 'jars', category: 'Pantry' }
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
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		api.kitchen.pantry = [
			{
				id: 'sample-oil',
				name: 'olive oil',
				quantity: 2,
				unit: 'tbsp',
				category: 'Oils',
				sample: true
			}
		];

		// 1. Vision scan wraps custom unit in parentheses while keeping registered units unwrapped
		const photo = new File([new Uint8Array([1, 2, 3])], 'fridge.png', { type: 'image/png' });
		await api.scanPantryPhoto(photo);
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'strawberries', quantity: 2, unit: 'punnet', category: 'Produce' },
			{ name: 'marinara sauce', quantity: 3, unit: 'jar', category: 'Pantry' }
		]);
		await api.addIngredients();
		const berries = api.kitchen.pantry.find((item) => item.name === 'strawberries');
		const marinara = api.kitchen.pantry.find((item) => item.name === 'marinara sauce');
		assert.ok(berries);
		assert.equal(berries.quantity, 2);
		assert.equal(berries.unit, 'punnet');
		assert.equal(berries.category, 'Produce');
		assert.ok(marinara);
		assert.equal(marinara.quantity, 3);
		assert.equal(marinara.unit, 'jar');

		// 2. addIngredients keeps thousands commas and prep clauses without counting them as invalid entries
		api.pantryInput = '1,500 g chicken breast, finely diced\n1,000 ml whole milk\n0 g flour';
		await api.addIngredients();
		const chicken = api.kitchen.pantry.find((item) => item.name === 'chicken breast');
		const milk = api.kitchen.pantry.find((item) => item.name === 'whole milk');
		assert.ok(chicken);
		assert.equal(chicken.quantity, 1500);
		assert.equal(chicken.unit, 'g');
		assert.ok(milk);
		assert.equal(milk.quantity, 1000);
		assert.equal(milk.unit, 'ml');
		assert.match(api.toastMessage, /\(1 invalid entry skipped\)/);

		// 3. Inline pantry name edit promotes sample items on rename and falls back when cleared
		const sampleOil = api.kitchen.pantry.find((item) => item.id === 'sample-oil')!;
		await api.startPantryEdit(sampleOil);
		assert.equal(api.pantryDraft?.name, 'olive oil');
		api.pantryDraft = { ...api.pantryDraft!, name: '  Extra-virgin olive oil  ' };
		await api.savePantryEdit(false);
		const renamedOil = api.kitchen.pantry.find((item) => item.id === 'sample-oil')!;
		assert.equal(renamedOil.name, 'Extra-virgin olive oil');
		assert.equal(renamedOil.sample, undefined);

		await api.startPantryEdit(renamedOil);
		api.pantryDraft = { ...api.pantryDraft!, name: '   ' };
		await api.savePantryEdit(false);
		assert.equal(
			api.kitchen.pantry.find((item) => item.id === 'sample-oil')?.name,
			'Extra-virgin olive oil'
		);
	} finally {
		harness.dispose();
	}
});

test('shouldOpenPantryOnScanSuccess gates unrelated modals, overlays, and active Undo toasts', () => {
	assert.equal(
		shouldOpenPantryOnScanSuccess({
			modal: '',
			hasOverlay: false,
			hasUndoToast: false
		}),
		true
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({
			modal: 'pantry',
			hasOverlay: true,
			hasUndoToast: false
		}),
		true
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({
			modal: 'import',
			hasOverlay: false,
			hasUndoToast: false
		}),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({
			modal: '',
			hasOverlay: true,
			hasUndoToast: false
		}),
		false
	);
	assert.equal(
		shouldOpenPantryOnScanSuccess({
			modal: 'pantry',
			hasOverlay: false,
			hasUndoToast: true
		}),
		false
	);
});

test('SSR +page.svelte renders one shared .scan-status banner across all 5 views without duplicate live-region roles and gates RecipeImport Use voice during scans', () => {
	const pageServerJs = compileSvelteServer(hookedPageSource, 'src/routes/+page.svelte');

	const scanSsrModMap: Record<string, unknown> = createPageModulePreset(
		{
			svelte,
			'#lib/components/DisclosureButton.svelte': noopComponentModule,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			}
		},
		{ mode: 'server' }
	);
	const compileSsrComponent = (filename: string) =>
		evaluateCommonJsModule(compileSvelteServer(readFileSync(filename, 'utf8'), filename), {
			mode: 'server',
			label: filename,
			allowlist: scanSsrModMap,
			globals: {
				Date,
				Intl,
				Boolean,
				Number,
				String,
				Array,
				Object,
				Math,
				Set,
				Map,
				JSON,
				RegExp,
				Error,
				RangeError,
				Promise,
				URL,
				crypto,
				encodeURIComponent,
				setTimeout,
				clearTimeout,
				queueMicrotask
			}
		});
	const formFieldSsr = compileSsrComponent('src/lib/components/FormField.svelte');
	scanSsrModMap['#lib/components/FormField.svelte'] = formFieldSsr;
	scanSsrModMap['./FormField.svelte'] = formFieldSsr;
	scanSsrModMap['#lib/components/PantryView.svelte'] = compileSsrComponent(
		'src/lib/components/PantryView.svelte'
	);
	scanSsrModMap['#lib/components/ShoppingView.svelte'] = compileSsrComponent(
		'src/lib/components/ShoppingView.svelte'
	);
	const dialogCloseSsr = compileSsrComponent('src/lib/components/DialogCloseButton.svelte');
	scanSsrModMap['#lib/components/DialogCloseButton.svelte'] = dialogCloseSsr;
	scanSsrModMap['./DialogCloseButton.svelte'] = dialogCloseSsr;
	scanSsrModMap['#lib/components/MobileDrawer.svelte'] = compileSsrComponent(
		'src/lib/components/MobileDrawer.svelte'
	);
	const modalDialogSsr = compileSsrComponent('src/lib/components/ModalDialog.svelte');
	scanSsrModMap['#lib/components/ModalDialog.svelte'] = modalDialogSsr;
	const statusRegionSsr = compileSsrComponent('src/lib/components/StatusRegion.svelte');
	scanSsrModMap['#lib/components/StatusRegion.svelte'] = statusRegionSsr;
	scanSsrModMap['./StatusRegion.svelte'] = statusRegionSsr;
	scanSsrModMap['#lib/components/RecipeEditor.svelte'] = compileSsrComponent(
		'src/lib/components/RecipeEditor.svelte'
	);
	scanSsrModMap['#lib/components/RecipeImport.svelte'] = compileSsrComponent(
		'src/lib/components/RecipeImport.svelte'
	);

	const renderPageHtml = (setup: (api: PageContinuationApi) => void) => {
		const PageServer = loadSvelteServerComponent(
			pageServerJs,
			scanSsrModMap,
			{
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
				queueMicrotask,
				localStorage: makeMemoryStorage(),
				window: { location: { assign: () => {}, reload: () => {} } },
				navigator: { onLine: true },
				__onPageContinuationInit: (api: PageContinuationApi) => {
					setup(api);
				}
			},
			'src/routes/+page.svelte'
		);
		return render(PageServer, {
			props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		}).body;
	};

	try {
		statusMod.resetStatus();
		for (const view of ['discover', 'pantry', 'planner', 'shopping', 'saved'] as const) {
			const html = renderPageHtml((api) => {
				api.user = { ...userA };
				api.page = view;
				api.modal = '';
				api.scanBusy = true;
			});
			const matches = html.match(/class="scan-status\b[^"]*"/g) ?? [];
			assert.equal(matches.length, 1, `expected exactly 1 .scan-status banner on ${view}`);
			assert.match(html, /Scanning photo for ingredients…/);
			assert.doesNotMatch(html, /class="scan-status[^"]*"[^>]*role="status"/);

			const readyHtml = renderPageHtml((api) => {
				api.user = { ...userA };
				api.page = view;
				api.modal = '';
				api.scanBusy = false;
				api.pantryInput = '2 whole avocados [Produce]';
				api.scanReviewOwner = `${userA.id}:${userA.householdId}`;
			});
			assert.match(readyHtml, /Scanned ingredients are ready to review\./);
			assert.match(readyHtml, />Review ingredients</);
			assert.match(readyHtml, /aria-label="Dismiss scanned ingredients notice"/);

			const stagedClosedHtml = renderPageHtml((api) => {
				api.user = { ...userA };
				api.page = view;
				api.modal = '';
				api.scanBusy = false;
				api.stagedScanFile = new File([new Uint8Array([1, 2])], 'counter-herbs.jpg', {
					type: 'image/jpeg'
				});
			});
			assert.equal(
				(stagedClosedHtml.match(/class="scan-status(?:\s|")/g) ?? []).length,
				1,
				`expected exactly 1 staged-photo .scan-status banner on ${view}`
			);
			assert.match(stagedClosedHtml, /Photo staged:\s*<b[^>]*>counter-herbs\.jpg<\/b>/);
			assert.match(stagedClosedHtml, />Review staged photo</);
			assert.match(stagedClosedHtml, /aria-label="Dismiss staged photo notice"/);
			assert.doesNotMatch(stagedClosedHtml, /class="scan-status[^"]*"[^>]*role="status"/);
		}

		// Inside modal === 'pantry', stagedScanFile renders data: preview in .staged-scan and zero .scan-status banners when idle
		const pantryModalStagedHtml = renderPageHtml((api) => {
			api.user = { ...userA };
			api.page = 'pantry';
			api.modal = 'pantry';
			api.scanBusy = false;
			api.stagedScanFile = new File([new Uint8Array([1, 2])], 'counter-herbs.jpg', {
				type: 'image/jpeg'
			});
			api.stagedScanPreview = 'data:image/jpeg;base64,cHJldmlldw==';
		});
		assert.equal((pantryModalStagedHtml.match(/class="scan-status\b[^"]*"/g) ?? []).length, 0);
		assert.match(pantryModalStagedHtml, /src="data:image\/jpeg;base64,cHJldmlldw=="/);

		// Inside modal === 'pantry', only the dialog .scan-status renders (not a duplicate .main-content one)
		const pantryModalBusyHtml = renderPageHtml((api) => {
			api.user = { ...userA };
			api.page = 'pantry';
			api.modal = 'pantry';
			api.scanBusy = true;
		});
		assert.equal(
			(pantryModalBusyHtml.match(/class="scan-status\b[^"]*"/g) ?? []).length,
			1,
			'expected only the dialog .scan-status when modal === "pantry"'
		);

		// When RecipeEditor is open and modal === 'pantry' opens over it via Review ingredients, RecipeEditor wrapper is inert
		const stackedOverEditorHtml = renderPageHtml((api) => {
			api.user = { ...userA };
			api.editingRecipe = makeRecipe('draft-soup', 'Lentil Soup');
			api.pantryInput = '3 cloves garlic';
			api.modal = 'pantry';
		});
		assert.match(stackedOverEditorHtml, /<div inert(?:\s|>|=)/);
		assert.match(stackedOverEditorHtml, /3 cloves garlic/);

		// RecipeImport inside modal === 'import' renders lazy status before load and Use voice alongside scanBusy prop once loaded
		const importFallbackHtml = renderPageHtml((api) => {
			api.user = { ...userA };
			api.modal = 'import';
			api.scanBusy = true;
		});
		assert.match(importFallbackHtml, /Opening recipe import…/);
		const importBusyHtml = renderPageHtml((api) => {
			api.user = { ...userA };
			api.setRecipeImportComponent(
				(scanSsrModMap['#lib/components/RecipeImport.svelte'] as { default: unknown }).default
			);
			api.modal = 'import';
			api.scanBusy = true;
		});
		assert.match(importBusyHtml, /Use voice/);
	} finally {
		statusMod.resetStatus();
	}
});

test('scanBusy gates manual submission and voice dictation, and addIngredients Undo restores typed text when pantryInput is empty', async () => {
	let voiceCalls = 0;
	const harness = createReactivePage();
	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.pantry = [];
		api.kitchen.shopping = [];
		api.setVoiceCapture({
			hasRetainedAudio: true,
			start: async () => {
				voiceCalls++;
			},
			retry: async () => {
				voiceCalls++;
			},
			stop: () => {},
			cancel: () => {}
		});
		api.voiceTarget = 'pantry';

		// While scanBusy is true, addIngredients and all voice entry points are no-ops
		api.scanBusy = true;
		api.pantryInput = '2 lemons\n1 bunch cilantro';
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.pantryInput, '2 lemons\n1 bunch cilantro');

		api.dictate();
		api.dictateRecipe();
		api.dictateShopping();
		await api.startDictation('pantry');
		await api.retryVoiceTranscription();
		assert.equal(voiceCalls, 0);

		// Once scanBusy clears, addIngredients commits and Undo restores pantryInput when empty
		api.scanBusy = false;
		api.modal = 'pantry';
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 2);
		assert.equal(api.pantryInput, '');
		assert.equal(api.modal, '');
		assert.ok(api.toastUndo);
		assert.equal(api.toastActionLabel, 'Undo');

		api.toastUndo!();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.pantryInput, '2 lemons\n1 bunch cilantro');

		// If the user has already started typing newer text, Undo restores pantry state without clobbering newer input
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 2);
		api.pantryInput = '4 limes';
		assert.ok(api.toastUndo);
		api.toastUndo!();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.pantryInput, '4 limes');
	} finally {
		harness.dispose();
	}
});

test('scan completion behind RecipeEditor, RecipeDetail, ButlerChat, other modals, or active Undo toasts preserves Review ingredients and #211 Escape guard', async () => {
	const harness = createReactivePage({
		fetchImpl: async (input) => {
			if (String(input).endsWith('/api/ai')) {
				return new Response(
					JSON.stringify({
						ingredients: [
							{ name: 'shiitake mushrooms', quantity: 250, unit: 'g', category: 'Produce' }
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
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		const photo = new File([new Uint8Array([1, 2, 3])], 'mushrooms.jpg', { type: 'image/jpeg' });

		// 1. Scan finishes behind RecipeEditor: keeps editor open, preserves #211 Escape delegation, and surfaces Review ingredients
		const draftRecipe = makeRecipe('ramen', 'Miso Mushroom Ramen');
		api.kitchen.recipes = [...api.kitchen.recipes, draftRecipe];
		api.editingRecipe = draftRecipe;
		let editorEscapeCount = 0;
		api.setRecipeEditor({
			handleEscape: (event: KeyboardEvent) => {
				event.preventDefault?.();
				editorEscapeCount++;
			}
		});

		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, '');
		assert.equal(api.editingRecipe?.id, 'ramen');
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'shiitake mushrooms', quantity: 250, unit: 'g', category: 'Produce' }
		]);
		assert.equal(api.scanReviewReady, true);
		assert.equal(api.toastMessage, 'Ingredients spotted. Review them when you’re ready.');
		assert.equal(api.toastActionLabel, 'Review ingredients');
		assert.ok(api.toastUndo);

		// Escape while RecipeEditor is open (before opening Add ingredients) still delegates to #211 RecipeEditor.handleEscape
		let prevented = false;
		api.handleWindowKeydown({
			key: 'Escape',
			get defaultPrevented() {
				return prevented;
			},
			preventDefault() {
				prevented = true;
			}
		} as unknown as KeyboardEvent);
		assert.equal(editorEscapeCount, 1);
		assert.equal(api.editingRecipe?.id, 'ramen');

		// Activating Review ingredients toast action opens Add ingredients over inert RecipeEditor without losing editor draft
		api.toastUndo!();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.editingRecipe?.id, 'ramen');
		assert.equal(api.scanReviewReady, false);
		assert.equal(api.toastMessage, '');

		// Escape closes top modal ('pantry') first, returning to RecipeEditor
		prevented = false;
		api.handleWindowKeydown({
			key: 'Escape',
			get defaultPrevented() {
				return prevented;
			},
			preventDefault() {
				prevented = true;
			}
		} as unknown as KeyboardEvent);
		assert.equal(api.modal, '');
		assert.equal(api.editingRecipe?.id, 'ramen');
		api.editingRecipe = null;
		api.pantryInput = '';

		// 2. Scan finishes behind RecipeDetail (selected) and behind import modal (preserving importSession)
		api.selected = draftRecipe;
		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'ramen');
		assert.equal(api.toastActionLabel, 'Review ingredients');
		api.openScanReview();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.selected?.id, 'ramen');
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'ramen');
		api.selected = null;
		api.pantryInput = '';

		api.modal = 'import';
		api.importSession = { ...api.importSession, text: '2 cups broth' };
		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.text, '2 cups broth');
		assert.equal(api.toastActionLabel, 'Review ingredients');
		api.toastUndo!();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.importSession.text, '2 cups broth');
		api.closeDialog();
		api.pantryInput = '';

		// 3. Scan finishes while a blocking Undo toast is active: preserves Undo toast untouched and exposes scanReviewReady
		let undoRan = 0;
		api.notify('Deleted Miso Soup.', () => {
			undoRan++;
		});
		assert.equal(api.toastActionLabel, 'Undo');
		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, '');
		assert.equal(api.toastMessage, 'Deleted Miso Soup.');
		assert.equal(api.toastActionLabel, 'Undo');
		assert.equal(api.scanReviewReady, true);
		assert.match(statusMod.statusStore.state.buffers.join(' '), /Ingredients spotted\./);

		// User can still run their original Undo AND still review or dismiss the scanned ingredients
		api.toastUndo!();
		assert.equal(undoRan, 1);
		assert.equal(api.scanReviewReady, true);
		api.dismissScanReview();
		assert.equal(api.scanReviewReady, false);
	} finally {
		harness.dispose();
	}
});

test('in-flight and completed background scans stay strictly scoped to the originating household across join, leaveHousehold, refreshAuth, and sign-out', async () => {
	let currentAuthUser: User | null = { ...userA };
	let unblockVision = (): void => {};
	let holdVision = false;

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				if (holdVision) {
					await new Promise<void>((resolve) => {
						unblockVision = resolve;
					});
				}
				return new Response(
					JSON.stringify({
						ingredients: [
							{ name: 'heirloom carrots', quantity: 5, unit: 'whole', category: 'Produce' }
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.startsWith('/api/auth')) {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				if (body?.action === 'logout') {
					currentAuthUser = null;
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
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
			if (url.endsWith('/api/household')) {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				if (body?.action === 'join') {
					currentAuthUser = { ...userA, householdId: 'house-joined' };
				} else if (body?.action === 'leave') {
					currentAuthUser = { ...userA, householdId: 'house-solo' };
				}
				return new Response(
					JSON.stringify({
						ok: true,
						members: currentAuthUser
							? [
									{
										id: currentAuthUser.id,
										name: currentAuthUser.name,
										email: currentAuthUser.email,
										role: 'owner'
									}
								]
							: [],
						invites: [],
						canManage: true
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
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

	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		const photo = new File([new Uint8Array([1, 2, 3])], 'carrots.jpg', { type: 'image/jpeg' });

		// 1. In-flight scan started in house-a does not leak when refreshAuth switches household to house-b
		holdVision = true;
		api.butlerOpen = true;
		const inFlight = api.scanPantryPhoto(photo);
		await Promise.resolve();
		await Promise.resolve();
		currentAuthUser = { ...userA, householdId: 'house-b' };
		await api.refreshAuth();
		unblockVision();
		await inFlight;
		assert.equal(api.user?.householdId, 'house-b');
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.scanReviewReady, false);
		assert.notEqual(api.toastActionLabel, 'Review ingredients');

		// 2. Completed background scan in house-b (behind butlerOpen) stages Review ingredients for house-b,
		//    and joining house-joined wipes pantryInput, scanReviewReady, and any stale Review ingredients callback
		holdVision = false;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		api.butlerOpen = true;
		await api.scanPantryPhoto(photo);
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'heirloom carrots', quantity: 5, unit: 'each', category: 'Produce' }
		]);
		assert.equal(api.scanReviewReady, true);
		assert.equal(api.toastActionLabel, 'Review ingredients');
		const staleReviewCallback = api.toastUndo;
		assert.ok(staleReviewCallback);

		api.joinCode = 'INVITE-JOIN-1234';
		await api.join(true);
		assert.equal(api.user?.householdId, 'house-joined');
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.scanReviewReady, false);
		assert.notEqual(api.toastActionLabel, 'Review ingredients');

		// Invoking the stale callback or openScanReview with the old household owner is a complete no-op
		staleReviewCallback!();
		api.openScanReview(`${userA.id}:house-b`);
		assert.notEqual(api.modal, 'pantry');
		assert.equal(api.stagedScanItems.length, 0);

		// 3. Leaving household and signing out also clear completed background scan review state
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		api.butlerOpen = true;
		await api.scanPantryPhoto(photo);
		assert.equal(api.scanReviewReady, true);
		await api.leaveHousehold();
		assert.equal(api.user?.householdId, 'house-solo');
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.scanReviewReady, false);

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-ready';
		api.butlerOpen = true;
		await api.scanPantryPhoto(photo);
		assert.equal(api.scanReviewReady, true);
		await api.logout();
		assert.equal(api.user, null);
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.scanReviewReady, false);
	} finally {
		harness.dispose();
	}
});

test('online search isolates query from pantry prompts, resumes after guest sign-in without AI setup, pairs results across close, resets on logout, and recovers from failed imports', async () => {
	const searchCalls: Array<{ prompt: string }> = [];
	const recipeImportCalls: Array<Record<string, unknown>> = [];
	let failNextRecipeImportWith422 = false;
	const importedEnchiladaDraft: Recipe = {
		...dataMod.createInitialState().recipes[0],
		id: 'imported-enchiladas',
		title: 'Crispy Spinach Enchiladas',
		source: 'https://recipes.example/enchiladas'
	};
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.startsWith('/api/auth') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}'));
				if (body.action === 'login' || body.action === 'register') {
					return new Response(JSON.stringify({ user: userA }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.startsWith('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: userA,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: true }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/household') && init?.method === 'POST') {
				return new Response(
					JSON.stringify({
						members: [{ id: userA.id, name: userA.name, email: userA.email, role: 'owner' }],
						invites: [],
						canManage: true
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
				return new Response(JSON.stringify({ state: null }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.endsWith('/api/state') && init?.method === 'PUT') {
				const body = JSON.parse(String(init.body ?? '{}'));
				return new Response(JSON.stringify({ state: body.state }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"v1"' }
				});
			}
			if (url.endsWith('/api/recipe-import') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
				recipeImportCalls.push(body);
				if (failNextRecipeImportWith422) {
					failNextRecipeImportWith422 = false;
					return new Response(
						JSON.stringify({
							error:
								'This page does not publish structured recipe data. Connect a model in Settings to extract it, or paste the recipe text.'
						}),
						{ status: 422, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(
					JSON.stringify({
						recipe: importedEnchiladaDraft,
						assumptions: body.notes ? [`User note: ${body.notes}`] : []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				const body = JSON.parse(String(init?.body ?? '{}'));
				if (body.action === 'search') {
					searchCalls.push({ prompt: body.prompt });
					if (body.prompt === 'failing query') {
						return new Response(JSON.stringify({ error: 'Upstream search failed.' }), {
							status: 502,
							headers: { 'content-type': 'application/json' }
						});
					}
					return new Response(
						JSON.stringify({
							results: [
								{
									title: 'Crispy Spinach Enchiladas',
									url: 'https://recipes.example/enchiladas',
									description: 'Baked spinach and feta enchiladas.'
								}
							]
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

	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const importHook = `
	(globalThis as any).__onSearchImportInit?.({
		get showSettingsRecovery() { return needsAISettings && Boolean(openSettings); },
		get hasBackToSearch() { return Boolean(onbacktosearch); },
		prepare,
		triggerOpenSettings: () => openSettings?.()
	});
`;
	const importClientJs = compileSvelteClientScript(
		injectScriptHook(rawImport, importHook, 'src/lib/components/RecipeImport.svelte'),
		'src/lib/components/RecipeImport.svelte'
	);

	let mountedImportApi!: {
		readonly showSettingsRecovery: boolean;
		readonly hasBackToSearch: boolean;
		prepare: (event: SubmitEvent) => Promise<void>;
		triggerOpenSettings: () => void;
	};
	const importDestroyers: Array<() => void> = [];
	const mountedImportExports = {
		default: loadSvelteClientComponent(importClientJs, {
			label: 'src/lib/components/RecipeImport.svelte',
			allowlist: {
				svelte: {
					...svelte,
					onDestroy: (fn: () => void) => {
						importDestroyers.push(fn);
					}
				},
				'@lucide/svelte': iconProxy,
				'#lib/cover-upload.ts': coverUploadMod,
				'#lib/identity-headers.ts': identityHeadersMod,
				'#lib/focus.ts': defaultFocusStub,
				'#lib/form-validation.ts': formValidationMod,
				'#lib/import-session.ts': importSessionMod,
				'#lib/motion.ts': defaultMotionStub,
				'#lib/recipe-cover.ts': coverMod,
				'#lib/recipe-draft.ts': recipeDraftMod,
				'#lib/recipe-scraper.ts': scraperMod,
				'./FormField.svelte': noopComponentModule
			},
			globals: {
				AbortController,
				Error,
				URL,
				Promise,
				Object,
				Array,
				Boolean,
				Number,
				String,
				Math,
				RegExp,
				console,
				__onSearchImportInit: (value: typeof mountedImportApi) => {
					mountedImportApi = value;
				}
			}
		})
	};

	let disposeMountedImport = () => {};
	const unmountImportModal = () => {
		while (importDestroyers.length) importDestroyers.pop()?.();
		disposeMountedImport();
		disposeMountedImport = () => {};
	};

	try {
		const { api } = harness;
		const mountImportModal = () => {
			unmountImportModal();
			disposeMountedImport = svelteClient.effect_root(() => {
				mountedImportExports.default(null, {
					get session() {
						return api.importSession;
					},
					set session(value) {
						api.importSession = value;
					},
					capture: api.captureImport,
					save: () => {},
					dictate: () => {},
					openSettings: api.openImportAISettings,
					get autoCapture() {
						return api.autoStartImport;
					},
					onconsumeautocapture: () => {
						api.autoStartImport = false;
					},
					get onbacktosearch() {
						return api.importFromSearch && api.searchResults.length > 0
							? api.returnFromImportToSearch
							: undefined;
					}
				});
			});
		};
		api.capabilities = { emailDelivery: false, recipeSearch: true };

		// 1. Pantry shortcuts and #210 temporary Generate draft overrides stay isolated from searchQuery and saved preferences.
		const soonDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
		api.kitchen.pantry = [
			{
				id: 'p-spinach',
				name: 'Baby spinach',
				quantity: 2,
				unit: 'cups',
				category: 'Produce',
				expires: soonDate
			}
		];
		api.useFirstIngredients([api.kitchen.pantry[0]]);
		assert.match(api.prompt, /^Use these ingredients first/);
		assert.equal(api.searchQuery, '');
		assert.equal(api.searchResults.length, 0);

		api.cookFromPantry();
		assert.match(api.prompt, /^Build practical recipes around what is currently in my pantry/);
		assert.equal(api.searchQuery, '');

		const savedDietBefore = api.kitchen.preferences.diet;
		const savedMaxTimeBefore = api.kitchen.preferences.maxTime;
		const savedAllergiesBefore = api.kitchen.preferences.allergies;
		api.openGenerate();
		api.generateDiet = 'vegan';
		api.generateMaxTime = 15;
		api.generateAllergies = 'sesame';
		assert.equal(api.kitchen.preferences.diet, savedDietBefore);
		assert.equal(api.kitchen.preferences.maxTime, savedMaxTimeBefore);
		assert.equal(api.kitchen.preferences.allergies, savedAllergiesBefore);
		assert.equal(api.searchQuery, '');
		api.closeDialog();
		assert.equal(api.prompt, '');
		assert.equal(api.kitchen.preferences.diet, savedDietBefore);
		assert.equal(api.kitchen.preferences.allergies, savedAllergiesBefore);

		api.cookFromPantry();
		assert.match(api.prompt, /^Build practical recipes around what is currently in my pantry/);
		assert.equal(api.searchQuery, '');

		// 2. Filtered empty state carries over trimmed local query into online search.
		api.query = '  crispy enchiladas  ';
		api.openOnlineSearch(api.query.trim());
		assert.equal(api.modal, 'search');
		assert.equal(api.searchQuery, 'crispy enchiladas');

		// 3. Guest search announces account requirement via toast, opens auth, and restores search query on cancel via PendingAIContinuation alone.
		await api.internetSearch();
		assert.equal(api.modal, 'auth');
		assert.equal(api.resumeDialog, '');
		assert.match(api.toastMessage, /Sign in or create an account to search recipes online/);
		assert.equal(api.pendingAIContinuation?.kind, 'search');
		assert.equal(
			(api.pendingAIContinuation as { kind: 'search'; query: string } | null)?.query,
			'crispy enchiladas'
		);
		assert.equal(searchCalls.length, 0);

		api.closeDialog();
		assert.equal(api.modal, 'search');
		assert.equal(api.searchQuery, 'crispy enchiladas');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(searchCalls.length, 0);

		// 4. Completing sign-in reopens search and runs the pending query without requiring an AI connection.
		await api.internetSearch();
		assert.equal(api.modal, 'auth');
		api.authMode = 'login';
		api.email = userA.email;
		api.password = 'correct-horse-battery';
		await api.authenticate({ preventDefault() {} } as unknown as SubmitEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));

		assert.equal(api.isAIReady(), false, 'Expected signed-in user to have no AI connection');
		assert.equal(api.modal, 'search');
		assert.deepEqual(searchCalls, [{ prompt: 'crispy enchiladas' }]);
		assert.equal(api.searchedQuery, 'crispy enchiladas');
		assert.equal(api.searchResults.length, 1);
		assert.equal(
			(api.searchResults as { url: string }[])[0]?.url,
			'https://recipes.example/enchiladas'
		);
		assert.match(
			api.prompt,
			/^Build practical recipes around what is currently in my pantry/,
			'Expected AI generation prompt to remain isolated'
		);

		// 5. Closing search snaps unsubmitted edits back to the matched query so query and results stay paired.
		api.searchQuery = 'unsubmitted ramen';
		api.closeDialog();
		assert.equal(api.modal, '');
		api.openOnlineSearch();
		assert.equal(api.modal, 'search');
		assert.equal(api.searchQuery, 'crispy enchiladas');
		assert.equal(api.searchResults.length, 1);

		// 6. Import handoff preserves Undo for existing unsaved drafts, mounts RecipeImport for a single initial fetch, and recovers link + notes through #204's Settings continuation without a second fetch.
		api.importSession = {
			...importSessionMod.emptyImportSession(),
			text: 'unsaved handwritten chili notes'
		};
		api.importRecipe('https://recipes.example/enchiladas');
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.url, 'https://recipes.example/enchiladas');
		assert.equal(api.importFromSearch, true);
		assert.equal(api.autoStartImport, true);
		assert.equal(api.toastMessage, 'Recipe link loaded. Undo to restore your previous import.');
		assert.ok(api.toastUndo);

		// Undo restores previous import session and clears autoStartImport / importFromSearch.
		api.toastUndo?.();
		assert.equal(api.importSession.text, 'unsaved handwritten chili notes');
		assert.equal(api.importFromSearch, false);
		assert.equal(api.autoStartImport, false);

		// Re-importing from search mounts RecipeImport, runs 1 initial /api/recipe-import fetch (422 missing AI), accepts notes, and recovers through Settings without a second fetch.
		failNextRecipeImportWith422 = true;
		api.openOnlineSearch();
		api.importRecipe('https://recipes.example/enchiladas');
		assert.equal(api.modal, 'import');
		assert.equal(api.importFromSearch, true);
		assert.equal(api.autoStartImport, true);
		mountImportModal();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.autoStartImport, false);
		assert.equal(recipeImportCalls.length, 1);
		assert.deepEqual(recipeImportCalls[0], {
			url: 'https://recipes.example/enchiladas',
			usePersonalAI: true
		});
		assert.equal(mountedImportApi.showSettingsRecovery, true);
		assert.equal(mountedImportApi.hasBackToSearch, true);

		api.importSession.text = 'Halve the salt and crisp under broiler';
		mountedImportApi.triggerOpenSettings();
		unmountImportModal();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, '');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'test-key';
		assert.equal(api.isAIReady(), true);

		api.finishSettings();
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importSession.url, 'https://recipes.example/enchiladas');
		assert.equal(api.importSession.text, 'Halve the salt and crisp under broiler');
		assert.equal(api.importFromSearch, true);
		assert.equal(api.autoStartImport, false);

		// Remounting RecipeImport after Settings recovery preserves link, notes, and Back to search results without firing a second automatic fetch.
		mountImportModal();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(recipeImportCalls.length, 1, 'Expected no second automatic fetch after Settings');
		assert.equal(mountedImportApi.hasBackToSearch, true);

		// Explicit retry after Settings recovery sends recovered link + notes together in one request.
		await mountedImportApi.prepare({ preventDefault() {} } as SubmitEvent);
		assert.equal(recipeImportCalls.length, 2);
		assert.deepEqual(recipeImportCalls[1], {
			url: 'https://recipes.example/enchiladas',
			notes: 'Halve the salt and crisp under broiler',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'test-key'
		});
		assert.equal(api.importSession.draft?.title, 'Crispy Spinach Enchiladas');
		assert.deepEqual(api.importSession.assumptions, [
			'User note: Halve the salt and crisp under broiler'
		]);
		unmountImportModal();
		api.importSession = importSessionMod.emptyImportSession();

		// Closing before draft review falls back to active search results.
		api.openOnlineSearch();
		api.importRecipe('https://recipes.example/enchiladas');
		assert.equal(api.modal, 'import');
		api.closeDialog();
		assert.equal(api.modal, 'search');
		assert.equal(api.searchResults.length, 1);

		// Explicit one-tap returnFromImportToSearch also returns to search results.
		api.importRecipe('https://recipes.example/enchiladas');
		assert.equal(api.modal, 'import');
		api.returnFromImportToSearch();
		assert.equal(api.modal, 'search');
		assert.equal(api.importFromSearch, false);

		// 7. Clear button resets query and results; failed new queries and blank filtered empty states never keep mismatched results; signing out resets both.
		api.searchQuery = 'failing query';
		await api.internetSearch();
		assert.equal(api.searchedQuery, '');
		assert.equal(api.searchResults.length, 0);

		api.openOnlineSearch();
		api.searchQuery = 'enchiladas';
		await api.internetSearch();
		assert.equal(api.searchResults.length, 1);

		// Blank local query from a tag/pantry filtered empty state carries over '' and clears mismatched results.
		api.query = '';
		api.openOnlineSearch(api.query.trim());
		assert.equal(api.searchQuery, '');
		assert.equal(api.searchedQuery, '');
		assert.equal(api.searchResults.length, 0);

		api.openOnlineSearch();
		api.searchQuery = 'enchiladas';
		await api.internetSearch();
		assert.equal(api.searchResults.length, 1);
		api.clearSearchDialog();
		assert.equal(api.searchQuery, '');
		assert.equal(api.searchedQuery, '');
		assert.equal(api.searchResults.length, 0);

		api.openOnlineSearch();
		api.searchQuery = 'enchiladas';
		await api.internetSearch();
		assert.equal(api.searchResults.length, 1);
		api.joinCode = 'INV-TEST-123';
		await api.join(true);
		assert.equal(api.searchQuery, '');
		assert.equal(api.searchedQuery, '');
		assert.equal(api.searchResults.length, 0);

		api.openOnlineSearch();
		api.searchQuery = 'enchiladas';
		await api.internetSearch();
		assert.equal(api.searchResults.length, 1);
		await api.leaveHousehold();
		assert.equal(api.searchQuery, '');
		assert.equal(api.searchedQuery, '');
		assert.equal(api.searchResults.length, 0);

		api.openOnlineSearch();
		api.searchQuery = 'enchiladas';
		await api.internetSearch();
		assert.equal(api.searchResults.length, 1);
		await api.logout();
		assert.equal(api.user, null);
		assert.equal(api.searchQuery, '');
		assert.equal(api.searchedQuery, '');
		assert.equal(api.searchResults.length, 0);
	} finally {
		unmountImportModal();
		harness.dispose();
	}
});

test('RecipeImport autoCapture starts extraction immediately, supports instant Cancel, and aborts on Back to search results', async () => {
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const importHook = `
	(globalThis as any).__onRecipeImportInit?.({
		get busy() { return busy; },
		get error() { return error; },
		get retryAvailable() { return retryAvailable; },
		cancelPrepare,
		returnToSearch
	});
`;
	const importClientJs = compileSvelteClientScript(
		injectScriptHook(rawImport, importHook, 'src/lib/components/RecipeImport.svelte'),
		'src/lib/components/RecipeImport.svelte'
	);

	let importApi!: {
		readonly busy: boolean;
		readonly error: string;
		readonly retryAvailable: boolean;
		cancelPrepare: () => void;
		returnToSearch: () => void;
	};
	const importExports = {
		default: loadSvelteClientComponent(importClientJs, {
			label: 'src/lib/components/RecipeImport.svelte',
			allowlist: {
				svelte: { ...svelte, onDestroy: () => {} },
				'@lucide/svelte': iconProxy,
				'#lib/cover-upload.ts': coverUploadMod,
				'#lib/identity-headers.ts': identityHeadersMod,
				'#lib/focus.ts': defaultFocusStub,
				'#lib/form-validation.ts': formValidationMod,
				'#lib/import-session.ts': importSessionMod,
				'#lib/motion.ts': defaultMotionStub,
				'#lib/recipe-cover.ts': coverMod,
				'#lib/recipe-draft.ts': recipeDraftMod,
				'#lib/recipe-scraper.ts': scraperMod,
				'./FormField.svelte': noopComponentModule
			},
			globals: {
				AbortController,
				Error,
				URL,
				Promise,
				Object,
				Array,
				Boolean,
				Number,
				String,
				Math,
				console,
				__onRecipeImportInit: (value: typeof importApi) => {
					importApi = value;
				}
			}
		})
	};

	let captureCalls = 0;
	let observedSignal: AbortSignal | undefined;
	let consumedCount = 0;
	let backCount = 0;

	const session = {
		...importSessionMod.emptyImportSession(),
		url: 'https://recipes.example/blocked-paywall'
	};
	const disposeFirst = svelteClient.effect_root(() => {
		importExports.default(null, {
			session,
			autoCapture: true,
			onconsumeautocapture: () => {
				consumedCount++;
			},
			onbacktosearch: () => {
				backCount++;
			},
			capture: async (_input: unknown, signal: AbortSignal) => {
				captureCalls++;
				observedSignal = signal;
				return new Promise(() => {});
			},
			save: () => {},
			dictate: () => {}
		});
	});

	try {
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(consumedCount, 1);
		assert.equal(captureCalls, 1);
		assert.equal(importApi.busy, true);
		assert.equal(observedSignal?.aborted, false);

		// Immediate Cancel aborts in-flight extraction and keeps URL for retry or Back to search results.
		importApi.cancelPrepare();
		assert.equal(observedSignal?.aborted, true);
		assert.equal(importApi.busy, false);
		assert.equal(importApi.retryAvailable, true);
		assert.match(importApi.error, /Request cancelled/);

		importApi.returnToSearch();
		assert.equal(backCount, 1);
	} finally {
		disposeFirst();
	}
});

test('authenticate clears busy before resuming staged photo scan and preserves #210 guest Generate filters without mutating saved preferences', async () => {
	let aiPayloads: Array<Record<string, any>> = [];
	let statePutCalls = 0;
	let currentAuthUser: User | null = null;
	let hostConfig: { model: string } | null = { model: 'gpt-5-codex' };
	const remoteAccountState = dataMod.createNewUserState();
	remoteAccountState.preferences.maxTime = 60;
	remoteAccountState.preferences.diet = 'none';
	remoteAccountState.preferences.allergies = 'shellfish';

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url.startsWith('/api/auth') && method === 'POST') {
				const body = JSON.parse(String(init?.body ?? '{}'));
				if (body.action === 'logout') {
					currentAuthUser = null;
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				currentAuthUser = { ...userA };
				return new Response(
					JSON.stringify({
						user: currentAuthUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.startsWith('/api/auth') && method === 'GET') {
				return new Response(
					JSON.stringify({
						user: currentAuthUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state') && method === 'GET') {
				return new Response(JSON.stringify({ state: structuredClone(remoteAccountState) }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-1"' }
				});
			}
			if (url.endsWith('/api/state') && method === 'PUT') {
				statePutCalls++;
				return new Response(JSON.stringify({ state: structuredClone(remoteAccountState) }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"etag-2"' }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(
					JSON.stringify({
						configured: true,
						mode: 'local',
						host: hostConfig,
						accounts: []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai') && method === 'POST') {
				const parsed = JSON.parse(String(init?.body ?? '{}'));
				aiPayloads.push(parsed);
				return new Response(
					JSON.stringify({
						ingredients: [{ name: 'Baby spinach', quantity: 200, unit: 'g', category: 'Produce' }],
						recipes: [makeRecipe('gen-vegan', 'Quick Vegan Bowl')]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true, providers: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;

		// 1. Guest stages a pantry photo, signs in with Host AI active -> busy is false before scanPantryPhoto runs, so vision executes immediately
		api.user = null;
		api.modal = '';
		const photo = new File([new Uint8Array([1, 2, 3])], 'spinach.jpg', { type: 'image/jpeg' });
		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, 'auth');
		assert.equal(api.stagedScanFile, photo);

		api.authMode = 'login';
		api.email = userA.email;
		api.password = 'TestablePassword123!';
		await api.authenticate({ preventDefault() {} } as SubmitEvent);
		assert.equal(api.busy, false);
		assert.equal(aiPayloads.length, 1);
		assert.equal(aiPayloads[0].action, 'vision');
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'Baby spinach', quantity: 200, unit: 'g', category: 'Produce' }
		]);

		// 2. Guest buffers Generate filters (#210), navigates Forgot password -> Escape back to Sign in, then signs in without Host AI -> Settings -> Done -> Generate
		await api.logout();
		aiPayloads = [];
		statePutCalls = 0;
		hostConfig = null;

		api.openGenerate();
		api.prompt = '30-minute smoky tofu bowl';
		api.generateMaxTime = 30;
		api.generateDiet = 'vegan';
		await api.generate();
		assert.equal(api.modal, 'auth');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt: '30-minute smoky tofu bowl',
			guestFilters: { maxTime: 30, diet: 'vegan' }
		});

		// Opening Forgot your password? and dismissing via Close or Escape returns to Sign in (login) with continuation intact
		api.modal = 'recover';
		api.closeDialog();
		assert.equal(api.modal, 'auth');
		assert.equal(api.authMode, 'login');
		assert.equal(api.pendingAIContinuation?.kind, 'generate');

		api.modal = 'recover';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, 'auth');
		assert.equal(api.authMode, 'login');
		assert.equal(api.pendingAIContinuation?.kind, 'generate');

		// Completing Sign in without AI chains into Settings, then Done (finishSettings) reopens Generate with guest filter overrides while saved preferences stay untouched
		let stagedSyncWrites = 0;
		api.setKitchenSync({
			prepare: () => {},
			initialize: (_u: User, state: AppState) => {
				api.kitchen = state;
			},
			stage: (_state: AppState, opts?: { echo?: boolean }) => {
				if (!opts?.echo) stagedSyncWrites++;
			},
			snapshot: () => null,
			sync: async () => {},
			clearContext: () => {}
		});
		api.email = userA.email;
		api.password = 'TestablePassword123!';
		await api.authenticate({ preventDefault() {} } as SubmitEvent);
		assert.equal(api.modal, 'settings');
		assert.equal(api.kitchen.preferences.maxTime, 60);
		assert.equal(api.kitchen.preferences.diet, 'none');
		assert.equal(api.kitchen.preferences.allergies, 'shellfish');

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-key';
		stagedSyncWrites = 0;

		api.finishSettings();
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, '30-minute smoky tofu bowl');
		assert.equal(api.generateMaxTime, 30);
		assert.equal(api.generateDiet, 'vegan');
		assert.equal(api.generateAllergies, 'shellfish');
		// Saved account preferences were NOT mutated by buffered Generate overrides
		assert.equal(api.kitchen.preferences.maxTime, 60);
		assert.equal(api.kitchen.preferences.diet, 'none');
		assert.equal(api.kitchen.preferences.allergies, 'shellfish');
		assert.equal(stagedSyncWrites, 0);
		assert.equal(statePutCalls, 0);
	} finally {
		harness.dispose();
	}
});

test('host AI 400 and 503 fallbacks redirect cleanly to Settings with continuations across generate, scan, import, butler (#180), and nutrition', async () => {
	let failHostWith: { status: number; error: string; code?: string } | null = {
		status: 503,
		error: 'Host AI is temporarily unavailable. Connect a personal model in Settings.',
		code: 'host_ai_unavailable'
	};
	let hostReported: { model: string } | null = { model: 'gpt-5-codex' };
	const aiCalls: Array<Record<string, any>> = [];

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(
					JSON.stringify({
						configured: true,
						mode: 'local',
						host: hostReported,
						accounts: []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								models: [
									{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true },
									{ id: 'gpt-text-only', name: 'Text Only', vision: false }
								]
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai') && method === 'POST') {
				const body = JSON.parse(String(init?.body ?? '{}'));
				aiCalls.push(body);
				if (!body.usePersonalAI && failHostWith) {
					return new Response(
						JSON.stringify({
							error: failHostWith.error,
							...(failHostWith.code ? { code: failHostWith.code } : {})
						}),
						{ status: failHostWith.status, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(
					JSON.stringify({
						recipes: [makeRecipe('fallback-stew', 'Fallback Stew')],
						ingredients: [{ name: 'Carrots', quantity: 3, unit: 'whole', category: 'Produce' }],
						recipe: makeRecipe('captured-tart', 'Captured Tart'),
						assumptions: [],
						reply: 'Ready with personal AI.',
						commands: [],
						nutrition: {
							calories: 510,
							fat: 18,
							saturatedFat: 3,
							sodium: 410,
							carbs: 52,
							fiber: 9,
							sugar: 6,
							protein: 28
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state')) {
				return new Response(JSON.stringify({ state: harness?.api?.kitchen ?? null }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({
					ok: true,
					user: userA,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				}),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});

	try {
		const { api, reopenedPrompts } = harness;
		const recipe = makeRecipe('braised-beans', 'Braised Beans');
		api.user = { ...userA };
		api.kitchen.recipes = [recipe];
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};

		// 1. Generate under transient 503 host_ai_unavailable (host still reported by /api/connections/chatgpt):
		// redirects to Settings with error === '', forces personal mode while in Settings, and reverts usePersonalAI if dismissed without personal AI
		api.openGenerate();
		api.prompt = 'Herby white bean soup';
		api.generateDiet = 'vegetarian';
		await api.generate();
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(api.kitchen.preferences.usePersonalAI, true);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt: 'Herby white bean soup',
			guestFilters: { diet: 'vegetarian' }
		});
		assert.match(api.toastMessage, /Host AI is temporarily unavailable/);

		// Dismissing Settings without configuring personal AI reverts forced usePersonalAI override
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.usePersonalAI, undefined);
		assert.equal(api.prompt, 'Herby white bean soup');

		// 2. Butler (#180 pinned recipe context) under 400 host disabled -> Settings -> Done reopens Butler with prompt & pinned recipe
		failHostWith = {
			status: 400,
			error: 'Host AI is not enabled. Connect a personal model in Settings.'
		};
		hostReported = null;
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};
		api.selected = recipe;
		api.selectedMealServings = 6;
		api.selectedDetailTab = 'nutrition';
		api.butlerOpen = true;
		const butlerFallback = await api.askButler('Pair a salad with these beans.', []);
		assert.equal(butlerFallback, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(api.butlerOpen, false);
		assert.equal(api.selected, null);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'butler',
			prompt: 'Pair a salad with these beans.',
			recipeId: 'braised-beans',
			servings: 6,
			baseServings: 4,
			fromMeal: true,
			tab: 'nutrition'
		});

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-fallback';
		api.finishSettings();
		await Promise.resolve();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, true);
		assert.deepEqual(reopenedPrompts, ['Pair a salad with these beans.']);
		api.butlerOpen = false;

		// 3. Scan under 503 host_ai_unavailable without personal AI -> Settings -> Done auto-scans staged photo
		api.apiKey = '';
		api.kitchen.preferences.usePersonalAI = undefined;
		hostReported = { model: 'gpt-5-codex' };
		failHostWith = {
			status: 503,
			error: 'Host AI is temporarily unavailable. Connect a personal model in Settings.',
			code: 'host_ai_unavailable'
		};
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};
		const scanFile = new File([new Uint8Array([4, 5, 6])], 'carrots.jpg', { type: 'image/jpeg' });
		api.pantryInput = '';
		api.modal = '';
		await api.scanPantryPhoto(scanFile);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(api.stagedScanFile, scanFile);
		assert.equal(api.pendingAIContinuation?.kind, 'scan');

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-fallback';
		api.finishSettings();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'Carrots', quantity: 3, unit: 'each', category: 'Produce' }
		]);

		// 4. Non-URL captureImport & refreshNutrition under 503 host_ai_unavailable redirect cleanly to Settings
		api.apiKey = '';
		api.kitchen.preferences.usePersonalAI = undefined;
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};
		api.modal = 'import';
		api.importSession = { ...api.importSession, text: 'Handwritten tart notes' };
		const importFallback = await api.captureImport(
			{ prompt: 'Handwritten tart notes' },
			new AbortController().signal
		);
		assert.equal(importFallback, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		api.closeDialog();
		assert.equal(api.modal, 'import');

		api.modal = '';
		api.selected = recipe;
		api.selectedMealServings = 5;
		await api.refreshNutrition();
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'nutrition',
			recipeId: 'braised-beans',
			servings: 5
		});
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, 'braised-beans');
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');

		// 5. Text-only model (vision === false) records scan & import continuations before opening Settings
		hostReported = null;
		api.chatGPT = { configured: false, mode: 'unavailable', host: null, accounts: [] };
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-text-only';
		api.apiKey = 'sk-personal-fallback';
		await api.openSettings(true);
		api.closeDialog();

		const visionBlockedPhoto = new File([new Uint8Array([1, 1])], 'blocked.png', {
			type: 'image/png'
		});
		await api.scanPantryPhoto(visionBlockedPhoto);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(api.pendingAIContinuation?.kind, 'scan');
		assert.match(api.toastMessage, /cannot scan photos/);
		api.closeDialog();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, visionBlockedPhoto);
		api.stagedScanFile = null;

		api.modal = 'import';
		const photoImportBlocked = await api.captureImport(
			{ prompt: '', image: 'data:image/jpeg;base64,dGVzdA==' },
			new AbortController().signal
		);
		assert.equal(photoImportBlocked, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		assert.match(api.toastMessage, /cannot read photos/);
		api.closeDialog();
		assert.equal(api.modal, 'import');
	} finally {
		harness.dispose();
	}
});

test('refreshAuth identity switch during an in-flight AI request aborts the request and resets busy to false', async () => {
	let currentAuthUser: User | null = null;
	let rejectInFlightAI!: (err: Error) => void;

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url.startsWith('/api/auth') && method === 'GET') {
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
			if (url.endsWith('/api/ai') && method === 'POST') {
				return await new Promise<Response>((_, reject) => {
					rejectInFlightAI = reject;
					init?.signal?.addEventListener(
						'abort',
						() => reject(new DOMException('Aborted', 'AbortError')),
						{ once: true }
					);
				});
			}
			return new Response(JSON.stringify({ ok: true, state: null }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-in-flight';
		api.openGenerate();
		api.prompt = 'Slow braised short ribs';

		const generatePromise = api.generate();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.generateBusy, true);
		assert.equal(api.busy, false);

		// Session expires passively via refreshAuth while generate() is still in flight
		currentAuthUser = null;
		await api.refreshAuth();
		await generatePromise;
		void rejectInFlightAI;

		assert.equal(api.user?.id, userA.id);
		assert.equal(api.generateBusy, false);
		assert.equal(api.busy, false);
		assert.equal(api.pendingAIContinuation, null);
	} finally {
		harness.dispose();
	}
});

test('captureImport keeps #204 link-and-notes route ahead of local text extraction, extracts photo-free structured recipe text locally without AI, and gates freeform prompts on needAI()', async () => {
	const recipeImportCalls: Array<{ url: string; notes?: string }> = [];
	let aiEndpointCalls = 0;
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/recipe-import')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as { url: string; notes?: string };
				recipeImportCalls.push(body);
				return new Response(
					JSON.stringify({
						recipe: {
							...makeRecipe('web-imported', 'Web Imported Soup'),
							saved: false,
							provenance: 'web-import'
						},
						assumptions: []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				aiEndpointCalls += 1;
				return new Response(JSON.stringify({ error: 'Unexpected /api/ai call' }), {
					status: 500,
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
		const { api } = harness;
		const structuredNotesText = [
			'Weeknight Garlic Noodles',
			'Servings: 2',
			'Ingredients:',
			'- 1/2 lb spaghetti',
			'- 3 cloves garlic',
			'- 2 tbsp butter',
			'Steps:',
			'1. Boil pasta until al dente.',
			'2. Toss with garlic butter and pasta water.'
		].join('\n');

		// 1. #204 link-and-notes priority: when input.url or an embedded share URL is present alongside structured notes,
		//    captureImport takes the #204 URL route first (prompting auth for guests and calling /api/recipe-import for signed-in users)
		//    instead of intercepting with local text extraction.
		api.user = null;
		api.modal = 'import';
		const guestUrlPlusNotes = await api.captureImport(
			{
				url: 'https://recipes.example.com/garlic-noodles',
				prompt: structuredNotesText
			},
			new AbortController().signal
		);
		assert.equal(guestUrlPlusNotes, null);
		assert.equal(api.modal, 'auth');
		assert.equal(api.resumeDialog, 'import');
		assert.equal(recipeImportCalls.length, 0);

		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = '';
		assert.equal(api.isAIReady(), false);
		api.modal = 'import';

		const urlPlusNotes = (await api.captureImport(
			{
				url: 'https://recipes.example.com/garlic-noodles',
				prompt: structuredNotesText
			},
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(urlPlusNotes);
		assert.equal(urlPlusNotes.recipe.provenance, 'web-import');
		assert.equal(recipeImportCalls.length, 1);
		assert.equal(recipeImportCalls[0].url, 'https://recipes.example.com/garlic-noodles');
		assert.equal(recipeImportCalls[0].notes, structuredNotesText);

		// Bare link or link with two short note lines inside prompt declines local structured parsing
		// and routes to /api/recipe-import for signed-in users (and prompts guests to sign in).
		const shortNotesText = 'Halve the garlic\nAdd chili flakes at the end';
		const shareStringResult = (await api.captureImport(
			{
				prompt: `https://recipes.example.com/garlic-noodles\n${shortNotesText}`
			},
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(shareStringResult);
		assert.equal(shareStringResult.recipe.provenance, 'web-import');
		assert.equal(recipeImportCalls.length, 2);
		assert.equal(recipeImportCalls[1].url, 'https://recipes.example.com/garlic-noodles');
		assert.equal(recipeImportCalls[1].notes, shortNotesText);

		api.user = null;
		api.modal = 'import';
		const guestShortNotesUrl = await api.captureImport(
			{
				prompt: `https://recipes.example.com/garlic-noodles\n${shortNotesText}`
			},
			new AbortController().signal
		);
		assert.equal(guestShortNotesUrl, null);
		assert.equal(api.modal, 'auth');
		assert.equal(api.resumeDialog, 'import');
		assert.equal(recipeImportCalls.length, 2);

		// 2. Guest (api.user = null) pasting photo-free structured recipe text (including formatRecipeShareText
		//    output with Source: Name (https://...)) extracts locally without auth or network.
		api.user = null;
		api.modal = 'import';
		const guestSharedWithSource = (await api.captureImport(
			{
				prompt: `${structuredNotesText}\n\nSource: Grandma's Table (https://recipes.example.com/garlic-noodles)`
			},
			new AbortController().signal
		)) as { recipe: Recipe; assumptions: string[] } | null;
		assert.ok(guestSharedWithSource);
		assert.equal(guestSharedWithSource.recipe.title, 'Weeknight Garlic Noodles');
		assert.equal(guestSharedWithSource.recipe.provenance, 'manual');
		assert.equal(guestSharedWithSource.recipe.sourceName, "Grandma's Table");
		assert.equal(guestSharedWithSource.recipe.source, 'https://recipes.example.com/garlic-noodles');
		assert.equal(api.modal, 'import');
		assert.equal(recipeImportCalls.length, 2);
		assert.equal(aiEndpointCalls, 0);

		const guestLocal = (await api.captureImport(
			{ prompt: structuredNotesText },
			new AbortController().signal
		)) as { recipe: Recipe; assumptions: string[] } | null;
		assert.ok(guestLocal);
		assert.equal(guestLocal.recipe.title, 'Weeknight Garlic Noodles');
		assert.equal(guestLocal.recipe.provenance, 'manual');
		assert.equal(guestLocal.recipe.servings, 2);
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(recipeImportCalls.length, 2);
		assert.equal(aiEndpointCalls, 0);

		// 3. Signed-in household (including while offline without AI) extracts formatRecipeShareText locally,
		//    bare URLs still route to /api/recipe-import, and freeform prompts still gate on needAI().
		api.user = { ...userA };
		api.online = false;
		assert.equal(api.isAIReady(), false);

		const offlineSignedInShared = (await api.captureImport(
			{
				prompt: `${structuredNotesText}\n\nSource: Grandma's Table (https://recipes.example.com/garlic-noodles)`
			},
			new AbortController().signal
		)) as { recipe: Recipe; assumptions: string[] } | null;
		assert.ok(offlineSignedInShared);
		assert.equal(offlineSignedInShared.recipe.provenance, 'manual');
		assert.equal(offlineSignedInShared.recipe.sourceName, "Grandma's Table");
		assert.equal(offlineSignedInShared.recipe.source, 'https://recipes.example.com/garlic-noodles');
		assert.equal(recipeImportCalls.length, 2);
		assert.equal(aiEndpointCalls, 0);

		api.online = true;
		const bareUrlResult = (await api.captureImport(
			{ prompt: 'https://recipes.example.com/bare-link' },
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(bareUrlResult);
		assert.equal(bareUrlResult.recipe.provenance, 'web-import');
		assert.equal(recipeImportCalls.length, 3);
		assert.equal(recipeImportCalls[2].url, 'https://recipes.example.com/bare-link');
		assert.equal(recipeImportCalls[2].notes, undefined);

		const nonAiLocal = (await api.captureImport(
			{ prompt: structuredNotesText },
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(nonAiLocal);
		assert.equal(nonAiLocal.recipe.provenance, 'manual');
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);

		const freeformBlocked = await api.captureImport(
			{ prompt: 'Invent a smoky chipotle bean soup for four' },
			new AbortController().signal
		);
		assert.equal(freeformBlocked, null);
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		assert.equal(aiEndpointCalls, 0);
	} finally {
		harness.dispose();
	}
});

test('scan auto-starts ready vision models, stages fallback photos with abortable data: previews, guards addIngredients + Undo, and supports reopen/dismiss', async () => {
	let visionStatus = 200;
	let visionIngredients: Array<{
		name: string;
		quantity: number;
		unit: string;
		category: string;
	}> = [{ name: 'Roma tomatoes', quantity: 4, unit: 'whole', category: 'Produce' }];
	let visionCalls = 0;

	type PendingPreview = {
		file: File;
		signal: AbortSignal | undefined;
		resolve: (dataUrl: string) => void;
	};
	const pendingPreviews: PendingPreview[] = [];
	let holdPreviews = false;

	const harness = createReactivePage({
		preparePreviewImpl: (file, opts) => {
			if (!holdPreviews) {
				opts?.signal?.throwIfAborted();
				return Promise.resolve(
					`data:image/jpeg;base64,${Buffer.from(file.name).toString('base64')}`
				);
			}
			return new Promise<string>((resolve, reject) => {
				const signal = opts?.signal;
				if (signal?.aborted) {
					reject(new DOMException('Photo preparation aborted.', 'AbortError'));
					return;
				}
				signal?.addEventListener(
					'abort',
					() => reject(new DOMException('Photo preparation aborted.', 'AbortError')),
					{ once: true }
				);
				pendingPreviews.push({ file, signal, resolve });
			});
		},
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				visionCalls += 1;
				if (visionStatus !== 200) {
					return new Response(JSON.stringify({ error: 'Vision temporarily unavailable.' }), {
						status: visionStatus,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({ ingredients: visionIngredients }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								supported: true,
								models: [
									{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true },
									{ id: 'gpt-text-only', name: 'GPT Text Only', vision: false }
								]
							}
						],
						models: []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/household') && init?.method === 'POST') {
				return new Response(
					JSON.stringify({
						ok: true,
						householdId: 'house-switched',
						members: [{ id: userA.id, name: userA.name, email: userA.email, role: 'owner' }],
						invites: [],
						canManage: true
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: harness.api?.user ?? null,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/auth') && init?.method === 'POST') {
				return new Response(JSON.stringify({ ok: true }), {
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

	const flushEffects = async () => {
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	};

	try {
		const { api } = harness;
		const makeEvent = (file: File) =>
			({ currentTarget: { value: file.name, files: [file] } }) as unknown as Event;

		// 1. AI-ready user with vision-capable model auto-starts scanPantryPhoto immediately from scan(event).
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-vision-ready';
		api.providers = [
			{
				id: 'openai',
				name: 'OpenAI',
				supported: true,
				models: [
					{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true },
					{ id: 'gpt-text-only', name: 'GPT Text Only', vision: false }
				]
			}
		];
		api.page = 'pantry';
		api.modal = '';
		const readyPhoto = new File([new Uint8Array([1, 2, 3])], 'tomatoes.jpg', {
			type: 'image/jpeg'
		});
		await api.scan(makeEvent(readyPhoto));
		assert.equal(visionCalls, 1);
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.stagedScanUntried, false);
		assert.equal(api.modal, 'pantry');
		assert.deepEqual(stagedPantrySummary(api.stagedScanItems), [
			{ name: 'Roma tomatoes', quantity: 4, unit: 'each', category: 'Produce' }
		]);
		api.modal = '';
		await api.addIngredients(); // clear stagedScanItems by adding
		api.dismissToast();

		// 2. Host AI auto-starts scanPantryPhoto even when personal preference still names a text-only model.
		api.kitchen.preferences.model = 'gpt-text-only';
		api.chatGPT = {
			configured: true,
			mode: 'device',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};
		const hostPhoto = new File([new Uint8Array([4, 5, 6])], 'host-herbs.png', {
			type: 'image/png'
		});
		await api.scan(makeEvent(hostPhoto));
		assert.equal(visionCalls, 2);
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, 'pantry');
		await api.addIngredients();
		api.dismissToast();
		api.chatGPT = { configured: false, mode: 'unavailable', accounts: [] };

		// 3. Text-only personal model keeps fallback staging in modal = 'pantry' with data: preview,
		//    and submitting addIngredients (even with typed text) triggers scanPantryPhoto -> Settings continuation -> resumes on vision switch.
		const textOnlyPhoto = new File([new Uint8Array([7, 8, 9])], 'shelf.webp', {
			type: 'image/webp'
		});
		await api.scan(makeEvent(textOnlyPhoto));
		await flushEffects();
		assert.equal(visionCalls, 2, 'must not auto-start vision on known text-only model');
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, textOnlyPhoto);
		assert.equal(api.stagedScanUntried, true);
		assert.match(api.stagedScanPreview, /^data:image\/jpeg;base64,/);

		api.pantryInput = '1 bunch basil';
		await api.addIngredients();
		assert.equal(
			api.modal,
			'settings',
			'addIngredients with untried staged photo must route through scanPantryPhoto instead of dropping photo'
		);
		assert.equal(api.stagedScanUntried, false);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: true
		});

		api.kitchen.preferences.model = 'gpt-4o-mini';
		await api.confirmSettings();
		await flushEffects();
		assert.equal(visionCalls, 3);
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.pantryInput, '1 bunch basil');
		await api.addIngredients();
		api.dismissToast();

		// 4. Preview AbortSignal cancels when stagedScanFile changes, modal closes, and cancelScan runs on logout / household switch.
		holdPreviews = true;
		api.user = null;
		await flushEffects();
		const previewPhoto1 = new File([new Uint8Array([1])], 'first.jpg', { type: 'image/jpeg' });
		const previewPhoto2 = new File([new Uint8Array([2])], 'second.jpg', { type: 'image/jpeg' });
		await api.scan(makeEvent(previewPhoto1));
		await flushEffects();
		assert.equal(pendingPreviews.length, 1);
		assert.equal(pendingPreviews[0]!.signal?.aborted, false);

		// Replacing stagedScanFile aborts first preview
		await api.scan(makeEvent(previewPhoto2));
		await flushEffects();
		assert.equal(pendingPreviews[0]!.signal?.aborted, true);
		assert.equal(pendingPreviews.length, 2);
		assert.equal(pendingPreviews[1]!.signal?.aborted, false);

		// Closing modal aborts second preview while retaining stagedScanFile for closed-modal banner
		api.closeDialog();
		await flushEffects();
		assert.equal(api.modal, '');
		assert.equal(api.stagedScanFile, previewPhoto2);
		assert.equal(pendingPreviews[1]!.signal?.aborted, true);

		// Reopen and dismiss actions for closed staged-photo banner
		api.openStagedScan();
		await flushEffects();
		assert.equal(api.modal, 'pantry');
		assert.equal(pendingPreviews.length, 3);

		// cancelScan (and logout / household switch) aborts in-flight preview synchronously and clears stagedScanFile
		api.user = { ...userA };
		await flushEffects();
		await api.logout();
		assert.equal(pendingPreviews[2]!.signal?.aborted, true);
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.stagedScanPreview, '');

		// Signed-in household switch also cancels non-busy stagedScanFile + preview
		api.user = { ...userA };
		await flushEffects();
		api.stagedScanFile = previewPhoto1;
		api.modal = 'pantry';
		await flushEffects();
		const switchPreview = pendingPreviews.at(-1)!;
		assert.equal(switchPreview.signal?.aborted, false);
		api.user = { ...userA, householdId: 'house-other' };
		await flushEffects();
		assert.equal(switchPreview.signal?.aborted, true);
		assert.equal(api.stagedScanFile, null);
		holdPreviews = false;

		// Dismiss staged scan clears stagedScanFile and stagedScanUntried
		api.stagedScanFile = previewPhoto2;
		api.stagedScanUntried = true;
		api.modal = '';
		api.dismissStagedScan();
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.stagedScanUntried, false);

		// 5. Failed scan -> blank addIngredients retries scanPantryPhoto; typed fallback saves and Undo restores stagedScanFile only for matching statusOwner.
		api.user = { ...userA };
		await flushEffects();
		api.kitchen = dataMod.createNewUserState();
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-vision-ready';
		api.page = 'pantry';
		api.modal = '';
		visionStatus = 502;
		const failedPhoto = new File([new Uint8Array([9, 9])], 'receipt-retry.jpg', {
			type: 'image/jpeg'
		});
		await api.scan(makeEvent(failedPhoto));
		assert.equal(visionCalls, 4);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, failedPhoto);
		assert.equal(api.stagedScanUntried, false);

		// Blank pantryInput retries scanPantryPhoto instead of failing empty-text validation
		api.pantryInput = '   ';
		await api.addIngredients();
		assert.equal(visionCalls, 5);
		assert.equal(api.formSubmitted, false);
		assert.equal(api.stagedScanFile, failedPhoto);

		// Typed fallback saves items, clears stagedScanFile, and Undo restores stagedScanFile for same statusOwner
		api.pantryInput = '3 limes';
		await api.addIngredients();
		assert.equal(visionCalls, 5);
		assert.equal(api.modal, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(
			api.kitchen.pantry.some((item) => item.name === 'limes'),
			true
		);
		assert.ok(api.toastUndo);
		api.toastUndo();
		assert.equal(
			api.kitchen.pantry.some((item) => item.name === 'limes'),
			false
		);
		assert.equal(api.pantryInput, '3 limes');
		assert.equal(api.stagedScanFile, failedPhoto);
		assert.equal(api.stagedScanUntried, false);

		// If statusOwner changes before undo is invoked, stagedScanFile is not restored across owners
		await api.addIngredients();
		assert.equal(api.stagedScanFile, null);
		const staleUndo = api.toastUndo;
		api.user = { ...userB };
		await flushEffects();
		staleUndo?.();
		assert.equal(api.stagedScanFile, null);
	} finally {
		harness.dispose();
	}
});

test('captureImport gates Changes for AI (optional) on needAI(), preserves url/text/adjustments across auth and Settings detours, adapts structured text via AI, and imports Source:-attributed share text locally for guests and signed-in users', async () => {
	const recipeImportCalls: Array<Record<string, unknown>> = [];
	const aiCaptureCalls: Array<Record<string, unknown>> = [];
	let currentUser: User | null = null;
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.includes('/api/auth')) {
				return new Response(
					JSON.stringify({
						user: currentUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/api/recipe-import')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				recipeImportCalls.push(body);
				return new Response(
					JSON.stringify({
						recipe: {
							...makeRecipe('adapted-url', 'Crispy Tofu Noodle Soup'),
							servings: 2,
							saved: false,
							provenance: 'web-import'
						},
						assumptions: ['Adapted structured recipe for 2 vegan servings.']
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/api/ai') && !url.includes('/api/ai-connections')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				aiCaptureCalls.push(body);
				return new Response(
					JSON.stringify({
						recipe: {
							...makeRecipe('adapted-text', 'Vegan Garlic Noodles'),
							servings: 2,
							saved: false,
							provenance: 'ai-generated'
						},
						assumptions: ['Replaced butter with toasted sesame oil.']
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								supported: true,
								models: [{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true }]
							}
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
		const { api } = harness;
		const structuredText = [
			'Weeknight Garlic Noodles',
			'Servings: 2',
			'Time: 15 minutes',
			'Ingredients:',
			'- 200 g pasta',
			'- 3 cloves garlic',
			'- 2 tbsp butter',
			'Steps:',
			'1. Boil pasta until al dente.',
			'2. Toss with garlic butter and pasta water.'
		].join('\n');

		// 1. Signed-out user submitting Changes for AI (optional) opens auth with { kind: 'import' } and preserves url, text, and adjustments.
		api.user = null;
		api.modal = 'import';
		api.importSession = {
			...api.importSession,
			url: 'https://recipes.example.com/chicken-soup',
			text: 'Extra scallions',
			adjustments: 'Swap chicken for tofu and halve for 2'
		};
		const guestAdjustmentResult = await api.captureImport(
			{
				url: api.importSession.url,
				prompt: api.importSession.text,
				adjustments: api.importSession.adjustments
			},
			new AbortController().signal
		);
		assert.equal(guestAdjustmentResult, null);
		assert.equal(api.modal, 'auth');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		assert.equal(api.importSession.url, 'https://recipes.example.com/chicken-soup');
		assert.equal(api.importSession.text, 'Extra scallions');
		assert.equal(api.importSession.adjustments, 'Swap chicken for tofu and halve for 2');
		assert.equal(recipeImportCalls.length, 0);

		// Closing auth returns to import with url, text, and adjustments intact.
		api.closeDialog();
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.url, 'https://recipes.example.com/chicken-soup');
		assert.equal(api.importSession.text, 'Extra scallions');
		assert.equal(api.importSession.adjustments, 'Swap chicken for tofu and halve for 2');

		// 2. Signed-in user without connected AI submitting Changes for AI (optional) opens Settings and restores url, text, and adjustments on return.
		currentUser = { ...userA };
		api.user = currentUser;
		api.apiKey = '';
		assert.equal(api.isAIReady(), false);
		const disconnectedAdjustmentResult = await api.captureImport(
			{
				url: api.importSession.url,
				prompt: api.importSession.text,
				adjustments: api.importSession.adjustments
			},
			new AbortController().signal
		);
		assert.equal(disconnectedAdjustmentResult, null);
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		assert.equal(recipeImportCalls.length, 0);

		// 3. Connecting AI and finishing Settings returns directly to import with url, text, and adjustments preserved.
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-connected-adjustments';
		assert.equal(api.isAIReady(), true);
		api.finishSettings();
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.url, 'https://recipes.example.com/chicken-soup');
		assert.equal(api.importSession.text, 'Extra scallions');
		assert.equal(api.importSession.adjustments, 'Swap chicken for tofu and halve for 2');

		const connectedUrlAdapted = (await api.captureImport(
			{
				url: api.importSession.url,
				prompt: api.importSession.text,
				adjustments: api.importSession.adjustments
			},
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(connectedUrlAdapted);
		assert.equal(recipeImportCalls.length, 1);
		assert.equal(recipeImportCalls[0].url, 'https://recipes.example.com/chicken-soup');
		assert.equal(recipeImportCalls[0].notes, 'Extra scallions');
		assert.equal(recipeImportCalls[0].adjustments, 'Swap chicken for tofu and halve for 2');

		const connectedTextAdapted = (await api.captureImport(
			{
				prompt: structuredText,
				adjustments: 'Make it vegan using sesame oil instead of butter'
			},
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(connectedTextAdapted);
		assert.equal(connectedTextAdapted.recipe.title, 'Vegan Garlic Noodles');
		assert.equal(aiCaptureCalls.length, 1);
		assert.equal(aiCaptureCalls[0].action, 'capture');
		assert.equal(aiCaptureCalls[0].prompt, structuredText);
		assert.equal(aiCaptureCalls[0].adjustments, 'Make it vegan using sesame oil instead of butter');

		// 4. Empty adjustments + boundary AI directive in Recipe text calls ai('capture', ...) when isAIReady() is true.
		const boundaryDirectiveAdapted = (await api.captureImport(
			{
				prompt: `Make this vegan and gluten-free\n\n${structuredText}`
			},
			new AbortController().signal
		)) as { recipe: Recipe } | null;
		assert.ok(boundaryDirectiveAdapted);
		assert.equal(aiCaptureCalls.length, 2);
		assert.equal(aiCaptureCalls[1].action, 'capture');

		// 5. Pasting formatRecipeShareText output with Source: imports locally for BOTH guests and signed-in users without hitting /api/recipe-import or /api/ai.
		const sharedRecipeWithSource = [
			'Edited Lemon Herb Orzo',
			'',
			'Bright skillet orzo customized with spinach.',
			'',
			'25 min · 3 servings · Mediterranean · Easy',
			'Tags: weeknight, vegetarian',
			'',
			'Ingredients',
			'- 1.5 cup orzo',
			'- 2 cup baby spinach',
			'- 2 tbsp lemon juice',
			'',
			'Steps',
			'1. Toast orzo in olive oil.',
			'2. Simmer with broth, fold in baby spinach, and finish with lemon juice.',
			'',
			'Notes',
			'- Stir in spinach right at the end so it stays bright.',
			'',
			'Nutrition (per serving)',
			'- Calories: 335 kcal',
			'- Fat: 8 g',
			'- Saturated fat: 1 g',
			'- Sodium: 420 mg',
			'- Carbs: 54 g',
			'- Fiber: 4 g',
			'- Sugar: 2 g',
			'- Protein: 10 g',
			'',
			'Source: Grandma Rose (https://recipes.example.com/lemon-orzo)'
		].join('\n');

		const callsBeforeShare = recipeImportCalls.length;
		const aiCallsBeforeShare = aiCaptureCalls.length;

		currentUser = null;
		api.user = null;
		api.modal = 'import';
		const guestShareImport = (await api.captureImport(
			{ prompt: sharedRecipeWithSource },
			new AbortController().signal
		)) as { recipe: Recipe; assumptions: string[] } | null;
		assert.ok(guestShareImport);
		assert.equal(api.modal, 'import');
		assert.equal(guestShareImport.recipe.title, 'Edited Lemon Herb Orzo');
		assert.equal(guestShareImport.recipe.source, 'https://recipes.example.com/lemon-orzo');
		assert.equal(guestShareImport.recipe.sourceName, 'Grandma Rose');
		assert.equal(guestShareImport.recipe.ingredients.length, 3);
		assert.equal(guestShareImport.recipe.ingredients[1]?.name, 'baby spinach');
		assert.equal(guestShareImport.recipe.nutrition.calories, 335);
		assert.equal(guestShareImport.recipe.nutrition.protein, 10);
		assert.deepEqual(guestShareImport.assumptions, [
			'Stir in spinach right at the end so it stays bright.'
		]);
		assert.equal(recipeImportCalls.length, callsBeforeShare);
		assert.equal(aiCaptureCalls.length, aiCallsBeforeShare);

		currentUser = { ...userA };
		api.user = currentUser;
		const signedInShareImport = (await api.captureImport(
			{ prompt: sharedRecipeWithSource },
			new AbortController().signal
		)) as { recipe: Recipe; assumptions: string[] } | null;
		assert.ok(signedInShareImport);
		assert.equal(signedInShareImport.recipe.source, 'https://recipes.example.com/lemon-orzo');
		assert.equal(signedInShareImport.recipe.sourceName, 'Grandma Rose');
		assert.equal(signedInShareImport.recipe.ingredients[1]?.name, 'baby spinach');
		assert.equal(recipeImportCalls.length, callsBeforeShare);
		assert.equal(aiCaptureCalls.length, aiCallsBeforeShare);
	} finally {
		harness.dispose();
	}
});

test('pantry dialogs forward manual batch and per-row scanned Best before dates, preserve undated merging, and restore dates on Undo', async () => {
	const harness = createReactivePage();
	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.pantry = [
			{
				id: 'rice-undated',
				name: 'rice',
				quantity: 250,
				unit: 'g',
				category: 'Grains'
			}
		];
		api.kitchen.shopping = [];

		// 1. Batch Best before date saves two separate dated lots
		api.modal = 'pantry';
		api.pantryInput = '200 g baby spinach, 250 g mushrooms';
		api.pantryExpires = '2026-12-11';
		await api.addIngredients();
		assert.equal(api.pantryInput, '');
		assert.equal(api.pantryExpires, '');
		assert.equal(api.modal, '');
		const spinach = api.kitchen.pantry.find((item) => item.name === 'baby spinach');
		const mushrooms = api.kitchen.pantry.find((item) => item.name === 'mushrooms');
		assert.ok(spinach);
		assert.ok(mushrooms);
		assert.equal(spinach.quantity, 200);
		assert.equal(spinach.unit, 'g');
		assert.equal(spinach.expires, '2026-12-11');
		assert.equal(mushrooms.quantity, 250);
		assert.equal(mushrooms.unit, 'g');
		assert.equal(mushrooms.expires, '2026-12-11');

		// 2. Undo restores batch Best before date and typed input
		assert.ok(api.toastUndo);
		api.toastUndo!();
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.pantryInput, '200 g baby spinach, 250 g mushrooms');
		assert.equal(api.pantryExpires, '2026-12-11');

		// 3. Blank Best before merges into undated stock with no expires
		api.modal = 'pantry';
		api.pantryInput = '500 g rice';
		api.pantryExpires = '';
		await api.addIngredients();
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.kitchen.pantry[0]?.name, 'rice');
		assert.equal(api.kitchen.pantry[0]?.quantity, 750);
		assert.equal(api.kitchen.pantry[0]?.expires, undefined);

		// 4. Per-row Best before on Spotted in your photo saves dated lot while blank row merges normally, and Undo restores all dates
		api.modal = 'pantry';
		api.pantryInput = '100 g herbs';
		api.pantryExpires = '2026-12-14';
		api.stagedScanItems = [
			{
				id: 'scan-1',
				name: 'baby spinach',
				quantity: 200,
				unit: 'g',
				category: 'Produce',
				expires: '2026-12-12'
			},
			{
				id: 'scan-2',
				name: 'rice',
				quantity: 250,
				unit: 'g',
				category: 'Grains',
				expires: ''
			}
		];
		await api.addIngredients();
		assert.equal(api.stagedScanItems.length, 0);
		assert.equal(api.pantryExpires, '');
		const riceAfterScan = api.kitchen.pantry.filter((item) => item.name === 'rice');
		assert.equal(riceAfterScan.length, 1);
		assert.equal(riceAfterScan[0]?.quantity, 1000);
		assert.equal(riceAfterScan[0]?.expires, undefined);
		const scannedSpinach = api.kitchen.pantry.find((item) => item.name === 'baby spinach');
		assert.equal(scannedSpinach?.expires, '2026-12-12');
		const manualHerbs = api.kitchen.pantry.find((item) => item.name === 'herbs');
		assert.equal(manualHerbs?.expires, '2026-12-14');

		// Undo restores both batch Best before and every staged row's Best before date
		assert.ok(api.toastUndo);
		api.toastUndo!();
		assert.equal(api.pantryExpires, '2026-12-14');
		assert.equal(api.pantryInput, '100 g herbs');
		assert.equal(api.stagedScanItems.length, 2);
		assert.equal(api.stagedScanItems[0]?.expires, '2026-12-12');
		assert.equal(api.stagedScanItems[1]?.expires, '');

		// 5. Invalid batch Best before date blocks submission with field error
		api.modal = 'pantry';
		await svelte.tick();
		api.stagedScanItems = [];
		api.pantryInput = '2 lemons';
		api.pantryExpires = '2026-02-30';
		await api.addIngredients();
		assert.equal(api.pantryExpiresError, 'Enter a valid best-before date.');
		assert.equal(api.kitchen.pantry.length, 1);

		// 6. Clearing manual text after setting an invalid batch date does not block a scan-only submit
		api.pantryInput = '';
		api.stagedScanItems = [
			{
				id: 'scan-only-1',
				name: 'blueberries',
				quantity: 125,
				unit: 'g',
				category: 'Produce',
				expires: '2026-12-16'
			}
		];
		assert.equal(api.pantryExpiresError, '');
		await api.addIngredients();
		assert.equal(api.modal, '');
		assert.equal(api.pantryExpires, '');
		const berries = api.kitchen.pantry.find((item) => item.name === 'blueberries');
		assert.ok(berries);
		assert.equal(berries.expires, '2026-12-16');

		// 7. Invalid per-row scanned Best before date is preserved on blur and blocks submit with focus
		api.modal = 'pantry';
		await svelte.tick();
		const invalidRow: StagedPantryItem = {
			id: 'scan-bad-date',
			name: 'Greek yogurt',
			quantity: 1,
			unit: 'tub',
			category: 'Dairy',
			expires: ' 2026-02-30 '
		};
		api.stagedScanItems = [invalidRow];
		api.pantryInput = '';
		api.normalizeStagedScanItem(api.stagedScanItems[0]!);
		assert.equal(api.stagedScanItems[0]?.expires, '2026-02-30');
		let focusedSelector = '';
		let focusedCount = 0;
		api.setDialogFormEl({
			querySelector(selector: string) {
				focusedSelector = selector;
				return {
					closest: () => null,
					scrollIntoView: () => {},
					focus: () => {
						focusedCount += 1;
					}
				};
			}
		});
		const countBeforeInvalidRow = api.kitchen.pantry.length;
		await api.addIngredients();
		assert.equal(api.modal, 'pantry');
		assert.equal(api.kitchen.pantry.length, countBeforeInvalidRow);
		assert.equal(
			api.stagedScanExpiryErrors.get('scan-bad-date'),
			'Enter a valid best-before date.'
		);
		assert.equal(focusedCount, 1);
		assert.match(focusedSelector, /aria-invalid="true"/);
	} finally {
		harness.dispose();
	}
});

test('Add ingredients dialog hides #pantry-expires for scan-only drafts, labels scanned rows, and renders inline per-row expiry alerts', async () => {
	const pageServerJs = compileSvelteServer(hookedPageSource, 'src/routes/+page.svelte');
	const ssrModMap: Record<string, unknown> = createPageModulePreset(
		{
			svelte,
			'#lib/components/DisclosureButton.svelte': noopComponentModule,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			}
		},
		{ mode: 'server' }
	);
	const compileSsrComponent = (filename: string) =>
		evaluateCommonJsModule(compileSvelteServer(readFileSync(filename, 'utf8'), filename), {
			mode: 'server',
			label: filename,
			allowlist: ssrModMap,
			globals: {
				Date,
				Intl,
				Boolean,
				Number,
				String,
				Array,
				Object,
				Math,
				Set,
				Map,
				JSON,
				RegExp,
				Error,
				RangeError,
				Promise,
				URL,
				crypto,
				encodeURIComponent,
				setTimeout,
				clearTimeout,
				queueMicrotask
			}
		});
	const formFieldSsr = compileSsrComponent('src/lib/components/FormField.svelte');
	ssrModMap['#lib/components/FormField.svelte'] = formFieldSsr;
	ssrModMap['./FormField.svelte'] = formFieldSsr;
	const dialogCloseSsr = compileSsrComponent('src/lib/components/DialogCloseButton.svelte');
	ssrModMap['#lib/components/DialogCloseButton.svelte'] = dialogCloseSsr;
	ssrModMap['./DialogCloseButton.svelte'] = dialogCloseSsr;
	ssrModMap['#lib/components/ModalDialog.svelte'] = compileSsrComponent(
		'src/lib/components/ModalDialog.svelte'
	);
	const statusRegionSsr = compileSsrComponent('src/lib/components/StatusRegion.svelte');
	ssrModMap['#lib/components/StatusRegion.svelte'] = statusRegionSsr;
	ssrModMap['./StatusRegion.svelte'] = statusRegionSsr;

	const renderPageHtml = (setup: (api: PageContinuationApi) => void) => {
		const PageServer = loadSvelteServerComponent(
			pageServerJs,
			ssrModMap,
			{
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
				queueMicrotask,
				localStorage: makeMemoryStorage(),
				window: { location: { assign: () => {}, reload: () => {} } },
				navigator: { onLine: true },
				__onPageContinuationInit: (api: PageContinuationApi) => {
					setup(api);
				}
			},
			'src/routes/+page.svelte'
		);
		return render(PageServer, {
			props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		}).body;
	};

	const scanOnlyHtml = renderPageHtml((api) => {
		api.user = { ...userA };
		api.modal = 'pantry';
		api.pantryInput = '';
		api.pantryExpires = '2026-02-30';
		api.stagedScanItems = [
			{
				id: 'scan-1',
				name: 'Baby spinach',
				quantity: 200,
				unit: 'g',
				category: 'Produce',
				expires: '2026-02-30'
			}
		];
		api.formSubmitted = true;
	});
	assert.doesNotMatch(scanOnlyHtml, /id="pantry-expires"/);
	assert.match(
		scanOnlyHtml,
		/class="staged-scan-columns\b[^"]*"[^>]*aria-hidden="true"[\s\S]*<span[^>]*>Ingredient<\/span>[\s\S]*<span[^>]*>Qty<\/span>[\s\S]*<span[^>]*>Unit<\/span>[\s\S]*<span[^>]*>Category<\/span>[\s\S]*<span[^>]*>Best before<\/span>/
	);
	for (const caption of ['Ingredient', 'Qty', 'Unit', 'Category', 'Best before']) {
		assert.match(
			scanOnlyHtml,
			new RegExp(
				`<span class="staged-scan-field-label\\b[^"]*"[^>]*aria-hidden="true">${caption}<\\/span>`
			)
		);
	}
	assert.match(scanOnlyHtml, /aria-label="Best before for Baby spinach"/);
	assert.match(
		scanOnlyHtml,
		/class="staged-scan-expires\b[^"]*"[^>]*id="staged-scan-0-expires"[^>]*aria-describedby="staged-scan-0-expires-error"[^>]*aria-invalid="true"/
	);
	assert.match(
		scanOnlyHtml,
		/<p class="error field-error\b[^"]*" id="staged-scan-0-expires-error" role="alert">\s*Enter a valid best-before date\.\s*<\/p>/
	);

	const mixedHtml = renderPageHtml((api) => {
		api.user = { ...userA };
		api.modal = 'pantry';
		api.pantryInput = '100 g herbs';
		api.stagedScanItems = [
			{
				id: 'scan-1',
				name: 'Baby spinach',
				quantity: 200,
				unit: 'g',
				category: 'Produce',
				expires: '2026-12-12'
			}
		];
	});
	assert.match(mixedHtml, /id="pantry-expires"/);
	assert.match(mixedHtml, /Applies to additional ingredients entered above\./);

	const manualOnlyHtml = renderPageHtml((api) => {
		api.user = { ...userA };
		api.modal = 'pantry';
		api.pantryInput = '';
		api.stagedScanItems = [];
	});
	assert.match(manualOnlyHtml, /id="pantry-expires"/);
	assert.match(
		manualOnlyHtml,
		/Applies this best-before date to all ingredients added in this batch\./
	);
});

test('generated review omits conflicting candidates, preserves Discover filters on stage/discard/close, resets reviewing on close/pantry shortcut, and enforces session lock and nutrition staleness guards', async () => {
	const safeCandidate: Recipe = {
		...makeRecipe('gen-safe', 'Roasted Chickpea Salad'),
		prepTime: 10,
		cookTime: 20,
		time: 30,
		saved: false,
		ingredients: [
			{
				name: 'chickpeas',
				quantity: 1,
				unit: 'can',
				section: 'Salad',
				note: 'drained and patted dry'
			},
			{ name: 'lemon juice', quantity: 2, unit: 'tbsp', section: 'Dressing' }
		],
		steps: ['Roast chickpeas until crisp.', 'Whisk lemon juice and toss.'],
		stepSections: ['Salad', 'Dressing']
	};
	const peanutCandidate: Recipe = {
		...makeRecipe('gen-peanut', 'Spicy Peanut Noodles'),
		prepTime: 15,
		cookTime: 10,
		time: 25,
		saved: false,
		ingredients: [
			{ name: 'rice noodles', quantity: 200, unit: 'g' },
			{ name: 'peanut butter', quantity: 3, unit: 'tbsp', note: 'creamy' }
		]
	};
	const freshNutrition: Recipe['nutrition'] = {
		calories: 510,
		fat: 14,
		saturatedFat: 2,
		sodium: 420,
		carbs: 64,
		fiber: 10,
		sugar: 6,
		protein: 24
	};

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				const body = JSON.parse(String(init?.body ?? '{}'));
				if (body.action === 'generate') {
					return new Response(JSON.stringify({ recipes: [safeCandidate, peanutCandidate] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				if (body.action === 'nutrition') {
					return new Response(JSON.stringify(freshNutrition), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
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
		const existing = makeRecipe('existing-1', 'Existing Soup');
		existing.nutritionStale = true;
		api.user = { ...userA };
		api.apiKey = 'sk-test';
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.kitchen.preferences.diet = 'none';
		api.kitchen.preferences.allergies = 'peanuts';
		api.kitchen.recipes = [existing];
		api.kitchen.pantry = [
			{ id: 'p-spinach', name: 'spinach', quantity: 200, unit: 'g', category: 'Produce' }
		];

		// Set active Discover filters before opening Generate
		api.page = 'discover';
		api.query = 'lentil';
		api.filter = 'Use pantry';
		api.selectedTags = ['Quick'];
		api.selectedCuisine = 'Mediterranean';

		api.openGenerate();
		api.prompt = 'weeknight bowls';
		await api.generate();

		// 1. Conflicting candidate is unchecked by default while conflict-free candidate is checked.
		assert.equal(api.generatedBatch.reviewing, true);
		assert.deepEqual(api.generatedBatch.selectedIds, ['gen-safe']);
		assert.deepEqual(api.generatedBatch.preferences, { diet: 'none', allergies: 'peanuts' });

		// 2. Staging does NOT wipe Discover filters.
		assert.equal(api.query, 'lentil');
		assert.equal(api.filter, 'Use pantry');
		assert.deepEqual([...api.selectedTags], ['Quick']);
		assert.equal(api.selectedCuisine, 'Mediterranean');

		// 3. Closing the modal during review clears reviewing=false while keeping candidates and filters intact.
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.generatedBatch.reviewing, false);
		assert.equal(api.generatedBatch.candidates.length, 2);
		assert.equal(api.query, 'lentil');
		assert.equal(api.filter, 'Use pantry');

		// 4. Triggering a pantry shortcut and reopening Generate opens the prompt form (reviewing=false) while keeping candidates available.
		api.cookFromPantry();
		api.openGenerate();
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, false);
		assert.equal(api.generatedBatch.candidates.length, 2);
		assert.match(api.prompt, /spinach/i);

		// Restore Discover filters and return to reviewing candidates
		api.query = 'lentil';
		api.filter = 'Use pantry';
		api.selectedTags = ['Quick'];
		api.selectedCuisine = 'Mediterranean';
		api.generatedBatch.reviewing = true;

		// 5. householdLocked blocks saveGeneratedBatch without mutating recipes or filters.
		api.sessionExpired = true;
		assert.equal(api.householdLocked, true);
		api.saveGeneratedBatch();
		assert.equal(api.modal, 'auth');
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['existing-1']
		);
		assert.equal(api.query, 'lentil');
		assert.equal(api.generatedBatch.candidates.length, 2);

		// Unlock, save generated batch -> Discover filters reset; Undo restores recipes AND prior filters.
		api.sessionExpired = false;
		api.modal = 'generate';
		api.generatedBatch.reviewing = true;
		api.saveGeneratedBatch();
		assert.equal(api.modal, '');
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['gen-safe', 'existing-1']
		);
		assert.equal(api.query, '');
		assert.equal(api.filter, 'For you');
		assert.deepEqual([...api.selectedTags], []);
		assert.equal(api.selectedCuisine, '');

		assert.ok(api.toastUndo);
		api.toastUndo!();
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['existing-1']
		);
		assert.equal(api.query, 'lentil');
		assert.equal(api.filter, 'Use pantry');
		assert.deepEqual([...api.selectedTags], ['Quick']);
		assert.equal(api.selectedCuisine, 'Mediterranean');

		// Discard leaves Discover filters intact.
		api.discardGeneratedBatch();
		assert.equal(api.generatedBatch.candidates.length, 0);
		assert.equal(api.query, 'lentil');
		assert.equal(api.filter, 'Use pantry');

		// 6. applyStagedNutrition blocks when householdLocked is true, clears reactively on live divergence, and rejects stale writes.
		api.closeDialog();
		api.selected = api.kitchen.recipes[0]!;
		await api.refreshNutrition();
		assert.ok(api.pendingNutrition);
		assert.equal(api.pendingNutrition?.recipeId, 'existing-1');

		api.sessionExpired = true;
		api.applyStagedNutrition();
		assert.equal(api.modal, 'auth');
		assert.equal(api.kitchen.recipes[0]?.nutrition.calories, existing.nutrition.calories);
		assert.ok(api.pendingNutrition);

		// Unlock and simulate an in-place sync modifying servings before approval (without flushing effect first)
		api.sessionExpired = false;
		api.modal = '';
		api.kitchen.recipes[0]!.servings = 8;
		api.applyStagedNutrition();
		assert.equal(api.pendingNutrition, null);
		assert.equal(api.kitchen.recipes[0]?.nutrition.calories, existing.nutrition.calories);
		assert.match(api.toastMessage, /Ingredients or servings changed/);

		// Re-stage and verify reactive $effect clears pendingNutrition when live nutrition changes via sync
		await api.refreshNutrition();
		await svelte.tick();
		assert.ok(api.pendingNutrition);
		api.kitchen.recipes = api.kitchen.recipes.map((recipe) =>
			recipe.id === 'existing-1'
				? { ...recipe, nutrition: { ...recipe.nutrition, calories: 777 } }
				: recipe
		);
		await svelte.tick();
		assert.equal(api.pendingNutrition, null);
	} finally {
		harness.dispose();
	}
});

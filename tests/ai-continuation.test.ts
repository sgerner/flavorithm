import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compile } from 'svelte/compiler';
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
	createGenerateDraftFilters,
	hasAIConnection,
	isHostAIFallbackError,
	isSessionExpiredError,
	isSupportedScanPhotoType,
	mergeGeneratePreferences,
	resolveButlerOwner,
	resolveContinuationDialogExit,
	resolveDismissedScanModal,
	resolveIdentityDraftDisposition,
	resolvePostSetupAction,
	resolveRestoredGenerateFilters,
	shouldOpenPantryOnScanError,
	transitionButlerOwner,
	type GenerateDraftFilters,
	type PendingAIContinuation
} from '../src/lib/ai-continuation.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import { defaultPreferences } from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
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
import * as statusMod from '../src/lib/status.ts';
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
	const restoredDraft = resolveRestoredGenerateFilters(savedAccountPreferences, {
		kind: 'generate',
		prompt: 'Quick stir-fry',
		guestFilters: captured
	});
	assert.deepEqual(restoredDraft, {
		maxTime: 30,
		diet: 'vegan',
		allergies: 'shellfish, peanuts'
	});
	// Saved account preferences remain completely unmutated
	assert.deepEqual(savedAccountPreferences, {
		maxTime: 60,
		diet: 'none',
		allergies: 'shellfish, peanuts'
	});

	const mergedPayloadPrefs = mergeGeneratePreferences(savedAccountPreferences, restoredDraft);
	assert.deepEqual(mergedPayloadPrefs, {
		maxTime: 30,
		diet: 'vegan',
		allergies: 'shellfish, peanuts'
	});
	assert.deepEqual(savedAccountPreferences, {
		maxTime: 60,
		diet: 'none',
		allergies: 'shellfish, peanuts'
	});

	const copy = { ...savedAccountPreferences };
	applyGenerateGuestFilters(copy, captured);
	assert.deepEqual(copy, {
		maxTime: 30,
		diet: 'Vegan',
		allergies: 'shellfish, peanuts'
	});
	assert.deepEqual(
		createGenerateDraftFilters({ maxTime: 45, diet: 'Vegan', allergies: 'sesame' }),
		{ maxTime: 45, diet: 'vegan', allergies: 'sesame' }
	);
});

test('explicit continuation dialog exit and identity disposition state machine rules', () => {
	const scanContinuation: PendingAIContinuation = { kind: 'scan', returnToPantryModal: false };

	// Settings Done confirms and resumes when AI is ready, or dismisses when unready
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'settings',
			intent: 'confirm',
			continuation: scanContinuation,
			aiReady: true
		}),
		{ action: 'resume' }
	);
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'settings',
			intent: 'confirm',
			continuation: scanContinuation,
			aiReady: false
		}),
		{ action: 'dismiss' }
	);

	// Settings or Auth Escape/Close NEVER resumes even when AI is ready
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'settings',
			intent: 'dismiss',
			continuation: scanContinuation,
			aiReady: true
		}),
		{ action: 'dismiss' }
	);
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'auth',
			intent: 'dismiss',
			continuation: scanContinuation,
			aiReady: true
		}),
		{ action: 'dismiss' }
	);

	// Closing recover returns to Sign in while keeping continuation intact
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'recover',
			intent: 'dismiss',
			continuation: scanContinuation,
			aiReady: false
		}),
		{ action: 'return-to-login' }
	);
	assert.deepEqual(
		resolveContinuationDialogExit({
			modal: 'recover',
			intent: 'dismiss',
			continuation: null,
			aiReady: false
		}),
		{ action: 'return-to-login' }
	);

	// Dismissing scan keeps photo staged in Add ingredients whenever a file is staged
	assert.equal(resolveDismissedScanModal(true, false), 'pantry');
	assert.equal(resolveDismissedScanModal(true, true), 'pantry');
	assert.equal(resolveDismissedScanModal(false, true), 'pantry');
	assert.equal(resolveDismissedScanModal(false, false), '');

	// Identity disposition retains drafts for passively expired local user and wipes for another user
	assert.deepEqual(
		resolveIdentityDraftDisposition({
			previousUser: userA,
			nextUser: null,
			retainedDraftOwnerId: null,
			managedAuth: false
		}),
		{ action: 'retain-for-expired-user', retainedDraftOwnerId: 'user-a' }
	);
	assert.deepEqual(
		resolveIdentityDraftDisposition({
			previousUser: null,
			nextUser: userA,
			retainedDraftOwnerId: 'user-a',
			managedAuth: false
		}),
		{ action: 'restore-retained-owner', retainedDraftOwnerId: null }
	);
	assert.deepEqual(
		resolveIdentityDraftDisposition({
			previousUser: null,
			nextUser: userB,
			retainedDraftOwnerId: 'user-a',
			managedAuth: false
		}),
		{ action: 'wipe-all', retainedDraftOwnerId: null }
	);

	// Error classifiers
	assert.equal(isHostAIFallbackError({ status: 400 }), true);
	assert.equal(isHostAIFallbackError({ status: 503 }), true);
	assert.equal(isHostAIFallbackError({ status: 502, code: 'host_ai_unavailable' }), true);
	assert.equal(isHostAIFallbackError({ status: 502, code: 'provider_error' }), false);
	assert.equal(isSessionExpiredError({ status: 401, code: 'session_expired' }), true);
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

	// Passive expiry for user-a retains only pending prompt for user-a and wipes for user-b or explicit sign-out
	assert.equal(resolveButlerOwner(userA, null), 'user-a:house-a');
	assert.equal(resolveButlerOwner(null, 'user-a'), 'guest:user-a');
	assert.equal(resolveButlerOwner(null, null), 'guest:');

	const passivelyExpired = transitionButlerOwner('user-a:house-a', 'guest:user-a', populated);
	assert.deepEqual(passivelyExpired, {
		messages: [],
		recipeDrafts: [],
		draft: 'Unfinished private prompt',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const restoredSameUser = transitionButlerOwner(
		'guest:user-a',
		'user-a:house-a',
		passivelyExpired
	);
	assert.deepEqual(restoredSameUser, {
		messages: [],
		recipeDrafts: [],
		draft: 'Unfinished private prompt',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const wipedForDifferentUser = transitionButlerOwner(
		'guest:user-a',
		'user-b:house-b',
		passivelyExpired
	);
	assert.deepEqual(wipedForDifferentUser, {
		messages: [],
		recipeDrafts: [],
		draft: '',
		error: '',
		failedPrompt: '',
		applying: ''
	});

	const wipedOnExplicitLogout = transitionButlerOwner('guest:user-a', 'guest:', passivelyExpired);
	assert.deepEqual(wipedOnExplicitLogout, {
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
		get butlerDraft() { return butlerDraft; },
		set butlerDraft(value: string) { butlerDraft = value; },
		get butlerOwner() { return butlerOwner; },
		get retainedDraftOwnerId() { return retainedDraftOwnerId; },
		set retainedDraftOwnerId(value: string | null) { retainedDraftOwnerId = value; },
		get chatGPT() { return chatGPT; },
		set chatGPT(value: any) { chatGPT = value; },
		get pendingSync() { return pendingSync; },
		get authMode() { return authMode; },
		set authMode(value: string) { authMode = value; },
		get name() { return name; },
		set name(value: string) { name = value; },
		get email() { return email; },
		set email(value: string) { email = value; },
		get password() { return password; },
		set password(value: string) { password = value; },
		get capabilities() { return capabilities; },
		set capabilities(value: any) { capabilities = value; },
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
		setButlerChat(value: any) { butlerChat = value; },
		setImageInput(value: any) { imageInput = value; },
		get runtimeAuthMode() { return runtimeAuthMode; },
		set runtimeAuthMode(value: 'local' | 'oidc' | 'proxy' | 'invalid' | null) { runtimeAuthMode = value; },
		get runtimeLogoutUrl() { return runtimeLogoutUrl; },
		set runtimeLogoutUrl(value: string | null) { runtimeLogoutUrl = value; },
		get authMetadataLoaded() { return authMetadataLoaded; },
		set authMetadataLoaded(value: boolean) { authMetadataLoaded = value; },
		get toastMessage() { return statusStore.state.toast?.message ?? ''; },
		get toastUndo() {
			return statusStore.state.toast?.undo ? () => { runToastUndo(statusOwner); } : null;
		},
		get toastActionLabel() { return statusStore.state.toast?.actionLabel ?? 'Undo'; },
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
		get pendingUnsyncedExit() { return pendingUnsyncedExit; },
		setDialogFormEl(value: any) { dialogFormEl = value; },
		setKitchenSync(value: any) { kitchenSync = value; },
		notify,
		dismissToast,
		trackToastClearance,
		startEditingShoppingItem,
		handleWindowFocusIn,
		isAIReady,
		openGenerate,
		openSettings,
		finishSettings,
		restoreAIContinuation,
		dismissAIContinuation,
		closeDialog,
		authenticate,
		reconnectKitchen,
		openOnboarding,
		get generateMaxTime() { return generateMaxTime; },
		set generateMaxTime(value: number) { generateMaxTime = value as any; },
		get generateDiet() { return generateDiet; },
		set generateDiet(value: string) { generateDiet = value as any; },
		get generateAllergies() { return generateAllergies; },
		set generateAllergies(value: string) { generateAllergies = value; },
		generate,
		internetSearch,
		askButler,
		openImportAISettings,
		captureImport,
		refreshNutrition,
		scan,
		scanPantryPhoto,
		cancelScan,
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
	butlerDraft: string;
	readonly butlerOwner: string;
	retainedDraftOwnerId: string | null;
	chatGPT: {
		hostAdmin?: boolean;
		host?: { model: string } | null;
		configured: boolean;
		mode: string;
		safeReason?: string;
		accounts: Array<{
			id: string;
			label: string;
			email?: string;
			subject?: string;
			planEnabled: boolean;
			connected: boolean;
			updatedAt?: number;
		}>;
	};
	readonly pendingSync: boolean;
	authMode: string;
	name: string;
	email: string;
	password: string;
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	apiKey: string;
	pendingAIContinuation: PendingAIContinuation | null;
	stagedScanFile: File | null;
	pantryInput: string;
	pantryDraft: PantryDraft | null;
	importSession: importSessionMod.ImportSession;
	resumeDialog: ResumeDialog;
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
	openGenerate: () => void;
	openSettings: (focusTarget?: boolean | 'ai' | 'voice') => Promise<void>;
	finishSettings: () => void;
	restoreAIContinuation: () => Promise<void>;
	dismissAIContinuation: () => void;
	closeDialog: () => void;
	authenticate: (event: SubmitEvent) => Promise<void>;
	reconnectKitchen: () => Promise<void>;
	openOnboarding: () => void;
	generateMaxTime: number;
	generateDiet: string;
	generateAllergies: string;
	generate: () => Promise<void>;
	internetSearch: (event?: SubmitEvent) => Promise<void>;
	askButler: (
		message: string,
		history: { role: 'user' | 'assistant'; content: string }[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<{ reply: string; commands: unknown[] } | null>;
	openImportAISettings: () => void;
	captureImport: (
		input: { url?: string; prompt: string; image?: string },
		signal: AbortSignal
	) => Promise<unknown>;
	refreshNutrition: () => Promise<void>;
	scan: (event: Event) => Promise<void>;
	scanPantryPhoto: (file: File, fromContinuation?: boolean) => Promise<void>;
	cancelScan: (silent?: boolean) => void;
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
		'#lib/components/FormField.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: noopComponent },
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
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeDetail.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/SyncStatus.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/AIConnection.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			__esModule: true,
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const exports: { default?: any } = {};
	let api!: PageContinuationApi;
	const assignedUrls: string[] = [];
	const reopenedPrompts: string[] = [];
	const focusedElementIds: string[] = [];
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
		fetch: options?.fetchImpl ?? defaultFetch
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPageContinuationInit = (instance: PageContinuationApi) => {
		api = instance;
	};
	statusMod.resetStatus();
	statusMod.setStatusDomEnv(undefined);
	runInNewContext(clientScriptJs, sandbox);
	const disposeEffectRoot = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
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

test('finishSettings resumes all five workflows on Done when AI is ready while Escape/Close sends zero /api/ai requests and preserves staged photos', async () => {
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

		// Pressing Escape or clicking Close in Settings with a valid API key sends ZERO /api/ai requests
		// and keeps staged photo in Add ingredients (modal === 'pantry').
		const stagedMarketPhoto = new File([new Uint8Array([1, 2, 3])], 'farmers-market.jpg', {
			type: 'image/jpeg'
		});
		api.stagedScanFile = stagedMarketPhoto;
		api.pantryInput = '';
		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: false };
		api.modal = 'settings';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 0);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, stagedMarketPhoto);
		assert.equal(api.pendingAIContinuation, null);

		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: true };
		api.modal = 'settings';
		api.closeDialog();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 0);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, stagedMarketPhoto);
		assert.equal(api.pendingAIContinuation, null);

		// 1. import continuation resumes on Settings Done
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

		// 2. generate continuation resumes on Settings Done
		api.prompt = '';
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Smoky lentil tacos' };
		api.modal = 'settings';
		api.finishSettings();
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Smoky lentil tacos');
		assert.equal(api.pendingAIContinuation, null);

		// 3. butler continuation resumes on Settings Done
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

		// 4. scan continuation auto-runs vision recognition on Settings Done and populates pantryInput
		api.stagedScanFile = stagedMarketPhoto;
		api.pantryInput = '';
		api.pendingAIContinuation = { kind: 'scan', returnToPantryModal: false };
		api.modal = 'settings';
		api.finishSettings();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 1);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.pendingAIContinuation, null);
		assert.match(api.pantryInput, /4 each Roma tomatoes \[Produce\]/);

		// 5. nutrition continuation restores RecipeDetail on Nutrition facts tab on Settings Done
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

		// scan initiated outside pantry modal: keeps stagedScanFile in Add ingredients on Escape/Close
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

		// 6. refreshAuth() passive session expiry (signed-in -> null): clears synced household state & credentials
		//    while retaining active drafts & continuations for the expiring user, then wipes them for another user
		api.user = { ...userA };
		seedSensitiveSessionState(api, imageInputStub);
		api.butlerDraft = 'Plan dinners around my shallots.';
		currentAuthUser = null;
		await api.refreshAuth();
		assert.equal(api.user, null);
		assert.equal(api.retainedDraftOwnerId, 'user-a');
		assert.equal(api.butlerOwner, 'guest:user-a');
		assert.equal(api.apiKey, '');
		assert.equal(api.selected, null);
		assert.equal(api.editingRecipe, null);
		// Drafts and continuations stay retained in memory for user-a
		assert.equal(api.pantryInput, '3 shallots');
		assert.equal(api.importSession.url, 'https://private.example/recipe');
		assert.equal(api.stagedScanFile?.name, 'private-receipt.jpg');
		assert.equal(api.butlerDraft, 'Plan dinners around my shallots.');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt: 'Secret family recipe'
		});

		// Signing in as a DIFFERENT user (userB) immediately wipes retained user-a drafts and continuations
		currentAuthUser = { ...userB };
		await api.refreshAuth();
		assert.equal((api.user as User | null)?.id, 'user-b');
		assert.equal(api.retainedDraftOwnerId, null);
		assert.equal(api.butlerOwner, 'user-b:house-b');
		assert.equal(api.butlerDraft, '');
		assertClearedSessionState(api, imageInputStub);
	} finally {
		harness.dispose();
	}
});

test('signing into an AI-ready account with a staged pantry photo runs scanPantryPhoto after busy resets and appends recognized items', async () => {
	let aiCalls = 0;
	let busyDuringVision: boolean | null = null;
	const serverState = dataMod.createNewUserState();
	serverState.preferences.provider = 'chatgpt';
	serverState.preferences.model = 'gpt-5';
	serverState.preferences.chatgptAccountId = 'acct-ada';

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/auth') && init?.method === 'POST') {
				return new Response(
					JSON.stringify({
						user: userA,
						authMode: 'local',
						capabilities: { emailDelivery: true, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
				return new Response(JSON.stringify({ state: serverState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"v1"' }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(
					JSON.stringify({
						configured: true,
						mode: 'popup',
						host: { model: 'gpt-5' },
						accounts: [
							{
								id: 'acct-ada',
								label: 'Ada ChatGPT',
								connected: true,
								planEnabled: true
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				aiCalls++;
				busyDuringVision = harness.api.busy;
				return new Response(
					JSON.stringify({
						ingredients: [
							{ name: 'Baby spinach', quantity: 200, unit: 'g', category: 'Produce' },
							{ name: 'Feta cheese', quantity: 1, unit: 'pack', category: 'Dairy' }
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true, providers: [], accounts: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;
		api.user = null;
		api.pantryInput = '2 lemons';
		const photo = new File([new Uint8Array([1, 2, 3])], 'produce-bag.jpg', {
			type: 'image/jpeg'
		});

		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, 'auth');
		assert.equal(api.stagedScanFile, photo);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});

		api.authMode = 'login';
		api.email = userA.email;
		api.password = 'ValidPassword123!';
		await api.authenticate({ preventDefault: () => {} } as unknown as SubmitEvent);

		assert.equal(busyDuringVision, false, 'busy must reset to false before scanPantryPhoto runs');
		assert.equal(aiCalls, 1);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.pendingAIContinuation, null);
		assert.match(
			api.pantryInput,
			/^2 lemons\n200 g Baby spinach \[Produce\]\n1 \(pack\) Feta cheese \[Dairy\]$/
		);
	} finally {
		harness.dispose();
	}
});

test('passive and reconnect session expiry preserve import, pantry, scan, and Basil drafts for the same user and wipe them for others', async () => {
	let serverUser: User | null = { ...userA };
	const serverStateA = dataMod.createNewUserState();
	serverStateA.pantry = [
		{ id: 'p-1', name: 'Chickpeas', quantity: 2, unit: 'can', category: 'Pantry' }
	];
	const serverStateB = dataMod.createNewUserState();

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/auth') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						user: serverUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: true, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/auth') && init?.method === 'POST') {
				return new Response(
					JSON.stringify({
						user: serverUser,
						authMode: 'local',
						capabilities: { emailDelivery: true, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
				const state = serverUser?.id === 'user-a' ? serverStateA : serverStateB;
				return new Response(JSON.stringify({ state }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"v1"' }
				});
			}
			return new Response(
				JSON.stringify({
					ok: true,
					providers: [],
					accounts: [],
					host: serverUser ? { model: 'gpt-5' } : null,
					configured: true,
					mode: 'popup'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});

	try {
		const { api } = harness;
		await api.refreshAuth();
		assert.equal(api.user?.id, 'user-a');
		assert.equal(api.kitchen.pantry[0]?.name, 'Chickpeas');

		const scanPhoto = new File([new Uint8Array([4, 5, 6])], 'pantry-shelf.webp', {
			type: 'image/webp'
		});
		api.importSession = {
			...api.importSession,
			url: 'https://recipes.example.test/shakshuka',
			text: '6 eggs, crushed tomatoes'
		};
		api.pantryInput = '1 bunch cilantro';
		api.stagedScanFile = scanPhoto;
		api.butlerDraft = 'What can I make with chickpeas and cilantro?';
		api.pendingAIContinuation = { kind: 'import' };

		// 1. Reconnect expiry (userA -> null via reconnectKitchen) clears synced kitchen state
		//    while preserving all four drafts and continuation for userA.
		serverUser = null;
		await api.reconnectKitchen();
		assert.equal(api.user, null);
		assert.equal(api.retainedDraftOwnerId, 'user-a');
		assert.equal(api.butlerOwner, 'guest:user-a');
		assert.equal(
			api.kitchen.pantry.some((item) => item.name === 'Chickpeas' && !item.sample),
			false
		);
		assert.equal(api.importSession.url, 'https://recipes.example.test/shakshuka');
		assert.equal(api.importSession.text, '6 eggs, crushed tomatoes');
		assert.equal(api.pantryInput, '1 bunch cilantro');
		assert.equal(api.stagedScanFile, scanPhoto);
		assert.equal(api.butlerDraft, 'What can I make with chickpeas and cilantro?');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });

		// 2. Same user (userA) authenticates: all drafts and continuation survive and resume!
		serverUser = { ...userA };
		api.authMode = 'login';
		api.email = userA.email;
		api.password = 'ValidPassword123!';
		await api.authenticate({ preventDefault: () => {} } as unknown as SubmitEvent);
		assert.equal((api.user as User | null)?.id, 'user-a');
		assert.equal(api.retainedDraftOwnerId, null);
		assert.equal(api.butlerOwner, 'user-a:house-a');
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.url, 'https://recipes.example.test/shakshuka');
		assert.equal(api.importSession.text, '6 eggs, crushed tomatoes');
		assert.equal(api.pantryInput, '1 bunch cilantro');
		assert.equal(api.stagedScanFile, scanPhoto);
		assert.equal(api.butlerDraft, 'What can I make with chickpeas and cilantro?');

		// 3. Passive expiry again, followed by sign-in as a DIFFERENT user (userB) via authenticate():
		//    retained drafts and continuations are wiped immediately.
		api.pendingAIContinuation = { kind: 'import' };
		serverUser = null;
		await api.refreshAuth();
		assert.equal(api.retainedDraftOwnerId, 'user-a');

		serverUser = { ...userB };
		api.authMode = 'login';
		api.email = userB.email;
		api.password = 'ValidPassword123!';
		await api.authenticate({ preventDefault: () => {} } as unknown as SubmitEvent);
		assert.equal((api.user as User | null)?.id, 'user-b');
		assert.equal(api.retainedDraftOwnerId, null);
		assert.equal(api.importSession.url, '');
		assert.equal(api.importSession.text, '');
		assert.equal(api.pantryInput, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.butlerDraft, '');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.modal, '');
	} finally {
		harness.dispose();
	}
});

test('signing in from Generate recipes keeps ephemeral guest filters for that request without mutating saved preferences or staging writes on cancel', async () => {
	let putStateCalls = 0;
	let sentGeneratePayload = null as Record<string, any> | null;
	const savedState = dataMod.createNewUserState();
	savedState.preferences.maxTime = 60;
	savedState.preferences.diet = 'none';
	savedState.preferences.allergies = 'shellfish, peanuts';

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/auth') && init?.method === 'POST') {
				return new Response(
					JSON.stringify({
						user: userA,
						authMode: 'local',
						capabilities: { emailDelivery: true, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state')) {
				if (init?.method === 'PUT') {
					putStateCalls++;
				}
				return new Response(JSON.stringify({ state: savedState }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: '"saved-v1"' }
				});
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(
					JSON.stringify({
						configured: true,
						mode: 'popup',
						host: { model: 'gpt-5' },
						accounts: []
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				sentGeneratePayload = JSON.parse(String(init?.body ?? '{}'));
				return new Response(
					JSON.stringify({ recipes: [makeRecipe('vegan-bowl', 'Sesame Tofu Bowl')] }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true, providers: [], accounts: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;
		api.user = null;
		api.openGenerate();
		api.prompt = 'Quick crispy tofu bowl';
		api.generateMaxTime = 30;
		api.generateDiet = 'vegan';
		// Leave allergies at guest default ('') so saved account allergies are inherited into draft

		await api.generate();
		assert.equal(api.modal, 'auth');
		// Guest preferences were never mutated
		assert.equal(api.kitchen.preferences.maxTime, defaultPreferences.maxTime);
		assert.equal(api.kitchen.preferences.diet, defaultPreferences.diet);

		api.authMode = 'login';
		api.email = userA.email;
		api.password = 'ValidPassword123!';
		await api.authenticate({ preventDefault: () => {} } as unknown as SubmitEvent);

		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Quick crispy tofu bowl');
		// Ephemeral draft filters merge guest overrides with saved allergies and canonicalize diet
		assert.equal(api.generateMaxTime, 30);
		assert.equal(api.generateDiet, 'vegan');
		assert.equal(api.generateAllergies, 'shellfish, peanuts');
		// Saved account preferences remain completely untouched and zero writes are staged
		assert.equal(api.kitchen.preferences.maxTime, 60);
		assert.equal(api.kitchen.preferences.diet, 'none');
		assert.equal(api.kitchen.preferences.allergies, 'shellfish, peanuts');
		assert.equal(api.pendingSync, false);
		assert.equal(putStateCalls, 0);

		// Submitting Generate recipes sends ephemeral draft filters in request payload without mutating saved preferences
		await api.generate();
		assert.equal(sentGeneratePayload?.preferences?.maxTime, 30);
		assert.equal(sentGeneratePayload?.preferences?.diet, 'vegan');
		assert.equal(sentGeneratePayload?.preferences?.allergies, 'shellfish, peanuts');
		assert.equal(api.kitchen.preferences.maxTime, 60);
		assert.equal(api.kitchen.preferences.diet, 'none');
		assert.equal(api.kitchen.preferences.allergies, 'shellfish, peanuts');

		// Signed-in user editing filters in Generate recipes and cancelling stages zero writes
		api.openGenerate();
		api.generateMaxTime = 15;
		api.generateDiet = 'pescatarian';
		api.generateAllergies = 'tree nuts';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.maxTime, 60);
		assert.equal(api.kitchen.preferences.diet, 'none');
		assert.equal(api.kitchen.preferences.allergies, 'shellfish, peanuts');
		assert.equal(api.pendingSync, false);
		assert.equal(putStateCalls, 0);
	} finally {
		harness.dispose();
	}
});

test('closing Forgot your password returns to Sign in and keeps pendingAIContinuation and stagedScanFile intact', async () => {
	const harness = createReactivePage();
	try {
		const { api } = harness;
		api.user = null;
		api.capabilities = { emailDelivery: true, recipeSearch: false };
		const stagedPhoto = new File([new Uint8Array([7, 8, 9])], 'herbs.png', { type: 'image/png' });

		await api.scanPantryPhoto(stagedPhoto);
		assert.equal(api.modal, 'auth');
		assert.equal(api.stagedScanFile, stagedPhoto);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});

		// Navigate from Sign in -> Forgot your password? -> Close button
		api.authMode = 'login';
		api.modal = 'recover';
		api.closeDialog();
		assert.equal(api.modal, 'auth');
		assert.equal(api.authMode, 'login');
		assert.equal(api.stagedScanFile, stagedPhoto);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});

		// Navigate from Sign in -> Forgot your password? -> Escape key
		api.modal = 'recover';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, 'auth');
		assert.equal(api.authMode, 'login');
		assert.equal(api.stagedScanFile, stagedPhoto);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});
	} finally {
		harness.dispose();
	}
});

test('Host AI 400 and 503 fallbacks record the active continuation, open Settings cleanly without alert errors, and resume on Done', async () => {
	let hostFailureStatus: 400 | 503 | null = 503;
	let hostAdvertisement: { model: string } | null = { model: 'gpt-5' };
	const aiPayloads: Array<Record<string, any>> = [];

	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/auth')) {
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
						configured: true,
						mode: 'popup',
						host: hostAdvertisement,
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
								supported: true,
								models: [{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true }]
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				const body = JSON.parse(String(init?.body ?? '{}'));
				aiPayloads.push(body);
				if (!body.usePersonalAI && hostFailureStatus) {
					return new Response(
						JSON.stringify({
							error:
								hostFailureStatus === 503
									? 'Shared host AI is temporarily unavailable.'
									: 'The configured host AI model rejected this request.',
							...(hostFailureStatus === 503 ? { code: 'host_ai_unavailable' } : {})
						}),
						{ status: hostFailureStatus, headers: { 'content-type': 'application/json' } }
					);
				}
				if (body.action === 'vision') {
					return new Response(
						JSON.stringify({
							ingredients: [{ name: 'Shallots', quantity: 3, unit: 'whole', category: 'Produce' }]
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(
					JSON.stringify({ recipes: [makeRecipe('fallback-chili', 'Smoky Bean Chili')] }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/state')) {
				return new Response(JSON.stringify({ state: harness.api?.kitchen ?? null }), {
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
		api.user = { ...userA };
		api.chatGPT = {
			configured: true,
			mode: 'popup',
			host: { model: 'gpt-5' },
			accounts: []
		};

		// 1. Non-terminal Host AI 503 fallback during Generate recipes (host remains advertised)
		api.openGenerate();
		api.prompt = 'Weeknight smoky bean chili';
		api.generateMaxTime = 30;
		await api.generate();

		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '', 'workflow error alert must be suppressed inside Settings');
		assert.equal(api.toastMessage, 'Shared host AI is temporarily unavailable.');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt: 'Weeknight smoky bean chili',
			draftFilters: { maxTime: 30, diet: 'none', allergies: '' }
		});
		// Personal AI override was unlocked so Settings shows personal model setup and isAIReady is false until configured
		assert.equal(api.isAIReady(), false);

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-fallback';
		assert.equal(api.isAIReady(), true);

		api.finishSettings();
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Weeknight smoky bean chili');
		assert.equal(api.generateMaxTime, 30);

		await api.generate();
		assert.equal(aiPayloads.at(-1)?.usePersonalAI, true);
		assert.equal(api.kitchen.recipes[0]?.id, 'fallback-chili');

		// 2. Host AI 400 fallback during pantry photo scan records scan continuation and resumes scan on Settings Done
		api.kitchen.preferences.usePersonalAI = undefined;
		api.kitchen.preferences.model = '';
		api.apiKey = '';
		hostFailureStatus = 400;
		hostAdvertisement = null;
		api.chatGPT = {
			configured: true,
			mode: 'popup',
			host: { model: 'gpt-5' },
			accounts: []
		};

		const scanFile = new File([new Uint8Array([3, 2, 1])], 'shallots.jpg', {
			type: 'image/jpeg'
		});
		api.pantryInput = '';
		await api.scanPantryPhoto(scanFile);

		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(api.stagedScanFile, scanFile);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-vision';
		api.finishSettings();
		await new Promise((resolve) => setTimeout(resolve, 10));

		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.pendingAIContinuation, null);
		assert.match(api.pantryInput, /3 each Shallots \[Produce\]/);

		// 3. Host AI 503 fallback during import, Ask Basil, and Refresh nutrition
		hostFailureStatus = 503;
		hostAdvertisement = { model: 'gpt-5' };
		api.kitchen.preferences.usePersonalAI = undefined;
		api.kitchen.preferences.model = '';
		api.apiKey = '';
		api.chatGPT = {
			configured: true,
			mode: 'popup',
			host: { model: 'gpt-5' },
			accounts: []
		};
		api.modal = 'import';
		api.importSession = { ...api.importSession, text: '2 cups cooked rice' };
		const importFallback = await api.captureImport(
			{ prompt: '2 cups cooked rice' },
			new AbortController().signal
		);
		assert.equal(importFallback, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-import';
		api.finishSettings();
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.text, '2 cups cooked rice');

		// Ask Basil Host AI fallback closes Basil cleanly, suppresses Settings alert, and reopens on Done
		api.kitchen.preferences.usePersonalAI = undefined;
		api.kitchen.preferences.model = '';
		api.apiKey = '';
		api.chatGPT = {
			configured: true,
			mode: 'popup',
			host: { model: 'gpt-5' },
			accounts: []
		};
		api.modal = '';
		api.butlerOpen = true;
		const butlerFallback = await api.askButler('Suggest a quick side salad.', []);
		assert.equal(butlerFallback, null);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(api.butlerOpen, false);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'butler',
			prompt: 'Suggest a quick side salad.'
		});
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-butler';
		api.finishSettings();
		await Promise.resolve();
		assert.equal(api.modal, '');
		assert.equal(api.butlerOpen, true);
		assert.equal(harness.reopenedPrompts.at(-1), 'Suggest a quick side salad.');
		api.butlerOpen = false;

		// Refresh nutrition Host AI fallback records recipe/servings and restores RecipeDetail on Done
		const targetRecipe = makeRecipe('lentil-soup', 'Lentil Soup');
		api.kitchen.recipes = [targetRecipe];
		api.kitchen.preferences.usePersonalAI = undefined;
		api.kitchen.preferences.model = '';
		api.apiKey = '';
		api.chatGPT = {
			configured: true,
			mode: 'popup',
			host: { model: 'gpt-5' },
			accounts: []
		};
		api.selected = targetRecipe;
		api.selectedMealServings = 5;
		await api.refreshNutrition();
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'nutrition',
			recipeId: 'lentil-soup',
			servings: 5
		});
		api.selected = null;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-nutrition';
		api.finishSettings();
		assert.equal(api.modal, '');
		assert.equal((api.selected as Recipe | null)?.id, 'lentil-soup');
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');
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

test('captureImport routes URLs with notes and share strings to /api/recipe-import, and RecipeImport HTTP 422 Open Settings recovers via { kind: "import" }', async () => {
	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const instanceStart = rawImportSource.indexOf('<script lang="ts">');
	const instanceEnd = rawImportSource.indexOf('</script>', instanceStart);
	const hookedImportSource =
		rawImportSource.slice(0, instanceEnd) +
		`\n(globalThis as any).__onRecipeImportInit?.({
			get error() { return error; },
			get showSettingsRecovery() { return showSettingsRecovery; },
			get retryAvailable() { return retryAvailable; },
			prepare,
			triggerOpenSettings() { openSettings?.(); }
		});\n` +
		rawImportSource.slice(instanceEnd);
	const importModuleEnd = rawImportSource.indexOf('</script>') + '</script>'.length;
	const importInstanceOnly = hookedImportSource.slice(
		importModuleEnd,
		hookedImportSource.indexOf('</script>', importModuleEnd) + '</script>'.length
	);
	const compiledImportJs = ts.transpileModule(
		compile(importInstanceOnly, {
			filename: 'src/lib/components/RecipeImport.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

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
			if (url.endsWith('/api/auth')) {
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
	const importExports: { default?: any } = {};
	const importModMap: Record<string, unknown> = {
		svelte: {
			...svelte,
			onDestroy: (fn: () => void) => {
				importDestroyers.push(fn);
			}
		},
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/motion.ts': { revealMotion: () => ({}) },
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'./FormField.svelte': { default: noopComponent }
	};
	const importSandbox: Record<string, unknown> = {
		exports: importExports,
		require: (id: string) => {
			if (id in importModMap) return importModMap[id];
			throw new Error(`Unexpected RecipeImport dependency ${id}`);
		},
		AbortController,
		Boolean,
		Error,
		Number,
		Object,
		Promise,
		RegExp,
		String,
		URL,
		console
	};
	importSandbox.globalThis = importSandbox;
	importSandbox.__onRecipeImportInit = (instance: typeof importApi) => {
		importApi = instance;
	};
	runInNewContext(compiledImportJs, importSandbox);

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

		// Dismissing Settings via Close dialog even after connecting AI restores Import with inputs intact
		api.closeDialog();
		assert.equal(api.modal, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importSession.url, 'https://blog.example.test/unstructured-chili');
		assert.equal(api.importSession.text, 'Make it vegetarian');

		// Clicking Open Settings again and confirming via Done (finishSettings) also restores Import with inputs intact
		importApi.triggerOpenSettings();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		api.finishSettings();
		await new Promise((resolve) => setTimeout(resolve, 0));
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

test('text-only model vision guards and mid-flight 401 expiry preserve continuations and reset busy state', async () => {
	let sessionValid = true;
	let aiCalls = 0;
	const harness = createReactivePage({
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/auth')) {
				return new Response(
					JSON.stringify({
						user: sessionValid ? userA : null,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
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
								supported: true,
								models: [
									{ id: 'o3-mini', name: 'o3-mini', vision: false },
									{ id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', vision: true }
								]
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return new Response(
					JSON.stringify({ configured: false, mode: 'unavailable', host: null, accounts: [] }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.endsWith('/api/ai')) {
				aiCalls += 1;
				if (!sessionValid) {
					return new Response(
						JSON.stringify({ error: 'Authentication required', code: 'session_expired' }),
						{ status: 401, headers: { 'content-type': 'application/json' } }
					);
				}
				const body = JSON.parse(String(init?.body ?? '{}'));
				if (body.action === 'vision') {
					return new Response(
						JSON.stringify({
							ingredients: [{ name: 'Fennel', quantity: 2, unit: 'whole', category: 'Produce' }]
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(JSON.stringify({ recipes: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ state: harness.api?.kitchen ?? null }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});

	try {
		const { api } = harness;
		api.user = { ...userA };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'o3-mini';
		api.apiKey = 'sk-vision-guard';

		// 1. Pantry scan with text-only model redirects to Settings with continuation; Escape keeps photo without calling /api/ai
		const photo = new File([new Uint8Array([1, 2, 3])], 'fennel.png', { type: 'image/png' });
		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, 'settings');
		assert.equal(api.error, '');
		assert.equal(aiCalls, 0);
		assert.equal(api.stagedScanFile, photo);
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'scan',
			returnToPantryModal: false
		});

		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, photo);
		assert.equal(aiCalls, 0);

		// Re-attempt scan -> Settings -> switch to vision model -> Done resumes scan
		await api.scanPantryPhoto(photo);
		assert.equal(api.modal, 'settings');
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.finishSettings();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(aiCalls, 1);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.stagedScanFile, null);
		assert.match(api.pantryInput, /2 each Fennel \[Produce\]/);

		// 2. Photo import with text-only model redirects to Settings and restores import modal on Done
		api.kitchen.preferences.model = 'o3-mini';
		api.modal = 'import';
		api.importSession = { ...api.importSession, photo: 'data:image/png;base64,aGVsbG8=' };
		const captureRes = await api.captureImport(
			{ prompt: '', image: 'data:image/png;base64,aGVsbG8=' },
			new AbortController().signal
		);
		assert.equal(captureRes, null);
		assert.equal(api.modal, 'settings');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), { kind: 'import' });
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.finishSettings();
		assert.equal(api.modal, 'import');
		assert.equal(api.importSession.photo, 'data:image/png;base64,aGVsbG8=');

		// 3. Mid-flight 401 session expiry during generate clears aiController and resets busy to false
		sessionValid = false;
		api.openGenerate();
		api.prompt = 'Crispy roasted fennel';
		await api.generate();
		assert.equal(api.modal, 'auth');
		assert.equal(api.authMode, 'login');
		assert.equal(api.busy, false, 'busy must reset to false so Sign in form is interactive');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt: 'Crispy roasted fennel'
		});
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
							nutrition: {
								calories: 380,
								fat: 12,
								saturatedFat: 6,
								sodium: 410,
								carbs: 48,
								fiber: 9,
								sugar: 5,
								protein: 16
							}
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
		assert.equal(
			api.pantryInput,
			'2 (punnet) strawberries [Produce]\n3 jar marinara sauce [Pantry]'
		);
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

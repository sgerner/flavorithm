import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	SCAN_PHOTO_ACCEPT,
	SCAN_PHOTO_MIME_TYPES,
	applyGenerateGuestFilters,
	captureGenerateGuestFilters,
	formatRecognizedScanIngredients,
	hasAIConnection,
	isSupportedScanPhotoType,
	recordPendingAIContinuation,
	resolvePostSetupAction,
	runCancelScanWorkflow,
	runDismissAIContinuationWorkflow,
	runRestoreAIContinuationWorkflow,
	runScanPantryPhotoWorkflow,
	shouldOpenPantryOnScanError,
	transitionButlerOwner,
	validateScanPhotoFile,
	type PendingAIContinuation
} from '../src/lib/ai-continuation.ts';
import {
	createToastController,
	isFocusManagedByVoiceUi,
	runClearVoiceSessionWorkflow,
	runDiscardVoiceRecordingWorkflow,
	runEscapeKeydownWorkflow,
	runIdentityResetWorkflow
} from '../src/lib/client-workflows.ts';
import { MAX_AI_PHOTO_INPUT_BYTES } from '../src/lib/cover-upload.ts';
import { createNewUserState, defaultPreferences } from '../src/lib/data.ts';
import { unitInfo } from '../src/lib/domain.ts';
import { emptyImportSession, type ImportSession } from '../src/lib/import-session.ts';
import {
	revertShoppingItem,
	snapshotShoppingItem,
	type PantryDraft,
	type ShoppingItemSnapshot
} from '../src/lib/kitchen-workflows.ts';
import type { AppState, Recipe, ShoppingItem, User } from '../src/lib/types.ts';
import type { ResumeDialog, VoiceTarget } from '../src/lib/voice-capture.ts';
import {
	MockVoiceCapture,
	mountReactiveScript,
	queryAll,
	queryById,
	rawTextContent,
	renderComponent
} from './helpers/svelte-harness.ts';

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

test('scan MIME allowlist matches ScanPhotoInput accept attribute and excludes gif', () => {
	assert.deepEqual(SCAN_PHOTO_MIME_TYPES, ['image/jpeg', 'image/png', 'image/webp']);
	assert.equal(SCAN_PHOTO_ACCEPT, 'image/jpeg,image/png,image/webp');
	assert.equal(isSupportedScanPhotoType('image/jpeg'), true);
	assert.equal(isSupportedScanPhotoType('IMAGE/PNG'), true);
	assert.equal(isSupportedScanPhotoType('image/webp'), true);
	assert.equal(isSupportedScanPhotoType('image/gif'), false);
	assert.equal(isSupportedScanPhotoType(''), false);
	assert.equal(isSupportedScanPhotoType('application/pdf'), false);

	const scanInputDoc = renderComponent('#lib/components/ScanPhotoInput.svelte').doc;
	const inputEl = queryAll(scanInputDoc, (el) => el.tag === 'input')[0]!;
	assert.equal(inputEl.attrs.get('type'), 'file');
	assert.equal(inputEl.attrs.get('accept'), SCAN_PHOTO_ACCEPT);

	const stagedPhoto = new File([new Uint8Array([1, 2, 3])], 'farmers-market.jpg', {
		type: 'image/jpeg'
	});
	const pantryModal = renderComponent('#lib/components/PantryAddModal.svelte', {
		stagedScanFile: stagedPhoto,
		scanBusy: true
	});
	assert.match(pantryModal.html, /Photo staged:\s*<b(?:\s[^>]*)?>farmers-market\.jpg<\/b>/);
	assert.match(pantryModal.html, /Scanning photo for ingredients…/);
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

test('transitionButlerOwner preserves only pending prompt from guest to signed-in owner and wipes state across account switches', () => {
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

	for (const [prev, next] of [
		['user-a:house-a', 'user-b:house-b'],
		['user-a:house-a', 'user-a:house-b'],
		['user-a:house-a', 'guest:']
	] as const) {
		assert.deepEqual(transitionButlerOwner(prev, next, populated), {
			messages: [],
			recipeDrafts: [],
			draft: '',
			error: '',
			failedPrompt: '',
			applying: ''
		});
	}
});

// ---------------------------------------------------------------------------
// Direct workflow coordinator tests
// ---------------------------------------------------------------------------

function createWorkflowStateHarness(options?: {
	visionResponse?: () => Promise<{ ingredients?: unknown } | null>;
}) {
	let kitchen: AppState = createNewUserState();
	let user: User | null = null;
	let page = 'discover';
	let modal = '';
	let mobileNav = false;
	let prompt = '';
	let apiKey = '';
	let pendingAIContinuation: PendingAIContinuation | null = null;
	let stagedScanFile: File | null = null;
	let pantryInput = '';
	let pantryDraft: PantryDraft | null = null;
	let importSession: ImportSession = emptyImportSession();
	let resumeDialog: ResumeDialog = '';
	let selected: Recipe | null = null;
	let selectedMealServings: number | undefined = undefined;
	let selectedDetailTab: 'recipe' | 'nutrition' = 'recipe';
	let editingRecipe: Recipe | null = null;
	let editingRecipeMode: 'create' | 'edit' = 'edit';
	let butlerOpen = false;
	let scanBusy = false;
	let scanGeneration = 0;
	let scanController: AbortController | undefined;
	let toastMessage = '';
	const reopenedPrompts: string[] = [];
	const imageInputStub = { value: '' };

	const isAIReady = () =>
		hasAIConnection({
			user,
			preferences: kitchen.preferences,
			apiKey
		});

	const needAI = async (): Promise<boolean> => {
		if (!user) {
			modal = 'auth';
			return false;
		}
		if (!isAIReady()) {
			modal = 'settings';
			return false;
		}
		return true;
	};

	const recordContinuation = (continuation: PendingAIContinuation): boolean =>
		recordPendingAIContinuation({
			modal,
			continuation,
			clearResumeDialog: () => {
				resumeDialog = '';
			},
			setPendingContinuation: (next) => {
				pendingAIContinuation = next;
			}
		});

	const scanPantryPhoto = (file: File, fromContinuation = false) =>
		runScanPantryPhotoWorkflow({
			file,
			fromContinuation,
			isBusy: () => scanBusy,
			getModal: () => modal,
			setModal: (next) => {
				modal = next;
			},
			getPage: () => page,
			hasOverlay: () => Boolean(selected || editingRecipe || butlerOpen),
			getStagedScanFile: () => stagedScanFile,
			setStagedScanFile: (next) => {
				stagedScanFile = next;
			},
			needAI,
			recordContinuation,
			nextGeneration: () => ++scanGeneration,
			getGeneration: () => scanGeneration,
			setController: (ctrl) => {
				scanController = ctrl;
			},
			setScanBusy: (busy) => {
				scanBusy = busy;
			},
			getOwnerKey: () => (user ? `${user.id}:${user.householdId}` : 'guest:'),
			preparePhoto: async (_file, opts) => {
				opts.signal.throwIfAborted();
				return 'data:image/jpeg;base64,dGVzdA==';
			},
			requestVision: async (_img, signal) => {
				signal.throwIfAborted();
				if (options?.visionResponse) return options.visionResponse();
				return { ingredients: [] };
			},
			formatUnitDisplay: (unit) => unitInfo(unit).display,
			getPantryInput: () => pantryInput,
			setPantryInput: (next) => {
				pantryInput = next;
			},
			clearImageInput: () => {
				imageInputStub.value = '';
			},
			notify: (msg) => {
				toastMessage = msg;
			}
		});

	const cancelScan = (silent = false) =>
		runCancelScanWorkflow({
			silent,
			isScanBusy: () => scanBusy,
			hasStagedScanFile: () => Boolean(stagedScanFile),
			bumpGeneration: () => {
				scanGeneration += 1;
			},
			abortActiveScan: () => {
				scanController?.abort();
				scanController = undefined;
			},
			setScanBusy: (busy) => {
				scanBusy = busy;
			},
			clearStagedScanFile: () => {
				stagedScanFile = null;
			},
			clearImageInput: () => {
				imageInputStub.value = '';
			},
			notify: (msg) => {
				toastMessage = msg;
			}
		});

	const restoreAIContinuation = () =>
		runRestoreAIContinuationWorkflow({
			continuation: pendingAIContinuation,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setModal: (next) => {
				modal = next;
			},
			setPrompt: (next) => {
				prompt = next;
			},
			reopenButler: (fallbackPrompt) => {
				reopenedPrompts.push(fallbackPrompt);
				butlerOpen = true;
			},
			hasStagedScanFile: () => Boolean(stagedScanFile),
			isAIReady,
			scanStagedPhoto: () => {
				if (stagedScanFile) return scanPantryPhoto(stagedScanFile, true);
			},
			findRecipe: (id) => kitchen.recipes.find((r) => r.id === id) ?? null,
			selectRecipeForNutrition: (recipe, servings, tab) => {
				selected = recipe;
				selectedMealServings = servings;
				selectedDetailTab = tab;
			}
		});

	const dismissAIContinuation = () =>
		runDismissAIContinuationWorkflow({
			continuation: pendingAIContinuation,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setModal: (next) => {
				modal = next;
			},
			setPrompt: (next) => {
				prompt = next;
			},
			clearStagedScanFile: () => {
				stagedScanFile = null;
			},
			findRecipe: (id) => kitchen.recipes.find((r) => r.id === id) ?? null,
			selectRecipeForNutrition: (recipe, servings, tab) => {
				selected = recipe;
				selectedMealServings = servings;
				selectedDetailTab = tab;
			}
		});

	const closeDialog = () => {
		if ((modal === 'settings' || modal === 'auth') && pendingAIContinuation) {
			if (resolvePostSetupAction(pendingAIContinuation, isAIReady()) === 'resume') {
				restoreAIContinuation();
			} else {
				dismissAIContinuation();
			}
			return;
		}
		modal = '';
	};

	const scanFromEvent = async (eventInput: { value: string; files?: File[] }) => {
		const file = eventInput.files?.[0];
		eventInput.value = '';
		imageInputStub.value = '';
		if (!file) return;
		const validationError = validateScanPhotoFile(file, MAX_AI_PHOTO_INPUT_BYTES);
		if (validationError) {
			toastMessage = validationError;
			return;
		}
		await scanPantryPhoto(file);
	};

	return {
		get kitchen() {
			return kitchen;
		},
		set kitchen(v: AppState) {
			kitchen = v;
		},
		get user() {
			return user;
		},
		set user(v: User | null) {
			user = v;
		},
		get page() {
			return page;
		},
		set page(v: string) {
			page = v;
		},
		get modal() {
			return modal;
		},
		set modal(v: string) {
			modal = v;
		},
		get mobileNav() {
			return mobileNav;
		},
		set mobileNav(v: boolean) {
			mobileNav = v;
		},
		get prompt() {
			return prompt;
		},
		set prompt(v: string) {
			prompt = v;
		},
		get apiKey() {
			return apiKey;
		},
		set apiKey(v: string) {
			apiKey = v;
		},
		get pendingAIContinuation() {
			return pendingAIContinuation;
		},
		set pendingAIContinuation(v: PendingAIContinuation | null) {
			pendingAIContinuation = v;
		},
		get stagedScanFile() {
			return stagedScanFile;
		},
		set stagedScanFile(v: File | null) {
			stagedScanFile = v;
		},
		get pantryInput() {
			return pantryInput;
		},
		set pantryInput(v: string) {
			pantryInput = v;
		},
		get pantryDraft() {
			return pantryDraft;
		},
		set pantryDraft(v: PantryDraft | null) {
			pantryDraft = v;
		},
		get importSession() {
			return importSession;
		},
		set importSession(v: ImportSession) {
			importSession = v;
		},
		get resumeDialog() {
			return resumeDialog;
		},
		set resumeDialog(v: ResumeDialog) {
			resumeDialog = v;
		},
		get selected() {
			return selected;
		},
		set selected(v: Recipe | null) {
			selected = v;
		},
		get selectedMealServings() {
			return selectedMealServings;
		},
		set selectedMealServings(v: number | undefined) {
			selectedMealServings = v;
		},
		get selectedDetailTab() {
			return selectedDetailTab;
		},
		set selectedDetailTab(v: 'recipe' | 'nutrition') {
			selectedDetailTab = v;
		},
		get editingRecipe() {
			return editingRecipe;
		},
		set editingRecipe(v: Recipe | null) {
			editingRecipe = v;
		},
		get editingRecipeMode() {
			return editingRecipeMode;
		},
		set editingRecipeMode(v: 'create' | 'edit') {
			editingRecipeMode = v;
		},
		get butlerOpen() {
			return butlerOpen;
		},
		set butlerOpen(v: boolean) {
			butlerOpen = v;
		},
		get toastMessage() {
			return toastMessage;
		},
		reopenedPrompts,
		imageInputStub,
		isAIReady,
		needAI,
		recordContinuation,
		scanFromEvent,
		scanPantryPhoto,
		cancelScan,
		restoreAIContinuation,
		dismissAIContinuation,
		closeDialog
	};
}

test('ScanPhotoInput.svelte file input binds accept to SCAN_PHOTO_ACCEPT', () => {
	const rawScanInputSource = readFileSync('src/lib/components/ScanPhotoInput.svelte', 'utf8');
	const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	assert.match(rawScanInputSource, /type="file"\s+accept=\{SCAN_PHOTO_ACCEPT\}/);
	assert.match(rawPageSource, /<ScanPhotoInput\b/);
});

test('runRestoreAIContinuationWorkflow and closeDialog resume all five workflows when AI is ready', async () => {
	let aiCalls = 0;
	const api = createWorkflowStateHarness({
		visionResponse: async () => {
			aiCalls += 1;
			return {
				ingredients: [{ name: 'Roma tomatoes', quantity: 4, unit: 'whole', category: 'Produce' }]
			};
		}
	});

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
	assert.equal(api.modal, '');
	assert.equal(api.butlerOpen, true);
	assert.deepEqual(api.reopenedPrompts, ['Plan three quick dinners.']);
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
	assert.equal(
		formatRecognizedScanIngredients(
			[{ name: 'Green,\nonions', quantity: 2, unit: 'bunch', category: 'Produce[Fresh]' }],
			(unit) => unitInfo(unit).display
		),
		'2 bunch Green onions [Produce Fresh]'
	);

	// 5. nutrition continuation restores RecipeDetail on Nutrition facts tab & guards deleted recipe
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

	api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'deleted-recipe', servings: 3 };
	api.modal = 'settings';
	api.closeDialog();
	assert.equal(api.modal, '');
	assert.equal(api.selected, null);
	assert.equal(api.selectedMealServings, undefined);
	assert.equal(api.selectedDetailTab, 'recipe');
});

test('runDismissAIContinuationWorkflow guards pending continuations when Settings or Auth closes without AI readiness', async () => {
	const api = createWorkflowStateHarness();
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
	if (!(await api.needAI())) {
		api.recordContinuation({ kind: 'generate', prompt: api.prompt });
	}
	assert.equal(api.modal, 'settings');
	assert.deepEqual(api.pendingAIContinuation, {
		kind: 'generate',
		prompt: 'Crisp chickpea flatbread'
	});
	api.closeDialog();
	assert.equal(api.modal, '');
	assert.equal(api.prompt, 'Crisp chickpea flatbread');
	assert.equal(api.pendingAIContinuation, null);

	// butler: closes Settings cleanly without reopening AI-only Basil drawer
	api.butlerOpen = false;
	await api.needAI();
	api.recordContinuation({ kind: 'butler', prompt: 'Suggest a soup.' });
	assert.equal(api.modal, 'settings');
	api.closeDialog();
	assert.equal(api.modal, '');
	assert.equal(api.butlerOpen, false);
	assert.deepEqual(api.reopenedPrompts, []);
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
	await api.needAI();
	api.recordContinuation({ kind: 'import' });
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
	await api.needAI();
	api.recordContinuation({ kind: 'nutrition', recipeId: recipe.id, servings: 3 });
	assert.equal(api.modal, 'settings');
	api.closeDialog();
	assert.equal(api.modal, '');
	assert.equal(api.selected?.id, 'lemon-salmon');
	assert.equal(api.selectedMealServings, 3);
	assert.equal(api.selectedDetailTab, 'nutrition');
	assert.equal(api.pendingAIContinuation, null);
});

test('validateScanPhotoFile and runScanPantryPhotoWorkflow validate MIME/size, reset file inputs immediately, and guard error modal switching', async () => {
	let unblockVision: (() => void) | null = null;
	let visionError: Error | null = null;

	const api = createWorkflowStateHarness({
		visionResponse: async () => {
			if (unblockVision) {
				await new Promise<void>((resolve) => {
					unblockVision = resolve;
				});
			}
			if (visionError) throw visionError;
			return { ingredients: [] };
		}
	});

	// 1. Unsupported GIF rejected before needAI() and clears input values immediately
	const gifFile = new File([new Uint8Array([71, 73, 70])], 'anim.gif', { type: 'image/gif' });
	const eventInput = { value: 'C:\\fakepath\\anim.gif', files: [gifFile] };
	api.imageInputStub.value = 'C:\\fakepath\\anim.gif';
	await api.scanFromEvent(eventInput);
	assert.equal(eventInput.value, '');
	assert.equal(api.imageInputStub.value, '');
	assert.equal(api.stagedScanFile, null);
	assert.equal(api.modal, '');
	assert.equal(api.toastMessage, 'Choose a JPG, PNG, or WebP photo.');

	// 2. Oversized > 20 MB photo rejected before needAI() and clears input values immediately
	const hugePhoto = new File([new Uint8Array(1)], 'huge.jpg', { type: 'image/jpeg' });
	Object.defineProperty(hugePhoto, 'size', { value: MAX_AI_PHOTO_INPUT_BYTES + 1 });
	eventInput.value = 'C:\\fakepath\\huge.jpg';
	eventInput.files = [hugePhoto];
	api.imageInputStub.value = 'C:\\fakepath\\huge.jpg';
	await api.scanFromEvent(eventInput);
	assert.equal(eventInput.value, '');
	assert.equal(api.imageInputStub.value, '');
	assert.equal(api.stagedScanFile, null);
	assert.equal(api.modal, '');
	assert.equal(api.toastMessage, 'Choose a photo under 20 MB.');

	// 3. Valid photo when guest stages file, clears input immediately, and records scan continuation
	const validPhoto = new File([new Uint8Array([1, 2, 3])], 'groceries.png', {
		type: 'image/png'
	});
	eventInput.value = 'C:\\fakepath\\groceries.png';
	eventInput.files = [validPhoto];
	api.imageInputStub.value = 'C:\\fakepath\\groceries.png';
	await api.scanFromEvent(eventInput);
	assert.equal(eventInput.value, '');
	assert.equal(api.imageInputStub.value, '');
	assert.equal(api.stagedScanFile, validPhoto);
	assert.equal(api.modal, 'auth');
	assert.deepEqual(api.pendingAIContinuation, {
		kind: 'scan',
		returnToPantryModal: false
	});

	api.cancelScan(true);
	assert.equal(api.stagedScanFile, null);
	api.pendingAIContinuation = null;

	// 4. Error while an unrelated modal ('generate') opened mid-scan does NOT pull user into 'pantry'
	api.user = { ...userA };
	api.kitchen.preferences.provider = 'openai';
	api.kitchen.preferences.model = 'gpt-4o-mini';
	api.apiKey = 'sk-ready';
	api.page = 'pantry';
	api.modal = '';
	visionError = new Error('Vision gateway failed.');
	unblockVision = () => {};
	const scanTask = api.scanPantryPhoto(validPhoto);
	// Wait a microtask so preparePhoto resolves and requestVision is awaiting unblockVision
	await Promise.resolve();
	api.modal = 'generate';
	unblockVision?.();
	unblockVision = null;
	await scanTask;
	assert.equal(api.modal, 'generate');
	assert.equal(api.toastMessage, 'Vision gateway failed.');

	// 5. Error when user navigated away to Discover without continuation does NOT open 'pantry'
	visionError = new Error('Upstream vision timeout.');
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
});

test('clearVoiceSession, discardVoiceRecording, runIdentityResetWorkflow, and runEscapeKeydownWorkflow tear down VoiceCapture cleanly and dismiss one UI layer at a time', () => {
	// 1. VoiceCapture teardown & focus restoration
	MockVoiceCapture.instances.length = 0;
	let activeVoice: MockVoiceCapture | undefined = new MockVoiceCapture();
	activeVoice.state = 'recording';
	activeVoice.retainedAudio = true;

	const shoppingMic = { id: 'shopping-mic' } as unknown as HTMLElement;
	const returnFocus = { id: 'return-btn' } as unknown as HTMLElement;
	let voiceTarget: VoiceTarget | '' = 'shopping';
	let resetIdleCalled = false;
	let restoredFocusTarget: { endedTarget: VoiceTarget | ''; el: HTMLElement | null } | null = null;

	assert.equal(
		isFocusManagedByVoiceUi({
			doc: { activeElement: shoppingMic, body: {} as HTMLElement },
			voiceReturnFocus: returnFocus,
			shoppingMicButton: shoppingMic,
			voiceSessionEl: null
		}),
		true
	);

	const firstCapture = activeVoice;
	runClearVoiceSessionWorkflow({
		getVoiceTarget: () => voiceTarget,
		getShoppingMicButton: () => shoppingMic,
		getVoiceReturnFocus: () => returnFocus,
		isFocusManagedByVoice: () => true,
		getVoiceCapture: () => activeVoice,
		clearVoiceCapture: () => {
			activeVoice = undefined;
		},
		resetVoiceState: (idle) => {
			resetIdleCalled = idle.voiceState === 'idle';
			voiceTarget = idle.voiceTarget;
		},
		scheduleIdleFocus: (endedTarget, restoreEl) => {
			restoredFocusTarget = { endedTarget, el: restoreEl };
		}
	});
	assert.equal(firstCapture.cancelledCount, 1);
	assert.equal(firstCapture.hasRetainedAudio, false);
	assert.equal(activeVoice, undefined);
	assert.equal(resetIdleCalled, true);
	assert.deepEqual(restoredFocusTarget, { endedTarget: 'shopping', el: shoppingMic });

	// discardVoiceRecording invokes discard() before clearing voice session
	const retainedCapture = new MockVoiceCapture();
	retainedCapture.retainedAudio = true;
	activeVoice = retainedCapture;
	voiceTarget = 'pantry';
	restoredFocusTarget = null;
	runDiscardVoiceRecordingWorkflow({
		getVoiceCapture: () => activeVoice,
		clearVoiceSession: () =>
			runClearVoiceSessionWorkflow({
				restoreFocus: false,
				getVoiceTarget: () => voiceTarget,
				getShoppingMicButton: () => shoppingMic,
				getVoiceReturnFocus: () => returnFocus,
				isFocusManagedByVoice: () => true,
				getVoiceCapture: () => activeVoice,
				clearVoiceCapture: () => {
					activeVoice = undefined;
				},
				resetVoiceState: () => {
					voiceTarget = '';
				},
				scheduleIdleFocus: (endedTarget, restoreEl) => {
					restoredFocusTarget = { endedTarget, el: restoreEl };
				}
			})
	});
	assert.equal(retainedCapture.discardedCount, 1);
	assert.equal(retainedCapture.cancelledCount, 1);
	assert.equal(restoredFocusTarget, null, 'restoreFocus: false skips focus scheduling');

	// 2. Identity reset wipes pending AI state, staged scan, transient inputs, and active VoiceCapture across all identity switches
	const api = createWorkflowStateHarness();
	const recipe = makeRecipe('private-stew', 'Private Stew');
	for (const nextIdentity of [null, userB, { ...userB, householdId: 'house-shared' }]) {
		api.user = { ...userA };
		api.kitchen.recipes = [recipe];
		api.apiKey = 'sk-private-session';
		api.pendingAIContinuation = { kind: 'generate', prompt: 'Secret family recipe' };
		api.stagedScanFile = new File([new Uint8Array([1, 2])], 'private-receipt.jpg', {
			type: 'image/jpeg'
		});
		api.imageInputStub.value = 'C:\\fakepath\\private-receipt.jpg';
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
		const sessionVoice = new MockVoiceCapture();
		activeVoice = sessionVoice;

		runIdentityResetWorkflow({
			cancelScan: (silent) => api.cancelScan(silent),
			clearVoiceSession: () =>
				runClearVoiceSessionWorkflow({
					restoreFocus: false,
					getVoiceTarget: () => 'import',
					getShoppingMicButton: () => undefined,
					getVoiceReturnFocus: () => null,
					isFocusManagedByVoice: () => false,
					getVoiceCapture: () => activeVoice,
					clearVoiceCapture: () => {
						activeVoice = undefined;
					},
					resetVoiceState: () => {}
				}),
			resetTransientInputs: (emptySession) => {
				api.selected = null;
				api.selectedMealServings = undefined;
				api.selectedDetailTab = 'recipe';
				api.editingRecipe = null;
				api.editingRecipeMode = 'edit';
				api.pantryInput = '';
				api.importSession = emptySession;
				api.imageInputStub.value = '';
			},
			clearResumeDialog: () => {
				api.resumeDialog = '';
			},
			clearPendingAIState: () => {
				api.pendingAIContinuation = null;
			},
			clearAIConnectionState: () => {
				api.apiKey = '';
			},
			clearHouseholdViewState: () => {},
			resetPantryFilters: () => {}
		});
		api.user = nextIdentity;

		assert.equal(sessionVoice.cancelledCount, 1);
		assert.equal(api.apiKey, '');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.imageInputStub.value, '');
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

	// 3. Escape keydown dismisses one UI layer at a time
	const roastSquash = makeRecipe('roast-squash', 'Roast Squash');
	api.kitchen.recipes = [roastSquash];
	api.user = { ...userA };
	let editingShopping = false;
	let defaultPrevented = false;
	let activeToast = '';

	const pressEscape = () => {
		defaultPrevented = false;
		return runEscapeKeydownWorkflow({
			key: 'Escape',
			defaultPrevented,
			preventDefault: () => {
				defaultPrevented = true;
			},
			hasToast: Boolean(activeToast),
			isFocusInToast: () => false,
			dismissToast: () => {
				activeToast = '';
			},
			modal: api.modal,
			hasSelected: Boolean(api.selected),
			hasEditingRecipe: Boolean(api.editingRecipe),
			butlerOpen: api.butlerOpen,
			mobileNav: api.mobileNav,
			hasPantryDraft: Boolean(api.pantryDraft),
			page: api.page,
			hasEditingShopping: editingShopping,
			cancelPantryEdit: () => {
				api.pantryDraft = null;
			},
			closeMobileNav: () => {
				api.mobileNav = false;
			},
			closeDialog: () => api.closeDialog(),
			closeEditingRecipe: () => {
				api.editingRecipe = null;
				api.editingRecipeMode = 'edit';
			},
			closeSelectedRecipe: () => {
				api.selected = null;
				api.selectedMealServings = undefined;
				api.selectedDetailTab = 'recipe';
			},
			closeButler: () => {
				api.butlerOpen = false;
			},
			cancelEditingShoppingItem: () => {
				editingShopping = false;
			}
		});
	};

	// Layer 1: Settings modal over RecipeDetail (Nutrition facts) -> closes Settings first, then RecipeDetail
	api.selected = roastSquash;
	api.selectedMealServings = 4;
	api.selectedDetailTab = 'nutrition';
	api.pendingAIContinuation = { kind: 'nutrition', recipeId: 'roast-squash', servings: 4 };
	api.modal = 'settings';

	pressEscape();
	assert.equal(api.modal, '');
	assert.equal(api.selected?.id, 'roast-squash');
	assert.equal(api.selectedMealServings, 4);
	assert.equal(api.selectedDetailTab, 'nutrition');

	pressEscape();
	assert.equal(api.selected, null);
	assert.equal(api.selectedMealServings, undefined);
	assert.equal(api.selectedDetailTab, 'recipe');

	// Layer 2: Settings modal over editingRecipe -> closes modal first, then editingRecipe
	api.editingRecipe = roastSquash;
	api.editingRecipeMode = 'create';
	api.modal = 'settings';

	pressEscape();
	assert.equal(api.modal, '');
	assert.equal(api.editingRecipe?.id, 'roast-squash');
	assert.equal(api.editingRecipeMode, 'create');

	pressEscape();
	assert.equal(api.editingRecipe, null);
	assert.equal(api.editingRecipeMode, 'edit');

	// Layer 3: mobileNav over pantryDraft and toast -> closes mobileNav, then pantryDraft, then toast
	activeToast = 'Chickpeas restocked.';
	api.pantryDraft = { id: 'p-1', quantity: 2, unit: 'can', category: 'Pantry', expires: '' };
	api.mobileNav = true;

	pressEscape();
	assert.equal(api.mobileNav, false);
	assert.equal(api.pantryDraft?.id, 'p-1');
	assert.equal(activeToast, 'Chickpeas restocked.');

	pressEscape();
	assert.equal(api.pantryDraft, null);
	assert.equal(activeToast, 'Chickpeas restocked.');

	pressEscape();
	assert.equal(activeToast, '');

	// Layer 4: Basil drawer closes before toast
	activeToast = 'Basil’s changes applied.';
	api.butlerOpen = true;
	pressEscape();
	assert.equal(api.butlerOpen, false);
	assert.equal(activeToast, 'Basil’s changes applied.');
	pressEscape();
	assert.equal(activeToast, '');

	// Layer 5: shopping inline edit prevents default and cancels shopping edit before toast
	api.page = 'shopping';
	editingShopping = true;
	activeToast = 'Tomatoes removed.';
	defaultPrevented = false;
	pressEscape();
	assert.equal(defaultPrevented, true);
	assert.equal(editingShopping, false);
	assert.equal(activeToast, 'Tomatoes removed.');
	pressEscape();
	assert.equal(activeToast, '');
});

test('runScanPantryPhotoWorkflow gates text-only models via ensureVisionSupport and records scan continuation', async () => {
	const file = new File([new Uint8Array([1, 2, 3])], 'fridge.jpg', { type: 'image/jpeg' });
	let modal = 'pantry';
	let staged: File | null = null;
	let openedSettings = false;
	let recorded: PendingAIContinuation | null = null;
	let notice = '';
	let preparedCount = 0;

	await runScanPantryPhotoWorkflow({
		file,
		fromContinuation: false,
		isBusy: () => false,
		getModal: () => modal,
		setModal: (next) => {
			modal = next;
		},
		getPage: () => 'discover',
		hasOverlay: () => false,
		getStagedScanFile: () => staged,
		setStagedScanFile: (next) => {
			staged = next;
		},
		needAI: async () => true,
		ensureVisionSupport: async () => 'unsupported',
		onVisionUnsupported: () => {
			openedSettings = true;
			modal = 'settings';
		},
		recordContinuation: (continuation) => {
			recorded = continuation;
			return true;
		},
		nextGeneration: () => 1,
		getGeneration: () => 1,
		setController: () => {},
		setScanBusy: () => {},
		getOwnerKey: () => 'user-a:house-a',
		preparePhoto: async () => {
			preparedCount += 1;
			return 'data:image/jpeg;base64,AAA';
		},
		requestVision: async () => ({ ingredients: [] }),
		formatUnitDisplay: (unit) => unit,
		getPantryInput: () => '',
		setPantryInput: () => {},
		clearImageInput: () => {},
		notify: (message) => {
			notice = message;
		}
	});

	assert.equal(openedSettings, true);
	assert.equal(modal, 'settings');
	assert.equal(staged, file);
	assert.deepEqual(recorded, { kind: 'scan', returnToPantryModal: true });
	assert.match(notice, /accepts text only and cannot scan photos/i);
	assert.equal(preparedCount, 0);
});

test('RecipeDiscoveryModals renders omittedModel guidance, 2000-char bounds, and busy Cancel actions', () => {
	const generateView = renderComponent('#lib/components/RecipeDiscoveryModals.svelte', {
		modal: 'generate',
		prompt: 'spicy noodles',
		preferences: structuredClone(defaultPreferences),
		omittedModel: 'gpt-legacy-retired',
		busy: true
	});
	const generatePrompt = queryById(generateView.doc, 'generate-prompt');
	assert.ok(generatePrompt);
	assert.equal(generatePrompt.attrs.get('maxlength'), '2000');
	assert.match(generatePrompt.attrs.get('aria-describedby') ?? '', /generate-omitted-model-help/);
	assert.match(generateView.html, /gpt-legacy-retired/);
	assert.ok(
		queryAll(generateView.doc, (el) => el.tag === 'button').some(
			(btn) => rawTextContent(btn) === 'Cancel'
		)
	);

	const searchView = renderComponent('#lib/components/RecipeDiscoveryModals.svelte', {
		modal: 'search',
		prompt: 'pasta',
		preferences: structuredClone(defaultPreferences),
		recipeSearchAvailable: true,
		busy: true
	});
	const searchInput = queryById(searchView.doc, 'search-query');
	assert.ok(searchInput);
	assert.equal(searchInput.attrs.get('maxlength'), '2000');
	assert.ok(
		queryAll(searchView.doc, (el) => el.tag === 'button').some(
			(btn) => rawTextContent(btn) === 'Cancel'
		)
	);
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
	const mockDocument = {
		body: docBody,
		documentElement: docElement,
		get activeElement() {
			return activeElement;
		},
		querySelector: (selector: string) => {
			const shoppingEditMatch = selector.match(/^\[data-shopping-edit="(.+)"\]$/);
			if (shoppingEditMatch) return editButtons.get(shoppingEditMatch[1]!) ?? null;
			return null;
		}
	} as unknown as Document;

	const mockWindow = {
		getComputedStyle: () => ({ bottom: computedToastBottom }),
		addEventListener: () => {},
		removeEventListener: () => {}
	} as unknown as Window;

	let toast = '';
	let toastUndo: (() => void) | null = null;
	let toastActionLabel = 'Undo';
	let modal = '';
	let page = 'discover';
	let shopping: ShoppingItem[] = [];
	let editingShoppingId = '';
	let editingShoppingSnapshot: ShoppingItemSnapshot | null = null;

	const toastController = createToastController({
		getToast: () => toast,
		setToast: (next) => {
			toast = next;
		},
		setToastUndo: (next) => {
			toastUndo = next;
		},
		setToastActionLabel: (next) => {
			toastActionLabel = next;
		},
		getOwnerKey: () => 'guest:',
		getDocument: () => mockDocument,
		getWindow: () => mockWindow,
		getResizeObserver: () => MockResizeObserver as unknown as typeof ResizeObserver,
		scheduleTimeout: () => {}
	});

	const startEditingShoppingItem = (item: ShoppingItem) => {
		editingShoppingSnapshot = snapshotShoppingItem(item);
		editingShoppingId = item.id;
	};

	const cancelEditingShoppingItem = () => {
		const id = editingShoppingId;
		if (!id) return;
		const active = shopping.find((entry) => entry.id === id);
		if (active && editingShoppingSnapshot) revertShoppingItem(active, editingShoppingSnapshot);
		editingShoppingId = '';
		editingShoppingSnapshot = null;
		(
			mockDocument.querySelector(`[data-shopping-edit="${id}"]`) as unknown as MockFocusable | null
		)?.focus();
	};

	const handleWindowKeydown = (event: {
		key: string;
		target?: unknown;
		preventDefault?: () => void;
	}) => {
		runEscapeKeydownWorkflow({
			key: event.key,
			target: event.target,
			preventDefault: event.preventDefault,
			hasToast: Boolean(toast),
			isFocusInToast: toastController.isFocusInToast,
			dismissToast: toastController.dismissToast,
			modal,
			hasSelected: false,
			hasEditingRecipe: false,
			butlerOpen: false,
			mobileNav: false,
			hasPantryDraft: false,
			page,
			hasEditingShopping: Boolean(editingShoppingId),
			cancelPantryEdit: () => {},
			closeMobileNav: () => {},
			closeDialog: () => {
				modal = '';
			},
			closeEditingRecipe: () => {},
			closeSelectedRecipe: () => {},
			cancelEditingShoppingItem
		});
	};

	// 1. Escape outside .toast dismisses toast while keeping focus on the current list control
	const triggerBtn = makeControl('restock-trigger');
	const nextRowBtn = makeControl('next-row-edit');
	activeElement = triggerBtn;
	toastController.notify('Spinach added to your shopping list.', () => {}, 'Undo');
	assert.equal(toastActionLabel, 'Undo');
	nextRowBtn.focus();
	toastController.handleWindowFocusIn({ target: nextRowBtn });
	assert.equal(activeElement, nextRowBtn);

	handleWindowKeydown({
		key: 'Escape',
		preventDefault: () => {}
	});
	assert.equal(toast, '');
	assert.equal(toastUndo, null);
	assert.equal(activeElement, nextRowBtn);
	assert.equal(triggerBtn.focusCalls.length, 0);

	// 2. Escape while focus sits inside .toast closes .toast BEFORE inline edit and restores prior focus
	const shoppingEditBtn = makeControl('shopping-edit-garlic');
	editButtons.set('shop-garlic', shoppingEditBtn);
	const shoppingInput = makeControl('shopping-input-garlic');
	const toastUndoBtn = makeControl('toast-undo', { inToast: true });

	const garlic: ShoppingItem = {
		id: 'shop-garlic',
		name: 'Garlic',
		quantity: 2,
		unit: 'head',
		checked: false,
		sourceKey: 'manual'
	};
	page = 'shopping';
	shopping = [garlic];
	startEditingShoppingItem(garlic);
	shoppingInput.focus();
	toastController.notify('Parsley removed.', () => {}, 'Undo');

	toastUndoBtn.focus();
	assert.equal(activeElement, toastUndoBtn);

	let defaultPrevented = false;
	handleWindowKeydown({
		key: 'Escape',
		target: toastUndoBtn,
		preventDefault: () => {
			defaultPrevented = true;
		}
	});
	assert.equal(defaultPrevented, true);
	assert.equal(toast, '');
	assert.equal(editingShoppingId, 'shop-garlic');
	assert.equal(activeElement, shoppingInput);
	assert.equal(shoppingInput.focusCalls.at(-1)?.preventScroll, true);

	// Next Escape cancels the shopping inline edit and returns focus to shoppingEditBtn
	handleWindowKeydown({
		key: 'Escape',
		preventDefault: () => {}
	});
	assert.equal(editingShoppingId, '');
	assert.equal(activeElement, shoppingEditBtn);

	// 3. Disconnected and [inert] return targets are skipped safely
	const deletedRowBtn = makeControl('deleted-row', { isConnected: true });
	const toastDismissBtn = makeControl('toast-dismiss', { inToast: true });
	deletedRowBtn.focus();
	toastController.notify('Row deleted.');
	deletedRowBtn.isConnected = false;
	toastDismissBtn.focus();
	handleWindowKeydown({
		key: 'Escape',
		target: toastDismissBtn,
		preventDefault: () => {}
	});
	assert.equal(toast, '');
	assert.equal(deletedRowBtn.focusCalls.length, 1);

	const inertBackgroundBtn = makeControl('background-btn', { isConnected: true });
	inertBackgroundBtn.focus();
	toastController.notify('Saved before modal.');
	inertBackgroundBtn.inInertTree = true;
	modal = 'settings';
	toastDismissBtn.focus();
	handleWindowKeydown({
		key: 'Escape',
		target: toastDismissBtn,
		preventDefault: () => {}
	});
	assert.equal(toast, '');
	assert.equal(modal, 'settings');
	assert.equal(inertBackgroundBtn.focusCalls.length, 1);
	modal = '';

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

	const action = toastController.trackToastClearance(mockToastNode, 'Short toast.');
	assert.equal(docElementStyleProps.get('--toast-clearance'), '104px');

	// Simulate mobile 40dvh wrapped toast (e.g. 338px tall at 12px bottom offset)
	mockToastHeight = 338;
	computedToastBottom = '12px';
	assert.equal(resizeCallbacks.length, 1, 'Expected ResizeObserver callback');
	resizeCallbacks[0]!();
	assert.equal(docElementStyleProps.get('--toast-clearance'), '362px');

	action.destroy();
	assert.equal(resizeDisconnected, 1);
	assert.equal(docElementStyleProps.has('--toast-clearance'), false);
});

type HouseholdHarnessApi = {
	kitchen: AppState;
	user: User | null;
	modal: string;
	mobileNav: boolean;
	error: string;
	busy: boolean;
	householdBusy: boolean;
	readonly syncing: boolean;
	formSubmitted: boolean;
	stateEtag: string | null;
	apiKey: string;
	pendingAIContinuation: PendingAIContinuation | null;
	selected: Recipe | null;
	members: { id: string; name: string; email: string; role: string }[];
	householdInvites: { inviteId: string; expiresAt: number }[];
	canManageHousehold: boolean;
	memberToRemove: { id: string; name: string; email: string; role: string } | null;
	inviteCode: string;
	currentInviteId: string;
	joinCode: string;
	readonly toastMessage: string;
	setDialogFormEl: (value: unknown) => void;
	setKitchenSync: (value: unknown) => void;
	closeDialog: () => void;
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

const HOUSEHOLD_WORKFLOW_REACTIVE_SCRIPT = `
	import { tick } from 'svelte';
	import { createInitialState, createNewUserState } from '#lib/data.ts';
	import { focusFirstInvalid } from '#lib/form-validation.ts';
	import { sanitizeKitchenState } from '#lib/kitchen-export.ts';
	import {
		createHouseholdController,
		runIdentityResetWorkflow
	} from '#lib/client-workflows.ts';
	import { resolveClosedDialog } from '#lib/voice-capture.ts';

	let kitchen = $state(createNewUserState());
	let user = $state<any>(null);
	let modal = $state('');
	let mobileNav = $state(false);
	let error = $state('');
	let busy = $state(false);
	let householdBusy = $state(false);
	let syncing = $state(false);
	let formSubmitted = $state(false);
	let lastModal = '';
	$effect(() => {
		if (modal !== lastModal) {
			lastModal = modal;
			formSubmitted = false;
		}
	});
	let stateEtag: string | null = null;
	let apiKey = $state('');
	let pendingAIContinuation = $state<any>(null);
	let selected = $state<any>(null);
	let members = $state<any[]>([]);
	let householdInvites = $state<any[]>([]);
	let canManageHousehold = $state(false);
	let memberToRemove = $state<any>(null);
	let inviteCode = $state('');
	let currentInviteId = $state('');
	let joinCode = $state('');
	let toastMessage = $state('');
	let dialogFormEl: any;
	let kitchenSync: any;

	function notify(message: string) {
		toastMessage = message;
	}

	async function request(url: string, body?: unknown, method = body ? 'POST' : 'GET') {
		const response = await fetch(url, {
			method,
			headers: body ? { 'content-type': 'application/json' } : undefined,
			body: body ? JSON.stringify(body) : undefined
		});
		const data = await response.json();
		if (!response.ok) {
			throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), {
				status: response.status,
				...(typeof data?.code === 'string' ? { code: data.code } : {})
			});
		}
		if (url === '/api/state') stateEtag = data.state ? response.headers.get('etag') : null;
		return data;
	}

	function clearHouseholdViewState() {
		selected = null;
	}

	function resetIdentitySessionState() {
		runIdentityResetWorkflow({
			cancelScan: () => {},
			clearKitchenSyncContext: () => {
				kitchenSync?.clearContext();
			},
			clearVoiceSession: () => {},
			resetTransientInputs: () => {},
			clearResumeDialog: () => {},
			clearPendingAIState: () => {
				pendingAIContinuation = null;
			},
			clearAIConnectionState: () => {
				apiKey = '';
			},
			clearHouseholdViewState,
			resetPantryFilters: () => {}
		});
	}

	function adoptKitchen(state: any) {
		const sanitized = sanitizeKitchenState(state);
		if (user && kitchenSync) {
			const snapshotUser = $state.snapshot(user);
			kitchenSync.initialize(snapshotUser, sanitized, stateEtag || '');
		} else {
			kitchen = sanitized;
		}
	}

	async function flushKitchen() {
		if (user && kitchenSync) {
			const sanitized = sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen)));
			kitchenSync.stage(sanitized);
			await kitchenSync.sync();
			if (kitchenSync.snapshot()) {
				throw new Error(
					'Sync or back up your pending kitchen changes before switching accounts or households.'
				);
			}
		}
	}

	async function refreshAuth() {
		const data = await request('/api/auth');
		const previousUser = user;
		const nextUser = data.user ?? null;
		const changedIdentity =
			Boolean(previousUser) !== Boolean(nextUser) ||
			Boolean(
				previousUser &&
					nextUser &&
					(previousUser.id !== nextUser.id || previousUser.householdId !== nextUser.householdId)
			);
		if (changedIdentity) {
			resetIdentitySessionState();
			stateEtag = null;
			if (nextUser) kitchen = createNewUserState();
		}
		user = nextUser;
		let stateLoaded = false;
		if (changedIdentity) {
			if (user) {
				const snapshotUser = $state.snapshot(user);
				kitchenSync?.prepare(snapshotUser);
				try {
					const latest = await request('/api/state');
					adoptKitchen(latest.state || createNewUserState());
					stateLoaded = true;
				} catch (e) {
					kitchenSync?.failLoad((e as Error).message);
					throw e;
				}
			} else {
				kitchen = createInitialState();
			}
		}
		return { ...data, stateLoaded };
	}

	const controller = createHouseholdController({
		getUser: () => user,
		getModal: () => modal,
		setModal: (next) => {
			modal = next;
		},
		setMobileNav: (next) => {
			mobileNav = next;
		},
		openAuthentication: () => {
			mobileNav = false;
			modal = 'auth';
		},
		isBusy: () => busy,
		setBusy: (next) => {
			busy = next;
		},
		isHouseholdBusy: () => householdBusy,
		setHouseholdBusy: (next) => {
			householdBusy = next;
		},
		setSyncing: (next) => {
			syncing = next;
		},
		setError: (next) => {
			error = next;
		},
		setFormSubmitted: (next) => {
			formSubmitted = next;
		},
		setMembers: (next) => {
			members = next;
		},
		setHouseholdInvites: (next) => {
			householdInvites = next;
		},
		getCanManageHousehold: () => canManageHousehold,
		setCanManageHousehold: (next) => {
			canManageHousehold = next;
		},
		getMemberToRemove: () => memberToRemove,
		setMemberToRemove: (next) => {
			memberToRemove = next;
		},
		setInviteCode: (next) => {
			inviteCode = next;
		},
		getCurrentInviteId: () => currentInviteId,
		setCurrentInviteId: (next) => {
			currentInviteId = next;
		},
		getJoinCode: () => joinCode,
		setJoinCode: (next) => {
			joinCode = next;
		},
		fetchHousehold: () => request('/api/household'),
		createInviteRequest: () => request('/api/household', { action: 'createInvite' }),
		revokeInviteRequest: (inviteId) =>
			request('/api/household', { action: 'revokeInvite', inviteId }),
		removeMemberRequest: (memberId) =>
			request('/api/household', { action: 'removeMember', memberId }),
		joinRequest: ({ code, confirmReplace }) =>
			request('/api/household', {
				action: 'join',
				code,
				...(confirmReplace ? { confirmReplace: true } : {})
			}),
		leaveRequest: () => request('/api/household', { action: 'leave' }),
		cancelSaveTimer: () => {},
		flushKitchen,
		resetKitchenForHouseholdChange: () => {
			kitchenSync?.clearContext();
			pendingAIContinuation = null;
			apiKey = '';
			clearHouseholdViewState();
			stateEtag = null;
			kitchen = createNewUserState();
		},
		refreshAuth,
		fetchState: () => request('/api/state'),
		adoptState: (data: any) => adoptKitchen(data.state || createNewUserState()),
		afterUiChange: () => tick(),
		focusInvalidField: () => {
			focusFirstInvalid(dialogFormEl);
		},
		notify
	});

	function closeDialog() {
		if (modal === 'removeMember') memberToRemove = null;
		if (modal === 'household') controller.clearActiveInvite();
		if (modal) {
			modal = resolveClosedDialog(modal, '').modal;
		}
		formSubmitted = false;
		error = '';
	}

	(globalThis as any).__exposeHarness?.({
		get kitchen() { return kitchen; },
		set kitchen(value: any) { kitchen = value; },
		get user() { return user; },
		set user(value: any) { user = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get mobileNav() { return mobileNav; },
		set mobileNav(value: boolean) { mobileNav = value; },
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
		get apiKey() { return apiKey; },
		set apiKey(value: string) { apiKey = value; },
		get pendingAIContinuation() { return pendingAIContinuation; },
		set pendingAIContinuation(value: any) { pendingAIContinuation = value; },
		get selected() { return selected; },
		set selected(value: any) { selected = value; },
		get members() { return members; },
		set members(value: any[]) { members = value; },
		get householdInvites() { return householdInvites; },
		set householdInvites(value: any[]) { householdInvites = value; },
		get canManageHousehold() { return canManageHousehold; },
		set canManageHousehold(value: boolean) { canManageHousehold = value; },
		get memberToRemove() { return memberToRemove; },
		set memberToRemove(value: any) { memberToRemove = value; },
		get inviteCode() { return inviteCode; },
		set inviteCode(value: string) { inviteCode = value; },
		get currentInviteId() { return currentInviteId; },
		set currentInviteId(value: string) { currentInviteId = value; },
		get joinCode() { return joinCode; },
		set joinCode(value: string) { joinCode = value; },
		get toastMessage() { return toastMessage; },
		setDialogFormEl: (value: any) => { dialogFormEl = value; },
		setKitchenSync: (value: any) => { kitchenSync = value; },
		closeDialog,
		applyHouseholdRoster: controller.applyHouseholdRoster,
		refreshHousehold: controller.refreshHousehold,
		household: controller.household,
		invite: controller.invite,
		revokeInvite: controller.revokeInvite,
		askRemoveMember: controller.askRemoveMember,
		confirmRemoveMember: controller.confirmRemoveMember,
		openLeaveHousehold: controller.openLeaveHousehold,
		join: controller.join,
		leaveHousehold: controller.leaveHousehold
	});
`;

function createHouseholdTestHarness(options: {
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}) {
	return mountReactiveScript<HouseholdHarnessApi>(HOUSEHOLD_WORKFLOW_REACTIVE_SCRIPT, {
		filename: 'household-workflow-harness.svelte',
		fetch: options.fetchImpl as typeof fetch
	});
}

test('join and leaveHousehold consolidate transitions, 409 confirmation, pre-flight sync, and partial-failure modal recovery', async () => {
	const events: string[] = [];
	let currentAuthUser: User | null = { ...userA };
	let remoteKitchenState: AppState = createNewUserState();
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

	const harness = createHouseholdTestHarness({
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
		remoteKitchenState = { ...createNewUserState(), recipes: [sharedRecipe] };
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
		remoteKitchenState = { ...createNewUserState(), recipes: [personalRecipe] };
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

	const harness = createHouseholdTestHarness({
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

import assert from 'node:assert/strict';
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

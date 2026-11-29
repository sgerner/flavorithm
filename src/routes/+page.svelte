<script lang="ts">
	import { MAX_AI_PHOTO_INPUT_BYTES, prepareAIPhoto } from '#lib/cover-upload.ts';
	import {
		recipeCardCoverLoading,
		recipeImageError,
		recipePlaceholder
	} from '#lib/recipe-cover.ts';
	import { onMount, tick, untrack } from 'svelte';
	import type { PageData } from './$types';
	import { focusTrap } from '#lib/focus.ts';
	import {
		focusFirstInvalid,
		validateEmail,
		validateInviteCode,
		validatePantryInput,
		validatePassword,
		validateRegistrationName
	} from '#lib/form-validation.ts';
	import {
		backdropMotion,
		dialogMotion,
		fadeMotion,
		motionDuration,
		prefersReducedMotion,
		revealMotion
	} from '#lib/motion.ts';
	import {
		COOKED_HISTORY_PAGE_SIZE,
		calendarDayScrollLeft,
		dateKey,
		partitionMealsSinglePass
	} from '#lib/planner.ts';
	import { flip } from 'svelte/animate';
	import {
		ArrowRight,
		ArrowUpRight,
		Bookmark,
		CalendarDays,
		Camera,
		Carrot,
		Check,
		ChefHat,
		Clock,
		Download,
		Heart,
		LayoutGrid,
		Leaf,
		Mic,
		Plus,
		RefreshCw,
		Settings,
		Share2,
		ShoppingBasket,
		SlidersHorizontal,
		Sparkles,
		X
	} from '@lucide/svelte';
	import type { AppState, Meal, Recipe, User } from '#lib/types.ts';
	import { createInitialState, createNewUserState, defaultPreferences } from '#lib/data.ts';
	import {
		applyGenerateGuestFilters,
		captureGenerateGuestFilters,
		hasAIConnection,
		recordPendingAIContinuation,
		resolvePostSetupAction,
		runCancelScanWorkflow,
		runDismissAIContinuationWorkflow,
		runRestoreAIContinuationWorkflow,
		runScanPantryPhotoWorkflow,
		validateScanPhotoFile,
		type PendingAIContinuation
	} from '#lib/ai-continuation.ts';
	import { buildShoppingList, normalizeName, parseIngredientLines } from '#lib/domain.ts';
	import {
		addPantryItems,
		applyPantryDraft,
		backfillSampleData,
		deleteRecipe,
		expiryStatus,
		hasSampleData,
		movePurchasesToPantry,
		normalizeIngredientName,
		normalizeShoppingItem,
		recipeForEdit,
		recipeNeedsNutritionRefresh,
		restockDepletedPantryItems,
		revertShoppingItem,
		saveEditedRecipe as applyEditedRecipe,
		shopForScope,
		snapshotShoppingItem,
		unitInfo,
		type PantryDraft,
		type ShoppingItemDraft,
		type ShoppingItemSnapshot
	} from '#lib/kitchen-workflows.ts';
	import { rankPantryRecipes, rankRecipes } from '#lib/discovery.ts';
	import {
		createBlankRecipe,
		DEFAULT_RECIPE_FILTER,
		finalizeManualRecipe,
		hasActiveRecipeFilters,
		insertRecipes,
		MAX_RECIPES,
		resetRecipeFilterState
	} from '#lib/recipe-collection.ts';
	import { applyRecipeRating } from '#lib/recipe-detail.ts';
	import AuthModals from '#lib/components/AuthModals.svelte';
	import ButlerChat from '#lib/components/ButlerChat.svelte';
	import HouseholdModal from '#lib/components/HouseholdModal.svelte';
	import KitchenSidebar from '#lib/components/KitchenSidebar.svelte';
	import KitchenTopbar from '#lib/components/KitchenTopbar.svelte';
	import MealModals from '#lib/components/MealModals.svelte';
	import MealPlanner from '#lib/components/MealPlanner.svelte';
	import OnboardingModal from '#lib/components/OnboardingModal.svelte';
	import PantryAddModal from '#lib/components/PantryAddModal.svelte';
	import PantryExpiryToggles from '#lib/components/PantryExpiryToggles.svelte';
	import PantryView from '#lib/components/PantryView.svelte';
	import RecipeDetail from '#lib/components/RecipeDetail.svelte';
	import RecipeDiscoveryModals from '#lib/components/RecipeDiscoveryModals.svelte';
	import RecipeEditor from '#lib/components/RecipeEditor.svelte';
	import RecipeFilterToolbar from '#lib/components/RecipeFilterToolbar.svelte';
	import RecipeImport, {
		emptyImportSession,
		type ImportSession
	} from '#lib/components/RecipeImport.svelte';
	import ScanPhotoInput from '#lib/components/ScanPhotoInput.svelte';
	import ScanStatusBanner from '#lib/components/ScanStatusBanner.svelte';
	import SettingsModal from '#lib/components/SettingsModal.svelte';
	import SyncStatus from '#lib/components/SyncStatus.svelte';
	import { applyButlerCommands } from '#lib/butler.ts';
	import {
		BUTLER_HISTORY_LIMIT,
		pairButlerHistory,
		type ButlerChatResult
	} from '#lib/butler-chat.ts';
	import {
		appendDictatedText,
		isVoiceTargetActive,
		parseQuickShoppingItems,
		planVoiceRetry,
		planVoiceStart,
		resolveClosedDialog,
		VoiceCapture,
		type ResumeDialog,
		type VoiceState,
		type VoiceTarget
	} from '#lib/voice-capture.ts';
	import { voiceProviders, type VoiceProvider } from '#lib/voice-config.ts';
	import {
		CHATGPT_OAUTH_POLL_INTERVAL_MS,
		CHATGPT_OAUTH_TTL_MS,
		HOST_CONNECTION_ID,
		buildAIPayload,
		formatRetryWait,
		parseRetryAfter,
		reconcileModelPreferences,
		resolveConnectionModel,
		startConnectionPoll,
		type ConnectionModel,
		type ConnectionPollHandle,
		type ConnectionProvider
	} from '#lib/ai-connections.ts';
	import {
		applyOnboardingPreferences,
		entitledChatGPTAccountId,
		isFocusManagedByVoiceUi,
		reconcileChatGPTPreferences,
		runAddPlannedMealWorkflow,
		runChoosePickedRecipeWorkflow,
		runClearMealLeftoversWorkflow,
		runClearVoiceSessionWorkflow,
		runConcurrentModelCatalog,
		runConsumeLeftoverWorkflow,
		runDiscardVoiceRecordingWorkflow,
		runEscapeKeydownWorkflow,
		runHouseholdTransition,
		runIdentityResetWorkflow,
		runLocalAuthenticateWorkflow,
		runMarkMealCookedWorkflow,
		runOpenSettingsWorkflow,
		runReconnectWorkflow,
		runRemovePlannedMealWorkflow,
		runRemoveShoppingItemWorkflow,
		runSampleCleanupWorkflow,
		runSaveMealChangesWorkflow,
		runSignedInHydration
	} from '#lib/client-workflows.ts';
	import {
		clearGuestData,
		clearGuestKitchen,
		quarantineLegacyKitchen,
		sanitizeKitchenState
	} from '#lib/guest-storage.ts';
	import { downloadExportFile, runExportKitchenWorkflow } from '#lib/kitchen-export.ts';
	import { createKitchenSync } from '#lib/client-sync.ts';
	import type { SyncConflict } from '#lib/offline-sync.ts';
	import { isStandaloneRecipeUrl } from '#lib/recipe-scraper.ts';
	import {
		applyImportedRecipeSave,
		canAppendImportTranscript,
		cloneImportSession,
		isReviewingImportDraft,
		replaceImportSessionWithUrl
	} from '#lib/import-session.ts';
	type AuthMode = 'local' | 'oidc' | 'proxy' | 'invalid';
	let { data }: { data: PageData } = $props();
	let kitchen = $state<AppState>(createInitialState());
	let user = $state<User | null>(null);
	let ready = $state(false);
	let kitchenLoaded = $state(false);
	let runtimeAuthMode = $state<AuthMode | null>(null);
	let installationAuthMode = $derived(runtimeAuthMode ?? data.authMode);
	let managedAuth = $derived(installationAuthMode !== 'local');
	let authMetadataLoaded = $state(false);
	let guestPersistenceReady = $state(false);
	let runtimeLoginUrl = $state<string | null>(null);
	let runtimeLogoutUrl = $state<string | null>(null);
	let providerLoginUrl = $derived(authMetadataLoaded ? runtimeLoginUrl : data.loginUrl);
	let providerLogoutUrl = $derived(authMetadataLoaded ? runtimeLogoutUrl : data.logoutUrl);
	let online = $state(true);
	let syncReady = $state(false);
	let pendingSync = $state(false);
	let sendingSync = $state(false);
	let syncErrors = $state('');
	let conflicts = $state<SyncConflict[]>([]);
	let reviewedEtag = $state<string | null>(null);
	let kitchenSync: ReturnType<typeof createKitchenSync> | undefined;
	const PANTRY_FILTER = 'From my pantry';
	let page = $state('discover');
	let filter = $state(DEFAULT_RECIPE_FILTER);
	let priorityPantryIds = $state<string[]>([]);
	let query = $state('');
	let showHiddenRecipes = $state(false);
	let lastActivePill = $state<'filter' | 'hidden'>('filter');
	let activeRecipeFilters = $derived(hasActiveRecipeFilters({ filter, query, showHiddenRecipes }));
	function resetRecipeFilters() {
		const next = resetRecipeFilterState();
		lastActivePill = 'filter';
		priorityPantryIds = [];
		filter = next.filter;
		query = next.query;
		showHiddenRecipes = next.showHiddenRecipes;
	}
	let toast = $state('');
	let toastUndo = $state<(() => void) | null>(null);
	let toastActionLabel = $state('Undo');
	let toastVersion = 0;
	let exporting = $state(false);
	let busy = $state(false);
	let scanBusy = $state(false);
	let scanController: AbortController | undefined;
	let scanGeneration = 0;
	function cancelScan(silent = false) {
		runCancelScanWorkflow({
			silent,
			isScanBusy: () => scanBusy,
			hasStagedScanFile: () => Boolean(stagedScanFile),
			bumpGeneration: () => {
				scanGeneration++;
			},
			abortActiveScan: () => {
				scanController?.abort();
				scanController = undefined;
			},
			setScanBusy: (next) => {
				scanBusy = next;
			},
			clearStagedScanFile: () => {
				stagedScanFile = null;
			},
			clearImageInput: () => {
				if (imageInput) imageInput.value = '';
			},
			notify
		});
	}
	let mobileNav = $state(false);
	let modal = $state('');
	const dialogNames: Record<string, string> = {
		onboarding: 'Recipe preferences',
		import: 'Import recipe',
		pantry: 'Add pantry ingredients',
		auth: 'Sign in or create an account',
		generate: 'Generate recipes',
		settings: 'Settings',
		household: 'Your household',
		confirmJoin: 'Replace personal kitchen',
		removeMember: 'Remove household member',
		leave: 'Leave household',
		delete: 'Delete account',
		recover: 'Recover your account',
		reset: 'Reset password',
		deleteRecipe: 'Delete recipe',
		editMeal: 'Edit planned meal',
		cookMeal: 'Complete cooking',
		plan: 'Plan a meal',
		pickRecipe: 'Choose a recipe',
		taste: 'Recipe preferences',
		search: 'Find recipes online'
	};
	let quizTime = $state(45);
	let quizComplexity = $state('Easy');
	let quizCuisines = $state<string[]>([]);
	let quizDiet = $state('none');
	let quizAllergies = $state('');
	let dialogFormEl = $state<HTMLFormElement>();
	let formSubmitted = $state(false);
	let lastModal = '';
	$effect(() => {
		if (modal !== lastModal) {
			lastModal = modal;
			formSubmitted = false;
		}
	});
	const cuisineChoices = [
		'Mediterranean',
		'Italian',
		'Mexican',
		'Indian',
		'Japanese',
		'Thai',
		'Middle Eastern',
		'American'
	];
	function openOnboarding() {
		quizTime = kitchen.preferences.maxTime;
		quizComplexity = kitchen.preferences.complexity;
		quizCuisines = [...(kitchen.preferences.cuisines ?? [])];
		quizDiet = kitchen.preferences.diet;
		quizAllergies = kitchen.preferences.allergies;
		formSubmitted = false;
		modal = 'onboarding';
	}
	function openAuthentication() {
		if (installationAuthMode === 'oidc') {
			window.location.assign(providerLoginUrl ?? '/auth/login');
			return;
		}
		if (installationAuthMode === 'proxy') {
			window.location.reload();
			return;
		}
		if (installationAuthMode === 'invalid') {
			notify('Sign-in is unavailable because authentication is misconfigured.');
			return;
		}
		modal = 'auth';
	}
	function clearHouseholdViewState() {
		selected = null;
		selectedMealServings = undefined;
		selectedDetailTab = 'recipe';
		editingRecipe = null;
		editingRecipeMode = 'edit';
		recipeToDelete = null;
		resetMealDialogState();
		pantryDraft = null;
		editingShoppingId = '';
		editingShoppingDraft = null;
		shoppingFilter = 'all';
		cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
		pendingSyncEchoJson = null;
		unmodifiedSyncEchoJson = null;
	}
	function saveLastAccount(account: User) {
		if (managedAuth) return;
		try {
			localStorage.setItem('flavorithm-last-account', JSON.stringify(account));
		} catch {}
	}
	function resetIdentitySessionState() {
		runIdentityResetWorkflow({
			cancelScan,
			clearKitchenSyncContext: () => {
				kitchenSync?.clearContext();
			},
			clearVoiceSession: () => {
				clearVoiceSession();
			},
			resetTransientInputs: (emptySession) => {
				pantryInput = '';
				importSession = emptySession;
			},
			clearResumeDialog: () => {
				resumeDialog = '';
			},
			clearPendingAIState,
			clearAIConnectionState,
			clearHouseholdViewState,
			resetPantryFilters
		});
	}
	function clearHouseholdRosterState() {
		members = [];
		householdInvites = [];
		canManageHousehold = false;
		inviteCode = '';
		currentInviteId = '';
		joinCode = '';
	}
	function clearManagedIdentity() {
		resetIdentitySessionState();
		user = null;
		resetAccountForms(null);
		kitchen = createInitialState();
		cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
		kitchenLoaded = false;
		showStarter = false;
		stateEtag = null;
		localStorage.removeItem('flavorithm-last-account');
		clearGuestData(localStorage);
		quarantineLegacyKitchen(localStorage);
		clearHouseholdRosterState();
	}
	function renewManagedSession(error: unknown) {
		if (!navigator.onLine || (error as { status?: number })?.status !== 401) return;
		if (installationAuthMode === 'oidc') window.location.assign('/auth/login');
		else if (installationAuthMode === 'proxy') window.location.reload();
	}
	function updateAuthMetadata(data: Record<string, unknown>) {
		if (
			data.authMode === 'local' ||
			data.authMode === 'oidc' ||
			data.authMode === 'proxy' ||
			data.authMode === 'invalid'
		) {
			runtimeAuthMode = data.authMode;
		}
		runtimeLoginUrl = typeof data.loginUrl === 'string' ? data.loginUrl : null;
		runtimeLogoutUrl = typeof data.logoutUrl === 'string' ? data.logoutUrl : null;
		authMetadataLoaded = 'loginUrl' in data && 'logoutUrl' in data;
	}
	function dismissOnboarding() {
		if (!kitchen.preferences.onboardingStatus) kitchen.preferences.onboardingStatus = 'skipped';
		completePostSetupSurface();
	}
	function finishOnboarding(event: SubmitEvent) {
		event.preventDefault();
		applyOnboardingPreferences(kitchen.preferences, {
			maxTime: quizTime,
			complexity: quizComplexity,
			cuisines: quizCuisines,
			diet: quizDiet,
			allergies: quizAllergies
		});
		completePostSetupSurface();
		notify('Preferences saved.');
	}

	let selected = $state<Recipe | null>(null);
	let selectedDetailTab = $state<'recipe' | 'nutrition'>('recipe');
	let editingRecipe = $state<Recipe | null>(null);
	let editingRecipeMode = $state<'create' | 'edit'>('edit');
	let recipeToDelete = $state<Recipe | null>(null);
	let pantryInput = $state('');
	let authMode = $state('register');
	let name = $state('');
	let email = $state('');
	let password = $state('');
	let error = $state('');
	let apiKey = $state('');
	let voiceProvider = $state<VoiceProvider>('auto');
	let voiceModel = $state('');
	let voiceApiKey = $state('');
	let localVoiceAvailable = $state(false);
	let voiceState = $state<VoiceState>('idle');
	let voiceStarting = $state(false);
	let voiceRetained = $state(false);
	let voiceError = $state('');
	let voiceBusy = $derived(voiceStarting || voiceState !== 'idle');
	let voiceTarget = $state<VoiceTarget | ''>('');
	let shoppingVoiceInput = $state(false);
	let shoppingMicButton = $state<HTMLButtonElement>();
	let voiceSessionEl = $state<HTMLDivElement>();
	let voiceStopButton = $state<HTMLButtonElement>();
	let voiceCancelButton = $state<HTMLButtonElement>();
	let voiceRetryButton = $state<HTMLButtonElement>();
	let voiceReturnFocus: HTMLElement | null = null;
	let voiceCapture: VoiceCapture | undefined;
	let activeVoiceImportSession: ImportSession | undefined;
	let voiceOwner = $derived(user?.id ?? '');
	$effect(() => {
		const owner = voiceOwner;
		if (typeof window === 'undefined') return;
		untrack(() => {
			clearVoiceSession(false);
			shoppingVoiceInput = false;
			voiceApiKey = '';
			voiceProvider = 'auto';
			voiceModel = '';
			localVoiceAvailable = false;
		});
		if (owner) {
			try {
				const saved = JSON.parse(localStorage.getItem(`flavorithm-voice:${owner}`) || '{}');
				const spec = voiceProviders.find((item) => item.id === saved.provider);
				if (spec) {
					voiceProvider = spec.id;
					voiceModel =
						'models' in spec
							? (spec.models as readonly string[]).includes(saved.model)
								? saved.model
								: spec.models[0]
							: '';
				}
			} catch {}
			fetch('/api/voice')
				.then((r) => (r.ok ? r.json() : null))
				.then((data) => {
					if (user?.id === owner) localVoiceAvailable = Boolean(data?.localAvailable);
				})
				.catch(() => {});
		}
		return () => untrack(() => clearVoiceSession(false));
	});
	type AccountCapabilities = { emailDelivery: boolean; recipeSearch: boolean };
	let capabilities = $state<AccountCapabilities>({ emailDelivery: false, recipeSearch: false });
	let verificationBusy = $state(false);
	let profileName = $state('');
	let profileEmail = $state('');
	let profileCurrentPassword = $state('');
	let profileBusy = $state(false);
	let profileError = $state('');
	let profileSubmitted = $state(false);
	let profileFormEl = $state<HTMLFormElement | undefined>();
	let currentPassword = $state('');
	let newPassword = $state('');
	let confirmNewPassword = $state('');
	let passwordBusy = $state(false);
	let passwordError = $state('');
	let passwordSubmitted = $state(false);
	let passwordFormEl = $state<HTMLFormElement | undefined>();
	let lastProfileUserKey = '';
	$effect(() => {
		const nextKey = user ? `${user.id}:${user.name}:${user.email}` : '';
		if (nextKey !== lastProfileUserKey) {
			lastProfileUserKey = nextKey;
			profileName = user?.name ?? '';
			profileEmail = user?.email ?? '';
			profileCurrentPassword = '';
			profileError = '';
			profileSubmitted = false;
		}
	});
	function resetAccountForms(account: User | null = user) {
		profileName = account?.name ?? '';
		profileEmail = account?.email ?? '';
		profileCurrentPassword = '';
		profileError = '';
		profileSubmitted = false;
		currentPassword = '';
		newPassword = '';
		confirmNewPassword = '';
		passwordError = '';
		passwordSubmitted = false;
	}
	type ChatGPTAccount = {
		id: string;
		label: string;
		email?: string;
		subject?: string;
		planEnabled: boolean;
		connected: boolean;
		updatedAt?: number;
	};
	let chatGPT = $state<{
		hostAdmin?: boolean;
		host?: { model: string } | null;
		configured: boolean;
		mode: string;
		safeReason?: string;
		accounts: ChatGPTAccount[];
	}>({ configured: false, mode: 'unavailable', accounts: [] });
	let connectionBusy = $state(false);
	let connectionActive = $state(false);
	let chatGPTAuthorizationUrl = $state('');
	let chatGPTDevice = $state<{
		loginId: string;
		userCode: string;
		verificationUrl: string;
		expiresAt: number;
		interval: number;
	} | null>(null);
	let connectionPoll: ConnectionPollHandle | undefined;
	let connectionPopup: Window | null = null;
	let connectionAttempt = 0;
	let personalChatGPTAccounts = $derived(
		chatGPT.accounts.filter((a) => a.id !== HOST_CONNECTION_ID)
	);
	let activeChatGPTAccount = $derived(
		personalChatGPTAccounts.find((a) => a.id === kitchen.preferences.chatgptAccountId)
	);
	let usingHostAI = $derived(Boolean(chatGPT.host && !kitchen.preferences.usePersonalAI));
	$effect(() => {
		if (modal !== 'settings' && (connectionActive || chatGPTDevice || chatGPTAuthorizationUrl)) {
			void cancelChatGPTDevice();
		}
	});

	let providers = $state<ConnectionProvider[]>([]);
	let accountModels = $state<ConnectionModel[]>([]);
	let catalogLoading = $state(false);
	let catalogError = $state('');
	let catalogVersion = 0;
	let catalogPromise: Promise<void> | null = null;
	let connectionModel = $derived(
		resolveConnectionModel(kitchen.preferences, providers, accountModels)
	);
	let aiController: AbortController | undefined;
	let prompt = $state('');
	let importSession = $state<ImportSession>(emptyImportSession());
	let pendingAIContinuation = $state<PendingAIContinuation | null>(null);
	let stagedScanFile = $state<File | null>(null);
	let resumeDialog = $state<ResumeDialog>('');
	let searchResults = $state<{ title: string; url: string; description: string }[]>([]);
	type HouseholdMember = { id: string; name: string; email: string; role: string };
	type HouseholdInvite = { inviteId: string; expiresAt: number };
	let members = $state<HouseholdMember[]>([]);
	let householdInvites = $state<HouseholdInvite[]>([]);
	let canManageHousehold = $state(false);
	let householdBusy = $state(false);
	let memberToRemove = $state<HouseholdMember | null>(null);
	let inviteCode = $state('');
	let currentInviteId = $state('');
	let joinCode = $state('');
	let weekOffset = $state(0);
	let calendarGrid = $state<HTMLDivElement | undefined>();
	let previousPage = '';
	let pendingPlannerScrollDate = '';
	let calendarScrollToken = 0;
	let cookedHistoryLimit = $state(COOKED_HISTORY_PAGE_SIZE);
	let mealDate = $state('');
	let mealSlot = $state('Dinner');
	let plannedServings = $state<number | null>(2);
	let pickingForSlot = $state(false);
	let editingMealId = $state('');
	let cookingMealId = $state('');
	let deductPantry = $state(false);
	let leftoverServings = $state<number | null>(0);
	let pantryFilter = $state('all');
	let pantryQuery = $state('');
	let pantryCategory = $state('all');
	let pantryDraft = $state<PantryDraft | null>(null);
	let shoppingFilter = $state<'all' | 'unpurchased'>('all');
	let shoppingText = $state('');
	let editingShoppingId = $state('');
	let editingShoppingDraft = $state<(ShoppingItemDraft & { id: string }) | null>(null);
	let editingShoppingSnapshot = $state<ShoppingItemSnapshot | null>(null);
	let deletePassword = $state('');
	let resetToken = $state('');
	let showStarter = $state(true);
	let imageInput = $state<HTMLInputElement | undefined>();
	let deferredInstall = $state<any>(null);
	async function refreshAuth() {
		const data = await request('/api/auth');
		const previousMode = installationAuthMode;
		const previousUser = user;
		updateAuthMetadata(data);
		capabilities = {
			emailDelivery: Boolean(data.capabilities?.emailDelivery),
			recipeSearch: Boolean(data.capabilities?.recipeSearch)
		};
		const nextUser: User | null = data.user ?? null;
		const modeChanged = previousMode !== installationAuthMode;
		const changedIdentity =
			Boolean(previousUser) !== Boolean(nextUser) ||
			Boolean(
				previousUser &&
				nextUser &&
				(previousUser.id !== nextUser.id || previousUser.householdId !== nextUser.householdId)
			) ||
			Boolean(modeChanged && managedAuth && nextUser);
		if (modeChanged && managedAuth) clearManagedIdentity();
		if (changedIdentity) {
			resetIdentitySessionState();
			stateEtag = null;
			if (nextUser) kitchen = createNewUserState();
		}
		user = nextUser;
		if (managedAuth && !user) {
			clearManagedIdentity();
			renewManagedSession({ status: 401 });
		}
		let stateLoaded = false;
		if (changedIdentity) {
			if (user) {
				const snapshotUser = $state.snapshot(user);
				showStarter = false;
				kitchenSync?.prepare(snapshotUser);
				kitchenLoaded = true;
				saveLastAccount(snapshotUser);
				try {
					const latest = await request('/api/state');
					adoptKitchen(latest.state || createNewUserState());
					kitchenLoaded = true;
					stateLoaded = true;
					if (online && kitchenSync?.snapshot()) await retrySync();
				} catch (e) {
					kitchenSync?.failLoad((e as Error).message);
					throw e;
				}
			} else if (managedAuth) {
				clearManagedIdentity();
			} else {
				kitchen = createInitialState();
				localStorage.removeItem('flavorithm-last-account');
				kitchenLoaded = true;
			}
		} else if (user && !syncReady) {
			const snapshotUser = $state.snapshot(user);
			showStarter = false;
			kitchenSync?.prepare(snapshotUser);
			kitchenLoaded = true;
			saveLastAccount(snapshotUser);
			try {
				const latest = await request('/api/state');
				adoptKitchen(latest.state || createNewUserState());
				kitchenLoaded = true;
				stateLoaded = true;
				if (online && kitchenSync?.snapshot()) await retrySync();
			} catch (e) {
				kitchenSync?.failLoad((e as Error).message);
				throw e;
			}
		}
		return { ...data, stateLoaded };
	}
	const nav = [
		{ id: 'discover', name: 'Discover', icon: LayoutGrid },
		{ id: 'pantry', name: 'My pantry', icon: Carrot },
		{ id: 'planner', name: 'Meal planner', icon: CalendarDays },
		{ id: 'shopping', name: 'Shopping list', icon: ShoppingBasket },
		{ id: 'saved', name: 'Recipe collection', icon: Heart }
	];
	const themes = [
		'catppuccin',
		'cerberus',
		'concord',
		'crimson',
		'dracula',
		'fennec',
		'hamlindigo',
		'legacy',
		'mint',
		'modern',
		'mona',
		'nosh',
		'nouveau',
		'pine',
		'reign',
		'rocket',
		'rose',
		'rosepine',
		'sahara',
		'seafoam',
		'terminus',
		'vintage',
		'vox',
		'wintry'
	];
	let activePriorityPantry = $derived(
		priorityPantryIds.length
			? kitchen.pantry.filter(
					(item) =>
						priorityPantryIds.includes(item.id) &&
						Number.isFinite(item.quantity) &&
						item.quantity > 0 &&
						expiryStatus(item.expires) !== 'expired' &&
						!(Boolean(item.expires?.trim()) && expiryStatus(item.expires) === 'unknown')
				)
			: []
	);
	let recipes = $derived.by(() => {
		const matches = kitchen.recipes.filter(
			(r) =>
				(page !== 'saved' || r.saved) &&
				(showHiddenRecipes || !r.hidden) &&
				(!query ||
					`${r.title} ${r.cuisine} ${r.tags.join(' ')}`
						.toLowerCase()
						.includes(query.toLowerCase())) &&
				(filter !== 'Quick & easy' || r.time <= 30) &&
				(filter !== 'Plant-powered' || r.tags.some((t) => /vegetarian|vegan|plant/i.test(t))) &&
				(filter !== 'Comfort food' || r.tags.some((t) => /comfort/i.test(t))) &&
				(filter !== 'High protein' || (!r.nutritionStale && r.nutrition.protein >= 25))
		);
		if (filter === PANTRY_FILTER) {
			return rankPantryRecipes(
				matches,
				kitchen.pantry,
				kitchen.preferences,
				activePriorityPantry.length ? activePriorityPantry : undefined
			);
		}
		return filter === 'For you'
			? rankRecipes(matches, kitchen.pantry, kitchen.preferences)
			: matches.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
	});
	$effect(() => {
		if (pantryDraft && !kitchen.pantry.some((item) => item.id === pantryDraft?.id)) {
			pantryDraft = null;
		}
	});
	async function cancelPantryEdit() {
		const editedId = pantryDraft?.id;
		pantryDraft = null;
		if (editedId) {
			await tick();
			document
				.querySelector<HTMLButtonElement>(`[data-pantry-edit="${CSS.escape(editedId)}"]`)
				?.focus();
		}
	}
	function resetPantryFilters() {
		pantryQuery = '';
		pantryCategory = 'all';
		pantryFilter = 'all';
	}
	let availablePantryNames = $derived(
		new Set(
			kitchen.pantry
				.filter(
					(item) =>
						Number.isFinite(item.quantity) &&
						item.quantity > 0 &&
						expiryStatus(item.expires) !== 'expired' &&
						!(Boolean(item.expires?.trim()) && expiryStatus(item.expires) === 'unknown')
				)
				.map((item) => normalizeName(item.name))
				.filter(Boolean)
		)
	);
	let checkedCount = $derived(kitchen.shopping.filter((item) => item.checked).length);
	let visibleShopping = $derived(
		shoppingFilter === 'unpurchased'
			? kitchen.shopping.filter((item) => !item.checked)
			: kitchen.shopping
	);
	let recipesById = $derived(new Map(kitchen.recipes.map((recipe) => [recipe.id, recipe])));
	let plannerMeals = $derived(partitionMealsSinglePass(kitchen.meals));
	let hasSampleRecords = $derived(
		page === 'planner' ? hasSampleData(kitchen, plannerMeals.hasSampleMeal) : hasSampleData(kitchen)
	);
	function notify(message: string, undo?: () => void, actionLabel = 'Undo') {
		toast = message;
		const owner = `${user?.id ?? 'guest'}:${user?.householdId ?? ''}`;
		toastActionLabel = undo ? actionLabel : 'Undo';
		toastUndo = undo
			? () => {
					toastUndo = null;
					toastActionLabel = 'Undo';
					toast = '';
					if (owner === `${user?.id ?? 'guest'}:${user?.householdId ?? ''}`) undo();
				}
			: null;
		const version = ++toastVersion;
		setTimeout(
			() => {
				if (toastVersion === version) {
					toast = '';
					toastUndo = null;
					toastActionLabel = 'Undo';
				}
			},
			undo ? 10000 : 4200
		);
	}
	function applyShoppingEdit(item: AppState['shopping'][number]) {
		normalizeShoppingItem(item, editingShoppingDraft?.id === item.id ? editingShoppingDraft : null);
	}
	function clearEditingShoppingState() {
		editingShoppingId = '';
		editingShoppingDraft = null;
		editingShoppingSnapshot = null;
	}
	function pruneEditingShoppingState() {
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
	}
	async function startEditingShoppingItem(item: AppState['shopping'][number]) {
		if (editingShoppingId && editingShoppingId !== item.id) {
			const active = kitchen.shopping.find((entry) => entry.id === editingShoppingId);
			if (active) applyShoppingEdit(active);
		}
		editingShoppingSnapshot = snapshotShoppingItem(item);
		editingShoppingId = item.id;
		editingShoppingDraft = {
			id: item.id,
			name: item.name,
			quantity: item.quantity,
			unit: item.unit
		};
		await tick();
		document
			.querySelector<HTMLInputElement>(`[data-shopping-name="${CSS.escape(item.id)}"]`)
			?.focus();
	}
	async function finishEditingShoppingItem(item: AppState['shopping'][number]) {
		const id = item.id;
		applyShoppingEdit(item);
		clearEditingShoppingState();
		await tick();
		document.querySelector<HTMLButtonElement>(`[data-shopping-edit="${CSS.escape(id)}"]`)?.focus();
	}
	async function cancelEditingShoppingItem() {
		const id = editingShoppingId;
		if (!id) return;
		const active = kitchen.shopping.find((entry) => entry.id === id);
		if (active && editingShoppingSnapshot) revertShoppingItem(active, editingShoppingSnapshot);
		clearEditingShoppingState();
		await tick();
		document.querySelector<HTMLButtonElement>(`[data-shopping-edit="${CSS.escape(id)}"]`)?.focus();
	}
	function removeShoppingItem(item: AppState['shopping'][number]) {
		runRemoveShoppingItemWorkflow({
			item: $state.snapshot(item),
			getKitchen: () => kitchen,
			setShopping: (next) => {
				kitchen.shopping = next;
			},
			getEditingShoppingId: () => editingShoppingId,
			clearEditingShoppingState,
			notify
		});
	}
	function consumeLeftoverServing(meal: Meal) {
		runConsumeLeftoverWorkflow({
			meal,
			findMeal: (mealId) => kitchen.meals.find((entry) => entry.id === mealId),
			notify
		});
	}
	function clearMealLeftovers(meal: Meal) {
		runClearMealLeftoversWorkflow({
			meal,
			findMeal: (mealId) => kitchen.meals.find((entry) => entry.id === mealId),
			notify
		});
	}
	function removePlannedMeal(meal: Meal) {
		runRemovePlannedMealWorkflow({
			meal: $state.snapshot(meal),
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				kitchen = next;
			},
			pruneEditingShoppingState,
			notify
		});
	}
	async function request(url: string, body?: unknown, method = 'POST', signal?: AbortSignal) {
		const headers: Record<string, string> =
			body === undefined ? {} : { 'Content-Type': 'application/json' };
		if (url === '/api/state' && method === 'PUT') {
			if (stateEtag) headers['If-Match'] = stateEtag;
			else headers['If-None-Match'] = '*';
		}
		const response = await fetch(url, {
			signal,
			method: body === undefined ? 'GET' : method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		if (managedAuth && response.redirected) {
			clearManagedIdentity();
			renewManagedSession({ status: 401 });
			throw new Error('Your organization session needs to be renewed.');
		}
		let data: any;
		try {
			data = await response.json();
		} catch (error) {
			if (managedAuth && (response.status === 401 || response.status === 403)) {
				clearManagedIdentity();
				renewManagedSession({ status: 401 });
			}
			throw error;
		}
		if (!response.ok) {
			if (
				response.status === 401 &&
				managedAuth &&
				(data?.code === 'session_expired' || data?.error === 'Authentication required')
			) {
				clearManagedIdentity();
				renewManagedSession({ status: 401 });
			}
			if (response.status === 412 || response.status === 428) {
				clearTimeout(saveTimer);
				void reconnectKitchen();
				notify('Your household changed in another tab. Checking for updates.');
			}
			const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
			let message = data.error || 'Something went wrong. Please try again.';
			if (
				response.status === 429 &&
				retryAfter &&
				!/\b\d+\s+(?:second|minute|hour)/i.test(message)
			) {
				message = `${message.replace(/\s*$/, '')} Try again in ${formatRetryWait(retryAfter)}.`;
			}
			throw Object.assign(new Error(message), {
				status: response.status,
				...(typeof data?.code === 'string' ? { code: data.code } : {}),
				...(retryAfter !== undefined ? { retryAfter } : {})
			});
		}
		if (url === '/api/state') stateEtag = data.state ? response.headers.get('etag') : null;
		return data;
	}

	let syncing = $state(false);
	$effect(() => {
		page;
		if (ready) window.scrollTo({ top: 0, behavior: 'instant' });
	});
	$effect(() => {
		const currentPage = page;
		const enteringPlanner = currentPage === 'planner' && previousPage !== 'planner';
		previousPage = currentPage;
		if (!enteringPlanner) return;
		if (pendingPlannerScrollDate) {
			pendingPlannerScrollDate = '';
			return;
		}
		if (untrack(() => weekOffset === 0)) {
			void scrollCalendarToDate(dateKey(new Date()), true);
		}
	});
	let stateEtag: string | null = null;
	let pendingSyncEchoJson: string | null = null;
	let unmodifiedSyncEchoJson: string | null = null;
	let writeChain = Promise.resolve();
	let saveTimer: ReturnType<typeof setTimeout>;
	$effect(() => {
		const rawSnapshot = JSON.stringify(kitchen);
		if (!ready) return;
		document.documentElement.dataset.theme = kitchen.preferences.theme;
		document.documentElement.classList.toggle('dark', kitchen.preferences.dark);
		if (managedAuth && (!user || !kitchenLoaded)) return;
		const sanitized = sanitizeKitchenState(JSON.parse(rawSnapshot));
		const sanitizedJson = JSON.stringify(sanitized);
		const isSyncEcho = pendingSyncEchoJson !== null && sanitizedJson === pendingSyncEchoJson;
		pendingSyncEchoJson = null;
		if (!isSyncEcho) unmodifiedSyncEchoJson = null;
		if (!managedAuth && !user && guestPersistenceReady) {
			try {
				localStorage.setItem('flavorithm-guest-kitchen', JSON.stringify(sanitized));
			} catch {
				notify(
					'Device storage is full. Export your kitchen before leaving.',
					() => {
						void exportKitchen();
					},
					'Export now'
				);
			}
		}
		if (user) kitchenSync?.stage(sanitized, isSyncEcho ? { echo: true } : undefined);
		clearTimeout(saveTimer);
		if (user && pendingSync && !syncing && !syncErrors && online)
			saveTimer = setTimeout(() => {
				void retrySync();
			}, 500);
	});
	function safeBrowserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
		try {
			return typeof window !== 'undefined' ? window[kind] : (globalThis[kind] ?? null);
		} catch {
			return null;
		}
	}
	function createMemoryStorageFallback(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
		const entries = new Map<string, string>();
		return {
			getItem: (key) => entries.get(key) ?? null,
			setItem: (key, value) => {
				entries.set(key, String(value));
			},
			removeItem: (key) => {
				entries.delete(key);
			}
		};
	}
	onMount(() => {
		online = navigator.onLine;
		kitchenSync = createKitchenSync({
			storage: safeBrowserStorage('localStorage') ?? createMemoryStorageFallback(),
			sessionStorage: safeBrowserStorage('sessionStorage'),
			getUser: () => user,
			getState: () => sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))),
			setState: (state) => {
				const sanitized = sanitizeKitchenState(state);
				const serialized = JSON.stringify(sanitized);
				pendingSyncEchoJson = serialized;
				unmodifiedSyncEchoJson = serialized;
				kitchen = sanitized;
			},
			onStatus: (status) => {
				syncReady = status.ready;
				pendingSync = status.pending;
				sendingSync = status.syncing;
				conflicts = status.conflicts;
				reviewedEtag = status.reviewedEtag;
				syncErrors = status.error;
			},
			transport: (owner) => ({
				identity: { userId: owner.id, householdId: owner.householdId },
				get: async () => {
					const response = await fetch('/api/state');
					const data = await response.json();
					if (!response.ok)
						throw Object.assign(new Error(data.error || 'Could not load your kitchen.'), {
							status: response.status
						});
					return {
						state: data.state || createNewUserState(),
						etag: response.headers.get('etag') || '',
						userId: data.userId,
						householdId: data.householdId
					};
				},
				put: async (state, etag) => {
					const response = await fetch('/api/state', {
						method: 'PUT',
						headers: {
							'Content-Type': 'application/json',
							...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' })
						},
						body: JSON.stringify({
							state,
							expectedUserId: owner.id,
							expectedHouseholdId: owner.householdId
						})
					});
					const data = await response.json();
					if (!response.ok)
						throw Object.assign(new Error(data.error || 'Could not sync your kitchen.'), {
							status: response.status
						});
					return { state: data.state, etag: response.headers.get('etag') || '' };
				}
			})
		});
		if (managedAuth) {
			localStorage.removeItem('flavorithm-last-account');
			clearGuestData(localStorage);
			quarantineLegacyKitchen(localStorage);
			kitchen = createInitialState();
			showStarter = false;
		} else {
			const started = localStorage.getItem('flavorithm-started') === 'yes';
			try {
				// The legacy key could contain a signed-in household. Preserve it separately without loading it.
				quarantineLegacyKitchen(localStorage);
				const local = localStorage.getItem('flavorithm-guest-kitchen');
				if (local) {
					const sanitized = sanitizeKitchenState(JSON.parse(local));
					const loaded = started ? sanitized : backfillSampleData(sanitized);
					if (!themes.includes(loaded.preferences.theme)) loaded.preferences.theme = 'nosh';
					kitchen = loaded;
				}
			} catch {}
			showStarter = !started;
			kitchenLoaded = true;
		}
		ready = true;
		const pageUrl = new URL(window.location.href);
		const returnFromChatGPT = pageUrl.searchParams.has('chatgpt');
		const reset = pageUrl.searchParams.get('reset');
		const verificationToken = pageUrl.searchParams.get('verify');
		if (returnFromChatGPT) {
			modal = 'settings';
		}
		if (reset && !managedAuth) {
			resetToken = reset;
			modal = 'reset';
		}
		if (returnFromChatGPT || reset || verificationToken) {
			pageUrl.searchParams.delete('chatgpt');
			pageUrl.searchParams.delete('reset');
			pageUrl.searchParams.delete('verify');
			window.history.replaceState({}, '', `${pageUrl.pathname}${pageUrl.search}${pageUrl.hash}`);
		}
		request('/api/auth')
			.then(async (data) => {
				updateAuthMetadata(data);
				if (managedAuth) {
					localStorage.removeItem('flavorithm-last-account');
					clearGuestData(localStorage);
					quarantineLegacyKitchen(localStorage);
					kitchen = createInitialState();
					kitchenLoaded = false;
					showStarter = false;
				}
				capabilities = {
					emailDelivery: Boolean(data.capabilities?.emailDelivery),
					recipeSearch: Boolean(data.capabilities?.recipeSearch)
				};
				syncing = true;
				const nextUser: User | null = data.user ?? null;
				if (!nextUser) {
					user = null;
					kitchenSync?.clearContext();
					localStorage.removeItem('flavorithm-last-account');
					if (managedAuth) {
						clearManagedIdentity();
						renewManagedSession({ status: 401 });
					}
					syncing = false;
				} else {
					clearHouseholdViewState();
					kitchen = createNewUserState();
					user = nextUser;
					showStarter = false;
					kitchenSync?.prepare(nextUser);
					kitchenLoaded = true;
					saveLastAccount(nextUser);
					const owner = nextUser.id;
					const attempt = connectionAttempt;
					try {
						await runSignedInHydration({
							returnFromChatGPT,
							fetchState: () => request('/api/state'),
							fetchConnections: () => request('/api/connections/chatgpt'),
							adoptState: (saved) => {
								adoptKitchen(saved.state || createNewUserState());
								kitchenLoaded = true;
								showStarter = false;
								syncing = false;
							},
							openSettings: async () => {
								if (online && kitchenSync?.snapshot()) await retrySync();
								await openSettings();
							},
							onConnections: (result) => {
								if (attempt !== connectionAttempt || user?.id !== owner) return;
								chatGPT = result;
								reconcileChatGPTPreferences(kitchen.preferences, chatGPT);
							},
							onConnectionsError: () => {
								if (attempt !== connectionAttempt || user?.id !== owner) return;
								notify('Your ChatGPT connection could not be checked. Open Settings to reconnect.');
							}
						});
						if (!returnFromChatGPT && online && kitchenSync?.snapshot()) {
							await retrySync();
						}
						if (!returnFromChatGPT && attempt === connectionAttempt && user?.id === owner) {
							void loadModelCatalog();
						}
					} catch (stateError) {
						syncing = false;
						kitchenSync?.failLoad((stateError as Error).message);
						if (managedAuth) renewManagedSession(stateError);
						notify(
							'Could not load your kitchen. New edits will stay on this device until sync succeeds.'
						);
					}
				}
				if (verificationToken && !managedAuth) {
					try {
						const verified = await request('/api/auth', {
							action: 'verifyEmail',
							token: verificationToken
						});
						const refreshed = await refreshAuth();
						notify(
							refreshed.user?.id === verified.user?.id && refreshed.user?.emailVerified
								? 'Your email is verified.'
								: 'Email verified. Sign in to access that account.'
						);
					} catch {
						notify('That verification link is invalid or expired. Sign in and request a new one.');
					}
				}
			})
			.catch((error) => {
				if (managedAuth) {
					clearManagedIdentity();
					renewManagedSession(error);
				} else {
					try {
						const cached = JSON.parse(localStorage.getItem('flavorithm-last-account') || 'null');
						if (cached?.id && cached?.householdId) {
							clearHouseholdViewState();
							kitchen = createNewUserState();
							user = cached;
							showStarter = false;
							kitchenLoaded = true;
							kitchenSync?.restore(cached);
							if (online) kitchenSync?.failLoad((error as Error).message);
						}
					} catch {}
				}
				syncing = false;
				notify(
					managedAuth
						? 'Your organization session could not be confirmed. Reconnect to continue.'
						: 'Working locally. Pending edits will retry when you reconnect.'
				);
			})
			.finally(() => {
				guestPersistenceReady = true;
			});
		if ('serviceWorker' in navigator)
			navigator.serviceWorker.register('/service-worker.js').catch(() => {
				/* Offline installation is retried on the next visit. */
			});
		const install = (e: Event) => {
			e.preventDefault();
			deferredInstall = e;
		};
		const connectionChanged = () => {
			online = navigator.onLine;
			if (online) void reconnectKitchen();
			else if (managedAuth) clearManagedIdentity();
		};
		const releaseSyncLease = () => {
			kitchenSync?.releaseLease();
		};
		const refreshSyncLease = () => {
			if (document.visibilityState === 'visible') kitchenSync?.refreshLease();
		};
		const restoreSyncLease = () => {
			kitchenSync?.refreshLease();
		};
		const leaseRefreshTimer = window.setInterval(() => {
			kitchenSync?.refreshLease();
		}, 30_000);
		window.addEventListener('online', connectionChanged);
		window.addEventListener('offline', connectionChanged);
		window.addEventListener('beforeinstallprompt', install);
		window.addEventListener('pagehide', releaseSyncLease);
		window.addEventListener('pageshow', restoreSyncLease);
		document.addEventListener('visibilitychange', refreshSyncLease);
		return () => {
			window.removeEventListener('beforeinstallprompt', install);
			window.removeEventListener('online', connectionChanged);
			window.removeEventListener('offline', connectionChanged);
			window.removeEventListener('pagehide', releaseSyncLease);
			window.removeEventListener('pageshow', restoreSyncLease);
			document.removeEventListener('visibilitychange', refreshSyncLease);
			clearInterval(leaseRefreshTimer);
			kitchenSync?.releaseLease();
			clearTimeout(saveTimer);
			connectionPoll?.stop();
			connectionPopup?.close();
			aiController?.abort();
			cancelScan(true);
			voiceCapture?.cancel();
		};
	});
	function adoptKitchen(state: AppState) {
		const sanitized = sanitizeKitchenState(state);
		if (user && kitchenSync) {
			const snapshotUser = $state.snapshot(user);
			kitchenSync.initialize(snapshotUser, sanitized, stateEtag || '');
			saveLastAccount(snapshotUser);
		} else kitchen = sanitized;
	}
	async function retrySync(prefer?: 'local' | 'remote', expectedEtag?: string | null) {
		if (!online || !user || !kitchenSync) return;
		try {
			await kitchenSync.sync(prefer, prefer ? (expectedEtag ?? reviewedEtag) : undefined);
		} catch (e) {
			syncErrors = (e as Error).message;
			if (managedAuth) {
				clearManagedIdentity();
				renewManagedSession(e);
			}
		}
	}
	async function reconnectKitchen() {
		try {
			await runReconnectWorkflow({
				hadPreviousUser: Boolean(user),
				refreshAuth,
				getCurrentUser: () => user,
				onSignedOut: () => {
					kitchenSync?.clearContext();
					if (managedAuth) {
						clearManagedIdentity();
						renewManagedSession({ status: 401 });
					} else notify('Sign in again to sync the edits saved on this device.');
				},
				restoreContext: (currentUser) => {
					kitchenSync?.restore(currentUser);
				},
				hasPendingEdits: () => Boolean(kitchenSync?.snapshot()),
				fetchState: () => request('/api/state'),
				adoptState: (latest) => {
					adoptKitchen(latest.state || createNewUserState());
					kitchenLoaded = true;
					showStarter = false;
				},
				retrySync: () => retrySync()
			});
		} catch (e) {
			kitchenSync?.failLoad((e as Error).message);
			syncErrors = (e as Error).message;
			if (managedAuth) {
				clearManagedIdentity();
				renewManagedSession(e);
			}
		}
	}
	function exportPendingChanges() {
		void exportKitchen();
	}
	async function flushKitchen() {
		commitInlineEdits();
		clearTimeout(saveTimer);
		await writeChain;
		if (user && kitchenSync) {
			const sanitized = sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen)));
			const sanitizedJson = JSON.stringify(sanitized);
			const isSyncEcho =
				(pendingSyncEchoJson !== null && sanitizedJson === pendingSyncEchoJson) ||
				(unmodifiedSyncEchoJson !== null && sanitizedJson === unmodifiedSyncEchoJson);
			pendingSyncEchoJson = null;
			if (!isSyncEcho) unmodifiedSyncEchoJson = null;
			kitchenSync.stage(sanitized, isSyncEcho ? { echo: true } : undefined);
			await kitchenSync.sync();
			if (kitchenSync.snapshot())
				throw new Error(
					'Sync or back up your pending kitchen changes before switching accounts or households.'
				);
		}
	}

	function freshKitchen() {
		runSampleCleanupWorkflow({
			commitInlineEdits: () => {
				commitInlineEdits();
				clearEditingShoppingState();
			},
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				kitchen = next;
			},
			onCleaned: () => {
				pantryDraft = null;
				resetPantryFilters();
			},
			onUndoRestore: (restored) => {
				pantryDraft = null;
				clearEditingShoppingState();
				kitchen = restored;
			},
			getShowStarter: () => showStarter,
			setShowStarter: (show) => {
				showStarter = show;
			},
			isGuest: () => !user && !managedAuth,
			storage: localStorage,
			closeSettingsIfOpen: () => {
				if (modal === 'settings') closeDialog();
			},
			notify
		});
	}
	function navigate(id: string) {
		commitInlineEdits();
		page = id;
		mobileNav = false;
	}
	async function addIngredients(event?: SubmitEvent) {
		event?.preventDefault();
		if (voiceBusy || busy) return;
		if (validatePantryInput(pantryInput)) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		const boundedInput = pantryInput.slice(0, 20_000);
		const segments = boundedInput
			.split(/[,;\r\n]+(?![^\[\]]*\])/)
			.map((value) => value.trim())
			.filter(Boolean);
		const parsed = parseIngredientLines(boundedInput);
		const rejectedInput = Math.max(0, segments.length - parsed.length);
		commitInlineEdits();
		const previousPantry = JSON.parse(JSON.stringify(kitchen.pantry)) as AppState['pantry'];
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const existingKeys = new Set(
			kitchen.pantry
				.filter((item) => !item.sample && !item.expires?.trim())
				.map(
					(item) => `${normalizeIngredientName(item.name)}\u0000${unitInfo(item.unit).dimension}`
				)
		);
		let lotCount = kitchen.pantry.length;
		let skippedCapacity = 0;
		const additions: AppState['shopping'] = [];
		for (const item of parsed) {
			const name = item.name.trim().slice(0, 200);
			const unit = item.unit.trim().slice(0, 40) || 'each';
			const key = `${normalizeIngredientName(name)}\u0000${unitInfo(unit).dimension}`;
			if (!existingKeys.has(key)) {
				if (lotCount >= 1_000) {
					skippedCapacity += 1;
					continue;
				}
				existingKeys.add(key);
				lotCount += 1;
			}
			additions.push({
				id: crypto.randomUUID(),
				name,
				quantity: Math.min(1_000_000, item.quantity),
				unit,
				category: item.category.slice(0, 100),
				checked: true
			});
		}
		if (!additions.length) {
			notify(
				skippedCapacity > 0 && rejectedInput === 0
					? 'Your pantry can hold up to 1,000 ingredients.'
					: 'Enter at least one valid ingredient.'
			);
			return;
		}
		const updated = addPantryItems(kitchen, additions);
		kitchen.pantry = updated.pantry;
		kitchen.shopping = updated.shopping;
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		const appliedPantry = JSON.stringify(kitchen.pantry);
		const appliedShopping = JSON.stringify(kitchen.shopping);
		pantryInput = '';
		stagedScanFile = null;
		modal = '';
		const acceptedCount = additions.length;
		const suffix =
			skippedCapacity > 0
				? ' (1,000-ingredient limit reached)'
				: rejectedInput > 0
					? ` (${rejectedInput} invalid ${rejectedInput === 1 ? 'entry' : 'entries'} skipped)`
					: '';
		notify(
			`${acceptedCount} ingredient${acceptedCount === 1 ? '' : 's'} added to your pantry${suffix}.`,
			() => {
				if (
					JSON.stringify(kitchen.pantry) === appliedPantry &&
					JSON.stringify(kitchen.shopping) === appliedShopping
				) {
					kitchen.pantry = previousPantry;
					kitchen.shopping = previousShopping;
					if (
						editingShoppingId &&
						!kitchen.shopping.some((entry) => entry.id === editingShoppingId)
					)
						clearEditingShoppingState();
				} else notify('Your pantry changed again. Review the current quantities before editing.');
			}
		);
	}

	async function authenticate(event: SubmitEvent) {
		event.preventDefault();
		if (managedAuth) {
			openAuthentication();
			return;
		}
		error = '';
		const nameErr = authMode === 'register' ? validateRegistrationName(name) : '';
		const emailErr = validateEmail(email, authMode === 'register' ? 'register' : 'login');
		const passErr = validatePassword(password, authMode === 'register' ? 'register' : 'login');
		if (nameErr || emailErr || passErr) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		busy = true;
		try {
			syncing = true;
			commitInlineEdits();
			clearTimeout(saveTimer);
			const isRegister = authMode === 'register';
			const {
				user: authenticatedUser,
				guestKitchen,
				stateLoaded
			} = await runLocalAuthenticateWorkflow({
				authMode,
				getKitchen: () => kitchen,
				authenticateRequest: () =>
					request('/api/auth', { action: authMode, name, email, password }),
				onAuthenticated: (nextUser, initialKitchen) => {
					password = '';
					showStarter = false;
					clearHouseholdViewState();
					stateEtag = null;
					kitchen = initialKitchen;
					user = nextUser;
					kitchenSync?.prepare(nextUser);
					kitchenLoaded = true;
					saveLastAccount(nextUser);
				},
				stageGuestKitchen: (cleanedGuest) => {
					kitchen = cleanedGuest;
					kitchenSync?.stage(cleanedGuest);
				},
				hasSyncError: () => Boolean(syncErrors),
				clearGuestStorage: () => {
					clearGuestKitchen(localStorage);
					clearGuestData(localStorage);
				},
				fetchState: () => request('/api/state'),
				createState: (state) => request('/api/state', { state }, 'PUT'),
				adoptKitchen,
				hasPendingSnapshot: () => Boolean(kitchenSync?.snapshot()),
				syncKitchen: async () => {
					await kitchenSync?.sync();
				},
				isOnline: () => online,
				retrySync: () => retrySync(),
				failStateLoad: (message) => {
					kitchenSync?.failLoad(message);
				}
			});
			if (!isRegister && pendingAIContinuation?.kind === 'generate') {
				applyGenerateGuestFilters(kitchen.preferences, pendingAIContinuation.guestFilters);
			}
			syncing = false;
			if (stateLoaded) {
				await refreshConnections().catch(() =>
					notify('Your ChatGPT connection could not be checked. Open Settings to reconnect.')
				);
				void loadModelCatalog();
			}
			const nextStep = resolvePostSetupAction(pendingAIContinuation, isAIReady());
			if (nextStep === 'settings') {
				await openSettings(true);
			} else if (nextStep === 'resume') {
				restoreAIContinuation();
			} else if (resumeDialog) {
				const target = resumeDialog;
				resumeDialog = '';
				modal = target;
			} else {
				modal = '';
				if (isRegister && stateLoaded && !kitchen.preferences.onboardingStatus) openOnboarding();
			}
			const syncedCleanly =
				stateLoaded && !(guestKitchen && (syncErrors || kitchenSync?.snapshot()));
			const firstName = authenticatedUser.name.split(' ')[0] || 'chef';
			notify(
				syncedCleanly
					? `Welcome to your kitchen, ${firstName}.`
					: 'Account ready. Kitchen sync failed—your items are saved on this device.'
			);
		} catch (e) {
			error = (e as Error).message;
			await tick();
			focusFirstInvalid(dialogFormEl);
		} finally {
			busy = false;
			syncing = false;
		}
	}
	async function logout() {
		cancelScan(true);
		if (managedAuth) {
			if (!providerLogoutUrl) return;
			try {
				await flushKitchen();
			} catch {
				notify('Signing out. The latest edits may still be syncing.');
			}
			clearManagedIdentity();
			window.location.assign(providerLogoutUrl);
			return;
		}
		try {
			syncing = true;
			clearTimeout(saveTimer);
			await flushKitchen();
			await request('/api/auth', { action: 'logout' });
			resetIdentitySessionState();
			localStorage.removeItem('flavorithm-last-account');
			user = null;
			resetAccountForms(null);
			clearHouseholdRosterState();
			kitchen = createInitialState();
			cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
			clearGuestData(localStorage);
			quarantineLegacyKitchen(localStorage);
			stateEtag = null;
			syncing = false;
			modal = '';
			notify('Signed out. Your household is safely saved.');
		} catch (e) {
			notify((e as Error).message);
		}
	}

	function clearPendingAIState() {
		pendingAIContinuation = null;
		stagedScanFile = null;
		if (imageInput) imageInput.value = '';
	}
	function clearAIConnectionState() {
		connectionAttempt++;
		aiController?.abort();
		aiController = undefined;
		connectionActive = false;
		apiKey = '';
		providers = [];
		accountModels = [];
		catalogVersion++;
		catalogPromise = null;
		catalogLoading = false;
		catalogError = '';
		connectionPoll?.stop();
		connectionPoll = undefined;
		connectionPopup?.close();
		connectionPopup = null;
		connectionBusy = false;
		chatGPTAuthorizationUrl = '';
		chatGPTDevice = null;
		chatGPT = { configured: false, mode: 'unavailable', accounts: [] };
	}
	async function loadModelCatalog(connectionsTask?: Promise<void>) {
		if (!user) return;
		const version = ++catalogVersion;
		const owner = user.id;
		catalogLoading = true;
		catalogError = '';
		const run = runConcurrentModelCatalog({
			connectionsTask,
			isCurrent: () => version === catalogVersion && user?.id === owner,
			getEntitledAccountId: () =>
				entitledChatGPTAccountId(kitchen.preferences, chatGPT.accounts, chatGPT.host),
			fetchPublicCatalog: () => request('/api/models'),
			fetchAccountCatalog: (accountId) =>
				request(`/api/models?connection=chatgpt&accountId=${encodeURIComponent(accountId)}`),
			onResult: async ({ catalog, account, queriedAccountId }) => {
				if (catalog.status === 'fulfilled') providers = catalog.value.providers;
				else {
					providers = [];
					catalogError =
						(catalog.reason as Error)?.message || 'The provider catalog could not be loaded.';
				}
				if (account.status === 'fulfilled')
					accountModels = account.value?.providers[0]?.models || [];
				else {
					accountModels = [];
					const code = (account.reason as { code?: string })?.code;
					if (
						code === 'chatgpt_reauth_required' ||
						code === 'provider_auth' ||
						code === 'host_ai_unavailable'
					) {
						await refreshConnections().catch(() => {});
						if (version !== catalogVersion || user?.id !== owner) return;
						const fallbackAccountId = entitledChatGPTAccountId(
							kitchen.preferences,
							chatGPT.accounts,
							chatGPT.host
						);
						if (fallbackAccountId && fallbackAccountId !== queriedAccountId) {
							try {
								const fallback = await request(
									`/api/models?connection=chatgpt&accountId=${encodeURIComponent(fallbackAccountId)}`
								);
								if (version !== catalogVersion || user?.id !== owner) return;
								accountModels = fallback?.providers[0]?.models || [];
							} catch (fallbackError) {
								if (version !== catalogVersion || user?.id !== owner) return;
								catalogError =
									(fallbackError as Error)?.message || 'ChatGPT models could not be loaded.';
							}
						}
						if (code === 'host_ai_unavailable') {
							notify((account.reason as Error)?.message || 'Host AI is currently unavailable.');
						} else if (activeChatGPTAccount?.connected && !accountModels.length && !catalogError) {
							catalogError =
								(account.reason as Error)?.message || 'ChatGPT models could not be loaded.';
						}
					} else {
						catalogError =
							(account.reason as Error)?.message || 'ChatGPT models could not be loaded.';
					}
				}
				catalogLoading = false;
			}
		});
		catalogPromise = run;
		try {
			await run;
		} finally {
			if (catalogPromise === run) catalogPromise = null;
		}
	}
	async function ensureModelCatalog() {
		if (!user) return;
		if (catalogPromise) {
			await catalogPromise.catch(() => {});
			return;
		}
		if (!connectionModel.catalogLoaded && !catalogError) {
			await loadModelCatalog();
		}
	}
	async function refreshConnections() {
		if (!user) return;
		const owner = user.id;
		const attempt = connectionAttempt;
		const result = await request('/api/connections/chatgpt');
		if (attempt !== connectionAttempt || user?.id !== owner) return;
		chatGPT = result;
		reconcileChatGPTPreferences(kitchen.preferences, chatGPT);
	}
	async function refreshAISettings() {
		error = '';
		try {
			await loadModelCatalog(refreshConnections());
		} catch (e) {
			error = (e as Error).message;
		}
	}
	async function openSettings(focusTarget: boolean | 'ai' | 'voice' = false) {
		mobileNav = false;
		if (!focusTarget && modal !== 'pantry' && modal !== 'import' && modal !== 'settings') {
			resumeDialog = '';
			pendingAIContinuation = null;
		}
		modal = 'settings';
		error = '';
		resetAccountForms(user);
		const headingId =
			focusTarget === true || focusTarget === 'ai'
				? 'ai-connection-heading'
				: focusTarget === 'voice'
					? 'voice-settings-heading'
					: '';
		await runOpenSettingsWorkflow({
			initialUserId: user?.id ?? null,
			getCurrentUserId: () => user?.id ?? null,
			refreshAuth: async () => {
				const result = await refreshAuth();
				resetAccountForms(user);
				return result;
			},
			loadConnectionsAndCatalog: () => loadModelCatalog(refreshConnections()),
			onReadyToFocus: headingId
				? async () => {
						if (modal !== 'settings') return;
						await tick();
						document.getElementById(headingId)?.focus();
					}
				: undefined,
			onAuthError: (e) => {
				if (online || syncErrors) error = (e as Error).message;
			},
			onError: (e) => {
				error ||= (e as Error).message;
			}
		});
	}
	async function changeConnection(providerId?: string) {
		if (providerId === kitchen.preferences.provider) return;
		const currentDevice = chatGPTDevice;
		connectionAttempt++;
		connectionActive = false;
		if (providerId && providerId !== kitchen.preferences.provider) {
			apiKey = '';
			kitchen.preferences.provider = providerId;
		}
		connectionPoll?.stop();
		connectionPoll = undefined;
		connectionPopup?.close();
		connectionPopup = null;
		connectionBusy = false;
		chatGPTAuthorizationUrl = '';
		chatGPTDevice = null;
		if (currentDevice && user) {
			void request('/api/connections/chatgpt', {
				action: 'cancel',
				loginId: currentDevice.loginId
			}).catch(() => {});
		}
		kitchen.preferences.model = '';
		kitchen.preferences.reasoning = undefined;
		accountModels = [];
		error = '';
		try {
			await loadModelCatalog(refreshConnections());
		} catch (e) {
			error = (e as Error).message;
		}
	}
	async function connectChatGPT(accountId?: string, reconsent = false) {
		if (!user) {
			openAuthentication();
			return;
		}
		const currentDevice = chatGPTDevice;
		const attempt = ++connectionAttempt;
		const owner = user.id;
		const previousAccountId = kitchen.preferences.chatgptAccountId;
		const previousModel = kitchen.preferences.model;
		const previousReasoning = kitchen.preferences.reasoning
			? { ...kitchen.preferences.reasoning }
			: undefined;
		const applyConnectedPreferences = async (reconnectedAccountId: string) => {
			const sameAccount = Boolean(
				reconnectedAccountId && reconnectedAccountId === (accountId ?? previousAccountId)
			);
			kitchen.preferences.chatgptAccountId = reconnectedAccountId;
			kitchen.preferences.provider = 'chatgpt';
			if (!sameAccount) {
				kitchen.preferences.model = '';
				kitchen.preferences.reasoning = undefined;
			}
			await loadModelCatalog();
			if (attempt !== connectionAttempt || user?.id !== owner) return false;
			if (sameAccount) {
				const reconciled = reconcileModelPreferences(
					accountModels,
					previousModel,
					previousReasoning
				);
				kitchen.preferences.model = reconciled.model;
				kitchen.preferences.reasoning = reconciled.reasoning;
			}
			return true;
		};
		connectionPoll?.stop();
		connectionPoll = undefined;
		connectionPopup?.close();
		connectionPopup = null;
		if (currentDevice) {
			void request('/api/connections/chatgpt', {
				action: 'cancel',
				loginId: currentDevice.loginId
			}).catch(() => {});
		}
		connectionActive = true;
		connectionBusy = true;
		chatGPTAuthorizationUrl = '';
		chatGPTDevice = null;
		error = '';
		const popup =
			chatGPT.mode === 'device'
				? null
				: window.open('about:blank', 'flavorithm-chatgpt-connect', 'popup,width=620,height=780');
		connectionPopup = popup;
		const isCurrentInSettings = () =>
			attempt === connectionAttempt && user?.id === owner && modal === 'settings';
		try {
			const previousAccounts = new Map(chatGPT.accounts.map((a) => [a.id, a.updatedAt]));
			const previous = JSON.stringify(chatGPT.accounts);
			const result = await request('/api/connections/chatgpt', {
				action: 'start',
				accountId,
				reconsent
			});
			if (!isCurrentInSettings()) {
				popup?.close();
				if (connectionPopup === popup) connectionPopup = null;
				if (result?.kind === 'device' && user?.id === owner) {
					void request('/api/connections/chatgpt', {
						action: 'cancel',
						loginId: result.loginId
					}).catch(() => {});
				}
				return;
			}
			if (result.kind === 'device') {
				chatGPTDevice = result;
				connectionPoll = startConnectionPoll({
					intervalMs: result.interval * 1000,
					expiresAt: result.expiresAt,
					attempt,
					getAttempt: () => connectionAttempt,
					owner,
					getOwner: () => user?.id,
					isOpen: () => modal === 'settings',
					poll: async ({ expired, stop }) => {
						try {
							const connected = await request('/api/connections/chatgpt', {
								action: 'poll',
								loginId: result.loginId
							});
							if (!isCurrentInSettings()) {
								stop();
								return false;
							}
							if (connected.connected) {
								stop();
								connectionActive = false;
								connectionBusy = false;
								chatGPTDevice = null;
								await refreshConnections();
								if (attempt !== connectionAttempt || user?.id !== owner) return false;
								if (!(await applyConnectedPreferences(connected.accountId))) return false;
								notify(
									kitchen.preferences.model
										? 'ChatGPT reconnected.'
										: 'ChatGPT connected. Choose a model.'
								);
								return false;
							}
							if (expired) {
								stop();
								connectionActive = false;
								connectionBusy = false;
								chatGPTDevice = null;
								error = 'ChatGPT authorization expired. Start again.';
								return false;
							}
						} catch (e) {
							if (!isCurrentInSettings()) {
								stop();
								return false;
							}
							const status = (e as { status?: number }).status;
							// Keep the original login alive through brief deployment/network outages.
							if (
								chatGPTDevice &&
								!expired &&
								Date.now() < result.expiresAt &&
								(status === undefined || status === 429 || status >= 500)
							)
								return;
							stop();
							connectionActive = false;
							connectionBusy = false;
							chatGPTDevice = null;
							error = (e as Error).message;
							return false;
						}
					}
				});
				return;
			}

			chatGPTAuthorizationUrl = result.authorizationUrl;
			if (connectionPopup) connectionPopup.location.href = result.authorizationUrl;
			const expiresAt =
				typeof result.expiresAt === 'number' ? result.expiresAt : Date.now() + CHATGPT_OAUTH_TTL_MS;
			connectionPoll = startConnectionPoll({
				intervalMs: CHATGPT_OAUTH_POLL_INTERVAL_MS,
				expiresAt,
				attempt,
				getAttempt: () => connectionAttempt,
				owner,
				getOwner: () => user?.id,
				isOpen: () => modal === 'settings',
				poll: async ({ expired, stop }) => {
					try {
						await refreshConnections();
						if (!isCurrentInSettings()) {
							stop();
							return false;
						}
						const connectionChanged = JSON.stringify(chatGPT.accounts) !== previous;
						if (connectionChanged || connectionPopup?.closed) {
							stop();
							connectionActive = false;
							connectionBusy = false;
							chatGPTAuthorizationUrl = '';
							chatGPTDevice = null;
							const account = chatGPT.accounts.find(
								(a) =>
									a.id !== HOST_CONNECTION_ID &&
									a.connected &&
									(accountId
										? a.id === accountId
										: !previousAccounts.has(a.id) || previousAccounts.get(a.id) !== a.updatedAt)
							);
							if (account && connectionChanged) {
								connectionPopup?.close();
								connectionPopup = null;
								if (!(await applyConnectedPreferences(account.id))) return false;
								notify(
									!account.planEnabled
										? 'ChatGPT signed in. Enable plan usage to generate recipes.'
										: kitchen.preferences.model
											? 'ChatGPT reconnected.'
											: 'ChatGPT connected. Choose a model to cook with your plan.'
								);
							} else if (!connectionChanged) {
								connectionPopup = null;
								notify('The authorization window closed. Your previous connection is unchanged.');
							}
							return false;
						}
						if (expired) {
							stop();
							connectionPopup?.close();
							connectionPopup = null;
							connectionActive = false;
							connectionBusy = false;
							chatGPTAuthorizationUrl = '';
							chatGPTDevice = null;
							error = 'The connection window timed out. Try connecting again.';
							return false;
						}
					} catch (e) {
						stop();
						if (!isCurrentInSettings()) return false;
						connectionPopup?.close();
						connectionPopup = null;
						connectionActive = false;
						connectionBusy = false;
						chatGPTAuthorizationUrl = '';
						chatGPTDevice = null;
						error = (e as Error).message;
						return false;
					}
				}
			});
		} catch (e) {
			popup?.close();
			if (connectionPopup === popup) connectionPopup = null;
			if (!isCurrentInSettings()) return;
			connectionActive = false;
			connectionBusy = false;
			chatGPTAuthorizationUrl = '';
			chatGPTDevice = null;
			error = (e as Error).message;
		}
	}
	async function cancelChatGPTDevice() {
		const current = chatGPTDevice;
		connectionAttempt++;
		connectionActive = false;
		connectionPoll?.stop();
		connectionPoll = undefined;
		connectionPopup?.close();
		connectionPopup = null;
		connectionBusy = false;
		chatGPTAuthorizationUrl = '';
		chatGPTDevice = null;
		if (current && user) {
			try {
				await request('/api/connections/chatgpt', { action: 'cancel', loginId: current.loginId });
			} catch {
				/* Session expiry also prevents pending authorization from saving credentials. */
			}
		}
	}
	async function copyChatGPTDeviceCode() {
		if (!chatGPTDevice) return;
		try {
			await navigator.clipboard.writeText(chatGPTDevice.userCode);
			notify('Code copied.');
		} catch {
			notify('Select the code and copy it manually.');
		}
	}

	async function disconnectChatGPT() {
		if (!activeChatGPTAccount) return;
		connectionBusy = true;
		error = '';
		try {
			const result = await request('/api/connections/chatgpt', {
				action: 'disconnect',
				accountId: activeChatGPTAccount.id
			});
			await refreshConnections();
			accountModels = [];
			kitchen.preferences.reasoning = undefined;
			kitchen.preferences.model = '';
			notify(
				result.remoteRevoked
					? 'ChatGPT disconnected.'
					: 'Disconnected locally. Remote revocation was not confirmed; review access in ChatGPT Settings.'
			);
		} catch (e) {
			error = (e as Error).message;
		} finally {
			connectionBusy = false;
			chatGPTAuthorizationUrl = '';
			chatGPTDevice = null;
		}
	}
	function hasPersonalAIReady() {
		const isPlan = kitchen.preferences.provider === 'chatgpt';
		return (
			(isPlan
				? Boolean(activeChatGPTAccount?.connected && activeChatGPTAccount.planEnabled)
				: Boolean(apiKey)) && Boolean(kitchen.preferences.model)
		);
	}
	function isAIReady() {
		return hasAIConnection({
			user,
			preferences: kitchen.preferences,
			apiKey,
			activeChatGPTAccount,
			usingHostAI
		});
	}
	function recordAIContinuation(continuation: PendingAIContinuation) {
		return recordPendingAIContinuation({
			modal,
			continuation,
			clearResumeDialog: () => {
				resumeDialog = '';
			},
			setPendingContinuation: (next) => {
				pendingAIContinuation = next;
			}
		});
	}
	function restoreAIContinuation() {
		runRestoreAIContinuationWorkflow({
			continuation: pendingAIContinuation,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setModal: (nextModal) => {
				modal = nextModal;
			},
			setPrompt: (nextPrompt) => {
				prompt = nextPrompt;
			},
			reopenButler: (nextPrompt) => butlerChat?.reopen(nextPrompt),
			hasStagedScanFile: () => Boolean(stagedScanFile),
			isAIReady,
			scanStagedPhoto: () => {
				if (stagedScanFile) void scanPantryPhoto(stagedScanFile, true);
			},
			findRecipe: (recipeId) => kitchen.recipes.find((item) => item.id === recipeId) ?? null,
			selectRecipeForNutrition: (recipe, servings, tab) => {
				selectedMealServings = servings;
				selectedDetailTab = tab;
				selected = recipe;
			}
		});
	}
	function dismissAIContinuation() {
		runDismissAIContinuationWorkflow({
			continuation: pendingAIContinuation,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setModal: (nextModal) => {
				modal = nextModal;
			},
			setPrompt: (nextPrompt) => {
				prompt = nextPrompt;
			},
			clearStagedScanFile: () => {
				stagedScanFile = null;
			},
			findRecipe: (recipeId) => kitchen.recipes.find((item) => item.id === recipeId) ?? null,
			selectRecipeForNutrition: (recipe, servings, tab) => {
				selectedMealServings = servings;
				selectedDetailTab = tab;
				selected = recipe;
			}
		});
	}
	function completePostSetupSurface() {
		const next = resolvePostSetupAction(pendingAIContinuation, isAIReady());
		if (next === 'settings') void openSettings(true);
		else if (next === 'resume') restoreAIContinuation();
		else modal = '';
	}
	async function needAI() {
		if (!user) {
			if (modal === 'pantry' || modal === 'import') resumeDialog = modal;
			openAuthentication();
			notify(
				managedAuth
					? 'Sign in through your organization to use your AI connection.'
					: 'Create an account to use your AI connection.'
			);
			return false;
		}
		if (usingHostAI) return true;
		if (!kitchen.preferences.usePersonalAI && !hasPersonalAIReady()) {
			await refreshConnections().catch(() => {});
			if (usingHostAI) return true;
		}
		const isPlan = kitchen.preferences.provider === 'chatgpt';
		if (!hasPersonalAIReady()) {
			if (modal === 'pantry' || modal === 'import') resumeDialog = modal;
			void openSettings(true);
			notify(
				isPlan
					? 'Connect your ChatGPT plan and choose an available model.'
					: 'Connect a model in Settings to generate recipes.'
			);
			return false;
		}
		if (connectionModel.modelOmitted) {
			notify(
				`Model “${kitchen.preferences.model}” is not in the loaded catalog. Choose an available model in Settings if requests fail.`
			);
		} else if (!connectionModel.catalogLoaded && !catalogLoading) {
			void loadModelCatalog();
		}
		return true;
	}
	function startAIRequest() {
		aiController?.abort();
		const current = new AbortController();
		aiController = current;
		return current;
	}
	function cancelAIRequest(message = 'Request cancelled.') {
		if (!aiController) return;
		aiController.abort();
		aiController = undefined;
		busy = false;
		if (modal === 'generate' || modal === 'search') error = message;
		notify(message);
	}
	async function ai(action: string, extra: Record<string, unknown> = {}, signal?: AbortSignal) {
		const isSearch = action === 'search';
		const useHost = !isSearch && Boolean(chatGPT.host && !kitchen.preferences.usePersonalAI);
		const activePantry = kitchen.pantry.filter(
			(item) => item.quantity > 0 && expiryStatus(item.expires) !== 'expired'
		);
		const buildPayload = (hostMode: boolean) =>
			buildAIPayload(action, {
				preferences: kitchen.preferences,
				apiKey,
				selectedModel: hostMode ? undefined : connectionModel.selectedModel,
				hostModel: hostMode && chatGPT.host ? chatGPT.host.model : undefined,
				usePersonalAI: !hostMode,
				pantry: activePantry,
				recipes: kitchen.recipes,
				prompt,
				extra
			});
		try {
			return await request('/api/ai', buildPayload(useHost), 'POST', signal);
		} catch (err) {
			const status = (err as { status?: number })?.status;
			const code = (err as { code?: string })?.code;
			if (useHost && (status === 400 || code === 'host_ai_unavailable')) {
				await refreshConnections().catch(() => {});
				if (!chatGPT.host) {
					if (hasPersonalAIReady()) {
						return await request('/api/ai', buildPayload(false), 'POST', signal);
					}
					void openSettings(true);
				}
			} else if (
				code === 'chatgpt_reauth_required' ||
				code === 'provider_auth' ||
				code === 'host_ai_unavailable'
			) {
				await refreshConnections().catch(() => {});
			}
			throw err;
		}
	}
	let butlerChat = $state<ButlerChat>();
	let butlerOpen = $state(false);
	let voiceOverlay = $derived(
		Boolean(butlerOpen || editingRecipe || (!modal && (selected || mobileNav)))
	);
	$effect(() => {
		if (!voiceTarget) return;
		if (
			voiceBusy &&
			!isVoiceTargetActive(voiceTarget, {
				modal,
				page,
				overlay: voiceOverlay,
				reviewingDraft: isReviewingImportDraft(importSession)
			})
		) {
			clearVoiceSession();
		} else if (voiceTarget === 'shopping' && page !== 'shopping') {
			clearVoiceSession();
		}
	});
	let cookingSteps = $state<Record<string, number[]>>({});
	let selectedMealServings = $state<number | undefined>();
	let cookingSessionKey = $derived(
		`${user?.id ?? 'guest'}:${user?.householdId ?? ''}:${selected?.id ?? ''}`
	);
	$effect(() => {
		if (selected && !cookingSteps[cookingSessionKey]) cookingSteps[cookingSessionKey] = [];
	});
	async function askButler(
		message: string,
		history: { role: 'user' | 'assistant'; content: string }[],
		signal?: AbortSignal,
		recipeDrafts: Recipe[] = []
	) {
		if (!(await needAI())) {
			if (recordAIContinuation({ kind: 'butler', prompt: message })) {
				void butlerChat?.close();
				return null;
			}
			butlerChat?.close();
			throw new Error('Sign in and connect a model in Settings to speak with Basil.');
		}
		const owner = `${user?.id}:${user?.householdId}`;
		const snapshot = JSON.stringify(kitchen);
		const { diet, allergies, maxTime, complexity, cuisines, theme, dark } = kitchen.preferences;
		const context = JSON.stringify({
			...JSON.parse(snapshot),
			preferences: { diet, allergies, maxTime, complexity, cuisines, theme, dark },
			today: dateKey(new Date()),
			availableThemes: themes,
			recipeDrafts,
			selectedRecipeId:
				selected?.id ?? (editingRecipeMode === 'edit' ? editingRecipe?.id : undefined),
			userName: user?.name?.trim().slice(0, 80),
			page
		});
		const result = await ai(
			'chat',
			{
				messages: [
					...pairButlerHistory(
						history,
						(turn) => turn.content.slice(0, 8000),
						BUTLER_HISTORY_LIMIT
					),
					{ role: 'user', content: message }
				],
				context
			},
			signal
		);
		if (owner !== `${user?.id}:${user?.householdId}`)
			throw new Error('The active kitchen changed. Ask Basil again.');
		return result as ButlerChatResult;
	}
	function applyButler(commands: unknown[], expectedSnapshot: string) {
		if (JSON.stringify(kitchen) !== expectedSnapshot) {
			throw new Error(
				'Your kitchen changed since this proposal. Ask Basil for an updated proposal.'
			);
		}
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const result = applyButlerCommands(JSON.parse(JSON.stringify(kitchen)), commands);
		kitchen = result.state;
		pruneEditingShoppingState();
		for (const effect of result.effects) {
			if (effect.type === 'navigate') navigate(effect.page);
			else if (effect.type === 'recipe.open') {
				butlerChat?.close();
				const recipe = kitchen.recipes.find((recipe) => recipe.id === effect.id);
				if (recipe && effect.mode === 'edit') openRecipeEditor(recipe);
				else if (recipe && effect.mode === 'cook') {
					const meal = kitchen.meals.find(
						(item) => item.recipeId === recipe.id && !item.completedAt
					);
					if (meal) openCookDialog(meal);
					else {
						selectedMealServings = undefined;
						selectedDetailTab = 'recipe';
						selected = recipe;
					}
				} else {
					selectedMealServings = undefined;
					selectedDetailTab = 'recipe';
					selected = recipe ?? null;
				}
			} else if (effect.type === 'ui') {
				butlerChat?.close();
				openButlerControl(effect.action);
			}
		}
		const appliedSnapshot = JSON.stringify(kitchen);
		notify('Basil’s changes applied.', () => {
			if (JSON.stringify(kitchen) === appliedSnapshot) {
				kitchen = previousKitchen;
				pruneEditingShoppingState();
			} else notify('Your kitchen changed again. Review the current values before editing.');
		});
		return appliedSnapshot;
	}
	function openButlerControl(target: string) {
		switch (target) {
			case 'settings':
				if (modal === 'pantry' || modal === 'import') resumeDialog = modal;
				void openSettings();
				break;
			case 'voice-settings':
				if (modal === 'pantry' || modal === 'import') resumeDialog = modal;
				void openSettings('voice');
				break;
			case 'ai-settings':
				void openSettings(true);
				break;
			case 'recipe-new':
				openNewRecipe();
				break;
			case 'import':
				openImport();
				break;
			case 'pantry-add':
				modal = 'pantry';
				break;
			case 'onboarding':
				openOnboarding();
				break;
			case 'household':
			case 'invite':
			case 'join-household':
				void household();
				break;
			case 'export-kitchen':
				void exportKitchen();
				break;
			case 'export-shopping':
				void exportList();
				break;
			case 'export-pending':
				exportPendingChanges();
				break;
			case 'sign-in':
				openAuthentication();
				break;
			case 'sign-out':
				void logout();
				break;
			case 'delete-account':
				if (!managedAuth) modal = 'delete';
				else void openSettings();
				break;
			case 'leave-household':
				void openLeaveHousehold();
				break;
			case 'scan':
				void openPantryPhotoScan();
				break;
			case 'dictate':
				dictateRecipe();
				break;
			case 'generate':
				modal = 'generate';
				break;
			case 'search':
				if (capabilities.recipeSearch) {
					modal = 'search';
					error = '';
				} else {
					openImport();
				}
				break;
			case 'taste':
				modal = 'taste';
				break;
		}
	}

	async function generate(event?: SubmitEvent) {
		event?.preventDefault();
		const currentPrompt = prompt;
		const guestFilters = !user
			? captureGenerateGuestFilters(kitchen.preferences, defaultPreferences)
			: undefined;
		if (!(await needAI())) {
			recordAIContinuation({ kind: 'generate', prompt: currentPrompt, guestFilters });
			return;
		}
		const current = startAIRequest();
		busy = true;
		error = '';
		try {
			const result = await ai('generate', {}, current.signal);
			if (current.signal.aborted) return;
			kitchen.recipes = insertRecipes(kitchen.recipes, result.recipes);
			prompt = '';
			modal = '';
			page = 'discover';
			priorityPantryIds = [];
			filter = 'For you';
			notify('Recipes generated.');
		} catch (e) {
			if (current.signal.aborted) {
				if (!error) error = 'Request cancelled.';
				return;
			}
			error = (e as Error).message;
			notify(error);
			await tick();
			focusFirstInvalid(dialogFormEl);
		} finally {
			if (aiController === current) {
				aiController = undefined;
				busy = false;
			}
		}
	}
	async function openPantryPhotoScan() {
		if (scanBusy || busy || voiceBusy) return;
		if (isAIReady() && !usingHostAI) {
			await ensureModelCatalog();
			if (scanBusy || busy || voiceBusy) return;
			if (!usingHostAI && connectionModel.selectedModel?.vision === false) {
				if (modal === 'pantry') resumeDialog = 'pantry';
				void openSettings(true);
				notify(
					'Your selected model accepts text only and cannot scan photos. Choose a model with image input in Settings.'
				);
				return;
			}
		}
		imageInput?.click();
	}
	async function scan(event: Event) {
		const input = (event.currentTarget ?? event.target) as HTMLInputElement | null;
		const file = input?.files?.[0];
		if (input) input.value = '';
		if (imageInput) imageInput.value = '';
		if (!file || scanBusy || busy || voiceBusy) return;
		const validationError = validateScanPhotoFile(file, MAX_AI_PHOTO_INPUT_BYTES);
		if (validationError) {
			notify(validationError);
			return;
		}
		await scanPantryPhoto(file);
	}
	async function scanPantryPhoto(file: File, fromContinuation = false) {
		await runScanPantryPhotoWorkflow({
			file,
			fromContinuation,
			isBusy: () => scanBusy || busy || voiceBusy,
			getModal: () => modal,
			setModal: (nextModal) => {
				modal = nextModal;
			},
			getPage: () => page,
			hasOverlay: () => Boolean(selected || editingRecipe || butlerOpen),
			getStagedScanFile: () => stagedScanFile,
			setStagedScanFile: (nextFile) => {
				stagedScanFile = nextFile;
			},
			needAI,
			ensureVisionSupport: async () => {
				if (usingHostAI) return 'ready';
				await ensureModelCatalog();
				if (scanBusy || busy || voiceBusy) return 'busy';
				if (!usingHostAI && connectionModel.selectedModel?.vision === false) {
					return 'unsupported';
				}
				return 'ready';
			},
			onVisionUnsupported: () => openSettings(true),
			recordContinuation: recordAIContinuation,
			nextGeneration: () => ++scanGeneration,
			getGeneration: () => scanGeneration,
			setController: (controller) => {
				scanController = controller;
			},
			setScanBusy: (nextBusy) => {
				scanBusy = nextBusy;
			},
			getOwnerKey: () => `${user?.id ?? 'guest'}:${user?.householdId ?? ''}`,
			preparePhoto: prepareAIPhoto,
			requestVision: (image, signal) => ai('vision', { image }, signal),
			formatUnitDisplay: (unit) => unitInfo(unit).display,
			getPantryInput: () => pantryInput,
			setPantryInput: (nextInput) => {
				pantryInput = nextInput;
			},
			clearImageInput: () => {
				if (imageInput) imageInput.value = '';
			},
			notify
		});
	}
	function isFocusManagedByVoice(): boolean {
		return isFocusManagedByVoiceUi({
			voiceReturnFocus,
			shoppingMicButton,
			voiceSessionEl
		});
	}
	function scheduleVoiceIdleFocus(endedTarget: VoiceTarget | '', restoreEl: HTMLElement | null) {
		if (!endedTarget || !restoreEl) return;
		void tick().then(() => {
			if (
				!voiceBusy &&
				!voiceRetained &&
				isVoiceTargetActive(endedTarget, {
					modal,
					page,
					overlay: voiceOverlay,
					reviewingDraft: isReviewingImportDraft(importSession)
				}) &&
				restoreEl.isConnected &&
				!(restoreEl as HTMLButtonElement).disabled
			) {
				restoreEl.focus();
			}
		});
	}
	function clearVoiceSession(restoreFocus = true) {
		runClearVoiceSessionWorkflow({
			restoreFocus,
			readUntracked: untrack,
			getVoiceTarget: () => voiceTarget,
			getShoppingMicButton: () => shoppingMicButton,
			getVoiceReturnFocus: () => voiceReturnFocus,
			isFocusManagedByVoice,
			getVoiceCapture: () => voiceCapture,
			clearVoiceCapture: () => {
				voiceCapture = undefined;
			},
			resetVoiceState: (idle) => {
				voiceStarting = idle.voiceStarting;
				voiceState = idle.voiceState;
				voiceRetained = idle.voiceRetained;
				voiceError = idle.voiceError;
				voiceTarget = idle.voiceTarget;
				voiceReturnFocus = idle.voiceReturnFocus;
				activeVoiceImportSession = idle.activeVoiceImportSession;
			},
			scheduleIdleFocus: scheduleVoiceIdleFocus
		});
	}
	function openVoiceSettings() {
		pendingAIContinuation = null;
		if (modal === 'pantry' || modal === 'import') resumeDialog = modal;
		else if (voiceTarget === 'pantry' || voiceTarget === 'import') resumeDialog = voiceTarget;
		else resumeDialog = '';
		void openSettings('voice');
	}
	function discardVoiceRecording() {
		runDiscardVoiceRecordingWorkflow({
			getVoiceCapture: () => voiceCapture,
			clearVoiceSession: () => {
				clearVoiceSession();
			}
		});
	}
	async function retryVoiceTranscription() {
		if (voiceBusy || !voiceCapture?.hasRetainedAudio || !voiceTarget) return;
		const plan = planVoiceRetry({
			modal,
			voiceTarget,
			provider: voiceProvider,
			localAvailable: localVoiceAvailable,
			signedIn: Boolean(user),
			apiKey: voiceApiKey
		});
		if (plan.action === 'auth') {
			pendingAIContinuation = null;
			resumeDialog = plan.resumeDialog;
			openAuthentication();
			notify(plan.message);
			return;
		}
		if (plan.action === 'settings') {
			pendingAIContinuation = null;
			resumeDialog = plan.resumeDialog;
			void openSettings('voice');
			notify(plan.message);
			return;
		}
		if (plan.action === 'error') {
			voiceError = plan.message;
			notify(plan.message);
			return;
		}
		voiceError = '';
		if (voiceTarget === 'import') {
			importSession.reviewingDraft = false;
			activeVoiceImportSession = importSession;
		}
		await voiceCapture.retry({
			provider: plan.provider,
			model: voiceModel,
			apiKey: voiceApiKey
		});
	}
	function dictate() {
		if (voiceBusy) return;
		void startDictation('pantry');
	}
	function dictateRecipe() {
		if (voiceBusy) return;
		void startDictation('import');
	}
	function dictateShopping() {
		if (voiceBusy) return;
		void startDictation('shopping');
	}
	async function startDictation(target: VoiceTarget) {
		if (voiceBusy) return;
		const plan = planVoiceStart({
			target,
			modal,
			provider: voiceProvider,
			localAvailable: localVoiceAvailable,
			signedIn: Boolean(user),
			apiKey: voiceApiKey
		});
		if (plan.action === 'auth') {
			pendingAIContinuation = null;
			resumeDialog = plan.resumeDialog;
			openAuthentication();
			notify(plan.message);
			return;
		}
		if (plan.action === 'settings') {
			pendingAIContinuation = null;
			resumeDialog = plan.resumeDialog;
			void openSettings('voice');
			notify(plan.message);
			return;
		}
		const activeEl =
			typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		clearVoiceSession(false);
		resumeDialog = '';
		voiceReturnFocus = target === 'shopping' ? (shoppingMicButton ?? activeEl) : activeEl;
		if (target === 'import') {
			importSession.reviewingDraft = false;
			if (modal !== 'import') openImport();
		} else if (target === 'pantry') {
			mobileNav = false;
			error = '';
			modal = 'pantry';
		} else {
			mobileNav = false;
			error = '';
			modal = '';
			if (page !== 'shopping') navigate('shopping');
		}
		voiceStarting = true;
		voiceTarget = target;
		activeVoiceImportSession = importSession;
		const owner = user?.id;
		const capture = new VoiceCapture({
			state: (value) => {
				if (voiceCapture !== capture) return;
				const focusInVoiceUi = isFocusManagedByVoice();
				voiceState = value;
				if (value === 'recording') {
					if (focusInVoiceUi) {
						void tick().then(() => {
							if (voiceCapture === capture && voiceState === 'recording') {
								voiceStopButton?.focus();
							}
						});
					}
				} else if (value === 'transcribing') {
					if (focusInVoiceUi) {
						void tick().then(() => {
							if (voiceCapture === capture && voiceState === 'transcribing') {
								voiceCancelButton?.focus();
							}
						});
					}
				} else if (value === 'idle') {
					voiceStarting = false;
					if (capture.hasRetainedAudio) {
						if (focusInVoiceUi) {
							void tick().then(() => {
								if (voiceCapture === capture && voiceRetained) {
									voiceRetryButton?.focus();
								}
							});
						}
					} else {
						const endedTarget = voiceTarget;
						const restoreEl =
							endedTarget === 'shopping'
								? (shoppingMicButton ?? voiceReturnFocus)
								: voiceReturnFocus;
						voiceTarget = '';
						voiceReturnFocus = null;
						if (focusInVoiceUi) {
							scheduleVoiceIdleFocus(endedTarget, restoreEl);
						}
					}
				}
			},
			retained: (value) => {
				if (voiceCapture === capture) voiceRetained = value;
			},
			text: (text) => {
				if (
					voiceCapture !== capture ||
					voiceTarget !== target ||
					!isVoiceTargetActive(target, {
						modal,
						page,
						overlay: voiceOverlay,
						reviewingDraft: isReviewingImportDraft(importSession)
					})
				)
					return;
				if (target === 'import') {
					if (
						!activeVoiceImportSession ||
						!canAppendImportTranscript({
							modal,
							currentSession: importSession,
							startedSession: activeVoiceImportSession,
							currentUserId: user?.id,
							startedUserId: owner
						})
					)
						return;
					voiceError = '';
					importSession.text = appendDictatedText('import', importSession.text, text);
				} else if (target === 'pantry') {
					if (user?.id !== owner) return;
					voiceError = '';
					pantryInput = appendDictatedText('pantry', pantryInput, text).slice(0, 20000);
					notify('Review your ingredients, then add them.');
				} else {
					if (user?.id !== owner) return;
					voiceError = '';
					shoppingText = appendDictatedText('shopping', shoppingText, text);
					shoppingVoiceInput = true;
					notify('Review your items, then add them.');
				}
			},
			error: (message) => {
				if (voiceCapture === capture) {
					voiceError = message;
					notify(message);
				}
			}
		});
		voiceCapture = capture;
		void tick().then(() => {
			if (voiceCapture === capture && isFocusManagedByVoice()) {
				if (voiceState === 'recording') voiceStopButton?.focus();
				else if (voiceStarting) voiceCancelButton?.focus();
			}
		});
		try {
			await capture.start({ provider: plan.provider, model: voiceModel, apiKey: voiceApiKey });
		} finally {
			if (voiceCapture === capture) {
				const focusInVoiceUi = isFocusManagedByVoice();
				voiceStarting = false;
				if (voiceState === 'idle' && !capture.hasRetainedAudio) {
					const endedTarget = voiceTarget;
					const restoreEl =
						endedTarget === 'shopping' ? (shoppingMicButton ?? voiceReturnFocus) : voiceReturnFocus;
					voiceTarget = '';
					voiceReturnFocus = null;
					if (focusInVoiceUi) {
						scheduleVoiceIdleFocus(endedTarget, restoreEl);
					}
				}
			}
		}
	}

	function saveRecipe(r: Recipe) {
		r.saved = !r.saved;
		delete r.sampleSaved;
		kitchen.recipes = [...kitchen.recipes];
		notify(r.saved ? 'Saved to your collection.' : 'Removed from your collection.');
	}
	function toggleRecipeHidden(recipe: Recipe) {
		const hidden = !recipe.hidden;
		kitchen.recipes = kitchen.recipes.map((item) =>
			item.id === recipe.id ? { ...item, hidden } : item
		);
		selected = null;
		notify(
			hidden
				? `${recipe.title} hidden. Show hidden recipes to find it again.`
				: `${recipe.title} restored to your recipe list.`
		);
	}
	function openNewRecipe() {
		mobileNav = false;
		resetMealDialogState();
		resumeDialog = '';
		modal = '';
		error = '';
		selected = null;
		selectedMealServings = undefined;
		selectedDetailTab = 'recipe';
		editingRecipeMode = 'create';
		editingRecipe = createBlankRecipe();
	}
	function openRecipeEditor(recipe: Recipe) {
		const draft = recipeForEdit(kitchen, recipe.id);
		if (!draft) return;
		selected = null;
		selectedMealServings = undefined;
		editingRecipeMode = 'edit';
		editingRecipe = draft;
	}
	function saveEditedRecipe(updated: Recipe) {
		if (editingRecipeMode === 'create') {
			const saved = finalizeManualRecipe(updated);
			kitchen.recipes = insertRecipes(kitchen.recipes, [saved]);
			editingRecipe = null;
			editingRecipeMode = 'edit';
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
			selected = kitchen.recipes.find((item) => item.id === saved.id) ?? saved;
			page = 'saved';
			priorityPantryIds = [];
			query = '';
			filter = 'For you';
			notify('Recipe saved to your collection.');
			return;
		}
		const previous = kitchen.recipes.find((item) => item.id === updated.id);
		if (!previous && kitchen.recipes.length >= MAX_RECIPES) {
			notify(
				`Your kitchen can hold up to ${MAX_RECIPES} recipes. There isn’t enough room to save this.`
			);
			return;
		}
		const wasSaved = Boolean(previous?.saved);
		const nutritionNeedsRefresh = recipeNeedsNutritionRefresh(previous, updated);
		kitchen = applyEditedRecipe(kitchen, updated);
		pruneEditingShoppingState();
		editingRecipe = null;
		editingRecipeMode = 'edit';
		notify(
			!wasSaved
				? nutritionNeedsRefresh
					? 'Recipe saved to your collection. Refresh its nutrition estimate.'
					: 'Recipe saved to your collection.'
				: nutritionNeedsRefresh
					? 'Recipe updated. Refresh its nutrition estimate.'
					: 'Recipe updated.'
		);
	}
	function askDeleteRecipe(recipe: Recipe) {
		if (!recipe.saved) return;
		recipeToDelete = recipe;
		selected = null;
		modal = 'deleteRecipe';
	}
	async function scrollCalendarToDate(targetDate: string, instant = false) {
		const token = ++calendarScrollToken;
		await tick();
		if (
			token !== calendarScrollToken ||
			page !== 'planner' ||
			!calendarGrid?.isConnected ||
			typeof window === 'undefined' ||
			typeof window.matchMedia !== 'function' ||
			!window.matchMedia('(max-width: 900px)').matches ||
			calendarGrid.scrollWidth <= calendarGrid.clientWidth
		) {
			return;
		}
		const dayCard =
			Array.from(calendarGrid.querySelectorAll<HTMLElement>('.calendar-day')).find(
				(day) => day.dataset.date === targetDate
			) ??
			(targetDate === dateKey(new Date())
				? calendarGrid.querySelector<HTMLElement>('.calendar-day.today')
				: null);
		if (!dayCard) return;
		const gridRect = calendarGrid.getBoundingClientRect();
		const dayRect = dayCard.getBoundingClientRect();
		const styles = window.getComputedStyle(calendarGrid);
		const scrollPaddingStart =
			Number.parseFloat(styles.scrollPaddingInlineStart) ||
			Number.parseFloat(styles.scrollPaddingLeft) ||
			0;
		const left = calendarDayScrollLeft({
			dayLeft: dayRect.left,
			gridLeft: gridRect.left,
			clientLeft: calendarGrid.clientLeft,
			scrollLeft: calendarGrid.scrollLeft,
			scrollPaddingStart,
			scrollWidth: calendarGrid.scrollWidth,
			clientWidth: calendarGrid.clientWidth
		});
		calendarGrid.scrollTo({
			left,
			behavior: instant || prefersReducedMotion() ? 'instant' : 'smooth'
		});
	}
	function showCurrentWeek() {
		weekOffset = 0;
		void scrollCalendarToDate(dateKey(new Date()));
	}
	function resetMealDialogState() {
		pickingForSlot = false;
		mealDate = '';
		mealSlot = 'Dinner';
		plannedServings = 2;
		editingMealId = '';
		cookingMealId = '';
		deductPantry = false;
		leftoverServings = 0;
	}
	function confirmDeleteRecipe() {
		const recipe = recipeToDelete;
		if (!recipe) return;
		const impactedMealCount = kitchen.meals.filter((meal) => meal.recipeId === recipe.id).length;
		kitchen = deleteRecipe(kitchen, recipe.id);
		pruneEditingShoppingState();
		recipeToDelete = null;
		modal = '';
		notify(
			`${recipe.title} deleted, along with ${impactedMealCount} planned meal${impactedMealCount === 1 ? '' : 's'}.`
		);
	}
	function shoppingSourceLabel(sourceKey?: string) {
		if (sourceKey?.startsWith('recipe:')) return 'Recipe';
		if (sourceKey?.startsWith('week:')) return 'Meal plan';
		return 'Added by you';
	}
	function commitInlineEdits() {
		if (pantryDraft) {
			kitchen.pantry = applyPantryDraft(kitchen.pantry, pantryDraft);
			pantryDraft = null;
		}
		if (editingShoppingId) {
			const item = kitchen.shopping.find((entry) => entry.id === editingShoppingId);
			if (item) applyShoppingEdit(item);
			clearEditingShoppingState();
		}
	}
	function addShoppingQuickItem() {
		const raw = shoppingText.trim();
		if (!raw) return;
		const parsed = parseQuickShoppingItems(raw, { split: shoppingVoiceInput });
		if (parsed.error) {
			notify(parsed.error);
			return;
		}
		const additions = parsed.items;
		if (!additions.length) return;
		if (kitchen.shopping.length >= 1_000) {
			notify('Your shopping list can hold up to 1,000 items.');
			return;
		}
		const available = 1_000 - kitchen.shopping.length;
		const accepted = additions.slice(0, available);
		const firstCheckedIndex = kitchen.shopping.findIndex((item) => item.checked);
		if (firstCheckedIndex === -1) {
			kitchen.shopping.push(...accepted);
		} else {
			kitchen.shopping.splice(firstCheckedIndex, 0, ...accepted);
		}
		shoppingText = '';
		shoppingVoiceInput = false;
		if (accepted.length < additions.length) {
			notify('Your shopping list can hold up to 1,000 items.');
		}
	}
	function movePurchasedToPantry() {
		commitInlineEdits();
		const checked = kitchen.shopping.filter((i) => i.checked);
		if (!checked.length) {
			notify('Mark items purchased first to move them to your pantry.');
			return;
		}
		const existingKeys = new Set(
			kitchen.pantry
				.filter((item) => !item.sample && !item.expires?.trim())
				.map(
					(item) => `${normalizeIngredientName(item.name)}\u0000${unitInfo(item.unit).dimension}`
				)
		);
		let lotCount = kitchen.pantry.length;
		const accepted: AppState['shopping'] = [];
		for (const item of checked) {
			const name = item.name.trim().slice(0, 200);
			const unit = item.unit.trim().slice(0, 40);
			if (!name || !unit || !Number.isFinite(item.quantity) || item.quantity <= 0) continue;
			const key = `${normalizeIngredientName(name)}\u0000${unitInfo(unit).dimension}`;
			if (!existingKeys.has(key)) {
				if (lotCount >= 1_000) continue;
				existingKeys.add(key);
				lotCount += 1;
			}
			accepted.push({
				...item,
				name,
				unit,
				quantity: Math.min(1_000_000, item.quantity)
			});
		}
		if (!accepted.length) {
			notify(
				kitchen.pantry.length >= 1_000
					? 'Your pantry can hold up to 1,000 ingredients.'
					: 'Enter a quantity above zero before moving purchased items.'
			);
			return;
		}
		const previousPantry = JSON.parse(JSON.stringify(kitchen.pantry)) as AppState['pantry'];
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const updated = movePurchasesToPantry(kitchen);
		kitchen.pantry = updated.pantry;
		kitchen.shopping = updated.shopping;
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		const appliedPantry = JSON.stringify(kitchen.pantry);
		const appliedShopping = JSON.stringify(kitchen.shopping);
		notify(
			`${accepted.length} purchased item${accepted.length === 1 ? '' : 's'} moved to your pantry.`,
			() => {
				if (
					JSON.stringify(kitchen.pantry) === appliedPantry &&
					JSON.stringify(kitchen.shopping) === appliedShopping
				) {
					kitchen.pantry = previousPantry;
					kitchen.shopping = previousShopping;
					if (
						editingShoppingId &&
						!kitchen.shopping.some((entry) => entry.id === editingShoppingId)
					)
						clearEditingShoppingState();
				} else {
					notify('Your kitchen changed again. Review the current values before editing.');
				}
			}
		);
	}
	function shoppingFor(items: Recipe[], meals: AppState['meals'] | undefined, sourceKey: string) {
		if (meals?.some((meal) => !Number.isFinite(meal.servings) || meal.servings <= 0)) {
			notify('Enter a valid serving count before making a shopping list.');
			return;
		}
		commitInlineEdits();
		const additions = buildShoppingList(items, kitchen.pantry, meals);
		const { shopping, uncheckedCount } = shopForScope(kitchen.shopping, additions, sourceKey);
		kitchen.shopping = shopping;
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		selected = null;
		page = 'shopping';
		notify(
			uncheckedCount
				? 'Shopping list ready. Your pantry is already accounted for.'
				: 'You have everything you need. Happy cooking!'
		);
	}
	function openRecipePicker(slotTarget?: { date: string; slot: string }) {
		resetMealDialogState();
		selected = null;
		selectedMealServings = undefined;
		selectedDetailTab = 'recipe';
		if (slotTarget) {
			pickingForSlot = true;
			mealDate = slotTarget.date;
			mealSlot = slotTarget.slot;
		} else {
			mealDate = dateKey(new Date());
			mealSlot = 'Dinner';
		}
		modal = 'pickRecipe';
	}
	function choosePickedRecipe(recipe: Recipe) {
		runChoosePickedRecipeWorkflow({
			recipe,
			pickingForSlot,
			mealDate,
			mealSlot,
			currentWeekOffset: weekOffset,
			currentPage: page,
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				kitchen = next;
			},
			pruneEditingShoppingState,
			setWeekOffset: (offset) => {
				weekOffset = offset;
			},
			setPendingPlannerScrollDate: (date) => {
				pendingPlannerScrollDate = date;
			},
			clearSelection: () => {
				selectedMealServings = undefined;
				selectedDetailTab = 'recipe';
				selected = null;
			},
			resetMealDialogState,
			closeModal: () => {
				modal = '';
			},
			setPage: (nextPage) => {
				page = nextPage;
			},
			scrollCalendarToDate,
			notify,
			openPlanDialog: planRecipe
		});
	}
	function planRecipe(r: Recipe, servings = r.servings) {
		resetMealDialogState();
		plannedServings = servings;
		selected = r;
		mealDate = dateKey(new Date());
		mealSlot = 'Dinner';
		formSubmitted = false;
		modal = 'plan';
	}
	function editPlannedMeal(meal: Meal) {
		if (meal.completedAt) return;
		resetMealDialogState();
		editingMealId = meal.id;
		mealDate = meal.date;
		mealSlot = meal.slot;
		plannedServings = meal.servings;
		formSubmitted = false;
		modal = 'editMeal';
	}
	async function saveMealChanges(event?: SubmitEvent) {
		event?.preventDefault();
		await runSaveMealChangesWorkflow({
			editingMealId,
			mealDate,
			mealSlot,
			plannedServings,
			currentWeekOffset: weekOffset,
			setFormSubmitted: (submitted) => {
				formSubmitted = submitted;
			},
			focusInvalidField: async () => {
				await tick();
				focusFirstInvalid(dialogFormEl);
			},
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				kitchen = next;
			},
			pruneEditingShoppingState,
			setWeekOffset: (offset) => {
				weekOffset = offset;
			},
			resetMealDialogState,
			closeModal: () => {
				modal = '';
			},
			scrollCalendarToDate,
			notify
		});
	}
	function openCookDialog(meal: Meal) {
		if (meal.completedAt) return;
		resetMealDialogState();
		cookingMealId = meal.id;
		deductPantry = false;
		leftoverServings = 0;
		formSubmitted = false;
		modal = 'cookMeal';
	}
	async function markMealCooked(event?: SubmitEvent) {
		event?.preventDefault();
		await runMarkMealCookedWorkflow({
			cookingMealId,
			deductPantry,
			leftoverServings,
			setFormSubmitted: (submitted) => {
				formSubmitted = submitted;
			},
			focusInvalidField: async () => {
				await tick();
				focusFirstInvalid(dialogFormEl);
			},
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				kitchen = next;
			},
			pruneEditingShoppingState,
			resetMealDialogState,
			closeModal: () => {
				modal = '';
			},
			selectCookedRecipe: (recipe, servingsCooked) => {
				selectedMealServings = servingsCooked;
				selectedDetailTab = 'recipe';
				if (recipe) selected = recipe;
			},
			notify
		});
	}
	function restockPantryItems(selectedIds?: string[]) {
		commitInlineEdits();
		const previousPantry = JSON.parse(JSON.stringify(kitchen.pantry)) as AppState['pantry'];
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const result = restockDepletedPantryItems(kitchen.pantry, kitchen.shopping, selectedIds);
		if (!result.restockedCount) return;
		kitchen.pantry = result.pantry;
		kitchen.shopping = result.shopping;
		const appliedPantry = JSON.stringify(kitchen.pantry);
		const appliedShopping = JSON.stringify(kitchen.shopping);
		const singleName =
			selectedIds?.length === 1
				? previousPantry.find((item) => item.id === selectedIds[0])?.name
				: undefined;
		const message = singleName
			? result.addedCount
				? `${singleName} added to your shopping list.`
				: `${singleName} is already on your shopping list.`
			: result.addedCount
				? `${result.addedCount} depleted item${result.addedCount === 1 ? '' : 's'} added to your shopping list.`
				: 'Depleted items are already on your shopping list.';
		notify(message, () => {
			if (
				JSON.stringify(kitchen.pantry) === appliedPantry &&
				JSON.stringify(kitchen.shopping) === appliedShopping
			) {
				kitchen.pantry = previousPantry;
				kitchen.shopping = previousShopping;
				if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
					clearEditingShoppingState();
			} else {
				notify('Your kitchen changed again. Review the current items before editing.');
			}
		});
	}
	function useFirstIngredients(items: AppState['pantry']) {
		commitInlineEdits();
		const targetIds = new Set(items.map((item) => item.id));
		const targets = kitchen.pantry.filter(
			(item) =>
				targetIds.has(item.id) &&
				expiryStatus(item.expires) === 'soon' &&
				Number.isFinite(item.quantity) &&
				item.quantity > 0 &&
				item.name.trim()
		);
		if (!targets.length) return;
		const names = targets.map((item) => item.name.trim());
		const prefix = 'Use these ingredients first, prioritizing them because they are expiring: ';
		const suffix =
			'. Build a practical recipe that uses as much of them as possible while following my preferences.';
		prompt = `${prefix}${names.join(', ').slice(0, 2000 - prefix.length - suffix.length)}${suffix}`;
		priorityPantryIds = targets.map((item) => item.id);
		query = '';
		lastActivePill = 'filter';
		filter = PANTRY_FILTER;
		navigate('discover');
	}
	function cookFromPantry() {
		commitInlineEdits();
		const stockedNames = kitchen.pantry
			.filter(
				(item) =>
					Number.isFinite(item.quantity) &&
					item.quantity > 0 &&
					expiryStatus(item.expires) !== 'expired' &&
					!(Boolean(item.expires?.trim()) && expiryStatus(item.expires) === 'unknown') &&
					item.name.trim()
			)
			.map((item) => item.name.trim());
		if (stockedNames.length) {
			const prefix = 'Build practical recipes around what is currently in my pantry: ';
			const suffix = '.';
			prompt = `${prefix}${stockedNames
				.slice(0, 12)
				.join(', ')
				.slice(0, 2000 - prefix.length - suffix.length)}${suffix}`;
		} else {
			prompt = '';
		}
		priorityPantryIds = [];
		query = '';
		lastActivePill = 'filter';
		filter = PANTRY_FILTER;
		navigate('discover');
	}
	async function addMeal(event?: SubmitEvent) {
		event?.preventDefault();
		await runAddPlannedMealWorkflow({
			selectedRecipe: selected,
			mealDate,
			mealSlot,
			plannedServings,
			currentWeekOffset: weekOffset,
			currentPage: page,
			setFormSubmitted: (submitted) => {
				formSubmitted = submitted;
			},
			focusInvalidField: async () => {
				await tick();
				focusFirstInvalid(dialogFormEl);
			},
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				kitchen = next;
			},
			pruneEditingShoppingState,
			setWeekOffset: (offset) => {
				weekOffset = offset;
			},
			setPendingPlannerScrollDate: (date) => {
				pendingPlannerScrollDate = date;
			},
			clearSelection: () => {
				selectedMealServings = undefined;
				selectedDetailTab = 'recipe';
				selected = null;
			},
			resetMealDialogState,
			closeModal: () => {
				modal = '';
			},
			setPage: (nextPage) => {
				page = nextPage;
			},
			scrollCalendarToDate,
			notify
		});
	}
	function applyHouseholdRoster(data: {
		members?: HouseholdMember[];
		invites?: HouseholdInvite[];
		canManage?: boolean;
	}) {
		members = data.members ?? [];
		householdInvites = data.invites ?? [];
		canManageHousehold = Boolean(data.canManage);
		if (
			currentInviteId &&
			!householdInvites.some((invite) => invite.inviteId === currentInviteId)
		) {
			currentInviteId = '';
			inviteCode = '';
		}
	}
	async function refreshHousehold() {
		const data = await request('/api/household');
		applyHouseholdRoster(data);
		return data;
	}
	async function household() {
		mobileNav = false;
		if (!user) {
			openAuthentication();
			return;
		}
		modal = 'household';
		error = '';
		householdBusy = true;
		try {
			await refreshHousehold();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	async function invite() {
		if (!canManageHousehold) return;
		householdBusy = true;
		error = '';
		try {
			const result = await request('/api/household', { action: 'createInvite' });
			inviteCode = result.inviteCode;
			currentInviteId = result.inviteId;
			await refreshHousehold();
			notify('Invite ready. Share it with someone you cook with.');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	async function revokeInvite(inviteId: string) {
		if (!canManageHousehold) return;
		householdBusy = true;
		error = '';
		try {
			await request('/api/household', { action: 'revokeInvite', inviteId });
			if (currentInviteId === inviteId) {
				currentInviteId = '';
				inviteCode = '';
			}
			await refreshHousehold();
			notify('Invitation revoked.');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	function askRemoveMember(member: HouseholdMember) {
		if (!canManageHousehold || member.role === 'owner' || member.id === user?.id) return;
		memberToRemove = member;
		modal = 'removeMember';
		error = '';
	}
	async function confirmRemoveMember() {
		if (!canManageHousehold || !memberToRemove) return;
		householdBusy = true;
		error = '';
		try {
			await request('/api/household', {
				action: 'removeMember',
				memberId: memberToRemove.id
			});
			await refreshHousehold();
			modal = 'household';
			memberToRemove = null;
			notify('Member removed from the household.');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	async function openLeaveHousehold() {
		mobileNav = false;
		if (!user) {
			openAuthentication();
			return;
		}
		error = '';
		householdBusy = true;
		try {
			const data = await refreshHousehold();
			if ((data.members ?? []).length <= 1) {
				modal = 'household';
				notify('You already have your own personal kitchen.');
			} else {
				modal = 'leave';
			}
		} catch (e) {
			modal = 'household';
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	async function join(eventOrConfirm?: SubmitEvent | boolean) {
		if (
			eventOrConfirm &&
			typeof eventOrConfirm === 'object' &&
			'preventDefault' in eventOrConfirm
		) {
			eventOrConfirm.preventDefault();
		}
		const confirmed = eventOrConfirm === true;
		error = '';
		if (validateInviteCode(joinCode)) {
			if (modal !== 'household') modal = 'household';
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		householdBusy = true;
		let joinedHousehold = false;
		try {
			syncing = true;
			clearTimeout(saveTimer);
			await flushKitchen();
			await runHouseholdTransition({
				mutateHousehold: () =>
					request('/api/household', {
						action: 'join',
						code: joinCode.trim(),
						...(confirmed ? { confirmReplace: true } : {})
					}),
				onMutated: () => {
					joinedHousehold = true;
					kitchenSync?.clearContext();
					clearPendingAIState();
					clearAIConnectionState();
					clearHouseholdViewState();
					stateEtag = null;
					kitchen = createNewUserState();
					joinCode = '';
					inviteCode = '';
					currentInviteId = '';
				},
				refreshAuth,
				fetchState: () => request('/api/state'),
				adoptState: (data) => adoptKitchen(data.state || createNewUserState()),
				applyRoster: applyHouseholdRoster
			});
			modal = 'household';
			syncing = false;
			notify('Welcome to your shared kitchen.');
		} catch (e) {
			syncing = false;
			const err = e as Error & { status?: number; code?: string };
			if (!confirmed && err.status === 409 && err.code === 'confirm_replace') {
				error = '';
				modal = 'confirmJoin';
				return;
			}
			if (joinedHousehold) modal = 'household';
			error = err.message;
			if (modal === 'household') {
				await tick();
				focusFirstInvalid(dialogFormEl);
			}
		} finally {
			syncing = false;
			householdBusy = false;
		}
	}
	async function refreshNutrition() {
		if (!selected) return;
		const targetId = selected.id;
		const targetServings = selectedMealServings;
		selectedDetailTab = 'nutrition';
		if (!(await needAI())) {
			recordAIContinuation({
				kind: 'nutrition',
				recipeId: targetId,
				servings: targetServings
			});
			return;
		}
		const current = startAIRequest();
		busy = true;
		try {
			const result = await ai('nutrition', { recipe: selected }, current.signal);
			if (current.signal.aborted || !selected) return;
			selected.nutrition = result.nutrition;
			selected.nutritionStale = false;
			kitchen.recipes = [...kitchen.recipes];
			notify('Nutrition estimate refreshed, per serving.');
		} catch (e) {
			if (current.signal.aborted) return;
			notify((e as Error).message);
		} finally {
			if (aiController === current) {
				aiController = undefined;
				busy = false;
			}
		}
	}
	function closeDialog() {
		if (modal === 'generate' || modal === 'search') {
			if (aiController) cancelAIRequest();
			prompt = '';
		}
		if (
			modal === 'settings' &&
			(connectionActive ||
				connectionPoll?.active ||
				connectionPopup ||
				chatGPTDevice ||
				chatGPTAuthorizationUrl)
		) {
			void cancelChatGPTDevice();
		}
		if (modal === 'plan') {
			selected = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}
		if (
			modal === 'plan' ||
			modal === 'pickRecipe' ||
			modal === 'editMeal' ||
			modal === 'cookMeal'
		) {
			resetMealDialogState();
		}
		if (modal === 'deleteRecipe') recipeToDelete = null;
		if (modal === 'removeMember') memberToRemove = null;
		if (modal === 'household') {
			inviteCode = '';
			currentInviteId = '';
		}
		if (modal === 'settings') resetAccountForms(user);
		if ((modal === 'pantry' || modal === 'import') && voiceTarget === modal) {
			clearVoiceSession();
		}
		if (modal === 'onboarding') dismissOnboarding();
		else if (pendingAIContinuation && modal === 'delete') {
			completePostSetupSurface();
		} else if (
			pendingAIContinuation &&
			(modal === 'settings' || modal === 'auth' || modal === 'recover')
		) {
			if (isAIReady()) restoreAIContinuation();
			else dismissAIContinuation();
		} else {
			const next = resolveClosedDialog(modal, resumeDialog);
			resumeDialog = next.resumeDialog;
			modal = next.modal;
		}
		formSubmitted = false;
		error = '';
	}
	function openImport(text?: string) {
		if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
		resumeDialog = '';
		if (text !== undefined) {
			if (voiceTarget === 'import') clearVoiceSession();
			importSession = { ...emptyImportSession(), text };
		}
		if (user && !usingHostAI && !connectionModel.catalogLoaded && !catalogLoading)
			void loadModelCatalog();
		error = '';
		mobileNav = false;
		modal = 'import';
	}
	function importRecipe(url: string) {
		if (voiceTarget === 'import') clearVoiceSession();
		const { session, previous } = replaceImportSessionWithUrl($state.snapshot(importSession), url);
		importSession = session;
		openImport();
		if (previous) {
			notify('Recipe link loaded. Undo to restore your previous import.', () => {
				if (voiceTarget === 'import') clearVoiceSession();
				importSession = cloneImportSession(previous);
				resumeDialog = '';
				error = '';
				modal = 'import';
			});
		}
	}
	async function captureImport(
		input: { url?: string; prompt: string; image?: string },
		signal: AbortSignal
	) {
		const explicitUrl = input.url?.trim() || undefined;
		const trimmedPrompt = input.prompt.trim();
		const standaloneUrl = !input.image
			? explicitUrl
				? !trimmedPrompt
					? explicitUrl
					: undefined
				: isStandaloneRecipeUrl(trimmedPrompt)
					? trimmedPrompt
					: undefined
			: undefined;
		if (standaloneUrl) {
			if (!user) {
				openAuthentication();
				notify(
					managedAuth
						? 'Sign in through your organization to import recipes.'
						: 'Create an account or sign in to import recipes.'
				);
				resumeDialog = 'import';
				return null;
			}
			const useHost = Boolean(chatGPT.host && !kitchen.preferences.usePersonalAI);
			const connected = !useHost && hasPersonalAIReady();
			return request(
				'/api/recipe-import',
				{
					url: standaloneUrl,
					...(useHost && chatGPT.host
						? {
								usePersonalAI: false,
								provider: 'chatgpt',
								model: chatGPT.host.model,
								connectionId: HOST_CONNECTION_ID
							}
						: connected
							? {
									usePersonalAI: true,
									...(kitchen.preferences.provider === 'chatgpt'
										? { connectionId: kitchen.preferences.chatgptAccountId }
										: { apiKey }),
									provider: kitchen.preferences.provider,
									model: kitchen.preferences.model,
									reasoning: kitchen.preferences.reasoning
								}
							: { usePersonalAI: true })
				},
				'POST',
				signal
			);
		}
		if (!(await needAI())) {
			recordAIContinuation({ kind: 'import' });
			return null;
		}
		if (input.image && !usingHostAI) {
			await ensureModelCatalog();
			if (!usingHostAI && connectionModel.selectedModel?.vision === false) {
				resumeDialog = 'import';
				void openSettings(true);
				notify(
					'Your selected model accepts text only and cannot read photos. Choose a model with image input in Settings.'
				);
				return null;
			}
		}
		return ai('capture', input, signal);
	}
	function saveImportedRecipe(recipe: Recipe) {
		const previousPage = page;
		const previousQuery = query;
		const previousFilter = filter;
		const applied = applyImportedRecipeSave(
			$state.snapshot(kitchen),
			$state.snapshot(importSession),
			recipe
		);
		kitchen.recipes = applied.nextRecipes;
		if (voiceTarget === 'import') clearVoiceSession();
		importSession = applied.nextSession;
		if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
		resumeDialog = '';
		modal = '';
		selectedDetailTab = 'recipe';
		selected = applied.saved;
		page = 'saved';
		query = '';
		filter = 'For you';
		notify(
			applied.saved.nutritionStale
				? 'Recipe saved to your collection. Refresh its nutrition estimate.'
				: 'Recipe saved to your collection.',
			() => {
				const rolledBack = applied.rollback($state.snapshot(kitchen));
				if (!rolledBack.ok) {
					notify('Your kitchen changed again. Review the current values before editing.');
					return;
				}
				if (voiceTarget === 'import') clearVoiceSession();
				kitchen = rolledBack.kitchen;
				if (selected?.id === applied.saved.id) {
					selected = null;
					selectedMealServings = undefined;
				}
				if (editingRecipeMode === 'edit' && editingRecipe?.id === applied.saved.id) {
					editingRecipe = null;
					editingRecipeMode = 'edit';
				}
				importSession = rolledBack.session;
				resumeDialog = '';
				error = '';
				page = previousPage;
				query = previousQuery;
				filter = previousFilter;
				modal = 'import';
			}
		);
	}
	async function exportKitchen() {
		await runExportKitchenWorkflow({
			isExporting: () => exporting,
			setExporting: (next) => {
				exporting = next;
			},
			commitInlineEdits,
			getUser: () => (user ? ($state.snapshot(user) as User) : null),
			getState: () => $state.snapshot(kitchen) as AppState,
			isReady: () => ready,
			isManagedAuth: () => managedAuth,
			isKitchenLoaded: () => kitchenLoaded,
			stageKitchen: (sanitized) => {
				const sanitizedJson = JSON.stringify(sanitized);
				const isSyncEcho =
					(pendingSyncEchoJson !== null && sanitizedJson === pendingSyncEchoJson) ||
					(unmodifiedSyncEchoJson !== null && sanitizedJson === unmodifiedSyncEchoJson);
				if (!isSyncEcho) {
					pendingSyncEchoJson = null;
					unmodifiedSyncEchoJson = null;
				}
				kitchenSync?.stage(sanitized, isSyncEcho ? { echo: true } : undefined);
			},
			isOnline: () => online && navigator.onLine,
			getPendingSnapshot: () => kitchenSync?.snapshot() ?? null,
			getQuarantined: () => kitchenSync?.quarantined(),
			hasPendingSync: () => pendingSync,
			getStorage: () => safeBrowserStorage('localStorage'),
			fetcher: fetch,
			download: downloadExportFile,
			notify
		});
	}
	async function deleteAccount(event: SubmitEvent) {
		event.preventDefault();
		if (managedAuth) return;
		error = '';
		if (validatePassword(deletePassword, 'delete')) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		busy = true;
		try {
			syncing = true;
			clearTimeout(saveTimer);
			await writeChain;
			await request('/api/auth', { action: 'deleteAccount', password: deletePassword });
			if (user) {
				try {
					const store = safeBrowserStorage('localStorage');
					if (store) {
						const encodedId = encodeURIComponent(user.id);
						for (const key of Object.keys(store)) {
							if (
								key.startsWith('flavorithm-') &&
								(key.includes(`:${user.id}:`) || key.includes(`:${encodedId}:`))
							)
								store.removeItem(key);
						}
					}
				} catch {
					// Ignore blocked browser storage when clearing account keys.
				}
			}
			resetIdentitySessionState();
			try {
				safeBrowserStorage('localStorage')?.removeItem('flavorithm-last-account');
			} catch {
				// Ignore blocked browser storage.
			}
			user = null;
			clearHouseholdRosterState();
			deletePassword = '';
			resetAccountForms(null);
			stateEtag = null;
			kitchen = createInitialState();
			cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
			clearGuestData(localStorage);
			quarantineLegacyKitchen(localStorage);
			syncing = false;
			modal = '';
			notify('Your account and personal data have been deleted.');
		} catch (e) {
			error = (e as Error).message;
			syncing = false;
			await tick();
			focusFirstInvalid(dialogFormEl);
		} finally {
			busy = false;
		}
	}
	async function sendEmailVerification() {
		if (!user || user.emailVerified || !capabilities.emailDelivery) return;
		verificationBusy = true;
		error = '';
		try {
			await request('/api/auth', { action: 'requestEmailVerification' });
			await refreshAuth();
			notify('If your email needs verification, a link is on its way.');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			verificationBusy = false;
		}
	}
	async function saveAccountProfile(event: SubmitEvent) {
		event.preventDefault();
		if (!user || managedAuth) return;
		const nextName = profileName.trim();
		const nextEmail = profileEmail.trim();
		const emailChanged = nextEmail.toLowerCase() !== user.email.toLowerCase();
		profileError = '';
		error = '';
		const nameErr = validateRegistrationName(profileName);
		const emailErr = validateEmail(profileEmail, 'register');
		const passErr = emailChanged
			? !profileCurrentPassword
				? 'Enter your current password to change your email address.'
				: validatePassword(profileCurrentPassword, 'login')
			: '';
		if (nameErr || emailErr || passErr) {
			profileSubmitted = true;
			await tick();
			focusFirstInvalid(profileFormEl);
			return;
		}
		profileSubmitted = false;
		profileBusy = true;
		try {
			const result = await request('/api/auth', {
				action: 'updateAccountProfile',
				name: nextName,
				email: nextEmail,
				...(emailChanged ? { currentPassword: profileCurrentPassword } : {})
			});
			user = result.user;
			try {
				localStorage.setItem('flavorithm-last-account', JSON.stringify(result.user));
			} catch {}
			resetAccountForms(result.user);
			notify(
				emailChanged
					? 'Account email updated. Other sessions have been signed out and verification has been reset.'
					: 'Display name updated.'
			);
		} catch (e) {
			profileError = (e as Error).message;
			await tick();
			focusFirstInvalid(profileFormEl);
		} finally {
			profileBusy = false;
		}
	}
	async function submitPasswordChange(event: SubmitEvent) {
		event.preventDefault();
		if (!user || managedAuth) return;
		passwordError = '';
		error = '';
		const curErr = validatePassword(currentPassword, 'login');
		const nextErr = validatePassword(newPassword, 'register');
		const confirmErr =
			confirmNewPassword !== newPassword
				? 'New passwords do not match.'
				: validatePassword(confirmNewPassword, 'register');
		if (curErr || nextErr || confirmErr) {
			passwordSubmitted = true;
			await tick();
			focusFirstInvalid(passwordFormEl);
			return;
		}
		passwordSubmitted = false;
		passwordBusy = true;
		try {
			const result = await request('/api/auth', {
				action: 'changePassword',
				currentPassword,
				newPassword
			});
			user = result.user;
			currentPassword = '';
			newPassword = '';
			confirmNewPassword = '';
			notify('Password updated. Other sessions have been signed out.');
		} catch (e) {
			passwordError = (e as Error).message;
			await tick();
			focusFirstInvalid(passwordFormEl);
		} finally {
			passwordBusy = false;
		}
	}
	async function recover(event: SubmitEvent) {
		event.preventDefault();
		if (managedAuth) {
			openAuthentication();
			return;
		}
		if (modal !== 'reset' && !capabilities.emailDelivery) {
			error =
				'Email recovery is unavailable on this server. Reset the password with npm run auth:reset-password.';
			return;
		}
		error = '';
		const fieldErr =
			modal === 'reset' ? validatePassword(password, 'reset') : validateEmail(email, 'recover');
		if (fieldErr) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		busy = true;
		try {
			if (modal === 'reset') {
				await request('/api/auth', { action: 'resetPassword', token: resetToken, password });
				password = '';
				resetToken = '';
				modal = 'auth';
				authMode = 'login';
				notify('Password reset. Sign in with your new password.');
			} else {
				await request('/api/auth', { action: 'requestPasswordReset', email });
				notify('If an account exists, a reset link is on its way.');
				modal = 'auth';
				authMode = 'login';
			}
		} catch (e) {
			error = (e as Error).message;
			await tick();
			focusFirstInvalid(dialogFormEl);
		} finally {
			busy = false;
		}
	}
	async function leaveHousehold() {
		busy = true;
		householdBusy = true;
		error = '';
		let leftHousehold = false;
		try {
			syncing = true;
			clearTimeout(saveTimer);
			await flushKitchen();
			await runHouseholdTransition({
				mutateHousehold: () => request('/api/household', { action: 'leave' }),
				onMutated: () => {
					leftHousehold = true;
					kitchenSync?.clearContext();
					clearPendingAIState();
					clearAIConnectionState();
					clearHouseholdViewState();
					stateEtag = null;
					kitchen = createNewUserState();
					joinCode = '';
					inviteCode = '';
					currentInviteId = '';
					memberToRemove = null;
				},
				refreshAuth,
				fetchState: () => request('/api/state'),
				adoptState: (data) => adoptKitchen(data.state || createNewUserState()),
				applyRoster: applyHouseholdRoster
			});
			syncing = false;
			modal = '';
			notify('You now have your own kitchen.');
		} catch (e) {
			syncing = false;
			if (leftHousehold) modal = 'household';
			error = (e as Error).message;
		} finally {
			syncing = false;
			busy = false;
			householdBusy = false;
		}
	}

	async function exportList() {
		if (!kitchen.shopping.length) return;
		const text = kitchen.shopping
			.map((i) => `${i.checked ? '✓' : '☐'} ${i.quantity} ${i.unit} ${i.name}`)
			.join('\n');
		const shareData = { title: 'Shopping list', text };
		if (
			typeof navigator.share === 'function' &&
			(typeof navigator.canShare !== 'function' || navigator.canShare(shareData))
		) {
			try {
				await navigator.share(shareData);
				return;
			} catch (e) {
				if ((e as { name?: string })?.name === 'AbortError') return;
			}
		}
		if (typeof navigator.clipboard?.writeText === 'function') {
			try {
				await navigator.clipboard.writeText(text);
				notify('Shopping list copied.');
				return;
			} catch {
				/* Fall back to file download when clipboard access is unavailable. */
			}
		}
		downloadExportFile(text, 'flavorithm-shopping.txt', 'text/plain');
	}
	async function internetSearch(event?: SubmitEvent) {
		event?.preventDefault();
		if (!capabilities.recipeSearch) {
			error = 'Web recipe search is not configured for this kitchen.';
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		if (!user) {
			openAuthentication();
			return;
		}
		const current = startAIRequest();
		busy = true;
		error = '';
		try {
			const result = await ai(
				'search',
				{ prompt: (prompt.trim() || 'seasonal weeknight recipes').slice(0, 2000) },
				current.signal
			);
			if (current.signal.aborted) return;
			searchResults = result.results;
		} catch (e) {
			if (current.signal.aborted) {
				if (!error) error = 'Request cancelled.';
				return;
			}
			error = (e as Error).message;
			await tick();
			focusFirstInvalid(dialogFormEl);
		} finally {
			if (aiController === current) {
				aiController = undefined;
				busy = false;
			}
		}
	}
	function handleWindowKeydown(e: KeyboardEvent) {
		runEscapeKeydownWorkflow({
			key: e.key,
			defaultPrevented: e.defaultPrevented,
			preventDefault: () => e.preventDefault(),
			modal,
			hasSelected: Boolean(selected),
			hasEditingRecipe: Boolean(editingRecipe),
			butlerOpen,
			mobileNav,
			hasPantryDraft: Boolean(pantryDraft),
			page,
			hasEditingShopping: Boolean(editingShoppingId),
			cancelPantryEdit,
			closeMobileNav: () => {
				mobileNav = false;
			},
			closeDialog,
			closeEditingRecipe: () => {
				editingRecipe = null;
				editingRecipeMode = 'edit';
			},
			closeSelectedRecipe: () => {
				if (busy) cancelAIRequest();
				selected = null;
				selectedMealServings = undefined;
				selectedDetailTab = 'recipe';
			},
			cancelEditingShoppingItem
		});
	}
</script>

{#snippet voiceSession()}
	{#if voiceBusy}<div class="voice-session" bind:this={voiceSessionEl} in:revealMotion>
			<p role="status" aria-live="polite">
				{voiceStarting
					? 'Opening microphone…'
					: voiceState === 'recording'
						? 'Listening… up to 2 minutes'
						: 'Transcribing…'}
			</p>
			<div class="dialog-actions">
				{#if voiceState === 'recording'}<button
						bind:this={voiceStopButton}
						type="button"
						class="primary"
						onclick={() => voiceCapture?.stop()}>Stop recording</button
					>{/if}<button
					bind:this={voiceCancelButton}
					type="button"
					class="secondary"
					onclick={() => clearVoiceSession()}>Cancel voice</button
				>
			</div>
		</div>{:else if voiceRetained}<div
			class="voice-session voice-recovery"
			bind:this={voiceSessionEl}
			in:revealMotion
		>
			<p class="voice-error-copy" role="alert">
				{voiceError || 'Voice transcription failed. Your recording is ready to retry.'}
			</p>
			<p class="voice-recovery-note">
				Your recording is kept in this tab so you can retry without speaking again.
			</p>
			<div class="dialog-actions voice-recovery-actions">
				<button
					bind:this={voiceRetryButton}
					class="primary"
					type="button"
					onclick={() => {
						void retryVoiceTranscription();
					}}><RefreshCw size={16} /> Retry transcription</button
				><button class="secondary" type="button" onclick={openVoiceSettings}
					><Settings size={16} /> Open Settings</button
				><button class="text-button" type="button" onclick={discardVoiceRecording}
					>Discard recording</button
				>
			</div>
		</div>{/if}
{/snippet}

{#if ready}
	<div inert={!!modal || !!selected || !!editingRecipe}>
		<ButlerChat
			bind:this={butlerChat}
			bind:open={butlerOpen}
			{kitchen}
			owner={`${user?.id ?? 'guest'}:${user?.householdId ?? ''}`}
			request={askButler}
			apply={applyButler}
			userName={user?.name ?? ''}
			syncing={sendingSync}
			{pendingSync}
		/>
	</div>
{/if}

<svelte:head
	><title>{nav.find((item) => item.id === page)?.name || 'Discover'} · Flavorithm</title
	></svelte:head
>
<svelte:window onkeydown={handleWindowKeydown} />
<ScanPhotoInput
	bind:inputEl={imageInput}
	inert={(!!modal && modal !== 'pantry') || !!selected || !!editingRecipe || butlerOpen}
	onchange={scan}
	disabled={scanBusy || busy || voiceBusy}
/>
<a
	class="skip-link"
	inert={!!modal || !!selected || !!editingRecipe || butlerOpen}
	href="#kitchen-content">Skip to kitchen content</a
>
<div class="app-shell" inert={!!modal || !!selected || !!editingRecipe || butlerOpen}>
	{#if mobileNav}<button
			class="nav-backdrop"
			aria-label="Dismiss navigation"
			onclick={() => (mobileNav = false)}
			transition:backdropMotion|global
		></button>{/if}
	<KitchenSidebar
		{nav}
		{page}
		bind:mobileNav
		bind:dark={kitchen.preferences.dark}
		shopping={kitchen.shopping}
		{user}
		{managedAuth}
		onNavigate={navigate}
		onOpenHousehold={household}
		onOpenSettings={() => openSettings()}
		onOpenAuth={openAuthentication}
	/>
	<main id="kitchen-content" tabindex="-1">
		<KitchenTopbar
			pageName={nav.find((n) => n.id === page)?.name || 'Discover'}
			bind:mobileNav
			bind:dark={kitchen.preferences.dark}
			{user}
			onOpenHousehold={household}
			onOpenAuth={openAuthentication}
		/>
		<div class="main-content">
			{#if user}<SyncStatus
					{kitchen}
					{online}
					ready={syncReady}
					pending={pendingSync}
					syncing={sendingSync}
					{conflicts}
					error={syncErrors}
					retry={() => {
						void reconnectKitchen();
					}}
					resolve={(choice) => {
						void retrySync(choice, reviewedEtag);
					}}
					exportPending={exportPendingChanges}
				/>{/if}
			{#if showStarter && hasSampleRecords}<div class="starter-note">
					<span><Sparkles size={14} /> Sample kitchen</span><button onclick={freshKitchen}
						>Clear sample data</button
					><button
						aria-label="Dismiss sample kitchen notice"
						onclick={() => {
							showStarter = false;
							localStorage.setItem('flavorithm-started', 'yes');
						}}><X size={13} /></button
					>
				</div>{/if}
			{#if page === 'discover' || page === 'saved'}
				<section class="page-heading" in:revealMotion|global={{ y: 16, duration: 450 }}>
					<div>
						<h1>
							<span class="desktop-title"
								>{page === 'saved' ? 'Your recipe collection' : 'Discover recipes'}</span
							><span class="mobile-title">{page === 'saved' ? 'Saved recipes' : 'Recipes'}</span
							><span class="heading-spark" aria-hidden="true">✴</span>
						</h1>
					</div>
					<button
						class="text-button taste-note"
						aria-label="Recipe preferences"
						onclick={openOnboarding}
						><span class="preference-label">Preferences</span><SlidersHorizontal
							size={18}
						/></button
					>
				</section>
				{#if page === 'discover'}<div class="mobile-pantry-actions">
						<button class="secondary" type="button" onclick={() => (modal = 'pantry')}
							><Plus size={18} />Ingredients</button
						>
						<button
							class="secondary"
							type="button"
							aria-label="Scan ingredients from a photo"
							aria-busy={scanBusy}
							disabled={scanBusy || busy || voiceBusy}
							onclick={openPantryPhotoScan}><Camera size={19} /></button
						>
						<button
							class="secondary"
							type="button"
							aria-label="Dictate ingredients"
							disabled={busy || voiceBusy}
							onclick={dictate}><Mic size={19} /></button
						>
					</div>{/if}
				{#if page === 'discover'}<section
						class="inspiration-banner"
						in:revealMotion|global={{ y: 20, delay: 100, duration: 500 }}
					>
						<div class="banner-copy">
							<h2>What’s in your kitchen?</h2>
							<p>Add ingredients to inspire your recipes.</p>
							<div class="banner-actions">
								<button class="cream-button" type="button" onclick={() => (modal = 'pantry')}
									><Plus size={17} /> Add your ingredients <ArrowRight size={17} /></button
								><button
									class="banner-icon"
									type="button"
									aria-label="Scan ingredients from a photo"
									aria-busy={scanBusy}
									disabled={scanBusy || busy || voiceBusy}
									onclick={openPantryPhotoScan}><Camera size={20} /></button
								><button
									class="banner-icon"
									type="button"
									aria-label="Dictate ingredients"
									disabled={busy || voiceBusy}
									onclick={dictate}><Mic size={20} /></button
								>
							</div>
						</div>
						<div class="banner-visual">
							<img
								src="https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=800&q=85"
								alt="A colorful bowl of fresh vegetables and greens"
							/><span class="visual-spark">✳</span>
						</div>
					</section>
					{#if scanBusy}<ScanStatusBanner oncancel={() => cancelScan()} />{/if}{/if}
				<section class="recipe-section">
					<div class="section-heading">
						<div>
							<h2>
								{page === 'saved' ? 'Saved recipes' : 'Recipe ideas'}<span
									class="small-spark"
									aria-hidden="true">✷</span
								>
							</h2>
						</div>
						<div class="recipe-actions">
							<button class="secondary" onclick={openNewRecipe}><Plus size={17} />New recipe</button
							>
							<button class="secondary" onclick={() => openImport()}
								><Plus size={17} />Import</button
							>
							<button
								class="primary"
								onclick={() => {
									modal = 'generate';
									error = '';
								}}><Sparkles size={17} /> Generate</button
							>
						</div>
					</div>
					<div class="recipe-toolbar">
						<RecipeFilterToolbar
							{page}
							bind:filter
							bind:query
							bind:showHiddenRecipes
							bind:lastActivePill
							onSelectFilter={() => {
								priorityPantryIds = [];
							}}
						/>
					</div>
					{#if filter === PANTRY_FILTER}
						<div class="discover-pantry-bar">
							<span>
								{#if activePriorityPantry.length}
									Prioritizing expiring ingredients: <b
										>{activePriorityPantry.map((item) => item.name).join(', ')}</b
									>
								{:else}
									Showing local recipes matching your stocked pantry ingredients.
								{/if}
							</span>
							<div class="discover-pantry-actions">
								{#if activePriorityPantry.length}<button
										class="text-button"
										onclick={() => (priorityPantryIds = [])}>All pantry matches</button
									>{/if}
								<button
									class="secondary"
									onclick={() => {
										modal = 'generate';
										error = '';
									}}><Sparkles size={16} /> Generate with AI</button
								>
							</div>
						</div>
					{/if}
					<div class="recipe-grid">
						{#each recipes as recipe, i (recipe.id)}<article
								class="recipe-card"
								animate:flip={{ duration: motionDuration(250) }}
								in:revealMotion|global={{ y: 20, duration: 400, delay: Math.min(i * 65, 350) }}
							>
								<div class="recipe-image">
									<button
										class="image-open"
										onclick={() => {
											selectedMealServings = undefined;
											selectedDetailTab = 'recipe';
											selected = recipe;
										}}
										aria-label={`Open ${recipe.title}`}
										><img
											src={recipe.image || recipePlaceholder(recipe)}
											onerror={(event) => recipeImageError(event, recipe)}
											alt={recipe.title}
											loading={recipeCardCoverLoading(i)}
										/></button
									><button
										class:saved={recipe.saved}
										class="save-recipe"
										onclick={() => saveRecipe(recipe)}
										aria-label={recipe.saved ? 'Unsave recipe' : 'Save recipe'}
										><Bookmark size={18} fill={recipe.saved ? 'currentColor' : 'none'} /></button
									>
								</div>
								<div class="recipe-info">
									<div class="recipe-kicker">
										{recipe.cuisine}<span>
											{recipe.rating ? `★ ${recipe.rating.toFixed(1)}` : ''}</span
										>
									</div>
									<button
										class="recipe-title"
										onclick={() => {
											selectedMealServings = undefined;
											selectedDetailTab = 'recipe';
											selected = recipe;
										}}>{recipe.title}<ArrowUpRight size={18} /></button
									>
									<p>{recipe.description}</p>
									{#if recipe.hidden || recipe.tags.length}<ul class="recipe-tags">
											{#if recipe.hidden}<li class="recipe-badge">Hidden</li>{/if}
											{#each recipe.tags as tag}<li class="recipe-badge">{tag}</li>{/each}
										</ul>{/if}
									<div class="recipe-meta">
										<span><Clock size={14} />{recipe.time} min</span>{#if recipe.difficulty}<span
												><ChefHat size={14} />{recipe.difficulty}</span
											>{/if}<span class="pantry-match"
											><Leaf size={13} />{recipe.ingredients.filter((i) =>
												availablePantryNames.has(normalizeName(i.name))
											).length} in your pantry</span
										>
									</div>
								</div>
							</article>{/each}
					</div>
					{#if !recipes.length}{#if page === 'saved' && !kitchen.recipes.some((r) => r.saved && !r.hidden)}<div
								class="empty-state"
							>
								<Heart size={36} />
								<h2>No saved recipes yet</h2>
								<p>Tap the bookmark on any recipe to keep it close, or add your own.</p>
								<button type="button" class="secondary" onclick={openNewRecipe}
									><Plus size={17} />New recipe</button
								>
							</div>{:else if activeRecipeFilters}<div class="empty-state filtered-recipe-empty">
								<Heart size={36} />
								<h2>
									{page === 'saved' ? 'No matching saved recipes' : 'No matching recipes'}
								</h2>
								<p>
									{page === 'saved'
										? 'Your current search or filters hid your saved recipes.'
										: filter === PANTRY_FILTER
											? 'No local recipes match those pantry ingredients yet. Reset filters or generate with AI.'
											: 'No recipes match your current search or filters.'}
								</p>
								<button type="button" class="secondary" onclick={resetRecipeFilters}
									>Reset filters</button
								>
							</div>{:else}<div class="empty-state">
								<Heart size={36} />
								<h2>No recipes found</h2>
								<p>Add a new recipe, import a link, or generate ideas to get started.</p>
								<button type="button" class="secondary" onclick={openNewRecipe}
									><Plus size={17} />New recipe</button
								>
							</div>{/if}{/if}{#if capabilities.recipeSearch}<button
							class="browse-link"
							onclick={() => {
								modal = 'search';
								error = '';
							}}>Find recipes online <ArrowUpRight size={16} /></button
						>{/if}
				</section>
			{:else if page === 'pantry'}
				<PantryView
					bind:pantry={kitchen.pantry}
					bind:pantryFilter
					bind:pantryQuery
					bind:pantryCategory
					bind:pantryDraft
					{hasSampleRecords}
					{scanBusy}
					{busy}
					{voiceBusy}
					onOpenAddModal={() => (modal = 'pantry')}
					onRestock={(ids) => restockPantryItems(ids)}
					onClearSample={freshKitchen}
					onScanPhotoClick={openPantryPhotoScan}
					onCancelScan={() => cancelScan()}
					onDictate={dictate}
					onUseFirst={useFirstIngredients}
					onCookFromPantry={cookFromPantry}
				>
					{#snippet expiryFilters()}
						<div class="expiry-filters" role="group" aria-label="Filter pantry by expiry">
							<PantryExpiryToggles pantry={kitchen.pantry} bind:pantryFilter />
						</div>
					{/snippet}
				</PantryView>
			{:else if page === 'planner'}
				<MealPlanner
					recipes={kitchen.recipes}
					meals={kitchen.meals}
					{recipesById}
					mealBuckets={plannerMeals}
					bind:weekOffset
					bind:cookedHistoryLimit
					bind:calendarGrid
					onPlanMeal={(slotTarget) => openRecipePicker(slotTarget)}
					onShowCurrentWeek={showCurrentWeek}
					onShopWeek={(weekRecipes, weekMeals, sourceKey) =>
						shoppingFor(weekRecipes, weekMeals, sourceKey)}
					onEmptyWeekShop={() => notify('Plan a meal first to build your weekly shopping list.')}
					onOpenRecipe={(recipe, servings) => {
						selectedMealServings = servings;
						selectedDetailTab = 'recipe';
						selected = recipe;
					}}
					onEditMeal={editPlannedMeal}
					onCookMeal={openCookDialog}
					onRemoveMeal={removePlannedMeal}
					onUseLeftover={consumeLeftoverServing}
					onClearLeftovers={clearMealLeftovers}
				/>
			{:else if page === 'shopping'}
				<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
					<div>
						<h1>Shopping list<span class="heading-spark" aria-hidden="true">✴</span></h1>
						<p>
							Generated rows show their recipe or meal-plan source. Editing a row keeps your changes
							visible until that source is refreshed.
						</p>
					</div>
					<button class="secondary" disabled={!kitchen.shopping.length} onclick={exportList}
						><Share2 size={17} /> Share list</button
					>
				</section>
				<div class="shopping-layout">
					<div>
						<div class="section-line">
							<h2>Items to buy</h2>
							<span class="muted">{checkedCount} of {kitchen.shopping.length} purchased</span>
						</div>
						<div
							class="shopping-progress"
							role="progressbar"
							aria-label="Shopping progress"
							aria-valuemin={0}
							aria-valuemax={kitchen.shopping.length}
							aria-valuenow={checkedCount}
						>
							<span
								style={`width:${kitchen.shopping.length ? (checkedCount / kitchen.shopping.length) * 100 : 0}%`}
							></span>
						</div>
						<div class="shopping-filters" role="group" aria-label="Filter shopping list">
							{#each [{ id: 'all' as const, label: 'Show all', count: kitchen.shopping.length }, { id: 'unpurchased' as const, label: 'Hide purchased', count: checkedCount }] as option}<button
									type="button"
									class:active={shoppingFilter === option.id}
									aria-pressed={shoppingFilter === option.id}
									onclick={() => {
										if (option.id === 'unpurchased' && editingShoppingId) {
											const active = kitchen.shopping.find(
												(entry) => entry.id === editingShoppingId
											);
											if (active?.checked) {
												applyShoppingEdit(active);
												clearEditingShoppingState();
											}
										}
										shoppingFilter = option.id;
									}}>{option.label}<span>{option.count}</span></button
								>{/each}
						</div>
						{#if voiceTarget === 'shopping' && !modal && (voiceBusy || voiceRetained)}{@render voiceSession()}{/if}
						<form
							class="inline-add"
							onsubmit={(e) => {
								e.preventDefault();
								addShoppingQuickItem();
							}}
						>
							<Plus size={18} /><input
								aria-label="Add shopping item"
								placeholder="Anything else for the basket?"
								maxlength="2000"
								bind:value={shoppingText}
								oninput={() => {
									if (!shoppingText.trim()) shoppingVoiceInput = false;
								}}
							/><button
								bind:this={shoppingMicButton}
								type="button"
								class="icon-button"
								aria-label="Dictate shopping items"
								aria-disabled={voiceBusy || undefined}
								onclick={dictateShopping}><Mic size={18} /></button
							><button type="submit" class="text-button">Add</button>
						</form>
						{#each visibleShopping as item (item.id)}<div
								class:checked={item.checked}
								class="shopping-row"
								animate:flip={{ duration: motionDuration(200) }}
								in:revealMotion|global={{ y: 8, duration: 200 }}
								out:fadeMotion={{ duration: 120 }}
							>
								<button
									type="button"
									role="checkbox"
									aria-checked={item.checked}
									class="check-box"
									class:checked={item.checked}
									aria-label={`Mark ${item.name} ${item.checked ? 'needed' : 'purchased'}`}
									onclick={() => {
										item.checked = !item.checked;
										if (
											shoppingFilter === 'unpurchased' &&
											item.checked &&
											editingShoppingId === item.id
										) {
											applyShoppingEdit(item);
											clearEditingShoppingState();
										}
									}}
									>{#if item.checked}<Check size={16} />{/if}</button
								>
								{#if editingShoppingId === item.id && editingShoppingDraft?.id === item.id}<form
										class="shopping-edit-form"
										novalidate
										onsubmit={(e) => {
											e.preventDefault();
											void finishEditingShoppingItem(item);
										}}
									>
										<div class="shopping-item-edit">
											<input
												class="shopping-name"
												data-shopping-name={item.id}
												aria-label="Shopping item name"
												bind:value={editingShoppingDraft.name}
												maxlength="200"
												onblur={() => {
													if (editingShoppingId === item.id) applyShoppingEdit(item);
												}}
											/><small class="shopping-source">{shoppingSourceLabel(item.sourceKey)}</small>
										</div>
										<span class="shopping-quantity"
											><input
												aria-label={`Quantity of ${item.name}`}
												type="number"
												min="0.01"
												max="1000000"
												step="0.01"
												bind:value={editingShoppingDraft.quantity}
												onblur={() => {
													if (editingShoppingId === item.id) applyShoppingEdit(item);
												}}
											/><input
												aria-label={`Unit for ${item.name}`}
												bind:value={editingShoppingDraft.unit}
												maxlength="40"
												onblur={() => {
													if (editingShoppingId === item.id) applyShoppingEdit(item);
												}}
											/></span
										>
										<button type="submit" class="text-button">Done</button>
									</form>
								{:else}
									<div class="shopping-item-edit">
										<button
											type="button"
											tabindex="-1"
											class="shopping-name"
											onclick={() => (item.checked = !item.checked)}>{item.name}</button
										><small class="shopping-source">{shoppingSourceLabel(item.sourceKey)}</small>
									</div>
									<span class="shopping-quantity"
										>{item.quantity}
										{item.unit}<button
											type="button"
											class="text-button"
											data-shopping-edit={item.id}
											aria-label={`Edit ${item.name}`}
											onclick={() => void startEditingShoppingItem(item)}>Edit</button
										></span
									>
								{/if}
								<button
									type="button"
									class="icon-button"
									aria-label={`Remove ${item.name}`}
									onclick={() => removeShoppingItem(item)}><X size={15} /></button
								>
							</div>{/each}{#if !kitchen.shopping.length}<div class="empty-state">
								<ShoppingBasket size={40} />
								<h3>Your shopping list is empty</h3>
								<p>Add a recipe or shop your meal plan to make a list.</p>
								<button class="secondary" onclick={() => navigate('discover')}
									>Browse recipes <ArrowRight size={16} /></button
								>
							</div>{:else if !visibleShopping.length}<div class="shopping-complete">
								<p>
									<Check size={16} />All {checkedCount}
									{checkedCount === 1 ? 'item' : 'items'} purchased.
								</p>
								<button class="text-button" onclick={movePurchasedToPantry}
									>Put purchased items in my pantry <ArrowRight size={16} /></button
								>
							</div>{/if}
						{#if !kitchen.shopping.length || visibleShopping.length}<button
								class="text-button shopping-transfer"
								onclick={movePurchasedToPantry}
								>Put purchased items in my pantry <ArrowRight size={16} /></button
							>{/if}
					</div>
				</div>
			{/if}
		</div>
	</main>
</div>
<div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
	{scanBusy ? 'Scanning photo for ingredients…' : toast}
</div>
{#if toast}<div class="toast" transition:revealMotion|global={{ y: 25, duration: 250 }}>
		<span>✳</span>{toast}{#if toastUndo}<button class="toast-undo" onclick={toastUndo}
				>{toastActionLabel}</button
			>{/if}<button
			onclick={() => {
				toast = '';
				toastUndo = null;
				toastActionLabel = 'Undo';
			}}
			aria-label="Dismiss notification"><X size={16} /></button
		>
	</div>{/if}
{#if selected && !modal}<RecipeDetail
		recipe={selected}
		initialServings={selectedMealServings ?? selected.servings}
		bind:tab={selectedDetailTab}
		bind:completedSteps={
			() => cookingSteps[cookingSessionKey] ?? [],
			(steps) => {
				cookingSteps[cookingSessionKey] = steps;
			}
		}
		close={() => {
			if (busy) cancelAIRequest();
			selected = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}}
		save={() => saveRecipe(selected!)}
		shop={(servings) =>
			shoppingFor(
				[selected!],
				[{ id: crypto.randomUUID(), recipeId: selected!.id, date: '', slot: '', servings }],
				`recipe:${selected!.id}`
			)}
		plan={(servings) => planRecipe(selected!, servings)}
		nutrition={refreshNutrition}
		oncancel={() => cancelAIRequest()}
		edit={() => openRecipeEditor(selected!)}
		remove={() => askDeleteRecipe(selected!)}
		toggleHidden={() => toggleRecipeHidden(selected!)}
		{busy}
		rate={(n) => {
			kitchen.preferences.ratings = applyRecipeRating(selected!, kitchen.preferences.ratings, n);
			const stored = kitchen.recipes.find((item) => item.id === selected!.id);
			if (stored && stored !== selected!) {
				applyRecipeRating(stored, undefined, n);
			}
			kitchen.recipes = [...kitchen.recipes];
			notify(
				n === undefined ? 'Rating cleared.' : 'Rating saved. Future recipes will use your feedback.'
			);
		}}
	/>{/if}
{#if editingRecipe}{#key editingRecipe.id}<RecipeEditor
			recipe={editingRecipe}
			mode={editingRecipeMode}
			canUploadCover={Boolean(user) && online}
			cancel={() => {
				editingRecipe = null;
				editingRecipeMode = 'edit';
			}}
			save={saveEditedRecipe}
		/>{/key}{/if}
{#if modal}<div class="modal-backdrop" transition:backdropMotion|global>
		{#key modal}
			<div
				class="flavor-dialog"
				class:onboarding-dialog={modal === 'onboarding'}
				use:focusTrap
				class:wide={modal === 'settings' ||
					modal === 'pickRecipe' ||
					modal === 'import' ||
					modal === 'editMeal' ||
					modal === 'cookMeal'}
				class:capture-dialog={modal === 'import'}
				role="dialog"
				aria-labelledby={modal === 'import' ? 'recipe-import-title' : undefined}
				aria-modal="true"
				aria-label={dialogNames[modal] || 'Kitchen dialog'}
				tabindex="-1"
				transition:dialogMotion|global
			>
				{#if modal === voiceTarget && (voiceTarget !== 'import' || !isReviewingImportDraft(importSession)) && (voiceBusy || voiceRetained)}{@render voiceSession()}{/if}

				<button
					class="icon-button dialog-close"
					onclick={() => {
						closeDialog();
					}}
					aria-label="Close dialog"><X size={21} /></button
				>
				{#if modal === 'import'}<RecipeImport
						bind:session={importSession}
						visionSupported={usingHostAI || connectionModel.selectedModel?.vision !== false}
						opensettings={() => {
							resumeDialog = 'import';
							void openSettings(true);
						}}
						capture={captureImport}
						save={saveImportedRecipe}
						dictate={dictateRecipe}
						{voiceBusy}
					/>
				{:else if modal === 'onboarding'}
					<OnboardingModal
						bind:quizTime
						bind:quizComplexity
						bind:quizCuisines
						bind:quizDiet
						bind:quizAllergies
						{cuisineChoices}
						bind:formEl={dialogFormEl}
						onsubmit={finishOnboarding}
						ondismiss={dismissOnboarding}
					/>
				{:else if modal === 'pantry'}
					<PantryAddModal
						bind:pantryInput
						{formSubmitted}
						{scanBusy}
						{busy}
						{voiceBusy}
						bind:stagedScanFile
						bind:formEl={dialogFormEl}
						onsubmit={addIngredients}
						oncancelscan={() => cancelScan()}
						onscanstaged={(file) => scanPantryPhoto(file)}
						ondictate={dictate}
						onchoosephoto={openPantryPhotoScan}
					/>
				{:else if modal === 'auth' || ((modal === 'delete' || modal === 'recover' || modal === 'reset') && !managedAuth)}
					<AuthModals
						modal={modal as 'auth' | 'delete' | 'recover' | 'reset'}
						bind:authMode
						{managedAuth}
						{providerLoginUrl}
						emailDelivery={capabilities.emailDelivery}
						bind:name
						bind:email
						bind:password
						bind:deletePassword
						bind:error
						{busy}
						bind:formSubmitted
						bind:formEl={dialogFormEl}
						onAuthenticate={authenticate}
						onDeleteAccount={deleteAccount}
						onRecover={recover}
						onOpenRecover={() => {
							modal = 'recover';
							formSubmitted = false;
							error = '';
						}}
						onBackToSignIn={() => {
							modal = 'auth';
							authMode = 'login';
							formSubmitted = false;
							error = '';
						}}
						onToggleAuthMode={() => {
							authMode = authMode === 'register' ? 'login' : 'register';
							formSubmitted = false;
							error = '';
						}}
					/>
				{:else if modal === 'generate' || modal === 'taste' || modal === 'search'}
					<RecipeDiscoveryModals
						modal={modal as 'generate' | 'taste' | 'search'}
						bind:prompt
						bind:preferences={kitchen.preferences}
						recipes={kitchen.recipes}
						recipeSearchAvailable={capabilities.recipeSearch}
						{searchResults}
						omittedModel={!usingHostAI && connectionModel.modelOmitted
							? kitchen.preferences.model
							: ''}
						{error}
						{busy}
						bind:formEl={dialogFormEl}
						onGenerate={generate}
						onSearch={internetSearch}
						onCancel={cancelAIRequest}
						onOpenImport={() => openImport()}
						onImportUrl={importRecipe}
						onOpenOnboarding={openOnboarding}
					/>
				{:else if modal === 'settings'}
					<SettingsModal
						{themes}
						bind:preferences={kitchen.preferences}
						{user}
						{managedAuth}
						{providerLogoutUrl}
						emailDelivery={capabilities.emailDelivery}
						{verificationBusy}
						bind:profileName
						bind:profileEmail
						bind:profileCurrentPassword
						{profileBusy}
						bind:profileError
						bind:profileSubmitted
						bind:profileFormEl
						bind:currentPassword
						bind:newPassword
						bind:confirmNewPassword
						{passwordBusy}
						bind:passwordError
						bind:passwordSubmitted
						bind:passwordFormEl
						bind:voiceProvider
						bind:voiceModel
						bind:voiceApiKey
						{localVoiceAvailable}
						bind:apiKey
						{providers}
						{accountModels}
						{chatGPT}
						{activeChatGPTAccount}
						{connectionBusy}
						{catalogLoading}
						{catalogError}
						{chatGPTAuthorizationUrl}
						{chatGPTDevice}
						{hasSampleRecords}
						{error}
						{deferredInstall}
						onOpenOnboarding={openOnboarding}
						onSendEmailVerification={sendEmailVerification}
						onSaveAccountProfile={saveAccountProfile}
						onSubmitPasswordChange={submitPasswordChange}
						onCancelChatGPTDevice={cancelChatGPTDevice}
						onCopyChatGPTDeviceCode={copyChatGPTDeviceCode}
						onSelectProvider={(id) => changeConnection(id)}
						onSelectAccount={() => changeConnection()}
						onConnectChatGPT={connectChatGPT}
						onDisconnectChatGPT={disconnectChatGPT}
						onRefreshAI={refreshAISettings}
						onOpenAuth={openAuthentication}
						onOverrideAI={() => {
							void loadModelCatalog();
						}}
						onClearSample={freshKitchen}
						onExportKitchen={exportKitchen}
						onOpenDeleteAccount={() => {
							modal = 'delete';
							error = '';
						}}
						onLogout={logout}
						onDone={() => {
							closeDialog();
							notify('Preferences saved.');
						}}
					/>
				{:else if modal === 'household'}
					<HouseholdModal
						{user}
						{members}
						{householdInvites}
						{canManageHousehold}
						{householdBusy}
						{inviteCode}
						bind:joinCode
						{error}
						{formSubmitted}
						bind:formEl={dialogFormEl}
						onAskRemoveMember={askRemoveMember}
						onCreateInvite={invite}
						onRevokeInvite={revokeInvite}
						onCopyInviteCode={() => {
							navigator.clipboard
								.writeText(inviteCode)
								.then(() => notify('Invite code copied.'))
								.catch(() => notify('Select and copy the code manually.'));
						}}
						onJoin={join}
						onOpenLeave={() => {
							modal = 'leave';
							error = '';
						}}
					/>
				{:else if modal === 'confirmJoin'}
					<h2>Replace your personal kitchen?</h2>
					<p class="muted">
						Joining this household will replace your current personal kitchen, including any saved
						recipes, cover photos, pantry items, planned meals, and shopping list. Download a backup
						first if you want to keep a copy.
					</p>
					<button class="secondary full" disabled={householdBusy} onclick={exportKitchen}
						><Download size={17} /> Export backup</button
					>
					{#if error}<p class="error" role="alert">{error}</p>{/if}
					<div class="dialog-actions">
						<button
							class="secondary"
							disabled={householdBusy}
							onclick={() => {
								error = '';
								modal = 'household';
							}}>Cancel</button
						><button
							class="primary danger-action"
							disabled={householdBusy}
							onclick={() => join(true)}>{householdBusy ? 'Joining…' : 'Replace kitchen'}</button
						>
					</div>
				{:else if modal === 'removeMember'}
					<h2>Remove household member?</h2>
					<p class="muted">
						{memberToRemove?.name} will lose access to this shared kitchen. Their account will remain
						active.
					</p>
					{#if error}<p class="error" role="alert">{error}</p>{/if}
					<div class="dialog-actions">
						<button
							class="secondary"
							disabled={householdBusy}
							onclick={() => {
								memberToRemove = null;
								error = '';
								modal = 'household';
							}}>Keep member</button
						><button
							class="primary danger-action"
							disabled={householdBusy}
							onclick={confirmRemoveMember}>{householdBusy ? 'Removing…' : 'Remove member'}</button
						>
					</div>
				{:else if modal === 'leave'}
					{@const nextHouseholdOwner = canManageHousehold
						? members.find((member) => member.id !== user?.id)
						: undefined}
					<h2>Leave this household?</h2>
					<p class="muted">
						Leaving gives you a new personal kitchen. The shared pantry and recipes stay with your
						household. You can rejoin with a new invitation.
					</p>
					{#if nextHouseholdOwner}
						<p class="field-help" id="leave-owner-help">
							Ownership of this household will transfer to <b>{nextHouseholdOwner.name}</b>.
						</p>
					{/if}
					{#if error}<p class="error" role="alert">{error}</p>{/if}
					<div class="dialog-actions">
						<button
							class="secondary"
							disabled={busy || householdBusy}
							onclick={() => {
								error = '';
								modal = 'household';
							}}>Stay in household</button
						><button
							class="primary danger-action"
							aria-describedby={nextHouseholdOwner ? 'leave-owner-help' : undefined}
							disabled={busy || householdBusy}
							onclick={leaveHousehold}
							>{busy || householdBusy ? 'Leaving…' : 'Leave household'}</button
						>
					</div>
				{:else if modal === 'deleteRecipe'}<span class="dialog-spark">✳</span>
					<h2>Delete saved recipe?</h2>
					<p class="muted">
						{recipeToDelete?.title} will be removed from your collection. This also removes {kitchen.meals.filter(
							(meal) => meal.recipeId === recipeToDelete?.id
						).length} planned or cooked meal entries and your personal rating.
					</p>
					<div class="dialog-actions">
						<button class="secondary" onclick={closeDialog}>Keep recipe</button>
						<button class="primary danger-action" onclick={confirmDeleteRecipe}
							>Delete recipe</button
						>
					</div>
				{:else if modal === 'editMeal' || modal === 'cookMeal' || modal === 'plan' || modal === 'pickRecipe'}
					<MealModals
						modal={modal as 'editMeal' | 'cookMeal' | 'plan' | 'pickRecipe'}
						recipes={kitchen.recipes}
						meals={kitchen.meals}
						{recipesById}
						selectedRecipe={selected}
						{editingMealId}
						{cookingMealId}
						bind:mealDate
						bind:mealSlot
						bind:plannedServings
						bind:deductPantry
						bind:leftoverServings
						{formSubmitted}
						bind:formEl={dialogFormEl}
						onAddMeal={addMeal}
						onSaveMealChanges={saveMealChanges}
						onMarkMealCooked={markMealCooked}
						onChoosePickedRecipe={choosePickedRecipe}
						onCancel={closeDialog}
					/>
				{/if}
			</div>
		{/key}
	</div>{/if}

<style>
	.voice-session {
		position: sticky;
		top: 0;
		z-index: 5;
		background: var(--surface);
		padding: 16px;
		margin-bottom: 16px;
		border-bottom: 2px solid var(--accent);
	}
	.voice-session.voice-recovery {
		border-bottom-color: var(--danger-ink);
	}
	.voice-session p {
		font-size: 16px;
		margin: 0 0 10px;
	}
	.voice-session .voice-error-copy {
		color: var(--danger-ink);
		font-weight: 500;
	}
	.voice-session .voice-recovery-note {
		font-size: 14px;
		color: var(--muted);
		margin-bottom: 12px;
	}
	.voice-session .dialog-actions {
		flex-wrap: wrap;
		margin-top: 12px;
	}
	.voice-session .voice-recovery-actions .primary:last-child {
		margin-left: 0;
	}
	.expiry-filters {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		margin: 0;
	}
	.expiry-filters :global(button) {
		min-height: 44px;
		display: inline-flex;
		align-items: center;
		gap: 9px;
		padding: 8px 12px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		font-size: 14px;
	}
	.expiry-filters :global(button.active) {
		padding: 7px 11px;
		background: var(--chip-active-bg);
		color: var(--ink);
		border: 2px solid var(--chip-active-border);
		font-weight: 700;
	}
	.discover-pantry-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 12px 14px;
		margin-bottom: 20px;
		background: var(--wash);
		border: 1px solid var(--line);
		font-size: 14px;
	}
	.discover-pantry-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px;
	}
	.discover-pantry-actions button {
		min-height: 44px;
		min-width: 44px;
	}
	.shopping-edit-form {
		display: contents;
	}
	.shopping-item-edit {
		min-width: 100px;
		flex: 1 1 180px;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	button.shopping-name {
		width: 100%;
		min-width: 0;
		min-height: 44px;
		padding: 8px 5px;
		display: flex;
		align-items: center;
		text-align: left;
		font-weight: 500;
		overflow-wrap: anywhere;
	}
	.shopping-row.checked button.shopping-name {
		color: var(--muted);
	}
	input.shopping-name {
		width: 100%;
		min-width: 0;
		min-height: 44px;
		padding: 7px 5px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		font-size: 16px;
		font-weight: 500;
	}
	.shopping-source {
		padding-left: 5px;
		color: var(--muted);
		font-size: 12px;
	}
	.shopping-row .shopping-quantity {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 5px;
		white-space: nowrap;
	}
	.shopping-quantity input {
		min-width: 0;
		min-height: 44px;
		width: 72px;
		padding: 7px 5px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		text-align: right;
		font-size: 16px;
	}
	.shopping-quantity input:last-child {
		width: 70px;
		text-align: left;
	}
	@media (max-width: 650px) {
		.expiry-filters {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			width: 100%;
		}
		.expiry-filters :global(button) {
			justify-content: center;
			gap: 5px;
			padding-inline: 6px;
			font-size: 12px;
		}
		.expiry-filters :global(button.active) {
			padding-inline: 5px;
		}
		.shopping-row {
			flex-wrap: wrap;
			align-items: center;
		}
		.shopping-item-edit {
			flex-basis: calc(100% - 66px);
		}
		.shopping-quantity {
			flex: 1 1 auto;
			margin-left: 44px !important;
		}
	}
	@media (forced-colors: active) {
		.expiry-filters :global(button.active) {
			background: Highlight;
			color: HighlightText;
			border: 1px solid Highlight;
			forced-color-adjust: none;
		}
	}
</style>

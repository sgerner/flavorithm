<script module lang="ts">
	const COOKED_HISTORY_PAGE_SIZE = 20;
	const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;
	type MealSlot = (typeof MEAL_SLOTS)[number];
	const weekdayFormatter = new Intl.DateTimeFormat('en', { weekday: 'short' });
	const cookedBadgeFormatter = new Intl.DateTimeFormat('en', {
		month: 'short',
		day: 'numeric'
	});
	const historyDateFormatter = new Intl.DateTimeFormat('en', {
		weekday: 'short',
		month: 'short',
		day: 'numeric'
	});

	function isMealSlot(slot: string): slot is MealSlot {
		return (MEAL_SLOTS as readonly string[]).includes(slot);
	}

	function mealSlotKey(date: string, slot: string) {
		return `${date}:${slot}`;
	}

	function formatCompletedDate(
		value: string | undefined,
		formatter: Intl.DateTimeFormat,
		fallback = 'Unknown date'
	) {
		if (!value) return fallback;
		const timestamp = Date.parse(value);
		if (!Number.isFinite(timestamp)) return fallback;
		return formatter.format(timestamp);
	}
</script>

<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import {
		MAX_AI_PHOTO_INPUT_BYTES,
		isCoverUploadAbortError,
		prepareAIPhoto,
		preparePhotoPreview,
		uploadCoverBlob
	} from '#lib/cover-upload.ts';
	import {
		STAGED_COVER_PIN_MS,
		base64ToBytes,
		clearCachedCovers,
		clearCachedCoversExcept,
		clearMemoryCachedCovers,
		collectReferencedCoverIds,
		getCachedCovers,
		isValidCoverId,
		putCachedCovers,
		unpinCachedCovers,
		deleteCachedCover,
		deletePersistedCachedCovers
	} from '#lib/cover-cache.ts';
	import {
		buildCoverSyncIssues,
		createCoverManifestTracker,
		fetchMissingCoverIds,
		UNAVAILABLE_LOCAL_COVER_REASON
	} from '#lib/cover-sync.ts';
	import { recipeCover, recipePlaceholder } from '#lib/recipe-cover.ts';
	import { onMount, tick, untrack } from 'svelte';
	import type { PageData } from './$types';
	import {
		activeFocusedElement,
		busyAction,
		escapeSelectorValue,
		focusFirstMatching,
		focusHandoff,
		focusTrap,
		hasLostFocus,
		isFocusableElement
	} from '#lib/focus.ts';
	import {
		classifyAuthServerError,
		describeBy,
		fieldAria,
		focusFirstInvalid,
		MAX_MEAL_NOTE_LENGTH,
		validatePantryDraft,
		validateEmail,
		validateHouseholdName,
		validateInviteCode,
		validateLeftoverServings,
		validateMealDate,
		validateMealNote,
		validateOptionalMealNote,
		validatePantryInput,
		validatePassword,
		validatePlannedServings,
		validateRegistrationName,
		validateStagedScanItem,
		validateThinkingBudget
	} from '#lib/form-validation.ts';
	import FormField from '#lib/components/FormField.svelte';
	import {
		ACTION_LABELS,
		accountControlCopy,
		generateRecipesLabel,
		pantryPhotoPickerLabel,
		scanIngredientsLabel
	} from '#lib/action-labels.ts';
	import DialogCloseButton from '#lib/components/DialogCloseButton.svelte';
	import { revealMotion, motionDuration, prefersReducedMotion } from '#lib/motion.ts';
	import {
		applyMenuToState,
		calendarDayScrollLeft,
		captureCookUndoSnapshot,
		captureWeekAsMenu,
		clampQuickPlannerServings,
		countUncompletedWeekRecipeMeals,
		DEFAULT_WEEK_SERVINGS,
		defaultPlannerMealDate,
		defaultPlannerShoppingRange,
		deleteMenuWithUndo,
		formatMealPlanIcs,
		formatMealPlanShareText,
		formatPickerSlotSubtitle,
		formatPlannedCookOptionLabel,
		formatPlannedCookSubject,
		formatPlannedMealDate,
		formatScheduledMealContext,
		hasPlannerMealCapacity,
		isPastPlannerDate,
		isPastPlannerWeek,
		isValidQuickPlannerServings,
		KITCHEN_CHANGED_MESSAGE,
		MAX_MENUS,
		MAX_MENU_NAME_LENGTH,
		MAX_QUICK_PLANNER_SERVINGS,
		maxPlannerShoppingEndDate,
		MEAL_PLAN_CHANGED_MESSAGE,
		MEAL_STORAGE_LIMIT_MESSAGE,
		mealMatchesSnapshot,
		mealPlanIcsFilename,
		mealPlanShareFilename,
		MIN_QUICK_PLANNER_SERVINGS,
		minPlannerMealDate,
		parseQuickPlannerServingsInput,
		plannerShoppingRangeInvalidFields,
		plannerWeekShopLabel,
		QUICK_WEEK_SERVING_PRESETS,
		renameMenuInState,
		resolveCookMaxServings,
		resolveInitialWeekServingsDraft,
		resolvePlannerShoppingPreset,
		resolveSlotPickerServings,
		saveMenuToState,
		scheduledMealsForWeek,
		stepQuickPlannerServings,
		syncPlannerShoppingRange,
		undoAppliedMenu,
		undoCookCompletion,
		undoDeletedMenu,
		undoEditedMeal,
		undoScheduledMeal,
		validateCookCompletionForm,
		validateMenuName,
		validatePlannerSlotPick,
		validateQuickPlannerServings,
		visibleCalendarDayDate,
		visiblePlannerRecipes,
		weekOffsetFromStarts,
		type MenuApplyConflictMode,
		type PlannerRangePreset
	} from '#lib/planner.ts';
	import { flip } from 'svelte/animate';
	import {
		ArrowRight,
		ArrowUpRight,
		Sparkles,
		LayoutGrid,
		Carrot,
		CalendarDays,
		ShoppingBasket,
		Heart,
		Settings,
		Sun,
		Moon,
		Plus,
		X,
		Mic,
		Camera,
		Search,
		Clock,
		Users,
		Bookmark,
		BookOpen,
		Pencil,
		Trash,
		BookmarkX,
		Check,
		ChevronDown,
		ChevronLeft,
		ChevronRight,
		Eye,
		EyeOff,
		LogOut,
		Download,
		Upload,
		Share2,
		Leaf,
		SlidersHorizontal,
		ChefHat,
		Star,
		Menu,
		LoaderCircle,
		RefreshCw,
		Pin,
		Tag,
		Minus,
		Shuffle
	} from '@lucide/svelte';
	import type { AppState, Meal, MealMenu, Recipe, User } from '#lib/types.ts';
	import { createInitialState, createNewUserState } from '#lib/data.ts';
	import {
		AISetupRedirectError,
		SCAN_PHOTO_ACCEPT,
		applyGenerateGuestFilters,
		captureGenerateGuestFilters,
		hasAIConnection,
		isAISetupRedirectError,
		isHostAIFallbackError,
		isSupportedScanPhotoType,
		resolveContinuationDialogExit,
		resolveDismissedScanModal,
		resolvePostSetupAction,
		shouldOpenPantryOnScanError,
		shouldOpenPantryOnScanSuccess,
		type GenerateGuestFilters,
		type PendingAIContinuation
	} from '#lib/ai-continuation.ts';
	import {
		buildShoppingList,
		formatRecipeQuantity,
		matchesPantryReadiness,
		parseIngredientBatch,
		preferenceSummary,
		type PantryReadinessFilter,
		type RecipePantryMatch
	} from '#lib/domain.ts';
	import {
		activeMealPlanScopes,
		activeRecipeScopeIds,
		addedNonExpiredPantryItem,
		addPantryItems,
		affectedMealPlanScopes,
		backfillSampleData,
		clearOverlappingMealScopeDismissals,
		canReopenMeal,
		completeMeal,
		completeRecipe,
		cookPlannedMeal,
		countRemainingShoppingItems,
		createShoppingAttributionIndex,
		deleteMeal,
		deletePantryItems,
		reopenMeal,
		restoreDeletedMeal,
		restoreReopenedMeal,
		deleteRecipe,
		deleteRecipes,
		deleteShoppingRow,
		deriveMealPlanScopeBarState,
		deriveShoppingItemAttribution,
		discardExpiredPantryItems,
		expiryStatus,
		filterPantryItems,
		filterShoppingItems,
		formatRangeScopeKey,
		formatShoppingExportText,
		gatePantryIntake,
		groupPantryByCategory,
		groupPantryByLocation,
		hasSampleData,
		indexUsablePantry,
		isPantryItemLowStock,
		listPantryCategories,
		listPantryLocations,
		listShoppingSourceScopes,
		listShoppingStores,
		matchRecipePantry,
		MAX_MEALS,
		MAX_SHOPPING_RANGE_DAYS,
		mealPlanScopesOverlap,
		mealPlanScopesIntersect,
		movePurchasesToPantry,
		msUntilNextLocalMidnight,
		normalizePantryExpiryDate,
		parseMealPlanScope,
		normalizeShoppingItem,
		normalizeShoppingStore,
		normalizeStagedScanDraft,
		recipeForEdit,
		recategorizePantryItems,
		reconcileShoppingList,
		refreshMealPlanScopes,
		refreshRecipeShopping,
		resolvePlannerDefaultShoppingWindow,
		resolveShoppingFilter,
		resolveShoppingSourceFilter,
		resolveShoppingStoreFilter,
		restockDepletedPantryItems,
		restockExpiredPantryItems,
		restockLowStockPantryItems,
		restockSelectedPantryItems,
		restoreShoppingRow,
		retireCheckedShoppingItems,
		retireOtherMealPlanScopes,
		revertShoppingItem,
		setPantryItemsStock,
		clearDayPlannedMeals,
		clearWeekPlannedMeals,
		saveEditedRecipe as upsertEditedRecipe,
		savePlannedMealChanges,
		scaleWeekPlannedMeals,
		schedulePlannedMeal,
		shopForScope,
		shopMealPlanScope,
		shoppingDismissalLimitMessage,
		sortPantryItems,
		sortShoppingItems,
		stageScannedIngredients,
		setShoppingItemChecked,
		UNASSIGNED_SHOPPING_STORE,
		UNASSIGNED_PANTRY_LOCATION_KEY,
		upsertMeal,
		validateShoppingDateRange,
		weekStartForDate,
		type PantryDraft,
		type PantrySort,
		type PantryStockFilter,
		type ShoppingDishLink,
		type ShoppingFilter,
		type ShoppingItemSnapshot,
		type ShoppingSort,
		type StagedPantryItem
	} from '#lib/kitchen-workflows.ts';
	import {
		adjustPantryItemQuantity,
		applyPantryDraft,
		buildPantryQuickUpdateMessage,
		clearShoppingItemNote,
		commitShoppingDraft,
		commitShoppingNoteDraft,
		createPantryDraft,
		formatPinnedQuickAddNotice,
		pantryFocusSelectors,
		resolveNextSurvivingRowId,
		createShoppingItemFromSuggestion,
		shoppingFocusSelectors,
		shoppingSourceLabel as formatShoppingSourceLabel,
		switchShoppingDraft,
		switchShoppingNoteDraft,
		togglePantryItemStock,
		type PantryFocusKind,
		type ShoppingDraftWithId,
		type ShoppingNoteDraft,
		type ShoppingQuickAddSelection
	} from '#lib/list-editors.ts';
	import {
		COMPLEXITY_VALUES,
		COOKING_TIME_OPTIONS,
		COOKING_TIME_VALUES,
		DIET_OPTIONS,
		MAX_ALLERGIES_LENGTH,
		createGenerateDraft,
		dietLabel,
		evaluateRecipeConflicts,
		evaluateRecipeConflictsMap,
		formatSavedPreferencesSummary,
		hasActiveDiet,
		hasActiveDietaryRestrictions,
		mergeGeneratePreferences,
		normalizeAllergies,
		normalizeComplexityOption,
		normalizeCookingTimeOption,
		normalizeDiet,
		normalizeDietOption,
		rankPantryRecipes,
		rankRecipes,
		type CookingTimeOption,
		type DietValue
	} from '#lib/discovery.ts';
	import {
		applyBatchRecipeTagChanges,
		applyRecipeBadgeFilter,
		applyRecipeFacetOption,
		applyEditedRecipe,
		applyNutritionRefresh,
		applySingleRecipeTags,
		buildPinnedTagPills,
		buildRecipeCookHistoryIndex,
		buildRecipeFacetPickerOptions,
		buildSavedFilterCounts,
		buildSavedFilterPickerOptions,
		buildSavedFilterPills,
		collectHouseholdRecipeTags,
		cloneRecipe,
		countActiveFilterCriteria,
		countActiveSecondaryRecipeFilters,
		createBlankRecipe,
		createDuplicateRecipeDraft,
		createRecipeSortState,
		createSavedRecipeFilterFromState,
		DEFAULT_CARD_TAG_LIMIT,
		DEFAULT_RECIPE_FILTER,
		doesRecipeFilterStateMatchSavedFilter,
		filterRecipes,
		filterRecipesByFacets,
		finalizeManualRecipe,
		formatRecipeCookMeta,
		formatRecipeMaxTimeLabel,
		formatRecipeRatingFilterLabel,
		formatRecipeShareText,
		hasActiveRecipeFilters,
		hasZeroNutrition,
		insertRecipes,
		isPinnedRecipeTag,
		isRecipeBrowseView,
		isRecipeCuisineActive,
		isRecipeMaxTimeOption,
		isRecipeRatingFilter,
		isRecipeTagActive,
		matchesRecipeSearch,
		MAX_PINNED_TAGS,
		MAX_RECIPE_TAG_LENGTH,
		MAX_RECIPE_UI_TAGS,
		MAX_SAVED_FILTER_NAME_LENGTH,
		MAX_SAVED_FILTERS,
		measureFilterTabsOverflow,
		normalizeRecipeFacetKey,
		normalizeRecipeTagLabel,
		formatPantryReadinessLabel,
		normalizeRecipeTagMatchKey,
		normalizeSavedFilterName,
		observeFilterTabsOverflow,
		PANTRY_READINESS_OPTIONS,
		pickRandomRecipe,
		QUICK_AND_EASY_FILTER,
		QUICK_AND_EASY_MAX_TIME,
		rateRecipeById,
		RECIPE_MAX_TIME_OPTIONS,
		RECIPE_PRESET_FILTERS,
		RECIPE_RATING_FILTER_OPTIONS,
		RECIPE_SORT_OPTIONS,
		recipeShareFilename,
		reconcileBatchTagDraft,
		removeRecipeTagFilter,
		resetRecipeFilterState,
		resolveActiveFilterTabKey,
		resolveCanonicalRecipeTag,
		resolveRecipeCardTags,
		resolveRecipeFacetPickerDisplay,
		savedFilterToRecipeFilterState,
		scrollActiveFilterTab,
		setRecipesHidden,
		sharePlainText,
		sortRecipes,
		summarizeBatchRecipeTagSelection,
		togglePinnedRecipeTag,
		toggleRecipePresetFilter,
		toggleSavedRecipe,
		unsaveRecipes,
		type BatchTagSelectionState,
		type RecipeCookStatusFilter,
		type RecipeFilterState,
		toggleRecipeTagFilter,
		visibleRecipesForView,
		type RecipeEditorSaveResult,
		type RecipeMergeOptions,
		type RecipePresetFilter,
		type RecipeRatingFilter,
		type RecipeSortMode,
		type RecipeView,
		type RecipeViewSortState
	} from '#lib/recipe-collection.ts';
	import {
		beginDeleteSavedRecipe,
		beginPlanRecipe,
		clearRecipeSubflowState,
		closeModalDialog,
		dismissEscapeLayer,
		isRecipeDetailInert,
		pickRecipeForPlan,
		resolveClosedRecipeDetail,
		type DetailReturnDialog,
		type ParentModal
	} from '#lib/recipe-subflows.ts';
	import ModalDialog from '#lib/components/ModalDialog.svelte';
	import AccountDialogs from '#lib/components/AccountDialogs.svelte';
	import HouseholdDialogs from '#lib/components/HouseholdDialogs.svelte';
	import MobileDrawer from '#lib/components/MobileDrawer.svelte';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel,
		savedMenuRowLabels,
		shoppingRowLabels
	} from '#lib/aria-labels.ts';
	import {
		bookmarkLabel,
		formatCompactRecipeTime,
		groupRecipeIngredients,
		groupRecipeSteps,
		parseNutritionEstimate,
		recipeDetailTimeBadges,
		type NutritionMode
	} from '#lib/recipe-detail.ts';
	import {
		cloneCookingSession,
		findCookingSessionMeal,
		isCookingSessionActive,
		pickLatestActiveCookingSession,
		reconcileCompletedSteps,
		resolveCookingSessionServings,
		type ActiveCookingBarMatch,
		type ActiveCookingSession,
		type ResumeFocusTarget
	} from '#lib/cooking-session.ts';
	import SearchPicker from '#lib/components/SearchPicker.svelte';
	import { filterPickerOptions } from '#lib/search-picker.ts';
	import BasilAvatar from '#lib/components/BasilAvatar.svelte';
	import type ButlerChatType from '#lib/components/ButlerChat.svelte';
	import type RecipeDetailType from '#lib/components/RecipeDetail.svelte';
	import type RecipeEditorType from '#lib/components/RecipeEditor.svelte';
	import type RecipeImportType from '#lib/components/RecipeImport.svelte';
	import type { ButlerCommand } from '#lib/butler.ts';
	import {
		buildButlerUndoState,
		reconcileButlerUndoViews,
		resolveButlerControlTarget,
		type ButlerExportKind
	} from '#lib/butler-actions.ts';
	import {
		matchesButlerSnapshot,
		snapshotButlerKitchen,
		type ButlerChatResult
	} from '#lib/butler-chat.ts';
	import SyncStatus from '#lib/components/SyncStatus.svelte';
	import StatusRegion from '#lib/components/StatusRegion.svelte';
	import SegmentedRadioGroup from '#lib/components/SegmentedRadioGroup.svelte';
	import TabList from '#lib/components/TabList.svelte';
	import DisclosureButton from '#lib/components/DisclosureButton.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import PantryView from '#lib/components/PantryView.svelte';
	import ShoppingView from '#lib/components/ShoppingView.svelte';
	import VoiceSessionBanner from '#lib/components/VoiceSessionBanner.svelte';
	import {
		announce,
		announceDeferred,
		dismissToast,
		formatPantryStatus,
		formatPlannerWeekStatus,
		formatRecipeStatus,
		formatShoppingStatus,
		formatWebSearchStatus,
		handleToastWindowFocusIn,
		isFocusInToast,
		notifyStatus,
		runToastUndo,
		setStatusDomEnv,
		statusStore,
		trackStickyTopClearance
	} from '#lib/status.ts';
	import { createInitialVoiceSnapshot, createVoiceController } from '#lib/voice-controller.ts';
	import {
		captureVoiceContinuation,
		isVoiceDialog,
		resolveClosedDialog,
		resolveClosedVoiceContinuation,
		resolveVoicePostAuth,
		voiceProviders,
		type ResumeDialog,
		type VoiceContinuation,
		type VoiceTarget
	} from '#lib/voice-config.ts';
	import {
		CHATGPT_OAUTH_POLL_INTERVAL_MS,
		CHATGPT_OAUTH_TTL_MS,
		HOST_CONNECTION_ID,
		buildAIPayload,
		buildCookFromPantryPrompt,
		buildUseFirstPrompt,
		normalizeGenerateContext,
		normalizeSearchPrompt,
		formatRetryWait,
		hasReasoningControls,
		parseRetryAfter,
		reconcileModelPreferences,
		resolveConnectionModel,
		startConnectionPoll,
		type CatalogProvider,
		type ConnectionModel,
		type ConnectionPollHandle
	} from '#lib/ai-connections.ts';
	import {
		buildManagedLoginUrl,
		canonicalEqual,
		clearSessionImportClip,
		clearSessionResetToken,
		consumeHostAIDefaultNotice,
		createAccountCatalogCache,
		createScopedWorkflow,
		entitledChatGPTAccountId,
		entitledChatGPTAccountKey,
		hasGuestKitchenEdits,
		hasKitchenUndoDelta,
		isConnectivityLogoutError,
		mergeKitchenUndo,
		persistSessionImportClip,
		readSessionImportClip,
		reconcileChatGPTPreferences,
		resolveInitialImportClip,
		resolveInitialResetToken,
		runConcurrentModelCatalog,
		runHouseholdTransition,
		runLocalAuthenticateWorkflow,
		runOpenSettingsWorkflow,
		runReconnectWorkflow,
		runSampleCleanupWorkflow,
		runSignedInHydration,
		snapshotWorkflowOwner
	} from '#lib/client-workflows.ts';
	import {
		classifyLocalStartupAuthFailure,
		clearGuestData,
		clearGuestKitchen,
		HOUSEHOLD_LOCKED_EDIT_MESSAGE,
		isLocalSessionExpiredResponse,
		HOUSEHOLD_LOCKED_EXPORT_MESSAGE,
		SESSION_EXPIRED_MESSAGE,
		quarantineLegacyKitchen,
		readCachedAccount,
		restoreGuestKitchen,
		restoreExpiredSessionAccount,
		sanitizeKitchenState,
		shouldScheduleAutoSync,
		shouldStageHouseholdKitchen,
		teardownToGuestKitchen
	} from '#lib/guest-storage.ts';
	import {
		MAX_BACKUP_FILE_BYTES,
		buildBackupReplacePreview,
		exportKitchenArchive,
		isPopulatedKitchenState,
		parseKitchenBackupJson,
		prepareKitchenBackupImport,
		type KitchenBackupImportMode,
		type ParsedKitchenBackup
	} from '#lib/kitchen-export.ts';
	import {
		IDENTITY_MISMATCH_CODE,
		IDENTITY_MISMATCH_MESSAGE,
		identityHeaders,
		isIdentityMismatch,
		shouldAttachIdentityHeaders
	} from '#lib/identity-headers.ts';
	import {
		createKitchenPersistence,
		createKitchenSync,
		DEFAULT_SYNC_COALESCE_MS,
		enqueueCoverUploadIds,
		pruneUnreferencedCoverUploadQueue,
		readCoverUploadQueue,
		recordCoverUploadFailure,
		removeCoverUploadIds,
		type CoverUploadQueue
	} from '#lib/client-sync.ts';
	import type { DetachedHouseholdRecovery, SyncConflict } from '#lib/offline-sync.ts';
	import {
		containsEmbeddedUrlScheme,
		extractRecipeUrlFromText,
		hasBoundaryRecipeAdjustmentDirective,
		hasOnlyAttributedSourceUrl,
		parseStructuredRecipeText
	} from '#lib/recipe-scraper.ts';
	import { findMatchingSavedRecipe } from '#lib/recipe-draft.ts';
	import {
		applyApprovedNutrition,
		applyGeneratedBatchSave,
		applyImportedRecipeSave,
		emptyGeneratedBatch,
		emptyImportSession,
		hasUnsavedImportContent,
		INCOMING_IMPORT_QUERY_PARAMS,
		invalidateImportSessionUndo,
		isReviewingGeneratedBatch,
		isReviewingImportDraft,
		registerImportSessionUndo,
		replaceImportSessionWithUrl,
		type ImportSession,
		type IncomingImportClip,
		stageGeneratedRecipes,
		toggleGeneratedCandidate,
		type GeneratedRecipeBatch,
		type NutritionRefreshSnapshot
	} from '#lib/import-session.ts';
	import { createModalPreloader, scheduleIdleWarmup } from '#lib/modal-preloader.ts';
	import {
		createDraftBaseline,
		isValidServings,
		MAX_SERVINGS,
		type RecipeDraftBaseline
	} from '#lib/recipe-draft.ts';
	type AuthMode = 'local' | 'oidc' | 'proxy' | 'invalid';
	let { data }: { data: PageData } = $props();
	let kitchen = $state<AppState>(createInitialState());
	let user = $state<User | null>(null);
	let ready = $state(false);
	let kitchenLoaded = $state(false);
	let runtimeAuthMode = $state<AuthMode | null>(null);
	let installationAuthMode = $derived(runtimeAuthMode ?? data.authMode);
	let managedAuth = $derived(installationAuthMode !== 'local');
	let sessionExpired = $state(false);
	let householdLocked = $derived(Boolean(user) && sessionExpired);
	let sessionExpiryNotified = false;
	let kitchenSync: ReturnType<typeof createKitchenSync> | undefined;
	let syncEditable = $state(false);
	let unhydratedReadOnly = $derived(Boolean(user && kitchenSync) && !syncEditable);
	let accountCopy = $derived(accountControlCopy(user, managedAuth, sessionExpired));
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
	let quarantinedSync = $state(false);
	let detachedRecovery = $state(false);
	let detachedRecoveryEntries = $state<DetachedHouseholdRecovery[]>([]);
	let detachedRecoveryUndoSeq = 0;
	let pendingDetachedRecoveryUndo: {
		id: number;
		userId: string;
		householdId: string;
		owner: string;
		toastId: number;
		entries: DetachedHouseholdRecovery[];
	} | null = null;
	function clearDetachedRecoveryUndo() {
		pendingDetachedRecoveryUndo = null;
	}
	function syncDetachedRecoveryState(targetUser: Pick<User, 'id'> | null = user) {
		if (!targetUser || !kitchenSync) {
			detachedRecoveryEntries = [];
			detachedRecovery = false;
			return;
		}
		const entries = kitchenSync.detachedRecovery(targetUser);
		detachedRecoveryEntries = entries;
		detachedRecovery = entries.length > 0;
	}
	let mergeBackupInput = $state<HTMLInputElement | null>(null);
	let replaceBackupInput = $state<HTMLInputElement | null>(null);
	let backupBusy = $state(false);
	let backupImportError = $state('');
	let backupImportNotice = $state('');
	let backupImportToastId = $state<number | null>(null);
	let coverRestoreActive = $state(false);
	let coverRestoreTotal = $state(0);
	let coverRestoreUploaded = $state(0);
	let coverPendingIds = $state<string[]>([]);
	let coverRestoreFailedIds = $state<string[]>([]);
	let coverRestoreMissingIds = $state<string[]>([]);
	let coverRestoreFailureReasons = $state<Record<string, string>>({});
	let coverRestoreUnavailableIds = $state<string[]>([]);
	let coverRestoreError = $state('');
	let coverRestoreAbortController: AbortController | null = null;
	let coverRestoreRunId = 0;
	let coverReconcileAbortController: AbortController | null = null;
	let coverReconcileRunId = 0;
	const coverManifestTracker = createCoverManifestTracker();
	let coverSyncIssues = $derived(
		buildCoverSyncIssues(kitchen.recipes, coverRestoreFailureReasons, coverRestoreUnavailableIds)
	);
	let pendingBackupReplace = $state<{
		filename: string;
		backup: Extract<ParsedKitchenBackup, { ok: true }>;
	} | null>(null);
	function applyCoverQueueState(queue: CoverUploadQueue) {
		coverPendingIds = queue.ids;
		coverRestoreFailedIds = queue.failedIds;
		coverRestoreMissingIds = queue.missingIds;
		const missing = new Set(queue.missingIds);
		coverRestoreFailureReasons = Object.fromEntries(
			queue.failedIds
				.filter((id) => !missing.has(id))
				.map((id) => [id, queue.error || 'Could not upload the cover photo.'])
		);
		coverRestoreUnavailableIds = Array.from(
			new Set([
				...queue.missingIds,
				...(user ? coverManifestTracker.getUnavailableIds(user.householdId) : [])
			])
		);
		coverRestoreError = queue.error;
	}
	function hydrateCoverQueueForUser(targetUser: Pick<User, 'id' | 'householdId'> | null) {
		if (!targetUser?.id || !targetUser?.householdId) {
			coverPendingIds = [];
			coverRestoreFailedIds = [];
			coverRestoreMissingIds = [];
			coverRestoreError = '';
			return;
		}
		applyCoverQueueState(readCoverUploadQueue(safeBrowserStorage('localStorage'), targetUser));
	}
	function clearCoverUploadQueueForUser(targetUser: Pick<User, 'id' | 'householdId'> | null) {
		if (!targetUser?.id || !targetUser.householdId) return;
		const storage = safeBrowserStorage('localStorage');
		const queue = readCoverUploadQueue(storage, targetUser);
		if (queue.ids.length > 0) removeCoverUploadIds(storage, targetUser, queue.ids);
	}
	function abortCoverRestore(resetState = true, options?: { clearCache?: boolean }) {
		const hadRestoreState = coverRestoreActive || coverRestoreFailedIds.length > 0;
		coverRestoreRunId += 1;
		coverRestoreAbortController?.abort();
		coverRestoreAbortController = null;
		coverRestoreActive = false;
		if (resetState) {
			coverReconcileRunId += 1;
			coverReconcileAbortController?.abort();
			coverReconcileAbortController = null;
			coverManifestTracker.reset();
			coverRestoreActive = false;
			coverRestoreTotal = 0;
			coverRestoreUploaded = 0;
			coverPendingIds = [];
			coverRestoreFailedIds = [];
			coverRestoreMissingIds = [];
			coverRestoreFailureReasons = {};
			coverRestoreUnavailableIds = [];
			coverRestoreError = '';
			if (options?.clearCache ?? hadRestoreState) {
				clearMemoryCachedCovers();
			}
		}
	}
	function resetBackupImportDialogState(clearNotice = true) {
		backupImportError = '';
		pendingBackupReplace = null;
		if (clearNotice) {
			backupImportNotice = '';
			backupImportToastId = null;
		}
		if (mergeBackupInput) mergeBackupInput.value = '';
		if (replaceBackupInput) replaceBackupInput.value = '';
	}
	let conflicts = $state<SyncConflict[]>([]);
	let reviewedEtag = $state<string | null>(null);
	function hasPendingKitchenSync(): boolean {
		if (!kitchenSync) return false;
		const syncRef = kitchenSync as {
			hasPending?: () => boolean;
			snapshot?: () => unknown;
		};
		return typeof syncRef.hasPending === 'function'
			? syncRef.hasPending()
			: Boolean(syncRef.snapshot?.());
	}
	let lastSyncCheckedAt = $state<number | null>(null);
	let syncClockNow = $state(Date.now());
	let revalidatingSync = $state(false);
	type KitchenSectionKey = keyof AppState;
	let kitchenPersistence: ReturnType<typeof createKitchenPersistence> | undefined;
	const dirtySections = new Set<KitchenSectionKey>();
	let cachedSanitizedKitchen: AppState | null = null;
	let pendingSyncEchoJson: string | null = null;
	let unmodifiedSyncEchoJson: string | null = null;
	let adoptionToken = 0;
	let adoptedSections: {
		token: number;
		serialized: Record<KitchenSectionKey, string>;
	} | null = null;
	function markKitchenClean() {
		cachedSanitizedKitchen = null;
		pendingSyncEchoJson = null;
		unmodifiedSyncEchoJson = null;
		dirtySections.clear();
		kitchenPersistence?.cancelScheduled();
		adoptionToken += 1;
		adoptedSections = {
			token: adoptionToken,
			serialized: {
				pantry: JSON.stringify(kitchen.pantry),
				recipes: JSON.stringify(kitchen.recipes),
				meals: JSON.stringify(kitchen.meals),
				shopping: JSON.stringify(kitchen.shopping),
				dismissedShopping: JSON.stringify(kitchen.dismissedShopping ?? {}),
				menus: JSON.stringify(kitchen.menus ?? []),
				preferences: JSON.stringify(kitchen.preferences)
			}
		};
	}
	markKitchenClean();
	function getSanitizedKitchen(coalesced = false): AppState {
		if (coalesced && cachedSanitizedKitchen !== null && dirtySections.size > 0) {
			const refreshPantry = dirtySections.has('pantry');
			const refreshRecipes = dirtySections.has('recipes');
			const refreshMeals = dirtySections.has('meals');
			const refreshShopping = dirtySections.has('shopping');
			const refreshMenus = dirtySections.has('menus');
			const refreshPreferences = dirtySections.has('preferences');
			const partial = sanitizeKitchenState({
				pantry: refreshPantry ? kitchen.pantry : [],
				recipes: refreshRecipes ? kitchen.recipes : [],
				meals: refreshMeals ? kitchen.meals : [],
				shopping: refreshShopping ? kitchen.shopping : [],
				...(refreshMenus ? { menus: kitchen.menus } : {}),
				preferences: refreshPreferences ? kitchen.preferences : cachedSanitizedKitchen.preferences
			});
			const nextMenus = refreshMenus ? partial.menus : cachedSanitizedKitchen.menus;
			cachedSanitizedKitchen = {
				pantry: refreshPantry ? partial.pantry : cachedSanitizedKitchen.pantry,
				recipes: refreshRecipes ? partial.recipes : cachedSanitizedKitchen.recipes,
				meals: refreshMeals ? partial.meals : cachedSanitizedKitchen.meals,
				shopping: refreshShopping ? partial.shopping : cachedSanitizedKitchen.shopping,
				...(cachedSanitizedKitchen.dismissedShopping !== undefined
					? { dismissedShopping: cachedSanitizedKitchen.dismissedShopping }
					: {}),
				...(nextMenus !== undefined ? { menus: nextMenus } : {}),
				preferences: refreshPreferences ? partial.preferences : cachedSanitizedKitchen.preferences
			};
			dirtySections.clear();
			return cachedSanitizedKitchen;
		}
		const full = sanitizeKitchenState(kitchen);
		dirtySections.clear();
		cachedSanitizedKitchen = full;
		return full;
	}
	function observeState(value: unknown): void {
		if (!value || typeof value !== 'object') return;
		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index += 1) observeState(value[index]);
			return;
		}
		const record = value as Record<string, unknown>;
		for (const key in record) observeState(record[key]);
	}
	const PANTRY_FILTER = 'From my pantry';
	let page = $state('discover');
	let filter = $state(DEFAULT_RECIPE_FILTER);
	let ratingFilter = $state<RecipeRatingFilter>('any');
	let maxTime = $state<CookingTimeOption | null>(null);
	let pantryOnly = $state(false);
	let pantryReadiness = $state<PantryReadinessFilter>('any');
	let selectedPresets = $state<RecipePresetFilter[]>([]);
	let priorityPantryIds = $state<string[]>([]);
	let query = $state('');
	let showHiddenRecipes = $state(false);
	let hasSearchedOnline = $state(false);
	let hideConflictingRecipes = $state(false);
	let cookStatus = $state<RecipeCookStatusFilter>('all');
	let selectedTags = $state<string[]>([]);
	let selectedCuisine = $state('');
	let sortByView = $state<RecipeViewSortState>(createRecipeSortState());
	let mobileFiltersOpen = $state(false);
	let lastActivePill = $state<string | null>(DEFAULT_RECIPE_FILTER);
	let filterTabsScrollRequest = $state<{ key: string | null; nonce: number }>({
		key: DEFAULT_RECIPE_FILTER,
		nonce: 0
	});
	let lastFilterStripPage = '';
	let lastFilterStripContainer: HTMLDivElement | null = null;
	let lastRandomRecipeId = $state<string | null>(null);
	let lastRandomPlannerRecipeId = $state<string | null>(null);
	let filterTabs = $state<HTMLDivElement | null>(null);
	let filterOverflow = $state(measureFilterTabsOverflow(null));
	function requestFilterTabScroll(key: string) {
		lastActivePill = key;
		filterTabsScrollRequest = { key, nonce: filterTabsScrollRequest.nonce + 1 };
	}
	function clearFilterTabScroll() {
		lastActivePill = null;
	}
	let hasDietaryRestrictions = $derived(hasActiveDietaryRestrictions(kitchen.preferences));
	let shouldHideConflicts = $derived(
		isRecipeBrowseView(page) && hideConflictingRecipes && hasDietaryRestrictions
	);
	let isPantryFilterActive = $derived(pantryOnly || filter === PANTRY_FILTER);
	let isQuickAndEasyActive = $derived(
		maxTime === QUICK_AND_EASY_MAX_TIME || filter === QUICK_AND_EASY_FILTER
	);
	let isForYouActive = $derived(
		!isPantryFilterActive &&
			pantryReadiness === 'any' &&
			maxTime === null &&
			ratingFilter === 'any' &&
			selectedPresets.length === 0 &&
			cookStatus === 'all' &&
			filter === DEFAULT_RECIPE_FILTER
	);
	let activeRecipeFilters = $derived(
		hasActiveRecipeFilters({
			filter,
			query,
			showHiddenRecipes,
			tags: selectedTags,
			cuisine: selectedCuisine,
			hideConflictingRecipes: shouldHideConflicts,
			ratingFilter,
			maxTime,
			pantryOnly,
			pantryReadiness,
			presets: selectedPresets,
			cookStatus
		})
	);
	function syncFilterOverflow() {
		filterOverflow = measureFilterTabsOverflow(filterTabs);
	}
	function bindFilterTabsStrip(options: {
		getContainer: () => HTMLDivElement | null;
		getTargetKey: () => string | null;
		datasetKey: 'filter' | 'category' | 'location';
		syncOverflow: () => void;
		resetOverflow: () => void;
	}) {
		$effect(() => {
			const container = options.getContainer();
			const targetKey = options.getTargetKey();
			if (!container || targetKey === null) return;
			let cancelled = false;
			void tick().then(() => {
				if (cancelled || options.getContainer() !== container) return;
				scrollActiveFilterTab(container, {
					datasetKey: options.datasetKey,
					targetKey,
					reducedMotion: prefersReducedMotion()
				});
				options.syncOverflow();
			});
			return () => {
				cancelled = true;
			};
		});
		$effect(() => {
			const container = options.getContainer();
			if (!container || typeof window === 'undefined') {
				options.resetOverflow();
				return;
			}
			return observeFilterTabsOverflow(container, options.syncOverflow, {
				isCurrent: () => options.getContainer() === container,
				env: {
					window,
					document: typeof document !== 'undefined' ? document : undefined,
					ResizeObserver: typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined
				}
			});
		});
	}
	function applyRecipeFilterState(next: RecipeFilterState) {
		priorityPantryIds = [];
		filter = next.filter;
		query = next.query;
		showHiddenRecipes = next.showHiddenRecipes;
		selectedTags = next.tags;
		selectedCuisine = next.cuisine;
		hideConflictingRecipes = Boolean(next.hideConflictingRecipes);
		ratingFilter = next.ratingFilter ?? 'any';
		maxTime = next.maxTime ?? null;
		const nextPantryOnly = Boolean(next.pantryOnly);
		const nextPantryActive = nextPantryOnly || next.filter === PANTRY_FILTER;
		pantryOnly = nextPantryOnly;
		pantryReadiness = nextPantryActive ? (next.pantryReadiness ?? 'any') : 'any';
		selectedPresets = [...(next.presets ?? [])];
		cookStatus = next.cookStatus ?? 'all';
		const nextTarget = resolveActiveFilterTabKey({
			preferred: null,
			filter: next.filter,
			pantryOnly: nextPantryActive,
			quickAndEasy:
				(next.maxTime ?? null) === QUICK_AND_EASY_MAX_TIME || next.filter === QUICK_AND_EASY_FILTER,
			presets: next.presets ?? [],
			cookStatus: next.cookStatus ?? 'all',
			hideConflictingRecipes:
				isRecipeBrowseView(page) && Boolean(next.hideConflictingRecipes) && hasDietaryRestrictions,
			showHiddenRecipes: next.showHiddenRecipes,
			pantryFilterKey: PANTRY_FILTER
		});
		requestFilterTabScroll(nextTarget);
	}
	function resetRecipeFilters() {
		applyRecipeFilterState(resetRecipeFilterState());
		announceRecipeFilter(false);
	}
	function selectForYouFilter() {
		priorityPantryIds = [];
		pantryOnly = false;
		pantryReadiness = 'any';
		maxTime = null;
		ratingFilter = 'any';
		selectedPresets = [];
		cookStatus = 'all';
		filter = DEFAULT_RECIPE_FILTER;
		requestFilterTabScroll(DEFAULT_RECIPE_FILTER);
		announceRecipeFilter(false);
	}
	function togglePantryFilter() {
		const nextActive = !isPantryFilterActive;
		pantryOnly = nextActive;
		if (filter === PANTRY_FILTER) filter = DEFAULT_RECIPE_FILTER;
		if (!nextActive) {
			priorityPantryIds = [];
			pantryReadiness = 'any';
		}
		if (nextActive) {
			requestFilterTabScroll(PANTRY_FILTER);
		} else {
			clearFilterTabScroll();
		}
		announceRecipeFilter(false);
	}
	function toggleQuickAndEasyFilter() {
		const nextActive = !isQuickAndEasyActive;
		maxTime = nextActive ? QUICK_AND_EASY_MAX_TIME : null;
		if (filter === QUICK_AND_EASY_FILTER) filter = DEFAULT_RECIPE_FILTER;
		if (nextActive) {
			requestFilterTabScroll(QUICK_AND_EASY_FILTER);
		} else {
			clearFilterTabScroll();
		}
		announceRecipeFilter(false);
	}
	function togglePresetFilter(preset: RecipePresetFilter) {
		const currentlyActive = selectedPresets.includes(preset) || filter === preset;
		if (filter === preset) filter = DEFAULT_RECIPE_FILTER;
		selectedPresets = currentlyActive
			? selectedPresets.filter((item) => item !== preset)
			: toggleRecipePresetFilter(selectedPresets, preset);
		if (currentlyActive) {
			clearFilterTabScroll();
		} else {
			requestFilterTabScroll(preset);
		}
		announceRecipeFilter(false);
	}
	function clearPantryFilter() {
		pantryOnly = false;
		pantryReadiness = 'any';
		if (filter === PANTRY_FILTER) filter = DEFAULT_RECIPE_FILTER;
		priorityPantryIds = [];
		announceRecipeFilter(false);
	}
	function setPantryReadiness(next: PantryReadinessFilter) {
		if (pantryReadiness === next) return;
		pantryReadiness = next;
		announceRecipeFilter(false);
	}
	function clearPantryReadinessFilter() {
		pantryReadiness = 'any';
		announceRecipeFilter(false);
	}
	function clearMaxTimeFilter() {
		maxTime = null;
		if (filter === QUICK_AND_EASY_FILTER) filter = DEFAULT_RECIPE_FILTER;
		announceRecipeFilter(false);
	}
	function clearRatingFilter() {
		ratingFilter = 'any';
		announceRecipeFilter(false);
	}
	function removePresetFilter(preset: RecipePresetFilter) {
		selectedPresets = selectedPresets.filter((item) => item !== preset);
		if (filter === preset) filter = DEFAULT_RECIPE_FILTER;
		announceRecipeFilter(false);
	}
	function selectFacetOption(optionId: string) {
		const next = applyRecipeFacetOption(facetPickerOptions, optionId, {
			tags: selectedTags,
			cuisine: selectedCuisine
		});
		if (!next.changed) return;
		selectedTags = next.tags;
		selectedCuisine = next.cuisine;
		announceRecipeFilter(false);
	}
	let detailBadgeClosing = false;
	let pendingBadgeChipKey: string | null = null;
	function applyRecipeBadge(kind: 'tag' | 'cuisine', value: string, fromDetail = false) {
		const closingDetail = fromDetail || selected !== null;
		const wasHidden = Boolean(selected?.hidden);
		const next = applyRecipeBadgeFilter({
			page,
			state: {
				filter,
				query,
				showHiddenRecipes,
				tags: selectedTags,
				cuisine: selectedCuisine,
				hideConflictingRecipes,
				ratingFilter,
				maxTime,
				pantryOnly,
				pantryReadiness,
				presets: selectedPresets,
				cookStatus
			},
			kind,
			value,
			fromDetail: closingDetail,
			recipeHidden: wasHidden,
			fallbackView: 'discover'
		});
		if (page === 'planner') {
			recordCalendarScroll();
		}
		page = next.view;
		if (next.crossedViews) {
			priorityPantryIds = [];
			requestFilterTabScroll(DEFAULT_RECIPE_FILTER);
		}
		filter = next.state.filter;
		query = next.state.query;
		showHiddenRecipes = next.state.showHiddenRecipes;
		selectedTags = next.state.tags;
		selectedCuisine = next.state.cuisine;
		hideConflictingRecipes = next.state.hideConflictingRecipes;
		ratingFilter = next.state.ratingFilter;
		maxTime = next.state.maxTime;
		pantryOnly = next.state.pantryOnly;
		pantryReadiness = next.state.pantryReadiness;
		selectedPresets = next.state.presets;
		cookStatus = next.state.cookStatus ?? 'all';
		if (closingDetail) {
			detailBadgeClosing = true;
			pendingBadgeChipKey =
				kind === 'cuisine'
					? next.state.cuisine
						? `cuisine:${normalizeRecipeFacetKey(next.state.cuisine)}`
						: null
					: isRecipeTagActive(next.state.tags, value)
						? `tag:${normalizeRecipeFacetKey(value)}`
						: null;
			detailReturnDialog = '';
			closeRecipeDetail();
		}
		announceRecipeFilter(false);
		if (closingDetail && typeof document !== 'undefined') {
			void tick().then(() => {
				if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
				const scrollTarget =
					document.querySelector<HTMLElement>('.active-recipe-filters') ??
					document.querySelector<HTMLElement>('.recipe-toolbar');
				scrollTarget?.scrollIntoView?.({
					behavior: prefersReducedMotion() ? 'instant' : 'smooth',
					block: 'nearest'
				});
			});
		}
	}
	function applyTagBadge(tag: string, fromDetail = false) {
		applyRecipeBadge('tag', tag, fromDetail);
	}
	function applyCuisineBadge(cuisine: string, fromDetail = false) {
		applyRecipeBadge('cuisine', cuisine, fromDetail);
	}
	function removeTagFilter(tag: string) {
		selectedTags = removeRecipeTagFilter(selectedTags, tag);
		announceRecipeFilter(false);
	}
	function clearCuisineFilter() {
		selectedCuisine = '';
		announceRecipeFilter(false);
	}
	function isCuisineActive(cuisine: string): boolean {
		return isRecipeCuisineActive(selectedCuisine, cuisine);
	}
	function resolveRecipeDetailFallbackFocus(): HTMLElement | null {
		if (typeof document === 'undefined' || typeof document.querySelector !== 'function') {
			return null;
		}
		if (pendingBadgeChipKey) {
			const activeBar = document.querySelector<HTMLElement>('.active-recipe-filters');
			const chips =
				typeof activeBar?.querySelectorAll === 'function'
					? Array.from(activeBar.querySelectorAll<HTMLElement>('.active-filter-chip'))
					: [];
			const matched = chips.find((chip) => chip.dataset?.facetChip === pendingBadgeChipKey);
			if (matched) return matched;
		}
		return (
			document.querySelector<HTMLElement>('.active-filter-chip') ??
			document.querySelector<HTMLElement>('.search-box input')
		);
	}
	bindFilterTabsStrip({
		getContainer: () => filterTabs,
		getTargetKey: () => {
			const currentContainer = filterTabs;
			const currentPage = page;
			const request = filterTabsScrollRequest;
			if (currentPage !== 'discover' && currentPage !== 'saved') {
				lastFilterStripPage = currentPage;
				lastFilterStripContainer = null;
				return null;
			}
			if (!currentContainer) {
				lastFilterStripContainer = null;
				return null;
			}
			const viewChanged =
				currentPage !== lastFilterStripPage || currentContainer !== lastFilterStripContainer;
			lastFilterStripPage = currentPage;
			lastFilterStripContainer = currentContainer;
			if (viewChanged) {
				return untrack(() =>
					resolveActiveFilterTabKey({
						preferred: lastActivePill,
						filter,
						pantryOnly: isPantryFilterActive,
						quickAndEasy: isQuickAndEasyActive,
						presets: selectedPresets,
						cookStatus,
						hideConflictingRecipes:
							isRecipeBrowseView(currentPage) && hideConflictingRecipes && hasDietaryRestrictions,
						showHiddenRecipes,
						pantryFilterKey: PANTRY_FILTER
					})
				);
			}
			return request.nonce > 0 ? request.key : null;
		},
		datasetKey: 'filter',
		syncOverflow: syncFilterOverflow,
		resetOverflow: () => {
			filterOverflow = measureFilterTabsOverflow(null);
		}
	});
	setStatusDomEnv({
		get document() {
			return typeof document !== 'undefined' ? document : undefined;
		},
		get window() {
			return typeof window !== 'undefined' ? window : undefined;
		},
		get ResizeObserver() {
			return typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined;
		}
	});
	let exporting = $state(false);
	let busy = $state(false);
	let generateBusy = $state(false);
	let nutritionBusy = $state(false);
	let nutritionRecipeId = $state('');
	let searchBusy = $state(false);
	const generateWorkflow = createScopedWorkflow<void>({
		onBusyChange: (next) => {
			generateBusy = next;
		}
	});
	const nutritionWorkflow = createScopedWorkflow<string>({
		onBusyChange: (next) => {
			nutritionBusy = next;
		},
		onContextChange: (next) => {
			nutritionRecipeId = next ?? '';
		}
	});
	const searchWorkflow = createScopedWorkflow<void>({
		onBusyChange: (next) => {
			searchBusy = next;
		}
	});
	let scanBusy = $state(false);
	let scanReviewOwner = $state('');
	let scanController: AbortController | undefined;
	let previewController: AbortController | undefined;
	let scanGeneration = 0;
	function abortStagedScanPreview() {
		previewController?.abort();
		previewController = undefined;
		stagedScanPreview = '';
	}
	function cancelScan(silent = false) {
		if (!scanBusy && !stagedScanFile && !previewController) return;
		const wasBusy = scanBusy;
		scanGeneration++;
		scanController?.abort();
		scanController = undefined;
		abortStagedScanPreview();
		scanBusy = false;
		stagedScanFile = null;
		stagedScanUntried = false;
		scanReviewOwner = '';
		if (imageInput) imageInput.value = '';
		if (!silent && wasBusy) notify('Photo scan cancelled.');
	}
	let generatedBatch = $state<GeneratedRecipeBatch>(emptyGeneratedBatch());
	let generateReviewHeading = $state<HTMLHeadingElement>();
	let pendingNutrition = $state<{
		recipeId: string;
		nutrition: Recipe['nutrition'];
		requested: NutritionRefreshSnapshot;
	} | null>(null);
	function cancelGenerate(clearBatch: boolean | Event = false) {
		if (generateWorkflow.cancel() && modal === 'generate') error = '';
		if (clearBatch === true) generatedBatch = emptyGeneratedBatch();
	}
	function cancelNutrition(clearStaged: boolean | Event = true) {
		nutritionWorkflow.cancel();
		if (clearStaged !== false) pendingNutrition = null;
	}
	function cancelSearch() {
		if (searchWorkflow.cancel() && modal === 'search') error = '';
	}
	function cancelAllAIWorkflows() {
		cancelScan(true);
		cancelGenerate(true);
		cancelNutrition(true);
		searchWorkflow.cancel();
	}
	let mobileNav = $state(false);
	let mobileViewport = $state(false);
	let mobileMenuButton = $state<HTMLButtonElement | null>(null);
	let mobileDrawerOpen = $derived(mobileViewport && mobileNav);
	let mobileCalendar = $state(
		typeof window !== 'undefined' &&
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(max-width: 650px), (max-height: 500px) and (orientation: landscape)')
				.matches
	);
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
		signOut: 'Sign out',
		export: 'Export data',
		delete: 'Delete account',
		recover: 'Recover your account',
		reset: 'Reset password',
		deleteRecipe: 'Delete recipe',
		deleteBatchRecipes: 'Delete selected recipes',
		editMeal: 'Edit planned meal',
		cookMeal: 'Complete cooking',
		plan: 'Plan a meal',
		pickRecipe: 'Choose a recipe',
		taste: 'Recipe preferences',
		search: 'Find recipes online'
	};
	type LazyModalKey =
		| 'recipeDetail'
		| 'recipeEditor'
		| 'recipeImport'
		| 'voiceSettings'
		| 'aiConnection'
		| 'butlerChat';
	let RecipeDetailComponent = $state.raw<
		(typeof import('#lib/components/RecipeDetail.svelte'))['default'] | null
	>(null);
	let ButlerChatComponent = $state.raw<
		(typeof import('#lib/components/ButlerChat.svelte'))['default'] | null
	>(null);
	let RecipeEditorComponent = $state.raw<
		(typeof import('#lib/components/RecipeEditor.svelte'))['default'] | null
	>(null);
	let RecipeImportComponent = $state.raw<
		(typeof import('#lib/components/RecipeImport.svelte'))['default'] | null
	>(null);
	let VoiceSettingsComponent = $state.raw<
		(typeof import('#lib/components/VoiceSettings.svelte'))['default'] | null
	>(null);
	let AIConnectionComponent = $state.raw<
		(typeof import('#lib/components/AIConnection.svelte'))['default'] | null
	>(null);
	let modalErrors = $state<Record<LazyModalKey, string>>({
		recipeDetail: '',
		recipeEditor: '',
		recipeImport: '',
		voiceSettings: '',
		aiConnection: '',
		butlerChat: ''
	});
	const modalPreloader = createModalPreloader({
		recipeDetail: () =>
			import('#lib/components/RecipeDetail.svelte').then(
				(m) => (RecipeDetailComponent = m.default)
			),
		recipeEditor: () =>
			import('#lib/components/RecipeEditor.svelte').then(
				(m) => (RecipeEditorComponent = m.default)
			),
		recipeImport: () =>
			import('#lib/components/RecipeImport.svelte').then(
				(m) => (RecipeImportComponent = m.default)
			),
		voiceSettings: () =>
			import('#lib/components/VoiceSettings.svelte').then((m) => {
				const restoreHeading =
					typeof document !== 'undefined' &&
					document.activeElement?.id === 'voice-settings-heading';
				VoiceSettingsComponent = m.default;
				if (restoreHeading) {
					void tick().then(() => {
						if (modal === 'settings') document.getElementById('voice-settings-heading')?.focus();
					});
				}
				return m.default;
			}),
		aiConnection: () =>
			import('#lib/components/AIConnection.svelte').then((m) => {
				const restoreHeading =
					typeof document !== 'undefined' && document.activeElement?.id === 'ai-connection-heading';
				AIConnectionComponent = m.default;
				if (restoreHeading) {
					void tick().then(() => {
						if (modal === 'settings') document.getElementById('ai-connection-heading')?.focus();
					});
				}
				return m.default;
			}),
		butlerChat: () =>
			import('#lib/components/ButlerChat.svelte').then((m) => (ButlerChatComponent = m.default)),
		butlerChatHelpers: () => import('#lib/butler-chat.ts'),
		butlerCommands: () => import('#lib/butler.ts'),
		voiceCapture: () => import('#lib/voice-capture.ts').then((m) => m.VoiceCapture)
	});
	const warmModal = (key: Parameters<typeof modalPreloader.warm>[0]) => {
		modalPreloader.warm(key, typeof navigator !== 'undefined' ? navigator : null);
	};
	const warmSettings = () => {
		warmModal('voiceSettings');
		warmModal('aiConnection');
	};
	async function loadModal(key: LazyModalKey) {
		modalErrors[key] = '';
		try {
			await modalPreloader.load(key);
			return true;
		} catch {
			modalErrors[key] = 'Could not load this view. Check your connection and try again.';
			return false;
		}
	}
	const loadSettingsModules = () =>
		Promise.all([loadModal('voiceSettings'), loadModal('aiConnection')]).then(
			([voiceOk, aiOk]) => voiceOk && aiOk
		);
	function focusSettingsHeading(headingId: string) {
		if (typeof document === 'undefined') return;
		const active = document.activeElement as { tagName?: string } | null | undefined;
		const tag = active?.tagName?.toUpperCase();
		const inField = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
		if (!inField) document.getElementById(headingId)?.focus();
	}
	let quizTime = $state<CookingTimeOption>(45);
	let quizComplexity = $state('Easy');
	let quizCuisines = $state<string[]>([]);
	let quizDiet = $state<DietValue>('none');
	let quizAllergies = $state('');
	let quizDietaryOpen = $state(false);
	let generateMaxTime = $state<CookingTimeOption>(45);
	let generateDiet = $state<DietValue>('none');
	let generateAllergies = $state('');
	let generateDraftReady = false;
	let dialogEl: HTMLDivElement | undefined;
	let settingsHeadingEl = $state<HTMLHeadingElement>();
	let dialogFormEl = $state<HTMLFormElement>();
	let formSubmitted = $state(false);
	let settingsSubmitted = $state(false);
	let aiBudgetInvalid = $state(false);
	let authErrorStatus = $state<number | null>(null);
	let lastModal = '';
	function syncGenerateDraft(overrides?: GenerateGuestFilters) {
		const nextDraft = createGenerateDraft(kitchen.preferences);
		if (overrides) {
			const merged = applyGenerateGuestFilters({ ...nextDraft }, overrides);
			nextDraft.maxTime = normalizeCookingTimeOption(merged.maxTime);
			nextDraft.diet = normalizeDietOption(merged.diet);
			nextDraft.allergies = normalizeAllergies(merged.allergies);
		}
		generateMaxTime = nextDraft.maxTime;
		generateDiet = nextDraft.diet;
		generateAllergies = nextDraft.allergies;
		generateDraftReady = true;
	}
	function resetGenerateDraft() {
		generateDraftReady = false;
		const nextDraft = createGenerateDraft(kitchen.preferences);
		generateMaxTime = nextDraft.maxTime;
		generateDiet = nextDraft.diet;
		generateAllergies = nextDraft.allergies;
	}
	$effect(() => {
		if (modal !== lastModal) {
			if (modal === 'generate' && !generateDraftReady) {
				syncGenerateDraft();
			} else if (lastModal === 'generate' && modal !== 'generate') {
				generateDraftReady = false;
			}
			if (modal === 'onboarding') {
				quizDietaryOpen = quizDiet !== 'none' || Boolean(quizAllergies.trim());
			}
			lastModal = modal;
			formSubmitted = false;
			settingsSubmitted = false;
			authErrorStatus = null;
			pendingInviteSignupConfirm = false;
			householdRenameSubmitted = false;
			householdRenameError = '';
			if (modal !== 'confirmJoin') pendingJoinTarget = null;
		}
	});
	function clearDialogError() {
		if (error) error = '';
		authErrorStatus = null;
		if (pendingInviteSignupConfirm && !authInviteCode.trim()) {
			pendingInviteSignupConfirm = false;
		}
	}
	$effect(() => {
		if (generateBusy && modal !== 'generate') {
			generateWorkflow.cancel();
		}
	});
	$effect(() => {
		if (searchBusy && modal !== 'search') {
			searchWorkflow.cancel();
		}
	});
	$effect(() => {
		const detailInert = isRecipeDetailInert(modal, editingRecipe);
		if (
			nutritionBusy &&
			(!selected ||
				selected.id !== nutritionRecipeId ||
				detailInert ||
				!kitchen.recipes.some((recipe) => recipe.id === nutritionRecipeId))
		) {
			nutritionWorkflow.cancel();
		}
		const staged = pendingNutrition;
		if (staged) {
			const liveRecipe = kitchen.recipes.find((recipe) => recipe.id === staged.recipeId);
			if (
				!selected ||
				selected.id !== staged.recipeId ||
				!liveRecipe ||
				(staged.requested &&
					!applyNutritionRefresh([liveRecipe], staged.recipeId, staged.requested, staged.nutrition)
						?.applied)
			) {
				pendingNutrition = null;
			}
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
	function openModal(nextModal: string, trigger: HTMLElement | null = activeFocusedElement()) {
		if (nextModal && !modal) modalReturnFocus = trigger;
		else if (!nextModal) modalReturnFocus = null;
		if (nextModal !== modal) formSubmitted = false;
		if (nextModal === 'import') void loadModal('recipeImport');
		else if (nextModal === 'settings') void loadSettingsModules();
		modal = nextModal;
	}
	function pickRandomVisibleRecipe() {
		const picked = pickRandomRecipe(recipes, { excludeId: lastRandomRecipeId });
		if (!picked) return;
		lastRandomRecipeId = picked.id;
		openRecipeDetail(picked.id);
	}
	function openRecipeDetail(
		id: string | null,
		servings?: number,
		tab: 'recipe' | 'nutrition' = 'recipe',
		mealId?: string | null,
		options?: {
			restoreSession?: boolean;
			resumeFocusTarget?: ResumeFocusTarget;
			skipSnapshot?: boolean;
		}
	) {
		if (!options?.skipSnapshot && selected && selected.id !== id) {
			snapshotCurrentCookingSession(null);
		}
		if (id) {
			detailBadgeClosing = false;
			pendingBadgeChipKey = null;
		}
		detailReturnDialog = '';
		if (id && !selected) detailReturnFocus = activeFocusedElement();
		else if (!id) detailReturnFocus = null;
		if (id) void loadModal('recipeDetail');
		if (id) {
			const session = cookingSessions[sessionKeyForRecipe(id)];
			const activeSession = isCookingSessionActive(session) ? session : undefined;
			const targetRecipe = recipesById.get(id);
			const restoredSession = options?.restoreSession ? session : activeSession;
			const candidateMealId =
				mealId !== undefined ? mealId : options?.restoreSession ? session?.mealId : null;
			const boundMeal = findCookingSessionMeal(kitchen.meals, candidateMealId, id);
			const resolvedMealId = mealId !== undefined ? mealId : (boundMeal?.id ?? null);
			const requestedServings = servings ?? boundMeal?.servings;
			const resolvedServings =
				restoredSession?.customServings !== undefined
					? restoredSession.customServings
					: targetRecipe
						? requestedServings !== undefined
							? resolveCookingSessionServings(
									restoredSession,
									requestedServings,
									targetRecipe.servings
								)
							: undefined
						: requestedServings;
			selectedMealServings = resolvedServings;
			selectedMealId = resolvedMealId;
			selectedDetailHasCustomServings = restoredSession?.customServings !== undefined;
			selectedDetailNutritionMode = restoredSession?.nutritionMode ?? 'serving';
			selectedDetailScrollTop = options?.restoreSession ? (session?.scrollTop ?? 0) : 0;
			selectedDetailResumeFocusTarget = options?.resumeFocusTarget ?? null;
			selectedDetailTab = options?.restoreSession ? (session?.tab ?? tab) : tab;
		} else {
			selectedMealServings = undefined;
			selectedMealId = null;
			selectedDetailHasCustomServings = false;
			selectedDetailNutritionMode = 'serving';
			selectedDetailScrollTop = 0;
			selectedDetailResumeFocusTarget = null;
			selectedDetailTab = 'recipe';
		}
		selectedId = id;
	}
	function closeRecipeDetail() {
		const returnTarget = detailReturnFocus;
		const next = resolveClosedRecipeDetail(detailReturnDialog, searchResults.length > 0);
		detailReturnDialog = next.detailReturnDialog;
		cancelNutrition(true);
		openRecipeDetail(null);
		if (next.modal === 'search') {
			resumeDialog = '';
			error = '';
			openModal('search', returnTarget);
		}
	}
	function startRecipeEditor(draft: Recipe, mode: 'create' | 'edit') {
		void loadModal('recipeEditor');
		if (!editingRecipe) editorReturnFocus = activeFocusedElement();
		editingRecipeMode = mode;
		editingRecipe = draft;
	}
	function closeRecipeEditor() {
		editorReturnFocus = null;
		editingRecipe = null;
		editingRecipeBase = null;
		editingRecipeBaseline = null;
		editingRecipeMode = 'edit';
		error = '';
	}
	function openOnboarding(eventOrTrigger?: Event | HTMLElement | null) {
		const trigger =
			eventOrTrigger && 'focus' in eventOrTrigger ? eventOrTrigger : activeFocusedElement();
		parentModal = modal === 'settings' || modal === 'taste' ? modal : '';
		quizTime = normalizeCookingTimeOption(kitchen.preferences.maxTime);
		quizComplexity = normalizeComplexityOption(kitchen.preferences.complexity);
		quizCuisines = [...(kitchen.preferences.cuisines ?? [])];
		quizDiet = normalizeDietOption(kitchen.preferences.diet);
		quizAllergies = normalizeAllergies(kitchen.preferences.allergies);
		quizDietaryOpen = hasActiveDietaryRestrictions(kitchen.preferences);
		formSubmitted = false;
		openModal('onboarding', trigger);
	}
	function openGenerate(
		overrides?: GenerateGuestFilters,
		eventOrTrigger?: Event | HTMLElement | null
	) {
		const trigger =
			eventOrTrigger && 'focus' in eventOrTrigger ? eventOrTrigger : activeFocusedElement();
		if (generatedBatch.reviewing) {
			generatedBatch.reviewing = false;
		}
		syncGenerateDraft(overrides);
		formSubmitted = false;
		error = '';
		mobileNav = false;
		openModal('generate', trigger);
	}
	function openAuthentication(eventOrTrigger?: Event | HTMLElement | null) {
		const trigger =
			eventOrTrigger && 'focus' in eventOrTrigger ? eventOrTrigger : activeFocusedElement();
		if (installationAuthMode === 'oidc') {
			window.location.assign(
				buildManagedLoginUrl(providerLoginUrl ?? '/auth/login', window.location.href)
			);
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
		if (resetToken) authMode = 'login';
		mobileNav = false;
		openModal('auth', trigger);
	}
	function requireActiveHouseholdSession(
		message = HOUSEHOLD_LOCKED_EDIT_MESSAGE,
		trigger?: HTMLElement | null
	): boolean {
		if (!householdLocked) return true;
		if (householdLocked) {
			openAuthentication(trigger);
			notify(message);
		}
		return false;
	}
	function resetRecipeSubflows(preserveSelected = false) {
		nutritionWorkflow.cancel();
		const cleared = clearRecipeSubflowState();
		if (!preserveSelected) {
			cancelNutrition(true);
			detailReturnFocus = null;
			detailReturnDialog = cleared.detailReturnDialog;
			selectedId = cleared.selectedId;
			selectedMealId = cleared.selectedMealId;
			selectedMealServings = cleared.selectedMealServings;
			selectedDetailHasCustomServings = false;
			selectedDetailNutritionMode = 'serving';
			selectedDetailScrollTop = 0;
			selectedDetailResumeFocusTarget = null;
			selectedDetailTab = 'recipe';
			focusCookedRecipeRating = false;
			clearPinnedButlerRecipe();
		}
		editorReturnFocus = null;
		editingRecipe = cleared.editingRecipe;
		editingRecipeBase = null;
		editingRecipeBaseline = null;
		editingRecipeMode = cleared.editingRecipeMode;
		recipeToDeleteId = cleared.recipeToDeleteId;
		batchDeleteRecipeIds = [];
		plannedRecipeId = cleared.plannedRecipeId;
		resetMealDialogState();
	}
	function clearHouseholdViewState(preserveSelected = false) {
		resetRecipeSubflows(preserveSelected);
		if (!preserveSelected) {
			cookingSessions = {};
			cookingSteps = {};
		}
		resetQuickPlannerServingsState();
		butlerOpen = false;
		weekOffset = 0;
		plannerVisited = false;
		plannerScrollByWeek.clear();
		pendingPlannerScrollDate = '';
		calendarScrollPendingToken = 0;
		pantryDraft = null;
		pantryEditSubmitted = false;
		clearEditingShoppingState();
		shoppingFilter = 'all';
		shoppingSourceFilter = 'all';
		shoppingStoreFilter = 'all';
		shoppingQuickStore = '';
		recentlyAddedShoppingIds = [];
		trackedScopes = [];
		trackedRecipeScopes = [];
		householdName = '';
		householdNameDraft = '';
		householdRenameSubmitted = false;
		householdRenameError = '';
		pendingJoinTarget = null;
		hideConflictingRecipes = false;
		cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
		pendingSyncEchoJson = null;
		unmodifiedSyncEchoJson = null;
		pendingUnsyncedExit = null;
		pendingExport = null;
		joinDiscardConfirmed = false;
		parentModal = '';
	}
	function reconcileRecipeSelection(recipes: Recipe[]) {
		const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
		if (selectedId && !byId.has(selectedId)) {
			detailReturnFocus = null;
			selectedId = null;
			selectedMealId = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}
		if (recipeToDeleteId && !byId.has(recipeToDeleteId)) {
			recipeToDeleteId = null;
			if (modal === 'deleteRecipe') openModal('');
		}
		if (batchDeleteRecipeIds.length) {
			const surviving = batchDeleteRecipeIds.filter((id) => byId.has(id));
			if (surviving.length !== batchDeleteRecipeIds.length) {
				batchDeleteRecipeIds = surviving;
			}
			if (!surviving.length && modal === 'deleteBatchRecipes') openModal('');
		}
		if (plannedRecipeId && !byId.has(plannedRecipeId)) {
			plannedRecipeId = null;
			if (modal === 'plan') {
				resetMealDialogState();
				openModal('');
			}
		}
		if (pinnedButlerRecipeId && !byId.has(pinnedButlerRecipeId)) {
			clearPinnedButlerRecipe();
		}
		const prefix = ownerSessionPrefix();
		for (const key of Object.keys(cookingSessions)) {
			if (!key.startsWith(prefix)) continue;
			const recipeId = key.slice(prefix.length);
			if (!byId.has(recipeId)) {
				removeCookingSessionEntry(key);
				delete cookingSteps[key];
			}
		}
	}
	function syncTrackedScopesFromKitchen(state: Pick<AppState, 'shopping' | 'recipes' | 'meals'>) {
		trackedScopes = activeMealPlanScopes(state.shopping, {
			meals: state.meals,
			now: currentCalendarNow()
		});
		trackedRecipeScopes = activeRecipeScopeIds(state.shopping, state.recipes);
	}
	function pruneCoverUploadQueueForKitchen(state: Pick<AppState, 'recipes'>) {
		if (!user || !kitchenLoaded || !syncReady) return;
		const storage = safeBrowserStorage('localStorage');
		const previousQueue = readCoverUploadQueue(storage, user);
		const nextQueue = pruneUnreferencedCoverUploadQueue(
			storage,
			user,
			collectReferencedCoverIds(state)
		);
		const retainedIds = new Set(nextQueue.ids);
		const prunedIds = previousQueue.ids.filter((id) => !retainedIds.has(id));
		if (prunedIds.length === 0) return;
		void deletePersistedCachedCovers(prunedIds);
		applyCoverQueueState(nextQueue);
	}
	function replaceKitchen(nextKitchen: AppState) {
		pruneCoverUploadQueueForKitchen(nextKitchen);
		syncTrackedScopesFromKitchen(nextKitchen);
		kitchen = nextKitchen;
		pruneEditingShoppingState();
		reconcileRecipeSelection(nextKitchen.recipes);
	}
	function saveLastAccount(account: User) {
		if (managedAuth) return;
		try {
			safeBrowserStorage('localStorage')?.setItem(
				'flavorithm-last-account',
				JSON.stringify(account)
			);
		} catch {}
	}
	function clearManagedIdentity() {
		clearCoverUploadQueueForUser(user);
		clearTimeout(saveTimer);
		kitchenPersistence?.cancel();
		cancelAllAIWorkflows();
		voiceController.signOut();
		pantryInput = '';
		pantryExpires = '';
		importSession = emptyImportSession();
		shoppingText = '';
		resumeDialog = '';
		clearOnlineSearchState();
		clearPendingAIState();
		clearAIConnectionState();
		clearHouseholdViewState();
		kitchenSync?.clearContext();
		quarantinedSync = false;
		detachedRecovery = false;
		abortCoverRestore(true);
		void clearCachedCovers();
		detachedRecoveryEntries = [];
		clearDetachedRecoveryUndo();
		resetBackupImportDialogState();
		user = null;
		sessionExpired = false;
		syncEditable = false;
		trackedScopes = [];
		trackedRecipeScopes = [];
		syncStatusOwner(true);
		editingRecipe = null;
		editingRecipeMode = 'edit';
		resetAccountForms(null);
		kitchen = createInitialState();
		markKitchenClean();
		cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
		kitchenLoaded = false;
		showStarter = false;
		stateEtag = null;
		lastSyncCheckedAt = null;
		revalidatingSync = false;
		const storage = safeBrowserStorage('localStorage');
		storage?.removeItem('flavorithm-last-account');
		if (storage) {
			clearGuestData(storage);
			quarantineLegacyKitchen(storage);
		}
		members = [];
		householdInvites = [];
		canManageHousehold = false;
		inviteCode = '';
		currentInviteId = '';
		confirmingInviteId = '';
		inviteCopied = false;
		confirmCloseUncopiedInvite = false;
		joinCode = '';
		deletePassword = '';
		parentModal = '';
		resetPantryFilters();
	}
	function renewManagedSession(error: unknown) {
		if (!navigator.onLine || (error as { status?: number })?.status !== 401) return;
		if (installationAuthMode === 'oidc') {
			window.location.assign(
				buildManagedLoginUrl(providerLoginUrl ?? '/auth/login', window.location.href)
			);
		} else if (installationAuthMode === 'proxy') window.location.reload();
	}
	function startSessionRenewal() {
		if (user && !sessionExpired) {
			commitInlineEdits();
			if (syncEditable) kitchenSync?.stage(sanitizeKitchenState(kitchen));
		}
		if (installationAuthMode === 'oidc') {
			clearManagedIdentity();
			window.location.assign(
				buildManagedLoginUrl(providerLoginUrl ?? '/auth/login', window.location.href)
			);
			return;
		}
		if (installationAuthMode === 'proxy') {
			clearManagedIdentity();
			window.location.reload();
			return;
		}
		if (installationAuthMode === 'invalid') {
			notify('Sign-in is unavailable because authentication is misconfigured.');
			return;
		}
		authMode = 'login';
		if (user?.email) email = user.email;
		error = '';
		mobileNav = false;
		modal = 'auth';
	}
	function markSessionExpired(
		message = 'Your session expired. Sign in again to sync edits saved on this device.',
		options?: { preserveCoverQueue?: boolean }
	) {
		if (!user || sessionExpired) return;
		const preserveCoverQueue = options?.preserveCoverQueue ?? true;
		const retainedCoverIds = preserveCoverQueue
			? readCoverUploadQueue(safeBrowserStorage('localStorage'), user).ids
			: [];
		if (!preserveCoverQueue) clearCoverUploadQueueForUser(user);
		dismissToast();
		kitchenPersistence?.flush();
		if (syncEditable && shouldStageHouseholdKitchen({ user, sessionExpired })) {
			kitchenSync?.stage(sanitizeKitchenState(kitchen));
		}
		clearTimeout(saveTimer);
		cancelAllAIWorkflows();
		clearAIConnectionState();
		clearPendingAIState();
		stagedScanFile = null;
		if (imageInput) imageInput.value = '';
		pantryInput = '';
		pantryExpires = '';
		prompt = '';
		invalidateImportSessionUndo(importSession);
		importSession = emptyImportSession();
		resumeDialog = '';
		clearOnlineSearchState();
		clearHouseholdViewState();
		abortCoverRestore(true, { clearCache: retainedCoverIds.length === 0 });
		if (preserveCoverQueue) {
			hydrateCoverQueueForUser(user);
			void clearCachedCoversExcept(retainedCoverIds);
		} else {
			void clearCachedCovers();
		}
		if (modal && !['auth', 'recover', 'reset', 'settings'].includes(modal)) {
			openModal('');
			error = '';
		}
		sessionExpired = true;
		syncErrors = message;
		if (!sessionExpiryNotified && installationAuthMode === 'local') {
			sessionExpiryNotified = true;
			notify(SESSION_EXPIRED_MESSAGE);
		}
	}
	function clearSessionExpired() {
		sessionExpired = false;
		sessionExpiryNotified = false;
	}
	function restoreGuestSession(options: { preserveLastAccount?: boolean } = {}) {
		clearCoverUploadQueueForUser(user);
		abortCoverRestore(true);
		cancelAllAIWorkflows();
		clearTimeout(saveTimer);
		kitchenPersistence?.cancel();
		const storage = safeBrowserStorage('localStorage') ?? createMemoryStorageFallback();
		const guest = teardownToGuestKitchen({
			storage,
			preserveLastAccount: options.preserveLastAccount,
			clearAIConnectionState,
			clearSyncContext: () => kitchenSync?.clearContext(),
			clearCachedCovers: () => clearCachedCovers()
		});
		clearSessionExpired();
		quarantinedSync = false;
		detachedRecovery = false;
		detachedRecoveryEntries = [];
		clearDetachedRecoveryUndo();
		abortCoverRestore(true);
		resetBackupImportDialogState();
		user = null;
		syncEditable = false;
		syncStatusOwner(true);
		resetAccountForms(null);
		stateEtag = null;
		clearActiveInvite();
		joinCode = '';
		members = [];
		householdInvites = [];
		canManageHousehold = false;
		memberToRemove = null;
		clearPinnedButlerRecipe();
		clearHouseholdViewState();
		closeRecipeEditor();
		voiceController.clearSession(false);
		shoppingText = '';
		voiceController.resetShoppingDraft();
		pantryInput = '';
		pantryExpires = '';
		prompt = '';
		invalidateImportSessionUndo(importSession);
		importSession = emptyImportSession();
		resumeDialog = '';
		clearOnlineSearchState();
		clearPendingAIState();
		priorityPantryIds = [];
		resetPantryFilters();
		replaceKitchen(guest.kitchen);
		markKitchenClean();
		showStarter = guest.showStarter;
		cookedHistoryLimit = COOKED_HISTORY_PAGE_SIZE;
		kitchenLoaded = true;
		syncing = false;
		syncErrors = '';
	}
	function handleSessionExpiryFailure(status: number, data: unknown, message?: string): boolean {
		const localExpiry = isLocalSessionExpiredResponse({ status, managedAuth, user, data });
		const managedExpiry =
			managedAuth &&
			status === 401 &&
			typeof data === 'object' &&
			data !== null &&
			!Array.isArray(data) &&
			((data as { code?: unknown }).code === 'session_expired' ||
				(data as { error?: unknown }).error === 'Authentication required');
		if (!localExpiry && !managedExpiry) return false;
		const errorMessage =
			message ||
			(data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
				? data.error
				: 'Your session expired. Sign in again to sync edits saved on this device.');
		if (user) markSessionExpired(errorMessage);
		else if (managedAuth) {
			clearManagedIdentity();
			renewManagedSession({ status: 401 });
		}
		return true;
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
	function dismissPreferencePrompt() {
		if (!requireActiveHouseholdSession()) return;
		if (!kitchen.preferences.onboardingStatus) kitchen.preferences.onboardingStatus = 'skipped';
	}
	function dismissOnboarding() {
		if (!requireActiveHouseholdSession()) return;
		dismissPreferencePrompt();
		completePostSetupSurface();
	}
	function finishOnboarding(event: SubmitEvent) {
		event.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		Object.assign(kitchen.preferences, {
			maxTime: quizTime,
			complexity: quizComplexity,
			cuisines: [...quizCuisines],
			diet: normalizeDiet(quizDiet),
			allergies: normalizeAllergies(quizAllergies).trim(),
			onboardingStatus: 'completed'
		});
		if (!hasActiveDietaryRestrictions(kitchen.preferences)) {
			hideConflictingRecipes = false;
		}
		completePostSetupSurface();
		notify('Preferences saved.');
	}

	let detailReturnFocus = $state.raw<HTMLElement | null>(null);
	let detailReturnDialog = $state<DetailReturnDialog>('');
	let editorReturnFocus = $state.raw<HTMLElement | null>(null);
	let modalReturnFocus = $state.raw<HTMLElement | null>(null);
	let selectedId = $state<string | null>(null);
	let selectedDetailTab = $state<'recipe' | 'nutrition'>('recipe');
	let recipeDetail = $state<RecipeDetailType>();
	let editingRecipe = $state<Recipe | null>(null);
	let editingRecipeBase = $state<Recipe | null>(null);
	let editingRecipeBaseline = $state<RecipeDraftBaseline | null>(null);
	let editingRecipeMode = $state<'create' | 'edit'>('edit');
	let recipeEditor = $state<RecipeEditorType>();
	let recipeToDeleteId = $state<string | null>(null);
	let batchDeleteRecipeIds = $state<string[]>([]);
	let plannedRecipeId = $state<string | null>(null);
	let pantryInput = $state('');
	let pantryExpires = $state('');
	let stagedScanItems = $state<StagedPantryItem[]>([]);
	let authMode = $state('register');
	let name = $state('');
	let email = $state('');
	let password = $state('');
	let authInviteCode = $state('');
	let pendingInviteSignupConfirm = $state(false);
	let guestBackedUpJson: string | null = null;
	let error = $state('');
	let apiKey = $state('');
	let voice = $state(createInitialVoiceSnapshot());
	let voiceBusy = $derived(voice.busy);
	let voiceBlocking = $derived(voice.blocking);
	let shoppingMicButton = $state<HTMLButtonElement>();
	let pantryVoiceButton = $state<HTMLButtonElement>();
	type AccountCapabilities = { emailDelivery: boolean; recipeSearch: boolean };
	let capabilities = $state<AccountCapabilities>(
		untrack(() => ({
			emailDelivery: Boolean(data?.capabilities?.emailDelivery),
			recipeSearch: Boolean(data?.capabilities?.recipeSearch)
		}))
	);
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
	let lastProfileUserKey = $state('');
	let profileFormSynced = $derived(
		Boolean(
			user &&
			(lastProfileUserKey === `${user.id}:${user.name}:${user.email}` ||
				profileName !== '' ||
				profileEmail !== '')
		)
	);
	let profileEmailChanged = $derived(
		Boolean(
			user && profileFormSynced && profileEmail.trim().toLowerCase() !== user.email.toLowerCase()
		)
	);
	let profileDirty = $derived(
		Boolean(user && profileFormSynced && (profileName.trim() !== user.name || profileEmailChanged))
	);
	let accountFormsDirty = $derived(
		Boolean(
			user &&
			!managedAuth &&
			(profileDirty ||
				profileCurrentPassword ||
				currentPassword ||
				newPassword ||
				confirmNewPassword)
		)
	);
	let pendingSettingsDiscard = $state<null | 'confirm' | 'dismiss'>(null);
	let settingsDiscardBannerEl = $state<HTMLDivElement | undefined>();
	$effect(() => {
		if (!accountFormsDirty || modal !== 'settings') {
			pendingSettingsDiscard = null;
		}
	});
	let profileNameError = $derived(profileSubmitted ? validateRegistrationName(profileName) : '');
	let profileEmailError = $derived(profileSubmitted ? validateEmail(profileEmail, 'register') : '');
	let profilePasswordError = $derived(
		profileSubmitted && profileEmailChanged
			? !profileCurrentPassword
				? 'Enter your current password to change your email address.'
				: validatePassword(profileCurrentPassword, 'login')
			: ''
	);
	let currentPasswordError = $derived(
		passwordSubmitted ? validatePassword(currentPassword, 'login') : ''
	);
	let newPasswordError = $derived(
		passwordSubmitted ? validatePassword(newPassword, 'register') : ''
	);
	let confirmPasswordError = $derived(
		passwordSubmitted
			? confirmNewPassword !== newPassword
				? 'New passwords do not match.'
				: validatePassword(confirmNewPassword, 'register')
			: ''
	);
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
		pendingSettingsDiscard = null;
		lastProfileUserKey = account ? `${account.id}:${account.name}:${account.email}` : '';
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
		hostShared?: boolean;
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
		(chatGPT.accounts ?? []).filter((a) => a.id !== HOST_CONNECTION_ID)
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

	let providers = $state<CatalogProvider[]>([]);
	let accountModels = $state<ConnectionModel[]>([]);
	let catalogLoading = $state(false);
	let catalogError = $state('');
	let catalogVersion = 0;
	let publicCatalogPromise: Promise<{ providers: CatalogProvider[] }> | null = null;
	let catalogPromise: Promise<void> | null = null;
	const accountCatalogCache = createAccountCatalogCache();
	let connectionModel = $derived(
		resolveConnectionModel(kitchen.preferences, providers, accountModels)
	);
	let activeModelReasoning = $derived(
		connectionModel.selectedModel ? (connectionModel.selectedModel.reasoning ?? null) : undefined
	);
	let prompt = $state('');
	let importSession = $state<ImportSession>(emptyImportSession());
	let pendingAIContinuation = $state<PendingAIContinuation | null>(null);
	let pendingVoiceContinuation = $state<VoiceContinuation | null>(null);
	let hostFallbackForcedPersonal = false;
	let stagedScanFile = $state<File | null>(null);
	let stagedScanUntried = $state(false);
	let scanPickerOwner: string | undefined;
	let stagedScanPreview = $state('');
	$effect.pre(() => {
		if (!stagedScanFile) stagedScanUntried = false;
	});
	$effect(() => {
		const file = stagedScanFile;
		const inPantryModal = modal === 'pantry';
		if (!file || !inPantryModal) {
			abortStagedScanPreview();
			return;
		}
		abortStagedScanPreview();
		const controller = new AbortController();
		previewController = controller;
		void preparePhotoPreview(file, { signal: controller.signal })
			.then((preview) => {
				if (
					!controller.signal.aborted &&
					previewController === controller &&
					stagedScanFile === file &&
					modal === 'pantry'
				) {
					stagedScanPreview = preview;
				}
			})
			.catch(() => {
				if (
					!controller.signal.aborted &&
					previewController === controller &&
					stagedScanFile === file
				) {
					stagedScanPreview = '';
				}
			});
		return () => {
			controller.abort();
			if (previewController === controller) {
				previewController = undefined;
			}
			stagedScanPreview = '';
		};
	});
	let resumeDialog = $state<ResumeDialog>('');
	let parentModal = $state<ParentModal>('');
	let settingsFocusTarget = $state<boolean | 'ai' | 'voice'>(false);
	let aiSettingsTouched = $state(false);
	let voiceSettingsTouched = $state(false);
	let settingsInitialAI = $state({
		provider: '',
		model: '',
		chatgptAccountId: undefined as string | undefined
	});
	let settingsInitialVoice = $state({
		provider: 'auto',
		model: ''
	});
	function snapshotSettingsInitialState() {
		settingsInitialAI = {
			provider: kitchen.preferences.provider,
			model: kitchen.preferences.model,
			chatgptAccountId: kitchen.preferences.chatgptAccountId
		};
		settingsInitialVoice = {
			provider: voice.provider,
			model: voice.model
		};
	}
	let lastSettingsModal = '';
	$effect(() => {
		if (modal !== lastSettingsModal) {
			const openedSettings = modal === 'settings';
			lastSettingsModal = modal;
			if (openedSettings) {
				aiSettingsTouched = false;
				voiceSettingsTouched = false;
				snapshotSettingsInitialState();
			} else {
				settingsFocusTarget = false;
				aiSettingsTouched = false;
				voiceSettingsTouched = false;
			}
		}
	});
	let aiSetupRequired = $derived(
		Boolean(pendingAIContinuation) ||
			settingsFocusTarget === true ||
			settingsFocusTarget === 'ai' ||
			aiSettingsTouched ||
			(modal === 'settings' &&
				(kitchen.preferences.provider !== settingsInitialAI.provider ||
					kitchen.preferences.model !== settingsInitialAI.model ||
					kitchen.preferences.chatgptAccountId !== settingsInitialAI.chatgptAccountId))
	);
	let voiceSetupRequired = $derived(
		settingsFocusTarget === 'voice' ||
			voiceSettingsTouched ||
			(modal === 'settings' &&
				(voice.provider !== settingsInitialVoice.provider ||
					voice.model !== settingsInitialVoice.model))
	);
	let searchQuery = $state('');
	let searchedQuery = $state('');
	let searchResults = $state<{ title: string; url: string; description: string }[]>([]);
	let importFromSearch = $state(false);
	let autoStartImport = $state(false);
	function clearOnlineSearchState() {
		searchQuery = '';
		searchedQuery = '';
		searchResults = [];
		hasSearchedOnline = false;
		importFromSearch = false;
		autoStartImport = false;
		detailReturnDialog = '';
	}
	let savedRecipes = $derived(kitchen.recipes.filter((recipe) => recipe.saved));
	let searchResultMatches = $derived(
		searchResults.map((result) => findMatchingSavedRecipe(savedRecipes, { url: result.url }))
	);
	let searchResultLabels = $derived.by(() => {
		const disambiguate = createLabelDisambiguator();
		return searchResults.map((result, index) => {
			const match = searchResultMatches[index];
			return match
				? disambiguate(
						prefixSafeLabel('Open saved', match.recipe.title || result.title || result.url)
					)
				: disambiguate(prefixSafeLabel('Import recipe', result.title || result.url));
		});
	});
	type HouseholdMember = { id: string; name: string; email: string; role: string };
	type HouseholdInvite = { inviteId: string; expiresAt: number };
	let householdName = $state('');
	let householdNameDraft = $state('');
	let householdRenameSubmitted = $state(false);
	let householdRenameError = $state('');
	let householdRenameFormEl = $state<HTMLElement | undefined>();
	let pendingJoinTarget = $state<{ householdName: string; ownerName: string } | null>(null);
	let members = $state<HouseholdMember[]>([]);
	let householdInvites = $state<HouseholdInvite[]>([]);
	let canManageHousehold = $state(false);
	let householdBusy = $state(false);
	let memberToRemove = $state<HouseholdMember | null>(null);
	let inviteCode = $state('');
	let currentInviteId = $state('');
	let confirmingInviteId = $state('');
	let inviteCopied = $state(false);
	let confirmCloseUncopiedInvite = $state(false);
	let inviteGuardBannerEl = $state<HTMLDivElement | undefined>();
	$effect(() => {
		if (!inviteCode || inviteCopied || modal !== 'household') {
			confirmCloseUncopiedInvite = false;
		}
	});
	let joinCode = $state('');
	let weekOffset = $state(0);
	let calendarGrid = $state<HTMLDivElement | undefined>();
	let shoppingRangeOpen = $state(false);
	let shoppingRangeStart = $state('');
	let shoppingRangeEnd = $state('');
	let shoppingRangePreset = $state<PlannerRangePreset | ''>('');
	let shoppingRangeError = $state('');
	let shoppingRangeToggleEl = $state<HTMLButtonElement | undefined>();
	let shoppingRangeFormEl = $state<HTMLFormElement | undefined>();
	let weekServingsOpen = $state(false);
	let weekServingsDraft = $state<number | null>(DEFAULT_WEEK_SERVINGS);
	let weekServingsTouched = $state(false);
	let weekServingsError = $state('');
	let weekServingsToggleEl = $state<HTMLButtonElement | undefined>();
	let weekServingsFormEl = $state<HTMLFormElement | undefined>();
	let menusPanelOpen = $state(false);
	let menusToggleEl = $state<HTMLButtonElement | undefined>();
	let menusPanelEl = $state<HTMLElement | undefined>();
	let menuNameDraft = $state('');
	let menuSaveError = $state('');
	let menuSaveFormEl = $state<HTMLFormElement | undefined>();
	let menuApplyMode = $state<MenuApplyConflictMode>('keep');
	let menuStartDateDraft = $state('');
	let menuStartDateTouched = $state(false);
	let menuApplyError = $state('');
	let renamingMenuId = $state('');
	let renameMenuDraft = $state('');
	let renameMenuError = $state('');
	let renameMenuFormEl = $state<HTMLFormElement | undefined>();
	let renameMenuInputEl = $state<HTMLInputElement | undefined>();
	let pickerTab = $state<'recipes' | 'menus'>('recipes');
	let sessionPickerServings = $state<number | null>(null);
	let pickerServingsDraft = $state('');
	let pickerServingsError = $state('');
	let pickerServingsInputEl = $state<HTMLInputElement | undefined>();
	let previousPage = '';
	let plannerVisited = false;
	const plannerScrollByWeek = new Map<number, number>();
	let pendingPlannerScrollDate = '';
	let calendarScrollToken = 0;
	let calendarScrollPendingToken = 0;
	let cookedHistoryLimit = $state(COOKED_HISTORY_PAGE_SIZE);
	let mealDate = $state('');
	let mealSlot = $state('Dinner');
	let plannedServings = $state<number | null>(2);
	let pickerQuery = $state('');
	let planningNote = $state(false);
	let mealNote = $state('');
	let pickingForSlot = $state(false);
	let editingMealId = $state('');
	let editingMealRecipeId = $state('');
	let editingMealOriginalDate = $state('');
	let cookingMealId = $state('');
	let cookingRecipeId = $state('');
	let cookingServings = $state<number | null>(2);
	let plannedCookMealId = $state('');
	let plannedCookMealDate = $state('');
	let plannedCookMealSlot = $state('');
	let plannedCookMealNote = $state('');
	let completeTodaysPlan = $state(false);
	let deductPantry = $state(false);
	let leftoverServings = $state<number | null>(0);
	let pantryFilter = $state('all');
	let pantryStock = $state<PantryStockFilter>('all');
	let pantrySort = $state<PantrySort>('category');
	let pantryQuery = $state('');
	let pantryCategory = $state('all');
	let pantryLocation = $state('all');
	let collapsedPantryCategories = $state<Record<string, boolean>>({});
	let collapsedPantryLocations = $state<Record<string, boolean>>({});
	let pantryDraft = $state<PantryDraft | null>(null);
	let pantryEditSubmitted = $state(false);
	let pantryEditForm = $state<HTMLFormElement>();
	let shoppingFilter = $state<ShoppingFilter>('all');
	let shoppingSourceFilter = $state('all');
	let shoppingStoreFilter = $state('all');
	let shoppingQuickStore = $state('');
	let shoppingQuery = $state('');
	let shoppingSort = $state<ShoppingSort>('unpurchased-first');
	let pinnedShoppingRow = $state<{ id: string; index: number } | null>(null);
	let recentlyAddedShoppingIds = $state<string[]>([]);
	$effect(() => {
		const next = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		if (shoppingFilter !== next) shoppingFilter = next;
		const nextStore = resolveShoppingStoreFilter(kitchen.shopping, shoppingStoreFilter);
		if (shoppingStoreFilter !== nextStore) shoppingStoreFilter = nextStore;
		const nextSource = resolveShoppingSourceFilter(storeScopedShoppingItems, shoppingSourceFilter);
		if (shoppingSourceFilter !== nextSource) shoppingSourceFilter = nextSource;
		if (kitchen.shopping.length === 0 && shoppingQuery) shoppingQuery = '';
		if (recentlyAddedShoppingIds.length > 0) {
			const existingIds = new Set(kitchen.shopping.map((entry) => entry.id));
			const nextPinned = recentlyAddedShoppingIds.filter((id) => existingIds.has(id));
			if (nextPinned.length !== recentlyAddedShoppingIds.length) {
				recentlyAddedShoppingIds = nextPinned;
			}
		}
	});
	$effect(() => {
		if (page !== 'shopping' && recentlyAddedShoppingIds.length > 0) {
			recentlyAddedShoppingIds = [];
		}
	});
	let shoppingText = $state('');
	let editingShoppingId = $state('');
	let editingShoppingDraft = $state<ShoppingDraftWithId | null>(null);
	let editingShoppingSnapshot = $state<ShoppingItemSnapshot | null>(null);
	let editingShoppingNoteId = $state('');
	let editingShoppingNoteDraft = $state<ShoppingNoteDraft | null>(null);
	let editingShoppingNoteSnapshot = $state<ShoppingItemSnapshot | null>(null);
	let trackedScopes = $state<string[]>([]);
	let trackedRecipeScopes = $state<string[]>([]);
	let deletePassword = $state('');
	let pendingExport = $state<ButlerExportKind | null>(null);
	let resetToken = $state('');
	let cliRecoverCopied = $state(false);
	let cliRecoverCopyTimer: ReturnType<typeof setTimeout> | undefined;
	let pendingUnsyncedExit = $state<null | {
		kind: 'logout' | 'join' | 'leave';
		confirmJoinReplace?: boolean;
	}>(null);
	let joinDiscardConfirmed = $state(false);
	let mealDateError = $derived(
		formSubmitted && (modal === 'plan' || modal === 'editMeal')
			? validateMealDate(
					mealDate,
					modal === 'editMeal'
						? minPlannerMealDate(
								dateKey(new Date()),
								editingMealOriginalDate ||
									kitchen.meals.find((item) => item.id === editingMealId)?.date
							)
						: minPlannerMealDate(dateKey(new Date()))
				)
			: ''
	);
	let editingNoteMeal = $derived.by(() => {
		if (modal !== 'editMeal') return false;
		const current = kitchen.meals.find((item) => item.id === editingMealId);
		return Boolean(current && !current.recipeId && !editingMealRecipeId);
	});
	let pickerNoteError = $derived(
		formSubmitted && modal === 'pickRecipe' ? validateMealNote(pickerQuery) : ''
	);
	let mealNoteError = $derived(
		formSubmitted && (modal === 'plan' || modal === 'editMeal')
			? (modal === 'plan' && planningNote) || (modal === 'editMeal' && editingNoteMeal)
				? validateMealNote(mealNote)
				: validateOptionalMealNote(mealNote)
			: ''
	);
	let mealServingsError = $derived(
		formSubmitted &&
			((modal === 'plan' && !planningNote) || (modal === 'editMeal' && !editingNoteMeal))
			? validatePlannedServings(plannedServings)
			: ''
	);
	let activeCookingMeal = $derived(
		cookingMealId ? kitchen.meals.find((item) => item.id === cookingMealId) : undefined
	);
	let cookingServingsError = $derived(
		formSubmitted && modal === 'cookMeal' ? validatePlannedServings(cookingServings) : ''
	);
	let cookPlanError = $derived(
		formSubmitted && modal === 'cookMeal' && !activeCookingMeal && completeTodaysPlan
			? validatePlannedCookTarget(
					kitchen.meals,
					plannedCookMealId,
					cookingRecipeId,
					plannedCookMealDate,
					plannedCookMealSlot
				).error
			: ''
	);
	let effectiveCookMaxServings = $derived(
		resolveCookMaxServings(cookingServings, activeCookingMeal?.servings)
	);
	let leftoverError = $derived(
		formSubmitted && modal === 'cookMeal'
			? validateLeftoverServings(leftoverServings, effectiveCookMaxServings)
			: ''
	);
	function validateStagedScanExpiry(expires?: string): string {
		const trimmed = (expires ?? '').trim();
		return trimmed && !normalizePantryExpiryDate(trimmed) ? 'Enter a valid best-before date.' : '';
	}
	let stagedScanErrors = $derived(
		formSubmitted && modal === 'pantry'
			? new Map(stagedScanItems.map((item) => [item.id, validateStagedScanItem(item)]))
			: new Map<string, ReturnType<typeof validateStagedScanItem>>()
	);
	let stagedScanExpiryErrors = $derived(
		formSubmitted && modal === 'pantry'
			? new Map(stagedScanItems.map((item) => [item.id, validateStagedScanExpiry(item.expires)]))
			: new Map<string, string>()
	);
	let pantryFieldError = $derived(
		formSubmitted &&
			modal === 'pantry' &&
			(stagedScanItems.length === 0 || Boolean(pantryInput.trim()))
			? validatePantryInput(pantryInput)
			: ''
	);
	let pantryExpiresError = $derived(
		formSubmitted &&
			modal === 'pantry' &&
			(stagedScanItems.length === 0 || Boolean(pantryInput.trim())) &&
			Boolean(pantryExpires.trim()) &&
			!normalizePantryExpiryDate(pantryExpires)
			? 'Enter a valid best-before date.'
			: ''
	);
	let authNameError = $derived(
		formSubmitted && modal === 'auth' && authMode === 'register'
			? validateRegistrationName(name)
			: ''
	);
	let authEmailError = $derived(
		formSubmitted && modal === 'auth'
			? validateEmail(email, authMode === 'register' ? 'register' : 'login')
			: ''
	);
	let authPasswordError = $derived(
		formSubmitted && modal === 'auth'
			? validatePassword(password, authMode === 'register' ? 'register' : 'login')
			: ''
	);
	let authInviteCodeError = $derived(
		formSubmitted &&
			modal === 'auth' &&
			authMode === 'register' &&
			authInviteCode.trim().length > 100
			? 'Invite codes must be 100 characters or fewer.'
			: ''
	);
	let authValidationSummary = $derived(
		authNameError || authEmailError || authPasswordError || authInviteCodeError
			? 'Fix the highlighted account fields before continuing.'
			: ''
	);
	let authServerTargets = $derived(
		modal === 'auth' && error
			? classifyAuthServerError(authMode, error, authErrorStatus)
			: { name: false, email: false, password: false }
	);
	let householdNameError = $derived(
		householdRenameSubmitted && modal === 'household'
			? validateHouseholdName(householdNameDraft)
			: ''
	);
	let deletePasswordError = $derived(
		formSubmitted && modal === 'delete' ? validatePassword(deletePassword, 'delete') : ''
	);
	let recoverEmailError = $derived(
		formSubmitted && modal === 'recover' ? validateEmail(email, 'recover') : ''
	);
	let cliRecoverEmailError = $derived(
		modal === 'recover' && !capabilities.emailDelivery && email.trim()
			? validateEmail(email, 'recover')
			: ''
	);
	let cliRecoverCommandEmail = $derived(
		email.trim() && !validateEmail(email, 'recover')
			? email.trim().toLowerCase()
			: 'you@example.com'
	);
	function quotePosixShellArgument(value: string): string {
		return `'${value.replace(/'/g, "'\\''")}'`;
	}
	let cliRecoverCommand = $derived(
		`npm run auth:reset-password -- --email ${quotePosixShellArgument(cliRecoverCommandEmail)} --password-stdin`
	);
	function clearPendingResetToken() {
		resetToken = '';
		clearSessionResetToken(safeBrowserStorage('sessionStorage'));
	}
	function copyCliRecoverCommand() {
		const command = cliRecoverCommand;
		if (!navigator.clipboard?.writeText) {
			notify('Select and copy the command manually.');
			return;
		}
		navigator.clipboard
			.writeText(command)
			.then(() => {
				clearTimeout(cliRecoverCopyTimer);
				cliRecoverCopied = true;
				cliRecoverCopyTimer = setTimeout(() => {
					cliRecoverCopied = false;
				}, 2500);
				notify('Reset command copied.');
			})
			.catch(() => {
				cliRecoverCopied = false;
				notify('Select and copy the command manually.');
			});
	}
	let resetPasswordError = $derived(
		formSubmitted && modal === 'reset' ? validatePassword(password, 'reset') : ''
	);
	let joinCodeError = $derived(
		formSubmitted && modal === 'household' ? validateInviteCode(joinCode) : ''
	);
	let showStarter = $state(true);
	let imageInput: HTMLInputElement;
	let deferredInstall = $state<any>(null);
	function recordVoiceContinuation(reopenSettings: boolean, fallbackTarget: VoiceTarget | '') {
		pendingAIContinuation = null;
		pendingVoiceContinuation = captureVoiceContinuation({
			modal,
			page,
			voiceTarget: voice.target || fallbackTarget,
			existing: pendingVoiceContinuation,
			reopenSettings
		});
		resumeDialog = isVoiceDialog(pendingVoiceContinuation.surface)
			? pendingVoiceContinuation.surface
			: '';
	}
	function needsVoiceSettingsAfterAuth(): boolean {
		return (voice.provider === 'groq' || voice.provider === 'deepgram') && !voice.apiKey.trim();
	}
	function restoreVoiceSurface(surface: VoiceTarget | '') {
		if (surface === 'pantry') {
			mobileNav = false;
			error = '';
			openModal('pantry');
		} else if (surface === 'import') {
			openImport();
		} else if (surface === 'shopping') {
			mobileNav = false;
			error = '';
			openModal('');
			if (page !== 'shopping') navigate('shopping');
		} else {
			openModal('');
		}
	}
	function openVoiceSignIn() {
		const reopenSettings = modal === 'settings' || !voice.retained || needsVoiceSettingsAfterAuth();
		recordVoiceContinuation(reopenSettings, voice.target);
		if (!voice.retained && voice.error) voiceController.clearSession(false);
		openAuthentication();
	}
	const voiceController = createVoiceController({
		getUser: () => (sessionExpired ? null : user),
		getModal: () => modal,
		setModal: (value) => {
			openModal(value);
		},
		getPage: () => page,
		navigate: (nextPage) => navigate(nextPage),
		getOverlay: () => voiceOverlay,
		getResumeDialog: () => resumeDialog,
		setResumeDialog: (value) => {
			resumeDialog = value;
		},
		clearPendingAIContinuation: () => {
			pendingAIContinuation = null;
		},
		clearModalError: () => {
			error = '';
		},
		closeMobileNav: () => {
			mobileNav = false;
		},
		openAuthentication: () => openAuthentication(),
		openVoiceSettingsModal: () => openSettings('voice'),
		recordVoiceContinuation,
		clearVoiceContinuation: () => {
			pendingVoiceContinuation = null;
		},
		openImportModal: () => openImport(),
		getImportSession: () => importSession,
		getPantryInput: () => pantryInput,
		setPantryInput: (value) => {
			pantryInput = value;
		},
		getShoppingText: () => shoppingText,
		setShoppingText: (value) => {
			shoppingText = value;
		},
		notify: (message) => notify(message),
		isBlocked: () => scanBusy,
		onUnauthorized: () => {
			void refreshAuth().catch(() => {});
		},
		tick,
		fetchImpl: (input, init) => (init === undefined ? fetch(input) : fetch(input, init)),
		createAbortController: () =>
			typeof AbortController !== 'undefined' ? new AbortController() : undefined,
		getStorage: () => safeBrowserStorage('localStorage'),
		loadCapture: () => modalPreloader.load('voiceCapture'),
		onChange: (next) => {
			voice = next;
		}
	});
	$effect(() => {
		voiceController.setShoppingMicButton(shoppingMicButton);
	});
	$effect(() => {
		voiceController.setPantryVoiceButton(pantryVoiceButton);
	});
	$effect(() => {
		const currentUser = user;
		if (typeof window === 'undefined') return;
		untrack(() => {
			voiceController.syncUser(currentUser);
		});
	});
	$effect(() => {
		return () => {
			voiceController.destroy();
		};
	});
	async function refreshAuth(options?: { preserveHouseholdRoster?: boolean }) {
		kitchenPersistence?.flush();
		const data = await request('/api/auth');
		const wasSessionExpired = sessionExpired;
		const previousMode = installationAuthMode;
		const previousUser = user;
		updateAuthMetadata(data);
		capabilities = {
			emailDelivery: Boolean(data.capabilities?.emailDelivery),
			recipeSearch: Boolean(data.capabilities?.recipeSearch)
		};
		const nextUser: User | null = data.user ?? null;
		if (previousUser && !nextUser) {
			markSessionExpired();
			return { ...data, stateLoaded: false, sessionExpired: true };
		}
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
		const preserveVoiceRecovery =
			changedIdentity &&
			!(modeChanged && managedAuth) &&
			!managedAuth &&
			((previousUser !== null &&
				nextUser === null &&
				voiceController.hasRetainedForSession(previousUser)) ||
				(previousUser === null &&
					nextUser !== null &&
					voiceController.hasRetainedForSession(nextUser)));
		const sameAccountHouseholdSwitch = Boolean(
			previousUser &&
			nextUser &&
			previousUser.id === nextUser.id &&
			previousUser.householdId !== nextUser.householdId &&
			!(modeChanged && managedAuth)
		);
		if (changedIdentity) {
			clearCoverUploadQueueForUser(previousUser);
			const retainedCoverIds = nextUser
				? readCoverUploadQueue(safeBrowserStorage('localStorage'), nextUser).ids
				: [];
			const preserveRoster = Boolean(
				options?.preserveHouseholdRoster &&
				nextUser &&
				(!previousUser || previousUser.id === nextUser.id)
			);
			clearTimeout(saveTimer);
			if (!previousUser && !managedAuth) {
				kitchenPersistence?.flush({ allowBeforeGuestReady: true });
			}
			kitchenPersistence?.cancel();
			cancelAllAIWorkflows();
			stagedScanItems = [];
			kitchenSync?.clearContext();
			abortCoverRestore(true, { clearCache: retainedCoverIds.length === 0 });
			void clearCachedCoversExcept(retainedCoverIds);
			if (!preserveVoiceRecovery) {
				if (sameAccountHouseholdSwitch) {
					voiceController.clearSession(false);
					voiceController.resetShoppingDraft();
				} else {
					voiceController.signOut();
				}
				pantryInput = '';
				pantryExpires = '';
				importSession = emptyImportSession();
				shoppingText = '';
				resumeDialog = '';
			}
			clearOnlineSearchState();
			clearPendingAIState();
			clearAIConnectionState();
			clearHouseholdViewState();
			resetPantryFilters();
			if (!preserveRoster) {
				members = [];
				householdInvites = [];
				canManageHousehold = false;
			}
			clearActiveInvite();
			joinCode = '';
			memberToRemove = null;
			deletePassword = '';
			stateEtag = null;
			lastSyncCheckedAt = null;
			revalidatingSync = false;
			if (nextUser) {
				kitchen = createNewUserState();
				markKitchenClean();
			}
		}
		user = nextUser;
		voiceController.syncUser(nextUser);
		if (changedIdentity) syncStatusOwner(true);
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
					adoptKitchen(latest.state || createNewUserState(), latest.etag);
					clearSessionExpired();
					kitchenLoaded = true;
					stateLoaded = true;
					if (online && hasPendingKitchenSync()) await retrySync();
				} catch (e) {
					kitchenSync?.failLoad((e as Error).message);
					throw e;
				}
			} else if (managedAuth) {
				clearManagedIdentity();
			} else {
				clearTimeout(saveTimer);
				kitchenPersistence?.cancel();
				kitchen = createInitialState();
				markKitchenClean();
				localStorage.removeItem('flavorithm-last-account');
				kitchenLoaded = true;
				if (
					modal === 'household' ||
					modal === 'leave' ||
					modal === 'confirmJoin' ||
					modal === 'removeMember' ||
					modal === 'delete'
				) {
					modal = '';
				}
			}
		} else if (user && (wasSessionExpired || !syncReady)) {
			const snapshotUser = $state.snapshot(user);
			showStarter = false;
			kitchenSync?.prepare(snapshotUser);
			kitchenLoaded = true;
			saveLastAccount(snapshotUser);
			try {
				const latest = await request('/api/state');
				adoptKitchen(latest.state || createNewUserState(), latest.etag);
				clearSessionExpired();
				kitchenLoaded = true;
				stateLoaded = true;
				if (online && hasPendingKitchenSync()) await retrySync();
			} catch (e) {
				kitchenSync?.failLoad((e as Error).message);
				throw e;
			}
		}
		return { ...data, stateLoaded, sessionExpired };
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
	let calendarDayTick = $state(0);
	function currentCalendarNow(tick = calendarDayTick): Date {
		void tick;
		return new Date();
	}
	function isStockedPantryLot(item: AppState['pantry'][number]) {
		if (!Number.isFinite(item.quantity) || item.quantity <= 0) return false;
		const expiry = expiryStatus(item.expires, currentCalendarNow());
		return expiry !== 'expired' && !(Boolean(item.expires?.trim()) && expiry === 'unknown');
	}
	let activePriorityPantry = $derived.by(() => {
		if (!priorityPantryIds.length) return [];
		return kitchen.pantry.filter(
			(item) => priorityPantryIds.includes(item.id) && isStockedPantryLot(item)
		);
	});
	let usablePantryIndex = $derived(indexUsablePantry(kitchen.pantry, currentCalendarNow()));
	let pantryMatchIndex = $derived(
		activePriorityPantry.length
			? indexUsablePantry(activePriorityPantry, currentCalendarNow())
			: usablePantryIndex
	);
	let usablePantryMatches = $derived.by(() => {
		const now = currentCalendarNow();
		const matches = new Map<string, RecipePantryMatch>();
		for (const recipe of kitchen.recipes) {
			matches.set(recipe.id, matchRecipePantry(recipe, usablePantryIndex, now));
		}
		return matches;
	});
	let priorityPantryMatches = $derived.by(() => {
		if (!activePriorityPantry.length) return usablePantryMatches;
		const now = currentCalendarNow();
		const matches = new Map<string, RecipePantryMatch>();
		for (const recipe of kitchen.recipes) {
			matches.set(recipe.id, matchRecipePantry(recipe, pantryMatchIndex, now));
		}
		return matches;
	});
	let recipeConflictReports = $derived(
		evaluateRecipeConflictsMap(kitchen.recipes, kitchen.preferences)
	);
	let activeView: RecipeView = $derived(page === 'saved' ? 'saved' : 'discover');
	let activeSort: RecipeSortMode = $derived(sortByView[activeView]);
	let activeSecondaryFilterCount = $derived(
		countActiveSecondaryRecipeFilters({
			tags: selectedTags,
			cuisine: selectedCuisine,
			maxTime,
			ratingFilter,
			sort: activeSort,
			view: activeView
		})
	);
	let recipeCookHistory = $derived(buildRecipeCookHistoryIndex(kitchen.meals));

	let nonFacetMatched = $derived.by(() => {
		const conflictReports = shouldHideConflicts ? recipeConflictReports : undefined;
		const cookHistory = cookStatus !== 'all' ? recipeCookHistory : undefined;
		const options =
			conflictReports || cookHistory || ratingFilter !== 'any'
				? {
						...(conflictReports
							? {
									hasConflict: (recipe: Recipe) =>
										(
											conflictReports.get(recipe.id) ??
											evaluateRecipeConflicts(recipe, kitchen.preferences)
										).hasConflict
								}
							: {}),
						...(ratingFilter !== 'any' ? { preferences: kitchen.preferences } : {}),
						...(cookHistory ? { cookHistory } : {})
					}
				: undefined;
		return filterRecipes(
			kitchen.recipes,
			activeView,
			{
				filter,
				query,
				showHiddenRecipes,
				hideConflictingRecipes: shouldHideConflicts,
				ratingFilter,
				maxTime,
				pantryOnly,
				presets: selectedPresets,
				cookStatus
			},
			options
		);
	});
	let baseFilteredRecipes = $derived(
		filterRecipesByFacets(nonFacetMatched, {
			tags: selectedTags,
			cuisine: selectedCuisine
		})
	);
	let facetScopedRecipes = $derived.by(() => {
		if (!isPantryFilterActive) return nonFacetMatched;
		if (!pantryMatchIndex.size) return [];
		return nonFacetMatched.filter((recipe) => {
			const targetMatch = priorityPantryMatches.get(recipe.id);
			if (!targetMatch || targetMatch.available <= 0) return false;
			const pantryMatch = usablePantryMatches.get(recipe.id);
			return Boolean(pantryMatch && matchesPantryReadiness(pantryMatch, pantryReadiness));
		});
	});
	let pantryReadinessCounts = $derived.by(() => {
		const counts: Record<PantryReadinessFilter, number> = { ready: 0, almost: 0, any: 0 };
		if (!isPantryFilterActive || !pantryMatchIndex.size) return counts;
		for (const recipe of baseFilteredRecipes) {
			const targetMatch = priorityPantryMatches.get(recipe.id);
			if (!targetMatch || targetMatch.available <= 0) continue;
			const pantryMatch = usablePantryMatches.get(recipe.id);
			if (!pantryMatch) continue;
			if (matchesPantryReadiness(pantryMatch, 'any')) counts.any += 1;
			if (matchesPantryReadiness(pantryMatch, 'almost')) counts.almost += 1;
			if (matchesPantryReadiness(pantryMatch, 'ready')) counts.ready += 1;
		}
		return counts;
	});
	let matchingRecipes = $derived(
		isPantryFilterActive
			? filterRecipesByFacets(facetScopedRecipes, {
					tags: selectedTags,
					cuisine: selectedCuisine
				})
			: baseFilteredRecipes
	);
	let rankedPantryMatches = $derived(
		isPantryFilterActive && activeSort === 'recommended'
			? rankPantryRecipes(
					baseFilteredRecipes,
					kitchen.pantry,
					kitchen.preferences,
					activePriorityPantry.length ? activePriorityPantry : undefined,
					currentCalendarNow(),
					{
						pantryIndex: usablePantryIndex,
						matchIndex: pantryMatchIndex,
						pantryReadiness,
						pantryMatches: usablePantryMatches,
						targetMatches: priorityPantryMatches,
						conflictReports: recipeConflictReports
					}
				)
			: []
	);
	let facetPickerOptions = $derived(
		buildRecipeFacetPickerOptions(facetScopedRecipes, {
			tags: selectedTags,
			cuisine: selectedCuisine
		})
	);
	let facetPickerDisplay = $derived(
		resolveRecipeFacetPickerDisplay(
			{
				tags: selectedTags,
				cuisine: selectedCuisine
			},
			facetPickerOptions
		)
	);
	let householdTags = $derived(
		collectHouseholdRecipeTags(kitchen.recipes, kitchen.preferences.pinnedTags)
	);
	let savedCollectionRecipes = $derived(
		visibleRecipesForView(kitchen.recipes, 'saved', showHiddenRecipes)
	);
	let hasSavedCollectionRecipes = $derived(kitchen.recipes.some((item) => item.saved));
	let savedPinnedTagPills = $derived(
		buildPinnedTagPills(savedCollectionRecipes, kitchen.preferences.pinnedTags, selectedTags)
	);
	let savedFilters = $derived(kitchen.preferences.savedFilters ?? []);
	let currentRecipeFilterState = $derived<RecipeFilterState>({
		filter,
		query,
		showHiddenRecipes,
		tags: selectedTags,
		cuisine: selectedCuisine,
		hideConflictingRecipes: shouldHideConflicts,
		ratingFilter,
		maxTime,
		pantryOnly,
		presets: selectedPresets,
		cookStatus
	});
	let activeFilterCriteriaCount = $derived(countActiveFilterCriteria(currentRecipeFilterState));
	let activeSavedFilter = $derived(
		page === 'saved'
			? (savedFilters.find((preset) =>
					doesRecipeFilterStateMatchSavedFilter(currentRecipeFilterState, preset)
				) ?? null)
			: null
	);
	let activeSavedFilterId = $derived(activeSavedFilter?.id ?? null);
	let savedFilterCounts = $derived.by(() => {
		if (page !== 'saved' || !savedFilters.length) return new Map<string, number>();
		const conflictReports = hasDietaryRestrictions ? recipeConflictReports : undefined;
		return buildSavedFilterCounts(kitchen.recipes, savedFilters, {
			...(conflictReports
				? {
						hasConflict: (recipe: Recipe) =>
							(
								conflictReports.get(recipe.id) ??
								evaluateRecipeConflicts(recipe, kitchen.preferences)
							).hasConflict
					}
				: {}),
			matchPantry: (list: Recipe[]) => {
				if (!pantryMatchIndex.size) return [];
				return list.filter(
					(recipe) =>
						(
							priorityPantryMatches.get(recipe.id) ??
							matchRecipePantry(recipe, pantryMatchIndex, currentCalendarNow())
						).available > 0
				);
			},
			preferences: kitchen.preferences,
			cookHistory: recipeCookHistory,
			showHiddenRecipes
		});
	});
	let savedFilterPickerOptions = $derived(
		buildSavedFilterPickerOptions(savedFilters, savedFilterCounts, activeSavedFilterId)
	);
	let savedFilterPills = $derived(
		buildSavedFilterPills(savedFilters, savedFilterCounts, activeSavedFilterId)
	);
	let saveFilterOpen = $state(false);
	let saveFilterName = $state('');
	let saveFilterError = $state('');
	let saveFilterButton = $state<HTMLButtonElement | null>(null);
	let saveFilterNameInput = $state<HTMLInputElement | null>(null);
	let saveFilterAnchor = $state<HTMLDivElement | null>(null);
	function closeSaveFilterPopover(restoreFocus = false) {
		saveFilterOpen = false;
		saveFilterError = '';
		if (restoreFocus) {
			saveFilterButton?.focus({ preventScroll: true });
		}
	}
	async function toggleSaveFilterPopover() {
		if (saveFilterOpen) {
			closeSaveFilterPopover(true);
			return;
		}
		saveFilterName = activeSavedFilter?.name ?? '';
		saveFilterError = '';
		saveFilterOpen = true;
		await tick();
		saveFilterNameInput?.focus({ preventScroll: true });
		saveFilterNameInput?.select?.();
	}
	function handleSaveFilterSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		const normalizedName = normalizeSavedFilterName(saveFilterName);
		if (!normalizedName) {
			saveFilterError = 'Enter a cookbook name.';
			saveFilterNameInput?.focus({ preventScroll: true });
			return;
		}
		if (normalizedName.length > MAX_SAVED_FILTER_NAME_LENGTH) {
			saveFilterError = `Keep cookbook names under ${MAX_SAVED_FILTER_NAME_LENGTH} characters.`;
			saveFilterNameInput?.focus({ preventScroll: true });
			return;
		}
		const existing = kitchen.preferences.savedFilters ?? [];
		if (existing.length >= MAX_SAVED_FILTERS) {
			saveFilterError = `Save up to ${MAX_SAVED_FILTERS} cookbooks. Delete one first.`;
			return;
		}
		if (existing.some((entry) => entry.name.toLowerCase() === normalizedName.toLowerCase())) {
			saveFilterError = 'A cookbook with that name already exists.';
			saveFilterNameInput?.focus({ preventScroll: true });
			return;
		}
		const existingIds = new Set(existing.map((entry) => entry.id));
		let nextId = crypto.randomUUID();
		while (existingIds.has(nextId)) nextId = crypto.randomUUID();
		const created = createSavedRecipeFilterFromState(
			normalizedName,
			currentRecipeFilterState,
			nextId
		);
		if (!created) {
			saveFilterError = 'Enter a cookbook name.';
			return;
		}
		kitchen.preferences.savedFilters = [...existing, created];
		saveFilterName = '';
		closeSaveFilterPopover(true);
		notify(`Saved cookbook "${created.name}".`);
	}
	function handleSelectSavedFilter(id: string) {
		const preset = savedFilters.find((entry) => entry.id === id);
		if (!preset) return;
		applyRecipeFilterState(savedFilterToRecipeFilterState(preset, { showHiddenRecipes }));
		announceRecipeFilter(false);
	}
	function handleToggleSavedFilterPill(id: string) {
		if (activeSavedFilterId === id) {
			resetRecipeFilters();
			return;
		}
		handleSelectSavedFilter(id);
	}
	function handleDeleteSavedFilter(id: string) {
		if (!requireActiveHouseholdSession()) return;
		const existing = kitchen.preferences.savedFilters ?? [];
		const target = existing.find((entry) => entry.id === id);
		if (!target) return;
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const next = existing.filter((entry) => entry.id !== id);
		if (next.length > 0) {
			kitchen.preferences.savedFilters = next;
		} else {
			delete kitchen.preferences.savedFilters;
		}
		const appliedKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		notify(`Deleted cookbook "${target.name}".`, () => {
			const currentKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
			const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
			if (!reverted) {
				notify('Your kitchen changed again. Review the current values before editing.');
				return;
			}
			replaceKitchen(reverted);
		});
	}
	$effect(() => {
		if (!saveFilterOpen || typeof document === 'undefined') return;
		const onDocumentPointerDown = (event: PointerEvent) => {
			const target = event.target as
				(Node & { closest?: (selector: string) => Element | null }) | null;
			if (
				target &&
				(saveFilterAnchor?.contains?.(target) || target.closest?.('.save-filter-popover-anchor'))
			) {
				return;
			}
			closeSaveFilterPopover(false);
		};
		document.addEventListener('pointerdown', onDocumentPointerDown);
		return () => {
			document.removeEventListener('pointerdown', onDocumentPointerDown);
		};
	});
	$effect(() => {
		if ((page !== 'saved' || !activeRecipeFilters) && saveFilterOpen) {
			saveFilterOpen = false;
			saveFilterError = '';
		}
	});
	let selectingRecipes = $state(false);
	let selectedBatchRecipeIds = $state<Record<string, boolean>>({});
	let selectingPantry = $state(false);
	let selectedPantryIds = $state<Record<string, boolean>>({});
	let batchPantryCategoryMenuOpen = $state(false);
	function closePantryCategoryMenu(restoreFocus = false) {
		batchPantryCategoryMenuOpen = false;
		if (restoreFocus) {
			void tick().then(() => {
				focusFirstMatching(['.batch-move-category-button'], activeFocusDoc());
			});
		}
	}
	function cancelPantrySelection(restoreFocus = false) {
		selectingPantry = false;
		batchPantryCategoryMenuOpen = false;
		selectedPantryIds = {};
		if (restoreFocus) {
			void tick().then(() => {
				focusFirstMatching(
					['.pantry-summary [data-pantry-select-toggle]', '.pantry-summary button'],
					activeFocusDoc()
				);
			});
		}
	}
	$effect(() => {
		if (page !== 'pantry') {
			if (
				selectingPantry ||
				batchPantryCategoryMenuOpen ||
				Object.keys(selectedPantryIds).length > 0
			) {
				selectingPantry = false;
				batchPantryCategoryMenuOpen = false;
				selectedPantryIds = {};
			}
		}
	});
	let batchTagMenuOpen = $state(false);
	let batchTagQuery = $state('');
	let batchTagDraftStates = $state<Record<string, BatchTagSelectionState>>({});
	let batchCustomAddedTags = $state<string[]>([]);
	let selectRecipesButton = $state<HTMLButtonElement | null>(null);
	let batchEditTagsButton = $state<HTMLButtonElement | null>(null);
	let batchTagSearchInput = $state<HTMLInputElement | null>(null);
	let batchTagMenuAnchor = $state<HTMLDivElement | null>(null);
	function closeBatchTagMenu(restoreFocus = false) {
		batchTagMenuOpen = false;
		batchTagQuery = '';
		if (restoreFocus) {
			batchEditTagsButton?.focus({ preventScroll: true });
		}
	}
	$effect(() => {
		if (!batchTagMenuOpen || typeof document === 'undefined') return;
		const onDocumentPointerDown = (event: PointerEvent) => {
			const target = event.target as
				(Node & { closest?: (selector: string) => Element | null }) | null;
			if (
				target &&
				(batchTagMenuAnchor?.contains?.(target) || target.closest?.('.batch-tag-menu-anchor'))
			) {
				return;
			}
			closeBatchTagMenu(false);
		};
		document.addEventListener('pointerdown', onDocumentPointerDown);
		return () => {
			document.removeEventListener('pointerdown', onDocumentPointerDown);
		};
	});
	$effect(() => {
		if (page !== 'saved') {
			if (selectingRecipes || batchTagMenuOpen) {
				selectingRecipes = false;
				batchTagMenuOpen = false;
				batchTagQuery = '';
				selectedBatchRecipeIds = {};
				batchTagDraftStates = {};
				batchCustomAddedTags = [];
			}
			return;
		}
		const validSavedIds = new Set(
			kitchen.recipes.filter((item) => item.saved).map((item) => item.id)
		);
		const currentKeys = Object.keys(selectedBatchRecipeIds);
		if (currentKeys.some((id) => !validSavedIds.has(id))) {
			const next: Record<string, boolean> = {};
			for (const id of currentKeys) {
				if (validSavedIds.has(id) && selectedBatchRecipeIds[id]) {
					next[id] = true;
				}
			}
			selectedBatchRecipeIds = next;
			reconcileBatchTagDraftForSelection(next);
		}
	});
	let selectedBatchRecipes = $derived(
		kitchen.recipes.filter((item) => item.saved && selectedBatchRecipeIds[item.id])
	);
	let selectedBatchIdSet = $derived(new Set(selectedBatchRecipes.map((item) => item.id)));
	let selectedBatchCount = $derived(selectedBatchRecipes.length);
	let allSelectedBatchHidden = $derived(
		selectedBatchCount > 0 && selectedBatchRecipes.every((item) => Boolean(item.hidden))
	);
	let batchTagBaselineSummary = $derived(
		summarizeBatchRecipeTagSelection(kitchen.recipes, selectedBatchIdSet, [
			...householdTags,
			...batchCustomAddedTags
		])
	);
	let batchTagDisplayRows = $derived.by(() => {
		const rows = batchTagBaselineSummary.map((entry) => ({
			...entry,
			effectiveState: batchTagDraftStates[entry.key] ?? entry.initialState
		}));
		const trimmed = batchTagQuery.trim();
		if (!trimmed) return rows;
		const matchedOptions = filterPickerOptions(
			rows.map((row) => ({
				id: row.key,
				label: row.label,
				searchText: `${row.label} ${row.key}`
			})),
			trimmed,
			true
		);
		const matchedKeys = new Set(matchedOptions.map((opt) => opt.id));
		return rows.filter((row) => matchedKeys.has(row.key));
	});
	let batchNewTagCandidate = $derived.by(() => {
		const cleaned = normalizeRecipeTagLabel(batchTagQuery).slice(0, MAX_RECIPE_TAG_LENGTH);
		if (!cleaned) return '';
		const resolved = resolveCanonicalRecipeTag(cleaned, [
			...householdTags,
			...batchCustomAddedTags
		]);
		const key = normalizeRecipeTagMatchKey(resolved) || resolved.toLowerCase();
		if (batchTagBaselineSummary.some((row) => row.key === key)) return '';
		return resolved;
	});
	let batchPendingChanges = $derived.by(() => {
		const addTags: string[] = [];
		const removeTags: string[] = [];
		for (const row of batchTagBaselineSummary) {
			const desired = batchTagDraftStates[row.key];
			if (!desired || desired === row.initialState) continue;
			if (desired === 'all') addTags.push(row.label);
			else if (desired === 'none') removeTags.push(row.label);
		}
		return {
			addTags,
			removeTags,
			hasChanges: addTags.length > 0 || removeTags.length > 0
		};
	});
	let batchPendingEditCount = $derived(
		batchPendingChanges.addTags.length + batchPendingChanges.removeTags.length
	);
	let batchTagCapPreview = $derived.by(() => {
		if (!batchTagMenuOpen || !selectedBatchCount || !batchPendingChanges.addTags.length) {
			return { cappedRecipeCount: 0, skippedTagCount: 0 };
		}
		const preview = applyBatchRecipeTagChanges(
			selectedBatchRecipes,
			selectedBatchIdSet,
			{
				addTags: batchPendingChanges.addTags,
				removeTags: batchPendingChanges.removeTags
			},
			[...householdTags, ...batchCustomAddedTags]
		);
		return {
			cappedRecipeCount: preview.cappedRecipeCount,
			skippedTagCount: preview.skippedTagCount
		};
	});
	let batchAlreadyAtCapCount = $derived(
		batchTagMenuOpen && selectedBatchCount > 0
			? selectedBatchRecipes.filter((item) => (item.tags?.length ?? 0) >= MAX_RECIPE_UI_TAGS).length
			: 0
	);
	function toggleTagFilterFromPill(tag: string) {
		selectedTags = toggleRecipeTagFilter(selectedTags, tag);
		announceRecipeFilter(false);
	}
	function handleTogglePinnedTag(tag: string) {
		if (!requireActiveHouseholdSession()) return;
		const canonicalLabel = resolveCanonicalRecipeTag(normalizeRecipeTagLabel(tag), householdTags);
		if (!canonicalLabel) return;
		const result = togglePinnedRecipeTag(kitchen.preferences.pinnedTags, tag, householdTags);
		if (result.limitReached) {
			notify(`Pin up to ${MAX_PINNED_TAGS} tag shortcuts. Unpin one first.`);
			return;
		}
		if (result.pinnedTags?.length) {
			kitchen.preferences.pinnedTags = result.pinnedTags;
		} else {
			delete kitchen.preferences.pinnedTags;
		}
		notify(
			result.pinned
				? `Pinned "${canonicalLabel}" to Saved recipes.`
				: `Unpinned "${canonicalLabel}".`
		);
	}
	function updateRecipeTagsInline(targetRecipe: Recipe, nextTags: string[]) {
		if (!requireActiveHouseholdSession()) return;
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const applied = applySingleRecipeTags(
			kitchen.recipes,
			targetRecipe.id,
			nextTags,
			householdTags
		);
		if (!applied.changed) return;
		kitchen.recipes = applied.recipes;
		const appliedKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		notify(`Updated tags on ${targetRecipe.title}.`, () => {
			const currentKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
			const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
			if (!reverted) {
				notify('Your kitchen changed again. Review the current values before editing.');
				return;
			}
			replaceKitchen(reverted);
		});
	}
	function cancelBatchRecipeSelection(restoreFocus = false) {
		selectingRecipes = false;
		batchTagMenuOpen = false;
		batchTagQuery = '';
		selectedBatchRecipeIds = {};
		batchTagDraftStates = {};
		batchCustomAddedTags = [];
		if (restoreFocus) {
			void tick().then(() => {
				if (isFocusableElement(selectRecipesButton)) {
					selectRecipesButton.focus({ preventScroll: true });
					return;
				}
				focusFirstMatching(
					['.empty-state button', '.recipe-actions button', '#kitchen-content'],
					activeFocusDoc()
				);
			});
		}
	}
	function toggleSelectingRecipes() {
		if (selectingRecipes) {
			cancelBatchRecipeSelection(false);
			return;
		}
		selectingRecipes = true;
		batchTagMenuOpen = false;
		batchTagQuery = '';
		selectedBatchRecipeIds = {};
		batchTagDraftStates = {};
		batchCustomAddedTags = [];
	}
	function reconcileBatchTagDraftForSelection(nextSelectedIds: Record<string, boolean>) {
		const nextIdSet = new Set(
			kitchen.recipes
				.filter((item) => item.saved && nextSelectedIds[item.id])
				.map((item) => item.id)
		);
		if (nextIdSet.size === 0) {
			batchTagMenuOpen = false;
			batchTagQuery = '';
			batchTagDraftStates = {};
			batchCustomAddedTags = [];
			return;
		}
		const nextSummary = summarizeBatchRecipeTagSelection(kitchen.recipes, nextIdSet, [
			...householdTags,
			...batchCustomAddedTags
		]);
		const reconciled = reconcileBatchTagDraft(
			nextSummary,
			batchTagDraftStates,
			batchCustomAddedTags
		);
		batchTagDraftStates = reconciled.draftStates;
		batchCustomAddedTags = reconciled.customAddedTags;
	}
	function clearBatchTagDraftChanges() {
		batchTagDraftStates = {};
		batchCustomAddedTags = [];
	}
	function toggleBatchRecipeSelection(recipeId: string) {
		const next = { ...selectedBatchRecipeIds };
		if (next[recipeId]) {
			delete next[recipeId];
		} else {
			next[recipeId] = true;
		}
		selectedBatchRecipeIds = next;
		reconcileBatchTagDraftForSelection(next);
	}
	function selectAllVisibleSavedRecipes() {
		const next: Record<string, boolean> = { ...selectedBatchRecipeIds };
		for (const item of recipes) {
			if (item.saved) next[item.id] = true;
		}
		selectedBatchRecipeIds = next;
		reconcileBatchTagDraftForSelection(next);
	}
	function dropHiddenBatchRecipes() {
		const next: Record<string, boolean> = {};
		for (const item of selectedBatchRecipes) {
			if (visibleBatchRecipeIdSet.has(item.id)) {
				next[item.id] = true;
			}
		}
		selectedBatchRecipeIds = next;
		reconcileBatchTagDraftForSelection(next);
	}
	async function openOrToggleBatchTagMenu() {
		if (!selectedBatchCount) return;
		batchTagMenuOpen = !batchTagMenuOpen;
		if (!batchTagMenuOpen) {
			batchTagQuery = '';
			return;
		}
		await tick();
		batchTagSearchInput?.focus({ preventScroll: true });
	}
	function cycleBatchTagState(key: string, initialState: BatchTagSelectionState) {
		const current = batchTagDraftStates[key] ?? initialState;
		let nextState: BatchTagSelectionState;
		if (initialState === 'some') {
			nextState = current === 'some' ? 'all' : current === 'all' ? 'none' : 'some';
		} else {
			nextState = current === 'all' ? 'none' : 'all';
		}
		const nextDraft = { ...batchTagDraftStates };
		if (nextState === initialState) {
			delete nextDraft[key];
		} else {
			nextDraft[key] = nextState;
		}
		batchTagDraftStates = nextDraft;
	}
	function addCustomBatchTag(rawTag: string) {
		const cleaned = normalizeRecipeTagLabel(rawTag).slice(0, MAX_RECIPE_TAG_LENGTH);
		if (!cleaned) return;
		const resolved = resolveCanonicalRecipeTag(cleaned, [
			...householdTags,
			...batchCustomAddedTags
		]);
		const key = normalizeRecipeTagMatchKey(resolved) || resolved.toLowerCase();
		if (!batchTagBaselineSummary.some((row) => row.key === key)) {
			batchCustomAddedTags = [...batchCustomAddedTags, resolved];
		}
		batchTagDraftStates = { ...batchTagDraftStates, [key]: 'all' };
		batchTagQuery = '';
		batchTagSearchInput?.focus({ preventScroll: true });
	}
	function handleBatchTagQueryKeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter') return;
		const cleaned = normalizeRecipeTagLabel(batchTagQuery).slice(0, MAX_RECIPE_TAG_LENGTH);
		if (!cleaned) return;
		event.preventDefault();
		const targetKey = normalizeRecipeTagMatchKey(cleaned) || cleaned.toLowerCase();
		const existing = batchTagBaselineSummary.find((row) => row.key === targetKey);
		if (existing) {
			cycleBatchTagState(existing.key, existing.initialState);
			batchTagQuery = '';
			return;
		}
		if (batchNewTagCandidate) {
			addCustomBatchTag(batchNewTagCandidate);
		}
	}
	function applyBatchTagDraft() {
		if (
			!requireActiveHouseholdSession() ||
			!selectedBatchCount ||
			!batchPendingChanges.hasChanges
		) {
			return;
		}
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const targetIds = selectedBatchRecipes.map((item) => item.id);
		const applied = applyBatchRecipeTagChanges(
			kitchen.recipes,
			targetIds,
			{
				addTags: batchPendingChanges.addTags,
				removeTags: batchPendingChanges.removeTags
			},
			[...householdTags, ...batchCustomAddedTags]
		);
		if (!applied.updatedCount) {
			closeBatchTagMenu(true);
			if (applied.cappedRecipeCount > 0) {
				const capped = applied.cappedRecipeCount;
				notify(
					`No tags added — ${capped} ${capped === 1 ? 'recipe is' : 'recipes are'} already at the ${MAX_RECIPE_UI_TAGS}-tag limit.`
				);
			}
			return;
		}
		kitchen.recipes = applied.recipes;
		const appliedKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const count = applied.updatedCount;
		const capped = applied.cappedRecipeCount;
		const skipped = applied.skippedTagCount;
		const summaryMessage =
			capped > 0
				? `Updated tags on ${count} ${count === 1 ? 'recipe' : 'recipes'}. ${capped} ${capped === 1 ? 'recipe' : 'recipes'} hit the ${MAX_RECIPE_UI_TAGS}-tag limit (${skipped} ${skipped === 1 ? 'tag' : 'tags'} skipped).`
				: `Updated tags on ${count} ${count === 1 ? 'recipe' : 'recipes'}.`;
		cancelBatchRecipeSelection(true);
		notify(summaryMessage, () => {
			const currentKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
			const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
			if (!reverted) {
				notify('Your kitchen changed again. Review the current values before editing.');
				return;
			}
			replaceKitchen(reverted);
		});
	}
	function applyBatchUnsave() {
		if (!requireActiveHouseholdSession() || !selectedBatchCount) return;
		closeBatchTagMenu(false);
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const targetIds = selectedBatchRecipes.map((item) => item.id);
		const applied = unsaveRecipes(kitchen.recipes, targetIds);
		if (!applied.updatedCount) return;
		kitchen.recipes = applied.recipes;
		const appliedKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const count = applied.updatedCount;
		cancelBatchRecipeSelection(true);
		notify(`Removed ${count} ${count === 1 ? 'recipe' : 'recipes'} from your collection.`, () => {
			const currentKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
			const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
			if (!reverted) {
				notify('Your kitchen changed again. Review the current values before editing.');
				return;
			}
			replaceKitchen(reverted);
		});
	}
	function applyBatchHidden() {
		if (!requireActiveHouseholdSession() || !selectedBatchCount) return;
		closeBatchTagMenu(false);
		const nextHidden = !allSelectedBatchHidden;
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const targetIds = selectedBatchRecipes.map((item) => item.id);
		const applied = setRecipesHidden(kitchen.recipes, targetIds, nextHidden);
		if (!applied.updatedCount) return;
		kitchen.recipes = applied.recipes;
		const appliedKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const count = applied.updatedCount;
		cancelBatchRecipeSelection(true);
		notify(
			nextHidden
				? `Hid ${count} ${count === 1 ? 'recipe' : 'recipes'}. Show hidden recipes to find ${count === 1 ? 'it' : 'them'} again.`
				: `Restored ${count} ${count === 1 ? 'recipe' : 'recipes'} to your recipe list.`,
			() => {
				const currentKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
				const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
				if (!reverted) {
					notify('Your kitchen changed again. Review the current values before editing.');
					return;
				}
				replaceKitchen(reverted);
			}
		);
	}
	function openBatchDeleteModal() {
		if (!requireActiveHouseholdSession() || !selectedBatchCount) return;
		closeBatchTagMenu(false);
		batchDeleteRecipeIds = selectedBatchRecipes.map((item) => item.id);
		openModal('deleteBatchRecipes');
	}
	let facetPickerValue = $derived(facetPickerDisplay.value);
	let facetPickerFallback = $derived(facetPickerDisplay.fallback);
	let pickerVisibleRecipes = $derived(visiblePlannerRecipes(kitchen.recipes));
	let pickerBaseRecipes = $derived(
		rankRecipes(pickerVisibleRecipes, kitchen.pantry, kitchen.preferences, currentCalendarNow(), {
			includeConflicts: true,
			pantryIndex: usablePantryIndex,
			pantryMatches: usablePantryMatches,
			conflictReports: recipeConflictReports
		})
	);
	let rankedPickerRecipes = $derived.by(() => {
		const query = pickerQuery.trim();
		if (!query) return pickerBaseRecipes;
		return pickerBaseRecipes.filter((recipe) => matchesRecipeSearch(recipe, query));
	});
	let recipes = $derived.by(() => {
		if (isPantryFilterActive && activeSort === 'recommended') {
			return rankedPantryMatches;
		}
		if (activeSort === 'recommended') {
			return rankRecipes(
				matchingRecipes,
				kitchen.pantry,
				kitchen.preferences,
				currentCalendarNow(),
				{
					includeConflicts: true,
					pantryIndex: usablePantryIndex,
					pantryMatches: usablePantryMatches,
					conflictReports: recipeConflictReports
				}
			);
		}
		return sortRecipes(matchingRecipes, activeSort, {
			preferences: kitchen.preferences,
			cookHistory: recipeCookHistory
		});
	});
	let visibleBatchRecipeIdSet = $derived(
		new Set(recipes.filter((item) => item.saved).map((item) => item.id))
	);
	let hiddenSelectedBatchCount = $derived(
		selectedBatchRecipes.filter((item) => !visibleBatchRecipeIdSet.has(item.id)).length
	);
	let expandedCardTagIds = $state<Record<string, boolean>>({});
	function toggleCardTagExpansion(recipeId: string) {
		if (expandedCardTagIds[recipeId]) {
			const next = { ...expandedCardTagIds };
			delete next[recipeId];
			expandedCardTagIds = next;
		} else {
			expandedCardTagIds = { ...expandedCardTagIds, [recipeId]: true };
		}
	}
	let recipeCardLabels = $derived.by(() => {
		const disambiguateOpen = createLabelDisambiguator();
		const disambiguateSave = createLabelDisambiguator();
		const disambiguateTitle = createLabelDisambiguator();
		const disambiguateCuisine = createLabelDisambiguator();
		const disambiguateTag = createLabelDisambiguator();
		const disambiguateMoreTags = createLabelDisambiguator();
		const disambiguateFewerTags = createLabelDisambiguator();
		const map = new Map<
			string,
			{
				open: string;
				save: string;
				titleAria?: string;
				cuisine?: string;
				tags: string[];
				moreTags?: string;
				fewerTags?: string;
			}
		>();
		for (const recipe of recipes) {
			const cleanTitle = normalizeLabelPart(recipe.title) || 'Untitled recipe';
			const titleLabel = disambiguateTitle(cleanTitle);
			const cleanCuisine = normalizeLabelPart(recipe.cuisine);
			const hiddenTagCount = Math.max(0, recipe.tags.length - DEFAULT_CARD_TAG_LIMIT);
			map.set(recipe.id, {
				open: disambiguateOpen(prefixSafeLabel('Open', cleanTitle)),
				save: disambiguateSave(prefixSafeLabel(bookmarkLabel(recipe.saved), cleanTitle)),
				titleAria: titleLabel === cleanTitle ? undefined : titleLabel,
				cuisine: cleanCuisine
					? disambiguateCuisine(prefixSafeLabel(cleanCuisine, 'cuisine filter', cleanTitle))
					: undefined,
				tags: recipe.tags.map((tag) => {
					const cleanTag = normalizeLabelPart(tag);
					return cleanTag
						? disambiguateTag(prefixSafeLabel(cleanTag, 'tag filter', cleanTitle))
						: '';
				}),
				moreTags:
					hiddenTagCount > 0
						? disambiguateMoreTags(prefixSafeLabel(`+${hiddenTagCount} more`, 'tags', cleanTitle))
						: undefined,
				fewerTags:
					hiddenTagCount > 0
						? disambiguateFewerTags(prefixSafeLabel('Show fewer', 'tags', cleanTitle))
						: undefined
			});
		}
		return map;
	});
	let filteredPantry = $derived(
		filterPantryItems(
			kitchen.pantry,
			{
				query: pantryQuery,
				category: pantryCategory,
				location: pantryLocation,
				expiry: pantryFilter,
				stock: pantryStock
			},
			currentCalendarNow()
		)
	);
	let shouldGroupByCategory = $derived(pantrySort === 'category' && pantryCategory === 'all');
	let shouldGroupByLocation = $derived(pantrySort === 'location' && pantryLocation === 'all');
	let shouldGroupPantry = $derived(shouldGroupByCategory || shouldGroupByLocation);
	let groupedPantry = $derived(
		shouldGroupByCategory
			? groupPantryByCategory(filteredPantry)
			: shouldGroupByLocation
				? groupPantryByLocation(filteredPantry)
				: []
	);
	let visiblePantry = $derived(
		shouldGroupPantry
			? groupedPantry.flatMap((group) => group.items)
			: sortPantryItems(filteredPantry, pantrySort)
	);
	let pantryCategories = $derived(listPantryCategories(kitchen.pantry, pantryCategory));
	let pantryLocations = $derived(listPantryLocations(kitchen.pantry, pantryLocation));
	function togglePantryCategorySection(key: string) {
		if (collapsedPantryCategories[key]) {
			const next = { ...collapsedPantryCategories };
			delete next[key];
			collapsedPantryCategories = next;
		} else {
			collapsedPantryCategories = { ...collapsedPantryCategories, [key]: true };
		}
	}
	let pantryCategoryTabs = $state<HTMLDivElement | null>(null);
	let pantryCategoryOverflow = $state(measureFilterTabsOverflow(null));
	function setPantryCategoryOverflow(next: { left: boolean; right: boolean }) {
		if (pantryCategoryOverflow.left !== next.left || pantryCategoryOverflow.right !== next.right) {
			pantryCategoryOverflow = next;
		}
	}
	function syncPantryCategoryOverflow() {
		setPantryCategoryOverflow(measureFilterTabsOverflow(pantryCategoryTabs));
	}
	bindFilterTabsStrip({
		getContainer: () => pantryCategoryTabs,
		getTargetKey: () => {
			const currentPage = page;
			const currentCategory = pantryCategory;
			const categories = pantryCategories;
			if (currentPage !== 'pantry') return null;
			void categories.length;
			return currentCategory.trim().toLowerCase() || 'all';
		},
		datasetKey: 'category',
		syncOverflow: syncPantryCategoryOverflow,
		resetOverflow: () => {
			setPantryCategoryOverflow(measureFilterTabsOverflow(null));
		}
	});
	let pantryLocationTabs = $state<HTMLDivElement | null>(null);
	let pantryLocationOverflow = $state(measureFilterTabsOverflow(null));
	function setPantryLocationOverflow(next: { left: boolean; right: boolean }) {
		if (pantryLocationOverflow.left !== next.left || pantryLocationOverflow.right !== next.right) {
			pantryLocationOverflow = next;
		}
	}
	function syncPantryLocationOverflow() {
		setPantryLocationOverflow(measureFilterTabsOverflow(pantryLocationTabs));
	}
	bindFilterTabsStrip({
		getContainer: () => pantryLocationTabs,
		getTargetKey: () => {
			const currentPage = page;
			const currentLocation = pantryLocation;
			const locations = pantryLocations;
			if (currentPage !== 'pantry') return null;
			void locations.length;
			return currentLocation.trim().toLowerCase() || 'all';
		},
		datasetKey: 'location',
		syncOverflow: syncPantryLocationOverflow,
		resetOverflow: () => {
			setPantryLocationOverflow(measureFilterTabsOverflow(null));
		}
	});
	$effect(() => {
		if (pantryDraft && !kitchen.pantry.some((item) => item.id === pantryDraft?.id)) {
			pantryDraft = null;
			pantryEditSubmitted = false;
		}
	});
	function activeFocusDoc() {
		return typeof document !== 'undefined' ? document : null;
	}
	async function startPantryEdit(item: AppState['pantry'][number]) {
		if (!requireActiveHouseholdSession()) return;
		if (pantryDraft && pantryDraft.id !== item.id) {
			if (!(await savePantryEdit(false))) return;
		}
		const target = kitchen.pantry.find((entry) => entry.id === item.id) ?? item;
		pantryEditSubmitted = false;
		pantryDraft = createPantryDraft(target);
		await tick();
		focusFirstMatching(
			['.pantry-row.editing .pantry-name-input', '.pantry-row.editing input[type="number"]'],
			activeFocusDoc()
		);
	}
	async function focusPantryEditButton(id: string | null, kind: PantryFocusKind = 'edit') {
		await tick();
		focusFirstMatching(pantryFocusSelectors(id, kind), activeFocusDoc());
	}
	async function savePantryEdit(restoreFocus = true) {
		if (!requireActiveHouseholdSession()) return false;
		const draft = pantryDraft;
		if (!draft) return true;
		pantryEditSubmitted = true;
		const errors = validatePantryDraft({ ...draft, name: draft.name ?? '' });
		if (Object.values(errors).some(Boolean)) {
			await tick();
			focusFirstInvalid(pantryEditForm);
			return false;
		}
		const editedId = draft.id;
		const previousItem = kitchen.pantry.find((entry) => entry.id === editedId);
		const preEditMealScopes = activeMealPlanScopes(kitchen.shopping);
		const preEditRecipeIds = activeRecipeScopeIds(kitchen.shopping, kitchen.recipes);
		const previousIds = visiblePantry.map((entry) => entry.id);
		const nextPantry = applyPantryDraft(kitchen.pantry, draft);
		const savedItem = nextPantry.find((entry) => entry.id === editedId);
		const now = currentCalendarNow();
		kitchen.pantry = nextPantry;
		pantryDraft = null;
		pantryEditSubmitted = false;
		if (savedItem) {
			const added = addedNonExpiredPantryItem(previousItem, savedItem, now);
			if (added) {
				kitchen.shopping = retireCheckedShoppingItems(kitchen.shopping, [added], now, {
					meals: kitchen.meals,
					recipes: kitchen.recipes
				});
			}
		}
		const savedCategoryKey = (savedItem?.category.trim() || 'Pantry').toLowerCase();
		if (savedCategoryKey && collapsedPantryCategories[savedCategoryKey]) {
			const next = { ...collapsedPantryCategories };
			delete next[savedCategoryKey];
			collapsedPantryCategories = next;
		}
		const savedLocationKey =
			savedItem?.location?.trim().toLowerCase() || UNASSIGNED_PANTRY_LOCATION_KEY;
		if (savedLocationKey && collapsedPantryLocations[savedLocationKey]) {
			const next = { ...collapsedPantryLocations };
			delete next[savedLocationKey];
			collapsedPantryLocations = next;
		}
		const retired = refreshActiveScopes(preEditMealScopes, preEditRecipeIds);
		if (restoreFocus && !visiblePantry.length) announcePantryFilter();
		notifyRetiredCustomized(retired);
		if (!restoreFocus) return true;
		const survivingIds = visiblePantry.map((entry) => entry.id);
		if (!survivingIds.length) announcePantryFilter();
		const nextRowId = resolveNextSurvivingRowId(previousIds, editedId, survivingIds);
		await focusPantryEditButton(nextRowId);
		return true;
	}
	async function applyPantryQuickUpdate(
		item: AppState['pantry'][number],
		updater: (pantry: AppState['pantry'], now: Date) => AppState['pantry'],
		focusKind: PantryFocusKind
	) {
		if (!requireActiveHouseholdSession()) return;
		if (pantryDraft && pantryDraft.id !== item.id) {
			if (!(await savePantryEdit(false))) return;
		} else if (pantryDraft?.id === item.id) {
			pantryDraft = null;
			pantryEditSubmitted = false;
		}
		const preEditMealScopes = activeMealPlanScopes(kitchen.shopping);
		const preEditRecipeIds = activeRecipeScopeIds(kitchen.shopping, kitchen.recipes);
		const previousIds = visiblePantry.map((entry) => entry.id);
		const now = currentCalendarNow();
		const applied = applyPantryShoppingMutation({
			refreshScopes: true,
			extraScopes: preEditMealScopes,
			extraRecipeIds: preEditRecipeIds,
			mutate: (previous) => {
				const previousItem = previous.pantry.find((entry) => entry.id === item.id);
				if (!previousItem) return null;
				const nextPantry = updater(previous.pantry, now);
				const savedItem = nextPantry.find((entry) => entry.id === item.id);
				if (!savedItem || savedItem === previousItem) return null;
				const added = addedNonExpiredPantryItem(previousItem, savedItem, now);
				const nextShopping = added
					? retireCheckedShoppingItems(previous.shopping, [added], now, {
							meals: previous.meals,
							recipes: previous.recipes
						})
					: previous.shopping.map((entry) => ({ ...entry }));
				const clearedExpiredDate = Boolean(previousItem.expires && !savedItem.expires);
				const retiredCheckedShopping =
					Boolean(added) &&
					(nextShopping.length !== previous.shopping.length ||
						nextShopping.some(
							(entry, index) =>
								entry.id !== previous.shopping[index]?.id ||
								entry.quantity !== previous.shopping[index]?.quantity
						));
				const removedFromFilter =
					previousIds.includes(item.id) &&
					!filterPantryItems(
						[savedItem],
						{
							query: pantryQuery,
							category: pantryCategory,
							location: pantryLocation,
							expiry: pantryFilter,
							stock: pantryStock
						},
						now
					).length;
				return {
					pantry: nextPantry,
					shopping: nextShopping,
					message: buildPantryQuickUpdateMessage(
						previousItem,
						savedItem,
						clearedExpiredDate,
						retiredCheckedShopping,
						removedFromFilter
					)
				};
			}
		});
		if (!applied) return;
		const survivingIds = visiblePantry.map((entry) => entry.id);
		if (!survivingIds.length) announcePantryFilter();
		const nextRowId = resolveNextSurvivingRowId(previousIds, item.id, survivingIds);
		await focusPantryEditButton(nextRowId, focusKind);
	}
	async function adjustPantryQuantity(item: AppState['pantry'][number], delta: number) {
		await applyPantryQuickUpdate(
			item,
			(pantry, now) => adjustPantryItemQuantity(pantry, item.id, delta, now),
			delta < 0 ? 'dec' : 'inc'
		);
	}
	async function togglePantryStock(item: AppState['pantry'][number]) {
		await applyPantryQuickUpdate(
			item,
			(pantry, now) => togglePantryItemStock(pantry, item.id, now),
			'stock-toggle'
		);
	}
	function handlePantryInputKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			void cancelPantryEdit();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			void savePantryEdit();
		}
	}
	function removePantryItem(item: AppState['pantry'][number]) {
		if (!requireActiveHouseholdSession()) return;
		if (pantryDraft?.id === item.id) pantryDraft = null;
		kitchen.pantry = kitchen.pantry.filter((entry) => entry.id !== item.id);
		const retired = refreshActiveScopes();
		if (!visiblePantry.length) announcePantryFilter();
		notifyRetiredCustomized(retired);
	}
	async function cancelPantryEdit() {
		const editedId = pantryDraft?.id;
		pantryDraft = null;
		pantryEditSubmitted = false;
		if (editedId) await focusPantryEditButton(editedId);
	}
	function clearDepletedPantryItems() {
		commitInlineEdits();
		kitchen.pantry = kitchen.pantry.filter(
			(item) => !(Number.isFinite(item.quantity) && item.quantity <= 0)
		);
		const retired = refreshActiveScopes();
		announcePantryFilter();
		notifyRetiredCustomized(retired);
	}
	function resetPantryFilters() {
		pantryQuery = '';
		pantryCategory = 'all';
		pantryLocation = 'all';
		pantryFilter = 'all';
		pantryStock = 'all';
		pantrySort = 'category';
		collapsedPantryCategories = {};
		collapsedPantryLocations = {};
	}
	function currentRecipeStatus() {
		const hasSavedRecipes = kitchen.recipes.some(
			(r) => r.saved && (showHiddenRecipes || !r.hidden)
		);
		return formatRecipeStatus(recipes.length, page, hasSavedRecipes, activeRecipeFilters);
	}
	function announceRecipeFilter(debounced = false) {
		if (debounced) announceDeferred(() => currentRecipeStatus(), 300);
		else announce(currentRecipeStatus());
	}
	function currentPantryStatus() {
		const hasSearchOrCategory =
			pantryQuery.trim().length > 0 ||
			pantryCategory.trim().toLowerCase() !== 'all' ||
			pantryLocation.trim().toLowerCase() !== 'all';
		return formatPantryStatus(
			visiblePantry.length,
			kitchen.pantry.length,
			pantryFilter,
			hasSearchOrCategory
		);
	}
	function announcePantryFilter(debounced = false) {
		if (debounced) announceDeferred(() => currentPantryStatus(), 300);
		else announce(currentPantryStatus());
	}
	let remainingShoppingCount = $derived(countRemainingShoppingItems(kitchen.shopping));
	let checkedCount = $derived(kitchen.shopping.length - remainingShoppingCount);
	let shoppingStoreOptions = $derived(listShoppingStores(kitchen.shopping));
	let activeShoppingStoreOption = $derived(
		shoppingStoreOptions.find((option) => option.key === shoppingStoreFilter) ??
			shoppingStoreOptions[0]
	);
	let storeScopedShoppingItems = $derived(
		filterShoppingItems(kitchen.shopping, 'all', 'all', { storeFilter: shoppingStoreFilter })
	);
	let scopedShoppingItems = $derived(
		filterShoppingItems(kitchen.shopping, 'all', shoppingSourceFilter, {
			storeFilter: shoppingStoreFilter
		})
	);
	let scopedRemainingCount = $derived(countRemainingShoppingItems(scopedShoppingItems));
	let scopedCheckedCount = $derived(scopedShoppingItems.length - scopedRemainingCount);
	function currentShoppingStatus(): string {
		const storeLabel = shoppingStoreFilter !== 'all' ? activeShoppingStoreOption?.label : undefined;
		const sourceLabel =
			shoppingSourceFilter !== 'all' ? activeShoppingScopeOption?.shortLabel : undefined;
		const combinedScope =
			storeLabel && sourceLabel ? `${storeLabel} · ${sourceLabel}` : storeLabel || sourceLabel;
		return formatShoppingStatus(
			visibleShopping.length,
			kitchen.shopping.length,
			shoppingSourceFilter !== 'all' || shoppingStoreFilter !== 'all'
				? scopedCheckedCount
				: checkedCount,
			shoppingFilter,
			combinedScope,
			Boolean(shoppingQuery.trim())
		);
	}
	function announceShoppingFilter(debounced = false) {
		if (debounced) announceDeferred(() => currentShoppingStatus(), 300);
		else announce(currentShoppingStatus());
	}
	let week = $derived.by(() => {
		const d = new Date();
		d.setHours(12, 0, 0, 0);
		d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + weekOffset * 7);
		return Array.from({ length: 7 }, (_, i) => {
			const date = new Date(d);
			date.setDate(d.getDate() + i);
			return date;
		});
	});
	let weekDayKeys = $derived(week.map((day) => dateKey(day)));
	let visibleWeekStart = $derived(weekDayKeys[0]!);
	let visibleWeekEnd = $derived(weekDayKeys[6]!);
	let visibleWeekLabel = $derived(
		`${week[0].toLocaleDateString('en', { month: 'long', day: 'numeric' })} – ${week[6].toLocaleDateString(
			'en',
			{
				month: week[0].getMonth() !== week[6].getMonth() ? 'short' : undefined,
				day: 'numeric'
			}
		)}`
	);
	let shoppingRangeCheck = $derived(
		shoppingRangeStart || shoppingRangeEnd
			? validateShoppingDateRange(shoppingRangeStart, shoppingRangeEnd)
			: null
	);
	let shoppingRangeMealCount = $derived.by(() => {
		if (!shoppingRangeCheck?.ok) return 0;
		const { startDate, endDate } = shoppingRangeCheck;
		return kitchen.meals.filter(
			(meal) =>
				Boolean(meal.recipeId) &&
				!meal.completedAt &&
				meal.date >= startDate &&
				meal.date <= endDate
		).length;
	});
	let uncompletedVisibleWeekMealCount = $derived(
		countUncompletedWeekRecipeMeals(kitchen.meals, visibleWeekStart, visibleWeekEnd)
	);
	let recipesById = $derived(new Map(kitchen.recipes.map((recipe) => [recipe.id, recipe])));
	let visibleWeekMeals = $derived(
		scheduledMealsForWeek({
			weekStart: visibleWeekStart,
			meals: kitchen.meals,
			recipes: recipesById
		})
	);
	let clearableVisibleWeekEntries = $derived(
		visibleWeekMeals.filter((entry) => !entry.meal.completedAt)
	);
	let clearableVisibleWeekDays = $derived(
		new Set(clearableVisibleWeekEntries.map((entry) => entry.date))
	);
	let mealPlanScopeBar = $derived(
		deriveMealPlanScopeBarState(kitchen.shopping, kitchen.meals, dateKey(new Date()))
	);
	let activeScopeBarPreset = $derived.by((): '' | 'upcoming' | 'next7' | 'visibleWeek' => {
		const today = dateKey(new Date());
		if (isShoppingPresetActive('upcoming', today)) return 'upcoming';
		if (isShoppingPresetActive('next7', today)) return 'next7';
		if (isShoppingPresetActive('visibleWeek', today)) return 'visibleWeek';
		return '';
	});
	function shoppingSourceLabel(sourceKey?: string): string {
		return formatShoppingSourceLabel(sourceKey, recipesById);
	}
	let shoppingSourceOptions = $derived(
		listShoppingSourceScopes(storeScopedShoppingItems, recipesById)
	);
	let activeShoppingScopeOption = $derived(
		shoppingSourceOptions.find((option) => option.key === shoppingSourceFilter) ??
			shoppingSourceOptions[0]
	);
	let shoppingAttributionIndex = $derived(
		createShoppingAttributionIndex(kitchen.shopping, recipesById, kitchen.meals)
	);
	let activeShoppingPinnedIds = $derived(
		[editingShoppingId, editingShoppingNoteId].filter(Boolean)
	);
	let visibleShopping = $derived(
		sortShoppingItems(
			filterShoppingItems(kitchen.shopping, shoppingFilter, shoppingSourceFilter, {
				query: shoppingQuery,
				storeFilter: shoppingStoreFilter,
				recipesById,
				meals: kitchen.meals,
				attributionIndex: shoppingAttributionIndex,
				pinnedIds: activeShoppingPinnedIds,
				alwaysVisibleIds: recentlyAddedShoppingIds
			}),
			shoppingSort,
			{ pinnedRow: pinnedShoppingRow }
		)
	);
	let shoppingRowLabelMap = $derived(
		shoppingRowLabels(
			visibleShopping.map((item) => ({
				id: item.id,
				name: item.name,
				source: shoppingSourceLabel(item.sourceKey),
				quantity: formatRecipeQuantity(item.quantity),
				unit: item.unit,
				checked: item.checked,
				editing: editingShoppingId === item.id && editingShoppingDraft?.id === item.id
			}))
		)
	);
	let visibleShoppingRows = $derived.by(() => {
		const nextDishLabel = createLabelDisambiguator();
		return visibleShopping.map((item) => {
			const attribution = deriveShoppingItemAttribution(
				item,
				recipesById,
				kitchen.meals,
				shoppingAttributionIndex
			);
			const isEditing = editingShoppingId === item.id && editingShoppingDraft?.id === item.id;
			const dishes = isEditing
				? []
				: attribution.dishes.map((dish) => ({
						...dish,
						ariaLabel: nextDishLabel(prefixSafeLabel(dish.title, undefined, `for ${item.name}`))
					}));
			return {
				item,
				attribution,
				dishes
			};
		});
	});
	let stagedScanLabels = $derived.by(() => {
		const disambiguateRemove = createLabelDisambiguator();
		const map = new Map<string, string>();
		for (const item of stagedScanItems) {
			const name = normalizeLabelPart(item.name) || 'ingredient';
			map.set(item.id, disambiguateRemove(prefixSafeLabel('Remove', name)));
		}
		return map;
	});
	let selected = $derived(selectedId ? (recipesById.get(selectedId) ?? null) : null);
	let recipeToDelete = $derived(
		recipeToDeleteId ? (recipesById.get(recipeToDeleteId) ?? null) : null
	);
	let batchDeleteRecipes = $derived(
		batchDeleteRecipeIds
			.map((id) => recipesById.get(id))
			.filter((item): item is Recipe => Boolean(item))
	);
	let batchDeleteHiddenCount = $derived(
		batchDeleteRecipes.filter((item) => !visibleBatchRecipeIdSet.has(item.id)).length
	);
	let batchDeleteImpactedMealCount = $derived.by(() => {
		if (!batchDeleteRecipes.length) return 0;
		const idSet = new Set(batchDeleteRecipes.map((item) => item.id));
		return kitchen.meals.filter((meal) => Boolean(meal.recipeId && idSet.has(meal.recipeId)))
			.length;
	});
	let plannedRecipe = $derived(plannedRecipeId ? (recipesById.get(plannedRecipeId) ?? null) : null);
	let editingLiveRecipe = $derived(
		editingRecipe && editingRecipeMode === 'edit'
			? (recipesById.get(editingRecipe.id) ?? null)
			: null
	);
	$effect.pre(() => {
		if (selectedId && !recipesById.has(selectedId)) {
			detailReturnFocus = null;
			selectedId = null;
			selectedMealId = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}
		if (recipeToDeleteId && !recipesById.has(recipeToDeleteId)) {
			recipeToDeleteId = null;
			if (modal === 'deleteRecipe') openModal('');
		}
		if (batchDeleteRecipeIds.length) {
			const surviving = batchDeleteRecipeIds.filter((id) => recipesById.has(id));
			if (surviving.length !== batchDeleteRecipeIds.length) {
				batchDeleteRecipeIds = surviving;
			}
			if (!surviving.length && modal === 'deleteBatchRecipes') openModal('');
		}
		if (plannedRecipeId && !recipesById.has(plannedRecipeId)) {
			plannedRecipeId = null;
			if (modal === 'plan') {
				resetMealDialogState();
				openModal('');
			}
		}
	});
	let plannerMeals = $derived.by(() => {
		const byDateSlot = new Map<string, Meal[]>();
		const completed: Meal[] = [];
		let hasSampleMeal = false;
		for (const meal of kitchen.meals) {
			if (meal.sample) hasSampleMeal = true;
			const slotKey = mealSlotKey(meal.date, meal.slot);
			const bucket = byDateSlot.get(slotKey);
			if (bucket) bucket.push(meal);
			else byDateSlot.set(slotKey, [meal]);
			if (meal.completedAt && meal.recipeId) completed.push(meal);
		}
		completed.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
		return { mealsByDateSlot: byDateSlot, completedMeals: completed, hasSampleMeal };
	});
	let hasSampleRecords = $derived(
		page === 'planner' ? hasSampleData(kitchen, plannerMeals.hasSampleMeal) : hasSampleData(kitchen)
	);
	let mealsByDateSlot = $derived(plannerMeals.mealsByDateSlot);
	let completedMeals = $derived(plannerMeals.completedMeals);
	let renderableCompletedMeals = $derived(
		completedMeals.filter((meal) => Boolean(meal.recipeId) && recipesById.has(meal.recipeId!))
	);
	let visibleCompletedMeals = $derived(renderableCompletedMeals.slice(0, cookedHistoryLimit));
	let calendarMealLabels = $derived.by(() => {
		const disambiguateReopen = createLabelDisambiguator();
		const disambiguateRemoveCooked = createLabelDisambiguator();
		const disambiguateEditNote = createLabelDisambiguator();
		const disambiguateRemoveNote = createLabelDisambiguator();
		const map = new Map<
			string,
			{
				reopen?: string;
				removeCooked?: string;
				editNote?: string;
				removeNote?: string;
			}
		>();
		for (const dayKey of weekDayKeys) {
			for (const slot of MEAL_SLOTS) {
				for (const meal of mealsByDateSlot.get(mealSlotKey(dayKey, slot)) ?? []) {
					const slotDate = `${slot} ${dayKey}`;
					if (meal.completedAt) {
						if (!meal.recipeId) continue;
						const recipe = recipesById.get(meal.recipeId);
						if (!recipe) continue;
						const title = normalizeLabelPart(recipe.title) || 'Untitled recipe';
						map.set(meal.id, {
							reopen: canReopenMeal(meal)
								? disambiguateReopen(prefixSafeLabel('Reopen', title, slotDate))
								: undefined,
							removeCooked: disambiguateRemoveCooked(
								prefixSafeLabel('Remove cooked meal', title, slotDate)
							)
						});
					} else if (!meal.recipeId && meal.note) {
						const noteTitle = normalizeLabelPart(meal.note) || 'Meal note';
						map.set(meal.id, {
							editNote: disambiguateEditNote(prefixSafeLabel('Edit', noteTitle, slotDate)),
							removeNote: disambiguateRemoveNote(
								prefixSafeLabel('Remove planned note', noteTitle, slotDate)
							)
						});
					}
				}
			}
		}
		return map;
	});
	let cookedHistoryLabels = $derived.by(() => {
		const disambiguateOpen = createLabelDisambiguator();
		const disambiguateUse = createLabelDisambiguator();
		const disambiguateClear = createLabelDisambiguator();
		const disambiguateRating = createLabelDisambiguator();
		const disambiguateReopen = createLabelDisambiguator();
		const disambiguateRemove = createLabelDisambiguator();
		const map = new Map<
			string,
			{
				completedDate: string;
				open: string;
				useLeftover?: string;
				clearLeftovers?: string;
				rating: string;
				reopen?: string;
				remove: string;
			}
		>();
		for (const meal of visibleCompletedMeals) {
			const recipe = meal.recipeId ? recipesById.get(meal.recipeId) : undefined;
			if (!recipe) continue;
			const title = normalizeLabelPart(recipe.title) || 'Untitled recipe';
			const completedDate = formatCompletedDate(meal.completedAt, historyDateFormatter);
			const hasLeftovers = Boolean(meal.leftoverServings);
			const ratingPrefix = recipe.rating ? 'View rating' : 'Rate recipe';
			map.set(meal.id, {
				completedDate,
				open: disambiguateOpen(
					`${title} ${completedDate} · ${meal.servings} servings${hasLeftovers ? ` · ${meal.leftoverServings} leftover` : ''}`
				),
				useLeftover: hasLeftovers
					? disambiguateUse(prefixSafeLabel('Use 1 leftover', title, completedDate))
					: undefined,
				clearLeftovers: hasLeftovers
					? disambiguateClear(prefixSafeLabel('Clear leftovers', title, completedDate))
					: undefined,
				rating: disambiguateRating(prefixSafeLabel(ratingPrefix, title, completedDate)),
				reopen: canReopenMeal(meal)
					? disambiguateReopen(prefixSafeLabel('Reopen', title, completedDate))
					: undefined,
				remove: disambiguateRemove(prefixSafeLabel('Remove', title, completedDate))
			});
		}
		return map;
	});
	function dateKey(date: Date) {
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	}
	let statusOwner = $derived(`${user?.id ?? 'guest'}:${user?.householdId ?? ''}`);
	let lastPantryOwner = '';
	function syncStatusOwner(resetState = false) {
		if (resetState) statusStore.reset();
		statusStore.setOwner(statusOwner);
		hydrateCoverQueueForUser(user);
	}
	$effect.pre(() => {
		statusStore.setOwner(statusOwner);
		if (!lastPantryOwner && user) {
			hydrateCoverQueueForUser(user);
		}
		if (lastPantryOwner && lastPantryOwner !== statusOwner) {
			resetQuickPlannerServingsState();
			if (lastPantryOwner !== 'guest:') {
				if (scanBusy || stagedScanFile) cancelScan(true);
				cancelGenerate(true);
				cancelNutrition(true);
				abortCoverRestore(true);
				const preservingVoicePantry =
					!user &&
					!managedAuth &&
					!scanReviewOwner &&
					voiceController.hasRetainedSessionIdentity(lastPantryOwner);
				if (!preservingVoicePantry) {
					pantryInput = '';
					pantryExpires = '';
					stagedScanItems = [];
					if (modal === 'pantry') openModal('');
				}
			}
			hydrateCoverQueueForUser(user);
			scanReviewOwner = '';
		}
		lastPantryOwner = statusOwner;
	});
	$effect(() => {
		const currentToastId = $statusStore.toast?.id ?? null;
		if (
			pendingDetachedRecoveryUndo &&
			(currentToastId !== pendingDetachedRecoveryUndo.toastId ||
				statusOwner !== pendingDetachedRecoveryUndo.owner ||
				!user ||
				user.id !== pendingDetachedRecoveryUndo.userId ||
				user.householdId !== pendingDetachedRecoveryUndo.householdId)
		) {
			clearDetachedRecoveryUndo();
		}
	});
	function notify(
		message: string,
		undo?: () => void,
		actionLabelOrOptions: string | { actionLabel?: string; owner?: string } = 'Undo'
	) {
		const actionLabel =
			typeof actionLabelOrOptions === 'string'
				? actionLabelOrOptions
				: (actionLabelOrOptions.actionLabel ?? 'Undo');
		const owner =
			typeof actionLabelOrOptions === 'string'
				? statusOwner
				: (actionLabelOrOptions.owner ?? statusOwner);
		if (owner === statusOwner) statusStore.setOwner(statusOwner);
		notifyStatus(
			message,
			undo
				? () => {
						if (owner === statusOwner) undo();
					}
				: undefined,
			{ owner, actionLabel }
		);
	}
	let scanReviewReady = $derived(
		Boolean(
			scanReviewOwner &&
			scanReviewOwner === statusOwner &&
			(stagedScanItems.length > 0 || pantryInput.trim())
		)
	);
	$effect.pre(() => {
		if (!scanReviewOwner) return;
		if (scanReviewOwner !== statusOwner) {
			scanReviewOwner = '';
			pantryInput = '';
			pantryExpires = '';
			stagedScanItems = [];
			return;
		}
		if (modal === 'pantry' || (!stagedScanItems.length && !pantryInput.trim())) {
			scanReviewOwner = '';
			if (statusStore.state.toast?.actionLabel === 'Review ingredients') {
				dismissToast();
			}
		}
	});
	function transitionToPantryModal() {
		if (modal && modal !== 'pantry') {
			if (modal === 'generate') {
				const wasGenerating = generateWorkflow.cancel();
				if (generatedBatch.reviewing) {
					generatedBatch.reviewing = false;
				}
				if (!wasGenerating && generatedBatch.candidates.length === 0) {
					prompt = '';
				}
			} else if (modal === 'search') {
				searchWorkflow.cancel();
				if (searchResults.length > 0) {
					searchQuery = searchedQuery;
				} else {
					searchQuery = '';
					searchedQuery = '';
					hasSearchedOnline = false;
				}
			}
			if (nutritionBusy) {
				cancelNutrition(modal === 'plan');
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
			if (
				modal === 'plan' ||
				modal === 'pickRecipe' ||
				modal === 'editMeal' ||
				modal === 'cookMeal'
			) {
				resetMealDialogState();
			}
			if (modal === 'plan') plannedRecipeId = null;
			if (modal === 'deleteRecipe') recipeToDeleteId = null;
			if (modal === 'deleteBatchRecipes') batchDeleteRecipeIds = [];
			if (modal === 'removeMember') memberToRemove = null;
			if (modal === 'generate') resetGenerateDraft();
			if (modal === 'household') clearActiveInvite();
			if (modal === 'settings') resetAccountForms(user);
			if (isVoiceDialog(modal) && voice.target === modal) {
				voiceController.clearSession(false);
			}
			if (modal === 'onboarding') dismissOnboarding();
		}
		pendingUnsyncedExit = null;
		joinDiscardConfirmed = false;
		formSubmitted = false;
		error = '';
		mobileNav = false;
		openModal('pantry');
	}
	function openScanReview(expectedOwner = statusOwner) {
		if (expectedOwner !== statusOwner) return;
		if (scanReviewOwner && scanReviewOwner !== statusOwner) return;
		if (!stagedScanItems.length && !pantryInput.trim()) {
			scanReviewOwner = '';
			return;
		}
		scanReviewOwner = '';
		if (statusStore.state.toast?.actionLabel === 'Review ingredients') {
			dismissToast();
		}
		transitionToPantryModal();
	}
	function dismissScanReview() {
		scanReviewOwner = '';
		if (statusStore.state.toast?.actionLabel === 'Review ingredients') {
			dismissToast();
		}
	}
	function applyShoppingEdit(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		normalizeShoppingItem(item, editingShoppingDraft?.id === item.id ? editingShoppingDraft : null);
	}
	function applyShoppingNoteEdit(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		commitShoppingNoteDraft(kitchen.shopping, item.id, editingShoppingNoteDraft);
	}
	function toggleShoppingChecked(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		setShoppingItemChecked(item);
		if (shoppingFilter === 'unpurchased' && item.checked && editingShoppingId === item.id) {
			applyShoppingEdit(item);
			clearEditingShoppingState();
		}
		if (shoppingFilter === 'unpurchased' && item.checked && editingShoppingNoteId === item.id) {
			applyShoppingNoteEdit(item);
			clearEditingShoppingNoteState();
		}
	}
	function openStagedScan() {
		if (!stagedScanFile) return;
		transitionToPantryModal();
	}
	function dismissStagedScan() {
		abortStagedScanPreview();
		stagedScanFile = null;
		stagedScanUntried = false;
		if (imageInput) imageInput.value = '';
	}
	function clearEditingShoppingState() {
		editingShoppingId = '';
		editingShoppingDraft = null;
		editingShoppingSnapshot = null;
		if (!editingShoppingNoteId) pinnedShoppingRow = null;
	}
	function clearEditingShoppingNoteState() {
		editingShoppingNoteId = '';
		editingShoppingNoteDraft = null;
		editingShoppingNoteSnapshot = null;
		if (!editingShoppingId) pinnedShoppingRow = null;
	}
	function capturePinnedShoppingRow(itemId: string) {
		if (pinnedShoppingRow?.id === itemId) return;
		const index = visibleShopping.findIndex((entry) => entry.id === itemId);
		pinnedShoppingRow = index >= 0 ? { id: itemId, index } : null;
	}
	function pruneEditingShoppingState() {
		if (editingShoppingId && !kitchen.shopping.some((entry) => entry.id === editingShoppingId))
			clearEditingShoppingState();
		if (
			editingShoppingNoteId &&
			!kitchen.shopping.some((entry) => entry.id === editingShoppingNoteId)
		)
			clearEditingShoppingNoteState();
		if (!editingShoppingId && !editingShoppingNoteId) pinnedShoppingRow = null;
		if (recentlyAddedShoppingIds.length > 0) {
			const existingIds = new Set(kitchen.shopping.map((entry) => entry.id));
			const nextPinned = recentlyAddedShoppingIds.filter((id) => existingIds.has(id));
			if (nextPinned.length !== recentlyAddedShoppingIds.length) {
				recentlyAddedShoppingIds = nextPinned;
			}
		}
		shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
		shoppingStoreFilter = resolveShoppingStoreFilter(kitchen.shopping, shoppingStoreFilter);
		shoppingSourceFilter = resolveShoppingSourceFilter(kitchen.shopping, shoppingSourceFilter);
		if (kitchen.shopping.length === 0 && shoppingQuery) shoppingQuery = '';
	}
	function applyPantryShoppingMutation(options: {
		mutate: (previous: AppState) => {
			pantry: AppState['pantry'];
			shopping: AppState['shopping'];
			message?: string;
		} | null;
		staleMessage?: string;
		refreshScopes?: boolean;
		extraScopes?: Iterable<string>;
		extraRecipeIds?: Iterable<string>;
		afterApply?: () => void;
		afterUndo?: () => void;
	}): boolean {
		const previousPantry = JSON.parse(JSON.stringify(kitchen.pantry)) as AppState['pantry'];
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const previousDismissed = kitchen.dismissedShopping
			? (JSON.parse(JSON.stringify(kitchen.dismissedShopping)) as AppState['dismissedShopping'])
			: undefined;
		const previousTrackedScopes = [...trackedScopes];
		const previousTrackedRecipeScopes = [...trackedRecipeScopes];
		const previous: AppState = { ...kitchen, pantry: previousPantry, shopping: previousShopping };
		if (previousDismissed) previous.dismissedShopping = previousDismissed;
		else delete previous.dismissedShopping;
		const outcome = options.mutate(previous);
		if (!outcome) return false;
		kitchen.pantry = outcome.pantry;
		kitchen.shopping = outcome.shopping;
		const retired = options.refreshScopes
			? refreshActiveScopes(options.extraScopes, options.extraRecipeIds)
			: 0;
		pruneEditingShoppingState();
		options.afterApply?.();
		const toastMessage = outcome.message
			? `${outcome.message}${retiredCustomizedClause(retired)}`
			: retiredCustomizedMessage(retired);
		if (toastMessage) {
			const snapshot = () =>
				JSON.stringify([kitchen.pantry, kitchen.shopping, kitchen.dismissedShopping ?? null]);
			const appliedSnapshot = snapshot();
			notify(toastMessage, () => {
				if (snapshot() === appliedSnapshot) {
					kitchen.pantry = previousPantry;
					kitchen.shopping = previousShopping;
					setDismissedShopping(previousDismissed);
					trackedScopes = previousTrackedScopes;
					trackedRecipeScopes = previousTrackedRecipeScopes;
					options.afterUndo?.();
					pruneEditingShoppingState();
				} else {
					notify(
						options.staleMessage ??
							'Your kitchen changed again. Review the current items before editing.'
					);
				}
			});
		}
		return true;
	}
	async function startEditingShoppingItem(
		item: AppState['shopping'][number],
		field: 'name' | 'quantity' | 'unit' | 'store' = 'quantity'
	) {
		if (!requireActiveHouseholdSession()) return;
		capturePinnedShoppingRow(item.id);
		if (editingShoppingNoteId) {
			commitShoppingNoteDraft(kitchen.shopping, editingShoppingNoteId, editingShoppingNoteDraft);
			editingShoppingNoteId = '';
			editingShoppingNoteDraft = null;
			editingShoppingNoteSnapshot = null;
		}
		const switched = switchShoppingDraft(
			kitchen.shopping,
			editingShoppingId,
			editingShoppingDraft,
			item
		);
		editingShoppingSnapshot = switched.snapshot;
		editingShoppingId = switched.id;
		editingShoppingDraft = switched.draft;
		await tick();
		focusFirstMatching(
			[`[data-shopping-${field}="${escapeSelectorValue(item.id)}"]`],
			activeFocusDoc()
		);
	}
	async function focusShoppingEditButton(id: string) {
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'edit'), activeFocusDoc());
	}
	async function focusShoppingNoteButton(id: string) {
		await tick();
		focusFirstMatching(shoppingFocusSelectors(id, 'note'), activeFocusDoc());
	}
	async function finishEditingShoppingItem(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		const id = item.id;
		applyShoppingEdit(item);
		clearEditingShoppingState();
		await focusShoppingEditButton(id);
	}
	async function cancelEditingShoppingItem() {
		const id = editingShoppingId;
		if (!id) return;
		const active = kitchen.shopping.find((entry) => entry.id === id);
		if (active && editingShoppingSnapshot) revertShoppingItem(active, editingShoppingSnapshot);
		clearEditingShoppingState();
		await focusShoppingEditButton(id);
	}
	async function startEditingShoppingNote(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		capturePinnedShoppingRow(item.id);
		if (editingShoppingId) {
			commitShoppingDraft(kitchen.shopping, editingShoppingId, editingShoppingDraft);
			editingShoppingId = '';
			editingShoppingDraft = null;
			editingShoppingSnapshot = null;
		}
		const switched = switchShoppingNoteDraft(
			kitchen.shopping,
			editingShoppingNoteId,
			editingShoppingNoteDraft,
			item
		);
		editingShoppingNoteSnapshot = switched.snapshot;
		editingShoppingNoteId = switched.id;
		editingShoppingNoteDraft = switched.draft;
		await tick();
		focusFirstMatching(
			[`[data-shopping-note="${escapeSelectorValue(item.id)}"]`],
			activeFocusDoc()
		);
	}
	async function finishEditingShoppingNote(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		const id = item.id;
		applyShoppingNoteEdit(item);
		clearEditingShoppingNoteState();
		await focusShoppingNoteButton(id);
	}
	async function clearEditingShoppingNote(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		const id = item.id;
		const previousNote = (
			(editingShoppingNoteId === id ? editingShoppingNoteSnapshot?.note : undefined) ??
			item.note ??
			''
		).trim();
		const cleared = clearShoppingItemNote(kitchen.shopping, id);
		clearEditingShoppingNoteState();
		if (cleared && previousNote) {
			notify(`Note cleared for ${item.name}.`, () => {
				const current = kitchen.shopping.find((entry) => entry.id === id);
				if (!current) return;
				if (editingShoppingNoteId === id) clearEditingShoppingNoteState();
				normalizeShoppingItem(current, {
					name: current.name,
					quantity: current.quantity,
					unit: current.unit,
					note: previousNote
				});
			});
		}
		await focusShoppingNoteButton(id);
	}
	async function cancelEditingShoppingNote() {
		const id = editingShoppingNoteId;
		if (!id) return;
		const active = kitchen.shopping.find((entry) => entry.id === id);
		if (active && editingShoppingNoteSnapshot)
			revertShoppingItem(active, editingShoppingNoteSnapshot);
		clearEditingShoppingNoteState();
		await focusShoppingNoteButton(id);
	}
	function setDismissedShopping(next: AppState['dismissedShopping']) {
		if (next) kitchen.dismissedShopping = next;
		else delete kitchen.dismissedShopping;
	}
	async function removeShoppingItem(item: AppState['shopping'][number]) {
		if (!requireActiveHouseholdSession()) return;
		const previousIds = visibleShopping.map((entry) => entry.id);
		if (editingShoppingId === item.id) clearEditingShoppingState();
		if (editingShoppingNoteId === item.id) clearEditingShoppingNoteState();
		const removed = structuredClone($state.snapshot(item));
		const next = deleteShoppingRow(kitchen, removed.id);
		if (!next.removed) {
			if (next.dismissalLimit) notify(shoppingDismissalLimitMessage(next.dismissalLimit));
			return;
		}
		if (editingShoppingId === item.id) clearEditingShoppingState();
		if (editingShoppingNoteId === item.id) clearEditingShoppingNoteState();
		setDismissedShopping(next.dismissedShopping);
		kitchen.shopping = next.shopping;
		pruneEditingShoppingState();
		notify(`${item.name} removed.`, () => {
			if (editingShoppingId === removed.id) clearEditingShoppingState();
			if (editingShoppingNoteId === removed.id) clearEditingShoppingNoteState();
			const restored = restoreShoppingRow(kitchen, removed);
			setDismissedShopping(restored.dismissedShopping);
			kitchen.shopping = restored.shopping;
			pruneEditingShoppingState();
		});
		const survivingIds = sortShoppingItems(
			filterShoppingItems(kitchen.shopping, shoppingFilter, shoppingSourceFilter, {
				query: shoppingQuery,
				storeFilter: shoppingStoreFilter,
				recipesById,
				meals: kitchen.meals,
				attributionIndex: shoppingAttributionIndex,
				pinnedIds: [editingShoppingId, editingShoppingNoteId].filter(Boolean)
			}),
			shoppingSort,
			{ pinnedRow: pinnedShoppingRow }
		).map((entry) => entry.id);
		const nextRowId = resolveNextSurvivingRowId(previousIds, removed.id, survivingIds);
		await tick();
		focusFirstMatching(shoppingFocusSelectors(nextRowId, 'remove'), activeFocusDoc());
	}
	function consumeLeftoverServing(meal: Meal) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.meals.find((entry) => entry.id === meal.id);
		if (!current) return;
		const previous = current.leftoverServings ?? 0;
		if (!(previous > 0)) return;
		const mealId = current.id;
		const next = Math.max(0, Math.round((previous - 1) * 100) / 100);
		kitchen.meals = kitchen.meals.map((entry) =>
			entry.id === mealId ? { ...entry, leftoverServings: next } : entry
		);
		notify(
			next > 0
				? `1 leftover serving used · ${next} remaining.`
				: 'Last leftover serving marked used.',
			() => {
				const target = kitchen.meals.find((entry) => entry.id === mealId);
				if (target && target.leftoverServings === next) {
					kitchen.meals = kitchen.meals.map((entry) =>
						entry.id === mealId ? { ...entry, leftoverServings: previous } : entry
					);
				} else notify('Leftovers changed again. Review the current count before editing.');
			}
		);
	}
	function clearMealLeftovers(meal: Meal) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.meals.find((entry) => entry.id === meal.id);
		if (!current) return;
		const previous = current.leftoverServings ?? 0;
		if (!(previous > 0)) return;
		const mealId = current.id;
		kitchen.meals = kitchen.meals.map((entry) =>
			entry.id === mealId ? { ...entry, leftoverServings: 0 } : entry
		);
		notify('Leftovers marked used.', () => {
			const target = kitchen.meals.find((entry) => entry.id === mealId);
			if (target && target.leftoverServings === 0) {
				kitchen.meals = kitchen.meals.map((entry) =>
					entry.id === mealId ? { ...entry, leftoverServings: previous } : entry
				);
			} else notify('Leftovers changed again. Review the current count before editing.');
		});
	}
	function removePlannedMeal(meal: Meal) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.meals.find((entry) => entry.id === meal.id);
		if (!current) return;
		const removed = structuredClone($state.snapshot(current));
		if (removed.completedAt) {
			kitchen = deleteMeal(kitchen, meal.id);
			pruneEditingShoppingState();
			notify('Cooked meal removed.', () => {
				const restored = restoreDeletedMeal(kitchen, removed);
				if (restored === kitchen) {
					notify('This meal could not be restored to the current plan.');
					return;
				}
				kitchen = restored;
				pruneEditingShoppingState();
			});
			return;
		}
		const previousMeals = JSON.parse(JSON.stringify(kitchen.meals)) as AppState['meals'];
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const previousPantry = JSON.stringify(kitchen.pantry);
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		kitchen = deleteMeal(kitchen, meal.id);
		refreshActiveScopes(
			affectedMealPlanScopes(previousShopping, [removed.date], {
				meals: previousMeals,
				now: currentCalendarNow()
			})
		);
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		const retired = countRetiredIds(customizedBefore, kitchen.shopping);
		const appliedMeals = JSON.stringify(kitchen.meals);
		const appliedShopping = JSON.stringify(kitchen.shopping);
		const removedMessage = removed.recipeId
			? `Planned meal removed${retiredCustomizedClause(retired)}.`
			: 'Planned note removed.';
		notify(removedMessage, () => {
			const missingRecipe =
				Boolean(removed.recipeId) &&
				!kitchen.recipes.some((recipe) => recipe.id === removed.recipeId);
			const missingNote = !removed.recipeId && !removed.note?.trim();
			if (
				kitchen.meals.length >= 1_000 ||
				missingRecipe ||
				missingNote ||
				kitchen.meals.some((entry) => entry.id === removed.id)
			) {
				notify('This meal could not be restored to the current plan.');
				return;
			}
			if (
				JSON.stringify(kitchen.meals) === appliedMeals &&
				JSON.stringify(kitchen.shopping) === appliedShopping &&
				JSON.stringify(kitchen.pantry) === previousPantry
			) {
				kitchen.meals = previousMeals;
				kitchen.shopping = previousShopping;
				syncTrackedScopesFromKitchen({
					shopping: previousShopping,
					recipes: kitchen.recipes,
					meals: previousMeals
				});
			} else {
				const restored = restoreDeletedMeal(kitchen, removed);
				if (restored === kitchen) {
					notify('This meal could not be restored to the current plan.');
					return;
				}
				kitchen = restored;
				syncTrackedScopesWithActiveShopping();
			}
			pruneEditingShoppingState();
		});
	}
	let identityMismatchSeq = 0;
	function handleIdentityMismatch(showNotice = true, options?: { skipCoverDrain?: boolean }) {
		identityMismatchSeq += 1;
		syncing = false;
		clearTimeout(saveTimer);
		clearCoverUploadQueueForUser(user);
		abortCoverRestore(true);
		void clearCachedCovers();
		void reconnectKitchen(options);
		if (showNotice) {
			notify('Your household changed in another tab. Checking for updates.');
		}
	}
	async function readResponseData(response: Response): Promise<Record<string, any>> {
		const text = await response.text();
		if (!text) return {};
		try {
			return JSON.parse(text);
		} catch {
			return { error: text.trim() };
		}
	}
	function reopenCookedMeal(meal: Meal) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.meals.find((entry) => entry.id === meal.id);
		if (!current || !canReopenMeal(current)) return;
		const previousMeal = JSON.parse(JSON.stringify(current)) as Meal;
		const nextKitchen = reopenMeal(kitchen, current.id);
		if (nextKitchen === kitchen) return;
		kitchen = nextKitchen;
		syncTrackedScopesWithActiveShopping();
		const reopened = kitchen.meals.find((entry) => entry.id === previousMeal.id);
		const appliedSnapshot: Meal | null = reopened
			? (JSON.parse(JSON.stringify(reopened)) as Meal)
			: null;
		const appliedPantry = JSON.stringify(kitchen.pantry);
		const appliedShopping = JSON.stringify(kitchen.shopping);
		pruneEditingShoppingState();
		notify('Meal reopened.', () => {
			const latest = kitchen.meals.find((entry) => entry.id === previousMeal.id);
			if (
				!appliedSnapshot ||
				!mealMatchesSnapshot(latest, appliedSnapshot) ||
				!Boolean(previousMeal.recipeId) ||
				!kitchen.recipes.some((recipe) => recipe.id === previousMeal.recipeId)
			) {
				notify(MEAL_PLAN_CHANGED_MESSAGE);
				return;
			}
			if (
				JSON.stringify(kitchen.pantry) !== appliedPantry ||
				JSON.stringify(kitchen.shopping) !== appliedShopping
			) {
				notify(KITCHEN_CHANGED_MESSAGE);
				return;
			}
			const restored = restoreReopenedMeal(
				kitchen,
				JSON.parse(JSON.stringify(previousMeal)) as Meal
			);
			if (restored === kitchen) {
				notify(KITCHEN_CHANGED_MESSAGE);
				return;
			}
			kitchen = restored;
			syncTrackedScopesWithActiveShopping();
			pruneEditingShoppingState();
		});
	}
	async function request(
		url: string,
		body?: unknown,
		method = 'POST',
		signal?: AbortSignal,
		cache?: RequestCache
	) {
		const effectiveMethod = body === undefined ? 'GET' : method;
		const headers: Record<string, string> = {
			...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
			...(user && shouldAttachIdentityHeaders(url, effectiveMethod, body)
				? identityHeaders(user)
				: {})
		};
		if (url === '/api/state' && method === 'PUT') {
			if (stateEtag) headers['If-Match'] = stateEtag;
			else headers['If-None-Match'] = '*';
		}
		const response = await fetch(url, {
			signal,
			method: effectiveMethod,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
			...(cache ? { cache } : {})
		});
		if (managedAuth && response.redirected) {
			handleSessionExpiryFailure(
				401,
				{ code: 'session_expired' },
				'Your organization session needs to be renewed.'
			);
			throw new Error('Your organization session needs to be renewed.');
		}
		let data: any;
		try {
			data = await readResponseData(response);
		} catch (error) {
			if (managedAuth && (response.status === 401 || response.status === 403)) {
				handleSessionExpiryFailure(401, null);
			}
			throw error;
		}
		if (!response.ok) {
			handleSessionExpiryFailure(response.status, data);
			if (
				response.status === 401 &&
				(data?.code === 'session_expired' || data?.error === 'Authentication required')
			) {
				clearClientModelCatalogCache();
			}
			if (response.status === 412 || response.status === 428) {
				handleIdentityMismatch();
			} else if (isIdentityMismatch(response.status, data?.code)) {
				handleIdentityMismatch();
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
				...(typeof data?.householdName === 'string' ? { householdName: data.householdName } : {}),
				...(typeof data?.ownerName === 'string' ? { ownerName: data.ownerName } : {}),
				...(retryAfter !== undefined ? { retryAfter } : {})
			});
		}
		if (url === '/api/state' || url === '/api/auth?hydrate=1') {
			stateEtag = data.state ? response.headers.get('etag') || data.etag || null : null;
		}
		return data;
	}

	let syncing = $state(false);
	let showPreferenceSetupPrompt = $derived(
		Boolean(user) && kitchenLoaded && !syncing && !kitchen.preferences.onboardingStatus
	);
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
			plannerVisited = true;
			pendingPlannerScrollDate = '';
			return;
		}
		const currentOffset = untrack(() => weekOffset);
		if (!plannerVisited) {
			plannerVisited = true;
			if (currentOffset === 0) {
				void scrollCalendarToDate(dateKey(new Date()), true);
			}
			return;
		}
		if (plannerScrollByWeek.has(currentOffset)) {
			void restoreCalendarScroll(currentOffset);
		}
	});
	let stateEtag: string | null = null;
	let writeChain = Promise.resolve();
	let saveTimer: ReturnType<typeof setTimeout>;
	function scheduleSyncRetry(delay = DEFAULT_SYNC_COALESCE_MS) {
		clearTimeout(saveTimer);
		if (
			shouldScheduleAutoSync({
				user,
				sessionExpired,
				pendingSync,
				syncing,
				syncErrors,
				online
			}) &&
			!unhydratedReadOnly &&
			!sendingSync
		) {
			saveTimer = setTimeout(() => {
				void retrySync();
			}, delay);
		}
	}
	$effect(() => {
		const theme = kitchen.preferences.theme;
		const dark = kitchen.preferences.dark;
		if (!ready) return;
		document.documentElement.dataset.theme = sessionExpired ? 'nosh' : theme;
		document.documentElement.classList.toggle('dark', sessionExpired ? false : dark);
	});
	$effect(() => {
		if (!ready) return;
		scheduleSyncRetry();
	});
	function watchKitchenSection(sectionKey: KitchenSectionKey, getSection: () => object) {
		const currentSection = $derived(getSection());
		let handledAdoptionToken = 0;
		$effect(() => {
			const section = currentSection;
			observeState(section);
			if (handledAdoptionToken !== adoptionToken) {
				handledAdoptionToken = adoptionToken;
				if (
					adoptedSections?.token === adoptionToken &&
					JSON.stringify(section) === adoptedSections.serialized[sectionKey]
				) {
					return;
				}
			}
			untrack(() => {
				if (user && !syncEditable) return;
				pendingSyncEchoJson = null;
				unmodifiedSyncEchoJson = null;
				dirtySections.add(sectionKey);
				kitchenPersistence?.schedule();
			});
		});
	}
	watchKitchenSection('pantry', () => kitchen.pantry);
	watchKitchenSection('recipes', () => kitchen.recipes);
	watchKitchenSection('meals', () => kitchen.meals);
	watchKitchenSection('shopping', () => kitchen.shopping);
	watchKitchenSection('menus', () => kitchen.menus ?? []);
	watchKitchenSection('preferences', () => kitchen.preferences);
	function safeBrowserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
		try {
			return (typeof window !== 'undefined' ? window[kind] : undefined) ?? globalThis[kind] ?? null;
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
		const browserLocalStorage = safeBrowserStorage('localStorage') ?? createMemoryStorageFallback();
		kitchenSync = createKitchenSync({
			storage: browserLocalStorage,
			sessionStorage: safeBrowserStorage('sessionStorage'),
			now: () => Date.now(),
			getUser: () => user,
			getState: () => getSanitizedKitchen(),
			canReplaceState: () => !hasActiveSyncDraft,
			onChecked: (checkedAt, etag) => {
				lastSyncCheckedAt = checkedAt;
				syncClockNow = Date.now();
				if (etag) stateEtag = etag;
			},
			setState: (state) => {
				const sanitized = sanitizeKitchenState(state);
				syncTrackedScopesFromKitchen(sanitized);
				const serialized = JSON.stringify(sanitized);
				replaceKitchen(sanitized);
				markKitchenClean();
				unmodifiedSyncEchoJson = serialized;
			},
			onStatus: (status) => {
				syncReady = status.ready;
				pendingSync = status.pending;
				sendingSync = status.syncing;
				conflicts = status.conflicts;
				reviewedEtag = status.reviewedEtag;
				syncErrors = status.error;
				syncEditable = status.ready || status.pending || Boolean(kitchenSync?.canEdit());
				quarantinedSync = Boolean(kitchenSync?.quarantined().length);
				syncDetachedRecoveryState(user);
			},
			transport: (owner) => ({
				identity: { userId: owner.id, householdId: owner.householdId },
				get: async () => {
					const response = await fetch('/api/state', {
						headers: identityHeaders(owner)
					});
					if (managedAuth && response.redirected) {
						handleSessionExpiryFailure(
							401,
							{ code: 'session_expired' },
							'Your organization session needs to be renewed.'
						);
						throw Object.assign(new Error('Your organization session needs to be renewed.'), {
							status: 401
						});
					}
					const data = await readResponseData(response);
					if (!response.ok) {
						handleSessionExpiryFailure(response.status, data);
						if (isIdentityMismatch(response.status, data?.code)) {
							handleIdentityMismatch(false);
						}
						throw Object.assign(new Error(data.error || 'Could not load your kitchen.'), {
							status: response.status,
							...(typeof data?.code === 'string' ? { code: data.code } : {})
						});
					}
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
							...identityHeaders(owner),
							...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' })
						},
						body: JSON.stringify({
							state,
							expectedUserId: owner.id,
							expectedHouseholdId: owner.householdId
						})
					});
					if (managedAuth && response.redirected) {
						handleSessionExpiryFailure(
							401,
							{ code: 'session_expired' },
							'Your organization session needs to be renewed.'
						);
						throw Object.assign(new Error('Your organization session needs to be renewed.'), {
							status: 401
						});
					}
					const data = await readResponseData(response);
					if (!response.ok) {
						handleSessionExpiryFailure(response.status, data);
						if (isIdentityMismatch(response.status, data?.code)) {
							handleIdentityMismatch(false);
						}
						throw Object.assign(new Error(data.error || 'Could not sync your kitchen.'), {
							status: response.status,
							...(typeof data?.code === 'string' ? { code: data.code } : {})
						});
					}
					return { state: data.state, etag: response.headers.get('etag') || '' };
				}
			})
		});
		kitchenPersistence = createKitchenPersistence({
			storage: browserLocalStorage,
			getState: (context) => getSanitizedKitchen(Boolean(context?.coalesced)),
			getUser: () => user,
			isManagedAuth: () => managedAuth,
			isGuestReady: () => guestPersistenceReady,
			isKitchenLoaded: () => kitchenLoaded && (!user || syncEditable),
			sync: kitchenSync,
			onGuestQuotaError: () => {
				notify(
					'Device storage is full. Export your kitchen before leaving.',
					() => {
						void exportKitchen();
					},
					'Export now'
				);
			},
			onAfterPersist: () => {
				pendingSyncEchoJson = null;
				unmodifiedSyncEchoJson = null;
				if (user) scheduleSyncRetry();
			},
			onCancelScheduled: () => {
				dirtySections.clear();
			}
		});
		const unbindLifecycle = kitchenPersistence.bindLifecycle(window, document);
		if (managedAuth) {
			kitchenPersistence.cancel();
			browserLocalStorage.removeItem('flavorithm-last-account');
			clearGuestData(browserLocalStorage);
			quarantineLegacyKitchen(browserLocalStorage);
			kitchen = createInitialState();
			markKitchenClean();
			showStarter = false;
		} else {
			const started = browserLocalStorage.getItem('flavorithm-started') === 'yes';
			try {
				// The legacy key could contain a signed-in household. Preserve it separately without loading it.
				quarantineLegacyKitchen(browserLocalStorage);
				const local = browserLocalStorage.getItem('flavorithm-guest-kitchen');
				if (local) {
					const sanitized = sanitizeKitchenState(JSON.parse(local));
					const loaded = started ? sanitized : backfillSampleData(sanitized);
					if (!themes.includes(loaded.preferences.theme)) loaded.preferences.theme = 'nosh';
					kitchenPersistence.cancel();
					replaceKitchen(loaded);
					markKitchenClean();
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
			void loadSettingsModules().then(async (loaded) => {
				if (loaded && modal === 'settings') {
					await tick();
					focusSettingsHeading('ai-connection-heading');
				}
			});
		}
		const resolvedReset = resolveInitialResetToken({
			urlResetToken: reset,
			managedAuth,
			sessionStorage: safeBrowserStorage('sessionStorage')
		});
		if (resolvedReset.resetToken) {
			resetToken = resolvedReset.resetToken;
			authMode = 'login';
			if (resolvedReset.openResetModal) modal = 'reset';
		}
		const resolvedImportClip = resolveInitialImportClip({
			searchParams: pageUrl.searchParams,
			sessionStorage: safeBrowserStorage('sessionStorage')
		});
		if (returnFromChatGPT || reset || verificationToken || resolvedImportClip.hadQueryParams) {
			pageUrl.searchParams.delete('chatgpt');
			pageUrl.searchParams.delete('reset');
			pageUrl.searchParams.delete('verify');
			for (const param of INCOMING_IMPORT_QUERY_PARAMS) {
				pageUrl.searchParams.delete(param);
			}
			window.history.replaceState({}, '', `${pageUrl.pathname}${pageUrl.search}${pageUrl.hash}`);
		}
		const resumePendingImportClipAfterHydration = (allowUrlClips: boolean) => {
			if (returnFromChatGPT || resolvedReset.openResetModal || householdLocked) return;
			const storage = safeBrowserStorage('sessionStorage');
			const pendingClip = readSessionImportClip(storage) ?? resolvedImportClip.clip;
			if (!pendingClip) return;
			if (!allowUrlClips && pendingClip.url) return;
			if (user || !managedAuth || !pendingClip.url) {
				clearSessionImportClip(storage);
			}
			applyIncomingImportClip(pendingClip, { autoCapture: true });
		};
		request('/api/auth?hydrate=1')
			.then(async (data) => {
				updateAuthMetadata(data);
				if (managedAuth) {
					clearPendingResetToken();
					kitchenPersistence?.cancel();
					browserLocalStorage.removeItem('flavorithm-last-account');
					clearGuestData(browserLocalStorage);
					quarantineLegacyKitchen(browserLocalStorage);
					kitchen = createInitialState();
					markKitchenClean();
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
					cancelAllAIWorkflows();
					clearClientModelCatalogCache();
					if (managedAuth) {
						user = null;
						syncStatusOwner();
						kitchenSync?.clearContext();
						browserLocalStorage.removeItem('flavorithm-last-account');
						clearManagedIdentity();
						renewManagedSession({ status: 401 });
					} else {
						kitchenPersistence?.flush({ allowBeforeGuestReady: true });
						const store = safeBrowserStorage('localStorage');
						const expiredUser = store ? restoreExpiredSessionAccount(store) : null;
						if (expiredUser) {
							user = expiredUser;
							syncStatusOwner(true);
							showStarter = false;
							kitchenLoaded = true;
							kitchenSync?.restore(expiredUser);
							markSessionExpired();
						} else {
							restoreGuestSession();
						}
					}
					syncing = false;
				} else {
					void clearCachedCoversExcept(readCoverUploadQueue(browserLocalStorage, nextUser).ids);
					if (!managedAuth) {
						kitchenPersistence?.flush({ allowBeforeGuestReady: true });
					}
					kitchenPersistence?.cancel();
					clearHouseholdViewState();
					kitchen = createNewUserState();
					markKitchenClean();
					user = nextUser;
					clearSessionExpired();
					syncStatusOwner(true);
					showStarter = false;
					kitchenSync?.prepare(nextUser);
					kitchenLoaded = true;
					saveLastAccount(nextUser);
					const owner = nextUser.id;
					const attempt = connectionAttempt;
					try {
						await runSignedInHydration({
							returnFromChatGPT,
							bundledState: data.state
								? { state: data.state, etag: data.etag ?? stateEtag }
								: undefined,
							fetchState: () => request('/api/state'),
							fetchConnections: () => request('/api/connections/chatgpt'),
							adoptState: (saved) => {
								adoptKitchen(saved.state || createNewUserState(), saved.etag);
								kitchenLoaded = true;
								showStarter = false;
								syncing = false;
							},
							openSettings: async () => {
								if (online && kitchenSync?.snapshot()) await retrySync();
								await openSettings(true);
							},
							onConnections: (result) => {
								if (attempt !== connectionAttempt || user?.id !== owner) return;
								chatGPT = normalizeChatGPTStatus(result);
								reconcileChatGPTPreferences(kitchen.preferences, chatGPT);
								accountCatalogCache.reconcile(owner, chatGPT.accounts);
								maybeNotifyHostAIDefault();
							},
							onConnectionsError: () => {
								if (attempt !== connectionAttempt || user?.id !== owner) return;
								notify('Your ChatGPT connection could not be checked. Open Settings to reconnect.');
							}
						});
						if (!returnFromChatGPT && online && hasPendingKitchenSync()) {
							await retrySync();
						}
						if (!returnFromChatGPT && attempt === connectionAttempt && user?.id === owner) {
							void loadModelCatalog();
							if (online && !sessionExpired && !unhydratedReadOnly) {
								void reconcileMissingCovers();
							}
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
				if (nextUser || (!managedAuth && !sessionExpired)) {
					resumePendingImportClipAfterHydration(true);
				}
			})
			.catch((error) => {
				if (managedAuth) {
					clearManagedIdentity();
					renewManagedSession(error);
				} else {
					const store = safeBrowserStorage('localStorage');
					const failureKind = classifyLocalStartupAuthFailure(error);
					const errorMessage = error instanceof Error ? error.message : '';
					if (user) {
						// A transient startup auth failure must not discard an already verified tab identity.
						// A confirmed 401 has already marked the session expired in request().
					} else if (failureKind === 'session_expired') {
						const expiredUser = store ? restoreExpiredSessionAccount(store) : null;
						if (expiredUser) {
							kitchenPersistence?.cancel();
							clearHouseholdViewState();
							kitchen = createNewUserState();
							markKitchenClean();
							user = expiredUser;
							syncStatusOwner(true);
							showStarter = false;
							kitchenLoaded = true;
							kitchenSync?.restore(expiredUser);
							if (online) kitchenSync?.failLoad(errorMessage);
							markSessionExpired(errorMessage || undefined, { preserveCoverQueue: true });
						} else {
							restoreGuestSession();
						}
					} else {
						const cachedUser = store ? readCachedAccount(store) : null;
						if (cachedUser) {
							void clearCachedCoversExcept(readCoverUploadQueue(store, cachedUser).ids);
							kitchenPersistence?.cancel();
							clearHouseholdViewState();
							kitchen = createNewUserState();
							markKitchenClean();
							user = cachedUser;
							syncStatusOwner(true);
							showStarter = false;
							kitchenLoaded = true;
							hydrateCoverQueueForUser(cachedUser);
							kitchenSync?.restore(cachedUser);
							if (online) kitchenSync?.failLoad(errorMessage);
						} else {
							restoreGuestSession();
						}
					}
				}
				syncing = false;
				if (managedAuth) {
					notify('Your organization session could not be confirmed. Reconnect to continue.');
				} else if (!sessionExpired) {
					notify('Working locally. Pending edits will retry when you reconnect.');
				}
				if (!managedAuth && !sessionExpired) {
					resumePendingImportClipAfterHydration(false);
				}
			})
			.finally(() => {
				guestPersistenceReady = true;
				kitchenPersistence?.onGuestReady();
			});
		if ('serviceWorker' in navigator)
			navigator.serviceWorker.register('/service-worker.js').catch(() => {
				/* Offline installation is retried on the next visit. */
			});
		const idleModalOrder = [
			'recipeDetail',
			'recipeImport',
			'butlerChat',
			'aiConnection',
			'voiceSettings',
			'recipeEditor',
			'butlerChatHelpers',
			'butlerCommands',
			'voiceCapture'
		] as const;
		const startIdleWarmup = () =>
			scheduleIdleWarmup(idleModalOrder, (key) => modalPreloader.load(key), {
				nav: typeof navigator !== 'undefined' ? navigator : undefined,
				requestIdle:
					typeof requestIdleCallback === 'function'
						? (cb, opts) => requestIdleCallback(cb, opts)
						: undefined,
				cancelIdle:
					typeof cancelIdleCallback === 'function' ? (id) => cancelIdleCallback(id) : undefined
			});
		let cancelIdleWarmup = startIdleWarmup();
		const install = (e: Event) => {
			e.preventDefault();
			deferredInstall = e;
		};
		const connectionChanged = () => {
			online = navigator.onLine;
			if (online) {
				cancelIdleWarmup();
				cancelIdleWarmup = startIdleWarmup();
				void reconnectKitchen();
			} else {
				cancelIdleWarmup();
			}
		};
		let activeDateKey = dateKey(new Date());
		let midnightTimer: ReturnType<typeof setTimeout> | undefined;
		const scheduleMidnightRefresh = () => {
			clearTimeout(midnightTimer);
			midnightTimer = setTimeout(() => {
				refreshCalendarDay();
			}, msUntilNextLocalMidnight(new Date()));
		};
		const refreshCalendarDay = () => {
			const nextDateKey = dateKey(new Date());
			if (nextDateKey !== activeDateKey) {
				activeDateKey = nextDateKey;
				calendarDayTick += 1;
			}
			scheduleMidnightRefresh();
		};
		const visibilityChanged = () => {
			if (!document.hidden) refreshCalendarDay();
		};
		scheduleMidnightRefresh();
		const mobileMedia =
			typeof window.matchMedia === 'function'
				? window.matchMedia('(max-width: 650px), (max-height: 500px) and (orientation: landscape)')
				: null;
		const syncMobileViewport = () => {
			mobileViewport = Boolean(mobileMedia?.matches);
			if (!mobileMedia?.matches && mobileNav) mobileNav = false;
		};
		syncMobileViewport();
		mobileMedia?.addEventListener('change', syncMobileViewport);
		const calendarMedia =
			typeof window.matchMedia === 'function'
				? window.matchMedia('(max-width: 650px), (max-height: 500px) and (orientation: landscape)')
				: null;
		const calendarMediaChanged = () => {
			mobileCalendar = Boolean(calendarMedia?.matches);
		};
		calendarMediaChanged();
		calendarMedia?.addEventListener('change', calendarMediaChanged);
		const releaseSyncLease = () => {
			kitchenSync?.releaseLease();
		};
		const refreshSyncLease = () => {
			if (document.visibilityState === 'visible') {
				kitchenSync?.refreshLease();
				syncClockNow = Date.now();
				void revalidateKitchen();
			}
		};
		const restoreSyncLease = () => {
			kitchenSync?.refreshLease();
			if (document.visibilityState === 'visible') {
				syncClockNow = Date.now();
				void revalidateKitchen();
			}
		};
		const focusSyncCheck = () => {
			refreshCalendarDay();
			if (document.visibilityState === 'visible') {
				syncClockNow = Date.now();
				void revalidateKitchen();
			}
		};
		const leaseRefreshTimer = window.setInterval(() => {
			const isVisible = document.visibilityState === 'visible';
			kitchenSync?.refreshLease({ reconcileDurable: isVisible });
			if (isVisible) {
				syncClockNow = Date.now();
				void revalidateKitchen();
			}
		}, 30_000);
		window.addEventListener('online', connectionChanged);
		window.addEventListener('offline', connectionChanged);
		window.addEventListener('beforeinstallprompt', install);
		const syncStorageChanged = (event: StorageEvent) => {
			kitchenSync?.invalidateStorageSnapshot(event.key);
		};
		window.addEventListener('storage', syncStorageChanged);
		window.addEventListener('focus', focusSyncCheck);
		document.addEventListener('visibilitychange', visibilityChanged);
		window.addEventListener('pagehide', releaseSyncLease);
		window.addEventListener('pageshow', restoreSyncLease);
		document.addEventListener('visibilitychange', refreshSyncLease);
		return () => {
			abortCoverRestore(false);
			unbindLifecycle();
			cancelIdleWarmup();
			mobileMedia?.removeEventListener('change', syncMobileViewport);
			calendarMedia?.removeEventListener('change', calendarMediaChanged);
			window.removeEventListener('beforeinstallprompt', install);
			window.removeEventListener('online', connectionChanged);
			window.removeEventListener('offline', connectionChanged);
			window.removeEventListener('storage', syncStorageChanged);
			window.removeEventListener('focus', focusSyncCheck);
			document.removeEventListener('visibilitychange', visibilityChanged);
			clearTimeout(midnightTimer);
			window.removeEventListener('pagehide', releaseSyncLease);
			window.removeEventListener('pageshow', restoreSyncLease);
			document.removeEventListener('visibilitychange', refreshSyncLease);
			clearTimeout(saveTimer);
			clearTimeout(cliRecoverCopyTimer);
			kitchenPersistence?.flush();
			kitchenPersistence?.cancel();
			clearInterval(leaseRefreshTimer);
			kitchenSync?.releaseLease();
			connectionPoll?.stop();
			connectionPopup?.close();
			cancelAllAIWorkflows();
			voiceController.destroy();
		};
	});
	function adoptKitchen(state: AppState, etag?: string | null) {
		const sanitized = sanitizeKitchenState(state);
		if (etag !== undefined) stateEtag = etag;
		syncTrackedScopesFromKitchen(sanitized);
		if (user && kitchenSync) {
			const snapshotUser = $state.snapshot(user);
			kitchenSync.initialize(snapshotUser, sanitized, etag || stateEtag || '');
			saveLastAccount(snapshotUser);
		} else {
			kitchenPersistence?.cancel();
			replaceKitchen(sanitized);
			markKitchenClean();
		}
		shoppingFilter = resolveShoppingFilter(sanitized.shopping, shoppingFilter);
		shoppingStoreFilter = resolveShoppingStoreFilter(sanitized.shopping, shoppingStoreFilter);
		shoppingSourceFilter = resolveShoppingSourceFilter(sanitized.shopping, shoppingSourceFilter);
	}
	async function retrySync(
		prefer?: 'local' | 'remote',
		expectedEtag?: string | null,
		options?: { skipCoverDrain?: boolean }
	) {
		kitchenPersistence?.flush();
		if (!online || !user || sessionExpired || !kitchenSync) return;
		const mismatchSeqBeforeSync = identityMismatchSeq;
		try {
			await kitchenSync.sync(prefer, prefer ? (expectedEtag ?? reviewedEtag) : undefined);
			if (
				!options?.skipCoverDrain &&
				identityMismatchSeq === mismatchSeqBeforeSync &&
				online &&
				user &&
				!sessionExpired &&
				!unhydratedReadOnly
			) {
				void reconcileMissingCovers();
			}
		} catch (e) {
			syncErrors = (e as Error).message;
			if (
				!handleSessionExpiryFailure(
					(e as { status?: number })?.status ?? 0,
					{ code: (e as { code?: unknown })?.code, error: (e as Error).message },
					(e as Error).message
				)
			)
				return;
		}
	}
	async function reconnectKitchen(options?: { skipCoverDrain?: boolean }) {
		const previousUserId = user?.id ?? null;
		const previousHouseholdId = user?.householdId ?? null;
		kitchenPersistence?.flush();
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
				hasPendingEdits: () => hasPendingKitchenSync(),
				fetchState: () => request('/api/state'),
				adoptState: (latest) => {
					adoptKitchen(latest.state || createNewUserState(), latest.etag);
					kitchenLoaded = true;
					showStarter = false;
				},
				retrySync: () =>
					retrySync(undefined, undefined, { skipCoverDrain: options?.skipCoverDrain })
			});
			if (user && (user.id !== previousUserId || user.householdId !== previousHouseholdId)) {
				abortCoverRestore(true);
				if (modal === 'delete' && user.id !== previousUserId) {
					modal = '';
					error = '';
				} else if (
					modal === 'household' ||
					modal === 'leave' ||
					modal === 'confirmJoin' ||
					modal === 'removeMember'
				) {
					modal = 'household';
					error = '';
					void refreshHousehold().catch(() => {});
				}
			}
			const identityChanged = Boolean(
				user && (user.id !== previousUserId || user.householdId !== previousHouseholdId)
			);
			if (
				(!options?.skipCoverDrain || identityChanged) &&
				user &&
				online &&
				!sessionExpired &&
				!unhydratedReadOnly
			) {
				void reconcileMissingCovers({ force: true });
			}
		} catch (e) {
			kitchenSync?.failLoad((e as Error).message);
			syncErrors = (e as Error).message;
			handleSessionExpiryFailure(
				(e as { status?: number })?.status ?? 0,
				{ code: (e as { code?: unknown })?.code, error: (e as Error).message },
				(e as Error).message
			);
		}
	}
	let hasActiveSyncDraft = $derived(
		Boolean(pantryDraft) ||
			Boolean(editingShoppingDraft || editingShoppingId) ||
			Boolean(shoppingText.trim()) ||
			Boolean(editingRecipe) ||
			hasUnsavedImportContent(importSession) ||
			Boolean(pendingNutrition || nutritionBusy) ||
			generatedBatch.candidates.length > 0 ||
			generateBusy ||
			stagedScanItems.length > 0 ||
			Boolean(stagedScanFile || scanBusy) ||
			voiceBusy ||
			modal === 'pantry' ||
			modal === 'import' ||
			modal === 'plan' ||
			modal === 'pickRecipe' ||
			modal === 'editMeal' ||
			modal === 'cookMeal' ||
			modal === 'onboarding' ||
			modal === 'generate' ||
			(modal === 'settings' &&
				(profileDirty ||
					Boolean(profileCurrentPassword) ||
					Boolean(currentPassword || newPassword || confirmNewPassword) ||
					aiSettingsTouched ||
					voiceSettingsTouched ||
					Boolean(apiKey.trim()) ||
					Boolean(pendingBackupReplace) ||
					backupBusy)) ||
			((modal === 'household' || modal === 'confirmJoin') && Boolean(joinCode.trim())) ||
			(modal === 'delete' && Boolean(deletePassword))
	);
	$effect(() => {
		if (!ready || !user || hasActiveSyncDraft) return;
		untrack(() => {
			kitchenSync?.flushDeferredRevalidation();
		});
	});
	async function revalidateKitchen(options?: { force?: boolean }) {
		const force = Boolean(options?.force);
		if (!force) {
			if (
				!online ||
				(typeof navigator !== 'undefined' && !navigator.onLine) ||
				typeof document === 'undefined' ||
				document.visibilityState !== 'visible' ||
				!user ||
				!kitchenSync ||
				!syncReady
			) {
				return;
			}
		} else if (!online || !user || !kitchenSync) {
			return;
		}
		kitchenPersistence?.flush();
		if (force) revalidatingSync = true;
		try {
			await kitchenSync.revalidate({ force });
			if (online && user && !sessionExpired && !unhydratedReadOnly) {
				void reconcileMissingCovers({ force });
			}
		} catch (e) {
			const status = (e as { status?: number })?.status;
			if (status === 409) {
				void reconnectKitchen();
				return;
			}
			if (force) {
				syncErrors = (e as Error).message;
			}
			if (managedAuth && status === 401) {
				clearManagedIdentity();
				renewManagedSession(e);
			}
		} finally {
			if (force) revalidatingSync = false;
		}
	}
	async function syncKitchenNow() {
		const hadInlineDraft = Boolean(pantryDraft || editingShoppingId);
		if (pantryDraft && !(await savePantryEdit(false))) return;
		if (editingShoppingId) {
			commitShoppingDraft(kitchen.shopping, editingShoppingId, editingShoppingDraft);
			clearEditingShoppingState();
		}
		clearTimeout(saveTimer);
		if (hadInlineDraft) {
			kitchenPersistence?.persist();
		} else {
			kitchenPersistence?.flush();
		}
		if (!online || !user || !kitchenSync) return;
		if (!syncReady) {
			revalidatingSync = true;
			try {
				await reconnectKitchen();
			} finally {
				revalidatingSync = false;
			}
			return;
		}
		kitchenSync.flushDeferredRevalidation();
		await revalidateKitchen({ force: true });
		if (user && online && !sessionExpired && !unhydratedReadOnly) {
			void reconcileMissingCovers({ force: true });
		}
	}
	function exportPendingChanges() {
		kitchenPersistence?.flush();
		void exportKitchen();
	}
	function discardRecovery() {
		if (!requireActiveHouseholdSession()) return;
		if (!user || !kitchenSync) return;
		const ownerUser = $state.snapshot(user) as User;
		const ownerKey = statusOwner;
		const entries = kitchenSync.detachedRecovery(ownerUser).map((entry) => structuredClone(entry));
		clearDetachedRecoveryUndo();
		kitchenSync.discardDetachedRecovery(undefined, ownerUser);
		syncDetachedRecoveryState(ownerUser);
		if (!entries.length) {
			notify('Previous household recovery data discarded.');
			return;
		}
		const undoId = ++detachedRecoveryUndoSeq;
		notify('Previous household recovery data discarded.', () => {
			const snapshot = pendingDetachedRecoveryUndo;
			clearDetachedRecoveryUndo();
			if (
				!snapshot ||
				snapshot.id !== undoId ||
				!kitchenSync ||
				!user ||
				user.id !== snapshot.userId ||
				user.householdId !== snapshot.householdId ||
				statusOwner !== snapshot.owner
			) {
				return;
			}
			const restored = kitchenSync.restoreDetachedRecovery(snapshot.entries, user);
			syncDetachedRecoveryState(user);
			if (restored.length > 0) {
				notify('Previous household recovery data restored.');
			}
		});
		const currentToastId = statusStore.state.toast?.id ?? null;
		if (currentToastId !== null) {
			pendingDetachedRecoveryUndo = {
				id: undoId,
				userId: ownerUser.id,
				householdId: ownerUser.householdId,
				owner: ownerKey,
				toastId: currentToastId,
				entries
			};
		}
	}
	function scheduleAutoSyncIfReady() {
		scheduleSyncRetry();
	}
	function cancelUnsyncedExit() {
		pendingUnsyncedExit = null;
		joinDiscardConfirmed = false;
		error = '';
		scheduleAutoSyncIfReady();
	}
	function isUnsyncedChangesError(value: unknown): boolean {
		return Boolean(
			value &&
			typeof value === 'object' &&
			(value as { code?: unknown }).code === 'unsynced_changes'
		);
	}
	async function flushKitchen(options?: { allowUnsynced?: boolean }) {
		commitInlineEdits();
		clearTimeout(saveTimer);
		kitchenPersistence?.flush();
		await writeChain;
		if (user && kitchenSync) {
			const expectedUser = $state.snapshot(user) as User;
			const mismatchBefore = identityMismatchSeq;
			const sanitized = sanitizeKitchenState(kitchen);
			const sanitizedJson = JSON.stringify(sanitized);
			const isSyncEcho =
				(pendingSyncEchoJson !== null && sanitizedJson === pendingSyncEchoJson) ||
				(unmodifiedSyncEchoJson !== null && sanitizedJson === unmodifiedSyncEchoJson);
			pendingSyncEchoJson = null;
			if (!isSyncEcho) unmodifiedSyncEchoJson = null;
			kitchenSync.stage(sanitized, isSyncEcho ? { echo: true } : undefined);
			if (online) await kitchenSync.sync();
			if (
				identityMismatchSeq !== mismatchBefore ||
				!user ||
				user.id !== expectedUser.id ||
				user.householdId !== expectedUser.householdId
			) {
				if (identityMismatchSeq !== mismatchBefore) {
					notify('Your household changed in another tab. Checking for updates.');
				}
				throw Object.assign(new Error(IDENTITY_MISMATCH_MESSAGE), {
					status: 409,
					code: IDENTITY_MISMATCH_CODE
				});
			}
			if (
				hasPendingKitchenSync() &&
				!options?.allowUnsynced &&
				!kitchenSync.hasMatchingBackup?.()
			) {
				throw Object.assign(
					new Error(
						'Sync or back up your pending kitchen changes before switching accounts or households.'
					),
					{ code: 'unsynced_changes' }
				);
			}
		}
	}

	function freshKitchen() {
		if (!requireActiveHouseholdSession()) return;
		runSampleCleanupWorkflow({
			commitInlineEdits: () => {
				commitInlineEdits();
				clearEditingShoppingState();
			},
			getKitchen: () => kitchen,
			setKitchen: (next) => {
				replaceKitchen(next);
			},
			onCleaned: () => {
				pantryDraft = null;
				resetPantryFilters();
				shoppingFilter = resolveShoppingFilter(kitchen.shopping, shoppingFilter);
				shoppingStoreFilter = resolveShoppingStoreFilter(kitchen.shopping, shoppingStoreFilter);
				shoppingSourceFilter = resolveShoppingSourceFilter(kitchen.shopping, shoppingSourceFilter);
			},
			onUndoRestore: (restored) => {
				pantryDraft = null;
				clearEditingShoppingState();
				replaceKitchen(restored);
				shoppingFilter = resolveShoppingFilter(restored.shopping, shoppingFilter);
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
		if (page === 'planner' && id !== 'planner') {
			recordCalendarScroll();
		}
		const hadInlineDraft = Boolean(pantryDraft || editingShoppingId);
		commitInlineEdits();
		if (hadInlineDraft && !pantryDraft) {
			kitchenPersistence?.persist();
		}
		page = id;
		detailReturnDialog = '';
		mobileNav = false;
		if ((id === 'discover' || id === 'saved') && recipes.length === 0) {
			announceRecipeFilter(false);
		} else if (id === 'pantry' && visiblePantry.length === 0) {
			announcePantryFilter();
		}
		void revalidateKitchen();
	}
	function normalizeStagedScanItem(item: StagedPantryItem) {
		normalizeStagedScanDraft(item);
	}
	function removeStagedScanItem(id: string) {
		stagedScanItems = stagedScanItems.filter((item) => item.id !== id);
	}
	async function addIngredients(event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		if (
			scanBusy ||
			voiceBlocking ||
			busy ||
			(voiceBusy && !pantryInput.trim() && !stagedScanFile && !stagedScanItems.length)
		) {
			return;
		}
		if (voiceBusy) voiceController.stopForInteraction();
		if (stagedScanFile && (stagedScanUntried || (!pantryInput.trim() && !stagedScanItems.length))) {
			await scanPantryPhoto(stagedScanFile);
			return;
		}
		const boundedInput = pantryInput.slice(0, 20_000);
		const hasManualInput = Boolean(pantryInput.trim());
		const validatesBatchExpires = stagedScanItems.length === 0 || hasManualInput;
		const trimmedBatchExpires = validatesBatchExpires ? pantryExpires.trim() : '';
		const batchExpires = normalizePantryExpiryDate(trimmedBatchExpires);
		const { items: parsedManual, rejectedCount: rejectedManual } =
			parseIngredientBatch(boundedInput);
		const hasInvalidStagedScanItem = stagedScanItems.some((item) => {
			const rowError = validateStagedScanItem(item);
			return Boolean(rowError.name || rowError.quantity || validateStagedScanExpiry(item.expires));
		});
		const hasInvalidManualInput =
			(stagedScanItems.length === 0 || hasManualInput) &&
			(!parsedManual.length || Boolean(validatePantryInput(boundedInput)));
		if (
			(trimmedBatchExpires && !batchExpires) ||
			hasInvalidStagedScanItem ||
			hasInvalidManualInput
		) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		const manualAdditions = parsedManual.map((item) => ({
			...item,
			...(batchExpires ? { expires: batchExpires } : {})
		}));
		const scannedRaw = stagedScanItems.map((item) => {
			const expires = normalizePantryExpiryDate(item.expires);
			return {
				name: item.name.trim().slice(0, 200),
				quantity:
					item.quantity === null ||
					item.quantity === undefined ||
					(typeof item.quantity === 'string' && item.quantity.trim() === '')
						? Number.NaN
						: Number(item.quantity),
				unit: item.unit.trim().slice(0, 40) || 'each',
				category: item.category.trim().slice(0, 100) || 'Pantry',
				...(expires ? { expires } : {})
			};
		});
		const validScanned = scannedRaw.filter(
			(item) => item.name && Number.isFinite(item.quantity) && item.quantity >= 0.000001
		);
		const rejectedInput = rejectedManual + Math.max(0, scannedRaw.length - validScanned.length);
		commitInlineEdits();
		const { accepted, skippedCapacity } = gatePantryIntake(
			kitchen.pantry,
			[...validScanned, ...manualAdditions],
			{ fallbackUnit: 'each' }
		);
		if (!accepted.length) {
			notify(
				skippedCapacity > 0 && rejectedInput === 0
					? 'Your pantry can hold up to 1,000 ingredients.'
					: 'Enter at least one valid ingredient.'
			);
			return;
		}
		const previousPantryExpires = batchExpires;
		const previousStagedScanItems = JSON.parse(
			JSON.stringify(stagedScanItems)
		) as StagedPantryItem[];
		const previousStagedScanFile = stagedScanFile;
		const savedOwner = statusOwner;
		const additions = accepted.map((item) => ({
			name: item.name,
			quantity: item.quantity,
			unit: item.unit,
			category: item.category.trim().slice(0, 100) || 'Pantry',
			...(item.expires ? { expires: item.expires } : {})
		}));
		const acceptedCount = additions.length;
		const suffix =
			skippedCapacity > 0
				? ' (1,000-ingredient limit reached)'
				: rejectedInput > 0
					? ` (${rejectedInput} invalid ${rejectedInput === 1 ? 'entry' : 'entries'} skipped)`
					: '';
		applyPantryShoppingMutation({
			mutate: (previous) => {
				const updated = addPantryItems(previous, additions, currentCalendarNow());
				return {
					pantry: updated.pantry,
					shopping: updated.shopping,
					message: `${acceptedCount} ingredient${acceptedCount === 1 ? '' : 's'} added to your pantry${suffix}.`
				};
			},
			refreshScopes: true,
			afterApply: () => {
				pantryInput = '';
				pantryExpires = '';
				stagedScanItems = [];
				stagedScanFile = null;
				stagedScanUntried = false;
				scanReviewOwner = '';
				openModal('');
			},
			afterUndo: () => {
				if (statusOwner !== savedOwner) return;
				const restoredManual = !pantryInput.trim() && Boolean(boundedInput.trim());
				const restoredStaged = !stagedScanItems.length && previousStagedScanItems.length > 0;
				if (restoredManual) pantryInput = boundedInput;
				if (!pantryExpires.trim()) pantryExpires = previousPantryExpires;
				if (restoredStaged) stagedScanItems = previousStagedScanItems;
				if (previousStagedScanFile && !stagedScanFile) {
					stagedScanFile = previousStagedScanFile;
					stagedScanUntried = false;
				}
				if (restoredStaged || restoredManual) {
					if (
						shouldOpenPantryOnScanSuccess({
							modal,
							hasOverlay: Boolean(selected || editingRecipe || butlerOpen),
							hasUndoToast: false
						})
					) {
						scanReviewOwner = '';
						openModal('pantry');
					} else {
						scanReviewOwner = savedOwner;
					}
				}
			},
			staleMessage: 'Your pantry changed again. Review the current quantities before editing.'
		});
	}

	async function authenticate(eventOrConfirm?: SubmitEvent | { confirmInviteReplace?: boolean }) {
		if (
			eventOrConfirm &&
			typeof eventOrConfirm === 'object' &&
			'preventDefault' in eventOrConfirm
		) {
			eventOrConfirm.preventDefault();
		}
		if (busy) return;
		if (managedAuth) {
			openAuthentication();
			return;
		}
		const confirmInviteReplace = Boolean(
			eventOrConfirm &&
			typeof eventOrConfirm === 'object' &&
			!('preventDefault' in eventOrConfirm) &&
			eventOrConfirm.confirmInviteReplace
		);
		error = '';
		authErrorStatus = null;
		const nameErr = authMode === 'register' ? validateRegistrationName(name) : '';
		const emailErr = validateEmail(email, authMode === 'register' ? 'register' : 'login');
		const passErr = validatePassword(password, authMode === 'register' ? 'register' : 'login');
		const inviteErr =
			authMode === 'register' && authInviteCode.trim().length > 100
				? 'Invite codes must be 100 characters or fewer.'
				: '';
		if (nameErr || emailErr || passErr || inviteErr) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		const hadShoppingEdit = Boolean(editingShoppingId);
		const hadPantryDraft = Boolean(pantryDraft);
		commitInlineEdits();
		clearTimeout(saveTimer);
		const committedInlineEdit = hadShoppingEdit || (hadPantryDraft && !pantryDraft);
		if (!user && !managedAuth && committedInlineEdit) {
			kitchenPersistence?.persist();
		}
		kitchenPersistence?.flush({ allowBeforeGuestReady: !managedAuth });
		const trimmedInviteCode = authMode === 'register' ? authInviteCode.trim() : '';
		const currentGuestBackupSnapshot = !user
			? JSON.stringify(sanitizeKitchenState($state.snapshot(kitchen) as AppState))
			: null;
		const hasMatchingGuestBackup = Boolean(
			currentGuestBackupSnapshot && guestBackedUpJson === currentGuestBackupSnapshot
		);
		if (
			!user &&
			authMode === 'register' &&
			trimmedInviteCode &&
			!confirmInviteReplace &&
			!hasMatchingGuestBackup &&
			hasGuestKitchenEdits(kitchen, currentCalendarNow())
		) {
			pendingInviteSignupConfirm = true;
			return;
		}
		pendingInviteSignupConfirm = false;
		busy = true;
		let resumeAfterAuth = false;
		try {
			syncing = true;
			const guestKitchenOnExpiry =
				sessionExpired && authMode === 'register'
					? restoreGuestKitchen(localStorage).kitchen
					: null;
			const previousUser = user ? ($state.snapshot(user) as User) : null;
			const previousOwner = statusOwner;
			const {
				user: authenticatedUser,
				guestKitchen,
				stateLoaded
			} = await runLocalAuthenticateWorkflow({
				authMode,
				inviteCode: trimmedInviteCode || undefined,
				getKitchen: () => guestKitchenOnExpiry ?? kitchen,
				authenticateRequest: () =>
					request('/api/auth', {
						action: authMode,
						name,
						email,
						password,
						...(trimmedInviteCode ? { inviteCode: trimmedInviteCode } : {})
					}),
				onAuthenticated: (nextUser, initialKitchen, newAccountBaseline) => {
					kitchenPersistence?.cancel();
					const preserveGuestStaging = Boolean(
						authMode === 'register' && !trimmedInviteCode && (!previousUser || guestKitchenOnExpiry)
					);
					const retainedCoverIds = preserveGuestStaging
						? collectReferencedCoverIds(initialKitchen)
						: readCoverUploadQueue(safeBrowserStorage('localStorage'), nextUser).ids;
					if (
						previousUser &&
						(previousUser.id !== nextUser.id || previousUser.householdId !== nextUser.householdId)
					) {
						clearCoverUploadQueueForUser(previousUser);
					}
					abortCoverRestore(true, { clearCache: retainedCoverIds.length === 0 });
					void clearCachedCoversExcept(retainedCoverIds);
					const nextOwner = `${nextUser.id}:${nextUser.householdId}`;
					if (previousOwner !== nextOwner && pendingAIContinuation?.kind !== 'scan' && scanBusy) {
						cancelScan(true);
					}
					if (previousOwner !== nextOwner) {
						cancelGenerate(true);
						cancelNutrition(true);
					}
					if (
						(scanReviewOwner && scanReviewOwner !== nextOwner) ||
						(previousUser && previousOwner !== nextOwner)
					) {
						if (previousUser && previousOwner !== nextOwner) {
							cancelScan(true);
							pendingAIContinuation = null;
						}
						scanReviewOwner = '';
						pantryInput = '';
						pantryExpires = '';
						stagedScanItems = [];
					}
					hostFallbackForcedPersonal = false;
					generateWorkflow.cancel();
					nutritionWorkflow.cancel();
					searchWorkflow.cancel();
					password = '';
					authInviteCode = '';
					pendingInviteSignupConfirm = false;
					guestBackedUpJson = null;
					showStarter = false;
					clearHouseholdViewState();
					if (nextUser.householdName) {
						householdName = nextUser.householdName;
						householdNameDraft = nextUser.householdName;
					}
					stateEtag = null;
					syncTrackedScopesFromKitchen(initialKitchen);
					kitchen = initialKitchen;
					markKitchenClean();
					user = nextUser;
					clearSessionExpired();
					syncEditable = false;
					const voiceTransition = voiceController.syncUser(nextUser);
					if (voiceTransition.switchedAccount || voiceTransition.switchedHousehold) {
						pantryInput = '';
						pantryExpires = '';
						importSession = emptyImportSession();
						shoppingText = '';
						if (previousUser || resumeDialog !== 'household') {
							resumeDialog = '';
						}
					}
					syncStatusOwner(true);
					kitchenSync?.prepare(nextUser, newAccountBaseline ? { newAccountBaseline } : undefined);
					kitchenLoaded = true;
					saveLastAccount(nextUser);
				},
				stageGuestKitchen: (cleanedGuest) => {
					kitchenPersistence?.cancel();
					syncTrackedScopesFromKitchen(cleanedGuest);
					kitchen = cleanedGuest;
					markKitchenClean();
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
				hasPendingSnapshot: () => hasPendingKitchenSync(),
				syncKitchen: async () => {
					await kitchenSync?.sync();
				},
				isOnline: () => online,
				retrySync: () => retrySync(),
				failStateLoad: (message) => {
					kitchenSync?.failLoad(message);
				}
			});
			syncing = false;
			if (stateLoaded) {
				if (authMode === 'register' && guestKitchen && !trimmedInviteCode) {
					const promotedCoverIds = collectReferencedCoverIds(guestKitchen);
					if (promotedCoverIds.length > 0) {
						void getCachedCovers(promotedCoverIds).then((cached) => {
							const ids = Object.keys(cached);
							if (
								ids.length > 0 &&
								user?.id === authenticatedUser.id &&
								user?.householdId === authenticatedUser.householdId
							) {
								const storage = safeBrowserStorage('localStorage');
								const updatedQueue = enqueueCoverUploadIds(storage, authenticatedUser, ids);
								applyCoverQueueState(updatedQueue);
								void uploadStagedCovers(updatedQueue.ids, cached);
							}
						});
					}
				}
				if (
					online &&
					(typeof navigator === 'undefined' || navigator.onLine) &&
					user?.id === authenticatedUser.id &&
					user?.householdId === authenticatedUser.householdId &&
					!(authMode === 'register' && guestKitchen && !trimmedInviteCode)
				) {
					void reconcileMissingCovers({ force: authMode === 'register' });
				}
				await refreshConnections().catch(() =>
					notify('Your ChatGPT connection could not be checked. Open Settings to reconnect.')
				);
				void loadModelCatalog();
			} else {
				void clearCachedCoversExcept(
					readCoverUploadQueue(safeBrowserStorage('localStorage'), authenticatedUser).ids
				);
			}
			const nextStep = resolvePostSetupAction(pendingAIContinuation, isAIReady());
			const voiceNextStep = resolveVoicePostAuth(pendingVoiceContinuation);
			clearSessionImportClip(safeBrowserStorage('sessionStorage'));
			if (nextStep === 'settings') {
				await openSettings(true);
			} else if (nextStep === 'resume') {
				resumeAfterAuth = true;
			} else if (voiceNextStep.action === 'settings') {
				pendingVoiceContinuation = voiceNextStep.continuation;
				resumeDialog = '';
				await openSettings('voice');
			} else if (voiceNextStep.action === 'surface') {
				pendingVoiceContinuation = voiceNextStep.continuation;
				resumeDialog = '';
				restoreVoiceSurface(voiceNextStep.surface);
			} else if (resumeDialog) {
				const target = resumeDialog;
				resumeDialog = '';
				if (target === 'import' && hasResumableImportUrl(importSession)) {
					openImport(undefined, { autoCapture: true });
				} else {
					openModal(target);
				}
				if (target === 'household') {
					await runHouseholdMutation(refreshHousehold);
				}
			} else {
				openModal('');
			}
			const syncedCleanly =
				stateLoaded && !(guestKitchen && (syncErrors || hasPendingKitchenSync()));
			const firstName = authenticatedUser.name.split(' ')[0] || 'chef';
			notify(
				syncedCleanly
					? `Welcome to your kitchen, ${firstName}.`
					: 'Account ready. Kitchen sync failed—your items are saved on this device.'
			);
		} catch (e) {
			error = (e as Error).message;
			authErrorStatus = (e as { status?: number }).status ?? null;
			await tick();
			if (!focusFirstInvalid(dialogFormEl)) {
				dialogFormEl
					?.querySelector<HTMLElement>('#auth-form-error')
					?.focus({ preventScroll: true });
			}
		} finally {
			busy = false;
			syncing = false;
		}
		if (resumeAfterAuth) {
			await restoreAIContinuation();
		}
	}
	function clearSignedInBrowserState() {
		restoreGuestSession();
		confirmingInviteId = '';
		stagedScanFile = null;
		stagedScanItems = [];
		pendingVoiceContinuation = null;
		lastSyncCheckedAt = null;
		revalidatingSync = false;
	}
	async function logout(eventOrOptions?: Event | { discardUnsynced?: boolean }) {
		cancelAllAIWorkflows();
		if (managedAuth) {
			if (!providerLogoutUrl) return;
			try {
				await flushKitchen();
			} catch (e) {
				if (
					isIdentityMismatch(
						(e as { status?: number })?.status ?? 0,
						(e as { code?: unknown })?.code
					)
				) {
					return;
				}
				notify('Signing out. The latest edits may still be syncing.');
			}
			clearSessionImportClip(safeBrowserStorage('sessionStorage'));
			clearManagedIdentity();
			window.location.assign(providerLogoutUrl);
			return;
		}
		const discardUnsynced = Boolean(
			eventOrOptions &&
			typeof eventOrOptions === 'object' &&
			'discardUnsynced' in eventOrOptions &&
			eventOrOptions.discardUnsynced
		);
		const departingUser = user ? ($state.snapshot(user) as User) : null;
		try {
			syncing = true;
			clearTimeout(saveTimer);
			if (sessionExpired) {
				const preservedPending = Boolean(!discardUnsynced && hasPendingKitchenSync());
				if (discardUnsynced && departingUser) {
					kitchenSync?.discardPending?.(departingUser);
				}
				if (online) await request('/api/auth', { action: 'logout' }).catch(() => {});
				clearSessionImportClip(safeBrowserStorage('sessionStorage'));
				restoreGuestSession();
				openModal('');
				notify(
					discardUnsynced
						? 'Signed out. Unsynced changes were discarded.'
						: preservedPending
							? 'Signed out. Pending edits stay saved on this device for your account.'
							: 'Signed out. Your household is safely saved.'
				);
				return;
			}
			await flushKitchen({ allowUnsynced: discardUnsynced });
			const hadBackedUpPending = Boolean(!discardUnsynced && hasPendingKitchenSync());
			let loggedOutOnServer = false;
			if (online) {
				try {
					await request('/api/auth', { action: 'logout' });
					loggedOutOnServer = true;
				} catch (logoutError) {
					if (!isConnectivityLogoutError(logoutError)) throw logoutError;
				}
			}
			if (!loggedOutOnServer) {
				error = discardUnsynced
					? 'Reconnect to finish signing out. Unsynced changes have been kept.'
					: hadBackedUpPending
						? 'Backup saved. Reconnect to finish signing out; you remain signed in until the server confirms.'
						: 'Reconnect to finish signing out; you remain signed in until the server confirms.';
				openModal('settings');
				scheduleAutoSyncIfReady();
				return;
			}
			if (departingUser && user && user.id !== departingUser.id) {
				return;
			}
			if (discardUnsynced && departingUser) {
				kitchenSync?.discardPending?.(departingUser);
			}
			clearSessionImportClip(safeBrowserStorage('sessionStorage'));
			restoreGuestSession();
			openModal('');
			notify(
				discardUnsynced
					? 'Signed out. Unsynced changes were discarded.'
					: hadBackedUpPending
						? 'Signed out on this device.'
						: 'Signed out. Your household is safely saved.'
			);
		} catch (e) {
			syncing = false;
			if (isUnsyncedChangesError(e)) {
				pendingUnsyncedExit = { kind: 'logout' };
				error = '';
				mobileNav = false;
				if (modal !== 'settings') openModal('settings');
				scheduleAutoSyncIfReady();
				return;
			}
			if (
				isIdentityMismatch((e as { status?: number })?.status ?? 0, (e as { code?: unknown })?.code)
			) {
				pendingUnsyncedExit = null;
				return;
			}
			scheduleAutoSyncIfReady();
			notify((e as Error).message);
		} finally {
			syncing = false;
		}
	}

	function clearPendingAIState() {
		cancelGenerate(true);
		cancelNutrition(true);
		abortStagedScanPreview();
		pendingAIContinuation = null;
		hostFallbackForcedPersonal = false;
		generateDraftReady = false;
		stagedScanFile = null;
		stagedScanUntried = false;
		stagedScanItems = [];
		scanReviewOwner = '';
		if (imageInput) imageInput.value = '';
	}
	type ResetChatGPTConnectionOptions = {
		advanceAttempt?: boolean;
		clearActive?: boolean;
		stopPoll?: boolean;
		closePopup?: boolean;
	};
	function resetChatGPTConnectionAttempt(options: ResetChatGPTConnectionOptions = {}) {
		if (options.advanceAttempt) connectionAttempt++;
		if (options.clearActive) connectionActive = false;
		if (options.stopPoll) {
			connectionPoll?.stop();
			connectionPoll = undefined;
		}
		if (options.closePopup) {
			connectionPopup?.close();
			connectionPopup = null;
		}
		connectionBusy = false;
		chatGPTAuthorizationUrl = '';
		chatGPTDevice = null;
	}
	async function cancelPendingChatGPTDevice(loginId: string | undefined, owner?: string) {
		if (!loginId || !user || (owner !== undefined && user.id !== owner)) return;
		try {
			await request('/api/connections/chatgpt', { action: 'cancel', loginId });
		} catch {
			/* Session expiry also prevents pending authorization from saving credentials. */
		}
	}
	function clearClientModelCatalogCache() {
		accountCatalogCache.clear();
		providers = [];
		accountModels = [];
		catalogVersion++;
		catalogPromise = null;
		catalogLoading = false;
		catalogError = '';
		publicCatalogPromise = null;
	}
	function clearAIConnectionState() {
		resetChatGPTConnectionAttempt({
			advanceAttempt: true,
			clearActive: true,
			stopPoll: true,
			closePopup: true
		});
		generateWorkflow.cancel();
		nutritionWorkflow.cancel();
		searchWorkflow.cancel();
		apiKey = '';
		clearClientModelCatalogCache();
		chatGPT = { configured: false, mode: 'unavailable', accounts: [] };
	}
	function normalizeChatGPTStatus(value: unknown): typeof chatGPT {
		const record = value && typeof value === 'object' ? (value as Partial<typeof chatGPT>) : {};
		return {
			...record,
			configured: Boolean(record.configured),
			mode: typeof record.mode === 'string' ? record.mode : 'unavailable',
			accounts: Array.isArray(record.accounts) ? record.accounts : []
		};
	}
	async function loadModelCatalog(connectionsTask?: Promise<void>, force = false) {
		connectionsTask?.catch(() => {});
		if (!user) return;
		const owner = user.id;
		if (force) publicCatalogPromise = null;
		const skipPublicCatalog = !force && providers.length > 0;
		const resolveAccountSnapshot = (accountId: string | null) =>
			accountId ? chatGPT.accounts.find((candidate) => candidate.id === accountId) : undefined;
		const initialAccountId = entitledChatGPTAccountId(
			kitchen.preferences,
			chatGPT.accounts,
			chatGPT.host
		);
		const initialAccount = resolveAccountSnapshot(initialAccountId);
		const initialCachedModels =
			!force && initialAccountId
				? accountCatalogCache.peek(owner, initialAccountId, initialAccount?.updatedAt)
				: null;
		if (initialCachedModels && accountModels.length === 0) {
			accountModels = initialCachedModels;
		}
		const version = ++catalogVersion;
		catalogLoading =
			!skipPublicCatalog ||
			Boolean(initialAccountId && !initialCachedModels) ||
			Boolean(connectionsTask && kitchen.preferences.provider === 'chatgpt' && !initialAccountId);
		catalogError = '';
		const fetchAccountModels = (accountId: string, refresh = force) => {
			const account = resolveAccountSnapshot(accountId);
			if (refresh || !accountCatalogCache.has(owner, accountId, account?.updatedAt)) {
				if (version === catalogVersion && user?.id === owner) {
					catalogLoading = true;
				}
			}
			return accountCatalogCache.fetch({
				userId: owner,
				accountId,
				updatedAt: account?.updatedAt,
				force: refresh,
				request: () =>
					request(
						`/api/models?connection=chatgpt&accountId=${encodeURIComponent(accountId)}${refresh ? '&refresh=1' : ''}`
					)
			});
		};
		const run = runConcurrentModelCatalog({
			connectionsTask,
			skipPublicCatalog,
			isCurrent: () => version === catalogVersion && user?.id === owner,
			getEntitledAccountId: () =>
				entitledChatGPTAccountId(kitchen.preferences, chatGPT.accounts, chatGPT.host),
			getEntitledAccountKey: () =>
				entitledChatGPTAccountKey(owner, kitchen.preferences, chatGPT.accounts, chatGPT.host),
			fetchPublicCatalog: () => {
				if (force) return request('/api/models', undefined, 'GET', undefined, 'no-cache');
				publicCatalogPromise ??= request('/api/models').finally(() => {
					publicCatalogPromise = null;
				});
				return publicCatalogPromise;
			},
			fetchAccountCatalog: (accountId) => fetchAccountModels(accountId, force),
			onResult: async ({ catalog, account, queriedAccountId }) => {
				if (catalog.status === 'fulfilled') {
					if (catalog.value) {
						providers = Array.isArray(catalog.value.providers) ? catalog.value.providers : [];
					}
				} else {
					providers = [];
					catalogError =
						(catalog.reason as Error)?.message || 'The provider catalog could not be loaded.';
				}
				if (account.status === 'fulfilled')
					accountModels = Array.isArray(account.value?.providers?.[0]?.models)
						? account.value.providers[0].models
						: [];
				else {
					accountModels = [];
					const code = (account.reason as { code?: string })?.code;
					if (
						code === 'chatgpt_reauth_required' ||
						code === 'provider_auth' ||
						code === 'host_ai_unavailable'
					) {
						if (queriedAccountId) accountCatalogCache.evictAccount(owner, queriedAccountId);
						await refreshConnections().catch(() => {});
						if (version !== catalogVersion || user?.id !== owner) return;
						const fallbackAccountId = entitledChatGPTAccountId(
							kitchen.preferences,
							chatGPT.accounts,
							chatGPT.host
						);
						if (fallbackAccountId && fallbackAccountId !== queriedAccountId) {
							try {
								const fallback = await fetchAccountModels(fallbackAccountId, force);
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
	function maybeNotifyHostAIDefault() {
		if (
			!user ||
			!consumeHostAIDefaultNotice({
				userId: user.id,
				storage: typeof localStorage === 'undefined' ? null : localStorage,
				preferences: kitchen.preferences,
				chatGPT
			})
		) {
			return;
		}
		notify(
			'Shared host AI is now active by default. Your saved personal AI settings are preserved.',
			() => {
				void openSettings('ai');
			},
			'Settings'
		);
	}
	async function refreshConnections() {
		if (!user) return;
		const owner = user.id;
		const attempt = connectionAttempt;
		const result = await request('/api/connections/chatgpt');
		if (attempt !== connectionAttempt || user?.id !== owner) return;
		chatGPT = normalizeChatGPTStatus(result);
		reconcileChatGPTPreferences(kitchen.preferences, chatGPT);
		accountCatalogCache.reconcile(owner, chatGPT.accounts);
		maybeNotifyHostAIDefault();
	}
	async function refreshAISettings() {
		if (!requireActiveHouseholdSession()) return;
		error = '';
		try {
			await loadModelCatalog(refreshConnections(), true);
		} catch (e) {
			error = (e as Error).message;
		}
	}
	async function openSettings(
		focusTarget: boolean | 'ai' | 'voice' = false,
		trigger: HTMLElement | null = activeFocusedElement()
	) {
		mobileNav = false;
		if (modal === 'import') autoStartImport = false;
		if (!focusTarget && !isVoiceDialog(modal) && modal !== 'settings') {
			resumeDialog = '';
			pendingAIContinuation = null;
		}
		settingsFocusTarget = focusTarget;
		aiSettingsTouched = false;
		voiceSettingsTouched = false;
		snapshotSettingsInitialState();
		lastSettingsModal = 'settings';
		parentModal = '';
		openModal('settings', trigger);
		settingsSubmitted = false;
		error = '';
		resetBackupImportDialogState(false);
		resetAccountForms(user);
		if (sessionExpired) {
			try {
				await refreshAuth();
				resetAccountForms(user);
			} catch (e) {
				error = (e as Error).message;
			}
			return;
		}
		const settingsReady = loadSettingsModules();
		const headingId =
			focusTarget === true || focusTarget === 'ai'
				? 'ai-connection-heading'
				: focusTarget === 'voice'
					? 'voice-settings-heading'
					: '';
		const initialAccountKey = user ? `${user.id}:${user.name}:${user.email}` : '';
		await runOpenSettingsWorkflow({
			initialUserId: user?.id ?? null,
			getCurrentUserId: () => user?.id ?? null,
			refreshAuth: async () => {
				const result = await refreshAuth();
				const nextAccountKey = user ? `${user.id}:${user.name}:${user.email}` : '';
				if (!accountFormsDirty || nextAccountKey !== initialAccountKey) {
					resetAccountForms(user);
				}
				return result;
			},
			revalidateState: async () => {
				await revalidateKitchen();
				if (modal === 'settings' && !aiSettingsTouched) {
					settingsInitialAI = {
						provider: kitchen.preferences.provider,
						model: kitchen.preferences.model,
						chatgptAccountId: kitchen.preferences.chatgptAccountId
					};
				}
			},
			loadConnectionsAndCatalog: async () => {
				await loadModelCatalog(refreshConnections());
				if (modal === 'settings' && !aiSettingsTouched) {
					settingsInitialAI = {
						provider: kitchen.preferences.provider,
						model: kitchen.preferences.model,
						chatgptAccountId: kitchen.preferences.chatgptAccountId
					};
				}
			},
			onReadyToFocus: headingId
				? async () => {
						if (modal !== 'settings') return;
						await tick();
						if (modal === 'settings') focusSettingsHeading(headingId);
						await settingsReady;
						await tick();
						if (modal === 'settings') focusSettingsHeading(headingId);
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
		if (modal === 'settings') aiSettingsTouched = true;
		if (providerId === kitchen.preferences.provider) return;
		const currentDevice = chatGPTDevice;
		if (providerId && providerId !== kitchen.preferences.provider) {
			apiKey = '';
			kitchen.preferences.provider = providerId;
		}
		resetChatGPTConnectionAttempt({
			advanceAttempt: true,
			clearActive: true,
			stopPoll: true,
			closePopup: true
		});
		void cancelPendingChatGPTDevice(currentDevice?.loginId);
		kitchen.preferences.model = '';
		kitchen.preferences.reasoning = undefined;
		accountModels = [];
		error = '';
		try {
			await loadModelCatalog(providerId === 'chatgpt' ? refreshConnections() : undefined);
		} catch (e) {
			error = (e as Error).message;
		}
	}
	async function connectChatGPT(accountId?: string, reconsent = false) {
		if (!user) {
			openAuthentication();
			return;
		}
		if (modal === 'settings') aiSettingsTouched = true;
		const currentDevice = chatGPTDevice;
		resetChatGPTConnectionAttempt({
			advanceAttempt: true,
			stopPoll: true,
			closePopup: true
		});
		const attempt = connectionAttempt;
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
			accountCatalogCache.evictAccount(owner, reconnectedAccountId);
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
		void cancelPendingChatGPTDevice(currentDevice?.loginId, owner);
		connectionActive = true;
		connectionBusy = true;
		error = '';
		const popup =
			chatGPT.mode === 'device'
				? null
				: window.open('about:blank', 'flavorithm-chatgpt-connect', 'popup,width=620,height=780');
		connectionPopup = popup;
		const isCurrentInSettings = () =>
			attempt === connectionAttempt && user?.id === owner && modal === 'settings';
		function startChatGPTPoll<T>(config: {
			intervalMs: number;
			expiresAt: number;
			timeoutMessage: string;
			closePopupOnStop?: boolean;
			shouldRetryError?: (error: unknown, expired: boolean) => boolean;
			requestPoll: () => Promise<T>;
			onPollResult: (value: T, stop: () => void) => Promise<boolean>;
		}) {
			return startConnectionPoll({
				intervalMs: config.intervalMs,
				expiresAt: config.expiresAt,
				attempt,
				getAttempt: () => connectionAttempt,
				owner,
				getOwner: () => user?.id,
				isOpen: () => modal === 'settings',
				poll: async ({ expired, stop }) => {
					try {
						const pollValue = await config.requestPoll();
						if (!isCurrentInSettings()) {
							stop();
							return false;
						}
						if (await config.onPollResult(pollValue, stop)) {
							return false;
						}
						if (expired) {
							stop();
							resetChatGPTConnectionAttempt({
								clearActive: true,
								closePopup: config.closePopupOnStop
							});
							error = config.timeoutMessage;
							return false;
						}
					} catch (e) {
						if (!isCurrentInSettings()) {
							stop();
							return false;
						}
						if (config.shouldRetryError?.(e, expired)) return;
						stop();
						resetChatGPTConnectionAttempt({
							clearActive: true,
							closePopup: config.closePopupOnStop
						});
						error = (e as Error).message;
						return false;
					}
				}
			});
		}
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
				if (result?.kind === 'device') {
					void cancelPendingChatGPTDevice(result.loginId, owner);
				}
				return;
			}
			if (result.kind === 'device') {
				chatGPTDevice = result;
				connectionPoll = startChatGPTPoll({
					intervalMs: result.interval * 1000,
					expiresAt: result.expiresAt,
					timeoutMessage: 'ChatGPT authorization expired. Start again.',
					// Keep the original login alive through brief deployment/network outages.
					shouldRetryError: (e, expired) => {
						const status = (e as { status?: number }).status;
						return Boolean(
							chatGPTDevice &&
							!expired &&
							Date.now() < result.expiresAt &&
							(status === undefined || status === 429 || status >= 500)
						);
					},
					requestPoll: () =>
						request('/api/connections/chatgpt', {
							action: 'poll',
							loginId: result.loginId
						}),
					onPollResult: async (connected, stop) => {
						if (!connected.connected) return false;
						stop();
						resetChatGPTConnectionAttempt({ clearActive: true });
						await refreshConnections();
						if (attempt !== connectionAttempt || user?.id !== owner) return true;
						if (!(await applyConnectedPreferences(connected.accountId))) return true;
						notify(
							kitchen.preferences.model
								? 'ChatGPT reconnected.'
								: 'ChatGPT connected. Choose a model.'
						);
						return true;
					}
				});
				return;
			}

			chatGPTAuthorizationUrl = result.authorizationUrl;
			if (connectionPopup) connectionPopup.location.href = result.authorizationUrl;
			const expiresAt =
				typeof result.expiresAt === 'number' ? result.expiresAt : Date.now() + CHATGPT_OAUTH_TTL_MS;
			connectionPoll = startChatGPTPoll({
				intervalMs: CHATGPT_OAUTH_POLL_INTERVAL_MS,
				expiresAt,
				timeoutMessage: 'The connection window timed out. Try connecting again.',
				closePopupOnStop: true,
				requestPoll: () => refreshConnections(),
				onPollResult: async (_value, stop) => {
					const connectionChanged = JSON.stringify(chatGPT.accounts) !== previous;
					if (!connectionChanged && !connectionPopup?.closed) return false;
					stop();
					resetChatGPTConnectionAttempt({ clearActive: true });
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
						if (!(await applyConnectedPreferences(account.id))) return true;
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
					return true;
				}
			});
		} catch (e) {
			popup?.close();
			if (connectionPopup === popup) connectionPopup = null;
			if (!isCurrentInSettings()) return;
			resetChatGPTConnectionAttempt({ clearActive: true });
			error = (e as Error).message;
		}
	}
	async function cancelChatGPTDevice() {
		const current = chatGPTDevice;
		resetChatGPTConnectionAttempt({
			advanceAttempt: true,
			clearActive: true,
			stopPoll: true,
			closePopup: true
		});
		await cancelPendingChatGPTDevice(current?.loginId);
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
			accountCatalogCache.clear();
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
			resetChatGPTConnectionAttempt();
		}
	}
	function hasPersonalAIReady() {
		return hasAIConnection({
			user: user ?? ({ id: 'personal-check', name: '', email: '', householdId: '' } as User),
			preferences: kitchen.preferences,
			apiKey,
			activeChatGPTAccount,
			usingHostAI: false,
			modelReasoning: activeModelReasoning,
			hasInvalidSettings: aiBudgetInvalid
		});
	}
	function isAIReady() {
		return hasAIConnection({
			user,
			preferences: kitchen.preferences,
			apiKey,
			activeChatGPTAccount,
			usingHostAI,
			modelReasoning: activeModelReasoning,
			hasInvalidSettings: aiBudgetInvalid
		});
	}
	function hasInvalidSettingsFields(): boolean {
		if (
			!usingHostAI &&
			kitchen.preferences.reasoning?.enabled !== false &&
			(aiBudgetInvalid ||
				Boolean(
					kitchen.preferences.reasoning?.budgetTokens !== undefined &&
					validateThinkingBudget(kitchen.preferences.reasoning.budgetTokens, activeModelReasoning, {
						enabled: kitchen.preferences.reasoning.enabled
					})
				))
		) {
			return true;
		}
		if (!user) return false;
		const voiceSpec = voiceProviders.find((item) => item.id === voice.provider);
		if (voiceSpec && 'models' in voiceSpec) {
			if (
				(voiceSetupRequired || Boolean(voice.apiKey.trim())) &&
				!(voiceSpec.models as readonly string[]).includes(voice.model)
			) {
				return true;
			}
			if (voiceSetupRequired && !voice.apiKey.trim()) {
				return true;
			}
		}
		if (usingHostAI) return false;
		const subscription = kitchen.preferences.provider === 'chatgpt';
		const catalogOutage =
			!subscription &&
			!providers.length &&
			!catalogLoading &&
			Boolean(kitchen.preferences.provider);
		const providerOmitted =
			!subscription &&
			providers.length > 0 &&
			Boolean(kitchen.preferences.provider) &&
			!connectionModel.provider;
		if (
			!subscription &&
			(aiSetupRequired || Boolean(apiKey.trim())) &&
			((connectionModel.provider && !connectionModel.provider.supported) || providerOmitted)
		) {
			return true;
		}
		if (!subscription && (connectionModel.provider?.supported || catalogOutage)) {
			if (aiSetupRequired && !apiKey.trim()) return true;
			if ((aiSetupRequired || Boolean(apiKey.trim())) && !kitchen.preferences.model.trim()) {
				return true;
			}
		}
		if (
			subscription &&
			activeChatGPTAccount?.connected &&
			activeChatGPTAccount.planEnabled &&
			connectionModel.models.length > 0 &&
			!kitchen.preferences.model.trim()
		) {
			return true;
		}
		if ((pendingAIContinuation || aiSetupRequired) && !isAIReady()) {
			return true;
		}
		return false;
	}
	async function promptSettingsDiscard(intent: 'confirm' | 'dismiss') {
		pendingSettingsDiscard = intent;
		await tick();
		settingsDiscardBannerEl?.focus();
	}
	async function keepEditingAccountForms() {
		pendingSettingsDiscard = null;
		await tick();
		if (!user || managedAuth) return;
		const firstDirtyId =
			profileName.trim() !== user.name
				? 'profile-name'
				: profileEmailChanged
					? 'profile-email'
					: profileCurrentPassword
						? 'profile-current-password'
						: currentPassword
							? 'change-current-password'
							: newPassword
								? 'change-new-password'
								: confirmNewPassword
									? 'change-confirm-password'
									: '';
		if (!firstDirtyId) return;
		const root =
			dialogEl ??
			settingsHeadingEl?.closest<HTMLElement>('.flavor-dialog') ??
			(typeof document !== 'undefined' ? document : null);
		const control =
			root?.querySelector<HTMLElement>(`#${firstDirtyId}`) ??
			(typeof document !== 'undefined' ? document.getElementById(firstDirtyId) : null);
		control?.focus();
	}
	function discardSettingsAccountEdits() {
		const intent = pendingSettingsDiscard ?? 'dismiss';
		pendingSettingsDiscard = null;
		resetAccountForms(user);
		if (intent === 'confirm') {
			void confirmSettings();
		} else {
			closeDialog();
		}
	}
	async function confirmSettings() {
		if (hasInvalidSettingsFields()) {
			settingsSubmitted = true;
			await tick();
			focusFirstInvalid(dialogEl ?? settingsHeadingEl?.closest<HTMLElement>('.flavor-dialog'));
			return;
		}
		if (accountFormsDirty) {
			await promptSettingsDiscard('confirm');
			return;
		}
		settingsSubmitted = false;
		finishSettings();
	}
	function recordAIContinuation(continuation: PendingAIContinuation) {
		if (modal === 'auth' || modal === 'settings') {
			resumeDialog = '';
			pendingAIContinuation = continuation;
			return true;
		}
		return false;
	}
	async function restoreAIContinuation() {
		const continuation = pendingAIContinuation;
		pendingAIContinuation = null;
		hostFallbackForcedPersonal = false;
		if (!continuation) {
			openModal('');
			return;
		}
		switch (continuation.kind) {
			case 'import':
				openModal('import');
				break;
			case 'generate':
				prompt = continuation.prompt;
				openGenerate(continuation.guestFilters);
				break;
			case 'butler': {
				const recipe = continuation.recipeId
					? (recipesById.get(continuation.recipeId) ?? null)
					: null;
				if (recipe) {
					pinnedButlerRecipeId = recipe.id;
					resumeSelectedMealId = continuation.mealId ?? null;
					resumeSelectedServings = continuation.servings;
					pinnedButlerBaseServings = continuation.baseServings ?? recipe.servings;
					pinnedButlerFromMeal = Boolean(continuation.fromMeal);
					resumeSelectedDetailTab = continuation.tab ?? 'recipe';
				} else {
					detailReturnFocus = null;
					clearPinnedButlerRecipe();
				}
				selectedMealId = null;
				selectedMealServings = undefined;
				selectedDetailTab = 'recipe';
				selectedId = null;
				openModal('');
				reopenBasil(continuation.prompt);
				break;
			}
			case 'scan':
				openModal('pantry');
				if (stagedScanFile && isAIReady()) {
					await scanPantryPhoto(stagedScanFile, true);
				}
				break;
			case 'nutrition': {
				const recipe = kitchen.recipes.find((item) => item.id === continuation.recipeId) ?? null;
				selectedMealId =
					recipe &&
					continuation.mealId &&
					kitchen.meals.some((m) => m.id === continuation.mealId && m.recipeId === recipe.id)
						? continuation.mealId
						: null;
				selectedMealServings = recipe ? continuation.servings : undefined;
				selectedDetailTab = recipe ? 'nutrition' : 'recipe';
				if (!recipe) detailReturnFocus = null;
				selectedId = recipe?.id ?? null;
				openModal('');
				break;
			}
			case 'search':
				searchQuery = continuation.query;
				error = '';
				openModal('search');
				void Promise.resolve().then(() => {
					if (modal === 'search' && user) void internetSearch();
				});
				break;
		}
	}
	function dismissAIContinuation() {
		const continuation = pendingAIContinuation;
		pendingAIContinuation = null;
		if (!continuation) {
			openModal('');
			return;
		}
		switch (continuation.kind) {
			case 'import':
				openModal('import');
				break;
			case 'generate':
				prompt = continuation.prompt;
				resetGenerateDraft();
				openModal('');
				break;
			case 'butler': {
				const recipe = continuation.recipeId
					? (recipesById.get(continuation.recipeId) ?? null)
					: null;
				clearPinnedButlerRecipe();
				selectedMealId =
					recipe &&
					continuation.mealId &&
					kitchen.meals.some((m) => m.id === continuation.mealId && m.recipeId === recipe.id)
						? continuation.mealId
						: null;
				selectedMealServings = recipe
					? resolveRestoredButlerServings(
							recipe,
							continuation.servings,
							continuation.baseServings,
							Boolean(continuation.fromMeal)
						)
					: undefined;
				selectedDetailTab = recipe ? (continuation.tab ?? 'recipe') : 'recipe';
				if (!recipe) detailReturnFocus = null;
				selectedId = recipe?.id ?? null;
				openModal('');
				break;
			}
			case 'scan':
				openModal(
					resolveDismissedScanModal(Boolean(stagedScanFile), continuation.returnToPantryModal)
				);
				break;
			case 'nutrition': {
				const recipe = kitchen.recipes.find((item) => item.id === continuation.recipeId) ?? null;
				selectedMealId =
					recipe &&
					continuation.mealId &&
					kitchen.meals.some((m) => m.id === continuation.mealId && m.recipeId === recipe.id)
						? continuation.mealId
						: null;
				selectedMealServings = recipe ? continuation.servings : undefined;
				selectedDetailTab = recipe ? 'nutrition' : 'recipe';
				if (!recipe) detailReturnFocus = null;
				selectedId = recipe?.id ?? null;
				openModal('');
				break;
			}
			case 'search':
				searchQuery = continuation.query;
				error = '';
				openModal('search');
				break;
		}
	}
	function completePostSetupSurface() {
		const returnModal = parentModal;
		parentModal = '';
		const next = resolvePostSetupAction(pendingAIContinuation, isAIReady());
		if (next === 'settings') void openSettings(true);
		else if (next === 'resume') void restoreAIContinuation();
		else {
			const voiceClosed = resolveClosedVoiceContinuation(modal, pendingVoiceContinuation);
			pendingVoiceContinuation = voiceClosed.continuation;
			if (voiceClosed.handled) {
				openModal(voiceClosed.modal);
				if (voiceClosed.navigateShopping && page !== 'shopping') navigate('shopping');
			} else {
				openModal(returnModal);
			}
		}
	}
	async function redirectAfterHostAIFallback(
		err: unknown,
		continuation?: PendingAIContinuation
	): Promise<never> {
		const message =
			err instanceof Error && err.message
				? err.message
				: 'Host AI is currently unavailable. Connect a personal model in Settings.';
		if (!user?.id) {
			throw err;
		}
		const openedForUser = user.id;
		if (chatGPT.host && !kitchen.preferences.usePersonalAI) {
			kitchen.preferences.usePersonalAI = true;
			hostFallbackForcedPersonal = true;
		}
		if (continuation) {
			resumeDialog = '';
			pendingAIContinuation = continuation;
		}
		await openSettings(true);
		if (
			user?.id === openedForUser &&
			modal === 'settings' &&
			hostFallbackForcedPersonal &&
			chatGPT.host &&
			!kitchen.preferences.usePersonalAI &&
			!hasPersonalAIReady()
		) {
			kitchen.preferences.usePersonalAI = true;
			await loadModelCatalog().catch(() => {});
		}
		error = '';
		if (user?.id === openedForUser && modal === 'settings') {
			notify(message);
		}
		throw new AISetupRedirectError('settings', message);
	}
	async function needAI(continuation?: PendingAIContinuation, isActive?: () => boolean) {
		const trigger = activeFocusedElement();
		if (!user) {
			const previousModal = modal;
			openAuthentication(trigger);
			if (modal === 'auth') {
				if (continuation) {
					resumeDialog = '';
					pendingAIContinuation = continuation;
				} else if (previousModal === 'pantry' || previousModal === 'import') {
					resumeDialog = previousModal;
				}
			}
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
			if ((isActive && !isActive()) || !user) return false;
			if (usingHostAI) return true;
		}
		const isPlan = kitchen.preferences.provider === 'chatgpt';
		if (!hasPersonalAIReady()) {
			if (isActive && !isActive()) return false;
			if (continuation) {
				resumeDialog = '';
				pendingAIContinuation = continuation;
			} else if (modal === 'pantry' || modal === 'import') {
				resumeDialog = modal;
			}
			void openSettings(true, trigger);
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
	async function ai(
		action: string,
		extra: Record<string, unknown> = {},
		signal?: AbortSignal,
		continuation?: PendingAIContinuation,
		generateDraftOverrides?: {
			maxTime: CookingTimeOption;
			diet: DietValue;
			allergies: string;
		}
	) {
		commitInlineEdits();
		const isSearch = action === 'search';
		const useHost = !isSearch && Boolean(chatGPT.host && !kitchen.preferences.usePersonalAI);
		const buildPayload = (hostMode: boolean) => {
			const effectivePreferences = generateDraftOverrides
				? mergeGeneratePreferences(kitchen.preferences, generateDraftOverrides)
				: {
						...kitchen.preferences,
						diet: normalizeDiet(kitchen.preferences.diet)
					};
			const generateContext =
				action === 'generate'
					? normalizeGenerateContext(
							{
								pantry: kitchen.pantry,
								preferences: effectivePreferences,
								recipes: kitchen.recipes
							},
							prompt,
							priorityPantryIds
						)
					: undefined;
			return buildAIPayload(action, {
				preferences: effectivePreferences,
				apiKey,
				selectedModel: hostMode ? undefined : connectionModel.selectedModel,
				hostModel: hostMode && chatGPT.host ? chatGPT.host.model : undefined,
				usePersonalAI: !hostMode,
				prompt: generateContext?.prompt,
				extra: generateContext
					? {
							pantry: generateContext.pantry,
							preferences: generateContext.preferences,
							recipes: generateContext.recipes,
							...extra
						}
					: extra
			});
		};
		try {
			return await request('/api/ai', buildPayload(useHost), 'POST', signal);
		} catch (err) {
			if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') throw err;
			const code = (err as { code?: string })?.code;
			if (useHost && isHostAIFallbackError(err)) {
				await refreshConnections().catch(() => {});
				if (signal?.aborted) throw err;
				if (hasPersonalAIReady()) {
					return await request('/api/ai', buildPayload(false), 'POST', signal);
				}
				return await redirectAfterHostAIFallback(err, continuation);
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
	let butlerChat = $state<ButlerChatType>();
	let butlerOpen = $state(false);
	let butlerActivated = $state(false);
	let butlerFallbackLauncher = $state<HTMLButtonElement>();
	function openBasil() {
		butlerActivated = true;
		butlerOpen = true;
		void loadModal('butlerChat');
	}
	function reopenBasil(draft?: string) {
		butlerActivated = true;
		if (butlerChat) {
			void butlerChat.reopen(draft);
		} else {
			butlerOpen = true;
			void loadModal('butlerChat').then(async () => {
				await tick();
				if (butlerOpen) await butlerChat?.reopen(draft);
			});
		}
	}
	function closeBasilFallback(options?: { restoreRecipe?: boolean }) {
		butlerOpen = false;
		if (!ButlerChatComponent) butlerActivated = false;
		if (options?.restoreRecipe !== false) {
			restorePinnedButlerRecipe();
		}
	}
	let voiceOverlay = $derived(
		Boolean(butlerOpen || editingRecipe || (!modal && (selected || mobileNav)))
	);
	$effect(() => {
		voiceController.syncView({
			modal,
			page,
			overlay: voiceOverlay,
			reviewingDraft: isReviewingImportDraft(importSession)
		});
	});
	let cookingSteps = $state<Record<string, number[]>>({});
	let cookingSessions = $state<Record<string, ActiveCookingSession>>({});
	let selectedDetailNutritionMode = $state<NutritionMode>('serving');
	let selectedDetailScrollTop = $state<number>(0);
	let selectedDetailResumeFocusTarget = $state<ResumeFocusTarget>(null);
	let selectedDetailHasCustomServings = $state<boolean>(false);
	let focusCookedRecipeRating = $state(false);
	$effect.pre(() => {
		if (!selected) focusCookedRecipeRating = false;
	});
	function ownerSessionPrefix() {
		return `${user?.id ?? 'guest'}:${user?.householdId ?? ''}:`;
	}
	function sessionKeyForRecipe(recipeId: string) {
		return `${ownerSessionPrefix()}${recipeId}`;
	}
	function setCookingSessionEntry(key: string, session: ActiveCookingSession) {
		cookingSessions = { ...cookingSessions, [key]: session };
	}
	function removeCookingSessionEntry(key: string) {
		if (!(key in cookingSessions)) return;
		const next = { ...cookingSessions };
		delete next[key];
		cookingSessions = next;
	}
	function clearCookingSession(recipeId: string) {
		const key = sessionKeyForRecipe(recipeId);
		removeCookingSessionEntry(key);
		delete cookingSteps[key];
	}
	function snapshotCurrentCookingSession(
		resumeFocusTarget: ResumeFocusTarget = null,
		explicitServings?: number
	) {
		const current = selected;
		if (!current) return;
		const key = sessionKeyForRecipe(current.id);
		const existing = cookingSessions[key];
		const snap = recipeDetail?.getSessionSnapshot?.();
		const completedSteps = [
			...(snap?.completedSteps ?? existing?.completedSteps ?? cookingSteps[key] ?? [])
		].filter((step) => Number.isInteger(step) && step >= 0 && step < current.steps.length);
		const baselineServings = selectedMeal?.servings ?? current.servings;
		const customServings =
			snap !== undefined
				? snap.customServings
				: explicitServings !== undefined && explicitServings !== baselineServings
					? explicitServings
					: selectedDetailHasCustomServings
						? (selectedMealServings ?? existing?.customServings)
						: existing?.customServings;
		const nutritionMode = snap?.nutritionMode ?? selectedDetailNutritionMode;
		const tab = snap?.tab ?? selectedDetailTab;
		const scrollTop = snap?.scrollTop ?? selectedDetailScrollTop;
		const nextSession: ActiveCookingSession = {
			recipeId: current.id,
			completedSteps,
			...(customServings !== undefined ? { customServings } : {}),
			nutritionMode,
			tab,
			scrollTop,
			resumeFocusTarget,
			mealId: selectedMealId,
			updatedAt: Date.now()
		};
		if (
			isCookingSessionActive(nextSession) ||
			resumeFocusTarget === 'ask-basil' ||
			scrollTop > 0 ||
			nutritionMode !== 'serving' ||
			tab !== 'recipe'
		) {
			setCookingSessionEntry(key, nextSession);
			const prevSteps = cookingSteps[key];
			const stepsChanged =
				!prevSteps ||
				prevSteps.length !== completedSteps.length ||
				prevSteps.some((step, idx) => step !== completedSteps[idx]);
			if (stepsChanged) {
				cookingSteps[key] = [...completedSteps];
			}
		} else {
			removeCookingSessionEntry(key);
		}
	}
	let activeCookingBarSession = $derived.by(() => {
		if (selected || householdLocked) return null;
		return pickLatestActiveCookingSession(
			cookingSessions,
			ownerSessionPrefix(),
			recipesById,
			kitchen.meals
		);
	});
	function resumeCookingSession(match: ActiveCookingBarMatch) {
		if (!requireActiveHouseholdSession()) return;
		const boundMeal = findCookingSessionMeal(kitchen.meals, match.session.mealId, match.recipe.id);
		openRecipeDetail(
			match.recipe.id,
			match.session.customServings,
			match.session.tab,
			boundMeal?.id ?? null,
			{
				restoreSession: true,
				resumeFocusTarget: null
			}
		);
	}
	function dismissCookingSession(match: ActiveCookingBarMatch) {
		const previousSession = cloneCookingSession(cookingSessions[match.key]);
		const previousSteps = cookingSteps[match.key] ? [...cookingSteps[match.key]] : undefined;
		removeCookingSessionEntry(match.key);
		delete cookingSteps[match.key];
		if (!previousSession && !previousSteps) return;
		const recipeId = match.recipe.id;
		const recipeLabel = match.recipe.title.trim() || 'recipe';
		notify(`Dismissed cooking session for ${recipeLabel}.`, () => {
			if (
				sessionKeyForRecipe(recipeId) !== match.key ||
				!recipesById.has(recipeId) ||
				selectedId === recipeId ||
				cookingSessions[match.key] !== undefined ||
				cookingSteps[match.key] !== undefined
			) {
				return;
			}
			if (previousSession) {
				setCookingSessionEntry(match.key, cloneCookingSession(previousSession)!);
			}
			if (previousSteps) {
				cookingSteps[match.key] = [...previousSteps];
			} else {
				delete cookingSteps[match.key];
			}
		});
	}
	function reconcileCookingSessionSteps(
		recipeId: string,
		previousSteps: readonly string[],
		nextSteps: readonly string[]
	) {
		const key = sessionKeyForRecipe(recipeId);
		const existingSession = cookingSessions[key];
		const currentSteps = existingSession?.completedSteps ?? cookingSteps[key];
		if (!existingSession && (!currentSteps || currentSteps.length === 0)) return;
		const remapped = reconcileCompletedSteps(previousSteps, nextSteps, currentSteps ?? []);
		if (cookingSteps[key] !== undefined || remapped.length > 0) {
			cookingSteps[key] = remapped;
		}
		if (existingSession) {
			const updatedSession: ActiveCookingSession = {
				...existingSession,
				completedSteps: remapped
			};
			if (
				isCookingSessionActive(updatedSession) ||
				selectedId === recipeId ||
				pinnedButlerRecipeId === recipeId
			) {
				setCookingSessionEntry(key, updatedSession);
			} else {
				removeCookingSessionEntry(key);
			}
		}
	}
	function openCookedRecipe(recipe: Recipe, servings: number, focusRating: boolean) {
		if (!requireActiveHouseholdSession()) return;
		openRecipeDetail(recipe.id, servings);
		focusCookedRecipeRating = focusRating;
	}
	let selectedMealId = $state<string | null>(null);
	let selectedMealServings = $state<number | undefined>();
	let pinnedButlerRecipeId = $state<string | undefined>();
	let resumeSelectedMealId = $state<string | null>(null);
	let resumeSelectedServings = $state<number | undefined>();
	let pinnedButlerBaseServings = $state<number | undefined>();
	let pinnedButlerFromMeal = $state(false);
	let resumeSelectedDetailTab = $state<'recipe' | 'nutrition'>('recipe');
	let selectedMeal = $derived.by(() => {
		if (!selected || !selectedMealId) return null;
		const meal = kitchen.meals.find((item) => item.id === selectedMealId);
		if (!meal || meal.recipeId !== selected.id) return null;
		return meal;
	});
	let selectedMealDetail = $derived.by(() => {
		if (!selected || !selectedMeal) return null;
		const cookedDate = selectedMeal.completedAt
			? formatCompletedDate(selectedMeal.completedAt, cookedBadgeFormatter, '')
			: '';
		const reopenable = canReopenMeal(selectedMeal);
		const note = selectedMeal.note?.trim() || undefined;
		return {
			label: formatScheduledMealContext(
				selectedMeal.date,
				selectedMeal.slot,
				selectedMeal.servings,
				dateKey(currentCalendarNow())
			),
			note,
			cookedLabel: selectedMeal.completedAt
				? cookedDate
					? `Cooked ${cookedDate}`
					: 'Cooked'
				: undefined,
			canReopen: reopenable,
			reopenLabel: reopenable
				? prefixSafeLabel(
						'Reopen',
						normalizeLabelPart(selected.title) || 'Untitled recipe',
						`${selectedMeal.slot} ${selectedMeal.date}`
					)
				: undefined
		};
	});
	let activeButlerRecipe = $derived(
		pinnedButlerRecipeId ? (recipesById.get(pinnedButlerRecipeId) ?? null) : null
	);
	let activeButlerMeal = $derived.by(() => {
		if (!activeButlerRecipe || !resumeSelectedMealId) return null;
		const meal = kitchen.meals.find((item) => item.id === resumeSelectedMealId);
		if (!meal || meal.recipeId !== activeButlerRecipe.id) return null;
		return meal;
	});
	let activeButlerMealSummary = $derived.by(() => {
		if (!activeButlerMeal) return undefined;
		const scheduled = formatScheduledMealContext(
			activeButlerMeal.date,
			activeButlerMeal.slot,
			undefined,
			dateKey(currentCalendarNow())
		);
		if (!activeButlerMeal.completedAt) return scheduled;
		const cookedDate = formatCompletedDate(activeButlerMeal.completedAt, cookedBadgeFormatter, '');
		return `${scheduled} · ${cookedDate ? `Cooked ${cookedDate}` : 'Cooked'}`;
	});
	function clearPinnedButlerRecipe() {
		pinnedButlerRecipeId = undefined;
		resumeSelectedMealId = null;
		resumeSelectedServings = undefined;
		pinnedButlerBaseServings = undefined;
		pinnedButlerFromMeal = false;
		resumeSelectedDetailTab = 'recipe';
	}
	function resolveRestoredButlerServings(
		recipe: Recipe,
		targetServings: number | undefined,
		baseServings: number | undefined,
		fromMeal: boolean
	) {
		if (
			!fromMeal &&
			baseServings !== undefined &&
			targetServings === baseServings &&
			recipe.servings !== baseServings
		) {
			return undefined;
		}
		return targetServings;
	}
	function askBasilFromRecipe(recipe: Recipe, servings: number) {
		cancelNutrition(true);
		detailReturnDialog = '';
		snapshotCurrentCookingSession('ask-basil', servings);
		pinnedButlerRecipeId = recipe.id;
		resumeSelectedMealId = selectedMealId;
		resumeSelectedServings = servings;
		pinnedButlerBaseServings = recipe.servings;
		pinnedButlerFromMeal = selectedMealServings !== undefined;
		resumeSelectedDetailTab = selectedDetailTab;
		selectedMealId = null;
		selectedMealServings = undefined;
		selectedDetailHasCustomServings = false;
		selectedDetailNutritionMode = 'serving';
		selectedDetailScrollTop = 0;
		selectedDetailResumeFocusTarget = null;
		selectedDetailTab = 'recipe';
		selectedId = null;
		reopenBasil();
	}
	type PinnedButlerSnapshot = {
		recipeId: string | undefined;
		mealId: string | null;
		servings: number | undefined;
		baseServings: number | undefined;
		fromMeal: boolean;
		tab: 'recipe' | 'nutrition';
	};
	function takePinnedButlerSnapshot(): PinnedButlerSnapshot {
		const snapshot: PinnedButlerSnapshot = {
			recipeId: pinnedButlerRecipeId,
			mealId: resumeSelectedMealId,
			servings: resumeSelectedServings,
			baseServings: pinnedButlerBaseServings,
			fromMeal: pinnedButlerFromMeal,
			tab: resumeSelectedDetailTab
		};
		clearPinnedButlerRecipe();
		return snapshot;
	}
	function openButlerRecipeDetail(
		recipe: Recipe,
		pinned: PinnedButlerSnapshot,
		options?: {
			preserveReturnFocus?: boolean;
			restoreAskBasilFocus?: boolean;
			skipSnapshot?: boolean;
		}
	) {
		const wasPinnedSameRecipe = recipe.id === pinned.recipeId;
		const boundMeal = wasPinnedSameRecipe
			? findCookingSessionMeal(kitchen.meals, pinned.mealId, recipe.id)
			: null;
		const restoredServings = wasPinnedSameRecipe
			? (boundMeal?.servings ??
				resolveRestoredButlerServings(
					recipe,
					pinned.servings,
					pinned.baseServings,
					pinned.fromMeal
				))
			: undefined;
		const savedSession = wasPinnedSameRecipe
			? cookingSessions[sessionKeyForRecipe(recipe.id)]
			: undefined;
		const returnFocus =
			options?.preserveReturnFocus || selected || wasPinnedSameRecipe
				? detailReturnFocus
				: activeFocusedElement();
		openRecipeDetail(
			recipe.id,
			restoredServings,
			wasPinnedSameRecipe ? pinned.tab : 'recipe',
			boundMeal?.id ?? null,
			{
				restoreSession: wasPinnedSameRecipe,
				resumeFocusTarget:
					wasPinnedSameRecipe && options?.restoreAskBasilFocus
						? (savedSession?.resumeFocusTarget ?? 'ask-basil')
						: null,
				skipSnapshot: options?.skipSnapshot
			}
		);
		detailReturnFocus = returnFocus;
	}
	function restorePinnedButlerRecipe() {
		if (!pinnedButlerRecipeId) return;
		const pinned = takePinnedButlerSnapshot();
		if (modal || editingRecipe) return;
		const recipe = pinned.recipeId ? (recipesById.get(pinned.recipeId) ?? null) : null;
		if (!recipe) {
			if (!selectedId) detailReturnFocus = null;
			return;
		}
		openButlerRecipeDetail(recipe, pinned, {
			preserveReturnFocus: true,
			restoreAskBasilFocus: true,
			skipSnapshot: true
		});
	}
	function openAppliedButlerRecipe(recipeId: string) {
		const recipe = recipesById.get(recipeId);
		const pinned = takePinnedButlerSnapshot();
		butlerOpen = false;
		if (!recipe) return;
		generateWorkflow.cancel();
		searchWorkflow.cancel();
		openModal('');
		openButlerRecipeDetail(recipe, pinned);
	}
	let cookingSessionKey = $derived(sessionKeyForRecipe(selected?.id ?? ''));
	$effect(() => {
		if (selected && !cookingSteps[cookingSessionKey]) cookingSteps[cookingSessionKey] = [];
	});
	$effect(() => {
		if (selected) {
			void loadModal('recipeDetail');
			if (!modal) {
				warmModal('butlerChat');
				warmModal('recipeEditor');
			}
		}
		if (editingRecipe) void loadModal('recipeEditor');
		if (modal === 'import') {
			void loadModal('recipeImport');
			warmModal('voiceCapture');
		} else if (modal === 'pantry') warmModal('voiceCapture');
		else if (modal === 'settings') void loadSettingsModules();
		if (butlerOpen) void loadModal('butlerChat');
	});
	async function askButler(
		message: string,
		history: { role: 'user' | 'assistant'; content: string }[],
		signal?: AbortSignal,
		recipeDrafts: Recipe[] = []
	) {
		if (!requireActiveHouseholdSession()) {
			throw new Error(HOUSEHOLD_LOCKED_EDIT_MESSAGE);
		}
		commitInlineEdits();
		const continuationRecipeId = selected?.id ?? activeButlerRecipe?.id;
		const continuationMealId = selected
			? (selectedMeal?.id ?? null)
			: (activeButlerMeal?.id ?? null);
		const continuationServings = selected ? selectedMealServings : resumeSelectedServings;
		const continuationBaseServings = selected ? selected.servings : pinnedButlerBaseServings;
		const continuationFromMeal = selected
			? selectedMealServings !== undefined
			: pinnedButlerFromMeal;
		const continuationTab = selected ? selectedDetailTab : resumeSelectedDetailTab;
		const continuation: PendingAIContinuation = {
			kind: 'butler',
			prompt: message,
			...(continuationRecipeId
				? {
						recipeId: continuationRecipeId,
						...(continuationMealId ? { mealId: continuationMealId } : {}),
						servings: continuationServings,
						baseServings: continuationBaseServings,
						fromMeal: continuationFromMeal,
						tab: continuationTab
					}
				: {})
		};
		const handoffButlerToSetup = () => {
			clearPinnedButlerRecipe();
			detailReturnDialog = '';
			selectedMealId = null;
			selectedMealServings = undefined;
			selectedDetailHasCustomServings = false;
			selectedDetailNutritionMode = 'serving';
			selectedDetailScrollTop = 0;
			selectedDetailResumeFocusTarget = null;
			selectedDetailTab = 'recipe';
			selectedId = null;
			void butlerChat?.close({ restoreRecipe: false });
			return null;
		};
		if (!(await needAI(continuation))) {
			if (modal === 'auth' || modal === 'settings') {
				return handoffButlerToSetup();
			}
			butlerOpen = false;
			if (butlerChat?.close) {
				await butlerChat.close();
			}
			restorePinnedButlerRecipe();
			throw new Error('Sign in and connect a model in Settings to speak with Basil.');
		}
		commitInlineEdits();
		warmModal('butlerCommands');
		let pairButlerHistory: (typeof import('#lib/butler-chat.ts'))['pairButlerHistory'];
		let BUTLER_HISTORY_LIMIT: (typeof import('#lib/butler-chat.ts'))['BUTLER_HISTORY_LIMIT'];
		try {
			({ BUTLER_HISTORY_LIMIT, pairButlerHistory } =
				await modalPreloader.load('butlerChatHelpers'));
		} catch {
			throw new Error('Could not load Basil’s chat. Check your connection and try again.');
		}
		const owner = `${user?.id}:${user?.householdId}`;
		const snapshot = JSON.stringify(kitchen);
		const { diet, allergies, maxTime, complexity, cuisines, theme, dark } = kitchen.preferences;
		const contextRecipe =
			selected ?? (editingRecipeMode === 'edit' ? editingRecipe : null) ?? activeButlerRecipe;
		const contextMeal = selected
			? selectedMeal
			: editingRecipeMode === 'edit' && editingRecipe
				? null
				: activeButlerMeal;
		const rawContextServings = selected
			? (selectedMealServings ?? selected.servings)
			: editingRecipeMode === 'edit' && editingRecipe
				? editingRecipe.servings
				: activeButlerRecipe
					? (resumeSelectedServings ?? activeButlerRecipe.servings)
					: undefined;
		const selectedRecipeServings =
			contextRecipe && rawContextServings !== undefined && Number.isFinite(rawContextServings)
				? Math.min(MAX_SERVINGS, Math.max(1, Math.round(rawContextServings)))
				: undefined;
		const selectedRecipeCompletedSteps = contextRecipe
			? [
					...new Set(
						(cookingSteps[sessionKeyForRecipe(contextRecipe.id)] ?? []).filter(
							(step) => Number.isInteger(step) && step >= 0 && step < contextRecipe.steps.length
						)
					)
				].sort((a, b) => a - b)
			: undefined;
		const context = JSON.stringify({
			...JSON.parse(snapshot),
			preferences: {
				diet: normalizeDiet(diet),
				allergies,
				maxTime,
				complexity,
				cuisines,
				theme,
				dark
			},
			today: dateKey(new Date()),
			availableThemes: themes,
			recipeDrafts,
			selectedRecipeId: contextRecipe?.id,
			selectedMealId: contextMeal?.id,
			selectedRecipeServings,
			selectedRecipeCompletedSteps,
			userName: user?.name?.trim().slice(0, 80),
			page
		});
		let result: unknown;
		try {
			result = await ai(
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
				signal,
				continuation
			);
		} catch (e) {
			if (isAISetupRedirectError(e)) {
				return handoffButlerToSetup();
			}
			throw e;
		}
		if (owner !== `${user?.id}:${user?.householdId}`)
			throw new Error('The active kitchen changed. Ask Basil again.');
		return result as ButlerChatResult;
	}
	function runApplyButlerCommands(
		applyButlerCommands: (typeof import('#lib/butler.ts'))['applyButlerCommands'],
		commands: unknown[],
		expectedSnapshot: string,
		activeOwner: string,
		onUndo?: () => void
	) {
		if (`${user?.id ?? 'guest'}:${user?.householdId ?? ''}` !== activeOwner) {
			throw new Error('The active kitchen changed. Ask Basil again.');
		}
		if (!matchesButlerSnapshot(expectedSnapshot, kitchen)) {
			throw new Error(
				'Your kitchen changed since this proposal. Ask Basil for an updated proposal.'
			);
		}
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const ownerPrefix = ownerSessionPrefix();
		const previousCookingSessionsSnapshot = new Map<string, ActiveCookingSession | undefined>();
		const previousCookingStepsSnapshot = new Map<string, number[] | undefined>();
		const snapshotRecipeSessionForUndo = (recipeId: string) => {
			const key = `${ownerPrefix}${recipeId}`;
			if (previousCookingSessionsSnapshot.has(key)) return;
			previousCookingSessionsSnapshot.set(key, cloneCookingSession(cookingSessions[key]));
			previousCookingStepsSnapshot.set(key, cookingSteps[key] ? [...cookingSteps[key]] : undefined);
		};
		const result = applyButlerCommands(JSON.parse(JSON.stringify(previousKitchen)), commands);
		for (const nextRecipe of result.state.recipes) {
			const prevRecipe = previousKitchen.recipes.find((item) => item.id === nextRecipe.id);
			if (prevRecipe && JSON.stringify(prevRecipe.steps) !== JSON.stringify(nextRecipe.steps)) {
				snapshotRecipeSessionForUndo(nextRecipe.id);
				reconcileCookingSessionSteps(nextRecipe.id, prevRecipe.steps, nextRecipe.steps);
			}
		}
		for (const effect of result.effects) {
			if (effect.type === 'cooking-session.clear') {
				snapshotRecipeSessionForUndo(effect.recipeId);
				clearCookingSession(effect.recipeId);
			}
		}
		replaceKitchen(result.state);
		const commandAppliedState = JSON.parse(JSON.stringify(kitchen)) as AppState;
		if (pantryDraft) {
			const previousItem = previousKitchen.pantry.find((item) => item.id === pantryDraft!.id);
			const nextItem = kitchen.pantry.find((item) => item.id === pantryDraft!.id);
			if (!nextItem || !canonicalEqual(previousItem, nextItem)) {
				pantryDraft = null;
				pantryEditSubmitted = false;
			}
		}
		if (editingShoppingId) {
			const previousItem = previousKitchen.shopping.find((entry) => entry.id === editingShoppingId);
			const nextItem = kitchen.shopping.find((entry) => entry.id === editingShoppingId);
			if (!nextItem || !canonicalEqual(previousItem, nextItem)) clearEditingShoppingState();
		}
		if (
			modal === 'cookMeal' &&
			(cookingMealId
				? !kitchen.meals.some((item) => item.id === cookingMealId && !item.completedAt)
				: !cookingRecipeId || !kitchen.recipes.some((entry) => entry.id === cookingRecipeId))
		) {
			resetMealDialogState();
			openModal('');
		}
		let requiresConfirmation = false;
		let suppressDefaultOpenToast = false;
		for (const effect of result.effects) {
			if (effect.type === 'navigate') {
				clearPinnedButlerRecipe();
				navigate(effect.page);
			} else if (effect.type === 'recipe.open') {
				const pinned = takePinnedButlerSnapshot();
				const wasPinnedSameRecipe = effect.id === pinned.recipeId;
				butlerOpen = false;
				void butlerChat?.close({ restoreRecipe: false });
				const recipe = kitchen.recipes.find((recipe) => recipe.id === effect.id);
				if (recipe && effect.mode === 'edit') openRecipeEditor(recipe);
				else if (recipe && effect.mode === 'cook') {
					const boundMeal =
						wasPinnedSameRecipe && pinned.mealId
							? kitchen.meals.find(
									(item) =>
										item.id === pinned.mealId && item.recipeId === recipe.id && !item.completedAt
								)
							: undefined;
					const todaysMeal = boundMeal
						? undefined
						: kitchen.meals.find(
								(item) =>
									item.recipeId === recipe.id &&
									!item.completedAt &&
									item.date === dateKey(new Date())
							);
					const meal =
						boundMeal ??
						todaysMeal ??
						kitchen.meals.find((item) => item.recipeId === recipe.id && !item.completedAt);
					if (boundMeal) openCookDialog(boundMeal);
					else if (todaysMeal) openRecipeCookDialog(recipe, todaysMeal.servings);
					else if (meal) openCookDialog(meal);
					else
						openRecipeCookDialog(
							recipe,
							(wasPinnedSameRecipe ? pinned.servings : undefined) ?? recipe.servings
						);
				} else {
					generateWorkflow.cancel();
					searchWorkflow.cancel();
					openModal('');
					if (recipe) {
						openButlerRecipeDetail(recipe, pinned, { skipSnapshot: true });
					} else {
						openRecipeDetail(null);
					}
				}
			} else if (effect.type === 'recipe.duplicate') {
				const fallbackServings =
					effect.id === pinnedButlerRecipeId ? resumeSelectedServings : undefined;
				clearPinnedButlerRecipe();
				butlerOpen = false;
				void butlerChat?.close({ restoreRecipe: false });
				if (selectedId) openRecipeDetail(null);
				const recipe = kitchen.recipes.find((item) => item.id === effect.id);
				if (recipe) openDuplicateRecipe(recipe, effect.servings ?? fallbackServings);
			} else if (effect.type === 'recipe.share') {
				const wasPinnedSameRecipe = effect.id === pinnedButlerRecipeId;
				const fallbackServings = wasPinnedSameRecipe ? resumeSelectedServings : undefined;
				if (!wasPinnedSameRecipe) {
					clearPinnedButlerRecipe();
					butlerOpen = false;
					void butlerChat?.close({ restoreRecipe: false });
				} else {
					butlerOpen = false;
					if (butlerChat?.close) void butlerChat.close();
					else restorePinnedButlerRecipe();
				}
				const recipe = kitchen.recipes.find((item) => item.id === effect.id);
				if (recipe) void shareRecipe(recipe, effect.servings ?? fallbackServings);
			} else if (effect.type === 'ui') {
				clearPinnedButlerRecipe();
				butlerOpen = false;
				void butlerChat?.close({ restoreRecipe: false });
				if (
					(effect.action === 'share-plan' || effect.action === 'export-calendar') &&
					!visibleWeekMeals.length
				) {
					suppressDefaultOpenToast = true;
				}
				if (openButlerControl(effect.action)) requiresConfirmation = true;
			}
		}
		const postEffectKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const appliedSnapshot = snapshotButlerKitchen(postEffectKitchen);
		if (hasKitchenUndoDelta(previousKitchen, commandAppliedState)) {
			const undoKitchen = buildButlerUndoState(
				previousKitchen,
				commandAppliedState,
				postEffectKitchen
			);
			notify('Basil’s changes applied.', () => {
				const beforeUndoKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
				const reverted = mergeKitchenUndo(postEffectKitchen, undoKitchen, beforeUndoKitchen);
				if (!reverted) {
					notify('Your kitchen changed again. Review the current values before editing.');
					return;
				}
				const cleanup = reconcileButlerUndoViews(
					previousKitchen,
					commandAppliedState,
					{
						selectedId,
						editingRecipeId: editingRecipe?.id,
						editingRecipeMode,
						recipeToDeleteId,
						plannedRecipeId,
						modal,
						cookingMealId,
						cookingRecipeId,
						plannedCookMealId,
						editingMealId,
						editingPantryId: pantryDraft?.id,
						editingShoppingId
					},
					result.effects
				);
				replaceKitchen(reverted);
				if (cleanup.closeSelected) closeRecipeDetail();
				if (cleanup.closeEditor) closeRecipeEditor();
				if (cleanup.clearRecipeToDelete) recipeToDeleteId = null;
				if (cleanup.clearPlannedRecipe) {
					plannedRecipeId = null;
					if (modal === 'plan') resetMealDialogState();
				}
				if (cleanup.clearCookingMeal || cleanup.clearCookingRecipe) {
					cookingMealId = '';
					cookingRecipeId = '';
					plannedCookMealId = '';
					plannedCookMealDate = '';
					plannedCookMealSlot = '';
					plannedCookMealNote = '';
					completeTodaysPlan = false;
				}
				if (cleanup.clearEditingMeal) editingMealId = '';
				if (cleanup.clearEditingPantry) {
					pantryDraft = null;
					pantryEditSubmitted = false;
				}
				if (cleanup.clearEditingShopping) clearEditingShoppingState();
				if (cleanup.closeModal) openModal('');
				const sessionPrefix = `${user?.id ?? 'guest'}:${user?.householdId ?? ''}:`;
				for (const recipeId of cleanup.revertedRecipeIds) {
					if (!previousKitchen.recipes.some((item) => item.id === recipeId)) {
						delete cookingSessions[`${sessionPrefix}${recipeId}`];
						delete cookingSteps[`${sessionPrefix}${recipeId}`];
					}
				}
				if (sessionPrefix === ownerPrefix) {
					for (const [key, prevSession] of previousCookingSessionsSnapshot) {
						if (prevSession) setCookingSessionEntry(key, cloneCookingSession(prevSession)!);
						else removeCookingSessionEntry(key);
					}
					for (const [key, prevSteps] of previousCookingStepsSnapshot) {
						if (prevSteps) cookingSteps[key] = [...prevSteps];
						else delete cookingSteps[key];
					}
				}
				onUndo?.();
			});
		} else if (!suppressDefaultOpenToast || requiresConfirmation) {
			notify(requiresConfirmation ? 'Confirm this action to continue.' : 'Opened in your kitchen.');
		}
		return appliedSnapshot;
	}
	function applyButler(
		commands: unknown[],
		expectedSnapshot: string,
		onUndo?: () => void
	): Promise<string> {
		if (!requireActiveHouseholdSession()) {
			throw new Error(HOUSEHOLD_LOCKED_EDIT_MESSAGE);
		}
		if (!matchesButlerSnapshot(expectedSnapshot, kitchen)) {
			return Promise.reject(
				new Error('Your kitchen changed since this proposal. Ask Basil for an updated proposal.')
			);
		}
		const activeOwner = `${user?.id ?? 'guest'}:${user?.householdId ?? ''}`;
		const cached = modalPreloader.peek('butlerCommands');
		if (cached) {
			try {
				return Promise.resolve(
					runApplyButlerCommands(
						cached.applyButlerCommands,
						commands,
						expectedSnapshot,
						activeOwner,
						onUndo
					)
				);
			} catch (err) {
				return Promise.reject(err);
			}
		}
		return (async () => {
			let applyButlerCommands: (typeof import('#lib/butler.ts'))['applyButlerCommands'];
			try {
				({ applyButlerCommands } = await modalPreloader.load('butlerCommands'));
			} catch {
				throw new Error(
					'Could not load Basil’s kitchen actions. Check your connection and try again.'
				);
			}
			return runApplyButlerCommands(
				applyButlerCommands,
				commands,
				expectedSnapshot,
				activeOwner,
				onUndo
			);
		})();
	}
	function openButlerControl(target: Extract<ButlerCommand, { type: 'ui' }>['action']): boolean {
		const resolution = resolveButlerControlTarget(target);
		if (resolution.kind === 'confirm-sign-out') {
			pendingUnsyncedExit = null;
			error = '';
			openModal('signOut');
			return true;
		}
		if (resolution.kind === 'confirm-export') {
			pendingExport = resolution.exportKind;
			error = '';
			openModal('export');
			return true;
		}
		if (resolution.kind === 'confirm-delete-account') {
			error = '';
			parentModal = '';
			deletePassword = '';
			if (!managedAuth) openModal('delete');
			else void openSettings();
			return true;
		}
		if (resolution.kind === 'confirm-leave-household') {
			void openLeaveHousehold();
			return true;
		}
		switch (resolution.target) {
			case 'settings':
				if (isVoiceDialog(modal)) resumeDialog = modal;
				void openSettings();
				break;
			case 'voice-settings':
				if (isVoiceDialog(modal)) resumeDialog = modal;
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
				openModal('pantry');
				break;
			case 'onboarding':
				openOnboarding();
				break;
			case 'household':
			case 'invite':
			case 'join-household':
				void household();
				break;
			case 'sign-in':
				openAuthentication();
				break;
			case 'scan':
				void openPantryPhotoScan();
				break;
			case 'dictate':
				dictateRecipe();
				break;
			case 'generate':
				openGenerate();
				break;
			case 'search':
				if (capabilities.recipeSearch) {
					openOnlineSearch();
				} else {
					openImport();
				}
				break;
			case 'taste':
				openModal('taste');
				break;
			case 'share-plan':
				page = 'planner';
				void shareMealPlan();
				break;
			case 'export-calendar':
				page = 'planner';
				exportMealPlanCalendar();
				break;
		}
		return false;
	}
	function hasPendingExportData(): boolean {
		return (
			pendingSync ||
			conflicts.length > 0 ||
			Boolean(kitchenSync?.snapshot()) ||
			Boolean(kitchenSync?.quarantined().length)
		);
	}
	async function confirmPendingExport() {
		const kind = pendingExport;
		if (!kind) return;
		pendingExport = null;
		openModal('');
		error = '';
		if (kind === 'kitchen') await exportKitchen();
		else if (kind === 'shopping') downloadShoppingList();
		else if (kind === 'pending') {
			if (hasPendingExportData()) await exportKitchen();
			else notify('There are no pending changes to export.');
		}
	}

	async function generate(event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		if (generateBusy) return;
		commitInlineEdits();
		const startedInGenerateModal = modal === 'generate';
		const currentPrompt = prompt;
		const baselineDraft = createGenerateDraft(kitchen.preferences);
		const activeDraft = generateDraftReady
			? {
					maxTime: generateMaxTime,
					diet: generateDiet,
					allergies: generateAllergies
				}
			: baselineDraft;
		const effectivePreferences = mergeGeneratePreferences(
			$state.snapshot(kitchen.preferences),
			activeDraft
		);
		const batchPreferences = {
			diet: effectivePreferences.diet,
			allergies: effectivePreferences.allergies
		};
		const guestFilters = captureGenerateGuestFilters(activeDraft, baselineDraft);
		const continuation: PendingAIContinuation = {
			kind: 'generate',
			prompt: currentPrompt,
			...(guestFilters ? { guestFilters } : {})
		};
		const reservedAttempt = generateWorkflow.reserve();
		const isAttemptReserved = () =>
			generateWorkflow.isReserved(reservedAttempt) &&
			(!startedInGenerateModal || modal === 'generate');
		if (!(await needAI(continuation, isAttemptReserved))) {
			if (generateWorkflow.isReserved(reservedAttempt)) {
				generateWorkflow.cancel();
			}
			return;
		}
		if (!isAttemptReserved()) {
			generateWorkflow.cancel();
			return;
		}
		const owner = snapshotWorkflowOwner(user);
		if (!owner) {
			generateWorkflow.cancel();
			return;
		}
		const attempt = generateWorkflow.start(owner, undefined, reservedAttempt);
		if (!attempt) return;
		error = '';
		try {
			const result = await ai(
				'generate',
				{},
				attempt.signal,
				continuation,
				generateDraftReady ? activeDraft : undefined
			);
			if (
				!generateWorkflow.isCurrent(attempt, user) ||
				(startedInGenerateModal && modal !== 'generate')
			) {
				return;
			}
			const incoming = Array.isArray(result?.recipes) ? (result.recipes as Recipe[]) : [];
			if (!incoming.length) {
				throw new Error('The AI provider did not return any recipes to review.');
			}
			generatedBatch = stageGeneratedRecipes(incoming, batchPreferences);
			notify('Recipes generated.');
			if (pendingAIContinuation?.kind === 'generate') pendingAIContinuation = null;
			await tick();
			generateReviewHeading?.focus();
		} catch (e) {
			if (
				isAISetupRedirectError(e) ||
				!generateWorkflow.isCurrent(attempt, user) ||
				(e as { name?: string })?.name === 'AbortError' ||
				(startedInGenerateModal && modal !== 'generate')
			) {
				return;
			}
			error = (e as Error).message || 'Could not generate recipes.';
			notify(error);
			if (modal === 'generate') {
				await tick();
				focusFirstInvalid(dialogFormEl);
			}
		} finally {
			generateWorkflow.finish(attempt.id);
		}
	}
	function discardGeneratedBatch() {
		generatedBatch = emptyGeneratedBatch();
		error = '';
	}
	function saveGeneratedBatch() {
		if (!requireActiveHouseholdSession()) return;
		error = '';
		let applied: ReturnType<typeof applyGeneratedBatchSave>;
		try {
			applied = applyGeneratedBatchSave(
				$state.snapshot(kitchen),
				$state.snapshot(generatedBatch),
				prompt
			);
		} catch (e) {
			error = (e as Error).message;
			return;
		}
		const previousFilterState: RecipeFilterState = {
			filter,
			query,
			showHiddenRecipes,
			tags: [...selectedTags],
			cuisine: selectedCuisine,
			hideConflictingRecipes
		};
		const previousPriorityPantryIds = [...priorityPantryIds];
		const previousLastActivePill = lastActivePill;
		const savedDraft = generateDraftReady
			? {
					maxTime: generateMaxTime,
					diet: generateDiet,
					allergies: generateAllergies
				}
			: null;
		kitchen.recipes = applied.nextRecipes;
		applyRecipeFilterState(resetRecipeFilterState());
		generatedBatch = applied.nextBatch;
		prompt = '';
		if (pendingAIContinuation?.kind === 'generate') pendingAIContinuation = null;
		resetGenerateDraft();
		resumeDialog = '';
		openModal('');
		const savedCount = applied.savedRecipes.length;
		const savedIds = new Set(applied.savedRecipes.map((recipe) => recipe.id));
		notify(
			savedCount === 1
				? '1 recipe saved to your collection.'
				: `${savedCount} recipes saved to your collection.`,
			() => {
				const rolledBack = applied.rollback($state.snapshot(kitchen));
				if (!rolledBack.ok) {
					notify('Your kitchen changed again. Review the current values before editing.');
					return;
				}
				replaceKitchen(rolledBack.kitchen);
				if (selectedId && savedIds.has(selectedId)) {
					openRecipeDetail(null);
				}
				if (editingRecipeMode === 'edit' && editingRecipe && savedIds.has(editingRecipe.id)) {
					closeRecipeEditor();
				}
				applyRecipeFilterState(previousFilterState);
				priorityPantryIds = previousPriorityPantryIds;
				lastActivePill = previousLastActivePill;
				generatedBatch = rolledBack.batch;
				prompt = rolledBack.prompt;
				if (savedDraft) {
					generateMaxTime = savedDraft.maxTime;
					generateDiet = savedDraft.diet;
					generateAllergies = savedDraft.allergies;
					generateDraftReady = true;
				}
				resumeDialog = '';
				error = '';
				openModal('generate');
			}
		);
	}
	function openPantryPhotoScan() {
		if (scanBusy || busy || voiceBlocking || !imageInput) return;
		voiceController.stopForInteraction();
		scanPickerOwner = statusOwner;
		imageInput.click();
	}
	async function scan(event: Event) {
		const input = (event.currentTarget ?? event.target) as HTMLInputElement | null;
		const file = input?.files?.[0];
		if (input) input.value = '';
		if (imageInput) imageInput.value = '';
		const startedOwner = scanPickerOwner;
		scanPickerOwner = undefined;
		if (startedOwner !== undefined && startedOwner !== statusOwner) return;
		if (!file || scanBusy || busy || voiceBlocking) return;
		voiceController.stopForInteraction();
		if (!isSupportedScanPhotoType(file.type)) {
			notify('Choose a JPG, PNG, or WebP photo.');
			return;
		}
		if (file.size > MAX_AI_PHOTO_INPUT_BYTES) {
			notify('Choose a photo under 20 MB.');
			return;
		}
		stagedScanFile = file;
		stagedScanUntried = true;
		if (isAIReady() && (usingHostAI || connectionModel.selectedModel?.vision !== false)) {
			await scanPantryPhoto(file);
			return;
		}
		openModal('pantry');
	}
	async function scanPantryPhoto(file: File, fromContinuation = false) {
		if (scanBusy || busy || voiceBlocking) return;
		voiceController.stopForInteraction();
		const startedInPantryModal = modal === 'pantry';
		const owner = statusOwner;
		stagedScanFile = file;
		stagedScanUntried = false;
		const continuation: PendingAIContinuation = {
			kind: 'scan',
			returnToPantryModal: startedInPantryModal || fromContinuation
		};
		if (!(await needAI(continuation))) {
			if (owner !== statusOwner) return;
			if (modal !== 'auth' && modal !== 'settings') {
				openModal('pantry');
			}
			return;
		}
		if (owner !== statusOwner) return;
		if (!usingHostAI) {
			await ensureModelCatalog();
			if (scanBusy || busy || voiceBlocking || owner !== statusOwner) return;
			if (!usingHostAI && connectionModel.selectedModel?.vision === false) {
				resumeDialog = '';
				pendingAIContinuation = continuation;
				await openSettings(true);
				error = '';
				if (owner === statusOwner && modal === 'settings') {
					notify(
						'Your selected model accepts text only and cannot scan photos. Choose a model with image input in Settings.',
						undefined,
						{ owner }
					);
				}
				return;
			}
		}
		const generation = ++scanGeneration;
		const currentController = new AbortController();
		scanController = currentController;
		scanReviewOwner = '';
		scanBusy = true;
		announce('Scanning photo for ingredients…');
		try {
			const image = await prepareAIPhoto(file, { signal: currentController.signal });
			const result = await ai('vision', { image }, currentController.signal, continuation);
			if (
				generation !== scanGeneration ||
				currentController.signal.aborted ||
				owner !== statusOwner
			) {
				if (owner !== statusOwner && stagedScanFile === file) stagedScanFile = null;
				return;
			}
			const activeToast = statusStore.state.toast;
			const hasBlockingUndoToast = Boolean(
				activeToast?.undo && activeToast.actionLabel !== 'Review ingredients'
			);
			const items = Array.isArray(result?.ingredients) ? result.ingredients : [];
			if (!items.length) {
				if (stagedScanFile === file) stagedScanFile = null;
				if (hasBlockingUndoToast) {
					announce('No ingredients detected in that photo.');
				} else {
					notify('No ingredients detected in that photo.', undefined, { owner });
				}
				return;
			}
			stagedScanItems = stageScannedIngredients(stagedScanItems, items);
			if (stagedScanFile === file) stagedScanFile = null;
			if (
				shouldOpenPantryOnScanSuccess({
					modal,
					hasOverlay: Boolean(selected || editingRecipe || butlerOpen),
					hasUndoToast: hasBlockingUndoToast
				})
			) {
				scanReviewOwner = '';
				openModal('pantry');
				notify('Review what we spotted before adding it.', undefined, { owner });
			} else {
				scanReviewOwner = owner;
				if (!hasBlockingUndoToast) {
					notify(
						'Ingredients spotted. Review them when you’re ready.',
						() => openScanReview(owner),
						{ owner, actionLabel: 'Review ingredients' }
					);
				} else {
					announce('Ingredients spotted. Review them when you’re ready.');
				}
			}
		} catch (e) {
			if (isAISetupRedirectError(e)) return;
			if (generation === scanGeneration && owner === statusOwner) {
				const activeToast = statusStore.state.toast;
				const hasBlockingUndoToast = Boolean(
					activeToast?.undo && activeToast.actionLabel !== 'Review ingredients'
				);
				if (
					!hasBlockingUndoToast &&
					shouldOpenPantryOnScanError({
						aborted: currentController.signal.aborted,
						modal,
						page,
						hasOverlay: Boolean(selected || editingRecipe || butlerOpen),
						fromContinuation
					})
				) {
					openModal('pantry');
				}
				const message = currentController.signal.aborted
					? 'Photo scan cancelled.'
					: e instanceof Error && e.message
						? e.message
						: 'Could not recognize ingredients from that photo.';
				if (hasBlockingUndoToast) {
					announce(message);
				} else {
					notify(message, undefined, { owner });
				}
			}
		} finally {
			if (generation === scanGeneration) {
				scanBusy = false;
				scanController = undefined;
			}
			if (imageInput) imageInput.value = '';
		}
	}
	function dictate() {
		if (scanBusy || voiceBusy) return;
		voiceController.dictate();
	}
	function dictateRecipe() {
		if (scanBusy || voiceBusy) return;
		voiceController.dictateRecipe();
	}
	function dictateShopping() {
		if (scanBusy || voiceBusy) return;
		voiceController.dictateShopping();
	}

	function saveRecipe(r: Recipe) {
		if (!requireActiveHouseholdSession()) return;
		const updated = toggleSavedRecipe(kitchen.recipes, r.id);
		if (!updated) return;
		kitchen.recipes = updated.recipes;
		notify(updated.saved ? 'Saved to your collection.' : 'Removed from your collection.');
	}
	function rateRecipe(recipe: Recipe, rating: number | undefined) {
		const updated = rateRecipeById(kitchen.recipes, kitchen.preferences, recipe.id, rating);
		if (!updated) return;
		kitchen.recipes = updated.recipes;
		kitchen.preferences = updated.preferences;
		notify(
			rating === undefined
				? 'Rating cleared.'
				: 'Rating saved. Future recipes will use your feedback.'
		);
	}
	function toggleRecipeHidden(recipe: Recipe) {
		if (!requireActiveHouseholdSession()) return;
		cancelNutrition();
		const current = kitchen.recipes.find((item) => item.id === recipe.id);
		if (!current) {
			openRecipeDetail(null);
			return;
		}
		const hidden = !current.hidden;
		kitchen.recipes = kitchen.recipes.map((item) =>
			item.id === current.id ? { ...item, hidden } : item
		);
		openRecipeDetail(null);
		notify(
			hidden
				? `${current.title} hidden. Show hidden recipes to find it again.`
				: `${current.title} restored to your recipe list.`
		);
	}
	function openNewRecipe() {
		if (!requireActiveHouseholdSession()) return;
		const trigger = activeFocusedElement();
		void loadModal('recipeEditor');
		cancelGenerate(false);
		searchWorkflow.cancel();
		cancelNutrition(true);
		const blank = createBlankRecipe();
		mobileNav = false;
		resetMealDialogState();
		resumeDialog = '';
		openModal('');
		error = '';
		openRecipeDetail(null);
		clearPinnedButlerRecipe();
		editorReturnFocus = trigger;
		editingRecipeBase = null;
		editingRecipeMode = 'create';
		editingRecipeBaseline = createDraftBaseline(blank);
		editingRecipe = blank;
	}
	function openDuplicateRecipe(recipe: Recipe, servings?: number) {
		if (!requireActiveHouseholdSession()) return;
		void loadModal('recipeEditor');
		cancelGenerate(false);
		searchWorkflow.cancel();
		cancelNutrition(true);
		detailReturnDialog = '';
		const source = kitchen.recipes.find((item) => item.id === recipe.id) ?? recipe;
		const existingIds = new Set(kitchen.recipes.map((item) => item.id));
		let nextId = crypto.randomUUID();
		while (existingIds.has(nextId)) nextId = crypto.randomUUID();
		const draft = createDuplicateRecipeDraft(source, { id: nextId, servings });
		mobileNav = false;
		resetMealDialogState();
		resumeDialog = '';
		openModal('');
		error = '';
		if (selectedId && selectedId !== recipe.id) openRecipeDetail(null);
		clearPinnedButlerRecipe();
		editingRecipeBase = null;
		editingRecipeBaseline = createDraftBaseline(draft);
		startRecipeEditor(draft, 'create');
	}
	function openRecipeEditor(recipe: Recipe) {
		if (!requireActiveHouseholdSession()) return;
		const draft = recipeForEdit(kitchen, recipe.id);
		if (!draft) return;
		void loadModal('recipeEditor');
		generateWorkflow.cancel();
		searchWorkflow.cancel();
		cancelNutrition(true);
		detailReturnDialog = '';
		openModal('');
		if (selectedId && selectedId !== recipe.id) openRecipeDetail(null);
		clearPinnedButlerRecipe();
		editingRecipeBase = cloneRecipe(draft);
		editingRecipeBaseline = null;
		startRecipeEditor(draft, 'edit');
	}
	function editSavedRecipe(recipe: Recipe) {
		if (!recipesById.has(recipe.id)) return;
		openRecipeEditor(recipe);
	}
	function saveEditedRecipe(updated: Recipe, options?: RecipeMergeOptions): RecipeEditorSaveResult {
		if (!requireActiveHouseholdSession()) {
			return { status: 'error', error: HOUSEHOLD_LOCKED_EDIT_MESSAGE };
		}
		if (editingRecipeMode === 'create') {
			void loadModal('recipeDetail');
			const saved = finalizeManualRecipe(updated, editingRecipeBaseline);
			kitchen.recipes = insertRecipes(kitchen.recipes, [saved]);
			refreshActiveScopes();
			const returnTarget = editorReturnFocus;
			closeRecipeEditor();
			if (!selectedId) detailReturnFocus = returnTarget;
			selectedMealId = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
			selectedId = saved.id;
			page = 'saved';
			priorityPantryIds = [];
			query = '';
			filter = 'For you';
			selectedTags = [];
			selectedCuisine = '';
			notify(
				saved.nutritionStale && !hasZeroNutrition(saved.nutrition)
					? 'Recipe saved to your collection. Refresh its nutrition estimate.'
					: 'Recipe saved to your collection.'
			);
			return { status: 'saved' };
		}
		if (!editingRecipeBase) {
			return {
				status: 'error',
				error:
					'Could not verify the original recipe baseline. Close and reopen the editor to review current household changes.'
			};
		}
		const base = editingRecipeBase;
		const previous = kitchen.recipes.find((item) => item.id === updated.id);
		const wasSaved = Boolean(base.saved && previous?.saved);
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		try {
			const result = applyEditedRecipe(kitchen.recipes, base, updated, options);
			if (result.status === 'deleted' || result.status === 'unsaved') {
				return {
					status: result.status,
					...(result.conflicts.length ? { conflicts: result.conflicts } : {})
				};
			}
			if (result.status === 'conflict') {
				return { status: 'conflict', conflicts: result.conflicts };
			}
			const returnTarget = editorReturnFocus;
			kitchen = upsertEditedRecipe(kitchen, { ...result.recipe, saved: true }, undefined, {
				preserveNutritionStale: true
			});
			if (previous) {
				reconcileCookingSessionSteps(result.recipe.id, previous.steps, result.recipe.steps);
			}
			refreshActiveScopes();
			pruneEditingShoppingState();
			const retired = countRetiredIds(customizedBefore, kitchen.shopping);
			closeRecipeEditor();
			if (!selectedId) detailReturnFocus = returnTarget;
			selectedId = result.recipe.id;
			notify(
				(!wasSaved
					? result.nutritionNeedsRefresh
						? 'Recipe saved to your collection. Refresh its nutrition estimate'
						: 'Recipe saved to your collection'
					: result.nutritionNeedsRefresh
						? 'Recipe updated. Refresh its nutrition estimate'
						: 'Recipe updated') + `${retiredCustomizedClause(retired)}.`
			);
			return { status: 'saved' };
		} catch (cause) {
			return {
				status: 'error',
				error: cause instanceof Error ? cause.message : 'Could not save this recipe.'
			};
		}
	}
	function askDeleteRecipe(recipe: Recipe) {
		if (!requireActiveHouseholdSession()) return;
		const next = beginDeleteSavedRecipe(kitchen.recipes, selectedId, recipe.id);
		if (!next) return;
		cancelNutrition();
		detailReturnDialog = '';
		selectedId = next.selectedId;
		recipeToDeleteId = next.recipeToDeleteId;
		openModal(next.modal);
	}
	function trackMealPlanScope(sourceKey: string, replaceIntersecting = false) {
		const parsed = parseMealPlanScope(sourceKey);
		if (!parsed) return;
		const canonicalKey =
			parsed.kind === 'range'
				? formatRangeScopeKey(parsed.startDate, parsed.endDate)
				: parsed.sourceKey;
		const targetScope = parseMealPlanScope(canonicalKey) ?? parsed;
		const filtered = replaceIntersecting
			? trackedScopes.filter((existingKey) => {
					const existingScope = parseMealPlanScope(existingKey);
					return (
						!existingScope ||
						existingScope.sourceKey === targetScope.sourceKey ||
						!mealPlanScopesIntersect(existingScope, targetScope)
					);
				})
			: trackedScopes;
		if (!filtered.includes(targetScope.sourceKey)) {
			trackedScopes = [...filtered, targetScope.sourceKey];
		} else if (filtered.length !== trackedScopes.length) {
			trackedScopes = filtered;
		}
	}
	function replaceTrackedMealPlanScope(sourceKey: string) {
		const parsed = parseMealPlanScope(sourceKey);
		if (!parsed) return;
		const surviving = trackedScopes.filter((existingKey) => {
			const existing = parseMealPlanScope(existingKey);
			return Boolean(
				existing &&
				existing.sourceKey !== parsed.sourceKey &&
				!mealPlanScopesOverlap(parsed, existing)
			);
		});
		trackedScopes = [...surviving, parsed.sourceKey];
	}
	function trackRecipeScope(recipeId: string) {
		if (!recipeId || !recipesById.has(recipeId)) return;
		if (!trackedRecipeScopes.includes(recipeId)) {
			trackedRecipeScopes = [...trackedRecipeScopes, recipeId];
		}
	}
	function syncTrackedScopesWithActiveShopping() {
		const active = activeMealPlanScopes(kitchen.shopping);
		if (active.length > 0) {
			trackedScopes = active;
			return;
		}
		trackedScopes = trackedScopes.filter(
			(key) =>
				parseMealPlanScope(key)?.kind === 'range' &&
				!kitchen.shopping.some(
					(item) => item.checked && parseMealPlanScope(item.sourceKey)?.sourceKey === key
				)
		);
	}
	function weekOffsetForDate(value: string, today = new Date()) {
		const start = weekStartForDate(value);
		const currentStart = weekStartForDate(today);
		if (!start || !currentStart) return weekOffset;
		return weekOffsetFromStarts(start, currentStart);
	}
	function scrollCalendarElementToLeft(container: HTMLElement, left: number, instant: boolean) {
		if (typeof container.scrollTo === 'function') {
			container.scrollTo({
				left,
				behavior: instant || prefersReducedMotion() ? 'instant' : 'smooth'
			});
		}
		if (instant || prefersReducedMotion() || typeof container.scrollTo !== 'function') {
			container.scrollLeft = left;
		}
	}
	function recordCalendarScroll() {
		if (
			calendarScrollPendingToken !== 0 ||
			page !== 'planner' ||
			!calendarGrid?.isConnected ||
			calendarGrid.scrollWidth <= calendarGrid.clientWidth
		) {
			return;
		}
		plannerScrollByWeek.set(weekOffset, calendarGrid.scrollLeft);
	}
	const HORIZONTAL_CALENDAR_MEDIA =
		'(max-width: 900px), (max-height: 500px) and (orientation: landscape)';
	async function restoreCalendarScroll(targetOffset: number) {
		const token = ++calendarScrollToken;
		calendarScrollPendingToken = token;
		await tick();
		if (token !== calendarScrollToken) return;
		calendarScrollPendingToken = 0;
		if (
			page !== 'planner' ||
			weekOffset !== targetOffset ||
			!calendarGrid?.isConnected ||
			typeof window === 'undefined' ||
			typeof window.matchMedia !== 'function' ||
			!window.matchMedia(HORIZONTAL_CALENDAR_MEDIA).matches ||
			calendarGrid.scrollWidth <= calendarGrid.clientWidth
		) {
			return;
		}
		const savedLeft = plannerScrollByWeek.get(targetOffset);
		if (savedLeft === undefined) return;
		const maxLeft = Math.max(0, calendarGrid.scrollWidth - calendarGrid.clientWidth);
		const clampedLeft = Math.max(0, Math.min(savedLeft, maxLeft));
		plannerScrollByWeek.set(targetOffset, clampedLeft);
		scrollCalendarElementToLeft(calendarGrid, clampedLeft, true);
	}
	async function scrollCalendarToDate(targetDate: string, instant = false) {
		const token = ++calendarScrollToken;
		calendarScrollPendingToken = token;
		await tick();
		if (token !== calendarScrollToken) return;
		calendarScrollPendingToken = 0;
		if (
			page !== 'planner' ||
			!calendarGrid?.isConnected ||
			typeof window === 'undefined' ||
			typeof window.matchMedia !== 'function' ||
			!window.matchMedia(HORIZONTAL_CALENDAR_MEDIA).matches ||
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
		plannerScrollByWeek.set(weekOffset, left);
		scrollCalendarElementToLeft(calendarGrid, left, instant);
	}
	function announcePlannerWeek() {
		const plannedCount = kitchen.meals.filter(
			(meal) => !meal.completedAt && meal.date >= visibleWeekStart && meal.date <= visibleWeekEnd
		).length;
		announce(formatPlannerWeekStatus(week[0], week[6], plannedCount, weekOffset === 0));
	}
	function syncShoppingRangeToVisibleWeek(now: Date = new Date()) {
		const todayKey = dateKey(now);
		const synced = syncPlannerShoppingRange({
			visibleWeekStart,
			visibleWeekEnd,
			todayKey,
			preset: shoppingRangePreset,
			startDate: shoppingRangeStart,
			endDate: shoppingRangeEnd
		});
		const clampPastPreset = synced.preset !== '' && visibleWeekEnd < todayKey;
		shoppingRangeStart = clampPastPreset ? todayKey : synced.startDate;
		shoppingRangeEnd = clampPastPreset ? todayKey : synced.endDate;
		shoppingRangePreset = synced.preset;
		shoppingRangeError = '';
	}
	function stepWeek(delta: number, now: Date = new Date()) {
		if (weekServingsOpen) closeWeekServingsPicker();
		weekOffset += delta;
		syncShoppingRangeToVisibleWeek(now);
		if (weekOffset === 0) {
			void scrollCalendarToDate(dateKey(now), true);
		} else {
			plannerScrollByWeek.delete(weekOffset);
			calendarScrollToken++;
			calendarScrollPendingToken = 0;
		}
		announcePlannerWeek();
	}
	function showCurrentWeek(nowOrEvent?: Date | Event) {
		const now = nowOrEvent instanceof Date ? nowOrEvent : new Date();
		if (weekServingsOpen) closeWeekServingsPicker();
		weekOffset = 0;
		syncShoppingRangeToVisibleWeek(now);
		void scrollCalendarToDate(dateKey(now), true);
		announcePlannerWeek();
	}
	function jumpToDate(targetDate: string, now: Date = new Date()) {
		if (!weekStartForDate(targetDate)) return;
		if (weekServingsOpen) closeWeekServingsPicker();
		weekOffset = weekOffsetForDate(targetDate, now);
		syncShoppingRangeToVisibleWeek(now);
		void scrollCalendarToDate(targetDate, true);
		announcePlannerWeek();
	}
	function readVisibleCalendarDate(): string | undefined {
		if (
			page !== 'planner' ||
			!calendarGrid?.isConnected ||
			typeof window === 'undefined' ||
			typeof window.matchMedia !== 'function' ||
			!window.matchMedia(HORIZONTAL_CALENDAR_MEDIA).matches ||
			calendarGrid.scrollWidth <= calendarGrid.clientWidth
		) {
			return undefined;
		}
		const gridRect = calendarGrid.getBoundingClientRect();
		const styles = window.getComputedStyle(calendarGrid);
		const scrollPaddingStart =
			Number.parseFloat(styles.scrollPaddingInlineStart) ||
			Number.parseFloat(styles.scrollPaddingLeft) ||
			0;
		const days = Array.from(calendarGrid.querySelectorAll<HTMLElement>('.calendar-day'))
			.map((day) => ({
				date: day.dataset.date || '',
				dayLeft: day.getBoundingClientRect().left
			}))
			.filter((day) => Boolean(day.date));
		return visibleCalendarDayDate({
			days,
			gridLeft: gridRect.left,
			clientLeft: calendarGrid.clientLeft,
			scrollPaddingStart,
			scrollWidth: calendarGrid.scrollWidth,
			clientWidth: calendarGrid.clientWidth
		});
	}
	function resolveDefaultPlannerDate(today = new Date()): string {
		const todayKey = dateKey(today);
		const weekStart = week[0] ? dateKey(week[0]) : todayKey;
		return defaultPlannerMealDate({
			visibleDate: readVisibleCalendarDate(),
			weekStart,
			todayKey
		});
	}
	function resetMealDialogState() {
		pickingForSlot = false;
		pickerQuery = '';
		planningNote = false;
		mealNote = '';
		plannedRecipeId = null;
		mealDate = '';
		mealSlot = 'Dinner';
		plannedServings = 2;
		editingMealId = '';
		editingMealRecipeId = '';
		editingMealOriginalDate = '';
		cookingMealId = '';
		cookingRecipeId = '';
		cookingServings = 2;
		plannedCookMealId = '';
		plannedCookMealDate = '';
		plannedCookMealSlot = '';
		plannedCookMealNote = '';
		completeTodaysPlan = false;
		deductPantry = false;
		leftoverServings = 0;
	}
	function customizedMealPlanIds(shopping: AppState['shopping']) {
		return new Set(
			shopping
				.filter(
					(item) => Boolean(parseMealPlanScope(item.sourceKey)) && !item.checked && item.customized
				)
				.map((item) => item.id)
		);
	}
	function countRetiredIds(before: Set<string>, shopping: AppState['shopping']): number {
		if (!before.size) return 0;
		const remainingIds = new Set(shopping.map((item) => item.id));
		let retired = 0;
		for (const id of before) {
			if (!remainingIds.has(id)) retired += 1;
		}
		return retired;
	}
	function retiredCustomizedClause(count: number) {
		return count > 0
			? ` · ${count} covered edited shopping ${count === 1 ? 'item' : 'items'} cleared`
			: '';
	}
	function retiredCustomizedMessage(count: number) {
		return count > 0
			? `${count} edited shopping ${count === 1 ? 'item was' : 'items were'} cleared because ${count === 1 ? 'it is' : 'they are'} now covered.`
			: '';
	}
	function notifyRetiredCustomized(count: number) {
		const message = retiredCustomizedMessage(count);
		if (message) notify(message);
	}
	function refreshSingleRecipeScope(recipeId: string): number {
		if (!recipeId || !recipesById.has(recipeId)) {
			if (trackedRecipeScopes.includes(recipeId)) {
				trackedRecipeScopes = trackedRecipeScopes.filter((id) => id !== recipeId);
			}
			return 0;
		}
		const scopeKey = `recipe:${recipeId}`;
		let hasUnchecked = false;
		let hasChecked = false;
		for (const item of kitchen.shopping) {
			if (item.sourceKey !== scopeKey) continue;
			if (item.checked) hasChecked = true;
			else hasUnchecked = true;
		}
		if (hasChecked && !hasUnchecked) {
			if (trackedRecipeScopes.includes(recipeId)) {
				trackedRecipeScopes = trackedRecipeScopes.filter((id) => id !== recipeId);
			}
			return 0;
		}
		if (!hasUnchecked && !trackedRecipeScopes.includes(recipeId)) return 0;
		const customizedBefore = new Set(
			kitchen.shopping
				.filter((item) => item.sourceKey === scopeKey && !item.checked && item.customized)
				.map((item) => item.id)
		);
		const next = refreshRecipeShopping(kitchen, recipeId, currentCalendarNow(), { force: true });
		trackRecipeScope(recipeId);
		if (next === kitchen) return 0;
		kitchen.shopping = next.shopping;
		pruneEditingShoppingState();
		return countRetiredIds(customizedBefore, next.shopping);
	}
	function refreshActiveScopes(
		extraScopes: Iterable<string> = [],
		extraRecipeIds: Iterable<string> = []
	): number {
		const now = currentCalendarNow();
		const scopes = new Set([
			...activeMealPlanScopes(kitchen.shopping, { meals: kitchen.meals, now }),
			...trackedScopes,
			...extraScopes
		]);
		const recipeIds = new Set([
			...activeRecipeScopeIds(kitchen.shopping, kitchen.recipes),
			...trackedRecipeScopes,
			...extraRecipeIds
		]);
		let retired = 0;
		if (scopes.size > 0) {
			const customizedBefore = customizedMealPlanIds(kitchen.shopping);
			const next = refreshMealPlanScopes(kitchen, scopes, now, { activeScopes: trackedScopes });
			if (next !== kitchen) {
				for (const scopeKey of scopes) trackMealPlanScope(scopeKey);
				kitchen.shopping = next.shopping;
				pruneEditingShoppingState();
				retired += countRetiredIds(customizedBefore, next.shopping);
			}
		}
		for (const recipeId of recipeIds) retired += refreshSingleRecipeScope(recipeId);
		return retired;
	}
	function validatePlannedCookTarget(
		meals: Meal[],
		targetMealId: string,
		recipeId: string,
		expectedDate: string,
		expectedSlot: string
	): { meal?: Meal; error: string } {
		const subject = formatPlannedCookSubject(expectedSlot, expectedDate, dateKey(new Date()));
		if (!targetMealId) {
			return {
				error: `${subject} is no longer available. Uncheck this option to log an unscheduled cook instead.`
			};
		}
		const target = meals.find((item) => item.id === targetMealId);
		if (!target) {
			return {
				error: `${subject} was deleted. Uncheck this option to log an unscheduled cook instead.`
			};
		}
		if (target.completedAt) {
			return {
				error: `${subject} was already marked cooked. Uncheck this option to log a separate unscheduled cook, and review pantry deduction before saving.`
			};
		}
		if (
			target.recipeId !== recipeId ||
			(expectedDate && target.date !== expectedDate) ||
			(expectedSlot && target.slot !== expectedSlot)
		) {
			return {
				error: `${subject} was moved. Uncheck this option to log an unscheduled cook instead.`
			};
		}
		return { meal: target, error: '' };
	}
	function hasValidMealForm(servings: number | null, minDate?: string): servings is number {
		return (
			!validateMealDate(mealDate, minDate) &&
			!validatePlannedServings(servings) &&
			!validateOptionalMealNote(mealNote) &&
			typeof servings === 'number'
		);
	}
	async function focusInvalidMealField() {
		formSubmitted = true;
		await tick();
		focusFirstInvalid(dialogFormEl);
	}
	function finishScheduledMeal(scheduledDate: string) {
		cancelNutrition();
		pruneEditingShoppingState();
		weekOffset = weekOffsetForDate(scheduledDate);
		if (page !== 'planner') pendingPlannerScrollDate = scheduledDate;
		openRecipeDetail(null);
		resetMealDialogState();
		openModal('');
		page = 'planner';
		void scrollCalendarToDate(scheduledDate);
	}
	function confirmDeleteRecipe() {
		if (!requireActiveHouseholdSession()) return;
		const id = recipeToDeleteId;
		const recipe = id ? kitchen.recipes.find((item) => item.id === id) : undefined;
		recipeToDeleteId = null;
		if (id && nutritionRecipeId === id) cancelNutrition();
		if (!recipe) {
			openModal('');
			return;
		}
		if (pinnedButlerRecipeId === recipe.id) clearPinnedButlerRecipe();
		clearCookingSession(recipe.id);
		const impactedMealCount = kitchen.meals.filter((meal) => meal.recipeId === recipe.id).length;
		const closingSelected = selectedId === recipe.id;
		trackedRecipeScopes = trackedRecipeScopes.filter((entry) => entry !== recipe.id);
		kitchen = deleteRecipe(kitchen, recipe.id);
		pruneCoverUploadQueueForKitchen(kitchen);
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		if (closingSelected) {
			detailReturnFocus = null;
			selectedId = null;
			selectedMealId = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}
		openModal('');
		notify(
			`${recipe.title} deleted, along with ${impactedMealCount} planned meal${impactedMealCount === 1 ? '' : 's'}.`
		);
	}
	function confirmDeleteBatchRecipes() {
		if (!requireActiveHouseholdSession()) return;
		const targetIds = batchDeleteRecipeIds.filter((id) => recipesById.has(id));
		batchDeleteRecipeIds = [];
		if (!targetIds.length) {
			openModal('');
			return;
		}
		const deletedIdSet = new Set(targetIds);
		if (nutritionRecipeId && deletedIdSet.has(nutritionRecipeId)) cancelNutrition();
		if (pinnedButlerRecipeId && deletedIdSet.has(pinnedButlerRecipeId)) {
			clearPinnedButlerRecipe();
		}
		for (const deletedId of deletedIdSet) {
			clearCookingSession(deletedId);
		}
		const closingSelected = Boolean(selectedId && deletedIdSet.has(selectedId));
		trackedRecipeScopes = trackedRecipeScopes.filter((entry) => !deletedIdSet.has(entry));
		const {
			state: nextKitchen,
			deletedCount,
			impactedMealCount
		} = deleteRecipes(kitchen, targetIds);
		kitchen = nextKitchen;
		pruneCoverUploadQueueForKitchen(kitchen);
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		if (closingSelected) {
			detailReturnFocus = null;
			selectedId = null;
			selectedMealId = null;
			selectedMealServings = undefined;
			selectedDetailTab = 'recipe';
		}
		openModal('');
		cancelBatchRecipeSelection(true);
		notify(
			`Deleted ${deletedCount} ${deletedCount === 1 ? 'recipe' : 'recipes'}, along with ${impactedMealCount} planned meal${impactedMealCount === 1 ? '' : 's'}.`
		);
	}
	function commitHiddenShoppingEdits(nextSource: string, nextStore: string) {
		const isVisible = (id: string) =>
			filterShoppingItems(kitchen.shopping, shoppingFilter, nextSource, {
				query: shoppingQuery,
				storeFilter: nextStore,
				recipesById,
				meals: kitchen.meals,
				attributionIndex: shoppingAttributionIndex,
				pinnedIds: [id]
			}).some((entry) => entry.id === id);
		if (editingShoppingId && !isVisible(editingShoppingId)) {
			const active = kitchen.shopping.find((entry) => entry.id === editingShoppingId);
			if (active) applyShoppingEdit(active);
			clearEditingShoppingState();
		}
		if (editingShoppingNoteId && !isVisible(editingShoppingNoteId)) {
			const activeNote = kitchen.shopping.find((entry) => entry.id === editingShoppingNoteId);
			if (activeNote) applyShoppingNoteEdit(activeNote);
			clearEditingShoppingNoteState();
		}
	}
	function selectShoppingSourceFilter(nextSource: string) {
		const resolved = resolveShoppingSourceFilter(storeScopedShoppingItems, nextSource);
		commitHiddenShoppingEdits(resolved, shoppingStoreFilter);
		if (resolved !== shoppingSourceFilter && recentlyAddedShoppingIds.length > 0) {
			recentlyAddedShoppingIds = [];
		}
		shoppingSourceFilter = resolved;
		announceShoppingFilter();
	}
	function selectShoppingStoreFilter(nextStore: string) {
		const resolved = resolveShoppingStoreFilter(kitchen.shopping, nextStore);
		const nextStoreItems = filterShoppingItems(kitchen.shopping, 'all', 'all', {
			storeFilter: resolved
		});
		const nextSource = resolveShoppingSourceFilter(nextStoreItems, shoppingSourceFilter);
		commitHiddenShoppingEdits(nextSource, resolved);
		if (resolved !== shoppingStoreFilter && recentlyAddedShoppingIds.length > 0) {
			recentlyAddedShoppingIds = [];
		}
		shoppingStoreFilter = resolved;
		shoppingSourceFilter = nextSource;
		shoppingQuickStore =
			resolved === 'all' || resolved === UNASSIGNED_SHOPPING_STORE
				? ''
				: (shoppingStoreOptions.find((option) => option.key === resolved)?.label ?? '');
		announceShoppingFilter();
	}
	function clearActiveShoppingScope() {
		commitInlineEdits();
		const activeScope = activeShoppingScopeOption;
		if (!activeScope?.clearable) return;
		const clearedScopeKey = activeScope.key;
		const clearedLabel = activeScope.shortLabel || shoppingSourceLabel(clearedScopeKey);
		const removedCount = kitchen.shopping.filter(
			(item) => item.sourceKey === clearedScopeKey && !item.checked
		).length;
		if (!removedCount) return;
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const previousTrackedScopes = [...trackedScopes];
		const previousTrackedRecipeScopes = [...trackedRecipeScopes];
		trackedScopes = trackedScopes.filter((scopeKey) => scopeKey !== clearedScopeKey);
		if (clearedScopeKey.startsWith('recipe:')) {
			const clearedRecipeId = clearedScopeKey.slice('recipe:'.length);
			trackedRecipeScopes = trackedRecipeScopes.filter((id) => id !== clearedRecipeId);
		}
		kitchen.shopping = reconcileShoppingList(kitchen.shopping, [], clearedScopeKey, {
			resetEdits: true
		});
		if (parseMealPlanScope(clearedScopeKey)) {
			trackedScopes = trackedScopes.filter((scopeKey) => scopeKey !== clearedScopeKey);
		}
		pruneEditingShoppingState();
		const appliedShopping = JSON.stringify(kitchen.shopping);
		notify(
			`Cleared ${removedCount} ${removedCount === 1 ? 'item' : 'items'} from ${clearedLabel}.`,
			() => {
				if (JSON.stringify(kitchen.shopping) === appliedShopping) {
					commitInlineEdits();
					kitchen.shopping = JSON.parse(JSON.stringify(previousShopping)) as AppState['shopping'];
					trackedScopes = previousTrackedScopes;
					trackedRecipeScopes = previousTrackedRecipeScopes;
					shoppingSourceFilter = resolveShoppingSourceFilter(kitchen.shopping, clearedScopeKey);
					pruneEditingShoppingState();
				} else {
					notify('Your shopping list changed again. Review the current items before editing.');
				}
			}
		);
	}
	function openShoppingAttributionRecipe(dish: ShoppingDishLink) {
		commitInlineEdits();
		if (!recipesById.has(dish.id)) return;
		openRecipeDetail(dish.id, dish.servings, 'recipe', dish.mealId ?? null);
	}
	function commitInlineEdits() {
		if (pantryDraft) void savePantryEdit(false);
		if (editingShoppingId) {
			commitShoppingDraft(kitchen.shopping, editingShoppingId, editingShoppingDraft);
			clearEditingShoppingState();
		}
		if (editingShoppingNoteId) {
			commitShoppingNoteDraft(kitchen.shopping, editingShoppingNoteId, editingShoppingNoteDraft);
			clearEditingShoppingNoteState();
		}
	}
	function addShoppingQuickItem(selection?: ShoppingQuickAddSelection) {
		if (!requireActiveHouseholdSession()) return;
		let additions: AppState['shopping'];
		if (selection) {
			voiceController.stopForInteraction();
			const item = createShoppingItemFromSuggestion(selection);
			if (!item) return;
			additions = [item];
		} else {
			const raw = shoppingText.trim();
			if (!raw) return;
			voiceController.stopForInteraction();
			const parsed = voiceController.parseShoppingQuickAdd(raw);
			if (parsed.error) {
				notify(parsed.error);
				return;
			}
			additions = parsed.items;
			if (!additions.length) return;
		}
		if (kitchen.shopping.length >= 1_000) {
			notify('Your shopping list can hold up to 1,000 items.');
			return;
		}
		const available = 1_000 - kitchen.shopping.length;
		const normalizedQuickStore = normalizeShoppingStore(shoppingQuickStore);
		const accepted = additions
			.slice(0, available)
			.map((item) => (normalizedQuickStore ? { ...item, store: normalizedQuickStore } : item));
		const firstCheckedIndex = kitchen.shopping.findIndex((item) => item.checked);
		if (firstCheckedIndex === -1) {
			kitchen.shopping.push(...accepted);
		} else {
			kitchen.shopping.splice(firstCheckedIndex, 0, ...accepted);
		}
		const visibleAcceptedIds = new Set(
			filterShoppingItems(accepted, shoppingFilter, shoppingSourceFilter, {
				query: shoppingQuery,
				storeFilter: shoppingStoreFilter,
				recipesById,
				meals: kitchen.meals,
				attributionIndex: shoppingAttributionIndex
			}).map((item) => item.id)
		);
		const hiddenAccepted = accepted.filter((item) => !visibleAcceptedIds.has(item.id));
		if (hiddenAccepted.length > 0) {
			const mergedPinned = new Set(recentlyAddedShoppingIds);
			for (const item of hiddenAccepted) mergedPinned.add(item.id);
			recentlyAddedShoppingIds = [...mergedPinned];
		}
		shoppingText = '';
		voiceController.resetShoppingDraft();
		const capped = accepted.length < additions.length;
		if (hiddenAccepted.length > 0) {
			const sourceLabel =
				shoppingSourceFilter !== 'all'
					? activeShoppingScopeOption?.shortLabel || shoppingSourceLabel(shoppingSourceFilter)
					: undefined;
			const storeLabel =
				shoppingStoreFilter !== 'all' ? activeShoppingStoreOption?.label : undefined;
			notify(
				formatPinnedQuickAddNotice(hiddenAccepted, {
					query: shoppingQuery,
					sourceLabel,
					storeLabel,
					capped
				})
			);
		} else if (capped) {
			notify('Your shopping list can hold up to 1,000 items.');
		}
	}
	function movePurchasedToPantry(selectedIds?: Iterable<string>) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const selection = selectedIds ? new Set(selectedIds) : undefined;
		const checked = kitchen.shopping.filter(
			(i) => i.checked && (!selection || selection.has(i.id))
		);
		if (!checked.length) {
			notify('Mark items purchased first to move them to your pantry.');
			return;
		}
		const { accepted, skippedCapacity } = gatePantryIntake(kitchen.pantry, checked);
		if (!accepted.length) {
			notify(
				skippedCapacity > 0
					? 'Your pantry can hold up to 1,000 ingredients.'
					: 'Enter a quantity above zero before moving purchased items.'
			);
			return;
		}
		applyPantryShoppingMutation({
			mutate: (previous) => {
				const updated = movePurchasesToPantry(previous, currentCalendarNow(), undefined, selection);
				return {
					pantry: updated.pantry,
					shopping: updated.shopping,
					message: `${accepted.length} purchased item${accepted.length === 1 ? '' : 's'} moved to your pantry.`
				};
			},
			refreshScopes: true,
			staleMessage: 'Your kitchen changed again. Review the current values before editing.'
		});
	}
	function shoppingFor(
		items: Recipe[],
		meals: AppState['meals'] | undefined,
		sourceKey: string,
		now: Date = new Date()
	) {
		if (!requireActiveHouseholdSession()) return;
		if (
			meals?.some(
				(meal) =>
					Boolean(meal.recipeId) &&
					(typeof meal.servings !== 'number' ||
						!Number.isFinite(meal.servings) ||
						meal.servings <= 0)
			)
		) {
			notify('Enter a valid serving count before making a shopping list.');
			return;
		}
		commitInlineEdits();
		let uncheckedCount: number;
		const mealScope = parseMealPlanScope(sourceKey);
		if (mealScope) {
			trackMealPlanScope(sourceKey, true);
			setDismissedShopping(
				clearOverlappingMealScopeDismissals(kitchen.dismissedShopping, sourceKey)
			);
			const shopped = shopMealPlanScope(kitchen, sourceKey, now, {
				activeScopes: trackedScopes
			});
			setDismissedShopping(shopped.state.dismissedShopping);
			kitchen.shopping = retireOtherMealPlanScopes(
				shopped.state.shopping,
				shopped.sourceKey,
				shopped.state.dismissedShopping,
				{ resetEdits: true }
			);
			replaceTrackedMealPlanScope(shopped.sourceKey);
			if (shopped.supersededScopes.includes(shoppingSourceFilter)) {
				shoppingSourceFilter = resolveShoppingSourceFilter(kitchen.shopping, shopped.sourceKey);
			}
			uncheckedCount = shopped.uncheckedCount;
		} else {
			if (sourceKey.startsWith('recipe:')) trackRecipeScope(sourceKey.slice('recipe:'.length));
			setDismissedShopping(
				clearOverlappingMealScopeDismissals(kitchen.dismissedShopping, sourceKey)
			);
			const additions = buildShoppingList(items, kitchen.pantry, meals, now);
			const shopped = shopForScope(kitchen.shopping, additions, sourceKey);
			kitchen.shopping = shopped.shopping;
			uncheckedCount = shopped.uncheckedCount;
		}
		pruneEditingShoppingState();
		if (page === 'planner') {
			recordCalendarScroll();
		}
		openRecipeDetail(null);
		page = 'shopping';
		notify(
			uncheckedCount
				? 'Shopping list ready. Your pantry is already accounted for.'
				: 'You have everything you need. Happy cooking!'
		);
	}
	function isShoppingPresetActive(preset: PlannerRangePreset, todayKey: string): boolean {
		if (!shoppingRangeStart || !shoppingRangeEnd) return false;
		const resolved = resolvePlannerShoppingPreset(
			preset,
			visibleWeekStart,
			visibleWeekEnd,
			todayKey
		);
		if (shoppingRangePreset) {
			return (
				shoppingRangePreset === preset &&
				shoppingRangeStart === resolved.startDate &&
				shoppingRangeEnd === resolved.endDate
			);
		}
		return shoppingRangeStart === resolved.startDate && shoppingRangeEnd === resolved.endDate;
	}
	function applyShoppingRangePreset(preset: PlannerRangePreset, now: Date = new Date()) {
		const resolved = resolvePlannerShoppingPreset(
			preset,
			visibleWeekStart,
			visibleWeekEnd,
			dateKey(now)
		);
		shoppingRangeStart = resolved.startDate;
		shoppingRangeEnd = resolved.endDate;
		shoppingRangePreset = preset;
		shoppingRangeError = '';
	}
	function closeShoppingRangePicker(restoreFocus = false) {
		shoppingRangeOpen = false;
		shoppingRangeError = '';
		if (restoreFocus) shoppingRangeToggleEl?.focus({ preventScroll: true });
	}
	function toggleShoppingRangePicker(now: Date = new Date()) {
		if (shoppingRangeOpen) {
			closeShoppingRangePicker();
			return;
		}
		if (weekServingsOpen) {
			closeWeekServingsPicker();
		}
		if (menusPanelOpen) {
			closeMenusPanel();
		}
		if (!shoppingRangeStart || !shoppingRangeEnd) {
			const todayKey = dateKey(now);
			const activeBar = deriveMealPlanScopeBarState(kitchen.shopping, kitchen.meals, todayKey);
			if (page === 'shopping' && activeBar.activeScope) {
				shoppingRangeStart = activeBar.activeScope.startDate;
				shoppingRangeEnd = activeBar.activeScope.endDate;
				shoppingRangePreset = '';
			} else {
				const initial = defaultPlannerShoppingRange(visibleWeekStart, visibleWeekEnd, todayKey);
				shoppingRangeStart = initial.startDate;
				shoppingRangeEnd = initial.endDate;
				shoppingRangePreset =
					todayKey >= visibleWeekStart && todayKey <= visibleWeekEnd ? 'upcoming' : 'visibleWeek';
			}
		}
		shoppingRangeError = '';
		shoppingRangeOpen = true;
	}
	function resetQuickPlannerServingsState() {
		sessionPickerServings = null;
		pickerServingsDraft = '';
		pickerServingsError = '';
		weekServingsOpen = false;
		weekServingsDraft = DEFAULT_WEEK_SERVINGS;
		weekServingsTouched = false;
		weekServingsError = '';
	}
	function syncPickerServingsDraftFromSession() {
		pickerServingsDraft = isValidQuickPlannerServings(sessionPickerServings)
			? String(sessionPickerServings)
			: '';
		pickerServingsError = '';
	}
	function setSessionPickerServings(value: number | string | null) {
		const parsed = parseQuickPlannerServingsInput(value);
		if (parsed.mode === 'default') {
			sessionPickerServings = null;
			pickerServingsDraft = '';
			pickerServingsError = '';
			return;
		}
		if (parsed.mode === 'custom') {
			sessionPickerServings = parsed.value;
			pickerServingsDraft = String(parsed.value);
			pickerServingsError = '';
			return;
		}
		pickerServingsDraft = typeof value === 'string' ? value : String(value);
		pickerServingsError = parsed.error;
	}
	function stepSessionPickerServings(delta: -1 | 1) {
		const fallbackYield = rankedPickerRecipes[0]?.servings ?? 2;
		const next = stepQuickPlannerServings(sessionPickerServings, delta, fallbackYield);
		sessionPickerServings = next;
		pickerServingsDraft = String(next);
		pickerServingsError = '';
	}
	function resetSessionPickerServings() {
		sessionPickerServings = null;
		pickerServingsDraft = '';
		pickerServingsError = '';
	}
	function closeWeekServingsPicker(restoreFocus = false) {
		weekServingsOpen = false;
		weekServingsError = '';
		if (restoreFocus) weekServingsToggleEl?.focus({ preventScroll: true });
	}
	function toggleWeekServingsPicker() {
		if (weekServingsOpen) {
			closeWeekServingsPicker();
			return;
		}
		if (shoppingRangeOpen) {
			closeShoppingRangePicker();
		}
		if (menusPanelOpen) {
			closeMenusPanel();
		}
		weekServingsDraft = resolveInitialWeekServingsDraft(
			kitchen.meals,
			visibleWeekStart,
			visibleWeekEnd,
			sessionPickerServings,
			weekServingsTouched && isValidQuickPlannerServings(weekServingsDraft)
				? weekServingsDraft
				: null
		);
		weekServingsError = '';
		weekServingsOpen = true;
	}
	function applyWeekServingsPreset(servings: number) {
		weekServingsDraft = clampQuickPlannerServings(servings, DEFAULT_WEEK_SERVINGS);
		weekServingsTouched = true;
		weekServingsError = '';
	}
	function stepWeekServingsDraft(delta: -1 | 1) {
		weekServingsDraft = stepQuickPlannerServings(weekServingsDraft, delta, DEFAULT_WEEK_SERVINGS);
		weekServingsTouched = true;
		weekServingsError = '';
	}
	async function submitWeekServings(event?: SubmitEvent, now: Date = new Date()) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		const validationError = validateQuickPlannerServings(weekServingsDraft);
		if (validationError || !isValidQuickPlannerServings(weekServingsDraft)) {
			weekServingsError = validationError;
			await tick();
			focusFirstInvalid(weekServingsFormEl);
			return;
		}
		weekServingsError = '';
		weekServingsTouched = true;
		const targetServings = weekServingsDraft;
		commitInlineEdits();
		const previousKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		const scaled = scaleWeekPlannedMeals(
			kitchen,
			{
				weekStart: visibleWeekStart,
				weekEnd: visibleWeekEnd,
				servings: targetServings
			},
			now,
			{ activeScopes: trackedScopes }
		);
		if (scaled.status === 'no-meals') {
			notify('Plan a meal in this week first to set week servings.');
			return;
		}
		if (scaled.status === 'unchanged') {
			closeWeekServingsPicker(true);
			notify(
				`Planned meals this week are already set to ${targetServings} ${targetServings === 1 ? 'serving' : 'servings'}.`
			);
			return;
		}
		if (scaled.status !== 'updated') {
			return;
		}
		kitchen = scaled.state;
		refreshActiveScopes(
			affectedMealPlanScopes(previousKitchen.shopping, scaled.mutatedDates, {
				meals: [...previousKitchen.meals, ...kitchen.meals],
				now
			})
		);
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		const retired = countRetiredIds(customizedBefore, kitchen.shopping);
		const appliedKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		closeWeekServingsPicker(true);
		const mealWord = scaled.updatedCount === 1 ? 'meal' : 'meals';
		const servingWord = targetServings === 1 ? 'serving' : 'servings';
		notify(
			`Updated ${scaled.updatedCount} planned ${mealWord} to ${targetServings} ${servingWord}${retiredCustomizedClause(retired)}.`,
			() => {
				commitInlineEdits();
				const currentKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
				const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
				if (!reverted) {
					notify(KITCHEN_CHANGED_MESSAGE);
					return;
				}
				replaceKitchen(reverted);
			}
		);
	}
	function formatBulkClearSummary(
		removedMealCount: number,
		removedNoteCount: number,
		retired: number
	): string {
		const mealPart =
			removedMealCount > 0
				? `${removedMealCount} planned ${removedMealCount === 1 ? 'meal' : 'meals'}`
				: '';
		const notePart =
			removedNoteCount > 0
				? `${removedNoteCount} ${mealPart ? '' : 'planned '}${removedNoteCount === 1 ? 'note' : 'notes'}`
				: '';
		const itemsPart = mealPart && notePart ? `${mealPart} and ${notePart}` : mealPart || notePart;
		const retiredClause = removedMealCount > 0 ? retiredCustomizedClause(retired) : '';
		return `Cleared ${itemsPart}${retiredClause}.`;
	}
	function clearVisibleWeek(now: Date = new Date()) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const previousKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		const cleared = clearWeekPlannedMeals(
			kitchen,
			{
				weekStart: visibleWeekStart,
				weekEnd: visibleWeekEnd
			},
			now,
			{ activeScopes: trackedScopes }
		);
		if (cleared.status !== 'cleared') return;
		kitchen = cleared.state;
		refreshActiveScopes(
			affectedMealPlanScopes(previousKitchen.shopping, cleared.mutatedDates, {
				meals: previousKitchen.meals,
				now
			})
		);
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		const retired = countRetiredIds(customizedBefore, kitchen.shopping);
		const appliedKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		notify(
			formatBulkClearSummary(cleared.removedMealCount, cleared.removedNoteCount, retired),
			() => {
				commitInlineEdits();
				const currentKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
				const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
				if (!reverted) {
					notify(KITCHEN_CHANGED_MESSAGE);
					return;
				}
				replaceKitchen(reverted);
			}
		);
	}
	function clearPlannerDay(dayKey: string, now: Date = new Date()) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const previousKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		const cleared = clearDayPlannedMeals(kitchen, { date: dayKey }, now, {
			activeScopes: trackedScopes
		});
		if (cleared.status !== 'cleared') return;
		kitchen = cleared.state;
		refreshActiveScopes(
			affectedMealPlanScopes(previousKitchen.shopping, cleared.mutatedDates, {
				meals: previousKitchen.meals,
				now
			})
		);
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		const retired = countRetiredIds(customizedBefore, kitchen.shopping);
		const appliedKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		notify(
			formatBulkClearSummary(cleared.removedMealCount, cleared.removedNoteCount, retired),
			() => {
				commitInlineEdits();
				const currentKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
				const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
				if (!reverted) {
					notify(KITCHEN_CHANGED_MESSAGE);
					return;
				}
				replaceKitchen(reverted);
			}
		);
	}
	function closeMenusPanel(restoreFocus = false) {
		menusPanelOpen = false;
		menuSaveError = '';
		menuApplyError = '';
		renamingMenuId = '';
		renameMenuDraft = '';
		renameMenuError = '';
		if (restoreFocus) menusToggleEl?.focus({ preventScroll: true });
	}
	function toggleMenusPanel(now: Date = new Date()) {
		if (menusPanelOpen) {
			closeMenusPanel();
			return;
		}
		if (weekServingsOpen) {
			closeWeekServingsPicker();
		}
		if (shoppingRangeOpen) {
			closeShoppingRangePicker();
		}
		menuSaveError = '';
		menuApplyError = '';
		renamingMenuId = '';
		renameMenuDraft = '';
		renameMenuError = '';
		if (!menuStartDateTouched) {
			menuStartDateDraft = defaultPlannerMealDate({
				weekStart: visibleWeekStart,
				todayKey: dateKey(now)
			});
		}
		menusPanelOpen = true;
	}
	async function saveVisibleWeekAsMenu(event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		const nameError = validateMenuName(menuNameDraft);
		if (nameError) {
			menuSaveError = nameError;
			await tick();
			focusFirstInvalid(menuSaveFormEl);
			return;
		}
		const captured = captureWeekAsMenu({
			id: crypto.randomUUID(),
			name: menuNameDraft,
			weekStart: visibleWeekStart,
			meals: kitchen.meals,
			recipes: kitchen.recipes
		});
		if (!captured.ok) {
			menuSaveError = captured.error;
			await tick();
			focusFirstInvalid(menuSaveFormEl);
			return;
		}
		const saved = saveMenuToState(kitchen, captured.menu);
		if (!saved.ok) {
			menuSaveError = saved.error;
			await tick();
			focusFirstInvalid(menuSaveFormEl);
			return;
		}
		kitchen = saved.state;
		menuNameDraft = '';
		menuSaveError = '';
		const mealCount = captured.menu.items.length;
		const truncatedClause = captured.truncatedCount > 0 ? ` (first ${mealCount} items saved)` : '';
		notify(
			`Saved menu “${captured.menu.name}” with ${mealCount} ${mealCount === 1 ? 'meal' : 'meals'}${truncatedClause}.`
		);
	}
	async function startRenameMenu(menu: MealMenu) {
		renamingMenuId = menu.id;
		renameMenuDraft = menu.name;
		renameMenuError = '';
		await tick();
		renameMenuInputEl?.focus({ preventScroll: true });
	}
	async function cancelRenameMenu(restoreFocus = false) {
		const previousMenuId = renamingMenuId;
		renamingMenuId = '';
		renameMenuDraft = '';
		renameMenuError = '';
		if (restoreFocus && previousMenuId) {
			await tick();
			menusPanelEl
				?.querySelector<HTMLButtonElement>(
					`button[data-menu-rename="${escapeSelectorValue(previousMenuId)}"]`
				)
				?.focus({ preventScroll: true });
		}
	}
	async function submitRenameMenu(menuId: string, event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		const renamed = renameMenuInState(kitchen, menuId, renameMenuDraft);
		if (!renamed.ok) {
			renameMenuError = renamed.error;
			await tick();
			focusFirstInvalid(renameMenuFormEl);
			return;
		}
		kitchen = renamed.state;
		await cancelRenameMenu(true);
		notify(`Renamed menu to “${renamed.menu.name}”.`);
	}
	const MENU_APPLY_MODE_OPTIONS = [
		{ value: 'keep', label: 'Keep existing' },
		{ value: 'replace', label: 'Replace slots' }
	] as const;
	function deleteSavedMenu(menu: MealMenu) {
		if (!requireActiveHouseholdSession()) return;
		const deleted = deleteMenuWithUndo(kitchen, menu.id);
		const undoSnapshot = deleted.undoSnapshot;
		if (!undoSnapshot) return;
		kitchen = deleted.state;
		if (renamingMenuId === menu.id) void cancelRenameMenu();
		notify(`Deleted menu “${undoSnapshot.menu.name}”.`, () => {
			if (!requireActiveHouseholdSession()) return;
			const restored = undoDeletedMenu(kitchen, undoSnapshot);
			if (!restored.ok) {
				notify(restored.error);
				return;
			}
			kitchen = restored.state;
			notify(`Restored menu “${restored.menu.name}”.`);
		});
	}
	function applySavedMenu(
		menu: MealMenu,
		options?: {
			startDate?: string;
			mode?: MenuApplyConflictMode;
			closePicker?: boolean;
			now?: Date;
		}
	) {
		if (!requireActiveHouseholdSession()) return;
		const safeNow = options?.now ?? new Date();
		const todayKey = dateKey(safeNow);
		const defaultMenuStart = defaultPlannerMealDate({
			weekStart: visibleWeekStart,
			todayKey
		});
		const targetStart = (
			options?.startDate ??
			(menuStartDateTouched && menuStartDateDraft ? menuStartDateDraft : defaultMenuStart)
		).trim();
		const mode = options?.mode ?? menuApplyMode;
		commitInlineEdits();
		const applied = applyMenuToState(kitchen, {
			menu,
			startDate: targetStart,
			mode,
			todayKey,
			now: safeNow,
			activeScopes: trackedScopes,
			createId: () => crypto.randomUUID(),
			maxMeals: MAX_MEALS
		});
		if (!applied.ok) {
			menuApplyError = applied.error;
			notify(applied.error);
			return;
		}
		menuApplyError = '';
		kitchen = applied.state;
		syncTrackedScopesWithActiveShopping();
		pruneEditingShoppingState();
		if (options?.closePicker) {
			closeDialog();
		}
		const mealWord = applied.addedCount === 1 ? 'meal' : 'meals';
		const replacedClause = applied.replacedCount > 0 ? `, replaced ${applied.replacedCount}` : '';
		const missingClause =
			applied.skippedMissingRecipes > 0
				? ` Skipped ${applied.skippedMissingRecipes} missing ${applied.skippedMissingRecipes === 1 ? 'recipe' : 'recipes'}.`
				: '';
		const pastClause =
			applied.skippedPastDates > 0
				? ` Skipped ${applied.skippedPastDates} past ${applied.skippedPastDates === 1 ? 'date' : 'dates'}.`
				: '';
		const undoSnapshot = applied.undoSnapshot;
		notify(
			`Applied “${menu.name}” (${applied.addedCount} ${mealWord}${replacedClause}).${missingClause}${pastClause}`,
			() => {
				commitInlineEdits();
				const restored = undoAppliedMenu(kitchen, undoSnapshot, new Date(), trackedScopes);
				if (!restored) {
					notify(MEAL_PLAN_CHANGED_MESSAGE);
					return;
				}
				kitchen = restored;
				syncTrackedScopesWithActiveShopping();
				pruneEditingShoppingState();
			}
		);
	}
	function expandActiveShoppingRange(now: Date = new Date()) {
		const currentBar = deriveMealPlanScopeBarState(kitchen.shopping, kitchen.meals, dateKey(now));
		const target = currentBar.expansion;
		if (!target) return;
		const meals = kitchen.meals.filter(
			(m) => !m.completedAt && m.date >= target.startDate && m.date <= target.endDate
		);
		shoppingRangeOpen = false;
		shoppingRangeError = '';
		shoppingRangeStart = target.startDate;
		shoppingRangeEnd = target.endDate;
		shoppingRangePreset = '';
		shoppingFor(
			kitchen.recipes.filter((r) => meals.some((m) => m.recipeId === r.id)),
			meals,
			target.sourceKey,
			now
		);
	}
	function hasUncheckedInIntersectingMealPlanScope(sourceKey: string): boolean {
		const targetScope = parseMealPlanScope(sourceKey);
		return kitchen.shopping.some((item) => {
			if (item.checked) return false;
			if (item.sourceKey === sourceKey) return true;
			const itemScope = parseMealPlanScope(item.sourceKey);
			return Boolean(targetScope && itemScope && mealPlanScopesIntersect(itemScope, targetScope));
		});
	}
	function shopPlannerDefault(now: Date = new Date()) {
		const todayKey = dateKey(now);
		if (isPastPlannerWeek(visibleWeekEnd, todayKey)) {
			notify('Choose this week or an upcoming date range to build a shopping list.');
			return;
		}
		const { startDate, endDate, sourceKey } = resolvePlannerDefaultShoppingWindow(
			kitchen,
			visibleWeekStart,
			visibleWeekEnd,
			todayKey
		);
		const meals = kitchen.meals.filter(
			(m) => Boolean(m.recipeId) && !m.completedAt && m.date >= startDate && m.date <= endDate
		);
		const hasExistingUnchecked = hasUncheckedInIntersectingMealPlanScope(sourceKey);
		if (!meals.length && !hasExistingUnchecked) {
			const hasSkippedEarlierMeals =
				startDate > visibleWeekStart &&
				kitchen.meals.some(
					(m) =>
						Boolean(m.recipeId) &&
						!m.completedAt &&
						m.date >= visibleWeekStart &&
						m.date < startDate
				);
			if (hasSkippedEarlierMeals) {
				notify(
					'No upcoming meals planned for the rest of this week. Use Date range to include earlier days.',
					() => {
						if (page !== 'planner') page = 'planner';
						applyShoppingRangePreset('visibleWeek', now);
						shoppingRangeOpen = true;
					},
					'Open Date range'
				);
			} else {
				notify('Plan a meal first to build your weekly shopping list.');
			}
			return;
		}
		shoppingRangeOpen = false;
		shoppingRangeError = '';
		shoppingFor(
			kitchen.recipes.filter((r) => meals.some((m) => m.recipeId === r.id)),
			meals,
			sourceKey,
			now
		);
	}
	async function submitShoppingRange(event?: SubmitEvent, now: Date = new Date()) {
		event?.preventDefault();
		const validated = validateShoppingDateRange(shoppingRangeStart, shoppingRangeEnd);
		if (!validated.ok) {
			shoppingRangeError = validated.error;
			await tick();
			focusFirstInvalid(shoppingRangeFormEl);
			return;
		}
		shoppingRangeError = '';
		const meals = kitchen.meals.filter(
			(m) =>
				Boolean(m.recipeId) &&
				!m.completedAt &&
				m.date >= validated.startDate &&
				m.date <= validated.endDate
		);
		const hasExistingUnchecked = hasUncheckedInIntersectingMealPlanScope(validated.sourceKey);
		if (!meals.length && !hasExistingUnchecked) {
			notify('Plan a meal in this date range first to build a shopping list.');
			return;
		}
		const wasOnShopping = page === 'shopping';
		shoppingFor(
			kitchen.recipes.filter((r) => meals.some((m) => m.recipeId === r.id)),
			meals,
			validated.sourceKey,
			now
		);
		closeShoppingRangePicker(wasOnShopping);
	}
	function openRecipePicker(slotTarget?: { date: string; slot: string }) {
		if (!requireActiveHouseholdSession()) return;
		const trigger = activeFocusedElement();
		resetMealDialogState();
		pickerTab = 'recipes';
		menuApplyError = '';
		cancelNutrition();
		openRecipeDetail(null);
		if (slotTarget) {
			pickingForSlot = true;
			mealDate = slotTarget.date;
			mealSlot = slotTarget.slot;
			syncPickerServingsDraftFromSession();
		} else {
			pickerServingsError = '';
			mealDate = resolveDefaultPlannerDate();
			mealSlot = 'Dinner';
		}
		openModal('pickRecipe', trigger);
	}
	async function addPickerNote(event?: SubmitEvent) {
		event?.preventDefault();
		if (validateMealNote(pickerQuery)) {
			await focusInvalidMealField();
			return;
		}
		const trimmedNote = pickerQuery.trim();
		if (pickingForSlot && mealDate && isMealSlot(mealSlot)) {
			const slotPickError = validatePlannerSlotPick({
				date: mealDate,
				todayKey: dateKey(new Date()),
				mealCount: kitchen.meals.length,
				maxMeals: MAX_MEALS
			});
			if (slotPickError) {
				notify(slotPickError);
				return;
			}
			const scheduledDate = mealDate;
			const scheduledSlot = mealSlot;
			const result = schedulePlannedMeal(kitchen, {
				date: scheduledDate,
				slot: scheduledSlot,
				note: trimmedNote
			});
			if (result.status !== 'scheduled') {
				await focusInvalidMealField();
				return;
			}
			formSubmitted = false;
			const created = result.meal;
			kitchen = result.state;
			const savedMeal = kitchen.meals.find((entry) => entry.id === created.id);
			const appliedSnapshot: Meal | null = savedMeal ? { ...$state.snapshot(savedMeal) } : null;
			finishScheduledMeal(scheduledDate);
			notify('Note scheduled.', () => {
				const restored = undoScheduledMeal(kitchen, appliedSnapshot);
				if (restored) {
					kitchen = restored;
					refreshActiveScopes();
					pruneEditingShoppingState();
				} else {
					notify(MEAL_PLAN_CHANGED_MESSAGE);
				}
			});
			return;
		}
		const preservedDate = mealDate || resolveDefaultPlannerDate();
		const preservedSlot = isMealSlot(mealSlot) ? mealSlot : 'Dinner';
		resetMealDialogState();
		planningNote = true;
		mealNote = trimmedNote;
		mealDate = preservedDate;
		mealSlot = preservedSlot;
		formSubmitted = false;
		openModal('plan');
	}
	function pickRandomPlannerRecipe() {
		const picked = pickRandomRecipe(rankedPickerRecipes, {
			excludeId: lastRandomPlannerRecipeId
		});
		if (!picked) return;
		lastRandomPlannerRecipeId = picked.id;
		choosePickedRecipe(picked);
	}
	function choosePickedRecipe(recipe: Recipe) {
		if (!requireActiveHouseholdSession()) return;
		if (pickingForSlot && mealDate && isMealSlot(mealSlot)) {
			if (pickerServingsError) {
				(
					pickerServingsInputEl?.closest?.('.picker-servings-bar') ?? pickerServingsInputEl
				)?.scrollIntoView?.({ block: 'nearest' });
				pickerServingsInputEl?.focus({ preventScroll: true });
				return;
			}
			if (sessionPickerServings !== null && !isValidQuickPlannerServings(sessionPickerServings)) {
				pickerServingsError = validateQuickPlannerServings(sessionPickerServings);
				(
					pickerServingsInputEl?.closest?.('.picker-servings-bar') ?? pickerServingsInputEl
				)?.scrollIntoView?.({ block: 'nearest' });
				pickerServingsInputEl?.focus({ preventScroll: true });
				return;
			}
			const slotPickError = validatePlannerSlotPick({
				date: mealDate,
				todayKey: dateKey(new Date()),
				mealCount: kitchen.meals.length,
				maxMeals: MAX_MEALS
			});
			if (slotPickError) {
				notify(slotPickError);
				return;
			}
			const scheduledDate = mealDate;
			const scheduledSlot = mealSlot;
			const servings = resolveSlotPickerServings(recipe.servings, sessionPickerServings);
			const result = schedulePlannedMeal(kitchen, {
				recipeId: recipe.id,
				date: scheduledDate,
				slot: scheduledSlot,
				servings
			});
			if (result.status === 'missing-recipe') {
				openRecipeDetail(null);
				resetMealDialogState();
				openModal('');
				notify('That recipe is no longer in your kitchen.');
				return;
			}
			if (result.status !== 'scheduled') return;
			const created = result.meal;
			const currentTitle =
				kitchen.recipes.find((item) => item.id === recipe.id)?.title ?? recipe.title;
			kitchen = result.state;
			syncTrackedScopesWithActiveShopping();
			const savedMeal = kitchen.meals.find((entry) => entry.id === created.id);
			const appliedSnapshot: Meal | null = savedMeal ? { ...$state.snapshot(savedMeal) } : null;
			finishScheduledMeal(scheduledDate);
			notify(`${currentTitle} scheduled.`, () => {
				const restored = undoScheduledMeal(kitchen, appliedSnapshot);
				if (restored) {
					kitchen = restored;
					syncTrackedScopesWithActiveShopping();
					pruneEditingShoppingState();
				} else {
					notify(MEAL_PLAN_CHANGED_MESSAGE);
				}
			});
			return;
		}
		const preservedDate = mealDate;
		const preservedSlot = isMealSlot(mealSlot) ? mealSlot : 'Dinner';
		const fallbackDate = resolveDefaultPlannerDate();
		resetMealDialogState();
		const next = pickRecipeForPlan(selectedId, recipe, preservedDate, fallbackDate);
		selectedId = next.selectedId;
		plannedRecipeId = next.plannedRecipeId;
		plannedServings = next.plannedServings;
		mealDate = next.mealDate;
		mealSlot = preservedSlot;
		formSubmitted = false;
		openModal(next.modal);
	}
	function planRecipe(r: Recipe, servings = r.servings, initialDate?: string) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.recipes.find((item) => item.id === r.id);
		if (!current) {
			if (selectedId === r.id) openRecipeDetail(null);
			notify('That recipe is no longer in your kitchen.');
			return;
		}
		const trigger = activeFocusedElement();
		cancelNutrition();
		detailReturnDialog = '';
		const nextDate = initialDate || resolveDefaultPlannerDate();
		resetMealDialogState();
		const next = beginPlanRecipe(selectedId, current, servings, nextDate);
		selectedId = next.selectedId;
		plannedRecipeId = next.plannedRecipeId;
		plannedServings = next.plannedServings;
		mealDate = next.mealDate;
		mealSlot = 'Dinner';
		formSubmitted = false;
		openModal(next.modal, trigger);
	}
	function editPlannedMeal(meal: Meal) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.meals.find((item) => item.id === meal.id) ?? meal;
		if (meal.completedAt || current.completedAt) return;
		const trigger = activeFocusedElement();
		resetMealDialogState();
		editingMealId = current.id;
		editingMealRecipeId = current.recipeId ?? '';
		editingMealOriginalDate = current.date;
		mealDate = current.date;
		mealSlot = current.slot;
		plannedServings = current.servings ?? 2;
		mealNote = current.note ?? '';
		formSubmitted = false;
		openModal('editMeal', trigger);
	}
	async function saveMealChanges(event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		const meal = kitchen.meals.find((item) => item.id === editingMealId);
		if (!meal) {
			if (editingMealId || modal === 'editMeal') {
				formSubmitted = false;
				resetMealDialogState();
				if (modal === 'editMeal') openModal('');
				notify('This planned meal was removed.');
			}
			return;
		}
		if (meal.completedAt) {
			formSubmitted = false;
			resetMealDialogState();
			if (modal === 'editMeal') openModal('');
			notify('This meal was already marked cooked.');
			return;
		}
		const nextRecipeId = editingMealRecipeId || meal.recipeId || '';
		if (!isMealSlot(mealSlot)) {
			return;
		}
		const minDate = minPlannerMealDate(dateKey(new Date()), meal.date);
		if (!nextRecipeId) {
			if (validateMealNote(mealNote) || validateMealDate(mealDate, minDate)) {
				await focusInvalidMealField();
				return;
			}
			const previousMeal: Meal = { ...$state.snapshot(meal) };
			const updatedDate = mealDate;
			const previousMeals = JSON.parse(JSON.stringify(kitchen.meals)) as AppState['meals'];
			const result = savePlannedMealChanges(kitchen, {
				mealId: editingMealId,
				date: updatedDate,
				slot: mealSlot,
				note: mealNote.trim()
			});
			if (result.status !== 'updated') {
				await focusInvalidMealField();
				return;
			}
			formSubmitted = false;
			kitchen = result.state;
			const savedMeal = kitchen.meals.find((item) => item.id === previousMeal.id);
			const appliedSnapshot: Meal | null = savedMeal ? { ...$state.snapshot(savedMeal) } : null;
			const appliedMeals = JSON.stringify(kitchen.meals);
			pruneEditingShoppingState();
			weekOffset = weekOffsetForDate(updatedDate);
			resetMealDialogState();
			openModal('');
			void scrollCalendarToDate(updatedDate);
			notify('Planned note updated.', () => {
				const restored = undoEditedMeal(kitchen, previousMeal, appliedSnapshot);
				if (restored) {
					if (JSON.stringify(kitchen.meals) === appliedMeals) {
						kitchen.meals = previousMeals;
					} else {
						kitchen = restored;
					}
					pruneEditingShoppingState();
					weekOffset = weekOffsetForDate(previousMeal.date);
					void scrollCalendarToDate(previousMeal.date);
				} else {
					notify(MEAL_PLAN_CHANGED_MESSAGE);
				}
			});
			return;
		}
		if (!kitchen.recipes.some((recipe) => recipe.id === nextRecipeId)) {
			return;
		}
		if (!hasValidMealForm(plannedServings, minDate)) {
			await focusInvalidMealField();
			return;
		}
		const previousMeal: Meal = { ...$state.snapshot(meal) };
		const updatedDate = mealDate;
		const previousMeals = JSON.parse(JSON.stringify(kitchen.meals)) as AppState['meals'];
		const previousShopping = JSON.parse(JSON.stringify(kitchen.shopping)) as AppState['shopping'];
		const previousPantry = JSON.stringify(kitchen.pantry);
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		const result = savePlannedMealChanges(kitchen, {
			mealId: editingMealId,
			recipeId: nextRecipeId,
			date: updatedDate,
			slot: mealSlot,
			servings: plannedServings,
			note: mealNote.trim() || null
		});
		if (result.status !== 'updated') {
			await focusInvalidMealField();
			return;
		}
		formSubmitted = false;
		kitchen = result.state;
		refreshActiveScopes(
			affectedMealPlanScopes(previousShopping, [previousMeal.date, updatedDate], {
				meals: [...previousMeals, ...kitchen.meals],
				now: currentCalendarNow()
			})
		);
		syncTrackedScopesWithActiveShopping();
		const savedMeal = kitchen.meals.find((item) => item.id === previousMeal.id);
		const appliedSnapshot: Meal | null = savedMeal ? { ...$state.snapshot(savedMeal) } : null;
		const appliedMeals = JSON.stringify(kitchen.meals);
		const appliedShopping = JSON.stringify(kitchen.shopping);
		pruneEditingShoppingState();
		const retired = countRetiredIds(customizedBefore, kitchen.shopping);
		weekOffset = weekOffsetForDate(updatedDate);
		resetMealDialogState();
		openModal('');
		void scrollCalendarToDate(updatedDate);
		notify(`Meal plan updated${retiredCustomizedClause(retired)}.`, () => {
			const restored = undoEditedMeal(kitchen, previousMeal, appliedSnapshot);
			if (restored) {
				if (
					JSON.stringify(kitchen.meals) === appliedMeals &&
					JSON.stringify(kitchen.shopping) === appliedShopping &&
					JSON.stringify(kitchen.pantry) === previousPantry
				) {
					kitchen.meals = previousMeals;
					kitchen.shopping = previousShopping;
					syncTrackedScopesFromKitchen({
						shopping: previousShopping,
						recipes: kitchen.recipes,
						meals: previousMeals
					});
				} else {
					kitchen = restored;
					syncTrackedScopesWithActiveShopping();
				}
				pruneEditingShoppingState();
				weekOffset = weekOffsetForDate(previousMeal.date);
				void scrollCalendarToDate(previousMeal.date);
			} else {
				notify(MEAL_PLAN_CHANGED_MESSAGE);
			}
		});
	}
	function openCookDialog(meal: Meal) {
		if (!requireActiveHouseholdSession()) return;
		const current = kitchen.meals.find((item) => item.id === meal.id) ?? meal;
		if (meal.completedAt || current.completedAt || !current.recipeId) return;
		const trigger = activeFocusedElement();
		resetMealDialogState();
		cookingMealId = current.id;
		cookingRecipeId = current.recipeId;
		cookingServings = isValidServings(current.servings)
			? current.servings
			: Math.min(MAX_SERVINGS, Math.max(1, Math.round(current.servings || 1)));
		deductPantry = false;
		leftoverServings = 0;
		formSubmitted = false;
		lastModal = 'cookMeal';
		openModal('cookMeal', trigger);
	}
	function openRecipeCookDialog(recipe: Recipe, servings = recipe.servings) {
		if (!requireActiveHouseholdSession()) return;
		const trigger = activeFocusedElement();
		cancelNutrition();
		detailReturnDialog = '';
		const normalizedServings = isValidServings(servings)
			? servings
			: Math.min(MAX_SERVINGS, Math.max(1, Math.round(recipe.servings || 1)));
		const boundMeal =
			selectedMealId && selectedId === recipe.id
				? kitchen.meals.find(
						(item) => item.id === selectedMealId && item.recipeId === recipe.id && !item.completedAt
					)
				: undefined;
		const todayDate = dateKey(new Date());
		const plannedMeal =
			boundMeal ??
			kitchen.meals.find(
				(item) => item.recipeId === recipe.id && !item.completedAt && item.date === todayDate
			);
		resetMealDialogState();
		cookingRecipeId = recipe.id;
		cookingServings = normalizedServings;
		plannedCookMealId = plannedMeal?.id ?? '';
		plannedCookMealDate = plannedMeal?.date ?? '';
		plannedCookMealSlot = plannedMeal?.slot ?? '';
		plannedCookMealNote = plannedMeal?.note?.trim() ?? '';
		completeTodaysPlan = Boolean(plannedMeal);
		deductPantry = false;
		leftoverServings = 0;
		formSubmitted = false;
		lastModal = 'cookMeal';
		selectedMealServings = normalizedServings;
		openModal('cookMeal', trigger);
	}
	function setCompleteTodaysPlan(next: boolean) {
		if (completeTodaysPlan === next) return;
		completeTodaysPlan = next;
		deductPantry = false;
	}
	async function markMealCooked(event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		const scheduledMeal = cookingMealId
			? kitchen.meals.find((item) => item.id === cookingMealId)
			: undefined;
		if (cookingMealId && (!scheduledMeal || scheduledMeal.completedAt)) {
			formSubmitted = false;
			resetMealDialogState();
			openModal('');
			notify(
				scheduledMeal?.completedAt
					? 'This meal was already marked cooked.'
					: 'This planned meal was removed.'
			);
			return;
		}

		const recipeId = scheduledMeal?.recipeId ?? cookingRecipeId;
		if (!recipeId) return;

		const plannedTarget =
			!scheduledMeal && completeTodaysPlan
				? validatePlannedCookTarget(
						kitchen.meals,
						plannedCookMealId,
						recipeId,
						plannedCookMealDate,
						plannedCookMealSlot
					)
				: { meal: undefined, error: '' };

		if (
			!validateCookCompletionForm({
				cookingServings,
				leftoverServings,
				plannedTargetError: plannedTarget.error,
				fallbackServings: scheduledMeal?.servings
			})
		) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		const customizedBefore = customizedMealPlanIds(kitchen.shopping);
		const returnTarget = modalReturnFocus;
		const targetServings = Math.round(cookingServings as number);
		const mealToComplete = scheduledMeal ?? plannedTarget.meal;
		const beforeCook = {
			meals: kitchen.meals,
			pantry: kitchen.pantry,
			shopping: kitchen.shopping
		};
		if (scheduledMeal) {
			let cookState = kitchen;
			if (scheduledMeal.servings !== targetServings) {
				cookState = upsertMeal(
					cookState,
					{ ...scheduledMeal, servings: targetServings },
					undefined,
					{ preserveSample: Boolean(scheduledMeal.sample) }
				);
			}
			const result = cookPlannedMeal(cookState, {
				mealId: scheduledMeal.id,
				deductPantry,
				leftoverServings: Math.round(leftoverServings as number)
			});
			if (result.status !== 'cooked') return;
			formSubmitted = false;
			kitchen = result.state;
			syncTrackedScopesWithActiveShopping();
		} else if (mealToComplete) {
			formSubmitted = false;
			let nextKitchen = kitchen;
			if (mealToComplete.servings !== targetServings) {
				nextKitchen = upsertMeal(
					nextKitchen,
					{ ...mealToComplete, servings: targetServings },
					undefined,
					{ preserveSample: Boolean(mealToComplete.sample) }
				);
			}
			kitchen = completeMeal(nextKitchen, mealToComplete.id, {
				deductPantry,
				leftoverServings: Math.round(leftoverServings as number)
			});
			refreshActiveScopes(
				affectedMealPlanScopes(beforeCook.shopping, [mealToComplete.date], {
					meals: nextKitchen.meals,
					now: currentCalendarNow()
				})
			);
			syncTrackedScopesWithActiveShopping();
		} else {
			formSubmitted = false;
			try {
				kitchen = completeRecipe(kitchen, recipeId, {
					servings: targetServings,
					deductPantry,
					leftoverServings: Math.round(leftoverServings as number)
				});
			} catch (e) {
				notify((e as Error).message);
				return;
			}
			if (deductPantry) refreshActiveScopes();
		}

		const cookUndoSnapshot = captureCookUndoSnapshot(beforeCook, kitchen, mealToComplete?.id);
		pruneEditingShoppingState();
		const retired = countRetiredIds(customizedBefore, kitchen.shopping);
		const cookSessionKey = sessionKeyForRecipe(recipeId);
		const previousCookSession = cloneCookingSession(cookingSessions[cookSessionKey]);
		const previousCookSteps = cookingSteps[cookSessionKey]
			? [...cookingSteps[cookSessionKey]]
			: undefined;
		removeCookingSessionEntry(cookSessionKey);
		cookingSteps[cookSessionKey] = [];
		resetMealDialogState();
		openModal('');
		const recipe = recipesById.get(recipeId);
		if (recipe) {
			if (!selectedId) detailReturnFocus = returnTarget;
			selectedMealId = mealToComplete
				? mealToComplete.id
				: selectedId === recipe.id
					? selectedMealId
					: null;
			selectedMealServings = targetServings;
			selectedDetailHasCustomServings = false;
			selectedDetailNutritionMode = 'serving';
			selectedDetailScrollTop = 0;
			selectedDetailResumeFocusTarget = null;
			selectedDetailTab = 'recipe';
			selectedId = recipe.id;
		} else {
			openRecipeDetail(null, undefined, 'recipe', undefined, { skipSnapshot: true });
		}
		notify(
			recipe
				? `Marked cooked. How did you like ${recipe.title}?${retiredCustomizedClause(retired)}`
				: `Meal marked cooked${retiredCustomizedClause(retired)}.`,
			cookUndoSnapshot
				? () => {
						const restored = undoCookCompletion(kitchen, cookUndoSnapshot);
						if (restored) {
							kitchen = restored;
							syncTrackedScopesFromKitchen(restored);
							pruneEditingShoppingState();
							if (sessionKeyForRecipe(recipeId) === cookSessionKey) {
								if (previousCookSession) {
									setCookingSessionEntry(cookSessionKey, cloneCookingSession(previousCookSession)!);
								} else {
									removeCookingSessionEntry(cookSessionKey);
								}
								if (previousCookSteps) {
									cookingSteps[cookSessionKey] = [...previousCookSteps];
								} else {
									delete cookingSteps[cookSessionKey];
								}
							}
						} else {
							notify(KITCHEN_CHANGED_MESSAGE);
						}
					}
				: undefined
		);
	}
	async function restockPantryItems(selectedIds?: string[]) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const previousVisibleIds = page === 'pantry' ? visiblePantry.map((entry) => entry.id) : [];
		const targetId =
			selectedIds?.[0] ??
			kitchen.pantry.find(
				(item) =>
					previousVisibleIds.includes(item.id) &&
					Number.isFinite(item.quantity) &&
					item.quantity <= 0
			)?.id ??
			'';
		const applied = applyPantryShoppingMutation({
			mutate: (previous) => {
				const result = restockDepletedPantryItems(previous.pantry, previous.shopping, selectedIds);
				if (!result.restockedCount) return null;
				const singleName =
					selectedIds?.length === 1
						? previous.pantry.find((item) => item.id === selectedIds[0])?.name
						: undefined;
				const message = singleName
					? result.addedCount
						? `${singleName} added to your shopping list.`
						: `${singleName} is already on your shopping list.`
					: result.addedCount
						? `${result.addedCount} depleted item${result.addedCount === 1 ? '' : 's'} added to your shopping list.`
						: 'Depleted items are already on your shopping list.';
				return { pantry: result.pantry, shopping: result.shopping, message };
			}
		});
		if (!applied) return;
		if (page === 'pantry') {
			const survivingIds = visiblePantry.map((entry) => entry.id);
			const nextRowId = resolveNextSurvivingRowId(previousVisibleIds, targetId, survivingIds);
			await tick();
			const doc = activeFocusDoc();
			if (selectedIds?.length || hasLostFocus(doc)) {
				focusFirstMatching(pantryFocusSelectors(nextRowId, 'restock'), doc);
			}
		}
	}
	async function restockExpiredPantryItemsHandler(selectedIds?: string[]) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const now = currentCalendarNow();
		const previousVisibleIds = page === 'pantry' ? visiblePantry.map((entry) => entry.id) : [];
		const targetId =
			selectedIds?.[0] ??
			kitchen.pantry.find(
				(item) =>
					previousVisibleIds.includes(item.id) &&
					Number.isFinite(item.quantity) &&
					item.quantity > 0 &&
					expiryStatus(item.expires, now) === 'expired'
			)?.id ??
			'';
		const applied = applyPantryShoppingMutation({
			refreshScopes: true,
			mutate: (previous) => {
				const result = restockExpiredPantryItems(
					previous.pantry,
					previous.shopping,
					selectedIds,
					undefined,
					now
				);
				if (!result.restockedCount) return null;
				const singleName =
					selectedIds?.length === 1
						? previous.pantry.find((item) => item.id === selectedIds[0])?.name
						: undefined;
				const message = singleName
					? result.addedCount
						? `Discarded ${singleName} and added to your shopping list.`
						: `Discarded ${singleName}; already on your shopping list.`
					: result.addedCount
						? `Discarded ${result.restockedCount} expired item${result.restockedCount === 1 ? '' : 's'} and added ${result.addedCount} to your shopping list.`
						: `Discarded ${result.restockedCount} expired item${result.restockedCount === 1 ? '' : 's'}; already covered.`;
				return { pantry: result.pantry, shopping: result.shopping, message };
			}
		});
		if (!applied) return;
		if (page === 'pantry') {
			const survivingIds = visiblePantry.map((entry) => entry.id);
			if (!survivingIds.length) announcePantryFilter();
			const nextRowId = resolveNextSurvivingRowId(previousVisibleIds, targetId, survivingIds);
			await tick();
			const doc = activeFocusDoc();
			if (selectedIds?.length || hasLostFocus(doc)) {
				focusFirstMatching(pantryFocusSelectors(nextRowId, 'restock'), doc);
			}
		}
	}
	async function restockLowStockPantryItemsHandler(selectedIds?: string[]) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const now = currentCalendarNow();
		const previousVisibleIds = page === 'pantry' ? visiblePantry.map((entry) => entry.id) : [];
		const targetId =
			selectedIds?.[0] ??
			kitchen.pantry.find(
				(item) => previousVisibleIds.includes(item.id) && isPantryItemLowStock(item, now)
			)?.id ??
			'';
		const applied = applyPantryShoppingMutation({
			mutate: (previous) => {
				const result = restockLowStockPantryItems(
					previous.pantry,
					previous.shopping,
					selectedIds,
					undefined,
					now
				);
				if (!result.restockedCount) return null;
				const singleName =
					selectedIds?.length === 1
						? previous.pantry.find((item) => item.id === selectedIds[0])?.name
						: undefined;
				const message = singleName
					? result.addedCount
						? `${singleName} added to your shopping list.`
						: result.updatedCount
							? `Updated ${singleName} on your shopping list.`
							: `${singleName} is already on your shopping list.`
					: result.addedCount && result.updatedCount
						? `Added ${result.addedCount} and updated ${result.updatedCount} low-stock item${result.updatedCount === 1 ? '' : 's'} on your shopping list.`
						: result.addedCount
							? `${result.addedCount} low-stock item${result.addedCount === 1 ? '' : 's'} added to your shopping list.`
							: result.updatedCount
								? `Updated ${result.updatedCount} low-stock item${result.updatedCount === 1 ? '' : 's'} on your shopping list.`
								: 'Low-stock items are already covered on your shopping list.';
				return { pantry: result.pantry, shopping: result.shopping, message };
			},
			staleMessage: 'Your kitchen changed again. Review the current items before editing.'
		});
		if (!applied) return;
		if (page === 'pantry') {
			const survivingIds = sortPantryItems(
				filterPantryItems(
					kitchen.pantry,
					{
						query: pantryQuery,
						category: pantryCategory,
						expiry: pantryFilter,
						stock: pantryStock
					},
					now
				),
				pantrySort
			).map((entry) => entry.id);
			const nextRowId = resolveNextSurvivingRowId(previousVisibleIds, targetId, survivingIds);
			await tick();
			const doc = activeFocusDoc();
			if (selectedIds?.length || hasLostFocus(doc)) {
				focusFirstMatching(pantryFocusSelectors(nextRowId, 'restock'), doc);
			}
		}
	}
	async function discardExpiredPantryItemsHandler(selectedIds?: string[]) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const now = currentCalendarNow();
		const previousVisibleIds = page === 'pantry' ? visiblePantry.map((entry) => entry.id) : [];
		const targetId =
			selectedIds?.[0] ??
			kitchen.pantry.find(
				(item) =>
					previousVisibleIds.includes(item.id) &&
					Number.isFinite(item.quantity) &&
					item.quantity > 0 &&
					expiryStatus(item.expires, now) === 'expired'
			)?.id ??
			'';
		const applied = applyPantryShoppingMutation({
			refreshScopes: true,
			mutate: (previous) => {
				const result = discardExpiredPantryItems(previous.pantry, selectedIds, now);
				if (!result.discardedCount) return null;
				const singleName =
					selectedIds?.length === 1
						? previous.pantry.find((item) => item.id === selectedIds[0])?.name
						: undefined;
				const message = singleName
					? `Discarded expired ${singleName}.`
					: `Discarded ${result.discardedCount} expired item${result.discardedCount === 1 ? '' : 's'}.`;
				return { pantry: result.pantry, shopping: previous.shopping, message };
			}
		});
		if (!applied) return;
		if (page === 'pantry') {
			const survivingIds = visiblePantry.map((entry) => entry.id);
			if (!survivingIds.length) announcePantryFilter();
			const nextRowId = resolveNextSurvivingRowId(previousVisibleIds, targetId, survivingIds);
			await tick();
			const doc = activeFocusDoc();
			if (selectedIds?.length || hasLostFocus(doc)) {
				focusFirstMatching(pantryFocusSelectors(nextRowId, 'edit'), doc);
			}
		}
	}
	async function batchRestockPantryItems(selectedIds: string[]) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		if (!selectedIds.length) return;
		const now = currentCalendarNow();
		const targetStore =
			shoppingStoreFilter === 'all'
				? undefined
				: shoppingStoreFilter === UNASSIGNED_SHOPPING_STORE
					? UNASSIGNED_SHOPPING_STORE
					: shoppingStoreOptions.find((option) => option.key === shoppingStoreFilter)?.label;
		applyPantryShoppingMutation({
			mutate: (previous) => {
				const result = restockSelectedPantryItems(
					previous.pantry,
					previous.shopping,
					selectedIds,
					undefined,
					now,
					targetStore
				);
				if (!result.restockedCount) return null;
				const message = result.addedCount
					? `Added ${result.addedCount} pantry item${result.addedCount === 1 ? '' : 's'} to your shopping list.`
					: result.restockedCount === 1
						? 'Selected pantry item is already on your shopping list.'
						: 'Selected pantry items are already on your shopping list.';
				return { pantry: result.pantry, shopping: result.shopping, message };
			},
			staleMessage: 'Your kitchen changed again. Review the current items before editing.'
		});
	}
	async function batchRecategorizePantryItems(selectedIds: string[], category: string) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const normalized = category.trim().slice(0, 100);
		if (!selectedIds.length || !normalized) return;
		const applied = applyPantryShoppingMutation({
			mutate: (previous) => {
				const result = recategorizePantryItems(previous.pantry, selectedIds, normalized);
				if (!result.updatedCount) return null;
				const message = `Moved ${result.updatedCount} pantry item${result.updatedCount === 1 ? '' : 's'} to ${normalized}.`;
				return { pantry: result.pantry, shopping: previous.shopping, message };
			},
			staleMessage: 'Your kitchen changed again. Review the current items before editing.'
		});
		if (!applied) return;
		const targetKey = normalized.toLowerCase();
		if (collapsedPantryCategories[targetKey]) {
			const next = { ...collapsedPantryCategories };
			delete next[targetKey];
			collapsedPantryCategories = next;
		}
	}
	async function batchSetPantryItemsStock(selectedIds: string[], inStock: boolean) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		if (!selectedIds.length) return;
		const now = currentCalendarNow();
		applyPantryShoppingMutation({
			refreshScopes: true,
			mutate: (previous) => {
				const result = setPantryItemsStock(previous.pantry, selectedIds, inStock, now);
				if (!result.updatedCount) return null;
				const message = `Marked ${result.updatedCount} pantry item${result.updatedCount === 1 ? '' : 's'} ${inStock ? 'in stock' : 'out of stock'}.`;
				return { pantry: result.pantry, shopping: previous.shopping, message };
			},
			staleMessage: 'Your kitchen changed again. Review the current items before editing.'
		});
	}
	async function batchDeletePantryItems(selectedIds: string[]) {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		if (!selectedIds.length) return;
		const previousVisibleIds = page === 'pantry' ? visiblePantry.map((entry) => entry.id) : [];
		const selectedSet = new Set(selectedIds);
		const targetId = previousVisibleIds.find((id) => selectedSet.has(id)) ?? selectedIds[0] ?? '';
		const applied = applyPantryShoppingMutation({
			refreshScopes: true,
			mutate: (previous) => {
				const result = deletePantryItems(previous.pantry, selectedIds);
				if (!result.deletedCount) return null;
				const message = `Removed ${result.deletedCount} pantry item${result.deletedCount === 1 ? '' : 's'}.`;
				return { pantry: result.pantry, shopping: previous.shopping, message };
			},
			staleMessage: 'Your kitchen changed again. Review the current items before editing.'
		});
		if (!applied) return;
		const nextSelected: Record<string, boolean> = {};
		for (const id of Object.keys(selectedPantryIds)) {
			if (!selectedSet.has(id) && selectedPantryIds[id]) nextSelected[id] = true;
		}
		selectedPantryIds = nextSelected;
		batchPantryCategoryMenuOpen = false;
		if (page === 'pantry') {
			const survivingIds = visiblePantry.map((entry) => entry.id);
			if (!survivingIds.length) announcePantryFilter();
			const nextRowId = resolveNextSurvivingRowId(previousVisibleIds, targetId, survivingIds);
			await tick();
			focusFirstMatching(
				pantryFocusSelectors(nextRowId, selectingPantry ? 'select' : 'edit'),
				activeFocusDoc()
			);
		}
	}
	function useFirstIngredients(items: AppState['pantry']) {
		commitInlineEdits();
		const targetIds = new Set(items.map((item) => item.id));
		const now = currentCalendarNow();
		const targets = kitchen.pantry.filter(
			(item) =>
				targetIds.has(item.id) &&
				expiryStatus(item.expires, now) === 'soon' &&
				Number.isFinite(item.quantity) &&
				item.quantity > 0 &&
				item.name.trim()
		);
		if (!targets.length) return;
		const names = targets.map((item) => item.name.trim());
		prompt = buildUseFirstPrompt(names);
		if (generatedBatch.reviewing) generatedBatch.reviewing = false;
		priorityPantryIds = targets.map((item) => item.id);
		query = '';
		selectedTags = [];
		selectedCuisine = '';
		ratingFilter = 'any';
		maxTime = null;
		selectedPresets = [];
		cookStatus = 'all';
		pantryOnly = true;
		pantryReadiness = 'any';
		requestFilterTabScroll(PANTRY_FILTER);
		filter = DEFAULT_RECIPE_FILTER;
		navigate('discover');
	}
	function cookFromPantry() {
		if (!requireActiveHouseholdSession()) return;
		commitInlineEdits();
		const stockedNames = kitchen.pantry
			.filter((item) => isStockedPantryLot(item) && item.name.trim())
			.map((item) => item.name.trim());
		prompt = buildCookFromPantryPrompt(stockedNames);
		if (generatedBatch.reviewing) generatedBatch.reviewing = false;
		priorityPantryIds = [];
		query = '';
		selectedTags = [];
		selectedCuisine = '';
		ratingFilter = 'any';
		maxTime = null;
		selectedPresets = [];
		cookStatus = 'all';
		pantryOnly = true;
		pantryReadiness = 'any';
		requestFilterTabScroll(PANTRY_FILTER);
		filter = DEFAULT_RECIPE_FILTER;
		navigate('discover');
	}
	async function addMeal(event?: SubmitEvent) {
		event?.preventDefault();
		if (!requireActiveHouseholdSession()) return;
		if (planningNote && !plannedRecipeId) {
			if (!isMealSlot(mealSlot)) return;
			const minDate = minPlannerMealDate(dateKey(new Date()));
			if (validateMealNote(mealNote) || validateMealDate(mealDate, minDate)) {
				await focusInvalidMealField();
				return;
			}
			if (!hasPlannerMealCapacity(kitchen.meals.length, MAX_MEALS)) {
				notify(MEAL_STORAGE_LIMIT_MESSAGE);
				return;
			}
			const scheduledDate = mealDate;
			const result = schedulePlannedMeal(kitchen, {
				date: scheduledDate,
				slot: mealSlot,
				note: mealNote.trim()
			});
			if (result.status !== 'scheduled') {
				await focusInvalidMealField();
				return;
			}
			formSubmitted = false;
			const created = result.meal;
			kitchen = result.state;
			const savedMeal = kitchen.meals.find((entry) => entry.id === created.id);
			const appliedSnapshot: Meal | null = savedMeal ? { ...$state.snapshot(savedMeal) } : null;
			finishScheduledMeal(scheduledDate);
			notify('Note scheduled.', () => {
				const restored = undoScheduledMeal(kitchen, appliedSnapshot);
				if (restored) {
					kitchen = restored;
					refreshActiveScopes();
					pruneEditingShoppingState();
				} else {
					notify(MEAL_PLAN_CHANGED_MESSAGE);
				}
			});
			return;
		}
		const targetRecipe = plannedRecipe;
		if (!targetRecipe) {
			if (plannedRecipeId || modal === 'plan') {
				formSubmitted = false;
				resetMealDialogState();
				openModal('');
				notify('That recipe is no longer in your kitchen.');
			}
			return;
		}
		if (!isMealSlot(mealSlot)) return;
		const minDate = minPlannerMealDate(dateKey(new Date()));
		if (!hasValidMealForm(plannedServings, minDate)) {
			await focusInvalidMealField();
			return;
		}
		if (!hasPlannerMealCapacity(kitchen.meals.length, MAX_MEALS)) {
			notify(MEAL_STORAGE_LIMIT_MESSAGE);
			return;
		}
		const scheduledDate = mealDate;
		const trimmedNote = mealNote.trim();
		const result = schedulePlannedMeal(kitchen, {
			recipeId: targetRecipe.id,
			date: scheduledDate,
			slot: mealSlot,
			servings: Math.round(plannedServings),
			...(trimmedNote ? { note: trimmedNote } : {})
		});
		if (result.status !== 'scheduled') {
			await focusInvalidMealField();
			return;
		}
		formSubmitted = false;
		const created = result.meal;
		kitchen = result.state;
		refreshActiveScopes();
		const savedMeal = kitchen.meals.find((entry) => entry.id === created.id);
		const appliedSnapshot: Meal | null = savedMeal ? { ...$state.snapshot(savedMeal) } : null;
		finishScheduledMeal(scheduledDate);
		notify('Meal scheduled.', () => {
			const restored = undoScheduledMeal(kitchen, appliedSnapshot);
			if (restored) {
				kitchen = restored;
				refreshActiveScopes();
				pruneEditingShoppingState();
			} else {
				notify(MEAL_PLAN_CHANGED_MESSAGE);
			}
		});
	}
	function clearActiveInvite() {
		currentInviteId = '';
		inviteCode = '';
		inviteCopied = false;
		confirmCloseUncopiedInvite = false;
	}
	function applyHouseholdRoster(data: {
		name?: string;
		members?: HouseholdMember[];
		invites?: HouseholdInvite[];
		canManage?: boolean;
	}) {
		const nextName =
			typeof data.name === 'string' && data.name.trim()
				? data.name.trim()
				: (user?.householdName ?? '');
		householdName = nextName;
		householdNameDraft = nextName;
		householdRenameSubmitted = false;
		householdRenameError = '';
		if (user && nextName && user.householdName !== nextName) {
			user = { ...user, householdName: nextName };
		}
		members = data.members ?? [];
		householdInvites = data.invites ?? [];
		canManageHousehold = Boolean(data.canManage);
		if (
			currentInviteId &&
			!householdInvites.some((invite) => invite.inviteId === currentInviteId)
		) {
			clearActiveInvite();
		}
		if (
			confirmingInviteId &&
			(!canManageHousehold ||
				!householdInvites.some((invite) => invite.inviteId === confirmingInviteId))
		) {
			confirmingInviteId = '';
		}
	}
	async function saveHouseholdName(event?: Event) {
		event?.preventDefault?.();
		if (!canManageHousehold || householdBusy) return;
		householdRenameError = '';
		if (validateHouseholdName(householdNameDraft)) {
			householdRenameSubmitted = true;
			await tick();
			focusFirstInvalid(householdRenameFormEl);
			return;
		}
		householdRenameSubmitted = false;
		const trimmed = householdNameDraft.trim();
		if (householdName && trimmed === householdName.trim()) return;
		householdBusy = true;
		try {
			const data = await request('/api/household', {
				action: 'rename',
				name: trimmed
			});
			applyHouseholdRoster(data);
			notify('Household name updated.');
		} catch (e) {
			householdRenameError = (e as Error).message;
			await tick();
			focusFirstInvalid(householdRenameFormEl);
		} finally {
			householdBusy = false;
		}
	}
	async function refreshHousehold() {
		if (!requireActiveHouseholdSession()) return { members: [], invites: [], canManage: false };
		const data = await request('/api/household');
		applyHouseholdRoster(data);
		return data;
	}
	async function runHouseholdMutation(action: () => Promise<unknown>) {
		householdBusy = true;
		error = '';
		try {
			await action();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	async function household() {
		mobileNav = false;
		if (!requireActiveHouseholdSession()) return;
		if (!user) {
			pendingAIContinuation = null;
			pendingVoiceContinuation = null;
			const shouldAnnounceGuidance = installationAuthMode === 'local';
			openAuthentication();
			if (modal === 'auth') {
				resumeDialog = 'household';
				if (shouldAnnounceGuidance) {
					notify('Sign in or create an account to manage your household or enter an invite code.');
				}
			}
			return;
		}
		openModal('household');
		await runHouseholdMutation(refreshHousehold);
	}
	async function invite() {
		if (!requireActiveHouseholdSession()) return;
		if (!canManageHousehold || householdBusy) return;
		await runHouseholdMutation(async () => {
			const result = await request('/api/household', { action: 'createInvite' });
			inviteCode = result.inviteCode;
			currentInviteId = result.inviteId;
			inviteCopied = false;
			confirmCloseUncopiedInvite = false;
			await refreshHousehold();
			notify('Invite ready. Share it with someone you cook with.');
		});
	}
	function askRevokeInvite(inviteId: string) {
		if (!canManageHousehold || householdBusy) return;
		if (!householdInvites.some((invite) => invite.inviteId === inviteId)) return;
		confirmingInviteId = inviteId;
		error = '';
	}
	function cancelRevokeInvite() {
		if (householdBusy) return;
		confirmingInviteId = '';
	}
	function copyHouseholdInvite() {
		if (!inviteCode) return;
		navigator.clipboard
			.writeText(inviteCode)
			.then(() => {
				inviteCopied = true;
				confirmCloseUncopiedInvite = false;
				notify('Invite code copied.');
			})
			.catch(() => {
				notify('Select and copy the code manually.');
			});
	}
	async function promptUncopiedInviteClose() {
		confirmCloseUncopiedInvite = true;
		await tick();
		inviteGuardBannerEl?.focus();
	}
	function closeHouseholdWithoutCopyingInvite() {
		confirmCloseUncopiedInvite = false;
		clearActiveInvite();
		closeDialog();
	}
	async function revokeInvite(inviteId: string) {
		if (!canManageHousehold || householdBusy) return;
		await runHouseholdMutation(async () => {
			await request('/api/household', { action: 'revokeInvite', inviteId });
			if (currentInviteId === inviteId) {
				clearActiveInvite();
			}
			if (confirmingInviteId === inviteId) {
				confirmingInviteId = '';
			}
			await refreshHousehold();
			notify('Invitation revoked.');
		});
	}
	function askRemoveMember(member: HouseholdMember) {
		if (householdBusy || !canManageHousehold || member.role === 'owner' || member.id === user?.id)
			return;
		confirmingInviteId = '';
		memberToRemove = member;
		parentModal = modal === 'household' ? 'household' : '';
		openModal('removeMember');
		error = '';
	}
	async function confirmRemoveMember() {
		if (householdBusy || !canManageHousehold || !memberToRemove) return;
		const memberId = memberToRemove.id;
		await runHouseholdMutation(async () => {
			await request('/api/household', {
				action: 'removeMember',
				memberId
			});
			await refreshHousehold();
			parentModal = '';
			modal = 'household';
			memberToRemove = null;
			notify('Member removed from the household.');
		});
	}
	async function openLeaveHousehold() {
		if (householdBusy) return;
		mobileNav = false;
		if (!user) {
			openAuthentication();
			return;
		}
		const openedFromHousehold = modal === 'household';
		const trigger = activeFocusedElement();
		error = '';
		householdBusy = true;
		try {
			const data = await refreshHousehold();
			if ((data.members ?? []).length <= 1) {
				parentModal = '';
				openModal('household', trigger);
				notify('You already have your own personal kitchen.');
			} else {
				parentModal = openedFromHousehold ? 'household' : '';
				openModal('leave', trigger);
			}
		} catch (e) {
			parentModal = '';
			openModal('household', trigger);
			error = (e as Error).message;
		} finally {
			householdBusy = false;
		}
	}
	async function executeHouseholdTransition(
		mutateHousehold: () => Promise<{
			name?: string;
			user?: User | null;
			state?: AppState | null;
			etag?: string | null;
			members?: HouseholdMember[];
			invites?: HouseholdInvite[];
			canManage?: boolean;
		}>,
		options?: {
			allowUnsynced?: boolean;
			beforeClearContext?: () => void;
			afterMutated?: () => void;
		}
	) {
		let mutated = false;
		let rosterApplied = false;
		const departingUser = user ? ($state.snapshot(user) as User) : null;
		cancelAllAIWorkflows();
		syncing = true;
		try {
			clearTimeout(saveTimer);
			await flushKitchen({ allowUnsynced: options?.allowUnsynced });
			if (
				departingUser &&
				(!user || user.id !== departingUser.id || user.householdId !== departingUser.householdId)
			) {
				throw Object.assign(new Error(IDENTITY_MISMATCH_MESSAGE), {
					status: 409,
					code: IDENTITY_MISMATCH_CODE
				});
			}
			pendingUnsyncedExit = null;
			await runHouseholdTransition({
				mutateHousehold,
				onMutated: () => {
					mutated = true;
					clearTimeout(saveTimer);
					kitchenPersistence?.cancel();
					cancelAllAIWorkflows();
					pantryInput = '';
					pantryExpires = '';
					stagedScanItems = [];
					statusStore.reset();
					options?.beforeClearContext?.();
					kitchenSync?.clearContext();
					abortCoverRestore(true);
					void clearCachedCovers();
					voiceController.clearSession(false);
					voiceController.resetShoppingDraft();
					pantryInput = '';
					pantryExpires = '';
					importSession = emptyImportSession();
					shoppingText = '';
					resumeDialog = '';
					clearOnlineSearchState();
					clearPendingAIState();
					clearAIConnectionState();
					clearHouseholdViewState();
					resetPantryFilters();
					stateEtag = null;
					kitchen = createNewUserState();
					markKitchenClean();
					joinCode = '';
					clearActiveInvite();
					confirmingInviteId = '';
					options?.afterMutated?.();
				},
				refreshAuth: () => refreshAuth({ preserveHouseholdRoster: rosterApplied }),
				fetchState: () => request('/api/state'),
				adoptState: (data) => adoptKitchen(data.state || createNewUserState(), data.etag),
				applyRoster: (roster) => {
					applyHouseholdRoster(roster);
					rosterApplied = true;
				},
				adoptBundledTransition: ({ user: nextUser, state, etag }) => {
					abortCoverRestore(true);
					user = nextUser;
					clearSessionExpired();
					syncEditable = false;
					syncStatusOwner(true);
					showStarter = false;
					kitchenLoaded = true;
					kitchenSync?.prepare(nextUser);
					adoptKitchen(state, etag);
					saveLastAccount(nextUser);
				}
			});
		} catch (e) {
			if (mutated) modal = 'household';
			throw e;
		} finally {
			syncing = false;
		}
	}
	async function join(
		eventOrConfirm?: SubmitEvent | boolean,
		options?: { discardUnsynced?: boolean }
	) {
		if (
			eventOrConfirm &&
			typeof eventOrConfirm === 'object' &&
			'preventDefault' in eventOrConfirm
		) {
			eventOrConfirm.preventDefault();
		}
		if (householdBusy) return;
		const confirmed = eventOrConfirm === true;
		const discardUnsynced = Boolean(
			options?.discardUnsynced || (confirmed && joinDiscardConfirmed)
		);
		const departingUser = user ? ($state.snapshot(user) as User) : null;
		error = '';
		if (validateInviteCode(joinCode)) {
			if (modal !== 'household') modal = 'household';
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		if (householdLocked) {
			requireActiveHouseholdSession();
			return;
		}
		formSubmitted = false;
		householdBusy = true;
		try {
			await executeHouseholdTransition(
				() =>
					request('/api/household', {
						action: 'join',
						code: joinCode.trim(),
						...(confirmed ? { confirmReplace: true } : {})
					}),
				{
					allowUnsynced: discardUnsynced,
					beforeClearContext: () => {
						if (discardUnsynced && departingUser) {
							kitchenSync?.discardPending?.(departingUser);
						}
						joinDiscardConfirmed = false;
					}
				}
			);
			parentModal = '';
			modal = 'household';
			notify('Welcome to your shared kitchen.');
		} catch (e) {
			if (isUnsyncedChangesError(e)) {
				pendingUnsyncedExit = { kind: 'join', confirmJoinReplace: confirmed };
				error = '';
				scheduleAutoSyncIfReady();
				return;
			}
			const err = e as Error & {
				status?: number;
				code?: string;
				householdName?: string;
				ownerName?: string;
			};
			if (!confirmed && err.status === 409 && err.code === 'confirm_replace') {
				error = '';
				joinDiscardConfirmed = discardUnsynced;
				pendingUnsyncedExit = null;
				pendingJoinTarget = {
					householdName: err.householdName ?? '',
					ownerName: err.ownerName ?? ''
				};
				parentModal =
					modal === 'household' ? 'household' : modal === 'confirmJoin' ? parentModal : '';
				modal = 'confirmJoin';
				scheduleAutoSyncIfReady();
				return;
			}
			joinDiscardConfirmed = false;
			if (isIdentityMismatch(err.status ?? 0, err.code)) {
				pendingUnsyncedExit = null;
			}
			error = err.message;
			if (modal === 'household') {
				await tick();
				focusFirstInvalid(dialogFormEl);
			}
		} finally {
			householdBusy = false;
		}
	}
	async function refreshNutrition() {
		if (!requireActiveHouseholdSession()) return;
		if (!selected || nutritionBusy) return;
		const targetId = selected.id;
		const targetMealId = selectedMealId;
		const targetServings = selectedMealServings;
		selectedDetailTab = 'nutrition';
		const continuation: PendingAIContinuation = {
			kind: 'nutrition',
			recipeId: targetId,
			...(targetMealId ? { mealId: targetMealId } : {}),
			servings: targetServings
		};
		const reservedAttempt = nutritionWorkflow.reserve();
		const isAttemptReserved = () =>
			nutritionWorkflow.isReserved(reservedAttempt) &&
			selected?.id === targetId &&
			!isRecipeDetailInert(modal, editingRecipe);
		if (!(await needAI(continuation, isAttemptReserved))) {
			if (nutritionWorkflow.isReserved(reservedAttempt)) {
				nutritionWorkflow.cancel();
			}
			return;
		}
		const target = kitchen.recipes.find((item) => item.id === targetId);
		if (!isAttemptReserved() || !target) {
			nutritionWorkflow.cancel();
			return;
		}
		const owner = snapshotWorkflowOwner(user);
		if (!owner) {
			nutritionWorkflow.cancel();
			return;
		}
		const requested = cloneRecipe($state.snapshot(target));
		const attempt = nutritionWorkflow.start(owner, targetId, reservedAttempt);
		if (!attempt) return;
		try {
			const result = await ai('nutrition', { recipe: requested }, attempt.signal, continuation);
			if (
				!nutritionWorkflow.isCurrent(attempt, user) ||
				selected?.id !== targetId ||
				isRecipeDetailInert(modal, editingRecipe)
			) {
				return;
			}
			const rawNutrition =
				result &&
				typeof result === 'object' &&
				'nutrition' in result &&
				(result as { nutrition?: unknown }).nutrition !== undefined
					? (result as { nutrition: unknown }).nutrition
					: result;
			const parsed = parseNutritionEstimate(rawNutrition);
			if (!parsed) {
				throw new Error('The AI nutrition estimate did not match the expected format.');
			}
			const updated = applyNutritionRefresh(kitchen.recipes, targetId, requested, parsed);
			if (!updated) return;
			if (updated.applied) {
				const requestedSnapshot: NutritionRefreshSnapshot = {
					servings: requested.servings,
					ingredients: requested.ingredients.map((item) => ({ ...item })),
					nutrition: { ...requested.nutrition },
					...(requested.nutritionStale !== undefined
						? { nutritionStale: requested.nutritionStale }
						: {})
				};
				pendingNutrition = {
					recipeId: targetId,
					nutrition: parsed,
					requested: requestedSnapshot
				};
				if (pendingAIContinuation?.kind === 'nutrition') pendingAIContinuation = null;
			} else {
				if (updated.recipes !== kitchen.recipes) kitchen.recipes = updated.recipes;
				notify(
					updated.reason === 'nutrition-changed'
						? 'Nutrition changed while refreshing. Kept newer nutrition values.'
						: 'Ingredients or servings changed while refreshing. Refresh nutrition again.'
				);
			}
		} catch (e) {
			if (
				isAISetupRedirectError(e) ||
				!nutritionWorkflow.isCurrent(attempt, user) ||
				(e as { name?: string })?.name === 'AbortError' ||
				selected?.id !== targetId ||
				isRecipeDetailInert(modal, editingRecipe)
			) {
				return;
			}
			notify((e as Error).message || 'Could not estimate nutrition.');
		} finally {
			nutritionWorkflow.finish(attempt.id);
		}
	}
	function discardStagedNutrition() {
		pendingNutrition = null;
	}
	function applyStagedNutrition() {
		if (!requireActiveHouseholdSession()) return;
		if (!pendingNutrition) return;
		const { recipeId, nutrition, requested } = $state.snapshot(pendingNutrition);
		let applied: ReturnType<typeof applyApprovedNutrition>;
		try {
			applied = applyApprovedNutrition($state.snapshot(kitchen), recipeId, nutrition, requested);
		} catch (e) {
			const staleError = e as Error & {
				reason?: 'quantities-changed' | 'nutrition-changed';
				nextRecipes?: Recipe[];
			};
			if (staleError.reason) {
				pendingNutrition = null;
				if (staleError.reason === 'quantities-changed' && staleError.nextRecipes) {
					const liveRecipe = kitchen.recipes.find((item) => item.id === recipeId);
					if (liveRecipe && liveRecipe.nutritionStale !== true) {
						kitchen.recipes = staleError.nextRecipes;
					}
				}
			}
			notify(staleError.message);
			return;
		}
		kitchen.recipes = applied.nextRecipes;
		pendingNutrition = null;
		notify('Nutrition estimate updated, per serving.', () => {
			const rolledBack = applied.rollback($state.snapshot(kitchen));
			if (!rolledBack.ok) {
				notify('Your kitchen changed again. Review the current values before editing.');
				return;
			}
			replaceKitchen(rolledBack.kitchen);
			if (selectedId === recipeId && kitchen.recipes.some((item) => item.id === recipeId)) {
				pendingNutrition = {
					recipeId,
					nutrition: { ...rolledBack.nutrition },
					requested
				};
			}
		});
	}
	let recipeImport = $state<RecipeImportType>();
	function finishSettings() {
		if (modal !== 'settings') return;
		if (
			connectionActive ||
			connectionPoll?.active ||
			connectionPopup ||
			chatGPTDevice ||
			chatGPTAuthorizationUrl
		) {
			void cancelChatGPTDevice();
		}
		const exit = resolveContinuationDialogExit({
			modal: 'settings',
			intent: 'confirm',
			continuation: pendingAIContinuation,
			aiReady: Boolean(pendingAIContinuation) && isAIReady()
		});
		if (exit.action === 'dismiss' && hostFallbackForcedPersonal && !hasPersonalAIReady()) {
			kitchen.preferences.usePersonalAI = undefined;
		}
		hostFallbackForcedPersonal = false;
		pendingSettingsDiscard = null;
		parentModal = '';
		resetAccountForms(user);
		formSubmitted = false;
		error = '';
		pendingUnsyncedExit = null;
		joinDiscardConfirmed = false;
		if (exit.action === 'resume') {
			void restoreAIContinuation();
		} else if (exit.action === 'dismiss') {
			dismissAIContinuation();
		} else {
			const voiceClosed = resolveClosedVoiceContinuation('settings', pendingVoiceContinuation);
			pendingVoiceContinuation = voiceClosed.continuation;
			if (voiceClosed.handled) {
				resumeDialog = '';
				openModal(voiceClosed.modal);
				if (voiceClosed.navigateShopping && page !== 'shopping') navigate('shopping');
			} else {
				const resolved = resolveClosedDialog('settings', resumeDialog);
				resumeDialog = resolved.resumeDialog;
				openModal(resolved.modal);
			}
		}
	}
	function applyClosedModalState(next: ReturnType<typeof closeModalDialog<HouseholdMember>>) {
		const closingModal = modal;
		if (closingModal === 'auth' || closingModal === 'import') {
			clearSessionImportClip(safeBrowserStorage('sessionStorage'));
		}
		if (closingModal === 'pantry') {
			abortStagedScanPreview();
		}
		if (closingModal === 'generate') {
			const wasGenerating = generateWorkflow.cancel();
			if (generatedBatch.reviewing) {
				generatedBatch.reviewing = false;
			}
			if (!wasGenerating && generatedBatch.candidates.length === 0) {
				prompt = '';
			}
		} else if (closingModal === 'search') {
			searchWorkflow.cancel();
			if (searchResults.length > 0) {
				searchQuery = searchedQuery;
			} else {
				searchQuery = '';
				searchedQuery = '';
				hasSearchedOnline = false;
			}
		}
		if (nutritionBusy) {
			cancelNutrition(closingModal === 'plan');
		}
		if (
			closingModal === 'settings' &&
			(connectionActive ||
				connectionPoll?.active ||
				connectionPopup ||
				chatGPTDevice ||
				chatGPTAuthorizationUrl)
		) {
			void cancelChatGPTDevice();
		}
		if (
			closingModal === 'plan' ||
			closingModal === 'pickRecipe' ||
			closingModal === 'editMeal' ||
			closingModal === 'cookMeal'
		) {
			resetMealDialogState();
		}
		if (closingModal === 'export') pendingExport = null;
		if (closingModal === 'generate') resetGenerateDraft();
		if (closingModal === 'household') clearActiveInvite();
		if (closingModal === 'delete') deletePassword = '';
		if (closingModal === 'settings') {
			if (hostFallbackForcedPersonal && !hasPersonalAIReady()) {
				kitchen.preferences.usePersonalAI = undefined;
			}
			hostFallbackForcedPersonal = false;
			pendingSettingsDiscard = null;
			resetBackupImportDialogState();
			resetAccountForms(user);
			settingsFocusTarget = false;
			aiSettingsTouched = false;
			voiceSettingsTouched = false;
			lastSettingsModal = '';
		}
		if (isVoiceDialog(closingModal) && voice.target === closingModal) {
			voiceController.clearSession(false);
		}
		plannedRecipeId = next.plannedRecipeId;
		editingMealId = next.editingMealId;
		cookingMealId = next.cookingMealId;
		recipeToDeleteId = next.recipeToDeleteId;
		if (closingModal === 'deleteBatchRecipes') batchDeleteRecipeIds = [];
		memberToRemove = next.memberToRemove;
		inviteCode = next.inviteCode;
		currentInviteId = next.currentInviteId;
		confirmingInviteId = '';
		formSubmitted = false;
		settingsSubmitted = false;
		authErrorStatus = null;
		error = '';
		pendingUnsyncedExit = null;
		joinDiscardConfirmed = false;
		cliRecoverCopied = false;
		clearTimeout(cliRecoverCopyTimer);
		if (closingModal === 'onboarding') {
			dismissOnboarding();
		} else {
			parentModal = next.parentModal ?? '';
			const exit = resolveContinuationDialogExit({
				modal: closingModal,
				intent: 'dismiss',
				continuation: pendingAIContinuation,
				aiReady: false
			});
			if (exit.action === 'return-to-login') {
				authMode = 'login';
				openModal('auth');
			} else if (exit.action === 'return-to-settings') {
				openModal('settings');
			} else if (exit.action === 'dismiss') {
				dismissAIContinuation();
			} else if (closingModal === 'import' && importFromSearch) {
				importFromSearch = false;
				autoStartImport = false;
				resumeDialog = '';
				openModal('search');
			} else if (closingModal) {
				if (closingModal === 'import') {
					importFromSearch = false;
					autoStartImport = false;
				}
				const voiceClosed = resolveClosedVoiceContinuation(closingModal, pendingVoiceContinuation);
				pendingVoiceContinuation = voiceClosed.continuation;
				if (voiceClosed.handled) {
					resumeDialog = '';
					if (next.onboardingStatus) kitchen.preferences.onboardingStatus = next.onboardingStatus;
					openModal(voiceClosed.modal);
					if (voiceClosed.navigateShopping && page !== 'shopping') navigate('shopping');
				} else {
					resumeDialog = next.resumeDialog;
					if (next.onboardingStatus) kitchen.preferences.onboardingStatus = next.onboardingStatus;
					openModal(next.modal);
					if (next.modal === 'household' && user) {
						void runHouseholdMutation(refreshHousehold);
					}
				}
			}
		}
	}
	function closeDialog() {
		if (modal === 'settings' && accountFormsDirty) {
			void promptSettingsDiscard('dismiss');
			return;
		}
		if (modal === 'household' && inviteCode && !inviteCopied) {
			void promptUncopiedInviteClose();
			return;
		}
		applyClosedModalState(
			closeModalDialog({
				modal,
				parentModal,
				selectedId,
				selectedMealServings,
				plannedRecipeId,
				recipeToDeleteId,
				editingMealId,
				cookingMealId,
				memberToRemove,
				inviteCode,
				currentInviteId,
				resumeDialog,
				signedIn: Boolean(user),
				onboardingStatus: kitchen.preferences.onboardingStatus
			})
		);
	}
	function isInsideShoppingRange(node: unknown): boolean {
		if (!node || typeof node !== 'object') return false;
		if (
			shoppingRangeFormEl &&
			(node === shoppingRangeFormEl ||
				(typeof shoppingRangeFormEl.contains === 'function' &&
					shoppingRangeFormEl.contains(node as Node)))
		) {
			return true;
		}
		const candidate = node as { closest?: (selector: string) => unknown };
		return (
			typeof candidate.closest === 'function' &&
			Boolean(candidate.closest('#planner-shopping-range, #shopping-scope-range'))
		);
	}
	function isFocusInShoppingRange(eventTarget?: unknown): boolean {
		if (isInsideShoppingRange(eventTarget)) return true;
		const active = typeof document !== 'undefined' ? document.activeElement : null;
		return isInsideShoppingRange(active);
	}
	function isInsideWeekServings(node: unknown): boolean {
		if (!node || typeof node !== 'object') return false;
		if (
			weekServingsFormEl &&
			(node === weekServingsFormEl ||
				(typeof weekServingsFormEl.contains === 'function' &&
					weekServingsFormEl.contains(node as Node)))
		) {
			return true;
		}
		const candidate = node as { closest?: (selector: string) => unknown };
		return (
			typeof candidate.closest === 'function' &&
			Boolean(candidate.closest('#planner-week-servings'))
		);
	}
	function isFocusInWeekServings(eventTarget?: unknown): boolean {
		if (isInsideWeekServings(eventTarget)) return true;
		const active = typeof document !== 'undefined' ? document.activeElement : null;
		return isInsideWeekServings(active);
	}
	function isInsideMenusPanel(node: unknown): boolean {
		if (!node || typeof node !== 'object') return false;
		if (
			menusPanelEl &&
			(node === menusPanelEl ||
				(typeof menusPanelEl.contains === 'function' && menusPanelEl.contains(node as Node)))
		) {
			return true;
		}
		const candidate = node as { closest?: (selector: string) => unknown };
		return (
			typeof candidate.closest === 'function' && Boolean(candidate.closest('#planner-menus-panel'))
		);
	}
	function isFocusInMenusPanel(eventTarget?: unknown): boolean {
		if (isInsideMenusPanel(eventTarget)) return true;
		const active = typeof document !== 'undefined' ? document.activeElement : null;
		return isInsideMenusPanel(active);
	}
	function requestModalClose() {
		if (modal === 'import' && typeof recipeImport?.requestClose === 'function') {
			void recipeImport.requestClose();
			return;
		}
		closeDialog();
	}
	function handleModalEscape(event: KeyboardEvent) {
		if (modal === 'import') {
			if (recipeImport?.handleEscape) {
				recipeImport.handleEscape(event);
				return;
			}
			if (typeof recipeImport?.requestClose === 'function') {
				event.preventDefault();
				void recipeImport.requestClose();
				return;
			}
		}
		event.preventDefault();
		closeDialog();
	}
	function handleWindowFocusIn(e: FocusEvent) {
		handleToastWindowFocusIn(e);
	}
	function handleWindowKeydown(
		e: Pick<KeyboardEvent, 'key' | 'defaultPrevented'> & {
			target?: unknown;
			preventDefault?: () => void;
		}
	) {
		if (e.key !== 'Escape' || e.defaultPrevented) return;
		const activeToast = statusStore.state.toast;
		if (activeToast && isFocusInToast(e.target)) {
			e.preventDefault?.();
			dismissToast(true);
			return;
		}
		const menusPanelEscapeAllowed =
			page === 'planner' && menusPanelOpen && (!activeToast?.undo || isFocusInMenusPanel(e.target));
		const result = dismissEscapeLayer(e, {
			modal,
			parentModal,
			editingRecipe,
			editingRecipeMode,
			selectedId,
			selectedMealId,
			selectedMealServings,
			butlerOpen,
			mobileNav,
			shoppingVoiceActive: page === 'shopping' && voice.target === 'shopping' && voiceBusy,
			shoppingEditActive: page === 'shopping' && Boolean(editingShoppingId),
			shoppingNoteEditActive: page === 'shopping' && Boolean(editingShoppingNoteId),
			pantryDraft,
			renamingMenuId: menusPanelEscapeAllowed ? renamingMenuId : '',
			menusPanelOpen: menusPanelEscapeAllowed,
			plannedRecipeId,
			recipeToDeleteId,
			editingMealId,
			cookingMealId,
			memberToRemove,
			inviteCode,
			currentInviteId,
			resumeDialog,
			signedIn: Boolean(user),
			onboardingStatus: kitchen.preferences.onboardingStatus
		});
		if (result.dismissed === 'modal') {
			if (modal === 'import' && recipeImport?.handleEscape) {
				recipeImport.handleEscape(e);
			} else if (modal === 'import' && typeof recipeImport?.requestClose === 'function') {
				e.preventDefault?.();
				void recipeImport.requestClose();
			} else {
				e.preventDefault?.();
				if (modal === 'settings' && accountFormsDirty) {
					void promptSettingsDiscard('dismiss');
					return;
				}
				if (modal === 'household' && inviteCode && !inviteCopied) {
					void promptUncopiedInviteClose();
					return;
				}
				applyClosedModalState(result.state);
			}
		} else if (result.dismissed === 'editingRecipe') {
			if (recipeEditor?.handleEscape) {
				recipeEditor.handleEscape(e);
			} else if (typeof recipeEditor?.requestCancel === 'function') {
				e.preventDefault?.();
				void recipeEditor.requestCancel();
			} else {
				e.preventDefault?.();
				closeRecipeEditor();
			}
		} else if (result.dismissed === 'selected') {
			if (recipeDetail?.handleEscape) {
				recipeDetail.handleEscape(e);
			} else {
				e.preventDefault?.();
				closeRecipeDetail();
			}
		} else if (result.dismissed === 'butler') {
			e.preventDefault?.();
			if (butlerChat?.close) void butlerChat.close();
			else closeBasilFallback();
		} else if (result.dismissed === 'mobileNav') {
			e.preventDefault?.();
			mobileNav = result.state.mobileNav;
		} else if (result.dismissed === 'shoppingVoice') {
			e.preventDefault?.();
			voiceController.clearSession();
		} else if (result.dismissed === 'shoppingEdit') {
			e.preventDefault?.();
			void cancelEditingShoppingItem();
		} else if (result.dismissed === 'shoppingNoteEdit') {
			e.preventDefault?.();
			void cancelEditingShoppingNote();
		} else if (result.dismissed === 'pantryDraft') {
			e.preventDefault?.();
			void cancelPantryEdit();
		} else if (result.dismissed === 'menuRename') {
			e.preventDefault?.();
			void cancelRenameMenu(true);
		} else if (result.dismissed === 'menusPanel') {
			e.preventDefault?.();
			closeMenusPanel(true);
		} else if (page === 'saved' && saveFilterOpen) {
			e.preventDefault?.();
			closeSaveFilterPopover(true);
		} else if (page === 'saved' && batchTagMenuOpen) {
			e.preventDefault?.();
			closeBatchTagMenu(true);
		} else if (page === 'saved' && selectingRecipes && !activeToast?.undo) {
			e.preventDefault?.();
			cancelBatchRecipeSelection(true);
		} else if (page === 'pantry' && batchPantryCategoryMenuOpen) {
			e.preventDefault?.();
			closePantryCategoryMenu(true);
		} else if (page === 'pantry' && selectingPantry && !activeToast?.undo) {
			e.preventDefault?.();
			cancelPantrySelection(true);
		} else if (
			activeToast?.undo &&
			!(
				((page === 'planner' || page === 'shopping') &&
					shoppingRangeOpen &&
					isFocusInShoppingRange(e.target)) ||
				(page === 'planner' && weekServingsOpen && isFocusInWeekServings(e.target))
			)
		) {
			e.preventDefault?.();
			dismissToast(false, true);
		} else if ((page === 'planner' || page === 'shopping') && shoppingRangeOpen) {
			e.preventDefault?.();
			closeShoppingRangePicker(true);
		} else if (page === 'planner' && weekServingsOpen) {
			e.preventDefault?.();
			closeWeekServingsPicker(true);
		} else if (activeToast) {
			e.preventDefault?.();
			dismissToast(false, true);
		}
	}
	function openOnlineSearch(initialQuery?: string) {
		if (pendingAIContinuation?.kind === 'search') pendingAIContinuation = null;
		resumeDialog = '';
		importFromSearch = false;
		autoStartImport = false;
		if (initialQuery !== undefined) {
			const trimmed = initialQuery.trim();
			searchQuery = initialQuery;
			if (trimmed !== searchedQuery) {
				searchResults = [];
				searchedQuery = '';
				hasSearchedOnline = false;
			}
		}
		if (!searchResults.length) hasSearchedOnline = false;
		error = '';
		mobileNav = false;
		openModal('search');
	}
	function clearSearchDialog() {
		if (busy) return;
		searchQuery = '';
		searchedQuery = '';
		searchResults = [];
		hasSearchedOnline = false;
		detailReturnDialog = '';
		error = '';
	}
	function returnFromImportToSearch() {
		voiceController.clearImportAudio();
		importFromSearch = false;
		autoStartImport = false;
		resumeDialog = '';
		error = '';
		openModal('search');
	}
	function openImport(text?: string, options?: { fromSearch?: boolean; autoCapture?: boolean }) {
		if (!requireActiveHouseholdSession()) return;
		if (modal === 'generate') generateWorkflow.cancel();
		if (modal === 'search') searchWorkflow.cancel();
		if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
		const fromSearch = Boolean(options?.fromSearch && searchResults.length > 0);
		importFromSearch = fromSearch;
		autoStartImport = Boolean(options?.autoCapture);
		resumeDialog = '';
		if (text !== undefined) {
			voiceController.clearImportAudio();
			invalidateImportSessionUndo(importSession);
			importSession = { ...emptyImportSession(), text };
		}
		if (user && !usingHostAI && !connectionModel.catalogLoaded && !catalogLoading)
			void loadModelCatalog();
		error = '';
		mobileNav = false;
		openModal('import');
	}
	function openSavedRecipe(
		recipeId: string,
		options?: { returnToSearch?: boolean; resetImportSession?: boolean }
	) {
		const target = recipesById.get(recipeId);
		if (!target) return;
		const resetImport = Boolean(options?.resetImportSession);
		let replacedImport: ReturnType<typeof replaceImportSessionWithUrl> | null = null;
		let replacedSession: ImportSession | null = null;
		let replacedOwner = '';
		if (resetImport) {
			voiceController.clearImportAudio();
			clearSessionImportClip(safeBrowserStorage('sessionStorage'));
			importFromSearch = false;
			autoStartImport = false;
			replacedOwner = statusOwner;
			invalidateImportSessionUndo(importSession);
			replacedImport = replaceImportSessionWithUrl($state.snapshot(importSession), '', {
				owner: replacedOwner
			});
			importSession = replacedImport.session;
			replacedSession = importSession;
			if (replacedImport.previous) {
				registerImportSessionUndo(replacedSession, replacedImport);
			}
		} else if (voice.target === 'import') {
			voiceController.stopForInteraction();
		}
		const returnTarget = modalReturnFocus;
		resumeDialog = '';
		error = '';
		openModal('');
		openRecipeDetail(target.id, undefined, 'recipe', null);
		detailReturnFocus = returnTarget;
		detailReturnDialog = options?.returnToSearch && searchResults.length > 0 ? 'search' : '';
		if (replacedImport?.previous && replacedSession) {
			const undoReplacement = replacedImport;
			const expectedSession = replacedSession;
			const expectedOwner = replacedOwner;
			notify('Opened saved recipe. Undo to restore your previous import.', () => {
				if (
					statusOwner !== expectedOwner ||
					importSession !== expectedSession ||
					recipeImport?.hasUnappliedInput?.()
				) {
					notify('Your import changed again. Review the current input before continuing.');
					return;
				}
				const rolledBack = undoReplacement.rollback($state.snapshot(importSession), {
					currentOwner: statusOwner
				});
				if (!rolledBack.ok) {
					notify('Your import changed again. Review the current input before continuing.');
					return;
				}
				voiceController.clearImportAudio();
				importFromSearch = false;
				autoStartImport = false;
				detailReturnDialog = '';
				cancelNutrition(true);
				openRecipeDetail(null);
				importSession = rolledBack.session;
				resumeDialog = '';
				error = '';
				openModal('import');
			});
		}
	}
	function applyIncomingImportClip(
		clip: IncomingImportClip,
		options?: { fromSearch?: boolean; autoCapture?: boolean }
	) {
		if (!requireActiveHouseholdSession()) return;
		if (voice.target === 'import') voiceController.clearImportAudio();
		voiceController.clearImportAudio();
		const launchedFromSearch = Boolean(
			options?.fromSearch && (modal === 'search' || searchResults.length > 0)
		);
		const replacedOwner = statusOwner;
		invalidateImportSessionUndo(importSession);
		const replaced = replaceImportSessionWithUrl($state.snapshot(importSession), clip.url, {
			owner: replacedOwner,
			text: clip.text
		});
		importSession = replaced.session;
		const replacedSession = importSession;
		if (replaced.previous) {
			registerImportSessionUndo(replacedSession, replaced);
		}
		openImport(undefined, {
			fromSearch: launchedFromSearch,
			autoCapture: options?.autoCapture ?? true
		});
		if (replaced.previous) {
			notify(
				clip.url
					? 'Recipe link loaded. Undo to restore your previous import.'
					: 'Recipe loaded. Undo to restore your previous import.',
				() => {
					if (
						statusOwner !== replacedOwner ||
						importSession !== replacedSession ||
						recipeImport?.hasUnappliedInput?.()
					) {
						notify('Your import changed again. Review the current input before continuing.');
						return;
					}
					const rolledBack = replaced.rollback($state.snapshot(importSession), {
						currentOwner: statusOwner
					});
					if (!rolledBack.ok) {
						notify('Your import changed again. Review the current input before continuing.');
						return;
					}
					voiceController.clearImportAudio();
					importFromSearch = false;
					autoStartImport = false;
					importSession = rolledBack.session;
					resumeDialog = '';
					error = '';
					openModal('import');
				}
			);
		}
	}
	function importRecipe(url: string) {
		applyIncomingImportClip(
			{ url, text: '' },
			{ fromSearch: modal === 'search' || searchResults.length > 0, autoCapture: true }
		);
	}
	function openImportAISettings() {
		autoStartImport = false;
		resumeDialog = '';
		pendingAIContinuation = { kind: 'import' };
		void openSettings('ai');
	}
	function hasResumableImportUrl(session: ImportSession): boolean {
		if (session.url.trim()) return true;
		if (session.photo) return false;
		const trimmedText = session.text.trim();
		if (!trimmedText || hasOnlyAttributedSourceUrl(trimmedText)) return false;
		const extracted = extractRecipeUrlFromText(trimmedText);
		return !extracted.hasUnsupportedScheme && extracted.urlCount === 1 && Boolean(extracted.url);
	}
	async function captureImport(
		input: { url?: string; prompt: string; adjustments?: string; image?: string },
		signal: AbortSignal
	) {
		if (!requireActiveHouseholdSession()) return null;
		autoStartImport = false;
		const explicitUrl = input.url?.trim() || undefined;
		const trimmedPrompt = input.prompt.trim();
		const trimmedAdjustments = input.adjustments?.trim() ?? '';
		const continuation: PendingAIContinuation = { kind: 'import' };
		if (trimmedAdjustments) {
			if (!(await needAI(continuation))) {
				return null;
			}
			if (!explicitUrl && !trimmedPrompt && !input.image) {
				throw new Error('Add a recipe link, recipe text, or a photo to apply AI changes.');
			}
		}
		const promptHasOnlyAttributedSource =
			!input.image && !explicitUrl && trimmedPrompt
				? hasOnlyAttributedSourceUrl(trimmedPrompt)
				: false;
		const extractedExplicit =
			!input.image && explicitUrl ? extractRecipeUrlFromText(explicitUrl) : null;
		const extractedPrompt =
			!input.image && !explicitUrl && !promptHasOnlyAttributedSource
				? extractRecipeUrlFromText(trimmedPrompt)
				: null;
		const targetUrl = !input.image
			? explicitUrl
				? extractedExplicit &&
					!extractedExplicit.hasUnsupportedScheme &&
					extractedExplicit.urlCount === 1 &&
					extractedExplicit.url
					? extractedExplicit.url
					: explicitUrl
				: extractedPrompt &&
					  !extractedPrompt.hasUnsupportedScheme &&
					  extractedPrompt.urlCount === 1 &&
					  extractedPrompt.url
					? extractedPrompt.url
					: undefined
			: undefined;
		const importNotes = targetUrl
			? explicitUrl
				? [extractedExplicit?.url ? extractedExplicit.notes : '', trimmedPrompt]
						.filter(Boolean)
						.join('\n')
				: (extractedPrompt?.notes ?? '')
			: '';
		if (targetUrl) {
			if (!user) {
				if (installationAuthMode === 'oidc' || installationAuthMode === 'proxy') {
					persistSessionImportClip(safeBrowserStorage('sessionStorage'), {
						url: targetUrl,
						text: importNotes
					});
				}
				resumeDialog = 'import';
				openAuthentication();
				notify(
					managedAuth
						? 'Sign in through your organization to import recipes.'
						: 'Create an account or sign in to import recipes.'
				);
				return null;
			}
			const useHost = Boolean(chatGPT.host && !kitchen.preferences.usePersonalAI);
			const buildImportPayload = (hostMode: boolean) => {
				const connected = !hostMode && hasPersonalAIReady();
				const reasoning =
					kitchen.preferences.reasoning ??
					(hasReasoningControls(connectionModel.selectedModel?.reasoning) ? {} : undefined);
				return {
					url: targetUrl,
					...(importNotes ? { notes: importNotes } : {}),
					...(trimmedAdjustments ? { adjustments: trimmedAdjustments } : {}),
					...(hostMode && chatGPT.host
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
									...(reasoning !== undefined ? { reasoning } : {})
								}
							: { usePersonalAI: true })
				};
			};
			try {
				const imported = await request(
					'/api/recipe-import',
					buildImportPayload(useHost),
					'POST',
					signal
				);
				if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
				clearSessionImportClip(safeBrowserStorage('sessionStorage'));
				return imported;
			} catch (err) {
				if (useHost && isHostAIFallbackError(err)) {
					await refreshConnections().catch(() => {});
					if (hasPersonalAIReady()) {
						const imported = await request(
							'/api/recipe-import',
							buildImportPayload(false),
							'POST',
							signal
						);
						if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
						clearSessionImportClip(safeBrowserStorage('sessionStorage'));
						return imported;
					}
					if (trimmedAdjustments) {
						try {
							return await redirectAfterHostAIFallback(err, continuation);
						} catch (redirectErr) {
							if (isAISetupRedirectError(redirectErr)) return null;
							throw redirectErr;
						}
					}
				}
				throw err;
			}
		}
		if (
			!input.image &&
			!explicitUrl &&
			!trimmedAdjustments &&
			trimmedPrompt &&
			!extractedPrompt?.urlCount &&
			!extractedPrompt?.hasUnsupportedScheme &&
			(promptHasOnlyAttributedSource || !containsEmbeddedUrlScheme(trimmedPrompt)) &&
			!(isAIReady() && hasBoundaryRecipeAdjustmentDirective(trimmedPrompt))
		) {
			const localDraft = parseStructuredRecipeText(trimmedPrompt);
			if (localDraft) {
				if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
				clearSessionImportClip(safeBrowserStorage('sessionStorage'));
				return localDraft;
			}
		}
		if (!trimmedAdjustments && !(await needAI(continuation))) {
			return null;
		}
		if (input.image && !usingHostAI) {
			await ensureModelCatalog();
			if (!usingHostAI && connectionModel.selectedModel?.vision === false) {
				const openedForUser = user?.id ?? null;
				resumeDialog = '';
				pendingAIContinuation = continuation;
				await openSettings(true);
				error = '';
				if (user?.id === openedForUser && modal === 'settings') {
					notify(
						'Your selected model accepts text only and cannot read photos. Choose a model with image input in Settings.'
					);
				}
				return null;
			}
		}
		try {
			const captured = await ai(
				'capture',
				{
					...input,
					...(trimmedAdjustments ? { adjustments: trimmedAdjustments } : {})
				},
				signal,
				continuation
			);
			if (captured) {
				if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
				clearSessionImportClip(safeBrowserStorage('sessionStorage'));
			}
			return captured;
		} catch (e) {
			if (isAISetupRedirectError(e)) return null;
			throw e;
		}
	}
	function saveImportedRecipe(recipe: Recipe) {
		if (!requireActiveHouseholdSession()) return;
		const previousPage = page;
		const previousQuery = query;
		const previousFilter = filter;
		const previousTags = [...selectedTags];
		const previousCuisine = selectedCuisine;
		const applied = applyImportedRecipeSave(
			$state.snapshot(kitchen),
			$state.snapshot(importSession),
			recipe
		);
		kitchen.recipes = applied.nextRecipes;
		if (kitchen.meals.some((meal) => !meal.completedAt && meal.recipeId === applied.saved.id)) {
			refreshActiveScopes();
		}
		voiceController.clearImportAudio();
		const returnTarget = modalReturnFocus;
		invalidateImportSessionUndo(importSession);
		importSession = applied.nextSession;
		if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
		clearSessionImportClip(safeBrowserStorage('sessionStorage'));
		importFromSearch = false;
		autoStartImport = false;
		resumeDialog = '';
		openModal('');
		void loadModal('recipeDetail');
		detailReturnFocus = returnTarget;
		selectedMealId = null;
		selectedMealServings = undefined;
		selectedDetailTab = 'recipe';
		selectedId = applied.saved.id;
		page = 'saved';
		query = '';
		filter = 'For you';
		selectedTags = [];
		selectedCuisine = '';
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
				voiceController.clearImportAudio();
				replaceKitchen(rolledBack.kitchen);
				if (selectedId === applied.saved.id) {
					openRecipeDetail(null);
				}
				if (editingRecipeMode === 'edit' && editingRecipe?.id === applied.saved.id) {
					closeRecipeEditor();
				}
				importSession = rolledBack.session;
				resumeDialog = '';
				error = '';
				page = previousPage;
				query = previousQuery;
				filter = previousFilter;
				selectedTags = previousTags;
				selectedCuisine = previousCuisine;
				openModal('import');
			}
		);
	}
	async function exportKitchen() {
		if (householdLocked) {
			requireActiveHouseholdSession(HOUSEHOLD_LOCKED_EXPORT_MESSAGE);
			return;
		}
		if (exporting) return;
		exporting = true;
		try {
			commitInlineEdits();
			kitchenPersistence?.flush();
			const currentUser = user ? ($state.snapshot(user) as User) : null;
			const currentState = $state.snapshot(kitchen) as AppState;
			if (
				ready &&
				currentUser &&
				(!managedAuth || kitchenLoaded) &&
				!sessionExpired &&
				syncEditable
			) {
				const sanitized = sanitizeKitchenState(currentState);
				const sanitizedJson = JSON.stringify(sanitized);
				const isSyncEcho =
					(pendingSyncEchoJson !== null && sanitizedJson === pendingSyncEchoJson) ||
					(unmodifiedSyncEchoJson !== null && sanitizedJson === unmodifiedSyncEchoJson);
				if (!isSyncEcho) {
					pendingSyncEchoJson = null;
					unmodifiedSyncEchoJson = null;
				}
				kitchenSync?.stage(sanitized, isSyncEcho ? { echo: true } : undefined);
			}
			const exportedBackupPayload = currentUser ? (kitchenSync?.exportBackup?.() ?? null) : null;
			const result = await exportKitchenArchive({
				user: currentUser,
				state: currentState,
				online: online && navigator.onLine,
				pendingSnapshot: currentUser ? (kitchenSync?.snapshot() ?? null) : null,
				quarantined: currentUser ? kitchenSync?.quarantined?.() : undefined,
				detachedHouseholds: currentUser ? kitchenSync?.detachedRecovery?.(currentUser) : undefined,
				hasPendingSync: currentUser ? pendingSync : false,
				storage: currentUser ? safeBrowserStorage('localStorage') : null,
				fetcher: currentUser
					? async (input, init) => {
							const response = await fetch(input, init);
							if (
								response.status === 401 ||
								response.type === 'opaqueredirect' ||
								response.redirected ||
								(response.status >= 300 && response.status < 400)
							) {
								if (handleSessionExpiryFailure(401, { code: 'session_expired' })) {
									openAuthentication();
								}
							}
							return response;
						}
					: undefined,
				onIdentityMismatch: () => handleIdentityMismatch(false)
			});
			if (sessionExpired) {
				notify(HOUSEHOLD_LOCKED_EXPORT_MESSAGE);
				return;
			}
			download(result.json, result.filename, 'application/json');
			if (
				currentUser &&
				user?.id === currentUser.id &&
				user?.householdId === currentUser.householdId
			) {
				kitchenSync?.markBackedUp?.(exportedBackupPayload);
				if (pendingUnsyncedExit && kitchenSync?.hasMatchingBackup?.()) {
					pendingUnsyncedExit = null;
				}
			} else if (!currentUser && !user) {
				guestBackedUpJson = JSON.stringify(sanitizeKitchenState(currentState));
				if (pendingInviteSignupConfirm) {
					pendingInviteSignupConfirm = false;
				}
			}
			notify(result.notice);
		} catch (e) {
			if (
				(e as { reason?: unknown })?.reason === 'session-expired' ||
				(e as { status?: unknown })?.status === 401 ||
				(e as { status?: unknown })?.status === 403
			) {
				handleSessionExpiryFailure(401, { code: 'session_expired' });
				openAuthentication();
			}
			notify(
				sessionExpired
					? HOUSEHOLD_LOCKED_EXPORT_MESSAGE
					: (e as Error).message || 'Could not export your kitchen.'
			);
		} finally {
			exporting = false;
		}
	}
	function triggerMergeBackup() {
		if (!requireActiveHouseholdSession() || backupBusy) return;
		if (unhydratedReadOnly) {
			backupImportError = 'Wait for your kitchen to finish loading before importing a backup.';
			pendingBackupReplace = null;
			return;
		}
		backupImportError = '';
		pendingBackupReplace = null;
		if (mergeBackupInput) {
			mergeBackupInput.value = '';
			mergeBackupInput.click();
		}
	}
	function triggerReplaceBackup() {
		if (!requireActiveHouseholdSession() || backupBusy) return;
		if (unhydratedReadOnly) {
			backupImportError = 'Wait for your kitchen to finish loading before importing a backup.';
			pendingBackupReplace = null;
			return;
		}
		backupImportError = '';
		pendingBackupReplace = null;
		if (replaceBackupInput) {
			replaceBackupInput.value = '';
			replaceBackupInput.click();
		}
	}
	function cancelBackupReplace() {
		if (backupBusy) return;
		pendingBackupReplace = null;
	}
	async function readSelectedBackupFile(
		file: File
	): Promise<
		{ ok: true; backup: Extract<ParsedKitchenBackup, { ok: true }> } | { ok: false; error: string }
	> {
		const lowerName = file.name.trim().toLowerCase();
		if (lowerName.endsWith('.paprikarecipes')) {
			return {
				ok: false,
				error:
					'Paprika (.paprikarecipes) files are not supported. Import a Flavorithm flavorithm-kitchen.json or flavorithm-data.json archive.'
			};
		}
		if (lowerName && !lowerName.endsWith('.json')) {
			return {
				ok: false,
				error:
					'Unsupported backup format. Import a Flavorithm flavorithm-kitchen.json or flavorithm-data.json archive.'
			};
		}
		if (typeof file.size === 'number' && file.size > MAX_BACKUP_FILE_BYTES) {
			return {
				ok: false,
				error:
					'This backup file is too large to import (maximum 75 MB archive, 1 MB kitchen state).'
			};
		}
		let rawText = '';
		try {
			rawText =
				typeof file.text === 'function' ? await file.text() : await new Response(file).text();
		} catch {
			return {
				ok: false,
				error: 'Could not read the selected backup file. Try selecting the JSON file again.'
			};
		}
		const parsed = parseKitchenBackupJson(rawText);
		if (!parsed.ok) {
			return { ok: false, error: parsed.error };
		}
		return { ok: true, backup: parsed };
	}
	async function verifyReplaceHouseholdPermission(): Promise<string> {
		if (!user) return '';
		const currentUserId = user.id;
		if (!members.some((member) => member.id === currentUserId)) {
			if (!online || (typeof navigator !== 'undefined' && !navigator.onLine)) {
				return 'Connect to verify household ownership before replacing a shared kitchen, or use Merge backup.';
			}
			try {
				await refreshHousehold();
			} catch (e) {
				if (sessionExpired) return HOUSEHOLD_LOCKED_EDIT_MESSAGE;
				return (
					(e as Error).message ||
					'Could not verify household permissions. Use Merge backup or try again.'
				);
			}
		}
		if (!user || user.id !== currentUserId) {
			return 'Your account changed while checking household permissions. Try again.';
		}
		const currentMember = members.find((member) => member.id === currentUserId);
		const isOwner = canManageHousehold || currentMember?.role === 'owner';
		if (members.length > 1 && !isOwner) {
			return 'Only a household owner can replace a shared household kitchen from backup. Use Merge backup instead.';
		}
		return '';
	}
	function persistImportedKitchenNow() {
		kitchenPersistence?.persist();
		if (
			user &&
			online &&
			(typeof navigator === 'undefined' || navigator.onLine) &&
			!sessionExpired &&
			!unhydratedReadOnly
		) {
			clearTimeout(saveTimer);
			void retrySync();
		}
	}
	async function uploadStagedCovers(coverIds: string[], prefetchedCovers?: Record<string, string>) {
		const validInputIds = Array.from(new Set(coverIds.filter((id) => isValidCoverId(id))));
		if (validInputIds.length === 0) return;
		const activeUser = user ? ($state.snapshot(user) as User) : null;
		if (!activeUser || sessionExpired || unhydratedReadOnly) return;

		const storage = safeBrowserStorage('localStorage');
		const enqueued = enqueueCoverUploadIds(storage, activeUser, validInputIds);
		const missingSet = new Set(enqueued.missingIds);
		const uniqueIds = Array.from(
			new Set([
				...validInputIds,
				...enqueued.ids.filter((id) => !missingSet.has(id) && !validInputIds.includes(id))
			])
		);
		if (uniqueIds.length === 0) {
			applyCoverQueueState(enqueued);
			return;
		}

		abortCoverRestore(false);
		const runId = ++coverRestoreRunId;
		const controller = new AbortController();
		coverRestoreAbortController = controller;
		coverRestoreActive = true;
		coverRestoreTotal = uniqueIds.length;
		coverRestoreUploaded = 0;
		coverPendingIds = enqueued.ids;
		coverRestoreFailedIds = [];
		coverRestoreMissingIds = enqueued.missingIds;
		coverRestoreError = '';

		const coverMap: Record<string, string> = { ...(prefetchedCovers ?? {}) };
		const missingFromPrefetch = uniqueIds.filter((id) => !coverMap[id]);
		if (missingFromPrefetch.length > 0) {
			const loaded = await getCachedCovers(missingFromPrefetch);
			Object.assign(coverMap, loaded);
		}
		if (controller.signal.aborted || runId !== coverRestoreRunId) return;

		const queue = [...uniqueIds];
		const succeeded = new Set<string>();
		const failed: string[] = [];
		const missing: string[] = [];
		const failedReasons: Record<string, string> = {};
		const unavailable: string[] = [];
		let lastError = '';
		let hitIdentityMismatch = false;
		let hitSessionExpiry = false;
		const workerCount = Math.min(3, queue.length);

		const runWorker = async () => {
			while (queue.length > 0) {
				if (controller.signal.aborted || runId !== coverRestoreRunId) return;
				const id = queue.shift();
				if (!id) return;
				const base64 = coverMap[id];
				const bytes = base64 ? base64ToBytes(base64) : null;
				if (!bytes) {
					missing.push(id);
					failed.push(id);
					if (!lastError) {
						lastError =
							'Cached cover photo data was unavailable. Re-import the backup or dismiss this notice.';
					}
					unavailable.push(id);
					continue;
				}
				try {
					const blob = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
					await uploadCoverBlob(blob, {
						coverId: id,
						headers: identityHeaders(activeUser),
						signal: controller.signal,
						fetchImpl: fetch
					});
					succeeded.add(id);
					const nextQueue = removeCoverUploadIds(storage, activeUser, [id]);
					await deleteCachedCover(id);
					if (
						runId === coverRestoreRunId &&
						!controller.signal.aborted &&
						user?.id === activeUser.id &&
						user?.householdId === activeUser.householdId
					) {
						coverManifestTracker.markVerified(activeUser.householdId, [id]);
						void unpinCachedCovers([id]);
						coverRestoreUploaded += 1;
						coverPendingIds = nextQueue.ids;
					}
				} catch (cause) {
					if (
						isCoverUploadAbortError(cause) ||
						controller.signal.aborted ||
						runId !== coverRestoreRunId
					) {
						return;
					}
					const status =
						cause &&
						typeof cause === 'object' &&
						typeof (cause as { status?: unknown }).status === 'number'
							? (cause as { status: number }).status
							: 0;
					const code =
						cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : undefined;
					if (isIdentityMismatch(status, code)) {
						hitIdentityMismatch = true;
						lastError = (cause as Error).message || IDENTITY_MISMATCH_MESSAGE;
						const remainingIds = uniqueIds.filter((candidate) => !succeeded.has(candidate));
						recordCoverUploadFailure(storage, activeUser, {
							failedIds: remainingIds,
							missingIds: missing,
							error: lastError
						});
						controller.abort();
						handleIdentityMismatch(false, { skipCoverDrain: true });
						return;
					}
					const reason = (cause as Error)?.message || 'Could not upload a cover photo.';
					if (
						status === 401 &&
						handleSessionExpiryFailure(status, { code, error: reason }, reason)
					) {
						hitSessionExpiry = true;
						controller.abort();
						return;
					}
					failed.push(id);
					failedReasons[id] = reason;
					lastError = reason;
				}
			}
		};

		await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
		if (runId !== coverRestoreRunId || hitSessionExpiry) return;
		if (unavailable.length > 0) {
			coverManifestTracker.markUnavailable(activeUser.householdId, unavailable);
		}
		coverRestoreActive = false;
		coverRestoreAbortController = null;
		coverRestoreFailedIds = failed;
		coverRestoreFailureReasons = failedReasons;
		coverRestoreUnavailableIds = coverManifestTracker.getUnavailableIds(activeUser.householdId);
		coverRestoreError = failed.length > 0 ? lastError : '';
		const sameOwner = user?.id === activeUser.id && user?.householdId === activeUser.householdId;
		if (hitIdentityMismatch) {
			if (sameOwner) {
				applyCoverQueueState(readCoverUploadQueue(storage, activeUser));
			}
			return;
		}
		if (failed.length > 0 || missing.length > 0) {
			const nextQueue = recordCoverUploadFailure(storage, activeUser, {
				failedIds: failed,
				missingIds: missing,
				error: lastError
			});
			if (sameOwner) {
				applyCoverQueueState(nextQueue);
			}
			return;
		}
		if (sameOwner) {
			applyCoverQueueState(readCoverUploadQueue(storage, activeUser));
		}
	}
	async function reconcileMissingCovers(options?: {
		force?: boolean;
		prefetchedCovers?: Record<string, string>;
	}) {
		const activeUser = user ? ($state.snapshot(user) as User) : null;
		if (
			!activeUser ||
			!online ||
			(typeof navigator !== 'undefined' && !navigator.onLine) ||
			sessionExpired ||
			unhydratedReadOnly
		) {
			return;
		}
		const referencedIds = collectReferencedCoverIds(kitchen);
		const storage = safeBrowserStorage('localStorage');
		const queuedIds = readCoverUploadQueue(storage, activeUser).ids;
		const queue = pruneUnreferencedCoverUploadQueue(storage, activeUser, referencedIds);
		const retainedIds = new Set(queue.ids);
		const prunedIds = queuedIds.filter((id) => !retainedIds.has(id));
		if (prunedIds.length > 0) void deletePersistedCachedCovers(prunedIds);
		applyCoverQueueState(queue);
		if (referencedIds.length === 0) {
			coverRestoreFailedIds = [];
			coverRestoreFailureReasons = {};
			coverRestoreUnavailableIds = [];
			coverRestoreError = '';
			return;
		}
		const force = Boolean(options?.force);
		if (coverRestoreActive && !force && !options?.prefetchedCovers) return;
		const idsToCheck = coverManifestTracker.getUncheckedIds(activeUser.householdId, referencedIds, {
			force
		});
		if (idsToCheck.length === 0) return;

		const runId = ++coverReconcileRunId;
		coverReconcileAbortController?.abort();
		const controller = new AbortController();
		coverReconcileAbortController = controller;

		let missingIds: string[];
		try {
			missingIds = await fetchMissingCoverIds(idsToCheck, {
				headers: identityHeaders(activeUser),
				signal: controller.signal,
				fetchImpl: fetch
			});
		} catch (cause) {
			if (
				isCoverUploadAbortError(cause) ||
				controller.signal.aborted ||
				runId !== coverReconcileRunId
			) {
				return;
			}
			const status =
				cause &&
				typeof cause === 'object' &&
				typeof (cause as { status?: unknown }).status === 'number'
					? (cause as { status: number }).status
					: 0;
			const code =
				cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : undefined;
			if (isIdentityMismatch(status, code)) {
				handleIdentityMismatch(false);
				return;
			}
			handleSessionExpiryFailure(
				status,
				{ code, error: (cause as Error)?.message },
				(cause as Error)?.message
			);
			return;
		} finally {
			if (coverReconcileAbortController === controller) {
				coverReconcileAbortController = null;
			}
		}

		if (
			runId !== coverReconcileRunId ||
			!user ||
			user.id !== activeUser.id ||
			user.householdId !== activeUser.householdId
		) {
			return;
		}

		const missingSet = new Set(missingIds);
		const presentIds = idsToCheck.filter((id) => !missingSet.has(id));
		const stillMissingIds = missingIds.filter((id) => !presentIds.includes(id));
		if (stillMissingIds.length > 0) {
			coverManifestTracker.markMissing(activeUser.householdId, stillMissingIds);
		}
		if (presentIds.length > 0) {
			coverManifestTracker.markVerified(activeUser.householdId, presentIds);
			void unpinCachedCovers(presentIds);
			const queueBeforeReconcile = readCoverUploadQueue(
				safeBrowserStorage('localStorage'),
				activeUser
			);
			const queuedPresentIds = presentIds.filter((id) => queueBeforeReconcile.ids.includes(id));
			if (queuedPresentIds.length > 0) {
				const reconciledQueue = removeCoverUploadIds(
					safeBrowserStorage('localStorage'),
					activeUser,
					queuedPresentIds
				);
				applyCoverQueueState(reconciledQueue);
				void deletePersistedCachedCovers(queuedPresentIds);
			}
			const presentSet = new Set(presentIds);
			if (coverRestoreFailedIds.some((id) => presentSet.has(id))) {
				const remainingFailed = coverRestoreFailedIds.filter((id) => !presentSet.has(id));
				const remainingReasons: Record<string, string> = {};
				for (const id of remainingFailed) {
					if (coverRestoreFailureReasons[id]) {
						remainingReasons[id] = coverRestoreFailureReasons[id];
					}
				}
				coverRestoreFailedIds = remainingFailed;
				coverRestoreFailureReasons = remainingReasons;
				if (remainingFailed.length === 0) coverRestoreError = '';
			}
		}

		if (missingIds.length === 0) {
			coverRestoreUnavailableIds = coverManifestTracker.getUnavailableIds(activeUser.householdId);
			return;
		}

		const coverMap: Record<string, string> = {};
		if (options?.prefetchedCovers) {
			for (const id of missingIds) {
				const value = options.prefetchedCovers[id];
				if (typeof value === 'string' && value.length > 0) {
					coverMap[id] = value;
				}
			}
		}
		const missingFromPrefetch = missingIds.filter((id) => !coverMap[id]);
		if (missingFromPrefetch.length > 0) {
			const cached = await getCachedCovers(missingFromPrefetch);
			Object.assign(coverMap, cached);
		}
		if (
			runId !== coverReconcileRunId ||
			!user ||
			user.id !== activeUser.id ||
			user.householdId !== activeUser.householdId
		) {
			return;
		}

		const uploadableIds: string[] = [];
		const unavailableIds: string[] = [];
		for (const id of missingIds) {
			if (coverMap[id]) {
				uploadableIds.push(id);
			} else {
				unavailableIds.push(id);
			}
		}

		if (unavailableIds.length > 0) {
			coverManifestTracker.markUnavailable(activeUser.householdId, unavailableIds);
			const queueWithUnavailable = recordCoverUploadFailure(storage, activeUser, {
				failedIds: [],
				missingIds: unavailableIds,
				error: UNAVAILABLE_LOCAL_COVER_REASON
			});
			applyCoverQueueState(queueWithUnavailable);
		}
		coverRestoreUnavailableIds = coverManifestTracker.getUnavailableIds(activeUser.householdId);

		if (uploadableIds.length > 0) {
			await uploadStagedCovers(uploadableIds, coverMap);
		}
	}
	function retryMissingCovers() {
		if (coverRestoreActive) return;
		const missingSet = new Set(coverRestoreMissingIds);
		const failedIds = coverRestoreFailedIds.filter((id) => !missingSet.has(id));
		const idsToRetry =
			failedIds.length > 0 ? failedIds : coverPendingIds.filter((id) => !missingSet.has(id));
		if (idsToRetry.length === 0) return;
		if (!requireActiveHouseholdSession()) return;
		void uploadStagedCovers(idsToRetry);
	}
	function dismissMissingCovers() {
		if (coverRestoreActive || coverRestoreMissingIds.length === 0 || !user) return;
		const nextQueue = removeCoverUploadIds(
			safeBrowserStorage('localStorage'),
			user,
			coverRestoreMissingIds
		);
		coverManifestTracker.clearUnavailable(user.householdId, coverRestoreMissingIds);
		void deletePersistedCachedCovers(coverRestoreMissingIds);
		applyCoverQueueState(nextQueue);
		if (!requireActiveHouseholdSession()) return;
		if (coverRestoreFailedIds.length > 0) {
			void uploadStagedCovers([...coverRestoreFailedIds]);
			return;
		}
		if (coverSyncIssues.some((issue) => issue.retryable)) {
			void reconcileMissingCovers({ force: true });
		}
	}
	function applyValidatedBackupImport(
		mode: KitchenBackupImportMode,
		parsedBackup: Extract<ParsedKitchenBackup, { ok: true }>,
		filename: string
	) {
		if (!requireActiveHouseholdSession()) return;
		if (unhydratedReadOnly) {
			backupImportError = 'Wait for your kitchen to finish loading before importing a backup.';
			pendingBackupReplace = null;
			return;
		}
		commitInlineEdits();
		clearEditingShoppingState();
		pantryDraft = null;
		const previousKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
		const previousShowStarter = showStarter;
		const storage = safeBrowserStorage('localStorage');
		const previousStartedFlag = storage?.getItem('flavorithm-started') ?? null;
		const prepared = prepareKitchenBackupImport({
			mode,
			currentState: previousKitchen,
			backupState: parsedBackup.state,
			detachedHouseholds: parsedBackup.detachedHouseholds,
			filename
		});
		if (!prepared.ok) {
			backupImportError = prepared.error;
			pendingBackupReplace = null;
			return;
		}
		pendingBackupReplace = null;
		backupImportError = '';
		abortCoverRestore(false);
		const stagedCovers: Record<string, string> = {};
		if (parsedBackup.covers) {
			for (const id of collectReferencedCoverIds(prepared.state)) {
				const base64 = parsedBackup.covers[id];
				if (isValidCoverId(id) && typeof base64 === 'string' && base64.length > 0) {
					stagedCovers[id] = base64;
				}
			}
		}
		const stagedCoverIds = Object.keys(stagedCovers);
		const isGuestBackupStaging = !user && !managedAuth;
		const previouslyQueuedCoverIds = user ? readCoverUploadQueue(storage, user).ids : [];
		let newlyQueuedCoverIds: string[] = [];
		if (user) {
			if (mode === 'replace') {
				const pruned = pruneUnreferencedCoverUploadQueue(
					storage,
					user,
					collectReferencedCoverIds(prepared.state)
				);
				const retained = new Set(pruned.ids);
				void deletePersistedCachedCovers(
					previouslyQueuedCoverIds.filter((id) => !retained.has(id))
				);
			}
			if (stagedCoverIds.length > 0) {
				const queue = enqueueCoverUploadIds(storage, user, stagedCoverIds);
				applyCoverQueueState(queue);
				const previous = new Set(previouslyQueuedCoverIds);
				newlyQueuedCoverIds = stagedCoverIds.filter((id) => !previous.has(id));
			} else {
				hydrateCoverQueueForUser(user);
			}
		}
		if (stagedCoverIds.length > 0) {
			if (user) coverManifestTracker.clearUnavailable(user.householdId, stagedCoverIds);
			void putCachedCovers(stagedCovers, {
				persist: Boolean(user) || isGuestBackupStaging,
				pinnedUntil: Date.now() + STAGED_COVER_PIN_MS
			});
		}
		replaceKitchen(structuredClone(prepared.state));
		resetPantryFilters();
		shoppingFilter = resolveShoppingFilter(prepared.state.shopping, shoppingFilter);
		shoppingStoreFilter = resolveShoppingStoreFilter(prepared.state.shopping, shoppingStoreFilter);
		shoppingSourceFilter = resolveShoppingSourceFilter(
			prepared.state.shopping,
			shoppingSourceFilter
		);
		if (mode === 'replace') {
			snapshotSettingsInitialState();
		}
		if (!user && !managedAuth) {
			showStarter = false;
			storage?.setItem('flavorithm-started', 'yes');
		}
		persistImportedKitchenNow();
		if (
			user &&
			online &&
			(typeof navigator === 'undefined' || navigator.onLine) &&
			!sessionExpired &&
			!unhydratedReadOnly
		) {
			if (stagedCoverIds.length > 0) {
				void uploadStagedCovers(stagedCoverIds, stagedCovers);
			} else {
				void reconcileMissingCovers();
			}
		}
		const appliedKitchen = prepared.state;
		notify(prepared.summary, () => {
			if (!requireActiveHouseholdSession()) return;
			abortCoverRestore(true, { clearCache: Boolean(user) });
			commitInlineEdits();
			clearEditingShoppingState();
			pantryDraft = null;
			const currentKitchen = sanitizeKitchenState($state.snapshot(kitchen) as AppState);
			const reverted = mergeKitchenUndo(appliedKitchen, previousKitchen, currentKitchen);
			if (!reverted) {
				backupImportNotice = '';
				backupImportToastId = null;
				notify('Your kitchen changed again. Review the current values before editing.');
				return;
			}
			replaceKitchen(reverted);
			resetPantryFilters();
			shoppingFilter = resolveShoppingFilter(reverted.shopping, shoppingFilter);
			shoppingStoreFilter = resolveShoppingStoreFilter(reverted.shopping, shoppingStoreFilter);
			shoppingSourceFilter = resolveShoppingSourceFilter(reverted.shopping, shoppingSourceFilter);
			if (mode === 'replace') {
				snapshotSettingsInitialState();
			}
			if (!user && !managedAuth && showStarter === false && previousShowStarter) {
				showStarter = true;
				if (previousStartedFlag === null) storage?.removeItem('flavorithm-started');
				else storage?.setItem('flavorithm-started', previousStartedFlag);
			}
			if (user) {
				const undoStorage = safeBrowserStorage('localStorage');
				const queuedBeforeUndo = readCoverUploadQueue(undoStorage, user).ids;
				if (newlyQueuedCoverIds.length > 0) {
					removeCoverUploadIds(undoStorage, user, newlyQueuedCoverIds);
					void deletePersistedCachedCovers(newlyQueuedCoverIds);
				}
				coverRestoreTotal = 0;
				coverRestoreUploaded = 0;
				const revertedQueue = pruneUnreferencedCoverUploadQueue(
					undoStorage,
					user,
					collectReferencedCoverIds(reverted)
				);
				const retained = new Set(revertedQueue.ids);
				void deletePersistedCachedCovers(queuedBeforeUndo.filter((id) => !retained.has(id)));
				applyCoverQueueState(revertedQueue);
			} else {
				abortCoverRestore(true);
			}
			persistImportedKitchenNow();
			backupImportNotice = '';
			backupImportToastId = null;
			notify('Backup import undone.');
		});
		backupImportNotice = prepared.summary;
		backupImportToastId = statusStore.state.toast?.id ?? null;
	}
	async function handleMergeBackupInput(event: Event) {
		const input = event.currentTarget as HTMLInputElement | null;
		const file = input?.files?.[0] ?? null;
		if (input) input.value = '';
		if (!file || backupBusy) return;
		if (!requireActiveHouseholdSession()) return;
		if (unhydratedReadOnly) {
			backupImportError = 'Wait for your kitchen to finish loading before importing a backup.';
			pendingBackupReplace = null;
			return;
		}
		backupBusy = true;
		backupImportError = '';
		pendingBackupReplace = null;
		try {
			const loaded = await readSelectedBackupFile(file);
			if (!loaded.ok) {
				backupImportError = loaded.error;
				return;
			}
			applyValidatedBackupImport('merge', loaded.backup, file.name || 'flavorithm-kitchen.json');
		} finally {
			backupBusy = false;
		}
	}
	async function handleReplaceBackupInput(event: Event) {
		const input = event.currentTarget as HTMLInputElement | null;
		const file = input?.files?.[0] ?? null;
		if (input) input.value = '';
		if (!file || backupBusy) return;
		if (!requireActiveHouseholdSession()) return;
		if (unhydratedReadOnly) {
			backupImportError = 'Wait for your kitchen to finish loading before importing a backup.';
			pendingBackupReplace = null;
			return;
		}
		backupBusy = true;
		backupImportError = '';
		pendingBackupReplace = null;
		try {
			const loaded = await readSelectedBackupFile(file);
			if (!loaded.ok) {
				backupImportError = loaded.error;
				return;
			}
			const filename = file.name || 'flavorithm-kitchen.json';
			const permissionError = await verifyReplaceHouseholdPermission();
			if (permissionError) {
				backupImportError = permissionError;
				return;
			}
			commitInlineEdits();
			if (isPopulatedKitchenState(kitchen)) {
				backupImportNotice = '';
				backupImportToastId = null;
				pendingBackupReplace = {
					filename,
					backup: loaded.backup
				};
				return;
			}
			applyValidatedBackupImport('replace', loaded.backup, filename);
		} finally {
			backupBusy = false;
		}
	}
	async function confirmBackupReplace() {
		const pending = pendingBackupReplace;
		if (!pending || backupBusy) return;
		if (!requireActiveHouseholdSession()) return;
		backupBusy = true;
		backupImportError = '';
		try {
			const permissionError = await verifyReplaceHouseholdPermission();
			if (permissionError) {
				backupImportError = permissionError;
				pendingBackupReplace = null;
				return;
			}
			applyValidatedBackupImport('replace', pending.backup, pending.filename);
		} finally {
			backupBusy = false;
		}
	}
	function download(content: string, filename: string, type: string) {
		const url = URL.createObjectURL(new Blob([content], { type }));
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
		URL.revokeObjectURL(url);
	}
	async function deleteAccount(event: SubmitEvent) {
		event.preventDefault();
		if (managedAuth || busy) return;
		error = '';
		if (validatePassword(deletePassword, 'delete')) {
			formSubmitted = true;
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		formSubmitted = false;
		const departingUser = user ? ($state.snapshot(user) as User) : null;
		cancelGenerate(true);
		cancelNutrition(true);
		busy = true;
		try {
			syncing = true;
			clearTimeout(saveTimer);
			kitchenPersistence?.cancel();
			cancelAllAIWorkflows();
			await writeChain;
			await request('/api/auth', { action: 'deleteAccount', password: deletePassword });
			if (departingUser && (!user || user.id !== departingUser.id)) {
				syncing = false;
				return;
			}
			clearTimeout(saveTimer);
			kitchenPersistence?.cancel();
			cancelAllAIWorkflows();
			if (departingUser) {
				try {
					const store = safeBrowserStorage('localStorage');
					if (store) {
						const encodedId = encodeURIComponent(departingUser.id);
						for (const key of Object.keys(store)) {
							if (
								key.startsWith('flavorithm-') &&
								(key.includes(`:${departingUser.id}:`) || key.includes(`:${encodedId}:`))
							)
								store.removeItem(key);
						}
					}
				} catch {
					// Ignore blocked browser storage when clearing account keys.
				}
			}
			clearSessionImportClip(safeBrowserStorage('sessionStorage'));
			restoreGuestSession();
			confirmingInviteId = '';
			stagedScanFile = null;
			stagedScanItems = [];
			pendingVoiceContinuation = null;
			deletePassword = '';
			syncing = false;
			openModal('');
			notify('Your account and personal data have been deleted.');
		} catch (e) {
			error = (e as Error).message;
			syncing = false;
			if (
				!isIdentityMismatch(
					(e as { status?: number })?.status ?? 0,
					(e as { code?: unknown })?.code
				)
			) {
				scheduleAutoSyncIfReady();
			}
			await tick();
			focusFirstInvalid(dialogFormEl);
		} finally {
			busy = false;
		}
	}
	async function sendEmailVerification() {
		if (!requireActiveHouseholdSession()) return;
		if (verificationBusy || !user || user.emailVerified || !capabilities.emailDelivery) return;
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
		if (sessionExpired) {
			profileError = 'Authentication required';
			return;
		}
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
		if (sessionExpired) {
			requireActiveHouseholdSession('Sign in again to change your password.');
			return;
		}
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
		if (busy) return;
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
				const retainedEmail = email;
				clearPendingResetToken();
				if (
					user ||
					members.length ||
					householdInvites.length ||
					canManageHousehold ||
					safeBrowserStorage('localStorage')?.getItem('flavorithm-last-account')
				) {
					clearSignedInBrowserState();
				}
				email = retainedEmail;
				password = '';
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
	async function leaveHousehold(eventOrOptions?: Event | { discardUnsynced?: boolean }) {
		if (busy || householdBusy) return;
		if (householdLocked) {
			requireActiveHouseholdSession();
			return;
		}
		const discardUnsynced = Boolean(
			eventOrOptions &&
			typeof eventOrOptions === 'object' &&
			'discardUnsynced' in eventOrOptions &&
			eventOrOptions.discardUnsynced
		);
		const departingUser = user ? ($state.snapshot(user) as User) : null;
		busy = true;
		householdBusy = true;
		error = '';
		try {
			await executeHouseholdTransition(() => request('/api/household', { action: 'leave' }), {
				allowUnsynced: discardUnsynced,
				beforeClearContext: () => {
					if (discardUnsynced && departingUser) {
						kitchenSync?.discardPending?.(departingUser);
					}
				},
				afterMutated: () => {
					memberToRemove = null;
				}
			});
			openModal('');
			notify('You now have your own kitchen.');
		} catch (e) {
			if (isUnsyncedChangesError(e)) {
				pendingUnsyncedExit = { kind: 'leave' };
				error = '';
				scheduleAutoSyncIfReady();
				return;
			}
			if (
				isIdentityMismatch((e as { status?: number })?.status ?? 0, (e as { code?: unknown })?.code)
			) {
				pendingUnsyncedExit = null;
			}
			error = (e as Error).message;
		} finally {
			busy = false;
			householdBusy = false;
		}
	}

	function downloadShoppingList() {
		commitInlineEdits();
		if (!visibleShopping.length) {
			notify('There are no shopping items to export.');
			return;
		}
		download(
			formatShoppingExportText(visibleShopping, {
				recipesById,
				meals: kitchen.meals,
				attributionIndex: shoppingAttributionIndex
			}),
			'flavorithm-shopping.txt',
			'text/plain'
		);
	}
	async function exportList() {
		if (!requireActiveHouseholdSession('Sign in again to share your shopping list.')) return;
		commitInlineEdits();
		if (!visibleShopping.length) return;
		const text = formatShoppingExportText(visibleShopping, {
			recipesById,
			meals: kitchen.meals,
			attributionIndex: shoppingAttributionIndex
		});
		const shareTitle =
			shoppingStoreFilter !== 'all' && activeShoppingStoreOption
				? `Shopping list — ${activeShoppingStoreOption.label}`
				: 'Shopping list';
		const outcome = await sharePlainText(
			{ title: shareTitle, text, filename: 'flavorithm-shopping.txt' },
			{ navigator: typeof navigator !== 'undefined' ? navigator : undefined, download }
		);
		if (outcome === 'copied') notify('Shopping list copied.');
	}
	async function shareRecipe(recipe: Recipe, servings?: number) {
		if (!requireActiveHouseholdSession(HOUSEHOLD_LOCKED_EXPORT_MESSAGE)) return;
		const target = kitchen.recipes.find((item) => item.id === recipe.id) ?? recipe;
		const text = formatRecipeShareText(target, servings);
		const outcome = await sharePlainText(
			{
				title: target.title.trim() || 'Recipe',
				text,
				filename: recipeShareFilename(target.title)
			},
			{ navigator: typeof navigator !== 'undefined' ? navigator : undefined, download }
		);
		if (outcome === 'copied') notify('Recipe copied.');
	}
	async function shareMealPlan() {
		commitInlineEdits();
		const text = formatMealPlanShareText({
			weekStart: visibleWeekStart,
			meals: kitchen.meals,
			recipes: recipesById
		});
		if (!text) {
			notify('There are no meals planned for this week.');
			return;
		}
		const outcome = await sharePlainText(
			{
				title: `Meal plan (${visibleWeekLabel})`,
				text,
				filename: mealPlanShareFilename(visibleWeekStart)
			},
			{ navigator: typeof navigator !== 'undefined' ? navigator : undefined, download }
		);
		if (outcome === 'copied') notify('Meal plan copied.');
	}
	function exportMealPlanCalendar() {
		commitInlineEdits();
		if (!visibleWeekMeals.length) {
			notify('There are no meals planned for this week.');
			return;
		}
		const ics = formatMealPlanIcs({
			weekStart: visibleWeekStart,
			meals: kitchen.meals,
			recipes: recipesById
		});
		download(ics, mealPlanIcsFilename(visibleWeekStart), 'text/calendar;charset=utf-8');
	}
	async function internetSearch(event?: SubmitEvent) {
		event?.preventDefault();
		if (searchBusy) return;
		if (!capabilities.recipeSearch) {
			error = 'Web recipe search is not configured for this kitchen.';
			await tick();
			focusFirstInvalid(dialogFormEl);
			return;
		}
		const currentQuery = searchQuery;
		if (!user) {
			if (installationAuthMode !== 'invalid') {
				notify(
					managedAuth
						? 'Sign in through your organization to search recipes online.'
						: 'Sign in or create an account to search recipes online.'
				);
			}
			openAuthentication();
			recordAIContinuation({ kind: 'search', query: currentQuery });
			return;
		}
		const owner = snapshotWorkflowOwner(user);
		if (!owner) return;
		const startedInSearchModal = modal === 'search';
		const trimmedQuery = currentQuery.trim();
		if (trimmedQuery !== searchedQuery) {
			searchedQuery = '';
			searchResults = [];
			hasSearchedOnline = false;
		}
		const effectivePrompt = normalizeSearchPrompt(trimmedQuery);
		const attempt = searchWorkflow.start(owner, undefined);
		if (!attempt) return;
		error = '';
		announce('Searching for recipes online…');
		try {
			const result = await ai('search', { prompt: effectivePrompt }, attempt.signal);
			if (
				!searchWorkflow.isCurrent(attempt, user) ||
				(startedInSearchModal && modal !== 'search')
			) {
				return;
			}
			searchedQuery = trimmedQuery;
			searchResults = result.results;
			hasSearchedOnline = true;
			announce(formatWebSearchStatus(searchResults.length));
		} catch (e) {
			if (
				!searchWorkflow.isCurrent(attempt, user) ||
				(startedInSearchModal && modal !== 'search')
			) {
				return;
			}
			error = (e as Error).message;
			await tick();
			if (modal === 'search') focusFirstInvalid(dialogFormEl);
		} finally {
			searchWorkflow.finish(attempt.id);
		}
	}
	// Keep these handlers available to source-level page test harnesses.
	void [
		togglePantryCategorySection,
		handlePantryInputKeydown,
		toggleShoppingChecked,
		editSavedRecipe,
		askRevokeInvite,
		cancelRevokeInvite,
		retryMissingCovers,
		() => coverRestoreError
	];
</script>

{#snippet scanStatusBanner(target: string, fallback: string)}
	<div class="scan-status" in:revealMotion>
		<span><RefreshCw size={17} class="scan-spin" />Scanning photo for ingredients…</span>
		<button
			class="secondary"
			type="button"
			{@attach fromAction(focusHandoff, () => ({ target, fallback }))}
			onclick={() => cancelScan()}
		>
			Cancel
		</button>
	</div>
{/snippet}

{#snippet voiceSession()}
	<VoiceSessionBanner
		busy={voice.busy}
		starting={voice.starting}
		state={voice.state}
		retained={voice.retained}
		error={voice.error}
		retryDisabled={scanBusy}
		onstop={voiceController.stop}
		oncancel={() => voiceController.clearSession()}
		onretry={() => void voiceController.retry()}
		onsettings={voiceController.openSettings}
		onsignin={openVoiceSignIn}
		showSignin={!user && !managedAuth}
		ondiscard={voiceController.discardRecording}
		registerElements={voiceController.registerBannerElements}
	/>
{/snippet}
{#snippet lazyStatus(key: LazyModalKey, label: string, onclose?: () => void)}
	{#if modalErrors[key]}
		<p class="error" role="alert">{modalErrors[key]}</p>
		<div class="dialog-actions">
			{#if onclose}<button class="secondary" onclick={onclose}>Close</button>{/if}
			<button
				class="primary"
				{@attach fromAction(focusHandoff, () => ({
					fallback: '.dialog-close, .butler-fallback-header button'
				}))}
				onclick={() => void loadModal(key)}
			>
				<RefreshCw size={15} /> Try again
			</button>
		</div>
	{:else}
		<p class="muted" role="status">{label}</p>
	{/if}
{/snippet}
{#snippet lazyDialog(
	key: LazyModalKey,
	title: string,
	onclose: () => void,
	headingId?: string,
	returnFocus?: HTMLElement | null
)}
	<ModalDialog
		dialogClass="flavor-dialog wide"
		labelledBy={headingId}
		label={title}
		{returnFocus}
		{onclose}
	>
		<h2 id={headingId}>{title}</h2>
		{@render lazyStatus(key, 'Loading…', onclose)}
		<StatusRegion modal owner={statusOwner} />
	</ModalDialog>
{/snippet}

{#snippet mealPlanFields(idPrefix: 'edit-meal' | 'plan', minDate: string, noteOnly = false)}
	<FormField
		id={`${idPrefix}-date`}
		label={noteOnly ? 'Date' : 'When are we cooking?'}
		error={mealDateError}
		alert={!noteOnly || !mealNoteError}
	>
		{#snippet children(field)}
			<input type="date" min={minDate} bind:value={mealDate} {...field} />
		{/snippet}
	</FormField>
	<FormField id={`${idPrefix}-slot`} label="Meal">
		{#snippet children(field)}
			<select bind:value={mealSlot} {...field}>
				{#each MEAL_SLOTS as slot}<option>{slot}</option>{/each}
			</select>
		{/snippet}
	</FormField>
	{#if !noteOnly}<FormField
			id={`${idPrefix}-servings`}
			label="Servings"
			help={`Enter a whole number from 1 to ${MAX_SERVINGS.toLocaleString('en-US')} servings.`}
			error={mealServingsError}
			alert={!mealDateError}
		>
			{#snippet children(field)}
				<input
					type="number"
					min="1"
					max={MAX_SERVINGS}
					step="1"
					bind:value={plannedServings}
					{...field}
				/>
			{/snippet}
		</FormField>
		<FormField
			id={`${idPrefix}-note`}
			label="Note"
			help={`Optional note up to ${MAX_MEAL_NOTE_LENGTH} characters, such as prep reminders or side dishes.`}
			error={mealNoteError}
			alert={!mealDateError && !mealServingsError}
		>
			{#snippet children(field)}
				<input type="text" maxlength={MAX_MEAL_NOTE_LENGTH} bind:value={mealNote} {...field} />
			{/snippet}
		</FormField>{/if}
{/snippet}

{#if ready && !householdLocked}
	<div inert={!!modal || !!selected || !!editingRecipe || mobileDrawerOpen}>
		{#if butlerActivated && ButlerChatComponent}
			<ButlerChatComponent
				bind:this={butlerChat}
				bind:open={butlerOpen}
				{kitchen}
				activeRecipe={activeButlerRecipe}
				activeRecipeServings={activeButlerRecipe
					? (resumeSelectedServings ?? activeButlerRecipe.servings)
					: undefined}
				activeRecipeCompletedSteps={activeButlerRecipe
					? (cookingSteps[sessionKeyForRecipe(activeButlerRecipe.id)] ?? [])
					: undefined}
				activeMealSummary={activeButlerMealSummary}
				onreturn={() => {
					if (butlerChat?.close) void butlerChat.close();
					else closeBasilFallback();
				}}
				onclearcontext={clearPinnedButlerRecipe}
				onopenrecipe={openAppliedButlerRecipe}
				onclose={restorePinnedButlerRecipe}
				owner={`${user?.id ?? 'guest'}:${user?.householdId ?? ''}`}
				request={askButler}
				apply={applyButler}
				userName={user?.name ?? ''}
				syncing={sendingSync}
				{pendingSync}
			/>
		{:else}
			<button
				type="button"
				class={['butler-launcher', { waiting: sendingSync }]}
				bind:this={butlerFallbackLauncher}
				onpointerenter={() => warmModal('butlerChat')}
				onfocusin={() => warmModal('butlerChat')}
				onclick={openBasil}
				aria-expanded={butlerOpen}
				aria-controls={butlerOpen ? 'butler-panel' : undefined}
				aria-label={ACTION_LABELS.basilChat}
				title={ACTION_LABELS.basilChat}
			>
				<BasilAvatar size={32} active={false} /><span>Basil</span>
				{#if sendingSync}<LoaderCircle
						size={13}
						class="spin launcher-spinner"
						aria-hidden="true"
					/>{/if}
			</button>
			{#if butlerOpen}
				<div
					class="butler-fallback-panel"
					id="butler-panel"
					{@attach fromAction(focusTrap, () => ({ returnFocus: () => butlerFallbackLauncher }))}
					role="dialog"
					aria-modal="true"
					tabindex="-1"
					aria-label="Chat with Basil"
					onkeydown={(event) => {
						if (event.key === 'Escape' && !event.defaultPrevented) {
							event.stopPropagation();
							event.preventDefault();
							closeBasilFallback();
						}
					}}
				>
					<div class="butler-fallback-header">
						<strong>Basil</strong>
						<DialogCloseButton size={20} onclick={() => closeBasilFallback()} />
					</div>
					<div class="butler-fallback-body">
						{@render lazyStatus('butlerChat', 'Summoning Basil…', () => closeBasilFallback())}
					</div>
					<StatusRegion modal owner={statusOwner} />
				</div>
			{/if}
		{/if}
	</div>
{/if}

<svelte:head>
	<title>{nav.find((item) => item.id === page)?.name || 'Discover'} · Flavorithm</title>
</svelte:head>
<svelte:window onkeydown={handleWindowKeydown} onfocusin={handleWindowFocusIn} />
<input
	class="visually-hidden"
	tabindex="-1"
	inert={(!!modal && modal !== 'pantry') ||
		!!selected ||
		!!editingRecipe ||
		butlerOpen ||
		mobileDrawerOpen}
	type="file"
	accept={SCAN_PHOTO_ACCEPT}
	aria-label={scanIngredientsLabel(scanBusy)}
	bind:this={imageInput}
	onchange={scan}
	disabled={scanBusy || busy || voiceBlocking}
/>
<a
	class="skip-link"
	inert={!!modal ||
		!!selected ||
		!!editingRecipe ||
		butlerOpen ||
		mobileDrawerOpen ||
		householdLocked ||
		unhydratedReadOnly}
	href="#kitchen-content"
>
	Skip to kitchen content
</a>
{#if (householdLocked && !['auth', 'recover', 'reset'].includes(modal)) || unhydratedReadOnly}
	<section class="locked-household kitchen-lock-overlay" role="status" aria-live="polite">
		{#if householdLocked}
			<h1>Household kitchen locked</h1>
			<p>Session expired · Sign in to unlock.</p>
			<p>
				Your session for <b>{user?.email}</b> expired.{pendingSync
					? ' Pending edits stay saved on this device for your account and household.'
					: ''} Sign in again to view, edit, or export this household, or sign out to return to your guest
				kitchen.
			</p>
			<div class="locked-household-actions">
				<button class="primary" type="button" onclick={startSessionRenewal}>
					Sign in to unlock
				</button>
				<button class="secondary" type="button" onclick={() => void logout()}>
					Sign out to guest kitchen
				</button>
			</div>
		{:else}
			<p>Your confirmed kitchen is still loading. Editing will unlock after sync finishes.</p>
			<button class="secondary" type="button" onclick={() => void reconnectKitchen()}>
				Retry sync
			</button>
		{/if}
	</section>
{/if}
{#if !householdLocked}<div
		class="app-shell"
		inert={!!modal ||
			!!selected ||
			!!editingRecipe ||
			butlerOpen ||
			householdLocked ||
			unhydratedReadOnly}
	>
		<MobileDrawer
			open={mobileNav}
			modal={mobileDrawerOpen}
			hidden={mobileViewport && !mobileNav}
			trigger={mobileMenuButton}
			onclose={() => (mobileNav = false)}
		>
			<a class="brand" href="/" aria-label="Flavorithm home">
				<img src="/favicon.svg" alt="" /><span>flavorithm<span class="brand-dot">✳</span></span>
			</a>
			<nav>
				{#each nav as item}<button
						class={{ current: page === item.id }}
						aria-current={page === item.id ? 'page' : undefined}
						onclick={() => navigate(item.id)}
					>
						<item.icon size={19} strokeWidth={1.65} /><span>
							{item.name}
						</span>{#if item.id === 'shopping' && remainingShoppingCount}<small>
								{remainingShoppingCount}
							</small>{/if}
					</button>{/each}
			</nav>
			<div class="bottom-nav">
				<button type="button" onclick={household}>
					<Users size={18} aria-hidden="true" />
					{ACTION_LABELS.myHousehold}
					<Plus size={15} aria-hidden="true" />
				</button><button
					type="button"
					onpointerenter={warmSettings}
					onfocusin={warmSettings}
					onclick={() => openSettings()}
				>
					<Settings size={18} aria-hidden="true" /> Settings & themes
				</button><ToggleButton
					pressed={kitchen.preferences.dark}
					onclick={() => {
						kitchen.preferences.dark = !kitchen.preferences.dark;
					}}
				>
					{#if kitchen.preferences.dark}<Sun size={18} aria-hidden="true" />{:else}<Moon
							size={18}
							aria-hidden="true"
						/>{/if}Dark mode<span
						class={['mode-toggle', { on: kitchen.preferences.dark }]}
						aria-hidden="true"
					></span>
				</ToggleButton>
			</div>
			<button
				type="button"
				class="profile-button"
				onpointerenter={() => {
					if (user) warmSettings();
				}}
				onfocusin={() => {
					if (user) warmSettings();
				}}
				onclick={() => (user ? openSettings() : openAuthentication())}
			>
				<span class="profile-avatar">{accountCopy.initial}</span><span class="visually-hidden">
					{' '}
				</span><span>
					<b>{accountCopy.title}</b><span class="visually-hidden">{' '}</span><small>
						{accountCopy.subtitle}
					</small>
				</span><ArrowUpRight size={16} aria-hidden="true" />
			</button>
		</MobileDrawer>
		<main id="kitchen-content" tabindex="-1" inert={mobileDrawerOpen}>
			<header
				class="topbar"
				{@attach fromAction(trackStickyTopClearance, () => ({
					property: '--topbar-clearance',
					heightProperty: '--topbar-height'
				}))}
			>
				<button
					class="icon-button mobile-menu"
					bind:this={mobileMenuButton}
					aria-expanded={mobileNav}
					aria-controls="kitchen-sidebar"
					onclick={() => (mobileNav = !mobileNav)}
					aria-label="Toggle navigation"
				>
					<Menu size={22} />
				</button>
				<div class="breadcrumb">
					<b>{nav.find((n) => n.id === page)?.name || 'Discover'}</b>
				</div>
				<div class="topbar-actions">
					<ToggleButton
						class="icon-button"
						label="Dark color mode"
						pressed={kitchen.preferences.dark}
						onclick={() => (kitchen.preferences.dark = !kitchen.preferences.dark)}
					>
						{#if kitchen.preferences.dark}<Sun size={18} aria-hidden="true" />{:else}<Moon
								size={18}
								aria-hidden="true"
							/>{/if}
					</ToggleButton><button
						type="button"
						class="icon-button"
						aria-label={ACTION_LABELS.myHousehold}
						onclick={household}
					>
						<Users size={18} aria-hidden="true" />
					</button><button
						type="button"
						class="top-avatar"
						onpointerenter={() => {
							if (user) warmSettings();
						}}
						onfocusin={() => {
							if (user) warmSettings();
						}}
						onclick={() => (user ? openSettings() : openAuthentication())}
					>
						<span>{accountCopy.initial}</span><span class="visually-hidden">
							{` ${accountCopy.title} ${accountCopy.subtitle}`}
						</span>
					</button>
				</div>
			</header>
			<div class="main-content">
				{#if activeCookingBarSession}{const cookingServings = $derived(
						resolveCookingSessionServings(
							activeCookingBarSession.session,
							activeCookingBarSession.meal?.servings,
							activeCookingBarSession.recipe.servings
						)
					)}{const totalSteps = $derived(
						activeCookingBarSession.recipe.steps.length
					)}{const doneSteps = $derived(activeCookingBarSession.session.completedSteps.length)}
					<div
						class="cooking-resume-bar"
						role="region"
						aria-label="Active cooking session"
						in:revealMotion
					>
						<div class="cooking-resume-copy">
							<span class="cooking-resume-title">
								<strong>Cooking</strong> · {activeCookingBarSession.recipe.title}
							</span>
							<span class="cooking-resume-meta">
								{cookingServings}
								{cookingServings === 1 ? 'serving' : 'servings'}{#if totalSteps > 0}{' '}· {doneSteps}/{totalSteps}
									{totalSteps === 1 ? 'step' : 'steps'}{/if}
							</span>
						</div>
						<div class="cooking-resume-actions">
							<button
								type="button"
								class="primary cooking-resume-button"
								onclick={() => resumeCookingSession(activeCookingBarSession!)}
							>
								Resume
							</button><button
								type="button"
								class="secondary cooking-dismiss-button"
								aria-label={prefixSafeLabel(
									'Dismiss',
									`active cooking session for ${normalizeLabelPart(activeCookingBarSession.recipe.title) || 'recipe'}`
								)}
								{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
								onclick={() => dismissCookingSession(activeCookingBarSession!)}
							>
								Dismiss
							</button>
						</div>
					</div>{/if}
				{#if user}<SyncStatus
						sessionExpired={householdLocked}
						{kitchen}
						{online}
						ready={syncReady}
						pending={pendingSync}
						syncing={sendingSync}
						revalidating={revalidatingSync}
						lastCheckedAt={lastSyncCheckedAt}
						now={syncClockNow}
						{conflicts}
						error={syncErrors ||
							(!householdLocked && quarantinedSync
								? 'A saved offline journal entry could not be read safely and was quarantined.'
								: '')}
						quarantined={quarantinedSync}
						{detachedRecovery}
						{detachedRecoveryEntries}
						{discardRecovery}
						coverPendingCount={coverPendingIds.length}
						retryCovers={retryMissingCovers}
						{dismissMissingCovers}
						syncNow={() => {
							void syncKitchenNow();
						}}
						retry={() => {
							void reconnectKitchen();
						}}
						resolve={(choice) => {
							void retrySync(choice, reviewedEtag);
						}}
						exportPending={exportPendingChanges}
						coverSyncActive={coverRestoreActive}
						coverSyncUploaded={coverRestoreUploaded}
						coverSyncTotal={coverRestoreTotal}
						coverIssues={coverSyncIssues}
					/>{/if}
				{#if showStarter && hasSampleRecords}<div class="starter-note">
						<span><Sparkles size={14} /> Sample kitchen</span><button
							{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
							onclick={freshKitchen}
						>
							Clear sample data
						</button><button
							aria-label="Dismiss sample kitchen notice"
							{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
							onclick={() => {
								showStarter = false;
								localStorage.setItem('flavorithm-started', 'yes');
							}}
						>
							<X size={13} />
						</button>
					</div>{/if}
				{#if scanBusy && modal !== 'pantry'}{@render scanStatusBanner(
						`button[aria-label="${ACTION_LABELS.scanIngredients}"], .pantry-summary div button`,
						'#kitchen-content'
					)}{:else if scanReviewReady && modal !== 'pantry'}<div
						class="scan-status"
						in:revealMotion
					>
						<span>
							<Sparkles size={17} aria-hidden="true" />Scanned ingredients are ready to review.
						</span>
						<div class="scan-status-actions">
							<button class="secondary" type="button" onclick={() => openScanReview()}>
								Review ingredients
							</button><button
								class="text-button"
								type="button"
								aria-label={prefixSafeLabel('Dismiss', 'scanned ingredients notice')}
								{@attach fromAction(focusHandoff, () => ({
									target: `button[aria-label="${ACTION_LABELS.scanIngredients}"], .pantry-summary div button`,
									fallback: '#kitchen-content'
								}))}
								onclick={dismissScanReview}
							>
								Dismiss
							</button>
						</div>
					</div>
				{:else if stagedScanFile && modal !== 'pantry'}<div class="scan-status" in:revealMotion>
						<span>
							<Camera size={17} aria-hidden="true" /><span>
								Photo staged: <b>{stagedScanFile.name}</b>
							</span>
						</span>
						<div class="scan-status-actions">
							<button class="secondary" type="button" onclick={openStagedScan}>
								Review staged photo
							</button><button
								class="text-button"
								type="button"
								aria-label={prefixSafeLabel('Dismiss', 'staged photo notice')}
								{@attach fromAction(focusHandoff, () => ({
									target: `button[aria-label="${ACTION_LABELS.scanIngredients}"], .pantry-summary div button`,
									fallback: '#kitchen-content'
								}))}
								onclick={dismissStagedScan}
							>
								Dismiss
							</button>
						</div>
					</div>{/if}
				{#if page === 'discover' || page === 'saved'}
					{#if page === 'discover' && showPreferenceSetupPrompt}<div
							class="preference-setup-prompt"
							role="region"
							aria-label="Set up recipe preferences"
						>
							<div class="preference-setup-copy">
								<strong>Personalize your kitchen</strong>
								<span>
									Save your cooking time, favorite cuisines, dietary style, or ingredients to avoid.
								</span>
							</div>
							<div class="preference-setup-actions">
								<button type="button" class="secondary" onclick={openOnboarding}>
									<SlidersHorizontal size={15} aria-hidden="true" /> Set preferences
								</button><button
									type="button"
									class="text-button"
									aria-label={prefixSafeLabel('Dismiss', 'recipe preferences prompt')}
									{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
									onclick={dismissPreferencePrompt}
								>
									Dismiss
								</button>
							</div>
						</div>{/if}
					<section class="page-heading" in:revealMotion|global={{ y: 16, duration: 450 }}>
						<div>
							<h1>
								<span class="desktop-title">
									{page === 'saved' ? 'Your recipe collection' : 'Discover recipes'}
								</span><span class="mobile-title">
									{page === 'saved' ? 'Saved recipes' : 'Recipes'}
								</span><span class="heading-spark" aria-hidden="true">✴</span>
							</h1>
						</div>
						<button class="text-button taste-note" type="button" onclick={openOnboarding}>
							<span class="preference-label">
								{ACTION_LABELS.editRecipePreferences}
							</span><SlidersHorizontal size={18} aria-hidden="true" />
						</button>
					</section>
					{#if page === 'discover'}<div class="mobile-pantry-actions">
							<button class="secondary" type="button" onclick={() => openModal('pantry')}>
								<Plus size={18} aria-hidden="true" />{ACTION_LABELS.addIngredients}
							</button>
							<button
								class="secondary"
								type="button"
								aria-label={scanIngredientsLabel(scanBusy)}
								aria-busy={scanBusy}
								{@attach fromAction(busyAction, () => scanBusy || busy || voiceBlocking)}
								onclick={openPantryPhotoScan}
							>
								<Camera size={19} aria-hidden="true" />
							</button>
							<button
								class="secondary"
								type="button"
								aria-label={ACTION_LABELS.dictateIngredients}
								{@attach fromAction(busyAction, () => scanBusy || busy || voiceBusy)}
								onpointerenter={() => warmModal('voiceCapture')}
								onfocusin={() => warmModal('voiceCapture')}
								onclick={dictate}
							>
								<Mic size={19} aria-hidden="true" />
							</button>
						</div>{/if}
					{#if page === 'discover'}<section
							class="inspiration-banner"
							in:revealMotion|global={{ y: 20, delay: 100, duration: 500 }}
						>
							<div class="banner-copy">
								<h2>What’s in your kitchen?</h2>
								<p>Add ingredients to inspire your recipes.</p>
								<div class="banner-actions">
									<button class="cream-button" type="button" onclick={() => openModal('pantry')}>
										<Plus size={17} aria-hidden="true" />
										{ACTION_LABELS.addIngredients}
										<ArrowRight size={17} aria-hidden="true" />
									</button><button
										class="banner-icon"
										type="button"
										aria-label={scanIngredientsLabel(scanBusy)}
										aria-busy={scanBusy}
										{@attach fromAction(busyAction, () => scanBusy || busy || voiceBlocking)}
										onclick={openPantryPhotoScan}
									>
										<Camera size={20} aria-hidden="true" />
									</button><button
										class="banner-icon"
										type="button"
										aria-label={ACTION_LABELS.dictateIngredients}
										{@attach fromAction(busyAction, () => scanBusy || busy || voiceBusy)}
										onpointerenter={() => warmModal('voiceCapture')}
										onfocusin={() => warmModal('voiceCapture')}
										onclick={dictate}
									>
										<Mic size={20} aria-hidden="true" />
									</button>
								</div>
							</div>
							<div
								class="banner-visual"
								{@attach fromAction(recipeCover, () => '/recipe-covers/garden.svg')}
							>
								<img
									src="https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=800&q=85"
									alt="A colorful bowl of fresh vegetables and greens"
								/><span class="visual-spark">✳</span>
							</div>
						</section>{/if}
					<section class="recipe-section">
						<div class="section-heading">
							<div>
								<h2>
									{page === 'saved' ? 'Saved recipes' : 'Recipe ideas'}<span
										class="small-spark"
										aria-hidden="true"
									>
										✷
									</span>
								</h2>
							</div>
							<div class="recipe-actions">
								{#if page === 'saved' && hasSavedCollectionRecipes}<button
										bind:this={selectRecipesButton}
										class={['secondary select-recipes-button', { active: selectingRecipes }]}
										type="button"
										aria-pressed={selectingRecipes}
										onclick={toggleSelectingRecipes}
									>
										<Check size={16} aria-hidden="true" />Select recipes
									</button>{/if}
								<button
									class="secondary"
									type="button"
									onpointerenter={() => warmModal('recipeEditor')}
									onfocusin={() => warmModal('recipeEditor')}
									onclick={openNewRecipe}
								>
									<Plus size={17} aria-hidden="true" />New recipe
								</button>
								<button
									class="secondary"
									type="button"
									onpointerenter={() => warmModal('recipeImport')}
									onfocusin={() => warmModal('recipeImport')}
									onclick={() => openImport()}
								>
									<Plus size={17} aria-hidden="true" />Import
								</button>
								{#if capabilities.recipeSearch}<button
										class="secondary recipe-search-action"
										type="button"
										onclick={() => openOnlineSearch()}
									>
										<Search size={17} aria-hidden="true" />Find recipes online
									</button>{/if}
								<button class="primary" type="button" onclick={() => openGenerate()}>
									<Sparkles size={17} aria-hidden="true" />
									{ACTION_LABELS.generateRecipes}
								</button>
							</div>
						</div>
						<div class="recipe-toolbar">
							<div
								class={[
									'filter-tabs-scroll',
									{
										'can-scroll-left': filterOverflow.left,
										'can-scroll-right': filterOverflow.right
									}
								]}
							>
								<div
									class="filter-tabs"
									role="group"
									aria-label="Filter recipes"
									bind:this={filterTabs}
									onscroll={syncFilterOverflow}
								>
									<ToggleButton
										data-filter={DEFAULT_RECIPE_FILTER}
										class={{ active: isForYouActive }}
										pressed={isForYouActive}
										onclick={selectForYouFilter}
									>
										<Sparkles size={14} aria-hidden="true" />{DEFAULT_RECIPE_FILTER}
									</ToggleButton><ToggleButton
										data-filter={PANTRY_FILTER}
										class={{ active: isPantryFilterActive }}
										pressed={isPantryFilterActive}
										onclick={togglePantryFilter}
									>
										<Carrot size={14} aria-hidden="true" />{PANTRY_FILTER}
									</ToggleButton>
									{#if page === 'saved'}{#each savedFilterPills as pill (pill.id)}<ToggleButton
												data-saved-filter={pill.id}
												class={{ active: pill.active, 'saved-filter-pill': true }}
												pressed={pill.active}
												onclick={() => handleToggleSavedFilterPill(pill.id)}
											>
												<BookOpen size={13} aria-hidden="true" /><span>{pill.name}</span><span
													class="pinned-pill-count"
												>
													({pill.count})
												</span>
											</ToggleButton>{/each}{#each savedPinnedTagPills as pill (pill.key)}<ToggleButton
												data-pinned-tag={pill.label}
												class={{ active: pill.active, 'pinned-tag-pill': true }}
												pressed={pill.active}
												onclick={() => toggleTagFilterFromPill(pill.label)}
											>
												<Pin size={13} aria-hidden="true" /><span>{pill.label}</span><span
													class="pinned-pill-count"
												>
													({pill.count})
												</span>
											</ToggleButton>{/each}{/if}
									<ToggleButton
										data-filter={QUICK_AND_EASY_FILTER}
										class={{ active: isQuickAndEasyActive }}
										pressed={isQuickAndEasyActive}
										onclick={toggleQuickAndEasyFilter}
									>
										{QUICK_AND_EASY_FILTER}
									</ToggleButton>{#each RECIPE_PRESET_FILTERS as item (item)}{const presetActive =
											$derived(selectedPresets.includes(item) || filter === item)}<ToggleButton
											data-filter={item}
											class={{ active: presetActive }}
											pressed={presetActive}
											onclick={() => togglePresetFilter(item)}
										>
											{item}
										</ToggleButton>{/each}
									<ToggleButton
										data-filter="cooked"
										class={{ active: cookStatus === 'cooked' }}
										pressed={cookStatus === 'cooked'}
										onclick={() => {
											const nextActive = cookStatus !== 'cooked';
											cookStatus = nextActive ? 'cooked' : 'all';
											if (nextActive) {
												requestFilterTabScroll('cooked');
											} else {
												clearFilterTabScroll();
											}
											announceRecipeFilter(false);
										}}
									>
										Cooked
									</ToggleButton>
									<ToggleButton
										data-filter="never-cooked"
										class={{ active: cookStatus === 'never-cooked' }}
										pressed={cookStatus === 'never-cooked'}
										onclick={() => {
											const nextActive = cookStatus !== 'never-cooked';
											cookStatus = nextActive ? 'never-cooked' : 'all';
											if (nextActive) {
												requestFilterTabScroll('never-cooked');
											} else {
												clearFilterTabScroll();
											}
											announceRecipeFilter(false);
										}}
									>
										Never cooked
									</ToggleButton>
									{#if (page === 'discover' || page === 'saved') && hasDietaryRestrictions}<ToggleButton
											data-filter="hide-conflicts"
											class={{ active: hideConflictingRecipes }}
											pressed={hideConflictingRecipes}
											onclick={() => {
												const nextActive = !hideConflictingRecipes;
												hideConflictingRecipes = nextActive;
												if (nextActive) {
													requestFilterTabScroll('hide-conflicts');
												} else {
													clearFilterTabScroll();
												}
												announceRecipeFilter(false);
											}}
										>
											Hide conflicts
										</ToggleButton>{/if}
									<ToggleButton
										data-filter="hidden"
										class={{ active: showHiddenRecipes }}
										pressed={showHiddenRecipes}
										onclick={() => {
											const nextActive = !showHiddenRecipes;
											showHiddenRecipes = nextActive;
											if (nextActive) {
												requestFilterTabScroll('hidden');
											} else {
												clearFilterTabScroll();
											}
											announceRecipeFilter(false);
										}}
									>
										Hidden recipes
									</ToggleButton>
								</div>
							</div>
							<div class="recipe-toolbar-controls">
								<div class="recipe-toolbar-search-row">
									<div class={['search-box', { 'has-clear': query.length > 0 }]}>
										<Search size={17} aria-hidden="true" /><input
											type="search"
											aria-label="Search recipes"
											placeholder="Search recipes"
											bind:value={query}
											oninput={() => announceRecipeFilter(true)}
										/>{#if query}<button
												type="button"
												class="search-clear"
												aria-label="Clear search"
												{@attach fromAction(focusHandoff, () => ({
													within: '.search-box',
													target: 'input'
												}))}
												onclick={() => {
													query = '';
													announceRecipeFilter(false);
												}}
											>
												<X size={16} aria-hidden="true" />
											</button>{/if}
									</div>
									<DisclosureButton
										class={{
											'recipe-filters-toggle': true,
											'has-active': activeSecondaryFilterCount > 0
										}}
										expanded={mobileFiltersOpen}
										controls="recipe-filters-panel"
										onclick={() => {
											mobileFiltersOpen = !mobileFiltersOpen;
										}}
									>
										<SlidersHorizontal size={16} aria-hidden="true" /><span>
											Filters
										</span>{#if activeSecondaryFilterCount > 0}<span class="visually-hidden">
												{' '}
											</span><span class="recipe-filters-badge">
												{activeSecondaryFilterCount}<span class="visually-hidden">{' active'}</span>
											</span>{/if}<ChevronDown
											size={16}
											aria-hidden="true"
											class="recipe-filters-chevron"
										/>
									</DisclosureButton>
								</div>
								<div
									id="recipe-filters-panel"
									class={['recipe-toolbar-secondary', { open: mobileFiltersOpen }]}
								>
									<div class="recipe-facet-picker">
										<SearchPicker
											compact
											queryMode
											label="Filter by tag or cuisine"
											placeholder="Tag or cuisine…"
											emptyMessage="No matching tags or cuisines."
											options={facetPickerOptions}
											value={facetPickerValue}
											fallback={facetPickerFallback}
											onselect={selectFacetOption}
										/>
									</div>
									{#if page === 'saved'}<div class="recipe-cookbook-picker">
											<SearchPicker
												compact
												icon="book"
												selectedPrefix="Cookbooks: "
												label="Cookbooks"
												placeholder="Cookbooks"
												emptyMessage={savedFilters.length
													? 'No matching cookbooks.'
													: 'No saved cookbooks yet. Filter recipes and click Save filter.'}
												options={savedFilterPickerOptions}
												value={activeSavedFilterId ?? ''}
												fallback={activeSavedFilter?.name ?? ''}
												onselect={handleSelectSavedFilter}
												onremove={handleDeleteSavedFilter}
											/>
										</div>{/if}
									<div class="recipe-filter-select">
										<label class="visually-hidden" for="recipe-max-time-select">
											Max time
										</label><select
											id="recipe-max-time-select"
											aria-invalid="false"
											value={maxTime === null ? '' : String(maxTime)}
											onchange={(event) => {
												const raw = event.currentTarget.value;
												const parsed = Number(raw);
												maxTime = raw && isRecipeMaxTimeOption(parsed) ? parsed : null;
												if (filter === QUICK_AND_EASY_FILTER) filter = DEFAULT_RECIPE_FILTER;
												announceRecipeFilter(false);
											}}
										>
											<option value="">Max time: Any</option>
											{#each RECIPE_MAX_TIME_OPTIONS as option (option.value)}<option
													value={String(option.value)}
												>
													{option.label}
												</option>{/each}
										</select>
									</div>
									<div class="recipe-filter-select">
										<label class="visually-hidden" for="recipe-rating-select">Rating</label><select
											id="recipe-rating-select"
											aria-invalid="false"
											value={ratingFilter}
											onchange={(event) => {
												const raw = event.currentTarget.value;
												ratingFilter = isRecipeRatingFilter(raw) ? raw : 'any';
												announceRecipeFilter(false);
											}}
										>
											{#each RECIPE_RATING_FILTER_OPTIONS as option (option.id)}<option
													value={option.id}
												>
													{option.label}
												</option>{/each}
										</select>
									</div>
									<div class="recipe-sort-control">
										<label for="recipe-sort-select">Sort</label><select
											id="recipe-sort-select"
											aria-invalid="false"
											value={activeSort}
											onchange={(event) => {
												sortByView[activeView] = event.currentTarget.value as RecipeSortMode;
												announceRecipeFilter(false);
											}}
										>
											{#each RECIPE_SORT_OPTIONS as option (option.id)}<option value={option.id}>
													{option.label}
												</option>{/each}
										</select>
									</div>
								</div>
								<button
									type="button"
									class="secondary recipe-random-button"
									disabled={recipes.length === 0}
									onclick={pickRandomVisibleRecipe}
								>
									<Shuffle size={16} aria-hidden="true" />
									Pick random
								</button>
							</div>
						</div>
						{#if activeRecipeFilters}<div
								class="active-recipe-filters"
								role="group"
								aria-label="Active recipe filters"
							>
								{#if pantryOnly}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip="pantry"
										aria-label={`${PANTRY_FILTER}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={clearPantryFilter}
									>
										<span>{PANTRY_FILTER}</span><X size={14} aria-hidden="true" />
									</button>{/if}
								{#if isPantryFilterActive && pantryReadiness !== 'any'}{const readinessLabel =
										$derived(formatPantryReadinessLabel(pantryReadiness))}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip={`pantry-readiness:${pantryReadiness}`}
										aria-label={`${readinessLabel}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'.pantry-readiness-group button, .recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={clearPantryReadinessFilter}
									>
										<span>{readinessLabel}</span><X size={14} aria-hidden="true" />
									</button>{/if}
								{#if maxTime !== null}{const timeLabel = $derived(
										formatRecipeMaxTimeLabel(maxTime)
									)}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip={`max-time:${maxTime}`}
										aria-label={`Time: ${timeLabel}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'#recipe-max-time-select, .recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={clearMaxTimeFilter}
									>
										<span>Time: {timeLabel}</span><X size={14} aria-hidden="true" />
									</button>{/if}
								{#if ratingFilter !== 'any'}{const ratingLabel = $derived(
										formatRecipeRatingFilterLabel(ratingFilter)
									)}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip={`rating:${ratingFilter}`}
										aria-label={`Rating: ${ratingLabel}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'#recipe-rating-select, .recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={clearRatingFilter}
									>
										<span>Rating: {ratingLabel}</span><X size={14} aria-hidden="true" />
									</button>{/if}
								{#each selectedPresets as preset (preset)}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip={`preset:${normalizeRecipeFacetKey(preset)}`}
										aria-label={`${preset}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={() => removePresetFilter(preset)}
									>
										<span>{preset}</span><X size={14} aria-hidden="true" />
									</button>{/each}
								{#if cookStatus !== 'all'}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip={`cook-status:${cookStatus}`}
										aria-label={`${cookStatus === 'cooked' ? 'Cooked' : 'Never cooked'}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={() => {
											cookStatus = 'all';
											announceRecipeFilter(false);
										}}
									>
										<span>{cookStatus === 'cooked' ? 'Cooked' : 'Never cooked'}</span><X
											size={14}
											aria-hidden="true"
										/>
									</button>{/if}
								{#if selectedCuisine.trim()}<button
										type="button"
										class="active-filter-chip"
										data-facet-chip={`cuisine:${normalizeRecipeFacetKey(selectedCuisine)}`}
										aria-label={`Cuisine: ${selectedCuisine}, remove filter`}
										{@attach fromAction(focusHandoff, () => ({
											row: '.active-filter-chip',
											target: '.active-filter-chip',
											fallback:
												'.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
										}))}
										onclick={clearCuisineFilter}
									>
										<span>Cuisine: {selectedCuisine}</span><X size={14} aria-hidden="true" />
									</button>{/if}
								{#each selectedTags as activeTag (normalizeRecipeFacetKey(activeTag))}{const pinned =
										$derived(isPinnedRecipeTag(kitchen.preferences.pinnedTags, activeTag))}<span
										class="active-tag-chip-group"
									>
										<button
											type="button"
											class="active-filter-chip"
											data-facet-chip={`tag:${normalizeRecipeFacetKey(activeTag)}`}
											aria-label={`Tag: ${activeTag}, remove filter`}
											{@attach fromAction(focusHandoff, () => ({
												row: '.active-filter-chip',
												target: '.active-filter-chip',
												fallback:
													'.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
											}))}
											onclick={() => removeTagFilter(activeTag)}
										>
											<span>Tag: {activeTag}</span><X size={14} aria-hidden="true" />
										</button>{#if page === 'saved'}<button
												type="button"
												class={['pin-filter-tag', { pinned }]}
												aria-pressed={pinned}
												aria-label={prefixSafeLabel(pinned ? 'Pinned' : 'Pin', `tag ${activeTag}`)}
												onclick={() => handleTogglePinnedTag(activeTag)}
											>
												<Pin size={13} aria-hidden="true" /><span>{pinned ? 'Pinned' : 'Pin'}</span>
											</button>{/if}
									</span>{/each}
								{#if page === 'saved'}<div
										class="save-filter-popover-anchor"
										bind:this={saveFilterAnchor}
									>
										<button
											type="button"
											class="save-filter-trigger"
											bind:this={saveFilterButton}
											aria-expanded={saveFilterOpen}
											aria-haspopup="dialog"
											aria-controls={saveFilterOpen ? 'save-filter-popover' : undefined}
											onclick={toggleSaveFilterPopover}
										>
											Save filter
										</button>{#if saveFilterOpen}<div
												id="save-filter-popover"
												class="save-filter-popover"
												role="dialog"
												aria-label="Save filter as cookbook"
											>
												<form class="save-filter-form" onsubmit={handleSaveFilterSubmit}>
													<label for="save-filter-name-input">Cookbook name</label>
													<input
														id="save-filter-name-input"
														type="text"
														maxlength={MAX_SAVED_FILTER_NAME_LENGTH}
														placeholder="e.g. Weeknight 30m"
														bind:this={saveFilterNameInput}
														bind:value={saveFilterName}
														aria-invalid={Boolean(saveFilterError)}
														aria-describedby={saveFilterError
															? 'save-filter-error'
															: 'save-filter-summary'}
														oninput={() => {
															if (saveFilterError) saveFilterError = '';
														}}
													/>
													<p id="save-filter-summary" class="save-filter-summary">
														{activeFilterCriteriaCount}
														{activeFilterCriteriaCount === 1 ? 'active filter' : 'active filters'} ·
														{recipes.length}
														{recipes.length === 1 ? 'matching recipe' : 'matching recipes'}
													</p>
													{#if saveFilterError}<p
															id="save-filter-error"
															class="error field-error"
															role="alert"
														>
															{saveFilterError}
														</p>{/if}
													<div class="save-filter-actions">
														<button type="submit" class="primary save-filter-submit">Save</button>
														<button
															type="button"
															class="text-button save-filter-cancel"
															onclick={() => closeSaveFilterPopover(true)}
														>
															Cancel
														</button>
													</div>
												</form>
											</div>{/if}
									</div>{/if}
								<button
									type="button"
									class="text-button clear-facet-filters"
									aria-label={prefixSafeLabel('Reset filters', 'in filter bar')}
									{@attach fromAction(focusHandoff, () => ({
										within: '.recipe-section',
										target:
											'.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
									}))}
									onclick={resetRecipeFilters}
								>
									Reset filters
								</button>
							</div>{/if}
						{#if isPantryFilterActive}
							<div class="discover-pantry-bar">
								<div class="discover-pantry-lead">
									<div
										class="pantry-readiness-group"
										role="group"
										aria-label="Pantry readiness filter"
									>
										{#each PANTRY_READINESS_OPTIONS as option (option.value)}<button
												type="button"
												class={[
													'pantry-readiness-button',
													{ active: pantryReadiness === option.value }
												]}
												aria-pressed={pantryReadiness === option.value}
												onclick={() => setPantryReadiness(option.value)}
											>
												{option.label} ({pantryReadinessCounts[option.value]})
											</button>{/each}
									</div>
									{#if activePriorityPantry.length}
										<span class="discover-pantry-priority">
											Prioritizing expiring ingredients: <b>
												{activePriorityPantry.map((item) => item.name).join(', ')}
											</b>
										</span>
									{/if}
								</div>
								<div class="discover-pantry-actions">
									{#if activePriorityPantry.length}<button
											class="text-button"
											{@attach fromAction(focusHandoff, () => ({
												within: '.discover-pantry-actions',
												target: 'button'
											}))}
											onclick={() => {
												priorityPantryIds = [];
												announceRecipeFilter(false);
											}}
										>
											All pantry matches
										</button>{/if}
									<button class="secondary" onclick={() => openGenerate()}>
										<Sparkles size={16} aria-hidden="true" />
										{ACTION_LABELS.generateRecipes}
									</button>
								</div>
							</div>
						{/if}
						{#if hasDietaryRestrictions}
							<p class="discover-scope-note">
								Dietary and allergy filtering scans ingredients and tags only — recipe steps and
								notes are not scanned. Always check package labels before cooking.
							</p>
						{/if}
						{#if page === 'saved' && selectingRecipes}<div
								class="batch-recipe-bar"
								role="region"
								aria-label="Batch recipe selection"
							>
								<div class="batch-recipe-summary">
									<span class="batch-count-badge" aria-hidden="true">{selectedBatchCount}</span>
									<strong>
										{selectedBatchCount > 0
											? `${selectedBatchCount} saved ${selectedBatchCount === 1 ? 'recipe' : 'recipes'} selected`
											: 'Select saved recipes below to edit tags, unsave, hide, or delete in batch'}
									</strong>
								</div>
								{#if hiddenSelectedBatchCount > 0}<div class="batch-hidden-warning" role="status">
										<span>
											Includes {hiddenSelectedBatchCount}
											{hiddenSelectedBatchCount === 1 ? 'recipe' : 'recipes'} hidden by active filters
											— batch actions apply to
											{hiddenSelectedBatchCount === 1 ? 'it' : 'them'} too.
										</span>
										<button
											type="button"
											class="text-button batch-drop-hidden"
											{@attach fromAction(focusHandoff, () => ({
												within: '.batch-recipe-bar',
												target: '.batch-edit-tags-button',
												fallback: '.batch-cancel-selection'
											}))}
											onclick={dropHiddenBatchRecipes}
										>
											Drop hidden
										</button>
									</div>{/if}
								<div class="batch-recipe-actions">
									{#if recipes.length > 0 && recipes.some((item) => item.saved && !selectedBatchRecipeIds[item.id])}<button
											type="button"
											class="text-button batch-select-visible"
											{@attach fromAction(focusHandoff, () => ({
												within: '.batch-recipe-actions',
												target: '.batch-edit-tags-button',
												fallback: '.batch-cancel-selection'
											}))}
											onclick={selectAllVisibleSavedRecipes}
										>
											Select visible ({recipes.filter((item) => item.saved).length})
										</button>{/if}
									<div class="batch-tag-menu-anchor" bind:this={batchTagMenuAnchor}>
										<button
											bind:this={batchEditTagsButton}
											type="button"
											class={['secondary batch-edit-tags-button', { active: batchTagMenuOpen }]}
											disabled={selectedBatchCount === 0}
											aria-expanded={batchTagMenuOpen}
											aria-controls={batchTagMenuOpen ? 'batch-tag-popover' : undefined}
											onclick={() => void openOrToggleBatchTagMenu()}
										>
											<Tag size={15} aria-hidden="true" />Edit tags{#if batchPendingEditCount > 0}<span
													class="batch-pending-badge"
													aria-label={`${batchPendingEditCount} pending ${batchPendingEditCount === 1 ? 'change' : 'changes'}`}
												>
													{batchPendingEditCount}
												</span>{/if}
										</button>
										{#if batchTagMenuOpen && selectedBatchCount > 0}<div
												id="batch-tag-popover"
												class="batch-tag-popover"
												role="region"
												aria-label="Batch edit tags"
											>
												<div class="batch-tag-popover-header">
													<span class="batch-tag-popover-title">Edit tags</span>
													<button
														type="button"
														class="icon-button batch-tag-popover-close"
														aria-label="Close batch tag editor"
														onclick={() => closeBatchTagMenu(true)}
													>
														<X size={18} aria-hidden="true" />
													</button>
												</div>
												<label class="visually-hidden" for="batch-tag-search">
													Search or add tags
												</label>
												<div class="batch-tag-search-box">
													<Search size={15} aria-hidden="true" /><input
														bind:this={batchTagSearchInput}
														id="batch-tag-search"
														type="text"
														maxlength={MAX_RECIPE_TAG_LENGTH}
														bind:value={batchTagQuery}
														placeholder="Search household tags or type a new tag…"
														onkeydown={handleBatchTagQueryKeydown}
													/>
												</div>
												{#if batchNewTagCandidate}<button
														type="button"
														class="secondary batch-add-new-tag"
														onclick={() => addCustomBatchTag(batchNewTagCandidate)}
													>
														<Plus size={14} aria-hidden="true" />Add "{batchNewTagCandidate}"
													</button>{/if}
												<div class="batch-tag-section-label">Suggested household tags</div>
												{#if batchTagDisplayRows.length > 0}<div
														class="batch-tag-chips"
														role="group"
														aria-label="Household tags for selected recipes"
													>
														{#each batchTagDisplayRows as row (row.key)}<button
																type="button"
																class={[
																	'batch-tag-chip',
																	{
																		all: row.effectiveState === 'all',
																		some: row.effectiveState === 'some'
																	}
																]}
																aria-pressed={row.effectiveState === 'all'
																	? 'true'
																	: row.effectiveState === 'some'
																		? 'mixed'
																		: 'false'}
																onclick={() => cycleBatchTagState(row.key, row.initialState)}
															>
																{#if row.effectiveState === 'all'}<Check
																		size={13}
																		aria-hidden="true"
																	/>{:else if row.effectiveState === 'some'}<Minus
																		size={13}
																		aria-hidden="true"
																	/>{:else}<Plus size={13} aria-hidden="true" />{/if}<span>
																	{row.label}
																</span>
															</button>{/each}
													</div>{:else if !batchNewTagCandidate}<p class="muted batch-tag-empty">
														Type a tag name above to add a tag.
													</p>{/if}
												{#if batchPendingChanges.hasChanges}<div class="batch-pending-row">
														<span class="batch-pending-summary">
															{batchPendingEditCount} pending {batchPendingEditCount === 1
																? 'change'
																: 'changes'}
														</span>
														<button
															type="button"
															class="text-button batch-clear-changes"
															{@attach fromAction(focusHandoff, () => ({
																within: '#batch-tag-popover',
																target: '#batch-tag-search',
																fallback: '.batch-tag-chip'
															}))}
															onclick={clearBatchTagDraftChanges}
														>
															Clear changes
														</button>
													</div>{/if}
												{#if batchTagCapPreview.cappedRecipeCount > 0}<p
														class="batch-tag-cap-notice"
														role="status"
													>
														{batchTagCapPreview.cappedRecipeCount} selected
														{batchTagCapPreview.cappedRecipeCount === 1
															? 'recipe will hit'
															: 'recipes will hit'} the {MAX_RECIPE_UI_TAGS}-tag limit —
														{batchTagCapPreview.skippedTagCount}
														{batchTagCapPreview.skippedTagCount === 1
															? 'tag addition'
															: 'tag additions'} will be skipped.
													</p>{:else if batchAlreadyAtCapCount > 0}<p
														class="batch-tag-cap-notice"
														role="status"
													>
														{batchAlreadyAtCapCount} selected
														{batchAlreadyAtCapCount === 1 ? 'recipe is' : 'recipes are'} at the {MAX_RECIPE_UI_TAGS}-tag
														limit.
													</p>{/if}
												<button
													type="button"
													class="primary batch-apply-tags"
													disabled={!batchPendingChanges.hasChanges}
													onclick={applyBatchTagDraft}
												>
													Apply to {selectedBatchCount}
													{selectedBatchCount === 1
														? 'recipe'
														: 'recipes'}{#if hiddenSelectedBatchCount > 0}{' '}({hiddenSelectedBatchCount}
														hidden){/if}
												</button>
											</div>{/if}
									</div>
									<button
										type="button"
										class="secondary batch-action-button"
										disabled={selectedBatchCount === 0}
										onclick={applyBatchUnsave}
									>
										<BookmarkX
											size={15}
											aria-hidden="true"
										/>Unsave{#if selectedBatchCount > 0}{' '}({selectedBatchCount}){/if}
									</button>
									<button
										type="button"
										class="secondary batch-action-button"
										disabled={selectedBatchCount === 0}
										onclick={applyBatchHidden}
									>
										{#if allSelectedBatchHidden}<Eye
												size={15}
												aria-hidden="true"
											/>Restore{:else}<EyeOff
												size={15}
												aria-hidden="true"
											/>Hide{/if}{#if selectedBatchCount > 0}{' '}({selectedBatchCount}){/if}
									</button>
									<button
										type="button"
										class="secondary batch-action-button batch-delete-button"
										disabled={selectedBatchCount === 0}
										onclick={openBatchDeleteModal}
									>
										<Trash
											size={15}
											aria-hidden="true"
										/>Delete{#if selectedBatchCount > 0}{' '}({selectedBatchCount}){/if}
									</button>
									<button
										type="button"
										class="text-button batch-cancel-selection"
										onclick={() => cancelBatchRecipeSelection(true)}
									>
										Cancel selection
									</button>
								</div>
							</div>{/if}
						<div class="recipe-grid">
							{#each recipes as recipe, i (recipe.id)}{const conflict = $derived(
									recipeConflictReports.get(recipe.id) ??
										evaluateRecipeConflicts(recipe, kitchen.preferences)
								)}{const cardLabels = $derived(recipeCardLabels.get(recipe.id))}{const pantryMatch =
									$derived(usablePantryMatches.get(recipe.id))}{const tagDisplay = $derived(
									resolveRecipeCardTags(recipe.tags, selectedTags, {
										expanded: Boolean(expandedCardTagIds[recipe.id])
									})
								)}{const tagListId = $derived(`recipe-tags-${i}`)}
								<article
									class={[
										'recipe-card',
										{
											'batch-selected':
												page === 'saved' &&
												selectingRecipes &&
												Boolean(selectedBatchRecipeIds[recipe.id])
										}
									]}
									onpointerenter={() => warmModal('recipeDetail')}
									onfocusin={() => warmModal('recipeDetail')}
									animate:flip={{ duration: motionDuration(250) }}
									in:revealMotion|global={{ y: 20, duration: 400, delay: Math.min(i * 65, 350) }}
								>
									<div class="recipe-image">
										<button
											class="image-open"
											{@attach fromAction(recipeCover, () => recipe)}
											onclick={() => openRecipeDetail(recipe.id)}
											aria-label={cardLabels?.open ?? prefixSafeLabel('Open', recipe.title)}
										>
											<img
												src={recipe.image || recipePlaceholder(recipe)}
												alt={recipe.title}
												loading={i > 2 ? 'lazy' : 'eager'}
											/>
										</button>{#if page === 'saved' && selectingRecipes && recipe.saved}<label
												class="select-recipe-card"
											>
												<input
													type="checkbox"
													checked={Boolean(selectedBatchRecipeIds[recipe.id])}
													aria-label={prefixSafeLabel('Select', recipe.title)}
													onchange={() => toggleBatchRecipeSelection(recipe.id)}
												/><span class="select-recipe-box" aria-hidden="true">
													{#if selectedBatchRecipeIds[recipe.id]}<Check size={14} />{/if}
												</span>
											</label>{/if}{#if !(page === 'saved' && selectingRecipes)}<button
												class={['save-recipe', { saved: recipe.saved }]}
												onclick={() => saveRecipe(recipe)}
												aria-label={cardLabels?.save ??
													prefixSafeLabel(bookmarkLabel(recipe.saved), recipe.title)}
											>
												<Bookmark size={18} fill={recipe.saved ? 'currentColor' : 'none'} />
											</button>{/if}
									</div>
									<div class="recipe-info">
										<div class="recipe-kicker">
											{#if recipe.cuisine.trim()}<button
													type="button"
													class={['cuisine-badge', { active: isCuisineActive(recipe.cuisine) }]}
													aria-pressed={isCuisineActive(recipe.cuisine)}
													aria-label={cardLabels?.cuisine ??
														prefixSafeLabel(recipe.cuisine, 'cuisine filter', recipe.title)}
													onclick={() => applyCuisineBadge(recipe.cuisine)}
												>
													{recipe.cuisine}
												</button>{/if}<span>
												{recipe.rating ? `★ ${recipe.rating.toFixed(1)}` : ''}
											</span>
										</div>
										<button
											class="recipe-title"
											aria-label={cardLabels?.titleAria}
											onclick={() => openRecipeDetail(recipe.id)}
										>
											{recipe.title}<ArrowUpRight size={18} />
										</button>
										{#if conflict.hasConflict}<div class="card-conflict-warning">
												<span class="conflict-pill">{conflict.badge}</span>
												<span>
													{conflict.summary} · Ingredients/tags only (steps &amp; notes not scanned);
													check labels before cooking.
												</span>
											</div>{/if}
										<p>{recipe.description}</p>
										{#if recipe.hidden || recipe.tags.length}<ul
												class="recipe-tags"
												id={tagDisplay.hasOverflow ? tagListId : undefined}
											>
												{#if recipe.hidden}<li class="recipe-badge">Hidden</li>{/if}
												{#each tagDisplay.visible as entry (entry.index)}<li>
														<button
															type="button"
															class={['recipe-badge', { active: entry.active }]}
															aria-pressed={entry.active}
															aria-label={cardLabels?.tags[entry.index] ||
																prefixSafeLabel(entry.tag, 'tag filter', recipe.title)}
															onclick={() => applyTagBadge(entry.tag)}
														>
															{entry.tag}
														</button>
													</li>{/each}
												{#if tagDisplay.hasOverflow}<li>
														<button
															type="button"
															class="recipe-badge recipe-tags-toggle"
															aria-expanded={tagDisplay.expanded}
															aria-controls={tagListId}
															aria-label={tagDisplay.expanded
																? (cardLabels?.fewerTags ??
																	prefixSafeLabel('Show fewer', 'tags', recipe.title))
																: (cardLabels?.moreTags ??
																	prefixSafeLabel(
																		`+${tagDisplay.hiddenCount} more`,
																		'tags',
																		recipe.title
																	))}
															onclick={() => toggleCardTagExpansion(recipe.id)}
														>
															{tagDisplay.expanded
																? 'Show fewer'
																: `+${tagDisplay.hiddenCount} more`}
														</button>
													</li>{/if}
											</ul>{/if}
										<div class="recipe-meta">
											<span>
												<Clock size={14} />{formatCompactRecipeTime(recipe)}
											</span>{#if recipe.difficulty}<span>
													<ChefHat size={14} />{recipe.difficulty}
												</span>{/if}<span class="cook-history-meta">
												{formatRecipeCookMeta(
													recipeCookHistory.get(recipe.id),
													currentCalendarNow()
												)}
											</span>{#if pantryMatch && pantryMatch.totalRequired > 0}<span
													class={[
														'pantry-match',
														{
															ready: pantryMatch.missingCount === 0,
															partial: pantryMatch.missingCount > 0
														}
													]}
												>
													<Leaf
														size={13}
														aria-hidden="true"
													/>{#if pantryMatch.missingCount === 0}Ready to cook{:else}Missing {pantryMatch.missingCount}
														of {pantryMatch.totalRequired}{/if}
												</span>{/if}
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
									<button
										type="button"
										class="secondary"
										onpointerenter={() => warmModal('recipeEditor')}
										onfocusin={() => warmModal('recipeEditor')}
										onclick={openNewRecipe}
									>
										<Plus size={17} />New recipe
									</button>
								</div>{:else if activeRecipeFilters}<div class="empty-state filtered-recipe-empty">
									<Heart size={36} />
									<h2>
										{page === 'saved' ? 'No matching saved recipes' : 'No matching recipes'}
									</h2>
									<p>
										{page === 'saved'
											? isPantryFilterActive && pantryReadiness === 'ready'
												? 'None of your saved recipes are ready to cook with your current pantry stock.'
												: isPantryFilterActive && pantryReadiness === 'almost'
													? 'None of your saved recipes are within 1–2 missing ingredients.'
													: 'Your current search or filters hid your saved recipes.'
											: isPantryFilterActive
												? pantryReadiness === 'ready'
													? 'No local recipes are ready to cook with your current pantry stock. Try Missing 1-2, Any match, or generate with AI.'
													: pantryReadiness === 'almost'
														? 'No local recipes are within 1–2 missing ingredients. Try Any match, reset filters, or generate with AI.'
														: 'No local recipes match those pantry ingredients yet. Reset filters or generate with AI.'
												: 'No recipes match your current search or filters.'}
									</p>
									<div class="empty-state-actions">
										{#if isPantryFilterActive && pantryReadiness === 'ready' && pantryReadinessCounts.almost > 0}<button
												type="button"
												class="primary"
												onclick={() => setPantryReadiness('almost')}
											>
												Show Missing 1-2 ({pantryReadinessCounts.almost})
											</button>{/if}
										{#if isPantryFilterActive && pantryReadiness !== 'any' && pantryReadinessCounts.any > 0}<button
												type="button"
												class={pantryReadiness === 'almost' || pantryReadinessCounts.almost === 0
													? 'primary'
													: 'secondary'}
												onclick={() => setPantryReadiness('any')}
											>
												Show Any match ({pantryReadinessCounts.any})
											</button>{/if}
										{#if capabilities.recipeSearch}<button
												type="button"
												class={isPantryFilterActive &&
												pantryReadiness !== 'any' &&
												(pantryReadinessCounts.almost > 0 || pantryReadinessCounts.any > 0)
													? 'secondary'
													: 'primary'}
												onclick={() => openOnlineSearch(query.trim())}
											>
												<Search size={17} aria-hidden="true" />Find recipes online
											</button>{/if}
										<button
											type="button"
											class="secondary"
											{@attach fromAction(focusHandoff, () => ({
												within: '.recipe-section',
												target: '.filter-tabs button.active, .search-box input'
											}))}
											onclick={resetRecipeFilters}
										>
											Reset filters
										</button>
									</div>
								</div>{:else}<div class="empty-state">
									<Heart size={36} />
									<h2>No recipes found</h2>
									<p>Add a new recipe, import a link, or generate ideas to get started.</p>
									<button
										type="button"
										class="secondary"
										onpointerenter={() => warmModal('recipeEditor')}
										onfocusin={() => warmModal('recipeEditor')}
										onclick={openNewRecipe}
									>
										<Plus size={17} />New recipe
									</button>
								</div>{/if}{/if}{#if capabilities.recipeSearch}<button
								class="browse-link"
								type="button"
								onclick={() => openOnlineSearch()}
							>
								Find recipes online <ArrowUpRight size={16} aria-hidden="true" />
							</button>{/if}
					</section>
				{:else if page === 'pantry'}
					<PantryView
						bind:pantry={kitchen.pantry}
						bind:pantryDraft
						bind:pantryEditSubmitted
						bind:pantryEditForm
						bind:pantryFilter
						bind:pantryStock
						bind:pantrySort
						bind:pantryQuery
						bind:pantryCategory
						bind:pantryLocation
						bind:collapsedPantryCategories
						bind:collapsedPantryLocations
						bind:pantryCategoryTabs
						bind:pantryCategoryOverflow
						bind:selectingPantry
						bind:selectedPantryIds
						bind:batchPantryCategoryMenuOpen
						bind:pantryLocationTabs
						bind:pantryLocationOverflow
						{filteredPantry}
						{groupedPantry}
						{visiblePantry}
						{pantryCategories}
						{pantryLocations}
						{hasSampleRecords}
						{scanBusy}
						{busy}
						{voiceBusy}
						now={currentCalendarNow()}
						onSyncCategoryOverflow={syncPantryCategoryOverflow}
						onSyncLocationOverflow={syncPantryLocationOverflow}
						onAnnounceFilter={announcePantryFilter}
						onAddIngredients={() => openModal('pantry')}
						onRestock={restockPantryItems}
						onRestockLowStock={restockLowStockPantryItemsHandler}
						onRestockExpired={restockExpiredPantryItemsHandler}
						onDiscardExpired={discardExpiredPantryItemsHandler}
						onBatchRestock={batchRestockPantryItems}
						onBatchRecategorize={batchRecategorizePantryItems}
						onBatchSetStock={batchSetPantryItemsStock}
						onBatchDelete={batchDeletePantryItems}
						onRemoveItem={removePantryItem}
						onClearDepleted={clearDepletedPantryItems}
						onResetFilters={resetPantryFilters}
						onFreshKitchen={freshKitchen}
						onScanClick={openPantryPhotoScan}
						onDictate={dictate}
						onCancelScan={() => cancelScan()}
						onUseFirst={useFirstIngredients}
						onCookFromPantry={cookFromPantry}
						onStartEdit={startPantryEdit}
						onSaveEdit={savePantryEdit}
						onCancelEdit={cancelPantryEdit}
						onAdjustQuantity={adjustPantryQuantity}
						onToggleStock={togglePantryStock}
					/>
				{:else if page === 'planner'}
					{const todayKey = $derived(dateKey(new Date()))}
					<section class="page-heading" in:revealMotion|global={{ y: 12, duration: 300 }}>
						<div>
							<h1>Meal planner<span class="heading-spark" aria-hidden="true">✷</span></h1>
							<p>Schedule meals and build your weekly shopping list.</p>
						</div>
						<button class="primary" onclick={() => openRecipePicker()}>
							<Plus size={17} /> Plan a meal
						</button>
					</section>
					<div class="calendar-toolbar">
						<div>
							<button class="icon-button" onclick={() => stepWeek(-1)} aria-label="Previous week">
								<ChevronLeft size={20} />
							</button>
							<h2>{visibleWeekLabel}</h2>
							<button class="icon-button" onclick={() => stepWeek(1)} aria-label="Next week">
								<ChevronRight size={20} />
							</button><button
								class={['text-button', { active: weekOffset === 0 }]}
								aria-current={weekOffset === 0 ? 'date' : undefined}
								onclick={showCurrentWeek}
							>
								This week
							</button>
							<input
								type="date"
								class="calendar-date-jump"
								aria-label="Jump to date"
								value={visibleWeekStart}
								onchange={(event) => {
									const nextDate = event.currentTarget.value;
									if (!weekStartForDate(nextDate)) {
										event.currentTarget.value = visibleWeekStart;
										return;
									}
									jumpToDate(nextDate);
								}}
							/>
						</div>
						<span class="calendar-shop-actions">
							<button
								type="button"
								class={['secondary', { active: weekServingsOpen }]}
								aria-expanded={weekServingsOpen}
								aria-controls={weekServingsOpen ? 'planner-week-servings' : undefined}
								bind:this={weekServingsToggleEl}
								onclick={() => toggleWeekServingsPicker()}
							>
								<Users size={17} aria-hidden="true" /> Set week servings
							</button>
							<button
								type="button"
								class="secondary"
								disabled={isPastPlannerWeek(visibleWeekEnd, todayKey)}
								onclick={() => shopPlannerDefault()}
							>
								<ShoppingBasket size={17} />
								{plannerWeekShopLabel(visibleWeekStart, visibleWeekEnd, todayKey)}
							</button>
							<button
								type="button"
								class={['secondary', { active: shoppingRangeOpen }]}
								aria-expanded={shoppingRangeOpen}
								aria-controls="planner-shopping-range"
								bind:this={shoppingRangeToggleEl}
								onclick={() => toggleShoppingRangePicker()}
							>
								<CalendarDays size={17} /> Date range
							</button>

							<button
								type="button"
								class="secondary"
								disabled={!visibleWeekMeals.length}
								aria-label={prefixSafeLabel(
									ACTION_LABELS.shareMealPlan,
									undefined,
									visibleWeekLabel
								)}
								onclick={() => void shareMealPlan()}
							>
								<Share2 size={17} aria-hidden="true" />
								{ACTION_LABELS.shareMealPlan}
							</button>
							<button
								type="button"
								class="secondary"
								disabled={!visibleWeekMeals.length}
								aria-label={prefixSafeLabel(
									ACTION_LABELS.exportCalendar,
									undefined,
									visibleWeekLabel
								)}
								onclick={() => exportMealPlanCalendar()}
							>
								<Download size={17} aria-hidden="true" />
								{ACTION_LABELS.exportCalendar}
							</button>
							<button
								type="button"
								class={['secondary', { active: menusPanelOpen }]}
								aria-expanded={menusPanelOpen}
								aria-controls={menusPanelOpen ? 'planner-menus-panel' : undefined}
								bind:this={menusToggleEl}
								onclick={() => toggleMenusPanel()}
							>
								<BookOpen size={17} aria-hidden="true" /> Menus
							</button>
							<button
								type="button"
								class="secondary"
								disabled={!clearableVisibleWeekEntries.length}
								aria-label={prefixSafeLabel(ACTION_LABELS.clearWeek, undefined, visibleWeekLabel)}
								onclick={() => clearVisibleWeek()}
							>
								<Trash size={17} aria-hidden="true" />
								{ACTION_LABELS.clearWeek}
							</button>
						</span>
					</div>
					{#if menusPanelOpen}
						{const savedMenus = $derived(kitchen.menus ?? [])}
						{const defaultMenuStart = $derived(
							defaultPlannerMealDate({
								weekStart: visibleWeekStart,
								todayKey
							})
						)}
						{const effectiveMenuStart = $derived(
							menuStartDateTouched && menuStartDateDraft ? menuStartDateDraft : defaultMenuStart
						)}
						{const applyButtonLabel = $derived(
							effectiveMenuStart === defaultMenuStart ? 'Apply to week' : 'Apply menu'
						)}
						{const menuRowLabels = $derived(savedMenuRowLabels(savedMenus, applyButtonLabel))}
						<section
							id="planner-menus-panel"
							class="menus-panel"
							aria-label="Menus management"
							bind:this={menusPanelEl}
							in:revealMotion={{ y: -6, duration: 180 }}
						>
							<div class="menus-panel-grid">
								<form
									class="menus-save-zone"
									bind:this={menuSaveFormEl}
									novalidate
									onsubmit={(e) => void saveVisibleWeekAsMenu(e)}
								>
									<h3 class="menus-zone-heading">Save visible week</h3>
									<div class="menus-save-controls">
										<input
											id="menu-name-input"
											type="text"
											aria-label="Menu name"
											maxlength={MAX_MENU_NAME_LENGTH}
											placeholder="Menu name (e.g., Weeknight Favorites)"
											bind:value={menuNameDraft}
											aria-invalid={menuSaveError ? 'true' : undefined}
											aria-describedby="menu-save-feedback"
											oninput={() => {
												menuSaveError = '';
											}}
										/>
										<button type="submit" class="primary">Save week</button>
									</div>
									<p
										id="menu-save-feedback"
										class={menuSaveError ? 'error' : 'menus-zone-caption'}
										role={menuSaveError ? 'alert' : undefined}
									>
										{#if menuSaveError}
											{menuSaveError}
										{:else if visibleWeekMeals.length > 0}
											Captures scheduled meals from {visibleWeekLabel} ({visibleWeekMeals.length}
											{visibleWeekMeals.length === 1 ? 'meal' : 'meals'}).
										{:else}
											Plan meals in {visibleWeekLabel} to save this week as a reusable menu.
										{/if}
									</p>
								</form>
								<div class="menus-list-zone">
									<div class="menus-list-header">
										<h3 class="menus-zone-heading">Saved menus</h3>
										<div class="menus-list-header-actions">
											<SegmentedRadioGroup
												class="menus-segmented"
												label="Apply menu mode"
												options={MENU_APPLY_MODE_OPTIONS}
												value={menuApplyMode}
												onChange={(next) => {
													menuApplyMode = next as MenuApplyConflictMode;
													menuApplyError = '';
												}}
											/>
											<button
												type="button"
												class="text-button"
												onclick={() => closeMenusPanel(true)}
											>
												Close
											</button>
										</div>
									</div>
									<div class="menus-start-date-row">
										<label for="menu-apply-start-date">Start date</label>
										<input
											id="menu-apply-start-date"
											type="date"
											min={minPlannerMealDate(todayKey)}
											value={effectiveMenuStart}
											oninput={(e) => {
												menuStartDateDraft = e.currentTarget.value;
												menuStartDateTouched = true;
												menuApplyError = '';
											}}
										/>
										{#if menuStartDateTouched && effectiveMenuStart !== defaultMenuStart}
											<button
												type="button"
												class="text-button"
												{@attach fromAction(focusHandoff, () => ({
													within: '.menus-start-date-row',
													target: '#menu-apply-start-date'
												}))}
												onclick={() => {
													menuStartDateDraft = defaultMenuStart;
													menuStartDateTouched = false;
													menuApplyError = '';
												}}
											>
												{defaultMenuStart === visibleWeekStart ? 'Use visible week' : 'Use today'}
											</button>
										{/if}
									</div>
									{#if menuApplyError}
										<p class="error" role="alert">{menuApplyError}</p>
									{/if}
									{#if savedMenus.length > 0}
										<div class="menus-saved-list">
											{#each savedMenus as menu (menu.id)}
												{const rowLabels = $derived(menuRowLabels.get(menu.id))}
												<div class="menus-saved-row">
													{#if renamingMenuId === menu.id}
														{const renameErrorId = $derived(`menu-rename-error-${menu.id}`)}
														<form
															class="menus-rename-form"
															bind:this={renameMenuFormEl}
															novalidate
															onsubmit={(e) => void submitRenameMenu(menu.id, e)}
														>
															<input
																type="text"
																aria-label={rowLabels?.renameInput ??
																	prefixSafeLabel('New name for', menu.name)}
																maxlength={MAX_MENU_NAME_LENGTH}
																bind:this={renameMenuInputEl}
																bind:value={renameMenuDraft}
																aria-invalid={renameMenuError ? 'true' : undefined}
																aria-describedby={renameMenuError ? renameErrorId : undefined}
																oninput={() => {
																	renameMenuError = '';
																}}
															/>
															<button
																type="submit"
																class="primary"
																{@attach fromAction(focusHandoff, () => ({
																	within: '.menus-saved-row',
																	target: '.menus-rename-btn',
																	fallback:
																		'#planner-menus-panel .menus-apply-btn, #menu-name-input'
																}))}
															>
																Save
															</button>
															<button
																type="button"
																class="text-button"
																{@attach fromAction(focusHandoff, () => ({
																	within: '.menus-saved-row',
																	target: '.menus-rename-btn',
																	fallback:
																		'#planner-menus-panel .menus-apply-btn, #menu-name-input'
																}))}
																onclick={() => void cancelRenameMenu(true)}
															>
																Cancel
															</button>
															{#if renameMenuError}
																<p id={renameErrorId} class="error" role="alert">
																	{renameMenuError}
																</p>
															{/if}
														</form>
													{:else}
														<div class="menus-saved-info">
															<span class="menus-saved-name">{menu.name}</span>
															<span class="menus-saved-meta">
																· {menu.items.length}
																{menu.items.length === 1 ? 'meal' : 'meals'} · {menu.days}
																{menu.days === 1 ? 'day' : 'days'}
															</span>
														</div>
														<div class="menus-saved-actions">
															<button
																type="button"
																class="secondary menus-apply-btn"
																aria-label={rowLabels?.apply ??
																	prefixSafeLabel(applyButtonLabel, menu.name)}
																onclick={() => applySavedMenu(menu)}
															>
																{applyButtonLabel}
															</button>
															<button
																type="button"
																class="icon-button menus-icon-btn menus-rename-btn"
																data-menu-rename={menu.id}
																aria-label={rowLabels?.rename ??
																	prefixSafeLabel('Rename', menu.name)}
																{@attach fromAction(focusHandoff, () => ({
																	within: '.menus-saved-row',
																	target: '.menus-rename-form input'
																}))}
																onclick={() => void startRenameMenu(menu)}
															>
																<Pencil size={15} aria-hidden="true" />
															</button>
															<button
																type="button"
																class="icon-button menus-icon-btn menus-delete-btn"
																aria-label={rowLabels?.delete ??
																	prefixSafeLabel('Delete', menu.name)}
																{@attach fromAction(focusHandoff, () => ({
																	row: '.menus-saved-row',
																	target: '.menus-delete-btn',
																	fallback: '#menu-name-input'
																}))}
																onclick={() => deleteSavedMenu(menu)}
															>
																<Trash size={15} aria-hidden="true" />
															</button>
														</div>
													{/if}
												</div>
											{/each}
										</div>
									{:else}
										<p class="menus-zone-caption">
											No saved menus yet. Save up to {MAX_MENUS} reusable weeks for your household.
										</p>
									{/if}
								</div>
							</div>
						</section>
					{/if}
					{#if weekServingsOpen}
						{const weekServingsInvalid = $derived(
							Boolean(
								weekServingsError ||
								(weekServingsDraft !== null && validateQuickPlannerServings(weekServingsDraft))
							)
						)}
						<form
							id="planner-week-servings"
							class="week-servings-panel"
							aria-label="Set week servings"
							bind:this={weekServingsFormEl}
							novalidate
							onsubmit={(e) => void submitWeekServings(e)}
							in:revealMotion={{ y: -6, duration: 180 }}
						>
							<div class="week-servings-presets" role="group" aria-label="Quick serving presets">
								{#each QUICK_WEEK_SERVING_PRESETS as preset}
									<button
										type="button"
										class={{ active: !weekServingsError && weekServingsDraft === preset }}
										aria-pressed={!weekServingsError && weekServingsDraft === preset}
										onclick={() => applyWeekServingsPreset(preset)}
									>
										{preset} servings
									</button>
								{/each}
							</div>
							<div class="week-servings-fields">
								<div class="week-servings-field">
									<label class="week-servings-label" for="week-servings-input">
										Servings per planned meal
									</label>
									<div class="servings-stepper">
										<button
											type="button"
											class="stepper-btn"
											aria-label="Decrease week servings"
											disabled={isValidQuickPlannerServings(weekServingsDraft) &&
												weekServingsDraft <= MIN_QUICK_PLANNER_SERVINGS}
											onclick={() => stepWeekServingsDraft(-1)}
										>
											−
										</button>
										<input
											id="week-servings-input"
											class="stepper-input"
											type="number"
											inputmode="numeric"
											min={MIN_QUICK_PLANNER_SERVINGS}
											max={MAX_QUICK_PLANNER_SERVINGS}
											step="1"
											bind:value={weekServingsDraft}
											aria-invalid={weekServingsInvalid ? 'true' : undefined}
											aria-describedby="week-servings-feedback"
											oninput={() => {
												weekServingsTouched = true;
												weekServingsError = '';
											}}
										/>
										<button
											type="button"
											class="stepper-btn"
											aria-label="Increase week servings"
											disabled={isValidQuickPlannerServings(weekServingsDraft) &&
												weekServingsDraft >= MAX_QUICK_PLANNER_SERVINGS}
											onclick={() => stepWeekServingsDraft(1)}
										>
											+
										</button>
									</div>
								</div>
								<div class="week-servings-actions">
									<button type="submit" class="primary">
										<Users size={16} aria-hidden="true" /> Apply to week
									</button>
									<button
										type="button"
										class="text-button"
										onclick={() => closeWeekServingsPicker(true)}
									>
										Close
									</button>
								</div>
							</div>
							<p
								id="week-servings-feedback"
								class={weekServingsInvalid ? 'error' : 'week-servings-summary'}
								role={weekServingsError ? 'alert' : undefined}
							>
								{#if weekServingsError}
									{weekServingsError}
								{:else if weekServingsDraft !== null && validateQuickPlannerServings(weekServingsDraft)}
									{validateQuickPlannerServings(weekServingsDraft)}
								{:else if uncompletedVisibleWeekMealCount > 0}
									Updates {uncompletedVisibleWeekMealCount} uncompleted planned meal{uncompletedVisibleWeekMealCount ===
									1
										? ''
										: 's'} in {visibleWeekLabel}. Cooked meals and notes stay unchanged.
								{:else}
									No uncompleted planned recipe meals in {visibleWeekLabel} yet.
								{/if}
							</p>
						</form>
					{/if}
					{#if shoppingRangeOpen}
						{const rangeFieldErrors = $derived(
							plannerShoppingRangeInvalidFields(
								shoppingRangeStart,
								shoppingRangeEnd,
								Boolean(shoppingRangeError)
							)
						)}
						{const rangeInvalid = $derived(
							Boolean(shoppingRangeError || (shoppingRangeCheck && !shoppingRangeCheck.ok))
						)}
						{const shoppingRangeEndMax = $derived(maxPlannerShoppingEndDate(shoppingRangeStart))}
						<form
							id="planner-shopping-range"
							class="shopping-range-panel"
							aria-label="Custom shopping date range"
							bind:this={shoppingRangeFormEl}
							novalidate
							onsubmit={(e) => void submitShoppingRange(e)}
							in:revealMotion={{ y: -6, duration: 180 }}
						>
							<div class="shopping-range-presets" role="group" aria-label="Quick date ranges">
								<button
									type="button"
									class={{ active: isShoppingPresetActive('upcoming', todayKey) }}
									aria-pressed={isShoppingPresetActive('upcoming', todayKey)}
									onclick={() => applyShoppingRangePreset('upcoming')}
								>
									Upcoming this week
								</button>
								<button
									type="button"
									class={{ active: isShoppingPresetActive('next7', todayKey) }}
									aria-pressed={isShoppingPresetActive('next7', todayKey)}
									onclick={() => applyShoppingRangePreset('next7')}
								>
									Next 7 days
								</button>
								<button
									type="button"
									aria-label={prefixSafeLabel('Next week', undefined, 'date range')}
									class={{ active: isShoppingPresetActive('nextWeek', todayKey) }}
									aria-pressed={isShoppingPresetActive('nextWeek', todayKey)}
									onclick={() => applyShoppingRangePreset('nextWeek')}
								>
									Next week
								</button>
								<button
									type="button"
									class={{ active: isShoppingPresetActive('visibleWeek', todayKey) }}
									aria-pressed={isShoppingPresetActive('visibleWeek', todayKey)}
									onclick={() => applyShoppingRangePreset('visibleWeek')}
								>
									Visible week
								</button>
							</div>
							<div class="shopping-range-fields">
								<label class="field" for="shopping-range-start">
									<span>Start date</span>
									<input
										id="shopping-range-start"
										type="date"
										bind:value={shoppingRangeStart}
										aria-invalid={rangeFieldErrors.startInvalid ? 'true' : undefined}
										aria-describedby="shopping-range-feedback"
										oninput={() => {
											shoppingRangePreset = '';
											shoppingRangeError = '';
										}}
									/>
								</label>
								<label class="field" for="shopping-range-end">
									<span>End date</span>
									<input
										id="shopping-range-end"
										type="date"
										min={shoppingRangeStart || undefined}
										max={shoppingRangeEndMax}
										bind:value={shoppingRangeEnd}
										aria-invalid={rangeFieldErrors.endInvalid ? 'true' : undefined}
										aria-describedby="shopping-range-feedback"
										oninput={() => {
											shoppingRangePreset = '';
											shoppingRangeError = '';
										}}
									/>
								</label>
								<div class="shopping-range-actions">
									<button type="submit" class="primary">
										<ShoppingBasket size={16} /> Build shopping list
									</button>
									<button
										type="button"
										class="text-button"
										onclick={() => closeShoppingRangePicker(true)}
									>
										Close
									</button>
								</div>
							</div>
							<p
								id="shopping-range-feedback"
								class={rangeInvalid ? 'error' : 'shopping-range-summary'}
								role={shoppingRangeError ? 'alert' : undefined}
							>
								{#if shoppingRangeError}
									{shoppingRangeError}
								{:else if shoppingRangeCheck && !shoppingRangeCheck.ok}
									{shoppingRangeCheck.error}
								{:else if shoppingRangeCheck?.ok}
									{shoppingRangeCheck.spanDays} day{shoppingRangeCheck.spanDays === 1 ? '' : 's'} selected
									(up to {MAX_SHOPPING_RANGE_DAYS} days) · {shoppingRangeMealCount} planned meal{shoppingRangeMealCount ===
									1
										? ''
										: 's'}
								{:else}
									Select up to {MAX_SHOPPING_RANGE_DAYS} days to combine into one pantry-adjusted shopping
									list.
								{/if}
							</p>
						</form>
					{/if}
					{#key weekOffset}<div
							bind:this={calendarGrid}
							class="calendar-grid"
							onscroll={recordCalendarScroll}
							in:revealMotion|global={{ y: 8, duration: 220 }}
						>
							{#each week as day, dayIndex}{const dayKey = $derived(weekDayKeys[dayIndex]!)}
								<div data-date={dayKey} class={['calendar-day', { today: dayKey === todayKey }]}>
									<div class="day-heading">
										<div class="day-heading-date">
											<span>{weekdayFormatter.format(day)}</span><b>{day.getDate()}</b>
										</div>
										{#if clearableVisibleWeekDays.has(dayKey)}<button
												type="button"
												class="day-clear-button"
												aria-label={prefixSafeLabel('Clear', day.toDateString())}
												{@attach fromAction(focusHandoff, () => ({
													within: '.calendar-day',
													target: '.add-meal',
													fallback: '.calendar-toolbar button'
												}))}
												onclick={() => clearPlannerDay(dayKey)}
											>
												Clear
											</button>{/if}
									</div>
									{#each MEAL_SLOTS as slot}<div class="meal-slot">
											<span class="meal-label">
												{slot}
											</span>{#each mealsByDateSlot.get(mealSlotKey(dayKey, slot)) ?? [] as meal}{const recipe =
													$derived(
														meal.recipeId ? recipesById.get(meal.recipeId) : undefined
													)}{#if recipe}<div class="calendar-meal">
														<button
															class="meal-open"
															{@attach fromAction(recipeCover, () => recipe)}
															onpointerenter={() => warmModal('recipeDetail')}
															onfocusin={() => warmModal('recipeDetail')}
															onclick={() =>
																openRecipeDetail(recipe.id, meal.servings, 'recipe', meal.id)}
														>
															{#if !mobileCalendar}<img
																	src={recipe.image || recipePlaceholder(recipe)}
																	alt=""
																	width="180"
																	height="65"
																	loading="lazy"
																	decoding="async"
																/>{/if}<b>{recipe.title}</b><small>
																{formatCompactRecipeTime(recipe)} · {meal.servings} servings
															</small>{#if meal.note}<small class="calendar-meal-note">
																	{meal.note}
																</small>{/if}
														</button>
														<div class="calendar-meal-actions">
															{#if meal.completedAt}{const cookedDate = $derived(
																	formatCompletedDate(meal.completedAt, cookedBadgeFormatter, '')
																)}{const calendarLabels = $derived(
																	calendarMealLabels.get(meal.id)
																)}<small class="cooked-badge">
																	{cookedDate ? `Cooked ${cookedDate}` : 'Cooked'}
																</small>{#if calendarLabels?.reopen}<button
																		type="button"
																		class="text-button calendar-reopen"
																		aria-label={calendarLabels.reopen}
																		{@attach fromAction(focusHandoff, () => ({
																			within: '.calendar-meal-actions',
																			target: 'button',
																			fallback: '.meal-open'
																		}))}
																		onclick={() => reopenCookedMeal(meal)}
																	>
																		Reopen
																	</button>{/if}{:else}<button
																	class="text-button"
																	onclick={() => editPlannedMeal(meal)}
																>
																	Edit
																</button><button
																	class="text-button"
																	onclick={() => openCookDialog(meal)}
																>
																	Cooked
																</button>{/if}
															<button
																class="remove-meal"
																aria-label={meal.completedAt
																	? (calendarMealLabels.get(meal.id)?.removeCooked ??
																		'Remove cooked meal')
																	: 'Remove planned meal'}
																{@attach fromAction(focusHandoff, () => ({
																	row: '.calendar-meal',
																	target: '.remove-meal',
																	within: '.meal-slot',
																	fallback: '.add-meal'
																}))}
																onclick={() => removePlannedMeal(meal)}
															>
																<X size={13} />
															</button>
														</div>
													</div>{:else if !meal.completedAt && meal.note}{const noteLabels =
														$derived(calendarMealLabels.get(meal.id))}
													<div class="calendar-meal calendar-note">
														<div class="calendar-note-body"><b>{meal.note}</b></div>
														<div class="calendar-meal-actions">
															<button
																type="button"
																class="text-button"
																aria-label={noteLabels?.editNote}
																onclick={() => editPlannedMeal(meal)}
															>
																Edit
															</button><button
																type="button"
																class="remove-meal"
																aria-label={noteLabels?.removeNote ?? 'Remove planned note'}
																{@attach fromAction(focusHandoff, () => ({
																	row: '.calendar-meal',
																	target: '.remove-meal',
																	within: '.meal-slot',
																	fallback: '.add-meal'
																}))}
																onclick={() => removePlannedMeal(meal)}
															>
																<X size={13} />
															</button>
														</div>
													</div>{/if}{/each}<button
												class="add-meal"
												disabled={isPastPlannerDate(dayKey, todayKey)}
												onclick={() => openRecipePicker({ date: dayKey, slot })}
												aria-label={`Plan ${slot} for ${day.toDateString()}`}
											>
												<Plus size={17} />
											</button>
										</div>{/each}
								</div>{/each}
						</div>{/key}
					<section class="cooked-history">
						<div class="section-line">
							<h2>Cooked history</h2>
							<span class="muted">
								{`${completedMeals.length} ${completedMeals.length === 1 ? 'meal' : 'meals'}`}
							</span>
						</div>
						{#if renderableCompletedMeals.length}<div class="cooked-history-list">
								{#each visibleCompletedMeals as meal (meal.id)}{const recipe = $derived(
										meal.recipeId ? recipesById.get(meal.recipeId) : undefined
									)}{const historyLabels = $derived(
										cookedHistoryLabels.get(meal.id)
									)}{#if recipe}<article
											class="cooked-history-row"
											{@attach fromAction(recipeCover, () => recipe)}
										>
											<img
												src={recipe.image || recipePlaceholder(recipe)}
												alt=""
												width="54"
												height="48"
												loading="lazy"
												decoding="async"
											/>
											<button
												type="button"
												class="cooked-history-open"
												aria-label={historyLabels?.open}
												onpointerenter={() => warmModal('recipeDetail')}
												onfocusin={() => warmModal('recipeDetail')}
												onclick={() =>
													openCookedRecipe(recipe, meal.servings ?? recipe.servings, false)}
											>
												<b>{recipe.title}</b>{' '}<span>
													{historyLabels?.completedDate ??
														formatCompletedDate(meal.completedAt, historyDateFormatter)} · {meal.servings}
													servings{meal.leftoverServings
														? ` · ${meal.leftoverServings} leftover`
														: ''}
												</span>
											</button>
											<div class="cooked-history-actions">
												{#if meal.leftoverServings}<button
														class="text-button"
														aria-label={historyLabels?.useLeftover}
														{@attach fromAction(focusHandoff, () => ({
															within: '.cooked-history-actions',
															target: 'button'
														}))}
														onclick={() => consumeLeftoverServing(meal)}
													>
														Use 1 leftover
													</button><button
														class="text-button"
														aria-label={historyLabels?.clearLeftovers}
														{@attach fromAction(focusHandoff, () => ({
															within: '.cooked-history-actions',
															target: 'button'
														}))}
														onclick={() => clearMealLeftovers(meal)}
													>
														Clear leftovers <Check size={15} />
													</button>{/if}{#if historyLabels?.reopen}<button
														type="button"
														class="text-button history-reopen"
														aria-label={historyLabels.reopen}
														{@attach fromAction(focusHandoff, () => ({
															row: '.cooked-history-row',
															target: '.history-reopen, .history-remove, button',
															within: '.cooked-history',
															fallback: '#kitchen-content'
														}))}
														onclick={() => reopenCookedMeal(meal)}
													>
														Reopen
													</button>{/if}<button
													class="text-button"
													aria-label={historyLabels?.rating}
													onpointerenter={() => warmModal('recipeDetail')}
													onfocusin={() => warmModal('recipeDetail')}
													onclick={() =>
														openCookedRecipe(recipe, meal.servings ?? recipe.servings, true)}
												>
													{recipe.rating ? 'View rating' : 'Rate recipe'}
													<Star size={15} />
												</button><button
													type="button"
													class="text-button history-remove"
													aria-label={historyLabels?.remove}
													{@attach fromAction(focusHandoff, () => ({
														row: '.cooked-history-row',
														target: '.history-remove, button',
														within: '.cooked-history',
														fallback: '#kitchen-content'
													}))}
													onclick={() => removePlannedMeal(meal)}
												>
													Remove
												</button>
											</div>
										</article>{/if}{/each}
							</div>
							{#if renderableCompletedMeals.length > cookedHistoryLimit}<button
									type="button"
									class="secondary history-more"
									{@attach fromAction(focusHandoff, () => ({
										within: '.cooked-history',
										fallback: '#kitchen-content'
									}))}
									onclick={() => (cookedHistoryLimit += COOKED_HISTORY_PAGE_SIZE)}
								>
									Show more
								</button>{/if}{:else}<p class="muted history-empty">
								Meals marked cooked will appear here. You can add leftovers and update pantry stock
								when you finish a meal.
							</p>{/if}
					</section>
				{:else if page === 'shopping'}
					<ShoppingView
						bind:kitchen
						bind:shoppingFilter
						bind:shoppingQuery
						bind:shoppingSort
						bind:pinnedShoppingRow
						bind:recentlyAddedShoppingIds
						bind:shoppingText
						bind:shoppingMicButton
						bind:editingShoppingId
						bind:editingShoppingDraft
						bind:editingShoppingSnapshot
						bind:editingShoppingNoteId
						bind:editingShoppingNoteDraft
						bind:editingShoppingNoteSnapshot
						bind:shoppingSourceFilter
						bind:shoppingStoreFilter
						bind:quickAddStore={shoppingQuickStore}
						sourceOptions={shoppingSourceOptions}
						activeSourceOption={activeShoppingScopeOption}
						storeOptions={shoppingStoreOptions}
						activeStoreOption={activeShoppingStoreOption}
						rowLabels={shoppingRowLabelMap}
						{visibleShoppingRows}
						{scopedShoppingItems}
						{scopedRemainingCount}
						{scopedCheckedCount}
						{checkedCount}
						{scanBusy}
						{voiceBusy}
						showVoiceBanner={voice.target === 'shopping' &&
							!modal &&
							(voice.busy || voice.retained || Boolean(voice.error))}
						{voiceSession}
						{commitInlineEdits}
						onAnnounceFilter={announceShoppingFilter}
						onExportList={exportList}
						onDictateShopping={dictateShopping}
						onMovePurchasedToPantry={movePurchasedToPantry}
						onBrowseRecipes={() => navigate('discover')}
						onAddQuickItem={addShoppingQuickItem}
						onShoppingInput={(value) => voiceController.onShoppingInput(value)}
						onRemoveItem={removeShoppingItem}
						onStartEdit={startEditingShoppingItem}
						onFinishEdit={finishEditingShoppingItem}
						onCancelEdit={cancelEditingShoppingItem}
						onStartEditNote={startEditingShoppingNote}
						onFinishEditNote={finishEditingShoppingNote}
						onClearNote={clearEditingShoppingNote}
						onCancelEditNote={cancelEditingShoppingNote}
						onSelectSource={selectShoppingSourceFilter}
						onSelectStore={selectShoppingStoreFilter}
						onClearScope={clearActiveShoppingScope}
						onOpenAttributionRecipe={openShoppingAttributionRecipe}
						scopeBar={mealPlanScopeBar}
						scopeRangeOpen={shoppingRangeOpen}
						bind:scopeRangeStart={shoppingRangeStart}
						bind:scopeRangeEnd={shoppingRangeEnd}
						scopeRangeError={shoppingRangeError}
						scopeRangeMealCount={shoppingRangeMealCount}
						bind:scopeRangeToggleEl={shoppingRangeToggleEl}
						bind:scopeRangeFormEl={shoppingRangeFormEl}
						activeScopePreset={activeScopeBarPreset}
						onToggleScopePicker={() => toggleShoppingRangePicker()}
						onCloseScopePicker={(restoreFocus) => closeShoppingRangePicker(restoreFocus)}
						onApplyScopePreset={(preset) => applyShoppingRangePreset(preset)}
						onScopeDateInput={() => {
							shoppingRangePreset = '';
							shoppingRangeError = '';
						}}
						onSubmitScopeRange={(e) => submitShoppingRange(e)}
						onExpandScopeRange={() => expandActiveShoppingRange()}
					/>
				{/if}
			</div>
		</main>
	</div>
{/if}
<StatusRegion
	owner={statusOwner}
	muted={Boolean(modal || selected || editingRecipe || butlerOpen)}
/>
{#if selected && !householdLocked}<div inert={isRecipeDetailInert(modal, editingRecipe)}>
		{#if RecipeDetailComponent}<RecipeDetailComponent
				bind:this={recipeDetail}
				recipe={selected}
				preferences={kitchen.preferences}
				{householdTags}
				onUpdateTags={(nextTags) => updateRecipeTagsInline(selected!, nextTags)}
				initialServings={selectedMealServings ?? selected.servings}
				hasCustomServings={selectedDetailHasCustomServings}
				initialNutritionMode={selectedDetailNutritionMode}
				initialScrollTop={selectedDetailScrollTop}
				resumeFocusTarget={selectedDetailResumeFocusTarget}
				scheduledMeal={selectedMealDetail}
				cookSummary={recipeCookHistory.get(selected.id) ?? null}
				onreopen={selectedMeal && canReopenMeal(selectedMeal)
					? () => reopenCookedMeal(selectedMeal!)
					: undefined}
				returnFocus={() => (detailBadgeClosing ? null : (detailReturnFocus ?? undefined))}
				fallbackFocus={resolveRecipeDetailFallbackFocus}
				focusRating={focusCookedRecipeRating}
				bind:tab={selectedDetailTab}
				bind:completedSteps={
					() => cookingSteps[cookingSessionKey] ?? [],
					(steps) => {
						cookingSteps[cookingSessionKey] = steps;
						if (cookingSessions[cookingSessionKey]) {
							setCookingSessionEntry(cookingSessionKey, {
								...cookingSessions[cookingSessionKey],
								completedSteps: [...steps],
								updatedAt: Date.now()
							});
						}
					}
				}
				close={closeRecipeDetail}
				save={() => saveRecipe(selected!)}
				shop={(servings) => {
					const current = selectedId ? recipesById.get(selectedId) : undefined;
					if (!current) return;
					shoppingFor(
						[current],
						[{ id: crypto.randomUUID(), recipeId: current.id, date: '', slot: '', servings }],
						`recipe:${current.id}`
					);
				}}
				plan={(servings) => planRecipe(selected!, servings)}
				cook={(servings) => openRecipeCookDialog(selected!, servings)}
				share={(servings) => void shareRecipe(selected!, servings)}
				duplicate={(servings) => openDuplicateRecipe(selected!, servings)}
				onaskbasil={(servings) => askBasilFromRecipe(selected!, servings)}
				nutrition={refreshNutrition}
				cancelNutrition={() => cancelNutrition(false)}
				pendingNutrition={pendingNutrition?.recipeId === selected.id
					? pendingNutrition.nutrition
					: null}
				applyNutrition={applyStagedNutrition}
				discardNutrition={discardStagedNutrition}
				edit={() => openRecipeEditor(selected!)}
				remove={() => askDeleteRecipe(selected!)}
				toggleHidden={() => toggleRecipeHidden(selected!)}
				filterByTag={isRecipeBrowseView(page) ? (tag) => applyTagBadge(tag, true) : undefined}
				filterByCuisine={isRecipeBrowseView(page)
					? (cuisine) => applyCuisineBadge(cuisine, true)
					: undefined}
				activeTags={isRecipeBrowseView(page) ? selectedTags : []}
				activeCuisine={isRecipeBrowseView(page) ? selectedCuisine : ''}
				busy={nutritionBusy && (!nutritionRecipeId || nutritionRecipeId === selected.id)}
				rate={(n) => rateRecipe(selected!, n)}
			/>{:else}{@render lazyDialog(
				'recipeDetail',
				selected.title,
				closeRecipeDetail,
				undefined,
				detailReturnFocus
			)}{/if}
	</div>{/if}
{#if editingRecipe && !householdLocked}<div inert={Boolean(modal)}>
		{#key editingRecipe.id}{#if RecipeEditorComponent}<RecipeEditorComponent
					bind:this={recipeEditor}
					recipe={editingRecipe}
					liveRecipe={editingLiveRecipe}
					mode={editingRecipeMode}
					{householdTags}
					canUploadCover={Boolean(user) && online}
					returnFocus={editorReturnFocus}
					cancel={closeRecipeEditor}
					save={saveEditedRecipe}
				/>{:else}{@render lazyDialog(
					'recipeEditor',
					editingRecipeMode === 'create'
						? 'New recipe'
						: editingRecipe.saved
							? 'Edit saved recipe'
							: 'Edit recipe',
					closeRecipeEditor,
					'recipe-editor-title',
					editorReturnFocus
				)}{/if}{/key}
	</div>{/if}
{#if modal && (!householdLocked || ['auth', 'recover', 'reset'].includes(modal))}<ModalDialog
		viewKey={modal}
		returnFocus={modalReturnFocus}
		dialogClass={[
			'flavor-dialog',
			modal === 'onboarding' && 'onboarding-dialog',
			(modal === 'settings' ||
				modal === 'pickRecipe' ||
				modal === 'import' ||
				modal === 'editMeal' ||
				modal === 'cookMeal' ||
				(modal === 'pantry' && stagedScanItems.length > 0) ||
				(modal === 'generate' && isReviewingGeneratedBatch(generatedBatch))) &&
				'wide',
			modal === 'import' && 'capture-dialog'
		]
			.filter(Boolean)
			.join(' ')}
		labelledBy={modal === 'import' ? 'recipe-import-title' : undefined}
		label={dialogNames[modal] || 'Kitchen dialog'}
		onclose={requestModalClose}
		onescape={modal === 'import' ? handleModalEscape : undefined}
	>
		{#snippet header()}
			{#if modal === voice.target && (voice.target !== 'import' || !isReviewingImportDraft(importSession)) && (voice.busy || voice.retained || Boolean(voice.error))}<VoiceSessionBanner
					busy={voice.busy}
					starting={voice.starting}
					state={voice.state}
					retained={voice.retained}
					error={voice.error}
					retryDisabled={scanBusy}
					onstop={voiceController.stop}
					oncancel={() => voiceController.clearSession()}
					onretry={() => void voiceController.retry()}
					onsettings={voiceController.openSettings}
					onsignin={openVoiceSignIn}
					showSignin={!user && !managedAuth}
					ondiscard={voiceController.discardRecording}
					registerElements={voiceController.registerBannerElements}
				/>{/if}
		{/snippet}
		{#if modal === 'import'}{#if RecipeImportComponent}<RecipeImportComponent
					bind:this={recipeImport}
					bind:session={importSession}
					visionSupported={usingHostAI || connectionModel.selectedModel?.vision !== false}
					owner={statusOwner}
					identity={user}
					capture={captureImport}
					save={saveImportedRecipe}
					dictate={dictateRecipe}
					{voiceBusy}
					{voiceBlocking}
					voiceRetained={voice.retained}
					stopVoice={voiceController.stopForInteraction}
					onedit={voiceController.stopFinalizingDictation}
					clearVoice={() => voiceController.clearImportAudio(true)}
					openSettings={openImportAISettings}
					notify={(message, undo) => {
						const replacedSession = importSession;
						const replacedOwner = statusOwner;
						notify(
							message,
							undo
								? () => {
										if (
											statusOwner !== replacedOwner ||
											importSession !== replacedSession ||
											recipeImport?.hasUnappliedInput?.() ||
											undo() === false
										) {
											notify(
												'Your import changed again. Review the current input before continuing.'
											);
											return;
										}
										voiceController.clearImportAudio();
										resumeDialog = '';
										error = '';
										modal = 'import';
									}
								: undefined
						);
					}}
					{scanBusy}
					{householdTags}
					{savedRecipes}
					openSavedRecipe={(recipeId) => openSavedRecipe(recipeId, { resetImportSession: true })}
					signedIn={Boolean(user)}
					canUploadCover={Boolean(user) && online}
					close={closeDialog}
					autoCapture={autoStartImport}
					onconsumeautocapture={() => {
						autoStartImport = false;
					}}
					onbacktosearch={importFromSearch && searchResults.length > 0
						? returnFromImportToSearch
						: undefined}
					onclearclip={() => clearSessionImportClip(safeBrowserStorage('sessionStorage'))}
				/>{:else}<span class="dialog-spark">✳</span>
				<h2 id="recipe-import-title">Import recipe</h2>
				{@render lazyStatus(
					'recipeImport',
					'Opening recipe import…',
					closeDialog
				)}{/if}{:else if modal === 'onboarding'}{const editingSavedPreferences = $derived(
				parentModal === 'settings' || parentModal === 'taste'
			)}
			<span class="dialog-spark">✷</span>
			<h2>Recipe preferences</h2>
			<p class="muted onboarding-intro">
				{editingSavedPreferences
					? 'Choose the cooking times, cuisines, complexity, and dietary guidance used for discovery and recipe generation.'
					: 'Optional. Change these preferences anytime in Settings.'}
			</p>
			<form novalidate bind:this={dialogFormEl} onsubmit={finishOnboarding}>
				<fieldset class="quiz-group">
					<legend>Preferred cooking time</legend>
					<div class="quiz-options quiz-time">
						{#each COOKING_TIME_VALUES as minutes}<label class="quiz-option">
								<input
									type="radio"
									name="cooking-time"
									value={minutes}
									bind:group={quizTime}
								/><span>{minutes} min</span>
							</label>{/each}
					</div>
				</fieldset>
				<fieldset class="quiz-group" aria-describedby="quiz-cuisines-help">
					<legend>Favorite cuisines</legend>
					<p class="quiz-help" id="quiz-cuisines-help">
						Choose any, or leave blank for all cuisines.
					</p>
					<div class="quiz-options quiz-cuisines">
						{#each cuisineChoices as cuisine}<label class="quiz-option">
								<input
									type="checkbox"
									value={cuisine}
									aria-invalid="false"
									bind:group={quizCuisines}
								/><span>{cuisine}</span>
							</label>{/each}
					</div>
				</fieldset>
				<fieldset class="quiz-group">
					<legend>Cooking complexity</legend>
					<div class="quiz-options quiz-complexity">
						{#each COMPLEXITY_VALUES as complexity}<label class="quiz-option">
								<input
									type="radio"
									name="cooking-complexity"
									value={complexity}
									bind:group={quizComplexity}
								/><span>{complexity}</span>
							</label>{/each}
					</div>
				</fieldset>
				<details class="quiz-dietary" bind:open={quizDietaryOpen}>
					<summary>Any dietary preferences or allergies? <span>Optional</span></summary>
					<FormField id="onboarding-diet" label="Dietary style">
						{#snippet children(field)}
							<select bind:value={quizDiet} {...field}>
								{#each DIET_OPTIONS as option}<option value={option.value}>
										{option.label}
									</option>{/each}
							</select>
						{/snippet}
					</FormField>
					<FormField
						id="onboarding-allergies"
						label="Allergies or ingredients to avoid"
						help="Culinary guidance for discovery and generation (checks ingredients and tags only, not steps or notes). Check package labels before cooking."
					>
						{#snippet children(field)}
							<input
								bind:value={quizAllergies}
								maxlength={MAX_ALLERGIES_LENGTH}
								placeholder="e.g. peanuts, shellfish"
								{...field}
							/>
						{/snippet}
					</FormField>
				</details>
				<div class="dialog-actions quiz-actions">
					{#if editingSavedPreferences}<button
							class="secondary"
							type="button"
							onclick={closeDialog}
						>
							Cancel
						</button><button class="primary" type="submit">
							Save preferences <Check size={17} />
						</button>{:else}<button class="primary" type="submit">
							Save preferences <Check size={17} />
						</button><button class="text-button" type="button" onclick={dismissOnboarding}>
							Maybe later
						</button>{/if}
				</div>
			</form>
		{:else if modal === 'pantry'}<span class="dialog-spark">✳</span>
			<h2>Add ingredients</h2>
			{#if scanBusy}{@render scanStatusBanner(
					'.dialog-actions button:nth-child(2)',
					'textarea'
				)}{/if}
			<form novalidate bind:this={dialogFormEl} onsubmit={addIngredients}>
				{#if stagedScanItems.length > 0}<div class="staged-scan-section">
						<div class="staged-scan-header">
							<h3>Spotted in your photo ({stagedScanItems.length})</h3>
							<button
								type="button"
								class="text-button"
								onclick={() => {
									stagedScanItems = [];
								}}
							>
								Clear scanned
							</button>
						</div>
						<div class="staged-scan-columns" aria-hidden="true">
							<span>Ingredient</span>
							<span>Qty</span>
							<span>Unit</span>
							<span>Category</span>
							<span>Best before</span>
							<span></span>
						</div>
						<div class="staged-scan-list">
							{#each stagedScanItems as item, i (item.id)}{const rowError = $derived(
									stagedScanErrors.get(item.id)
								)}{const expiresError = $derived(
									stagedScanExpiryErrors.get(item.id) ?? ''
								)}{const nameAria = $derived(
									fieldAria(`staged-scan-${i}-name`, {
										error: rowError?.name
									})
								)}{const qtyAria = $derived(
									fieldAria(`staged-scan-${i}-quantity`, {
										error: rowError?.quantity
									})
								)}{const expiresAria = $derived(
									fieldAria(`staged-scan-${i}-expires`, {
										error: expiresError
									})
								)}
								<div class="staged-scan-row">
									<div class="staged-scan-field staged-scan-field-name">
										<span class="staged-scan-field-label" aria-hidden="true">Ingredient</span>
										<input
											class="staged-scan-name"
											aria-label="Scanned ingredient name"
											bind:value={item.name}
											maxlength="100"
											onblur={() => normalizeStagedScanItem(item)}
											{...nameAria.props}
										/>
									</div>
									<div class="staged-scan-field">
										<span class="staged-scan-field-label" aria-hidden="true">Qty</span>
										<input
											class="staged-scan-qty"
											aria-label={`Quantity of ${item.name || 'ingredient'}`}
											type="number"
											min="0.01"
											max="1000000"
											step="any"
											bind:value={item.quantity}
											onblur={() => normalizeStagedScanItem(item)}
											{...qtyAria.props}
										/>
									</div>
									<div class="staged-scan-field">
										<span class="staged-scan-field-label" aria-hidden="true">Unit</span>
										<input
											class="staged-scan-unit"
											aria-label={`Unit for ${item.name || 'ingredient'}`}
											bind:value={item.unit}
											maxlength="40"
											onblur={() => normalizeStagedScanItem(item)}
										/>
									</div>
									<div class="staged-scan-field staged-scan-field-category">
										<span class="staged-scan-field-label" aria-hidden="true">Category</span>
										<input
											class="staged-scan-category"
											aria-label={`Category for ${item.name || 'ingredient'}`}
											bind:value={item.category}
											maxlength="60"
											onblur={() => normalizeStagedScanItem(item)}
										/>
									</div>
									<div class="staged-scan-field staged-scan-field-expires">
										<span class="staged-scan-field-label" aria-hidden="true">Best before</span>
										<input
											class="staged-scan-expires"
											type="date"
											aria-label={`Best before for ${item.name || 'ingredient'}`}
											bind:value={
												() => item.expires ?? '',
												(value) => {
													item.expires = value;
												}
											}
											onblur={() => normalizeStagedScanItem(item)}
											{...expiresAria.props}
										/>
									</div>
									<button
										type="button"
										class="icon-button"
										aria-label={stagedScanLabels.get(item.id) ??
											prefixSafeLabel('Remove', normalizeLabelPart(item.name) || 'ingredient')}
										onclick={() => removeStagedScanItem(item.id)}
									>
										<X size={16} />
									</button>
									{#if rowError?.name}<p
											class="error field-error"
											id={nameAria.errorId}
											role="alert"
										>
											{rowError.name}
										</p>{/if}{#if rowError?.quantity}<p
											class="error field-error"
											id={qtyAria.errorId}
											role="alert"
										>
											{rowError.quantity}
										</p>{/if}{#if expiresError}<p
											class="error field-error"
											id={expiresAria.errorId}
											role="alert"
										>
											{expiresError}
										</p>{/if}
								</div>{/each}
						</div>
					</div>{/if}
				<FormField
					id="pantry-ingredients"
					label={stagedScanItems.length > 0 ? 'Additional ingredients' : 'Ingredients'}
					help="Separate with commas or new lines. Add quantities and units when you know them."
					error={pantryFieldError}
					alert
				>
					{#snippet children(field)}
						<textarea
							bind:value={pantryInput}
							maxlength="20000"
							placeholder={'Tomatoes, spinach, 200 g pasta, 2 eggs…'}
							rows={stagedScanItems.length > 0 ? 3 : 5}
							oninput={voiceController.stopFinalizingDictation}
							{...field}></textarea>
					{/snippet}
				</FormField>
				{#if stagedScanItems.length === 0 || Boolean(pantryInput.trim())}
					<FormField
						id="pantry-expires"
						label="Best before (optional)"
						help={stagedScanItems.length > 0
							? 'Applies to additional ingredients entered above.'
							: 'Applies this best-before date to all ingredients added in this batch.'}
						error={pantryExpiresError}
						alert
					>
						{#snippet children(field)}
							<input type="date" bind:value={pantryExpires} {...field} />
						{/snippet}
					</FormField>
				{/if}
				{#if stagedScanFile}<div class="staged-scan" role="status">
						<div class="staged-scan-preview">
							{#if stagedScanPreview}<img
									src={stagedScanPreview}
									alt=""
									width="48"
									height="48"
								/>{/if}
							<span>Photo staged: <b>{stagedScanFile.name}</b></span>
						</div>
						<div class="staged-scan-actions">
							<button
								class="secondary"
								type="button"
								aria-busy={scanBusy}
								{@attach fromAction(busyAction, () => scanBusy || busy || voiceBlocking)}
								{@attach fromAction(focusHandoff, () => ({
									target: '#pantry-ingredients',
									fallback: '.dialog-actions button'
								}))}
								onclick={() => {
									if (!scanBusy && !busy && !voiceBlocking && stagedScanFile) {
										voiceController.stopForInteraction();
										void scanPantryPhoto(stagedScanFile);
									}
								}}
							>
								{scanIngredientsLabel(scanBusy)}
							</button><button
								class="text-button"
								type="button"
								{@attach fromAction(busyAction, () => scanBusy || busy || voiceBlocking)}
								{@attach fromAction(focusHandoff, () => ({
									target: '#pantry-ingredients',
									fallback: '.dialog-actions button'
								}))}
								onclick={() => {
									if (!scanBusy && !busy && !voiceBlocking) {
										voiceController.stopForInteraction();
										abortStagedScanPreview();
										stagedScanFile = null;
										stagedScanUntried = false;
									}
								}}
							>
								Remove
							</button>
						</div>
					</div>{/if}
				<div class="dialog-actions">
					<button
						bind:this={pantryVoiceButton}
						type="button"
						class="secondary"
						{@attach fromAction(busyAction, () => scanBusy || voiceBusy || busy)}
						onpointerenter={() => warmModal('voiceCapture')}
						onfocusin={() => warmModal('voiceCapture')}
						onclick={dictate}
					>
						<Mic size={17} aria-hidden="true" />
						{ACTION_LABELS.dictateIngredients}
					</button><button
						type="button"
						class="secondary"
						aria-busy={stagedScanFile ? undefined : scanBusy}
						{@attach fromAction(busyAction, () => scanBusy || busy || voiceBlocking)}
						onclick={openPantryPhotoScan}
					>
						<Camera size={17} aria-hidden="true" />
						{pantryPhotoPickerLabel(scanBusy, Boolean(stagedScanFile))}
					</button><button
						type="submit"
						class="primary"
						disabled={voiceBusy &&
							!pantryInput.trim() &&
							!stagedScanFile &&
							!stagedScanItems.length}
						{@attach fromAction(busyAction, () => scanBusy || voiceBlocking || busy)}
					>
						{ACTION_LABELS.addIngredients}
						<ArrowRight size={17} aria-hidden="true" />
					</button>
				</div>
			</form>
		{:else if modal === 'auth' || ((modal === 'delete' || modal === 'recover' || modal === 'reset') && !managedAuth)}
			<AccountDialogs
				{modal}
				{managedAuth}
				{providerLoginUrl}
				emailDelivery={capabilities.emailDelivery}
				{busy}
				{error}
				{resetToken}
				{authNameError}
				{authEmailError}
				{authPasswordError}
				{authInviteCodeError}
				{authServerTargets}
				{authValidationSummary}
				{pendingInviteSignupConfirm}
				{deletePasswordError}
				{resetPasswordError}
				{recoverEmailError}
				{cliRecoverEmailError}
				{cliRecoverCommand}
				{cliRecoverCopied}
				onClearError={clearDialogError}
				bind:authMode
				bind:name
				bind:email
				bind:password
				bind:authInviteCode
				bind:deletePassword
				bind:formEl={dialogFormEl}
				onAuthenticate={authenticate}
				onConfirmInviteSignup={() => void authenticate({ confirmInviteReplace: true })}
				onCancelInviteSignup={() => {
					pendingInviteSignupConfirm = false;
				}}
				onExportKitchen={() => {
					if (!busy) void exportKitchen();
				}}
				onDeleteAccount={deleteAccount}
				onCancelDelete={closeDialog}
				onRecover={recover}
				onOpenRecover={() => {
					modal = 'recover';
					formSubmitted = false;
					pendingInviteSignupConfirm = false;
					error = '';
				}}
				onReopenReset={() => {
					modal = 'reset';
					formSubmitted = false;
					pendingInviteSignupConfirm = false;
					error = '';
				}}
				onDismissReset={clearPendingResetToken}
				onCliEmailInput={() => {
					if (cliRecoverCopied) cliRecoverCopied = false;
				}}
				onCopyCliRecoverCommand={copyCliRecoverCommand}
				onBackToLogin={() => {
					modal = 'auth';
					authMode = 'login';
					formSubmitted = false;
					pendingInviteSignupConfirm = false;
					error = '';
				}}
				onToggleAuthMode={() => {
					authMode = authMode === 'register' ? 'login' : 'register';
					formSubmitted = false;
					authErrorStatus = null;
					pendingInviteSignupConfirm = false;
					error = '';
				}}
			/>
		{:else if modal === 'generate'}{#if !isReviewingGeneratedBatch(generatedBatch)}<span
					class="dialog-spark"
				>
					✴
				</span>
				<h2>Generate recipes</h2>
				<p class="muted">
					Uses your pantry and preferences. Recipes may include additional ingredients.
				</p>
				<form
					novalidate
					bind:this={dialogFormEl}
					onsubmit={generate}
					oninput={clearDialogError}
					onchange={clearDialogError}
				>
					<FormField
						id="generate-prompt"
						label="What are you in the mood for?"
						helpIds={[
							!usingHostAI && connectionModel.modelOmitted
								? 'generate-omitted-model-help'
								: undefined
						]}
						errorId={error ? 'generate-form-error' : undefined}
						invalid={Boolean(error)}
					>
						{#snippet children(field)}
							<textarea
								rows="3"
								maxlength="2000"
								bind:value={prompt}
								disabled={generateBusy}
								placeholder="e.g. a spicy vegetarian dinner in 30 minutes"
								{...field}></textarea>
						{/snippet}
					</FormField>
					<div class="two-fields">
						<FormField id="generate-time" label="Time to cook">
							{#snippet children(field)}
								<select bind:value={generateMaxTime} disabled={generateBusy} {...field}>
									{#each COOKING_TIME_OPTIONS as option}<option value={option.value}>
											{option.label}
										</option>{/each}
								</select>
							{/snippet}
						</FormField>
						<FormField id="generate-diet" label="Dietary style">
							{#snippet children(field)}
								<select bind:value={generateDiet} disabled={generateBusy} {...field}>
									{#each DIET_OPTIONS as option}<option value={option.value}>
											{option.label}
										</option>{/each}
								</select>
							{/snippet}
						</FormField>
					</div>
					<FormField
						id="generate-allergies"
						label="Allergies & ingredients to avoid"
						help="Checks ingredients and tags only (not steps or notes). Verify all ingredients, substitutions, and package labels before cooking."
					>
						{#snippet children(field)}
							<input
								bind:value={generateAllergies}
								disabled={generateBusy}
								maxlength={MAX_ALLERGIES_LENGTH}
								placeholder="e.g. peanuts, shellfish"
								{...field}
							/>
						{/snippet}
					</FormField>
					{#if !usingHostAI && connectionModel.modelOmitted}<p
							class="field-help"
							id="generate-omitted-model-help"
							role="status"
						>
							Model “{kitchen.preferences.model}” is not in the loaded catalog. Choose an available
							model in Settings if generation fails.
						</p>{/if}
					{#if error}<p class="error" id="generate-form-error" role="alert">
							{error}
						</p>{/if}
					<div class="dialog-submit-actions">
						<button
							type="submit"
							class="primary full"
							{@attach fromAction(busyAction, () => generateBusy)}
							aria-busy={generateBusy}
						>
							<Sparkles size={18} aria-hidden="true" />{generateRecipesLabel(generateBusy)}
						</button>
						{#if generateBusy}<button
								type="button"
								class="secondary cancel-workflow-button"
								{@attach fromAction(focusHandoff, () => ({
									within: '.dialog-submit-actions',
									target: 'button[type="submit"]'
								}))}
								onclick={() => cancelGenerate(false)}
							>
								Cancel
							</button>{/if}
					</div>
					{#if generatedBatch.candidates.length > 0 && !generateBusy}<button
							type="button"
							class="text-button generate-return"
							{@attach fromAction(focusHandoff, () => ({
								target: '#generate-review-heading',
								fallback: '.dialog-close'
							}))}
							onclick={() => {
								error = '';
								generatedBatch.reviewing = true;
							}}
						>
							Return to generated recipes ({generatedBatch.candidates.length})
						</button>{/if}
				</form>
			{:else}{const selectedCount = $derived(
					generatedBatch.candidates.filter((item) => generatedBatch.selectedIds.includes(item.id))
						.length
				)}
				<div class="generate-review" in:revealMotion>
					<span class="dialog-spark">✴</span>
					<div class="generate-review-header">
						<div>
							<h2 id="generate-review-heading" bind:this={generateReviewHeading} tabindex="-1">
								Review generated recipes
							</h2>
							<p class="muted">
								Choose the recipes you want to save to your collection ({selectedCount} of {generatedBatch
									.candidates.length} selected).
							</p>
						</div>
						<button
							type="button"
							class="secondary generate-discard"
							{@attach fromAction(focusHandoff, () => ({
								target: '#generate-prompt',
								fallback: '.dialog-close'
							}))}
							onclick={discardGeneratedBatch}
						>
							Discard
						</button>
					</div>
					<div class="generated-candidates">
						{#each generatedBatch.candidates as candidate, index (candidate.id)}{const checkboxId =
								$derived(`generated-recipe-${index}`)}{const checked = $derived(
								generatedBatch.selectedIds.includes(candidate.id)
							)}{const conflict = $derived(
								evaluateRecipeConflicts(
									candidate,
									generatedBatch.preferences ?? kitchen.preferences
								)
							)}{const zeroNutrition = $derived(hasZeroNutrition(candidate.nutrition))}
							<article class={['generated-candidate', { unselected: !checked }]}>
								<div class="generated-candidate-top">
									<div>
										{#if candidate.cuisine || candidate.difficulty}<div class="eyebrow">
												{[candidate.cuisine, candidate.difficulty].filter(Boolean).join(' · ')}
											</div>{/if}
										<h3>{candidate.title}</h3>
										{#if candidate.description}<p class="muted generated-candidate-desc">
												{candidate.description}
											</p>{/if}
									</div>
									<label class="generated-select-toggle" for={checkboxId}>
										<input
											id={checkboxId}
											type="checkbox"
											{checked}
											aria-invalid="false"
											onchange={() => {
												error = '';
												generatedBatch.selectedIds = toggleGeneratedCandidate(
													generatedBatch.selectedIds,
													candidate.id
												);
											}}
										/><span>{checked ? 'Selected' : 'Select'}</span>
									</label>
								</div>
								{#if conflict.hasConflict}<div
										class="conflict-banner"
										role="region"
										aria-label="Dietary and allergen guidance"
									>
										<div class="conflict-banner-header">
											<span class="conflict-banner-badge">{conflict.badge}</span>
											<strong>{conflict.summary}</strong>
										</div>
										<p>
											Checks ingredients and tags only — recipe steps and notes are not scanned.
											Culinary guidance only, not medical certification (especially for imported or
											AI-generated recipes); always verify every ingredient, substitution, and
											package label before cooking.
										</p>
									</div>{/if}
								<div class="detail-meta">
									{#each recipeDetailTimeBadges(candidate) as badge}<span>
											<Clock size={15} aria-hidden="true" />{badge}
										</span>{/each}<span>
										<Users size={15} aria-hidden="true" />{candidate.servings} servings
									</span>
								</div>
								<div
									class={['generated-nutrition-bar', { 'is-zero': zeroNutrition }]}
									aria-label="Per-serving nutrition estimate"
								>
									{#if zeroNutrition}
										<span class="generated-nutrition-label">Nutrition not estimated</span>
										<span class="generated-nutrition-values">
											All per-serving values are 0 — refresh after saving
										</span>
									{:else}
										<span class="generated-nutrition-label">Est. per serving</span>
										<span class="generated-nutrition-values">
											{candidate.nutrition.calories} kcal · {candidate.nutrition.protein}g protein · {candidate
												.nutrition.carbs}g carbs · {candidate.nutrition.fat}g fat
										</span>
									{/if}
								</div>
								{#if candidate.tags.length}<ul class="recipe-tags">
										{#each candidate.tags as tag}<li class="recipe-badge">{tag}</li>{/each}
									</ul>{/if}
								<div class="generated-candidate-columns">
									<div>
										<h4>Ingredients</h4>
										{#each groupRecipeIngredients(candidate.ingredients) as group}
											{#if group.heading}<h5 class="generated-section-subheading">
													{group.heading}
												</h5>{/if}
											<ul class="generated-ingredients">
												{#each group.items as item, itemIdx}{const idx = $derived(
														group.startIndex + itemIdx
													)}{const reasons = $derived(conflict.ingredientReasons[idx])}
													<li class={{ 'conflict-ingredient': Boolean(reasons) }}>
														<span class="generated-ingredient-qty">
															{formatRecipeQuantity(item.quantity)}
															{item.unit}
														</span>
														<div class="generated-ingredient-body">
															<span class="generated-ingredient-name">
																{item.name}{#if reasons?.length}<small
																		class="ingredient-conflict-tag"
																	>
																		{reasons.join(', ')}
																	</small>{/if}
															</span>{#if item.note}{' '}<small class="generated-ingredient-note">
																	{item.note}
																</small>{/if}
														</div>
													</li>{/each}
											</ul>
										{/each}
									</div>
									<div>
										<h4>Steps</h4>
										{#each groupRecipeSteps(candidate.steps, candidate.stepSections) as group}
											{#if group.heading}<h5 class="generated-section-subheading">
													{group.heading}
												</h5>{/if}
											<ol class="generated-steps" start={group.startIndex + 1}>
												{#each group.steps as entry}<li>{entry.text}</li>{/each}
											</ol>
										{/each}
									</div>
								</div>
							</article>{/each}
					</div>
					{#if error}<p class="error" id="generate-review-error" role="alert">
							{error}
						</p>{/if}
					<div class="draft-footer">
						<button
							type="button"
							class="secondary"
							{@attach fromAction(focusHandoff, () => ({
								target: '#generate-prompt',
								fallback: '.dialog-close'
							}))}
							onclick={() => {
								error = '';
								generatedBatch.reviewing = false;
							}}
						>
							<ChevronLeft size={18} aria-hidden="true" />Back
						</button><button
							type="button"
							class="primary"
							disabled={selectedCount === 0}
							onclick={saveGeneratedBatch}
						>
							<Check size={18} aria-hidden="true" />{selectedCount === 1
								? 'Save 1 recipe'
								: selectedCount > 1
									? `Save ${selectedCount} recipes`
									: 'Select recipes to save'}
						</button>
					</div>
				</div>{/if}
		{:else if modal === 'settings'}
			<h2 bind:this={settingsHeadingEl}>Settings</h2>
			<div class="settings-section">
				<h3>Appearance</h3>
				<div class="theme-grid" role="group" aria-label="Color theme">
					{#each themes as theme}<ToggleButton
							class={{ active: kitchen.preferences.theme === theme }}
							pressed={kitchen.preferences.theme === theme}
							onclick={() => (kitchen.preferences.theme = theme)}
						>
							{theme}{#if kitchen.preferences.theme === theme}<Check
									size={13}
									aria-hidden="true"
								/>{/if}
						</ToggleButton>{/each}
				</div>
				<ToggleButton
					class={{ secondary: true, active: kitchen.preferences.dark }}
					pressed={kitchen.preferences.dark}
					onclick={() => (kitchen.preferences.dark = !kitchen.preferences.dark)}
				>
					{#if kitchen.preferences.dark}<Sun size={16} aria-hidden="true" />{:else}<Moon
							size={16}
							aria-hidden="true"
						/>{/if}Dark appearance
				</ToggleButton>
			</div>

			<div class="settings-section">
				<h3>Recipe preferences</h3>
				<p class="muted">
					{formatSavedPreferencesSummary(kitchen.preferences)}
				</p>
				{#if hasActiveDietaryRestrictions(kitchen.preferences)}<p class="muted">
						{#if hasActiveDiet(kitchen.preferences.diet)}Dietary style: {dietLabel(
								kitchen.preferences.diet
							)}{/if}{#if hasActiveDiet(kitchen.preferences.diet) && kitchen.preferences.allergies.trim()}{' · '}{/if}{#if kitchen.preferences.allergies.trim()}Allergies:
							{kitchen.preferences.allergies.trim()}{/if}
					</p>{/if}
				<button class="secondary" type="button" onclick={openOnboarding}>
					{ACTION_LABELS.editRecipePreferences}
					<SlidersHorizontal size={16} aria-hidden="true" />
				</button>
			</div>
			{#if user}{#if managedAuth}<div class="settings-section">
						<h3>Organization account</h3>
						<p class="muted">{user.email} · Managed by your identity provider</p>
					</div>{:else}<div class="settings-section account-controls">
						<h3>Account profile</h3>
						<p class="muted">
							{user.email} · {user.emailVerified ? 'Verified' : 'Not verified'}
						</p>
						{#if user.emailVerified}<p class="field-help">
								Email verification is optional for using your kitchen.
							</p>{:else}<button
								type="button"
								class="secondary"
								aria-describedby={!capabilities.emailDelivery
									? 'settings-email-delivery-help'
									: undefined}
								disabled={!capabilities.emailDelivery}
								{@attach fromAction(busyAction, () => verificationBusy)}
								{@attach fromAction(focusHandoff, () => ({ fallback: '.dialog-close' }))}
								onclick={sendEmailVerification}
							>
								{verificationBusy ? 'Sending…' : 'Send / resend verification email'}
							</button>{#if !capabilities.emailDelivery}<p
									class="field-help"
									id="settings-email-delivery-help"
								>
									Email delivery is unavailable. Ask the server operator to configure email
									delivery.
								</p>{/if}{/if}
						<form
							novalidate
							class="account-form"
							bind:this={profileFormEl}
							onsubmit={saveAccountProfile}
						>
							<FormField
								id="profile-name"
								label="Display name"
								error={profileNameError}
								errorId={profileError ? 'profile-form-error' : undefined}
								invalid={Boolean(profileNameError || profileError)}
								alert={!profileError}
							>
								{#snippet children(field)}
									<input
										maxlength="80"
										autocomplete="name"
										bind:value={profileName}
										oninput={() => {
											if (profileError) profileError = '';
										}}
										{...field}
									/>
								{/snippet}
							</FormField>
							<FormField
								id="profile-email"
								label="Email address"
								error={profileEmailError}
								errorId={profileError ? 'profile-form-error' : undefined}
								invalid={Boolean(profileEmailError || profileError)}
								alert={!profileError}
							>
								{#snippet children(field)}
									<input
										type="email"
										maxlength="254"
										autocomplete="email"
										bind:value={profileEmail}
										oninput={() => {
											if (profileError) profileError = '';
										}}
										{...field}
									/>
								{/snippet}
							</FormField>
							<FormField
								id="profile-current-password"
								label="Current password"
								help={profileEmailChanged
									? 'Confirm with your current password to update your email. Other sessions sign out and verification resets.'
									: 'Required only when changing your email address.'}
								error={profilePasswordError}
								errorId={profileError ? 'profile-form-error' : undefined}
								invalid={Boolean(profilePasswordError || (profileError && profileEmailChanged))}
								alert={!profileError}
							>
								{#snippet children(field)}
									<input
										type="password"
										maxlength="128"
										autocomplete="current-password"
										bind:value={profileCurrentPassword}
										oninput={() => {
											if (profileError) profileError = '';
										}}
										{...field}
									/>
								{/snippet}
							</FormField>
							{#if profileError}<p class="error" id="profile-form-error" role="alert">
									{profileError}
								</p>{/if}
							<button
								type="submit"
								class="secondary"
								disabled={!profileDirty}
								{@attach fromAction(busyAction, () => profileBusy)}
							>
								{profileBusy ? 'Saving profile…' : 'Save profile'}
							</button>
						</form>
					</div>
					<div class="settings-section account-controls">
						<h3>Change password</h3>
						<p class="muted">
							Keeps this browser signed in and signs out sessions on other devices.
						</p>
						<form
							novalidate
							class="account-form"
							bind:this={passwordFormEl}
							onsubmit={submitPasswordChange}
						>
							<FormField
								id="change-current-password"
								label="Current password"
								error={currentPasswordError}
								errorId={passwordError ? 'password-form-error' : undefined}
								invalid={Boolean(currentPasswordError || passwordError)}
								alert={!passwordError}
							>
								{#snippet children(field)}
									<input
										type="password"
										maxlength="128"
										autocomplete="current-password"
										bind:value={currentPassword}
										oninput={() => {
											if (passwordError) passwordError = '';
										}}
										{...field}
									/>
								{/snippet}
							</FormField>
							<FormField
								id="change-new-password"
								label="New password"
								help="Use between 10 and 128 characters."
								error={newPasswordError}
								errorId={passwordError ? 'password-form-error' : undefined}
								invalid={Boolean(newPasswordError || passwordError)}
								alert={!passwordError}
							>
								{#snippet children(field)}
									<input
										type="password"
										maxlength="128"
										autocomplete="new-password"
										bind:value={newPassword}
										oninput={() => {
											if (passwordError) passwordError = '';
										}}
										{...field}
									/>
								{/snippet}
							</FormField>
							<FormField
								id="change-confirm-password"
								label="Confirm new password"
								error={confirmPasswordError}
								errorId={passwordError ? 'password-form-error' : undefined}
								invalid={Boolean(confirmPasswordError || passwordError)}
								alert={!passwordError}
							>
								{#snippet children(field)}
									<input
										type="password"
										maxlength="128"
										autocomplete="new-password"
										bind:value={confirmNewPassword}
										oninput={() => {
											if (passwordError) passwordError = '';
										}}
										{...field}
									/>
								{/snippet}
							</FormField>
							{#if passwordError}<p class="error" id="password-form-error" role="alert">
									{passwordError}
								</p>{/if}
							<button
								type="submit"
								class="secondary"
								{@attach fromAction(busyAction, () => passwordBusy)}
							>
								{passwordBusy ? 'Updating password…' : 'Update password'}
							</button>
						</form>
					</div>{/if}{/if}
			<div class="settings-section">
				{#if VoiceSettingsComponent}
					<VoiceSettingsComponent
						bind:provider={() => voice.provider, (value) => voiceController.setProvider(value)}
						bind:model={() => voice.model, (value) => voiceController.setModel(value)}
						bind:apiKey={() => voice.apiKey, (value) => voiceController.setApiKey(value)}
						localAvailable={voice.localAvailable}
						checking={voice.localChecking}
						userId={user?.id}
						{managedAuth}
						submitted={settingsSubmitted}
						requireComplete={voiceSetupRequired}
						onsignin={openVoiceSignIn}
						onedit={() => {
							voiceSettingsTouched = true;
						}}
					/>
				{:else}
					<h3 id="voice-settings-heading" tabindex="-1">Voice input</h3>
					{@render lazyStatus('voiceSettings', 'Loading voice settings…')}
				{/if}
			</div>
			<div class="settings-section intelligence-settings">
				{#if AIConnectionComponent}
					<AIConnectionComponent
						bind:preferences={kitchen.preferences}
						bind:apiKey
						bind:budgetInvalid={aiBudgetInvalid}
						{providers}
						{accountModels}
						{chatGPT}
						activeAccount={activeChatGPTAccount}
						signedIn={Boolean(user)}
						{managedAuth}
						busy={connectionBusy}
						loading={catalogLoading}
						{catalogError}
						authorizationUrl={chatGPTAuthorizationUrl}
						device={chatGPTDevice}
						submitted={settingsSubmitted}
						requireComplete={aiSetupRequired}
						pendingContinuation={Boolean(pendingAIContinuation)}
						oncancel={cancelChatGPTDevice}
						oncopycode={copyChatGPTDeviceCode}
						onselect={(id) => changeConnection(id)}
						onaccount={() => changeConnection()}
						onconnect={connectChatGPT}
						ondisconnect={disconnectChatGPT}
						onrefresh={refreshAISettings}
						onsignin={openAuthentication}
						onedit={() => {
							aiSettingsTouched = true;
						}}
						onoverride={(enabled) => {
							if (enabled) void loadModelCatalog();
						}}
					/>
				{:else}
					<h3 id="ai-connection-heading" tabindex="-1">AI connection</h3>
					{@render lazyStatus('aiConnection', 'Loading AI connection…')}
				{/if}
			</div>

			{#if hasSampleRecords}<div class="settings-section">
					<h3>Sample data</h3>
					<p class="muted">
						Remove untouched starter ingredients, planned meals, and saved recipe bookmarks while
						keeping everything you added or edited.
					</p>
					<div class="dialog-actions">
						<button
							class="secondary"
							{@attach fromAction(focusHandoff, () => ({ fallback: '.dialog-close' }))}
							onclick={freshKitchen}
						>
							Clear sample data
						</button>
					</div>
				</div>{/if}
			<div class="settings-section">
				<h3>Your data</h3>
				<p class="muted">
					{#if user && !managedAuth}
						Export your kitchen and custom recipe cover photos as JSON, import a saved Flavorithm
						backup file directly, or permanently remove your account.
					{:else}
						Export your kitchen and custom recipe cover photos as JSON, or import a saved Flavorithm
						backup file directly.
					{/if}
				</p>
				<div class="dialog-actions">
					<button type="button" class="secondary" onclick={exportKitchen}>
						<Download size={16} aria-hidden="true" /> Export my data
					</button><button
						type="button"
						class="secondary"
						disabled={backupBusy}
						onclick={triggerMergeBackup}
					>
						<Upload size={16} aria-hidden="true" /> Merge backup
					</button><button
						type="button"
						class="secondary"
						disabled={backupBusy}
						onclick={triggerReplaceBackup}
					>
						Replace from backup...
					</button>{#if user && !managedAuth}<button
							type="button"
							class="text-button danger"
							onclick={() => {
								pendingUnsyncedExit = null;
								pendingSettingsDiscard = null;
								pendingBackupReplace = null;
								parentModal = 'settings';
								deletePassword = '';
								error = '';
								openModal('delete');
							}}
						>
							Delete account
						</button>{/if}
				</div>
				<input
					bind:this={mergeBackupInput}
					hidden
					type="file"
					accept=".json,application/json"
					aria-label="Merge Flavorithm backup JSON file"
					onchange={(event) => void handleMergeBackupInput(event)}
				/>
				<input
					bind:this={replaceBackupInput}
					hidden
					type="file"
					accept=".json,application/json"
					aria-label="Replace kitchen from Flavorithm backup JSON file"
					onchange={(event) => void handleReplaceBackupInput(event)}
				/>
				<p class="field-help backup-import-help">
					Supports flavorithm-kitchen.json and flavorithm-data.json archives, including embedded
					recipe cover photos. Personal preferences stay unchanged when merging.
				</p>
				{#if backupImportError}<p class="error backup-import-error" role="alert">
						{backupImportError}
					</p>{/if}
				{#if pendingBackupReplace}
					{const replacePreview = $derived(buildBackupReplacePreview(pendingBackupReplace.backup))}
					<div class="unsynced-exit-confirm backup-replace-confirm" role="alert">
						<p class="backup-replace-title">
							Replace your current kitchen with <b>{pendingBackupReplace.filename}</b>?
						</p>
						<div class="backup-replace-preview">
							<p class="backup-replace-summary">
								{replacePreview.primarySummary}
							</p>
							{#if replacePreview.detachedSummary}
								<p class="backup-replace-detached">
									{replacePreview.detachedSummary}
								</p>
							{/if}
						</div>
						<p class="backup-replace-warning">
							Existing recipes, cover photos, pantry items, planned meals, shopping items, saved
							menus, and preferences will be overwritten. You can undo right after importing.
						</p>
						<div class="unsynced-exit-actions">
							<button
								type="button"
								class="primary danger-action"
								disabled={backupBusy}
								onclick={() => void confirmBackupReplace()}
							>
								Replace kitchen
							</button><button
								type="button"
								class="secondary"
								disabled={backupBusy}
								onclick={cancelBackupReplace}
							>
								Cancel
							</button>
						</div>
					</div>
				{/if}
				{#if backupImportNotice && $statusStore.toast?.id === backupImportToastId}
					<div class="backup-status-banner" role="status">
						<span class="backup-status-copy">
							<Check size={16} aria-hidden="true" /> <span>{backupImportNotice}</span>
						</span><button type="button" class="secondary small" onclick={() => runToastUndo()}>
							Undo
						</button>
					</div>
				{/if}
			</div>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			{#if pendingSettingsDiscard && accountFormsDirty}
				<div
					class="unsynced-exit-confirm"
					role="alert"
					tabindex="-1"
					bind:this={settingsDiscardBannerEl}
				>
					<p>
						You have unsaved account profile or password changes. Save them above, or discard them
						to close Settings.
					</p>
					<div class="unsynced-exit-actions">
						<button type="button" class="secondary" onclick={() => void keepEditingAccountForms()}>
							Keep editing
						</button><button
							type="button"
							class="primary danger-action"
							onclick={discardSettingsAccountEdits}
						>
							Discard changes
						</button>
					</div>
				</div>
			{/if}
			{#if pendingUnsyncedExit?.kind === 'logout'}
				<div class="unsynced-exit-confirm" role="alert">
					<p>
						You have unsynced kitchen edits on this device. Export a backup first, or discard
						unsynced edits to sign out now.
					</p>
					<div class="unsynced-exit-actions">
						<button type="button" class="secondary" onclick={exportKitchen}>
							<Download size={16} /> Export backup
						</button><button
							type="button"
							class="primary danger-action"
							onclick={() => void logout({ discardUnsynced: true })}
						>
							Discard changes and sign out
						</button><button type="button" class="text-button" onclick={cancelUnsyncedExit}>
							Cancel
						</button>
					</div>
				</div>
			{/if}
			<div class="dialog-actions">
				{#if user && (!managedAuth || providerLogoutUrl)}<button
						class="text-button"
						onclick={logout}
					>
						<LogOut size={16} /> Sign out
					</button>{:else if user && managedAuth}<span class="muted">
						Sign-out is managed by your access proxy.
					</span>{:else if !user && !managedAuth}<button
						class="text-button"
						onclick={openAuthentication}
					>
						Create an account
					</button>{:else if !user}<button class="text-button" onclick={openAuthentication}>
						Organization sign-in
					</button>{/if}{#if deferredInstall}<button
						class="secondary"
						onclick={() => deferredInstall.prompt()}
					>
						Install app
					</button>{/if}<button class="primary" onclick={confirmSettings}>
					Done <Check size={17} />
				</button>
			</div>
		{:else if modal === 'household' || modal === 'confirmJoin' || modal === 'removeMember' || modal === 'leave'}
			<HouseholdDialogs
				{modal}
				{user}
				{householdName}
				{members}
				{householdInvites}
				{canManageHousehold}
				{householdBusy}
				{busy}
				{inviteCode}
				bind:confirmingInviteId
				{inviteCopied}
				{confirmCloseUncopiedInvite}
				bind:inviteGuardBannerEl
				{memberToRemove}
				{householdNameError}
				{householdRenameError}
				{joinCodeError}
				{error}
				targetHouseholdName={pendingJoinTarget?.householdName ?? ''}
				targetOwnerName={pendingJoinTarget?.ownerName ?? ''}
				{pendingUnsyncedExit}
				onClearError={clearDialogError}
				onClearRenameError={() => {
					if (householdRenameError) householdRenameError = '';
				}}
				onRenameHousehold={saveHouseholdName}
				bind:householdNameDraft
				bind:joinCode
				bind:renameFormEl={householdRenameFormEl}
				bind:formEl={dialogFormEl}
				onAskRemoveMember={askRemoveMember}
				onRevokeInvite={revokeInvite}
				onCreateInvite={invite}
				onCopyInvite={copyHouseholdInvite}
				onKeepInviteOpen={() => {
					confirmCloseUncopiedInvite = false;
				}}
				onCloseWithoutCopyingInvite={closeHouseholdWithoutCopyingInvite}
				onJoin={join}
				onConfirmJoin={() => join(true)}
				onDiscardAndJoin={() => void join(false, { discardUnsynced: true })}
				onDiscardAndConfirmJoin={() => void join(true, { discardUnsynced: true })}
				onDiscardAndLeave={() => void leaveHousehold({ discardUnsynced: true })}
				onCancelUnsyncedExit={cancelUnsyncedExit}
				onOpenLeave={() => {
					if (householdBusy) return;
					confirmingInviteId = '';
					pendingUnsyncedExit = null;
					joinDiscardConfirmed = false;
					pendingJoinTarget = null;
					parentModal = 'household';
					error = '';
					openModal('leave');
				}}
				onCancelSubdialog={() => {
					if (modal === 'confirmJoin' ? householdBusy : busy || householdBusy) return;
					confirmingInviteId = '';
					pendingUnsyncedExit = null;
					if (modal === 'confirmJoin') {
						joinDiscardConfirmed = false;
						pendingJoinTarget = null;
					}
					error = '';
					closeDialog();
				}}
				onCancelRemoveMember={() => {
					if (householdBusy) return;
					closeDialog();
				}}
				onConfirmRemoveMember={confirmRemoveMember}
				onLeaveHousehold={leaveHousehold}
				onExportKitchen={() => {
					if ((modal === 'leave' && busy) || householdBusy) return;
					void exportKitchen();
				}}
			/>
		{:else if modal === 'signOut'}
			<h2>Sign out of your kitchen?</h2>
			{#if user && (!managedAuth || providerLogoutUrl)}
				<p class="muted">
					Pending kitchen changes will sync before your session ends on this device.
				</p>
				{#if error}<p class="error" role="alert">{error}</p>{/if}
				<div class="dialog-actions">
					<button class="secondary" onclick={closeDialog} disabled={syncing}>
						Stay signed in
					</button><button class="primary danger-action" onclick={logout} disabled={syncing}>
						<LogOut size={16} /> Sign out
					</button>
				</div>
			{:else if user && managedAuth}
				<p class="muted">Sign-out is managed by your organization's access proxy.</p>
				<div class="dialog-actions">
					<button class="secondary" onclick={closeDialog}>Close</button>
				</div>
			{:else}
				<p class="muted">You are already signed out on this device.</p>
				<div class="dialog-actions">
					<button class="secondary" onclick={closeDialog}>Close</button>
				</div>
			{/if}
		{:else if modal === 'export'}
			{const hasPendingChanges = $derived(hasPendingExportData())}
			<h2>
				{pendingExport === 'shopping'
					? 'Export shopping list?'
					: pendingExport === 'pending'
						? 'Export pending changes?'
						: 'Export kitchen data?'}
			</h2>
			<p class="muted">
				{#if pendingExport === 'shopping'}
					{#if visibleShopping.length}
						Download your current shopping list ({visibleShopping.length} item{visibleShopping.length ===
						1
							? ''
							: 's'}) as plain text (<code>flavorithm-shopping.txt</code>).
					{:else}
						There are no shopping items to export right now.
					{/if}
				{:else if pendingExport === 'pending'}
					{hasPendingChanges
						? 'Download a JSON backup including your unsynced local kitchen changes (flavorithm-kitchen.json).'
						: 'There are no unsynced pending changes to export right now.'}
				{:else}
					Download a JSON backup of your account, recipes, pantry, meal plan, and shopping list (<code>
						flavorithm-kitchen.json
					</code>).
				{/if}
			</p>
			<div class="dialog-actions">
				<button class="secondary" onclick={closeDialog}>Cancel</button><button
					class="primary"
					disabled={exporting ||
						(pendingExport === 'pending' && !hasPendingChanges) ||
						(pendingExport === 'shopping' && !visibleShopping.length)}
					onclick={confirmPendingExport}
				>
					<Download size={16} />
					{pendingExport === 'shopping'
						? 'Export shopping list'
						: pendingExport === 'pending'
							? 'Export pending changes'
							: 'Export kitchen data'}
				</button>
			</div>
		{:else if modal === 'deleteRecipe'}<span class="dialog-spark">✳</span>
			<h2>{recipeToDelete?.saved ? 'Delete saved recipe?' : 'Delete recipe?'}</h2>
			<p class="muted">
				{recipeToDelete?.title} will be removed from {recipeToDelete?.saved
					? 'your collection'
					: 'your kitchen'}. This also removes {kitchen.meals.filter(
					(meal) => meal.recipeId === recipeToDelete?.id
				).length} planned or cooked meal entries and your personal rating.
			</p>
			<div class="dialog-actions">
				<button class="secondary" onclick={closeDialog}>Keep recipe</button>
				<button class="primary danger-action" onclick={confirmDeleteRecipe}>Delete recipe</button>
			</div>
		{:else if modal === 'deleteBatchRecipes'}<span class="dialog-spark">✳</span>
			<h2>
				Delete {batchDeleteRecipes.length} saved
				{batchDeleteRecipes.length === 1 ? 'recipe' : 'recipes'}?
			</h2>
			<p class="muted">
				{batchDeleteRecipes.length === 1
					? `${batchDeleteRecipes[0]?.title} will be removed from your collection.`
					: `${batchDeleteRecipes.length} saved recipes will be removed from your collection.`}
				This also removes {batchDeleteImpactedMealCount} planned or cooked meal
				{batchDeleteImpactedMealCount === 1 ? 'entry' : 'entries'} and your personal
				{batchDeleteRecipes.length === 1 ? 'rating' : 'ratings'}. This action cannot be undone.
			</p>
			{#if batchDeleteRecipes.length > 0}<ul
					class="batch-delete-list"
					aria-label="Recipes to delete"
				>
					{#each batchDeleteRecipes.slice(0, 5) as target (target.id)}<li>{target.title}</li>{/each}
					{#if batchDeleteRecipes.length > 5}<li class="batch-delete-more">
							+{batchDeleteRecipes.length - 5} more
							{batchDeleteRecipes.length - 5 === 1 ? 'recipe' : 'recipes'}
						</li>{/if}
				</ul>{/if}
			{#if batchDeleteHiddenCount > 0}<p class="batch-delete-hidden-warning" role="status">
					Includes {batchDeleteHiddenCount}
					{batchDeleteHiddenCount === 1 ? 'recipe' : 'recipes'} hidden by active filters. Permanent deletion
					cannot be undone.
				</p>{/if}
			<div class="dialog-actions">
				<button class="secondary" onclick={closeDialog}>
					Keep {batchDeleteRecipes.length === 1 ? 'recipe' : 'recipes'}
				</button>
				<button class="primary danger-action" onclick={confirmDeleteBatchRecipes}>
					Delete {batchDeleteRecipes.length}
					{batchDeleteRecipes.length === 1 ? 'recipe' : 'recipes'}
				</button>
			</div>
		{:else if modal === 'editMeal'}
			{const editingMeal = $derived(kitchen.meals.find((meal) => meal.id === editingMealId))}
			{const isNoteMeal = $derived(
				Boolean(editingMeal && !editingMeal.recipeId && !editingMealRecipeId)
			)}
			{const editMealRecipes = $derived(
				isNoteMeal
					? []
					: visiblePlannerRecipes(kitchen.recipes, editingMeal?.recipeId || editingMealRecipeId)
			)}
			{const selectedEditRecipe = $derived(
				isNoteMeal ? undefined : recipesById.get(editingMealRecipeId || editingMeal?.recipeId || '')
			)}
			{const editMealConflict = $derived(
				selectedEditRecipe ? evaluateRecipeConflicts(selectedEditRecipe, kitchen.preferences) : null
			)}
			{const editMealMinDate = $derived(
				minPlannerMealDate(dateKey(new Date()), editingMealOriginalDate || editingMeal?.date)
			)}
			<h2>{isNoteMeal ? 'Edit planned note' : 'Edit planned meal'}</h2>
			<form novalidate bind:this={dialogFormEl} onsubmit={saveMealChanges}>
				{#if isNoteMeal}
					<FormField
						id="edit-meal-note"
						label="Note"
						help={`Enter 1 to ${MAX_MEAL_NOTE_LENGTH} characters, such as Thai takeout or Dinner at Sam’s.`}
						error={mealNoteError}
						alert
					>
						{#snippet children(field)}
							<input
								type="text"
								maxlength={MAX_MEAL_NOTE_LENGTH}
								bind:value={mealNote}
								{...field}
							/>
						{/snippet}
					</FormField>
				{:else}
					<FormField id="edit-meal-recipe" label="Recipe">
						{#snippet children(field)}
							<select bind:value={editingMealRecipeId} {...field}>
								{#each editMealRecipes as recipe (recipe.id)}
									<option value={recipe.id}>{recipe.title}</option>
								{/each}
							</select>
						{/snippet}
					</FormField>
					{#if editMealConflict?.hasConflict}<p class="picker-conflict-warning">
							<span class="conflict-pill">{editMealConflict.badge}</span>
							{editMealConflict.summary} · Check labels
						</p>{/if}
				{/if}
				{@render mealPlanFields('edit-meal', editMealMinDate, isNoteMeal)}
				<div class="dialog-actions">
					<button type="button" class="secondary" onclick={closeDialog}>Cancel</button><button
						type="submit"
						class="primary"
					>
						{isNoteMeal ? 'Save note' : 'Save meal'}
					</button>
				</div>
			</form>
		{:else if modal === 'cookMeal'}
			{const cookingMeal = $derived(
				cookingMealId ? kitchen.meals.find((meal) => meal.id === cookingMealId) : undefined
			)}
			{const targetRecipeId = $derived(cookingMeal?.recipeId ?? cookingRecipeId)}
			{const cookingRecipe = $derived(targetRecipeId ? recipesById.get(targetRecipeId) : undefined)}
			{const displayCookServings = $derived(
				typeof cookingServings === 'number' && isValidServings(cookingServings)
					? cookingServings
					: (cookingMeal?.servings ?? cookingRecipe?.servings ?? 1)
			)}
			{const cookTodayKey = $derived(dateKey(currentCalendarNow()))}
			{const cookScheduledContext = $derived(
				cookingMeal
					? formatScheduledMealContext(
							cookingMeal.date,
							cookingMeal.slot,
							displayCookServings,
							cookTodayKey
						)
					: (plannedCookMealId || completeTodaysPlan) && plannedCookMealDate
						? formatScheduledMealContext(
								plannedCookMealDate,
								plannedCookMealSlot,
								displayCookServings,
								cookTodayKey
							)
						: ''
			)}
			{const plannedCookMeal = $derived(
				!cookingMeal && plannedCookMealId
					? kitchen.meals.find((meal) => meal.id === plannedCookMealId)
					: undefined
			)}
			{const cookScheduledNote = $derived(
				cookingMeal
					? (cookingMeal.note?.trim() ?? '')
					: completeTodaysPlan
						? plannedCookMeal
							? (plannedCookMeal.note?.trim() ?? '')
							: plannedCookMealNote.trim()
						: ''
			)}
			{const plannedCookOptionLabel = $derived(
				formatPlannedCookOptionLabel(plannedCookMealSlot, plannedCookMealDate, cookTodayKey)
			)}
			<h2>Mark meal cooked</h2>
			<p class="muted">{cookingRecipe?.title}</p>
			{#if cookScheduledContext}<p class="muted cook-scheduled-context">
					{cookScheduledContext}
				</p>{/if}
			{#if cookScheduledContext && cookScheduledNote}<p class="cook-scheduled-note">
					{cookScheduledNote}
				</p>{/if}
			<form novalidate bind:this={dialogFormEl} onsubmit={markMealCooked}>
				<FormField
					id="cook-servings"
					label="Servings cooked"
					help={`Enter a whole number from 1 to ${MAX_SERVINGS.toLocaleString('en-US')} servings.`}
					error={cookingServingsError}
					alert
				>
					{#snippet children(field)}
						<input
							type="number"
							min="1"
							max={MAX_SERVINGS}
							step="1"
							bind:value={cookingServings}
							{...field}
						/>
					{/snippet}
				</FormField>
				{#if !cookingMeal && (plannedCookMealId || completeTodaysPlan)}<label
						class="cook-option"
						for="cook-todays-plan"
					>
						<input
							id="cook-todays-plan"
							type="checkbox"
							aria-describedby={describeBy(
								'cook-todays-plan-help',
								cookPlanError && 'cook-todays-plan-error'
							)}
							aria-invalid={cookPlanError ? 'true' : 'false'}
							bind:checked={() => completeTodaysPlan, setCompleteTodaysPlan}
						/><span>
							<b>{plannedCookOptionLabel}</b><small id="cook-todays-plan-help">
								Marks your scheduled meal cooked instead of adding a duplicate history entry.
							</small>
						</span>
					</label>{#if cookPlanError}<p
							class="error cook-option-error"
							id="cook-todays-plan-error"
							role="alert"
						>
							{cookPlanError}
						</p>{/if}{/if}
				<label class="cook-option" for="cook-deduct">
					<input
						id="cook-deduct"
						type="checkbox"
						aria-describedby="cook-deduct-help"
						aria-invalid="false"
						bind:checked={deductPantry}
					/><span>
						<b>Deduct ingredients from pantry</b><small id="cook-deduct-help">
							Uses {displayCookServings} cooked {displayCookServings === 1 ? 'serving' : 'servings'} and
							available matching stock.
						</small>
					</span>
				</label>
				<FormField
					id="cook-leftovers"
					label="Leftover servings"
					help={`Enter a whole number from 0 to ${effectiveCookMaxServings.toLocaleString('en-US')} servings. Enter 0 if there are no leftovers.`}
					error={leftoverError}
					alert
				>
					{#snippet children(field)}
						<input
							type="number"
							min="0"
							max={effectiveCookMaxServings}
							step="1"
							bind:value={leftoverServings}
							{...field}
						/>
					{/snippet}
				</FormField>
				<div class="dialog-actions">
					<button type="button" class="secondary" onclick={closeDialog}>Cancel</button><button
						type="submit"
						class="primary"
					>
						<Check size={17} /> Mark cooked
					</button>
				</div>
			</form>
		{:else if modal === 'plan'}
			{const planMinDate = $derived(minPlannerMealDate(dateKey(new Date())))}
			{const planConflict = $derived(
				!planningNote && plannedRecipe
					? evaluateRecipeConflicts(plannedRecipe, kitchen.preferences)
					: null
			)}
			<h2>{planningNote ? 'Schedule a note' : 'Schedule a recipe'}</h2>
			{#if !planningNote}<p class="muted">
					{plannedRecipe?.title ?? 'This recipe is no longer available.'}
				</p>{/if}
			<form novalidate bind:this={dialogFormEl} onsubmit={addMeal}>
				{#if planningNote}
					<FormField
						id="plan-note"
						label="Note"
						help={`Enter 1 to ${MAX_MEAL_NOTE_LENGTH} characters, such as Thai takeout or Dinner at Sam’s.`}
						error={mealNoteError}
						alert
					>
						{#snippet children(field)}
							<input
								type="text"
								maxlength={MAX_MEAL_NOTE_LENGTH}
								bind:value={mealNote}
								{...field}
							/>
						{/snippet}
					</FormField>
				{:else if planConflict?.hasConflict}<p class="picker-conflict-warning">
						<span class="conflict-pill">{planConflict.badge}</span>
						{planConflict.summary} · Check labels
					</p>{/if}
				{@render mealPlanFields('plan', planMinDate, planningNote)}
				<button type="submit" class="primary full">
					<CalendarDays size={17} /> Put it on the calendar
				</button>
			</form>
		{:else if modal === 'pickRecipe'}
			{const trimmedPickerNote = $derived(pickerQuery.trim())}
			{const pickerSavedMenus = $derived(kitchen.menus ?? [])}
			{const pickerMenuStartDate = $derived(mealDate || resolveDefaultPlannerDate())}
			<h2>Choose a recipe</h2>
			{#if pickerSavedMenus.length > 0}
				<TabList
					class="picker-mode-tabs"
					label="Planner picker mode"
					value={pickerTab}
					tabs={[
						{
							value: 'recipes',
							label: 'Recipes',
							id: 'picker-tab-recipes',
							controls: 'picker-panel-recipes'
						},
						{
							value: 'menus',
							label: `Saved menus (${pickerSavedMenus.length})`,
							id: 'picker-tab-menus',
							controls: 'picker-panel-menus'
						}
					]}
					onSelect={(next) => {
						pickerTab = next as 'recipes' | 'menus';
						menuApplyError = '';
					}}
				/>
			{/if}
			{#if pickerTab === 'menus' && pickerSavedMenus.length > 0}
				<div
					class="picker-menus-panel"
					id="picker-panel-menus"
					role="tabpanel"
					aria-labelledby="picker-tab-menus"
				>
					<div class="picker-menus-header">
						<p class="muted">
							Insert a saved menu starting on <b>{formatPlannedMealDate(pickerMenuStartDate)}</b>.
						</p>
						<SegmentedRadioGroup
							class="menus-segmented"
							label="Apply menu mode"
							options={MENU_APPLY_MODE_OPTIONS}
							value={menuApplyMode}
							onChange={(next) => {
								menuApplyMode = next as MenuApplyConflictMode;
								menuApplyError = '';
							}}
						/>
					</div>
					{#if menuApplyError}
						<p class="error" role="alert">{menuApplyError}</p>
					{/if}
					<div class="picker-menus-list">
						{#each pickerSavedMenus as menu (menu.id)}
							<button
								type="button"
								class="picker-menu-item"
								onclick={() =>
									applySavedMenu(menu, {
										startDate: pickerMenuStartDate,
										closePicker: true
									})}
							>
								<span>
									<b>{menu.name}</b><small>
										{menu.items.length}
										{menu.items.length === 1 ? 'meal' : 'meals'} ·
										{menu.days}
										{menu.days === 1 ? 'day' : 'days'} · Starts {formatPlannedMealDate(
											pickerMenuStartDate
										)}
									</small>
								</span><Plus size={17} aria-hidden="true" />
							</button>
						{/each}
					</div>
				</div>
			{:else}
				{#snippet pickerRecipesContent()}
					{#if pickingForSlot && mealDate && isMealSlot(mealSlot)}
						<p class="muted picker-slot-subtitle">{formatPickerSlotSubtitle(mealSlot, mealDate)}</p>
						<div class="picker-servings-bar" role="group" aria-label="Servings for planned meals">
							<div class="picker-servings-main">
								<label class="picker-servings-label" for="picker-session-servings">
									Servings for planned meals
								</label>
								<div class="picker-servings-controls">
									<div class="servings-stepper">
										<button
											type="button"
											class="stepper-btn"
											aria-label="Decrease planned servings"
											disabled={!pickerServingsError &&
												sessionPickerServings !== null &&
												sessionPickerServings <= MIN_QUICK_PLANNER_SERVINGS}
											onclick={() => stepSessionPickerServings(-1)}
										>
											−
										</button>
										<input
											id="picker-session-servings"
											class="stepper-input"
											type="number"
											inputmode="numeric"
											min={MIN_QUICK_PLANNER_SERVINGS}
											max={MAX_QUICK_PLANNER_SERVINGS}
											step="1"
											placeholder="Auto"
											value={pickerServingsDraft}
											aria-invalid={pickerServingsError ? 'true' : undefined}
											aria-describedby={pickerServingsError
												? 'picker-session-servings-error'
												: 'picker-session-servings-hint'}
											bind:this={pickerServingsInputEl}
											oninput={(e) => setSessionPickerServings(e.currentTarget.value)}
										/>
										<button
											type="button"
											class="stepper-btn"
											aria-label="Increase planned servings"
											disabled={!pickerServingsError &&
												sessionPickerServings !== null &&
												sessionPickerServings >= MAX_QUICK_PLANNER_SERVINGS}
											onclick={() => stepSessionPickerServings(1)}
										>
											+
										</button>
									</div>
									<button
										type="button"
										class="text-button picker-servings-reset"
										disabled={sessionPickerServings === null && !pickerServingsDraft}
										onclick={resetSessionPickerServings}
									>
										Use recipe default
									</button>
								</div>
							</div>
							{#if pickerServingsError}
								<p
									id="picker-session-servings-error"
									class="error picker-servings-feedback"
									role="alert"
								>
									{pickerServingsError}
								</p>
							{:else}
								<span id="picker-session-servings-hint" class="visually-hidden">
									{sessionPickerServings === null
										? 'Using each recipe default yield.'
										: `Remembering ${sessionPickerServings} ${sessionPickerServings === 1 ? 'serving' : 'servings'} across slot picks in this session.`}
								</span>
							{/if}
						</div>
					{/if}
					<form
						class="picker-note-form"
						novalidate
						bind:this={dialogFormEl}
						onsubmit={addPickerNote}
					>
						<FormField
							id="picker-query"
							label="Search recipes or add a note"
							help="Filter saved recipes or schedule a quick note such as Thai takeout."
							error={pickerNoteError}
							alert
						>
							{#snippet children(field)}
								<input
									type="text"
									maxlength={MAX_MEAL_NOTE_LENGTH}
									placeholder="Search recipes or type a note…"
									bind:value={pickerQuery}
									{...field}
								/>
							{/snippet}
						</FormField>
						{#if trimmedPickerNote}<button type="submit" class="picker-note-action">
								<span>
									<b>
										{pickingForSlot
											? `Add note “${trimmedPickerNote}”`
											: `Schedule note “${trimmedPickerNote}”`}
									</b><small>
										{pickingForSlot
											? `${mealSlot} · ${mealDate} · No shopping items`
											: 'Choose date and meal slot · No shopping items'}
									</small>
								</span><Plus size={17} />
							</button>{/if}
					</form>
					{#if rankedPickerRecipes.length}<button
							type="button"
							class="secondary picker-random-action"
							onclick={pickRandomPlannerRecipe}
						>
							<Shuffle size={16} aria-hidden="true" />
							Pick random recipe
						</button>
						<div class="pick-list">
							{#each rankedPickerRecipes as recipe (recipe.id)}{const conflict = $derived(
									recipeConflictReports.get(recipe.id)
								)}<button
									type="button"
									{@attach fromAction(recipeCover, () => recipe)}
									onclick={() => choosePickedRecipe(recipe)}
								>
									<img
										src={recipe.image || recipePlaceholder(recipe)}
										alt=""
										width="75"
										height="60"
										loading="lazy"
										decoding="async"
									/><span>
										<b>{recipe.title}</b><small>
											{formatCompactRecipeTime(recipe)} · {recipe.cuisine}{pickingForSlot
												? ` · Recipe yields ${recipe.servings}`
												: ''} · {formatRecipeCookMeta(
												recipeCookHistory.get(recipe.id),
												currentCalendarNow()
											)}
										</small>{#if conflict?.hasConflict}<small class="picker-conflict-warning">
												<span class="conflict-pill">{conflict.badge}</span>
												{conflict.summary} · Check labels
											</small>{/if}
									</span><Plus size={17} />
								</button>{/each}
						</div>{:else if trimmedPickerNote}<p class="picker-empty-hint">
							No matching recipes. Press Enter or select the note button above to schedule “{trimmedPickerNote}”.
						</p>{/if}
				{/snippet}
				{#if pickerSavedMenus.length > 0}
					<div id="picker-panel-recipes" role="tabpanel" aria-labelledby="picker-tab-recipes">
						{@render pickerRecipesContent()}
					</div>
				{:else}
					{@render pickerRecipesContent()}
				{/if}
			{/if}
		{:else if modal === 'taste'}<span class="dialog-spark">✷</span>
			<h2>Recipe preferences</h2>
			<p class="muted">
				Rate recipes after cooking. Your favorite cuisines, cooking times, dietary style, and
				avoided ingredients guide ranking and your next AI recipe.
			</p>
			<div class="taste-summary">
				<div class="taste-saved-preferences">
					{formatSavedPreferencesSummary(kitchen.preferences)}
				</div>
				<div>{String(preferenceSummary(kitchen.recipes))}</div>
			</div>
			<button class="primary full" type="button" onclick={openOnboarding}>
				{ACTION_LABELS.editRecipePreferences}
				<ArrowRight size={17} aria-hidden="true" />
			</button>
		{:else if modal === 'search'}<span class="dialog-spark">✳</span>
			<h2>Find recipes online</h2>
			<p class="muted">Search real recipes across the web, with links to the original creators.</p>
			<form
				novalidate
				bind:this={dialogFormEl}
				onsubmit={internetSearch}
				oninput={clearDialogError}
			>
				{#if !capabilities.recipeSearch}<p class="field-help" id="search-unavailable-help">
						Web search is unavailable. Ask the server operator to enable online recipe search.
					</p>{:else if !user}<p class="field-help" id="search-guest-help">
						{managedAuth
							? 'Sign in through your organization to search recipes online. Your query will run after you sign in.'
							: 'Sign in or create an account to search recipes online. Your query will run after you sign in.'}
					</p>{/if}
				<FormField
					id="search-query"
					label="What are you craving?"
					help="Search by dish, ingredient, or cuisine, or leave blank for seasonal ideas."
					helpIds={[
						!capabilities.recipeSearch
							? 'search-unavailable-help'
							: !user
								? 'search-guest-help'
								: undefined
					]}
					errorId={error ? 'search-form-error' : undefined}
					invalid={Boolean(error)}
				>
					{#snippet children(field)}
						<input
							bind:value={searchQuery}
							maxlength="2000"
							oninput={clearDialogError}
							placeholder="Lemony weeknight pasta…"
							{...field}
						/>
					{/snippet}
				</FormField>
				<div class="dialog-submit-actions">
					{#if searchBusy}<button
							class="secondary cancel-workflow-button"
							type="button"
							{@attach fromAction(focusHandoff, () => ({
								within: '.dialog-submit-actions',
								target: 'button[type="submit"]'
							}))}
							onclick={cancelSearch}
						>
							Cancel
						</button>{:else if searchQuery || searchResults.length > 0}<button
							class="secondary"
							type="button"
							{@attach fromAction(focusHandoff, () => ({ target: '#search-query' }))}
							onclick={clearSearchDialog}
						>
							Clear
						</button>{/if}
					<button
						type="submit"
						class="primary full"
						disabled={!capabilities.recipeSearch}
						aria-busy={searchBusy}
						{@attach fromAction(busyAction, () => searchBusy)}
					>
						<Search size={17} aria-hidden="true" />{searchBusy
							? 'Looking for something good…'
							: 'Search recipes'}
					</button>
				</div>
				{#if error}<p class="error" id="search-form-error" role="alert">{error}</p>{/if}
			</form>
			<button
				type="button"
				class="secondary full"
				onpointerenter={() => warmModal('recipeImport')}
				onfocusin={() => warmModal('recipeImport')}
				onclick={() => openImport(undefined, { fromSearch: searchResults.length > 0 })}
			>
				<Plus size={17} aria-hidden="true" />Import text, a link, or a photo
			</button>
			<div class="web-results">
				{#each searchResults as result, i}{const savedMatch = $derived(searchResultMatches[i])}
					<div class="web-result">
						<a href={result.url} target="_blank" rel="noreferrer">
							<b>{result.title}<ArrowUpRight size={17} aria-hidden="true" /></b>
							<p>{result.description}</p>
						</a>{#if savedMatch}<button
								type="button"
								class="secondary"
								aria-label={searchResultLabels[i]}
								{@attach fromAction(busyAction, () => searchBusy)}
								onpointerenter={() => warmModal('recipeDetail')}
								onfocusin={() => warmModal('recipeDetail')}
								onclick={() => {
									if (!searchBusy) openSavedRecipe(savedMatch.recipe.id, { returnToSearch: true });
								}}
							>
								<Bookmark size={16} aria-hidden="true" /> Open saved
							</button>{:else}<button
								type="button"
								class="secondary"
								aria-label={searchResultLabels[i]}
								{@attach fromAction(busyAction, () => searchBusy)}
								onpointerenter={() => warmModal('recipeImport')}
								onfocusin={() => warmModal('recipeImport')}
								onclick={() => {
									if (!searchBusy) importRecipe(result.url);
								}}
							>
								<Plus size={16} aria-hidden="true" /> Import recipe
							</button>{/if}
					</div>{/each}
				{#if hasSearchedOnline && !searchBusy && !error && !searchResults.length}
					<p class="field-help">
						No online recipes found. Try another search or import a link directly.
					</p>
				{/if}
			</div>
		{/if}
		<StatusRegion
			modal
			open={Boolean(modal)}
			muted={modal === 'settings' &&
				Boolean(backupImportNotice && $statusStore.toast?.id === backupImportToastId)}
			owner={statusOwner}
		/>
	</ModalDialog>{/if}

<style>
	.cooking-resume-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 8px 12px;
		margin: 0 0 12px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-left: 3px solid var(--green);
		font-size: 13px;
	}
	.cooking-resume-copy {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
		flex: 1 1 160px;
	}
	.cooking-resume-title {
		display: block;
		min-width: 0;
		overflow-wrap: anywhere;
		color: var(--ink);
		font-size: 13px;
		line-height: 1.3;
	}
	.cooking-resume-meta {
		display: block;
		min-width: 0;
		overflow-wrap: anywhere;
		color: var(--muted);
		font-size: 12px;
		line-height: 1.3;
	}
	.cooking-resume-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		flex-shrink: 0;
		max-width: 100%;
	}
	.cooking-resume-button,
	.cooking-dismiss-button {
		min-width: 44px;
		min-height: 44px;
		padding: 0 12px;
		font-size: 13px;
		white-space: nowrap;
	}
	.cooking-dismiss-button {
		background: var(--surface);
	}
	.scan-status {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 12px 14px;
		margin: 14px 0 16px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-left: 3px solid var(--green);
		font-size: 14px;
	}
	.scan-status > span {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
		font-weight: 500;
	}
	.scan-status > span span,
	.scan-status b {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.scan-status-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.scan-status button {
		min-width: 46px;
		min-height: 46px;
		padding: 10px 16px;
	}
	.scan-status button.secondary {
		background: var(--surface);
	}
	.scan-status :global(.scan-spin) {
		animation: gentle-turn 1.4s linear infinite;
	}
	@media (prefers-reduced-motion: reduce) {
		.scan-status :global(.scan-spin) {
			animation: none;
		}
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
	.discover-scope-note {
		padding: 10px 14px;
		margin: 0 0 18px;
		background: var(--wash);
		border: 1px solid var(--line);
		color: var(--ink);
		font-size: 13px;
		line-height: 1.5;
	}
	.discover-pantry-lead {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px;
		min-width: 0;
	}
	.discover-pantry-priority {
		font-size: 13.5px;
		color: var(--ink);
	}
	.pantry-readiness-group {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: stretch;
	}
	.pantry-readiness-button {
		min-height: 44px;
		min-width: 44px;
		padding: 8px 14px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		font-size: 13.5px;
		font-weight: 500;
		line-height: 1.2;
		white-space: nowrap;
		transition:
			background-color 140ms ease,
			color 140ms ease,
			border-color 140ms ease;
	}
	.pantry-readiness-button + .pantry-readiness-button {
		margin-left: -1px;
	}
	.pantry-readiness-button:hover:not(.active) {
		background: var(--chip-active-bg);
	}
	.pantry-readiness-button.active {
		position: relative;
		z-index: 1;
		background: var(--green);
		border-color: var(--green);
		color: var(--on-green);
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
	.calendar-meal-actions {
		min-height: 34px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 2px;
		padding: 2px 6px 0;
	}
	.calendar-meal-actions .text-button {
		min-height: 32px;
		padding: 3px 2px;
		font-size: 12px;
	}
	.calendar-meal-actions .calendar-reopen {
		margin-left: auto;
	}
	.calendar-meal-actions .remove-meal {
		position: static;
		min-width: 30px;
		min-height: 30px;
		display: grid;
		place-items: center;
	}
	.cooked-badge {
		color: var(--green);
		font-size: 12px;
		font-weight: 600;
	}
	.cooked-history {
		margin: 38px 0 12px;
	}
	.cooked-history .section-line {
		padding-bottom: 12px;
		border-bottom: 1px solid var(--line);
	}
	.cooked-history .section-line h2 {
		font-size: 20px;
	}
	.cooked-history-list {
		display: flex;
		flex-direction: column;
	}
	.cooked-history-row {
		display: grid;
		grid-template-columns: 54px minmax(0, 1fr) auto;
		align-items: center;
		gap: 12px;
		padding: 12px 0;
		border-bottom: 1px solid var(--line);
	}
	.cooked-history-row img {
		width: 54px;
		height: 48px;
		object-fit: cover;
	}
	.cooked-history-open {
		border: 0;
		background: transparent;
		padding: 0;
		color: inherit;
		text-align: left;
		align-items: flex-start;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.cooked-history-row b {
		font-weight: 600;
	}
	.cooked-history-row span,
	.history-empty {
		color: var(--muted);
		font-size: 14px;
	}
	.cooked-history-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 8px;
	}
	.cooked-history-actions button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 44px;
	}
	.cooked-history-actions .history-remove {
		color: var(--muted);
	}
	.cooked-history-actions .history-remove:hover,
	.cooked-history-actions .history-remove:focus-visible {
		color: var(--ink);
	}
	.history-empty {
		margin-top: 12px;
	}
	.history-more {
		margin-top: 16px;
		min-height: 44px;
	}
	.cook-scheduled-context {
		margin: -10px 0 18px;
		font-size: 13px;
	}
	.cook-scheduled-context:has(+ .cook-scheduled-note) {
		margin-bottom: 6px;
	}
	.cook-scheduled-note {
		margin: 0 0 18px;
		font-size: 13px;
		line-height: 1.45;
		color: var(--ink);
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.cook-option {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		min-height: 44px;
		padding: 12px 14px;
		margin: 22px 0;
		border: 1px solid var(--control-border);
		background: var(--surface);
		cursor: pointer;
		font-size: 14px;
	}
	.cook-option input {
		width: 24px;
		height: 24px;
		flex: 0 0 24px;
		margin-top: 1px;
		accent-color: var(--ink);
	}
	.cook-option span {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.cook-option small {
		color: var(--muted);
		line-height: 1.5;
	}
	.cook-option-error {
		margin: -12px 0 22px;
	}
	@media (max-width: 650px) {
		.cooked-history-row {
			grid-template-columns: 46px minmax(0, 1fr);
			gap: 8px 10px;
		}
		.cooked-history-row img {
			width: 46px;
			height: 44px;
		}
		.cooked-history-actions {
			grid-column: 2;
			justify-content: flex-start;
		}
	}
	@media (pointer: coarse) {
		.calendar-meal-actions .text-button {
			min-width: 44px;
			min-height: 44px;
			padding: 6px 8px;
		}
		.calendar-meal-actions .remove-meal {
			width: 44px;
			min-width: 44px;
			height: 44px;
			min-height: 44px;
		}
		.cooked-history-actions button {
			min-width: 44px;
			min-height: 44px;
			padding: 6px 8px;
		}
	}
	.butler-launcher {
		position: fixed;
		top: 17px;
		right: 43px;
		bottom: auto;
		z-index: 35;
		min-width: 44px;
		min-height: 44px;
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 5px 11px 5px 5px;
		border: 1px solid var(--control-border);
		border-radius: 40px;
		color: var(--surface);
		background: var(--ink);
		box-shadow: 0 4px 20px #0002;
		font-size: 12px;
		font-weight: 650;
	}
	.butler-launcher:focus-visible {
		outline: 2px solid var(--focus-outer);
		outline-offset: 2px;
		box-shadow:
			0 0 0 2px var(--focus-inner),
			0 4px 20px #0002;
	}
	@media (forced-colors: active) {
		.butler-launcher:focus-visible {
			outline: 2px solid Highlight;
			outline-offset: 2px;
			box-shadow: none;
		}
	}
	.butler-fallback-panel {
		position: fixed;
		top: 86px;
		right: 43px;
		bottom: auto;
		z-index: 46;
		width: min(440px, calc(100vw - 86px));
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--line);
		border-radius: 18px;
		box-shadow: 0 18px 70px #0003;
	}
	.butler-fallback-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 10px 12px;
		border-bottom: 1px solid var(--line);
	}
	.butler-fallback-body {
		padding: 16px;
	}
	@media (max-width: 1200px) {
		.butler-launcher {
			right: 28px;
		}
		.butler-fallback-panel {
			right: 28px;
			width: min(440px, calc(100vw - 56px));
		}
	}
	@media (max-width: 900px) {
		.butler-launcher {
			top: 10px;
			right: 28px;
		}
		.butler-fallback-panel {
			top: 73px;
		}
	}
	@media (max-width: 650px) {
		.butler-launcher {
			top: 9px;
			right: max(8px, env(safe-area-inset-right));
			gap: 4px;
			padding: 5px 8px 5px 5px;
		}
		.butler-launcher :global(.basil-avatar) {
			max-width: 28px;
			max-height: 28px;
		}
		.butler-fallback-panel {
			top: auto;
			left: 0;
			right: 0;
			bottom: env(safe-area-inset-bottom);
			width: 100%;
			max-width: 100%;
			border-radius: 16px 16px 0 0;
		}
	}
	@media (max-height: 500px) and (orientation: landscape) {
		.butler-launcher {
			top: 5px;
			right: max(16px, env(safe-area-inset-right));
		}
		.butler-fallback-panel {
			top: 60px;
			right: max(16px, env(safe-area-inset-right));
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.butler-launcher :global(.spin) {
			animation: none;
		}
	}
	.staged-scan-section {
		margin: 18px 0 8px;
		padding: 14px;
		background: var(--wash);
		border: 1px solid var(--line);
	}
	.staged-scan-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 10px;
	}
	.staged-scan-header h3 {
		margin: 0;
		font-size: 14px;
		font-weight: 600;
	}
	.staged-scan-columns {
		display: grid;
		grid-template-columns: minmax(0, 1.5fr) 66px 76px minmax(0, 1fr) minmax(134px, 1.1fr) 44px;
		gap: 8px;
		margin-bottom: 4px;
		font-size: 11px;
		font-weight: 600;
		color: var(--muted);
		letter-spacing: 0.02em;
	}
	.staged-scan-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.staged-scan-row {
		display: grid;
		grid-template-columns: minmax(0, 1.5fr) 66px 76px minmax(0, 1fr) minmax(134px, 1.1fr) 44px;
		align-items: center;
		gap: 8px;
	}
	.staged-scan-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
	}
	.staged-scan-field-label {
		display: none;
		font-size: 11px;
		font-weight: 600;
		color: var(--muted);
		letter-spacing: 0.02em;
	}
	.staged-scan-row input {
		width: 100%;
		min-width: 0;
		padding: 8px 10px;
		background: var(--paper);
		border: 1px solid var(--line);
		font-size: 14px;
	}
	.staged-scan-qty {
		text-align: right;
	}
	.staged-scan-row .field-error {
		grid-column: 1 / -1;
		margin: 0;
	}
	@media (max-width: 650px) {
		.staged-scan-columns {
			display: none;
		}
		.staged-scan-field-label {
			display: block;
		}
		.staged-scan-row {
			grid-template-columns: 72px 76px minmax(0, 1fr) 44px;
			align-items: end;
		}
		.staged-scan-field-name {
			grid-column: 1 / -1;
		}
		.staged-scan-field-category {
			grid-column: 3 / -1;
			min-width: 0;
		}
		.staged-scan-field-expires {
			grid-column: 1 / -2;
		}
	}
	@media (pointer: coarse) {
		.staged-scan-row input {
			min-height: 44px;
			font-size: 16px;
		}
	}
	.card-conflict-warning {
		margin-top: 8px;
		padding: 7px 9px;
		background: var(--danger-surface);
		border-left: 2px solid var(--danger-ink);
		color: var(--danger-ink);
		font-size: 13px;
		line-height: 1.5;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.conflict-pill {
		padding: 1px 6px;
		background: var(--danger-fill);
		color: var(--on-danger-fill);
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.5px;
		text-transform: uppercase;
	}
	.picker-conflict-warning {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		margin: 4px 0 12px;
		color: var(--danger-ink);
		font-size: 12px;
		line-height: 1.45;
	}
	.pick-list small.picker-conflict-warning {
		display: inline-flex;
		margin: 6px 0 0;
	}
	.staged-scan {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
		min-width: 0;
		margin: 12px 0;
		padding: 10px 12px;
		background: var(--wash);
		border: 1px solid var(--line);
		font-size: 14px;
	}
	.staged-scan-preview {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.staged-scan-preview img {
		object-fit: cover;
	}
	.staged-scan-preview span,
	.staged-scan b {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.staged-scan-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		min-width: 0;
	}
	.dialog-submit-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		margin-top: 14px;
	}
	.dialog-submit-actions > .primary.full {
		flex: 1 1 200px;
		width: auto;
		min-height: 44px;
		margin-top: 0;
	}
	.cancel-workflow-button {
		min-width: 44px;
		min-height: 44px;
		flex: 0 0 auto;
	}
	@media (max-width: 650px) {
		.cancel-workflow-button {
			flex: 1 1 100%;
		}
	}
	.generate-return {
		min-width: 44px;
		min-height: 44px;
		margin-top: 8px;
	}
	.generate-review-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 12px;
		margin-bottom: 14px;
	}
	.generate-review-header h2 {
		margin-bottom: 4px;
	}
	.generate-review-header p {
		margin: 0;
	}
	.generate-discard {
		min-width: 44px;
		min-height: 44px;
	}
	.generated-candidates {
		display: grid;
		gap: 14px;
		margin-bottom: 14px;
	}
	.generated-candidate {
		padding: 16px;
		background: var(--wash);
		border: 1px solid var(--control-border);
		display: grid;
		gap: 10px;
	}
	.generated-candidate.unselected {
		background: var(--paper);
		border: 1px dashed var(--control-border);
	}
	.generated-candidate-top {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 12px;
	}
	.generated-candidate-top > div {
		flex: 1 1 190px;
		min-width: 0;
	}
	.generated-candidate-top h3 {
		margin: 0 0 4px;
		font-size: 18px;
	}
	.generated-candidate-desc {
		margin: 0;
		font-size: 14px;
	}
	.generated-select-toggle {
		display: inline-flex;
		flex: 0 0 auto;
		width: fit-content;
		align-items: center;
		gap: 8px;
		min-width: 44px;
		min-height: 44px;
		padding: 8px 12px;
		background: var(--surface);
		border: 1px solid var(--control-border);
		color: var(--ink);
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
		white-space: nowrap;
	}
	.generated-candidate:not(.unselected) .generated-select-toggle {
		background: var(--chip-active-bg);
		border-color: var(--chip-active-border);
		color: var(--ink);
	}
	.generated-select-toggle input {
		width: 18px;
		height: 18px;
		margin: 0;
	}
	.generated-candidate-columns {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
		gap: 14px;
		padding-top: 8px;
		border-top: 1px solid var(--line);
	}
	.generated-candidate-columns h4 {
		margin: 0 0 6px;
		font-size: 14px;
	}
	.generated-ingredients,
	.generated-steps {
		margin: 0;
		padding-left: 18px;
		display: grid;
		gap: 4px;
		font-size: 14px;
		color: var(--ink);
	}
	.generated-ingredients {
		list-style: none;
		padding-left: 0;
	}
	.generated-ingredients li {
		display: flex;
		align-items: baseline;
		gap: 8px;
		padding: 2px 0;
	}
	.generated-ingredients li.conflict-ingredient {
		padding: 4px 8px;
		background: var(--danger-surface);
		border-left: 2px solid var(--danger-ink);
	}
	.generated-ingredients li.conflict-ingredient .generated-ingredient-qty,
	.generated-ingredients li.conflict-ingredient .generated-ingredient-note {
		color: var(--ink);
	}
	.generated-ingredient-qty {
		color: var(--muted);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.generated-ingredient-body {
		min-width: 0;
		flex: 1 1 auto;
	}
	.generated-ingredient-name {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		color: var(--ink);
	}
	.generated-ingredient-note {
		color: var(--muted);
		font-size: 13px;
	}
	.generated-section-subheading {
		margin: 10px 0 4px;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.4px;
		text-transform: uppercase;
		color: var(--muted);
	}
	.generated-candidate-columns h4 + .generated-section-subheading {
		margin-top: 2px;
	}
	.generated-nutrition-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px 10px;
		padding: 8px 10px;
		background: var(--surface);
		border: 1px solid var(--line);
		font-size: 13px;
		font-variant-numeric: tabular-nums;
	}
	.generated-nutrition-bar.is-zero {
		border-style: dashed;
	}
	.generated-nutrition-label {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.5px;
		text-transform: uppercase;
		color: var(--muted);
	}
	.generated-nutrition-values {
		color: var(--ink);
	}
	.generated-candidate .conflict-banner {
		padding: 12px 14px;
		margin: 0;
		background: var(--danger-surface);
		border-left: 3px solid var(--danger-ink);
		color: var(--danger-ink);
		font-size: 14px;
	}
	.generated-candidate .conflict-banner-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-bottom: 6px;
	}
	.generated-candidate .conflict-banner-badge {
		padding: 2px 7px;
		background: var(--danger-fill);
		color: var(--on-danger-fill);
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.6px;
		text-transform: uppercase;
	}
	.generated-candidate .conflict-banner p {
		margin: 0;
		font-size: 13px;
		line-height: 1.5;
	}
	.generated-candidate .ingredient-conflict-tag {
		padding: 1px 6px;
		background: var(--danger-fill);
		color: var(--on-danger-fill);
		font-size: 12px;
		font-weight: 600;
	}
	@media (forced-colors: active) {
		.generated-candidate .conflict-banner,
		.generated-candidate .conflict-banner-badge,
		.generated-candidate .ingredient-conflict-tag {
			border: 1px solid CanvasText;
		}
	}
	.backup-import-help {
		margin: 10px 0 0;
	}
	.backup-import-error {
		margin: 10px 0 0;
	}
	.backup-replace-confirm {
		margin: 12px 0 0;
	}
	.backup-replace-title {
		margin: 0;
		font-weight: 600;
	}
	.backup-replace-preview {
		display: grid;
		gap: 6px;
		margin: 6px 0 0;
	}
	.backup-replace-summary {
		margin: 0;
		font-size: 13px;
		color: var(--ink);
	}
	.backup-replace-detached {
		margin: 0;
		padding: 8px 10px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-left: 3px solid var(--accent);
		font-size: 13px;
		color: var(--ink);
	}
	.backup-replace-warning {
		margin: 6px 0 0;
		font-size: 13px;
		color: var(--muted);
	}
	.backup-status-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		margin-top: 12px;
		padding: 10px 14px;
		background: var(--wash);
		color: var(--ink);
		border: 1px solid var(--line);
		border-left: 3px solid var(--green);
		font-size: 14px;
	}
	.backup-status-copy {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		flex: 1 1 220px;
	}
	.backup-status-copy span {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	@media (forced-colors: active) {
		.card-conflict-warning,
		.conflict-pill,
		.generated-candidate {
			border: 1px solid CanvasText;
		}
		.generated-candidate.unselected {
			border-style: dashed;
		}
		.generated-candidate:not(.unselected) .generated-select-toggle {
			background: Highlight;
			color: HighlightText;
			border: 1px solid Highlight;
			forced-color-adjust: none;
		}
	}
	.picker-slot-subtitle {
		margin: -4px 0 12px;
		font-size: 13px;
		line-height: 1.45;
	}
	.picker-servings-bar {
		display: grid;
		gap: 6px;
		margin: 0 0 14px;
		padding: 10px 14px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-radius: 6px;
	}
	.picker-servings-main {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px 14px;
	}
	.picker-servings-label {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink);
	}
	.picker-servings-controls {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 10px;
	}
	.picker-servings-reset {
		min-width: 44px;
		min-height: 44px;
		padding-inline: 8px;
		font-size: 13px;
		white-space: nowrap;
	}
	.picker-servings-reset:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.picker-servings-feedback {
		margin: 0;
	}
	.servings-stepper {
		display: inline-flex;
		align-items: stretch;
		width: fit-content;
		background: var(--surface);
		border: 1px solid var(--control-border);
		border-radius: 6px;
		overflow: hidden;
	}
	.stepper-btn {
		min-width: 44px;
		min-height: 44px;
		padding: 0 10px;
		border: 0;
		background: transparent;
		color: var(--ink);
		font-size: 18px;
		font-weight: 600;
		line-height: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}
	.stepper-btn:hover:not(:disabled) {
		background: var(--wash);
	}
	.stepper-btn:disabled {
		color: var(--muted);
		opacity: 0.55;
		cursor: default;
	}
	.stepper-input {
		width: 58px;
		min-width: 44px;
		min-height: 44px;
		padding: 6px 4px;
		border: 0;
		border-inline: 1px solid var(--line);
		border-radius: 0;
		background: var(--surface);
		color: var(--ink);
		font-size: 16px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		text-align: center;
		appearance: textfield;
		-moz-appearance: textfield;
	}
	.stepper-input::-webkit-outer-spin-button,
	.stepper-input::-webkit-inner-spin-button {
		-webkit-appearance: none;
		margin: 0;
	}
	.week-servings-panel {
		display: grid;
		gap: 14px;
		padding: 18px 20px;
		margin: -8px 0 22px;
		border: 1px solid var(--line);
		background: var(--wash);
	}
	.week-servings-presets {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.week-servings-presets button {
		min-width: 44px;
		min-height: 44px;
		padding: 8px 14px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: var(--surface);
		border: 1px solid var(--control-border);
		border-radius: 999px;
		color: var(--ink);
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.week-servings-presets button.active {
		background: var(--chip-active-bg);
		border-color: var(--chip-active-border);
		color: var(--ink);
	}
	.week-servings-fields {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 14px 18px;
	}
	.week-servings-field {
		display: grid;
		gap: 6px;
	}
	.week-servings-label {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink);
	}
	.week-servings-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px;
	}
	.week-servings-actions .primary,
	.week-servings-actions .text-button {
		min-width: 44px;
		min-height: 44px;
	}
	.week-servings-summary {
		margin: 0;
		font-size: 13px;
		line-height: 1.45;
		color: var(--muted);
	}
	.week-servings-panel .error {
		margin: 0;
	}
	.menus-panel {
		padding: 18px 20px;
		margin: -8px 0 22px;
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.menus-panel-grid {
		display: grid;
		grid-template-columns: minmax(260px, 5fr) minmax(300px, 7fr);
		gap: 20px 24px;
		align-items: start;
	}
	.menus-save-zone {
		display: grid;
		gap: 10px;
		min-width: 0;
		padding-right: 24px;
		border-right: 1px solid var(--line);
	}
	.menus-list-zone {
		display: grid;
		gap: 10px;
		min-width: 0;
	}
	.menus-zone-heading {
		margin: 0;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--muted);
	}
	.menus-save-controls {
		display: flex;
		align-items: stretch;
		flex-wrap: wrap;
		gap: 8px;
	}
	.menus-save-controls input {
		flex: 1 1 150px;
		min-width: 0;
	}
	.menus-save-controls .primary {
		flex: 0 0 auto;
		max-width: 100%;
		white-space: nowrap;
	}
	.menus-zone-caption {
		margin: 0;
		font-size: 12px;
		line-height: 1.45;
		color: var(--muted);
	}
	.menus-panel .error {
		margin: 0;
	}
	.menus-list-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px 12px;
	}
	.menus-list-header-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 10px;
	}
	:global(.menus-segmented) {
		display: inline-flex;
		flex-wrap: wrap;
		max-width: 100%;
		padding: 2px;
		border: 1px solid var(--control-border);
		background: var(--wash);
		gap: 2px;
	}
	:global(.menus-segmented button) {
		padding: 5px 10px;
		border: 1px solid transparent;
		background: transparent;
		color: var(--muted);
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}
	:global(.menus-segmented button.active) {
		background: var(--surface);
		border-color: var(--chip-active-border);
		color: var(--ink);
	}
	.menus-start-date-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 10px;
		font-size: 12px;
		color: var(--muted);
	}
	.menus-start-date-row label {
		font-weight: 600;
		color: var(--ink);
	}
	.menus-start-date-row input[type='date'] {
		width: auto;
		max-width: 100%;
		min-height: 34px;
		padding: 4px 8px;
		font-size: 13px;
	}
	.menus-saved-list {
		display: grid;
		gap: 8px;
	}
	.menus-saved-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px 12px;
		padding: 8px 12px;
		border: 1px solid var(--line);
		background: var(--wash);
		min-width: 0;
	}
	.menus-saved-info {
		flex: 1 1 110px;
		min-width: 0;
		white-space: normal;
		overflow-wrap: anywhere;
		font-size: 13px;
		line-height: 1.35;
		color: var(--ink);
	}
	.menus-saved-name {
		font-weight: 600;
	}
	.menus-saved-meta {
		color: var(--muted);
	}
	.menus-saved-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px;
		flex: 0 0 auto;
		max-width: 100%;
	}
	.menus-apply-btn {
		padding: 6px 10px;
		font-size: 12px;
		min-height: 32px;
	}
	.menus-icon-btn {
		width: 32px;
		height: 32px;
		min-width: 32px;
		min-height: 32px;
		padding: 0;
		color: var(--muted);
	}
	.menus-delete-btn:hover {
		color: var(--ink);
		background: var(--surface);
	}
	.menus-rename-form {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		width: 100%;
	}
	.menus-rename-form input {
		flex: 1 1 160px;
		min-width: 0;
	}
	:global(.picker-mode-tabs) {
		display: flex;
		gap: 8px;
		margin: 0 0 14px;
		border-bottom: 1px solid var(--line);
		padding-bottom: 10px;
	}
	:global(.picker-mode-tabs button) {
		padding: 7px 14px;
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--muted);
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	:global(.picker-mode-tabs button.active) {
		background: var(--chip-active-bg);
		border-color: var(--chip-active-border);
		color: var(--ink);
	}
	.picker-menus-panel {
		display: grid;
		gap: 12px;
	}
	.picker-menus-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
	}
	.picker-menus-header p {
		margin: 0;
		font-size: 13px;
	}
	.picker-menus-list {
		display: grid;
		gap: 8px;
	}
	.picker-menus-list .picker-menu-item {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 12px;
		width: 100%;
		padding: 10px 12px;
		text-align: left;
		border: 1px solid var(--line);
		background: var(--surface);
		color: var(--ink);
		cursor: pointer;
	}
	.picker-menus-list .picker-menu-item span {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.picker-menus-list .picker-menu-item small {
		color: var(--muted);
		font-size: 12px;
	}
	.picker-menus-list .picker-menu-item:hover {
		background: var(--wash);
		border-color: var(--control-border);
	}
	@media (max-width: 900px) {
		.menus-panel-grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.menus-save-zone {
			padding-right: 0;
			padding-bottom: 16px;
			border-right: 0;
			border-bottom: 1px solid var(--line);
		}
	}
	@media (max-width: 650px) {
		.menus-panel {
			padding: 14px;
		}
		.menus-save-controls input,
		.menus-save-controls .primary,
		:global(.menus-segmented button),
		.menus-panel .text-button,
		.menus-start-date-row input[type='date'],
		.menus-apply-btn {
			min-height: 44px;
		}
		.menus-panel .text-button {
			min-width: 44px;
		}
		.menus-icon-btn {
			width: 44px;
			height: 44px;
			min-width: 44px;
			min-height: 44px;
		}
		:global(.main-content:has(.week-servings-panel)) {
			padding-bottom: max(
				calc(15.5rem + env(safe-area-inset-bottom)),
				calc(14rem + var(--toast-clearance, 0px))
			);
		}
		:global(.main-content:has(.menus-panel)) {
			padding-bottom: max(
				calc(15.5rem + env(safe-area-inset-bottom)),
				calc(14rem + var(--toast-clearance, 0px))
			);
		}
		.week-servings-panel {
			position: fixed;
			left: 0;
			right: 0;
			bottom: 0;
			z-index: 60;
			margin: 0;
			gap: 10px;
			max-height: min(62dvh, calc(100dvh - 68px));
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 12px max(12px, env(safe-area-inset-right))
				calc(max(12px, env(safe-area-inset-bottom)) + var(--toast-clearance, 0px))
				max(12px, env(safe-area-inset-left));
			border-width: 1px 0 0;
			background: var(--paper);
		}
		.menus-panel {
			position: fixed;
			left: 0;
			right: 0;
			bottom: 0;
			z-index: 60;
			margin: 0;
			max-height: min(62dvh, calc(100dvh - 68px));
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 12px max(12px, env(safe-area-inset-right))
				calc(max(12px, env(safe-area-inset-bottom)) + var(--toast-clearance, 0px))
				max(12px, env(safe-area-inset-left));
			border-width: 1px 0 0;
			background: var(--paper);
			box-shadow: 0 -10px 32px #0002;
		}
		.menus-panel-grid {
			gap: 12px;
		}
		.menus-save-zone {
			padding-bottom: 12px;
		}
		.menus-saved-row {
			flex-direction: column;
			align-items: stretch;
			gap: 10px;
			padding: 12px;
		}
		.menus-saved-info {
			white-space: normal;
			overflow: visible;
			text-overflow: clip;
			overflow-wrap: anywhere;
			line-height: 1.4;
		}
		.menus-saved-actions {
			width: 100%;
			gap: 8px;
		}
		.menus-apply-btn {
			flex: 1 1 auto;
		}
		.picker-servings-main {
			align-items: flex-start;
		}
		.picker-servings-controls {
			width: 100%;
			justify-content: space-between;
		}
	}
	@media (max-height: 500px) and (orientation: landscape) {
		:global(.main-content:has(.week-servings-panel)) {
			padding-top: 8px;
			padding-bottom: max(
				calc(11.5rem + env(safe-area-inset-bottom)),
				calc(10.5rem + var(--toast-clearance, 0px))
			);
		}
		:global(.main-content:has(.week-servings-panel) .starter-note) {
			display: none;
		}
		:global(.main-content:has(.week-servings-panel) .page-heading) {
			margin-bottom: 6px;
		}
		:global(.main-content:has(.week-servings-panel) .page-heading > div) {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 2px 12px;
		}
		:global(.main-content:has(.week-servings-panel) .page-heading p) {
			margin-top: 0;
			font-size: 13px;
		}
		:global(.main-content:has(.week-servings-panel) .calendar-toolbar) {
			margin: 6px 0;
		}
		:global(.main-content:has(.menus-panel)) {
			padding-top: 8px;
			padding-bottom: max(
				calc(11.5rem + env(safe-area-inset-bottom)),
				calc(10.5rem + var(--toast-clearance, 0px))
			);
		}
		:global(.main-content:has(.menus-panel) .starter-note) {
			display: none;
		}
		:global(.main-content:has(.menus-panel) .page-heading) {
			margin-bottom: 6px;
		}
		:global(.main-content:has(.menus-panel) .page-heading > div) {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 2px 12px;
		}
		:global(.main-content:has(.menus-panel) .page-heading p) {
			margin-top: 0;
			font-size: 13px;
		}
		:global(.main-content:has(.menus-panel) .calendar-toolbar) {
			margin: 6px 0;
		}
		.week-servings-panel {
			position: fixed;
			left: 0;
			right: 0;
			bottom: 0;
			z-index: 60;
			margin: 0;
			gap: 5px;
			max-height: min(68dvh, calc(100dvh - 58px));
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 6px max(16px, env(safe-area-inset-right))
				calc(max(6px, env(safe-area-inset-bottom)) + var(--toast-clearance, 0px))
				max(16px, env(safe-area-inset-left));
			border-width: 1px 0 0;
			background: var(--paper);
			box-shadow: 0 -10px 32px #0002;
		}
		.menus-panel {
			position: fixed;
			left: 0;
			right: 0;
			bottom: 0;
			z-index: 60;
			margin: 0;
			max-height: min(68dvh, calc(100dvh - 58px));
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 10px max(16px, env(safe-area-inset-right))
				calc(max(10px, env(safe-area-inset-bottom)) + var(--toast-clearance, 0px))
				max(16px, env(safe-area-inset-left));
			border-width: 1px 0 0;
			background: var(--paper);
			box-shadow: 0 -10px 32px #0002;
		}
		.week-servings-presets {
			flex-wrap: nowrap;
			overflow-x: auto;
			overflow-y: hidden;
			overscroll-behavior-x: contain;
			scrollbar-width: none;
			-webkit-overflow-scrolling: touch;
			gap: 6px;
		}
		.week-servings-presets::-webkit-scrollbar {
			display: none;
		}
		.week-servings-presets button {
			flex: 0 0 auto;
			white-space: nowrap;
			padding: 6px 10px;
		}
		.week-servings-fields {
			gap: 8px 12px;
		}
		.week-servings-field {
			gap: 2px;
		}
		.week-servings-actions {
			flex-wrap: nowrap;
			gap: 8px;
		}
		.week-servings-summary {
			font-size: 12px;
			line-height: 1.3;
		}
	}
	@media (pointer: coarse) {
		.stepper-input {
			min-height: 44px;
			font-size: 16px;
		}
		.menus-icon-btn {
			width: 44px;
			height: 44px;
			min-width: 44px;
			min-height: 44px;
		}
		.menus-apply-btn,
		:global(.menus-segmented button),
		:global(.picker-mode-tabs button),
		.picker-menus-list .picker-menu-item {
			min-height: 44px;
		}
		.menus-save-controls input,
		.menus-rename-form input,
		.menus-start-date-row input[type='date'] {
			min-height: 44px;
			font-size: 16px;
		}
	}
</style>

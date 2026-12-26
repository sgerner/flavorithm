import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compile, parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as dataMod from '../src/lib/data.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as plannerMod from '../src/lib/planner.ts';
import {
	calendarDayScrollLeft,
	defaultPlannerRangePreset,
	defaultPlannerShoppingRange,
	escapeIcsText,
	foldIcsLine,
	formatMealPlanIcs,
	formatMealPlanShareText,
	isPastPlannerWeek,
	maxPlannerShoppingEndDate,
	mealPlanIcsFilename,
	mealPlanShareFilename,
	plannerShoppingRangeInvalidFields,
	plannerWeekShopLabel,
	resolvePlannerShoppingPreset,
	scheduledMealsForWeek,
	syncPlannerShoppingRange,
	weekOffsetFromStarts,
	type PlannerRangePreset
} from '../src/lib/planner.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Meal, MealMenu, Recipe, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as focusMod from '../src/lib/focus.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	defaultFocusStub,
	defaultMotionStub,
	iconProxy,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	noopComponentModule,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

const { MAX_RECIPES } = recipeCollectionMod;

// Compile and execute the real planner inside src/routes/+page.svelte rather than a copy of its logic.
const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectPlannerHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts"> in +page.svelte');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script> for instance script');
	const hook = `
	(globalThis as any).__onPlannerInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get page() { return page; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		set page(value: string) { page = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get sessionExpired() { return sessionExpired; },
		set sessionExpired(value: boolean) { sessionExpired = value; },
		get householdLocked() { return householdLocked; },
		get runtimeAuthMode() { return runtimeAuthMode; },
		set runtimeAuthMode(value: 'local' | 'oidc' | 'proxy' | 'invalid' | null) { runtimeAuthMode = value; },
		get runtimeLogoutUrl() { return runtimeLogoutUrl; },
		set runtimeLogoutUrl(value: string | null) { runtimeLogoutUrl = value; },
		get authMetadataLoaded() { return authMetadataLoaded; },
		get syncing() { return syncing; },
		flushKitchen: () => flushKitchen(),
		set authMetadataLoaded(value: boolean) { authMetadataLoaded = value; },
		get week() { return week; },
		get weekOffset() { return weekOffset; },
		set weekOffset(value: number) { weekOffset = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get mobileCalendar() { return mobileCalendar; },
		set mobileCalendar(value: boolean) { mobileCalendar = value; },
		get selectedId() { return selectedId; },
		set selectedId(value: string | null) { selectedId = value; },
		get selectedMealId() { return selectedMealId; },
		get selectedMeal() { return selectedMeal; },
		get selectedMealDetail() { return selectedMealDetail; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selectedId = value?.id ?? null; },
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(value: Recipe | null) { editingRecipe = value; },
		get recipeToDelete() { return recipeToDelete; },
		set recipeToDelete(value: Recipe | null) { recipeToDeleteId = value?.id ?? null; },
		get plannedRecipe() { return plannedRecipe; },
		set plannedRecipe(value: Recipe | null) { plannedRecipeId = value?.id ?? null; },
		get detailReturnFocus() { return detailReturnFocus; },
		get editorReturnFocus() { return editorReturnFocus; },
		get modalReturnFocus() { return modalReturnFocus; },
		get deductPantry() { return deductPantry; },
		set deductPantry(value: boolean) { deductPantry = value; },
		get cookingServings() { return cookingServings; },
		set cookingServings(value: number | null) { cookingServings = value; },
		get leftoverServings() { return leftoverServings; },
		set leftoverServings(value: number | null) { leftoverServings = value; },
		get plannedCookMealId() { return plannedCookMealId; },
		get completeTodaysPlan() { return completeTodaysPlan; },
		set completeTodaysPlan(value: boolean) { setCompleteTodaysPlan(value); },
		setCompleteTodaysPlan,
		get cookPlanError() { return cookPlanError; },
		get cookedHistoryLimit() { return cookedHistoryLimit; },
		set cookedHistoryLimit(value: number) { cookedHistoryLimit = value; },
		get recipesById() { return recipesById; },
		get mealsByDateSlot() { return mealsByDateSlot; },
		get completedMeals() { return completedMeals; },
		get renderableCompletedMeals() { return renderableCompletedMeals; },
		get visibleCompletedMeals() { return visibleCompletedMeals; },
		get usablePantryIndex() { return usablePantryIndex; },
		advanceCalendarDay: () => { calendarDayTick += 1; },
		dateKey,
		mealSlotKey,
		formatCompletedDate,
		openRecipeDetail,
		pickRandomVisibleRecipe,
		get lastRandomRecipeId() { return lastRandomRecipeId; },
		openShoppingAttributionRecipe,
		restorePinnedButlerRecipe,
		adoptKitchen,
		replaceKitchen,
		editSavedRecipe: (recipe: Recipe) => {
			if (!recipesById.has(recipe.id)) return;
			openRecipeEditor(recipe);
		},
		closeRecipeEditor,
		saveEditedRecipe,
		askDeleteRecipe,
		handleWindowKeydown,
		openRecipePicker,
		get pickerQuery() { return pickerQuery; },
		set pickerQuery(value: string) { pickerQuery = value; },
		addPickerNote,
		pickRandomPlannerRecipe,
		choosePickedRecipe,
		planRecipe,
		addMeal,
		closeDialog,
		openCookDialog,
		openRecipeCookDialog,
		markMealCooked,
		removePlannedMeal,
		reopenCookedMeal,
		showMoreHistory: () => { cookedHistoryLimit += COOKED_HISTORY_PAGE_SIZE; },
		editPlannedMeal,
		saveMealChanges,
		stepWeek,
		showCurrentWeek,
		jumpToDate,
		navigate,
		clearHouseholdViewState,
		recordCalendarScroll,
		setPlannedDraft: (
			date: string,
			slot: string,
			servings: number | null,
			recipeId?: string
		) => {
			mealDate = date;
			mealSlot = slot;
			plannedServings = servings;
			if (recipeId !== undefined) editingMealRecipeId = recipeId;
		},
		get selectedMealServings() { return selectedMealServings; },
		set selectedMealServings(value: number | undefined) { selectedMealServings = value; },
		get selectedDetailTab() { return selectedDetailTab; },
		set selectedDetailTab(value: 'recipe' | 'nutrition') { selectedDetailTab = value; },
		get mealDate() { return mealDate; },
		set mealDate(value: string) { mealDate = value; },
		get mealDateError() { return mealDateError; },
		get mealSlot() { return mealSlot; },
		set mealSlot(value: string) { mealSlot = value; },
		get planningNote() { return planningNote; },
		get mealNote() { return mealNote; },
		set mealNote(value: string) { mealNote = value; },
		get mealNoteError() { return mealNoteError; },
		get plannedServings() { return plannedServings; },
		set plannedServings(value: number | null) { plannedServings = value; },
		get editingMealRecipeId() { return editingMealRecipeId; },
		set editingMealRecipeId(value: string) { editingMealRecipeId = value; },
		get pickingForSlot() { return pickingForSlot; },
		set pickingForSlot(value: boolean) { pickingForSlot = value; },
		get editingMealId() { return editingMealId; },
		get formSubmitted() { return formSubmitted; },
		set formSubmitted(value: boolean) { formSubmitted = value; },
		set dialogFormEl(value: HTMLFormElement | undefined) { dialogFormEl = value; },
		set calendarGrid(value: HTMLDivElement | undefined) { calendarGrid = value; },
		setCalendarGridForTest: (value: HTMLDivElement | undefined) => {
			calendarGrid = value;
		},
		getPlannerScrollMapForTest: () => new Map(plannerScrollByWeek),
		getPlannerVisitedForTest: () => plannerVisited,
		get editingShoppingId() { return editingShoppingId; },
		set editingShoppingId(value: string) { editingShoppingId = value; },
		get toastUndo() {
			return statusStore.state.toast?.undo
				? () => {
						statusStore.runToastUndo(statusOwner);
					}
				: null;
		},
		useLeftovers: (meal: Meal) => { meal.leftoverServings = 0; },
		rateRecipe: (recipe: Recipe, rating: number) => {
			recipe.rating = rating;
			kitchen.preferences.ratings = { ...(kitchen.preferences.ratings ?? {}), [recipe.id]: rating };
			kitchen.recipes = [...kitchen.recipes];
		},
		get pendingExport() { return pendingExport; },
		set pendingExport(value: 'kitchen' | 'shopping' | 'pending' | null) { pendingExport = value; },
		get statusOwner() { return statusOwner; },
		notify,
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(value: 'create' | 'edit') { editingRecipeMode = value; },
		get pendingSync() { return pendingSync; },
		clearSessionExpired,
		set pendingSync(value: boolean) { pendingSync = value; },
		setPendingSyncSnapshot: (localState: AppState | null) => {
			const plainLocal = localState ? (JSON.parse(JSON.stringify(localState)) as AppState) : null;
			kitchenSync = plainLocal
				? ({
						snapshot: () => ({
							userId: user?.id ?? 'u-1',
							householdId: user?.householdId ?? 'h-1',
							local: plainLocal,
							base: createNewUserState(),
							etag: 'etag-1',
							updatedAt: '2026-11-24T12:00:00.000Z'
						}),
						clearContext: () => {},
						quarantined: () => [],
						stage: () => {},
						flush: async () => {}
					} as any)
				: null;
		},
		setApiKey: (value: string) => {
			apiKey = value;
		},
		askButler,
		applyButler,
		openButlerControl,
		confirmPendingExport,
		openNewRecipe,
		clearEditingBaseline: () => { editingRecipeBase = null; },
		logout,
		set deletePassword(value: string) { deletePassword = value; },
		deleteAccount,
		freshKitchen,
		leaveHousehold,
		refreshAuth,
		reconnectKitchen,
		warmModal,
		warmSettings,
		askBasilFromRecipe,
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(value: 'create' | 'edit') { editingRecipeMode = value; },
		setRecipeEditor: (value: { requestCancel: () => void | Promise<void> } | undefined) => {
			recipeEditor = value as any;
		},
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(value: string) { resumeDialog = value as any; },
		get butlerOpen() { return butlerOpen; },
		get pinnedButlerRecipeId() { return pinnedButlerRecipeId; },
		set butlerOpen(value: boolean) { butlerOpen = value; },
		setButlerChat: (value: { close: () => void | Promise<void> } | undefined) => {
			butlerChat = value as any;
		},
		get mobileNav() { return mobileNav; },
		set mobileNav(value: boolean) { mobileNav = value; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		closeRecipeDetail,
		scheduleVoiceIdleFocus: (
			endedTarget: 'pantry' | 'import' | 'shopping' | '',
			restoreEl: HTMLElement | null
		) => voiceController.scheduleIdleFocus(endedTarget, restoreEl),
		setVoiceStateForTest: (next: {
			target?: 'pantry' | 'import' | 'shopping' | '';
			starting?: boolean;
			retained?: boolean;
		}) => {
			voiceController.setStateForTest(next);
		},
		get voiceTarget() { return voice.target; },
		get voiceBusy() { return voiceBusy; },
		setPantryVoiceButton: (el: HTMLButtonElement | undefined) => {
			pantryVoiceButton = el;
			voiceController.setPantryVoiceButton(el);
		},
		exportKitchen,
		exportPendingChanges,
		get syncReady() { return syncReady; },
		savePantryEdit,
		cancelPantryEdit,
		setPantryDraftFields: (patch: Record<string, unknown>) => {
			if (pantryDraft) Object.assign(pantryDraft, patch);
		},
		get pantryQuery() {
			return pantryQuery;
		},
		set pantryQuery(value: string) { pantryQuery = value; },
		get pantryCategory() { return pantryCategory; },
		set pantryCategory(value: string) { pantryCategory = value; },
		get pantryFilter() { return pantryFilter; },
		set pantryFilter(value: 'all' | 'soon' | 'expired') { pantryFilter = value; },
		get pantryStock() { return pantryStock; },
		set pantryStock(value: 'all' | 'in-stock' | 'out-of-stock') { pantryStock = value; },
		get pantrySort() { return pantrySort; },
		set pantrySort(value: 'category' | 'expires' | 'name' | 'added') { pantrySort = value; },
		get collapsedPantryCategories() { return collapsedPantryCategories; },
		get filteredPantry() { return filteredPantry; },
		get visiblePantry() { return visiblePantry; },
		get shouldGroupPantry() { return pantrySort === 'category' && pantryCategory === 'all'; },
		togglePantryCategorySection: (key: string) => {
			if (collapsedPantryCategories[key]) {
				const next = { ...collapsedPantryCategories };
				delete next[key];
				collapsedPantryCategories = next;
			} else {
				collapsedPantryCategories = { ...collapsedPantryCategories, [key]: true };
			}
		},
		resetPantryFilters,
		set shoppingText(value: string) { shoppingText = value; },
		addShoppingQuickItem,
		movePurchasedToPantry,
		shareRecipe,
		openDuplicateRecipe,
		openRecipeEditor,
		refreshNutrition,
		get busy() { return busy; },
		set hostAIModel(model: string | null) {
			chatGPT = {
				...chatGPT,
				host: model ? { model } : null
			};
		},
		exportList,
		get shoppingFilter() { return shoppingFilter; },
		set shoppingFilter(value: 'all' | 'unpurchased') { shoppingFilter = value; },
		get visibleShopping() { return visibleShopping; },
		get editingShoppingDraft() { return editingShoppingDraft; },
		startEditingShoppingItem,
		finishEditingShoppingItem,
		applyShoppingEdit,
		cancelEditingShoppingItem,
		setShoppingDraft: (
			patch: Partial<{ name: string; quantity: number | string | null; unit: string }>
		) => {
			if (editingShoppingDraft) Object.assign(editingShoppingDraft, patch);
		},
		setShoppingDraftQuantity: (value: number | string | null) => {
			if (editingShoppingDraft) editingShoppingDraft.quantity = value;
		},
		setShoppingEditingForSsr: (item: AppState['shopping'][number]) => {
			editingShoppingId = item.id;
			editingShoppingDraft = {
				id: item.id,
				name: item.name,
				quantity: item.quantity,
				unit: item.unit
			};
		},
		startPantryEdit,
		setPantryDraftQuantity: (value: string) => {
			if (pantryDraft) pantryDraft.quantity = value;
		},
		get prompt() { return prompt; },
		set prompt(value: string) { prompt = value; },
		get error() { return error; },
		set error(value: string) { error = value; },
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get stagedScanFile() { return stagedScanFile; },
		set stagedScanFile(value: File | null) { stagedScanFile = value; },
		get stagedScanUntried() { return stagedScanUntried; },
		set stagedScanUntried(value: boolean) { stagedScanUntried = value; },
		get apiKey() { return apiKey; },
		set apiKey(value: string) { apiKey = value; },
		get generateBusy() { return generateBusy; },
		set generateBusy(value: boolean) { generateBusy = value; },
		get nutritionBusy() { return nutritionBusy; },
		set nutritionBusy(value: boolean) { nutritionBusy = value; },
		get searchBusy() { return searchBusy; },
		set searchBusy(value: boolean) { searchBusy = value; },
		get searchResults() { return searchResults; },
		get capabilities() { return capabilities; },
		set capabilities(value: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = value; },
		get guestPersistenceReady() { return guestPersistenceReady; },
		set guestPersistenceReady(value: boolean) { guestPersistenceReady = value; },
		get chatGPT() { return chatGPT; },
		set chatGPT(value: typeof chatGPT) { chatGPT = value; },
		get connectionBusy() { return connectionBusy; },
		get connectionActive() { return connectionActive; },
		get chatGPTAuthorizationUrl() { return chatGPTAuthorizationUrl; },
		generate,
		saveGeneratedBatch,
		cancelGenerate,
		applyStagedNutrition,
		cancelNutrition,
		get generatedBatch() { return generatedBatch; },
		get pendingNutrition() { return pendingNutrition; },
		internetSearch,
		cancelSearch,
		confirmDeleteRecipe,
		connectChatGPT,
		cancelChatGPTDevice,
		openImport,
		addIngredients,
		restockPantryItems,
		cookFromPantry,
		get activePriorityPantry() { return activePriorityPantry; },
		get availablePantryNames() {
			return new Set(Array.from(usablePantryIndex.keys(), (key) => key.split('\u0000')[0]));
		},
		get scanBusy() { return scanBusy; },
		set scanBusy(value: boolean) { scanBusy = value; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		get toastActionLabel() { return statusStore.state.toast?.actionLabel ?? 'Undo'; },
		runToastAction: () => { statusStore.runToastUndo(statusOwner); },
		get online() { return online; },
		set online(value: boolean) { online = value; },
		get ready() { return ready; },
		set ready(value: boolean) { ready = value; },
		get kitchenLoaded() { return kitchenLoaded; },
		set kitchenLoaded(value: boolean) { kitchenLoaded = value; },
		get recipes() { return recipes; },
		get facetPickerOptions() { return facetPickerOptions; },
		get facetPickerValue() { return facetPickerValue; },
		get facetPickerFallback() { return facetPickerFallback; },
		get query() { return query; },
		set query(value: string) { query = value; },
		get showHiddenRecipes() { return showHiddenRecipes; },
		set showHiddenRecipes(value: boolean) { showHiddenRecipes = value; },
		get hideConflictingRecipes() { return hideConflictingRecipes; },
		set hideConflictingRecipes(value: boolean) { hideConflictingRecipes = value; },
		get priorityPantryIds() { return priorityPantryIds; },
		set priorityPantryIds(value: string[]) { priorityPantryIds = value; },
		get selectedTags() { return selectedTags; },
		set selectedTags(value: string[]) { selectedTags = value; },
		get selectedCuisine() { return selectedCuisine; },
		set selectedCuisine(value: string) { selectedCuisine = value; },
		get sortByView() { return sortByView; },
		setViewSort: (view: 'discover' | 'saved', sort: 'recommended' | 'title' | 'time' | 'rating' | 'recent') => {
			sortByView[view] = sort;
		},
		get activeRecipeFilters() { return activeRecipeFilters; },
		get statusAnnouncement() { return statusStore.state.buffers[statusStore.state.activeSlot]; },
		saveRecipe,
		selectFacetOption,
		applyTagBadge,
		applyCuisineBadge,
		removeTagFilter,
		clearCuisineFilter,
		announceRecipeFilter,
		resolveRecipeDetailFallbackFocus,
		resetRecipeFilters,
		get shoppingRangeOpen() { return shoppingRangeOpen; },
		set shoppingRangeOpen(value: boolean) { shoppingRangeOpen = value; },
		get shoppingRangeStart() { return shoppingRangeStart; },
		set shoppingRangeStart(value: string) {
			shoppingRangeStart = value;
			shoppingRangePreset = '';
		},
		get shoppingRangeEnd() { return shoppingRangeEnd; },
		set shoppingRangeEnd(value: string) {
			shoppingRangeEnd = value;
			shoppingRangePreset = '';
		},
		get shoppingRangePreset() { return shoppingRangePreset; },
		set shoppingRangePreset(value: PlannerRangePreset | '') { shoppingRangePreset = value; },
		get shoppingRangeError() { return shoppingRangeError; },
		setShoppingRangeToggleEl: (el: HTMLButtonElement | undefined) => {
			shoppingRangeToggleEl = el;
		},
		setShoppingRangeFormEl: (el: HTMLFormElement | undefined) => {
			shoppingRangeFormEl = el;
		},
		toggleShoppingRangePicker,
		closeShoppingRangePicker,
		applyShoppingRangePreset,
		shopPlannerDefault,
		get shoppingRangeMealCount() { return shoppingRangeMealCount; },
		submitShoppingRange,
		get menusPanelOpen() { return menusPanelOpen; },
		set menusPanelOpen(value: boolean) { menusPanelOpen = value; },
		get menuStartDateDraft() { return menuStartDateDraft; },
		set menuStartDateDraft(value: string) { menuStartDateDraft = value; },
		get menuStartDateTouched() { return menuStartDateTouched; },
		set menuStartDateTouched(value: boolean) { menuStartDateTouched = value; },
		get menuApplyMode() { return menuApplyMode; },
		set menuApplyMode(value: MenuApplyConflictMode) { menuApplyMode = value; },
		get menuApplyError() { return menuApplyError; },
		set menuApplyError(value: string) { menuApplyError = value; },
		get pickerTab() { return pickerTab; },
		set pickerTab(value: 'recipes' | 'menus') { pickerTab = value; },
		toggleMenusPanel,
		applySavedMenu,
		get sessionPickerServings() { return sessionPickerServings; },
		set sessionPickerServings(value: number | null) { sessionPickerServings = value; },
		get pickerServingsDraft() { return pickerServingsDraft; },
		get pickerServingsError() { return pickerServingsError; },
		setPickerServingsInputEl: (el: HTMLInputElement | undefined) => {
			pickerServingsInputEl = el;
		},
		setSessionPickerServings,
		stepSessionPickerServings,
		resetSessionPickerServings,
		get weekServingsOpen() { return weekServingsOpen; },
		set weekServingsOpen(value: boolean) { weekServingsOpen = value; },
		get weekServingsDraft() { return weekServingsDraft; },
		set weekServingsDraft(value: number | null) {
			weekServingsDraft = value;
			weekServingsError = '';
		},
		get weekServingsError() { return weekServingsError; },
		get uncompletedVisibleWeekMealCount() { return uncompletedVisibleWeekMealCount; },
		setWeekServingsToggleEl: (el: HTMLButtonElement | undefined) => {
			weekServingsToggleEl = el;
		},
		setWeekServingsFormEl: (el: HTMLFormElement | undefined) => {
			weekServingsFormEl = el;
		},
		toggleWeekServingsPicker,
		closeWeekServingsPicker,
		applyWeekServingsPreset,
		stepWeekServingsDraft,
		submitWeekServings,
		get clearableVisibleWeekEntries() { return clearableVisibleWeekEntries; },
		clearVisibleWeek,
		clearPlannerDay,
		shareMealPlan,
		expandActiveShoppingRange,
		get mealPlanScopeBar() { return mealPlanScopeBar; },
		shoppingSourceLabel,
		get cookingMealId() { return cookingMealId; },
		get cookingServingsError() { return cookingServingsError; },
		get leftoverError() { return leftoverError; },
		get effectiveCookMaxServings() { return effectiveCookMaxServings; },
		get rankedPickerRecipes() { return rankedPickerRecipes; },
		get savedFilterCounts() { return savedFilterCounts; },
		get statusVersion() { return statusStore.state.version; },
		initKitchenSyncForTest: (initialUser: User, baseline: AppState, etag = 'etag-test') => {
			kitchenSync = createKitchenSync({
				storage: localStorage,
				getUser: () => user,
				getState: () => getSanitizedKitchen(),
				setState: (state) => {
					const sanitized = sanitizeKitchenState(state);
					const serialized = JSON.stringify(sanitized);
					kitchen = sanitized;
					markKitchenClean();
					unmodifiedSyncEchoJson = serialized;
					shoppingFilter = resolveShoppingFilter(sanitized.shopping, shoppingFilter);
				},
				onStatus: (status) => {
					syncReady = status.ready;
					syncEditable = status.ready || status.pending || Boolean(kitchenSync?.canEdit());
					pendingSync = status.pending;
					sendingSync = status.syncing;
					conflicts = status.conflicts;
					reviewedEtag = status.reviewedEtag;
					syncErrors = status.error;
				},
				transport: () => {
					throw new Error('Unused transport in export test');
				}
			});
			kitchenSync.initialize(initialUser, baseline, etag);
		}
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectPlannerHook(rawPageSource);
const serverJs = compileSvelteServer(hookedPageSource, 'src/routes/+page.svelte');
const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

type PlannerHarnessApi = {
	kitchen: AppState;
	page: string;
	filter: string;
	user: User | null;
	sessionExpired: boolean;
	readonly householdLocked: boolean;
	runtimeAuthMode: 'local' | 'oidc' | 'proxy' | 'invalid' | null;
	runtimeLogoutUrl: string | null;
	authMetadataLoaded: boolean;
	readonly syncing: boolean;
	flushKitchen: () => Promise<void>;
	readonly week: Date[];
	weekOffset: number;
	modal: string;
	mobileCalendar: boolean;
	selectedId: string | null;
	readonly selectedMealId: string | null;
	readonly selectedMeal: Meal | null;
	readonly selectedMealDetail: {
		label: string;
		note?: string;
		cookedLabel?: string;
		canReopen?: boolean;
		reopenLabel?: string;
	} | null;
	selected: Recipe | null;
	editingRecipe: Recipe | null;
	recipeToDelete: Recipe | null;
	plannedRecipe: Recipe | null;
	readonly detailReturnFocus: HTMLElement | null;
	readonly editorReturnFocus: HTMLElement | null;
	readonly modalReturnFocus: HTMLElement | null;
	deductPantry: boolean;
	cookingServings: number | null;
	leftoverServings: number | null;
	readonly plannedCookMealId: string;
	completeTodaysPlan: boolean;
	setCompleteTodaysPlan: (next: boolean) => void;
	readonly cookPlanError: string;
	cookedHistoryLimit: number;
	readonly recipesById: Map<string, Recipe>;
	readonly mealsByDateSlot: Map<string, Meal[]>;
	readonly completedMeals: Meal[];
	readonly renderableCompletedMeals: Meal[];
	readonly visibleCompletedMeals: Meal[];
	readonly usablePantryIndex: ReturnType<typeof domainMod.indexUsablePantry>;
	advanceCalendarDay: () => void;
	dateKey: (date: Date) => string;
	mealSlotKey: (date: string, slot: string) => string;
	formatCompletedDate: (
		value: string | undefined,
		formatter: Intl.DateTimeFormat,
		fallback?: string
	) => string;
	openRecipeDetail: (
		id: string | null,
		servings?: number,
		tab?: 'recipe' | 'nutrition',
		mealId?: string | null
	) => void;
	pickRandomVisibleRecipe: () => void;
	readonly lastRandomRecipeId: string | null;
	openShoppingAttributionRecipe: (dish: workflowsMod.ShoppingDishLink) => void;
	restorePinnedButlerRecipe: () => void;
	adoptKitchen: (state: AppState) => void;
	replaceKitchen: (state: AppState) => void;
	editSavedRecipe: (recipe: Recipe) => void;
	closeRecipeEditor: () => void;
	saveEditedRecipe: (updated: Recipe) => { status: string; error?: string };
	askDeleteRecipe: (recipe: Recipe) => void;
	handleWindowKeydown: (
		event: Pick<KeyboardEvent, 'key' | 'defaultPrevented'> & {
			target?: unknown;
			preventDefault?: () => void;
		}
	) => void;
	openRecipePicker: (slotTarget?: { date: string; slot: string }) => void;
	pickerQuery: string;
	addPickerNote: (event?: SubmitEvent) => Promise<void>;
	pickRandomPlannerRecipe: () => void;
	choosePickedRecipe: (recipe: Recipe) => void;
	planRecipe: (recipe: Recipe, servings?: number, initialDate?: string) => void;
	addMeal: (event?: SubmitEvent) => Promise<void>;
	closeDialog: () => void;
	openCookDialog: (meal: Meal) => void;
	openRecipeCookDialog: (recipe: Recipe, servings?: number) => void;
	markMealCooked: (event?: SubmitEvent) => Promise<void>;
	removePlannedMeal: (meal: Meal) => void;
	reopenCookedMeal: (meal: Meal) => void;
	showMoreHistory: () => void;
	editPlannedMeal: (meal: Meal) => void;
	saveMealChanges: (event?: SubmitEvent) => Promise<void>;
	stepWeek: (delta: number, now?: Date) => void;
	showCurrentWeek: (nowOrEvent?: Date | Event) => void;
	jumpToDate: (targetDate: string, now?: Date) => void;
	navigate: (id: string) => void;
	clearHouseholdViewState: (preserveSelected?: boolean) => void;
	recordCalendarScroll: () => void;
	setPlannedDraft: (date: string, slot: string, servings: number | null, recipeId?: string) => void;
	selectedMealServings: number | undefined;
	selectedDetailTab: 'recipe' | 'nutrition';
	mealDate: string;
	readonly mealDateError: string;
	mealSlot: string;
	readonly planningNote: boolean;
	mealNote: string;
	readonly mealNoteError: string;
	plannedServings: number | null;
	editingMealRecipeId: string;
	pickingForSlot: boolean;
	readonly editingMealId: string;
	formSubmitted: boolean;
	dialogFormEl: HTMLFormElement | undefined;
	calendarGrid: HTMLDivElement | undefined;
	setCalendarGridForTest: (value: any) => void;
	getPlannerScrollMapForTest: () => Map<number, number>;
	getPlannerVisitedForTest: () => boolean;
	editingShoppingId: string;
	readonly toastUndo: (() => void) | null;
	useLeftovers: (meal: Meal) => void;
	rateRecipe: (recipe: Recipe, rating: number) => void;
	pendingExport: 'kitchen' | 'shopping' | 'pending' | null;
	readonly toast: string;
	readonly statusOwner: string;
	notify: (
		message: string,
		undo?: () => void,
		actionLabelOrOptions?: string | { actionLabel?: string; owner?: string }
	) => void;
	editingRecipeMode: 'create' | 'edit';
	pendingSync: boolean;
	setPendingSyncSnapshot: (localState: AppState | null) => void;
	setApiKey: (value: string) => void;
	askButler: (
		message: string,
		history: butlerChatMod.ButlerTurn[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<butlerChatMod.ButlerChatResult | null>;
	applyButler: (
		commands: unknown[],
		expectedSnapshot: string,
		onUndo?: () => void
	) => Promise<string>;
	openButlerControl: (
		target: Extract<butlerMod.ButlerCommand, { type: 'ui' }>['action']
	) => boolean;
	confirmPendingExport: () => Promise<void>;
	openNewRecipe: () => void;
	clearEditingBaseline: () => void;
	logout: () => Promise<void>;
	deletePassword: string;
	deleteAccount: (event: SubmitEvent) => Promise<void>;
	freshKitchen: () => void;
	leaveHousehold: () => Promise<void>;
	refreshAuth: () => Promise<{ stateLoaded?: boolean }>;
	clearSessionExpired: () => void;
	reconnectKitchen: () => Promise<void>;
	warmModal: (key: string) => void;
	warmSettings: () => void;
	askBasilFromRecipe: (recipe: Recipe, servings: number) => void;
	setRecipeEditor: (value: { requestCancel: () => void | Promise<void> } | undefined) => void;
	resumeDialog: string;
	butlerOpen: boolean;
	readonly pinnedButlerRecipeId: string | undefined;
	setButlerChat: (value: { close: () => void | Promise<void> } | undefined) => void;
	mobileNav: boolean;
	pantryDraft: workflowsMod.PantryDraft | null;
	closeRecipeDetail: () => void;
	scheduleVoiceIdleFocus: (
		endedTarget: 'pantry' | 'import' | 'shopping' | '',
		restoreEl: HTMLElement | null
	) => void;
	setVoiceStateForTest: (next: {
		target?: 'pantry' | 'import' | 'shopping' | '';
		starting?: boolean;
		retained?: boolean;
	}) => void;
	readonly voiceTarget: 'pantry' | 'import' | 'shopping' | '';
	readonly voiceBusy: boolean;
	setPantryVoiceButton: (el: HTMLButtonElement | undefined) => void;
	exportKitchen: () => Promise<void>;
	exportPendingChanges: () => void;
	readonly syncReady: boolean;
	savePantryEdit: (restoreFocus?: boolean) => Promise<void>;
	cancelPantryEdit: () => Promise<void>;
	setPantryDraftFields: (patch: Record<string, unknown>) => void;
	pantryQuery: string;
	pantryCategory: string;
	pantryFilter: 'all' | 'soon' | 'expired';
	pantryStock: 'all' | 'in-stock' | 'out-of-stock';
	pantrySort: 'category' | 'expires' | 'name' | 'added';
	readonly collapsedPantryCategories: Record<string, boolean>;
	readonly filteredPantry: AppState['pantry'];
	readonly visiblePantry: AppState['pantry'];
	readonly shouldGroupPantry: boolean;
	togglePantryCategorySection: (key: string) => void;
	resetPantryFilters: () => void;
	shoppingText: string;
	addShoppingQuickItem: (event?: SubmitEvent) => void;
	movePurchasedToPantry: () => void;
	shareRecipe: (recipe: Recipe, servings?: number) => Promise<void>;
	openDuplicateRecipe: (recipe: Recipe, servings?: number) => void;
	openRecipeEditor: (recipe: Recipe) => void;
	refreshNutrition: () => Promise<void>;
	readonly busy: boolean;
	hostAIModel: string | null;
	exportList: () => Promise<void>;
	shoppingFilter: 'all' | 'unpurchased';
	readonly visibleShopping: AppState['shopping'];
	readonly editingShoppingDraft: {
		id: string;
		name: string;
		quantity: number | string | null;
		unit: string;
	} | null;
	startEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	finishEditingShoppingItem: (item: AppState['shopping'][number]) => Promise<void>;
	applyShoppingEdit: (item: AppState['shopping'][number]) => void;
	cancelEditingShoppingItem: () => Promise<void>;
	setShoppingDraft: (
		patch: Partial<{ name: string; quantity: number | string | null; unit: string }>
	) => void;
	setShoppingDraftQuantity: (value: number | string | null) => void;
	setShoppingEditingForSsr: (item: AppState['shopping'][number]) => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	setPantryDraftQuantity: (value: string) => void;
	prompt: string;
	error: string;
	pantryInput: string;
	stagedScanFile: File | null;
	stagedScanUntried: boolean;
	apiKey: string;
	generateBusy: boolean;
	nutritionBusy: boolean;
	searchBusy: boolean;
	readonly searchResults: Array<{ title: string; url: string; description: string }>;
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	guestPersistenceReady: boolean;
	chatGPT: {
		hostAdmin?: boolean;
		host?: { model: string } | null;
		configured: boolean;
		mode: string;
		safeReason?: string;
		accounts: Array<{
			id: string;
			label: string;
			planEnabled: boolean;
			connected: boolean;
			updatedAt?: number;
		}>;
	};
	readonly connectionBusy: boolean;
	readonly connectionActive: boolean;
	readonly chatGPTAuthorizationUrl: string;
	generate: (event?: SubmitEvent) => Promise<void>;
	saveGeneratedBatch: () => void;
	cancelGenerate: () => void;
	applyStagedNutrition: () => void;
	cancelNutrition: () => void;
	readonly generatedBatch: importSessionMod.GeneratedRecipeBatch;
	readonly pendingNutrition: {
		recipeId: string;
		nutrition: Recipe['nutrition'];
		requested: importSessionMod.NutritionRefreshSnapshot;
	} | null;
	internetSearch: (event?: SubmitEvent) => Promise<void>;
	cancelSearch: () => void;
	openImport: (text?: string) => void;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	restockPantryItems: (selectedIds?: string[]) => Promise<void>;
	cookFromPantry: () => void;
	readonly activePriorityPantry: AppState['pantry'];
	readonly availablePantryNames: Set<string>;
	scanBusy: boolean;
	confirmDeleteRecipe: () => void;
	connectChatGPT: (accountId?: string, reconsent?: boolean) => Promise<void>;
	cancelChatGPTDevice: () => Promise<void>;
	readonly toastActionLabel: string;
	runToastAction: () => void;
	online: boolean;
	ready: boolean;
	kitchenLoaded: boolean;
	readonly recipes: Recipe[];
	readonly facetPickerOptions: Array<{
		id: string;
		label: string;
		detail?: string;
		selected?: boolean;
	}>;
	readonly facetPickerValue: string;
	readonly facetPickerFallback: string;
	query: string;
	showHiddenRecipes: boolean;
	hideConflictingRecipes: boolean;
	priorityPantryIds: string[];
	selectedTags: string[];
	selectedCuisine: string;
	readonly sortByView: Record<
		'discover' | 'saved',
		'recommended' | 'title' | 'time' | 'rating' | 'recent'
	>;
	setViewSort: (
		view: 'discover' | 'saved',
		sort: 'recommended' | 'title' | 'time' | 'rating' | 'recent'
	) => void;
	readonly activeRecipeFilters: boolean;
	readonly statusAnnouncement: string;
	saveRecipe: (recipe: Recipe) => void;
	selectFacetOption: (optionId: string) => void;
	applyTagBadge: (tag: string, fromDetail?: boolean) => void;
	applyCuisineBadge: (cuisine: string, fromDetail?: boolean) => void;
	removeTagFilter: (tag: string) => void;
	clearCuisineFilter: () => void;
	announceRecipeFilter: (debounced?: boolean) => void;
	resolveRecipeDetailFallbackFocus: () => HTMLElement | null;
	resetRecipeFilters: () => void;
	shoppingRangeOpen: boolean;
	shoppingRangeStart: string;
	shoppingRangeEnd: string;
	shoppingRangePreset: PlannerRangePreset | '';
	readonly shoppingRangeError: string;
	setShoppingRangeToggleEl: (el: HTMLButtonElement | undefined) => void;
	setShoppingRangeFormEl: (el: HTMLFormElement | undefined) => void;
	toggleShoppingRangePicker: (now?: Date) => void;
	closeShoppingRangePicker: (restoreFocus?: boolean) => void;
	applyShoppingRangePreset: (preset: PlannerRangePreset, now?: Date) => void;
	shopPlannerDefault: (now?: Date) => void;
	readonly shoppingRangeMealCount: number;
	submitShoppingRange: (event?: SubmitEvent, now?: Date) => void | Promise<void>;
	menusPanelOpen: boolean;
	menuStartDateDraft: string;
	menuStartDateTouched: boolean;
	menuApplyMode: 'keep' | 'replace';
	menuApplyError: string;
	pickerTab: 'recipes' | 'menus';
	toggleMenusPanel: (now?: Date) => void;
	applySavedMenu: (
		menu: MealMenu,
		options?: {
			startDate?: string;
			mode?: 'keep' | 'replace';
			closePicker?: boolean;
			now?: Date;
		}
	) => void;
	sessionPickerServings: number | null;
	readonly pickerServingsDraft: string;
	readonly pickerServingsError: string;
	setPickerServingsInputEl: (el: HTMLInputElement | undefined) => void;
	setSessionPickerServings: (value: number | string | null) => void;
	stepSessionPickerServings: (delta: -1 | 1) => void;
	resetSessionPickerServings: () => void;
	weekServingsOpen: boolean;
	weekServingsDraft: number | null;
	readonly weekServingsError: string;
	readonly uncompletedVisibleWeekMealCount: number;
	setWeekServingsToggleEl: (el: HTMLButtonElement | undefined) => void;
	setWeekServingsFormEl: (el: HTMLFormElement | undefined) => void;
	toggleWeekServingsPicker: () => void;
	closeWeekServingsPicker: (restoreFocus?: boolean) => void;
	applyWeekServingsPreset: (servings: number) => void;
	stepWeekServingsDraft: (delta: -1 | 1) => void;
	submitWeekServings: (event?: SubmitEvent, now?: Date) => void | Promise<void>;
	readonly clearableVisibleWeekEntries: ReturnType<typeof plannerMod.scheduledMealsForWeek>;
	clearVisibleWeek: (now?: Date) => void;
	clearPlannerDay: (dayKey: string, now?: Date) => void;
	shareMealPlan: () => Promise<void>;
	expandActiveShoppingRange: (now?: Date) => void;
	readonly mealPlanScopeBar: ReturnType<typeof workflowsMod.deriveMealPlanScopeBarState>;
	shoppingSourceLabel: (sourceKey?: string) => string;
	readonly cookingMealId: string;
	readonly cookingServingsError: string;
	readonly leftoverError: string;
	readonly effectiveCookMaxServings: number;
	readonly rankedPickerRecipes: Recipe[];
	readonly savedFilterCounts: Map<string, number>;
	readonly statusVersion: number;
	initKitchenSyncForTest: (initialUser: User, baseline: AppState, etag?: string) => void;
};

const DialogCloseButtonServer = loadSvelteServerComponent(
	compileSvelteServer(
		readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8'),
		'src/lib/components/DialogCloseButton.svelte'
	),
	{
		svelte,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod
	},
	{ Boolean, Object },
	'DialogCloseButton.svelte'
);
const dialogCloseButtonModule = componentModule(DialogCloseButtonServer);

const ModalDialogServer = loadSvelteServerComponent(
	compileSvelteServer(
		readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
		'src/lib/components/ModalDialog.svelte'
	),
	{
		svelte,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/DialogCloseButton.svelte': dialogCloseButtonModule,
		'#lib/focus.ts': defaultFocusStub,
		'#lib/motion.ts': defaultMotionStub
	},
	{ Boolean, Object },
	'ModalDialog.svelte'
);
const modalDialogModule = componentModule(ModalDialogServer);

const StatusRegionServer = loadSvelteServerComponent(
	compileSvelteServer(
		readFileSync('src/lib/components/StatusRegion.svelte', 'utf8'),
		'src/lib/components/StatusRegion.svelte'
	),
	{
		svelte,
		'@lucide/svelte': iconProxy,
		'#lib/focus.ts': defaultFocusStub,
		'#lib/motion.ts': defaultMotionStub,
		'#lib/status.ts': statusMod
	},
	{ Boolean, Math, Object, Promise },
	'StatusRegion.svelte'
);
const statusRegionModule = componentModule(StatusRegionServer);

function createModuleMap(mode: 'server' | 'client-script' = 'client-script') {
	const regionMod = mode === 'server' ? statusRegionModule : noopComponentModule;
	return createPageModulePreset(
		{
			svelte,
			'#lib/focus.ts': {
				...focusMod,
				activeFocusedElement: () => {
					const doc = (
						globalThis as {
							document?: { activeElement?: unknown; body?: unknown; documentElement?: unknown };
						}
					).document;
					const active = doc?.activeElement ?? null;
					if (!active || active === doc?.body || active === doc?.documentElement) return null;
					return active;
				},
				focusTrap: () => ({}),
				busyAction: () => ({}),
				focusHandoff: () => ({})
			},
			'#lib/components/DialogCloseButton.svelte': dialogCloseButtonModule,
			'#lib/components/DisclosureButton.svelte': noopComponentModule,
			'#lib/components/ModalDialog.svelte': modalDialogModule,
			'#lib/components/StatusRegion.svelte': regionMod,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			},
			'#lib/voice-capture.ts': {
				...voiceCaptureMod,
				VoiceCapture: class {
					cancel() {}
					discard() {}
					stop() {}
					hasRetainedAudio = false;
				}
			},
			'#lib/search-picker.ts': searchPickerMod,
			'./StatusRegion.svelte': regionMod
		},
		{ mode }
	);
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

function renderPlannerHtml(
	setup: (api: PlannerHarnessApi) => void,
	customDate?: unknown,
	options?: { withFormField?: boolean; moduleOverrides?: Record<string, unknown> }
) {
	statusMod.resetStatus();
	const modMap = createModuleMap('server');
	modMap['#lib/components/PantryView.svelte'] = componentModule(pantryViewServer);
	modMap['#lib/components/ShoppingView.svelte'] = componentModule(shoppingViewServer);
	if (options?.withFormField) {
		modMap['#lib/components/FormField.svelte'] = formFieldModule;
	}
	if (options?.moduleOverrides) {
		Object.assign(modMap, options.moduleOverrides);
	}
	let captured!: PlannerHarnessApi;
	const PageServer = loadSvelteServerComponent(
		serverJs,
		modMap,
		{
			Date: customDate ?? Date,
			Intl,
			Map,
			Set,
			WeakSet,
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
			CSS: { escape: (value: string) => value },
			document: { querySelector: () => null },
			window: { location: { assign: () => {}, reload: () => {} } },
			navigator: { onLine: true },
			__onPlannerInit: (api: PlannerHarnessApi) => {
				captured = api;
				api.page = 'planner';
				setup(api);
			}
		},
		'src/routes/+page.svelte'
	);
	const rendered = render(PageServer, {
		props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
	});
	return { html: rendered.body, api: captured };
}

function createReactivePlanner(options?: {
	fetch?: typeof fetch;
	onLine?: boolean;
	mobileViewport?: boolean;
	querySelector?: (selector: string) => unknown;
	customDate?: unknown;
	moduleOverrides?: Record<string, unknown>;
}) {
	const modMap = createModuleMap('client-script');
	if (options?.moduleOverrides) {
		Object.assign(modMap, options.moduleOverrides);
	}
	let api!: PlannerHarnessApi;
	const assignedUrls: string[] = [];
	const popups: Array<{ location: { href: string }; closed: boolean; close: () => void }> = [];
	const downloads: Array<{ filename: string; content: string; type: string }> = [];
	const blobUrls = new Map<string, { content: string; type: string }>();
	let blobSeq = 0;
	const aiRequests: Record<string, unknown>[] = [];
	let aiResponse: butlerChatMod.ButlerChatResult = { reply: 'Ready.', commands: [] };
	const storage = makeMemoryStorage();
	const mockDocument = {
		body: { id: 'body' },
		documentElement: {
			id: 'html',
			dataset: {},
			classList: { toggle: () => {} }
		},
		activeElement: null as unknown,
		querySelector: (selector: string) => options?.querySelector?.(selector) ?? null,
		getElementById: () => null,
		createElement: (tag: string) => {
			const anchor = {
				tag,
				href: '',
				download: '',
				click: () => {
					const payload = blobUrls.get(anchor.href);
					downloads.push({
						filename: anchor.download,
						content: payload?.content ?? '',
						type: payload?.type ?? ''
					});
				}
			};
			return anchor;
		}
	};
	mockDocument.activeElement = mockDocument.body;
	modMap['#lib/focus.ts'] = {
		...focusMod,
		activeFocusedElement: () => {
			const active = mockDocument.activeElement;
			if (!active || active === mockDocument.body || active === mockDocument.documentElement) {
				return null;
			}
			return active;
		},
		focusTrap: () => ({}),
		busyAction: () => ({}),
		focusHandoff: () => ({})
	};
	const navigatorState: Record<string, unknown> & {
		onLine: boolean;
		share?: (data: { title?: string; text?: string }) => Promise<void>;
		canShare?: (data?: { title?: string; text?: string }) => boolean;
		clipboard?: { writeText?: (text: string) => Promise<void> };
	} = {
		onLine: options?.onLine ?? true
	};
	let mobileViewport = Boolean(options?.mobileViewport);
	let fetchImpl: typeof fetch =
		options?.fetch ??
		(async (input: unknown, init?: RequestInit) => {
			const path = String(input);
			if (path === '/api/export') {
				return new Response(
					JSON.stringify({
						exportedAt: '2026-11-24T18:00:00.000Z',
						user: api?.user ?? undefined,
						state: api ? JSON.parse(JSON.stringify(api.kitchen)) : dataMod.createNewUserState()
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json' }
					}
				);
			}
			if (path.startsWith('/api/models')) {
				return new Response(
					JSON.stringify({
						providers: [
							{
								id: 'openai',
								name: 'OpenAI',
								models: [{ id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' }]
							}
						]
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json' }
					}
				);
			}
			if (path === '/api/ai') {
				if (typeof init?.body === 'string') {
					aiRequests.push(JSON.parse(init.body) as Record<string, unknown>);
				}
				return new Response(JSON.stringify(aiResponse), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		});
	class RecordedBlob {
		readonly textContent: string;
		readonly type: string;
		constructor(parts: Array<unknown> = [], init?: { type?: string }) {
			this.textContent = parts.map((part) => String(part)).join('');
			this.type = init?.type ?? '';
		}
		async text() {
			return this.textContent;
		}
	}
	const customUrl = Object.assign(
		function URLProxy(input: string | URL, base?: string | URL) {
			return new URL(input, base);
		},
		{
			canParse: URL.canParse?.bind(URL),
			parse: URL.parse?.bind(URL),
			createObjectURL: (blob: unknown) => {
				const token = `blob:test-${++blobSeq}`;
				const recorded = blob as RecordedBlob;
				blobUrls.set(token, {
					content: typeof recorded?.textContent === 'string' ? recorded.textContent : '',
					type: typeof recorded?.type === 'string' ? recorded.type : ''
				});
				return token;
			},
			revokeObjectURL: (url: string) => {
				blobUrls.delete(url);
			}
		}
	);
	statusMod.resetStatus();
	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'src/routes/+page.svelte',
		allowlist: modMap,
		globals: {
			Date: options?.customDate ?? Date,
			Intl,
			Map,
			Set,
			WeakSet,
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
			Blob: RecordedBlob,
			CSS: { escape: (value: string) => value },
			Promise,
			URL: customUrl,
			Response,
			Request,
			AbortController,
			AbortSignal,
			crypto,
			console,
			setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: storage,
			navigator: navigatorState,
			document: mockDocument,
			window: {
				location: {
					assign: (url: string) => assignedUrls.push(url),
					reload: () => {}
				},
				open: (url: string) => {
					const popup = {
						location: { href: url },
						closed: false,
						close() {
							popup.closed = true;
						}
					};
					popups.push(popup);
					return popup;
				},
				addEventListener: () => {},
				removeEventListener: () => {},
				scrollTo: () => {},
				matchMedia: (query: string) => ({
					matches: mobileViewport && (query.includes('900px') || query.includes('650px')),
					media: query,
					addEventListener: () => {},
					removeEventListener: () => {}
				}),
				getComputedStyle: () => ({
					scrollPaddingInlineStart: '16px',
					scrollPaddingLeft: '16px'
				})
			},
			fetch: (...args: Parameters<typeof fetch>) => fetchImpl(...args),
			__onPlannerInit: (instance: PlannerHarnessApi) => {
				api = instance;
			}
		}
	});
	const disposeEffect = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	const dispose = () => {
		disposeEffect();
		statusMod.resetStatus();
	};
	return {
		api,
		assignedUrls,
		popups,
		downloads,
		aiRequests,
		setAiResponse: (next: butlerChatMod.ButlerChatResult) => {
			aiResponse = next;
		},
		navigatorState,
		setFetch: (next: typeof fetch) => {
			fetchImpl = next;
		},
		setMobileViewport: (next: boolean) => {
			mobileViewport = next;
		},
		storage,
		mockDocument,
		dispose
	};
}
const rawPantryViewSource = readFileSync('src/lib/components/PantryView.svelte', 'utf8');
const pantryViewServerJs = compileSvelteServer(
	rawPantryViewSource,
	'src/lib/components/PantryView.svelte'
);

const rawShoppingViewSource = readFileSync('src/lib/components/ShoppingView.svelte', 'utf8');
const shoppingViewServerJs = compileSvelteServer(
	rawShoppingViewSource,
	'src/lib/components/ShoppingView.svelte'
);

const formFieldServerJs = compileSvelteServer(
	readFileSync('src/lib/components/FormField.svelte', 'utf8'),
	'src/lib/components/FormField.svelte'
);
const FormFieldServer = loadSvelteServerComponent(
	formFieldServerJs,
	{
		'#lib/form-validation.ts': formValidationMod
	},
	{
		Boolean,
		Object
	},
	'FormField.svelte'
);
const formFieldModule = componentModule(FormFieldServer);

function loadChildViewServer(compiledJs: string, label: string) {
	return loadSvelteServerComponent(
		compiledJs,
		createModuleMap('server'),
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
			encodeURIComponent
		},
		label
	);
}

const pantryViewServer = loadChildViewServer(pantryViewServerJs, 'PantryView');
const shoppingViewServer = loadChildViewServer(shoppingViewServerJs, 'ShoppingView');

test('unmodified +page.svelte compiles cleanly and avoids linear recipe scans and per-item toLocaleDateString in planner', () => {
	const compiled = compile(rawPageSource, {
		filename: 'src/routes/+page.svelte',
		generate: 'server'
	});
	assert.equal(compiled.warnings.length, 0);

	const plannerStart = rawPageSource.indexOf("{:else if page === 'planner'}");
	const shoppingStart = rawPageSource.indexOf("{:else if page === 'shopping'}");
	assert.notEqual(plannerStart, -1);
	assert.notEqual(shoppingStart, -1);
	const plannerMarkup = rawPageSource.slice(plannerStart, shoppingStart);

	// Calendar slots and cooked history should not run linear recipes.find or per-row toLocaleDateString.
	const gridStart = plannerMarkup.indexOf('class="calendar-grid"');
	assert.notEqual(gridStart, -1);
	const gridAndHistory = plannerMarkup.slice(gridStart);
	assert.equal(gridAndHistory.includes('recipes.find'), false);
	assert.equal(gridAndHistory.includes('toLocaleDateString'), false);
});

test('planner partitions 1,000 meals and 250 recipes in one meal pass with slot grouping and zero linear recipe finds', () => {
	let mealIterations = 0;
	let recipeFindCalls = 0;
	let toLocaleDateCalls = 0;
	let getFullYearCalls = 0;

	class CountingDate extends Date {
		override getFullYear(): number {
			getFullYearCalls++;
			return super.getFullYear();
		}
		override toLocaleDateString(
			locales?: Intl.LocalesArgument,
			options?: Intl.DateTimeFormatOptions
		): string {
			toLocaleDateCalls++;
			return super.toLocaleDateString(locales, options);
		}
	}

	const recipes = Array.from({ length: MAX_RECIPES }, (_, index) =>
		makeRecipe(`r-${index}`, `Dish ${index}`)
	);
	Object.defineProperty(recipes, 'find', {
		value: () => {
			recipeFindCalls++;
			throw new Error('planner should resolve recipes through recipesById instead of recipes.find');
		}
	});

	const nov16LocalNoonIso = new Date(2026, 10, 16, 12, 0, 0).toISOString();

	const { html, api } = renderPlannerHtml((planner) => {
		const weekDays = planner.week.map((day) => planner.dateKey(day));
		const baseMeals: Meal[] = [
			{
				id: 'slot-b1',
				date: weekDays[0],
				slot: 'Breakfast',
				recipeId: 'r-1',
				servings: 2
			},
			{
				id: 'slot-b2',
				date: weekDays[0],
				slot: 'Breakfast',
				recipeId: 'r-2',
				servings: 3,
				completedAt: nov16LocalNoonIso
			},
			{
				id: 'slot-d1',
				date: weekDays[3],
				slot: 'Dinner',
				recipeId: 'r-4',
				servings: 4
			}
		];
		for (let i = baseMeals.length; i < 1000; i++) {
			baseMeals.push({
				id: `hist-${i}`,
				date: '2026-10-01',
				slot: 'Dinner',
				recipeId: `r-${i % MAX_RECIPES}`,
				servings: 2,
				completedAt: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString()
			});
		}
		const trackedMeals = new Proxy(baseMeals, {
			get(target, prop, receiver) {
				if (prop === Symbol.iterator) {
					return function* () {
						mealIterations++;
						yield* target;
					};
				}
				if (prop === 'filter' || prop === 'some') {
					throw new Error(`planner should not scan kitchen.meals.${String(prop)} during render`);
				}
				return Reflect.get(target, prop, receiver);
			}
		});
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals: trackedMeals
		};
	}, CountingDate);

	assert.equal(mealIterations, 1, 'kitchen.meals should be scanned once per planner render');
	assert.equal(recipeFindCalls, 0, 'recipes.find should never be called in planner render');
	// Only the two week-range bounds in the toolbar heading use toLocaleDateString.
	assert.equal(toLocaleDateCalls, 2);
	// setup called dateKey 7 times; render called dateKey once for todayKey and once per day (7) = 15 total.
	assert.equal(getFullYearCalls, 15);

	const mondayKey = api.dateKey(api.week[0]);
	const thursdayKey = api.dateKey(api.week[3]);
	assert.deepEqual(
		Array.from(api.mealsByDateSlot.get(api.mealSlotKey(mondayKey, 'Breakfast')) ?? [], (m) => m.id),
		['slot-b1', 'slot-b2']
	);
	assert.deepEqual(
		Array.from(api.mealsByDateSlot.get(api.mealSlotKey(thursdayKey, 'Dinner')) ?? [], (m) => m.id),
		['slot-d1']
	);

	assert.match(html, /Dish 1/);
	assert.match(html, /Dish 2/);
	assert.match(html, /Dish 4/);
	assert.match(html, /Cooked Nov 16/);
	assert.match(html, />998 meals</);
	assert.equal((html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 20);
	assert.match(html, />Show more<\/button>/);
});

test('planner formats completed meal badges in the active local timezone across UTC midnight', () => {
	const earlyUtcIso = '2026-11-16T00:30:00.000Z';
	const lateUtcIso = '2026-11-16T23:30:00.000Z';
	const badgeFormatter = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });
	const expectedEarlyBadge = `Cooked ${badgeFormatter.format(Date.parse(earlyUtcIso))}`;
	const expectedLateBadge = `Cooked ${badgeFormatter.format(Date.parse(lateUtcIso))}`;

	const recipes = [makeRecipe('r-early', 'Early Toast'), makeRecipe('r-late', 'Late Ramen')];
	const { html } = renderPlannerHtml((planner) => {
		const weekDays = planner.week.map((day) => planner.dateKey(day));
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals: [
				{
					id: 'utc-midnight-early',
					date: weekDays[0],
					slot: 'Breakfast',
					recipeId: 'r-early',
					servings: 1,
					completedAt: earlyUtcIso
				},
				{
					id: 'utc-midnight-late',
					date: weekDays[1],
					slot: 'Dinner',
					recipeId: 'r-late',
					servings: 2,
					completedAt: lateUtcIso
				}
			]
		};
	});

	assert.ok(
		html.includes(expectedEarlyBadge),
		`expected early UTC timestamp badge '${expectedEarlyBadge}' in planner HTML`
	);
	assert.ok(
		html.includes(expectedLateBadge),
		`expected late UTC timestamp badge '${expectedLateBadge}' in planner HTML`
	);
});

test('completedMeals sorts descending, skips missing recipes before slicing, and guards malformed completedAt values', () => {
	const recipes = Array.from({ length: 25 }, (_, index) =>
		makeRecipe(`rec-${index}`, `Meal Title ${String(index).padStart(2, '0')}`)
	);

	const meals: Meal[] = [];
	// Add 3 orphaned completed meals with the newest timestamps so they sit inside the top 20 of completedMeals.
	for (let orphan = 0; orphan < 3; orphan++) {
		meals.push({
			id: `orphan-${orphan}`,
			date: '2026-11-20',
			slot: 'Dinner',
			recipeId: `deleted-recipe-${orphan}`,
			servings: 2,
			completedAt: `2026-11-21T23:5${orphan}:00.000Z`
		});
	}
	// Add 22 valid completed meals in scrambled order, including one malformed completedAt string.
	const validIndices = [
		5, 19, 0, 12, 21, 3, 14, 8, 1, 17, 20, 10, 2, 15, 6, 18, 11, 4, 16, 7, 13, 9
	];
	for (const index of validIndices) {
		meals.push({
			id: `valid-${index}`,
			date: '2026-11-18',
			slot: 'Lunch',
			recipeId: `rec-${index}`,
			servings: 2,
			leftoverServings: index === 21 ? 1 : 0,
			completedAt:
				index === 0
					? 'malformed-timestamp'
					: `2026-11-${String((index % 20) + 1).padStart(2, '0')}T18:00:00.000Z`
		});
	}

	const { html, api } = renderPlannerHtml((planner) => {
		// Also place an orphaned meal and a malformed-timestamp cooked meal in the active calendar week.
		const todayKey = planner.dateKey(planner.week[0]);
		meals.push(
			{
				id: 'calendar-orphan',
				date: todayKey,
				slot: 'Breakfast',
				recipeId: 'missing-calendar-recipe',
				servings: 2
			},
			{
				id: 'calendar-bad-date',
				date: todayKey,
				slot: 'Dinner',
				recipeId: 'rec-24',
				servings: 2,
				completedAt: 'not-a-valid-date'
			}
		);
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals
		};
	});

	// Total completedMeals includes 3 orphaned + 22 valid + 1 calendar-bad-date = 26.
	assert.equal(api.completedMeals.length, 26);
	assert.match(html, />26 meals</);

	// Verify descending completedAt sort order.
	for (let i = 1; i < api.completedMeals.length; i++) {
		const prev = api.completedMeals[i - 1].completedAt ?? '';
		const curr = api.completedMeals[i].completedAt ?? '';
		assert.ok(prev.localeCompare(curr) >= 0, `expected ${prev} >= ${curr}`);
	}

	// Renderable completed meals exclude the 3 orphaned entries (23 renderable), so initial slice still has a full 20 rows.
	assert.equal(api.renderableCompletedMeals.length, 23);
	assert.equal(api.visibleCompletedMeals.length, 20);
	assert.equal((html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 20);
	assert.equal(html.includes('deleted-recipe-'), false);
	assert.equal(html.includes('missing-calendar-recipe'), false);

	// Malformed completedAt strings render safe fallbacks without throwing RangeError.
	assert.match(html, /<small class="cooked-badge[^"]*">Cooked<\/small>/);
	assert.match(html, /Unknown date · 2\s+servings/);
	assert.match(html, />Show more<\/button>/);

	// When total completedMeals > 20 (22) but renderable rows <= 20 (19), header shows 22 meals and hides Show more.
	const belowThreshold = renderPlannerHtml((planner) => {
		const mixedMeals: Meal[] = [
			...Array.from({ length: 3 }, (_, i) => ({
				id: `missing-${i}`,
				date: '2026-11-20',
				slot: 'Dinner',
				recipeId: `nonexistent-${i}`,
				servings: 2,
				completedAt: `2026-11-21T20:0${i}:00.000Z`
			})),
			...Array.from({ length: 19 }, (_, i) => ({
				id: `present-${i}`,
				date: '2026-11-19',
				slot: 'Dinner',
				recipeId: `rec-${i}`,
				servings: 2,
				completedAt: `2026-11-${String(i + 1).padStart(2, '0')}T18:00:00.000Z`
			}))
		];
		planner.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals: mixedMeals
		};
	});
	assert.match(belowThreshold.html, />22 meals</);
	assert.equal((belowThreshold.html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 19);
	assert.equal(belowThreshold.html.includes('>Show more</button>'), false);
});

test('incremental history slicing reveals 20 rows per click, preserves limit across edits, and resets on logout and deleteAccount', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipes = Array.from({ length: 10 }, (_, i) => makeRecipe(`r-${i}`, `Recipe ${i}`));
		const meals: Meal[] = Array.from({ length: 45 }, (_, i) => ({
			id: `m-${i}`,
			date: '2026-11-10',
			slot: 'Dinner',
			recipeId: `r-${i % 10}`,
			servings: 4,
			leftoverServings: i === 25 ? 2 : 0,
			completedAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString()
		}));
		// Include 2 orphaned meals at the very top to confirm reactive slicing still yields 20 -> 40 -> 45.
		meals.push(
			{
				id: 'orphan-a',
				date: '2026-11-11',
				slot: 'Dinner',
				recipeId: 'missing-a',
				servings: 2,
				completedAt: '2026-12-01T10:00:00.000Z'
			},
			{
				id: 'orphan-b',
				date: '2026-11-11',
				slot: 'Lunch',
				recipeId: 'missing-b',
				servings: 2,
				completedAt: '2026-12-01T11:00:00.000Z'
			}
		);

		api.page = 'planner';
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes,
			meals
		};

		assert.equal(api.completedMeals.length, 47);
		assert.equal(api.renderableCompletedMeals.length, 45);
		assert.equal(api.cookedHistoryLimit, 20);
		assert.equal(api.visibleCompletedMeals.length, 20);
		assert.equal(api.visibleCompletedMeals[0].id, 'm-44');
		assert.equal(api.visibleCompletedMeals[19].id, 'm-25');

		// First "Show more" click reveals 20 older rows (40 total).
		api.showMoreHistory();
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);
		assert.equal(api.visibleCompletedMeals[39].id, 'm-5');

		// Leftover and rating edits preserve the expanded 40-row limit.
		const mealWithLeftovers = api.visibleCompletedMeals.find((m) => m.id === 'm-25')!;
		assert.equal(mealWithLeftovers.leftoverServings, 2);
		api.useLeftovers(mealWithLeftovers);
		assert.equal(mealWithLeftovers.leftoverServings, 0);
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);

		const targetRecipe = api.recipesById.get('r-0')!;
		api.rateRecipe(targetRecipe, 5);
		assert.equal(api.recipesById.get('r-0')?.rating, 5);
		assert.equal(api.cookedHistoryLimit, 40);
		assert.equal(api.visibleCompletedMeals.length, 40);

		// Second "Show more" click reveals remaining 5 rows (limit 60, 45 visible).
		api.showMoreHistory();
		assert.equal(api.cookedHistoryLimit, 60);
		assert.equal(api.visibleCompletedMeals.length, 45);
		assert.equal(api.visibleCompletedMeals[44].id, 'm-0');

		// Verify SSR hides "Show more" once cookedHistoryLimit >= renderableCompletedMeals.length.
		const expandedRender = renderPlannerHtml((planner) => {
			planner.kitchen = { ...dataMod.createNewUserState(), recipes, meals };
			planner.cookedHistoryLimit = 60;
		});
		assert.equal((expandedRender.html.match(/class="cooked-history-row[\s"]/g) ?? []).length, 45);
		assert.equal(expandedRender.html.includes('>Show more</button>'), false);

		// Local logout resets cookedHistoryLimit back to 20.
		api.user = {
			id: 'u-1',
			name: 'Alex',
			email: 'alex@example.test',
			householdId: 'h-1'
		};
		await api.logout();
		assert.equal(api.cookedHistoryLimit, 20);

		// Managed-auth logout also resets cookedHistoryLimit back to 20.
		api.cookedHistoryLimit = 60;
		api.runtimeAuthMode = 'oidc';
		api.runtimeLogoutUrl = 'https://idp.example.test/logout';
		api.authMetadataLoaded = true;
		await api.logout();
		assert.equal(api.cookedHistoryLimit, 20);
		assert.deepEqual(harness.assignedUrls, ['https://idp.example.test/logout']);

		// deleteAccount resets cookedHistoryLimit back to 20.
		api.runtimeAuthMode = 'local';
		api.cookedHistoryLimit = 40;
		api.user = {
			id: 'u-2',
			name: 'Sam',
			email: 'sam@example.test',
			householdId: 'h-2'
		};
		api.deletePassword = 'valid-password';
		await api.deleteAccount({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(api.cookedHistoryLimit, 20);
	} finally {
		harness.dispose();
	}
});

test('editing a planned meal updates mealsByDateSlot reactively', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-move', 'Moveable Pasta');
		const monday = api.dateKey(api.week[0]);
		const wednesday = api.dateKey(api.week[2]);
		const meal: Meal = {
			id: 'meal-move',
			date: monday,
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: [meal]
		};

		assert.equal(api.mealsByDateSlot.get(api.mealSlotKey(monday, 'Lunch'))?.length, 1);
		assert.equal(api.mealsByDateSlot.get(api.mealSlotKey(wednesday, 'Dinner')), undefined);

		api.editPlannedMeal(api.kitchen.meals[0]);
		api.setPlannedDraft(wednesday, 'Dinner', 4);
		api.saveMealChanges();

		assert.equal(api.mealsByDateSlot.get(api.mealSlotKey(monday, 'Lunch')), undefined);
		const moved = api.mealsByDateSlot.get(api.mealSlotKey(wednesday, 'Dinner'));
		assert.equal(moved?.length, 1);
		assert.equal(moved?.[0].servings, 4);
	} finally {
		harness.dispose();
	}
});

test('addMeal and saveMealChanges reject nonexistent rollover calendar dates inline before mutating meals', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		let focusedCount = 0;
		api.dialogFormEl = {
			querySelector: () => ({
				closest: () => null,
				scrollIntoView: () => {},
				focus: () => {
					focusedCount += 1;
				}
			})
		} as unknown as HTMLFormElement;

		const recipe = makeRecipe('r-calendar', 'Calendar Soup');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: []
		};

		// 1. Scheduling with nonexistent rollover dates (both past and future) fails inline and keeps meals empty
		let nextLeapYear = new Date().getFullYear() + 1;
		while (nextLeapYear % 4 !== 0 || (nextLeapYear % 100 === 0 && nextLeapYear % 400 !== 0)) {
			nextLeapYear += 1;
		}
		const nonLeapYear = nextLeapYear + 1;
		const validFutureLeapDate = `${nextLeapYear}-02-29`;

		api.planRecipe(recipe);
		await svelte.tick();
		for (const rolloverDate of [
			'2026-02-29',
			`${nonLeapYear}-02-29`,
			`${nonLeapYear}-04-31`,
			`${nonLeapYear}-11-31`
		]) {
			api.mealDate = rolloverDate;
			await api.addMeal();
			assert.equal(api.modal, 'plan');
			assert.equal(api.kitchen.meals.length, 0);
			assert.match(api.mealDateError, /valid calendar date/);
		}
		assert.equal(focusedCount, 4);

		// Valid future leap-year date schedules cleanly under #166's minDate guard
		api.mealDate = validFutureLeapDate;
		await api.addMeal();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].date, validFutureLeapDate);

		// 2. Updating a scheduled meal with a rollover date fails inline without mutating the meal
		api.editPlannedMeal(api.kitchen.meals[0]);
		await svelte.tick();
		api.setPlannedDraft(`${nonLeapYear}-02-29`, 'Dinner', 4);
		await api.saveMealChanges();
		assert.equal(api.modal, 'editMeal');
		assert.equal(api.kitchen.meals[0].date, validFutureLeapDate);
		assert.match(api.mealDateError, /valid calendar date/);
		assert.equal(focusedCount, 5);
	} finally {
		harness.dispose();
	}
});

test('choosing a recipe for a planner slot keeps valid servings above 24', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-large-pot', 'Large Pot Pasta');
		recipe.servings = 250;
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const scheduledDate = api.dateKey(tomorrow);
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [recipe], meals: [] };

		api.openRecipePicker({ date: scheduledDate, slot: 'Lunch' });
		api.choosePickedRecipe(recipe);

		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].date, scheduledDate);
		assert.equal(api.kitchen.meals[0].slot, 'Lunch');
		assert.equal(api.kitchen.meals[0].recipeId, recipe.id);
		assert.equal(api.kitchen.meals[0].servings, 250);
	} finally {
		harness.dispose();
	}
});

test('meal handlers enforce slot guards, focus invalid fields, and reset post-schedule UI state cleanly', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setMobileViewport } = harness;
		const recipe = makeRecipe('r-schedule', 'Roasted Squash');
		recipe.servings = 2;
		recipe.ingredients = [{ name: 'butternut squash', quantity: 2, unit: 'each' }];
		const otherRecipe = makeRecipe('r-other', 'Herb Focaccia');
		const monday = api.dateKey(api.week[0]);
		const friday = api.dateKey(api.week[4]);
		const nextWeekMondayDate = new Date(api.week[0]);
		nextWeekMondayDate.setDate(nextWeekMondayDate.getDate() + 7);
		const nextMonday = api.dateKey(nextWeekMondayDate);
		const nextWeekFridayDate = new Date(nextWeekMondayDate);
		nextWeekFridayDate.setDate(nextWeekFridayDate.getDate() + 4);
		const nextFriday = api.dateKey(nextWeekFridayDate);
		const twoWeeksMondayDate = new Date(nextWeekMondayDate);
		twoWeeksMondayDate.setDate(twoWeeksMondayDate.getDate() + 7);
		const twoWeeksMonday = api.dateKey(twoWeeksMondayDate);
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [],
			recipes: [recipe, otherRecipe],
			meals: [],
			shopping: []
		};

		let focusedCount = 0;
		const fakeForm = {
			querySelector: () => ({
				closest: () => null,
				scrollIntoView: () => {},
				focus: () => {
					focusedCount += 1;
				}
			})
		} as unknown as HTMLFormElement;
		api.dialogFormEl = fakeForm;

		// 1. Invalid slot in choosePickedRecipe skips direct scheduling and opens the plan modal on Dinner.
		api.page = 'discover';
		api.openRecipePicker({ date: friday, slot: 'Brunch' });
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'plan');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.pickingForSlot, false);
		assert.equal(api.selected, null);
		assert.equal(api.plannedRecipe?.id, recipe.id);

		// 2. Invalid slot in addMeal is ignored without mutating meals or closing the modal.
		api.mealSlot = 'Snack';
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'plan');

		// 3. Invalid date/servings in addMeal marks formSubmitted and focuses the first invalid control.
		api.mealSlot = 'Dinner';
		api.mealDate = '';
		api.plannedServings = 0;
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.formSubmitted, true);
		assert.equal(api.modal, 'plan');
		assert.equal(focusedCount, 1);

		// 4. Valid addMeal updates meals synchronously, clears selection/dialog state, navigates to planner,
		// and sets pendingPlannerScrollDate before page='planner' so target-day scroll is not cancelled.
		const scrolledLefts: number[] = [];
		setMobileViewport(true);
		const todayDate = api.dateKey(new Date());
		const targetScrollDate = friday > todayDate ? friday : nextFriday;
		const initialScheduledWeek = targetScrollDate === friday ? monday : nextMonday;
		const movedScheduledMonday = targetScrollDate === friday ? nextMonday : twoWeeksMonday;
		api.calendarGrid = {
			isConnected: true,
			clientLeft: 0,
			scrollLeft: 0,
			scrollWidth: 2460,
			clientWidth: 390,
			getBoundingClientRect: () => ({ left: 0 }),
			querySelectorAll: () => [
				{ dataset: { date: todayDate }, getBoundingClientRect: () => ({ left: 16 }) },
				{ dataset: { date: targetScrollDate }, getBoundingClientRect: () => ({ left: 1060 }) }
			],
			querySelector: () => ({
				dataset: { date: todayDate },
				getBoundingClientRect: () => ({ left: 16 })
			}),
			scrollTo: ({ left }: { left: number }) => {
				scrolledLefts.push(left);
			}
		} as unknown as HTMLDivElement;

		api.page = 'discover';
		api.editingShoppingId = 'stale-shopping-item';
		api.selectedMealServings = 6;
		api.selectedDetailTab = 'nutrition';
		api.mealDate = targetScrollDate;
		api.mealSlot = 'Breakfast';
		api.plannedServings = 3;

		const addPromise = api.addMeal();
		// Synchronous state updates happen before any microtask yield, including #97's weekly shopping scope creation.
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].date, targetScrollDate);
		assert.equal(api.kitchen.meals[0].slot, 'Breakfast');
		assert.equal(api.kitchen.meals[0].servings, 3);
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, sourceKey }) => ({ name, quantity, sourceKey })),
			[{ name: 'butternut squash', quantity: 3, sourceKey: `week:${initialScheduledWeek}` }]
		);
		assert.equal(api.formSubmitted, false);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.selected, null);
		assert.equal(api.plannedRecipe, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.selectedDetailTab, 'recipe');
		assert.equal(api.mealDate, '');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.plannedServings, 2);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, 'Meal scheduled.');
		await addPromise;
		await svelte.tick();
		await svelte.tick();
		assert.deepEqual(scrolledLefts, [1044]);

		// 5. saveMealChanges enforces slot guard + invalid-field focus, promotes sample meals and refreshes
		// both vacated and target weeks (#97), resets dialog state on valid save, and preserves selected/page.
		api.kitchen.meals[0].sample = true;
		const scheduledMeal = api.kitchen.meals[0];
		api.editingShoppingId = api.kitchen.shopping[0].id;
		api.page = 'recipes';
		api.selected = otherRecipe;
		api.selectedMealServings = 5;
		api.selectedDetailTab = 'nutrition';
		api.editPlannedMeal(scheduledMeal);
		api.setPlannedDraft(movedScheduledMonday, 'Midnight', 4);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].slot, 'Breakfast');
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft('', 'Lunch', null);
		await api.saveMealChanges();
		assert.equal(api.formSubmitted, true);
		assert.equal(focusedCount, 2);
		assert.equal(api.modal, 'editMeal');

		api.setPlannedDraft(movedScheduledMonday, 'Lunch', 5);
		void api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].date, movedScheduledMonday);
		assert.equal(api.kitchen.meals[0].slot, 'Lunch');
		assert.equal(api.kitchen.meals[0].servings, 5);
		assert.equal(api.kitchen.meals[0].sample, undefined);
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, sourceKey }) => ({ name, quantity, sourceKey })),
			[{ name: 'butternut squash', quantity: 5, sourceKey: `week:${movedScheduledMonday}` }]
		);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.editingMealId, '');
		assert.equal(api.mealDate, '');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.plannedServings, 2);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'recipes');
		assert.equal(api.selected?.id, otherRecipe.id);
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');

		// 6. choosePickedRecipe resets dialog/selection state, navigates to planner, populates target week
		// shopping (#97), and supports Undo (reconciling weekly shopping even if the meal was moved).
		api.openRecipePicker({ date: targetScrollDate, slot: 'Dinner' });
		api.page = 'recipes';
		api.selected = otherRecipe;
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(
			api.kitchen.shopping.find((item) => item.sourceKey === `week:${initialScheduledWeek}`)
				?.quantity,
			2
		);
		assert.equal(api.pickingForSlot, false);
		assert.equal(api.mealDate, '');
		assert.equal(api.mealSlot, 'Dinner');
		assert.equal(api.plannedServings, 2);
		assert.equal(api.selected, null);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, `${recipe.title} scheduled.`);
		assert.equal(typeof api.toastUndo, 'function');
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === `week:${monday}`),
			false
		);
	} finally {
		harness.dispose();
	}
});

test('marking a meal cooked keeps pantry deduction opt-in', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-cook', 'Weeknight Pasta');
		recipe.ingredients = [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		];
		const firstMeal: Meal = {
			id: 'meal-cook-1',
			date: '2026-11-23',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: recipe.servings
		};
		const secondMeal: Meal = {
			id: 'meal-cook-2',
			date: '2026-11-24',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: recipe.servings
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
			recipes: [recipe],
			meals: [firstMeal, secondMeal],
			shopping: [
				{
					id: 'checked-garlic',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: 'week:2026-11-23'
				}
			]
		};

		api.openCookDialog(firstMeal);
		assert.equal(api.deductPantry, false);

		await api.markMealCooked();
		assert.ok(api.kitchen.meals.find((item) => item.id === firstMeal.id)?.completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 4);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'checked-garlic')?.quantity, 2);
		assert.equal(api.deductPantry, false);

		api.openCookDialog(secondMeal);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		assert.equal(api.deductPantry, true);

		api.openCookDialog(secondMeal);
		assert.equal(api.deductPantry, false);

		api.deductPantry = true;
		await api.markMealCooked();
		assert.ok(api.kitchen.meals.find((item) => item.id === secondMeal.id)?.completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 3);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-garlic'),
			false
		);
		assert.equal(api.deductPantry, false);
	} finally {
		harness.dispose();
	}
});

test('plan dialog preserves open recipe on cancel and keeps selected null when opened from recipe picker', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const activeRecipe = makeRecipe('r-active', 'Active Pasta');
		const pickedRecipe = makeRecipe('r-picked', 'Picked Curry');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [activeRecipe, pickedRecipe],
			meals: []
		};

		// Plan from an open RecipeDetail, then cancel: selected stays open and plannedRecipe clears.
		api.openRecipeDetail(activeRecipe.id);
		api.planRecipe(activeRecipe, 6);
		assert.equal(api.modal, 'plan');
		assert.equal(api.selected?.id, activeRecipe.id);
		assert.equal(api.plannedRecipe?.id, activeRecipe.id);

		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected?.id, activeRecipe.id);
		assert.equal(api.plannedRecipe, null);

		// Open recipe picker from planner without slotTarget, choose recipe, then cancel: selected stays null.
		api.openRecipeDetail(null);
		api.openRecipePicker();
		assert.equal(api.modal, 'pickRecipe');
		assert.equal(api.selected, null);
		api.choosePickedRecipe(pickedRecipe);
		assert.equal(api.modal, 'plan');
		assert.equal(api.selected, null);
		assert.equal((api.plannedRecipe as Recipe | null)?.id, pickedRecipe.id);

		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.selected, null);
		assert.equal(api.plannedRecipe, null);

		// Confirming addMeal schedules plannedRecipe and closes open RecipeDetail.
		const todayKey = api.dateKey(new Date());
		api.openRecipeDetail(activeRecipe.id);
		api.planRecipe(activeRecipe, 5);
		api.setPlannedDraft(todayKey, 'Dinner', 5);
		await api.addMeal();
		assert.equal(api.modal, '');
		assert.equal(api.selected, null);
		assert.equal(api.plannedRecipe, null);
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].recipeId, activeRecipe.id);
		assert.equal(api.kitchen.meals[0].servings, 5);
	} finally {
		harness.dispose();
	}
});

test('direct recipe cook completion keeps pantry deduction opt-in and records Unscheduled history', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-direct-cook', 'Spontaneous Skillet');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
			meals: []
		};

		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.deductPantry, false);

		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0].slot, 'Unscheduled');
		assert.equal(api.kitchen.meals[0].servings, 4);
		assert.ok(api.kitchen.meals[0].completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 4);

		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(api.kitchen.pantry[0].quantity, 3);
	} finally {
		harness.dispose();
	}
});

test('replacing kitchen refreshes derived selected/plannedRecipe/recipeToDelete and clears removed recipe state', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const v1 = makeRecipe('r-sync', 'Initial Lemon Pasta');
		const keeper = makeRecipe('r-keep', 'Keeper Soup');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [v1, keeper],
			meals: []
		};

		// Open RecipeDetail and stack Plan dialog over it.
		api.openRecipeDetail(v1.id);
		api.planRecipe(v1, 4);
		const initialSelected = api.selected;
		assert.equal(initialSelected, api.kitchen.recipes[0]);
		assert.equal(initialSelected?.title, 'Initial Lemon Pasta');
		assert.equal(api.plannedRecipe, api.kitchen.recipes[0]);
		assert.equal(api.modal, 'plan');

		// Simulate kitchenSync / adoptKitchen / undo replacing kitchen with a fresh Recipe instance for the same ID.
		const v2: Recipe = { ...v1, title: 'Synced Lemon Pasta', servings: 6, rating: 5 };
		api.adoptKitchen({
			...dataMod.createNewUserState(),
			recipes: [v2, keeper],
			meals: []
		});
		assert.notEqual(api.selected, initialSelected);
		assert.equal(api.selected, api.kitchen.recipes[0]);
		assert.equal(api.selected?.title, 'Synced Lemon Pasta');
		assert.equal(api.selected?.servings, 6);
		assert.equal(api.selected?.rating, 5);
		assert.equal(api.plannedRecipe, api.kitchen.recipes[0]);
		assert.equal(api.modal, 'plan');

		// Simulate kitchen replacement where the open/planned recipe was deleted remotely: clears stale state and modal immediately.
		api.replaceKitchen({
			...dataMod.createNewUserState(),
			recipes: [keeper],
			meals: []
		});
		assert.equal(api.selectedId, null);
		assert.equal(api.selected, null);
		assert.equal(api.plannedRecipe, null);
		assert.equal(api.modal, '');

		// Direct reactive assignment to kitchen also reconciles via $effect.pre when client effects flush.
		api.openRecipeDetail(keeper.id);
		api.askDeleteRecipe(keeper);
		assert.equal((api.selected as Recipe | null)?.id, keeper.id);
		assert.equal(api.recipeToDelete?.id, keeper.id);
		assert.equal(api.modal, 'deleteRecipe');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [],
			meals: []
		};
		svelteClient.flush();
		assert.equal(api.selectedId, null);
		assert.equal(api.selected, null);
		assert.equal(api.recipeToDelete, null);
		assert.equal(api.modal, '');
	} finally {
		harness.dispose();
	}
});

test('captures detailReturnFocus, editorReturnFocus, and modalReturnFocus before state mutation', () => {
	const harness = createReactivePlanner();
	try {
		const { api, mockDocument } = harness;
		const recipe = makeRecipe('r-focus', 'Focus Pasta');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: []
		};

		const cardButton = { id: 'recipe-card-btn' } as unknown as HTMLElement;
		const editButton = { id: 'recipe-edit-btn' } as unknown as HTMLElement;
		const deleteButton = { id: 'recipe-delete-btn' } as unknown as HTMLElement;

		mockDocument.activeElement = cardButton;
		api.openRecipeDetail(recipe.id);
		mockDocument.activeElement = mockDocument.body;
		assert.equal(api.detailReturnFocus, cardButton);

		mockDocument.activeElement = editButton;
		api.editSavedRecipe(recipe);
		mockDocument.activeElement = mockDocument.body;
		assert.equal(api.editorReturnFocus, editButton);
		assert.equal(api.detailReturnFocus, cardButton);

		api.closeRecipeEditor();
		assert.equal(api.editorReturnFocus, null);
		assert.equal(api.selected?.id, recipe.id);

		mockDocument.activeElement = deleteButton;
		api.askDeleteRecipe(recipe);
		mockDocument.activeElement = mockDocument.body;
		assert.equal(api.modalReturnFocus, deleteButton);
		assert.equal(api.modal, 'deleteRecipe');

		api.closeDialog();
		assert.equal(api.modalReturnFocus, null);
		assert.equal(api.detailReturnFocus, cardButton);
	} finally {
		harness.dispose();
	}
});

test('window Escape dismisses editingRecipe before selected when both are open', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-esc', 'Escape Risotto');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: []
		};

		api.openRecipeDetail(recipe.id);
		api.editSavedRecipe(recipe);
		assert.equal(api.selected?.id, recipe.id);
		assert.notEqual(api.editingRecipe, null);

		// First Escape closes RecipeEditor while keeping RecipeDetail open.
		api.handleWindowKeydown({ key: 'Escape', defaultPrevented: false });
		assert.equal(api.editingRecipe, null);
		assert.equal(api.selected?.id, recipe.id);

		// Second Escape closes RecipeDetail.
		api.handleWindowKeydown({ key: 'Escape', defaultPrevented: false });
		assert.equal(api.selected, null);
		assert.equal(api.selectedId, null);
	} finally {
		harness.dispose();
	}
});

test('direct recipe cook dialog revalidates the captured planned meal ID on remote completion, move, or delete without falling through or picking another plan', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-stale-plan', 'Herbed Skillet');
		recipe.ingredients = [
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		];
		const today = api.dateKey(new Date());
		const tomorrowDate = new Date(`${today}T12:00:00`);
		tomorrowDate.setDate(tomorrowDate.getDate() + 1);
		const tomorrow = dateKeyForTest(tomorrowDate);
		const todayWeek = weekStartForTest(today);

		const firstPlan: Meal = {
			id: 'meal-today-lunch',
			date: today,
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 4
		};
		const secondPlan: Meal = {
			id: 'meal-today-dinner',
			date: today,
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 4
		};

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }],
			meals: [firstPlan, secondPlan],
			shopping: [
				{
					id: 'checked-week-garlic',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: `week:${todayWeek}`
				},
				{
					id: 'checked-recipe-garlic',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: `recipe:${recipe.id}`
				}
			]
		};

		let focusedId = '';
		const planCheckboxStub = {
			focus: () => {
				focusedId = 'cook-todays-plan';
			},
			closest: () => null,
			scrollIntoView: () => {}
		};
		api.dialogFormEl = {
			querySelector: (selector: string) =>
				selector.includes('aria-invalid="true"') && api.cookPlanError ? planCheckboxStub : null
		} as unknown as HTMLFormElement;

		// 1. Remote completion while dialog is open (with a second matching uncompleted plan today).
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.modal, 'cookMeal');
		assert.equal(api.deductPantry, false);
		assert.equal(api.completeTodaysPlan, true);
		assert.equal(api.plannedCookMealId, firstPlan.id);

		// User leaves "Complete today's planned lunch" selected and opts in to pantry deduction.
		api.deductPantry = true;

		// Sync marks firstPlan cooked while the dialog is open (after deducting 1 tbsp oil remotely).
		api.kitchen = {
			...api.kitchen,
			pantry: [{ id: 'p-oil', name: 'olive oil', quantity: 3, unit: 'tbsp', category: 'Pantry' }],
			meals: api.kitchen.meals.map((meal) =>
				meal.id === firstPlan.id
					? { ...meal, completedAt: '2026-11-29T12:15:00.000Z', leftoverServings: 0 }
					: meal
			)
		};
		const mealsBeforeSubmit = JSON.stringify(api.kitchen.meals);
		const pantryBeforeSubmit = JSON.stringify(api.kitchen.pantry);
		const shoppingBeforeSubmit = JSON.stringify(api.kitchen.shopping);

		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /already marked cooked/i);
		assert.equal(focusedId, 'cook-todays-plan');
		assert.equal(JSON.stringify(api.kitchen.meals), mealsBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);

		// Retrying submit without explicitly switching still blocks with zero state changes.
		focusedId = '';
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.equal(focusedId, 'cook-todays-plan');
		assert.equal(JSON.stringify(api.kitchen.meals), mealsBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);

		// Verify #cook-todays-plan template checkbox binds through setCompleteTodaysPlan (not raw completeTodaysPlan).
		const pageAst = parse(rawPageSource, { modern: true });
		let foundCookTodaysPlanSetter = false;
		const walkAst = (node: unknown) => {
			if (!node || typeof node !== 'object') return;
			if (Array.isArray(node)) {
				for (const item of node) walkAst(item);
				return;
			}
			const record = node as Record<string, any>;
			if (record.type === 'RegularElement' && record.name === 'input') {
				const idAttr = (record.attributes ?? []).find(
					(attr: any) => attr.type === 'Attribute' && attr.name === 'id'
				);
				const idVal = Array.isArray(idAttr?.value) ? idAttr.value[0]?.data : idAttr?.value?.data;
				if (idVal === 'cook-todays-plan') {
					const bindAttr = (record.attributes ?? []).find(
						(attr: any) => attr.type === 'BindDirective' && attr.name === 'checked'
					);
					if (
						bindAttr?.expression?.type === 'SequenceExpression' &&
						bindAttr.expression.expressions?.[1]?.name === 'setCompleteTodaysPlan'
					) {
						foundCookTodaysPlanSetter = true;
					}
				}
			}
			for (const value of Object.values(record)) {
				if (value && typeof value === 'object') walkAst(value);
			}
		};
		walkAst(pageAst.fragment);
		assert.equal(foundCookTodaysPlanSetter, true);

		// Verify rendered dialog keeps the captured lunch checkbox visible (never disappearing or switching to dinner).
		const staleCapturedRender = renderPlannerHtml((planner) => {
			planner.kitchen = {
				...JSON.parse(JSON.stringify(api.kitchen)),
				meals: [{ ...firstPlan }, { ...secondPlan }]
			};
			planner.openRecipeCookDialog(recipe, 4);
			planner.deductPantry = true;
			planner.kitchen = JSON.parse(JSON.stringify(api.kitchen));
			planner.formSubmitted = true;
		});
		assert.ok(staleCapturedRender.html.includes('id="cook-todays-plan"'));
		assert.ok(staleCapturedRender.html.includes('Complete today’s planned lunch'));
		assert.equal(staleCapturedRender.html.includes('Complete today’s planned dinner'), false);
		assert.ok(staleCapturedRender.html.includes('id="cook-todays-plan-error"'));
		assert.match(staleCapturedRender.html, /<input[^>]*id="cook-deduct"[^>]*checked/);

		// Switching the completion target in rendered dialog clears #cook-deduct without touching deductPantry.
		const switchedTargetRender = renderPlannerHtml((planner) => {
			planner.kitchen = {
				...JSON.parse(JSON.stringify(api.kitchen)),
				meals: [{ ...firstPlan }, { ...secondPlan }]
			};
			planner.openRecipeCookDialog(recipe, 4);
			planner.deductPantry = true;
			planner.kitchen = JSON.parse(JSON.stringify(api.kitchen));
			planner.formSubmitted = true;
			planner.completeTodaysPlan = false;
		});
		assert.doesNotMatch(switchedTargetRender.html, /<input[^>]*id="cook-deduct"[^>]*checked/);

		// Switch from the stale plan and submit WITHOUT touching deductPantry:
		// changing the completion target clears deductPantry so pantry stock and checked rows stay preserved.
		assert.equal(api.deductPantry, true);
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);
		assert.equal(api.cookPlanError, '');
		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 3);
		assert.equal(api.kitchen.meals[2].slot, 'Unscheduled');
		assert.ok(api.kitchen.meals[2].completedAt);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryBeforeSubmit);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingBeforeSubmit);

		// Cover a fresh opt-in separately after switching from a stale plan to an unscheduled cook.
		const staleOptInPlan: Meal = {
			id: 'meal-today-snack',
			date: today,
			slot: 'Lunch',
			recipeId: recipe.id,
			servings: 4
		};
		api.kitchen = {
			...api.kitchen,
			meals: [api.kitchen.meals[0], staleOptInPlan, secondPlan, api.kitchen.meals[2]]
		};
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.plannedCookMealId, staleOptInPlan.id);
		assert.equal(api.completeTodaysPlan, true);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((meal) =>
				meal.id === staleOptInPlan.id
					? { ...meal, completedAt: '2026-11-29T12:20:00.000Z', leftoverServings: 0 }
					: meal
			)
		};
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /already marked cooked/i);

		// Switching clears deductPantry; toggling back to planned also clears any unscheduled opt-in.
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		api.completeTodaysPlan = true;
		assert.equal(api.deductPantry, false);
		api.completeTodaysPlan = false;
		assert.equal(api.deductPantry, false);

		// Explicit fresh opt-in on the unscheduled cook deducts pantry stock and retires uncovered recipe:* checked rows.
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 5);
		assert.equal(api.kitchen.meals[4].slot, 'Unscheduled');
		assert.ok(api.kitchen.meals[4].completedAt);
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === secondPlan.id)?.completedAt,
			undefined
		);
		assert.equal(api.kitchen.pantry[0].quantity, 2);
		assert.equal(
			api.kitchen.shopping.find((item) => item.id === 'checked-week-garlic')?.quantity,
			2
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-recipe-garlic'),
			false
		);

		const pantryAfterFreshOptIn = JSON.stringify(api.kitchen.pantry);
		const shoppingAfterFreshOptIn = JSON.stringify(api.kitchen.shopping);

		// 2. Remote move (date or slot changed) while dialog is open alongside another matching meal today.
		const extraPlan: Meal = {
			id: 'meal-today-breakfast',
			date: today,
			slot: 'Breakfast',
			recipeId: recipe.id,
			servings: 4
		};
		api.kitchen = {
			...api.kitchen,
			meals: [...api.kitchen.meals, extraPlan]
		};
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.plannedCookMealId, secondPlan.id);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;

		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((meal) =>
				meal.id === secondPlan.id ? { ...meal, slot: 'Breakfast' } : meal
			)
		};
		const slotMovedMealsSnapshot = JSON.stringify(api.kitchen.meals);
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /was moved/i);
		assert.equal(JSON.stringify(api.kitchen.meals), slotMovedMealsSnapshot);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryAfterFreshOptIn);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingAfterFreshOptIn);

		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((meal) =>
				meal.id === secondPlan.id ? { ...meal, date: tomorrow, slot: 'Dinner' } : meal
			)
		};
		const movedMealsSnapshot = JSON.stringify(api.kitchen.meals);
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /was moved/i);
		assert.equal(JSON.stringify(api.kitchen.meals), movedMealsSnapshot);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryAfterFreshOptIn);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingAfterFreshOptIn);

		// 3. Remote deletion while dialog is open alongside another matching meal today.
		api.openRecipeCookDialog(recipe, 4);
		assert.equal(api.plannedCookMealId, extraPlan.id);
		api.deductPantry = true;

		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.filter((meal) => meal.id !== extraPlan.id)
		};
		const deletedMealsSnapshot = JSON.stringify(api.kitchen.meals);
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(api.cookPlanError, /was deleted/i);
		assert.equal(JSON.stringify(api.kitchen.meals), deletedMealsSnapshot);
		assert.equal(JSON.stringify(api.kitchen.pantry), pantryAfterFreshOptIn);
		assert.equal(JSON.stringify(api.kitchen.shopping), shoppingAfterFreshOptIn);
	} finally {
		harness.dispose();
	}
});

function dateKeyForTest(date: Date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function weekStartForTest(value: string) {
	const date = new Date(`${value}T12:00:00`);
	if (Number.isNaN(date.getTime())) return value;
	date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
	return dateKeyForTest(date);
}

test('weekOffsetFromStarts computes Monday-relative week offsets across weekdays and DST boundaries', () => {
	const todayMonday = weekStartForTest('2026-11-19'); // Thursday -> 2026-11-16
	assert.equal(todayMonday, '2026-11-16');

	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-16'), todayMonday), 0);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-22'), todayMonday), 0);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-24'), todayMonday), 1);
	assert.equal(weekOffsetFromStarts(weekStartForTest('2026-11-15'), todayMonday), -1);

	// Across US fall-back DST boundary (2026-11-01) and spring-forward DST boundary (2026-03-08)
	assert.equal(
		weekOffsetFromStarts(weekStartForTest('2026-11-04'), weekStartForTest('2026-10-28')),
		1
	);
	assert.equal(
		weekOffsetFromStarts(weekStartForTest('2026-03-11'), weekStartForTest('2026-03-04')),
		1
	);

	// Invalid date strings fall back safely to 0
	assert.equal(weekOffsetFromStarts('not-a-date', todayMonday), 0);
});

test('calendarDayScrollLeft preserves phone 16px inline snap gutter and handles existing scrollLeft', () => {
	// 390px phone viewport: grid has margin 0 -16px, padding 0 16px, scroll-padding-inline 16px,
	// 340px cards with 8px gap -> stride 348px; scrollWidth = 16 + 7*340 + 6*8 + 16 = 2460, clientWidth = 390
	const phoneMetrics = {
		gridLeft: 0,
		clientLeft: 0,
		scrollPaddingStart: 16,
		scrollWidth: 2460,
		clientWidth: 390
	};

	// Monday (index 0) at scrollLeft = 0 -> left = 0
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 16 }), 0);

	// Thursday (index 3) at scrollLeft = 0 -> dayLeft = 16 + 3*348 = 1060 -> left = 1044
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 1060 }), 1044);

	// Returning to Thursday when currently scrolled to Sunday (scrollLeft = 2070):
	// dayLeft in viewport is 1060 - 2070 = -1010 -> still computes exact left = 1044
	assert.equal(calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 2070, dayLeft: -1010 }), 1044);

	// Sunday (index 6) clamps cleanly to maxLeft = 2460 - 390 = 2070
	assert.equal(
		calendarDayScrollLeft({ ...phoneMetrics, scrollLeft: 0, dayLeft: 16 + 6 * 348 }),
		2070
	);
});

test('calendarDayScrollLeft aligns tablet cards inside border-left and clamps at max scroll', () => {
	// 768px tablet viewport: 1px border-left, 0 inline padding, 164px cards, 0 gap
	const tabletMetrics = {
		gridLeft: 218,
		clientLeft: 1,
		scrollPaddingStart: 0,
		scrollWidth: 1148,
		clientWidth: 520
	};

	// Wednesday (index 2): dayLeft = 219 + 2*164 = 547 -> left = 328
	assert.equal(calendarDayScrollLeft({ ...tabletMetrics, scrollLeft: 0, dayLeft: 547 }), 328);

	// Sunday (index 6): rawLeft = 984 -> clamped to 1148 - 520 = 628
	assert.equal(
		calendarDayScrollLeft({ ...tabletMetrics, scrollLeft: 0, dayLeft: 219 + 6 * 164 }),
		628
	);
});

test('Butler sign-out modal, export confirmation modal, and undo-toast presence render accurately in +page.svelte', () => {
	// 1. Sign-out modal for signed-in local user
	const signedInSignOut = renderPlannerHtml((planner) => {
		planner.user = {
			id: 'u-local',
			name: 'Alex',
			email: 'alex@example.test',
			householdId: 'h-local'
		};
		planner.runtimeAuthMode = 'local';
		planner.modal = 'signOut';
	});
	assert.equal(signedInSignOut.api.modal, 'signOut');
	assert.equal(signedInSignOut.api.toastUndo, null);
	assert.match(signedInSignOut.html, /Sign out of your kitchen\?/);
	assert.match(signedInSignOut.html, />Stay signed in<\/button>/);
	assert.match(signedInSignOut.html, /Sign out<\/button>/);
	assert.doesNotMatch(signedInSignOut.html, />Undo<\/button>/);

	// 2. Sign-out modal for managed proxy user without logout URL and signed-out guest
	const proxySignOut = renderPlannerHtml((planner) => {
		planner.user = {
			id: 'u-proxy',
			name: 'Pat',
			email: 'pat@example.test',
			householdId: 'h-proxy'
		};
		planner.runtimeAuthMode = 'proxy';
		planner.runtimeLogoutUrl = null;
		planner.modal = 'signOut';
	});
	assert.match(proxySignOut.html, /Sign-out is managed by your organization's access proxy\./);

	const guestSignOut = renderPlannerHtml((planner) => {
		planner.user = null;
		planner.modal = 'signOut';
	});
	assert.match(guestSignOut.html, /You are already signed out on this device\./);

	// 3. Export modal across shopping, kitchen, and pending (disabled vs enabled)
	const shoppingExport = renderPlannerHtml((planner) => {
		planner.kitchen.shopping = [
			{ id: 's-1', name: 'Lemons', quantity: 3, unit: 'each', checked: false }
		];
		planner.modal = 'export';
		planner.pendingExport = 'shopping';
	});
	assert.equal(shoppingExport.api.modal, 'export');
	assert.equal(shoppingExport.api.pendingExport, 'shopping');
	assert.equal(shoppingExport.api.toastUndo, null);
	assert.match(shoppingExport.html, /Export shopping list\?/);
	assert.match(shoppingExport.html, /flavorithm-shopping\.txt/);
	assert.doesNotMatch(shoppingExport.html, />Undo<\/button>/);

	const kitchenExport = renderPlannerHtml((planner) => {
		planner.modal = 'export';
		planner.pendingExport = 'kitchen';
	});
	assert.equal(kitchenExport.api.modal, 'export');
	assert.equal(kitchenExport.api.pendingExport, 'kitchen');
	assert.match(kitchenExport.html, /Export kitchen data\?/);
	assert.match(kitchenExport.html, /flavorithm-kitchen\.json/);

	const emptyPendingExport = renderPlannerHtml((planner) => {
		planner.pendingSync = false;
		planner.modal = 'export';
		planner.pendingExport = 'pending';
	});
	assert.match(
		emptyPendingExport.html,
		/There are no unsynced pending changes to export right now\./
	);
	const emptyPendingDialog = emptyPendingExport.html.slice(
		emptyPendingExport.html.indexOf('aria-label="Export data"')
	);
	assert.equal(emptyPendingDialog.includes('<button class="primary" disabled'), true);
	assert.equal(emptyPendingDialog.includes('Export pending changes</button>'), true);

	const activePendingExport = renderPlannerHtml((planner) => {
		planner.pendingSync = true;
		planner.modal = 'export';
		planner.pendingExport = 'pending';
	});
	assert.match(activePendingExport.html, /flavorithm-kitchen\.json/);
	const activePendingDialog = activePendingExport.html.slice(
		activePendingExport.html.indexOf('aria-label="Export data"')
	);
	assert.equal(activePendingDialog.includes('<button class="primary" disabled'), false);
	assert.equal(activePendingDialog.includes('Export pending changes</button>'), true);

	const snapshotPendingExport = renderPlannerHtml((planner) => {
		planner.pendingSync = false;
		planner.setPendingSyncSnapshot(planner.kitchen);
		planner.modal = 'export';
		planner.pendingExport = 'pending';
	});
	const snapshotPendingDialog = snapshotPendingExport.html.slice(
		snapshotPendingExport.html.indexOf('aria-label="Export data"')
	);
	assert.equal(snapshotPendingDialog.includes('<button class="primary" disabled'), false);
	assert.equal(snapshotPendingDialog.includes('Export pending changes</button>'), true);

	// 4. Undo-toast presence: mutation shows Undo button, navigation omits Undo button
	const mutationRender = renderPlannerHtml((planner) => {
		planner.notify('Basil’s changes applied.', () => {});
	});
	assert.equal(typeof mutationRender.api.toastUndo, 'function');
	assert.match(mutationRender.html, /Basil’s changes applied\./);
	assert.match(mutationRender.html, />Undo<\/button>/);

	const navRender = renderPlannerHtml((planner) => {
		planner.notify('Opened in your kitchen.');
	});
	assert.equal(navRender.api.toastUndo, null);
	assert.match(navRender.html, /Opened in your kitchen\./);
	assert.doesNotMatch(navRender.html, />Undo<\/button>/);
	statusMod.resetStatus();
});

test('applyButler gates sign-out and confirmPendingExport downloads and preserves create-mode recipe drafts on undo', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, downloads } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('r-existing', 'Existing Soup')],
			shopping: [{ id: 'shop-milk', name: 'Milk', quantity: 2, unit: 'L', checked: false }]
		};
		api.user = {
			id: 'u-1',
			name: 'Alex',
			email: 'alex@example.test',
			householdId: 'h-1'
		};

		// Sign-out UI command opens confirmation modal without ending the session or offering Undo.
		await api.applyButler([{ type: 'ui', action: 'sign-out' }], JSON.stringify(api.kitchen));
		assert.equal(api.modal, 'signOut');
		assert.equal(api.user?.id, 'u-1');
		assert.equal(api.toast, 'Confirm this action to continue.');
		assert.equal(api.toastUndo, null);
		api.closeDialog();
		assert.equal(api.modal, '');

		// Export shopping opens confirmation modal without downloading until confirmPendingExport runs.
		await api.applyButler([{ type: 'ui', action: 'export-shopping' }], JSON.stringify(api.kitchen));
		assert.equal(api.modal, 'export');
		assert.equal(api.pendingExport, 'shopping');
		assert.equal(downloads.length, 0);
		await api.confirmPendingExport();
		assert.equal(api.modal, '');
		assert.equal(api.pendingExport, null);
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-shopping.txt');
		assert.match(downloads[0].content, /☐ 2 L Milk/);

		// Export kitchen fetches /api/export only upon confirmation.
		await api.applyButler([{ type: 'ui', action: 'export-kitchen' }], JSON.stringify(api.kitchen));
		assert.equal(api.modal, 'export');
		assert.equal(api.pendingExport, 'kitchen');
		assert.equal(downloads.length, 1);
		await api.confirmPendingExport();
		assert.equal(downloads.length, 2);
		assert.equal(downloads[1].filename, 'flavorithm-kitchen.json');
		assert.equal(JSON.parse(downloads[1].content).source, 'account');

		// Export pending downloads staged local state when present, and notifies when absent.
		api.setPendingSyncSnapshot(api.kitchen);
		await api.applyButler([{ type: 'ui', action: 'export-pending' }], JSON.stringify(api.kitchen));
		await api.confirmPendingExport();
		assert.equal(downloads.length, 3);
		assert.equal(downloads[2].filename, 'flavorithm-kitchen.json');
		assert.equal(JSON.parse(downloads[2].content).hasPendingChanges, true);

		api.setPendingSyncSnapshot(null);
		api.pendingSync = false;
		api.pendingExport = 'pending';
		await api.confirmPendingExport();
		assert.equal(downloads.length, 3);
		assert.equal(api.toast, 'There are no pending changes to export.');

		// Open a create-mode recipe editor draft, edit its title, apply an unrelated Basil mutation, and undo.
		api.openNewRecipe();
		assert.equal(api.editingRecipeMode, 'create');
		assert.ok(api.editingRecipe);
		const draftId = api.editingRecipe.id;
		api.editingRecipe.title = 'My Unsaved Focaccia Draft';

		await api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-rosemary',
						name: 'Rosemary',
						quantity: 2,
						unit: 'sprigs',
						category: 'Produce'
					}
				}
			],
			JSON.stringify(api.kitchen)
		);
		assert.equal(api.kitchen.pantry.length, 1);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(api.kitchen.pantry.length, 0);
		assert.equal(api.editingRecipeMode, 'create');
		assert.equal(api.editingRecipe?.id, draftId);
		assert.equal(api.editingRecipe?.title, 'My Unsaved Focaccia Draft');

		// Conversely, undoing a compound recipe upsert + open closes the newly created recipe view.
		const createdRecipe = { ...makeRecipe('r-basil-new', 'Basil Risotto'), image: '' };
		await api.applyButler(
			[
				{ type: 'recipe.upsert', recipe: createdRecipe },
				{ type: 'recipe.open', id: createdRecipe.id, mode: 'edit' }
			],
			JSON.stringify(api.kitchen)
		);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.editingRecipe?.id, createdRecipe.id);
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(
			api.kitchen.recipes.some((item) => item.id === createdRecipe.id),
			false
		);
		assert.equal(api.editingRecipe, null);

		// Verify createButlerChat + askButler controller integration preserves droppedCommands warnings,
		// frozen details, and split [User applied]/[User opened] paired history.
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.setApiKey('sk-test-key');

		let chatDraft = '';
		let chatMessages: butlerChatMod.ButlerChatMessage[] = [];
		let chatDrafts: Recipe[] = [];
		let chatBusy = false;
		let chatError = '';
		let chatFailedPrompt = '';
		const controller = butlerChatMod.createButlerChat({
			getKitchen: () => JSON.parse(JSON.stringify(api.kitchen)) as AppState,
			getOwner: () => `${api.user?.id ?? ''}:${api.user?.householdId ?? ''}`,
			isWorking: () => chatBusy,
			getDraft: () => chatDraft,
			setDraft: (value) => {
				chatDraft = value;
			},
			getMessages: () => chatMessages,
			setMessages: (value) => {
				chatMessages = value;
			},
			getRecipeDrafts: () => chatDrafts,
			setRecipeDrafts: (value) => {
				chatDrafts = value;
			},
			setBusy: (value) => {
				chatBusy = value;
			},
			setError: (value) => {
				chatError = value;
			},
			getFailedPrompt: () => chatFailedPrompt,
			setFailedPrompt: (value) => {
				chatFailedPrompt = value;
			},
			request: (prompt, history, signal, recipeDrafts) =>
				api.askButler(prompt, history, signal, recipeDrafts)
		});

		harness.setAiResponse({
			reply: 'Added thyme and prepared your shopping export.',
			commands: [
				{
					type: 'pantry.upsert',
					item: { id: 'p-thyme', name: 'Thyme', quantity: 1, unit: 'bunch', category: 'Produce' }
				},
				{ type: 'ui', action: 'export-shopping' }
			],
			droppedCommands: 1
		});
		chatDraft = 'Add thyme and export shopping';
		await controller.send();
		assert.equal(chatError, '');
		assert.equal(chatMessages.length, 2);
		assert.equal(chatMessages[1].warning, '1 invalid action was omitted from this reply.');
		assert.equal(chatMessages[1].actions?.length, 2);

		const firstCard = chatMessages[1].actions![0];
		const secondCard = chatMessages[1].actions![1];
		chatMessages[1].snapshot = await api.applyButler(firstCard.commands, chatMessages[1].snapshot!);
		firstCard.status = 'applied';
		chatMessages[1].snapshot = await api.applyButler(
			secondCard.commands,
			chatMessages[1].snapshot!
		);
		secondCard.status = 'applied';
		api.closeDialog();

		harness.setAiResponse({ reply: 'All set.', commands: [] });
		chatDraft = 'Follow up';
		await controller.send();
		const secondPayload = harness.aiRequests.at(-1) as {
			messages: butlerChatMod.ButlerTurn[];
		};
		assert.deepEqual(secondPayload.messages, [
			{ role: 'user', content: 'Add thyme and export shopping' },
			{
				role: 'assistant',
				content:
					'Added thyme and prepared your shopping export.\n\n[User applied: Thyme]\n[User opened: Export shopping list]'
			},
			{ role: 'user', content: 'Follow up' }
		]);
		controller.destroy();
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('applyButler scopes undo to command mutations across navigation-only and mutating+navigation actions with active inline drafts', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('r-soup', 'Tomato Soup')],
			pantry: [{ id: 'p-milk', name: 'Milk', quantity: 1, unit: 'L', category: 'Dairy' }],
			shopping: [{ id: 's-eggs', name: 'Eggs', quantity: 6, unit: 'each', checked: false }]
		};

		// 1. Navigation-only action with an active pantry draft commits the draft without offering Undo.
		api.page = 'pantry';
		const navPantrySnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('4');
		assert.equal(api.kitchen.pantry[0].quantity, 1);

		const afterPantryNavSnapshot = await api.applyButler(
			[{ type: 'navigate', page: 'planner' }],
			navPantrySnapshot
		);
		assert.equal(api.page, 'planner');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 4);
		assert.equal(api.toast, 'Opened in your kitchen.');
		assert.equal(api.toastUndo, null);
		assert.equal(afterPantryNavSnapshot, JSON.stringify(api.kitchen));

		// 2. Navigation-only action with an active shopping draft commits the draft without offering Undo.
		api.page = 'shopping';
		const navShoppingSnapshot = JSON.stringify(api.kitchen);
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(12);
		assert.equal(api.kitchen.shopping[0].quantity, 6);

		await api.applyButler([{ type: 'navigate', page: 'pantry' }], navShoppingSnapshot);
		assert.equal(api.page, 'pantry');
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping[0].quantity, 12);
		assert.equal(api.toast, 'Opened in your kitchen.');
		assert.equal(api.toastUndo, null);

		// 3. Mutating action followed by navigation with an active pantry draft commits the draft,
		// offers Undo for Basil's command mutation, and Undo preserves the user's inline pantry commit.
		api.page = 'pantry';
		const mutateWithPantryDraftSnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('6');
		assert.equal(api.kitchen.pantry[0].quantity, 4);

		await api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-garlic',
						name: 'Garlic',
						quantity: 5,
						unit: 'cloves',
						category: 'Produce'
					}
				},
				{ type: 'navigate', page: 'planner' }
			],
			mutateWithPantryDraftSnapshot
		);
		assert.equal(api.page, 'planner');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 6);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-garlic')?.quantity, 5);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'p-garlic'),
			false
		);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 6);

		// 4. Mutating action followed by navigation with an active shopping draft commits the draft,
		// offers Undo for Basil's command mutation, and Undo preserves the user's inline shopping commit.
		api.page = 'shopping';
		const mutateWithShoppingDraftSnapshot = JSON.stringify(api.kitchen);
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(18);
		assert.equal(api.kitchen.shopping[0].quantity, 12);

		await api.applyButler(
			[
				{
					type: 'shopping.upsert',
					item: { id: 's-lemons', name: 'Lemons', quantity: 4, unit: 'each', checked: false }
				},
				{ type: 'navigate', page: 'discover' }
			],
			mutateWithShoppingDraftSnapshot
		);
		assert.equal(api.page, 'discover');
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-eggs')?.quantity, 18);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-lemons')?.quantity, 4);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');

		api.toastUndo!();
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 's-lemons'),
			false
		);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-eggs')?.quantity, 18);

		// 5. Sequential mutating card followed by navigation card with an active pantry draft
		// commits the draft on navigation without turning the navigation card into an Undo toast.
		api.page = 'pantry';
		const seqInitialSnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('9');
		const afterMutateCardSnapshot = await api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: {
						id: 'p-thyme',
						name: 'Thyme',
						quantity: 2,
						unit: 'sprigs',
						category: 'Produce'
					}
				}
			],
			seqInitialSnapshot
		);
		assert.equal(api.toast, 'Basil’s changes applied.');
		assert.equal(typeof api.toastUndo, 'function');
		assert.equal((api.pantryDraft as workflowsMod.PantryDraft | null)?.id, 'p-milk');

		await api.applyButler([{ type: 'navigate', page: 'planner' }], afterMutateCardSnapshot);
		assert.equal(api.page, 'planner');
		assert.equal(api.pantryDraft, null);
		assert.equal(api.toast, 'Opened in your kitchen.');
		assert.equal(api.toastUndo, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 9);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-thyme')?.quantity, 2);

		// 6. When Basil's command directly mutates the item open in pantryDraft followed by navigate,
		// the stale draft does not clobber Basil's command and Undo restores the pre-command quantity.
		api.page = 'pantry';
		const sameRowSnapshot = JSON.stringify(api.kitchen);
		await api.startPantryEdit(api.kitchen.pantry.find((item) => item.id === 'p-milk')!);
		assert.equal((api.pantryDraft as workflowsMod.PantryDraft | null)?.quantity, 9);

		await api.applyButler(
			[
				{
					type: 'pantry.upsert',
					item: { id: 'p-milk', name: 'Milk', quantity: 3, unit: 'L', category: 'Dairy' }
				},
				{ type: 'navigate', page: 'planner' }
			],
			sameRowSnapshot
		);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 3);
		assert.equal(typeof api.toastUndo, 'function');
		api.toastUndo!();
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-milk')?.quantity, 9);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

function createSimpleEventTarget() {
	const listeners = new Map<string, Set<(event?: any) => void>>();
	return {
		addEventListener(type: string, fn: (event?: any) => void) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener(type: string, fn: (event?: any) => void) {
			listeners.get(type)?.delete(fn);
		},
		dispatch(type: string, event?: unknown) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
		}
	};
}

function createMountedPageHarness(options: {
	fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	online?: boolean;
}) {
	const modMap = createModuleMap();
	modMap.svelte = {
		...svelte,
		untrack: svelteClient.untrack,
		onMount: (fn: () => void | (() => void)) => {
			svelteClient.user_effect(() => {
				const cleanup = svelteClient.untrack(fn);
				return typeof cleanup === 'function' ? cleanup : undefined;
			});
		}
	};
	let api!: PlannerHarnessApi;
	let isOnline = options.online ?? true;
	const storageStore = new Map<string, string>();
	const journalWrites: string[] = [];
	const guestWrites: string[] = [];
	const storage = new Proxy(storageStore, {
		get(target, prop) {
			if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
			if (prop === 'setItem')
				return (key: string, value: string) => {
					if (key.startsWith('flavorithm-pending-journal:')) journalWrites.push(value);
					if (key === 'flavorithm-guest-kitchen') guestWrites.push(value);
					target.set(key, value);
				};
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
	});
	const winEvents = createSimpleEventTarget();
	const docEvents = createSimpleEventTarget();
	const darkClasses = new Set<string>();
	const documentMock = {
		visibilityState: 'visible',
		documentElement: {
			dataset: {} as Record<string, string>,
			classList: {
				toggle(cls: string, force?: boolean) {
					const shouldHave = force === undefined ? !darkClasses.has(cls) : Boolean(force);
					if (shouldHave) darkClasses.add(cls);
					else darkClasses.delete(cls);
					return shouldHave;
				},
				contains: (cls: string) => darkClasses.has(cls)
			}
		},
		addEventListener: docEvents.addEventListener,
		removeEventListener: docEvents.removeEventListener,
		getElementById: () => null
	};
	const unrefSetInterval = (fn: () => void, ms?: number) => setInterval(fn, ms).unref();
	const windowMock = {
		localStorage: storage,
		location: {
			href: 'http://127.0.0.1:4173/',
			assign: () => {},
			reload: () => {}
		},
		history: {
			replaceState: () => {}
		},
		scrollTo: () => {},
		setTimeout,
		clearTimeout,
		setInterval: unrefSetInterval,
		clearInterval,
		addEventListener: winEvents.addEventListener,
		removeEventListener: winEvents.removeEventListener
	};
	const navigatorMock = {
		get onLine() {
			return isOnline;
		}
	};
	statusMod.resetStatus();
	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'src/routes/+page.svelte',
		allowlist: modMap,
		globals: {
			Date,
			Intl,
			Map,
			Set,
			WeakSet,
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
			queueMicrotask,
			setTimeout,
			clearTimeout,
			setInterval: unrefSetInterval,
			clearInterval,
			localStorage: storage,
			navigator: navigatorMock,
			window: windowMock,
			document: documentMock,
			fetch: options.fetch,
			__onPlannerInit: (instance: PlannerHarnessApi) => {
				api = instance;
			}
		}
	});
	const disposeEffect = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	const dispose = () => {
		disposeEffect();
		statusMod.resetStatus();
	};
	svelteClient.flush();
	return {
		api,
		storage: storage as unknown as Storage,
		storageStore,
		journalWrites,
		guestWrites,
		documentMock,
		winEvents,
		docEvents,
		setOnline(next: boolean) {
			isOnline = next;
			winEvents.dispatch(next ? 'online' : 'offline');
			svelteClient.flush();
		},
		flush() {
			svelteClient.flush();
		},
		async flushTick() {
			svelteClient.flush();
			await Promise.resolve();
			svelteClient.flush();
		},
		dispose
	};
}

async function flushAsyncTurns(turns = 6) {
	for (let i = 0; i < turns; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		svelteClient.flush();
		await Promise.resolve();
	}
}

test('adoptionToken section watchers skip clean adoptions, preserve same-flush edits, coalesce multi-section completeMeal into one journal write, and coalesce network PUTs', async () => {
	const signedInUser: User = {
		id: 'u-sync',
		name: 'Chef Ada',
		email: 'ada@example.test',
		householdId: 'h-sync'
	};
	const recipe = {
		...makeRecipe('r-1', 'Lemon Chickpea Orzo'),
		image: '',
		servings: 2,
		ingredients: [
			{ name: 'chickpeas', quantity: 1, unit: 'can' },
			{ name: 'orzo', quantity: 2, unit: 'cup' }
		]
	};
	let serverState: AppState = {
		...dataMod.createNewUserState(),
		pantry: [{ id: 'p-1', name: 'chickpeas', quantity: 3, unit: 'can', category: 'Pantry' }],
		recipes: [recipe],
		meals: [
			{
				id: 'm-1',
				date: '2026-11-26',
				slot: 'Dinner',
				recipeId: 'r-1',
				servings: 2
			}
		],
		shopping: [{ id: 's-1', name: 'parsley', quantity: 1, unit: 'bunch', checked: false }]
	};
	let serverEtag = 'etag-1';
	const putPayloads: AppState[] = [];

	const mounted = createMountedPageHarness({
		fetch: async (input, init) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			const method = (init?.method ?? 'GET').toUpperCase();
			if (url.pathname === '/api/auth') {
				return new Response(
					JSON.stringify({
						user: signedInUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.pathname === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: structuredClone(serverState),
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: serverEtag } }
				);
			}
			if (url.pathname === '/api/state' && method === 'PUT') {
				const body = JSON.parse(String(init?.body ?? '{}')) as { state: AppState };
				putPayloads.push(structuredClone(body.state));
				serverState = structuredClone(body.state);
				serverEtag = `etag-${putPayloads.length + 1}`;
				return new Response(JSON.stringify({ state: structuredClone(serverState) }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: serverEtag }
				});
			}
			if (url.pathname === '/api/models') {
				return Response.json({ providers: [] });
			}
			if (url.pathname === '/api/voice') {
				return Response.json({ localAvailable: false });
			}
			return new Response(
				JSON.stringify({ configured: false, mode: 'unavailable', accounts: [] }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});

	try {
		await flushAsyncTurns();
		assert.equal(mounted.api.syncReady, true);
		assert.equal(mounted.api.pendingSync, false);
		assert.equal(
			mounted.journalWrites.length,
			0,
			'initial hydration does not stage a dirty journal'
		);
		assert.equal(putPayloads.length, 0);

		// 1. Adopting a remote household update without subsequent edits marks sections clean and skips staging.
		const remoteUpdate: AppState = {
			...structuredClone(serverState),
			pantry: [{ id: 'p-1', name: 'chickpeas', quantity: 5, unit: 'can', category: 'Pantry' }]
		};
		serverState = structuredClone(remoteUpdate);
		mounted.api.adoptKitchen(remoteUpdate);
		await mounted.flushTick();
		await flushAsyncTurns(2);
		assert.equal(mounted.api.kitchen.pantry[0]?.quantity, 5);
		assert.equal(mounted.api.pendingSync, false);
		assert.equal(
			mounted.journalWrites.length,
			0,
			'remote adoption does not schedule or write a stage'
		);
		assert.equal(putPayloads.length, 0);

		// 2. Genuine edit landing in the EXACT SAME flush as adoptKitchen (before mounted.flush()) is NOT dropped!
		const secondRemoteUpdate: AppState = {
			...structuredClone(serverState),
			pantry: [{ id: 'p-1', name: 'chickpeas', quantity: 6, unit: 'can', category: 'Pantry' }]
		};
		serverState = structuredClone(secondRemoteUpdate);
		mounted.api.adoptKitchen(secondRemoteUpdate);
		// Mutate in place before Svelte flushes the adoption effects!
		mounted.api.kitchen.pantry[0].quantity = 9;
		await mounted.flushTick();
		assert.equal(
			mounted.journalWrites.length,
			1,
			'genuine edit in the same flush as remote adoption is preserved and durably staged'
		);
		assert.equal(
			JSON.parse(mounted.journalWrites[0])?.local?.pantry?.[0]?.quantity,
			9,
			'staged journal holds the post-adoption edit'
		);
		assert.equal(mounted.api.pendingSync, true);

		// 3. Multi-section edit (completeMeal: pantry + meals + shopping) coalesces into ONE sanitize + ONE journal write per tick with zero stale sections.
		mounted.journalWrites.length = 0;
		const mealToCook = mounted.api.kitchen.meals[0];
		assert.ok(mealToCook);
		mounted.api.openCookDialog(mealToCook);
		mounted.api.deductPantry = true;
		await mounted.api.markMealCooked();
		await mounted.flushTick();
		assert.equal(
			mounted.journalWrites.length,
			1,
			'completeMeal touching pantry+meals+shopping writes a single coalesced journal snapshot'
		);
		const cookedSnapshot = JSON.parse(mounted.journalWrites[0])?.local as AppState;
		assert.equal(cookedSnapshot.pantry[0]?.quantity, 8, 'pantry deduction is present in snapshot');
		assert.ok(cookedSnapshot.meals[0]?.completedAt, 'completed meal is present in snapshot');
		assert.equal(
			cookedSnapshot.shopping.some((item) => item.name === 'orzo'),
			false,
			'refreshed weekly shopping list removed completed meal shortage in the same snapshot'
		);
		assert.equal(
			cookedSnapshot.recipes[0]?.id,
			'r-1',
			'unchanged recipes remain intact in getSanitizedKitchen cache'
		);

		// 4. Rapid typing burst writes durably on each tick and coalesces network PUTs into one request.
		mounted.journalWrites.length = 0;
		for (const allergy of ['s', 'se', 'ses', 'sesa', 'sesam', 'sesame']) {
			mounted.api.kitchen.preferences.allergies = allergy;
			await mounted.flushTick();
		}
		assert.equal(
			mounted.journalWrites.length,
			6,
			'every keystroke tick writes durably to the journal'
		);
		assert.equal(putPayloads.length, 0, 'network sync remains coalesced during rapid edits');

		await new Promise((resolve) => setTimeout(resolve, syncMod.DEFAULT_SYNC_COALESCE_MS + 80));
		await flushAsyncTurns();
		assert.equal(putPayloads.length, 1, 'rapid burst coalesces into a single PUT /api/state');
		assert.equal(putPayloads[0]?.pantry[0]?.quantity, 8);
		assert.ok(putPayloads[0]?.meals[0]?.completedAt);
		assert.equal(putPayloads[0]?.preferences.allergies, 'sesame');
		assert.equal(mounted.api.pendingSync, false);

		// 5. Sample cleanup (freshKitchen + Undo) and shared auth hydration (refreshAuth) keep getSanitizedKitchen() fresh.
		const samplePantryItem = structuredClone(dataMod.createInitialState().pantry[0]);
		const stateWithSample: AppState = {
			...structuredClone(serverState),
			pantry: [...structuredClone(serverState.pantry), samplePantryItem]
		};
		serverState = structuredClone(stateWithSample);
		mounted.api.adoptKitchen(stateWithSample);
		await mounted.flushTick();
		mounted.journalWrites.length = 0;

		mounted.api.freshKitchen();
		await mounted.flushTick();
		assert.equal(
			mounted.journalWrites.length,
			1,
			'freshKitchen sample cleanup stages a single sanitized snapshot'
		);
		const resetSnapshot = JSON.parse(mounted.journalWrites[0])?.local as AppState;
		assert.equal(
			resetSnapshot.pantry.some((item) => item.id === samplePantryItem.id),
			false,
			'sample pantry item removed in staged snapshot'
		);
		assert.equal(resetSnapshot.pantry[0]?.id, 'p-1', 'user pantry item preserved');

		mounted.api.runToastAction();
		await mounted.flushTick();
		assert.equal(
			mounted.api.pendingSync,
			false,
			'Undo restore runs stage(restored), retiring the reverted journal entry back to baseline'
		);
		assert.equal(
			mounted.api.kitchen.pantry.some((item) => item.id === samplePantryItem.id),
			true,
			'Undo restored sample pantry item'
		);

		// Re-hydrating via refreshAuth cancels/flushes cleanly without stale cached sections leaking into the next edit.
		serverState = {
			...dataMod.createNewUserState(),
			pantry: [{ id: 'p-auth', name: 'tahini', quantity: 2, unit: 'jar', category: 'Pantry' }],
			recipes: [recipe]
		};
		serverEtag = 'etag-refresh';
		mounted.api.adoptKitchen(serverState);
		await mounted.api.refreshAuth();
		await mounted.flushTick();
		mounted.journalWrites.length = 0;
		mounted.api.kitchen.shopping.push({
			id: 's-after-refresh',
			name: 'sumac',
			quantity: 1,
			unit: 'jar',
			checked: false
		});
		await mounted.flushTick();
		assert.equal(mounted.journalWrites.length, 1);
		const postRefreshSnapshot = JSON.parse(mounted.journalWrites[0])?.local as AppState;
		assert.equal(
			postRefreshSnapshot.pantry[0]?.id,
			'p-auth',
			'sanitized cache reflects newly hydrated pantry rather than pre-refresh state'
		);
		assert.equal(postRefreshSnapshot.shopping.at(-1)?.id, 's-after-refresh');
	} finally {
		mounted.dispose();
	}
});

test('guest edits in the initial window before /api/auth resolves persist both for guests and before local signed-in adoption', async () => {
	// Case A: /api/auth resolves with user: null (guest).
	let resolveGuestAuth!: (response: Response) => void;
	const guestAuthPromise = new Promise<Response>((resolve) => {
		resolveGuestAuth = resolve;
	});
	const guestHarness = createMountedPageHarness({
		fetch: async (input) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			if (url.pathname === '/api/auth') return guestAuthPromise;
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});
	try {
		guestHarness.api.kitchen.preferences.allergies = 'tree nuts';
		guestHarness.flush();
		assert.equal(
			guestHarness.guestWrites.length,
			0,
			'waits for /api/auth before writing guest key'
		);

		resolveGuestAuth(
			new Response(
				JSON.stringify({
					user: null,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		await flushAsyncTurns();
		assert.equal(guestHarness.guestWrites.length, 1);
		assert.equal(
			JSON.parse(guestHarness.storageStore.get('flavorithm-guest-kitchen') || 'null')?.preferences
				.allergies,
			'tree nuts'
		);
	} finally {
		guestHarness.dispose();
	}

	// Case B: /api/auth resolves with a signed-in local user; pre-auth guest edit is flushed before cancel().
	const returningUser: User = {
		id: 'u-local',
		name: 'Chef Sam',
		email: 'sam@example.test',
		householdId: 'h-local'
	};
	let resolveReturningAuth!: (response: Response) => void;
	const returningAuthPromise = new Promise<Response>((resolve) => {
		resolveReturningAuth = resolve;
	});
	const switchHarness = createMountedPageHarness({
		fetch: async (input) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			if (url.pathname === '/api/auth') return returningAuthPromise;
			if (url.pathname === '/api/state') {
				return new Response(
					JSON.stringify({
						state: dataMod.createNewUserState(),
						userId: returningUser.id,
						householdId: returningUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: 'v1' } }
				);
			}
			if (url.pathname === '/api/models') {
				return Response.json({ providers: [] });
			}
			if (url.pathname === '/api/voice') {
				return Response.json({ localAvailable: false });
			}
			return new Response(
				JSON.stringify({ configured: false, mode: 'unavailable', accounts: [] }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});
	try {
		switchHarness.api.kitchen.preferences.allergies = 'cashews';
		switchHarness.flush();
		assert.equal(switchHarness.guestWrites.length, 0);

		resolveReturningAuth(
			new Response(
				JSON.stringify({
					user: returningUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		await flushAsyncTurns();
		assert.equal(
			JSON.parse(switchHarness.storageStore.get('flavorithm-guest-kitchen') || 'null')?.preferences
				.allergies,
			'cashews',
			'guest edit made before /api/auth resolved is flushed before switching to signed-in user'
		);
	} finally {
		switchHarness.dispose();
	}
});

test('reconnect sync runs and uploads offline-staged edits when window online fires', async () => {
	const signedInUser: User = {
		id: 'u-reconnect',
		name: 'Chef Lin',
		email: 'lin@example.test',
		householdId: 'h-reconnect'
	};
	let serverState = dataMod.createNewUserState();
	let serverEtag = 'etag-1';
	const putStates: AppState[] = [];

	const mounted = createMountedPageHarness({
		fetch: async (input, init) => {
			const url = new URL(String(input), 'http://127.0.0.1:4173');
			const method = (init?.method ?? 'GET').toUpperCase();
			if (url.pathname === '/api/auth') {
				return new Response(
					JSON.stringify({
						user: signedInUser,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null,
						capabilities: { emailDelivery: false, recipeSearch: false }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.pathname === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: structuredClone(serverState),
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{ status: 200, headers: { 'content-type': 'application/json', etag: serverEtag } }
				);
			}
			if (url.pathname === '/api/state' && method === 'PUT') {
				const body = JSON.parse(String(init?.body ?? '{}')) as { state: AppState };
				putStates.push(structuredClone(body.state));
				serverState = structuredClone(body.state);
				serverEtag = 'etag-2';
				return new Response(JSON.stringify({ state: structuredClone(serverState) }), {
					status: 200,
					headers: { 'content-type': 'application/json', etag: serverEtag }
				});
			}
			if (url.pathname === '/api/models') {
				return Response.json({ providers: [] });
			}
			if (url.pathname === '/api/voice') {
				return Response.json({ localAvailable: false });
			}
			return new Response(
				JSON.stringify({ configured: false, mode: 'unavailable', accounts: [] }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		}
	});

	try {
		await flushAsyncTurns();
		assert.equal(mounted.api.syncReady, true);

		mounted.setOnline(false);
		assert.equal(mounted.api.online, false);

		mounted.api.kitchen.shopping.push({
			id: 'offline-lemons',
			name: 'Meyer lemons',
			quantity: 4,
			unit: 'piece',
			checked: false
		});
		await mounted.flushTick();
		assert.equal(mounted.api.pendingSync, true);
		assert.equal(mounted.journalWrites.length, 1);

		await new Promise((resolve) => setTimeout(resolve, syncMod.DEFAULT_SYNC_COALESCE_MS + 60));
		assert.equal(putStates.length, 0, 'no PUT attempted while offline');

		mounted.setOnline(true);
		await flushAsyncTurns(10);
		assert.equal(
			putStates.length,
			1,
			'reconnectKitchen syncs pending journal immediately on online'
		);
		assert.equal(putStates[0]?.shopping[0]?.id, 'offline-lemons');
		assert.equal(mounted.api.pendingSync, false);
	} finally {
		mounted.dispose();
	}
});

test('+page.svelte warmModal, warmSettings, offline idle reschedule, and applyButler chunk failure handling', async () => {
	const modMap = createModuleMap();
	const chunkLoads: string[] = [];
	let failButlerChunk = true;
	let mountCleanup: (() => void) | undefined;
	modMap.svelte = {
		...svelte,
		onMount: (fn: () => (() => void) | void) => {
			mountCleanup = fn() ?? undefined;
		}
	};

	const trackedChunks = new Set([
		'#lib/components/RecipeDetail.svelte',
		'#lib/components/RecipeImport.svelte',
		'#lib/components/ButlerChat.svelte',
		'#lib/components/AIConnection.svelte',
		'#lib/components/VoiceSettings.svelte',
		'#lib/components/RecipeEditor.svelte',
		'#lib/butler.ts',
		'#lib/voice-capture.ts'
	]);

	const navState: {
		onLine: boolean;
		connection: { saveData: boolean; effectiveType?: string };
	} = {
		onLine: true,
		connection: { saveData: true, effectiveType: '4g' }
	};
	const idleScheduled = new Map<number, () => void>();
	const idleCancelled: number[] = [];
	let nextIdleId = 1;
	const windowListeners = new Map<string, Set<() => void>>();

	let api!: PlannerHarnessApi;
	let initialized = false;
	const storage = makeMemoryStorage() as unknown as Storage;
	storage.setItem('flavorithm-started', 'yes');

	const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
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
			TypeError,
			Promise,
			URL,
			Response,
			Request,
			AbortController,
			AbortSignal,
			crypto,
			console,
			setTimeout: (fn: () => void, ms?: number) => {
				const handle = setTimeout(() => {
					pendingTimers.delete(handle);
					fn();
				}, ms);
				pendingTimers.add(handle);
				return handle;
			},
			clearTimeout: (handle: ReturnType<typeof setTimeout>) => {
				pendingTimers.delete(handle);
				clearTimeout(handle);
			},
			setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
			clearInterval,
			requestIdleCallback: (cb: () => void) => {
				const id = nextIdleId++;
				idleScheduled.set(id, cb);
				return id;
			},
			cancelIdleCallback: (id: number) => {
				idleCancelled.push(id);
				idleScheduled.delete(id);
			},
			localStorage: storage,
			navigator: navState,
			document: {
				documentElement: {
					dataset: {},
					style: { setProperty: () => {}, removeProperty: () => {} },
					classList: { toggle: () => {} }
				},
				visibilityState: 'visible',
				activeElement: null,
				getElementById: () => null,
				addEventListener: () => {},
				removeEventListener: () => {}
			},
			window: {
				location: {
					href: 'http://127.0.0.1:4173/',
					assign: () => {},
					reload: () => {}
				},
				history: { replaceState: () => {} },
				scrollTo: () => {},
				setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
				clearInterval,
				addEventListener: (type: string, fn: () => void) => {
					if (!windowListeners.has(type)) windowListeners.set(type, new Set());
					windowListeners.get(type)!.add(fn);
				},
				removeEventListener: (type: string, fn: () => void) => {
					windowListeners.get(type)?.delete(fn);
				}
			},
			fetch: async (input: unknown) => {
				const url = String(input);
				if (url.startsWith('/api/auth')) {
					return new Response(
						JSON.stringify({
							user: null,
							authMode: 'local',
							capabilities: { emailDelivery: false, recipeSearch: false }
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			},
			__onPlannerInit: (instance: PlannerHarnessApi) => {
				api = instance;
			}
		},
		onSandbox: (sandbox) => {
			const baseRequire = sandbox.require as (id: string) => unknown;
			sandbox.require = (id: string) => {
				if (initialized && trackedChunks.has(id)) {
					chunkLoads.push(id);
					if (id === '#lib/butler.ts' && failButlerChunk) {
						throw new TypeError('Failed to fetch dynamically imported module: butler.js');
					}
				}
				return baseRequire(id);
			};
		}
	});
	const dispose = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	initialized = true;

	try {
		// 1. With saveData = true (or effectiveType = 2g), neither initial idle nor hover/focus warms chunks.
		assert.equal(idleScheduled.size, 0);
		api.warmModal('recipeDetail');
		api.warmSettings();
		navState.connection = { saveData: false, effectiveType: '2g' };
		api.warmModal('recipeImport');
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual([...chunkLoads], []);

		// 2. With saveData = false and 4g, hover/focus warms and deduplicates.
		navState.connection = { saveData: false, effectiveType: '4g' };
		api.warmModal('recipeDetail');
		api.warmModal('recipeDetail');
		api.warmSettings();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(
			[...chunkLoads],
			[
				'#lib/components/RecipeDetail.svelte',
				'#lib/components/VoiceSettings.svelte',
				'#lib/components/AIConnection.svelte'
			]
		);

		// 3. Online/offline window events schedule, cancel on offline, and reschedule remaining chunks on online.
		for (const fn of windowListeners.get('online') ?? []) fn();
		assert.equal(idleScheduled.size, 1);
		// Run first idle slice (recipeDetail is already cached, so 0 new loads; next slice queues recipeImport).
		const [[firstId, firstCb]] = idleScheduled.entries();
		idleScheduled.delete(firstId);
		firstCb();
		await new Promise((resolve) => setTimeout(resolve, 10));
		const [[secondId, secondCb]] = idleScheduled.entries();
		idleScheduled.delete(secondId);
		secondCb();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(chunkLoads.includes('#lib/components/RecipeImport.svelte'), true);
		assert.equal(idleScheduled.size, 1);

		const pendingBeforeOffline = [...idleScheduled.keys()][0];
		navState.onLine = false;
		for (const fn of windowListeners.get('offline') ?? []) fn();
		assert.equal(idleCancelled.includes(pendingBeforeOffline), true);
		assert.equal(idleScheduled.size, 0);

		navState.onLine = true;
		for (const fn of windowListeners.get('online') ?? []) fn();
		assert.equal(idleScheduled.size, 1);

		// 4. applyButler maps dynamic butlerCommands chunk failures to a friendly message, then retries cleanly.
		const command = {
			type: 'shopping.upsert',
			item: { id: 'shop-lemons', name: 'lemons', quantity: 2, unit: 'piece', checked: false }
		};
		const snapshot = JSON.stringify(api.kitchen);
		await assert.rejects(() => api.applyButler([command], snapshot), {
			message: 'Could not load Basil’s kitchen actions. Check your connection and try again.'
		});
		assert.equal(JSON.stringify(api.kitchen), snapshot);

		failButlerChunk = false;
		const nextSnapshot = await api.applyButler([command], snapshot);
		assert.notEqual(nextSnapshot, snapshot);
		assert.equal(
			api.kitchen.shopping.some((item) => item.name.toLowerCase() === 'lemons'),
			true
		);

		// 5. Cold Ask Basil handoff from RecipeDetail opens lazy ButlerChat and Escape on fallback restores pinned recipe.
		const handoffRecipe = api.kitchen.recipes[0]!;
		const readSelected = (): Recipe | null => api.selected;
		api.selected = handoffRecipe;
		api.selectedDetailTab = 'nutrition';
		api.askBasilFromRecipe(handoffRecipe, 5);
		assert.equal(readSelected(), null);
		assert.equal(api.butlerOpen, true);
		assert.equal(api.pinnedButlerRecipeId, handoffRecipe.id);
		api.handleWindowKeydown({ key: 'Escape', defaultPrevented: false } as KeyboardEvent);
		assert.equal(api.butlerOpen, false);
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(readSelected()?.id, handoffRecipe.id);
		assert.equal(api.selectedMealServings, 5);
		assert.equal(api.selectedDetailTab, 'nutrition');
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(chunkLoads.includes('#lib/components/ButlerChat.svelte'), true);
		assert.equal(api.butlerOpen, false);
	} finally {
		mountCleanup?.();
		dispose();
		for (const handle of pendingTimers) clearTimeout(handle);
		statusMod.resetStatus();
	}
});

test('page notify scopes undo toasts to userId:householdId and suppresses undo across account, household, logout, and deleteAccount changes', async () => {
	statusMod.resetStatus();
	const currentToast = () => statusMod.statusStore.state.toast;
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.user = {
			id: 'u-alpha',
			name: 'Alpha',
			email: 'alpha@example.test',
			householdId: 'house-1'
		};
		svelteClient.flush();
		assert.equal(api.statusOwner, 'u-alpha:house-1');

		let alphaUndoCalls = 0;
		api.notify(
			'Device storage is full. Export your kitchen before leaving.',
			() => {
				alphaUndoCalls += 1;
			},
			'Export now'
		);
		assert.equal(currentToast()?.owner, 'u-alpha:house-1');
		assert.equal(api.toastActionLabel, 'Export now');

		// Household change clears/hides the previous household toast and blocks old undo callbacks.
		api.user = {
			...api.user,
			householdId: 'house-2'
		};
		svelteClient.flush();
		assert.equal(api.statusOwner, 'u-alpha:house-2');
		assert.equal(currentToast(), null);
		assert.equal(api.toastActionLabel, 'Undo');
		assert.equal(statusMod.runToastUndo('u-alpha:house-1'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(alphaUndoCalls, 0);

		// Account switch clears/hides the previous account toast and blocks old undo callbacks.
		let house2UndoCalls = 0;
		api.notify('Removed tomatoes', () => {
			house2UndoCalls += 1;
		});
		assert.equal(currentToast()?.owner, 'u-alpha:house-2');

		api.user = {
			id: 'u-beta',
			name: 'Beta',
			email: 'beta@example.test',
			householdId: 'house-2'
		};
		svelteClient.flush();
		assert.equal(api.statusOwner, 'u-beta:house-2');
		assert.equal(currentToast(), null);
		assert.equal(statusMod.runToastUndo('u-alpha:house-2'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(house2UndoCalls, 0);

		// Logout clears untimed undo toast and blocks old undo callbacks.
		let betaUndoCalls = 0;
		api.notify('Removed olive oil', () => {
			betaUndoCalls += 1;
		});
		assert.equal(currentToast()?.owner, 'u-beta:house-2');
		await api.logout();
		svelteClient.flush();
		assert.equal(api.statusOwner, 'guest:');
		assert.equal(currentToast()?.undo ?? null, null);
		assert.equal(statusMod.runToastUndo('u-beta:house-2'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(betaUndoCalls, 0);

		// deleteAccount clears untimed undo toast and blocks old undo callbacks.
		api.user = {
			id: 'u-gamma',
			name: 'Gamma',
			email: 'gamma@example.test',
			householdId: 'house-3'
		};
		svelteClient.flush();
		api.deletePassword = 'valid-delete-password';
		let gammaUndoCalls = 0;
		api.notify('Removed garlic', () => {
			gammaUndoCalls += 1;
		});
		assert.equal(currentToast()?.owner, 'u-gamma:house-3');
		await api.deleteAccount({ preventDefault: () => {} } as SubmitEvent);
		svelteClient.flush();
		assert.equal(api.statusOwner, 'guest:');
		assert.equal(currentToast()?.undo ?? null, null);
		assert.equal(statusMod.runToastUndo('u-gamma:house-3'), false);
		assert.equal(statusMod.runToastUndo(), false);
		assert.equal(gammaUndoCalls, 0);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('closeRecipeDetail and closeRecipeEditor isolate state from modal closeDialog branches', () => {
	assert.match(rawPageSource, /<RecipeDetail[\s\S]*?\bclose=\{closeRecipeDetail\}/);
	assert.match(rawPageSource, /<RecipeEditor[\s\S]*?\bcancel=\{closeRecipeEditor\}/);

	const { api, dispose } = createReactivePlanner();
	try {
		const detailRecipe = makeRecipe('detail-1', 'Lemon Orzo');
		const draftRecipe = makeRecipe('draft-1', 'Draft Focaccia');
		const deleteTarget = { ...makeRecipe('delete-1', 'Saved Tart'), saved: true };
		api.kitchen = {
			...api.kitchen,
			recipes: [...api.kitchen.recipes, detailRecipe, deleteTarget]
		};

		// Closing RecipeDetail clears only selected/selectedMealServings even if a modal or editor is open
		api.selected = detailRecipe;
		api.selectedMealServings = 6;
		api.plannedRecipe = detailRecipe;
		api.modal = 'plan';
		api.resumeDialog = 'settings';
		api.editingRecipe = draftRecipe;
		api.editingRecipeMode = 'create';

		api.closeRecipeDetail();
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.modal, 'plan');
		assert.equal(api.resumeDialog, 'settings');
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.editingRecipeMode, 'create');

		// Closing RecipeEditor clears only editingRecipe/editingRecipeMode without touching modal or selected
		api.selected = detailRecipe;
		api.selectedMealServings = 4;
		api.closeRecipeEditor();
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.modal, 'plan');
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.selectedMealServings, 4);

		// closeDialog on modal === 'plan' clears modal and plannedRecipe while preserving open selected RecipeDetail
		api.resumeDialog = '';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.plannedRecipe, null);
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.selectedMealServings, 4);

		// closeDialog on non-plan modals (e.g. deleteRecipe) clears modal/recipeToDelete without clearing selected
		api.selected = detailRecipe;
		api.selectedMealServings = 5;
		api.recipeToDelete = deleteTarget;
		api.modal = 'deleteRecipe';
		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.recipeToDelete, null);
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.selectedMealServings, 5);
	} finally {
		dispose();
	}
});

test('handleWindowKeydown dismisses one Escape layer at a time in strict precedence order', async () => {
	const { api, dispose } = createReactivePlanner();
	try {
		const detailRecipe = makeRecipe('esc-detail', 'Herbed Polenta');
		const draftRecipe = makeRecipe('esc-draft', 'Draft Gnocchi');
		api.kitchen = {
			...api.kitchen,
			recipes: [...api.kitchen.recipes, detailRecipe]
		};
		const lot = api.kitchen.pantry[0];
		assert.ok(lot);

		let butlerCloseCalls = 0;
		api.setButlerChat({
			close: () => {
				butlerCloseCalls += 1;
				api.butlerOpen = false;
			}
		});

		api.editingRecipe = draftRecipe;
		api.editingRecipeMode = 'create';
		api.modal = 'auth';
		api.resumeDialog = 'settings';
		api.selected = detailRecipe;
		api.selectedMealServings = 3;
		api.butlerOpen = true;
		api.mobileNav = true;
		api.pantryDraft = {
			id: lot.id,
			quantity: String(lot.quantity),
			unit: lot.unit,
			category: lot.category ?? 'Pantry',
			expires: lot.expires ?? ''
		};

		const makeKeyEvent = (key: string, prePrevented = false) => {
			let prevented = prePrevented;
			return {
				key,
				get defaultPrevented() {
					return prevented;
				},
				preventDefault() {
					prevented = true;
				}
			} as unknown as KeyboardEvent;
		};

		// Already-handled Escape (e.g. open SearchPicker or inner dialog stop/preventDefault) is ignored
		api.handleWindowKeydown(makeKeyEvent('Escape', true));
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.modal, 'auth');

		// Non-Escape key is ignored
		api.handleWindowKeydown(makeKeyEvent('Enter'));
		assert.equal(api.editingRecipe?.id, draftRecipe.id);

		// 1. Steps topmost modal from auth back to resumeDialog ('settings') without touching underlying editingRecipe
		const esc1 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc1);
		assert.equal(esc1.defaultPrevented, true);
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, '');
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.butlerOpen, true);
		assert.equal(api.mobileNav, true);
		assert.ok(api.pantryDraft);

		// 2. Dismisses modal ('settings' -> '') while keeping editingRecipe intact
		const esc2 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc2);
		assert.equal(esc2.defaultPrevented, true);
		assert.equal(api.modal, '');
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		assert.equal(api.selected?.id, detailRecipe.id);

		// 3. Dismisses editingRecipe next
		const esc3 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc3);
		assert.equal(esc3.defaultPrevented, true);
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.selected?.id, detailRecipe.id);
		assert.equal(api.butlerOpen, true);

		// 4. Dismisses selected RecipeDetail
		const esc4 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc4);
		assert.equal(esc4.defaultPrevented, true);
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.butlerOpen, true);
		assert.equal(api.mobileNav, true);

		// 5. Closes ButlerChat
		const esc5 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc5);
		assert.equal(esc5.defaultPrevented, true);
		assert.equal(butlerCloseCalls, 1);
		assert.equal(api.butlerOpen, false);
		assert.equal(api.mobileNav, true);
		assert.ok(api.pantryDraft);

		api.page = 'shopping';
		if (api.kitchen.shopping.length === 0) {
			api.kitchen.shopping = [
				{ id: 'shop-1', name: 'Lemons', quantity: 3, unit: 'pieces', checked: false }
			];
		}
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.kitchen.shopping[0].name = 'Edited lemons';
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0].id);

		// 6. Closes mobileNav drawer before inline voice or row edits
		const esc6 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc6);
		assert.equal(esc6.defaultPrevented, true);
		assert.equal(api.mobileNav, false);
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0].id);
		assert.ok(api.pantryDraft);

		// 6b. Cancels active inline shopping voice session before cancelling shopping row edit
		api.setVoiceStateForTest({ target: 'shopping', starting: true });
		assert.equal(api.voiceBusy, true);
		const escVoice = makeKeyEvent('Escape');
		api.handleWindowKeydown(escVoice);
		assert.equal(escVoice.defaultPrevented, true);
		assert.equal(api.voiceTarget, '');
		assert.equal(api.voiceBusy, false);
		assert.equal(api.editingShoppingId, api.kitchen.shopping[0].id);
		assert.ok(api.pantryDraft);

		// 7. Cancels active shopping row edit when on the shopping page
		const esc7 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc7);
		assert.equal(esc7.defaultPrevented, true);
		assert.equal(api.editingShoppingId, '');
		assert.equal(api.kitchen.shopping[0].name, 'Lemons');
		assert.ok(api.pantryDraft);

		// 8. Cancels inline pantryDraft edit last
		const esc8 = makeKeyEvent('Escape');
		api.handleWindowKeydown(esc8);
		assert.equal(esc8.defaultPrevented, true);
		assert.equal(api.pantryDraft, null);
		await Promise.resolve();
		await Promise.resolve();

		// Also delegates editingRecipe window Escape to RecipeEditor.requestCancel when mounted
		let requestCancelCalls = 0;
		api.editingRecipe = draftRecipe;
		api.setRecipeEditor({
			requestCancel: () => {
				requestCancelCalls += 1;
			}
		});
		const escGuard = makeKeyEvent('Escape');
		api.handleWindowKeydown(escGuard);
		assert.equal(escGuard.defaultPrevented, true);
		assert.equal(requestCancelCalls, 1);
		assert.equal(api.editingRecipe?.id, draftRecipe.id);
		api.editingRecipe = null;

		// scheduleVoiceIdleFocus skips inert/disconnected background triggers when dictation opened modal='pantry'
		api.modal = 'pantry';
		let inertFocusCalls = 0;
		let modalVoiceFocusCalls = 0;
		const inertDiscoverTrigger = {
			isConnected: true,
			disabled: false,
			closest: (selector: string) => (selector.includes('[inert]') ? ({} as Element) : null),
			focus: () => {
				inertFocusCalls += 1;
			}
		} as unknown as HTMLElement;
		const modalVoiceBtn = {
			isConnected: true,
			disabled: false,
			closest: () => null,
			focus: () => {
				modalVoiceFocusCalls += 1;
			}
		} as unknown as HTMLButtonElement;
		api.setPantryVoiceButton(modalVoiceBtn);
		api.scheduleVoiceIdleFocus('pantry', inertDiscoverTrigger);
		await Promise.resolve();
		await Promise.resolve();
		assert.equal(inertFocusCalls, 0);
		assert.equal(modalVoiceFocusCalls, 1);
	} finally {
		dispose();
		statusMod.resetStatus();
	}
});

test('+page.svelte exportKitchen commits inline edits, merges account state, and distinguishes 401 expiry and offline modes', async () => {
	statusMod.resetStatus();
	let fetchCalls = 0;
	const harness = createReactivePlanner({
		fetch: (async () => {
			fetchCalls += 1;
			throw new Error('Guest export must not call fetch');
		}) as typeof fetch
	});

	try {
		const { api, downloads, navigatorState, setFetch } = harness;

		// 1. Guest export: zero network calls, source='guest', guest toast.
		api.user = null;
		const guestState = dataMod.createInitialState();
		guestState.pantry = [
			{ id: 'mint', name: 'Mint', quantity: 1, unit: 'bunch', category: 'Produce' }
		];
		api.kitchen = guestState;
		await api.exportKitchen();

		assert.equal(fetchCalls, 0);
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-kitchen.json');
		const guestEnvelope = JSON.parse(downloads[0].content);
		assert.equal(guestEnvelope.source, 'guest');
		assert.equal(guestEnvelope.hasPendingChanges, false);
		assert.equal(guestEnvelope.state.pantry[0]?.id, 'mint');
		assert.match(api.toast, /guest kitchen data exported/i);

		// 2. Signed-in online export with uncommitted inline pantry draft: commits draft, stages, merges with /api/export.
		const signedInUser: User = {
			id: 'page-cook',
			name: 'Page Cook',
			email: 'page@example.test',
			householdId: 'page-home'
		};
		const baseline = dataMod.createNewUserState();
		baseline.pantry = [
			{ id: 'beans', name: 'Black beans', quantity: 2, unit: 'can', category: 'Canned goods' }
		];
		api.user = signedInUser;
		api.online = true;
		navigatorState.onLine = true;
		api.kitchenLoaded = true;
		api.initKitchenSyncForTest(signedInUser, baseline, 'etag-page-1');
		api.ready = true;

		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftQuantity('9');

		const serverState = structuredClone(baseline);
		serverState.shopping = [
			{ id: 'cilantro', name: 'Cilantro', quantity: 1, unit: 'bunch', checked: false }
		];
		let exportCalls = 0;
		setFetch((async (input, init) => {
			if (input !== '/api/export') {
				return Response.json({ ok: true });
			}
			exportCalls += 1;
			assert.equal(init?.redirect, 'manual');
			return Response.json({
				exportedAt: '2026-11-24T18:00:00.000Z',
				user: { ...signedInUser, emailVerified: true },
				state: serverState
			});
		}) as typeof fetch);

		await api.exportKitchen();
		assert.equal(exportCalls, 1);
		assert.equal(downloads.length, 2);
		const accountEnvelope = JSON.parse(downloads[1].content);
		assert.equal(accountEnvelope.source, 'account');
		assert.equal(accountEnvelope.hasPendingChanges, true);
		assert.equal(accountEnvelope.state.pantry[0]?.quantity, 9);
		assert.equal(accountEnvelope.state.shopping[0]?.id, 'cilantro');
		assert.match(api.toast, /merged account and kitchen data exported/i);

		// 3. Expired session (401) while online via exportPendingChanges: no retry and household export locks.
		let auth401Calls = 0;
		setFetch((async () => {
			auth401Calls += 1;
			return Response.json({ error: 'Authentication required' }, { status: 401 });
		}) as typeof fetch);

		api.exportPendingChanges();
		// Wait for async exportKitchen triggered by exportPendingChanges.
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));

		assert.equal(auth401Calls, 1);
		assert.equal(downloads.length, 2);
		assert.match(api.toast, /sign in again/i);
		assert.doesNotMatch(api.toast, /offline device kitchen data/i);

		// 4. Slow/timed-out /api/export retries once and shows distinct timeout toast on fallback.
		api.clearSessionExpired();
		api.modal = '';
		let timeoutAttempts = 0;
		setFetch((async (input) => {
			if (input !== '/api/export') return Response.json({ ok: true });
			timeoutAttempts += 1;
			throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
		}) as typeof fetch);

		await api.exportKitchen();
		assert.equal(timeoutAttempts, 2);
		assert.equal(downloads.length, 3);
		assert.equal(JSON.parse(downloads[2].content).source, 'offline');
		assert.match(api.toast, /took too long/i);

		// 5. Offline mode skips network calls and shows offline backup toast.
		navigatorState.onLine = false;
		let offlineCalls = 0;
		setFetch((async () => {
			offlineCalls += 1;
			throw new Error('Offline mode must not call fetch');
		}) as typeof fetch);

		await api.exportKitchen();
		assert.equal(offlineCalls, 0);
		assert.equal(downloads.length, 4);
		assert.equal(JSON.parse(downloads[3].content).source, 'offline');
		assert.match(api.toast, /offline device kitchen data/i);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('mounted +page.svelte preserves conflicted journal entries across unmodified setState echo and flushes microtasks before releasing writer lease on unmount', async () => {
	const signedInUser: User = {
		id: 'u-echo',
		name: 'Chef Grace',
		email: 'grace@example.test',
		householdId: 'h-echo'
	};
	const base = dataMod.createNewUserState();
	base.preferences.maxTime = 45;
	let serverState = structuredClone(base);
	let serverEtag = '"etag-1"';
	let logoutCalls = 0;

	const harness = createMountedPageHarness({
		fetch: async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const method = (init?.method || 'GET').toUpperCase();
			if (url.startsWith('/api/auth') && method === 'GET') {
				return Response.json({
					authMode: 'local',
					user: signedInUser,
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			if (url.startsWith('/api/auth') && method === 'POST') {
				logoutCalls += 1;
				return Response.json({ ok: true });
			}
			if (url.endsWith('/api/connections/chatgpt')) {
				return Response.json({ connected: false, accounts: [] });
			}
			if (url.includes('/api/models')) {
				return Response.json({ providers: [] });
			}
			if (url.endsWith('/api/voice')) {
				return Response.json({ localAvailable: false });
			}
			if (url.endsWith('/api/state') && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: serverState,
						userId: signedInUser.id,
						householdId: signedInUser.householdId
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json', etag: serverEtag }
					}
				);
			}
			throw new Error(`Unexpected fetch ${method} ${url}`);
		}
	});

	try {
		await flushAsyncTurns(8);
		assert.equal(harness.api.user?.id, signedInUser.id);
		assert.equal(harness.api.kitchen.preferences.maxTime, 45);

		const peerSync = syncMod.createKitchenSync({
			storage: harness.storage,
			getUser: () => signedInUser,
			getState: () => structuredClone(serverState),
			setState: () => {},
			onStatus: () => {},
			transport: () => {
				throw new Error('Unused peer transport');
			}
		});
		peerSync.initialize(signedInUser, structuredClone(base), '"etag-1"');

		// Go offline and stage maxTime = 20 on this tab.
		harness.setOnline(false);
		harness.api.kitchen.preferences.maxTime = 20;
		await harness.flushTick();

		// Simulate the concurrent leased peer tab staging maxTime = 60 and the server also advancing to 60.
		await new Promise((resolve) => setTimeout(resolve, 5));
		const peerEdit = structuredClone(base);
		peerEdit.preferences.maxTime = 60;
		peerSync.stage(peerEdit);

		serverState = structuredClone(base);
		serverState.preferences.maxTime = 60;
		serverEtag = '"etag-2"';

		// Re-adopt remote state via adoptKitchen -> initialize -> setState (viewState becomes 60 while own slot stays 20).
		harness.setOnline(true);
		harness.api.adoptKitchen(serverState);
		await flushAsyncTurns(4);
		assert.equal(harness.api.kitchen.preferences.maxTime, 60);
		const journalKeysBeforeLogout = [...harness.storageStore.keys()].filter((key) =>
			key.startsWith('flavorithm-pending-journal:')
		);
		assert.equal(journalKeysBeforeLogout.length, 2);

		// Calling logout() without modifying kitchen runs flushKitchen() with { echo: true }, preserving own slot (20) and blocking logout on unresolved conflict.
		await harness.api.logout();
		assert.equal(logoutCalls, 0);
		assert.equal(
			[...harness.storageStore.keys()].filter((key) =>
				key.startsWith('flavorithm-pending-journal:')
			).length,
			2,
			'unmodified sync echo must not retire conflicted own journal slot during flushKitchen()'
		);

		// Schedule a microtask edit right before unmount: dispose() must flush the edit into the journal AND still release this tab's writer lease.
		peerSync.releaseLease();
		harness.api.kitchen.preferences.allergies = 'sesame';
		harness.flush();
	} finally {
		harness.dispose();
	}

	const remainingLeases = [...harness.storageStore.keys()].filter((key) =>
		key.startsWith('flavorithm-writer-lease:')
	);
	assert.equal(
		remainingLeases.length,
		0,
		'unmount must flush pending persistence before releasing writer lease so no orphaned lease remains'
	);
	const savedOwnRecords = [...harness.storageStore.entries()]
		.filter(([key]) => key.startsWith('flavorithm-pending-journal:'))
		.map(([, raw]) => JSON.parse(raw));
	assert.equal(
		savedOwnRecords.some((entry) => entry.local?.preferences?.allergies === 'sesame'),
		true,
		'unmount flush durably stages pending microtask edit'
	);
});

test('+page.svelte pantry grouping, sorting, stock filters, and collapse controls remain client-only and render flat lists for single-category or non-grouped sorts', () => {
	let syncWrites = 0;
	const harness = createReactivePlanner({
		fetch: (async (input, init) => {
			if (input === '/api/state' && init?.method === 'PUT') {
				syncWrites += 1;
			}
			return Response.json({ ok: true });
		}) as typeof fetch
	});

	try {
		const { api } = harness;
		const signedInUser: User = {
			id: 'pantry-cook',
			name: 'Pantry Cook',
			email: 'pantry@example.test',
			householdId: 'pantry-home'
		};
		const baseline = dataMod.createNewUserState();
		baseline.pantry = [
			{ id: 'rice', name: 'Jasmine rice', quantity: 2, unit: 'cups', category: 'Grains' },
			{
				id: 'milk',
				name: 'Whole milk',
				quantity: 1,
				unit: 'qt',
				category: 'Dairy & eggs',
				expires: '2026-10-18'
			},
			{
				id: 'spinach',
				name: 'Baby spinach',
				quantity: 2,
				unit: 'cups',
				category: 'Produce',
				expires: '2026-10-22'
			},
			{ id: 'beans', name: 'Chickpeas', quantity: 0, unit: 'can', category: 'Canned goods' }
		];
		api.user = signedInUser;
		api.kitchen = structuredClone(baseline);
		api.kitchenLoaded = true;
		api.initKitchenSyncForTest(signedInUser, baseline, 'etag-pantry-1');
		api.ready = true;
		api.page = 'pantry';

		assert.equal(api.pantrySort, 'category');
		assert.equal(api.pantryStock, 'all');
		assert.equal(api.shouldGroupPantry, true);
		assert.deepEqual(workflowsMod.summarizePantryStock(api.kitchen.pantry), {
			total: 4,
			inStock: 3,
			lowStock: 0,
			depleted: 1
		});
		assert.deepEqual(
			workflowsMod
				.groupPantryByCategory(api.filteredPantry)
				.map((group) => `${group.label} (${group.count})`),
			['Canned goods (1)', 'Dairy & eggs (1)', 'Grains (1)', 'Produce (1)']
		);

		// Collapsing a category section and switching stock/sort modes never mutates kitchen.pantry or sends PUT /api/state.
		api.togglePantryCategorySection('grains');
		assert.equal(Boolean(api.collapsedPantryCategories.grains), true);
		api.togglePantryCategorySection('grains');
		assert.equal(Boolean(api.collapsedPantryCategories.grains), false);

		// Single category pill switches to flat list.
		api.pantryCategory = 'Produce';
		assert.equal(api.shouldGroupPantry, false);
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['spinach']
		);

		// Best before sort under All categories switches to flat list with expired/soonest dates first and undated last.
		api.pantryCategory = 'all';
		api.pantrySort = 'expires';
		assert.equal(api.shouldGroupPantry, false);
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['milk', 'spinach', 'beans', 'rice']
		);

		// Stock-status filters isolate active and depleted zero-quantity rows.
		api.pantrySort = 'added';
		api.pantryStock = 'in-stock';
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['rice', 'milk', 'spinach']
		);
		api.pantryStock = 'out-of-stock';
		assert.deepEqual(
			api.visiblePantry.map((item) => item.id),
			['beans']
		);

		// resetPantryFilters restores defaults cleanly.
		api.pantryQuery = 'bean';
		api.togglePantryCategorySection('produce');
		api.resetPantryFilters();
		assert.equal(api.pantryQuery, '');
		assert.equal(api.pantryCategory, 'all');
		assert.equal(api.pantryFilter, 'all');
		assert.equal(api.pantryStock, 'all');
		assert.equal(api.pantrySort, 'category');
		assert.equal(Object.keys(api.collapsedPantryCategories).length, 0);
		assert.equal(syncWrites, 0);

		// SSR renders separate active and depleted summary counts plus Sort by and Filter pantry by stock status controls.
		const { html } = renderPlannerHtml((ssrApi) => {
			ssrApi.page = 'pantry';
			ssrApi.kitchen = structuredClone(baseline);
		});
		assert.match(html, /<b>3<\/b>\s*in stock/);
		assert.match(html, /<b>1<\/b>\s*depleted/);
		assert.match(html, /Clear depleted items/);
		assert.match(html, /Filter pantry by stock status/);
		assert.match(html, /Category sections/);
		assert.match(html, /Best before/);
		assert.match(html, /Name A to Z/);
		assert.match(html, /Date added/);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte inline pantry edit keeps invalid drafts open, preserves id, and restores trigger focus', async () => {
	const focusedSelectors: string[] = [];
	const harness = createReactivePlanner({
		querySelector: (selector) => ({
			focus: () => {
				focusedSelectors.push(selector);
			}
		})
	});

	try {
		const { api } = harness;
		const initial = dataMod.createNewUserState();
		initial.pantry = [
			{ id: 'lot-paprika', name: 'Paprika', quantity: 1, unit: 'jar', category: 'Spices' }
		];
		api.kitchen = initial;
		api.page = 'pantry';

		// 1. Rename + move to a collapsed category -> auto-expands category, preserves id, focuses edit trigger.
		api.togglePantryCategorySection('herbs');
		assert.equal(Boolean(api.collapsedPantryCategories.herbs), true);
		focusedSelectors.length = 0;

		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.equal(api.pantryDraft?.name, 'Paprika');
		api.setPantryDraftFields({
			name: `  Smoked paprika ${'x'.repeat(210)}  `,
			category: 'Herbs'
		});
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0].name, 'Paprika');
		assert.ok(api.pantryDraft);

		api.setPantryDraftFields({ name: `Smoked paprika ${'x'.repeat(185)}` });
		await api.savePantryEdit();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].id, 'lot-paprika');
		assert.equal(api.kitchen.pantry[0].name.length, 200);
		assert.match(api.kitchen.pantry[0].name, /^Smoked paprika x+$/);
		assert.equal(api.kitchen.pantry[0].category, 'Herbs');
		assert.equal(Boolean(api.collapsedPantryCategories.herbs), false);
		assert.equal(
			focusedSelectors.at(-1),
			'.pantry-row:not([inert]) [data-pantry-edit="lot-paprika"]'
		);

		// 2. A blank name keeps the editor open without overwriting the item.
		const previousName = api.kitchen.pantry[0].name;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftFields({ name: '   ' });
		await api.savePantryEdit();
		assert.ok(api.pantryDraft);
		assert.equal(api.kitchen.pantry[0].name, previousName);

		// 3. Cancel restores focus to the row edit trigger without mutating the item.
		focusedSelectors.length = 0;
		await api.startPantryEdit(api.kitchen.pantry[0]);
		api.setPantryDraftFields({ name: 'Temporary draft name' });
		await api.cancelPantryEdit();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].name, previousName);
		assert.equal(
			focusedSelectors.at(-1),
			'.pantry-row:not([inert]) [data-pantry-edit="lot-paprika"]'
		);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte shopping quick-add and movePurchasedToPantry infer pantry categories from existing lots, names, and [Category] tags', () => {
	const harness = createReactivePlanner();

	try {
		const { api } = harness;
		const initial = dataMod.createNewUserState();
		initial.pantry = [
			{ id: 'depleted-kimchi', name: 'Kimchi', quantity: 0, unit: 'jar', category: 'Ferments' }
		];
		api.kitchen = initial;
		api.page = 'shopping';

		api.shoppingText = '2 jars kimchi';
		api.addShoppingQuickItem();
		api.shoppingText = '1 qt whole milk';
		api.addShoppingQuickItem();
		api.shoppingText = 'nutritional yeast [Spices]';
		api.addShoppingQuickItem();

		assert.equal(api.kitchen.shopping.length, 3);
		assert.equal(api.kitchen.shopping[2].name, 'nutritional yeast');
		assert.equal(api.kitchen.shopping[2].category, 'Spices');

		for (const item of api.kitchen.shopping) {
			item.checked = true;
		}
		api.movePurchasedToPantry();

		assert.equal(api.kitchen.shopping.length, 0);
		const activeLots = api.kitchen.pantry.filter((item) => item.quantity > 0);
		assert.deepEqual(
			activeLots.map((item) => ({ name: item.name, category: item.category })),
			[
				{ name: 'Kimchi', category: 'Ferments' },
				{ name: 'whole milk', category: 'Dairy & eggs' },
				{ name: 'nutritional yeast', category: 'Spices' }
			]
		);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte duplicates saved and unsaved recipes non-destructively, enforces 250-recipe limit, marks stale nutrition, and executes share/Butler flows', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, downloads, navigatorState } = harness;
		const cloneRecipe = (value: Recipe): Recipe => JSON.parse(JSON.stringify(value)) as Recipe;
		const coverHash = 'c'.repeat(64);
		const originalSaved: Recipe = {
			...makeRecipe('tonight-chicken'),
			title: 'Herb Chicken',
			image: `/api/recipe-covers/${coverHash}`,
			source: 'https://example.com/herb-chicken',
			servings: 2,
			ingredients: [
				{ name: 'Chicken thighs', quantity: 12, unit: 'oz' },
				{ name: 'Olive oil', quantity: 1, unit: 'tbsp' }
			],
			steps: ['Roast chicken until golden.'],
			rating: 5,
			hidden: true,
			saved: true,
			nutritionStale: false
		};
		const unsavedDiscovery: Recipe = {
			...makeRecipe('unsaved-starter'),
			title: 'Sesame Bowls',
			servings: 2,
			ingredients: [{ name: 'Salmon', quantity: 10, unit: 'oz' }],
			steps: ['Broil salmon and serve over rice.'],
			saved: false,
			nutritionStale: false
		};
		const scheduledMeal: Meal = {
			id: 'meal-tonight',
			date: '2026-11-28',
			slot: 'Dinner',
			recipeId: originalSaved.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [originalSaved, unsavedDiscovery],
			meals: [scheduledMeal],
			preferences: {
				...dataMod.defaultPreferences,
				ratings: { [originalSaved.id]: 5 }
			}
		};

		// 1. Duplicate saved recipe at scaled servings (4): fresh ID, (Copy), scaled ingredients, cleared rating/hidden, preserved cover & source
		api.openDuplicateRecipe(originalSaved, 4);
		assert.equal(api.editingRecipeMode, 'create');
		assert.ok(api.editingRecipe);
		assert.notEqual(api.editingRecipe.id, originalSaved.id);
		assert.equal(api.editingRecipe.title, 'Herb Chicken (Copy)');
		assert.equal(api.editingRecipe.servings, 4);
		assert.equal(api.editingRecipe.ingredients[0].quantity, 24);
		assert.equal(api.editingRecipe.ingredients[1].quantity, 2);
		assert.equal(api.editingRecipe.image, `/api/recipe-covers/${coverHash}`);
		assert.equal(api.editingRecipe.source, 'https://example.com/herb-chicken');
		assert.equal('rating' in api.editingRecipe, false);
		assert.equal('hidden' in api.editingRecipe, false);

		// Save without changing draft ingredients/servings -> nutritionStale stays false, original recipe & scheduled meal untouched
		const duplicateId = api.editingRecipe.id;
		api.saveEditedRecipe(cloneRecipe(api.editingRecipe));
		assert.equal(api.editingRecipe, null);
		assert.equal(api.page, 'saved');
		const savedDuplicate = api.kitchen.recipes.find((item) => item.id === duplicateId)!;
		assert.ok(savedDuplicate);
		assert.equal(savedDuplicate.saved, true);
		assert.equal(savedDuplicate.provenance, 'manual');
		assert.equal(savedDuplicate.nutritionStale, false);
		assert.equal(savedDuplicate.image, `/api/recipe-covers/${coverHash}`);
		assert.deepEqual(
			cloneRecipe(api.kitchen.recipes.find((item) => item.id === originalSaved.id)!),
			originalSaved
		);
		assert.deepEqual(JSON.parse(JSON.stringify(api.kitchen.meals)), [scheduledMeal]);
		assert.equal(api.kitchen.preferences.ratings?.[duplicateId], undefined);
		assert.equal(api.kitchen.preferences.ratings?.[originalSaved.id], 5);

		// 2. Duplicate unsaved recipe and edit an ingredient without editing nutrition -> nutritionStale becomes true
		api.openDuplicateRecipe(unsavedDiscovery, 2);
		const openedUnsavedCopy = api.editingRecipe as Recipe | null;
		assert.ok(openedUnsavedCopy);
		const unsavedCopyDraft = cloneRecipe(openedUnsavedCopy);
		unsavedCopyDraft.title = 'Spicy Sesame Bowls';
		unsavedCopyDraft.ingredients.push({ name: 'Chili crisp', quantity: 1, unit: 'tbsp' });
		api.saveEditedRecipe(unsavedCopyDraft);
		const savedVariation = api.kitchen.recipes.find((item) => item.id === unsavedCopyDraft.id)!;
		assert.equal(savedVariation.saved, true);
		assert.equal(savedVariation.provenance, 'manual');
		assert.equal(savedVariation.nutritionStale, true);
		assert.match(api.toast, /refresh its nutrition estimate/i);
		assert.equal(api.kitchen.recipes.find((item) => item.id === unsavedDiscovery.id)?.saved, false);

		// 3. 250-recipe limit throws and keeps editingRecipe open
		const fullRecipes = Array.from({ length: MAX_RECIPES }, (_, index) =>
			makeRecipe(`full-${index}`)
		);
		api.kitchen = { ...api.kitchen, recipes: fullRecipes };
		api.openDuplicateRecipe(fullRecipes[0], 4);
		const openedBlockedDraft = api.editingRecipe as Recipe | null;
		assert.ok(openedBlockedDraft);
		const blockedDraft = cloneRecipe(openedBlockedDraft);
		assert.throws(() => api.saveEditedRecipe(blockedDraft), /250 recipes/);
		assert.ok(api.editingRecipe, 'editor remains open when 250-recipe storage limit is reached');
		assert.equal(api.kitchen.recipes.length, MAX_RECIPES);
		api.editingRecipe = null;

		// 3b. Valid 1-serving source (600,000 g) duplicated to 2 servings (1,200,000 g) does not clip silently,
		// rejects saving until the overflowing ingredient is reviewed, and marks nutritionStale on save
		const highMassSource: Recipe = {
			...makeRecipe('high-mass-source', 'Bulk Dough'),
			servings: 1,
			ingredients: [{ name: 'Bread flour', quantity: 600_000, unit: 'g' }],
			nutritionStale: false,
			saved: true
		};
		api.kitchen = { ...api.kitchen, recipes: [highMassSource] };
		api.openDuplicateRecipe(highMassSource, 2);
		const openedOverflowDraft = api.editingRecipe as Recipe | null;
		assert.ok(openedOverflowDraft);
		assert.equal(openedOverflowDraft.servings, 2);
		assert.equal(openedOverflowDraft.ingredients[0].quantity, 1_200_000);
		assert.throws(
			() => api.saveEditedRecipe(cloneRecipe(openedOverflowDraft)),
			/1,200,000 g.*exceeds the 1,000,000 limit/
		);
		assert.ok(api.editingRecipe, 'editor remains open when scaled ingredient exceeds editor limit');
		assert.equal(api.kitchen.recipes.length, 1);

		const reviewedOverflowDraft = cloneRecipe(openedOverflowDraft);
		reviewedOverflowDraft.ingredients[0].quantity = 1_000_000;
		api.saveEditedRecipe(reviewedOverflowDraft);
		assert.equal(api.editingRecipe, null);
		const savedReviewedCopy = api.kitchen.recipes.find(
			(item) => item.id === reviewedOverflowDraft.id
		)!;
		assert.ok(savedReviewedCopy);
		assert.equal(savedReviewedCopy.ingredients[0].quantity, 1_000_000);
		assert.equal(savedReviewedCopy.nutritionStale, true);
		assert.match(api.toast, /refresh its nutrition estimate/i);
		assert.equal(
			api.kitchen.recipes.find((item) => item.id === highMassSource.id)?.ingredients[0].quantity,
			600_000
		);

		// 4. Plain-text sharing: Web Share -> AbortError -> Clipboard toast -> .txt download
		api.kitchen = { ...api.kitchen, recipes: [originalSaved, unsavedDiscovery] };
		const webShared: Array<{ title?: string; text?: string }> = [];
		navigatorState.canShare = () => true;
		navigatorState.share = async (payload) => {
			webShared.push(payload);
		};
		await api.shareRecipe(originalSaved, 6);
		assert.equal(webShared.length, 1);
		assert.equal(webShared[0].title, 'Herb Chicken');
		assert.match(webShared[0].text ?? '', /6 servings/);
		assert.match(webShared[0].text ?? '', /- 36 oz Chicken thighs/);
		assert.equal(downloads.length, 0);

		let clipboardCopied = '';
		navigatorState.share = async () => {
			const abort = new Error('Cancelled');
			abort.name = 'AbortError';
			throw abort;
		};
		navigatorState.clipboard = {
			writeText: async (text) => {
				clipboardCopied = text;
			}
		};
		await api.shareRecipe(originalSaved, 6);
		assert.equal(clipboardCopied, '');
		assert.equal(downloads.length, 0);

		delete navigatorState.share;
		delete navigatorState.canShare;
		await api.shareRecipe(unsavedDiscovery, 4);
		assert.match(clipboardCopied, /Sesame Bowls/);
		assert.match(clipboardCopied, /- 20 oz Salmon/);
		assert.equal(api.toast, 'Recipe copied.');
		assert.equal(downloads.length, 0);

		navigatorState.clipboard = {
			writeText: async () => {
				throw new Error('Clipboard blocked');
			}
		};
		await api.shareRecipe(originalSaved, 4);
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-herb-chicken.txt');
		assert.equal(downloads[0].type, 'text/plain');
		assert.match(downloads[0].content, /- 24 oz Chicken thighs/);

		// 5. Basil applyButler executes recipe.duplicate and recipe.share effects after confirmation
		const snapshotBeforeButler = JSON.stringify(api.kitchen);
		await api.applyButler(
			[{ type: 'recipe.duplicate', id: unsavedDiscovery.id, servings: 6 }],
			snapshotBeforeButler
		);
		const butlerDuplicate = api.editingRecipe as Recipe | null;
		assert.ok(butlerDuplicate);
		assert.equal(butlerDuplicate.title, 'Sesame Bowls (Copy)');
		assert.equal(butlerDuplicate.servings, 6);
		assert.equal(butlerDuplicate.ingredients[0].quantity, 30);
		api.editingRecipe = null;

		const snapshotBeforeButlerShare = JSON.stringify(api.kitchen);
		await api.applyButler(
			[{ type: 'recipe.share', id: unsavedDiscovery.id, servings: 4 }],
			snapshotBeforeButlerShare
		);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(downloads.length, 2);
		assert.equal(downloads[1].filename, 'flavorithm-sesame-bowls.txt');
		assert.match(downloads[1].content, /- 20 oz Salmon/);

		// 6. Duplicating while an in-flight Host AI nutrition refresh is active cancels the request and protects the duplicate
		const chefUser: User = {
			id: 'user-1',
			name: 'Chef',
			email: 'chef@example.com',
			householdId: 'household-1'
		};
		api.user = chefUser;
		api.initKitchenSyncForTest(chefUser, api.kitchen, '"etag-dup"');
		api.hostAIModel = 'gpt-5.4';
		let abortedSignal = false;
		let resolveNutritionFetch!: (response: Response) => void;
		harness.setFetch((async (url, init) => {
			if (String(url) === '/api/ai') {
				init?.signal?.addEventListener('abort', () => {
					abortedSignal = true;
				});
				return await new Promise<Response>((resolve) => {
					resolveNutritionFetch = resolve;
				});
			}
			return new Response(JSON.stringify({ etag: '"etag-dup-2"' }), {
				status: 200,
				headers: { 'content-type': 'application/json', etag: '"etag-dup-2"' }
			});
		}) as typeof fetch);

		api.selected = originalSaved;
		const pendingNutrition = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.busy, false);

		api.openDuplicateRecipe(originalSaved, 4);
		assert.equal(abortedSignal, true);
		assert.equal(api.nutritionBusy, false);
		const guardedDraft = cloneRecipe(api.editingRecipe!);
		guardedDraft.ingredients.push({ name: 'Lemon zest', quantity: 1, unit: 'tsp' });
		api.saveEditedRecipe(guardedDraft);
		assert.equal(api.selected?.id, guardedDraft.id);
		assert.equal(api.selected?.nutritionStale, true);

		resolveNutritionFetch(
			new Response(
				JSON.stringify({
					calories: 999,
					fat: 40,
					saturatedFat: 10,
					sodium: 800,
					carbs: 20,
					fiber: 2,
					sugar: 3,
					protein: 88
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		await pendingNutrition;
		assert.equal(api.selected?.id, guardedDraft.id);
		assert.equal(api.selected?.nutritionStale, true);
		assert.notEqual(api.selected?.nutrition.calories, 999);
	} finally {
		harness.dispose();
	}
});

test('recipe views default Discover to Recommended and Saved to Title (A-Z), keep Saved stable on pantry/rating edits, and preserve tag/cuisine/sort across view switches', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const ziti = {
			...makeRecipe('ziti', 'Zesty Baked Ziti'),
			cuisine: 'Italian',
			tags: ['pasta', 'comfort'],
			time: 45,
			ingredients: [{ name: 'rigatoni', quantity: 1, unit: 'lb' }],
			saved: true
		};
		const soup = {
			...makeRecipe('soup', 'Coconut Lime Soup'),
			cuisine: 'Thai',
			tags: ['Soup', 'quick'],
			time: 20,
			ingredients: [{ name: 'coconut milk', quantity: 1, unit: 'can' }],
			saved: true
		};
		const tacos = {
			...makeRecipe('tacos', 'Black Bean Tacos'),
			cuisine: 'Mexican',
			tags: ['quick', 'vegan'],
			time: 15,
			ingredients: [{ name: 'black beans', quantity: 2, unit: 'can' }],
			saved: false
		};
		api.kitchen.recipes = recipeCollectionMod.insertRecipes([ziti, soup], [tacos]);
		api.kitchen.pantry = [
			{ id: 'p-1', name: 'rigatoni', quantity: 2, unit: 'lb', category: 'Grains' }
		];

		// 1. Discover defaults to Recommended (stocked rigatoni boosts Zesty Baked Ziti first)
		api.navigate('discover');
		assert.equal(api.sortByView.discover, 'recommended');
		assert.equal(api.sortByView.saved, 'title');
		assert.equal(api.recipes[0]?.id, 'ziti');

		// 2. Recipe collection defaults to alphabetical Title (A-Z) and never reshuffles on pantry or rating changes
		api.navigate('saved');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.title),
			['Coconut Lime Soup', 'Zesty Baked Ziti']
		);
		api.kitchen.pantry = [
			{ id: 'p-1', name: 'rigatoni', quantity: 10, unit: 'lb', category: 'Grains' }
		];
		api.rateRecipe(ziti, 5);
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.title),
			['Coconut Lime Soup', 'Zesty Baked Ziti']
		);

		// 3. Switching sort modes on Saved works across all 5 options and persists across view switches
		api.setViewSort('saved', 'rating');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['ziti', 'soup']
		);
		api.setViewSort('saved', 'time');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['soup', 'ziti']
		);
		api.setViewSort('saved', 'recent');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['ziti', 'soup']
		);

		// 4. Picker selects custom tag/cuisine, preserves across view switches, and resets cleanly
		api.navigate('discover');
		assert.ok(api.facetPickerOptions.some((o) => o.id === 'cuisine:thai'));
		assert.ok(api.facetPickerOptions.some((o) => o.id === 'tag:soup'));
		api.selectFacetOption('tag:vegan');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['tacos']
		);
		assert.equal(api.activeRecipeFilters, true);

		// Switch to Saved -> vegan has 0 saved matches (filtered empty state), sort choice 'recent' still preserved
		api.navigate('saved');
		assert.equal(api.sortByView.saved, 'recent');
		assert.deepEqual(Array.from(api.selectedTags), ['vegan']);
		assert.equal(api.recipes.length, 0);
		assert.equal(api.activeRecipeFilters, true);

		api.resetRecipeFilters();
		assert.equal(api.activeRecipeFilters, false);
		assert.equal(api.recipes.length, 2);

		// 5. Clicking a badge in RecipeDetail closes the detail dialog and applies that filter
		api.selected = soup;
		api.applyCuisineBadge('Thai', true);
		assert.equal(api.selected, null);
		assert.equal(api.selectedCuisine, 'Thai');
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['soup']
		);

		api.selected = ziti;
		api.resetRecipeFilters();
		api.selected = ziti;
		api.applyTagBadge('pasta', true);
		assert.equal(api.selected, null);
		assert.deepEqual(Array.from(api.selectedTags), ['pasta']);
		assert.deepEqual(
			Array.from(api.recipes, (r) => r.id),
			['ziti']
		);
	} finally {
		harness.dispose();
	}
});

function createAbortPendingResponse(signal?: AbortSignal) {
	let resolveResponse!: (response: Response) => void;
	const promise = new Promise<Response>((resolve, reject) => {
		resolveResponse = resolve;
		const onAbort = () => {
			reject(new DOMException('The operation was aborted.', 'AbortError'));
		};
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener('abort', onAbort, { once: true });
	});
	return { promise, resolveResponse };
}

test('generate() scopes generateBusy, aborts on Cancel and closeDialog(), keeps pantry additions unblocked, and prevents post-logout guest leaks', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setFetch, storage } = harness;
		const signedInUser: User = {
			id: 'user-gen',
			householdId: 'home-gen',
			name: 'Ada Lovelace',
			email: 'ada@example.test'
		};
		api.user = { ...signedInUser };
		api.ready = true;
		api.kitchenLoaded = true;
		api.guestPersistenceReady = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';

		const aiSignals: AbortSignal[] = [];
		let pendingAI: ReturnType<typeof createAbortPendingResponse> | null = null;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				assert.ok(init?.signal, 'expected AbortSignal forwarded to /api/ai');
				aiSignals.push(init.signal);
				pendingAI = createAbortPendingResponse(init.signal);
				return pendingAI.promise;
			}
			if (url.startsWith('/api/auth')) {
				return Response.json({ authMode: 'local', user: null });
			}
			if (url === '/api/household') {
				return Response.json({ ok: true, members: [], invites: [], canManage: true });
			}
			if (url === '/api/state') {
				return Response.json({ state: dataMod.createInitialState() });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. Cancel button aborts request, preserves prompt, suppresses error/toast, and never blocks pantry entry.
		api.page = 'pantry';
		api.modal = 'generate';
		api.prompt = 'Herby lemon couscous';
		const run1 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		assert.equal(api.busy, false);
		assert.equal(aiSignals.length, 1);
		assert.equal(aiSignals[0]?.aborted, false);

		// Manual pantry addition succeeds while generate() is in flight!
		api.pantryInput = '2 lemons';
		await api.addIngredients();
		assert.equal(
			api.kitchen.pantry.some((item) => /lemon/i.test(item.name)),
			true
		);

		// Restore modal = 'generate' for explicit Cancel check if addIngredients closed dialog;
		// note addIngredients set modal = '' which already triggered abort-on-dismiss!
		await run1;
		assert.equal(aiSignals[0]?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.prompt, 'Herby lemon couscous');
		assert.equal(api.error, '');

		// Explicit Cancel click inside open Generate modal keeps prompt and suppresses errors.
		api.modal = 'generate';
		const run2 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		api.cancelGenerate();
		await run2;
		assert.equal(aiSignals[1]?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Herby lemon couscous');
		assert.equal(api.error, '');

		// 2. closeDialog() aborts pending generate(), preserves prompt, and keeps current page.
		api.page = 'shopping';
		api.modal = 'generate';
		const run3 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		api.closeDialog();
		await run3;
		assert.equal(aiSignals[2]?.aborted, true);
		assert.equal(api.generateBusy, false);
		assert.equal(api.modal, '');
		assert.equal(api.page, 'shopping');
		assert.equal(api.prompt, 'Herby lemon couscous');
		assert.equal(api.error, '');

		// 3. logout() mid-request aborts /api/ai, prevents view hijack, and keeps signed-in recipes out of guest storage.
		storage.removeItem('flavorithm-guest-kitchen');
		api.page = 'planner';
		api.modal = 'generate';
		const run4 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.generateBusy, true);
		await api.logout();
		await run4;
		assert.equal(aiSignals[3]?.aborted, true);
		assert.equal(api.user, null);
		assert.equal(api.page, 'planner');
		const guestSnapshot = storage.getItem('flavorithm-guest-kitchen');
		if (guestSnapshot) {
			const parsedGuest = JSON.parse(guestSnapshot) as AppState;
			assert.equal(
				parsedGuest.recipes.some((recipe) => recipe.id === 'private-generated-recipe'),
				false
			);
		}

		// 4. Even if fetch resolves right as identity changes via refreshAuth(), owner guard blocks recipe insertion and guest storage leak.
		api.user = { ...signedInUser };
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.modal = 'generate';
		api.page = 'planner';
		storage.removeItem('flavorithm-guest-kitchen');
		let releaseLateResponse!: () => void;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiSignals.push(init!.signal!);
				return new Promise<Response>((resolve) => {
					releaseLateResponse = () =>
						resolve(
							Response.json({
								recipes: [makeRecipe('private-generated-recipe', 'Secret Household Stew')]
							})
						);
				});
			}
			if (url.startsWith('/api/auth')) {
				return Response.json({ authMode: 'local', user: null });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		const run5 = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		await api.refreshAuth();
		assert.equal(aiSignals[4]?.aborted, true);
		releaseLateResponse();
		await run5;
		assert.equal(api.user?.id, signedInUser.id);
		assert.equal(api.page, 'planner');
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === 'private-generated-recipe'),
			false
		);
		const afterRefreshGuest = storage.getItem('flavorithm-guest-kitchen');
		if (afterRefreshGuest) {
			const parsed = JSON.parse(afterRefreshGuest) as AppState;
			assert.equal(
				parsed.recipes.some((recipe) => recipe.id === 'private-generated-recipe'),
				false
			);
		}

		// 5. deleteAccount() and leaveHousehold() also abort active generate() requests.
		api.user = { ...signedInUser };
		api.clearSessionExpired();
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.modal = 'generate';
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiSignals.push(init!.signal!);
				return createAbortPendingResponse(init!.signal!).promise;
			}
			if (url === '/api/household') {
				return Response.json({ ok: true, members: [], invites: [], canManage: true });
			}
			if (url.startsWith('/api/auth')) {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				if (body?.action === 'deleteAccount') return Response.json({ ok: true });
				return Response.json({
					authMode: 'local',
					user: { ...signedInUser, householdId: 'home-solo' }
				});
			}
			if (url === '/api/state') {
				return Response.json({ state: dataMod.createInitialState() });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		const runLeave = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		await api.leaveHousehold();
		await runLeave;
		assert.equal(aiSignals[5]?.aborted, true);
		assert.equal(api.generateBusy, false);

		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.modal = 'generate';
		const runDelete = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		api.deletePassword = 'valid-delete-password';
		await api.deleteAccount({ preventDefault() {} } as SubmitEvent);
		await runDelete;
		assert.equal(aiSignals[6]?.aborted, true);
		assert.equal(api.generateBusy, false);
	} finally {
		harness.dispose();
	}
});

test('refreshNutrition() aborts on RecipeDetail close, recipe switch, or delete without TypeError toasts or cross-recipe overwrites', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setFetch } = harness;
		api.user = {
			id: 'user-nutr',
			householdId: 'home-nutr',
			name: 'Grace Hopper',
			email: 'grace@example.test'
		};
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';

		const recipeA = makeRecipe('focaccia', 'Rosemary Focaccia');
		recipeA.nutrition.calories = 310;
		recipeA.nutritionStale = true;
		const recipeB = makeRecipe('lentil-soup', 'Red Lentil Soup');
		recipeB.nutrition.calories = 240;
		recipeB.nutritionStale = false;
		api.kitchen.recipes = [recipeA, recipeB];

		const signals: AbortSignal[] = [];
		let currentPending: ReturnType<typeof createAbortPendingResponse> | null = null;
		setFetch((async (input, init) => {
			if (String(input) === '/api/ai') {
				signals.push(init!.signal!);
				currentPending = createAbortPendingResponse(init!.signal!);
				return currentPending.promise;
			}
			if (String(input).startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. Closing RecipeDetail aborts nutrition call with zero TypeError toast.
		api.modal = '';
		api.selected = recipeA;
		const closeRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.nutritionBusy, true);
		assert.equal(api.busy, false);

		api.cancelNutrition();
		api.selected = null;
		await closeRun;
		assert.equal(signals[0]?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.toast, '');
		assert.equal(api.kitchen.recipes[0]?.nutrition.calories, 310);

		// 2. Switching selected to a second recipe aborts pending nutrition refresh and leaves second recipe untouched.
		api.selected = recipeA;
		const switchRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.nutritionBusy, true);
		api.selected = recipeB;
		await new Promise((resolve) => setImmediate(resolve));
		await switchRun;
		assert.equal(signals[1]?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.toast, '');
		assert.equal(api.selected?.id, 'lentil-soup');
		assert.equal(api.kitchen.recipes[1]?.nutrition.calories, 240);

		// 3. Deleting the recipe aborts pending nutrition refresh cleanly.
		api.selected = recipeA;
		const deleteRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		api.askDeleteRecipe(recipeA);
		api.confirmDeleteRecipe();
		await deleteRun;
		assert.equal(signals[2]?.aborted, true);
		assert.equal(api.nutritionBusy, false);
		assert.doesNotMatch(api.toast, /cannot set properties|typeerror/i);

		// 4. Completing while target recipe remains open stages pendingNutrition for that recipe and applies cleanly on confirmation.
		const freshA = makeRecipe('focaccia-2', 'Olive Focaccia');
		freshA.nutritionStale = true;
		api.kitchen.recipes = [freshA, recipeB];
		api.modal = '';
		api.selected = freshA;
		const successRun = api.refreshNutrition();
		await new Promise((resolve) => setImmediate(resolve));
		currentPending!.resolveResponse(
			Response.json({
				calories: 455,
				fat: 16,
				saturatedFat: 2,
				sodium: 390,
				carbs: 62,
				fiber: 4,
				sugar: 3,
				protein: 11
			})
		);
		await successRun;
		assert.equal(api.nutritionBusy, false);
		assert.equal(api.pendingNutrition?.recipeId, 'focaccia-2');
		assert.equal(api.pendingNutrition?.nutrition.calories, 455);
		assert.equal(api.selected?.nutritionStale, true);
		api.applyStagedNutrition();
		assert.equal(api.pendingNutrition, null);
		assert.equal(api.selected?.nutrition.calories, 455);
		assert.equal(api.selected?.nutritionStale, false);
		assert.equal(api.kitchen.recipes[1]?.nutrition.calories, 240);
		assert.equal(api.toast, 'Nutrition estimate updated, per serving.');
	} finally {
		harness.dispose();
	}
});

test('internetSearch() and non-device connectChatGPT() cancel cleanly on Cancel and dialog dismiss', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, popups, setFetch } = harness;
		api.user = {
			id: 'user-search',
			householdId: 'home-search',
			name: 'Katherine Johnson',
			email: 'kj@example.test'
		};
		api.capabilities = { emailDelivery: false, recipeSearch: true };

		const searchSignals: AbortSignal[] = [];
		let connectionPollCalls = 0;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				searchSignals.push(init!.signal!);
				return createAbortPendingResponse(init!.signal!).promise;
			}
			if (url === '/api/connections/chatgpt') {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				if (body?.action === 'start') {
					return Response.json({
						kind: 'browser',
						authorizationUrl: 'http://127.0.0.1:1455/oauth/authorize',
						expiresAt: Date.now() + 60_000
					});
				}
				connectionPollCalls += 1;
				return Response.json({
					configured: true,
					mode: 'local',
					accounts: []
				});
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. internetSearch() Cancel button and closeDialog() abort request, preserve prompt, and suppress error.
		api.modal = 'search';
		api.prompt = 'crispy tofu noodles';
		const search1 = api.internetSearch();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.searchBusy, true);
		assert.equal(api.busy, false);
		api.cancelSearch();
		await search1;
		assert.equal(searchSignals[0]?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.prompt, 'crispy tofu noodles');
		assert.equal(api.error, '');

		const search2 = api.internetSearch();
		await new Promise((resolve) => setImmediate(resolve));
		api.closeDialog();
		await search2;
		assert.equal(searchSignals[1]?.aborted, true);
		assert.equal(api.searchBusy, false);
		assert.equal(api.modal, '');
		assert.equal(api.prompt, 'crispy tofu noodles');
		assert.equal(api.error, '');

		// 2. Non-device connectChatGPT() starts local browser polling and cancelChatGPTDevice() stops polling, closes popup, and resets connectionBusy.
		api.modal = 'settings';
		api.chatGPT = { configured: true, mode: 'local', accounts: [] };
		await api.connectChatGPT();
		assert.equal(api.connectionBusy, true);
		assert.equal(api.connectionActive, true);
		assert.equal(api.chatGPTAuthorizationUrl, 'http://127.0.0.1:1455/oauth/authorize');
		assert.equal(popups.length, 1);
		assert.equal(popups[0]?.closed, false);

		await api.cancelChatGPTDevice();
		assert.equal(api.connectionBusy, false);
		assert.equal(api.connectionActive, false);
		assert.equal(api.chatGPTAuthorizationUrl, '');
		assert.equal(popups[0]?.closed, true);
		const callsAtCancel = connectionPollCalls;
		await new Promise((resolve) => setTimeout(resolve, 25));
		assert.equal(connectionPollCalls, callsAtCancel);
	} finally {
		harness.dispose();
	}
});

test('SSR renders aria-busy="true", loading copy, and Cancel buttons across generate, search, RecipeDetail nutrition, and non-device AIConnection', () => {
	// 1. +page.svelte Generate dialog busy state
	const { html: generateHtml } = renderPlannerHtml((api) => {
		api.modal = 'generate';
		api.generateBusy = true;
	});
	assert.match(generateHtml, /aria-busy="true"[^>]*>[\s\S]*?Generating recipes…/);
	assert.match(generateHtml, /class="secondary cancel-workflow-button[^"]*"[^>]*>Cancel<\/button>/);

	// 2. +page.svelte Search dialog busy state
	const { html: searchHtml } = renderPlannerHtml((api) => {
		api.modal = 'search';
		api.capabilities = { emailDelivery: false, recipeSearch: true };
		api.searchBusy = true;
	});
	assert.match(searchHtml, /aria-busy="true"[^>]*>[\s\S]*?Looking for something good…/);
	assert.match(searchHtml, /class="secondary cancel-workflow-button[^"]*"[^>]*>Cancel<\/button>/);

	// 3. RecipeDetail.svelte Nutrition tab busy state
	const detailSource = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const modMap = createModuleMap('server');
	const DetailServer = loadSvelteServerComponent(
		compileSvelteServer(detailSource, 'src/lib/components/RecipeDetail.svelte'),
		modMap,
		{ Number, String, Boolean, Array, Object, Math },
		'src/lib/components/RecipeDetail.svelte'
	);
	const detailRendered = render(DetailServer, {
		props: {
			recipe: makeRecipe('focaccia', 'Rosemary Focaccia'),
			tab: 'nutrition',
			busy: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			cancelNutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		}
	}).body;
	assert.match(detailRendered, /aria-busy="true"[^>]*>Refreshing nutrition estimate…<\/button>/);
	assert.match(
		detailRendered,
		/class="secondary nutrition-cancel-button[^"]*"[^>]*>Cancel<\/button>/
	);
	const detailLegacyCancelRendered = render(DetailServer, {
		props: {
			recipe: makeRecipe('focaccia', 'Rosemary Focaccia'),
			tab: 'nutrition',
			busy: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			oncancel: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		}
	}).body;
	assert.match(
		detailLegacyCancelRendered,
		/class="secondary nutrition-cancel-button[^"]*"[^>]*>Cancel<\/button>/
	);
	const detailWithoutCancelRendered = render(DetailServer, {
		props: {
			recipe: makeRecipe('focaccia', 'Rosemary Focaccia'),
			tab: 'nutrition',
			busy: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		}
	}).body;
	assert.doesNotMatch(detailWithoutCancelRendered, /nutrition-cancel-button/);

	// 4. AIConnection.svelte non-device busy state renders Cancel beside Connecting…
	const aiConnSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
	const AIConnectionServer = loadSvelteServerComponent(
		compileSvelteServer(aiConnSource, 'src/lib/components/AIConnection.svelte'),
		{
			...modMap,
			'./FormField.svelte': noopComponentModule,
			'./HostAIDefault.svelte': noopComponentModule,
			'./SearchPicker.svelte': noopComponentModule
		},
		{ Number, String, Boolean, Array, Object, Math },
		'src/lib/components/AIConnection.svelte'
	);
	const aiConnRendered = render(AIConnectionServer, {
		props: {
			preferences: { ...dataMod.defaultPreferences, provider: 'chatgpt', usePersonalAI: true },
			apiKey: '',
			providers: [],
			accountModels: [],
			chatGPT: { configured: true, mode: 'local', accounts: [] },
			activeAccount: undefined,
			signedIn: true,
			managedAuth: false,
			busy: true,
			loading: false,
			catalogError: '',
			authorizationUrl: 'http://127.0.0.1:1455/oauth/authorize',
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
	assert.match(aiConnRendered, /aria-busy="true"[^>]*>[\s\S]*?Connecting…/);
	assert.match(aiConnRendered, /class="secondary cancel-action[^"]*"[^>]*>Cancel<\/button>/);
});

test('ai() preserves Host AI fallback when active but short-circuits fallback and Settings if cancelled during refreshConnections()', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, setFetch } = harness;
		api.user = {
			id: 'user-host-fallback',
			householdId: 'home-host-fallback',
			name: 'Barbara Liskov',
			email: 'liskov@example.test'
		};
		api.ready = true;
		api.kitchenLoaded = true;
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-mini' },
			accounts: []
		};
		api.kitchen.preferences.usePersonalAI = false;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-personal-fallback';

		let aiCalls = 0;
		let releaseRefreshConnections!: () => void;
		setFetch((async (input, init) => {
			const url = String(input);
			if (url === '/api/ai') {
				aiCalls += 1;
				if (aiCalls === 1) {
					return Response.json(
						{ error: 'Shared Host AI is unavailable.', code: 'host_ai_unavailable' },
						{ status: 503 }
					);
				}
				const body = init?.body ? JSON.parse(String(init.body)) : {};
				assert.equal(body.provider, 'openai');
				assert.equal(body.apiKey, 'sk-personal-fallback');
				return Response.json({
					recipes: [makeRecipe('fallback-skillet', 'Personal Fallback Skillet')]
				});
			}
			if (url === '/api/connections/chatgpt') {
				return new Promise<Response>((resolve) => {
					releaseRefreshConnections = () =>
						resolve(
							Response.json({
								configured: true,
								mode: 'local',
								host: null,
								accounts: []
							})
						);
				});
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		// 1. Cancelling while refreshConnections() is probing Host AI status suppresses personal-AI retry and Settings popup.
		api.modal = 'generate';
		api.prompt = 'Quick chickpea curry';
		const cancelledRun = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(aiCalls, 1);
		api.cancelGenerate();
		releaseRefreshConnections();
		await cancelledRun;
		assert.equal(aiCalls, 1, 'must not retry with personal AI after cancellation');
		assert.equal(api.modal, 'generate');
		assert.equal(api.prompt, 'Quick chickpea curry');
		assert.equal(api.error, '');

		// 2. Non-cancelled Host AI unavailability still falls back to ready personal AI and clears custom prompt on success (#100/#127).
		aiCalls = 0;
		api.chatGPT = {
			configured: true,
			mode: 'local',
			host: { model: 'gpt-5-mini' },
			accounts: []
		};
		const fallbackRun = api.generate();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(aiCalls, 1);
		releaseRefreshConnections();
		await fallbackRun;
		assert.equal(aiCalls, 2, 'expected fallback retry with personal AI when not cancelled');
		assert.equal(api.modal, 'generate');
		assert.equal(api.generatedBatch.reviewing, true);
		assert.equal(
			api.generatedBatch.candidates.some((recipe) => recipe.id === 'fallback-skillet'),
			true
		);
		api.saveGeneratedBatch();
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === 'fallback-skillet'),
			true
		);
		assert.equal(api.prompt, '');
		assert.equal(api.modal, '');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte formats pantry and shopping quantities, renders sub-cent shopping input bounds, and disables Share list when visibleShopping is empty', async () => {
	const pantryRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'pantry';
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'oil', name: 'Olive oil', quantity: 0.333333, unit: 'cup', category: 'Pantry' },
				{ id: 'saffron', name: 'Saffron', quantity: 0.0025, unit: 'tsp', category: 'Spices' },
				{ id: 'flour', name: 'Flour', quantity: 1.004, unit: 'cup', category: 'Baking' }
			]
		};
	});
	assert.match(pantryRender.html, /class="pantry-amount[^"]*">0\.33 cup<\/span>/);
	assert.match(pantryRender.html, /class="pantry-amount[^"]*">0\.0025 tsp<\/span>/);
	assert.match(pantryRender.html, /class="pantry-amount[^"]*">1 cup<\/span>/);
	assert.doesNotMatch(pantryRender.html, /0\.333333|1\.004/);
	assert.equal(pantryRender.api.kitchen.pantry[0]?.quantity, 0.333333);
	assert.equal(pantryRender.api.kitchen.pantry[2]?.quantity, 1.004);

	const shoppingReadRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'shopping';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{ id: 's1', name: 'Milk', quantity: 1.666667, unit: 'L', checked: false },
				{ id: 's2', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: true },
				{ id: 's3', name: 'Flour', quantity: 1.001, unit: 'cup', checked: false }
			]
		};
	});
	assert.match(shoppingReadRender.html, /class="shopping-quantity[^"]*">1\.67 L<button/);
	assert.match(shoppingReadRender.html, /class="shopping-quantity[^"]*">0\.0025 tsp<button/);
	assert.match(shoppingReadRender.html, /class="shopping-quantity[^"]*">1 cup<button/);
	assert.doesNotMatch(shoppingReadRender.html, /1\.666667|1\.001/);
	assert.equal(shoppingReadRender.api.kitchen.shopping[2]?.quantity, 1.001);
	const enabledShareIdx = shoppingReadRender.html.indexOf('Share list</button>');
	assert.notEqual(enabledShareIdx, -1);
	const enabledShareButton = shoppingReadRender.html.slice(
		shoppingReadRender.html.lastIndexOf('<button', enabledShareIdx),
		enabledShareIdx
	);
	assert.equal(enabledShareButton.includes('disabled'), false);

	let editInitPromise: Promise<void> | undefined;
	const shoppingEditRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'shopping';
		const item = { id: 's1', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: false };
		api.kitchen = { ...dataMod.createNewUserState(), shopping: [item] };
		editInitPromise = api.startEditingShoppingItem(api.kitchen.shopping[0]);
	});
	await editInitPromise;
	assert.match(
		shoppingEditRender.html,
		/<input[^>]*aria-label="Quantity of Saffron, Added by you, 0\.0025 tsp"[^>]*type="text"[^>]*inputmode="decimal"[^>]*data-shopping-quantity="s1"/
	);

	const allPurchasedHiddenRender = renderPlannerHtml((api) => {
		api.ready = true;
		api.page = 'shopping';
		api.shoppingFilter = 'unpurchased';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [{ id: 'done-1', name: 'Garlic', quantity: 2, unit: 'clove', checked: true }]
		};
	});
	assert.equal(allPurchasedHiddenRender.api.visibleShopping.length, 0);
	const disabledShareIdx = allPurchasedHiddenRender.html.indexOf('Share list</button>');
	assert.notEqual(disabledShareIdx, -1);
	const disabledShareButton = allPurchasedHiddenRender.html.slice(
		allPurchasedHiddenRender.html.lastIndexOf('<button', disabledShareIdx),
		disabledShareIdx
	);
	assert.equal(disabledShareButton.includes('disabled'), true);
});

test('+page.svelte preserves sub-cent inline shopping edits and filters exportList by visibleShopping', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, downloads, navigatorState } = harness;
		api.ready = true;
		api.page = 'shopping';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{ id: 'oil', name: 'Olive oil', quantity: 0.333333, unit: 'cup', checked: false },
				{ id: 'saffron', name: 'Saffron', quantity: 0.0025, unit: 'tsp', checked: true }
			]
		};

		// Sub-cent inline edit preserved and 7+ decimal edit rounded with roundShoppingQuantity.
		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraft({ quantity: 0.000001 });
		await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
		assert.equal(api.kitchen.shopping[1].quantity, 0.000001);

		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraft({ quantity: 0.0025 });
		await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
		assert.equal(api.kitchen.shopping[1].quantity, 0.0025);

		// Blank, zero, and negative edits fall back to prior valid quantity (0.0025).
		for (const invalidQty of [null, 0, -4]) {
			await api.startEditingShoppingItem(api.kitchen.shopping[1]);
			api.setShoppingDraft({ quantity: invalidQty });
			await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
			assert.equal(api.kitchen.shopping[1].quantity, 0.0025);
		}

		// Show all ('all') exports both unchecked and checked rows with formatted quantities while keeping 6-decimal state.
		const copiedTexts: string[] = [];
		navigatorState.clipboard = {
			writeText: async (text: string) => {
				copiedTexts.push(text);
			}
		};
		api.shoppingFilter = 'all';
		await api.exportList();
		assert.deepEqual(copiedTexts, ['☐ 0.33 cup Olive oil\n✓ 0.0025 tsp Saffron']);
		assert.equal(api.kitchen.shopping[0].quantity, 0.333333);

		// Hide purchased ('unpurchased') exports only visibleShopping (unpurchased rows).
		api.shoppingFilter = 'unpurchased';
		await api.exportList();
		assert.equal(copiedTexts.length, 2);
		assert.equal(copiedTexts[1], '☐ 0.33 cup Olive oil');

		// When all rows are checked under 'unpurchased', visibleShopping is empty and exportList / export-shopping no-op.
		api.kitchen.shopping[0].checked = true;
		assert.equal(api.visibleShopping.length, 0);
		await api.exportList();
		api.openButlerControl('export-shopping');
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(copiedTexts.length, 2);
		assert.equal(downloads.length, 0);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte formats shopping rows and exports while allowing 0.005 tsp and 6-decimal inline edits', async () => {
	const shoppingItems: AppState['shopping'] = [
		{
			id: 'milk-cup',
			name: 'milk',
			quantity: 0.577325,
			unit: 'cup',
			checked: false,
			sourceKey: 'week:2026-11-23'
		},
		{
			id: 'saffron-tsp',
			name: 'saffron',
			quantity: 0.005,
			unit: 'tsp',
			checked: true
		}
	];

	const renderedDisplay = renderPlannerHtml((planner) => {
		planner.page = 'shopping';
		planner.kitchen = {
			...dataMod.createNewUserState(),
			shopping: structuredClone(shoppingItems)
		};
	});
	assert.equal(renderedDisplay.html.includes('0.577325'), false);
	assert.match(renderedDisplay.html, /0\.58\s+cup/);
	assert.match(renderedDisplay.html, /0\.005\s+tsp/);

	const renderedEdit = renderPlannerHtml((planner) => {
		planner.page = 'shopping';
		planner.kitchen = {
			...dataMod.createNewUserState(),
			shopping: structuredClone(shoppingItems)
		};
		planner.setShoppingEditingForSsr(planner.kitchen.shopping[0]);
	});
	assert.match(
		renderedEdit.html,
		/<input[^>]*aria-label="Quantity of milk, Meal plan · Nov 23 to 29, 0\.58 cup"[^>]*type="text"[^>]*inputmode="decimal"[^>]*data-shopping-quantity="milk-cup"/
	);

	const harness = createReactivePlanner();
	try {
		const { api, downloads } = harness;
		api.page = 'shopping';
		api.kitchen = {
			...dataMod.createNewUserState(),
			shopping: structuredClone(shoppingItems)
		};

		await api.exportList();
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0].filename, 'flavorithm-shopping.txt');
		assert.equal(downloads[0].content, '☐ 0.58 cup milk\n✓ 0.005 tsp saffron');
		// Plain-text export formats quantities without mutating 6-decimal internal precision
		assert.equal(api.kitchen.shopping[0].quantity, 0.577325);

		// Inline edit preserves sub-0.01 quantities (0.005 tsp) and rounds to 6 decimal places
		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraftQuantity(0.005);
		await api.finishEditingShoppingItem(api.kitchen.shopping[1]);
		assert.equal(api.kitchen.shopping[1].quantity, 0.005);

		await api.startEditingShoppingItem(api.kitchen.shopping[1]);
		api.setShoppingDraftQuantity(2);
		await api.cancelEditingShoppingItem();
		assert.equal(api.kitchen.shopping[1].quantity, 0.005);

		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		api.setShoppingDraftQuantity(0.5773246);
		await api.finishEditingShoppingItem(api.kitchen.shopping[0]);
		assert.equal(api.kitchen.shopping[0].quantity, 0.577325);

		// Moving checked sub-0.01 / 6-decimal purchases into pantry preserves 6-decimal precision,
		// infers canonical categories, and preserves #173 blank-quantity fallback & row-switch auto-save in grouped view.
		api.kitchen.shopping[0].checked = true;
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 0);

		api.page = 'pantry';
		const milkLot = api.kitchen.pantry.find((item) => item.name === 'milk')!;
		const saffronLot = api.kitchen.pantry.find((item) => item.name === 'saffron')!;
		assert.equal(milkLot.quantity, 0.577325);
		assert.equal(milkLot.category, 'Dairy & eggs');
		assert.equal(saffronLot.quantity, 0.005);
		assert.equal(saffronLot.category, 'Spices');

		// Clearing quantity while renaming and switching rows auto-saves without zeroing 0.005 tsp stock;
		// explicit '0' depletes the second row and updates stock filter counts.
		await api.startPantryEdit(saffronLot);
		api.setPantryDraftFields({ name: 'Spanish saffron', quantity: '' });
		await api.startPantryEdit(milkLot);
		assert.equal(
			api.kitchen.pantry.find((item) => item.id === saffronLot.id)?.name,
			'Spanish saffron'
		);
		assert.equal(api.kitchen.pantry.find((item) => item.id === saffronLot.id)?.quantity, 0.005);

		api.setPantryDraftQuantity('0');
		await api.savePantryEdit(false);
		assert.equal(api.kitchen.pantry.find((item) => item.id === milkLot.id)?.quantity, 0);
		assert.deepEqual(workflowsMod.summarizePantryStock(api.kitchen.pantry), {
			total: 2,
			inStock: 1,
			lowStock: 0,
			depleted: 1
		});
	} finally {
		harness.dispose();
	}
});

test('mounted RecipeDetail and RecipeEditor enforce serving validation on Share/Duplicate and surface 250-recipe limit alerts inline', async () => {
	// 1. Real RecipeDetail SSR for saved and unsaved recipes across valid and invalid servings
	const baseServerModMap = createModuleMap('server');
	const baseClientModMap = createModuleMap('client-script');
	const dialogCloseMod = componentModule(
		loadSvelteServerComponent(
			compileSvelteServer(
				readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8'),
				'src/lib/components/DialogCloseButton.svelte'
			),
			baseServerModMap,
			{ Boolean },
			'src/lib/components/DialogCloseButton.svelte'
		)
	);
	const modalDialogMod = componentModule(
		loadSvelteServerComponent(
			compileSvelteServer(
				readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
				'src/lib/components/ModalDialog.svelte'
			),
			{
				...baseServerModMap,
				'#lib/components/DialogCloseButton.svelte': dialogCloseMod
			},
			{ Boolean },
			'src/lib/components/ModalDialog.svelte'
		)
	);
	const toggleMod = componentModule(
		loadSvelteServerComponent(
			compileSvelteServer(
				readFileSync('src/lib/components/ToggleButton.svelte', 'utf8'),
				'src/lib/components/ToggleButton.svelte'
			),
			baseServerModMap,
			{},
			'src/lib/components/ToggleButton.svelte'
		)
	);
	const DetailServer = loadSvelteServerComponent(
		compileSvelteServer(
			readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8'),
			'src/lib/components/RecipeDetail.svelte'
		),
		{
			...baseServerModMap,
			'#lib/components/ModalDialog.svelte': modalDialogMod,
			'#lib/components/ToggleButton.svelte': toggleMod
		},
		{ Number, String, Boolean, Array, Object, JSON },
		'src/lib/components/RecipeDetail.svelte'
	);

	const unsavedRecipe = { ...makeRecipe('unsaved-card', 'Crispy Tofu'), saved: false };
	const validDetailHtml = render(DetailServer, {
		props: {
			recipe: unsavedRecipe,
			initialServings: 4,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			share: () => {},
			duplicate: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;
	assert.match(validDetailHtml, />\s*Share<\/button>/);
	assert.match(validDetailHtml, />\s*Duplicate<\/button>/);
	assert.match(validDetailHtml, />\s*Edit<\/button>/);
	assert.match(validDetailHtml, />\s*Delete<\/button>/);

	const invalidDetailHtml = render(DetailServer, {
		props: {
			recipe: unsavedRecipe,
			initialServings: 0,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			share: () => {},
			duplicate: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;
	assert.match(
		invalidDetailHtml,
		/<button[^>]*disabled=""[^>]*aria-describedby="servings-help recipe-servings-error"[^>]*>[\s\S]*?Share<\/button>/
	);
	assert.match(
		invalidDetailHtml,
		/<button[^>]*disabled=""[^>]*aria-describedby="servings-help recipe-servings-error"[^>]*>[\s\S]*?Duplicate<\/button>/
	);

	// 2. Real RecipeEditor client VM + SSR verifying inline storage limit alert when save throws
	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const editorClientJs = compileSvelteClientScript(
		injectScriptHook(
			rawEditor,
			`
	(globalThis as any).__onEditorMount?.({
		submit: (event: SubmitEvent) => saveDraft(event),
		get uploadError() { return uploadError; }
	});`,
			'src/lib/components/RecipeEditor.svelte'
		),
		'src/lib/components/RecipeEditor.svelte'
	);
	let editorApi!: { submit: (event: SubmitEvent) => Promise<void>; readonly uploadError: string };
	const editorExports = {
		default: loadSvelteClientComponent(editorClientJs, {
			label: 'src/lib/components/RecipeEditor.svelte',
			allowlist: {
				...baseClientModMap,
				'./FormField.svelte': noopComponentModule
			},
			globals: {
				Error,
				Set,
				Array,
				Object,
				String,
				Number,
				Boolean,
				URL,
				__onEditorMount: (instance: typeof editorApi) => {
					editorApi = instance;
				}
			}
		})
	};

	const fullCollection = Array.from({ length: MAX_RECIPES }, (_, index) =>
		makeRecipe(`existing-${index}`)
	);
	const duplicateDraft = recipeCollectionMod.createDuplicateRecipeDraft(fullCollection[0], {
		id: 'overflow-copy',
		servings: 4
	});
	const disposeEditor = svelteClient.effect_root(() => {
		editorExports.default(null, {
			recipe: duplicateDraft,
			mode: 'create',
			canUploadCover: false,
			cancel: () => {},
			save: (draft: Recipe) => {
				const finalized = recipeCollectionMod.finalizeManualRecipe(draft);
				recipeCollectionMod.insertRecipes(fullCollection, [finalized]);
			}
		});
	});
	try {
		await editorApi.submit({ preventDefault: () => {} } as SubmitEvent);
		assert.match(editorApi.uploadError, /250 recipes/);
	} finally {
		disposeEditor();
	}

	// 3. Real RecipeEditor SSR + client VM immediately surfaces actionable validation for scaled >1,000,000 quantities and blocks submit
	const formFieldMod = componentModule(
		loadSvelteServerComponent(
			compileSvelteServer(
				readFileSync('src/lib/components/FormField.svelte', 'utf8'),
				'src/lib/components/FormField.svelte'
			),
			baseServerModMap,
			{ Boolean },
			'src/lib/components/FormField.svelte'
		)
	);
	const EditorServer = loadSvelteServerComponent(
		compileSvelteServer(rawEditor, 'src/lib/components/RecipeEditor.svelte'),
		{
			...baseServerModMap,
			'#lib/components/ModalDialog.svelte': modalDialogMod,
			'./FormField.svelte': formFieldMod
		},
		{ Error, Set, Array, Object, String, Number, Boolean, URL },
		'src/lib/components/RecipeEditor.svelte'
	);

	const overflowSource: Recipe = {
		...makeRecipe('overflow-source', 'Poolish Starter'),
		servings: 1,
		ingredients: [{ name: 'Water', quantity: 600_000, unit: 'g' }]
	};
	const overflowDuplicateDraft = recipeCollectionMod.createDuplicateRecipeDraft(overflowSource, {
		id: 'overflow-scaled-draft',
		servings: 2
	});
	const overflowEditorHtml = render(EditorServer, {
		props: {
			recipe: overflowDuplicateDraft,
			mode: 'create',
			canUploadCover: false,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	assert.match(overflowEditorHtml, /id="editor-ingredient-0-quantity"[^>]*aria-invalid="true"/);
	assert.match(
		overflowEditorHtml,
		/Ingredient 1 \(1,200,000 g\) exceeds the 1,000,000 limit\. Enter a quantity from 0\.000001 to 1,000,000/
	);
	assert.match(
		overflowEditorHtml,
		/<p class="error" role="alert">\s*Fix Quantity for ingredient 1 before saving\.\s*<\/p>/
	);

	let savedFromOverflowEditor = false;
	const disposeOverflowEditor = svelteClient.effect_root(() => {
		editorExports.default(null, {
			recipe: overflowDuplicateDraft,
			mode: 'create',
			canUploadCover: false,
			cancel: () => {},
			save: () => {
				savedFromOverflowEditor = true;
			}
		});
	});
	try {
		await editorApi.submit({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedFromOverflowEditor, false);
	} finally {
		disposeOverflowEditor();
	}
});

function createMockMobileCalendarGrid(dates: string[], initialScrollLeft = 0) {
	let scrollLeft = initialScrollLeft;
	const scrollCalls: Array<{ left: number; behavior?: string }> = [];
	const stride = 348; // 340px card + 8px gap on 390x844
	const clientWidth = 390;
	const scrollWidth = 16 + dates.length * 340 + Math.max(0, dates.length - 1) * 8 + 16; // 2460px
	const cards = dates.map((date, index) => ({
		dataset: { date },
		getBoundingClientRect: () => ({
			left: 16 + index * stride - scrollLeft,
			width: 340
		})
	}));
	return {
		isConnected: true,
		clientLeft: 0,
		clientWidth,
		scrollWidth,
		get scrollLeft() {
			return scrollLeft;
		},
		set scrollLeft(value: number) {
			scrollLeft = value;
		},
		scrollTo(opts: { left?: number; behavior?: string }) {
			if (typeof opts?.left === 'number') {
				scrollLeft = opts.left;
				scrollCalls.push({ left: opts.left, behavior: opts.behavior });
			}
		},
		getBoundingClientRect: () => ({ left: 0, width: clientWidth }),
		querySelectorAll: () => cards,
		querySelector: (selector: string) => (selector.includes('.today') ? (cards[0] ?? null) : null),
		scrollCalls
	};
}

test('pure planner helpers resolve visible day, default scheduling date, min bounds, and meal snapshots', () => {
	const weekDates = [
		'2026-11-23',
		'2026-11-24',
		'2026-11-25',
		'2026-11-26',
		'2026-11-27',
		'2026-11-28',
		'2026-11-29'
	];
	// Non-scrollable desktop grid returns undefined so weekStart / todayKey fallback applies.
	assert.equal(
		plannerMod.visibleCalendarDayDate({
			days: weekDates.map((date, i) => ({ date, dayLeft: i * 180 })),
			gridLeft: 0,
			clientLeft: 0,
			scrollPaddingStart: 0,
			scrollWidth: 1260,
			clientWidth: 1260
		}),
		undefined
	);

	// Swiped to Saturday (scrollLeft = 1740px on 390x844, Saturday card at x = 16px).
	assert.equal(
		plannerMod.visibleCalendarDayDate({
			days: weekDates.map((date, i) => ({ date, dayLeft: 16 + i * 348 - 1740 })),
			gridLeft: 0,
			clientLeft: 0,
			scrollPaddingStart: 16,
			scrollWidth: 2460,
			clientWidth: 390
		}),
		'2026-11-28'
	);

	// Clamped Sunday at maxLeft = 2070px resolves Sunday.
	assert.equal(
		plannerMod.visibleCalendarDayDate({
			days: weekDates.map((date, i) => ({ date, dayLeft: 16 + i * 348 - 2070 })),
			gridLeft: 0,
			clientLeft: 0,
			scrollPaddingStart: 16,
			scrollWidth: 2460,
			clientWidth: 390
		}),
		'2026-11-29'
	);

	// Default scheduling date clamps past days to todayKey and preserves future cards/weeks.
	assert.equal(
		plannerMod.defaultPlannerMealDate({
			visibleDate: '2026-11-28',
			weekStart: '2026-11-23',
			todayKey: '2026-11-25'
		}),
		'2026-11-28'
	);
	assert.equal(
		plannerMod.defaultPlannerMealDate({
			visibleDate: '2026-11-23',
			weekStart: '2026-11-23',
			todayKey: '2026-11-25'
		}),
		'2026-11-25'
	);
	assert.equal(
		plannerMod.defaultPlannerMealDate({
			visibleDate: undefined,
			weekStart: '2026-11-30',
			todayKey: '2026-11-25'
		}),
		'2026-11-30'
	);

	// Minimum date bounds: todayKey for new meals, min(originalDate, todayKey) for edits.
	assert.equal(plannerMod.minPlannerMealDate('2026-11-28'), '2026-11-28');
	assert.equal(plannerMod.minPlannerMealDate('2026-11-28', '2026-11-23'), '2026-11-23');
	assert.equal(plannerMod.minPlannerMealDate('2026-11-28', '2026-12-02'), '2026-11-28');

	const baseMeal = {
		id: 'm1',
		date: '2026-11-28',
		slot: 'Dinner',
		recipeId: 'r1',
		servings: 4
	};
	assert.equal(plannerMod.mealMatchesSnapshot({ ...baseMeal }, baseMeal), true);
	assert.equal(plannerMod.mealMatchesSnapshot({ ...baseMeal, servings: 2 }, baseMeal), false);
	assert.equal(plannerMod.mealMatchesSnapshot({ ...baseMeal, sample: true }, baseMeal), false);
});

test('+ Plan a meal pre-fills viewed future week or Saturday card, clamps past cards, and keeps weekOffset on submit', async () => {
	const harness = createReactivePlanner({ mobileViewport: true });
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-context', 'Weekend Focaccia');
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: []
		};
		api.page = 'planner';
		await svelte.tick();

		// 1. On Next week (weekOffset = 1), + Plan a meal pre-fills Next week date and keeps weekOffset = 1 on submit.
		api.stepWeek(1);
		assert.equal(api.weekOffset, 1);
		const nextWeekDates = api.week.map((day) => api.dateKey(day));
		const nextGrid = createMockMobileCalendarGrid(nextWeekDates, 0);
		api.setCalendarGridForTest(nextGrid);

		api.openRecipePicker();
		assert.equal(api.mealDate, nextWeekDates[0]);
		api.choosePickedRecipe(recipe);
		assert.equal(api.modal, 'plan');
		assert.equal(api.mealDate, nextWeekDates[0]);

		await api.addMeal();
		assert.equal(api.weekOffset, 1);
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.date, nextWeekDates[0]);

		// 2. Swiped to Saturday of This week (or Next week when today is Sunday): pre-fills Saturday when >= todayKey, clamps past days to todayKey.
		const todayKey = api.dateKey(new Date());
		api.showCurrentWeek();
		const thisWeekDates = api.week.map((day) => api.dateKey(day));
		const saturdayThisWeek = thisWeekDates[5];
		const thisGrid = createMockMobileCalendarGrid(thisWeekDates, 1740);
		api.setCalendarGridForTest(thisGrid);

		api.openRecipePicker();
		api.choosePickedRecipe(recipe);
		assert.equal(api.mealDate, saturdayThisWeek < todayKey ? todayKey : saturdayThisWeek);

		// Swiped to Monday of Previous week clamps to todayKey.
		api.stepWeek(-1);
		const prevWeekDates = api.week.map((day) => api.dateKey(day));
		const prevGrid = createMockMobileCalendarGrid(prevWeekDates, 0);
		api.setCalendarGridForTest(prevGrid);
		api.openRecipePicker();
		api.choosePickedRecipe(recipe);
		assert.equal(api.mealDate, todayKey);
	} finally {
		harness.dispose();
	}
});

test('week controls, view-switch scroll restoration, and clearHouseholdViewState preserve and reset scroll cleanly', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner({ mobileViewport: true });
	try {
		const { api } = harness;
		api.kitchen = dataMod.createNewUserState();
		const todayKey = api.dateKey(new Date());

		// First entry into Meal planner centers today on weekOffset = 0.
		const initialDates = api.week.map((day) => api.dateKey(day));
		const todayIndex = initialDates.indexOf(todayKey);
		const expectedTodayScroll = Math.min(todayIndex * 348, 2460 - 390);
		const grid0 = createMockMobileCalendarGrid(initialDates, 0);
		api.setCalendarGridForTest(grid0);
		api.navigate('planner');
		await flushEffects();
		assert.equal(api.getPlannerVisitedForTest(), true);
		assert.equal(grid0.scrollLeft, expectedTodayScroll);

		// Swipe to Saturday (scrollLeft = 1740px), visit My pantry and Shopping list, and return to Meal planner.
		grid0.scrollLeft = 1740;
		api.recordCalendarScroll();
		api.navigate('pantry');
		await flushEffects();

		const remountedCurrentGrid = createMockMobileCalendarGrid(initialDates, 0);
		api.setCalendarGridForTest(remountedCurrentGrid);
		api.navigate('planner');
		await flushEffects();
		assert.equal(remountedCurrentGrid.scrollLeft, 1740);

		// Same restoration across Shopping list, Discover, and Saved recipes on Next week (weekOffset = 1).
		api.stepWeek(1);
		const nextDates = api.week.map((day) => api.dateKey(day));
		const futureGrid = createMockMobileCalendarGrid(nextDates, 1740);
		api.setCalendarGridForTest(futureGrid);
		api.recordCalendarScroll();

		for (const otherView of ['shopping', 'discover', 'saved']) {
			api.navigate(otherView);
			await flushEffects();
			const remountedFutureGrid = createMockMobileCalendarGrid(nextDates, 0);
			api.setCalendarGridForTest(remountedFutureGrid);
			api.navigate('planner');
			await flushEffects();
			assert.equal(remountedFutureGrid.scrollLeft, 1740);
		}

		// Stepping Previous week back to weekOffset === 0 centers today instead of leaving scrollLeft = 0.
		const steppedBackGrid = createMockMobileCalendarGrid(initialDates, 0);
		api.setCalendarGridForTest(steppedBackGrid);
		api.stepWeek(-1);
		assert.equal(api.weekOffset, 0);
		await flushEffects();
		assert.equal(steppedBackGrid.scrollLeft, expectedTodayScroll);

		// Tapping This week (showCurrentWeek) while swiped to Saturday re-centers today.
		steppedBackGrid.scrollLeft = 1740;
		api.recordCalendarScroll();
		api.showCurrentWeek();
		await flushEffects();
		assert.equal(steppedBackGrid.scrollLeft, expectedTodayScroll);

		// clearHouseholdViewState resets weekOffset, plannerVisited, and saved scroll positions.
		api.stepWeek(2);
		steppedBackGrid.scrollLeft = 1740;
		api.recordCalendarScroll();
		api.clearHouseholdViewState();
		assert.equal(api.weekOffset, 0);
		assert.equal(api.getPlannerVisitedForTest(), false);
		assert.equal(api.getPlannerScrollMapForTest().size, 0);
	} finally {
		harness.dispose();
	}
});

test('This week button SSR renders aria-current="date" and active class only when weekOffset === 0', () => {
	const currentHtml = renderPlannerHtml((api) => {
		api.weekOffset = 0;
	}).html;
	assert.match(
		currentHtml,
		/<button[^>]*class="text-button active"[^>]*aria-current="date"[^>]*>This week<\/button>/
	);

	const nextHtml = renderPlannerHtml((api) => {
		api.weekOffset = 1;
	}).html;
	assert.doesNotMatch(nextHtml, /aria-current="date"/);
	assert.match(nextHtml, /<button[^>]*class="text-button"[^>]*>This week<\/button>/);
});

test('jumpToDate navigates across future, past, and current weeks, ignores invalid input, syncs shopping range, and scrolls mobile viewports', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner({ mobileViewport: true });
	try {
		const { api } = harness;
		api.kitchen = dataMod.createNewUserState();
		api.page = 'planner';
		await svelte.tick();

		const today = new Date();
		const thisWeekDates = api.week.map((day) => api.dateKey(day));
		const thisMonday = thisWeekDates[0];
		const thisThursday = thisWeekDates[3];

		// Compute target dates relative to the current week so the test is deterministic on any date.
		const addDays = (iso: string, days: number) => {
			const d = new Date(`${iso}T12:00:00`);
			d.setDate(d.getDate() + days);
			return api.dateKey(d);
		};
		const futureWednesday = addDays(thisMonday, 21 + 2); // +3 weeks, Wednesday
		const futureMonday = addDays(thisMonday, 21);
		const futureSunday = addDays(thisMonday, 21 + 6);
		const pastFriday = addDays(thisMonday, -14 + 4); // -2 weeks, Friday
		const pastMonday = addDays(thisMonday, -14);

		// Open week servings picker to verify jumpToDate closes it.
		api.toggleWeekServingsPicker();
		assert.equal(api.weekServingsOpen, true);

		// 1. Jump to a mid-week date 3 weeks in the future: aligns to Monday, closes servings picker, syncs shopping range, scrolls mobile to Wednesday.
		const futureWeekDates = Array.from({ length: 7 }, (_, i) => addDays(futureMonday, i));
		const futureGrid = createMockMobileCalendarGrid(futureWeekDates, 0);
		api.setCalendarGridForTest(futureGrid);

		api.jumpToDate(futureWednesday, today);
		assert.equal(api.weekOffset, 3);
		assert.equal(api.weekServingsOpen, false);
		assert.equal(api.dateKey(api.week[0]), futureMonday);
		assert.equal(api.shoppingRangeStart, futureMonday);
		assert.equal(api.shoppingRangeEnd, futureSunday);
		assert.equal(api.shoppingRangePreset, 'visibleWeek');
		await flushEffects();
		// Wednesday is index 2 -> 2 * 348 = 696px
		assert.equal(futureGrid.scrollLeft, 2 * 348);

		// 2. Empty, partial, and invalid date inputs leave weekOffset and shopping range unchanged.
		for (const bad of ['', '   ', '2026-12', '2026-02-30', 'not-a-date']) {
			api.jumpToDate(bad, today);
			assert.equal(api.weekOffset, 3);
			assert.equal(api.shoppingRangeStart, futureMonday);
			assert.equal(api.shoppingRangeEnd, futureSunday);
		}

		// 3. Jump to a past mid-week date (-2 weeks, Friday): aligns to past Monday, clamps past shopping preset to today, scrolls mobile to Friday.
		const pastWeekDates = Array.from({ length: 7 }, (_, i) => addDays(pastMonday, i));
		const pastGrid = createMockMobileCalendarGrid(pastWeekDates, 0);
		api.setCalendarGridForTest(pastGrid);

		const todayKey = api.dateKey(today);
		api.jumpToDate(pastFriday, today);
		assert.equal(api.weekOffset, -2);
		assert.equal(api.dateKey(api.week[0]), pastMonday);
		assert.equal(api.shoppingRangeStart, todayKey);
		assert.equal(api.shoppingRangeEnd, todayKey);
		await flushEffects();
		// Friday is index 4 -> 4 * 348 = 1392px
		assert.equal(pastGrid.scrollLeft, 4 * 348);

		// 4. Jump back to a mid-week date in the current week (Thursday): resets weekOffset to 0 and scrolls mobile to Thursday.
		const currentGrid = createMockMobileCalendarGrid(thisWeekDates, 0);
		api.setCalendarGridForTest(currentGrid);

		api.jumpToDate(thisThursday, today);
		assert.equal(api.weekOffset, 0);
		assert.equal(api.dateKey(api.week[0]), thisMonday);
		await flushEffects();
		// Thursday is index 3 -> 3 * 348 = 1044px
		assert.equal(currentGrid.scrollLeft, 3 * 348);
	} finally {
		harness.dispose();
	}
});

test('Jump to date input SSR renders with accessible label and visibleWeekStart value', () => {
	const current = renderPlannerHtml((api) => {
		api.weekOffset = 0;
	});
	const currentMonday = current.api.dateKey(current.api.week[0]);
	assert.match(
		current.html,
		new RegExp(
			`<input[^>]*type="date"[^>]*class="calendar-date-jump"[^>]*aria-label="Jump to date"[^>]*value="${currentMonday}"`
		)
	);

	const next = renderPlannerHtml((api) => {
		api.weekOffset = 2;
	});
	const nextMonday = next.api.dateKey(next.api.week[0]);
	assert.match(
		next.html,
		new RegExp(
			`<input[^>]*type="date"[^>]*class="calendar-date-jump"[^>]*aria-label="Jump to date"[^>]*value="${nextMonday}"`
		)
	);
});

test('addMeal and saveMealChanges support recipe swaps, min date guards, shopping reconciliation, and snapshot-guarded Undo', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const pasta = makeRecipe('r-pasta', 'Lemon Pasta');
		pasta.ingredients = [{ name: 'spaghetti', quantity: 200, unit: 'g' }];
		const tacos = makeRecipe('r-tacos', 'Black Bean Tacos');
		tacos.ingredients = [{ name: 'tortillas', quantity: 6, unit: 'item' }];

		const todayKey = api.dateKey(new Date());
		api.stepWeek(1);
		const futureMonday = api.dateKey(api.week[0]);
		const futureWednesday = api.dateKey(api.week[2]);
		api.showCurrentWeek();

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [pasta, tacos],
			meals: [],
			shopping: [
				{
					id: 'seed-week',
					name: 'placeholder',
					quantity: 1,
					unit: 'item',
					checked: false,
					sourceKey: `week:${futureMonday}`
				}
			]
		};

		// 1. Rejects past date like 2026-11-10 in addMeal, accepts >= todayKey, and exposes Undo that removes meal + refreshes shopping.
		api.planRecipe(pasta, 4, '2026-11-10');
		await flushEffects();
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.formSubmitted, true);
		assert.match(api.mealDateError, /today or a later date/i);

		api.mealDate = futureMonday;
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.toast, 'Meal scheduled.');
		assert.equal(typeof api.toastUndo, 'function');
		assert.ok(api.kitchen.shopping.some((item) => /spaghetti/i.test(item.name)));

		// Undo removes unchanged scheduled meal and clears its weekly shopping contribution.
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(
			api.kitchen.shopping.some((item) => /spaghetti/i.test(item.name)),
			false
		);

		// 2. Edit planned meal swaps recipeId, promotes sample, reconciles shopping, rejects dates < min(originalDate, todayKey), and reverts all fields on Undo.
		const sampleMeal: Meal = {
			id: 'meal-sample',
			date: futureMonday,
			slot: 'Lunch',
			recipeId: pasta.id,
			servings: 2,
			sample: true
		};
		api.kitchen = {
			...api.kitchen,
			meals: [sampleMeal],
			shopping: [
				{
					id: 'spaghetti-row',
					name: 'spaghetti',
					quantity: 100,
					unit: 'g',
					checked: false,
					sourceKey: `week:${futureMonday}`
				}
			]
		};

		api.editPlannedMeal(api.kitchen.meals[0]);
		await flushEffects();
		assert.equal(api.editingMealRecipeId, pasta.id);

		// Past date 2026-11-10 fails validation in editMeal.
		api.setPlannedDraft('2026-11-10', 'Dinner', 6, tacos.id);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0]?.recipeId, pasta.id);
		assert.match(api.mealDateError, /today or a later date/i);

		// Valid future Wednesday swap updates recipeId, slot, servings, strips sample, and refreshes weekly shopping.
		api.setPlannedDraft(futureWednesday, 'Dinner', 6, tacos.id);
		await api.saveMealChanges();
		const edited = api.kitchen.meals[0];
		assert.equal(edited?.recipeId, tacos.id);
		assert.equal(edited?.date, futureWednesday);
		assert.equal(edited?.slot, 'Dinner');
		assert.equal(edited?.servings, 6);
		assert.equal(edited?.sample, undefined);
		assert.equal(
			api.mealsByDateSlot.get(api.mealSlotKey(futureWednesday, 'Dinner'))?.[0]?.recipeId,
			tacos.id
		);
		assert.ok(api.kitchen.shopping.some((item) => /tortillas/i.test(item.name)));
		assert.equal(typeof api.toastUndo, 'function');

		// Undo restores recipeId, date, slot, servings, AND sample flag, and refreshes weekly shopping.
		api.toastUndo?.();
		const restored = api.kitchen.meals[0];
		assert.equal(restored?.recipeId, pasta.id);
		assert.equal(restored?.date, futureMonday);
		assert.equal(restored?.slot, 'Lunch');
		assert.equal(restored?.servings, 2);
		assert.equal(restored?.sample, true);
		assert.ok(api.kitchen.shopping.some((item) => /spaghetti/i.test(item.name)));
		assert.equal(
			api.kitchen.shopping.some((item) => /tortillas/i.test(item.name)),
			false
		);

		// Snapshot guard: if meal changed again after saveMealChanges, Undo refuses to clobber intervening edits.
		api.editPlannedMeal(api.kitchen.meals[0]);
		await flushEffects();
		api.setPlannedDraft(futureWednesday, 'Dinner', 4, tacos.id);
		await api.saveMealChanges();
		const staleUndo = api.toastUndo;
		api.kitchen.meals[0].servings = 8;
		staleUndo?.();
		assert.equal(api.kitchen.meals[0]?.servings, 8);
		assert.match(api.toast, /changed again/i);
		assert.ok(todayKey.length === 10);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte addIngredients and movePurchasedToPantry enforce 1,000-lot capacity toasts and restore undo snapshots', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const readToastUndo = () => api.toastUndo;
		const makeFullPantry = (): AppState['pantry'] => [
			...Array.from({ length: 998 }, (_, index) => ({
				id: `lot-${index}`,
				name: `staple-${index}`,
				quantity: 1,
				unit: 'each',
				category: 'Pantry'
			})),
			{
				id: 'lot-sample',
				name: 'olive oil',
				quantity: 1,
				unit: 'cup',
				category: 'Pantry',
				sample: true
			},
			{
				id: 'lot-expiring',
				name: 'milk',
				quantity: 1,
				unit: 'cup',
				category: 'Dairy',
				expires: '2026-12-05'
			}
		];

		// 1. addIngredients full overflow: shows capacity toast without mutating kitchen, pantryInput, stagedScanFile, or modal.
		const stagedFile = { name: 'receipt.jpg' } as File;
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry(),
			shopping: [{ id: 's-oil', name: 'olive oil', quantity: 1, unit: 'tbsp', checked: true }]
		};
		api.modal = 'pantry';
		api.stagedScanFile = stagedFile;
		api.pantryInput = '1 tbsp extra virgin olive oil, 1 cup milk, 2 avocados';
		await api.addIngredients();

		assert.equal(api.toast, 'Your pantry can hold up to 1,000 ingredients.');
		assert.equal(readToastUndo(), null);
		assert.equal(api.kitchen.pantry.length, 1_000);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-sample')?.quantity, 1);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-expiring')?.quantity, 1);
		assert.equal(api.pantryInput, '1 tbsp extra virgin olive oil, 1 cup milk, 2 avocados');
		assert.equal(api.stagedScanFile?.name, 'receipt.jpg');
		assert.equal(api.modal, 'pantry');

		// 2. addIngredients partial acceptance at 1,000 lots: preserves sub-0.01 quantities (0.005 tsp), merges
		// unexpired non-sample lot with 6-decimal precision, slices 100-char category, retires matching checked
		// shopping row, clears modal/input/stagedScanFile, and Undo restores both pantry & shopping.
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry().slice(0, 999),
			shopping: [
				{ id: 'checked-saffron', name: 'saffron', quantity: 0.005, unit: 'tsp', checked: true }
			]
		};
		const longBracketCategory = 'Spices'.padEnd(60, 'x');
		api.pantryInput = `0.005 tsp saffron [${longBracketCategory}], 0.5773246 staple-0, 1 tbsp olive oil`;
		await api.addIngredients();

		assert.equal(api.toast, '2 ingredients added to your pantry (1,000-ingredient limit reached).');
		assert.equal(api.pantryInput, '');
		assert.equal(api.stagedScanFile, null);
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.pantry.length, 1_000);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1.577325);
		const addedSaffron = api.kitchen.pantry.find((item) => item.name === 'saffron');
		assert.ok(addedSaffron);
		assert.equal(addedSaffron.quantity, 0.005);
		assert.equal(addedSaffron.unit, 'tsp');
		assert.equal(addedSaffron.category, longBracketCategory);
		assert.equal(api.kitchen.shopping.length, 0);
		const undoAdd = readToastUndo();
		assert.ok(undoAdd);

		undoAdd();
		assert.equal(api.kitchen.pantry.length, 999);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.kitchen.shopping[0].id, 'checked-saffron');
		assert.equal((api.stagedScanFile as File | null)?.name, 'receipt.jpg');
		assert.equal(api.stagedScanUntried, false);

		// Untried staged photo routes addIngredients through scanPantryPhoto (opening auth for guest) without dropping photo
		api.stagedScanUntried = true;
		api.modal = 'pantry';
		api.pantryInput = '1 avocado';
		await api.addIngredients();
		assert.equal(api.modal, 'auth');
		assert.equal((api.stagedScanFile as File | null)?.name, 'receipt.jpg');
		assert.equal(api.stagedScanUntried, false);
		assert.equal(api.kitchen.pantry.length, 999);
		api.stagedScanFile = null;
		api.modal = '';
		api.pantryInput = '';

		// 3. movePurchasedToPantry full overflow vs zero/sub-minimum quantity early returns (even at 1,000 lots),
		// then partial move with 0.005 / 6-decimal precision + Undo snapshot restoration.
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry(),
			shopping: [
				{
					id: 'buy-sample-oil',
					name: 'extra virgin olive oil',
					quantity: 2,
					unit: 'tbsp',
					checked: true
				},
				{ id: 'buy-expiring-milk', name: 'milk', quantity: 1, unit: 'cup', checked: true }
			]
		};
		api.movePurchasedToPantry();
		assert.equal(api.toast, 'Your pantry can hold up to 1,000 ingredients.');
		assert.equal(readToastUndo(), null);
		assert.equal(api.kitchen.shopping.length, 2);

		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry(),
			shopping: [{ id: 'buy-zero', name: 'staple-0', quantity: 0, unit: 'each', checked: true }]
		};
		api.movePurchasedToPantry();
		assert.equal(api.toast, 'Enter a quantity above zero before moving purchased items.');
		assert.equal(readToastUndo(), null);
		assert.equal(api.kitchen.shopping.length, 1);

		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: makeFullPantry().slice(0, 999),
			shopping: [
				{ id: 'buy-saffron', name: 'saffron', quantity: 0.005, unit: 'tsp', checked: true },
				{
					id: 'buy-staple',
					name: 'staple-0',
					quantity: 0.5773246,
					unit: 'pieces',
					checked: true
				},
				{ id: 'buy-overflow', name: 'fresh basil', quantity: 1, unit: 'bunch', checked: true },
				{ id: 'keep-unchecked', name: 'lemon', quantity: 2, unit: 'each', checked: false }
			]
		};
		api.movePurchasedToPantry();
		assert.equal(api.toast, '2 purchased items moved to your pantry.');
		assert.equal(api.kitchen.pantry.length, 1_000);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1.577325);
		assert.equal(api.kitchen.pantry.find((item) => item.name === 'saffron')?.quantity, 0.005);
		assert.deepEqual(
			api.kitchen.shopping.map((item) => item.id),
			['buy-overflow', 'keep-unchecked']
		);
		const undoMove = readToastUndo();
		assert.ok(undoMove);

		undoMove();
		assert.equal(api.kitchen.pantry.length, 999);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'lot-0')?.quantity, 1);
		assert.deepEqual(
			api.kitchen.shopping.map((item) => item.id),
			['buy-saffron', 'buy-staple', 'buy-overflow', 'keep-unchecked']
		);
	} finally {
		harness.dispose();
	}
});

test('saveMealChanges rejects recipe and servings edits after a remote completion while editMeal stays open', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const pasta = makeRecipe('r-pasta-cooked', 'Garlic Spaghetti');
		pasta.servings = 2;
		pasta.ingredients = [{ name: 'spaghetti', quantity: 200, unit: 'g' }];
		const tacos = makeRecipe('r-tacos-swap', 'Crispy Fish Tacos');
		tacos.servings = 4;
		tacos.ingredients = [{ name: 'corn tortillas', quantity: 8, unit: 'item' }];

		api.stepWeek(1);
		const futureMonday = api.dateKey(api.week[0]);
		const futureWednesday = api.dateKey(api.week[2]);
		api.showCurrentWeek();

		const plannedMeal: Meal = {
			id: 'meal-remote-cook',
			date: futureMonday,
			slot: 'Dinner',
			recipeId: pasta.id,
			servings: 4
		};
		const baseline: AppState = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'pantry-spaghetti',
					name: 'spaghetti',
					quantity: 500,
					unit: 'g',
					category: 'Grains & pasta'
				}
			],
			recipes: [pasta, tacos],
			meals: [plannedMeal],
			shopping: [
				{
					id: 'week-seed',
					name: 'olive oil',
					quantity: 1,
					unit: 'bottle',
					checked: true,
					sourceKey: `week:${futureMonday}`
				}
			]
		};
		const testUser: User = {
			id: 'user-1',
			name: 'Alex',
			email: 'alex@example.com',
			householdId: 'house-1'
		};
		api.user = testUser;
		api.kitchen = structuredClone(baseline);
		api.ready = true;
		api.kitchenLoaded = true;

		const completedTimestamp = new Date('2026-11-30T02:20:00.000Z');
		const remoteCompletedState = workflowsMod.completeMeal(
			structuredClone(baseline),
			plannedMeal.id,
			{ deductPantry: true, leftoverServings: 1 },
			completedTimestamp
		);
		api.initKitchenSyncForTest(testUser, structuredClone(baseline), 'etag-v1');

		// 1. Open Edit planned meal before remote completion arrives.
		const staleUncompletedCopy: Meal = { ...api.kitchen.meals[0] };
		api.editPlannedMeal(api.kitchen.meals[0]);
		await flushEffects();
		assert.equal(api.modal, 'editMeal');
		assert.equal(api.editingMealId, plannedMeal.id);
		assert.equal(api.editingMealRecipeId, pasta.id);

		// 2. Apply remote completion while the edit dialog stays open (4 servings consume 400g spaghetti -> 100g left).
		api.adoptKitchen(remoteCompletedState);
		await flushEffects();
		assert.equal(api.modal, 'editMeal');
		assert.equal(api.kitchen.meals[0]?.completedAt, completedTimestamp.toISOString());
		assert.equal(api.kitchen.meals[0]?.leftoverServings, 1);
		assert.equal(api.kitchen.pantry[0]?.quantity, 100);

		// 3. Select a different recipe, date, slot, and servings in the still-open dialog and submit.
		api.setPlannedDraft(futureWednesday, 'Lunch', 6, tacos.id);
		await api.saveMealChanges();
		await flushEffects();

		// 4. Save is rejected: recorded cook recipe, servings, completion metadata, pantry deductions, and shopping stay intact.
		const afterSubmit = api.kitchen.meals[0];
		assert.equal(afterSubmit?.recipeId, pasta.id);
		assert.equal(afterSubmit?.servings, 4);
		assert.equal(afterSubmit?.date, futureMonday);
		assert.equal(afterSubmit?.slot, 'Dinner');
		assert.equal(afterSubmit?.completedAt, completedTimestamp.toISOString());
		assert.equal(afterSubmit?.leftoverServings, 1);
		assert.equal(api.kitchen.pantry[0]?.quantity, 100);
		assert.equal(
			api.kitchen.shopping.some((item) => /tortillas/i.test(item.name)),
			false
		);
		assert.equal(api.modal, '');
		assert.equal(api.editingMealId, '');
		assert.equal(api.editingMealRecipeId, '');
		assert.equal(api.formSubmitted, false);
		assert.equal(api.toast, 'This meal was already marked cooked.');
		assert.equal(api.toastUndo, null);

		// 5. Even a stale uncompleted meal object reference cannot reopen the editor once kitchen.meals marks it cooked.
		api.editPlannedMeal(staleUncompletedCopy);
		assert.equal(api.modal, '');
		assert.equal(api.editingMealId, '');
	} finally {
		harness.dispose();
	}
});

test('defaultPlannerShoppingRange and resolvePlannerShoppingPreset compute upcoming, rolling 7-day, and visible-week spans', () => {
	// Current week on Saturday 2026-10-24 (Mon 2026-10-19 .. Sun 2026-10-25)
	assert.deepEqual(defaultPlannerShoppingRange('2026-10-19', '2026-10-25', '2026-10-24'), {
		startDate: '2026-10-24',
		endDate: '2026-10-25'
	});
	// Future week (Mon 2026-10-26 .. Sun 2026-11-01) viewed on Saturday 2026-10-24
	assert.deepEqual(defaultPlannerShoppingRange('2026-10-26', '2026-11-01', '2026-10-24'), {
		startDate: '2026-10-26',
		endDate: '2026-11-01'
	});

	// A past visible week keeps its full Monday-through-Sunday boundaries.
	assert.deepEqual(defaultPlannerShoppingRange('2026-10-12', '2026-10-18', '2026-10-24'), {
		startDate: '2026-10-12',
		endDate: '2026-10-18'
	});
	assert.equal(isPastPlannerWeek('2026-10-18', '2026-10-24'), true);
	assert.equal(isPastPlannerWeek('2026-10-25', '2026-10-24'), false);

	assert.deepEqual(
		resolvePlannerShoppingPreset('upcoming', '2026-10-26', '2026-11-01', '2026-10-24'),
		{ startDate: '2026-10-24', endDate: '2026-10-25' }
	);
	assert.deepEqual(
		resolvePlannerShoppingPreset('next7', '2026-10-19', '2026-10-25', '2026-10-24'),
		{ startDate: '2026-10-24', endDate: '2026-10-30' }
	);
	assert.deepEqual(
		resolvePlannerShoppingPreset('nextWeek', '2026-10-19', '2026-10-25', '2026-10-24'),
		{ startDate: '2026-10-26', endDate: '2026-11-01' }
	);
	assert.deepEqual(
		resolvePlannerShoppingPreset('visibleWeek', '2026-10-26', '2026-11-01', '2026-10-24'),
		{ startDate: '2026-10-26', endDate: '2026-11-01' }
	);

	assert.equal(defaultPlannerRangePreset('2026-10-19', '2026-10-25', '2026-10-24'), 'upcoming');
	assert.equal(defaultPlannerRangePreset('2026-10-26', '2026-11-01', '2026-10-24'), 'nextWeek');
	assert.equal(defaultPlannerRangePreset('2026-11-02', '2026-11-08', '2026-10-24'), 'visibleWeek');
	assert.equal(defaultPlannerRangePreset('2026-10-12', '2026-10-18', '2026-10-24'), 'upcoming');

	assert.equal(plannerWeekShopLabel('2026-10-19', '2026-10-25', '2026-10-24'), 'Shop this week');
	assert.equal(plannerWeekShopLabel('2026-10-26', '2026-11-01', '2026-10-24'), 'Shop next week');
	assert.equal(plannerWeekShopLabel('2026-11-02', '2026-11-08', '2026-10-24'), 'Shop visible week');
	assert.equal(plannerWeekShopLabel('2026-10-12', '2026-10-18', '2026-10-24'), 'Shop visible week');

	assert.equal(maxPlannerShoppingEndDate('2026-10-01'), '2026-10-31');
	assert.equal(maxPlannerShoppingEndDate(''), undefined);
	assert.equal(maxPlannerShoppingEndDate('2026-02-30'), undefined);

	assert.deepEqual(plannerShoppingRangeInvalidFields('', '', false), {
		startInvalid: false,
		endInvalid: false
	});
	assert.deepEqual(plannerShoppingRangeInvalidFields('', '', true), {
		startInvalid: true,
		endInvalid: true
	});
	assert.deepEqual(plannerShoppingRangeInvalidFields('2026-10-01', '2026-11-01', true), {
		startInvalid: false,
		endInvalid: true
	});
	assert.deepEqual(plannerShoppingRangeInvalidFields('', '2026-10-25', true), {
		startInvalid: true,
		endInvalid: false
	});
	assert.deepEqual(plannerShoppingRangeInvalidFields('2026-10-24', '2026-10-29', false), {
		startInvalid: false,
		endInvalid: false
	});

	assert.deepEqual(
		syncPlannerShoppingRange({
			visibleWeekStart: '2026-10-26',
			visibleWeekEnd: '2026-11-01',
			todayKey: '2026-10-24',
			preset: 'upcoming',
			startDate: '2026-10-24',
			endDate: '2026-10-25'
		}),
		{ startDate: '2026-10-26', endDate: '2026-11-01', preset: 'nextWeek' }
	);
	assert.deepEqual(
		syncPlannerShoppingRange({
			visibleWeekStart: '2026-11-02',
			visibleWeekEnd: '2026-11-08',
			todayKey: '2026-10-24',
			preset: '',
			startDate: '2026-10-20',
			endDate: '2026-10-28'
		}),
		{ startDate: '2026-10-20', endDate: '2026-10-28', preset: '' }
	);
});

test('+page.svelte planner shopping omits past uncompleted meals on Saturday, builds custom cross-week ranges, and renders Meal plan badges', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';

		const visibleMonday = api.dateKey(api.week[0]);
		const visibleTuesday = api.dateKey(api.week[1]);
		const visibleSaturday = api.dateKey(api.week[5]);
		const visibleSunday = api.dateKey(api.week[6]);
		const nextThursday = workflowsMod.addDaysToCalendarKey(visibleSaturday, 5);
		const saturdayNow = new Date(`${visibleSaturday}T12:00:00`);
		const nextExpiry = workflowsMod.addDaysToCalendarKey(visibleSunday, 2);

		const tuesdayTakeout = makeRecipe('r-tue', 'Skipped Stir Fry');
		tuesdayTakeout.servings = 2;
		tuesdayTakeout.ingredients = [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'ginger', quantity: 1, unit: 'tbsp' }
		];
		const sundayRoast = makeRecipe('r-sun', 'Sunday Roast');
		sundayRoast.servings = 2;
		sundayRoast.ingredients = [
			{ name: 'spinach', quantity: 2, unit: 'cup' },
			{ name: 'potato', quantity: 4, unit: 'each' }
		];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [tuesdayTakeout, sundayRoast],
			pantry: [
				{
					id: 'p-spinach',
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					category: 'Produce',
					expires: nextExpiry
				}
			],
			meals: [
				{
					id: 'm-tue',
					date: visibleTuesday,
					slot: 'Dinner',
					recipeId: tuesdayTakeout.id,
					servings: 2
				},
				{
					id: 'm-sun',
					date: visibleSunday,
					slot: 'Dinner',
					recipeId: sundayRoast.id,
					servings: 2
				}
			],
			shopping: []
		};

		// 1. Default Shop this week on Saturday starts at Saturday, omits uncompleted Tuesday, and retains spinach for Sunday
		api.shopPlannerDefault(saturdayNow);
		assert.equal(api.page, 'shopping');
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, unit, sourceKey }) => ({
				name,
				quantity,
				unit,
				sourceKey
			})),
			[
				{
					name: 'potato',
					quantity: 4,
					unit: 'each',
					sourceKey: `range:${visibleSaturday}..${visibleSunday}`
				}
			]
		);
		assert.equal(
			api.shoppingSourceLabel(`range:${visibleSaturday}..${visibleSunday}`),
			`Meal plan · ${workflowsMod.formatMealPlanScopeDateLabel(workflowsMod.parseMealPlanScope(`range:${visibleSaturday}..${visibleSunday}`)!)}`
		);
		assert.equal(
			api.shoppingSourceLabel(`week:${visibleMonday}`),
			`Meal plan · ${workflowsMod.formatMealPlanScopeDateLabel(workflowsMod.parseMealPlanScope(`week:${visibleMonday}`)!)}`
		);
		assert.equal(api.shoppingSourceLabel('recipe:r-sun'), 'Recipe · Sunday Roast');
		assert.equal(api.shoppingSourceLabel('recipe:missing'), 'Recipe');
		assert.equal(api.shoppingSourceLabel('week:invalid'), 'Meal plan');
		assert.equal(api.shoppingSourceLabel(undefined), 'Added by you');

		// 2. Date range picker presets, validation, Escape dismissal, and cross-week Saturday..Thursday submission
		api.page = 'planner';
		let toggleFocused = 0;
		api.setShoppingRangeToggleEl({
			focus: () => {
				toggleFocused++;
			}
		} as unknown as HTMLButtonElement);

		api.toggleShoppingRangePicker(saturdayNow);
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(api.shoppingRangeStart, visibleSaturday);
		assert.equal(api.shoppingRangeEnd, visibleSunday);

		api.applyShoppingRangePreset('next7', saturdayNow);
		assert.equal(api.shoppingRangeStart, visibleSaturday);
		assert.equal(api.shoppingRangeEnd, workflowsMod.addDaysToCalendarKey(visibleSaturday, 6));

		api.applyShoppingRangePreset('visibleWeek', saturdayNow);
		assert.equal(api.shoppingRangeStart, visibleMonday);
		assert.equal(api.shoppingRangeEnd, visibleSunday);

		// Invalid > 31 day range surfaces error and stays on planner
		api.shoppingRangeStart = '2026-10-01';
		api.shoppingRangeEnd = '2026-11-01';
		api.submitShoppingRange(undefined, saturdayNow);
		assert.match(api.shoppingRangeError, /up to 31 days/);
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(api.page, 'planner');

		// Escape closes the open date-range picker and restores focus to the toggle button
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(toggleFocused, 1);

		// Cross-week Saturday through next Thursday consolidates Sunday + Thursday meals with single-pass pantry offset
		api.kitchen.meals = [
			...api.kitchen.meals,
			{
				id: 'm-next-thu',
				date: nextThursday,
				slot: 'Dinner',
				recipeId: sundayRoast.id,
				servings: 2
			}
		];
		api.kitchen.shopping = [];
		api.toggleShoppingRangePicker(saturdayNow);
		api.shoppingRangeStart = visibleSaturday;
		api.shoppingRangeEnd = nextThursday;
		api.submitShoppingRange(undefined, saturdayNow);
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(api.page, 'shopping');
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, unit, sourceKey }) => ({
				name,
				quantity,
				unit,
				sourceKey
			})),
			[
				{
					name: 'potato',
					quantity: 8,
					unit: 'each',
					sourceKey: `range:${visibleSaturday}..${nextThursday}`
				},
				{
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					sourceKey: `range:${visibleSaturday}..${nextThursday}`
				}
			]
		);
	} finally {
		harness.dispose();
	}

	// 3. SSR rendering verifies open date-range picker controls and Meal plan badge on range:* shopping rows
	const { html: plannerHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.shoppingRangeOpen = true;
		ssrApi.shoppingRangeStart = '2026-10-24';
		ssrApi.shoppingRangeEnd = '2026-10-29';
	});
	assert.match(plannerHtml, /id="planner-shopping-range"/);
	assert.match(plannerHtml, /Upcoming this week/);
	assert.match(plannerHtml, /Next 7 days/);
	assert.match(plannerHtml, /Next week/);
	assert.match(plannerHtml, /Visible week/);
	assert.match(plannerHtml, /Start date/);
	assert.match(plannerHtml, /End date/);
	assert.match(plannerHtml, /max="2026-11-23"/);
	assert.doesNotMatch(plannerHtml, /id="shopping-range-start"[^>]*\bmin=/);
	assert.match(plannerHtml, /Build shopping list/);

	const { html: shoppingHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'shopping';
		ssrApi.kitchen = {
			...dataMod.createNewUserState(),
			shopping: [
				{
					id: 'range-row',
					name: 'baby spinach',
					quantity: 2,
					unit: 'cup',
					checked: false,
					sourceKey: 'range:2026-10-24..2026-10-29'
				}
			]
		};
	});
	assert.match(shoppingHtml, /baby spinach/);
	assert.match(shoppingHtml, /Meal plan/);
});

test('planner date ranges sync across weeks, preserve custom edits, guard past weeks, open visibleWeek from skipped-meal toasts, focus invalid fields, and order Escape cleanly', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';

		const currentMonday = api.dateKey(api.week[0]);
		const currentTuesday = api.dateKey(api.week[1]);
		const currentSaturday = api.dateKey(api.week[5]);
		const currentSunday = api.dateKey(api.week[6]);
		const nextMonday = workflowsMod.addDaysToCalendarKey(currentMonday, 7);
		const nextSunday = workflowsMod.addDaysToCalendarKey(nextMonday, 6);
		const weekPlus2Monday = workflowsMod.addDaysToCalendarKey(currentMonday, 14);
		const weekPlus2Sunday = workflowsMod.addDaysToCalendarKey(weekPlus2Monday, 6);
		const saturdayNow = new Date(`${currentSaturday}T12:00:00`);

		const stirFry = makeRecipe('r-skipped', 'Tuesday Stir Fry');
		stirFry.ingredients = [{ name: 'ginger', quantity: 1, unit: 'tbsp' }];
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [stirFry],
			meals: [
				{
					id: 'm-tue-only',
					date: currentTuesday,
					slot: 'Dinner',
					recipeId: stirFry.id,
					servings: 2
				}
			],
			shopping: []
		};

		// 1. Sync preset and dates across stepWeek, showCurrentWeek, and toggleShoppingRangePicker
		api.toggleShoppingRangePicker(saturdayNow);
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(api.shoppingRangePreset, 'upcoming');
		assert.equal(api.shoppingRangeStart, currentSaturday);
		assert.equal(api.shoppingRangeEnd, currentSunday);

		api.stepWeek(1, saturdayNow);
		assert.equal(api.shoppingRangePreset, 'nextWeek');
		assert.equal(api.shoppingRangeStart, nextMonday);
		assert.equal(api.shoppingRangeEnd, nextSunday);

		api.stepWeek(1, saturdayNow);
		assert.equal(api.shoppingRangePreset, 'visibleWeek');
		assert.equal(api.shoppingRangeStart, weekPlus2Monday);
		assert.equal(api.shoppingRangeEnd, weekPlus2Sunday);

		api.showCurrentWeek(saturdayNow);
		assert.equal(api.shoppingRangePreset, 'upcoming');
		assert.equal(api.shoppingRangeStart, currentSaturday);
		assert.equal(api.shoppingRangeEnd, currentSunday);

		// Past week clamps picker dates to todayKey and blocks shopPlannerDefault
		api.stepWeek(-1, saturdayNow);
		assert.equal(api.shoppingRangePreset, 'upcoming');
		assert.equal(api.shoppingRangeStart, currentSaturday);
		assert.equal(api.shoppingRangeEnd, currentSaturday);
		api.shopPlannerDefault(saturdayNow);
		assert.equal(api.page, 'planner');
		assert.equal(api.kitchen.shopping.length, 0);
		assert.match(api.toast, /upcoming date range/i);

		// Preserves manual custom edits (shoppingRangePreset === '') across week navigation and reopen
		api.showCurrentWeek(saturdayNow);
		const customStart = currentTuesday;
		const customEnd = workflowsMod.addDaysToCalendarKey(nextMonday, 2);
		api.shoppingRangeStart = customStart;
		api.shoppingRangeEnd = customEnd;
		assert.equal(api.shoppingRangePreset, '');
		api.stepWeek(1, saturdayNow);
		assert.equal(api.shoppingRangeStart, customStart);
		assert.equal(api.shoppingRangeEnd, customEnd);
		assert.equal(api.shoppingRangePreset, '');
		api.closeShoppingRangePicker();
		api.stepWeek(1, saturdayNow);
		api.toggleShoppingRangePicker(saturdayNow);
		assert.equal(api.shoppingRangeStart, customStart);
		assert.equal(api.shoppingRangeEnd, customEnd);

		// 2. Skipped-earlier-meals toast exposes 'Open Date range' action for visibleWeek
		api.closeShoppingRangePicker();
		api.showCurrentWeek(saturdayNow);
		api.shopPlannerDefault(saturdayNow);
		assert.equal(api.page, 'planner');
		assert.match(api.toast, /Use Date range to include earlier days/);
		assert.equal(api.toastActionLabel, 'Open Date range');
		api.runToastAction();
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(api.shoppingRangePreset, 'visibleWeek');
		assert.equal(api.shoppingRangeStart, currentMonday);
		assert.equal(api.shoppingRangeEnd, currentSunday);

		// 3. submitShoppingRange awaits tick() and focuses the invalid field via focusFirstInvalid
		let focusedFieldId = '';
		let focusedPreventScroll: boolean | undefined;
		const mockEndInput = {
			id: 'shopping-range-end',
			focus: (opts?: FocusOptions) => {
				focusedFieldId = 'shopping-range-end';
				focusedPreventScroll = opts?.preventScroll;
			},
			closest: () => null
		} as unknown as HTMLElement;
		const mockStartInput = {
			id: 'shopping-range-start',
			focus: (opts?: FocusOptions) => {
				focusedFieldId = 'shopping-range-start';
				focusedPreventScroll = opts?.preventScroll;
			},
			closest: () => null
		} as unknown as HTMLElement;
		const mockFormEl = {
			contains: (node: unknown) => node === mockStartInput || node === mockEndInput,
			querySelector: () => {
				const errs = plannerShoppingRangeInvalidFields(
					api.shoppingRangeStart,
					api.shoppingRangeEnd,
					Boolean(api.shoppingRangeError)
				);
				if (errs.startInvalid) return mockStartInput;
				if (errs.endInvalid) return mockEndInput;
				return null;
			}
		} as unknown as HTMLFormElement;
		api.setShoppingRangeFormEl(mockFormEl);

		api.shoppingRangeStart = '2026-10-01';
		api.shoppingRangeEnd = '2026-11-01';
		await api.submitShoppingRange(undefined, saturdayNow);
		assert.match(api.shoppingRangeError, /up to 31 days/);
		assert.equal(focusedFieldId, 'shopping-range-end');
		assert.equal(focusedPreventScroll, true);

		focusedFieldId = '';
		api.shoppingRangeStart = '';
		api.shoppingRangeEnd = '2026-10-25';
		await api.submitShoppingRange(undefined, saturdayNow);
		assert.equal(focusedFieldId, 'shopping-range-start');

		// 4. Escape priority: actionable toast dismisses first when focus is outside #planner-shopping-range,
		// while focus inside #planner-shopping-range closes the sheet first with { preventScroll: true }.
		let toggleFocusCalls = 0;
		let togglePreventScroll: boolean | undefined;
		api.setShoppingRangeToggleEl({
			focus: (opts?: FocusOptions) => {
				toggleFocusCalls++;
				togglePreventScroll = opts?.preventScroll;
			}
		} as unknown as HTMLButtonElement);

		api.applyShoppingRangePreset('upcoming', saturdayNow);
		api.shoppingRangeOpen = true;
		api.notify('Meal removed from plan.', () => {}, 'Undo');
		assert.equal(api.toast, 'Meal removed from plan.');

		// Focus outside #planner-shopping-range: Escape dismisses actionable Undo toast first
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			target: {},
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.toast, '');
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(toggleFocusCalls, 0);

		// Focus inside #planner-shopping-range with active Undo toast: Escape closes picker first and preserves toast + scroll
		api.notify('Meal removed from plan.', () => {}, 'Undo');
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			target: mockEndInput,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(api.toast, 'Meal removed from plan.');
		assert.equal(toggleFocusCalls, 1);
		assert.equal(togglePreventScroll, true);
	} finally {
		harness.dispose();
	}

	// 5. SSR toolbar labels, disabled past-week button, and field-specific aria-invalid attributes
	const { html: currentWeekHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
	});
	assert.match(currentWeekHtml, /Shop this week/);

	const { html: nextWeekHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		ssrApi.stepWeek(1);
	});
	assert.match(nextWeekHtml, /Shop next week/);

	const { html: futureWeekHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		ssrApi.stepWeek(2);
	});
	assert.match(futureWeekHtml, /Shop visible week/);

	const { html: pastWeekHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		ssrApi.stepWeek(-1);
	});
	assert.match(pastWeekHtml, /<button[^>]*disabled[^>]*>[\s\S]*?Shop visible week<\/button>/);

	const { html: endOnlyInvalidHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		ssrApi.shoppingRangeOpen = true;
		ssrApi.shoppingRangeStart = '2026-10-01';
		ssrApi.shoppingRangeEnd = '2026-11-01';
	});
	assert.doesNotMatch(endOnlyInvalidHtml, /id="shopping-range-start"[^>]*aria-invalid="true"/);
	assert.match(endOnlyInvalidHtml, /id="shopping-range-end"[^>]*aria-invalid="true"/);
});

test('saveEditedRecipe refuses to downgrade to a 2-way merge when editingRecipeBase is null', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const saved = { ...makeRecipe('r-editor', 'Original Title'), saved: true };
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [saved] };

		api.editSavedRecipe(saved);
		api.clearEditingBaseline();

		const draft = { ...saved, title: 'Edited Title' };
		const result = api.saveEditedRecipe(draft);
		assert.equal(result.status, 'error');
		assert.match(result.error ?? '', /original recipe baseline/i);
		assert.equal(api.kitchen.recipes[0].title, 'Original Title');

		// Unsaved recipes opened via openRecipeEditor save cleanly and refresh scheduled weekly shopping:
		const unsaved = {
			...makeRecipe('r-unsaved', 'Draft Stew'),
			saved: false,
			servings: 2,
			ingredients: [{ name: 'carrot', quantity: 2, unit: 'each' }]
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [unsaved],
			meals: [
				{
					id: 'm-unsaved',
					date: '2026-11-24',
					slot: 'Dinner',
					recipeId: unsaved.id,
					servings: 2
				}
			]
		};
		api.openRecipeEditor(unsaved);
		const savedResult = api.saveEditedRecipe({
			...unsaved,
			title: 'Saved Stew',
			ingredients: [{ name: 'carrot', quantity: 5, unit: 'each' }]
		});
		assert.equal(savedResult.status, 'saved');
		assert.equal(api.kitchen.recipes[0].saved, true);
		assert.equal(api.kitchen.recipes[0].title, 'Saved Stew');
		assert.equal(
			api.kitchen.shopping.find((item) => item.sourceKey === 'week:2026-11-23')?.quantity,
			5
		);
	} finally {
		harness.dispose();
	}
});

test('markMealCooked leaves pantry untouched by default and ignores meals completed concurrently', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = {
			...makeRecipe('r-pantry-guard', 'Garlic Pasta'),
			servings: 2,
			ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }]
		};
		const meal: Meal = {
			id: 'meal-guard',
			date: '2026-11-23',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [
				{ id: 'p-spaghetti', name: 'spaghetti', quantity: 500, unit: 'g', category: 'Grains' }
			],
			recipes: [recipe],
			meals: [meal]
		};

		api.openCookDialog(meal);
		assert.equal(api.deductPantry, false);
		await api.markMealCooked();

		assert.ok(api.kitchen.meals[0].completedAt);
		assert.equal(api.kitchen.pantry[0].quantity, 500);

		// Simulate opening the dialog before a peer household member completes the meal with leftovers:
		const secondMeal: Meal = {
			id: 'meal-concurrent',
			date: '2026-11-24',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		};
		api.kitchen = {
			...api.kitchen,
			meals: [secondMeal]
		};
		api.openCookDialog(secondMeal);
		const peerCompletedAt = '2026-11-24T18:00:00.000Z';
		api.kitchen = {
			...api.kitchen,
			pantry: [
				{ id: 'p-spaghetti', name: 'spaghetti', quantity: 300, unit: 'g', category: 'Grains' }
			],
			meals: [{ ...secondMeal, completedAt: peerCompletedAt, leftoverServings: 1 }]
		};

		await api.markMealCooked();
		assert.equal(api.kitchen.meals[0].completedAt, peerCompletedAt);
		assert.equal(api.kitchen.meals[0].leftoverServings, 1);
		assert.equal(api.kitchen.pantry[0].quantity, 300);
	} finally {
		harness.dispose();
	}
});

test('addMeal and saveMealChanges reject malformed calendar dates in the planner shell', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-strict-date', 'Roasted Carrots');
		api.stepWeek(1);
		const futureMonday = api.dateKey(api.week[0]);
		const futureTuesday = api.dateKey(api.week[1]);
		const impossibleFutureDate = `${Number(futureMonday.slice(0, 4)) + 1}-02-30`;
		api.showCurrentWeek();
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [recipe], meals: [] };

		api.planRecipe(recipe, 2);
		svelteClient.flush();
		api.setPlannedDraft(impossibleFutureDate, 'Dinner', 2);
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.match(api.mealDateError, /valid calendar date/i);

		api.setPlannedDraft(futureMonday, 'Dinner', 2);
		await api.addMeal();
		assert.equal(api.kitchen.meals.length, 1);

		api.editPlannedMeal(api.kitchen.meals[0]);
		svelteClient.flush();
		api.setPlannedDraft(` ${futureTuesday} `, 'Dinner', 4);
		await api.saveMealChanges();
		assert.equal(api.kitchen.meals[0].date, futureMonday);
		assert.equal(api.kitchen.meals[0].servings, 2);
		assert.match(api.mealDateError, /valid calendar date/i);
	} finally {
		harness.dispose();
	}
});

test('Quick & easy filters by hands-on effort and cards, planner slots, and meal picker render compact active-plus-total times', () => {
	const overnight = {
		...makeRecipe('overnight-oats', 'Overnight Chia Oats'),
		prepTime: 10,
		cookTime: 0,
		time: 490
	};
	const marinated = {
		...makeRecipe('marinated-chicken', 'Marinated Lemon Chicken'),
		prepTime: 15,
		cookTime: 12,
		time: 267
	};
	const slowCooker = {
		...makeRecipe('slow-chili', 'Slow-Cooker Chili'),
		prepTime: 15,
		cookTime: 480,
		time: 495
	};
	const legacyQuick = {
		...makeRecipe('quick-pasta', 'Weeknight Pasta'),
		time: 25
	};
	const legacyLong = {
		...makeRecipe('long-braise', 'Long Braise'),
		time: 95
	};

	const { html: discoverHtml } = renderPlannerHtml((api) => {
		api.kitchen.recipes = [overnight, marinated, slowCooker, legacyQuick, legacyLong];
		api.page = 'discover';
		api.filter = 'Quick & easy';
		assert.deepEqual(api.recipes.map((r) => r.id).sort(), [
			'marinated-chicken',
			'overnight-oats',
			'quick-pasta',
			'slow-chili'
		]);
	});
	assert.match(discoverHtml, /10 min active · 8 hr 10 min total/);
	assert.match(discoverHtml, /27 min active · 4 hr 27 min total/);
	assert.match(discoverHtml, /15 min active · 8 hr 15 min total/);
	assert.match(discoverHtml, /25 min/);
	assert.doesNotMatch(discoverHtml, /Long Braise/);

	const { html: plannerHtml } = renderPlannerHtml((api) => {
		api.kitchen.recipes = [marinated, legacyQuick];
		const targetDay = api.dateKey(api.week[0]);
		api.kitchen.meals = [
			{ id: 'm-marinated', date: targetDay, slot: 'Dinner', recipeId: marinated.id, servings: 4 },
			{ id: 'm-legacy', date: targetDay, slot: 'Lunch', recipeId: legacyQuick.id, servings: 2 }
		];
		api.page = 'planner';
	});
	assert.match(plannerHtml, /27 min active · 4 hr 27 min total · 4 servings/);
	assert.match(plannerHtml, /25 min · 2 servings/);

	const { html: pickerHtml } = renderPlannerHtml((api) => {
		api.kitchen.recipes = [slowCooker, legacyQuick];
		api.openRecipePicker({ date: '2026-11-24', slot: 'Dinner' });
	});
	assert.match(pickerHtml, /15 min active · 8 hr 15 min total · Mediterranean/);
	assert.match(pickerHtml, /25 min · Mediterranean/);
});

test('+page.svelte applyButler coordinates canonical snapshot comparison, owner-scoped Undo, disjoint household edits, and inline draft commits', async () => {
	const flushEffects = () => new Promise<void>((resolve) => setImmediate(resolve));
	const harness = createReactivePlanner();
	const { api } = harness;
	const readToastUndo = () => api.toastUndo;
	try {
		const pasta = { ...makeRecipe('pasta', 'Lemon Garlic Pasta'), image: '' };
		const stew = { ...makeRecipe('stew', 'Herb Bean Stew'), image: '' };
		const baseline: AppState = {
			...dataMod.createNewUserState(),
			pantry: [
				{
					id: 'olive-oil',
					name: 'olive oil',
					quantity: 2,
					unit: 'tbsp',
					category: 'Oils & vinegars'
				}
			],
			recipes: [pasta],
			meals: [],
			shopping: [
				{
					id: 'shop-garlic',
					name: 'garlic',
					quantity: 1,
					unit: 'bulb',
					checked: false
				}
			]
		};
		const testUser: User = {
			id: 'user-1',
			name: 'Alex',
			email: 'alex@example.com',
			householdId: 'house-1'
		};
		api.user = testUser;
		api.kitchen = structuredClone(baseline);
		api.ready = true;
		api.kitchenLoaded = true;
		await flushEffects();

		// 1. Navigation-only Basil effect commits active pantryDraft without raising a false Basil Undo toast
		api.page = 'pantry';
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('5');
		await flushEffects();

		api.applyButler([{ type: 'navigate', page: 'planner' }], JSON.stringify(api.kitchen));
		await flushEffects();
		assert.equal(api.page, 'planner');
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'olive-oil')?.quantity, 5);
		assert.equal(readToastUndo(), null);

		// 2. Combined Basil mutation + navigate preserves inline shopping draft edit AND disjoint household edits across Undo
		api.page = 'shopping';
		await api.startEditingShoppingItem(api.kitchen.shopping[0]!);
		api.setShoppingDraftQuantity(4);
		await flushEffects();

		let undoCallbacks = 0;
		const reorderedSnapshot = JSON.stringify({
			shopping: api.kitchen.shopping,
			meals: api.kitchen.meals,
			recipes: api.kitchen.recipes,
			pantry: api.kitchen.pantry,
			preferences: api.kitchen.preferences
		});
		api.applyButler(
			[
				{ type: 'recipe.upsert', recipe: stew },
				{
					type: 'pantry.upsert',
					item: {
						id: 'basil-thyme',
						name: 'thyme',
						quantity: 1,
						unit: 'bunch',
						category: 'Produce'
					}
				},
				{ type: 'navigate', page: 'saved' }
			],
			reorderedSnapshot,
			() => {
				undoCallbacks += 1;
			}
		);
		await flushEffects();

		assert.equal(api.page, 'saved');
		assert.equal(api.toast, 'Basil’s changes applied.');
		const undoCombined = readToastUndo();
		assert.equal(typeof undoCombined, 'function');
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'shop-garlic')?.quantity, 4);

		// Simulate a household partner syncing disjoint pantry + rating edits while Undo is still pending
		api.kitchen = {
			...api.kitchen,
			pantry: [
				...api.kitchen.pantry,
				{
					id: 'partner-capers',
					name: 'capers',
					quantity: 1,
					unit: 'jar',
					category: 'Pantry'
				}
			],
			recipes: api.kitchen.recipes.map((recipe) =>
				recipe.id === pasta.id ? { ...recipe, rating: 5 } : recipe
			),
			preferences: {
				...api.kitchen.preferences,
				ratings: { [pasta.id]: 5 }
			}
		};
		await flushEffects();

		undoCombined!();
		await flushEffects();

		assert.equal(undoCallbacks, 1);
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === stew.id),
			false
		);
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'basil-thyme'),
			false
		);
		// Disjoint household edits and inline shopping draft edit both survive Undo!
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'partner-capers'),
			true
		);
		assert.equal(api.kitchen.recipes.find((recipe) => recipe.id === pasta.id)?.rating, 5);
		assert.equal(api.kitchen.preferences.ratings?.[pasta.id], 5);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'shop-garlic')?.quantity, 4);

		// 3. End-to-end createButlerChat + +page.svelte applyButler + statusStore Undo resets card & history, preserves disjoint household edit, and enforces owner guard
		let chatDraft = '';
		let chatMessages: butlerChatMod.ButlerChatMessage[] = [];
		let chatRecipeDrafts: Recipe[] = [];
		let chatBusy = false;
		let chatApplying = '';
		let chatError = '';
		let chatFailedPrompt = '';
		const chat = butlerChatMod.createButlerChat({
			getKitchen: () => api.kitchen,
			getOwner: () => (api.user ? `${api.user.id}:${api.user.householdId}` : 'guest:'),
			isWorking: () => chatBusy || Boolean(chatApplying),
			getDraft: () => chatDraft,
			setDraft: (value) => {
				chatDraft = value;
			},
			getMessages: () => chatMessages,
			setMessages: (value) => {
				chatMessages = value;
			},
			getRecipeDrafts: () => chatRecipeDrafts,
			setRecipeDrafts: (value) => {
				chatRecipeDrafts = value;
			},
			setBusy: (value) => {
				chatBusy = value;
			},
			setApplying: (value) => {
				chatApplying = value;
			},
			setError: (value) => {
				chatError = value;
			},
			getFailedPrompt: () => chatFailedPrompt,
			setFailedPrompt: (value) => {
				chatFailedPrompt = value;
			},
			apply: (commands, expectedSnapshot, onUndo) =>
				api.applyButler(commands, expectedSnapshot, onUndo),
			request: async () => ({
				reply: 'Here is the herb bean stew proposal.',
				commands: [{ type: 'recipe.upsert', recipe: stew }]
			})
		});

		await chat.send('Propose the herb bean stew');
		await flushEffects();
		const chatTurn = chatMessages.at(-1)!;
		assert.equal(chatTurn.actions?.[0]?.status, 'pending');
		assert.equal(
			chatRecipeDrafts.some((entry) => entry.id === stew.id),
			true
		);

		await chat.applyAction(chatTurn, chatTurn.actions![0]!);
		await flushEffects();
		assert.equal(chatError, '');
		assert.equal(chatTurn.actions![0]!.status, 'applied');
		assert.equal(
			chatRecipeDrafts.some((entry) => entry.id === stew.id),
			false
		);
		assert.match(
			butlerChatMod.pairButlerHistory(chatMessages, butlerChatMod.formatButlerMessage)[1]
				?.content ?? '',
			/\[User applied:/
		);

		// Partner adds a disjoint shopping item before Undo is clicked
		api.kitchen = {
			...api.kitchen,
			shopping: [
				...api.kitchen.shopping,
				{
					id: 'partner-lemons',
					name: 'lemons',
					quantity: 3,
					unit: 'each',
					checked: false
				}
			]
		};
		await flushEffects();

		const chatToastUndo = readToastUndo();
		assert.equal(typeof chatToastUndo, 'function');
		chatToastUndo!();
		await flushEffects();

		assert.equal(
			api.kitchen.recipes.some((entry) => entry.id === stew.id),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((entry) => entry.id === 'partner-lemons'),
			true
		);
		assert.equal(chatTurn.actions![0]!.status, 'pending');
		assert.equal(
			chatRecipeDrafts.some((entry) => entry.id === stew.id),
			true
		);
		assert.doesNotMatch(
			butlerChatMod.pairButlerHistory(chatMessages, butlerChatMod.formatButlerMessage)[1]
				?.content ?? '',
			/\[User applied:/
		);

		// Switching account/household owner invalidates pending Undo across both statusStore and ButlerChat
		await chat.send('Propose the stew once more');
		await flushEffects();
		const secondTurn = chatMessages.at(-1)!;
		await chat.applyAction(secondTurn, secondTurn.actions![0]!);
		await flushEffects();
		assert.equal(secondTurn.actions![0]!.status, 'applied');
		api.user = {
			id: 'user-2',
			name: 'Blair',
			email: 'blair@example.com',
			householdId: 'house-2'
		};
		await flushEffects();
		assert.equal(readToastUndo(), null);
	} finally {
		harness.dispose();
	}
});

test('markMealCooked exposes snapshot Undo restoring meals, pantry, and shopping from planner and RecipeDetail, while blocking stale Undo after intervening edits', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';
		const now = new Date();
		const todayKey = api.dateKey(now);
		const sundayKey = api.dateKey(api.week[6]!);
		const rangeKey = workflowsMod.formatRangeScopeKey(todayKey, sundayKey);

		const chili = makeRecipe('chili', 'Weeknight Chili');
		chili.servings = 2;
		chili.ingredients = [
			{ name: 'black beans', quantity: 2, unit: 'can' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		];

		api.kitchen = workflowsMod.refreshMealPlanScope(
			{
				...dataMod.createNewUserState(),
				recipes: [chili],
				pantry: [
					{ id: 'p-beans', name: 'black beans', quantity: 1, unit: 'can', category: 'Pantry' }
				],
				meals: [
					{
						id: 'm-today',
						date: todayKey,
						slot: 'Dinner',
						recipeId: chili.id,
						servings: 2
					}
				],
				shopping: [
					{
						id: 'checked-garlic',
						name: 'garlic',
						quantity: 2,
						unit: 'clove',
						checked: true,
						sourceKey: rangeKey
					}
				]
			},
			rangeKey,
			now
		);

		const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
		const beforeMeals = clone(api.kitchen.meals);
		const beforePantry = clone(api.kitchen.pantry);
		const beforeShopping = clone(api.kitchen.shopping);
		assert.equal(
			beforeShopping.some(
				(item) => item.name === 'black beans' && !item.checked && item.quantity === 1
			),
			true
		);

		// 1. Complete scheduled meal from planner with pantry deduction + leftovers, then Undo immediately
		api.openCookDialog(api.kitchen.meals[0]!);
		api.deductPantry = true;
		api.leftoverServings = 1;
		await api.markMealCooked();

		assert.match(api.toast, /Marked cooked\. How did you like Weeknight Chili\?/);
		assert.ok(api.toastUndo, 'expected Undo callback on markMealCooked toast');
		assert.ok(api.kitchen.meals[0]?.completedAt);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-beans')?.quantity, 0);
		assert.equal(api.kitchen.shopping.length, 0);

		// Rating the recipe in RecipeDetail does not block reverting the meal completion snapshot
		api.rateRecipe(api.kitchen.recipes[0]!, 5);
		api.toastUndo();

		assert.deepEqual(api.kitchen.meals, beforeMeals);
		assert.deepEqual(api.kitchen.pantry, beforePantry);
		assert.deepEqual(api.kitchen.shopping, beforeShopping);
		assert.equal(api.kitchen.recipes[0]?.rating, 5);

		// 2. Complete unscheduled recipe from RecipeDetail and Undo restores pre-cook state
		api.openRecipeCookDialog(api.kitchen.recipes[0]!, 2);
		api.setCompleteTodaysPlan(false);
		api.deductPantry = true;
		api.leftoverServings = 1;
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 2);
		assert.ok(api.kitchen.meals.some((meal) => meal.slot === 'Unscheduled'));
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-beans')?.quantity, 0);
		assert.ok(api.toastUndo);
		api.toastUndo();
		assert.deepEqual(api.kitchen.meals, beforeMeals);
		assert.deepEqual(api.kitchen.pantry, beforePantry);
		assert.deepEqual(api.kitchen.shopping, beforeShopping);

		// 3. Stale-state guard blocks Undo when meals, pantry, or shopping change after completion
		for (const mutateKind of ['meals', 'pantry', 'shopping'] as const) {
			api.kitchen = {
				...api.kitchen,
				meals: clone(beforeMeals),
				pantry: clone(beforePantry),
				shopping: clone(beforeShopping)
			};
			api.openCookDialog(api.kitchen.meals[0]!);
			api.deductPantry = true;
			api.leftoverServings = 1;
			await api.markMealCooked();
			const completionUndo: (() => void) | null = api.toastUndo;
			assert.ok(completionUndo);

			if (mutateKind === 'meals') {
				api.kitchen.meals[0]!.leftoverServings = 0;
			} else if (mutateKind === 'pantry') {
				api.kitchen.pantry[0]!.quantity = 3;
			} else {
				api.shoppingText = 'Olive oil';
				api.addShoppingQuickItem();
			}
			const snapshotAfterInterveningEdit = {
				meals: clone(api.kitchen.meals),
				pantry: clone(api.kitchen.pantry),
				shopping: clone(api.kitchen.shopping)
			};
			completionUndo();
			assert.equal(
				api.toast,
				'Your kitchen changed again. Review the current values before editing.'
			);
			assert.deepEqual(api.kitchen.meals, snapshotAfterInterveningEdit.meals);
			assert.deepEqual(api.kitchen.pantry, snapshotAfterInterveningEdit.pantry);
			assert.deepEqual(api.kitchen.shopping, snapshotAfterInterveningEdit.shopping);
		}
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('reopenCookedMeal and Cooked history Remove keep pantry stock intact, update Shop this week, and guard Undo with meal snapshots', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';
		const now = new Date();
		const todayKey = api.dateKey(now);

		const savedRecipe = makeRecipe('saved-stew', 'Lentil Stew');
		savedRecipe.saved = true;
		savedRecipe.servings = 2;
		savedRecipe.ingredients = [{ name: 'lentils', quantity: 200, unit: 'g' }];

		const unsavedRecipe = makeRecipe('unsaved-noodles', 'Sesame Noodles');
		unsavedRecipe.saved = false;
		unsavedRecipe.servings = 2;
		unsavedRecipe.ingredients = [{ name: 'sesame oil', quantity: 2, unit: 'tbsp' }];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [savedRecipe, unsavedRecipe],
			pantry: [
				{ id: 'p-lentils', name: 'lentils', quantity: 50, unit: 'g', category: 'Grains' },
				{ id: 'p-sesame', name: 'sesame oil', quantity: 2, unit: 'tbsp', category: 'Pantry' }
			],
			meals: [
				{
					id: 'm-scheduled',
					date: todayKey,
					slot: 'Dinner',
					recipeId: savedRecipe.id,
					servings: 2
				}
			],
			shopping: []
		};

		// Mark scheduled meal cooked with pantry deduction + leftovers, plus log an unscheduled unsaved recipe
		api.openCookDialog(api.kitchen.meals[0]!);
		api.deductPantry = true;
		api.leftoverServings = 1;
		await api.markMealCooked();

		api.openRecipeCookDialog(unsavedRecipe, 2);
		api.setCompleteTodaysPlan(false);
		api.deductPantry = true;
		api.leftoverServings = 1;
		await api.markMealCooked();

		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-lentils')?.quantity, 0);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-sesame')?.quantity, 0);

		// SSR check: scheduled meal renders Reopen + Remove in Cooked history and Reopen on calendar card; Unscheduled renders Remove without Reopen
		const ssrSnapshot = JSON.parse(JSON.stringify(api.kitchen)) as AppState;
		const { html: cookedSsr } = renderPlannerHtml((ssrApi) => {
			ssrApi.page = 'planner';
			ssrApi.kitchen = ssrSnapshot;
		});
		assert.match(cookedSsr, /class="text-button calendar-reopen[^"]*"[^>]*>Reopen<\/button>/);
		assert.equal((cookedSsr.match(/class="text-button history-reopen[\s"]/g) ?? []).length, 1);
		assert.equal((cookedSsr.match(/class="text-button history-remove[\s"]/g) ?? []).length, 2);

		// While m-scheduled is completed, Shop this week finds no planned meals
		api.page = 'planner';
		api.shopPlannerDefault(now);
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, 'Plan a meal first to build your weekly shopping list.');

		// Reopening m-scheduled clears completedAt/leftoverServings/pantryDeductions, restores pantry to 50 g, and enables Shop this week
		const cookedScheduled = api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')!;
		api.reopenCookedMeal(cookedScheduled);
		assert.equal(api.toast, 'Meal reopened.');
		const reopenUndo: (() => void) | null = api.toastUndo;
		assert.ok(reopenUndo);

		const reopened = api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')!;
		assert.equal(reopened.completedAt, undefined);
		assert.equal(reopened.leftoverServings, undefined);
		assert.equal(reopened.pantryDeductions, undefined);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-lentils')?.quantity, 50);

		// Undo on Meal reopened restores completedAt, leftoverServings, and re-deducts pantryDeductions back to 0 g
		reopenUndo();
		const undoneReopen = api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')!;
		assert.equal(undoneReopen.completedAt, cookedScheduled.completedAt);
		assert.equal(undoneReopen.leftoverServings, 1);
		assert.deepEqual(undoneReopen.pantryDeductions, cookedScheduled.pantryDeductions);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-lentils')?.quantity, 0);

		// Reopen again (restores 50 g lentils), build Shop this week (adds 200 - 50 = 150 g lentils), then cook & reopen once more and mutate the meal while the toast is active to verify mealMatchesSnapshot blocks stale Undo
		api.reopenCookedMeal(undoneReopen);
		api.shopPlannerDefault(now);
		assert.equal(api.page, 'shopping');
		assert.equal(api.kitchen.shopping.find((item) => item.name === 'lentils')?.quantity, 150);

		api.page = 'planner';
		api.openCookDialog(api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')!);
		api.deductPantry = false;
		api.leftoverServings = 0;
		await api.markMealCooked();

		api.reopenCookedMeal(api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')!);
		assert.equal(api.toast, 'Meal reopened.');
		const staleReopenUndo: (() => void) | null = api.toastUndo;
		assert.ok(staleReopenUndo);
		api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')!.servings = 4;
		staleReopenUndo();
		assert.equal(api.toast, 'Meal plan changed again. Review the current schedule before editing.');
		assert.equal(
			api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')?.completedAt,
			undefined
		);
		assert.equal(api.kitchen.meals.find((meal) => meal.id === 'm-scheduled')?.servings, 4);

		// Removing Unscheduled cooked log keeps unsaved recipe & pantry intact and restores completedAt/leftoverServings/pantryDeductions on Undo
		const unscheduledMeal = api.kitchen.meals.find((meal) => meal.slot === 'Unscheduled')!;
		assert.ok(unscheduledMeal);
		api.reopenCookedMeal(unscheduledMeal); // no-op on Unscheduled
		assert.ok(api.kitchen.meals.find((meal) => meal.id === unscheduledMeal.id)?.completedAt);

		api.removePlannedMeal(unscheduledMeal);
		assert.equal(api.toast, 'Cooked meal removed.');
		assert.equal(
			api.kitchen.meals.some((meal) => meal.id === unscheduledMeal.id),
			false
		);
		assert.equal(
			api.kitchen.recipes.some((recipe) => recipe.id === unsavedRecipe.id && !recipe.saved),
			true
		);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-sesame')?.quantity, 0);

		assert.ok(api.toastUndo);
		api.toastUndo();
		const restoredUnscheduled = api.kitchen.meals.find((meal) => meal.id === unscheduledMeal.id)!;
		assert.deepEqual(restoredUnscheduled, unscheduledMeal);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'p-sesame')?.quantity, 0);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('usablePantryIndex and visiblePantry refresh across local midnight rollover when calendarDayTick advances', () => {
	let fakeNowMs = new Date(2026, 10, 24, 23, 59, 30).getTime();
	class ControllableDate extends Date {
		constructor(...args: unknown[]) {
			if (args.length === 0) {
				super(fakeNowMs);
			} else {
				// @ts-expect-error forwarding variable constructor arguments
				super(...args);
			}
		}
		static override now(): number {
			return fakeNowMs;
		}
	}

	const { api, dispose } = createReactivePlanner({ customDate: ControllableDate });
	try {
		const spinachRecipe = makeRecipe('spinach-bowl', 'Spinach bowl');
		spinachRecipe.ingredients = [{ name: 'baby spinach', quantity: 2, unit: 'cups' }];
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [spinachRecipe],
			pantry: [
				{
					id: 'lot-tonight',
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					category: 'Produce',
					expires: '2026-11-24'
				}
			]
		};
		api.pantryFilter = 'soon';
		svelte.flushSync();

		assert.equal(domainMod.matchRecipePantry(spinachRecipe, api.usablePantryIndex).matchedCount, 1);
		assert.equal(api.visiblePantry.length, 1);

		// Advance clock past local midnight into 2026-11-25 and trigger calendarDayTick rollover.
		fakeNowMs = new Date(2026, 10, 25, 0, 0, 5).getTime();
		api.advanceCalendarDay();
		svelte.flushSync();

		assert.equal(domainMod.matchRecipePantry(spinachRecipe, api.usablePantryIndex).matchedCount, 0);
		assert.equal(api.visiblePantry.length, 0);
	} finally {
		dispose();
	}
});

test('browse helpers consolidate bookmark recency, detail badge toggles, cross-view handoffs, contextual facets, generate resets, and polite announcements', async () => {
	let activeChipEl: HTMLElement | null = null;
	let activeBarEl: HTMLElement | null = null;
	let recipeToolbarEl: HTMLElement | null = null;
	let searchInputEl: HTMLElement | null = null;
	let focusedTarget: string | null = null;
	const scrolledTargets: Array<{ id: string; options: unknown }> = [];

	const makeFocusable = (name: string, facetChip?: string): HTMLElement =>
		({
			id: name,
			dataset: facetChip ? { facetChip } : {},
			isConnected: true,
			disabled: false,
			hasAttribute: () => false,
			closest: () => null,
			scrollIntoView: (options?: unknown) => {
				scrolledTargets.push({ id: name, options });
			},
			focus: () => {
				focusedTarget = name;
			}
		}) as unknown as HTMLElement;

	searchInputEl = makeFocusable('search-input');
	recipeToolbarEl = makeFocusable('recipe-toolbar');

	const generatedRecipe = {
		...makeRecipe('gen-new', 'Generated Herb Pasta'),
		cuisine: 'Italian',
		tags: ['pasta', 'quick'],
		saved: false
	};

	const harness = createReactivePlanner({
		querySelector: (selector: string) => {
			if (selector === '.active-recipe-filters') return activeBarEl;
			if (selector === '.recipe-toolbar') return recipeToolbarEl;
			if (selector === '.active-filter-chip') return activeChipEl;
			if (selector === '.search-box input') return searchInputEl;
			return null;
		},
		fetch: async (input) => {
			const url = String(input);
			if (url === '/api/ai' || url.endsWith('/api/ai')) {
				return Response.json({ recipes: [generatedRecipe] });
			}
			if (url.startsWith('/api/models')) {
				return Response.json({ providers: [] });
			}
			return Response.json({ ok: true });
		}
	});

	try {
		const { api } = harness;
		await new Promise((resolve) => setImmediate(resolve));
		const rOld = {
			...makeRecipe('r-old', 'Zucchini Soup'),
			cuisine: 'Mediterranean',
			tags: ['vegetarian', 'quick'],
			time: 20,
			saved: true,
			sampleSaved: true
		};
		const rMid = {
			...makeRecipe('r-mid', 'Chickpea Stew'),
			cuisine: 'Mediterranean',
			tags: ['vegetarian', 'stew'],
			time: 50,
			saved: false,
			sampleSaved: false
		};
		const rConflict = {
			...makeRecipe('r-conflict', 'Shrimp Orzo'),
			cuisine: 'Mediterranean',
			tags: ['vegetarian', 'seafood'],
			time: 18,
			ingredients: [{ name: 'shrimp', quantity: 200, unit: 'g' }],
			saved: true
		};

		api.kitchen = {
			...dataMod.createNewUserState(),
			preferences: {
				...dataMod.createNewUserState().preferences,
				allergies: 'shellfish'
			},
			recipes: [rOld, rMid, rConflict]
		};
		api.page = 'saved';
		api.setViewSort('saved', 'recent');
		svelteClient.flush();

		// 1. Bookmarking moves newly saved recipe to index 0 (first under Recently added) and drops sampleSaved; unbookmarking updates in place
		api.saveRecipe(rMid);
		svelteClient.flush();
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['r-mid', 'r-old', 'r-conflict']
		);
		assert.equal('sampleSaved' in api.kitchen.recipes[0]!, false);
		assert.deepEqual(
			api.recipes.map((r) => r.id),
			['r-mid', 'r-old', 'r-conflict']
		);

		api.saveRecipe(rConflict);
		svelteClient.flush();
		assert.deepEqual(
			api.kitchen.recipes.map((r) => r.id),
			['r-mid', 'r-old', 'r-conflict']
		);
		assert.equal(api.kitchen.recipes[2]?.saved, false);

		// 2. Contextual facet counts reflect active query, filter, and hideConflictingRecipes, and 2+ filters set fallback placeholder
		api.page = 'discover';
		api.filter = 'Quick & easy';
		api.hideConflictingRecipes = true;
		api.announceRecipeFilter(false);
		svelteClient.flush();
		assert.equal(api.statusAnnouncement, '1 recipe shown.');
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'cuisine:mediterranean')?.detail,
			'Cuisine · 1 recipe'
		);
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'tag:stew'),
			undefined
		);
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'tag:seafood'),
			undefined
		);

		api.selectedCuisine = 'Mediterranean';
		api.selectedTags = ['vegetarian'];
		svelteClient.flush();
		assert.equal(api.facetPickerValue, '');
		assert.equal(api.facetPickerFallback, '2 filters active');

		// Removing active cuisine chip announces updated result count politely
		api.clearCuisineFilter();
		svelteClient.flush();
		assert.equal(api.selectedCuisine, '');
		assert.equal(api.statusAnnouncement, '1 recipe shown.');

		// Contextual facet scoping across From my pantry, query, active cuisine, and Saved Hide conflicts
		const rAsianVegan = {
			...makeRecipe('r-asian-vegan', 'Sesame Ginger Noodles'),
			cuisine: 'Asian-inspired',
			tags: ['vegetarian', 'vegan', 'quick'],
			time: 18,
			ingredients: [{ name: 'chickpeas', quantity: 1, unit: 'cup' }],
			saved: true
		};
		rOld.ingredients = [{ name: 'chickpeas', quantity: 1, unit: 'cup' }];
		rMid.ingredients = [{ name: 'lentils', quantity: 2, unit: 'cup' }];
		const savedMid = api.kitchen.recipes[0]!;
		api.kitchen.pantry = [
			{ id: 'p-chickpeas', name: 'chickpeas', quantity: 4, unit: 'cup', category: 'Pantry' }
		];
		api.kitchen.recipes = [
			{ ...savedMid, ingredients: [{ name: 'lentils', quantity: 2, unit: 'cup' }] },
			rOld,
			rAsianVegan,
			rConflict
		];
		api.filter = 'From my pantry';
		api.query = '';
		api.selectedTags = ['vegetarian'];
		api.selectedCuisine = 'Asian-inspired';
		svelteClient.flush();

		// Alternate cuisine 'Mediterranean' still matches stocked pantry + 'vegetarian' tag so users can switch cuisines
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'cuisine:asian-inspired')?.detail,
			'Cuisine · 1 recipe'
		);
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'cuisine:mediterranean')?.detail,
			'Cuisine · 1 recipe'
		);
		// Tag counts narrow conjunctively to Asian-inspired + vegetarian ('vegan' has 1, 'stew' has 0 and is omitted)
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'tag:vegan')?.detail,
			'Tag · 1 recipe'
		);
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'tag:stew'),
			undefined
		);

		// Search query scopes facet counts too
		api.selectedCuisine = '';
		api.selectedTags = [];
		api.query = 'Ginger';
		svelteClient.flush();
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'cuisine:asian-inspired')?.detail,
			'Cuisine · 1 recipe'
		);
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'cuisine:mediterranean'),
			undefined
		);
		api.query = '';
		api.filter = 'Quick & easy';
		api.selectedTags = ['vegetarian'];
		svelteClient.flush();

		// Saved view supports Hide conflicts parity and announces updated counts
		api.kitchen.recipes = [savedMid, rOld, { ...rConflict, saved: true }];
		api.page = 'saved';
		api.filter = 'For you';
		api.selectedTags = [];
		api.selectedCuisine = '';
		api.hideConflictingRecipes = false;
		svelteClient.flush();
		assert.deepEqual(
			api.recipes.map((r) => r.id),
			['r-mid', 'r-old', 'r-conflict']
		);
		assert.equal(api.activeRecipeFilters, false);

		api.hideConflictingRecipes = true;
		api.announceRecipeFilter(false);
		svelteClient.flush();
		assert.deepEqual(
			api.recipes.map((r) => r.id),
			['r-mid', 'r-old']
		);
		assert.equal(api.activeRecipeFilters, true);
		assert.equal(api.statusAnnouncement, '2 saved recipes shown.');
		assert.equal(
			api.facetPickerOptions.find((o) => o.id === 'tag:seafood'),
			undefined
		);

		// Restore Discover setup for RecipeDetail badge toggle, scroll, and chip focus tests
		api.kitchen.recipes = [savedMid, rOld, { ...rConflict, saved: false }];
		api.page = 'discover';
		api.filter = 'Quick & easy';
		api.hideConflictingRecipes = true;
		api.selectedTags = ['vegetarian'];
		svelteClient.flush();

		// 3. RecipeDetail badge clicks toggle active filters off and restore focus via fallbackFocus when opener unmounts
		api.selectedCuisine = 'Mediterranean';
		api.selectedId = 'r-old';
		svelteClient.flush();
		api.applyCuisineBadge('Mediterranean', true);
		svelteClient.flush();
		assert.equal(api.selectedId, null);
		assert.equal(api.selectedCuisine, '');

		scrolledTargets.length = 0;
		activeBarEl = null;
		api.selectedId = 'r-old';
		svelteClient.flush();
		api.applyTagBadge('vegetarian', true);
		svelteClient.flush();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.selectedId, null);
		assert.deepEqual([...api.selectedTags], []);
		assert.equal(scrolledTargets.at(-1)?.id, 'recipe-toolbar');

		// Activating a badge from a lower card on Saved preserves 'saved', scrolls .active-recipe-filters into view, and targets the new chip
		const medChip = makeFocusable('chip-mediterranean', 'cuisine:mediterranean');
		const quickChip = makeFocusable('chip-quick', 'tag:quick');
		activeBarEl = {
			...makeFocusable('active-recipe-filters'),
			querySelectorAll: () => [medChip, quickChip]
		} as unknown as HTMLElement;
		activeChipEl = medChip;
		scrolledTargets.length = 0;

		api.page = 'saved';
		api.filter = 'For you';
		api.hideConflictingRecipes = false;
		api.selectedCuisine = 'Mediterranean';
		api.selectedTags = [];
		api.openRecipeDetail('r-old');
		svelteClient.flush();
		api.applyTagBadge('quick', true);
		svelteClient.flush();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.page, 'saved');
		assert.equal(api.selectedId, null);
		assert.deepEqual([...api.selectedTags], ['quick']);
		assert.equal(scrolledTargets.at(-1)?.id, 'active-recipe-filters');
		assert.deepEqual(JSON.parse(JSON.stringify(scrolledTargets.at(-1)?.options)), {
			behavior: 'instant',
			block: 'nearest'
		});
		assert.equal(api.resolveRecipeDetailFallbackFocus(), quickChip);
		activeBarEl = null;
		api.page = 'discover';
		api.filter = 'Quick & easy';
		api.hideConflictingRecipes = true;
		api.selectedCuisine = '';
		api.selectedTags = [];
		svelteClient.flush();

		// Fallback focus prioritizes .active-filter-chip when chips remain, otherwise .search-box input
		activeChipEl = makeFocusable('active-chip');
		assert.equal(api.resolveRecipeDetailFallbackFocus(), activeChipEl);
		activeChipEl = null;
		assert.equal(api.resolveRecipeDetailFallbackFocus(), searchInputEl);

		const { focusTrap } = await import('../src/lib/focus.ts');
		const unmountedOpener = {
			...makeFocusable('unmounted-opener'),
			isConnected: false
		} as unknown as HTMLElement;
		const dialogNode = {
			isConnected: true,
			querySelector: () => null,
			querySelectorAll: () => [],
			contains: () => false,
			closest: () => null,
			hasAttribute: () => false,
			removeAttribute: () => {},
			focus: () => {},
			addEventListener: () => {},
			removeEventListener: () => {}
		} as unknown as HTMLElement;

		const prevDocument = (globalThis as { document?: unknown }).document;
		const stubDocument = {
			body: { style: { overflow: '' } },
			documentElement: {},
			activeElement: null as unknown
		};
		(globalThis as { document?: unknown }).document = stubDocument;
		try {
			activeChipEl = makeFocusable('active-chip');
			focusedTarget = null;
			const trapWithChip = focusTrap(dialogNode, {
				returnFocus: unmountedOpener,
				fallbackFocus: api.resolveRecipeDetailFallbackFocus
			});
			await Promise.resolve();
			trapWithChip.destroy();
			await Promise.resolve();
			assert.equal(focusedTarget, 'active-chip');

			activeChipEl = null;
			focusedTarget = null;
			const trapWithoutChip = focusTrap(dialogNode, {
				returnFocus: unmountedOpener,
				fallbackFocus: api.resolveRecipeDetailFallbackFocus
			});
			await Promise.resolve();
			trapWithoutChip.destroy();
			await Promise.resolve();
			assert.equal(focusedTarget, 'search-input');
		} finally {
			if (prevDocument === undefined) {
				delete (globalThis as { document?: unknown }).document;
			} else {
				(globalThis as { document?: unknown }).document = prevDocument;
			}
		}

		// 4. Cross-view badge handoff from Meal planner records horizontal scroll, clears stale query, filter, hideConflictingRecipes, and priorityPantryIds
		const plannerDates = api.week.map((day) => api.dateKey(day));
		const plannerGrid = createMockMobileCalendarGrid(plannerDates, 0);
		api.setCalendarGridForTest(plannerGrid);
		api.page = 'planner';
		svelteClient.flush();
		await new Promise<void>((resolve) => setImmediate(resolve));
		plannerGrid.scrollLeft = 1392;
		api.query = 'stale-search-term';
		api.filter = 'High protein';
		api.hideConflictingRecipes = true;
		api.priorityPantryIds = ['some-pantry-id'];
		api.selectedId = 'r-mid';
		svelteClient.flush();

		api.applyTagBadge('stew', true);
		svelteClient.flush();
		assert.equal(api.getPlannerScrollMapForTest().get(0), 1392);
		assert.equal(api.page, 'discover');
		assert.equal(api.query, '');
		assert.equal(api.filter, 'For you');
		assert.equal(api.hideConflictingRecipes, false);
		assert.deepEqual([...api.priorityPantryIds], []);
		assert.deepEqual([...api.selectedTags], ['stew']);
		assert.deepEqual(
			api.recipes.map((r) => r.id),
			['r-mid']
		);

		// 4b. Recipe collection (page === 'saved') demotes Vegan conflicts in Title (A-Z) and filters + announces on Hide conflicts
		api.resetRecipeFilters();
		const starterChicken = {
			...structuredClone(dataMod.seedRecipes.find((r) => r.id === 'lemon-herb-chicken')!),
			saved: true
		};
		const starterTofu = {
			...structuredClone(dataMod.seedRecipes.find((r) => r.id === 'maple-chili-tofu')!),
			saved: true
		};
		api.kitchen.preferences.diet = 'vegan';
		api.kitchen.preferences.allergies = '';
		api.kitchen.recipes = [starterChicken, starterTofu];
		api.page = 'saved';
		api.setViewSort('saved', 'title');
		svelteClient.flush();
		assert.deepEqual(
			api.recipes.map((r) => r.title),
			['Maple-chili tofu & crunchy broccoli', 'Lemon-herb chicken & crispy potatoes']
		);
		api.hideConflictingRecipes = true;
		api.announceRecipeFilter(false);
		svelteClient.flush();
		assert.equal(api.activeRecipeFilters, true);
		assert.deepEqual(
			api.recipes.map((r) => r.title),
			['Maple-chili tofu & crunchy broccoli']
		);
		assert.equal(api.statusAnnouncement, '1 saved recipe shown.');
		api.hideConflictingRecipes = false;
		api.kitchen.preferences.diet = 'none';
		api.kitchen.preferences.allergies = 'shellfish';
		api.kitchen.recipes = [{ ...rMid, saved: true }, rOld, { ...rConflict, saved: false }];
		svelteClient.flush();

		// 5. Generate stages a review batch and clears stale browse filters without saving it early.
		api.user = {
			id: 'user-browse-gen',
			householdId: 'home-browse-gen',
			name: 'Ada Lovelace',
			email: 'ada@example.test'
		};
		svelteClient.flush();
		api.ready = true;
		api.kitchenLoaded = true;
		api.guestPersistenceReady = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.apiKey = 'sk-test-key';
		api.page = 'saved';
		api.modal = 'generate';
		api.query = 'leftover-query';
		api.filter = 'Quick & easy';
		api.hideConflictingRecipes = true;
		api.showHiddenRecipes = true;
		api.selectedCuisine = 'Mediterranean';
		api.selectedTags = ['stew'];
		api.priorityPantryIds = ['p-1'];
		api.prompt = 'Quick pasta dinner';
		svelteClient.flush();

		await api.generate();
		svelteClient.flush();
		assert.equal(api.toast, 'Recipes generated.');
		assert.equal(api.error, '');
		assert.equal(api.modal, 'generate');
		assert.equal(api.page, 'saved');
		assert.equal(api.query, 'leftover-query');
		assert.equal(api.filter, 'Quick & easy');
		assert.equal(api.hideConflictingRecipes, true);
		assert.equal(api.showHiddenRecipes, true);
		assert.equal(api.selectedCuisine, 'Mediterranean');
		assert.deepEqual([...api.selectedTags], ['stew']);
		assert.deepEqual([...api.priorityPantryIds], ['p-1']);
		assert.deepEqual(
			api.kitchen.recipes.map((recipe) => recipe.id),
			['r-mid', 'r-old', 'r-conflict']
		);

		api.saveGeneratedBatch();
		svelteClient.flush();
		assert.equal(api.modal, '');
		assert.equal(api.query, '');
		assert.equal(api.filter, 'For you');
		assert.equal(api.hideConflictingRecipes, false);
		assert.equal(api.showHiddenRecipes, false);
		assert.equal(api.selectedCuisine, '');
		assert.deepEqual([...api.selectedTags], []);
		assert.deepEqual([...api.priorityPantryIds], []);
	} finally {
		harness.dispose();
	}
});

test('src/lib/planner.ts pure validation, visibility, and snapshot-undo helpers enforce planner invariants', () => {
	const todayKey = '2026-12-05';
	assert.equal(plannerMod.isPastPlannerDate('2026-12-04', todayKey), true);
	assert.equal(plannerMod.isPastPlannerDate('2026-12-05', todayKey), false);
	assert.equal(plannerMod.isPastPlannerDate('2026-12-06', todayKey), false);
	assert.equal(plannerMod.isPastPlannerDate('', todayKey), false);

	assert.equal(plannerMod.hasPlannerMealCapacity(0), true);
	assert.equal(plannerMod.hasPlannerMealCapacity(999), true);
	assert.equal(plannerMod.hasPlannerMealCapacity(1_000), false);
	assert.equal(plannerMod.hasPlannerMealCapacity(5, 5), false);

	assert.equal(
		plannerMod.validatePlannerSlotPick({ date: '', todayKey, mealCount: 0 }),
		'Choose a date for this meal.'
	);
	assert.equal(
		plannerMod.validatePlannerSlotPick({ date: '2026-12-04', todayKey, mealCount: 0 }),
		'Choose today or a later date for this meal.'
	);
	assert.equal(
		plannerMod.validatePlannerSlotPick({ date: '2026-12-05', todayKey, mealCount: 1_000 }),
		plannerMod.MEAL_STORAGE_LIMIT_MESSAGE
	);
	assert.equal(
		plannerMod.validatePlannerSlotPick({ date: '2026-12-05', todayKey, mealCount: 999 }),
		''
	);

	const rVisible = makeRecipe('vis-1', 'Visible Bowl');
	const rHiddenAssigned = { ...makeRecipe('hid-1', 'Archived Stew'), hidden: true };
	const rHiddenOther = { ...makeRecipe('hid-2', 'Archived Tart'), hidden: true };
	assert.deepEqual(
		plannerMod.visiblePlannerRecipes([rVisible, rHiddenAssigned, rHiddenOther]).map((r) => r.id),
		['vis-1']
	);
	assert.deepEqual(
		plannerMod
			.visiblePlannerRecipes([rVisible, rHiddenAssigned, rHiddenOther], 'hid-1')
			.map((r) => r.id),
		['vis-1', 'hid-1']
	);

	assert.equal(plannerMod.resolveCookMaxServings(6, 2), 6);
	assert.equal(plannerMod.resolveCookMaxServings(0, 4), 4);
	assert.equal(plannerMod.resolveCookMaxServings(null, undefined), recipeDraftMod.MAX_SERVINGS);

	assert.equal(
		plannerMod.validateCookCompletionForm({ cookingServings: 4, leftoverServings: 2 }),
		true
	);
	assert.equal(
		plannerMod.validateCookCompletionForm({ cookingServings: 0, leftoverServings: 0 }),
		false
	);
	assert.equal(
		plannerMod.validateCookCompletionForm({ cookingServings: 10_001, leftoverServings: 0 }),
		false
	);
	assert.equal(
		plannerMod.validateCookCompletionForm({ cookingServings: 4, leftoverServings: 5 }),
		false
	);
	assert.equal(
		plannerMod.validateCookCompletionForm({
			cookingServings: 4,
			leftoverServings: 1,
			plannedTargetError: 'Target was moved.'
		}),
		false
	);

	// undoScheduledMeal & undoEditedMeal
	const soup = makeRecipe('r-soup', 'Tomato Soup');
	soup.ingredients = [{ name: 'tomato', quantity: 2, unit: 'each' }];
	const stew = makeRecipe('r-stew', 'Lentil Stew');
	const scheduled: Meal = {
		id: 'm-sched',
		date: '2026-12-07',
		slot: 'Dinner',
		recipeId: soup.id,
		servings: 4
	};
	const afterSchedule = workflowsMod.upsertMeal(
		{ ...dataMod.createNewUserState(), recipes: [soup, stew], meals: [] },
		scheduled
	);
	const savedScheduled = afterSchedule.meals[0]!;
	assert.equal(plannerMod.undoScheduledMeal(afterSchedule, null), null);
	assert.equal(
		plannerMod.undoScheduledMeal(
			{
				...afterSchedule,
				meals: [{ ...savedScheduled, servings: 6 }]
			},
			savedScheduled
		),
		null
	);
	const undoneSchedule = plannerMod.undoScheduledMeal(afterSchedule, savedScheduled);
	assert.ok(undoneSchedule);
	assert.equal(undoneSchedule.meals.length, 0);
	assert.equal(undoneSchedule.shopping.length, 0);

	const sampleMeal: Meal = { ...savedScheduled, sample: true };
	const beforeEdit: AppState = {
		...dataMod.createNewUserState(),
		recipes: [soup, stew],
		meals: [sampleMeal]
	};
	const afterEdit = workflowsMod.upsertMeal(beforeEdit, {
		...sampleMeal,
		recipeId: stew.id,
		servings: 2
	});
	const editedSnapshot = afterEdit.meals[0]!;
	const undoneEdit = plannerMod.undoEditedMeal(afterEdit, sampleMeal, editedSnapshot);
	assert.ok(undoneEdit);
	assert.equal(undoneEdit.meals[0]?.recipeId, soup.id);
	assert.equal(undoneEdit.meals[0]?.servings, 4);
	assert.equal(undoneEdit.meals[0]?.sample, true);
	assert.equal(
		plannerMod.undoEditedMeal({ ...afterEdit, recipes: [stew] }, sampleMeal, editedSnapshot),
		null
	);

	// captureCookUndoSnapshot & undoCookCompletion
	const preCookState: AppState = {
		...dataMod.createNewUserState(),
		recipes: [soup],
		pantry: [{ id: 'p-tom', name: 'tomato', quantity: 6, unit: 'each', category: 'Produce' }],
		meals: [{ id: 'm-cook', date: '2026-12-05', slot: 'Lunch', recipeId: soup.id, servings: 4 }],
		shopping: [
			{
				id: 's-tom',
				name: 'tomato',
				quantity: 4,
				unit: 'each',
				checked: true,
				sourceKey: 'week:2026-11-30'
			}
		]
	};
	const postCookState = workflowsMod.completeMeal(preCookState, 'm-cook', {
		deductPantry: true,
		leftoverServings: 1
	});
	const cookSnap = plannerMod.captureCookUndoSnapshot(preCookState, postCookState, 'm-cook');
	assert.ok(cookSnap);
	assert.equal(
		plannerMod.undoCookCompletion(
			{
				...postCookState,
				pantry: [{ ...postCookState.pantry[0]!, quantity: 99 }]
			},
			cookSnap
		),
		null
	);
	const restoredCook = plannerMod.undoCookCompletion(postCookState, cookSnap);
	assert.ok(restoredCook);
	assert.equal(restoredCook.meals[0]?.completedAt, undefined);
	assert.equal(restoredCook.pantry[0]?.quantity, 6);
	assert.equal(restoredCook.shopping.length, 1);
});

test('past-day .add-meal triggers render disabled and choosePickedRecipe enforces minPlannerMealDate, MAX_MEALS, and mealMatchesSnapshot undo', () => {
	const fixedMidWeek = new Date('2026-11-18T12:00:00');
	class MidWeekDate extends Date {
		constructor(...args: unknown[]) {
			if (args.length === 0) {
				super(fixedMidWeek.getTime());
			} else {
				super(...(args as [string | number | Date]));
			}
		}
		static override now() {
			return fixedMidWeek.getTime();
		}
	}

	const { html } = renderPlannerHtml(() => {}, MidWeekDate);
	// Monday Nov 16 and Tuesday Nov 17 precede Wednesday Nov 18 (todayKey) and have disabled .add-meal buttons.
	assert.match(
		html,
		/<button class="add-meal" disabled="" aria-label="Plan Breakfast for Mon Nov 16 2026">/
	);
	assert.match(
		html,
		/<button class="add-meal" disabled="" aria-label="Plan Dinner for Tue Nov 17 2026">/
	);
	// Today (Wed Nov 18) and future days (Sun Nov 22) remain enabled.
	assert.match(html, /<button class="add-meal" aria-label="Plan Breakfast for Wed Nov 18 2026">/);
	assert.match(html, /<button class="add-meal" aria-label="Plan Dinner for Sun Nov 22 2026">/);

	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-slot-guard', 'Crispy Tofu');
		const todayKey = api.dateKey(new Date());
		const yesterdayDate = new Date();
		yesterdayDate.setDate(yesterdayDate.getDate() - 1);
		const yesterdayKey = api.dateKey(yesterdayDate);
		const tomorrowDate = new Date();
		tomorrowDate.setDate(tomorrowDate.getDate() + 1);
		const tomorrowKey = api.dateKey(tomorrowDate);

		api.kitchen = { ...dataMod.createNewUserState(), recipes: [recipe], meals: [] };

		// 1. Direct slot pick on a past date is blocked before upsertMeal.
		api.openRecipePicker({ date: yesterdayKey, slot: 'Dinner' });
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'pickRecipe');
		assert.equal(api.toast, 'Choose today or a later date for this meal.');

		// 2. Direct slot pick at MAX_MEALS (1,000) is blocked before guest-storage / sync runs.
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: Array.from({ length: workflowsMod.MAX_MEALS }, (_, i) => ({
				id: `cap-${i}`,
				date: todayKey,
				slot: 'Dinner',
				recipeId: recipe.id,
				servings: 2,
				completedAt: '2026-11-01T18:00:00.000Z'
			}))
		};
		api.openRecipePicker({ date: tomorrowKey, slot: 'Lunch' });
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, workflowsMod.MAX_MEALS);
		assert.equal(api.modal, 'pickRecipe');
		assert.equal(api.toast, plannerMod.MEAL_STORAGE_LIMIT_MESSAGE);

		// 3. Slot-pick Undo checks mealMatchesSnapshot and leaves edited or completed meals untouched.
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [recipe], meals: [] };
		api.openRecipePicker({ date: tomorrowKey, slot: 'Dinner' });
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(typeof api.toastUndo, 'function');

		// Mutate servings afterward -> Undo refuses to delete the edited meal.
		api.kitchen.meals = [{ ...api.kitchen.meals[0]!, servings: 8 }];
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.servings, 8);
		assert.equal(api.toast, plannerMod.MEAL_PLAN_CHANGED_MESSAGE);

		// Schedule another slot pick, mark it cooked, then trigger the saved slot-pick Undo -> meal stays cooked.
		api.openRecipePicker({ date: tomorrowKey, slot: 'Breakfast' });
		api.choosePickedRecipe(recipe);
		assert.equal(api.kitchen.meals.length, 2);
		const scheduleUndo = api.toastUndo;
		assert.equal(typeof scheduleUndo, 'function');
		const secondMeal = api.kitchen.meals[1]!;
		api.kitchen = workflowsMod.completeMeal(api.kitchen, secondMeal.id, {
			deductPantry: false,
			leftoverServings: 0
		});
		scheduleUndo?.();
		assert.equal(api.kitchen.meals.length, 2);
		assert.ok(api.kitchen.meals.find((m) => m.id === secondMeal.id)?.completedAt);
		assert.equal(api.toast, plannerMod.MEAL_PLAN_CHANGED_MESSAGE);
	} finally {
		harness.dispose();
	}
});

test('rankedPickerRecipes and #edit-meal-recipe filter hidden recipes while editMeal and plan render conflict warnings', () => {
	const safeRecipe = makeRecipe('r-safe', 'Roasted Carrots');
	safeRecipe.ingredients = [{ name: 'carrots', quantity: 4, unit: 'each' }];
	const allergenRecipe = makeRecipe('r-peanut', 'Peanut Noodle Salad');
	allergenRecipe.ingredients = [{ name: 'peanut butter', quantity: 2, unit: 'tbsp' }];
	const hiddenAssigned = { ...makeRecipe('r-hid-assigned', 'Secret Broth'), hidden: true };
	const hiddenUnassigned = { ...makeRecipe('r-hid-other', 'Retired Casserole'), hidden: true };

	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [safeRecipe, allergenRecipe, hiddenAssigned, hiddenUnassigned],
			meals: [],
			preferences: {
				...dataMod.createNewUserState().preferences,
				allergies: 'peanuts'
			}
		};

		// rankedPickerRecipes excludes hidden recipes.
		assert.deepEqual(api.rankedPickerRecipes.map((r) => r.id).sort(), ['r-peanut', 'r-safe']);
	} finally {
		harness.dispose();
	}

	// SSR editMeal with a normal recipe excludes all hidden recipes, and renders conflict warning for allergenRecipe.
	const { html: editConflictHtml } = renderPlannerHtml(
		(planner) => {
			const todayKey = planner.dateKey(new Date());
			const plannedMeal: Meal = {
				id: 'm-edit-conflict',
				date: todayKey,
				slot: 'Dinner',
				recipeId: allergenRecipe.id,
				servings: 2
			};
			planner.kitchen = {
				...dataMod.createNewUserState(),
				recipes: [safeRecipe, allergenRecipe, hiddenAssigned, hiddenUnassigned],
				meals: [plannedMeal],
				preferences: {
					...dataMod.createNewUserState().preferences,
					allergies: 'peanuts'
				}
			};
			planner.editPlannedMeal(plannedMeal);
		},
		undefined,
		{ withFormField: true }
	);
	assert.match(editConflictHtml, /<select[^>]*id="edit-meal-recipe"/);
	assert.match(editConflictHtml, />Roasted Carrots<\/option>/);
	assert.match(editConflictHtml, />Peanut Noodle Salad<\/option>/);
	assert.equal(editConflictHtml.includes('Secret Broth'), false);
	assert.equal(editConflictHtml.includes('Retired Casserole'), false);
	assert.match(editConflictHtml, /class="picker-conflict-warning[^"]*"/);
	assert.match(editConflictHtml, /Allergen alert/);
	assert.match(editConflictHtml, /Contains avoided peanut · Check labels/);

	// SSR editMeal when the meal is already assigned to a hidden recipe retains ONLY that assigned hidden recipe.
	const { html: editHiddenAssignedHtml } = renderPlannerHtml(
		(planner) => {
			const todayKey = planner.dateKey(new Date());
			const plannedHidden: Meal = {
				id: 'm-edit-hidden',
				date: todayKey,
				slot: 'Lunch',
				recipeId: hiddenAssigned.id,
				servings: 2
			};
			planner.kitchen = {
				...dataMod.createNewUserState(),
				recipes: [safeRecipe, allergenRecipe, hiddenAssigned, hiddenUnassigned],
				meals: [plannedHidden]
			};
			planner.editPlannedMeal(plannedHidden);
		},
		undefined,
		{ withFormField: true }
	);
	assert.match(editHiddenAssignedHtml, />Secret Broth<\/option>/);
	assert.equal(editHiddenAssignedHtml.includes('Retired Casserole'), false);

	// SSR plan modal renders evaluateRecipeConflicts warning when scheduling a conflicting recipe.
	const { html: planConflictHtml } = renderPlannerHtml(
		(planner) => {
			planner.kitchen = {
				...dataMod.createNewUserState(),
				recipes: [safeRecipe, allergenRecipe],
				meals: [],
				preferences: {
					...dataMod.createNewUserState().preferences,
					allergies: 'peanuts'
				}
			};
			planner.planRecipe(allergenRecipe);
		},
		undefined,
		{ withFormField: true }
	);
	assert.match(planConflictHtml, /<h2>Schedule a recipe<\/h2>/);
	assert.match(planConflictHtml, /class="picker-conflict-warning[^"]*"/);
	assert.match(planConflictHtml, /Allergen alert/);
	assert.match(planConflictHtml, /Contains avoided peanut · Check labels/);
});

test('calendar openCookDialog unlocks #cook-servings, updates meal.servings before completeMeal, and provides snapshot-guarded Undo', async () => {
	const pasta = makeRecipe('r-cal-cook', 'Garlic Linguine');
	pasta.servings = 2;
	pasta.ingredients = [{ name: 'garlic', quantity: 2, unit: 'clove' }];

	// 1. SSR verifies #cook-servings is rendered for calendar cooks alongside dynamic pantry-deduction and leftover bounds.
	const { html: cookModalHtml } = renderPlannerHtml(
		(planner) => {
			const todayKey = planner.dateKey(new Date());
			const scheduled: Meal = {
				id: 'm-ssr-cook',
				date: todayKey,
				slot: 'Dinner',
				recipeId: pasta.id,
				servings: 2
			};
			planner.kitchen = {
				...dataMod.createNewUserState(),
				recipes: [pasta],
				meals: [scheduled]
			};
			planner.openCookDialog(scheduled);
			planner.cookingServings = 5;
		},
		undefined,
		{ withFormField: true }
	);
	assert.match(cookModalHtml, /id="cook-servings"/);
	assert.match(cookModalHtml, /Uses 5 cooked servings and\s+available matching stock\./);
	assert.match(cookModalHtml, /Enter a whole number from 0 to 5 servings\./);
	assert.equal(cookModalHtml.includes('id="cook-todays-plan"'), false);

	// 2. VM verifies validation, upsertMeal serving adjustment, pantry deduction, shopping retirement, and Undo.
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const monday = api.dateKey(api.week[0]);
		const todayKey = api.dateKey(new Date());
		const scheduledMeal: Meal = {
			id: 'm-vm-cook',
			date: todayKey,
			slot: 'Dinner',
			recipeId: pasta.id,
			servings: 2
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			pantry: [{ id: 'p-garlic', name: 'garlic', quantity: 2, unit: 'clove', category: 'Produce' }],
			recipes: [pasta],
			meals: [scheduledMeal],
			shopping: [
				{
					id: 's-checked-garlic',
					name: 'garlic',
					quantity: 4,
					unit: 'clove',
					checked: true,
					sourceKey: `week:${monday}`
				}
			]
		};

		let focusedInvalid = 0;
		api.dialogFormEl = {
			querySelector: () => ({
				closest: () => null,
				scrollIntoView: () => {},
				focus: () => {
					focusedInvalid += 1;
				}
			})
		} as unknown as HTMLFormElement;

		api.openCookDialog(scheduledMeal);
		assert.equal(api.cookingMealId, scheduledMeal.id);
		assert.equal(api.cookingServings, 2);
		assert.equal(api.effectiveCookMaxServings, 2);

		// Invalid cooked servings focuses invalid field without completing the meal.
		api.cookingServings = 0;
		await api.markMealCooked();
		assert.equal(api.formSubmitted, true);
		assert.match(api.cookingServingsError, /0\.25 to 10,000/);
		assert.equal(focusedInvalid, 1);
		assert.equal(api.modal, 'cookMeal');

		// Raise cooked servings from 2 -> 6: leftover upper bound updates reactively to 6.
		api.cookingServings = 6;
		assert.equal(api.effectiveCookMaxServings, 6);
		api.leftoverServings = 7;
		await api.markMealCooked();
		assert.match(api.leftoverError, /0 to 6/);
		assert.equal(focusedInvalid, 2);

		// Valid completion with 6 cooked servings (6 cloves total: deducts 2 from pantry -> 0, retires 4 uncovered from shopping).
		api.leftoverServings = 2;
		api.deductPantry = true;
		await api.markMealCooked();
		const completed = api.kitchen.meals.find((m) => m.id === scheduledMeal.id);
		assert.ok(completed?.completedAt);
		assert.equal(completed?.servings, 6);
		assert.equal(completed?.leftoverServings, 2);
		assert.equal(api.kitchen.pantry[0]?.quantity, 0);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 's-checked-garlic'),
			false
		);
		assert.equal(api.toast, `Marked cooked. How did you like ${pasta.title}?`);
		assert.equal(typeof api.toastUndo, 'function');

		// Undo restores original uncompleted meal (servings: 2), pantry stock (2), and retired shopping row (4).
		api.toastUndo?.();
		const restoredMeal = api.kitchen.meals.find((m) => m.id === scheduledMeal.id);
		assert.equal(restoredMeal?.completedAt, undefined);
		assert.equal(restoredMeal?.servings, 2);
		assert.equal(restoredMeal?.leftoverServings, undefined);
		assert.equal(api.kitchen.pantry[0]?.quantity, 2);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 's-checked-garlic')?.quantity, 4);

		// Re-complete and mutate pantry afterward -> Undo refuses to overwrite subsequent kitchen edits.
		api.openCookDialog(api.kitchen.meals[0]!);
		api.cookingServings = 4;
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.kitchen.pantry[0]?.quantity, 0);
		api.kitchen.pantry = [{ ...api.kitchen.pantry[0]!, quantity: 12 }];
		api.toastUndo?.();
		assert.ok(api.kitchen.meals[0]?.completedAt);
		assert.equal(api.kitchen.pantry[0]?.quantity, 12);
		assert.equal(api.toast, plannerMod.KITCHEN_CHANGED_MESSAGE);

		// Unscheduled recipe cook also supports snapshot-guarded Undo.
		api.openRecipeCookDialog(pasta, 2);
		api.completeTodaysPlan = false;
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(api.kitchen.pantry[0]?.quantity, 10);
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.pantry[0]?.quantity, 12);
	} finally {
		harness.dispose();
	}
});

test('stepWeek and showCurrentWeek announce active planner week range and planned meal totals', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const recipe = makeRecipe('r-announce', 'Herbed Polenta');
		const nextWeekMondayDate = new Date(api.week[0]);
		nextWeekMondayDate.setDate(nextWeekMondayDate.getDate() + 7);
		const nextMondayKey = api.dateKey(nextWeekMondayDate);
		const currentSundayKey = api.dateKey(api.week[6]);

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipe],
			meals: [
				{
					id: 'm-curr',
					date: currentSundayKey,
					slot: 'Dinner',
					recipeId: recipe.id,
					servings: 2
				},
				{
					id: 'm-next-1',
					date: nextMondayKey,
					slot: 'Lunch',
					recipeId: recipe.id,
					servings: 2
				},
				{
					id: 'm-next-2',
					date: nextMondayKey,
					slot: 'Dinner',
					recipeId: recipe.id,
					servings: 4
				}
			]
		};

		const v0 = api.statusVersion;
		api.stepWeek(1);
		assert.equal(api.weekOffset, 1);
		assert.equal(api.statusVersion, v0 + 1);
		assert.equal(
			api.statusAnnouncement,
			statusMod.formatPlannerWeekStatus(api.week[0], api.week[6], 2, false)
		);
		assert.match(api.statusAnnouncement, /^Showing .*\. 2 planned meals\.$/);

		api.stepWeek(1);
		assert.equal(api.weekOffset, 2);
		assert.equal(api.statusVersion, v0 + 2);
		assert.match(api.statusAnnouncement, /^Showing .*\. No planned meals\.$/);

		api.showCurrentWeek();
		assert.equal(api.weekOffset, 0);
		assert.equal(api.statusVersion, v0 + 3);
		assert.equal(
			api.statusAnnouncement,
			statusMod.formatPlannerWeekStatus(api.week[0], api.week[6], 1, true)
		);
		assert.match(api.statusAnnouncement, /^This week, .*\. 1 planned meal\.$/);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte replaces overlapping meal scopes on Shop this week and Build shopping list, auto-creates uncovered future weeks, and buffers fractional shopping row edits until Done', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';

		const visibleMonday = api.dateKey(api.week[0]);
		const visibleWednesday = api.dateKey(api.week[2]);
		const visibleSaturday = api.dateKey(api.week[5]);
		const visibleSunday = api.dateKey(api.week[6]);
		const nextMonday = workflowsMod.addDaysToCalendarKey(visibleMonday, 7);
		const nextWednesday = workflowsMod.addDaysToCalendarKey(visibleMonday, 9);
		const wednesdayNow = new Date(`${visibleWednesday}T12:00:00`);

		const pasta = makeRecipe('r-pasta', 'Garlic Pasta');
		pasta.servings = 2;
		pasta.ingredients = [
			{ name: 'pasta', quantity: 1, unit: 'lb' },
			{ name: 'garlic', quantity: 4, unit: 'clove' }
		];
		const tacos = makeRecipe('r-tacos', 'Black Bean Tacos');
		tacos.servings = 2;
		tacos.ingredients = [{ name: 'black beans', quantity: 2, unit: 'can' }];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [pasta, tacos],
			pantry: [
				{
					id: 'p-beans',
					name: 'black beans',
					quantity: 0,
					unit: 'can',
					category: 'Canned & jarred'
				}
			],
			meals: [
				{ id: 'm-sat', date: visibleSaturday, slot: 'Dinner', recipeId: pasta.id, servings: 2 }
			],
			shopping: [
				// Pre-existing overlapping week scope with 1 checked garlic clove and 3 unchecked cloves
				{
					id: 'week-checked-garlic',
					name: 'garlic',
					quantity: 1,
					unit: 'clove',
					checked: true,
					sourceKey: `week:${visibleMonday}`
				},
				{
					id: 'week-unchecked-garlic',
					name: 'garlic',
					quantity: 3,
					unit: 'clove',
					checked: false,
					sourceKey: `week:${visibleMonday}`
				},
				// Independent recipe:* scope must stay untouched
				{
					id: 'recipe-pasta-row',
					name: 'pasta',
					quantity: 1,
					unit: 'lb',
					checked: false,
					sourceKey: `recipe:${pasta.id}`
				}
			]
		};

		// 1. Clicking Shop this week on Wednesday replaces week:<visibleMonday> with range:<wed>..<sun>,
		// carrying forward the checked clove (4 - 1 = 3 cloves) and keeping recipe:r-pasta intact.
		api.shopPlannerDefault(wednesdayNow);
		const midweekRangeKey = `range:${visibleWednesday}..${visibleSunday}`;
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === `week:${visibleMonday}`),
			false
		);
		assert.equal(
			api.kitchen.shopping.find((item) => item.id === 'week-checked-garlic')?.sourceKey,
			midweekRangeKey
		);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === midweekRangeKey && item.name === 'garlic' && !item.checked
			)?.quantity,
			3
		);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'recipe-pasta-row')?.quantity, 1);

		// 2. Narrowing to a weekend custom range via Build shopping list replaces midweekRangeKey without duplicating rows.
		api.page = 'planner';
		api.shoppingRangeStart = visibleSaturday;
		api.shoppingRangeEnd = visibleSunday;
		api.submitShoppingRange(undefined, wednesdayNow);
		const weekendRangeKey = `range:${visibleSaturday}..${visibleSunday}`;
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === midweekRangeKey),
			false
		);
		assert.equal(
			api.kitchen.shopping.filter((item) => item.sourceKey === weekendRangeKey && !item.checked)
				.length,
			2
		);

		// 3. Scheduling a meal in next week's uncovered window auto-creates week:<nextMonday> while keeping weekendRangeKey intact.
		api.kitchen = workflowsMod.upsertMeal(
			api.kitchen,
			{ id: 'm-next-wed', date: nextWednesday, slot: 'Dinner', recipeId: tacos.id, servings: 2 },
			wednesdayNow
		);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === `week:${nextMonday}` && item.name === 'black beans'
			)?.quantity,
			2
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === weekendRangeKey && !item.checked),
			true
		);

		// 4. Buffered shopping row edits keep kitchen.shopping unchanged until Done, parse fractions, and restore on Cancel.
		const targetRow = api.kitchen.shopping.find(
			(item) => item.sourceKey === weekendRangeKey && item.name === 'pasta' && !item.checked
		)!;
		await api.startEditingShoppingItem(targetRow);
		api.setShoppingDraft({ name: 'Rigatoni', quantity: '1 1/2', unit: 'lbs' });
		// Before Done: live kitchen.shopping item is completely unchanged!
		assert.equal(targetRow.name, 'pasta');
		assert.equal(targetRow.quantity, 1);
		assert.equal(targetRow.unit, 'lb');

		// Cancel discards draft edits and keeps original values
		await api.cancelEditingShoppingItem();
		assert.equal(targetRow.name, 'pasta');
		assert.equal(targetRow.quantity, 1);
		assert.equal(targetRow.unit, 'lb');

		// Re-open, clear quantity temporarily (no snap-back!), type fraction '3/4', and commit on Done
		await api.startEditingShoppingItem(targetRow);
		api.setShoppingDraftQuantity('');
		assert.equal(api.editingShoppingDraft?.quantity, '');
		assert.equal(targetRow.quantity, 1);
		api.setShoppingDraft({ name: 'Rigatoni', quantity: '3/4', unit: 'lb' });
		await api.finishEditingShoppingItem(targetRow);
		assert.equal(targetRow.name, 'Rigatoni');
		assert.equal(targetRow.quantity, 0.75);
		assert.equal(targetRow.unit, 'lb');
		assert.equal(targetRow.customized, true);
	} finally {
		harness.dispose();
	}
});

test('+page.svelte replaces prior meal-plan rows across Shop this week, Visible week, Next 7 days, and one-tap scope-bar expansion while preserving recipe, manual, and checked items', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';

		const visibleMonday = api.dateKey(api.week[0]);
		const visibleSaturday = api.dateKey(api.week[5]);
		const visibleSunday = api.dateKey(api.week[6]);
		const nextThursday = workflowsMod.addDaysToCalendarKey(visibleSaturday, 5);
		const nextSaturday = workflowsMod.addDaysToCalendarKey(visibleSaturday, 7);
		const saturdayNow = new Date(`${visibleSaturday}T12:00:00`);

		const pasta = makeRecipe('r-pasta', 'Garlic Herb Pasta');
		pasta.servings = 2;
		pasta.ingredients = [{ name: 'garlic', quantity: 3, unit: 'clove' }];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [pasta],
			pantry: [{ id: 'p-garlic', name: 'garlic', quantity: 2, unit: 'clove', category: 'Produce' }],
			meals: [],
			shopping: [
				{
					id: 'manual-milk',
					name: 'milk',
					quantity: 1,
					unit: 'gallon',
					checked: false
				},
				{
					id: 'recipe-garlic',
					name: 'garlic',
					quantity: 3,
					unit: 'clove',
					checked: false,
					sourceKey: 'recipe:r-pasta'
				},
				{
					id: 'checked-butter',
					name: 'butter',
					quantity: 1,
					unit: 'stick',
					checked: true,
					sourceKey: `week:${visibleMonday}`
				}
			]
		};

		// 1. Schedule meal on Sunday via choosePickedRecipe (auto-populates week:visibleMonday), then tap Shop this week -> replaces week:* with range:Sat..Sun without duplicates
		api.openRecipePicker({ date: visibleSunday, slot: 'Dinner' });
		api.choosePickedRecipe(pasta);
		assert.equal(
			api.kitchen.shopping.filter((i) => !i.checked && i.sourceKey?.startsWith('week:')).length,
			1
		);

		api.shopPlannerDefault(saturdayNow);
		assert.equal(api.page, 'shopping');
		assert.deepEqual(workflowsMod.activeMealPlanScopes(api.kitchen.shopping), [
			`range:${visibleSaturday}..${visibleSunday}`
		]);
		assert.equal(
			api.kitchen.shopping.filter(
				(i) => !i.checked && (i.sourceKey?.startsWith('week:') || i.sourceKey?.startsWith('range:'))
			).length,
			1
		);
		assert.equal(
			api.kitchen.shopping.find(
				(i) => !i.checked && i.sourceKey === `range:${visibleSaturday}..${visibleSunday}`
			)?.quantity,
			1
		);

		// 2. Repeated taps on Visible week and Next 7 days replace prior unchecked meal-plan rows and deduct pantry stock once
		api.kitchen.meals = [
			...api.kitchen.meals,
			{
				id: 'm-next-thu',
				date: nextThursday,
				slot: 'Dinner',
				recipeId: pasta.id,
				servings: 2
			}
		];
		api.toggleShoppingRangePicker(saturdayNow);
		api.applyShoppingRangePreset('visibleWeek', saturdayNow);
		api.submitShoppingRange(undefined, saturdayNow);
		assert.deepEqual(workflowsMod.activeMealPlanScopes(api.kitchen.shopping), [
			`week:${visibleMonday}`
		]);
		assert.equal(
			api.kitchen.shopping.find((i) => !i.checked && i.sourceKey === `week:${visibleMonday}`)
				?.quantity,
			1
		);

		api.toggleShoppingRangePicker(saturdayNow);
		api.applyShoppingRangePreset('next7', saturdayNow);
		api.submitShoppingRange(undefined, saturdayNow);
		const next7End = workflowsMod.addDaysToCalendarKey(visibleSaturday, 6);
		assert.deepEqual(workflowsMod.activeMealPlanScopes(api.kitchen.shopping), [
			`range:${visibleSaturday}..${next7End}`
		]);
		// Single pantry deduction across Sunday + Next Thursday: (3 + 3) - 2 = 4 cloves
		assert.equal(
			api.kitchen.shopping.find(
				(i) => !i.checked && i.sourceKey === `range:${visibleSaturday}..${next7End}`
			)?.quantity,
			4
		);

		// 3. Newly scheduled meal outside active custom range surfaces one-tap expansion in scope bar and expands cleanly
		api.kitchen.meals = [
			...api.kitchen.meals,
			{
				id: 'm-next-sat',
				date: nextSaturday,
				slot: 'Dinner',
				recipeId: pasta.id,
				servings: 2
			}
		];
		const barBeforeExpand = workflowsMod.deriveMealPlanScopeBarState(
			api.kitchen.shopping,
			api.kitchen.meals,
			visibleSaturday
		);
		assert.equal(barBeforeExpand.expansion?.endDate, nextSaturday);
		assert.equal(barBeforeExpand.expansion?.outsideMealCount, 1);

		api.expandActiveShoppingRange(saturdayNow);
		assert.deepEqual(workflowsMod.activeMealPlanScopes(api.kitchen.shopping), [
			`range:${visibleSaturday}..${nextSaturday}`
		]);
		// Single pantry deduction across all 3 meals: (3 + 3 + 3) - 2 = 7 cloves
		assert.equal(
			api.kitchen.shopping.find(
				(i) => !i.checked && i.sourceKey === `range:${visibleSaturday}..${nextSaturday}`
			)?.quantity,
			7
		);
		assert.ok(api.kitchen.shopping.some((i) => i.id === 'manual-milk' && !i.checked));
		assert.ok(api.kitchen.shopping.some((i) => i.id === 'recipe-garlic' && !i.checked));
		assert.ok(api.kitchen.shopping.some((i) => i.id === 'checked-butter' && i.checked));
	} finally {
		harness.dispose();
	}

	// 4. SSR check for ShoppingView inline scope bar, one-tap expansion button, and formatted Recipe/Meal plan labels
	const { html: shoppingBarHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'shopping';
		const roast = makeRecipe('r-roast', 'Lemon Herb Chicken');
		ssrApi.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [roast],
			meals: [
				{ id: 'm1', date: '2099-12-07', slot: 'Dinner', recipeId: roast.id, servings: 2 },
				{ id: 'm2', date: '2099-12-16', slot: 'Dinner', recipeId: roast.id, servings: 2 }
			],
			shopping: [
				{
					id: 'mp-1',
					name: 'thyme',
					quantity: 1,
					unit: 'bunch',
					checked: false,
					sourceKey: 'range:2099-12-07..2099-12-13'
				},
				{
					id: 'rec-1',
					name: 'lemon',
					quantity: 2,
					unit: 'each',
					checked: false,
					sourceKey: 'recipe:r-roast'
				}
			]
		};
	});
	assert.match(shoppingBarHtml, /data-shopping-scope-bar/);
	assert.match(shoppingBarHtml, /Meal plan · <b[^>]*>Dec 7 to 13<\/b>/);
	assert.match(shoppingBarHtml, /data-shopping-scope-expand/);
	assert.match(shoppingBarHtml, /Include 1\s+meal \(Dec 7 to 16\)/);
	assert.match(shoppingBarHtml, /Date range/);
	assert.match(shoppingBarHtml, /Recipe ·/);
});

test('+page.svelte flushKitchen makes zero network calls on clean tabs, and 409 identity_mismatch resets syncing and reconciles household state', async () => {
	const harness = createReactivePlanner();
	try {
		const { api, navigatorState, setFetch } = harness;
		const staleUser: User = {
			id: 'tab-cook',
			name: 'Tab Cook',
			email: 'tab@example.test',
			householdId: 'shared-home-old'
		};
		const updatedUser: User = {
			...staleUser,
			householdId: 'starter-home-new'
		};
		const cleanBaseline = dataMod.createNewUserState();
		cleanBaseline.pantry = [
			{ id: 'lentils', name: 'Red lentils', quantity: 2, unit: 'cup', category: 'Grains' }
		];
		const updatedRemoteState = dataMod.createNewUserState();
		updatedRemoteState.pantry = [
			{ id: 'chickpeas', name: 'Chickpeas', quantity: 3, unit: 'can', category: 'Canned goods' }
		];

		api.user = staleUser;
		api.kitchen = structuredClone(cleanBaseline);
		api.online = true;
		navigatorState.onLine = true;
		api.kitchenLoaded = true;
		api.initKitchenSyncForTest(staleUser, cleanBaseline, 'etag-clean-1');
		api.ready = true;
		// Let initial mount/user effects (such as the one-time /api/voice capability check) settle.
		await new Promise((resolve) => setImmediate(resolve));

		// 1. Clean tab flushKitchen() performs zero network calls.
		let cleanFlushCalls = 0;
		setFetch((async () => {
			cleanFlushCalls += 1;
			throw new Error('Clean flushKitchen must not issue network requests');
		}) as typeof fetch);

		await api.flushKitchen();
		assert.equal(cleanFlushCalls, 0);

		// 2. Stale leaveHousehold() attaches X-Flavorithm-* headers, resets syncing on 409, and reconciles to new household.
		const seenCalls: Array<{
			url: string;
			method: string;
			userId: string | null;
			householdId: string | null;
		}> = [];
		setFetch((async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			const headers = new Headers(init?.headers);
			seenCalls.push({
				url,
				method,
				userId: headers.get('X-Flavorithm-User-Id'),
				householdId: headers.get('X-Flavorithm-Household-Id')
			});
			if (url === '/api/household' && method === 'POST') {
				return Response.json(
					{
						error: 'Your active account or household changed in another tab.',
						code: 'identity_mismatch'
					},
					{ status: 409 }
				);
			}
			if (url.includes('/api/auth') && method === 'GET') {
				return Response.json({
					user: updatedUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: updatedRemoteState,
						userId: updatedUser.id,
						householdId: updatedUser.householdId
					}),
					{
						status: 200,
						headers: { 'Content-Type': 'application/json', etag: '"etag-new-1"' }
					}
				);
			}
			if (url === '/api/household' && method === 'GET') {
				return Response.json({
					members: [
						{ id: updatedUser.id, name: updatedUser.name, email: updatedUser.email, role: 'owner' }
					],
					invites: [],
					canManage: true
				});
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		api.modal = 'leave';
		await api.leaveHousehold();
		// Allow async reconnectKitchen() chain to settle.
		for (let i = 0; i < 6; i += 1) {
			await new Promise((resolve) => setImmediate(resolve));
		}

		assert.equal(api.syncing, false);
		assert.equal(seenCalls[0]?.url, '/api/household');
		assert.equal(seenCalls[0]?.userId, staleUser.id);
		assert.equal(seenCalls[0]?.householdId, 'shared-home-old');
		// Auth discovery omits tab precondition headers so reconciliation always succeeds.
		const authRefreshCall = seenCalls.find(
			(call) => call.url.includes('/api/auth') && call.method === 'GET'
		);
		assert.ok(authRefreshCall);
		assert.equal(authRefreshCall.userId, null);
		assert.equal(api.user?.householdId, 'starter-home-new');
		assert.equal(api.kitchen.pantry[0]?.name, 'Chickpeas');
		assert.equal(api.modal, 'household');

		// 3. Stale logout() receiving 409 resets syncing to false and reconciles to the active session user.
		const secondUser: User = {
			id: 'other-cook',
			name: 'Other Cook',
			email: 'other@example.test',
			householdId: 'other-home'
		};
		api.initKitchenSyncForTest(updatedUser, updatedRemoteState, 'etag-new-1');
		const logoutCalls: Array<{ url: string; method: string; userId: string | null }> = [];
		setFetch((async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			const headers = new Headers(init?.headers);
			logoutCalls.push({ url, method, userId: headers.get('X-Flavorithm-User-Id') });
			if (url.includes('/api/auth') && method === 'POST') {
				return Response.json(
					{
						error: 'Your active account or household changed in another tab.',
						code: 'identity_mismatch'
					},
					{ status: 409 }
				);
			}
			if (url.includes('/api/auth') && method === 'GET') {
				return Response.json({
					user: secondUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null
				});
			}
			if (url === '/api/state' && method === 'GET') {
				return new Response(
					JSON.stringify({
						state: dataMod.createNewUserState(),
						userId: secondUser.id,
						householdId: secondUser.householdId
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: '"etag-other"' } }
				);
			}
			return Response.json({ ok: true });
		}) as typeof fetch);

		await api.logout();
		for (let i = 0; i < 6; i += 1) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		assert.equal(api.syncing, false);
		assert.equal(logoutCalls[0]?.url, '/api/auth');
		assert.equal(logoutCalls[0]?.method, 'POST');
		assert.equal(logoutCalls[0]?.userId, updatedUser.id);
		assert.equal(api.user?.id, secondUser.id);
	} finally {
		harness.dispose();
	}
});

test('VoiceCapture attaches tab identity headers on POST /api/voice and triggers identityMismatch on 409', async () => {
	const originalFetch = globalThis.fetch;
	const seenHeaders: Array<{ userId: string | null; householdId: string | null }> = [];
	let mismatchCount = 0;
	const errors: string[] = [];

	globalThis.fetch = (async (_input, init) => {
		const headers = new Headers(init?.headers);
		seenHeaders.push({
			userId: headers.get('X-Flavorithm-User-Id'),
			householdId: headers.get('X-Flavorithm-Household-Id')
		});
		return Response.json(
			{
				error: 'Your active account or household changed in another tab.',
				code: 'identity_mismatch'
			},
			{ status: 409 }
		);
	}) as typeof fetch;

	try {
		const capture = new voiceCaptureMod.VoiceCapture({
			state: () => {},
			text: () => {},
			error: (msg) => errors.push(msg),
			identity: () => ({ id: 'voice-user-1', householdId: 'voice-home-1' }),
			identityMismatch: () => {
				mismatchCount += 1;
			}
		});
		const wav = new Blob([voiceCaptureMod.pcmWav(new Float32Array(160))], { type: 'audio/wav' });
		(capture as unknown as { retainedAudio: Blob }).retainedAudio = wav;
		await capture.retry({ provider: 'local', model: '', apiKey: '' });

		assert.deepEqual(seenHeaders, [{ userId: 'voice-user-1', householdId: 'voice-home-1' }]);
		assert.equal(mismatchCount, 1);
		assert.equal(capture.hasRetainedAudio, true);
		assert.match(errors[0] ?? '', /changed in another tab/i);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('planner share text and .ics serializers handle empty weeks, Unscheduled exclusion, multi-slot ordering, escaping, and 75-octet UTF-8 CRLF folding', () => {
	const encoder = new TextEncoder();
	const decoder = new TextDecoder('utf-8', { fatal: true });

	assert.equal(mealPlanShareFilename('2026-12-07'), 'flavorithm-meal-plan-2026-12-07.txt');
	assert.equal(mealPlanShareFilename('not-a-date'), 'flavorithm-meal-plan.txt');
	assert.equal(mealPlanIcsFilename('2026-12-07'), 'flavorithm-meal-plan-2026-12-07.ics');
	assert.equal(mealPlanIcsFilename('2026-02-30'), 'flavorithm-meal-plan.ics');

	const recipes: Recipe[] = [
		makeRecipe('r-oats', 'Spiced Berry Oats'),
		{
			...makeRecipe('r-paella', 'Paella Valenciana 🥘 — Saffron, Peppers; Peas\\ Chorizo'),
			time: 45,
			description: 'Crisp socarrat, smoky paprika; lemon wedges\r\nServe family-style, hot.',
			source: 'https://recipes.example.com/paella'
		},
		makeRecipe('r-salad', 'Citrus Fennel Salad')
	];

	// Empty week or week with only Unscheduled cooked history / out-of-range / orphan meals
	const emptyMeals: Meal[] = [
		{
			id: 'm-unscheduled',
			date: '2026-12-07',
			slot: 'Unscheduled',
			recipeId: 'r-oats',
			servings: 2,
			completedAt: '2026-12-07T18:00:00.000Z'
		},
		{
			id: 'm-other-week',
			date: '2026-12-14',
			slot: 'Dinner',
			recipeId: 'r-oats',
			servings: 2
		},
		{
			id: 'm-orphan',
			date: '2026-12-08',
			slot: 'Lunch',
			recipeId: 'r-missing',
			servings: 2
		}
	];
	assert.equal(
		scheduledMealsForWeek({ weekStart: '2026-12-07', meals: emptyMeals, recipes }).length,
		0
	);
	assert.equal(
		formatMealPlanShareText({ weekStart: '2026-12-07', meals: emptyMeals, recipes }),
		''
	);
	const emptyIcs = formatMealPlanIcs({
		weekStart: '2026-12-07',
		meals: emptyMeals,
		recipes,
		dtstamp: '2026-12-06T08:00:00.000Z'
	});
	assert.match(emptyIcs, /^BEGIN:VCALENDAR\r\n/);
	assert.equal(emptyIcs.includes('BEGIN:VEVENT'), false);
	assert.match(emptyIcs, /END:VCALENDAR\r\n$/);

	// Multi-slot week (out-of-order input sorted by date then Breakfast -> Lunch -> Dinner, skipping Unscheduled)
	const weekMeals: Meal[] = [
		...emptyMeals,
		{
			id: 'm-mon-dinner',
			date: '2026-12-07',
			slot: 'Dinner',
			recipeId: 'r-paella',
			servings: 4
		},
		{
			id: 'm-sun-lunch',
			date: '2026-12-13',
			slot: 'Lunch',
			recipeId: 'r-salad',
			servings: 1
		},
		{
			id: 'm-mon-breakfast',
			date: '2026-12-07',
			slot: 'Breakfast',
			recipeId: 'r-oats',
			servings: 2
		}
	];

	const shareText = formatMealPlanShareText({
		weekStart: '2026-12-07',
		meals: weekMeals,
		recipes
	});
	assert.equal(
		shareText,
		[
			'Meal plan · Dec 7 – 13, 2026',
			[
				'Monday, Dec 7',
				'- Breakfast: Spiced Berry Oats (2 servings)',
				'- Dinner: Paella Valenciana 🥘 — Saffron, Peppers; Peas\\ Chorizo (4 servings)'
			].join('\n'),
			['Sunday, Dec 13', '- Lunch: Citrus Fennel Salad (1 serving)'].join('\n')
		].join('\n\n')
	);

	// Cross-year week range header formatting
	const crossYearText = formatMealPlanShareText({
		weekStart: '2026-12-28',
		meals: [
			{
				id: 'm-nye',
				date: '2026-12-31',
				slot: 'Dinner',
				recipeId: 'r-paella',
				servings: 6
			}
		],
		recipes
	});
	assert.match(crossYearText, /^Meal plan · Dec 28, 2026 – Jan 3, 2027\n\nThursday, Dec 31\n/);

	// Direct RFC 5545 escaping & UTF-8 75-octet folding checks (2-byte é, 3-byte 日/—, 4-byte 🥘)
	assert.equal(
		escapeIcsText('Back\\slash; semi, comma\r\nNext\nLine'),
		'Back\\\\slash\\; semi\\, comma\\nNext\\nLine'
	);
	const multibyteLine = `SUMMARY:${'🥘é日—'.repeat(25)}`;
	const foldedMultibyte = foldIcsLine(multibyteLine);
	const physicalLines = foldedMultibyte.split('\r\n');
	assert.ok(physicalLines.length > 2, 'expected long UTF-8 line to fold across multiple lines');
	for (const segment of physicalLines) {
		const bytes = encoder.encode(segment);
		assert.ok(
			bytes.byteLength <= 75,
			`expected physical .ics line <= 75 UTF-8 octets, got ${bytes.byteLength}`
		);
		// Fatal UTF-8 decode proves no multi-byte sequence was split across CRLF boundaries
		assert.equal(decoder.decode(bytes), segment);
	}
	assert.equal(foldedMultibyte.replace(/\r\n /g, ''), multibyteLine);

	// Full VCALENDAR output verification
	const ics = formatMealPlanIcs({
		weekStart: '2026-12-07',
		meals: weekMeals,
		recipes,
		dtstamp: new Date('2026-12-06T08:15:30.000Z')
	});
	assert.equal(ics.endsWith('\r\n'), true);
	// Every CRLF-delimited line must be <= 75 UTF-8 octets and valid UTF-8
	for (const rawLine of ics.slice(0, -2).split('\r\n')) {
		const bytes = encoder.encode(rawLine);
		assert.ok(bytes.byteLength <= 75, `line exceeded 75 octets: ${bytes.byteLength}`);
		assert.equal(decoder.decode(bytes), rawLine);
	}
	const unfolded = ics.replace(/\r\n /g, '');
	const unfoldedLines = unfolded.trimEnd().split('\r\n');
	assert.equal(unfoldedLines[0], 'BEGIN:VCALENDAR');
	assert.equal(unfoldedLines.includes('VERSION:2.0'), true);
	assert.equal(unfoldedLines.includes('PRODID:-//Flavorithm//Meal Planner//EN'), true);
	assert.equal(unfoldedLines.includes('CALSCALE:GREGORIAN'), true);
	assert.equal(unfoldedLines.at(-1), 'END:VCALENDAR');
	assert.equal(unfoldedLines.filter((l) => l === 'BEGIN:VEVENT').length, 3);
	assert.equal(unfoldedLines.includes('DTSTAMP:20261206T081530Z'), true);
	assert.equal(unfoldedLines.includes('DTSTART;VALUE=DATE:20261207'), true);
	assert.equal(unfoldedLines.includes('DTEND;VALUE=DATE:20261208'), true);
	assert.equal(unfoldedLines.includes('DTSTART;VALUE=DATE:20261213'), true);
	assert.equal(unfoldedLines.includes('DTEND;VALUE=DATE:20261214'), true);
	assert.equal(
		unfoldedLines.includes(
			'SUMMARY:Dinner: Paella Valenciana 🥘 — Saffron\\, Peppers\\; Peas\\\\ Chorizo'
		),
		true
	);
	assert.equal(
		unfoldedLines.includes(
			'DESCRIPTION:4 servings\\nTime: 45 min\\nCrisp socarrat\\, smoky paprika\\; lemon wedges\\nServe family-style\\, hot.\\nSource: https://recipes.example.com/paella'
		),
		true
	);
});

test('+page.svelte wires planner share/calendar toolbar ARIA labels, disabled empty states, sharePlainText fallbacks, inline edit commits, and Basil ui dispatch', async () => {
	const recipeA = makeRecipe('r-herb-pasta', 'Lemon Herb Pasta');
	const recipeB = makeRecipe('r-miso-soup', 'Miso Tofu Soup');

	// 1. SSR checks: disabled when week has 0 scheduled meals (even with Unscheduled history), enabled with prefixSafeLabel ARIA names when populated
	const emptyRender = renderPlannerHtml((api) => {
		const mondayKey = api.dateKey(api.week[0]);
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipeA],
			meals: [
				{
					id: 'm-unscheduled-only',
					date: mondayKey,
					slot: 'Unscheduled',
					recipeId: recipeA.id,
					servings: 2,
					completedAt: '2026-12-05T19:00:00.000Z'
				}
			]
		};
	});
	assert.match(
		emptyRender.html,
		/<button[^>]*disabled[^>]*aria-label="Share meal plan, [^"]+"[^>]*>[\s\S]*?Share meal plan<\/button>/
	);
	assert.match(
		emptyRender.html,
		/<button[^>]*disabled[^>]*aria-label="Export calendar, [^"]+"[^>]*>[\s\S]*?Export calendar<\/button>/
	);

	const populatedRender = renderPlannerHtml((api) => {
		const mondayKey = api.dateKey(api.week[0]);
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipeA],
			meals: [
				{
					id: 'm-planned-1',
					date: mondayKey,
					slot: 'Dinner',
					recipeId: recipeA.id,
					servings: 3
				}
			]
		};
	});
	const shareBtnMatch = populatedRender.html.match(
		/<button[^>]*aria-label="(Share meal plan, [^"]+)"[^>]*>/
	);
	const exportBtnMatch = populatedRender.html.match(
		/<button[^>]*aria-label="(Export calendar, [^"]+)"[^>]*>/
	);
	assert.ok(shareBtnMatch, 'expected Share meal plan button with prefixSafeLabel aria-label');
	assert.ok(exportBtnMatch, 'expected Export calendar button with prefixSafeLabel aria-label');
	assert.equal(shareBtnMatch[0].includes('disabled'), false);
	assert.equal(exportBtnMatch[0].includes('disabled'), false);
	assert.equal(
		ariaLabelsMod.startsWithVisibleLabel(shareBtnMatch[1]!, actionLabelsMod.SHARE_MEAL_PLAN_LABEL),
		true
	);
	assert.equal(
		ariaLabelsMod.startsWithVisibleLabel(exportBtnMatch[1]!, actionLabelsMod.EXPORT_CALENDAR_LABEL),
		true
	);

	// 2. Reactive runtime: empty week guards, inline edit commit, Web Share -> AbortError -> Clipboard -> .txt fallback, .ics download, and Basil dispatch
	const harness = createReactivePlanner();
	try {
		const { api, downloads, navigatorState } = harness;
		const mondayKey = api.dateKey(api.week[0]);
		const wednesdayKey = api.dateKey(api.week[2]);

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [recipeA, recipeB],
			pantry: [{ id: 'p-1', name: 'Garlic', quantity: 2, unit: 'cloves', category: 'Produce' }],
			meals: [
				{
					id: 'm-unscheduled',
					date: mondayKey,
					slot: 'Unscheduled',
					recipeId: recipeA.id,
					servings: 2,
					completedAt: '2026-12-05T19:00:00.000Z'
				}
			]
		};

		// Empty visible week via Basil ui actions notifies without downloading or sharing
		api.page = 'discover';
		await api.applyButler([{ type: 'ui', action: 'share-plan' }], JSON.stringify(api.kitchen));
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, 'There are no meals planned for this week.');
		assert.equal(downloads.length, 0);

		api.page = 'discover';
		await api.applyButler([{ type: 'ui', action: 'export-calendar' }], JSON.stringify(api.kitchen));
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, 'There are no meals planned for this week.');
		assert.equal(downloads.length, 0);

		// Populate scheduled meals in the visible week
		api.kitchen = {
			...api.kitchen,
			meals: [
				...api.kitchen.meals,
				{
					id: 'm-mon-dinner',
					date: mondayKey,
					slot: 'Dinner',
					recipeId: recipeA.id,
					servings: 4
				},
				{
					id: 'm-wed-lunch',
					date: wednesdayKey,
					slot: 'Lunch',
					recipeId: recipeB.id,
					servings: 2
				}
			]
		};

		// Commit inline pantry edit before sharing via Web Share
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('5');
		const sharedPayloads: Array<{ title?: string; text?: string }> = [];
		navigatorState.canShare = () => true;
		navigatorState.share = async (payload) => {
			sharedPayloads.push(payload);
		};
		await api.shareMealPlan();
		assert.equal(api.kitchen.pantry[0]?.quantity, 5, 'shareMealPlan commits active inline edits');
		assert.equal(sharedPayloads.length, 1);
		assert.match(sharedPayloads[0]!.title ?? '', /^Meal plan \(/);
		assert.match(sharedPayloads[0]!.text ?? '', /- Dinner: Lemon Herb Pasta \(4 servings\)/);
		assert.match(sharedPayloads[0]!.text ?? '', /- Lunch: Miso Tofu Soup \(2 servings\)/);
		assert.equal((sharedPayloads[0]!.text ?? '').includes('Unscheduled'), false);
		assert.equal(downloads.length, 0);

		// AbortError cancels silently without falling back to clipboard or download
		let clipboardText = '';
		navigatorState.share = async () => {
			const abort = new Error('User cancelled');
			abort.name = 'AbortError';
			throw abort;
		};
		navigatorState.clipboard = {
			writeText: async (text) => {
				clipboardText = text;
			}
		};
		await api.shareMealPlan();
		assert.equal(clipboardText, '');
		assert.equal(downloads.length, 0);

		// Clipboard copy fallback notifies 'Meal plan copied.'
		delete navigatorState.share;
		delete navigatorState.canShare;
		await api.shareMealPlan();
		assert.match(clipboardText, /Lemon Herb Pasta \(4 servings\)/);
		assert.equal(api.toast, 'Meal plan copied.');
		assert.equal(downloads.length, 0);

		// Download .txt fallback when clipboard throws, plus Basil 'share-plan' dispatch
		navigatorState.clipboard = {
			writeText: async () => {
				throw new Error('Clipboard unavailable');
			}
		};
		api.page = 'discover';
		await api.applyButler([{ type: 'ui', action: 'share-plan' }], JSON.stringify(api.kitchen));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(api.page, 'planner');
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0]!.filename, `flavorithm-meal-plan-${mondayKey}.txt`);
		assert.equal(downloads[0]!.type, 'text/plain');
		assert.match(downloads[0]!.content, /- Dinner: Lemon Herb Pasta \(4 servings\)/);

		// Calendar .ics export commits inline edits and works directly + via Basil 'export-calendar'
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.setPantryDraftQuantity('7');
		api.page = 'saved';
		await api.applyButler([{ type: 'ui', action: 'export-calendar' }], JSON.stringify(api.kitchen));
		assert.equal(api.page, 'planner');
		assert.equal(api.kitchen.pantry[0]?.quantity, 7, 'exportMealPlanCalendar commits inline edits');
		assert.equal(downloads.length, 2);
		assert.equal(downloads[1]!.filename, `flavorithm-meal-plan-${mondayKey}.ics`);
		assert.equal(downloads[1]!.type, 'text/calendar;charset=utf-8');
		assert.match(downloads[1]!.content, /^BEGIN:VCALENDAR\r\n/);
		assert.match(downloads[1]!.content, /SUMMARY:Dinner: Lemon Herb Pasta\r\n/);
		assert.match(downloads[1]!.content, /SUMMARY:Lunch: Miso Tofu Soup\r\n/);
		assert.equal(downloads[1]!.content.includes('Unscheduled'), false);
	} finally {
		harness.dispose();
	}
});

test('planner shopping canonicalizes Monday-Sunday spans to week:<monday>, supersedes consecutive-day overlapping scopes without multiplying deficits, and shares pantry stock across split custom ranges', () => {
	// Pure preset canonicalization on Monday and skewed bounds
	assert.deepEqual(defaultPlannerShoppingRange('2026-12-07', '2026-12-13', '2026-12-07'), {
		startDate: '2026-12-07',
		endDate: '2026-12-13'
	});
	assert.equal(workflowsMod.formatRangeScopeKey('2026-12-07', '2026-12-13'), 'week:2026-12-07');
	assert.deepEqual(
		resolvePlannerShoppingPreset('visibleWeek', '2026-12-09', '2026-12-11', '2026-12-08'),
		{ startDate: '2026-12-07', endDate: '2026-12-13' }
	);

	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';

		const visibleMonday = api.dateKey(api.week[0]);
		const visibleTuesday = api.dateKey(api.week[1]);
		const visibleWednesday = api.dateKey(api.week[2]);
		const visibleThursday = api.dateKey(api.week[3]);
		const visibleFriday = api.dateKey(api.week[4]);
		const visibleSunday = api.dateKey(api.week[6]);
		const nextMonday = workflowsMod.addDaysToCalendarKey(visibleTuesday, 6);

		const mondayNow = new Date(`${visibleMonday}T09:00:00`);
		const tuesdayNow = new Date(`${visibleTuesday}T09:00:00`);
		const wednesdayNow = new Date(`${visibleWednesday}T09:00:00`);

		const garlicPasta = makeRecipe('r-garlic-pasta', 'Friday Garlic Pasta');
		garlicPasta.image = '';
		garlicPasta.servings = 2;
		garlicPasta.ingredients = [{ name: 'garlic', quantity: 4, unit: 'clove' }];

		const brothSoup = makeRecipe('r-broth-soup', 'Winter Broth Soup');
		brothSoup.image = '';
		brothSoup.servings = 2;
		brothSoup.ingredients = [{ name: 'broth', quantity: 2, unit: 'cup' }];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [garlicPasta, brothSoup],
			pantry: [],
			meals: [
				{
					id: 'm-fri-garlic',
					date: visibleFriday,
					slot: 'Dinner',
					recipeId: garlicPasta.id,
					servings: 2
				}
			],
			shopping: [
				{
					id: 'recipe-standalone-garlic',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: false,
					sourceKey: `recipe:${garlicPasta.id}`
				},
				{
					id: 'manual-bread',
					name: 'sourdough bread',
					quantity: 1,
					unit: 'loaf',
					checked: false
				}
			]
		};

		// 1. Monday Shop this week canonicalizes to week:<monday>
		api.shopPlannerDefault(mondayNow);
		let mealPlanRows = api.kitchen.shopping.filter((item) =>
			Boolean(workflowsMod.parseMealPlanScope(item.sourceKey))
		);
		assert.equal(mealPlanRows.length, 1);
		assert.equal(mealPlanRows[0].sourceKey, `week:${visibleMonday}`);
		assert.equal(mealPlanRows[0].quantity, 4);
		const mondayScope = workflowsMod.parseMealPlanScope(mealPlanRows[0].sourceKey)!;
		assert.equal(
			api.shoppingSourceLabel(mealPlanRows[0].sourceKey),
			`Meal plan · ${workflowsMod.formatMealPlanScopeDateLabel(mondayScope)}`
		);

		// 2. Tuesday Shop this week (Tue..Sun) supersedes week:<monday> -> still ONE 4-clove Meal plan deficit
		api.page = 'planner';
		api.shopPlannerDefault(tuesdayNow);
		mealPlanRows = api.kitchen.shopping.filter((item) =>
			Boolean(workflowsMod.parseMealPlanScope(item.sourceKey))
		);
		assert.equal(mealPlanRows.length, 1);
		assert.equal(mealPlanRows[0].sourceKey, `range:${visibleTuesday}..${visibleSunday}`);
		assert.equal(mealPlanRows[0].quantity, 4);

		// 3. Wednesday Shop this week + Next 7 days supersedes previous range -> still ONE 4-clove Meal plan deficit
		api.page = 'planner';
		api.shopPlannerDefault(wednesdayNow);
		api.page = 'planner';
		api.toggleShoppingRangePicker(tuesdayNow);
		api.applyShoppingRangePreset('next7', tuesdayNow);
		api.submitShoppingRange(undefined, tuesdayNow);
		mealPlanRows = api.kitchen.shopping.filter((item) =>
			Boolean(workflowsMod.parseMealPlanScope(item.sourceKey))
		);
		assert.equal(mealPlanRows.length, 1);
		assert.equal(mealPlanRows[0].sourceKey, `range:${visibleTuesday}..${nextMonday}`);
		assert.equal(mealPlanRows[0].quantity, 4);

		// Standalone recipe:<id> and manual unscoped rows stayed untouched
		assert.equal(
			api.kitchen.shopping.find((item) => item.id === 'recipe-standalone-garlic')?.quantity,
			2
		);
		assert.equal(api.kitchen.shopping.find((item) => item.id === 'manual-bread')?.quantity, 1);

		// 4. Visible week preset canonicalizes back to week:<monday> and supersedes Next 7 days
		api.page = 'planner';
		api.toggleShoppingRangePicker(tuesdayNow);
		api.applyShoppingRangePreset('visibleWeek', tuesdayNow);
		api.submitShoppingRange(undefined, tuesdayNow);
		mealPlanRows = api.kitchen.shopping.filter((item) =>
			Boolean(workflowsMod.parseMealPlanScope(item.sourceKey))
		);
		assert.equal(mealPlanRows.length, 1);
		assert.equal(mealPlanRows[0].sourceKey, `week:${visibleMonday}`);
		assert.equal(mealPlanRows[0].quantity, 4);

		// 5. Split non-overlapping ranges (Mon..Wed and Thu..Sun) share 2 cups pantry broth once chronologically -> one 2-cup deficit
		api.kitchen = {
			...api.kitchen,
			pantry: [{ id: 'p-broth', name: 'broth', quantity: 2, unit: 'cup', category: 'Pantry' }],
			meals: [
				{
					id: 'm-tue-soup',
					date: visibleTuesday,
					slot: 'Dinner',
					recipeId: brothSoup.id,
					servings: 2
				},
				{
					id: 'm-fri-soup',
					date: visibleFriday,
					slot: 'Dinner',
					recipeId: brothSoup.id,
					servings: 2
				}
			],
			shopping: []
		};
		api.page = 'planner';
		api.toggleShoppingRangePicker(mondayNow);
		api.shoppingRangeStart = visibleMonday;
		api.shoppingRangeEnd = visibleWednesday;
		api.submitShoppingRange(undefined, mondayNow);
		assert.equal(api.kitchen.shopping.length, 0);

		api.page = 'planner';
		api.toggleShoppingRangePicker(mondayNow);
		api.shoppingRangeStart = visibleThursday;
		api.shoppingRangeEnd = visibleSunday;
		api.submitShoppingRange(undefined, mondayNow);
		assert.deepEqual(
			api.kitchen.shopping.map(({ name, quantity, unit, sourceKey }) => ({
				name,
				quantity,
				unit,
				sourceKey
			})),
			[
				{
					name: 'broth',
					quantity: 2,
					unit: 'cup',
					sourceKey: `range:${visibleThursday}..${visibleSunday}`
				}
			]
		);
		assert.notEqual(
			stateSchemaMod.validateKitchenState(JSON.parse(JSON.stringify(api.kitchen))),
			null
		);
	} finally {
		harness.dispose();
	}
});

test('planner meal notes support search-and-note picker, scheduling, editing, removal with undo, desktop/mobile rendering, and zero shopping items', async () => {
	const chili = makeRecipe('r-chili', 'Weeknight Chili');
	chili.ingredients = [{ name: 'black beans', quantity: 2, unit: 'cans' }];
	const risotto = makeRecipe('r-risotto', 'Mushroom Risotto');
	risotto.ingredients = [{ name: 'arborio rice', quantity: 1, unit: 'cup' }];

	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';
		const todayKey = api.dateKey(new Date());
		const tomorrowDate = new Date();
		tomorrowDate.setDate(tomorrowDate.getDate() + 1);
		const tomorrowKey = api.dateKey(tomorrowDate);

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [chili, risotto],
			meals: [],
			shopping: []
		};

		// 1. pickRecipe search filters rankedPickerRecipes; one-tap slot note schedules immediately with Undo
		api.openRecipePicker({ date: todayKey, slot: 'Dinner' });
		assert.equal(api.modal, 'pickRecipe');
		assert.equal(api.rankedPickerRecipes.length, 2);

		api.pickerQuery = 'Risotto';
		assert.deepEqual(
			api.rankedPickerRecipes.map((r) => r.id),
			['r-risotto']
		);

		api.pickerQuery = '  Thai takeout  ';
		assert.equal(api.rankedPickerRecipes.length, 0);
		await api.addPickerNote();

		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.note, 'Thai takeout');
		assert.equal('recipeId' in api.kitchen.meals[0]!, false);
		assert.equal('servings' in api.kitchen.meals[0]!, false);
		assert.equal(api.toast, 'Note scheduled.');
		assert.equal(typeof api.toastUndo, 'function');

		// Undo removes the scheduled note; re-schedule to continue testing edit/remove/shopping
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 0);

		// 2. Plan a meal header picker -> Schedule note opens modal === 'plan' with planningNote === true
		api.openRecipePicker();
		api.pickerQuery = 'Thai takeout';
		await api.addPickerNote();
		assert.equal(api.modal, 'plan');
		assert.equal(api.planningNote, true);
		assert.equal(api.mealNote, 'Thai takeout');
		api.mealDate = todayKey;
		api.mealSlot = 'Dinner';
		await api.addMeal();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 1);
		const createdNote = api.kitchen.meals[0]!;
		assert.equal(createdNote.note, 'Thai takeout');

		// 3. Weekly and date-range shopping ignore note-only meals and add zero grocery items
		api.shoppingRangeStart = todayKey;
		api.shoppingRangeEnd = tomorrowKey;
		assert.equal(api.shoppingRangeMealCount, 0);
		api.shopPlannerDefault(new Date());
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.page, 'planner');
		assert.equal(api.toast, 'Plan a meal first to build your weekly shopping list.');

		api.submitShoppingRange(undefined, new Date());
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.toast, 'Plan a meal in this date range first to build a shopping list.');

		// 4. Editing a note reschedules slot/date and updates text with snapshot-guarded Undo
		api.editPlannedMeal(createdNote);
		assert.equal(api.modal, 'editMeal');
		api.mealNote = 'Dinner at Sam’s';
		api.mealDate = tomorrowKey;
		api.mealSlot = 'Lunch';
		await api.saveMealChanges();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals[0]?.note, 'Dinner at Sam’s');
		assert.equal(api.kitchen.meals[0]?.date, tomorrowKey);
		assert.equal(api.kitchen.meals[0]?.slot, 'Lunch');
		assert.equal(api.toast, 'Planned note updated.');

		// Undo restores Thai takeout on today Dinner
		api.toastUndo?.();
		assert.equal(api.kitchen.meals[0]?.note, 'Thai takeout');
		assert.equal(api.kitchen.meals[0]?.date, todayKey);
		assert.equal(api.kitchen.meals[0]?.slot, 'Dinner');

		// 5. Removing a note supports Undo via restoreDeletedMeal
		api.removePlannedMeal(api.kitchen.meals[0]!);
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.toast, 'Planned note removed.');
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.note, 'Thai takeout');
	} finally {
		harness.dispose();
	}

	// 6. SSR verifies note cards render on desktop and mobile without cover images, servings, or Cooked buttons, and omit notes from Cooked history
	for (const mobile of [false, true]) {
		const { html } = renderPlannerHtml((planner) => {
			planner.mobileCalendar = mobile;
			const todayKey = planner.dateKey(new Date());
			planner.kitchen = {
				...dataMod.createNewUserState(),
				recipes: [chili],
				meals: [
					{
						id: 'note-breakfast',
						date: todayKey,
						slot: 'Breakfast',
						note: 'Coffee & croissants'
					},
					{
						id: 'note-lunch',
						date: todayKey,
						slot: 'Lunch',
						note: 'Thai takeout'
					},
					{
						id: 'note-dinner',
						date: todayKey,
						slot: 'Dinner',
						note: 'Dinner at Sam’s'
					}
				]
			};
		});
		assert.match(html, /class="calendar-meal calendar-note"/);
		assert.match(html, /Coffee &amp; croissants/);
		assert.match(html, /Thai takeout/);
		assert.match(html, /Dinner at Sam’s/);
		const noteCardStart = html.indexOf('class="calendar-meal calendar-note"');
		const noteCardEnd = html.indexOf('</div></div>', noteCardStart);
		const noteCardSlice = html.slice(noteCardStart, noteCardEnd + 12);
		assert.doesNotMatch(noteCardSlice, /<img\b/);
		assert.doesNotMatch(noteCardSlice, /servings/);
		assert.doesNotMatch(noteCardSlice, />Cooked</);
		assert.match(noteCardSlice, />Edit</);
		assert.match(noteCardSlice, /Remove planned note/);
		assert.match(html, /0 meals/);
		assert.doesNotMatch(html, /class="cooked-history-row"/);
	}
});

test('unsaved recipes support edit promotion, askDeleteRecipe dialog copy, 250-recipe slot recovery, and starter deletion persistence', async () => {
	// 1. SSR deleteRecipe dialog copy distinguishes unsaved kitchen removal from saved collection removal
	const unsavedTarget = {
		...makeRecipe('r-unsaved-del', 'Charred Broccoli Noodle Bowl'),
		saved: false,
		provenance: 'ai-generated' as const
	};
	const savedTarget = {
		...makeRecipe('r-saved-del', 'Heirloom Tomato Galette'),
		saved: true
	};
	const { html: unsavedDeleteHtml } = renderPlannerHtml((api) => {
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [unsavedTarget, savedTarget],
			meals: [
				{
					id: 'm-unsaved-del',
					date: '2026-11-24',
					slot: 'Dinner',
					recipeId: unsavedTarget.id,
					servings: 2
				}
			]
		};
		api.askDeleteRecipe(unsavedTarget);
	});
	assert.match(unsavedDeleteHtml, /<h2>Delete recipe\?<\/h2>/);
	assert.match(
		unsavedDeleteHtml,
		/Charred Broccoli Noodle Bowl will be removed from your kitchen\. This also removes 1 planned or cooked meal entries and your personal rating\./
	);

	const { html: savedDeleteHtml } = renderPlannerHtml((api) => {
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [unsavedTarget, savedTarget]
		};
		api.askDeleteRecipe(savedTarget);
	});
	assert.match(savedDeleteHtml, /<h2>Delete saved recipe\?<\/h2>/);
	assert.match(savedDeleteHtml, /Heirloom Tomato Galette will be removed from your collection\./);

	// 2. Reactive edit/delete at MAX_RECIPES = 250 and starter deletion persistence
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const initialStarterState = dataMod.createInitialState();
		const starterUnsaved = initialStarterState.recipes.find((r) => !r.saved)!;
		assert.ok(starterUnsaved);

		// Build a 250-recipe kitchen containing starter recipes + unsaved AI entries up to MAX_RECIPES
		const fillerCount = MAX_RECIPES - initialStarterState.recipes.length - 1;
		const fillers = Array.from({ length: fillerCount }, (_, idx) => ({
			...makeRecipe(`filler-${idx}`, `Filler Recipe ${idx}`),
			saved: idx % 2 === 0
		}));
		const aiUnsaved: Recipe = {
			...makeRecipe('ai-cap-250', 'Crispy Miso Eggplant'),
			saved: false,
			provenance: 'ai-generated',
			rating: 4
		};
		api.kitchen = {
			...initialStarterState,
			recipes: [...initialStarterState.recipes, ...fillers, aiUnsaved],
			meals: [
				{
					id: 'm-ai-cap',
					date: '2026-11-25',
					slot: 'Dinner',
					recipeId: aiUnsaved.id,
					servings: 2
				}
			],
			shopping: [
				{
					id: 'shop-ai-unchecked',
					name: 'eggplant',
					quantity: 2,
					unit: 'each',
					checked: false,
					sourceKey: `recipe:${aiUnsaved.id}`
				}
			],
			preferences: {
				...initialStarterState.preferences,
				ratings: { [aiUnsaved.id]: 4 }
			}
		};
		assert.equal(api.kitchen.recipes.length, MAX_RECIPES);
		assert.throws(
			() =>
				recipeCollectionMod.insertRecipes(api.kitchen.recipes, [
					makeRecipe('overflow-251', 'Overflow Dish')
				]),
			/250 recipes/
		);

		// Canceling editSavedRecipe on an unsaved starter recipe leaves it unsaved; saving promotes in place at 250
		api.openRecipeDetail(starterUnsaved.id);
		api.editSavedRecipe(starterUnsaved);
		assert.equal(api.editingRecipe?.id, starterUnsaved.id);
		api.closeRecipeEditor();
		assert.equal(api.kitchen.recipes.find((r) => r.id === starterUnsaved.id)?.saved, false);

		api.editSavedRecipe(starterUnsaved);
		const promoteResult = api.saveEditedRecipe({
			...starterUnsaved,
			title: `${starterUnsaved.title} (Tweaked)`
		});
		assert.equal(promoteResult.status, 'saved');
		assert.equal(api.kitchen.recipes.length, MAX_RECIPES);
		assert.equal(api.kitchen.recipes.find((r) => r.id === starterUnsaved.id)?.saved, true);

		// Pin Basil context to aiUnsaved, open deleteRecipe modal, verify unsaved reconciliation keeps modal open
		await api.askBasilFromRecipe(aiUnsaved, 2);
		assert.equal(api.pinnedButlerRecipeId, aiUnsaved.id);
		api.openRecipeDetail(aiUnsaved.id);
		api.askDeleteRecipe(aiUnsaved);
		assert.equal(api.modal, 'deleteRecipe');
		assert.equal(api.recipeToDelete?.id, aiUnsaved.id);

		api.replaceKitchen({ ...api.kitchen, recipes: [...api.kitchen.recipes] });
		svelteClient.flush();
		assert.equal(api.modal, 'deleteRecipe');
		assert.equal(api.recipeToDelete?.id, aiUnsaved.id);

		// Confirming deletion clears meals, ratings, recipe: shopping scope, pinned Basil context, and frees slot #250
		api.confirmDeleteRecipe();
		assert.equal(api.modal, '');
		assert.equal(api.selectedId, null);
		assert.equal(api.recipeToDelete, null);
		assert.equal(api.pinnedButlerRecipeId, undefined);
		assert.equal(api.kitchen.recipes.length, MAX_RECIPES - 1);
		assert.equal(
			api.kitchen.recipes.some((r) => r.id === aiUnsaved.id),
			false
		);
		assert.equal(
			api.kitchen.meals.some((m) => m.recipeId === aiUnsaved.id),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((s) => s.sourceKey === `recipe:${aiUnsaved.id}`),
			false
		);
		assert.equal(api.kitchen.preferences.ratings?.[aiUnsaved.id], undefined);

		const refilled = recipeCollectionMod.insertRecipes(api.kitchen.recipes, [
			{
				...makeRecipe('recovered-slot', 'Fresh Ginger Congee'),
				saved: false,
				provenance: 'ai-generated'
			}
		]);
		assert.equal(refilled.length, MAX_RECIPES);
		assert.equal(refilled[0]?.id, 'recovered-slot');

		// Deleting another unsaved starter recipe persists across sanitizeKitchenState and backfillSampleData
		const secondStarterUnsaved = api.kitchen.recipes.find(
			(r) => !r.saved && initialStarterState.recipes.some((seed) => seed.id === r.id)
		)!;
		assert.ok(secondStarterUnsaved);
		api.askDeleteRecipe(secondStarterUnsaved);
		api.confirmDeleteRecipe();
		assert.equal(
			api.kitchen.recipes.some((r) => r.id === secondStarterUnsaved.id),
			false
		);

		const sanitizedReload = guestMod.sanitizeKitchenState(JSON.parse(JSON.stringify(api.kitchen)));
		assert.equal(
			sanitizedReload.recipes.some((r) => r.id === secondStarterUnsaved.id),
			false
		);
		const legacyUntagged = {
			...sanitizedReload,
			pantry: sanitizedReload.pantry.map(({ sample: _sample, ...rest }) => rest),
			meals: sanitizedReload.meals.map(({ sample: _sample, ...rest }) => rest),
			recipes: sanitizedReload.recipes.map(({ sampleSaved: _sampleSaved, ...rest }) => rest)
		};
		const backfilled = workflowsMod.backfillSampleData(legacyUntagged);
		assert.equal(
			backfilled.recipes.some((r) => r.id === secondStarterUnsaved.id),
			false
		);
	} finally {
		harness.dispose();
	}
});

test('quick planner serving helpers enforce 1..24 bounds while preserving >24 recipe defaults in slot picks', () => {
	assert.equal(plannerMod.isValidQuickPlannerServings(1), true);
	assert.equal(plannerMod.isValidQuickPlannerServings(24), true);
	assert.equal(plannerMod.isValidQuickPlannerServings(0), false);
	assert.equal(plannerMod.isValidQuickPlannerServings(25), false);
	assert.equal(plannerMod.isValidQuickPlannerServings(2.5), false);

	assert.equal(plannerMod.clampQuickPlannerServings(0), 1);
	assert.equal(plannerMod.clampQuickPlannerServings(42), 24);
	assert.equal(plannerMod.clampQuickPlannerServings(Number.NaN, 4), 4);

	assert.equal(plannerMod.stepQuickPlannerServings(null, 1, 2), 3);
	assert.equal(plannerMod.stepQuickPlannerServings(null, -1, 2), 1);
	assert.equal(plannerMod.stepQuickPlannerServings(1, -1), 1);
	assert.equal(plannerMod.stepQuickPlannerServings(24, 1), 24);

	assert.equal(plannerMod.validateQuickPlannerServings(4), '');
	assert.match(plannerMod.validateQuickPlannerServings(0), /1 to 24/);
	assert.match(plannerMod.validateQuickPlannerServings(25), /1 to 24/);
	assert.match(plannerMod.validateQuickPlannerServings('2.5'), /1 to 24/);

	assert.deepEqual(plannerMod.parseQuickPlannerServingsInput(''), {
		mode: 'default',
		value: null,
		error: ''
	});
	assert.deepEqual(plannerMod.parseQuickPlannerServingsInput('6'), {
		mode: 'custom',
		value: 6,
		error: ''
	});
	assert.equal(plannerMod.parseQuickPlannerServingsInput('30').mode, 'invalid');

	// Recipe default mode preserves >24 recipe yields, while active session override applies 1..24
	assert.equal(plannerMod.resolveSlotPickerServings(250, null), 250);
	assert.equal(plannerMod.resolveSlotPickerServings(250, 4), 4);
	assert.equal(plannerMod.resolveSlotPickerServings(undefined, null), 2);
	assert.equal(
		plannerMod.formatPickerSlotSubtitle('Dinner', '2026-12-03'),
		'Planning Dinner · Thu, Dec 3'
	);
});

test('Choose a recipe remembers session-scoped 1..24 servings across calendar + slot picks, supports Use recipe default, validates bounds, and resets on session switches', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const r1 = makeRecipe('r-salmon', 'Miso Glazed Salmon');
		r1.servings = 2;
		r1.ingredients = [{ name: 'salmon fillet', quantity: 2, unit: 'each' }];
		const r2 = makeRecipe('r-risotto', 'Mushroom Risotto');
		r2.servings = 6;
		r2.ingredients = [{ name: 'arborio rice', quantity: 300, unit: 'g' }];

		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const dayAfter = new Date();
		dayAfter.setDate(dayAfter.getDate() + 2);
		const dayThree = new Date();
		dayThree.setDate(dayThree.getDate() + 3);
		const d1 = api.dateKey(tomorrow);
		const d2 = api.dateKey(dayAfter);
		const d3 = api.dateKey(dayThree);

		api.kitchen = { ...dataMod.createNewUserState(), recipes: [r1, r2], meals: [], shopping: [] };

		// 1. Default session state is null -> uses recipe's own yield (2)
		assert.equal(api.sessionPickerServings, null);
		api.openRecipePicker({ date: d1, slot: 'Dinner' });
		api.choosePickedRecipe(r1);
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.servings, 2);

		// 2. Setting session servings to 4 persists across consecutive + slot picks
		api.openRecipePicker({ date: d2, slot: 'Lunch' });
		api.setSessionPickerServings('4');
		assert.equal(api.sessionPickerServings, 4);
		assert.equal(api.pickerServingsDraft, '4');
		api.choosePickedRecipe(r1);
		assert.equal(api.kitchen.meals.length, 2);
		assert.equal(api.kitchen.meals[1]?.servings, 4);

		// Reopening slot picker for another slot remembers 4 servings without touching r2's default of 6
		api.openRecipePicker({ date: d2, slot: 'Dinner' });
		assert.equal(api.sessionPickerServings, 4);
		assert.equal(api.pickerServingsDraft, '4');
		api.choosePickedRecipe(r2);
		assert.equal(api.kitchen.meals.length, 3);
		assert.equal(api.kitchen.meals[2]?.servings, 4);

		// 3. Out-of-range manual entry blocks scheduling and focuses #picker-session-servings
		// First verify optional chaining works when closest/scrollIntoView are absent on minimal DOM mocks
		let pickerInputFocusCount = 0;
		api.setPickerServingsInputEl({
			focus: () => {
				pickerInputFocusCount++;
			}
		} as unknown as HTMLInputElement);
		api.openRecipePicker({ date: d3, slot: 'Breakfast' });
		api.setSessionPickerServings('25');
		assert.match(api.pickerServingsError, /1 to 24/);
		api.choosePickedRecipe(r1);
		assert.equal(api.kitchen.meals.length, 3);
		assert.equal(pickerInputFocusCount, 1);

		// Verify .picker-servings-bar is scrolled into view with { block: 'nearest' } before focus({ preventScroll: true })
		const pickerEvents: string[] = [];
		const mockPickerBar = {
			scrollIntoView: (opts?: ScrollIntoViewOptions) => {
				pickerEvents.push(`bar-scroll:${opts?.block}`);
			}
		};
		api.setPickerServingsInputEl({
			closest: (sel: string) => (sel === '.picker-servings-bar' ? mockPickerBar : null),
			scrollIntoView: (opts?: ScrollIntoViewOptions) => {
				pickerEvents.push(`input-scroll:${opts?.block}`);
			},
			focus: (opts?: FocusOptions) => {
				pickerEvents.push(`focus:${opts?.preventScroll}`);
			}
		} as unknown as HTMLInputElement);
		api.choosePickedRecipe(r1);
		assert.deepEqual(pickerEvents, ['bar-scroll:nearest', 'focus:true']);

		// Also verify the sessionPickerServings invalid guard (when pickerServingsError was cleared)
		pickerEvents.length = 0;
		api.resetSessionPickerServings();
		api.sessionPickerServings = 99;
		api.choosePickedRecipe(r1);
		assert.match(api.pickerServingsError, /1 to 24/);
		assert.deepEqual(pickerEvents, ['bar-scroll:nearest', 'focus:true']);
		assert.equal(api.kitchen.meals.length, 3);

		// Stepper clamps cleanly to [1, 24] and clears error
		api.setSessionPickerServings('24');
		api.stepSessionPickerServings(1);
		assert.equal(api.sessionPickerServings, 24);
		api.setSessionPickerServings('1');
		api.stepSessionPickerServings(-1);
		assert.equal(api.sessionPickerServings, 1);

		// 4. Use recipe default resets session servings back to null so r2 schedules at its default yield of 6
		api.resetSessionPickerServings();
		assert.equal(api.sessionPickerServings, null);
		assert.equal(api.pickerServingsDraft, '');
		api.choosePickedRecipe(r2);
		assert.equal(api.kitchen.meals.length, 4);
		assert.equal(api.kitchen.meals[3]?.servings, 6);

		// 5. Session isolation: changing user or household resets sessionPickerServings and closes weekServingsOpen
		api.openRecipePicker({ date: d3, slot: 'Dinner' });
		api.setSessionPickerServings('5');
		api.modal = '';
		api.weekServingsOpen = true;
		api.user = {
			id: 'u-1',
			email: 'chef@example.com',
			name: 'Chef',
			householdId: 'hh-1'
		};
		svelteClient.flush();
		assert.equal(api.sessionPickerServings, null);
		assert.equal(api.weekServingsOpen, false);

		api.setSessionPickerServings('6');
		api.user = {
			id: 'u-1',
			email: 'chef@example.com',
			name: 'Chef',
			householdId: 'hh-2'
		};
		svelteClient.flush();
		assert.equal(api.sessionPickerServings, null);
	} finally {
		harness.dispose();
	}

	// 6. SSR verification: slot picker renders Servings for planned meals bar & Recipe yields metadata, while non-slot picker omits them
	const { html: slotPickerHtml } = renderPlannerHtml((ssrApi) => {
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		ssrApi.page = 'planner';
		ssrApi.openRecipePicker({ date: ssrApi.dateKey(tomorrow), slot: 'Dinner' });
		ssrApi.setSessionPickerServings('4');
	});
	assert.match(slotPickerHtml, /Servings for planned meals/);
	assert.match(slotPickerHtml, /Use recipe default/);
	assert.match(slotPickerHtml, /Planning Dinner · /);
	assert.match(slotPickerHtml, /Recipe yields \d+/);

	const { html: regularPickerHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		ssrApi.openRecipePicker();
	});
	assert.doesNotMatch(regularPickerHtml, /Servings for planned meals/);
	assert.doesNotMatch(regularPickerHtml, /Recipe yields \d+/);
});

test('Set week servings popover batch-updates visible week meals, reconciles shopping, supports mergeKitchenUndo, and preserves >24 single-meal modal edits', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const curry = makeRecipe('r-curry', 'Chickpea Curry');
		curry.servings = 2;
		curry.ingredients = [{ name: 'chickpeas', quantity: 1, unit: 'can' }];
		const soup = makeRecipe('r-soup', 'Tomato Soup');
		soup.servings = 2;
		soup.ingredients = [{ name: 'tomatoes', quantity: 400, unit: 'g' }];

		const monday = api.dateKey(api.week[0]);
		const wednesday = api.dateKey(api.week[2]);
		const thursday = api.dateKey(api.week[3]);
		const friday = api.dateKey(api.week[4]);
		const nextMondayDate = new Date(api.week[0]);
		nextMondayDate.setDate(nextMondayDate.getDate() + 7);
		const nextMonday = api.dateKey(nextMondayDate);

		let initial: AppState = {
			...dataMod.createNewUserState(),
			recipes: [curry, soup],
			pantry: [],
			meals: [
				{
					id: 'm-mon',
					date: monday,
					slot: 'Dinner',
					recipeId: curry.id,
					servings: 2,
					sample: true
				},
				{
					id: 'm-wed',
					date: wednesday,
					slot: 'Lunch',
					recipeId: soup.id,
					servings: 2
				},
				{
					id: 'm-thu-cooked',
					date: thursday,
					slot: 'Dinner',
					recipeId: curry.id,
					servings: 2,
					completedAt: `${thursday}T18:00:00.000Z`
				},
				{
					id: 'm-fri-note',
					date: friday,
					slot: 'Dinner',
					note: 'Pizza night'
				},
				{
					id: 'm-next-mon',
					date: nextMonday,
					slot: 'Dinner',
					recipeId: curry.id,
					servings: 2
				}
			],
			shopping: []
		};
		initial = workflowsMod.shopMealPlanScope(initial, `week:${monday}`).state;
		api.kitchen = initial;
		api.page = 'planner';

		// 1. Mutual exclusion between Date range and Set week servings popovers
		api.toggleShoppingRangePicker();
		assert.equal(api.shoppingRangeOpen, true);
		api.toggleWeekServingsPicker();
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(api.weekServingsOpen, true);
		assert.equal(api.uncompletedVisibleWeekMealCount, 2);

		// 2. Validation focuses #week-servings-input when out of 1..24 range
		let focusedInvalidId = '';
		const mockWeekInput = {
			id: 'week-servings-input',
			focus: () => {
				focusedInvalidId = 'week-servings-input';
			},
			closest: (sel: string) => (sel === '#planner-week-servings' ? {} : null)
		};
		api.setWeekServingsFormEl({
			querySelector: (sel: string) =>
				sel.includes('aria-invalid') ? (mockWeekInput as unknown as Element) : null,
			contains: (node: unknown) => node === mockWeekInput
		} as unknown as HTMLFormElement);

		api.weekServingsDraft = 30;
		await api.submitWeekServings();
		assert.match(api.weekServingsError, /1 to 24/);
		assert.equal(focusedInvalidId, 'week-servings-input');
		assert.equal(api.weekServingsOpen, true);

		// 3. Applying 4 servings updates the 2 uncompleted recipe meals, skips cooked & note & next week, and updates active shopping list
		api.applyWeekServingsPreset(4);
		await api.submitWeekServings();
		assert.equal(api.weekServingsOpen, false);
		assert.match(api.toast, /Updated 2 planned meals to 4 servings\./);

		const mealsAfter = new Map(api.kitchen.meals.map((m) => [m.id, m]));
		assert.equal(mealsAfter.get('m-mon')?.servings, 4);
		assert.equal(mealsAfter.get('m-mon')?.sample, undefined);
		assert.equal(mealsAfter.get('m-wed')?.servings, 4);
		assert.equal(mealsAfter.get('m-thu-cooked')?.servings, 2);
		assert.equal(mealsAfter.get('m-fri-note')?.servings, undefined);
		assert.equal(mealsAfter.get('m-next-mon')?.servings, 2);

		assert.equal(
			api.kitchen.shopping.find((i) => i.sourceKey === `week:${monday}` && i.name === 'chickpeas')
				?.quantity,
			2
		);
		assert.equal(
			api.kitchen.shopping.find((i) => i.sourceKey === `week:${monday}` && i.name === 'tomatoes')
				?.quantity,
			800
		);

		// 4. Disjoint pantry edit before clicking Undo is preserved by mergeKitchenUndo while meals & shopping revert!
		api.kitchen = workflowsMod.addPantryItems(api.kitchen, [
			{ name: 'olive oil', quantity: 1, unit: 'bottle', category: 'Pantry' }
		]);
		api.runToastAction();
		const mealsReverted = new Map(api.kitchen.meals.map((m) => [m.id, m]));
		assert.equal(mealsReverted.get('m-mon')?.servings, 2);
		assert.equal(mealsReverted.get('m-mon')?.sample, true);
		assert.equal(mealsReverted.get('m-wed')?.servings, 2);
		assert.equal(
			api.kitchen.pantry.some((item) => item.name === 'olive oil'),
			true
		);
		assert.equal(
			api.kitchen.shopping.find((i) => i.sourceKey === `week:${monday}` && i.name === 'chickpeas')
				?.quantity,
			1
		);
		assert.equal(
			api.kitchen.shopping.find((i) => i.sourceKey === `week:${monday}` && i.name === 'tomatoes')
				?.quantity,
			400
		);

		// 5. Conflicting edit on a rescaled meal blocks Undo cleanly with KITCHEN_CHANGED_MESSAGE, and Edit planned meal still supports >24 servings
		api.toggleWeekServingsPicker();
		api.applyWeekServingsPreset(6);
		await api.submitWeekServings();
		const batchUndoToast = api.toast;
		assert.match(batchUndoToast, /Updated 2 planned meals to 6 servings\./);

		// Directly mutate m-wed to 120 servings (simulating Edit planned meal / concurrent change) while keeping batch Undo callback test
		api.toggleWeekServingsPicker();
		api.applyWeekServingsPreset(8);
		await api.submitWeekServings();
		api.kitchen = workflowsMod.upsertMeal(api.kitchen, {
			...api.kitchen.meals.find((m) => m.id === 'm-wed')!,
			servings: 120
		});
		assert.equal(api.kitchen.meals.find((m) => m.id === 'm-wed')?.servings, 120);
		api.runToastAction();
		assert.equal(api.toast, plannerMod.KITCHEN_CHANGED_MESSAGE);
		assert.equal(api.kitchen.meals.find((m) => m.id === 'm-wed')?.servings, 120);

		// 6. Escape inside #planner-week-servings closes the popover and restores focus to Set week servings toggle button
		let toggleFocused = 0;
		let togglePreventScroll: boolean | undefined;
		api.setWeekServingsToggleEl({
			focus: (opts?: FocusOptions) => {
				toggleFocused++;
				togglePreventScroll = opts?.preventScroll;
			}
		} as unknown as HTMLButtonElement);
		api.toggleWeekServingsPicker();
		api.notify('Meal updated.', () => {}, 'Undo');
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			target: mockWeekInput,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.weekServingsOpen, false);
		assert.equal(api.toast, 'Meal updated.');
		assert.equal(toggleFocused, 1);
		assert.equal(togglePreventScroll, true);

		// 7. Submitting updated and unchanged week servings restores focus to Set week servings toggle button
		toggleFocused = 0;
		togglePreventScroll = undefined;
		api.toggleWeekServingsPicker();
		api.applyWeekServingsPreset(4);
		await api.submitWeekServings();
		assert.equal(api.weekServingsOpen, false);
		assert.equal(toggleFocused, 1);
		assert.equal(togglePreventScroll, true);

		// Re-submitting the same servings (unchanged) closes the popover and restores focus
		toggleFocused = 0;
		togglePreventScroll = undefined;
		api.toggleWeekServingsPicker();
		api.applyWeekServingsPreset(4);
		await api.submitWeekServings();
		assert.equal(api.weekServingsOpen, false);
		assert.match(api.toast, /already set to 4 servings/);
		assert.equal(toggleFocused, 1);
		assert.equal(togglePreventScroll, true);

		// 8. Week navigation closes an open week servings popover and clears stale errors without stealing focus
		toggleFocused = 0;
		api.toggleWeekServingsPicker();
		api.weekServingsDraft = 30;
		await api.submitWeekServings();
		assert.equal(api.weekServingsOpen, true);
		assert.match(api.weekServingsError, /1 to 24/);
		api.stepWeek(1);
		assert.equal(api.weekServingsOpen, false);
		assert.equal(api.weekServingsError, '');
		assert.equal(toggleFocused, 0);

		// On a week with no uncompleted meals, submitting no-meals keeps the popover open
		api.stepWeek(1);
		api.toggleWeekServingsPicker();
		api.applyWeekServingsPreset(4);
		await api.submitWeekServings();
		assert.equal(api.weekServingsOpen, true);
		assert.match(api.toast, /Plan a meal in this week first/);
		assert.equal(toggleFocused, 0);

		// showCurrentWeek closes the open popover and clears any stale error without stealing focus
		api.weekServingsDraft = 30;
		await api.submitWeekServings();
		assert.match(api.weekServingsError, /1 to 24/);
		api.showCurrentWeek();
		assert.equal(api.weekServingsOpen, false);
		assert.equal(api.weekServingsError, '');
		assert.equal(toggleFocused, 0);
	} finally {
		harness.dispose();
	}

	// 7. SSR toolbar button and open popover render accessible controls
	const { html: closedToolbarHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
	});
	assert.match(closedToolbarHtml, /Set week servings/);
	assert.doesNotMatch(closedToolbarHtml, /id="planner-week-servings"/);

	const { html: openPopoverHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		ssrApi.toggleWeekServingsPicker();
	});
	assert.match(openPopoverHtml, /id="planner-week-servings"/);
	assert.match(openPopoverHtml, /aria-controls="planner-week-servings"/);
	assert.match(openPopoverHtml, /Servings per planned meal/);
	assert.match(openPopoverHtml, /Apply to week/);
});

test('reopenCookedMeal enforces requireActiveHouseholdSession when locked, restores 500 g deductions + retired purchases, guards Undo on pantry/shopping changes, and preserves deductPantry = false default', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';
		const now = new Date();
		const todayKey = api.dateKey(now);
		const weekKey = `week:${workflowsMod.weekStartForDate(todayKey)}`;

		const pasta = makeRecipe('r-rigatoni', 'Rigatoni al Forno');
		pasta.saved = true;
		pasta.servings = 2;
		pasta.ingredients = [
			{ name: 'rigatoni', quantity: 500, unit: 'g' },
			{ name: 'tomato passata', quantity: 500, unit: 'g' }
		];

		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [pasta],
			pantry: [
				{ id: 'lot-rigatoni', name: 'rigatoni', quantity: 1_000, unit: 'g', category: 'Grains' }
			],
			meals: [
				{
					id: 'm-rigatoni',
					date: todayKey,
					slot: 'Dinner',
					recipeId: pasta.id,
					servings: 2
				}
			],
			shopping: [
				{
					id: 'chk-passata',
					name: 'tomato passata',
					quantity: 500,
					unit: 'g',
					checked: true,
					sourceKey: weekKey,
					requirementKey: 'tomato passata::mass'
				}
			]
		};

		// openCookDialog preserves deductPantry = false by default
		api.openCookDialog(api.kitchen.meals[0]!);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		api.leftoverServings = 0;
		await api.markMealCooked();

		assert.equal(api.kitchen.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 500);
		assert.equal(
			api.kitchen.shopping.some((s) => s.id === 'chk-passata'),
			false
		);
		const cookedSnapshot = JSON.parse(JSON.stringify(api.kitchen.meals[0]!)) as Meal;
		assert.ok(cookedSnapshot.completedAt);

		// Calling reopenCookedMeal while householdLocked is true leaves kitchen.meals unchanged and opens session recovery
		api.user = {
			id: 'u-locked',
			name: 'Ada',
			email: 'ada@example.com',
			householdId: 'h-locked'
		};
		api.sessionExpired = true;
		assert.equal(api.householdLocked, true);
		const mealsBeforeLockedAttempt = api.kitchen.meals;
		api.reopenCookedMeal(api.kitchen.meals[0]!);
		assert.equal(api.kitchen.meals, mealsBeforeLockedAttempt);
		assert.equal(api.kitchen.meals[0]?.completedAt, cookedSnapshot.completedAt);
		assert.equal(api.kitchen.pantry[0]?.quantity, 500);
		assert.equal(api.modal, 'auth');

		// Unlock session and reopen: restores 1,000 g rigatoni and 500 g checked passata with zero unchecked deficits
		api.sessionExpired = false;
		api.user = null;
		api.modal = '';
		api.reopenCookedMeal(api.kitchen.meals[0]!);
		assert.equal(api.toast, 'Meal reopened.');
		assert.equal(api.kitchen.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 1_000);
		assert.equal(
			api.kitchen.shopping.find((s) => s.id === 'chk-passata' && s.checked)?.quantity,
			500
		);
		assert.equal(
			api.kitchen.shopping.some((s) => !s.checked),
			false
		);

		// Mutating pantry after reopen blocks Undo with KITCHEN_CHANGED_MESSAGE
		const stalePantryUndo = api.toastUndo;
		assert.ok(stalePantryUndo);
		api.kitchen = {
			...api.kitchen,
			pantry: api.kitchen.pantry.map((lot) => ({ ...lot, quantity: 950 }))
		};
		stalePantryUndo();
		assert.equal(
			api.toast,
			'Your kitchen changed again. Review the current values before editing.'
		);
		assert.equal(api.kitchen.meals[0]?.completedAt, undefined);

		// Restore lot to 1,000 g, edit meal (invalidating undoCookCompletion), and re-cook with deductPantry: true -> leaves 500 g
		api.kitchen = {
			...api.kitchen,
			pantry: api.kitchen.pantry.map((lot) => ({ ...lot, quantity: 1_000 }))
		};
		api.editPlannedMeal(api.kitchen.meals[0]!);
		api.mealNote = 'With fresh basil';
		api.saveMealChanges();
		api.openCookDialog(api.kitchen.meals[0]!);
		assert.equal(api.deductPantry, false);
		api.deductPantry = true;
		await api.markMealCooked();
		assert.equal(api.kitchen.pantry.find((p) => p.id === 'lot-rigatoni')?.quantity, 500);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('meal-plan notes are included in share text and iCalendar exports, enable toolbar exports on note-only weeks, and are editable on recipe dialogs with Undo', async () => {
	const encoder = new TextEncoder();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	const chicken = {
		...makeRecipe('r-lemon-chicken', 'Lemon-herb chicken & crispy potatoes'),
		time: 40,
		description: 'Crispy skin, bright herbs.',
		source: 'https://recipes.example.com/lemon-chicken'
	};
	const soup = makeRecipe('r-tomato-soup', 'Roasted Tomato Soup');
	const recipes = [chicken, soup];

	// 1. Pure planner helpers: note-only week skips blank/completed/unscheduled/orphaned entries and exports standalone notes
	const noteOnlyMeals: Meal[] = [
		{ id: 'n-blank', date: '2026-12-07', slot: 'Breakfast', note: '   ' },
		{
			id: 'n-completed',
			date: '2026-12-07',
			slot: 'Lunch',
			note: 'Done note',
			completedAt: '2026-12-07T12:00:00.000Z'
		},
		{ id: 'n-unscheduled', date: '2026-12-07', slot: 'Unscheduled', note: 'Ignored log' },
		{
			id: 'n-orphaned-recipe',
			date: '2026-12-07',
			slot: 'Dinner',
			recipeId: 'r-deleted',
			servings: 2,
			note: 'Should not export when recipe was deleted'
		},
		{
			id: 'n-dinner',
			date: '2026-12-08',
			slot: 'Dinner',
			note: '  Thai takeout; extra lime, peanut\\sauce 🥘  '
		},
		{
			id: 'n-breakfast',
			date: '2026-12-08',
			slot: 'Breakfast',
			note: 'Coffee & croissants'
		}
	];
	const noteOnlyScheduled = scheduledMealsForWeek({
		weekStart: '2026-12-07',
		meals: noteOnlyMeals,
		recipes
	});
	assert.equal(noteOnlyScheduled.length, 2);
	assert.equal(noteOnlyScheduled[0]?.slot, 'Breakfast');
	assert.equal(noteOnlyScheduled[0]?.recipe, undefined);
	assert.equal(noteOnlyScheduled[0]?.servings, undefined);
	assert.equal(noteOnlyScheduled[0]?.title, 'Coffee & croissants');
	assert.equal(noteOnlyScheduled[0]?.note, 'Coffee & croissants');
	assert.equal(noteOnlyScheduled[1]?.slot, 'Dinner');
	assert.equal(noteOnlyScheduled[1]?.title, 'Thai takeout; extra lime, peanut\\sauce 🥘');

	const noteOnlyShare = formatMealPlanShareText({
		weekStart: '2026-12-07',
		meals: noteOnlyMeals,
		recipes
	});
	assert.equal(
		noteOnlyShare,
		[
			'Meal plan · Dec 7 – 13, 2026',
			[
				'Tuesday, Dec 8',
				'- Breakfast: Coffee & croissants',
				'- Dinner: Thai takeout; extra lime, peanut\\sauce 🥘'
			].join('\n')
		].join('\n\n')
	);

	// 2. Mixed week: recipe meal with note, recipe meal without note, and standalone note
	const longUtf8Note = `Defrost chicken thighs; double pan sauce, serve with salad — ${'🥘é日'.repeat(20)}`;
	const mixedMeals: Meal[] = [
		...noteOnlyMeals,
		{
			id: 'm-mon-dinner',
			date: '2026-12-07',
			slot: 'Dinner',
			recipeId: chicken.id,
			servings: 2,
			note: `  ${longUtf8Note}  `
		},
		{
			id: 'm-wed-lunch',
			date: '2026-12-09',
			slot: 'Lunch',
			recipeId: soup.id,
			servings: 1,
			note: '   '
		}
	];
	const mixedShare = formatMealPlanShareText({
		weekStart: '2026-12-07',
		meals: mixedMeals,
		recipes
	});
	assert.equal(
		mixedShare,
		[
			'Meal plan · Dec 7 – 13, 2026',
			[
				'Monday, Dec 7',
				`- Dinner: Lemon-herb chicken & crispy potatoes (2 servings) — ${longUtf8Note}`
			].join('\n'),
			[
				'Tuesday, Dec 8',
				'- Breakfast: Coffee & croissants',
				'- Dinner: Thai takeout; extra lime, peanut\\sauce 🥘'
			].join('\n'),
			['Wednesday, Dec 9', '- Lunch: Roasted Tomato Soup (1 serving)'].join('\n')
		].join('\n\n')
	);

	const mixedIcs = formatMealPlanIcs({
		weekStart: '2026-12-07',
		meals: mixedMeals,
		recipes,
		dtstamp: '2026-12-06T08:15:30.000Z'
	});
	assert.equal(mixedIcs.endsWith('\r\n'), true);
	for (const rawLine of mixedIcs.slice(0, -2).split('\r\n')) {
		const bytes = encoder.encode(rawLine);
		assert.ok(bytes.byteLength <= 75, `line exceeded 75 octets: ${bytes.byteLength}`);
		assert.equal(decoder.decode(bytes), rawLine);
	}
	const unfoldedMixed = mixedIcs.replace(/\r\n /g, '').trimEnd().split('\r\n');
	assert.equal(unfoldedMixed.filter((l) => l === 'BEGIN:VEVENT').length, 4);
	assert.equal(
		unfoldedMixed.includes('SUMMARY:Dinner: Thai takeout\\; extra lime\\, peanut\\\\sauce 🥘'),
		true
	);
	assert.equal(
		unfoldedMixed.includes('DESCRIPTION:Note: Thai takeout\\; extra lime\\, peanut\\\\sauce 🥘'),
		true
	);
	assert.equal(
		unfoldedMixed.includes(
			`DESCRIPTION:2 servings\\nTime: 40 min\\nCrispy skin\\, bright herbs.\\nSource: https://recipes.example.com/lemon-chicken\\nNote: ${escapeIcsText(longUtf8Note)}`
		),
		true
	);
	const soupDesc = unfoldedMixed.find((line) => line.startsWith('DESCRIPTION:1 serving'));
	assert.ok(soupDesc, 'expected DESCRIPTION line for Roasted Tomato Soup');
	assert.equal(soupDesc.includes('Note:'), false);

	// 3. SSR: toolbar export buttons are enabled on note-only weeks, and recipe dialogs expose optional Note field + helper copy
	const noteOnlyWeekRender = renderPlannerHtml((api) => {
		const mondayKey = api.dateKey(api.week[0]);
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [chicken],
			meals: [{ id: 'note-only-1', date: mondayKey, slot: 'Dinner', note: 'Thai takeout' }]
		};
	});
	const noteShareBtn = noteOnlyWeekRender.html.match(
		/<button[^>]*aria-label="(Share meal plan, [^"]+)"[^>]*>/
	);
	const noteExportBtn = noteOnlyWeekRender.html.match(
		/<button[^>]*aria-label="(Export calendar, [^"]+)"[^>]*>/
	);
	assert.ok(noteShareBtn);
	assert.ok(noteExportBtn);
	assert.equal(noteShareBtn[0].includes('disabled'), false);
	assert.equal(noteExportBtn[0].includes('disabled'), false);

	const scheduleDialogRender = renderPlannerHtml(
		(api) => {
			api.kitchen = { ...dataMod.createNewUserState(), recipes: [chicken], meals: [] };
			api.planRecipe(chicken);
		},
		undefined,
		{ withFormField: true }
	);
	assert.match(scheduleDialogRender.html, /<h2>Schedule a recipe<\/h2>/);
	assert.match(scheduleDialogRender.html, /id="plan-note"/);
	assert.match(
		scheduleDialogRender.html,
		/Optional note up to 200 characters, such as prep reminders or side dishes\./
	);

	const editDialogRender = renderPlannerHtml(
		(api) => {
			const mondayKey = api.dateKey(api.week[0]);
			const planned: Meal = {
				id: 'm-edit-ssr',
				date: mondayKey,
				slot: 'Dinner',
				recipeId: chicken.id,
				servings: 2,
				note: 'Defrost chicken thighs'
			};
			api.kitchen = { ...dataMod.createNewUserState(), recipes: [chicken], meals: [planned] };
			api.editPlannedMeal(planned);
		},
		undefined,
		{ withFormField: true }
	);
	assert.match(editDialogRender.html, /<h2>Edit planned meal<\/h2>/);
	assert.match(editDialogRender.html, /id="edit-meal-note"/);
	assert.match(editDialogRender.html, /value="Defrost chicken thighs"/);
	assert.match(
		editDialogRender.html,
		/Optional note up to 200 characters, such as prep reminders or side dishes\./
	);

	// 4. Reactive runtime: note-only Basil export actions + scheduling, editing, clearing, validating, and undoing recipe meal notes
	const harness = createReactivePlanner();
	try {
		const { api, downloads, navigatorState } = harness;
		const todayKey = api.dateKey(new Date());
		const mondayKey = api.dateKey(api.week[0]);

		// Note-only week Basil share-plan and export-calendar succeed instead of empty-week warning
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [chicken],
			meals: [{ id: 'n-visible', date: mondayKey, slot: 'Dinner', note: 'Dinner at Sam’s' }]
		};
		let copiedPlan = '';
		navigatorState.clipboard = {
			writeText: async (text) => {
				copiedPlan = text;
			}
		};
		await api.applyButler([{ type: 'ui', action: 'share-plan' }], JSON.stringify(api.kitchen));
		await new Promise((resolve) => setImmediate(resolve));
		assert.match(copiedPlan, /- Dinner: Dinner at Sam’s/);
		assert.equal(api.toast, 'Meal plan copied.');

		await api.applyButler([{ type: 'ui', action: 'export-calendar' }], JSON.stringify(api.kitchen));
		assert.equal(downloads.length, 1);
		assert.match(downloads[0]!.content, /SUMMARY:Dinner: Dinner at Sam’s\r\n/);
		assert.match(downloads[0]!.content, /DESCRIPTION:Note: Dinner at Sam’s\r\n/);

		// Schedule a recipe with an optional note (and verify >200-char rejection first)
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [chicken], meals: [] };
		api.planRecipe(chicken, 2, todayKey);
		await svelte.tick();
		assert.equal(api.modal, 'plan');
		assert.equal(api.planningNote, false);
		api.mealNote = 'x'.repeat(201);
		await api.addMeal();
		assert.equal(api.modal, 'plan');
		assert.equal(api.kitchen.meals.length, 0);
		assert.match(api.mealNoteError, /200 characters or fewer/);

		api.mealNote = '  Defrost chicken thighs  ';
		await api.addMeal();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.recipeId, chicken.id);
		assert.equal(api.kitchen.meals[0]?.note, 'Defrost chicken thighs');

		// Edit planned recipe meal: reject >200-char note, then update note and verify Undo
		api.editPlannedMeal(api.kitchen.meals[0]!);
		await svelte.tick();
		assert.equal(api.modal, 'editMeal');
		assert.equal(api.mealNote, 'Defrost chicken thighs');
		api.mealNote = 'y'.repeat(201);
		await api.saveMealChanges();
		assert.equal(api.modal, 'editMeal');
		assert.match(api.mealNoteError, /200 characters or fewer/);

		api.mealNote = '  Double pan sauce  ';
		await api.saveMealChanges();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals[0]?.note, 'Double pan sauce');
		api.toastUndo?.();
		assert.equal(api.kitchen.meals[0]?.note, 'Defrost chicken thighs');

		// Clear note on recipe meal and verify Undo restores it
		api.editPlannedMeal(api.kitchen.meals[0]!);
		api.mealNote = '   ';
		await api.saveMealChanges();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals[0]?.note, undefined);
		assert.equal('note' in api.kitchen.meals[0]!, false);
		api.toastUndo?.();
		assert.equal(api.kitchen.meals[0]?.note, 'Defrost chicken thighs');
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('planner recipe detail binds non-today scheduled meals, disambiguates same-day slots, binds single-meal shopping links, and supports inline reopen', async () => {
	// 1. Date-aware label helpers keep today wording and format non-today dates cleanly
	assert.equal(
		plannerMod.formatPlannedCookOptionLabel('Dinner', '2026-12-07', '2026-12-07'),
		'Complete today’s planned dinner'
	);
	assert.equal(
		plannerMod.formatPlannedCookOptionLabel('Dinner', '2026-12-08', '2026-12-07'),
		'Complete planned dinner for Tue, Dec 8'
	);
	assert.equal(
		plannerMod.formatPlannedCookSubject('Lunch', '2026-12-07', '2026-12-07'),
		'Today’s planned lunch'
	);
	assert.equal(
		plannerMod.formatPlannedCookSubject('Dinner', '2026-12-08', '2026-12-07'),
		'Planned dinner for Tue, Dec 8'
	);
	assert.equal(
		plannerMod.formatScheduledMealContext('2026-12-08', 'Dinner', 2, '2026-12-07'),
		'Scheduled · Tue, Dec 8 · Dinner · 2 servings'
	);
	assert.equal(
		plannerMod.formatScheduledMealContext('2026-12-07', 'Lunch', 1, '2026-12-07'),
		'Scheduled · Today · Lunch · 1 serving'
	);

	const harness = createReactivePlanner();
	const { api } = harness;
	try {
		const today = api.dateKey(new Date());
		const tomorrow = workflowsMod.addDaysToCalendarKey(today, 1);
		assert.ok(tomorrow);
		const tomorrowWeekStart = workflowsMod.weekStartForDate(tomorrow);
		const tomorrowScopeKey = `week:${tomorrowWeekStart}`;

		const chicken: Recipe = {
			id: 'r-lemon-chicken',
			title: 'Lemon-herb chicken & crispy potatoes',
			description: 'Roast chicken with crispy potatoes.',
			image: '',
			time: 40,
			servings: 2,
			difficulty: 'Easy',
			cuisine: 'Mediterranean',
			tags: ['dinner'],
			ingredients: [{ name: 'yukon potatoes', quantity: 500, unit: 'g' }],
			steps: ['Roast chicken and potatoes.'],
			nutrition: {
				calories: 560,
				fat: 18,
				saturatedFat: 4,
				sodium: 480,
				carbs: 42,
				fiber: 5,
				sugar: 2,
				protein: 48
			},
			saved: true
		};

		const tomorrowDinner: Meal = {
			id: 'meal-tomorrow-dinner',
			date: tomorrow,
			slot: 'Dinner',
			recipeId: chicken.id,
			servings: 2
		};

		const baseKitchen: AppState = {
			...api.kitchen,
			recipes: [chicken],
			pantry: [],
			meals: [tomorrowDinner],
			shopping: [
				{
					id: 'shop-potatoes',
					name: 'yukon potatoes',
					quantity: 500,
					unit: 'g',
					category: 'Produce',
					checked: false,
					sourceKey: tomorrowScopeKey
				}
			]
		};
		api.kitchen = baseKitchen;

		// 2. Open non-today meal from planner: binds selectedMealId and preserves across Basil handoff
		api.openRecipeDetail(chicken.id, tomorrowDinner.servings, 'recipe', tomorrowDinner.id);
		assert.equal(api.selectedMealId, tomorrowDinner.id);
		assert.equal(api.selectedMeal?.id, tomorrowDinner.id);
		assert.equal(
			api.selectedMealDetail?.label,
			plannerMod.formatScheduledMealContext(tomorrow, 'Dinner', 2, today)
		);
		assert.equal(api.selectedMealDetail?.canReopen, false);

		api.askBasilFromRecipe(chicken, 2);
		assert.equal(api.selectedId, null);
		assert.equal(api.selectedMealId, null);
		api.restorePinnedButlerRecipe();
		assert.equal(api.selectedId, chicken.id);
		assert.equal(api.selectedMealId, tomorrowDinner.id);

		// 3. Render cook dialog for non-today meal: shows scheduled subtitle and date-aware checkbox
		const expectedDateLabel = plannerMod.formatPlannedMealDate(tomorrow);
		const nonTodayDialogRender = renderPlannerHtml((planner) => {
			planner.kitchen = JSON.parse(JSON.stringify(baseKitchen));
			planner.openRecipeDetail(chicken.id, tomorrowDinner.servings, 'recipe', tomorrowDinner.id);
			planner.openRecipeCookDialog(chicken, tomorrowDinner.servings);
		});
		assert.ok(
			nonTodayDialogRender.html.includes(`Scheduled · ${expectedDateLabel} · Dinner · 2 servings`)
		);
		assert.ok(nonTodayDialogRender.html.includes('id="cook-todays-plan"'));
		assert.ok(
			nonTodayDialogRender.html.includes(`Complete planned dinner for ${expectedDateLabel}`)
		);

		// 4. Stale non-today target blocks submit with date-aware error
		api.openRecipeCookDialog(chicken, 2);
		assert.equal(api.plannedCookMealId, tomorrowDinner.id);
		assert.equal(api.completeTodaysPlan, true);
		api.kitchen = {
			...api.kitchen,
			meals: api.kitchen.meals.map((m) =>
				m.id === tomorrowDinner.id ? { ...m, slot: 'Lunch' } : m
			)
		};
		await api.markMealCooked();
		assert.equal(api.modal, 'cookMeal');
		assert.match(
			api.cookPlanError,
			new RegExp(
				`Planned dinner for ${expectedDateLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} was moved`
			)
		);

		// Restore slot, complete non-today meal: updates slot in-place, retires weekly groceries, keeps bound for Reopen
		api.kitchen = JSON.parse(JSON.stringify(baseKitchen));
		api.openRecipeDetail(chicken.id, 2, 'recipe', tomorrowDinner.id);
		api.openRecipeCookDialog(chicken, 2);
		await api.markMealCooked();
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.id, tomorrowDinner.id);
		assert.equal(api.kitchen.meals[0]?.slot, 'Dinner');
		assert.ok(api.kitchen.meals[0]?.completedAt);
		assert.equal(
			api.kitchen.shopping.some((item) => !item.checked && item.sourceKey === tomorrowScopeKey),
			false
		);
		assert.equal(api.selectedMealId, tomorrowDinner.id);
		assert.equal(api.selectedMealDetail?.canReopen, true);
		assert.ok(api.selectedMealDetail?.cookedLabel?.startsWith('Cooked'));

		// 5. Inline reopen from RecipeDetail restores slot and weekly shopping groceries
		api.reopenCookedMeal(api.selectedMeal!);
		assert.equal(api.kitchen.meals[0]?.completedAt, undefined);
		assert.equal(api.selectedMealDetail?.canReopen, false);
		assert.equal(
			api.kitchen.shopping.some(
				(item) =>
					!item.checked && item.sourceKey === tomorrowScopeKey && item.name === 'yukon potatoes'
			),
			true
		);

		// 6. Single-meal ShoppingDishLink binds selectedMealId; multi-meal link omits mealId
		api.openRecipeDetail(null);
		assert.equal(api.selectedMealId, null);
		const singleDishAttr = workflowsMod.deriveShoppingItemAttribution(
			api.kitchen.shopping[0]!,
			new Map([[chicken.id, chicken]]),
			api.kitchen.meals
		);
		assert.equal(singleDishAttr.dishes[0]?.mealId, tomorrowDinner.id);
		api.openShoppingAttributionRecipe(singleDishAttr.dishes[0]!);
		assert.equal(api.selectedMealId, tomorrowDinner.id);
		api.openRecipeCookDialog(chicken, 2);
		assert.equal(api.plannedCookMealId, tomorrowDinner.id);
		api.closeDialog();

		// 7. Same-day slot disambiguation: opening today's Dinner binds to Dinner instead of Lunch
		const todayLunch: Meal = {
			id: 'meal-today-lunch',
			date: today,
			slot: 'Lunch',
			recipeId: chicken.id,
			servings: 2
		};
		const todayDinner: Meal = {
			id: 'meal-today-dinner',
			date: today,
			slot: 'Dinner',
			recipeId: chicken.id,
			servings: 4
		};
		api.kitchen = {
			...api.kitchen,
			meals: [todayLunch, todayDinner]
		};
		api.openRecipeDetail(chicken.id, todayDinner.servings, 'recipe', todayDinner.id);
		api.openRecipeCookDialog(chicken, todayDinner.servings);
		assert.equal(api.plannedCookMealId, todayDinner.id);
		await api.markMealCooked();
		assert.ok(api.kitchen.meals.find((m) => m.id === todayDinner.id)?.completedAt);
		assert.equal(api.kitchen.meals.find((m) => m.id === todayLunch.id)?.completedAt, undefined);

		// Opening without mealId (Discover/Saved) falls back to today's remaining uncompleted Lunch
		api.openRecipeDetail(chicken.id);
		assert.equal(api.selectedMealId, null);
		api.openRecipeCookDialog(chicken, 2);
		assert.equal(api.plannedCookMealId, todayLunch.id);
		api.closeDialog();
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('shopping scope bar aligns #shopping-scope-range validation, Escape priority, focus restoration, and expand focusHandoff', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const saturdayNow = new Date('2026-10-24T12:00:00Z');
		const stew = {
			...makeRecipe('r-scope-stew', 'Autumn Stew'),
			servings: 2,
			ingredients: [{ name: 'carrot', quantity: 2, unit: 'each' }]
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [stew],
			meals: [
				{ id: 'm-scope-1', date: '2026-10-24', slot: 'Dinner', recipeId: stew.id, servings: 2 },
				{ id: 'm-scope-2', date: '2026-10-28', slot: 'Dinner', recipeId: stew.id, servings: 2 }
			]
		};

		let toggleFocusCalls = 0;
		let togglePreventScroll: boolean | undefined;
		api.setShoppingRangeToggleEl({
			focus: (opts?: FocusOptions) => {
				toggleFocusCalls++;
				togglePreventScroll = opts?.preventScroll;
			}
		} as unknown as HTMLButtonElement);

		// 1. Escape inside #shopping-scope-range closes the picker and preserves an active Undo toast
		api.page = 'shopping';
		api.shoppingRangeStart = '2026-10-24';
		api.shoppingRangeEnd = '2026-10-28';
		api.shoppingRangeOpen = true;
		api.setShoppingRangeFormEl(undefined);
		api.notify('Item removed from list.', () => {}, 'Undo');
		assert.equal(api.toast, 'Item removed from list.');

		const mockScopeEndInput = {
			id: 'shopping-scope-end',
			closest: (selector: string) =>
				selector.includes('#shopping-scope-range') ? { id: 'shopping-scope-range' } : null
		};
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			target: mockScopeEndInput,
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(api.toast, 'Item removed from list.');
		assert.equal(toggleFocusCalls, 1);
		assert.equal(togglePreventScroll, true);

		// Escape outside #shopping-scope-range still dismisses the Undo toast first
		api.shoppingRangeOpen = true;
		api.handleWindowKeydown({
			key: 'Escape',
			defaultPrevented: false,
			target: { closest: () => null },
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.equal(api.toast, '');
		assert.equal(api.shoppingRangeOpen, true);
		assert.equal(toggleFocusCalls, 1);

		// 2. Valid submitShoppingRange on Shopping closes picker and restores focus to shoppingRangeToggleEl
		toggleFocusCalls = 0;
		togglePreventScroll = undefined;
		api.page = 'shopping';
		api.shoppingRangeOpen = true;
		api.shoppingRangeStart = '2026-10-24';
		api.shoppingRangeEnd = '2026-10-28';
		await api.submitShoppingRange(undefined, saturdayNow);
		assert.equal(api.page, 'shopping');
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(toggleFocusCalls, 1);
		assert.equal(togglePreventScroll, true);

		// 3. Valid submitShoppingRange on Planner navigates to Shopping without focusing the Planner toggle
		toggleFocusCalls = 0;
		api.page = 'planner';
		api.shoppingRangeOpen = true;
		api.shoppingRangeStart = '2026-10-24';
		api.shoppingRangeEnd = '2026-10-28';
		await api.submitShoppingRange(undefined, saturdayNow);
		assert.equal(api.page, 'shopping');
		assert.equal(api.shoppingRangeOpen, false);
		assert.equal(toggleFocusCalls, 0);
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}

	// 4. SSR per-field aria-invalid and max date bound on #shopping-scope-range
	const { html: endOnlyInvalidHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'shopping';
		ssrApi.shoppingRangeOpen = true;
		ssrApi.shoppingRangeStart = '2026-10-01';
		ssrApi.shoppingRangeEnd = '2026-11-01';
	});
	assert.doesNotMatch(endOnlyInvalidHtml, /id="shopping-scope-start"[^>]*aria-invalid="true"/);
	assert.match(endOnlyInvalidHtml, /id="shopping-scope-end"[^>]*aria-invalid="true"/);
	assert.match(endOnlyInvalidHtml, /id="shopping-scope-end"[^>]*max="2026-10-31"/);

	const { html: emptyStartHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'shopping';
		ssrApi.shoppingRangeOpen = true;
		ssrApi.shoppingRangeStart = '';
		ssrApi.shoppingRangeEnd = '2026-10-25';
	});
	assert.match(emptyStartHtml, /id="shopping-scope-start"[^>]*aria-invalid="true"/);
	assert.doesNotMatch(emptyStartHtml, /id="shopping-scope-end"[^>]*aria-invalid="true"/);
	assert.doesNotMatch(emptyStartHtml, /id="shopping-scope-end"[^>]*\bmax=/);

	// 5. ShoppingView wires scopeRangeFormEl binding and focusHandoff on .shopping-scope-expand
	const shoppingViewSrc = readFileSync('src/lib/components/ShoppingView.svelte', 'utf8');
	const pageSrc = readFileSync('src/routes/+page.svelte', 'utf8');
	assert.match(shoppingViewSrc, /id="shopping-scope-range"[\s\S]*?bind:this=\{scopeRangeFormEl\}/);
	assert.match(pageSrc, /bind:scopeRangeFormEl=\{shoppingRangeFormEl\}/);
	assert.match(
		shoppingViewSrc,
		/data-shopping-scope-expand[\s\S]*?\{@attach fromAction\(\s*focusHandoff,\s*\(\) => \(\{[\s\S]*?target:\s*'\.shopping-scope-picker-toggle'[\s\S]*?fallback:\s*'#kitchen-content'/
	);
});

test('reusable menus capture visible week, apply with keep/replace/guards, and undo with shopping refresh', () => {
	const baseState = dataMod.createNewUserState();
	const recipeA = baseState.recipes[0]!;
	const recipeB = baseState.recipes[1]!;

	const weekStart = '2026-12-07';
	const sourceMeals = [
		{ id: 'src-1', date: '2026-12-07', slot: 'Dinner', recipeId: recipeA.id, servings: 4 },
		{ id: 'src-2', date: '2026-12-09', slot: 'Lunch', note: 'Leftovers' },
		{ id: 'src-3', date: '2026-12-10', slot: 'Dinner', recipeId: recipeB.id, servings: 2 },
		{
			id: 'src-unsched',
			date: '2026-12-08',
			slot: 'Unscheduled',
			recipeId: recipeA.id,
			servings: 2
		}
	];

	const captured = plannerMod.captureWeekAsMenu({
		id: 'menu-weeknights',
		name: '  Weeknight Favorites  ',
		weekStart,
		meals: sourceMeals,
		recipes: baseState.recipes
	});
	assert.equal(captured.ok, true);
	if (!captured.ok) return;
	assert.equal(captured.menu.name, 'Weeknight Favorites');
	assert.equal(captured.menu.days, 3);
	assert.equal(captured.menu.items.length, 3);
	assert.deepEqual(
		captured.menu.items.map((item) => [item.dayOffset, item.slot, item.recipeId ?? item.note]),
		[
			[0, 'Dinner', recipeA.id],
			[2, 'Lunch', 'Leftovers'],
			[3, 'Dinner', recipeB.id]
		]
	);

	// Save, rename, and delete menu helpers
	const saved = plannerMod.saveMenuToState(baseState, captured.menu);
	assert.equal(saved.ok, true);
	if (!saved.ok) return;
	assert.equal(saved.state.menus?.length, 1);

	const renamed = plannerMod.renameMenuInState(saved.state, 'menu-weeknights', 'Fall Rotation');
	assert.equal(renamed.ok, true);
	if (!renamed.ok) return;
	assert.equal(renamed.state.menus?.[0]?.name, 'Fall Rotation');

	const deleted = plannerMod.deleteMenuFromState(renamed.state, 'menu-weeknights');
	assert.equal('menus' in deleted, false);

	// Restore deleted menu preserves original index, idempotency, and MAX_MENUS capacity
	const secondMenu = { ...captured.menu, id: 'menu-second', name: 'Sunday Prep' };
	const twoMenusState = plannerMod.saveMenuToState(renamed.state, secondMenu);
	assert.equal(twoMenusState.ok, true);
	if (!twoMenusState.ok) return;
	const afterFirstDeleted = plannerMod.deleteMenuFromState(twoMenusState.state, 'menu-weeknights');
	assert.deepEqual(
		afterFirstDeleted.menus?.map((m) => m.id),
		['menu-second']
	);
	const restoredFirst = plannerMod.restoreMenuToState(afterFirstDeleted, renamed.menu, 0);
	assert.equal(restoredFirst.ok, true);
	if (!restoredFirst.ok) return;
	assert.deepEqual(
		restoredFirst.state.menus?.map((m) => m.id),
		['menu-weeknights', 'menu-second']
	);
	// Idempotent when menu id is already present
	const restoredAgain = plannerMod.restoreMenuToState(restoredFirst.state, renamed.menu, 0);
	assert.equal(restoredAgain.ok, true);
	if (!restoredAgain.ok) return;
	assert.equal(restoredAgain.state.menus?.length, 2);
	// Enforces MAX_MENUS if another household member filled capacity before Undo
	const fullMenus = Array.from({ length: plannerMod.MAX_MENUS }, (_, i) => ({
		...captured.menu,
		id: `menu-cap-${i}`,
		name: `Menu ${i}`
	}));
	const atCapacityRestore = plannerMod.restoreMenuToState(
		{ ...baseState, menus: fullMenus },
		renamed.menu,
		0
	);
	assert.equal(atCapacityRestore.ok, false);

	// Apply with keep mode vs replace mode and active shopping scope refresh
	const targetWeekStart = '2026-12-14';
	const existingMeal = {
		id: 'existing-mon-dinner',
		date: '2026-12-14',
		slot: 'Dinner',
		recipeId: recipeB.id,
		servings: 2
	};
	const stateWithExisting = workflowsMod.refreshMealPlanScopes(
		{
			...saved.state,
			meals: [existingMeal],
			shopping: [
				{
					id: 'seed-scope',
					name: 'Placeholder',
					quantity: 1,
					unit: 'piece',
					checked: false,
					sourceKey: `week:${targetWeekStart}`
				}
			]
		},
		[`week:${targetWeekStart}`],
		new Date('2026-12-08T12:00:00Z')
	);

	let idSeq = 0;
	const keepResult = plannerMod.applyMenuToState(stateWithExisting, {
		menu: captured.menu,
		startDate: targetWeekStart,
		mode: 'keep',
		todayKey: '2026-12-08',
		now: new Date('2026-12-08T12:00:00Z'),
		createId: () => `applied-keep-${++idSeq}`
	});
	assert.equal(keepResult.ok, true);
	if (!keepResult.ok) return;
	assert.equal(keepResult.addedCount, 3);
	assert.equal(keepResult.replacedCount, 0);
	assert.equal(keepResult.state.meals.length, 4);
	assert.ok(keepResult.state.meals.some((m) => m.id === existingMeal.id));

	// Undo restores exact prior meals array and refreshes shopping scope
	const undone = plannerMod.undoAppliedMenu(
		keepResult.state,
		keepResult.undoSnapshot,
		new Date('2026-12-08T12:00:00Z')
	);
	assert.ok(undone);
	assert.deepEqual(undone.meals, stateWithExisting.meals);

	// Replace mode replaces colliding uncompleted slot
	const replaceResult = plannerMod.applyMenuToState(stateWithExisting, {
		menu: captured.menu,
		startDate: targetWeekStart,
		mode: 'replace',
		todayKey: '2026-12-08',
		now: new Date('2026-12-08T12:00:00Z'),
		createId: () => `applied-replace-${++idSeq}`
	});
	assert.equal(replaceResult.ok, true);
	if (!replaceResult.ok) return;
	assert.equal(replaceResult.addedCount, 3);
	assert.equal(replaceResult.replacedCount, 1);
	assert.equal(replaceResult.state.meals.length, 3);
	assert.equal(
		replaceResult.state.meals.some((m) => m.id === existingMeal.id),
		false
	);

	// Skips missing/deleted recipes while applying remaining entries
	const stateMissingRecipe = {
		...saved.state,
		recipes: saved.state.recipes.filter((r) => r.id !== recipeB.id)
	};
	const missingResult = plannerMod.applyMenuToState(stateMissingRecipe, {
		menu: captured.menu,
		startDate: targetWeekStart,
		mode: 'keep',
		todayKey: '2026-12-08',
		now: new Date('2026-12-08T12:00:00Z'),
		createId: () => `applied-missing-${++idSeq}`
	});
	assert.equal(missingResult.ok, true);
	if (!missingResult.ok) return;
	assert.equal(missingResult.addedCount, 2);
	assert.equal(missingResult.skippedMissingRecipes, 1);

	// Skips past dates before todayKey unless allowPastDates is true
	const partialPastResult = plannerMod.applyMenuToState(saved.state, {
		menu: captured.menu,
		startDate: '2026-12-07',
		mode: 'keep',
		todayKey: '2026-12-08',
		now: new Date('2026-12-08T12:00:00Z'),
		createId: () => `applied-past-${++idSeq}`
	});
	assert.equal(partialPastResult.ok, true);
	if (!partialPastResult.ok) return;
	assert.equal(partialPastResult.skippedPastDates, 1);
	assert.equal(partialPastResult.addedCount, 2);
	assert.ok(partialPastResult.state.meals.every((m) => m.date >= '2026-12-08'));

	// Rejects when applying would exceed MAX_MEALS before mutating state
	const capacityResult = plannerMod.applyMenuToState(stateWithExisting, {
		menu: captured.menu,
		startDate: targetWeekStart,
		mode: 'keep',
		todayKey: '2026-12-08',
		createId: () => `applied-cap-${++idSeq}`,
		maxMeals: 3
	});
	assert.equal(capacityResult.ok, false);
	if (capacityResult.ok) return;
	assert.equal(capacityResult.reason, 'capacity');
	assert.equal(capacityResult.error, plannerMod.MEAL_STORAGE_LIMIT_MESSAGE);
	assert.doesNotMatch(plannerMod.MEAL_STORAGE_LIMIT_MESSAGE, /proposal/i);
	assert.match(plannerMod.MEAL_STORAGE_LIMIT_MESSAGE, /meal plan/i);
	assert.equal(
		plannerMod.validatePlannerSlotPick({
			date: '2026-12-14',
			todayKey: '2026-12-08',
			mealCount: 3,
			maxMeals: 3
		}),
		plannerMod.MEAL_STORAGE_LIMIT_MESSAGE
	);
});

test('partial-week menus normalize dayOffset to 0 and applyMenuToState rebases legacy non-zero offsets', () => {
	const baseState = dataMod.createNewUserState();
	const recipeA = baseState.recipes[0]!;
	const recipeB = baseState.recipes[1]!;

	// Week of Mon 2026-12-07: meals only on Thu 2026-12-10 (offset 3) and Sat 2026-12-12 (offset 5)
	const captured = plannerMod.captureWeekAsMenu({
		id: 'menu-partial',
		name: 'Late-Week Dinners',
		weekStart: '2026-12-07',
		meals: [
			{ id: 'thu-1', date: '2026-12-10', slot: 'Dinner', recipeId: recipeA.id, servings: 4 },
			{ id: 'sat-1', date: '2026-12-12', slot: 'Dinner', recipeId: recipeB.id, servings: 2 }
		],
		recipes: baseState.recipes
	});
	assert.equal(captured.ok, true);
	if (!captured.ok) return;
	assert.equal(captured.menu.days, 2);
	assert.deepEqual(
		captured.menu.items.map((item) => [item.dayOffset, item.slot, item.recipeId]),
		[
			[0, 'Dinner', recipeA.id],
			[2, 'Dinner', recipeB.id]
		]
	);

	// Legacy saved menu with non-zero starting offsets (3 and 5) rebases onto startDate
	const legacyMenu: MealMenu = {
		id: 'menu-legacy',
		name: 'Legacy Weekend',
		days: 2,
		items: [
			{ dayOffset: 3, slot: 'Dinner', recipeId: recipeA.id, servings: 4 },
			{ dayOffset: 5, slot: 'Dinner', recipeId: recipeB.id, servings: 2 }
		]
	};
	let idSeq = 0;
	const appliedLegacy = plannerMod.applyMenuToState(baseState, {
		menu: legacyMenu,
		startDate: '2026-12-09',
		mode: 'keep',
		todayKey: '2026-12-09',
		now: new Date('2026-12-09T12:00:00Z'),
		createId: () => `legacy-${++idSeq}`
	});
	assert.equal(appliedLegacy.ok, true);
	if (!appliedLegacy.ok) return;
	assert.equal(appliedLegacy.addedCount, 2);
	assert.equal(appliedLegacy.skippedPastDates, 0);
	assert.deepEqual(
		appliedLegacy.state.meals.map((meal) => [meal.date, meal.recipeId]),
		[
			['2026-12-09', recipeA.id],
			['2026-12-11', recipeB.id]
		]
	);

	// Rebasing across valid entries still respects past-date protection
	const pastLegacy = plannerMod.applyMenuToState(baseState, {
		menu: legacyMenu,
		startDate: '2026-12-08',
		mode: 'keep',
		todayKey: '2026-12-09',
		now: new Date('2026-12-09T12:00:00Z'),
		createId: () => `legacy-past-${++idSeq}`
	});
	assert.equal(pastLegacy.ok, true);
	if (!pastLegacy.ok) return;
	assert.equal(pastLegacy.skippedPastDates, 1);
	assert.deepEqual(
		pastLegacy.state.meals.map((meal) => meal.date),
		['2026-12-10']
	);
});

test('menus panel clamps mid-week default start date to todayKey and pickRecipe renders inline menuApplyError', () => {
	const thursdayNow = new Date(2026, 11, 10, 12, 0, 0); // Thu 2026-12-10 (week starts Mon 2026-12-07)
	class FakeThursdayDate extends Date {
		constructor(...args: unknown[]) {
			if (args.length === 0) {
				super(thursdayNow.getTime());
			} else {
				super(...(args as [number]));
			}
		}
		static override now() {
			return thursdayNow.getTime();
		}
	}

	const baseState = dataMod.createNewUserState();
	const recipeA = baseState.recipes[0]!;
	const savedMenu: MealMenu = {
		id: 'menu-thu',
		name: 'Midweek Favorites',
		days: 2,
		items: [
			{ dayOffset: 0, slot: 'Dinner', recipeId: recipeA.id, servings: 4 },
			{ dayOffset: 1, slot: 'Lunch', note: 'Leftovers' }
		]
	};

	// 1. Mid-week SSR of #planner-menus-panel clamps start date to todayKey (2026-12-10)
	const { html: thursdayPanelHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.kitchen = { ...baseState, meals: [], menus: [savedMenu] };
		ssrApi.weekOffset = 0;
		ssrApi.menusPanelOpen = true;
	}, FakeThursdayDate);
	assert.match(
		thursdayPanelHtml,
		/id="menu-apply-start-date"[^>]*min="2026-12-10"[^>]*value="2026-12-10"/
	);
	assert.match(thursdayPanelHtml, />Apply to week<\/button>/);
	assert.doesNotMatch(thursdayPanelHtml, />Use visible week<\/button>/);
	assert.doesNotMatch(thursdayPanelHtml, />Use today<\/button>/);

	// 2. Touched start date on mid-week shows "Use today" reset button and "Apply menu" label
	const { html: thursdayTouchedHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.kitchen = { ...baseState, meals: [], menus: [savedMenu] };
		ssrApi.weekOffset = 0;
		ssrApi.menusPanelOpen = true;
		ssrApi.menuStartDateTouched = true;
		ssrApi.menuStartDateDraft = '2026-12-12';
	}, FakeThursdayDate);
	assert.match(thursdayTouchedHtml, /id="menu-apply-start-date"[^>]*value="2026-12-12"/);
	assert.match(thursdayTouchedHtml, />Use today<\/button>/);
	assert.match(thursdayTouchedHtml, />Apply menu<\/button>/);

	// 3. Future week defaults to that week's Monday (2026-12-14) and touched reset says "Use visible week"
	const { html: futureWeekHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.kitchen = { ...baseState, meals: [], menus: [savedMenu] };
		ssrApi.weekOffset = 1;
		ssrApi.menusPanelOpen = true;
	}, FakeThursdayDate);
	assert.match(
		futureWeekHtml,
		/id="menu-apply-start-date"[^>]*min="2026-12-10"[^>]*value="2026-12-14"/
	);
	const { html: futureTouchedHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.kitchen = { ...baseState, meals: [], menus: [savedMenu] };
		ssrApi.weekOffset = 1;
		ssrApi.menusPanelOpen = true;
		ssrApi.menuStartDateTouched = true;
		ssrApi.menuStartDateDraft = '2026-12-16';
	}, FakeThursdayDate);
	assert.match(futureTouchedHtml, />Use visible week<\/button>/);

	// 4. Behavioral harness: toggleMenusPanel + applySavedMenu on Thursday schedules starting 2026-12-10
	const harness = createReactivePlanner({ customDate: FakeThursdayDate });
	try {
		const api = harness.api;
		api.page = 'planner';
		api.weekOffset = 0;
		api.kitchen = { ...baseState, meals: [], menus: [savedMenu] };
		api.toggleMenusPanel(thursdayNow);
		assert.equal(api.menusPanelOpen, true);
		assert.equal(api.menuStartDateDraft, '2026-12-10');
		api.applySavedMenu(savedMenu, { now: thursdayNow });
		assert.equal(api.menuApplyError, '');
		assert.deepEqual(
			api.kitchen.meals.map((meal) => meal.date),
			['2026-12-10', '2026-12-11']
		);

		// 5. Failed menu apply inside pickRecipe keeps modal open and sets menuApplyError
		const deletedRecipeMenu: MealMenu = {
			id: 'menu-deleted',
			name: 'Deleted Recipes Only',
			days: 1,
			items: [{ dayOffset: 0, slot: 'Dinner', recipeId: 'missing-recipe-id', servings: 2 }]
		};
		api.kitchen = { ...baseState, meals: [], menus: [deletedRecipeMenu] };
		api.openRecipePicker({ date: '2026-12-10', slot: 'Dinner' });
		api.pickerTab = 'menus';
		api.applySavedMenu(deletedRecipeMenu, {
			startDate: '2026-12-10',
			closePicker: true,
			now: thursdayNow
		});
		assert.equal(api.modal, 'pickRecipe');
		assert.equal(api.menuApplyError, 'All recipes in this menu were deleted from your collection.');
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}

	// 6. SSR of pickRecipe Saved menus tab renders menuApplyError inside .picker-menus-panel with role="alert"
	const { html: pickerErrorHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.kitchen = { ...baseState, meals: [], menus: [savedMenu] };
		ssrApi.modal = 'pickRecipe';
		ssrApi.pickerTab = 'menus';
		ssrApi.menuApplyError = plannerMod.MEAL_STORAGE_LIMIT_MESSAGE;
	}, FakeThursdayDate);
	assert.match(
		pickerErrorHtml,
		/<div class="picker-menus-panel\b[^"]*"[^>]*>[\s\S]*?<p class="error" role="alert">Your meal plan reached the kitchen storage limit\. Remove some meals to make room first\.<\/p>/
	);
});

test('pickerQuery filters pre-ranked pickerBaseRecipes with zero rankRecipes or evaluateRecipeConflicts calls and refreshes on kitchen changes', () => {
	const chili = {
		...makeRecipe('r-chili', 'Smoky Chili'),
		cuisine: 'Mexican',
		tags: ['Weeknight', 'Spicy'],
		source: 'https://seriouseats.example/smoky-chili',
		sourceName: 'Serious Eats',
		ingredients: [{ name: 'black beans', quantity: 2, unit: 'can' }]
	};
	const cremeBrulee = {
		...makeRecipe('r-creme', 'Crème Brûlée'),
		cuisine: 'French',
		tags: ['Dessert'],
		ingredients: [{ name: 'heavy cream', quantity: 2, unit: 'cup' }]
	};
	const peanutNoodles = {
		...makeRecipe('r-peanut', 'Peanut Sesame Noodles'),
		cuisine: 'Thai',
		tags: ['Weeknight', 'Quick'],
		ingredients: [
			{ name: 'peanut butter', quantity: 3, unit: 'tbsp' },
			{ name: 'rice noodles', quantity: 8, unit: 'oz' }
		]
	};
	const hiddenRecipe = {
		...makeRecipe('r-hidden', 'Hidden Chili'),
		hidden: true
	};

	let rankCalls = 0;
	let conflictCalls = 0;
	let conflictMapCalls = 0;
	const instrumentedDiscovery = {
		...discoveryMod,
		rankRecipes: (...args: Parameters<typeof discoveryMod.rankRecipes>) => {
			rankCalls += 1;
			return discoveryMod.rankRecipes(...args);
		},
		evaluateRecipeConflicts: (...args: Parameters<typeof discoveryMod.evaluateRecipeConflicts>) => {
			conflictCalls += 1;
			return discoveryMod.evaluateRecipeConflicts(...args);
		},
		evaluateRecipeConflictsMap: (
			...args: Parameters<typeof discoveryMod.evaluateRecipeConflictsMap>
		) => {
			conflictMapCalls += 1;
			return discoveryMod.evaluateRecipeConflictsMap(...args);
		}
	};

	const harness = createReactivePlanner({
		moduleOverrides: { '#lib/discovery.ts': instrumentedDiscovery }
	});
	try {
		const { api } = harness;
		const savedChili = { ...chili, saved: true };
		const savedCreme = { ...cremeBrulee, saved: true };
		const savedPeanut = { ...peanutNoodles, saved: true };
		api.page = 'saved';
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [savedChili, savedCreme, savedPeanut, hiddenRecipe],
			pantry: [
				{ id: 'p-beans', name: 'black beans', quantity: 4, unit: 'can', category: 'Pantry' }
			],
			preferences: {
				...dataMod.createNewUserState().preferences,
				allergies: 'peanuts',
				savedFilters: [
					{
						id: 'sf-safe-weeknight',
						name: 'Safe Weeknight',
						tags: ['Weeknight'],
						hideConflictingRecipes: true
					},
					{
						id: 'sf-all-weeknight',
						name: 'All Weeknight',
						tags: ['Weeknight'],
						hideConflictingRecipes: false
					}
				]
			},
			meals: [],
			shopping: []
		};

		// Saved-filter counts (#453) and recipe list populate the shared recipeConflictReports map (#419) once.
		rankCalls = 0;
		conflictCalls = 0;
		conflictMapCalls = 0;
		assert.equal(api.savedFilterCounts.get('sf-safe-weeknight'), 1);
		assert.equal(api.savedFilterCounts.get('sf-all-weeknight'), 2);
		assert.equal(conflictMapCalls, 1);
		assert.equal(conflictCalls, 0);

		// Switching to Planner and opening the picker reuses the same shared recipeConflictReports map
		// without recomputing conflict reports, while computing pickerBaseRecipes once.
		api.page = 'planner';
		api.openRecipePicker();
		const initialIds = Array.from(api.rankedPickerRecipes, (r) => r.id);
		assert.deepEqual(initialIds, ['r-chili', 'r-creme', 'r-peanut']);
		assert.equal(rankCalls, 1);
		assert.equal(conflictMapCalls, 1);
		assert.equal(conflictCalls, 0);

		// Typing queries filters pickerBaseRecipes with zero ranking or conflict calls.
		const queries: Array<[string, string[]]> = [
			['c', ['r-chili', 'r-creme', 'r-peanut']],
			['chili', ['r-chili']],
			['creme', ['r-creme']],
			['weeknight', ['r-chili', 'r-peanut']],
			['seriouseats', ['r-chili']],
			['Thai takeout', []],
			['   ', ['r-chili', 'r-creme', 'r-peanut']],
			['', ['r-chili', 'r-creme', 'r-peanut']]
		];
		for (const [query, expectedIds] of queries) {
			api.pickerQuery = query;
			assert.deepEqual(
				Array.from(api.rankedPickerRecipes, (r) => r.id),
				expectedIds,
				`unexpected picker results for query "${query}"`
			);
		}
		assert.equal(rankCalls, 1, 'typing in pickerQuery must not call rankRecipes');
		assert.equal(conflictCalls, 0, 'typing in pickerQuery must not call evaluateRecipeConflicts');
		assert.equal(
			conflictMapCalls,
			1,
			'typing in pickerQuery must not recompute evaluateRecipeConflictsMap'
		);

		// Updating pantry refreshes pickerBaseRecipes without recomputing conflict reports.
		api.kitchen.pantry = [
			{ id: 'p-cream', name: 'heavy cream', quantity: 4, unit: 'cup', category: 'Dairy' }
		];
		const afterPantryIds = Array.from(api.rankedPickerRecipes, (r) => r.id);
		assert.equal(afterPantryIds[0], 'r-creme');
		assert.equal(rankCalls, 2);
		assert.equal(conflictMapCalls, 1);
		assert.equal(conflictCalls, 0);

		// Updating preferences refreshes both conflict reports and base ranking once.
		api.kitchen.preferences = {
			...api.kitchen.preferences,
			allergies: ''
		};
		assert.equal(api.rankedPickerRecipes.length, 3);
		assert.equal(rankCalls, 3);
		assert.equal(conflictMapCalls, 2);
		assert.equal(conflictCalls, 0);

		// Updating recipes refreshes both conflict reports and base ranking once.
		api.kitchen.recipes = [chili, cremeBrulee];
		assert.deepEqual(Array.from(api.rankedPickerRecipes, (r) => r.id).sort(), [
			'r-chili',
			'r-creme'
		]);
		assert.equal(rankCalls, 4);
		assert.equal(conflictMapCalls, 3);
		assert.equal(conflictCalls, 0);

		// Jump-to-date (#416) and random planner picker (#418) work against filtered
		// pre-ranked pickerBaseRecipes without triggering extra ranking or conflict calls.
		const targetDate = new Date();
		targetDate.setDate(targetDate.getDate() + 14);
		const targetKey = api.dateKey(targetDate);
		api.jumpToDate(targetKey);
		api.openRecipePicker({ date: targetKey, slot: 'Dinner' });
		api.pickerQuery = 'chili';
		assert.deepEqual(
			Array.from(api.rankedPickerRecipes, (r) => r.id),
			['r-chili']
		);
		api.pickRandomPlannerRecipe();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.kitchen.meals[0]?.date, targetKey);
		assert.equal(api.kitchen.meals[0]?.slot, 'Dinner');
		assert.equal(api.kitchen.meals[0]?.recipeId, 'r-chili');
		assert.equal(
			rankCalls,
			4,
			'jumpToDate and pickRandomPlannerRecipe must not trigger extra rankRecipes calls'
		);
		assert.equal(
			conflictCalls,
			0,
			'jumpToDate and pickRandomPlannerRecipe must not call evaluateRecipeConflicts'
		);
		assert.equal(
			conflictMapCalls,
			3,
			'jumpToDate and pickRandomPlannerRecipe must not recompute evaluateRecipeConflictsMap'
		);
	} finally {
		harness.dispose();
	}

	// SSR pickRecipe renders conflict badge and summary from shared recipeConflictReports
	// without invoking per-card evaluateRecipeConflicts.
	let ssrConflictCalls = 0;
	let ssrConflictMapCalls = 0;
	const expectedConflict = discoveryMod.evaluateRecipeConflicts(peanutNoodles, {
		diet: 'none',
		allergies: 'peanuts'
	});
	const { html } = renderPlannerHtml(
		(planner) => {
			planner.page = 'planner';
			planner.kitchen = {
				...dataMod.createNewUserState(),
				recipes: [chili, peanutNoodles, hiddenRecipe],
				preferences: {
					...dataMod.createNewUserState().preferences,
					allergies: 'peanuts'
				},
				meals: [],
				shopping: []
			};
			planner.openRecipePicker();
		},
		undefined,
		{
			withFormField: true,
			moduleOverrides: {
				'#lib/discovery.ts': {
					...discoveryMod,
					evaluateRecipeConflicts: (
						...args: Parameters<typeof discoveryMod.evaluateRecipeConflicts>
					) => {
						ssrConflictCalls += 1;
						return discoveryMod.evaluateRecipeConflicts(...args);
					},
					evaluateRecipeConflictsMap: (
						...args: Parameters<typeof discoveryMod.evaluateRecipeConflictsMap>
					) => {
						ssrConflictMapCalls += 1;
						return discoveryMod.evaluateRecipeConflictsMap(...args);
					}
				}
			}
		}
	);
	assert.equal(ssrConflictCalls, 0, 'picker modal should read cached conflict reports per card');
	assert.equal(ssrConflictMapCalls, 1, 'picker modal should compute conflict map once');
	assert.match(html, /class="pick-list\b/);
	assert.match(
		html,
		new RegExp(`<span class="conflict-pill\\b[^"]*">${expectedConflict.badge}</span>`)
	);
	assert.ok(
		html.includes(`${expectedConflict.summary} · Check labels`),
		'expected cached conflict summary in picker modal HTML'
	);
	assert.doesNotMatch(html, /Hidden Chili/);
	assert.match(
		rawPageSource,
		/\{#each rankedPickerRecipes as recipe \(recipe\.id\)\}/,
		'picker list must be keyed by recipe.id'
	);
});

test('deleteMenuWithUndo and undoDeletedMenu restore menus at their prior index and fail safely on conflicts', () => {
	const menuA = {
		id: 'menu-a',
		name: 'Weeknight Favorites',
		days: 5,
		items: [{ dayOffset: 0, slot: 'Dinner', note: 'Pasta' }]
	};
	const menuB = {
		id: 'menu-b',
		name: 'Summer Grill',
		days: 3,
		items: [{ dayOffset: 1, slot: 'Dinner', note: 'Burgers' }]
	};
	const menuC = {
		id: 'menu-c',
		name: 'Cozy Soups',
		days: 4,
		items: [{ dayOffset: 2, slot: 'Lunch', note: 'Tomato soup' }]
	};
	const base = dataMod.createInitialState();
	const stateWithThree = { ...base, menus: [menuA, menuB, menuC] };

	// Deleting a missing ID returns null snapshot and unchanged state
	const missing = plannerMod.deleteMenuWithUndo(stateWithThree, 'menu-missing');
	assert.equal(missing.undoSnapshot, null);
	assert.equal(missing.state, stateWithThree);

	// Deleting middle menu captures index 1 and restores at index 1
	const deletedMiddle = plannerMod.deleteMenuWithUndo(stateWithThree, 'menu-b');
	assert.ok(deletedMiddle.undoSnapshot);
	assert.equal(deletedMiddle.undoSnapshot.index, 1);
	assert.deepEqual(
		deletedMiddle.state.menus?.map((m) => m.id),
		['menu-a', 'menu-c']
	);

	// Mutating original menu item after capture does not corrupt snapshot
	menuB.items[0]!.note = 'Mutated';
	const restoredMiddle = plannerMod.undoDeletedMenu(
		deletedMiddle.state,
		deletedMiddle.undoSnapshot
	);
	assert.equal(restoredMiddle.ok, true);
	if (!restoredMiddle.ok) return;
	assert.deepEqual(
		restoredMiddle.state.menus?.map((m) => m.id),
		['menu-a', 'menu-b', 'menu-c']
	);
	assert.equal(restoredMiddle.state.menus?.[1]?.items[0]?.note, 'Burgers');
	assert.equal(restoredMiddle.menu.name, 'Summer Grill');

	// Deleting the sole menu omits `menus` and undo restores it
	const stateWithOne = { ...base, menus: [menuA] };
	const deletedLast = plannerMod.deleteMenuWithUndo(stateWithOne, 'menu-a');
	assert.equal('menus' in deletedLast.state, false);
	const restoredLast = plannerMod.undoDeletedMenu(deletedLast.state, deletedLast.undoSnapshot);
	assert.equal(restoredLast.ok, true);
	if (!restoredLast.ok) return;
	assert.deepEqual(
		restoredLast.state.menus?.map((m) => m.id),
		['menu-a']
	);

	// Fails safely when another device already recreated the same menu ID
	const duplicateResult = plannerMod.undoDeletedMenu(stateWithThree, deletedMiddle.undoSnapshot);
	assert.equal(duplicateResult.ok, false);
	if (duplicateResult.ok) return;
	assert.equal(duplicateResult.reason, 'duplicate');
	assert.match(duplicateResult.error, /already exists/i);

	// Fails safely when household is already at MAX_MENUS capacity
	const atCapacityResult = plannerMod.undoDeletedMenu(
		deletedMiddle.state,
		deletedMiddle.undoSnapshot,
		2
	);
	assert.equal(atCapacityResult.ok, false);
	if (atCapacityResult.ok) return;
	assert.equal(atCapacityResult.reason, 'capacity');
	assert.match(atCapacityResult.error, /already have 2 saved menus/i);

	// Fails safely for null/invalid snapshot
	const invalidResult = plannerMod.undoDeletedMenu(deletedMiddle.state, null);
	assert.equal(invalidResult.ok, false);
	if (invalidResult.ok) return;
	assert.equal(invalidResult.reason, 'invalid');
});

test('Clear week and Clear day bulk actions preserve cooked meals, reconcile shopping, support 3-way Undo, and toggle SSR disabled/visibility states', () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		api.page = 'planner';
		const monday = api.dateKey(api.week[0]!);
		const tuesday = api.dateKey(api.week[1]!);
		const wednesday = api.dateKey(api.week[2]!);
		const nextMondayDate = new Date(api.week[0]!);
		nextMondayDate.setDate(nextMondayDate.getDate() + 7);
		const nextMonday = api.dateKey(nextMondayDate);
		const fixedNow = new Date(`${monday}T12:00:00.000Z`);

		const pasta = makeRecipe('rec-pasta', 'Herb Lemon Pasta');
		pasta.servings = 2;
		pasta.ingredients = [{ name: 'spaghetti', quantity: 200, unit: 'g' }];
		const bowl = makeRecipe('rec-bowl', 'Roasted Veggie Bowl');
		bowl.servings = 2;
		bowl.ingredients = [{ name: 'chickpeas', quantity: 1, unit: 'can' }];

		let seeded: AppState = {
			...dataMod.createNewUserState(),
			recipes: [pasta, bowl],
			meals: [
				{ id: 'm-mon-pasta', date: monday, slot: 'Dinner', recipeId: 'rec-pasta', servings: 2 },
				{ id: 'm-mon-note', date: monday, slot: 'Lunch', note: 'Prep dressing' },
				{
					id: 'm-mon-cooked',
					date: monday,
					slot: 'Breakfast',
					recipeId: 'rec-pasta',
					servings: 2,
					completedAt: `${monday}T08:00:00.000Z`
				},
				{ id: 'm-tue-bowl', date: tuesday, slot: 'Lunch', recipeId: 'rec-bowl', servings: 2 },
				{
					id: 'm-wed-unscheduled',
					date: wednesday,
					slot: 'Unscheduled',
					recipeId: 'rec-bowl',
					servings: 2,
					completedAt: `${wednesday}T14:00:00.000Z`
				},
				{ id: 'm-next-mon', date: nextMonday, slot: 'Dinner', recipeId: 'rec-bowl', servings: 2 }
			]
		};
		seeded = workflowsMod.shopMealPlanScope(seeded, `week:${monday}`, fixedNow).state;
		api.kitchen = seeded;

		assert.equal(api.clearableVisibleWeekEntries.length, 3);

		// 1. Clear Monday removes Monday's planned meal and note, preserves cooked meal + Tuesday + Unscheduled + next week, and updates shopping
		api.clearPlannerDay(monday, fixedNow);
		assert.match(api.toast, /Cleared 1 planned meal and 1 note\./);
		assert.deepEqual(
			api.kitchen.meals.map((m) => m.id),
			['m-mon-cooked', 'm-tue-bowl', 'm-wed-unscheduled', 'm-next-mon']
		);
		assert.equal(
			api.kitchen.shopping.some((i) => i.sourceKey === `week:${monday}` && i.name === 'spaghetti'),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((i) => i.sourceKey === `week:${monday}` && i.name === 'chickpeas'),
			true
		);

		// 2. Disjoint pantry edit before Undo is preserved by mergeKitchenUndo while Monday's entries and shopping revert
		api.kitchen = workflowsMod.addPantryItems(api.kitchen, [
			{ name: 'sea salt', quantity: 1, unit: 'jar', category: 'Spices' }
		]);
		api.runToastAction();
		assert.equal(
			api.kitchen.meals.some((m) => m.id === 'm-mon-pasta'),
			true
		);
		assert.equal(
			api.kitchen.meals.some((m) => m.id === 'm-mon-note'),
			true
		);
		assert.equal(
			api.kitchen.pantry.some((i) => i.name === 'sea salt'),
			true
		);
		assert.equal(
			api.kitchen.shopping.some((i) => i.sourceKey === `week:${monday}` && i.name === 'spaghetti'),
			true
		);

		// 3. Clear week removes all 3 uncompleted scheduled entries across the visible week and reconciles shopping
		api.clearVisibleWeek(fixedNow);
		assert.match(api.toast, /Cleared 2 planned meals and 1 note\./);
		assert.deepEqual(
			api.kitchen.meals.map((m) => m.id),
			['m-mon-cooked', 'm-wed-unscheduled', 'm-next-mon']
		);
		assert.equal(api.clearableVisibleWeekEntries.length, 0);
		assert.equal(
			api.kitchen.shopping.some((i) => i.sourceKey === `week:${monday}`),
			false
		);

		// 4. Undo restores all cleared week entries and shopping items
		api.runToastAction();
		assert.equal(api.clearableVisibleWeekEntries.length, 3);
		assert.equal(
			api.kitchen.shopping.some((i) => i.sourceKey === `week:${monday}` && i.name === 'spaghetti'),
			true
		);
		assert.equal(
			api.kitchen.shopping.some((i) => i.sourceKey === `week:${monday}` && i.name === 'chickpeas'),
			true
		);

		// 5. Conflicting edit on a cleared meal blocks Undo cleanly with KITCHEN_CHANGED_MESSAGE
		api.clearPlannerDay(tuesday, fixedNow);
		api.kitchen = workflowsMod.upsertMeal(api.kitchen, {
			id: 'm-tue-bowl',
			date: tuesday,
			slot: 'Dinner',
			recipeId: 'rec-bowl',
			servings: 6
		});
		api.runToastAction();
		assert.equal(api.toast, plannerMod.KITCHEN_CHANGED_MESSAGE);
		assert.equal(api.kitchen.meals.find((m) => m.id === 'm-tue-bowl')?.servings, 6);

		// 6. Bulk clear composes with jumpToDate (#416) and pickRandomPlannerRecipe (#418)
		api.jumpToDate(nextMonday, fixedNow);
		assert.deepEqual(
			api.clearableVisibleWeekEntries.map((entry) => entry.meal.id),
			['m-next-mon']
		);
		api.openRecipePicker({ date: nextMonday, slot: 'Lunch' });
		api.pickRandomPlannerRecipe();
		assert.equal(api.clearableVisibleWeekEntries.length, 2);
		api.clearVisibleWeek(fixedNow);
		assert.equal(api.clearableVisibleWeekEntries.length, 0);
		assert.equal(
			api.kitchen.meals.some((m) => m.id === 'm-mon-pasta'),
			true
		);
		api.runToastAction();
		assert.equal(api.clearableVisibleWeekEntries.length, 2);
	} finally {
		harness.dispose();
	}

	// 6. SSR: Clear week is disabled and day Clear buttons are hidden when only cooked meals exist
	const { html: cookedOnlyHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		const monday = ssrApi.dateKey(ssrApi.week[0]!);
		ssrApi.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('rec-cooked', 'Cooked Soup')],
			meals: [
				{
					id: 'm-cooked-only',
					date: monday,
					slot: 'Dinner',
					recipeId: 'rec-cooked',
					servings: 2,
					completedAt: `${monday}T18:00:00.000Z`
				}
			]
		};
	});
	assert.match(cookedOnlyHtml, /Clear week/);
	assert.match(cookedOnlyHtml, /<button[^>]*disabled=""[^>]*aria-label="Clear week,[^"]*"/);
	assert.doesNotMatch(cookedOnlyHtml, /class="day-clear-button"/);

	// 7. SSR: Clear week is enabled and day Clear button renders only on populated uncompleted days
	const { html: populatedHtml } = renderPlannerHtml((ssrApi) => {
		ssrApi.page = 'planner';
		const monday = ssrApi.dateKey(ssrApi.week[0]!);
		ssrApi.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('rec-open', 'Planned Salad')],
			meals: [
				{
					id: 'm-open-mon',
					date: monday,
					slot: 'Lunch',
					recipeId: 'rec-open',
					servings: 2
				}
			]
		};
	});
	assert.doesNotMatch(populatedHtml, /<button[^>]*disabled=""[^>]*aria-label="Clear week,[^"]*"/);
	const dayClearButtons = populatedHtml.match(/class="day-clear-button"/g) ?? [];
	assert.equal(dayClearButtons.length, 1);
});

test('scheduled meal notes render in RecipeDetail and Mark meal cooked, hide when completeTodaysPlan is unchecked, and Reopen hands off focus inside .recipe-dialog', async () => {
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const today = api.dateKey(new Date());
		const tomorrow = api.dateKey(new Date(Date.now() + 86_400_000));
		const chicken = {
			...api.kitchen.recipes[0]!,
			id: 'rec-note-chicken',
			title: 'Herb Roast Chicken',
			servings: 4
		};
		const longReminder =
			'  Marinate overnight with lemon zest and serve alongside https://example.com/very-long-prep-checklist-without-spaces-for-390px-viewport  ';
		const trimmedReminder = longReminder.trim();
		const notedTomorrowDinner: Meal = {
			id: 'meal-noted-tomorrow',
			date: tomorrow,
			slot: 'Dinner',
			recipeId: chicken.id,
			servings: 2,
			note: longReminder
		};
		const blankNoteMeal: Meal = {
			id: 'meal-blank-note',
			date: tomorrow,
			slot: 'Lunch',
			recipeId: chicken.id,
			servings: 2,
			note: '   '
		};
		const unnotedMeal: Meal = {
			id: 'meal-unnoted',
			date: today,
			slot: 'Lunch',
			recipeId: chicken.id,
			servings: 2
		};
		const baseKitchen: AppState = {
			...api.kitchen,
			recipes: [chicken],
			meals: [notedTomorrowDinner, blankNoteMeal, unnotedMeal]
		};
		api.kitchen = baseKitchen;

		// 1. selectedMealDetail exposes trimmed note when non-empty and omits it when blank/unset
		api.openRecipeDetail(
			chicken.id,
			notedTomorrowDinner.servings,
			'recipe',
			notedTomorrowDinner.id
		);
		assert.equal(api.selectedMealDetail?.note, trimmedReminder);
		assert.equal(
			api.selectedMealDetail?.label,
			plannerMod.formatScheduledMealContext(tomorrow, 'Dinner', 2, today)
		);
		assert.equal(api.selectedMealDetail?.label.includes(trimmedReminder), false);

		api.openRecipeDetail(chicken.id, blankNoteMeal.servings, 'recipe', blankNoteMeal.id);
		assert.equal(api.selectedMealDetail?.note, undefined);

		api.openRecipeDetail(chicken.id, unnotedMeal.servings, 'recipe', unnotedMeal.id);
		assert.equal(api.selectedMealDetail?.note, undefined);

		// 2. RecipeDetail.svelte renders .detail-scheduled-note only when scheduledMeal.note has text
		const recipeDetailSrc = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
		const baseDetailMods: Record<string, unknown> = {
			svelte,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/discovery.ts': await import('../src/lib/discovery.ts'),
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/recipe-cover.ts': await import('../src/lib/recipe-cover.ts'),
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-detail.ts': await import('../src/lib/recipe-detail.ts'),
			'#lib/components/ModalDialog.svelte': componentModule(
				loadSvelteServerComponent(
					compileSvelteServer(
						readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
						'ModalDialog.svelte'
					),
					{
						svelte,
						'@lucide/svelte': iconProxy,
						'#lib/action-labels.ts': actionLabelsMod,
						'#lib/focus.ts': focusMod,
						'#lib/motion.ts': defaultMotionStub,
						'#lib/components/DialogCloseButton.svelte': noopComponentModule
					},
					{},
					'ModalDialog.svelte'
				)
			),
			'#lib/components/StatusRegion.svelte': noopComponentModule,
			'#lib/components/ToggleButton.svelte': noopComponentModule
		};
		const RecipeDetailServer = loadSvelteServerComponent(
			compileSvelteServer(recipeDetailSrc, 'RecipeDetail.svelte'),
			baseDetailMods,
			{},
			'RecipeDetail.svelte'
		);
		const commonDetailProps = {
			recipe: chicken,
			saved: true,
			busy: false,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {}
		};
		const detailWithNoteHtml = render(RecipeDetailServer, {
			props: {
				...commonDetailProps,
				scheduledMeal: {
					label: plannerMod.formatScheduledMealContext(tomorrow, 'Dinner', 2, today),
					note: longReminder
				}
			}
		}).body;
		assert.match(detailWithNoteHtml, /class="detail-scheduled-note[^"]*"/);
		assert.ok(detailWithNoteHtml.includes(trimmedReminder));

		const detailWhitespaceNoteHtml = render(RecipeDetailServer, {
			props: {
				...commonDetailProps,
				scheduledMeal: {
					label: plannerMod.formatScheduledMealContext(tomorrow, 'Lunch', 2, today),
					note: '   '
				}
			}
		}).body;
		assert.doesNotMatch(detailWhitespaceNoteHtml, /detail-scheduled-note/);

		const detailNoNoteHtml = render(RecipeDetailServer, {
			props: {
				...commonDetailProps,
				scheduledMeal: {
					label: plannerMod.formatScheduledMealContext(today, 'Lunch', 2, today)
				}
			}
		}).body;
		assert.doesNotMatch(detailNoNoteHtml, /detail-scheduled-note/);

		// 3. Mark meal cooked renders .cook-scheduled-note for planner card (openCookDialog)
		const cardCookWithNote = renderPlannerHtml((planner) => {
			planner.kitchen = JSON.parse(JSON.stringify(baseKitchen));
			planner.openCookDialog(notedTomorrowDinner);
		}).html;
		const cardContextIdx = cardCookWithNote.indexOf('cook-scheduled-context');
		const cardNoteIdx = cardCookWithNote.indexOf('cook-scheduled-note');
		assert.ok(cardContextIdx !== -1 && cardNoteIdx > cardContextIdx);
		assert.ok(cardCookWithNote.includes(trimmedReminder));

		const cardCookBlankNote = renderPlannerHtml((planner) => {
			planner.kitchen = JSON.parse(JSON.stringify(baseKitchen));
			planner.openCookDialog(blankNoteMeal);
		}).html;
		assert.equal(cardCookBlankNote.includes('cook-scheduled-note'), false);

		// 4. Mark meal cooked renders .cook-scheduled-note for RecipeDetail (openRecipeCookDialog)
		// and hides it when completeTodaysPlan is unchecked or no scheduled meal is bound
		const detailCookWithNote = renderPlannerHtml((planner) => {
			planner.kitchen = JSON.parse(JSON.stringify(baseKitchen));
			planner.openRecipeDetail(
				chicken.id,
				notedTomorrowDinner.servings,
				'recipe',
				notedTomorrowDinner.id
			);
			planner.openRecipeCookDialog(chicken, notedTomorrowDinner.servings);
		}).html;
		const detailContextIdx = detailCookWithNote.indexOf('cook-scheduled-context');
		const detailNoteIdx = detailCookWithNote.indexOf('cook-scheduled-note');
		assert.ok(detailContextIdx !== -1 && detailNoteIdx > detailContextIdx);
		assert.ok(detailCookWithNote.includes(trimmedReminder));

		const detailCookUnchecked = renderPlannerHtml((planner) => {
			planner.kitchen = JSON.parse(JSON.stringify(baseKitchen));
			planner.openRecipeDetail(
				chicken.id,
				notedTomorrowDinner.servings,
				'recipe',
				notedTomorrowDinner.id
			);
			planner.openRecipeCookDialog(chicken, notedTomorrowDinner.servings);
			planner.setCompleteTodaysPlan(false);
		}).html;
		const uncheckedModalHtml = detailCookUnchecked.slice(
			detailCookUnchecked.indexOf('Mark meal cooked')
		);
		assert.equal(uncheckedModalHtml.includes('cook-scheduled-note'), false);
		assert.equal(uncheckedModalHtml.includes(trimmedReminder), false);

		const detailCookRechecked = renderPlannerHtml((planner) => {
			planner.kitchen = JSON.parse(JSON.stringify(baseKitchen));
			planner.openRecipeDetail(
				chicken.id,
				notedTomorrowDinner.servings,
				'recipe',
				notedTomorrowDinner.id
			);
			planner.openRecipeCookDialog(chicken, notedTomorrowDinner.servings);
			planner.setCompleteTodaysPlan(false);
			planner.setCompleteTodaysPlan(true);
		}).html;
		assert.ok(detailCookRechecked.includes('cook-scheduled-note'));
		assert.ok(detailCookRechecked.includes(trimmedReminder));

		const unscheduledCook = renderPlannerHtml((planner) => {
			planner.kitchen = {
				...JSON.parse(JSON.stringify(baseKitchen)),
				meals: []
			};
			planner.openRecipeDetail(chicken.id);
			planner.openRecipeCookDialog(chicken, chicken.servings);
		}).html;
		assert.equal(unscheduledCook.includes('cook-scheduled-context'), false);
		assert.equal(unscheduledCook.includes('cook-scheduled-note'), false);

		// 5. CSS guardrails: long-note wrapping, min-width: 0, and 44px touch target on .detail-reopen-button
		const pageSrc = readFileSync('src/routes/+page.svelte', 'utf8');
		assert.match(
			recipeDetailSrc,
			/\.detail-scheduled-note\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?overflow-wrap:\s*anywhere;/
		);
		assert.match(
			recipeDetailSrc,
			/\.detail-reopen-button\s*\{[\s\S]*?min-width:\s*44px;[\s\S]*?min-height:\s*44px;/
		);
		assert.match(
			pageSrc,
			/\.cook-scheduled-note\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?overflow-wrap:\s*anywhere;/
		);

		// 6. RecipeDetail attaches focusHandoff to .detail-reopen-button and hands focus cleanly inside .recipe-dialog
		assert.match(
			recipeDetailSrc,
			/class="secondary detail-reopen-button"[\s\S]*?\{@attach fromAction\(\s*focusHandoff,\s*\(\) => \(\{[\s\S]*?within:\s*'\.recipe-dialog'[\s\S]*?target:\s*'\.detail-actions button\.primary'[\s\S]*?fallback:\s*'\.close-detail'/
		);

		type MockNode = {
			tagName: string;
			className: string;
			disabled: boolean;
			isConnected: boolean;
			parentElement: MockNode | null;
			children: MockNode[];
			listeners: Map<string, Array<(event: unknown) => void>>;
			attributes: Map<string, string>;
			append: (...kids: MockNode[]) => void;
			remove: () => void;
			focus: () => void;
			contains: (other: unknown) => boolean;
			matches: (selector: string) => boolean;
			closest: (selector: string) => MockNode | null;
			querySelector: (selector: string) => MockNode | null;
			querySelectorAll: (selector: string) => MockNode[];
			addEventListener: (type: string, fn: (event: unknown) => void) => void;
			removeEventListener: (type: string, fn: (event: unknown) => void) => void;
			dispatchEvent: (event: { type: string }) => void;
			hasAttribute: (name: string) => boolean;
			getAttribute: (name: string) => string | null;
			getClientRects: () => Array<{ width: number; height: number }>;
		};
		const prevDocument = (globalThis as { document?: unknown }).document;
		const prevWindow = (globalThis as { window?: unknown }).window;
		const mockDoc: { activeElement: MockNode | null; body: MockNode; documentElement: MockNode } = {
			activeElement: null,
			body: null as unknown as MockNode,
			documentElement: null as unknown as MockNode
		};
		const matchesSimple = (el: MockNode, sel: string): boolean => {
			const trimmed = sel.trim();
			if (trimmed === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
			if (trimmed === '[hidden]' || trimmed === '[inert]')
				return el.hasAttribute(trimmed.slice(1, -1));
			if (trimmed === 'main') return el.tagName === 'MAIN';
			if (trimmed.includes(' ')) {
				const parts = trimmed.split(/\s+/);
				if (!matchesSimple(el, parts[parts.length - 1]!)) return false;
				let cur = el.parentElement;
				for (let i = parts.length - 2; i >= 0; i--) {
					while (cur && !matchesSimple(cur, parts[i]!)) cur = cur.parentElement;
					if (!cur) return false;
					cur = cur.parentElement;
				}
				return true;
			}
			const dotParts = trimmed.split('.');
			const tag = dotParts[0];
			if (tag && el.tagName !== tag.toUpperCase()) return false;
			const classes = el.className.split(/\s+/).filter(Boolean);
			for (let i = 1; i < dotParts.length; i++) {
				if (!classes.includes(dotParts[i]!)) return false;
			}
			return true;
		};
		const makeNode = (
			tag: string,
			className = '',
			attrs: Record<string, string> = {}
		): MockNode => {
			const node: MockNode = {
				tagName: tag.toUpperCase(),
				className,
				disabled: false,
				isConnected: true,
				parentElement: null,
				children: [],
				listeners: new Map(),
				attributes: new Map(Object.entries(attrs)),
				append(...kids: MockNode[]) {
					for (const kid of kids) {
						kid.parentElement = node;
						kid.isConnected = node.isConnected;
						node.children.push(kid);
					}
				},
				remove() {
					if (node.parentElement) {
						const idx = node.parentElement.children.indexOf(node);
						if (idx !== -1) node.parentElement.children.splice(idx, 1);
						node.parentElement = null;
					}
					node.isConnected = false;
					if (mockDoc.activeElement === node) mockDoc.activeElement = mockDoc.body;
				},
				focus() {
					if (node.disabled || !node.isConnected) return;
					mockDoc.activeElement = node;
					node.dispatchEvent({ type: 'focusin' });
				},
				contains(other: unknown) {
					let cur = other as MockNode | null;
					while (cur) {
						if (cur === node) return true;
						cur = cur.parentElement;
					}
					return false;
				},
				matches(selector: string) {
					return selector.split(',').some((part) => matchesSimple(node, part));
				},
				closest(selector: string) {
					let cur: MockNode | null = node;
					while (cur) {
						if (cur.matches(selector)) return cur;
						cur = cur.parentElement;
					}
					return null;
				},
				querySelector(selector: string) {
					return node.querySelectorAll(selector)[0] ?? null;
				},
				querySelectorAll(selector: string) {
					const out: MockNode[] = [];
					const walk = (parent: MockNode) => {
						for (const child of parent.children) {
							if (child.matches(selector)) out.push(child);
							walk(child);
						}
					};
					walk(node);
					return out;
				},
				addEventListener(type: string, fn: (event: unknown) => void) {
					const list = node.listeners.get(type) ?? [];
					list.push(fn);
					node.listeners.set(type, list);
				},
				removeEventListener(type: string, fn: (event: unknown) => void) {
					const list = node.listeners.get(type);
					if (!list) return;
					const idx = list.indexOf(fn);
					if (idx !== -1) list.splice(idx, 1);
				},
				dispatchEvent(event: { type: string }) {
					for (const fn of [...(node.listeners.get(event.type) ?? [])]) fn(event);
				},
				hasAttribute(name: string) {
					if (name === 'disabled') return node.disabled;
					return node.attributes.has(name);
				},
				getAttribute(name: string) {
					return node.attributes.get(name) ?? null;
				},
				getClientRects() {
					return node.isConnected ? [{ width: 44, height: 44 }] : [];
				}
			};
			return node;
		};
		try {
			mockDoc.body = makeNode('body');
			mockDoc.documentElement = makeNode('html');
			(globalThis as { document?: unknown }).document = mockDoc;
			(globalThis as { window?: unknown }).window = {
				getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
			};

			const dialog = makeNode('div', 'recipe-dialog', { role: 'dialog' });
			const closeBtn = makeNode('button', 'icon-button close-detail');
			const strip = makeNode('div', 'detail-scheduled-strip');
			const reopenBtn = makeNode('button', 'secondary detail-reopen-button');
			const actions = makeNode('div', 'detail-actions');
			const markCookedBtn = makeNode('button', 'primary');
			strip.append(reopenBtn);
			actions.append(markCookedBtn);
			dialog.append(closeBtn, strip, actions);
			mockDoc.body.append(dialog);

			// Enabled primary button receives focus when Reopen unmounts
			const handoff = focusMod.focusHandoff(reopenBtn as unknown as HTMLElement, {
				within: '.recipe-dialog',
				target: '.detail-actions button.primary',
				fallback: '.close-detail'
			});
			reopenBtn.focus();
			reopenBtn.dispatchEvent({ type: 'click' });
			reopenBtn.remove();
			handoff.destroy();
			await Promise.resolve();
			await Promise.resolve();
			assert.equal(mockDoc.activeElement, markCookedBtn);

			// Disabled primary button falls back to .close-detail instead of document.body
			const reopenBtn2 = makeNode('button', 'secondary detail-reopen-button');
			strip.append(reopenBtn2);
			markCookedBtn.disabled = true;
			const handoff2 = focusMod.focusHandoff(reopenBtn2 as unknown as HTMLElement, {
				within: '.recipe-dialog',
				target: '.detail-actions button.primary',
				fallback: '.close-detail'
			});
			reopenBtn2.focus();
			reopenBtn2.dispatchEvent({ type: 'click' });
			reopenBtn2.remove();
			handoff2.destroy();
			await Promise.resolve();
			await Promise.resolve();
			assert.equal(mockDoc.activeElement, closeBtn);
		} finally {
			(globalThis as { document?: unknown }).document = prevDocument;
			(globalThis as { window?: unknown }).window = prevWindow;
		}
	} finally {
		harness.dispose();
		statusMod.resetStatus();
	}
});

test('toolbar and planner random recipe pickers cycle selections, guard empty lists, and preserve choosePickedRecipe undo and validation', () => {
	// 1. SSR renders the toolbar Pick random button (enabled when recipes exist, disabled when empty).
	const { html: withRecipesHtml } = renderPlannerHtml((api) => {
		api.page = 'discover';
	});
	assert.match(withRecipesHtml, /class="secondary recipe-random-button"[^>]*>.*Pick random/s);
	assert.doesNotMatch(withRecipesHtml, /class="secondary recipe-random-button"[^>]*disabled=/);

	const { html: emptyRecipesHtml } = renderPlannerHtml((api) => {
		api.page = 'discover';
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [], meals: [] };
	});
	assert.match(emptyRecipesHtml, /class="secondary recipe-random-button"[^>]*disabled=""/);

	// 2. SSR renders Pick random recipe in pickRecipe modal only on recipes tab when rankedPickerRecipes is non-empty.
	const { html: pickerWithRecipesHtml } = renderPlannerHtml((api) => {
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('r-a', 'Pasta Primavera'), makeRecipe('r-b', 'Lemon Soup')],
			meals: []
		};
		api.openRecipePicker({ date: '2026-12-15', slot: 'Dinner' });
	});
	assert.match(
		pickerWithRecipesHtml,
		/class="secondary picker-random-action"[^>]*>.*Pick random recipe/s
	);

	const { html: pickerEmptyHtml } = renderPlannerHtml((api) => {
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [makeRecipe('r-a', 'Pasta Primavera')],
			meals: []
		};
		api.openRecipePicker({ date: '2026-12-15', slot: 'Dinner' });
		api.pickerQuery = 'nonexistent-query-xyz';
	});
	assert.doesNotMatch(pickerEmptyHtml, /picker-random-action/);

	// 3. Reactive toolbar and planner random pickers handle cycling, empty guards, and undo via choosePickedRecipe.
	const harness = createReactivePlanner();
	try {
		const { api } = harness;
		const r1 = makeRecipe('r-rand-1', 'Garlic Noodles');
		const r2 = makeRecipe('r-rand-2', 'Roasted Squash');
		const tomorrowDate = new Date();
		tomorrowDate.setDate(tomorrowDate.getDate() + 1);
		const tomorrowKey = api.dateKey(tomorrowDate);
		const yesterdayDate = new Date();
		yesterdayDate.setDate(yesterdayDate.getDate() - 1);
		const yesterdayKey = api.dateKey(yesterdayDate);

		// Empty recipes -> toolbar random pick is a no-op.
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [], meals: [] };
		api.pickRandomVisibleRecipe();
		assert.equal(api.selectedId, null);

		// Two recipes -> repeat toolbar clicks cycle to the other recipe.
		api.kitchen = { ...dataMod.createNewUserState(), recipes: [r1, r2], meals: [] };
		api.pickRandomVisibleRecipe();
		const firstPicked = api.selectedId;
		assert.ok(firstPicked === r1.id || firstPicked === r2.id);
		assert.equal(api.lastRandomRecipeId, firstPicked);

		api.pickRandomVisibleRecipe();
		const secondPicked = api.selectedId;
		assert.ok(secondPicked === r1.id || secondPicked === r2.id);
		assert.notEqual(secondPicked, firstPicked);

		// Planner empty-list guard when pickerQuery matches nothing.
		api.openRecipePicker({ date: tomorrowKey, slot: 'Dinner' });
		api.pickerQuery = 'definitely-no-match';
		assert.equal(api.rankedPickerRecipes.length, 0);
		api.pickRandomPlannerRecipe();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'pickRecipe');

		// Planner random pick schedules a matching recipe through choosePickedRecipe and supports Undo.
		api.pickerQuery = '';
		assert.equal(api.rankedPickerRecipes.length, 2);
		api.pickRandomPlannerRecipe();
		assert.equal(api.kitchen.meals.length, 1);
		assert.equal(api.modal, '');
		const scheduledMeal = api.kitchen.meals[0]!;
		assert.ok(scheduledMeal.recipeId === r1.id || scheduledMeal.recipeId === r2.id);
		assert.equal(scheduledMeal.date, tomorrowKey);
		assert.equal(scheduledMeal.slot, 'Dinner');
		assert.equal(typeof api.toastUndo, 'function');

		// Undo removes the randomly scheduled meal.
		api.toastUndo?.();
		assert.equal(api.kitchen.meals.length, 0);

		// Past-date validation in choosePickedRecipe still blocks random planner selection.
		api.openRecipePicker({ date: yesterdayKey, slot: 'Lunch' });
		api.pickRandomPlannerRecipe();
		assert.equal(api.kitchen.meals.length, 0);
		assert.equal(api.modal, 'pickRecipe');
		assert.equal(api.toast, 'Choose today or a later date for this meal.');
	} finally {
		harness.dispose();
	}
});

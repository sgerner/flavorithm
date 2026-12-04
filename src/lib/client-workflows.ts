import {
	HOST_CONNECTION_ID,
	type ConnectionModel,
	type ConnectionProvider
} from '#lib/ai-connections.ts';
import { createNewUserState, defaultPreferences } from '#lib/data.ts';
import { normalizeDiet } from '#lib/discovery.ts';
import { parseIngredientBatch } from '#lib/domain.ts';
import {
	validateInviteCode,
	validateLeftoverServings,
	validateMealDate,
	validatePlannedServings
} from '#lib/form-validation.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { emptyImportSession, type ImportSession } from '#lib/import-session.ts';
import {
	addPantryItems,
	clearSampleData,
	completeMeal,
	completeRecipe,
	deleteMeal,
	deleteShoppingItem,
	gatePantryIntake,
	hasSampleData,
	movePurchasesToPantry,
	refreshWeekShopping,
	restoreShoppingItem,
	upsertMeal,
	weekStartForDate
} from '#lib/kitchen-workflows.ts';
import { dateKey, isMealSlot, weekOffsetFromStarts } from '#lib/planner.ts';
import { MAX_SERVINGS, isValidServings } from '#lib/recipe-draft.ts';
import type { AppState, Meal, Preferences, Recipe, ShoppingItem, User } from '#lib/types.ts';
import {
	isVoiceDialog,
	planVoiceRetry,
	planVoiceStart,
	type ResumeDialog,
	type VoiceRetryPlan,
	type VoiceStartPlan,
	type VoiceState,
	type VoiceTarget
} from '#lib/voice-capture.ts';
import type { VoiceOptions, VoiceProvider } from '#lib/voice-config.ts';

type StarterStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type ChatGPTAccountSummary = {
	id: string;
	connected: boolean;
	planEnabled: boolean;
};

export type ChatGPTConnectionSummary = {
	host?: { model: string } | null;
	accounts: ChatGPTAccountSummary[];
};

export type SettledValue<T> =
	{ status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown };

function settle<T>(promise: Promise<T>): Promise<SettledValue<T>> {
	return promise.then(
		(value) => ({ status: 'fulfilled' as const, value }),
		(reason) => ({ status: 'rejected' as const, reason })
	);
}

/** Reconcile saved AI preferences against the latest server ChatGPT connection status. */
export function reconcileChatGPTPreferences(
	preferences: Preferences,
	chatGPT: ChatGPTConnectionSummary
): void {
	const personalAccounts = chatGPT.accounts.filter((account) => account.id !== HOST_CONNECTION_ID);
	if (preferences.chatgptAccountId === HOST_CONNECTION_ID) {
		preferences.chatgptAccountId = undefined;
		if (preferences.provider === 'chatgpt') preferences.model = '';
	}
	if (
		personalAccounts.length &&
		(preferences.provider === 'chatgpt' || preferences.chatgptAccountId) &&
		!personalAccounts.some((account) => account.id === preferences.chatgptAccountId)
	) {
		preferences.chatgptAccountId =
			personalAccounts.find((account) => account.connected && account.planEnabled)?.id ||
			personalAccounts[0]?.id;
	} else if (!personalAccounts.length && preferences.chatgptAccountId) {
		preferences.chatgptAccountId = undefined;
	}
}

const fallbackNotifiedUsers = new Set<string>();

/** True when a user has saved non-default personal AI settings beyond starter defaults or sanitized host state. */
export function hasSavedPersonalAIConfig(
	preferences: Pick<Preferences, 'provider' | 'model' | 'chatgptAccountId' | 'reasoning'>,
	chatGPT?: ChatGPTConnectionSummary
): boolean {
	if (preferences.chatgptAccountId && preferences.chatgptAccountId !== HOST_CONNECTION_ID) {
		return true;
	}
	if (
		preferences.provider === 'chatgpt' &&
		chatGPT?.accounts.some((account) => account.id !== HOST_CONNECTION_ID && account.connected)
	) {
		return true;
	}
	if (
		preferences.provider !== defaultPreferences.provider &&
		!(preferences.provider === 'chatgpt' && !preferences.model)
	) {
		return true;
	}
	if (preferences.model && preferences.model !== defaultPreferences.model) {
		return true;
	}
	return Boolean(
		preferences.reasoning &&
		(preferences.reasoning.effort !== undefined ||
			preferences.reasoning.enabled !== undefined ||
			preferences.reasoning.budgetTokens !== undefined)
	);
}

/** True when Host AI is active and an existing user with saved personal AI settings has no explicit usePersonalAI choice yet. */
export function shouldNotifyHostAIDefault(
	preferences: Pick<
		Preferences,
		'provider' | 'model' | 'chatgptAccountId' | 'reasoning' | 'usePersonalAI'
	>,
	chatGPT: ChatGPTConnectionSummary
): boolean {
	return (
		Boolean(chatGPT.host) &&
		preferences.usePersonalAI === undefined &&
		hasSavedPersonalAIConfig(preferences, chatGPT)
	);
}

/** Record and return true once per user when Host AI becomes the default over a saved personal AI configuration. */
export function consumeHostAIDefaultNotice(options: {
	userId: string;
	storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
	preferences: Pick<
		Preferences,
		'provider' | 'model' | 'chatgptAccountId' | 'reasoning' | 'usePersonalAI'
	>;
	chatGPT: ChatGPTConnectionSummary;
}): boolean {
	if (!options.userId || !shouldNotifyHostAIDefault(options.preferences, options.chatGPT)) {
		return false;
	}
	const key = `flavorithm-host-ai-notice:${options.userId}:v1`;
	if (!options.storage) {
		if (fallbackNotifiedUsers.has(options.userId)) return false;
		fallbackNotifiedUsers.add(options.userId);
		return true;
	}
	try {
		if (options.storage.getItem(key) === '1') return false;
		options.storage.setItem(key, '1');
		return true;
	} catch {
		if (fallbackNotifiedUsers.has(options.userId)) return false;
		fallbackNotifiedUsers.add(options.userId);
		return true;
	}
}

/** Return the selected ChatGPT account ID only when ChatGPT plan inference is active and entitled. */
export function entitledChatGPTAccountId(
	preferences: Pick<Preferences, 'provider' | 'chatgptAccountId' | 'usePersonalAI'>,
	accounts: ChatGPTAccountSummary[],
	host?: { model: string } | null
): string | null {
	if (host && !preferences.usePersonalAI) return null;
	const accountId = preferences.chatgptAccountId;
	if (preferences.provider !== 'chatgpt' || !accountId || accountId === HOST_CONNECTION_ID) {
		return null;
	}
	const account = accounts.find((candidate) => candidate.id === accountId);
	return account?.connected && account.planEnabled ? accountId : null;
}

/**
 * Hydrate a signed-in session after GET /api/auth confirms the user:
 * - Fetches /api/state and (unless returning from ChatGPT OAuth) /api/connections/chatgpt in parallel.
 * - Adopts the kitchen before reconciling ChatGPT preferences so adopted preferences are never overwritten.
 * - Skips a duplicate connections check when returnFromChatGPT delegates to openSettings().
 */
export async function runSignedInHydration<TState, TConnections>(options: {
	returnFromChatGPT: boolean;
	fetchState: () => Promise<TState>;
	fetchConnections: () => Promise<TConnections>;
	adoptState: (saved: TState) => void;
	openSettings: () => Promise<void>;
	onConnections: (result: TConnections) => void;
	onConnectionsError: (error: unknown) => void;
}): Promise<void> {
	const connectionsTask = options.returnFromChatGPT ? null : settle(options.fetchConnections());
	const saved = await options.fetchState();
	options.adoptState(saved);
	if (options.returnFromChatGPT) {
		await options.openSettings();
		return;
	}
	if (!connectionsTask) return;
	const connections = await connectionsTask;
	if (connections.status === 'fulfilled') options.onConnections(connections.value);
	else options.onConnectionsError(connections.reason);
}

/**
 * Overlap model catalog loading with an optional connections refresh. If refreshConnections
 * changes chatgptAccountId or enables an unqueried activeChatGPTAccount, immediately fetch
 * entitled ChatGPT models for that account before completing catalog loading.
 */
export async function runConcurrentModelCatalog(options: {
	connectionsTask?: Promise<void>;
	isCurrent: () => boolean;
	getEntitledAccountId: () => string | null;
	fetchPublicCatalog: () => Promise<{ providers: ConnectionProvider[] }>;
	fetchAccountCatalog: (
		accountId: string
	) => Promise<{ providers: Array<{ models: ConnectionModel[] }> }>;
	onResult: (result: {
		catalog: SettledValue<{ providers: ConnectionProvider[] }>;
		account: SettledValue<{ providers: Array<{ models: ConnectionModel[] }> } | null>;
		queriedAccountId: string | null;
	}) => void | Promise<void>;
}): Promise<void> {
	let queriedAccountId = options.getEntitledAccountId();
	const catalogTask = settle(options.fetchPublicCatalog());
	let accountTask: Promise<
		SettledValue<{ providers: Array<{ models: ConnectionModel[] }> } | null>
	> | null = queriedAccountId ? settle(options.fetchAccountCatalog(queriedAccountId)) : null;
	let connectionError: unknown = null;
	let hasConnectionError = false;

	if (options.connectionsTask) {
		const connResult = await settle(options.connectionsTask);
		if (!options.isCurrent()) return;
		if (connResult.status === 'rejected') {
			hasConnectionError = true;
			connectionError = connResult.reason;
		} else {
			const nextAccountId = options.getEntitledAccountId();
			if (nextAccountId && nextAccountId !== queriedAccountId) {
				queriedAccountId = nextAccountId;
				accountTask = settle(options.fetchAccountCatalog(nextAccountId));
			} else if (!nextAccountId) {
				queriedAccountId = null;
				accountTask = null;
			}
		}
	}

	const [catalog, account] = await Promise.all([
		catalogTask,
		accountTask ?? Promise.resolve({ status: 'fulfilled' as const, value: null })
	]);
	if (!options.isCurrent()) return;
	await options.onResult({ catalog, account, queriedAccountId });
	if (hasConnectionError) throw connectionError;
}

/**
 * Run refreshAuth, refreshConnections, and loadModelCatalog concurrently when opening Settings
 * for a signed-in user, while handling identity changes or offline auth errors cleanly.
 */
export async function runOpenSettingsWorkflow(options: {
	initialUserId: string | null;
	getCurrentUserId: () => string | null;
	refreshAuth: () => Promise<{ stateLoaded?: boolean }>;
	loadConnectionsAndCatalog: () => Promise<void>;
	onReadyToFocus?: () => Promise<void>;
	onAuthError?: (error: unknown) => void;
	onError: (error: unknown) => void;
}): Promise<void> {
	const authTask = settle(options.refreshAuth());
	const initialCatalogTask = options.initialUserId
		? settle(options.loadConnectionsAndCatalog())
		: null;

	if (options.onReadyToFocus) {
		await options.onReadyToFocus();
	}

	const authResult = await authTask;
	if (authResult.status === 'rejected') {
		options.onAuthError?.(authResult.reason);
	}
	const currentUserId = options.getCurrentUserId();
	if (!currentUserId) return;

	const authReloadedState =
		authResult.status === 'fulfilled' && Boolean(authResult.value.stateLoaded);
	if (!initialCatalogTask || authReloadedState || currentUserId !== options.initialUserId) {
		if (options.onReadyToFocus) {
			await options.onReadyToFocus();
		}
		try {
			await options.loadConnectionsAndCatalog();
		} catch (error) {
			if (options.getCurrentUserId()) options.onError(error);
		}
		return;
	}

	const catalogResult = await initialCatalogTask;
	if (catalogResult.status === 'rejected' && options.getCurrentUserId() === options.initialUserId) {
		options.onError(catalogResult.reason);
	}
}

/**
 * Execute a household join or leave transition, skipping duplicate /api/state when refreshAuth
 * already adopted the new household kitchen and applying roster fields from POST /api/household.
 */
export async function runHouseholdTransition<
	TRoster extends {
		members?: unknown[];
		invites?: unknown[];
		canManage?: boolean;
	},
	TState
>(options: {
	mutateHousehold: () => Promise<TRoster>;
	onMutated: () => void;
	refreshAuth: () => Promise<{ stateLoaded?: boolean }>;
	fetchState: () => Promise<TState>;
	adoptState: (state: TState) => void;
	applyRoster: (roster: TRoster) => void;
}): Promise<void> {
	const roster = await options.mutateHousehold();
	options.onMutated();
	options.applyRoster(roster);
	const auth = await options.refreshAuth();
	if (!auth.stateLoaded) {
		const state = await options.fetchState();
		options.adoptState(state);
	}
}

/**
 * Reconcile connectivity restoration without clobbering refreshAuth's adopted context or
 * repeating /api/state before syncPendingKitchenJournal.
 */
export async function runReconnectWorkflow<TState = { state?: AppState | null }>(options: {
	hadPreviousUser: boolean;
	refreshAuth: () => Promise<{ stateLoaded?: boolean }>;
	getCurrentUser: () => User | null;
	onSignedOut: () => void;
	restoreContext: (user: User) => void;
	hasPendingEdits: () => boolean;
	fetchState: () => Promise<TState>;
	adoptState: (latest: TState) => void;
	retrySync: () => Promise<void>;
}): Promise<void> {
	const auth = await options.refreshAuth();
	const currentUser = options.getCurrentUser();
	if (!currentUser) {
		options.onSignedOut();
		return;
	}
	if (!options.hadPreviousUser && !auth.stateLoaded) {
		options.restoreContext(currentUser);
	}
	if (!auth.stateLoaded && !options.hasPendingEdits()) {
		const latest = await options.fetchState();
		options.adoptState(latest);
	}
	await options.retrySync();
}

/**
 * Selectively clear untouched sample records in place and register a snapshot-guarded Undo
 * callback that restores removed sample items and guest starter-banner state if unchanged.
 */
export function runSampleCleanupWorkflow(options: {
	commitInlineEdits: () => void;
	getKitchen: () => AppState;
	setKitchen: (next: AppState) => void;
	onCleaned: () => void;
	onUndoRestore: (restored: AppState) => void;
	getShowStarter: () => boolean;
	setShowStarter: (show: boolean) => void;
	isGuest: () => boolean;
	storage: StarterStorage;
	closeSettingsIfOpen: () => void;
	notify: (message: string, undo?: () => void) => void;
	now?: Date;
}): boolean {
	options.commitInlineEdits();
	const current = options.getKitchen();
	if (!hasSampleData(current)) {
		options.setShowStarter(false);
		if (options.isGuest()) options.storage.setItem('flavorithm-started', 'yes');
		return false;
	}
	const previousKitchen = sanitizeKitchenState(JSON.parse(JSON.stringify(current)));
	const wasShowingStarter = options.getShowStarter();
	const previousStarted = options.isGuest() ? options.storage.getItem('flavorithm-started') : null;
	const cleaned = clearSampleData(previousKitchen, options.now);
	options.setKitchen(cleaned);
	options.onCleaned();
	const appliedSnapshot = JSON.stringify(options.getKitchen());
	options.setShowStarter(false);
	if (options.isGuest()) options.storage.setItem('flavorithm-started', 'yes');
	options.closeSettingsIfOpen();
	options.notify('Sample data cleared.', () => {
		if (JSON.stringify(options.getKitchen()) === appliedSnapshot) {
			options.onUndoRestore(previousKitchen);
			if (wasShowingStarter && options.isGuest()) {
				options.setShowStarter(true);
				if (previousStarted === null) options.storage.removeItem('flavorithm-started');
				else options.storage.setItem('flavorithm-started', previousStarted);
			}
			options.notify('Sample data restored.');
		} else {
			options.notify('Your kitchen changed again. Review the current values before editing.');
		}
	});
	return true;
}

/**
 * Sanitize and strip untouched sample records from a guest kitchen before local registration,
 * or return null for sign-in so guest items never leak into an existing account.
 */
export function prepareGuestKitchenForAuth(
	authMode: string,
	kitchen: AppState,
	now?: Date
): AppState | null {
	if (authMode !== 'register') return null;
	return clearSampleData(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))), now);
}

/**
 * Execute local sign-in or registration, stripping untouched sample data on registration while
 * leaving the live guest kitchen untouched if /api/auth fails.
 */
export async function runLocalAuthenticateWorkflow(options: {
	authMode: string;
	getKitchen: () => AppState;
	authenticateRequest: () => Promise<{ user: User }>;
	onAuthenticated: (user: User, initialKitchen: AppState) => void;
	stageGuestKitchen: (guestKitchen: AppState) => void;
	hasSyncError: () => boolean;
	clearGuestStorage: () => void;
	fetchState: () => Promise<{ state?: AppState | null }>;
	createState: (state: AppState) => Promise<{ state?: AppState | null }>;
	adoptKitchen: (state: AppState) => void;
	hasPendingSnapshot: () => boolean;
	syncKitchen: () => Promise<void>;
	isOnline: () => boolean;
	retrySync: () => Promise<void>;
	failStateLoad: (message: string) => void;
	now?: Date;
}): Promise<{ user: User; guestKitchen: AppState | null; stateLoaded: boolean }> {
	const guestKitchen = prepareGuestKitchenForAuth(
		options.authMode,
		options.getKitchen(),
		options.now
	);
	const result = await options.authenticateRequest();
	const authenticatedUser = result.user;
	options.onAuthenticated(authenticatedUser, guestKitchen ?? createNewUserState());
	if (guestKitchen) {
		options.stageGuestKitchen(guestKitchen);
		if (!options.hasSyncError()) {
			options.clearGuestStorage();
		}
	}
	let stateLoaded = false;
	try {
		const saved = await options.fetchState();
		if (guestKitchen) {
			options.adoptKitchen(saved.state || createNewUserState());
			if (!saved.state && !options.hasPendingSnapshot()) {
				const created = await options.createState(guestKitchen);
				options.adoptKitchen(created.state || guestKitchen);
			} else {
				await options.syncKitchen();
			}
		} else if (saved.state) {
			options.adoptKitchen(saved.state);
			if (options.isOnline() && options.hasPendingSnapshot()) await options.retrySync();
		} else {
			const initial = createNewUserState();
			const created = await options.createState(initial);
			options.adoptKitchen(created.state || initial);
			if (options.isOnline() && options.hasPendingSnapshot()) await options.retrySync();
		}
		stateLoaded = true;
	} catch (stateError) {
		options.failStateLoad((stateError as Error).message);
	}
	return { user: authenticatedUser, guestKitchen, stateLoaded };
}

export function runRemoveShoppingItemWorkflow(options: {
	item: ShoppingItem;
	getKitchen: () => AppState;
	setShopping: (shopping: ShoppingItem[]) => void;
	getEditingShoppingId: () => string;
	clearEditingShoppingState: () => void;
	pruneEditingShoppingState?: () => void;
	notify: (message: string, undo?: () => void) => void;
}): void {
	if (options.getEditingShoppingId() === options.item.id) {
		options.clearEditingShoppingState();
	}
	const removed = structuredClone(options.item);
	const nextShopping = deleteShoppingItem(options.getKitchen(), removed.id);
	options.setShopping(nextShopping);
	if (options.pruneEditingShoppingState) {
		options.pruneEditingShoppingState();
	} else {
		const activeEditId = options.getEditingShoppingId();
		if (activeEditId && !options.getKitchen().shopping.some((entry) => entry.id === activeEditId)) {
			options.clearEditingShoppingState();
		}
	}
	options.notify(`${options.item.name} removed.`, () => {
		if (options.getEditingShoppingId() === removed.id) {
			options.clearEditingShoppingState();
		}
		const restored = restoreShoppingItem(options.getKitchen(), removed);
		options.setShopping(restored);
		if (options.pruneEditingShoppingState) {
			options.pruneEditingShoppingState();
		} else {
			const currentEditId = options.getEditingShoppingId();
			if (
				currentEditId &&
				!options.getKitchen().shopping.some((entry) => entry.id === currentEditId)
			) {
				options.clearEditingShoppingState();
			}
		}
	});
}

export function runRemovePlannedMealWorkflow(options: {
	meal: Meal;
	getKitchen: () => AppState;
	setKitchen: (next: AppState) => void;
	pruneEditingShoppingState: () => void;
	notify: (message: string, undo?: () => void) => void;
}): void {
	const removed = structuredClone(options.meal);
	options.setKitchen(deleteMeal(options.getKitchen(), options.meal.id));
	options.pruneEditingShoppingState();
	options.notify('Planned meal removed.', () => {
		const current = options.getKitchen();
		if (
			current.recipes.some((recipe) => recipe.id === removed.recipeId) &&
			!current.meals.some((entry) => entry.id === removed.id)
		) {
			options.setKitchen(upsertMeal(current, removed, undefined, { preserveSample: true }));
			options.pruneEditingShoppingState();
		}
	});
}

export function runConsumeLeftoverWorkflow(options: {
	meal: Meal;
	findMeal: (mealId: string) => Meal | undefined;
	notify: (message: string, undo?: () => void) => void;
}): boolean {
	const previous = options.meal.leftoverServings ?? 0;
	if (!(previous > 0)) return false;
	const mealId = options.meal.id;
	const next = Math.max(0, Math.round((previous - 1) * 100) / 100);
	options.meal.leftoverServings = next;
	options.notify(
		next > 0
			? `1 leftover serving used · ${next} remaining.`
			: 'Last leftover serving marked used.',
		() => {
			const target = options.findMeal(mealId);
			if (target && target.leftoverServings === next) target.leftoverServings = previous;
			else options.notify('Leftovers changed again. Review the current count before editing.');
		}
	);
	return true;
}

export function runClearMealLeftoversWorkflow(options: {
	meal: Meal;
	findMeal: (mealId: string) => Meal | undefined;
	notify: (message: string, undo?: () => void) => void;
}): boolean {
	const previous = options.meal.leftoverServings ?? 0;
	if (!(previous > 0)) return false;
	const mealId = options.meal.id;
	options.meal.leftoverServings = 0;
	options.notify('Leftovers marked used.', () => {
		const target = options.findMeal(mealId);
		if (target && target.leftoverServings === 0) target.leftoverServings = previous;
		else options.notify('Leftovers changed again. Review the current count before editing.');
	});
	return true;
}

export type VoiceSessionController = {
	cancel: () => void;
	discard?: () => void;
};

export function isFocusManagedByVoiceUi(options: {
	doc?: Pick<Document, 'activeElement' | 'body'> | null;
	voiceReturnFocus: HTMLElement | null;
	shoppingMicButton?: HTMLElement | null;
	voiceSessionEl?: Pick<HTMLElement, 'contains'> | null;
}): boolean {
	const doc =
		options.doc === undefined ? (typeof document !== 'undefined' ? document : null) : options.doc;
	if (!doc) return false;
	const active = doc.activeElement;
	return (
		!active ||
		active === doc.body ||
		active === options.voiceReturnFocus ||
		active === options.shoppingMicButton ||
		Boolean(options.voiceSessionEl?.contains(active as Node))
	);
}

export function isInteractiveFocusElement(el: HTMLElement | null | undefined): el is HTMLElement {
	return Boolean(
		el &&
		el.isConnected &&
		!(el as HTMLButtonElement).disabled &&
		!el.closest?.('[inert], [hidden]')
	);
}

export function resolveVoiceIdleFocusElement(options: {
	endedTarget: VoiceTarget | '';
	restoreEl: HTMLElement | null;
	pantryVoiceButton?: HTMLElement | null;
	doc?: Pick<Document, 'activeElement' | 'querySelector'> | null;
}): HTMLElement | null {
	if (!options.endedTarget) return null;
	if (isInteractiveFocusElement(options.restoreEl)) {
		return options.restoreEl;
	}
	if (options.endedTarget === 'pantry' && isInteractiveFocusElement(options.pantryVoiceButton)) {
		return options.pantryVoiceButton;
	}
	const doc =
		options.doc === undefined ? (typeof document !== 'undefined' ? document : null) : options.doc;
	if (doc) {
		const activeDialog = doc.querySelector<HTMLElement>('[aria-modal="true"]');
		if (activeDialog && !activeDialog.contains(doc.activeElement)) {
			const dialogControl = activeDialog.querySelector<HTMLElement>(
				'button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"])'
			);
			return isInteractiveFocusElement(dialogControl) ? dialogControl : activeDialog;
		}
	}
	return null;
}

export function runClearVoiceSessionWorkflow<
	TElement extends HTMLElement | null = HTMLElement | null
>(options: {
	restoreFocus?: boolean;
	readUntracked?: <T>(fn: () => T) => T;
	getVoiceTarget: () => VoiceTarget | '';
	getShoppingMicButton: () => TElement | undefined;
	getVoiceReturnFocus: () => TElement;
	isFocusManagedByVoice: () => boolean;
	getVoiceCapture: () => VoiceSessionController | undefined;
	clearVoiceCapture: () => void;
	resetVoiceState: (idle: {
		voiceStarting: false;
		voiceState: VoiceState;
		voiceRetained: false;
		voiceError: '';
		voiceTarget: '';
		voiceReturnFocus: null;
		activeVoiceImportSession: undefined;
	}) => void;
	scheduleIdleFocus?: (endedTarget: VoiceTarget | '', restoreEl: TElement) => void;
}): void {
	const restoreFocus = options.restoreFocus ?? true;
	const read = options.readUntracked ?? (<T>(fn: () => T) => fn());
	const { endedTarget, restoreEl, shouldRestore } = read(() => {
		const target = options.getVoiceTarget();
		const returnFocus = options.getVoiceReturnFocus();
		const el =
			target === 'shopping' ? (options.getShoppingMicButton() ?? returnFocus) : returnFocus;
		return {
			endedTarget: target,
			restoreEl: el,
			shouldRestore: restoreFocus && Boolean(target) && options.isFocusManagedByVoice()
		};
	});
	const current = options.getVoiceCapture();
	options.clearVoiceCapture();
	current?.cancel();
	options.resetVoiceState({
		voiceStarting: false,
		voiceState: 'idle',
		voiceRetained: false,
		voiceError: '',
		voiceTarget: '',
		voiceReturnFocus: null,
		activeVoiceImportSession: undefined
	});
	if (shouldRestore) {
		options.scheduleIdleFocus?.(endedTarget, restoreEl);
	}
}

export function runDiscardVoiceRecordingWorkflow(options: {
	getVoiceCapture: () => VoiceSessionController | undefined;
	clearVoiceSession: () => void;
}): void {
	options.getVoiceCapture()?.discard?.();
	options.clearVoiceSession();
}

export function shouldClearContextWhenOpeningSettings(
	focusTarget: boolean | 'ai' | 'voice',
	modal: string
): boolean {
	return !focusTarget && !isVoiceDialog(modal) && modal !== 'settings';
}

export function resolveVoiceSettingsResumeDialog(
	modal: string,
	voiceTarget: VoiceTarget | ''
): ResumeDialog {
	if (isVoiceDialog(modal)) return modal;
	if (isVoiceDialog(voiceTarget)) return voiceTarget;
	return '';
}

export function redirectVoicePlanWorkflow(
	plan: VoiceStartPlan | VoiceRetryPlan,
	options: {
		clearPendingContinuation: () => void;
		setResumeDialog: (dialog: ResumeDialog) => void;
		openAuth: () => void;
		openVoiceSettings: () => void;
		notify: (message: string) => void;
	}
): plan is Extract<VoiceStartPlan | VoiceRetryPlan, { action: 'auth' | 'settings' }> {
	if (plan.action !== 'auth' && plan.action !== 'settings') return false;
	options.clearPendingContinuation();
	options.setResumeDialog(plan.resumeDialog);
	if (plan.action === 'auth') options.openAuth();
	else options.openVoiceSettings();
	options.notify(plan.message);
	return true;
}

export function runOpenVoiceSettingsWorkflow(options: {
	modal: string;
	voiceTarget: VoiceTarget | '';
	clearPendingContinuation: () => void;
	setResumeDialog: (dialog: ResumeDialog) => void;
	openSettings: (focusTarget: 'voice') => void;
}): void {
	options.clearPendingContinuation();
	options.setResumeDialog(resolveVoiceSettingsResumeDialog(options.modal, options.voiceTarget));
	options.openSettings('voice');
}

export async function runRetryVoiceTranscriptionWorkflow(options: {
	voiceBusy: boolean;
	voiceCapture:
		| {
				hasRetainedAudio: boolean;
				retry: (opts: VoiceOptions) => Promise<void>;
		  }
		| undefined;
	voiceTarget: VoiceTarget | '';
	modal: string;
	provider: VoiceProvider;
	localAvailable: boolean;
	signedIn: boolean;
	voiceModel: string;
	voiceApiKey: string;
	clearPendingContinuation: () => void;
	setResumeDialog: (dialog: ResumeDialog) => void;
	openAuth: () => void;
	openVoiceSettings: () => void;
	setVoiceError: (message: string) => void;
	notify: (message: string) => void;
	prepareImportSessionForRetry: () => void;
}): Promise<void> {
	if (options.voiceBusy || !options.voiceCapture?.hasRetainedAudio || !options.voiceTarget) return;
	const plan = planVoiceRetry({
		modal: options.modal,
		voiceTarget: options.voiceTarget,
		provider: options.provider,
		localAvailable: options.localAvailable,
		signedIn: options.signedIn,
		apiKey: options.voiceApiKey
	});
	if (
		redirectVoicePlanWorkflow(plan, {
			clearPendingContinuation: options.clearPendingContinuation,
			setResumeDialog: options.setResumeDialog,
			openAuth: options.openAuth,
			openVoiceSettings: options.openVoiceSettings,
			notify: options.notify
		})
	) {
		return;
	}
	if (plan.action === 'error') {
		options.setVoiceError(plan.message);
		options.notify(plan.message);
		return;
	}
	options.setVoiceError('');
	if (options.voiceTarget === 'import') {
		options.prepareImportSessionForRetry();
	}
	await options.voiceCapture.retry({
		provider: plan.provider,
		model: options.voiceModel,
		apiKey: options.voiceApiKey
	});
}

export function prepareVoiceDictationStart<TElement = HTMLElement | null>(options: {
	target: VoiceTarget;
	voiceBusy: boolean;
	modal: string;
	provider: VoiceProvider;
	localAvailable: boolean;
	signedIn: boolean;
	apiKey: string;
	clearPendingContinuation: () => void;
	setResumeDialog: (dialog: ResumeDialog) => void;
	openAuth: () => void;
	openVoiceSettings: () => void;
	notify: (message: string) => void;
	getActiveElement: () => TElement;
	clearVoiceSession: (restoreFocus: false) => void;
	setVoiceReturnFocus: (activeEl: TElement) => void;
	openImportTarget: () => void;
	openPantryTarget: () => void;
	openShoppingTarget: () => void;
}): Exclude<VoiceProvider, 'auto'> | null {
	if (options.voiceBusy) return null;
	const plan = planVoiceStart({
		target: options.target,
		modal: options.modal,
		provider: options.provider,
		localAvailable: options.localAvailable,
		signedIn: options.signedIn,
		apiKey: options.apiKey
	});
	if (
		redirectVoicePlanWorkflow(plan, {
			clearPendingContinuation: options.clearPendingContinuation,
			setResumeDialog: options.setResumeDialog,
			openAuth: options.openAuth,
			openVoiceSettings: options.openVoiceSettings,
			notify: options.notify
		})
	) {
		return null;
	}
	const activeEl = options.getActiveElement();
	options.clearVoiceSession(false);
	options.setResumeDialog('');
	options.setVoiceReturnFocus(activeEl);
	if (options.target === 'import') {
		options.openImportTarget();
	} else if (options.target === 'pantry') {
		options.openPantryTarget();
	} else {
		options.openShoppingTarget();
	}
	return plan.provider;
}

export function weekOffsetForTargetDate(
	value: string,
	fallbackOffset: number,
	today = new Date()
): number {
	const start = weekStartForDate(value);
	if (start === value && Number.isNaN(new Date(`${value}T12:00:00`).getTime())) {
		return fallbackOffset;
	}
	return weekOffsetFromStarts(start, weekStartForDate(dateKey(today)));
}

export function hasValidMealForm(mealDate: string, servings: number | null): servings is number {
	return (
		!validateMealDate(mealDate) &&
		!validatePlannedServings(servings) &&
		typeof servings === 'number'
	);
}

export function finishScheduledMeal(
	scheduledDate: string,
	options: {
		currentWeekOffset: number;
		currentPage: string;
		pruneEditingShoppingState: () => void;
		setWeekOffset: (offset: number) => void;
		setPendingPlannerScrollDate: (date: string) => void;
		clearSelection: () => void;
		resetMealDialogState: () => void;
		closeModal: () => void;
		setPage: (page: string) => void;
		scrollCalendarToDate: (date: string) => void | Promise<void>;
		today?: Date;
	}
): void {
	options.pruneEditingShoppingState();
	options.setWeekOffset(
		weekOffsetForTargetDate(scheduledDate, options.currentWeekOffset, options.today)
	);
	if (options.currentPage !== 'planner') {
		options.setPendingPlannerScrollDate(scheduledDate);
	}
	options.clearSelection();
	options.resetMealDialogState();
	options.closeModal();
	options.setPage('planner');
	void options.scrollCalendarToDate(scheduledDate);
}

export function runChoosePickedRecipeWorkflow(options: {
	recipe: Recipe;
	pickingForSlot: boolean;
	mealDate: string;
	mealSlot: string;
	currentWeekOffset: number;
	currentPage: string;
	getKitchen: () => AppState;
	setKitchen: (next: AppState) => void;
	pruneEditingShoppingState: () => void;
	setWeekOffset: (offset: number) => void;
	setPendingPlannerScrollDate: (date: string) => void;
	clearSelection: () => void;
	resetMealDialogState: () => void;
	closeModal: () => void;
	setPage: (page: string) => void;
	scrollCalendarToDate: (date: string) => void | Promise<void>;
	notify: (message: string, undo?: () => void) => void;
	openPlanDialog: (recipe: Recipe, servings: number) => void;
	createId?: () => string;
	today?: Date;
}): void {
	if (options.pickingForSlot && options.mealDate && isMealSlot(options.mealSlot)) {
		const scheduledDate = options.mealDate;
		const scheduledSlot = options.mealSlot;
		const scheduledWeek = weekStartForDate(scheduledDate);
		const servings = isValidServings(options.recipe.servings) ? options.recipe.servings : 2;
		const createId = options.createId ?? (() => crypto.randomUUID());
		const created: Meal = {
			id: createId(),
			date: scheduledDate,
			slot: scheduledSlot,
			recipeId: options.recipe.id,
			servings
		};
		options.setKitchen(upsertMeal(options.getKitchen(), created));
		finishScheduledMeal(scheduledDate, options);
		options.notify(`${options.recipe.title} scheduled.`, () => {
			const current = options.getKitchen();
			const existing = current.meals.find((entry) => entry.id === created.id);
			if (!existing) return;
			const affectedWeek = weekStartForDate(existing.date);
			let next = deleteMeal(current, created.id);
			if (affectedWeek !== scheduledWeek) {
				next = refreshWeekShopping(next, scheduledWeek);
			}
			options.setKitchen(next);
			options.pruneEditingShoppingState();
		});
		return;
	}
	options.openPlanDialog(options.recipe, options.recipe.servings);
}

export async function runAddPlannedMealWorkflow(options: {
	selectedRecipe: Recipe | null;
	mealDate: string;
	mealSlot: string;
	plannedServings: number | null;
	currentWeekOffset: number;
	currentPage: string;
	setFormSubmitted: (submitted: boolean) => void;
	focusInvalidField: () => Promise<void>;
	getKitchen: () => AppState;
	setKitchen: (next: AppState) => void;
	pruneEditingShoppingState: () => void;
	setWeekOffset: (offset: number) => void;
	setPendingPlannerScrollDate: (date: string) => void;
	clearSelection: () => void;
	resetMealDialogState: () => void;
	closeModal: () => void;
	setPage: (page: string) => void;
	scrollCalendarToDate: (date: string) => void | Promise<void>;
	notify: (message: string) => void;
	createId?: () => string;
	today?: Date;
}): Promise<boolean> {
	if (!options.selectedRecipe || !isMealSlot(options.mealSlot)) return false;
	if (!hasValidMealForm(options.mealDate, options.plannedServings)) {
		options.setFormSubmitted(true);
		await options.focusInvalidField();
		return false;
	}
	const current = options.getKitchen();
	if (current.meals.length >= 1000) {
		options.notify('This proposal exceeds the kitchen storage limit. Please make room first.');
		return false;
	}
	options.setFormSubmitted(false);
	const scheduledDate = options.mealDate;
	const createId = options.createId ?? (() => crypto.randomUUID());
	options.setKitchen(
		upsertMeal(current, {
			id: createId(),
			date: scheduledDate,
			slot: options.mealSlot,
			recipeId: options.selectedRecipe.id,
			servings: Math.round(options.plannedServings)
		})
	);
	finishScheduledMeal(scheduledDate, options);
	options.notify('Meal scheduled.');
	return true;
}

export async function runSaveMealChangesWorkflow(options: {
	editingMealId: string;
	mealDate: string;
	mealSlot: string;
	plannedServings: number | null;
	currentWeekOffset: number;
	setFormSubmitted: (submitted: boolean) => void;
	focusInvalidField: () => Promise<void>;
	getKitchen: () => AppState;
	setKitchen: (next: AppState) => void;
	pruneEditingShoppingState: () => void;
	setWeekOffset: (offset: number) => void;
	resetMealDialogState: () => void;
	closeModal: () => void;
	scrollCalendarToDate: (date: string) => void | Promise<void>;
	notify: (message: string) => void;
	today?: Date;
}): Promise<boolean> {
	const current = options.getKitchen();
	const meal = current.meals.find((item) => item.id === options.editingMealId);
	if (!meal || !isMealSlot(options.mealSlot)) return false;
	if (!hasValidMealForm(options.mealDate, options.plannedServings)) {
		options.setFormSubmitted(true);
		await options.focusInvalidField();
		return false;
	}
	options.setFormSubmitted(false);
	const updatedDate = options.mealDate;
	options.setKitchen(
		upsertMeal(current, {
			...meal,
			date: updatedDate,
			slot: options.mealSlot,
			servings: Math.round(options.plannedServings)
		})
	);
	options.pruneEditingShoppingState();
	options.setWeekOffset(
		weekOffsetForTargetDate(updatedDate, options.currentWeekOffset, options.today)
	);
	options.resetMealDialogState();
	options.closeModal();
	void options.scrollCalendarToDate(updatedDate);
	options.notify('Meal plan updated.');
	return true;
}

export function validatePlannedCookTarget(
	meals: readonly Meal[],
	targetMealId: string,
	recipeId: string,
	expectedDate: string,
	expectedSlot: string
): { meal?: Meal; error: string } {
	const slotLabel = (expectedSlot.trim() || 'meal').toLowerCase();
	if (!targetMealId) {
		return {
			error: `Today’s planned ${slotLabel} is no longer available. Uncheck this option to log an unscheduled cook instead.`
		};
	}
	const target = meals.find((item) => item.id === targetMealId);
	if (!target) {
		return {
			error: `Today’s planned ${slotLabel} was deleted. Uncheck this option to log an unscheduled cook instead.`
		};
	}
	if (target.completedAt) {
		return {
			error: `Today’s planned ${slotLabel} was already marked cooked. Uncheck this option to log a separate unscheduled cook, and review pantry deduction before saving.`
		};
	}
	if (
		target.recipeId !== recipeId ||
		(expectedDate && target.date !== expectedDate) ||
		(expectedSlot && target.slot !== expectedSlot)
	) {
		return {
			error: `Today’s planned ${slotLabel} was moved. Uncheck this option to log an unscheduled cook instead.`
		};
	}
	return { meal: target, error: '' };
}

export async function runMarkMealCookedWorkflow(options: {
	cookingMealId: string;
	cookingRecipeId?: string;
	cookingServings?: number | null;
	completeTodaysPlan?: boolean;
	plannedCookMealId?: string;
	plannedCookMealDate?: string;
	plannedCookMealSlot?: string;
	deductPantry: boolean;
	leftoverServings: number | null;
	setFormSubmitted: (submitted: boolean) => void;
	focusInvalidField: () => Promise<void>;
	getKitchen: () => AppState;
	setKitchen: (next: AppState) => void;
	pruneEditingShoppingState: () => void;
	clearCookingSteps?: (recipeId: string) => void;
	resetMealDialogState: () => void;
	closeModal: () => void;
	selectCookedRecipe: (recipe: Recipe | undefined, servingsCooked: number) => void;
	notify: (message: string) => void;
	now?: Date;
}): Promise<boolean> {
	const current = options.getKitchen();
	const scheduledMeal = options.cookingMealId
		? current.meals.find((item) => item.id === options.cookingMealId)
		: undefined;
	if (options.cookingMealId && !scheduledMeal) return false;

	const recipeId = scheduledMeal?.recipeId ?? options.cookingRecipeId ?? '';
	if (!recipeId) return false;

	const plannedTarget =
		!scheduledMeal && options.completeTodaysPlan
			? validatePlannedCookTarget(
					current.meals,
					options.plannedCookMealId ?? '',
					recipeId,
					options.plannedCookMealDate ?? '',
					options.plannedCookMealSlot ?? ''
				)
			: { meal: undefined, error: '' };

	const effectiveMaxServings = scheduledMeal
		? scheduledMeal.servings
		: typeof options.cookingServings === 'number' && isValidServings(options.cookingServings)
			? options.cookingServings
			: MAX_SERVINGS;

	if (
		(!scheduledMeal &&
			(validatePlannedServings(options.cookingServings ?? null) ||
				typeof options.cookingServings !== 'number')) ||
		plannedTarget.error ||
		validateLeftoverServings(options.leftoverServings, effectiveMaxServings) ||
		typeof options.leftoverServings !== 'number'
	) {
		options.setFormSubmitted(true);
		await options.focusInvalidField();
		return false;
	}
	options.setFormSubmitted(false);
	const targetServings = scheduledMeal
		? scheduledMeal.servings
		: Math.round(options.cookingServings!);
	const mealToComplete = scheduledMeal ?? plannedTarget.meal;

	let updated: AppState;
	if (mealToComplete) {
		let nextKitchen = current;
		if (!scheduledMeal && mealToComplete.servings !== targetServings) {
			nextKitchen = upsertMeal(
				nextKitchen,
				{ ...mealToComplete, servings: targetServings },
				undefined,
				{ preserveSample: Boolean(mealToComplete.sample) }
			);
		}
		updated = completeMeal(
			nextKitchen,
			mealToComplete.id,
			{
				deductPantry: options.deductPantry,
				leftoverServings: Math.round(options.leftoverServings)
			},
			options.now
		);
	} else {
		try {
			updated = completeRecipe(
				current,
				recipeId,
				{
					servings: targetServings,
					deductPantry: options.deductPantry,
					leftoverServings: Math.round(options.leftoverServings)
				},
				options.now
			);
		} catch (error) {
			options.notify((error as Error).message);
			return false;
		}
	}

	options.setKitchen(updated);
	options.pruneEditingShoppingState();
	options.clearCookingSteps?.(recipeId);
	options.resetMealDialogState();
	options.closeModal();
	const recipe = updated.recipes.find((item) => item.id === recipeId);
	options.selectCookedRecipe(recipe, targetServings);
	options.notify(
		recipe ? `Marked cooked. How did you like ${recipe.title}?` : 'Meal marked cooked.'
	);
	return true;
}

export function applyOnboardingPreferences(
	preferences: Preferences,
	draft: {
		maxTime: number;
		complexity: string;
		cuisines: readonly string[];
		diet: string;
		allergies: string;
	}
): Preferences {
	Object.assign(preferences, {
		maxTime: draft.maxTime,
		complexity: draft.complexity,
		cuisines: [...draft.cuisines],
		diet: normalizeDiet(draft.diet),
		allergies: draft.allergies.trim(),
		onboardingStatus: 'completed' as const
	});
	return preferences;
}

export function runIdentityResetWorkflow(options: {
	cancelScan: (silent: boolean) => void;
	clearKitchenSyncContext?: () => void;
	clearVoiceSession: () => void;
	resetTransientInputs: (emptySession: ImportSession) => void;
	clearResumeDialog: () => void;
	clearPendingAIState: () => void;
	clearAIConnectionState: () => void;
	clearHouseholdViewState: () => void;
	resetPantryFilters: () => void;
}): void {
	options.cancelScan(true);
	options.clearKitchenSyncContext?.();
	options.clearVoiceSession();
	options.resetTransientInputs(emptyImportSession());
	options.clearResumeDialog();
	options.clearPendingAIState();
	options.clearAIConnectionState();
	options.clearHouseholdViewState();
	options.resetPantryFilters();
}

export type ToastController = {
	isInsideToast: (node: unknown) => boolean;
	isFocusInToast: (eventTarget?: unknown) => boolean;
	rememberToastReturnFocus: (candidate: unknown) => void;
	canRestoreFocus: (target: HTMLElement | null | undefined) => target is HTMLElement;
	dismissToast: (forceRestoreFocus?: boolean, restoreFromBody?: boolean) => void;
	trackToastClearance: (
		node: HTMLElement,
		message?: string
	) => { update: () => void; destroy: () => void };
	notify: (message: string, undo?: () => void, actionLabel?: string) => void;
	handleWindowFocusIn: (event: { target?: unknown }) => void;
};

export function createToastController(options: {
	getToast: () => string;
	setToast: (next: string) => void;
	setToastUndo: (next: (() => void) | null) => void;
	setToastActionLabel: (next: string) => void;
	getOwnerKey?: () => string;
	getDocument?: () => Document | undefined;
	getWindow?: () => Window | undefined;
	getResizeObserver?: () => typeof ResizeObserver | undefined;
	scheduleTimeout?: (fn: () => void, ms: number) => unknown;
}): ToastController {
	let toastVersion = 0;
	let toastReturnFocus: HTMLElement | null = null;
	let activeToastNode: HTMLElement | null = null;

	const getDoc = (): Document | undefined =>
		options.getDocument
			? options.getDocument()
			: typeof document !== 'undefined'
				? document
				: undefined;
	const getWin = (): Window | undefined =>
		options.getWindow ? options.getWindow() : typeof window !== 'undefined' ? window : undefined;
	const getObserverCtor = (): typeof ResizeObserver | undefined =>
		options.getResizeObserver
			? options.getResizeObserver()
			: typeof ResizeObserver !== 'undefined'
				? ResizeObserver
				: undefined;
	const schedule =
		options.scheduleTimeout ??
		((fn: () => void, ms: number) => {
			setTimeout(fn, ms);
		});

	function isInsideToast(node: unknown): boolean {
		if (!node || typeof node !== 'object') return false;
		if (
			activeToastNode &&
			(node === activeToastNode ||
				(typeof activeToastNode.contains === 'function' && activeToastNode.contains(node as Node)))
		) {
			return true;
		}
		const candidate = node as { closest?: (selector: string) => unknown };
		return typeof candidate.closest === 'function' && Boolean(candidate.closest('.toast'));
	}

	function isFocusInToast(eventTarget?: unknown): boolean {
		if (isInsideToast(eventTarget)) return true;
		const doc = getDoc();
		const active = doc ? doc.activeElement : null;
		return isInsideToast(active);
	}

	function rememberToastReturnFocus(candidate: unknown): void {
		if (!candidate || typeof candidate !== 'object') return;
		const doc = getDoc();
		if (doc && (candidate === doc.body || candidate === doc.documentElement)) return;
		if (isInsideToast(candidate)) return;
		const element = candidate as HTMLElement;
		if (typeof element.focus === 'function') {
			toastReturnFocus = element;
		}
	}

	function canRestoreFocus(target: HTMLElement | null | undefined): target is HTMLElement {
		if (!target || !target.isConnected || typeof target.focus !== 'function') return false;
		if ((target as HTMLElement & { inert?: boolean }).inert) return false;
		if (typeof target.hasAttribute === 'function' && target.hasAttribute('inert')) return false;
		if (typeof target.closest === 'function' && target.closest('[inert]')) return false;
		if ((target as HTMLButtonElement).disabled) return false;
		return true;
	}

	function dismissToast(forceRestoreFocus = false, restoreFromBody = false): void {
		const doc = getDoc();
		const active = doc ? doc.activeElement : null;
		const shouldRestoreFocus =
			Boolean(options.getToast()) &&
			(forceRestoreFocus ||
				isInsideToast(active) ||
				(restoreFromBody &&
					Boolean(doc) &&
					(active === doc!.body || active === doc!.documentElement)));
		const returnTarget = toastReturnFocus;
		options.setToast('');
		options.setToastUndo(null);
		options.setToastActionLabel('Undo');
		toastReturnFocus = null;
		toastVersion++;
		if (!activeToastNode && doc) {
			doc.documentElement?.style?.removeProperty?.('--toast-clearance');
		}
		if (shouldRestoreFocus && canRestoreFocus(returnTarget)) {
			returnTarget.focus({ preventScroll: true });
		}
	}

	function trackToastClearance(node: HTMLElement, _message?: string) {
		activeToastNode = node;
		const syncClearance = () => {
			const doc = getDoc();
			if (activeToastNode !== node || !doc) return;
			const rectHeight =
				typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect().height : 0;
			const height = Math.max(rectHeight, node.offsetHeight ?? 0);
			if (!(height > 0)) return;
			const win = getWin();
			const computedBottom =
				win && typeof win.getComputedStyle === 'function'
					? Number.parseFloat(win.getComputedStyle(node).bottom)
					: Number.NaN;
			const bottom = Number.isFinite(computedBottom) ? Math.max(0, computedBottom) : 25;
			doc.documentElement?.style?.setProperty?.(
				'--toast-clearance',
				`${Math.ceil(height + bottom + 12)}px`
			);
		};
		const onToastFocusIn = (event: FocusEvent) => {
			rememberToastReturnFocus(event.relatedTarget);
		};
		syncClearance();
		const Observer = getObserverCtor();
		const observer = Observer ? new Observer(() => syncClearance()) : null;
		observer?.observe(node);
		node.addEventListener?.('focusin', onToastFocusIn);
		getWin()?.addEventListener?.('resize', syncClearance);
		return {
			update() {
				syncClearance();
			},
			destroy() {
				observer?.disconnect();
				node.removeEventListener?.('focusin', onToastFocusIn);
				getWin()?.removeEventListener?.('resize', syncClearance);
				if (activeToastNode === node) {
					activeToastNode = null;
					getDoc()?.documentElement?.style?.removeProperty?.('--toast-clearance');
				}
			}
		};
	}

	function notify(message: string, undo?: () => void, actionLabel = 'Undo'): void {
		const doc = getDoc();
		if (doc) {
			rememberToastReturnFocus(doc.activeElement);
		}
		options.setToast(message);
		const owner = options.getOwnerKey ? options.getOwnerKey() : '';
		options.setToastActionLabel(undo ? actionLabel : 'Undo');
		options.setToastUndo(
			undo
				? () => {
						const restoreTarget = isFocusInToast() ? toastReturnFocus : null;
						dismissToast();
						if (!options.getOwnerKey || owner === options.getOwnerKey()) undo();
						if (!options.getToast() && canRestoreFocus(restoreTarget)) {
							restoreTarget.focus({ preventScroll: true });
						}
					}
				: null
		);
		const version = ++toastVersion;
		schedule(
			() => {
				if (toastVersion === version) {
					dismissToast();
				}
			},
			undo ? 10000 : 4200
		);
	}

	function handleWindowFocusIn(event: { target?: unknown }): void {
		if (options.getToast()) rememberToastReturnFocus(event.target);
	}

	return {
		isInsideToast,
		isFocusInToast,
		rememberToastReturnFocus,
		canRestoreFocus,
		dismissToast,
		trackToastClearance,
		notify,
		handleWindowFocusIn
	};
}

export function runEscapeKeydownWorkflow(options: {
	key: string;
	defaultPrevented?: boolean;
	preventDefault?: () => void;
	target?: unknown;
	hasToast?: boolean;
	isFocusInToast?: (target?: unknown) => boolean;
	dismissToast?: (forceRestoreFocus?: boolean, restoreFromBody?: boolean) => void;
	modal: string;
	hasSelected: boolean;
	hasEditingRecipe: boolean;
	butlerOpen: boolean;
	mobileNav: boolean;
	voiceTarget?: VoiceTarget | '';
	voiceBusy?: boolean;
	hasPantryDraft: boolean;
	page: string;
	hasEditingShopping: boolean;
	clearVoiceSession?: () => void;
	cancelPantryEdit: () => void | Promise<void>;
	closeMobileNav: () => void;
	closeDialog: () => void;
	closeEditingRecipe: () => void | Promise<void>;
	closeSelectedRecipe: () => void;
	closeButler?: () => void | Promise<void>;
	cancelEditingShoppingItem: () => void | Promise<void>;
}): void {
	if (options.key !== 'Escape' || options.defaultPrevented) return;
	if (options.hasToast && options.isFocusInToast?.(options.target)) {
		options.preventDefault?.();
		options.dismissToast?.(true);
		return;
	}
	if (options.modal) {
		options.preventDefault?.();
		options.closeDialog();
	} else if (options.hasEditingRecipe) {
		options.preventDefault?.();
		void options.closeEditingRecipe();
	} else if (options.hasSelected) {
		options.preventDefault?.();
		options.closeSelectedRecipe();
	} else if (options.butlerOpen) {
		options.preventDefault?.();
		void options.closeButler?.();
	} else if (options.mobileNav) {
		options.preventDefault?.();
		options.closeMobileNav();
	} else if (
		options.page === 'shopping' &&
		options.voiceTarget === 'shopping' &&
		options.voiceBusy
	) {
		options.preventDefault?.();
		options.clearVoiceSession?.();
	} else if (options.page === 'shopping' && options.hasEditingShopping) {
		options.preventDefault?.();
		void options.cancelEditingShoppingItem();
	} else if (options.hasPantryDraft) {
		options.preventDefault?.();
		void options.cancelPantryEdit();
	} else if (options.hasToast) {
		options.preventDefault?.();
		options.dismissToast?.(false, true);
	}
}

export async function runAddIngredientsWorkflow(options: {
	voiceBusy?: boolean;
	busy?: boolean;
	pantryInput: string;
	setFormSubmitted: (submitted: boolean) => void;
	focusInvalidField: () => Promise<void> | void;
	commitInlineEdits: () => void;
	getKitchen: () => AppState;
	setPantryAndShopping: (pantry: AppState['pantry'], shopping: AppState['shopping']) => void;
	pruneEditingShoppingState: () => void;
	onAccepted: () => void;
	notify: (message: string, undo?: () => void) => void;
	createId?: () => string;
}): Promise<boolean> {
	if (options.voiceBusy || options.busy) return false;
	const boundedInput = options.pantryInput.slice(0, 20_000);
	const { items: parsed, rejectedCount: rejectedInput } = parseIngredientBatch(boundedInput);
	if (!parsed.length) {
		options.setFormSubmitted(true);
		await options.focusInvalidField();
		return false;
	}
	options.setFormSubmitted(false);
	options.commitInlineEdits();
	const currentKitchen = options.getKitchen();
	const { accepted, skippedCapacity } = gatePantryIntake(currentKitchen.pantry, parsed, {
		fallbackUnit: 'each'
	});
	if (!accepted.length) {
		options.notify(
			skippedCapacity > 0 && rejectedInput === 0
				? 'Your pantry can hold up to 1,000 ingredients.'
				: 'Enter at least one valid ingredient.'
		);
		return false;
	}
	const previousPantry = JSON.parse(JSON.stringify(currentKitchen.pantry)) as AppState['pantry'];
	const previousShopping = JSON.parse(
		JSON.stringify(currentKitchen.shopping)
	) as AppState['shopping'];
	const createId = options.createId ?? (() => globalThis.crypto.randomUUID());
	const additions: AppState['shopping'] = accepted.map((item) => ({
		id: createId(),
		name: item.name,
		quantity: item.quantity,
		unit: item.unit,
		category: item.category.slice(0, 100),
		checked: true
	}));
	const updated = addPantryItems(currentKitchen, additions);
	options.setPantryAndShopping(updated.pantry, updated.shopping);
	options.pruneEditingShoppingState();
	const afterUpdate = options.getKitchen();
	const appliedPantry = JSON.stringify(afterUpdate.pantry);
	const appliedShopping = JSON.stringify(afterUpdate.shopping);
	options.onAccepted();
	const acceptedCount = additions.length;
	const suffix =
		skippedCapacity > 0
			? ' (1,000-ingredient limit reached)'
			: rejectedInput > 0
				? ` (${rejectedInput} invalid ${rejectedInput === 1 ? 'entry' : 'entries'} skipped)`
				: '';
	options.notify(
		`${acceptedCount} ingredient${acceptedCount === 1 ? '' : 's'} added to your pantry${suffix}.`,
		() => {
			const latest = options.getKitchen();
			if (
				JSON.stringify(latest.pantry) === appliedPantry &&
				JSON.stringify(latest.shopping) === appliedShopping
			) {
				options.setPantryAndShopping(previousPantry, previousShopping);
				options.pruneEditingShoppingState();
			} else {
				options.notify('Your pantry changed again. Review the current quantities before editing.');
			}
		}
	);
	return true;
}

export function runMovePurchasedToPantryWorkflow(options: {
	commitInlineEdits: () => void;
	getKitchen: () => AppState;
	setPantryAndShopping: (pantry: AppState['pantry'], shopping: AppState['shopping']) => void;
	pruneEditingShoppingState: () => void;
	notify: (message: string, undo?: () => void) => void;
}): boolean {
	options.commitInlineEdits();
	const currentKitchen = options.getKitchen();
	const checked = currentKitchen.shopping.filter((item) => item.checked);
	if (!checked.length) {
		options.notify('Mark items purchased first to move them to your pantry.');
		return false;
	}
	const { accepted, skippedCapacity } = gatePantryIntake(currentKitchen.pantry, checked);
	if (!accepted.length) {
		options.notify(
			skippedCapacity > 0
				? 'Your pantry can hold up to 1,000 ingredients.'
				: 'Enter a quantity above zero before moving purchased items.'
		);
		return false;
	}
	const previousPantry = JSON.parse(JSON.stringify(currentKitchen.pantry)) as AppState['pantry'];
	const previousShopping = JSON.parse(
		JSON.stringify(currentKitchen.shopping)
	) as AppState['shopping'];
	const updated = movePurchasesToPantry(currentKitchen);
	options.setPantryAndShopping(updated.pantry, updated.shopping);
	options.pruneEditingShoppingState();
	const afterUpdate = options.getKitchen();
	const appliedPantry = JSON.stringify(afterUpdate.pantry);
	const appliedShopping = JSON.stringify(afterUpdate.shopping);
	options.notify(
		`${accepted.length} purchased item${accepted.length === 1 ? '' : 's'} moved to your pantry.`,
		() => {
			const latest = options.getKitchen();
			if (
				JSON.stringify(latest.pantry) === appliedPantry &&
				JSON.stringify(latest.shopping) === appliedShopping
			) {
				options.setPantryAndShopping(previousPantry, previousShopping);
				options.pruneEditingShoppingState();
			} else {
				options.notify('Your kitchen changed again. Review the current values before editing.');
			}
		}
	);
	return true;
}

export type HouseholdMemberSummary = { id: string; name: string; email: string; role: string };
export type HouseholdInviteSummary = { inviteId: string; expiresAt: number };
export type HouseholdRosterPayload = {
	members?: HouseholdMemberSummary[];
	invites?: HouseholdInviteSummary[];
	canManage?: boolean;
};

export function createHouseholdController<TState = { state?: AppState | null }>(options: {
	getUser: () => User | null;
	getModal: () => string;
	setModal: (next: string) => void;
	setMobileNav: (next: boolean) => void;
	openAuthentication: () => void;
	isBusy: () => boolean;
	setBusy: (next: boolean) => void;
	isHouseholdBusy: () => boolean;
	setHouseholdBusy: (next: boolean) => void;
	setSyncing: (next: boolean) => void;
	setError: (next: string) => void;
	setFormSubmitted: (next: boolean) => void;
	setMembers: (next: HouseholdMemberSummary[]) => void;
	setHouseholdInvites: (next: HouseholdInviteSummary[]) => void;
	getCanManageHousehold: () => boolean;
	setCanManageHousehold: (next: boolean) => void;
	getMemberToRemove: () => HouseholdMemberSummary | null;
	setMemberToRemove: (next: HouseholdMemberSummary | null) => void;
	setInviteCode: (next: string) => void;
	getCurrentInviteId: () => string;
	setCurrentInviteId: (next: string) => void;
	getJoinCode: () => string;
	setJoinCode: (next: string) => void;
	fetchHousehold: () => Promise<HouseholdRosterPayload>;
	createInviteRequest: () => Promise<{ inviteCode: string; inviteId: string }>;
	revokeInviteRequest: (inviteId: string) => Promise<unknown>;
	removeMemberRequest: (memberId: string) => Promise<unknown>;
	joinRequest: (params: {
		code: string;
		confirmReplace: boolean;
	}) => Promise<HouseholdRosterPayload>;
	leaveRequest: () => Promise<HouseholdRosterPayload>;
	cancelSaveTimer: () => void;
	flushKitchen: () => Promise<void>;
	resetKitchenForHouseholdChange: () => void;
	refreshAuth: () => Promise<{ stateLoaded?: boolean }>;
	fetchState: () => Promise<TState>;
	adoptState: (state: TState) => void;
	afterUiChange: () => Promise<void>;
	focusInvalidField: () => void;
	notify: (message: string) => void;
}) {
	function clearActiveInvite() {
		options.setCurrentInviteId('');
		options.setInviteCode('');
	}

	function applyHouseholdRoster(data: HouseholdRosterPayload) {
		const nextMembers = data.members ?? [];
		const nextInvites = data.invites ?? [];
		options.setMembers(nextMembers);
		options.setHouseholdInvites(nextInvites);
		options.setCanManageHousehold(Boolean(data.canManage));
		const activeId = options.getCurrentInviteId();
		if (activeId && !nextInvites.some((entry) => entry.inviteId === activeId)) {
			clearActiveInvite();
		}
	}

	async function refreshHousehold() {
		const data = await options.fetchHousehold();
		applyHouseholdRoster(data);
		return data;
	}

	async function runHouseholdMutation(action: () => Promise<unknown>) {
		options.setHouseholdBusy(true);
		options.setError('');
		try {
			await action();
		} catch (e) {
			options.setError((e as Error).message);
		} finally {
			options.setHouseholdBusy(false);
		}
	}

	async function household() {
		options.setMobileNav(false);
		if (!options.getUser()) {
			options.openAuthentication();
			return;
		}
		options.setModal('household');
		await runHouseholdMutation(refreshHousehold);
	}

	async function invite() {
		if (!options.getCanManageHousehold() || options.isHouseholdBusy()) return;
		await runHouseholdMutation(async () => {
			const result = await options.createInviteRequest();
			options.setInviteCode(result.inviteCode);
			options.setCurrentInviteId(result.inviteId);
			await refreshHousehold();
			options.notify('Invite ready. Share it with someone you cook with.');
		});
	}

	async function revokeInvite(inviteId: string) {
		if (!options.getCanManageHousehold() || options.isHouseholdBusy()) return;
		await runHouseholdMutation(async () => {
			await options.revokeInviteRequest(inviteId);
			if (options.getCurrentInviteId() === inviteId) {
				clearActiveInvite();
			}
			await refreshHousehold();
			options.notify('Invitation revoked.');
		});
	}

	function askRemoveMember(member: HouseholdMemberSummary) {
		if (
			options.isHouseholdBusy() ||
			!options.getCanManageHousehold() ||
			member.role === 'owner' ||
			member.id === options.getUser()?.id
		) {
			return;
		}
		options.setMemberToRemove(member);
		options.setModal('removeMember');
		options.setError('');
	}

	async function confirmRemoveMember() {
		const target = options.getMemberToRemove();
		if (options.isHouseholdBusy() || !options.getCanManageHousehold() || !target) return;
		const memberId = target.id;
		await runHouseholdMutation(async () => {
			await options.removeMemberRequest(memberId);
			await refreshHousehold();
			options.setModal('household');
			options.setMemberToRemove(null);
			options.notify('Member removed from the household.');
		});
	}

	async function openLeaveHousehold() {
		if (options.isHouseholdBusy()) return;
		options.setMobileNav(false);
		if (!options.getUser()) {
			options.openAuthentication();
			return;
		}
		options.setError('');
		options.setHouseholdBusy(true);
		try {
			const data = await refreshHousehold();
			if ((data.members ?? []).length <= 1) {
				options.setModal('household');
				options.notify('You already have your own personal kitchen.');
			} else {
				options.setModal('leave');
			}
		} catch (e) {
			options.setModal('household');
			options.setError((e as Error).message);
		} finally {
			options.setHouseholdBusy(false);
		}
	}

	async function executeHouseholdTransition(
		mutateHousehold: () => Promise<HouseholdRosterPayload>,
		afterMutated?: () => void
	) {
		let mutated = false;
		options.setSyncing(true);
		try {
			options.cancelSaveTimer();
			await options.flushKitchen();
			await runHouseholdTransition({
				mutateHousehold,
				onMutated: () => {
					mutated = true;
					options.resetKitchenForHouseholdChange();
					options.setJoinCode('');
					clearActiveInvite();
					afterMutated?.();
				},
				refreshAuth: options.refreshAuth,
				fetchState: options.fetchState,
				adoptState: options.adoptState,
				applyRoster: applyHouseholdRoster
			});
		} catch (e) {
			if (mutated) options.setModal('household');
			throw e;
		} finally {
			options.setSyncing(false);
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
		if (options.isHouseholdBusy()) return;
		const confirmed = eventOrConfirm === true;
		options.setError('');
		const currentCode = options.getJoinCode();
		if (validateInviteCode(currentCode)) {
			if (options.getModal() !== 'household') options.setModal('household');
			options.setFormSubmitted(true);
			await options.afterUiChange();
			options.focusInvalidField();
			return;
		}
		options.setFormSubmitted(false);
		options.setHouseholdBusy(true);
		try {
			await executeHouseholdTransition(() =>
				options.joinRequest({
					code: currentCode.trim(),
					confirmReplace: confirmed
				})
			);
			options.setModal('household');
			options.notify('Welcome to your shared kitchen.');
		} catch (e) {
			const err = e as Error & { status?: number; code?: string };
			if (!confirmed && err.status === 409 && err.code === 'confirm_replace') {
				options.setError('');
				options.setModal('confirmJoin');
				return;
			}
			options.setError(err.message);
			if (options.getModal() === 'household') {
				await options.afterUiChange();
				options.focusInvalidField();
			}
		} finally {
			options.setHouseholdBusy(false);
		}
	}

	async function leaveHousehold() {
		if (options.isBusy() || options.isHouseholdBusy()) return;
		options.setBusy(true);
		options.setHouseholdBusy(true);
		options.setError('');
		try {
			await executeHouseholdTransition(options.leaveRequest, () => {
				options.setMemberToRemove(null);
			});
			options.setModal('');
			options.notify('You now have your own kitchen.');
		} catch (e) {
			options.setError((e as Error).message);
		} finally {
			options.setBusy(false);
			options.setHouseholdBusy(false);
		}
	}

	return {
		clearActiveInvite,
		applyHouseholdRoster,
		refreshHousehold,
		runHouseholdMutation,
		household,
		invite,
		revokeInvite,
		askRemoveMember,
		confirmRemoveMember,
		openLeaveHousehold,
		executeHouseholdTransition,
		join,
		leaveHousehold
	};
}

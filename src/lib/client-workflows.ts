import {
	HOST_CONNECTION_ID,
	type CatalogProvider,
	type ConnectionModel
} from '#lib/ai-connections.ts';
import { createNewUserState, createUnhydratedState, defaultPreferences } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import {
	clearSessionImportClip,
	INCOMING_IMPORT_QUERY_PARAMS,
	MAX_IMPORT_TEXT_LENGTH,
	MAX_IMPORT_URL_LENGTH,
	parseIncomingImportParams,
	PENDING_IMPORT_CLIP_SESSION_KEY,
	type IncomingImportClip
} from '#lib/import-session.ts';
import { clearSampleData, hasSampleData } from '#lib/kitchen-workflows.ts';
import { canonicalEqual, mergeKitchenStates } from '#lib/offline-sync.ts';
import type { AppState, Preferences, User } from '#lib/types.ts';

export { canonicalEqual };

type StarterStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type ChatGPTAccountSummary = {
	id: string;
	connected: boolean;
	planEnabled: boolean;
	updatedAt?: number;
};

export type AccountCatalogPayload = {
	providers: Array<{ models: ConnectionModel[] }>;
};

export type ChatGPTConnectionSummary = {
	host?: { model: string } | null;
	accounts: ChatGPTAccountSummary[];
};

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

export type SettledValue<T> =
	{ status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown };

function settle<T>(promise: Promise<T>): Promise<SettledValue<T>> {
	return promise.then(
		(value) => ({ status: 'fulfilled' as const, value }),
		(reason) => ({ status: 'rejected' as const, reason })
	);
}

/** Resolve the active or fallback personal ChatGPT account without mutating saved preferences. */
export function resolveChatGPTAccount<T extends ChatGPTAccountSummary>(
	preferences: Pick<Preferences, 'chatgptAccountId'>,
	accounts: readonly T[]
): T | undefined {
	const personalAccounts = accounts.filter((account) => account.id !== HOST_CONNECTION_ID);
	if (!personalAccounts.length) return undefined;
	const preferredId = preferences.chatgptAccountId?.trim();
	if (preferredId && preferredId !== HOST_CONNECTION_ID) {
		const matching = personalAccounts.find((account) => account.id === preferredId);
		if (matching) return matching;
	}
	return (
		personalAccounts.find((account) => account.connected && account.planEnabled) ??
		personalAccounts[0]
	);
}

/** Return the resolved personal ChatGPT account ID without mutating saved preferences. */
export function resolveChatGPTAccountId(
	preferences: Pick<Preferences, 'chatgptAccountId'>,
	accounts: readonly ChatGPTAccountSummary[]
): string | undefined {
	return resolveChatGPTAccount(preferences, accounts)?.id;
}

const fallbackNotifiedUsers = new Set<string>();

/** True when a user has saved non-default personal AI settings beyond starter defaults or sanitized host state. */
export function hasSavedPersonalAIConfig(
	preferences: Pick<Preferences, 'provider' | 'model' | 'chatgptAccountId' | 'reasoning'>,
	chatGPT?: ChatGPTConnectionSummary
): boolean {
	const preferredId = preferences.chatgptAccountId?.trim();
	if (preferredId && preferredId !== HOST_CONNECTION_ID) {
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
	if (
		preferences.provider !== 'chatgpt' ||
		preferences.chatgptAccountId?.trim() === HOST_CONNECTION_ID
	) {
		return null;
	}
	const account = resolveChatGPTAccount(preferences, accounts);
	return account?.connected && account.planEnabled ? account.id : null;
}

/** Build a stable client cache key for a signed-in user's ChatGPT account catalog snapshot. */
export function formatAccountCatalogKey(
	userId: string,
	accountId: string,
	updatedAt?: number | null
): string {
	return JSON.stringify([userId, accountId, updatedAt ?? null]);
}

/** Return the entitled ChatGPT account catalog key `(userId, accountId, updatedAt)` when active. */
export function entitledChatGPTAccountKey(
	userId: string | null | undefined,
	preferences: Pick<Preferences, 'provider' | 'chatgptAccountId' | 'usePersonalAI'>,
	accounts: ChatGPTAccountSummary[],
	host?: { model: string } | null
): string | null {
	if (!userId) return null;
	const accountId = entitledChatGPTAccountId(preferences, accounts, host);
	if (!accountId) return null;
	const account = accounts.find((candidate) => candidate.id === accountId);
	return account ? formatAccountCatalogKey(userId, accountId, account.updatedAt) : null;
}

function cloneConnectionModels(models: ConnectionModel[]): ConnectionModel[] {
	return models.map((model) => ({
		...model,
		...(model.reasoning
			? {
					reasoning: {
						...model.reasoning,
						efforts: [...model.reasoning.efforts]
					}
				}
			: {})
	}));
}

function cloneAccountCatalogPayload(payload: AccountCatalogPayload): AccountCatalogPayload {
	return {
		providers: Array.isArray(payload?.providers)
			? payload.providers.map((provider) => ({
					...provider,
					models: Array.isArray(provider?.models) ? cloneConnectionModels(provider.models) : []
				}))
			: []
	};
}

export type AccountCatalogCache = {
	peek: (
		userId: string | null | undefined,
		accountId: string | null | undefined,
		updatedAt?: number | null
	) => ConnectionModel[] | null;
	has: (
		userId: string | null | undefined,
		accountId: string | null | undefined,
		updatedAt?: number | null
	) => boolean;
	fetch: (options: {
		userId: string;
		accountId: string;
		updatedAt?: number | null;
		force?: boolean;
		request: () => Promise<AccountCatalogPayload>;
	}) => Promise<AccountCatalogPayload>;
	reconcile: (userId: string | null | undefined, accounts: ChatGPTAccountSummary[]) => void;
	evictAccount: (userId: string | null | undefined, accountId: string | null | undefined) => void;
	clear: () => void;
};

/**
 * Guard and coalesce client ChatGPT account catalog fetches by `(userId, accountId, updatedAt)`.
 * Rejected in-flight requests are evicted immediately without caching errors, and stale completions
 * after `reconcile`, `evictAccount`, or `clear` never repopulate the cache.
 */
export function createAccountCatalogCache(): AccountCatalogCache {
	const entries = new Map<string, AccountCatalogPayload>();
	const inFlight = new Map<string, Promise<AccountCatalogPayload>>();
	const invalidatedTasks = new WeakSet<Promise<AccountCatalogPayload>>();
	let generation = 0;

	const parseKeyParts = (key: string): [string, string, number | null] | null => {
		try {
			const parsed = JSON.parse(key);
			return Array.isArray(parsed) && parsed.length === 3
				? (parsed as [string, string, number | null])
				: null;
		} catch {
			return null;
		}
	};

	const dropKey = (key: string) => {
		entries.delete(key);
		const pending = inFlight.get(key);
		if (pending) {
			invalidatedTasks.add(pending);
			inFlight.delete(key);
		}
	};

	return {
		peek(userId, accountId, updatedAt) {
			if (!userId || !accountId) return null;
			const cached = entries.get(formatAccountCatalogKey(userId, accountId, updatedAt));
			if (!cached) return null;
			return Array.isArray(cached.providers?.[0]?.models)
				? cloneConnectionModels(cached.providers[0].models)
				: [];
		},
		has(userId, accountId, updatedAt) {
			if (!userId || !accountId) return false;
			return entries.has(formatAccountCatalogKey(userId, accountId, updatedAt));
		},
		fetch({ userId, accountId, updatedAt, force = false, request }) {
			const key = formatAccountCatalogKey(userId, accountId, updatedAt);
			if (!force) {
				const cached = entries.get(key);
				if (cached) return Promise.resolve(cloneAccountCatalogPayload(cached));
				const existing = inFlight.get(key);
				if (existing) return existing.then(cloneAccountCatalogPayload);
			} else {
				dropKey(key);
			}
			const fetchGeneration = generation;
			let tracked!: Promise<AccountCatalogPayload>;
			tracked = (async () => {
				try {
					const raw = await request();
					const normalized = cloneAccountCatalogPayload(raw);
					if (generation === fetchGeneration && !invalidatedTasks.has(tracked)) {
						entries.set(key, normalized);
					}
					return cloneAccountCatalogPayload(normalized);
				} finally {
					if (inFlight.get(key) === tracked) {
						inFlight.delete(key);
					}
				}
			})();
			inFlight.set(key, tracked);
			return tracked;
		},
		reconcile(userId, accounts) {
			if (!userId) {
				generation++;
				entries.clear();
				inFlight.clear();
				return;
			}
			const validKeys = new Set<string>();
			for (const account of accounts) {
				if (account.id !== HOST_CONNECTION_ID && account.connected && account.planEnabled) {
					validKeys.add(formatAccountCatalogKey(userId, account.id, account.updatedAt));
				}
			}
			for (const key of [...entries.keys()]) {
				if (!validKeys.has(key)) entries.delete(key);
			}
			for (const [key, pending] of [...inFlight.entries()]) {
				if (!validKeys.has(key)) {
					invalidatedTasks.add(pending);
					inFlight.delete(key);
				}
			}
		},
		evictAccount(userId, accountId) {
			if (!userId || !accountId) return;
			for (const key of new Set([...entries.keys(), ...inFlight.keys()])) {
				const parts = parseKeyParts(key);
				if (parts && parts[0] === userId && parts[1] === accountId) {
					dropKey(key);
				}
			}
		},
		clear() {
			generation++;
			entries.clear();
			inFlight.clear();
		}
	};
}

/**
 * Hydrate a signed-in session after GET /api/auth confirms the user:
 * - Fetches /api/state and (unless returning from ChatGPT OAuth) /api/connections/chatgpt in parallel.
 * - Adopts the kitchen before reconciling ChatGPT preferences so adopted preferences are never overwritten.
 * - Skips a duplicate connections check when returnFromChatGPT delegates to openSettings().
 */
export async function runSignedInHydration<TState, TConnections>(options: {
	returnFromChatGPT: boolean;
	bundledState?: TState | null;
	fetchState: () => Promise<TState>;
	fetchConnections: () => Promise<TConnections>;
	adoptState: (saved: TState) => void;
	openSettings: () => Promise<void>;
	onConnections: (result: TConnections) => void;
	onConnectionsError: (error: unknown) => void;
}): Promise<void> {
	const connectionsTask = options.returnFromChatGPT ? null : settle(options.fetchConnections());
	const saved =
		options.bundledState !== undefined && options.bundledState !== null
			? options.bundledState
			: await options.fetchState();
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
	skipPublicCatalog?: boolean;
	isCurrent: () => boolean;
	getEntitledAccountId: () => string | null;
	getEntitledAccountKey?: () => string | null;
	fetchPublicCatalog: () => Promise<{ providers: CatalogProvider[] }>;
	fetchAccountCatalog: (
		accountId: string
	) => Promise<{ providers: Array<{ models: ConnectionModel[] }> }>;
	onResult: (result: {
		catalog: SettledValue<{ providers: CatalogProvider[] } | null>;
		account: SettledValue<{ providers: Array<{ models: ConnectionModel[] }> } | null>;
		queriedAccountId: string | null;
	}) => void | Promise<void>;
}): Promise<void> {
	const readAccountKey = () => options.getEntitledAccountKey?.() ?? options.getEntitledAccountId();
	let queriedAccountId = options.getEntitledAccountId();
	let queriedAccountKey = queriedAccountId ? readAccountKey() : null;
	const catalogTask: Promise<SettledValue<{ providers: CatalogProvider[] } | null>> =
		options.skipPublicCatalog
			? Promise.resolve({ status: 'fulfilled' as const, value: null })
			: settle(options.fetchPublicCatalog());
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
			const nextAccountKey = nextAccountId ? readAccountKey() : null;
			if (nextAccountId && nextAccountKey !== queriedAccountKey) {
				queriedAccountId = nextAccountId;
				queriedAccountKey = nextAccountKey;
				accountTask = settle(options.fetchAccountCatalog(nextAccountId));
			} else if (!nextAccountId) {
				queriedAccountId = null;
				queriedAccountKey = null;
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
 * Run refreshAuth, remote household revalidation, refreshConnections, and loadModelCatalog
 * concurrently when opening Settings for a signed-in user, while handling identity changes or
 * offline auth errors cleanly.
 */
export async function runOpenSettingsWorkflow(options: {
	initialUserId: string | null;
	getCurrentUserId: () => string | null;
	refreshAuth: () => Promise<{ stateLoaded?: boolean; sessionExpired?: boolean }>;
	revalidateState?: () => Promise<unknown> | void;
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
	if (authResult.status === 'fulfilled' && Boolean(authResult.value.sessionExpired)) return;

	const authReloadedState =
		authResult.status === 'fulfilled' && Boolean(authResult.value.stateLoaded);
	const revalidateTask =
		!authReloadedState && options.revalidateState
			? settle(Promise.resolve().then(() => options.revalidateState!()))
			: null;

	if (!initialCatalogTask || authReloadedState || currentUserId !== options.initialUserId) {
		if (options.onReadyToFocus) {
			await options.onReadyToFocus();
		}
		try {
			await options.loadConnectionsAndCatalog();
		} catch (error) {
			if (options.getCurrentUserId()) options.onError(error);
		}
		if (revalidateTask) {
			const revalidateResult = await revalidateTask;
			if (revalidateResult.status === 'rejected' && options.getCurrentUserId() === currentUserId) {
				options.onError(revalidateResult.reason);
			}
		}
		return;
	}

	const [catalogResult, revalidateResult] = await Promise.all([
		initialCatalogTask,
		revalidateTask ?? Promise.resolve(null)
	]);
	if (catalogResult.status === 'rejected' && options.getCurrentUserId() === options.initialUserId) {
		options.onError(catalogResult.reason);
	}
	if (
		revalidateResult &&
		revalidateResult.status === 'rejected' &&
		options.getCurrentUserId() === options.initialUserId
	) {
		options.onError(revalidateResult.reason);
	}
}

/**
 * Execute a household join or leave transition, skipping duplicate /api/state when refreshAuth
 * already adopted the new household kitchen and applying roster fields from POST /api/household.
 */
export async function runHouseholdTransition<
	TRoster extends {
		user?: User | null;
		state?: AppState | null;
		etag?: string | null;
		members?: unknown[];
		invites?: unknown[];
		canManage?: boolean;
	},
	TState
>(options: {
	mutateHousehold: () => Promise<TRoster>;
	onMutated: (roster: TRoster) => void;
	adoptBundledTransition?: (transition: {
		user: User;
		state: AppState;
		etag: string | null;
	}) => void;
	refreshAuth: () => Promise<{ stateLoaded?: boolean }>;
	fetchState: () => Promise<TState>;
	adoptState: (state: TState) => void;
	applyRoster: (roster: TRoster) => void;
}): Promise<void> {
	const roster = await options.mutateHousehold();
	options.onMutated(roster);
	options.applyRoster(roster);
	if (roster.user && 'state' in roster && options.adoptBundledTransition) {
		options.adoptBundledTransition({
			user: roster.user,
			state: roster.state || createNewUserState(),
			etag: typeof roster.etag === 'string' && roster.etag ? roster.etag : null
		});
		return;
	}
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
	refreshAuth: () => Promise<{ stateLoaded?: boolean; sessionExpired?: boolean }>;
	getCurrentUser: () => User | null;
	onSignedOut: () => void;
	restoreContext: (user: User) => void;
	hasPendingEdits: () => boolean;
	fetchState: () => Promise<TState>;
	adoptState: (latest: TState) => void;
	retrySync: () => Promise<void>;
}): Promise<void> {
	const auth = await options.refreshAuth();
	if (auth.sessionExpired) return;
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

const baselineNewUserKitchen = sanitizeKitchenState(createNewUserState());

/**
 * Return true when a guest kitchen contains user-added or edited pantry items, recipes, meals,
 * shopping list entries, or saved menus beyond untouched starter sample data.
 */
export function hasGuestKitchenEdits(kitchen: AppState, now?: Date): boolean {
	const cleaned = clearSampleData(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))), now);
	if (cleaned.pantry.length > 0) return true;
	if (cleaned.meals.length > 0) return true;
	if (cleaned.shopping.length > 0) return true;
	if ((cleaned.menus?.length ?? 0) > 0) return true;
	if (cleaned.dismissedShopping && Object.keys(cleaned.dismissedShopping).length > 0) return true;
	const normalizeRecipes = (recipes: AppState['recipes']) =>
		recipes.map(({ rating: _rating, ...recipe }) => recipe);
	return !canonicalEqual(
		normalizeRecipes(cleaned.recipes),
		normalizeRecipes(baselineNewUserKitchen.recipes)
	);
}

/**
 * Sanitize and strip untouched sample records from a guest kitchen before local registration,
 * or return null for sign-in or invite-code registration so guest items never leak into a shared household.
 */
export function prepareGuestKitchenForAuth(
	authMode: string,
	kitchen: AppState,
	now?: Date,
	inviteCode?: string
): AppState | null {
	if (authMode !== 'register') return null;
	if (inviteCode?.trim()) return null;
	return clearSampleData(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))), now);
}

/**
 * Execute local sign-in or registration, stripping untouched sample data on registration while
 * leaving the live guest kitchen untouched if /api/auth fails.
 */
export async function runLocalAuthenticateWorkflow(options: {
	authMode: string;
	inviteCode?: string;
	getKitchen: () => AppState;
	authenticateRequest: () => Promise<{
		user: User;
		state?: AppState | null;
		etag?: string | null;
	}>;
	onAuthenticated: (user: User, initialKitchen: AppState, newAccountBaseline?: AppState) => void;
	stageGuestKitchen: (guestKitchen: AppState, newAccountBaseline: AppState) => void;
	hasSyncError: () => boolean;
	clearGuestStorage: () => void;
	fetchState: () => Promise<{ state?: AppState | null; etag?: string | null }>;
	createState: (state: AppState) => Promise<{ state?: AppState | null; etag?: string | null }>;
	adoptKitchen: (state: AppState, etag?: string | null) => void;
	hasPendingSnapshot: () => boolean;
	syncKitchen: () => Promise<void>;
	isOnline: () => boolean;
	retrySync: () => Promise<void>;
	failStateLoad: (message: string) => void;
	now?: Date;
}): Promise<{ user: User; guestKitchen: AppState | null; stateLoaded: boolean }> {
	const redeemingInvite = options.authMode === 'register' && Boolean(options.inviteCode?.trim());
	const guestKitchen = prepareGuestKitchenForAuth(
		options.authMode,
		options.getKitchen(),
		options.now,
		options.inviteCode
	);
	const newAccountBaseline = guestKitchen ? createNewUserState() : undefined;
	const result = await options.authenticateRequest();
	const authenticatedUser = result.user;
	options.onAuthenticated(
		authenticatedUser,
		guestKitchen ?? createUnhydratedState(),
		newAccountBaseline
	);
	if (guestKitchen && newAccountBaseline) {
		options.stageGuestKitchen(guestKitchen, newAccountBaseline);
		if (!options.hasSyncError()) {
			options.clearGuestStorage();
		}
	} else if (redeemingInvite) {
		options.clearGuestStorage();
	}
	let stateLoaded = false;
	try {
		const saved =
			result.state !== undefined
				? { state: result.state, etag: result.etag ?? null }
				: await options.fetchState();
		if (guestKitchen) {
			options.adoptKitchen(saved.state || newAccountBaseline!, saved.etag);
			if (!saved.state && !options.hasPendingSnapshot()) {
				const created = await options.createState(guestKitchen);
				options.adoptKitchen(created.state || guestKitchen, created.etag);
			} else {
				await options.syncKitchen();
			}
		} else if (saved.state) {
			options.adoptKitchen(saved.state, saved.etag);
			if (options.isOnline() && options.hasPendingSnapshot()) await options.retrySync();
		} else {
			const initial = createNewUserState();
			const created = await options.createState(initial);
			options.adoptKitchen(created.state || initial, created.etag);
			if (options.isOnline() && options.hasPendingSnapshot()) await options.retrySync();
		}
		stateLoaded = true;
	} catch (stateError) {
		options.failStateLoad((stateError as Error).message);
	}
	return { user: authenticatedUser, guestKitchen, stateLoaded };
}

/**
 * Return true when command execution changed any kitchen collection or preference relative to previousState.
 */
export function hasKitchenUndoDelta(previousState: AppState, appliedState: AppState): boolean {
	return !canonicalEqual(previousState, appliedState);
}

/**
 * Verify every lot, item, recipe, meal, and preference modified between previousState and
 * appliedState still matches appliedState in currentState before applying a three-way undo.
 */
export function hasUnalteredTouchedEntities(
	previousState: AppState,
	appliedState: AppState,
	currentState: AppState
): boolean {
	for (const section of ['pantry', 'shopping', 'recipes', 'meals'] as const) {
		const previousById = new Map(previousState[section].map((item) => [item.id, item]));
		const appliedById = new Map(appliedState[section].map((item) => [item.id, item]));
		const currentById = new Map(currentState[section].map((item) => [item.id, item]));
		for (const id of new Set([...previousById.keys(), ...appliedById.keys()])) {
			const before = previousById.get(id);
			const after = appliedById.get(id);
			if (canonicalEqual(before, after)) continue;
			if (!canonicalEqual(currentById.get(id), after)) return false;
		}
	}
	const previousPrefs = previousState.preferences as Record<string, unknown>;
	const appliedPrefs = appliedState.preferences as Record<string, unknown>;
	const currentPrefs = currentState.preferences as Record<string, unknown>;
	for (const key of new Set([...Object.keys(previousPrefs), ...Object.keys(appliedPrefs)])) {
		if (key === 'ratings') {
			const previousRatings = previousState.preferences.ratings ?? {};
			const appliedRatings = appliedState.preferences.ratings ?? {};
			const currentRatings = currentState.preferences.ratings ?? {};
			for (const recipeId of new Set([
				...Object.keys(previousRatings),
				...Object.keys(appliedRatings)
			])) {
				if (canonicalEqual(previousRatings[recipeId], appliedRatings[recipeId])) continue;
				if (!canonicalEqual(currentRatings[recipeId], appliedRatings[recipeId])) return false;
			}
			continue;
		}
		if (canonicalEqual(previousPrefs[key], appliedPrefs[key])) continue;
		if (!canonicalEqual(currentPrefs[key], appliedPrefs[key])) return false;
	}
	return true;
}

/**
 * Reverse the delta from previousState -> appliedState onto currentState via three-way merge while
 * preserving disjoint edits and blocking Undo when touched entities changed or conflicts arise.
 */
export function mergeKitchenUndo(
	appliedState: AppState,
	previousState: AppState,
	currentState: AppState
): AppState | null {
	if (hasUnalteredTouchedEntities(previousState, appliedState, currentState)) {
		const merged = mergeKitchenStates(appliedState, previousState, currentState);
		if (!merged.conflicts.length) return merged.state;
	}
	const sanitizedApplied = sanitizeKitchenState(appliedState);
	if (!canonicalEqual(appliedState, sanitizedApplied)) {
		const sanitizedPrevious = sanitizeKitchenState(previousState);
		const sanitizedCurrent = sanitizeKitchenState(currentState);
		if (hasUnalteredTouchedEntities(sanitizedPrevious, sanitizedApplied, sanitizedCurrent)) {
			const merged = mergeKitchenStates(sanitizedApplied, sanitizedPrevious, sanitizedCurrent);
			if (!merged.conflicts.length) return merged.state;
		}
	}
	return null;
}

export type WorkflowOwner = {
	userId: string;
	householdId: string;
};

export type WorkflowAttempt<Context = void> = {
	readonly id: number;
	readonly owner: WorkflowOwner;
	readonly context: Context;
	readonly controller: AbortController;
	readonly signal: AbortSignal;
};

export type ScopedWorkflow<Context = void> = {
	readonly busy: boolean;
	readonly context: Context | undefined;
	readonly generation: number;
	reserve: () => number;
	isReserved: (attemptId: number) => boolean;
	start: (
		owner: WorkflowOwner,
		context: Context,
		expectedAttemptId?: number
	) => WorkflowAttempt<Context> | null;
	isCurrent: (
		attempt: WorkflowAttempt<Context>,
		user: Pick<User, 'id' | 'householdId'> | null | undefined
	) => boolean;
	finish: (attemptId: number) => void;
	cancel: () => boolean;
};

/** Snapshot the active signed-in account and household identity before starting an AI workflow. */
export function snapshotWorkflowOwner(
	user: Pick<User, 'id' | 'householdId'> | null | undefined
): WorkflowOwner | null {
	if (!user?.id || !user?.householdId) return null;
	return { userId: user.id, householdId: user.householdId };
}

/** Verify that the signed-in account and household still match the workflow's initiating owner. */
export function matchesWorkflowOwner(
	owner: WorkflowOwner | null | undefined,
	user: Pick<User, 'id' | 'householdId'> | null | undefined
): boolean {
	return Boolean(
		owner && user && user.id === owner.userId && user.householdId === owner.householdId
	);
}

/** Create an isolated abortable workflow controller with pre-flight reservation and owner guards. */
export function createScopedWorkflow<Context = void>(options?: {
	onBusyChange?: (busy: boolean) => void;
	onContextChange?: (context: Context | undefined) => void;
}): ScopedWorkflow<Context> {
	let generation = 0;
	let activeBusy = false;
	let reserved = false;
	let activeContext: Context | undefined = undefined;
	let activeController: AbortController | undefined;

	const setBusy = (next: boolean) => {
		if (activeBusy === next) return;
		activeBusy = next;
		options?.onBusyChange?.(next);
	};

	const setContext = (next: Context | undefined) => {
		if (Object.is(activeContext, next)) return;
		activeContext = next;
		options?.onContextChange?.(next);
	};

	return {
		get busy() {
			return activeBusy;
		},
		get context() {
			return activeContext;
		},
		get generation() {
			return generation;
		},
		reserve() {
			const id = ++generation;
			reserved = true;
			activeController?.abort();
			activeController = undefined;
			setContext(undefined);
			setBusy(false);
			return id;
		},
		isReserved(attemptId: number) {
			return reserved && attemptId === generation;
		},
		start(owner: WorkflowOwner, context: Context, expectedAttemptId?: number) {
			if (expectedAttemptId !== undefined && (!reserved || expectedAttemptId !== generation)) {
				return null;
			}
			const id = expectedAttemptId ?? ++generation;
			reserved = false;
			activeController?.abort();
			const controller = new AbortController();
			activeController = controller;
			setContext(context);
			setBusy(true);
			return {
				id,
				owner,
				context,
				controller,
				signal: controller.signal
			};
		},
		isCurrent(attempt, user) {
			return (
				attempt.id === generation &&
				!attempt.signal.aborted &&
				matchesWorkflowOwner(attempt.owner, user)
			);
		},
		finish(attemptId: number) {
			if (attemptId !== generation) return;
			reserved = false;
			activeController = undefined;
			setContext(undefined);
			setBusy(false);
		},
		cancel() {
			const hadPending = activeBusy || reserved || Boolean(activeController);
			generation++;
			reserved = false;
			activeController?.abort();
			activeController = undefined;
			setContext(undefined);
			setBusy(false);
			return hadPending;
		}
	};
}

export const RESET_TOKEN_SESSION_KEY = 'flavorithm-reset-token';
const MAX_RESET_TOKEN_LENGTH = 512;

type ResetTokenSessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Store an active password reset token in tab-scoped sessionStorage only (never localStorage). */
export function persistSessionResetToken(
	sessionStorage: Pick<Storage, 'setItem'> | null | undefined,
	token: string
): boolean {
	const trimmed = token.trim();
	if (!trimmed || trimmed.length > MAX_RESET_TOKEN_LENGTH || !sessionStorage) return false;
	try {
		sessionStorage.setItem(RESET_TOKEN_SESSION_KEY, trimmed);
		return true;
	} catch {
		return false;
	}
}

/** Read a tab-scoped password reset token from sessionStorage if valid. */
export function readSessionResetToken(
	sessionStorage: Pick<Storage, 'getItem'> | null | undefined
): string {
	if (!sessionStorage) return '';
	try {
		const raw = sessionStorage.getItem(RESET_TOKEN_SESSION_KEY);
		const trimmed = typeof raw === 'string' ? raw.trim() : '';
		return trimmed && trimmed.length <= MAX_RESET_TOKEN_LENGTH ? trimmed : '';
	} catch {
		return '';
	}
}

/** Remove any tab-scoped password reset token from sessionStorage. */
export function clearSessionResetToken(
	sessionStorage: Pick<Storage, 'removeItem'> | null | undefined
): void {
	if (!sessionStorage) return;
	try {
		sessionStorage.removeItem(RESET_TOKEN_SESSION_KEY);
	} catch {
		// Ignore blocked or unavailable sessionStorage.
	}
}

/**
 * Resolve the active password reset token at page mount:
 * - Managed-auth installations clear any stored token and never open local password reset.
 * - A fresh `?reset=` query token is saved to tab-scoped sessionStorage and opens the reset dialog.
 * - Reloading the tab after `?reset=` was scrubbed restores the token for one-click reopen in Sign in.
 */
export function resolveInitialResetToken(options: {
	urlResetToken: string | null;
	managedAuth: boolean;
	sessionStorage?: ResetTokenSessionStorage | null;
}): { resetToken: string; openResetModal: boolean } {
	if (options.managedAuth) {
		clearSessionResetToken(options.sessionStorage);
		return { resetToken: '', openResetModal: false };
	}
	const incoming = options.urlResetToken?.trim() ?? '';
	if (incoming && incoming.length <= MAX_RESET_TOKEN_LENGTH) {
		persistSessionResetToken(options.sessionStorage, incoming);
		return { resetToken: incoming, openResetModal: true };
	}
	const stored = readSessionResetToken(options.sessionStorage);
	return { resetToken: stored, openResetModal: false };
}

export { clearSessionImportClip, PENDING_IMPORT_CLIP_SESSION_KEY };

export const PENDING_IMPORT_CLIP_TTL_MS = 15 * 60 * 1000;

type ImportClipReadStorage = Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'removeItem'>>;

function clearInvalidImportClip(sessionStorage: ImportClipReadStorage): void {
	if (typeof sessionStorage.removeItem === 'function') {
		clearSessionImportClip(sessionStorage as Pick<Storage, 'removeItem'>);
	}
}

/** Store a pending external recipe clip in tab-scoped sessionStorage only (never localStorage). */
export function persistSessionImportClip(
	sessionStorage: Pick<Storage, 'setItem'> | null | undefined,
	clip: IncomingImportClip,
	now: number = Date.now()
): boolean {
	if (!sessionStorage) return false;
	const url = clip.url.trim();
	const text = clip.text.trim().slice(0, MAX_IMPORT_TEXT_LENGTH);
	if ((!url && !text) || url.length > MAX_IMPORT_URL_LENGTH) return false;
	const savedAt = Number.isFinite(now) ? now : Date.now();
	try {
		sessionStorage.setItem(PENDING_IMPORT_CLIP_SESSION_KEY, JSON.stringify({ url, text, savedAt }));
		return true;
	} catch {
		return false;
	}
}

/** Read a pending external recipe clip from tab-scoped sessionStorage if valid and unexpired. */
export function readSessionImportClip(
	sessionStorage: ImportClipReadStorage | null | undefined,
	now: number = Date.now()
): IncomingImportClip | null {
	if (!sessionStorage) return null;
	try {
		const raw = sessionStorage.getItem(PENDING_IMPORT_CLIP_SESSION_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { url?: unknown; text?: unknown; savedAt?: unknown };
		const savedAt = typeof parsed?.savedAt === 'number' ? parsed.savedAt : Number.NaN;
		const currentTime = Number.isFinite(now) ? now : Date.now();
		if (
			!Number.isFinite(savedAt) ||
			savedAt > currentTime + PENDING_IMPORT_CLIP_TTL_MS ||
			currentTime - savedAt > PENDING_IMPORT_CLIP_TTL_MS
		) {
			clearInvalidImportClip(sessionStorage);
			return null;
		}
		const url = typeof parsed?.url === 'string' ? parsed.url.trim() : '';
		const text =
			typeof parsed?.text === 'string' ? parsed.text.trim().slice(0, MAX_IMPORT_TEXT_LENGTH) : '';
		if ((!url && !text) || url.length > MAX_IMPORT_URL_LENGTH) {
			clearInvalidImportClip(sessionStorage);
			return null;
		}
		return { url, text };
	} catch {
		clearInvalidImportClip(sessionStorage);
		return null;
	}
}

/**
 * Resolve any incoming recipe clip from mount query parameters or tab-scoped sessionStorage.
 * Query parameters take precedence and are persisted to sessionStorage so they survive auth redirects.
 */
export function resolveInitialImportClip(options: {
	searchParams: URLSearchParams;
	sessionStorage?: ResetTokenSessionStorage | null;
	now?: number;
}): { clip: IncomingImportClip | null; fromQuery: boolean; hadQueryParams: boolean } {
	const hadQueryParams = INCOMING_IMPORT_QUERY_PARAMS.some((param) =>
		options.searchParams.has(param)
	);
	const incoming = hadQueryParams ? parseIncomingImportParams(options.searchParams) : null;
	if (incoming) {
		persistSessionImportClip(options.sessionStorage, incoming, options.now);
		return { clip: incoming, fromQuery: true, hadQueryParams };
	}
	const stored = readSessionImportClip(options.sessionStorage, options.now);
	return { clip: stored, fromQuery: false, hadQueryParams };
}

/**
 * Append a safe same-origin `returnTo` query parameter to a managed login URL when the current
 * location has a non-root path, query string, or hash, preserving `/auth/login` verbatim at `/`.
 */
export function buildManagedLoginUrl(loginUrl: string, currentHref?: string): string {
	const fallback = loginUrl || '/auth/login';
	if (!currentHref) return fallback;
	try {
		const current = new URL(currentHref);
		const returnTo = `${current.pathname}${current.search}${current.hash}`;
		if (!returnTo || returnTo === '/') return fallback;
		const target = new URL(fallback, current.origin);
		if (target.origin !== current.origin || target.searchParams.has('returnTo')) {
			return fallback;
		}
		target.searchParams.set('returnTo', returnTo);
		return `${target.pathname}${target.search}${target.hash}`;
	} catch {
		return fallback;
	}
}

/** True when a logout request failed because the network/server was unreachable rather than an HTTP response error. */
export function isConnectivityLogoutError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return true;
	const status = (error as { status?: unknown }).status;
	return typeof status !== 'number';
}

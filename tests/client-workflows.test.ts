import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyButlerCommands } from '../src/lib/butler.ts';
import { createInitialState, createNewUserState, defaultPreferences } from '../src/lib/data.ts';
import { buildShoppingList } from '../src/lib/domain.ts';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import {
	RESET_TOKEN_SESSION_KEY,
	applyScopedNutritionResult,
	clearSessionResetToken,
	createScopedWorkflow,
	entitledChatGPTAccountId,
	hasKitchenUndoDelta,
	hasUnalteredTouchedEntities,
	isConnectivityLogoutError,
	matchesWorkflowOwner,
	mergeKitchenUndo,
	persistSessionResetToken,
	prepareGuestKitchenForAuth,
	readSessionResetToken,
	resolveChatGPTAccount,
	resolveChatGPTAccountId,
	resolveInitialResetToken,
	runConcurrentModelCatalog,
	runHouseholdTransition,
	runLocalAuthenticateWorkflow,
	runOpenSettingsWorkflow,
	runReconnectWorkflow,
	runSampleCleanupWorkflow,
	runSignedInHydration,
	snapshotWorkflowOwner
} from '../src/lib/client-workflows.ts';
import {
	clearGuestData,
	clearGuestKitchen,
	sanitizeKitchenState
} from '../src/lib/guest-storage.ts';
import {
	addPantryItems,
	hasSampleData,
	normalizeIngredientName,
	promoteSampleIngredient,
	reconcileShoppingList
} from '../src/lib/kitchen-workflows.ts';
import { applyRecipeRating } from '../src/lib/recipe-detail.ts';
import { createDraftBaseline } from '../src/lib/recipe-draft.ts';
import { validateKitchenState } from '../src/lib/state-schema.ts';
import type { AppState, Preferences, Recipe, User } from '../src/lib/types.ts';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function memoryStorage() {
	const values = new Map<string, string>();
	return {
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
		removeItem: (key: string) => {
			values.delete(key);
		}
	};
}

test('signed-in startup dispatches /api/state and /api/connections/chatgpt concurrently and derives active ChatGPT account after adoptKitchen without mutating saved preferences', async () => {
	const stateDeferred = deferred<{ state: AppState }>();
	const connectionsDeferred = deferred<{
		host: null;
		accounts: Array<{ id: string; connected: boolean; planEnabled: boolean }>;
	}>();
	const events: string[] = [];
	let preferences: Preferences = { ...defaultPreferences, provider: 'chatgpt', model: 'gpt-4.1' };
	let connectedAccounts: Array<{ id: string; connected: boolean; planEnabled: boolean }> = [];

	const hydration = runSignedInHydration({
		returnFromChatGPT: false,
		fetchState: () => {
			events.push('start:/api/state');
			return stateDeferred.promise;
		},
		fetchConnections: () => {
			events.push('start:/api/connections/chatgpt');
			return connectionsDeferred.promise;
		},
		adoptState: (saved) => {
			events.push('adoptKitchen');
			preferences = structuredClone(saved.state.preferences);
		},
		openSettings: async () => {
			events.push('openSettings');
		},
		onConnections: (result) => {
			events.push('onConnections');
			connectedAccounts = result.accounts;
		},
		onConnectionsError: () => {
			events.push('connectionsError');
		}
	});

	assert.deepEqual(events, ['start:/api/connections/chatgpt', 'start:/api/state']);

	// Even when /api/connections/chatgpt finishes before /api/state, connection handling waits until after adoptKitchen.
	connectionsDeferred.resolve({
		host: null,
		accounts: [{ id: 'acct-entitled', connected: true, planEnabled: true }]
	});
	await Promise.resolve();
	assert.deepEqual(events, ['start:/api/connections/chatgpt', 'start:/api/state']);

	const remoteState = createNewUserState();
	remoteState.preferences.provider = 'chatgpt';
	remoteState.preferences.chatgptAccountId = 'stale-account';
	stateDeferred.resolve({ state: remoteState });
	await hydration;

	assert.deepEqual(events, [
		'start:/api/connections/chatgpt',
		'start:/api/state',
		'adoptKitchen',
		'onConnections'
	]);
	// Saved preferences remain untouched during passive hydration while active account resolves to acct-entitled.
	assert.equal(preferences.chatgptAccountId, 'stale-account');
	assert.equal(resolveChatGPTAccount(preferences, connectedAccounts)?.id, 'acct-entitled');
	assert.equal(entitledChatGPTAccountId(preferences, connectedAccounts), 'acct-entitled');
});

test('returnFromChatGPT startup delegates to openSettings and skips a duplicate refreshConnections call', async () => {
	const events: string[] = [];
	await runSignedInHydration({
		returnFromChatGPT: true,
		fetchState: async () => {
			events.push('fetch:/api/state');
			return { state: createNewUserState() };
		},
		fetchConnections: async () => {
			events.push('duplicate:/api/connections/chatgpt');
			return { accounts: [] };
		},
		adoptState: () => {
			events.push('adoptKitchen');
		},
		openSettings: async () => {
			events.push('openSettings:/api/connections/chatgpt');
		},
		onConnections: () => {
			events.push('onConnections');
		},
		onConnectionsError: () => {
			events.push('onConnectionsError');
		}
	});

	assert.deepEqual(events, [
		'fetch:/api/state',
		'adoptKitchen',
		'openSettings:/api/connections/chatgpt'
	]);
});

test('openSettings dispatches refreshAuth, refreshConnections, and loadModelCatalog in 1 concurrent HTTP stage', async () => {
	const authDeferred = deferred<{ stateLoaded: boolean }>();
	const connectionsDeferred = deferred<void>();
	const catalogDeferred = deferred<{ providers: [] }>();
	const accountDeferred = deferred<{
		providers: [{ models: Array<{ id: string; name: string; vision: boolean }> }];
	}>();
	const started: string[] = [];
	const preferences: Preferences = {
		...defaultPreferences,
		provider: 'chatgpt',
		chatgptAccountId: 'acct-1'
	};
	const accounts = [{ id: 'acct-1', connected: true, planEnabled: true }];
	let accountModels: Array<{ id: string }> = [];

	const workflow = runOpenSettingsWorkflow({
		initialUserId: 'user-1',
		getCurrentUserId: () => 'user-1',
		refreshAuth: () => {
			started.push('GET /api/auth');
			return authDeferred.promise;
		},
		loadConnectionsAndCatalog: () => {
			const connTask = (() => {
				started.push('GET /api/connections/chatgpt');
				return connectionsDeferred.promise;
			})();
			return runConcurrentModelCatalog({
				connectionsTask: connTask,
				isCurrent: () => true,
				getEntitledAccountId: () => entitledChatGPTAccountId(preferences, accounts),
				fetchPublicCatalog: () => {
					started.push('GET /api/models');
					return catalogDeferred.promise;
				},
				fetchAccountCatalog: (accountId) => {
					started.push(`GET /api/models?connection=chatgpt&accountId=${accountId}`);
					return accountDeferred.promise;
				},
				onResult: ({ account }) => {
					if (account.status === 'fulfilled')
						accountModels = account.value?.providers[0]?.models || [];
				}
			});
		},
		onError: (err) => {
			throw err;
		}
	});

	assert.deepEqual(started, [
		'GET /api/auth',
		'GET /api/connections/chatgpt',
		'GET /api/models',
		'GET /api/models?connection=chatgpt&accountId=acct-1'
	]);

	connectionsDeferred.resolve();
	catalogDeferred.resolve({ providers: [] });
	accountDeferred.resolve({
		providers: [{ models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }] }]
	});
	authDeferred.resolve({ stateLoaded: false });
	await workflow;

	assert.equal(started.length, 4);
	assert.deepEqual(
		accountModels.map((m) => m.id),
		['gpt-5']
	);
});

test('refreshAISettings and changeConnection fetch entitled ChatGPT models when refreshConnections changes chatgptAccountId or enables an unqueried account', async () => {
	// Subcase A: unqueried activeChatGPTAccount becomes planEnabled during refreshConnections.
	const preferencesA: Preferences = {
		...defaultPreferences,
		provider: 'chatgpt',
		chatgptAccountId: 'acct-pending'
	};
	let accountsA = [{ id: 'acct-pending', connected: true, planEnabled: false }];
	const callsA: string[] = [];
	const catalogA = deferred<{ providers: [] }>();
	let modelsA: string[] = [];

	const runA = runConcurrentModelCatalog({
		connectionsTask: Promise.resolve().then(() => {
			callsA.push('resolved:/api/connections/chatgpt');
			accountsA = [{ id: 'acct-pending', connected: true, planEnabled: true }];
		}),
		isCurrent: () => true,
		getEntitledAccountId: () => entitledChatGPTAccountId(preferencesA, accountsA),
		fetchPublicCatalog: () => {
			callsA.push('start:/api/models');
			return catalogA.promise;
		},
		fetchAccountCatalog: async (accountId) => {
			callsA.push(`start:/api/models?connection=chatgpt&accountId=${accountId}`);
			return {
				providers: [{ models: [{ id: 'codex-mini', name: 'Codex Mini', vision: true }] }]
			};
		},
		onResult: ({ account }) => {
			if (account.status === 'fulfilled')
				modelsA = (account.value?.providers[0]?.models || []).map((m) => m.id);
		}
	});

	await new Promise((resolve) => setTimeout(resolve, 0));
	// Follow-up account catalog request starts immediately after connections settle, before slow /api/models finishes.
	assert.deepEqual(callsA, [
		'start:/api/models',
		'resolved:/api/connections/chatgpt',
		'start:/api/models?connection=chatgpt&accountId=acct-pending'
	]);
	catalogA.resolve({ providers: [] });
	await runA;
	assert.deepEqual(modelsA, ['codex-mini']);

	// Subcase B: refreshConnections replaces acct-old with acct-new without mutating saved preferences.
	const preferencesB: Preferences = {
		...defaultPreferences,
		provider: 'chatgpt',
		chatgptAccountId: 'acct-old'
	};
	let accountsB = [{ id: 'acct-old', connected: true, planEnabled: true }];
	const callsB: string[] = [];
	let modelsB: string[] = [];

	await runConcurrentModelCatalog({
		connectionsTask: Promise.resolve().then(() => {
			accountsB = [{ id: 'acct-new', connected: true, planEnabled: true }];
		}),
		isCurrent: () => true,
		getEntitledAccountId: () => entitledChatGPTAccountId(preferencesB, accountsB),
		fetchPublicCatalog: async () => ({ providers: [] }),
		fetchAccountCatalog: async (accountId) => {
			callsB.push(accountId);
			return {
				providers: [
					{ models: [{ id: `model-${accountId}`, name: `Model ${accountId}`, vision: false }] }
				]
			};
		},
		onResult: ({ account }) => {
			if (account.status === 'fulfilled')
				modelsB = (account.value?.providers[0]?.models || []).map((m) => m.id);
		}
	});

	assert.equal(preferencesB.chatgptAccountId, 'acct-old');
	assert.deepEqual(callsB, ['acct-old', 'acct-new']);
	assert.deepEqual(modelsB, ['model-acct-new']);
});

test('join and leaveHousehold perform 1 /api/state read via refreshAuth and 0 GET /api/household reads', async () => {
	for (const action of ['join', 'leave'] as const) {
		const requests: string[] = [];
		let appliedRoster: unknown = null;
		let adoptedCount = 0;

		await runHouseholdTransition({
			mutateHousehold: async () => {
				requests.push(`POST /api/household (${action})`);
				return {
					members: [{ id: 'u1', name: 'Alex', email: 'alex@example.test', role: 'owner' }],
					invites: [],
					canManage: action === 'leave'
				};
			},
			onMutated: () => {},
			refreshAuth: async () => {
				requests.push('GET /api/auth');
				requests.push('GET /api/state');
				adoptedCount += 1;
				return { stateLoaded: true };
			},
			fetchState: async () => {
				requests.push('DUPLICATE GET /api/state');
				return { state: createNewUserState() };
			},
			adoptState: () => {
				adoptedCount += 1;
			},
			applyRoster: (roster) => {
				appliedRoster = roster;
			}
		});

		assert.deepEqual(requests, [
			`POST /api/household (${action})`,
			'GET /api/auth',
			'GET /api/state'
		]);
		assert.equal(adoptedCount, 1);
		assert.deepEqual(appliedRoster, {
			members: [{ id: 'u1', name: 'Alex', email: 'alex@example.test', role: 'owner' }],
			invites: [],
			canManage: action === 'leave'
		});
	}
});

test('reconnectKitchen performs 1 /api/state read when household identity changed and 0 /api/state reads when pending offline edits sync from a confirmed baseline', async () => {
	// Scenario 1: Household identity changed during refreshAuth -> keeps adopted context and performs 1 /api/state read.
	const storage1 = memoryStorage();
	let currentUser1: User | null = {
		id: 'user-1',
		householdId: 'home-old',
		name: 'Cook',
		email: 'cook@example.test'
	};
	let currentState1 = createNewUserState();
	let stateReads1 = 0;
	const sync1 = createKitchenSync({
		storage: storage1,
		getUser: () => currentUser1,
		getState: () => currentState1,
		setState: (next) => {
			currentState1 = structuredClone(next);
		},
		onStatus: () => {},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => {
				stateReads1 += 1;
				return {
					state: structuredClone(currentState1),
					etag: 'v2',
					userId: owner.id,
					householdId: owner.householdId
				};
			},
			put: async (next) => ({ state: next, etag: 'v3' })
		})
	});
	sync1.initialize(currentUser1, currentState1, 'v1');

	const adoptedHomeState = createNewUserState();
	adoptedHomeState.pantry.push({
		id: 'shared-salt',
		name: 'Sea salt',
		quantity: 1,
		unit: 'box',
		category: 'Pantry'
	});

	await runReconnectWorkflow({
		hadPreviousUser: true,
		refreshAuth: async () => {
			sync1.clearContext();
			currentUser1 = { ...currentUser1!, householdId: 'home-new' };
			stateReads1 += 1;
			sync1.initialize(currentUser1, adoptedHomeState, 'new-v1');
			return { stateLoaded: true };
		},
		getCurrentUser: () => currentUser1,
		onSignedOut: () => sync1.clearContext(),
		restoreContext: (u) => sync1.restore(u),
		hasPendingEdits: () => Boolean(sync1.snapshot()),
		fetchState: async () => {
			stateReads1 += 1;
			return { state: adoptedHomeState };
		},
		adoptState: (latest) => sync1.initialize(currentUser1!, latest.state!, 'dup'),
		retrySync: () => sync1.sync()
	});

	assert.equal(stateReads1, 1);
	assert.equal(currentState1.pantry[0]?.name, 'Sea salt');
	// Confirm adopted context was kept (staging an edit works without "kitchen has not loaded" error).
	const edited1 = structuredClone(currentState1);
	edited1.preferences.maxTime = 30;
	sync1.stage(edited1);
	assert.equal(sync1.snapshot()?.local.preferences.maxTime, 30);

	// Scenario 2: Same household with pending offline journal edits and confirmed baseline -> skips pre-sync /api/state and saves conditionally with 0 GETs.
	const storage2 = memoryStorage();
	const user2: User = {
		id: 'user-2',
		householdId: 'home-2',
		name: 'Baker',
		email: 'baker@example.test'
	};
	const base2 = createNewUserState();
	let serverState2 = structuredClone(base2);
	let uiState2 = structuredClone(base2);
	let stateReads2 = 0;
	let stateWrites2 = 0;
	const writeIfMatches2: string[] = [];

	const sync2 = createKitchenSync({
		storage: storage2,
		getUser: () => user2,
		getState: () => uiState2,
		setState: (next) => {
			uiState2 = structuredClone(next);
		},
		onStatus: () => {},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => {
				stateReads2 += 1;
				return {
					state: structuredClone(serverState2),
					etag: 'etag-1',
					userId: owner.id,
					householdId: owner.householdId
				};
			},
			put: async (next, ifMatch) => {
				stateWrites2 += 1;
				writeIfMatches2.push(ifMatch);
				serverState2 = structuredClone(next);
				return { state: structuredClone(serverState2), etag: 'etag-2' };
			}
		})
	});
	sync2.initialize(user2, base2, 'etag-1');
	const offlineEdit = structuredClone(base2);
	offlineEdit.pantry.push({
		id: 'offline-flour',
		name: 'Bread flour',
		quantity: 2,
		unit: 'kg',
		category: 'Pantry'
	});
	sync2.stage(offlineEdit);
	assert.ok(sync2.snapshot());

	await runReconnectWorkflow({
		hadPreviousUser: true,
		refreshAuth: async () => ({ stateLoaded: false }),
		getCurrentUser: () => user2,
		onSignedOut: () => sync2.clearContext(),
		restoreContext: (u) => sync2.restore(u),
		hasPendingEdits: () => Boolean(sync2.snapshot()),
		fetchState: async () => {
			stateReads2 += 1;
			return { state: serverState2 };
		},
		adoptState: (latest) => sync2.initialize(user2, latest.state!, 'etag-1'),
		retrySync: () => sync2.sync()
	});

	assert.equal(stateReads2, 0);
	assert.equal(stateWrites2, 1);
	assert.deepEqual(writeIfMatches2, ['etag-1']);
	assert.equal(sync2.snapshot(), null);
	assert.equal(serverState2.pantry[0]?.name, 'Bread flour');
});

test('sanitizeKitchenState strips stale host-chatgpt model while resolveChatGPTAccount derives fallback personal accounts without mutation and runConcurrentModelCatalog awaits async onResult', async () => {
	const rawState = createNewUserState();
	rawState.preferences = {
		...defaultPreferences,
		provider: 'chatgpt',
		chatgptAccountId: 'host-chatgpt',
		model: 'codex-shared-model',
		reasoning: { effort: 'high' }
	};
	const sanitized = sanitizeKitchenState(rawState);
	const preferences = sanitized.preferences;
	assert.equal(preferences.chatgptAccountId, undefined);
	assert.equal(preferences.model, '');
	assert.deepEqual(preferences.reasoning, { effort: 'high' });

	const personalAccounts = [
		{ id: 'host-chatgpt', connected: true, planEnabled: true },
		{ id: 'personal-disconnected', connected: false, planEnabled: true },
		{ id: 'personal-1', connected: true, planEnabled: true }
	];
	assert.equal(resolveChatGPTAccountId(preferences, personalAccounts), 'personal-1');
	assert.equal(preferences.chatgptAccountId, undefined);

	// Preserves saved personal selection across non-ChatGPT providers and empty account lists.
	const anthropicPreferences: Preferences = {
		...defaultPreferences,
		provider: 'anthropic',
		model: 'claude-sonnet-4',
		chatgptAccountId: 'saved-personal'
	};
	assert.equal(resolveChatGPTAccount(anthropicPreferences, []), undefined);
	assert.equal(anthropicPreferences.chatgptAccountId, 'saved-personal');
	assert.equal(
		resolveChatGPTAccount(anthropicPreferences, [
			{ id: 'other-personal', connected: true, planEnabled: true }
		])?.id,
		'other-personal'
	);
	assert.equal(anthropicPreferences.chatgptAccountId, 'saved-personal');

	let reportedAccountId: string | null = null;
	let asyncCompleted = false;
	await runConcurrentModelCatalog({
		isCurrent: () => true,
		getEntitledAccountId: () => entitledChatGPTAccountId(preferences, personalAccounts),
		fetchPublicCatalog: async () => ({ providers: [] }),
		fetchAccountCatalog: async () => {
			throw Object.assign(new Error('Host AI is currently unavailable.'), {
				status: 503,
				code: 'host_ai_unavailable'
			});
		},
		onResult: async ({ account, queriedAccountId }) => {
			assert.equal(account.status, 'rejected');
			reportedAccountId = queriedAccountId;
			await new Promise((resolve) => setTimeout(resolve, 0));
			asyncCompleted = true;
		}
	});
	assert.equal(reportedAccountId, 'personal-1');
	assert.equal(preferences.chatgptAccountId, undefined);
	assert.equal(asyncCompleted, true);
});

test('signed-in hydration and Settings visits stage 0 pending sync entries and send 0 unprompted PUT /api/state writes', async () => {
	const storage = memoryStorage();
	const user: User = {
		id: 'passive-u',
		householdId: 'passive-h',
		name: 'Passive Reader',
		email: 'passive@example.test'
	};
	const serverState = createNewUserState();
	serverState.preferences.provider = 'chatgpt';
	serverState.preferences.chatgptAccountId = 'saved-account-1';
	let uiState = createNewUserState();
	let putCount = 0;
	let latestPending = false;

	const sync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => sanitizeKitchenState(structuredClone(uiState)),
		setState: (next) => {
			uiState = sanitizeKitchenState(next);
			sync.stage(sanitizeKitchenState(structuredClone(uiState)));
		},
		onStatus: (status) => {
			latestPending = status.pending;
		},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: sanitizeKitchenState(structuredClone(serverState)),
				etag: 'etag-1',
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async (next) => {
				putCount += 1;
				return { state: sanitizeKitchenState(next), etag: `etag-${putCount + 1}` };
			}
		})
	});

	let accounts: Array<{ id: string; connected: boolean; planEnabled: boolean }> = [];
	sync.prepare(user);
	await runSignedInHydration({
		returnFromChatGPT: false,
		fetchState: async () => ({ state: structuredClone(serverState), etag: 'etag-1' }),
		fetchConnections: async () => ({
			host: null,
			accounts: [{ id: 'fallback-account-2', connected: true, planEnabled: true }]
		}),
		adoptState: (saved) => {
			sync.initialize(user, saved.state, saved.etag);
		},
		openSettings: async () => {},
		onConnections: (result) => {
			accounts = result.accounts;
			sync.stage(sanitizeKitchenState(structuredClone(uiState)));
		},
		onConnectionsError: () => {}
	});

	assert.equal(resolveChatGPTAccount(uiState.preferences, accounts)?.id, 'fallback-account-2');
	assert.equal(uiState.preferences.chatgptAccountId, 'saved-account-1');
	assert.equal(latestPending, false);
	assert.equal(sync.snapshot(), null);
	assert.equal(putCount, 0);

	// Opening Settings with an empty account list or different provider still stages 0 sync entries.
	await runOpenSettingsWorkflow({
		initialUserId: user.id,
		getCurrentUserId: () => user.id,
		refreshAuth: async () => ({}),
		loadConnectionsAndCatalog: async () => {
			accounts = [];
			sync.stage(sanitizeKitchenState(structuredClone(uiState)));
		},
		onAuthError: () => {},
		onError: () => {}
	});
	assert.equal(resolveChatGPTAccount(uiState.preferences, accounts), undefined);
	assert.equal(uiState.preferences.chatgptAccountId, 'saved-account-1');
	assert.equal(latestPending, false);
	assert.equal(sync.snapshot(), null);
	assert.equal(putCount, 0);
});

test('runSampleCleanupWorkflow clears sample records in place, restores via Undo, and guards post-cleanup edits', () => {
	const storage = memoryStorage();
	let kitchen = createInitialState();
	// Promote one sample staple and add a real manual shopping item.
	kitchen.pantry = kitchen.pantry.map((item) =>
		item.id === 'pantry-eggs' ? promoteSampleIngredient({ ...item, quantity: 6 }) : item
	);
	kitchen.shopping.push({
		id: 'manual-coffee',
		name: 'coffee beans',
		quantity: 1,
		unit: 'bag',
		checked: false
	});

	let showStarter = true;
	let guestMode = true;
	let modal = 'settings';
	let inlineCommitted = 0;
	let cleanedHooks = 0;
	let undoRestores = 0;
	const notifications: Array<{ message: string; undo?: () => void }> = [];

	const cleaned = runSampleCleanupWorkflow({
		commitInlineEdits: () => {
			inlineCommitted += 1;
		},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		onCleaned: () => {
			cleanedHooks += 1;
		},
		onUndoRestore: (restored) => {
			undoRestores += 1;
			kitchen = restored;
		},
		getShowStarter: () => showStarter,
		setShowStarter: (show) => {
			showStarter = show;
		},
		isGuest: () => guestMode,
		storage,
		closeSettingsIfOpen: () => {
			if (modal === 'settings') modal = '';
		},
		notify: (message, undo) => {
			notifications.push({ message, undo });
		}
	});

	assert.equal(cleaned, true);
	assert.equal(inlineCommitted, 1);
	assert.equal(cleanedHooks, 1);
	assert.equal(modal, '');
	assert.equal(showStarter, false);
	assert.equal(storage.getItem('flavorithm-started'), 'yes');
	assert.equal(hasSampleData(kitchen), false);
	assert.deepEqual(
		kitchen.pantry.map((item) => ({ id: item.id, quantity: item.quantity })),
		[{ id: 'pantry-eggs', quantity: 6 }]
	);
	assert.deepEqual(
		kitchen.shopping.map((item) => item.id),
		['manual-coffee']
	);
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].message, 'Sample data cleared.');
	assert.equal(typeof notifications[0].undo, 'function');

	// Undo while kitchen is unchanged restores sample records, starter banner, and unstarted storage state.
	notifications[0].undo!();
	assert.equal(undoRestores, 1);
	assert.equal(hasSampleData(kitchen), true);
	assert.equal(kitchen.pantry.length, 7);
	assert.equal(kitchen.meals.length, 3);
	assert.equal(showStarter, true);
	assert.equal(storage.getItem('flavorithm-started'), null);
	assert.equal(notifications.at(-1)?.message, 'Sample data restored.');

	// Re-run cleanup after user already dismissed starter banner ('flavorithm-started' === 'yes'), then mutate kitchen before Undo.
	storage.setItem('flavorithm-started', 'yes');
	showStarter = false;
	runSampleCleanupWorkflow({
		commitInlineEdits: () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		onCleaned: () => {},
		onUndoRestore: (restored) => {
			kitchen = restored;
		},
		getShowStarter: () => showStarter,
		setShowStarter: (show) => {
			showStarter = show;
		},
		isGuest: () => guestMode,
		storage,
		closeSettingsIfOpen: () => {},
		notify: (message, undo) => {
			notifications.push({ message, undo });
		}
	});
	const secondUndo = notifications.at(-1)?.undo;
	assert.equal(typeof secondUndo, 'function');

	// Mutating the kitchen invalidates the Undo snapshot so user edits are not overwritten.
	kitchen.shopping.push({
		id: 'new-oat-milk',
		name: 'oat milk',
		quantity: 1,
		unit: 'carton',
		checked: false
	});
	secondUndo!();
	assert.equal(hasSampleData(kitchen), false);
	assert.equal(
		kitchen.shopping.some((item) => item.id === 'new-oat-milk'),
		true
	);
	assert.equal(
		notifications.at(-1)?.message,
		'Your kitchen changed again. Review the current values before editing.'
	);

	// Calling runSampleCleanupWorkflow when no sample data remains is a safe no-op that marks started.
	const countBeforeNoop = notifications.length;
	showStarter = true;
	storage.removeItem('flavorithm-started');
	const noopResult = runSampleCleanupWorkflow({
		commitInlineEdits: () => {},
		getKitchen: () => kitchen,
		setKitchen: (next) => {
			kitchen = next;
		},
		onCleaned: () => {},
		onUndoRestore: () => {},
		getShowStarter: () => showStarter,
		setShowStarter: (show) => {
			showStarter = show;
		},
		isGuest: () => guestMode,
		storage,
		closeSettingsIfOpen: () => {},
		notify: (message, undo) => {
			notifications.push({ message, undo });
		}
	});
	assert.equal(noopResult, false);
	assert.equal(showStarter, false);
	assert.equal(storage.getItem('flavorithm-started'), 'yes');
	assert.equal(notifications.length, countBeforeNoop);
});

test('runLocalAuthenticateWorkflow strips sample records on register, leaves live kitchen untouched on /api/auth failure, and skips guest staging on login', async () => {
	const now = new Date(2026, 10, 18, 12);
	const weekStart = '2026-11-16';
	const storage = memoryStorage();
	storage.setItem('flavorithm-guest-kitchen', '{"pantry":[]}');
	storage.setItem('flavorithm-started', 'yes');

	let liveKitchen = createInitialState();
	// Promote eggs, schedule a real Thursday meal, and generate weekly shopping while sample staples are present.
	liveKitchen.pantry = liveKitchen.pantry.map((item) =>
		item.id === 'pantry-eggs' ? promoteSampleIngredient({ ...item, quantity: 6 }) : item
	);
	liveKitchen.meals = [
		{
			id: 'meal-week-tue',
			date: '2026-11-17',
			slot: 'Dinner',
			recipeId: 'lemon-herb-chicken',
			servings: 2,
			sample: true
		},
		{
			id: 'user-orzo-dinner',
			date: '2026-11-19',
			slot: 'Dinner',
			recipeId: 'lemon-chickpea-orzo',
			servings: 2
		}
	];
	liveKitchen.shopping = reconcileShoppingList(
		[{ id: 'manual-tea', name: 'green tea', quantity: 1, unit: 'box', checked: false }],
		buildShoppingList(liveKitchen.recipes, liveKitchen.pantry, liveKitchen.meals, now),
		`week:${weekStart}`
	);

	// 1. Failed /api/auth leaves live guest kitchen, sample records, and guest storage untouched.
	let activeUser: User | null = null;
	await assert.rejects(
		() =>
			runLocalAuthenticateWorkflow({
				authMode: 'register',
				getKitchen: () => liveKitchen,
				authenticateRequest: async () => {
					throw new Error('Email is already registered');
				},
				onAuthenticated: (nextUser, initialKitchen) => {
					activeUser = nextUser;
					liveKitchen = initialKitchen;
				},
				stageGuestKitchen: () => {
					throw new Error('Should not stage on auth failure');
				},
				hasSyncError: () => false,
				clearGuestStorage: () => {
					clearGuestKitchen(storage);
					clearGuestData(storage);
				},
				fetchState: async () => ({ state: null }),
				createState: async (state) => ({ state }),
				adoptKitchen: () => {},
				hasPendingSnapshot: () => false,
				syncKitchen: async () => {},
				isOnline: () => true,
				retrySync: async () => {},
				failStateLoad: () => {},
				now
			}),
		/Email is already registered/
	);
	assert.equal(activeUser, null);
	assert.equal(hasSampleData(liveKitchen), true);
	assert.equal(storage.getItem('flavorithm-guest-kitchen'), '{"pantry":[]}');
	assert.equal(storage.getItem('flavorithm-started'), 'yes');

	// 2. Successful register strips untouched sample records, refreshes weekly shopping, stages into sync, and uploads clean state.
	const registeredUser: User = {
		id: 'user-reg',
		householdId: 'home-reg',
		name: 'Grace Hopper',
		email: 'grace@example.test'
	};
	let serverState: AppState | null = null;
	let serverEtag = '';
	let syncError = '';
	const sync = createKitchenSync({
		storage,
		getUser: () => activeUser,
		getState: () => liveKitchen,
		setState: (next) => {
			liveKitchen = structuredClone(next);
		},
		onStatus: (status) => {
			syncError = status.error;
		},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: structuredClone(serverState ?? createNewUserState()),
				etag: serverEtag,
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async (candidate) => {
				serverState = structuredClone(candidate);
				serverEtag = 'etag-reg-1';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});

	const regOutcome = await runLocalAuthenticateWorkflow({
		authMode: 'register',
		getKitchen: () => liveKitchen,
		authenticateRequest: async () => ({ user: registeredUser }),
		onAuthenticated: (nextUser, initialKitchen, newAccountBaseline) => {
			liveKitchen = initialKitchen;
			activeUser = nextUser;
			sync.prepare(nextUser, newAccountBaseline ? { newAccountBaseline } : undefined);
		},
		stageGuestKitchen: (cleanedGuest) => {
			liveKitchen = cleanedGuest;
			sync.stage(cleanedGuest);
		},
		hasSyncError: () => Boolean(syncError),
		clearGuestStorage: () => {
			clearGuestKitchen(storage);
			clearGuestData(storage);
		},
		fetchState: async () => ({ state: serverState }),
		createState: async (state) => {
			serverState = structuredClone(state);
			serverEtag = 'etag-reg-1';
			return { state: structuredClone(serverState) };
		},
		adoptKitchen: (state) => {
			sync.initialize(activeUser!, state, serverEtag);
		},
		hasPendingSnapshot: () => Boolean(sync.snapshot()),
		syncKitchen: async () => {
			await sync.sync();
		},
		isOnline: () => true,
		retrySync: async () => {
			await sync.sync();
		},
		failStateLoad: (msg) => sync.failLoad(msg),
		now
	});

	assert.equal(regOutcome.stateLoaded, true);
	assert.ok(regOutcome.guestKitchen);
	assert.equal(storage.getItem('flavorithm-guest-kitchen'), null);
	assert.equal(storage.getItem('flavorithm-started'), null);
	assert.equal(sync.snapshot(), null);
	assert.ok(serverState);
	const persistedState = serverState as AppState;
	assert.equal(hasSampleData(persistedState), false);
	assert.deepEqual(
		persistedState.pantry.map((item) => ({ id: item.id, quantity: item.quantity })),
		[{ id: 'pantry-eggs', quantity: 6 }]
	);
	assert.deepEqual(
		persistedState.meals.map((meal) => meal.id),
		['user-orzo-dinner']
	);
	assert.equal(
		persistedState.shopping.some((item) => item.id === 'manual-tea'),
		true
	);
	assert.equal(
		persistedState.shopping.some((item) => normalizeIngredientName(item.name) === 'chicken thigh'),
		false
	);
	assert.equal(
		persistedState.shopping.some((item) => normalizeIngredientName(item.name) === 'chickpea'),
		true
	);

	// 3. Login mode never stages guest sample/local kitchen into an existing account.
	const guestWithSample = createInitialState();
	assert.equal(prepareGuestKitchenForAuth('login', guestWithSample, now), null);
	let stagedOnLogin = false;
	const existingServerState = createNewUserState();
	existingServerState.pantry.push({
		id: 'acct-salt',
		name: 'sea salt',
		quantity: 1,
		unit: 'box',
		category: 'Spices'
	});
	let loginAdopted = null as AppState | null;
	const loginOutcome = await runLocalAuthenticateWorkflow({
		authMode: 'login',
		getKitchen: () => guestWithSample,
		authenticateRequest: async () => ({
			user: {
				id: 'existing-1',
				householdId: 'existing-home',
				name: 'Alan Turing',
				email: 'alan@example.test'
			}
		}),
		onAuthenticated: () => {},
		stageGuestKitchen: () => {
			stagedOnLogin = true;
		},
		hasSyncError: () => false,
		clearGuestStorage: () => {},
		fetchState: async () => ({ state: existingServerState }),
		createState: async (state) => ({ state }),
		adoptKitchen: (state) => {
			loginAdopted = state;
		},
		hasPendingSnapshot: () => false,
		syncKitchen: async () => {},
		isOnline: () => true,
		retrySync: async () => {},
		failStateLoad: () => {},
		now
	});
	assert.equal(loginOutcome.guestKitchen, null);
	assert.equal(loginOutcome.stateLoaded, true);
	assert.equal(stagedOnLogin, false);
	assert.deepEqual(
		loginAdopted?.pantry.map((item) => item.id),
		['acct-salt']
	);
});

test('bundled hydration, auth, and household transition workflows avoid redundant /api/state and /api/auth round-trips', async () => {
	// 1. runSignedInHydration uses bundledState when provided and skips fetchState while running fetchConnections concurrently.
	const bundledKitchen = createNewUserState();
	bundledKitchen.pantry.push({
		id: 'bundled-lentils',
		name: 'red lentils',
		quantity: 2,
		unit: 'cup',
		category: 'Grains'
	});
	let fetchStateCalls = 0;
	let adoptedFromBundle: AppState | null = null;
	let connectionsLoaded = false;

	await runSignedInHydration<{ state: AppState | null }, { configured: boolean }>({
		returnFromChatGPT: false,
		bundledState: { state: bundledKitchen },
		fetchState: async () => {
			fetchStateCalls += 1;
			throw new Error('fetchState should not run when bundledState is present');
		},
		fetchConnections: async () => ({ configured: true }),
		adoptState: ({ state }) => {
			adoptedFromBundle = state;
		},
		openSettings: async () => {},
		onConnections: (res) => {
			connectionsLoaded = res.configured;
		},
		onConnectionsError: () => {}
	});
	assert.equal(fetchStateCalls, 0);
	assert.deepEqual(adoptedFromBundle, bundledKitchen);
	assert.equal(connectionsLoaded, true);

	// 2. Bundled login adopts { user, state, etag } directly and failed login seeds empty unhydrated state without starter recipes.
	const loginUser: User = {
		id: 'bundled-login-user',
		householdId: 'bundled-login-home',
		name: 'Ada Lovelace',
		email: 'ada@example.test'
	};
	let loginFetchCalls = 0;
	let adoptedLoginEtag: string | null | undefined;
	let seededInitialKitchen = null as AppState | null;
	const bundledLoginOutcome = await runLocalAuthenticateWorkflow({
		authMode: 'login',
		getKitchen: () => createInitialState(),
		authenticateRequest: async () => ({
			user: loginUser,
			state: bundledKitchen,
			etag: 'etag-bundled-login'
		}),
		onAuthenticated: (_u, initialKitchen) => {
			seededInitialKitchen = initialKitchen;
		},
		stageGuestKitchen: () => {},
		hasSyncError: () => false,
		clearGuestStorage: () => {},
		fetchState: async () => {
			loginFetchCalls += 1;
			return { state: null };
		},
		createState: async (state) => ({ state }),
		adoptKitchen: (_state, etag) => {
			adoptedLoginEtag = etag;
		},
		hasPendingSnapshot: () => false,
		syncKitchen: async () => {},
		isOnline: () => true,
		retrySync: async () => {},
		failStateLoad: () => {}
	});
	assert.equal(bundledLoginOutcome.stateLoaded, true);
	assert.equal(loginFetchCalls, 0);
	assert.equal(adoptedLoginEtag, 'etag-bundled-login');
	assert.equal(seededInitialKitchen?.recipes.length, 0);

	// 3. Bundled household transition runs onMutated purge before adopting bundled { user, state, etag } with zero follow-up requests.
	const events: string[] = [];
	const transitionedUser: User = {
		id: 'member-1',
		householdId: 'new-shared-home',
		name: 'Member One',
		email: 'member@example.test'
	};
	await runHouseholdTransition({
		mutateHousehold: async () => ({
			user: transitionedUser,
			state: bundledKitchen,
			etag: 'etag-household-v1',
			members: [{ id: 'member-1' }],
			invites: [],
			canManage: false
		}),
		onMutated: () => {
			events.push('purged');
		},
		adoptBundledTransition: ({ user, etag }) => {
			events.push(`adopted:${user.householdId}:${etag}`);
		},
		refreshAuth: async () => {
			events.push('refreshAuth');
			return { stateLoaded: false };
		},
		fetchState: async () => {
			events.push('fetchState');
			return { state: bundledKitchen };
		},
		adoptState: () => {
			events.push('adoptFallback');
		},
		applyRoster: () => {
			events.push('roster');
		}
	});
	assert.deepEqual(events, ['purged', 'roster', 'adopted:new-shared-home:etag-household-v1']);
});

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
	createAccountCatalogCache,
	createScopedWorkflow,
	entitledChatGPTAccountId,
	entitledChatGPTAccountKey,
	formatAccountCatalogKey,
	hasGuestKitchenEdits,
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
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import {
	compileSvelteClientScript,
	createPageModulePreset,
	defaultMotionStub,
	injectScriptHook,
	loadSvelteClientComponent,
	makeMemoryStorage,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

const memoryStorage = () => makeMemoryStorage();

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

test('snapshotWorkflowOwner and matchesWorkflowOwner enforce signed-in account and household identity', () => {
	assert.equal(snapshotWorkflowOwner(null), null);
	assert.equal(snapshotWorkflowOwner(undefined), null);
	assert.equal(snapshotWorkflowOwner({ id: '', householdId: 'home-a' }), null);
	assert.equal(snapshotWorkflowOwner({ id: 'user-a', householdId: '' }), null);

	const owner = snapshotWorkflowOwner({ id: 'user-a', householdId: 'home-a' });
	assert.deepEqual(owner, { userId: 'user-a', householdId: 'home-a' });
	assert.equal(matchesWorkflowOwner(owner, { id: 'user-a', householdId: 'home-a' }), true);
	assert.equal(matchesWorkflowOwner(owner, { id: 'user-b', householdId: 'home-a' }), false);
	assert.equal(matchesWorkflowOwner(owner, { id: 'user-a', householdId: 'home-b' }), false);
	assert.equal(matchesWorkflowOwner(owner, null), false);
	assert.equal(matchesWorkflowOwner(null, { id: 'user-a', householdId: 'home-a' }), false);
});

test('createScopedWorkflow isolates busy/context, cancels pre-flight reservations, aborts signals, and guards owner changes', () => {
	const busyTransitions: boolean[] = [];
	const contextTransitions: Array<string | undefined> = [];
	const workflow = createScopedWorkflow<string>({
		onBusyChange: (busy) => busyTransitions.push(busy),
		onContextChange: (ctx) => contextTransitions.push(ctx)
	});
	const userA = { id: 'user-a', householdId: 'home-a' };
	const ownerA = snapshotWorkflowOwner(userA)!;

	// 1. Pre-flight reservation cancelled before network start prevents delayed start.
	const reserved = workflow.reserve();
	assert.equal(workflow.isReserved(reserved), true);
	assert.equal(workflow.busy, false);
	assert.equal(workflow.cancel(), true);
	assert.equal(workflow.isReserved(reserved), false);
	assert.equal(workflow.start(ownerA, 'recipe-1', reserved), null);
	assert.equal(workflow.busy, false);

	// 2. Active attempt sets busy/context and aborts cleanly on cancel().
	const reserved2 = workflow.reserve();
	const attempt1 = workflow.start(ownerA, 'recipe-1', reserved2);
	assert.ok(attempt1);
	assert.equal(workflow.busy, true);
	assert.equal(workflow.context, 'recipe-1');
	assert.equal(attempt1.signal.aborted, false);
	assert.equal(workflow.isCurrent(attempt1, userA), true);
	assert.equal(workflow.isCurrent(attempt1, { id: 'user-a', householdId: 'home-b' }), false);
	assert.equal(workflow.isCurrent(attempt1, null), false);

	assert.equal(workflow.cancel(), true);
	assert.equal(attempt1.signal.aborted, true);
	assert.equal(workflow.busy, false);
	assert.equal(workflow.context, undefined);
	assert.equal(workflow.isCurrent(attempt1, userA), false);
	assert.equal(workflow.cancel(), false);

	// 3. Superseding start aborts previous attempt and ignores stale finish().
	const attempt2 = workflow.start(ownerA, 'recipe-2');
	assert.ok(attempt2);
	const attempt3 = workflow.start(ownerA, 'recipe-3');
	assert.ok(attempt3);
	assert.equal(attempt2.signal.aborted, true);
	assert.equal(workflow.isCurrent(attempt2, userA), false);
	assert.equal(workflow.isCurrent(attempt3, userA), true);

	workflow.finish(attempt2.id);
	assert.equal(workflow.busy, true);
	assert.equal(workflow.context, 'recipe-3');

	workflow.finish(attempt3.id);
	assert.equal(workflow.busy, false);
	assert.equal(workflow.context, undefined);
	assert.deepEqual(busyTransitions, [true, false, true, false]);
	assert.deepEqual(contextTransitions, ['recipe-1', undefined, 'recipe-2', 'recipe-3', undefined]);
});

test('applyScopedNutritionResult updates only the target recipe without null crashes or cross-recipe overwrites', () => {
	const makeSampleRecipe = (id: string, calories: number): Recipe => ({
		id,
		title: `Recipe ${id}`,
		description: 'Test recipe',
		image: `/covers/${id}.jpg`,
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: [],
		ingredients: [{ name: 'tomato', quantity: 2, unit: 'each' }],
		steps: ['Simmer.'],
		nutrition: {
			calories,
			fat: 10,
			saturatedFat: 2,
			sodium: 200,
			carbs: 30,
			fiber: 4,
			sugar: 5,
			protein: 12
		},
		nutritionStale: true,
		saved: true
	});

	const recipeA = makeSampleRecipe('recipe-a', 300);
	const recipeB = makeSampleRecipe('recipe-b', 550);
	const refreshedNutrition: Recipe['nutrition'] = {
		calories: 420,
		fat: 15,
		saturatedFat: 3,
		sodium: 280,
		carbs: 44,
		fiber: 7,
		sugar: 6,
		protein: 21
	};

	// 1. Target open in RecipeDetail updates both recipes collection and selected reference.
	const whileOpen = applyScopedNutritionResult({
		recipes: [recipeA, recipeB],
		selected: recipeA,
		targetRecipeId: 'recipe-a',
		nutrition: refreshedNutrition
	});
	assert.equal(whileOpen.applied, true);
	assert.deepEqual(whileOpen.recipes[0]?.nutrition, refreshedNutrition);
	assert.equal(whileOpen.recipes[0]?.nutritionStale, false);
	assert.equal(whileOpen.selected?.id, 'recipe-a');
	assert.deepEqual(whileOpen.selected?.nutrition, refreshedNutrition);
	assert.equal(whileOpen.recipes[1]?.nutrition.calories, 550);

	// 2. Null selected never throws TypeError and keeps selected null.
	const whenClosed = applyScopedNutritionResult({
		recipes: [recipeA, recipeB],
		selected: null,
		targetRecipeId: 'recipe-a',
		nutrition: refreshedNutrition
	});
	assert.equal(whenClosed.applied, true);
	assert.equal(whenClosed.selected, null);
	assert.equal(whenClosed.recipes[1]?.nutrition.calories, 550);

	// 3. Switched selected to recipe-b never alters recipe-b or swaps selected back to recipe-a.
	const whenSwitched = applyScopedNutritionResult({
		recipes: [recipeA, recipeB],
		selected: recipeB,
		targetRecipeId: 'recipe-a',
		nutrition: refreshedNutrition
	});
	assert.equal(whenSwitched.applied, true);
	assert.equal(whenSwitched.selected, recipeB);
	assert.equal(whenSwitched.selected?.nutrition.calories, 550);
	assert.equal(whenSwitched.recipes[1]?.nutrition.calories, 550);

	// 4. Deleted target recipe returns applied: false without mutating remaining recipes.
	const whenDeleted = applyScopedNutritionResult({
		recipes: [recipeB],
		selected: null,
		targetRecipeId: 'recipe-a',
		nutrition: refreshedNutrition
	});
	assert.equal(whenDeleted.applied, false);
	assert.equal(whenDeleted.invalid, false);
	assert.equal(whenDeleted.recipes.length, 1);
	assert.equal(whenDeleted.recipes[0]?.nutrition.calories, 550);

	// 5. Wrapped { nutrition } envelope and invalid payload rejection.
	const wrappedEnvelope = applyScopedNutritionResult({
		recipes: [recipeA],
		selected: recipeA,
		targetRecipeId: 'recipe-a',
		nutrition: { nutrition: refreshedNutrition }
	});
	assert.equal(wrappedEnvelope.applied, true);
	assert.equal(wrappedEnvelope.invalid, false);
	assert.deepEqual(wrappedEnvelope.selected?.nutrition, refreshedNutrition);

	const invalidPayload = applyScopedNutritionResult({
		recipes: [recipeA],
		selected: recipeA,
		targetRecipeId: 'recipe-a',
		nutrition: { calories: -10 }
	});
	assert.equal(invalidPayload.applied, false);
	assert.equal(invalidPayload.invalid, true);
	assert.equal(invalidPayload.recipes[0]?.nutrition.calories, 300);

	// 6. Mid-flight ingredient or servings edits detected via baseline skip stale overwrites.
	const baselineA = createDraftBaseline(recipeA);
	const editedIngredientsA: Recipe = {
		...recipeA,
		ingredients: [{ name: 'tomato', quantity: 4, unit: 'each' }]
	};
	const whenEdited = applyScopedNutritionResult({
		recipes: [editedIngredientsA],
		selected: editedIngredientsA,
		targetRecipeId: 'recipe-a',
		nutrition: refreshedNutrition,
		baseline: baselineA
	});
	assert.equal(whenEdited.applied, false);
	assert.equal(whenEdited.invalid, false);
	assert.equal(whenEdited.recipes[0]?.nutrition.calories, 300);
	assert.equal(whenEdited.recipes[0]?.nutritionStale, true);
});

test('runConcurrentModelCatalog skips fetchPublicCatalog when skipPublicCatalog is true', async () => {
	let publicCalls = 0;
	let accountCalls = 0;
	let observedCatalog: unknown = 'unset';
	let observedAccountModels: string[] = [];

	await runConcurrentModelCatalog({
		skipPublicCatalog: true,
		isCurrent: () => true,
		getEntitledAccountId: () => 'acct-entitled',
		fetchPublicCatalog: async () => {
			publicCalls += 1;
			return { providers: [] };
		},
		fetchAccountCatalog: async (accountId) => {
			accountCalls += 1;
			return {
				providers: [{ models: [{ id: `${accountId}-gpt`, name: 'Account GPT', vision: true }] }]
			};
		},
		onResult: ({ catalog, account }) => {
			observedCatalog = catalog;
			if (account.status === 'fulfilled') {
				observedAccountModels = (account.value?.providers[0]?.models || []).map((m) => m.id);
			}
		}
	});

	assert.equal(publicCalls, 0);
	assert.equal(accountCalls, 1);
	assert.deepEqual(observedCatalog, { status: 'fulfilled', value: null });
	assert.deepEqual(observedAccountModels, ['acct-entitled-gpt']);
});

const settingsHookedPageSource = injectScriptHook(
	readRepoFile('src/routes/+page.svelte'),
	`
		(globalThis as any).__onSettingsWorkflowInit?.({
			get user() { return user; },
			set user(v: User | null) { user = v; },
			get kitchen() { return kitchen; },
			set kitchen(v: AppState) { kitchen = v; },
			get providers() { return providers; },
			get accountModels() { return accountModels; },
			get chatGPT() { return chatGPT; },
			get activeChatGPTAccount() { return activeChatGPTAccount; },
			get usingHostAI() { return usingHostAI; },
			get catalogLoading() { return catalogLoading; },
			get connectionModel() { return connectionModel; },
			get modal() { return modal; },
			set syncReady(v: boolean) { syncReady = v; },
			openSettings,
			changeConnection,
			loadModelCatalog,
			ensureModelCatalog,
			refreshAISettings,
			refreshConnections,
			disconnectChatGPT,
			request,
			clearAIConnectionState,
			closeDialog
		});
	`,
	'src/routes/+page.svelte'
);

async function createSettingsWorkflowHarness() {
	let optionBuilds = 0;
	const wrappedBuildConnectionOptions: typeof aiConnectionsMod.buildConnectionOptions = (
		providers
	) => {
		if (providers.length > 0) optionBuilds += 1;
		return aiConnectionsMod.buildConnectionOptions(providers);
	};

	const clientScriptJs = compileSvelteClientScript(
		settingsHookedPageSource,
		'src/routes/+page.svelte'
	);

	let publicCatalogRequests = 0;
	let catalogParses = 0;
	let chatgptStatusRequests = 0;
	let hostState: { model: string } | null = null;
	let nextSessionExpired = false;
	let personalAccountsState = [
		{ id: 'acct-1', label: 'Primary Plan', connected: true, planEnabled: true },
		{ id: 'acct-2', label: 'Secondary Plan', connected: true, planEnabled: true }
	];
	const accountCatalogRequests: string[] = [];
	const accountCatalogUrls: string[] = [];
	const observedCaches: Array<string | undefined> = [];

	const compactCatalogPayload = JSON.stringify({
		providers: [
			{
				id: 'openai',
				name: 'OpenAI',
				supported: true,
				models: [
					{ id: 'gpt-4.1', name: 'GPT-4.1', vision: true },
					{ id: 'o3-mini', name: 'o3-mini', vision: false }
				]
			},
			{
				id: 'anthropic',
				name: 'Anthropic',
				supported: true,
				models: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4', vision: true }]
			},
			{
				id: 'azure',
				name: 'Azure',
				supported: false,
				searchText: 'azure Azure GPT-4o gpt-4o'
			}
		]
	});

	type HarnessAccount = {
		id: string;
		label: string;
		connected: boolean;
		planEnabled: boolean;
		updatedAt?: number;
	};

	type HarnessApi = {
		user: User | null;
		kitchen: AppState;
		readonly providers: import('../src/lib/ai-connections.ts').CatalogProvider[];
		readonly accountModels: import('../src/lib/ai-connections.ts').ConnectionModel[];
		readonly chatGPT: {
			hostAdmin?: boolean;
			host?: { model: string } | null;
			configured: boolean;
			mode: string;
			safeReason?: string;
			accounts: HarnessAccount[];
		};
		readonly activeChatGPTAccount: HarnessAccount | undefined;
		readonly usingHostAI: boolean;
		readonly catalogLoading: boolean;
		readonly connectionModel: import('../src/lib/ai-connections.ts').ResolvedConnectionModel;
		readonly modal: string;
		syncReady: boolean;
		openSettings: () => Promise<void>;
		changeConnection: (providerId?: string) => Promise<void>;
		loadModelCatalog: (connectionsTask?: Promise<void>, force?: boolean) => Promise<void>;
		ensureModelCatalog: () => Promise<void>;
		refreshAISettings: () => Promise<void>;
		refreshConnections: () => Promise<void>;
		disconnectChatGPT: () => Promise<void>;
		clearAIConnectionState: () => void;
		request: (url: string, body?: unknown, method?: string) => Promise<unknown>;
		closeDialog: () => void;
	};

	let api!: HarnessApi;
	const storage = memoryStorage();

	const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (nextSessionExpired) {
			nextSessionExpired = false;
			return Response.json(
				{ error: 'Authentication required', code: 'session_expired' },
				{ status: 401 }
			);
		}
		if (url.startsWith('/api/auth')) {
			return Response.json({
				user: api.user,
				authMode: 'local',
				loginUrl: null,
				logoutUrl: null,
				capabilities: { emailDelivery: false, recipeSearch: false }
			});
		}
		if (url === '/api/connections/chatgpt') {
			if (init?.method === 'POST') {
				const parsed = JSON.parse(String(init.body ?? '{}')) as {
					action?: string;
					accountId?: string;
				};
				if (parsed.action === 'disconnect') {
					personalAccountsState = personalAccountsState.filter(
						(account) => account.id !== parsed.accountId
					);
				}
				return Response.json({ ok: true });
			}
			chatgptStatusRequests += 1;
			return Response.json({
				configured: true,
				mode: 'local',
				host: hostState,
				accounts: [
					...(hostState
						? [
								{
									id: aiConnectionsMod.HOST_CONNECTION_ID,
									label: 'Host ChatGPT connection',
									connected: true,
									planEnabled: true
								}
							]
						: []),
					...personalAccountsState.map((account) => ({ ...account }))
				]
			});
		}
		if (url === '/api/models') {
			publicCatalogRequests += 1;
			observedCaches.push(init?.cache);
			return {
				ok: true,
				status: 200,
				redirected: false,
				headers: new Headers({ 'content-type': 'application/json' }),
				text: async () => {
					catalogParses += 1;
					return compactCatalogPayload;
				}
			} as Response;
		}
		if (url.startsWith('/api/models?connection=chatgpt&accountId=')) {
			const accountId = new URL(url, 'https://flavorithm.example').searchParams.get('accountId')!;
			accountCatalogRequests.push(accountId);
			accountCatalogUrls.push(url);
			return Response.json({
				providers: [
					{
						id: 'chatgpt',
						name: 'ChatGPT plan',
						models: [{ id: `codex-${accountId}`, name: `Codex ${accountId}`, vision: true }]
					}
				]
			});
		}
		throw new Error(`Unexpected fetch URL: ${url}`);
	};

	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		allowlist: createPageModulePreset({
			svelte,
			'svelte/animate': svelteAnimate,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			},
			'#lib/ai-connections.ts': {
				...aiConnectionsMod,
				buildConnectionOptions: wrappedBuildConnectionOptions
			}
		}),
		globals: {
			window: {
				location: { href: 'https://flavorithm.example/', search: '', pathname: '/' },
				history: { replaceState: () => {} },
				matchMedia: () => ({
					matches: false,
					addEventListener: () => {},
					removeEventListener: () => {}
				}),
				addEventListener: () => {},
				removeEventListener: () => {},
				scrollTo: () => {}
			},
			localStorage: storage,
			navigator: { onLine: true },
			document: {
				hidden: false,
				documentElement: { dataset: {}, style: {} },
				addEventListener: () => {},
				removeEventListener: () => {},
				getElementById: () => null
			},
			fetch: mockFetch,
			Headers,
			Response,
			URL,
			URLSearchParams,
			AbortController,
			AbortSignal,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			structuredClone,
			__onSettingsWorkflowInit: (initialized: HarnessApi) => {
				api = initialized;
			}
		},
		label: 'src/routes/+page.svelte'
	});

	const cleanup = svelteClient.effect_root(() => {
		PageClient(null, {
			data: { authMode: 'local', loginUrl: null, logoutUrl: null }
		});
	});

	return {
		api,
		aiConnectionsMod,
		wrappedBuildConnectionOptions,
		get publicCatalogRequests() {
			return publicCatalogRequests;
		},
		get catalogParses() {
			return catalogParses;
		},
		get optionBuilds() {
			return optionBuilds;
		},
		get chatgptStatusRequests() {
			return chatgptStatusRequests;
		},
		get hostState() {
			return hostState;
		},
		set hostState(next: { model: string } | null) {
			hostState = next;
		},
		get personalAccountsState() {
			return personalAccountsState;
		},
		set personalAccountsState(next: HarnessAccount[]) {
			personalAccountsState = next;
		},
		accountCatalogRequests,
		accountCatalogUrls,
		observedCaches,
		triggerNextSessionExpired() {
			nextSessionExpired = true;
		},
		cleanup
	};
}

test('Settings sequence openSettings, changeConnection(openai), changeConnection(anthropic), openSettings parses /api/models once, builds options once, skips /api/connections/chatgpt on API-key switches, and revalidates status on reopen', async () => {
	const harness = await createSettingsWorkflowHarness();
	const { api, aiConnectionsMod, wrappedBuildConnectionOptions } = harness;
	let renderedOptions = aiConnectionsMod.buildConnectionOptions([]);

	try {
		api.user = {
			id: 'user-settings-1',
			householdId: 'home-settings-1',
			name: 'Ada Lovelace',
			email: 'ada@example.test'
		};
		api.kitchen = createNewUserState();
		api.kitchen.preferences.provider = 'chatgpt';
		api.syncReady = true;

		// Step 1: openSettings()
		await api.openSettings();
		renderedOptions = wrappedBuildConnectionOptions(api.providers);
		assert.equal(renderedOptions.length, 4);
		assert.equal(harness.chatgptStatusRequests, 1);

		// Step 2: changeConnection('openai')
		await api.changeConnection('openai');
		if (api.modal === 'settings') {
			// Simulate AIConnection reactive read with unchanged providers reference; WeakMap cache must hit.
			assert.equal(aiConnectionsMod.buildConnectionOptions(api.providers), renderedOptions);
		}
		assert.equal(
			harness.chatgptStatusRequests,
			1,
			'switching to openai must skip /api/connections/chatgpt'
		);

		// Step 3: changeConnection('anthropic')
		await api.changeConnection('anthropic');
		assert.equal(aiConnectionsMod.buildConnectionOptions(api.providers), renderedOptions);
		assert.equal(
			harness.chatgptStatusRequests,
			1,
			'switching to anthropic must skip /api/connections/chatgpt'
		);

		// Step 4: close and reopen openSettings() on an API-key provider
		api.closeDialog();
		await api.openSettings();
		assert.equal(aiConnectionsMod.buildConnectionOptions(api.providers), renderedOptions);

		assert.equal(
			harness.publicCatalogRequests,
			1,
			'expected exactly 1 /api/models request across 4 steps'
		);
		assert.equal(
			harness.catalogParses,
			1,
			'expected exactly 1 /api/models JSON parse across 4 steps'
		);
		assert.equal(harness.optionBuilds, 1, 'expected options to be built once for loaded catalog');
		assert.equal(
			harness.chatgptStatusRequests,
			2,
			'expected reopening Settings to revalidate /api/connections/chatgpt once'
		);
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1']);

		// Switching back to chatgpt refreshes connections once without re-parsing /api/models;
		// then switching subscription accounts via onaccount (changeConnection()) fetches only that account's models.
		await api.changeConnection('chatgpt');
		assert.equal(harness.catalogParses, 1);
		assert.equal(harness.chatgptStatusRequests, 3);
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1']);

		api.kitchen.preferences.chatgptAccountId = 'acct-2';
		await api.changeConnection();
		assert.equal(harness.catalogParses, 1);
		assert.equal(harness.chatgptStatusRequests, 3, 'onaccount must skip /api/connections/chatgpt');
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1', 'acct-2']);
		assert.deepEqual(
			[...api.accountModels].map((m) => m.id),
			['codex-acct-2']
		);

		// Manual refreshAISettings forces fresh /api/connections/chatgpt and /api/models reads.
		await api.refreshAISettings();
		assert.equal(harness.catalogParses, 2);
		assert.equal(harness.chatgptStatusRequests, 4);
		assert.equal(harness.observedCaches.at(-1), 'no-cache');

		// clearAIConnectionState resets providers so next openSettings reloads both.
		api.kitchen.preferences.provider = 'openai';
		api.clearAIConnectionState();
		assert.equal(api.providers.length, 0);
		await api.openSettings();
		assert.equal(harness.catalogParses, 3);
		assert.equal(harness.chatgptStatusRequests, 5);

		// #127 guards: ensureModelCatalog reuses loaded compact providers; connectionModel tracks omitted & text-only models.
		api.kitchen.preferences.model = 'retired-gpt';
		await api.ensureModelCatalog();
		assert.equal(harness.catalogParses, 3);
		assert.equal(api.connectionModel.catalogLoaded, true);
		assert.equal(api.connectionModel.modelOmitted, true);
		api.kitchen.preferences.model = 'o3-mini';
		assert.equal(api.connectionModel.modelOmitted, false);
		assert.equal(api.connectionModel.selectedModel?.vision, false);

		// #100/#134 Host AI vs personal override rules: Host AI preserves personal preferences and skips
		// personal/host account catalog fetches until usePersonalAI is enabled, reusing cached compact providers.
		harness.hostState = { model: 'gpt-5-codex' };
		api.clearAIConnectionState();
		api.kitchen.preferences.provider = 'chatgpt';
		api.kitchen.preferences.chatgptAccountId = 'acct-1';
		api.kitchen.preferences.model = 'codex-acct-1';
		api.kitchen.preferences.reasoning = { effort: 'high' };
		api.kitchen.preferences.usePersonalAI = undefined;
		const priorAccountCalls = harness.accountCatalogRequests.length;

		await api.openSettings();
		assert.equal(harness.catalogParses, 4);
		assert.equal(harness.chatgptStatusRequests, 6);
		assert.equal(
			harness.accountCatalogRequests.length,
			priorAccountCalls,
			'Host AI default must not query personal or host ChatGPT account models'
		);
		assert.equal(api.kitchen.preferences.chatgptAccountId, 'acct-1');
		assert.equal(api.kitchen.preferences.model, 'codex-acct-1');
		assert.deepEqual(api.kitchen.preferences.reasoning, { effort: 'high' });

		// Enabling personal AI override loads personal ChatGPT models while reusing cached /api/models and /api/connections/chatgpt.
		api.kitchen.preferences.usePersonalAI = true;
		await api.loadModelCatalog();
		assert.equal(
			harness.catalogParses,
			4,
			'personal override must reuse cached compact /api/models'
		);
		assert.equal(
			harness.chatgptStatusRequests,
			6,
			'personal override must reuse loaded chatGPT status'
		);
		assert.equal(harness.accountCatalogRequests.length, priorAccountCalls + 1);
		assert.equal(harness.accountCatalogRequests.at(-1), 'acct-1');
		assert.deepEqual(
			[...api.accountModels].map((m) => m.id),
			['codex-acct-1']
		);
	} finally {
		harness.cleanup();
	}
});

test('same-user reopening Settings on a non-ChatGPT provider observes changed host model and personal connection status without refetching /api/models', async () => {
	const harness = await createSettingsWorkflowHarness();
	const { api } = harness;

	try {
		api.user = {
			id: 'user-same-session',
			householdId: 'home-same-session',
			name: 'Grace Hopper',
			email: 'grace@example.test'
		};
		api.kitchen = createNewUserState();
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1';
		api.kitchen.preferences.chatgptAccountId = 'acct-1';
		api.kitchen.preferences.usePersonalAI = true;
		api.syncReady = true;

		harness.hostState = { model: 'gpt-5-codex' };
		harness.personalAccountsState = [
			{ id: 'acct-1', label: 'Primary Plan', connected: true, planEnabled: true },
			{ id: 'acct-2', label: 'Secondary Plan', connected: true, planEnabled: true }
		];

		// First open: loads compact /api/models once and reads initial host + personal connection status.
		await api.openSettings();
		const loadedProviders = api.providers;
		assert.equal(harness.publicCatalogRequests, 1);
		assert.equal(harness.catalogParses, 1);
		assert.equal(harness.chatgptStatusRequests, 1);
		assert.equal(api.chatGPT.host?.model, 'gpt-5-codex');
		assert.equal(api.usingHostAI, false);
		assert.equal(api.activeChatGPTAccount?.id, 'acct-1');
		assert.equal(api.activeChatGPTAccount?.connected, true);

		// Simulate another tab/admin updating the host model and disconnecting acct-1 while Settings is closed.
		api.closeDialog();
		harness.hostState = { model: 'gpt-5.2-codex' };
		harness.personalAccountsState = [
			{ id: 'acct-1', label: 'Primary Plan', connected: false, planEnabled: false },
			{ id: 'acct-2', label: 'Secondary Plan', connected: true, planEnabled: true }
		];

		// Second open as the exact same user on saved provider 'openai' (no clearAIConnectionState):
		// revalidates /api/connections/chatgpt and observes both mutations without refetching /api/models.
		await api.openSettings();
		assert.equal(
			harness.publicCatalogRequests,
			1,
			'second open must not refetch the public /api/models catalog'
		);
		assert.equal(harness.catalogParses, 1, 'second open must not re-parse /api/models');
		assert.equal(api.providers, loadedProviders, 'providers array identity must remain stable');
		assert.equal(harness.chatgptStatusRequests, 2);
		assert.equal(api.chatGPT.host?.model, 'gpt-5.2-codex');
		assert.equal(api.activeChatGPTAccount?.id, 'acct-1');
		assert.equal(api.activeChatGPTAccount?.connected, false);
		assert.equal(api.activeChatGPTAccount?.planEnabled, false);
		assert.equal(api.catalogLoading, false);

		// Third open as the same user on saved provider 'anthropic' with usePersonalAI unset:
		// observes Host AI activation and personal account removal without refetching /api/models.
		api.closeDialog();
		api.kitchen.preferences.provider = 'anthropic';
		api.kitchen.preferences.model = 'claude-sonnet-4';
		api.kitchen.preferences.usePersonalAI = undefined;
		harness.hostState = { model: 'gpt-5.3-codex' };
		harness.personalAccountsState = [];

		await api.openSettings();
		assert.equal(
			harness.publicCatalogRequests,
			1,
			'reopening on anthropic must still reuse the cached public /api/models catalog'
		);
		assert.equal(harness.catalogParses, 1);
		assert.equal(harness.chatgptStatusRequests, 3);
		assert.equal(api.usingHostAI, true);
		assert.equal(api.chatGPT.host?.model, 'gpt-5.3-codex');
		assert.equal(api.kitchen.preferences.provider, 'anthropic');
		assert.equal(api.kitchen.preferences.model, 'claude-sonnet-4');
		assert.equal(
			api.kitchen.preferences.chatgptAccountId,
			undefined,
			'reconcileChatGPTPreferences clears removed personal account ID on reopen'
		);
	} finally {
		harness.cleanup();
	}
});

test('resolveInitialResetToken stores reset tokens only in sessionStorage for tab reload reopen and clears on dismissal or managed auth', () => {
	const sessionStorage = memoryStorage();
	const localStorage = memoryStorage();

	const fromUrl = resolveInitialResetToken({
		urlResetToken: 'reset-tok-123',
		managedAuth: false,
		sessionStorage
	});
	assert.deepEqual(fromUrl, { resetToken: 'reset-tok-123', openResetModal: true });
	assert.equal(sessionStorage.getItem(RESET_TOKEN_SESSION_KEY), 'reset-tok-123');
	assert.equal(localStorage.length, 0);

	// Simulating a tab reload after history.replaceState scrubbed ?reset from the URL:
	const reloaded = resolveInitialResetToken({
		urlResetToken: null,
		managedAuth: false,
		sessionStorage
	});
	assert.deepEqual(reloaded, { resetToken: 'reset-tok-123', openResetModal: false });
	assert.equal(readSessionResetToken(sessionStorage), 'reset-tok-123');

	// Oversized or blank tokens are ignored.
	assert.equal(persistSessionResetToken(sessionStorage, '   '), false);
	assert.equal(persistSessionResetToken(sessionStorage, 'x'.repeat(513)), false);

	// Managed auth clears any stored session reset token.
	const managed = resolveInitialResetToken({
		urlResetToken: 'ignored-managed-token',
		managedAuth: true,
		sessionStorage
	});
	assert.deepEqual(managed, { resetToken: '', openResetModal: false });
	assert.equal(readSessionResetToken(sessionStorage), '');

	persistSessionResetToken(sessionStorage, 'dismiss-me');
	clearSessionResetToken(sessionStorage);
	assert.equal(readSessionResetToken(sessionStorage), '');
});

test('isConnectivityLogoutError distinguishes unreachable offline logout failures from HTTP error responses', () => {
	assert.equal(isConnectivityLogoutError(new TypeError('Failed to fetch')), true);
	assert.equal(isConnectivityLogoutError(new Error('NetworkError when attempting to fetch')), true);
	assert.equal(
		isConnectivityLogoutError(Object.assign(new Error('Forbidden'), { status: 403 })),
		false
	);
});

test('runReconnectWorkflow with hasPending checks pending edits under 1 ms and runs one server merge on reconnect', async () => {
	const storage = memoryStorage();
	const user: User = {
		id: 'reconnect-fast',
		householdId: 'home-fast',
		name: 'Fast Cook',
		email: 'fast@example.test'
	};
	const base = createNewUserState();
	base.pantry = Array.from({ length: 150 }, (_, i) => ({
		id: `pantry-${i}`,
		name: `Item ${i}`,
		quantity: 3,
		unit: 'cup',
		category: 'Pantry'
	}));

	let serverState = structuredClone(base);
	let serverEtag = 'etag-2';
	serverState.shopping.push({
		id: 'server-garlic',
		name: 'garlic',
		quantity: 2,
		unit: 'bulb',
		checked: false
	});
	let uiState = structuredClone(base);
	let stateGets = 0;
	let statePuts = 0;
	let remotePantryReads = 0;

	const sync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => uiState,
		setState: (next) => {
			uiState = structuredClone(next);
		},
		onStatus: () => {},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => {
				stateGets += 1;
				const cloned = structuredClone(serverState);
				const rawPantry = cloned.pantry;
				Object.defineProperty(cloned, 'pantry', {
					configurable: true,
					enumerable: true,
					get() {
						remotePantryReads += 1;
						return rawPantry;
					}
				});
				return {
					state: cloned,
					etag: serverEtag,
					userId: owner.id,
					householdId: owner.householdId
				};
			},
			put: async (next, ifMatch) => {
				statePuts += 1;
				if (ifMatch !== serverEtag) {
					throw Object.assign(new Error('Precondition failed'), { status: 412 });
				}
				serverState = structuredClone(next);
				serverEtag = 'etag-3';
				return { state: structuredClone(serverState), etag: serverEtag };
			}
		})
	});

	sync.initialize(user, base, 'etag-1');
	const offlineEdit = structuredClone(base);
	offlineEdit.pantry[0].quantity = 10;
	sync.stage(offlineEdit);

	let pendingCheckElapsedMs = 0;
	await runReconnectWorkflow({
		hadPreviousUser: true,
		refreshAuth: async () => ({ stateLoaded: false }),
		getCurrentUser: () => user,
		onSignedOut: () => sync.clearContext(),
		restoreContext: (u) => sync.restore(u),
		hasPendingEdits: () => {
			for (let i = 0; i < 5; i += 1) sync.hasPending();
			const t0 = performance.now();
			let has = false;
			for (let i = 0; i < 20; i += 1) has = Boolean(sync.hasPending());
			pendingCheckElapsedMs = (performance.now() - t0) / 20;
			return has;
		},
		fetchState: async () => {
			stateGets += 1;
			return { state: serverState };
		},
		adoptState: (latest) => sync.initialize(user, latest.state!, 'etag-2'),
		retrySync: () => sync.sync()
	});

	assert.ok(
		pendingCheckElapsedMs < 1,
		`Expected hasPending() under 1 ms, got ${pendingCheckElapsedMs.toFixed(3)} ms`
	);
	assert.equal(stateGets, 1);
	assert.equal(statePuts, 2, 'the stale optimistic PUT is retried after one remote read');
	// Verify remote.state was reconciled in a single server merge (1 equal check + 1 pantry merge read = 2 property reads, plus prepareMergedStateForPut schema check = 3; never re-merged).
	assert.ok(remotePantryReads >= 1 && remotePantryReads <= 4);
	assert.equal(sync.hasPending(), false);
	assert.equal(serverState.pantry[0].quantity, 10);
	assert.deepEqual(
		serverState.shopping.map((item) => item.id),
		['server-garlic']
	);
});

test('runOpenSettingsWorkflow revalidates remote household state when cooldown allows and skips duplicate pull when refreshAuth loaded state', async () => {
	let revalidateCalls = 0;
	let catalogCalls = 0;
	const errors: unknown[] = [];

	// Signed-in user where refreshAuth did NOT reload state: runs revalidateState alongside catalog.
	await runOpenSettingsWorkflow({
		initialUserId: 'user-1',
		getCurrentUserId: () => 'user-1',
		refreshAuth: async () => ({ stateLoaded: false }),
		revalidateState: async () => {
			revalidateCalls += 1;
		},
		loadConnectionsAndCatalog: async () => {
			catalogCalls += 1;
		},
		onError: (err) => errors.push(err)
	});
	assert.equal(revalidateCalls, 1);
	assert.equal(catalogCalls, 1);
	assert.equal(errors.length, 0);

	// When refreshAuth already reloaded /api/state (e.g. household switch or unconfirmed sync), skip duplicate revalidateState.
	await runOpenSettingsWorkflow({
		initialUserId: 'user-1',
		getCurrentUserId: () => 'user-1',
		refreshAuth: async () => ({ stateLoaded: true }),
		revalidateState: async () => {
			revalidateCalls += 1;
		},
		loadConnectionsAndCatalog: async () => {
			catalogCalls += 1;
		},
		onError: (err) => errors.push(err)
	});
	assert.equal(
		revalidateCalls,
		1,
		'must skip revalidateState when refreshAuth already loaded state'
	);
	assert.equal(catalogCalls, 3);

	// Expired session skips revalidateState.
	await runOpenSettingsWorkflow({
		initialUserId: 'user-1',
		getCurrentUserId: () => 'user-1',
		refreshAuth: async () => ({ stateLoaded: false, sessionExpired: true }),
		revalidateState: async () => {
			revalidateCalls += 1;
		},
		loadConnectionsAndCatalog: async () => {
			catalogCalls += 1;
		},
		onError: (err) => errors.push(err)
	});
	assert.equal(revalidateCalls, 1, 'must skip revalidateState when sessionExpired is true');

	// Signed-out user skips revalidateState.
	await runOpenSettingsWorkflow({
		initialUserId: 'user-1',
		getCurrentUserId: () => null,
		refreshAuth: async () => ({ stateLoaded: false }),
		revalidateState: async () => {
			revalidateCalls += 1;
		},
		loadConnectionsAndCatalog: async () => {
			catalogCalls += 1;
		},
		onError: (err) => errors.push(err)
	});
	assert.equal(revalidateCalls, 1);
});

test('createAccountCatalogCache keys by (userId, accountId, updatedAt), coalesces concurrent fetches, evicts failures, and guards stale completions', async () => {
	const cache = createAccountCatalogCache();
	assert.equal(
		formatAccountCatalogKey('u-1', 'acct-1', 100),
		JSON.stringify(['u-1', 'acct-1', 100])
	);
	assert.equal(
		entitledChatGPTAccountKey(
			'u-1',
			{ provider: 'chatgpt', chatgptAccountId: 'acct-1', usePersonalAI: true },
			[{ id: 'acct-1', connected: true, planEnabled: true, updatedAt: 100 }],
			{ model: 'gpt-5-codex' }
		),
		JSON.stringify(['u-1', 'acct-1', 100])
	);

	// 1. Concurrent cold fetches for the same (userId, accountId, updatedAt) coalesce onto 1 request and clone payloads.
	let calls = 0;
	const gate = deferred<{
		providers: Array<{ models: Array<{ id: string; name: string; vision: boolean }> }>;
	}>();
	const p1 = cache.fetch({
		userId: 'u-1',
		accountId: 'acct-1',
		updatedAt: 100,
		request: () => {
			calls += 1;
			return gate.promise;
		}
	});
	const p2 = cache.fetch({
		userId: 'u-1',
		accountId: 'acct-1',
		updatedAt: 100,
		request: () => {
			calls += 1;
			return gate.promise;
		}
	});
	assert.equal(calls, 1);
	gate.resolve({ providers: [{ models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }] }] });
	const [r1, r2] = await Promise.all([p1, p2]);
	r1.providers[0]!.models[0]!.name = 'MUTATED';
	assert.equal(r2.providers[0]!.models[0]!.name, 'GPT-5');
	assert.equal(cache.peek('u-1', 'acct-1', 100)?.[0]?.name, 'GPT-5');

	// 2. Rejected fetches evict immediately without poisoning subsequent attempts.
	await assert.rejects(
		() =>
			cache.fetch({
				userId: 'u-1',
				accountId: 'acct-err',
				updatedAt: 50,
				request: async () => {
					throw new Error('network error');
				}
			}),
		/network error/
	);
	assert.equal(cache.has('u-1', 'acct-err', 50), false);

	// 3. Stale in-flight fetch invalidated by reconcile(updatedAt bump) cannot repopulate cache.
	const staleGate = deferred<{
		providers: Array<{ models: Array<{ id: string; name: string; vision: boolean }> }>;
	}>();
	const staleTask = cache.fetch({
		userId: 'u-1',
		accountId: 'acct-2',
		updatedAt: 200,
		request: () => staleGate.promise
	});
	cache.reconcile('u-1', [{ id: 'acct-2', connected: true, planEnabled: true, updatedAt: 201 }]);
	assert.equal(cache.has('u-1', 'acct-1', 100), false, 'reconcile drops absent accounts');
	staleGate.resolve({
		providers: [{ models: [{ id: 'stale-model', name: 'Stale', vision: false }] }]
	});
	await staleTask;
	assert.equal(cache.has('u-1', 'acct-2', 200), false);
});

test('ChatGPT account catalog guard sends 1 request across mount, openSettings (including stateLoaded), provider switches, onoverride, and reopen; refetches on second account, refresh=1, updatedAt bump, disconnect, clear, and 401 session_expired', async () => {
	const harness = await createSettingsWorkflowHarness();
	const { api } = harness;

	try {
		api.user = {
			id: 'user-guard-1',
			householdId: 'home-guard-1',
			name: 'Katherine Johnson',
			email: 'kj@example.test'
		};
		api.kitchen = createNewUserState();
		api.kitchen.preferences.provider = 'chatgpt';
		api.kitchen.preferences.chatgptAccountId = 'acct-1';
		harness.personalAccountsState = [
			{ id: 'acct-1', label: 'Primary Plan', connected: true, planEnabled: true, updatedAt: 1000 },
			{ id: 'acct-2', label: 'Secondary Plan', connected: true, planEnabled: true, updatedAt: 2000 }
		];

		// 1. Mount hydration: refreshConnections + loadModelCatalog issues the 1st /api/models?connection=chatgpt request.
		await api.refreshConnections();
		await api.loadModelCatalog();
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1']);

		// 2. openSettings() with syncReady = false (forces refreshAuth stateLoaded: true double-pass) reuses cached acct-1.
		api.syncReady = false;
		await api.openSettings();
		assert.deepEqual(
			harness.accountCatalogRequests,
			['acct-1'],
			'openSettings with stateLoaded refresh must reuse cached acct-1 catalog'
		);

		// 3. Switching chatgpt -> openai -> chatgpt reuses cached acct-1 models with 0 additional account catalog fetches.
		await api.changeConnection('openai');
		assert.equal(api.accountModels.length, 0);
		await api.changeConnection('chatgpt');
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1']);
		assert.deepEqual(
			Array.from(api.accountModels, (m) => m.id),
			['codex-acct-1']
		);

		// 4. Host AI active -> toggling onoverride (usePersonalAI = false -> true -> loadModelCatalog) + reopening openSettings still stays at 1 request.
		harness.hostState = { model: 'gpt-5-codex' };
		api.kitchen.preferences.usePersonalAI = false;
		await api.loadModelCatalog(api.refreshConnections());
		assert.equal(api.accountModels.length, 0);

		api.kitchen.preferences.usePersonalAI = true;
		await api.loadModelCatalog();
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1']);
		assert.deepEqual(
			Array.from(api.accountModels, (m) => m.id),
			['codex-acct-1']
		);

		api.closeDialog();
		await api.openSettings();
		assert.deepEqual(
			harness.accountCatalogRequests,
			['acct-1'],
			'entire session flow must send exactly 1 /api/models?connection=chatgpt request'
		);

		// 5. Selecting second connected account acct-2 fetches acct-2's models.
		api.kitchen.preferences.chatgptAccountId = 'acct-2';
		await api.changeConnection();
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1', 'acct-2']);
		assert.deepEqual(
			Array.from(api.accountModels, (m) => m.id),
			['codex-acct-2']
		);

		// 6. Manual refreshAISettings sends refresh=1 and replaces cached entry.
		await api.refreshAISettings();
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1', 'acct-2', 'acct-2']);
		assert.equal(
			harness.accountCatalogUrls.at(-1),
			'/api/models?connection=chatgpt&accountId=acct-2&refresh=1'
		);

		// 7. Server-side updatedAt change on acct-2 invalidates cached snapshot on next openSettings.
		harness.personalAccountsState = [
			{ id: 'acct-1', label: 'Primary Plan', connected: true, planEnabled: true, updatedAt: 1000 },
			{ id: 'acct-2', label: 'Secondary Plan', connected: true, planEnabled: true, updatedAt: 2500 }
		];
		await api.openSettings();
		assert.deepEqual(harness.accountCatalogRequests, ['acct-1', 'acct-2', 'acct-2', 'acct-2']);

		// 8. disconnectChatGPT clears client model cache immediately; reconnecting acct-1 after acct-2 disconnect fetches fresh models.
		await api.disconnectChatGPT();
		assert.equal(api.accountModels.length, 0);
		assert.equal(api.kitchen.preferences.chatgptAccountId, 'acct-1');
		await api.loadModelCatalog();
		assert.deepEqual(harness.accountCatalogRequests, [
			'acct-1',
			'acct-2',
			'acct-2',
			'acct-2',
			'acct-1'
		]);

		// 9. HTTP 401 session_expired clears client model caches and prevents another catalog request.
		harness.triggerNextSessionExpired();
		await assert.rejects(() => api.request('/api/state'), /Authentication required/);
		assert.equal(api.providers.length, 0);
		assert.equal(api.accountModels.length, 0);
		await api.loadModelCatalog();
		assert.deepEqual(harness.accountCatalogRequests, [
			'acct-1',
			'acct-2',
			'acct-2',
			'acct-2',
			'acct-1'
		]);
	} finally {
		harness.cleanup();
	}
});

test('hasGuestKitchenEdits detects any guest pantry, recipe, meal, or shopping customization while ignoring untouched starter kitchens', () => {
	assert.equal(hasGuestKitchenEdits(createInitialState()), false);
	assert.equal(hasGuestKitchenEdits(createNewUserState()), false);

	const pantryEdit = createInitialState();
	pantryEdit.pantry.push({
		id: 'guest-garlic',
		name: 'Garlic',
		quantity: 3,
		unit: 'cloves',
		category: 'Produce'
	});
	assert.equal(hasGuestKitchenEdits(pantryEdit), true);

	const recipeSavedEdit = createInitialState();
	const unsavedSeed = recipeSavedEdit.recipes.find((recipe) => !recipe.saved)!;
	unsavedSeed.saved = true;
	assert.equal(hasGuestKitchenEdits(recipeSavedEdit), true);

	const mealEdit = createInitialState();
	mealEdit.meals.push({
		id: 'guest-meal',
		date: '2026-12-06',
		slot: 'Dinner',
		recipeId: mealEdit.recipes[0].id,
		servings: 2
	});
	assert.equal(hasGuestKitchenEdits(mealEdit), true);

	const shoppingEdit = createInitialState();
	shoppingEdit.shopping.push({
		id: 'guest-shop',
		name: 'Lemons',
		quantity: 2,
		unit: 'each',
		checked: false
	});
	assert.equal(hasGuestKitchenEdits(shoppingEdit), true);
});

test('runLocalAuthenticateWorkflow with inviteCode skips staging guest edits, preserves guest storage on 400 failure, and adopts shared household state on success', async () => {
	const guestKitchen = createInitialState();
	guestKitchen.pantry.push({
		id: 'guest-basil',
		name: 'Fresh basil',
		quantity: 1,
		unit: 'bunch',
		category: 'Produce'
	});
	assert.equal(
		prepareGuestKitchenForAuth('register', guestKitchen, undefined, 'INVITE-RAW-CODE'),
		null
	);
	assert.ok(prepareGuestKitchenForAuth('register', guestKitchen, undefined, '   '));

	const sharedState = createNewUserState();
	sharedState.pantry.push({
		id: 'shared-olive-oil',
		name: 'Olive oil',
		quantity: 1,
		unit: 'bottle',
		category: 'Pantry'
	});

	let guestCleared = 0;
	let stagedCalls = 0;
	let createStateCalls = 0;
	let syncKitchenCalls = 0;
	let adoptedState: AppState | null = null;

	// Failed invite signup (HTTP 400) must not clear guest storage or touch /api/state.
	await assert.rejects(
		() =>
			runLocalAuthenticateWorkflow({
				authMode: 'register',
				inviteCode: 'bad-invite-code',
				getKitchen: () => guestKitchen,
				authenticateRequest: async () => {
					throw Object.assign(new Error('Invalid or expired invite code'), { status: 400 });
				},
				onAuthenticated: () => {},
				stageGuestKitchen: () => {
					stagedCalls += 1;
				},
				hasSyncError: () => false,
				clearGuestStorage: () => {
					guestCleared += 1;
				},
				fetchState: async () => ({ state: sharedState }),
				createState: async () => {
					createStateCalls += 1;
					return { state: sharedState };
				},
				adoptKitchen: (nextState: AppState) => {
					adoptedState = nextState;
				},
				hasPendingSnapshot: () => false,
				syncKitchen: async () => {
					syncKitchenCalls += 1;
				},
				isOnline: () => true,
				retrySync: async () => {},
				failStateLoad: () => {}
			}),
		/Invalid or expired invite code/
	);
	assert.equal(guestCleared, 0);
	assert.equal(stagedCalls, 0);
	assert.equal(adoptedState, null);

	// Valid invite signup clears guest storage after auth and adopts shared state without PUT /api/state.
	const joinedUser: User = {
		id: 'user-joined',
		householdId: 'hh-shared',
		householdName: 'Maple Street Kitchen',
		name: 'Taylor Cook',
		email: 'taylor@example.com',
		emailVerified: false
	};
	const outcome = await runLocalAuthenticateWorkflow({
		authMode: 'register',
		inviteCode: '  VALID-INVITE-123  ',
		getKitchen: () => guestKitchen,
		authenticateRequest: async () => ({ user: joinedUser }),
		onAuthenticated: () => {},
		stageGuestKitchen: () => {
			stagedCalls += 1;
		},
		hasSyncError: () => false,
		clearGuestStorage: () => {
			guestCleared += 1;
		},
		fetchState: async () => ({ state: sharedState }),
		createState: async () => {
			createStateCalls += 1;
			return { state: sharedState };
		},
		adoptKitchen: (nextState: AppState) => {
			adoptedState = nextState;
		},
		hasPendingSnapshot: () => false,
		syncKitchen: async () => {
			syncKitchenCalls += 1;
		},
		isOnline: () => true,
		retrySync: async () => {},
		failStateLoad: () => {}
	});

	assert.equal(outcome.stateLoaded, true);
	assert.equal(outcome.guestKitchen, null);
	assert.equal(stagedCalls, 0);
	assert.equal(guestCleared, 1);
	assert.equal(createStateCalls, 0);
	assert.equal(syncKitchenCalls, 0);
	const verifiedAdopted = adoptedState as AppState | null;
	assert.deepEqual(
		verifiedAdopted?.pantry.map((item) => item.id),
		['shared-olive-oil']
	);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { render } from 'svelte/server';
import { handle } from '../src/hooks.server.ts';
import {
	compileSvelteServer,
	defaultFocusStub,
	iconProxy,
	injectScriptHook,
	loadSvelteServerComponent,
	makeMemoryStorage,
	noopComponentModule,
	readRepoFile
} from './helpers/svelte-vm-registry.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';

const { createInitialState, createNewUserState } = await import('../src/lib/data.ts');
const { formatRecipeQuantity } = await import('../src/lib/domain.ts');
const { createPantryMergeIndex, createShoppingDismissalMatcher, refreshRecipeShopping } =
	await import('../src/lib/kitchen-workflows.ts');
const { createKitchenSync } = await import('../src/lib/client-sync.ts');
const { writePendingJournal } = await import('../src/lib/offline-sync.ts');
const {
	ACCOUNT_EXPORT_MAX_ATTEMPTS,
	ACCOUNT_EXPORT_TIMEOUT_MS,
	KITCHEN_EXPORT_FILENAME,
	MAX_STATE_PAYLOAD_BYTES,
	exportFallbackNotice,
	exportKitchenArchive,
	exportNoticeForSource,
	fetchAccountExportPayload,
	isPopulatedKitchenState,
	measureStateSyncPayloadBytes,
	mergeBackupIntoLiveKitchen,
	parseKitchenBackupJson,
	prepareKitchenBackupImport,
	sanitizeKitchenState
} = await import('../src/lib/kitchen-export.ts');
const backend = await import('../src/lib/server/db.ts');
const exportRoute = await import('../src/routes/api/export/+server.ts');

import type { DetachedHouseholdRecovery, SyncConflict } from '../src/lib/offline-sync.ts';
import type { AppState, User } from '../src/lib/types.ts';
import { MAX_MENUS } from '../src/lib/state-schema.ts';

const hookedSyncStatusSource = injectScriptHook(
	readRepoFile('src/lib/components/SyncStatus.svelte'),
	`\t(globalThis as any).__onSyncStatusInit?.({ setReview: (v: boolean) => { review = v; }, setCoverReview: (v: boolean) => { coverReview = v; }, setRecoveryReview: (v: boolean) => { recoveryReview = v; } });`,
	'src/lib/components/SyncStatus.svelte'
);
const syncStatusServerJs = compileSvelteServer(
	hookedSyncStatusSource,
	'src/lib/components/SyncStatus.svelte'
);

function renderSyncStatusHtml(props: {
	kitchen: AppState;
	online: boolean;
	ready: boolean;
	pending: boolean;
	syncing: boolean;
	conflicts: SyncConflict[];
	error?: string;
	review?: boolean;
	coverReview?: boolean;
	recoveryReview?: boolean;
	detachedRecovery?: boolean;
	detachedRecoveryEntries?: DetachedHouseholdRecovery[];
	lastCheckedAt?: number | null;
	revalidating?: boolean;
	now?: number;
	sessionExpired?: boolean;
	coverSyncActive?: boolean;
	coverSyncUploaded?: number;
	coverSyncTotal?: number;
	coverPendingCount?: number;
	coverIssues?: Array<{
		coverId: string;
		recipeTitles: string[];
		reason: string;
		kind: 'upload-failed' | 'missing-local';
		retryable: boolean;
	}>;
	retryCovers?: () => void;
}): string {
	const SyncStatusServer = loadSvelteServerComponent(
		syncStatusServerJs,
		{
			'@lucide/svelte': iconProxy,
			'#lib/focus.ts': defaultFocusStub,
			'#lib/components/DisclosureButton.svelte': loadSvelteServerComponent(
				compileSvelteServer(
					readRepoFile('src/lib/components/DisclosureButton.svelte'),
					'src/lib/components/DisclosureButton.svelte'
				),
				{},
				{},
				'DisclosureButton.svelte'
			)
				? {
						__esModule: true,
						default: loadSvelteServerComponent(
							compileSvelteServer(
								readRepoFile('src/lib/components/DisclosureButton.svelte'),
								'src/lib/components/DisclosureButton.svelte'
							),
							{},
							{},
							'DisclosureButton.svelte'
						)
					}
				: noopComponentModule
		},
		{
			Map,
			Object,
			Array,
			String,
			Boolean,
			Number,
			RegExp,
			__onSyncStatusInit: (api: {
				setReview: (v: boolean) => void;
				setCoverReview: (v: boolean) => void;
				setRecoveryReview: (v: boolean) => void;
			}) => {
				if (props.review) api.setReview(true);
				if (props.coverReview) api.setCoverReview(true);
				if (props.recoveryReview) api.setRecoveryReview(true);
			}
		},
		'SyncStatus.svelte'
	);
	const {
		review: _review,
		coverReview: _coverReview,
		recoveryReview: _recoveryReview,
		...componentProps
	} = props;
	return render(SyncStatusServer, {
		props: {
			...componentProps,
			retry: () => {},
			resolve: () => {},
			exportPending: () => {}
		}
	}).body;
}

const memoryStorage = () => makeMemoryStorage();

const fixedNow = new Date('2026-11-22T07:30:00.000Z');

test('guest export builds a complete envelope from client state without network calls or storage writes', async () => {
	const guestState = createInitialState();
	guestState.pantry.push({
		id: 'fresh-basil',
		name: 'Fresh basil',
		quantity: 2,
		unit: 'bunch',
		category: 'Produce'
	});
	guestState.preferences.savedFilters = [
		{
			id: 'sf-weeknight',
			name: 'Weeknight 30m',
			tags: ['Weeknight'],
			ratingFilter: '4+',
			maxTime: 30
		}
	];
	const storage = memoryStorage();
	let networkCalls = 0;

	const result = await exportKitchenArchive({
		user: null,
		state: guestState,
		online: false,
		storage,
		now: fixedNow,
		fetchAccountExport: async () => {
			networkCalls += 1;
			throw new Error('Guests must never call /api/export');
		}
	});

	assert.equal(networkCalls, 0);
	assert.equal(storage.values.size, 0);
	assert.equal(result.filename, KITCHEN_EXPORT_FILENAME);
	assert.equal(result.notice, exportNoticeForSource('guest'));
	assert.match(result.notice, /guest/i);

	const parsed = JSON.parse(result.json) as Record<string, unknown>;
	assert.equal(parsed.exportedAt, fixedNow.toISOString());
	assert.equal(parsed.source, 'guest');
	assert.equal(parsed.hasPendingChanges, false);
	assert.equal('user' in parsed, false);
	assert.equal(
		(parsed.state as AppState).pantry.some((item) => item.id === 'fresh-basil'),
		true
	);
	assert.deepEqual((parsed.state as AppState).preferences.savedFilters, [
		{
			id: 'sf-weeknight',
			name: 'Weeknight 30m',
			tags: ['Weeknight'],
			ratingFilter: '4+',
			maxTime: 30
		}
	]);
	const restored = parseKitchenBackupJson(result.json);
	assert.equal(restored.ok, true);
	if (restored.ok) {
		assert.deepEqual(restored.state.preferences.savedFilters, guestState.preferences.savedFilters);
		assert.equal('savedFilters' in restored.state, false);
	}
});

test('export serializer strips transient AI and voice API keys while keeping legitimate preferences', () => {
	const rawState = createInitialState();
	rawState.preferences.reasoning = { effort: 'high', enabled: true, budgetTokens: 4096 };
	rawState.preferences.ratings = { [rawState.recipes[0].id]: 5 };
	rawState.preferences.usePersonalAI = true;

	const pollutedState = {
		...rawState,
		apiKey: 'sk-live-secret-top-level',
		voiceApiKey: 'gsk-secret-voice-key',
		preferences: {
			...rawState.preferences,
			chatgptAccountId: 'host-chatgpt',
			provider: 'chatgpt',
			model: 'gpt-5',
			apiKey: 'sk-live-secret-nested',
			voiceApiKey: 'dg-secret-voice-nested',
			accessToken: 'oauth-token-should-not-export'
		}
	} as unknown as AppState;

	const sanitized = sanitizeKitchenState(pollutedState);
	const serialized = JSON.stringify(sanitized);

	assert.equal(serialized.includes('sk-live-secret'), false);
	assert.equal(serialized.includes('gsk-secret'), false);
	assert.equal(serialized.includes('dg-secret'), false);
	assert.equal(serialized.includes('oauth-token-should-not-export'), false);
	assert.equal(serialized.includes('host-chatgpt'), false);
	assert.equal(sanitized.preferences.usePersonalAI, true);
	assert.equal(sanitized.preferences.chatgptAccountId, undefined);
	assert.equal(sanitized.preferences.model, '');
	assert.deepEqual(sanitized.preferences.reasoning, {
		effort: 'high',
		enabled: true,
		budgetTokens: 4096
	});
	assert.equal(sanitized.preferences.ratings?.[rawState.recipes[0].id], 5);
});

test('offline signed-in export merges pending client edits and skips network calls', async () => {
	const user: User = {
		id: 'cook-offline',
		name: 'Offline Cook',
		email: 'offline@example.test',
		householdId: 'home-offline'
	};
	const storage = memoryStorage();
	const base = createNewUserState();
	base.pantry = [{ id: 'rice', name: 'Rice', quantity: 1, unit: 'kg', category: 'Grains' }];

	let currentState = structuredClone(base);
	const sync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => {
			throw new Error('Offline test should not invoke transport');
		}
	});
	sync.initialize(user, base, 'etag-1');

	const edited = structuredClone(base);
	edited.pantry[0].quantity = 4;
	edited.shopping.push({
		id: 'olive-oil',
		name: 'Olive oil',
		quantity: 1,
		unit: 'bottle',
		checked: false
	});
	currentState = edited;
	sync.stage(edited);

	// Simulate another tab staging an independent queued edit in localStorage.
	const peerEdit = structuredClone(base);
	peerEdit.meals.push({
		id: 'friday-dinner',
		date: '2026-11-27',
		slot: 'Dinner',
		recipeId: base.recipes[0].id,
		servings: 3
	});
	writePendingJournal(storage, {
		userId: user.id,
		householdId: user.householdId,
		base,
		local: peerEdit,
		etag: 'etag-1',
		createdAt: 100,
		updatedAt: 100,
		writerId: 'peer-tab',
		writeId: 'peer-write-1'
	});

	let networkCalls = 0;
	const result = await exportKitchenArchive({
		user,
		state: currentState,
		online: false,
		pendingSnapshot: sync.snapshot(),
		storage,
		now: fixedNow,
		fetchAccountExport: async () => {
			networkCalls += 1;
			return null;
		}
	});

	assert.equal(networkCalls, 0);
	assert.equal(result.envelope.source, 'offline');
	assert.equal(result.fallbackReason, 'offline');
	assert.equal(result.envelope.hasPendingChanges, true);
	assert.deepEqual(result.envelope.user, user);
	assert.equal(result.envelope.state.pantry[0].quantity, 4);
	assert.equal(result.envelope.state.shopping[0]?.name, 'Olive oil');
	assert.equal(result.envelope.state.meals[0]?.id, 'friday-dinner');
	assert.equal(result.notice, exportFallbackNotice('offline'));
	assert.equal(storage.getItem('flavorithm-guest-kitchen'), null);
});

test('online signed-in export merges confirmed account metadata while preserving pending local quantities over stale server values', async () => {
	const clientUser: User = {
		id: 'cook-online',
		name: 'Ada Cook',
		email: 'ada@example.test',
		householdId: 'home-online',
		emailVerified: false
	};
	const confirmedServerUser: User = {
		...clientUser,
		emailVerified: true
	};
	const storage = memoryStorage();
	const base = createNewUserState();
	base.pantry = [{ id: 'lentils', name: 'Lentils', quantity: 2, unit: 'cups', category: 'Grains' }];

	let currentState = structuredClone(base);
	const sync = createKitchenSync({
		storage,
		getUser: () => clientUser,
		getState: () => currentState,
		setState: (next) => {
			currentState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => {
			throw new Error('Unused transport');
		}
	});
	sync.initialize(clientUser, base, 'etag-v1');

	// User updates lentils quantity locally (pending sync).
	const localEdited = structuredClone(base);
	localEdited.pantry[0].quantity = 7;
	currentState = localEdited;
	sync.stage(localEdited);

	// Server still has stale quantity (2) for lentils, plus a household member's shopping addition.
	const serverState = structuredClone(base);
	serverState.pantry[0].quantity = 2;
	serverState.shopping = [
		{ id: 'lemons', name: 'Lemons', quantity: 4, unit: 'piece', checked: false }
	];

	const result = await exportKitchenArchive({
		user: clientUser,
		state: currentState,
		online: true,
		pendingSnapshot: sync.snapshot(),
		storage,
		now: fixedNow,
		fetchAccountExport: async () => ({
			exportedAt: '2026-11-22T07:29:50.000Z',
			user: confirmedServerUser,
			state: serverState
		})
	});

	assert.equal(result.envelope.source, 'account');
	assert.equal(result.envelope.hasPendingChanges, true);
	assert.equal(result.envelope.user?.emailVerified, true);
	assert.equal(result.envelope.state.pantry[0].quantity, 7);
	assert.equal(result.envelope.state.shopping[0]?.name, 'Lemons');
	assert.match(result.notice, /merged account/i);
});

test('online export with no pending snapshot, journal, or confirmed baseline uses server state instead of dropping it', async () => {
	const user: User = {
		id: 'cook-no-baseline',
		name: 'No Baseline Cook',
		email: 'nobaseline@example.test',
		householdId: 'home-no-baseline',
		emailVerified: true
	};
	const storage = memoryStorage();
	const localPlaceholderState = createNewUserState();
	assert.equal(localPlaceholderState.pantry.length, 0);
	assert.equal(localPlaceholderState.shopping.length, 0);

	const serverState = createNewUserState();
	serverState.pantry = [
		{ id: 'chickpeas', name: 'Chickpeas', quantity: 3, unit: 'can', category: 'Canned goods' }
	];
	serverState.shopping = [
		{ id: 'tahini', name: 'Tahini', quantity: 1, unit: 'jar', checked: false }
	];
	serverState.meals = [
		{
			id: 'tuesday-lunch',
			date: '2026-11-24',
			slot: 'Lunch',
			recipeId: serverState.recipes[0].id,
			servings: 2
		}
	];
	serverState.preferences.diet = 'Mediterranean';

	const result = await exportKitchenArchive({
		user,
		state: localPlaceholderState,
		online: true,
		pendingSnapshot: null,
		hasPendingSync: false,
		storage,
		now: fixedNow,
		fetchAccountExport: async () => ({
			exportedAt: '2026-11-22T07:29:55.000Z',
			user,
			state: serverState
		})
	});

	assert.equal(result.envelope.source, 'account');
	assert.equal(result.envelope.hasPendingChanges, false);
	assert.equal(result.envelope.state.pantry.length, 1);
	assert.equal(result.envelope.state.pantry[0].id, 'chickpeas');
	assert.equal(result.envelope.state.shopping[0]?.id, 'tahini');
	assert.equal(result.envelope.state.meals[0]?.id, 'tuesday-lunch');
	assert.equal(result.envelope.state.preferences.diet, 'Mediterranean');
	assert.equal(result.notice, exportNoticeForSource('account'));
});

test('online export merges confirmed pending edits onto server state', async () => {
	const user: User = {
		id: 'cook-pending-export',
		name: 'Pending Export Cook',
		email: 'pending-export@example.test',
		householdId: 'home-pending-export'
	};
	const storage = memoryStorage();
	const baseline = createNewUserState();
	let currentState = structuredClone(baseline);
	const sync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => {
			throw new Error('Unused transport');
		}
	});
	sync.initialize(user, baseline, 'etag-export-baseline');

	const pendingEdit = structuredClone(currentState);
	pendingEdit.pantry.push({
		id: 'shallots',
		name: 'Shallots',
		quantity: 5,
		unit: 'piece',
		category: 'Produce'
	});
	currentState = pendingEdit;
	sync.stage(pendingEdit);

	const serverState = createNewUserState();
	serverState.pantry.push({
		id: 'butter',
		name: 'Butter',
		quantity: 2,
		unit: 'stick',
		category: 'Dairy & eggs'
	});

	const result = await exportKitchenArchive({
		user,
		state: currentState,
		online: true,
		pendingSnapshot: sync.snapshot(),
		hasPendingSync: true,
		storage,
		now: fixedNow,
		fetchAccountExport: async () => ({
			user,
			state: serverState
		})
	});

	assert.equal(result.envelope.source, 'account');
	assert.equal(result.envelope.hasPendingChanges, true);
	assert.equal(
		result.envelope.state.pantry.some((item) => item.id === 'butter'),
		true
	);
	assert.equal(
		result.envelope.state.pantry.some((item) => item.id === 'shallots' && item.quantity === 5),
		true
	);
});

test('online export treats null or malformed server state as an error and falls back to offline with a notice', async () => {
	const user: User = {
		id: 'cook-null-server',
		name: 'Null Server Cook',
		email: 'nullserver@example.test',
		householdId: 'home-null-server'
	};
	const localState = createNewUserState();
	localState.pantry = [
		{ id: 'oats', name: 'Rolled oats', quantity: 2, unit: 'cups', category: 'Grains' }
	];

	const nullServerResult = await exportKitchenArchive({
		user,
		state: localState,
		online: true,
		hasPendingSync: false,
		now: fixedNow,
		fetchAccountExport: async () => ({
			exportedAt: fixedNow.toISOString(),
			user,
			state: null
		})
	});

	assert.equal(nullServerResult.envelope.source, 'offline');
	assert.equal(nullServerResult.fallbackReason, 'invalid-server-state');
	assert.equal(nullServerResult.envelope.hasPendingChanges, false);
	assert.equal(nullServerResult.envelope.state.pantry[0]?.id, 'oats');
	assert.equal(nullServerResult.notice, exportFallbackNotice('invalid-server-state'));

	const malformedServerResult = await exportKitchenArchive({
		user,
		state: localState,
		online: true,
		hasPendingSync: true,
		now: fixedNow,
		fetchAccountExport: async () => ({
			exportedAt: fixedNow.toISOString(),
			user,
			state: {
				pantry: 'not-an-array',
				recipes: [],
				meals: [],
				shopping: [],
				preferences: {}
			} as unknown as AppState
		})
	});

	assert.equal(malformedServerResult.envelope.source, 'offline');
	assert.equal(malformedServerResult.fallbackReason, 'invalid-server-state');
	assert.equal(malformedServerResult.envelope.hasPendingChanges, true);
	assert.equal(malformedServerResult.envelope.state.pantry[0]?.id, 'oats');
	assert.equal(malformedServerResult.notice, exportFallbackNotice('invalid-server-state'));
});

test('online export keeps hasPendingChanges false when server is ahead of local confirmed baseline without local edits', async () => {
	const user: User = {
		id: 'cook-server-ahead',
		name: 'Server Ahead Cook',
		email: 'ahead@example.test',
		householdId: 'home-ahead'
	};
	const storage = memoryStorage();
	const baseline = createNewUserState();
	baseline.pantry = [
		{ id: 'tomatoes', name: 'Tomatoes', quantity: 2, unit: 'piece', category: 'Produce' }
	];

	let currentState = structuredClone(baseline);
	const sync = createKitchenSync({
		storage,
		getUser: () => user,
		getState: () => currentState,
		setState: (next) => {
			currentState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => {
			throw new Error('Unused transport');
		}
	});
	sync.initialize(user, baseline, 'etag-base');

	const serverAhead = structuredClone(baseline);
	serverAhead.pantry[0].quantity = 8;
	serverAhead.shopping = [{ id: 'feta', name: 'Feta', quantity: 1, unit: 'block', checked: false }];

	const result = await exportKitchenArchive({
		user,
		state: currentState,
		online: true,
		pendingSnapshot: sync.snapshot(),
		hasPendingSync: false,
		storage,
		now: fixedNow,
		fetchAccountExport: async () => ({
			user,
			state: serverAhead
		})
	});

	assert.equal(result.envelope.source, 'account');
	assert.equal(result.envelope.hasPendingChanges, false);
	assert.equal(result.envelope.state.pantry[0].quantity, 8);
	assert.equal(result.envelope.state.shopping[0]?.id, 'feta');
});

test('account export HTTP loader uses 30s timeout, retries slow or 5xx responses, and shows distinct timeout notice when exhausted', async () => {
	assert.equal(ACCOUNT_EXPORT_TIMEOUT_MS, 30_000);
	assert.equal(ACCOUNT_EXPORT_MAX_ATTEMPTS, 2);

	const user: User = {
		id: 'cook-slow',
		name: 'Slow Household Cook',
		email: 'slow@example.test',
		householdId: 'home-slow'
	};
	const serverState = createNewUserState();
	serverState.pantry = [
		{ id: 'parmesan', name: 'Parmesan', quantity: 1, unit: 'wedge', category: 'Dairy & eggs' }
	];

	// First attempt times out, second attempt succeeds -> full account export!
	let retryCalls = 0;
	const recovered = await exportKitchenArchive({
		user,
		state: createNewUserState(),
		online: true,
		now: fixedNow,
		fetcher: (async (_input, init) => {
			retryCalls += 1;
			assert.equal(init?.redirect, 'manual');
			assert.equal(Boolean(init?.signal), true);
			if (retryCalls === 1) {
				throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
			}
			return Response.json({ exportedAt: fixedNow.toISOString(), user, state: serverState });
		}) as typeof fetch
	});

	assert.equal(retryCalls, 2);
	assert.equal(recovered.envelope.source, 'account');
	assert.equal(recovered.envelope.state.pantry[0]?.id, 'parmesan');

	// Both attempts hang past timeoutMs -> falls back to local device state with distinct timeout notice!
	let timeoutCalls = 0;
	const localFallbackState = createNewUserState();
	localFallbackState.pantry = [
		{ id: 'flour', name: 'Flour', quantity: 5, unit: 'cups', category: 'Pantry' }
	];
	const timedOut = await exportKitchenArchive({
		user,
		state: localFallbackState,
		online: true,
		timeoutMs: 25,
		maxAttempts: 2,
		now: fixedNow,
		fetcher: (async (_input, init) => {
			timeoutCalls += 1;
			return await new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
				});
			});
		}) as typeof fetch
	});

	assert.equal(timeoutCalls, 2);
	assert.equal(timedOut.envelope.source, 'offline');
	assert.equal(timedOut.fallbackReason, 'timeout');
	assert.equal(timedOut.envelope.state.pantry[0]?.id, 'flour');
	assert.equal(timedOut.notice, exportFallbackNotice('timeout'));
	assert.match(timedOut.notice, /took too long/i);
	assert.doesNotMatch(timedOut.notice, /^offline device kitchen data/i);
});

test('online export distinguishes expired session (401 or redirect) from network failure and offline mode', async () => {
	const user: User = {
		id: 'cook-auth-expired',
		name: 'Expired Session Cook',
		email: 'expired@example.test',
		householdId: 'home-expired'
	};
	const state = createNewUserState();
	state.pantry = [
		{ id: 'garlic', name: 'Garlic', quantity: 6, unit: 'cloves', category: 'Produce' }
	];

	let authCalls = 0;
	const expired401 = await exportKitchenArchive({
		user,
		state,
		online: true,
		hasPendingSync: true,
		now: fixedNow,
		fetcher: (async () => {
			authCalls += 1;
			return Response.json({ error: 'Authentication required' }, { status: 401 });
		}) as typeof fetch
	});

	// Expired sessions should not waste a retry and must never be labelled "Offline device kitchen data".
	assert.equal(authCalls, 1);
	assert.equal(expired401.envelope.source, 'offline');
	assert.equal(expired401.fallbackReason, 'session-expired');
	assert.equal(expired401.envelope.hasPendingChanges, true);
	assert.equal(expired401.notice, exportFallbackNotice('session-expired'));
	assert.match(expired401.notice, /session expired/i);
	assert.doesNotMatch(expired401.notice, /offline device kitchen data/i);

	// Auth redirect (302 / opaqueredirect) also maps to session-expired without retry.
	let redirectCalls = 0;
	await assert.rejects(
		() =>
			fetchAccountExportPayload((async () => {
				redirectCalls += 1;
				return new Response(null, { status: 302, headers: { location: '/auth/login' } });
			}) as typeof fetch),
		(err: { reason?: string }) => err.reason === 'session-expired'
	);
	assert.equal(redirectCalls, 1);

	// Online network failure retries and reports unreachable server rather than session expiry or offline mode.
	let networkCalls = 0;
	const networkFailed = await exportKitchenArchive({
		user,
		state,
		online: true,
		hasPendingSync: true,
		now: fixedNow,
		fetcher: (async () => {
			networkCalls += 1;
			throw new TypeError('Failed to fetch');
		}) as typeof fetch
	});

	assert.equal(networkCalls, 2);
	assert.equal(networkFailed.envelope.source, 'offline');
	assert.equal(networkFailed.fallbackReason, 'network-error');
	assert.equal(networkFailed.notice, exportFallbackNotice('network-error'));
	assert.notEqual(networkFailed.notice, expired401.notice);
	assert.notEqual(networkFailed.notice, exportFallbackNotice('offline'));

	// Mismatched server identity is rejected with invalid-server-state notice.
	const mismatchedIdentity = await exportKitchenArchive({
		user,
		state,
		online: true,
		hasPendingSync: false,
		now: fixedNow,
		fetchAccountExport: async () => ({
			user: {
				id: 'different-user',
				name: 'Intruder',
				email: 'intruder@example.test',
				householdId: 'different-home'
			},
			state: createNewUserState()
		})
	});

	assert.equal(mismatchedIdentity.envelope.source, 'offline');
	assert.equal(mismatchedIdentity.fallbackReason, 'invalid-server-state');
	assert.equal(mismatchedIdentity.envelope.user?.id, user.id);
	assert.equal(mismatchedIdentity.envelope.state.pantry[0].quantity, 6);
});

test('SyncStatus renders Back up my changes for pending edits, conflicts, or loaded errors, and hides it for unloaded zero-edit failures', () => {
	const kitchen = createNewUserState();

	const pendingHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		conflicts: []
	});
	assert.match(pendingHtml, /Back up my changes/);

	const conflictHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		conflicts: [{ path: 'kitchen.pantry[rice].quantity', local: 4, remote: 1 }]
	});
	assert.equal(conflictHtml.split('Back up my changes').length - 1, 1);

	const loadedBaselineErrorHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		error: 'The confirmed kitchen could not be saved for offline use.'
	});
	assert.match(loadedBaselineErrorHtml, /Back up my changes/);

	const unloadedNoPendingHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: false,
		pending: false,
		syncing: false,
		conflicts: [],
		error: 'Could not load your kitchen.'
	});
	assert.doesNotMatch(unloadedNoPendingHtml, /Back up my changes/);
	assert.match(unloadedNoPendingHtml, /Retry sync/);
});

test('server GET /api/export enforces HTTP 401 for guests and returns confirmed state for signed-in users', async () => {
	const unauthenticated = await exportRoute.GET({ locals: {} } as never);
	assert.equal(unauthenticated.status, 401);
	assert.deepEqual(await unauthenticated.json(), { error: 'Authentication required' });

	const registered = await backend.registerUser(
		'Server Export User',
		`server-export-${randomUUID()}@example.test`,
		'very secure export password'
	);
	const authenticated = await exportRoute.GET({ locals: { user: registered.user } } as never);
	assert.equal(authenticated.status, 200);
	assert.match(
		authenticated.headers.get('content-disposition') || '',
		/attachment; filename="flavorithm-data\.json"/
	);
	const body = (await authenticated.json()) as {
		exportedAt: string;
		user: User;
		state: AppState;
	};
	assert.equal(body.user.id, registered.user.id);
	assert.equal(Array.isArray(body.state.recipes), true);
});

test('exportKitchenArchive and SyncStatus preserve quarantined journal entries in backups', async () => {
	const user: User = {
		id: 'quarantine-cook',
		name: 'Quarantine Cook',
		email: 'quarantine@example.test',
		householdId: 'quarantine-home'
	};
	const storage = memoryStorage();
	storage.setItem(
		`flavorithm-pending-journal:v1:${user.id}:${user.householdId}:corrupt-slot`,
		'{"broken":true'
	);

	const kitchen = createNewUserState();
	const offlineBackup = await exportKitchenArchive({
		user,
		state: kitchen,
		online: false,
		storage,
		now: fixedNow
	});
	const parsed = JSON.parse(offlineBackup.json) as {
		source: string;
		quarantined?: Array<{ slot: string; raw: string }>;
	};
	assert.equal(parsed.source, 'offline');
	assert.equal(parsed.quarantined?.length, 1);
	assert.equal(parsed.quarantined?.[0]?.slot, 'corrupt-slot');
	assert.equal(parsed.quarantined?.[0]?.raw, '{"broken":true');

	const quarantinedUnloadedHtml = renderSyncStatusHtml({
		kitchen,
		online: false,
		ready: false,
		pending: false,
		syncing: false,
		conflicts: [],
		error: 'A saved offline journal entry could not be read safely and was quarantined.'
	});
	assert.match(quarantinedUnloadedHtml, /Back up my changes/);
});

test('SyncStatus labels concurrent recipe time, prepTime, and cookTime edits distinctly from preferences.maxTime', () => {
	const kitchen = createNewUserState();
	kitchen.recipes = [
		{
			id: 'oats',
			title: 'Overnight Oats',
			description: '',
			image: '',
			prepTime: 10,
			cookTime: 0,
			time: 490,
			servings: 2,
			difficulty: 'Easy',
			cuisine: 'American',
			tags: [],
			ingredients: [{ name: 'oats', quantity: 1, unit: 'cup' }],
			steps: ['Mix.'],
			nutrition: {
				calories: 250,
				fat: 5,
				saturatedFat: 1,
				sodium: 80,
				carbs: 42,
				fiber: 6,
				sugar: 8,
				protein: 9
			},
			saved: true
		}
	];

	const html = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		review: true,
		conflicts: [
			{ path: 'kitchen.recipes[oats].time', local: 490, remote: 500 },
			{ path: 'kitchen.recipes[oats].prepTime', local: 10, remote: 15 },
			{ path: 'kitchen.recipes[oats].cookTime', local: 0, remote: 5 },
			{ path: 'kitchen.preferences.maxTime', local: 30, remote: 45 }
		]
	});

	assert.match(html, /Overnight Oats · Total time/);
	assert.match(html, /Overnight Oats · Prep time/);
	assert.match(html, /Overnight Oats · Cook time/);
	assert.match(html, />Cooking time</);
});

test('SyncStatus labels pantry minQuantity conflicts with a human-readable Minimum stock label', () => {
	const kitchen = createNewUserState();
	kitchen.pantry = [
		{
			id: 'p-oat-milk',
			name: 'Oat Milk',
			quantity: 1,
			unit: 'l',
			category: 'Dairy',
			minQuantity: 2
		}
	];

	const html = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		review: true,
		conflicts: [{ path: 'kitchen.pantry[p-oat-milk].minQuantity', local: 2, remote: 3 }]
	});

	assert.match(html, /Oat Milk · Minimum stock/);
	assert.doesNotMatch(html, /Oat Milk · minQuantity/);
});

test('SyncStatus preserves full stored precision for scalar and object quantity conflicts even when values round to the same display quantity', () => {
	assert.equal(formatRecipeQuantity(1.001), '1');
	assert.equal(formatRecipeQuantity(1.004), '1');
	assert.equal(formatRecipeQuantity(0.00251), '0.0025');
	assert.equal(formatRecipeQuantity(0.00254), '0.0025');

	const kitchen = createNewUserState();
	kitchen.pantry = [
		{ id: 'oil', name: 'Olive oil', quantity: 1.001, unit: 'cup', category: 'Pantry' },
		{ id: 'eggs', name: 'Eggs', quantity: 1.001, unit: '', category: 'Dairy' }
	];
	kitchen.shopping = [
		{ id: 'saffron', name: 'Saffron', quantity: 0.00251, unit: 'tsp', checked: false }
	];
	kitchen.recipes = [
		{
			...createInitialState().recipes[0],
			id: 'r1',
			title: 'Saffron Risotto'
		}
	];
	kitchen.meals = [
		{ id: 'dinner', date: '2026-11-28', slot: 'Dinner', recipeId: 'r1', servings: 4 }
	];

	const longPaddedName = `Artisanal Cold-Pressed Extra Virgin Olive Oil (${'A'.repeat(150)})`;
	const reviewHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		review: true,
		conflicts: [
			{ path: 'kitchen.pantry[oil].quantity', local: 1.001, remote: 1.004 },
			{ path: 'kitchen.shopping[saffron].quantity', local: 0.00251, remote: 0.00254 },
			{
				path: 'kitchen.pantry[eggs]',
				local: { id: 'eggs', name: 'Eggs', quantity: 1.001, unit: '', category: 'Dairy' },
				remote: { id: 'eggs', name: 'Eggs', quantity: 1.004, unit: '', category: 'Dairy' }
			},
			{
				path: 'kitchen.pantry[oil]',
				local: {
					id: 'oil',
					name: 'Olive oil',
					quantity: 1.001,
					unit: 'cup',
					category: 'Pantry'
				},
				remote: {
					id: 'oil',
					name: 'Olive oil',
					quantity: 1.004,
					unit: 'cup',
					category: 'Pantry'
				}
			},
			{
				path: 'kitchen.recipes[r1].ingredients',
				local: [{ name: 'Saffron', quantity: 0.00251, unit: 'tsp' }],
				remote: [{ name: 'Saffron', quantity: 0.00254, unit: 'tsp' }]
			},
			{
				path: 'kitchen.shopping[saffron]',
				local: {
					id: 'saffron',
					name: longPaddedName,
					quantity: 1.001,
					unit: 'tsp',
					checked: false
				},
				remote: {
					id: 'saffron',
					name: longPaddedName,
					quantity: 1.004,
					unit: 'tsp',
					checked: false
				}
			},
			{ path: 'kitchen.meals[dinner].servings', local: 4, remote: 2 }
		]
	});

	assert.match(reviewHtml, /Your value: 1\.001<\/div>/);
	assert.match(reviewHtml, /Household value: 1\.004<\/div>/);
	assert.doesNotMatch(reviewHtml, /Your value: 1<\/div>/);
	assert.doesNotMatch(reviewHtml, /Household value: 1<\/div>/);
	assert.match(reviewHtml, /Your value: 0\.00251<\/div>/);
	assert.match(reviewHtml, /Household value: 0\.00254<\/div>/);
	assert.doesNotMatch(reviewHtml, /Your value: 0\.0025<\/div>/);
	assert.doesNotMatch(reviewHtml, /Household value: 0\.0025<\/div>/);
	assert.match(reviewHtml, /Your value: Eggs · 1\.001<\/div>/);
	assert.match(reviewHtml, /Household value: Eggs · 1\.004<\/div>/);
	assert.doesNotMatch(reviewHtml, /Eggs · 1\.00[14] /);
	assert.match(reviewHtml, /Your value: Olive oil · 1\.001 cup<\/div>/);
	assert.match(reviewHtml, /Household value: Olive oil · 1\.004 cup<\/div>/);
	assert.match(reviewHtml, /Your value: Saffron · 0\.00251 tsp<\/div>/);
	assert.match(reviewHtml, /Household value: Saffron · 0\.00254 tsp<\/div>/);
	assert.match(reviewHtml, /1\.001 tsp<\/pre>/);
	assert.match(reviewHtml, /1\.004 tsp<\/pre>/);
	assert.match(reviewHtml, /Your value: 4<\/div>/);
});

test('exportKitchenArchive attaches identity headers, does not retry 409 mismatches, leaks zero foreign allergies on the wire, and falls back to offline export', async () => {
	process.env.FLAVORITHM_AUTH_MODE = 'local';
	const exportRunId = randomUUID();
	const accountA = await backend.registerUser(
		'Export Tab A',
		`export-tab-a-${exportRunId}@example.test`,
		'very secure export tab a'
	);
	const accountB = await backend.registerUser(
		'Export Tab B',
		`export-tab-b-${exportRunId}@example.test`,
		'very secure export tab b'
	);

	const stateB = backend.getState(accountB.user)!;
	stateB.preferences.allergies = 'Cashews, sesame, crustaceans';
	stateB.pantry = [
		{ id: 'secret-item', name: 'Private Saffron', quantity: 2, unit: 'jar', category: 'Spices' }
	];
	backend.saveState(accountB.user, stateB, {
		ifMatch: backend.getStateEtag(accountB.user),
		ifNoneMatch: null
	});

	const localStateA = createNewUserState();
	localStateA.preferences.allergies = 'None';
	localStateA.pantry = [
		{ id: 'tahini', name: 'Tahini', quantity: 1, unit: 'jar', category: 'Pantry' }
	];

	let exportAttempts = 0;
	let mismatchNotified = 0;
	const wireBodies: string[] = [];
	const observedHeaders: Array<{ userId: string | null; householdId: string | null }> = [];

	const hookedFetcher: typeof fetch = async (input, init) => {
		exportAttempts += 1;
		const url = new URL(String(input), 'https://flavorithm.example');
		const req = new Request(url, init);
		observedHeaders.push({
			userId: req.headers.get('X-Flavorithm-User-Id'),
			householdId: req.headers.get('X-Flavorithm-Household-Id')
		});
		const response = await handle({
			event: {
				request: req,
				url,
				cookies: {
					get: (name: string) => (name === 'flavorithm_session' ? accountB.token : undefined)
				},
				locals: { user: null, authMode: 'invalid' }
			},
			resolve: async (resolvedEvent: Record<string, unknown>) =>
				exportRoute.GET(resolvedEvent as never)
		} as never);
		const cloneText = await response.clone().text();
		wireBodies.push(cloneText);
		return response;
	};

	const result = await exportKitchenArchive({
		user: accountA.user,
		state: localStateA,
		online: true,
		maxAttempts: 2,
		fetcher: hookedFetcher,
		onIdentityMismatch: () => {
			mismatchNotified += 1;
		},
		now: fixedNow
	});

	assert.equal(exportAttempts, 1);
	assert.equal(mismatchNotified, 1);
	assert.deepEqual(observedHeaders, [
		{ userId: accountA.user.id, householdId: accountA.user.householdId }
	]);
	assert.equal(wireBodies.length, 1);
	assert.doesNotMatch(
		wireBodies[0],
		/Cashews|crustaceans|Private Saffron|export-tab-b-[a-f0-9-]+@example\.test/i
	);
	assert.equal(result.fallbackReason, 'invalid-server-state');
	assert.equal(result.envelope.source, 'offline');
	assert.equal(result.envelope.user?.id, accountA.user.id);
	assert.equal(result.envelope.state.pantry[0]?.name, 'Tahini');
});

test('SyncStatus renders last-checked copy and a Sync now button that disables while syncing, revalidating, or offline', () => {
	const kitchen = createNewUserState();
	const baseTime = 1_700_000_000_000;

	const savedJustNowHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		lastCheckedAt: baseTime,
		now: baseTime + 10_000
	});
	assert.match(savedJustNowHtml, /Kitchen saved/);
	assert.match(savedJustNowHtml, /Checked just now/);
	assert.match(savedJustNowHtml, />Sync now<\/button>/);
	assert.doesNotMatch(savedJustNowHtml, /disabled/);

	const savedMinutesAgoHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		lastCheckedAt: baseTime,
		now: baseTime + 180_000
	});
	assert.match(savedMinutesAgoHtml, /Checked 3m ago/);

	const offlineHtml = renderSyncStatusHtml({
		kitchen,
		online: false,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		lastCheckedAt: baseTime,
		now: baseTime + 60_000
	});
	assert.match(offlineHtml, /Offline/);
	assert.match(offlineHtml, /Checked 1m ago/);
	assert.match(offlineHtml, /<button[^>]*disabled[^>]*>Sync now<\/button>/);

	const syncingHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: true,
		conflicts: []
	});
	assert.match(syncingHtml, /Syncing your kitchen…/);
	assert.match(syncingHtml, /<button[^>]*disabled[^>]*>Sync now<\/button>/);

	const revalidatingHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		revalidating: true,
		conflicts: []
	});
	assert.match(revalidatingHtml, /<button[^>]*disabled[^>]*>Sync now<\/button>/);
});

test('parseKitchenBackupJson accepts first-party flavorithm-kitchen.json and flavorithm-data.json archives while ignoring nested recovery slots', async () => {
	const guestState = createInitialState();
	guestState.pantry.push({
		id: 'pantry-saffron',
		name: 'Saffron threads',
		quantity: 1,
		unit: 'pinch',
		category: 'Spices'
	});
	const archive = await exportKitchenArchive({
		user: null,
		state: guestState,
		online: false,
		now: fixedNow,
		quarantined: [
			{
				key: 'flavorithm-pending-journal:v1:u1:h1:corrupt-1',
				slot: 'flavorithm-quarantined-journal:v1:u1:h1:corrupt-1',
				raw: '{not-valid'
			}
		],
		detachedHouseholds: [
			{
				userId: 'u1',
				householdId: 'old-home',
				detachedAt: fixedNow.getTime(),
				records: [],
				quarantined: []
			}
		]
	});

	const parsedArchive = parseKitchenBackupJson(archive.json);
	assert.equal(parsedArchive.ok, true);
	if (!parsedArchive.ok) return;
	assert.equal(parsedArchive.format, 'kitchen-archive');
	assert.equal(parsedArchive.source, 'guest');
	assert.equal(parsedArchive.hasPendingChanges, false);
	assert.equal(
		parsedArchive.state.pantry.some((item) => item.id === 'pantry-saffron'),
		true
	);

	const serverPayload = JSON.stringify({
		exportedAt: fixedNow.toISOString(),
		user: {
			id: 'cook-1',
			name: 'Ada',
			email: 'ada@example.test',
			householdId: 'home-1'
		},
		state: guestState
	});
	const parsedServer = parseKitchenBackupJson(serverPayload);
	assert.equal(parsedServer.ok, true);
	if (!parsedServer.ok) return;
	assert.equal(parsedServer.format, 'server-export');
	assert.equal(parsedServer.user?.id, 'cook-1');
	assert.equal(
		parsedServer.state.pantry.some((item) => item.id === 'pantry-saffron'),
		true
	);
});

test('parseKitchenBackupJson rejects third-party formats, duplicate IDs, collection overflows, oversized allergies, and >1 MB sync payloads without slicing or truncating', () => {
	assert.equal(parseKitchenBackupJson('').ok, false);
	assert.equal(parseKitchenBackupJson('PK\u0003\u0004paprikarecipes-binary').ok, false);

	const paprikaJson = JSON.stringify({
		uid: 'paprika-123',
		name: 'Braised Short Ribs',
		ingredients: '2 lbs short ribs',
		directions: 'Braise slowly.'
	});
	const rejectedPaprika = parseKitchenBackupJson(paprikaJson);
	assert.equal(rejectedPaprika.ok, false);
	if (!rejectedPaprika.ok) {
		assert.equal(rejectedPaprika.reason, 'unsupported-format');
	}

	// Raw unwrapped AppState must be rejected rather than accepted without an export envelope.
	const rawUnwrapped = parseKitchenBackupJson(JSON.stringify(createNewUserState()));
	assert.equal(rawUnwrapped.ok, false);
	if (!rawUnwrapped.ok) {
		assert.equal(rawUnwrapped.reason, 'unsupported-format');
	}

	// Duplicate entity IDs must be rejected rather than rewritten to suffix IDs.
	const duplicateIdsState = createNewUserState();
	duplicateIdsState.pantry = [
		{ id: 'dup-1', name: 'Garlic', quantity: 2, unit: 'bulb', category: 'Produce' },
		{ id: 'dup-1', name: 'Shallots', quantity: 3, unit: 'piece', category: 'Produce' }
	];
	const duplicateResult = parseKitchenBackupJson(
		JSON.stringify({ exportedAt: fixedNow.toISOString(), state: duplicateIdsState })
	);
	assert.equal(duplicateResult.ok, false);
	if (!duplicateResult.ok) {
		assert.equal(duplicateResult.reason, 'invalid-state');
		assert.match(duplicateResult.error, /duplicate/i);
	}

	// >250 recipes must be rejected rather than sliced to 250.
	const baseRecipe = createInitialState().recipes[0];
	const tooManyRecipesState = createNewUserState();
	tooManyRecipesState.recipes = Array.from({ length: 251 }, (_, index) => ({
		...structuredClone(baseRecipe),
		id: `recipe-${index + 1}`,
		title: `Recipe ${index + 1}`
	}));
	const recipesOverflow = parseKitchenBackupJson(
		JSON.stringify({ exportedAt: fixedNow.toISOString(), state: tooManyRecipesState })
	);
	assert.equal(recipesOverflow.ok, false);
	if (!recipesOverflow.ok) {
		assert.equal(recipesOverflow.reason, 'oversized');
		assert.match(recipesOverflow.error, /250-recipe limit/i);
	}

	// >1,000 pantry items must be rejected rather than sliced to 1,000.
	const tooManyPantryState = createNewUserState();
	tooManyPantryState.pantry = Array.from({ length: 1_001 }, (_, index) => ({
		id: `pantry-${index + 1}`,
		name: `Ingredient ${index + 1}`,
		quantity: 1,
		unit: 'piece',
		category: 'Pantry'
	}));
	const pantryOverflow = parseKitchenBackupJson(
		JSON.stringify({ exportedAt: fixedNow.toISOString(), state: tooManyPantryState })
	);
	assert.equal(pantryOverflow.ok, false);
	if (!pantryOverflow.ok) {
		assert.equal(pantryOverflow.reason, 'oversized');
		assert.match(pantryOverflow.error, /1,000-item pantry limit/i);
	}

	// >2,000-char allergies must be rejected rather than truncated.
	const hugeAllergiesState = createNewUserState();
	hugeAllergiesState.preferences.allergies = 'a'.repeat(2_001);
	const allergiesOverflow = parseKitchenBackupJson(
		JSON.stringify({ exportedAt: fixedNow.toISOString(), state: hugeAllergiesState })
	);
	assert.equal(allergiesOverflow.ok, false);
	if (!allergiesOverflow.ok) {
		assert.equal(allergiesOverflow.reason, 'oversized');
		assert.match(allergiesOverflow.error, /2,000-character allergies/i);
	}

	// >1,000,000-byte /api/state payload must be rejected even when item counts are <= 250.
	const overOneMbState = createNewUserState();
	const longStep = 'Simmer gently while stirring. '.repeat(300); // ~9,000 chars (< 10,000 max)
	overOneMbState.recipes = Array.from({ length: 120 }, (_, index) => ({
		...structuredClone(baseRecipe),
		id: `heavy-recipe-${index + 1}`,
		title: `Heavy Recipe ${index + 1}`,
		description: 'Rich slow-cooked dish. '.repeat(200),
		steps: [longStep]
	}));
	assert.equal(measureStateSyncPayloadBytes(overOneMbState) > MAX_STATE_PAYLOAD_BYTES, true);
	const payloadOverflow = parseKitchenBackupJson(
		JSON.stringify({ exportedAt: fixedNow.toISOString(), state: overOneMbState })
	);
	assert.equal(payloadOverflow.ok, false);
	if (!payloadOverflow.ok) {
		assert.equal(payloadOverflow.reason, 'oversized');
		assert.match(payloadOverflow.error, /1 MB/i);
	}
});

test('prepareKitchenBackupImport merges distinct items, keeps active personal preferences unchanged, rejects merged overflows, and detects populated kitchens', () => {
	const emptyKitchen = createNewUserState();
	assert.equal(isPopulatedKitchenState(emptyKitchen), false);
	assert.equal(isPopulatedKitchenState(createInitialState()), true);

	const currentState = createNewUserState();
	currentState.preferences = {
		...currentState.preferences,
		theme: 'catppuccin',
		dark: true,
		provider: 'anthropic',
		model: 'claude-sonnet-4-6',
		diet: 'Vegetarian',
		allergies: 'peanuts, tree nuts',
		cuisines: ['Japanese'],
		usePersonalAI: true
	};
	currentState.pantry = [
		{ id: 'local-miso', name: 'White miso', quantity: 1, unit: 'tub', category: 'Pantry' }
	];
	const baseRecipe = createInitialState().recipes[0];
	currentState.recipes = [
		...currentState.recipes,
		{
			...structuredClone(baseRecipe),
			id: 'local-ramen',
			title: 'Miso Ramen',
			saved: true
		}
	];

	const backupState = createNewUserState();
	backupState.preferences = {
		...backupState.preferences,
		theme: 'dracula',
		dark: false,
		provider: 'openai',
		model: 'gpt-5',
		diet: 'Keto',
		allergies: 'shellfish',
		cuisines: ['French'],
		usePersonalAI: false
	};
	backupState.pantry = [
		{ id: 'imported-nori', name: 'Nori sheets', quantity: 2, unit: 'pack', category: 'Pantry' }
	];
	backupState.recipes = [
		{
			...structuredClone(baseRecipe),
			id: 'imported-udon',
			title: 'Kitsune Udon',
			saved: true
		}
	];
	backupState.meals = [
		{
			id: 'imported-meal-1',
			date: '2026-12-08',
			slot: 'Dinner',
			recipeId: 'imported-udon',
			servings: 2
		}
	];

	const merged = prepareKitchenBackupImport({
		mode: 'merge',
		currentState,
		backupState,
		filename: 'flavorithm-kitchen.json'
	});
	assert.equal(merged.ok, true);
	if (!merged.ok) return;

	// Distinct existing items AND imported items are both present; starter recipes deleted in backup are not deleted locally.
	assert.equal(
		merged.state.pantry.some((item) => item.id === 'local-miso'),
		true
	);
	assert.equal(
		merged.state.pantry.some((item) => item.id === 'imported-nori'),
		true
	);
	assert.equal(
		merged.state.recipes.some((recipe) => recipe.id === 'local-ramen'),
		true
	);
	assert.equal(
		merged.state.recipes.some((recipe) => recipe.id === 'imported-udon'),
		true
	);
	assert.equal(merged.state.meals.length, 1);
	// Active personal preferences remain 100% unchanged on Merge backup.
	assert.deepEqual(merged.state.preferences, currentState.preferences);
	assert.match(
		merged.summary,
		/Merged 1 recipe, 1 pantry item, and 1 planned meal from flavorithm-kitchen\.json\./
	);

	// Merging two valid kitchens whose combined distinct recipes exceed MAX_RECIPES = 250 must fail cleanly rather than slicing.
	const nearFullCurrent = createNewUserState();
	nearFullCurrent.recipes = Array.from({ length: 180 }, (_, index) => ({
		...structuredClone(baseRecipe),
		id: `curr-r-${index + 1}`,
		title: `Current Recipe ${index + 1}`
	}));
	const largeBackup = createNewUserState();
	largeBackup.recipes = Array.from({ length: 90 }, (_, index) => ({
		...structuredClone(baseRecipe),
		id: `bak-r-${index + 1}`,
		title: `Backup Recipe ${index + 1}`
	}));
	const overflowMerge = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: nearFullCurrent,
		backupState: largeBackup
	});
	assert.equal(overflowMerge.ok, false);
	if (!overflowMerge.ok) {
		assert.equal(overflowMerge.reason, 'oversized');
		assert.match(overflowMerge.error, /270 recipes.*250-recipe limit/i);
	}

	// Duplicate IDs or collection overflows inside backupState must be rejected before merge rather than suffixed/sliced.
	const duplicateBackup = createNewUserState();
	duplicateBackup.pantry = [
		{ id: 'dup-item', name: 'Flour', quantity: 1, unit: 'kg', category: 'Pantry' },
		{ id: 'dup-item', name: 'Sugar', quantity: 1, unit: 'kg', category: 'Pantry' }
	];
	const duplicateMerge = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: createNewUserState(),
		backupState: duplicateBackup
	});
	assert.equal(duplicateMerge.ok, false);
	if (!duplicateMerge.ok) {
		assert.equal(duplicateMerge.reason, 'invalid-state');
		assert.match(duplicateMerge.error, /duplicate/i);
	}

	const oversizedBackup = createNewUserState();
	oversizedBackup.recipes = Array.from({ length: 251 }, (_, index) => ({
		...structuredClone(baseRecipe),
		id: `bak-overflow-${index + 1}`,
		title: `Backup Overflow ${index + 1}`
	}));
	const oversizedBackupMerge = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: createNewUserState(),
		backupState: oversizedBackup
	});
	assert.equal(oversizedBackupMerge.ok, false);
	if (!oversizedBackupMerge.ok) {
		assert.equal(oversizedBackupMerge.reason, 'oversized');
		assert.match(oversizedBackupMerge.error, /251 recipes.*250-recipe limit/i);
	}
});

test('exportKitchenArchive clamps out-of-range preferences and drops overlong pinnedTags so exports re-import cleanly', async () => {
	const rawState = createInitialState();
	const recipeId = rawState.recipes[0].id;
	rawState.preferences = {
		...rawState.preferences,
		diet: 'd'.repeat(250),
		allergies: 'a'.repeat(2_500),
		maxTime: 500_000,
		complexity: 'c'.repeat(150),
		cuisines: Array.from({ length: 12 }, (_, index) => `  Cuisine ${index} ${'x'.repeat(90)}  `),
		pinnedTags: ['  weeknight  ', 'Weeknights', 'z'.repeat(61), 'quick'],
		reasoning: {
			effort: 'INVALID EFFORT!',
			enabled: true,
			budgetTokens: 99_999
		},
		ratings: {
			[recipeId]: 9,
			'neg-rating': -3
		}
	};

	const exported = await exportKitchenArchive({
		user: null,
		state: rawState,
		online: false,
		storage: memoryStorage(),
		now: fixedNow
	});

	const { preferences } = exported.envelope.state;
	assert.equal(preferences.diet.length, 200);
	assert.equal(preferences.allergies.length, 2_000);
	assert.equal(preferences.maxTime, 100_000);
	assert.equal(preferences.complexity.length, 100);
	assert.equal(preferences.cuisines?.length, 8);
	assert.equal(
		preferences.cuisines?.every((cuisine) => cuisine.length <= 80),
		true
	);
	assert.deepEqual(preferences.pinnedTags, ['weeknight', 'quick']);
	assert.deepEqual(preferences.reasoning, {
		enabled: true,
		budgetTokens: 32_768
	});
	assert.deepEqual(preferences.ratings, {
		[recipeId]: 5,
		'neg-rating': 0
	});

	const reparsed = parseKitchenBackupJson(exported.json);
	assert.equal(reparsed.ok, true);
	if (reparsed.ok) {
		assert.deepEqual(reparsed.state.preferences.pinnedTags, ['weeknight', 'quick']);
		assert.equal(reparsed.state.preferences.allergies.length, 2_000);
		assert.equal(reparsed.state.preferences.maxTime, 100_000);
	}
});

test('mergeBackupIntoLiveKitchen retains live edits on shared IDs, avoids re-deducting deleted cooked meals, skips dismissed shopping rows, and never fabricates week:* rows', () => {
	const baseRecipe = createInitialState().recipes[0];
	const sharedRecipe = {
		...structuredClone(baseRecipe),
		id: 'shared-pasta',
		title: 'Custom Live Pasta',
		ingredients: [{ name: 'spaghetti', quantity: 500, unit: 'g' }],
		saved: true
	};
	const backupSharedRecipe = {
		...structuredClone(baseRecipe),
		id: 'shared-pasta',
		title: 'Older Backup Pasta',
		ingredients: [{ name: 'spaghetti', quantity: 200, unit: 'g' }],
		saved: false
	};

	const currentState = createNewUserState();
	currentState.recipes = [sharedRecipe];
	currentState.pantry = [
		{ id: 'lot-milk', name: 'Whole milk', quantity: 6, unit: 'cup', category: 'Dairy & eggs' },
		{ id: 'lot-restocked', name: 'Pasta', quantity: 1000, unit: 'g', category: 'Grains' }
	];
	currentState.meals = [
		{
			id: 'shared-meal',
			date: '2026-12-07',
			slot: 'Dinner',
			recipeId: 'shared-pasta',
			servings: 4,
			completedAt: '2026-12-07T19:00:00.000Z',
			leftoverServings: 1
		}
	];
	currentState.shopping = [
		{
			id: 'shared-shop',
			name: 'Butter',
			quantity: 2,
			unit: 'stick',
			checked: true
		}
	];
	currentState.dismissedShopping = {
		'recipe:shared-pasta': {
			'olive oil::volume': true
		}
	};

	const backupState = createNewUserState();
	backupState.recipes = [
		backupSharedRecipe,
		{
			...structuredClone(baseRecipe),
			id: 'backup-only-soup',
			title: 'Backup Soup',
			saved: true
		}
	];
	backupState.pantry = [
		{ id: 'lot-milk', name: 'Milk', quantity: 1, unit: 'cup', category: 'Dairy & eggs' },
		{
			id: 'lot-dated-milk',
			name: 'Whole milk',
			quantity: 2,
			unit: 'cup',
			category: 'Dairy & eggs',
			expires: '2026-12-15'
		}
	];
	backupState.meals = [
		{
			id: 'shared-meal',
			date: '2026-12-07',
			slot: 'Dinner',
			recipeId: 'shared-pasta',
			servings: 2
		},
		{
			id: 'deleted-cooked-meal',
			date: '2026-12-05',
			slot: 'Dinner',
			recipeId: 'shared-pasta',
			servings: 2,
			completedAt: '2026-12-05T18:30:00.000Z',
			pantryDeductions: [{ pantryId: 'lot-restocked', name: 'Pasta', quantity: 400, unit: 'g' }]
		},
		{
			id: 'orphan-backup-meal',
			date: '2026-12-08',
			slot: 'Lunch',
			recipeId: 'missing-recipe-id',
			servings: 2
		}
	];
	backupState.shopping = [
		{
			id: 'shared-shop',
			name: 'Butter',
			quantity: 1,
			unit: 'stick',
			checked: false
		},
		{
			id: 'dismissed-olive-oil',
			name: 'Olive oil',
			quantity: 2,
			unit: 'tbsp',
			checked: false,
			sourceKey: 'recipe:shared-pasta',
			requirementKey: 'olive oil::volume'
		},
		{
			id: 'backup-garlic',
			name: 'Garlic',
			quantity: 1,
			unit: 'bulb',
			checked: false
		}
	];

	const prepared = prepareKitchenBackupImport({
		mode: 'merge',
		currentState,
		backupState,
		filename: 'older-backup.json',
		now: fixedNow
	});
	assert.equal(prepared.ok, true);
	if (!prepared.ok) return;

	// Live shared records remain authoritative.
	assert.equal(prepared.state.pantry.find((p) => p.id === 'lot-milk')?.quantity, 6);
	assert.equal(prepared.state.pantry.find((p) => p.id === 'lot-milk')?.name, 'Whole milk');
	// Dated backup lot stays separate from non-expiring live lot.
	assert.equal(prepared.state.pantry.find((p) => p.id === 'lot-dated-milk')?.expires, '2026-12-15');
	// Deleted cooked meal from backup does NOT re-deduct from restocked live lot.
	assert.equal(prepared.state.pantry.find((p) => p.id === 'lot-restocked')?.quantity, 1000);
	assert.equal(
		prepared.state.meals.some((m) => m.id === 'deleted-cooked-meal'),
		true
	);
	// Orphan meal referencing missing recipe is skipped.
	assert.equal(
		prepared.state.meals.some((m) => m.id === 'orphan-backup-meal'),
		false
	);
	// Live meal completion & leftovers preserved.
	const sharedMeal = prepared.state.meals.find((m) => m.id === 'shared-meal');
	assert.equal(sharedMeal?.completedAt, '2026-12-07T19:00:00.000Z');
	assert.equal(sharedMeal?.leftoverServings, 1);
	// Live checked shopping item preserved; dismissed backup row skipped; missing backup row added.
	assert.equal(prepared.state.shopping.find((s) => s.id === 'shared-shop')?.checked, true);
	assert.equal(
		prepared.state.shopping.some((s) => s.id === 'dismissed-olive-oil'),
		false
	);
	assert.equal(
		prepared.state.shopping.some((s) => s.id === 'backup-garlic'),
		true
	);
	// Live custom recipe quantity preserved; missing backup recipe added.
	assert.equal(
		prepared.state.recipes.find((r) => r.id === 'shared-pasta')?.ingredients[0]?.quantity,
		500
	);
	assert.equal(
		prepared.state.recipes.some((r) => r.id === 'backup-only-soup'),
		true
	);

	// Empty shopping arrays on both kitchens with uncompleted meals produce zero fabricated week:* rows.
	const emptyShopLive = createNewUserState();
	emptyShopLive.recipes = [structuredClone(sharedRecipe)];
	emptyShopLive.meals = [
		{
			id: 'live-unplanned',
			date: '2026-12-08',
			slot: 'Dinner',
			recipeId: 'shared-pasta',
			servings: 2
		}
	];
	emptyShopLive.shopping = [];

	const emptyShopBackup = createNewUserState();
	emptyShopBackup.recipes = [structuredClone(sharedRecipe)];
	emptyShopBackup.meals = [
		{
			id: 'backup-unplanned',
			date: '2026-12-09',
			slot: 'Dinner',
			recipeId: 'shared-pasta',
			servings: 2
		}
	];
	emptyShopBackup.shopping = [];

	const noWeekFabrication = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: emptyShopLive,
		backupState: emptyShopBackup,
		now: fixedNow
	});
	assert.equal(noWeekFabrication.ok, true);
	if (!noWeekFabrication.ok) return;
	assert.equal(noWeekFabrication.state.shopping.length, 0);
});

test('prepareKitchenBackupImport consolidates compatible non-expiring pantry stock and refreshes active recipe:* shopping deficits in one step', () => {
	const baseRecipe = createInitialState().recipes[0];
	const pancakeRecipe = {
		...structuredClone(baseRecipe),
		id: 'recipe-pancakes',
		title: 'Buttermilk Pancakes',
		servings: 4,
		ingredients: [{ name: 'milk', quantity: 4, unit: 'cup' }],
		saved: true
	};

	let currentState = createNewUserState();
	currentState.recipes = [pancakeRecipe];
	currentState.pantry = [
		{ id: 'live-milk', name: 'Milk', quantity: 1, unit: 'cup', category: 'Dairy & eggs' }
	];
	currentState = refreshRecipeShopping(currentState, 'recipe-pancakes', fixedNow, { force: true });
	assert.equal(currentState.shopping[0]?.quantity, 3);

	const backupState = createNewUserState();
	backupState.recipes = [];
	backupState.pantry = [
		// 1 pint = 2 cups -> consolidates into live-milk (1 + 2 = 3 cups), reducing deficit from 3 cups to 1 cup!
		{ id: 'backup-milk-pt', name: 'Milk', quantity: 1, unit: 'pint', category: 'Dairy & eggs' }
	];

	const prepared = prepareKitchenBackupImport({
		mode: 'merge',
		currentState,
		backupState,
		now: fixedNow
	});
	assert.equal(prepared.ok, true);
	if (!prepared.ok) return;

	// Consolidated into single live lot with 3 cups.
	assert.equal(prepared.state.pantry.length, 1);
	assert.equal(prepared.state.pantry[0]?.id, 'live-milk');
	assert.equal(prepared.state.pantry[0]?.quantity, 3);
	assert.equal(prepared.state.pantry[0]?.unit, 'cup');

	// Active recipe:recipe-pancakes shopping deficit updated from 3 cups to 1 cup.
	const recipeRows = prepared.state.shopping.filter(
		(item) => item.sourceKey === 'recipe:recipe-pancakes'
	);
	assert.equal(recipeRows.length, 1);
	assert.equal(recipeRows[0]?.quantity, 1);
});

test('exportKitchenArchive with hasPendingSync, null baseline, and inline-renamed deducted lot preserves post-cook quantity without double-deducting', async () => {
	const user: User = {
		id: 'cook-renamed-export',
		name: 'Renamed Lot Cook',
		email: 'renamed-export@example.test',
		householdId: 'home-renamed-export'
	};
	const baseRecipe = createInitialState().recipes[0];
	const recipe = {
		...structuredClone(baseRecipe),
		id: 'r-oatmeal',
		title: 'Oatmeal',
		ingredients: [{ name: 'milk', quantity: 2, unit: 'cup' }],
		saved: true
	};

	// Server still has pre-cook state (milk = 5 cups, meal uncompleted) AND an earlier shared completed meal.
	const serverState = createNewUserState();
	serverState.recipes = [structuredClone(recipe)];
	serverState.pantry = [
		{ id: 'p-milk', name: 'Milk', quantity: 5, unit: 'cup', category: 'Dairy & eggs' },
		{ id: 'p-oats', name: 'Oats', quantity: 4, unit: 'cup', category: 'Grains' }
	];
	serverState.meals = [
		{ id: 'm-today', date: '2026-11-22', slot: 'Breakfast', recipeId: 'r-oatmeal', servings: 2 },
		{
			id: 'm-yesterday',
			date: '2026-11-21',
			slot: 'Breakfast',
			recipeId: 'r-oatmeal',
			servings: 2,
			completedAt: '2026-11-21T08:00:00.000Z',
			pantryDeductions: [{ pantryId: 'p-oats', name: 'Oats', quantity: 1, unit: 'cup' }]
		}
	];

	// Local cooked m-today (-2 cups milk -> 3 cups), renamed p-milk inline to "Whole milk", and restocked oats to 6 cups.
	const localState = structuredClone(serverState);
	localState.pantry[0] = {
		...localState.pantry[0],
		name: 'Whole milk',
		quantity: 3
	};
	localState.pantry[1] = {
		...localState.pantry[1],
		quantity: 6
	};
	localState.meals[0] = {
		...localState.meals[0],
		completedAt: '2026-11-22T08:00:00.000Z',
		pantryDeductions: [{ pantryId: 'p-milk', name: 'Milk', quantity: 2, unit: 'cup' }]
	};

	const result = await exportKitchenArchive({
		user,
		state: localState,
		online: true,
		hasPendingSync: true,
		pendingSnapshot: null,
		storage: memoryStorage(),
		now: fixedNow,
		fetchAccountExport: async () => ({
			exportedAt: fixedNow.toISOString(),
			user,
			state: serverState
		})
	});

	assert.equal(result.envelope.source, 'account');
	// Post-cook quantity for renamed lot is preserved (3, NOT 1 from double-deduction).
	const exportedMilk = result.envelope.state.pantry.find((item) => item.id === 'p-milk');
	assert.equal(exportedMilk?.name, 'Whole milk');
	assert.equal(exportedMilk?.quantity, 3);
	// Restocked oats from shared completed meal is preserved (6, NOT 5 from re-deduction).
	const exportedOats = result.envelope.state.pantry.find((item) => item.id === 'p-oats');
	assert.equal(exportedOats?.quantity, 6);
});

test('parseKitchenBackupJson and prepareKitchenBackupImport recover valid detachedHouseholds from pending.local and records-only entries', () => {
	const baseRecipe = createInitialState().recipes[0];
	const detachedRecipePending = {
		...structuredClone(baseRecipe),
		id: 'detached-pending-recipe',
		title: 'Detached Pending Curry',
		saved: true
	};
	const detachedRecipeRecords = {
		...structuredClone(baseRecipe),
		id: 'detached-records-recipe',
		title: 'Detached Records Stew',
		saved: true
	};

	const pendingBase = createNewUserState();
	const pendingLocal = createNewUserState();
	pendingLocal.recipes = [detachedRecipePending];
	pendingLocal.pantry = [
		{ id: 'detached-pantry-1', name: 'Cardamom', quantity: 1, unit: 'jar', category: 'Spices' }
	];
	pendingLocal.meals = [
		{
			id: 'detached-meal-1',
			date: '2026-12-10',
			slot: 'Dinner',
			recipeId: 'detached-pending-recipe',
			servings: 4
		}
	];
	pendingLocal.shopping = [
		{ id: 'detached-shop-1', name: 'Coconut milk', quantity: 2, unit: 'can', checked: false }
	];

	const recordsBase = createNewUserState();
	const recordsLocal = createNewUserState();
	recordsLocal.recipes = [detachedRecipeRecords];
	recordsLocal.pantry = [
		{ id: 'detached-pantry-2', name: 'Bay leaves', quantity: 1, unit: 'pack', category: 'Spices' }
	];

	const archiveJson = JSON.stringify({
		exportedAt: fixedNow.toISOString(),
		source: 'offline',
		hasPendingChanges: true,
		user: {
			id: 'u-detached',
			name: 'Detached User',
			email: 'detached@example.test',
			householdId: 'current-home'
		},
		state: createNewUserState(),
		quarantined: [
			{
				key: 'flavorithm-pending-journal:v1:u-detached:current-home:bad',
				slot: 'flavorithm-quarantined-journal:v1:u-detached:current-home:bad',
				raw: '{broken'
			}
		],
		detachedHouseholds: [
			{
				userId: 'u-detached',
				householdId: 'former-home-pending',
				detachedAt: 2_000,
				pending: {
					userId: 'u-detached',
					householdId: 'former-home-pending',
					base: pendingBase,
					local: pendingLocal,
					etag: '"etag-old"',
					updatedAt: 2_000
				},
				quarantined: []
			},
			{
				userId: 'u-detached',
				householdId: 'former-home-records',
				detachedAt: 1_000,
				records: [
					{
						userId: 'u-detached',
						householdId: 'former-home-records',
						base: recordsBase,
						local: recordsLocal,
						etag: '"etag-older"',
						updatedAt: 1_000,
						writerId: 'tab-1'
					},
					{
						// Malformed record should be filtered out cleanly without failing the archive.
						userId: 'u-detached',
						householdId: 'former-home-records',
						base: { invalid: true },
						local: { invalid: true },
						etag: null,
						updatedAt: 1_100
					}
				],
				quarantined: []
			}
		]
	});

	const parsed = parseKitchenBackupJson(archiveJson);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;
	assert.equal(parsed.quarantined?.length, 1);
	assert.equal(parsed.detachedHouseholds?.length, 2);

	const prepared = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: createNewUserState(),
		backupState: parsed.state,
		detachedHouseholds: parsed.detachedHouseholds,
		filename: 'flavorithm-kitchen.json',
		now: fixedNow
	});
	assert.equal(prepared.ok, true);
	if (!prepared.ok) return;

	assert.equal(
		prepared.state.recipes.some((r) => r.id === 'detached-pending-recipe'),
		true
	);
	assert.equal(
		prepared.state.recipes.some((r) => r.id === 'detached-records-recipe'),
		true
	);
	assert.equal(
		prepared.state.pantry.some((p) => p.id === 'detached-pantry-1'),
		true
	);
	assert.equal(
		prepared.state.pantry.some((p) => p.id === 'detached-pantry-2'),
		true
	);
	assert.equal(
		prepared.state.meals.some((m) => m.id === 'detached-meal-1'),
		true
	);
	assert.equal(
		prepared.state.shopping.some((s) => s.id === 'detached-shop-1'),
		true
	);
	assert.match(
		prepared.summary,
		/Recovered 2 recipes, 2 pantry items, 1 planned meal, and 1 shopping item from detached household data\./
	);
});

test('GET /api/export and exportKitchenArchive embed referenced covers, merge cached blobs offline/guest, and parseKitchenBackupJson validates covers with 75 MB cap', async () => {
	const { default: sharp } = await import('sharp');
	const { storeCover, readCover } = await import('../src/lib/server/recipe-covers.ts');
	const {
		MAX_BACKUP_FILE_BYTES: maxBackupBytes,
		countReferencedBackupCovers,
		formatBackupReplacePreview
	} = await import('../src/lib/kitchen-export.ts');
	assert.equal(maxBackupBytes, 75_000_000);

	const { user } = await backend.registerUser(
		'Cover Export Cook',
		`cover-export-cook-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
		'secure cover export password'
	);
	const jpeg1 = await sharp({
		create: { width: 64, height: 48, channels: 3, background: '#9c4a2f' }
	})
		.jpeg()
		.toBuffer();
	const jpeg2 = await sharp({
		create: { width: 48, height: 64, channels: 3, background: '#3a6b4c' }
	})
		.jpeg()
		.toBuffer();

	const serverCoverPath = await storeCover(user.householdId, jpeg1, user.id);
	const serverCoverId = serverCoverPath.split('/').at(-1)!;
	const serverCoverBase64 = Buffer.from(readCover(user.householdId, serverCoverId)!).toString(
		'base64'
	);

	const cachedOnlyId = 'c'.repeat(64);
	const cachedOnlyPath = `/api/recipe-covers/${cachedOnlyId}`;
	const cachedOnlyBase64 = Buffer.from(jpeg2).toString('base64');

	const state = backend.getState(user)!;
	state.recipes[0].image = serverCoverPath;
	backend.saveState(user, state, {
		ifMatch: backend.getStateEtag(user),
		ifNoneMatch: null
	});

	// 1. Server GET /api/export includes top-level covers map for referenced covers.
	const exportRes = await exportRoute.GET({
		locals: { user },
		request: new Request('http://localhost/api/export', {
			headers: {
				'X-Flavorithm-User-Id': user.id,
				'X-Flavorithm-Household-Id': user.householdId
			}
		}),
		url: new URL('http://localhost/api/export')
	} as never);
	assert.equal(exportRes.status, 200);
	const serverJson = await exportRes.text();
	const parsedServer = parseKitchenBackupJson(serverJson);
	assert.equal(parsedServer.ok, true);
	if (parsedServer.ok) {
		assert.equal(parsedServer.format, 'server-export');
		assert.equal(parsedServer.covers?.[serverCoverId], serverCoverBase64);
		assert.equal(countReferencedBackupCovers(parsedServer.state, parsedServer.covers), 1);
		assert.match(formatBackupReplacePreview(parsedServer), /1 cover photo/);
	}

	// 2. Guest and offline exportKitchenArchive embed cached IndexedDB blobs for referenced covers.
	const guestState = createNewUserState();
	guestState.recipes[0].image = cachedOnlyPath;
	const guestResult = await exportKitchenArchive({
		state: guestState,
		user: null,
		readCachedCovers: async (ids) => {
			assert.deepEqual(ids, [cachedOnlyId]);
			return { [cachedOnlyId]: cachedOnlyBase64 };
		}
	});
	assert.equal(guestResult.envelope.covers?.[cachedOnlyId], cachedOnlyBase64);
	const parsedGuest = parseKitchenBackupJson(guestResult.json);
	assert.equal(parsedGuest.ok, true);
	if (parsedGuest.ok) {
		assert.equal(parsedGuest.covers?.[cachedOnlyId], cachedOnlyBase64);
	}

	// 3. Invalid covers entries are rejected by parseKitchenBackupJson.
	const badCoverKey = parseKitchenBackupJson(
		JSON.stringify({
			exportedAt: '2026-12-07T00:00:00.000Z',
			state: guestState,
			covers: { 'bad-id': cachedOnlyBase64 }
		})
	);
	assert.equal(badCoverKey.ok, false);
	if (!badCoverKey.ok) assert.equal(badCoverKey.reason, 'invalid-state');

	const badCoverBytes = parseKitchenBackupJson(
		JSON.stringify({
			exportedAt: '2026-12-07T00:00:00.000Z',
			state: guestState,
			covers: { [cachedOnlyId]: Buffer.from('not-a-jpeg').toString('base64') }
		})
	);
	assert.equal(badCoverBytes.ok, false);
	if (!badCoverBytes.ok) assert.equal(badCoverBytes.reason, 'invalid-state');
});

test('exportKitchenArchive preserves detachedHouseholds cover binaries in offline and account exports and restores them cleanly on import', async () => {
	const { createHash } = await import('node:crypto');
	const sharp = (await import('sharp')).default;
	const detachedBytes = await sharp({
		create: { width: 20, height: 20, channels: 3, background: '#9b2226' }
	})
		.jpeg()
		.toBuffer();
	const detachedCoverId = createHash('sha256').update(detachedBytes).digest('hex');
	const detachedCoverBase64 = detachedBytes.toString('base64');
	const signedInUser: User = {
		id: 'u-detached-cover',
		name: 'Alex',
		email: 'alex@example.com',
		householdId: 'hh-current'
	};

	const currentState = createNewUserState();
	const detachedLocal = createNewUserState();
	detachedLocal.recipes.push({
		id: 'detached-cover-recipe',
		title: 'Former Household Chili',
		description: 'Hearty chili from a former household.',
		cuisine: 'American',
		time: 40,
		servings: 4,
		difficulty: 'Medium',
		image: `/api/recipe-covers/${detachedCoverId}`,
		ingredients: [{ name: 'black beans', quantity: 2, unit: 'cup' }],
		steps: ['Simmer until thick.'],
		tags: ['dinner'],
		nutrition: {
			calories: 380,
			fat: 10,
			saturatedFat: 2,
			sodium: 420,
			carbs: 52,
			fiber: 14,
			sugar: 6,
			protein: 18
		},
		saved: true
	});

	const detachedEntry = {
		userId: signedInUser.id,
		householdId: 'hh-previous',
		detachedAt: fixedNow.getTime(),
		pending: {
			userId: signedInUser.id,
			householdId: 'hh-previous',
			etag: '"prev-1"',
			base: createNewUserState(),
			local: detachedLocal,
			updatedAt: fixedNow.getTime()
		},
		quarantined: []
	};

	const readCachedCovers = async (ids: string[]) =>
		ids.includes(detachedCoverId) ? { [detachedCoverId]: detachedCoverBase64 } : {};

	// 1. Offline export includes detached household cover binary.
	const offlineArchive = await exportKitchenArchive({
		state: currentState,
		user: signedInUser,
		online: false,
		confirmed: true,
		detachedHouseholds: [detachedEntry],
		readCachedCovers,
		now: fixedNow
	});
	assert.equal(offlineArchive.envelope.covers?.[detachedCoverId], detachedCoverBase64);

	// 2. Online account export also includes detached household cover binary.
	const onlineArchive = await exportKitchenArchive({
		state: currentState,
		user: signedInUser,
		online: true,
		confirmed: true,
		detachedHouseholds: [detachedEntry],
		fetchAccountExport: async () => ({
			exportedAt: fixedNow.toISOString(),
			user: signedInUser,
			state: currentState,
			covers: {}
		}),
		readCachedCovers,
		now: fixedNow
	});
	assert.equal(onlineArchive.envelope.covers?.[detachedCoverId], detachedCoverBase64);

	// 3. Parsing and preparing import folds detached recipe back and preserves its cover binary.
	const parsed = parseKitchenBackupJson(onlineArchive.json);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;
	assert.equal(parsed.covers?.[detachedCoverId], detachedCoverBase64);
	const prepared = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: createNewUserState(),
		backupState: parsed.state,
		detachedHouseholds: parsed.detachedHouseholds,
		now: fixedNow
	});
	assert.equal(prepared.ok, true);
	if (!prepared.ok) return;
	const restoredRecipe = prepared.state.recipes.find((r) => r.id === 'detached-cover-recipe');
	assert.equal(restoredRecipe?.image, `/api/recipe-covers/${detachedCoverId}`);
});

test('SyncStatus renders Review cover uploads disclosure panel with affected recipes, failure reasons, and retry/backup controls', () => {
	const kitchen = createNewUserState();
	const issues = [
		{
			coverId: 'a'.repeat(64),
			recipeTitles: ['Smoky Chili'],
			reason: 'This household has reached its cover photo storage limit.',
			kind: 'upload-failed' as const,
			retryable: true
		},
		{
			coverId: 'b'.repeat(64),
			recipeTitles: ['Herb Focaccia'],
			reason: 'Cover photo is missing on the server and is not available on this device.',
			kind: 'missing-local' as const,
			retryable: false
		}
	];

	const collapsedHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		coverIssues: issues,
		retryCovers: () => {}
	});
	assert.match(collapsedHtml, /2 recipe cover photos could not be synced\./);
	assert.match(
		collapsedHtml,
		/aria-expanded="false"[^>]*>(?:<!---->)?Review cover uploads(?:<!---->)?<\/button>/
	);
	assert.doesNotMatch(collapsedHtml, /Smoky Chili/);

	const expandedHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		coverReview: true,
		coverIssues: issues,
		retryCovers: () => {}
	});
	assert.match(expandedHtml, /aria-expanded="true"/);
	assert.match(expandedHtml, /Review cover uploads/);
	assert.match(expandedHtml, /Smoky Chili/);
	assert.match(expandedHtml, /This household has reached its cover photo storage limit\./);
	assert.match(expandedHtml, /Herb Focaccia/);
	assert.match(expandedHtml, /Retry covers/);
	assert.match(expandedHtml, /Back up my changes/);

	// Session expiry hides cover review controls and panel, and reports queued covers when present.
	const expiredHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		sessionExpired: true,
		coverReview: true,
		coverPendingCount: 2,
		coverIssues: issues,
		retryCovers: () => {}
	});
	assert.match(
		expiredHtml,
		/Session expired · Sign in again to sync · 2 cover photos pending on this device/
	);
	assert.doesNotMatch(expiredHtml, /Review cover uploads/);
	assert.doesNotMatch(expiredHtml, /Smoky Chili/);

	// Cover review panel reflects pending recipe state when pending is true and omits failure copy when coverIssues is empty.
	const pendingWithIssuesHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		conflicts: [],
		coverReview: true,
		coverPendingCount: 1,
		coverIssues: issues,
		retryCovers: () => {}
	});
	assert.match(
		pendingWithIssuesHtml,
		/1 cover photo is queued on this device and will retry when connected\./
	);
	assert.match(
		pendingWithIssuesHtml,
		/Your recipe changes are still pending on this device, and these cover photos need attention before they appear on other devices\./
	);
	assert.doesNotMatch(pendingWithIssuesHtml, /Your recipes are saved/);

	const pendingNoIssuesHtml = renderSyncStatusHtml({
		kitchen,
		online: false,
		ready: true,
		pending: true,
		syncing: false,
		conflicts: [],
		coverReview: true,
		coverPendingCount: 2,
		coverIssues: [],
		retryCovers: () => {}
	});
	assert.match(pendingNoIssuesHtml, /Your recipe changes are still pending on this device\./);
	assert.doesNotMatch(pendingNoIssuesHtml, /still need attention/);
	assert.doesNotMatch(pendingNoIssuesHtml, /Your recipes are saved/);

	const savedNoIssuesHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		coverReview: true,
		coverPendingCount: 1,
		coverIssues: [],
		retryCovers: () => {}
	});
	assert.match(
		savedNoIssuesHtml,
		/1 cover photo is queued on this device and will retry when connected\./
	);
	assert.doesNotMatch(savedNoIssuesHtml, /still need attention/);
	assert.doesNotMatch(savedNoIssuesHtml, /Your recipes are saved/);

	// Retry controls remain reachable when error is active (enabled online, disabled while offline or syncing).
	const errorOnlineHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		error: 'Temporary sync failure'
	});
	assert.match(errorOnlineHtml, />Retry sync<\/button>/);

	const errorOfflineHtml = renderSyncStatusHtml({
		kitchen,
		online: false,
		ready: true,
		pending: true,
		syncing: false,
		conflicts: [],
		error: 'Temporary sync failure'
	});
	assert.match(errorOfflineHtml, /<button[^>]*disabled[^>]*>Retry sync<\/button>/);

	const errorSyncingHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: true,
		conflicts: [],
		error: 'Temporary sync failure'
	});
	assert.match(errorSyncingHtml, /<button[^>]*disabled[^>]*>Retry sync<\/button>/);
});

test('mutating a parsed backup state forces replace-mode bounds validation again', () => {
	const parsed = parseKitchenBackupJson(
		JSON.stringify({
			exportedAt: '2026-12-08T00:00:00.000Z',
			source: 'guest',
			hasPendingChanges: false,
			state: createNewUserState()
		})
	);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;

	parsed.state.pantry.length = 1_001;
	const prepared = prepareKitchenBackupImport({
		mode: 'replace',
		currentState: sanitizeKitchenState(createNewUserState()),
		backupState: parsed.state
	});
	assert.equal(prepared.ok, false);
	if (!prepared.ok) assert.equal(prepared.reason, 'oversized');
});

test('detached recovery preview reports locally included cover binaries', async () => {
	const { buildBackupReplacePreview } = await import('../src/lib/kitchen-export.ts');
	const coverId = 'a4'.repeat(32);
	const coverBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
	const detachedState = createNewUserState();
	detachedState.recipes[0].image = `/api/recipe-covers/${coverId}`;
	const preview = buildBackupReplacePreview({
		exportedAt: '2026-12-08T00:00:00.000Z',
		state: createNewUserState(),
		covers: { [coverId]: coverBase64 },
		detachedHouseholds: [
			{
				userId: 'detached-cover-user',
				householdId: 'detached-cover-home',
				detachedAt: 1,
				pending: {
					userId: 'detached-cover-user',
					householdId: 'detached-cover-home',
					base: createNewUserState(),
					local: detachedState,
					etag: null,
					updatedAt: 1
				},
				quarantined: []
			}
		]
	});
	assert.equal(preview.detachedCounts.covers, 1);
	assert.match(preview.detachedSummary ?? '', /1 cover photo/);
});

test('menus round-trip through JSON backup export and merge/replace import', async () => {
	const base = createNewUserState();
	const stateWithMenu = {
		...base,
		menus: [
			{
				id: 'menu-backup-1',
				name: 'Holiday Prep',
				days: 2,
				items: [
					{ dayOffset: 0, slot: 'Dinner', recipeId: base.recipes[0]!.id, servings: 4 },
					{ dayOffset: 1, slot: 'Lunch', note: 'Leftovers' }
				]
			}
		]
	};
	const exported = await exportKitchenArchive({ state: stateWithMenu, user: null });
	const parsed = parseKitchenBackupJson(exported.json);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;
	assert.deepEqual(parsed.state.menus, stateWithMenu.menus);

	const replaced = prepareKitchenBackupImport({
		mode: 'replace',
		currentState: base,
		backupState: parsed.state
	});
	assert.equal(replaced.ok, true);
	if (!replaced.ok) return;
	assert.deepEqual(replaced.state.menus, stateWithMenu.menus);

	const liveWithExisting = {
		...base,
		menus: [
			{
				id: 'menu-live-1',
				name: 'Live Menu',
				days: 1,
				items: [{ dayOffset: 0, slot: 'Breakfast', note: 'Oatmeal' }]
			}
		]
	};
	const merged = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: liveWithExisting,
		backupState: parsed.state
	});
	assert.equal(merged.ok, true);
	if (!merged.ok) return;
	assert.deepEqual(
		merged.state.menus?.map((m) => m.id),
		['menu-live-1', 'menu-backup-1']
	);
});

test('backup merge rejects unique menus beyond the saved-menu limit', () => {
	const currentState = createNewUserState();
	currentState.menus = Array.from({ length: MAX_MENUS }, (_, index) => ({
		id: `live-menu-${index}`,
		name: `Live Menu ${index}`,
		days: 1,
		items: [{ dayOffset: 0, slot: 'Dinner', note: 'Soup' }]
	}));
	const backupState = createNewUserState();
	backupState.menus = [
		{
			id: 'backup-menu-overflow',
			name: 'Backup Menu',
			days: 1,
			items: [{ dayOffset: 0, slot: 'Dinner', note: 'Pasta' }]
		}
	];

	const prepared = prepareKitchenBackupImport({
		mode: 'merge',
		currentState,
		backupState
	});
	assert.equal(prepared.ok, false);
	if (!prepared.ok) {
		assert.equal(prepared.reason, 'oversized');
		assert.match(prepared.error, /51 saved menus.*50-menu limit/i);
	}
});

test('backup export and merge import preserve pantry minQuantity for new and consolidated lots', async () => {
	const currentState = createNewUserState();
	currentState.pantry = [
		{
			id: 'live-oil',
			name: 'Olive oil',
			quantity: 200,
			unit: 'ml',
			category: 'Oils & condiments'
		}
	];

	const backupState = createNewUserState();
	backupState.pantry = [
		{
			id: 'backup-oil',
			name: 'Olive oil',
			quantity: 0.25,
			minQuantity: 0.75,
			unit: 'l',
			category: 'Oils & condiments'
		},
		{
			id: 'backup-beans',
			name: 'Chickpeas',
			quantity: 2,
			minQuantity: 4,
			unit: 'can',
			category: 'Canned goods'
		}
	];

	const exported = await exportKitchenArchive({ state: backupState, user: null });
	const parsed = parseKitchenBackupJson(exported.json);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;
	assert.equal(parsed.state.pantry[0]?.minQuantity, 0.75);
	assert.equal(parsed.state.pantry[1]?.minQuantity, 4);

	const merged = prepareKitchenBackupImport({
		mode: 'merge',
		currentState,
		backupState: parsed.state
	});
	assert.equal(merged.ok, true);
	if (!merged.ok) return;

	const oil = merged.state.pantry.find((item) => item.id === 'live-oil');
	assert.ok(oil);
	assert.equal(oil.quantity, 450);
	assert.equal(oil.minQuantity, 750);

	const beans = merged.state.pantry.find((item) => item.id === 'backup-beans');
	assert.ok(beans);
	assert.equal(beans.minQuantity, 4);
});

test('SyncStatus labels saved menu conflicts and formats MealMenu and MenuEntry values cleanly', () => {
	const kitchen = createNewUserState();
	kitchen.recipes = [
		{
			...createInitialState().recipes[0],
			id: 'rec-pasta',
			title: 'Lemon Pasta'
		}
	];
	kitchen.menus = [
		{
			id: 'menu-1',
			name: 'Holiday Prep',
			days: 2,
			items: [
				{ dayOffset: 0, slot: 'Dinner', recipeId: 'rec-pasta', servings: 4 },
				{ dayOffset: 1, slot: 'Lunch', note: 'Leftovers' }
			]
		}
	];

	const html = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		review: true,
		conflicts: [
			{
				path: 'kitchen.menus',
				local: kitchen.menus,
				remote: []
			},
			{
				path: 'kitchen.menus[menu-1]',
				local: kitchen.menus[0],
				remote: {
					id: 'menu-1',
					name: 'Holiday Prep',
					days: 3,
					items: [{ dayOffset: 0, slot: 'Dinner', recipeId: 'missing-recipe', servings: 2 }]
				}
			},
			{
				path: 'kitchen.menus[menu-1].name',
				local: 'Holiday Prep',
				remote: 'Festive Week'
			},
			{
				path: 'kitchen.menus[menu-1].days',
				local: 2,
				remote: 3
			},
			{
				path: 'kitchen.menus[menu-1].items',
				local: [{ dayOffset: 0, slot: 'Dinner', recipeId: 'rec-pasta', servings: 4 }],
				remote: [{ dayOffset: 1, slot: 'Lunch', note: 'Leftovers' }]
			},
			{
				path: 'kitchen.menus[menu-1].items.0.dayOffset',
				local: 0,
				remote: 1
			},
			{
				path: 'kitchen.menus[deleted-menu].name',
				local: 'Old Menu',
				remote: undefined
			}
		]
	});

	assert.match(html, /<strong>Saved menus<\/strong>/);
	assert.match(html, /<strong>Holiday Prep · Saved menu<\/strong>/);
	assert.match(html, /<strong>Holiday Prep · Name<\/strong>/);
	assert.match(html, /<strong>Holiday Prep · Days<\/strong>/);
	assert.match(html, /<strong>Holiday Prep · Menu items<\/strong>/);
	assert.match(html, /<strong>Holiday Prep · Menu items · 0 · Day<\/strong>/);
	assert.match(html, /<strong>Removed menu · Name<\/strong>/);
	assert.doesNotMatch(html, /Kitchen preferences/);
	assert.match(
		html,
		/Holiday Prep · 2 days · Day 1 Dinner · Lemon Pasta · 4 servings; Day 2 Lunch · Leftovers/
	);
	assert.match(html, /Holiday Prep · 3 days · Day 1 Dinner · Removed recipe · 2 servings/);
	assert.doesNotMatch(html, /\bdayOffset:/);
	assert.doesNotMatch(html, /\brecipeId:/);
});

test('SyncStatus handles deleted menu conflict when kitchen.menus is undefined', () => {
	const kitchen = createNewUserState();
	delete kitchen.menus;

	const html = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: true,
		syncing: false,
		review: true,
		conflicts: [{ path: 'kitchen.menus[gone-menu]', local: undefined, remote: undefined }]
	});

	assert.match(html, /<strong>Removed menu · Saved menu<\/strong>/);
	assert.doesNotMatch(html, /Kitchen preferences/);
});

test('SyncStatus detached recovery summary includes saved menus only when non-empty', () => {
	const kitchen = createNewUserState();
	const stateWithOneMenu = createNewUserState();
	stateWithOneMenu.menus = [
		{
			id: 'det-menu-1',
			name: 'Weeknight',
			days: 1,
			items: [{ dayOffset: 0, slot: 'Dinner', note: 'Tacos' }]
		}
	];
	const stateWithTwoMenus = createNewUserState();
	stateWithTwoMenus.menus = [
		...stateWithOneMenu.menus,
		{
			id: 'det-menu-2',
			name: 'Weekend',
			days: 2,
			items: [{ dayOffset: 0, slot: 'Breakfast', note: 'Pancakes' }]
		}
	];
	const stateWithoutMenus = createNewUserState();
	delete stateWithoutMenus.menus;

	const makeEntry = (householdId: string, local: AppState): DetachedHouseholdRecovery => ({
		userId: 'u-det',
		householdId,
		detachedAt: 1000,
		pending: {
			userId: 'u-det',
			householdId,
			base: createNewUserState(),
			local,
			etag: null,
			updatedAt: 1000
		},
		quarantined: []
	});

	const oneMenuHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		detachedRecovery: true,
		recoveryReview: true,
		detachedRecoveryEntries: [makeEntry('hh-1', stateWithOneMenu)]
	});
	assert.match(oneMenuHtml, /1 saved menu/);

	const twoMenusHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		detachedRecovery: true,
		recoveryReview: true,
		detachedRecoveryEntries: [makeEntry('hh-2', stateWithTwoMenus)]
	});
	assert.match(twoMenusHtml, /2 saved menus/);

	const zeroMenusHtml = renderSyncStatusHtml({
		kitchen,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		detachedRecovery: true,
		recoveryReview: true,
		detachedRecoveryEntries: [makeEntry('hh-3', stateWithoutMenus)]
	});
	assert.doesNotMatch(zeroMenusHtml, /saved menu/);
});

test('backup preview, import summaries, and detached fold track saved menus when present and omit when empty', async () => {
	const { buildBackupReplacePreview, formatBackupImportSummary } =
		await import('../src/lib/kitchen-export.ts');
	const emptyState = createNewUserState();
	const emptyPreview = buildBackupReplacePreview({
		exportedAt: '2026-12-08T00:00:00.000Z',
		state: emptyState
	});
	assert.equal(emptyPreview.primaryCounts.menus, 0);
	assert.equal(emptyPreview.detachedCounts.menus, 0);
	assert.doesNotMatch(emptyPreview.primarySummary, /saved menu/);
	assert.equal(emptyPreview.detachedSummary, null);

	const primaryState = createNewUserState();
	primaryState.menus = [
		{
			id: 'menu-primary-1',
			name: 'Primary Menu',
			days: 2,
			items: [{ dayOffset: 0, slot: 'Dinner', note: 'Curry' }]
		}
	];
	const detachedState = createNewUserState();
	detachedState.menus = [
		{
			id: 'menu-detached-1',
			name: 'Detached Menu 1',
			days: 1,
			items: [{ dayOffset: 0, slot: 'Lunch', note: 'Salad' }]
		},
		{
			id: 'menu-detached-2',
			name: 'Detached Menu 2',
			days: 1,
			items: [{ dayOffset: 0, slot: 'Dinner', note: 'Soup' }]
		}
	];
	const detachedEntries: DetachedHouseholdRecovery[] = [
		{
			userId: 'u-menus',
			householdId: 'hh-old',
			detachedAt: 2000,
			pending: {
				userId: 'u-menus',
				householdId: 'hh-old',
				base: createNewUserState(),
				local: detachedState,
				etag: null,
				updatedAt: 2000
			},
			quarantined: []
		}
	];

	const preview = buildBackupReplacePreview({
		exportedAt: '2026-12-08T00:00:00.000Z',
		state: primaryState,
		detachedHouseholds: detachedEntries
	});
	assert.equal(preview.primaryCounts.menus, 1);
	assert.equal(preview.detachedCounts.menus, 2);
	assert.match(preview.primarySummary, /1 saved menu/);
	assert.match(
		preview.detachedSummary ?? '',
		/Also folds in 2 saved menus from previous household recovery data\./
	);

	assert.doesNotMatch(formatBackupImportSummary('merge', emptyState), /saved menu/);
	assert.match(
		formatBackupImportSummary('replace', primaryState, 'kitchen.json', { menus: 2 }),
		/1 saved menu.*Recovered 2 saved menus from detached household data\./
	);

	const preparedReplace = prepareKitchenBackupImport({
		mode: 'replace',
		currentState: createNewUserState(),
		backupState: primaryState,
		detachedHouseholds: detachedEntries,
		filename: 'menus-backup.json'
	});
	assert.equal(preparedReplace.ok, true);
	if (preparedReplace.ok) {
		assert.match(preparedReplace.summary, /1 saved menu/);
		assert.match(preparedReplace.summary, /Recovered 2 saved menus from detached household data\./);
	}

	const preparedMerge = prepareKitchenBackupImport({
		mode: 'merge',
		currentState: createNewUserState(),
		backupState: primaryState,
		detachedHouseholds: detachedEntries,
		filename: 'menus-backup.json'
	});
	assert.equal(preparedMerge.ok, true);
	if (preparedMerge.ok) {
		assert.match(preparedMerge.summary, /Merged .*1 saved menu/);
		assert.match(preparedMerge.summary, /Recovered 2 saved menus from detached household data\./);
	}
});

test('HouseholdDialogs confirmJoin modal warns that saved menus will be replaced across all branches', async () => {
	const ariaLabels = await import('../src/lib/aria-labels.ts');
	const householdDialogsJs = compileSvelteServer(
		readRepoFile('src/lib/components/HouseholdDialogs.svelte'),
		'src/lib/components/HouseholdDialogs.svelte'
	);
	const HouseholdDialogsServer = loadSvelteServerComponent(
		householdDialogsJs,
		{
			'@lucide/svelte': iconProxy,
			'#lib/aria-labels.ts': ariaLabels,
			'#lib/focus.ts': defaultFocusStub,
			'./FormField.svelte': noopComponentModule
		},
		{ Intl, Object, Array, String, Boolean },
		'HouseholdDialogs.svelte'
	);

	const baseProps = {
		modal: 'confirmJoin' as const,
		user: {
			id: 'u-join',
			name: 'Alex',
			email: 'alex@example.com',
			householdId: 'hh-self'
		},
		online: true,
		householdName: 'My Kitchen',
		householdNameInput: 'My Kitchen',
		householdNameError: '',
		members: [],
		invites: [],
		copiedInvite: '',
		joinCode: 'JOIN-CODE',
		joinCodeError: '',
		householdBusy: false,
		error: '',
		pendingUnsyncedExit: null,
		onRenameHousehold: () => {},
		onHouseholdNameInput: () => {},
		onCreateInvite: () => {},
		onCopyInvite: () => {},
		onRevokeInvite: () => {},
		onStartJoin: () => {},
		onJoinCodeInput: () => {},
		onConfirmJoin: () => {},
		onDiscardAndConfirmJoin: () => {},
		onOpenLeave: () => {},
		onLeaveHousehold: () => {},
		onDiscardAndLeave: () => {},
		onCancelUnsyncedExit: () => {},
		onExportKitchen: () => {},
		onClose: () => {}
	};

	const withOwnerHtml = render(HouseholdDialogsServer, {
		props: {
			...baseProps,
			targetHouseholdName: 'Family Kitchen',
			targetOwnerName: 'Jordan'
		}
	}).body;
	assert.match(withOwnerHtml, /Family Kitchen.*Jordan.*saved menus, and shopping list/s);

	const withNameOnlyHtml = render(HouseholdDialogsServer, {
		props: {
			...baseProps,
			targetHouseholdName: 'Family Kitchen',
			targetOwnerName: ''
		}
	}).body;
	assert.match(withNameOnlyHtml, /Family Kitchen.*saved menus, and shopping list/s);

	const genericHtml = render(HouseholdDialogsServer, {
		props: {
			...baseProps,
			targetHouseholdName: '',
			targetOwnerName: ''
		}
	}).body;
	assert.match(genericHtml, /Joining this household.*saved menus, and shopping list/s);
});

test('createPantryMergeIndex and backup merge preserve first-match consolidation, consolidate sequential backup lots, skip sample/expiring lots, and guard blank inputs', () => {
	const index = createPantryMergeIndex([
		{ id: 'sample-milk', name: 'Milk', quantity: 1, unit: 'cup', category: 'Dairy', sample: true },
		{
			id: 'expiring-milk',
			name: 'Milk',
			quantity: 1,
			unit: 'cup',
			category: 'Dairy',
			expires: '2026-12-20'
		},
		{ id: 'first-milk', name: 'Milk', quantity: 2, unit: 'cup', category: 'Dairy' },
		{ id: 'second-milk', name: 'Milk', quantity: 3, unit: 'cup', category: 'Dairy' }
	]);

	assert.equal(index.find('milk', 'pint')?.id, 'first-milk');
	assert.equal(index.find('   ', 'cup'), undefined);
	assert.equal(index.find('Milk', '   '), undefined);

	// Adding a duplicate bucket key never overwrites the first-match entry.
	index.add({ id: 'third-milk', name: 'Milk', quantity: 4, unit: 'cup', category: 'Dairy' });
	assert.equal(index.find('milk', 'cup')?.id, 'first-milk');

	// Sample and expiring lots added later are ignored by the index.
	index.add({
		id: 'sample-oats',
		name: 'Oats',
		quantity: 1,
		unit: 'cup',
		category: 'Grains',
		sample: true
	});
	index.add({
		id: 'expiring-oats',
		name: 'Oats',
		quantity: 1,
		unit: 'cup',
		category: 'Grains',
		expires: '2026-12-25'
	});
	assert.equal(index.find('oats', 'cup'), undefined);

	// First mergeable lot added later becomes discoverable.
	index.add({ id: 'live-oats', name: 'Oats', quantity: 2, unit: 'cup', category: 'Grains' });
	assert.equal(index.find('Oats', 'pint')?.id, 'live-oats');

	// End-to-end backup merge:
	// - consolidates into the first mergeable live lot when live pantry has duplicate bucket keys
	// - skips sample and expiring live/backup lots
	// - consolidates multiple backup lots of a new ingredient into the first newly pushed backup lot
	const live = createNewUserState();
	live.pantry = [
		{
			id: 'live-sample-flour',
			name: 'Flour',
			quantity: 1,
			unit: 'cup',
			category: 'Baking',
			sample: true
		},
		{
			id: 'live-expiring-flour',
			name: 'Flour',
			quantity: 1,
			unit: 'cup',
			category: 'Baking',
			expires: '2026-12-20'
		},
		{ id: 'live-flour-1', name: 'Flour', quantity: 2, unit: 'cup', category: 'Baking' },
		{ id: 'live-flour-2', name: 'Flour', quantity: 5, unit: 'cup', category: 'Baking' }
	];
	const backup = createNewUserState();
	backup.pantry = [
		{ id: 'backup-flour-add', name: 'Flour', quantity: 1, unit: 'pint', category: 'Baking' },
		{
			id: 'backup-flour-expiring',
			name: 'Flour',
			quantity: 3,
			unit: 'cup',
			category: 'Baking',
			expires: '2026-12-30'
		},
		{
			id: 'backup-flour-sample',
			name: 'Flour',
			quantity: 2,
			unit: 'cup',
			category: 'Baking',
			sample: true
		},
		{ id: 'backup-sugar-1', name: 'Sugar', quantity: 1, unit: 'cup', category: 'Baking' },
		{ id: 'backup-sugar-2', name: 'Sugar', quantity: 1, unit: 'pint', category: 'Baking' }
	];

	const merged = mergeBackupIntoLiveKitchen(live, backup, { refreshScopes: false });
	assert.equal(merged.pantry.find((item) => item.id === 'live-flour-1')?.quantity, 4);
	assert.equal(merged.pantry.find((item) => item.id === 'live-flour-2')?.quantity, 5);
	assert.equal(
		merged.pantry.some((item) => item.id === 'backup-flour-add'),
		false
	);
	assert.equal(
		merged.pantry.some((item) => item.id === 'backup-flour-expiring'),
		true
	);
	assert.equal(
		merged.pantry.some((item) => item.id === 'backup-flour-sample'),
		true
	);
	assert.equal(merged.pantry.find((item) => item.id === 'backup-sugar-1')?.quantity, 3);
	assert.equal(
		merged.pantry.some((item) => item.id === 'backup-sugar-2'),
		false
	);
});

test('createShoppingDismissalMatcher and backup merge normalize legacy dismissal keys, trim padded scopes, and handle empty or undefined scopes', () => {
	const emptyMatcher = createShoppingDismissalMatcher(undefined);
	assert.equal(
		emptyMatcher({
			name: 'Olive oil',
			unit: 'tbsp',
			sourceKey: 'recipe:pasta'
		}),
		false
	);

	const matcher = createShoppingDismissalMatcher({
		'recipe:pasta': {
			'olive oil\u0000unit:tbsp': true,
			'garlic::count': true,
			'salt::count': false as unknown as true
		},
		'recipe:empty': {}
	});

	// Legacy \u0000 separator + unit:tbsp -> volume dimension, with whitespace-padded sourceKey.
	assert.equal(
		matcher({
			name: 'Olive oil',
			unit: 'cup',
			sourceKey: '  recipe:pasta  '
		}),
		true
	);
	assert.equal(
		matcher({
			name: 'Garlic',
			unit: 'clove',
			sourceKey: 'recipe:pasta',
			requirementKey: 'garlic\u0000count'
		}),
		true
	);
	assert.equal(
		matcher({
			name: 'Salt',
			unit: 'pinch',
			sourceKey: 'recipe:pasta'
		}),
		false
	);
	assert.equal(
		matcher({
			name: 'Olive oil',
			unit: 'tbsp',
			sourceKey: 'recipe:empty'
		}),
		false
	);
	assert.equal(
		matcher({
			name: 'Olive oil',
			unit: 'tbsp',
			sourceKey: '   '
		}),
		false
	);

	const live = createNewUserState();
	live.dismissedShopping = {
		'recipe:pasta': {
			'olive oil\u0000unit:tbsp': true
		}
	};
	const backup = createNewUserState();
	backup.shopping = [
		{
			id: 'shop-dismissed-legacy',
			name: 'Olive oil',
			quantity: 2,
			unit: 'tbsp',
			checked: false,
			sourceKey: '  recipe:pasta  '
		},
		{
			id: 'shop-keep',
			name: 'Basil',
			quantity: 1,
			unit: 'bunch',
			checked: false,
			sourceKey: '  recipe:pasta  '
		}
	];

	const merged = mergeBackupIntoLiveKitchen(live, backup, { refreshScopes: false });
	assert.deepEqual(
		merged.shopping.map((item) => item.id),
		['shop-keep']
	);
});

test('mergeBackupIntoLiveKitchen scales linearly on large pantry and dismissed-shopping inputs', () => {
	const count = 500;
	const scope = 'week:2026-12-07';
	const live = createNewUserState();
	const backup = createNewUserState();
	const dismissed: Record<string, true> = {};

	for (let i = 0; i < count; i += 1) {
		live.pantry.push({
			id: `live-p-${i}`,
			name: `Live Ingredient ${i}`,
			quantity: 2,
			unit: 'cup',
			category: 'Pantry'
		});
		backup.pantry.push({
			id: `backup-p-${i}`,
			name: `Backup Ingredient ${i}`,
			quantity: 1,
			unit: 'cup',
			category: 'Pantry'
		});
		dismissed[`dismissed item ${i}::count`] = true;
		backup.shopping.push({
			id: `backup-s-${i}`,
			name: i % 2 === 0 ? `Dismissed Item ${i}` : `Keep Item ${i}`,
			quantity: 1,
			unit: 'piece',
			checked: false,
			sourceKey: scope
		});
	}
	live.dismissedShopping = { [scope]: dismissed };

	const startedAt = performance.now();
	const merged = mergeBackupIntoLiveKitchen(live, backup, { refreshScopes: false });
	const elapsedMs = performance.now() - startedAt;

	assert.equal(merged.pantry.length, count * 2);
	assert.equal(merged.shopping.length, count / 2);
	assert.ok(
		elapsedMs < 1_500,
		`Expected indexed backup merge of ${count} items to complete in <1500ms, took ${elapsedMs.toFixed(1)}ms`
	);
});

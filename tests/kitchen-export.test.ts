import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';

process.env.FLAVORITHM_DB_PATH = ':memory:';

const { createInitialState, createNewUserState, createUnhydratedState } =
	await import('../src/lib/data.ts');
const { formatRecipeQuantity } = await import('../src/lib/domain.ts');
const { createKitchenSync } = await import('../src/lib/client-sync.ts');
const { detachHouseholdStorage, readDetachedHouseholdRecovery, writePendingJournal } =
	await import('../src/lib/offline-sync.ts');
const {
	ACCOUNT_EXPORT_MAX_ATTEMPTS,
	ACCOUNT_EXPORT_TIMEOUT_MS,
	KITCHEN_EXPORT_FILENAME,
	KitchenExportError,
	exportFallbackNotice,
	exportKitchenArchive,
	exportNoticeForSource,
	fetchAccountExportPayload,
	sanitizeKitchenState
} = await import('../src/lib/kitchen-export.ts');
const backend = await import('../src/lib/server/db.ts');
const exportRoute = await import('../src/routes/api/export/+server.ts');

import type { SyncConflict } from '../src/lib/offline-sync.ts';
import type { AppState, User } from '../src/lib/types.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

const rawSyncStatusSource = readFileSync('src/lib/components/SyncStatus.svelte', 'utf8');
const syncStatusScriptEnd = rawSyncStatusSource.indexOf(
	'</script>',
	rawSyncStatusSource.indexOf('<script lang="ts">')
);
const hookedSyncStatusSource =
	rawSyncStatusSource.slice(0, syncStatusScriptEnd) +
	`\n\t(globalThis as any).__onSyncStatusInit?.({ setReview: (v: boolean) => { review = v; } });\n` +
	rawSyncStatusSource.slice(syncStatusScriptEnd);
const syncStatusServerJs = ts.transpileModule(
	compile(hookedSyncStatusSource, {
		filename: 'src/lib/components/SyncStatus.svelte',
		generate: 'server'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

function renderSyncStatusHtml(props: {
	kitchen: AppState;
	online: boolean;
	ready: boolean;
	pending: boolean;
	syncing: boolean;
	conflicts: SyncConflict[];
	detachedRecovery?: boolean;
	discardRecovery?: () => void;
	error?: string;
	review?: boolean;
}): string {
	const exports: { default?: any } = {};
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': {},
		'@lucide/svelte': iconProxy,
		'#lib/focus.ts': { busyAction: () => ({}), focusHandoff: () => ({}), focusTrap: () => ({}) },
		'#lib/motion.ts': { revealMotion: () => ({}) },
		'#lib/components/DisclosureButton.svelte': noopComponent
	};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected SyncStatus dependency ${id}`);
		},
		Map,
		Object,
		Array,
		String,
		Boolean,
		RegExp,
		__onSyncStatusInit: (api: { setReview: (v: boolean) => void }) => {
			if (props.review) api.setReview(true);
		}
	};
	sandbox.globalThis = sandbox;
	runInNewContext(syncStatusServerJs, sandbox);
	const { review: _review, ...componentProps } = props;
	return render(exports.default, {
		props: {
			...componentProps,
			retry: () => {},
			resolve: () => {},
			exportPending: () => {}
		}
	}).body;
}

function memoryStorage() {
	const values = new Map<string, string>();
	return {
		values,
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

test('online export merges provisional #121 edits staged before initial load completes onto server state', async () => {
	const user: User = {
		id: 'cook-provisional',
		name: 'Provisional Cook',
		email: 'provisional@example.test',
		householdId: 'home-provisional'
	};
	const storage = memoryStorage();
	let currentState = createNewUserState();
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
	sync.prepare(user, { newAccountBaseline: createNewUserState() });
	sync.failLoad('Could not load your kitchen.');

	const provisionalEdit = structuredClone(currentState);
	provisionalEdit.pantry.push({
		id: 'shallots',
		name: 'Shallots',
		quantity: 5,
		unit: 'piece',
		category: 'Produce'
	});
	currentState = provisionalEdit;
	sync.stage(provisionalEdit);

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
		'server-export@example.test',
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

test('exportKitchenArchive blocks unhydrated zero-pantry offline fallback downloads while allowing cached confirmed baselines and new-account guest signups', async () => {
	const user: User = {
		id: 'unhydrated-cook',
		name: 'Unhydrated Cook',
		email: 'unhydrated@example.test',
		householdId: 'unhydrated-home'
	};
	const emptyStorage = memoryStorage();
	const unhydratedState = createUnhydratedState();

	// 1. Offline signed-in session without confirmed baseline, pending edits, or quarantined entries throws instead of downloading an empty archive.
	await assert.rejects(
		() =>
			exportKitchenArchive({
				user,
				state: unhydratedState,
				online: false,
				confirmed: false,
				hasPendingSync: false,
				storage: emptyStorage,
				now: fixedNow
			}),
		(err: unknown) =>
			err instanceof KitchenExportError &&
			err.reason === 'offline' &&
			/has not loaded on this device yet/i.test(err.message)
	);

	// 2. Online signed-in session whose /api/export fails (network error / 401) while unhydrated also blocks empty fallback downloads.
	await assert.rejects(
		() =>
			exportKitchenArchive({
				user,
				state: unhydratedState,
				online: true,
				confirmed: false,
				hasPendingSync: false,
				storage: emptyStorage,
				now: fixedNow,
				fetcher: (async () => {
					throw new TypeError('Failed to fetch');
				}) as typeof fetch
			}),
		(err: unknown) =>
			err instanceof KitchenExportError &&
			err.reason === 'network-error' &&
			/retry sync before exporting/i.test(err.message)
	);

	await assert.rejects(
		() =>
			exportKitchenArchive({
				user,
				state: unhydratedState,
				online: true,
				confirmed: false,
				hasPendingSync: false,
				storage: emptyStorage,
				now: fixedNow,
				fetcher: (async () =>
					Response.json({ error: 'Authentication required' }, { status: 401 })) as typeof fetch
			}),
		(err: unknown) =>
			err instanceof KitchenExportError &&
			err.reason === 'session-expired' &&
			/expired before your kitchen loaded/i.test(err.message)
	);

	// 3. Cached confirmed baseline on device (even with zero pending edits) permits offline backup.
	const confirmedStorage = memoryStorage();
	const confirmedKitchen = createNewUserState();
	confirmedKitchen.pantry.push({
		id: 'cached-rice',
		name: 'Basmati rice',
		quantity: 3,
		unit: 'cup',
		category: 'Grains'
	});
	let liveConfirmed = structuredClone(confirmedKitchen);
	const confirmedSync = createKitchenSync({
		storage: confirmedStorage,
		getUser: () => user,
		getState: () => liveConfirmed,
		setState: (next) => {
			liveConfirmed = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => {
			throw new Error('Unused transport');
		}
	});
	confirmedSync.initialize(user, confirmedKitchen, 'etag-confirmed-1');

	const offlineConfirmedBackup = await exportKitchenArchive({
		user,
		state: createUnhydratedState(),
		online: false,
		confirmed: false,
		hasPendingSync: false,
		storage: confirmedStorage,
		now: fixedNow
	});
	assert.equal(offlineConfirmedBackup.envelope.source, 'offline');
	assert.equal(offlineConfirmedBackup.envelope.state.pantry[0]?.id, 'cached-rice');

	// 4. Offline new-account registration with staged guest items permits offline backup.
	const signupStorage = memoryStorage();
	let signupState = createNewUserState();
	const signupSync = createKitchenSync({
		storage: signupStorage,
		getUser: () => user,
		getState: () => signupState,
		setState: (next) => {
			signupState = structuredClone(next);
		},
		onStatus: () => {},
		transport: () => {
			throw new Error('Unused transport');
		}
	});
	signupSync.prepare(user, { newAccountBaseline: createNewUserState() });
	signupState = structuredClone(signupState);
	signupState.pantry.push({
		id: 'signup-chickpeas',
		name: 'Chickpeas',
		quantity: 2,
		unit: 'can',
		category: 'Canned goods'
	});
	signupSync.stage(signupState);

	const signupBackup = await exportKitchenArchive({
		user,
		state: signupState,
		online: false,
		confirmed: false,
		pendingSnapshot: signupSync.snapshot(),
		hasPendingSync: true,
		storage: signupStorage,
		now: fixedNow
	});
	assert.equal(signupBackup.envelope.source, 'offline');
	assert.equal(signupBackup.envelope.hasPendingChanges, true);
	assert.equal(signupBackup.envelope.state.pantry[0]?.id, 'signup-chickpeas');

	// 5. Hydrated session whose user cleared all collections and updated preferences exports live activeState (not stale confirmedBaseline).
	const clearedHydratedState = createUnhydratedState();
	clearedHydratedState.preferences.diet = 'Vegan';
	const hydratedClearedBackup = await exportKitchenArchive({
		user,
		state: clearedHydratedState,
		online: false,
		confirmed: true,
		hasPendingSync: false,
		storage: confirmedStorage,
		now: fixedNow
	});
	assert.equal(hydratedClearedBackup.envelope.state.pantry.length, 0);
	assert.equal(hydratedClearedBackup.envelope.state.preferences.diet, 'Vegan');

	// 6. Online export with in-memory hasPendingSync (no stored baseline or journal) still merges local edits onto serverState (#126/#121).
	const memoryPendingLocal = createNewUserState();
	memoryPendingLocal.shopping.push({
		id: 'memory-lemons',
		name: 'Lemons',
		quantity: 4,
		unit: 'piece',
		checked: false
	});
	const serverForMerge = createNewUserState();
	serverForMerge.pantry.push({
		id: 'server-tahini',
		name: 'Tahini',
		quantity: 1,
		unit: 'jar',
		category: 'Condiments'
	});
	const mergedMemoryExport = await exportKitchenArchive({
		user,
		state: memoryPendingLocal,
		online: true,
		confirmed: false,
		hasPendingSync: true,
		storage: emptyStorage,
		now: fixedNow,
		fetchAccountExport: async () => ({ user, state: serverForMerge })
	});
	assert.equal(mergedMemoryExport.envelope.source, 'account');
	assert.equal(mergedMemoryExport.envelope.hasPendingChanges, true);
	assert.equal(mergedMemoryExport.envelope.state.pantry[0]?.id, 'server-tahini');
	assert.equal(mergedMemoryExport.envelope.state.shopping[0]?.id, 'memory-lemons');
});

test('exportKitchenArchive and SyncStatus surface identity-scoped detached former-household recovery without merging into active kitchen state', async () => {
	const oldUser: User = {
		id: 'switch-export-cook',
		name: 'Switch Export Cook',
		email: 'switch-export@example.test',
		householdId: 'home-export-old'
	};
	const newUser: User = {
		...oldUser,
		householdId: 'home-export-new'
	};
	const otherUser: User = {
		id: 'other-export-cook',
		name: 'Other Cook',
		email: 'other-export@example.test',
		householdId: 'home-other-old'
	};
	const storage = memoryStorage();

	const oldBase = createNewUserState();
	oldBase.preferences.provider = 'chatgpt';
	oldBase.preferences.model = 'gpt-5';
	oldBase.preferences.chatgptAccountId = 'host-chatgpt';
	const oldLocal = structuredClone(oldBase);
	oldLocal.pantry.push({
		id: 'old-cardamom',
		name: 'Green cardamom',
		quantity: 1,
		unit: 'jar',
		category: 'Spices'
	});
	writePendingJournal(storage, {
		userId: oldUser.id,
		householdId: oldUser.householdId,
		base: oldBase,
		local: oldLocal,
		etag: 'etag-old-export',
		updatedAt: 500,
		writerId: 'writer-old'
	});
	storage.setItem(
		`flavorithm-quarantined-journal:v1:${encodeURIComponent(oldUser.id)}:${encodeURIComponent(oldUser.householdId)}:corrupt-old`,
		'{"corruptOld":1'
	);
	detachHouseholdStorage(storage, oldUser, { now: 600 });

	// Seed a foreign user's detached recovery in the same browser storage to verify userId isolation.
	storage.setItem(
		`flavorithm-quarantined-journal:v1:${encodeURIComponent(otherUser.id)}:${encodeURIComponent(otherUser.householdId)}:corrupt-other`,
		'{"corruptOther":1'
	);
	detachHouseholdStorage(storage, otherUser, { now: 650 });

	const newServerState = createNewUserState();
	newServerState.pantry.push({
		id: 'new-basmati',
		name: 'Basmati rice',
		quantity: 2,
		unit: 'bag',
		category: 'Grains'
	});

	// Online export in the new household includes detachedHouseholds separately without polluting state.
	const onlineArchive = await exportKitchenArchive({
		user: newUser,
		state: newServerState,
		online: true,
		confirmed: true,
		hasPendingSync: false,
		storage,
		now: fixedNow,
		fetchAccountExport: async () => ({ user: newUser, state: newServerState })
	});
	assert.equal(onlineArchive.envelope.source, 'account');
	assert.equal(onlineArchive.envelope.hasPendingChanges, false);
	assert.deepEqual(
		onlineArchive.envelope.state.pantry.map((item) => item.id),
		['new-basmati']
	);
	assert.equal(onlineArchive.envelope.detachedHouseholds?.length, 1);
	assert.equal(onlineArchive.envelope.detachedHouseholds?.[0]?.userId, newUser.id);
	assert.equal(onlineArchive.envelope.detachedHouseholds?.[0]?.householdId, 'home-export-old');
	assert.deepEqual(
		onlineArchive.envelope.detachedHouseholds?.[0]?.pending?.local.pantry.map((item) => item.id),
		['old-cardamom']
	);
	assert.equal(
		onlineArchive.envelope.detachedHouseholds?.[0]?.pending?.local.preferences.chatgptAccountId,
		undefined
	);
	assert.equal(onlineArchive.envelope.detachedHouseholds?.[0]?.quarantined[0]?.slot, 'corrupt-old');

	// Offline unhydrated new-household fallback still allows backing up detached former-household data.
	const unhydratedOfflineArchive = await exportKitchenArchive({
		user: newUser,
		state: createUnhydratedState(),
		online: false,
		confirmed: false,
		hasPendingSync: false,
		storage,
		now: fixedNow
	});
	assert.equal(unhydratedOfflineArchive.envelope.source, 'offline');
	assert.deepEqual(unhydratedOfflineArchive.envelope.state.pantry, []);
	assert.equal(unhydratedOfflineArchive.envelope.detachedHouseholds?.length, 1);
	assert.equal(
		unhydratedOfflineArchive.envelope.detachedHouseholds?.[0]?.householdId,
		'home-export-old'
	);

	// SyncStatus surfaces Back up my changes + Discard recovery data without showing misleading Retry sync.
	const recoveryBannerHtml = renderSyncStatusHtml({
		kitchen: newServerState,
		online: true,
		ready: true,
		pending: false,
		syncing: false,
		conflicts: [],
		detachedRecovery: true,
		discardRecovery: () => {}
	});
	assert.match(recoveryBannerHtml, /Back up my changes/);
	assert.match(recoveryBannerHtml, /Discard recovery data/);
	assert.doesNotMatch(recoveryBannerHtml, /Retry sync/);
	assert.doesNotMatch(recoveryBannerHtml, /Kitchen saved/);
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

test('detaching a ninth household retains every detached recovery entry', () => {
	const user: User = {
		id: 'recovery-retention-cook',
		name: 'Recovery Retention Cook',
		email: 'recovery-retention@example.test',
		householdId: ''
	};
	const storage = memoryStorage();
	const householdIds = Array.from({ length: 9 }, (_, index) => `home-recovery-${index + 1}`);

	for (const [index, householdId] of householdIds.entries()) {
		const former = { ...user, householdId };
		storage.setItem(
			`flavorithm-quarantined-journal:v1:${encodeURIComponent(user.id)}:${encodeURIComponent(householdId)}:corrupt`,
			`{"recovery":${index}}`
		);
		assert.ok(detachHouseholdStorage(storage, former, { now: index + 1 }));
	}

	const recoveries = readDetachedHouseholdRecovery(storage, user);
	assert.deepEqual(
		recoveries.map((entry) => entry.householdId),
		householdIds,
		'Adding a new recovery must not silently discard the oldest saved household'
	);
	assert.equal(recoveries[0]?.quarantined[0]?.raw, '{"recovery":0}');
});

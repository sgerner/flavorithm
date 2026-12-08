import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { AppState, Recipe, User } from '../src/lib/types.ts';

const tempDir = mkdtempSync(join(tmpdir(), 'flavorithm-state-writes-'));
const dbPath = join(tempDir, 'flavorithm.sqlite');
process.env.FLAVORITHM_DB_PATH = dbPath;
process.env.ORIGIN = 'https://kitchen.example.test';
process.env.FLAVORITHM_AUTH_MODE = 'local';

const backend = await import('../src/lib/server/db.ts');
const data = await import('../src/lib/data.ts');
const stateRoute = await import('../src/routes/api/state/+server.ts');
const { handle } = await import('../src/hooks.server.ts');
const { applyRecipeRating } = await import('../src/lib/recipe-detail.ts');
const { syncPendingKitchenJournal } = await import('../src/lib/offline-sync.ts');
const { appStateSchema, preferencesSchema, validateKitchenState, validateKitchenStateInPlace } =
	await import('../src/lib/state-schema.ts');

const appOrigin = 'https://kitchen.example.test';

after(() => {
	try {
		backend.getDatabase().close();
	} catch {}
	rmSync(tempDir, { recursive: true, force: true });
});

function walByteSize(): number {
	try {
		return statSync(`${dbPath}-wal`).size;
	} catch {
		return 0;
	}
}

function truncateWal(): void {
	backend.getDatabase().exec('PRAGMA wal_checkpoint(TRUNCATE);');
}

function getVersionRows(user: User): {
	household: { version: number; updated_at: number } | undefined;
	preferences: { version: number; updated_at: number } | undefined;
} {
	const db = backend.getDatabase();
	const household = db
		.prepare('SELECT version, updated_at FROM household_state WHERE household_id = ?')
		.get(user.householdId) as { version: number; updated_at: number } | undefined;
	const preferences = db
		.prepare('SELECT version, updated_at FROM user_preferences WHERE user_id = ?')
		.get(user.id) as { version: number; updated_at: number } | undefined;
	return { household, preferences };
}

async function countPreparedStatements<T>(fn: () => Promise<T> | T): Promise<{
	result: T;
	prepared: string[];
}> {
	const db = backend.getDatabase();
	const originalPrepare = db.prepare.bind(db);
	const prepared: string[] = [];
	db.prepare = ((sql: string) => {
		const normalized = sql.replace(/\s+/g, ' ').trim();
		const stmt = originalPrepare(sql);
		return new Proxy(stmt, {
			get(target, prop, receiver) {
				const value = Reflect.get(target, prop, receiver);
				if (typeof value !== 'function') return value;
				if (prop === 'get' || prop === 'all' || prop === 'run' || prop === 'iterate') {
					return (...args: unknown[]) => {
						prepared.push(normalized);
						return (value as (...params: unknown[]) => unknown).apply(target, args);
					};
				}
				return value.bind(target);
			}
		});
	}) as typeof db.prepare;
	try {
		const result = await fn();
		return { result, prepared };
	} finally {
		db.prepare = originalPrepare;
	}
}

async function putStateDirect(
	user: User,
	state: AppState,
	headers: { ifMatch?: string | null; ifNoneMatch?: string | null } = {},
	extraBody: Record<string, unknown> = {}
): Promise<Response> {
	const reqHeaders = new Headers({
		origin: appOrigin,
		'content-type': 'application/json'
	});
	if (headers.ifMatch) reqHeaders.set('if-match', headers.ifMatch);
	if (headers.ifNoneMatch) reqHeaders.set('if-none-match', headers.ifNoneMatch);
	return stateRoute.PUT({
		locals: { user },
		request: new Request(`${appOrigin}/api/state`, {
			method: 'PUT',
			headers: reqHeaders,
			body: JSON.stringify({ state, ...extraBody })
		})
	} as never);
}

async function invokeHookedPutState(
	token: string,
	state: AppState,
	ifMatch: string
): Promise<Response> {
	const url = new URL('/api/state', appOrigin);
	const request = new Request(url, {
		method: 'PUT',
		headers: {
			origin: appOrigin,
			'content-type': 'application/json',
			'if-match': ifMatch
		},
		body: JSON.stringify({ state })
	});
	const event = {
		request,
		url,
		cookies: {
			get: (name: string) => (name === 'flavorithm_session' ? token : undefined),
			set: () => undefined,
			delete: () => undefined
		},
		fetch,
		getClientAddress: () => '203.0.113.55',
		locals: { user: null as unknown, authMode: 'invalid' as const }
	};
	return handle({
		event,
		resolve: async (resolvedEvent: typeof event) => stateRoute.PUT(resolvedEvent as never)
	} as never);
}

function buildLargeKitchen(targetSharedBytes = 664_000): AppState {
	const base = data.createNewUserState();
	const template = base.recipes[0]!;
	const stepBlock = 'Simmer gently with aromatics and olive oil until rich and glossy. '.repeat(20);
	const descriptionBlock = 'Hearty family kitchen recipe with seasonal produce and herbs. '.repeat(
		18
	);
	const recipes: Recipe[] = [];
	for (let i = 0; i < 88; i += 1) {
		recipes.push({
			...structuredClone(template),
			id: `large-recipe-${i}`,
			title: `Large Kitchen Recipe ${i}`,
			description: `${descriptionBlock}(#${i})`,
			steps: Array.from({ length: 4 }, (_, s) => `Step ${s + 1} for recipe ${i}: ${stepBlock}`),
			saved: i % 2 === 0
		});
	}
	const currentSize = Buffer.byteLength(
		JSON.stringify({ pantry: base.pantry, recipes, meals: base.meals, shopping: base.shopping }),
		'utf8'
	);
	if (currentSize < targetSharedBytes) {
		const deficit = targetSharedBytes - currentSize;
		const extraDesc = 'x'.repeat(Math.min(9_000, Math.max(0, deficit)));
		recipes[recipes.length - 1] = {
			...recipes[recipes.length - 1]!,
			description: extraDesc
		};
	}
	const validated = backend.validateAppState({
		...base,
		recipes
	});
	assert.ok(validated, 'large kitchen fixture must satisfy validateAppState');
	return validated;
}

test('20 personal preference and rating saves on a ~664 KB kitchen skip household_state writes, cut WAL output, and run <= 4 prepared statements', async () => {
	const { user, token } = await backend.registerUser(
		'Large Kitchen Chef',
		'wal-pref-chef@example.test',
		'a very secure chef password'
	);
	const largeKitchen = buildLargeKitchen(664_000);
	let etag = backend.getStateEtag(user);

	const seedResponse = await putStateDirect(user, largeKitchen, { ifMatch: etag });
	assert.equal(seedResponse.status, 200);
	etag = seedResponse.headers.get('etag')!;
	assert.equal(etag, backend.getStateEtag(user));

	const sharedRow = backend
		.getDatabase()
		.prepare(
			'SELECT length(state_json) AS bytes, version, updated_at FROM household_state WHERE household_id = ?'
		)
		.get(user.householdId) as { bytes: number; version: number; updated_at: number };
	assert.ok(
		sharedRow.bytes >= 650_000 && sharedRow.bytes <= 700_000,
		`expected ~664 KB shared state_json, got ${sharedRow.bytes} bytes`
	);
	const baselineHouseholdVersion = sharedRow.version;
	const baselineHouseholdUpdatedAt = sharedRow.updated_at;
	const baselinePrefsVersion = getVersionRows(user).preferences!.version;

	truncateWal();
	assert.equal(walByteSize(), 0);

	const themes = ['nosh', 'cerberus', 'catppuccin', 'pine', 'rose'];
	let working = backend.getState(user)!;

	for (let i = 0; i < 20; i += 1) {
		working = structuredClone(working);
		working.preferences.dark = i % 2 === 0;
		working.preferences.theme = themes[i % themes.length]!;
		working.preferences.usePersonalAI = i % 3 === 0;
		working.preferences.model = i % 2 === 0 ? 'gpt-4o-mini' : 'gpt-4.1-mini';
		working.preferences.reasoning = {
			effort: i % 2 === 0 ? 'low' : 'high',
			enabled: true,
			budgetTokens: 1024 + i * 64
		};
		const ratedRecipe = working.recipes[i % 5]!;
		const nextScore = i === 19 ? undefined : (i % 5) + 1;
		working.preferences.ratings = applyRecipeRating(
			ratedRecipe,
			working.preferences.ratings,
			nextScore
		);

		const { result: response, prepared } = await countPreparedStatements(() =>
			invokeHookedPutState(token, working, etag)
		);
		assert.equal(response.status, 200);
		assert.ok(
			prepared.length <= 4,
			`expected at most 4 prepared SQLite statements for hooked PUT /api/state, got ${prepared.length}: ${JSON.stringify(prepared)}`
		);
		const nextEtag = response.headers.get('etag');
		assert.ok(nextEtag);
		assert.notEqual(nextEtag, etag);
		assert.equal(nextEtag, backend.getStateEtag(user));
		etag = nextEtag;
	}

	const walBytes = walByteSize();
	assert.equal(
		walBytes,
		82_432,
		`expected 20 preference-only saves to write 82,432 WAL bytes (zero household_state pages), got ${walBytes}`
	);

	const afterVersions = getVersionRows(user);
	assert.equal(afterVersions.household?.version, baselineHouseholdVersion);
	assert.equal(afterVersions.household?.updated_at, baselineHouseholdUpdatedAt);
	assert.equal(afterVersions.preferences?.version, baselinePrefsVersion + 20);
});

test('peer personal preference and rating saves do not cause HTTP 412 retries for shared household edits, while stale shared edits return 412', async () => {
	const aliceReg = await backend.registerUser(
		'Alice Peer',
		'alice-peer@example.test',
		'a secure password for alice'
	);
	const bobReg = await backend.registerUser(
		'Bob Peer',
		'bob-peer@example.test',
		'a secure password for bob'
	);
	const invite = backend.createHouseholdInvite(aliceReg.user);
	const bob = backend.joinHousehold(bobReg.user, invite.inviteCode);
	const alice = aliceReg.user;

	// Seed shared shopping item so both members start from the same kitchen
	const seeded = backend.getState(alice)!;
	seeded.shopping = [
		{ id: 'shop-milk', name: 'Whole milk', quantity: 1, unit: 'gallon', checked: false }
	];
	const seedRes = await putStateDirect(alice, seeded, { ifMatch: backend.getStateEtag(alice) });
	assert.equal(seedRes.status, 200);

	// Both members load the shared kitchen concurrently
	const aliceGet = await (await stateRoute.GET({ locals: { user: alice } } as never)).json();
	const aliceEtagBefore = backend.getStateEtag(alice);
	const bobGetRes = await stateRoute.GET({ locals: { user: bob } } as never);
	const bobLoaded = (await bobGetRes.json()) as {
		state: AppState;
		userId: string;
		householdId: string;
	};
	const bobEtagBefore = bobGetRes.headers.get('etag')!;
	assert.ok(bobEtagBefore);

	// Alice updates dark mode, taste settings, AI model, and rates a recipe
	const alicePersonalEdit: AppState = structuredClone(aliceGet.state);
	alicePersonalEdit.preferences.dark = true;
	alicePersonalEdit.preferences.diet = 'Mediterranean';
	alicePersonalEdit.preferences.model = 'gpt-4.1';
	alicePersonalEdit.preferences.ratings = applyRecipeRating(
		alicePersonalEdit.recipes[0]!,
		alicePersonalEdit.preferences.ratings,
		5
	);

	const { result: alicePutRes, prepared: alicePrepared } = await countPreparedStatements(() =>
		putStateDirect(alice, alicePersonalEdit, { ifMatch: aliceEtagBefore })
	);
	assert.equal(alicePutRes.status, 200);
	assert.equal(alicePrepared.length, 3);
	const aliceEtagAfterPref = alicePutRes.headers.get('etag')!;
	assert.notEqual(aliceEtagAfterPref, aliceEtagBefore);

	// Bob's ETag is unaffected because household_state.version did not change
	assert.equal(backend.getStateEtag(bob), bobEtagBefore);

	// Bob checks off a shopping item using his existing ETag via direct PUT
	const bobShoppingEdit: AppState = structuredClone(bobLoaded.state);
	bobShoppingEdit.shopping[0]!.checked = true;
	const bobPrefsBefore = getVersionRows(bob).preferences!;

	const { result: bobPutRes, prepared: bobPrepared } = await countPreparedStatements(() =>
		putStateDirect(bob, bobShoppingEdit, { ifMatch: bobEtagBefore })
	);
	assert.equal(bobPutRes.status, 200);
	assert.equal(bobPrepared.length, 3);
	assert.equal(
		getVersionRows(bob).preferences?.version,
		bobPrefsBefore.version,
		'shared-only edit must not increment user_preferences.version'
	);

	// Also verify offline-sync syncPendingKitchenJournal succeeds on first PUT when Alice toggles preferences mid-sync
	const bobLatestRes = await stateRoute.GET({ locals: { user: bob } } as never);
	const bobBase = ((await bobLatestRes.json()) as { state: AppState }).state;
	const bobBaseEtag = bobLatestRes.headers.get('etag')!;
	const bobNextLocal = structuredClone(bobBase);
	bobNextLocal.shopping.push({
		id: 'shop-bread',
		name: 'Sourdough loaf',
		quantity: 1,
		unit: 'loaf',
		checked: false
	});

	let putCalls = 0;
	let getCalls = 0;
	const syncResult = await syncPendingKitchenJournal(
		[
			{
				writerId: 'bob-tab-1',
				keys: [],
				pending: {
					userId: bob.id,
					householdId: bob.householdId,
					etag: bobBaseEtag,
					base: bobBase,
					local: bobNextLocal,
					createdAt: Date.now(),
					updatedAt: Date.now()
				}
			}
		],
		{
			identity: { userId: bob.id, householdId: bob.householdId },
			get: async () => {
				getCalls += 1;
				const res = await stateRoute.GET({ locals: { user: bob } } as never);
				const payload = (await res.json()) as {
					state: AppState;
					userId: string;
					householdId: string;
				};
				// Simulate Alice saving another personal preference right after Bob's GET and before Bob's PUT
				const aliceCurrent = backend.getState(alice)!;
				aliceCurrent.preferences.dark = false;
				const concurrentAliceRes = await putStateDirect(alice, aliceCurrent, {
					ifMatch: backend.getStateEtag(alice)
				});
				assert.equal(concurrentAliceRes.status, 200);
				return {
					state: payload.state,
					etag: res.headers.get('etag')!,
					userId: payload.userId,
					householdId: payload.householdId
				};
			},
			put: async (nextState, expectedEtag) => {
				putCalls += 1;
				const res = await putStateDirect(bob, nextState, { ifMatch: expectedEtag });
				if (!res.ok) {
					throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
				}
				const payload = (await res.json()) as { state: AppState };
				return { state: payload.state, etag: res.headers.get('etag')! };
			}
		}
	);
	assert.equal(syncResult.saved, true);
	assert.equal(getCalls, 1);
	assert.equal(putCalls, 1, 'peer personal preference save must not trigger an HTTP 412 retry');

	// Meanwhile, Alice's earlier ETag (before Bob's shared shopping edits) is stale and returns 412
	const staleRes = await putStateDirect(alice, alicePersonalEdit, {
		ifMatch: aliceEtagAfterPref
	});
	assert.equal(staleRes.status, 412);

	// Recipe ratings stay private per user
	assert.equal(backend.getState(alice)?.recipes[0]?.rating, 5);
	assert.equal(backend.getState(bob)?.recipes[0]?.rating, undefined);
});

test('idempotent PUT /api/state keeps both table versions, ETag, and WAL size unchanged', async () => {
	const { user } = await backend.registerUser(
		'Idempotent User',
		'idempotent-state@example.test',
		'a secure password for idempotent user'
	);

	// Case 1: Immediately after registration (no ratings)
	const initialState = backend.getState(user)!;
	const initialEtag = backend.getStateEtag(user);
	const initialVersions = getVersionRows(user);
	truncateWal();
	assert.equal(walByteSize(), 0);

	const { result: firstIdempotent, prepared: firstPrepared } = await countPreparedStatements(() =>
		putStateDirect(user, initialState, { ifMatch: initialEtag })
	);
	assert.equal(firstIdempotent.status, 200);
	assert.equal(firstPrepared.length, 3);
	assert.equal(firstIdempotent.headers.get('etag'), initialEtag);
	assert.deepEqual(getVersionRows(user), initialVersions);
	assert.equal(walByteSize(), 0);

	// Case 2: After populating shared items, preferences, and ratings
	const populated = structuredClone(initialState);
	populated.pantry = [
		{ id: 'chickpeas', name: 'Chickpeas', quantity: 2, unit: 'cans', category: 'Canned goods' }
	];
	populated.preferences.dark = true;
	populated.preferences.ratings = applyRecipeRating(
		populated.recipes[0]!,
		populated.preferences.ratings,
		4
	);
	const updateRes = await putStateDirect(user, populated, { ifMatch: initialEtag });
	assert.equal(updateRes.status, 200);
	const populatedEtag = updateRes.headers.get('etag')!;
	assert.notEqual(populatedEtag, initialEtag);

	const populatedVersions = getVersionRows(user);
	assert.equal(populatedVersions.household?.version, 2);
	assert.equal(populatedVersions.preferences?.version, 2);

	truncateWal();
	assert.equal(walByteSize(), 0);

	const loadedPopulated = backend.getState(user)!;
	const secondIdempotent = await putStateDirect(user, loadedPopulated, { ifMatch: populatedEtag });
	assert.equal(secondIdempotent.status, 200);
	assert.equal(secondIdempotent.headers.get('etag'), populatedEtag);
	assert.deepEqual(getVersionRows(user), populatedVersions);
	assert.equal(walByteSize(), 0);
});

test('If-None-Match: * initializes missing household_state at version 1 while preserving existing user_preferences version and precondition guards', async () => {
	const owner = await backend.registerUser(
		'Leave Owner',
		'leave-owner@example.test',
		'a secure owner password'
	);
	const member = await backend.registerUser(
		'Leave Member',
		'leave-member@example.test',
		'a secure member password'
	);

	// Advance member's user_preferences version to 3 before leaving
	let memberState = backend.getState(member.user)!;
	memberState.preferences.diet = 'Pescatarian';
	backend.saveState(member.user, memberState, {
		ifMatch: backend.getStateEtag(member.user),
		ifNoneMatch: null
	});
	memberState = backend.getState(member.user)!;
	memberState.preferences.dark = true;
	backend.saveState(member.user, memberState, {
		ifMatch: backend.getStateEtag(member.user),
		ifNoneMatch: null
	});
	assert.equal(getVersionRows(member.user).preferences?.version, 3);

	const invite = backend.createHouseholdInvite(owner.user);
	const joinedMember = backend.joinHousehold(member.user, invite.inviteCode);
	const departedMember = backend.leaveHousehold(joinedMember);
	assert.notEqual(departedMember.householdId, owner.user.householdId);

	// Simulate an uninitialized personal household_state (no household_state row, existing user_preferences at version 3)
	const db = backend.getDatabase();
	db.prepare('DELETE FROM household_state WHERE household_id = ?').run(departedMember.householdId);
	assert.equal(backend.getState(departedMember), null);
	const prefsBeforeInit = getVersionRows(departedMember).preferences!;
	assert.equal(prefsBeforeInit.version, 3);

	const initPayload: AppState = {
		...data.createNewUserState(),
		preferences: {
			...data.defaultPreferences,
			diet: 'Pescatarian',
			dark: true
		}
	};

	// Precondition errors when household_state is missing
	assert.equal((await putStateDirect(departedMember, initPayload)).status, 428);
	assert.equal(
		(await putStateDirect(departedMember, initPayload, { ifMatch: '"stale"' })).status,
		412
	);

	// Initialize with If-None-Match: *
	const { result: initRes, prepared: initPrepared } = await countPreparedStatements(() =>
		putStateDirect(departedMember, initPayload, { ifNoneMatch: '*' })
	);
	assert.equal(initRes.status, 200);
	assert.equal(initPrepared.length, 3);

	const initEtag = initRes.headers.get('etag')!;
	assert.ok(initEtag);
	assert.equal(initEtag, backend.getStateEtag(departedMember));

	const versionsAfterInit = getVersionRows(departedMember);
	assert.equal(versionsAfterInit.household?.version, 1);
	assert.equal(
		versionsAfterInit.preferences?.version,
		3,
		'unchanged user_preferences row must keep version 3 during household_state initialization'
	);
	assert.equal(versionsAfterInit.preferences?.updated_at, prefsBeforeInit.updated_at);

	// Subsequent If-None-Match: * fails with 412 now that household_state exists
	assert.equal(
		(await putStateDirect(departedMember, initPayload, { ifNoneMatch: '*' })).status,
		412
	);

	// Also verify missing user_preferences row inserts at version 1
	db.prepare('DELETE FROM user_preferences WHERE user_id = ?').run(departedMember.id);
	const afterMissingPrefsEtag = backend.getStateEtag(departedMember);
	const recreatePrefsRes = await putStateDirect(departedMember, initPayload, {
		ifMatch: afterMissingPrefsEtag
	});
	assert.equal(recreatePrefsRes.status, 200);
	assert.equal(recreatePrefsRes.headers.get('etag'), backend.getStateEtag(departedMember));
	assert.equal(getVersionRows(departedMember).preferences?.version, 1);
	assert.equal(getVersionRows(departedMember).household?.version, 1);

	// Preserve 409 for stale household on User object and 401 for missing user
	assert.throws(
		() => backend.saveState(joinedMember, initPayload, { ifMatch: initEtag, ifNoneMatch: null }),
		{ status: 409 }
	);
	assert.throws(
		() =>
			backend.saveState({ ...departedMember, id: 'nonexistent-user-id' }, initPayload, {
				ifMatch: initEtag,
				ifNoneMatch: null
			}),
		{ status: 401 }
	);
});

test('recipe source and sourceName edits update household_state without touching user_preferences and skip writes on unchanged repeats', async () => {
	const { user } = await backend.registerUser(
		'Attribution Chef',
		'attribution-writes@example.test',
		'a very secure attribution password'
	);
	let etag = backend.getStateEtag(user);
	const initial = structuredClone(backend.getState(user)!);
	const baselinePrefs = getVersionRows(user).preferences!;
	const baselineHousehold = getVersionRows(user).household!;

	// 1. Add sourceName + source to first recipe -> household_state increments, user_preferences untouched.
	initial.recipes[0] = {
		...initial.recipes[0]!,
		sourceName: 'Grandma',
		source: 'https://recipes.example.com/grandmas-soup'
	};
	const addRes = await putStateDirect(user, initial, { ifMatch: etag });
	assert.equal(addRes.status, 200);
	etag = addRes.headers.get('etag')!;
	assert.equal(getVersionRows(user).household?.version, baselineHousehold.version + 1);
	assert.equal(getVersionRows(user).preferences?.version, baselinePrefs.version);
	assert.equal(backend.getState(user)?.recipes[0]?.sourceName, 'Grandma');
	assert.equal(
		backend.getState(user)?.recipes[0]?.source,
		'https://recipes.example.com/grandmas-soup'
	);

	// 2. Identical save with sourceName + source skips both table writes.
	const repeatRes = await putStateDirect(user, initial, { ifMatch: etag });
	assert.equal(repeatRes.status, 200);
	assert.equal(repeatRes.headers.get('etag'), etag);
	assert.equal(getVersionRows(user).household?.version, baselineHousehold.version + 1);
	assert.equal(getVersionRows(user).preferences?.version, baselinePrefs.version);

	// 3. Clearing sourceName and source updates household_state cleanly.
	const cleared = structuredClone(initial);
	delete cleared.recipes[0]!.sourceName;
	delete cleared.recipes[0]!.source;
	const clearRes = await putStateDirect(user, cleared, { ifMatch: etag });
	assert.equal(clearRes.status, 200);
	assert.equal(getVersionRows(user).household?.version, baselineHousehold.version + 2);
	assert.equal(backend.getState(user)?.recipes[0]?.sourceName, undefined);
	assert.equal(backend.getState(user)?.recipes[0]?.source, undefined);
});

test('PUT /api/state persists restock baselines, shopping categories, and scoped floors deterministically and skips identical ETag rewrites', async () => {
	const { user } = await backend.registerUser(
		'Restock ETag Tester',
		`restock-etag-${Date.now()}@example.test`,
		'correct-horse-battery-staple'
	);
	const initialEtag = backend.getStateEtag(user);
	const payload: AppState = {
		...data.createNewUserState(),
		pantry: [
			{
				id: 'p-pasta',
				name: 'pasta',
				quantity: 0,
				unit: 'g',
				category: 'Grains',
				restockQuantity: 500
			}
		],
		shopping: [
			{
				id: 's-chickpeas',
				name: 'chickpeas',
				quantity: 1,
				unit: 'can (15 oz)',
				checked: false,
				category: 'Canned goods'
			},
			{
				id: 's-week-broth',
				name: 'broth',
				quantity: 500,
				unit: 'ml',
				checked: false,
				category: 'Canned goods',
				sourceKey: 'week:2026-10-19',
				restockQuantity: 500,
				restockUnit: 'ml'
			}
		]
	};

	const firstRes = await putStateDirect(user, payload, { ifMatch: initialEtag });
	assert.equal(firstRes.status, 200);
	const savedEtag = firstRes.headers.get('etag')!;
	const vAfterFirst = getVersionRows(user).household?.version;

	// Re-sending the exact state skips household_state write and keeps identical ETag & version
	const secondRes = await putStateDirect(user, structuredClone(payload), { ifMatch: savedEtag });
	assert.equal(secondRes.status, 200);
	assert.equal(secondRes.headers.get('etag'), savedEtag);
	assert.equal(getVersionRows(user).household?.version, vAfterFirst);

	const loaded = backend.getState(user)!;
	assert.deepEqual(loaded.pantry, payload.pantry);
	assert.deepEqual(loaded.shopping, payload.shopping);
});

test('PUT /api/state validates once in place, skips preferences re-parse and pre-412 serialization, and preserves 400-before-412 precedence', async () => {
	const { user } = await backend.registerUser(
		'Prevalidated Chef',
		'prevalidated-chef@example.test',
		'a very secure prevalidated password'
	);
	const initialState = backend.getState(user)!;
	let etag = backend.getStateEtag(user);

	// 1. validateKitchenStateInPlace returns canonical objects without cloning, while validateKitchenState clones.
	const canonicalInput = structuredClone(initialState);
	assert.equal(validateKitchenStateInPlace(canonicalInput), canonicalInput);
	const clonedOutput = validateKitchenState(canonicalInput);
	assert.ok(clonedOutput);
	assert.notEqual(clonedOutput, canonicalInput);

	// 2. Normal PUT /api/state validates appStateSchema once and skips preferencesSchema.safeParse.
	const nextState = structuredClone(initialState);
	nextState.preferences.dark = !initialState.preferences.dark;
	const originalAppSafeParse = appStateSchema.safeParse;
	const originalPrefsSafeParse = preferencesSchema.safeParse;
	let appSafeParseCalls = 0;
	let prefsSafeParseCalls = 0;
	appStateSchema.safeParse = ((...args: Parameters<typeof originalAppSafeParse>) => {
		appSafeParseCalls += 1;
		return originalAppSafeParse.apply(appStateSchema, args);
	}) as typeof appStateSchema.safeParse;
	preferencesSchema.safeParse = ((...args: Parameters<typeof originalPrefsSafeParse>) => {
		prefsSafeParseCalls += 1;
		return originalPrefsSafeParse.apply(preferencesSchema, args);
	}) as typeof preferencesSchema.safeParse;
	try {
		const { result: okRes, prepared } = await countPreparedStatements(() =>
			putStateDirect(user, nextState, { ifMatch: etag })
		);
		assert.equal(okRes.status, 200);
		assert.equal(prepared.length, 3);
		assert.equal(appSafeParseCalls, 1, 'normal PUT /api/state must validate state only once');
		assert.equal(
			prefsSafeParseCalls,
			0,
			'normal PUT /api/state must skip redundant preferencesSchema.safeParse'
		);
		etag = okRes.headers.get('etag')!;
	} finally {
		appStateSchema.safeParse = originalAppSafeParse;
		preferencesSchema.safeParse = originalPrefsSafeParse;
	}

	// 3. Invalid body.state with stale or missing If-Match returns HTTP 400 before touching SQLite.
	const invalidState = {
		...structuredClone(nextState),
		pantry: 'not-an-array'
	} as unknown as AppState;
	for (const headers of [{ ifMatch: '"stale-etag"' }, {}]) {
		const { result: badRes, prepared } = await countPreparedStatements(() =>
			putStateDirect(user, invalidState, headers)
		);
		assert.equal(badRes.status, 400);
		assert.equal(prepared.length, 0, 'invalid state must fail 400 before opening a DB transaction');
	}

	// 4. Valid body.state with stale If-Match returns HTTP 412 without mapping sharedRecipes or calling JSON.stringify on state.
	const conflictState = structuredClone(nextState);
	conflictState.preferences.maxTime = 60;
	const conflictRequestBody = JSON.stringify({ state: conflictState });
	const originalJsonStringify = JSON.stringify;
	const originalAppSafeParse2 = appStateSchema.safeParse;
	const originalPrefsSafeParse2 = preferencesSchema.safeParse;
	let conflictAppCalls = 0;
	let conflictPrefsCalls = 0;
	let kitchenStringifyCalls = 0;
	appStateSchema.safeParse = ((...args: Parameters<typeof originalAppSafeParse2>) => {
		conflictAppCalls += 1;
		return originalAppSafeParse2.apply(appStateSchema, args);
	}) as typeof appStateSchema.safeParse;
	preferencesSchema.safeParse = ((...args: Parameters<typeof originalPrefsSafeParse2>) => {
		conflictPrefsCalls += 1;
		return originalPrefsSafeParse2.apply(preferencesSchema, args);
	}) as typeof preferencesSchema.safeParse;
	JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
		if (value && typeof value === 'object' && ('recipes' in value || 'diet' in value)) {
			kitchenStringifyCalls += 1;
		}
		return originalJsonStringify(value, ...(rest as [never, never]));
	}) as typeof JSON.stringify;
	try {
		const { result: conflictRes, prepared } = await countPreparedStatements(() =>
			stateRoute.PUT({
				locals: { user },
				request: new Request(`${appOrigin}/api/state`, {
					method: 'PUT',
					headers: {
						origin: appOrigin,
						'content-type': 'application/json',
						'if-match': '"stale-etag"'
					},
					body: conflictRequestBody
				})
			} as never)
		);
		assert.equal(conflictRes.status, 412);
		assert.equal(prepared.length, 1, 'stale 412 conflict must only run readStateVersions');
		assert.equal(conflictAppCalls, 1, 'stale 412 conflict must validate state only once');
		assert.equal(conflictPrefsCalls, 0, 'stale 412 conflict must skip preferencesSchema.safeParse');
		assert.equal(
			kitchenStringifyCalls,
			0,
			'stale 412 conflict must skip JSON.stringify of shared and personal payloads'
		);
	} finally {
		JSON.stringify = originalJsonStringify;
		appStateSchema.safeParse = originalAppSafeParse2;
		preferencesSchema.safeParse = originalPrefsSafeParse2;
	}

	// 5. Single-use prevalidated token: mutating and re-saving the same object re-validates on the second call.
	const reusable = structuredClone(nextState);
	const prevalidated = backend.validateAppStateForSave(reusable);
	assert.equal(prevalidated, reusable);
	const firstDirect = backend.saveStateWithEtag(user, prevalidated!, {
		ifMatch: etag,
		ifNoneMatch: null
	});
	etag = firstDirect.etag;

	const originalAppSafeParse3 = appStateSchema.safeParse;
	let secondSaveAppCalls = 0;
	appStateSchema.safeParse = ((...args: Parameters<typeof originalAppSafeParse3>) => {
		secondSaveAppCalls += 1;
		return originalAppSafeParse3.apply(appStateSchema, args);
	}) as typeof appStateSchema.safeParse;
	try {
		prevalidated!.preferences.theme = '  cerberus  ';
		const secondDirect = backend.saveStateWithEtag(user, prevalidated!, {
			ifMatch: etag,
			ifNoneMatch: null
		});
		assert.equal(
			secondSaveAppCalls,
			1,
			'reusing an already-consumed prevalidated object must re-validate on subsequent save'
		);
		assert.equal(secondDirect.state.preferences.theme, 'cerberus');
	} finally {
		appStateSchema.safeParse = originalAppSafeParse3;
	}
});

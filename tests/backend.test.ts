import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { test } from 'node:test';
import { IDENTITY_MISMATCH_CODE } from '../src/lib/identity-headers.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const backendModulePath: string = '../src/lib/server/db.ts';
const backend = await import(backendModulePath);
const dataModulePath: string = '../src/lib/data.ts';
const data = await import(dataModulePath);
const exportRouteModulePath: string = '../src/routes/api/export/+server.ts';
const exportRoute = await import(exportRouteModulePath);

test('accounts, shared household state, invites and owner-safe leave', async () => {
	const alice = await backend.registerUser(
		'Alice Example',
		'alice@example.com',
		'correct horse battery'
	);
	const bob = await backend.registerUser(
		'Bob Example',
		'bob@example.com',
		'another secure password'
	);
	for (const account of [alice, bob]) {
		const initial = backend.getState(account.user);
		assert.ok(initial);
		assert.equal(initial.recipes.length, data.seedRecipes.length);
		assert.deepEqual(initial.pantry, []);
		assert.deepEqual(initial.meals, []);
		assert.deepEqual(initial.shopping, []);
		assert.deepEqual(initial.preferences, data.defaultPreferences);
	}

	assert.equal(backend.getUserFromSession(alice.token)?.id, alice.user.id);
	await assert.rejects(() => backend.loginUser('alice@example.com', 'wrong password'), {
		status: 401
	});
	assert.equal(
		(await backend.loginUser('alice@example.com', 'correct horse battery')).user.id,
		alice.user.id
	);

	const state = {
		pantry: [{ id: 'rice', name: 'Rice', quantity: 2, unit: 'cups', category: 'Grains' }],
		recipes: [],
		meals: [],
		shopping: [],
		preferences: {
			...data.defaultPreferences,
			diet: 'Vegetarian',
			cuisines: ['Japanese'],
			onboardingStatus: 'completed'
		}
	};
	assert.throws(() => backend.saveState(alice.user, state, { ifMatch: null, ifNoneMatch: null }), {
		status: 428
	});
	backend.saveState(alice.user, state, {
		ifMatch: backend.getStateEtag(alice.user),
		ifNoneMatch: null
	});
	assert.throws(() => backend.saveState(alice.user, state, { ifMatch: null, ifNoneMatch: '*' }), {
		status: 412
	});
	assert.throws(() => backend.saveState(alice.user, state, { ifMatch: null, ifNoneMatch: null }), {
		status: 428
	});
	const invite = backend.createHouseholdInvite(alice.user);
	const bobAfterJoin = backend.joinHousehold(bob.user, invite.inviteCode);
	assert.throws(() => backend.joinHousehold(alice.user, invite.inviteCode), { status: 400 });
	assert.equal(bobAfterJoin.householdId, alice.user.householdId);
	assert.equal(backend.listHouseholdMembers(bobAfterJoin).length, 2);
	assert.deepEqual(backend.getState(bobAfterJoin)?.preferences, data.defaultPreferences);
	assert.equal(backend.getState(bobAfterJoin)?.pantry[0]?.name, 'Rice');
	assert.deepEqual(backend.getState(alice.user)?.preferences.cuisines, ['Japanese']);
	assert.equal(backend.getState(alice.user)?.preferences.onboardingStatus, 'completed');

	const bobState = {
		...backend.getState(bobAfterJoin)!,
		pantry: [{ ...state.pantry[0], quantity: 4 }]
	};
	const staleAliceTag = backend.getStateEtag(alice.user);
	backend.saveState(bobAfterJoin, bobState, {
		ifMatch: backend.getStateEtag(bobAfterJoin),
		ifNoneMatch: null
	});
	assert.equal(backend.getState(alice.user)?.pantry[0]?.quantity, 4);
	assert.equal(backend.getState(alice.user)?.preferences.diet, 'Vegetarian');
	assert.throws(
		() => backend.saveState(alice.user, state, { ifMatch: staleAliceTag, ifNoneMatch: null }),
		{ status: 412 }
	);

	const aliceAfterLeave = backend.leaveHousehold(alice.user);
	assert.notEqual(aliceAfterLeave.householdId, bobAfterJoin.householdId);
	const alicePersonalState = backend.getState(aliceAfterLeave);
	assert.ok(alicePersonalState);
	assert.equal(alicePersonalState.recipes.length, data.seedRecipes.length);
	assert.equal(
		alicePersonalState.recipes.every((recipe: { saved?: boolean }) => recipe.saved === false),
		true
	);
	assert.deepEqual(alicePersonalState.pantry, []);
	assert.deepEqual(alicePersonalState.meals, []);
	assert.deepEqual(alicePersonalState.shopping, []);
	assert.equal(alicePersonalState.preferences.diet, 'Vegetarian');
	assert.deepEqual(alicePersonalState.preferences.cuisines, ['Japanese']);
	assert.deepEqual(
		backend
			.listHouseholdMembers(bobAfterJoin)
			.map(({ id, role }: { id: string; role: 'owner' | 'member' }) => ({ id, role })),
		[{ id: bobAfterJoin.id, role: 'owner' }]
	);
	assert.throws(() => backend.leaveHousehold(bobAfterJoin), { status: 400 });
	assert.throws(() => backend.leaveHousehold(aliceAfterLeave), { status: 400 });
	assert.equal(backend.listHouseholdMembers(bobAfterJoin).length, 1);
	assert.equal(backend.getState(bobAfterJoin)?.pantry[0]?.quantity, 4);
	assert.equal(backend.getState(aliceAfterLeave)?.recipes.length, data.seedRecipes.length);
	assert.equal(backend.getUserFromSession(alice.token)?.householdId, aliceAfterLeave.householdId);
});

test('populated solo kitchens require confirmation before joinHousehold replaces state or consumes invites', async () => {
	const host = await backend.registerUser(
		'Host Kitchen',
		'host-join-guard@example.com',
		'a secure host password'
	);
	const hostState = backend.getState(host.user)!;
	hostState.pantry = [
		{ id: 'host-olive-oil', name: 'Olive oil', quantity: 1, unit: 'bottle', category: 'Oils' }
	];
	backend.saveState(host.user, hostState, {
		ifMatch: backend.getStateEtag(host.user),
		ifNoneMatch: null
	});

	const populatedCases: Array<{ label: string; mutate: (state: any) => void }> = [
		{
			label: 'pantry stock',
			mutate: (state) => {
				state.pantry = [
					{ id: 'beans', name: 'Black beans', quantity: 2, unit: 'cans', category: 'Canned goods' }
				];
			}
		},
		{
			label: 'planned meal',
			mutate: (state) => {
				state.meals = [
					{
						id: 'meal-1',
						date: '2026-11-22',
						slot: 'Dinner',
						recipeId: state.recipes[0].id,
						servings: 2
					}
				];
			}
		},
		{
			label: 'shopping item',
			mutate: (state) => {
				state.shopping = [
					{ id: 'shop-1', name: 'Lemons', quantity: 3, unit: 'whole', checked: false }
				];
			}
		},
		{
			label: 'saved starter recipe',
			mutate: (state) => {
				state.recipes[0].saved = true;
			}
		},
		{
			label: 'custom recipe',
			mutate: (state) => {
				state.recipes.push({
					...state.recipes[0],
					id: 'custom-family-stew',
					title: 'Family Stew',
					saved: false
				});
			}
		}
	];

	const db = backend.getDatabase();
	for (const [index, entry] of populatedCases.entries()) {
		const solo = await backend.registerUser(
			`Solo ${index}`,
			`solo-guard-${index}@example.com`,
			'a secure solo password'
		);
		const oldHouseholdId = solo.user.householdId;
		const soloState = backend.getState(solo.user)!;
		entry.mutate(soloState);
		backend.saveState(solo.user, soloState, {
			ifMatch: backend.getStateEtag(solo.user),
			ifNoneMatch: null
		});

		const invite = backend.createHouseholdInvite(host.user);
		assert.throws(
			() => backend.joinHousehold(solo.user, 'invalid-invite-code'),
			{ status: 400 },
			`invalid invite fails with 400 before confirmation check (${entry.label})`
		);
		assert.throws(
			() => backend.joinHousehold(solo.user, invite.inviteCode),
			{ status: 409, code: 'confirm_replace' },
			`unconfirmed join rejected with 409 for ${entry.label}`
		);

		const inviteRow = db
			.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
			.get(invite.inviteId) as { uses_remaining: number } | undefined;
		assert.equal(inviteRow?.uses_remaining, 1, `invite stays unconsumed for ${entry.label}`);
		assert.ok(
			db.prepare('SELECT 1 FROM household_state WHERE household_id = ?').get(oldHouseholdId),
			`solo household_state preserved when unconfirmed for ${entry.label}`
		);

		const joined = backend.joinHousehold(solo.user, invite.inviteCode, { confirmReplace: true });
		assert.equal(joined.householdId, host.user.householdId);
		assert.equal(backend.getState(joined)?.pantry[0]?.name, 'Olive oil');
		const usedInviteRow = db
			.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
			.get(invite.inviteId) as { uses_remaining: number } | undefined;
		assert.equal(usedInviteRow?.uses_remaining, 0);
	}
});

test('state validation rejects malformed values and registration enforces the UI password minimum', async () => {
	assert.equal(backend.validateAppState({ pantry: 'free text' }), null);
	assert.equal(
		backend.validateAppState({
			pantry: [],
			recipes: [],
			meals: [],
			shopping: [],
			preferences: {
				diet: '',
				allergies: '',
				maxTime: Number.NaN,
				complexity: '',
				theme: '',
				dark: false,
				provider: '',
				model: ''
			}
		}),
		null
	);
	await assert.rejects(
		() => backend.registerUser('Short Password', 'short@example.com', 'too-short'),
		{ status: 400 }
	);

	const valid2000 = backend.validateAppState({
		pantry: [],
		recipes: [],
		meals: [],
		shopping: [],
		preferences: { ...data.defaultPreferences, allergies: 'a'.repeat(2_000) }
	});
	assert.equal(valid2000?.preferences.allergies.length, 2_000);
	assert.equal(
		backend.validateAppState({
			pantry: [],
			recipes: [],
			meals: [],
			shopping: [],
			preferences: { ...data.defaultPreferences, allergies: 'a'.repeat(2_001) }
		}),
		null
	);

	const legacyUser = await backend.registerUser(
		'Legacy Example',
		'legacy-prefs@example.com',
		'a secure legacy password'
	);
	const legacyAllergies = `${'peanuts 🥜, shellfish, '.repeat(75)}tail-marker`;
	assert.ok(legacyAllergies.length > 500 && legacyAllergies.length <= 2_000);
	backend
		.getDatabase()
		.prepare('UPDATE user_preferences SET preferences_json = ? WHERE user_id = ?')
		.run(
			JSON.stringify({
				...data.defaultPreferences,
				diet: 'Gluten-Free',
				allergies: legacyAllergies
			}),
			legacyUser.user.id
		);
	const loadedLegacy = backend.getState(legacyUser.user);
	assert.ok(loadedLegacy);
	assert.equal(loadedLegacy.preferences.diet, 'Gluten-Free');
	assert.equal(loadedLegacy.preferences.allergies, legacyAllergies);

	const validatedLegacy = backend.validateAppState({
		...loadedLegacy,
		pantry: [{ id: 'rice', name: 'Rice', quantity: 2, unit: 'cup', category: 'Grains' }]
	});
	assert.ok(validatedLegacy);
	backend.saveState(legacyUser.user, validatedLegacy, {
		ifMatch: backend.getStateEtag(legacyUser.user),
		ifNoneMatch: null
	});
	const roundTrippedLegacy = backend.getState(legacyUser.user);
	assert.equal(roundTrippedLegacy?.preferences.diet, 'Gluten-Free');
	assert.equal(roundTrippedLegacy?.preferences.allergies, legacyAllergies);
	assert.equal(roundTrippedLegacy?.pantry[0]?.name, 'Rice');
});

test('account deletion confirms the password and preserves a shared household for remaining members', async () => {
	const owner = await backend.registerUser(
		'Dana Example',
		'dana@example.com',
		'very secure password'
	);
	const member = await backend.registerUser(
		'Eli Example',
		'eli@example.com',
		'another secure password'
	);
	const state = {
		pantry: [{ id: 'oats', name: 'Oats', quantity: 1, unit: 'bag', category: 'Grains' }],
		recipes: [],
		meals: [],
		shopping: [],
		preferences: data.defaultPreferences
	};
	backend.saveState(owner.user, state, {
		ifMatch: backend.getStateEtag(owner.user),
		ifNoneMatch: null
	});
	const invite = backend.createHouseholdInvite(owner.user);
	const memberAfterJoin = backend.joinHousehold(member.user, invite.inviteCode);

	await assert.rejects(() => backend.deleteUserAccount(owner.user.id, 'incorrect password'), {
		status: 401
	});
	await backend.deleteUserAccount(owner.user.id, 'very secure password');
	assert.equal(backend.getUserFromSession(owner.token), null);
	assert.equal(backend.listHouseholdMembers(memberAfterJoin).length, 1);
	assert.equal(backend.getState(memberAfterJoin)?.pantry[0]?.name, 'Oats');
	assert.equal(backend.getState(memberAfterJoin)?.preferences.diet, data.defaultPreferences.diet);

	const db = backend.getDatabase();
	assert.equal(
		(
			db
				.prepare('SELECT owner_id FROM households WHERE id = ?')
				.get(memberAfterJoin.householdId) as { owner_id: string | null } | undefined
		)?.owner_id,
		memberAfterJoin.id
	);
	await backend.deleteUserAccount(memberAfterJoin.id, 'another secure password');
	assert.equal(backend.getUserFromSession(member.token), null);
	assert.equal(
		db.prepare('SELECT 1 FROM households WHERE id = ?').get(memberAfterJoin.householdId),
		undefined
	);
	assert.equal(
		db
			.prepare('SELECT 1 FROM household_state WHERE household_id = ?')
			.get(memberAfterJoin.householdId),
		undefined
	);
});

test('recipe ratings stay private to each user in a shared household', async () => {
	const owner = await backend.registerUser(
		'Faye Example',
		'faye@example.com',
		'a secure owner password'
	);
	const member = await backend.registerUser(
		'Gus Example',
		'gus@example.com',
		'a secure member password'
	);
	const recipe = {
		id: 'shared-recipe',
		title: 'Shared recipe',
		description: '',
		image: '',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Test',
		tags: [],
		ingredients: [],
		steps: [],
		nutrition: {
			calories: 1,
			fat: 0,
			saturatedFat: 0,
			sodium: 0,
			carbs: 0,
			fiber: 0,
			sugar: 0,
			protein: 0
		},
		rating: 5
	};
	const state = {
		pantry: [],
		recipes: [recipe],
		meals: [],
		shopping: [],
		preferences: data.defaultPreferences
	};
	backend.saveState(owner.user, state, {
		ifMatch: backend.getStateEtag(owner.user),
		ifNoneMatch: null
	});
	const invite = backend.createHouseholdInvite(owner.user);
	const memberAfterJoin = backend.joinHousehold(member.user, invite.inviteCode);
	assert.equal(backend.getState(owner.user)?.recipes[0]?.rating, 5);
	assert.equal(backend.getState(memberAfterJoin)?.recipes[0]?.rating, undefined);

	const memberState = backend.getState(memberAfterJoin)!;
	memberState.recipes[0]!.rating = 2;
	backend.saveState(memberAfterJoin, memberState, {
		ifMatch: backend.getStateEtag(memberAfterJoin),
		ifNoneMatch: null
	});
	assert.equal(backend.getState(owner.user)?.recipes[0]?.rating, 5);
	assert.equal(backend.getState(memberAfterJoin)?.recipes[0]?.rating, 2);
});

test('password recovery tokens are hashed, one-use, expiring, and revoke old sessions', async () => {
	const account = await backend.registerUser(
		'Hana Example',
		'hana@example.com',
		'current secure password'
	);
	assert.equal(await backend.issuePasswordReset('missing@example.com'), null);
	const oldToken = (await backend.issuePasswordReset(account.user.email))!;
	assert.notEqual(oldToken.token, oldToken.email);
	const reset = (await backend.issuePasswordReset(account.user.email))!;
	await assert.rejects(() => backend.resetUserPassword(oldToken.token, 'another secure password'), {
		status: 400
	});

	let endpoint = '';
	let sentBody: Record<string, unknown> | undefined;
	const delivered = await backend.sendPasswordResetEmail(
		reset.email,
		`https://flavorithm.example/?source=mail&reset=${reset.token}`,
		'test-api-key',
		'Flavorithm <kitchen@example.com>',
		async (input: RequestInfo | URL, init?: RequestInit) => {
			endpoint = String(input);
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-api-key');
			sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(null, { status: 202 });
		}
	);
	assert.equal(delivered, true);
	assert.equal(endpoint, 'https://api.resend.com/emails');
	assert.deepEqual(sentBody?.to, [account.user.email]);
	assert.match(String(sentBody?.html), /source=mail&amp;reset=/);

	await backend.resetUserPassword(reset.token, 'replacement secure password');
	assert.equal(backend.getUserFromSession(account.token), null);
	await assert.rejects(() => backend.loginUser(account.user.email, 'current secure password'), {
		status: 401
	});
	assert.equal(
		(await backend.loginUser(account.user.email, 'replacement secure password')).user.id,
		account.user.id
	);
	await assert.rejects(() => backend.resetUserPassword(reset.token, 'third secure password'), {
		status: 400
	});

	const expired = (await backend.issuePasswordReset(account.user.email))!;
	const now = Date.now;
	Date.now = () => now() + 60 * 60 * 1000 + 1;
	try {
		await assert.rejects(() => backend.resetUserPassword(expired.token, 'fourth secure password'), {
			status: 400
		});
	} finally {
		Date.now = now;
	}
});

test('shared recipes reject executable links and non-positive serving counts', () => {
	const initial = data.createInitialState();
	initial.recipes[0].source = 'javascript:alert(1)';
	assert.equal(backend.validateAppState(initial), null);
	delete initial.recipes[0].source;
	initial.recipes[0].servings = 0;
	assert.equal(backend.validateAppState(initial), null);
});

test('import estimates survive household storage, with bounded notes', async () => {
	const account = await backend.registerUser(
		'Importer',
		'importer@example.com',
		'correct horse battery'
	);
	const state = backend.getState(account.user)!;
	state.recipes[0].importNotes = [
		'Servings estimated at two.',
		'Missing cooking steps were generated.'
	];
	state.recipes[0].provenance = 'web-import';
	state.recipes[1].provenance = 'ai-generated';
	state.recipes[2].provenance = 'manual';
	backend.saveState(account.user, state, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});
	const saved = backend.getState(account.user)!;
	assert.deepEqual(saved.recipes[0].importNotes, state.recipes[0].importNotes);
	assert.equal(saved.recipes[0].provenance, 'web-import');
	assert.equal(saved.recipes[1].provenance, 'ai-generated');
	assert.equal(saved.recipes[2].provenance, 'manual');

	const exportedResponse = await exportRoute.GET({ locals: { user: account.user } } as never);
	const exported = (await exportedResponse.json()) as { state: typeof state };
	assert.equal(exported.state.recipes[0].provenance, 'web-import');
	assert.equal(exported.state.recipes[1].provenance, 'ai-generated');
	assert.equal(exported.state.recipes[2].provenance, 'manual');
	assert.deepEqual(exported.state.recipes[0].importNotes, state.recipes[0].importNotes);

	const invalid = structuredClone(state);
	invalid.recipes[0].importNotes = Array.from({ length: 31 }, () => 'Estimate');
	assert.equal(backend.validateAppState(invalid), null);
	const invalidProvenance = structuredClone(state);
	invalidProvenance.recipes[0].provenance = 'unknown';
	assert.equal(backend.validateAppState(invalidProvenance), null);
});

test('reasoning preferences survive persistence and reject invalid budgets', async () => {
	const account = await backend.registerUser(
		'Reasoning Test',
		'reasoning-settings@example.com',
		'a secure test password'
	);
	const state = backend.getState(account.user);
	state.preferences.reasoning = { effort: 'high', enabled: true, budgetTokens: 2048 };
	backend.saveState(account.user, state, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});
	assert.deepEqual(
		backend.getState(account.user).preferences.reasoning,
		state.preferences.reasoning
	);
	state.preferences.reasoning.budgetTokens = -1;
	assert.equal(backend.validateAppState(state), null);
});

test('all foreign keys have unconditional leading indexes and auth/household queries avoid table scans', async () => {
	await import('../src/lib/server/oauth-storage.ts');
	await import('../src/lib/server/host-ai.ts');
	await import('../src/lib/server/recipe-covers.ts');
	const database = backend.getDatabase();

	const tables = (
		database
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
			)
			.all() as Array<{ name: string }>
	).map((row) => row.name);
	assert.equal(tables.length, 17);

	let foreignKeyCount = 0;
	for (const table of tables) {
		const foreignKeys = database.prepare(`PRAGMA foreign_key_list("${table}")`).all() as Array<{
			id: number;
			seq: number;
			table: string;
			from: string;
			to: string;
		}>;
		const indexes = database.prepare(`PRAGMA index_list("${table}")`).all() as Array<{
			name: string;
			partial: number;
		}>;
		for (const fk of foreignKeys) {
			foreignKeyCount += 1;
			assert.equal(fk.seq, 0, `Expected single-column foreign key on ${table}.${fk.from}`);
			const hasLeadingUnconditionalIndex = indexes.some((index) => {
				if (index.partial !== 0) return false;
				const columns = database.prepare(`PRAGMA index_info("${index.name}")`).all() as Array<{
					seqno: number;
					name: string | null;
				}>;
				return columns.some((column) => column.seqno === 0 && column.name === fk.from);
			});
			assert.equal(
				hasLeadingUnconditionalIndex,
				true,
				`Expected unconditional leading index on ${table}.${fk.from} -> ${fk.table}.${fk.to}`
			);
		}
	}
	assert.equal(foreignKeyCount, 14);

	const queries = [
		'DELETE FROM users WHERE id = ?',
		'DELETE FROM households WHERE id = ?',
		`SELECT invite_id AS inviteId, expires_at AS expiresAt
		 FROM household_invites
		 WHERE household_id = ? AND expires_at > ? AND uses_remaining > 0
		 ORDER BY expires_at`,
		'DELETE FROM sessions WHERE user_id = ?',
		'DELETE FROM password_reset_tokens WHERE user_id = ?',
		'DELETE FROM email_verification_tokens WHERE user_id = ?',
		'DELETE FROM sessions WHERE expires_at <= ?',
		'DELETE FROM password_reset_tokens WHERE expires_at <= ?',
		'DELETE FROM email_verification_tokens WHERE expires_at <= ?',
		'DELETE FROM oidc_login_transactions WHERE expires_at <= ?',
		`SELECT users.household_id,
		        household_state.version AS household_version,
		        user_preferences.version AS preferences_version
		 FROM users
		 LEFT JOIN household_state ON household_state.household_id = users.household_id
		 LEFT JOIN user_preferences ON user_preferences.user_id = users.id
		 WHERE users.id = ?`
	];

	for (const sql of queries) {
		const plan = database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{
			parent: number;
			detail: string;
		}>;
		assert.ok(plan.length > 0, `Expected query plan for: ${sql}`);
		assert.equal(
			plan.some((step) => step.detail.startsWith('SEARCH ')),
			true,
			`Expected SEARCH step in plan for ${sql}: ${JSON.stringify(plan)}`
		);
		for (const step of plan) {
			assert.doesNotMatch(step.detail, /\bSCAN\b/, `Unexpected SCAN in plan for: ${sql}`);
			assert.doesNotMatch(
				step.detail,
				/TEMP B-TREE/,
				`Unexpected TEMP B-TREE sort in plan for: ${sql}`
			);
			if (step.parent === 0) {
				assert.match(
					step.detail,
					/^(SEARCH |MULTI-INDEX OR$)/,
					`Expected SEARCH or MULTI-INDEX OR root step for: ${sql}`
				);
			}
		}
	}
});

test('normalized pantry drafts always satisfy validateAppState while raw null quantities are rejected', async () => {
	const { normalizePantryDraft } = await import('../src/lib/kitchen-workflows.ts');
	const state = data.createInitialState();

	const withNullQuantity = structuredClone(state) as Record<string, unknown>;
	(withNullQuantity.pantry as Array<Record<string, unknown>>)[0].quantity = null;
	assert.equal(backend.validateAppState(withNullQuantity), null);

	const normalizedCleared = normalizePantryDraft({
		quantity: null,
		unit: `  ${'x'.repeat(60)}  `,
		category: `  ${'y'.repeat(130)}  `,
		expires: ''
	});
	state.pantry[0] = {
		id: state.pantry[0].id,
		name: state.pantry[0].name,
		...normalizedCleared
	};
	const validated = backend.validateAppState(state);
	assert.ok(validated);
	assert.equal(validated.pantry[0].quantity, 0);
	assert.equal(validated.pantry[0].unit.length, 40);
	assert.equal(validated.pantry[0].category.length, 100);
	assert.equal(validated.pantry[0].expires, undefined);

	const withBlankName = structuredClone(state) as Record<string, unknown>;
	(withBlankName.pantry as Array<Record<string, unknown>>)[0].name = '   ';
	assert.equal(backend.validateAppState(withBlankName), null);

	const originalName = state.pantry[0].name;
	const fallbackDraft = normalizePantryDraft(
		{
			name: '   ',
			quantity: 3,
			unit: 'jar',
			category: 'Pantry',
			expires: ''
		},
		{ name: originalName, quantity: state.pantry[0].quantity }
	);
	state.pantry[0] = {
		id: state.pantry[0].id,
		...fallbackDraft
	};
	const validatedFallback = backend.validateAppState(state);
	assert.ok(validatedFallback);
	assert.equal(validatedFallback.pantry[0].name, originalName);

	const clampedNameDraft = normalizePantryDraft(
		{
			name: `  ${'k'.repeat(199)}   tail`,
			quantity: 1,
			unit: 'loaf',
			category: 'Bakery',
			expires: ''
		},
		{ name: originalName, quantity: state.pantry[0].quantity }
	);
	state.pantry[0] = {
		id: state.pantry[0].id,
		...clampedNameDraft
	};
	const validatedClamped = backend.validateAppState(state);
	assert.ok(validatedClamped);
	assert.equal(validatedClamped.pantry[0].name.length, 199);
});

test('validateAppState accepts fractional servings, rejects out-of-range servings, and PUT/GET /api/state preserve Basil personalPreferences ratings', async () => {
	const { applyButlerCommands } = await import('../src/lib/butler.ts');
	const { sanitizeKitchenState } = await import('../src/lib/guest-storage.ts');
	const { GET: getStateRoute, PUT: putStateRoute } =
		await import('../src/routes/api/state/+server.ts');

	const fractionalRecipe = data.createInitialState();
	fractionalRecipe.recipes[0].servings = 2.5;
	assert.ok(backend.validateAppState(fractionalRecipe));

	const lowRecipe = data.createInitialState();
	lowRecipe.recipes[0].servings = 0.2;
	assert.equal(backend.validateAppState(lowRecipe), null);

	const fractionalMeal = data.createInitialState();
	fractionalMeal.meals[0].servings = 1.5;
	assert.ok(backend.validateAppState(fractionalMeal));

	const lowMeal = data.createInitialState();
	lowMeal.meals[0].servings = 0.2;
	assert.equal(backend.validateAppState(lowMeal), null);

	const registered = await backend.registerUser(
		'ratings-route-user',
		'ratings-route@example.com',
		'correct horse battery'
	);
	const locals = {
		user: registered.user,
		sessionToken: registered.token,
		authMode: 'local',
		managedAuth: false
	} as App.Locals;

	const initialGet = await getStateRoute({ locals } as any);
	const initialEtag = initialGet.headers.get('etag');
	const initialBody = await initialGet.json();
	assert.equal(initialBody.state.preferences.ratings, undefined);

	// Saving unrated state keeps preferences.ratings undefined without key drift
	const unratedPut = await putStateRoute({
		locals,
		request: new Request('http://localhost/api/state', {
			method: 'PUT',
			headers: {
				'Content-Type': 'application/json',
				Origin: 'http://localhost',
				'If-Match': initialEtag!
			},
			body: JSON.stringify({ state: sanitizeKitchenState(initialBody.state) })
		}),
		url: new URL('http://localhost/api/state')
	} as any);
	assert.equal(unratedPut.status, 200);
	const unratedSaved = await unratedPut.json();
	assert.equal(unratedSaved.state.preferences.ratings, undefined);
	assert.equal(
		JSON.stringify(sanitizeKitchenState(unratedSaved.state)),
		JSON.stringify(sanitizeKitchenState(initialBody.state))
	);

	// Applying preferences.update via Basil updates recipes[].rating and survives PUT /api/state + GET /api/state
	const recipeId = unratedSaved.state.recipes[0].id;
	const afterBasilRating = sanitizeKitchenState(
		applyButlerCommands(unratedSaved.state, [
			{ type: 'preferences.update', preferences: { ratings: { [recipeId]: 5 } } }
		]).state
	);
	const ratedPut = await putStateRoute({
		locals,
		request: new Request('http://localhost/api/state', {
			method: 'PUT',
			headers: {
				'Content-Type': 'application/json',
				Origin: 'http://localhost',
				'If-Match': unratedPut.headers.get('etag')!
			},
			body: JSON.stringify({ state: afterBasilRating })
		}),
		url: new URL('http://localhost/api/state')
	} as any);
	assert.equal(ratedPut.status, 200);
	const ratedPutBody = await ratedPut.json();
	assert.equal(ratedPutBody.state.recipes[0].rating, 5);
	assert.deepEqual(ratedPutBody.state.preferences.ratings, { [recipeId]: 5 });
	assert.equal(
		JSON.stringify(sanitizeKitchenState(ratedPutBody.state)),
		JSON.stringify(afterBasilRating)
	);

	const ratedGet = await getStateRoute({ locals } as any);
	const ratedGetBody = await ratedGet.json();
	assert.equal(ratedGetBody.state.recipes[0].rating, 5);
	assert.deepEqual(ratedGetBody.state.preferences.ratings, { [recipeId]: 5 });
});

async function assertUnauthorizedWithoutCode(fn: () => Promise<unknown>) {
	let caught: unknown;
	await assert.rejects(fn, (error: unknown) => {
		caught = error;
		if (typeof error !== 'object' || error === null) return false;
		assert.ok(error instanceof backend.ApiError);
		const record = error as { status?: number; code?: string };
		assert.equal(record.status, 401);
		assert.equal(record.code, undefined);
		return true;
	});
	const response = backend.errorResponse(caught);
	assert.equal(response.status, 401);
	const body = (await response.json()) as Record<string, unknown>;
	assert.equal('code' in body, false);
	assert.equal(body.code, undefined);
}

test('local password rotation keeps a rotated session while revoking other sessions and reset tokens', async () => {
	const firstDevice = await backend.registerUser(
		'Nadia Cook',
		'nadia@example.com',
		'initial local password'
	);
	const secondDevice = await backend.loginUser('nadia@example.com', 'initial local password');
	const thirdDevice = await backend.loginUser('nadia@example.com', 'initial local password');
	const pendingReset = (await backend.issuePasswordReset('nadia@example.com'))!;

	await assertUnauthorizedWithoutCode(() =>
		backend.rotateUserCredentials(
			firstDevice.user.id,
			'wrong local password',
			'rotated local password 123'
		)
	);
	assert.equal(backend.getUserFromSession(firstDevice.token)?.id, firstDevice.user.id);
	assert.equal(backend.getUserFromSession(secondDevice.token)?.id, firstDevice.user.id);
	assert.equal(backend.getUserFromSession(thirdDevice.token)?.id, firstDevice.user.id);
	await assert.rejects(
		() => backend.rotateUserCredentials(firstDevice.user.id, 'initial local password', 'short'),
		{ status: 400 }
	);
	await assert.rejects(
		() =>
			backend.rotateUserCredentials(firstDevice.user.id, 'initial local password', 'x'.repeat(129)),
		{ status: 400 }
	);

	const rotated = await backend.rotateUserCredentials(
		firstDevice.user.id,
		'initial local password',
		'rotated local password 123'
	);
	assert.notEqual(rotated.token, firstDevice.token);
	assert.notEqual(rotated.token, secondDevice.token);
	assert.notEqual(rotated.token, thirdDevice.token);
	assert.equal(backend.getUserFromSession(firstDevice.token), null);
	assert.equal(backend.getUserFromSession(secondDevice.token), null);
	assert.equal(backend.getUserFromSession(thirdDevice.token), null);
	assert.equal(backend.getUserFromSession(rotated.token)?.id, firstDevice.user.id);
	await assert.rejects(
		() => backend.resetUserPassword(pendingReset.token, 'another valid password 123'),
		{ status: 400 }
	);
	await assert.rejects(() => backend.loginUser('nadia@example.com', 'initial local password'), {
		status: 401
	});
	assert.equal(
		(await backend.loginUser('nadia@example.com', 'rotated local password 123')).user.id,
		firstDevice.user.id
	);

	const ssoUser = backend.resolveExternalIdentity({
		issuer: 'https://idp.example.com',
		subject: 'sso-nadia',
		email: 'sso-nadia@example.com',
		name: 'SSO Nadia',
		emailVerified: true
	});
	await assert.rejects(
		() => backend.rotateUserCredentials(ssoUser.id, 'anything', 'rotated local password 123'),
		{ status: 403 }
	);
});

test('local profile updates validate passwords on email changes, revoke other sessions, clear verification, and block collisions', async () => {
	const account = await backend.registerUser(
		'Original Name',
		'profile-user@example.com',
		'profile secure password'
	);
	const otherSession = await backend.loginUser(
		'profile-user@example.com',
		'profile secure password'
	);
	await backend.registerUser('Existing Neighbor', 'taken@example.com', 'neighbor secure password');

	const initialVerify = backend.issueEmailVerification(account.user.id)!;
	const verifiedUser = backend.verifyEmailToken(initialVerify.token);
	assert.equal(verifiedUser.emailVerified, true);

	const renamed = await backend.updateAccountProfile(account.user.id, {
		name: '  Updated Chef  ',
		email: 'PROFILE-USER@example.com'
	});
	assert.equal(renamed.user.name, 'Updated Chef');
	assert.equal(renamed.user.email, 'profile-user@example.com');
	assert.equal(renamed.user.emailVerified, true);
	assert.equal(renamed.token, undefined);
	assert.equal(backend.getUserFromSession(account.token)?.name, 'Updated Chef');
	assert.equal(backend.getUserFromSession(otherSession.token)?.name, 'Updated Chef');

	await assertUnauthorizedWithoutCode(() =>
		backend.updateAccountProfile(account.user.id, { email: 'new-address@example.com' })
	);
	await assertUnauthorizedWithoutCode(() =>
		backend.updateAccountProfile(account.user.id, {
			email: 'new-address@example.com',
			currentPassword: 'wrong local password'
		})
	);
	await assert.rejects(
		() =>
			backend.updateAccountProfile(account.user.id, {
				email: 'TAKEN@EXAMPLE.COM',
				currentPassword: 'profile secure password'
			}),
		{ status: 409 }
	);

	const reEmail = await backend.updateAccountProfile(account.user.id, {
		name: 'Chef Deux',
		email: 'New-Address@Example.com',
		currentPassword: 'profile secure password'
	});
	assert.equal(reEmail.user.name, 'Chef Deux');
	assert.equal(reEmail.user.email, 'new-address@example.com');
	assert.equal(reEmail.user.emailVerified, false);
	assert.ok(reEmail.token);
	assert.notEqual(reEmail.token, account.token);
	assert.notEqual(reEmail.token, otherSession.token);
	assert.equal(backend.getUserFromSession(account.token), null);
	assert.equal(backend.getUserFromSession(otherSession.token), null);
	assert.equal(backend.getUserFromSession(reEmail.token)?.email, 'new-address@example.com');

	const pendingNewVerify = backend.issueEmailVerification(account.user.id)!;
	const pendingReset = (await backend.issuePasswordReset('new-address@example.com'))!;
	const thirdDevice = await backend.loginUser('new-address@example.com', 'profile secure password');
	const thirdEmail = await backend.updateAccountProfile(account.user.id, {
		email: 'third-address@example.com',
		currentPassword: 'profile secure password'
	});
	assert.equal(thirdEmail.user.email, 'third-address@example.com');
	assert.equal(thirdEmail.user.emailVerified, false);
	assert.ok(thirdEmail.token);
	assert.equal(backend.getUserFromSession(reEmail.token), null);
	assert.equal(backend.getUserFromSession(thirdDevice.token), null);
	assert.equal(backend.getUserFromSession(thirdEmail.token)?.email, 'third-address@example.com');
	assert.throws(() => backend.verifyEmailToken(pendingNewVerify.token), { status: 400 });
	await assert.rejects(
		() => backend.resetUserPassword(pendingReset.token, 'replacement secure password 123'),
		{ status: 400 }
	);

	const ssoUser = backend.resolveExternalIdentity({
		issuer: 'https://idp.example.com',
		subject: 'sso-profile',
		email: 'sso-profile@example.com',
		name: 'SSO Profile',
		emailVerified: true
	});
	await assert.rejects(
		() => backend.updateAccountProfile(ssoUser.id, { name: 'Attempted Local Edit' }),
		{ status: 403 }
	);
});

test('concurrent password changes and concurrent email changes each allow exactly one winner', async () => {
	const pwRaceAccount = await backend.registerUser(
		'Race User',
		'pw-race@example.com',
		'starting race password'
	);
	const pwOutcomes = await Promise.allSettled([
		backend.rotateUserCredentials(
			pwRaceAccount.user.id,
			'starting race password',
			'first candidate password'
		),
		backend.rotateUserCredentials(
			pwRaceAccount.user.id,
			'starting race password',
			'second candidate password'
		)
	]);
	const pwFulfilled = pwOutcomes.filter(
		(outcome): outcome is PromiseFulfilledResult<{ token: string }> =>
			outcome.status === 'fulfilled'
	);
	const pwRejected = pwOutcomes.filter(
		(outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
	);
	assert.equal(pwFulfilled.length, 1);
	assert.equal(pwRejected.length, 1);
	assert.equal((pwRejected[0].reason as { status?: number }).status, 409);
	assert.match(String((pwRejected[0].reason as { message?: string }).message), /password changed/i);
	assert.equal(
		backend.getUserFromSession(pwFulfilled[0].value.token)?.id,
		pwRaceAccount.user.id,
		'winning password change keeps its newly issued session'
	);

	const emailRaceAccount = await backend.registerUser(
		'Email Race User',
		'email-race@example.com',
		'email race password'
	);
	const emailOutcomes = await Promise.allSettled([
		backend.updateAccountProfile(emailRaceAccount.user.id, {
			email: 'email-race-one@example.com',
			currentPassword: 'email race password'
		}),
		backend.updateAccountProfile(emailRaceAccount.user.id, {
			email: 'email-race-two@example.com',
			currentPassword: 'email race password'
		})
	]);
	const emailFulfilled = emailOutcomes.filter(
		(
			outcome
		): outcome is PromiseFulfilledResult<{
			user: { email: string };
			token?: string;
		}> => outcome.status === 'fulfilled'
	);
	const emailRejected = emailOutcomes.filter(
		(outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
	);
	assert.equal(emailFulfilled.length, 1);
	assert.equal(emailRejected.length, 1);
	assert.equal((emailRejected[0].reason as { status?: number }).status, 409);
	assert.ok(emailFulfilled[0].value.token);
	assert.equal(
		backend.getUserFromSession(emailFulfilled[0].value.token)?.email,
		emailFulfilled[0].value.user.email,
		'winning email change keeps its rotated session and chosen address'
	);

	const crossRaceAccount = await backend.registerUser(
		'Cross Race User',
		'cross-race@example.com',
		'cross race password'
	);
	const crossOutcomes = await Promise.allSettled([
		backend.rotateUserCredentials(
			crossRaceAccount.user.id,
			'cross race password',
			'rotated cross password'
		),
		backend.updateAccountProfile(crossRaceAccount.user.id, {
			email: 'cross-race-updated@example.com',
			currentPassword: 'cross race password'
		})
	]);
	// If rotateUserCredentials commits first, updateAccountProfile sees the changed password_hash and rejects with 409.
	const crossRejected = crossOutcomes.filter(
		(outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
	);
	for (const failure of crossRejected) {
		assert.equal((failure.reason as { status?: number }).status, 409);
	}
});

test('pre-deploy SHA-256 password reset token rows are rejected with invalid or expired', async () => {
	const legacyAccount = await backend.registerUser(
		'Legacy Reset User',
		'legacy-reset@example.com',
		'legacy initial password'
	);
	const preDeployLinkValue = randomBytes(32).toString('base64url');
	const legacyRowDigest = createHash('sha256').update(preDeployLinkValue).digest('hex');
	const now = Date.now();
	backend
		.getDatabase()
		.prepare(
			'INSERT INTO password_reset_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
		)
		.run(legacyRowDigest, legacyAccount.user.id, now + 60 * 60 * 1000, now);

	await assert.rejects(
		() => backend.resetUserPassword(preDeployLinkValue, 'fresh replacement password'),
		(error: unknown) =>
			typeof error === 'object' &&
			error !== null &&
			(error as { status?: number }).status === 400 &&
			/invalid or expired/i.test(String((error as { message?: string }).message))
	);
});

async function measureScryptRequests<T>(
	fn: () => Promise<T>
): Promise<{ result: T; total: number; peak: number }> {
	let active = 0;
	let peak = 0;
	let total = 0;
	const activeIds = new Set<number>();
	const hook = createHook({
		init(asyncId, type) {
			if (type === 'SCRYPTREQUEST') {
				total += 1;
				active += 1;
				activeIds.add(asyncId);
				if (active > peak) peak = active;
			}
		},
		before(asyncId) {
			if (activeIds.delete(asyncId)) {
				active -= 1;
			}
		},
		destroy(asyncId) {
			if (activeIds.delete(asyncId)) {
				active -= 1;
			}
		}
	});
	hook.enable();
	try {
		const result = await fn();
		return { result, total, peak };
	} finally {
		hook.disable();
	}
}

function deriveTestV1ResetHash(token: string): Promise<string> {
	return new Promise((resolve, reject) => {
		scryptCallback(
			token,
			Buffer.from('flavorithm:password-reset-token:v1'),
			32,
			{ N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
			(error, derived) => {
				if (error) reject(error);
				else resolve(derived.toString('hex'));
			}
		);
	});
}

test('password reset uses zero-scrypt v2 digests, skips unknown and SSO users, honors unexpired v1 links, and rejects raw SHA-256 rows', async () => {
	const db = backend.getDatabase();
	const localAccount = await backend.registerUser(
		'Reset V2 User',
		'reset-v2-user@example.com',
		'initial v2 reset password'
	);
	const extraAccount = await backend.registerUser(
		'Reset V1 User',
		'reset-v1-user@example.com',
		'initial v1 reset password'
	);
	const ssoUser = backend.resolveExternalIdentity({
		issuer: 'https://idp.example.com',
		subject: 'reset-sso-skip',
		email: 'reset-sso-skip@example.com',
		name: 'Reset SSO User',
		emailVerified: true
	});

	// Clear any prior test rows so legacy fallback assertions start from a known table state.
	db.prepare('DELETE FROM password_reset_tokens').run();

	const legacyProbePlan = db
		.prepare(
			`EXPLAIN QUERY PLAN SELECT 1 FROM password_reset_tokens
			 WHERE expires_at > ? AND token_hash NOT LIKE 'v2:%'
			 LIMIT 1`
		)
		.all() as Array<{ detail: string }>;
	assert.equal(
		legacyProbePlan.some((step) =>
			step.detail.includes('SEARCH password_reset_tokens USING INDEX password_reset_expiry_idx')
		),
		true,
		`Expected password_reset_expiry_idx search plan: ${JSON.stringify(legacyProbePlan)}`
	);
	for (const step of legacyProbePlan) {
		assert.doesNotMatch(step.detail, /\bSCAN\b/);
	}

	const unknownIssue = await measureScryptRequests(() =>
		backend.issuePasswordReset('nonexistent-reset-user@example.com')
	);
	assert.equal(unknownIssue.result, null);
	assert.equal(unknownIssue.total, 0);

	const ssoIssue = await measureScryptRequests(() => backend.issuePasswordReset(ssoUser.email));
	assert.equal(ssoIssue.result, null);
	assert.equal(ssoIssue.total, 0);
	assert.equal(
		(db.prepare('SELECT COUNT(*) AS count FROM password_reset_tokens').get() as { count: number })
			.count,
		0
	);

	const v2Issued = await measureScryptRequests<{ email: string; token: string } | null>(() =>
		backend.issuePasswordReset('  RESET-V2-USER@EXAMPLE.COM  ')
	);
	assert.equal(v2Issued.total, 0);
	assert.ok(v2Issued.result);
	const storedV2Row = db
		.prepare('SELECT token_hash FROM password_reset_tokens WHERE user_id = ?')
		.get(localAccount.user.id) as { token_hash: string } | undefined;
	assert.ok(storedV2Row);
	assert.match(storedV2Row.token_hash, /^v2:[0-9a-f]{64}$/);
	assert.equal(storedV2Row.token_hash.includes(v2Issued.result.token), false);

	// Expired legacy v1 rows must not trigger scrypt fallback on invalid reset tokens.
	const expiredV1Token = randomBytes(32).toString('base64url');
	const expiredV1Hash = await deriveTestV1ResetHash(expiredV1Token);
	const now = Date.now();
	db.prepare(
		'INSERT INTO password_reset_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
	).run(expiredV1Hash, extraAccount.user.id, now - 5_000, now - 65_000);

	const invalidAttempt = await measureScryptRequests(() =>
		assert.rejects(
			() =>
				backend.resetUserPassword(
					randomBytes(32).toString('base64url'),
					'valid replacement password'
				),
			{ status: 400 }
		)
	);
	assert.equal(invalidAttempt.total, 0);

	const expiredV1Attempt = await measureScryptRequests(() =>
		assert.rejects(() => backend.resetUserPassword(expiredV1Token, 'valid replacement password'), {
			status: 400
		})
	);
	assert.equal(expiredV1Attempt.total, 0);

	// Valid v2 reset runs scrypt once for the new password digest and zero times for token lookup.
	const v2Completion = await measureScryptRequests(() =>
		backend.resetUserPassword(v2Issued.result!.token, 'rotated v2 account password')
	);
	assert.equal(v2Completion.total, 1);
	assert.equal(backend.getUserFromSession(localAccount.token), null);
	assert.equal(
		(await backend.loginUser(localAccount.user.email, 'rotated v2 account password')).user.id,
		localAccount.user.id
	);

	// Unexpired pre-deploy v1 rows still succeed via fallback while un-domain-separated v2 and raw SHA-256 rows fail.
	db.prepare('DELETE FROM password_reset_tokens').run();
	const activeV1Token = randomBytes(32).toString('base64url');
	const activeV1Hash = await deriveTestV1ResetHash(activeV1Token);
	const unprefixedV2Token = randomBytes(32).toString('base64url');
	const unprefixedV2Hash = `v2:${createHash('sha256').update(unprefixedV2Token).digest('hex')}`;
	const rawShaToken = randomBytes(32).toString('base64url');
	const rawShaHash = createHash('sha256').update(rawShaToken).digest('hex');
	const freshNow = Date.now();
	db.prepare(
		'INSERT INTO password_reset_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
	).run(activeV1Hash, extraAccount.user.id, freshNow + 60 * 60 * 1000, freshNow);
	db.prepare(
		'INSERT INTO password_reset_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
	).run(unprefixedV2Hash, localAccount.user.id, freshNow + 60 * 60 * 1000, freshNow);
	db.prepare(
		'INSERT INTO password_reset_tokens(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
	).run(rawShaHash, localAccount.user.id, freshNow + 60 * 60 * 1000, freshNow);

	await assert.rejects(
		() => backend.resetUserPassword(unprefixedV2Token, 'rejected unprefixed v2 password'),
		{ status: 400 }
	);
	await assert.rejects(
		() => backend.resetUserPassword(rawShaToken, 'rejected raw sha256 password'),
		{ status: 400 }
	);

	const v1Completion = await measureScryptRequests(() =>
		backend.resetUserPassword(activeV1Token, 'rotated v1 fallback password')
	);
	assert.equal(v1Completion.total, 2);
	assert.equal(backend.getUserFromSession(extraAccount.token), null);
	assert.equal(
		(await backend.loginUser(extraAccount.user.email, 'rotated v1 fallback password')).user.id,
		extraAccount.user.id
	);
	db.prepare('DELETE FROM password_reset_tokens WHERE token_hash IN (?, ?)').run(
		unprefixedV2Hash,
		rawShaHash
	);
});

test('deriveScrypt caps concurrent scrypt jobs at two in FIFO order and releases slots on errors', async () => {
	const target = await backend.registerUser(
		'Queue Target',
		'queue-target@example.com',
		'queue target password'
	);
	const corruptUser = await backend.registerUser(
		'Corrupt Hash User',
		'corrupt-hash@example.com',
		'corrupt initial password'
	);
	backend
		.getDatabase()
		.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
		.run('scrypt$16384$8$1$Y29ycnVwdC1zYWx0$AAA', corruptUser.user.id);

	const completionOrder: number[] = [];
	const burst = await measureScryptRequests(async () => {
		const tasks = Array.from({ length: 8 }, (_, index) =>
			(index % 3 === 0
				? backend.loginUser(target.user.email, 'queue target password')
				: index % 3 === 1
					? backend.loginUser(`unknown-queue-${index}@example.com`, 'wrong password attempt')
					: backend.loginUser(corruptUser.user.email, 'corrupt initial password')
			).then(
				() => {
					completionOrder.push(index);
				},
				() => {
					completionOrder.push(index);
				}
			)
		);
		await Promise.all(tasks);
	});

	assert.equal(burst.total, 8);
	assert.equal(burst.peak, 2);
	assert.equal(completionOrder.length, 8);
	// Pairs complete in bounded two-wide waves rather than all 8 racing at once; follow-up login still works.
	assert.ok(completionOrder.indexOf(0) < completionOrder.indexOf(6));
	assert.ok(completionOrder.indexOf(1) < completionOrder.indexOf(7));
	const followUp = await backend.loginUser(target.user.email, 'queue target password');
	assert.equal(followUp.user.id, target.user.id);
});

test('saved menus persist in shared household state across two household members', async () => {
	const owner = await backend.registerUser(
		'Menu Owner',
		'menu-owner@example.com',
		'correct horse battery'
	);
	const member = await backend.registerUser(
		'Menu Member',
		'menu-member@example.com',
		'another secure password'
	);
	const invite = backend.createHouseholdInvite(owner.user);
	const joinedMember = backend.joinHousehold(member.user, invite.inviteCode);

	const initial = backend.getState(owner.user);
	assert.ok(initial);
	const etag = backend.getStateEtag(owner.user);

	const nextState = {
		...initial,
		menus: [
			{
				id: 'household-menu-1',
				name: 'Weeknight Favorites',
				days: 3,
				items: [
					{ dayOffset: 0, slot: 'Dinner', recipeId: initial.recipes[0]!.id, servings: 4 },
					{ dayOffset: 2, slot: 'Lunch', note: 'Leftovers' }
				]
			}
		]
	};
	const saved = backend.saveStateWithEtag(owner.user, nextState, {
		ifMatch: etag,
		ifNoneMatch: null
	});
	assert.deepEqual(saved.state.menus, nextState.menus);

	const memberLoaded = backend.getState(joinedMember);
	assert.ok(memberLoaded);
	assert.deepEqual(memberLoaded.menus, nextState.menus);
});

test('getStateWithEtag reads state and ETag in one SQLite query and handles ratings, legacy rows, missing/invalid state, and identity errors', async () => {
	const account = await backend.registerUser(
		'Single Read User',
		'single-read@example.com',
		'correct horse battery'
	);
	const initial = backend.getState(account.user);
	assert.ok(initial);
	const targetRecipe = initial.recipes[0]!;
	const ratedState = {
		...initial,
		recipes: initial.recipes.map((recipe: Record<string, unknown>, index: number) =>
			index === 0 ? { ...recipe, rating: 4 } : recipe
		)
	};
	const saved = backend.saveStateWithEtag(account.user, ratedState, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});

	const db = backend.getDatabase();
	const originalPrepare = db.prepare.bind(db);
	const countQueries = <T>(fn: () => T): { result: T; queries: number } => {
		let queries = 0;
		db.prepare = ((...args: Parameters<typeof originalPrepare>) => {
			queries += 1;
			return originalPrepare(...args);
		}) as typeof db.prepare;
		try {
			return { result: fn(), queries };
		} finally {
			db.prepare = originalPrepare;
		}
	};

	const { result: loaded, queries: withEtagQueries } = countQueries(() =>
		backend.getStateWithEtag(account.user)
	);
	assert.equal(withEtagQueries, 1);
	assert.ok(loaded.state);
	assert.equal(loaded.etag, saved.etag);
	assert.equal(loaded.etag, backend.getStateEtag(account.user));
	assert.equal(
		loaded.state.recipes.find((recipe: { id: string }) => recipe.id === targetRecipe.id)?.rating,
		4
	);

	const { result: stateOnly, queries: getStateQueries } = countQueries(() =>
		backend.getState(account.user)
	);
	assert.equal(getStateQueries, 1);
	assert.deepEqual(stateOnly, loaded.state);

	// Missing user_preferences falls back to sanitized DEFAULT_PREFERENCES and version 0
	db.prepare('DELETE FROM user_preferences WHERE user_id = ?').run(account.user.id);
	const { result: withoutPrefs, queries: withoutPrefsQueries } = countQueries(() =>
		backend.getStateWithEtag(account.user)
	);
	assert.equal(withoutPrefsQueries, 1);
	assert.ok(withoutPrefs.state);
	assert.equal(withoutPrefs.etag, backend.getStateEtag(account.user));
	assert.equal(withoutPrefs.state.preferences.diet, 'none');
	assert.equal(
		withoutPrefs.state.recipes.find((recipe: { id: string }) => recipe.id === targetRecipe.id)
			?.rating,
		undefined
	);

	// Legacy unnormalized state_json row falls back to Zod normalization via validateKitchenStateInPlace
	const legacyRow = {
		pantry: [],
		recipes: [
			{
				...targetRecipe,
				name: `  ${targetRecipe.name}  `,
				legacyExtraField: 'ignored'
			}
		],
		meals: [],
		shopping: [],
		legacyRootField: true
	};
	db.prepare(
		'UPDATE household_state SET state_json = ?, version = version + 1 WHERE household_id = ?'
	).run(JSON.stringify(legacyRow), account.user.householdId);
	const { result: legacyLoaded, queries: legacyQueries } = countQueries(() =>
		backend.getStateWithEtag(account.user)
	);
	assert.equal(legacyQueries, 1);
	assert.ok(legacyLoaded.state);
	assert.equal(legacyLoaded.etag, backend.getStateEtag(account.user));
	assert.equal(legacyLoaded.state.recipes[0]?.name, targetRecipe.name);
	assert.equal('legacyRootField' in legacyLoaded.state, false);

	// Malformed JSON and schema-invalid JSON return { state: null, etag: null }
	db.prepare('UPDATE household_state SET state_json = ? WHERE household_id = ?').run(
		'{not valid json',
		account.user.householdId
	);
	assert.deepEqual(backend.getStateWithEtag(account.user), { state: null, etag: null });

	db.prepare('UPDATE household_state SET state_json = ? WHERE household_id = ?').run(
		JSON.stringify({ pantry: 'invalid', recipes: [] }),
		account.user.householdId
	);
	assert.deepEqual(backend.getStateWithEtag(account.user), { state: null, etag: null });

	// Missing household_state row returns { state: null, etag: null }
	db.prepare('DELETE FROM household_state WHERE household_id = ?').run(account.user.householdId);
	assert.deepEqual(backend.getStateWithEtag(account.user), { state: null, etag: null });

	// Missing user throws 401 Authentication required before inspecting state_json
	assert.throws(
		() => backend.getStateWithEtag({ ...account.user, id: 'nonexistent-user-id' }),
		(error: unknown) => {
			assert.ok(error instanceof backend.ApiError);
			const apiError = error as { status: number; message: string; code?: string };
			assert.equal(apiError.status, 401);
			assert.equal(apiError.message, 'Authentication required');
			return true;
		}
	);

	// Mismatched household throws 409 IDENTITY_MISMATCH_CODE before inspecting state_json
	assert.throws(
		() => backend.getStateWithEtag({ ...account.user, householdId: 'stale-household-id' }),
		(error: unknown) => {
			assert.ok(error instanceof backend.ApiError);
			const apiError = error as { status: number; message: string; code?: string };
			assert.equal(apiError.status, 409);
			assert.equal(
				apiError.message,
				'Your household changed. Reload the latest kitchen and try again.'
			);
			assert.equal(apiError.code, IDENTITY_MISMATCH_CODE);
			return true;
		}
	);
});

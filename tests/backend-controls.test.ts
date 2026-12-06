import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants } from 'node:zlib';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const backendModulePath: string = '../src/lib/server/db.ts';
const backend = await import(backendModulePath);
const householdRoute = await import('../src/routes/api/household/+server.ts');
const authRoute = await import('../src/routes/api/auth/+server.ts');

function postEvent(
	path: string,
	locals: Record<string, unknown>,
	body: unknown,
	clientAddress = '192.0.2.10'
) {
	return {
		request: new Request(`https://flavorithm.example${path}`, {
			method: 'POST',
			headers: { origin: 'https://flavorithm.example', 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		locals,
		getClientAddress: () => clientAddress,
		cookies: {
			get: () => undefined,
			set: () => undefined,
			delete: () => undefined
		}
	};
}

test('household management is owner-only and removed members get a private initialized kitchen', async () => {
	const owner = await backend.registerUser(
		'Owner Example',
		'owner-controls@example.com',
		'a secure owner password'
	);
	const member = await backend.registerUser(
		'Member Example',
		'member-controls@example.com',
		'a secure member password'
	);
	const outsider = await backend.registerUser(
		'Outsider Example',
		'outsider-controls@example.com',
		'a secure outsider password'
	);

	const personal = backend.getState(member.user)!;
	personal.preferences.diet = 'Vegetarian';
	personal.preferences.cuisines = ['Korean'];
	backend.saveState(member.user, personal, {
		ifMatch: backend.getStateEtag(member.user),
		ifNoneMatch: null
	});

	const firstInvite = backend.createHouseholdInvite(owner.user);
	assert.equal(firstInvite.inviteId.length, 64);
	assert.notEqual(firstInvite.inviteId, firstInvite.inviteCode);
	assert.deepEqual(
		backend
			.listHouseholdInvites(owner.user)
			.map((invite: { inviteId: string; expiresAt: number }) => ({ ...invite })),
		[{ inviteId: firstInvite.inviteId, expiresAt: firstInvite.expiresAt }]
	);
	assert.deepEqual(
		backend
			.listHouseholdMembers(owner.user)
			.map(({ id, role }: { id: string; role: 'owner' | 'member' }) => ({ id, role })),
		[{ id: owner.user.id, role: 'owner' }]
	);
	const memberAfterJoin = backend.joinHousehold(member.user, firstInvite.inviteCode);
	assert.throws(() => backend.createHouseholdInvite(memberAfterJoin), { status: 403 });
	assert.deepEqual(
		backend
			.listHouseholdMembers(owner.user)
			.map(({ id, role }: { id: string; role: 'owner' | 'member' }) => ({ id, role })),
		[
			{ id: owner.user.id, role: 'owner' },
			{ id: member.user.id, role: 'member' }
		]
	);
	assert.throws(
		() => backend.saveState(member.user, personal, { ifMatch: 'stale', ifNoneMatch: null }),
		{ status: 409 }
	);
	assert.throws(() => backend.removeHouseholdMember(memberAfterJoin, owner.user.id), {
		status: 403
	});
	assert.throws(() => backend.removeHouseholdMember(owner.user, outsider.user.id), { status: 403 });
	assert.throws(() => backend.removeHouseholdMember(owner.user, owner.user.id), { status: 400 });

	const removed = backend.removeHouseholdMember(owner.user, member.user.id);
	assert.notEqual(removed.householdId, owner.user.householdId);
	assert.equal(backend.getUserFromSession(member.token)?.householdId, removed.householdId);
	assert.equal(backend.listHouseholdMembers(owner.user).length, 1);
	const privateKitchen = backend.getState(removed);
	assert.ok(privateKitchen, 'the departing member receives initialized kitchen state');
	assert.deepEqual(privateKitchen.pantry, []);
	assert.ok(privateKitchen.recipes.length > 0);
	assert.equal(privateKitchen.preferences.diet, 'Vegetarian');
	assert.deepEqual(privateKitchen.preferences.cuisines, ['Korean']);
	assert.throws(
		() => backend.saveState(memberAfterJoin, personal, { ifMatch: 'stale', ifNoneMatch: null }),
		{ status: 409 }
	);

	const revokeTarget = backend.createHouseholdInvite(owner.user);
	backend.revokeHouseholdInvite(owner.user, revokeTarget.inviteId);
	assert.equal(backend.listHouseholdInvites(owner.user).length, 0);
	assert.throws(() => backend.joinHousehold(outsider.user, revokeTarget.inviteCode), {
		status: 400
	});
	assert.throws(() => backend.revokeHouseholdInvite(memberAfterJoin, firstInvite.inviteId), {
		status: 409
	});
});

test('email verification tokens are hashed, one-use, expiring, and delivered through Resend', async () => {
	const account = await backend.registerUser(
		'Verify Example',
		'verify-controls@example.com',
		'a secure verification password'
	);
	assert.equal(account.user.emailVerified, false);
	assert.equal(
		(await backend.loginUser(account.user.email, 'a secure verification password')).user
			.emailVerified,
		false
	);
	assert.throws(() => backend.issueEmailVerification('missing-user'), { status: 401 });
	const verification = backend.issueEmailVerification(account.user.id)!;
	const stored = backend
		.getDatabase()
		.prepare('SELECT token_hash FROM email_verification_tokens WHERE user_id = ?')
		.get(account.user.id) as { token_hash: string };
	assert.equal(stored.token_hash, createHash('sha256').update(verification.token).digest('hex'));
	assert.notEqual(stored.token_hash, verification.token);

	let endpoint = '';
	let sentBody: Record<string, unknown> | undefined;
	const delivered = await backend.sendEmailVerificationEmail(
		verification.email,
		`https://flavorithm.example/?source=mail&verify=${verification.token}`,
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
	assert.match(String(sentBody?.text), new RegExp(verification.token));
	assert.match(String(sentBody?.html), /source=mail&amp;verify=/);

	const verified = backend.verifyEmailToken(verification.token);
	assert.equal(verified.emailVerified, true);
	assert.equal(backend.getUserFromSession(account.token)?.emailVerified, true);
	assert.throws(() => backend.verifyEmailToken(verification.token), { status: 400 });

	const expiringAccount = await backend.registerUser(
		'Expire Example',
		'expire-controls@example.com',
		'a secure expiring password'
	);
	const expired = backend.issueEmailVerification(expiringAccount.user.id)!;
	const now = Date.now;
	Date.now = () => now() + 24 * 60 * 60 * 1000 + 1;
	try {
		assert.throws(() => backend.verifyEmailToken(expired.token), { status: 400 });
	} finally {
		Date.now = now;
	}
});

test('persistence accepts optional meal, shopping, and recipe metadata', async () => {
	const account = await backend.registerUser(
		'Metadata Example',
		'metadata-controls@example.com',
		'a secure metadata password'
	);
	const state = backend.getState(account.user)!;
	Object.assign(state.recipes[0], { nutritionStale: true });
	state.meals.push({
		id: 'completed-meal',
		date: '2026-10-22',
		slot: 'dinner',
		recipeId: state.recipes[0].id,
		servings: 2,
		completedAt: '2026-10-22T18:30:00.000Z',
		leftoverServings: 1
	});
	state.shopping.push({
		id: 'generated-item',
		name: 'Rice',
		quantity: 1,
		unit: 'cup',
		checked: false,
		sourceKey: 'meal:completed-meal:rice'
	});
	assert.ok(backend.validateAppState(state));
	backend.saveState(account.user, state, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});
	const saved = backend.getState(account.user)!;
	assert.equal((saved.recipes[0] as Record<string, unknown>).nutritionStale, true);
	assert.equal((saved.meals[0] as Record<string, unknown>).completedAt, '2026-10-22T18:30:00.000Z');
	assert.equal((saved.meals[0] as Record<string, unknown>).leftoverServings, 1);
	assert.equal(
		(saved.shopping[0] as Record<string, unknown>).sourceKey,
		'meal:completed-meal:rice'
	);
});

test('auth and household endpoints expose status, hashed invites, and one-use verification', async () => {
	const owner = await backend.registerUser(
		'Route Owner',
		'route-owner@example.com',
		'a secure route owner password'
	);
	const member = await backend.registerUser(
		'Route Member',
		'route-member@example.com',
		'a secure route member password'
	);
	const householdGet = await householdRoute.GET({ locals: { user: owner.user } } as never);
	assert.equal(householdGet.status, 200);
	assert.deepEqual(await householdGet.json(), {
		name: 'Route Owner’s household',
		members: [{ id: owner.user.id, name: owner.user.name, email: owner.user.email, role: 'owner' }],
		invites: [],
		canManage: true
	});

	const createdResponse = await householdRoute.POST(
		postEvent('/api/household', { user: owner.user }, { action: 'createInvite' }) as never
	);
	const created = (await createdResponse.json()) as {
		inviteId: string;
		inviteCode: string;
		expiresAt: number;
	};
	assert.equal(createdResponse.status, 200);
	assert.ok(created.inviteCode);
	assert.equal(created.inviteId.length, 64);
	const listed = await householdRoute.GET({ locals: { user: owner.user } } as never);
	const listedData = (await listed.json()) as { invites: Array<Record<string, unknown>> };
	assert.deepEqual(listedData.invites, [
		{ inviteId: created.inviteId, expiresAt: created.expiresAt }
	]);
	assert.equal(JSON.stringify(listedData).includes(created.inviteCode), false);
	backend.joinHousehold(member.user, created.inviteCode);
	const removeResponse = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: owner.user },
			{ action: 'removeMember', memberId: member.user.id }
		) as never
	);
	assert.equal(removeResponse.status, 200);
	assert.equal(
		backend.getUserFromSession(member.token)?.householdId === owner.user.householdId,
		false
	);

	const verification = backend.issueEmailVerification(owner.user.id)!;
	const verificationResponse = await authRoute.POST(
		postEvent('/api/auth', {}, { action: 'verifyEmail', token: verification.token }) as never
	);
	assert.equal(verificationResponse.status, 200);
	assert.equal(
		((await verificationResponse.json()) as { user: { emailVerified: boolean } }).user
			.emailVerified,
		true
	);
	const authStatus = await authRoute.GET({
		locals: { user: backend.getUserFromSession(owner.token) }
	} as never);
	const authStatusData = (await authStatus.json()) as {
		user: { emailVerified: boolean };
		capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	};
	assert.equal(authStatusData.user.emailVerified, true);
	assert.equal(typeof authStatusData.capabilities.emailDelivery, 'boolean');
	assert.equal(typeof authStatusData.capabilities.recipeSearch, 'boolean');
	assert.equal(JSON.stringify(authStatusData).includes(verification.token), false);

	const previousResend = process.env.RESEND_API_KEY;
	const previousFrom = process.env.EMAIL_FROM;
	const previousOrigin = process.env.ORIGIN;
	try {
		delete process.env.RESEND_API_KEY;
		delete process.env.EMAIL_FROM;
		delete process.env.ORIGIN;

		const resetUnavailable = await authRoute.POST(
			postEvent(
				'/api/auth',
				{},
				{ action: 'requestPasswordReset', email: owner.user.email }
			) as never
		);
		assert.equal(resetUnavailable.status, 503);
		const resetUnavailableBody = (await resetUnavailable.json()) as { error: string };
		assert.match(resetUnavailableBody.error, /server operator/i);
		for (const envName of ['RESEND_API_KEY', 'EMAIL_FROM', 'ORIGIN']) {
			assert.equal(resetUnavailableBody.error.includes(envName), false);
		}

		const verifyUnavailable = await authRoute.POST(
			postEvent('/api/auth', { user: member.user }, { action: 'requestEmailVerification' }) as never
		);
		assert.equal(verifyUnavailable.status, 503);
		const verifyUnavailableBody = (await verifyUnavailable.json()) as { error: string };
		assert.match(verifyUnavailableBody.error, /server operator/i);
		for (const envName of ['RESEND_API_KEY', 'EMAIL_FROM', 'ORIGIN']) {
			assert.equal(verifyUnavailableBody.error.includes(envName), false);
		}

		process.env.RESEND_API_KEY = 'test-resend-key';
		process.env.EMAIL_FROM = 'Flavorithm <kitchen@example.com>';

		const originlessReset = await authRoute.POST({
			request: new Request('https://flavorithm.example/api/auth', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'requestPasswordReset', email: owner.user.email })
			}),
			locals: {},
			getClientAddress: () => '192.0.2.11',
			cookies: {
				get: () => undefined,
				set: () => undefined,
				delete: () => undefined
			}
		} as never);
		assert.equal(originlessReset.status, 503);
		const originlessResetBody = (await originlessReset.json()) as { error: string };
		assert.match(originlessResetBody.error, /server operator/i);
		for (const envName of ['RESEND_API_KEY', 'EMAIL_FROM', 'ORIGIN']) {
			assert.equal(originlessResetBody.error.includes(envName), false);
		}

		const originlessVerify = await authRoute.POST({
			request: new Request('https://flavorithm.example/api/auth', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'requestEmailVerification' })
			}),
			locals: { user: member.user },
			getClientAddress: () => '192.0.2.11',
			cookies: {
				get: () => undefined,
				set: () => undefined,
				delete: () => undefined
			}
		} as never);
		assert.equal(originlessVerify.status, 503);
		const originlessVerifyBody = (await originlessVerify.json()) as { error: string };
		assert.match(originlessVerifyBody.error, /server operator/i);
		for (const envName of ['RESEND_API_KEY', 'EMAIL_FROM', 'ORIGIN']) {
			assert.equal(originlessVerifyBody.error.includes(envName), false);
		}
	} finally {
		if (previousResend === undefined) delete process.env.RESEND_API_KEY;
		else process.env.RESEND_API_KEY = previousResend;
		if (previousFrom === undefined) delete process.env.EMAIL_FROM;
		else process.env.EMAIL_FROM = previousFrom;
		if (previousOrigin === undefined) delete process.env.ORIGIN;
		else process.env.ORIGIN = previousOrigin;
	}
});

test('shopping provenance and edit tracking fields persist through state validation', async () => {
	const account = await backend.registerUser(
		'Provenance Cook',
		'provenance-cook@example.com',
		'a secure provenance password'
	);
	const state = backend.getState(account.user)!;
	state.shopping.push({
		id: 'prov-item',
		name: 'olive oil',
		quantity: 1,
		unit: 'cup',
		checked: false,
		sourceKey: 'week:2026-10-19',
		requirementKey: 'olive oil::volume',
		requirementQuantity: 29.5735,
		customized: true
	});
	state.dismissedShopping = {
		'week:2026-10-19': { 'onion::count': true }
	};
	assert.ok(backend.validateAppState(state));
	backend.saveState(account.user, state, {
		ifMatch: backend.getStateEtag(account.user),
		ifNoneMatch: null
	});
	const saved = backend.getState(account.user)!;
	assert.equal(saved.shopping[0]?.requirementKey, 'olive oil::volume');
	assert.equal(saved.shopping[0]?.requirementQuantity, 29.5735);
	assert.equal(saved.shopping[0]?.customized, true);
	assert.deepEqual(saved.dismissedShopping, {
		'week:2026-10-19': { 'onion::count': true }
	});

	const etagAfterDismissal = backend.getStateEtag(account.user);
	const idempotentSave = backend.saveStateWithEtag(account.user, saved, {
		ifMatch: etagAfterDismissal,
		ifNoneMatch: null
	});
	assert.equal(idempotentSave.etag, etagAfterDismissal);
	assert.deepEqual(idempotentSave.state.dismissedShopping, {
		'week:2026-10-19': { 'onion::count': true }
	});

	const clearedState = structuredClone(saved);
	delete clearedState.dismissedShopping;
	const clearedSave = backend.saveStateWithEtag(account.user, clearedState, {
		ifMatch: etagAfterDismissal,
		ifNoneMatch: null
	});
	assert.notEqual(clearedSave.etag, etagAfterDismissal);
	assert.equal(clearedSave.state.dismissedShopping, undefined);
	assert.equal(backend.getState(account.user)?.dismissedShopping, undefined);
});

test('household endpoint blocks solo leave and requires confirmReplace before replacing populated solo kitchens', async () => {
	const host = await backend.registerUser(
		'Shared Host',
		'shared-host-route@example.com',
		'a secure shared host password'
	);
	const solo = await backend.registerUser(
		'Populated Solo',
		'populated-solo-route@example.com',
		'a secure solo route password'
	);
	const soloHouseholdId = solo.user.householdId;
	const soloState = backend.getState(solo.user)!;
	soloState.pantry.push({
		id: 'solo-saffron',
		name: 'Saffron',
		quantity: 1,
		unit: 'jar',
		category: 'Spices'
	});
	soloState.recipes[0].saved = true;
	backend.saveState(solo.user, soloState, {
		ifMatch: backend.getStateEtag(solo.user),
		ifNoneMatch: null
	});

	const soloLeaveResponse = await householdRoute.POST(
		postEvent('/api/household', { user: solo.user }, { action: 'leave' }) as never
	);
	assert.equal(soloLeaveResponse.status, 400);
	assert.equal(backend.getState(solo.user)?.pantry[0]?.name, 'Saffron');

	const badJoinResponse = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: solo.user },
			{ action: 'join', code: 'not-a-valid-invite-code' }
		) as never
	);
	assert.equal(badJoinResponse.status, 400);

	const invite = backend.createHouseholdInvite(host.user);
	const unconfirmedJoin = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: solo.user },
			{ action: 'join', code: invite.inviteCode }
		) as never
	);
	assert.equal(unconfirmedJoin.status, 409);
	const unconfirmedBody = (await unconfirmedJoin.json()) as {
		error: string;
		code?: string;
		householdName?: string;
		ownerName?: string;
	};
	assert.equal(unconfirmedBody.code, 'confirm_replace');
	assert.equal(unconfirmedBody.householdName, 'Shared Host’s household');
	assert.equal(unconfirmedBody.ownerName, 'Shared Host');

	const db = backend.getDatabase();
	const inviteRowBefore = db
		.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
		.get(invite.inviteId) as { uses_remaining: number };
	assert.equal(inviteRowBefore.uses_remaining, 1);
	assert.equal(backend.getState(solo.user)?.pantry[0]?.name, 'Saffron');
	assert.ok(
		db.prepare('SELECT 1 FROM household_state WHERE household_id = ?').get(soloHouseholdId)
	);

	const confirmedLocals: Record<string, unknown> = { user: solo.user };
	const confirmedJoin = await householdRoute.POST(
		postEvent('/api/household', confirmedLocals, {
			action: 'join',
			code: invite.inviteCode,
			confirmReplace: true
		}) as never
	);
	assert.equal(confirmedJoin.status, 200);
	const confirmedData = (await confirmedJoin.json()) as {
		members: Array<{ id: string; role: string }>;
	};
	assert.equal(confirmedData.members.length, 2);
	const inviteRowAfter = db
		.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
		.get(invite.inviteId) as { uses_remaining: number } | undefined;
	assert.equal(inviteRowAfter, undefined);
	const reuseResponse = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: host.user },
			{ action: 'join', code: invite.inviteCode }
		) as never
	);
	assert.equal(reuseResponse.status, 400);
});

test('auth endpoint trims valid padded emails and rejects malformed or oversized emails', async () => {
	const registerResponse = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'register',
				name: '  Padded User  ',
				email: '  Padded-User@Example.com \t\n ',
				password: 'a secure padded email password'
			},
			'192.0.2.21'
		) as never
	);
	assert.equal(registerResponse.status, 201);
	const registered = (await registerResponse.json()) as {
		user: { id: string; name: string; email: string };
	};
	assert.equal(registered.user.email, 'padded-user@example.com');
	assert.equal(registered.user.name, 'Padded User');

	const maxEmailLocal = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(59)}`;
	const maxValidEmail = `${maxEmailLocal}@example.com`;
	assert.equal(maxValidEmail.length, 254);
	const maxRegisterResponse = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'register',
				name: 'Max Email User',
				email: `   ${maxValidEmail}   `,
				password: 'a secure max length password'
			},
			'192.0.2.21'
		) as never
	);
	assert.equal(maxRegisterResponse.status, 201);
	assert.equal(
		((await maxRegisterResponse.json()) as { user: { email: string } }).user.email,
		maxValidEmail
	);

	const loginResponse = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'login',
				email: '  PADDED-USER@example.com  ',
				password: 'a secure padded email password'
			},
			'192.0.2.21'
		) as never
	);
	assert.equal(loginResponse.status, 200);
	assert.equal(
		((await loginResponse.json()) as { user: { email: string } }).user.email,
		'padded-user@example.com'
	);

	const previousResendKey = process.env.RESEND_API_KEY;
	const previousEmailFrom = process.env.EMAIL_FROM;
	process.env.RESEND_API_KEY = 'test-resend-key';
	process.env.EMAIL_FROM = 'Flavorithm <kitchen@example.com>';
	try {
		const resetResponse = await authRoute.POST(
			postEvent(
				'/api/auth',
				{},
				{
					action: 'requestPasswordReset',
					email: '  nonexistent-padded@example.com  '
				},
				'192.0.2.21'
			) as never
		);
		assert.equal(resetResponse.status, 200);
	} finally {
		if (previousResendKey === undefined) delete process.env.RESEND_API_KEY;
		else process.env.RESEND_API_KEY = previousResendKey;
		if (previousEmailFrom === undefined) delete process.env.EMAIL_FROM;
		else process.env.EMAIL_FROM = previousEmailFrom;
	}

	const oversizedEmail = `  ${maxValidEmail}x  `;
	for (const body of [
		{
			action: 'register',
			name: 'Invalid Email',
			email: '  not-an-email  ',
			password: 'a secure invalid email password'
		},
		{
			action: 'register',
			name: 'Oversized Email',
			email: oversizedEmail,
			password: 'a secure oversized email password'
		},
		{
			action: 'login',
			email: '  missing-domain@  ',
			password: 'a secure invalid email password'
		},
		{
			action: 'login',
			email: oversizedEmail,
			password: 'a secure oversized email password'
		},
		{
			action: 'requestPasswordReset',
			email: '  invalid-reset-email  '
		},
		{
			action: 'requestPasswordReset',
			email: oversizedEmail
		}
	]) {
		const rejected = await authRoute.POST(postEvent('/api/auth', {}, body, '192.0.2.22') as never);
		assert.equal(rejected.status, 400);
	}

	const validState = backend.getState(registered.user)!;
	const nanPantryState = structuredClone(validState);
	nanPantryState.pantry.push({
		id: 'nan-item',
		name: 'Salt',
		quantity: Number.NaN,
		unit: 'tsp',
		category: 'Spices'
	});
	assert.equal(backend.validateAppState(nanPantryState), null);

	const infiniteCaloriesState = structuredClone(validState);
	infiniteCaloriesState.recipes[0].nutrition.calories = Number.POSITIVE_INFINITY;
	assert.equal(backend.validateAppState(infiniteCaloriesState), null);

	const { AIRequestError, runAIRequest } = await import('../src/lib/server/ai.ts');
	for (const badQuantity of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		await assert.rejects(
			runAIRequest({
				action: 'generate',
				pantry: [{ name: 'Salt', quantity: badQuantity, unit: 'tsp', category: 'Spices' }]
			}),
			(error: unknown) => error instanceof AIRequestError && error.status === 400
		);
	}
});

test('auth endpoint rotates session cookies on password change, updates profiles, and enforces guards', async () => {
	const userAccount = await backend.registerUser(
		'Control User',
		'control-user@example.com',
		'control initial password'
	);
	await backend.registerUser(
		'Collision User',
		'collision-route@example.com',
		'collision initial password'
	);

	assert.equal(
		(
			await authRoute.POST(
				postEvent(
					'/api/auth',
					{},
					{
						action: 'changePassword',
						currentPassword: 'control initial password',
						newPassword: 'control rotated password'
					},
					'192.0.2.30'
				) as never
			)
		).status,
		401
	);

	const crossOriginEvent = {
		...postEvent(
			'/api/auth',
			{ user: userAccount.user },
			{ action: 'updateAccountProfile', name: 'Cross Origin' },
			'192.0.2.30'
		),
		request: new Request('https://flavorithm.example/api/auth', {
			method: 'POST',
			headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
			body: JSON.stringify({ action: 'updateAccountProfile', name: 'Cross Origin' })
		})
	};
	assert.equal((await authRoute.POST(crossOriginEvent as never)).status, 403);

	assert.equal(
		(
			await authRoute.POST(
				postEvent(
					'/api/auth',
					{ user: userAccount.user, authMode: 'oidc' },
					{ action: 'updateAccountProfile', name: 'Blocked In OIDC' },
					'192.0.2.30'
				) as never
			)
		).status,
		403
	);

	const verifyToken = backend.issueEmailVerification(userAccount.user.id)!;
	backend.verifyEmailToken(verifyToken.token);
	const currentVerified = backend.getUserFromSession(userAccount.token)!;
	assert.equal(currentVerified.emailVerified, true);

	let nameCookieSet = false;
	const nameOnlyResponse = await authRoute.POST({
		...postEvent(
			'/api/auth',
			{ user: currentVerified },
			{ action: 'updateAccountProfile', name: 'Renamed Control User' },
			'192.0.2.30'
		),
		cookies: {
			get: () => userAccount.token,
			set: () => {
				nameCookieSet = true;
			},
			delete: () => undefined
		}
	} as never);
	assert.equal(nameOnlyResponse.status, 200);
	assert.equal(nameCookieSet, false);
	const nameOnlyPayload = (await nameOnlyResponse.json()) as {
		user: { name: string; email: string; emailVerified: boolean };
	};
	assert.equal(nameOnlyPayload.user.name, 'Renamed Control User');
	assert.equal(nameOnlyPayload.user.emailVerified, true);
	assert.equal(backend.getUserFromSession(userAccount.token)?.name, 'Renamed Control User');

	assert.equal(
		(
			await authRoute.POST(
				postEvent(
					'/api/auth',
					{ user: currentVerified },
					{
						action: 'updateAccountProfile',
						email: 'COLLISION-ROUTE@example.com',
						currentPassword: 'control initial password'
					},
					'192.0.2.30'
				) as never
			)
		).status,
		409
	);

	const wrongEmailPasswordResponse = await authRoute.POST(
		postEvent(
			'/api/auth',
			{ user: currentVerified },
			{
				action: 'updateAccountProfile',
				email: 'control-wrong-pw@example.com',
				currentPassword: 'wrong local password'
			},
			'192.0.2.30'
		) as never
	);
	assert.equal(wrongEmailPasswordResponse.status, 401);
	const wrongEmailPasswordBody = (await wrongEmailPasswordResponse.json()) as Record<
		string,
		unknown
	>;
	assert.equal(wrongEmailPasswordBody.error, 'Current password is incorrect');
	assert.equal('code' in wrongEmailPasswordBody, false);
	assert.equal(wrongEmailPasswordBody.code, undefined);

	const secondBrowserSession = await backend.loginUser(
		'control-user@example.com',
		'control initial password'
	);
	let emailCookieCall:
		{ name: string; value: string; options: Record<string, unknown> } | undefined;
	const emailChangeResponse = await authRoute.POST({
		...postEvent(
			'/api/auth',
			{ user: currentVerified },
			{
				action: 'updateAccountProfile',
				name: 'Renamed Control User',
				email: 'control-updated@example.com',
				currentPassword: 'control initial password'
			},
			'192.0.2.30'
		),
		cookies: {
			get: () => userAccount.token,
			set: (name: string, value: string, options: Record<string, unknown>) => {
				emailCookieCall = { name, value, options };
			},
			delete: () => undefined
		}
	} as never);
	assert.equal(emailChangeResponse.status, 200);
	const emailChangePayload = (await emailChangeResponse.json()) as {
		user: { email: string; emailVerified: boolean };
	};
	assert.equal(emailChangePayload.user.email, 'control-updated@example.com');
	assert.equal(emailChangePayload.user.emailVerified, false);
	assert.equal(emailCookieCall?.name, 'flavorithm_session');
	assert.ok(emailCookieCall?.value);
	assert.notEqual(emailCookieCall?.value, userAccount.token);
	assert.notEqual(emailCookieCall?.value, secondBrowserSession.token);
	assert.equal(backend.getUserFromSession(userAccount.token), null);
	assert.equal(backend.getUserFromSession(secondBrowserSession.token), null);
	const userAfterEmailChange = backend.getUserFromSession(emailCookieCall?.value);
	assert.equal(userAfterEmailChange?.email, 'control-updated@example.com');

	const extraPhoneSession = await backend.loginUser(
		'control-updated@example.com',
		'control initial password'
	);
	const extraTabletSession = await backend.loginUser(
		'control-updated@example.com',
		'control initial password'
	);

	let setCookieCall: { name: string; value: string; options: Record<string, unknown> } | undefined;
	const rotateEvent = {
		...postEvent(
			'/api/auth',
			{ user: userAfterEmailChange },
			{
				action: 'changePassword',
				currentPassword: 'control initial password',
				newPassword: 'control rotated password'
			},
			'192.0.2.99'
		),
		cookies: {
			get: () => emailCookieCall?.value,
			set: (name: string, value: string, options: Record<string, unknown>) => {
				setCookieCall = { name, value, options };
			},
			delete: () => undefined
		}
	};
	const rotateResponse = await authRoute.POST(rotateEvent as never);
	assert.equal(rotateResponse.status, 200);
	assert.equal(setCookieCall?.name, 'flavorithm_session');
	assert.ok(setCookieCall?.value);
	assert.notEqual(setCookieCall?.value, emailCookieCall?.value);
	assert.notEqual(setCookieCall?.value, extraPhoneSession.token);
	assert.notEqual(setCookieCall?.value, extraTabletSession.token);
	assert.equal(setCookieCall?.options.httpOnly, true);
	assert.equal(setCookieCall?.options.sameSite, 'lax');
	assert.equal(setCookieCall?.options.secure, true);
	assert.equal(backend.getUserFromSession(emailCookieCall?.value), null);
	assert.equal(backend.getUserFromSession(extraPhoneSession.token), null);
	assert.equal(backend.getUserFromSession(extraTabletSession.token), null);
	const activeAfterRotate = backend.getUserFromSession(setCookieCall?.value);
	assert.equal(activeAfterRotate?.id, userAccount.user.id);

	for (let attempt = 0; attempt < 4; attempt++) {
		const wrongAttempt = await authRoute.POST(
			postEvent(
				'/api/auth',
				{ user: activeAfterRotate },
				{
					action: 'changePassword',
					currentPassword: 'wrong local password',
					newPassword: 'another rotated password'
				},
				`192.0.2.${120 + attempt}`
			) as never
		);
		assert.equal(wrongAttempt.status, 401);
		const wrongBody = (await wrongAttempt.json()) as Record<string, unknown>;
		assert.equal(wrongBody.error, 'Current password is incorrect');
		assert.equal('code' in wrongBody, false);
		assert.equal(wrongBody.code, undefined);
	}
	const rateLimited = await authRoute.POST(
		postEvent(
			'/api/auth',
			{ user: activeAfterRotate },
			{
				action: 'changePassword',
				currentPassword: 'wrong local password',
				newPassword: 'another rotated password'
			},
			'192.0.2.150'
		) as never
	);
	assert.equal(rateLimited.status, 429);
});

test('unauthenticated password reset request and completion routes enforce per-IP and per-email rate limits', async () => {
	const previousResend = process.env.RESEND_API_KEY;
	const previousFrom = process.env.EMAIL_FROM;
	const previousOrigin = process.env.ORIGIN;
	try {
		process.env.RESEND_API_KEY = 'test-resend-rate-limit';
		process.env.EMAIL_FROM = 'Flavorithm <kitchen@example.com>';
		process.env.ORIGIN = 'https://flavorithm.example';

		// Per-email limit: max 3 reset requests per hour across distinct IPs before scrypt token hashing runs.
		for (let index = 0; index < 3; index++) {
			const ok = await authRoute.POST(
				postEvent(
					'/api/auth',
					{},
					{ action: 'requestPasswordReset', email: 'missing-reset-target@example.com' },
					`198.51.100.${10 + index}`
				) as never
			);
			assert.equal(ok.status, 200);
		}
		const emailLimited = await authRoute.POST(
			postEvent(
				'/api/auth',
				{},
				{ action: 'requestPasswordReset', email: 'missing-reset-target@example.com' },
				'198.51.100.19'
			) as never
		);
		assert.equal(emailLimited.status, 429);

		// Per-IP limit: max 5 reset requests per hour from one IP across distinct emails.
		for (let index = 0; index < 5; index++) {
			const ok = await authRoute.POST(
				postEvent(
					'/api/auth',
					{},
					{ action: 'requestPasswordReset', email: `ip-burst-${index}@example.com` },
					'198.51.100.40'
				) as never
			);
			assert.equal(ok.status, 200);
		}
		const ipLimited = await authRoute.POST(
			postEvent(
				'/api/auth',
				{},
				{ action: 'requestPasswordReset', email: 'ip-burst-extra@example.com' },
				'198.51.100.40'
			) as never
		);
		assert.equal(ipLimited.status, 429);
	} finally {
		if (previousResend === undefined) delete process.env.RESEND_API_KEY;
		else process.env.RESEND_API_KEY = previousResend;
		if (previousFrom === undefined) delete process.env.EMAIL_FROM;
		else process.env.EMAIL_FROM = previousFrom;
		if (previousOrigin === undefined) delete process.env.ORIGIN;
		else process.env.ORIGIN = previousOrigin;
	}
});

test('rate limit stays enforced at capacity and expired slots are reclaimed on a bounded sweep', () => {
	const originalDateNow = Date.now;
	let now = originalDateNow() + 10_000_000;
	Date.now = () => now;
	try {
		backend.consumeRateLimit('rate-cap:existing', 2, 300_000);
		for (let index = 0; index < 9_999; index++) {
			backend.consumeRateLimit(`rate-cap:short-${index}`, 1, 5_000);
		}
		backend.consumeRateLimit('rate-cap:existing', 2, 300_000);
		assert.throws(() => backend.consumeRateLimit('rate-cap:new', 1, 300_000), { status: 429 });
		assert.throws(() => backend.consumeRateLimit('rate-cap:existing', 2, 300_000), {
			status: 429,
			retryAfter: 300
		});

		now += 10_000;
		assert.throws(() => backend.consumeRateLimit('rate-cap:new', 1, 300_000), {
			status: 429,
			retryAfter: 50
		});
		now += 50_000;
		backend.consumeRateLimit('rate-cap:new', 1, 300_000);
		assert.throws(() => backend.consumeRateLimit('rate-cap:existing', 2, 300_000), {
			status: 429,
			retryAfter: 240
		});
	} finally {
		now += 400_000;
		backend.consumeRateLimit('rate-cap:cleanup', 1, 1);
		Date.now = originalDateNow;
	}
});

test('register with inviteCode redeems atomically without orphan solo rows, rolls back on invalid invites, and enforces auth rate limits first', async () => {
	const db = backend.getDatabase();
	const host = await backend.registerUser(
		'Invite Host',
		'invite-host-signup@example.com',
		'a secure invite host password'
	);
	const renamed = backend.renameHousehold(host.user, '  Maple Street Kitchen  ');
	assert.equal(renamed.householdName, 'Maple Street Kitchen');
	assert.equal(backend.getHouseholdName(host.user), 'Maple Street Kitchen');
	assert.equal(backend.getUserFromSession(host.token)?.householdName, 'Maple Street Kitchen');

	const validInvite = backend.createHouseholdInvite(host.user);
	const beforeCounts = {
		users: (db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count,
		households: (db.prepare('SELECT COUNT(*) AS count FROM households').get() as { count: number })
			.count,
		states: (db.prepare('SELECT COUNT(*) AS count FROM household_state').get() as { count: number })
			.count,
		prefs: (db.prepare('SELECT COUNT(*) AS count FROM user_preferences').get() as { count: number })
			.count,
		sessions: (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count: number })
			.count
	};

	// Invalid / expired / short inviteCode fails HTTP 400 and rolls back BEGIN IMMEDIATE completely.
	const badSignup = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'register',
				name: 'Rollback Guest',
				email: 'rollback-guest@example.com',
				password: 'a secure rollback password',
				inviteCode: 'not-a-real-invite'
			},
			'198.51.100.81'
		) as never
	);
	assert.equal(badSignup.status, 400);
	assert.deepEqual(await badSignup.json(), { error: 'Invalid or expired invite code' });
	assert.deepEqual(
		{
			users: (db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count,
			households: (
				db.prepare('SELECT COUNT(*) AS count FROM households').get() as { count: number }
			).count,
			states: (
				db.prepare('SELECT COUNT(*) AS count FROM household_state').get() as { count: number }
			).count,
			prefs: (
				db.prepare('SELECT COUNT(*) AS count FROM user_preferences').get() as { count: number }
			).count,
			sessions: (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count: number })
				.count
		},
		beforeCounts
	);

	// Valid inviteCode binds invite.household_id directly, sets uses_remaining = 0, and creates zero solo households or household_state rows.
	const goodSignup = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'register',
				name: 'Joined Signup Member',
				email: 'joined-signup@example.com',
				password: 'a secure joined member password',
				inviteCode: `  ${validInvite.inviteCode}  `
			},
			'198.51.100.82'
		) as never
	);
	assert.equal(goodSignup.status, 201);
	const goodBody = (await goodSignup.json()) as {
		user: { id: string; householdId: string; householdName?: string };
	};
	assert.equal(goodBody.user.householdId, host.user.householdId);
	assert.equal(goodBody.user.householdName, 'Maple Street Kitchen');
	assert.equal(
		(db.prepare('SELECT COUNT(*) AS count FROM households').get() as { count: number }).count,
		beforeCounts.households,
		'must create zero solo households rows'
	);
	assert.equal(
		(db.prepare('SELECT COUNT(*) AS count FROM household_state').get() as { count: number }).count,
		beforeCounts.states,
		'must create zero solo household_state rows'
	);
	assert.equal(
		(
			db
				.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
				.get(validInvite.inviteId) as { uses_remaining: number }
		).uses_remaining,
		0
	);
	assert.ok(
		db.prepare('SELECT 1 FROM user_preferences WHERE user_id = ?').get(goodBody.user.id),
		'must initialize user_preferences for the joined user'
	);

	// Reusing the consumed inviteCode at signup returns HTTP 400 without creating a user.
	const replaySignup = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'register',
				name: 'Replay Guest',
				email: 'replay-guest@example.com',
				password: 'a secure replay password',
				inviteCode: validInvite.inviteCode
			},
			'198.51.100.83'
		) as never
	);
	assert.equal(replaySignup.status, 400);

	// Rate limits (register-ip:, auth-email:, auth-ip:) run BEFORE checking household_invites so a valid invite remains unconsumed on HTTP 429.
	const rateLimitedInvite = backend.createHouseholdInvite(host.user);
	for (let index = 0; index < 5; index++) {
		backend.consumeRateLimit('register-ip:198.51.100.84', 5, 60 * 60 * 1000);
	}
	const rateLimitedSignup = await authRoute.POST(
		postEvent(
			'/api/auth',
			{},
			{
				action: 'register',
				name: 'Rate Limited Guest',
				email: 'rate-limited-guest@example.com',
				password: 'a secure rate limit password',
				inviteCode: rateLimitedInvite.inviteCode
			},
			'198.51.100.84'
		) as never
	);
	assert.equal(rateLimitedSignup.status, 429);
	assert.equal(
		(
			db
				.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
				.get(rateLimitedInvite.inviteId) as { uses_remaining: number }
		).uses_remaining,
		1
	);

	// External identity provisioning (OIDC / proxy) stays unchanged and provisions a named solo household.
	const oidcUser = backend.resolveExternalIdentity({
		issuer: 'https://idp.example',
		subject: 'oidc-sub-unchanged-1',
		email: 'oidc-unchanged@example.com',
		name: 'OIDC Chef',
		emailVerified: true
	});
	assert.equal(oidcUser.householdName, 'OIDC Chef’s household');
	assert.notEqual(oidcUser.householdId, host.user.householdId);
});

test('household rename enforces 2..80 trimmed bounds, owner/successor authorization, and household-user rate limits', async () => {
	const originalOwner = await backend.registerUser(
		'Original Owner',
		'rename-owner@example.com',
		'a secure rename owner password'
	);
	const invite = backend.createHouseholdInvite(originalOwner.user);
	const successor = await backend.registerUser(
		'Successor Member',
		'rename-successor@example.com',
		'a secure successor password',
		invite.inviteCode
	);

	// Non-owner cannot rename.
	const memberRename = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: successor.user },
			{ action: 'rename', name: 'Unauthorized Name' }
		) as never
	);
	assert.equal(memberRename.status, 403);

	// Bounds: < 2 trimmed chars and > 80 trimmed chars fail HTTP 400.
	const tooShort = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: originalOwner.user },
			{ action: 'rename', name: ' X ' }
		) as never
	);
	assert.equal(tooShort.status, 400);
	const tooLong = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: originalOwner.user },
			{ action: 'rename', name: 'K'.repeat(81) }
		) as never
	);
	assert.equal(tooLong.status, 400);

	// Original owner renames household; successor owner promoted after leaveHousehold can also rename.
	const ownerRename = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: originalOwner.user },
			{ action: 'rename', name: '  Cedar House Kitchen  ' }
		) as never
	);
	assert.equal(ownerRename.status, 200);
	assert.equal(((await ownerRename.json()) as { name: string }).name, 'Cedar House Kitchen');

	backend.leaveHousehold(originalOwner.user);
	const refreshedSuccessor = backend.getUserFromSession(successor.token)!;
	const successorRename = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: refreshedSuccessor },
			{ action: 'rename', name: 'Successor’s Shared Table' }
		) as never
	);
	assert.equal(successorRename.status, 200);
	const successorData = (await successorRename.json()) as { name: string; canManage: boolean };
	assert.equal(successorData.name, 'Successor’s Shared Table');
	assert.equal(successorData.canManage, true);

	// Rate limit under household-user: (40 per hour; 2 already consumed above).
	for (let index = 0; index < 38; index++) {
		backend.consumeRateLimit(`household-user:${refreshedSuccessor.id}`, 40, 60 * 60 * 1000);
	}
	const limitedRename = await householdRoute.POST(
		postEvent(
			'/api/household',
			{ user: refreshedSuccessor },
			{ action: 'rename', name: 'Rate Limited Rename' }
		) as never
	);
	assert.equal(limitedRename.status, 429);
});

const brotliCompressAsync = promisify(brotliCompress);

async function trackScryptRequests<T>(
	fn: () => Promise<T>,
	onFirstScrypt?: () => void
): Promise<{ result: T; total: number; peak: number }> {
	let active = 0;
	let peak = 0;
	let total = 0;
	let notifiedFirst = false;
	const activeIds = new Set<number>();
	const hook = createHook({
		init(asyncId, type) {
			if (type === 'SCRYPTREQUEST') {
				total += 1;
				active += 1;
				activeIds.add(asyncId);
				if (active > peak) peak = active;
				if (!notifiedFirst && active === 2) {
					notifiedFirst = true;
					onFirstScrypt?.();
				}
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

function median(values: number[]): number {
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.floor(sorted.length / 2)]!;
}

test('20-login /api/auth bursts cap scrypt at two threads so Brotli compression and dnsLookup stay responsive, and reset routes run zero scrypt', async () => {
	const stateRoute = await import('../src/routes/api/state/+server.ts');
	const burstAccount = await backend.registerUser(
		'Burst Chef',
		'burst-chef@example.com',
		'burst chef valid password'
	);
	const ssoResetTarget = backend.resolveExternalIdentity({
		issuer: 'https://idp.example.com',
		subject: 'burst-sso-subject',
		email: 'burst-sso@example.com',
		name: 'Burst SSO',
		emailVerified: true
	});
	const stateResponse = await stateRoute.GET({
		locals: { user: burstAccount.user, authMode: 'local', managedAuth: false }
	} as never);
	const stateBuffer = Buffer.from(await stateResponse.text(), 'utf8');
	assert.ok(stateBuffer.byteLength >= 1_024);

	const compressStateBrotli = () =>
		brotliCompressAsync(stateBuffer, {
			params: {
				[zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
				[zlibConstants.BROTLI_PARAM_QUALITY]: 4
			}
		});

	// Warm up zlib and DNS resolution before timing under contention.
	await compressStateBrotli();
	await dnsLookup('localhost');

	const brotliSamplesMs: number[] = [];
	const dnsSamplesMs: number[] = [];
	let startProbes!: () => void;
	const twoScryptActive = new Promise<void>((resolve) => {
		startProbes = resolve;
	});

	const burstIp = '198.51.100.210';
	const burstStart = performance.now();
	const loginBurst = await trackScryptRequests(async () => {
		const authPromises = Array.from({ length: 20 }, (_, index) =>
			authRoute.POST(
				postEvent(
					'/api/auth',
					{ authMode: 'local' },
					index === 0
						? {
								action: 'login',
								email: burstAccount.user.email,
								password: 'burst chef valid password'
							}
						: {
								action: 'login',
								email: `burst-attempt-${index}@example.com`,
								password: 'incorrect burst password'
							},
					burstIp
				) as never
			)
		);

		await twoScryptActive;
		for (let sample = 0; sample < 5; sample++) {
			const tBrotli = performance.now();
			const compressed = await compressStateBrotli();
			brotliSamplesMs.push(performance.now() - tBrotli);
			assert.ok(compressed.byteLength > 0);

			const tDns = performance.now();
			const resolved = await dnsLookup('localhost');
			dnsSamplesMs.push(performance.now() - tDns);
			assert.ok(resolved.address);
		}

		return Promise.all(authPromises);
	}, startProbes);
	const totalBurstMs = performance.now() - burstStart;

	assert.equal(loginBurst.total, 20);
	assert.equal(loginBurst.peak, 2);
	assert.equal(loginBurst.result[0]!.status, 200);
	for (let index = 1; index < loginBurst.result.length; index++) {
		assert.equal(loginBurst.result[index]!.status, 401);
	}
	const twentyFirst = await authRoute.POST(
		postEvent(
			'/api/auth',
			{ authMode: 'local' },
			{
				action: 'login',
				email: 'burst-overflow@example.com',
				password: 'incorrect burst password'
			},
			burstIp
		) as never
	);
	assert.equal(twentyFirst.status, 429);

	const brotliP50Ms = median(brotliSamplesMs);
	const dnsP50Ms = median(dnsSamplesMs);
	assert.ok(
		brotliP50Ms < 50 && brotliP50Ms < totalBurstMs * 0.25,
		`Expected Brotli p50 (${brotliP50Ms.toFixed(2)}ms) to stay well below burst duration (${totalBurstMs.toFixed(2)}ms)`
	);
	assert.ok(
		dnsP50Ms < 50 && dnsP50Ms < totalBurstMs * 0.25,
		`Expected dnsLookup p50 (${dnsP50Ms.toFixed(2)}ms) to stay well below burst duration (${totalBurstMs.toFixed(2)}ms)`
	);

	// Reset issuance (unknown, SSO, and local accounts) and invalid reset completions must use zero scrypt.
	const previousResend = process.env.RESEND_API_KEY;
	const previousFrom = process.env.EMAIL_FROM;
	const previousOrigin = process.env.ORIGIN;
	const originalFetch = globalThis.fetch;
	let emailedResetLink = '';
	try {
		process.env.RESEND_API_KEY = 'test-resend-zero-scrypt';
		process.env.EMAIL_FROM = 'Flavorithm <kitchen@example.com>';
		process.env.ORIGIN = 'https://flavorithm.example';
		globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
			const payload = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
			const match = payload.text?.match(/https:\/\/flavorithm\.example\/\?reset=([^\s]+)/);
			if (match?.[1]) emailedResetLink = decodeURIComponent(match[1]);
			return new Response(JSON.stringify({ id: 'email-ok' }), { status: 202 });
		}) as typeof fetch;

		backend.getDatabase().prepare('DELETE FROM password_reset_tokens').run();
		const resetBurst = await trackScryptRequests(async () => {
			const responses = await Promise.all([
				...Array.from({ length: 12 }, (_, index) =>
					authRoute.POST(
						postEvent(
							'/api/auth',
							{ authMode: 'local' },
							{ action: 'requestPasswordReset', email: `missing-burst-${index}@example.com` },
							`203.0.113.${50 + index}`
						) as never
					)
				),
				authRoute.POST(
					postEvent(
						'/api/auth',
						{ authMode: 'local' },
						{ action: 'requestPasswordReset', email: ssoResetTarget.email },
						'203.0.113.90'
					) as never
				),
				authRoute.POST(
					postEvent(
						'/api/auth',
						{ authMode: 'local' },
						{ action: 'requestPasswordReset', email: burstAccount.user.email },
						'203.0.113.91'
					) as never
				),
				authRoute.POST(
					postEvent(
						'/api/auth',
						{ authMode: 'local' },
						{
							action: 'resetPassword',
							token: randomBytes(32).toString('base64url'),
							password: 'invalid token password 123'
						},
						'203.0.113.92'
					) as never
				)
			]);
			return responses;
		});

		assert.equal(resetBurst.total, 0);
		assert.equal(resetBurst.peak, 0);
		for (let index = 0; index < 14; index++) {
			assert.equal(resetBurst.result[index]!.status, 200);
		}
		assert.equal(resetBurst.result[14]!.status, 400);
		assert.ok(emailedResetLink.length >= 20);
	} finally {
		globalThis.fetch = originalFetch;
		if (previousResend === undefined) delete process.env.RESEND_API_KEY;
		else process.env.RESEND_API_KEY = previousResend;
		if (previousFrom === undefined) delete process.env.EMAIL_FROM;
		else process.env.EMAIL_FROM = previousFrom;
		if (previousOrigin === undefined) delete process.env.ORIGIN;
		else process.env.ORIGIN = previousOrigin;
	}
});

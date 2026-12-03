import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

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
	const unconfirmedBody = (await unconfirmedJoin.json()) as { error: string; code?: string };
	assert.equal(unconfirmedBody.code, 'confirm_replace');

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

test('consumeRateLimit caps buckets at 10,000, retains active keys, throttles sweeps, and survives backward clock shifts', () => {
	const originalDateNow = Date.now;
	let mockNow = originalDateNow() + 10_000_000;
	Date.now = () => mockNow;
	try {
		// Seed keys that will be refreshed via increment, window reset, and 429 rejection,
		// followed by cold keys that must be evicted ahead of the refreshed active keys.
		backend.consumeRateLimit('rate-cap:incremented', 2, 300_000);
		backend.consumeRateLimit('rate-cap:window-reset', 1, 1_000);
		backend.consumeRateLimit('ai-user:probed-target', 1, 300_000);
		backend.consumeRateLimit('rate-cap:cold-evict-1', 1, 300_000);
		backend.consumeRateLimit('rate-cap:cold-evict-2', 1, 300_000);
		backend.consumeRateLimit('rate-cap:cold-evict-3', 1, 300_000);

		mockNow += 2_000;
		// Refresh via increment (count -> 2).
		backend.consumeRateLimit('rate-cap:incremented', 2, 300_000);
		// Refresh via expired-window reset (count -> 1, new 300s window).
		backend.consumeRateLimit('rate-cap:window-reset', 1, 300_000);
		// Refresh via 429 hit and verify message + retryAfter stay intact.
		assert.throws(() => backend.consumeRateLimit('ai-user:probed-target', 1, 300_000), {
			name: 'ApiError',
			status: 429,
			retryAfter: 298,
			message: 'Hourly AI limit reached (1 requests per hour). Try again in 5 minutes.'
		});

		// Fill remaining 9,997 slots (3 active + 9,997 filler = 10,000 total buckets).
		for (let index = 0; index < 9_997; index++) {
			backend.consumeRateLimit(`rate-cap:filler-${index}`, 1, 300_000);
		}

		// Cold keys inserted before the active-key refreshes were evicted at the 10,000 cap.
		// Checking the 3 cold keys re-inserts them at the newest end and evicts filler-0..2,
		// so inspect the 3 refreshed active keys first while they sit at positions 0..2.
		assert.throws(() => backend.consumeRateLimit('rate-cap:incremented', 2, 300_000), {
			status: 429,
			retryAfter: 298,
			message: 'Too many attempts. Try again in 5 minutes.'
		});
		assert.throws(() => backend.consumeRateLimit('rate-cap:window-reset', 1, 300_000), {
			status: 429,
			retryAfter: 300
		});
		assert.throws(() => backend.consumeRateLimit('ai-user:probed-target', 1, 300_000), {
			status: 429,
			retryAfter: 298
		});
		// Cold keys were evicted when capacity reached 10,000, so they accept a fresh attempt.
		backend.consumeRateLimit('rate-cap:cold-evict-1', 1, 300_000);
		backend.consumeRateLimit('rate-cap:cold-evict-2', 1, 300_000);
		backend.consumeRateLimit('rate-cap:cold-evict-3', 1, 300_000);
		// And the oldest surviving filler keys (filler-0..2) were just evicted by those 3 insertions,
		// whereas filler-3 (the 10,000th newest entry before this check) is still retained.
		assert.throws(() => backend.consumeRateLimit('rate-cap:filler-3', 1, 300_000), { status: 429 });
		backend.consumeRateLimit('rate-cap:filler-0', 1, 300_000);

		// Advance past all 300s windows + 60s cleanup interval so a sweep clears prior buckets
		// and records lastRateLimitCleanupAt = sweepStart.
		mockNow += 400_000;
		const sweepStart = mockNow;
		backend.consumeRateLimit('rate-sweep:live-oldest', 1, 300_000);
		for (let index = 0; index < 5_000; index++) {
			backend.consumeRateLimit(`rate-sweep:short-${index}`, 1, 5_000);
		}
		for (let index = 0; index < 4_999; index++) {
			backend.consumeRateLimit(`rate-sweep:live-fill-${index}`, 1, 300_000);
		}

		// After 10s (< 60s cleanup interval), the 5,000 short buckets are expired,
		// but sweeps are throttled: inserting one new key hits the 10,000 cap and evicts live-oldest.
		mockNow = sweepStart + 10_000;
		backend.consumeRateLimit('rate-sweep:within-cooldown', 1, 300_000);
		backend.consumeRateLimit('rate-sweep:live-oldest', 1, 300_000);

		// Once 60s elapses from sweepStart, the next call sweeps all remaining expired short buckets,
		// freeing ~5,000 slots so 4,000 new insertions do not evict live-fill-0.
		mockNow = sweepStart + 60_000;
		for (let index = 0; index < 4_000; index++) {
			backend.consumeRateLimit(`rate-sweep:after-cooldown-${index}`, 1, 300_000);
		}
		assert.throws(() => backend.consumeRateLimit('rate-sweep:live-fill-0', 1, 300_000), {
			status: 429
		});

		// Step Date.now backward (simulating mock clock reset after a future sweep timestamp)
		// and verify sweeps still resume after 60s at the earlier timeline.
		mockNow = originalDateNow() + 1_000_000;
		const resetBaseline = mockNow;
		backend.consumeRateLimit('rate-clock:live-sentinel', 1, 300_000);
		for (let index = 0; index < 5_000; index++) {
			backend.consumeRateLimit(`rate-clock:short-${index}`, 1, 5_000);
		}
		for (let index = 0; index < 4_999; index++) {
			backend.consumeRateLimit(`rate-clock:live-fill-${index}`, 1, 300_000);
		}
		mockNow = resetBaseline + 60_000;
		for (let index = 0; index < 4_000; index++) {
			backend.consumeRateLimit(`rate-clock:after-reset-${index}`, 1, 300_000);
		}
		assert.throws(() => backend.consumeRateLimit('rate-clock:live-sentinel', 1, 300_000), {
			status: 429
		});

		// Expire synthetic test buckets before restoring Date.now.
		mockNow += 400_000;
		backend.consumeRateLimit('rate-clock:cleanup', 1, 1);
	} finally {
		Date.now = originalDateNow;
	}
});

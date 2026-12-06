export const USER_ID_HEADER = 'X-Flavorithm-User-Id';
export const HOUSEHOLD_ID_HEADER = 'X-Flavorithm-Household-Id';
export const EXPECTED_USER_ID_PARAM = 'expectedUserId';
export const EXPECTED_HOUSEHOLD_ID_PARAM = 'expectedHouseholdId';
export const IDENTITY_MISMATCH_CODE = 'identity_mismatch';
export const IDENTITY_MISMATCH_MESSAGE =
	'Your account or household changed. Reload the latest kitchen and try again.';

const PUBLIC_AUTH_ACTIONS = new Set([
	'register',
	'login',
	'requestPasswordReset',
	'resetPassword',
	'verifyEmail'
]);

export type TabIdentity = {
	id?: string | null;
	userId?: string | null;
	householdId?: string | null;
};

export function identityHeaders(identity?: TabIdentity | null): Record<string, string> {
	if (!identity) return {};
	const headers: Record<string, string> = {};
	const userId = (identity.userId ?? identity.id)?.trim();
	const householdId = identity.householdId?.trim();
	if (userId) headers[USER_ID_HEADER] = userId;
	if (householdId) headers[HOUSEHOLD_ID_HEADER] = householdId;
	return headers;
}

export function shouldAttachIdentityHeaders(url: string, method: string, body?: unknown): boolean {
	if (url === '/api/auth') {
		if (method.toUpperCase() === 'GET') return false;
		if (
			body &&
			typeof body === 'object' &&
			'action' in body &&
			typeof (body as { action?: unknown }).action === 'string' &&
			PUBLIC_AUTH_ACTIONS.has((body as { action: string }).action)
		) {
			return false;
		}
	}
	return true;
}

export function isIdentityMismatch(status: number, code?: unknown): boolean {
	return status === 409 && code === IDENTITY_MISMATCH_CODE;
}

function safeParseUrl(rawUrl: string): URL | undefined {
	try {
		return new URL(rawUrl);
	} catch {
		return undefined;
	}
}

export function hasIdentityPreconditionMismatch(
	actual: { id: string; householdId?: string },
	input?: {
		request?: Request;
		url?: URL;
		body?: unknown;
		checkHousehold?: boolean;
	}
): boolean {
	if (!input) return false;
	const checkHousehold = input.checkHousehold ?? true;
	const resolvedUrl = input.url ?? (input.request ? safeParseUrl(input.request.url) : undefined);

	const headerUserId = input.request?.headers.get(USER_ID_HEADER);
	if (headerUserId !== null && headerUserId !== undefined && headerUserId.trim() !== actual.id) {
		return true;
	}

	const queryUserId = resolvedUrl?.searchParams.get(EXPECTED_USER_ID_PARAM);
	if (queryUserId !== null && queryUserId !== undefined && queryUserId.trim() !== actual.id) {
		return true;
	}

	if (checkHousehold) {
		const headerHouseholdId = input.request?.headers.get(HOUSEHOLD_ID_HEADER);
		if (
			headerHouseholdId !== null &&
			headerHouseholdId !== undefined &&
			headerHouseholdId.trim() !== actual.householdId
		) {
			return true;
		}

		const queryHouseholdId = resolvedUrl?.searchParams.get(EXPECTED_HOUSEHOLD_ID_PARAM);
		if (
			queryHouseholdId !== null &&
			queryHouseholdId !== undefined &&
			queryHouseholdId.trim() !== actual.householdId
		) {
			return true;
		}
	}

	if (input.body && typeof input.body === 'object' && !Array.isArray(input.body)) {
		const record = input.body as Record<string, unknown>;
		if (
			EXPECTED_USER_ID_PARAM in record &&
			record[EXPECTED_USER_ID_PARAM] !== undefined &&
			record[EXPECTED_USER_ID_PARAM] !== actual.id
		) {
			return true;
		}
		if (
			checkHousehold &&
			EXPECTED_HOUSEHOLD_ID_PARAM in record &&
			record[EXPECTED_HOUSEHOLD_ID_PARAM] !== undefined &&
			record[EXPECTED_HOUSEHOLD_ID_PARAM] !== actual.householdId
		) {
			return true;
		}
	}

	return false;
}

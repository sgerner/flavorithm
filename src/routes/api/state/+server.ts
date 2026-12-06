import type { RequestHandler } from './$types';
import {
	ApiError,
	assertSameOrigin,
	errorResponse,
	getState,
	getStateEtag,
	readJson,
	saveStateWithEtag,
	validateAppState
} from '#lib/server/db.ts';

export const GET: RequestHandler = async ({ locals }) => {
	try {
		if (!locals.user)
			return Response.json(
				{ error: 'Authentication required', code: 'session_expired' },
				{ status: 401 }
			);
		const state = getState(locals.user);
		return Response.json(
			{ state, userId: locals.user.id, householdId: locals.user.householdId },
			{ headers: state ? { ETag: getStateEtag(locals.user) } : {} }
		);
	} catch (error) {
		return errorResponse(error);
	}
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	try {
		assertSameOrigin(request);
		if (!locals.user) throw new ApiError(401, 'Authentication required', 'session_expired');
		const body = await readJson(request);
		if (typeof body !== 'object' || body === null || !('state' in body))
			throw new ApiError(400, 'A state object is required');
		if (
			('expectedUserId' in body && body.expectedUserId !== locals.user.id) ||
			('expectedHouseholdId' in body && body.expectedHouseholdId !== locals.user.householdId)
		)
			throw new ApiError(409, 'Your account or household changed. Reload before syncing.');
		const state = validateAppState(body.state);
		if (!state) throw new ApiError(400, 'State data is invalid or too large');
		const { state: saved, etag } = saveStateWithEtag(locals.user, state, {
			ifMatch: request.headers.get('if-match'),
			ifNoneMatch: request.headers.get('if-none-match')
		});
		return Response.json({ state: saved }, { headers: { ETag: etag } });
	} catch (error) {
		return errorResponse(error);
	}
};

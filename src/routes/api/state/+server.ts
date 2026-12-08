import type { RequestHandler } from './$types';
import {
	ApiError,
	assertIdentityPreconditions,
	assertSameOrigin,
	errorResponse,
	getState,
	getStateEtag,
	readJson,
	saveStateWithEtag,
	validateAppStateForSave
} from '#lib/server/db.ts';

export const GET: RequestHandler = async ({ locals, request, url }) => {
	try {
		if (!locals.user) return Response.json({ error: 'Authentication required' }, { status: 401 });
		assertIdentityPreconditions(locals.user, { request, url });
		const state = getState(locals.user);
		return Response.json(
			{ state, userId: locals.user.id, householdId: locals.user.householdId },
			{ headers: state ? { ETag: getStateEtag(locals.user) } : {} }
		);
	} catch (error) {
		return errorResponse(error);
	}
};

export const PUT: RequestHandler = async ({ request, locals, url }) => {
	try {
		assertSameOrigin(request);
		if (!locals.user) throw new ApiError(401, 'Authentication required');
		assertIdentityPreconditions(locals.user, { request, url });
		const body = await readJson(request);
		if (typeof body !== 'object' || body === null || !('state' in body))
			throw new ApiError(400, 'A state object is required');
		assertIdentityPreconditions(locals.user, { body });
		const state = validateAppStateForSave(body.state);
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

import type { RequestHandler } from './$types';
import {
	ApiError,
	assertIdentityPreconditions,
	assertSameOrigin,
	errorResponse
} from '#lib/server/db.ts';
import { findMissingCoverIds } from '#lib/server/recipe-covers.ts';

export const POST: RequestHandler = async ({ request, locals, url }) => {
	try {
		assertSameOrigin(request);
		if (!locals.user) throw new ApiError(401, 'Sign in to check cover photos.');
		assertIdentityPreconditions(locals.user, { request, url });
		const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
		if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.ids)) {
			throw new ApiError(400, 'Cover photo identifiers must be an array.');
		}
		const missing = findMissingCoverIds(locals.user.householdId, body.ids, locals.user.id);
		return Response.json({ missing });
	} catch (error) {
		return errorResponse(error);
	}
};

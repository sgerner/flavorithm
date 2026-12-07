import type { RequestHandler } from './$types';
import { assertIdentityPreconditions, errorResponse, getState } from '#lib/server/db.ts';
import { readCoversForState } from '#lib/server/recipe-covers.ts';

export const GET: RequestHandler = async ({ locals, request, url }) => {
	try {
		if (!locals.user) return Response.json({ error: 'Authentication required' }, { status: 401 });
		assertIdentityPreconditions(locals.user, { request, url });
		const state = getState(locals.user);
		const covers = readCoversForState(locals.user.householdId, state);
		return Response.json(
			{
				exportedAt: new Date().toISOString(),
				user: locals.user,
				state,
				...(Object.keys(covers).length > 0 ? { covers } : {})
			},
			{
				headers: { 'Content-Disposition': 'attachment; filename="flavorithm-data.json"' }
			}
		);
	} catch (error) {
		return errorResponse(error);
	}
};

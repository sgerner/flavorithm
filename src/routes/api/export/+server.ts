import type { RequestHandler } from './$types';
import { assertIdentityPreconditions, errorResponse, getState } from '#lib/server/db.ts';

export const GET: RequestHandler = async ({ locals, request, url }) => {
	try {
		if (!locals.user) return Response.json({ error: 'Authentication required' }, { status: 401 });
		assertIdentityPreconditions(locals.user, { request, url });
		return Response.json(
			{
				exportedAt: new Date().toISOString(),
				user: locals.user,
				state: getState(locals.user)
			},
			{
				headers: { 'Content-Disposition': 'attachment; filename="flavorithm-data.json"' }
			}
		);
	} catch (error) {
		return errorResponse(error);
	}
};

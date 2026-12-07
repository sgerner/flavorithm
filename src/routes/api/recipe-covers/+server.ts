import type { RequestHandler } from './$types';
import {
	ApiError,
	assertIdentityPreconditions,
	assertSameOrigin,
	errorResponse
} from '#lib/server/db.ts';
import { restoreVerifiedCover, storeCover } from '#lib/server/recipe-covers.ts';
import { MAX_COVER_BYTES } from '#lib/domain.ts';

export const POST: RequestHandler = async ({ request, locals, url }) => {
	try {
		assertSameOrigin(request);
		if (!locals.user) throw new ApiError(401, 'Sign in to upload a cover photo.');
		assertIdentityPreconditions(locals.user, { request, url });
		if (request.headers.get('content-type') !== 'image/jpeg')
			throw new ApiError(400, 'Upload a JPEG cover photo.');
		const reader = request.body?.getReader();
		if (!reader) throw new ApiError(400, 'A photo is required.');
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.length;
				if (size > MAX_COVER_BYTES) {
					await reader.cancel();
					throw new ApiError(413, 'Cover photo is too large.');
				}
				chunks.push(value);
			}
		} finally {
			reader.releaseLock();
		}
		const bytes = Buffer.concat(chunks);
		const expectedCoverId = request.headers.get('x-flavorithm-cover-id')?.trim();
		const image = expectedCoverId
			? await restoreVerifiedCover(locals.user.householdId, expectedCoverId, bytes, locals.user.id)
			: await storeCover(locals.user.householdId, bytes, locals.user.id);
		return Response.json({ image });
	} catch (error) {
		return errorResponse(error);
	}
};

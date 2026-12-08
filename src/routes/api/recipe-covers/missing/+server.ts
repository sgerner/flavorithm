import type { RequestHandler } from './$types';
import {
	ApiError,
	assertIdentityPreconditions,
	assertSameOrigin,
	errorResponse
} from '#lib/server/db.ts';
import { findMissingCoverIds } from '#lib/server/recipe-covers.ts';

const MAX_REQUEST_BODY_BYTES = 64 * 1024;

async function readBoundedJson(request: Request): Promise<unknown> {
	const declaredLength = Number(request.headers.get('content-length'));
	if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) {
		throw new ApiError(413, 'Cover photo request is too large.');
	}
	if (!request.body) throw new ApiError(400, 'Cover photo identifiers must be an array.');
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > MAX_REQUEST_BODY_BYTES) {
				await reader.cancel();
				throw new ApiError(413, 'Cover photo request is too large.');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new ApiError(400, 'Cover photo identifiers must be valid JSON.');
	}
}

export const POST: RequestHandler = async ({ request, locals, url }) => {
	try {
		assertSameOrigin(request);
		if (!locals.user) throw new ApiError(401, 'Sign in to check cover photos.');
		assertIdentityPreconditions(locals.user, { request, url });
		const body = (await readBoundedJson(request)) as { ids?: unknown } | null;
		if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.ids)) {
			throw new ApiError(400, 'Cover photo identifiers must be an array.');
		}
		const missing = findMissingCoverIds(locals.user.householdId, body.ids, locals.user.id);
		return Response.json({ missing });
	} catch (error) {
		return errorResponse(error);
	}
};

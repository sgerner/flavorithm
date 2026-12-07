import {
	createAIRouteState,
	resolveChatGPTRouteTarget,
	runWithChatGPTTarget
} from '#lib/server/host-ai.ts';
import { mapSignedInAIRouteError, sessionExpiredResponse } from '#lib/server/ai-route-errors.ts';
import { assertIdentityPreconditions } from '#lib/server/db.ts';
import type { RequestHandler } from './$types';
import {
	AIRequestError,
	getCompactPublicModelCatalogJson,
	getPublicModelCatalog,
	resolveChatGPTModelCatalog
} from '#lib/server/ai.ts';

export const GET: RequestHandler = async ({ locals, fetch, url, request }) => {
	if (!locals.user) return sessionExpiredResponse();
	const currentUser = locals.user;
	const routeState = createAIRouteState({
		isChatGPTProvider: url.searchParams.get('connection') === 'chatgpt'
	});

	try {
		assertIdentityPreconditions(currentUser, { request, url });
		if (request?.signal?.aborted) {
			throw new AIRequestError('The AI request was cancelled.', 499, { code: 'request_cancelled' });
		}
		if (routeState.isChatGPTProvider) {
			const target = resolveChatGPTRouteTarget({
				userId: currentUser.id,
				accountId: url.searchParams.get('accountId'),
				routeState,
				trimAccountId: false,
				onHostConnectionId: 'resolve-or-null'
			});
			if (!target) {
				return Response.json(
					{ providers: [{ id: 'chatgpt', name: 'ChatGPT plan', models: [] }] },
					{ headers: { 'cache-control': 'no-store' } }
				);
			}
			const refresh = url.searchParams.get('refresh') === '1';
			const catalogPromise = getPublicModelCatalog(fetch).catch(() => null);
			const result = await runWithChatGPTTarget(target, fetch, (connection, fetcher) =>
				resolveChatGPTModelCatalog(
					connection.accessToken,
					fetcher,
					() => catalogPromise,
					undefined,
					request?.signal,
					{
						userId: connection.userId,
						accountId: connection.accountId,
						codex: connection.codex,
						refresh
					}
				)
			);
			if (request?.signal?.aborted) {
				throw new AIRequestError('The AI request was cancelled.', 499, {
					code: 'request_cancelled'
				});
			}
			return Response.json(result, {
				headers: { 'cache-control': 'no-store' }
			});
		}
		return new Response(await getCompactPublicModelCatalogJson(fetch, request?.signal), {
			headers: {
				'content-type': 'application/json',
				'cache-control': 'private, max-age=3600'
			}
		});
	} catch (error) {
		return mapSignedInAIRouteError(error, {
			userId: currentUser.id,
			...routeState,
			fallbackMessage: 'The model catalog could not be loaded.'
		});
	}
};

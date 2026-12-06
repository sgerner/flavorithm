import { getHostAIFor, HOST_CONNECTION_ID } from '#lib/server/host-ai.ts';
import { mapSignedInAIRouteError, sessionExpiredResponse } from '#lib/server/ai-route-errors.ts';
import { ChatGPTOAuthError, withChatGPTConnection } from '#lib/server/chatgpt-oauth.ts';
import { getChatGPTAccount } from '#lib/server/oauth-storage.ts';
import { ApiError, assertIdentityPreconditions } from '#lib/server/db.ts';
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
	let usingHostAI = false;
	let hostTarget: { userId: string; accountId: string } | null = null;
	let personalAccountId = '';
	const isChatGPTProvider = url.searchParams.get('connection') === 'chatgpt';

	try {
		assertIdentityPreconditions(currentUser, { request, url });
		if (request?.signal?.aborted) {
			throw new AIRequestError('The AI request was cancelled.', 499, { code: 'request_cancelled' });
		}
		if (isChatGPTProvider) {
			const accountId = url.searchParams.get('accountId');
			if (!accountId) throw new ApiError(400, 'Select a connected ChatGPT account.');
			const isHostAccount = accountId === HOST_CONNECTION_ID;
			const host = isHostAccount ? getHostAIFor(currentUser.id) : null;
			if (isHostAccount) {
				if (!host) {
					return Response.json(
						{ providers: [{ id: 'chatgpt', name: 'ChatGPT plan', models: [] }] },
						{ headers: { 'cache-control': 'no-store' } }
					);
				}
				usingHostAI = true;
				hostTarget = { userId: host.userId, accountId: host.accountId };
			} else {
				personalAccountId = accountId;
			}
			const targetUserId = hostTarget?.userId ?? currentUser.id;
			const targetAccountId = hostTarget?.accountId ?? accountId;
			if (!getChatGPTAccount(targetUserId, targetAccountId)) {
				throw new ChatGPTOAuthError(
					404,
					'ChatGPT account was not found.',
					'chatgpt_account_not_found'
				);
			}
			const refresh = url.searchParams.get('refresh') === '1';
			const catalogPromise = getPublicModelCatalog(fetch).catch(() => null);
			const result = await withChatGPTConnection(
				targetUserId,
				targetAccountId,
				fetch,
				(connection) =>
					resolveChatGPTModelCatalog(
						connection.accessToken,
						connection.fetcher,
						() => catalogPromise,
						undefined,
						request?.signal,
						{
							userId: targetUserId,
							accountId: targetAccountId,
							codex: connection.codex,
							refresh
						}
					),
				{ sharedHost: usingHostAI }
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
			usingHostAI,
			hostTarget,
			personalAccountId,
			isChatGPTProvider,
			fallbackMessage: 'The model catalog could not be loaded.'
		});
	}
};

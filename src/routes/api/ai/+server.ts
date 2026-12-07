import {
	createAIRouteState,
	createAIUserQuotaConsumer,
	resolveChatGPTRouteTarget,
	resolveHostAIPrecedence,
	runWithChatGPTTarget
} from '#lib/server/host-ai.ts';
import { mapSignedInAIRouteError, sessionExpiredResponse } from '#lib/server/ai-route-errors.ts';
import type { RequestEvent } from './$types';
import {
	AIRequestError,
	parseAIRequest,
	runAIRequest,
	validateAIRequest,
	withHostAIOverride,
	type SecureRecipePageFetcher
} from '#lib/server/ai.ts';
import { assertIdentityPreconditions, assertSameOrigin } from '#lib/server/db.ts';

const MAX_REQUEST_BYTES = 9_000_000;

export type AIRouteOptions = {
	pageFetcher?: SecureRecipePageFetcher;
};

export const POST = async (event: RequestEvent, options: AIRouteOptions = {}) => {
	let user: NonNullable<typeof event.locals.user> | null = null;
	const routeState = createAIRouteState();
	try {
		assertSameOrigin(event.request);
		user = event.locals.user;
		if (!user) return sessionExpiredResponse();
		const currentUser = user;
		assertIdentityPreconditions(currentUser, { request: event.request, url: event.url });

		if (event.request.signal.aborted) {
			throw new AIRequestError('The AI request was cancelled.', 499, { code: 'request_cancelled' });
		}

		const contentLength = Number(event.request.headers.get('content-length') ?? 0);
		if (contentLength > MAX_REQUEST_BYTES) {
			throw new AIRequestError('Request is too large.', 413);
		}

		let body: unknown;
		try {
			const raw = await readLimitedBody(event.request);
			body = JSON.parse(raw);
		} catch (error) {
			if (error instanceof AIRequestError) throw error;
			if (event.request.signal.aborted) {
				throw new AIRequestError('The AI request was cancelled.', 499, {
					code: 'request_cancelled'
				});
			}
			throw new AIRequestError('Request body must contain valid JSON.');
		}
		assertIdentityPreconditions(currentUser, { body });

		let request = parseAIRequest(body, event.request.signal);
		const isSearch = request.action === 'search';
		const precedence = isSearch
			? null
			: resolveHostAIPrecedence(currentUser.id, request, routeState);
		if (precedence?.usingHostAI) {
			request = withHostAIOverride(request, precedence.host, event.request.signal);
		}

		const consumeQuotaOnce = createAIUserQuotaConsumer(currentUser.id);
		routeState.isChatGPTProvider = request.provider === 'chatgpt' && !isSearch;

		if (routeState.isChatGPTProvider) {
			const target = resolveChatGPTRouteTarget({
				userId: currentUser.id,
				accountId: request.connectionId,
				routeState,
				host: precedence?.host ?? null,
				usingHostAI: routeState.usingHostAI
			});
			const validatedRequest = validateAIRequest(request, {
				signal: event.request.signal,
				requireRouteConnectionId: true
			});
			if (request.action === 'capture') {
				const result = await runAIRequest(
					validatedRequest,
					event.fetch,
					options.pageFetcher,
					undefined,
					event.request.signal,
					consumeQuotaOnce,
					(execute) => runWithChatGPTTarget(target, event.fetch, execute)
				);
				return Response.json(result, {
					headers: { 'cache-control': 'no-store' }
				});
			}
			consumeQuotaOnce();
			const result = await runWithChatGPTTarget(target, event.fetch, (connection, fetcher) =>
				runAIRequest(
					validatedRequest,
					fetcher,
					options.pageFetcher,
					connection,
					event.request.signal,
					consumeQuotaOnce
				)
			);
			return Response.json(result, {
				headers: { 'cache-control': 'no-store' }
			});
		}

		const validatedRequest = validateAIRequest(request, {
			signal: event.request.signal,
			requireRouteConnectionId: true
		});
		return Response.json(
			await runAIRequest(
				validatedRequest,
				event.fetch,
				options.pageFetcher,
				undefined,
				event.request.signal,
				consumeQuotaOnce
			),
			{
				headers: { 'cache-control': 'no-store' }
			}
		);
	} catch (error) {
		return mapSignedInAIRouteError(error, {
			userId: user?.id ?? '',
			...routeState,
			fallbackMessage: 'The AI request could not be completed.'
		});
	}
};

async function readLimitedBody(request: Request) {
	if (!request.body) return '';
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			if (request.signal.aborted) {
				void reader.cancel().catch(() => undefined);
				throw new AIRequestError('The AI request was cancelled.', 499, {
					code: 'request_cancelled'
				});
			}
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_REQUEST_BYTES) {
				void reader.cancel().catch(() => undefined);
				throw new AIRequestError('Request is too large.', 413);
			}
			chunks.push(value);
		}
	} catch (error) {
		if (error instanceof AIRequestError) throw error;
		if (request.signal.aborted) {
			throw new AIRequestError('The AI request was cancelled.', 499, { code: 'request_cancelled' });
		}
		throw error;
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(combined);
	} catch {
		throw new AIRequestError('Request body must contain valid UTF-8 JSON.');
	}
}

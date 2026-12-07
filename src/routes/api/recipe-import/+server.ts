import { z } from 'zod';
import type { RequestEvent } from './$types';
import {
	AIRequestError,
	importRecipeFromUrl,
	validateAIRequest,
	type SecureRecipePageFetcher
} from '#lib/server/ai.ts';
import { mapSignedInAIRouteError, sessionExpiredResponse } from '#lib/server/ai-route-errors.ts';
import {
	ApiError,
	assertIdentityPreconditions,
	assertSameOrigin,
	clientAddress,
	consumeRateLimit
} from '#lib/server/db.ts';
import {
	createAIRouteState,
	createAIUserQuotaConsumer,
	resolveChatGPTRouteTarget,
	resolveHostAIPrecedence,
	runWithChatGPTTarget
} from '#lib/server/host-ai.ts';

const MAX_IMPORT_REQUEST_BYTES = 64_000;

const recipeImportRequestSchema = z.object({
	url: z.string().trim().min(1).max(2_048),
	notes: z.string().trim().max(20_000).optional(),
	adjustments: z.string().trim().max(2_000).optional(),
	provider: z
		.string()
		.regex(/^[a-z0-9-]{1,100}$/)
		.optional(),
	model: z.string().trim().max(200).optional(),
	reasoning: z
		.object({
			effort: z
				.string()
				.regex(/^[a-z_]{1,24}$/)
				.optional(),
			enabled: z.boolean().optional(),
			budgetTokens: z.number().int().min(0).max(32_768).optional()
		})
		.optional(),
	apiKey: z.string().max(1_000).optional(),
	connectionId: z.string().max(100).optional(),
	usePersonalAI: z.boolean().optional()
});

export type RecipeImportRouteOptions = {
	pageFetcher?: SecureRecipePageFetcher;
};

export const POST = async (event: RequestEvent, options: RecipeImportRouteOptions = {}) => {
	let user: NonNullable<typeof event.locals.user> | null = null;
	const routeState = createAIRouteState();
	try {
		assertSameOrigin(event.request);
		if (event.request.headers.get('sec-fetch-site') === 'cross-site') {
			throw new ApiError(403, 'Cross-origin request rejected');
		}

		user = event.locals.user;
		if (!user) return withNoStore(sessionExpiredResponse());
		const currentUser = user;

		assertIdentityPreconditions(currentUser, { request: event.request, url: event.url });

		if (event.request.signal.aborted) {
			throw new AIRequestError('The AI request was cancelled.', 499, {
				code: 'request_cancelled'
			});
		}

		const ip = clientAddress(event);
		if (!ip) throw new ApiError(403, 'The request source could not be verified');

		const contentLength = Number(event.request.headers.get('content-length') ?? 0);
		if (contentLength > MAX_IMPORT_REQUEST_BYTES) {
			throw new AIRequestError('Request is too large.', 413);
		}

		let rawBody: unknown;
		try {
			const raw = await readLimitedBody(event.request);
			rawBody = JSON.parse(raw);
		} catch (error) {
			if (error instanceof AIRequestError) throw error;
			if (event.request.signal.aborted) {
				throw new AIRequestError('The AI request was cancelled.', 499, {
					code: 'request_cancelled'
				});
			}
			throw new AIRequestError('Request body must contain valid JSON.');
		}
		assertIdentityPreconditions(currentUser, { body: rawBody });
		consumeRateLimit(`recipe-import-ip:${ip}`, 20, 15 * 60 * 1000);
		consumeRateLimit(`recipe-import-user:${currentUser.id}`, 30, 60 * 60 * 1000);

		const parsed = recipeImportRequestSchema.safeParse(rawBody);
		if (!parsed.success) {
			const hasAdjustmentsIssue = parsed.error.issues.some(
				(issue) => issue.path[0] === 'adjustments'
			);
			throw new AIRequestError(
				hasAdjustmentsIssue
					? 'Changes for AI must be 2,000 characters or fewer.'
					: 'Provide a valid recipe URL to import.',
				400
			);
		}
		const payload = parsed.data;
		const consumeQuotaOnce = createAIUserQuotaConsumer(currentUser.id);

		const result = await importRecipeFromUrl(
			{
				url: payload.url,
				...(payload.notes ? { notes: payload.notes } : {}),
				...(payload.adjustments ? { adjustments: payload.adjustments } : {}),
				authenticated: true,
				runFallback: async (execute) => {
					const provider = payload.provider?.trim();
					const model = payload.model?.trim();
					const precedence = resolveHostAIPrecedence(
						currentUser.id,
						{ ...payload, provider },
						routeState,
						{
							trimPersonalConnectionId: true,
							rejectExplicitPersonalHostConnectionId: true
						}
					);

					if (!precedence.usingHostAI) {
						if (!provider || !model) return { handled: false as const };
						if (provider !== 'chatgpt') {
							const apiKey = payload.apiKey?.trim() ?? '';
							if (!apiKey) return { handled: false as const };
							validateAIRequest(
								{
									action: 'capture',
									prompt: 'recipe',
									provider,
									model,
									apiKey,
									...(payload.reasoning !== undefined ? { reasoning: payload.reasoning } : {})
								},
								{
									signal: event.request.signal,
									requireRouteConnectionId: true
								}
							);
							const value = await execute(
								{
									provider,
									model,
									apiKey,
									reasoning: payload.reasoning,
									fetcher: event.fetch
								},
								consumeQuotaOnce
							);
							return { handled: true as const, value };
						}
					}

					const target = resolveChatGPTRouteTarget({
						userId: currentUser.id,
						accountId: payload.connectionId,
						routeState,
						host: precedence.host,
						usingHostAI: precedence.usingHostAI,
						onMissingAccountId: 'null',
						onHostConnectionId: 'allow'
					});
					if (!target) return { handled: false as const };

					const selectedModel = precedence.usingHostAI ? precedence.host.model : model!;
					const reasoning = precedence.usingHostAI ? undefined : payload.reasoning;
					validateAIRequest(
						{
							action: 'capture',
							prompt: 'recipe',
							provider: 'chatgpt',
							model: selectedModel,
							connectionId: target.accountId,
							...(reasoning !== undefined ? { reasoning } : {})
						},
						{
							signal: event.request.signal,
							requireRouteConnectionId: true
						}
					);
					consumeQuotaOnce();
					const value = await runWithChatGPTTarget(target, event.fetch, (connection, fetcher) =>
						execute(
							{
								provider: 'chatgpt',
								model: selectedModel,
								...(reasoning !== undefined ? { reasoning } : {}),
								connection,
								fetcher
							},
							consumeQuotaOnce
						)
					);
					return { handled: true as const, value };
				}
			},
			options.pageFetcher,
			event.request.signal
		);

		return Response.json(result, {
			headers: { 'cache-control': 'no-store' }
		});
	} catch (error) {
		const mapped = mapSignedInAIRouteError(error, {
			userId: user?.id ?? '',
			...routeState,
			fallbackMessage: 'The recipe URL could not be imported.'
		});
		if (error instanceof ApiError && error.status === 409 && error.code === 'identity_mismatch') {
			return mapped;
		}
		return withNoStore(mapped);
	}
};

function withNoStore(response: Response): Response {
	if (!response.headers.has('cache-control')) {
		response.headers.set('cache-control', 'no-store');
	}
	return response;
}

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
			if (size > MAX_IMPORT_REQUEST_BYTES) {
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

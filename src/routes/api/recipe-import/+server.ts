import { z } from 'zod';
import type { RequestEvent } from './$types';
import {
	AIRequestError,
	importRecipeFromUrl,
	validateAIRequest,
	type SecureRecipePageFetcher
} from '#lib/server/ai.ts';
import { ChatGPTInferenceError } from '#lib/server/chatgpt-inference.ts';
import { getChatGPTConnection } from '#lib/server/chatgpt-oauth.ts';
import {
	ApiError,
	assertIdentityPreconditions,
	assertSameOrigin,
	clientAddress,
	consumeRateLimit
} from '#lib/server/db.ts';
import { getHostAIFor, HOST_CONNECTION_ID } from '#lib/server/host-ai.ts';
import { getChatGPTAccount } from '#lib/server/oauth-storage.ts';

const MAX_IMPORT_REQUEST_BYTES = 64_000;

const recipeImportRequestSchema = z.object({
	url: z.string().trim().min(1).max(2_048),
	notes: z.string().trim().max(20_000).optional(),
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
	let usingHostAI = false;
	let hostTarget: { userId: string; accountId: string } | null = null;
	let personalAccountId = '';
	let isChatGPTProvider = false;
	try {
		assertSameOrigin(event.request);
		if (event.request.headers.get('sec-fetch-site') === 'cross-site') {
			throw new ApiError(403, 'Cross-origin request rejected');
		}

		user = event.locals.user;
		if (!user) return withNoStore(sessionExpiredResponse());
		const currentUser = user;

		if (event.request.signal.aborted) {
			throw new AIRequestError('The AI request was cancelled.', 499, {
				code: 'request_cancelled'
			});
		}
		assertIdentityPreconditions(user, { request: event.request, url: event.url });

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
		assertIdentityPreconditions(user, { body: rawBody });
		consumeRateLimit(`recipe-import-ip:${ip}`, 20, 15 * 60 * 1000);
		consumeRateLimit(`recipe-import-user:${user.id}`, 30, 60 * 60 * 1000);

		const parsed = recipeImportRequestSchema.safeParse(rawBody);
		if (!parsed.success) {
			throw new AIRequestError('Provide a valid recipe URL to import.', 400);
		}
		const payload = parsed.data;

		let quotaConsumed = false;
		const consumeQuotaOnce = () => {
			if (quotaConsumed) return;
			quotaConsumed = true;
			consumeRateLimit(`ai-user:${currentUser.id}`, 30, 60 * 60 * 1000);
		};

		const result = await importRecipeFromUrl(
			{
				url: payload.url,
				...(payload.notes ? { notes: payload.notes } : {}),
				authenticated: true,
				runFallback: async (execute) => {
					const host = getHostAIFor(currentUser.id);
					const provider = payload.provider?.trim();
					const model = payload.model?.trim();
					const explicitPersonal = payload.usePersonalAI === true;
					const explicitHost =
						payload.usePersonalAI === false || payload.connectionId === HOST_CONNECTION_ID;
					const hasPersonalApiKey = Boolean(
						provider && provider !== 'chatgpt' && payload.apiKey?.trim()
					);
					const hasPersonalChatGPT = Boolean(
						provider === 'chatgpt' &&
						payload.connectionId?.trim() &&
						payload.connectionId.trim() !== HOST_CONNECTION_ID
					);
					const usePersonal =
						explicitPersonal || (!explicitHost && (hasPersonalApiKey || hasPersonalChatGPT));

					if (host && !usePersonal) {
						usingHostAI = true;
						hostTarget = { userId: host.userId, accountId: host.accountId };
						isChatGPTProvider = true;
						if (!getChatGPTAccount(host.userId, host.accountId)) {
							throw new ChatGPTOAuthError(
								404,
								'ChatGPT account was not found.',
								'chatgpt_account_not_found'
							);
						}
						validateAIRequest(
							{
								action: 'capture',
								prompt: 'recipe',
								provider: 'chatgpt',
								model: host.model,
								connectionId: host.accountId
							},
							{
								signal: event.request.signal,
								requireRouteConnectionId: true
							}
						);
						consumeQuotaOnce();
						const value = await withChatGPTConnection(
							host.userId,
							host.accountId,
							event.fetch,
							(resolved) =>
								execute(
									{
										provider: 'chatgpt',
										model: host.model,
										connection: {
											accessToken: resolved.accessToken,
											codex: resolved.codex,
											catalogFetcher: event.fetch
										},
										fetcher: resolved.fetcher
									},
									consumeQuotaOnce
								),
							{ sharedHost: true }
						);
						return { handled: true as const, value };
					}

					if (!host && explicitHost) {
						throw new ApiError(
							400,
							'Host AI is not enabled. Connect a personal model in Settings.'
						);
					}

					if (explicitPersonal && payload.connectionId?.trim() === HOST_CONNECTION_ID) {
						throw new ApiError(
							400,
							host
								? 'Select a personal ChatGPT account or another provider.'
								: 'Host AI is not enabled. Connect a personal model in Settings.'
						);
					}

					if (!provider || !model) return { handled: false as const };

					if (provider === 'chatgpt') {
						const accountId = payload.connectionId?.trim() ?? '';
						if (!accountId) return { handled: false as const };
						isChatGPTProvider = true;
						personalAccountId = accountId;
						if (!getChatGPTAccount(currentUser.id, accountId)) {
							throw new ChatGPTOAuthError(
								404,
								'ChatGPT account was not found.',
								'chatgpt_account_not_found'
							);
						}
						validateAIRequest(
							{
								action: 'capture',
								prompt: 'recipe',
								provider: 'chatgpt',
								model,
								connectionId: accountId,
								...(payload.reasoning !== undefined ? { reasoning: payload.reasoning } : {})
							},
							{
								signal: event.request.signal,
								requireRouteConnectionId: true
							}
						);
						consumeQuotaOnce();
						const value = await withChatGPTConnection(
							currentUser.id,
							accountId,
							event.fetch,
							(resolved) =>
								execute(
									{
										provider: 'chatgpt',
										model,
										reasoning: payload.reasoning,
										connection: {
											accessToken: resolved.accessToken,
											codex: resolved.codex,
											catalogFetcher: event.fetch
										},
										fetcher: resolved.fetcher
									},
									consumeQuotaOnce
								),
							{ sharedHost: false }
						);
						return { handled: true as const, value };
					}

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
			},
			options.pageFetcher,
			event.request.signal
		);

		return Response.json(result, {
			headers: { 'cache-control': 'no-store' }
		});
	} catch (error) {
		if (error instanceof ChatGPTInferenceError) {
			return Response.json(
				{ error: error.message, code: error.code },
				{ status: error.status, headers: { 'cache-control': 'no-store' } }
			);
		}
		if (error instanceof ApiError) {
			if (error.status === 409 && error.code === 'identity_mismatch') {
				return Response.json({ error: error.message, code: error.code }, { status: 409 });
			}
			return Response.json(
				{ error: error.message, ...(error.code ? { code: error.code } : {}) },
				{ status: error.status, headers: { 'cache-control': 'no-store' } }
			);
		}
		if (error instanceof AIRequestError) {
			return Response.json(
				{ error: error.message },
				{ status: error.status, headers: { 'cache-control': 'no-store' } }
			);
		}
		return Response.json(
			{ error: 'The recipe URL could not be imported.' },
			{ status: 500, headers: { 'cache-control': 'no-store' } }
		);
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

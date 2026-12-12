import {
	configureHostAI,
	getHostAI,
	getHostAIFor,
	isHostAdmin,
	isHostAIShared,
	HOST_CONNECTION_ID
} from '#lib/server/host-ai.ts';
import { sessionExpiredResponse } from '#lib/server/ai-route-errors.ts';
import { startCodexDevice, pollCodexDevice, cancelCodexDevice } from '#lib/server/codex-device.ts';
import type { RequestHandler } from './$types';
import { z } from 'zod';
import {
	ApiError,
	assertIdentityPreconditions,
	clientAddress,
	consumeRateLimit,
	getSessionBinding
} from '#lib/server/db.ts';
import { SESSION_COOKIE } from '#lib/server/sso.ts';
import {
	ChatGPTOAuthError,
	disconnectChatGPTAccount,
	enforceChatGPTStartRateLimit,
	getChatGPTOAuthAvailability,
	listChatGPTAccounts,
	startChatGPTOAuth
} from '#lib/server/chatgpt-oauth.ts';

const bodySchema = z.discriminatedUnion('action', [
	z.object({
		action: z.literal('host'),
		accountId: z.string().min(1).max(100).optional(),
		model: z.string().min(1).max(200).optional()
	}),
	z.object({
		action: z.literal('start'),
		accountId: z.string().min(1).max(100).optional(),
		reconsent: z.boolean().optional()
	}),
	z.object({ action: z.literal('disconnect'), accountId: z.string().min(1).max(100) }),
	z.object({ action: z.literal('poll'), loginId: z.uuid() }),
	z.object({ action: z.literal('cancel'), loginId: z.uuid() })
]);

function handleError(error: unknown): Response {
	if (error instanceof ChatGPTOAuthError) {
		if (error.code === 'chatgpt_session_expired') {
			return Response.json(
				{ error: error.message, code: 'session_expired' },
				{ status: 401, headers: { 'Cache-Control': 'no-store' } }
			);
		}
		const status = error.status === 401 ? 409 : error.status;
		return Response.json(
			{ error: error.message, code: error.code },
			{ status, headers: { 'Cache-Control': 'no-store' } }
		);
	}
	if (error instanceof ApiError) {
		if (error.status === 401) {
			return Response.json(
				{ error: error.message, code: 'session_expired' },
				{ status: 401, headers: { 'Cache-Control': 'no-store' } }
			);
		}
		if (error.status === 409 && error.code === 'identity_mismatch') {
			return Response.json({ error: error.message, code: error.code }, { status: 409 });
		}
		return Response.json(
			{ error: error.message, ...(error.code ? { code: error.code } : {}) },
			{ status: error.status, headers: { 'Cache-Control': 'no-store' } }
		);
	}
	return Response.json(
		{ error: 'The ChatGPT connection request could not be completed.' },
		{ status: 500, headers: { 'Cache-Control': 'no-store' } }
	);
}

export const GET: RequestHandler = async (event) => {
	try {
		if (!event.locals.user) return sessionExpiredResponse();
		assertIdentityPreconditions(event.locals.user, { request: event.request, url: event.url });
		const address = clientAddress(event);
		const availability = getChatGPTOAuthAvailability({ url: event.url, clientAddress: address });
		const host = getHostAIFor(event.locals.user.id);
		const hostAdmin = isHostAdmin(event.locals.user.id);
		return Response.json(
			{
				hostAdmin,
				...(hostAdmin ? { hostShared: isHostAIShared() } : {}),
				host: host ? { model: host.model } : null,
				configured: availability.mode !== 'unavailable',
				mode: availability.mode,
				accounts: [
					...(host
						? [
								{
									id: HOST_CONNECTION_ID,
									label: 'Host ChatGPT connection',
									connected: true,
									planEnabled: true
								}
							]
						: []),
					...listChatGPTAccounts(event.locals.user.id)
				],
				...(availability.safeReason ? { safeReason: availability.safeReason } : {})
			},
			{ headers: { 'Cache-Control': 'no-store, max-age=0' } }
		);
	} catch (error) {
		return handleError(error);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const origin = event.request.headers.get('origin');
		if (!origin || origin !== event.url.origin)
			throw new ApiError(403, 'Cross-origin request rejected');
		const fetchSite = event.request.headers.get('sec-fetch-site');
		if (fetchSite && fetchSite !== 'same-origin')
			throw new ApiError(403, 'Cross-origin request rejected');
		if (!event.locals.user) return sessionExpiredResponse();
		assertIdentityPreconditions(event.locals.user, { request: event.request, url: event.url });
		const address = clientAddress(event);
		if (!address) throw new ApiError(403, 'The request source could not be verified');

		const contentLength = Number(event.request.headers.get('content-length') ?? 0);
		if (Number.isFinite(contentLength) && contentLength > 4_096)
			throw new ApiError(413, 'Request body is too large');
		const body = await event.request.text();
		if (Buffer.byteLength(body, 'utf8') > 4_096)
			throw new ApiError(413, 'Request body is too large');
		let value: unknown;
		try {
			value = JSON.parse(body) as unknown;
		} catch {
			throw new ApiError(400, 'Request body must be valid JSON');
		}
		assertIdentityPreconditions(event.locals.user, { body: value });
		consumeRateLimit(`chatgpt-connection-ip:${address}`, 600, 15 * 60 * 1000);
		const parsed = bodySchema.safeParse(value);
		if (!parsed.success)
			throw new ApiError(400, 'Please provide a valid ChatGPT connection action');

		if (parsed.data.action === 'host') {
			configureHostAI(event.locals.user.id, parsed.data.accountId, parsed.data.model);
			return Response.json(
				{ enabled: Boolean(getHostAI()) },
				{ headers: { 'Cache-Control': 'no-store' } }
			);
		}

		if (parsed.data.action === 'disconnect') {
			consumeRateLimit(`chatgpt-disconnect:${event.locals.user.id}`, 20, 15 * 60 * 1000);
			return Response.json(
				await disconnectChatGPTAccount(event.locals.user.id, parsed.data.accountId)
			);
		}

		const sessionToken = event.cookies.get(SESSION_COOKIE);
		const sessionBinding = getSessionBinding(sessionToken);
		if (!sessionBinding) return sessionExpiredResponse();
		if (parsed.data.action === 'poll' || parsed.data.action === 'cancel') {
			consumeRateLimit(`chatgpt-device:${event.locals.user.id}`, 400, 15 * 60 * 1000);
			const input = {
				userId: event.locals.user.id,
				sessionBinding,
				appUrl: event.url,
				loginId: parsed.data.loginId
			};
			return Response.json(
				parsed.data.action === 'poll' ? await pollCodexDevice(input) : cancelCodexDevice(input),
				{ headers: { 'Cache-Control': 'no-store' } }
			);
		}
		const availability = getChatGPTOAuthAvailability({ url: event.url, clientAddress: address });
		if (availability.mode === 'unavailable') {
			throw new ChatGPTOAuthError(
				503,
				availability.safeReason ?? 'ChatGPT OAuth is unavailable.',
				'chatgpt_oauth_unavailable'
			);
		}
		enforceChatGPTStartRateLimit(event.locals.user.id, address);
		if (availability.mode === 'device')
			return Response.json(
				await startCodexDevice({
					userId: event.locals.user.id,
					sessionBinding,
					appUrl: event.url,
					accountId: parsed.data.accountId
				}),
				{ headers: { 'Cache-Control': 'no-store' } }
			);
		const result = await startChatGPTOAuth({
			userId: event.locals.user.id,
			sessionBinding,
			appUrl: event.url,
			mode: availability.mode,
			...(parsed.data.accountId ? { accountId: parsed.data.accountId } : {}),
			reconsent: parsed.data.reconsent ?? false
		});
		return Response.json(result, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
	} catch (error) {
		return handleError(error);
	}
};

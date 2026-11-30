import {
	CODEX_CLIENT_ID,
	CODEX_SCOPE,
	CODEX_TOKEN_URL,
	codexTokenExpiry,
	codexSubscriptionFetch
} from './codex-device.ts';
import { ChatGPTInferenceError } from './chatgpt-inference.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { hash, randomBytes, randomUUID } from 'node:crypto';
import type { CompanionConfig } from './chatgpt-companion.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload } from 'jose';
import { ApiError, consumeRateLimit } from '#lib/server/db.ts';
import {
	claimChatGPTRefreshLease,
	clearChatGPTCredentials,
	consumeHostedOAuthTransaction,
	consumeChatGPTPairing,
	decipherOAuthEnvelope,
	decodeHostedEncryptionKey,
	decryptChatGPTCredentials,
	deferChatGPTRefresh,
	encryptChatGPTCredentials,
	ensureChatGPTHostId,
	getChatGPTAccount,
	isSessionBindingActive,
	listStoredChatGPTAccounts,
	persistRefreshedChatGPTCredentials,
	releaseChatGPTRefreshLease,
	saveChatGPTAccount,
	storeHostedOAuthTransaction,
	type ChatGPTAccount,
	type ChatGPTCredentials,
	type OAuthMode
} from '#lib/server/oauth-storage.ts';

export const OPENAI_ISSUER = 'https://auth.openai.com';
export const OPENAI_AUTHORIZE_URL = `${OPENAI_ISSUER}/api/accounts/authorize`;
export const OPENAI_TOKEN_URL = `${OPENAI_ISSUER}/api/accounts/oauth/token`;
export const OPENAI_DISCOVERY_URL = `${OPENAI_ISSUER}/.well-known/openid-configuration`;
export const OPENAI_RESOURCE = 'https://api.openai.com/v1';
export const REQUESTED_SCOPES = [
	'openid',
	'profile',
	'email',
	'offline_access',
	'resource.invoke',
	'chatgpt.tokens.use.direct'
];

const INITIAL_CLIENT_ID = 'dynamic_agent_client';
const CALLBACK_PATH = '/auth/callback';
const HOSTED_CALLBACK_PATH = '/api/connections/chatgpt/callback';
const TRANSACTION_TTL_MS = 10 * 60 * 1000;
const REFRESH_LEASE_MS = 30_000;
const ACCESS_TOKEN_EARLY_REFRESH_MS = 90_000;
export const REFRESH_FAILURE_COOLDOWN_MS = 10_000;

export class ChatGPTOAuthError extends ApiError {
	readonly code: string;
	readonly providerErrorCode?: string;
	readonly credentialEnvelope?: string;

	constructor(
		status: number,
		message: string,
		code = 'chatgpt_oauth_error',
		providerErrorCode?: string,
		credentialEnvelope?: string
	) {
		super(status, message);
		this.name = 'ChatGPTOAuthError';
		this.code = code;
		if (providerErrorCode) this.providerErrorCode = providerErrorCode;
		if (credentialEnvelope) this.credentialEnvelope = credentialEnvelope;
	}
}

export type OAuthAvailability = {
	mode: 'local' | 'hosted' | 'device' | 'unavailable';
	safeReason?: string;
};

export type PublicChatGPTAccount = {
	id: string;
	label: string;
	email?: string;
	subject?: string;
	planEnabled: boolean;
	connected: boolean;
	updatedAt: number;
};

type HostedClient = {
	clientId: string;
	clientSecret: string | null;
	clientAuthMethod: 'none' | 'client_secret_basic';
	redirectUri: string;
};

type PendingTransaction = {
	stateHash: string;
	verifier: string;
	nonce: string;
	userId: string;
	sessionBinding: string;
	accountId?: string;
	mode: OAuthMode;
	redirectUri: string;
	clientId: string;
	newRegistration: boolean;
	appOrigin: string;
	createdAt: number;
};

type LocalPendingTransaction = PendingTransaction & { cleanup: () => void };

type ConnectedChatGPTAccount = ChatGPTAccount & { credentialEnvelope: string };

type LoopbackCallbackServer = ReturnType<typeof createServer> & {
	flavorithmOAuthHost?: string;
	flavorithmOAuthUri?: string;
};

type ResolvedChatGPTAccess = {
	accessToken: string;
	clientId: string;
	codexAccountId?: string;
	credentialEnvelope: string;
};

type InFlightRefresh = {
	promise: Promise<ResolvedChatGPTAccess>;
	forced: boolean;
	rejectedAccessToken?: string;
};

// Native PKCE values are held only by the short-lived loopback listener. Hosted values are
// encrypted in SQLite so callbacks can land on another process or survive a restart.
const pendingTransactions = new Map<string, LocalPendingTransaction>();
const refreshPromises = new Map<string, InFlightRefresh>();
const forcedRefreshCooldowns = new Map<
	string,
	{ until: number; credentialEnvelope: string | null }
>();
let remoteJwks: ReturnType<typeof createRemoteJWKSet> | undefined;

function randomValue(bytes = 32): string {
	return randomBytes(bytes).toString('base64url');
}

function sha256Base64Url(value: string): string {
	return hash('sha256', value, 'base64url');
}

function isLoopbackHostname(hostname: string): boolean {
	const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return normalized === 'localhost' || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function isLoopbackAddress(address: string): boolean {
	const normalized = address
		.toLowerCase()
		.replace(/^::ffff:/, '')
		.replace(/^\[|\]$/g, '');
	return (
		normalized === '::1' || normalized === 'localhost' || /^127(?:\.\d{1,3}){3}$/.test(normalized)
	);
}

function isLoopbackOrigin(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === 'http:' && isLoopbackHostname(url.hostname);
	} catch {
		return false;
	}
}

function hostedClientConfig(): HostedClient | null {
	const clientId = process.env.OPENAI_OAUTH_CLIENT_ID?.trim();
	const redirectUri = process.env.OPENAI_OAUTH_REDIRECT_URI?.trim();
	const clientSecret = process.env.OPENAI_OAUTH_CLIENT_SECRET?.trim() || null;
	const configuredMethod = process.env.OPENAI_OAUTH_CLIENT_AUTH_METHOD?.trim();
	if (!clientId || !redirectUri || !decodeHostedEncryptionKey()) return null;

	let redirect: URL;
	try {
		redirect = new URL(redirectUri);
	} catch {
		return null;
	}
	if (
		redirect.pathname !== HOSTED_CALLBACK_PATH ||
		redirect.search ||
		redirect.hash ||
		redirect.username ||
		redirect.password ||
		redirect.protocol !== 'https:'
	) {
		return null;
	}

	let clientAuthMethod: HostedClient['clientAuthMethod'];
	if (!clientSecret) {
		if (configuredMethod && configuredMethod !== 'none') return null;
		clientAuthMethod = 'none';
	} else {
		if (configuredMethod && configuredMethod !== 'client_secret_basic') {
			return null;
		}
		clientAuthMethod =
			(configuredMethod as HostedClient['clientAuthMethod'] | undefined) ?? 'client_secret_basic';
	}
	return { clientId, clientSecret, clientAuthMethod, redirectUri: redirect.toString() };
}

export function getChatGPTOAuthAvailability(input: {
	url: URL;
	clientAddress: string | null;
}): OAuthAvailability {
	const configuredOrigin = process.env.ORIGIN?.trim();
	const localRequest =
		input.url.protocol === 'http:' &&
		isLoopbackHostname(input.url.hostname) &&
		!!input.clientAddress &&
		isLoopbackAddress(input.clientAddress) &&
		(!configuredOrigin || isLoopbackOrigin(configuredOrigin));
	if (localRequest && process.env.FLAVORITHM_CHATGPT_AUTH_FLOW === 'local')
		return { mode: 'local' };
	const hosted = hostedClientConfig();
	if (
		process.env.FLAVORITHM_CHATGPT_AUTH_FLOW !== 'device' &&
		hosted &&
		new URL(hosted.redirectUri).origin === input.url.origin
	)
		return { mode: 'hosted' };
	if (localRequest || input.url.protocol === 'https:') return { mode: 'device' };
	return {
		mode: 'unavailable',
		safeReason:
			'Use HTTPS or open Flavorithm on localhost to authorize a ChatGPT connection securely.'
	};
}

export function listChatGPTAccounts(userId: string): PublicChatGPTAccount[] {
	return listStoredChatGPTAccounts(userId).map((account) => ({
		id: account.id,
		label: account.label,
		...(account.email ? { email: account.email } : {}),
		subject: account.subject,
		planEnabled:
			account.scopes.includes('chatgpt.tokens.use.direct') || account.scopes.includes(CODEX_SCOPE),
		connected: Boolean(account.credentialEnvelope),
		updatedAt: account.updatedAt
	}));
}

function hostedAuthHeadersAndBody(
	mode: OAuthMode,
	clientId: string,
	body: URLSearchParams
): { headers: Headers; body: URLSearchParams } {
	const headers = new Headers({ 'Content-Type': 'application/x-www-form-urlencoded' });
	if (mode === 'local') {
		body.set('client_id', clientId);
		return { headers, body };
	}
	const config = hostedClientConfig();
	if (!config || config.clientId !== clientId) {
		throw new ChatGPTOAuthError(
			503,
			'Hosted ChatGPT OAuth is not configured.',
			'chatgpt_oauth_unavailable'
		);
	}
	if (config.clientAuthMethod === 'client_secret_basic' && config.clientSecret) {
		const encodeFormComponent = (value: string) =>
			new URLSearchParams({ value }).toString().slice('value='.length);
		const encoded = Buffer.from(
			`${encodeFormComponent(config.clientId)}:${encodeFormComponent(config.clientSecret)}`
		).toString('base64');
		headers.set('Authorization', `Basic ${encoded}`);
		body.set('client_id', config.clientId);
	} else {
		body.set('client_id', config.clientId);
	}
	return { headers, body };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function readJsonObject(response: Response): Promise<Record<string, unknown> | null> {
	try {
		const payload: unknown = await response.json();
		return isJsonObject(payload) ? payload : null;
	} catch {
		return null;
	}
}

async function postAuthenticatedForm(input: {
	url: string;
	mode: OAuthMode;
	clientId: string;
	params: Record<string, string>;
	timeoutMs: number;
	onAuthConfigError?: () => void;
}): Promise<Response> {
	let headers: Headers;
	let body: URLSearchParams;
	try {
		({ headers, body } = hostedAuthHeadersAndBody(
			input.mode,
			input.clientId,
			new URLSearchParams(input.params)
		));
	} catch (error) {
		input.onAuthConfigError?.();
		throw error;
	}
	return fetch(input.url, {
		method: 'POST',
		headers,
		body,
		redirect: 'error',
		signal: AbortSignal.timeout(input.timeoutMs)
	});
}

function validateAccountForReauthorization(
	userId: string,
	accountId: string | undefined,
	mode: OAuthMode
): { account?: ChatGPTAccount; clientId: string; newRegistration: boolean; idTokenHint?: string } {
	if (!accountId) {
		if (mode === 'local') return { clientId: INITIAL_CLIENT_ID, newRegistration: true };
		const hosted = hostedClientConfig();
		if (!hosted)
			throw new ChatGPTOAuthError(
				503,
				'Hosted ChatGPT OAuth is not configured.',
				'chatgpt_oauth_unavailable'
			);
		return { clientId: hosted.clientId, newRegistration: false };
	}
	const account = getChatGPTAccount(userId, accountId);
	if (!account)
		throw new ChatGPTOAuthError(404, 'ChatGPT account was not found.', 'chatgpt_account_not_found');
	if (account.mode !== mode) {
		throw new ChatGPTOAuthError(
			409,
			'This connection was created for another installation type. Use Add account to authorize a new connection on this server.',
			'chatgpt_account_mode_mismatch'
		);
	}
	let idTokenHint: string | undefined;
	if (account.credentialEnvelope) {
		try {
			idTokenHint = decryptChatGPTCredentials(
				userId,
				account.id,
				account.mode,
				account.credentialEnvelope
			).idToken;
		} catch {
			// Reauthorization can proceed without a retained ID-token hint.
		}
	}
	return { account, clientId: account.clientId, newRegistration: false, idTokenHint };
}

function installPendingTransaction(pending: PendingTransaction): {
	pending: LocalPendingTransaction;
	server?: ReturnType<typeof createServer>;
} {
	let listener: ReturnType<typeof createServer> | undefined;
	let timeout: NodeJS.Timeout | undefined;
	const entry: LocalPendingTransaction = {
		...pending,
		cleanup: () => {
			if (timeout) clearTimeout(timeout);
			pendingTransactions.delete(entry.stateHash);
			if (listener?.listening) listener.close();
		}
	};
	pendingTransactions.set(entry.stateHash, entry);
	timeout = setTimeout(() => entry.cleanup(), TRANSACTION_TTL_MS);
	timeout.unref();
	if (entry.mode !== 'local') return { pending: entry };

	listener = createServer((request, response) => {
		const configuration = serverCallbackConfiguration(listener!);
		if (!configuration) {
			void sendNodeHtml(
				response,
				htmlResponse('This callback request could not be accepted.', undefined, false, 503)
			);
			return;
		}
		void onLoopbackCallback(request, response, entry, configuration.host, configuration.uri);
	});
	listener.requestTimeout = 15_000;
	listener.headersTimeout = 10_000;
	listener.maxHeadersCount = 32;
	listener.unref();
	return { pending: entry, server: listener };
}

function listenLoopback(server: ReturnType<typeof createServer>): Promise<number> {
	return new Promise((resolve, reject) => {
		const onError = (error: Error) => {
			server.off('listening', onListening);
			reject(error);
		};
		const onListening = () => {
			server.off('error', onError);
			const address = server.address();
			if (!address || typeof address === 'string') {
				reject(new Error('Loopback listener did not receive a TCP port.'));
				return;
			}
			resolve(address.port);
		};
		server.once('error', onError);
		server.once('listening', onListening);
		server.listen(0, '127.0.0.1');
	});
}

export async function startChatGPTOAuth(input: {
	userId: string;
	sessionBinding: string;
	appUrl: URL;
	mode: OAuthMode;
	accountId?: string;
	reconsent?: boolean;
}): Promise<{ authorizationUrl: string }> {
	if (!isSessionBindingActive(input.userId, input.sessionBinding)) {
		throw new ChatGPTOAuthError(
			401,
			'Your Flavorithm session has expired.',
			'chatgpt_session_expired'
		);
	}
	if (input.mode === 'hosted' && !hostedClientConfig()) {
		throw new ChatGPTOAuthError(
			503,
			'Hosted ChatGPT OAuth is not configured.',
			'chatgpt_oauth_unavailable'
		);
	}
	let clientData: ReturnType<typeof validateAccountForReauthorization>;
	try {
		clientData = validateAccountForReauthorization(input.userId, input.accountId, input.mode);
	} catch (error) {
		if (error instanceof ChatGPTOAuthError) throw error;
		throw new ChatGPTOAuthError(
			409,
			'The saved ChatGPT connection could not be opened.',
			'chatgpt_account_unavailable'
		);
	}
	const state = randomValue();
	const nonce = randomValue();
	const verifier = randomValue(48);
	const challenge = sha256Base64Url(verifier);
	let redirectUri: string;
	let appOrigin = input.appUrl.origin;
	if (input.mode === 'local') {
		if (!isLoopbackOrigin(appOrigin)) {
			throw new ChatGPTOAuthError(
				403,
				'ChatGPT connections require a local Flavorithm session.',
				'chatgpt_local_only'
			);
		}
		redirectUri = '';
	} else {
		redirectUri = hostedClientConfig()!.redirectUri;
		appOrigin = new URL(redirectUri).origin;
	}

	const pendingBase: PendingTransaction = {
		stateHash: sha256Base64Url(state),
		verifier,
		nonce,
		userId: input.userId,
		sessionBinding: input.sessionBinding,
		...(input.accountId ? { accountId: input.accountId } : {}),
		mode: input.mode,
		redirectUri,
		clientId: clientData.clientId,
		newRegistration: clientData.newRegistration,
		appOrigin,
		createdAt: Date.now()
	};
	let pending: PendingTransaction;
	let server: ReturnType<typeof createServer> | undefined;
	let localPending: LocalPendingTransaction | undefined;
	if (input.mode === 'local') {
		const installed = installPendingTransaction(pendingBase);
		localPending = installed.pending;
		pending = localPending;
		server = installed.server;
	} else {
		pending = pendingBase;
		try {
			storeHostedOAuthTransaction({
				stateHash: pending.stateHash,
				userId: pending.userId,
				createdAt: pending.createdAt,
				expiresAt: pending.createdAt + TRANSACTION_TTL_MS,
				payload: JSON.stringify(pending)
			});
		} catch {
			throw new ChatGPTOAuthError(
				503,
				'Hosted ChatGPT authorization could not be started securely.',
				'chatgpt_transaction_unavailable'
			);
		}
	}

	if (input.mode === 'local') {
		try {
			const port = await listenLoopback(server!);
			pending.redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
			const nodeServer = server!;
			const expectedHost = `127.0.0.1:${port}`;
			setLoopbackCallbackConfiguration(nodeServer, expectedHost, pending.redirectUri);
		} catch {
			localPending?.cleanup();
			throw new ChatGPTOAuthError(
				503,
				'The local ChatGPT callback listener could not start.',
				'chatgpt_callback_unavailable'
			);
		}
	}

	const authorizationClientId = pending.clientId;
	const authorizationUrl = new URL(OPENAI_AUTHORIZE_URL);
	authorizationUrl.searchParams.set('client_id', authorizationClientId);
	authorizationUrl.searchParams.set('response_type', 'code');
	authorizationUrl.searchParams.set('redirect_uri', pending.redirectUri);
	authorizationUrl.searchParams.set('scope', REQUESTED_SCOPES.join(' '));
	authorizationUrl.searchParams.set('resource', OPENAI_RESOURCE);
	authorizationUrl.searchParams.set('state', state);
	authorizationUrl.searchParams.set('nonce', nonce);
	authorizationUrl.searchParams.set('code_challenge_method', 'S256');
	authorizationUrl.searchParams.set('code_challenge', challenge);
	if (pending.mode === 'local') {
		authorizationUrl.searchParams.set('ext_agent_host_id', ensureChatGPTHostId());
	}
	if (pending.newRegistration && pending.mode === 'local') {
		authorizationUrl.searchParams.set('agent_name_hint', 'Flavorithm');
	} else if (input.accountId && clientData.idTokenHint && pending.mode === 'local') {
		authorizationUrl.searchParams.set('id_token_hint', clientData.idTokenHint);
		if (clientData.account?.email)
			authorizationUrl.searchParams.set('login_hint', clientData.account.email);
	} else if (input.accountId && clientData.account?.email && pending.mode === 'local') {
		authorizationUrl.searchParams.set('login_hint', clientData.account.email);
	}
	if (input.reconsent) authorizationUrl.searchParams.set('prompt', 'consent');
	return { authorizationUrl: authorizationUrl.toString() };
}

export async function finishChatGPTCompanion(input: {
	userId: string;
	sessionBinding: string;
	appUrl: URL;
	bundle: { version: 1; pairingId: string; iv: string; tag: string; data: string };
}): Promise<{ connected: true; accountId: string; planEnabled: boolean }> {
	const value = consumeChatGPTPairing(input.userId, input.bundle.pairingId);
	if (!value)
		throw new ChatGPTOAuthError(
			400,
			'This connection file expired or was already used. Download a new connector.',
			'chatgpt_pairing_expired'
		);
	const setup = JSON.parse(value) as CompanionConfig & {
		sessionBinding: string;
		accountId?: string;
	};
	if (
		setup.sessionBinding !== input.sessionBinding ||
		setup.origin !== input.appUrl.origin ||
		!isSessionBindingActive(input.userId, input.sessionBinding)
	)
		throw new ChatGPTOAuthError(
			403,
			'Import the connection in the Flavorithm session that downloaded its connector.',
			'chatgpt_pairing_session_mismatch'
		);
	let imported: { clientId: string; token: Record<string, unknown>; receivedAt: number };
	try {
		imported = JSON.parse(
			decipherOAuthEnvelope(
				input.bundle,
				Buffer.from(setup.pairingKey, 'base64url'),
				Buffer.from(`flavorithm:companion:${setup.origin}:${setup.pairingId}`)
			)
		);
	} catch {
		throw new ChatGPTOAuthError(
			400,
			'The encrypted connection file could not be verified.',
			'chatgpt_pairing_invalid'
		);
	}
	if (
		!imported ||
		typeof imported.clientId !== 'string' ||
		!imported.clientId ||
		imported.clientId.length > 200 ||
		imported.clientId === INITIAL_CLIENT_ID ||
		(!setup.newRegistration && imported.clientId !== setup.clientId) ||
		!Number.isFinite(imported.receivedAt) ||
		imported.receivedAt > Date.now() + 5_000 ||
		Date.now() - imported.receivedAt > TRANSACTION_TTL_MS ||
		!imported.token ||
		typeof imported.token !== 'object'
	)
		throw new ChatGPTOAuthError(
			400,
			'The connection file is invalid. Authorize again.',
			'chatgpt_pairing_invalid'
		);
	const parsed = validateTokenResponse(imported.token);
	parsed.expiresAt -= Math.max(0, Date.now() - imported.receivedAt);
	if (parsed.expiresAt <= Date.now())
		throw new ChatGPTOAuthError(
			400,
			'The imported ChatGPT token expired. Authorize again.',
			'chatgpt_pairing_expired'
		);
	const saved = await verifyAndSaveChatGPTAccount({
		userId: input.userId,
		sessionBinding: input.sessionBinding,
		accountId: setup.accountId,
		mode: 'local',
		enforceAccountMode: true,
		clientId: imported.clientId,
		nonce: setup.nonce,
		parsed
	});
	return {
		connected: true,
		accountId: saved.id,
		planEnabled: parsed.scopes.includes('chatgpt.tokens.use.direct')
	};
}

function setLoopbackCallbackConfiguration(
	server: LoopbackCallbackServer,
	expectedHost: string,
	callbackUri: string
): void {
	server.flavorithmOAuthHost = expectedHost;
	server.flavorithmOAuthUri = callbackUri;
}

function htmlResponse(
	message: string,
	appOrigin?: string,
	success = false,
	status = 200
): Response {
	const target = appOrigin
		? new URL(success ? '/?chatgpt=connected' : '/?chatgpt=return', appOrigin).toString()
		: undefined;
	const safeMessage = escapeHtml(message);
	const link = target ? `<p><a href="${escapeHtml(target)}">Return to Flavorithm</a></p>` : '';
	const title = success ? 'ChatGPT connected' : 'ChatGPT connection';
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body><main><h1>${title}</h1><p>${safeMessage}</p>${link}</main></body></html>`,
		{
			status,
			headers: {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': 'no-store, max-age=0',
				'Content-Security-Policy':
					"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
				'X-Content-Type-Options': 'nosniff',
				'Referrer-Policy': 'no-referrer'
			}
		}
	);
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => {
		const escapes: Record<string, string> = {
			'&': '&amp;',
			'<': '&lt;',
			'>': '&gt;',
			'"': '&quot;',
			"'": '&#39;'
		};
		return escapes[char]!;
	});
}

function loopbackAddress(request: IncomingMessage): boolean {
	return Boolean(request.socket.remoteAddress && isLoopbackAddress(request.socket.remoteAddress));
}

function sendNodeHtml(response: ServerResponse, result: Response): Promise<void> {
	return new Promise(async (resolve) => {
		response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
		response.end(await result.text(), resolve);
	});
}

async function onLoopbackCallback(
	request: IncomingMessage,
	response: ServerResponse,
	pending: LocalPendingTransaction,
	expectedHost: string,
	callbackUri: string
): Promise<void> {
	if ((request.url?.length ?? 0) > 8_192) {
		await sendNodeHtml(
			response,
			htmlResponse('This callback request could not be accepted.', undefined, false, 413)
		);
		return;
	}
	if (
		request.method !== 'GET' ||
		!loopbackAddress(request) ||
		request.headers.host !== expectedHost ||
		(request.headers.origin &&
			request.headers.origin !== pending.appOrigin &&
			request.headers.origin !== OPENAI_ISSUER)
	) {
		await sendNodeHtml(
			response,
			htmlResponse('This callback request could not be accepted.', undefined, false, 403)
		);
		return;
	}
	let url: URL;
	try {
		url = new URL(request.url ?? '/', callbackUri);
	} catch {
		await sendNodeHtml(
			response,
			htmlResponse('This callback request could not be accepted.', undefined, false, 400)
		);
		return;
	}
	if (url.origin !== new URL(callbackUri).origin || url.pathname !== CALLBACK_PATH) {
		await sendNodeHtml(
			response,
			htmlResponse('This callback request could not be accepted.', undefined, false, 404)
		);
		return;
	}
	if (!validateCallbackStateHash(url, { expectedStateHash: pending.stateHash })) {
		await sendNodeHtml(
			response,
			htmlResponse('This ChatGPT connection could not be verified.', undefined, false, 400)
		);
		return;
	}
	const callbackResponse = await finishCallback(url, pending);
	await sendNodeHtml(response, callbackResponse);
}

async function exchangeAuthorizationCode(input: {
	mode: OAuthMode;
	clientId: string;
	code: string;
	verifier: string;
	redirectUri: string;
}): Promise<Record<string, unknown>> {
	let response: Response;
	try {
		response = await postAuthenticatedForm({
			url: OPENAI_TOKEN_URL,
			mode: input.mode,
			clientId: input.clientId,
			params: {
				grant_type: 'authorization_code',
				code: input.code,
				code_verifier: input.verifier,
				redirect_uri: input.redirectUri,
				resource: OPENAI_RESOURCE
			},
			timeoutMs: 15_000
		});
	} catch (error) {
		if (error instanceof ChatGPTOAuthError) throw error;
		throw new ChatGPTOAuthError(
			502,
			'ChatGPT authorization could not be completed. Please try again.',
			'chatgpt_token_exchange_failed'
		);
	}
	const payload = await readJsonObject(response);
	if (!response.ok || !payload) {
		throw new ChatGPTOAuthError(
			502,
			'ChatGPT authorization could not be completed. Please try again.',
			'chatgpt_token_exchange_failed'
		);
	}
	return payload;
}

async function fetchDiscoveryEndpoint(
	field: 'jwks_uri' | 'revocation_endpoint',
	timeoutMs: number
): Promise<URL | null> {
	try {
		const response = await fetch(OPENAI_DISCOVERY_URL, {
			redirect: 'error',
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) return null;
		const discovery = await readJsonObject(response);
		if (!discovery || discovery.issuer !== OPENAI_ISSUER) return null;
		const endpoint = discovery[field];
		if (typeof endpoint !== 'string') return null;
		const url = new URL(endpoint);
		return url.protocol === 'https:' && url.hostname === 'auth.openai.com' ? url : null;
	} catch {
		return null;
	}
}

async function getJwks(): Promise<ReturnType<typeof createRemoteJWKSet>> {
	if (remoteJwks) return remoteJwks;
	const jwksUrl = await fetchDiscoveryEndpoint('jwks_uri', 10_000);
	if (!jwksUrl) {
		throw new ChatGPTOAuthError(
			503,
			'ChatGPT identity verification is temporarily unavailable.',
			'chatgpt_identity_unavailable'
		);
	}
	try {
		remoteJwks = createRemoteJWKSet(jwksUrl, {
			[customFetch]: (url, options) => fetch(url, { ...options, redirect: 'error' })
		});
		return remoteJwks;
	} catch {
		throw new ChatGPTOAuthError(
			503,
			'ChatGPT identity verification is temporarily unavailable.',
			'chatgpt_identity_unavailable'
		);
	}
}

async function verifyIdentityToken(
	idToken: string,
	clientId: string,
	expectedNonce: string
): Promise<JWTPayload> {
	try {
		const { payload } = await jwtVerify(idToken, await getJwks(), {
			issuer: OPENAI_ISSUER,
			audience: clientId,
			requiredClaims: ['sub', 'exp', 'iat'],
			clockTolerance: 5
		});
		if (payload.nonce !== expectedNonce || typeof payload.sub !== 'string' || !payload.sub) {
			throw new Error('Identity token did not match the authorization transaction.');
		}
		return payload;
	} catch {
		throw new ChatGPTOAuthError(
			401,
			'ChatGPT identity could not be verified. Please start again.',
			'chatgpt_identity_invalid'
		);
	}
}

function scopesFrom(value: unknown): string[] {
	return typeof value === 'string' ? [...new Set(value.split(/\s+/).filter(Boolean))] : [];
}

function parseEarliestRefreshAt(value: unknown): number {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value < 10_000_000_000 ? value * 1000 : value;
	}
	if (typeof value === 'string' && value) {
		const numeric = Number(value);
		if (Number.isFinite(numeric)) return numeric < 10_000_000_000 ? numeric * 1000 : numeric;
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}

function validateTokenResponse(value: Record<string, unknown>): {
	credentials: ChatGPTCredentials;
	expiresAt: number;
	earliestRefreshAt: number;
	scopes: string[];
} {
	if (
		typeof value.access_token !== 'string' ||
		typeof value.id_token !== 'string' ||
		!(typeof value.refresh_token === 'string' || value.refresh_token === undefined)
	) {
		throw new ChatGPTOAuthError(
			502,
			'ChatGPT did not return a usable connection.',
			'chatgpt_token_response_invalid'
		);
	}
	const expiresIn = Number(value.expires_in);
	if (!Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 86_400) {
		throw new ChatGPTOAuthError(
			502,
			'ChatGPT did not return a usable connection.',
			'chatgpt_token_response_invalid'
		);
	}
	return {
		credentials: {
			accessToken: value.access_token,
			refreshToken: typeof value.refresh_token === 'string' ? value.refresh_token : null,
			idToken: value.id_token
		},
		expiresAt: Date.now() + expiresIn * 1000,
		earliestRefreshAt: parseEarliestRefreshAt(value.earliest_refresh_at),
		scopes: scopesFrom(value.scope)
	};
}

function takePending(
	stateHash: string,
	transaction: LocalPendingTransaction
): LocalPendingTransaction | null {
	const current = pendingTransactions.get(stateHash);
	if (!current || current !== transaction) return null;
	if (current.createdAt + TRANSACTION_TTL_MS <= Date.now()) {
		current.cleanup();
		return null;
	}
	pendingTransactions.delete(stateHash);
	current.cleanup();
	return current;
}

function validateCallbackStateHash(
	url: URL,
	options?: { maxLength?: number; expectedStateHash?: string }
): string | null {
	const state = url.searchParams.get('state');
	if (
		!state ||
		(options?.maxLength !== undefined && state.length > options.maxLength) ||
		url.searchParams.getAll('state').length !== 1
	) {
		return null;
	}
	const stateHash = sha256Base64Url(state);
	if (options?.expectedStateHash !== undefined && stateHash !== options.expectedStateHash) {
		return null;
	}
	return stateHash;
}

async function verifyAndSaveChatGPTAccount(input: {
	userId: string;
	sessionBinding: string;
	accountId?: string;
	mode: OAuthMode;
	enforceAccountMode: boolean;
	clientId: string;
	nonce: string;
	parsed: ReturnType<typeof validateTokenResponse>;
}): Promise<ChatGPTAccount> {
	const identity = await verifyIdentityToken(
		input.parsed.credentials.idToken,
		input.clientId,
		input.nonce
	);
	if (input.accountId) {
		const previous = getChatGPTAccount(input.userId, input.accountId);
		if (
			!previous ||
			(input.enforceAccountMode && previous.mode !== input.mode) ||
			previous.clientId !== input.clientId ||
			previous.subject !== identity.sub
		) {
			throw new ChatGPTOAuthError(
				401,
				'Authorize the same ChatGPT account, or add a new account.',
				'chatgpt_account_mismatch'
			);
		}
	}
	if (!isSessionBindingActive(input.userId, input.sessionBinding)) {
		throw new ChatGPTOAuthError(
			401,
			'Your Flavorithm session has expired.',
			'chatgpt_session_expired'
		);
	}
	return saveChatGPTAccount({
		userId: input.userId,
		...(input.accountId ? { accountId: input.accountId } : {}),
		mode: input.mode,
		clientId: input.clientId,
		subject: identity.sub!,
		email:
			identity.email_verified === true && typeof identity.email === 'string'
				? identity.email
				: null,
		scopes: input.parsed.scopes,
		credentials: input.parsed.credentials,
		expiresAt: input.parsed.expiresAt,
		earliestRefreshAt: input.parsed.earliestRefreshAt
	});
}

async function finishCallback(
	url: URL,
	transaction: PendingTransaction | LocalPendingTransaction
): Promise<Response> {
	const pending =
		transaction.mode === 'local'
			? takePending(transaction.stateHash, transaction as LocalPendingTransaction)
			: transaction;
	if (!pending)
		return htmlResponse(
			'This ChatGPT connection has expired or was already used.',
			undefined,
			false,
			400
		);
	if (!isSessionBindingActive(pending.userId, pending.sessionBinding)) {
		return htmlResponse(
			'Your Flavorithm session expired. Return to the app and sign in again.',
			pending.appOrigin,
			false,
			401
		);
	}
	if (
		url.searchParams.getAll('code').length > 1 ||
		url.searchParams.getAll('client_id').length > 1
	) {
		return htmlResponse(
			'ChatGPT returned an invalid callback. Return to Flavorithm and start again.',
			pending.appOrigin,
			false,
			400
		);
	}
	const oauthError = url.searchParams.get('error');
	if (oauthError) {
		const message =
			oauthError === 'access_denied'
				? 'ChatGPT plan access was not approved. You can return to Flavorithm and try again.'
				: 'ChatGPT could not complete the connection. Return to Flavorithm and try again.';
		return htmlResponse(message, pending.appOrigin, false, 200);
	}
	const code = url.searchParams.get('code');
	if (!code || code.length > 4_096) {
		return htmlResponse(
			'ChatGPT did not return an authorization code. Return to Flavorithm and try again.',
			pending.appOrigin,
			false,
			400
		);
	}
	const returnedClientId = url.searchParams.get('client_id');
	let clientId = pending.clientId;
	if (pending.newRegistration) {
		if (
			!returnedClientId ||
			returnedClientId === INITIAL_CLIENT_ID ||
			returnedClientId.length > 512
		) {
			return htmlResponse(
				'The new ChatGPT registration did not include its issued client ID.',
				pending.appOrigin,
				false,
				400
			);
		}
		clientId = returnedClientId;
	} else if (returnedClientId && returnedClientId !== pending.clientId) {
		return htmlResponse(
			'ChatGPT returned a different client registration than the one selected.',
			pending.appOrigin,
			false,
			400
		);
	}
	if (pending.mode === 'hosted' && clientId !== pending.clientId) {
		return htmlResponse(
			'ChatGPT returned a different client registration than the one configured.',
			pending.appOrigin,
			false,
			400
		);
	}

	try {
		const response = await exchangeAuthorizationCode({
			mode: pending.mode,
			clientId,
			code,
			verifier: pending.verifier,
			redirectUri: pending.redirectUri
		});
		const parsed = validateTokenResponse(response);
		await verifyAndSaveChatGPTAccount({
			userId: pending.userId,
			sessionBinding: pending.sessionBinding,
			accountId: pending.accountId,
			mode: pending.mode,
			enforceAccountMode: false,
			clientId,
			nonce: pending.nonce,
			parsed
		});
		return htmlResponse(
			'Your ChatGPT account is connected. Return to Flavorithm to choose it for AI requests.',
			pending.appOrigin,
			true
		);
	} catch (error) {
		if (error instanceof ChatGPTOAuthError) {
			const status = error.status >= 500 ? 502 : error.status;
			const message =
				error.code === 'chatgpt_account_mismatch'
					? 'The signed-in ChatGPT account does not match the selected connection.'
					: error.code === 'chatgpt_session_expired'
						? 'Your Flavorithm session expired. Return to the app and sign in again.'
						: error.status === 401
							? 'ChatGPT identity could not be verified. Return to Flavorithm and start again.'
							: 'ChatGPT could not complete the connection. Return to Flavorithm and try again.';
			return htmlResponse(message, pending.appOrigin, false, status);
		}
		return htmlResponse(
			'ChatGPT could not complete the connection. Return to Flavorithm and try again.',
			pending.appOrigin,
			false,
			502
		);
	}
}

function serverCallbackConfiguration(server: LoopbackCallbackServer): {
	host: string;
	uri: string;
} | null {
	return server.flavorithmOAuthHost && server.flavorithmOAuthUri
		? { host: server.flavorithmOAuthHost, uri: server.flavorithmOAuthUri }
		: null;
}

export async function handleHostedChatGPTCallback(
	url: URL,
	context: { userId: string | null; sessionBinding: string | null }
): Promise<Response> {
	if (!context.userId || !context.sessionBinding) {
		return htmlResponse('Your Flavorithm session could not be verified.', undefined, false, 401);
	}
	if (url.href.length > 8_192) {
		return htmlResponse('This callback request could not be accepted.', undefined, false, 413);
	}
	const stateHash = validateCallbackStateHash(url, { maxLength: 256 });
	if (!stateHash) {
		return htmlResponse('This ChatGPT connection could not be verified.', undefined, false, 400);
	}
	const expected = hostedClientConfig();
	if (!expected || url.origin + url.pathname !== expected.redirectUri) {
		return htmlResponse(
			'This callback could not be matched to the hosted OAuth configuration.',
			undefined,
			false,
			400
		);
	}
	let consumed: ReturnType<typeof consumeHostedOAuthTransaction>;
	try {
		consumed = consumeHostedOAuthTransaction(stateHash);
	} catch {
		return htmlResponse(
			'This ChatGPT connection has expired or was already used.',
			undefined,
			false,
			400
		);
	}
	if (!consumed) {
		return htmlResponse(
			'This ChatGPT connection has expired or was already used.',
			undefined,
			false,
			400
		);
	}
	let pending: PendingTransaction;
	try {
		const candidate: unknown = JSON.parse(consumed.payload);
		if (!isJsonObject(candidate)) throw new Error('Invalid payload');
		if (
			candidate.stateHash !== stateHash ||
			candidate.userId !== consumed.userId ||
			candidate.createdAt !== consumed.createdAt ||
			candidate.mode !== 'hosted' ||
			candidate.redirectUri !== expected.redirectUri ||
			candidate.appOrigin !== new URL(expected.redirectUri).origin ||
			candidate.clientId !== expected.clientId ||
			candidate.newRegistration !== false ||
			typeof candidate.verifier !== 'string' ||
			typeof candidate.nonce !== 'string' ||
			typeof candidate.sessionBinding !== 'string' ||
			(candidate.accountId !== undefined && typeof candidate.accountId !== 'string')
		) {
			throw new Error('Invalid transaction');
		}
		pending = candidate as unknown as PendingTransaction;
	} catch {
		return htmlResponse(
			'This ChatGPT connection has expired or was already used.',
			undefined,
			false,
			400
		);
	}
	if (pending.userId !== context.userId || pending.sessionBinding !== context.sessionBinding) {
		return htmlResponse('Your Flavorithm session could not be verified.', undefined, false, 401);
	}
	return finishCallback(url, pending);
}

export async function disconnectChatGPTAccount(
	userId: string,
	accountId: string
): Promise<{ remoteRevoked: boolean }> {
	if (!getChatGPTAccount(userId, accountId))
		throw new ChatGPTOAuthError(404, 'ChatGPT account was not found.', 'chatgpt_account_not_found');
	const leaseToken = randomUUID();
	const coordinationDeadline = Date.now() + 20_000;
	let coordinated = claimChatGPTRefreshLease(userId, accountId, leaseToken, Date.now() + 90_000);
	while (!coordinated && Date.now() < coordinationDeadline) {
		if (!getChatGPTAccount(userId, accountId)) return { remoteRevoked: false };
		await delay(100);
		coordinated = claimChatGPTRefreshLease(userId, accountId, leaseToken, Date.now() + 90_000);
	}
	if (!coordinated) {
		// A stale refresh lease must not keep local credentials usable after disconnect.
		clearChatGPTCredentials(userId, accountId);
		return { remoteRevoked: false };
	}

	let remoteRevoked = false;
	try {
		// Read only after owning the refresh lease so rotation cannot make this token stale.
		const account = getChatGPTAccount(userId, accountId);
		if (!account) return { remoteRevoked: false };
		let credentials: ChatGPTCredentials | null = null;
		if (account.credentialEnvelope) {
			try {
				credentials = decryptChatGPTCredentials(
					userId,
					account.id,
					account.mode,
					account.credentialEnvelope
				);
			} catch {
				credentials = null;
			}
		}
		if (!credentials?.refreshToken) return { remoteRevoked: false };
		const endpoint =
			(await fetchDiscoveryEndpoint('revocation_endpoint', 8_000))?.toString() ?? null;
		if (endpoint) {
			for (let attempt = 0; attempt < 3; attempt += 1) {
				try {
					const response = await postAuthenticatedForm({
						url: endpoint,
						mode: account.mode,
						clientId: account.clientId,
						params: {
							token: credentials.refreshToken,
							token_type_hint: 'refresh_token'
						},
						timeoutMs: 8_000
					});
					if (response.status === 200) {
						remoteRevoked = true;
						break;
					}
					if (response.status < 500 || attempt === 2) break;
				} catch (error) {
					if (error instanceof ChatGPTOAuthError || attempt === 2) break;
				}
				await delay(150 * (attempt + 1));
			}
		}
	} finally {
		if (!clearChatGPTCredentials(userId, accountId, leaseToken)) {
			// Reauthorization or an expired lease changed the row while revocation was in flight.
			// Prefer the explicit local disconnect and never claim remote revocation in that case.
			clearChatGPTCredentials(userId, accountId);
			remoteRevoked = false;
		}
	}
	return { remoteRevoked };
}

const TERMINAL_REFRESH_ERROR_CODES = new Set([
	'invalid_grant',
	'invalid_refresh_token',
	'token_expired',
	'refresh_token_expired',
	'refresh_token_invalidated',
	'refresh_token_reused'
]);

export function isTerminalChatGPTRefreshCode(code: string | undefined): boolean {
	return Boolean(code && TERMINAL_REFRESH_ERROR_CODES.has(code));
}

function parseRetryAfterMs(value: string | null | undefined, now = Date.now()): number | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const seconds = Number(trimmed);
		if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
		return null;
	}
	const parsed = Date.parse(trimmed);
	if (Number.isFinite(parsed) && parsed > now) return parsed - now;
	return null;
}

function requireConnectedAccount(
	account: ChatGPTAccount | null | undefined
): ConnectedChatGPTAccount {
	if (!account?.credentialEnvelope) {
		throw new ChatGPTOAuthError(
			401,
			'Reconnect this ChatGPT account to continue.',
			'chatgpt_account_reauth_required'
		);
	}
	return account as ConnectedChatGPTAccount;
}

function decryptAccountCredentials(
	userId: string,
	account: ChatGPTAccount | null | undefined
): ChatGPTCredentials {
	const connected = requireConnectedAccount(account);
	try {
		return decryptChatGPTCredentials(
			userId,
			connected.id,
			connected.mode,
			connected.credentialEnvelope
		);
	} catch {
		throw new ChatGPTOAuthError(
			503,
			'ChatGPT credentials could not be read securely.',
			'chatgpt_credentials_unavailable'
		);
	}
}

type RefreshGuardResult =
	| { kind: 'reuse'; resolved: ResolvedChatGPTAccess }
	| {
			kind: 'refresh';
			account: ConnectedChatGPTAccount;
			credentials: ChatGPTCredentials;
			cooldownKey: string;
	  };

function inspectAccountForRefresh(input: {
	userId: string;
	accountId: string;
	force: boolean;
	rejectedAccessToken?: string;
	baselineAccessToken?: string;
	baselineRefreshToken?: string | null;
	leaseToken?: string;
}): RefreshGuardResult {
	const account = getChatGPTAccount(input.userId, input.accountId);
	if (!account) {
		throw new ChatGPTOAuthError(404, 'ChatGPT account was not found.', 'chatgpt_account_not_found');
	}
	if (
		!account.scopes.includes('chatgpt.tokens.use.direct') &&
		account.clientId !== CODEX_CLIENT_ID
	) {
		throw new ChatGPTOAuthError(
			403,
			'ChatGPT plan access was not approved for this account.',
			'chatgpt_plan_scope_missing'
		);
	}
	const credentials = decryptAccountCredentials(input.userId, account);
	const connected = account as ConnectedChatGPTAccount;
	const now = Date.now();
	const cooldownKey = `${input.userId}:${connected.id}`;
	const activeCooldown = forcedRefreshCooldowns.get(cooldownKey);
	const inForcedCooldown =
		activeCooldown !== undefined &&
		activeCooldown.until > now &&
		connected.credentialEnvelope === activeCooldown.credentialEnvelope;
	if (activeCooldown && !inForcedCooldown) {
		forcedRefreshCooldowns.delete(cooldownKey);
	}
	const resolved: ResolvedChatGPTAccess = {
		accessToken: credentials.accessToken,
		clientId: connected.clientId,
		codexAccountId: credentials.codexAccountId,
		credentialEnvelope: connected.credentialEnvelope
	};
	if (input.force) {
		if (
			connected.expiresAt > now &&
			((input.rejectedAccessToken && credentials.accessToken !== input.rejectedAccessToken) ||
				(input.baselineAccessToken !== undefined &&
					credentials.accessToken !== input.baselineAccessToken) ||
				(input.baselineRefreshToken !== undefined &&
					credentials.refreshToken !== input.baselineRefreshToken))
		) {
			return { kind: 'reuse', resolved };
		}
	} else if (
		connected.expiresAt > now + ACCESS_TOKEN_EARLY_REFRESH_MS ||
		(connected.expiresAt > now && connected.earliestRefreshAt > now)
	) {
		return { kind: 'reuse', resolved };
	}

	if (input.leaseToken !== undefined) {
		if (!credentials.refreshToken) {
			clearChatGPTCredentials(input.userId, connected.id, input.leaseToken);
			forcedRefreshCooldowns.delete(cooldownKey);
			throw new ChatGPTOAuthError(
				401,
				'Reconnect this ChatGPT account to continue.',
				'chatgpt_account_reauth_required'
			);
		}
		if (connected.earliestRefreshAt > now || (input.force && inForcedCooldown)) {
			throw new ChatGPTOAuthError(
				503,
				'ChatGPT access is temporarily waiting to refresh. Please retry shortly.',
				'chatgpt_refresh_not_ready'
			);
		}
	} else if (
		credentials.refreshToken &&
		(connected.earliestRefreshAt > now || (input.force && inForcedCooldown)) &&
		(connected.refreshLockUntil ?? 0) <= now
	) {
		throw new ChatGPTOAuthError(
			503,
			'ChatGPT access is temporarily waiting to refresh. Please retry shortly.',
			'chatgpt_refresh_not_ready'
		);
	}

	return { kind: 'refresh', account: connected, credentials, cooldownKey };
}

async function refreshAccountAccessToken(
	userId: string,
	accountId: string,
	options?: { force?: boolean; rejectedAccessToken?: string }
): Promise<ResolvedChatGPTAccess> {
	const force = Boolean(options?.force);
	const rejectedAccessToken = options?.rejectedAccessToken;
	let baselineAccessToken: string | undefined;
	let baselineRefreshToken: string | null | undefined;
	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		const preLease = inspectAccountForRefresh({
			userId,
			accountId,
			force,
			rejectedAccessToken,
			baselineAccessToken,
			baselineRefreshToken
		});
		if (preLease.kind === 'reuse') return preLease.resolved;
		baselineAccessToken ??= preLease.credentials.accessToken;
		if (baselineRefreshToken === undefined) {
			baselineRefreshToken = preLease.credentials.refreshToken;
		}

		const leaseNow = Date.now();
		const leaseToken = randomUUID();
		if (
			!claimChatGPTRefreshLease(
				userId,
				preLease.account.id,
				leaseToken,
				leaseNow + REFRESH_LEASE_MS,
				leaseNow
			)
		) {
			await delay(200);
			continue;
		}
		try {
			const leased = inspectAccountForRefresh({
				userId,
				accountId: preLease.account.id,
				force,
				rejectedAccessToken,
				baselineAccessToken,
				baselineRefreshToken,
				leaseToken
			});
			if (leased.kind === 'reuse') return leased.resolved;
			const { account, credentials, cooldownKey } = leased;
			const refreshToken = credentials.refreshToken!;

			const recordRefreshCooldown = (cooldownMs = REFRESH_FAILURE_COOLDOWN_MS) => {
				const until = Date.now() + cooldownMs;
				deferChatGPTRefresh(userId, account.id, leaseToken, until);
				forcedRefreshCooldowns.set(cooldownKey, {
					until,
					credentialEnvelope: account.credentialEnvelope
				});
			};

			const failTransientRefresh = (retryAfterHeader?: string | null): never => {
				const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
				const cooldownMs =
					retryAfterMs !== null
						? Math.min(60_000, Math.max(REFRESH_FAILURE_COOLDOWN_MS, retryAfterMs))
						: REFRESH_FAILURE_COOLDOWN_MS;
				recordRefreshCooldown(cooldownMs);
				throw new ChatGPTOAuthError(
					502,
					'ChatGPT access could not be refreshed. Please retry.',
					'chatgpt_refresh_failed'
				);
			};

			let response: Response;
			try {
				response = await postAuthenticatedForm({
					url: account.clientId === CODEX_CLIENT_ID ? CODEX_TOKEN_URL : OPENAI_TOKEN_URL,
					mode: account.mode,
					clientId: account.clientId,
					params: {
						grant_type: 'refresh_token',
						refresh_token: refreshToken,
						...(account.clientId === CODEX_CLIENT_ID ? {} : { resource: OPENAI_RESOURCE })
					},
					timeoutMs: 12_000,
					onAuthConfigError: () => recordRefreshCooldown()
				});
			} catch (error) {
				if (error instanceof ChatGPTOAuthError) throw error;
				return failTransientRefresh();
			}
			const responseBody = await readJsonObject(response);
			if (!response.ok) {
				const providerError = responseBody?.error;
				const errorCode =
					typeof providerError === 'string'
						? providerError
						: isJsonObject(providerError)
							? providerError.code
							: null;
				if (typeof errorCode === 'string' && TERMINAL_REFRESH_ERROR_CODES.has(errorCode)) {
					const failedEnvelope = account.credentialEnvelope;
					const cleared = clearChatGPTCredentials(userId, account.id, leaseToken);
					forcedRefreshCooldowns.delete(cooldownKey);
					if (!cleared) {
						const latest = getChatGPTAccount(userId, account.id);
						if (
							latest?.credentialEnvelope &&
							latest.credentialEnvelope !== failedEnvelope &&
							latest.expiresAt > Date.now() &&
							(latest.scopes.includes('chatgpt.tokens.use.direct') ||
								latest.clientId === CODEX_CLIENT_ID)
						) {
							try {
								const rotated = decryptAccountCredentials(userId, latest);
								return {
									accessToken: rotated.accessToken,
									clientId: latest.clientId,
									codexAccountId: rotated.codexAccountId,
									credentialEnvelope: latest.credentialEnvelope
								};
							} catch {
								// Fall through if the replacement envelope cannot be decrypted.
							}
						}
					}
					throw new ChatGPTOAuthError(
						401,
						'Reconnect this ChatGPT account to continue.',
						'chatgpt_account_reauth_required',
						errorCode,
						failedEnvelope
					);
				}
				return failTransientRefresh(response.headers.get('retry-after'));
			}
			if (!responseBody) {
				return failTransientRefresh();
			}
			const refreshResult = responseBody;
			if (typeof refreshResult.access_token !== 'string') {
				return failTransientRefresh();
			}
			const expiresIn =
				account.clientId === CODEX_CLIENT_ID
					? (codexTokenExpiry(refreshResult.access_token, refreshResult.expires_in) - Date.now()) /
						1000
					: Number(refreshResult.expires_in);
			if (
				!Number.isFinite(expiresIn) ||
				expiresIn <= 0 ||
				expiresIn > (account.clientId === CODEX_CLIENT_ID ? 31 * 86_400 : 86_400)
			) {
				return failTransientRefresh();
			}
			const nextCredentials: ChatGPTCredentials = {
				...credentials,
				accessToken: refreshResult.access_token,
				refreshToken:
					typeof refreshResult.refresh_token === 'string'
						? refreshResult.refresh_token
						: credentials.refreshToken,
				idToken:
					typeof refreshResult.id_token === 'string' ? refreshResult.id_token : credentials.idToken
			};
			const scopes =
				account.clientId === CODEX_CLIENT_ID
					? [CODEX_SCOPE]
					: typeof refreshResult.scope === 'string'
						? scopesFrom(refreshResult.scope)
						: account.scopes;
			const credentialEnvelope = encryptChatGPTCredentials(
				userId,
				account.id,
				account.mode,
				nextCredentials
			);
			const saved = persistRefreshedChatGPTCredentials({
				userId,
				accountId: account.id,
				leaseToken,
				credentials: nextCredentials,
				credentialEnvelope,
				expiresAt: Date.now() + expiresIn * 1000,
				earliestRefreshAt: parseEarliestRefreshAt(refreshResult.earliest_refresh_at),
				scopes
			});
			if (!saved) {
				recordRefreshCooldown();
				throw new ChatGPTOAuthError(
					503,
					'ChatGPT access could not be saved securely.',
					'chatgpt_credentials_unavailable'
				);
			}
			forcedRefreshCooldowns.delete(cooldownKey);
			if (!scopes.includes('chatgpt.tokens.use.direct') && account.clientId !== CODEX_CLIENT_ID) {
				throw new ChatGPTOAuthError(
					403,
					'ChatGPT plan access is no longer authorized.',
					'chatgpt_plan_scope_missing'
				);
			}
			return {
				accessToken: nextCredentials.accessToken,
				clientId: account.clientId,
				codexAccountId: nextCredentials.codexAccountId,
				credentialEnvelope
			};
		} finally {
			releaseChatGPTRefreshLease(userId, preLease.account.id, leaseToken);
		}
	}
	throw new ChatGPTOAuthError(
		503,
		'ChatGPT access is being refreshed. Please retry shortly.',
		'chatgpt_refresh_in_progress'
	);
}

async function resolveChatGPTAccess(
	userId: string,
	accountId: string,
	staleCredentialEnvelope?: string
): Promise<ResolvedChatGPTAccess> {
	const key = `${userId}:${accountId}`;
	const existing = refreshPromises.get(key);
	if (existing) {
		if (!staleCredentialEnvelope) return existing.promise;
		const candidate = await existing.promise;
		if (candidate.credentialEnvelope !== staleCredentialEnvelope) return candidate;
		const afterWait = refreshPromises.get(key);
		if (afterWait && afterWait !== existing) {
			const nextCandidate = await afterWait.promise;
			if (nextCandidate.credentialEnvelope !== staleCredentialEnvelope) return nextCandidate;
		}
	}
	const entry: InFlightRefresh = {
		promise: refreshAccountAccessToken(userId, accountId),
		forced: false
	};
	refreshPromises.set(key, entry);
	try {
		return await entry.promise;
	} finally {
		if (refreshPromises.get(key) === entry) refreshPromises.delete(key);
	}
}

export async function getChatGPTAccessToken(userId: string, accountId: string): Promise<string> {
	return (await resolveChatGPTAccess(userId, accountId)).accessToken;
}

async function forceRefreshChatGPTAccess(
	userId: string,
	accountId: string,
	rejectedAccessToken?: string,
	staleCredentialEnvelope?: string
): Promise<ResolvedChatGPTAccess> {
	const key = `${userId}:${accountId}`;
	const isUsableCandidate = (candidate: ResolvedChatGPTAccess) =>
		(!rejectedAccessToken || candidate.accessToken !== rejectedAccessToken) &&
		(!staleCredentialEnvelope || candidate.credentialEnvelope !== staleCredentialEnvelope);
	const matchesForcedTarget = (entry: InFlightRefresh) =>
		entry.forced &&
		(!rejectedAccessToken ||
			!entry.rejectedAccessToken ||
			entry.rejectedAccessToken === rejectedAccessToken);

	const existing = refreshPromises.get(key);
	if (existing) {
		if (matchesForcedTarget(existing) && !staleCredentialEnvelope) {
			return existing.promise;
		}
		const candidate = await existing.promise;
		if (isUsableCandidate(candidate)) {
			return candidate;
		}
		const afterWait = refreshPromises.get(key);
		if (afterWait && afterWait !== existing && matchesForcedTarget(afterWait)) {
			const nextCandidate = await afterWait.promise;
			if (isUsableCandidate(nextCandidate)) {
				return nextCandidate;
			}
		}
	}

	const entry: InFlightRefresh = {
		promise: refreshAccountAccessToken(userId, accountId, {
			force: true,
			rejectedAccessToken
		}),
		forced: true,
		rejectedAccessToken
	};
	refreshPromises.set(key, entry);
	try {
		return await entry.promise;
	} finally {
		if (refreshPromises.get(key) === entry) refreshPromises.delete(key);
	}
}

export async function forceRefreshChatGPTAccessToken(
	userId: string,
	accountId: string,
	rejectedAccessToken?: string
): Promise<string> {
	return (await forceRefreshChatGPTAccess(userId, accountId, rejectedAccessToken)).accessToken;
}

function clearCredentialsUnderLease(input: {
	userId: string;
	accountId: string;
	skipPreLeaseRead?: boolean;
	shouldAttemptPreLease?: (account: ConnectedChatGPTAccount) => boolean;
	shouldClear: (account: ConnectedChatGPTAccount) => boolean;
}): boolean {
	if (!input.skipPreLeaseRead) {
		const account = getChatGPTAccount(input.userId, input.accountId);
		if (!account?.credentialEnvelope) return false;
		const connected = account as ConnectedChatGPTAccount;
		if (input.shouldAttemptPreLease && !input.shouldAttemptPreLease(connected)) {
			return false;
		}
	}
	const leaseToken = randomUUID();
	if (
		!claimChatGPTRefreshLease(
			input.userId,
			input.accountId,
			leaseToken,
			Date.now() + REFRESH_LEASE_MS
		)
	) {
		return false;
	}
	try {
		const latest = getChatGPTAccount(input.userId, input.accountId);
		if (!latest?.credentialEnvelope) return false;
		let mayClear = false;
		try {
			mayClear = input.shouldClear(latest as ConnectedChatGPTAccount);
		} catch {
			// Retain stored credentials on transient decryption errors.
			return false;
		}
		return mayClear ? clearChatGPTCredentials(input.userId, input.accountId, leaseToken) : false;
	} finally {
		releaseChatGPTRefreshLease(input.userId, input.accountId, leaseToken);
	}
}

function clearMissingCodexAccountCredentials(
	userId: string,
	accountId: string,
	expectedCredentialEnvelope?: string
): void {
	clearCredentialsUnderLease({
		userId,
		accountId,
		skipPreLeaseRead: true,
		shouldClear: (latest) =>
			(expectedCredentialEnvelope === undefined ||
				latest.credentialEnvelope === expectedCredentialEnvelope) &&
			latest.clientId === CODEX_CLIENT_ID &&
			!decryptChatGPTCredentials(userId, latest.id, latest.mode, latest.credentialEnvelope)
				.codexAccountId
	});
}

export function clearTerminalChatGPTCredentials(
	userId: string,
	accountId: string,
	errorCode: string | undefined,
	expectedCredentialEnvelope?: string
): boolean {
	if (!isTerminalChatGPTRefreshCode(errorCode)) return false;
	const matchesEnvelope = (account: ConnectedChatGPTAccount) =>
		expectedCredentialEnvelope === undefined ||
		account.credentialEnvelope === expectedCredentialEnvelope;
	return clearCredentialsUnderLease({
		userId,
		accountId,
		shouldAttemptPreLease: matchesEnvelope,
		shouldClear: matchesEnvelope
	});
}

export function clearUnusableChatGPTCredentials(
	userId: string,
	accountId: string,
	expectedAccessToken?: string
): void {
	clearCredentialsUnderLease({
		userId,
		accountId,
		shouldClear: (latest) =>
			expectedAccessToken === undefined ||
			decryptChatGPTCredentials(userId, latest.id, latest.mode, latest.credentialEnvelope)
				.accessToken === expectedAccessToken
	});
}

export function enforceChatGPTStartRateLimit(userId: string, clientAddress: string): void {
	consumeRateLimit(`chatgpt-oauth:${userId}`, 10, 15 * 60 * 1000);
	consumeRateLimit(`chatgpt-oauth-ip:${clientAddress}`, 30, 15 * 60 * 1000);
}

function buildChatGPTConnection(
	userId: string,
	accountId: string,
	fetcher: typeof fetch,
	resolved: ResolvedChatGPTAccess
) {
	const account = requireConnectedAccount(getChatGPTAccount(userId, accountId));
	if (
		account.credentialEnvelope !== resolved.credentialEnvelope ||
		account.clientId !== resolved.clientId ||
		account.expiresAt <= Date.now()
	) {
		return null;
	}
	if (
		!account.scopes.includes('chatgpt.tokens.use.direct') &&
		account.clientId !== CODEX_CLIENT_ID
	) {
		throw new ChatGPTOAuthError(
			403,
			'ChatGPT plan access was not approved for this account.',
			'chatgpt_plan_scope_missing'
		);
	}
	if (account.clientId !== CODEX_CLIENT_ID) {
		return { accessToken: resolved.accessToken, fetcher, codex: false };
	}
	if (!resolved.codexAccountId) {
		clearMissingCodexAccountCredentials(userId, account.id, account.credentialEnvelope);
		throw new ChatGPTOAuthError(
			401,
			'Reconnect your Codex subscription.',
			'chatgpt_account_reauth_required'
		);
	}
	return {
		accessToken: resolved.accessToken,
		codex: true,
		fetcher: codexSubscriptionFetch(resolved.accessToken, resolved.codexAccountId, fetcher)
	};
}

async function resolveVerifiedChatGPTConnection(
	userId: string,
	accountId: string,
	fetcher: typeof fetch,
	options?: { force?: boolean; rejectedAccessToken?: string }
) {
	let staleCredentialEnvelope: string | undefined;
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const resolved = options?.force
			? await forceRefreshChatGPTAccess(
					userId,
					accountId,
					options.rejectedAccessToken,
					staleCredentialEnvelope
				)
			: await resolveChatGPTAccess(userId, accountId, staleCredentialEnvelope);
		const connection = buildChatGPTConnection(userId, accountId, fetcher, resolved);
		if (connection) return connection;
		staleCredentialEnvelope = resolved.credentialEnvelope;
	}
	throw new ChatGPTOAuthError(
		503,
		'ChatGPT access is being refreshed. Please retry shortly.',
		'chatgpt_refresh_in_progress'
	);
}

export async function getChatGPTConnection(
	userId: string,
	accountId: string,
	fetcher: typeof fetch
) {
	return resolveVerifiedChatGPTConnection(userId, accountId, fetcher);
}

export async function withChatGPTConnection<T>(
	userId: string,
	accountId: string,
	fetcher: typeof fetch,
	operation: (connection: Awaited<ReturnType<typeof getChatGPTConnection>>) => Promise<T>,
	options?: { sharedHost?: boolean }
): Promise<T> {
	let connection = await getChatGPTConnection(userId, accountId, fetcher);
	try {
		return await operation(connection);
	} catch (error) {
		if (!(error instanceof ChatGPTInferenceError) || error.status !== 401) {
			if (
				error instanceof ChatGPTInferenceError &&
				error.code === 'subscription_sharing_invalid_user'
			) {
				Object.assign(error, { rejectedAccessToken: connection.accessToken });
			}
			throw error;
		}
		connection = await resolveVerifiedChatGPTConnection(userId, accountId, fetcher, {
			force: true,
			rejectedAccessToken: connection.accessToken
		});
		try {
			return await operation(connection);
		} catch (retryError) {
			if (retryError instanceof ChatGPTInferenceError) {
				if (retryError.status === 401 && !options?.sharedHost) {
					clearUnusableChatGPTCredentials(userId, accountId, connection.accessToken);
				} else if (retryError.code === 'subscription_sharing_invalid_user') {
					Object.assign(retryError, { rejectedAccessToken: connection.accessToken });
				}
			}
			throw retryError;
		}
	}
}

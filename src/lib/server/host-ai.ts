import { HOST_CONNECTION_ID } from '#lib/ai-connections.ts';
import { ChatGPTOAuthError, withChatGPTConnection } from './chatgpt-oauth.ts';
import { CODEX_CLIENT_ID } from './codex-device.ts';
import { ApiError, consumeRateLimit, getDatabase } from '#lib/server/db.ts';
import { canDecryptChatGPTCredentials, getChatGPTAccount } from './oauth-storage.ts';

const AI_USER_HOURLY_LIMIT = 30;
const AI_USER_WINDOW_MS = 60 * 60 * 1000;
const HOST_NOT_ENABLED_MESSAGE = 'Host AI is not enabled. Connect a personal model in Settings.';
const PERSONAL_CHATGPT_REQUIRED_MESSAGE = 'Select a personal ChatGPT account or another provider.';

const db = getDatabase();
db.exec(`CREATE TABLE IF NOT EXISTS host_ai (
 id INTEGER PRIMARY KEY CHECK(id = 1), user_id TEXT NOT NULL,
 account_id TEXT NOT NULL, model TEXT NOT NULL
)`);
export { HOST_CONNECTION_ID };

export type HostAIConfig = { userId: string; accountId: string; model: string };
export type AIRouteState = {
	usingHostAI: boolean;
	hostTarget: { userId: string; accountId: string } | null;
	personalAccountId: string;
	isChatGPTProvider: boolean;
};
export type HostAIPrecedenceInput = {
	provider?: string;
	apiKey?: string;
	connectionId?: string;
	usePersonalAI?: boolean;
};
export type ResolveHostAIPrecedenceOptions = {
	trimPersonalConnectionId?: boolean;
	rejectExplicitPersonalHostConnectionId?: boolean;
};
export type HostAIPrecedenceResult =
	| { usingHostAI: true; host: HostAIConfig; explicitPersonal: boolean; explicitHost: boolean }
	| {
			usingHostAI: false;
			host: HostAIConfig | null;
			explicitPersonal: boolean;
			explicitHost: boolean;
	  };
export type ChatGPTRouteTarget = { userId: string; accountId: string; sharedHost: boolean };
export type ResolveChatGPTRouteTargetOptions = {
	userId: string;
	accountId: string | null | undefined;
	routeState: AIRouteState;
	host?: HostAIConfig | null;
	usingHostAI?: boolean;
	trimAccountId?: boolean;
	onMissingAccountId?: 'throw' | 'null';
	onHostConnectionId?: 'reject-personal' | 'resolve-or-null' | 'allow';
};
export type ResolvedChatGPTTargetConnection = {
	accessToken: string;
	userId: string;
	accountId: string;
	codex: boolean;
	catalogFetcher: typeof fetch;
};

export function isHostAdmin(userId: string): boolean {
	const configured = process.env.FLAVORITHM_HOST_ADMIN_USER_ID?.trim();
	return Boolean(configured && configured === userId);
}
/** Sharing the host's paid credential with other users requires FLAVORITHM_HOST_AI_SHARED=true. */
export function isHostAIShared(): boolean {
	return process.env.FLAVORITHM_HOST_AI_SHARED?.trim() === 'true';
}
/** Host AI for a requesting user: the host admin always, everyone else only when sharing is opted in. */
export function getHostAIFor(userId: string): HostAIConfig | null {
	const host = getHostAI();
	if (!host) return null;
	return host.userId === userId || isHostAIShared() ? host : null;
}
export function getHostAI(): HostAIConfig | null {
	const row = db.prepare('SELECT user_id, account_id, model FROM host_ai WHERE id = 1').get() as
		{ user_id: string; account_id: string; model: string } | undefined;
	if (!row || !isHostAdmin(row.user_id)) return null;
	const account = getChatGPTAccount(row.user_id, row.account_id);
	if (
		!account?.credentialEnvelope ||
		account.clientId !== CODEX_CLIENT_ID ||
		!account.scopes.includes('codex.subscription') ||
		!canDecryptChatGPTCredentials(account)
	)
		return null;
	return { userId: row.user_id, accountId: row.account_id, model: row.model };
}
export function configureHostAI(userId: string, accountId?: string, model?: string) {
	if (!isHostAdmin(userId)) throw new ApiError(403, 'Host administrator required.');
	if (!accountId) {
		db.prepare('DELETE FROM host_ai WHERE id = 1').run();
		return;
	}
	const normalizedAccountId = accountId.trim();
	if (!normalizedAccountId || normalizedAccountId === HOST_CONNECTION_ID)
		throw new ApiError(400, 'Connect a Codex device-code account first.');
	const account = getChatGPTAccount(userId, normalizedAccountId);
	if (
		!account?.credentialEnvelope ||
		account.clientId !== CODEX_CLIENT_ID ||
		!account.scopes.includes('codex.subscription') ||
		!canDecryptChatGPTCredentials(account)
	)
		throw new ApiError(400, 'Connect a Codex device-code account first.');
	if (!model?.trim() || model.length > 200) throw new ApiError(400, 'Choose a host model first.');
	db.prepare(
		`INSERT INTO host_ai(id, user_id, account_id, model) VALUES (1, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, account_id=excluded.account_id, model=excluded.model`
	).run(userId, normalizedAccountId, model.trim());
}

export function createAIRouteState(
	initial?: Partial<Pick<AIRouteState, 'isChatGPTProvider'>>
): AIRouteState {
	return {
		usingHostAI: false,
		hostTarget: null,
		personalAccountId: '',
		isChatGPTProvider: initial?.isChatGPTProvider ?? false
	};
}

export function createAIUserQuotaConsumer(userId: string): () => void {
	let quotaConsumed = false;
	return () => {
		if (quotaConsumed) return;
		quotaConsumed = true;
		consumeRateLimit(`ai-user:${userId}`, AI_USER_HOURLY_LIMIT, AI_USER_WINDOW_MS);
	};
}

export function resolveHostAIPrecedence(
	userId: string,
	input: HostAIPrecedenceInput,
	routeState: AIRouteState,
	options?: ResolveHostAIPrecedenceOptions
): HostAIPrecedenceResult {
	const host = getHostAIFor(userId);
	const explicitPersonal = input.usePersonalAI === true;
	const explicitHost = input.usePersonalAI === false || input.connectionId === HOST_CONNECTION_ID;
	const hasPersonalApiKey =
		typeof input.provider === 'string' &&
		input.provider.length > 0 &&
		input.provider !== 'chatgpt' &&
		typeof input.apiKey === 'string' &&
		input.apiKey.trim().length > 0;
	const rawConnectionId = typeof input.connectionId === 'string' ? input.connectionId : '';
	const trimmedConnectionId = rawConnectionId.trim();
	const comparedConnectionId = options?.trimPersonalConnectionId
		? trimmedConnectionId
		: rawConnectionId;
	const hasPersonalChatGPT =
		input.provider === 'chatgpt' &&
		trimmedConnectionId.length > 0 &&
		comparedConnectionId !== HOST_CONNECTION_ID;
	const usePersonal =
		explicitPersonal || (!explicitHost && (hasPersonalApiKey || hasPersonalChatGPT));

	if (host && !usePersonal) {
		routeState.usingHostAI = true;
		routeState.hostTarget = { userId: host.userId, accountId: host.accountId };
		return { usingHostAI: true, host, explicitPersonal, explicitHost };
	}
	if (!host && explicitHost) throw new ApiError(400, HOST_NOT_ENABLED_MESSAGE);
	if (
		options?.rejectExplicitPersonalHostConnectionId &&
		explicitPersonal &&
		trimmedConnectionId === HOST_CONNECTION_ID
	) {
		throw new ApiError(400, host ? PERSONAL_CHATGPT_REQUIRED_MESSAGE : HOST_NOT_ENABLED_MESSAGE);
	}
	return { usingHostAI: false, host, explicitPersonal, explicitHost };
}

function assertChatGPTAccountExists(userId: string, accountId: string): void {
	if (!getChatGPTAccount(userId, accountId)) {
		throw new ChatGPTOAuthError(404, 'ChatGPT account was not found.', 'chatgpt_account_not_found');
	}
}

function finalizeHostTarget(
	routeState: AIRouteState,
	resolvedHost: HostAIConfig | null
): ChatGPTRouteTarget {
	routeState.isChatGPTProvider = true;
	routeState.usingHostAI = true;
	if (!resolvedHost) {
		throw new ChatGPTOAuthError(404, 'ChatGPT account was not found.', 'chatgpt_account_not_found');
	}
	routeState.hostTarget = { userId: resolvedHost.userId, accountId: resolvedHost.accountId };
	assertChatGPTAccountExists(resolvedHost.userId, resolvedHost.accountId);
	return { userId: resolvedHost.userId, accountId: resolvedHost.accountId, sharedHost: true };
}

export function resolveChatGPTRouteTarget(
	options: ResolveChatGPTRouteTargetOptions & {
		onMissingAccountId?: 'throw';
		onHostConnectionId?: 'reject-personal' | 'allow';
	}
): ChatGPTRouteTarget;
export function resolveChatGPTRouteTarget(
	options: ResolveChatGPTRouteTargetOptions
): ChatGPTRouteTarget | null;
export function resolveChatGPTRouteTarget(
	options: ResolveChatGPTRouteTargetOptions
): ChatGPTRouteTarget | null {
	const { routeState } = options;
	if (options.usingHostAI) {
		return finalizeHostTarget(routeState, options.host ?? getHostAIFor(options.userId));
	}

	const rawAccountId = options.accountId ?? '';
	const accountId = (options.trimAccountId ?? true) ? rawAccountId.trim() : rawAccountId;
	if (!accountId) {
		if ((options.onMissingAccountId ?? 'throw') === 'null') return null;
		throw new ApiError(400, 'Select a connected ChatGPT account.');
	}

	if (accountId === HOST_CONNECTION_ID) {
		const hostPolicy = options.onHostConnectionId ?? 'reject-personal';
		if (hostPolicy === 'reject-personal') {
			throw new ApiError(
				400,
				options.host ? PERSONAL_CHATGPT_REQUIRED_MESSAGE : HOST_NOT_ENABLED_MESSAGE
			);
		}
		if (hostPolicy === 'resolve-or-null') {
			const resolvedHost = options.host !== undefined ? options.host : getHostAIFor(options.userId);
			return resolvedHost ? finalizeHostTarget(routeState, resolvedHost) : null;
		}
	}

	routeState.isChatGPTProvider = true;
	routeState.personalAccountId = accountId;
	assertChatGPTAccountExists(options.userId, accountId);
	return { userId: options.userId, accountId, sharedHost: false };
}

export async function runWithChatGPTTarget<T>(
	target: ChatGPTRouteTarget,
	fetcher: typeof fetch,
	operation: (connection: ResolvedChatGPTTargetConnection, fetcher: typeof fetch) => Promise<T>
): Promise<T> {
	return withChatGPTConnection(
		target.userId,
		target.accountId,
		fetcher,
		(resolved) =>
			operation(
				{
					accessToken: resolved.accessToken,
					userId: target.userId,
					accountId: target.accountId,
					codex: resolved.codex,
					catalogFetcher: fetcher
				},
				resolved.fetcher
			),
		{ sharedHost: target.sharedHost }
	);
}

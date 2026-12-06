import { HOST_CONNECTION_ID } from '#lib/ai-connections.ts';
import { CODEX_CLIENT_ID } from './codex-device.ts';
import { ApiError, getDatabase } from '#lib/server/db.ts';
import { canDecryptChatGPTCredentials, getChatGPTAccount } from './oauth-storage.ts';

const db = getDatabase();
db.exec(`CREATE TABLE IF NOT EXISTS host_ai (
 id INTEGER PRIMARY KEY CHECK(id = 1), user_id TEXT NOT NULL,
 account_id TEXT NOT NULL, model TEXT NOT NULL
)`);
export { HOST_CONNECTION_ID };
export function isHostAdmin(userId: string): boolean {
	const configured = process.env.FLAVORITHM_HOST_ADMIN_USER_ID?.trim();
	return Boolean(configured && configured === userId);
}
/** Sharing the host's paid credential with other users requires FLAVORITHM_HOST_AI_SHARED=true. */
export function isHostAIShared(): boolean {
	return process.env.FLAVORITHM_HOST_AI_SHARED?.trim() === 'true';
}
/** Host AI for a requesting user: the host admin always, everyone else only when sharing is opted in. */
export function getHostAIFor(userId: string) {
	const host = getHostAI();
	if (!host) return null;
	return host.userId === userId || isHostAIShared() ? host : null;
}
export function getHostAI() {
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

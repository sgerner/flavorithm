import { buildButlerActions, type ButlerAction } from './butler-actions.ts';
import { canonicalEqual } from './offline-sync.ts';
import type { AppState, Recipe } from './types.ts';

export type ButlerTurn = { role: 'user' | 'assistant'; content: string };
export type ButlerChatAction = ButlerAction & { status: 'pending' | 'applied' | 'dismissed' };
export type ButlerChatMessage = ButlerTurn & {
	id: number;
	actions?: ButlerChatAction[];
	snapshot?: string;
	warning?: string;
};
export type ButlerChatResult = {
	reply: string;
	commands: unknown[];
	droppedCommands?: number;
};

export const BUTLER_TIMEOUT_MS = 90_000;
export const BUTLER_TIMEOUT_MESSAGE = 'Basil took too long to respond. Please try again.';
/**
 * Cap history at 20 turns (10 completed user -> assistant pairs). Every chat request
 * already supplies the current kitchen state and recipeDrafts in `context` alongside
 * `[User applied: ...]` annotations, so 10 exchanges preserve iterative refinement
 * continuity while keeping token cost and latency bounded well inside `/api/ai`'s
 * 40-message schema limit.
 */
export const BUTLER_HISTORY_LIMIT = 20;

export function formatButlerMessage(
	message: Pick<ButlerChatMessage, 'content' | 'actions'>
): string {
	const applied = message.actions
		?.filter((action) => action.status === 'applied')
		.map((action) => action.title);
	return applied?.length
		? `${message.content}\n\n[User applied: ${applied.join('; ')}]`
		: message.content;
}

/** Build chat history strictly from completed user -> assistant turn pairs. */
export function pairButlerHistory<T extends ButlerTurn>(
	turns: readonly T[],
	format?: (turn: T) => string,
	maxTurns = BUTLER_HISTORY_LIMIT
): ButlerTurn[] {
	const paired: ButlerTurn[] = [];
	for (let index = 0; index < turns.length - 1; index += 1) {
		const current = turns[index];
		const next = turns[index + 1];
		if (current?.role === 'user' && next?.role === 'assistant') {
			const userContent = format ? format(current) : current.content;
			const assistantContent = format ? format(next) : next.content;
			if (userContent.trim() && assistantContent.trim()) {
				paired.push(
					{ role: 'user', content: userContent },
					{ role: 'assistant', content: assistantContent }
				);
			}
			index += 1;
		}
	}
	return maxTurns > 0 ? paired.slice(-maxTurns) : paired;
}

export function butlerRequestError(error: unknown, signal?: AbortSignal): string {
	if (signal?.aborted) {
		const reason = signal.reason;
		if (reason instanceof Error && reason.name !== 'AbortError' && reason.message.trim()) {
			return reason.message;
		}
		if (typeof reason === 'string' && reason.trim()) {
			return reason;
		}
		return 'The request was interrupted. Please try again.';
	}
	if (error instanceof Error && error.message.trim()) {
		return error.message;
	}
	return 'Basil could not connect. Please try again.';
}

export function droppedCommandsWarning(droppedCommands?: number): string | undefined {
	if (!droppedCommands || droppedCommands <= 0) return undefined;
	return droppedCommands === 1
		? '1 invalid action was omitted from this reply.'
		: `${droppedCommands} invalid actions were omitted from this reply.`;
}

export function shouldRestoreDraft(currentDraft: string, pendingPrompt: string): boolean {
	const trimmed = currentDraft.trim();
	return trimmed.length === 0 || trimmed === pendingPrompt;
}

export function snapshotButlerKitchen(kitchen: AppState): string {
	return JSON.stringify(kitchen);
}

const MAX_PARSED_SNAPSHOTS = 8;
const parsedSnapshotCache = new Map<string, unknown>();

export function matchesButlerSnapshot(snapshot: string | undefined, kitchen: AppState): boolean {
	if (!snapshot) return false;
	try {
		let parsed: unknown;
		if (parsedSnapshotCache.has(snapshot)) {
			parsed = parsedSnapshotCache.get(snapshot);
			parsedSnapshotCache.delete(snapshot);
			parsedSnapshotCache.set(snapshot, parsed);
		} else {
			parsed = JSON.parse(snapshot);
			if (parsedSnapshotCache.size >= MAX_PARSED_SNAPSHOTS) {
				const oldest = parsedSnapshotCache.keys().next().value;
				if (oldest !== undefined) parsedSnapshotCache.delete(oldest);
			}
			parsedSnapshotCache.set(snapshot, parsed);
		}
		return canonicalEqual(parsed, kitchen);
	} catch {
		return false;
	}
}

export function restoreButlerRecipeDrafts(
	current: readonly Recipe[],
	removed: readonly Recipe[]
): Recipe[] {
	if (!removed.length) return [...current];
	const existingIds = new Set(current.map((recipe) => recipe.id));
	return [...current, ...removed.filter((recipe) => !existingIds.has(recipe.id))].slice(-10);
}

export function createButlerChat(options: {
	getKitchen: () => AppState;
	getOwner: () => string;
	isWorking: () => boolean;
	getDraft: () => string;
	setDraft: (value: string) => void;
	getMessages: () => ButlerChatMessage[];
	setMessages: (value: ButlerChatMessage[]) => void;
	getRecipeDrafts: () => Recipe[];
	setRecipeDrafts: (value: Recipe[]) => void;
	setBusy: (value: boolean) => void;
	setApplying?: (value: string) => void;
	setError: (value: string) => void;
	getFailedPrompt: () => string;
	setFailedPrompt: (value: string) => void;
	request: (
		prompt: string,
		history: ButlerTurn[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<ButlerChatResult | null>;
	apply?: (
		commands: unknown[],
		expectedSnapshot: string,
		onUndo?: () => void
	) => string | Promise<string>;
	beforeApply?: () => Promise<void> | void;
	onApplied?: () => void;
	timeoutMs?: number;
	onSpeak?: (duration: number) => void;
	onResetReaction?: () => void;
	onScroll?: () => void;
}) {
	let sequence = 0;
	let generation = 0;
	let alive = true;
	let controller: AbortController | undefined;
	let requestTimer: ReturnType<typeof setTimeout> | undefined;
	let pendingTurn: { id: number; prompt: string } | undefined;

	function cancelRequest() {
		pendingTurn = undefined;
		controller?.abort();
		clearTimeout(requestTimer);
		controller = undefined;
		generation += 1;
		options.setBusy(false);
		options.onResetReaction?.();
	}

	async function send(prompt = options.getDraft().trim()) {
		if (!prompt || options.isWorking() || !options.getOwner()) return;
		options.onResetReaction?.();
		const token = ++generation;
		const currentMessages = options.getMessages();
		const history = pairButlerHistory(currentMessages, formatButlerMessage, BUTLER_HISTORY_LIMIT);
		const turnId = ++sequence;
		pendingTurn = { id: turnId, prompt };
		options.setMessages([...currentMessages, { id: turnId, role: 'user', content: prompt }]);
		if (shouldRestoreDraft(options.getDraft(), prompt)) {
			options.setDraft('');
		}
		options.setError('');
		options.setFailedPrompt('');
		options.setBusy(true);
		const snapshot = snapshotButlerKitchen(options.getKitchen());
		const currentController = new AbortController();
		controller = currentController;
		requestTimer = setTimeout(
			() => currentController.abort(new Error(BUTLER_TIMEOUT_MESSAGE)),
			options.timeoutMs ?? BUTLER_TIMEOUT_MS
		);
		options.onScroll?.();
		try {
			const result = await options.request(
				prompt,
				history,
				currentController.signal,
				options.getRecipeDrafts()
			);
			currentController.signal.throwIfAborted();
			if (!alive || token !== generation) return;
			pendingTurn = undefined;
			if (!result) {
				options.setMessages(options.getMessages().filter((message) => message.id !== turnId));
				if (shouldRestoreDraft(options.getDraft(), prompt)) {
					options.setDraft(prompt);
				}
				return;
			}
			const messages = options.getMessages();
			for (const message of messages) {
				for (const action of message.actions ?? []) {
					if (action.status === 'pending') action.status = 'dismissed';
				}
			}
			const actions = buildButlerActions(result.commands, JSON.parse(snapshot)).map(
				(action): ButlerChatAction => ({ ...action, status: 'pending' })
			);
			const drafts = new Map(options.getRecipeDrafts().map((recipe) => [recipe.id, recipe]));
			for (const action of actions) {
				for (const command of action.commands) {
					if (command.type === 'recipe.upsert') drafts.set(command.recipe.id, command.recipe);
				}
			}
			options.setRecipeDrafts([...drafts.values()].slice(-10));
			options.onSpeak?.(Math.min(4500, Math.max(2400, result.reply.length * 28)));
			const warning = droppedCommandsWarning(result.droppedCommands);
			options.setMessages([
				...messages,
				{
					id: ++sequence,
					role: 'assistant',
					content: result.reply,
					actions,
					snapshot,
					...(warning ? { warning } : {})
				}
			]);
		} catch (error) {
			if (!alive || token !== generation) return;
			pendingTurn = undefined;
			options.setMessages(options.getMessages().filter((message) => message.id !== turnId));
			if (shouldRestoreDraft(options.getDraft(), prompt)) {
				options.setDraft(prompt);
			}
			options.setError(butlerRequestError(error, currentController.signal));
			options.setFailedPrompt(prompt);
		} finally {
			if (alive && token === generation) {
				clearTimeout(requestTimer);
				controller = undefined;
				options.setBusy(false);
				options.onScroll?.();
			}
		}
	}

	function stop() {
		const pending = pendingTurn;
		cancelRequest();
		if (pending) {
			options.setMessages(options.getMessages().filter((message) => message.id !== pending.id));
			if (shouldRestoreDraft(options.getDraft(), pending.prompt)) {
				options.setDraft(pending.prompt);
			}
		}
		options.setError('');
		options.setFailedPrompt('');
	}

	function retry() {
		const nextPrompt = options.getDraft().trim() || options.getFailedPrompt();
		return send(nextPrompt);
	}

	function clear() {
		cancelRequest();
		options.setMessages([]);
		options.setRecipeDrafts([]);
		options.setError('');
		options.setFailedPrompt('');
	}

	function destroy() {
		alive = false;
		cancelRequest();
	}

	async function applyAction(message: ButlerChatMessage, action: ButlerChatAction) {
		if (!options.apply || options.isWorking() || action.status !== 'pending' || !message.snapshot) {
			return;
		}
		const token = generation;
		const activeOwner = options.getOwner();
		options.setApplying?.(`${message.id}:${action.id}`);
		options.setError('');
		await options.beforeApply?.();
		if (!alive || token !== generation || activeOwner !== options.getOwner()) return;
		try {
			if (!matchesButlerSnapshot(message.snapshot, options.getKitchen())) {
				throw new Error('Your kitchen changed. Ask Basil for an updated proposal.');
			}
			const previousSnapshot = message.snapshot;
			const savedIds = action.commands.flatMap((command) =>
				command.type === 'recipe.upsert' ? [command.recipe.id] : []
			);
			const removedDrafts = options
				.getRecipeDrafts()
				.filter((recipe) => savedIds.includes(recipe.id));
			let undoReady = false;
			let pendingUndo = false;
			const undoApplied = () => {
				if (!undoReady) {
					pendingUndo = true;
					return;
				}
				if (!alive || options.getOwner() !== activeOwner) return;
				const currentMessages = options.getMessages();
				const targetMessage = currentMessages.find((entry) => entry.id === message.id);
				const targetAction = targetMessage?.actions?.find((entry) => entry.id === action.id);
				if (!targetMessage || !targetAction) return;
				const superseded = currentMessages.some(
					(entry) => entry.id > targetMessage.id && entry.role === 'assistant'
				);
				const nextStatus = superseded ? 'dismissed' : 'pending';
				targetAction.status = nextStatus;
				targetMessage.snapshot = previousSnapshot;
				action.status = nextStatus;
				message.snapshot = previousSnapshot;
				options.setMessages([...currentMessages]);
				options.setRecipeDrafts(
					restoreButlerRecipeDrafts(options.getRecipeDrafts(), removedDrafts)
				);
				options.onResetReaction?.();
			};
			const snapshot = await options.apply(action.commands, previousSnapshot, undoApplied);
			if (!alive || token !== generation || activeOwner !== options.getOwner()) return;
			message.snapshot = snapshot;
			options.setRecipeDrafts(
				options.getRecipeDrafts().filter((recipe) => !savedIds.includes(recipe.id))
			);
			action.status = 'applied';
			undoReady = true;
			if (pendingUndo) {
				undoApplied();
			} else {
				options.onApplied?.();
			}
		} catch (error) {
			if (alive && token === generation && activeOwner === options.getOwner()) {
				options.setError(
					error instanceof Error ? error.message : 'The changes could not be applied.'
				);
			}
		} finally {
			if (alive && token === generation && activeOwner === options.getOwner()) {
				options.setApplying?.('');
			}
		}
	}

	return {
		get generation() {
			return generation;
		},
		get alive() {
			return alive;
		},
		get pendingPrompt() {
			return pendingTurn?.prompt ?? '';
		},
		cancelRequest,
		send,
		applyAction,
		stop,
		retry,
		clear,
		destroy
	};
}

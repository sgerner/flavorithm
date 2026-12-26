<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { onDestroy, tick, untrack } from 'svelte';
	import {
		Send,
		Check,
		RotateCcw,
		LoaderCircle,
		Square,
		Plus,
		Trash,
		Pencil,
		ArrowRight,
		LogOut,
		Download,
		Pause
	} from '@lucide/svelte';
	import { BASIL_CHAT_LABEL } from '#lib/action-labels.ts';
	import DialogCloseButton from '#lib/components/DialogCloseButton.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import BasilAvatar from './BasilAvatar.svelte';
	import ChatMarkdown from './ChatMarkdown.svelte';
	import StatusRegion from './StatusRegion.svelte';
	import { transitionButlerOwner } from '#lib/ai-continuation.ts';
	import {
		createButlerChat,
		matchesButlerSnapshot,
		type ButlerChatAction as Action,
		type ButlerChatMessage as Message,
		type ButlerChatResult,
		type ButlerTurn as Turn
	} from '#lib/butler-chat.ts';
	import { busyAction, focusHandoff, focusTrap } from '#lib/focus.ts';
	import type { AppState, Recipe } from '#lib/types.ts';

	let {
		kitchen,
		owner,
		request,
		apply,
		activeRecipe = null,
		activeRecipeServings,
		activeRecipeCompletedSteps = [],
		activeMealSummary,
		onreturn,
		onclearcontext,
		onopenrecipe,
		onclose,
		userName = '',
		syncing = false,
		pendingSync = false,
		open = $bindable(false)
	}: {
		kitchen: AppState;
		owner: string;
		userName?: string;
		syncing?: boolean;
		pendingSync?: boolean;
		open?: boolean;
		activeRecipe?: Recipe | null;
		activeRecipeServings?: number;
		activeRecipeCompletedSteps?: number[];
		activeMealSummary?: string;
		onreturn?: () => void;
		onclearcontext?: () => void;
		onopenrecipe?: (recipeId: string) => void;
		onclose?: () => void;
		request: (
			prompt: string,
			history: Turn[],
			signal?: AbortSignal,
			recipeDrafts?: Recipe[]
		) => Promise<ButlerChatResult | null>;
		apply: (
			commands: unknown[],
			expectedSnapshot: string,
			onUndo?: () => void
		) => string | Promise<string>;
	} = $props();
	let recipeDrafts = $state<Recipe[]>([]);
	let viewportStyle = $state('');
	$effect(() => {
		if (!open) return;
		const viewport = window.visualViewport;
		if (!viewport) return;
		const update = () => {
			viewportStyle = `--chat-viewport-height: ${viewport.height}px; --chat-viewport-bottom: ${Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)}px`;
		};
		update();
		viewport.addEventListener('resize', update);
		viewport.addEventListener('scroll', update);
		window.addEventListener('resize', update);
		return () => {
			viewport.removeEventListener('resize', update);
			viewport.removeEventListener('scroll', update);
			window.removeEventListener('resize', update);
		};
	});
	let draft = $state('');
	let messages = $state<Message[]>([]);
	let busy = $state(false);
	let applying = $state('');
	let error = $state('');
	let failedPrompt = $state('');
	let input = $state<HTMLTextAreaElement>();
	let transcript = $state<HTMLDivElement>();
	let launcher = $state<HTMLButtonElement>();
	let currentOwner = untrack(() => owner);
	const PAUSE_MOTION_STORAGE_KEY = 'flavorithm-butler-pause-motion';
	function readPausedMotion(): boolean {
		if (typeof localStorage === 'undefined') return false;
		try {
			const stored = localStorage.getItem(PAUSE_MOTION_STORAGE_KEY);
			return stored === 'true' || stored === '1';
		} catch {
			return false;
		}
	}
	let paused = $state(readPausedMotion());
	let reaction = $state<'idle' | 'speaking' | 'pleased'>('idle');
	let reactionTimer: ReturnType<typeof setTimeout> | undefined;
	const working = $derived(busy || !!applying);
	const mood = $derived(working ? 'thinking' : error ? 'concerned' : reaction);
	const actionLabels = $derived.by(() => {
		const counts = new Map<string, number>();
		const labels = new Map<string, { card: string; details: string; openRecipe: string }>();
		for (const message of messages) {
			for (const action of message.actions ?? []) {
				const base = action.title || 'Proposed action';
				const next = (counts.get(base) ?? 0) + 1;
				counts.set(base, next);
				const card = next === 1 ? base : `${base} (${next})`;
				labels.set(`${message.id}:${action.id}`, {
					card,
					details: next === 1 ? `${base} details` : `${base} details (${next})`,
					openRecipe: `Open recipe: ${card}`
				});
			}
		}
		return labels;
	});
	const activeContextSummary = $derived.by(() => {
		if (!activeRecipe) return '';
		const mealPart = activeMealSummary?.trim() ?? '';
		const rawServings = activeRecipeServings ?? activeRecipe.servings;
		const servings = Number.isFinite(rawServings) && rawServings >= 1 ? Math.round(rawServings) : 1;
		const servingsText = `${servings} ${servings === 1 ? 'serving' : 'servings'}`;
		const parts = [mealPart, servingsText].filter(Boolean);
		const totalSteps = activeRecipe.steps.length;
		if (totalSteps > 0) {
			const completedCount = new Set(
				activeRecipeCompletedSteps.filter(
					(step) => Number.isInteger(step) && step >= 0 && step < totalSteps
				)
			).size;
			parts.push(`${completedCount} of ${totalSteps} ${totalSteps === 1 ? 'step' : 'steps'} done`);
		}
		return parts.join(' · ');
	});
	function appliedUpsertRecipeId(action: Action): string | undefined {
		const deletedIds = new Set<string>();
		for (let i = action.commands.length - 1; i >= 0; i -= 1) {
			const command = action.commands[i];
			if (command.type === 'recipe.delete') {
				deletedIds.add(command.id);
			} else if (command.type === 'recipe.upsert' && !deletedIds.has(command.recipe.id)) {
				return command.recipe.id;
			}
		}
		return undefined;
	}
	const address = $derived(
		userName.trim() ? `Master ${userName.trim().slice(0, 80)}` : 'master of the house'
	);
	const status = $derived(
		working ? 'Attending to it…' : error ? 'A minor complication.' : 'Your kitchen, in hand.'
	);
	function react(value: 'speaking' | 'pleased', duration: number) {
		clearTimeout(reactionTimer);
		if (paused) {
			reaction = 'idle';
			return;
		}
		reaction = value;
		reactionTimer = setTimeout(() => {
			reaction = 'idle';
		}, duration);
	}
	function resetReaction() {
		clearTimeout(reactionTimer);
		reaction = 'idle';
	}
	function togglePause() {
		paused = !paused;
		if (paused) resetReaction();
		try {
			localStorage.setItem(PAUSE_MOTION_STORAGE_KEY, String(paused));
		} catch {}
	}
	const starters = [
		{ label: 'Plan my week', prompt: 'Plan dinners for the week using my pantry.' },
		{ label: 'Create a recipe', prompt: 'Help me build a recipe from scratch.' },
		{ label: 'Review my recipes', prompt: 'Review my recipes. Be honest.' }
	];
	const chat = createButlerChat({
		getKitchen: () => kitchen,
		getOwner: () => owner,
		isWorking: () => working,
		getDraft: () => draft,
		setDraft: (value) => {
			draft = value;
		},
		getMessages: () => messages,
		setMessages: (value) => {
			messages = value;
		},
		getRecipeDrafts: () => recipeDrafts,
		setRecipeDrafts: (value) => {
			recipeDrafts = value;
		},
		setBusy: (value) => {
			busy = value;
		},
		setApplying: (value) => {
			applying = value;
		},
		setError: (value) => {
			error = value;
		},
		getFailedPrompt: () => failedPrompt,
		setFailedPrompt: (value) => {
			failedPrompt = value;
		},
		request: (prompt, history, signal, drafts) => request(prompt, history, signal, drafts),
		apply: (commands, expectedSnapshot, onUndo) => apply(commands, expectedSnapshot, onUndo),
		beforeApply: () => tick(),
		onApplied: () => react('pleased', 2200),
		timeoutMs: 100_000,
		onSpeak: (duration) => react('speaking', duration),
		onResetReaction: resetReaction,
		onScroll: () => void scroll()
	});
	$effect(() => {
		if (owner !== currentOwner) {
			const previousOwner = currentOwner;
			currentOwner = owner;
			const inFlightPrompt = chat.pendingPrompt;
			chat.cancelRequest();
			const next = transitionButlerOwner(previousOwner, owner, {
				messages,
				recipeDrafts,
				draft: draft.trim() ? draft : inFlightPrompt,
				error,
				failedPrompt,
				applying
			});
			messages = next.messages;
			recipeDrafts = next.recipeDrafts;
			draft = next.draft;
			error = next.error;
			failedPrompt = next.failedPrompt;
			applying = next.applying;
			open = false;
		}
	});
	onDestroy(() => {
		chat.destroy();
	});
	async function scroll() {
		await tick();
		transcript?.scrollTo({
			top: transcript.scrollHeight,
			behavior:
				paused || window.matchMedia('(prefers-reduced-motion: reduce)').matches
					? 'instant'
					: 'smooth'
		});
	}
	$effect(() => {
		if (!open) return;
		untrack(() => {
			void tick().then(() => {
				if (chat.alive && open && !input?.disabled) input?.focus();
			});
		});
	});
	function focusLauncherIfInteractive() {
		if (launcher?.isConnected && !launcher.closest?.('[inert], [hidden]')) {
			launcher.focus({ preventScroll: true });
		}
	}
	export async function close(options?: { restoreRecipe?: boolean }) {
		resetReaction();
		open = false;
		if (options?.restoreRecipe !== false) {
			onclose?.();
		}
		await tick();
		focusLauncherIfInteractive();
	}
	export async function reopen(fallbackPrompt = '') {
		await tick();
		if (fallbackPrompt && !draft.trim()) draft = fallbackPrompt;
		open = true;
		await tick();
		if (chat.alive && open && !input?.disabled) input?.focus();
	}
	async function toggle() {
		if (open) {
			await close();
			return;
		}
		open = true;
		await tick();
		input?.focus();
	}
	function clear() {
		if (working || messages.length === 0) return;
		chat.clear();
		input?.focus();
	}
	function send(prompt = draft.trim()) {
		return chat.send(prompt);
	}
	async function stop() {
		chat.stop();
		await tick();
		input?.focus();
	}
	function applyAction(message: Message, action: Action) {
		return chat.applyAction(message, action);
	}
</script>

<button
	type="button"
	class={['butler-launcher', { waiting: busy || syncing, 'motion-paused': paused }]}
	bind:this={launcher}
	onclick={toggle}
	aria-expanded={open}
	aria-controls={open ? 'butler-panel' : undefined}
	aria-label={BASIL_CHAT_LABEL}
	title={BASIL_CHAT_LABEL}
>
	<BasilAvatar {mood} size={32} active={false} /><span>Basil</span>
	{#if busy || syncing}<LoaderCircle
			size={13}
			class="spin launcher-spinner"
			aria-hidden="true"
		/>{/if}
</button>

{#if open}
	<div
		class={['butler-panel', { 'motion-paused': paused }]}
		style={viewportStyle}
		id="butler-panel"
		{@attach fromAction(focusTrap, () => ({ returnFocus: () => launcher }))}
		role="dialog"
		aria-modal="true"
		tabindex="-1"
		aria-label="Chat with Basil"
		onkeydown={(event) => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				event.stopPropagation();
				event.preventDefault();
				void close();
			}
		}}
	>
		<header>
			<BasilAvatar {mood} size={46} active={open && !paused} />
			<div class="butler-heading">
				<h2>Basil</h2>
				<p>{status}</p>
			</div>
			<ToggleButton
				class="icon-button"
				pressed={paused}
				label="Pause animations"
				title="Pause animations"
				onclick={togglePause}
			>
				<Pause size={17} aria-hidden="true" />
			</ToggleButton>
			<button
				type="button"
				class="icon-button"
				onclick={clear}
				disabled={messages.length === 0}
				{@attach fromAction(busyAction, () => working)}
				aria-label="Clear conversation"
				title="Clear conversation"
			>
				<RotateCcw size={17} aria-hidden="true" />
			</button>
			<DialogCloseButton size={20} onclick={() => void close()} />
		</header>
		{#if busy || syncing}<div class="request-progress" aria-hidden="true"></div>{/if}
		{#if activeRecipe}
			<div class="butler-context-bar" role="region" aria-label="Pinned recipe">
				<div class="butler-context-copy">
					<span class="butler-context-label">Recipe:</span>
					<strong>{activeRecipe.title}</strong>
					{#if activeContextSummary}<span class="butler-context-meta">
							{activeContextSummary}
						</span>{/if}
				</div>
				<div class="butler-context-actions">
					<button
						type="button"
						class="butler-context-return"
						onclick={() => {
							if (onreturn) onreturn();
							else void close();
						}}
					>
						Return to recipe
					</button>
					<button
						type="button"
						class="butler-context-clear"
						{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
						onclick={() => onclearcontext?.()}
					>
						Clear context
					</button>
				</div>
			</div>
		{/if}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable transcript needs keyboard focus.) -->
		<div
			class="butler-transcript"
			bind:this={transcript}
			tabindex="0"
			role="log"
			aria-label="Conversation"
			aria-live="polite"
			aria-relevant="additions text"
			aria-busy={working}
		>
			{#if messages.length === 0}
				<div class="butler-introduction">
					<p>At your service, {address}. Shall we impose some order upon dinner?</p>
				</div>
				<div class="butler-starters">
					{#each starters as starter}<button
							onclick={() => send(starter.prompt)}
							disabled={!owner}
							{@attach fromAction(busyAction, () => working)}
							{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
						>
							{starter.label}<ArrowRight size={14} />
						</button>{/each}
				</div>
			{/if}
			{#each messages as message (message.id)}
				<article class={['butler-message', { 'user-message': message.role === 'user' }]}>
					<span class="speaker">{message.role === 'user' ? 'You' : 'Basil'}</span>
					{#if message.role === 'assistant'}<ChatMarkdown content={message.content} />{:else}<p
							class="user-content"
						>
							{message.content}
						</p>{/if}
					{#if message.actions?.length}
						<div class="butler-actions">
							{#each message.actions as action (action.id)}{const labels = $derived(
									actionLabels.get(`${message.id}:${action.id}`)
								)}
								<section
									class={[
										'action-card',
										{
											'action-applied': action.status === 'applied',
											'action-dismissed': action.status === 'dismissed'
										}
									]}
									aria-label={labels?.card ?? action.title}
								>
									<div class="action-info">
										<strong>{action.title}</strong>
										<p>{action.summary}</p>
									</div>
									<details>
										<summary>Details</summary>
										<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable command preview needs keyboard focus.) -->
										<div
											class="action-details"
											tabindex="0"
											role="region"
											aria-label={labels?.details ?? `${action.title} details`}
										>
											{#each action.details as detail}<pre>{detail}</pre>{/each}
										</div>
									</details>
									{#if action.status === 'pending'}
										<div class="action-controls">
											<button
												class={[
													'butler-primary action-button',
													{ destructive: action.destructive }
												]}
												onclick={() => applyAction(message, action)}
												disabled={!matchesButlerSnapshot(message.snapshot, kitchen)}
												{@attach fromAction(busyAction, () => working)}
												{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
											>
												{#if applying === `${message.id}:${action.id}`}<LoaderCircle
														size={15}
														class="spin"
													/>{:else if action.label === 'Sign out' || action.label === 'Leave household'}<LogOut
														size={14}
													/>{:else if action.destructive}<Trash
														size={14}
													/>{:else if action.label.startsWith('Export')}<Download
														size={14}
													/>{:else if action.label.startsWith('Add')}<Plus
														size={14}
													/>{:else if action.label.startsWith('Save') || action.label.startsWith('Update')}<Pencil
														size={14}
													/>{:else}<Check size={14} />{/if}{action.label}
											</button>
											<button
												class="dismiss-action"
												onclick={() => {
													if (working) return;
													action.status = 'dismissed';
													const ids = action.commands.flatMap((command) =>
														command.type === 'recipe.upsert' ? [command.recipe.id] : []
													);
													recipeDrafts = recipeDrafts.filter((recipe) => !ids.includes(recipe.id));
												}}
												{@attach fromAction(busyAction, () => working)}
												{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
												aria-label={`Dismiss ${action.title}`}
											>
												Dismiss
											</button>
										</div>
									{:else}{const upsertedRecipeId = $derived(
											action.status === 'applied' ? appliedUpsertRecipeId(action) : undefined
										)}
										<div class="action-applied-footer">
											<span class="action-result">
												{#if action.status === 'applied'}<Check
														size={13}
													/>Applied{:else}Dismissed{/if}
											</span>{#if upsertedRecipeId}<button
													type="button"
													class="open-applied-recipe"
													aria-label={labels?.openRecipe ?? 'Open recipe'}
													onclick={() => {
														void close({ restoreRecipe: false });
														if (onopenrecipe) onopenrecipe(upsertedRecipeId);
														else onclearcontext?.();
													}}
												>
													Open recipe
												</button>{/if}
										</div>{/if}
								</section>
							{/each}
							{#if message.actions.some((action) => action.status === 'pending') && !matchesButlerSnapshot(message.snapshot, kitchen)}<p
									class="stale-proposal"
								>
									Kitchen changed. Ask Basil to update these actions.
								</p>{/if}
						</div>
					{/if}
					{#if message.warning}<p class="butler-warning" role="status">{message.warning}</p>{/if}
				</article>
			{/each}
		</div>
		<div class={['butler-working', { 'sr-only': !busy }]} role="status" aria-live="polite">
			{#if busy}<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>
					Basil is considering…
				</span>{/if}
		</div>
		{#if error}<div class="butler-error" role="alert">
				<p>{error}</p>
				{#if failedPrompt}<button
						onclick={() => chat.retry()}
						{@attach fromAction(busyAction, () => working)}
						{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
					>
						Try again
					</button>{/if}
			</div>{/if}
		<form
			onsubmit={(event) => {
				event.preventDefault();
				if (!working) void send();
			}}
		>
			<label class="sr-only" for="butler-message">Message Basil</label>
			<textarea
				id="butler-message"
				bind:this={input}
				bind:value={draft}
				placeholder="Your instructions…"
				rows="2"
				maxlength="2000"
				disabled={!owner}
				onkeydown={(event) => {
					if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
						event.preventDefault();
						if (!working) void send();
					}
				}}></textarea>
			{#if busy}<button
					class="butler-primary butler-send"
					type="button"
					onclick={stop}
					{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
					aria-label="Stop reply"
					title="Stop reply"
				>
					<Square size={16} />
				</button>
			{:else}<button
					class="butler-primary butler-send"
					type="submit"
					disabled={!draft.trim() || !owner}
					{@attach fromAction(busyAction, () => working)}
					{@attach fromAction(focusHandoff, () => ({ target: '#butler-message' }))}
					aria-label="Send message"
				>
					<Send size={18} />
				</button>{/if}
		</form>
		<div class="sync-line" role="status">
			{#if syncing}<LoaderCircle size={12} class="spin" />Saving changes…{:else if pendingSync}Changes
				awaiting sync{/if}
		</div>
		<StatusRegion modal />
	</div>
{/if}

<style>
	.butler-launcher {
		position: fixed;
		top: 17px;
		right: 43px;
		bottom: auto;
		z-index: 35;
		min-width: 44px;
		min-height: 44px;
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 5px 11px 5px 5px;
		border: 1px solid var(--control-border);
		border-radius: 40px;
		color: var(--surface);
		background: var(--ink);
		box-shadow: 0 4px 20px #0002;
		font-size: 12px;
		font-weight: 650;
	}
	.butler-launcher:focus-visible {
		outline: 2px solid var(--focus-outer);
		outline-offset: 2px;
		box-shadow:
			0 0 0 2px var(--focus-inner),
			0 4px 20px #0002;
	}
	.butler-panel {
		animation: butler-arrival 180ms ease-out;
		position: fixed;
		top: 86px;
		right: 43px;
		bottom: auto;
		z-index: 46;
		width: min(440px, calc(100vw - 86px));
		height: min(
			690px,
			calc(var(--chat-viewport-height, 100dvh) - 98px - env(safe-area-inset-bottom))
		);
		display: flex;
		flex-direction: column;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--line);
		border-radius: 18px;
		box-shadow: 0 18px 70px #0003;
		overflow-x: hidden;
		overflow-y: auto;
	}
	header {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 10px 12px;
		border-bottom: 1px solid var(--line);
		flex-shrink: 0;
	}
	.butler-heading {
		flex: 1;
		min-width: 0;
	}
	h2 {
		margin: 0;
		font:
			24px Georgia,
			serif;
	}
	header p {
		margin: 3px 0 0;
		color: var(--muted);
		font-size: 11px;
	}
	header :global(.icon-button) {
		padding: 10px;
		border-radius: 8px;
	}
	header
		:global(
			.icon-button:hover:not(:disabled):not([aria-disabled='true']):not([aria-pressed='true'])
		) {
		background: var(--wash);
	}
	header :global(.icon-button[aria-pressed='true']) {
		background: var(--ink);
		color: var(--surface);
	}
	.request-progress {
		height: 2px;
		flex-shrink: 0;
		background: linear-gradient(90deg, transparent, var(--green), transparent);
		background-size: 50% 100%;
		background-repeat: no-repeat;
		animation: progress 1.6s ease-in-out infinite;
	}
	.butler-context-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px 10px;
		padding: 8px 12px;
		background: var(--wash);
		border-bottom: 1px solid var(--line);
		flex-shrink: 0;
		font-size: 12px;
	}
	.butler-context-copy {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 5px;
		min-width: 0;
		flex: 1 1 180px;
		overflow-wrap: anywhere;
	}
	.butler-context-label {
		color: var(--muted);
	}
	.butler-context-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.butler-context-return,
	.butler-context-clear {
		min-height: 36px;
		padding: 6px 10px;
		border-radius: 8px;
		font-size: 12px;
		white-space: nowrap;
	}
	.butler-context-meta {
		font-size: 11px;
		color: var(--muted);
	}
	.butler-context-return {
		border: 1px solid var(--control-border);
		background: var(--surface);
		color: var(--ink);
		font-weight: 600;
	}
	.butler-context-return:hover {
		background: var(--paper);
	}
	.butler-context-clear {
		color: var(--muted);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.butler-context-clear:hover {
		color: var(--ink);
	}
	.butler-transcript {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 16px;
		overscroll-behavior: contain;
	}
	.butler-transcript:focus-visible {
		outline: 2px solid var(--focus-outer);
		outline-offset: -4px;
		box-shadow:
			inset 0 0 0 2px var(--focus-inner),
			inset 0 0 0 6px var(--focus-inner);
	}
	.butler-introduction p {
		font:
			18px/1.5 Georgia,
			serif;
		margin: 8px 0 16px;
	}
	.butler-starters {
		display: grid;
		gap: 7px;
		margin-bottom: 16px;
	}
	.butler-starters button {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
		min-height: 44px;
		padding: 10px 12px;
		border: 1px solid var(--control-border);
		text-align: left;
		border-radius: 10px;
		font-size: 12px;
	}
	.butler-starters button:hover {
		background: var(--wash);
	}
	.butler-message {
		padding: 12px 0;
		border-top: 1px solid var(--line);
		overflow-wrap: anywhere;
	}
	.butler-message.user-message {
		background: var(--wash);
		padding: 10px 12px;
		border: 0;
		border-radius: 12px;
		margin: 10px 0;
	}
	.speaker {
		font-size: 10px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 1px;
		color: var(--muted);
	}
	.user-content {
		margin: 7px 0 0;
		white-space: pre-wrap;
		font-size: 13px;
		line-height: 1.6;
	}
	.butler-actions {
		display: grid;
		gap: 8px;
		margin-top: 12px;
	}
	.action-card {
		padding: 12px;
		border: 1px solid var(--line);
		border-radius: 12px;
		font-size: 12px;
		background: var(--wash);
	}
	.action-info strong {
		font-size: 13px;
		line-height: 1.4;
	}
	.action-info p {
		margin: 5px 0 0;
		font-size: 11px;
		line-height: 1.45;
		color: var(--muted);
	}
	summary {
		display: inline-flex;
		align-items: center;
		min-height: 24px;
		min-width: 24px;
		margin-top: 8px;
		padding: 4px 0;
		font-size: 11px;
		color: var(--muted);
		cursor: pointer;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.action-details {
		max-height: 240px;
		overflow: auto;
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-family: inherit;
		font-size: 11px;
		line-height: 1.5;
		padding: 8px 0;
		margin: 0;
		border-bottom: 1px solid var(--line);
	}
	.action-controls {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin-top: 10px;
		align-items: center;
	}
	.action-button {
		min-height: 40px;
		padding: 9px 12px;
		font-size: 12px;
	}
	.dismiss-action {
		min-height: 40px;
		padding: 8px 0;
		font-size: 11px;
		color: var(--muted);
	}
	.butler-primary {
		display: inline-flex;
		justify-content: center;
		align-items: center;
		gap: 6px;
		background: var(--ink);
		color: var(--surface);
		border-radius: 8px;
		font-weight: 600;
	}
	.destructive {
		background: var(--danger-fill);
		color: var(--on-danger-fill);
	}
	.action-applied-footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		margin-top: 10px;
	}
	.action-result {
		display: inline-flex;
		gap: 5px;
		align-items: center;
		font-size: 11px;
		color: var(--muted);
	}
	.open-applied-recipe {
		min-height: 36px;
		padding: 6px 10px;
		border: 1px solid var(--control-border);
		border-radius: 8px;
		background: var(--surface);
		color: var(--ink);
		font-size: 11px;
		font-weight: 600;
		white-space: nowrap;
	}
	.open-applied-recipe:hover {
		background: var(--paper);
	}
	.action-dismissed {
		background: transparent;
	}
	.stale-proposal {
		font-size: 11px;
		color: var(--muted);
		margin: 2px 0 0;
	}
	.butler-warning {
		font-size: 11px;
		color: var(--muted);
		margin: 8px 0 0;
	}
	.butler-working {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 40px;
		margin: 0 14px;
		flex-shrink: 0;
		font-size: 12px;
		color: var(--muted);
	}
	.typing-dots {
		display: flex;
		gap: 4px;
		align-items: center;
		height: 16px;
	}
	.typing-dots i {
		display: block;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--green);
		animation: dot 1.2s ease-in-out infinite;
	}
	.typing-dots i:nth-child(2) {
		animation-delay: 0.15s;
	}
	.typing-dots i:nth-child(3) {
		animation-delay: 0.3s;
	}
	.butler-panel :global(.spin),
	.butler-launcher :global(.spin) {
		animation: spin 1s linear infinite;
	}
	.butler-error {
		margin: 0 12px 8px;
		padding: 10px;
		flex-shrink: 0;
		border: 1px solid var(--line);
		border-radius: 8px;
		font-size: 12px;
	}
	.butler-error p {
		margin: 0;
	}
	.butler-error button {
		min-height: 32px;
		text-decoration: underline;
		margin-top: 4px;
	}
	form {
		margin: 0 12px;
		flex-shrink: 0;
		display: flex;
		gap: 8px;
		border: 1px solid var(--control-border);
		border-radius: 12px;
		padding: 8px;
		align-items: flex-end;
	}
	textarea {
		flex: 1;
		min-width: 0;
		resize: none;
		max-height: 120px;
		border: 0;
		background: transparent;
		color: var(--ink);
		font-size: 14px;
		padding: 5px;
	}
	textarea:focus,
	textarea:focus-visible {
		outline: none;
		box-shadow: none;
	}
	form:focus-within {
		outline: 2px solid var(--focus-outer);
		outline-offset: 2px;
		box-shadow: 0 0 0 2px var(--focus-inner);
	}
	@media (forced-colors: active) {
		.butler-launcher:focus-visible,
		form:focus-within {
			outline: 2px solid Highlight;
			outline-offset: 2px;
			box-shadow: none;
		}
		header :global(.icon-button[aria-pressed='true']) {
			background: Highlight;
			color: HighlightText;
			border: 1px solid Highlight;
			forced-color-adjust: none;
		}
		.butler-transcript:focus-visible {
			outline: 2px solid Highlight;
			outline-offset: -2px;
			box-shadow: none;
		}
		form textarea:focus,
		form textarea:focus-visible {
			outline: none;
			box-shadow: none;
		}
	}
	.butler-send {
		width: 40px;
		height: 40px;
		flex: none;
	}
	.sync-line {
		min-height: 23px;
		flex-shrink: 0;
		padding: 4px 12px 7px;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		font-size: 10px;
		color: var(--muted);
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	@keyframes butler-arrival {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@keyframes dot {
		0%,
		80%,
		100% {
			transform: translateY(0);
			opacity: 0.4;
		}
		40% {
			transform: translateY(-4px);
			opacity: 1;
		}
	}
	@keyframes progress {
		from {
			background-position: -100% 0;
		}
		to {
			background-position: 200% 0;
		}
	}
	@media (max-width: 1200px) {
		.butler-launcher {
			right: 28px;
		}
		.butler-panel {
			right: 28px;
			width: min(440px, calc(100vw - 56px));
		}
	}
	@media (max-width: 900px) {
		.butler-launcher {
			top: 10px;
			right: 28px;
		}
		.butler-panel {
			top: 73px;
			height: min(
				690px,
				calc(var(--chat-viewport-height, 100dvh) - 85px - env(safe-area-inset-bottom))
			);
		}
	}
	@media (max-width: 650px) {
		.butler-launcher {
			top: 9px;
			right: max(8px, env(safe-area-inset-right));
			gap: 4px;
			padding: 5px 8px 5px 5px;
		}
		.butler-launcher :global(.basil-avatar) {
			max-width: 28px;
			max-height: 28px;
		}
		.butler-panel {
			top: auto;
			left: 0;
			right: 0;
			bottom: calc(var(--chat-viewport-bottom, 0px) + env(safe-area-inset-bottom));
			width: 100%;
			max-width: 100%;
			height: calc(
				var(--chat-viewport-height, 100dvh) - max(8px, env(safe-area-inset-top)) -
					env(safe-area-inset-bottom)
			);
			border-radius: 16px 16px 0 0;
			overflow-y: auto;
		}
	}
	@media (max-width: 640px) {
		.butler-transcript {
			padding: 12px;
		}
		.butler-context-return,
		.butler-context-clear {
			min-width: 44px;
			min-height: 44px;
		}
		.open-applied-recipe {
			min-width: 44px;
			min-height: 44px;
		}
		textarea {
			font-size: 16px;
		}
	}
	@media (pointer: coarse) {
		.butler-launcher {
			min-width: 44px;
			min-height: 44px;
		}
		textarea {
			font-size: 16px;
		}
		.butler-send {
			width: 44px;
			height: 44px;
			min-width: 44px;
			min-height: 44px;
		}
		.butler-context-return,
		.butler-context-clear {
			min-width: 44px;
			min-height: 44px;
		}
		.open-applied-recipe {
			min-width: 44px;
			min-height: 44px;
		}
	}
	@media (max-height: 500px) and (orientation: landscape) {
		.butler-launcher {
			top: 5px;
			right: max(16px, env(safe-area-inset-right));
		}
		.butler-panel {
			top: 60px;
			right: max(16px, env(safe-area-inset-right));
			height: calc(var(--chat-viewport-height, 100dvh) - 68px - env(safe-area-inset-bottom));
		}
	}
	@media (max-height: 420px) {
		.butler-panel {
			top: 8px;
			bottom: calc(var(--chat-viewport-bottom, 0px) + 8px + env(safe-area-inset-bottom));
			height: calc(var(--chat-viewport-height, 100dvh) - 16px - env(safe-area-inset-bottom));
			overflow-y: auto;
		}
		header {
			padding: 4px 10px;
			gap: 8px;
		}
		header :global(.basil-avatar) {
			max-width: 28px;
			max-height: 28px;
		}
		h2 {
			font-size: 16px;
			line-height: 1.15;
		}
		header p {
			margin: 1px 0 0;
			font-size: 10px;
			line-height: 1.2;
		}
		header :global(.icon-button) {
			min-width: 32px;
			min-height: 32px;
			padding: 6px;
		}
		.butler-context-bar {
			padding: 4px 10px;
			gap: 4px 8px;
		}
		.butler-context-return,
		.butler-context-clear {
			min-height: 32px;
			padding: 4px 8px;
		}
		.open-applied-recipe {
			min-height: 32px;
			padding: 4px 8px;
		}
		.butler-transcript {
			min-height: 64px;
			padding: 8px 12px;
		}
		.butler-working {
			min-height: 28px;
		}
		.butler-error {
			margin: 0 12px 6px;
			padding: 8px 10px;
		}
		form {
			margin-bottom: 6px;
			padding: 4px 6px;
		}
		textarea {
			max-height: 40px;
			padding: 4px;
		}
		.sync-line:empty {
			min-height: 0;
			padding: 0;
		}
	}
	.butler-panel.motion-paused,
	.motion-paused .request-progress,
	.motion-paused .typing-dots i,
	.butler-panel.motion-paused :global(.spin),
	.butler-launcher.motion-paused :global(.spin) {
		animation: none;
	}
	.motion-paused .request-progress {
		background: var(--green);
	}
	.motion-paused .typing-dots i {
		opacity: 0.75;
	}
	@media (prefers-reduced-motion: reduce) {
		.butler-panel,
		.request-progress,
		.typing-dots i,
		.butler-panel :global(.spin),
		.butler-launcher :global(.spin) {
			animation: none;
		}
		.request-progress {
			background: var(--green);
		}
		.typing-dots i {
			opacity: 0.75;
		}
	}
</style>

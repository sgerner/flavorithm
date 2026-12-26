<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { RefreshCw, Settings } from '@lucide/svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import { revealMotion } from '#lib/motion.ts';
	import { trackStickyTopClearance, type StickyTopClearanceOptions } from '#lib/status.ts';
	import type { VoiceState } from '#lib/voice-capture.ts';
	import type { VoiceBannerElements } from '#lib/voice-controller.ts';

	let {
		busy,
		starting,
		state: voiceState,
		retained,
		error,
		retryDisabled = false,
		onstop,
		oncancel,
		onretry,
		onsettings,
		onsignin,
		showSignin = false,
		ondiscard,
		registerElements
	}: {
		busy: boolean;
		starting: boolean;
		state: VoiceState;
		retained: boolean;
		error: string;
		retryDisabled?: boolean;
		onstop: () => void;
		oncancel: () => void;
		onretry: () => void;
		onsettings: () => void;
		onsignin?: () => void;
		showSignin?: boolean;
		ondiscard: () => void;
		registerElements?: (elements: VoiceBannerElements) => void;
	} = $props();

	let sessionEl = $state<HTMLDivElement>();
	let stopButton = $state<HTMLButtonElement>();
	let cancelButton = $state<HTMLButtonElement>();
	let retryButton = $state<HTMLButtonElement>();

	const voiceClearanceOptions: StickyTopClearanceOptions = (node, doc) => {
		const modalDialog =
			typeof node.closest === 'function'
				? (node.closest('[data-modal-dialog]') as HTMLElement | null)
				: null;
		if (modalDialog) {
			return { target: modalDialog, property: '--modal-top-clearance' };
		}
		return { target: doc?.documentElement, property: '--page-voice-clearance' };
	};

	$effect(() => {
		registerElements?.({
			sessionEl: sessionEl ?? null,
			stopButton: stopButton ?? null,
			cancelButton: cancelButton ?? null,
			retryButton: retryButton ?? null
		});
		return () => {
			registerElements?.({
				sessionEl: null,
				stopButton: null,
				cancelButton: null,
				retryButton: null
			});
		};
	});
</script>

{#if busy}
	<div
		class="voice-session"
		bind:this={sessionEl}
		{@attach fromAction(trackStickyTopClearance, () => voiceClearanceOptions)}
		in:revealMotion
	>
		<p role="status" aria-live="polite">
			{starting
				? 'Opening microphone…'
				: voiceState === 'recording'
					? 'Listening… up to 2 minutes'
					: 'Transcribing…'}
		</p>
		<div class="dialog-actions">
			{#if voiceState === 'recording'}
				<button
					bind:this={stopButton}
					type="button"
					class="primary"
					{@attach fromAction(focusHandoff, () => ({
						within: '.voice-session',
						target: 'button',
						fallback: '.dialog-close, #kitchen-content'
					}))}
					onclick={onstop}
				>
					Stop recording
				</button>
			{/if}
			<button
				bind:this={cancelButton}
				type="button"
				class="secondary"
				{@attach fromAction(focusHandoff, () => ({ fallback: '.dialog-close, #kitchen-content' }))}
				onclick={oncancel}
			>
				Cancel voice
			</button>
		</div>
	</div>
{:else if retained || error}
	<div
		class="voice-session voice-recovery"
		bind:this={sessionEl}
		{@attach fromAction(trackStickyTopClearance, () => voiceClearanceOptions)}
		in:revealMotion
	>
		{#if error}<p class="voice-error-copy" role="alert">{error}</p>{:else}<p
				class="voice-error-copy"
				role="alert"
			>
				Voice transcription failed. Your recording is ready to retry.
			</p>{/if}
		{#if retained}<p class="voice-recovery-note">
				Your recording is kept in this tab so you can retry without speaking again.
			</p>{:else}<p class="voice-recovery-note">
				Try recording again or check Voice input in Settings.
			</p>{/if}
		<div class="dialog-actions voice-recovery-actions">
			<button
				bind:this={retryButton}
				class="primary"
				type="button"
				{@attach fromAction(busyAction, () => busy || retryDisabled)}
				{@attach fromAction(focusHandoff, () => ({
					target: '.voice-session button',
					fallback: '.dialog-close, #kitchen-content'
				}))}
				onclick={() => {
					if (!busy && !retryDisabled) onretry();
				}}
			>
				<RefreshCw size={16} />{retained ? 'Retry transcription' : 'Try again'}
			</button>
			<button class="secondary" type="button" onclick={onsettings}>
				<Settings size={16} /> Open Settings
			</button>
			{#if showSignin && onsignin}<button class="secondary" type="button" onclick={onsignin}>
					Sign in
				</button>{/if}
			<button
				class="text-button"
				type="button"
				{@attach fromAction(focusHandoff, () => ({ fallback: '.dialog-close, #kitchen-content' }))}
				onclick={ondiscard}
			>
				Discard recording
			</button>
		</div>
	</div>
{/if}

<style>
	.voice-session {
		position: sticky;
		top: var(--topbar-height, 0px);
		z-index: 5;
		background: var(--surface);
		padding: 16px;
		margin-bottom: 16px;
		border-bottom: 2px solid var(--accent);
	}
	:global([data-modal-dialog]) .voice-session {
		top: 0;
	}
	.voice-session.voice-recovery {
		border-bottom-color: var(--danger-ink);
	}
	.voice-session p {
		font-size: 16px;
		margin: 0 0 10px;
	}
	.voice-session .voice-error-copy {
		color: var(--danger-ink);
		font-weight: 500;
	}
	.voice-session .voice-recovery-note {
		font-size: 14px;
		color: var(--muted);
		margin-bottom: 12px;
	}
	.voice-session .dialog-actions {
		flex-wrap: wrap;
		margin-top: 12px;
	}
	.voice-session .voice-recovery-actions .primary:last-child {
		margin-left: 0;
	}
</style>

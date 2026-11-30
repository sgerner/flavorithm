<script lang="ts">
	import { RefreshCw } from '@lucide/svelte';
	import { focusHandoff, type FocusTarget } from '#lib/focus.ts';
	import { revealMotion } from '#lib/motion.ts';

	interface Props {
		oncancel: () => void;
		handoffTarget?: FocusTarget;
		handoffFallback?: FocusTarget;
	}

	let { oncancel, handoffTarget, handoffFallback = '#kitchen-content' }: Props = $props();
</script>

<div class="scan-status" role="status" aria-live="polite" in:revealMotion>
	<span><RefreshCw size={17} class="scan-spin" />Scanning photo for ingredients…</span>
	<button
		class="secondary"
		type="button"
		use:focusHandoff={{ target: handoffTarget, fallback: handoffFallback }}
		onclick={oncancel}>Cancel</button
	>
</div>

<style>
	.scan-status {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 12px 14px;
		margin: 14px 0 16px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-left: 3px solid var(--green);
		font-size: 14px;
	}
	.scan-status > span {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
		font-weight: 500;
	}
	.scan-status button {
		min-width: 46px;
		min-height: 46px;
		padding: 10px 16px;
		background: var(--surface);
	}
	.scan-status :global(.scan-spin) {
		animation: gentle-turn 1.4s linear infinite;
	}
	@media (prefers-reduced-motion: reduce) {
		.scan-status :global(.scan-spin) {
			animation: none;
		}
	}
</style>

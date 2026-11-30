<script lang="ts">
	import type { Snippet } from 'svelte';
	import { CLOSE_DIALOG_LABEL } from '#lib/action-labels.ts';
	import DialogCloseButton from '#lib/components/DialogCloseButton.svelte';
	import { focusTrap, type FocusTrapOptions } from '#lib/focus.ts';
	import { backdropMotion, dialogMotion } from '#lib/motion.ts';

	let {
		onclose,
		onescape,
		label,
		labelledBy,
		closeLabel = CLOSE_DIALOG_LABEL,
		dialogClass = 'flavor-dialog',
		closeClass = 'icon-button dialog-close',
		closeIconSize = 21,
		viewKey,
		returnFocus,
		fallbackFocus,
		header,
		children
	}: {
		onclose: () => void;
		onescape?: (event: KeyboardEvent) => void;
		label?: string;
		labelledBy?: string;
		closeLabel?: string;
		dialogClass?: string;
		closeClass?: string;
		closeIconSize?: number;
		viewKey?: string;
		returnFocus?: FocusTrapOptions['returnFocus'];
		fallbackFocus?: FocusTrapOptions['fallbackFocus'];
		header?: Snippet;
		children: Snippet;
	} = $props();

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && !event.defaultPrevented) {
			event.stopPropagation();
			if (onescape) {
				onescape(event);
				return;
			}
			event.preventDefault();
			onclose();
		}
	}
</script>

<div class="modal-backdrop" transition:backdropMotion|global>
	<div
		class={dialogClass}
		use:focusTrap={{ key: viewKey, returnFocus, fallbackFocus }}
		role="dialog"
		aria-modal="true"
		aria-labelledby={labelledBy}
		aria-label={labelledBy ? undefined : label}
		tabindex="-1"
		transition:dialogMotion|global
		onkeydown={handleKeydown}
	>
		{@render header?.()}
		<DialogCloseButton
			class={closeClass}
			size={closeIconSize}
			label={closeLabel}
			onclick={onclose}
		/>
		{#key viewKey}
			{@render children()}
		{/key}
	</div>
</div>

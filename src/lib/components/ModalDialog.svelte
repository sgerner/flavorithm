<script lang="ts">
	import { fromAction } from 'svelte/attachments';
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
		initialScrollTop,
		onscroll,
		dialogElement = $bindable<HTMLElement | null>(null),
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
		initialScrollTop?: number;
		onscroll?: (scrollTop: number) => void;
		dialogElement?: HTMLElement | null;
		header?: Snippet;
		children: Snippet;
	} = $props();

	function dialogScrollLifecycle(node: HTMLElement, targetScrollTop: number | undefined) {
		dialogElement = node;
		let rafId: number | null = null;
		const restoreScroll = (value: number | undefined) => {
			if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return;
			const target = Math.max(0, Math.round(value));
			node.scrollTop = target;
			if (typeof requestAnimationFrame === 'function') {
				if (rafId !== null) cancelAnimationFrame(rafId);
				rafId = requestAnimationFrame(() => {
					rafId = null;
					if (node.isConnected && Math.abs(node.scrollTop - target) > 1) {
						node.scrollTop = target;
					}
				});
			}
		};
		restoreScroll(targetScrollTop);
		const handleScroll = () => {
			onscroll?.(node.scrollTop);
		};
		node.addEventListener('scroll', handleScroll, { passive: true });
		return {
			update(nextScrollTop: number | undefined) {
				if (nextScrollTop !== targetScrollTop) {
					targetScrollTop = nextScrollTop;
					restoreScroll(nextScrollTop);
				}
			},
			destroy() {
				if (rafId !== null && typeof cancelAnimationFrame === 'function') {
					cancelAnimationFrame(rafId);
				}
				node.removeEventListener('scroll', handleScroll);
				if (dialogElement === node) dialogElement = null;
			}
		};
	}

	type ModalLifecycleHost = HTMLElement & {
		__modalClosing?: boolean;
		__modalClosingListeners?: Set<(closing: boolean) => void>;
	};

	function dialogOutroLifecycle(node: HTMLElement) {
		const host = node as ModalLifecycleHost;
		const setClosing = (closing: boolean) => {
			if (Boolean(host.__modalClosing) === closing) return;
			host.__modalClosing = closing;
			if (closing) node.setAttribute('data-modal-closing', '');
			else node.removeAttribute('data-modal-closing');
			if (host.__modalClosingListeners) {
				for (const listener of host.__modalClosingListeners) listener(closing);
			}
		};
		const onOutroStart = (event: Event) => {
			if (event.target === node) setClosing(true);
		};
		const onIntroStart = (event: Event) => {
			if (event.target === node) setClosing(false);
		};
		setClosing(Boolean(node.inert));
		node.addEventListener('outrostart', onOutroStart);
		node.addEventListener('introstart', onIntroStart);
		let inertObserver: MutationObserver | null = null;
		if (typeof MutationObserver !== 'undefined') {
			inertObserver = new MutationObserver(() => {
				setClosing(Boolean(node.inert));
			});
			inertObserver.observe(node, { attributes: true, attributeFilter: ['inert'] });
		}
		return {
			destroy() {
				setClosing(true);
				inertObserver?.disconnect();
				node.removeEventListener('outrostart', onOutroStart);
				node.removeEventListener('introstart', onIntroStart);
			}
		};
	}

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

<div
	class="modal-backdrop"
	{@attach fromAction(dialogOutroLifecycle)}
	transition:backdropMotion|global
>
	<div
		class={dialogClass}
		data-modal-dialog
		{@attach fromAction(dialogOutroLifecycle)}
		{@attach fromAction(dialogScrollLifecycle, () => initialScrollTop)}
		{@attach fromAction(focusTrap, () => ({ key: viewKey, returnFocus, fallbackFocus }))}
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

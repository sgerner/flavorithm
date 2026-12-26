<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { onDestroy, tick, untrack } from 'svelte';
	import { X } from '@lucide/svelte';
	import { focusHandoff } from '#lib/focus.ts';
	import { revealMotion } from '#lib/motion.ts';
	import {
		statusStore,
		dismissToast,
		isToastVisibleForOwner,
		runToastUndo,
		setToastFocused,
		setToastHovered,
		trackToastClearance,
		type ToastItem
	} from '#lib/status.ts';

	let {
		modal = false,
		open = true,
		muted = false,
		owner
	}: {
		modal?: boolean;
		open?: boolean;
		muted?: boolean;
		owner?: string;
	} = $props();

	type ModalLifecycleHost = HTMLElement & {
		__modalClosing?: boolean;
		__modalClosingListeners?: Set<(closing: boolean) => void>;
	};

	const isModal = untrack(() => modal);
	const scopeId = $props.id();
	let modalHost: ModalLifecycleHost | null = null;
	let outroClosing = $state(false);
	let unregisterModal: (() => void) | undefined =
		typeof window !== 'undefined' && isModal && untrack(() => open)
			? statusStore.registerModal(scopeId)
			: undefined;

	function isModalHostClosing(host: ModalLifecycleHost | null = modalHost): boolean {
		if (!host) return false;
		return Boolean(host.__modalClosing || host.inert || host.hasAttribute?.('data-modal-closing'));
	}

	function releaseModalScope() {
		if (unregisterModal) {
			const cleanup = unregisterModal;
			unregisterModal = undefined;
			cleanup();
		}
	}

	function syncModalClosing(closing: boolean) {
		outroClosing = closing;
		if (closing) {
			releaseModalScope();
		} else if (
			typeof window !== 'undefined' &&
			isModal &&
			open &&
			!statusStore.state.modalScopes.includes(scopeId)
		) {
			unregisterModal = statusStore.registerModal(scopeId);
		}
	}

	function observeModalHost(node: HTMLElement) {
		if (!isModal) return;
		const host = (node.closest?.('[data-modal-dialog]') ??
			node.closest?.('.modal-backdrop')) as ModalLifecycleHost | null;
		if (!host) return;
		modalHost = host;
		const onClosingChange = (closing: boolean) => {
			syncModalClosing(closing);
		};
		const onOutroStart = (event: Event) => {
			if (event.target === host) syncModalClosing(true);
		};
		const onIntroStart = (event: Event) => {
			if (event.target === host) syncModalClosing(false);
		};
		(host.__modalClosingListeners ??= new Set()).add(onClosingChange);
		host.addEventListener?.('outrostart', onOutroStart);
		host.addEventListener?.('introstart', onIntroStart);
		let fallbackInertObserver: MutationObserver | null = null;
		if (!host.hasAttribute?.('data-modal-dialog') && typeof MutationObserver !== 'undefined') {
			fallbackInertObserver = new MutationObserver(() => {
				syncModalClosing(isModalHostClosing(host));
			});
			fallbackInertObserver.observe(host, { attributes: true, attributeFilter: ['inert'] });
		}
		if (isModalHostClosing(host)) {
			syncModalClosing(true);
		}
		return {
			destroy() {
				fallbackInertObserver?.disconnect();
				host.__modalClosingListeners?.delete(onClosingChange);
				host.removeEventListener?.('outrostart', onOutroStart);
				host.removeEventListener?.('introstart', onIntroStart);
				if (modalHost === host) modalHost = null;
			}
		};
	}

	function resolveActivationBaseline(snap = statusStore.state): number {
		return snap.freshInCurrentTurn || snap.announcedVersion < snap.version
			? Math.max(0, snap.version - 1)
			: snap.version;
	}

	onDestroy(() => {
		releaseModalScope();
	});

	let isActive = $derived(
		!muted &&
			open &&
			!outroClosing &&
			(modal ? $statusStore.activeScope === scopeId : $statusStore.activeScope === 'root')
	);

	let baselineVersion = $state(untrack(() => resolveActivationBaseline()));
	let containerReady = $state(untrack(() => !isModal));
	let wasActive = untrack(
		() =>
			!muted && open && !outroClosing && (isModal ? true : statusStore.state.activeScope === 'root')
	);

	if (typeof window !== 'undefined' && isModal) {
		void tick().then(() => {
			containerReady = true;
		});
	}

	$effect.pre(() => {
		if (typeof window !== 'undefined' && isModal) {
			if (!outroClosing && isModalHostClosing()) {
				syncModalClosing(true);
			} else if ((!open || outroClosing) && unregisterModal) {
				releaseModalScope();
			} else if (open && !outroClosing && !$statusStore.modalScopes.includes(scopeId)) {
				unregisterModal = statusStore.registerModal(scopeId);
			}
		}
		if ($statusStore.version < baselineVersion) {
			baselineVersion = $statusStore.version;
		}
		const activeNow = isActive;
		if (activeNow && !wasActive) {
			baselineVersion = resolveActivationBaseline(statusStore.state);
		}
		wasActive = activeNow;
	});

	let shouldAnnounce = $derived(
		isActive && containerReady && $statusStore.version > baselineVersion
	);

	$effect(() => {
		const currentVersion = $statusStore.version;
		if (shouldAnnounce && (!isModal || !isModalHostClosing())) {
			statusStore.markAnnounced(currentVersion);
		}
	});

	let slot0 = $derived(shouldAnnounce ? $statusStore.buffers[0] : '');
	let slot1 = $derived(shouldAnnounce ? $statusStore.buffers[1] : '');
	const fallbackToast: ToastItem = {
		id: -1,
		message: '',
		owner: '',
		undo: null,
		actionLabel: 'Undo'
	};
	let effectiveOwner = $derived(owner ?? $statusStore.owner);
	let activeToast = $derived(
		isActive && isToastVisibleForOwner($statusStore.toast, effectiveOwner)
			? $statusStore.toast
			: null
	);
	let visibleToast = $derived(activeToast ?? $statusStore.toast ?? fallbackToast);

	function trackToastNode(node: HTMLElement, toastId: number) {
		const onEnter = () => setToastHovered(true);
		const onLeave = () => setToastHovered(false);
		const onKeydown = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				event.preventDefault();
				dismissToast(true);
			}
		};
		node.addEventListener('pointerenter', onEnter);
		node.addEventListener('pointerleave', onLeave);
		node.addEventListener('keydown', onKeydown);
		const unsubscribe = statusStore.subscribe((snap) => {
			const activeForScope = isModal ? snap.activeScope === scopeId : snap.activeScope === 'root';
			if (!activeForScope || !snap.toast || snap.toast.id !== toastId) {
				node.remove();
			}
		});
		return {
			destroy() {
				unsubscribe();
				node.removeEventListener('pointerenter', onEnter);
				node.removeEventListener('pointerleave', onLeave);
				node.removeEventListener('keydown', onKeydown);
			}
		};
	}
</script>

<div
	{@attach fromAction(observeModalHost)}
	class="visually-hidden"
	role="status"
	aria-live="polite"
	aria-atomic="true"
	data-status-slot="0"
>
	{slot0}
</div>
<div
	class="visually-hidden"
	role="status"
	aria-live="polite"
	aria-atomic="true"
	data-status-slot="1"
>
	{slot1}
</div>

{#if activeToast}
	{#key visibleToast.id}
		<div
			class={['toast', { 'modal-toast': modal }]}
			{@attach fromAction(trackToastNode, () => visibleToast.id)}
			{@attach fromAction(trackToastClearance, () => visibleToast.message)}
			in:revealMotion={{ y: 25, duration: 250 }}
			onfocusin={() => setToastFocused(true)}
			onfocusout={(event) => {
				const next = event.relatedTarget as Node | null;
				if (!next || !event.currentTarget.contains(next)) setToastFocused(false);
			}}
		>
			<span aria-hidden="true">✳</span>{visibleToast.message}{#if visibleToast.undo}
				<button
					type="button"
					class="toast-undo"
					{@attach fromAction(focusHandoff, () => ({
						fallback: modal ? '.dialog-close' : '#kitchen-content'
					}))}
					onclick={() => runToastUndo(effectiveOwner)}
				>
					{visibleToast.actionLabel || 'Undo'}
				</button>
			{/if}
			<button
				type="button"
				{@attach fromAction(focusHandoff, () => ({
					fallback: modal ? '.dialog-close' : '#kitchen-content'
				}))}
				onclick={() => dismissToast()}
				aria-label="Dismiss notification"
			>
				<X size={16} aria-hidden="true" />
			</button>
		</div>
	{/key}
{/if}

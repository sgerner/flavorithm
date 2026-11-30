<script lang="ts">
	import { Menu, Moon, Sun, Users } from '@lucide/svelte';
	import { ACTION_LABELS, accountControlCopy } from '#lib/action-labels.ts';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import type { User } from '#lib/types.ts';

	interface Props {
		pageName: string;
		mobileNav?: boolean;
		menuButton?: HTMLButtonElement | null;
		dark?: boolean;
		user?: User | null;
		managedAuth?: boolean;
		onOpenHousehold?: () => void;
		onOpenSettings?: () => void;
		onOpenAuth?: () => void;
	}

	let {
		pageName,
		mobileNav = $bindable(false),
		menuButton = $bindable<HTMLButtonElement | null>(null),
		dark = $bindable(false),
		user = null,
		managedAuth = false,
		onOpenHousehold = () => {},
		onOpenSettings = () => {},
		onOpenAuth = () => {}
	}: Props = $props();

	let accountCopy = $derived(accountControlCopy(user, managedAuth));
</script>

<header class="topbar">
	<button
		type="button"
		class="icon-button mobile-menu"
		bind:this={menuButton}
		aria-expanded={mobileNav}
		aria-controls="kitchen-sidebar"
		onclick={() => (mobileNav = !mobileNav)}
		aria-label="Toggle navigation"><Menu size={22} aria-hidden="true" /></button
	>
	<div class="breadcrumb">
		<b>{pageName}</b>
	</div>
	<div class="topbar-actions">
		<ToggleButton
			class="icon-button"
			label="Dark color mode"
			pressed={dark}
			onclick={() => (dark = !dark)}
			>{#if dark}<Sun size={18} aria-hidden="true" />{:else}<Moon
					size={18}
					aria-hidden="true"
				/>{/if}</ToggleButton
		><button
			type="button"
			class="icon-button"
			aria-label={ACTION_LABELS.myHousehold}
			onclick={onOpenHousehold}><Users size={18} aria-hidden="true" /></button
		><button
			type="button"
			class="top-avatar"
			onclick={() => (user ? onOpenSettings() : onOpenAuth())}
			><span>{accountCopy.initial}</span><span class="visually-hidden"
				>{` ${accountCopy.title} ${accountCopy.subtitle}`}</span
			></button
		>
	</div>
</header>

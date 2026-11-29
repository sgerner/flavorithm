<script lang="ts">
	import { Menu, Moon, Sun } from '@lucide/svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import type { User } from '#lib/types.ts';

	interface Props {
		pageName: string;
		mobileNav?: boolean;
		menuButton?: HTMLButtonElement | null;
		dark?: boolean;
		user?: User | null;
		onOpenHousehold?: () => void;
		onOpenAuth?: () => void;
	}

	let {
		pageName,
		mobileNav = $bindable(false),
		menuButton = $bindable<HTMLButtonElement | null>(null),
		dark = $bindable(false),
		user = null,
		onOpenHousehold = () => {},
		onOpenAuth = () => {}
	}: Props = $props();
</script>

<header class="topbar">
	<button
		type="button"
		class="icon-button mobile-menu"
		bind:this={menuButton}
		aria-expanded={mobileNav}
		aria-controls="kitchen-sidebar"
		onclick={() => (mobileNav = !mobileNav)}
		aria-label="Toggle navigation"><Menu size={22} /></button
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
			class="top-avatar"
			aria-label={user ? 'Open household and account' : 'Sign in or create an account'}
			onclick={() => (user ? onOpenHousehold() : onOpenAuth())}
			><span aria-hidden="true">{user?.name.slice(0, 1) || 'Y'}</span></button
		>
	</div>
</header>

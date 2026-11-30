<script lang="ts">
	import type { Component } from 'svelte';
	import { ArrowUpRight, Moon, Plus, Settings, Sun, Users } from '@lucide/svelte';
	import { ACTION_LABELS, accountControlCopy } from '#lib/action-labels.ts';
	import MobileDrawer from '#lib/components/MobileDrawer.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { countRemainingShoppingItems } from '#lib/kitchen-workflows.ts';
	import type { ShoppingItem, User } from '#lib/types.ts';

	type NavItem = {
		id: string;
		name: string;
		icon: Component<{ size?: number; strokeWidth?: number }>;
	};

	interface Props {
		nav: readonly NavItem[];
		page: string;
		mobileNav?: boolean;
		mobileViewport?: boolean;
		mobileDrawerOpen?: boolean;
		mobileMenuButton?: HTMLElement | null;
		dark?: boolean;
		shopping?: readonly ShoppingItem[];
		user?: User | null;
		managedAuth?: boolean;
		onNavigate?: (id: string) => void;
		onOpenHousehold?: () => void;
		onOpenSettings?: () => void;
		onOpenAuth?: () => void;
	}

	let {
		nav,
		page,
		mobileNav = $bindable(false),
		mobileViewport = false,
		mobileDrawerOpen = false,
		mobileMenuButton = null,
		dark = $bindable(false),
		shopping = [],
		user = null,
		managedAuth = false,
		onNavigate = () => {},
		onOpenHousehold = () => {},
		onOpenSettings = () => {},
		onOpenAuth = () => {}
	}: Props = $props();

	let remainingShoppingCount = $derived(countRemainingShoppingItems(shopping));
	let accountCopy = $derived(accountControlCopy(user, managedAuth));
</script>

<MobileDrawer
	open={mobileNav}
	modal={mobileDrawerOpen}
	hidden={mobileViewport && !mobileNav}
	trigger={mobileMenuButton}
	onclose={() => (mobileNav = false)}
>
	<a class="brand" href="/" aria-label="Flavorithm home"
		><img src="/favicon.svg" alt="" /><span>flavorithm<span class="brand-dot">✳</span></span></a
	>
	<nav>
		{#each nav as item}<button
				class:current={page === item.id}
				aria-current={page === item.id ? 'page' : undefined}
				onclick={() => onNavigate(item.id)}
				><item.icon size={19} strokeWidth={1.65} /><span>{item.name}</span
				>{#if item.id === 'shopping' && remainingShoppingCount}<small
						>{remainingShoppingCount}</small
					>{/if}</button
			>{/each}
	</nav>
	<div class="bottom-nav">
		<button type="button" onclick={onOpenHousehold}
			><Users size={18} aria-hidden="true" />
			{ACTION_LABELS.myHousehold}
			<Plus size={15} aria-hidden="true" /></button
		><button type="button" onclick={onOpenSettings}
			><Settings size={18} aria-hidden="true" /> Settings & themes</button
		><ToggleButton
			pressed={dark}
			onclick={() => {
				dark = !dark;
			}}
			>{#if dark}<Sun size={18} aria-hidden="true" />{:else}<Moon
					size={18}
					aria-hidden="true"
				/>{/if}Dark mode<span class="mode-toggle" class:on={dark} aria-hidden="true"
			></span></ToggleButton
		>
	</div>
	<button
		type="button"
		class="profile-button"
		onclick={() => (user ? onOpenSettings() : onOpenAuth())}
		><span class="profile-avatar">{accountCopy.initial}</span><span class="visually-hidden"
			>{' '}</span
		><span
			><b>{accountCopy.title}</b><span class="visually-hidden">{' '}</span><small
				>{accountCopy.subtitle}</small
			></span
		><ArrowUpRight size={16} aria-hidden="true" /></button
	>
</MobileDrawer>

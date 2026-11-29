<script lang="ts">
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { expiryStatus } from '#lib/kitchen-workflows.ts';
	import type { Ingredient } from '#lib/types.ts';

	interface Props {
		pantry: readonly Ingredient[];
		pantryFilter?: string;
	}

	let { pantry, pantryFilter = $bindable('all') }: Props = $props();

	let options = $derived([
		{ id: 'all', label: 'All ingredients', count: pantry.length },
		{
			id: 'soon',
			label: 'Expiring soon',
			count: pantry.filter((item) => item.quantity > 0 && expiryStatus(item.expires) === 'soon')
				.length
		},
		{
			id: 'expired',
			label: 'Expired',
			count: pantry.filter((item) => expiryStatus(item.expires) === 'expired').length
		}
	]);
</script>

{#each options as option}<ToggleButton
		class={{ active: pantryFilter === option.id }}
		pressed={pantryFilter === option.id}
		onclick={() => (pantryFilter = option.id)}
		><span>{option.label}</span><span class="visually-hidden">{', '}</span><span
			class="expiry-count"
			>{option.count}<span class="visually-hidden"
				>{` ${option.count === 1 ? 'item' : 'items'}`}</span
			></span
		></ToggleButton
	>{/each}

<style>
	.expiry-count {
		min-width: 22px;
		padding: 2px 5px;
		background: color-mix(in srgb, currentColor 12%, transparent);
		text-align: center;
	}
</style>

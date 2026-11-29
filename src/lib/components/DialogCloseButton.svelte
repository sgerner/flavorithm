<script lang="ts">
	import { X } from '@lucide/svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { CLOSE_DIALOG_LABEL } from '#lib/action-labels.ts';

	type Props = Omit<HTMLButtonAttributes, 'aria-label' | 'children'> & {
		size?: number;
	};

	let { size = 20, type = 'button', class: className, ...rest }: Props = $props();
</script>

<button {...rest} {type} class={['icon-button', className]} aria-label={CLOSE_DIALOG_LABEL}>
	<X {size} aria-hidden="true" />
</button>

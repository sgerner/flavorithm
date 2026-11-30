<script lang="ts">
	import { X } from '@lucide/svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { CLOSE_DIALOG_LABEL } from '#lib/action-labels.ts';

	type Props = Omit<HTMLButtonAttributes, 'aria-label' | 'children'> & {
		size?: number;
		label?: string;
	};

	let {
		size = 20,
		label = CLOSE_DIALOG_LABEL,
		type = 'button',
		class: className,
		...rest
	}: Props = $props();

	const hasIconButtonClass = $derived(
		typeof className === 'string' && className.split(/\s+/).includes('icon-button')
	);
</script>

<button
	{...rest}
	{type}
	class={[!hasIconButtonClass && 'icon-button', className]}
	aria-label={label}
>
	<X {size} aria-hidden="true" />
</button>

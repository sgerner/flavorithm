<script lang="ts">
	import { scanIngredientsLabel } from '#lib/action-labels.ts';
	import { SCAN_PHOTO_ACCEPT } from '#lib/ai-continuation.ts';

	interface Props {
		inputEl?: HTMLInputElement | undefined;
		scanBusy?: boolean;
		inert?: boolean;
		disabled?: boolean;
		onchange?: (event: Event) => void;
	}

	let {
		inputEl = $bindable<HTMLInputElement | undefined>(undefined),
		scanBusy = false,
		inert = false,
		disabled = false,
		onchange
	}: Props = $props();
</script>

<input
	class="visually-hidden"
	tabindex="-1"
	{inert}
	type="file"
	accept={SCAN_PHOTO_ACCEPT}
	aria-label={scanIngredientsLabel(scanBusy)}
	bind:this={inputEl}
	{onchange}
	{disabled}
/>

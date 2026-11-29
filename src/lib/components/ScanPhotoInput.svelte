<script lang="ts">
	import { SCAN_PHOTO_ACCEPT } from '#lib/ai-continuation.ts';

	interface Props {
		inputEl?: HTMLInputElement | undefined;
		inert?: boolean;
		disabled?: boolean;
		onchange?: (event: Event) => void;
	}

	let {
		inputEl = $bindable<HTMLInputElement | undefined>(undefined),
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
	aria-label="Scan pantry ingredients from a photo"
	bind:this={inputEl}
	{onchange}
	{disabled}
/>

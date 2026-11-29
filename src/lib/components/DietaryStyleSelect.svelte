<script lang="ts">
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import {
		DIETARY_STYLE_OPTIONS,
		isStandardDietaryStyle,
		normalizeDietaryStyle
	} from '#lib/dietary.ts';

	let {
		value = $bindable('none'),
		...rest
	}: {
		value?: string;
	} & Omit<HTMLSelectAttributes, 'value'> = $props();

	$effect.pre(() => {
		const normalized = normalizeDietaryStyle(value);
		if (normalized !== value) value = normalized;
	});

	let customLabel = $derived.by(() => {
		const normalized = normalizeDietaryStyle(value);
		return isStandardDietaryStyle(normalized) ? '' : normalized;
	});
</script>

<select bind:value {...rest}>
	{#each DIETARY_STYLE_OPTIONS as option (option.value)}
		<option value={option.value}>{option.label}</option>
	{/each}
	{#if customLabel}
		<option {value}>{customLabel}</option>
	{/if}
</select>

<script lang="ts">
	import '../app.css';
	import BoundaryFallback from '#lib/components/BoundaryFallback.svelte';
	let { children } = $props();
</script>

<svelte:boundary>
	{@render children()}
	{#snippet failed(_error, reset)}
		<BoundaryFallback {reset} />
	{/snippet}
</svelte:boundary>

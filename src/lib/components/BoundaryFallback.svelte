<script lang="ts">
	const FALLBACK_TITLE = 'Kitchen unavailable · Flavorithm';

	let { reset }: { reset: () => void } = $props();
	const previousTitle = typeof document !== 'undefined' ? document.title : '';

	$effect(() => {
		if (typeof document === 'undefined') return;
		document.title = FALLBACK_TITLE;
		return () => {
			if (document.title === FALLBACK_TITLE && previousTitle && previousTitle !== FALLBACK_TITLE) {
				document.title = previousTitle;
			}
		};
	});
</script>

<svelte:head><title>Kitchen unavailable · Flavorithm</title></svelte:head>
<main class="empty-state">
	<h1>Your kitchen needs a fresh start</h1>
	<p>Try opening it again. If the problem continues, reload the page.</p>
	<button type="button" class="primary" onclick={reset}>Try again</button>
	<button type="button" class="secondary" onclick={() => window.location.reload()}>
		Reload kitchen
	</button>
	<a href="/">Return to kitchen</a>
</main>

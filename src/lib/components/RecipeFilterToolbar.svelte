<script lang="ts">
	import { tick } from 'svelte';
	import { Carrot, Search, Sparkles, X } from '@lucide/svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { focusHandoff } from '#lib/focus.ts';
	import { prefersReducedMotion } from '#lib/motion.ts';
	import {
		DEFAULT_RECIPE_FILTER,
		measureFilterTabsOverflow,
		observeFilterTabsOverflow,
		scrollActiveFilterTab
	} from '#lib/recipe-collection.ts';

	const PANTRY_FILTER = 'From my pantry';

	interface Props {
		page?: string;
		filter?: string;
		query?: string;
		showHiddenRecipes?: boolean;
		lastActivePill?: 'filter' | 'hidden';
		onSelectFilter?: (nextFilter: string) => void;
	}

	let {
		page = 'discover',
		filter = $bindable(DEFAULT_RECIPE_FILTER),
		query = $bindable(''),
		showHiddenRecipes = $bindable(false),
		lastActivePill = $bindable<'filter' | 'hidden'>('filter'),
		onSelectFilter
	}: Props = $props();

	let filterTabs = $state<HTMLDivElement | null>(null);
	let filterOverflow = $state(measureFilterTabsOverflow(null));

	function syncFilterOverflow() {
		filterOverflow = measureFilterTabsOverflow(filterTabs);
	}

	$effect(() => {
		const currentPage = page;
		const currentFilter = filter;
		const currentHidden = showHiddenRecipes;
		const preferred = lastActivePill;
		const container = filterTabs;
		if ((currentPage !== 'discover' && currentPage !== 'saved') || !container) return;
		let cancelled = false;
		void tick().then(() => {
			if (cancelled || filterTabs !== container) return;
			const targetKey =
				preferred === 'hidden' && currentHidden
					? 'hidden'
					: currentFilter !== DEFAULT_RECIPE_FILTER
						? currentFilter
						: currentHidden
							? 'hidden'
							: DEFAULT_RECIPE_FILTER;
			scrollActiveFilterTab(container, {
				datasetKey: 'filter',
				targetKey,
				reducedMotion: prefersReducedMotion()
			});
			syncFilterOverflow();
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		const container = filterTabs;
		if (!container || typeof window === 'undefined') {
			filterOverflow = measureFilterTabsOverflow(null);
			return;
		}
		return observeFilterTabsOverflow(container, syncFilterOverflow, {
			isCurrent: () => filterTabs === container,
			env: {
				window,
				document: typeof document !== 'undefined' ? document : undefined,
				ResizeObserver: typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined
			}
		});
	});
</script>

<div
	class="filter-tabs-scroll"
	class:can-scroll-left={filterOverflow.left}
	class:can-scroll-right={filterOverflow.right}
>
	<div
		class="filter-tabs"
		role="group"
		aria-label="Filter recipes"
		bind:this={filterTabs}
		onscroll={syncFilterOverflow}
	>
		{#each ['For you', PANTRY_FILTER, 'Quick & easy', 'Plant-powered', 'Comfort food', 'High protein'] as item}<ToggleButton
				data-filter={item}
				class={{ active: filter === item }}
				pressed={filter === item}
				onclick={() => {
					lastActivePill = 'filter';
					filter = item;
					onSelectFilter?.(item);
				}}
				>{#if item === 'For you'}<Sparkles
						size={14}
						aria-hidden="true"
					/>{:else if item === PANTRY_FILTER}<Carrot
						size={14}
						aria-hidden="true"
					/>{/if}{item}</ToggleButton
			>{/each}
		<ToggleButton
			data-filter="hidden"
			class={{ active: showHiddenRecipes }}
			pressed={showHiddenRecipes}
			onclick={() => {
				lastActivePill = 'hidden';
				showHiddenRecipes = !showHiddenRecipes;
			}}>Hidden recipes</ToggleButton
		>
	</div>
</div>
<div class="search-box" class:has-clear={query.length > 0}>
	<Search size={17} aria-hidden="true" /><input
		type="search"
		aria-label="Search recipes"
		placeholder="Search recipes"
		bind:value={query}
	/>{#if query}<button
			type="button"
			class="search-clear"
			aria-label="Clear search"
			use:focusHandoff={{ within: '.search-box', target: 'input' }}
			onclick={() => (query = '')}><X size={16} aria-hidden="true" /></button
		>{/if}
</div>

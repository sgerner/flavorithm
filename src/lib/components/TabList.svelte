<script module lang="ts">
	export interface TabListItem {
		value: string;
		label: string;
		id: string;
		controls: string;
	}
</script>

<script lang="ts">
	type Props = {
		tabs: ReadonlyArray<TabListItem>;
		value: string;
		label?: string;
		labelledBy?: string;
		class?: string;
		onSelect: (value: string) => void;
	};

	let { tabs, value, label, labelledBy, class: className = '', onSelect }: Props = $props();

	let tabButtons = $state<Array<HTMLButtonElement | null>>([]);
	let activeIndex = $derived.by(() => {
		const idx = tabs.findIndex((tab) => tab.value === value);
		return idx >= 0 ? idx : 0;
	});

	function selectByIndex(index: number) {
		const nextTab = tabs[index];
		if (!nextTab) return;
		onSelect(nextTab.value);
		tabButtons[index]?.focus();
	}

	function handleKeydown(event: KeyboardEvent, index: number) {
		if (tabs.length === 0) return;
		let nextIndex: number | undefined;
		if (event.key === 'ArrowRight') {
			nextIndex = (index + 1) % tabs.length;
		} else if (event.key === 'ArrowLeft') {
			nextIndex = (index - 1 + tabs.length) % tabs.length;
		} else if (event.key === 'Home') {
			nextIndex = 0;
		} else if (event.key === 'End') {
			nextIndex = tabs.length - 1;
		}
		if (nextIndex === undefined) return;
		event.preventDefault();
		selectByIndex(nextIndex);
	}
</script>

<div class={className || undefined} role="tablist" aria-label={label} aria-labelledby={labelledBy}>
	{#each tabs as tab, index (tab.value)}
		{const selected = $derived(value === tab.value)}
		<button
			bind:this={tabButtons[index]}
			type="button"
			id={tab.id}
			role="tab"
			aria-selected={selected}
			aria-controls={tab.controls}
			tabindex={index === activeIndex ? 0 : -1}
			class={{ active: selected }}
			onclick={() => onSelect(tab.value)}
			onkeydown={(event) => handleKeydown(event, index)}
		>
			{tab.label}
		</button>
	{/each}
</div>

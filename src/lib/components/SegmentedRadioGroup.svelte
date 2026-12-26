<script module lang="ts">
	export interface SegmentedRadioOption {
		value: string;
		label: string;
	}
</script>

<script lang="ts">
	type Props = {
		options: ReadonlyArray<SegmentedRadioOption>;
		value: string;
		label?: string;
		labelledBy?: string;
		class?: string;
		onChange: (value: string) => void;
	};

	let { options, value, label, labelledBy, class: className = '', onChange }: Props = $props();

	let radioButtons = $state<Array<HTMLButtonElement | null>>([]);
	let activeIndex = $derived.by(() => {
		const idx = options.findIndex((option) => option.value === value);
		return idx >= 0 ? idx : 0;
	});

	function selectByIndex(index: number) {
		const nextOption = options[index];
		if (!nextOption) return;
		onChange(nextOption.value);
		radioButtons[index]?.focus();
	}

	function handleKeydown(event: KeyboardEvent, index: number) {
		if (options.length === 0) return;
		let nextIndex: number | undefined;
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
			nextIndex = (index + 1) % options.length;
		} else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
			nextIndex = (index - 1 + options.length) % options.length;
		} else if (event.key === 'Home') {
			nextIndex = 0;
		} else if (event.key === 'End') {
			nextIndex = options.length - 1;
		}
		if (nextIndex === undefined) return;
		event.preventDefault();
		selectByIndex(nextIndex);
	}
</script>

<div
	class={className || undefined}
	role="radiogroup"
	aria-label={label}
	aria-labelledby={labelledBy}
>
	{#each options as option, index (option.value)}
		{const selected = $derived(value === option.value)}
		<button
			bind:this={radioButtons[index]}
			type="button"
			role="radio"
			aria-checked={selected}
			tabindex={index === activeIndex ? 0 : -1}
			class={{ active: selected }}
			onclick={() => onChange(option.value)}
			onkeydown={(event) => handleKeydown(event, index)}
		>
			{option.label}
		</button>
	{/each}
</div>

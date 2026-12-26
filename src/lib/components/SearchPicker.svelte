<script lang="ts">
	import { tick } from 'svelte';
	import { BookOpen, Search, Check, ChevronDown, Trash } from '@lucide/svelte';
	import { revealMotion } from '#lib/motion.ts';
	import { fieldAria } from '#lib/form-validation.ts';
	import {
		PICKER_VISIBLE_LIMIT,
		activeOptionId,
		closePickerState,
		escapePickerState,
		filterPickerOptions,
		focusPickerState,
		inputPickerState,
		resolvePickerPlaceholder,
		resolvePickerValue,
		stepPickerActive,
		type PickerOption
	} from '#lib/search-picker.ts';
	export type { PickerOption } from '#lib/search-picker.ts';
	let {
		id: propId,
		label,
		placeholder,
		options,
		value = '',
		fallback = '',
		disabled = false,
		compact = false,
		queryMode = false,
		icon = 'search',
		selectedPrefix = '',
		emptyMessage = 'No matches. Try another provider or model name.',
		describedBy,
		error = '',
		errorId: externalErrorId,
		invalid = false,
		alert = false,
		onselect,
		onremove
	}: {
		id?: string;
		label: string;
		placeholder: string;
		options: PickerOption[];
		value?: string;
		fallback?: string;
		disabled?: boolean;
		compact?: boolean;
		queryMode?: boolean;
		icon?: 'search' | 'book';
		selectedPrefix?: string;
		emptyMessage?: string;
		describedBy?: string;
		error?: string;
		errorId?: string;
		invalid?: boolean;
		alert?: boolean;
		onselect: (id: string) => void;
		onremove?: (id: string) => void;
	} = $props();
	const fallbackId = $props.id();
	let id = $derived(propId || fallbackId);
	let hasError = $derived(Boolean(error.trim()));
	let hasRemoveHandler = $derived(Boolean(onremove));
	let aria = $derived(
		fieldAria(id, {
			helpIds: [describedBy],
			error,
			errorId: externalErrorId,
			invalid
		})
	);
	let inputEl = $state.raw<HTMLInputElement>();
	let list = $state<HTMLDivElement>();
	let open = $state(false);
	let filtering = $state(false);
	let query = $state('');
	let active = $state(-1);
	let selectingOnFocus = false;
	let matches = $derived(filterPickerOptions(options, query, filtering));
	let visible = $derived(matches.slice(0, PICKER_VISIBLE_LIMIT));
	async function selectResolvedInput() {
		if (queryMode) {
			if (inputEl && inputEl.value !== '') inputEl.value = '';
			return;
		}
		await tick();
		if (inputEl && typeof document !== 'undefined' && document.activeElement === inputEl) {
			selectingOnFocus = false;
			inputEl.select();
		}
	}
	function choose(option: PickerOption) {
		if (option.disabled) return;
		({ open, filtering, query, active } = closePickerState());
		onselect(option.id);
		void selectResolvedInput();
	}
	async function keyboard(event: KeyboardEvent) {
		selectingOnFocus = false;
		if (disabled) return;
		if (event.key === 'Escape') {
			const next = escapePickerState({ open, filtering });
			if (!next.handled) return;
			event.preventDefault();
			event.stopPropagation();
			({ open, filtering, query, active } = next.state);
			void selectResolvedInput();
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			if (open && active >= 0 && visible[active] && !visible[active].disabled)
				choose(visible[active]);
			else open = true;
			return;
		}
		if (
			(event.key === 'Delete' || event.key === 'Backspace') &&
			(!filtering || !query) &&
			open &&
			hasRemoveHandler &&
			active >= 0 &&
			visible[active]?.removable &&
			!visible[active]?.disabled
		) {
			event.preventDefault();
			const targetId = visible[active].id;
			const nextCount = visible.length - 1;
			onremove?.(targetId);
			active = nextCount > 0 ? Math.min(active, nextCount - 1) : -1;
			return;
		}
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		open = true;
		active = stepPickerActive(visible, active, event.key);
		if (active < 0) return;
		await tick();
		list
			?.querySelector(`#${CSS.escape(id)}-option-${active}`)
			?.scrollIntoView({ block: 'nearest' });
	}
</script>

<div class={['search-picker', { compact }]}>
	<label id={aria.labelId} for={aria.id} class={{ 'visually-hidden': compact }}>{label}</label>
	<div class={['search-control', { open, invalid: aria.invalid }]}>
		{#if icon === 'book'}<BookOpen size={16} aria-hidden="true" />{:else}<Search
				size={18}
				aria-hidden="true"
			/>{/if}
		<input
			bind:this={inputEl}
			{...aria.props}
			role="combobox"
			aria-autocomplete="list"
			aria-expanded={open && !disabled}
			aria-controls={open && !disabled ? `${id}-list` : undefined}
			aria-activedescendant={activeOptionId(id, open, disabled, visible, active)}
			value={resolvePickerValue({
				options,
				value,
				fallback,
				query,
				filtering,
				queryMode,
				selectedPrefix
			})}
			placeholder={resolvePickerPlaceholder({ placeholder, options, value, fallback, queryMode })}
			{disabled}
			autocomplete="off"
			spellcheck="false"
			onfocus={(event) => {
				selectingOnFocus = !queryMode;
				({ open, filtering, query, active } = focusPickerState());
				if (!queryMode) event.currentTarget.select();
			}}
			onmouseup={(event) => {
				if (selectingOnFocus) {
					event.preventDefault();
					selectingOnFocus = false;
				}
			}}
			onclick={() => {
				if (!open && !disabled) {
					open = true;
					active = -1;
				}
			}}
			onblur={() => {
				selectingOnFocus = false;
				({ open, filtering, query, active } = closePickerState());
			}}
			oninput={(event) => {
				selectingOnFocus = false;
				({ open, filtering, query, active } = inputPickerState(event.currentTarget.value));
			}}
			onkeydown={keyboard}
		/>
		<ChevronDown size={17} aria-hidden="true" />
	</div>
	{#if open && !disabled}
		<div class="picker-menu" in:revealMotion={{ duration: 140 }}>
			<div
				bind:this={list}
				id={`${id}-list`}
				role="listbox"
				aria-label={label}
				class="picker-options"
			>
				{#each visible as option, index (option.id)}
					{const isSelected = $derived(option.selected ?? value === option.id)}
					{#if hasRemoveHandler && option.removable}
						<div class={['picker-option-row', { highlighted: active === index }]}>
							<button
								type="button"
								id={`${id}-option-${index}`}
								role="option"
								aria-selected={isSelected}
								aria-disabled={option.disabled || undefined}
								tabindex="-1"
								class={[
									'picker-option-select',
									{ highlighted: active === index, unavailable: option.disabled }
								]}
								onpointerdown={(event) => event.preventDefault()}
								onclick={() => choose(option)}
							>
								<span>
									<b>{option.label}</b>{#if option.detail}<small>{option.detail}</small>{/if}
								</span>
								{#if isSelected}<Check size={17} aria-hidden="true" />{/if}
							</button>
							<button
								type="button"
								class="picker-option-remove"
								tabindex="-1"
								aria-label={option.removeLabel || `Remove ${option.label}`}
								onpointerdown={(event) => event.preventDefault()}
								onclick={() => onremove?.(option.id)}
							>
								<Trash size={15} aria-hidden="true" />
							</button>
						</div>
					{:else}
						<button
							type="button"
							id={`${id}-option-${index}`}
							role="option"
							aria-selected={isSelected}
							aria-disabled={option.disabled || undefined}
							tabindex="-1"
							class={{ highlighted: active === index, unavailable: option.disabled }}
							onpointerdown={(event) => event.preventDefault()}
							onclick={() => choose(option)}
						>
							<span>
								<b>{option.label}</b>{#if option.detail}<small>{option.detail}</small>{/if}
							</span>
							{#if isSelected}<Check size={17} aria-hidden="true" />{/if}
						</button>
					{/if}
				{/each}
			</div>
			{#if !matches.length}<p role="status">{emptyMessage}</p>
			{:else if matches.length > visible.length}<p role="status">
					{matches.length} matches. Keep typing to narrow your search.
				</p>{/if}
		</div>
	{/if}
	{#if hasError}
		<p class="error field-error" id={aria.errorId} role={alert ? 'alert' : undefined}>{error}</p>
	{/if}
</div>

<style>
	.search-picker {
		margin: 18px 0;
		min-width: 0;
	}
	.search-picker.compact {
		position: relative;
		margin: 0;
	}
	label {
		display: block;
		font-size: 15px;
		font-weight: 600;
		margin-bottom: 8px;
	}
	label.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
	}
	.search-control {
		display: flex;
		align-items: center;
		gap: 10px;
		border: 1px solid var(--control-border);
		background: var(--wash);
		padding: 0 12px;
		color: var(--icon-subtle);
	}
	.search-picker.compact .search-control {
		gap: 8px;
		background: var(--surface);
		padding: 0 10px;
		min-height: 44px;
	}
	.search-control.invalid {
		border-color: #b55439;
	}
	:global(.dark) .search-control.invalid {
		border-color: #ffb4a2;
	}
	.search-control:focus-within {
		outline: 2px solid var(--focus-outer);
		outline-offset: 2px;
		box-shadow: 0 0 0 2px var(--focus-inner);
	}
	.search-control input,
	.search-control input:focus,
	.search-control input:focus-visible {
		width: 100%;
		min-width: 0;
		min-height: 48px;
		font-size: 16px;
		color: var(--ink);
		background: transparent;
		border: 0;
		outline: none;
		box-shadow: none;
	}
	.search-picker.compact .search-control input,
	.search-picker.compact .search-control input:focus,
	.search-picker.compact .search-control input:focus-visible {
		min-height: 44px;
		font-size: 14px;
	}
	@media (max-width: 650px) {
		.search-picker.compact .search-control input,
		.search-picker.compact .search-control input:focus,
		.search-picker.compact .search-control input:focus-visible {
			min-height: 44px;
			font-size: 16px;
		}
	}
	@media (pointer: coarse) {
		.search-picker.compact .search-control input,
		.search-picker.compact .search-control input:focus,
		.search-picker.compact .search-control input:focus-visible {
			min-height: 44px;
			font-size: 16px;
		}
	}
	input:disabled {
		opacity: 0.6;
	}
	.picker-menu {
		border: 1px solid var(--control-border);
		border-top: 0;
	}
	.search-picker.compact .picker-menu {
		position: absolute;
		top: 100%;
		left: 0;
		right: 0;
		z-index: 30;
		background: var(--paper);
		box-shadow: 0 12px 32px #0002;
	}
	@media (max-height: 500px) {
		.search-picker.compact .picker-options {
			max-height: min(220px, 45dvh);
		}
	}
	@media (forced-colors: active) {
		.search-control:focus-within {
			outline: 2px solid Highlight;
			outline-offset: 2px;
			box-shadow: none;
		}
		.search-control input:focus,
		.search-control input:focus-visible {
			outline: none;
			box-shadow: none;
		}
	}
	.picker-options {
		max-height: 260px;
		overflow: auto;
		overscroll-behavior: contain;
	}
	button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		width: 100%;
		min-height: 58px;
		padding: 12px;
		text-align: left;
		color: var(--ink);
		background: transparent;
		border: 0;
		border-bottom: 1px solid var(--line);
		cursor: pointer;
	}
	button:last-child {
		border-bottom: 0;
	}
	.picker-option-row {
		display: flex;
		align-items: stretch;
		border-bottom: 1px solid var(--line);
	}
	.picker-option-row:last-child {
		border-bottom: 0;
	}
	.picker-option-row .picker-option-select {
		flex: 1 1 auto;
		min-width: 0;
		border-bottom: 0;
	}
	.picker-option-remove {
		flex: 0 0 auto;
		width: 44px;
		min-width: 44px;
		min-height: 44px;
		padding: 0;
		justify-content: center;
		border-bottom: 0;
		border-left: 1px solid var(--line);
		color: var(--muted);
		background: transparent;
	}
	.picker-option-remove:hover {
		background: var(--wash);
		color: var(--ink);
	}
	button:hover,
	button[aria-selected='true'] {
		background: var(--wash);
	}
	button.highlighted {
		outline: 2px solid var(--ink);
		outline-offset: -2px;
	}
	button.unavailable {
		opacity: 0.6;
		cursor: default;
	}
	button span {
		min-width: 0;
	}
	b {
		display: block;
		font-size: 16px;
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	small {
		display: block;
		font-size: 14px;
		color: var(--muted);
		margin-top: 3px;
		overflow-wrap: anywhere;
	}
	.picker-menu p {
		padding: 12px;
		margin: 0;
		font-size: 14px;
		color: var(--muted);
	}
</style>

<script lang="ts">
	import { ArrowRight, Camera, Mic } from '@lucide/svelte';
	import { ACTION_LABELS, scanIngredientsLabel } from '#lib/action-labels.ts';
	import FormField from '#lib/components/FormField.svelte';
	import ScanStatusBanner from '#lib/components/ScanStatusBanner.svelte';
	import { validatePantryInput } from '#lib/form-validation.ts';

	interface Props {
		pantryInput?: string;
		formSubmitted?: boolean;
		scanBusy?: boolean;
		busy?: boolean;
		voiceBusy?: boolean;
		stagedScanFile?: File | null;
		formEl?: HTMLFormElement | undefined;
		voiceButton?: HTMLButtonElement | undefined;
		onsubmit?: (event: SubmitEvent) => void;
		oncancelscan?: () => void;
		onscanstaged?: (file: File) => void;
		ondictate?: () => void;
		onchoosephoto?: () => void;
	}

	let {
		pantryInput = $bindable(''),
		formSubmitted = false,
		scanBusy = false,
		busy = false,
		voiceBusy = false,
		stagedScanFile = $bindable<File | null>(null),
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		voiceButton = $bindable<HTMLButtonElement | undefined>(undefined),
		onsubmit = (event: SubmitEvent) => event.preventDefault(),
		oncancelscan = () => {},
		onscanstaged = () => {},
		ondictate = () => {},
		onchoosephoto = () => {}
	}: Props = $props();

	let pantryFieldError = $derived(formSubmitted ? validatePantryInput(pantryInput) : '');
</script>

<span class="dialog-spark">✳</span>
<h2>Add ingredients</h2>
{#if scanBusy}<ScanStatusBanner oncancel={oncancelscan} />{/if}
<form novalidate bind:this={formEl} {onsubmit}>
	<FormField
		id="pantry-ingredients"
		label="Ingredients"
		help="Separate with commas or new lines. Add quantities and units when you know them."
		error={pantryFieldError}
		alert
	>
		{#snippet children(field)}
			<textarea
				bind:value={pantryInput}
				maxlength="20000"
				placeholder={'Tomatoes, spinach, 200 g pasta, 2 eggs…'}
				rows="5"
				{...field}></textarea>
		{/snippet}
	</FormField>
	{#if stagedScanFile}<div class="staged-scan" role="status">
			<span>Photo staged: <b>{stagedScanFile.name}</b></span>
			<div class="staged-scan-actions">
				<button
					class="secondary"
					type="button"
					aria-busy={scanBusy}
					disabled={scanBusy || busy || voiceBusy}
					onclick={() => stagedScanFile && onscanstaged(stagedScanFile)}
					>{scanIngredientsLabel(scanBusy)}</button
				><button
					class="text-button"
					type="button"
					disabled={scanBusy || busy || voiceBusy}
					onclick={() => (stagedScanFile = null)}>Remove</button
				>
			</div>
		</div>{/if}
	<div class="dialog-actions">
		<button
			bind:this={voiceButton}
			type="button"
			class="secondary"
			disabled={voiceBusy || busy}
			onclick={ondictate}
			><Mic size={17} aria-hidden="true" /> {ACTION_LABELS.dictateIngredients}</button
		><button
			type="button"
			class="secondary"
			aria-busy={scanBusy}
			onclick={onchoosephoto}
			disabled={scanBusy || busy || voiceBusy}
			><Camera size={17} aria-hidden="true" /> {scanIngredientsLabel(scanBusy)}</button
		><button type="submit" class="primary" disabled={voiceBusy || busy}
			>{ACTION_LABELS.addIngredients} <ArrowRight size={17} aria-hidden="true" /></button
		>
	</div>
</form>

<style>
	.staged-scan {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
		min-width: 0;
		margin: 12px 0;
		padding: 10px 12px;
		background: var(--wash);
		border: 1px solid var(--line);
		font-size: 14px;
	}
	.staged-scan > span,
	.staged-scan b {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.staged-scan-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		min-width: 0;
	}
</style>

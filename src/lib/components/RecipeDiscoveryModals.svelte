<script lang="ts">
	import { ArrowRight, ArrowUpRight, Plus, Search, Sparkles } from '@lucide/svelte';
	import { ACTION_LABELS, generateRecipesLabel } from '#lib/action-labels.ts';
	import { createLabelDisambiguator, prefixSafeLabel } from '#lib/aria-labels.ts';
	import FormField from '#lib/components/FormField.svelte';
	import { DIET_OPTIONS, normalizeDiet } from '#lib/discovery.ts';
	import { preferenceSummary } from '#lib/domain.ts';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import type { Preferences, Recipe } from '#lib/types.ts';

	interface Props {
		modal: 'generate' | 'search' | 'taste';
		prompt?: string;
		preferences: Preferences;
		recipes?: readonly Recipe[];
		recipeSearchAvailable?: boolean;
		searchResults?: ReadonlyArray<{ title: string; url: string; description: string }>;
		omittedModel?: string;
		error?: string;
		busy?: boolean;
		formEl?: HTMLFormElement | undefined;
		onGenerate?: (event: SubmitEvent) => void;
		onSearch?: (event: SubmitEvent) => void;
		onCancel?: (message: string) => void;
		onOpenImport?: () => void;
		onImportUrl?: (url: string) => void;
		onOpenOnboarding?: () => void;
	}

	let {
		modal,
		prompt = $bindable(''),
		preferences = $bindable(),
		recipes = [],
		recipeSearchAvailable = false,
		searchResults = [],
		omittedModel = '',
		error = '',
		busy = false,
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onGenerate = (event: SubmitEvent) => event.preventDefault(),
		onSearch = (event: SubmitEvent) => event.preventDefault(),
		onCancel = () => {},
		onOpenImport = () => {},
		onImportUrl = () => {},
		onOpenOnboarding = () => {}
	}: Props = $props();

	let searchResultLabels = $derived.by(() => {
		const disambiguate = createLabelDisambiguator();
		return searchResults.map((result) =>
			disambiguate(prefixSafeLabel('Import recipe', result.title || result.url))
		);
	});
</script>

{#if modal === 'generate'}<span class="dialog-spark">✴</span>
	<h2>Generate recipes</h2>
	<p class="muted">Uses your pantry and preferences. Recipes may include additional ingredients.</p>
	<form novalidate bind:this={formEl} onsubmit={onGenerate}>
		<FormField
			id="generate-prompt"
			label="What are you in the mood for?"
			helpIds={[omittedModel ? 'generate-omitted-model-help' : undefined]}
			errorId={error ? 'generate-form-error' : undefined}
			invalid={Boolean(error)}
		>
			{#snippet children(field)}
				<textarea
					rows="3"
					maxlength="2000"
					bind:value={prompt}
					placeholder="e.g. a spicy vegetarian dinner in 30 minutes"
					{...field}></textarea>
			{/snippet}
		</FormField>
		<div class="two-fields">
			<FormField id="generate-time" label="Time to cook">
				{#snippet children(field)}
					<select bind:value={preferences.maxTime} {...field}
						><option value={15}>15 minutes</option><option value={30}>30 minutes</option><option
							value={45}>45 minutes</option
						><option value={60}>An hour</option><option value={120}>A slow afternoon</option
						></select
					>
				{/snippet}
			</FormField>
			<FormField id="generate-diet" label="Dietary style">
				{#snippet children(field)}
					<select
						bind:value={
							() => normalizeDiet(preferences.diet),
							(value) => (preferences.diet = normalizeDiet(value))
						}
						{...field}
						>{#each DIET_OPTIONS as option}<option value={option.value}>{option.label}</option
							>{/each}</select
					>
				{/snippet}
			</FormField>
		</div>
		<FormField
			id="generate-allergies"
			label="Allergies & ingredients to avoid"
			help="Checks ingredients and tags only (not steps or notes). Verify all ingredients, substitutions, and package labels before cooking."
		>
			{#snippet children(field)}
				<input
					bind:value={preferences.allergies}
					maxlength="2000"
					placeholder="e.g. peanuts, shellfish"
					{...field}
				/>
			{/snippet}
		</FormField>
		{#if omittedModel}<p class="field-help" id="generate-omitted-model-help" role="status">
				Model “{omittedModel}” is not in the loaded catalog. Choose an available model in Settings
				if generation fails.
			</p>{/if}
		{#if error}<p class="error" id="generate-form-error" role="alert">
				{error}
			</p>{/if}
		<div class="dialog-actions">
			{#if busy}<button
					class="secondary"
					type="button"
					use:focusHandoff={{ within: '.dialog-actions', target: 'button[type="submit"]' }}
					onclick={() => onCancel('Request cancelled. Your prompt is still here.')}>Cancel</button
				>{/if}
			<button type="submit" class="primary full" use:busyAction={busy}
				><Sparkles size={18} aria-hidden="true" />{generateRecipesLabel(busy)}</button
			>
		</div>
	</form>
{:else if modal === 'taste'}<span class="dialog-spark">✷</span>
	<h2>Recipe preferences</h2>
	<p class="muted">
		Rate recipes after cooking. Your favorite cuisines, cooking times, and complexity are included
		in the prompt for your next AI recipe.
	</p>
	<div class="taste-summary">{String(preferenceSummary([...recipes]))}</div>
	<button class="primary full" type="button" onclick={onOpenOnboarding}
		>{ACTION_LABELS.editRecipePreferences}
		<ArrowRight size={17} aria-hidden="true" /></button
	>
{:else if modal === 'search'}<span class="dialog-spark">✳</span>
	<h2>Find recipes online</h2>
	<p class="muted">Search real recipes across the web, with links to the original creators.</p>
	<form novalidate bind:this={formEl} onsubmit={onSearch}>
		{#if !recipeSearchAvailable}<p class="field-help" id="search-unavailable-help">
				Web search is unavailable. Ask the server operator to enable online recipe search.
			</p>{/if}
		<FormField
			id="search-query"
			label="What are you craving?"
			help="Search by dish, ingredient, or cuisine, or leave blank for seasonal ideas."
			helpIds={[!recipeSearchAvailable ? 'search-unavailable-help' : undefined]}
			errorId={error ? 'search-form-error' : undefined}
			invalid={Boolean(error)}
		>
			{#snippet children(field)}
				<input
					bind:value={prompt}
					maxlength="2000"
					placeholder="Lemony weeknight pasta…"
					{...field}
				/>
			{/snippet}
		</FormField>
		<div class="dialog-actions">
			{#if busy}<button
					class="secondary"
					type="button"
					use:focusHandoff={{ within: '.dialog-actions', target: 'button[type="submit"]' }}
					onclick={() => onCancel('Search cancelled. Your query is still here.')}>Cancel</button
				>{/if}
			<button
				type="submit"
				class="primary full"
				disabled={!recipeSearchAvailable}
				use:busyAction={busy}
				><Search size={17} />{busy ? 'Looking for something good…' : 'Search recipes'}</button
			>
		</div>
		{#if error}<p class="error" id="search-form-error" role="alert">{error}</p>{/if}
	</form>
	<button type="button" class="secondary full" onclick={onOpenImport}
		><Plus size={17} />Import text, a link, or a photo</button
	>
	<div class="web-results">
		{#each searchResults as result, i}<div class="web-result">
				<a href={result.url} target="_blank" rel="noreferrer"
					><b>{result.title}<ArrowUpRight size={17} /></b>
					<p>{result.description}</p></a
				><button
					class="secondary"
					aria-label={searchResultLabels[i]}
					use:busyAction={busy}
					onclick={() => {
						if (!busy) onImportUrl(result.url);
					}}><Plus size={16} /> Import recipe</button
				>
			</div>{/each}
	</div>
{/if}

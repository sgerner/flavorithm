<script lang="ts">
	import { Check } from '@lucide/svelte';
	import FormField from '#lib/components/FormField.svelte';

	const DEFAULT_CUISINE_CHOICES = [
		'Mediterranean',
		'Italian',
		'Mexican',
		'Indian',
		'Japanese',
		'Thai',
		'Middle Eastern',
		'American'
	] as const;

	interface Props {
		quizTime?: number;
		quizComplexity?: string;
		quizCuisines?: string[];
		quizDiet?: string;
		quizAllergies?: string;
		cuisineChoices?: readonly string[];
		formEl?: HTMLFormElement | undefined;
		onsubmit?: (event: SubmitEvent) => void;
		ondismiss?: () => void;
	}

	let {
		quizTime = $bindable(45),
		quizComplexity = $bindable('Easy'),
		quizCuisines = $bindable<string[]>([]),
		quizDiet = $bindable('none'),
		quizAllergies = $bindable(''),
		cuisineChoices = DEFAULT_CUISINE_CHOICES,
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onsubmit = (event: SubmitEvent) => event.preventDefault(),
		ondismiss = () => {}
	}: Props = $props();
</script>

<span class="dialog-spark">✷</span>
<h2>Recipe preferences</h2>
<p class="muted onboarding-intro">Optional. Change these preferences anytime in Settings.</p>
<form novalidate bind:this={formEl} {onsubmit}>
	<fieldset class="quiz-group">
		<legend>Preferred cooking time</legend>
		<div class="quiz-options quiz-time">
			{#each [15, 30, 45, 60] as minutes}<label class="quiz-option"
					><input type="radio" name="cooking-time" value={minutes} bind:group={quizTime} /><span
						>{minutes} min</span
					></label
				>{/each}
		</div>
	</fieldset>
	<fieldset class="quiz-group" aria-describedby="quiz-cuisines-help">
		<legend>Favorite cuisines</legend>
		<p class="quiz-help" id="quiz-cuisines-help">Choose any, or leave blank for all cuisines.</p>
		<div class="quiz-options quiz-cuisines">
			{#each cuisineChoices as cuisine}<label class="quiz-option"
					><input
						type="checkbox"
						value={cuisine}
						aria-invalid="false"
						bind:group={quizCuisines}
					/><span>{cuisine}</span></label
				>{/each}
		</div>
	</fieldset>
	<fieldset class="quiz-group">
		<legend>Cooking complexity</legend>
		<div class="quiz-options quiz-complexity">
			{#each ['Easy', 'Moderate', 'Adventurous'] as complexity}<label class="quiz-option"
					><input
						type="radio"
						name="cooking-complexity"
						value={complexity}
						bind:group={quizComplexity}
					/><span>{complexity}</span></label
				>{/each}
		</div>
	</fieldset>
	<details class="quiz-dietary">
		<summary>Any dietary preferences or allergies? <span>Optional</span></summary>
		<FormField id="onboarding-diet" label="Dietary style">
			{#snippet children(field)}
				<select bind:value={quizDiet} {...field}
					><option value="none">No dietary restriction</option><option value="vegetarian"
						>Vegetarian</option
					><option value="vegan">Vegan</option><option value="pescatarian">Pescatarian</option
					><option value="gluten-free">Gluten-free</option><option value="dairy-free"
						>Dairy-free</option
					></select
				>
			{/snippet}
		</FormField>
		<FormField
			id="onboarding-allergies"
			label="Allergies or ingredients to avoid"
			help="These guide generation. Check ingredients and labels before cooking."
		>
			{#snippet children(field)}
				<input
					bind:value={quizAllergies}
					maxlength="2000"
					placeholder="e.g. peanuts, shellfish"
					{...field}
				/>
			{/snippet}
		</FormField>
	</details>
	<div class="dialog-actions quiz-actions">
		<button class="primary" type="submit">Save preferences <Check size={17} /></button><button
			class="text-button"
			type="button"
			onclick={ondismiss}>Maybe later</button
		>
	</div>
</form>

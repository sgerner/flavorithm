<script module lang="ts">
	export { emptyImportSession, type ImportSession } from '#lib/import-session.ts';
</script>

<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { ArrowDown, ArrowUp, Camera, Mic, Plus, X, Check, ChevronLeft } from '@lucide/svelte';
	import { prepareAIPhoto } from '#lib/cover-upload.ts';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import {
		emptyRecipeDraftValidation,
		fieldAria,
		focusFirstInvalid,
		validateRecipeDraftFields,
		validateRecipeLink
	} from '#lib/form-validation.ts';
	import {
		clearImportSourceInPlace,
		emptyImportSession,
		isReviewingImportDraft,
		type ImportSession
	} from '#lib/import-session.ts';
	import { revealMotion } from '#lib/motion.ts';
	import {
		applyPastedIngredients,
		applyPastedSteps,
		createDraftBaseline,
		DRAFT_ADD_INGREDIENT_LABEL,
		DRAFT_ADD_INGREDIENT_ROW_LABEL,
		DRAFT_ADD_STEP_LABEL,
		DRAFT_ADD_STEP_ROW_LABEL,
		DRAFT_CANCEL_PASTE_INGREDIENTS_LABEL,
		DRAFT_CANCEL_PASTE_STEPS_LABEL,
		formatIngredientQuantity,
		insertDraftItem,
		isBlankStarterIngredient,
		MAX_DRAFT_INGREDIENTS,
		MAX_DRAFT_STEPS,
		MAX_SERVINGS,
		moveDraftItem,
		NUTRITION_FIELDS,
		parseIngredientQuantity,
		quantitiesEqual,
		shouldOpenDraftNutrition,
		validateRecipeDraft
	} from '#lib/recipe-draft.ts';
	import type { Recipe } from '#lib/types.ts';
	import FormField from './FormField.svelte';
	let {
		session = $bindable(),
		visionSupported = true,
		opensettings,
		capture,
		save,
		dictate,
		voiceBusy = false
	}: {
		session: ImportSession;
		visionSupported?: boolean;
		opensettings?: () => void;
		capture: (
			input: { url?: string; prompt: string; image?: string },
			signal: AbortSignal
		) => Promise<{ recipe: Recipe; assumptions: string[] } | null>;
		save: (recipe: Recipe) => void;
		dictate: () => void;
		voiceBusy?: boolean;
	} = $props();
	let busy = $state(false);
	let reading = $state(false);
	let retryAvailable = $state(false);
	let error = $state('');
	let captureSubmitted = $state(false);
	let draftSubmitted = $state(false);
	if (untrack(() => session.draft !== null && session.baseline === null)) {
		session.baseline = untrack(() => createDraftBaseline(session.draft!));
	}
	let moreDetailsOpen = $state(false);
	let nutritionOpen = $state(
		untrack(() => shouldOpenDraftNutrition(session.draft, session.baseline))
	);
	let visionBlocked = $state(false);
	const visionBlockedMessage =
		'Your selected model accepts text only and cannot read photos. Choose a model with image input in Settings, or paste recipe text instead.';
	$effect(() => {
		if (visionSupported && visionBlocked) {
			visionBlocked = false;
			if (error === visionBlockedMessage) error = '';
		}
	});
	let dragging = $state(false);
	let quantityInputs = $state<string[]>(
		untrack(() =>
			session.draft
				? session.draft.ingredients.map((item) => formatIngredientQuantity(item.quantity))
				: []
		)
	);
	let pasteIngredientsOpen = $state(false);
	let pasteIngredientsText = $state('');
	let pasteIngredientsError = $state('');
	let pasteStepsOpen = $state(false);
	let pasteStepsText = $state('');
	let pasteStepsError = $state('');
	let photoInput = $state<HTMLInputElement>();
	let heading = $state<HTMLHeadingElement>();
	let captureFormEl = $state<HTMLFormElement>();
	let draftFormEl = $state<HTMLFormElement>();
	let pasteIngredientsTextarea = $state<HTMLTextAreaElement>();
	let pasteStepsTextarea = $state<HTMLTextAreaElement>();
	let canPasteIngredients = $derived(
		session.draft
			? session.draft.ingredients.length < MAX_DRAFT_INGREDIENTS ||
					(session.draft.ingredients.length === 1 &&
						isBlankStarterIngredient(session.draft.ingredients[0]))
			: false
	);
	let canPasteSteps = $derived(
		session.draft
			? session.draft.steps.length < MAX_DRAFT_STEPS ||
					(session.draft.steps.length === 1 && session.draft.steps[0].trim() === '')
			: false
	);
	let urlError = $derived(captureSubmitted ? validateRecipeLink(session.url) : '');
	let draftValidation = $derived(
		draftSubmitted && session.draft
			? validateRecipeDraftFields(session.draft)
			: emptyRecipeDraftValidation()
	);
	let showLinkFallbackHelp = $derived(
		Boolean(
			error &&
			visionSupported &&
			!visionBlocked &&
			(session.url.trim() || /^https?:\/\/\S+$/i.test(session.text.trim()))
		)
	);
	function scrollAndFocus(row: HTMLElement | undefined, control: HTMLElement | null | undefined) {
		row?.scrollIntoView({ block: 'nearest' });
		control?.scrollIntoView({ block: 'nearest' });
		control?.focus({ preventScroll: true });
	}
	function displayQuantityInput(index: number, quantity: number): string {
		const raw = quantityInputs[index];
		if (raw !== undefined) {
			const parsed = parseIngredientQuantity(raw);
			if (parsed !== null && Number.isFinite(quantity) && quantitiesEqual(parsed, quantity)) {
				return raw;
			}
			if (parsed === null && !Number.isFinite(quantity)) {
				return raw;
			}
		}
		return formatIngredientQuantity(quantity);
	}
	function updateIngredientQuantity(index: number, raw: string) {
		const draft = session.draft;
		if (!draft) return;
		quantityInputs[index] = raw;
		draft.ingredients[index].quantity = parseIngredientQuantity(raw) ?? Number.NaN;
	}
	function normalizeIngredientQuantityOnBlur(index: number) {
		const draft = session.draft;
		const raw = quantityInputs[index];
		if (!draft || raw === undefined) return;
		const parsed = parseIngredientQuantity(raw);
		if (parsed !== null) {
			draft.ingredients[index].quantity = parsed;
			quantityInputs[index] = raw.trim();
		}
	}
	function resetPastePanels() {
		pasteIngredientsOpen = false;
		pasteIngredientsText = '';
		pasteIngredientsError = '';
		pasteStepsOpen = false;
		pasteStepsText = '';
		pasteStepsError = '';
	}
	async function togglePasteIngredients() {
		if (pasteIngredientsOpen) {
			pasteIngredientsOpen = false;
			pasteIngredientsError = '';
			return;
		}
		pasteIngredientsOpen = true;
		pasteIngredientsError = '';
		await tick();
		if (!alive) return;
		scrollAndFocus(undefined, pasteIngredientsTextarea);
	}
	function closePasteIngredients() {
		pasteIngredientsOpen = false;
		pasteIngredientsError = '';
	}
	async function commitPastedIngredients() {
		const draft = session.draft;
		if (!draft) return;
		const result = applyPastedIngredients(
			draft.ingredients,
			pasteIngredientsText,
			MAX_DRAFT_INGREDIENTS
		);
		if (!result) {
			pasteIngredientsError = !canPasteIngredients
				? `You can include at most ${MAX_DRAFT_INGREDIENTS} ingredients.`
				: 'Paste at least one ingredient line.';
			await tick();
			if (alive) pasteIngredientsTextarea?.focus({ preventScroll: true });
			return;
		}
		const preservedQty = Array.from({ length: result.firstInsertedIndex }, (_, idx) =>
			displayQuantityInput(idx, result.items[idx].quantity)
		);
		const insertedQty = result.items
			.slice(result.firstInsertedIndex)
			.map((item) => formatIngredientQuantity(item.quantity));
		draft.ingredients = result.items;
		quantityInputs = [...preservedQty, ...insertedQty];
		pasteIngredientsOpen = false;
		pasteIngredientsText = '';
		pasteIngredientsError = '';
		await tick();
		if (!alive) return;
		const row =
			draftFormEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[result.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function togglePasteSteps() {
		if (pasteStepsOpen) {
			pasteStepsOpen = false;
			pasteStepsError = '';
			return;
		}
		pasteStepsOpen = true;
		pasteStepsError = '';
		await tick();
		if (!alive) return;
		scrollAndFocus(undefined, pasteStepsTextarea);
	}
	function closePasteSteps() {
		pasteStepsOpen = false;
		pasteStepsError = '';
	}
	async function commitPastedSteps() {
		const draft = session.draft;
		if (!draft) return;
		const result = applyPastedSteps(draft.steps, pasteStepsText, MAX_DRAFT_STEPS);
		if (!result) {
			pasteStepsError = !canPasteSteps
				? `You can include at most ${MAX_DRAFT_STEPS} steps.`
				: 'Paste at least one preparation step.';
			await tick();
			if (alive) pasteStepsTextarea?.focus({ preventScroll: true });
			return;
		}
		draft.steps = result.items;
		pasteStepsOpen = false;
		pasteStepsText = '';
		pasteStepsError = '';
		await tick();
		if (!alive) return;
		const row =
			draftFormEl?.querySelectorAll<HTMLElement>('.draft-step')[result.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function addIngredient(afterIndex?: number) {
		const draft = session.draft;
		if (!draft) return;
		const targetAfter = afterIndex ?? draft.ingredients.length - 1;
		const inserted = insertDraftItem(
			draft.ingredients,
			targetAfter,
			{ name: '', quantity: 1, unit: 'piece' },
			MAX_DRAFT_INGREDIENTS
		);
		if (!inserted) return;
		const insertedQty = insertDraftItem(quantityInputs, targetAfter, '1', MAX_DRAFT_INGREDIENTS);
		draft.ingredients = inserted.items;
		quantityInputs = insertedQty
			? insertedQty.items
			: inserted.items.map((item) => formatIngredientQuantity(item.quantity));
		await tick();
		if (!alive) return;
		const row = draftFormEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[inserted.index];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function moveIngredient(index: number, direction: -1 | 1) {
		const draft = session.draft;
		if (!draft) return;
		const moved = moveDraftItem(draft.ingredients, index, direction);
		if (!moved) return;
		const movedQty = moveDraftItem(quantityInputs, index, direction);
		draft.ingredients = moved.items;
		if (movedQty) quantityInputs = movedQty.items;
		await tick();
		if (!alive) return;
		const row = draftFormEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[moved.index];
		const buttons = row?.querySelectorAll<HTMLButtonElement>('.draft-row-actions > button');
		const preferred = buttons?.[direction === -1 ? 0 : 1];
		const fallback = buttons?.[direction === -1 ? 1 : 0];
		scrollAndFocus(
			row,
			preferred && !preferred.disabled
				? preferred
				: fallback && !fallback.disabled
					? fallback
					: row?.querySelector<HTMLInputElement>('.ingredient-name')
		);
	}
	async function removeIngredient(index: number) {
		const draft = session.draft;
		if (!draft) return;
		draft.ingredients = draft.ingredients.filter((_, i) => i !== index);
		quantityInputs = quantityInputs.filter((_, i) => i !== index);
		await tick();
		if (!alive) return;
		const rows = draftFormEl?.querySelectorAll<HTMLElement>('.draft-ingredient');
		if (rows?.length) {
			const row = rows[Math.min(index, rows.length - 1)];
			row?.querySelector<HTMLInputElement>('.ingredient-name')?.focus({ preventScroll: true });
		} else {
			draftFormEl
				?.querySelectorAll<HTMLButtonElement>('.draft-list-add')[0]
				?.focus({ preventScroll: true });
		}
	}
	async function addStep(afterIndex?: number) {
		const draft = session.draft;
		if (!draft) return;
		const inserted = insertDraftItem(
			draft.steps,
			afterIndex ?? draft.steps.length - 1,
			'',
			MAX_DRAFT_STEPS
		);
		if (!inserted) return;
		draft.steps = inserted.items;
		await tick();
		if (!alive) return;
		const row = draftFormEl?.querySelectorAll<HTMLElement>('.draft-step')[inserted.index];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function moveStep(index: number, direction: -1 | 1) {
		const draft = session.draft;
		if (!draft) return;
		const moved = moveDraftItem(draft.steps, index, direction);
		if (!moved) return;
		draft.steps = moved.items;
		await tick();
		if (!alive) return;
		const row = draftFormEl?.querySelectorAll<HTMLElement>('.draft-step')[moved.index];
		const buttons = row?.querySelectorAll<HTMLButtonElement>('.draft-row-actions > button');
		const preferred = buttons?.[direction === -1 ? 0 : 1];
		const fallback = buttons?.[direction === -1 ? 1 : 0];
		scrollAndFocus(
			row,
			preferred && !preferred.disabled
				? preferred
				: fallback && !fallback.disabled
					? fallback
					: row?.querySelector<HTMLTextAreaElement>('textarea')
		);
	}
	async function removeStep(index: number) {
		const draft = session.draft;
		if (!draft) return;
		draft.steps = draft.steps.filter((_, i) => i !== index);
		await tick();
		if (!alive) return;
		const rows = draftFormEl?.querySelectorAll<HTMLElement>('.draft-step');
		if (rows?.length) {
			const row = rows[Math.min(index, rows.length - 1)];
			row?.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true });
		} else {
			draftFormEl
				?.querySelectorAll<HTMLButtonElement>('.draft-list-add')[1]
				?.focus({ preventScroll: true });
		}
	}
	let controller: AbortController | undefined;
	let captureGeneration = 0;
	let alive = true;
	let observedSession = untrack(() => session);
	let observedDraft = untrack(() => session.draft);
	$effect(() => {
		if (session.draft !== null && session.baseline === null) {
			session.baseline = createDraftBaseline(session.draft);
		}
		if (session !== observedSession) {
			observedSession = session;
			observedDraft = session.draft;
			captureGeneration++;
			controller?.abort();
			controller = undefined;
			busy = false;
			captureSubmitted = false;
			draftSubmitted = false;
			moreDetailsOpen = false;
			nutritionOpen = shouldOpenDraftNutrition(session.draft, session.baseline);
			quantityInputs = session.draft
				? session.draft.ingredients.map((item) => formatIngredientQuantity(item.quantity))
				: [];
			resetPastePanels();
			error = '';
			retryAvailable = false;
		} else if (session.draft !== observedDraft) {
			observedDraft = session.draft;
			quantityInputs = session.draft
				? session.draft.ingredients.map((item) => formatIngredientQuantity(item.quantity))
				: [];
			resetPastePanels();
		}
	});
	onDestroy(() => {
		alive = false;
		captureGeneration++;
		controller?.abort();
	});

	function openPhotoPicker() {
		if (busy || reading || voiceBusy) return;
		if (!visionSupported) {
			visionBlocked = true;
			error = visionBlockedMessage;
			return;
		}
		photoInput?.click();
	}

	async function attachPhoto(file?: File) {
		if (!file || busy || reading || voiceBusy) {
			if (photoInput) photoInput.value = '';
			return;
		}
		if (!visionSupported) {
			visionBlocked = true;
			error = visionBlockedMessage;
			if (photoInput) photoInput.value = '';
			return;
		}
		reading = true;
		error = '';
		const targetSession = session;
		try {
			const photo = await prepareAIPhoto(file, {
				unsupportedMessage:
					'Choose a JPG, PNG, or WebP photo. For other files, paste their recipe text.'
			});
			if (alive && session === targetSession) {
				targetSession.photo = photo;
				targetSession.photoName = file.name || 'recipe-photo.jpg';
			}
		} catch (e) {
			if (alive && session === targetSession) {
				error = e instanceof Error ? e.message : 'Could not read that photo. Try another file.';
			}
		} finally {
			if (alive) reading = false;
			if (photoInput) photoInput.value = '';
		}
	}
	function paste(event: ClipboardEvent) {
		const photo = [...(event.clipboardData?.files ?? [])].find((file) =>
			file.type.startsWith('image/')
		);
		if (photo) {
			event.preventDefault();
			void attachPhoto(photo);
		}
	}
	function firstDroppedUrl(uriList: string): string {
		for (const rawLine of uriList.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith('#')) continue;
			try {
				const parsed = new URL(line);
				if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
					return line.slice(0, 2048);
				}
			} catch {
				// Ignore invalid lines in text/uri-list payloads.
			}
		}
		return '';
	}
	function drop(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		if (busy || reading || voiceBusy) return;
		const file = event.dataTransfer?.files[0];
		if (file) {
			void attachPhoto(file);
			return;
		}
		const droppedUrl = firstDroppedUrl(event.dataTransfer?.getData('text/uri-list') ?? '');
		if (droppedUrl) {
			session.url = droppedUrl;
			return;
		}
		const text = event.dataTransfer?.getData('text/plain') || '';
		if (text) session.text = [session.text, text].filter(Boolean).join('\n').slice(0, 20_000);
	}
	async function prepare(event: SubmitEvent) {
		event.preventDefault();
		const url = session.url.trim();
		if (busy || reading || voiceBusy || !alive || (!url && !session.text.trim() && !session.photo))
			return;
		if (session.photo && !visionSupported) {
			visionBlocked = true;
			error = visionBlockedMessage;
			return;
		}
		error = '';
		if (validateRecipeLink(session.url)) {
			captureSubmitted = true;
			await tick();
			focusFirstInvalid(captureFormEl);
			return;
		}
		captureSubmitted = false;
		retryAvailable = false;
		busy = true;
		const generation = ++captureGeneration;
		const targetSession = session;
		const currentController = new AbortController();
		controller = currentController;
		try {
			const result = await capture(
				{
					...(url ? { url } : {}),
					prompt: targetSession.text,
					...(targetSession.photo ? { image: targetSession.photo } : {})
				},
				currentController.signal
			);
			if (alive && generation === captureGeneration && session === targetSession && result) {
				targetSession.draft = result.recipe;
				observedDraft = result.recipe;
				quantityInputs = result.recipe.ingredients.map((item) =>
					formatIngredientQuantity(item.quantity)
				);
				resetPastePanels();
				targetSession.baseline = createDraftBaseline(result.recipe);
				targetSession.assumptions = result.assumptions;
				targetSession.reviewingDraft = true;
				draftSubmitted = false;
				moreDetailsOpen = false;
				nutritionOpen = shouldOpenDraftNutrition(result.recipe, targetSession.baseline);
				await tick();
				if (alive && generation === captureGeneration && session === targetSession)
					heading?.focus();
			}
		} catch (e) {
			if (alive && generation === captureGeneration && session === targetSession) {
				error = currentController.signal.aborted
					? 'Request cancelled. Your input is still here; try again when you’re ready.'
					: e instanceof Error
						? e.message
						: 'Could not create a recipe draft. Please try again.';
				retryAvailable = true;
				await tick();
				if (alive && generation === captureGeneration && session === targetSession) {
					focusFirstInvalid(captureFormEl);
				}
			}
		} finally {
			if (alive && generation === captureGeneration) {
				busy = false;
				controller = undefined;
			}
		}
	}
	function cancelPrepare() {
		if (!busy) return;
		captureGeneration++;
		controller?.abort();
		controller = undefined;
		busy = false;
		error = 'Request cancelled. Your input is still here; try again when you’re ready.';
		retryAvailable = true;
	}
	async function saveDraft(event: SubmitEvent) {
		event.preventDefault();
		if (voiceBusy) return;
		const draft = session.draft;
		if (!draft) return;
		error = '';
		const check = validateRecipeDraftFields(draft);
		if (check.hasErrors) {
			draftSubmitted = true;
			if (check.hasDetailErrors) moreDetailsOpen = true;
			if (check.hasNutritionErrors) nutritionOpen = true;
			await tick();
			if (alive && !focusFirstInvalid(draftFormEl)) {
				const addButtons = draftFormEl?.querySelectorAll<HTMLButtonElement>('.draft-list-add');
				if (check.ingredientsList) addButtons?.[0]?.focus({ preventScroll: true });
				else if (check.stepsList) addButtons?.[1]?.focus({ preventScroll: true });
			}
			return;
		}
		const validation = validateRecipeDraft(draft, {
			baseline: session.baseline,
			assumptions: session.assumptions.map((note) => note.trim()).filter(Boolean)
		});
		if (!validation.ok) {
			if (validation.nutritionInvalid) nutritionOpen = true;
			error = validation.error;
			return;
		}
		draftSubmitted = false;
		try {
			save(validation.recipe);
		} catch (e) {
			error = (e as Error).message;
		}
	}
</script>

<div class:draft-heading={isReviewingImportDraft(session)}>
	<h2 id="recipe-import-title" bind:this={heading} tabindex="-1">
		{!isReviewingImportDraft(session) ? 'Import a recipe' : 'Review your recipe'}
	</h2>
</div>
{#if !isReviewingImportDraft(session)}
	<p class="muted capture-help">
		Add an optional recipe link to fetch, or paste a recipe and notes.
	</p>
	<form novalidate bind:this={captureFormEl} onsubmit={prepare}>
		<div
			class="recipe-dropzone"
			class:dragging
			role="region"
			aria-label="Recipe input"
			ondragover={(e) => {
				e.preventDefault();
				dragging = true;
			}}
			ondragleave={() => (dragging = false)}
			ondrop={drop}
		>
			<FormField
				id="import-recipe-url"
				label="Recipe link (optional)"
				helpIds={['import-source-help', showLinkFallbackHelp ? 'import-link-help' : undefined]}
				error={urlError}
				errorId={!urlError && error && Boolean(session.url.trim())
					? 'import-capture-error'
					: undefined}
				invalid={Boolean(urlError || (error && session.url.trim()))}
				alert={!error}
			>
				{#snippet children(field)}
					<input
						type="url"
						bind:value={session.url}
						maxlength="2048"
						placeholder="https://example.com/recipe"
						readonly={busy}
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField
				id="import-recipe-text"
				label="Recipe text or notes"
				helpIds={['import-source-help', showLinkFallbackHelp ? 'import-link-help' : undefined]}
				errorId={error && !session.url.trim() ? 'import-capture-error' : undefined}
				invalid={Boolean(error && !session.url.trim())}
			>
				{#snippet children(field)}
					<textarea
						bind:value={session.text}
						onpaste={paste}
						maxlength="20000"
						rows="6"
						placeholder={'Paste recipe text or notes for a linked page…\n\nOr try: chickpeas, tomatoes, spinach. Make a quick dinner for two.'}
						readonly={busy}
						{...field}></textarea>
				{/snippet}
			</FormField>
			<div class="capture-tools">
				<input
					class="visually-hidden"
					type="file"
					accept="image/jpeg,image/png,image/webp"
					bind:this={photoInput}
					onchange={(e) => attachPhoto(e.currentTarget.files?.[0])}
					tabindex="-1"
					aria-label="Recipe photo"
					disabled={busy || reading || voiceBusy}
				/>
				<button
					class="secondary"
					type="button"
					onclick={openPhotoPicker}
					use:busyAction={busy || reading || voiceBusy}
					><Camera size={18} />{reading ? 'Reading photo…' : 'Add photo'}</button
				>
				<button
					class="secondary"
					type="button"
					onclick={() => {
						if (!busy && !reading && !voiceBusy) dictate();
					}}
					use:busyAction={busy || reading || voiceBusy}><Mic size={18} />Use voice</button
				>
				{#if session.url || session.text || session.photo}<button
						type="button"
						class="text-button"
						use:busyAction={busy || reading || voiceBusy}
						use:focusHandoff={{ within: '.recipe-dropzone', target: 'textarea' }}
						onclick={() => {
							if (busy || reading || voiceBusy) return;
							clearImportSourceInPlace(session);
							error = '';
							captureSubmitted = false;
							draftSubmitted = false;
							moreDetailsOpen = false;
							nutritionOpen = shouldOpenDraftNutrition(session.draft, session.baseline);
							retryAvailable = false;
							if (photoInput) photoInput.value = '';
						}}>Clear</button
					>{/if}
			</div>
			{#if session.photo}<div class="capture-photo" in:revealMotion>
					<img src={session.photo} alt="Attached recipe" /><span>{session.photoName}</span><button
						type="button"
						class="icon-button"
						aria-label="Remove recipe photo"
						use:busyAction={busy || voiceBusy}
						use:focusHandoff={{ within: '.recipe-dropzone', target: '.capture-tools button' }}
						onclick={() => {
							if (busy || voiceBusy) return;
							session.photo = '';
							session.photoName = '';
						}}><X size={18} /></button
					>
				</div>{/if}
		</div>
		{#if error}<p class="error" id="import-capture-error" role="alert">{error}</p>
			{#if (visionBlocked || (session.photo && !visionSupported)) && opensettings}<button
					class="secondary"
					type="button"
					onclick={opensettings}>Open AI settings</button
				>{/if}
			{#if showLinkFallbackHelp}<p class="field-help" id="import-link-help">
					If a website can’t be read, copy its recipe text or attach a screenshot instead.
				</p>{/if}{/if}
		{#if !visionSupported && !error}<p class="field-help" role="status">
				Your selected model accepts text only. Choose an image-capable model in{#if opensettings}
					<button class="text-button" type="button" onclick={opensettings}>Settings</button>{:else}
					Settings{/if} to import photos.
			</p>{/if}
		<div class="capture-actions">
			{#if busy}<button
					class="secondary"
					type="button"
					use:focusHandoff={{ within: '.capture-actions', target: 'button[type="submit"]' }}
					onclick={cancelPrepare}>Cancel</button
				>{/if}
			<button
				class="primary full"
				type="submit"
				disabled={!session.url.trim() && !session.text.trim() && !session.photo}
				use:busyAction={busy || reading || voiceBusy}
				aria-busy={busy}
				>{busy ? 'Making your draft…' : retryAvailable ? 'Try again' : 'Create recipe draft'}<Check
					size={18}
				/></button
			>
		</div>
		{#if session.draft}<button
				class="text-button"
				type="button"
				use:busyAction={voiceBusy}
				use:focusHandoff={{ target: '#recipe-import-title' }}
				onclick={() => {
					if (voiceBusy) return;
					error = '';
					captureSubmitted = false;
					if (shouldOpenDraftNutrition(session.draft, session.baseline)) nutritionOpen = true;
					session.reviewingDraft = true;
				}}>Return to reviewed draft</button
			>{/if}
		<p class="field-help" id="import-source-help">
			Structured recipe text and recipe links work without AI; unstructured pages, rough notes, and
			photos require a connected model. You’ll review quantities and steps before saving.
		</p>
	</form>
{:else}
	{@const draft = session.draft!}
	<form novalidate bind:this={draftFormEl} onsubmit={saveDraft} in:revealMotion>
		<div class="draft-summary">
			<FormField id="import-title" class="draft-title" label="Title" error={draftValidation.title}>
				{#snippet children(field)}
					<input bind:value={draft.title} maxlength="200" {...field} />
				{/snippet}
			</FormField>
			<FormField id="import-time" label="Time (minutes)" error={draftValidation.time}>
				{#snippet children(field)}
					<input type="number" bind:value={draft.time} min="1" max="100000" step="1" {...field} />
				{/snippet}
			</FormField>
			<FormField id="import-servings" label="Servings" error={draftValidation.servings}>
				{#snippet children(field)}
					<input
						type="number"
						bind:value={draft.servings}
						min="1"
						max={MAX_SERVINGS}
						step="1"
						{...field}
					/>
				{/snippet}
			</FormField>
		</div>
		{#if session.assumptions.length}<div class="import-assumptions">
				<h3>Estimates to check</h3>
				<ul>
					{#each session.assumptions as note, i}<li>
							<span>{note}</span><button
								class="icon-button"
								type="button"
								aria-label={`Dismiss estimate ${i + 1}`}
								use:focusHandoff={{
									row: 'li',
									target: 'button',
									fallback: '.draft-title input'
								}}
								onclick={() =>
									(session.assumptions = session.assumptions.filter((_, index) => index !== i))}
								><X size={16} /></button
							>
						</li>{/each}
				</ul>
			</div>{/if}
		<div class="draft-section-heading">
			<h3>Ingredients</h3>
			<div class="draft-section-actions">
				<button
					class="text-button"
					type="button"
					aria-expanded={pasteIngredientsOpen}
					aria-controls={pasteIngredientsOpen ? 'import-paste-ingredients-panel' : undefined}
					disabled={!pasteIngredientsOpen && !canPasteIngredients}
					onclick={() => void togglePasteIngredients()}>Paste list</button
				>
				<button
					class="text-button"
					type="button"
					aria-label={DRAFT_ADD_INGREDIENT_LABEL}
					disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
					onclick={() => void addIngredient()}><Plus size={17} />Add</button
				>
			</div>
		</div>
		{#if pasteIngredientsOpen}<div class="draft-paste-panel" id="import-paste-ingredients-panel">
				<FormField
					id="import-paste-ingredients"
					label="Paste ingredients (one per line)"
					help="Section headings are skipped automatically; commas in notes like “2 large eggs, beaten” stay on the same row."
					error={pasteIngredientsError}
				>
					{#snippet children(field)}
						<textarea
							bind:this={pasteIngredientsTextarea}
							bind:value={pasteIngredientsText}
							oninput={() => {
								if (pasteIngredientsError) pasteIngredientsError = '';
							}}
							maxlength="20000"
							rows="5"
							placeholder={'1 1/2 cups flour\n2 large eggs, beaten\n¾ tsp kosher salt'}
							{...field}></textarea>
					{/snippet}
				</FormField>
				<div class="draft-paste-actions">
					<button
						class="secondary"
						type="button"
						aria-label={DRAFT_CANCEL_PASTE_INGREDIENTS_LABEL}
						onclick={closePasteIngredients}>Cancel</button
					>
					<button class="primary" type="button" onclick={() => void commitPastedIngredients()}
						>Add ingredients</button
					>
				</div>
			</div>{/if}
		{#if draftValidation.ingredientsList}<p class="error" id="import-ingredients-error">
				{draftValidation.ingredientsList}
			</p>{/if}
		<div class="draft-ingredients">
			{#each draft.ingredients as item, i}{@const rowError =
					draftValidation.ingredients[i]}{@const nameAria = fieldAria(
					`import-ingredient-${i}-name`,
					{
						error: rowError?.name
					}
				)}{@const qtyAria = fieldAria(`import-ingredient-${i}-quantity`, {
					error: rowError?.quantity
				})}{@const unitAria = fieldAria(`import-ingredient-${i}-unit`, {
					error: rowError?.unit
				})}
				<div class="draft-ingredient">
					<input
						class="ingredient-name"
						aria-label={`Ingredient ${i + 1}`}
						bind:value={item.name}
						maxlength="100"
						placeholder="Ingredient"
						{...nameAria.props}
					/>
					<input
						class="ingredient-quantity"
						aria-label={`Quantity for ingredient ${i + 1}`}
						type="text"
						inputmode="decimal"
						maxlength="32"
						placeholder="Qty"
						value={displayQuantityInput(i, item.quantity)}
						oninput={(event) => updateIngredientQuantity(i, event.currentTarget.value)}
						onblur={() => normalizeIngredientQuantityOnBlur(i)}
						{...qtyAria.props}
					/>
					<input
						class="ingredient-unit"
						aria-label={`Unit for ingredient ${i + 1}`}
						bind:value={item.unit}
						maxlength="40"
						placeholder="Unit"
						{...unitAria.props}
					/>
					<div class="draft-row-actions">
						<button
							class="icon-button"
							type="button"
							aria-label={`Move ingredient ${i + 1} up`}
							disabled={i === 0}
							onclick={() => void moveIngredient(i, -1)}><ArrowUp size={17} /></button
						>
						<button
							class="icon-button"
							type="button"
							aria-label={`Move ingredient ${i + 1} down`}
							disabled={i === draft.ingredients.length - 1}
							onclick={() => void moveIngredient(i, 1)}><ArrowDown size={17} /></button
						>
						<button
							class="icon-button"
							type="button"
							aria-label={`Insert below ingredient ${i + 1}`}
							disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
							onclick={() => void addIngredient(i)}><Plus size={17} /></button
						>
						<button
							class="icon-button"
							type="button"
							aria-label={`Remove ingredient ${i + 1}`}
							onclick={() => void removeIngredient(i)}><X size={18} /></button
						>
					</div>
				</div>
				{#if rowError?.name}<p class="error draft-row-error" id={nameAria.errorId}>
						{rowError.name}
					</p>{/if}{#if rowError?.quantity}<p class="error draft-row-error" id={qtyAria.errorId}>
						{rowError.quantity}
					</p>{/if}{#if rowError?.unit}<p class="error draft-row-error" id={unitAria.errorId}>
						{rowError.unit}
					</p>{/if}{/each}
		</div>
		<button
			class="secondary draft-list-add"
			type="button"
			aria-label={DRAFT_ADD_INGREDIENT_ROW_LABEL}
			disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
			onclick={() => void addIngredient()}><Plus size={17} />Add ingredient</button
		>
		<div class="draft-section-heading">
			<h3>Steps</h3>
			<div class="draft-section-actions">
				<button
					class="text-button"
					type="button"
					aria-expanded={pasteStepsOpen}
					aria-controls={pasteStepsOpen ? 'import-paste-steps-panel' : undefined}
					disabled={!pasteStepsOpen && !canPasteSteps}
					onclick={() => void togglePasteSteps()}>Paste steps</button
				>
				<button
					class="text-button"
					type="button"
					aria-label={DRAFT_ADD_STEP_LABEL}
					disabled={draft.steps.length >= MAX_DRAFT_STEPS}
					onclick={() => void addStep()}><Plus size={17} />Add</button
				>
			</div>
		</div>
		{#if pasteStepsOpen}<div class="draft-paste-panel" id="import-paste-steps-panel">
				<FormField
					id="import-paste-steps"
					label="Paste steps (one per line)"
					help="Leading step numbers like “1.” or “Step 2:” are stripped automatically."
					error={pasteStepsError}
				>
					{#snippet children(field)}
						<textarea
							bind:this={pasteStepsTextarea}
							bind:value={pasteStepsText}
							oninput={() => {
								if (pasteStepsError) pasteStepsError = '';
							}}
							maxlength="20000"
							rows="5"
							placeholder={'1. Whisk dry ingredients together.\n2. Fold in wet ingredients until smooth.'}
							{...field}></textarea>
					{/snippet}
				</FormField>
				<div class="draft-paste-actions">
					<button
						class="secondary"
						type="button"
						aria-label={DRAFT_CANCEL_PASTE_STEPS_LABEL}
						onclick={closePasteSteps}>Cancel</button
					>
					<button class="primary" type="button" onclick={() => void commitPastedSteps()}
						>Add steps</button
					>
				</div>
			</div>{/if}
		{#if draftValidation.stepsList}<p class="error" id="import-steps-error">
				{draftValidation.stepsList}
			</p>{/if}
		<div class="draft-steps">
			{#each draft.steps as _, i}{@const stepError =
					draftValidation.steps[i] || ''}{@const stepAria = fieldAria(`import-step-${i}`, {
					error: stepError
				})}
				<div class="draft-step">
					<span>{i + 1}</span><textarea
						aria-label={`Step ${i + 1}`}
						bind:value={draft.steps[i]}
						maxlength="10000"
						rows="2"
						{...stepAria.props}></textarea>
					<div class="draft-row-actions">
						<button
							class="icon-button"
							type="button"
							aria-label={`Move step ${i + 1} up`}
							disabled={i === 0}
							onclick={() => void moveStep(i, -1)}><ArrowUp size={17} /></button
						>
						<button
							class="icon-button"
							type="button"
							aria-label={`Move step ${i + 1} down`}
							disabled={i === draft.steps.length - 1}
							onclick={() => void moveStep(i, 1)}><ArrowDown size={17} /></button
						>
						<button
							class="icon-button"
							type="button"
							aria-label={`Insert below step ${i + 1}`}
							disabled={draft.steps.length >= MAX_DRAFT_STEPS}
							onclick={() => void addStep(i)}><Plus size={17} /></button
						>
						<button
							class="icon-button"
							type="button"
							aria-label={`Remove step ${i + 1}`}
							onclick={() => void removeStep(i)}><X size={18} /></button
						>
					</div>
				</div>
				{#if stepError}<p class="error draft-row-error" id={stepAria.errorId}>
						{stepError}
					</p>{/if}{/each}
		</div>
		<button
			class="secondary draft-list-add"
			type="button"
			aria-label={DRAFT_ADD_STEP_ROW_LABEL}
			disabled={draft.steps.length >= MAX_DRAFT_STEPS}
			onclick={() => void addStep()}><Plus size={17} />Add step</button
		>
		<details class="import-notes" bind:open={moreDetailsOpen}>
			<summary>More recipe details</summary>
			<FormField id="import-description" label="Description" error={draftValidation.description}>
				{#snippet children(field)}
					<textarea bind:value={draft.description} maxlength="10000" rows="2" {...field}></textarea>
				{/snippet}
			</FormField>
			<FormField id="import-cuisine" label="Cuisine" error={draftValidation.cuisine}>
				{#snippet children(field)}
					<input bind:value={draft.cuisine} maxlength="100" {...field} />
				{/snippet}
			</FormField>
			<FormField id="import-difficulty" label="Difficulty" error={draftValidation.difficulty}>
				{#snippet children(field)}
					<input bind:value={draft.difficulty} maxlength="80" {...field} />
				{/snippet}
			</FormField>
		</details>
		<details class="import-notes" bind:open={nutritionOpen}>
			<summary>Nutrition estimates</summary>
			<p id="import-nutrition-help">
				Estimates per serving; re-estimate after ingredient or serving changes.
			</p>
			<div class="draft-summary">
				{#each NUTRITION_FIELDS as [key, label]}<FormField
						id={`import-nutrition-${key}`}
						{label}
						helpIds={['import-nutrition-help']}
						error={draftValidation.nutrition[key] || ''}
					>
						{#snippet children(field)}
							<input
								type="number"
								min="0"
								max="1000000"
								step="any"
								bind:value={draft.nutrition[key]}
								{...field}
							/>
						{/snippet}
					</FormField>{/each}
			</div>
		</details>
		<button
			class="text-button"
			type="button"
			use:focusHandoff={{ target: '.recipe-dropzone textarea' }}
			onclick={() => {
				session = emptyImportSession();
				quantityInputs = [];
				resetPastePanels();
				error = '';
				captureSubmitted = false;
				draftSubmitted = false;
				moreDetailsOpen = false;
				nutritionOpen = false;
				retryAvailable = false;
			}}>Discard draft</button
		>
		{#if draft.source}<p class="field-help">
				<a href={draft.source} target="_blank" rel="noreferrer">Original source</a>
			</p>{:else}<p class="field-help">
				{draft.provenance === 'web-import'
					? 'Imported from a recipe webpage.'
					: draft.provenance === 'manual'
						? 'Imported locally from your pasted recipe text — no webpage or AI model was used.'
						: 'AI-generated from your input — no recipe webpage was fetched.'}
			</p>{/if}
		{#if error || draftValidation.summary}<p class="error" role="alert">
				{error || draftValidation.summary}
			</p>{/if}
		<div class="draft-footer">
			<button
				class="secondary"
				type="button"
				use:focusHandoff={{ target: '.recipe-dropzone textarea' }}
				onclick={() => {
					session.reviewingDraft = false;
					resetPastePanels();
					draftSubmitted = false;
					error = '';
				}}><ChevronLeft size={18} />Back</button
			><button class="primary" type="submit" use:busyAction={voiceBusy}
				><Check size={18} />Save recipe</button
			>
		</div>
	</form>
{/if}

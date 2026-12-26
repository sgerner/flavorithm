<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import {
		COVER_PATH,
		createCoverAbortController,
		isCoverUploadAbortError,
		prepareCover,
		uploadCoverBlob
	} from '#lib/cover-upload.ts';
	import { identityHeaders, type TabIdentity } from '#lib/identity-headers.ts';
	import {
		cloneRecipe,
		type RecipeEditorSaveResult,
		type RecipeFieldConflict,
		type RecipeMergeOptions
	} from '#lib/recipe-collection.ts';
	import { recipeCover, recipePlaceholder } from '#lib/recipe-cover.ts';
	import { tick, untrack } from 'svelte';
	import { busyAction, focusHandoff, type FocusTrapOptions } from '#lib/focus.ts';
	import ModalDialog from '#lib/components/ModalDialog.svelte';
	import {
		NUTRITION_FIELDS,
		emptyRecipeDraftValidation,
		fieldAria,
		focusFirstInvalid,
		validateRecipeDraftFields
	} from '#lib/form-validation.ts';
	import StatusRegion from './StatusRegion.svelte';
	import {
		DRAFT_ADD_INGREDIENT_LABEL,
		DRAFT_ADD_INGREDIENT_ROW_LABEL,
		DRAFT_ADD_STEP_LABEL,
		DRAFT_ADD_STEP_ROW_LABEL,
		MAX_DRAFT_INGREDIENTS,
		MAX_DRAFT_STEPS,
		MAX_DRAFT_UI_TAGS,
		applyPastedIngredientLines,
		applyPastedSteps,
		buildDraftTagPickerOptions,
		createDraftTimeSyncState,
		formatAddDraftTagLabel,
		formatAutoSyncedTotalTimeHelp,
		formatDraftQuantityInput,
		formatDurationMinutes,
		formatRemoveDraftTagLabel,
		hasRecipeEditorChanges,
		insertDraftItem,
		insertDraftStep,
		isValidNutrition,
		listSuggestedDraftTags,
		moveDraftItem,
		moveDraftStep,
		normalizeDraftIngredients,
		normalizeDraftStepsAndSections,
		normalizeOptionalMinutes,
		parseDraftIngredientQuantity,
		parseDraftTags,
		recordManualDraftTotalTime,
		removeDraftStep,
		setDraftStepSection,
		syncDraftTimeFromSubTimes,
		toggleDraftTagList
	} from '#lib/recipe-draft.ts';
	import SearchPicker from '#lib/components/SearchPicker.svelte';
	import { ArrowDown, ArrowUp, Check, Plus, X } from '@lucide/svelte';
	import type { Recipe } from '#lib/types.ts';
	import FormField from './FormField.svelte';
	let {
		recipe,
		liveRecipe = recipe,
		mode = 'edit',
		canUploadCover = false,
		householdTags = [],
		identity = null,
		returnFocus,
		fallbackFocus,
		cancel,
		save
	}: {
		recipe: Recipe;
		liveRecipe?: Recipe | null;
		mode?: 'create' | 'edit';
		canUploadCover?: boolean;
		householdTags?: string[];
		identity?: TabIdentity | null;
		returnFocus?: FocusTrapOptions['returnFocus'];
		fallbackFocus?: FocusTrapOptions['fallbackFocus'];
		cancel: () => void;
		save: (recipe: Recipe, options?: RecipeMergeOptions) => RecipeEditorSaveResult | void;
	} = $props();
	const initialDraft = untrack(() => ({
		...cloneRecipe(recipe),
		source: recipe.source ?? '',
		sourceName: recipe.sourceName ?? '',
		tags: [...recipe.tags],
		ingredients: recipe.ingredients.map((item) => ({ ...item })),
		steps: [...recipe.steps],
		...(recipe.stepSections ? { stepSections: [...recipe.stepSections] } : {}),
		nutrition: { ...recipe.nutrition }
	}));
	const initialTagsText = initialDraft.tags.join(', ');
	let draft = $state<Recipe>({
		...cloneRecipe(initialDraft),
		source: initialDraft.source ?? '',
		sourceName: initialDraft.sourceName ?? '',
		tags: [...initialDraft.tags],
		ingredients: initialDraft.ingredients.map((item) => ({ ...item })),
		steps: [...initialDraft.steps],
		...(initialDraft.stepSections ? { stepSections: [...initialDraft.stepSections] } : {}),
		nutrition: { ...initialDraft.nutrition }
	});
	let tagsText = $state(initialTagsText);
	const initialTimeSync = untrack(() => createDraftTimeSyncState(initialDraft));
	let fallbackTotalTime = $state(initialTimeSync.fallbackTime);
	let hasCustomHigherTotal = $state(initialTimeSync.hasCustomHigherTotal);
	let quantityInputs = $state(
		untrack(() => initialDraft.ingredients.map((item) => formatDraftQuantityInput(item.quantity)))
	);
	let pasteIngredientsOpen = $state(false);
	let pasteIngredientsText = $state('');
	let pasteIngredientsError = $state('');
	let pasteStepsOpen = $state(false);
	let pasteStepsText = $state('');
	let pasteStepsError = $state('');
	const isBlankNewDraft = untrack(
		() =>
			mode === 'create' &&
			!initialDraft.title.trim() &&
			initialDraft.ingredients.length === 1 &&
			!initialDraft.ingredients[0].name.trim() &&
			initialDraft.steps.length === 1 &&
			!initialDraft.steps[0].trim()
	);
	let submitted = $state(
		untrack(
			() =>
				!isBlankNewDraft &&
				validateRecipeDraftFields(initialDraft, {
					tagsText: initialTagsText,
					checkImage: true,
					coverPathPattern: COVER_PATH
				}).hasErrors
		)
	);
	let uploadError = $state('');
	let conflicts = $state<RecipeFieldConflict[]>([]);
	let promptedRemoval = $state<'unsaved' | 'deleted' | null>(null);
	let remoteRemoval = $derived(
		mode === 'edit'
			? !liveRecipe
				? 'deleted'
				: initialDraft.saved && !liveRecipe.saved
					? 'unsaved'
					: null
			: null
	);
	let activeRemoval = $derived(mode === 'edit' ? (remoteRemoval ?? promptedRemoval) : null);
	let uploading = $state(false);
	let confirmingDiscard = $state(false);
	let nutritionOpen = $state(untrack(() => !isValidNutrition(draft.nutrition)));
	let photoInput = $state<HTMLInputElement>();
	let alertBox = $state<HTMLElement>();
	let errorBox = $state<HTMLElement>();
	let pasteIngredientsEl = $state<HTMLTextAreaElement>();
	let pasteStepsEl = $state<HTMLTextAreaElement>();
	let formEl = $state<HTMLFormElement>();
	let cancelButton = $state<HTMLButtonElement>();
	let keepEditingButton = $state<HTMLButtonElement>();
	let coverController: AbortController | undefined;
	let uploadGeneration = 0;
	let alive = true;
	$effect(() => () => {
		alive = false;
		uploadGeneration++;
		coverController?.abort();
		coverController = undefined;
	});
	$effect(() => {
		if (
			!remoteRemoval &&
			promptedRemoval &&
			liveRecipe &&
			(!initialDraft.saved || liveRecipe.saved)
		) {
			promptedRemoval = null;
		}
	});
	function setPrepTime(value: number | undefined) {
		draft.prepTime = value ?? undefined;
		hasCustomHigherTotal = syncDraftTimeFromSubTimes(draft, {
			fallbackTime: fallbackTotalTime,
			hasCustomHigherTotal
		});
	}
	function setCookTime(value: number | undefined) {
		draft.cookTime = value ?? undefined;
		hasCustomHigherTotal = syncDraftTimeFromSubTimes(draft, {
			fallbackTime: fallbackTotalTime,
			hasCustomHigherTotal
		});
	}
	function setTotalTime(value: number) {
		draft.time = value;
		const next = recordManualDraftTotalTime(draft, {
			fallbackTime: fallbackTotalTime,
			hasCustomHigherTotal
		});
		fallbackTotalTime = next.fallbackTime;
		hasCustomHigherTotal = next.hasCustomHigherTotal;
	}
	function formatRawConflictSummary(
		value: unknown,
		field?: string,
		side: 'draft' | 'household' = 'draft'
	): string {
		if (value === undefined || value === null || value === '') return 'None';
		if (
			(field === 'prepTime' || field === 'cookTime' || field === 'time') &&
			typeof value === 'number' &&
			Number.isFinite(value)
		) {
			return formatDurationMinutes(value);
		}
		if (field === 'stepSections') {
			if (
				!Array.isArray(value) ||
				!value.some((entry) => typeof entry === 'string' && entry.trim())
			) {
				return 'None';
			}
			const sideSteps = side === 'draft' ? draft.steps : (liveRecipe?.steps ?? draft.steps);
			const count = Math.max(value.length, sideSteps.length);
			const parts: string[] = [];
			for (let i = 0; i < count; i += 1) {
				const sec = typeof value[i] === 'string' ? value[i].trim() : '';
				const step = typeof sideSteps[i] === 'string' ? sideSteps[i].trim() : '';
				if (!sec && !step) continue;
				const stepLabel = step || `Step ${i + 1}`;
				parts.push(sec ? `[${sec}] ${stepLabel}` : stepLabel);
			}
			return parts.length ? parts.join('; ') : 'None';
		}
		if (Array.isArray(value)) {
			if (!value.length) return 'None';
			const sideSections =
				field === 'steps'
					? side === 'draft'
						? draft.stepSections
						: liveRecipe?.stepSections
					: undefined;
			return value
				.map((entry, index) => {
					if (entry && typeof entry === 'object' && 'name' in entry) {
						const item = entry as {
							name: string;
							quantity: number;
							unit: string;
							note?: string;
							section?: string;
						};
						const section = typeof item.section === 'string' ? item.section.trim() : '';
						const note = typeof item.note === 'string' ? item.note.trim() : '';
						const prefix = section ? `[${section}] ` : '';
						const suffix = note ? ` (${note})` : '';
						return `${prefix}${item.quantity} ${item.unit} ${item.name}${suffix}`;
					}
					const text = String(entry);
					if (field === 'steps') {
						const sec = typeof sideSections?.[index] === 'string' ? sideSections[index].trim() : '';
						return sec ? `[${sec}] ${text}` : text;
					}
					return text;
				})
				.join('; ');
		}
		return String(value);
	}
	function summarizeValue(
		value: unknown,
		field?: string,
		side: 'draft' | 'household' = 'draft'
	): string {
		const text = formatRawConflictSummary(value, field, side);
		return text.length > 180 ? `${text.slice(0, 180)}…` : text;
	}
	function summarizeConflictSide(
		conflict: RecipeFieldConflict,
		side: 'draft' | 'household'
	): string {
		const rawDraft = formatRawConflictSummary(conflict.draft, conflict.field, 'draft');
		const rawHousehold = formatRawConflictSummary(conflict.household, conflict.field, 'household');
		const target = side === 'draft' ? rawDraft : rawHousehold;
		const truncatedDraft = summarizeValue(conflict.draft, conflict.field, 'draft');
		const truncatedHousehold = summarizeValue(conflict.household, conflict.field, 'household');
		if (rawDraft !== rawHousehold && truncatedDraft === truncatedHousehold) {
			let diffIndex = 0;
			const limit = Math.min(rawDraft.length, rawHousehold.length);
			while (diffIndex < limit && rawDraft[diffIndex] === rawHousehold[diffIndex]) {
				diffIndex += 1;
			}
			const start = Math.max(0, diffIndex - 60);
			const slice = target.slice(start, start + 178);
			return `${start > 0 ? '…' : ''}${slice}${start + 178 < target.length ? '…' : ''}`;
		}
		return side === 'draft' ? truncatedDraft : truncatedHousehold;
	}
	let validation = $derived(
		submitted
			? validateRecipeDraftFields(draft, {
					tagsText,
					checkImage: true,
					coverPathPattern: COVER_PATH
				})
			: emptyRecipeDraftValidation()
	);
	let parsedEditorTags = $derived(parseDraftTags(tagsText, householdTags));
	let editorTagPickerOptions = $derived(
		buildDraftTagPickerOptions(householdTags, parsedEditorTags)
	);
	let suggestedEditorTags = $derived(listSuggestedDraftTags(householdTags, parsedEditorTags, 10));
	function toggleEditorTag(tag: string) {
		confirmingDiscard = false;
		const next = toggleDraftTagList(parsedEditorTags, tag, householdTags);
		tagsText = next.join(', ');
	}
	function handleEditorTagPick(optionId: string) {
		if (!optionId.startsWith('tag:')) return;
		toggleEditorTag(optionId.slice(4));
	}
	function scrollAndFocus(row: HTMLElement | undefined, control: HTMLElement | null | undefined) {
		row?.scrollIntoView({ block: 'nearest' });
		control?.scrollIntoView({ block: 'nearest' });
		control?.focus({ preventScroll: true });
	}
	function updateIngredientQuantity(index: number, raw: string) {
		quantityInputs[index] = raw;
		const parsed = parseDraftIngredientQuantity(raw);
		draft.ingredients[index].quantity = parsed ?? Number.NaN;
	}
	function normalizeIngredientQuantity(index: number) {
		const parsed = parseDraftIngredientQuantity(quantityInputs[index]);
		if (parsed !== undefined) {
			quantityInputs[index] = String(parsed);
		}
	}
	async function addPastedIngredients() {
		confirmingDiscard = false;
		const applied = applyPastedIngredientLines(draft.ingredients, pasteIngredientsText);
		if (!applied.ok) {
			pasteIngredientsError = applied.error;
			pasteIngredientsOpen = true;
			await tick();
			pasteIngredientsEl?.focus({ preventScroll: true });
			return;
		}
		draft.ingredients = applied.ingredients;
		quantityInputs = applied.ingredients.map((item) => formatDraftQuantityInput(item.quantity));
		pasteIngredientsText = '';
		pasteIngredientsError = '';
		pasteIngredientsOpen = false;
		await tick();
		const row =
			formEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function handleIngredientNamePaste(event: ClipboardEvent, index: number) {
		const text = event.clipboardData?.getData('text/plain') ?? '';
		if (!/[\r\n]/.test(text)) return;
		const applied = applyPastedIngredientLines(draft.ingredients, text, { replaceIndex: index });
		if (!applied.ok) return;
		event.preventDefault();
		confirmingDiscard = false;
		draft.ingredients = applied.ingredients;
		quantityInputs = applied.ingredients.map((item) => formatDraftQuantityInput(item.quantity));
		await tick();
		const row =
			formEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function commitPastedSteps() {
		confirmingDiscard = false;
		const applied = applyPastedSteps(draft.steps, pasteStepsText, {
			stepSections: draft.stepSections ?? []
		});
		if (!applied.ok) {
			pasteStepsError = applied.error;
			pasteStepsOpen = true;
			await tick();
			pasteStepsEl?.focus({ preventScroll: true });
			return;
		}
		draft.steps = applied.steps;
		draft.stepSections = applied.stepSections;
		pasteStepsText = '';
		pasteStepsError = '';
		pasteStepsOpen = false;
		await tick();
		const row = formEl?.querySelectorAll<HTMLElement>('.draft-step')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function handleStepPaste(event: ClipboardEvent, index: number) {
		const text = event.clipboardData?.getData('text/plain') ?? '';
		if (!/[\r\n]/.test(text)) return;
		const applied = applyPastedSteps(draft.steps, text, {
			replaceIndex: index,
			stepSections: draft.stepSections ?? []
		});
		if (!applied.ok) return;
		event.preventDefault();
		confirmingDiscard = false;
		draft.steps = applied.steps;
		draft.stepSections = applied.stepSections;
		await tick();
		const row = formEl?.querySelectorAll<HTMLElement>('.draft-step')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function addIngredient(afterIndex?: number) {
		const after = afterIndex ?? draft.ingredients.length - 1;
		const inserted = insertDraftItem(
			draft.ingredients,
			after,
			{ name: '', quantity: 1, unit: 'piece' },
			MAX_DRAFT_INGREDIENTS
		);
		if (!inserted) return;
		const insertedQuantities = insertDraftItem(quantityInputs, after, '1', MAX_DRAFT_INGREDIENTS);
		confirmingDiscard = false;
		draft.ingredients = inserted.items;
		if (insertedQuantities) quantityInputs = insertedQuantities.items;
		await tick();
		const row = formEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[inserted.index];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function moveIngredient(index: number, direction: -1 | 1) {
		const moved = moveDraftItem(draft.ingredients, index, direction);
		if (!moved) return;
		const movedQuantities = moveDraftItem(quantityInputs, index, direction);
		confirmingDiscard = false;
		draft.ingredients = moved.items;
		if (movedQuantities) quantityInputs = movedQuantities.items;
		await tick();
		const row = formEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[moved.index];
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
		confirmingDiscard = false;
		draft.ingredients = draft.ingredients.filter((_, i) => i !== index);
		quantityInputs = quantityInputs.filter((_, i) => i !== index);
		await tick();
		const rows = formEl?.querySelectorAll<HTMLElement>('.draft-ingredient');
		if (rows?.length) {
			const row = rows[Math.min(index, rows.length - 1)];
			row?.querySelector<HTMLInputElement>('.ingredient-name')?.focus({ preventScroll: true });
		} else {
			formEl
				?.querySelectorAll<HTMLButtonElement>('.draft-list-add')[0]
				?.focus({ preventScroll: true });
		}
	}
	async function addStep(afterIndex?: number) {
		const inserted = insertDraftStep(
			draft.steps,
			draft.stepSections,
			afterIndex ?? draft.steps.length - 1,
			MAX_DRAFT_STEPS
		);
		if (!inserted) return;
		confirmingDiscard = false;
		draft.steps = inserted.steps;
		draft.stepSections = inserted.stepSections;
		await tick();
		const row = formEl?.querySelectorAll<HTMLElement>('.draft-step')[inserted.index];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function moveStep(index: number, direction: -1 | 1) {
		const moved = moveDraftStep(draft.steps, draft.stepSections, index, direction);
		if (!moved) return;
		confirmingDiscard = false;
		draft.steps = moved.steps;
		draft.stepSections = moved.stepSections;
		await tick();
		const row = formEl?.querySelectorAll<HTMLElement>('.draft-step')[moved.index];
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
		confirmingDiscard = false;
		const removed = removeDraftStep(draft.steps, draft.stepSections, index);
		draft.steps = removed.steps;
		draft.stepSections = removed.stepSections;
		await tick();
		const rows = formEl?.querySelectorAll<HTMLElement>('.draft-step');
		if (rows?.length) {
			const row = rows[Math.min(index, rows.length - 1)];
			row?.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true });
		} else {
			formEl
				?.querySelectorAll<HTMLButtonElement>('.draft-list-add')[1]
				?.focus({ preventScroll: true });
		}
	}
	function updateIngredientNote(index: number, value: string) {
		confirmingDiscard = false;
		const item = draft.ingredients[index];
		if (!item) return;
		if (value) item.note = value;
		else delete item.note;
	}
	function updateIngredientSection(index: number, value: string) {
		confirmingDiscard = false;
		const item = draft.ingredients[index];
		if (!item) return;
		if (value) item.section = value;
		else delete item.section;
	}
	function updateStepSection(index: number, value: string) {
		confirmingDiscard = false;
		draft.stepSections = setDraftStepSection(draft.stepSections, draft.steps.length, index, value);
	}
	function cancelCoverUpload() {
		if (!uploading) return;
		uploadGeneration++;
		coverController?.abort();
		coverController = undefined;
		uploading = false;
		uploadError = '';
		if (photoInput) photoInput.value = '';
	}
	function abortAndCancel() {
		cancelCoverUpload();
		cancel();
	}
	export async function requestCancel() {
		if (
			!uploading &&
			!hasRecipeEditorChanges(
				{ draft: initialDraft, tagsText: initialTagsText, pasteText: '', pasteStepsText: '' },
				{ draft, tagsText, pasteText: pasteIngredientsText, pasteStepsText }
			)
		) {
			cancel();
			return;
		}
		confirmingDiscard = true;
		await tick();
		keepEditingButton?.scrollIntoView({ block: 'nearest' });
		keepEditingButton?.focus({ preventScroll: true });
	}
	export function handleEscape(event?: {
		defaultPrevented?: boolean;
		repeat?: boolean;
		preventDefault?: () => void;
	}) {
		if (event?.defaultPrevented) return;
		event?.preventDefault?.();
		if (event?.repeat) return;
		if (confirmingDiscard) {
			abortAndCancel();
			return;
		}
		void requestCancel();
	}
	async function keepEditing() {
		confirmingDiscard = false;
		await tick();
		cancelButton?.focus({ preventScroll: true });
	}
	async function uploadCover(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!canUploadCover || !file || uploading) {
			input.value = '';
			return;
		}
		const generation = ++uploadGeneration;
		const currentController = createCoverAbortController();
		coverController = currentController;
		uploading = true;
		confirmingDiscard = false;
		uploadError = '';
		try {
			const body = await prepareCover(file, currentController.signal);
			if (!alive || generation !== uploadGeneration || currentController.signal.aborted) return;
			const image = await uploadCoverBlob(body, {
				signal: currentController.signal,
				fetchImpl: fetch,
				headers: identityHeaders(identity)
			});
			if (alive && generation === uploadGeneration && !currentController.signal.aborted) {
				draft.image = image;
			}
		} catch (cause) {
			if (
				alive &&
				generation === uploadGeneration &&
				!currentController.signal.aborted &&
				!isCoverUploadAbortError(cause)
			) {
				uploadError = cause instanceof Error ? cause.message : 'Could not read that photo.';
			}
		} finally {
			if (alive && generation === uploadGeneration) {
				uploading = false;
				coverController = undefined;
			}
			input.value = '';
		}
	}
	async function submitDraft(options?: RecipeMergeOptions) {
		if (uploading) return;
		uploadError = '';
		confirmingDiscard = false;
		if (pasteIngredientsText.trim()) {
			const applied = applyPastedIngredientLines(draft.ingredients, pasteIngredientsText);
			if (!applied.ok) {
				const check = validateRecipeDraftFields(draft, {
					tagsText,
					checkImage: true,
					coverPathPattern: COVER_PATH
				});
				pasteIngredientsError = applied.error;
				pasteIngredientsOpen = true;
				if (check.hasNutritionErrors) nutritionOpen = true;
				submitted = true;
				await tick();
				if (!focusFirstInvalid(formEl)) {
					pasteIngredientsEl?.focus({ preventScroll: true });
				}
				return;
			}
			draft.ingredients = applied.ingredients;
			quantityInputs = applied.ingredients.map((item) => formatDraftQuantityInput(item.quantity));
			pasteIngredientsText = '';
			pasteIngredientsError = '';
			pasteIngredientsOpen = false;
		}
		if (pasteStepsText.trim()) {
			const applied = applyPastedSteps(draft.steps, pasteStepsText, {
				stepSections: draft.stepSections ?? []
			});
			if (!applied.ok) {
				const check = validateRecipeDraftFields(draft, {
					tagsText,
					checkImage: true,
					coverPathPattern: COVER_PATH
				});
				pasteStepsError = applied.error;
				pasteStepsOpen = true;
				if (check.hasNutritionErrors) nutritionOpen = true;
				submitted = true;
				await tick();
				if (!focusFirstInvalid(formEl)) {
					scrollAndFocus(undefined, pasteStepsEl);
				}
				return;
			}
			draft.steps = applied.steps;
			draft.stepSections = applied.stepSections;
			pasteStepsText = '';
			pasteStepsError = '';
			pasteStepsOpen = false;
		}
		const check = validateRecipeDraftFields(draft, {
			tagsText,
			checkImage: true,
			coverPathPattern: COVER_PATH
		});
		if (check.hasErrors) {
			submitted = true;
			if (check.hasNutritionErrors) nutritionOpen = true;
			await tick();
			if (!focusFirstInvalid(formEl)) {
				const addButtons = formEl?.querySelectorAll<HTMLButtonElement>('.draft-list-add');
				if (check.ingredientsList) addButtons?.[0]?.focus({ preventScroll: true });
				else if (check.stepsList) addButtons?.[1]?.focus({ preventScroll: true });
			}
			return;
		}
		submitted = false;
		const title = draft.title.trim();
		const tags = parseDraftTags(tagsText, householdTags);
		const ingredients = normalizeDraftIngredients(draft.ingredients);
		const { steps, stepSections } = normalizeDraftStepsAndSections(draft.steps, draft.stepSections);
		const image = draft.image.trim();
		const prepTime = normalizeOptionalMinutes(draft.prepTime);
		const cookTime = normalizeOptionalMinutes(draft.cookTime);
		const {
			prepTime: _rawPrep,
			cookTime: _rawCook,
			stepSections: _ignoredStepSections,
			source: rawSource,
			sourceName: rawSourceName,
			...restDraft
		} = draft;
		const source = typeof rawSource === 'string' ? rawSource.trim() : '';
		const sourceName = typeof rawSourceName === 'string' ? rawSourceName.trim().slice(0, 200) : '';
		const validated = cloneRecipe({
			...restDraft,
			...(prepTime !== undefined ? { prepTime } : {}),
			...(cookTime !== undefined ? { cookTime } : {}),
			...(source ? { source } : {}),
			...(sourceName ? { sourceName } : {}),
			title,
			description: draft.description.trim().slice(0, 10000),
			image,
			cuisine: draft.cuisine.trim().slice(0, 100),
			difficulty: draft.difficulty.trim().slice(0, 80),
			tags,
			ingredients,
			steps,
			...(stepSections ? { stepSections } : {})
		});
		try {
			const result = save(validated, options);
			if (!result || result.status === 'saved') {
				conflicts = [];
				promptedRemoval = null;
				uploadError = '';
				return;
			}
			if (result.status === 'error') {
				uploadError = result.error;
				await tick();
				errorBox?.scrollIntoView({ block: 'nearest' });
				return;
			}
			if (result.status === 'unsaved' || result.status === 'deleted') {
				promptedRemoval = result.status;
				conflicts = result.conflicts ? [...result.conflicts] : [];
				await tick();
				alertBox?.scrollIntoView({ block: 'nearest' });
				return;
			}
			if (result.status === 'conflict') {
				conflicts = [...result.conflicts];
				await tick();
				alertBox?.scrollIntoView({ block: 'nearest' });
			}
		} catch (cause) {
			uploadError = cause instanceof Error ? cause.message : 'Could not save this recipe.';
			await tick();
			errorBox?.scrollIntoView({ block: 'nearest' });
		}
	}
	function saveDraft(event: SubmitEvent) {
		event.preventDefault();
		void submitDraft();
	}
</script>

<ModalDialog
	dialogClass="flavor-dialog wide capture-dialog recipe-editor-dialog"
	labelledBy="recipe-editor-title"
	{returnFocus}
	{fallbackFocus}
	onclose={() => void requestCancel()}
	onescape={handleEscape}
>
	<h2 id="recipe-editor-title">
		{mode === 'create' ? 'New recipe' : recipe.saved ? 'Edit saved recipe' : 'Edit recipe'}
	</h2>
	<p class="muted">
		{mode === 'create'
			? 'Add a personal recipe to your collection.'
			: 'Changes are saved to your recipe collection.'}
	</p>
	{#if conflicts.length}
		<section class="editor-alert" role="alert" bind:this={alertBox}>
			<strong>Competing household edits need your choice</strong>
			<p>
				A household member updated the same fields while you were editing. Independent edits on
				other fields will be preserved either way.
			</p>
			<ul>
				{#each conflicts as conflict (conflict.field)}
					<li>
						<b>{conflict.label}</b>
						<div>Your draft: {summarizeConflictSide(conflict, 'draft')}</div>
						<div>Household: {summarizeConflictSide(conflict, 'household')}</div>
					</li>
				{/each}
			</ul>
			<div class="editor-alert-actions">
				<button
					class="secondary"
					type="button"
					disabled={uploading}
					onclick={() =>
						void submitDraft({
							prefer: 'household',
							...(activeRemoval ? { resave: true } : {})
						})}
				>
					Use household values
				</button>
				<button
					class="primary"
					type="button"
					disabled={uploading}
					onclick={() =>
						void submitDraft({
							prefer: 'draft',
							...(activeRemoval ? { resave: true } : {})
						})}
				>
					<Check size={18} />Keep my draft
				</button>
			</div>
		</section>
	{:else if activeRemoval}
		<section class="editor-alert" role="alert" bind:this={alertBox}>
			<strong>
				{activeRemoval === 'deleted'
					? 'A household member deleted this recipe'
					: 'A household member unsaved this recipe'}
			</strong>
			<p>
				{activeRemoval === 'deleted'
					? 'This recipe was removed from your household while you were editing. Your draft and cover photo are still here — re-save to keep it, or discard your draft.'
					: 'This recipe was removed from your saved collection while you were editing. Your draft and cover photo are still here — re-save to keep it, or discard your draft.'}
			</p>
			<div class="editor-alert-actions">
				<button class="secondary" type="button" onclick={cancel}>Discard draft</button>
				<button
					class="primary"
					type="button"
					disabled={uploading}
					onclick={() => void submitDraft({ resave: true })}
				>
					<Check size={18} />Re-save recipe
				</button>
			</div>
		</section>
	{/if}
	<form
		novalidate
		bind:this={formEl}
		onsubmit={saveDraft}
		oninput={() => (confirmingDiscard = false)}
	>
		<div class="draft-summary">
			<FormField id="editor-title" class="draft-title" label="Title" error={validation.title}>
				{#snippet children(field)}
					<input bind:value={draft.title} maxlength="200" {...field} />
				{/snippet}
			</FormField>
			<FormField id="editor-prep-time" label="Prep time (minutes)" error={validation.prepTime}>
				{#snippet children(field)}
					<input
						type="number"
						bind:value={() => draft.prepTime, setPrepTime}
						min="0"
						max="100000"
						step="1"
						placeholder="Optional"
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField id="editor-cook-time" label="Cook time (minutes)" error={validation.cookTime}>
				{#snippet children(field)}
					<input
						type="number"
						bind:value={() => draft.cookTime, setCookTime}
						min="0"
						max="100000"
						step="1"
						placeholder="Optional"
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField
				id="editor-time"
				label="Total time (minutes)"
				help={formatAutoSyncedTotalTimeHelp(draft, hasCustomHigherTotal)}
				error={validation.time}
			>
				{#snippet children(field)}
					<input
						type="number"
						bind:value={() => draft.time, setTotalTime}
						min="1"
						max="100000"
						step="1"
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField id="editor-servings" label="Servings" error={validation.servings}>
				{#snippet children(field)}
					<input
						type="number"
						bind:value={draft.servings}
						min="1"
						max="10000"
						step="1"
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField id="editor-cuisine" label="Cuisine" error={validation.cuisine}>
				{#snippet children(field)}
					<input bind:value={draft.cuisine} maxlength="100" {...field} />
				{/snippet}
			</FormField>
			<FormField id="editor-difficulty" label="Difficulty" error={validation.difficulty}>
				{#snippet children(field)}
					<input bind:value={draft.difficulty} maxlength="80" {...field} />
				{/snippet}
			</FormField>
			<FormField
				id="editor-description"
				class="full-field"
				label="Description"
				error={validation.description}
			>
				{#snippet children(field)}
					<textarea bind:value={draft.description} maxlength="10000" rows="2" {...field}></textarea>
				{/snippet}
			</FormField>
			<div
				class="full-field cover-picker"
				{@attach fromAction(recipeCover, () => ({
					id: draft.id,
					title: draft.title,
					tags: draft.tags,
					image: draft.image
				}))}
			>
				<img src={draft.image || recipePlaceholder(draft)} alt="Recipe cover preview" />
				{#if canUploadCover}<input
						hidden
						type="file"
						accept="image/jpeg,image/png,image/webp"
						bind:this={photoInput}
						onchange={uploadCover}
						disabled={uploading}
					/>
					<button
						type="button"
						class="secondary"
						aria-describedby="editor-cover-help"
						aria-busy={uploading}
						{@attach fromAction(busyAction, () => uploading)}
						onclick={() => {
							if (!uploading) photoInput?.click();
						}}
					>
						{uploading ? 'Uploading…' : 'Upload cover photo'}
					</button>{/if}
				{#if draft.image}<button
						type="button"
						class="text-button"
						{@attach fromAction(busyAction, () => uploading)}
						{@attach fromAction(focusHandoff, () => ({
							within: '.cover-picker',
							target: 'button',
							fallback: 'input[placeholder^="https://"], #recipe-editor-title'
						}))}
						onclick={() => {
							if (uploading) return;
							confirmingDiscard = false;
							draft.image = '';
						}}
					>
						Remove cover
					</button>{/if}
				<p class="muted" id="editor-cover-help">
					{canUploadCover
						? 'JPG, PNG, or WebP up to 10 MB. Photos are resized and shared with your household.'
						: 'Paste a public HTTPS image link below, or sign in while online to upload a cover photo.'}
				</p>
			</div>
			{#if !COVER_PATH.test(draft.image)}<FormField
					id="editor-image"
					class="full-field"
					label="Image URL"
					help="Optional public HTTPS image URL."
					error={validation.image}
				>
					{#snippet children(field)}
						<input
							bind:value={draft.image}
							maxlength="4000"
							type="text"
							placeholder="https://… (optional)"
							disabled={uploading}
							{...field}
						/>
					{/snippet}
				</FormField>{/if}
			<FormField
				id="editor-source-name"
				class="full-field"
				label="Source"
				error={validation.sourceName}
			>
				{#snippet children(field)}
					<input
						bind:value={draft.sourceName}
						maxlength="200"
						placeholder="Cookbook, author, or family member (optional)"
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField
				id="editor-source"
				class="full-field"
				label="Source link"
				help="Optional public HTTPS link to the original recipe."
				error={validation.source}
			>
				{#snippet children(field)}
					<input
						bind:value={draft.source}
						maxlength="4000"
						type="text"
						placeholder="https://… (optional)"
						{...field}
					/>
				{/snippet}
			</FormField>
			<FormField
				id="editor-tags"
				class="full-field"
				label="Tags"
				help="Separate tags with commas (up to 30 tags), or pick from household tags below."
				error={validation.tags}
			>
				{#snippet children(field)}
					<input
						bind:value={tagsText}
						maxlength="3029"
						placeholder="weeknight, vegetarian"
						{...field}
					/>
				{/snippet}
			</FormField>
			{#if editorTagPickerOptions.length > 0 || parsedEditorTags.length > 0}<div
					class="full-field draft-tag-assist"
				>
					{#if editorTagPickerOptions.length > 0}<div class="draft-tag-picker">
							<SearchPicker
								id="editor-tag-picker"
								compact
								queryMode
								label="Search household tags"
								placeholder="Search household tags…"
								emptyMessage="No matching household tags. Type in Tags above to add a new one."
								options={editorTagPickerOptions}
								onselect={handleEditorTagPick}
							/>
						</div>{/if}
					{#if parsedEditorTags.length > 0}<div
							class="draft-tag-chips"
							role="group"
							aria-label="Applied tags"
						>
							{#each parsedEditorTags as tag (tag)}<button
									type="button"
									class="draft-tag-chip applied"
									aria-label={formatRemoveDraftTagLabel(tag)}
									{@attach fromAction(focusHandoff, () => ({
										row: '.draft-tag-chip',
										target: '.draft-tag-chip',
										within: '.draft-tag-assist',
										fallback: '#editor-tags'
									}))}
									onclick={() => toggleEditorTag(tag)}
								>
									<span>{tag}</span><X size={13} aria-hidden="true" />
								</button>{/each}
						</div>{/if}
					{#if suggestedEditorTags.length > 0}<div
							class="draft-tag-chips"
							role="group"
							aria-label="Suggested household tags"
						>
							{#each suggestedEditorTags as tag (tag)}<button
									type="button"
									class="draft-tag-chip suggestion"
									disabled={parsedEditorTags.length >= MAX_DRAFT_UI_TAGS}
									aria-label={formatAddDraftTagLabel(tag)}
									{@attach fromAction(focusHandoff, () => ({
										row: '.draft-tag-chip',
										target: '.draft-tag-chip',
										within: '.draft-tag-assist',
										fallback: '#editor-tags'
									}))}
									onclick={() => toggleEditorTag(tag)}
								>
									<Plus size={13} aria-hidden="true" /><span>{tag}</span>
								</button>{/each}
						</div>{/if}
				</div>{/if}
		</div>
		<div class="draft-section-heading">
			<h3>Ingredients</h3>
			<button
				class="text-button"
				type="button"
				aria-label={DRAFT_ADD_INGREDIENT_LABEL}
				disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
				onclick={() => void addIngredient()}
			>
				<Plus size={17} />Add
			</button>
		</div>
		<details class="import-notes" bind:open={pasteIngredientsOpen}>
			<summary>Paste ingredient lines</summary>
			<FormField
				id="editor-paste-ingredients"
				label="Ingredient lines"
				help="One per line or comma-separated, such as 1/2 cup olive oil."
				error={pasteIngredientsError}
			>
				{#snippet children(field)}
					<textarea
						bind:this={pasteIngredientsEl}
						bind:value={pasteIngredientsText}
						oninput={() => (pasteIngredientsError = '')}
						maxlength="20000"
						rows="3"
						placeholder={'1/2 cup olive oil\n2 cloves garlic'}
						{...field}></textarea>
				{/snippet}
			</FormField>
			<div class="paste-ingredients-actions">
				<button
					class="secondary"
					type="button"
					disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
					onclick={() => void addPastedIngredients()}
				>
					Add ingredients
				</button>
			</div>
		</details>
		{#if validation.ingredientsList}<p class="error" id="editor-ingredients-error">
				{validation.ingredientsList}
			</p>{/if}
		<div class="draft-ingredients">
			{#each draft.ingredients as item, i}{const rowError = $derived(
					validation.ingredients[i]
				)}{const nameAria = $derived(
					fieldAria(`editor-ingredient-${i}-name`, {
						error: rowError?.name
					})
				)}{const qtyAria = $derived(
					fieldAria(`editor-ingredient-${i}-quantity`, {
						error: rowError?.quantity
					})
				)}{const unitAria = $derived(
					fieldAria(`editor-ingredient-${i}-unit`, {
						error: rowError?.unit
					})
				)}{const noteAria = $derived(
					fieldAria(`editor-ingredient-${i}-note`, {
						error: rowError?.note
					})
				)}{const sectionAria = $derived(
					fieldAria(`editor-ingredient-${i}-section`, {
						error: rowError?.section
					})
				)}
				<div class="draft-ingredient">
					<input
						class="ingredient-name"
						aria-label={`Ingredient ${i + 1}`}
						bind:value={item.name}
						onpaste={(event) => void handleIngredientNamePaste(event, i)}
						maxlength="100"
						placeholder="Ingredient"
						{...nameAria.props}
					/>
					<input
						class="ingredient-quantity"
						aria-label={`Quantity for ingredient ${i + 1}`}
						type="text"
						value={quantityInputs[i] ?? ''}
						oninput={(event) => updateIngredientQuantity(i, event.currentTarget.value)}
						onblur={() => normalizeIngredientQuantity(i)}
						placeholder="Qty"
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
					<input
						class="ingredient-note"
						aria-label={`Note for ingredient ${i + 1}`}
						value={item.note ?? ''}
						oninput={(e) => updateIngredientNote(i, e.currentTarget.value)}
						maxlength="200"
						placeholder="Note (optional, e.g. 15-ounce, drained)"
						{...noteAria.props}
					/>
					<input
						class="ingredient-section"
						aria-label={`Section for ingredient ${i + 1}`}
						value={item.section ?? ''}
						oninput={(e) => updateIngredientSection(i, e.currentTarget.value)}
						maxlength="100"
						placeholder="Section (optional, e.g. Dough)"
						{...sectionAria.props}
					/>
					<div class="draft-row-actions">
						<button
							class="icon-button"
							type="button"
							aria-label={`Move ingredient ${i + 1} up`}
							disabled={i === 0}
							onclick={() => void moveIngredient(i, -1)}
						>
							<ArrowUp size={17} />
						</button>
						<button
							class="icon-button"
							type="button"
							aria-label={`Move ingredient ${i + 1} down`}
							disabled={i === draft.ingredients.length - 1}
							onclick={() => void moveIngredient(i, 1)}
						>
							<ArrowDown size={17} />
						</button>
						<button
							class="icon-button"
							type="button"
							aria-label={`Insert below ingredient ${i + 1}`}
							disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
							onclick={() => void addIngredient(i)}
						>
							<Plus size={17} />
						</button>
						<button
							class="icon-button"
							type="button"
							aria-label={`Remove ingredient ${i + 1}`}
							onclick={() => void removeIngredient(i)}
						>
							<X size={18} />
						</button>
					</div>
				</div>
				{#if rowError?.name}<p class="error draft-row-error" id={nameAria.errorId}>
						{rowError.name}
					</p>{/if}{#if rowError?.quantity}<p class="error draft-row-error" id={qtyAria.errorId}>
						{rowError.quantity}
					</p>{/if}{#if rowError?.unit}<p class="error draft-row-error" id={unitAria.errorId}>
						{rowError.unit}
					</p>{/if}{#if rowError?.note}<p class="error draft-row-error" id={noteAria.errorId}>
						{rowError.note}
					</p>{/if}{#if rowError?.section}<p class="error draft-row-error" id={sectionAria.errorId}>
						{rowError.section}
					</p>{/if}{/each}
		</div>
		<button
			class="secondary draft-list-add"
			type="button"
			aria-label={DRAFT_ADD_INGREDIENT_ROW_LABEL}
			disabled={draft.ingredients.length >= MAX_DRAFT_INGREDIENTS}
			onclick={() => void addIngredient()}
		>
			<Plus size={17} />Add ingredient
		</button>
		<div class="draft-section-heading">
			<h3>Steps</h3>
			<button
				class="text-button"
				type="button"
				aria-label={DRAFT_ADD_STEP_LABEL}
				disabled={draft.steps.length >= MAX_DRAFT_STEPS}
				onclick={() => void addStep()}
			>
				<Plus size={17} />Add
			</button>
		</div>
		<details class="import-notes" bind:open={pasteStepsOpen}>
			<summary>Paste steps</summary>
			<FormField
				id="editor-paste-steps"
				label="Cooking steps"
				help="One step per line; section headings and leading step numbers are stripped automatically."
				error={pasteStepsError}
			>
				{#snippet children(field)}
					<textarea
						bind:this={pasteStepsEl}
						bind:value={pasteStepsText}
						oninput={() => (pasteStepsError = '')}
						maxlength="20000"
						rows="4"
						placeholder={'1. Whisk dry ingredients together.\n2. Fold in wet ingredients until smooth.'}
						{...field}></textarea>
				{/snippet}
			</FormField>
			<div class="paste-steps-actions">
				<button
					class="secondary"
					type="button"
					disabled={draft.steps.length >= MAX_DRAFT_STEPS}
					onclick={() => void commitPastedSteps()}
				>
					Add steps
				</button>
			</div>
		</details>
		{#if validation.stepsList}<p class="error" id="editor-steps-error">
				{validation.stepsList}
			</p>{/if}
		<div class="draft-steps">
			{#each draft.steps as _, i}{const stepError = $derived(
					validation.steps[i] || ''
				)}{const stepAria = $derived(
					fieldAria(`editor-step-${i}`, { error: stepError })
				)}{const stepSectionError = $derived(
					validation.stepSections[i] || ''
				)}{const stepSectionAria = $derived(
					fieldAria(`editor-step-${i}-section`, { error: stepSectionError })
				)}
				<div class="draft-step">
					<span>{i + 1}</span><input
						class="step-section"
						aria-label={`Section for step ${i + 1}`}
						value={draft.stepSections?.[i] ?? ''}
						oninput={(e) => updateStepSection(i, e.currentTarget.value)}
						maxlength="100"
						placeholder="Step section (optional, e.g. Simmer)"
						{...stepSectionAria.props}
					/><textarea
						aria-label={`Step ${i + 1}`}
						bind:value={draft.steps[i]}
						onpaste={(event) => void handleStepPaste(event, i)}
						maxlength="10000"
						rows="2"
						{...stepAria.props}></textarea>
					<div class="draft-row-actions">
						<button
							class="icon-button"
							type="button"
							aria-label={`Move step ${i + 1} up`}
							disabled={i === 0}
							onclick={() => void moveStep(i, -1)}
						>
							<ArrowUp size={17} />
						</button>
						<button
							class="icon-button"
							type="button"
							aria-label={`Move step ${i + 1} down`}
							disabled={i === draft.steps.length - 1}
							onclick={() => void moveStep(i, 1)}
						>
							<ArrowDown size={17} />
						</button>
						<button
							class="icon-button"
							type="button"
							aria-label={`Insert below step ${i + 1}`}
							disabled={draft.steps.length >= MAX_DRAFT_STEPS}
							onclick={() => void addStep(i)}
						>
							<Plus size={17} />
						</button>
						<button
							class="icon-button"
							type="button"
							aria-label={`Remove step ${i + 1}`}
							onclick={() => void removeStep(i)}
						>
							<X size={18} />
						</button>
					</div>
				</div>
				{#if stepSectionError}<p class="error draft-row-error" id={stepSectionAria.errorId}>
						{stepSectionError}
					</p>{/if}{#if stepError}<p class="error draft-row-error" id={stepAria.errorId}>
						{stepError}
					</p>{/if}{/each}
		</div>
		<button
			class="secondary draft-list-add"
			type="button"
			aria-label={DRAFT_ADD_STEP_ROW_LABEL}
			disabled={draft.steps.length >= MAX_DRAFT_STEPS}
			onclick={() => void addStep()}
		>
			<Plus size={17} />Add step
		</button>
		<details class="import-notes" bind:open={nutritionOpen}>
			<summary>Nutrition estimates</summary>
			<p id="editor-nutrition-help">
				Estimated values per serving. Ingredient or serving changes will mark these values as stale.
			</p>
			<div class="draft-summary">
				{#each NUTRITION_FIELDS as [key, label]}<FormField
						id={`editor-nutrition-${key}`}
						{label}
						helpIds={['editor-nutrition-help']}
						error={validation.nutrition[key] || ''}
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
		{#if uploadError || pasteIngredientsError || pasteStepsError || validation.summary}<p
				class="error"
				role="alert"
				bind:this={errorBox}
			>
				{uploadError || pasteIngredientsError || pasteStepsError || validation.summary}
			</p>{/if}
		<div class={['draft-footer', { 'confirming-discard': confirmingDiscard }]}>
			{#if confirmingDiscard}
				<p class="discard-prompt" role="status">Discard unsaved changes?</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepEditingButton}
						onclick={() => void keepEditing()}
					>
						Keep editing
					</button>
					<button class="primary danger-button" type="button" onclick={abortAndCancel}>
						Discard changes
					</button>
				</div>
			{:else}
				{#if uploading}
					<button
						class="secondary"
						type="button"
						{@attach fromAction(focusHandoff, () => ({
							within: '.draft-footer',
							target: 'button[type="submit"]',
							fallback: '#recipe-editor-title'
						}))}
						onclick={cancelCoverUpload}
					>
						Cancel upload
					</button>
				{:else}
					<button
						class="secondary"
						type="button"
						bind:this={cancelButton}
						onclick={() => void requestCancel()}
					>
						Cancel
					</button>
				{/if}
				<button
					class="primary"
					type="submit"
					aria-busy={uploading}
					{@attach fromAction(busyAction, () => uploading)}
				>
					<Check size={18} />{uploading
						? 'Uploading cover…'
						: mode === 'create'
							? 'Save recipe'
							: 'Save changes'}
				</button>
			{/if}
		</div>
	</form>
	<StatusRegion modal />
</ModalDialog>

<style>
	.editor-alert {
		padding: 14px 16px;
		margin: 0 0 18px;
		background: var(--wash);
		border: 1px solid var(--line);
		border-left: 3px solid var(--green);
		font-size: 14px;
	}
	.editor-alert strong {
		display: block;
		font-size: 15px;
		margin-bottom: 4px;
	}
	.editor-alert p {
		color: var(--muted);
		font-size: 14px;
		line-height: 1.6;
	}
	.editor-alert ul {
		margin: 10px 0 0;
		padding-inline-start: 18px;
		max-height: 14rem;
		overflow: auto;
	}
	.editor-alert li {
		padding-block: 4px;
		overflow-wrap: anywhere;
	}
	.editor-alert-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 12px;
	}
	.editor-alert-actions button {
		min-height: 44px;
	}
	.cover-picker img {
		width: 100%;
		height: 180px;
		object-fit: cover;
		border-radius: 12px;
		margin-bottom: 12px;
	}
	.cover-picker p {
		font-size: 13px;
		margin-top: 10px;
	}
	.paste-ingredients-actions,
	.paste-steps-actions {
		margin-bottom: 16px;
	}
	.import-notes :global(p.error) {
		color: var(--danger-ink);
	}
	#recipe-editor-title {
		margin-right: 44px;
	}
	.draft-summary :global(.full-field) {
		grid-column: 1 / -1;
	}
	@media (max-width: 650px) {
		:global(.flavor-dialog.wide.recipe-editor-dialog) {
			padding: 48px 16px max(20px, env(safe-area-inset-bottom));
		}
		.editor-alert-actions button {
			width: 100%;
		}
	}
	@media (max-height: 500px) {
		:global(.flavor-dialog.wide.recipe-editor-dialog),
		.recipe-editor-dialog {
			padding: 20px 16px 20px;
		}
	}
</style>

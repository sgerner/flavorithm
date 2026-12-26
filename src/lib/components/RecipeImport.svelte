<script module lang="ts">
	export { emptyImportSession, type ImportSession } from '#lib/import-session.ts';
</script>

<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { onDestroy, tick, untrack } from 'svelte';
	import {
		ArrowDown,
		ArrowUp,
		Bookmark,
		Camera,
		Copy,
		Mic,
		Plus,
		Settings,
		X,
		Check,
		ChevronLeft
	} from '@lucide/svelte';
	import {
		COVER_PATH,
		createCoverAbortController,
		isCoverUploadAbortError,
		prepareAIPhoto,
		prepareCover,
		prepareCoverFromDataUrl,
		uploadCoverBlob
	} from '#lib/cover-upload.ts';
	import { identityHeaders, type TabIdentity } from '#lib/identity-headers.ts';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import {
		emptyRecipeDraftValidation,
		fieldAria,
		focusFirstInvalid,
		validateRecipeDraftFields,
		validateRecipeLink
	} from '#lib/form-validation.ts';
	import {
		applyPreparedImportDraft,
		buildImportBookmarkletHref,
		clearImportSourceInPlace,
		clearSessionImportClip,
		emptyImportSession,
		isReviewingImportDraft,
		MAX_IMPORT_ADJUSTMENTS_LENGTH,
		snapshotImportForCaptureUndo,
		type ImportSession,
		type PreparedImportDraftApplication
	} from '#lib/import-session.ts';
	import { revealMotion } from '#lib/motion.ts';
	import { recipeCover, recipePlaceholder } from '#lib/recipe-cover.ts';
	import {
		applyPastedIngredientLines,
		applyPastedSteps,
		buildDraftTagPickerOptions,
		createDraftBaseline,
		createDraftTimeSyncState,
		DRAFT_ADD_INGREDIENT_LABEL,
		DRAFT_ADD_INGREDIENT_ROW_LABEL,
		DRAFT_ADD_STEP_LABEL,
		DRAFT_ADD_STEP_ROW_LABEL,
		findMatchingSavedRecipe,
		formatAddDraftTagLabel,
		formatAutoSyncedTotalTimeHelp,
		formatDraftQuantityInput,
		formatRemoveDraftTagLabel,
		hasIngredientsOrServingsChanged,
		hasNutritionChanged,
		insertDraftItem,
		insertDraftStep,
		isPublicHttpsUrl,
		listSuggestedDraftTags,
		MAX_DRAFT_INGREDIENTS,
		MAX_DRAFT_STEPS,
		MAX_DRAFT_UI_TAGS,
		MAX_RECIPE_SOURCE_NAME_LENGTH,
		MAX_SERVINGS,
		moveDraftItem,
		moveDraftStep,
		NUTRITION_FIELDS,
		parseDraftIngredientQuantity,
		parseDraftTags,
		recordManualDraftTotalTime,
		removeDraftStep,
		setDraftStepSection,
		shouldOpenDraftNutrition,
		syncDraftTimeFromSubTimes,
		toggleDraftTagList,
		validateRecipeDraft,
		type SavedRecipeLookupItem
	} from '#lib/recipe-draft.ts';
	import SearchPicker from '#lib/components/SearchPicker.svelte';
	import {
		extractRecipeUrlFromText,
		hasOnlyAttributedSourceUrl,
		parseStructuredRecipeText
	} from '#lib/recipe-scraper.ts';
	import type { Recipe } from '#lib/types.ts';
	import FormField from './FormField.svelte';
	let {
		session = $bindable(),
		visionSupported = true,
		owner = '',
		capture,
		save,
		dictate,
		clearVoice,
		openSettings,
		notify,
		voiceBusy = false,
		voiceBlocking = voiceBusy,
		voiceRetained = false,
		stopVoice,
		onedit,
		scanBusy = false,
		canUploadCover = false,
		householdTags = [],
		savedRecipes = [],
		openSavedRecipe,
		identity = null,
		signedIn = canUploadCover || Boolean(owner && owner !== 'guest'),
		close,
		autoCapture = false,
		onconsumeautocapture,
		onbacktosearch,
		onclearclip,
		bookmarkletOrigin = typeof window !== 'undefined' ? (window.location?.origin ?? '') : ''
	}: {
		session: ImportSession;
		visionSupported?: boolean;
		owner?: string;
		capture: (
			input: { url?: string; prompt: string; adjustments?: string; image?: string },
			signal: AbortSignal
		) => Promise<{ recipe: Recipe; assumptions: string[] } | null>;
		save: (recipe: Recipe) => void;
		dictate: () => void;
		clearVoice?: () => void;
		openSettings?: () => void;
		notify?: (message: string, undo?: () => boolean | void) => void;
		voiceBusy?: boolean;
		voiceBlocking?: boolean;
		voiceRetained?: boolean;
		stopVoice?: () => void;
		onedit?: () => void;
		scanBusy?: boolean;
		canUploadCover?: boolean;
		householdTags?: string[];
		savedRecipes?: readonly SavedRecipeLookupItem[];
		openSavedRecipe?: (recipeId: string) => void;
		identity?: TabIdentity | null;
		signedIn?: boolean;
		close?: () => void;
		autoCapture?: boolean;
		onconsumeautocapture?: () => void;
		onbacktosearch?: () => void;
		onclearclip?: () => void;
		bookmarkletOrigin?: string;
	} = $props();
	type ImportFooterConfirmation = 'discard' | 'close' | 'offline-cover' | 'open-saved' | null;
	const STANDALONE_LINK_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;
	let busy = $state(false);
	let reading = $state(false);
	let uploadingCover = $state(false);
	let confirmingAction = $state<ImportFooterConfirmation>(null);
	let pendingOpenSavedRecipeId = $state<string | null>(null);
	let retryAvailable = $state(false);
	let needsAISettings = $state(false);
	let error = $state('');
	let dropUrlError = $state('');
	let captureSubmitted = $state(false);
	let draftSubmitted = $state(false);
	let bookmarkletHref = $derived(buildImportBookmarkletHref(bookmarkletOrigin));
	let bookmarkletStatus = $state('');
	let bookmarkletCopied = $state(false);
	let bookmarkletStatusTimer: ReturnType<typeof setTimeout> | undefined;
	function setBookmarkletFeedback(message: string, copied: boolean) {
		clearTimeout(bookmarkletStatusTimer);
		bookmarkletStatus = message;
		bookmarkletCopied = copied;
		bookmarkletStatusTimer = setTimeout(() => {
			if (!alive) return;
			bookmarkletCopied = false;
		}, 3000);
	}
	async function copyBookmarklet(fromLinkClick = false) {
		if (!bookmarkletHref) return;
		const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
		if (clipboard && typeof clipboard.writeText === 'function') {
			try {
				await clipboard.writeText(bookmarkletHref);
				if (!alive) return;
				setBookmarkletFeedback(
					fromLinkClick
						? 'Bookmarklet copied. Drag Save to Flavorithm to your bookmarks bar or paste it as a new bookmark URL.'
						: 'Bookmarklet copied. Create a new bookmark and paste it as the URL.',
					true
				);
				return;
			} catch {
				// Fall through to usage guidance when clipboard access is blocked.
			}
		}
		if (!alive) return;
		setBookmarkletFeedback(
			'Drag Save to Flavorithm to your bookmarks bar, or right-click it and copy the link address to add a bookmark.',
			false
		);
	}
	function handleBookmarkletClick(event: MouseEvent) {
		event.preventDefault();
		void copyBookmarklet(true);
	}
	if (untrack(() => session.draft !== null && session.baseline === null)) {
		session.baseline = untrack(() => createDraftBaseline(session.draft!));
	}
	function shouldOpenDraftMoreDetails(target: ImportSession, showPhotoCover: boolean): boolean {
		return Boolean(showPhotoCover && target.draft && target.photo && !target.skipPhotoCover);
	}
	let moreDetailsOpen = $state(
		untrack(() => shouldOpenDraftMoreDetails(session, canUploadCover || signedIn))
	);
	let pasteIngredientsOpen = $state(false);
	let pasteIngredientsText = $state('');
	let pasteIngredientsError = $state('');
	let pasteStepsOpen = $state(false);
	let pasteStepsText = $state('');
	let pasteStepsError = $state('');
	let tagsText = $state(untrack(() => (session.draft ? session.draft.tags.join(', ') : '')));
	const initialTimeSync = untrack(() => createDraftTimeSyncState(session.draft));
	let fallbackTotalTime = $state(initialTimeSync.fallbackTime);
	let hasCustomHigherTotal = $state(initialTimeSync.hasCustomHigherTotal);
	let quantityInputs = $state(
		untrack(() =>
			session.draft
				? session.draft.ingredients.map((item) => formatDraftQuantityInput(item.quantity))
				: []
		)
	);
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
	let photoInput = $state<HTMLInputElement>();
	let coverInput = $state<HTMLInputElement>();
	let pasteIngredientsEl = $state<HTMLTextAreaElement>();
	let pasteStepsEl = $state<HTMLTextAreaElement>();
	let heading = $state<HTMLHeadingElement>();
	let captureFormEl = $state<HTMLFormElement>();
	let draftFormEl = $state<HTMLFormElement>();
	let keepEditingButton = $state<HTMLButtonElement>();
	let keepDraftButton = $state<HTMLButtonElement>();
	let discardTriggerButton = $state<HTMLButtonElement>();
	let saveSubmitButton = $state<HTMLButtonElement>();
	let captureSubmitButton = $state<HTMLButtonElement>();
	let standaloneTextLink = $derived.by(() => {
		if (session.url.trim() || session.photo) return '';
		const trimmed = session.text.trim();
		if (!trimmed) return '';
		if (STANDALONE_LINK_PATTERN.test(trimmed)) return trimmed;
		if (hasOnlyAttributedSourceUrl(trimmed) || parseStructuredRecipeText(trimmed)) return '';
		const extracted = extractRecipeUrlFromText(trimmed);
		return !extracted.hasUnsupportedScheme && extracted.urlCount === 1 && extracted.url
			? extracted.url
			: '';
	});
	let captureDuplicateMatch = $derived.by(() => {
		const candidateUrl = session.url.trim() || standaloneTextLink;
		return candidateUrl ? findMatchingSavedRecipe(savedRecipes, { url: candidateUrl }) : null;
	});
	let draftDuplicateMatch = $derived.by(() =>
		session.draft
			? findMatchingSavedRecipe(savedRecipes, {
					url: session.draft.source,
					title: session.draft.title
				})
			: null
	);
	let urlError = $derived(
		(captureSubmitted ? validateRecipeLink(session.url) : '') || dropUrlError
	);
	let textError = $derived(
		captureSubmitted && standaloneTextLink ? validateRecipeLink(standaloneTextLink) : ''
	);
	let draftValidation = $derived(
		draftSubmitted && session.draft
			? validateRecipeDraftFields(session.draft, {
					tagsText,
					checkImage: true,
					coverPathPattern: COVER_PATH
				})
			: emptyRecipeDraftValidation()
	);
	let parsedImportTags = $derived(parseDraftTags(tagsText, householdTags));
	let importTagPickerOptions = $derived(
		buildDraftTagPickerOptions(householdTags, parsedImportTags)
	);
	let suggestedImportTags = $derived(listSuggestedDraftTags(householdTags, parsedImportTags, 10));
	function toggleImportTag(tag: string) {
		confirmingAction = null;
		const next = toggleDraftTagList(parsedImportTags, tag, householdTags);
		updateTagsText(next.join(', '));
	}
	function handleImportTagPick(optionId: string) {
		if (!optionId.startsWith('tag:')) return;
		toggleImportTag(optionId.slice(4));
	}
	let promotingPhotoCover = $derived(
		Boolean(
			canUploadCover &&
			session.draft &&
			!session.draft.image.trim() &&
			session.photo &&
			!session.skipPhotoCover
		)
	);
	let offlinePhotoCoverBlocked = $derived(
		Boolean(
			!canUploadCover &&
			signedIn &&
			session.draft &&
			!session.draft.image.trim() &&
			session.photo &&
			!session.skipPhotoCover
		)
	);
	let showingSessionPhotoCover = $derived(promotingPhotoCover || offlinePhotoCoverBlocked);
	let showLinkFallbackHelp = $derived.by(() => {
		if (!error || !visionSupported || visionBlocked) return false;
		const trimmedUrl = session.url.trim();
		if (trimmedUrl) return !validateRecipeLink(trimmedUrl);
		const trimmedText = session.text.trim();
		if (!trimmedText) return false;
		if (STANDALONE_LINK_PATTERN.test(trimmedText)) return !validateRecipeLink(trimmedText);
		if (hasOnlyAttributedSourceUrl(trimmedText) || parseStructuredRecipeText(trimmedText))
			return false;
		const extracted = extractRecipeUrlFromText(trimmedText);
		return (
			!extracted.hasUnsupportedScheme &&
			extracted.urlCount === 1 &&
			Boolean(extracted.url) &&
			!validateRecipeLink(extracted.url!)
		);
	});
	let showSettingsRecovery = $derived(
		Boolean(error && (needsAISettings || /connect a (?:personal )?model in settings/i.test(error)))
	);
	function syncDraftInputs(nextDraft: Recipe | null) {
		tagsText = nextDraft ? nextDraft.tags.join(', ') : '';
		const nextTimeSync = createDraftTimeSyncState(nextDraft);
		fallbackTotalTime = nextTimeSync.fallbackTime;
		hasCustomHigherTotal = nextTimeSync.hasCustomHigherTotal;
		quantityInputs = nextDraft
			? nextDraft.ingredients.map((item) => formatDraftQuantityInput(item.quantity))
			: [];
		pasteIngredientsOpen = false;
		pasteIngredientsText = '';
		pasteIngredientsError = '';
		pasteStepsOpen = false;
		pasteStepsText = '';
		pasteStepsError = '';
	}
	function setPrepTime(value: number | undefined) {
		const draft = session.draft;
		if (!draft) return;
		draft.prepTime = value ?? undefined;
		hasCustomHigherTotal = syncDraftTimeFromSubTimes(draft, {
			fallbackTime: fallbackTotalTime,
			hasCustomHigherTotal
		});
	}
	function setCookTime(value: number | undefined) {
		const draft = session.draft;
		if (!draft) return;
		draft.cookTime = value ?? undefined;
		hasCustomHigherTotal = syncDraftTimeFromSubTimes(draft, {
			fallbackTime: fallbackTotalTime,
			hasCustomHigherTotal
		});
	}
	function setTotalTime(value: number) {
		const draft = session.draft;
		if (!draft) return;
		draft.time = value;
		const next = recordManualDraftTotalTime(draft, {
			fallbackTime: fallbackTotalTime,
			hasCustomHigherTotal
		});
		fallbackTotalTime = next.fallbackTime;
		hasCustomHigherTotal = next.hasCustomHigherTotal;
	}
	export function hasUnappliedInput(): boolean {
		if (busy || reading || uploadingCover) return true;
		if (pasteIngredientsText.trim() !== '') return true;
		if (pasteStepsText.trim() !== '') return true;
		if (session.draft) {
			if (tagsText !== session.draft.tags.join(', ')) return true;
			if (
				quantityInputs.length !== session.draft.ingredients.length ||
				session.draft.ingredients.some(
					(item, index) => (quantityInputs[index] ?? '') !== formatDraftQuantityInput(item.quantity)
				)
			) {
				return true;
			}
		}
		return false;
	}
	function hasUnappliedOpenSavedWork(): boolean {
		if (hasUnappliedInput()) return true;
		if (!isReviewingImportDraft(session)) {
			const trimmedText = session.text.trim();
			if (trimmedText && trimmedText !== standaloneTextLink) return true;
			if (session.adjustments?.trim()) return true;
			if (session.photo) return true;
			if (session.draft !== null) return true;
		} else if (session.draft && session.baseline) {
			if (
				hasIngredientsOrServingsChanged(session.draft, session.baseline) ||
				hasNutritionChanged(session.draft.nutrition, session.baseline.nutrition)
			) {
				return true;
			}
		}
		return false;
	}
	$effect(() => {
		if (confirmingAction === 'close' && !hasUnappliedInput()) {
			confirmingAction = null;
		}
		if (confirmingAction === 'offline-cover' && !offlinePhotoCoverBlocked) {
			confirmingAction = null;
		}
		if (
			confirmingAction === 'open-saved' &&
			(!pendingOpenSavedRecipeId || !hasUnappliedOpenSavedWork())
		) {
			confirmingAction = null;
			pendingOpenSavedRecipeId = null;
		}
	});
	async function requestOpenSavedRecipe(recipeId: string) {
		if (!openSavedRecipe || busy || reading || voiceBlocking || uploadingCover) return;
		if (!hasUnappliedOpenSavedWork()) {
			confirmingAction = null;
			pendingOpenSavedRecipeId = null;
			openSavedRecipe(recipeId);
			return;
		}
		pendingOpenSavedRecipeId = recipeId;
		confirmingAction = 'open-saved';
		await tick();
		if (!alive) return;
		keepEditingButton?.scrollIntoView({ block: 'nearest' });
		keepEditingButton?.focus({ preventScroll: true });
	}
	function confirmOpenSavedRecipe() {
		if (busy || reading || voiceBlocking || uploadingCover) return;
		const targetId = pendingOpenSavedRecipeId;
		confirmingAction = null;
		pendingOpenSavedRecipeId = null;
		if (!targetId) return;
		openSavedRecipe?.(targetId);
	}
	async function requestDiscard() {
		if (voiceBlocking || uploadingCover) return;
		pendingOpenSavedRecipeId = null;
		confirmingAction = 'discard';
		await tick();
		if (!alive) return;
		keepEditingButton?.scrollIntoView({ block: 'nearest' });
		keepEditingButton?.focus({ preventScroll: true });
	}
	export async function requestClose() {
		pendingOpenSavedRecipeId = null;
		if (!hasUnappliedInput()) {
			confirmingAction = null;
			clearPendingClip();
			close?.();
			return;
		}
		confirmingAction = 'close';
		await tick();
		if (!alive) return;
		keepEditingButton?.scrollIntoView({ block: 'nearest' });
		keepEditingButton?.focus({ preventScroll: true });
	}
	function clearPendingClip() {
		if (onclearclip) {
			onclearclip();
			return;
		}
		try {
			clearSessionImportClip(typeof window !== 'undefined' ? window.sessionStorage : null);
		} catch {
			// Ignore blocked or unavailable sessionStorage.
		}
	}
	function confirmClose() {
		if (uploadingCover) {
			cancelCoverUpload();
		}
		if (reading) {
			abortPhotoRead();
		}
		if (busy) {
			captureGeneration++;
			controller?.abort();
			controller = undefined;
			busy = false;
		}
		confirmingAction = null;
		pendingOpenSavedRecipeId = null;
		clearPendingClip();
		close?.();
	}
	async function keepEditing() {
		const previous = confirmingAction;
		confirmingAction = null;
		pendingOpenSavedRecipeId = null;
		await tick();
		if (!alive) return;
		if (previous === 'discard') {
			discardTriggerButton?.focus({ preventScroll: true });
			return;
		}
		if (pasteIngredientsText.trim() && pasteIngredientsOpen) {
			pasteIngredientsEl?.focus({ preventScroll: true });
			return;
		}
		if (pasteStepsText.trim() && pasteStepsOpen) {
			pasteStepsEl?.focus({ preventScroll: true });
			return;
		}
		if (isReviewingImportDraft(session)) {
			saveSubmitButton?.focus({ preventScroll: true });
			return;
		}
		captureSubmitButton?.focus({ preventScroll: true });
	}
	async function keepOfflineDraft() {
		confirmingAction = null;
		pendingOpenSavedRecipeId = null;
		await tick();
		if (!alive) return;
		saveSubmitButton?.focus({ preventScroll: true });
	}
	export function handleEscape(event?: {
		defaultPrevented?: boolean;
		repeat?: boolean;
		preventDefault?: () => void;
	}) {
		if (event?.defaultPrevented) return;
		event?.preventDefault?.();
		if (event?.repeat) return;
		if (confirmingAction === 'offline-cover') {
			void keepOfflineDraft();
			return;
		}
		if (confirmingAction === 'open-saved') {
			void keepEditing();
			return;
		}
		if (confirmingAction === 'discard') {
			discardDraft();
			return;
		}
		if (confirmingAction === 'close') {
			confirmClose();
			return;
		}
		void requestClose();
	}
	function updateTagsText(raw: string) {
		tagsText = raw;
		if (session.draft) {
			session.draft.tags = parseDraftTags(raw, householdTags);
		}
	}
	function updateIngredientQuantity(index: number, raw: string) {
		const draft = session.draft;
		if (!draft) return;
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
		const draft = session.draft;
		if (!draft) return;
		confirmingAction = null;
		const applied = applyPastedIngredientLines(draft.ingredients, pasteIngredientsText);
		if (!applied.ok) {
			pasteIngredientsError = applied.error;
			pasteIngredientsOpen = true;
			await tick();
			if (!alive) return;
			pasteIngredientsEl?.focus({ preventScroll: true });
			return;
		}
		draft.ingredients = applied.ingredients;
		quantityInputs = applied.ingredients.map((item) => formatDraftQuantityInput(item.quantity));
		pasteIngredientsText = '';
		pasteIngredientsError = '';
		pasteIngredientsOpen = false;
		await tick();
		if (!alive) return;
		const row =
			draftFormEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function handleIngredientNamePaste(event: ClipboardEvent, index: number) {
		const draft = session.draft;
		if (!draft) return;
		const text = event.clipboardData?.getData('text/plain') ?? '';
		if (!/[\r\n]/.test(text)) return;
		const applied = applyPastedIngredientLines(draft.ingredients, text, { replaceIndex: index });
		if (!applied.ok) return;
		event.preventDefault();
		draft.ingredients = applied.ingredients;
		quantityInputs = applied.ingredients.map((item) => formatDraftQuantityInput(item.quantity));
		await tick();
		if (!alive) return;
		const row =
			draftFormEl?.querySelectorAll<HTMLElement>('.draft-ingredient')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLInputElement>('.ingredient-name'));
	}
	async function commitPastedSteps() {
		const draft = session.draft;
		if (!draft) return;
		confirmingAction = null;
		const applied = applyPastedSteps(draft.steps, pasteStepsText, {
			stepSections: draft.stepSections ?? []
		});
		if (!applied.ok) {
			pasteStepsError = applied.error;
			pasteStepsOpen = true;
			await tick();
			if (!alive) return;
			pasteStepsEl?.focus({ preventScroll: true });
			return;
		}
		draft.steps = applied.steps;
		draft.stepSections = applied.stepSections;
		pasteStepsText = '';
		pasteStepsError = '';
		pasteStepsOpen = false;
		await tick();
		if (!alive) return;
		const row =
			draftFormEl?.querySelectorAll<HTMLElement>('.draft-step')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function handleStepPaste(event: ClipboardEvent, index: number) {
		const draft = session.draft;
		if (!draft) return;
		const text = event.clipboardData?.getData('text/plain') ?? '';
		if (!/[\r\n]/.test(text)) return;
		const applied = applyPastedSteps(draft.steps, text, {
			replaceIndex: index,
			stepSections: draft.stepSections ?? []
		});
		if (!applied.ok) return;
		event.preventDefault();
		draft.steps = applied.steps;
		draft.stepSections = applied.stepSections;
		await tick();
		if (!alive) return;
		const row =
			draftFormEl?.querySelectorAll<HTMLElement>('.draft-step')[applied.firstInsertedIndex];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	let coverController: AbortController | undefined;
	let coverGeneration = 0;
	function abortCoverUpload() {
		coverGeneration++;
		coverController?.abort();
		coverController = undefined;
		uploadingCover = false;
		if (coverInput) coverInput.value = '';
	}
	function cancelCoverUpload() {
		if (!uploadingCover) return;
		abortCoverUpload();
		error = '';
	}
	async function uploadCover(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		const targetSession = session;
		const targetDraft = session.draft;
		const startedOwner = owner;
		if (!canUploadCover || !file || !targetDraft || uploadingCover || voiceBlocking) {
			input.value = '';
			return;
		}
		const generation = ++coverGeneration;
		const currentController = createCoverAbortController();
		coverController = currentController;
		uploadingCover = true;
		confirmingAction = null;
		error = '';
		needsAISettings = false;
		try {
			const body = await prepareCover(file, currentController.signal);
			if (
				!alive ||
				generation !== coverGeneration ||
				currentController.signal.aborted ||
				session !== targetSession ||
				owner !== startedOwner
			)
				return;
			const image = await uploadCoverBlob(body, {
				signal: currentController.signal,
				fetchImpl: fetch,
				headers: identityHeaders(identity)
			});
			if (
				alive &&
				generation === coverGeneration &&
				!currentController.signal.aborted &&
				session === targetSession &&
				session.draft === targetDraft &&
				owner === startedOwner
			) {
				targetDraft.image = image;
				if (targetSession.photo) targetSession.skipPhotoCover = true;
			}
		} catch (cause) {
			if (
				alive &&
				generation === coverGeneration &&
				!currentController.signal.aborted &&
				!isCoverUploadAbortError(cause) &&
				session === targetSession &&
				session.draft === targetDraft &&
				owner === startedOwner
			) {
				error = cause instanceof Error ? cause.message : 'Could not read that photo.';
			}
		} finally {
			if (alive && generation === coverGeneration) {
				uploadingCover = false;
				coverController = undefined;
			}
			input.value = '';
		}
	}
	function removeCover() {
		if (uploadingCover || voiceBlocking) return;
		confirmingAction = null;
		if (session.photo) session.skipPhotoCover = true;
		if (session.draft) session.draft.image = '';
	}
	function scrollAndFocus(row: HTMLElement | undefined, control: HTMLElement | null | undefined) {
		row?.scrollIntoView({ block: 'nearest' });
		control?.scrollIntoView({ block: 'nearest' });
		control?.focus({ preventScroll: true });
	}
	async function addIngredient(afterIndex?: number) {
		const draft = session.draft;
		if (!draft) return;
		const after = afterIndex ?? draft.ingredients.length - 1;
		const inserted = insertDraftItem(
			draft.ingredients,
			after,
			{ name: '', quantity: 1, unit: 'piece' },
			MAX_DRAFT_INGREDIENTS
		);
		if (!inserted) return;
		const insertedQuantities = insertDraftItem(quantityInputs, after, '1', MAX_DRAFT_INGREDIENTS);
		draft.ingredients = inserted.items;
		if (insertedQuantities) quantityInputs = insertedQuantities.items;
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
		const movedQuantities = moveDraftItem(quantityInputs, index, direction);
		draft.ingredients = moved.items;
		if (movedQuantities) quantityInputs = movedQuantities.items;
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
		const inserted = insertDraftStep(
			draft.steps,
			draft.stepSections,
			afterIndex ?? draft.steps.length - 1,
			MAX_DRAFT_STEPS
		);
		if (!inserted) return;
		draft.steps = inserted.steps;
		draft.stepSections = inserted.stepSections;
		await tick();
		if (!alive) return;
		const row = draftFormEl?.querySelectorAll<HTMLElement>('.draft-step')[inserted.index];
		scrollAndFocus(row, row?.querySelector<HTMLTextAreaElement>('textarea'));
	}
	async function moveStep(index: number, direction: -1 | 1) {
		const draft = session.draft;
		if (!draft) return;
		const moved = moveDraftStep(draft.steps, draft.stepSections, index, direction);
		if (!moved) return;
		draft.steps = moved.steps;
		draft.stepSections = moved.stepSections;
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
		const removed = removeDraftStep(draft.steps, draft.stepSections, index);
		draft.steps = removed.steps;
		draft.stepSections = removed.stepSections;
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
	function updateIngredientNote(index: number, value: string) {
		const item = session.draft?.ingredients[index];
		if (!item) return;
		if (value) item.note = value;
		else delete item.note;
	}
	function updateIngredientSection(index: number, value: string) {
		const item = session.draft?.ingredients[index];
		if (!item) return;
		if (value) item.section = value;
		else delete item.section;
	}
	function updateStepSection(index: number, value: string) {
		const draft = session.draft;
		if (!draft) return;
		draft.stepSections = setDraftStepSection(draft.stepSections, draft.steps.length, index, value);
	}
	let controller: AbortController | undefined;
	let captureGeneration = 0;
	let photoController: AbortController | undefined;
	let photoGeneration = 0;
	let activeDraftUndo: PreparedImportDraftApplication | null = null;
	let alive = true;
	let observedSession = untrack(() => session);
	let observedDraft = untrack(() => session.draft);
	let autoCapturedSession: ImportSession | null = null;
	let observedOwner = untrack(() => owner);
	function abortPhotoRead() {
		photoGeneration++;
		photoController?.abort();
		photoController = undefined;
		reading = false;
		if (photoInput) photoInput.value = '';
	}
	function resetForSessionReplacement(nextSession: ImportSession) {
		observedSession = nextSession;
		autoCapturedSession = null;
		if (nextSession.draft !== null && nextSession.baseline === null) {
			nextSession.baseline = createDraftBaseline(nextSession.draft);
		}
		observedDraft = nextSession.draft;
		observedOwner = owner;
		activeDraftUndo?.invalidate();
		activeDraftUndo = null;
		captureGeneration++;
		controller?.abort();
		controller = undefined;
		abortPhotoRead();
		abortCoverUpload();
		busy = false;
		confirmingAction = null;
		pendingOpenSavedRecipeId = null;
		captureSubmitted = false;
		draftSubmitted = false;
		moreDetailsOpen = shouldOpenDraftMoreDetails(nextSession, canUploadCover || signedIn);
		syncDraftInputs(nextSession.draft);
		nutritionOpen = shouldOpenDraftNutrition(nextSession.draft, nextSession.baseline);
		visionBlocked = false;
		error = '';
		dropUrlError = '';
		needsAISettings = false;
		retryAvailable = false;
	}
	$effect(() => {
		if (session.draft !== null && session.baseline === null) {
			session.baseline = createDraftBaseline(session.draft);
		}
		if (session !== observedSession || owner !== observedOwner) {
			resetForSessionReplacement(session);
		} else if (session.draft !== observedDraft) {
			observedDraft = session.draft;
			syncDraftInputs(session.draft);
			nutritionOpen = shouldOpenDraftNutrition(session.draft, session.baseline);
		}
		if (!autoCapture) {
			autoCapturedSession = null;
		} else if (autoCapturedSession !== session && !isReviewingImportDraft(session)) {
			autoCapturedSession = session;
			untrack(() => {
				onconsumeautocapture?.();
				void runCapture();
			});
		}
	});
	onDestroy(() => {
		alive = false;
		clearTimeout(bookmarkletStatusTimer);
		captureGeneration++;
		controller?.abort();
		controller = undefined;
		abortPhotoRead();
		abortCoverUpload();
		busy = false;
	});

	function openPhotoPicker() {
		if (busy || reading || voiceBlocking) return;
		if (!visionSupported) {
			visionBlocked = true;
			needsAISettings = false;
			error = visionBlockedMessage;
			return;
		}
		stopVoice?.();
		photoInput?.click();
	}
	function clearSource() {
		if (busy || reading || voiceBlocking) return;
		stopVoice?.();
		clearVoice?.();
		activeDraftUndo?.invalidate();
		activeDraftUndo = null;
		clearImportSourceInPlace(session);
		clearPendingClip();
		visionBlocked = false;
		error = '';
		needsAISettings = false;
		captureSubmitted = false;
		draftSubmitted = false;
		moreDetailsOpen = false;
		nutritionOpen = shouldOpenDraftNutrition(session.draft, session.baseline);
		retryAvailable = false;
		if (photoInput) photoInput.value = '';
	}
	function discardDraft() {
		if (voiceBlocking) return;
		stopVoice?.();
		clearVoice?.();
		abortCoverUpload();
		confirmingAction = null;
		activeDraftUndo?.invalidate();
		activeDraftUndo = null;
		session = emptyImportSession();
		clearPendingClip();
		visionBlocked = false;
		error = '';
		needsAISettings = false;
		captureSubmitted = false;
		draftSubmitted = false;
		moreDetailsOpen = false;
		syncDraftInputs(null);
		nutritionOpen = false;
		retryAvailable = false;
	}

	async function attachPhoto(file?: File) {
		if (!file || busy || reading || voiceBlocking || !alive) {
			if (photoInput) photoInput.value = '';
			return;
		}
		if (!visionSupported) {
			visionBlocked = true;
			needsAISettings = false;
			error = visionBlockedMessage;
			if (photoInput) photoInput.value = '';
			return;
		}
		stopVoice?.();
		const generation = ++photoGeneration;
		const currentController = new AbortController();
		photoController = currentController;
		reading = true;
		error = '';
		needsAISettings = false;
		const targetSession = session;
		const startedOwner = owner;
		try {
			const photo = await prepareAIPhoto(file, {
				signal: currentController.signal,
				unsupportedMessage:
					'Choose a JPG, PNG, or WebP photo. For other files, paste their recipe text.'
			});
			if (
				alive &&
				generation === photoGeneration &&
				!currentController.signal.aborted &&
				session === targetSession &&
				owner === startedOwner
			) {
				targetSession.photo = photo;
				targetSession.photoName = file.name || 'recipe-photo.jpg';
				delete targetSession.skipPhotoCover;
				clearPendingClip();
			}
		} catch (e) {
			if (
				alive &&
				generation === photoGeneration &&
				!currentController.signal.aborted &&
				session === targetSession &&
				owner === startedOwner
			) {
				error = e instanceof Error ? e.message : 'Could not read that photo. Try another file.';
			}
		} finally {
			if (generation === photoGeneration) {
				reading = false;
				photoController = undefined;
			}
			if (photoInput) photoInput.value = '';
		}
	}
	function paste(event: ClipboardEvent) {
		if (busy || reading || voiceBlocking) return;
		const photo = [...(event.clipboardData?.files ?? [])].find((file) =>
			file.type.startsWith('image/')
		);
		if (photo) {
			event.preventDefault();
			void attachPhoto(photo);
		}
	}
	function parseDroppedUriList(uriList: string): { url: string; error: string } {
		let firstError = '';
		for (const rawLine of uriList.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith('#')) continue;
			const validationError = validateRecipeLink(line);
			if (!validationError) {
				return { url: line, error: '' };
			}
			if (!firstError) firstError = validationError;
		}
		return { url: '', error: firstError };
	}
	function drop(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		if (busy || reading || voiceBlocking) return;
		const file = event.dataTransfer?.files[0];
		if (file) {
			void attachPhoto(file);
			return;
		}
		const dropped = parseDroppedUriList(event.dataTransfer?.getData('text/uri-list') ?? '');
		if (dropped.url) {
			stopVoice?.();
			session.url = dropped.url;
			clearPendingClip();
			dropUrlError = '';
			error = '';
			captureSubmitted = false;
			return;
		}
		if (dropped.error) {
			dropUrlError = dropped.error;
			error = '';
			void tick().then(() => {
				if (alive) focusFirstInvalid(captureFormEl);
			});
			return;
		}
		const text = event.dataTransfer?.getData('text/plain') || '';
		const trimmedText = text.trim();
		if (trimmedText && STANDALONE_LINK_PATTERN.test(trimmedText)) {
			const linkError = validateRecipeLink(trimmedText);
			if (!linkError) {
				stopVoice?.();
				session.url = trimmedText;
				clearPendingClip();
				dropUrlError = '';
				error = '';
				captureSubmitted = false;
			} else {
				dropUrlError = linkError;
				error = '';
				void tick().then(() => {
					if (alive) focusFirstInvalid(captureFormEl);
				});
			}
			return;
		}
		if (text) {
			stopVoice?.();
			error = '';
			session.text = [session.text, text].filter(Boolean).join('\n').slice(0, 20_000);
			clearPendingClip();
		}
	}
	async function prepare(event: SubmitEvent) {
		event.preventDefault();
		await runCapture();
	}
	async function runCapture() {
		const url = session.url.trim();
		const adjustments = (session.adjustments ?? '').trim().slice(0, MAX_IMPORT_ADJUSTMENTS_LENGTH);
		if (
			busy ||
			reading ||
			voiceBlocking ||
			voiceRetained ||
			!alive ||
			(!url && !session.text.trim() && !adjustments && !session.photo)
		)
			return;
		dropUrlError = '';
		if (session.photo && !visionSupported) {
			visionBlocked = true;
			needsAISettings = false;
			error = visionBlockedMessage;
			return;
		}
		visionBlocked = false;
		error = '';
		needsAISettings = false;
		if (
			validateRecipeLink(session.url) ||
			(standaloneTextLink && validateRecipeLink(standaloneTextLink))
		) {
			captureSubmitted = true;
			await tick();
			focusFirstInvalid(captureFormEl);
			return;
		}
		stopVoice?.();
		captureSubmitted = false;
		retryAvailable = false;
		busy = true;
		const generation = ++captureGeneration;
		const targetSession = session;
		const startedOwner = owner;
		const previousSnapshot = snapshotImportForCaptureUndo(targetSession, startedOwner);
		const currentController = new AbortController();
		controller = currentController;
		try {
			const result = await capture(
				{
					...(url ? { url } : {}),
					prompt: targetSession.text,
					...(adjustments ? { adjustments } : {}),
					...(targetSession.photo ? { image: targetSession.photo } : {})
				},
				currentController.signal
			);
			if (
				alive &&
				generation === captureGeneration &&
				session === targetSession &&
				owner === startedOwner &&
				result
			) {
				activeDraftUndo?.invalidate();
				const applied = applyPreparedImportDraft(targetSession, result, {
					previousSnapshot,
					owner: startedOwner
				});
				activeDraftUndo = applied.canUndo ? applied : null;
				observedDraft = targetSession.draft;
				draftSubmitted = false;
				confirmingAction = null;
				moreDetailsOpen = shouldOpenDraftMoreDetails(targetSession, canUploadCover || signedIn);
				syncDraftInputs(targetSession.draft);
				nutritionOpen = shouldOpenDraftNutrition(targetSession.draft, targetSession.baseline);
				busy = false;
				controller = undefined;
				if (applied.canUndo) {
					notify?.('Recipe draft updated. Undo to restore your previous import.', () => {
						if (session !== targetSession || (alive && hasUnappliedInput())) {
							return false;
						}
						const rolledBack = applied.rollback(session, {
							currentOwner: owner
						});
						if (!rolledBack.ok) return false;
						activeDraftUndo = null;
						session = rolledBack.session;
						if (alive) {
							resetForSessionReplacement(rolledBack.session);
						}
						return true;
					});
				}
				await tick();
				if (
					alive &&
					generation === captureGeneration &&
					session === targetSession &&
					owner === startedOwner
				)
					heading?.focus();
			}
		} catch (e) {
			if (
				alive &&
				generation === captureGeneration &&
				session === targetSession &&
				owner === startedOwner
			) {
				const errStatus = (e as { status?: unknown }).status;
				const errCode = (e as { code?: unknown }).code;
				needsAISettings =
					!currentController.signal.aborted &&
					e instanceof Error &&
					((errStatus === 422 &&
						errCode !== 'output_truncated' &&
						!/does not contain readable recipe content/i.test(e.message)) ||
						errCode === 'host_ai_unavailable' ||
						errCode === 'chatgpt_reauth_required' ||
						errCode === 'provider_auth' ||
						/connect a (?:personal )?model in settings/i.test(e.message));
				error = currentController.signal.aborted
					? 'Request cancelled. Your input is still here; try again when you’re ready.'
					: e instanceof Error
						? e.message
						: 'Could not create a recipe draft. Please try again.';
				retryAvailable = true;
				await tick();
				if (
					alive &&
					generation === captureGeneration &&
					session === targetSession &&
					owner === startedOwner
				) {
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
		if (reading) {
			abortPhotoRead();
			error = '';
			needsAISettings = false;
			return;
		}
		if (!busy) return;
		captureGeneration++;
		controller?.abort();
		controller = undefined;
		busy = false;
		needsAISettings = false;
		error = 'Request cancelled. Your input is still here; try again when you’re ready.';
		retryAvailable = true;
	}
	function returnToSearch() {
		if (busy) {
			captureGeneration++;
			controller?.abort();
			controller = undefined;
			busy = false;
		}
		needsAISettings = false;
		onbacktosearch?.();
	}
	async function saveWithoutOfflineCover() {
		confirmingAction = null;
		await performSaveDraft({ skipOfflineCover: true });
	}
	async function saveDraft(event: SubmitEvent) {
		event.preventDefault();
		await performSaveDraft();
	}
	async function performSaveDraft(options?: { skipOfflineCover?: boolean }) {
		if (voiceBlocking || uploadingCover) return;
		stopVoice?.();
		const targetSession = session;
		const draft = targetSession.draft;
		if (!draft) return;
		confirmingAction = null;
		error = '';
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
				if (check.hasDetailErrors) moreDetailsOpen = true;
				if (check.hasNutritionErrors) nutritionOpen = true;
				draftSubmitted = true;
				await tick();
				if (alive && !focusFirstInvalid(draftFormEl)) {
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
				if (check.hasDetailErrors) moreDetailsOpen = true;
				if (check.hasNutritionErrors) nutritionOpen = true;
				draftSubmitted = true;
				await tick();
				if (alive && !focusFirstInvalid(draftFormEl)) {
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
			baseline: targetSession.baseline,
			assumptions: targetSession.assumptions.map((note) => note.trim()).filter(Boolean),
			tagsText,
			existingTags: householdTags
		});
		if (!validation.ok) {
			if (validation.nutritionInvalid) nutritionOpen = true;
			error = validation.error;
			return;
		}
		if (options?.skipOfflineCover) {
			targetSession.skipPhotoCover = true;
			validation.recipe.image = '';
		} else if (offlinePhotoCoverBlocked) {
			moreDetailsOpen = true;
			confirmingAction = 'offline-cover';
			await tick();
			if (alive) {
				keepDraftButton?.scrollIntoView({ block: 'nearest' });
				keepDraftButton?.focus({ preventScroll: true });
			}
			return;
		} else if (
			canUploadCover &&
			!validation.recipe.image &&
			targetSession.photo &&
			!targetSession.skipPhotoCover
		) {
			const photo = targetSession.photo;
			const startedOwner = owner;
			const draftInputs = () =>
				JSON.stringify([draft, tagsText, quantityInputs, pasteIngredientsText, pasteStepsText]);
			const submittedInputs = draftInputs();
			const generation = ++coverGeneration;
			const currentController = createCoverAbortController();
			coverController = currentController;
			uploadingCover = true;
			try {
				const body = await prepareCoverFromDataUrl(photo, currentController.signal);
				if (
					!alive ||
					generation !== coverGeneration ||
					currentController.signal.aborted ||
					session !== targetSession ||
					owner !== startedOwner
				)
					return;
				const image = await uploadCoverBlob(body, {
					signal: currentController.signal,
					fetchImpl: fetch,
					headers: identityHeaders(identity)
				});
				if (
					!alive ||
					generation !== coverGeneration ||
					currentController.signal.aborted ||
					session !== targetSession ||
					owner !== startedOwner ||
					session.draft !== draft ||
					!isReviewingImportDraft(session) ||
					session.photo !== photo
				)
					return;
				const inputsChanged = draftInputs() !== submittedInputs;
				if (!draft.image) draft.image = image;
				if (inputsChanged) {
					error = 'The draft changed while uploading the cover. Review your edits and save again.';
					return;
				}
				validation.recipe.image = image;
			} catch (cause) {
				if (currentController.signal.aborted || isCoverUploadAbortError(cause)) {
					return;
				}
				if (
					alive &&
					generation === coverGeneration &&
					session === targetSession &&
					session.draft === draft &&
					owner === startedOwner
				) {
					moreDetailsOpen = true;
					error = cause instanceof Error ? cause.message : 'Could not upload the cover photo.';
				}
				return;
			} finally {
				if (alive && generation === coverGeneration) {
					uploadingCover = false;
					coverController = undefined;
				}
			}
		}
		draftSubmitted = false;
		try {
			save(validation.recipe);
			activeDraftUndo?.invalidate();
			activeDraftUndo = null;
		} catch (e) {
			error = (e as Error).message;
		}
	}
</script>

<div class={{ 'draft-heading': isReviewingImportDraft(session) }}>
	<h2 id="recipe-import-title" bind:this={heading} tabindex="-1">
		{!isReviewingImportDraft(session) ? 'Import a recipe' : 'Review your recipe'}
	</h2>
</div>
{#if !isReviewingImportDraft(session)}
	<p class="muted capture-help">
		Add an optional recipe link to fetch, or paste a recipe and notes.
	</p>
	<form
		novalidate
		bind:this={captureFormEl}
		onsubmit={prepare}
		oninput={() => {
			if (confirmingAction === 'open-saved') {
				confirmingAction = null;
				pendingOpenSavedRecipeId = null;
			}
			if (error) error = '';
		}}
	>
		<div
			class={['recipe-dropzone', { dragging }]}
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
						type="text"
						inputmode="url"
						autocapitalize="off"
						autocorrect="off"
						spellcheck="false"
						bind:value={session.url}
						oninput={() => {
							clearPendingClip();
							onedit?.();
							dropUrlError = '';
							if (error) error = '';
						}}
						maxlength="2048"
						placeholder="https://example.com/recipe"
						readonly={busy}
						{...field}
					/>
				{/snippet}
			</FormField>
			{#if captureDuplicateMatch}
				<section aria-label="Duplicate recipe notice" class="duplicate-recipe-notice">
					<div class="duplicate-recipe-copy">
						<p class="duplicate-recipe-title">
							Already in your collection: {captureDuplicateMatch.recipe.title}
						</p>
						<p class="duplicate-recipe-detail">
							Saved in your household collection. Open it directly to skip creating a duplicate
							copy.
						</p>
					</div>
					{#if openSavedRecipe}
						<button
							class="secondary"
							type="button"
							{@attach fromAction(
								busyAction,
								() => busy || reading || voiceBlocking || uploadingCover
							)}
							onclick={() => void requestOpenSavedRecipe(captureDuplicateMatch.recipe.id)}
						>
							Open saved recipe
						</button>
					{/if}
				</section>
			{/if}
			<FormField
				id="import-recipe-text"
				label="Recipe text"
				helpIds={['import-source-help', showLinkFallbackHelp ? 'import-link-help' : undefined]}
				error={textError}
				errorId={!textError && error && !session.url.trim() ? 'import-capture-error' : undefined}
				invalid={Boolean(textError || (error && !session.url.trim()))}
				alert={!error && !urlError}
			>
				{#snippet children(field)}
					<textarea
						bind:value={session.text}
						oninput={() => {
							clearPendingClip();
							onedit?.();
							if (error) error = '';
						}}
						onpaste={paste}
						maxlength="20000"
						rows="6"
						placeholder={'Paste a full recipe or rough ingredient notes…\n\nOr try: chickpeas, tomatoes, spinach. Make a quick dinner for two.'}
						readonly={busy}
						{...field}></textarea>
				{/snippet}
			</FormField>
			<FormField
				id="import-recipe-adjustments"
				label="Changes for AI (optional)"
				helpIds={['import-source-help']}
			>
				{#snippet children(field)}
					<textarea
						value={session.adjustments ?? ''}
						oninput={(e) => {
							session.adjustments = e.currentTarget.value;
							clearPendingClip();
							onedit?.();
							if (error) error = '';
						}}
						maxlength={MAX_IMPORT_ADJUSTMENTS_LENGTH}
						rows="2"
						placeholder="Make it vegan, halve for 2 servings, swap chicken for crispy tofu…"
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
					disabled={busy || reading || voiceBlocking}
				/>
				<button
					class="secondary"
					type="button"
					onclick={openPhotoPicker}
					{@attach fromAction(busyAction, () => busy || reading || voiceBlocking)}
				>
					<Camera size={18} />{reading ? 'Reading photo…' : 'Add photo'}
				</button>
				<button
					class="secondary"
					type="button"
					onclick={() => {
						if (!busy && !reading && !voiceBusy && !scanBusy) dictate();
					}}
					{@attach fromAction(busyAction, () => busy || reading || voiceBusy || scanBusy)}
				>
					<Mic size={18} />Use voice
				</button>
				{#if session.url || session.text || session.adjustments || session.photo}<button
						type="button"
						class="text-button"
						{@attach fromAction(busyAction, () => busy || reading || voiceBlocking)}
						{@attach fromAction(focusHandoff, () => ({
							within: '.recipe-dropzone',
							target: 'textarea'
						}))}
						onclick={clearSource}
					>
						Clear
					</button>{/if}
			</div>
			{#if session.photo}<div class="capture-photo" in:revealMotion>
					<img src={session.photo} alt="Attached recipe" /><span>{session.photoName}</span><button
						type="button"
						class="icon-button"
						aria-label="Remove recipe photo"
						{@attach fromAction(busyAction, () => busy || reading || voiceBlocking)}
						{@attach fromAction(focusHandoff, () => ({
							within: '.recipe-dropzone',
							target: '.capture-tools button'
						}))}
						onclick={() => {
							if (busy || reading || voiceBlocking) return;
							stopVoice?.();
							session.photo = '';
							session.photoName = '';
							delete session.skipPhotoCover;
							clearPendingClip();
						}}
					>
						<X size={18} />
					</button>
				</div>{/if}
		</div>
		{#if error}<p class="error" id="import-capture-error" role="alert">{error}</p>
			{#if (visionBlocked || (session.photo && !visionSupported)) && openSettings}<button
					class="secondary"
					type="button"
					onclick={openSettings}
				>
					Open AI settings
				</button>{/if}
			{#if showLinkFallbackHelp}<p class="field-help" id="import-link-help">
					If a website can’t be read, keep its HTTPS link in Recipe link and paste the recipe text
					or attach a screenshot to create a draft with the source link.
				</p>{/if}{/if}
		{#if !visionSupported && !error}<p class="field-help" role="status">
				Your selected model accepts text only. Choose an image-capable model in{#if openSettings}
					<button class="text-button" type="button" onclick={openSettings}>Settings</button>{:else}
					Settings{/if} to import photos.
			</p>{/if}
		<div class="capture-actions">
			{#if busy || reading}<button
					class="secondary"
					type="button"
					{@attach fromAction(focusHandoff, () => ({
						within: '.capture-actions',
						target: 'button[type="submit"]',
						fallback: '.capture-tools button, #import-recipe-url'
					}))}
					onclick={cancelPrepare}
				>
					Cancel
				</button>{/if}
			{#if showSettingsRecovery}<button
					class="secondary full"
					type="button"
					onclick={() => openSettings?.()}
				>
					<Settings size={18} />Open Settings
				</button>{/if}
			{#if onbacktosearch}<button class="secondary" type="button" onclick={returnToSearch}>
					<ChevronLeft size={18} aria-hidden="true" />Back to search results
				</button>{/if}
			<button
				class="primary full"
				type="submit"
				disabled={voiceRetained ||
					(!session.url.trim() &&
						!session.text.trim() &&
						!(session.adjustments ?? '').trim() &&
						!session.photo)}
				bind:this={captureSubmitButton}
				{@attach fromAction(busyAction, () => busy || reading || voiceBlocking)}
				aria-busy={busy}
			>
				{busy
					? 'Making your draft…'
					: retryAvailable
						? 'Try again'
						: captureDuplicateMatch
							? 'Create duplicate draft'
							: 'Create recipe draft'}<Check size={18} />
			</button>
		</div>
		{#if session.draft}<button
				class="text-button"
				type="button"
				disabled={voiceRetained}
				{@attach fromAction(busyAction, () => busy || reading || voiceBlocking)}
				{@attach fromAction(focusHandoff, () => ({ target: '#recipe-import-title' }))}
				onclick={() => {
					if (busy || reading || voiceBlocking || voiceRetained) return;
					stopVoice?.();
					error = '';
					needsAISettings = false;
					captureSubmitted = false;
					if (shouldOpenDraftMoreDetails(session, canUploadCover || signedIn))
						moreDetailsOpen = true;
					if (shouldOpenDraftNutrition(session.draft, session.baseline)) nutritionOpen = true;
					session.reviewingDraft = true;
				}}
			>
				Return to reviewed draft
			</button>{/if}
		<p class="field-help" id="import-source-help">
			Structured recipe text and recipe links work without AI; unstructured pages, rough notes, and
			photos require a connected model. You’ll review quantities and steps before saving.
		</p>
		{#if bookmarkletHref}
			<section class="bookmarklet-footer" aria-label="Clip from your browser">
				<div class="bookmarklet-copy">
					<p class="bookmarklet-title">Clip from your browser</p>
					<p class="bookmarklet-detail">
						Drag this button to your bookmarks bar, or copy it to create a mobile bookmark for
						1-click recipe clipping.
					</p>
				</div>
				<div class="bookmarklet-actions">
					<a
						class="secondary bookmarklet-link"
						href={bookmarkletHref}
						draggable="true"
						onclick={handleBookmarkletClick}
					>
						<Bookmark size={16} aria-hidden="true" />Save to Flavorithm
					</a>
					<button class="secondary" type="button" onclick={() => void copyBookmarklet(false)}>
						<Copy size={16} aria-hidden="true" />{bookmarkletCopied
							? 'Copied bookmarklet'
							: 'Copy bookmarklet'}
					</button>
				</div>
				{#if bookmarkletStatus}
					<p class="bookmarklet-status" role="status">{bookmarkletStatus}</p>
				{/if}
			</section>
		{/if}
		{#if confirmingAction === 'close'}
			<div class="draft-footer confirming-discard">
				<p class="discard-prompt" role="status">Cancel import and close?</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepEditingButton}
						onclick={() => void keepEditing()}
					>
						Keep editing
					</button>
					<button class="primary danger-button" type="button" onclick={confirmClose}>
						Discard changes
					</button>
				</div>
			</div>
		{:else if confirmingAction === 'open-saved'}
			<div class="draft-footer confirming-discard">
				<p class="discard-prompt" role="status">
					Discard unapplied import changes and open saved recipe?
				</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepEditingButton}
						onclick={() => void keepEditing()}
					>
						Keep editing
					</button>
					<button
						class="primary danger-button"
						type="button"
						{@attach fromAction(
							busyAction,
							() => busy || reading || voiceBlocking || uploadingCover
						)}
						onclick={confirmOpenSavedRecipe}
					>
						Open saved recipe
					</button>
				</div>
			</div>
		{/if}
	</form>
{:else}
	{const draft = $derived(session.draft!)}
	{const draftSourceUrl = $derived(
		draft.source && isPublicHttpsUrl(draft.source.trim()) ? draft.source.trim() : null
	)}
	{const draftSourceName = $derived(
		typeof draft.sourceName === 'string'
			? draft.sourceName.trim().slice(0, MAX_RECIPE_SOURCE_NAME_LENGTH)
			: ''
	)}
	<form
		novalidate
		bind:this={draftFormEl}
		onsubmit={saveDraft}
		oninput={() => {
			if (confirmingAction) {
				confirmingAction = null;
				pendingOpenSavedRecipeId = null;
			}
			if (error) error = '';
		}}
		onchange={() => {
			if (confirmingAction) {
				confirmingAction = null;
				pendingOpenSavedRecipeId = null;
			}
			if (error) error = '';
		}}
		in:revealMotion
	>
		{#if draftDuplicateMatch}
			<section aria-label="Duplicate recipe notice" class="duplicate-recipe-notice">
				<div class="duplicate-recipe-copy">
					<p class="duplicate-recipe-title">
						Already in your collection: {draftDuplicateMatch.recipe.title}
					</p>
					<p class="duplicate-recipe-detail">
						{draftDuplicateMatch.matchedBy === 'url'
							? 'This link is already saved in your household collection. Open the saved recipe or save a duplicate copy.'
							: 'A recipe with this title is already saved in your household collection. Open the saved recipe or save a duplicate copy.'}
					</p>
				</div>
				{#if openSavedRecipe}
					<button
						class="secondary"
						type="button"
						{@attach fromAction(
							busyAction,
							() => busy || reading || voiceBlocking || uploadingCover
						)}
						onclick={() => void requestOpenSavedRecipe(draftDuplicateMatch.recipe.id)}
					>
						Open saved recipe
					</button>
				{/if}
			</section>
		{/if}
		<div class="draft-summary">
			<FormField id="import-title" class="draft-title" label="Title" error={draftValidation.title}>
				{#snippet children(field)}
					<input bind:value={draft.title} maxlength="200" {...field} />
				{/snippet}
			</FormField>
			<FormField id="import-prep-time" label="Prep time (minutes)" error={draftValidation.prepTime}>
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
			<FormField id="import-cook-time" label="Cook time (minutes)" error={draftValidation.cookTime}>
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
				id="import-time"
				label="Total time (minutes)"
				help={formatAutoSyncedTotalTimeHelp(draft, hasCustomHigherTotal)}
				error={draftValidation.time}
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
								{@attach fromAction(focusHandoff, () => ({
									row: 'li',
									target: 'button',
									fallback: '.draft-title input'
								}))}
								onclick={() =>
									(session.assumptions = session.assumptions.filter((_, index) => index !== i))}
							>
								<X size={16} />
							</button>
						</li>{/each}
				</ul>
			</div>{/if}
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
				id="import-paste-ingredients"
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
		{#if draftValidation.ingredientsList}<p class="error" id="import-ingredients-error">
				{draftValidation.ingredientsList}
			</p>{/if}
		<div class="draft-ingredients">
			{#each draft.ingredients as item, i}{const rowError = $derived(
					draftValidation.ingredients[i]
				)}{const nameAria = $derived(
					fieldAria(`import-ingredient-${i}-name`, {
						error: rowError?.name
					})
				)}{const qtyAria = $derived(
					fieldAria(`import-ingredient-${i}-quantity`, {
						error: rowError?.quantity
					})
				)}{const unitAria = $derived(
					fieldAria(`import-ingredient-${i}-unit`, {
						error: rowError?.unit
					})
				)}{const noteAria = $derived(
					fieldAria(`import-ingredient-${i}-note`, {
						error: rowError?.note
					})
				)}{const sectionAria = $derived(
					fieldAria(`import-ingredient-${i}-section`, {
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
				id="import-paste-steps"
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
		{#if draftValidation.stepsList}<p class="error" id="import-steps-error">
				{draftValidation.stepsList}
			</p>{/if}
		<div class="draft-steps">
			{#each draft.steps as _, i}{const stepError = $derived(
					draftValidation.steps[i] || ''
				)}{const stepAria = $derived(
					fieldAria(`import-step-${i}`, {
						error: stepError
					})
				)}{const stepSectionError = $derived(
					draftValidation.stepSections[i] || ''
				)}{const stepSectionAria = $derived(
					fieldAria(`import-step-${i}-section`, { error: stepSectionError })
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
		<FormField
			id="import-tags"
			label="Tags"
			help="Separate tags with commas (up to 30 tags), or pick from household tags below."
			error={draftValidation.tags}
		>
			{#snippet children(field)}
				<input
					value={tagsText}
					oninput={(event) => updateTagsText(event.currentTarget.value)}
					maxlength="3029"
					placeholder="weeknight, vegetarian"
					{...field}
				/>
			{/snippet}
		</FormField>
		{#if importTagPickerOptions.length > 0 || parsedImportTags.length > 0}<div
				class="draft-tag-assist"
			>
				{#if importTagPickerOptions.length > 0}<div class="draft-tag-picker">
						<SearchPicker
							id="import-tag-picker"
							compact
							queryMode
							label="Search household tags"
							placeholder="Search household tags…"
							emptyMessage="No matching household tags. Type in Tags above to add a new one."
							options={importTagPickerOptions}
							onselect={handleImportTagPick}
						/>
					</div>{/if}
				{#if parsedImportTags.length > 0}<div
						class="draft-tag-chips"
						role="group"
						aria-label="Applied tags"
					>
						{#each parsedImportTags as tag (tag)}<button
								type="button"
								class="draft-tag-chip applied"
								aria-label={formatRemoveDraftTagLabel(tag)}
								{@attach fromAction(focusHandoff, () => ({
									row: '.draft-tag-chip',
									target: '.draft-tag-chip',
									within: '.draft-tag-assist',
									fallback: '#import-tags'
								}))}
								onclick={() => toggleImportTag(tag)}
							>
								<span>{tag}</span><X size={13} aria-hidden="true" />
							</button>{/each}
					</div>{/if}
				{#if suggestedImportTags.length > 0}<div
						class="draft-tag-chips"
						role="group"
						aria-label="Suggested household tags"
					>
						{#each suggestedImportTags as tag (tag)}<button
								type="button"
								class="draft-tag-chip suggestion"
								disabled={parsedImportTags.length >= MAX_DRAFT_UI_TAGS}
								aria-label={formatAddDraftTagLabel(tag)}
								{@attach fromAction(focusHandoff, () => ({
									row: '.draft-tag-chip',
									target: '.draft-tag-chip',
									within: '.draft-tag-assist',
									fallback: '#import-tags'
								}))}
								onclick={() => toggleImportTag(tag)}
							>
								<Plus size={13} aria-hidden="true" /><span>{tag}</span>
							</button>{/each}
					</div>{/if}
			</div>{/if}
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
			<div
				class="cover-picker"
				{@attach fromAction(recipeCover, () => ({
					id: draft.id,
					title: draft.title,
					tags: draft.tags,
					image: draft.image
				}))}
			>
				<img
					src={(showingSessionPhotoCover ? session.photo : draft.image) || recipePlaceholder(draft)}
					alt="Recipe cover preview"
				/>
				{#if canUploadCover}<input
						hidden
						type="file"
						accept="image/jpeg,image/png,image/webp"
						bind:this={coverInput}
						onchange={uploadCover}
						disabled={uploadingCover}
					/>
					<button
						type="button"
						class="secondary"
						aria-describedby="import-cover-help"
						aria-busy={uploadingCover}
						{@attach fromAction(busyAction, () => uploadingCover)}
						onclick={() => {
							if (!uploadingCover) coverInput?.click();
						}}
					>
						{uploadingCover ? 'Uploading…' : 'Upload cover photo'}
					</button>{/if}
				{#if draft.image || showingSessionPhotoCover}<button
						type="button"
						class="text-button"
						{@attach fromAction(busyAction, () => uploadingCover)}
						{@attach fromAction(focusHandoff, () => ({
							within: '.cover-picker',
							target: 'button',
							fallback: '#import-image, #recipe-import-title'
						}))}
						onclick={removeCover}
					>
						Remove cover
					</button>{/if}
				<p class="muted" id="import-cover-help">
					{canUploadCover
						? promotingPhotoCover
							? 'Using your attached recipe photo as the cover. Upload another photo or remove it before saving.'
							: 'JPG, PNG, or WebP up to 10 MB. Photos are resized and shared with your household.'
						: offlinePhotoCoverBlocked
							? 'Your attached recipe photo is kept on this draft. Reconnect before saving to upload it as the cover, or remove it.'
							: 'Paste a public HTTPS image link below, or sign in while online to upload a cover photo.'}
				</p>
			</div>
			{#if !COVER_PATH.test(draft.image)}<FormField
					id="import-image"
					label="Image URL"
					help="Optional public HTTPS image URL."
					error={draftValidation.image}
				>
					{#snippet children(field)}
						<input
							bind:value={draft.image}
							maxlength="4000"
							type="text"
							placeholder="https://… (optional)"
							disabled={uploadingCover}
							{...field}
						/>
					{/snippet}
				</FormField>{/if}
			<FormField id="import-source-name" label="Source" error={draftValidation.sourceName}>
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
				id="import-source"
				label="Source link"
				help="Optional public HTTPS link to the original recipe."
				error={draftValidation.source}
			>
				{#snippet children(field)}
					<input
						value={draft.source ?? ''}
						oninput={(event) => {
							const next = event.currentTarget.value;
							draft.source = next ? next : undefined;
						}}
						maxlength="4000"
						type="text"
						placeholder="https://… (optional)"
						{...field}
					/>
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
		{#if confirmingAction === null && !uploadingCover}<button
				class="text-button"
				type="button"
				bind:this={discardTriggerButton}
				{@attach fromAction(busyAction, () => voiceBlocking)}
				onclick={() => void requestDiscard()}
			>
				Discard draft
			</button>{/if}
		{#if draftSourceUrl || draftSourceName}<p class="field-help">
				{#if draftSourceName}Source: {draftSourceName}{#if draftSourceUrl}
						·
					{/if}{/if}{#if draftSourceUrl}<a href={draftSourceUrl} target="_blank" rel="noreferrer">
						Original source
					</a>{/if}
			</p>{:else}<p class="field-help">
				{draft.provenance === 'web-import'
					? 'Imported from a recipe webpage.'
					: draft.provenance === 'manual'
						? 'Imported locally from your pasted recipe text — no webpage or AI model was used.'
						: 'AI-generated from your input — no recipe webpage was fetched.'}
			</p>{/if}
		{#if error || pasteIngredientsError || pasteStepsError || draftValidation.summary}<p
				class="error"
				role="alert"
			>
				{error || pasteIngredientsError || pasteStepsError || draftValidation.summary}
			</p>{/if}
		<div class={['draft-footer', { 'confirming-discard': confirmingAction !== null }]}>
			{#if confirmingAction === 'offline-cover'}
				<p class="discard-prompt" role="alert">
					You’re offline — cover upload needs connectivity. Save without cover?
				</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepDraftButton}
						onclick={() => void keepOfflineDraft()}
					>
						Keep draft
					</button>
					<button class="primary" type="button" onclick={() => void saveWithoutOfflineCover()}>
						Save without cover
					</button>
				</div>
			{:else if confirmingAction === 'discard'}
				<p class="discard-prompt" role="status">Discard this recipe draft?</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepEditingButton}
						onclick={() => void keepEditing()}
					>
						Keep editing
					</button>
					<button
						class="primary danger-button"
						type="button"
						{@attach fromAction(focusHandoff, () => ({ target: '.recipe-dropzone textarea' }))}
						onclick={discardDraft}
					>
						Discard draft
					</button>
				</div>
			{:else if confirmingAction === 'close'}
				<p class="discard-prompt" role="status">
					{uploadingCover
						? 'Cancel cover upload and close?'
						: 'Discard unapplied changes and close?'}
				</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepEditingButton}
						onclick={() => void keepEditing()}
					>
						Keep editing
					</button>
					<button class="primary danger-button" type="button" onclick={confirmClose}>
						Discard changes
					</button>
				</div>
			{:else if confirmingAction === 'open-saved'}
				<p class="discard-prompt" role="status">
					Discard unapplied draft changes and open saved recipe?
				</p>
				<div class="draft-footer-actions">
					<button
						class="secondary"
						type="button"
						bind:this={keepEditingButton}
						onclick={() => void keepEditing()}
					>
						Keep editing
					</button>
					<button
						class="primary danger-button"
						type="button"
						{@attach fromAction(
							busyAction,
							() => busy || reading || voiceBlocking || uploadingCover
						)}
						onclick={confirmOpenSavedRecipe}
					>
						Open saved recipe
					</button>
				</div>
			{:else}
				{#if uploadingCover}
					<button
						class="secondary"
						type="button"
						{@attach fromAction(focusHandoff, () => ({
							within: '.draft-footer',
							target: 'button[type="submit"]',
							fallback: '#recipe-import-title'
						}))}
						onclick={cancelCoverUpload}
					>
						Cancel upload
					</button>
				{:else}
					<button
						class="secondary"
						type="button"
						{@attach fromAction(focusHandoff, () => ({ target: '.recipe-dropzone textarea' }))}
						onclick={() => {
							confirmingAction = null;
							session.reviewingDraft = false;
							pasteStepsError = '';
							draftSubmitted = false;
							error = '';
							needsAISettings = false;
						}}
					>
						<ChevronLeft size={18} />Back
					</button>
				{/if}
				<button
					class="primary"
					type="submit"
					bind:this={saveSubmitButton}
					aria-busy={uploadingCover}
					{@attach fromAction(busyAction, () => voiceBlocking || uploadingCover)}
				>
					<Check size={18} />{uploadingCover
						? 'Uploading cover…'
						: draftDuplicateMatch
							? 'Save duplicate copy'
							: 'Save recipe'}
				</button>
			{/if}
		</div>
	</form>
{/if}

<style>
	.cover-picker {
		margin: 18px 0;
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
	.duplicate-recipe-notice {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px 16px;
		flex-wrap: wrap;
		padding: 12px 14px;
		margin: 4px 0 16px;
		background: var(--warning-surface);
		border: 1px solid var(--line);
		border-left: 4px solid var(--warning-ink);
		color: var(--ink);
	}
	.duplicate-recipe-copy {
		flex: 1 1 240px;
		min-width: 0;
	}
	.duplicate-recipe-title {
		margin: 0;
		font-size: 14px;
		font-weight: 600;
		line-height: 1.4;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.duplicate-recipe-detail {
		margin: 2px 0 0;
		font-size: 13px;
		line-height: 1.45;
		color: var(--muted);
	}
	.duplicate-recipe-notice .secondary {
		flex-shrink: 0;
		min-height: 44px;
		padding: 8px 12px;
		font-size: 14px;
		background: var(--surface);
	}
	.bookmarklet-footer {
		margin-top: 16px;
		padding-top: 14px;
		border-top: 1px solid var(--line);
		display: grid;
		gap: 10px;
	}
	.bookmarklet-copy {
		display: grid;
		gap: 2px;
	}
	.bookmarklet-title {
		margin: 0;
		font-size: 14px;
		font-weight: 600;
		color: var(--ink);
	}
	.bookmarklet-detail {
		margin: 0;
		font-size: 13px;
		line-height: 1.45;
		color: var(--muted);
	}
	.bookmarklet-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	.bookmarklet-actions .secondary {
		min-height: 44px;
		padding: 8px 12px;
		font-size: 14px;
	}
	.bookmarklet-link {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		text-decoration: none;
		cursor: grab;
	}
	.bookmarklet-status {
		margin: 0;
		font-size: 13px;
		line-height: 1.45;
		color: var(--muted);
	}
</style>

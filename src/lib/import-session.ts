import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { hasZeroNutrition, insertRecipes } from '#lib/recipe-collection.ts';
import { parseNutritionEstimate } from '#lib/recipe-detail.ts';
import {
	createDraftBaseline,
	isDraftNutritionStale,
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import { extractRecipeUrlFromText } from '#lib/recipe-scraper.ts';
import type { AppState, Recipe } from '#lib/types.ts';

export const MAX_IMPORT_URL_LENGTH = 2048;
export const MAX_IMPORT_TEXT_LENGTH = 20_000;
export const MAX_IMPORT_ADJUSTMENTS_LENGTH = 2_000;
export const INCOMING_IMPORT_QUERY_PARAMS = [
	'url',
	'text',
	'title',
	'recipe_import_url',
	'import'
] as const;

export type IncomingImportClip = {
	url: string;
	text: string;
};

export type ImportSession = {
	url: string;
	text: string;
	adjustments?: string;
	photo: string;
	photoName: string;
	draft: Recipe | null;
	baseline: RecipeDraftBaseline | null;
	assumptions: string[];
	reviewingDraft: boolean;
	skipPhotoCover?: boolean;
};

export const emptyImportSession = (): ImportSession => ({
	url: '',
	text: '',
	photo: '',
	photoName: '',
	draft: null,
	baseline: null,
	assumptions: [],
	reviewingDraft: false
});

function deepClone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

export function isReviewingImportDraft(
	session: ImportSession
): session is ImportSession & { draft: Recipe } {
	return Boolean(session.reviewingDraft && session.draft !== null);
}

export function cloneImportSession(session: ImportSession): ImportSession {
	const draft = session.draft ? deepClone(session.draft) : null;
	const baseline = draft && session.baseline ? deepClone(session.baseline) : null;
	return {
		url: session.url,
		text: session.text,
		...(session.adjustments !== undefined ? { adjustments: session.adjustments } : {}),
		photo: session.photo,
		photoName: session.photoName,
		draft,
		baseline,
		assumptions: [...session.assumptions],
		reviewingDraft: Boolean(session.reviewingDraft && draft !== null),
		...(session.skipPhotoCover ? { skipPhotoCover: true } : {})
	};
}

export function hasUnsavedImportContent(session: ImportSession): boolean {
	return Boolean(
		session.url.trim() ||
		session.text.trim() ||
		session.adjustments?.trim() ||
		session.photo ||
		session.draft !== null ||
		session.assumptions.length > 0
	);
}

type ImportSessionUndoHandle = {
	invalidate: () => void;
	previousForCapture?: (session: ImportSession, owner?: string) => ImportSession | null;
};

const activeSessionUndos = new WeakMap<ImportSession, ImportSessionUndoHandle>();

export function registerImportSessionUndo(
	session: ImportSession,
	handle: ImportSessionUndoHandle
): void {
	activeSessionUndos.set(session, handle);
}

export function invalidateImportSessionUndo(session: ImportSession): void {
	activeSessionUndos.get(session)?.invalidate();
}

export type ReplacedImportSession = ImportSessionUndoHandle & {
	session: ImportSession;
	previous: ImportSession | null;
	appliedSnapshot: string;
	invalidate: () => void;
	rollback: (
		currentSession: ImportSession,
		options?: { currentOwner?: string }
	) => { ok: true; session: ImportSession } | { ok: false };
};

export function parseIncomingImportParams(
	searchParams: URLSearchParams
): IncomingImportClip | null {
	const rawUrl = searchParams.get('url')?.trim() ?? '';
	const rawRecipeImportUrl = searchParams.get('recipe_import_url')?.trim() ?? '';
	const rawImport = searchParams.get('import')?.trim() ?? '';
	const rawText = searchParams.get('text')?.trim() ?? '';
	const rawTitle = searchParams.get('title')?.trim() ?? '';

	let url = '';
	const noteParts: string[] = [];

	const tryExtractSingleUrl = (
		value: string
	): { url: string; notes: string; rejected: boolean } => {
		if (!value) return { url: '', notes: '', rejected: false };
		const extracted = extractRecipeUrlFromText(value);
		if (
			extracted.urlCount === 1 &&
			!extracted.hasUnsupportedScheme &&
			extracted.url &&
			extracted.url.length <= MAX_IMPORT_URL_LENGTH
		) {
			return { url: extracted.url, notes: extracted.notes, rejected: false };
		}
		return {
			url: '',
			notes: '',
			rejected: extracted.hasUnsupportedScheme || extracted.urlCount > 0
		};
	};

	const urlCandidates = [rawUrl, rawRecipeImportUrl, rawImport];
	let importUsedAsUrl = false;
	let importRejected = false;
	for (let i = 0; i < urlCandidates.length; i += 1) {
		const candidate = urlCandidates[i];
		if (!candidate) continue;
		const parsed = tryExtractSingleUrl(candidate);
		if (parsed.url) {
			if (!url) {
				url = parsed.url;
				if (parsed.notes) noteParts.push(parsed.notes);
			}
			if (i === 2) importUsedAsUrl = true;
		} else if (i === 2) {
			importRejected = parsed.rejected;
		}
	}

	let textNotes = '';
	if (rawText) {
		const extractedText = extractRecipeUrlFromText(rawText);
		if (
			!url &&
			extractedText.urlCount === 1 &&
			!extractedText.hasUnsupportedScheme &&
			extractedText.url &&
			extractedText.url.length <= MAX_IMPORT_URL_LENGTH
		) {
			url = extractedText.url;
			textNotes = extractedText.notes;
		} else if (url && extractedText.url === url && !extractedText.hasUnsupportedScheme) {
			textNotes = extractedText.notes;
		} else if (!extractedText.hasUnsupportedScheme || extractedText.urlCount === 0) {
			textNotes = rawText;
		}
	} else if (rawImport && !importUsedAsUrl && !importRejected) {
		textNotes = rawImport;
	}

	if (textNotes) {
		noteParts.push(textNotes);
	}

	let combinedNotes = noteParts.filter(Boolean).join('\n').trim();
	if (rawTitle) {
		const normalizedTitle = rawTitle.toLowerCase();
		const normalizedNotes = combinedNotes.toLowerCase();
		if (!combinedNotes) {
			combinedNotes = rawTitle;
		} else if (!normalizedNotes.includes(normalizedTitle)) {
			combinedNotes = `${rawTitle}\n${combinedNotes}`;
		}
	}

	const text = combinedNotes.slice(0, MAX_IMPORT_TEXT_LENGTH);
	if (!url && !text) return null;
	return { url, text };
}

export function buildImportBookmarkletHref(origin: string | null | undefined): string {
	const trimmed = typeof origin === 'string' ? origin.trim() : '';
	if (!trimmed) return '';
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return '';
	}
	if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.host) {
		return '';
	}
	const targetBase = JSON.stringify(`${parsed.protocol}//${parsed.host}/`).replace(
		/[<>&\u2028\u2029]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
	);
	return `javascript:(()=>{const u=new URL(${targetBase});u.searchParams.set("url",location.href);if(document.title)u.searchParams.set("title",document.title);window.open(u.toString(),"_blank","noopener")||location.assign(u.toString())})();`;
}

export function replaceImportSessionWithUrl(
	current: ImportSession,
	url: string,
	options?: { owner?: string; text?: string }
): ReplacedImportSession {
	invalidateImportSessionUndo(current);
	const text = (options?.text ?? '').slice(0, MAX_IMPORT_TEXT_LENGTH);
	const session: ImportSession = { ...emptyImportSession(), url, text };
	const replacedContent =
		hasUnsavedImportContent(current) &&
		(current.url !== url ||
			current.text.trim() !== text.trim() ||
			Boolean(current.adjustments?.trim()) ||
			Boolean(current.photo) ||
			current.draft !== null ||
			current.assumptions.length > 0);
	const previous = replacedContent ? cloneImportSession(current) : null;
	const appliedSnapshot = stableImportReplacementSnapshot(session);
	const expectedOwner = options?.owner;
	let active = previous !== null;
	const handle: ReplacedImportSession = {
		session,
		previous,
		appliedSnapshot,
		invalidate() {
			active = false;
		},
		previousForCapture(currentSession, currentOwner) {
			return active &&
				previous &&
				(expectedOwner === undefined || currentOwner === expectedOwner) &&
				stableImportReplacementSnapshot(currentSession) === appliedSnapshot
				? cloneImportSession(previous)
				: null;
		},
		rollback(currentSession, rollbackOptions) {
			const restored = handle.previousForCapture?.(currentSession, rollbackOptions?.currentOwner);
			if (!restored) return { ok: false };
			active = false;
			return { ok: true, session: restored };
		}
	};
	if (active) {
		registerImportSessionUndo(session, handle);
	}
	return handle;
}

export function clearImportSourceInPlace(session: ImportSession): void {
	invalidateImportSessionUndo(session);
	session.url = '';
	session.text = '';
	session.adjustments = '';
	session.photo = '';
	session.photoName = '';
	delete session.skipPhotoCover;
	session.reviewingDraft = false;
}

export function canAppendImportTranscript(options: {
	modal: string;
	currentSession: ImportSession;
	startedSession: ImportSession;
	currentUserId?: string;
	startedUserId?: string;
}): boolean {
	return (
		options.currentUserId === options.startedUserId &&
		options.modal === 'import' &&
		options.currentSession === options.startedSession &&
		!isReviewingImportDraft(options.currentSession)
	);
}

export function appendImportTranscript(existing: string, transcript: string): string {
	return [existing, transcript].filter(Boolean).join('\n').slice(0, MAX_IMPORT_TEXT_LENGTH);
}

export function stableKitchenSnapshot(value: unknown): string {
	return JSON.stringify(value, (key, entry) => {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
		if (key === 'ratings' && Object.keys(entry).length === 0) return undefined;
		return Object.fromEntries(
			Object.entries(entry)
				.filter(([, item]) => item !== undefined)
				.sort(([a], [b]) => a.localeCompare(b))
		);
	});
}

function stableImportReplacementSnapshot(session: ImportSession): string {
	const cloned = cloneImportSession(session);
	return stableKitchenSnapshot({
		url: cloned.url,
		text: cloned.text,
		adjustments: cloned.adjustments ?? '',
		photo: cloned.photo,
		photoName: cloned.photoName,
		skipPhotoCover: cloned.skipPhotoCover,
		draft: cloned.draft,
		assumptions: cloned.assumptions
	});
}

export function snapshotImportDraftForUndo(session: ImportSession): ImportSession | null {
	if (session.draft === null) {
		return null;
	}
	const snapshot = cloneImportSession(session);
	if (snapshot.draft && !snapshot.baseline) {
		snapshot.baseline = createDraftBaseline(snapshot.draft);
	}
	snapshot.reviewingDraft = true;
	return snapshot;
}

export function snapshotImportForCaptureUndo(
	session: ImportSession,
	owner?: string
): ImportSession | null {
	return (
		snapshotImportDraftForUndo(session) ??
		activeSessionUndos.get(session)?.previousForCapture?.(session, owner) ??
		null
	);
}

export type PreparedImportDraftApplication = {
	draft: Recipe;
	baseline: RecipeDraftBaseline;
	assumptions: string[];
	appliedSnapshot: string;
	canUndo: boolean;
	invalidate: () => void;
	rollback: (
		currentSession: ImportSession,
		options?: { currentOwner?: string }
	) => { ok: true; session: ImportSession } | { ok: false };
};

export function applyPreparedImportDraft(
	target: ImportSession,
	prepared: { recipe: Recipe; assumptions: string[] },
	options?: {
		previousSnapshot?: ImportSession | null;
		owner?: string;
	}
): PreparedImportDraftApplication {
	const previous =
		options && 'previousSnapshot' in options
			? (options.previousSnapshot ?? null)
			: snapshotImportDraftForUndo(target);
	invalidateImportSessionUndo(target);
	const restoredSession = previous
		? (snapshotImportDraftForUndo(previous) ?? cloneImportSession(previous))
		: null;
	const nextDraft = deepClone(prepared.recipe);
	const nextBaseline = createDraftBaseline(nextDraft);
	const nextAssumptions = [...prepared.assumptions];
	target.draft = nextDraft;
	target.baseline = nextBaseline;
	target.assumptions = nextAssumptions;
	target.reviewingDraft = true;
	delete target.skipPhotoCover;
	const appliedSnapshot = stableImportReplacementSnapshot(target);
	const expectedOwner = options?.owner;
	let active = restoredSession !== null;
	const application: PreparedImportDraftApplication = {
		draft: nextDraft,
		baseline: nextBaseline,
		assumptions: nextAssumptions,
		appliedSnapshot,
		canUndo: active,
		invalidate() {
			active = false;
		},
		rollback(currentSession: ImportSession, rollbackOptions?: { currentOwner?: string }) {
			if (!active || !restoredSession) {
				return { ok: false };
			}
			if (expectedOwner !== undefined && rollbackOptions?.currentOwner !== expectedOwner) {
				return { ok: false };
			}
			if (
				currentSession.draft === null ||
				stableImportReplacementSnapshot(currentSession) !== appliedSnapshot
			) {
				return { ok: false };
			}
			active = false;
			return {
				ok: true,
				session: cloneImportSession(restoredSession)
			};
		}
	};
	if (active) {
		registerImportSessionUndo(target, application);
	}
	return application;
}

export function applyImportedRecipeSave(
	kitchen: AppState,
	session: ImportSession,
	recipe: Recipe
): {
	saved: Recipe;
	nextRecipes: Recipe[];
	nextSession: ImportSession;
	appliedSnapshot: string;
	rollback: (
		currentKitchen: AppState
	) => { ok: true; kitchen: AppState; session: ImportSession } | { ok: false };
} {
	const previousKitchen = deepClone(kitchen);
	const clonedRecipe = deepClone(recipe);
	const nutritionStale =
		clonedRecipe.nutritionStale ?? isDraftNutritionStale(clonedRecipe, session.baseline);
	const saved: Recipe = { ...clonedRecipe, saved: true, nutritionStale };
	const restoredDraft = session.draft
		? { ...deepClone(session.draft), image: saved.image }
		: deepClone(saved);
	const restoredSession: ImportSession = {
		...cloneImportSession(session),
		draft: restoredDraft,
		baseline: session.baseline ? deepClone(session.baseline) : createDraftBaseline(restoredDraft),
		assumptions: [...(session.draft ? session.assumptions : (saved.importNotes ?? []))],
		reviewingDraft: true
	};
	const nextRecipes = insertRecipes(kitchen.recipes, [saved]);
	const nextState: AppState = { ...previousKitchen, recipes: nextRecipes };
	const appliedSnapshot = stableKitchenSnapshot(nextState);
	const sanitizedAppliedSnapshot = stableKitchenSnapshot(sanitizeKitchenState(nextState));
	return {
		saved,
		nextRecipes,
		nextSession: emptyImportSession(),
		appliedSnapshot,
		rollback(currentKitchen: AppState) {
			const currentSnapshot = stableKitchenSnapshot(currentKitchen);
			if (currentSnapshot !== appliedSnapshot && currentSnapshot !== sanitizedAppliedSnapshot) {
				return { ok: false };
			}
			return {
				ok: true,
				kitchen: deepClone(previousKitchen),
				session: cloneImportSession(restoredSession)
			};
		}
	};
}

export type GeneratedRecipeBatch = {
	candidates: Recipe[];
	selectedIds: string[];
	reviewing: boolean;
};

export const emptyGeneratedBatch = (): GeneratedRecipeBatch => ({
	candidates: [],
	selectedIds: [],
	reviewing: false
});

export function isReviewingGeneratedBatch(batch: GeneratedRecipeBatch): boolean {
	return Boolean(batch.reviewing && batch.candidates.length > 0);
}

export function cloneGeneratedBatch(batch: GeneratedRecipeBatch): GeneratedRecipeBatch {
	const candidates = deepClone(batch.candidates);
	const validIds = new Set(candidates.map((recipe) => recipe.id));
	return {
		candidates,
		selectedIds: batch.selectedIds.filter((id) => validIds.has(id)),
		reviewing: Boolean(batch.reviewing && candidates.length > 0)
	};
}

export function stageGeneratedRecipes(recipes: Recipe[]): GeneratedRecipeBatch {
	const candidates = deepClone(recipes).map((recipe) => ({
		...recipe,
		provenance: recipe.provenance ?? ('ai-generated' as const)
	}));
	return {
		candidates,
		selectedIds: candidates.map((recipe) => recipe.id),
		reviewing: candidates.length > 0
	};
}

export function toggleGeneratedCandidate(
	selectedIds: readonly string[],
	recipeId: string
): string[] {
	return selectedIds.includes(recipeId)
		? selectedIds.filter((id) => id !== recipeId)
		: [...selectedIds, recipeId];
}

export function applyGeneratedBatchSave(
	kitchen: AppState,
	batch: GeneratedRecipeBatch,
	prompt: string
): {
	savedRecipes: Recipe[];
	nextRecipes: Recipe[];
	nextBatch: GeneratedRecipeBatch;
	appliedSnapshot: string;
	rollback: (
		currentKitchen: AppState
	) => { ok: true; kitchen: AppState; batch: GeneratedRecipeBatch; prompt: string } | { ok: false };
} {
	const selectedSet = new Set(batch.selectedIds);
	const selectedCandidates = batch.candidates.filter((recipe) => selectedSet.has(recipe.id));
	if (selectedCandidates.length === 0) {
		throw new Error('Select at least one recipe to save.');
	}
	const previousKitchen = deepClone(kitchen);
	const restoredPrompt = prompt;
	const restoredBatch: GeneratedRecipeBatch = {
		...cloneGeneratedBatch(batch),
		reviewing: true
	};
	const savedRecipes: Recipe[] = deepClone(selectedCandidates).map((candidate) => ({
		...candidate,
		saved: true,
		provenance: candidate.provenance ?? 'ai-generated',
		nutritionStale: Boolean(candidate.nutritionStale) || hasZeroNutrition(candidate.nutrition)
	}));
	const nextRecipes = insertRecipes(kitchen.recipes, savedRecipes);
	const nextState: AppState = { ...previousKitchen, recipes: nextRecipes };
	const appliedSnapshot = stableKitchenSnapshot(nextState);
	const sanitizedAppliedSnapshot = stableKitchenSnapshot(sanitizeKitchenState(nextState));
	return {
		savedRecipes,
		nextRecipes,
		nextBatch: emptyGeneratedBatch(),
		appliedSnapshot,
		rollback(currentKitchen: AppState) {
			const currentSnapshot = stableKitchenSnapshot(currentKitchen);
			if (currentSnapshot !== appliedSnapshot && currentSnapshot !== sanitizedAppliedSnapshot) {
				return { ok: false };
			}
			return {
				ok: true,
				kitchen: deepClone(previousKitchen),
				batch: cloneGeneratedBatch(restoredBatch),
				prompt: restoredPrompt
			};
		}
	};
}

export function applyApprovedNutrition(
	kitchen: AppState,
	recipeId: string,
	nutrition: unknown
): {
	updated: Recipe;
	nextRecipes: Recipe[];
	appliedSnapshot: string;
	rollback: (
		currentKitchen: AppState
	) => { ok: true; kitchen: AppState; nutrition: Recipe['nutrition'] } | { ok: false };
} {
	const validated = parseNutritionEstimate(nutrition);
	if (!validated) {
		throw new Error('The AI nutrition estimate did not match the expected format.');
	}
	const targetIndex = kitchen.recipes.findIndex((recipe) => recipe.id === recipeId);
	if (targetIndex < 0) {
		throw new Error('Could not find that recipe in your kitchen.');
	}
	const previousKitchen = deepClone(kitchen);
	const nextRecipes = deepClone(kitchen.recipes);
	const updated: Recipe = {
		...nextRecipes[targetIndex],
		nutrition: { ...validated },
		nutritionStale: false
	};
	nextRecipes[targetIndex] = updated;
	const nextState: AppState = { ...previousKitchen, recipes: nextRecipes };
	const appliedSnapshot = stableKitchenSnapshot(nextState);
	const sanitizedAppliedSnapshot = stableKitchenSnapshot(sanitizeKitchenState(nextState));
	return {
		updated: deepClone(updated),
		nextRecipes,
		appliedSnapshot,
		rollback(currentKitchen: AppState) {
			const currentSnapshot = stableKitchenSnapshot(currentKitchen);
			if (currentSnapshot !== appliedSnapshot && currentSnapshot !== sanitizedAppliedSnapshot) {
				return { ok: false };
			}
			return {
				ok: true,
				kitchen: deepClone(previousKitchen),
				nutrition: { ...validated }
			};
		}
	};
}

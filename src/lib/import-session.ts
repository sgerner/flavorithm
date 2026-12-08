import { evaluateRecipeConflicts } from '#lib/discovery.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { applyNutritionRefresh, hasZeroNutrition, insertRecipes } from '#lib/recipe-collection.ts';
import { parseNutritionEstimate } from '#lib/recipe-detail.ts';
import {
	createDraftBaseline,
	isDraftNutritionStale,
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import { extractRecipeUrlFromText } from '#lib/recipe-scraper.ts';
import type { AppState, Preferences, Recipe } from '#lib/types.ts';

export const MAX_IMPORT_URL_LENGTH = 2048;
export const MAX_IMPORT_TEXT_LENGTH = 20_000;
export const MAX_IMPORT_ADJUSTMENTS_LENGTH = 2_000;
export const PENDING_IMPORT_CLIP_SESSION_KEY = 'flavorithm-pending-import-clip';
export const INCOMING_IMPORT_QUERY_PARAMS = [
	'url',
	'text',
	'title',
	'recipe_import_url',
	'import'
] as const;

/** Remove any pending external recipe clip from tab-scoped sessionStorage. */
export function clearSessionImportClip(
	sessionStorage: Pick<Storage, 'removeItem'> | null | undefined
): void {
	if (!sessionStorage) return;
	try {
		sessionStorage.removeItem(PENDING_IMPORT_CLIP_SESSION_KEY);
	} catch {
		// Ignore blocked or unavailable sessionStorage.
	}
}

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
		} else if (!extractedText.hasUnsupportedScheme) {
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
	return `javascript:(()=>{const u=new URL(${targetBase});u.searchParams.set("url",location.href);if(document.title)u.searchParams.set("title",document.title);const w=window.open(u.toString(),"_blank");if(w){try{w.opener=null}catch{}}else location.assign(u.toString())})();`;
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

// eslint-disable-next-line no-control-regex
const JSON_ESCAPE_RE = /[\u0000-\u001f"\\\uD800-\uDFFF]/;
const compareCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function serializeSnapshotValue(value: unknown, key: string | number): string | undefined {
	if (value === null) return 'null';
	let type = typeof value;
	if (type === 'string') {
		return JSON_ESCAPE_RE.test(value as string) ? JSON.stringify(value) : `"${value as string}"`;
	}
	if (type === 'number') {
		return Number.isFinite(value as number) ? String(value) : 'null';
	}
	if (type === 'boolean') {
		return value ? 'true' : 'false';
	}
	if (type !== 'object') {
		return type === 'undefined' || type === 'function' || type === 'symbol'
			? undefined
			: JSON.stringify(value);
	}
	let current: unknown = value;
	const toJson = (current as { toJSON?: unknown }).toJSON;
	if (typeof toJson === 'function') {
		current = toJson.call(current, typeof key === 'string' ? key : String(key));
		if (current === null) return 'null';
		type = typeof current;
		if (type === 'string') {
			return JSON_ESCAPE_RE.test(current as string)
				? JSON.stringify(current)
				: `"${current as string}"`;
		}
		if (type === 'number') {
			return Number.isFinite(current as number) ? String(current) : 'null';
		}
		if (type === 'boolean') {
			return current ? 'true' : 'false';
		}
		if (type !== 'object') {
			return type === 'undefined' || type === 'function' || type === 'symbol'
				? undefined
				: JSON.stringify(current);
		}
	}
	if (Array.isArray(current)) {
		const len = current.length;
		if (len === 0) return '[]';
		let result = '[';
		for (let i = 0; i < len; i++) {
			if (i > 0) result += ',';
			const serialized = serializeSnapshotValue(current[i], i);
			result += serialized === undefined ? 'null' : serialized;
		}
		return result + ']';
	}
	if (
		(current as object).constructor !== Object &&
		(current instanceof String || current instanceof Number || current instanceof Boolean)
	) {
		return JSON.stringify(current);
	}
	const record = current as Record<string, unknown>;
	const keys = Object.keys(record);
	const len = keys.length;
	if (len === 0) {
		return key === 'ratings' ? undefined : '{}';
	}
	if (len <= 16) {
		for (let i = 1; i < len; i++) {
			const currentKey = keys[i];
			let j = i - 1;
			while (j >= 0 && keys[j] > currentKey) {
				keys[j + 1] = keys[j];
				j--;
			}
			keys[j + 1] = currentKey;
		}
	} else {
		keys.sort(compareCodePoint);
	}
	let result = '{';
	let hasEntry = false;
	for (let i = 0; i < len; i++) {
		const propKey = keys[i];
		const propValue = record[propKey];
		if (propValue === undefined) continue;
		const serialized = serializeSnapshotValue(propValue, propKey);
		if (serialized === undefined) continue;
		if (hasEntry) result += ',';
		result +=
			(JSON_ESCAPE_RE.test(propKey) ? JSON.stringify(propKey) : `"${propKey}"`) + ':' + serialized;
		hasEntry = true;
	}
	return result + '}';
}

export function stableKitchenSnapshot(value: unknown): string {
	return serializeSnapshotValue(value, '') as string;
}

function createKitchenRollbackGuard(nextState: AppState): {
	appliedSnapshot: string;
	matches: (currentKitchen: AppState) => boolean;
} {
	const appliedSnapshot = stableKitchenSnapshot(nextState);
	let sanitizedAppliedSnapshot: string | null = null;
	return {
		appliedSnapshot,
		matches(currentKitchen: AppState) {
			const currentSnapshot = stableKitchenSnapshot(currentKitchen);
			if (currentSnapshot === appliedSnapshot) {
				return true;
			}
			sanitizedAppliedSnapshot ??= stableKitchenSnapshot(
				sanitizeKitchenState(JSON.parse(appliedSnapshot))
			);
			return currentSnapshot === sanitizedAppliedSnapshot;
		}
	};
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
	const guard = createKitchenRollbackGuard(nextState);
	return {
		saved,
		nextRecipes,
		nextSession: emptyImportSession(),
		appliedSnapshot: guard.appliedSnapshot,
		rollback(currentKitchen: AppState) {
			if (!guard.matches(currentKitchen)) {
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

export type GeneratedRecipeBatchPreferences = Pick<Preferences, 'diet' | 'allergies'>;

export type GeneratedRecipeBatch = {
	candidates: Recipe[];
	selectedIds: string[];
	reviewing: boolean;
	preferences?: GeneratedRecipeBatchPreferences;
};

export type NutritionRefreshSnapshot = Pick<
	Recipe,
	'servings' | 'ingredients' | 'nutrition' | 'nutritionStale'
>;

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
		reviewing: Boolean(batch.reviewing && candidates.length > 0),
		...(batch.preferences
			? {
					preferences: {
						diet: batch.preferences.diet,
						allergies: batch.preferences.allergies
					}
				}
			: {})
	};
}

export function stageGeneratedRecipes(
	recipes: Recipe[],
	preferences?: GeneratedRecipeBatchPreferences
): GeneratedRecipeBatch {
	const batchPreferences: GeneratedRecipeBatchPreferences | undefined = preferences
		? {
				diet: preferences.diet,
				allergies: preferences.allergies
			}
		: undefined;
	const candidates = deepClone(recipes).map((recipe) => ({
		...recipe,
		provenance: recipe.provenance ?? ('ai-generated' as const)
	}));
	const selectedIds = candidates
		.filter((recipe) =>
			batchPreferences ? !evaluateRecipeConflicts(recipe, batchPreferences).hasConflict : true
		)
		.map((recipe) => recipe.id);
	return {
		candidates,
		selectedIds,
		reviewing: candidates.length > 0,
		...(batchPreferences ? { preferences: batchPreferences } : {})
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
	const guard = createKitchenRollbackGuard(nextState);
	return {
		savedRecipes,
		nextRecipes,
		nextBatch: emptyGeneratedBatch(),
		appliedSnapshot: guard.appliedSnapshot,
		rollback(currentKitchen: AppState) {
			if (!guard.matches(currentKitchen)) {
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
	nutrition: unknown,
	requested?: NutritionRefreshSnapshot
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
	const nextRecipes = kitchen.recipes.slice();
	let updated: Recipe;
	if (requested) {
		const refreshed = applyNutritionRefresh(
			[deepClone(kitchen.recipes[targetIndex])],
			recipeId,
			requested,
			validated
		);
		if (!refreshed) {
			throw new Error('Could not find that recipe in your kitchen.');
		}
		if (!refreshed.applied) {
			const message =
				refreshed.reason === 'nutrition-changed'
					? 'Nutrition changed while reviewing. Kept newer nutrition values.'
					: 'Ingredients or servings changed while reviewing. Refresh nutrition again.';
			if (refreshed.reason === 'quantities-changed') {
				nextRecipes[targetIndex] = refreshed.recipes[0];
			}
			throw Object.assign(new Error(message), {
				reason: refreshed.reason,
				nextRecipes
			});
		}
		updated = refreshed.recipes[0];
		nextRecipes[targetIndex] = updated;
	} else {
		updated = {
			...deepClone(kitchen.recipes[targetIndex]),
			nutrition: { ...validated },
			nutritionStale: false
		};
		nextRecipes[targetIndex] = updated;
	}
	const previousKitchen = deepClone(kitchen);
	const nextState: AppState = { ...previousKitchen, recipes: nextRecipes };
	const guard = createKitchenRollbackGuard(nextState);
	return {
		updated: deepClone(updated),
		nextRecipes,
		appliedSnapshot: guard.appliedSnapshot,
		rollback(currentKitchen: AppState) {
			if (!guard.matches(currentKitchen)) {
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

import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { insertRecipes } from '#lib/recipe-collection.ts';
import {
	createDraftBaseline,
	isDraftNutritionStale,
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import { isStandaloneRecipeUrl } from '#lib/recipe-scraper.ts';
import type { AppState, Recipe } from '#lib/types.ts';

export const MAX_IMPORT_TEXT_LENGTH = 20_000;

export type ImportSession = {
	url: string;
	text: string;
	photo: string;
	photoName: string;
	failedUrl?: string;
	draft: Recipe | null;
	baseline: RecipeDraftBaseline | null;
	assumptions: string[];
	reviewingDraft: boolean;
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
		photo: session.photo,
		photoName: session.photoName,
		...(session.failedUrl ? { failedUrl: session.failedUrl } : {}),
		draft,
		baseline,
		assumptions: [...session.assumptions],
		reviewingDraft: Boolean(session.reviewingDraft && draft !== null)
	};
}

export function hasUnsavedImportContent(session: ImportSession): boolean {
	return Boolean(
		session.url.trim() ||
		session.text.trim() ||
		session.photo ||
		session.draft !== null ||
		session.assumptions.length > 0
	);
}

export function replaceImportSessionWithUrl(
	current: ImportSession,
	url: string
): { session: ImportSession; previous: ImportSession | null } {
	const session: ImportSession = { ...emptyImportSession(), url };
	const replacedContent =
		hasUnsavedImportContent(current) &&
		(current.url !== url ||
			Boolean(current.text.trim()) ||
			Boolean(current.photo) ||
			current.draft !== null ||
			current.assumptions.length > 0);
	return {
		session,
		previous: replacedContent ? cloneImportSession(current) : null
	};
}

export function clearImportLinkInPlace(session: ImportSession): void {
	session.url = '';
	delete session.failedUrl;
}

const NON_UNAVAILABLE_PAGE_ERROR_CODES = new Set([
	'request_cancelled',
	'invalid_input',
	'session_expired',
	'chatgpt_reauth_required',
	'provider_auth',
	'provider_permission_error',
	'model_not_found',
	'host_ai_unavailable',
	'chatgpt_account_not_found',
	'ai_connection_required',
	'output_truncated',
	'upstream_error',
	'payload_too_large',
	'rate_limited',
	'timeout'
]);

export function isUnavailableImportPageError(error: unknown, aborted = false): boolean {
	if (aborted || !error) return false;
	if (error instanceof Error && error.name === 'AbortError') return false;
	const record = typeof error === 'object' ? (error as Record<string, unknown>) : undefined;
	const status = typeof record?.status === 'number' ? record.status : undefined;
	const code = typeof record?.code === 'string' ? record.code : undefined;
	const message =
		error instanceof Error ? error.message : typeof record?.error === 'string' ? record.error : '';
	if (status === 499 || status === 400 || (code && NON_UNAVAILABLE_PAGE_ERROR_CODES.has(code))) {
		return false;
	}
	if (status !== undefined) {
		if (status === 415 || status === 502 || status === 504) return true;
		if (status === 413) return /^Recipe page\b/i.test(message);
		if (status === 422) {
			return (
				code === 'page_unavailable_ai_required' ||
				/readable recipe content|Could not read the linked webpage/i.test(message)
			);
		}
		return false;
	}
	return !/\bcancel(?:led|ed)\b/i.test(message);
}

export function recordImportUrlFailure(session: ImportSession, attemptedUrl?: string): void {
	const normalized = attemptedUrl?.trim() || '';
	if (normalized) {
		session.failedUrl = normalized;
	}
}

export function buildImportCaptureRequest(
	session: Pick<ImportSession, 'url' | 'text' | 'photo' | 'failedUrl'>
): {
	input: { url?: string; sourceUrl?: string; prompt: string; image?: string };
	attemptedUrl?: string;
} {
	const url = session.url.trim();
	const trimmedText = session.text.trim();
	const image = session.photo || undefined;
	const hasFallbackText = Boolean(trimmedText && !isStandaloneRecipeUrl(trimmedText));
	if (url && session.failedUrl === url && (hasFallbackText || image)) {
		return {
			input: {
				sourceUrl: url,
				prompt: session.text,
				...(image ? { image } : {})
			}
		};
	}
	if (!url && isStandaloneRecipeUrl(trimmedText) && session.failedUrl === trimmedText && image) {
		return {
			input: {
				sourceUrl: trimmedText,
				prompt: '',
				image
			}
		};
	}
	if (!url && session.failedUrl && hasFallbackText && session.text.includes(session.failedUrl)) {
		return {
			input: {
				sourceUrl: session.failedUrl,
				prompt: session.text,
				...(image ? { image } : {})
			}
		};
	}
	const attemptedUrl =
		url || (!image && isStandaloneRecipeUrl(trimmedText) ? trimmedText : undefined);
	return {
		input: {
			...(url ? { url } : {}),
			prompt: session.text,
			...(image ? { image } : {})
		},
		...(attemptedUrl ? { attemptedUrl } : {})
	};
}

export function clearImportSourceInPlace(session: ImportSession): ImportSession | null {
	const hadSourceInput = Boolean(session.url.trim() || session.text.trim() || session.photo);
	const previous = hadSourceInput ? cloneImportSession(session) : null;
	session.url = '';
	session.text = '';
	session.photo = '';
	session.photoName = '';
	delete session.failedUrl;
	session.reviewingDraft = false;
	return previous;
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
	return JSON.stringify(value, (_key, entry) => {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
		return Object.fromEntries(
			Object.entries(entry)
				.filter(([, item]) => item !== undefined)
				.sort(([a], [b]) => a.localeCompare(b))
		);
	});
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
	const restoredDraft = deepClone(session.draft ?? saved);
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

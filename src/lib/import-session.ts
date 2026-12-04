import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { insertRecipes } from '#lib/recipe-collection.ts';
import {
	createDraftBaseline,
	isDraftNutritionStale,
	type RecipeDraftBaseline
} from '#lib/recipe-draft.ts';
import type { AppState, Recipe } from '#lib/types.ts';

export const MAX_IMPORT_TEXT_LENGTH = 20_000;

export type ImportSession = {
	url: string;
	text: string;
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

export function replaceImportSessionWithUrl(
	current: ImportSession,
	url: string,
	options?: { owner?: string }
): ReplacedImportSession {
	invalidateImportSessionUndo(current);
	const session: ImportSession = { ...emptyImportSession(), url };
	const replacedContent =
		hasUnsavedImportContent(current) &&
		(current.url !== url ||
			Boolean(current.text.trim()) ||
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

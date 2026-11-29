import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import { hasZeroNutrition, insertRecipes } from '#lib/recipe-collection.ts';
import { parseNutritionEstimate } from '#lib/recipe-detail.ts';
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

export function clearImportSourceInPlace(session: ImportSession): void {
	session.url = '';
	session.text = '';
	session.photo = '';
	session.photoName = '';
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

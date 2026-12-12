import type { NutritionMode, RecipeTab } from './recipe-detail.ts';
import type { Meal, Recipe } from './types.ts';

export type ResumeFocusTarget = 'ask-basil' | null;

export type ActiveCookingSession = {
	recipeId: string;
	completedSteps: number[];
	customServings?: number;
	nutritionMode: NutritionMode;
	tab: RecipeTab;
	scrollTop: number;
	resumeFocusTarget: ResumeFocusTarget;
	mealId?: string | null;
	updatedAt: number;
};

export type ActiveCookingBarMatch = {
	key: string;
	session: ActiveCookingSession;
	recipe: Recipe;
	meal?: Meal | null;
};

export function normalizeStepText(step: string): string {
	return step.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function sanitizeCompletedSteps(
	completedSteps: readonly number[],
	stepCount: number
): number[] {
	if (stepCount <= 0 || completedSteps.length === 0) return [];
	const valid = new Set<number>();
	for (const step of completedSteps) {
		if (Number.isInteger(step) && step >= 0 && step < stepCount) {
			valid.add(step);
		}
	}
	return [...valid].sort((a, b) => a - b);
}

/**
 * Reconcile 0-based `completedSteps` indices across step edits by diffing normalized step text.
 *
 * Uses LCS alignment first so insertions, deletions, and duplicate step strings keep exact
 * positional correspondence, then pairs any remaining unmatched identical normalized steps
 * 1-to-1 so pure step reorders preserve checkmarks while edited or deleted steps clear.
 */
export function reconcileCompletedSteps(
	previousSteps: readonly string[],
	nextSteps: readonly string[],
	completedSteps: readonly number[]
): number[] {
	const sanitized = sanitizeCompletedSteps(completedSteps, previousSteps.length);
	if (sanitized.length === 0 || nextSteps.length === 0) return [];

	const prevNorm = previousSteps.map(normalizeStepText);
	const nextNorm = nextSteps.map(normalizeStepText);

	if (
		prevNorm.length === nextNorm.length &&
		prevNorm.every((text, index) => text === nextNorm[index])
	) {
		return sanitized;
	}

	const m = prevNorm.length;
	const n = nextNorm.length;
	const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	for (let i = m - 1; i >= 0; i -= 1) {
		for (let j = n - 1; j >= 0; j -= 1) {
			if (prevNorm[i] === nextNorm[j]) {
				dp[i][j] = dp[i + 1][j + 1] + 1;
			} else {
				dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
			}
		}
	}

	const prevToNext = new Map<number, number>();
	const matchedNext = new Set<number>();
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (prevNorm[i] === nextNorm[j]) {
			prevToNext.set(i, j);
			matchedNext.add(j);
			i += 1;
			j += 1;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			i += 1;
		} else {
			j += 1;
		}
	}

	// Second pass: pair any remaining unmatched identical normalized steps 1-to-1 (handles reorders).
	const unmatchedNextByText = new Map<string, number[]>();
	for (let nextIndex = 0; nextIndex < n; nextIndex += 1) {
		if (matchedNext.has(nextIndex)) continue;
		const text = nextNorm[nextIndex];
		if (!text) continue;
		const list = unmatchedNextByText.get(text);
		if (list) list.push(nextIndex);
		else unmatchedNextByText.set(text, [nextIndex]);
	}
	for (let prevIndex = 0; prevIndex < m; prevIndex += 1) {
		if (prevToNext.has(prevIndex)) continue;
		const text = prevNorm[prevIndex];
		if (!text) continue;
		const candidates = unmatchedNextByText.get(text);
		if (candidates && candidates.length > 0) {
			const nextIndex = candidates.shift()!;
			prevToNext.set(prevIndex, nextIndex);
			matchedNext.add(nextIndex);
		}
	}

	const remapped = new Set<number>();
	for (const prevIndex of sanitized) {
		const nextIndex = prevToNext.get(prevIndex);
		if (nextIndex !== undefined) remapped.add(nextIndex);
	}
	return [...remapped].sort((a, b) => a - b);
}

export function isCookingSessionActive(session: ActiveCookingSession | undefined): boolean {
	if (!session) return false;
	return session.completedSteps.length > 0 || session.customServings !== undefined;
}

export function findCookingSessionMeal(
	meals: readonly Meal[],
	mealId: string | null | undefined,
	recipeId: string
): Meal | null {
	if (!mealId) return null;
	return meals.find((meal) => meal.id === mealId && meal.recipeId === recipeId) ?? null;
}

export function resolveCookingSessionServings(
	session: ActiveCookingSession | undefined,
	requestedServings: number | undefined,
	recipeServings: number
): number {
	if (session?.customServings !== undefined) return session.customServings;
	if (requestedServings !== undefined) return requestedServings;
	return recipeServings;
}

export function cloneCookingSession(
	session: ActiveCookingSession | undefined
): ActiveCookingSession | undefined {
	if (!session) return undefined;
	return {
		...session,
		completedSteps: [...session.completedSteps]
	};
}

export function pickLatestActiveCookingSession(
	sessions: Record<string, ActiveCookingSession>,
	ownerPrefix: string,
	recipesById: Map<string, Recipe>,
	meals?: readonly Meal[]
): ActiveCookingBarMatch | null {
	let best: ActiveCookingBarMatch | null = null;
	for (const [key, session] of Object.entries(sessions)) {
		if (!key.startsWith(ownerPrefix)) continue;
		if (!isCookingSessionActive(session)) continue;
		const recipe = recipesById.get(session.recipeId);
		if (!recipe) continue;
		if (!best || session.updatedAt > best.session.updatedAt) {
			best = { key, session, recipe };
		}
	}
	if (best && meals) {
		best.meal = findCookingSessionMeal(meals, best.session.mealId, best.recipe.id);
	}
	return best;
}

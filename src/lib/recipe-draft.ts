import { prefixSafeLabel } from '#lib/aria-labels.ts';
import { hasZeroNutrition } from '#lib/recipe-collection.ts';
import type { Recipe, RecipeIngredient } from '#lib/types.ts';

export const MAX_SERVINGS = 10_000;
export const MAX_COOKING_TIME = 100_000;
export const MAX_INGREDIENT_QUANTITY = 1_000_000;
export const MAX_SHOPPING_QUANTITY = 1_000_000;
export const MAX_NUTRITION_VALUE = 1_000_000;
export const MAX_DRAFT_INGREDIENTS = 60;
export const MAX_DRAFT_STEPS = 40;
export const MAX_RECIPE_TAGS = 30;
export const MAX_RECIPE_TAG_LENGTH = 100;
export const MAX_IMPORT_NOTES = 30;
export const MAX_IMPORT_NOTE_LENGTH = 300;

export function parseRecipeTags(tagsText: string): string[] {
	return [
		...new Set(
			tagsText
				.split(',')
				.map((tag) => tag.trim())
				.filter(Boolean)
		)
	];
}

export function formatRecipeTags(tags: readonly string[] | null | undefined): string {
	return Array.isArray(tags) ? tags.join(', ') : '';
}

export function normalizeImportNotes(notes: readonly string[] | null | undefined): string[] {
	if (!Array.isArray(notes)) return [];
	return notes
		.filter((note): note is string => typeof note === 'string')
		.map((note) => note.trim().slice(0, MAX_IMPORT_NOTE_LENGTH).trim())
		.filter(Boolean)
		.slice(0, MAX_IMPORT_NOTES);
}

export const DRAFT_ADD_INGREDIENT_LABEL = prefixSafeLabel('Add', 'ingredient');
export const DRAFT_ADD_STEP_LABEL = prefixSafeLabel('Add', 'step');
export const DRAFT_ADD_INGREDIENT_ROW_LABEL = prefixSafeLabel(DRAFT_ADD_INGREDIENT_LABEL, 'row');
export const DRAFT_ADD_STEP_ROW_LABEL = prefixSafeLabel(DRAFT_ADD_STEP_LABEL, 'row');

export const NUTRITION_FIELDS: readonly [keyof Recipe['nutrition'], string][] = [
	['calories', 'Calories (kcal)'],
	['fat', 'Fat (g)'],
	['saturatedFat', 'Saturated fat (g)'],
	['sodium', 'Sodium (mg)'],
	['carbs', 'Carbohydrates (g)'],
	['fiber', 'Fiber (g)'],
	['sugar', 'Sugar (g)'],
	['protein', 'Protein (g)']
];

export function insertDraftItem<T>(
	items: readonly T[],
	afterIndex: number,
	item: T,
	limit: number
): { items: T[]; index: number } | null {
	if (items.length >= limit) return null;
	const index = Math.max(0, Math.min(items.length, afterIndex + 1));
	const next = [...items];
	next.splice(index, 0, item);
	return { items: next, index };
}

export function moveDraftItem<T>(
	items: readonly T[],
	index: number,
	direction: -1 | 1
): { items: T[]; index: number } | null {
	const targetIndex = index + direction;
	if (index < 0 || index >= items.length || targetIndex < 0 || targetIndex >= items.length) {
		return null;
	}
	const next = [...items];
	[next[index], next[targetIndex]] = [next[targetIndex], next[index]];
	return { items: next, index: targetIndex };
}

export type RecipeEditorSnapshot = {
	draft: Recipe;
	tagsText: string;
};

export function hasRecipeEditorChanges(
	initial: RecipeEditorSnapshot,
	current: RecipeEditorSnapshot
): boolean {
	const a = initial.draft;
	const b = current.draft;
	const notesA = a.importNotes ?? [];
	const notesB = b.importNotes ?? [];
	if (
		a.title !== b.title ||
		!Object.is(a.time, b.time) ||
		!Object.is(a.servings, b.servings) ||
		a.cuisine !== b.cuisine ||
		a.difficulty !== b.difficulty ||
		a.description !== b.description ||
		a.image !== b.image ||
		initial.tagsText !== current.tagsText ||
		a.ingredients.length !== b.ingredients.length ||
		a.steps.length !== b.steps.length ||
		notesA.length !== notesB.length
	) {
		return true;
	}
	for (let i = 0; i < a.ingredients.length; i++) {
		const left = a.ingredients[i];
		const right = b.ingredients[i];
		if (
			left.name !== right.name ||
			!Object.is(left.quantity, right.quantity) ||
			left.unit !== right.unit
		) {
			return true;
		}
	}
	for (let i = 0; i < a.steps.length; i++) {
		if (a.steps[i] !== b.steps[i]) return true;
	}
	for (let i = 0; i < notesA.length; i++) {
		if (notesA[i] !== notesB[i]) return true;
	}
	for (const [key] of NUTRITION_FIELDS) {
		if (!Object.is(a.nutrition[key], b.nutrition[key])) return true;
	}
	return false;
}

type DisclosureLike = {
	open: boolean;
	parentElement: { closest(selector: string): unknown } | null;
};

export function openClosedImportNotes(control: { closest(selector: string): unknown }): boolean {
	let opened = false;
	let current = control.closest('details.import-notes') as DisclosureLike | null;
	while (current && typeof current === 'object' && 'open' in current) {
		if (!current.open) {
			current.open = true;
			opened = true;
		}
		current = (current.parentElement?.closest('details.import-notes') ??
			null) as DisclosureLike | null;
	}
	return opened;
}

export function controlLabelText(control: {
	getAttribute(name: string): string | null;
	closest(selector: string): unknown;
}): string {
	const aria = control.getAttribute('aria-label')?.trim();
	if (aria) return aria;
	const label = control.closest('label') as {
		cloneNode?: (deep?: boolean) => {
			querySelectorAll?: (selector: string) => Iterable<{ remove(): void }>;
			textContent?: string | null;
		};
		textContent?: string | null;
	} | null;
	if (label?.cloneNode) {
		const clone = label.cloneNode(true);
		if (clone.querySelectorAll) {
			for (const child of clone.querySelectorAll('input, textarea, select')) {
				child.remove();
			}
		}
		const text = clone.textContent?.trim();
		if (text) return text;
	} else if (label?.textContent?.trim()) {
		return label.textContent.trim();
	}
	return 'this field';
}

export function describeInvalidControl(control: {
	type?: string;
	min?: string;
	max?: string;
	validationMessage?: string;
	validity?: {
		valueMissing?: boolean;
		badInput?: boolean;
		rangeUnderflow?: boolean;
		rangeOverflow?: boolean;
	};
	getAttribute(name: string): string | null;
	closest(selector: string): unknown;
}): string {
	const name = controlLabelText(control);
	if (control.type === 'number') {
		const min = control.min !== undefined && control.min !== '' ? Number(control.min) : null;
		const max = control.max !== undefined && control.max !== '' ? Number(control.max) : null;
		if (min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max)) {
			if (min === 0) {
				return `Enter a number from 0 to ${max.toLocaleString('en-US')} for ${name}.`;
			}
			if (min >= 1) {
				return `Enter a number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')} for ${name}.`;
			}
			return `Enter a quantity greater than 0 and up to ${max.toLocaleString('en-US')} for ${name}.`;
		}
	}
	if (control.validity?.valueMissing) {
		return `Enter a value for ${name}.`;
	}
	const detail = control.validationMessage?.trim();
	return detail ? `${name}: ${detail}` : `Check the value for ${name}.`;
}

export type RecipeDraftBaseline = Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'> & {
	lastServings?: number;
	lastIngredients?: RecipeIngredient[];
	lastNutrition?: Recipe['nutrition'];
	nutritionAtRecipeChange?: Recipe['nutrition'];
	staleAfterRecipeChange?: boolean;
};

function cloneBaselineIngredients(ingredients: readonly RecipeIngredient[]): RecipeIngredient[] {
	return ingredients.map((item) => ({
		name: typeof item.name === 'string' ? item.name.trim() : '',
		quantity: item.quantity,
		unit: typeof item.unit === 'string' ? item.unit.trim() : ''
	}));
}

export function createDraftBaseline(recipe: RecipeDraftBaseline): RecipeDraftBaseline {
	return {
		servings: recipe.servings,
		ingredients: cloneBaselineIngredients(recipe.ingredients),
		nutrition: { ...recipe.nutrition }
	};
}

export function isValidServings(value: unknown): value is number {
	return (
		typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_SERVINGS
	);
}

export function isValidNutrition(nutrition: Recipe['nutrition'] | null | undefined): boolean {
	if (!nutrition || typeof nutrition !== 'object') return false;
	return NUTRITION_FIELDS.every(([key]) => {
		const value = nutrition[key];
		return (
			typeof value === 'number' &&
			Number.isFinite(value) &&
			value >= 0 &&
			value <= MAX_NUTRITION_VALUE
		);
	});
}

export function isCompleteNonZeroNutrition(
	nutrition: Recipe['nutrition'] | null | undefined
): boolean {
	return Boolean(nutrition && isValidNutrition(nutrition) && !hasZeroNutrition(nutrition));
}

function sameIngredients(a: RecipeIngredient[], b: RecipeIngredient[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((item, index) => {
		const leftName = typeof item.name === 'string' ? item.name.trim() : '';
		const rightName = typeof b[index].name === 'string' ? b[index].name.trim() : '';
		const leftUnit = typeof item.unit === 'string' ? item.unit.trim() : '';
		const rightUnit = typeof b[index].unit === 'string' ? b[index].unit.trim() : '';
		return (
			leftName === rightName &&
			Object.is(item.quantity, b[index].quantity) &&
			leftUnit === rightUnit
		);
	});
}

function sameNutritionExact(a: Recipe['nutrition'], b: Recipe['nutrition']): boolean {
	return NUTRITION_FIELDS.every(([key]) => Object.is(a[key], b[key]));
}

export function hasIngredientsOrServingsChanged(
	draft: Pick<Recipe, 'servings' | 'ingredients'>,
	baseline: Pick<Recipe, 'servings' | 'ingredients'>
): boolean {
	return (
		!Object.is(draft.servings, baseline.servings) ||
		!sameIngredients(draft.ingredients, baseline.ingredients)
	);
}

export function hasNutritionChanged(
	nutrition: Recipe['nutrition'],
	baselineNutrition: Recipe['nutrition']
): boolean {
	return NUTRITION_FIELDS.some(([key]) => nutrition[key] !== baselineNutrition[key]);
}

function cloneBaselineNutrition(nutrition: Recipe['nutrition']): Recipe['nutrition'] {
	return {
		calories: nutrition.calories,
		fat: nutrition.fat,
		saturatedFat: nutrition.saturatedFat,
		sodium: nutrition.sodium,
		carbs: nutrition.carbs,
		fiber: nutrition.fiber,
		sugar: nutrition.sugar,
		protein: nutrition.protein
	};
}

export function syncDraftBaseline(
	draft: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'>,
	baseline: RecipeDraftBaseline | null | undefined
): RecipeDraftBaseline {
	const currentServings = draft.servings;
	const normalizedIngredients = cloneBaselineIngredients(draft.ingredients);
	const normalizedNutrition = cloneBaselineNutrition(draft.nutrition);
	if (!baseline) {
		return {
			servings: currentServings,
			ingredients: normalizedIngredients,
			nutrition: normalizedNutrition
		};
	}
	const prevServings =
		'lastServings' in baseline ? (baseline.lastServings as number) : baseline.servings;
	const prevIngredients = baseline.lastIngredients ?? baseline.ingredients;
	const prevNutrition = baseline.lastNutrition ?? baseline.nutrition;

	const recipeStepChanged =
		!Object.is(currentServings, prevServings) ||
		!sameIngredients(normalizedIngredients, prevIngredients);
	const nutritionStepChanged = !sameNutritionExact(normalizedNutrition, prevNutrition);

	if (!recipeStepChanged && !nutritionStepChanged) {
		return baseline;
	}

	let nutritionAtRecipeChange = baseline.nutritionAtRecipeChange
		? { ...baseline.nutritionAtRecipeChange }
		: undefined;
	let staleAfterRecipeChange = Boolean(baseline.staleAfterRecipeChange);

	if (recipeStepChanged && !nutritionStepChanged) {
		if (
			!hasIngredientsOrServingsChanged(
				{ servings: currentServings, ingredients: normalizedIngredients },
				baseline
			)
		) {
			nutritionAtRecipeChange = undefined;
			staleAfterRecipeChange = false;
		} else {
			nutritionAtRecipeChange = { ...normalizedNutrition };
			staleAfterRecipeChange = true;
		}
	} else if (!recipeStepChanged && nutritionStepChanged) {
		const referenceNutrition = nutritionAtRecipeChange ?? baseline.nutrition;
		if (
			isCompleteNonZeroNutrition(normalizedNutrition) &&
			hasNutritionChanged(normalizedNutrition, referenceNutrition)
		) {
			staleAfterRecipeChange = false;
		} else if (
			nutritionAtRecipeChange !== undefined ||
			hasIngredientsOrServingsChanged(
				{ servings: currentServings, ingredients: normalizedIngredients },
				baseline
			)
		) {
			staleAfterRecipeChange = true;
		}
	} else {
		const referenceNutrition = nutritionAtRecipeChange ?? baseline.nutrition;
		if (
			isCompleteNonZeroNutrition(normalizedNutrition) &&
			hasNutritionChanged(normalizedNutrition, referenceNutrition)
		) {
			staleAfterRecipeChange = false;
		} else {
			nutritionAtRecipeChange = { ...normalizedNutrition };
			staleAfterRecipeChange = true;
		}
	}

	return {
		servings: baseline.servings,
		ingredients: cloneBaselineIngredients(baseline.ingredients),
		nutrition: cloneBaselineNutrition(baseline.nutrition),
		lastServings: currentServings,
		lastIngredients: normalizedIngredients,
		lastNutrition: normalizedNutrition,
		...(nutritionAtRecipeChange ? { nutritionAtRecipeChange } : {}),
		staleAfterRecipeChange
	};
}

export function isDraftNutritionStale(
	draft: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'> & { nutritionStale?: boolean },
	baseline: RecipeDraftBaseline | null | undefined
): boolean {
	if (!isCompleteNonZeroNutrition(draft.nutrition)) return true;
	if (!baseline) return Boolean(draft.nutritionStale);
	if (baseline.staleAfterRecipeChange) return true;
	const referenceNutrition = baseline.nutritionAtRecipeChange ?? baseline.nutrition;
	if (hasNutritionChanged(draft.nutrition, referenceNutrition)) return false;
	if (hasIngredientsOrServingsChanged(draft, baseline)) return true;
	return Boolean(draft.nutritionStale);
}

export function resolveUpsertedNutritionStale(
	previous: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition' | 'nutritionStale'> | undefined,
	updated: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition' | 'provenance' | 'nutritionStale'>,
	nutritionNeedsRefresh: boolean
): boolean | undefined {
	const completeNonZero = isCompleteNonZeroNutrition(updated.nutrition);
	if (!previous) {
		if (updated.provenance === 'manual' && !completeNonZero) return true;
		return updated.nutritionStale;
	}
	const nutritionChanged = hasNutritionChanged(updated.nutrition, previous.nutrition);
	if (nutritionNeedsRefresh) {
		if (nutritionChanged && completeNonZero && updated.nutritionStale !== true) {
			return false;
		}
		return true;
	}
	if (updated.provenance === 'manual' && !completeNonZero) {
		return true;
	}
	if (nutritionChanged) {
		return !completeNonZero;
	}
	if (previous.nutritionStale) {
		return true;
	}
	return updated.nutritionStale;
}

export function shouldOpenDraftNutrition(
	draft:
		| (Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'> & { nutritionStale?: boolean })
		| null
		| undefined,
	baseline?: RecipeDraftBaseline | null
): boolean {
	if (!draft) return false;
	return !isValidNutrition(draft.nutrition) || isDraftNutritionStale(draft, baseline);
}

export type DraftValidationResult =
	| {
			ok: true;
			recipe: Recipe;
	  }
	| {
			ok: false;
			error: string;
			nutritionInvalid: boolean;
	  };

export function validateRecipeDraft(
	draft: Recipe,
	options?: {
		baseline?: RecipeDraftBaseline | null;
		assumptions?: string[];
		tagsText?: string;
	}
): DraftValidationResult {
	const title = typeof draft.title === 'string' ? draft.title.trim() : '';
	const ingredients = Array.isArray(draft.ingredients)
		? draft.ingredients.map((item) => ({
				...item,
				name: typeof item.name === 'string' ? item.name.trim() : '',
				unit: typeof item.unit === 'string' ? item.unit.trim() : ''
			}))
		: [];
	const steps = Array.isArray(draft.steps)
		? draft.steps.map((step) => (typeof step === 'string' ? step.trim() : '')).filter(Boolean)
		: [];
	const tags =
		options?.tagsText !== undefined
			? parseRecipeTags(options.tagsText)
			: Array.isArray(draft.tags)
				? [
						...new Set(
							draft.tags
								.filter((tag): tag is string => typeof tag === 'string')
								.map((tag) => tag.trim())
								.filter(Boolean)
						)
					]
				: null;
	const tagsValid =
		tags !== null &&
		tags.length <= MAX_RECIPE_TAGS &&
		tags.every((tag) => tag.length <= MAX_RECIPE_TAG_LENGTH);
	const nutritionValid = isValidNutrition(draft.nutrition);
	const coreValid =
		title.length >= 1 &&
		title.length <= 200 &&
		typeof draft.description === 'string' &&
		draft.description.length <= 10_000 &&
		typeof draft.cuisine === 'string' &&
		draft.cuisine.length <= 100 &&
		typeof draft.difficulty === 'string' &&
		draft.difficulty.length <= 80 &&
		typeof draft.time === 'number' &&
		Number.isInteger(draft.time) &&
		draft.time >= 1 &&
		draft.time <= MAX_COOKING_TIME &&
		isValidServings(draft.servings) &&
		ingredients.length >= 1 &&
		ingredients.length <= MAX_DRAFT_INGREDIENTS &&
		ingredients.every(
			(item) =>
				item.name.length >= 1 &&
				item.name.length <= 100 &&
				item.unit.length >= 1 &&
				item.unit.length <= 40 &&
				typeof item.quantity === 'number' &&
				Number.isFinite(item.quantity) &&
				item.quantity > 0 &&
				item.quantity <= MAX_INGREDIENT_QUANTITY
		) &&
		steps.length >= 1 &&
		steps.length <= MAX_DRAFT_STEPS &&
		steps.every((step) => step.length <= 10_000);

	if (!coreValid || !nutritionValid || !tagsValid) {
		const error =
			!coreValid && !nutritionValid
				? 'Check the title, cooking time, whole servings (1–10,000), ingredient quantities, cooking steps, and nutrition values.'
				: !nutritionValid
					? 'Enter nutrition values between 0 and 1,000,000 for every field.'
					: !coreValid
						? 'Add a title, whole cooking time and servings (1–10,000), at least one ingredient with a quantity and unit, and a cooking step.'
						: tags && tags.length > MAX_RECIPE_TAGS
							? 'Use 30 tags or fewer.'
							: 'Keep each tag under 100 characters.';
		return {
			ok: false,
			error,
			nutritionInvalid: !nutritionValid
		};
	}

	const syncedBaseline = options?.baseline
		? syncDraftBaseline({ ...draft, ingredients }, options.baseline)
		: options?.baseline;
	const nutritionStale = isDraftNutritionStale({ ...draft, ingredients }, syncedBaseline);
	return {
		ok: true,
		recipe: {
			...draft,
			title,
			description: draft.description.trim().slice(0, 10_000),
			cuisine: draft.cuisine.trim().slice(0, 100),
			difficulty: draft.difficulty.trim().slice(0, 80),
			tags,
			ingredients,
			steps,
			nutrition: { ...draft.nutrition },
			...(options?.assumptions !== undefined
				? {
						importNotes: normalizeImportNotes(options.assumptions)
					}
				: draft.importNotes !== undefined
					? {
							importNotes: normalizeImportNotes(draft.importNotes)
						}
					: {}),
			nutritionStale,
			saved: true
		}
	};
}

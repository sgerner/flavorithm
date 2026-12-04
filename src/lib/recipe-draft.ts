import { prefixSafeLabel } from '#lib/aria-labels.ts';
import type { Recipe, RecipeIngredient } from '#lib/types.ts';
import { formatQuantityText, parseQuantityText, roundRecipeQuantity } from './domain.ts';
import { isSectionHeaderLine, isStepsSectionHeading, normalizeSteps } from './recipe-scraper.ts';

export const MAX_SERVINGS = 10_000;
export const MAX_COOKING_TIME = 100_000;
export const MAX_INGREDIENT_QUANTITY = 1_000_000;
export const MAX_SHOPPING_QUANTITY = 1_000_000;
export const MAX_NUTRITION_VALUE = 1_000_000;
export const MAX_DRAFT_INGREDIENTS = 60;
export const MAX_DRAFT_STEPS = 40;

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
	quantityInputs?: readonly string[];
	pasteStepsText?: string;
};

export function parseIngredientQuantity(value: unknown): number | null {
	if (typeof value === 'number') {
		if (!Number.isFinite(value) || value <= 0 || value > MAX_INGREDIENT_QUANTITY) return null;
		const rounded = roundRecipeQuantity(value);
		return rounded > 0 && rounded <= MAX_INGREDIENT_QUANTITY ? rounded : null;
	}
	if (typeof value === 'string') {
		const parsed = parseQuantityText(value);
		if (parsed === null || parsed <= 0 || parsed > MAX_INGREDIENT_QUANTITY) return null;
		return parsed;
	}
	return null;
}

export function formatIngredientQuantity(value: unknown): string {
	if (typeof value === 'string') {
		const parsed = parseIngredientQuantity(value);
		return parsed !== null ? formatQuantityText(parsed) : value;
	}
	if (typeof value !== 'number' || !Number.isFinite(value)) return '';
	if (value <= 0) return String(value);
	return formatQuantityText(value);
}

export function quantitiesEqual(left: number, right: number): boolean {
	return Math.abs(left - right) <= 5e-7;
}

export function formatDraftQuantityInputs(ingredients: readonly RecipeIngredient[]): string[] {
	return ingredients.map((item) => formatIngredientQuantity(item.quantity));
}

export function displayDraftQuantityInput(raw: string | undefined, quantity: number): string {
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

export function normalizeDraftQuantityInput(
	raw: string | undefined
): { quantity: number; text: string } | null {
	if (raw === undefined) return null;
	const parsed = parseIngredientQuantity(raw);
	if (parsed === null) return null;
	return { quantity: parsed, text: raw.trim() };
}

export type PasteStepsResult =
	{ ok: true; steps: string[]; firstInsertedIndex: number } | { ok: false; error: string };

export function parsePastedSteps(rawText: string): string[] {
	const lines = rawText
		.slice(0, 20_000)
		.split(/\r?\n/)
		.filter((line) => !isSectionHeaderLine(line) && !isStepsSectionHeading(line));
	return normalizeSteps(lines, Number.MAX_SAFE_INTEGER);
}

export function applyPastedSteps(
	existing: readonly string[],
	rawText: string,
	options?: { limit?: number; replaceIndex?: number }
): PasteStepsResult {
	const limit = options?.limit ?? MAX_DRAFT_STEPS;
	const bounded = rawText.slice(0, 20_000);
	if (!bounded.trim()) {
		return { ok: false, error: 'Enter at least one cooking step to add.' };
	}
	const parsed = parsePastedSteps(bounded);
	if (parsed.length === 0) {
		return { ok: false, error: 'Enter at least one cooking step to add.' };
	}
	if (options?.replaceIndex !== undefined) {
		const idx = options.replaceIndex;
		if (idx >= 0 && idx < existing.length) {
			const replaceTarget = existing[idx].trim() === '';
			const before = existing.slice(0, replaceTarget ? idx : idx + 1);
			const after = existing.slice(idx + 1);
			const combined = [...before, ...parsed, ...after];
			if (combined.length > limit) {
				return { ok: false, error: `Use ${limit} steps or fewer.` };
			}
			return {
				ok: true,
				steps: combined,
				firstInsertedIndex: before.length
			};
		}
	}
	const replaceStarter =
		existing.length === 0 || (existing.length === 1 && existing[0].trim() === '');
	const base = replaceStarter ? [] : [...existing];
	const combined = [...base, ...parsed];
	if (combined.length > limit) {
		return { ok: false, error: `Use ${limit} steps or fewer.` };
	}
	return {
		ok: true,
		steps: combined,
		firstInsertedIndex: base.length
	};
}

export function hasRecipeEditorChanges(
	initial: RecipeEditorSnapshot,
	current: RecipeEditorSnapshot
): boolean {
	const a = initial.draft;
	const b = current.draft;
	if (
		a.title !== b.title ||
		!Object.is(a.time, b.time) ||
		!Object.is(a.servings, b.servings) ||
		a.cuisine !== b.cuisine ||
		a.difficulty !== b.difficulty ||
		a.description !== b.description ||
		a.image !== b.image ||
		initial.tagsText !== current.tagsText ||
		(initial.pasteStepsText ?? '').trim() !== (current.pasteStepsText ?? '').trim() ||
		a.ingredients.length !== b.ingredients.length ||
		a.steps.length !== b.steps.length
	) {
		return true;
	}
	for (let i = 0; i < a.ingredients.length; i++) {
		const left = a.ingredients[i];
		const right = b.ingredients[i];
		const leftQty = parseIngredientQuantity(left.quantity);
		const rightQty = parseIngredientQuantity(right.quantity);
		const qtyChanged =
			leftQty !== null && rightQty !== null
				? !quantitiesEqual(leftQty, rightQty)
				: leftQty !== rightQty ||
					(initial.quantityInputs !== undefined &&
						current.quantityInputs !== undefined &&
						(initial.quantityInputs[i] ?? '').trim() !==
							(current.quantityInputs[i] ?? '').trim()) ||
					(initial.quantityInputs === undefined &&
						current.quantityInputs === undefined &&
						!Object.is(left.quantity, right.quantity));
		if (left.name !== right.name || qtyChanged || left.unit !== right.unit) {
			return true;
		}
	}
	for (let i = 0; i < a.steps.length; i++) {
		if (a.steps[i] !== b.steps[i]) return true;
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
	value?: string;
	className?: string;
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
	const classes = (control.className ?? control.getAttribute('class') ?? '').split(/\s+/);
	if (classes.includes('ingredient-quantity') || control.getAttribute('inputmode') === 'decimal') {
		if (control.value === undefined || parseIngredientQuantity(control.value) === null) {
			return `Enter a quantity greater than 0 and up to ${MAX_INGREDIENT_QUANTITY.toLocaleString('en-US')} for ${name}.`;
		}
	}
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

export type RecipeDraftBaseline = Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'>;

export function createDraftBaseline(recipe: RecipeDraftBaseline): RecipeDraftBaseline {
	return {
		servings: recipe.servings,
		ingredients: recipe.ingredients.map((item) => ({
			name: item.name.trim(),
			quantity: item.quantity,
			unit: item.unit.trim()
		})),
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

function sameIngredients(a: RecipeIngredient[], b: RecipeIngredient[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((item, index) => {
		const other = b[index];
		const leftQty = parseIngredientQuantity(item.quantity);
		const rightQty = parseIngredientQuantity(other.quantity);
		const sameQty =
			leftQty !== null && rightQty !== null
				? quantitiesEqual(leftQty, rightQty)
				: Object.is(item.quantity, other.quantity);
		return (
			item.name.trim() === other.name.trim() && sameQty && item.unit.trim() === other.unit.trim()
		);
	});
}

export function hasIngredientsOrServingsChanged(
	draft: Pick<Recipe, 'servings' | 'ingredients'>,
	baseline: Pick<Recipe, 'servings' | 'ingredients'>
): boolean {
	return (
		draft.servings !== baseline.servings ||
		!sameIngredients(draft.ingredients, baseline.ingredients)
	);
}

export function hasNutritionChanged(
	nutrition: Recipe['nutrition'],
	baselineNutrition: Recipe['nutrition']
): boolean {
	return NUTRITION_FIELDS.some(([key]) => nutrition[key] !== baselineNutrition[key]);
}

export function isDraftNutritionStale(
	draft: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'> & { nutritionStale?: boolean },
	baseline: RecipeDraftBaseline | null | undefined
): boolean {
	if (!baseline) return Boolean(draft.nutritionStale);
	if (hasNutritionChanged(draft.nutrition, baseline.nutrition)) return false;
	if (hasIngredientsOrServingsChanged(draft, baseline)) return true;
	return Boolean(draft.nutritionStale);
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
	options?: { baseline?: RecipeDraftBaseline | null; assumptions?: string[] }
): DraftValidationResult {
	const title = typeof draft.title === 'string' ? draft.title.trim() : '';
	const resolvedIngredients = Array.isArray(draft.ingredients)
		? draft.ingredients.map((item) => {
				const parsedQuantity = parseIngredientQuantity(item.quantity);
				return {
					...item,
					name: typeof item.name === 'string' ? item.name.trim() : '',
					quantity: parsedQuantity ?? Number.NaN,
					unit: typeof item.unit === 'string' ? item.unit.trim() : ''
				};
			})
		: [];
	const steps = Array.isArray(draft.steps)
		? draft.steps.map((step) => (typeof step === 'string' ? step.trim() : '')).filter(Boolean)
		: [];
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
		resolvedIngredients.length >= 1 &&
		resolvedIngredients.length <= MAX_DRAFT_INGREDIENTS &&
		resolvedIngredients.every(
			(item) =>
				item.name.length >= 1 &&
				item.name.length <= 100 &&
				item.unit.length >= 1 &&
				item.unit.length <= 40 &&
				Number.isFinite(item.quantity) &&
				item.quantity > 0 &&
				item.quantity <= MAX_INGREDIENT_QUANTITY
		) &&
		steps.length >= 1 &&
		steps.length <= MAX_DRAFT_STEPS &&
		steps.every((step) => step.length <= 10_000);

	if (!coreValid || !nutritionValid) {
		const error =
			!coreValid && !nutritionValid
				? 'Check the title, cooking time, whole servings (1–10,000), ingredient quantities, cooking steps, and nutrition values.'
				: !nutritionValid
					? 'Enter nutrition values between 0 and 1,000,000 for every field.'
					: 'Add a title, whole cooking time and servings (1–10,000), at least one ingredient with a quantity and unit, and a cooking step.';
		return {
			ok: false,
			error,
			nutritionInvalid: !nutritionValid
		};
	}

	const ingredients = resolvedIngredients;
	const nutritionStale = isDraftNutritionStale({ ...draft, ingredients }, options?.baseline);
	return {
		ok: true,
		recipe: {
			...draft,
			title,
			description: draft.description.trim().slice(0, 10_000),
			cuisine: draft.cuisine.trim().slice(0, 100),
			difficulty: draft.difficulty.trim().slice(0, 80),
			ingredients,
			steps,
			nutrition: { ...draft.nutrition },
			...(options?.assumptions !== undefined
				? {
						importNotes: options.assumptions
							.map((note) => note.trim().slice(0, 300))
							.filter(Boolean)
							.slice(0, 30)
					}
				: {}),
			nutritionStale,
			saved: true
		}
	};
}

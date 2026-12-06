import { z } from 'zod';
import type { AppState, Ingredient, ShoppingItem } from './types.ts';
import { MAX_RECIPES } from './recipe-collection.ts';
import { applyRecipeRating } from './recipe-detail.ts';
import { MAX_SERVINGS } from './recipe-draft.ts';
import {
	activeMealPlanScopes,
	addDaysToCalendarKey,
	affectedMealPlanScopes,
	clearScopeDismissals,
	clearShoppingDismissal,
	completeMeal,
	completeRecipe,
	convertCompatibleQuantity,
	deleteMeal,
	deleteRecipe,
	expiryStatus,
	formatRangeScopeKey,
	MAX_MEALS,
	normalizeName,
	parseMealPlanScope,
	promoteSampleIngredient,
	recordShoppingDismissal,
	refreshMealPlanScope,
	refreshMealPlanScopes,
	refreshRecipeShopping,
	resolvePantryRestockBaseline,
	retireCheckedShoppingItems,
	shoppingDismissalLimitMessage,
	shoppingRequirementKey,
	toCanonicalShoppingItem,
	unitInfo,
	upsertMeal,
	upsertRecipe,
	validateShoppingDateRange,
	weekStartForDate
} from './kitchen-workflows.ts';

const id = z.string().trim().min(1).max(100);
const text = z.string().max(10000);
const quantity = z.number().nonnegative().max(1000000);
const nutrition = z.object({
	calories: quantity,
	fat: quantity,
	saturatedFat: quantity,
	sodium: quantity,
	carbs: quantity,
	fiber: quantity,
	sugar: quantity,
	protein: quantity
});
function isPublicHttpsButlerUrl(value: string): boolean {
	if (!value || value.length > 4000) return false;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && !url.username && !url.password;
	} catch {
		return false;
	}
}

export function isAllowedButlerSource(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return true;
	if (trimmed.startsWith('//')) return false;
	const compact = trimmed.replace(/[\u0000-\u0020]+/g, '');
	if (
		/^(?:javascript|data|vbscript|file|ftp|ftps|ws|wss|blob|filesystem|about|chrome|view-source|mailto|tel):/i.test(
			compact
		)
	) {
		return false;
	}
	if (/^https?:/i.test(compact)) {
		return /^https:\/\//i.test(trimmed) && isPublicHttpsButlerUrl(trimmed);
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s]/.test(trimmed)) {
		return false;
	}
	return true;
}

function normalizeButlerRecipeAttribution(
	inputRecipe: z.infer<typeof recipe>
): AppState['recipes'][number] {
	const { source: rawSource, sourceName: rawSourceName, ...rest } = inputRecipe;
	let source: string | undefined;
	let sourceName: string | undefined =
		rawSourceName !== undefined ? rawSourceName.trim().slice(0, 200) : undefined;

	if (rawSource !== undefined) {
		const trimmedSource = rawSource.trim();
		if (!trimmedSource) {
			source = '';
		} else if (/^https:\/\//i.test(trimmedSource) && isPublicHttpsButlerUrl(trimmedSource)) {
			source = trimmedSource;
		} else {
			sourceName = (sourceName || trimmedSource).slice(0, 200);
		}
	}

	return {
		...rest,
		...(source !== undefined ? { source } : {}),
		...(sourceName !== undefined ? { sourceName } : {})
	};
}
const recipe = z.object({
	id,
	title: z.string().trim().min(1).max(200),
	description: text,
	image: z
		.string()
		.max(4000)
		.refine(
			(value) =>
				!value ||
				value.startsWith('/recipe-covers/') ||
				value.startsWith('/api/recipe-covers/') ||
				/^https?:\/\//.test(value),
			'Use an HTTP image URL or a recipe cover.'
		),
	time: quantity,
	servings: z.number().min(1).max(10000),
	difficulty: z.string().max(80),
	cuisine: z.string().max(100),
	tags: z.array(z.string().max(100)).max(100),
	ingredients: z
		.array(
			z.object({ name: z.string().trim().min(1).max(200), quantity, unit: z.string().max(40) })
		)
		.max(250),
	steps: z.array(text).max(200),
	nutrition,
	source: z
		.string()
		.max(4000)
		.refine(
			isAllowedButlerSource,
			'Use a public HTTPS recipe URL without credentials, or plain-text source attribution.'
		)
		.optional(),
	sourceName: z.string().max(200).optional(),
	provenance: z.enum(['web-import', 'ai-generated', 'manual']).optional(),
	importNotes: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
	nutritionStale: z.boolean().optional(),
	rating: z.number().min(0).max(5).optional(),
	saved: z.boolean().optional(),
	sampleSaved: z.boolean().optional(),
	hidden: z.boolean().optional()
});
const date = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine((value) => {
		const d = new Date(value + 'T12:00:00Z');
		return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
	}, 'Use a real calendar date.');
const pantry = z.object({
	id,
	name: z.string().trim().min(1).max(200),
	quantity,
	unit: z.string().max(40),
	category: z.string().max(80),
	expires: z.union([date, z.literal('')]).optional(),
	sample: z.boolean().optional(),
	restockQuantity: z.number().positive().max(1000000).optional()
});
const meal = z.object({
	id,
	date,
	slot: z.enum(['Breakfast', 'Lunch', 'Dinner']),
	recipeId: id,
	servings: z.number().min(1).max(10000),
	completedAt: z.iso
		.datetime()
		.optional()
		.describe(
			'Read-only ISO completion timestamp preserved on already-cooked meals and ignored on uncompleted meals; use meal.complete to finish a planned meal.'
		),
	leftoverServings: quantity
		.optional()
		.describe(
			'Remaining leftover servings on an already-cooked meal (clamped between 0 and servings); ignored on uncompleted meals.'
		),
	sample: z.boolean().optional()
});
const shopping = z.object({
	id,
	name: z.string().trim().min(1).max(200),
	quantity,
	unit: z.string().max(40),
	checked: z.boolean(),
	category: z.string().max(100).optional(),
	sourceKey: z.string().max(200).optional(),
	requirementKey: z
		.string()
		.max(260)
		.refine((key) => !/[\u0000-\u001f\u007f-\u009f]/.test(key))
		.optional(),
	requirementQuantity: z.number().nonnegative().max(10_000_000_000).optional(),
	customized: z.boolean().optional(),
	sample: z.boolean().optional(),
	restockQuantity: z.number().positive().max(1000000).optional(),
	restockUnit: z.string().max(40).optional(),
	restockSample: z.boolean().optional()
});
const preferences = z
	.object({
		diet: z.string().max(200),
		allergies: z.string().max(2000),
		maxTime: z.number().nonnegative().max(100000),
		complexity: z.string().max(100),
		cuisines: z.array(z.string().max(80)).max(8),
		onboardingStatus: z.enum(['completed', 'skipped']),
		theme: z.string().max(100),
		dark: z.boolean(),
		provider: z.string().max(100),
		model: z.string().max(200),
		reasoning: z.object({
			effort: z.string().max(24).optional(),
			enabled: z.boolean().optional(),
			budgetTokens: z.number().int().min(0).max(32768).optional()
		}),
		ratings: z.record(id, z.number().min(0).max(5)),
		chatgptAccountId: z.string().max(100),
		usePersonalAI: z.boolean()
	})
	.partial()
	.strict();
export const ButlerCommandSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('recipe.upsert'), recipe }),
	z.object({ type: z.literal('recipe.delete'), id }),
	z
		.object({
			type: z.literal('recipe.complete'),
			id: id.describe('ID of the recipe in kitchen.recipes to mark cooked.'),
			servings: z
				.number()
				.int()
				.min(1)
				.max(MAX_SERVINGS)
				.optional()
				.describe('Cooked whole servings; defaults to the recipe servings.'),
			leftoverServings: z
				.number()
				.int()
				.nonnegative()
				.max(MAX_SERVINGS)
				.optional()
				.describe('Portions saved as leftovers from 0 up to cooked servings; defaults to 0.'),
			deductPantry: z
				.boolean()
				.describe(
					'Required: true to automatically deduct recipe ingredients from pantry stock, or false to leave pantry stock unchanged.'
				)
		})
		.describe('Record an unscheduled cooked recipe and optionally deduct pantry stock.'),
	z.object({ type: z.literal('pantry.upsert'), item: pantry }),
	z.object({ type: z.literal('pantry.delete'), id }),
	z.object({ type: z.literal('meal.upsert'), meal }),
	z.object({ type: z.literal('meal.delete'), id }),
	z
		.object({
			type: z.literal('meal.complete'),
			id: id.describe('ID of the planned meal in kitchen.meals to mark cooked.'),
			leftoverServings: quantity
				.optional()
				.describe('Portions saved as leftovers from 0 up to the meal servings; defaults to 0.'),
			deductPantry: z
				.boolean()
				.describe(
					'Required: true to automatically deduct recipe ingredients from pantry stock, or false to leave pantry stock unchanged.'
				)
		})
		.describe('Mark an uncompleted planned meal cooked and optionally deduct pantry stock.'),
	z.object({ type: z.literal('shopping.upsert'), item: shopping }),
	z.object({ type: z.literal('shopping.delete'), id }),
	z
		.object({
			type: z.literal('shopping.generate'),
			weekStart: date
				.optional()
				.describe('Legacy Monday YYYY-MM-DD start date for a 7-day weekly scope.'),
			startDate: date
				.optional()
				.describe(
					'Inclusive YYYY-MM-DD start date for a custom shopping date range (1 to 31 days).'
				),
			endDate: date
				.optional()
				.describe(
					'Inclusive YYYY-MM-DD end date (>= startDate, up to 31 days) for a custom shopping date range.'
				)
		})
		.superRefine((value, ctx) => {
			const hasStart = value.startDate !== undefined;
			const hasEnd = value.endDate !== undefined;
			if (hasStart !== hasEnd) {
				ctx.addIssue({
					code: 'custom',
					message: 'Provide both startDate and endDate for a custom shopping date range.'
				});
				return;
			}
			if (value.weekStart !== undefined && (hasStart || hasEnd)) {
				ctx.addIssue({
					code: 'custom',
					message: 'Specify either weekStart or startDate and endDate, not both.'
				});
				return;
			}
			if (hasStart && hasEnd) {
				const validated = validateShoppingDateRange(value.startDate, value.endDate);
				if (!validated.ok) {
					ctx.addIssue({
						code: 'custom',
						message: validated.error
					});
				}
			}
		}),
	z.object({ type: z.literal('preferences.update'), preferences }),
	z.object({
		type: z.literal('navigate'),
		page: z.enum(['discover', 'pantry', 'planner', 'shopping', 'saved'])
	}),
	z.object({
		type: z.literal('recipe.open'),
		id,
		mode: z.enum(['detail', 'edit', 'cook']).optional()
	}),
	z
		.object({
			type: z.literal('recipe.duplicate'),
			id: id.describe('ID of the recipe in kitchen.recipes to duplicate into the recipe editor.'),
			servings: z
				.number()
				.int()
				.min(1)
				.max(10000)
				.optional()
				.describe('Optional target whole serving count (1–10,000) to scale the duplicated draft.')
		})
		.describe(
			'Open a prefilled copy of an existing recipe in the recipe editor without saving yet.'
		),
	z
		.object({
			type: z.literal('recipe.share'),
			id: id.describe('ID of the recipe in kitchen.recipes to share as plain text.'),
			servings: z
				.number()
				.int()
				.min(1)
				.max(10000)
				.optional()
				.describe('Optional target whole serving count (1–10,000) to scale shared ingredients.')
		})
		.describe('Share, copy, or download a single recipe as plain text.'),
	z.object({
		type: z.literal('ui'),
		action: z.enum([
			'settings',
			'ai-settings',
			'voice-settings',
			'household',
			'onboarding',
			'import',
			'scan',
			'dictate',
			'generate',
			'search',
			'export-kitchen',
			'export-shopping',
			'export-pending',
			'sign-in',
			'sign-out',
			'delete-account',
			'invite',
			'join-household',
			'leave-household',
			'taste',
			'recipe-new',
			'pantry-add'
		])
	})
]);
export const ButlerResponseSchema = z.object({
	reply: z.string().trim().min(1).max(12000),
	commands: z.array(ButlerCommandSchema).max(50)
});
export type ButlerCommand = z.infer<typeof ButlerCommandSchema>;
export type ButlerResponse = z.infer<typeof ButlerResponseSchema>;
export type ButlerEffect = Extract<
	ButlerCommand,
	{ type: 'navigate' | 'recipe.open' | 'recipe.duplicate' | 'recipe.share' | 'ui' }
>;

function upsert<T extends { id: string }>(items: T[], item: T): T[] {
	return items.some((value) => value.id === item.id)
		? items.map((value) => (value.id === item.id ? item : value))
		: [...items, item];
}
function requireId(items: { id: string }[], target: string) {
	if (!items.some((item) => item.id === target))
		throw new Error(
			`The item ${target} no longer exists. Please ask again with the current kitchen.`
		);
}

function isUsablePantryExpiry(expires: string | undefined, now: Date): boolean {
	const status = expiryStatus(expires, now);
	return status !== 'expired' && (!expires?.trim() || status !== 'unknown');
}

function addedNonExpiredPantryItem(
	previous: Ingredient | undefined,
	next: Ingredient,
	now: Date
): Ingredient | undefined {
	if (!isUsablePantryExpiry(next.expires, now)) return undefined;
	if (!Number.isFinite(next.quantity) || !(next.quantity > 0) || !next.unit.trim())
		return undefined;
	if (!previous || !isUsablePantryExpiry(previous.expires, now)) return next;
	if (
		normalizeName(previous.name) !== normalizeName(next.name) ||
		unitInfo(previous.unit).dimension !== unitInfo(next.unit).dimension
	) {
		return next;
	}
	const previousInNextUnit =
		convertCompatibleQuantity(previous.quantity, previous.unit, next.unit) ?? 0;
	const delta = next.quantity - Math.max(0, previousInNextUnit);
	return delta > 0 ? { ...next, quantity: delta } : undefined;
}
type PantryMutation =
	| {
			kind: 'upsert';
			beforeCurrent?: AppState['pantry'][number];
			beforeStep?: AppState['pantry'][number];
			after: AppState['pantry'][number];
			afterDeduction: boolean;
	  }
	| {
			kind: 'delete';
			beforeCurrent?: AppState['pantry'][number];
			beforeStep?: AppState['pantry'][number];
	  };

export function reducesIngredientStock(before: Ingredient | undefined, after: Ingredient): boolean {
	if (!before || !(before.quantity > 0)) return false;
	if (normalizeName(after.name) !== normalizeName(before.name)) return true;
	const nextInBeforeUnit = convertCompatibleQuantity(after.quantity, after.unit, before.unit);
	if (nextInBeforeUnit === undefined) return true;
	return nextInBeforeUnit + 1e-9 < before.quantity;
}

function withDismissedShopping(
	state: AppState,
	dismissedShopping: AppState['dismissedShopping']
): AppState {
	const { dismissedShopping: _prev, ...rest } = state;
	return dismissedShopping ? { ...rest, dismissedShopping } : rest;
}

function localDateKey(value: Date): string {
	return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

/** Validate and apply a complete proposal without mutating the caller's kitchen. */
export function applyButlerCommands(
	current: AppState,
	input: unknown,
	now: Date = new Date()
): { state: AppState; effects: ButlerEffect[] } {
	const commands = z.array(ButlerCommandSchema).max(50).parse(input);
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	let state = structuredClone(current);
	const effects: ButlerEffect[] = [];
	const touchedScopes = new Set<string>(activeMealPlanScopes(state.shopping));
	const touchedRecipes = new Set<string>();
	const activeRecipeScopes = new Set<string>();
	const explicitDeletedShoppingIds = new Set<string>();
	let pantryChanged = false;
	const pantryMutations: PantryMutation[] = [];
	const deductedIngredientNames = new Set<string>();
	const deductedPantryIds = new Set<string>();
	const pendingBatchRatings = new Map<string, number>();

	const recordAffectedDates = (dates: Iterable<string>) => {
		for (const scopeKey of affectedMealPlanScopes(state.shopping, dates)) {
			touchedScopes.add(scopeKey);
		}
	};

	const recordShoppingScopes = (nextState: AppState) => {
		for (const scopeKey of activeMealPlanScopes(nextState.shopping)) touchedScopes.add(scopeKey);
		for (const item of nextState.shopping) {
			const recipeId = item.sourceKey?.match(/^recipe:(.+)$/)?.[1];
			if (recipeId && nextState.recipes.some((recipe) => recipe.id === recipeId)) {
				touchedRecipes.add(recipeId);
				if (!item.checked) activeRecipeScopes.add(recipeId);
			}
		}
	};
	recordShoppingScopes(state);

	const runTrackedCompletion = (
		deductRecipeId: string | undefined,
		deductPantry: boolean,
		complete: (currentState: AppState) => AppState
	) => {
		const beforePantry = state.pantry;
		if (deductPantry && deductRecipeId) {
			const recipe = state.recipes.find((item) => item.id === deductRecipeId);
			for (const ingredient of recipe?.ingredients ?? []) {
				if (
					Number.isFinite(ingredient.quantity) &&
					ingredient.quantity > 0 &&
					ingredient.unit.trim()
				) {
					deductedIngredientNames.add(normalizeName(ingredient.name));
				}
			}
		}
		state = complete(state);
		if (state.pantry !== beforePantry) {
			for (const item of state.pantry) {
				const prev = beforePantry.find((entry) => entry.id === item.id);
				if (prev && item.quantity < prev.quantity) deductedPantryIds.add(item.id);
			}
			state = refreshMealPlanScopes(state, touchedScopes, safeNow);
		}
		recordShoppingScopes(state);
	};

	const pruneExplicitDeletedShopping = () => {
		if (explicitDeletedShoppingIds.size > 0) {
			state = {
				...state,
				shopping: state.shopping.filter((item) => !explicitDeletedShoppingIds.has(item.id))
			};
		}
	};

	const flushPendingShoppingRefreshes = () => {
		if (pantryChanged) {
			recordShoppingScopes(state);
			state = refreshMealPlanScopes(state, touchedScopes, safeNow);
			for (const recipeId of touchedRecipes) {
				if (state.recipes.some((item) => item.id === recipeId)) {
					state = refreshRecipeShopping(state, recipeId, safeNow, {
						force: activeRecipeScopes.has(recipeId)
					});
				}
			}
			pantryChanged = false;
		}
		pruneExplicitDeletedShopping();
	};

	for (const command of commands) {
		switch (command.type) {
			case 'recipe.upsert': {
				recordAffectedDates(
					state.meals
						.filter((meal) => !meal.completedAt && meal.recipeId === command.recipe.id)
						.map((meal) => meal.date)
				);
				touchedRecipes.add(command.recipe.id);
				const exists = state.recipes.some((item) => item.id === command.recipe.id);
				const pendingRating = pendingBatchRatings.get(command.recipe.id);
				pendingBatchRatings.delete(command.recipe.id);
				const normalizedRecipe = normalizeButlerRecipeAttribution(command.recipe);
				const nextRecipe = {
					...normalizedRecipe,
					...(!exists && command.recipe.saved === undefined ? { saved: true } : {}),
					...(command.recipe.rating === undefined && pendingRating !== undefined
						? { rating: pendingRating }
						: {})
				};
				state = upsertRecipe(state, nextRecipe, safeNow);
				pruneExplicitDeletedShopping();
				recordShoppingScopes(state);
				break;
			}
			case 'recipe.delete':
				recordShoppingScopes(state);
				requireId(state.recipes, command.id);
				recordAffectedDates(
					state.meals.filter((meal) => meal.recipeId === command.id).map((meal) => meal.date)
				);
				touchedRecipes.delete(command.id);
				activeRecipeScopes.delete(command.id);
				pendingBatchRatings.delete(command.id);
				state = deleteRecipe(state, command.id, safeNow);
				pruneExplicitDeletedShopping();
				recordShoppingScopes(state);
				break;
			case 'recipe.complete':
				requireId(state.recipes, command.id);
				recordShoppingScopes(state);
				runTrackedCompletion(command.id, command.deductPantry, (currentState) =>
					completeRecipe(
						currentState,
						command.id,
						{
							servings: command.servings,
							deductPantry: command.deductPantry,
							leftoverServings: command.leftoverServings ?? 0
						},
						safeNow
					)
				);
				pruneExplicitDeletedShopping();
				break;
			case 'pantry.upsert': {
				recordShoppingScopes(state);
				const previous = state.pantry.find((item) => item.id === command.item.id);
				const rawPromoted = promoteSampleIngredient(command.item);
				const restockQuantity = resolvePantryRestockBaseline(rawPromoted, previous);
				const { restockQuantity: _prevRestock, ...promotedBase } = rawPromoted;
				const promoted: Ingredient = {
					...promotedBase,
					...(restockQuantity !== undefined ? { restockQuantity } : {})
				};
				const added = addedNonExpiredPantryItem(previous, promoted, safeNow);
				pantryMutations.push({
					kind: 'upsert',
					beforeCurrent: current.pantry.find((item) => item.id === promoted.id),
					beforeStep: previous,
					after: promoted,
					afterDeduction: deductedPantryIds.has(promoted.id)
				});
				const nextPantry = upsert(state.pantry, promoted);
				const nextShopping = added
					? retireCheckedShoppingItems(state.shopping, [added], safeNow)
					: state.shopping;
				state = { ...state, pantry: nextPantry, shopping: nextShopping };
				pantryChanged = true;
				break;
			}
			case 'pantry.delete':
				recordShoppingScopes(state);
				requireId(state.pantry, command.id);
				pantryMutations.push({
					kind: 'delete',
					beforeCurrent: current.pantry.find((item) => item.id === command.id),
					beforeStep: state.pantry.find((item) => item.id === command.id)
				});
				state = { ...state, pantry: state.pantry.filter((item) => item.id !== command.id) };
				pantryChanged = true;
				break;
			case 'meal.upsert': {
				requireId(state.recipes, command.meal.recipeId);
				const previous = state.meals.find((item) => item.id === command.meal.id);
				if (!previous && state.meals.length >= MAX_MEALS) {
					throw new Error(
						'This proposal exceeds the kitchen storage limit. Please make room first.'
					);
				}
				if (!previous?.completedAt) {
					recordAffectedDates(previous ? [previous.date, command.meal.date] : [command.meal.date]);
				}
				state = upsertMeal(state, command.meal, safeNow);
				pruneExplicitDeletedShopping();
				recordShoppingScopes(state);
				break;
			}
			case 'meal.delete': {
				requireId(state.meals, command.id);
				const removed = state.meals.find((item) => item.id === command.id);
				if (removed && !removed.completedAt) recordAffectedDates([removed.date]);
				state = deleteMeal(state, command.id, safeNow);
				pruneExplicitDeletedShopping();
				recordShoppingScopes(state);
				break;
			}
			case 'meal.complete': {
				requireId(state.meals, command.id);
				recordShoppingScopes(state);
				const targetMeal = state.meals.find((item) => item.id === command.id);
				if (targetMeal) recordAffectedDates([targetMeal.date]);
				runTrackedCompletion(
					targetMeal && !targetMeal.completedAt ? targetMeal.recipeId : undefined,
					command.deductPantry,
					(currentState) =>
						completeMeal(
							currentState,
							command.id,
							{
								deductPantry: command.deductPantry,
								leftoverServings: command.leftoverServings ?? 0
							},
							safeNow
						)
				);
				pruneExplicitDeletedShopping();
				break;
			}
			case 'shopping.upsert': {
				flushPendingShoppingRefreshes();
				explicitDeletedShoppingIds.delete(command.item.id);
				const { sample: _sample, restockSample: _restockSample, ...cleanItem } = command.item;
				const existingItem = state.shopping.find((item) => item.id === cleanItem.id);
				const sourceKey = cleanItem.sourceKey ?? existingItem?.sourceKey;
				const sameScopeExisting =
					sourceKey && existingItem?.sourceKey === sourceKey ? existingItem : undefined;
				const changed = Boolean(
					sameScopeExisting &&
					(sameScopeExisting.name !== cleanItem.name ||
						sameScopeExisting.quantity !== cleanItem.quantity ||
						sameScopeExisting.unit !== cleanItem.unit)
				);
				const shouldCustomize = Boolean(
					sourceKey && (changed || cleanItem.customized || sameScopeExisting?.customized)
				);
				const requirementKey =
					cleanItem.requirementKey ??
					sameScopeExisting?.requirementKey ??
					(shouldCustomize
						? shoppingRequirementKey(
								sameScopeExisting?.name ?? cleanItem.name,
								sameScopeExisting?.unit ?? cleanItem.unit
							)
						: undefined);
				const requirementQuantity =
					cleanItem.requirementQuantity ?? sameScopeExisting?.requirementQuantity;
				const restockQuantity = cleanItem.restockQuantity ?? existingItem?.restockQuantity;
				const restockUnit =
					restockQuantity !== undefined
						? (cleanItem.restockUnit ?? existingItem?.restockUnit)
						: undefined;
				const nextItem = toCanonicalShoppingItem({
					...cleanItem,
					category: cleanItem.category ?? existingItem?.category,
					sourceKey,
					restockQuantity,
					restockUnit,
					requirementKey,
					requirementQuantity,
					...(shouldCustomize ? { customized: true } : {})
				});
				let nextDismissed = state.dismissedShopping;
				if (existingItem?.sourceKey) {
					nextDismissed = clearShoppingDismissal(nextDismissed, existingItem);
				}
				if (nextItem.sourceKey) {
					nextDismissed = clearShoppingDismissal(nextDismissed, nextItem);
				}
				state = withDismissedShopping(
					{ ...state, shopping: upsert(state.shopping, nextItem) },
					nextDismissed
				);
				recordShoppingScopes(state);
				break;
			}
			case 'shopping.delete': {
				flushPendingShoppingRefreshes();
				requireId(state.shopping, command.id);
				const removed = state.shopping.find((item) => item.id === command.id);
				if (removed && !removed.checked) {
					const dismissal = recordShoppingDismissal(state.dismissedShopping, removed);
					if (!dismissal.ok) {
						throw new Error(shoppingDismissalLimitMessage(dismissal.limit));
					}
					explicitDeletedShoppingIds.add(command.id);
					state = withDismissedShopping(
						{ ...state, shopping: state.shopping.filter((item) => item.id !== command.id) },
						dismissal.dismissedShopping
					);
				} else {
					const mealScope = removed?.checked ? parseMealPlanScope(removed.sourceKey) : undefined;
					state = { ...state, shopping: state.shopping.filter((item) => item.id !== command.id) };
					if (mealScope) {
						explicitDeletedShoppingIds.delete(command.id);
						touchedScopes.add(mealScope.sourceKey);
						state = refreshMealPlanScope(state, mealScope.sourceKey, safeNow);
						pruneExplicitDeletedShopping();
						recordShoppingScopes(state);
					}
				}
				break;
			}
			case 'shopping.generate': {
				flushPendingShoppingRefreshes();
				explicitDeletedShoppingIds.clear();
				if (command.startDate !== undefined || command.endDate !== undefined) {
					if (command.weekStart !== undefined) {
						throw new Error('Specify either weekStart or startDate and endDate, not both.');
					}
					const validated = validateShoppingDateRange(command.startDate, command.endDate);
					if (!validated.ok) throw new Error(validated.error);
					state = withDismissedShopping(
						state,
						clearScopeDismissals(state.dismissedShopping, validated.sourceKey)
					);
					touchedScopes.add(validated.sourceKey);
					state = refreshMealPlanScope(state, validated.sourceKey, safeNow, { resetEdits: true });
				} else if (command.weekStart !== undefined) {
					const scopeKey = `week:${command.weekStart}`;
					state = withDismissedShopping(
						state,
						clearScopeDismissals(state.dismissedShopping, scopeKey)
					);
					touchedScopes.add(scopeKey);
					state = refreshMealPlanScope(state, scopeKey, safeNow, { resetEdits: true });
				} else {
					const activeScopes = activeMealPlanScopes(state.shopping);
					if (activeScopes.length > 0) {
						let nextDismissed = state.dismissedShopping;
						for (const scopeKey of activeScopes) {
							nextDismissed = clearScopeDismissals(nextDismissed, scopeKey);
							touchedScopes.add(scopeKey);
						}
						state = withDismissedShopping(state, nextDismissed);
						state = refreshMealPlanScopes(state, activeScopes, safeNow, { resetEdits: true });
					} else {
						const todayKey = localDateKey(safeNow);
						const mondayKey = weekStartForDate(todayKey);
						const sundayKey = addDaysToCalendarKey(mondayKey, 6) || todayKey;
						const scopeKey = formatRangeScopeKey(todayKey, sundayKey);
						state = withDismissedShopping(
							state,
							clearScopeDismissals(state.dismissedShopping, scopeKey)
						);
						touchedScopes.add(scopeKey);
						state = refreshMealPlanScope(state, scopeKey, safeNow, { resetEdits: true });
					}
				}
				recordShoppingScopes(state);
				break;
			}
			case 'preferences.update': {
				const { ratings: incomingRatings, ...otherPreferences } = command.preferences;
				let nextPreferences: AppState['preferences'] = {
					...state.preferences,
					...otherPreferences
				};
				if (incomingRatings !== undefined) {
					let nextRatings = nextPreferences.ratings ? { ...nextPreferences.ratings } : undefined;
					let recipesCloned = false;
					let nextRecipes = state.recipes;
					for (const [recipeId, score] of Object.entries(incomingRatings)) {
						const recipeIndex = nextRecipes.findIndex((item) => item.id === recipeId);
						if (recipeIndex === -1) {
							pendingBatchRatings.set(recipeId, score);
							continue;
						}
						pendingBatchRatings.delete(recipeId);
						if (!recipesCloned) {
							nextRecipes = nextRecipes.map((item) => ({ ...item }));
							recipesCloned = true;
						}
						nextRatings = applyRecipeRating(
							nextRecipes[recipeIndex],
							nextRatings,
							score > 0 ? score : undefined
						);
					}
					const { ratings: _prevRatings, ...preferencesWithoutRatings } = nextPreferences;
					nextPreferences =
						nextRatings && Object.keys(nextRatings).length > 0
							? { ...preferencesWithoutRatings, ratings: nextRatings }
							: preferencesWithoutRatings;
					state = recipesCloned
						? { ...state, recipes: nextRecipes, preferences: nextPreferences }
						: { ...state, preferences: nextPreferences };
				} else {
					state = { ...state, preferences: nextPreferences };
				}
				break;
			}
			case 'recipe.open':
			case 'recipe.duplicate':
			case 'recipe.share':
				requireId(state.recipes, command.id);
				effects.push(command);
				break;
			case 'navigate':
			case 'ui':
				effects.push(command);
				break;
		}
	}
	if (deductedIngredientNames.size > 0) {
		for (const mutation of pantryMutations) {
			if (mutation.kind === 'delete') {
				const existing = mutation.beforeCurrent ?? mutation.beforeStep;
				if (
					existing &&
					existing.quantity > 0 &&
					deductedIngredientNames.has(normalizeName(existing.name))
				) {
					throw new Error(
						'Meal completion already deducts recipe ingredients from the pantry. Remove duplicate pantry reductions and try again.'
					);
				}
			} else {
				const matchesRecipe =
					(mutation.beforeCurrent &&
						deductedIngredientNames.has(normalizeName(mutation.beforeCurrent.name))) ||
					(mutation.beforeStep &&
						deductedIngredientNames.has(normalizeName(mutation.beforeStep.name))) ||
					deductedIngredientNames.has(normalizeName(mutation.after.name));
				if (
					matchesRecipe &&
					(mutation.afterDeduction ||
						reducesIngredientStock(mutation.beforeCurrent, mutation.after) ||
						reducesIngredientStock(mutation.beforeStep, mutation.after))
				) {
					throw new Error(
						'Meal completion already deducts recipe ingredients from the pantry. Remove duplicate pantry reductions and try again.'
					);
				}
			}
		}
	}
	flushPendingShoppingRefreshes();
	if (
		state.recipes.length > MAX_RECIPES ||
		state.pantry.length > 1000 ||
		state.meals.length > 1000 ||
		state.shopping.length > 1000
	)
		throw new Error('This proposal exceeds the kitchen storage limit. Please make room first.');
	return { state, effects };
}

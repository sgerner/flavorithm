import { z } from 'zod';
import type { AppState, Ingredient, ShoppingItem } from './types.ts';
import { buildShoppingList, COVER_PATH, MAX_RECIPES } from './domain.ts';
import { applyRecipeRating } from './recipe-detail.ts';
import {
	applyBatchRecipeTagChanges,
	collectHouseholdRecipeTags,
	isHttpsUrl,
	MAX_PINNED_TAG_LENGTH,
	MAX_PINNED_TAGS,
	MAX_RECIPE_SOURCE_URL_LENGTH,
	MAX_RECIPE_TAG_LENGTH,
	MAX_RECIPE_UI_TAGS,
	MAX_SERVINGS,
	normalizePinnedTags
} from './recipe-draft.ts';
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
	findPantryMergeDestination,
	formatRangeScopeKey,
	MAX_MEALS,
	normalizeName,
	pantryAffectedMealPlanScopes,
	parseMealPlanScope,
	promoteSampleIngredient,
	recordShoppingDismissal,
	refreshMealPlanScope,
	refreshMealPlanScopes,
	refreshRecipeShopping,
	reopenMeal,
	resolveConsolidatedMealPlanScope,
	resolvePantryRestockBaseline,
	retireCheckedShoppingItems,
	shopForScope,
	shopMealPlanScope,
	retireOtherMealPlanScopes,
	shoppingDismissalLimitMessage,
	shoppingRequirementKey,
	toCanonicalShoppingItem,
	transferPurchasedItemsToPantry,
	unitInfo,
	upsertMeal,
	upsertRecipe,
	validateShoppingDateRange,
	weekStartForDate
} from './kitchen-workflows.ts';

const id = z.string().trim().min(1).max(100);
const text = z.string().max(10000);
const quantity = z.number().nonnegative().max(1000000);
const cookingTime = z.number().nonnegative().max(100000);
const servings = z.number().int().min(1).max(24);
const leftoverServings = z.number().nonnegative().max(10000);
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
const recipeImagePattern = /^(?:$|\/api\/recipe-covers\/[a-f0-9]{64}$|https:\/\/\S+$)/;
const imageUrl = z
	.string()
	.trim()
	.max(4000)
	.regex(recipeImagePattern, 'Use a public HTTPS image URL or an uploaded recipe cover.')
	.refine(
		(value) =>
			!value ||
			isHttpsUrl(value, { maxLength: MAX_RECIPE_SOURCE_URL_LENGTH, requirePublicHost: false }),
		'Use a public HTTPS image URL or an uploaded recipe cover.'
	);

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
		return (
			/^https:\/\//i.test(trimmed) &&
			isHttpsUrl(trimmed, { maxLength: MAX_RECIPE_SOURCE_URL_LENGTH, requirePublicHost: false })
		);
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
		} else if (
			/^https:\/\//i.test(trimmedSource) &&
			isHttpsUrl(trimmedSource, {
				maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
				requirePublicHost: false
			})
		) {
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
const recipe = z
	.object({
		id,
		title: z.string().trim().min(1).max(200),
		description: text,
		image: z.union([imageUrl, z.string().regex(COVER_PATH)]),
		time: cookingTime,
		prepTime: z.number().int().min(0).max(100000).optional(),
		cookTime: z.number().int().min(0).max(100000).optional(),
		servings,
		difficulty: z.string().max(80),
		cuisine: z.string().max(100),
		tags: z.array(z.string().max(100)).max(100),
		ingredients: z
			.array(
				z.object({
					name: z.string().trim().min(1).max(200),
					quantity,
					unit: z.string().max(40),
					note: z.string().max(200).optional(),
					section: z.string().max(100).optional()
				})
			)
			.max(250),
		steps: z.array(text).max(200),
		stepSections: z.array(z.string().max(100)).max(200).optional(),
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
	})
	.refine(
		(value) =>
			(value.prepTime ?? 0) + (value.cookTime ?? 0) <= 100000 &&
			value.time >= (value.prepTime ?? 0) + (value.cookTime ?? 0),
		'Recipe total time must cover prep and cook time within 100,000 minutes.'
	);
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
	unit: z.string().trim().min(1).max(40),
	category: z.string().trim().min(1).max(100),
	expires: z.union([date, z.literal('')]).optional(),
	sample: z.boolean().optional(),
	minQuantity: z.number().positive().max(1000000).optional(),
	restockQuantity: z.number().positive().max(1000000).optional()
});
const meal = z
	.object({
		id,
		date,
		slot: z.enum(['Breakfast', 'Lunch', 'Dinner']),
		recipeId: id
			.optional()
			.describe(
				'Existing or proposed kitchen recipe ID when scheduling a recipe; omit for a recipe-free calendar note.'
			),
		servings: servings.optional(),
		note: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.optional()
			.describe(
				'Calendar note text (1 to 200 characters) for dining out, takeout, travel, or meal notes.'
			),
		completedAt: z.iso
			.datetime()
			.max(50)
			.optional()
			.describe(
				'Read-only ISO completion timestamp preserved on already-cooked meals and ignored on uncompleted meals; use meal.complete to finish a planned meal.'
			),
		leftoverServings: leftoverServings
			.optional()
			.describe(
				'Remaining leftover servings on an already-cooked meal (clamped between 0 and servings); ignored on uncompleted meals.'
			),
		sample: z.boolean().optional()
	})
	.superRefine((value, ctx) => {
		if (!value.recipeId && !value.note) {
			ctx.addIssue({
				code: 'custom',
				path: ['note'],
				message: 'Provide a recipeId or a note (1 to 200 characters) for the planned meal.'
			});
		}
		if (value.recipeId !== undefined && value.servings === undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['servings'],
				message: 'Provide whole-number servings when scheduling a recipe.'
			});
		}
	});
const shopping = z
	.object({
		id,
		name: z.string().trim().min(1).max(200),
		quantity,
		unit: z.string().max(40),
		checked: z.boolean(),
		note: z
			.string()
			.max(200)
			.optional()
			.describe(
				'Optional personal shopper note up to 200 characters (brand, store, aisle, or reminder); pass an empty string to clear an existing shopper note, and keep item.name clean for pantry matching.'
			),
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
	})
	.strict();
const preferences = z
	.object({
		diet: z.string().max(200),
		allergies: z.string().max(2000),
		maxTime: cookingTime,
		complexity: z.string().max(100),
		cuisines: z.array(z.string().trim().min(1).max(80)).max(8),
		pinnedTags: z.array(z.string().trim().min(1).max(MAX_PINNED_TAG_LENGTH)).max(MAX_PINNED_TAGS),
		onboardingStatus: z.enum(['completed', 'skipped']),
		theme: z.string().max(100),
		dark: z.boolean(),
		ratings: z.record(id, z.number().min(0).max(5))
	})
	.partial()
	.strict();
export const ButlerCommandSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('recipe.upsert'), recipe }),
	z.object({ type: z.literal('recipe.delete'), id }),
	z
		.object({
			type: z.literal('recipe.tag'),
			ids: z
				.array(id)
				.min(1)
				.max(MAX_RECIPES)
				.describe('IDs of one or more recipes in kitchen.recipes to tag or untag.'),
			addTags: z
				.array(z.string().trim().min(1).max(MAX_RECIPE_TAG_LENGTH))
				.max(MAX_RECIPE_UI_TAGS)
				.optional()
				.describe('Canonical tags to add to the target recipes.'),
			removeTags: z
				.array(z.string().trim().min(1).max(MAX_RECIPE_TAG_LENGTH))
				.max(MAX_RECIPE_UI_TAGS)
				.optional()
				.describe('Tags to remove from the target recipes.')
		})
		.superRefine((value, ctx) => {
			if (!value.addTags?.length && !value.removeTags?.length) {
				ctx.addIssue({
					code: 'custom',
					message: 'Provide at least one tag in addTags or removeTags for recipe.tag.'
				});
			}
		})
		.describe(
			'Add and/or remove tags across one or more existing recipes without rewriting full recipe cards.'
		),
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
			leftoverServings: leftoverServings
				.optional()
				.describe('Portions saved as leftovers from 0 up to the meal servings; defaults to 0.'),
			deductPantry: z
				.boolean()
				.describe(
					'Required: true to automatically deduct recipe ingredients from pantry stock, or false to leave pantry stock unchanged.'
				)
		})
		.describe('Mark an uncompleted planned meal cooked and optionally deduct pantry stock.'),
	z
		.object({
			type: z.literal('meal.reopen'),
			id: id.describe('ID of the completed scheduled meal in kitchen.meals to reopen as planned.')
		})
		.describe(
			'Reopen a completed scheduled meal back onto the meal plan and restore any recorded pantry deductions and retired checked purchases.'
		),
	z.object({ type: z.literal('shopping.upsert'), item: shopping }),
	z.object({ type: z.literal('shopping.delete'), id }),
	z
		.object({
			type: z.literal('shopping.generate'),
			recipeId: id
				.optional()
				.describe(
					'ID of a recipe in kitchen.recipes to generate single-recipe shopping items for.'
				),
			servings: z
				.number()
				.int()
				.min(1)
				.max(MAX_SERVINGS)
				.optional()
				.describe(
					'Optional target whole serving count (1 to 10,000) when generating shopping items for recipeId.'
				),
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
			if (value.servings !== undefined && value.recipeId === undefined) {
				ctx.addIssue({
					code: 'custom',
					message: 'Specify recipeId when providing servings for shopping.generate.'
				});
				return;
			}
			if (value.recipeId !== undefined && (value.weekStart !== undefined || hasStart || hasEnd)) {
				ctx.addIssue({
					code: 'custom',
					message:
						'Specify either recipeId or meal-plan dates (weekStart or startDate and endDate), not both.'
				});
				return;
			}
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
			'share-plan',
			'export-calendar',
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
export type ButlerSessionClearEffect = {
	type: 'cooking-session.clear';
	recipeId: string;
	reason: 'recipe.complete' | 'meal.complete' | 'recipe.delete';
};
export type ButlerEffect =
	| Extract<
			ButlerCommand,
			{ type: 'navigate' | 'recipe.open' | 'recipe.duplicate' | 'recipe.share' | 'ui' }
	  >
	| ButlerSessionClearEffect;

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

/** Resolve the pantry row ID that a `pantry.upsert` command updates in place, merges into, or creates. */
export function resolvePantryUpsertTargetId(
	pantryItems: Ingredient[],
	item: Pick<Ingredient, 'id' | 'name' | 'unit' | 'expires'>
): string {
	if (pantryItems.some((existing) => existing.id === item.id)) return item.id;
	if (item.expires?.trim() || !item.unit.trim()) return item.id;
	return findPantryMergeDestination(pantryItems, item.name, item.unit)?.id ?? item.id;
}

function convertPantryMinQuantity(
	minQuantity: number,
	fromUnit: string,
	toUnit: string
): number | undefined {
	if (!Number.isFinite(minQuantity) || minQuantity <= 0) return undefined;
	if (fromUnit.trim() === toUnit.trim()) {
		return Math.min(1_000_000, Math.round(minQuantity * 1_000_000) / 1_000_000);
	}
	const converted = convertCompatibleQuantity(minQuantity, fromUnit, toUnit);
	if (converted !== undefined && Number.isFinite(converted) && converted > 0) {
		const clamped = Math.min(1_000_000, Math.round(converted * 1_000_000) / 1_000_000);
		return clamped > 0 ? clamped : undefined;
	}
	return undefined;
}

function applyExplicitMinQuantityToDestination(
	items: Ingredient[],
	destination: Ingredient,
	item: Ingredient
): Ingredient[] {
	if (item.minQuantity === undefined) return items;
	const converted = convertPantryMinQuantity(item.minQuantity, item.unit, destination.unit);
	if (converted === undefined) return items;
	return items.map((entry) =>
		entry.id === destination.id ? { ...entry, minQuantity: converted } : entry
	);
}

export function upsertPantryItem(pantryItems: Ingredient[], item: Ingredient): Ingredient[] {
	if (pantryItems.some((value) => value.id === item.id)) return upsert(pantryItems, item);
	if (item.expires?.trim() || !item.unit.trim()) return [...pantryItems, item];
	const destination = findPantryMergeDestination(pantryItems, item.name, item.unit);
	if (item.quantity === 0) {
		if (destination) return applyExplicitMinQuantityToDestination(pantryItems, destination, item);
		return [...pantryItems, item];
	}
	const createdItem = {
		id: item.id,
		name: item.name,
		quantity: item.quantity,
		unit: item.unit,
		checked: true,
		category: item.category
	};
	const withExplicitFields = (items: Ingredient[]) =>
		item.expires !== undefined || item.minQuantity !== undefined
			? items.map((entry) =>
					entry.id === item.id
						? {
								...entry,
								...(item.expires !== undefined ? { expires: item.expires } : {}),
								...(item.minQuantity !== undefined ? { minQuantity: item.minQuantity } : {})
							}
						: entry
				)
			: items;
	if (destination) {
		const unit = unitInfo(item.unit);
		const baseline = Number.isFinite(destination.quantity) ? Math.max(0, destination.quantity) : 0;
		const merged =
			Math.round(
				(baseline + (item.quantity * unit.factor) / unitInfo(destination.unit).factor) * 1_000_000
			) / 1_000_000;
		if (merged > 1_000_000) {
			throw new Error('This proposal exceeds the kitchen storage limit. Please make room first.');
		}
		return applyExplicitMinQuantityToDestination(
			transferPurchasedItemsToPantry(pantryItems, [createdItem], () => item.id),
			destination,
			item
		);
	}
	if (pantryItems.length >= 1_000) {
		return [
			...pantryItems,
			...withExplicitFields(transferPurchasedItemsToPantry([], [createdItem], () => item.id))
		];
	}
	return withExplicitFields(
		transferPurchasedItemsToPantry(pantryItems, [createdItem], () => item.id)
	);
}

function recordGeneratedShoppingIds(items: ShoppingItem[], knownGeneratedIds: Set<string>) {
	for (const item of items) {
		if (item.sourceKey?.trim()) knownGeneratedIds.add(item.id);
	}
}

function orderBatchCommands(
	commands: ButlerCommand[],
	initialGeneratedIds: ReadonlySet<string>
): { orderedCommands: ButlerCommand[]; deferredDeleteIds: Set<string> } {
	const hasNonShoppingKitchenMutation = commands.some(
		(command) =>
			command.type === 'recipe.upsert' ||
			command.type === 'recipe.delete' ||
			command.type === 'recipe.complete' ||
			command.type.startsWith('meal.') ||
			command.type.startsWith('pantry.')
	);
	const upsertedShoppingIds = new Set<string>();
	const generatedIdsInBatch = new Set(initialGeneratedIds);
	for (const command of commands) {
		if (command.type === 'shopping.upsert') {
			upsertedShoppingIds.add(command.item.id);
			if (command.item.sourceKey?.trim()) generatedIdsInBatch.add(command.item.id);
		}
	}

	// Hoist recipe.upsert only when an earlier meal.upsert, meal.complete, or recipe.open
	// references that recipe ID without an intervening recipe.delete on the same ID.
	const deletedRecipeIds = new Set<string>();
	const referencedBeforeUpsert = new Set<string>();
	const seenRecipeUpserts = new Set<string>();
	for (const command of commands) {
		if (command.type === 'recipe.delete') {
			deletedRecipeIds.add(command.id);
		} else if (command.type === 'recipe.upsert') {
			seenRecipeUpserts.add(command.recipe.id);
		} else if (command.type === 'meal.upsert') {
			if (command.meal.recipeId && !seenRecipeUpserts.has(command.meal.recipeId)) {
				referencedBeforeUpsert.add(command.meal.recipeId);
			}
		} else if (
			command.type === 'recipe.open' ||
			command.type === 'recipe.duplicate' ||
			command.type === 'recipe.share' ||
			command.type === 'recipe.complete'
		) {
			if (!seenRecipeUpserts.has(command.id)) {
				referencedBeforeUpsert.add(command.id);
			}
		} else if (command.type === 'recipe.tag') {
			for (const targetId of command.ids) {
				if (!seenRecipeUpserts.has(targetId)) {
					referencedBeforeUpsert.add(targetId);
				}
			}
		} else if (command.type === 'shopping.generate' && command.recipeId) {
			if (!seenRecipeUpserts.has(command.recipeId)) {
				referencedBeforeUpsert.add(command.recipeId);
			}
		} else if (command.type === 'meal.complete') {
			referencedBeforeUpsert.add('*');
		}
	}

	const hoistedRecipes: ButlerCommand[] = [];
	const mainCommands: ButlerCommand[] = [];
	const deferredShoppingDeletes: ButlerCommand[] = [];
	const deferredDeleteIds = new Set<string>();

	for (const command of commands) {
		if (
			command.type === 'recipe.upsert' &&
			!deletedRecipeIds.has(command.recipe.id) &&
			(referencedBeforeUpsert.has(command.recipe.id) || referencedBeforeUpsert.has('*'))
		) {
			hoistedRecipes.push(command);
			continue;
		}
		if (
			hasNonShoppingKitchenMutation &&
			command.type === 'shopping.delete' &&
			generatedIdsInBatch.has(command.id) &&
			!upsertedShoppingIds.has(command.id)
		) {
			deferredShoppingDeletes.push(command);
			deferredDeleteIds.add(command.id);
			continue;
		}
		mainCommands.push(command);
	}

	return {
		orderedCommands: [...hoistedRecipes, ...mainCommands, ...deferredShoppingDeletes],
		deferredDeleteIds
	};
}

function withPrioritizedCheckedShopping<T>(
	shopping: ShoppingItem[],
	prioritizedIds: ReadonlySet<string>,
	run: (reordered: ShoppingItem[]) => T,
	extractShopping: (result: T) => ShoppingItem[],
	replaceShopping: (result: T, nextShopping: ShoppingItem[]) => T
): T {
	if (
		prioritizedIds.size === 0 ||
		!shopping.some((item) => item.checked && prioritizedIds.has(item.id))
	) {
		return run(shopping);
	}
	const originalCheckedRank = new Map<string, number>();
	shopping.forEach((item, idx) => {
		if (item.checked) originalCheckedRank.set(item.id, idx);
	});
	const prioritizedChecked = [
		...shopping.filter((item) => item.checked && prioritizedIds.has(item.id)),
		...shopping.filter((item) => item.checked && !prioritizedIds.has(item.id))
	];
	let inCheckedIdx = 0;
	const prioritized = shopping.map((item) =>
		item.checked ? prioritizedChecked[inCheckedIdx++] : item
	);
	const result = run(prioritized);
	const outShopping = extractShopping(result);
	const checkedSorted = outShopping
		.filter((item) => item.checked)
		.sort(
			(a, b) =>
				(originalCheckedRank.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
				(originalCheckedRank.get(b.id) ?? Number.MAX_SAFE_INTEGER)
		);
	let outCheckedIdx = 0;
	const restored = outShopping.map((item) =>
		item.checked ? checkedSorted[outCheckedIdx++] : item
	);
	return replaceShopping(result, restored);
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
	const knownGeneratedIds = new Set<string>();
	recordGeneratedShoppingIds(state.shopping, knownGeneratedIds);
	const { orderedCommands, deferredDeleteIds } = orderBatchCommands(commands, knownGeneratedIds);
	const effects: ButlerEffect[] = [];
	const touchedScopes = new Set<string>(
		activeMealPlanScopes(state.shopping, { meals: state.meals, now: safeNow })
	);
	for (const scopeKey of pantryAffectedMealPlanScopes(state.shopping, state.meals)) {
		touchedScopes.add(scopeKey);
	}
	const mutatedScopes = new Set<string>();
	const touchedRecipes = new Set<string>();
	const mutatedRecipes = new Set<string>();
	const activeRecipeScopes = new Set<string>();
	const generatedRecipeScopeServings = new Map<string, number>();
	const explicitDeletedShoppingIds = new Set<string>();
	let pantryChanged = false;
	const pantryMutations: PantryMutation[] = [];
	const deductedIngredientNames = new Set<string>();
	const deductedPantryIds = new Set<string>();
	const pendingBatchRatings = new Map<string, number>();

	const recordAffectedDates = (dates: Iterable<string>) => {
		for (const scopeKey of affectedMealPlanScopes(state.shopping, dates, {
			meals: state.meals,
			now: safeNow
		})) {
			touchedScopes.add(scopeKey);
			mutatedScopes.add(scopeKey);
		}
	};

	const recordShoppingScopes = (nextState: AppState) => {
		recordGeneratedShoppingIds(nextState.shopping, knownGeneratedIds);
		for (const scopeKey of activeMealPlanScopes(nextState.shopping, {
			meals: nextState.meals,
			now: safeNow
		})) {
			touchedScopes.add(scopeKey);
		}
		for (const scopeKey of pantryAffectedMealPlanScopes(nextState.shopping, nextState.meals)) {
			touchedScopes.add(scopeKey);
		}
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
						force: activeRecipeScopes.has(recipeId),
						servings: generatedRecipeScopeServings.get(recipeId)
					});
				}
			}
			pantryChanged = false;
		}
		pruneExplicitDeletedShopping();
	};

	for (const command of orderedCommands) {
		switch (command.type) {
			case 'recipe.upsert': {
				const impactedDates = state.meals
					.filter((meal) => !meal.completedAt && meal.recipeId === command.recipe.id)
					.map((meal) => meal.date);
				recordAffectedDates(impactedDates);
				touchedRecipes.add(command.recipe.id);
				mutatedRecipes.add(command.recipe.id);
				generatedRecipeScopeServings.delete(command.recipe.id);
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
			case 'recipe.delete': {
				recordShoppingScopes(state);
				requireId(state.recipes, command.id);
				const impactedDates = state.meals
					.filter((meal) => !meal.completedAt && meal.recipeId === command.id)
					.map((meal) => meal.date);
				recordAffectedDates(impactedDates);
				touchedRecipes.delete(command.id);
				mutatedRecipes.delete(command.id);
				activeRecipeScopes.delete(command.id);
				generatedRecipeScopeServings.delete(command.id);
				pendingBatchRatings.delete(command.id);
				state = deleteRecipe(state, command.id, safeNow);
				effects.push({
					type: 'cooking-session.clear',
					recipeId: command.id,
					reason: 'recipe.delete'
				});
				pruneExplicitDeletedShopping();
				recordShoppingScopes(state);
				break;
			}
			case 'recipe.tag': {
				const uniqueIds = [...new Set(command.ids)];
				for (const targetId of uniqueIds) {
					requireId(state.recipes, targetId);
				}
				const householdTags = collectHouseholdRecipeTags(
					state.recipes,
					state.preferences.pinnedTags
				);
				const updated = applyBatchRecipeTagChanges(
					state.recipes,
					uniqueIds,
					{ addTags: command.addTags, removeTags: command.removeTags },
					householdTags
				);
				if (updated.updatedCount > 0) {
					state = { ...state, recipes: updated.recipes };
				}
				break;
			}
			case 'recipe.complete':
				requireId(state.recipes, command.id);
				recordShoppingScopes(state);
				if (command.deductPantry) {
					touchedRecipes.add(command.id);
					mutatedRecipes.add(command.id);
				}
				runTrackedCompletion(command.id, command.deductPantry, (currentState) =>
					withPrioritizedCheckedShopping(
						currentState.shopping,
						deferredDeleteIds,
						(reordered) =>
							completeRecipe(
								{ ...currentState, shopping: reordered },
								command.id,
								{
									servings: command.servings,
									deductPantry: command.deductPantry,
									leftoverServings: command.leftoverServings ?? 0
								},
								safeNow
							),
						(nextState) => nextState.shopping,
						(nextState, restored) => ({ ...nextState, shopping: restored })
					)
				);
				pruneExplicitDeletedShopping();
				effects.push({
					type: 'cooking-session.clear',
					recipeId: command.id,
					reason: 'recipe.complete'
				});
				break;
			case 'pantry.upsert': {
				recordShoppingScopes(state);
				const previousById = state.pantry.find((item) => item.id === command.item.id);
				const rawPromoted = promoteSampleIngredient(command.item);
				const restockQuantity = resolvePantryRestockBaseline(rawPromoted, previousById);
				const {
					restockQuantity: _prevRestock,
					minQuantity: rawMinQuantity,
					...promotedBase
				} = rawPromoted;
				const minQuantity =
					rawMinQuantity !== undefined
						? rawMinQuantity
						: previousById?.minQuantity !== undefined
							? (convertPantryMinQuantity(
									previousById.minQuantity,
									previousById.unit,
									promotedBase.unit
								) ?? previousById.minQuantity)
							: undefined;
				const promoted: Ingredient = {
					...promotedBase,
					...(minQuantity !== undefined ? { minQuantity } : {}),
					...(restockQuantity !== undefined ? { restockQuantity } : {})
				};
				const added = addedNonExpiredPantryItem(previousById, promoted, safeNow);
				const targetId = resolvePantryUpsertTargetId(state.pantry, promoted);
				const beforeCurrent = current.pantry.find((item) => item.id === targetId);
				const beforeStep = state.pantry.find((item) => item.id === targetId);
				const nextPantry = upsertPantryItem(state.pantry, promoted);
				const afterEntry = nextPantry.find((item) => item.id === targetId) ?? promoted;
				pantryMutations.push({
					kind: 'upsert',
					beforeCurrent,
					beforeStep,
					after: afterEntry,
					afterDeduction: deductedPantryIds.has(promoted.id) || deductedPantryIds.has(targetId)
				});
				const nextShopping = added
					? withPrioritizedCheckedShopping(
							state.shopping,
							deferredDeleteIds,
							(reordered) =>
								retireCheckedShoppingItems(reordered, [added], safeNow, {
									meals: state.meals,
									recipes: state.recipes
								}),
							(items) => items,
							(_items, restored) => restored
						)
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
				if (command.meal.recipeId !== undefined) {
					requireId(state.recipes, command.meal.recipeId);
				}
				const previous = state.meals.find((item) => item.id === command.meal.id);
				if (!previous && state.meals.length >= MAX_MEALS) {
					throw new Error(
						'This proposal exceeds the kitchen storage limit. Please make room first.'
					);
				}
				const dates = previous ? [previous.date, command.meal.date] : [command.meal.date];
				if (!previous?.completedAt || command.meal.recipeId === undefined) {
					recordShoppingScopes(state);
					recordAffectedDates(dates);
				}
				const beforePantry = state.pantry;
				state = upsertMeal(state, command.meal, safeNow);
				if (state.pantry !== beforePantry) pantryChanged = true;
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
			case 'meal.reopen': {
				requireId(state.meals, command.id);
				const targetMeal = state.meals.find((item) => item.id === command.id);
				if (
					targetMeal &&
					targetMeal.slot !== 'Breakfast' &&
					targetMeal.slot !== 'Lunch' &&
					targetMeal.slot !== 'Dinner'
				) {
					throw new Error('Unscheduled cooked meals cannot be reopened onto the meal plan.');
				}
				if (targetMeal?.completedAt) {
					recordShoppingScopes(state);
					recordAffectedDates([targetMeal.date]);
				}
				const beforePantry = state.pantry;
				state = reopenMeal(state, command.id, safeNow);
				if (state.pantry !== beforePantry) pantryChanged = true;
				pruneExplicitDeletedShopping();
				recordShoppingScopes(state);
				break;
			}
			case 'meal.complete': {
				requireId(state.meals, command.id);
				recordShoppingScopes(state);
				const targetMeal = state.meals.find((item) => item.id === command.id);
				if (targetMeal && !targetMeal.recipeId) {
					throw new Error('Calendar notes cannot be marked cooked.');
				}
				if (targetMeal) recordAffectedDates([targetMeal.date]);
				runTrackedCompletion(
					targetMeal && !targetMeal.completedAt ? targetMeal.recipeId : undefined,
					command.deductPantry,
					(currentState) =>
						withPrioritizedCheckedShopping(
							currentState.shopping,
							deferredDeleteIds,
							(reordered) =>
								completeMeal(
									{ ...currentState, shopping: reordered },
									command.id,
									{
										deductPantry: command.deductPantry,
										leftoverServings: command.leftoverServings ?? 0
									},
									safeNow
								),
							(nextState) => nextState.shopping,
							(nextState, restored) => ({ ...nextState, shopping: restored })
						)
				);
				pruneExplicitDeletedShopping();
				if (targetMeal?.recipeId) {
					effects.push({
						type: 'cooking-session.clear',
						recipeId: targetMeal.recipeId,
						reason: 'meal.complete'
					});
				}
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
					note: cleanItem.note !== undefined ? cleanItem.note : existingItem?.note,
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
				const removed = state.shopping.find((item) => item.id === command.id);
				if (removed && !removed.checked) {
					const mealScope = parseMealPlanScope(removed.sourceKey);
					const previous = current.shopping.find((item) => item.id === command.id);
					if (
						mealScope &&
						mutatedScopes.has(mealScope.sourceKey) &&
						previous &&
						removed.unit === previous.unit &&
						removed.quantity < previous.quantity
					) {
						touchedScopes.add(mealScope.sourceKey);
						state = {
							...state,
							shopping: state.shopping.filter((item) => item.id !== command.id)
						};
						state = refreshMealPlanScope(state, mealScope.sourceKey, safeNow);
						recordShoppingScopes(state);
					} else {
						const dismissal = recordShoppingDismissal(state.dismissedShopping, removed);
						if (!dismissal.ok) {
							throw new Error(shoppingDismissalLimitMessage(dismissal.limit));
						}
						explicitDeletedShoppingIds.add(command.id);
						state = withDismissedShopping(
							{ ...state, shopping: state.shopping.filter((item) => item.id !== command.id) },
							dismissal.dismissedShopping
						);
					}
				} else if (removed) {
					const mealScope = parseMealPlanScope(removed.sourceKey);
					const recipeId = removed.sourceKey?.match(/^recipe:(.+)$/)?.[1];
					state = { ...state, shopping: state.shopping.filter((item) => item.id !== command.id) };
					if (mealScope && (removed.checked || mutatedScopes.has(mealScope.sourceKey))) {
						explicitDeletedShoppingIds.delete(command.id);
						touchedScopes.add(mealScope.sourceKey);
						state = refreshMealPlanScope(state, mealScope.sourceKey, safeNow);
						pruneExplicitDeletedShopping();
						recordShoppingScopes(state);
					} else if (
						recipeId &&
						mutatedRecipes.has(recipeId) &&
						state.recipes.some((recipe) => recipe.id === recipeId)
					) {
						state = refreshRecipeShopping(state, recipeId, safeNow, { force: true });
						pruneExplicitDeletedShopping();
						recordShoppingScopes(state);
					}
				} else if (!knownGeneratedIds.has(command.id)) {
					requireId(state.shopping, command.id);
				}
				break;
			}
			case 'shopping.generate': {
				flushPendingShoppingRefreshes();
				if (command.recipeId !== undefined) {
					if (
						command.weekStart !== undefined ||
						command.startDate !== undefined ||
						command.endDate !== undefined
					) {
						throw new Error(
							'Specify either recipeId or meal-plan dates (weekStart or startDate and endDate), not both.'
						);
					}
					requireId(state.recipes, command.recipeId);
					const target = state.recipes.find((item) => item.id === command.recipeId)!;
					const targetServings = command.servings ?? target.servings;
					const scopeKey = `recipe:${target.id}`;
					for (const item of current.shopping) {
						if (item.sourceKey === scopeKey) explicitDeletedShoppingIds.delete(item.id);
					}
					state = withDismissedShopping(
						state,
						clearScopeDismissals(state.dismissedShopping, scopeKey)
					);
					const additions = buildShoppingList(
						[target],
						state.pantry,
						[
							{
								id: scopeKey,
								date: '',
								slot: 'Dinner',
								recipeId: target.id,
								servings: targetServings
							}
						],
						safeNow
					);
					const { shopping } = shopForScope(state.shopping, additions, scopeKey);
					state = { ...state, shopping };
					touchedRecipes.add(target.id);
					activeRecipeScopes.add(target.id);
					generatedRecipeScopeServings.set(target.id, targetServings);
					break;
				}

				explicitDeletedShoppingIds.clear();
				let targetScopeKey: string;
				if (command.startDate !== undefined || command.endDate !== undefined) {
					if (command.weekStart !== undefined) {
						throw new Error('Specify either weekStart or startDate and endDate, not both.');
					}
					const validated = validateShoppingDateRange(command.startDate, command.endDate);
					if (!validated.ok) throw new Error(validated.error);
					targetScopeKey = validated.sourceKey;
				} else if (command.weekStart !== undefined) {
					targetScopeKey = `week:${command.weekStart}`;
				} else {
					const activeScopes = activeMealPlanScopes(state.shopping, {
						meals: state.meals,
						now: safeNow
					});
					const activeRange = activeScopes.find((key) => parseMealPlanScope(key)?.kind === 'range');
					if (activeRange) {
						targetScopeKey = activeRange;
					} else {
						const resolved = resolveConsolidatedMealPlanScope(state, {
							now: safeNow,
							preferTodayRange: true
						});
						if (resolved.kind === 'single') {
							targetScopeKey = resolved.scopeKey;
						} else {
							const todayKey = localDateKey(safeNow);
							const mondayKey = weekStartForDate(todayKey);
							const sundayKey = addDaysToCalendarKey(mondayKey, 6) || todayKey;
							targetScopeKey = formatRangeScopeKey(todayKey, sundayKey);
						}
					}
				}

				const canonicalScope = parseMealPlanScope(targetScopeKey);
				const canonicalKey = canonicalScope ? canonicalScope.sourceKey : targetScopeKey;
				const shopped = shopMealPlanScope(state, canonicalKey, safeNow, {
					activeScopes: touchedScopes
				});
				state = shopped.state;
				const retiredShopping = retireOtherMealPlanScopes(
					state.shopping,
					canonicalKey,
					state.dismissedShopping,
					{ resetEdits: true }
				);
				state = withDismissedShopping(
					{ ...state, shopping: retiredShopping },
					clearScopeDismissals(state.dismissedShopping, canonicalKey)
				);
				touchedScopes.add(canonicalKey);
				mutatedScopes.add(canonicalKey);
				recordShoppingScopes(state);
				break;
			}
			case 'preferences.update': {
				const {
					ratings: incomingRatings,
					pinnedTags: incomingPinnedTags,
					...otherPreferences
				} = command.preferences;
				let nextPreferences: AppState['preferences'] = {
					...state.preferences,
					...otherPreferences
				};
				if (incomingPinnedTags !== undefined) {
					const normalizedPinned = normalizePinnedTags(
						incomingPinnedTags,
						collectHouseholdRecipeTags(state.recipes, state.preferences.pinnedTags)
					);
					const { pinnedTags: _prevPinned, ...withoutPinned } = nextPreferences;
					nextPreferences = normalizedPinned
						? { ...withoutPinned, pinnedTags: normalizedPinned }
						: withoutPinned;
				}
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
		state.shopping.length > 1000 ||
		state.pantry.some((item) => item.quantity > 1000000) ||
		state.shopping.some((item) => item.quantity > 1000000)
	)
		throw new Error('This proposal exceeds the kitchen storage limit. Please make room first.');
	return { state, effects };
}

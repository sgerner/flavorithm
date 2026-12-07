import { z } from 'zod';
import { formatRecipeQuantity } from '#lib/domain.ts';
import {
	ButlerCommandSchema,
	resolvePantryUpsertTargetId,
	upsertPantryItem,
	reducesIngredientStock,
	type ButlerCommand,
	type ButlerEffect
} from './butler.ts';
import {
	canReopenMeal,
	consumePantry,
	convertCompatibleQuantity,
	normalizeName,
	parseMealPlanScope,
	promoteSampleIngredient,
	scopeCoversDate
} from './kitchen-workflows.ts';
import {
	applyBatchRecipeTagChanges,
	collectHouseholdRecipeTags,
	normalizePinnedTags,
	validateDuplicateRecipeScaling
} from './recipe-collection.ts';
import { formatCompactRecipeTime } from './recipe-draft.ts';
import type { AppState, Ingredient, Meal, Preferences, Recipe, ShoppingItem } from './types.ts';

export type ButlerAction = {
	id: string;
	label: string;
	title: string;
	summary: string;
	details: string[];
	commands: ButlerCommand[];
	destructive: boolean;
};

export type ButlerExportKind = 'kitchen' | 'shopping' | 'pending';

export type ButlerControlResolution =
	| { kind: 'confirm-sign-out' }
	| { kind: 'confirm-export'; exportKind: ButlerExportKind }
	| { kind: 'confirm-delete-account' }
	| { kind: 'confirm-leave-household' }
	| { kind: 'open'; target: Extract<ButlerCommand, { type: 'ui' }>['action'] };

export type ButlerOpenViewState = {
	selectedId?: string | null;
	editingRecipeId?: string | null;
	editingRecipeMode?: 'create' | 'edit';
	recipeToDeleteId?: string | null;
	plannedRecipeId?: string | null;
	modal?: string;
	cookingMealId?: string;
	cookingRecipeId?: string;
	plannedCookMealId?: string;
	editingMealId?: string;
	editingPantryId?: string | null;
	editingShoppingId?: string;
};

export type ButlerHistoryAction = {
	title: string;
	status: 'pending' | 'applied' | 'dismissed';
	commands: ButlerCommand[];
};

export type ButlerHistoryInputMessage = {
	role: 'user' | 'assistant';
	content: string;
	actions?: readonly ButlerHistoryAction[];
};

export type ButlerHistoryTurn = {
	role: 'user' | 'assistant';
	content: string;
};

export const MAX_COMMAND_DETAIL_LENGTH = 360;
const MAX_RECIPE_DETAIL_INGREDIENTS = 4;
const MAX_RECIPE_DETAIL_STEPS = 3;

export type ButlerUndoViewCleanup = {
	changedKitchen: boolean;
	revertedRecipeIds: string[];
	closeSelected: boolean;
	closeEditor: boolean;
	closeModal: boolean;
	clearCookingMeal: boolean;
	clearCookingRecipe: boolean;
	clearEditingMeal: boolean;
	clearRecipeToDelete: boolean;
	clearPlannedRecipe: boolean;
	clearEditingPantry: boolean;
	clearEditingShopping: boolean;
};

type LookupState = {
	initialRecipes: Map<string, Recipe>;
	initialPantry: Map<string, Ingredient>;
	initialMeals: Map<string, Meal>;
	initialShopping: Map<string, ShoppingItem>;
	proposedRecipes: Map<string, Recipe>;
	proposedPantry: Map<string, Ingredient>;
	proposedMeals: Map<string, Meal>;
	proposedShopping: Map<string, ShoppingItem>;
	deletedRecipes: Set<string>;
	deletedPantry: Set<string>;
	deletedMeals: Set<string>;
	deletedShopping: Set<string>;
	completedMeals: Set<string>;
	initialMealCountByRecipe: Map<string, number>;
};

const DESTRUCTIVE_UI_ACTIONS = new Set<Extract<ButlerCommand, { type: 'ui' }>['action']>([
	'sign-out',
	'delete-account',
	'leave-household'
]);

function createLookupState(kitchen: AppState): LookupState {
	const initialMealCountByRecipe = new Map<string, number>();
	for (const meal of kitchen.meals) {
		if (!meal.recipeId) continue;
		initialMealCountByRecipe.set(
			meal.recipeId,
			(initialMealCountByRecipe.get(meal.recipeId) ?? 0) + 1
		);
	}
	return {
		initialRecipes: new Map(kitchen.recipes.map((item) => [item.id, item])),
		initialPantry: new Map(kitchen.pantry.map((item) => [item.id, item])),
		initialMeals: new Map(kitchen.meals.map((item) => [item.id, item])),
		initialShopping: new Map(kitchen.shopping.map((item) => [item.id, item])),
		proposedRecipes: new Map(),
		proposedPantry: new Map(),
		proposedMeals: new Map(),
		proposedShopping: new Map(),
		deletedRecipes: new Set(),
		deletedPantry: new Set(),
		deletedMeals: new Set(),
		deletedShopping: new Set(),
		completedMeals: new Set(),
		initialMealCountByRecipe
	};
}

function recordCommandInLookup(command: ButlerCommand, lookup: LookupState) {
	switch (command.type) {
		case 'recipe.upsert':
			lookup.deletedRecipes.delete(command.recipe.id);
			lookup.proposedRecipes.set(command.recipe.id, command.recipe);
			break;
		case 'recipe.delete':
			lookup.deletedRecipes.add(command.id);
			break;
		case 'recipe.tag': {
			const knownRecipes = [...lookup.initialRecipes.values(), ...lookup.proposedRecipes.values()];
			const existingTags = collectHouseholdRecipeTags(knownRecipes);
			for (const targetId of new Set(command.ids)) {
				if (lookup.deletedRecipes.has(targetId)) continue;
				const current = findRecipe(targetId, lookup);
				if (!current) continue;
				const updated = applyBatchRecipeTagChanges(
					[current],
					[targetId],
					{ addTags: command.addTags, removeTags: command.removeTags },
					existingTags
				);
				if (updated.recipes[0]) {
					lookup.proposedRecipes.set(targetId, updated.recipes[0]);
				}
			}
			break;
		}
		case 'pantry.upsert':
			lookup.deletedPantry.delete(command.item.id);
			lookup.proposedPantry.set(command.item.id, command.item);
			break;
		case 'pantry.delete':
			lookup.deletedPantry.add(command.id);
			break;
		case 'meal.upsert':
			lookup.deletedMeals.delete(command.meal.id);
			lookup.proposedMeals.set(command.meal.id, command.meal);
			break;
		case 'meal.delete':
			lookup.deletedMeals.add(command.id);
			break;
		case 'meal.complete':
			lookup.completedMeals.add(command.id);
			break;
		case 'shopping.upsert':
			lookup.deletedShopping.delete(command.item.id);
			lookup.proposedShopping.set(command.item.id, command.item);
			break;
		case 'shopping.delete':
			lookup.deletedShopping.add(command.id);
			break;
		default:
			break;
	}
}

export function isButlerKitchenMutation(command: ButlerCommand): boolean {
	return !['navigate', 'recipe.open', 'recipe.duplicate', 'recipe.share', 'ui'].includes(
		command.type
	);
}

function isOpenOnlyButlerAction(action: Pick<ButlerHistoryAction, 'commands'>): boolean {
	return (
		action.commands.length > 0 &&
		action.commands.every((command) => !isButlerKitchenMutation(command))
	);
}

/** Append `[User applied: ...]` and/or `[User opened: ...]` notes for applied action cards on a turn. */
export function formatButlerHistoryContent(
	message: Pick<ButlerHistoryInputMessage, 'content' | 'actions'>
): string {
	const applied = message.actions
		?.filter((action) => action.status === 'applied' && !isOpenOnlyButlerAction(action))
		.map((action) => action.title);
	const opened = message.actions
		?.filter((action) => action.status === 'applied' && isOpenOnlyButlerAction(action))
		.map((action) => action.title);
	const notes = [
		applied?.length ? `[User applied: ${applied.join('; ')}]` : '',
		opened?.length ? `[User opened: ${opened.join('; ')}]` : ''
	].filter(Boolean);
	return notes.length ? `${message.content}\n\n${notes.join('\n')}` : message.content;
}

/** Build the prior 20-turn Basil conversation history with split `[User applied]`/`[User opened]` annotations. */
export function buildButlerHistory(
	messages: readonly ButlerHistoryInputMessage[],
	retry = false
): ButlerHistoryTurn[] {
	return messages.slice(retry ? -21 : -20, retry ? -1 : undefined).map((message) => ({
		role: message.role,
		content: formatButlerHistoryContent(message)
	}));
}

function isDestructiveCommand(command: ButlerCommand): boolean {
	return (
		command.type.endsWith('.delete') ||
		(command.type === 'ui' && DESTRUCTIVE_UI_ACTIONS.has(command.action))
	);
}

/** Classify how a `ui` command must be handled so risky/export actions always require confirmation. */
export function resolveButlerControlTarget(
	action: Extract<ButlerCommand, { type: 'ui' }>['action']
): ButlerControlResolution {
	switch (action) {
		case 'sign-out':
			return { kind: 'confirm-sign-out' };
		case 'export-kitchen':
			return { kind: 'confirm-export', exportKind: 'kitchen' };
		case 'export-shopping':
			return { kind: 'confirm-export', exportKind: 'shopping' };
		case 'export-pending':
			return { kind: 'confirm-export', exportKind: 'pending' };
		case 'delete-account':
			return { kind: 'confirm-delete-account' };
		case 'leave-household':
			return { kind: 'confirm-leave-household' };
		default:
			return { kind: 'open', target: action };
	}
}

/** Determine whether applying commands mutated kitchen data and which open views must close on undo. */
export function reconcileButlerUndoViews(
	previous: AppState,
	applied: AppState,
	view: ButlerOpenViewState,
	effects: ButlerEffect[] = []
): ButlerUndoViewCleanup {
	const changedKitchen = JSON.stringify(previous) !== JSON.stringify(applied);
	const prevRecipes = new Map(previous.recipes.map((item) => [item.id, item]));
	const appliedRecipes = new Map(applied.recipes.map((item) => [item.id, item]));
	const prevMeals = new Map(previous.meals.map((item) => [item.id, item]));
	const appliedMeals = new Map(applied.meals.map((item) => [item.id, item]));
	const prevPantry = new Map(previous.pantry.map((item) => [item.id, item]));
	const appliedPantry = new Map(applied.pantry.map((item) => [item.id, item]));
	const prevShopping = new Map(previous.shopping.map((item) => [item.id, item]));
	const appliedShopping = new Map(applied.shopping.map((item) => [item.id, item]));

	const revertedRecipeIds = new Set<string>();
	for (const id of new Set([...prevRecipes.keys(), ...appliedRecipes.keys()])) {
		if (JSON.stringify(prevRecipes.get(id)) !== JSON.stringify(appliedRecipes.get(id)))
			revertedRecipeIds.add(id);
	}
	for (const effect of effects) {
		if (effect.type === 'recipe.open') revertedRecipeIds.add(effect.id);
	}

	const revertedMealIds = new Set<string>();
	for (const id of new Set([...prevMeals.keys(), ...appliedMeals.keys()])) {
		if (JSON.stringify(prevMeals.get(id)) !== JSON.stringify(appliedMeals.get(id)))
			revertedMealIds.add(id);
	}

	const revertedPantryIds = new Set<string>();
	for (const id of new Set([...prevPantry.keys(), ...appliedPantry.keys()])) {
		if (JSON.stringify(prevPantry.get(id)) !== JSON.stringify(appliedPantry.get(id)))
			revertedPantryIds.add(id);
	}

	const revertedShoppingIds = new Set<string>();
	for (const id of new Set([...prevShopping.keys(), ...appliedShopping.keys()])) {
		if (JSON.stringify(prevShopping.get(id)) !== JSON.stringify(appliedShopping.get(id)))
			revertedShoppingIds.add(id);
	}

	const isStaleId = <T>(
		id: string | null | undefined,
		prev: Map<string, T>,
		appliedMap: Map<string, T>,
		reverted: Set<string>
	): boolean => Boolean(id && ((!prev.has(id) && appliedMap.has(id)) || reverted.has(id)));

	const editorCreatedOrOpenedByBatch = Boolean(
		view.editingRecipeId &&
		((!prevRecipes.has(view.editingRecipeId) && appliedRecipes.has(view.editingRecipeId)) ||
			effects.some((effect) => effect.type === 'recipe.open' && effect.id === view.editingRecipeId))
	);
	const closeSelected = isStaleId(view.selectedId, prevRecipes, appliedRecipes, revertedRecipeIds);
	const closeEditor =
		view.editingRecipeMode === 'create' && !editorCreatedOrOpenedByBatch
			? false
			: isStaleId(view.editingRecipeId, prevRecipes, appliedRecipes, revertedRecipeIds);
	const clearRecipeToDelete = isStaleId(
		view.recipeToDeleteId,
		prevRecipes,
		appliedRecipes,
		revertedRecipeIds
	);
	const clearPlannedRecipe = isStaleId(
		view.plannedRecipeId,
		prevRecipes,
		appliedRecipes,
		revertedRecipeIds
	);
	const isMealStale = (mealId?: string) => {
		if (!mealId) return false;
		const prevMeal = prevMeals.get(mealId);
		const appliedMeal = appliedMeals.get(mealId);
		if (!prevMeal && appliedMeal) return true;
		if (revertedMealIds.has(mealId)) return true;
		if (prevMeal?.recipeId && revertedRecipeIds.has(prevMeal.recipeId)) return true;
		if (appliedMeal?.recipeId && revertedRecipeIds.has(appliedMeal.recipeId)) return true;
		return false;
	};
	const clearCookingMeal = isMealStale(view.cookingMealId);
	const clearCookingRecipe = Boolean(
		isStaleId(view.cookingRecipeId, prevRecipes, appliedRecipes, revertedRecipeIds) ||
		isMealStale(view.plannedCookMealId)
	);
	const clearEditingMeal = isMealStale(view.editingMealId);
	const clearEditingPantry = isStaleId(
		view.editingPantryId,
		prevPantry,
		appliedPantry,
		revertedPantryIds
	);
	const clearEditingShopping = isStaleId(
		view.editingShoppingId,
		prevShopping,
		appliedShopping,
		revertedShoppingIds
	);
	const closeModal = Boolean(
		(view.modal === 'plan' &&
			(closeSelected ||
				clearPlannedRecipe ||
				(view.plannedRecipeId !== undefined && !view.plannedRecipeId && !view.selectedId))) ||
		(view.modal === 'deleteRecipe' && (clearRecipeToDelete || !view.recipeToDeleteId)) ||
		(view.modal === 'cookMeal' &&
			(clearCookingMeal || clearCookingRecipe || (!view.cookingMealId && !view.cookingRecipeId))) ||
		(view.modal === 'editMeal' && (clearEditingMeal || !view.editingMealId))
	);

	return {
		changedKitchen,
		revertedRecipeIds: [...revertedRecipeIds],
		closeSelected,
		closeEditor,
		closeModal,
		clearCookingMeal,
		clearCookingRecipe,
		clearEditingMeal,
		clearRecipeToDelete,
		clearPlannedRecipe,
		clearEditingPantry,
		clearEditingShopping
	};
}

/**
 * Build the kitchen state restored on Basil undo: reverts command mutations back to `previous`
 * while preserving any inline pantry or shopping commits written during UI effects (such as `navigate`).
 */
export function buildButlerUndoState(
	previous: AppState,
	commandApplied: AppState,
	postEffects: AppState
): AppState {
	const commandPantry = new Map(commandApplied.pantry.map((item) => [item.id, item]));
	const postPantry = new Map(postEffects.pantry.map((item) => [item.id, item]));
	const committedPantry = new Map<string, Ingredient>();
	for (const [id, postItem] of postPantry) {
		const cmdItem = commandPantry.get(id);
		if (cmdItem && JSON.stringify(cmdItem) !== JSON.stringify(postItem)) {
			committedPantry.set(id, JSON.parse(JSON.stringify(postItem)) as Ingredient);
		}
	}

	const commandShopping = new Map(commandApplied.shopping.map((item) => [item.id, item]));
	const postShopping = new Map(postEffects.shopping.map((item) => [item.id, item]));
	const committedShopping = new Map<string, ShoppingItem>();
	for (const [id, postItem] of postShopping) {
		const cmdItem = commandShopping.get(id);
		if (cmdItem && JSON.stringify(cmdItem) !== JSON.stringify(postItem)) {
			committedShopping.set(id, JSON.parse(JSON.stringify(postItem)) as ShoppingItem);
		}
	}

	const base = JSON.parse(JSON.stringify(previous)) as AppState;
	if (committedPantry.size > 0) {
		base.pantry = base.pantry.map((item) => committedPantry.get(item.id) ?? item);
	}
	if (committedShopping.size > 0) {
		base.shopping = base.shopping.map((item) => committedShopping.get(item.id) ?? item);
	}
	return base;
}

function dateInMealPlanScope(
	date: string | undefined,
	scope: NonNullable<ReturnType<typeof parseMealPlanScope>>
): boolean {
	return Boolean(date && scopeCoversDate(scope, date));
}

function isOptInRecipeCompletion(command: ButlerCommand, recipeId: string): boolean {
	return (
		command.type === 'recipe.complete' && command.id === recipeId && command.deductPantry === true
	);
}

/** Turn validated Butler commands into stable, readable action cards. */
export function buildButlerActions(
	input: unknown[],
	kitchen: AppState,
	now: Date = new Date()
): ButlerAction[] {
	const commands = z.array(ButlerCommandSchema).max(50).parse(input);
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const parents = commands.map((_, index) => index);
	const find = (index: number): number => {
		if (parents[index] !== index) parents[index] = find(parents[index]);
		return parents[index];
	};
	const join = (left: number, right: number) => {
		const a = find(left);
		const b = find(right);
		if (a !== b) parents[b] = a;
	};
	const firstByResource = new Map<string, number>();
	const share = (index: number, resource: string) => {
		const previous = firstByResource.get(resource);
		if (previous === undefined) firstByResource.set(resource, index);
		else join(index, previous);
	};
	const mealCommands: { index: number; recipeId: string }[] = [];
	const recipeChanges = new Map<string, number[]>();
	let planIndex: number | undefined;

	commands.forEach((command, index) => {
		switch (command.type) {
			case 'recipe.upsert':
				share(index, `recipe:${command.recipe.id}`);
				recipeChanges.set(command.recipe.id, [
					...(recipeChanges.get(command.recipe.id) ?? []),
					index
				]);
				break;
			case 'recipe.delete':
				share(index, `recipe:${command.id}`);
				recipeChanges.set(command.id, [...(recipeChanges.get(command.id) ?? []), index]);
				break;
			case 'recipe.tag': {
				const uniqueIds = [...new Set(command.ids)];
				if (uniqueIds.length === 1) {
					const singleId = uniqueIds[0]!;
					share(index, `recipe:${singleId}`);
					recipeChanges.set(singleId, [...(recipeChanges.get(singleId) ?? []), index]);
				}
				break;
			}
			case 'recipe.open':
			case 'recipe.duplicate':
			case 'recipe.share':
				share(index, `recipe:${command.id}`);
				break;
			case 'recipe.complete':
				share(index, `recipe:${command.id}`);
				recipeChanges.set(command.id, [...(recipeChanges.get(command.id) ?? []), index]);
				break;
			case 'pantry.upsert':
			case 'pantry.delete':
				break;
			case 'meal.upsert':
				share(index, `meal:${command.meal.id}`);
				if (command.meal.recipeId) {
					mealCommands.push({ index, recipeId: command.meal.recipeId });
				}
				break;
			case 'meal.delete':
			case 'meal.complete':
			case 'meal.reopen':
				share(index, `meal:${command.id}`);
				break;
			case 'shopping.upsert':
				share(index, `shopping:${command.item.id}`);
				break;
			case 'shopping.delete':
				share(index, `shopping:${command.id}`);
				break;
			case 'shopping.generate':
				if (command.recipeId !== undefined) {
					share(index, `recipe:${command.recipeId}`);
				} else if (planIndex === undefined) {
					planIndex = index;
				} else {
					join(index, planIndex);
				}
				break;
			case 'preferences.update':
				share(index, 'preferences');
				break;
			default:
				break;
		}
	});

	const hasCompletion = commands.some(isCompletionCommand);

	// A plan refresh is the result of the whole proposed kitchen plan, while cook completions
	// only admit pantry edits they actually depend on so unrelated pantry edits stay separate.
	if (planIndex !== undefined)
		commands.forEach((command, index) => {
			if (
				index !== planIndex &&
				!(command.type === 'shopping.generate' && command.recipeId !== undefined) &&
				isButlerKitchenMutation(command) &&
				(!hasCompletion || !isPantryWrite(command))
			) {
				join(index, planIndex!);
			}
		});
	for (const { index, recipeId } of mealCommands) {
		for (const recipeIndex of recipeChanges.get(recipeId) ?? []) join(index, recipeIndex);
	}
	commands.forEach((command, index) => {
		if (command.type === 'preferences.update') {
			for (const recipeId of Object.keys(command.preferences.ratings ?? {})) {
				for (const recipeIndex of recipeChanges.get(recipeId) ?? []) join(index, recipeIndex);
			}
		}
	});
	// Meal edits and completion refer to the recipe attached to the current meal.
	for (const meal of kitchen.meals) {
		const touching = commands
			.map((command, index) => ({ command, index }))
			.filter(
				({ command }) =>
					(command.type === 'meal.upsert' ||
						command.type === 'meal.delete' ||
						command.type === 'meal.complete' ||
						command.type === 'meal.reopen') &&
					(command.type === 'meal.upsert' ? command.meal.id : command.id) === meal.id
			);
		for (const { index } of touching) {
			if (!meal.recipeId) continue;
			for (const recipeIndex of recipeChanges.get(meal.recipeId) ?? []) join(index, recipeIndex);
		}
	}

	const groupHasCompletion = (root: number): boolean =>
		commands.some((command, index) => isCompletionCommand(command) && find(index) === root);

	commands.forEach((command, index) => {
		if (isCompletionCommand(command) && command.deductPantry) {
			for (const candidateIndex of dependentPantryIndicesForCompletion(
				commands,
				index,
				kitchen,
				safeNow,
				find,
				groupHasCompletion
			)) {
				join(index, candidateIndex);
			}
		}
	});

	const unclaimedPantryById = new Map<string, number>();
	commands.forEach((command, index) => {
		if (!isPantryWrite(command) || groupHasCompletion(find(index))) return;
		const pantryId =
			command.type === 'pantry.upsert'
				? resolvePantryUpsertTargetId(kitchen.pantry, command.item)
				: command.id;
		const previous = unclaimedPantryById.get(pantryId);
		if (previous === undefined) unclaimedPantryById.set(pantryId, index);
		else join(index, previous);
	});

	const componentHas = (
		root: number,
		predicate: (command: ButlerCommand, index: number) => boolean
	) => commands.some((candidate, idx) => find(idx) === root && predicate(candidate, idx));
	// Any pantry writes that genuinely belong with a cook completion were already joined above;
	// dependent shopping removals must never bridge separate, unrelated, post-cook, or opt-out pantry writes into a completion card.
	const joinDependent = (left: number, right: number) => {
		const a = find(left);
		const b = find(right);
		if (a === b) return;
		if (
			(componentHas(a, isCompletionCommand) && componentHas(b, isPantryWrite)) ||
			(componentHas(b, isCompletionCommand) && componentHas(a, isPantryWrite))
		) {
			return;
		}
		join(a, b);
	};

	// Removals of generated shopping items stay with related meal, recipe, or pantry mutations.
	commands.forEach((command, index) => {
		if (command.type !== 'shopping.delete') return;
		const shoppingItem = kitchen.shopping.find((item) => item.id === command.id);
		const sourceKey = shoppingItem?.sourceKey?.trim();
		if (!shoppingItem || !sourceKey) return;
		const normalizedTarget = normalizeName(shoppingItem.name);
		const recipeTouchesIngredient = (recipeId: string | undefined): boolean => {
			if (!recipeId) return false;
			const existingRecipe = kitchen.recipes.find((recipe) => recipe.id === recipeId);
			const upsertedRecipe = findRecipeInKitchenBatch(recipeId, kitchen, commands);
			const recipes = [existingRecipe, upsertedRecipe].filter(
				(entry): entry is NonNullable<typeof entry> => Boolean(entry)
			);
			if (recipes.length === 0) return false;
			return recipes.some((recipe) =>
				recipe.ingredients.some((ingredient) => normalizeName(ingredient.name) === normalizedTarget)
			);
		};
		const dependentIndices: number[] = [];
		const addDependent = (candidateIndex: number) => {
			if (candidateIndex !== index && !dependentIndices.includes(candidateIndex)) {
				dependentIndices.push(candidateIndex);
			}
		};
		const flushDependentTargets = () => {
			const nonPantryTargets = dependentIndices.filter(
				(targetIndex) => !componentHas(find(targetIndex), isPantryWrite)
			);
			const completionPantryTargets = dependentIndices.filter((targetIndex) => {
				const root = find(targetIndex);
				return componentHas(root, isPantryWrite) && componentHas(root, isCompletionCommand);
			});
			const standalonePantryTargets = dependentIndices.filter((targetIndex) => {
				const root = find(targetIndex);
				return componentHas(root, isPantryWrite) && !componentHas(root, isCompletionCommand);
			});
			for (const targetIndex of [
				...nonPantryTargets,
				...completionPantryTargets,
				...standalonePantryTargets
			]) {
				joinDependent(index, targetIndex);
			}
		};

		const mealPlanScope = parseMealPlanScope(sourceKey);

		if (shoppingItem.checked) {
			if (mealPlanScope) {
				commands.forEach((candidate, candidateIndex) => {
					if (candidate.type !== 'meal.complete' || !candidate.deductPantry) return;
					const existing = findMealInKitchenBatch(candidate.id, kitchen, commands);
					if (!dateInMealPlanScope(existing?.date, mealPlanScope)) return;
					if (recipeTouchesIngredient(existing?.recipeId)) {
						addDependent(candidateIndex);
					}
				});
			} else if (sourceKey.startsWith('recipe:')) {
				const recipeId = sourceKey.slice('recipe:'.length);
				if (recipeTouchesIngredient(recipeId)) {
					commands.forEach((candidate, candidateIndex) => {
						if (isOptInRecipeCompletion(candidate, recipeId)) {
							addDependent(candidateIndex);
						}
					});
				}
			}
			commands.forEach((candidate, candidateIndex) => {
				if (
					candidate.type !== 'pantry.upsert' ||
					!(candidate.item.quantity > 0) ||
					!candidate.item.unit.trim()
				) {
					return;
				}
				const existingPantry = kitchen.pantry.find((item) => item.id === candidate.item.id);
				const previousInNextUnit = existingPantry
					? convertCompatibleQuantity(
							existingPantry.quantity,
							existingPantry.unit,
							candidate.item.unit
						)
					: 0;
				if (
					previousInNextUnit !== undefined &&
					!(candidate.item.quantity > Math.max(0, previousInNextUnit))
				) {
					return;
				}
				if (
					normalizeName(candidate.item.name) === normalizedTarget ||
					(existingPantry && normalizeName(existingPantry.name) === normalizedTarget)
				) {
					addDependent(candidateIndex);
				}
			});
			flushDependentTargets();
			return;
		}

		if (sourceKey.startsWith('recipe:')) {
			const recipeId = sourceKey.slice('recipe:'.length);
			for (const recipeIndex of recipeChanges.get(recipeId) ?? []) addDependent(recipeIndex);
			commands.forEach((candidate, candidateIndex) => {
				if (candidate.type === 'meal.upsert' && candidate.meal.recipeId === recipeId) {
					addDependent(candidateIndex);
				} else if (
					candidate.type === 'meal.upsert' ||
					candidate.type === 'meal.delete' ||
					candidate.type === 'meal.complete'
				) {
					const mealId = candidate.type === 'meal.upsert' ? candidate.meal.id : candidate.id;
					if (kitchen.meals.find((meal) => meal.id === mealId)?.recipeId === recipeId)
						addDependent(candidateIndex);
				}
			});
		} else if (mealPlanScope) {
			const scopeRecipeIds = new Set<string>();
			for (const meal of kitchen.meals) {
				if (meal.recipeId && dateInMealPlanScope(meal.date, mealPlanScope)) {
					scopeRecipeIds.add(meal.recipeId);
				}
			}
			commands.forEach((candidate, candidateIndex) => {
				if (candidate.type === 'meal.upsert') {
					const existing = kitchen.meals.find((meal) => meal.id === candidate.meal.id);
					if (
						dateInMealPlanScope(candidate.meal.date, mealPlanScope) ||
						dateInMealPlanScope(existing?.date, mealPlanScope)
					) {
						if (candidate.meal.recipeId) scopeRecipeIds.add(candidate.meal.recipeId);
						if (existing?.recipeId) scopeRecipeIds.add(existing.recipeId);
						if (
							recipeTouchesIngredient(candidate.meal.recipeId) ||
							recipeTouchesIngredient(existing?.recipeId)
						) {
							addDependent(candidateIndex);
						}
					}
				} else if (candidate.type === 'meal.delete' || candidate.type === 'meal.complete') {
					const existing = kitchen.meals.find((meal) => meal.id === candidate.id);
					if (dateInMealPlanScope(existing?.date, mealPlanScope)) {
						if (existing?.recipeId) scopeRecipeIds.add(existing.recipeId);
						if (recipeTouchesIngredient(existing?.recipeId)) {
							addDependent(candidateIndex);
						}
					}
				}
			});
			for (const [recipeId, indices] of recipeChanges) {
				if (!recipeTouchesIngredient(recipeId)) continue;
				for (const recipeIndex of indices) {
					const recipeCommand = commands[recipeIndex];
					if (
						recipeCommand.type === 'recipe.complete'
							? recipeCommand.deductPantry === true
							: scopeRecipeIds.has(recipeId)
					) {
						addDependent(recipeIndex);
					}
				}
			}
		} else if (sourceKey.startsWith('meal:')) {
			const mealId = sourceKey.split(':')[1] ?? '';
			const existingMeal = kitchen.meals.find((meal) => meal.id === mealId);
			if (existingMeal?.recipeId) {
				for (const recipeIndex of recipeChanges.get(existingMeal.recipeId) ?? [])
					addDependent(recipeIndex);
			}
			commands.forEach((candidate, candidateIndex) => {
				if (
					(candidate.type === 'meal.upsert' && candidate.meal.id === mealId) ||
					((candidate.type === 'meal.delete' || candidate.type === 'meal.complete') &&
						candidate.id === mealId)
				) {
					addDependent(candidateIndex);
				}
			});
		}

		commands.forEach((candidate, candidateIndex) => {
			if (candidate.type === 'pantry.upsert') {
				const existingPantry = kitchen.pantry.find((item) => item.id === candidate.item.id);
				if (
					normalizeName(candidate.item.name) === normalizedTarget ||
					(existingPantry && normalizeName(existingPantry.name) === normalizedTarget)
				) {
					addDependent(candidateIndex);
				}
			} else if (candidate.type === 'pantry.delete') {
				const existingPantry = kitchen.pantry.find((item) => item.id === candidate.id);
				if (existingPantry && normalizeName(existingPantry.name) === normalizedTarget) {
					addDependent(candidateIndex);
				}
			}
		});
		flushDependentTargets();
	});

	const groups = new Map<number, { index: number; command: ButlerCommand }[]>();
	commands.forEach((command, index) => {
		const root = find(index);
		const group = groups.get(root) ?? [];
		group.push({ index, command });
		groups.set(root, group);
	});
	return [...groups.values()]
		.map((group) => group.sort((a, b) => a.index - b.index))
		.sort((a, b) => a[0].index - b[0].index)
		.map((group) =>
			makeAction(
				group.map(({ command }) => command),
				group[0].index,
				kitchen
			)
		);
}

function isKitchenMutation(command: ButlerCommand): boolean {
	return !['navigate', 'recipe.open', 'recipe.duplicate', 'recipe.share', 'ui'].includes(
		command.type
	);
}

type CompletionCommand = Extract<ButlerCommand, { type: 'recipe.complete' | 'meal.complete' }>;

function isCompletionCommand(command: ButlerCommand): command is CompletionCommand {
	return command.type === 'recipe.complete' || command.type === 'meal.complete';
}

function isPantryWrite(
	command: ButlerCommand
): command is Extract<ButlerCommand, { type: 'pantry.upsert' | 'pantry.delete' }> {
	return command.type === 'pantry.upsert' || command.type === 'pantry.delete';
}

function resolvedRecipeCompleteServings(
	requestedServings: number | undefined,
	recipeServings: number
): number {
	const raw = requestedServings ?? recipeServings;
	return Number.isFinite(raw) && raw >= 1 ? Math.round(Math.min(10_000, raw) * 100) / 100 : 1;
}

function deductedPantryAmounts(
	pantryBefore: Ingredient[],
	recipe: AppState['recipes'][number],
	servings: number,
	now: Date
): Map<string, number> {
	const after = consumePantry(pantryBefore, recipe, servings, now);
	const deducted = new Map<string, number>();
	for (let i = 0; i < pantryBefore.length; i++) {
		const beforeQty = pantryBefore[i].quantity;
		const afterQty = after[i]?.quantity ?? beforeQty;
		const delta = Math.round((beforeQty - afterQty) * 10_000) / 10_000;
		if (delta > 0) deducted.set(pantryBefore[i].id, delta);
	}
	return deducted;
}

function deductionsDiffer(left: Map<string, number>, right: Map<string, number>): boolean {
	if (left.size !== right.size) return true;
	for (const [id, amount] of left) {
		if (right.get(id) !== amount) return true;
	}
	return false;
}

type SimulatedKitchen = {
	recipes: AppState['recipes'];
	meals: AppState['meals'];
	pantry: Ingredient[];
};

function resolveCompletionTarget(
	state: Pick<SimulatedKitchen, 'recipes' | 'meals'>,
	command: CompletionCommand
): { recipe: AppState['recipes'][number]; servings: number } | undefined {
	if (command.type === 'recipe.complete') {
		const recipe = state.recipes.find((item) => item.id === command.id);
		return recipe
			? { recipe, servings: resolvedRecipeCompleteServings(command.servings, recipe.servings) }
			: undefined;
	}
	const targetMeal = state.meals.find((item) => item.id === command.id);
	if (
		!targetMeal ||
		targetMeal.completedAt ||
		!targetMeal.recipeId ||
		typeof targetMeal.servings !== 'number'
	) {
		return undefined;
	}
	const recipe = state.recipes.find((item) => item.id === targetMeal.recipeId);
	return recipe ? { recipe, servings: targetMeal.servings } : undefined;
}

function stepSimulatedKitchen(
	state: SimulatedKitchen,
	entry: ButlerCommand,
	now: Date
): SimulatedKitchen {
	let { recipes, meals, pantry } = state;
	switch (entry.type) {
		case 'recipe.upsert':
			recipes = recipes.some((item) => item.id === entry.recipe.id)
				? recipes.map((item) => (item.id === entry.recipe.id ? entry.recipe : item))
				: [...recipes, entry.recipe];
			break;
		case 'recipe.delete':
			recipes = recipes.filter((item) => item.id !== entry.id);
			meals = meals.filter((item) => item.recipeId !== entry.id);
			break;
		case 'recipe.tag':
			recipes = applyBatchRecipeTagChanges(recipes, new Set(entry.ids), {
				addTags: entry.addTags,
				removeTags: entry.removeTags
			}).recipes;
			break;
		case 'pantry.upsert': {
			const promoted = promoteSampleIngredient(entry.item);
			try {
				pantry = upsertPantryItem(pantry, promoted);
			} catch {
				pantry = pantry.some((item) => item.id === promoted.id)
					? pantry.map((item) => (item.id === promoted.id ? promoted : item))
					: [...pantry, promoted];
			}
			break;
		}
		case 'pantry.delete':
			pantry = pantry.filter((item) => item.id !== entry.id);
			break;
		case 'meal.upsert': {
			const previous = meals.find((item) => item.id === entry.meal.id);
			const { completedAt: _completedAt, ...baseMeal } = entry.meal;
			const nextMeal: Meal =
				previous?.completedAt && baseMeal.recipeId
					? { ...baseMeal, completedAt: previous.completedAt }
					: baseMeal;
			meals = previous
				? meals.map((item) => (item.id === nextMeal.id ? nextMeal : item))
				: [...meals, nextMeal];
			break;
		}
		case 'meal.delete':
			meals = meals.filter((item) => item.id !== entry.id);
			break;
		case 'meal.reopen': {
			const targetMeal = meals.find((item) => item.id === entry.id);
			if (targetMeal && canReopenMeal(targetMeal)) {
				meals = meals.map((item) => {
					if (item.id !== entry.id) return item;
					const {
						completedAt: _completedAt,
						leftoverServings: _leftoverServings,
						pantryDeductions: _pantryDeductions,
						sample: _sample,
						...reopened
					} = item;
					return reopened;
				});
			}
			break;
		}
		case 'meal.complete':
		case 'recipe.complete': {
			const target = entry.deductPantry ? resolveCompletionTarget(state, entry) : undefined;
			if (entry.type === 'meal.complete') {
				const targetMeal = meals.find((item) => item.id === entry.id);
				if (targetMeal && !targetMeal.completedAt) {
					meals = meals.map((item) =>
						item.id === entry.id ? { ...item, completedAt: now.toISOString() } : item
					);
				}
			}
			if (target) {
				pantry = consumePantry(pantry, target.recipe, target.servings, now);
			}
			break;
		}
	}
	return { recipes, meals, pantry };
}

function dependentPantryIndicesForCompletion(
	commands: ButlerCommand[],
	completionIndex: number,
	kitchen: AppState,
	now: Date,
	find: (index: number) => number,
	groupHasCompletion: (root: number) => boolean
): number[] {
	const completion = commands[completionIndex];
	if (!completion || !isCompletionCommand(completion) || !completion.deductPantry) return [];

	const simulateBefore = (excludedIndices?: ReadonlySet<number>): SimulatedKitchen => {
		let state: SimulatedKitchen = {
			recipes: kitchen.recipes,
			meals: kitchen.meals,
			pantry: kitchen.pantry
		};
		for (let i = 0; i < completionIndex; i++) {
			if (excludedIndices?.has(i)) continue;
			state = stepSimulatedKitchen(state, commands[i], now);
		}
		return state;
	};

	const baseline = simulateBefore();
	const completionTarget = resolveCompletionTarget(baseline, completion);
	if (!completionTarget) return [];
	const { recipe: targetRecipe, servings } = completionTarget;

	const recipeIngredientNames = new Set(
		targetRecipe.ingredients
			.filter(
				(ing) => Number.isFinite(ing.quantity) && ing.quantity > 0 && Boolean(ing.unit.trim())
			)
			.map((ing) => normalizeName(ing.name))
	);
	if (recipeIngredientNames.size === 0) return [];

	const completionRoot = find(completionIndex);
	const lockedAfterDeduction = new Set<string>();
	const candidatesByPantryId = new Map<string, number[]>();
	let stepState: SimulatedKitchen = {
		recipes: kitchen.recipes,
		meals: kitchen.meals,
		pantry: kitchen.pantry
	};

	for (let i = 0; i < completionIndex; i++) {
		const entry = commands[i];
		const nextStepState = stepSimulatedKitchen(stepState, entry, now);
		if (entry.type === 'pantry.upsert') {
			const promoted = promoteSampleIngredient(entry.item);
			const targetId = resolvePantryUpsertTargetId(stepState.pantry, promoted);
			const currentItem = kitchen.pantry.find((item) => item.id === targetId);
			const stepItem = stepState.pantry.find((item) => item.id === targetId);
			const afterItem = nextStepState.pantry.find((item) => item.id === targetId) ?? promoted;
			const touchesRecipeIngredient =
				(currentItem !== undefined && recipeIngredientNames.has(normalizeName(currentItem.name))) ||
				(stepItem !== undefined && recipeIngredientNames.has(normalizeName(stepItem.name))) ||
				recipeIngredientNames.has(normalizeName(promoted.name));
			if (
				!lockedAfterDeduction.has(targetId) &&
				touchesRecipeIngredient &&
				!reducesIngredientStock(currentItem, afterItem)
			) {
				const existingIndices = candidatesByPantryId.get(targetId) ?? [];
				const resetChain =
					(stepItem !== undefined && reducesIngredientStock(stepItem, afterItem)) ||
					existingIndices.some((idx) => {
						const root = find(idx);
						return groupHasCompletion(root) && root !== completionRoot;
					});
				candidatesByPantryId.set(targetId, resetChain ? [i] : [...existingIndices, i]);
			} else if (reducesIngredientStock(currentItem, afterItem)) {
				candidatesByPantryId.delete(targetId);
			}
		} else if (entry.type === 'pantry.delete') {
			candidatesByPantryId.delete(entry.id);
		} else if (isCompletionCommand(entry) && entry.deductPantry && find(i) === completionRoot) {
			const stepTarget = resolveCompletionTarget(stepState, entry);
			if (stepTarget) {
				for (const id of deductedPantryAmounts(
					stepState.pantry,
					stepTarget.recipe,
					stepTarget.servings,
					now
				).keys()) {
					lockedAfterDeduction.add(id);
				}
			}
		}
		stepState = nextStepState;
	}
	if (candidatesByPantryId.size === 0) return [];

	const baselineDeductions = deductedPantryAmounts(baseline.pantry, targetRecipe, servings, now);
	const dependent: number[] = [];
	for (const [pantryId, indices] of candidatesByPantryId) {
		const withoutItem = simulateBefore(new Set(indices));
		const withoutDeductions = deductedPantryAmounts(
			withoutItem.pantry,
			targetRecipe,
			servings,
			now
		);
		if (deductionsDiffer(baselineDeductions, withoutDeductions)) {
			dependent.push(...indices);
		}
	}
	return dependent;
}

function makeAction(
	commands: ButlerCommand[],
	firstIndex: number,
	kitchen: AppState
): ButlerAction {
	const destructive = commands.some(isDestructiveCommand);
	const lookup = createLookupState(kitchen);
	const evaluated = commands.map((command) => {
		const description = describe(command, lookup);
		const detail = formatCommandDetail(command, lookup, description);
		recordCommandInLookup(command, lookup);
		return { command, description, detail };
	});
	const details = evaluated.map((entry) => entry.detail);

	if (commands.length === 1) {
		const { description } = evaluated[0];
		return {
			id: `butler-action-${firstIndex}`,
			label: description.label,
			title: description.title,
			summary: description.summary,
			details,
			commands,
			destructive
		};
	}
	const plan =
		commands.some((command) => command.type === 'shopping.generate' && !command.recipeId) ||
		(commands.some((command) => command.type === 'meal.upsert') &&
			commands.some((command) => command.type === 'recipe.upsert'));
	const descriptions = evaluated.map((entry) => entry.description);
	const subjects = [...new Set(descriptions.map(({ title }) => title).filter(Boolean))];
	const context = [...new Set(descriptions.map(({ summary }) => summary).filter(Boolean))].slice(
		0,
		3
	);
	for (const { command, description } of evaluated) {
		if (
			isCompletionCommand(command) &&
			description.summary &&
			!context.includes(description.summary)
		) {
			context.push(description.summary);
		}
	}
	return {
		id: `butler-action-${firstIndex}`,
		label: plan ? 'Apply plan' : `Apply ${commands.length} changes`,
		title: subjects.slice(0, 2).join(' and ') || 'Kitchen updates',
		summary: `${commands.length} related changes: ${context.join('; ')}${destructive ? '; includes a removal' : ''}.`,
		details,
		commands,
		destructive
	};
}

function cleanInline(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

function truncateInline(value: string, maxLength: number): string {
	const cleaned = cleanInline(value);
	if (cleaned.length <= maxLength) return cleaned;
	if (maxLength <= 1) return cleaned.slice(0, Math.max(0, maxLength));
	return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

function clampLeftovers(value: number | undefined, servings?: number): number | undefined {
	if (value === undefined || !Number.isFinite(value)) return undefined;
	const upper = servings !== undefined && Number.isFinite(servings) ? Math.max(0, servings) : value;
	const rounded = Math.round(Math.min(upper, Math.max(0, value)) * 100) / 100;
	return Object.is(rounded, -0) ? 0 : rounded;
}

function formatLeftovers(count: number): string {
	return `${count} leftover${count === 1 ? '' : 's'}`;
}

function completionDetails(
	deductPantry: unknown,
	leftoverServings: unknown,
	servings: number | undefined
): { previewLines: [string, string]; summarySuffix: string } {
	const deduction = deductPantry === true ? 'Deducts pantry stock' : 'Pantry stock unchanged';
	const leftovers =
		clampLeftovers(typeof leftoverServings === 'number' ? leftoverServings : 0, servings) ?? 0;
	return {
		previewLines: [`Pantry deduction: ${deduction}`, `Leftover servings: ${leftovers}`],
		summarySuffix: `${deduction} · ${formatLeftovers(leftovers)}`
	};
}

function findInBatchOrKitchen<T extends { id: string }>(
	id: string | undefined,
	items: T[],
	batch: unknown[],
	commandType: string,
	payloadKey: string
): T | undefined {
	if (!id) return undefined;
	for (let i = batch.length - 1; i >= 0; i--) {
		const entry = batch[i] as Record<string, unknown> | undefined;
		const candidate =
			entry?.type === commandType ? (entry[payloadKey] as T | undefined) : undefined;
		if (candidate?.id === id) return candidate;
	}
	return items.find((item) => item.id === id);
}

function findRecipeInKitchenBatch(
	id: string | undefined,
	kitchen: AppState,
	batch: unknown[] = []
) {
	return findInBatchOrKitchen(id, kitchen.recipes, batch, 'recipe.upsert', 'recipe');
}

function findMealInKitchenBatch(id: string | undefined, kitchen: AppState, batch: unknown[] = []) {
	return findInBatchOrKitchen(id, kitchen.meals, batch, 'meal.upsert', 'meal');
}

function words(value: string): string {
	return value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]/g, ' ');
}

/** Format a single Butler command into a human-readable read-only Details preview. */
export function previewButlerCommand(
	command: unknown,
	kitchen: AppState,
	batch: unknown[] = []
): string {
	function findBatchRecipe(id: string | undefined) {
		if (!id) return undefined;
		for (let i = batch.length - 1; i >= 0; i--) {
			const entry = batch[i] as Record<string, unknown> | undefined;
			const recipe =
				entry?.type === 'recipe.upsert' ? (entry.recipe as AppState['recipes'][number]) : undefined;
			if (recipe?.id === id) return recipe;
		}
		return kitchen.recipes.find((item) => item.id === id);
	}

	function findBatchMeal(id: string | undefined) {
		if (!id) return undefined;
		for (let i = batch.length - 1; i >= 0; i--) {
			const entry = batch[i] as Record<string, unknown> | undefined;
			const meal =
				entry?.type === 'meal.upsert' ? (entry.meal as AppState['meals'][number]) : undefined;
			if (meal?.id === id) return meal;
		}
		return kitchen.meals.find((item) => item.id === id);
	}

	function format(value: unknown, depth = 0): string {
		if (Array.isArray(value))
			return value.map((item, i) => `${i + 1}. ${format(item, depth)}`).join('\n');
		if (value && typeof value === 'object')
			return Object.entries(value)
				.filter(([key]) => key !== 'type' && key !== 'id' && key !== 'image')
				.map(([key, item]) => {
					if (key === 'recipeId')
						return `Recipe: ${findBatchRecipe(String(item))?.title ?? String(item)}`;
					if (key === 'quantity' && typeof item === 'number')
						return `${words(key)}: ${formatRecipeQuantity(item)}`;
					return `${words(key)}: ${typeof item === 'object' ? '\n' : ''}${format(item, depth + 1)}`;
				})
				.join('\n');
		return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '');
	}

	const record = command as Record<string, unknown> | undefined;
	const type = record?.type;
	if (type === 'recipe.complete' || type === 'meal.complete') {
		const targetId = typeof record?.id === 'string' ? record.id : undefined;
		const meal =
			type === 'meal.complete' ? findMealInKitchenBatch(targetId, kitchen, batch) : undefined;
		const recipe = findRecipeInKitchenBatch(
			type === 'meal.complete' ? meal?.recipeId : targetId,
			kitchen,
			batch
		);
		const servings =
			type === 'meal.complete'
				? meal?.servings
				: typeof record?.servings === 'number'
					? record.servings
					: recipe?.servings;
		const detail =
			type === 'meal.complete'
				? meal
					? `Meal: ${meal.slot} · ${meal.date} · ${meal.servings} servings`
					: ''
				: servings !== undefined
					? `Servings: ${servings}`
					: '';
		return [
			recipe?.title ?? (type === 'meal.complete' ? 'Meal' : 'Recipe'),
			detail,
			...completionDetails(record?.deductPantry, record?.leftoverServings, servings).previewLines
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'meal.upsert' && record?.meal && typeof record.meal === 'object') {
		const mealData = record.meal as Record<string, unknown>;
		const existing =
			typeof mealData.id === 'string'
				? kitchen.meals.find((item) => item.id === mealData.id)
				: undefined;
		const recipeId = typeof mealData.recipeId === 'string' ? mealData.recipeId : undefined;
		const noteText =
			typeof mealData.note === 'string' ? mealData.note.trim() || undefined : undefined;
		const recipeTitle = findBatchRecipe(recipeId)?.title;
		const title = recipeTitle ?? noteText ?? 'Meal';
		const servings = typeof mealData.servings === 'number' ? mealData.servings : undefined;
		const requestedLeftovers =
			typeof mealData.leftoverServings === 'number' ? mealData.leftoverServings : undefined;
		const leftovers =
			existing?.completedAt && recipeId
				? clampLeftovers(requestedLeftovers ?? existing.leftoverServings, servings)
				: undefined;
		return [
			title,
			`Meal: ${String(mealData.slot ?? '')} · ${String(mealData.date ?? '')}${servings !== undefined ? ` · ${servings} servings` : ''}`,
			recipeTitle && noteText ? `Note: ${noteText}` : '',
			leftovers !== undefined ? `Leftover servings: ${leftovers}` : ''
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'meal.delete') {
		const mealId = typeof record?.id === 'string' ? record.id : undefined;
		const meal = findBatchMeal(mealId);
		const title = findBatchRecipe(meal?.recipeId)?.title ?? meal?.note ?? 'Meal';
		return [title, meal ? `Meal: ${meal.slot} · ${meal.date}` : 'Remove from meal plan']
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'meal.reopen') {
		const mealId = typeof record?.id === 'string' ? record.id : undefined;
		const meal = findMealInKitchenBatch(mealId, kitchen, batch);
		const title = findRecipeInKitchenBatch(meal?.recipeId, kitchen, batch)?.title ?? 'Meal';
		return [
			title,
			meal
				? `Meal: ${meal.slot} · ${meal.date} · ${meal.servings} servings`
				: 'Reopen planned meal',
			'Pantry stock: Unchanged'
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'recipe.duplicate') {
		const recipeId = typeof record?.id === 'string' ? record.id : undefined;
		const recipe = findBatchRecipe(recipeId);
		const title = recipe?.title ?? 'Recipe';
		const servings = typeof record?.servings === 'number' ? record.servings : recipe?.servings;
		const scalingWarning = recipe ? validateDuplicateRecipeScaling(recipe, servings) : '';
		return [
			title,
			'Action: Open a copy in the recipe editor',
			servings !== undefined ? `Servings: ${servings}` : '',
			scalingWarning ? `Note: ${scalingWarning}` : ''
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'recipe.share') {
		const recipeId = typeof record?.id === 'string' ? record.id : undefined;
		const recipe = findBatchRecipe(recipeId);
		const title = recipe?.title ?? 'Recipe';
		const servings = typeof record?.servings === 'number' ? record.servings : recipe?.servings;
		return [
			title,
			'Action: Share plain-text recipe',
			servings !== undefined ? `Servings: ${servings}` : ''
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'recipe.tag') {
		const rawIds = Array.isArray(record?.ids)
			? [...new Set(record.ids.filter((entry): entry is string => typeof entry === 'string'))]
			: [];
		const titles = rawIds.map((recipeId) => findBatchRecipe(recipeId)?.title ?? recipeId);
		const addTags = Array.isArray(record?.addTags)
			? record.addTags.filter((entry): entry is string => typeof entry === 'string')
			: [];
		const removeTags = Array.isArray(record?.removeTags)
			? record.removeTags.filter((entry): entry is string => typeof entry === 'string')
			: [];
		return [
			titles.length === 1 ? titles[0] : `Recipes (${titles.length}): ${titles.join(', ')}`,
			addTags.length > 0 ? `Add tags: ${addTags.join(', ')}` : '',
			removeTags.length > 0 ? `Remove tags: ${removeTags.join(', ')}` : ''
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'shopping.generate') {
		const recipeId = typeof record?.recipeId === 'string' ? record.recipeId : undefined;
		if (recipeId) {
			const recipe = findBatchRecipe(recipeId);
			const title = recipe?.title ?? recipeId;
			const servings = typeof record?.servings === 'number' ? record.servings : recipe?.servings;
			return [
				'Shopping list',
				`Recipe: ${title}`,
				servings !== undefined ? `Servings: ${servings}` : ''
			]
				.filter(Boolean)
				.join('\n');
		}
		const startDate = typeof record?.startDate === 'string' ? record.startDate : undefined;
		const endDate = typeof record?.endDate === 'string' ? record.endDate : undefined;
		const weekStart = typeof record?.weekStart === 'string' ? record.weekStart : undefined;
		const rangeDetail =
			startDate && endDate
				? startDate === endDate
					? `Dates: ${startDate}`
					: `Dates: ${startDate} to ${endDate}`
				: weekStart
					? `Week of: ${weekStart}`
					: 'Refresh from your meal plan and pantry';
		return ['Shopping list', rangeDetail].join('\n');
	}

	const target = typeof record?.id === 'string' ? record.id : undefined;
	const mealTarget = findBatchMeal(target);
	const name =
		findBatchRecipe(target)?.title ??
		(mealTarget ? (findBatchRecipe(mealTarget.recipeId)?.title ?? mealTarget.note) : undefined) ??
		kitchen.pantry.find((item) => item.id === target)?.name ??
		kitchen.shopping.find((item) => item.id === target)?.name;
	return [name, format(command)].filter(Boolean).join('\n') || 'Kitchen update';
}

function hasExistingRecord<T>(
	id: string,
	initial: Map<string, T>,
	proposed: Map<string, T>,
	deleted: Set<string>
): boolean {
	if (deleted.has(id)) return false;
	return initial.has(id) || proposed.has(id);
}

function findRecipe(id: string, lookup: LookupState): Recipe | undefined {
	return lookup.proposedRecipes.get(id) ?? lookup.initialRecipes.get(id);
}

function findPantryItem(id: string, lookup: LookupState): Ingredient | undefined {
	return lookup.proposedPantry.get(id) ?? lookup.initialPantry.get(id);
}

function findMeal(id: string, lookup: LookupState): Meal | undefined {
	return lookup.proposedMeals.get(id) ?? lookup.initialMeals.get(id);
}

function findUncompletedMealForRecipe(recipeId: string, lookup: LookupState): Meal | undefined {
	for (const [id, initialMeal] of lookup.initialMeals) {
		if (lookup.deletedMeals.has(id) || lookup.completedMeals.has(id)) continue;
		const meal = lookup.proposedMeals.get(id) ?? initialMeal;
		if (meal.recipeId === recipeId && !meal.completedAt) return meal;
	}
	for (const [id, proposedMeal] of lookup.proposedMeals) {
		if (
			lookup.initialMeals.has(id) ||
			lookup.deletedMeals.has(id) ||
			lookup.completedMeals.has(id)
		) {
			continue;
		}
		if (proposedMeal.recipeId === recipeId && !proposedMeal.completedAt) return proposedMeal;
	}
	return undefined;
}

function findShoppingItem(id: string, lookup: LookupState): ShoppingItem | undefined {
	return lookup.proposedShopping.get(id) ?? lookup.initialShopping.get(id);
}

function formatMealCompletionNotes(
	command: Extract<ButlerCommand, { type: 'meal.complete' | 'recipe.complete' }>,
	servings?: number
): {
	deductNote: string;
	leftoverSummary: string;
	leftoverDetail: string;
} {
	const deductNote = command.deductPantry ? 'Deducts pantry stock' : 'Pantry stock unchanged';
	const leftovers = clampLeftovers(command.leftoverServings ?? 0, servings) ?? 0;
	return {
		deductNote,
		leftoverSummary: formatLeftovers(leftovers),
		leftoverDetail: `${leftovers} leftover serving${leftovers === 1 ? '' : 's'}`
	};
}

function formatPreferencesSummary(preferences: Partial<Preferences>, lookup: LookupState): string {
	const parts: string[] = [];
	for (const [key, value] of Object.entries(preferences)) {
		if (value === undefined) continue;
		if (key === 'cuisines' && Array.isArray(value)) {
			parts.push(`cuisines: ${value.length ? value.join(', ') : 'any'}`);
		} else if (key === 'pinnedTags' && Array.isArray(value)) {
			const cleaned = normalizePinnedTags(value) ?? [];
			parts.push(`pinned tags: ${cleaned.length ? cleaned.join(', ') : 'none'}`);
		} else if (key === 'maxTime' && typeof value === 'number') {
			parts.push(`max time: ${value} min`);
		} else if (key === 'dark' && typeof value === 'boolean') {
			parts.push(`appearance: ${value ? 'dark mode' : 'light mode'}`);
		} else if (key === 'ratings' && value && typeof value === 'object') {
			const entries = Object.entries(value as Record<string, number>).map(([recipeId, rating]) => {
				const title = findRecipe(recipeId, lookup)?.title ?? recipeId;
				return `${cleanInline(title)} (${rating}/5)`;
			});
			if (entries.length) parts.push(`ratings: ${entries.join(', ')}`);
		} else if (key === 'reasoning' && value && typeof value === 'object') {
			const settings = value as NonNullable<Preferences['reasoning']>;
			const details = [
				settings.effort ? `effort ${settings.effort}` : '',
				settings.enabled !== undefined ? (settings.enabled ? 'enabled' : 'disabled') : '',
				settings.budgetTokens !== undefined ? `${settings.budgetTokens} tokens` : ''
			].filter(Boolean);
			parts.push(`reasoning: ${details.join(', ') || 'updated'}`);
		} else {
			const label = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
			parts.push(`${label}: ${cleanInline(String(value)) || 'none'}`);
		}
	}
	return parts.join(' · ') || 'Kitchen preferences';
}

function formatRecipeTagDelta(command: Extract<ButlerCommand, { type: 'recipe.tag' }>): string {
	return [
		...(command.addTags ?? []).map((tag) => `+${cleanInline(tag)}`),
		...(command.removeTags ?? []).map((tag) => `-${cleanInline(tag)}`)
	]
		.filter((entry) => entry.length > 1)
		.join(', ');
}

function formatCommandDetail(
	command: ButlerCommand,
	lookup: LookupState,
	description: Omit<ButlerAction, 'id' | 'details' | 'commands' | 'destructive'>
): string {
	const raw = (() => {
		switch (command.type) {
			case 'recipe.upsert': {
				const recipe = command.recipe;
				const exists = hasExistingRecord(
					recipe.id,
					lookup.initialRecipes,
					lookup.proposedRecipes,
					lookup.deletedRecipes
				);
				const verb = exists ? 'Update recipe' : 'Add recipe';
				const meta = [
					`${recipe.time} min`,
					`${recipe.servings} serving${recipe.servings === 1 ? '' : 's'}`,
					truncateInline(recipe.difficulty, 24),
					truncateInline(recipe.cuisine, 32)
				].filter(Boolean);
				const visibleIngredients = recipe.ingredients
					.slice(0, MAX_RECIPE_DETAIL_INGREDIENTS)
					.map((item) =>
						truncateInline(
							`${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''} ${item.name}`,
							32
						)
					);
				const extraIngredients = recipe.ingredients.length - visibleIngredients.length;
				const ingredients = visibleIngredients.length
					? `Ingredients: ${truncateInline(visibleIngredients.join(', '), 84)}${
							extraIngredients > 0 ? ` (+${extraIngredients} more)` : ''
						}`
					: '';
				const visibleSteps = recipe.steps
					.slice(0, MAX_RECIPE_DETAIL_STEPS)
					.map((step, index) => `${index + 1}. ${truncateInline(step, 48)}`);
				const extraSteps = recipe.steps.length - visibleSteps.length;
				const steps = visibleSteps.length
					? `Steps: ${truncateInline(visibleSteps.join(' '), 92)}${
							extraSteps > 0 ? ` (+${extraSteps} more)` : ''
						}`
					: '';
				return [
					`${verb}: ${truncateInline(recipe.title, 64)}`,
					...meta,
					...(ingredients ? [ingredients] : []),
					...(steps ? [steps] : [])
				].join(' · ');
			}
			case 'recipe.delete': {
				const recipe = findRecipe(command.id, lookup);
				const title = cleanInline(recipe?.title ?? command.id);
				const mealCount = lookup.initialMealCountByRecipe.get(command.id) ?? 0;
				const mealNote = mealCount
					? ` · removes ${mealCount} scheduled meal${mealCount === 1 ? '' : 's'}`
					: '';
				return `Remove recipe: ${title}${mealNote}`;
			}
			case 'recipe.tag': {
				const uniqueIds = [...new Set(command.ids)];
				const titles = uniqueIds.map((id) => cleanInline(findRecipe(id, lookup)?.title ?? id));
				const targetLabel =
					titles.length === 1
						? (titles[0] ?? 'Recipe')
						: titles.length === 2
							? `${titles[0]} and ${titles[1]}`
							: `${titles.length} recipes (${truncateInline(titles.slice(0, 3).join(', '), 72)}${
									titles.length > 3 ? `, +${titles.length - 3} more` : ''
								})`;
				const delta = formatRecipeTagDelta(command);
				return [`${uniqueIds.length === 1 ? 'Tag recipe' : 'Tag recipes'}: ${targetLabel}`, delta]
					.filter(Boolean)
					.join(' · ');
			}
			case 'recipe.complete': {
				const recipe = findRecipe(command.id, lookup);
				const servings = command.servings ?? recipe?.servings;
				const { deductNote, leftoverDetail } = formatMealCompletionNotes(command, servings);
				const recipeTitle = cleanInline(recipe?.title ?? command.id);
				const servingsLabel =
					servings !== undefined
						? `${servings} serving${servings === 1 ? '' : 's'}`
						: 'Unscheduled';
				return `Mark cooked: ${recipeTitle} · ${servingsLabel} · ${deductNote} · ${leftoverDetail}`;
			}
			case 'pantry.upsert': {
				const item = command.item;
				const exists = hasExistingRecord(
					item.id,
					lookup.initialPantry,
					lookup.proposedPantry,
					lookup.deletedPantry
				);
				const verb = exists ? 'Update pantry item' : 'Add pantry item';
				const parts = [
					`${verb}: ${cleanInline(item.name)}`,
					cleanInline(`${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`),
					cleanInline(item.category),
					item.expires ? `expires ${cleanInline(item.expires)}` : ''
				].filter(Boolean);
				return parts.join(' · ');
			}
			case 'pantry.delete': {
				const item = findPantryItem(command.id, lookup);
				if (!item) return `Remove pantry item: ${cleanInline(command.id)}`;
				return `Remove pantry item: ${cleanInline(item.name)} · ${cleanInline(`${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`)}`;
			}
			case 'meal.upsert': {
				const exists = hasExistingRecord(
					command.meal.id,
					lookup.initialMeals,
					lookup.proposedMeals,
					lookup.deletedMeals
				);
				const existing = exists ? findMeal(command.meal.id, lookup) : undefined;
				if (!command.meal.recipeId) {
					const verb = exists ? 'Update note' : 'Schedule note';
					const noteLabel = cleanInline(command.meal.note ?? command.meal.id);
					const servingsSuffix =
						command.meal.servings !== undefined
							? ` · ${command.meal.servings} serving${command.meal.servings === 1 ? '' : 's'}`
							: '';
					return `${verb}: ${noteLabel} · ${command.meal.slot} · ${command.meal.date}${servingsSuffix}`;
				}
				const verb = exists ? 'Update meal' : 'Schedule meal';
				const recipeTitle = cleanInline(
					findRecipe(command.meal.recipeId, lookup)?.title ?? command.meal.recipeId
				);
				const leftovers = existing?.completedAt
					? clampLeftovers(
							command.meal.leftoverServings ?? existing.leftoverServings,
							command.meal.servings
						)
					: undefined;
				const leftoverSuffix =
					leftovers !== undefined
						? ` · ${leftovers} leftover serving${leftovers === 1 ? '' : 's'}`
						: '';
				const noteSuffix = command.meal.note ? ` · Note: ${cleanInline(command.meal.note)}` : '';
				const servingsSuffix =
					command.meal.servings !== undefined
						? ` · ${command.meal.servings} serving${command.meal.servings === 1 ? '' : 's'}`
						: '';
				return `${verb}: ${recipeTitle} · ${command.meal.slot} · ${command.meal.date}${servingsSuffix}${leftoverSuffix}${noteSuffix}`;
			}
			case 'meal.delete': {
				const meal = findMeal(command.id, lookup);
				if (!meal) return `Remove meal: ${cleanInline(command.id)}`;
				if (!meal.recipeId) {
					const noteLabel = cleanInline(meal.note ?? meal.id);
					return `Remove note: ${noteLabel} · ${meal.slot} · ${meal.date}`;
				}
				const recipeTitle = cleanInline(findRecipe(meal.recipeId, lookup)?.title ?? meal.recipeId);
				const servingsSuffix =
					meal.servings !== undefined
						? ` · ${meal.servings} serving${meal.servings === 1 ? '' : 's'}`
						: '';
				return `Remove meal: ${recipeTitle} · ${meal.slot} · ${meal.date}${servingsSuffix}`;
			}
			case 'meal.complete': {
				const meal = findMeal(command.id, lookup);
				const { deductNote, leftoverDetail } = formatMealCompletionNotes(command, meal?.servings);
				if (!meal) {
					return `Complete meal: ${cleanInline(command.id)} · ${deductNote} · ${leftoverDetail}`;
				}
				const recipeTitle = cleanInline(
					(meal.recipeId ? findRecipe(meal.recipeId, lookup)?.title : undefined) ??
						meal.recipeId ??
						meal.note ??
						meal.id
				);
				const servingsSuffix =
					meal.servings !== undefined
						? ` · ${meal.servings} serving${meal.servings === 1 ? '' : 's'}`
						: '';
				return `Complete meal: ${recipeTitle} · ${meal.slot} · ${meal.date}${servingsSuffix} · ${deductNote} · ${leftoverDetail}`;
			}
			case 'shopping.upsert': {
				const item = command.item;
				const exists = hasExistingRecord(
					item.id,
					lookup.initialShopping,
					lookup.proposedShopping,
					lookup.deletedShopping
				);
				const verb = exists ? 'Update shopping item' : 'Add shopping item';
				return [
					`${verb}: ${cleanInline(item.name)}`,
					cleanInline(`${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`),
					item.checked ? 'purchased' : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'shopping.delete': {
				const item = findShoppingItem(command.id, lookup);
				if (!item) return `Remove shopping item: ${cleanInline(command.id)}`;
				return `Remove shopping item: ${cleanInline(item.name)} · ${cleanInline(`${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`)}`;
			}
			case 'shopping.generate': {
				if (command.recipeId) {
					const recipe = findRecipe(command.recipeId, lookup);
					const recipeTitle = cleanInline(recipe?.title ?? command.recipeId);
					const servings = command.servings ?? recipe?.servings;
					return [
						`Update shopping list: ${recipeTitle}`,
						servings !== undefined ? `${servings} serving${servings === 1 ? '' : 's'}` : '',
						'refresh from recipe and pantry'
					]
						.filter(Boolean)
						.join(' · ');
				}
				const rangeLabel =
					command.startDate && command.endDate
						? command.startDate === command.endDate
							? `Meals on ${command.startDate}`
							: `${command.startDate} to ${command.endDate}`
						: command.weekStart
							? `Week of ${command.weekStart}`
							: 'Current week';
				return `Update shopping list: ${rangeLabel} · refresh from meal plan and pantry`;
			}
			case 'preferences.update':
				return `Update preferences: ${formatPreferencesSummary(command.preferences, lookup)}`;
			case 'recipe.open': {
				const recipeTitle = cleanInline(findRecipe(command.id, lookup)?.title ?? command.id);
				if (command.mode === 'cook') {
					return `Cook recipe: ${recipeTitle} · ${description.summary}`;
				}
				return `Open recipe: ${recipeTitle} · ${command.mode ?? 'detail'} view`;
			}
			case 'recipe.duplicate': {
				const recipe = findRecipe(command.id, lookup);
				const recipeTitle = cleanInline(recipe?.title ?? command.id);
				const servings = command.servings ?? recipe?.servings;
				const scalingWarning = recipe ? validateDuplicateRecipeScaling(recipe, servings) : '';
				return [
					`Duplicate recipe: ${recipeTitle}`,
					'open a copy in the recipe editor',
					servings !== undefined ? `${servings} serving${servings === 1 ? '' : 's'}` : '',
					scalingWarning ? `Note: ${scalingWarning}` : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'recipe.share': {
				const recipe = findRecipe(command.id, lookup);
				const recipeTitle = cleanInline(recipe?.title ?? command.id);
				const servings = command.servings ?? recipe?.servings;
				return [
					`Share recipe: ${recipeTitle}`,
					'plain-text recipe',
					servings !== undefined ? `${servings} serving${servings === 1 ? '' : 's'}` : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'navigate':
				return `${description.label}: Navigate to ${description.title}`;
			case 'ui':
				return `${description.label}: ${description.summary}`;
		}
	})();
	return truncateInline(raw ?? '', MAX_COMMAND_DETAIL_LENGTH);
}

function describe(
	command: ButlerCommand,
	lookup: LookupState
): Omit<ButlerAction, 'id' | 'details' | 'commands' | 'destructive'> {
	switch (command.type) {
		case 'recipe.upsert': {
			const recipe = command.recipe;
			const exists = hasExistingRecord(
				recipe.id,
				lookup.initialRecipes,
				lookup.proposedRecipes,
				lookup.deletedRecipes
			);
			return {
				label: exists ? 'Save recipe' : 'Add recipe',
				title: recipe.title,
				summary: `${formatCompactRecipeTime(recipe)} · ${recipe.servings} servings`
			};
		}
		case 'recipe.delete': {
			const title = findRecipe(command.id, lookup)?.title ?? 'Recipe';
			return {
				label: 'Remove recipe',
				title,
				summary: 'Remove this recipe and its scheduled meals.'
			};
		}
		case 'recipe.tag': {
			const uniqueIds = [...new Set(command.ids)];
			const firstTitle = findRecipe(uniqueIds[0] ?? '', lookup)?.title ?? 'Recipe';
			const secondTitle =
				uniqueIds.length === 2 ? findRecipe(uniqueIds[1]!, lookup)?.title : undefined;
			const title =
				uniqueIds.length === 1
					? firstTitle
					: uniqueIds.length === 2 && secondTitle
						? `${firstTitle} and ${secondTitle}`
						: `${uniqueIds.length} recipes`;
			return {
				label: uniqueIds.length === 1 ? 'Tag recipe' : 'Tag recipes',
				title,
				summary: formatRecipeTagDelta(command) || 'Update recipe tags.'
			};
		}
		case 'recipe.complete': {
			const recipe = findRecipe(command.id, lookup);
			const servings = command.servings ?? recipe?.servings;
			const { deductNote, leftoverSummary } = formatMealCompletionNotes(command, servings);
			return {
				label: 'Mark cooked',
				title: recipe?.title ?? 'Recipe',
				summary: `${servings ? `${servings} ${servings === 1 ? 'serving' : 'servings'}` : 'Unscheduled'} · ${deductNote} · ${leftoverSummary}`
			};
		}
		case 'pantry.upsert': {
			const item = command.item;
			const exists = hasExistingRecord(
				item.id,
				lookup.initialPantry,
				lookup.proposedPantry,
				lookup.deletedPantry
			);
			return {
				label: exists ? 'Update item' : 'Add item',
				title: item.name,
				summary: `Pantry · ${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}${item.expires ? ` · expires ${item.expires}` : ''}`
			};
		}
		case 'pantry.delete': {
			const name = findPantryItem(command.id, lookup)?.name ?? 'Pantry item';
			return { label: 'Remove item', title: name, summary: 'Remove from pantry.' };
		}
		case 'meal.upsert': {
			const exists = hasExistingRecord(
				command.meal.id,
				lookup.initialMeals,
				lookup.proposedMeals,
				lookup.deletedMeals
			);
			if (!command.meal.recipeId) {
				return {
					label: exists ? 'Update note' : 'Schedule note',
					title: command.meal.note ?? 'Meal note',
					summary: `${command.meal.slot} · ${command.meal.date}${
						command.meal.servings !== undefined ? ` · ${command.meal.servings} servings` : ''
					}`
				};
			}
			const recipe = findRecipe(command.meal.recipeId, lookup);
			const existing = exists ? findMeal(command.meal.id, lookup) : undefined;
			const leftovers = existing?.completedAt
				? clampLeftovers(
						command.meal.leftoverServings ?? existing.leftoverServings,
						command.meal.servings
					)
				: undefined;
			return {
				label: exists ? 'Update meal' : 'Schedule meal',
				title: recipe?.title ?? 'Meal',
				summary: `${command.meal.slot} · ${command.meal.date}${
					command.meal.servings !== undefined ? ` · ${command.meal.servings} servings` : ''
				}${leftovers !== undefined ? ` · ${formatLeftovers(leftovers)}` : ''}${
					command.meal.note ? ` · ${truncateInline(command.meal.note, 48)}` : ''
				}`
			};
		}
		case 'meal.delete': {
			const meal = findMeal(command.id, lookup);
			const title =
				(meal?.recipeId ? findRecipe(meal.recipeId, lookup)?.title : undefined) ??
				meal?.note ??
				'Meal';
			return {
				label: meal && !meal.recipeId ? 'Remove note' : 'Remove meal',
				title,
				summary: meal ? `${meal.slot} · ${meal.date}` : 'Remove from meal plan.'
			};
		}
		case 'meal.reopen': {
			const meal = findMeal(command.id, lookup);
			const title =
				(meal?.recipeId ? findRecipe(meal.recipeId, lookup)?.title : undefined) ??
				meal?.note ??
				'Meal';
			return {
				label: 'Reopen meal',
				title,
				summary: meal
					? `${meal.slot} · ${meal.date} · Pantry stock unchanged`
					: 'Return to meal plan.'
			};
		}
		case 'meal.complete': {
			const meal = findMeal(command.id, lookup);
			const title =
				(meal?.recipeId ? findRecipe(meal.recipeId, lookup)?.title : undefined) ??
				meal?.note ??
				'Meal';
			const { deductNote, leftoverSummary } = formatMealCompletionNotes(command, meal?.servings);
			return {
				label: 'Complete meal',
				title,
				summary: `${meal ? `${meal.slot} · ${meal.date}` : 'Mark this meal complete'} · ${deductNote} · ${leftoverSummary}`
			};
		}
		case 'shopping.upsert': {
			const item = command.item;
			const exists = hasExistingRecord(
				item.id,
				lookup.initialShopping,
				lookup.proposedShopping,
				lookup.deletedShopping
			);
			return {
				label: exists ? 'Update item' : 'Add item',
				title: item.name,
				summary: `Shopping list · ${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`
			};
		}
		case 'shopping.delete': {
			const name = findShoppingItem(command.id, lookup)?.name ?? 'Shopping item';
			return { label: 'Remove item', title: name, summary: 'Remove from shopping list.' };
		}
		case 'shopping.generate': {
			if (command.recipeId) {
				const recipe = findRecipe(command.recipeId, lookup);
				const recipeTitle = recipe?.title ?? command.recipeId;
				const servings = command.servings ?? recipe?.servings;
				return {
					label: 'Update shopping list',
					title: 'Shopping list',
					summary: [
						recipeTitle,
						servings !== undefined ? `${servings} ${servings === 1 ? 'serving' : 'servings'}` : ''
					]
						.filter(Boolean)
						.join(' · ')
				};
			}
			return {
				label: 'Update shopping list',
				title: 'Shopping list',
				summary:
					command.startDate && command.endDate
						? command.startDate === command.endDate
							? `Meals on ${command.startDate}`
							: `${command.startDate} to ${command.endDate}`
						: command.weekStart
							? `Week of ${command.weekStart}`
							: 'Refresh from your meal plan and pantry.'
			};
		}
		case 'preferences.update':
			return {
				label: 'Update preferences',
				title: 'Kitchen preferences',
				summary: `${Object.keys(command.preferences).length} preference${Object.keys(command.preferences).length === 1 ? '' : 's'} changed`
			};
		case 'recipe.open': {
			const title = findRecipe(command.id, lookup)?.title ?? 'Recipe';
			if (command.mode === 'cook') {
				const meal = findUncompletedMealForRecipe(command.id, lookup);
				return {
					label: 'Cook recipe',
					title,
					summary: meal
						? `Complete ${meal.slot.toLowerCase()} (${meal.date})`
						: 'Open cook completion'
				};
			}
			return {
				label: 'Open recipe',
				title,
				summary: `${command.mode ?? 'detail'} view`
			};
		}
		case 'recipe.duplicate': {
			const recipe = findRecipe(command.id, lookup);
			const servings = command.servings ?? recipe?.servings;
			return {
				label: 'Duplicate recipe',
				title: recipe?.title ?? 'Recipe',
				summary:
					servings !== undefined
						? `Open a copy in the editor · ${servings} ${servings === 1 ? 'serving' : 'servings'}`
						: 'Open a copy in the recipe editor.'
			};
		}
		case 'recipe.share': {
			const recipe = findRecipe(command.id, lookup);
			const servings = command.servings ?? recipe?.servings;
			return {
				label: 'Share recipe',
				title: recipe?.title ?? 'Recipe',
				summary:
					servings !== undefined
						? `Plain-text recipe · ${servings} ${servings === 1 ? 'serving' : 'servings'}`
						: 'Share, copy, or download plain text.'
			};
		}
		case 'navigate': {
			const title = (
				{
					discover: 'Discover',
					pantry: 'Pantry',
					planner: 'Meal planner',
					shopping: 'Shopping list',
					saved: 'Recipe collection'
				} satisfies Record<Extract<ButlerCommand, { type: 'navigate' }>['page'], string>
			)[command.page];
			return { label: `Open ${title.toLowerCase()}`, title, summary: 'Navigate to this section.' };
		}
		case 'ui': {
			switch (command.action) {
				case 'recipe-new':
					return {
						label: 'Open new recipe',
						title: 'New recipe',
						summary: 'Open a blank recipe form.'
					};
				case 'sign-out':
					return {
						label: 'Sign out',
						title: 'Sign out',
						summary: 'Confirm before ending your session.'
					};
				case 'delete-account':
					return {
						label: 'Delete account',
						title: 'Delete account',
						summary: 'Confirm with your password before deleting your account.'
					};
				case 'leave-household':
					return {
						label: 'Leave household',
						title: 'Leave household',
						summary: 'Confirm before leaving this shared kitchen.'
					};
				case 'export-kitchen':
					return {
						label: 'Export kitchen data',
						title: 'Export kitchen data',
						summary: 'Confirm before downloading your kitchen backup.'
					};
				case 'export-shopping':
					return {
						label: 'Export shopping list',
						title: 'Export shopping list',
						summary: 'Confirm before downloading your shopping list.'
					};
				case 'export-pending':
					return {
						label: 'Export pending changes',
						title: 'Export pending changes',
						summary: 'Confirm before downloading unsynced local edits.'
					};
				case 'share-plan':
					return {
						label: 'Share meal plan',
						title: 'Share meal plan',
						summary: 'Share, copy, or download your weekly meal plan.'
					};
				case 'export-calendar':
					return {
						label: 'Export calendar',
						title: 'Export calendar',
						summary: 'Download your weekly meal plan as an iCalendar (.ics) file.'
					};
				default: {
					const title = command.action
						.split('-')
						.map((part) => (part === 'ai' ? 'AI' : part.charAt(0).toUpperCase() + part.slice(1)))
						.join(' ');
					return { label: `Open ${title}`, title, summary: 'Open this kitchen action.' };
				}
			}
		}
	}
}

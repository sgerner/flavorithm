import { z } from 'zod';
import { formatRecipeQuantity } from '#lib/domain.ts';
import {
	ButlerCommandSchema,
	resolvePantryUpsertTargetId,
	upsertPantryItem,
	type ButlerCommand
} from './butler.ts';
import {
	consumePantry,
	convertCompatibleQuantity,
	normalizeName,
	parseMealPlanScope,
	promoteSampleIngredient,
	scopeCoversDate
} from './kitchen-workflows.ts';
import { validateDuplicateRecipeScaling } from './recipe-collection.ts';
import type { AppState, Ingredient } from './types.ts';

export type ButlerAction = {
	id: string;
	label: string;
	title: string;
	summary: string;
	commands: ButlerCommand[];
	destructive: boolean;
};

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
				mealCommands.push({ index, recipeId: command.meal.recipeId });
				break;
			case 'meal.delete':
			case 'meal.complete':
				share(index, `meal:${command.id}`);
				break;
			case 'shopping.upsert':
				share(index, `shopping:${command.item.id}`);
				break;
			case 'shopping.delete':
				share(index, `shopping:${command.id}`);
				break;
			case 'shopping.generate':
				if (planIndex === undefined) planIndex = index;
				else join(index, planIndex);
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
				isKitchenMutation(command) &&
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
						command.type === 'meal.complete') &&
					(command.type === 'meal.upsert' ? command.meal.id : command.id) === meal.id
			);
		for (const { index } of touching) {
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
			const upsertedRecipe = findRecipe(recipeId, kitchen, commands);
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
					const existing = findMeal(candidate.id, kitchen, commands);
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
				if (dateInMealPlanScope(meal.date, mealPlanScope)) scopeRecipeIds.add(meal.recipeId);
			}
			commands.forEach((candidate, candidateIndex) => {
				if (candidate.type === 'meal.upsert') {
					const existing = kitchen.meals.find((meal) => meal.id === candidate.meal.id);
					if (
						dateInMealPlanScope(candidate.meal.date, mealPlanScope) ||
						dateInMealPlanScope(existing?.date, mealPlanScope)
					) {
						scopeRecipeIds.add(candidate.meal.recipeId);
						if (existing) scopeRecipeIds.add(existing.recipeId);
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
						if (existing) scopeRecipeIds.add(existing.recipeId);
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
			if (existingMeal) {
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

function isCompletionCommand(
	command: ButlerCommand
): command is Extract<ButlerCommand, { type: 'recipe.complete' | 'meal.complete' }> {
	return command.type === 'recipe.complete' || command.type === 'meal.complete';
}

function isPantryWrite(
	command: ButlerCommand
): command is Extract<ButlerCommand, { type: 'pantry.upsert' | 'pantry.delete' }> {
	return command.type === 'pantry.upsert' || command.type === 'pantry.delete';
}

function reducesIngredientStock(before: Ingredient | undefined, after: Ingredient): boolean {
	if (!before || !(before.quantity > 0)) return false;
	if (normalizeName(after.name) !== normalizeName(before.name)) return true;
	const nextInBeforeUnit = convertCompatibleQuantity(after.quantity, after.unit, before.unit);
	if (nextInBeforeUnit === undefined) return true;
	return nextInBeforeUnit + 1e-9 < before.quantity;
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
			const nextMeal = previous?.completedAt
				? { ...entry.meal, completedAt: previous.completedAt }
				: { ...entry.meal, completedAt: undefined };
			meals = previous
				? meals.map((item) => (item.id === nextMeal.id ? nextMeal : item))
				: [...meals, nextMeal];
			break;
		}
		case 'meal.delete':
			meals = meals.filter((item) => item.id !== entry.id);
			break;
		case 'meal.complete': {
			const targetMeal = meals.find((item) => item.id === entry.id);
			if (targetMeal && !targetMeal.completedAt) {
				meals = meals.map((item) =>
					item.id === entry.id ? { ...item, completedAt: now.toISOString() } : item
				);
				if (entry.deductPantry) {
					const mealRecipe = recipes.find((item) => item.id === targetMeal.recipeId);
					if (mealRecipe) {
						pantry = consumePantry(pantry, mealRecipe, targetMeal.servings, now);
					}
				}
			}
			break;
		}
		case 'recipe.complete': {
			if (entry.deductPantry) {
				const entryRecipe = recipes.find((item) => item.id === entry.id);
				if (entryRecipe) {
					pantry = consumePantry(
						pantry,
						entryRecipe,
						resolvedRecipeCompleteServings(entry.servings, entryRecipe.servings),
						now
					);
				}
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
	let targetRecipe: AppState['recipes'][number] | undefined;
	let servings: number;
	if (completion.type === 'recipe.complete') {
		targetRecipe = baseline.recipes.find((item) => item.id === completion.id);
		if (!targetRecipe) return [];
		servings = resolvedRecipeCompleteServings(completion.servings, targetRecipe.servings);
	} else {
		const targetMeal = baseline.meals.find((item) => item.id === completion.id);
		if (!targetMeal || targetMeal.completedAt) return [];
		targetRecipe = baseline.recipes.find((item) => item.id === targetMeal.recipeId);
		if (!targetRecipe) return [];
		servings = targetMeal.servings;
	}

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
		} else if (entry.type === 'meal.complete' && entry.deductPantry && find(i) === completionRoot) {
			const mealTarget = stepState.meals.find((item) => item.id === entry.id);
			const mealRecipe =
				mealTarget && !mealTarget.completedAt
					? stepState.recipes.find((item) => item.id === mealTarget.recipeId)
					: undefined;
			if (mealTarget && mealRecipe) {
				for (const id of deductedPantryAmounts(
					stepState.pantry,
					mealRecipe,
					mealTarget.servings,
					now
				).keys()) {
					lockedAfterDeduction.add(id);
				}
			}
		} else if (
			entry.type === 'recipe.complete' &&
			entry.deductPantry &&
			find(i) === completionRoot
		) {
			const entryRecipe = stepState.recipes.find((item) => item.id === entry.id);
			if (entryRecipe) {
				for (const id of deductedPantryAmounts(
					stepState.pantry,
					entryRecipe,
					resolvedRecipeCompleteServings(entry.servings, entryRecipe.servings),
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
	const destructive = commands.some((command) => command.type.endsWith('.delete'));
	if (commands.length === 1) {
		const command = commands[0];
		const details = describe(command, kitchen, commands);
		return {
			id: `butler-action-${firstIndex}`,
			label: details.label,
			title: details.title,
			summary: details.summary,
			commands,
			destructive
		};
	}
	const plan =
		commands.some((command) => command.type === 'shopping.generate') ||
		(commands.some((command) => command.type === 'meal.upsert') &&
			commands.some((command) => command.type === 'recipe.upsert'));
	const descriptions = commands.map((command) => describe(command, kitchen, commands));
	const subjects = [...new Set(descriptions.map(({ title }) => title).filter(Boolean))];
	const context = [...new Set(descriptions.map(({ summary }) => summary).filter(Boolean))].slice(
		0,
		3
	);
	return {
		id: `butler-action-${firstIndex}`,
		label: plan ? 'Apply plan' : `Apply ${commands.length} changes`,
		title: subjects.slice(0, 2).join(' and ') || 'Kitchen updates',
		summary: `${commands.length} related changes: ${context.join('; ')}${destructive ? '; includes a removal' : ''}.`,
		commands,
		destructive
	};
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

function findRecipe(id: string | undefined, kitchen: AppState, batch: unknown[] = []) {
	if (!id) return undefined;
	for (let i = batch.length - 1; i >= 0; i--) {
		const entry = batch[i] as Record<string, unknown> | undefined;
		const recipe =
			entry?.type === 'recipe.upsert' ? (entry.recipe as AppState['recipes'][number]) : undefined;
		if (recipe?.id === id) return recipe;
	}
	return kitchen.recipes.find((item) => item.id === id);
}

function findMeal(id: string | undefined, kitchen: AppState, batch: unknown[] = []) {
	if (!id) return undefined;
	for (let i = batch.length - 1; i >= 0; i--) {
		const entry = batch[i] as Record<string, unknown> | undefined;
		const meal =
			entry?.type === 'meal.upsert' ? (entry.meal as AppState['meals'][number]) : undefined;
		if (meal?.id === id) return meal;
	}
	return kitchen.meals.find((item) => item.id === id);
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
	function format(value: unknown, depth = 0): string {
		if (Array.isArray(value))
			return value.map((item, i) => `${i + 1}. ${format(item, depth)}`).join('\n');
		if (value && typeof value === 'object')
			return Object.entries(value)
				.filter(([key]) => key !== 'type' && key !== 'id' && key !== 'image')
				.map(([key, item]) => {
					if (key === 'recipeId')
						return `Recipe: ${findRecipe(String(item), kitchen, batch)?.title ?? String(item)}`;
					if (key === 'quantity' && typeof item === 'number')
						return `${words(key)}: ${formatRecipeQuantity(item)}`;
					return `${words(key)}: ${typeof item === 'object' ? '\n' : ''}${format(item, depth + 1)}`;
				})
				.join('\n');
		return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '');
	}

	const record = command as Record<string, unknown> | undefined;
	const type = record?.type;
	if (type === 'recipe.complete') {
		const recipeId = typeof record?.id === 'string' ? record.id : undefined;
		const recipe = findRecipe(recipeId, kitchen, batch);
		const title = recipe?.title ?? 'Recipe';
		const servings = typeof record?.servings === 'number' ? record.servings : recipe?.servings;
		const deductPantry = record?.deductPantry === true;
		const leftovers =
			clampLeftovers(
				typeof record?.leftoverServings === 'number' ? record.leftoverServings : 0,
				servings
			) ?? 0;
		return [
			title,
			servings !== undefined ? `Servings: ${servings}` : '',
			`Pantry deduction: ${deductPantry ? 'Deducts pantry stock' : 'Pantry stock unchanged'}`,
			`Leftover servings: ${leftovers}`
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'meal.complete') {
		const mealId = typeof record?.id === 'string' ? record.id : undefined;
		const meal = findMeal(mealId, kitchen, batch);
		const title = findRecipe(meal?.recipeId, kitchen, batch)?.title ?? 'Meal';
		const deductPantry = record?.deductPantry === true;
		const leftovers =
			clampLeftovers(
				typeof record?.leftoverServings === 'number' ? record.leftoverServings : 0,
				meal?.servings
			) ?? 0;
		return [
			title,
			meal ? `Meal: ${meal.slot} · ${meal.date} · ${meal.servings} servings` : '',
			`Pantry deduction: ${deductPantry ? 'Deducts pantry stock' : 'Pantry stock unchanged'}`,
			`Leftover servings: ${leftovers}`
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
		const title = findRecipe(recipeId, kitchen, batch)?.title ?? 'Meal';
		const servings = typeof mealData.servings === 'number' ? mealData.servings : undefined;
		const requestedLeftovers =
			typeof mealData.leftoverServings === 'number' ? mealData.leftoverServings : undefined;
		const leftovers = existing?.completedAt
			? clampLeftovers(requestedLeftovers ?? existing.leftoverServings, servings)
			: undefined;
		return [
			title,
			`Meal: ${String(mealData.slot ?? '')} · ${String(mealData.date ?? '')}${servings !== undefined ? ` · ${servings} servings` : ''}`,
			leftovers !== undefined ? `Leftover servings: ${leftovers}` : ''
		]
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'meal.delete') {
		const mealId = typeof record?.id === 'string' ? record.id : undefined;
		const meal = findMeal(mealId, kitchen, batch);
		const title = findRecipe(meal?.recipeId, kitchen, batch)?.title ?? 'Meal';
		return [title, meal ? `Meal: ${meal.slot} · ${meal.date}` : 'Remove from meal plan']
			.filter(Boolean)
			.join('\n');
	}
	if (type === 'recipe.duplicate') {
		const recipeId = typeof record?.id === 'string' ? record.id : undefined;
		const recipe = findRecipe(recipeId, kitchen, batch);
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
		const recipe = findRecipe(recipeId, kitchen, batch);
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
	if (type === 'shopping.generate') {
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
	const mealTarget = findMeal(target, kitchen, batch);
	const name =
		findRecipe(target, kitchen, batch)?.title ??
		(mealTarget ? findRecipe(mealTarget.recipeId, kitchen, batch)?.title : undefined) ??
		kitchen.pantry.find((item) => item.id === target)?.name ??
		kitchen.shopping.find((item) => item.id === target)?.name;
	return [name, format(command)].filter(Boolean).join('\n') || 'Kitchen update';
}

function describe(
	command: ButlerCommand,
	kitchen: AppState,
	batch: ButlerCommand[] = []
): Omit<ButlerAction, 'id' | 'commands' | 'destructive'> {
	switch (command.type) {
		case 'recipe.upsert': {
			const recipe = command.recipe;
			const exists = kitchen.recipes.some((item) => item.id === recipe.id);
			return {
				label: exists ? 'Save recipe' : 'Add recipe',
				title: recipe.title,
				summary: `${recipe.time} min · ${recipe.servings} servings`
			};
		}
		case 'recipe.delete': {
			const title = kitchen.recipes.find((item) => item.id === command.id)?.title ?? 'Recipe';
			return {
				label: 'Remove recipe',
				title,
				summary: 'Remove this recipe and its scheduled meals.'
			};
		}
		case 'recipe.complete': {
			const recipe = findRecipe(command.id, kitchen, batch);
			const servings = command.servings ?? recipe?.servings;
			const deduction = command.deductPantry ? 'Deducts pantry stock' : 'Pantry stock unchanged';
			const leftovers = clampLeftovers(command.leftoverServings ?? 0, servings) ?? 0;
			return {
				label: 'Mark cooked',
				title: recipe?.title ?? 'Recipe',
				summary: `${servings ? `${servings} ${servings === 1 ? 'serving' : 'servings'}` : 'Unscheduled'} · ${deduction} · ${formatLeftovers(leftovers)}`
			};
		}
		case 'pantry.upsert': {
			const item = command.item;
			const exists = kitchen.pantry.some((value) => value.id === item.id);
			return {
				label: exists ? 'Update item' : 'Add item',
				title: item.name,
				summary: `Pantry · ${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}${item.expires ? ` · expires ${item.expires}` : ''}`
			};
		}
		case 'pantry.delete': {
			const name = kitchen.pantry.find((item) => item.id === command.id)?.name ?? 'Pantry item';
			return { label: 'Remove item', title: name, summary: 'Remove from pantry.' };
		}
		case 'meal.upsert': {
			const existing = kitchen.meals.find((item) => item.id === command.meal.id);
			const recipe = findRecipe(command.meal.recipeId, kitchen, batch);
			const leftovers = existing?.completedAt
				? clampLeftovers(
						command.meal.leftoverServings ?? existing.leftoverServings,
						command.meal.servings
					)
				: undefined;
			return {
				label: existing ? 'Update meal' : 'Schedule meal',
				title: recipe?.title ?? 'Meal',
				summary: `${command.meal.slot} · ${command.meal.date} · ${command.meal.servings} servings${
					leftovers !== undefined ? ` · ${formatLeftovers(leftovers)}` : ''
				}`
			};
		}
		case 'meal.delete': {
			const meal = findMeal(command.id, kitchen, batch);
			const title = findRecipe(meal?.recipeId, kitchen, batch)?.title ?? 'Meal';
			return {
				label: 'Remove meal',
				title,
				summary: meal ? `${meal.slot} · ${meal.date}` : 'Remove from meal plan.'
			};
		}
		case 'meal.complete': {
			const meal = findMeal(command.id, kitchen, batch);
			const title = findRecipe(meal?.recipeId, kitchen, batch)?.title ?? 'Meal';
			const deduction = command.deductPantry ? 'Deducts pantry stock' : 'Pantry stock unchanged';
			const leftovers = clampLeftovers(command.leftoverServings ?? 0, meal?.servings) ?? 0;
			return {
				label: 'Complete meal',
				title,
				summary: `${meal ? `${meal.slot} · ${meal.date}` : 'Mark this meal complete'} · ${deduction} · ${formatLeftovers(leftovers)}`
			};
		}
		case 'shopping.upsert': {
			const item = command.item;
			return {
				label: kitchen.shopping.some((value) => value.id === item.id) ? 'Update item' : 'Add item',
				title: item.name,
				summary: `Shopping list · ${formatRecipeQuantity(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`
			};
		}
		case 'shopping.delete': {
			const name = kitchen.shopping.find((item) => item.id === command.id)?.name ?? 'Shopping item';
			return { label: 'Remove item', title: name, summary: 'Remove from shopping list.' };
		}
		case 'shopping.generate':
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
		case 'preferences.update':
			return {
				label: 'Update preferences',
				title: 'Kitchen preferences',
				summary: `${Object.keys(command.preferences).length} preference${Object.keys(command.preferences).length === 1 ? '' : 's'} changed`
			};
		case 'recipe.open': {
			const title = findRecipe(command.id, kitchen, batch)?.title ?? 'Recipe';
			if (command.mode === 'cook') {
				const meal = kitchen.meals.find(
					(item) => item.recipeId === command.id && !item.completedAt
				);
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
			const recipe = findRecipe(command.id, kitchen, batch);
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
			const recipe = findRecipe(command.id, kitchen, batch);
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
			if (command.action === 'recipe-new') {
				return {
					label: 'Open new recipe',
					title: 'New recipe',
					summary: 'Open a blank recipe form.'
				};
			}
			const title = command.action
				.split('-')
				.map((part) => (part === 'ai' ? 'AI' : part.charAt(0).toUpperCase() + part.slice(1)))
				.join(' ');
			return { label: `Open ${title}`, title, summary: 'Open this kitchen action.' };
		}
	}
}

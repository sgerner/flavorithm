import { z } from 'zod';
import { formatRecipeQuantity } from '#lib/domain.ts';
import { ButlerCommandSchema, type ButlerCommand } from './butler.ts';
import { validateDuplicateRecipeScaling } from './recipe-collection.ts';
import type { AppState } from './types.ts';

export type ButlerAction = {
	id: string;
	label: string;
	title: string;
	summary: string;
	commands: ButlerCommand[];
	destructive: boolean;
};

/** Turn validated Butler commands into stable, readable action cards. */
export function buildButlerActions(input: unknown[], kitchen: AppState): ButlerAction[] {
	const commands = z.array(ButlerCommandSchema).max(50).parse(input);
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
			case 'pantry.upsert':
				share(index, `pantry:${command.item.id}`);
				break;
			case 'pantry.delete':
				share(index, `pantry:${command.id}`);
				break;
			case 'meal.upsert':
				share(index, `meal:${command.meal.id}`);
				mealCommands.push({ index, recipeId: command.meal.recipeId });
				break;
			case 'meal.delete':
			case 'meal.complete':
				share(index, `meal:${command.id}`);
				if (command.type === 'meal.complete' && command.deductPantry) {
					commands.forEach((candidate, candidateIndex) => {
						if (candidate.type === 'pantry.upsert' || candidate.type === 'pantry.delete')
							join(index, candidateIndex);
					});
				}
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

	// A plan refresh is the result of the whole proposed kitchen plan.
	if (planIndex !== undefined)
		commands.forEach((command, index) => {
			if (index !== planIndex && isKitchenMutation(command)) join(index, planIndex!);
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
				summary: command.weekStart
					? `Week of ${command.weekStart}`
					: 'Refresh from your meal plan and pantry.'
			};
		case 'preferences.update':
			return {
				label: 'Update preferences',
				title: 'Kitchen preferences',
				summary: `${Object.keys(command.preferences).length} preference${Object.keys(command.preferences).length === 1 ? '' : 's'} changed`
			};
		case 'recipe.open':
			return {
				label: 'Open recipe',
				title: findRecipe(command.id, kitchen, batch)?.title ?? 'Recipe',
				summary: `${command.mode ?? 'detail'} view`
			};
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

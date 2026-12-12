import type { ReasoningSettings } from './ai-connections.ts';

export type Ingredient = {
	id: string;
	name: string;
	quantity: number;
	unit: string;
	category: string;
	expires?: string;
	sample?: boolean;
	restockQuantity?: number;
};
export type RecipeIngredient = {
	name: string;
	quantity: number;
	unit: string;
	note?: string;
	section?: string;
};
export type Recipe = {
	id: string;
	title: string;
	description: string;
	image: string;
	time: number;
	prepTime?: number;
	cookTime?: number;
	servings: number;
	difficulty: string;
	cuisine: string;
	tags: string[];
	ingredients: RecipeIngredient[];
	steps: string[];
	stepSections?: string[];
	nutrition: {
		calories: number;
		fat: number;
		saturatedFat: number;
		sodium: number;
		carbs: number;
		fiber: number;
		sugar: number;
		protein: number;
	};
	source?: string;
	sourceName?: string;
	provenance?: 'web-import' | 'ai-generated' | 'manual';
	importNotes?: string[];
	nutritionStale?: boolean;
	rating?: number;
	saved?: boolean;
	sampleSaved?: boolean;
	hidden?: boolean;
};
export type PantryDeduction = {
	pantryId: string;
	name: string;
	quantity: number;
	unit: string;
	category?: string;
	expires?: string;
};
export type Meal = {
	id: string;
	date: string;
	slot: string;
	recipeId?: string;
	servings?: number;
	note?: string;
	completedAt?: string;
	leftoverServings?: number;
	pantryDeductions?: PantryDeduction[];
	retiredShopping?: ShoppingItem[];
	sample?: boolean;
};
export type ShoppingItem = {
	id: string;
	name: string;
	quantity: number;
	unit: string;
	checked: boolean;
	note?: string;
	category?: string;
	sourceKey?: string;
	requirementKey?: string;
	requirementQuantity?: number;
	customized?: boolean;
	sample?: boolean;
	restockQuantity?: number;
	restockUnit?: string;
	restockSample?: boolean;
};
export type Preferences = {
	diet: string;
	allergies: string;
	maxTime: number;
	complexity: string;
	cuisines?: string[];
	pinnedTags?: string[];
	onboardingStatus?: 'completed' | 'skipped';
	theme: string;
	dark: boolean;
	provider: string;
	model: string;
	reasoning?: ReasoningSettings;
	ratings?: Record<string, number>;
	chatgptAccountId?: string;
	usePersonalAI?: boolean;
};
export type MenuEntry = {
	dayOffset: number;
	slot: string;
	recipeId?: string;
	servings?: number;
	note?: string;
};
export type MealMenu = {
	id: string;
	name: string;
	days: number;
	items: MenuEntry[];
};
export type AppState = {
	pantry: Ingredient[];
	recipes: Recipe[];
	meals: Meal[];
	shopping: ShoppingItem[];
	dismissedShopping?: Record<string, Record<string, boolean>>;
	menus?: MealMenu[];
	preferences: Preferences;
};
export type User = {
	id: string;
	name: string;
	email: string;
	householdId: string;
	householdName?: string;
	emailVerified?: boolean;
};

import type { Ingredient, Preferences, Recipe } from './types';
import {
	convertCompatibleQuantity,
	expiryStatus,
	normalizeIngredientName
} from './kitchen-workflows.ts';
import { normalizeDiet } from './preferences.ts';

const DIET_CONFLICT_PENALTY = 20;
const ALLERGEN_CONFLICT_BASE_PENALTY = 30;
const ALLERGEN_CONFLICT_STEP_PENALTY = 5;

function normalized(value: string): string {
	return value.toLowerCase().trim().replace(/\s+/g, ' ');
}

function difficultyKey(value: string): string {
	const cleaned = normalized(value);
	if (/easy|simple|beginner|low/.test(cleaned)) return 'easy';
	if (/medium|moderate|intermediate/.test(cleaned)) return 'medium';
	if (/hard|challenging|advanced|high|adventurous|ambitious|complex/.test(cleaned)) return 'hard';
	return cleaned;
}

function cuisineGroup(value: string): string {
	const base = normalized(value)
		.replace(/(?:[-\s]+(?:inspired|style|cuisine))+$/g, '')
		.trim();
	if (base === 'south asian') return 'indian';
	return base;
}

function matchesCuisine(left: string, right: string): boolean {
	const a = cuisineGroup(left);
	const b = cuisineGroup(right);
	return Boolean(a && b && a === b);
}

function singularizeWord(word: string): string {
	if (word.length <= 3) return word;
	if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
	if (/(?:tomatoes|potatoes)$/.test(word)) return word.slice(0, -2);
	if (/(?:ss|us|is)$/.test(word)) return word;
	if (word.endsWith('s')) return word.slice(0, -1);
	return word;
}

type NormalizedPhrase = {
	text: string;
	words: string[];
	tokens: Set<string>;
};

function buildPhrase(raw: string): NormalizedPhrase {
	const text = normalizeIngredientName(raw);
	const words = text
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.map((word) => singularizeWord(normalizeIngredientName(word)));
	const tokens = new Set<string>();
	for (const rawWord of text.split(/[^a-z0-9]+/).filter(Boolean)) {
		tokens.add(rawWord);
		tokens.add(singularizeWord(rawWord));
		const normWord = normalizeIngredientName(rawWord);
		tokens.add(normWord);
		tokens.add(singularizeWord(normWord));
	}
	return { text, words, tokens };
}

function isPlantDairySubstitute(text: string): boolean {
	return (
		/\b(coconut|oat|almond|soy|soya|cashew|rice|hemp|pea|flax|macadamia)\s+(milk|cream|yogurt|yoghurt|butter)\b/.test(
			text
		) ||
		/\b(peanut|almond|cashew|sunflower|hazelnut|pistachio|apple|pumpkin|cocoa|shea)\s+butter\b/.test(
			text
		) ||
		/\bbutter\s+(bean|beans|lettuce)\b/.test(text) ||
		/\bcream\s+of\s+(tartar|coconut)\b/.test(text)
	);
}

function isGlutenFreeGrainVariant(text: string): boolean {
	if (/\bgluten[-\s]+free\b|\btamari\b/.test(text)) return true;
	if (
		/\b(almond|coconut|rice|chickpea|garbanzo|oat|corn|masa|buckwheat|tapioca|cassava|potato|sorghum)\s+flour\b/.test(
			text
		)
	) {
		return true;
	}
	if (/\bcorn\s+tortilla/.test(text)) return true;
	if (/\brice\s+(noodle|noodles|paper|vermicelli)\b/.test(text)) return true;
	return false;
}

const DAIRY_TOKENS = [
	'dairy',
	'milk',
	'butter',
	'buttermilk',
	'cheese',
	'cream',
	'yogurt',
	'yoghurt',
	'feta',
	'parmesan',
	'pecorino',
	'ricotta',
	'mozzarella',
	'cheddar',
	'gouda',
	'brie',
	'gruyere',
	'halloumi',
	'paneer',
	'mascarpone',
	'whey',
	'casein',
	'ghee'
];

const MEAT_TOKENS = [
	'chicken',
	'beef',
	'pork',
	'bacon',
	'ham',
	'prosciutto',
	'pancetta',
	'sausage',
	'chorizo',
	'lamb',
	'mutton',
	'turkey',
	'duck',
	'steak',
	'veal',
	'venison',
	'salami',
	'pepperoni',
	'meatball',
	'brisket'
];

const SEAFOOD_TOKENS = [
	'fish',
	'seafood',
	'salmon',
	'tuna',
	'cod',
	'trout',
	'halibut',
	'tilapia',
	'mackerel',
	'sardine',
	'anchovy',
	'snapper',
	'haddock',
	'swordfish',
	'shellfish',
	'shrimp',
	'prawn',
	'crab',
	'lobster',
	'crayfish',
	'crawfish',
	'scallop',
	'clam',
	'mussel',
	'oyster',
	'squid',
	'calamari',
	'octopus'
];

const ANIMAL_BYPRODUCT_TOKENS = ['egg', 'mayonnaise', 'honey', 'gelatin'];

const GLUTEN_TOKENS = [
	'gluten',
	'wheat',
	'flour',
	'bread',
	'sourdough',
	'flatbread',
	'pita',
	'naan',
	'tortilla',
	'orzo',
	'farro',
	'barley',
	'rye',
	'couscous',
	'bulgur',
	'spelt',
	'pasta',
	'spaghetti',
	'penne',
	'fettuccine',
	'linguine',
	'macaroni',
	'lasagna',
	'gnocchi',
	'ramen',
	'udon',
	'noodle',
	'breadcrumb',
	'panko',
	'seitan'
];

const ALLERGEN_SYNONYMS: Record<
	string,
	{ tokens: string[]; guardDairy?: boolean; guardGluten?: boolean }
> = {
	soy: { tokens: ['soy', 'soya', 'soybean', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'] },
	soya: { tokens: ['soy', 'soya', 'soybean', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'] },
	soybean: { tokens: ['soy', 'soya', 'soybean', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'] },
	dairy: { tokens: DAIRY_TOKENS, guardDairy: true },
	milk: { tokens: DAIRY_TOKENS, guardDairy: true },
	lactose: { tokens: DAIRY_TOKENS, guardDairy: true },
	butter: { tokens: ['butter', 'buttermilk', 'ghee'], guardDairy: true },
	cream: { tokens: ['cream', 'mascarpone'], guardDairy: true },
	cheese: {
		tokens: [
			'cheese',
			'feta',
			'parmesan',
			'pecorino',
			'ricotta',
			'mozzarella',
			'cheddar',
			'gouda',
			'brie',
			'gruyere',
			'halloumi',
			'paneer',
			'mascarpone'
		],
		guardDairy: true
	},
	gluten: { tokens: GLUTEN_TOKENS, guardGluten: true },
	wheat: { tokens: GLUTEN_TOKENS, guardGluten: true },
	sesame: { tokens: ['sesame', 'tahini'] },
	peanut: { tokens: ['peanut'] },
	nut: {
		tokens: [
			'almond',
			'walnut',
			'pecan',
			'cashew',
			'pistachio',
			'hazelnut',
			'macadamia',
			'chestnut',
			'praline',
			'marzipan'
		]
	},
	'tree nut': {
		tokens: [
			'almond',
			'walnut',
			'pecan',
			'cashew',
			'pistachio',
			'hazelnut',
			'macadamia',
			'chestnut',
			'praline',
			'marzipan'
		]
	},
	shellfish: {
		tokens: [
			'shellfish',
			'shrimp',
			'prawn',
			'crab',
			'lobster',
			'crayfish',
			'crawfish',
			'scallop',
			'clam',
			'mussel',
			'oyster'
		]
	},
	fish: {
		tokens: [
			'fish',
			'salmon',
			'tuna',
			'cod',
			'trout',
			'halibut',
			'tilapia',
			'mackerel',
			'sardine',
			'anchovy',
			'snapper',
			'haddock',
			'swordfish'
		]
	},
	egg: { tokens: ['egg', 'mayonnaise', 'meringue', 'aioli'] }
};

const IGNORED_ALLERGY_TERMS = new Set([
	'none',
	'no',
	'nil',
	'na',
	'n a',
	'no allergy',
	'no allergies'
]);

function parseAllergenTerms(allergies: string): NormalizedPhrase[] {
	if (!allergies.trim()) return [];
	const seen = new Set<string>();
	const terms: NormalizedPhrase[] = [];
	for (const rawPart of allergies.split(/[,;\r\n/]+/)) {
		const cleaned = rawPart.replace(/^\s*(?:and|or)\s+/i, '').trim();
		if (!cleaned) continue;
		const phrase = buildPhrase(cleaned);
		if (!phrase.words.length || IGNORED_ALLERGY_TERMS.has(phrase.text)) continue;
		const key = phrase.words.join(' ');
		if (seen.has(key)) continue;
		seen.add(key);
		terms.push(phrase);
	}
	return terms;
}

function containsWordSequence(haystack: string[], needle: string[]): boolean {
	if (!needle.length || needle.length > haystack.length) return false;
	for (let start = 0; start <= haystack.length - needle.length; start++) {
		let matched = true;
		for (let offset = 0; offset < needle.length; offset++) {
			if (haystack[start + offset] !== needle[offset]) {
				matched = false;
				break;
			}
		}
		if (matched) return true;
	}
	return false;
}

function phraseMatchesAllergen(candidate: NormalizedPhrase, allergen: NormalizedPhrase): boolean {
	const key = allergen.words.join(' ');
	const synonymEntry = ALLERGEN_SYNONYMS[key] ?? ALLERGEN_SYNONYMS[allergen.text];
	if (synonymEntry) {
		if (synonymEntry.guardDairy && isPlantDairySubstitute(candidate.text)) return false;
		if (synonymEntry.guardGluten && isGlutenFreeGrainVariant(candidate.text)) return false;
		if (synonymEntry.guardGluten && /\bsoy\s+sauce\b/.test(candidate.text)) return true;
		if (synonymEntry.tokens.some((token) => candidate.tokens.has(token))) return true;
		if (key === 'tree nut' || key === 'nut') {
			if (containsWordSequence(candidate.words, ['pine', 'nut'])) return true;
		}
	}
	if (allergen.words.length === 1) {
		const word = allergen.words[0];
		if (
			(word === 'milk' || word === 'butter' || word === 'cream') &&
			isPlantDairySubstitute(candidate.text)
		) {
			return false;
		}
		return candidate.tokens.has(word);
	}
	return candidate.text === allergen.text || containsWordSequence(candidate.words, allergen.words);
}

function countAllergenConflicts(recipe: Recipe, allergens: NormalizedPhrase[]): number {
	if (!allergens.length) return 0;
	const candidates = [
		...recipe.ingredients.map((ingredient) => buildPhrase(ingredient.name)),
		buildPhrase(recipe.title)
	];
	let matched = 0;
	for (const allergen of allergens) {
		if (candidates.some((candidate) => phraseMatchesAllergen(candidate, allergen))) {
			matched += 1;
		}
	}
	return matched;
}

function recipeMatchesDietTag(recipe: Recipe, diet: string): boolean {
	const tags = new Set(recipe.tags.map(normalized));
	switch (diet) {
		case 'vegan':
			return tags.has('vegan');
		case 'vegetarian':
			return tags.has('vegetarian') || tags.has('vegan');
		case 'pescatarian':
			return tags.has('pescatarian') || tags.has('vegetarian') || tags.has('vegan');
		case 'dairy-free':
			return tags.has('dairy-free') || tags.has('vegan');
		case 'gluten-free':
			return tags.has('gluten-free');
		case 'low-carb':
			return tags.has('low-carb') || tags.has('keto');
		default:
			return recipe.tags.some((tag) => normalized(tag).includes(diet));
	}
}

function phraseHasAnyToken(phrase: NormalizedPhrase, tokens: readonly string[]): boolean {
	return tokens.some((token) => phrase.tokens.has(token));
}

function phraseHasDairy(phrase: NormalizedPhrase): boolean {
	return !isPlantDairySubstitute(phrase.text) && phraseHasAnyToken(phrase, DAIRY_TOKENS);
}

function phraseHasGluten(phrase: NormalizedPhrase): boolean {
	if (isGlutenFreeGrainVariant(phrase.text)) return false;
	if (/\bsoy\s+sauce\b/.test(phrase.text)) return true;
	return phraseHasAnyToken(phrase, GLUTEN_TOKENS);
}

function recipeConflictsWithDiet(recipe: Recipe, diet: string): boolean {
	const ingredients = recipe.ingredients.map((item) => buildPhrase(item.name));
	switch (diet) {
		case 'dairy-free':
			return ingredients.some(phraseHasDairy);
		case 'pescatarian':
			return ingredients.some((phrase) => phraseHasAnyToken(phrase, MEAT_TOKENS));
		case 'vegetarian':
			return ingredients.some(
				(phrase) =>
					phraseHasAnyToken(phrase, MEAT_TOKENS) || phraseHasAnyToken(phrase, SEAFOOD_TOKENS)
			);
		case 'vegan':
			return ingredients.some(
				(phrase) =>
					phraseHasAnyToken(phrase, MEAT_TOKENS) ||
					phraseHasAnyToken(phrase, SEAFOOD_TOKENS) ||
					phraseHasDairy(phrase) ||
					phraseHasAnyToken(phrase, ANIMAL_BYPRODUCT_TOKENS)
			);
		case 'gluten-free':
			if (recipeMatchesDietTag(recipe, 'gluten-free')) return false;
			return ingredients.some(phraseHasGluten);
		case 'low-carb':
			if (recipeMatchesDietTag(recipe, 'low-carb')) return false;
			return !recipe.nutritionStale && recipe.nutrition.carbs > 35;
		default:
			return false;
	}
}

function recipeRating(recipe: Recipe, preferences: Preferences): number | undefined {
	const value = preferences.ratings?.[recipe.id] ?? recipe.rating;
	return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 5
		? value
		: undefined;
}

type RatedRecipe = { recipe: Recipe; signal: number };

function averageSignal(entries: RatedRecipe[], matches: (recipe: Recipe) => boolean): number {
	const relevant = entries.filter(({ recipe }) => matches(recipe));
	if (!relevant.length) return 0;
	return relevant.reduce((sum, entry) => sum + entry.signal, 0) / relevant.length;
}

function pantryScores(
	recipe: Recipe,
	pantry: Map<string, { item: Ingredient; expiry: ReturnType<typeof expiryStatus> }[]>
): { available: number; expiring: number } {
	const ingredients = recipe.ingredients.filter(
		(item) => Number.isFinite(item.quantity) && item.quantity > 0 && item.unit.trim()
	);
	if (!ingredients.length) return { available: 0, expiring: 0 };

	let availability = 0;
	let expiringAvailability = 0;
	for (const ingredient of ingredients) {
		let quantityAvailable = 0;
		let quantityExpiring = 0;
		for (const { item, expiry } of pantry.get(normalizeIngredientName(ingredient.name)) ?? []) {
			const compatibleQuantity = convertCompatibleQuantity(
				item.quantity,
				item.unit,
				ingredient.unit
			);
			if (compatibleQuantity === undefined || compatibleQuantity <= 0) continue;
			quantityAvailable += compatibleQuantity;
			if (expiry === 'soon') quantityExpiring += compatibleQuantity;
		}
		availability += Math.min(1, quantityAvailable / ingredient.quantity);
		expiringAvailability += Math.min(1, quantityExpiring / ingredient.quantity);
	}

	return {
		available: availability / ingredients.length,
		expiring: expiringAvailability / ingredients.length
	};
}

function learnedTimeSignal(recipe: Recipe, rated: RatedRecipe[]): number {
	let weighted = 0;
	for (const entry of rated) {
		const distance = Math.abs(recipe.time - entry.recipe.time);
		const weight = 1 / (1 + distance / 20);
		weighted += entry.signal * weight;
	}
	return rated.length ? weighted / rated.length : 0;
}

function scoreRecipe(
	recipe: Recipe,
	pantryItems: Map<string, { item: Ingredient; expiry: ReturnType<typeof expiryStatus> }[]>,
	preferences: Preferences,
	rated: RatedRecipe[],
	allergens: NormalizedPhrase[]
): number {
	let score = 0;
	const rating = recipeRating(recipe, preferences);
	if (rating !== undefined) score += (rating - 3) * 5;

	score += averageSignal(rated, (other) => matchesCuisine(other.cuisine, recipe.cuisine)) * 4.5;
	const candidateTags = new Set(recipe.tags.map(normalized));
	score +=
		averageSignal(rated, (other) => other.tags.some((tag) => candidateTags.has(normalized(tag)))) *
		3;
	score +=
		averageSignal(
			rated,
			(other) => difficultyKey(other.difficulty) === difficultyKey(recipe.difficulty)
		) * 2;
	score += learnedTimeSignal(recipe, rated) * 2.5;

	const preferredCuisines = preferences.cuisines ?? [];
	if (preferredCuisines.some((cuisine) => matchesCuisine(cuisine, recipe.cuisine))) score += 5;

	if (Number.isFinite(preferences.maxTime) && preferences.maxTime > 0) {
		if (recipe.time <= preferences.maxTime) score += 2;
		else
			score -= Math.min(
				6,
				((recipe.time - preferences.maxTime) / Math.max(15, preferences.maxTime)) * 6
			);
	}

	const preferredDifficulty = difficultyKey(preferences.complexity);
	if (preferredDifficulty && !['any', 'flexible', 'no preference'].includes(preferredDifficulty)) {
		if (preferredDifficulty === difficultyKey(recipe.difficulty)) score += 2.5;
	}

	// Diet and allergy signals rank compatible ideas higher and demote heuristic conflicts,
	// while keeping every recipe visible because heuristics cannot guarantee allergen safety.
	const diet = normalizeDiet(preferences.diet, 'none').toLowerCase();
	if (diet && diet !== 'none') {
		if (recipeMatchesDietTag(recipe, diet)) score += 2;
		if (recipeConflictsWithDiet(recipe, diet)) score -= DIET_CONFLICT_PENALTY;
	}

	const allergenConflicts = countAllergenConflicts(recipe, allergens);
	if (allergenConflicts > 0) {
		score -=
			ALLERGEN_CONFLICT_BASE_PENALTY + (allergenConflicts - 1) * ALLERGEN_CONFLICT_STEP_PENALTY;
	}

	const pantryMatch = pantryScores(recipe, pantryItems);
	score += pantryMatch.available * 9;
	score += pantryMatch.expiring * 4;
	return score;
}

type PantryIndex = Map<string, { item: Ingredient; expiry: ReturnType<typeof expiryStatus> }[]>;

function buildPantryIndex(pantry: Ingredient[], now: Date): PantryIndex {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const pantryIndex: PantryIndex = new Map();
	for (const item of pantry) {
		if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
		const expiry = expiryStatus(item.expires, safeNow);
		if (expiry === 'expired' || (Boolean(item.expires?.trim()) && expiry === 'unknown')) continue;
		const key = normalizeIngredientName(item.name);
		const entries = pantryIndex.get(key) ?? [];
		entries.push({ item, expiry });
		pantryIndex.set(key, entries);
	}
	return pantryIndex;
}

function ratedSignals(recipes: Recipe[], preferences: Preferences): RatedRecipe[] {
	return recipes.flatMap((recipe) => {
		const rating = recipeRating(recipe, preferences);
		return rating === undefined ? [] : [{ recipe, signal: (rating - 3) / 2 }];
	});
}

/** Filter and rank local recipes with positive pantryScores against stocked or targeted expiring ingredients. */
export function rankPantryRecipes(
	recipes: Recipe[],
	pantry: Ingredient[],
	preferences: Preferences,
	targetIngredients?: Ingredient[],
	now: Date = new Date()
): Recipe[] {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const pantryIndex = buildPantryIndex(pantry, safeNow);
	const matchIndex =
		targetIngredients !== undefined ? buildPantryIndex(targetIngredients, safeNow) : pantryIndex;
	if (!matchIndex.size) return [];
	const rated = ratedSignals(recipes, preferences);
	const allergens = parseAllergenTerms(preferences.allergies ?? '');

	return recipes
		.flatMap((recipe, index) => {
			const targetMatch = pantryScores(recipe, matchIndex);
			if (targetMatch.available <= 0) return [];
			const score =
				targetMatch.available * 18 +
				targetMatch.expiring * 8 +
				scoreRecipe(recipe, pantryIndex, preferences, rated, allergens);
			return [{ recipe, index, score }];
		})
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.map(({ recipe }) => recipe);
}

/** Rank suggestions from explicit preferences, past ratings, and usable pantry ingredients. */
export function rankRecipes(
	recipes: Recipe[],
	pantry: Ingredient[],
	preferences: Preferences,
	now: Date = new Date()
): Recipe[] {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const rated = ratedSignals(recipes, preferences);
	const pantryIndex = buildPantryIndex(pantry, safeNow);
	const allergens = parseAllergenTerms(preferences.allergies ?? '');
	return recipes
		.map((recipe, index) => ({
			recipe,
			index,
			score: scoreRecipe(recipe, pantryIndex, preferences, rated, allergens)
		}))
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.map(({ recipe }) => recipe);
}

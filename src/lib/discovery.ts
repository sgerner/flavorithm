import type { Ingredient, Preferences, Recipe } from './types';
import { seedRecipes } from './data.ts';

import {
	indexUsablePantry,
	matchRecipePantry,
	normalizeName,
	type PantryLotIndex
} from './domain.ts';
import {
	convertCompatibleQuantity,
	expiryStatus,
	normalizeIngredientName
} from './kitchen-workflows.ts';
import { recipeHandsOnTime } from './recipe-draft.ts';

export const DIET_OPTIONS = [
	{ value: 'none', label: 'No dietary restriction' },
	{ value: 'vegetarian', label: 'Vegetarian' },
	{ value: 'vegan', label: 'Vegan' },
	{ value: 'pescatarian', label: 'Pescatarian' },
	{ value: 'gluten-free', label: 'Gluten-free' },
	{ value: 'dairy-free', label: 'Dairy-free' },
	{ value: 'low-carb', label: 'Low-carb' }
] as const;

export type DietValue = (typeof DIET_OPTIONS)[number]['value'];

export const MAX_ALLERGIES_LENGTH = 2_000;

export const COOKING_TIME_VALUES = [15, 30, 45, 60, 120] as const;
export type CookingTimeOption = (typeof COOKING_TIME_VALUES)[number];

export const COOKING_TIME_OPTIONS: ReadonlyArray<{
	value: CookingTimeOption;
	label: string;
	shortLabel: string;
}> = [
	{ value: 15, label: '15 minutes', shortLabel: '15 min' },
	{ value: 30, label: '30 minutes', shortLabel: '30 min' },
	{ value: 45, label: '45 minutes', shortLabel: '45 min' },
	{ value: 60, label: '60 minutes', shortLabel: '60 min' },
	{ value: 120, label: '120 minutes', shortLabel: '120 min' }
];

export const COMPLEXITY_VALUES = ['Easy', 'Moderate', 'Adventurous'] as const;
export type ComplexityOption = (typeof COMPLEXITY_VALUES)[number];

export type DietConflictCategory =
	'meat' | 'poultry' | 'seafood' | 'dairy' | 'egg' | 'honey' | 'gluten' | 'carb';

export type RecipeConflictReport = {
	hasConflict: boolean;
	diet: string;
	dietLabel: string;
	dietCategories: DietConflictCategory[];
	allergenMatches: string[];
	labelCheckItems: string[];
	unrecognizedAllergens: string[];
	matchingIngredientIndices: number[];
	ingredientReasons: Record<number, string[]>;
	badge: string;
	summary: string;
};

function foldAscii(value: string): string {
	return value
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[\u2018\u2019\u02bc\u2032]/g, "'")
		.replace(/\bza'atar\b/g, 'zaatar')
		.replace(/\b([a-z]+)'s\b/g, '$1')
		.replace(/\b([a-z]+)'(m|re|ve|ll|d|t)\b/g, '$1$2')
		.trim()
		.replace(/\s+/g, ' ');
}

const NONE_DIET_ALIASES = new Set([
	'',
	'none',
	'any',
	'flexible',
	'no preference',
	'no-preference',
	'no dietary restriction',
	'no dietary restrictions',
	'a bit of everything'
]);

const NONE_ALLERGY_ALIASES = new Set([
	...NONE_DIET_ALIASES,
	'no',
	'na',
	'n a',
	'n/a',
	'nil',
	'nothing',
	'no allergy',
	'no allergies',
	'no known allergy',
	'no known allergies',
	'no food allergy',
	'no food allergies',
	'no restriction',
	'no restrictions'
]);

const CANONICAL_DIETS: Record<string, DietValue> = {
	vegetarian: 'vegetarian',
	vegan: 'vegan',
	pescatarian: 'pescatarian',
	pescetarian: 'pescatarian',
	'gluten-free': 'gluten-free',
	'dairy-free': 'dairy-free',
	'low-carb': 'low-carb'
};

/** Normalize diet strings case-insensitively across canonical diet options. */
export function normalizeDiet(value: string | undefined | null): string {
	const cleaned = foldAscii(value ?? '');
	if (NONE_DIET_ALIASES.has(cleaned)) return 'none';
	const hyphenated = cleaned.replace(/[\s_]+/g, '-');
	if (NONE_DIET_ALIASES.has(hyphenated)) return 'none';
	return CANONICAL_DIETS[hyphenated] ?? cleaned;
}

/** Resolve a human-readable label for a saved or buffered diet value. */
export function dietLabel(value: string | undefined | null): string {
	const canonical = normalizeDiet(value);
	const found = DIET_OPTIONS.find((option) => option.value === canonical);
	if (found) return found.label;
	return canonical
		? canonical.charAt(0).toUpperCase() + canonical.slice(1)
		: 'No dietary restriction';
}

/** Normalize a diet value to a canonical picker option so UI selects never go blank. */
export function normalizeDietOption(value: string | undefined | null): DietValue {
	const canonical = normalizeDiet(value);
	return DIET_OPTIONS.some((option) => option.value === canonical)
		? (canonical as DietValue)
		: 'none';
}

/** Normalize a cooking time value to a supported picker option so controls never go blank. */
export function normalizeCookingTimeOption(
	value: unknown,
	fallback: CookingTimeOption = 45
): CookingTimeOption {
	const numeric =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
	return COOKING_TIME_VALUES.reduce((closest, candidate) =>
		Math.abs(candidate - numeric) < Math.abs(closest - numeric) ? candidate : closest
	);
}

/** Normalize a complexity string to one of the canonical picker options. */
export function normalizeComplexityOption(
	value: unknown,
	fallback: ComplexityOption = 'Easy'
): ComplexityOption {
	if (typeof value !== 'string') return fallback;
	const cleaned = foldAscii(value);
	if (/easy|simple|beginner|low/.test(cleaned)) return 'Easy';
	if (/moderate|medium|intermediate/.test(cleaned)) return 'Moderate';
	if (/adventurous|hard|challenging|advanced|high|ambitious|complex/.test(cleaned)) {
		return 'Adventurous';
	}
	return fallback;
}

/** Return stored or draft allergy text as a string without truncating. */
export function normalizeAllergies(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : fallback;
}

export function hasActiveDiet(diet: string | undefined | null): boolean {
	return normalizeDiet(diet) !== 'none';
}

export function hasActiveDietaryRestrictions(
	preferences: Pick<Preferences, 'diet' | 'allergies'>
): boolean {
	if (hasActiveDiet(preferences.diet)) return true;
	const { allergens, emptyStopwordSegments } = parseAllergyInput(preferences.allergies);
	return allergens.length > 0 || emptyStopwordSegments.length > 0;
}
export type GenerateDraft = {
	maxTime: CookingTimeOption;
	diet: DietValue;
	allergies: string;
};

export function createGenerateDraft(
	preferences: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): GenerateDraft {
	return {
		maxTime: normalizeCookingTimeOption(preferences.maxTime),
		diet: normalizeDietOption(preferences.diet),
		allergies: normalizeAllergies(preferences.allergies)
	};
}

export function mergeGeneratePreferences(
	preferences: Preferences,
	draft: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): Preferences {
	const canonicalSavedDiet = normalizeDiet(preferences.diet);
	const savedIsCustomDiet =
		canonicalSavedDiet !== 'none' &&
		!DIET_OPTIONS.some((option) => option.value === canonicalSavedDiet);
	const diet =
		savedIsCustomDiet && draft.diet === 'none' ? canonicalSavedDiet : normalizeDiet(draft.diet);
	const rawAllergies = normalizeAllergies(draft.allergies);
	const allergies =
		rawAllergies === preferences.allergies ? preferences.allergies : rawAllergies.trim();
	return {
		...preferences,
		maxTime: draft.maxTime,
		diet,
		allergies
	};
}

const IRREGULAR_SINGULARS: Record<string, string> = {
	anchovies: 'anchovy',
	berries: 'berry',
	cherries: 'cherry',
	cranberries: 'cranberry',
	strawberries: 'strawberry',
	blueberries: 'blueberry',
	raspberries: 'raspberry',
	blackberries: 'blackberry',
	pastries: 'pastry',
	cookies: 'cookie',
	brownies: 'brownie',
	blondies: 'blondie',
	pierogies: 'pierogi',
	tomatoes: 'tomato',
	potatoes: 'potato',
	avocadoes: 'avocado',
	mangoes: 'mango',
	halves: 'half',
	loaves: 'loaf',
	leaves: 'leaf',
	calves: 'calf',
	knives: 'knife'
};

const INVARIANT_S_WORDS = new Set([
	'couscous',
	'asparagus',
	'hummus',
	'houmous',
	'molasses',
	'swiss',
	'bass',
	'citrus',
	'lemongrass',
	'watercress',
	'oats',
	'grits'
]);

function singularizeWord(word: string): string {
	if (IRREGULAR_SINGULARS[word]) return IRREGULAR_SINGULARS[word];
	if (INVARIANT_S_WORDS.has(word)) return word;
	if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
	if (
		word.length > 3 &&
		word.endsWith('s') &&
		!word.endsWith('ss') &&
		!word.endsWith('us') &&
		!word.endsWith('is')
	) {
		return word.slice(0, -1);
	}
	return word;
}

function wordTokens(value: string): string[] {
	return foldAscii(value)
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.map(singularizeWord);
}

function phraseTokens(phrase: string): { raw: string[]; singular: string[] } {
	const raw = foldAscii(phrase)
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
	return { raw, singular: raw.map(singularizeWord) };
}

function buildTokenVariants(rawText: string): { canonical: string; tokenSets: string[][] } {
	const raw = foldAscii(rawText);
	const canonical = foldAscii(normalizeName(rawText));
	const rawWords = raw.split(/[^a-z0-9]+/).filter(Boolean);
	const canonicalWords = canonical.split(/[^a-z0-9]+/).filter(Boolean);
	return {
		canonical,
		tokenSets: [
			rawWords,
			rawWords.map(singularizeWord),
			canonicalWords,
			canonicalWords.map(singularizeWord)
		]
	};
}

type ParsedPhrase = {
	raw: string[];
	singular: string[];
};

function stripSpanFromTokens(
	tokens: readonly string[],
	parsedSpans: readonly ParsedPhrase[]
): string[] {
	if (!tokens.length || !parsedSpans.length) return [...tokens];
	const out: string[] = [];
	let index = 0;
	while (index < tokens.length) {
		const skipLength = matchCompiledPhraseAt(tokens, index, parsedSpans);
		if (skipLength > 0) {
			index += skipLength;
		} else {
			out.push(tokens[index]);
			index += 1;
		}
	}
	return out;
}

function stripExemptSpans(
	tokenSets: readonly (readonly string[])[],
	parsedSpans: readonly ParsedPhrase[]
): string[][] {
	return tokenSets.map((tokens) => stripSpanFromTokens(tokens, parsedSpans));
}

const FISH_TERMS = [
	'fish',
	'salmon',
	'tuna',
	'ahi',
	'albacore',
	'yellowfin',
	'bluefin',
	'cod',
	'scrod',
	'bacalao',
	'black cod',
	'sablefish',
	'halibut',
	'tilapia',
	'trout',
	'steelhead',
	'arctic char',
	'mackerel',
	'sardine',
	'pilchard',
	'anchovy',
	'snapper',
	'mahimahi',
	'mahi',
	'dorado',
	'haddock',
	'catfish',
	'swordfish',
	'sole',
	'flounder',
	'plaice',
	'turbot',
	'pollock',
	'walleye',
	'whiting',
	'hake',
	'herring',
	'kipper',
	'sprat',
	'whitebait',
	'grouper',
	'eel',
	'unagi',
	'anago',
	'bass',
	'sea bass',
	'branzino',
	'striped bass',
	'perch',
	'pike',
	'carp',
	'monkfish',
	'anglerfish',
	'barramundi',
	'hamachi',
	'yellowtail',
	'amberjack',
	'kampachi',
	'wahoo',
	'ono',
	'cobia',
	'pompano',
	'mullet',
	'bream',
	'dorade',
	'porgy',
	'skate',
	'sturgeon',
	'orange roughy',
	'toothfish',
	'smelt',
	'capelin',
	'milkfish',
	'fish sauce',
	'nam pla',
	'nuoc mam',
	'worcestershire',
	'dashi',
	'bonito',
	'katsuobushi',
	'roe',
	'caviar',
	'ikura',
	'tobiko',
	'masago',
	'taramasalata',
	'surimi',
	'imitation crab',
	'fish stock',
	'fish broth',
	'fumet'
] as const;

const SHELLFISH_TERMS = [
	'shellfish',
	'crustacean',
	'mollusc',
	'mollusk',
	'bivalve',
	'cephalopod',
	'shrimp',
	'prawn',
	'scampi',
	'langoustine',
	'crab',
	'lobster',
	'crayfish',
	'crawfish',
	'crawdad',
	'krill',
	'scallop',
	'clam',
	'quahog',
	'cockle',
	'geoduck',
	'mussel',
	'oyster',
	'abalone',
	'whelk',
	'conch',
	'periwinkle',
	'escargot',
	'snail',
	'squid',
	'calamari',
	'cuttlefish',
	'octopus',
	'tako',
	'uni',
	'oyster sauce',
	'shrimp paste',
	'belacan',
	'clam juice'
] as const;

type CategoryRule = {
	terms: readonly string[];
	labelExemptions: readonly string[];
	spanExemptions: readonly string[];
	tagTerms: readonly string[];
	tagExemptions: readonly string[];
};

const CATEGORY_RULES: Record<DietConflictCategory, CategoryRule> = {
	meat: {
		terms: [
			'meat',
			'beef',
			'steak',
			'brisket',
			'sirloin',
			'ribeye',
			'tenderloin',
			'filet mignon',
			'flank',
			'chuck',
			'short rib',
			'rib',
			'oxtail',
			'veal',
			'pork',
			'bacon',
			'pancetta',
			'prosciutto',
			'guanciale',
			'ham',
			'gammon',
			'sausage',
			'chorizo',
			'pepperoni',
			'salami',
			'soppressata',
			'mortadella',
			'bologna',
			'capicola',
			'coppa',
			'nduja',
			'speck',
			'pastrami',
			'corned beef',
			'roast beef',
			'lamb',
			'mutton',
			'goat',
			'cabrito',
			'venison',
			'deer',
			'elk',
			'bison',
			'buffalo meat',
			'boar',
			'rabbit',
			'hare',
			'kangaroo',
			'liver',
			'pate',
			'foie gras',
			'kidney',
			'tripe',
			'sweetbread',
			'offal',
			'giblet',
			'tongue',
			'bone marrow',
			'lard',
			'tallow',
			'suet',
			'dripping',
			'gelatin',
			'rennet',
			'isinglass',
			'aspic',
			'bone broth',
			'beef broth',
			'beef stock',
			'pork broth',
			'pork stock',
			'veal stock',
			'demi glace',
			'consomme',
			'meatball',
			'meatloaf',
			'bratwurst',
			'kielbasa',
			'andouille',
			'merguez',
			'lap cheong',
			'blood sausage',
			'black pudding',
			'haggis',
			'hot dog',
			'hotdog',
			'frankfurter',
			'wiener',
			'jerky',
			'biltong',
			'mince',
			'minced beef',
			'minced pork',
			'minced lamb',
			'carnitas',
			'barbacoa',
			'birria',
			'char siu',
			'spam',
			'pork rind',
			'chicharron',
			'crackling'
		],
		labelExemptions: ['vegan', 'plant based', 'meatless', 'meat free', 'beyond', 'impossible'],
		spanExemptions: [
			'goat cheese',
			'goat milk',
			'goat yogurt',
			'goat butter',
			'beefsteak tomato',
			'mushroom bacon',
			'coconut bacon',
			'tempeh bacon',
			'soy chorizo',
			'vegan mince',
			'plant mince',
			'soy mince',
			'quorn mince',
			'meatless mince',
			'mushroom jerky',
			'soy jerky',
			'jackfruit',
			'celery rib',
			'rib of celery',
			'chard rib',
			'rib of chard',
			'kale rib',
			'rib of kale',
			'cabbage rib',
			'rib of cabbage',
			'romaine heart',
			'artichoke heart',
			'heart of palm',
			'hearts of palm',
			'peach halve',
			'agar'
		],
		tagTerms: ['meat', 'beef', 'pork', 'lamb', 'bacon', 'steak', 'ribs'],
		tagExemptions: ['meat-free', 'meat free', 'meatless', 'vegan', 'vegetarian', 'plant-based']
	},
	poultry: {
		terms: [
			'poultry',
			'chicken',
			'turkey',
			'duck',
			'goose',
			'quail',
			'pheasant',
			'squab',
			'cornish hen',
			'hen',
			'gizzard',
			'chicken broth',
			'chicken stock',
			'turkey broth',
			'turkey stock',
			'duck fat',
			'schmaltz'
		],
		labelExemptions: ['vegan', 'plant based', 'meatless', 'poultry free', 'chicken free'],
		spanExemptions: ['chicken of the woods', 'chickpea', 'gooseberry'],
		tagTerms: ['poultry', 'chicken', 'turkey', 'duck', 'goose', 'quail'],
		tagExemptions: ['poultry-free', 'chicken-free', 'vegan', 'vegetarian', 'plant-based']
	},
	seafood: {
		terms: ['seafood', ...FISH_TERMS, ...SHELLFISH_TERMS],
		labelExemptions: ['vegan', 'plant based', 'fish free', 'shellfish free', 'seafood free'],
		spanExemptions: [
			'vegan fish sauce',
			'vegan worcestershire',
			'vegan oyster sauce',
			'oyster mushroom',
			'king oyster',
			'lobster mushroom',
			'crabapple',
			'oyster plant',
			'solely'
		],
		tagTerms: [
			'seafood',
			'fish',
			'shellfish',
			'salmon',
			'tuna',
			'shrimp',
			'prawn',
			'crab',
			'lobster',
			'scallop',
			'oyster',
			'mussel',
			'clam',
			'anchovy'
		],
		tagExemptions: ['fish-free', 'shellfish-free', 'seafood-free', 'vegan', 'vegetarian']
	},
	dairy: {
		terms: [
			'dairy',
			'milk',
			'butter',
			'ghee',
			'cream',
			'creme fraiche',
			'fraiche',
			'sour cream',
			'heavy cream',
			'whipping cream',
			'whipped cream',
			'clotted cream',
			'double cream',
			'condensed milk',
			'evaporated milk',
			'buttermilk',
			'half and half',
			'yogurt',
			'yoghurt',
			'kefir',
			'skyr',
			'labneh',
			'lassi',
			'raita',
			'tzatziki',
			'cheese',
			'feta',
			'parmesan',
			'parmigiano',
			'pecorino',
			'mozzarella',
			'cheddar',
			'ricotta',
			'gouda',
			'brie',
			'camembert',
			'gruyere',
			'emmental',
			'swiss',
			'provolone',
			'monterey jack',
			'pepper jack',
			'mascarpone',
			'paneer',
			'halloumi',
			'burrata',
			'cotija',
			'queso',
			'manchego',
			'asiago',
			'fontina',
			'havarti',
			'muenster',
			'colby',
			'gorgonzola',
			'roquefort',
			'stilton',
			'blue cheese',
			'cream cheese',
			'cottage cheese',
			'quark',
			'fromage',
			'whey',
			'casein',
			'caseinate',
			'lactalbumin',
			'lactoglobulin',
			'lactose',
			'custard',
			'pastry cream',
			'creme patissiere',
			'creme anglaise',
			'dulce de leche',
			'ganache',
			'bechamel',
			'alfredo',
			'ice cream',
			'gelato',
			'brioche'
		],
		labelExemptions: ['dairy free', 'non dairy', 'nondairy', 'vegan', 'plant based'],
		spanExemptions: [
			'sunflower seed butter',
			'coconut milk',
			'coconut cream',
			'cream of coconut',
			'coconut yogurt',
			'coconut yoghurt',
			'almond milk',
			'almond cream',
			'almond yogurt',
			'oat milk',
			'oat cream',
			'oat yogurt',
			'soy milk',
			'soy cream',
			'soy yogurt',
			'cashew milk',
			'cashew cream',
			'cashew yogurt',
			'rice milk',
			'hemp milk',
			'pea milk',
			'macadamia milk',
			'hazelnut milk',
			'walnut milk',
			'pistachio milk',
			'flax milk',
			'sesame milk',
			'nut milk',
			'peanut butter',
			'almond butter',
			'cashew butter',
			'walnut butter',
			'pecan butter',
			'pistachio butter',
			'hazelnut butter',
			'macadamia butter',
			'sunflower butter',
			'seed butter',
			'nut butter',
			'cocoa butter',
			'cacao butter',
			'shea butter',
			'apple butter',
			'pumpkin butter',
			'maple butter',
			'cookie butter',
			'butter bean',
			'butter lettuce',
			'butterhead',
			'butternut',
			'cream of tartar',
			'cream soda',
			'creamed honey',
			'creamed corn',
			'swiss chard',
			'milkfish'
		],
		tagTerms: ['dairy', 'cheese', 'creamy-dairy'],
		tagExemptions: ['dairy-free', 'dairy free', 'non-dairy', 'vegan']
	},
	egg: {
		terms: [
			'egg',
			'egg white',
			'egg yolk',
			'egg wash',
			'egg noodle',
			'albumen',
			'albumin',
			'mayonnaise',
			'mayo',
			'aioli',
			'meringue',
			'hollandaise',
			'bearnaise',
			'remoulade',
			'tartar sauce',
			'custard',
			'lemon curd',
			'pastry cream',
			'creme patissiere',
			'creme anglaise',
			'creme brulee',
			'quiche',
			'frittata',
			'omelet',
			'omelette',
			'souffle',
			'zabaglione',
			'eggnog',
			'brioche',
			'challah'
		],
		labelExemptions: ['egg free', 'vegan', 'plant based'],
		spanExemptions: [
			'vegan mayo',
			'vegan mayonnaise',
			'vegan aioli',
			'vegan brioche',
			'eggplant',
			'flax egg',
			'chia egg',
			'just egg'
		],
		tagTerms: ['egg', 'eggs'],
		tagExemptions: ['egg-free', 'egg free', 'vegan']
	},
	honey: {
		terms: ['honey', 'honeycomb', 'bee pollen', 'royal jelly'],
		labelExemptions: ['vegan', 'plant based', 'honey free'],
		spanExemptions: ['vegan honey', 'honeydew', 'honeynut', 'honeycrisp', 'honeybush'],
		tagTerms: ['honey'],
		tagExemptions: ['honey-free', 'vegan']
	},
	gluten: {
		terms: [
			'gluten',
			'wheat',
			'flour',
			'semolina',
			'durum',
			'spelt',
			'farro',
			'kamut',
			'khorasan',
			'einkorn',
			'emmer',
			'barley',
			'rye',
			'malt',
			'triticale',
			'bulgur',
			'freekeh',
			'couscous',
			'orzo',
			'pasta',
			'spaghetti',
			'penne',
			'rigatoni',
			'fettuccine',
			'linguine',
			'macaroni',
			'lasagna',
			'ravioli',
			'tortellini',
			'gnocchi',
			'ditalini',
			'farfalle',
			'fusilli',
			'rotini',
			'orecchiette',
			'cavatappi',
			'bucatini',
			'tagliatelle',
			'pappardelle',
			'ziti',
			'manicotti',
			'cannelloni',
			'udon',
			'ramen',
			'lo mein',
			'chow mein',
			'yakisoba',
			'somen',
			'noodle',
			'bread',
			'sourdough',
			'flatbread',
			'pita',
			'naan',
			'paratha',
			'roti',
			'chapati',
			'baguette',
			'ciabatta',
			'brioche',
			'challah',
			'focaccia',
			'bagel',
			'croissant',
			'pretzel',
			'bun',
			'dinner roll',
			'hoagie',
			'english muffin',
			'muffin',
			'scone',
			'biscuit',
			'dough',
			'pastry',
			'phyllo',
			'filo',
			'puff pastry',
			'shortcrust',
			'pie crust',
			'tart shell',
			'cake',
			'cupcake',
			'brownie',
			'blondie',
			'cookie',
			'biscotti',
			'shortbread',
			'wafer',
			'cracker',
			'graham cracker',
			'saltine',
			'matzo',
			'matzah',
			'dumpling',
			'gyoza',
			'potsticker',
			'wonton',
			'bao',
			'pierogi',
			'pelmeni',
			'empanada',
			'samosa',
			'spring roll',
			'egg roll',
			'pancake',
			'crepe',
			'waffle',
			'french toast',
			'cereal',
			'muesli',
			'bran',
			'tortilla',
			'wrap',
			'lavash',
			'breadcrumb',
			'panko',
			'crouton',
			'stuffing',
			'roux',
			'tempura',
			'seitan',
			'soy sauce',
			'shoyu',
			'teriyaki sauce',
			'hoisin sauce',
			'beer',
			'ale',
			'lager',
			'stout'
		],
		labelExemptions: ['gluten free', 'gf'],
		spanExemptions: [
			'tamari',
			'coconut amino',
			'liquid amino',
			'rice flour',
			'glutinous rice',
			'sweet rice flour',
			'almond flour',
			'almond meal',
			'coconut flour',
			'corn flour',
			'masa harina',
			'cornmeal',
			'cornstarch',
			'potato starch',
			'potato flour',
			'tapioca',
			'tapioca flour',
			'arrowroot',
			'arrowroot flour',
			'chickpea flour',
			'besan',
			'gram flour',
			'sorghum flour',
			'cassava flour',
			'teff flour',
			'quinoa flour',
			'amaranth flour',
			'millet flour',
			'chestnut flour',
			'hazelnut flour',
			'buckwheat flour',
			'oat flour',
			'oat bran',
			'rice bran',
			'corn tortilla',
			'cassava tortilla',
			'almond flour tortilla',
			'rice noodle',
			'soba noodle',
			'rice paper',
			'rice wrapper',
			'spring roll rice paper',
			'glass noodle',
			'mung bean noodle',
			'cellophane noodle',
			'sweet potato noodle',
			'dangmyeon',
			'shirataki',
			'kelp noodle',
			'zucchini noodle',
			'cauliflower gnocchi',
			'rice cracker',
			'rice cake',
			'fish cake',
			'crab cake',
			'lettuce wrap',
			'ginger beer',
			'root beer'
		],
		tagTerms: ['gluten', 'wheat', 'pasta', 'bread', 'pastry'],
		tagExemptions: ['gluten-free', 'gluten free', 'grain-free']
	},
	carb: {
		terms: [
			'rice',
			'quinoa',
			'farro',
			'barley',
			'bulgur',
			'couscous',
			'oats',
			'oat',
			'oatmeal',
			'granola',
			'muesli',
			'cereal',
			'polenta',
			'grits',
			'cornmeal',
			'cornstarch',
			'potato',
			'yam',
			'taro',
			'cassava',
			'plantain',
			'corn',
			'hominy',
			'pasta',
			'orzo',
			'spaghetti',
			'penne',
			'rigatoni',
			'fettuccine',
			'linguine',
			'macaroni',
			'lasagna',
			'ravioli',
			'tortellini',
			'gnocchi',
			'noodle',
			'udon',
			'ramen',
			'soba',
			'vermicelli',
			'bread',
			'sourdough',
			'flatbread',
			'pita',
			'naan',
			'baguette',
			'ciabatta',
			'brioche',
			'challah',
			'focaccia',
			'bagel',
			'croissant',
			'pretzel',
			'bun',
			'dough',
			'pastry',
			'pie crust',
			'cake',
			'cookie',
			'dumpling',
			'pancake',
			'waffle',
			'tortilla',
			'wrap',
			'breadcrumb',
			'panko',
			'crouton',
			'cracker',
			'flour',
			'bean',
			'cannellini',
			'chickpea',
			'garbanzo',
			'lentil',
			'split pea',
			'sugar',
			'maple syrup',
			'honey',
			'agave',
			'molasses',
			'corn syrup',
			'date',
			'raisin'
		],
		labelExemptions: ['low carb', 'keto', 'sugar free'],
		spanExemptions: [
			'cauliflower rice',
			'riced cauliflower',
			'broccoli rice',
			'zucchini noodle',
			'shirataki',
			'konjac',
			'miracle noodle',
			'kelp noodle',
			'palmini',
			'almond flour',
			'almond meal',
			'coconut flour',
			'flaxseed meal',
			'rice vinegar',
			'rice wine vinegar',
			'green bean',
			'string bean',
			'wax bean',
			'vanilla bean',
			'coffee bean',
			'cocoa bean',
			'lettuce wrap',
			'baby corn'
		],
		tagTerms: ['high-carb', 'high carb', 'pasta', 'bread', 'whole-grain', 'grain'],
		tagExemptions: ['low-carb', 'low carb', 'keto', 'grain-free']
	}
};

const GLUTEN_LABEL_CHECK_RULES: ReadonlyArray<{ label: string; terms: readonly string[] }> = [
	{
		label: 'oats',
		terms: [
			'oat',
			'oats',
			'oatmeal',
			'oat flour',
			'oat milk',
			'oat cream',
			'oat yogurt',
			'oat bran',
			'granola'
		]
	},
	{
		label: 'buckwheat',
		terms: ['buckwheat', 'buckwheat flour', 'kasha']
	},
	{
		label: 'soba',
		terms: ['soba', 'soba noodle']
	}
];

const DIET_EXCLUDED_CATEGORIES: Record<string, readonly DietConflictCategory[]> = {
	none: [],
	vegetarian: ['meat', 'poultry', 'seafood'],
	vegan: ['meat', 'poultry', 'seafood', 'dairy', 'egg', 'honey'],
	pescatarian: ['meat', 'poultry'],
	'gluten-free': ['gluten'],
	'dairy-free': ['dairy'],
	'low-carb': ['carb']
};

type AllergenExpansion = {
	terms: readonly string[];
	labelExemptions?: readonly string[];
	spanExemptions?: readonly string[];
	checkGlutenLabels?: boolean;
};

const TREE_NUT_TERMS = [
	'tree nut',
	'nut',
	'nut butter',
	'nut milk',
	'pesto',
	'almond',
	'walnut',
	'pecan',
	'cashew',
	'pistachio',
	'hazelnut',
	'filbert',
	'macadamia',
	'pine nut',
	'pinoli',
	'pignoli',
	'brazil nut',
	'chestnut',
	'praline',
	'marzipan',
	'gianduja',
	'nougat',
	'frangipane',
	'nutella'
] as const;

const NUT_SPAN_EXEMPTIONS = [
	'water chestnut',
	'tiger nut',
	'tigernut',
	'butternut',
	'coconut',
	'nutmeg',
	'doughnut',
	'donut',
	'breadnut',
	'chufa'
] as const;

const PEANUT_TERMS = [
	'peanut',
	'groundnut',
	'arachis',
	'goober',
	'satay',
	'sate',
	'pad thai',
	'pad thai sauce',
	'kung pao',
	'kare kare'
] as const;

const ALLERGEN_EXPANSIONS: Record<string, AllergenExpansion> = {
	soy: {
		terms: [
			'soy',
			'soya',
			'soybean',
			'tofu',
			'edamame',
			'tempeh',
			'miso',
			'tamari',
			'shoyu',
			'natto',
			'teriyaki sauce',
			'hoisin sauce',
			'textured vegetable protein',
			'tvp'
		],
		labelExemptions: ['soy free']
	},
	sesame: {
		terms: [
			'sesame',
			'tahini',
			'tahina',
			'halva',
			'halvah',
			'gomashio',
			'gomasio',
			'hummus',
			'houmous',
			'baba ganoush',
			'baba ghanoush',
			'zaatar',
			'za atar'
		],
		labelExemptions: ['sesame free']
	},
	peanut: {
		terms: PEANUT_TERMS,
		labelExemptions: ['peanut free', 'nut free']
	},
	nut: {
		terms: [...TREE_NUT_TERMS, ...PEANUT_TERMS],
		labelExemptions: ['nut free', 'peanut free', 'tree nut free'],
		spanExemptions: NUT_SPAN_EXEMPTIONS
	},
	'tree nut': {
		terms: TREE_NUT_TERMS,
		labelExemptions: ['tree nut free', 'nut free'],
		spanExemptions: [...NUT_SPAN_EXEMPTIONS, 'peanut butter', 'peanut oil', 'peanut']
	},
	seafood: {
		terms: CATEGORY_RULES.seafood.terms,
		labelExemptions: CATEGORY_RULES.seafood.labelExemptions,
		spanExemptions: CATEGORY_RULES.seafood.spanExemptions
	},
	shellfish: {
		terms: SHELLFISH_TERMS,
		labelExemptions: ['vegan', 'plant based', 'shellfish free', 'seafood free'],
		spanExemptions: [
			'vegan oyster sauce',
			'oyster mushroom',
			'king oyster',
			'lobster mushroom',
			'crabapple',
			'oyster plant'
		]
	},
	fish: {
		terms: FISH_TERMS,
		labelExemptions: ['vegan', 'plant based', 'fish free', 'seafood free'],
		spanExemptions: ['vegan fish sauce', 'vegan worcestershire', 'solely']
	},
	dairy: {
		terms: CATEGORY_RULES.dairy.terms,
		labelExemptions: CATEGORY_RULES.dairy.labelExemptions,
		spanExemptions: CATEGORY_RULES.dairy.spanExemptions
	},
	egg: {
		terms: CATEGORY_RULES.egg.terms,
		labelExemptions: CATEGORY_RULES.egg.labelExemptions,
		spanExemptions: CATEGORY_RULES.egg.spanExemptions
	},
	wheat: {
		terms: CATEGORY_RULES.gluten.terms,
		labelExemptions: ['wheat free', 'gluten free', 'gf'],
		spanExemptions: CATEGORY_RULES.gluten.spanExemptions,
		checkGlutenLabels: true
	},
	gluten: {
		terms: CATEGORY_RULES.gluten.terms,
		labelExemptions: CATEGORY_RULES.gluten.labelExemptions,
		spanExemptions: CATEGORY_RULES.gluten.spanExemptions,
		checkGlutenLabels: true
	},
	corn: {
		terms: [
			'corn',
			'maize',
			'cornstarch',
			'cornmeal',
			'corn flour',
			'polenta',
			'grits',
			'hominy',
			'masa harina',
			'corn tortilla',
			'corn syrup',
			'popcorn'
		],
		labelExemptions: ['corn free'],
		spanExemptions: ['peppercorn', 'corned beef', 'cornish hen', 'acorn squash']
	},
	nightshade: {
		terms: [
			'tomato',
			'tomatillo',
			'potato',
			'eggplant',
			'aubergine',
			'bell pepper',
			'chili',
			'chile',
			'jalapeno',
			'habanero',
			'serrano',
			'cayenne',
			'paprika',
			'chipotle',
			'goji'
		],
		labelExemptions: ['nightshade free'],
		spanExemptions: ['sweet potato', 'black pepper', 'white pepper', 'sichuan pepper', 'peppercorn']
	},
	allium: {
		terms: ['onion', 'garlic', 'shallot', 'scallion', 'leek', 'chive', 'ramps'],
		labelExemptions: ['allium free']
	},
	sulfite: {
		terms: ['sulfite', 'sulphite', 'wine', 'vinegar', 'molasses'],
		labelExemptions: ['sulfite free', 'sulphite free', 'unsulfured', 'unsulphured']
	},
	mustard: {
		terms: ['mustard', 'dijon'],
		labelExemptions: ['mustard free']
	},
	lupin: {
		terms: ['lupin', 'lupine', 'lupini'],
		labelExemptions: ['lupin free']
	},
	celery: {
		terms: ['celery', 'celeriac', 'celery seed', 'celery salt'],
		labelExemptions: ['celery free']
	},
	meat: {
		terms: CATEGORY_RULES.meat.terms,
		labelExemptions: CATEGORY_RULES.meat.labelExemptions,
		spanExemptions: CATEGORY_RULES.meat.spanExemptions
	},
	poultry: {
		terms: CATEGORY_RULES.poultry.terms,
		labelExemptions: CATEGORY_RULES.poultry.labelExemptions,
		spanExemptions: CATEGORY_RULES.poultry.spanExemptions
	}
};

const ALLERGEN_SYNONYMS: Record<string, string> = {
	celiac: 'gluten',
	coeliac: 'gluten',
	lactose: 'dairy',
	milk: 'dairy',
	casein: 'dairy',
	caseinate: 'dairy',
	whey: 'dairy',
	lactalbumin: 'dairy',
	lactoglobulin: 'dairy',
	crustacean: 'shellfish',
	mollusc: 'shellfish',
	mollusk: 'shellfish',
	bivalve: 'shellfish',
	cephalopod: 'shellfish',
	soya: 'soy',
	soybean: 'soy',
	groundnut: 'peanut',
	arachis: 'peanut',
	goober: 'peanut',
	treenut: 'tree nut',
	albumen: 'egg',
	albumin: 'egg',
	sulphite: 'sulfite',
	aubergine: 'eggplant',
	courgette: 'zucchini',
	coriander: 'cilantro',
	garbanzo: 'chickpea',
	prawns: 'prawn'
};

const PHRASE_SYNONYMS: Record<string, string> = {
	'tree nut': 'tree nut',
	'shell fish': 'shellfish',
	'sea food': 'seafood',
	'alpha gal': 'meat',
	'celiac sprue': 'gluten',
	'wheat gluten': 'gluten',
	'gluten grain': 'gluten',
	'cow milk': 'dairy',
	'cows milk': 'dairy',
	'goat milk': 'dairy',
	'sheep milk': 'dairy',
	'buffalo milk': 'dairy',
	'milk derivative': 'dairy',
	'milk protein': 'dairy',
	'milk solid': 'dairy',
	'sodium caseinate': 'dairy',
	'calcium caseinate': 'dairy',
	'potassium caseinate': 'dairy',
	'ammonium caseinate': 'dairy',
	'magnesium caseinate': 'dairy',
	'mustard seed': 'mustard',
	'mustard oil': 'mustard',
	'sesame seed': 'sesame',
	'sesame oil': 'sesame',
	'sesame paste': 'sesame',
	'peanut butter': 'peanut',
	'peanut oil': 'peanut',
	'peanut flour': 'peanut',
	'peanut sauce': 'peanut',
	'almond butter': 'almond',
	'almond milk': 'almond',
	'almond flour': 'almond',
	'almond extract': 'almond',
	'cashew butter': 'cashew',
	'cashew milk': 'cashew',
	'cashew cream': 'cashew',
	'walnut oil': 'walnut',
	'hazelnut butter': 'hazelnut',
	'egg white': 'egg',
	'egg yolk': 'egg'
};

const KNOWN_MULTIWORD_ALLERGENS = new Set([
	'tree nut',
	'pine nut',
	'brazil nut',
	'bell pepper',
	'black pepper',
	'white pepper',
	'chili pepper',
	'cayenne pepper',
	'hot pepper',
	'sweet potato',
	'green bean',
	'string bean',
	'fava bean',
	'kidney bean',
	'black bean',
	'pinto bean',
	'lima bean',
	'soy sauce',
	'fish sauce',
	'oyster sauce',
	'worcestershire sauce',
	'passion fruit',
	'dragon fruit',
	'star fruit',
	'star anise',
	'brussels sprout',
	'bok choy',
	'spring onion',
	'green onion',
	'sunflower seed',
	'pumpkin seed',
	'poppy seed',
	'celery seed',
	'fennel seed',
	'chia seed',
	'flax seed',
	'hemp seed',
	'monosodium glutamate'
]);

const ALLERGY_STOPWORDS = new Set([
	'i',
	'im',
	'ive',
	'id',
	'am',
	'is',
	'isnt',
	'are',
	'arent',
	'was',
	'wasnt',
	'were',
	'werent',
	'be',
	'been',
	'being',
	'me',
	'my',
	'mine',
	'myself',
	'we',
	'us',
	'our',
	'youre',
	'theyre',
	'it',
	'its',
	'that',
	'this',
	'these',
	'those',
	'what',
	'which',
	'who',
	'where',
	'when',
	'there',
	'here',
	'have',
	'havent',
	'has',
	'hasnt',
	'had',
	'hadnt',
	'having',
	'do',
	'does',
	'did',
	'dont',
	'doesnt',
	'didnt',
	'cant',
	'cannot',
	'can',
	'could',
	'couldnt',
	'will',
	'wont',
	'would',
	'wouldnt',
	'must',
	'mustnt',
	'should',
	'shouldnt',
	'not',
	'no',
	'non',
	'never',
	'without',
	'avoid',
	'avoiding',
	'avoids',
	'exclude',
	'excluding',
	'excludes',
	'skip',
	'hold',
	'omit',
	'free',
	'of',
	'from',
	'to',
	'for',
	'with',
	'in',
	'on',
	'at',
	'by',
	'as',
	'the',
	'a',
	'an',
	'any',
	'all',
	'some',
	'eat',
	'eating',
	'consume',
	'consuming',
	'tolerate',
	'digest',
	'allergic',
	'allergy',
	'allergies',
	'intolerant',
	'intolerance',
	'intolerances',
	'sensitive',
	'sensitivity',
	'sensitivities',
	'severe',
	'severely',
	'mild',
	'mildly',
	'moderate',
	'moderately',
	'slight',
	'slightly',
	'acute',
	'chronic',
	'deadly',
	'fatal',
	'life',
	'threatening',
	'anaphylactic',
	'anaphylaxis',
	'reaction',
	'reactions',
	'disease',
	'syndrome',
	'disorder',
	'condition',
	'issue',
	'issues',
	'strict',
	'strictly',
	'very',
	'extremely',
	'highly',
	'really',
	'super',
	'only',
	'also',
	'especially',
	'including',
	'like',
	'such',
	'please',
	'thanks',
	'thank',
	'you',
	'trace',
	'traces',
	'cross',
	'contact',
	'contamination',
	'symptom',
	'symptoms',
	'if',
	'because',
	'since',
	'due',
	'about',
	'into',
	'over',
	'under',
	'after',
	'before',
	'contain',
	'contains',
	'containing',
	'diagnosed',
	'medical'
]);

const SECONDARY_MODIFIER_WORDS = new Set([
	'food',
	'diet',
	'dietary',
	'ingredient',
	'item',
	'dish',
	'meal',
	'recipe',
	'fresh',
	'raw',
	'dried',
	'dry',
	'roasted',
	'toasted',
	'cooked',
	'fried',
	'baked',
	'steamed',
	'ground',
	'whole',
	'crushed',
	'chopped',
	'minced',
	'sliced',
	'diced',
	'grated',
	'shredded',
	'powder',
	'powdered',
	'extract',
	'product',
	'protein',
	'derived',
	'based',
	'react',
	'reacted',
	'badly',
	'bad',
	'sick',
	'ill',
	'make',
	'give',
	'gave',
	'hive',
	'rash'
]);

const TRAILING_FORM_WORDS = new Set(['seed', 'oil', 'paste', 'leaf', 'flake']);

const KNOWN_CULINARY_TERMS: Set<string> = (() => {
	const set = new Set<string>([
		...Object.keys(ALLERGEN_EXPANSIONS),
		...Object.keys(ALLERGEN_SYNONYMS),
		...Object.values(ALLERGEN_SYNONYMS),
		...Object.keys(PHRASE_SYNONYMS),
		...KNOWN_MULTIWORD_ALLERGENS,
		'pea',
		'carrot',
		'onion',
		'shallot',
		'scallion',
		'leek',
		'chive',
		'garlic',
		'ginger',
		'turmeric',
		'galangal',
		'celery',
		'celeriac',
		'fennel',
		'radish',
		'daikon',
		'turnip',
		'parsnip',
		'rutabaga',
		'beet',
		'beetroot',
		'asparagus',
		'artichoke',
		'okra',
		'broccoli',
		'cauliflower',
		'cabbage',
		'kale',
		'spinach',
		'chard',
		'arugula',
		'rocket',
		'lettuce',
		'romaine',
		'endive',
		'radicchio',
		'watercress',
		'cucumber',
		'zucchini',
		'squash',
		'pumpkin',
		'eggplant',
		'tomato',
		'tomatillo',
		'pepper',
		'capsicum',
		'jalapeno',
		'habanero',
		'serrano',
		'poblano',
		'chipotle',
		'cayenne',
		'paprika',
		'chili',
		'chile',
		'mushroom',
		'truffle',
		'avocado',
		'olive',
		'caper',
		'pickle',
		'apple',
		'pear',
		'quince',
		'peach',
		'nectarine',
		'plum',
		'apricot',
		'cherry',
		'berry',
		'strawberry',
		'blueberry',
		'raspberry',
		'blackberry',
		'cranberry',
		'gooseberry',
		'currant',
		'grape',
		'raisin',
		'fig',
		'date',
		'prune',
		'citrus',
		'lemon',
		'lime',
		'orange',
		'grapefruit',
		'tangerine',
		'mandarin',
		'clementine',
		'yuzu',
		'kumquat',
		'banana',
		'plantain',
		'mango',
		'pineapple',
		'papaya',
		'kiwi',
		'guava',
		'lychee',
		'passionfruit',
		'pomegranate',
		'persimmon',
		'melon',
		'watermelon',
		'cantaloupe',
		'honeydew',
		'rhubarb',
		'coconut',
		'jackfruit',
		'durian',
		'cilantro',
		'coriander',
		'parsley',
		'basil',
		'mint',
		'peppermint',
		'spearmint',
		'dill',
		'oregano',
		'thyme',
		'rosemary',
		'sage',
		'tarragon',
		'marjoram',
		'bay',
		'lemongrass',
		'lavender',
		'cinnamon',
		'nutmeg',
		'mace',
		'clove',
		'allspice',
		'cardamom',
		'cumin',
		'caraway',
		'anise',
		'fenugreek',
		'sumac',
		'saffron',
		'vanilla',
		'cocoa',
		'cacao',
		'chocolate',
		'coffee',
		'caffeine',
		'tea',
		'matcha',
		'alcohol',
		'wine',
		'beer',
		'vinegar',
		'yeast',
		'msg',
		'salt',
		'sugar',
		'stevia',
		'erythritol',
		'xylitol',
		'aspartame',
		'sucralose',
		'sunflower',
		'pepita',
		'poppy',
		'chia',
		'flax',
		'flaxseed',
		'linseed',
		'hemp',
		'buckwheat',
		'quinoa',
		'amaranth',
		'millet',
		'sorghum',
		'teff',
		'oat',
		'oats',
		'rice',
		'corn',
		'maize',
		'lentil',
		'chickpea',
		'bean',
		'soba',
		'seaweed',
		'nori',
		'kombu',
		'wakame'
	]);
	const addIndexedTerm = (term: string, includeFoldedPhrase: boolean) => {
		if (includeFoldedPhrase) set.add(foldAscii(term));
		for (const word of wordTokens(term)) {
			if (word.length >= 3) set.add(word);
		}
	};
	for (const rule of Object.values(CATEGORY_RULES)) {
		for (const term of rule.terms) addIndexedTerm(term, true);
	}
	for (const expansion of Object.values(ALLERGEN_EXPANSIONS)) {
		for (const term of expansion.terms) addIndexedTerm(term, true);
	}
	for (const seed of seedRecipes) {
		for (const item of seed.ingredients) addIndexedTerm(item.name, false);
	}
	return set;
})();

const EXPLICIT_NONE_MARKERS = new Set(['no', 'none', 'nil', 'nothing', 'na', 'anything']);
const GENERIC_NONE_WORDS = new Set([
	...ALLERGY_STOPWORDS,
	'none',
	'nil',
	'nothing',
	'na',
	'known',
	'food',
	'dietary',
	'anything'
]);

function isExplicitNoneEntry(value: string): boolean {
	const cleaned = foldAscii(value).replace(/^[.!?()[\]"'•\-–—:\s]+|[.!?()[\]"'•\-–—:\s]+$/g, '');
	if (NONE_ALLERGY_ALIASES.has(cleaned)) return true;
	const words = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
	if (NONE_ALLERGY_ALIASES.has(words.join(' '))) return true;
	const singularWords = words.map(singularizeWord);
	if (
		singularWords.length > 0 &&
		singularWords.some((word) => EXPLICIT_NONE_MARKERS.has(word)) &&
		singularWords.every((word) => GENERIC_NONE_WORDS.has(word))
	) {
		return true;
	}
	return false;
}

function resolveKnownMultiwordAllergen(phrase: string): string | undefined {
	if (PHRASE_SYNONYMS[phrase]) return PHRASE_SYNONYMS[phrase];
	if (KNOWN_MULTIWORD_ALLERGENS.has(phrase)) return phrase;
	return undefined;
}

function parseClauseTokens(clause: string): string[] {
	const rawWords = wordTokens(clause);
	if (!rawWords.length) return [];
	const contentWords = rawWords.filter((word) => !ALLERGY_STOPWORDS.has(word));
	if (!contentWords.length) return [];

	const rawJoined = contentWords.join(' ');
	if (NONE_ALLERGY_ALIASES.has(rawJoined)) return [];
	const rawPhrase = resolveKnownMultiwordAllergen(rawJoined);
	if (rawPhrase) return [rawPhrase];

	let filtered = contentWords.filter((word) => !SECONDARY_MODIFIER_WORDS.has(word));
	if (!filtered.length) filtered = contentWords;

	const filteredPhrase = resolveKnownMultiwordAllergen(filtered.join(' '));
	if (filteredPhrase) return [filteredPhrase];

	const mapped: string[] = [];
	let index = 0;
	while (index < filtered.length) {
		if (index + 1 < filtered.length) {
			const twoWord = resolveKnownMultiwordAllergen(`${filtered[index]} ${filtered[index + 1]}`);
			if (twoWord) {
				mapped.push(twoWord);
				index += 2;
				continue;
			}
			if (
				TRAILING_FORM_WORDS.has(filtered[index + 1]) &&
				(ALLERGEN_SYNONYMS[filtered[index]] ||
					ALLERGEN_EXPANSIONS[filtered[index]] ||
					KNOWN_CULINARY_TERMS.has(filtered[index]))
			) {
				mapped.push(ALLERGEN_SYNONYMS[filtered[index]] ?? filtered[index]);
				index += 2;
				continue;
			}
		}
		const word = filtered[index];
		const canonical = ALLERGEN_SYNONYMS[word] ?? word;
		if (!NONE_ALLERGY_ALIASES.has(canonical)) {
			mapped.push(canonical);
		}
		index += 1;
	}
	return mapped;
}

function parseAllergyInput(value: string | undefined | null): {
	allergens: string[];
	emptyStopwordSegments: string[];
} {
	const raw = typeof value === 'string' ? value.trim() : '';
	if (!raw || isExplicitNoneEntry(raw)) {
		return { allergens: [], emptyStopwordSegments: [] };
	}

	const primarySegments = raw.split(/[,;\r\n/|•&]+/);
	const segments: string[] = [];
	for (const piece of primarySegments) {
		for (const part of piece.split(/\s+\b(?:and|or|plus|nor)\b\s+/i)) {
			const trimmed = part.trim();
			if (trimmed) segments.push(trimmed);
		}
	}

	const seen = new Set<string>();
	const allergens: string[] = [];
	const emptyStopwordSegments: string[] = [];

	for (const segment of segments) {
		if (isExplicitNoneEntry(segment)) continue;
		const subClauses = segment
			.split(/[()[\]]+/)
			.map((sub) => sub.trim())
			.filter(Boolean);
		let segmentProducedToken = false;
		for (const clause of subClauses) {
			if (isExplicitNoneEntry(clause)) {
				segmentProducedToken = true;
				continue;
			}
			const tokens = parseClauseTokens(clause);
			if (tokens.length > 0) {
				segmentProducedToken = true;
				for (const token of tokens) {
					if (token && !seen.has(token)) {
						seen.add(token);
						allergens.push(token);
					}
				}
			}
		}
		if (!segmentProducedToken) {
			emptyStopwordSegments.push(segment);
		}
	}

	return { allergens, emptyStopwordSegments };
}

/** Parse full free-text allergies (never truncated) across delimiters, parentheticals, stopwords, and synonyms. */
export function parseAllergies(value: string | undefined | null): string[] {
	return parseAllergyInput(value).allergens;
}

type CompiledScopedModifier = {
	label: ParsedPhrase;
	domainPhrases: readonly ParsedPhrase[];
};

const CLAUSE_CONNECTOR_WORDS = new Set([
	'and',
	'or',
	'with',
	'plus',
	'in',
	'on',
	'over',
	'under',
	'into',
	'onto',
	'contains',
	'containing',
	'contain',
	'includes',
	'including',
	'include'
]);

const QUALIFIER_DISQUALIFIERS = new Set([
	'optional',
	'option',
	'or',
	'if',
	'desired',
	'needed',
	'preferred',
	'substitute',
	'sub',
	'swap',
	'instead',
	'contain',
	'contains',
	'containing',
	'include',
	'includes',
	'including',
	'may',
	'trace',
	'traces',
	'shared',
	'facility',
	'equipment',
	'with',
	'not',
	'non'
]);

const STANDALONE_QUALIFIER_IGNORE = new Set([
	'certified',
	'100',
	'percent',
	'strictly',
	'verified',
	'guaranteed',
	'pure',
	'completely',
	'fully',
	'and'
]);

const SINGLE_WORD_EXEMPTION_QUALIFIERS = new Set([
	'gf',
	'vegan',
	'vegetarian',
	'nondairy',
	'meatless',
	'unsulfured',
	'unsulphured',
	'keto'
]);

const COORDINATED_FREE_LABELS = new Set([
	'gluten',
	'wheat',
	'grain',
	'dairy',
	'milk',
	'soy',
	'soya',
	'egg',
	'eggs',
	'nut',
	'nuts',
	'peanut',
	'peanuts',
	'sesame',
	'shellfish',
	'fish',
	'seafood',
	'corn',
	'meat',
	'poultry',
	'chicken',
	'honey',
	'sugar',
	'sulfite',
	'sulphite',
	'mustard',
	'lupin',
	'celery',
	'allium',
	'nightshade'
]);

const GENERIC_PRODUCT_HEAD_WORDS = new Set([
	'cheese',
	'milk',
	'cream',
	'yogurt',
	'yoghurt',
	'butter',
	'custard',
	'curd',
	'mayo',
	'mayonnaise',
	'aioli',
	'sauce',
	'broth',
	'stock',
	'paste',
	'oil',
	'extract',
	'powder',
	'flour',
	'meal',
	'starch',
	'bran',
	'oat',
	'oats',
	'bread',
	'bun',
	'roll',
	'loaf',
	'dough',
	'pastry',
	'crust',
	'shell',
	'cake',
	'cupcake',
	'cookie',
	'cracker',
	'wafer',
	'noodle',
	'pasta',
	'dumpling',
	'gyoza',
	'wonton',
	'pancake',
	'waffle',
	'crepe',
	'wrap',
	'tortilla',
	'flatbread',
	'muffin',
	'biscuit',
	'scone',
	'pretzel',
	'bagel',
	'croissant',
	'cereal',
	'muesli',
	'granola',
	'sausage',
	'mince',
	'jerky',
	'meatball',
	'meatloaf',
	'hotdog',
	'patty',
	'burger',
	'nugget',
	'tender',
	'strip',
	'crumb',
	'breadcrumb'
]);

function compilePhraseList(phrases: readonly string[]): ParsedPhrase[] {
	const seen = new Set<string>();
	const compiled: ParsedPhrase[] = [];
	for (const phrase of phrases) {
		const parsed = phraseTokens(phrase);
		if (!parsed.raw.length) continue;
		const key = parsed.raw.join(' ');
		if (seen.has(key)) continue;
		seen.add(key);
		compiled.push(parsed);
	}
	compiled.sort((a, b) => b.raw.length - a.raw.length);
	return compiled;
}

const CHICKEN_DOMAIN_TERMS = ['chicken', 'hen', 'cornish hen', 'chicken broth', 'chicken stock'];
const SUGAR_CARB_TERMS = ['sugar', 'maple syrup', 'honey', 'agave', 'molasses', 'corn syrup'];
const GLUTEN_ALL_TERMS = [
	...CATEGORY_RULES.gluten.terms,
	...GLUTEN_LABEL_CHECK_RULES.flatMap((rule) => rule.terms)
];
const MEAT_AND_POULTRY_TERMS = [
	...CATEGORY_RULES.meat.terms,
	...CATEGORY_RULES.poultry.terms,
	'turkey bacon',
	'beef bacon'
];
const MEAT_POULTRY_SEAFOOD_TERMS = [...MEAT_AND_POULTRY_TERMS, ...CATEGORY_RULES.seafood.terms];
const UNNEGATABLE_MILK_DERIVATIVES = new Set<string>([
	'whey',
	'casein',
	'caseinate',
	'lactalbumin',
	'lactoglobulin',
	'lactose'
]);
const NEGATABLE_DAIRY_TERMS = CATEGORY_RULES.dairy.terms.filter(
	(term) => !UNNEGATABLE_MILK_DERIVATIVES.has(term)
);
const ANIMAL_PRODUCT_TERMS = [
	...MEAT_POULTRY_SEAFOOD_TERMS,
	...CATEGORY_RULES.dairy.terms,
	...CATEGORY_RULES.egg.terms,
	...CATEGORY_RULES.honey.terms
];
const NEGATABLE_ANIMAL_PRODUCT_TERMS = [
	...MEAT_POULTRY_SEAFOOD_TERMS,
	...NEGATABLE_DAIRY_TERMS,
	...CATEGORY_RULES.egg.terms,
	...CATEGORY_RULES.honey.terms
];

const ANIMAL_TERM_LOOKUP = new Set<string>(
	ANIMAL_PRODUCT_TERMS.flatMap((term) => {
		const { raw, singular } = phraseTokens(term);
		return [raw.join(' '), singular.join(' ')];
	})
);

const MODIFIER_DOMAIN_PHRASES: Record<string, readonly ParsedPhrase[]> = (() => {
	const rawDomains: Record<string, readonly string[]> = {
		vegan: NEGATABLE_ANIMAL_PRODUCT_TERMS,
		vegetarian: MEAT_POULTRY_SEAFOOD_TERMS,
		'plant based': NEGATABLE_ANIMAL_PRODUCT_TERMS,
		meatless: MEAT_AND_POULTRY_TERMS,
		'meat free': MEAT_AND_POULTRY_TERMS,
		beyond: MEAT_AND_POULTRY_TERMS,
		impossible: MEAT_AND_POULTRY_TERMS,
		'poultry free': CATEGORY_RULES.poultry.terms,
		'chicken free': CHICKEN_DOMAIN_TERMS,
		'seafood free': CATEGORY_RULES.seafood.terms,
		'fish free': FISH_TERMS,
		'shellfish free': SHELLFISH_TERMS,
		'dairy free': NEGATABLE_DAIRY_TERMS,
		'non dairy': NEGATABLE_DAIRY_TERMS,
		nondairy: NEGATABLE_DAIRY_TERMS,
		'milk free': NEGATABLE_DAIRY_TERMS,
		'egg free': CATEGORY_RULES.egg.terms,
		'honey free': CATEGORY_RULES.honey.terms,
		'gluten free': GLUTEN_ALL_TERMS,
		gf: GLUTEN_ALL_TERMS,
		'wheat free': GLUTEN_ALL_TERMS,
		'grain free': [...GLUTEN_ALL_TERMS, ...CATEGORY_RULES.carb.terms, 'grain', 'whole grain'],
		'low carb': [...CATEGORY_RULES.carb.terms, 'high carb', 'whole grain', 'grain'],
		keto: [...CATEGORY_RULES.carb.terms, 'high carb', 'whole grain', 'grain'],
		'sugar free': SUGAR_CARB_TERMS,
		'soy free': ALLERGEN_EXPANSIONS.soy.terms,
		'soya free': ALLERGEN_EXPANSIONS.soy.terms,
		'sesame free': ALLERGEN_EXPANSIONS.sesame.terms,
		'peanut free': PEANUT_TERMS,
		'nut free': [...TREE_NUT_TERMS, ...PEANUT_TERMS],
		'tree nut free': TREE_NUT_TERMS,
		'corn free': ALLERGEN_EXPANSIONS.corn.terms,
		'nightshade free': ['nightshade', ...ALLERGEN_EXPANSIONS.nightshade.terms],
		'allium free': ['allium', ...ALLERGEN_EXPANSIONS.allium.terms],
		'sulfite free': ALLERGEN_EXPANSIONS.sulfite.terms,
		'sulphite free': ALLERGEN_EXPANSIONS.sulfite.terms,
		unsulfured: ALLERGEN_EXPANSIONS.sulfite.terms,
		unsulphured: ALLERGEN_EXPANSIONS.sulfite.terms,
		'mustard free': ALLERGEN_EXPANSIONS.mustard.terms,
		'lupin free': ALLERGEN_EXPANSIONS.lupin.terms,
		'celery free': ALLERGEN_EXPANSIONS.celery.terms
	};
	const compiled: Record<string, readonly ParsedPhrase[]> = {};
	for (const [key, terms] of Object.entries(rawDomains)) {
		compiled[key] = compilePhraseList(terms);
	}
	return compiled;
})();

function compileScopedModifiers(
	labels: readonly string[],
	fallbackDomain: readonly ParsedPhrase[]
): CompiledScopedModifier[] {
	const seen = new Set<string>();
	const out: CompiledScopedModifier[] = [];
	for (const rawLabel of labels) {
		const label = phraseTokens(rawLabel);
		if (!label.raw.length) continue;
		const key = label.raw.join(' ');
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			label,
			domainPhrases: MODIFIER_DOMAIN_PHRASES[key] ?? fallbackDomain
		});
	}
	out.sort((a, b) => b.label.raw.length - a.label.raw.length);
	return out;
}

function matchExemptionQualifierAt(
	words: readonly string[],
	index: number,
	options: {
		allowLowCarb: boolean;
		rejectDisqualifiers: boolean;
		preferFreeSuffix?: boolean;
	}
): number {
	const word = words[index];
	if (word === 'non' && words[index + 1] === 'dairy') return 2;
	if (word === 'plant' && words[index + 1] === 'based') return 2;
	if (options.allowLowCarb && word === 'low' && words[index + 1] === 'carb') return 2;
	if (!options.preferFreeSuffix && SINGLE_WORD_EXEMPTION_QUALIFIERS.has(word)) return 1;
	if (
		index + 2 < words.length &&
		words[index + 2] === 'free' &&
		word === 'tree' &&
		(words[index + 1] === 'nut' || words[index + 1] === 'nuts')
	) {
		return 3;
	}
	if (
		index + 1 < words.length &&
		words[index + 1] === 'free' &&
		(!options.rejectDisqualifiers || !QUALIFIER_DISQUALIFIERS.has(word))
	) {
		return 2;
	}
	if (options.preferFreeSuffix && SINGLE_WORD_EXEMPTION_QUALIFIERS.has(word)) return 1;
	return 0;
}

function isPureExemptionQualifier(segment: string): boolean {
	const words = foldAscii(segment)
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
	if (!words.length) return false;
	let matchedLabel = false;
	let index = 0;
	while (index < words.length) {
		if (STANDALONE_QUALIFIER_IGNORE.has(words[index])) {
			index += 1;
			continue;
		}
		const qualifierLen = matchExemptionQualifierAt(words, index, {
			allowLowCarb: true,
			rejectDisqualifiers: true
		});
		if (qualifierLen > 0) {
			matchedLabel = true;
			index += qualifierLen;
			continue;
		}
		return false;
	}
	return matchedLabel;
}

function normalizeHyphenatedConnectors(segment: string): string {
	const rawTokens = segment.split(/\s+/).filter(Boolean);
	const normalizedTokens: string[] = [];
	for (const token of rawTokens) {
		if (!token.includes('-')) {
			normalizedTokens.push(token);
			continue;
		}
		const parts = token.split('-').filter(Boolean);
		if (!parts.some((part) => CLAUSE_CONNECTOR_WORDS.has(part.replace(/[^a-z0-9]/g, '')))) {
			normalizedTokens.push(token);
			continue;
		}
		let bucket: string[] = [];
		for (const part of parts) {
			const cleanPart = part.replace(/[^a-z0-9]/g, '');
			if (CLAUSE_CONNECTOR_WORDS.has(cleanPart)) {
				if (bucket.length) {
					normalizedTokens.push(bucket.join('-'));
					bucket = [];
				}
				normalizedTokens.push(cleanPart);
			} else {
				bucket.push(part);
			}
		}
		if (bucket.length) normalizedTokens.push(bucket.join('-'));
	}
	return normalizedTokens.join(' ');
}

function readCoordinatedFreeSubject(
	tokens: readonly string[],
	startIndex: number
): { label: string; length: number } | null {
	const first = (tokens[startIndex] ?? '').replace(/[^a-z0-9-]/g, '');
	if (!first) return null;
	if (first === 'tree-nut' || first === 'tree-nuts') {
		return { label: 'tree nut', length: 1 };
	}
	const firstPlain = first.replace(/-/g, '');
	const secondPlain = (tokens[startIndex + 1] ?? '').replace(/[^a-z0-9]/g, '');
	if (firstPlain === 'tree' && (secondPlain === 'nut' || secondPlain === 'nuts')) {
		return { label: 'tree nut', length: 2 };
	}
	if (COORDINATED_FREE_LABELS.has(firstPlain) && !first.includes('-')) {
		return { label: firstPlain, length: 1 };
	}
	return null;
}

function expandCoordinatedFreeLabels(text: string): string {
	const tokens = text.split(/\s+/).filter(Boolean);
	if (tokens.length < 3) return text;
	const out: string[] = [];
	let index = 0;
	while (index < tokens.length) {
		const left = readCoordinatedFreeSubject(tokens, index);
		const connector = tokens[index + (left?.length ?? 0)];
		if (left && (connector === 'and' || connector === 'or')) {
			const rightStart = index + left.length + 1;
			const rightRaw = tokens[rightStart] ?? '';
			if (rightRaw.endsWith('-free')) {
				const stem = rightRaw.slice(0, -5);
				if (stem === 'tree-nut' || stem === 'tree-nuts') {
					out.push(`${left.label} free`, 'tree nut free');
					index = rightStart + 1;
					continue;
				}
				if (COORDINATED_FREE_LABELS.has(stem)) {
					out.push(`${left.label} free`, `${stem} free`);
					index = rightStart + 1;
					continue;
				}
			}
			const right = readCoordinatedFreeSubject(tokens, rightStart);
			const afterRight = (tokens[rightStart + (right?.length ?? 0)] ?? '').replace(
				/[^a-z0-9]/g,
				''
			);
			if (right && afterRight === 'free') {
				out.push(`${left.label} free`, `${right.label} free`);
				index = rightStart + right.length + 1;
				continue;
			}
		}
		out.push(tokens[index]);
		index += 1;
	}
	return out.join(' ');
}

function splitConnectorClauses(segment: string): string[] {
	const expanded = expandCoordinatedFreeLabels(normalizeHyphenatedConnectors(segment));
	const rawParts = expanded.split(/\s+/).filter(Boolean);
	if (!rawParts.length) return [];
	const clauses: string[] = [];
	let current: string[] = [];
	for (const part of rawParts) {
		const alpha = part.replace(/[^a-z0-9-]/g, '');
		const plain = alpha.replace(/-/g, '');
		if (!alpha.includes('-') && CLAUSE_CONNECTOR_WORDS.has(plain)) {
			if (current.length) {
				clauses.push(current.join(' '));
				current = [];
			}
		} else {
			current.push(part);
		}
	}
	if (current.length) clauses.push(current.join(' '));
	return clauses.map((clause) => clause.replace(/\bhalfandhalf\b/g, 'half and half'));
}

function extractParentheticalParts(part: string): {
	mainText: string;
	pureQualifiers: string[];
	extraSegments: string[];
} {
	let mainText = '';
	const pureQualifiers: string[] = [];
	const extraSegments: string[] = [];
	let index = 0;
	while (index < part.length) {
		const ch = part[index];
		if (ch === '(' || ch === '[') {
			const closeChar = ch === '(' ? ')' : ']';
			let end = index + 1;
			while (end < part.length && part[end] !== closeChar) end += 1;
			const inner = part.slice(index + 1, end).trim();
			if (inner) {
				if (isPureExemptionQualifier(inner)) {
					pureQualifiers.push(inner);
				} else {
					extraSegments.push(inner);
				}
			}
			mainText += ' ';
			index = end < part.length ? end + 1 : part.length;
		} else {
			mainText += ch;
			index += 1;
		}
	}
	return { mainText: mainText.trim(), pureQualifiers, extraSegments };
}

function splitIntoScopedClauses(rawText: string): string[] {
	const protectedText = foldAscii(rawText).replace(/\bhalf[\s-]+and[\s-]+half\b/g, 'halfandhalf');
	if (!protectedText) return [];
	const majorBlocks = protectedText
		.split(/[;\r\n/|•&+]+/)
		.map((block) => block.trim())
		.filter(Boolean);
	const allClauses: string[] = [];
	for (const block of majorBlocks) {
		const commaParts = block
			.split(',')
			.map((piece) => piece.trim())
			.filter(Boolean);
		const blockClauses: string[] = [];
		let pendingPrefixQualifier = '';
		for (const commaPart of commaParts) {
			if (isPureExemptionQualifier(commaPart)) {
				if (blockClauses.length > 0) {
					blockClauses[blockClauses.length - 1] =
						`${commaPart} ${blockClauses[blockClauses.length - 1]}`;
				} else {
					pendingPrefixQualifier = pendingPrefixQualifier
						? `${pendingPrefixQualifier} ${commaPart}`
						: commaPart;
				}
				continue;
			}
			const { mainText, pureQualifiers, extraSegments } = extractParentheticalParts(commaPart);
			const mainClauses = splitConnectorClauses(mainText);
			if (pendingPrefixQualifier && mainClauses.length > 0) {
				mainClauses[0] = `${pendingPrefixQualifier} ${mainClauses[0]}`;
				pendingPrefixQualifier = '';
			}
			if (pureQualifiers.length > 0 && mainClauses.length > 0) {
				const prefix = pureQualifiers.join(' ');
				mainClauses[mainClauses.length - 1] = `${prefix} ${mainClauses[mainClauses.length - 1]}`;
			}
			blockClauses.push(...mainClauses);
			for (const extra of extraSegments) {
				blockClauses.push(...splitConnectorClauses(extra));
			}
		}
		if (pendingPrefixQualifier) {
			blockClauses.push(pendingPrefixQualifier);
		}
		allClauses.push(...blockClauses);
	}
	return allClauses;
}

function matchCompiledPhraseAt(
	tokens: readonly string[],
	startIndex: number,
	phrases: readonly ParsedPhrase[]
): number {
	for (const phrase of phrases) {
		const len = phrase.raw.length;
		if (startIndex + len > tokens.length) continue;
		let rawMatch = true;
		let singularMatch = true;
		for (let offset = 0; offset < len; offset++) {
			const tok = tokens[startIndex + offset];
			if (tok !== phrase.raw[offset]) rawMatch = false;
			if (singularizeWord(tok) !== phrase.singular[offset]) singularMatch = false;
			if (!rawMatch && !singularMatch) break;
		}
		if (rawMatch || singularMatch) return len;
	}
	return 0;
}

function consumeModifiedDomainSpan(
	tokens: readonly string[],
	afterLabelIndex: number,
	domainPhrases: readonly ParsedPhrase[]
): number {
	let scan = afterLabelIndex;
	let skippedDescriptors = 0;
	while (scan < tokens.length && skippedDescriptors <= 4) {
		if (tokens[scan] === 'not' || tokens[scan] === 'non') {
			if (!(tokens[scan] === 'non' && tokens[scan + 1] === 'dairy')) break;
		}
		const qualifierLen = matchExemptionQualifierAt(tokens, scan, {
			allowLowCarb: false,
			rejectDisqualifiers: false,
			preferFreeSuffix: true
		});
		if (qualifierLen > 0) {
			scan += qualifierLen;
			continue;
		}
		const domainLen = matchCompiledPhraseAt(tokens, scan, domainPhrases);
		if (domainLen > 0 && tokens[scan + domainLen] !== 'free') {
			scan += domainLen;
			while (
				scan < tokens.length &&
				tokens[scan + 1] !== 'free' &&
				GENERIC_PRODUCT_HEAD_WORDS.has(singularizeWord(tokens[scan]))
			) {
				scan += 1;
			}
			return scan;
		}
		scan += 1;
		skippedDescriptors += 1;
	}
	return afterLabelIndex;
}

function stripScopedNegationsFromTokens(
	tokens: readonly string[],
	modifiers: readonly CompiledScopedModifier[],
	targetPhrases: readonly ParsedPhrase[]
): string[] {
	if (!tokens.length) return [];
	const out: string[] = [];
	let index = 0;
	while (index < tokens.length) {
		const precededByNegator =
			index > 0 && (tokens[index - 1] === 'not' || tokens[index - 1] === 'non');

		if (!precededByNegator) {
			let matchedModifier: { labelLen: number; domainPhrases: readonly ParsedPhrase[] } | null =
				null;
			for (const mod of modifiers) {
				const len = mod.label.raw.length;
				if (index + len > tokens.length) continue;
				if (matchCompiledPhraseAt(tokens, index, [mod.label]) === len) {
					matchedModifier = { labelLen: len, domainPhrases: mod.domainPhrases };
					break;
				}
			}
			if (matchedModifier) {
				index = consumeModifiedDomainSpan(
					tokens,
					index + matchedModifier.labelLen,
					matchedModifier.domainPhrases
				);
				continue;
			}

			const targetLen = matchCompiledPhraseAt(tokens, index, targetPhrases);
			if (targetLen > 0 && tokens[index + targetLen] === 'free') {
				const singleDomain = compilePhraseList([tokens.slice(index, index + targetLen).join(' ')]);
				index = consumeModifiedDomainSpan(tokens, index + targetLen + 1, singleDomain);
				continue;
			}

			if (tokens[index] === 'no' || tokens[index] === 'without') {
				const negatedLen = matchCompiledPhraseAt(tokens, index + 1, targetPhrases);
				if (negatedLen > 0) {
					index += 1 + negatedLen;
					continue;
				}
			}

			if (
				tokens[index] === 'free' &&
				(tokens[index + 1] === 'of' || tokens[index + 1] === 'from')
			) {
				const negatedLen = matchCompiledPhraseAt(tokens, index + 2, targetPhrases);
				if (negatedLen > 0) {
					index += 2 + negatedLen;
					continue;
				}
			}
		}

		out.push(tokens[index]);
		index += 1;
	}
	return out;
}

function matchesAnyCompiledPhrase(
	tokenSets: readonly (readonly string[])[],
	phrases: readonly ParsedPhrase[]
): boolean {
	for (const tokens of tokenSets) {
		for (let index = 0; index < tokens.length; index++) {
			if (matchCompiledPhraseAt(tokens, index, phrases) > 0) return true;
		}
	}
	return false;
}

type CompiledRuleMatcher = {
	spanExemptions: readonly ParsedPhrase[];
	modifiers: readonly CompiledScopedModifier[];
	targetPhrases: readonly ParsedPhrase[];
	tagModifiers: readonly CompiledScopedModifier[];
	tagNegatablePhrases: readonly ParsedPhrase[];
	tagTargetPhrases: readonly ParsedPhrase[];
};

const COMPILED_CATEGORY_MATCHERS: Record<DietConflictCategory, CompiledRuleMatcher> = (() => {
	const result = {} as Record<DietConflictCategory, CompiledRuleMatcher>;
	for (const [category, rule] of Object.entries(CATEGORY_RULES) as [
		DietConflictCategory,
		CategoryRule
	][]) {
		const targetPhrases = compilePhraseList(rule.terms);
		const tagNegatablePhrases = compilePhraseList([...rule.tagTerms, ...rule.terms]);
		result[category] = {
			spanExemptions: compilePhraseList(rule.spanExemptions),
			modifiers: compileScopedModifiers(rule.labelExemptions, targetPhrases),
			targetPhrases,
			tagModifiers: compileScopedModifiers(
				[...rule.labelExemptions, ...rule.tagExemptions],
				tagNegatablePhrases
			),
			tagNegatablePhrases,
			tagTargetPhrases: compilePhraseList(rule.tagTerms)
		};
	}
	return result;
})();

const COMPILED_ALLERGEN_MATCHERS = new Map<
	string,
	{
		spanExemptions: readonly ParsedPhrase[];
		modifiers: readonly CompiledScopedModifier[];
		targetPhrases: readonly ParsedPhrase[];
	}
>();

function getCompiledAllergenMatcher(allergen: string) {
	const cached = COMPILED_ALLERGEN_MATCHERS.get(allergen);
	if (cached) return cached;
	const expansion = ALLERGEN_EXPANSIONS[allergen];
	if (expansion) {
		const targetPhrases = compilePhraseList([allergen, ...expansion.terms]);
		const labels = [`${allergen} free`, ...(expansion.labelExemptions ?? [])];
		const compiled = {
			spanExemptions: compilePhraseList(expansion.spanExemptions ?? []),
			modifiers: compileScopedModifiers(labels, targetPhrases),
			targetPhrases
		};
		COMPILED_ALLERGEN_MATCHERS.set(allergen, compiled);
		return compiled;
	}
	const targetPhrases = compilePhraseList([allergen]);
	const extraAnimalLabels = ANIMAL_TERM_LOOKUP.has(allergen) ? ['vegan', 'plant based'] : [];
	const compiled = {
		spanExemptions: [],
		modifiers: compileScopedModifiers([`${allergen} free`, ...extraAnimalLabels], targetPhrases),
		targetPhrases
	};
	COMPILED_ALLERGEN_MATCHERS.set(allergen, compiled);
	return compiled;
}

const COMPILED_GLUTEN_LABEL_CHECKS = GLUTEN_LABEL_CHECK_RULES.map((rule) => ({
	label: rule.label,
	phrases: compilePhraseList(rule.terms)
}));

const COMPILED_GLUTEN_CHECK_MODIFIERS = compileScopedModifiers(
	CATEGORY_RULES.gluten.labelExemptions,
	compilePhraseList(GLUTEN_ALL_TERMS)
);
const COMPILED_GLUTEN_ALL_PHRASES = compilePhraseList(GLUTEN_ALL_TERMS);

function clauseMatchesRule(
	clause: string,
	spanExemptions: readonly ParsedPhrase[],
	modifiers: readonly CompiledScopedModifier[],
	negatablePhrases: readonly ParsedPhrase[],
	positivePhrases: readonly ParsedPhrase[]
): boolean {
	const variants = buildTokenVariants(clause);
	const afterSpans = spanExemptions.length
		? stripExemptSpans(variants.tokenSets, spanExemptions)
		: variants.tokenSets;
	const afterNegations = afterSpans.map((tokens) =>
		stripScopedNegationsFromTokens(tokens, modifiers, negatablePhrases)
	);
	return matchesAnyCompiledPhrase(afterNegations, positivePhrases);
}

function ingredientMatchesCategory(rawText: string, category: DietConflictCategory): boolean {
	const matcher = COMPILED_CATEGORY_MATCHERS[category];
	const clauses = splitIntoScopedClauses(rawText);
	return clauses.some((clause) =>
		clauseMatchesRule(
			clause,
			matcher.spanExemptions,
			matcher.modifiers,
			matcher.targetPhrases,
			matcher.targetPhrases
		)
	);
}

function tagMatchesCategory(tag: string, category: DietConflictCategory): boolean {
	const cleaned = foldAscii(tag);
	if (!cleaned) return false;
	const matcher = COMPILED_CATEGORY_MATCHERS[category];
	const clauses = splitIntoScopedClauses(cleaned);
	return clauses.some((clause) =>
		clauseMatchesRule(
			clause,
			matcher.spanExemptions,
			matcher.tagModifiers,
			matcher.tagNegatablePhrases,
			matcher.tagTargetPhrases
		)
	);
}

function ingredientMatchesAllergen(rawText: string, allergen: string): boolean {
	const matcher = getCompiledAllergenMatcher(allergen);
	const clauses = splitIntoScopedClauses(rawText);
	return clauses.some((clause) =>
		clauseMatchesRule(
			clause,
			matcher.spanExemptions,
			matcher.modifiers,
			matcher.targetPhrases,
			matcher.targetPhrases
		)
	);
}

function tagMatchesAllergen(tag: string, allergen: string): boolean {
	const cleaned = foldAscii(tag);
	if (!cleaned) return false;
	return ingredientMatchesAllergen(cleaned, allergen);
}

function ingredientGlutenLabelChecks(rawText: string): string[] {
	const clauses = splitIntoScopedClauses(rawText);
	const found: string[] = [];
	for (const clause of clauses) {
		const variants = buildTokenVariants(clause);
		const afterNegations = variants.tokenSets.map((tokens) =>
			stripScopedNegationsFromTokens(
				tokens,
				COMPILED_GLUTEN_CHECK_MODIFIERS,
				COMPILED_GLUTEN_ALL_PHRASES
			)
		);
		for (const check of COMPILED_GLUTEN_LABEL_CHECKS) {
			if (!found.includes(check.label) && matchesAnyCompiledPhrase(afterNegations, check.phrases)) {
				found.push(check.label);
			}
		}
	}
	return found;
}

/** Evaluate recipe ingredients and tags deterministically against active diet and full allergy preferences. */
export function evaluateRecipeConflicts(
	recipe: Recipe,
	preferences: Pick<Preferences, 'diet' | 'allergies'>
): RecipeConflictReport {
	const diet = normalizeDiet(preferences.diet);
	const resolvedDietLabel = dietLabel(diet);
	const disallowedCategories = DIET_EXCLUDED_CATEGORIES[diet] ?? [];
	const { allergens: parsedAllergens, emptyStopwordSegments } = parseAllergyInput(
		preferences.allergies
	);

	const checkGlutenLabelCrossContact =
		disallowedCategories.includes('gluten') ||
		parsedAllergens.some((allergen) => Boolean(ALLERGEN_EXPANSIONS[allergen]?.checkGlutenLabels));

	const matchedCategories = new Set<DietConflictCategory>();
	const matchedAllergens = new Set<string>();
	const matchedLabelChecks = new Set<string>();
	const ingredientReasons: Record<number, string[]> = {};

	const addIngredientReason = (index: number, reason: string) => {
		const list = ingredientReasons[index] ?? [];
		if (!list.includes(reason)) list.push(reason);
		ingredientReasons[index] = list;
	};

	const recipeHasLowCarbTag = recipe.tags.some((tag) =>
		/^(?:low[\s-]carb|keto)$/i.test(tag.trim())
	);

	recipe.ingredients.forEach((ingredient, index) => {
		let matchedHardGlutenOnRow = false;
		for (const category of disallowedCategories) {
			if (ingredientMatchesCategory(ingredient.name, category)) {
				matchedCategories.add(category);
				addIngredientReason(index, category);
				if (category === 'gluten') matchedHardGlutenOnRow = true;
			}
		}
		for (const allergen of parsedAllergens) {
			if (ingredientMatchesAllergen(ingredient.name, allergen)) {
				matchedAllergens.add(allergen);
				addIngredientReason(index, `avoided: ${allergen}`);
				if (ALLERGEN_EXPANSIONS[allergen]?.checkGlutenLabels) {
					matchedHardGlutenOnRow = true;
				}
			}
		}
		if (checkGlutenLabelCrossContact && !matchedHardGlutenOnRow) {
			for (const labelCheck of ingredientGlutenLabelChecks(ingredient.name)) {
				matchedLabelChecks.add(labelCheck);
				addIngredientReason(index, `check label: ${labelCheck}`);
			}
		}
	});

	for (const category of disallowedCategories) {
		if (recipe.tags.some((tag) => tagMatchesCategory(tag, category))) {
			matchedCategories.add(category);
		}
	}

	for (const allergen of parsedAllergens) {
		if (recipe.tags.some((tag) => tagMatchesAllergen(tag, allergen))) {
			matchedAllergens.add(allergen);
		}
	}

	if (
		disallowedCategories.includes('carb') &&
		!recipeHasLowCarbTag &&
		Number.isFinite(recipe.nutrition?.carbs)
	) {
		const netCarbs = Math.max(0, recipe.nutrition.carbs - (recipe.nutrition.fiber || 0));
		if (netCarbs > 30) matchedCategories.add('carb');
	}

	const unrecognizedAllergens: string[] = [...emptyStopwordSegments];
	for (const allergen of parsedAllergens) {
		if (!matchedAllergens.has(allergen) && !KNOWN_CULINARY_TERMS.has(allergen)) {
			unrecognizedAllergens.push(allergen);
		}
	}

	const dietCategories = disallowedCategories.filter((category) => matchedCategories.has(category));
	const allergenMatches = parsedAllergens.filter((allergen) => matchedAllergens.has(allergen));
	const labelCheckItems = [...matchedLabelChecks];
	const matchingIngredientIndices = Object.keys(ingredientReasons)
		.map(Number)
		.sort((a, b) => a - b);
	const hasConflict =
		dietCategories.length > 0 ||
		allergenMatches.length > 0 ||
		labelCheckItems.length > 0 ||
		unrecognizedAllergens.length > 0;

	let badge = '';
	const summaryParts: string[] = [];
	const hasAllergenSignal =
		allergenMatches.length > 0 ||
		unrecognizedAllergens.length > 0 ||
		(labelCheckItems.length > 0 && !disallowedCategories.includes('gluten'));
	const hasDietSignal =
		dietCategories.length > 0 ||
		(labelCheckItems.length > 0 && disallowedCategories.includes('gluten'));

	if (hasDietSignal && hasAllergenSignal) {
		badge = 'Diet & allergen alert';
	} else if (allergenMatches.length > 0) {
		badge = 'Allergen alert';
	} else if (dietCategories.length > 0) {
		badge = `${resolvedDietLabel} conflict`;
	} else if (labelCheckItems.length > 0 || unrecognizedAllergens.length > 0) {
		badge = 'Check labels';
	}

	if (dietCategories.length > 0) {
		summaryParts.push(`Conflicts with ${resolvedDietLabel} (${dietCategories.join(', ')})`);
	}
	if (allergenMatches.length > 0) {
		summaryParts.push(`Contains avoided ${allergenMatches.join(', ')}`);
	}
	if (labelCheckItems.length > 0) {
		summaryParts.push(`Check label for gluten (${labelCheckItems.join(', ')})`);
	}
	if (unrecognizedAllergens.length > 0) {
		summaryParts.push('Allergy text not understood — check labels');
	}

	return {
		hasConflict,
		diet,
		dietLabel: resolvedDietLabel,
		dietCategories,
		allergenMatches,
		labelCheckItems,
		unrecognizedAllergens,
		matchingIngredientIndices,
		ingredientReasons,
		badge,
		summary: summaryParts.join(' · ')
	};
}

const CUISINE_SUFFIX_TOKENS = new Set([
	'inspired',
	'style',
	'fusion',
	'cuisine',
	'fare',
	'cooking'
]);

function canonicalCuisine(value: string): string {
	const tokens = foldAscii(value)
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
	while (tokens.length > 1 && CUISINE_SUFFIX_TOKENS.has(tokens[tokens.length - 1])) {
		tokens.pop();
	}
	return tokens.join(' ');
}

const REGIONAL_CUISINE_FAMILIES: Record<string, readonly string[]> = {
	mediterranean: ['greek', 'spanish', 'levantine', 'moroccan', 'turkish', 'aegean', 'cypriot'],
	indian: ['south asian', 'punjabi', 'goan', 'bengali', 'sri lankan', 'kerala'],
	'middle eastern': ['levantine', 'lebanese', 'persian', 'turkish', 'syrian', 'armenian'],
	mexican: ['tex mex', 'latin american', 'oaxacan', 'baja', 'yucatecan'],
	american: ['southern', 'cajun', 'creole', 'new england', 'tex mex', 'bbq', 'barbecue'],
	japanese: ['okinawan'],
	thai: ['isaan']
};

const ASIAN_SPECIFIC_CUISINES = new Set([
	'japanese',
	'thai',
	'chinese',
	'korean',
	'vietnamese',
	'indian',
	'south asian',
	'malaysian',
	'indonesian',
	'filipino',
	'taiwanese',
	'singaporean'
]);

const ASIAN_UMBRELLA_CUISINES = new Set(['asian', 'pan asian']);
const EAST_ASIAN_CUISINES = new Set(['japanese', 'chinese', 'korean', 'taiwanese']);
const SOUTHEAST_ASIAN_CUISINES = new Set([
	'thai',
	'vietnamese',
	'malaysian',
	'indonesian',
	'filipino',
	'singaporean'
]);

function canonicalCuisineMatchWeight(left: string, right: string): number {
	if (!left || !right) return 0;
	if (left === right) return 1;

	if (
		REGIONAL_CUISINE_FAMILIES[left]?.includes(right) ||
		REGIONAL_CUISINE_FAMILIES[right]?.includes(left)
	) {
		return left === 'indian' || right === 'indian' ? 0.95 : 0.9;
	}

	if (
		(left === 'east asian' && EAST_ASIAN_CUISINES.has(right)) ||
		(right === 'east asian' && EAST_ASIAN_CUISINES.has(left)) ||
		(left === 'southeast asian' && SOUTHEAST_ASIAN_CUISINES.has(right)) ||
		(right === 'southeast asian' && SOUTHEAST_ASIAN_CUISINES.has(left))
	) {
		return 0.85;
	}

	if (
		(ASIAN_UMBRELLA_CUISINES.has(left) && ASIAN_SPECIFIC_CUISINES.has(right)) ||
		(ASIAN_UMBRELLA_CUISINES.has(right) && ASIAN_SPECIFIC_CUISINES.has(left))
	) {
		return 0.55;
	}

	return 0;
}

/** Return similarity weight in [0, 1] between a preferred cuisine choice and a recipe cuisine label. */
export function cuisineMatchWeight(preferred: string, recipeCuisine: string): number {
	return canonicalCuisineMatchWeight(canonicalCuisine(preferred), canonicalCuisine(recipeCuisine));
}

/** Format saved cooking time, complexity, cuisines, dietary style, and allergy exclusions for display. */
export function formatSavedPreferencesSummary(
	preferences: Pick<Preferences, 'maxTime' | 'complexity' | 'cuisines' | 'diet' | 'allergies'>
): string {
	const cuisinesLabel = preferences.cuisines?.length
		? preferences.cuisines.join(', ')
		: 'Open to every cuisine';
	const resolvedDietLabel = dietLabel(preferences.diet);
	const { allergens, emptyStopwordSegments } = parseAllergyInput(preferences.allergies);
	const rawAllergies = preferences.allergies?.trim() ?? '';
	const allergiesLabel = allergens.length
		? `Avoids: ${allergens.join(', ')}`
		: emptyStopwordSegments.length && rawAllergies
			? `Avoids: ${rawAllergies}`
			: 'No listed ingredient exclusions';
	return `${preferences.maxTime} minutes · ${preferences.complexity} · ${cuisinesLabel} · ${resolvedDietLabel} · ${allergiesLabel}`;
}

function cachedStringTransform(
	cache: Map<string, string>,
	value: string,
	transform: (raw: string) => string
): string {
	let cached = cache.get(value);
	if (cached === undefined) {
		cached = transform(value);
		cache.set(value, cached);
	}
	return cached;
}

function recipeSatisfiesDietTag(
	recipeTags: readonly string[],
	diet: string,
	dietTagCache: Map<string, string>
): boolean {
	for (const rawTag of recipeTags) {
		const tag = cachedStringTransform(dietTagCache, rawTag, normalizeDiet);
		if (tag === diet) return true;
		if (
			tag === 'vegan' &&
			(diet === 'vegetarian' || diet === 'pescatarian' || diet === 'dairy-free')
		) {
			return true;
		}
		if (tag === 'vegetarian' && diet === 'pescatarian') return true;
	}
	return false;
}

function difficultyKey(value: string): string {
	const cleaned = foldAscii(value);
	if (/easy|simple|beginner|low/.test(cleaned)) return 'easy';
	if (/medium|moderate|intermediate/.test(cleaned)) return 'medium';
	if (/hard|challenging|advanced|high|adventurous|ambitious|complex/.test(cleaned)) return 'hard';
	return cleaned;
}

function recipeRating(recipe: Recipe, preferences: Preferences): number | undefined {
	const value = preferences.ratings?.[recipe.id] ?? recipe.rating;
	return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 5
		? value
		: undefined;
}

const IGNORED_PREFERRED_DIFFICULTIES = new Set(['any', 'flexible', 'no preference']);

type RatedSignalIndex = {
	count: number;
	signals: Float64Array;
	cuisines: string[];
	times: Float64Array;
	difficultyAverages: Map<string, number>;
	tagWordCount: number;
	foldedTagToId: Map<string, number>;
	rawTagToId: Map<string, number>;
	tagBitmasks: Uint32Array[];
	scratchTagMask: Uint32Array;
	seenTagGeneration: Int32Array;
	nextTagGeneration: number;
	matchedTagIds: number[];
	canonicalCuisineCache: Map<string, string>;
	difficultyKeyCache: Map<string, string>;
	dietTagCache: Map<string, string>;
	cuisineSignalCache: Map<string, number>;
	timeSignalCache: Map<number, number>;
	preferredCuisines: string[];
	maxTime: number | undefined;
	preferredDifficulty: string;
	diet: string;
};

function ratedCuisineSignal(candidateCuisine: string, rated: RatedSignalIndex): number {
	if (!rated.count || !candidateCuisine) return 0;
	const cached = rated.cuisineSignalCache.get(candidateCuisine);
	if (cached !== undefined) return cached;
	let sum = 0;
	let matched = 0;
	const { count, cuisines, signals } = rated;
	for (let i = 0; i < count; i += 1) {
		if (canonicalCuisineMatchWeight(cuisines[i], candidateCuisine) >= 0.85) {
			sum += signals[i];
			matched += 1;
		}
	}
	const average = matched > 0 ? sum / matched : 0;
	rated.cuisineSignalCache.set(candidateCuisine, average);
	return average;
}

function averageMaskedSignal(signals: Float64Array, mask: Uint32Array, wordCount: number): number {
	let sum = 0;
	let matched = 0;
	for (let w = 0; w < wordCount; w += 1) {
		let bits = mask[w] | 0;
		if (bits === 0) continue;
		const base = w << 5;
		while (bits !== 0) {
			const lsb = bits & -bits;
			sum += signals[base + 31 - Math.clz32(lsb)];
			matched += 1;
			bits ^= lsb;
		}
	}
	return matched > 0 ? sum / matched : 0;
}

function ratedTagSignal(recipeTags: readonly string[], rated: RatedSignalIndex): number {
	if (!rated.count || !recipeTags.length || !rated.tagBitmasks.length) return 0;
	if (rated.nextTagGeneration === 0x7fffffff) {
		rated.seenTagGeneration.fill(0);
		rated.nextTagGeneration = 0;
	}
	const generation = ++rated.nextTagGeneration;
	const { foldedTagToId, rawTagToId, seenTagGeneration, matchedTagIds, tagBitmasks, tagWordCount } =
		rated;
	matchedTagIds.length = 0;
	for (const rawTag of recipeTags) {
		let tagId = rawTagToId.get(rawTag);
		if (tagId === undefined) {
			tagId = foldedTagToId.get(foldAscii(rawTag)) ?? -1;
			rawTagToId.set(rawTag, tagId);
		}
		if (tagId >= 0 && seenTagGeneration[tagId] !== generation) {
			seenTagGeneration[tagId] = generation;
			matchedTagIds.push(tagId);
		}
	}
	if (!matchedTagIds.length) return 0;
	if (matchedTagIds.length === 1) {
		return averageMaskedSignal(rated.signals, tagBitmasks[matchedTagIds[0]], tagWordCount);
	}
	const combined = rated.scratchTagMask;
	combined.set(tagBitmasks[matchedTagIds[0]]);
	for (let k = 1; k < matchedTagIds.length; k += 1) {
		const mask = tagBitmasks[matchedTagIds[k]];
		for (let w = 0; w < tagWordCount; w += 1) {
			combined[w] |= mask[w];
		}
	}
	return averageMaskedSignal(rated.signals, combined, tagWordCount);
}

function pantryScores(
	recipe: Recipe,
	pantry: PantryLotIndex,
	now?: Date
): { available: number; expiring: number } {
	const match = matchRecipePantry(recipe, pantry, now);
	return {
		available: match.available,
		expiring: match.expiring
	};
}

function learnedTimeSignal(candidateTime: number, rated: RatedSignalIndex): number {
	if (!rated.count) return 0;
	const cached = rated.timeSignalCache.get(candidateTime);
	if (cached !== undefined) return cached;
	let weighted = 0;
	const { count, times, signals } = rated;
	for (let i = 0; i < count; i += 1) {
		const distance = Math.abs(candidateTime - times[i]);
		const weight = 1 / (1 + distance / 20);
		weighted += signals[i] * weight;
	}
	const average = weighted / count;
	rated.timeSignalCache.set(candidateTime, average);
	return average;
}

function scoreRecipe(
	recipe: Recipe,
	pantryItems: PantryLotIndex,
	preferences: Preferences,
	rated: RatedSignalIndex,
	report: RecipeConflictReport,
	now?: Date
): number {
	let score = 0;
	const rating = recipeRating(recipe, preferences);
	if (rating !== undefined) score += (rating - 3) * 5;

	const candidateCuisine =
		rated.count > 0 || rated.preferredCuisines.length > 0
			? cachedStringTransform(rated.canonicalCuisineCache, recipe.cuisine, canonicalCuisine)
			: '';
	const candidateDifficulty =
		rated.count > 0 || Boolean(rated.preferredDifficulty)
			? cachedStringTransform(rated.difficultyKeyCache, recipe.difficulty, difficultyKey)
			: '';
	const activeTime = rated.count > 0 || rated.maxTime !== undefined ? recipeHandsOnTime(recipe) : 0;

	score += ratedCuisineSignal(candidateCuisine, rated) * 4.5;
	score += ratedTagSignal(recipe.tags, rated) * 3;
	score += (rated.difficultyAverages.get(candidateDifficulty) ?? 0) * 2;
	score += learnedTimeSignal(activeTime, rated) * 2.5;

	let bestCuisineMatch = 0;
	if (candidateCuisine) {
		for (const preferredCuisine of rated.preferredCuisines) {
			const weight = canonicalCuisineMatchWeight(preferredCuisine, candidateCuisine);
			if (weight > bestCuisineMatch) bestCuisineMatch = weight;
		}
	}
	score += bestCuisineMatch * 5;

	if (rated.maxTime !== undefined) {
		if (activeTime <= rated.maxTime) score += 2;
		else score -= Math.min(6, ((activeTime - rated.maxTime) / Math.max(15, rated.maxTime)) * 6);
	}

	if (rated.preferredDifficulty && rated.preferredDifficulty === candidateDifficulty) {
		score += 2.5;
	}

	const diet = rated.diet;
	if (diet !== 'none') {
		const hasDietConflict =
			report.dietCategories.length > 0 ||
			(diet === 'gluten-free' && report.labelCheckItems.length > 0);
		if (!hasDietConflict) {
			score += recipeSatisfiesDietTag(recipe.tags, diet, rated.dietTagCache)
				? 6
				: recipe.ingredients.length > 0
					? 5
					: 2.5;
		} else {
			score -= 35;
		}
	}
	if (report.allergenMatches.length > 0) {
		score -= 45 + (report.allergenMatches.length - 1) * 10;
	} else if (report.labelCheckItems.length > 0 || report.unrecognizedAllergens.length > 0) {
		score -= 20;
	}

	const pantryMatch = pantryScores(recipe, pantryItems, now);
	score += pantryMatch.available * 9;
	score += pantryMatch.expiring * 4;
	return score;
}

function ratedSignals(recipes: Recipe[], preferences: Preferences): RatedSignalIndex {
	const canonicalCuisineCache = new Map<string, string>();
	const difficultyKeyCache = new Map<string, string>();
	const dietTagCache = new Map<string, string>();

	const ratedRecipes: Recipe[] = [];
	const rawSignals: number[] = [];
	for (const recipe of recipes) {
		const rating = recipeRating(recipe, preferences);
		if (rating !== undefined) {
			ratedRecipes.push(recipe);
			rawSignals.push((rating - 3) / 2);
		}
	}

	const count = ratedRecipes.length;
	const signals = Float64Array.from(rawSignals);
	const cuisines = new Array<string>(count);
	const times = new Float64Array(count);
	const difficultySums = new Map<string, { sum: number; count: number }>();
	const tagWordCount = Math.ceil(count / 32);
	const foldedTagToId = new Map<string, number>();
	const rawTagToId = new Map<string, number>();
	const tagBitmasks: Uint32Array[] = [];

	for (let i = 0; i < count; i += 1) {
		const item = ratedRecipes[i];
		const signal = signals[i];
		cuisines[i] = cachedStringTransform(canonicalCuisineCache, item.cuisine, canonicalCuisine);
		times[i] = recipeHandsOnTime(item);

		const diffKey = cachedStringTransform(difficultyKeyCache, item.difficulty, difficultyKey);
		const diffBucket = difficultySums.get(diffKey);
		if (diffBucket) {
			diffBucket.sum += signal;
			diffBucket.count += 1;
		} else {
			difficultySums.set(diffKey, { sum: 0 + signal, count: 1 });
		}

		const wordIndex = i >>> 5;
		const bit = 1 << (i & 31);
		for (const rawTag of item.tags) {
			let tagId = rawTagToId.get(rawTag);
			if (tagId === undefined) {
				const folded = foldAscii(rawTag);
				tagId = foldedTagToId.get(folded);
				if (tagId === undefined) {
					tagId = tagBitmasks.length;
					foldedTagToId.set(folded, tagId);
					tagBitmasks.push(new Uint32Array(tagWordCount));
				}
				rawTagToId.set(rawTag, tagId);
			}
			tagBitmasks[tagId][wordIndex] |= bit;
		}
	}

	const difficultyAverages = new Map<string, number>();
	for (const [key, bucket] of difficultySums) {
		difficultyAverages.set(key, bucket.sum / bucket.count);
	}

	const preferredCuisines: string[] = [];
	for (const cuisine of preferences.cuisines ?? []) {
		const canonical = cachedStringTransform(canonicalCuisineCache, cuisine, canonicalCuisine);
		if (canonical) preferredCuisines.push(canonical);
	}
	const maxTime =
		Number.isFinite(preferences.maxTime) && preferences.maxTime > 0
			? preferences.maxTime
			: undefined;
	const rawPreferredDifficulty = cachedStringTransform(
		difficultyKeyCache,
		preferences.complexity,
		difficultyKey
	);
	const preferredDifficulty =
		rawPreferredDifficulty && !IGNORED_PREFERRED_DIFFICULTIES.has(rawPreferredDifficulty)
			? rawPreferredDifficulty
			: '';
	const diet = cachedStringTransform(dietTagCache, preferences.diet ?? '', normalizeDiet);

	return {
		count,
		signals,
		cuisines,
		times,
		difficultyAverages,
		tagWordCount,
		foldedTagToId,
		rawTagToId,
		tagBitmasks,
		scratchTagMask: new Uint32Array(tagWordCount),
		seenTagGeneration: new Int32Array(tagBitmasks.length),
		nextTagGeneration: 0,
		matchedTagIds: [],
		canonicalCuisineCache,
		difficultyKeyCache,
		dietTagCache,
		cuisineSignalCache: new Map<string, number>(),
		timeSignalCache: new Map<number, number>(),
		preferredCuisines,
		maxTime,
		preferredDifficulty,
		diet
	};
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
	const pantryIndex = indexUsablePantry(pantry, safeNow);
	const matchIndex =
		targetIngredients !== undefined ? indexUsablePantry(targetIngredients, safeNow) : pantryIndex;
	if (!matchIndex.size) return [];
	let rated: RatedSignalIndex | undefined;

	return recipes
		.flatMap((recipe, index) => {
			const targetMatch = pantryScores(recipe, matchIndex, safeNow);
			if (targetMatch.available <= 0) return [];
			rated ??= ratedSignals(recipes, preferences);
			const report = evaluateRecipeConflicts(recipe, preferences);
			const score =
				targetMatch.available * 18 +
				targetMatch.expiring * 8 +
				scoreRecipe(recipe, pantryIndex, preferences, rated, report, safeNow);
			return [{ recipe, index, score, hasConflict: report.hasConflict }];
		})
		.sort(
			(a, b) =>
				Number(a.hasConflict) - Number(b.hasConflict) || b.score - a.score || a.index - b.index
		)
		.map(({ recipe }) => recipe);
}

/** Rank suggestions from explicit preferences, past ratings, and usable pantry ingredients. */
export function rankRecipes(
	recipes: Recipe[],
	pantry: Ingredient[],
	preferences: Preferences,
	now: Date = new Date(),
	options?: { includeConflicts?: boolean }
): Recipe[] {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const includeConflicts = Boolean(options?.includeConflicts);
	let rated: RatedSignalIndex | undefined;
	const pantryIndex = indexUsablePantry(pantry, safeNow);
	return recipes
		.flatMap((recipe, index) => {
			const report = evaluateRecipeConflicts(recipe, preferences);
			if (!includeConflicts && report.hasConflict) return [];
			rated ??= ratedSignals(recipes, preferences);
			return [
				{
					recipe,
					index,
					hasConflict: report.hasConflict,
					score: scoreRecipe(recipe, pantryIndex, preferences, rated, report, safeNow)
				}
			];
		})
		.sort(
			(a, b) =>
				Number(a.hasConflict) - Number(b.hasConflict) || b.score - a.score || a.index - b.index
		)
		.map(({ recipe }) => recipe);
}

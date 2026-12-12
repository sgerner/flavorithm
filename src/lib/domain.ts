import type { Ingredient, Meal, Recipe, ShoppingItem } from './types';

export type UnitSystem = 'metric' | 'customary' | 'count' | 'custom';
export type UnitInfo = { dimension: string; factor: number; display: string; system: UnitSystem };

const unitAliases: Record<string, UnitInfo> = {};
const canonicalUnits: UnitInfo[] = [];

function addUnits(
	dimension: string,
	system: UnitSystem,
	factor: number,
	display: string,
	aliases: string[]
) {
	const info: UnitInfo = { dimension, factor, display, system };
	canonicalUnits.push(info);
	for (const alias of aliases) unitAliases[alias] = info;
}

addUnits('mass', 'metric', 1, 'g', ['g', 'gr', 'gram', 'grams']);
addUnits('mass', 'metric', 1000, 'kg', ['kg', 'kilo', 'kilos', 'kilogram', 'kilograms']);
addUnits('mass', 'metric', 0.001, 'mg', ['mg', 'milligram', 'milligrams']);
addUnits('mass', 'customary', 28.349523125, 'oz', ['oz', 'ounce', 'ounces']);
addUnits('mass', 'customary', 453.59237, 'lb', ['lb', 'lbs', 'pound', 'pounds']);
addUnits('volume', 'metric', 1, 'ml', [
	'ml',
	'milliliter',
	'milliliters',
	'millilitre',
	'millilitres'
]);
addUnits('volume', 'metric', 1000, 'l', ['l', 'liter', 'liters', 'litre', 'litres']);
addUnits('volume', 'customary', 4.928921594, 'tsp', ['tsp', 'tsps', 'teaspoon', 'teaspoons']);
addUnits('volume', 'customary', 14.78676478, 'tbsp', [
	'tbsp',
	'tbs',
	'tbsps',
	'tablespoon',
	'tablespoons'
]);
addUnits('volume', 'customary', 236.5882365, 'cup', ['cup', 'cups']);
addUnits('volume', 'customary', 29.5735295625, 'fl oz', [
	'fl oz',
	'fl. oz',
	'fluid oz',
	'fluid ounce',
	'fluid ounces'
]);
addUnits('volume', 'customary', 473.176473, 'pt', ['pt', 'pint', 'pints']);
addUnits('volume', 'customary', 946.352946, 'qt', ['qt', 'quart', 'quarts']);
addUnits('volume', 'customary', 3785.411784, 'gal', ['gal', 'gallon', 'gallons']);
addUnits('count', 'count', 1, 'each', [
	'ea',
	'each',
	'item',
	'items',
	'piece',
	'pieces',
	'whole',
	'egg',
	'eggs',
	'small',
	'medium',
	'large'
]);
addUnits('count:bunch', 'count', 1, 'bunch', ['bunch', 'bunches']);
addUnits('count:sprig', 'count', 1, 'sprig', ['sprig', 'sprigs']);
addUnits('count:stalk', 'count', 1, 'stalk', ['stalk', 'stalks']);
addUnits('count:leaf', 'count', 1, 'leaf', ['leaf', 'leaves']);
addUnits('count:clove', 'count', 1, 'clove', ['clove', 'cloves']);
addUnits('count:head', 'count', 1, 'head', [
	'head',
	'heads',
	'small head',
	'medium head',
	'large head',
	'small heads',
	'medium heads',
	'large heads'
]);
addUnits('count:slice', 'count', 1, 'slice', ['slice', 'slices']);
addUnits('count:fillet', 'count', 1, 'fillet', ['fillet', 'fillets', 'filet', 'filets']);
addUnits('count:sheet', 'count', 1, 'sheet', ['sheet', 'sheets']);
addUnits('count:handful', 'count', 1, 'handful', ['handful', 'handfuls']);
addUnits('count:can', 'count', 1, 'can', ['can', 'cans', 'tin', 'tins']);
addUnits('count:jar', 'count', 1, 'jar', ['jar', 'jars']);
addUnits('count:loaf', 'count', 1, 'loaf', ['loaf', 'loaves']);
addUnits('count:bottle', 'count', 1, 'bottle', ['bottle', 'bottles']);
addUnits('count:package', 'count', 1, 'package', [
	'package',
	'packages',
	'pkg',
	'pkgs',
	'packet',
	'packets'
]);
addUnits('count:pouch', 'count', 1, 'pouch', ['pouch', 'pouches']);
addUnits('count:bag', 'count', 1, 'bag', ['bag', 'bags']);
addUnits('count:box', 'count', 1, 'box', ['box', 'boxes']);
addUnits('count:carton', 'count', 1, 'carton', ['carton', 'cartons']);
addUnits('count:tub', 'count', 1, 'tub', ['tub', 'tubs']);
addUnits('count:container', 'count', 1, 'container', ['container', 'containers']);
addUnits('count:stick', 'count', 1, 'stick', ['stick', 'sticks']);
addUnits('count:ear', 'count', 1, 'ear', ['ear', 'ears']);
addUnits('count:pinch', 'count', 1, 'pinch', ['pinch', 'pinches']);
addUnits('count:dash', 'count', 1, 'dash', ['dash', 'dashes']);

const sortedUnitAliases = Object.keys(unitAliases).sort((a, b) => b.length - a.length);
const unitAliasesByFirstChar = new Map<string, string[]>();
for (const alias of sortedUnitAliases) {
	const first = alias[0];
	if (!first) continue;
	const bucket = unitAliasesByFirstChar.get(first);
	if (bucket) bucket.push(alias);
	else unitAliasesByFirstChar.set(first, [alias]);
}

export const UNICODE_VULGAR_FRACTIONS: Record<string, { value: number; ascii: string }> = {
	'¼': { value: 1 / 4, ascii: '1/4' },
	'½': { value: 1 / 2, ascii: '1/2' },
	'¾': { value: 3 / 4, ascii: '3/4' },
	'⅐': { value: 1 / 7, ascii: '1/7' },
	'⅑': { value: 1 / 9, ascii: '1/9' },
	'⅒': { value: 1 / 10, ascii: '1/10' },
	'⅓': { value: 1 / 3, ascii: '1/3' },
	'⅔': { value: 2 / 3, ascii: '2/3' },
	'⅕': { value: 1 / 5, ascii: '1/5' },
	'⅖': { value: 2 / 5, ascii: '2/5' },
	'⅗': { value: 3 / 5, ascii: '3/5' },
	'⅘': { value: 4 / 5, ascii: '4/5' },
	'⅙': { value: 1 / 6, ascii: '1/6' },
	'⅚': { value: 5 / 6, ascii: '5/6' },
	'⅛': { value: 1 / 8, ascii: '1/8' },
	'⅜': { value: 3 / 8, ascii: '3/8' },
	'⅝': { value: 5 / 8, ascii: '5/8' },
	'⅞': { value: 7 / 8, ascii: '7/8' }
};

export type ParsedIngredient = {
	name: string;
	quantity: number;
	unit: string;
	category: string;
};

export type ParsedIngredientBatch = {
	items: ParsedIngredient[];
	rejectedCount: number;
};

const ingredientAliases: Record<string, string> = {
	avocadoes: 'avocado',
	'garbanzo bean': 'chickpea',
	'garbanzo beans': 'chickpea',
	chickpeas: 'chickpea',
	'green onions': 'scallion',
	'green onion': 'scallion',
	scallions: 'scallion',
	'baby potatoes': 'potato',
	'baby corn': 'baby corn',
	potatoes: 'potato',
	'boneless chicken thighs': 'chicken thigh',
	'chicken thighs': 'chicken thigh',
	'fresh basil': 'basil',
	'fresh chives': 'chives',
	'fresh cilantro': 'cilantro',
	'fresh dill': 'dill',
	'fresh mint': 'mint',
	'fresh oregano': 'oregano',
	'fresh parsley': 'parsley',
	'fresh rosemary': 'rosemary',
	'fresh sage': 'sage',
	'fresh tarragon': 'tarragon',
	'fresh thyme': 'thyme',
	'extra virgin olive oil': 'olive oil',
	'extra-virgin olive oil': 'olive oil',
	'plain greek yogurt': 'greek yogurt',
	'plain greek yoghurt': 'greek yogurt',
	'greek yoghurt': 'greek yogurt',
	'roma tomato': 'tomato',
	'roma tomatoes': 'tomato',
	tomatoes: 'tomato',
	'baby spinach': 'spinach',
	'boneless skinless chicken breast': 'chicken breast',
	'boneless chicken breast': 'chicken breast',
	'persian cucumber': 'cucumber',
	'persian cucumbers': 'cucumber',
	'crushed garlic': 'garlic'
};

const nonIdentityModifiers = new Set([
	'fresh',
	'freshly',
	'baby',
	'minced',
	'boneless',
	'skinless',
	'chopped',
	'diced',
	'sliced',
	'grated',
	'shredded',
	'peeled',
	'trimmed',
	'halved',
	'quartered',
	'drained',
	'rinsed',
	'divided',
	'finely',
	'roughly',
	'coarsely',
	'thinly',
	'thickly',
	'ripe',
	'organic'
]);

const modifierConjunctions = new Set(['and', 'or', '&']);

const trailingUsageClauses = [
	', to taste',
	' to taste',
	', for garnish',
	' for garnish',
	', for serving',
	' for serving',
	', optional'
];

const uncountableWords = new Set([
	'asparagus',
	'bass',
	'citrus',
	'couscous',
	'greens',
	'grits',
	'houmous',
	'hummus',
	'lemongrass',
	'molasses',
	'oats',
	'swiss',
	'watercress'
]);

const irregularSingulars: Record<string, string> = {
	avocadoes: 'avocado',
	avocados: 'avocado',
	blondies: 'blondie',
	brioches: 'brioche',
	brownies: 'brownie',
	calves: 'calf',
	chilies: 'chili',
	chillies: 'chilli',
	cookies: 'cookie',
	halves: 'half',
	jalapenos: 'jalapeno',
	jalapeños: 'jalapeño',
	knives: 'knife',
	leaves: 'leaf',
	loaves: 'loaf',
	mangoes: 'mango',
	mangos: 'mango',
	pierogies: 'pierogi',
	pies: 'pie',
	potatoes: 'potato',
	quiches: 'quiche',
	smoothies: 'smoothie',
	ties: 'tie',
	tomatoes: 'tomato',
	veggies: 'veggie'
};

function cleanText(value: string): string {
	return value
		.toLowerCase()
		.trim()
		.replace(/\s+/g, ' ')
		.replace(/[.,;:]$/, '');
}

function stripParentheticals(cleaned: string): string {
	if (!cleaned.includes('(') && !cleaned.includes(')')) return cleaned;
	let out = '';
	let depth = 0;
	let unclosedSegment = '';
	for (let i = 0; i < cleaned.length; i += 1) {
		const ch = cleaned[i];
		if (ch === '(') {
			if (depth === 0) unclosedSegment = '(';
			else unclosedSegment += ch;
			depth += 1;
		} else if (ch === ')' && depth > 0) {
			depth -= 1;
			if (depth === 0) {
				unclosedSegment = '';
				out += ' ';
			} else {
				unclosedSegment += ch;
			}
		} else if (depth > 0) {
			unclosedSegment += ch;
		} else {
			out += ch;
		}
	}
	if (depth > 0) out += unclosedSegment;
	const stripped = cleanText(out);
	if (stripped) return stripped;
	return cleanText(cleaned.replaceAll('(', ' ').replaceAll(')', ' '));
}

function stripTrailingClauses(cleaned: string): string {
	let current = cleaned;
	let changed = true;
	while (changed) {
		changed = false;
		for (const clause of trailingUsageClauses) {
			if (current.endsWith(clause)) {
				const candidate = cleanText(current.slice(0, -clause.length));
				if (candidate) {
					current = candidate;
					changed = true;
					break;
				}
			}
		}
	}
	return current;
}

function stripModifiers(cleaned: string): string {
	const clauses = cleaned.split(',');
	const allTokens: string[] = [];
	const keptTokens: string[] = [];
	for (const rawClause of clauses) {
		const clauseTokens = rawClause.trim().split(' ').filter(Boolean);
		allTokens.push(...clauseTokens);
		const filtered = clauseTokens.filter((token) => !nonIdentityModifiers.has(token));
		while (filtered.length > 0 && modifierConjunctions.has(filtered[0])) {
			filtered.shift();
		}
		while (filtered.length > 0 && modifierConjunctions.has(filtered[filtered.length - 1])) {
			filtered.pop();
		}
		for (const token of filtered) {
			if (
				modifierConjunctions.has(token) &&
				keptTokens.length > 0 &&
				modifierConjunctions.has(keptTokens[keptTokens.length - 1])
			) {
				continue;
			}
			keptTokens.push(token);
		}
	}
	while (keptTokens.length > 0 && modifierConjunctions.has(keptTokens[0])) {
		keptTokens.shift();
	}
	while (keptTokens.length > 0 && modifierConjunctions.has(keptTokens[keptTokens.length - 1])) {
		keptTokens.pop();
	}
	return keptTokens.length > 0 ? keptTokens.join(' ') : allTokens.join(' ');
}

export function singularizeWord(word: string): string {
	if (word.length <= 3 || uncountableWords.has(word)) return word;
	const irregular = irregularSingulars[word];
	if (irregular) return irregular;
	if (word.endsWith('ss') || word.endsWith('us') || word.endsWith('is')) return word;
	if (word.length > 4 && word.endsWith('ies') && !/[aeiou]ies$/.test(word)) {
		return `${word.slice(0, -3)}y`;
	}
	if (/(?:sh|ch|x|ss|zz)es$/.test(word)) {
		return word.slice(0, -2);
	}
	if (word.endsWith('s')) {
		return word.slice(0, -1);
	}
	return word;
}

function singularizePhrase(phrase: string): string {
	const words = phrase.split(' ').filter(Boolean);
	if (words.length === 0) return phrase;
	words[words.length - 1] = singularizeWord(words[words.length - 1]);
	return words.join(' ');
}

export function normalizeName(name: string): string {
	const cleaned = cleanText(name);
	if (!cleaned) return '';
	if (ingredientAliases[cleaned]) return ingredientAliases[cleaned];
	const deannotated = stripTrailingClauses(stripParentheticals(cleaned));
	if (!deannotated) return '';
	if (ingredientAliases[deannotated]) return ingredientAliases[deannotated];
	const stripped = stripModifiers(deannotated);
	if (ingredientAliases[stripped]) return ingredientAliases[stripped];
	const singular = singularizePhrase(stripped);
	return ingredientAliases[singular] ?? singular;
}

export const SIZE_ADJECTIVE_UNITS = new Set(['small', 'medium', 'large']);
export const UNIT_MODIFIER_ADVERBS = new Set(['firmly', 'lightly', 'loosely', 'tightly']);
export const SHARED_UNIT_MODIFIER_PREFIXES = new Set([
	'heaping',
	'heaped',
	'rounded',
	'scant',
	'level',
	'generous',
	'packed'
]);

const UNIT_ANNOTATION_MODIFIER_WORDS = new Set([
	...nonIdentityModifiers,
	...UNIT_MODIFIER_ADVERBS,
	...SHARED_UNIT_MODIFIER_PREFIXES,
	'washed',
	'melted',
	'softened',
	'sifted',
	'crushed',
	'mashed',
	'pressed',
	'cubed',
	'seeded',
	'pitted',
	'thawed',
	'defrosted',
	'unopened',
	'opened',
	'chilled',
	'warmed',
	'cooled',
	'optional',
	'well',
	'and',
	'or',
	'&'
]);
UNIT_ANNOTATION_MODIFIER_WORDS.delete('baby');

export const SIZED_CONTAINER_BASES = new Set([
	'can',
	'cans',
	'tin',
	'tins',
	'jar',
	'jars',
	'bottle',
	'bottles',
	'package',
	'packages',
	'pkg',
	'pkgs',
	'packet',
	'packets',
	'pack',
	'packs',
	'pouch',
	'pouches',
	'bag',
	'bags',
	'box',
	'boxes',
	'carton',
	'cartons',
	'tub',
	'tubs',
	'container',
	'containers'
]);

const sortedSizedContainerBases = [...SIZED_CONTAINER_BASES].sort((a, b) => b.length - a.length);

const MODIFIER_UNIT_ALIASES = new Set(['egg', 'eggs', 'whole', ...SIZE_ADJECTIVE_UNITS]);

function singularizeCustomUnitBase(base: string): string {
	const known = unitAliases[base];
	if (known && !MODIFIER_UNIT_ALIASES.has(base)) return known.display;
	if (!/^[a-z][a-z\s-]*$/.test(base)) return base;
	if (base.endsWith('ies') && base.length > 4) return `${base.slice(0, -3)}y`;
	if (/(?:ches|shes|xes|zes|ses)$/.test(base) && base.length > 4) return base.slice(0, -2);
	if (base.endsWith('s') && !base.endsWith('ss') && base.length > 3) return base.slice(0, -1);
	return base;
}

function splitUnitParentheticals(value: string): { base: string; groups: string[] } | undefined {
	const firstOpen = value.indexOf('(');
	if (firstOpen <= 0) return undefined;
	const base = cleanText(value.slice(0, firstOpen));
	if (!base) return undefined;
	const groups: string[] = [];
	let cursor = firstOpen;
	while (cursor < value.length) {
		while (cursor < value.length && value[cursor] === ' ') cursor += 1;
		if (cursor >= value.length) break;
		if (value[cursor] !== '(') return undefined;
		const closeIdx = value.indexOf(')', cursor + 1);
		if (closeIdx < 0) return undefined;
		const inner = value.slice(cursor + 1, closeIdx);
		if (inner.includes('(')) return undefined;
		const cleanedInner = cleanText(inner);
		if (cleanedInner) groups.push(cleanedInner);
		cursor = closeIdx + 1;
	}
	return groups.length > 0 ? { base, groups } : undefined;
}

function isPureUnitAnnotationModifier(clause: string): boolean {
	const tokens = clause.replace(/[-_]+/g, ' ').split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return true;
	let sawMeaningfulModifier = false;
	for (const token of tokens) {
		if (!UNIT_ANNOTATION_MODIFIER_WORDS.has(token)) return false;
		if (token !== 'and' && token !== 'or' && token !== '&' && token !== 'well') {
			sawMeaningfulModifier = true;
		}
	}
	return sawMeaningfulModifier;
}

function normalizeQuantityUnitClause(rawClause: string): string | undefined {
	let working = rawClause
		.trim()
		.replace(/^(?:net\s+wt\.?|net\s+weight|about|approx\.?|approximately)\s+/i, '')
		.trim();
	if (!working) return undefined;

	const normalized = normalizeGroupedDigits(working);
	const commaDecimalMatch = /^(\d+),(\d{1,2})(?=\s|-|[a-zA-Z]|$)/.exec(normalized);
	const parsedQty = commaDecimalMatch
		? {
				value: Number(`${commaDecimalMatch[1]}.${commaDecimalMatch[2]}`),
				length: commaDecimalMatch[0].length
			}
		: consumeSingleNumber(normalized);
	if (!parsedQty || !(parsedQty.value > 0)) return undefined;

	let rest = normalized
		.slice(parsedQty.length)
		.replace(/^[\s\-–—]+/, '')
		.trim();
	if (!rest) return undefined;

	const slashIdx = rest.indexOf('/');
	if (slashIdx > 0) {
		const afterSlash = rest.slice(slashIdx + 1).trim();
		if (consumeSingleNumber(afterSlash)) {
			rest = rest.slice(0, slashIdx).trim();
		}
	}

	const normalizedUnitRest = rest.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
	const candidateAliases = normalizedUnitRest
		? (unitAliasesByFirstChar.get(normalizedUnitRest[0]) ?? [])
		: [];

	for (const alias of candidateAliases) {
		if (MODIFIER_UNIT_ALIASES.has(alias)) continue;
		const info = unitAliases[alias];
		if (info.dimension !== 'mass' && info.dimension !== 'volume') continue;
		if (!normalizedUnitRest.startsWith(alias)) continue;
		const tail = normalizedUnitRest.slice(alias.length).replace(/^\.+/, '').trim();
		if (!tail || isPureUnitAnnotationModifier(tail)) {
			return `${roundParsedQuantity(parsedQty.value)} ${info.display}`;
		}
	}
	return undefined;
}

function normalizeUnitAnnotation(inner: string): string[] {
	const normalizedClauses: string[] = [];
	for (const rawPart of inner.split(/[,;]+/)) {
		const clause = cleanText(rawPart);
		if (!clause || isPureUnitAnnotationModifier(clause)) continue;
		const quantityClause = normalizeQuantityUnitClause(clause);
		normalizedClauses.push(quantityClause ?? clause);
	}
	return normalizedClauses;
}

export const CANONICAL_PANTRY_CATEGORIES = [
	'Produce',
	'Dairy & eggs',
	'Proteins',
	'Grains',
	'Canned goods',
	'Oils & condiments',
	'Spices',
	'Pantry'
] as const;

const canonicalCategoryAliases: Record<string, string> = {
	produce: 'Produce',
	'fruits & vegetables': 'Produce',
	vegetables: 'Produce',
	fruit: 'Produce',
	fruits: 'Produce',
	dairy: 'Dairy & eggs',
	eggs: 'Dairy & eggs',
	'dairy & eggs': 'Dairy & eggs',
	'dairy and eggs': 'Dairy & eggs',
	protein: 'Proteins',
	proteins: 'Proteins',
	meat: 'Proteins',
	seafood: 'Proteins',
	'meat & seafood': 'Proteins',
	grain: 'Grains',
	grains: 'Grains',
	'grains & pasta': 'Grains',
	canned: 'Canned goods',
	'canned goods': 'Canned goods',
	oils: 'Oils & condiments',
	'oils & condiments': 'Oils & condiments',
	'oils and condiments': 'Oils & condiments',
	condiments: 'Oils & condiments',
	spice: 'Spices',
	spices: 'Spices',
	'spices & seasonings': 'Spices',
	seasonings: 'Spices',
	pantry: 'Pantry'
};

export function canonicalizePantryCategory(category: string): string {
	const trimmed = category.trim().replace(/\s+/g, ' ').slice(0, 100);
	if (!trimmed) return 'Pantry';
	return canonicalCategoryAliases[trimmed.toLowerCase()] ?? trimmed;
}

export const CANONICAL_PANTRY_LOCATIONS = [
	'Fridge',
	'Freezer',
	'Pantry',
	'Countertop',
	'Spice rack'
] as const;

const canonicalLocationAliases: Record<string, string> = {
	fridge: 'Fridge',
	refrigerator: 'Fridge',
	cooler: 'Fridge',
	freezer: 'Freezer',
	'deep freezer': 'Freezer',
	'chest freezer': 'Freezer',
	pantry: 'Pantry',
	cupboard: 'Pantry',
	cabinet: 'Pantry',
	'dry pantry': 'Pantry',
	larder: 'Pantry',
	counter: 'Countertop',
	countertop: 'Countertop',
	'counter top': 'Countertop',
	'spice rack': 'Spice rack',
	'spice cabinet': 'Spice rack',
	'spice drawer': 'Spice rack',
	spices: 'Spice rack'
};

export function canonicalizePantryLocation(location?: string): string | undefined {
	if (typeof location !== 'string') return undefined;
	const trimmed = location.trim().replace(/\s+/g, ' ').slice(0, 100).trim();
	if (!trimmed) return undefined;
	return canonicalLocationAliases[trimmed.toLowerCase()] ?? trimmed;
}

export function extractIngredientCategoryTag(rawName: string): {
	name: string;
	category?: string;
} {
	const trimmed = rawName.trim().replace(/\s+/g, ' ');
	const match = /^(.*?)\s*\[([^\[\]]*)\]\s*$/.exec(trimmed);
	if (match && match[1].trim()) {
		const name = match[1]
			.trim()
			.replace(/[.,;:]$/, '')
			.trim()
			.slice(0, 200);
		const rawCategory = match[2].trim().replace(/\s+/g, ' ').slice(0, 100);
		if (name) {
			return rawCategory ? { name, category: canonicalizePantryCategory(rawCategory) } : { name };
		}
	}
	return { name: trimmed.slice(0, 200) };
}

const exactCategoryByNormalizedName: Record<string, string> = {
	// Produce
	apple: 'Produce',
	arugula: 'Produce',
	asparagus: 'Produce',
	avocado: 'Produce',
	banana: 'Produce',
	basil: 'Produce',
	'bell pepper': 'Produce',
	'red bell pepper': 'Produce',
	blueberry: 'Produce',
	blueberries: 'Produce',
	'bok choy': 'Produce',
	broccoli: 'Produce',
	'broccoli floret': 'Produce',
	'brussels sprouts': 'Produce',
	'butternut squash': 'Produce',
	cabbage: 'Produce',
	carrot: 'Produce',
	cauliflower: 'Produce',
	celery: 'Produce',
	'cherry tomato': 'Produce',
	'cherry tomatoes': 'Produce',
	chives: 'Produce',
	cilantro: 'Produce',
	cucumber: 'Produce',
	dill: 'Produce',
	eggplant: 'Produce',
	garlic: 'Produce',
	ginger: 'Produce',
	'fresh ginger': 'Produce',
	'green bean': 'Produce',
	'green beans': 'Produce',
	jalapeno: 'Produce',
	kale: 'Produce',
	'baby kale': 'Produce',
	lemon: 'Produce',
	'lemon juice': 'Produce',
	lettuce: 'Produce',
	lime: 'Produce',
	'lime juice': 'Produce',
	mango: 'Produce',
	mint: 'Produce',
	mushroom: 'Produce',
	mushrooms: 'Produce',
	onion: 'Produce',
	'red onion': 'Produce',
	'yellow onion': 'Produce',
	'white onion': 'Produce',
	orange: 'Produce',
	parsley: 'Produce',
	peach: 'Produce',
	pear: 'Produce',
	peas: 'Produce',
	potato: 'Produce',
	'sweet potato': 'Produce',
	'sweet potatoes': 'Produce',
	radish: 'Produce',
	raspberry: 'Produce',
	raspberries: 'Produce',
	rosemary: 'Produce',
	sage: 'Produce',
	scallion: 'Produce',
	shallot: 'Produce',
	shallots: 'Produce',
	spinach: 'Produce',
	strawberry: 'Produce',
	strawberries: 'Produce',
	tarragon: 'Produce',
	thyme: 'Produce',
	tomato: 'Produce',
	zucchini: 'Produce',

	// Dairy & eggs
	butter: 'Dairy & eggs',
	'unsalted butter': 'Dairy & eggs',
	'salted butter': 'Dairy & eggs',
	buttermilk: 'Dairy & eggs',
	cheddar: 'Dairy & eggs',
	cheese: 'Dairy & eggs',
	'cottage cheese': 'Dairy & eggs',
	cream: 'Dairy & eggs',
	'cream cheese': 'Dairy & eggs',
	egg: 'Dairy & eggs',
	feta: 'Dairy & eggs',
	'goat cheese': 'Dairy & eggs',
	'greek yogurt': 'Dairy & eggs',
	gruyere: 'Dairy & eggs',
	'half and half': 'Dairy & eggs',
	'heavy cream': 'Dairy & eggs',
	milk: 'Dairy & eggs',
	'whole milk': 'Dairy & eggs',
	'skim milk': 'Dairy & eggs',
	'2% milk': 'Dairy & eggs',
	'oat milk': 'Dairy & eggs',
	'almond milk': 'Dairy & eggs',
	'soy milk': 'Dairy & eggs',
	mozzarella: 'Dairy & eggs',
	parmesan: 'Dairy & eggs',
	ricotta: 'Dairy & eggs',
	'sour cream': 'Dairy & eggs',
	yogurt: 'Dairy & eggs',

	// Proteins
	bacon: 'Proteins',
	beef: 'Proteins',
	'ground beef': 'Proteins',
	chicken: 'Proteins',
	'chicken breast': 'Proteins',
	'chicken thigh': 'Proteins',
	cod: 'Proteins',
	fish: 'Proteins',
	ham: 'Proteins',
	lamb: 'Proteins',
	pork: 'Proteins',
	'ground pork': 'Proteins',
	salmon: 'Proteins',
	'salmon fillet': 'Proteins',
	'salmon fillets': 'Proteins',
	sausage: 'Proteins',
	seitan: 'Proteins',
	shrimp: 'Proteins',
	steak: 'Proteins',
	tempeh: 'Proteins',
	tofu: 'Proteins',
	'extra-firm tofu': 'Proteins',
	'firm tofu': 'Proteins',
	'silken tofu': 'Proteins',
	turkey: 'Proteins',
	'ground turkey': 'Proteins',

	// Grains
	bagel: 'Grains',
	barley: 'Grains',
	'basmati rice': 'Grains',
	bread: 'Grains',
	'sourdough bread': 'Grains',
	'brown rice': 'Grains',
	bulgur: 'Grains',
	couscous: 'Grains',
	farro: 'Grains',
	flatbread: 'Grains',
	'jasmine rice': 'Grains',
	lentil: 'Grains',
	lentils: 'Grains',
	'red lentils': 'Grains',
	'green lentils': 'Grains',
	noodles: 'Grains',
	'rice noodles': 'Grains',
	oats: 'Grains',
	'rolled oats': 'Grains',
	orzo: 'Grains',
	pasta: 'Grains',
	penne: 'Grains',
	pita: 'Grains',
	polenta: 'Grains',
	quinoa: 'Grains',
	rice: 'Grains',
	spaghetti: 'Grains',
	tortilla: 'Grains',
	tortillas: 'Grains',

	// Canned goods
	bean: 'Canned goods',
	'black beans': 'Canned goods',
	'cannellini beans': 'Canned goods',
	'kidney beans': 'Canned goods',
	'pinto beans': 'Canned goods',
	'white beans': 'Canned goods',
	broth: 'Canned goods',
	'chicken broth': 'Canned goods',
	'vegetable broth': 'Canned goods',
	'beef broth': 'Canned goods',
	'canned tomatoes': 'Canned goods',
	'crushed tomatoes': 'Canned goods',
	'diced tomatoes': 'Canned goods',
	chickpea: 'Canned goods',
	'coconut milk': 'Canned goods',
	'light coconut milk': 'Canned goods',
	stock: 'Canned goods',
	'chicken stock': 'Canned goods',
	'vegetable stock': 'Canned goods',
	'tomato paste': 'Canned goods',
	'tomato sauce': 'Canned goods',
	tuna: 'Canned goods',

	// Oils & condiments
	'apple cider vinegar': 'Oils & condiments',
	'balsamic vinegar': 'Oils & condiments',
	'avocado oil': 'Oils & condiments',
	'canola oil': 'Oils & condiments',
	'chili crisp': 'Oils & condiments',
	'coconut oil': 'Oils & condiments',
	'dijon mustard': 'Oils & condiments',
	'fish sauce': 'Oils & condiments',
	honey: 'Oils & condiments',
	'hot sauce': 'Oils & condiments',
	ketchup: 'Oils & condiments',
	'maple syrup': 'Oils & condiments',
	mayonnaise: 'Oils & condiments',
	miso: 'Oils & condiments',
	mustard: 'Oils & condiments',
	'olive oil': 'Oils & condiments',
	'peanut butter': 'Oils & condiments',
	'red wine vinegar': 'Oils & condiments',
	'rice vinegar': 'Oils & condiments',
	salsa: 'Oils & condiments',
	'sesame oil': 'Oils & condiments',
	'soy sauce': 'Oils & condiments',
	'low-sodium soy sauce': 'Oils & condiments',
	sriracha: 'Oils & condiments',
	tahini: 'Oils & condiments',
	tamari: 'Oils & condiments',
	'vegetable oil': 'Oils & condiments',
	vinegar: 'Oils & condiments',
	'white wine vinegar': 'Oils & condiments',
	'worcestershire sauce': 'Oils & condiments',

	// Spices
	allspice: 'Spices',
	'bay leaf': 'Spices',
	'bay leaves': 'Spices',
	'black pepper': 'Spices',
	cardamom: 'Spices',
	cayenne: 'Spices',
	'chili flakes': 'Spices',
	'chili powder': 'Spices',
	cinnamon: 'Spices',
	coriander: 'Spices',
	'ground coriander': 'Spices',
	cumin: 'Spices',
	'ground cumin': 'Spices',
	'curry powder': 'Spices',
	'garlic powder': 'Spices',
	'kosher salt': 'Spices',
	nutmeg: 'Spices',
	'onion powder': 'Spices',
	oregano: 'Spices',
	'dried oregano': 'Spices',
	paprika: 'Spices',
	'smoked paprika': 'Spices',
	pepper: 'Spices',
	'red pepper flakes': 'Spices',
	saffron: 'Spices',
	salt: 'Spices',
	'sea salt': 'Spices',
	sumac: 'Spices',
	turmeric: 'Spices'
};

export function inferIngredientCategory(rawName: string, unit?: string): string {
	const extracted = extractIngredientCategoryTag(rawName);
	if (extracted.category) return extracted.category;
	const cleanedRaw = cleanText(extracted.name);
	if (!cleanedRaw) return 'Pantry';
	const normalized = normalizeName(extracted.name);
	const cleanedUnit = unit ? cleanText(unit) : '';
	const isCanUnit =
		cleanedUnit === 'can' ||
		cleanedUnit === 'cans' ||
		cleanedUnit === 'tin' ||
		cleanedUnit === 'tins' ||
		cleanedUnit.startsWith('can ') ||
		cleanedUnit.startsWith('cans ') ||
		cleanedUnit.startsWith('tin ') ||
		cleanedUnit.startsWith('tins ');

	// Keep shelf-stable baking/dry staples in Pantry
	if (
		/\b(flour|cornstarch|baking powder|baking soda|yeast|sugar|cocoa|chocolate|vanilla extract|coffee|tea)\b/.test(
			cleanedRaw
		)
	) {
		return 'Pantry';
	}

	// Canned / jarred overrides before fresh produce/dairy keywords
	if (/\bcoconuts?\s+milk\b/.test(cleanedRaw)) return 'Canned goods';
	if (/\btomato\s+(?:paste|sauce|puree)\b/.test(cleanedRaw)) return 'Canned goods';
	if (/\b(?:canned|diced|crushed|stewed)\s+tomatoes?\b/.test(cleanedRaw)) return 'Canned goods';
	if (
		isCanUnit &&
		/\b(?:tomatoes?|beans?|chickpeas?|corn|lentils?|tuna|salmon)\b/.test(cleanedRaw)
	) {
		return 'Canned goods';
	}
	if (
		/\b(?:dried|ground)\s+(?:thyme|rosemary|basil|parsley|dill|mint|oregano|sage|tarragon|ginger)\b/.test(
			cleanedRaw
		)
	) {
		return 'Spices';
	}
	if (
		/\bfresh\s+(?:thyme|rosemary|basil|parsley|dill|mint|oregano|sage|tarragon|chives|cilantro|ginger)\b/.test(
			cleanedRaw
		)
	) {
		return 'Produce';
	}

	const direct =
		exactCategoryByNormalizedName[normalized] ?? exactCategoryByNormalizedName[cleanedRaw];
	if (direct) return direct;

	if (/\b(?:broth|stock|chickpeas?|garbanzo)\b/.test(cleanedRaw)) return 'Canned goods';
	if (/\bgreen\s+beans?\b|\bstring\s+beans?\b/.test(cleanedRaw)) return 'Produce';
	if (/\b(?:cannellini|kidney|pinto|black|navy|white|refried)\s+beans?\b/.test(cleanedRaw)) {
		return 'Canned goods';
	}
	if (
		/\b(?:olive|sesame|avocado|canola|vegetable|coconut|peanut|sunflower)\s+oil\b/.test(cleanedRaw)
	) {
		return 'Oils & condiments';
	}
	if (
		/\b(?:vinegar|soy sauce|tamari|fish sauce|hot sauce|worcestershire|mustard|mayonnaise|ketchup|sriracha|chili crisp|tahini|miso|maple syrup|honey)\b/.test(
			cleanedRaw
		)
	) {
		return 'Oils & condiments';
	}
	if (
		/\b(?:milk|yogurt|yoghurt|butter|cream|cheddar|mozzarella|parmesan|feta|ricotta|gouda|brie|cheese|eggs?)\b/.test(
			cleanedRaw
		)
	) {
		return 'Dairy & eggs';
	}
	if (
		/\b(?:chicken|turkey|beef|pork|lamb|bacon|sausage|steak|salmon|shrimp|prawns?|cod|halibut|tilapia|tofu|tempeh|seitan)\b/.test(
			cleanedRaw
		)
	) {
		return 'Proteins';
	}
	if (
		/\b(?:rice|pasta|orzo|farro|quinoa|couscous|oats|oatmeal|barley|bulgur|polenta|noodles?|spaghetti|penne|rigatoni|fusilli|macaroni|bread|sourdough|flatbread|tortillas?|pita|bagels?|lentils?)\b/.test(
			cleanedRaw
		)
	) {
		return 'Grains';
	}
	if (
		/\b(?:cumin|paprika|coriander|turmeric|cinnamon|nutmeg|cayenne|curry powder|chili powder|chili flakes|pepper flakes|garlic powder|onion powder|kosher salt|sea salt|black pepper|seasoning)\b/.test(
			cleanedRaw
		)
	) {
		return 'Spices';
	}
	if (
		/\b(?:spinach|kale|arugula|lettuce|broccoli|cauliflower|cabbage|carrot|carrots|celery|cucumber|cucumbers|tomato|tomatoes|potato|potatoes|onion|onions|shallot|shallots|scallion|scallions|garlic|ginger|avocado|avocados|lemon|lemons|lime|limes|apple|apples|banana|bananas|berries|blueberries|strawberries|raspberries|zucchini|squash|mushroom|mushrooms|asparagus|eggplant|peppers?|bell pepper|jalapeno|cilantro|parsley|basil|mint|dill|rosemary|thyme|chives)\b/.test(
			cleanedRaw
		)
	) {
		return 'Produce';
	}

	return 'Pantry';
}

export function lookupUnitInfo(unit: string): UnitInfo | undefined {
	const cleaned = cleanText(unit);
	return cleaned ? unitAliases[cleaned] : undefined;
}

export function unitInfo(unit: string): UnitInfo {
	const cleaned = cleanText(unit);
	const direct = unitAliases[cleaned];
	if (direct) return direct;

	const segmented = cleaned.includes('(') ? splitUnitParentheticals(cleaned) : undefined;
	if (segmented) {
		const annotations: string[] = [];
		for (const group of segmented.groups) {
			annotations.push(...normalizeUnitAnnotation(group));
		}
		if (annotations.length === 0) {
			const baseInfo = unitAliases[segmented.base];
			if (baseInfo) return baseInfo;
			const canonicalBase = singularizeCustomUnitBase(segmented.base);
			return {
				dimension: `unit:${canonicalBase}`,
				factor: 1,
				display: canonicalBase || 'each',
				system: 'custom'
			};
		}
		const canonicalBase = singularizeCustomUnitBase(segmented.base);
		const canonicalDisplay = `${canonicalBase} (${annotations.join(', ')})`;
		return {
			dimension: `unit:${canonicalDisplay}`,
			factor: 1,
			display: canonicalDisplay,
			system: 'custom'
		};
	}
	return {
		dimension: `unit:${cleaned}`,
		factor: 1,
		display: cleaned || 'each',
		system: 'custom'
	};
}

const MIN_READABLE_SHOPPING_QUANTITY = 0.05;
const BASE_REMAINDER_EPSILON = 0.00001;
const MIN_READABLE_BY_DISPLAY: Record<string, number> = {
	gal: 0.25,
	lb: 0.25,
	cup: 0.25,
	kg: 0.25,
	l: 0.25,
	qt: 0.5,
	pt: 0.5,
	tbsp: 0.5
};
const SKIPPED_DOWNSCALE_UNITS = new Set(['pt', 'fl oz']);

function minReadableShoppingQuantity(unit: UnitInfo): number {
	return MIN_READABLE_BY_DISPLAY[unit.display] ?? MIN_READABLE_SHOPPING_QUANTITY;
}

const COMPOUND_EGG_SECOND_WORDS = new Set([
	'white',
	'whites',
	'yolk',
	'yolks',
	'noodle',
	'noodles',
	'roll',
	'rolls',
	'wrapper',
	'wrappers',
	'pasta',
	'substitute',
	'replacer',
	'wash',
	'salad',
	'drop',
	'tart',
	'tarts',
	'custard',
	'crepe',
	'crepes',
	'fu',
	'foo',
	'benedict',
	'beater',
	'beaters',
	'carton',
	'cartons'
]);
const COMPOUND_WHOLE_SECOND_WORDS = new Set([
	'wheat',
	'grain',
	'grains',
	'milk',
	'meal',
	'oat',
	'oats',
	'rolled',
	'berry',
	'kernel',
	'bean',
	'beans',
	'rye',
	'spelt',
	'barley',
	'buckwheat',
	'leaf',
	'leaves',
	'seed',
	'seeds'
]);

const PREP_STANDALONE_PHRASES = new Set([
	'to taste',
	'as needed',
	'if needed',
	'if desired',
	'if using',
	'room temperature',
	'at room temperature',
	'for serving',
	'for garnish',
	'for garnishing',
	'for drizzling',
	'for dusting',
	'for greasing',
	'for frying',
	'for brushing',
	'for topping',
	'for dipping',
	'for the pan',
	'stems removed',
	'stem removed',
	'seeds removed',
	'seed removed',
	'skin removed',
	'skins removed',
	'core removed',
	'cores removed',
	'husks removed',
	'ribs removed',
	'fat trimmed',
	'ends trimmed',
	'rind removed',
	'shells removed',
	'pits removed',
	'bones removed',
	'patted dry',
	'squeezed dry',
	'drained well',
	'rinsed well',
	'cut in half',
	'in half',
	'in halves',
	'in quarters',
	'into wedges',
	'into cubes',
	'into pieces',
	'into strips',
	'into rounds',
	'on the bias'
]);

const PREP_CUT_VERBS = new Set([
	'cut',
	'sliced',
	'chopped',
	'diced',
	'torn',
	'broken',
	'split',
	'divided',
	'halved',
	'quartered'
]);

export const PREP_ADVERBS = new Set([
	'finely',
	'roughly',
	'coarsely',
	'thinly',
	'thickly',
	'freshly',
	'lightly',
	'well',
	'very',
	'gently',
	'firmly',
	'tightly',
	'loosely',
	'generously',
	'slightly'
]);

export const SHARED_PREP_VERBS = new Set([
	'chopped',
	'diced',
	'minced',
	'sliced',
	'grated',
	'shredded',
	'crushed',
	'peeled',
	'unpeeled',
	'seeded',
	'deseeded',
	'cored',
	'halved',
	'quartered',
	'cubed',
	'julienned',
	'torn',
	'trimmed',
	'rinsed',
	'drained',
	'pressed',
	'melted',
	'softened',
	'beaten',
	'whisked',
	'sifted',
	'toasted',
	'roasted',
	'warmed',
	'cooled',
	'chilled',
	'thawed',
	'defrosted',
	'divided',
	'optional',
	'juiced',
	'zested',
	'mashed',
	'crumbled',
	'pitted',
	'stemmed',
	'deveined',
	'shelled',
	'shucked',
	'scrubbed',
	'washed',
	'soaked',
	'dried',
	'patted',
	'blanched',
	'steamed',
	'cooked',
	'uncooked',
	'boiled',
	'hard-boiled',
	'soft-boiled',
	'poached',
	'simmered',
	'browned',
	'crisped',
	'scalded',
	'charred',
	'bruised',
	'smashed',
	'flattened',
	'pounded',
	'scored',
	'packed',
	'unpacked',
	'leveled',
	'heaping',
	'scant',
	'squeezed',
	'warm',
	'lukewarm',
	'cold',
	'hot',
	'frozen',
	'separated',
	'reserved'
]);

export const CUT_ATTRIBUTE_PREP_WORDS = new Set(['boneless', 'skinless', 'unsalted']);

const PREP_VERBS = new Set([...SHARED_PREP_VERBS, ...CUT_ATTRIBUTE_PREP_WORDS]);

const PREP_MODIFIERS = new Set([
	'and',
	'or',
	'&',
	...PREP_ADVERBS,
	'extra',
	'lengthwise',
	'crosswise',
	'diagonally',
	'horizontally',
	'vertically',
	...SIZE_ADJECTIVE_UNITS,
	'fine',
	'coarse',
	'thin',
	'thick',
	'dry'
]);

function isAsciiDigit(ch: string | undefined): boolean {
	return Boolean(ch && ch >= '0' && ch <= '9');
}

function isAsciiAlpha(ch: string | undefined): boolean {
	return Boolean(ch && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')));
}

function isAsciiDigitCode(code: number): boolean {
	return code >= 48 && code <= 57;
}

function isAsciiAlphaCode(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function computeThousandsMask(text: string): Uint8Array {
	const length = text.length;
	const mask = new Uint8Array(length);
	let i = 0;
	while (i < length) {
		if (!isAsciiDigitCode(text.charCodeAt(i))) {
			i += 1;
			continue;
		}
		const prevCode = i > 0 ? text.charCodeAt(i - 1) : 0;
		let runEnd = i + 1;
		while (runEnd < length && isAsciiDigitCode(text.charCodeAt(runEnd))) {
			runEnd += 1;
		}
		const firstDigits = runEnd - i;
		if (firstDigits >= 1 && firstDigits <= 3 && !isAsciiAlphaCode(prevCode) && prevCode !== 46) {
			let cursor = runEnd;
			while (
				cursor + 3 < length &&
				text.charCodeAt(cursor) === 44 &&
				isAsciiDigitCode(text.charCodeAt(cursor + 1)) &&
				isAsciiDigitCode(text.charCodeAt(cursor + 2)) &&
				isAsciiDigitCode(text.charCodeAt(cursor + 3)) &&
				(cursor + 4 >= length || !isAsciiDigitCode(text.charCodeAt(cursor + 4)))
			) {
				mask[cursor] = 1;
				cursor += 4;
			}
			i = cursor;
			continue;
		}
		i = runEnd;
	}
	return mask;
}

function normalizeGroupedDigits(text: string): string {
	if (!text.includes(',')) return text;
	const mask = computeThousandsMask(text);
	let firstMasked = -1;
	for (let i = 0; i < mask.length; i += 1) {
		if (mask[i] === 1) {
			firstMasked = i;
			break;
		}
	}
	if (firstMasked === -1) return text;
	let out = text.slice(0, firstMasked);
	for (let i = firstMasked + 1; i < text.length; i += 1) {
		if (mask[i] === 1) continue;
		out += text[i];
	}
	return out;
}

function computeBalancedParenMask(text: string): Uint8Array {
	const length = text.length;
	const mask = new Uint8Array(length);
	let lineStart = 0;
	for (let i = 0; i <= length; i += 1) {
		const code = i < length ? text.charCodeAt(i) : 10;
		if (code !== 10 && code !== 13) continue;
		let hasOpen = false;
		for (let j = lineStart; j < i; j += 1) {
			if (text.charCodeAt(j) === 40) {
				hasOpen = true;
				break;
			}
		}
		if (hasOpen) {
			const stack: number[] = [];
			for (let j = lineStart; j < i; j += 1) {
				const c = text.charCodeAt(j);
				if (c === 40) {
					stack.push(j);
				} else if (c === 41 && stack.length > 0) {
					const openIdx = stack.pop()!;
					if (stack.length === 0) {
						for (let k = openIdx + 1; k < j; k += 1) {
							mask[k] = 1;
						}
					}
				}
			}
		}
		lineStart = i + 1;
	}
	return mask;
}

export function extractTrailingCategoryBracket(text: string): { body: string; category?: string } {
	if (!text.endsWith(']')) return { body: text };
	let openBracket = -1;
	for (let i = text.length - 2; i >= 0; i -= 1) {
		const ch = text[i];
		if (ch === ']') break;
		if (ch === '[') {
			openBracket = i;
			break;
		}
	}
	if (openBracket <= 0) return { body: text };
	const itemText = text.slice(0, openBracket).trim();
	if (!itemText) return { body: text };
	const parsedCategory = text
		.slice(openBracket + 1, -1)
		.trim()
		.replace(/\s+/g, ' ')
		.slice(0, 60);
	return {
		body: stripTrailingIngredientPunctuation(itemText).trim(),
		category: parsedCategory || undefined
	};
}

function isPreparationClause(rawClause: string): boolean {
	let cleaned = rawClause.toLowerCase().trim();
	while (cleaned.length > 0 && '.,;:'.includes(cleaned[cleaned.length - 1])) {
		cleaned = cleaned.slice(0, -1).trim();
	}
	cleaned = cleaned.replace(/\s+/g, ' ');
	if (!cleaned) return false;
	const first = cleaned[0];
	if (first === '[' || isAsciiDigit(first) || first in UNICODE_VULGAR_FRACTIONS) return false;

	if (cleaned.startsWith('and ')) cleaned = cleaned.slice(4).trim();
	else if (cleaned.startsWith('or ')) cleaned = cleaned.slice(3).trim();
	else if (cleaned.startsWith('& ')) cleaned = cleaned.slice(2).trim();
	if (!cleaned) return false;

	if (PREP_STANDALONE_PHRASES.has(cleaned)) return true;
	if (cleaned === 'plus more' || cleaned.startsWith('plus more ')) return true;

	const words = cleaned.split(' ');
	let wordIdx = 0;
	while (wordIdx < words.length && PREP_MODIFIERS.has(words[wordIdx])) {
		wordIdx += 1;
	}
	if (
		wordIdx + 2 <= words.length &&
		PREP_CUT_VERBS.has(words[wordIdx]) &&
		(words[wordIdx + 1] === 'into' || words[wordIdx + 1] === 'in') &&
		words.length > wordIdx + 2
	) {
		return true;
	}

	let hasPrepVerb = false;
	for (const word of words) {
		if (PREP_VERBS.has(word)) {
			hasPrepVerb = true;
		} else if (!PREP_MODIFIERS.has(word)) {
			return false;
		}
	}
	return hasPrepVerb;
}

function splitUnprotectedLineCommas(text: string): string[] {
	if (!text.includes(',')) return [text];
	const length = text.length;
	const thousandsMask = computeThousandsMask(text);
	const parenMask = text.includes('(') ? computeBalancedParenMask(text) : undefined;
	const parts: string[] = [];
	let start = 0;
	let bracketCursor = 0;
	for (let i = 0; i < length; i += 1) {
		if (text.charCodeAt(i) !== 44) continue;
		if (bracketCursor < i + 1) bracketCursor = i + 1;
		while (bracketCursor < length) {
			const code = text.charCodeAt(bracketCursor);
			if (code === 91 || code === 93) break;
			bracketCursor += 1;
		}
		if (bracketCursor < length && text.charCodeAt(bracketCursor) === 93) continue;
		if (parenMask && parenMask[i] === 1) continue;
		if (thousandsMask[i] === 1) continue;
		parts.push(text.slice(start, i));
		start = i + 1;
	}
	parts.push(text.slice(start));
	return parts;
}

function roundParsedQuantity(value: number): number {
	const rounded = Math.round(value * 1_000_000) / 1_000_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

function isQuantityBoundaryChar(ch: string | undefined): boolean {
	if (!ch) return true;
	return ch === ' ' || ch === '\t' || isAsciiAlpha(ch) || ch === '(' || ch === '\u00d7';
}

function consumeSingleNumber(text: string): { value: number; length: number } | undefined {
	const mixedAscii = /^(\d+)(\s+|-)(\d+)\s*[\/⁄]\s*(\d+)/.exec(text);
	if (mixedAscii) {
		const whole = Number(mixedAscii[1]);
		const sep = mixedAscii[2];
		const num = Number(mixedAscii[3]);
		const den = Number(mixedAscii[4]);
		if (sep !== '-' || (den > 0 && num < den)) {
			const value = den > 0 ? whole + num / den : 0;
			return { value, length: mixedAscii[0].length };
		}
	}

	const mixedUnicode = /^(\d+)(?:\s+|-)?([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/.exec(text);
	if (mixedUnicode) {
		const whole = Number(mixedUnicode[1]);
		const frac = UNICODE_VULGAR_FRACTIONS[mixedUnicode[2]]?.value ?? 0;
		return { value: whole + frac, length: mixedUnicode[0].length };
	}

	const asciiFraction = /^(\d+)\s*[\/⁄]\s*(\d+)/.exec(text);
	if (asciiFraction) {
		const num = Number(asciiFraction[1]);
		const den = Number(asciiFraction[2]);
		return { value: den > 0 ? num / den : 0, length: asciiFraction[0].length };
	}

	const singleUnicode = /^([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/.exec(text);
	if (singleUnicode) {
		const frac = UNICODE_VULGAR_FRACTIONS[singleUnicode[1]]?.value ?? 0;
		return { value: frac, length: singleUnicode[0].length };
	}

	const decimal = /^(\d+(?:\.\d+)?|\.\d+)/.exec(text);
	if (decimal) {
		const value = Number(decimal[1]);
		if (Number.isFinite(value)) {
			return { value, length: decimal[0].length };
		}
	}

	return undefined;
}

function canStartQuantity(text: string): boolean {
	if (!text) return false;
	const first = text[0];
	return isAsciiDigit(first) || first === '.' || first in UNICODE_VULGAR_FRACTIONS;
}

function parseLeadingQuantity(text: string): { quantity: number; rest: string } | undefined {
	if (!canStartQuantity(text)) return undefined;
	const normalized = normalizeGroupedDigits(text);
	const first = consumeSingleNumber(normalized);
	if (!first || !Number.isFinite(first.value)) return undefined;

	const afterFirst = normalized.slice(first.length);
	const rangeOp = /^\s*[-\u2013\u2014]\s*/.exec(afterFirst) ?? /^\s+to\s+/i.exec(afterFirst);
	if (rangeOp) {
		const afterOp = afterFirst.slice(rangeOp[0].length);
		const second = consumeSingleNumber(afterOp);
		if (second && isQuantityBoundaryChar(afterOp[second.length])) {
			const rest = afterOp.slice(second.length).trim();
			if (!rest) return { quantity: 0, rest: '' };
			return { quantity: roundParsedQuantity(first.value), rest };
		}
	}

	if (!isQuantityBoundaryChar(afterFirst[0])) return undefined;
	const rest = afterFirst.trim();
	if (!rest) return undefined;
	return { quantity: roundParsedQuantity(first.value), rest };
}

function cleanCandidateName(raw: string, maxNameLength = 100): string {
	let candidate = raw.replace(/^\.?\s+/, '').trim();
	if (/^of$/i.test(candidate)) candidate = '';
	else candidate = candidate.replace(/^of\s+/i, '').trim();
	return stripTrailingIngredientPunctuation(candidate).trim().slice(0, maxNameLength).trim();
}

function secondAlphaWordAfterPrefix(lower: string, prefixLen: number): string {
	const sep = lower[prefixLen];
	if (sep !== ' ' && sep !== '-') return '';
	const remainder = lower.slice(prefixLen + 1).trimStart();
	let end = 0;
	while (end < remainder.length && isAsciiAlpha(remainder[end])) {
		end += 1;
	}
	return remainder.slice(0, end);
}

function isCompoundEggName(text: string): boolean {
	const lower = text.toLowerCase().trim();
	if (lower.startsWith('eggs')) {
		return COMPOUND_EGG_SECOND_WORDS.has(secondAlphaWordAfterPrefix(lower, 4));
	}
	if (lower.startsWith('egg')) {
		return COMPOUND_EGG_SECOND_WORDS.has(secondAlphaWordAfterPrefix(lower, 3));
	}
	return false;
}

function isCompoundWholeName(text: string): boolean {
	const lower = text.toLowerCase().trim();
	if (lower.startsWith('wholemeal') && !isAsciiAlpha(lower[9])) return true;
	if (!lower.startsWith('whole')) return false;
	return COMPOUND_WHOLE_SECOND_WORDS.has(secondAlphaWordAfterPrefix(lower, 5));
}

function matchLeadingContainerBase(
	text: string,
	maxNameLength = 100
): { base: string; rest: string } | undefined {
	const trimmed = text.trim();
	if (!trimmed) return undefined;
	const lower = trimmed.toLowerCase();
	for (const candidate of sortedSizedContainerBases) {
		if (!lower.startsWith(candidate)) continue;
		const after = trimmed.slice(candidate.length);
		if (!/^\.?\s+/.test(after)) continue;
		const name = cleanCandidateName(after, maxNameLength);
		if (name) return { base: candidate, rest: name };
	}
	return undefined;
}

function matchParenthesizedUnit(
	text: string,
	maxNameLength = 100
): { unit: string; name: string } | undefined {
	if (!text.startsWith('(')) return undefined;
	const closeIdx = text.indexOf(')');
	if (closeIdx <= 1) return undefined;
	const inner = text.slice(1, closeIdx);
	if (inner.includes('(')) return undefined;
	const afterParen = text.slice(closeIdx + 1);
	if (!afterParen.startsWith(' ') && !afterParen.startsWith('\t')) return undefined;
	const rawUnit = cleanText(inner).slice(0, 40).trim();
	if (!rawUnit) return undefined;

	const annotations = normalizeUnitAnnotation(rawUnit);
	const hasSizeAnnotation = annotations.some((entry) =>
		Boolean(normalizeQuantityUnitClause(entry))
	);
	if (annotations.length === 0 || hasSizeAnnotation) {
		const containerAfterParen = matchLeadingContainerBase(afterParen, maxNameLength);
		if (containerAfterParen) {
			const resolvedContainer = unitInfo(`${containerAfterParen.base} (${rawUnit})`);
			return {
				unit: resolvedContainer.display.slice(0, 40),
				name: containerAfterParen.rest
			};
		}
	}

	const candidateName = cleanCandidateName(afterParen, maxNameLength);
	if (!candidateName) return undefined;
	const resolved = unitInfo(rawUnit);
	return { unit: resolved.display.slice(0, 40), name: candidateName };
}

function matchAdjacentSizedContainer(
	text: string,
	maxNameLength = 100
): { unit: string; name: string } | undefined {
	if (!canStartQuantity(text)) return undefined;
	const normalized = normalizeGroupedDigits(text);
	const qty = consumeSingleNumber(normalized);
	if (!qty || !(qty.value > 0)) return undefined;
	const afterQty = normalized.slice(qty.length).replace(/^[\s\-–—]+/, '');
	if (!afterQty) return undefined;
	const lowerAfterQty = afterQty.toLowerCase();
	const candidateAliases = unitAliasesByFirstChar.get(lowerAfterQty[0]) ?? [];
	for (const alias of candidateAliases) {
		if (MODIFIER_UNIT_ALIASES.has(alias)) continue;
		const info = unitAliases[alias];
		if (info.dimension !== 'mass' && info.dimension !== 'volume') continue;
		if (!lowerAfterQty.startsWith(alias)) continue;
		const afterSizeUnit = afterQty.slice(alias.length);
		if (!/^\.?\s+/.test(afterSizeUnit)) continue;
		const container = matchLeadingContainerBase(
			afterSizeUnit.replace(/^\.?\s+/, ''),
			maxNameLength
		);
		if (container) {
			const resolved = unitInfo(
				`${container.base} (${roundParsedQuantity(qty.value)} ${info.display})`
			);
			return { unit: resolved.display.slice(0, 40), name: container.rest };
		}
	}
	return undefined;
}

function matchUnitAlias(
	text: string,
	excludeModifiers: boolean,
	maxNameLength = 100
): { unit: string; name: string } | undefined {
	const parenMatch = matchParenthesizedUnit(text, maxNameLength);
	if (parenMatch) return parenMatch;
	if (!text) return undefined;

	const lowerText = text.toLowerCase();
	const candidateAliases = unitAliasesByFirstChar.get(lowerText[0]) ?? [];
	for (const alias of candidateAliases) {
		if (excludeModifiers && MODIFIER_UNIT_ALIASES.has(alias)) continue;
		if (!lowerText.startsWith(alias)) continue;
		if (alias === 'whole' && isCompoundWholeName(text)) continue;
		if ((alias === 'egg' || alias === 'eggs') && isCompoundEggName(text)) continue;
		const afterAlias = text.slice(alias.length);
		if (!/^\.?\s+/.test(afterAlias)) continue;
		const trimmedAfterAlias = afterAlias.replace(/^\.?\s+/, '');
		if (
			unitAliases[alias].system === 'count' &&
			!MODIFIER_UNIT_ALIASES.has(alias) &&
			trimmedAfterAlias.startsWith('(')
		) {
			const closeIdx = trimmedAfterAlias.indexOf(')');
			if (closeIdx > 1 && !trimmedAfterAlias.slice(1, closeIdx).includes('(')) {
				const parenPart = trimmedAfterAlias.slice(0, closeIdx + 1);
				const afterParen = trimmedAfterAlias.slice(closeIdx + 1);
				if (afterParen.startsWith(' ') || afterParen.startsWith('\t')) {
					const nameAfterParen = cleanCandidateName(afterParen, maxNameLength);
					if (nameAfterParen) {
						const inner = cleanText(parenPart.slice(1, -1));
						const annotations = normalizeUnitAnnotation(inner);
						const hasSizeAnnotation = annotations.some((entry) =>
							Boolean(normalizeQuantityUnitClause(entry))
						);
						if (annotations.length === 0 || hasSizeAnnotation || SIZED_CONTAINER_BASES.has(alias)) {
							const combined = unitInfo(`${unitAliases[alias].display} ${parenPart}`);
							return {
								unit: combined.display.slice(0, 40),
								name: nameAfterParen
							};
						}
					}
				}
			}
		}
		const candidateName = cleanCandidateName(afterAlias, maxNameLength);
		if (candidateName) {
			return {
				unit: unitAliases[alias].display,
				name: candidateName
			};
		}
	}
	return undefined;
}

function stripTrailingPreparationClauses(text: string): string {
	if (!text.includes(',')) return text;
	const chunks = splitUnprotectedLineCommas(text);
	if (chunks.length <= 1) return text;
	let keepCount = chunks.length;
	while (keepCount > 1) {
		const tail = chunks[keepCount - 1].trim();
		if (tail && isPreparationClause(tail)) {
			keepCount -= 1;
		} else {
			break;
		}
	}
	if (keepCount === chunks.length) return text;
	const head = chunks.slice(0, keepCount).join(',').trim();
	return head || text;
}

export function isBracketOnlySegment(value: string): boolean {
	return (
		value.startsWith('[') &&
		value.endsWith(']') &&
		value.indexOf('[', 1) === -1 &&
		value.indexOf(']', 1) === value.length - 1
	);
}

function isIngredientDelimiter(code: number): boolean {
	return code === 44 || code === 59 || code === 10 || code === 13;
}

function stripTrailingIngredientPunctuation(value: string): string {
	let end = value.length;
	while (end > 0) {
		const ch = value[end - 1];
		if (ch !== '.' && ch !== ',' && ch !== ';' && ch !== ':') break;
		end -= 1;
	}
	return end === value.length ? value : value.slice(0, end);
}

export function hasNonPositiveLeadingQuantity(raw: string): boolean {
	let working = raw.trim().replace(/\s+/g, ' ');
	working = working.replace(/^[-*•]\s+/, '').trim();
	working = stripTrailingIngredientPunctuation(working).trim();
	if (!working || isBracketOnlySegment(working)) return false;
	const outerBracket = extractTrailingCategoryBracket(working);
	const hadOuterCategory = outerBracket.body !== working;
	working = outerBracket.body;
	const strippedPrep = stripTrailingPreparationClauses(working);
	if (strippedPrep !== working) {
		working = stripTrailingIngredientPunctuation(strippedPrep).trim();
		if (!hadOuterCategory) {
			working = extractTrailingCategoryBracket(working).body;
		}
	}
	if (!working) return false;
	const leading = parseLeadingQuantity(working);
	return leading !== undefined && !(leading.quantity > 0);
}

export function parseIngredientLine(
	raw: string,
	options?: { maxNameLength?: number }
): ParsedIngredient | undefined {
	const maxNameLength = options?.maxNameLength ?? 100;
	let working = raw.trim().replace(/\s+/g, ' ');
	working = working.replace(/^[-*•]\s+/, '').trim();
	working = stripTrailingIngredientPunctuation(working).trim();
	if (!working || isBracketOnlySegment(working)) return undefined;

	let category = 'Pantry';
	const outerBracket = extractTrailingCategoryBracket(working);
	const hadOuterCategory = outerBracket.body !== working;
	working = outerBracket.body;
	if (outerBracket.category) category = outerBracket.category;

	const strippedPrep = stripTrailingPreparationClauses(working);
	if (strippedPrep !== working) {
		working = stripTrailingIngredientPunctuation(strippedPrep).trim();
		if (!hadOuterCategory) {
			const innerBracket = extractTrailingCategoryBracket(working);
			working = innerBracket.body;
			if (innerBracket.category) category = innerBracket.category;
		}
	}
	if (!working || /^[\d\s\/⁄.,\-\u2013\u2014¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]+$/.test(working)) {
		return undefined;
	}

	const leading = parseLeadingQuantity(working);
	if (!leading) {
		const name = working.slice(0, maxNameLength).trim();
		return name ? { name, quantity: 1, unit: 'each', category } : undefined;
	}
	if (!(leading.quantity > 0)) return undefined;

	const { quantity } = leading;
	const rest = leading.rest.replace(/^(?:[xX](?:\s+|$)|\u00d7\s*)/, '').trim();
	if (!rest) return undefined;

	const sizePrefix = /^(?:extra[- ]large|small|medium|large|whole)\s+(.+)$/i.exec(rest);
	if (sizePrefix) {
		const realUnitAfterSize = matchUnitAlias(sizePrefix[1].trim(), true, maxNameLength);
		if (realUnitAfterSize) {
			return {
				name: realUnitAfterSize.name,
				quantity,
				unit: realUnitAfterSize.unit,
				category
			};
		}
	}

	const matchedUnit =
		matchUnitAlias(rest, false, maxNameLength) ?? matchAdjacentSizedContainer(rest, maxNameLength);
	if (matchedUnit) {
		return {
			name: matchedUnit.name,
			quantity,
			unit: matchedUnit.unit,
			category
		};
	}

	const fallbackName = stripTrailingIngredientPunctuation(rest.replace(/^of\s+/i, ''))
		.trim()
		.slice(0, maxNameLength)
		.trim();
	return fallbackName ? { name: fallbackName, quantity, unit: 'each', category } : undefined;
}

export function splitIngredientSegments(input: string): string[] {
	const length = input.length;
	if (length === 0) return [''];

	const thousandsMask = input.includes(',') ? computeThousandsMask(input) : undefined;
	const parenMask = input.includes('(') ? computeBalancedParenMask(input) : undefined;

	const advanceBracketCursor = (cursor: number, minPos: number): number => {
		let pos = cursor < minPos ? minPos : cursor;
		while (pos < length) {
			const code = input.charCodeAt(pos);
			if (code === 91 || code === 93) break;
			pos += 1;
		}
		return pos;
	};

	const isProtectedDelimiterRun = (
		start: number,
		end: number,
		bCursor: number
	): { protected: boolean; nextBracketCursor: number } => {
		const nextBC = advanceBracketCursor(bCursor, end);
		if (nextBC < length && input.charCodeAt(nextBC) === 93) {
			return { protected: true, nextBracketCursor: nextBC };
		}
		if (parenMask && parenMask[start] === 1) {
			return { protected: true, nextBracketCursor: nextBC };
		}
		if (
			thousandsMask &&
			end === start + 1 &&
			input.charCodeAt(start) === 44 &&
			thousandsMask[start] === 1
		) {
			return { protected: true, nextBracketCursor: nextBC };
		}
		return { protected: false, nextBracketCursor: nextBC };
	};

	const segments: string[] = [];
	let segmentStart = 0;
	let hasIngredientHead = false;
	let bracketCursor = 0;
	let i = 0;

	while (i < length) {
		if (!isIngredientDelimiter(input.charCodeAt(i))) {
			i += 1;
			continue;
		}
		let runEnd = i + 1;
		while (runEnd < length && isIngredientDelimiter(input.charCodeAt(runEnd))) {
			runEnd += 1;
		}
		const runCheck = isProtectedDelimiterRun(i, runEnd, bracketCursor);
		bracketCursor = runCheck.nextBracketCursor;
		if (runCheck.protected) {
			i = runEnd;
			continue;
		}

		if (runEnd === i + 1 && input.charCodeAt(i) === 44) {
			if (!hasIngredientHead) {
				const headTrimmed = input.slice(segmentStart, i).trim();
				if (headTrimmed && !isBracketOnlySegment(headTrimmed)) {
					hasIngredientHead = true;
				}
			}
			if (hasIngredientHead) {
				let cursor = runEnd;
				let peekBC = bracketCursor;
				while (cursor < length) {
					if (!isIngredientDelimiter(input.charCodeAt(cursor))) {
						cursor += 1;
						continue;
					}
					let nextRunEnd = cursor + 1;
					while (nextRunEnd < length && isIngredientDelimiter(input.charCodeAt(nextRunEnd))) {
						nextRunEnd += 1;
					}
					const peek = isProtectedDelimiterRun(cursor, nextRunEnd, peekBC);
					peekBC = peek.nextBracketCursor;
					if (peek.protected) {
						cursor = nextRunEnd;
						continue;
					}
					break;
				}
				const nextClause = input.slice(runEnd, cursor).trim();
				const { body } = extractTrailingCategoryBracket(nextClause);
				if (isPreparationClause(body)) {
					bracketCursor = peekBC;
					i = cursor;
					continue;
				}
				segments.push(input.slice(segmentStart, i));
				segmentStart = runEnd;
				hasIngredientHead = false;
				bracketCursor = peekBC;
				i = cursor;
				continue;
			}
		}

		segments.push(input.slice(segmentStart, i));
		segmentStart = runEnd;
		hasIngredientHead = false;
		i = runEnd;
	}

	segments.push(input.slice(segmentStart));
	return segments;
}

export function parseIngredientBatch(input: string): ParsedIngredientBatch {
	const items: ParsedIngredient[] = [];
	let rejectedCount = 0;
	const nonEmpty: string[] = [];
	for (const segment of splitIngredientSegments(input)) {
		const trimmed = segment.trim();
		if (trimmed) nonEmpty.push(trimmed);
	}
	for (let i = 0; i < nonEmpty.length; i += 1) {
		const normalized =
			nonEmpty.length > 1 && i > 0 ? nonEmpty[i].replace(/^([-*•]\s+)?and\s+/i, '$1') : nonEmpty[i];
		const parsed = parseIngredientLine(normalized);
		if (parsed) items.push(parsed);
		else rejectedCount += 1;
	}
	return { items, rejectedCount };
}

export function parseIngredientLines(input: string): ParsedIngredient[] {
	return parseIngredientBatch(input).items;
}

export function roundShoppingQuantity(value: number): number {
	const rounded = Math.round(value * 1_000_000) / 1_000_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

function selectShoppingUnit(
	remainingBase: number,
	demandUnits: Iterable<UnitInfo>,
	offsetUnits: Iterable<UnitInfo> = []
): UnitInfo | undefined {
	const seenByDisplay = new Map<string, UnitInfo>();
	let maxDemandFactor = -Infinity;
	for (const unit of demandUnits) {
		seenByDisplay.set(unit.display, unit);
		if (unit.factor > maxDemandFactor) maxDemandFactor = unit.factor;
	}
	if (seenByDisplay.size === 0) return undefined;

	for (const unit of offsetUnits) {
		if (unit.factor <= maxDemandFactor) {
			seenByDisplay.set(unit.display, unit);
		}
	}
	const sortedSeen = [...seenByDisplay.values()].sort((a, b) => b.factor - a.factor);

	const readableSeen = sortedSeen.find(
		(unit) =>
			roundShoppingQuantity(remainingBase / unit.factor) >= minReadableShoppingQuantity(unit)
	);
	if (readableSeen) return readableSeen;

	const anchor = sortedSeen[sortedSeen.length - 1];
	const smallerUnits = canonicalUnits
		.filter(
			(unit) =>
				unit.dimension === anchor.dimension &&
				unit.system === anchor.system &&
				unit.factor < anchor.factor &&
				!SKIPPED_DOWNSCALE_UNITS.has(unit.display)
		)
		.sort((a, b) => b.factor - a.factor);
	return (
		smallerUnits.find(
			(unit) =>
				roundShoppingQuantity(remainingBase / unit.factor) >= minReadableShoppingQuantity(unit)
		) ??
		smallerUnits[smallerUnits.length - 1] ??
		anchor
	);
}

/**
 * Clamp negligible base remainders up to 0.00001 to zero, pick a readable unit
 * from demand/bounded offset units or downscale within its unit system, and round to 0.000001.
 */
export function resolveShoppingQuantity(
	rawRemainingBase: number,
	demandUnits: Iterable<UnitInfo>,
	offsetUnits: Iterable<UnitInfo> = []
): { quantity: number; unit: UnitInfo } | undefined {
	if (!Number.isFinite(rawRemainingBase) || rawRemainingBase <= BASE_REMAINDER_EPSILON)
		return undefined;
	const unit = selectShoppingUnit(rawRemainingBase, demandUnits, offsetUnits);
	if (!unit) return undefined;
	const quantity = roundShoppingQuantity(rawRemainingBase / unit.factor);
	if (quantity <= 0) return undefined;
	return { quantity, unit };
}

/**
 * Format scaled recipe ingredient quantities: at most two decimal places from 0.1 upward,
 * and two significant digits in plain decimal form for positive values below 0.1.
 */
export function formatRecipeQuantity(value: number): string {
	if (!Number.isFinite(value)) return '—';
	if (value <= 0) return '0';
	if (value >= 0.1) return String(Number(value.toFixed(2)));
	const precise = value.toPrecision(2);
	const exponential = /^(\d)(?:\.(\d+))?e-(\d+)$/i.exec(precise);
	if (exponential) {
		const digits = `${exponential[1]}${exponential[2] ?? ''}`.replace(/0+$/, '');
		return `0.${'0'.repeat(Number(exponential[3]) - 1)}${digits}`;
	}
	return String(Number(precise));
}

export type CalendarDate = { year: number; month: number; day: number };

const ISO_CALENDAR_DATE_RE =
	/^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;

export function parseCalendarDate(value: string): CalendarDate | undefined {
	const match = ISO_CALENDAR_DATE_RE.exec(value.trim());
	if (!match) return undefined;
	const year = Number(match[1]);
	const month = Number(match[2]) - 1;
	const day = Number(match[3]);
	const parsed = new Date(0);
	parsed.setUTCFullYear(year, month, day);
	parsed.setUTCHours(0, 0, 0, 0);
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month ||
		parsed.getUTCDate() !== day
	)
		return undefined;
	return { year, month, day };
}

export function dateOrdinal(date: CalendarDate): number {
	const utcDate = new Date(0);
	utcDate.setUTCFullYear(date.year, date.month, date.day);
	utcDate.setUTCHours(0, 0, 0, 0);
	return Math.floor(utcDate.getTime() / 86_400_000);
}

function localCalendarDate(value: Date): CalendarDate {
	return { year: value.getFullYear(), month: value.getMonth(), day: value.getDate() };
}

/** Return milliseconds until the next local calendar midnight (at least 250ms). */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const nextMidnight = new Date(
		safeNow.getFullYear(),
		safeNow.getMonth(),
		safeNow.getDate() + 1,
		0,
		0,
		0,
		50
	);
	return Math.max(250, nextMidnight.getTime() - safeNow.getTime());
}

export type ExpiryStatus = 'expired' | 'soon' | 'fresh' | 'unknown';

/** Classify an expiry by local calendar day; date-only and ISO strings never shift by timezone. */
export function expiryStatus(expires?: string, now: Date = new Date()): ExpiryStatus {
	if (!expires?.trim() || !Number.isFinite(now.getTime())) return 'unknown';
	const expiry = parseCalendarDate(expires);
	if (!expiry) return 'unknown';
	const today = localCalendarDate(now);
	const daysUntilExpiry = dateOrdinal(expiry) - dateOrdinal(today);
	if (daysUntilExpiry < 0) return 'expired';
	if (daysUntilExpiry <= 3) return 'soon';
	return 'fresh';
}

export type IndexedPantryLot = {
	pantryIndex: number;
	quantity: number;
	unitFactor: number;
	quantityBase: number;
	expiry: Exclude<ExpiryStatus, 'expired'>;
	priority: number;
	index: number;
};

export type PantryLotIndex = Map<string, IndexedPantryLot[]>;

export type PantryReadinessFilter = 'ready' | 'almost' | 'any';

export type RecipePantryMatch = {
	matchedCount: number;
	available: number;
	expiring: number;
	totalRequired: number;
	coveredCount: number;
	missingCount: number;
};

export function matchesPantryReadiness(
	match: RecipePantryMatch,
	readiness: PantryReadinessFilter = 'any'
): boolean {
	if (readiness === 'ready') {
		return match.totalRequired > 0 && match.missingCount === 0;
	}
	if (readiness === 'almost') {
		return match.available > 0 && match.missingCount >= 1 && match.missingCount <= 2;
	}
	return match.available > 0;
}

function roundLotQuantity(value: number): number {
	const rounded = Math.round(value * 1_000_000) / 1_000_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

/** Index positive, non-expired pantry stock by normalized name and unit dimension. */
export function indexUsablePantry(pantry: Ingredient[], now: Date = new Date()): PantryLotIndex {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const index: PantryLotIndex = new Map();
	for (let pantryIndex = 0; pantryIndex < pantry.length; pantryIndex++) {
		const item = pantry[pantryIndex];
		if (!Number.isFinite(item.quantity) || !(item.quantity > 0) || !item.unit.trim()) continue;
		const expiry = expiryStatus(item.expires, safeNow);
		if (expiry === 'expired' || (Boolean(item.expires?.trim()) && expiry === 'unknown')) continue;
		const normalizedName = normalizeName(item.name);
		if (!normalizedName) continue;
		const unit = unitInfo(item.unit);
		const key = `${normalizedName}\u0000${unit.dimension}`;
		const parsedExpiry = item.expires?.trim() ? parseCalendarDate(item.expires) : undefined;
		const priority = parsedExpiry ? dateOrdinal(parsedExpiry) : Number.MAX_SAFE_INTEGER;
		const lots = index.get(key) ?? [];
		lots.push({
			pantryIndex,
			quantity: item.quantity,
			unitFactor: unit.factor,
			quantityBase: item.quantity * unit.factor,
			expiry,
			priority,
			index: lots.length
		});
		index.set(key, lots);
	}
	for (const lots of index.values()) {
		lots.sort((a, b) => a.priority - b.priority || a.pantryIndex - b.pantryIndex);
	}
	return index;
}

type WorkingLot = {
	pantryIndex: number;
	unitFactor: number;
	initialQuantity: number;
	remainingQuantity: number;
	initialBase: number;
	remainingBase: number;
	expiry: Exclude<ExpiryStatus, 'expired'>;
};

const EMPTY_CONSUMED_LOTS: WorkingLot[] = [];
const EMPTY_UNCOVERED_BY_BUCKET = new Map<string, number>();

function allocateRecipePantry(
	recipe: Recipe,
	pantryOrIndex: Ingredient[] | PantryLotIndex,
	options: { servings?: number; now?: Date; trackConsumption?: boolean } = {}
): RecipePantryMatch & { consumedLots: WorkingLot[]; uncoveredByBucket: Map<string, number> } {
	const trackConsumption = Boolean(options.trackConsumption);
	const emptyResult = (totalRequired = 0) => ({
		matchedCount: 0,
		available: 0,
		expiring: 0,
		totalRequired,
		coveredCount: 0,
		missingCount: totalRequired,
		consumedLots: trackConsumption ? [] : EMPTY_CONSUMED_LOTS,
		uncoveredByBucket: trackConsumption ? new Map<string, number>() : EMPTY_UNCOVERED_BY_BUCKET
	});
	if (!recipe.ingredients.length) {
		return emptyResult();
	}

	const rawNow = options.now ?? new Date();
	const safeNow = Number.isFinite(rawNow.getTime()) ? rawNow : new Date();
	const index = Array.isArray(pantryOrIndex)
		? indexUsablePantry(pantryOrIndex, safeNow)
		: pantryOrIndex;
	if (!trackConsumption && index.size === 0) {
		const requiredBuckets = new Set<string>();
		for (const ingredient of recipe.ingredients) {
			if (
				!Number.isFinite(ingredient.quantity) ||
				!(ingredient.quantity > 0) ||
				!ingredient.unit.trim()
			) {
				continue;
			}
			const normalizedName = normalizeName(ingredient.name);
			if (!normalizedName) continue;
			const unit = unitInfo(ingredient.unit);
			requiredBuckets.add(`${normalizedName}\u0000${unit.dimension}`);
		}
		return emptyResult(requiredBuckets.size);
	}
	const scale =
		options.servings !== undefined &&
		Number.isFinite(recipe.servings) &&
		recipe.servings > 0 &&
		Number.isFinite(options.servings) &&
		options.servings > 0
			? options.servings / recipe.servings
			: 1;
	const remainingByBucket = new Map<string, WorkingLot[]>();
	const buckets = new Map<
		string,
		{
			requiredBase: number;
			allocatedBase: number;
			expiringBase: number;
			uncoveredBase: number;
		}
	>();
	let matchedCount = 0;

	for (const ingredient of recipe.ingredients) {
		if (
			!Number.isFinite(ingredient.quantity) ||
			!(ingredient.quantity > 0) ||
			!ingredient.unit.trim()
		) {
			continue;
		}
		const normalizedName = normalizeName(ingredient.name);
		if (!normalizedName) continue;
		const unit = unitInfo(ingredient.unit);
		const key = `${normalizedName}\u0000${unit.dimension}`;
		const scaledNeed = ingredient.quantity * scale;
		const requiredBase = scaledNeed * unit.factor;
		let lots = remainingByBucket.get(key);
		if (!lots) {
			const indexedLots = index.get(key);
			if (indexedLots?.length) {
				lots = indexedLots.map((lot) => {
					const initialQuantity = Number.isFinite(lot.quantity)
						? lot.quantity
						: lot.quantityBase / lot.unitFactor;
					return {
						pantryIndex: lot.pantryIndex,
						unitFactor: lot.unitFactor,
						initialQuantity,
						remainingQuantity: initialQuantity,
						initialBase: lot.quantityBase,
						remainingBase: lot.quantityBase,
						expiry: lot.expiry
					};
				});
				remainingByBucket.set(key, lots);
			}
		}

		let needInUnit = scaledNeed;
		let allocatedBase = 0;
		let expiringBase = 0;
		if (lots) {
			for (const lot of lots) {
				if (!(needInUnit > 0)) break;
				if (!(lot.remainingQuantity > 0) || !(lot.unitFactor > 0)) continue;
				const availableInUnit =
					lot.unitFactor === unit.factor
						? lot.remainingQuantity
						: (lot.remainingQuantity * lot.unitFactor) / unit.factor;
				if (!(availableInUnit > 0)) continue;
				if (needInUnit >= availableInUnit) {
					const usedBase = lot.remainingBase;
					lot.remainingQuantity = 0;
					lot.remainingBase = 0;
					needInUnit = Math.max(0, needInUnit - availableInUnit);
					allocatedBase += usedBase;
					if (lot.expiry === 'soon') expiringBase += usedBase;
				} else {
					const usedInUnit = needInUnit;
					const usedBase = usedInUnit * unit.factor;
					const remainingInUnit = availableInUnit - usedInUnit;
					lot.remainingQuantity =
						lot.unitFactor === unit.factor
							? Math.max(0, remainingInUnit)
							: Math.max(0, (remainingInUnit * unit.factor) / lot.unitFactor);
					lot.remainingBase = lot.remainingQuantity * lot.unitFactor;
					needInUnit = 0;
					allocatedBase += usedBase;
					if (lot.expiry === 'soon') expiringBase += usedBase;
				}
			}
		}
		if (allocatedBase > 0) matchedCount++;

		const bucket = buckets.get(key) ?? {
			requiredBase: 0,
			allocatedBase: 0,
			expiringBase: 0,
			uncoveredBase: 0
		};
		bucket.requiredBase += requiredBase;
		bucket.allocatedBase += allocatedBase;
		bucket.expiringBase += expiringBase;
		if (needInUnit > 0) bucket.uncoveredBase += needInUnit * unit.factor;
		buckets.set(key, bucket);
	}

	let consumedLots: WorkingLot[] = EMPTY_CONSUMED_LOTS;
	let uncoveredByBucket: Map<string, number> = EMPTY_UNCOVERED_BY_BUCKET;
	if (trackConsumption) {
		consumedLots = [];
		for (const lots of remainingByBucket.values()) {
			for (const lot of lots) {
				if (lot.remainingQuantity < lot.initialQuantity || lot.remainingBase < lot.initialBase) {
					consumedLots.push(lot);
				}
			}
		}

		uncoveredByBucket = new Map<string, number>();
		for (const [key, bucket] of buckets) {
			if (bucket.uncoveredBase > 0) uncoveredByBucket.set(key, bucket.uncoveredBase);
		}
	}

	if (!buckets.size) {
		return {
			matchedCount,
			available: 0,
			expiring: 0,
			totalRequired: 0,
			coveredCount: 0,
			missingCount: 0,
			consumedLots,
			uncoveredByBucket
		};
	}
	let availabilitySum = 0;
	let expiringSum = 0;
	let missingCount = 0;
	for (const bucket of buckets.values()) {
		if (bucket.uncoveredBase > 0) missingCount += 1;
		availabilitySum +=
			bucket.uncoveredBase === 0 ? 1 : Math.min(1, bucket.allocatedBase / bucket.requiredBase);
		expiringSum += Math.min(1, bucket.expiringBase / bucket.requiredBase);
	}
	const totalRequired = buckets.size;
	const coveredCount = totalRequired - missingCount;
	return {
		matchedCount,
		available: availabilitySum / totalRequired,
		expiring: expiringSum / totalRequired,
		totalRequired,
		coveredCount,
		missingCount,
		consumedLots,
		uncoveredByBucket
	};
}

/**
 * Allocate usable compatible pantry stock across a recipe's ingredients, deducting consumed
 * lot balances so split ingredient lines never count shared stock twice.
 */
export function matchRecipePantry(
	recipe: Recipe,
	pantryOrIndex: Ingredient[] | PantryLotIndex,
	now: Date = new Date()
): RecipePantryMatch {
	const { matchedCount, available, expiring, totalRequired, coveredCount, missingCount } =
		allocateRecipePantry(recipe, pantryOrIndex, {
			now
		});
	return { matchedCount, available, expiring, totalRequired, coveredCount, missingCount };
}

/**
 * Deduct a recipe's scaled ingredient quantities from usable compatible pantry lots using the
 * shared lot allocator, returning updated pantry stock and any uncovered demand in base units.
 */
export function consumeRecipeFromPantry(
	pantry: Ingredient[],
	recipe: Recipe,
	servings: number,
	now: Date = new Date()
): { pantry: Ingredient[]; uncoveredByBucket: Map<string, number> } {
	const remaining = pantry.map((item) => ({ ...item }));
	if (!Number.isFinite(servings) || !(servings > 0)) {
		return { pantry: remaining, uncoveredByBucket: new Map() };
	}
	const { consumedLots, uncoveredByBucket } = allocateRecipePantry(recipe, pantry, {
		servings,
		now,
		trackConsumption: true
	});
	for (const lot of consumedLots) {
		const item = remaining[lot.pantryIndex];
		if (!item || !(lot.unitFactor > 0)) continue;
		const baseline = Math.max(
			item.restockQuantity !== undefined && Number.isFinite(item.restockQuantity)
				? item.restockQuantity
				: 0,
			roundLotQuantity(Math.min(1_000_000, item.quantity))
		);
		remaining[lot.pantryIndex] = {
			...item,
			quantity: roundLotQuantity(Math.max(0, lot.remainingQuantity)),
			...(baseline > 0 ? { restockQuantity: baseline } : {})
		};
	}
	return { pantry: remaining, uncoveredByBucket };
}

/**
 * Deduct a recipe's scaled ingredient quantities from usable compatible pantry lots using the
 * shared lot allocator, consuming soonest-expiring lots first and never going below zero.
 */
export function deductRecipeFromPantry(
	pantry: Ingredient[],
	recipe: Recipe,
	servings: number,
	now: Date = new Date()
): Ingredient[] {
	return consumeRecipeFromPantry(pantry, recipe, servings, now).pantry;
}

type ShoppingRequirement = {
	quantityBase: number;
	mealOrdinal?: number;
	chronologicalOrdinal?: number;
	slotRank?: number;
	canUsePantry: boolean;
	allocatedBase: number;
	allocatedOffsetUnits: UnitInfo[];
};

export type ScopedMealPlanInput = {
	scopeKey: string;
	meals: Meal[];
};

function collectPantryLotsByBucket(
	pantry: Ingredient[],
	bucketKeys: ReadonlySet<string>
): Map<
	string,
	Array<{ quantityBase: number; unit: UnitInfo; expiryOrdinal?: number; index: number }>
> {
	const pantryByBucket = new Map<
		string,
		Array<{ quantityBase: number; unit: UnitInfo; expiryOrdinal?: number; index: number }>
	>();
	for (const item of pantry) {
		if (!Number.isFinite(item.quantity) || !(item.quantity > 0) || !item.unit.trim()) continue;
		const normalizedName = normalizeName(item.name);
		const unit = unitInfo(item.unit);
		const key = `${normalizedName}\u0000${unit.dimension}`;
		if (!bucketKeys.has(key)) continue;
		const rawExpires = item.expires?.trim();
		let expiryOrdinal: number | undefined;
		if (rawExpires) {
			const parsedExpiry = parseCalendarDate(rawExpires);
			if (!parsedExpiry) continue;
			expiryOrdinal = dateOrdinal(parsedExpiry);
		}
		const lots = pantryByBucket.get(key) ?? [];
		lots.push({
			quantityBase: item.quantity * unit.factor,
			unit,
			expiryOrdinal,
			index: lots.length
		});
		pantryByBucket.set(key, lots);
	}
	return pantryByBucket;
}

function allocateBucketRequirements(
	requirementsByBucket: ReadonlyMap<string, ShoppingRequirement[]>,
	pantryByBucket: ReadonlyMap<
		string,
		Array<{ quantityBase: number; unit: UnitInfo; expiryOrdinal?: number; index: number }>
	>
): void {
	for (const [key, rawRequirements] of requirementsByBucket) {
		const lots = (pantryByBucket.get(key) ?? []).sort((a, b) => {
			const priorityA = a.expiryOrdinal ?? Number.MAX_SAFE_INTEGER;
			const priorityB = b.expiryOrdinal ?? Number.MAX_SAFE_INTEGER;
			return priorityA - priorityB || a.index - b.index;
		});
		if (lots.length === 0) continue;
		const requirements = [...rawRequirements].sort((a, b) => {
			const orderA = a.chronologicalOrdinal ?? a.mealOrdinal ?? Number.MAX_SAFE_INTEGER;
			const orderB = b.chronologicalOrdinal ?? b.mealOrdinal ?? Number.MAX_SAFE_INTEGER;
			return orderA - orderB || (a.slotRank ?? 3) - (b.slotRank ?? 3);
		});
		for (const requirement of requirements) {
			if (!requirement.canUsePantry || requirement.mealOrdinal === undefined) continue;
			let need = requirement.quantityBase;
			for (const lot of lots) {
				if (need <= 0) break;
				if (
					!(lot.quantityBase > 0) ||
					(lot.expiryOrdinal !== undefined && lot.expiryOrdinal < requirement.mealOrdinal)
				)
					continue;
				const used = Math.min(need, lot.quantityBase);
				if (used > 0) {
					lot.quantityBase -= used;
					need -= used;
					requirement.allocatedBase += used;
					requirement.allocatedOffsetUnits.push(lot.unit);
				}
			}
		}
	}
}

function finalizeShoppingBuckets(
	buckets: Iterable<{
		name: string;
		normalizedName: string;
		units: UnitInfo[];
		offsetUnits: UnitInfo[];
		quantityBase: number;
		pantryBase: number;
	}>
): ShoppingItem[] {
	return [...buckets]
		.flatMap((bucket) => {
			const resolved = resolveShoppingQuantity(
				bucket.quantityBase - bucket.pantryBase,
				bucket.units,
				bucket.offsetUnits
			);
			if (!resolved) return [];
			return [
				{
					id: `shopping-${bucket.normalizedName.replace(/[^a-z0-9]+/g, '-')}-${resolved.unit.display.replace(/[^a-z0-9]+/g, '-')}`,
					name: bucket.name,
					quantity: resolved.quantity,
					unit: resolved.unit.display,
					checked: false
				}
			];
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Allocate usable non-expired pantry lots once in chronological meal order across multiple
 * active meal-plan scopes, returning generated deficit items per scope key without mutating
 * or persisting reservation state on `pantry`.
 */
export function buildScopedShoppingLists(
	recipes: Recipe[],
	pantry: Ingredient[],
	scopedMeals: ReadonlyArray<ScopedMealPlanInput>,
	now: Date = new Date()
): Map<string, ShoppingItem[]> {
	const result = new Map<string, ShoppingItem[]>();
	for (const entry of scopedMeals) {
		result.set(entry.scopeKey, []);
	}
	if (recipes.length === 0 || scopedMeals.length === 0) return result;

	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const todayOrdinal = dateOrdinal(localCalendarDate(safeNow));
	const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));

	type MealIngredientAllocation = {
		key: string;
		name: string;
		normalizedName: string;
		unit: UnitInfo;
		requirement: ShoppingRequirement;
	};

	const allocationsByMeal = new Map<string | Meal, MealIngredientAllocation[]>();
	const requirementsByBucket = new Map<string, ShoppingRequirement[]>();
	const activeBucketKeys = new Set<string>();

	const getMealIdentity = (meal: Meal): string | Meal => {
		const trimmedId = meal.id.trim();
		return trimmedId ? trimmedId : meal;
	};

	for (const { meals } of scopedMeals) {
		for (const meal of meals) {
			const identity = getMealIdentity(meal);
			if (allocationsByMeal.has(identity)) continue;
			if (
				meal.recipeId === undefined ||
				meal.servings === undefined ||
				!Number.isFinite(meal.servings) ||
				meal.servings <= 0
			) {
				allocationsByMeal.set(identity, []);
				continue;
			}
			const recipe = recipesById.get(meal.recipeId);
			if (!recipe) {
				allocationsByMeal.set(identity, []);
				continue;
			}
			const trimmedDate = meal.date.trim();
			const parsedMealDate = trimmedDate ? parseCalendarDate(trimmedDate) : undefined;
			const rawMealOrdinal = parsedMealDate ? dateOrdinal(parsedMealDate) : undefined;
			const mealOrdinal = trimmedDate
				? rawMealOrdinal !== undefined
					? Math.max(todayOrdinal, rawMealOrdinal)
					: undefined
				: todayOrdinal;
			const chronologicalOrdinal = trimmedDate ? rawMealOrdinal : todayOrdinal;
			const slotRank =
				meal.slot === 'Breakfast' ? 0 : meal.slot === 'Lunch' ? 1 : meal.slot === 'Dinner' ? 2 : 3;
			const hasServingBaseline = Number.isFinite(recipe.servings) && recipe.servings > 0;
			const scale = hasServingBaseline ? meal.servings / recipe.servings : 1;
			const mealAllocations: MealIngredientAllocation[] = [];
			for (const ingredient of recipe.ingredients) {
				if (
					!Number.isFinite(ingredient.quantity) ||
					!(ingredient.quantity > 0) ||
					!ingredient.unit.trim()
				)
					continue;
				const normalizedName = normalizeName(ingredient.name);
				const unit = unitInfo(ingredient.unit);
				const key = `${normalizedName}\u0000${unit.dimension}`;
				const requirement: ShoppingRequirement = {
					quantityBase: ingredient.quantity * scale * unit.factor,
					mealOrdinal,
					chronologicalOrdinal,
					slotRank,
					canUsePantry: hasServingBaseline && mealOrdinal !== undefined,
					allocatedBase: 0,
					allocatedOffsetUnits: []
				};
				mealAllocations.push({
					key,
					name: ingredient.name.trim(),
					normalizedName,
					unit,
					requirement
				});
				activeBucketKeys.add(key);
				const list = requirementsByBucket.get(key);
				if (list) list.push(requirement);
				else requirementsByBucket.set(key, [requirement]);
			}
			allocationsByMeal.set(identity, mealAllocations);
		}
	}

	if (activeBucketKeys.size === 0) return result;

	const pantryByBucket = collectPantryLotsByBucket(pantry, activeBucketKeys);
	allocateBucketRequirements(requirementsByBucket, pantryByBucket);

	for (const { scopeKey, meals } of scopedMeals) {
		if (meals.length === 0) {
			result.set(scopeKey, []);
			continue;
		}
		const scopeBuckets = new Map<
			string,
			{
				name: string;
				normalizedName: string;
				units: UnitInfo[];
				offsetUnits: UnitInfo[];
				quantityBase: number;
				pantryBase: number;
			}
		>();
		const seenMealIdentities = new Set<string | Meal>();
		for (const meal of meals) {
			const identity = getMealIdentity(meal);
			if (seenMealIdentities.has(identity)) continue;
			seenMealIdentities.add(identity);
			const mealAllocations = allocationsByMeal.get(identity);
			if (!mealAllocations || mealAllocations.length === 0) continue;
			for (const entry of mealAllocations) {
				const bucket = scopeBuckets.get(entry.key) ?? {
					name: entry.name,
					normalizedName: entry.normalizedName,
					units: [],
					offsetUnits: [],
					quantityBase: 0,
					pantryBase: 0
				};
				bucket.units.push(entry.unit);
				bucket.quantityBase += entry.requirement.quantityBase;
				bucket.pantryBase += entry.requirement.allocatedBase;
				if (entry.requirement.allocatedOffsetUnits.length > 0) {
					bucket.offsetUnits.push(...entry.requirement.allocatedOffsetUnits);
				}
				scopeBuckets.set(entry.key, bucket);
			}
		}
		result.set(scopeKey, finalizeShoppingBuckets(scopeBuckets.values()));
	}

	return result;
}

/**
 * Build a consolidated shopping list. With no meal plan, each recipe is included
 * at its listed serving count. Passing a meal array (including an empty array)
 * uses only the planned meals and scales each recipe to its requested servings.
 */
export function buildShoppingList(
	recipes: Recipe[],
	pantry: Ingredient[],
	meals?: Meal[],
	now: Date = new Date()
): ShoppingItem[] {
	if (recipes.length === 0 || meals?.length === 0) return [];
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const todayOrdinal = dateOrdinal(localCalendarDate(safeNow));
	const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
	const requested: Array<{ recipe: Recipe; servings: number; mealOrdinal?: number }> =
		meals === undefined
			? recipes.map((recipe) => ({
					recipe,
					servings: recipe.servings,
					mealOrdinal: todayOrdinal
				}))
			: meals.flatMap((meal) => {
					if (!meal.recipeId) return [];
					const recipe = recipesById.get(meal.recipeId);
					const servings = meal.servings;
					if (
						!recipe ||
						typeof servings !== 'number' ||
						!Number.isFinite(servings) ||
						!(servings > 0)
					) {
						return [];
					}
					const trimmedDate = meal.date.trim();
					const parsedMealDate = trimmedDate ? parseCalendarDate(trimmedDate) : undefined;
					return [
						{
							recipe,
							servings,
							mealOrdinal: trimmedDate
								? parsedMealDate
									? Math.max(todayOrdinal, dateOrdinal(parsedMealDate))
									: undefined
								: todayOrdinal
						}
					];
				});

	const buckets = new Map<
		string,
		{
			name: string;
			normalizedName: string;
			dimension: string;
			units: UnitInfo[];
			offsetUnits: UnitInfo[];
			quantityBase: number;
			pantryBase: number;
			requirements: ShoppingRequirement[];
		}
	>();
	const requirementsByBucket = new Map<string, ShoppingRequirement[]>();
	const activeBucketKeys = new Set<string>();

	for (const { recipe, servings, mealOrdinal } of requested) {
		const hasServingBaseline = Number.isFinite(recipe.servings) && recipe.servings > 0;
		const scale = hasServingBaseline ? servings / recipe.servings : 1;
		for (const ingredient of recipe.ingredients) {
			if (
				!Number.isFinite(ingredient.quantity) ||
				!(ingredient.quantity > 0) ||
				!ingredient.unit.trim()
			)
				continue;
			const normalizedName = normalizeName(ingredient.name);
			const unit = unitInfo(ingredient.unit);
			const key = `${normalizedName}\u0000${unit.dimension}`;
			const bucket = buckets.get(key) ?? {
				name: ingredient.name.trim(),
				normalizedName,
				dimension: unit.dimension,
				units: [],
				offsetUnits: [],
				quantityBase: 0,
				pantryBase: 0,
				requirements: []
			};
			bucket.units.push(unit);
			const quantityBase = ingredient.quantity * scale * unit.factor;
			bucket.quantityBase += quantityBase;
			const requirement: ShoppingRequirement = {
				quantityBase,
				mealOrdinal,
				// Without a recipe serving baseline, pantry stock cannot prove this request is covered.
				canUsePantry: hasServingBaseline && mealOrdinal !== undefined,
				allocatedBase: 0,
				allocatedOffsetUnits: []
			};
			bucket.requirements.push(requirement);
			buckets.set(key, bucket);
			activeBucketKeys.add(key);
			const reqList = requirementsByBucket.get(key);
			if (reqList) reqList.push(requirement);
			else requirementsByBucket.set(key, [requirement]);
		}
	}
	if (buckets.size === 0) return [];

	const pantryByBucket = collectPantryLotsByBucket(pantry, activeBucketKeys);
	allocateBucketRequirements(requirementsByBucket, pantryByBucket);

	for (const bucket of buckets.values()) {
		for (const requirement of bucket.requirements) {
			bucket.pantryBase += requirement.allocatedBase;
			if (requirement.allocatedOffsetUnits.length > 0) {
				bucket.offsetUnits.push(...requirement.allocatedOffsetUnits);
			}
		}
	}

	return finalizeShoppingBuckets(buckets.values());
}

export const MAX_COVER_BYTES = 300_000;
export const COVER_PATH = /^\/api\/recipe-covers\/[a-f0-9]{64}$/;
export const MAX_RECIPES = 250;

export function hasZeroNutrition(nutrition: Recipe['nutrition']): boolean {
	return (
		nutrition.calories === 0 &&
		nutrition.fat === 0 &&
		nutrition.saturatedFat === 0 &&
		nutrition.sodium === 0 &&
		nutrition.carbs === 0 &&
		nutrition.fiber === 0 &&
		nutrition.sugar === 0 &&
		nutrition.protein === 0
	);
}

/** Turn saved recipe ratings into a compact preference note for future suggestions. */
export function preferenceSummary(recipes: Recipe[]): string {
	const rated = recipes.filter(
		(recipe) => typeof recipe.rating === 'number' && recipe.rating > 0 && recipe.rating <= 5
	);
	if (rated.length === 0)
		return 'No recipe ratings yet. Ask for a few suggestions and learn from the next ratings.';

	const favorites = rated.filter((recipe) => (recipe.rating ?? 0) >= 4);
	const misses = rated.filter((recipe) => (recipe.rating ?? 0) <= 2);
	const label = (items: Recipe[]) =>
		items
			.slice(0, 3)
			.map((recipe) => recipe.title)
			.join(', ');
	const favoriteCuisines = [
		...new Set(favorites.map((recipe) => recipe.cuisine).filter(Boolean))
	].slice(0, 3);
	const favoriteTags = [...new Set(favorites.flatMap((recipe) => recipe.tags))].slice(0, 4);
	const parts = [`Ratings from ${rated.length} recipe${rated.length === 1 ? '' : 's'} so far.`];
	if (favorites.length) {
		parts.push(
			`Well-liked${label(favorites) ? `: ${label(favorites)}` : ''}${favoriteCuisines.length ? `; cuisines: ${favoriteCuisines.join(', ')}` : ''}${favoriteTags.length ? `; themes: ${favoriteTags.join(', ')}` : ''}.`
		);
	}
	if (misses.length) parts.push(`Lower-rated: ${label(misses)}.`);
	if (!favorites.length && !misses.length)
		parts.push('Ratings are mostly mixed; keep suggestions varied and continue learning.');
	return parts.join(' ');
}

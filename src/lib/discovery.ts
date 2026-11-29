import type { Ingredient, Preferences, Recipe } from './types';
import {
	convertCompatibleQuantity,
	expiryStatus,
	normalizeIngredientName
} from './kitchen-workflows.ts';

function normalized(value: string): string {
	return value.toLowerCase().trim().replace(/\s+/g, ' ');
}

function tokenizeWords(value: string): string[] {
	return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function stemToken(token: string): string {
	if (token === 'loaves') return 'loaf';
	if (token === 'halves') return 'half';
	if (token === 'leaves') return 'leaf';
	if (token === 'knives') return 'knife';
	if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
	if (token.length > 4 && token.endsWith('oes')) return token.slice(0, -2);
	if (
		token.length > 4 &&
		(token.endsWith('shes') ||
			token.endsWith('ches') ||
			token.endsWith('xes') ||
			token.endsWith('zes') ||
			token.endsWith('sses'))
	) {
		return token.slice(0, -2);
	}
	if (
		token.length > 3 &&
		token.endsWith('s') &&
		!token.endsWith('ss') &&
		!token.endsWith('us') &&
		!token.endsWith('is') &&
		token !== 'couscous' &&
		token !== 'hummus' &&
		token !== 'asparagus' &&
		token !== 'molasses'
	) {
		return token.slice(0, -1);
	}
	return token;
}

function tokenizeAndStem(value: string): { tokens: string[]; stemmed: string[] } {
	const tokens = tokenizeWords(value);
	return { tokens, stemmed: tokens.map(stemToken) };
}

function hasPhrase(
	tokens: readonly string[],
	stemmed: readonly string[],
	phrase: readonly string[]
): boolean {
	if (!phrase.length || phrase.length > tokens.length) return false;
	const limit = tokens.length - phrase.length;
	for (let i = 0; i <= limit; i += 1) {
		let matched = true;
		for (let j = 0; j < phrase.length; j += 1) {
			if (stemmed[i + j] !== phrase[j] && tokens[i + j] !== phrase[j]) {
				matched = false;
				break;
			}
		}
		if (matched) return true;
	}
	return false;
}

function hasAnyPhrase(
	tokens: readonly string[],
	stemmed: readonly string[],
	phrases: readonly (readonly string[])[]
): boolean {
	for (const phrase of phrases) {
		if (hasPhrase(tokens, stemmed, phrase)) return true;
	}
	return false;
}

function difficultyKey(value: string): string {
	const cleaned = normalized(value);
	if (/easy|simple|beginner|low/.test(cleaned)) return 'easy';
	if (/medium|moderate|intermediate/.test(cleaned)) return 'medium';
	if (/hard|challenging|advanced|high|adventurous|ambitious|complex/.test(cleaned)) return 'hard';
	return cleaned;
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
	const tokens = tokenizeWords(value);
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

/** Return similarity weight in [0, 1] between a preferred cuisine choice and a recipe cuisine label. */
export function cuisineMatchWeight(preferred: string, recipeCuisine: string): number {
	const left = canonicalCuisine(preferred);
	const right = canonicalCuisine(recipeCuisine);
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

const INACTIVE_DIETS = new Set([
	'',
	'none',
	'any',
	'flexible',
	'no preference',
	'no dietary restriction',
	'a bit of everything'
]);

export function normalizeDietChoice(diet: string | undefined): string {
	const cleaned = normalized(diet ?? '').replace(/\s*-\s*/g, '-');
	if (INACTIVE_DIETS.has(cleaned)) return 'none';
	if (cleaned === 'gluten free') return 'gluten-free';
	if (cleaned === 'dairy free') return 'dairy-free';
	if (cleaned === 'low carb' || cleaned === 'keto') return 'low-carb';
	return cleaned;
}

export function formatDietPreference(diet: string | undefined): string {
	const key = normalizeDietChoice(diet);
	switch (key) {
		case 'none':
			return 'No dietary restriction';
		case 'vegetarian':
			return 'Vegetarian';
		case 'vegan':
			return 'Vegan';
		case 'pescatarian':
			return 'Pescatarian';
		case 'gluten-free':
			return 'Gluten-free';
		case 'dairy-free':
			return 'Dairy-free';
		case 'low-carb':
			return 'Low-carb';
		default:
			return key.charAt(0).toUpperCase() + key.slice(1);
	}
}

const AVOIDED_PLACEHOLDERS = new Set([
	'',
	'none',
	'no',
	'n a',
	'na',
	'nil',
	'nothing',
	'no allergies',
	'no allergy',
	'no restrictions'
]);

const AVOIDED_PREFIXES = [
	'allergic to ',
	'allergy to ',
	'free from ',
	'free of ',
	'without ',
	'avoid ',
	'no '
] as const;

export function parseAvoidedIngredients(raw: string | undefined): string[] {
	if (!raw || typeof raw !== 'string') return [];
	const results: string[] = [];
	const seen = new Set<string>();
	const primaryChunks = raw.split(/[,;\r\n|/]+/);
	for (const primary of primaryChunks) {
		const subChunks = primary.split(/\s+and\s+/i);
		for (const sub of subChunks) {
			let cleaned = sub
				.trim()
				.replace(/^[()[\]"'.:\s-]+|[()[\]"'.:\s-]+$/g, '')
				.replace(/\s+/g, ' ');
			const lowerInitial = cleaned.toLowerCase();
			for (const prefix of AVOIDED_PREFIXES) {
				if (lowerInitial.startsWith(prefix)) {
					cleaned = cleaned.slice(prefix.length).trim();
					break;
				}
			}
			const key = tokenizeWords(cleaned).join(' ');
			if (!key || AVOIDED_PLACEHOLDERS.has(key) || seen.has(key)) continue;
			seen.add(key);
			results.push(cleaned.toLowerCase());
		}
	}
	return results;
}

export function hasActiveDietaryRestrictions(
	preferences?: Pick<Preferences, 'diet' | 'allergies'> | null
): boolean {
	if (!preferences) return false;
	return (
		normalizeDietChoice(preferences.diet) !== 'none' ||
		parseAvoidedIngredients(preferences.allergies).length > 0
	);
}

export function formatSavedPreferencesSummary(
	preferences: Pick<Preferences, 'maxTime' | 'complexity' | 'cuisines' | 'diet' | 'allergies'>
): string {
	const cuisinesLabel = preferences.cuisines?.length
		? preferences.cuisines.join(', ')
		: 'Open to every cuisine';
	const dietLabel = formatDietPreference(preferences.diet);
	const avoided = parseAvoidedIngredients(preferences.allergies);
	const allergiesLabel = avoided.length
		? `Avoids: ${avoided.join(', ')}`
		: 'No listed ingredient exclusions';
	return `${preferences.maxTime} minutes · ${preferences.complexity} · ${cuisinesLabel} · ${dietLabel} · ${allergiesLabel}`;
}

const PLANT_DAIRY_PREFIXES = new Set([
	'coconut',
	'almond',
	'oat',
	'soy',
	'soya',
	'rice',
	'cashew',
	'hemp',
	'pea',
	'macadamia',
	'hazelnut',
	'flax',
	'sesame'
]);

const NON_DAIRY_BUTTER_PREFIXES = new Set([
	'peanut',
	'almond',
	'cashew',
	'sunflower',
	'seed',
	'tahini',
	'cocoa',
	'shea',
	'apple',
	'pumpkin',
	'maple',
	'cookie',
	'coconut',
	'pistachio',
	'hazelnut',
	'pecan',
	'walnut'
]);

const NON_DAIRY_BUTTER_SUFFIXES = new Set(['bean', 'lettuce', 'head', 'squash']);

const EXPLICIT_DAIRY_FREE_PHRASES: readonly (readonly string[])[] = [
	['vegan'],
	['dairy', 'free'],
	['non', 'dairy'],
	['nondairy'],
	['plant', 'based']
];

const DIRECT_DAIRY_PHRASES: readonly (readonly string[])[] = [
	['ghee'],
	['cheese'],
	['feta'],
	['parmesan'],
	['parmigiano'],
	['pecorino'],
	['mozzarella'],
	['cheddar'],
	['ricotta'],
	['yogurt'],
	['yoghurt'],
	['whey'],
	['casein'],
	['buttermilk'],
	['mascarpone'],
	['paneer'],
	['halloumi'],
	['brie'],
	['gouda'],
	['gruyere'],
	['provolone'],
	['queso'],
	['cotija'],
	['burrata'],
	['creme', 'fraiche'],
	['sour', 'cream'],
	['heavy', 'cream'],
	['whipping', 'cream'],
	['half', 'and', 'half'],
	['condensed', 'milk'],
	['evaporated', 'milk'],
	['kefir']
];

function isDairyIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasAnyPhrase(tokens, stemmed, EXPLICIT_DAIRY_FREE_PHRASES)) return false;

	for (let i = 0; i < stemmed.length; i += 1) {
		const word = stemmed[i];
		const prev = i > 0 ? stemmed[i - 1] : '';
		const next = i + 1 < stemmed.length ? stemmed[i + 1] : '';
		if (word === 'butter') {
			if (!NON_DAIRY_BUTTER_PREFIXES.has(prev) && !NON_DAIRY_BUTTER_SUFFIXES.has(next)) {
				return true;
			}
		} else if (word === 'milk') {
			if (!PLANT_DAIRY_PREFIXES.has(prev)) return true;
		} else if (word === 'cream') {
			const isTartar = next === 'of' && i + 2 < stemmed.length && stemmed[i + 2] === 'tartar';
			const isSoda = next === 'soda';
			if (!PLANT_DAIRY_PREFIXES.has(prev) && !isTartar && !isSoda) return true;
		} else if (
			(word === 'yogurt' || word === 'yoghurt' || word === 'cheese') &&
			PLANT_DAIRY_PREFIXES.has(prev)
		) {
			continue;
		}
	}

	if (
		hasAnyPhrase(tokens, stemmed, [
			['coconut', 'yogurt'],
			['coconut', 'yoghurt'],
			['almond', 'yogurt'],
			['soy', 'yogurt'],
			['oat', 'yogurt'],
			['cashew', 'cheese']
		])
	) {
		return false;
	}

	return hasAnyPhrase(tokens, stemmed, DIRECT_DAIRY_PHRASES);
}

const GLUTEN_FREE_QUALIFIER_PHRASES: readonly (readonly string[])[] = [
	['gluten', 'free'],
	['wheat', 'free'],
	['gf'],
	['tamari'],
	['coconut', 'amino']
];

const GLUTEN_FREE_BASE_TOKENS = new Set([
	'rice',
	'corn',
	'masa',
	'almond',
	'coconut',
	'chickpea',
	'besan',
	'gram',
	'oat',
	'buckwheat',
	'cassava',
	'tapioca',
	'potato',
	'arrowroot',
	'quinoa',
	'sorghum',
	'millet',
	'teff',
	'amaranth',
	'kelp',
	'glass',
	'mung',
	'lentil',
	'bean',
	'konjac',
	'shirataki'
]);

const STRICT_GLUTEN_GRAIN_PHRASES: readonly (readonly string[])[] = [
	['wheat'],
	['barley'],
	['rye'],
	['spelt'],
	['farro'],
	['kamut'],
	['bulgur'],
	['couscous'],
	['orzo'],
	['semolina'],
	['durum'],
	['seitan'],
	['malt'],
	['triticale'],
	['freekeh'],
	['einkorn'],
	['emmer'],
	['matzo'],
	['panko'],
	['udon'],
	['ramen'],
	['sourdough'],
	['soy', 'sauce'],
	['shoyu'],
	['teriyaki'],
	['hoisin']
];

const CONDITIONAL_GLUTEN_PRODUCT_TOKENS = new Set([
	'flour',
	'bread',
	'flatbread',
	'pita',
	'naan',
	'baguette',
	'brioche',
	'ciabatta',
	'focaccia',
	'bagel',
	'croissant',
	'tortilla',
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
	'noodle',
	'soba',
	'breadcrumb',
	'crouton',
	'cracker',
	'pretzel',
	'dumpling',
	'wonton',
	'gyoza',
	'pastry',
	'phyllo',
	'filo'
]);

function isGlutenIngredient(
	tokens: readonly string[],
	stemmed: readonly string[],
	wheatOnly = false
): boolean {
	if (hasAnyPhrase(tokens, stemmed, GLUTEN_FREE_QUALIFIER_PHRASES)) return false;

	if (wheatOnly) {
		const wheatGrains: readonly (readonly string[])[] = [
			['wheat'],
			['spelt'],
			['farro'],
			['kamut'],
			['bulgur'],
			['couscous'],
			['orzo'],
			['semolina'],
			['durum'],
			['seitan'],
			['freekeh'],
			['einkorn'],
			['emmer'],
			['panko'],
			['udon'],
			['ramen'],
			['sourdough'],
			['soy', 'sauce'],
			['shoyu']
		];
		if (hasAnyPhrase(tokens, stemmed, wheatGrains)) return true;
	} else if (hasAnyPhrase(tokens, stemmed, STRICT_GLUTEN_GRAIN_PHRASES)) {
		return true;
	}

	const hasGlutenFreeBase = stemmed.some((word) => GLUTEN_FREE_BASE_TOKENS.has(word));
	if (hasGlutenFreeBase) return false;

	return stemmed.some((word) => CONDITIONAL_GLUTEN_PRODUCT_TOKENS.has(word));
}

const PLANT_MEAT_SUBSTITUTE_PHRASES: readonly (readonly string[])[] = [
	['vegan'],
	['vegetarian'],
	['meatless'],
	['plant', 'based'],
	['impossible'],
	['beyond']
];

const POULTRY_PHRASES: readonly (readonly string[])[] = [
	['chicken'],
	['turkey'],
	['duck'],
	['goose'],
	['quail'],
	['poultry'],
	['cornish', 'hen'],
	['schmaltz']
];

const RED_MEAT_PHRASES: readonly (readonly string[])[] = [
	['beef'],
	['steak'],
	['sirloin'],
	['ribeye'],
	['chuck'],
	['brisket'],
	['short', 'rib'],
	['veal'],
	['pork'],
	['bacon'],
	['pancetta'],
	['guanciale'],
	['prosciutto'],
	['ham'],
	['sausage'],
	['chorizo'],
	['pepperoni'],
	['salami'],
	['bratwurst'],
	['andouille'],
	['mortadella'],
	['lard'],
	['lamb'],
	['mutton'],
	['venison'],
	['bison'],
	['rabbit'],
	['tallow'],
	['suet'],
	['bone', 'broth'],
	['meatball'],
	['meatloaf']
];

const GELATIN_PHRASES: readonly (readonly string[])[] = [['gelatin'], ['gelatine'], ['collagen']];

const FISH_PHRASES: readonly (readonly string[])[] = [
	['fish'],
	['salmon'],
	['tuna'],
	['cod'],
	['halibut'],
	['trout'],
	['tilapia'],
	['mahimahi'],
	['mahi'],
	['snapper'],
	['sea', 'bass'],
	['branzino'],
	['sardine'],
	['anchovy'],
	['mackerel'],
	['herring'],
	['haddock'],
	['pollock'],
	['catfish'],
	['swordfish'],
	['flounder'],
	['sole'],
	['grouper'],
	['eel'],
	['unagi'],
	['roe'],
	['caviar'],
	['bonito'],
	['katsuobushi'],
	['dashi'],
	['worcestershire']
];

const SHELLFISH_PHRASES: readonly (readonly string[])[] = [
	['shellfish'],
	['shrimp'],
	['prawn'],
	['crab'],
	['lobster'],
	['crayfish'],
	['crawfish'],
	['langoustine'],
	['scallop'],
	['clam'],
	['mussel'],
	['oyster'],
	['squid'],
	['calamari'],
	['octopus'],
	['cuttlefish'],
	['cockle'],
	['abalone'],
	['conch'],
	['krill']
];

const EGG_PHRASES: readonly (readonly string[])[] = [
	['egg'],
	['mayonnaise'],
	['mayo'],
	['meringue'],
	['hollandaise']
];

const SOY_PHRASES: readonly (readonly string[])[] = [
	['soy'],
	['soya'],
	['tofu'],
	['tempeh'],
	['edamame'],
	['miso'],
	['tamari'],
	['shoyu'],
	['natto'],
	['tvp'],
	['textured', 'vegetable', 'protein']
];

const SESAME_PHRASES: readonly (readonly string[])[] = [
	['sesame'],
	['tahini'],
	['gomashio'],
	['halva']
];

const PEANUT_PHRASES: readonly (readonly string[])[] = [
	['peanut'],
	['groundnut'],
	['arachis'],
	['goober']
];

const TREE_NUT_PHRASES: readonly (readonly string[])[] = [
	['almond'],
	['walnut'],
	['pecan'],
	['cashew'],
	['pistachio'],
	['hazelnut'],
	['filbert'],
	['macadamia'],
	['pine', 'nut'],
	['pignoli'],
	['brazil', 'nut'],
	['praline'],
	['marzipan'],
	['frangipane'],
	['gianduja'],
	['nutella']
];

const ALLIUM_PHRASES: readonly (readonly string[])[] = [
	['onion'],
	['garlic'],
	['shallot'],
	['scallion'],
	['leek'],
	['chive']
];

const HIGH_CARB_PHRASES: readonly (readonly string[])[] = [
	['rice'],
	['pasta'],
	['orzo'],
	['farro'],
	['bread'],
	['sourdough'],
	['flatbread'],
	['pita'],
	['naan'],
	['potato'],
	['lentil'],
	['bean'],
	['chickpea'],
	['cannellini'],
	['sugar'],
	['honey'],
	['maple', 'syrup'],
	['flour'],
	['cornstarch'],
	['noodle'],
	['udon'],
	['ramen'],
	['couscous'],
	['quinoa']
];

function isTreeNutIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasAnyPhrase(tokens, stemmed, TREE_NUT_PHRASES)) return true;
	for (let i = 0; i < stemmed.length; i += 1) {
		if (stemmed[i] === 'chestnut') {
			const prev = i > 0 ? stemmed[i - 1] : '';
			const next = i + 1 < stemmed.length ? stemmed[i + 1] : '';
			if (prev !== 'water' && next !== 'mushroom') return true;
		}
	}
	return false;
}

function isMeatOrPoultryIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasAnyPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES)) return false;
	return (
		hasAnyPhrase(tokens, stemmed, POULTRY_PHRASES) ||
		hasAnyPhrase(tokens, stemmed, RED_MEAT_PHRASES)
	);
}

function isSeafoodIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasAnyPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES)) return false;
	return (
		hasAnyPhrase(tokens, stemmed, FISH_PHRASES) || hasAnyPhrase(tokens, stemmed, SHELLFISH_PHRASES)
	);
}

function isEggIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasAnyPhrase(tokens, stemmed, EXPLICIT_DAIRY_FREE_PHRASES)) return false;
	return hasAnyPhrase(tokens, stemmed, EGG_PHRASES);
}

function matchesAvoidedTerm(
	term: string,
	tokens: readonly string[],
	stemmed: readonly string[]
): boolean {
	const parsedTerm = tokenizeAndStem(term);
	if (!parsedTerm.stemmed.length) return false;
	const canonicalKey = parsedTerm.stemmed.join(' ');

	switch (canonicalKey) {
		case 'soy':
		case 'soya':
			return hasAnyPhrase(tokens, stemmed, SOY_PHRASES);
		case 'sesame':
			return hasAnyPhrase(tokens, stemmed, SESAME_PHRASES);
		case 'dairy':
		case 'lactose':
			return isDairyIngredient(tokens, stemmed);
		case 'milk':
			return isDairyIngredient(tokens, stemmed) && !hasPhrase(tokens, stemmed, ['coconut', 'milk']);
		case 'butter': {
			for (let i = 0; i < stemmed.length; i += 1) {
				if (stemmed[i] !== 'butter') continue;
				const prev = i > 0 ? stemmed[i - 1] : '';
				const next = i + 1 < stemmed.length ? stemmed[i + 1] : '';
				if (!NON_DAIRY_BUTTER_PREFIXES.has(prev) && !NON_DAIRY_BUTTER_SUFFIXES.has(next)) {
					return true;
				}
			}
			return false;
		}
		case 'gluten':
			return isGlutenIngredient(tokens, stemmed, false);
		case 'wheat':
			return isGlutenIngredient(tokens, stemmed, true);
		case 'peanut':
			return hasAnyPhrase(tokens, stemmed, PEANUT_PHRASES);
		case 'tree nut':
			return isTreeNutIngredient(tokens, stemmed);
		case 'nut':
			return isTreeNutIngredient(tokens, stemmed) || hasAnyPhrase(tokens, stemmed, PEANUT_PHRASES);
		case 'shellfish':
		case 'crustacean':
			return hasAnyPhrase(tokens, stemmed, SHELLFISH_PHRASES);
		case 'fish':
			return (
				!hasAnyPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
				hasAnyPhrase(tokens, stemmed, FISH_PHRASES)
			);
		case 'seafood':
			return isSeafoodIngredient(tokens, stemmed);
		case 'egg':
			return isEggIngredient(tokens, stemmed);
		case 'poultry':
			return (
				!hasAnyPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
				hasAnyPhrase(tokens, stemmed, POULTRY_PHRASES)
			);
		case 'meat':
			return isMeatOrPoultryIngredient(tokens, stemmed);
		case 'red meat':
			return (
				!hasAnyPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
				hasAnyPhrase(tokens, stemmed, RED_MEAT_PHRASES)
			);
		case 'allium':
			return hasAnyPhrase(tokens, stemmed, ALLIUM_PHRASES);
		default:
			return hasPhrase(tokens, stemmed, parsedTerm.stemmed);
	}
}

function dietReasonForIngredient(
	diet: string,
	tokens: readonly string[],
	stemmed: readonly string[],
	recipeIsTaggedLowCarb: boolean
): string | null {
	if (diet === 'vegan') {
		if (isMeatOrPoultryIngredient(tokens, stemmed)) return 'meat/poultry';
		if (isSeafoodIngredient(tokens, stemmed)) return 'fish/seafood';
		if (isDairyIngredient(tokens, stemmed)) return 'dairy';
		if (isEggIngredient(tokens, stemmed)) return 'egg';
		if (hasPhrase(tokens, stemmed, ['honey'])) return 'honey';
		if (hasAnyPhrase(tokens, stemmed, GELATIN_PHRASES)) return 'gelatin';
		return null;
	}
	if (diet === 'vegetarian') {
		if (isMeatOrPoultryIngredient(tokens, stemmed)) return 'meat/poultry';
		if (isSeafoodIngredient(tokens, stemmed)) return 'fish/seafood';
		if (hasAnyPhrase(tokens, stemmed, GELATIN_PHRASES)) return 'gelatin';
		return null;
	}
	if (diet === 'pescatarian') {
		if (isMeatOrPoultryIngredient(tokens, stemmed)) return 'meat/poultry';
		if (hasAnyPhrase(tokens, stemmed, GELATIN_PHRASES)) return 'gelatin';
		return null;
	}
	if (diet === 'gluten-free') {
		if (isGlutenIngredient(tokens, stemmed, false)) return 'gluten';
		return null;
	}
	if (diet === 'dairy-free') {
		if (isDairyIngredient(tokens, stemmed)) return 'dairy';
		return null;
	}
	if (diet === 'low-carb') {
		if (!recipeIsTaggedLowCarb && hasAnyPhrase(tokens, stemmed, HIGH_CARB_PHRASES)) {
			return 'high-carb';
		}
		return null;
	}
	return null;
}

export type RecipeIngredientConflict = {
	index: number;
	name: string;
	reasons: string[];
};

export type RecipeConflictAdvisory = {
	hasConflict: boolean;
	dietConflict: string | null;
	dietLabel: string | null;
	matchedAllergens: string[];
	matchedIngredients: string[];
	ingredientConflicts: RecipeIngredientConflict[];
	badges: string[];
	ingredientSummary: string;
	advisoryNote: string;
};

const ADVISORY_REMINDER =
	'Advisory match from listed ingredients. Check product labels and substitutions before cooking.';

/**
 * Evaluate a recipe's ingredients, tags, and nutrition against saved dietary style and avoided
 * ingredients. Results are advisory ranking and UI signals rather than medical safety guarantees.
 */
export function evaluateRecipeConflicts(
	recipe: Pick<Recipe, 'ingredients' | 'tags' | 'nutrition' | 'nutritionStale'>,
	preferences?: Pick<Preferences, 'diet' | 'allergies'> | null
): RecipeConflictAdvisory {
	if (!preferences) {
		return {
			hasConflict: false,
			dietConflict: null,
			dietLabel: null,
			matchedAllergens: [],
			matchedIngredients: [],
			ingredientConflicts: [],
			badges: [],
			ingredientSummary: '',
			advisoryNote: ADVISORY_REMINDER
		};
	}

	const diet = normalizeDietChoice(preferences.diet);
	const avoidedTerms = parseAvoidedIngredients(preferences.allergies);
	if (diet === 'none' && avoidedTerms.length === 0) {
		return {
			hasConflict: false,
			dietConflict: null,
			dietLabel: null,
			matchedAllergens: [],
			matchedIngredients: [],
			ingredientConflicts: [],
			badges: [],
			ingredientSummary: '',
			advisoryNote: ADVISORY_REMINDER
		};
	}

	const normalizedTags = new Set(recipe.tags.map((tag) => normalizeDietChoice(tag)));
	const recipeIsTaggedLowCarb = normalizedTags.has('low-carb');

	const matchedAllergenSet = new Set<string>();
	const matchedIngredientSet = new Set<string>();
	const ingredientConflicts: RecipeIngredientConflict[] = [];
	let hasDietIngredientConflict = false;

	recipe.ingredients.forEach((ingredient, index) => {
		const { tokens, stemmed } = tokenizeAndStem(ingredient.name);
		if (!tokens.length) return;
		const reasons: string[] = [];

		for (const avoided of avoidedTerms) {
			if (matchesAvoidedTerm(avoided, tokens, stemmed)) {
				matchedAllergenSet.add(avoided);
				reasons.push(avoided);
			}
		}

		if (diet !== 'none') {
			const dietReason = dietReasonForIngredient(diet, tokens, stemmed, recipeIsTaggedLowCarb);
			if (dietReason) {
				hasDietIngredientConflict = true;
				const dietDisplay = formatDietPreference(diet).toLowerCase();
				const reasonLabel = `${dietReason} (${dietDisplay})`;
				if (!reasons.includes(reasonLabel)) {
					reasons.push(reasonLabel);
				}
			}
		}

		if (reasons.length > 0) {
			matchedIngredientSet.add(ingredient.name);
			ingredientConflicts.push({
				index,
				name: ingredient.name,
				reasons
			});
		}
	});

	let hasNutritionCarbConflict = false;
	if (
		diet === 'low-carb' &&
		!recipeIsTaggedLowCarb &&
		!recipe.nutritionStale &&
		recipe.nutrition.carbs > 35
	) {
		hasNutritionCarbConflict = true;
	}

	const dietLabel = diet !== 'none' ? formatDietPreference(diet) : null;
	const dietConflict =
		dietLabel && (hasDietIngredientConflict || hasNutritionCarbConflict)
			? `Not ${dietLabel.toLowerCase()}`
			: null;

	const matchedAllergens = [...matchedAllergenSet];
	const matchedIngredients = [...matchedIngredientSet];
	const badges: string[] = [];
	if (matchedAllergens.length > 0) {
		badges.push(`Advisory: ${matchedAllergens.join(', ')}`);
	}
	if (dietConflict) {
		badges.push(
			matchedAllergens.length > 0 ? dietConflict : `Advisory: ${dietConflict.toLowerCase()}`
		);
	}

	const hasConflict = badges.length > 0;
	const ingredientSummary = matchedIngredients.length
		? `Matches: ${matchedIngredients.join(', ')}`
		: dietConflict
			? `${dietConflict} based on recipe profile`
			: '';

	return {
		hasConflict,
		dietConflict,
		dietLabel,
		matchedAllergens,
		matchedIngredients,
		ingredientConflicts,
		badges,
		ingredientSummary,
		advisoryNote: ADVISORY_REMINDER
	};
}

function recipeSatisfiesDietTag(recipeTags: readonly string[], diet: string): boolean {
	const tags = new Set(recipeTags.map((tag) => normalizeDietChoice(tag)));
	if (tags.has(diet)) return true;
	if (diet === 'vegetarian' && tags.has('vegan')) return true;
	if (diet === 'pescatarian' && (tags.has('vegan') || tags.has('vegetarian'))) return true;
	if (diet === 'dairy-free' && tags.has('vegan')) return true;
	return false;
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
	advisory: RecipeConflictAdvisory
): number {
	let score = 0;
	const rating = recipeRating(recipe, preferences);
	if (rating !== undefined) score += (rating - 3) * 5;

	score +=
		averageSignal(rated, (other) => cuisineMatchWeight(other.cuisine, recipe.cuisine) >= 0.85) *
		4.5;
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
	let bestCuisineMatch = 0;
	for (const cuisine of preferredCuisines) {
		const weight = cuisineMatchWeight(cuisine, recipe.cuisine);
		if (weight > bestCuisineMatch) bestCuisineMatch = weight;
	}
	score += bestCuisineMatch * 5;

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

	// Diet and allergy signals provide advisory ranking preferences rather than medical guarantees.
	const diet = normalizeDietChoice(preferences.diet);
	if (diet !== 'none') {
		if (!advisory.dietConflict) {
			score += recipeSatisfiesDietTag(recipe.tags, diet)
				? 6
				: recipe.ingredients.length > 0
					? 5
					: 2.5;
		} else {
			score -= 35;
		}
	}
	if (advisory.matchedAllergens.length > 0) {
		score -= 45 + (advisory.matchedAllergens.length - 1) * 10;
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

	return recipes
		.flatMap((recipe, index) => {
			const targetMatch = pantryScores(recipe, matchIndex);
			if (targetMatch.available <= 0) return [];
			const advisory = evaluateRecipeConflicts(recipe, preferences);
			const score =
				targetMatch.available * 18 +
				targetMatch.expiring * 8 +
				scoreRecipe(recipe, pantryIndex, preferences, rated, advisory);
			return [{ recipe, index, score, hasConflict: advisory.hasConflict }];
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
	now: Date = new Date()
): Recipe[] {
	const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
	const rated = ratedSignals(recipes, preferences);
	const pantryIndex = buildPantryIndex(pantry, safeNow);
	return recipes
		.map((recipe, index) => {
			const advisory = evaluateRecipeConflicts(recipe, preferences);
			return {
				recipe,
				index,
				hasConflict: advisory.hasConflict,
				score: scoreRecipe(recipe, pantryIndex, preferences, rated, advisory)
			};
		})
		.sort(
			(a, b) =>
				Number(a.hasConflict) - Number(b.hasConflict) || b.score - a.score || a.index - b.index
		)
		.map(({ recipe }) => recipe);
}

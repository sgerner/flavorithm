import type { Ingredient, Preferences, Recipe } from './types';
import {
	convertCompatibleQuantity,
	expiryStatus,
	normalizeIngredientName
} from './kitchen-workflows.ts';

function foldAscii(value: string): string {
	return value
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[\u2018\u2019\u02bc\u2032]/g, "'")
		.replace(/\b([a-z]+)'s\b/g, '$1');
}

function normalized(value: string): string {
	return value.toLowerCase().trim().replace(/\s+/g, ' ');
}

function tokenizeWords(value: string): string[] {
	return foldAscii(value).match(/[a-z0-9]+/g) ?? [];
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

type TokenizedClause = { tokens: string[]; stemmed: string[] };

function isPhraseNegatedAt(
	stemmed: readonly string[],
	startIndex: number,
	phraseLength: number
): boolean {
	const after = stemmed[startIndex + phraseLength];
	if (after === 'free') return true;
	const before = startIndex > 0 ? stemmed[startIndex - 1] : '';
	if (before === 'no' || before === 'without') return true;
	if (
		startIndex > 1 &&
		stemmed[startIndex - 2] === 'free' &&
		(before === 'of' || before === 'from')
	) {
		return true;
	}
	return false;
}

function hasUnnegatedPhrase(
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
		if (matched && !isPhraseNegatedAt(stemmed, i, phrase.length)) return true;
	}
	return false;
}

function hasAnyUnnegatedPhrase(
	tokens: readonly string[],
	stemmed: readonly string[],
	phrases: readonly (readonly string[])[]
): boolean {
	for (const phrase of phrases) {
		if (hasUnnegatedPhrase(tokens, stemmed, phrase)) return true;
	}
	return false;
}

function hasActiveQualifierPhrase(
	tokens: readonly string[],
	stemmed: readonly string[],
	phrases: readonly (readonly string[])[]
): boolean {
	for (const phrase of phrases) {
		if (!phrase.length || phrase.length > tokens.length) continue;
		const limit = tokens.length - phrase.length;
		for (let i = 0; i <= limit; i += 1) {
			let matched = true;
			for (let j = 0; j < phrase.length; j += 1) {
				if (stemmed[i + j] !== phrase[j] && tokens[i + j] !== phrase[j]) {
					matched = false;
					break;
				}
			}
			if (!matched) continue;
			const before = i > 0 ? stemmed[i - 1] : '';
			if (before === 'not' || before === 'non') continue;
			return true;
		}
	}
	return false;
}

const PURE_QUALIFIER_IGNORE = new Set([
	'certified',
	'100',
	'percent',
	'strictly',
	'verified',
	'pure',
	'completely',
	'fully',
	'and'
]);

const SINGLE_TOKEN_QUALIFIERS = new Set([
	'vegan',
	'vegetarian',
	'nondairy',
	'meatless',
	'gf',
	'keto'
]);

const CLAUSE_CONNECTORS = new Set([
	'and',
	'or',
	'with',
	'plus',
	'contains',
	'containing',
	'contain',
	'includes',
	'including',
	'include'
]);

function isPureDietaryQualifier(segment: string): boolean {
	const words = tokenizeWords(segment);
	if (!words.length) return false;
	let matched = false;
	let i = 0;
	while (i < words.length) {
		const word = words[i];
		if (PURE_QUALIFIER_IGNORE.has(word)) {
			i += 1;
			continue;
		}
		if (
			(word === 'non' && words[i + 1] === 'dairy') ||
			(word === 'plant' && words[i + 1] === 'based') ||
			(word === 'low' && words[i + 1] === 'carb')
		) {
			matched = true;
			i += 2;
			continue;
		}
		if (SINGLE_TOKEN_QUALIFIERS.has(word)) {
			matched = true;
			i += 1;
			continue;
		}
		if (
			i + 2 < words.length &&
			words[i + 2] === 'free' &&
			word === 'tree' &&
			(words[i + 1] === 'nut' || words[i + 1] === 'nuts')
		) {
			matched = true;
			i += 3;
			continue;
		}
		if (
			i + 1 < words.length &&
			words[i + 1] === 'free' &&
			word !== 'not' &&
			word !== 'non' &&
			word !== 'optional' &&
			word !== 'option'
		) {
			matched = true;
			i += 2;
			continue;
		}
		return false;
	}
	return matched;
}

function splitTopLevelCommas(block: string): string[] {
	const parts: string[] = [];
	let current = '';
	let depth = 0;
	for (let i = 0; i < block.length; i += 1) {
		const ch = block[i];
		if (ch === '(' || ch === '[') depth += 1;
		else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1;
		if (ch === ',' && depth === 0) {
			const trimmed = current.trim();
			if (trimmed) parts.push(trimmed);
			current = '';
		} else {
			current += ch;
		}
	}
	const tail = current.trim();
	if (tail) parts.push(tail);
	return parts;
}

function splitConnectorSegment(segment: string): string[] {
	const rawTokens = segment.split(/\s+/).filter(Boolean);
	if (!rawTokens.length) return [];
	const clauses: string[] = [];
	let current: string[] = [];
	for (const rawToken of rawTokens) {
		const cleaned = rawToken.replace(/[^a-z0-9-]/g, '');
		if (!cleaned.includes('-') && CLAUSE_CONNECTORS.has(cleaned)) {
			if (current.length) {
				clauses.push(current.join(' '));
				current = [];
			}
		} else {
			current.push(rawToken);
		}
	}
	if (current.length) clauses.push(current.join(' '));
	return clauses.map((clause) => clause.replace(/\bhalfandhalf\b/g, 'half and half'));
}

function splitIngredientClauses(rawText: string): TokenizedClause[] {
	const folded = foldAscii(rawText).replace(/\bhalf[\s-]+and[\s-]+half\b/g, 'halfandhalf');
	if (!folded.trim()) return [];
	const blocks = folded
		.split(/[;\r\n/|•&+]+/)
		.map((part) => part.trim())
		.filter(Boolean);
	const clauseTexts: string[] = [];

	for (const block of blocks) {
		const commaParts = splitTopLevelCommas(block);
		const blockClauses: string[] = [];
		let pendingQualifier = '';

		for (const commaPart of commaParts) {
			if (isPureDietaryQualifier(commaPart)) {
				if (blockClauses.length > 0) {
					blockClauses[blockClauses.length - 1] =
						`${commaPart} ${blockClauses[blockClauses.length - 1]}`;
				} else {
					pendingQualifier = pendingQualifier ? `${pendingQualifier} ${commaPart}` : commaPart;
				}
				continue;
			}

			let mainText = '';
			const pureQualifiers: string[] = [];
			const extraSegments: string[] = [];
			let idx = 0;
			while (idx < commaPart.length) {
				const ch = commaPart[idx];
				if (ch === '(' || ch === '[') {
					const closeCh = ch === '(' ? ')' : ']';
					let end = idx + 1;
					while (end < commaPart.length && commaPart[end] !== closeCh) end += 1;
					const inner = commaPart.slice(idx + 1, end).trim();
					if (inner) {
						if (isPureDietaryQualifier(inner)) {
							pureQualifiers.push(inner);
						} else {
							extraSegments.push(inner);
						}
					}
					mainText += ' ';
					idx = end < commaPart.length ? end + 1 : commaPart.length;
				} else {
					mainText += ch;
					idx += 1;
				}
			}

			const mainClauses = splitConnectorSegment(mainText.trim());
			if (pendingQualifier && mainClauses.length > 0) {
				mainClauses[0] = `${pendingQualifier} ${mainClauses[0]}`;
				pendingQualifier = '';
			}
			if (pureQualifiers.length > 0 && mainClauses.length > 0) {
				mainClauses[mainClauses.length - 1] =
					`${pureQualifiers.join(' ')} ${mainClauses[mainClauses.length - 1]}`;
			}
			blockClauses.push(...mainClauses);
			for (const extra of extraSegments) {
				for (const sub of extra.split(',')) {
					blockClauses.push(...splitConnectorSegment(sub.trim()));
				}
			}
		}

		if (pendingQualifier) blockClauses.push(pendingQualifier);
		clauseTexts.push(...blockClauses);
	}

	return clauseTexts
		.map((clause) => tokenizeAndStem(clause))
		.filter((entry) => entry.tokens.length > 0);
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

const MILK_DERIVATIVE_PHRASES: readonly (readonly string[])[] = [
	['caseinate'],
	['casein'],
	['whey'],
	['lactalbumin'],
	['lactoglobulin'],
	['lactoferrin'],
	['lactose'],
	['milkfat'],
	['butterfat']
];

const EXPLICIT_DAIRY_FREE_PHRASES: readonly (readonly string[])[] = [
	['vegan'],
	['dairy', 'free'],
	['milk', 'free'],
	['non', 'dairy'],
	['nondairy'],
	['plant', 'based']
];

const DAIRY_ADJECTIVE_BRIDGES = new Set([
	'whipped',
	'whipping',
	'sour',
	'heavy',
	'condensed',
	'evaporated',
	'cream',
	'creamed'
]);

const DIRECT_DAIRY_PHRASES: readonly (readonly string[])[] = [
	['dairy'],
	['ghee'],
	['feta'],
	['parmesan'],
	['parmigiano'],
	['pecorino'],
	['mozzarella'],
	['cheddar'],
	['ricotta'],
	['buttermilk'],
	['mascarpone'],
	['paneer'],
	['halloumi'],
	['brie'],
	['camembert'],
	['gouda'],
	['gruyere'],
	['emmental'],
	['provolone'],
	['asiago'],
	['fontina'],
	['havarti'],
	['manchego'],
	['gorgonzola'],
	['roquefort'],
	['stilton'],
	['queso'],
	['cotija'],
	['burrata'],
	['creme', 'fraiche'],
	['half', 'and', 'half'],
	['kefir'],
	['skyr'],
	['labneh'],
	['quark'],
	['custard'],
	['bechamel'],
	['alfredo'],
	['gelato']
];

function hasPlantDairyPrefix(stemmed: readonly string[], index: number): boolean {
	const prev = index > 0 ? stemmed[index - 1] : '';
	if (PLANT_DAIRY_PREFIXES.has(prev)) return true;
	if (
		index > 1 &&
		DAIRY_ADJECTIVE_BRIDGES.has(prev) &&
		PLANT_DAIRY_PREFIXES.has(stemmed[index - 2])
	) {
		return true;
	}
	return false;
}

function isDairyClause(tokens: readonly string[], stemmed: readonly string[]): boolean {
	// Milk derivatives such as sodium caseinate remain milk allergens even when the product is
	// labeled nondairy (21 CFR 101.4(d)), unless the derivative itself is explicitly negated.
	if (hasAnyUnnegatedPhrase(tokens, stemmed, MILK_DERIVATIVE_PHRASES)) return true;
	if (hasActiveQualifierPhrase(tokens, stemmed, EXPLICIT_DAIRY_FREE_PHRASES)) return false;

	for (let i = 0; i < stemmed.length; i += 1) {
		if (isPhraseNegatedAt(stemmed, i, 1)) continue;
		const word = stemmed[i];
		const prev = i > 0 ? stemmed[i - 1] : '';
		const next = i + 1 < stemmed.length ? stemmed[i + 1] : '';
		if (word === 'butter') {
			if (!NON_DAIRY_BUTTER_PREFIXES.has(prev) && !NON_DAIRY_BUTTER_SUFFIXES.has(next)) {
				return true;
			}
		} else if (word === 'milk') {
			if (!hasPlantDairyPrefix(stemmed, i)) return true;
		} else if (word === 'cream') {
			const isNonDairyOf =
				next === 'of' &&
				i + 2 < stemmed.length &&
				(stemmed[i + 2] === 'tartar' || stemmed[i + 2] === 'coconut');
			const isSoda = next === 'soda';
			if (!hasPlantDairyPrefix(stemmed, i) && !isNonDairyOf && !isSoda) return true;
		} else if (word === 'yogurt' || word === 'yoghurt' || word === 'cheese') {
			if (!hasPlantDairyPrefix(stemmed, i)) return true;
		}
	}

	return hasAnyUnnegatedPhrase(tokens, stemmed, DIRECT_DAIRY_PHRASES);
}

function isDairyIngredient(clauses: readonly TokenizedClause[]): boolean {
	return clauses.some(({ tokens, stemmed }) => isDairyClause(tokens, stemmed));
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
	if (hasActiveQualifierPhrase(tokens, stemmed, GLUTEN_FREE_QUALIFIER_PHRASES)) return false;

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
		if (hasAnyUnnegatedPhrase(tokens, stemmed, wheatGrains)) return true;
	} else if (hasAnyUnnegatedPhrase(tokens, stemmed, STRICT_GLUTEN_GRAIN_PHRASES)) {
		return true;
	}

	const hasGlutenFreeBase = stemmed.some((word) => GLUTEN_FREE_BASE_TOKENS.has(word));
	if (hasGlutenFreeBase) return false;

	return stemmed.some(
		(word, index) =>
			CONDITIONAL_GLUTEN_PRODUCT_TOKENS.has(word) && !isPhraseNegatedAt(stemmed, index, 1)
	);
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
	if (hasAnyUnnegatedPhrase(tokens, stemmed, TREE_NUT_PHRASES)) return true;
	for (let i = 0; i < stemmed.length; i += 1) {
		if (stemmed[i] === 'chestnut' && !isPhraseNegatedAt(stemmed, i, 1)) {
			const prev = i > 0 ? stemmed[i - 1] : '';
			const next = i + 1 < stemmed.length ? stemmed[i + 1] : '';
			if (prev !== 'water' && next !== 'mushroom') return true;
		}
	}
	return false;
}

function isMeatOrPoultryIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasActiveQualifierPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES)) return false;
	return (
		hasAnyUnnegatedPhrase(tokens, stemmed, POULTRY_PHRASES) ||
		hasAnyUnnegatedPhrase(tokens, stemmed, RED_MEAT_PHRASES)
	);
}

function isSeafoodIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasActiveQualifierPhrase(tokens, stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES)) return false;
	return (
		hasAnyUnnegatedPhrase(tokens, stemmed, FISH_PHRASES) ||
		hasAnyUnnegatedPhrase(tokens, stemmed, SHELLFISH_PHRASES)
	);
}

const EXPLICIT_EGG_FREE_PHRASES: readonly (readonly string[])[] = [
	['vegan'],
	['egg', 'free'],
	['plant', 'based']
];

function isEggIngredient(tokens: readonly string[], stemmed: readonly string[]): boolean {
	if (hasActiveQualifierPhrase(tokens, stemmed, EXPLICIT_EGG_FREE_PHRASES)) return false;
	return hasAnyUnnegatedPhrase(tokens, stemmed, EGG_PHRASES);
}

function matchesAvoidedTerm(
	term: string,
	tokens: readonly string[],
	stemmed: readonly string[],
	clauses: readonly TokenizedClause[]
): boolean {
	const parsedTerm = tokenizeAndStem(term);
	if (!parsedTerm.stemmed.length) return false;
	const canonicalKey = parsedTerm.stemmed.join(' ');

	switch (canonicalKey) {
		case 'soy':
		case 'soya':
			return hasAnyUnnegatedPhrase(tokens, stemmed, SOY_PHRASES);
		case 'sesame':
			return hasAnyUnnegatedPhrase(tokens, stemmed, SESAME_PHRASES);
		case 'dairy':
		case 'lactose':
		case 'milk':
		case 'cow milk':
		case 'goat milk':
		case 'sheep milk':
		case 'milk derivative':
		case 'milk protein':
		case 'milk solid':
			return isDairyIngredient(clauses);
		case 'casein':
			return hasAnyUnnegatedPhrase(tokens, stemmed, [['casein'], ['caseinate']]);
		case 'caseinate':
			return hasAnyUnnegatedPhrase(tokens, stemmed, [['caseinate']]);
		case 'whey':
			return hasAnyUnnegatedPhrase(tokens, stemmed, [['whey']]);
		case 'butter': {
			for (let i = 0; i < stemmed.length; i += 1) {
				if (stemmed[i] !== 'butter' || isPhraseNegatedAt(stemmed, i, 1)) continue;
				const prev = i > 0 ? stemmed[i - 1] : '';
				const next = i + 1 < stemmed.length ? stemmed[i + 1] : '';
				if (!NON_DAIRY_BUTTER_PREFIXES.has(prev) && !NON_DAIRY_BUTTER_SUFFIXES.has(next)) {
					return true;
				}
			}
			return false;
		}
		case 'gluten':
			return clauses.some((clause) => isGlutenIngredient(clause.tokens, clause.stemmed, false));
		case 'wheat':
			return clauses.some((clause) => isGlutenIngredient(clause.tokens, clause.stemmed, true));
		case 'peanut':
			return hasAnyUnnegatedPhrase(tokens, stemmed, PEANUT_PHRASES);
		case 'tree nut':
			return isTreeNutIngredient(tokens, stemmed);
		case 'nut':
			return (
				isTreeNutIngredient(tokens, stemmed) ||
				hasAnyUnnegatedPhrase(tokens, stemmed, PEANUT_PHRASES)
			);
		case 'shellfish':
		case 'crustacean':
			return clauses.some(
				(clause) =>
					!hasActiveQualifierPhrase(clause.tokens, clause.stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
					hasAnyUnnegatedPhrase(clause.tokens, clause.stemmed, SHELLFISH_PHRASES)
			);
		case 'fish':
			return clauses.some(
				(clause) =>
					!hasActiveQualifierPhrase(clause.tokens, clause.stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
					hasAnyUnnegatedPhrase(clause.tokens, clause.stemmed, FISH_PHRASES)
			);
		case 'seafood':
			return clauses.some((clause) => isSeafoodIngredient(clause.tokens, clause.stemmed));
		case 'egg':
			return clauses.some((clause) => isEggIngredient(clause.tokens, clause.stemmed));
		case 'poultry':
			return clauses.some(
				(clause) =>
					!hasActiveQualifierPhrase(clause.tokens, clause.stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
					hasAnyUnnegatedPhrase(clause.tokens, clause.stemmed, POULTRY_PHRASES)
			);
		case 'meat':
			return clauses.some((clause) => isMeatOrPoultryIngredient(clause.tokens, clause.stemmed));
		case 'red meat':
			return clauses.some(
				(clause) =>
					!hasActiveQualifierPhrase(clause.tokens, clause.stemmed, PLANT_MEAT_SUBSTITUTE_PHRASES) &&
					hasAnyUnnegatedPhrase(clause.tokens, clause.stemmed, RED_MEAT_PHRASES)
			);
		case 'allium':
			return hasAnyUnnegatedPhrase(tokens, stemmed, ALLIUM_PHRASES);
		default:
			return hasUnnegatedPhrase(tokens, stemmed, parsedTerm.stemmed);
	}
}

function dietReasonForIngredient(
	diet: string,
	tokens: readonly string[],
	stemmed: readonly string[],
	clauses: readonly TokenizedClause[],
	recipeIsTaggedLowCarb: boolean
): string | null {
	if (diet === 'vegan') {
		if (clauses.some((clause) => isMeatOrPoultryIngredient(clause.tokens, clause.stemmed))) {
			return 'meat/poultry';
		}
		if (clauses.some((clause) => isSeafoodIngredient(clause.tokens, clause.stemmed))) {
			return 'fish/seafood';
		}
		if (isDairyIngredient(clauses)) return 'dairy';
		if (clauses.some((clause) => isEggIngredient(clause.tokens, clause.stemmed))) return 'egg';
		if (hasUnnegatedPhrase(tokens, stemmed, ['honey'])) return 'honey';
		if (hasAnyUnnegatedPhrase(tokens, stemmed, GELATIN_PHRASES)) return 'gelatin';
		return null;
	}
	if (diet === 'vegetarian') {
		if (clauses.some((clause) => isMeatOrPoultryIngredient(clause.tokens, clause.stemmed))) {
			return 'meat/poultry';
		}
		if (clauses.some((clause) => isSeafoodIngredient(clause.tokens, clause.stemmed))) {
			return 'fish/seafood';
		}
		if (hasAnyUnnegatedPhrase(tokens, stemmed, GELATIN_PHRASES)) return 'gelatin';
		return null;
	}
	if (diet === 'pescatarian') {
		if (clauses.some((clause) => isMeatOrPoultryIngredient(clause.tokens, clause.stemmed))) {
			return 'meat/poultry';
		}
		if (hasAnyUnnegatedPhrase(tokens, stemmed, GELATIN_PHRASES)) return 'gelatin';
		return null;
	}
	if (diet === 'gluten-free') {
		if (clauses.some((clause) => isGlutenIngredient(clause.tokens, clause.stemmed, false))) {
			return 'gluten';
		}
		return null;
	}
	if (diet === 'dairy-free') {
		if (isDairyIngredient(clauses)) return 'dairy';
		return null;
	}
	if (diet === 'low-carb') {
		if (!recipeIsTaggedLowCarb && hasAnyUnnegatedPhrase(tokens, stemmed, HIGH_CARB_PHRASES)) {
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
		const clauses = splitIngredientClauses(ingredient.name);
		const reasons: string[] = [];

		for (const avoided of avoidedTerms) {
			if (matchesAvoidedTerm(avoided, tokens, stemmed, clauses)) {
				matchedAllergenSet.add(avoided);
				reasons.push(avoided);
			}
		}

		if (diet !== 'none') {
			const dietReason = dietReasonForIngredient(
				diet,
				tokens,
				stemmed,
				clauses,
				recipeIsTaggedLowCarb
			);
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

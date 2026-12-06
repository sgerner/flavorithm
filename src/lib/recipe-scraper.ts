import {
	extractTrailingCategoryBracket,
	isBracketOnlySegment,
	lookupUnitInfo,
	parseIngredientLine,
	unitInfo
} from './domain.ts';
import { clampSubTimesWithinMax, isPublicHttpsHost, recipeHandsOnTime } from './recipe-draft.ts';
import type { Recipe, RecipeIngredient } from './types.ts';

export type ScrapedRecipeMetadata = {
	title: string;
	description: string;
	image: string;
	yield: string;
	time: number;
	prepTime?: number;
	cookTime?: number;
	difficulty?: string;
	cuisine?: string;
	sourceName?: string;
	tags?: string[];
	ingredients: string[];
	steps: string[];
	stepSections?: string[];
	nutrition?: Partial<Recipe['nutrition']>;
	nutritionNote?: string;
};

export type ParsedIngredientLine = {
	ingredient: RecipeIngredient;
	inferredNote?: string;
};

const MAX_ASSUMPTIONS = 30;
const MAX_NOTE_LENGTH = 300;
const DEFAULT_TIME_MINUTES = 30;
const DEFAULT_SERVINGS = 4;

const VULGAR_FRACTIONS: Record<string, string> = {
	'½': '1/2',
	'⅓': '1/3',
	'⅔': '2/3',
	'¼': '1/4',
	'¾': '3/4',
	'⅕': '1/5',
	'⅖': '2/5',
	'⅗': '3/5',
	'⅘': '4/5',
	'⅙': '1/6',
	'⅚': '5/6',
	'⅐': '1/7',
	'⅛': '1/8',
	'⅜': '3/8',
	'⅝': '5/8',
	'⅞': '7/8',
	'⅑': '1/9',
	'⅒': '1/10'
};

const VULGAR_FRACTION_PATTERNS = Object.entries(VULGAR_FRACTIONS).map(([glyph, ascii]) => ({
	afterDigitRe: new RegExp(`(\\d)\\s*${glyph}`, 'g'),
	afterDigitReplacement: `$1 ${ascii}`,
	bareRe: new RegExp(glyph, 'g'),
	ascii
}));

const SUPERSCRIPT_DIGITS: Record<string, string> = {
	'⁰': '0',
	'¹': '1',
	'²': '2',
	'³': '3',
	'⁴': '4',
	'⁵': '5',
	'⁶': '6',
	'⁷': '7',
	'⁸': '8',
	'⁹': '9'
};

const SUBSCRIPT_DIGITS: Record<string, string> = {
	'₀': '0',
	'₁': '1',
	'₂': '2',
	'₃': '3',
	'₄': '4',
	'₅': '5',
	'₆': '6',
	'₇': '7',
	'₈': '8',
	'₉': '9'
};

const NAMED_HTML_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	thinsp: ' ',
	ensp: ' ',
	emsp: ' ',
	hairsp: ' ',
	ndash: '–',
	mdash: '—',
	minus: '−',
	lsquo: '‘',
	rsquo: '’',
	ldquo: '“',
	rdquo: '”',
	deg: '°',
	frasl: '⁄',
	sol: '/',
	times: '×',
	sdot: '⋅',
	middot: '·',
	prime: '′',
	frac12: '½',
	frac14: '¼',
	frac34: '¾',
	frac13: '⅓',
	frac23: '⅔',
	frac15: '⅕',
	frac25: '⅖',
	frac35: '⅗',
	frac45: '⅘',
	frac16: '⅙',
	frac56: '⅚',
	frac17: '⅐',
	frac18: '⅛',
	frac38: '⅜',
	frac58: '⅝',
	frac78: '⅞',
	frac19: '⅑',
	frac110: '⅒'
};

/**
 * Recipe-only unit shorthands, US/metric multi-word phrases, and UN/CEFACT unit codes
 * layered onto shared unit definitions from domain.ts.
 */
const RECIPE_EXTRA_UNIT_TOKENS: Record<string, string> = {
	c: 'cup',
	'us cup': 'cup',
	'us cups': 'cup',
	'metric cup': 'cup',
	'metric cups': 'cup',
	'us tbsp': 'tbsp',
	'us tbsps': 'tbsp',
	'us tablespoon': 'tbsp',
	'us tablespoons': 'tbsp',
	'us tsp': 'tsp',
	'us tsps': 'tsp',
	'us teaspoon': 'tsp',
	'us teaspoons': 'tsp',
	'fl. oz': 'fl oz',
	'us fl oz': 'fl oz',
	'us fl. oz': 'fl oz',
	'us fluid oz': 'fl oz',
	'us fluid ounce': 'fl oz',
	'us fluid ounces': 'fl oz',
	'us pt': 'pt',
	'us pint': 'pt',
	'us pints': 'pt',
	'liquid pint': 'pt',
	'liquid pints': 'pt',
	'dry pint': 'pt',
	'dry pints': 'pt',
	'us qt': 'qt',
	'us quart': 'qt',
	'us quarts': 'qt',
	'liquid quart': 'qt',
	'liquid quarts': 'qt',
	'us gal': 'gal',
	'us gallon': 'gal',
	'us gallons': 'gal',
	'dry oz': 'oz',
	'dry ounce': 'oz',
	'dry ounces': 'oz',
	'net wt oz': 'oz',
	grm: 'g',
	kgm: 'kg',
	mgm: 'mg',
	onz: 'oz',
	lbr: 'lb',
	mlt: 'ml',
	ltr: 'l',
	g21: 'cup',
	g24: 'tbsp',
	g25: 'tsp',
	oza: 'fl oz',
	pti: 'pt',
	qti: 'qt',
	gll: 'gal',
	c62: 'each',
	h87: 'each'
};

/** Food nouns aliased to `each` in domain.ts that must stay in ingredient names like "4 egg yolks". */
const NON_LEADING_RECIPE_UNIT_TOKENS = new Set(['egg', 'eggs']);

const MULTI_WORD_UNITS = [
	'us fluid ounces',
	'us fluid ounce',
	'us fluid oz',
	'us fl. oz',
	'us fl oz',
	'fluid ounces',
	'fluid ounce',
	'fluid oz',
	'fl. oz',
	'fl oz',
	'us tablespoons',
	'us tablespoon',
	'us tbsps',
	'us tbsp',
	'us teaspoons',
	'us teaspoon',
	'us tsps',
	'us tsp',
	'metric cups',
	'metric cup',
	'us cups',
	'us cup',
	'liquid quarts',
	'liquid quart',
	'us quarts',
	'us quart',
	'liquid pints',
	'liquid pint',
	'dry pints',
	'dry pint',
	'us pints',
	'us pint',
	'us gallons',
	'us gallon',
	'dry ounces',
	'dry ounce',
	'dry oz',
	'net wt oz',
	'small head',
	'medium head',
	'large head'
];

const MULTI_WORD_UNIT_PATTERNS = MULTI_WORD_UNITS.map((phrase) => {
	const escaped = phrase.replace(/\./g, '\\.?').replace(/\s+/g, '(?:\\s+|-)');
	return {
		secondaryRe: new RegExp(`^(${escaped})\\.?(?:$|\\s+([\\s\\S]*)|(?=\\s*\\/))`, 'i'),
		leadingRe: new RegExp(
			`^(${escaped})\\.?(?:\\s+([\\s\\S]+)|\\s*(?=\\/\\s*(?:\\d|\\.))([\\s\\S]+)|$)$`,
			'i'
		)
	};
});

const SIZE_ADJECTIVE_UNITS = new Set(['small', 'medium', 'large']);
const UNIT_MODIFIER_ADVERBS = new Set(['firmly', 'lightly', 'loosely', 'tightly']);
const UNIT_MODIFIER_PREFIXES = new Set([
	'heaping',
	'heaped',
	'rounded',
	'scant',
	'level',
	'flat',
	'generous',
	'packed',
	'thick',
	'thin',
	'fresh',
	'whole'
]);

const PACKAGE_CONTAINER_UNITS = new Set([
	'can',
	'jar',
	'bottle',
	'package',
	'pouch',
	'bag',
	'box',
	'carton',
	'tub',
	'container'
]);

const MEASURED_CONTAINER_PREFIX_RE =
	/^(?:cans?|tins?|packages?|pkgs?|packets?|packs?|pouches|pouch|bags?|sticks?|boxes|box|jars?|bottles?|cartons?|tubs?|containers?|blocks?)\b\.?(?:\s+of\b)?(?:\s+([\s\S]*))?$/i;

const NUMBER_WORDS: Record<string, number> = {
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12
};

const PREP_ADVERBS = new Set([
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

const PREP_MODIFIER_WORDS = new Set([
	'chopped',
	'diced',
	'minced',
	'sliced',
	'grated',
	'shredded',
	'crushed',
	'peeled',
	'seeded',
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
	'divided',
	'optional',
	'mashed',
	'crumbled',
	'pitted',
	'stemmed',
	'deveined',
	'zested',
	'juiced',
	'packed',
	'unpacked',
	'leveled',
	'heaping',
	'scant',
	'squeezed',
	'scrubbed',
	'washed',
	'dried',
	'patted',
	'blanched',
	'cooked',
	'uncooked',
	'steamed',
	'boiled',
	'simmered',
	'browned',
	'crisped',
	'scalded',
	'lukewarm',
	'cold',
	'hot',
	'warm',
	'frozen',
	'defrosted',
	'separated',
	'reserved'
]);

const PREP_MODIFIER_PREFIXES = [
	'to taste',
	'as needed',
	'as desired',
	'for ',
	'at room temperature',
	'room temperature',
	'plus more',
	'or ',
	'such as ',
	'preferably ',
	'cut ',
	'broken ',
	'torn ',
	'sliced ',
	'about ',
	'approx',
	'see note'
];

const TRAILING_INLINE_PHRASES = [
	' at room temperature',
	' for garnishing',
	' for drizzling',
	' for greasing',
	' for serving',
	' for garnish',
	' for dusting',
	' to taste',
	' as needed',
	' optional'
];

const MAX_INGREDIENT_NOTE_CHARS = 200;
const MAX_SECTION_CHARS = 100;

export type ExtractedRecipeUrl = {
	url: string | null;
	notes: string;
	urlCount: number;
	hasUnsupportedScheme: boolean;
};

const NON_HTTP_COLON_SCHEMES = [
	'javascript:',
	'data:',
	'vbscript:',
	'mailto:',
	'tel:',
	'blob:',
	'about:'
];

export function containsEmbeddedUrlScheme(value: string): boolean {
	return (
		value.includes('://') || /\b(?:javascript|data|vbscript|mailto|tel|blob|about):\S/i.test(value)
	);
}

function isScannerWhitespace(code: number): boolean {
	return (
		code <= 32 ||
		code === 0x00a0 ||
		code === 0x1680 ||
		(code >= 0x2000 && code <= 0x200a) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0x202f ||
		code === 0x205f ||
		code === 0x3000 ||
		code === 0xfeff
	);
}

function isAsciiSchemeAlpha(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiSchemeChar(code: number): boolean {
	return (
		isAsciiSchemeAlpha(code) ||
		(code >= 48 && code <= 57) ||
		code === 43 ||
		code === 45 ||
		code === 46
	);
}

function isLeadingUrlWrapper(ch: string): boolean {
	return ch === '(' || ch === '<' || ch === '"' || ch === "'" || ch === '[';
}

function isTrailingUrlPunctuation(ch: string): boolean {
	return (
		ch === '.' ||
		ch === ',' ||
		ch === '!' ||
		ch === '?' ||
		ch === ';' ||
		ch === ':' ||
		ch === '"' ||
		ch === "'" ||
		ch === '>'
	);
}

function isMatchingWrapperPair(open: string, close: string): boolean {
	return (
		(open === '(' && close === ')') ||
		(open === '[' && close === ']') ||
		(open === '<' && close === '>') ||
		(open === '"' && close === '"') ||
		(open === "'" && close === "'")
	);
}

function startsWithAsciiIgnoreCase(value: string, prefix: string): boolean {
	if (value.length < prefix.length) return false;
	for (let i = 0; i < prefix.length; i += 1) {
		let code = value.charCodeAt(i);
		if (code >= 65 && code <= 90) code += 32;
		if (code !== prefix.charCodeAt(i)) return false;
	}
	return true;
}

function detectTokenScheme(candidate: string): 'http' | 'other' | 'none' {
	if (
		startsWithAsciiIgnoreCase(candidate, 'https://') ||
		startsWithAsciiIgnoreCase(candidate, 'http://')
	) {
		return 'http';
	}
	for (const prefix of NON_HTTP_COLON_SCHEMES) {
		if (startsWithAsciiIgnoreCase(candidate, prefix)) return 'other';
	}
	if (candidate.length > 3 && isAsciiSchemeAlpha(candidate.charCodeAt(0))) {
		let idx = 1;
		while (idx < candidate.length && idx < 32 && isAsciiSchemeChar(candidate.charCodeAt(idx))) {
			idx += 1;
		}
		if (
			idx < candidate.length - 2 &&
			candidate.charCodeAt(idx) === 58 &&
			candidate.charCodeAt(idx + 1) === 47 &&
			candidate.charCodeAt(idx + 2) === 47
		) {
			return 'other';
		}
	}
	return 'none';
}

function unwrapUrlToken(raw: string): {
	candidate: string;
	removeStart: number;
	removeEnd: number;
} {
	let start = 0;
	let end = raw.length;
	while (start < end && isLeadingUrlWrapper(raw[start])) start += 1;

	let openParens = 0;
	let closeParens = 0;
	let openBrackets = 0;
	let closeBrackets = 0;
	for (let i = start; i < end; i += 1) {
		const ch = raw[i];
		if (ch === '(') openParens += 1;
		else if (ch === ')') closeParens += 1;
		else if (ch === '[') openBrackets += 1;
		else if (ch === ']') closeBrackets += 1;
	}

	while (end > start) {
		const ch = raw[end - 1];
		if (ch === ')') {
			if (closeParens > openParens) {
				closeParens -= 1;
				end -= 1;
				continue;
			}
			break;
		}
		if (ch === ']') {
			if (closeBrackets > openBrackets) {
				closeBrackets -= 1;
				end -= 1;
				continue;
			}
			break;
		}
		if (isTrailingUrlPunctuation(ch)) {
			end -= 1;
			continue;
		}
		break;
	}

	let removeStart = start;
	let removeEnd = end;
	while (
		removeStart > 0 &&
		removeEnd < raw.length &&
		isMatchingWrapperPair(raw[removeStart - 1], raw[removeEnd])
	) {
		removeStart -= 1;
		removeEnd += 1;
	}

	return {
		candidate: raw.slice(start, end),
		removeStart,
		removeEnd
	};
}

function isSeparatorCharacter(ch: string): boolean {
	return ch === '-' || ch === '–' || ch === '—' || ch === '|';
}

function cleanExtractedSegment(segment: string, side: 'before' | 'after'): string {
	let start = 0;
	let end = segment.length;
	while (start < end && isScannerWhitespace(segment.charCodeAt(start))) start += 1;
	while (end > start && isScannerWhitespace(segment.charCodeAt(end - 1))) end -= 1;

	if (side === 'before') {
		while (end > start) {
			const tail = segment[end - 1];
			if (
				tail === ':' ||
				(isSeparatorCharacter(tail) &&
					(end - 1 === start || isScannerWhitespace(segment.charCodeAt(end - 2))))
			) {
				end -= 1;
				while (end > start && isScannerWhitespace(segment.charCodeAt(end - 1))) end -= 1;
				continue;
			}
			break;
		}
	} else {
		while (start < end) {
			const head = segment[start];
			if (
				head === ':' ||
				head === ',' ||
				head === '.' ||
				(isSeparatorCharacter(head) &&
					(start + 1 === end || isScannerWhitespace(segment.charCodeAt(start + 1))))
			) {
				start += 1;
				while (start < end && isScannerWhitespace(segment.charCodeAt(start))) start += 1;
				continue;
			}
			break;
		}
	}
	return segment.slice(start, end);
}

export function extractRecipeUrlFromText(value: string): ExtractedRecipeUrl {
	let urlCount = 0;
	let hasUnsupportedScheme = false;
	let firstUrl: string | null = null;
	let firstRemoveStart = 0;
	let firstRemoveEnd = 0;

	let cursor = 0;
	while (cursor < value.length) {
		while (cursor < value.length && isScannerWhitespace(value.charCodeAt(cursor))) cursor += 1;
		if (cursor >= value.length) break;
		const tokenStart = cursor;
		while (cursor < value.length && !isScannerWhitespace(value.charCodeAt(cursor))) cursor += 1;
		const tokenEnd = cursor;
		const rawToken = value.slice(tokenStart, tokenEnd);

		let subOffset = 0;
		const markdownSplit = rawToken.indexOf('](');
		if (markdownSplit > 0 && detectTokenScheme(unwrapUrlToken(rawToken).candidate) === 'none') {
			subOffset = markdownSplit + 1;
		}

		const targetSlice = subOffset > 0 ? rawToken.slice(subOffset) : rawToken;
		const unwrapped = unwrapUrlToken(targetSlice);
		if (!unwrapped.candidate) continue;

		const scheme = detectTokenScheme(unwrapped.candidate);
		if (scheme === 'other') {
			hasUnsupportedScheme = true;
			continue;
		}
		if (scheme === 'http') {
			try {
				const parsed = new URL(unwrapped.candidate);
				if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) {
					urlCount += 1;
					if (urlCount === 1) {
						firstUrl = unwrapped.candidate;
						firstRemoveStart = tokenStart + subOffset + unwrapped.removeStart;
						firstRemoveEnd = tokenStart + subOffset + unwrapped.removeEnd;
					}
				} else {
					hasUnsupportedScheme = true;
				}
			} catch {
				hasUnsupportedScheme = true;
			}
		}
	}

	if (urlCount !== 1 || hasUnsupportedScheme || !firstUrl) {
		return {
			url: null,
			notes: value.trim(),
			urlCount,
			hasUnsupportedScheme
		};
	}

	let beforeRaw = value.slice(0, firstRemoveStart);
	const afterRaw = value.slice(firstRemoveEnd);
	if (beforeRaw.endsWith(']') && beforeRaw.includes('[')) {
		const openBracket = beforeRaw.lastIndexOf('[');
		beforeRaw = beforeRaw.slice(0, openBracket) + beforeRaw.slice(openBracket + 1, -1);
	}
	const before = cleanExtractedSegment(beforeRaw, 'before');
	const after = cleanExtractedSegment(afterRaw, 'after');
	const notes = before && after ? `${before}\n${after}` : before || after;

	return {
		url: firstUrl,
		notes,
		urlCount: 1,
		hasUnsupportedScheme: false
	};
}

export function isStandaloneRecipeUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return false;
	for (let i = 0; i < trimmed.length; i += 1) {
		if (isScannerWhitespace(trimmed.charCodeAt(i))) return false;
	}
	const extracted = extractRecipeUrlFromText(trimmed);
	return (
		!extracted.hasUnsupportedScheme &&
		extracted.urlCount === 1 &&
		extracted.url === trimmed &&
		extracted.notes === ''
	);
}

function isTitleDecorationChar(ch: string): boolean {
	return (
		ch === '-' ||
		ch === '–' ||
		ch === '—' ||
		ch === '|' ||
		ch === ':' ||
		ch === '·' ||
		ch === '•' ||
		ch === '"' ||
		ch === "'" ||
		ch === '“' ||
		ch === '”' ||
		ch === '‘' ||
		ch === '’'
	);
}

function normalizeComparableTitle(value: string): string {
	const decoded = decodeRecipeText(value);
	const compact: string[] = [];
	let pendingSpace = false;
	for (let i = 0; i < decoded.length; i += 1) {
		const code = decoded.charCodeAt(i);
		if (isScannerWhitespace(code)) {
			pendingSpace = compact.length > 0;
			continue;
		}
		if (pendingSpace) {
			compact.push(' ');
			pendingSpace = false;
		}
		compact.push(decoded[i]);
	}
	const joined = compact.join('');
	let start = 0;
	let end = joined.length;
	while (start < end && (joined[start] === ' ' || isTitleDecorationChar(joined[start]))) {
		start += 1;
	}
	while (end > start && (joined[end - 1] === ' ' || isTitleDecorationChar(joined[end - 1]))) {
		end -= 1;
	}
	return joined.slice(start, end).toLowerCase();
}

const TITLE_BRAND_SEPARATORS = [' | ', ' - ', ' – ', ' — ', ' • ', ' · ', ' :: '];

function expandComparableTitleVariants(value: string): string[] {
	const full = normalizeComparableTitle(value);
	if (!full) return [];
	const variants = [full];
	for (const sep of TITLE_BRAND_SEPARATORS) {
		const idx = full.indexOf(sep);
		if (idx >= 3) {
			const head = normalizeComparableTitle(full.slice(0, idx));
			if (head.length >= 3 && !variants.includes(head)) {
				variants.push(head);
			}
		}
	}
	return variants;
}

export function stripDuplicateRecipeTitles(rawNotes: string, titles: readonly string[]): string[] {
	if (!rawNotes.trim()) return [];
	const knownTitles = new Set<string>();
	for (const title of titles) {
		for (const variant of expandComparableTitleVariants(title)) {
			knownTitles.add(variant);
		}
	}
	const kept: string[] = [];
	for (const rawLine of rawNotes.split(/\r?\n/)) {
		const cleaned = cleanExtractedSegment(rawLine, 'after');
		if (!cleaned) continue;
		const variants = expandComparableTitleVariants(cleaned);
		if (variants.length === 0 || variants.some((variant) => knownTitles.has(variant))) continue;
		kept.push(cleaned);
	}
	return kept;
}

const YIELD_BATCH_OR_CONTAINER_WORDS = new Set([
	'recipe',
	'recipes',
	'batch',
	'batches',
	'can',
	'cans',
	'jar',
	'jars',
	'bottle',
	'bottles',
	'pot',
	'pots',
	'pan',
	'pans',
	'skillet',
	'skillets',
	'wok',
	'woks',
	'casserole',
	'casseroles',
	'tray',
	'trays',
	'sheet',
	'sheets',
	'dish',
	'dishes',
	'container',
	'containers',
	'package',
	'packages',
	'pkg',
	'pkgs',
	'packet',
	'packets',
	'pouch',
	'pouches',
	'box',
	'boxes',
	'bag',
	'bags',
	'tub',
	'tubs',
	'tin',
	'tins',
	'carton',
	'cartons',
	'pitcher',
	'pitchers',
	'jug',
	'jugs',
	'carafe',
	'carafes',
	'loaf',
	'loaves',
	'cake',
	'cakes',
	'cheesecake',
	'cheesecakes',
	'bundt',
	'bundts',
	'pie',
	'pies',
	'tart',
	'tarts',
	'galette',
	'galettes',
	'quiche',
	'quiches',
	'pizza',
	'pizzas',
	'boule',
	'boules',
	'baguette',
	'baguettes',
	'crust',
	'crusts',
	'log',
	'logs',
	'block',
	'blocks'
]);

const YIELD_DIMENSION_OR_MEASUREMENT_RE =
	/^(?:inch|inches|in|cm|centimeter|centimeters|centimetre|centimetres|mm|millimeter|millimeters|millimetre|millimetres|g|gr|grm|gram|grams|kg|kgm|kilo|kilos|kilogram|kilograms|mg|mgm|milligram|milligrams|ug|µg|μg|mc|mcg|microgram|micrograms|oz|onz|ounce|ounces|lb|lbs|lbr|pound|pounds|ml|mlt|milliliter|milliliters|millilitre|millilitres|cl|clt|centiliter|centiliters|centilitre|centilitres|dl|dlt|deciliter|deciliters|decilitre|decilitres|l|ltr|liter|liters|litre|litres|tsp|g25|tsps|teaspoon|teaspoons|tbsp|g24|tbs|tbsps|tablespoon|tablespoons|cup|cups|g21|fl\s*oz|oza|fluid\s+oz|fluid\s+ounce|fluid\s+ounces|pt|pti|pint|pints|qt|qti|quart|quarts|gal|gll|gallon|gallons)$/i;

function isEcmaScriptWhitespace(code: number): boolean {
	return (
		code === 0x20 ||
		(code >= 0x09 && code <= 0x0d) ||
		code === 0x00a0 ||
		code === 0x1680 ||
		(code >= 0x2000 && code <= 0x200a) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0x202f ||
		code === 0x205f ||
		code === 0x3000 ||
		code === 0xfeff
	);
}

function isHtmlTagNameChar(code: number): boolean {
	return isAsciiSchemeAlpha(code) || (code >= 48 && code <= 57) || code === 45 || code === 58;
}

function stripHtmlTagsLinearly(input: string): string {
	let ltIdx = input.indexOf('<');
	if (ltIdx === -1) return input;

	const len = input.length;
	let out = '';
	let cursor = 0;

	while (ltIdx !== -1) {
		if (ltIdx > cursor) {
			out += input.slice(cursor, ltIdx);
		}
		let pos = ltIdx + 1;
		if (pos < len && input.charCodeAt(pos) === 47) {
			pos += 1;
		}
		if (pos >= len || !isAsciiSchemeAlpha(input.charCodeAt(pos))) {
			out += input.slice(ltIdx, pos);
			cursor = pos;
			ltIdx = input.indexOf('<', cursor);
			continue;
		}
		pos += 1;
		while (pos < len && isHtmlTagNameChar(input.charCodeAt(pos))) {
			pos += 1;
		}
		if (pos >= len) {
			out += input.slice(ltIdx);
			cursor = len;
			break;
		}
		const afterName = input.charCodeAt(pos);
		if (afterName === 62) {
			out += ' ';
			cursor = pos + 1;
			ltIdx = input.indexOf('<', cursor);
			continue;
		}
		if (!isEcmaScriptWhitespace(afterName)) {
			out += input.slice(ltIdx, pos);
			cursor = pos;
			ltIdx = afterName === 60 ? pos : input.indexOf('<', cursor);
			continue;
		}
		let scan = pos + 1;
		while (scan < len) {
			const ch = input.charCodeAt(scan);
			if (ch === 62 || ch === 60) break;
			scan += 1;
		}
		if (scan >= len) {
			out += input.slice(ltIdx);
			cursor = len;
			break;
		}
		if (input.charCodeAt(scan) === 62) {
			out += ' ';
			cursor = scan + 1;
			ltIdx = input.indexOf('<', cursor);
		} else {
			out += input.slice(ltIdx, scan);
			cursor = scan;
			ltIdx = scan;
		}
	}

	if (cursor < len) {
		out += input.slice(cursor);
	}
	return out;
}

export function decodeRecipeText(value: string): string {
	const withoutTags = stripHtmlTagsLinearly(value.replace(/<br\s*\/?>/gi, '\n'));
	return withoutTags.replace(/&(#x[\da-f]+|#\d+|[a-z0-9]+);/gi, (full, rawEntity: string) => {
		if (rawEntity === 'Prime') return '″';
		const entity = rawEntity.toLowerCase();
		if (Object.hasOwn(NAMED_HTML_ENTITIES, entity)) {
			return NAMED_HTML_ENTITIES[entity];
		}
		if (entity.startsWith('#x')) {
			const code = Number.parseInt(entity.slice(2), 16);
			return safeCodePoint(code) ?? full;
		}
		if (entity.startsWith('#')) {
			const code = Number.parseInt(entity.slice(1), 10);
			return safeCodePoint(code) ?? full;
		}
		return full;
	});
}

function safeCodePoint(code: number): string | undefined {
	try {
		return Number.isInteger(code) && code > 0 && code <= 0x10ffff
			? String.fromCodePoint(code)
			: undefined;
	} catch {
		return undefined;
	}
}

function canonicalUnit(token: string): string | undefined {
	const cleaned = token
		.toLowerCase()
		.trim()
		.replace(/^[-–—]+/, '')
		.replace(/[-_]+/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/\.$/, '')
		.trim();
	if (!cleaned || NON_LEADING_RECIPE_UNIT_TOKENS.has(cleaned)) return undefined;
	const shared = lookupUnitInfo(cleaned);
	if (shared) return shared.display;
	const extra = RECIPE_EXTRA_UNIT_TOKENS[cleaned];
	if (extra) return unitInfo(extra).display;
	return undefined;
}

function isMassOrVolumeUnit(unit: string): boolean {
	const dim = unitInfo(unit).dimension;
	return dim === 'mass' || dim === 'volume';
}

function normalizeFractions(input: string): string {
	let result = input.replace(/[\u2044\u2215]/g, '/').replace(/\u2212/g, '-');
	result = result.replace(
		/([⁰¹²³⁴⁵⁶⁷⁸⁹]+)\s*\/\s*([₀₁₂₃₄₅₆₇₈₉]+)/g,
		(_match, rawNum: string, rawDen: string) => {
			const num = [...rawNum].map((ch) => SUPERSCRIPT_DIGITS[ch] ?? ch).join('');
			const den = [...rawDen].map((ch) => SUBSCRIPT_DIGITS[ch] ?? ch).join('');
			return ` ${num}/${den} `;
		}
	);
	for (const { afterDigitRe, afterDigitReplacement, bareRe, ascii } of VULGAR_FRACTION_PATTERNS) {
		result = result.replace(afterDigitRe, afterDigitReplacement).replace(bareRe, ascii);
	}
	return result.replace(/\s+/g, ' ').trim();
}

const QUANTITY_SENTINEL = 'itemtoken';

function evaluateQuantityToken(token: string): number | undefined {
	const parsed = parseIngredientLine(`${token} ${QUANTITY_SENTINEL}`);
	if (
		parsed &&
		parsed.name === QUANTITY_SENTINEL &&
		parsed.unit === 'each' &&
		Number.isFinite(parsed.quantity) &&
		parsed.quantity > 0
	) {
		return parsed.quantity;
	}
	return undefined;
}

function parseLeadingNumber(text: string): { value: number; rest: string } | undefined {
	const trimmed = normalizeFractions(text)
		.trim()
		.replace(/^(?:about|approx\.?|approximately)\s+(?=\d|\.)/i, '');

	const mixed = /^(\d+)(?:\s+|-)(?:(\d+)\s*\/\s*(\d+))(?=\s|[-–—/]|[a-zA-Z(]|$)/.exec(trimmed);
	if (mixed) {
		const whole = Number(mixed[1]);
		const num = Number(mixed[2]);
		const den = Number(mixed[3]);
		if (den > 0 && num < den) {
			const value =
				evaluateQuantityToken(`${mixed[1]} ${mixed[2]}/${mixed[3]}`) ?? whole + num / den;
			return {
				value,
				rest: stripRangeContinuation(trimmed.slice(mixed[0].length))
			};
		}
	}

	const fraction = /^(\d+)\s*\/\s*(\d+)(?=\s|[-–—/]|[a-zA-Z(]|$)/.exec(trimmed);
	if (fraction) {
		const num = Number(fraction[1]);
		const den = Number(fraction[2]);
		if (den > 0) {
			const value = num === 0 ? 0 : (evaluateQuantityToken(fraction[0]) ?? num / den);
			return {
				value,
				rest: stripRangeContinuation(trimmed.slice(fraction[0].length))
			};
		}
	}

	const decimalOrThousands =
		/^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+,\d{1,2}(?!\d)|\d+(?:\.\d+)?|\.\d+)(?=\s|[-–—/]|[a-zA-Z(]|$)/.exec(
			trimmed
		);
	if (decimalOrThousands) {
		const raw = decimalOrThousands[0];
		const isDecimalComma = /^\d+,\d{1,2}$/.test(raw);
		const normalized = isDecimalComma ? raw.replace(',', '.') : raw.replace(/,/g, '');
		const numeric = Number(normalized);
		if (Number.isFinite(numeric)) {
			const value = numeric === 0 ? 0 : (evaluateQuantityToken(normalized) ?? numeric);
			return {
				value,
				rest: stripRangeContinuation(trimmed.slice(raw.length))
			};
		}
	}

	return undefined;
}

const SECTION_EXCLUDED_UNITS = new Set([
	'pinch',
	'dash',
	'handful',
	'bunch',
	'sprig',
	'stalk',
	'leaf',
	'can',
	'jar',
	'bottle',
	'clove',
	'head',
	'slice',
	'package',
	'bag',
	'box',
	'stick'
]);

function collapseWhitespace(value: string): string {
	let out = '';
	let prevSpace = true;
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		const isSpace =
			code === 32 ||
			code === 9 ||
			code === 10 ||
			code === 13 ||
			code === 12 ||
			code === 11 ||
			code === 160;
		if (isSpace) {
			if (!prevSpace) {
				out += ' ';
				prevSpace = true;
			}
		} else {
			out += value[i];
			prevSpace = false;
		}
	}
	return prevSpace && out.length > 0 ? out.slice(0, -1) : out;
}

function trimEdgePunctuation(value: string): string {
	const punct = ',-–—:;.';
	let start = 0;
	let end = value.length;
	while (start < end && (value[start] === ' ' || punct.includes(value[start]))) start += 1;
	while (end > start && (value[end - 1] === ' ' || punct.includes(value[end - 1]))) end -= 1;
	return value.slice(start, end);
}

function stripLeadingBullets(value: string): string {
	const bullets = '•*▪◦-–—';
	let index = 0;
	while (index < value.length && (value[index] === ' ' || bullets.includes(value[index]))) {
		index += 1;
	}
	return value.slice(index);
}

function isDividerOnly(value: string): boolean {
	const dividers = '-–—*=_# ';
	for (let i = 0; i < value.length; i += 1) {
		if (!dividers.includes(value[i])) return false;
	}
	return true;
}

function stripRangeContinuation(rest: string): string {
	const rangeMatch =
		/^(?:\s*(?:[-–—]|to|or)\s*(?:\d+(?:\s+|-)\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?|\.\d+))(?=\s|[-a-zA-Z(]|$)/i.exec(
			rest
		);
	return (rangeMatch ? rest.slice(rangeMatch[0].length) : rest).trim();
}

function consumeSecondaryUnitToken(text: string): { unit: string; rest: string } | undefined {
	const trimmed = text.trim().replace(/^[-–—]+\s*(?=[a-zA-Z])/, '');
	if (!trimmed) return undefined;

	for (const { secondaryRe } of MULTI_WORD_UNIT_PATTERNS) {
		const match = secondaryRe.exec(trimmed);
		if (match) {
			const unit = canonicalUnit(match[1]);
			if (unit) return { unit, rest: (match[2] ?? '').trim() };
		}
	}

	const singleMatch = /^([a-zA-Z][a-zA-Z0-9]*)\.?(?:$|\s+([\s\S]*)|(?=\s*\/))/.exec(trimmed);
	if (singleMatch) {
		const rawToken = singleMatch[1];
		if (rawToken.toLowerCase() === 'c' && !/^c\./i.test(trimmed)) return undefined;
		const unit = canonicalUnit(rawToken);
		if (unit) return { unit, rest: (singleMatch[2] ?? '').trim() };
	}
	return undefined;
}

function stripSecondarySlashUnits(text: string): string {
	let current = text.trim();
	for (let i = 0; i < 3; i += 1) {
		if (!/^\/\s*(?=\d|\.)/.test(current)) break;
		const afterSlash = current.replace(/^\/\s*/, '');
		const secNumber = parseLeadingNumber(afterSlash);
		if (!secNumber) break;
		const secUnit = consumeSecondaryUnitToken(secNumber.rest);
		if (!secUnit) break;
		current = secUnit.rest;
	}
	return current;
}

function stripTrailingSlashMeasurement(value: string): string {
	let current = value.trim();
	for (let i = 0; i < 3; i += 1) {
		const slashIdx = current.lastIndexOf('/');
		if (slashIdx <= 0 || current[slashIdx - 1] !== ' ') break;
		const before = current.slice(0, slashIdx).trim();
		const after = current.slice(slashIdx + 1).trim();
		if (!before || !after) break;
		const num = parseLeadingNumber(after);
		if (!num || !(num.value > 0) || !num.rest) break;
		const secUnit = consumeSecondaryUnitToken(num.rest);
		if (!secUnit || !isMassOrVolumeUnit(secUnit.unit) || secUnit.rest) break;
		current = before;
	}
	return current;
}

function matchLeadingUnit(
	text: string,
	allowAttachedUnit: boolean,
	allowEmptyRemainderForMeasured = false
): { unit: string; rest: string } | undefined {
	const rawTrimmed = text.trim();
	if (!rawTrimmed) return undefined;
	const hasLeadingHyphen = /^-(?=[a-zA-Z])/.test(rawTrimmed);
	const trimmed = hasLeadingHyphen ? rawTrimmed.slice(1).trim() : rawTrimmed;
	if (!trimmed) return undefined;
	const effectiveAllowAttached = allowAttachedUnit || hasLeadingHyphen;

	for (const { leadingRe } of MULTI_WORD_UNIT_PATTERNS) {
		const match = leadingRe.exec(trimmed);
		if (match) {
			const unit = canonicalUnit(match[1]);
			if (!unit) continue;
			const rawRemainder = (match[2] ?? match[3] ?? '').trim();
			const afterSlash = stripSecondarySlashUnits(rawRemainder);
			const afterOf = stripLeadingOf(afterSlash);
			if (afterOf || (allowEmptyRemainderForMeasured && isMassOrVolumeUnit(unit))) {
				return { unit, rest: afterOf };
			}
		}
	}

	const adverbModifierMatch = /^([a-zA-Z]+)\s+([a-zA-Z]+)\s+([\s\S]+)$/.exec(trimmed);
	if (
		adverbModifierMatch &&
		UNIT_MODIFIER_ADVERBS.has(adverbModifierMatch[1].toLowerCase()) &&
		adverbModifierMatch[2].toLowerCase() === 'packed'
	) {
		const nested = matchLeadingUnit(adverbModifierMatch[3], false, allowEmptyRemainderForMeasured);
		if (nested) return nested;
	}

	const singleMatch =
		/^([a-zA-Z][a-zA-Z0-9]*)\.?(?:\s+([\s\S]+)|\s*(?=\/\s*(?:\d|\.))([\s\S]+)|$)$/.exec(trimmed);
	if (singleMatch) {
		const rawToken = singleMatch[1].trim();
		const lowerToken = rawToken.toLowerCase();
		const rawRemainder = (singleMatch[2] ?? singleMatch[3] ?? '').trim();

		if (
			rawRemainder &&
			(SIZE_ADJECTIVE_UNITS.has(lowerToken) || UNIT_MODIFIER_PREFIXES.has(lowerToken))
		) {
			const nestedUnit = matchLeadingUnit(rawRemainder, false, allowEmptyRemainderForMeasured);
			if (nestedUnit) return nestedUnit;
			if (!SIZE_ADJECTIVE_UNITS.has(lowerToken) && lowerToken !== 'whole') {
				return undefined;
			}
		}

		if (!effectiveAllowAttached && rawToken.length === 1 && !/^(?:g|l)$/i.test(rawToken)) {
			if (lowerToken !== 'c' || !/^c\./i.test(trimmed)) return undefined;
		}
		if (lowerToken === 'c' && !/^c\./i.test(trimmed)) return undefined;

		const unit = canonicalUnit(rawToken);
		if (!unit) return undefined;
		const afterSlash = stripSecondarySlashUnits(rawRemainder);
		const afterOf = stripLeadingOf(afterSlash);
		if (afterOf || (allowEmptyRemainderForMeasured && isMassOrVolumeUnit(unit))) {
			return { unit, rest: afterOf };
		}
	}

	return undefined;
}

function parseExplicitMeasurement(rawText: string): { value: number; unit: string } | undefined {
	const cleaned = rawText
		.trim()
		.replace(/^(?:net\s+wt\.?|net\s+weight)\s+/i, '')
		.trim();
	const num = parseLeadingNumber(cleaned);
	if (!num || !(num.value > 0) || !num.rest) return undefined;
	const unitMatch = consumeSecondaryUnitToken(num.rest);
	if (!unitMatch || !isMassOrVolumeUnit(unitMatch.unit)) return undefined;
	const leftover = stripSecondarySlashUnits(unitMatch.rest).trim();
	if (leftover) return undefined;
	return { value: num.value, unit: unitMatch.unit };
}

function splitParenSizeAndNotes(rawText: string): {
	size?: { value: number; unit: string };
	extraNotes: string[];
} {
	const direct = parseExplicitMeasurement(rawText);
	if (direct) return { size: direct, extraNotes: [] };
	let size: { value: number; unit: string } | undefined;
	const extraNotes: string[] = [];
	for (const clause of rawText.split(/[,;]+/)) {
		const cleaned = trimEdgePunctuation(collapseWhitespace(clause));
		if (!cleaned) continue;
		if (!size) {
			const measured = parseExplicitMeasurement(cleaned);
			if (measured) {
				size = measured;
				continue;
			}
		}
		extraNotes.push(cleaned);
	}
	return { size, extraNotes };
}

function formatSizedContainerUnit(
	containerUnit: string,
	size: { value: number; unit: string }
): string {
	return unitInfo(
		`${containerUnit} (${clampPositiveQuantity(size.value)} ${size.unit})`
	).display.slice(0, 40);
}

function stripContainerWordAfterMeasuredUnit(unit: string, rest: string): string {
	if (!isMassOrVolumeUnit(unit)) return rest;
	const trimmed = rest.trim();
	if (!trimmed) return '';
	const match = MEASURED_CONTAINER_PREFIX_RE.exec(trimmed);
	if (!match) return rest;
	return stripLeadingOf(match[1] ?? '');
}

function stripLeadingOf(value: string): string {
	const trimmed = collapseWhitespace(value);
	if (trimmed.length > 3 && trimmed.slice(0, 3).toLowerCase() === 'of ') {
		return trimmed.slice(3).trim();
	}
	return trimmed;
}

function extractParentheticalNotes(value: string): { text: string; notes: string[] } {
	const notes: string[] = [];
	let outside = '';
	let depth = 0;
	let parenStart = -1;
	for (let i = 0; i < value.length; i += 1) {
		const ch = value[i];
		if (ch === '(') {
			if (depth === 0) {
				parenStart = i + 1;
				outside += ' ';
			}
			depth += 1;
		} else if (ch === ')' && depth > 0) {
			depth -= 1;
			if (depth === 0 && parenStart >= 0) {
				const inner = trimEdgePunctuation(collapseWhitespace(value.slice(parenStart, i)));
				if (inner) notes.push(inner);
				parenStart = -1;
			}
		} else if (depth === 0) {
			outside += ch;
		}
	}
	if (depth > 0 && parenStart >= 0) {
		outside += '(' + value.slice(parenStart);
	}
	return { text: collapseWhitespace(outside), notes };
}

function isPrepModifierSegment(segment: string): boolean {
	const normalized = trimEdgePunctuation(collapseWhitespace(segment)).toLowerCase();
	if (!normalized) return false;
	for (const prefix of PREP_MODIFIER_PREFIXES) {
		if (normalized === prefix.trim() || normalized.startsWith(prefix)) return true;
	}
	const words = normalized.split(' ');
	let idx = 0;
	while (idx < words.length && PREP_ADVERBS.has(words[idx])) idx += 1;
	if (idx >= words.length) return false;
	const rest = words.slice(idx).join(' ');
	for (const prefix of PREP_MODIFIER_PREFIXES) {
		if (rest === prefix.trim() || rest.startsWith(prefix)) return true;
	}
	const headWord = words[idx].replace(/[^a-z]/g, '');
	return PREP_MODIFIER_WORDS.has(headWord);
}

function splitTrailingInlineNote(value: string): { namePart: string; notePart?: string } {
	const collapsed = collapseWhitespace(value);
	const lower = collapsed.toLowerCase();
	const subMarkers = [' or substitute ', ' or sub '];
	for (const marker of subMarkers) {
		const idx = lower.indexOf(marker);
		if (idx > 0) {
			const head = trimEdgePunctuation(collapsed.slice(0, idx));
			const tail = trimEdgePunctuation(collapsed.slice(idx + 1));
			if (head && tail) return { namePart: head, notePart: tail };
		}
	}
	for (const suffix of TRAILING_INLINE_PHRASES) {
		if (lower.endsWith(suffix) && collapsed.length > suffix.length) {
			const head = trimEdgePunctuation(collapsed.slice(0, collapsed.length - suffix.length));
			const tail = trimEdgePunctuation(collapsed.slice(collapsed.length - suffix.length));
			if (head && tail) return { namePart: head, notePart: tail };
		}
	}
	return { namePart: collapsed };
}

function extractIngredientDetails(
	raw: string,
	fallback: string,
	prefixNotes: string[] = []
): { name: string; note?: string } {
	const stripped = stripLeadingOf(raw);
	const { text: rawWithoutParens, notes: parenNotes } = extractParentheticalNotes(stripped);
	const withoutParens = stripLeadingOf(rawWithoutParens);
	const baseText = stripTrailingSlashMeasurement(withoutParens || stripped);

	const rawParts = baseText.split(',');
	const nameParts: string[] = [];
	const commaNotes: string[] = [];
	let inPrepTail = false;
	for (let i = 0; i < rawParts.length; i += 1) {
		const part = collapseWhitespace(rawParts[i]);
		if (!part) continue;
		if (i === 0) {
			nameParts.push(part);
			continue;
		}
		if (inPrepTail || isPrepModifierSegment(part)) {
			inPrepTail = true;
			const cleanedNote = trimEdgePunctuation(part);
			if (cleanedNote) commaNotes.push(cleanedNote);
		} else {
			nameParts.push(part);
		}
	}

	const joinedNameCandidate = stripTrailingSlashMeasurement(nameParts.join(', '));
	const { namePart, notePart: inlineSuffixNote } = splitTrailingInlineNote(joinedNameCandidate);
	const cleanedName = trimEdgePunctuation(stripTrailingSlashMeasurement(namePart));

	const fallbackCleaned = trimEdgePunctuation(collapseWhitespace(fallback));
	const finalName =
		(cleanedName || fallbackCleaned || 'Ingredient').slice(0, 100).trim() || 'Ingredient';

	const combinedNotes: string[] = [];
	for (const entry of [
		...prefixNotes,
		...parenNotes,
		...(inlineSuffixNote ? [inlineSuffixNote] : []),
		...commaNotes
	]) {
		const trimmed = trimEdgePunctuation(collapseWhitespace(entry));
		if (
			trimmed &&
			!combinedNotes.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())
		) {
			combinedNotes.push(trimmed);
		}
	}

	const joinedNote = combinedNotes.join(', ').slice(0, MAX_INGREDIENT_NOTE_CHARS).trim();
	return {
		name: finalName,
		...(joinedNote ? { note: joinedNote } : {})
	};
}

function clampPositiveQuantity(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 1;
	const clamped = Math.min(1_000_000, value);
	const rounded = Math.round(clamped * 1_000_000) / 1_000_000;
	return rounded > 0 ? rounded : 0.01;
}

export function parseRecipeIngredientLine(rawLine: string): ParsedIngredientLine {
	let decoded = stripLeadingBullets(collapseWhitespace(decodeRecipeText(rawLine)));
	const lastChar = decoded[decoded.length - 1];
	const withoutTrailingPunct =
		lastChar === '.' || lastChar === ',' || lastChar === ';' || lastChar === ':'
			? decoded.slice(0, -1).trim()
			: decoded;
	const bracketExtracted = extractTrailingCategoryBracket(withoutTrailingPunct);
	if (bracketExtracted.body !== withoutTrailingPunct) {
		decoded = bracketExtracted.body;
	}
	const normalized = normalizeFractions(decoded);
	const toTaste = /\bto taste\b/i.test(decoded);

	// Check "a pinch of salt" / "an ounce of ..."
	const articleMatch = /^(?:a|an)\s+(.+)$/i.exec(normalized);
	if (articleMatch) {
		const unitMatch = matchLeadingUnit(articleMatch[1], false);
		if (unitMatch) {
			const cleanedRest = stripContainerWordAfterMeasuredUnit(unitMatch.unit, unitMatch.rest);
			const details = extractIngredientDetails(cleanedRest, unitMatch.rest || decoded);
			return {
				ingredient: {
					name: details.name,
					quantity: 1,
					unit: unitMatch.unit.slice(0, 40),
					...(details.note ? { note: details.note } : {})
				}
			};
		}
	}

	const leadingNumber = parseLeadingNumber(normalized);
	if (leadingNumber) {
		const positiveValid = Number.isFinite(leadingNumber.value) && leadingNumber.value > 0;
		const quantity = clampPositiveQuantity(leadingNumber.value);
		let remainder = leadingNumber.rest;
		const leadingNotes: string[] = [];

		// 1. Handle multipliers right after quantity: e.g. "2 x 400g chopped tomatoes", "2 × 400g cans tomatoes"
		const multiplierMatch = /^[x×]\s*(?=\d|\.)(.+)$/i.exec(remainder);
		if (multiplierMatch) {
			const subNumber = parseLeadingNumber(multiplierMatch[1]);
			if (subNumber && subNumber.value > 0) {
				const subUnit = matchLeadingUnit(subNumber.rest, true, true);
				if (subUnit) {
					const totalQuantity = clampPositiveQuantity(quantity * subNumber.value);
					const cleanedRest = stripContainerWordAfterMeasuredUnit(subUnit.unit, subUnit.rest);
					const details = extractIngredientDetails(
						cleanedRest,
						cleanedRest ? subUnit.rest : subUnit.rest || 'Ingredient',
						leadingNotes
					);
					return {
						ingredient: {
							name: details.name,
							quantity: totalQuantity,
							unit: subUnit.unit.slice(0, 40),
							...(details.note ? { note: details.note } : {})
						}
					};
				}
			}
		}

		// 2. Handle package-size or note parentheticals right after quantity:
		// e.g. "1 (15-ounce) can chickpeas" -> 1 can (15 oz); "1 (14-ounce) package firm tofu" -> 1 package (14 oz); "1 (14 oz) firm tofu" -> 14 oz
		if (remainder.startsWith('(')) {
			const closeIdx = remainder.indexOf(')');
			if (closeIdx > 1 && closeIdx <= 80 && !remainder.slice(1, closeIdx).includes('(')) {
				const parenRaw = trimEdgePunctuation(collapseWhitespace(remainder.slice(1, closeIdx)));
				const afterParen = remainder.slice(closeIdx + 1).trim();
				const afterParenUnit = afterParen ? matchLeadingUnit(afterParen, false) : undefined;
				const { size: parenSize, extraNotes } = splitParenSizeAndNotes(parenRaw);

				if (parenSize && afterParenUnit && PACKAGE_CONTAINER_UNITS.has(afterParenUnit.unit)) {
					const sizedUnit = formatSizedContainerUnit(afterParenUnit.unit, parenSize);
					const details = extractIngredientDetails(afterParenUnit.rest, afterParen, extraNotes);
					return {
						ingredient: {
							name: details.name,
							quantity,
							unit: sizedUnit,
							...(details.note ? { note: details.note } : {})
						},
						...(!positiveValid
							? {
									inferredNote: `Defaulted "${details.name}" quantity to ${quantity} ${sizedUnit}.`
								}
							: {})
					};
				}

				if (parenSize) {
					const targetRest = afterParenUnit
						? afterParenUnit.rest
						: stripContainerWordAfterMeasuredUnit(parenSize.unit, afterParen);
					const details = extractIngredientDetails(
						targetRest,
						afterParen || 'Ingredient',
						extraNotes
					);
					return {
						ingredient: {
							name: details.name,
							quantity: clampPositiveQuantity(quantity * parenSize.value),
							unit: parenSize.unit.slice(0, 40),
							...(details.note ? { note: details.note } : {})
						}
					};
				}

				if (afterParenUnit) {
					const details = extractIngredientDetails(afterParenUnit.rest, afterParen, extraNotes);
					return {
						ingredient: {
							name: details.name,
							quantity,
							unit: afterParenUnit.unit.slice(0, 40),
							...(details.note ? { note: details.note } : {})
						},
						...(!positiveValid
							? {
									inferredNote: `Defaulted "${details.name}" quantity to ${quantity} ${afterParenUnit.unit}.`
								}
							: {})
					};
				}
				if (afterParen) {
					leadingNotes.push(...extraNotes);
					remainder = afterParen;
				}
			}
		}

		// 3. Handle adjacent count + explicit mass/volume before container or ingredient:
		// e.g. "1 15-oz can black beans" -> 1 can (15 oz); "1 14-ounce package firm tofu" -> 1 package (14 oz); "2 4-oz sticks butter" -> 8 oz
		const adjacentSize = parseLeadingNumber(remainder);
		if (adjacentSize && adjacentSize.value > 0 && adjacentSize.rest) {
			const adjacentUnit = matchLeadingUnit(adjacentSize.rest, true, true);
			if (adjacentUnit && isMassOrVolumeUnit(adjacentUnit.unit)) {
				const containerUnit = adjacentUnit.rest
					? matchLeadingUnit(adjacentUnit.rest, false)
					: undefined;
				if (containerUnit && PACKAGE_CONTAINER_UNITS.has(containerUnit.unit)) {
					const sizedUnit = formatSizedContainerUnit(containerUnit.unit, {
						value: adjacentSize.value,
						unit: adjacentUnit.unit
					});
					const details = extractIngredientDetails(
						containerUnit.rest,
						adjacentUnit.rest,
						leadingNotes
					);
					return {
						ingredient: {
							name: details.name,
							quantity,
							unit: sizedUnit,
							...(details.note ? { note: details.note } : {})
						},
						...(!positiveValid
							? {
									inferredNote: `Defaulted "${details.name}" quantity to ${quantity} ${sizedUnit}.`
								}
							: {})
					};
				}
				const cleanedRest = stripContainerWordAfterMeasuredUnit(
					adjacentUnit.unit,
					adjacentUnit.rest
				);
				const details = extractIngredientDetails(
					cleanedRest,
					cleanedRest ? adjacentUnit.rest : adjacentUnit.rest || 'Ingredient',
					leadingNotes
				);
				return {
					ingredient: {
						name: details.name,
						quantity: clampPositiveQuantity(quantity * adjacentSize.value),
						unit: adjacentUnit.unit.slice(0, 40),
						...(details.note ? { note: details.note } : {})
					}
				};
			}
		}

		// 4. Standard / hyphenated / slash / post-container-sized / standalone-weighted-container units:
		// e.g. "2-pound beef chuck", "1 can (15 oz) chickpeas", "28-ounce can crushed tomatoes", "225g/8oz butter", "1 cup / 120g flour"
		const unitMatch = matchLeadingUnit(remainder, true, true);
		if (unitMatch) {
			if (PACKAGE_CONTAINER_UNITS.has(unitMatch.unit) && unitMatch.rest.startsWith('(')) {
				const closeIdx = unitMatch.rest.indexOf(')');
				if (closeIdx > 1 && closeIdx <= 80 && !unitMatch.rest.slice(1, closeIdx).includes('(')) {
					const postRest = unitMatch.rest.slice(closeIdx + 1).trim();
					if (postRest) {
						const { size: postSize, extraNotes } = splitParenSizeAndNotes(
							unitMatch.rest.slice(1, closeIdx)
						);
						if (postSize) {
							const sizedUnit = formatSizedContainerUnit(unitMatch.unit, postSize);
							const details = extractIngredientDetails(postRest, unitMatch.rest, [
								...leadingNotes,
								...extraNotes
							]);
							return {
								ingredient: {
									name: details.name,
									quantity,
									unit: sizedUnit,
									...(details.note ? { note: details.note } : {})
								},
								...(!positiveValid
									? {
											inferredNote: `Defaulted "${details.name}" quantity to ${quantity} ${sizedUnit}.`
										}
									: {})
							};
						}
					}
				}
			}
			const cleanedRest = stripContainerWordAfterMeasuredUnit(unitMatch.unit, unitMatch.rest);
			const details = extractIngredientDetails(
				cleanedRest,
				cleanedRest ? remainder : unitMatch.rest || 'Ingredient',
				leadingNotes
			);
			return {
				ingredient: {
					name: details.name,
					quantity,
					unit: unitMatch.unit.slice(0, 40),
					...(details.note ? { note: details.note } : {})
				},
				...(!positiveValid
					? {
							inferredNote: `Defaulted "${details.name}" quantity to ${quantity} ${unitMatch.unit}.`
						}
					: {})
			};
		}

		const details = extractIngredientDetails(remainder, decoded, leadingNotes);
		const defaultUnit = toTaste ? 'pinch' : 'each';
		return {
			ingredient: {
				name: details.name,
				quantity,
				unit: defaultUnit,
				...(details.note ? { note: details.note } : {})
			},
			inferredNote: !positiveValid
				? `Defaulted "${details.name}" to ${quantity} ${defaultUnit}.`
				: `Defaulted "${details.name}" unit to "${defaultUnit}".`
		};
	}

	// Check leading unit word without number: e.g. "Pinch of nutmeg", "Sprig of rosemary"
	const unitOnlyMatch = matchLeadingUnit(normalized, false);
	if (unitOnlyMatch && SECTION_EXCLUDED_UNITS.has(unitOnlyMatch.unit)) {
		const details = extractIngredientDetails(unitOnlyMatch.rest, decoded);
		return {
			ingredient: {
				name: details.name,
				quantity: 1,
				unit: unitOnlyMatch.unit.slice(0, 40),
				...(details.note ? { note: details.note } : {})
			},
			inferredNote: `Defaulted "${details.name}" quantity to 1 ${unitOnlyMatch.unit}.`
		};
	}

	const details = extractIngredientDetails(normalized, decoded);
	const defaultUnit = toTaste ? 'pinch' : 'each';
	return {
		ingredient: {
			name: details.name,
			quantity: 1,
			unit: defaultUnit,
			...(details.note ? { note: details.note } : {})
		},
		inferredNote: `Defaulted "${details.name}" to 1 ${defaultUnit} (no quantity or unit listed).`
	};
}

function stripYieldDimensions(text: string): string {
	return text
		.replace(
			/\b\d+(?:\.\d+)?\s*(?:[x×]|by)\s*\d+(?:\.\d+)?(?:\s*-?\s*(?:inch(?:es)?|in\.?|cm|mm)\b|["″])?/gi,
			' '
		)
		.replace(
			/\b\d+(?:(?:\s+|-)\d+\s*\/\s*\d+|\.\d+|\s*\/\s*\d+)?(?:\s*-?\s*(?:inch(?:es)?|in\.?|cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?)\b|["″])/gi,
			' '
		)
		.replace(/\s+/g, ' ')
		.trim();
}

function parseYieldNumberToken(raw: string): number | undefined {
	const cleaned = raw.trim().toLowerCase();
	if (Object.hasOwn(NUMBER_WORDS, cleaned)) return NUMBER_WORDS[cleaned];
	if (cleaned === 'a' || cleaned === 'an') return 1;
	const mixed = /^(\d+)(?:\s+|-)(\d+)\s*\/\s*(\d+)$/.exec(cleaned);
	if (mixed) {
		const den = Number(mixed[3]);
		return den > 0 ? Number(mixed[1]) + Number(mixed[2]) / den : undefined;
	}
	const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(cleaned);
	if (frac) {
		const den = Number(frac[2]);
		return den > 0 ? Number(frac[1]) / den : undefined;
	}
	const num = Number(cleaned.replace(',', '.'));
	return Number.isFinite(num) ? num : undefined;
}

function clampValidServings(raw: number): number | undefined {
	const rounded = Math.round(raw);
	if (!Number.isFinite(rounded) || rounded < 1) return undefined;
	return Math.min(10_000, rounded);
}

function isBatchOrMeasurementYieldLabel(label: string): boolean {
	const normalized = label
		.toLowerCase()
		.replace(/[.]+/g, '')
		.replace(/[-_]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!normalized) return false;
	if (YIELD_DIMENSION_OR_MEASUREMENT_RE.test(normalized)) return true;
	const words = normalized.split(/\s+/);
	if (words.some((word) => YIELD_DIMENSION_OR_MEASUREMENT_RE.test(word))) return true;
	if (words.length >= 2 && YIELD_DIMENSION_OR_MEASUREMENT_RE.test(`${words[0]} ${words[1]}`)) {
		return true;
	}
	return words.some((word) => YIELD_BATCH_OR_CONTAINER_WORDS.has(word));
}

const YIELD_NUM_TOKEN =
	'(?:\\d+(?:\\s+|-)\\d+\\s*\\/\\s*\\d+|\\d+\\s*\\/\\s*\\d+|\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const YIELD_RANGE_TAIL = `(?:\\s*(?:[-–—]|to|or)\\s*${YIELD_NUM_TOKEN})?`;
const YIELD_SERVING_ADJ =
	'(?:(?:generous|small|large|medium|hearty|main|side|adult|individual|full|light|main-course|side-dish)\\s+)?';

const suffixServingRe = new RegExp(
	`\\b(${YIELD_NUM_TOKEN})${YIELD_RANGE_TAIL}\\s+${YIELD_SERVING_ADJ}(?:servings?|portions?|people|persons|guests)\\b`,
	'i'
);
const prefixServingRe = new RegExp(
	`\\b(?:serves?|servings?)\\s*(?:[:=-]\\s*)?(?:about\\s+|approx\\.?\\s+|approximately\\s+)?(${YIELD_NUM_TOKEN})${YIELD_RANGE_TAIL}\\b`,
	'i'
);
const clauseRe = new RegExp(
	`^(?:makes?|yields?|produces?|for)?\\s*(?:[:=-]\\s*)?(?:about\\s+|approx\\.?\\s+|approximately\\s+)?(${YIELD_NUM_TOKEN}|a|an)${YIELD_RANGE_TAIL}(?:\\s+(dozen))?(?:\\s+([a-zA-Z][a-zA-Z\\s'-]{0,40}))?$`,
	'i'
);

function parseDecodedRecipeServings(decodedYield: string): { servings: number; inferred: boolean } {
	const cleaned = normalizeFractions(decodedYield).replace(/\s+/g, ' ').trim();
	if (!cleaned) return { servings: DEFAULT_SERVINGS, inferred: true };

	// Tier 1: Explicit serving phrases anywhere in multi-part or punctuated yields
	// e.g. "6 to 8 servings", "1 pan (Serves: 8)", "Servings: 4-6"
	const suffixMatch = suffixServingRe.exec(cleaned);
	const prefixMatch = prefixServingRe.exec(cleaned);
	const explicitMatch =
		suffixMatch && prefixMatch
			? suffixMatch.index <= prefixMatch.index
				? suffixMatch
				: prefixMatch
			: (suffixMatch ?? prefixMatch);
	if (explicitMatch) {
		const value = parseYieldNumberToken(explicitMatch[1]);
		const clamped = value !== undefined ? clampValidServings(value) : undefined;
		if (clamped !== undefined) return { servings: clamped, inferred: false };
	}

	const withoutParenDimensions = cleaned.replace(
		/\(\s*\d+(?:\.\d+)?(?:\s*(?:[x×]|by)\s*\d+(?:\.\d+)?)?(?:\s*-?\s*(?:inch(?:es)?|in\.?|cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?)\b|["″])\s*\)/gi,
		' '
	);

	// Split multi-part or punctuated yields into clauses: e.g. ["1 loaf", "10 slices"] -> "1 loaf, 10 slices"
	const rawClauses = withoutParenDimensions
		.split(
			/[,;|()\n]+|(?<!\d)\/(?!\d)|(?<=[a-z])\s+(?:or|and)\s+(?=(?:about\s+|approx\.?\s+|approximately\s+)?(?:\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b)/i
		)
		.map((clause) => clause.trim())
		.filter(Boolean);

	let bareNumericCandidate: number | undefined;
	let sawRejectedUnitClause = false;

	for (const rawClause of rawClauses) {
		const hadDimension = rawClause !== stripYieldDimensions(rawClause);
		const stripped = stripYieldDimensions(rawClause)
			.replace(/^(?:makes?|yields?|produces?|for)\s*(?:[:=-]\s*)?/i, '')
			.trim();
		if (!stripped) {
			if (hadDimension) sawRejectedUnitClause = true;
			continue;
		}

		// Handle "half a dozen" / "half dozen"
		const halfDozenMatch =
			/^(?:about\s+)?half\s+(?:a\s+)?dozen(?:\s+([a-zA-Z][a-zA-Z\s'-]{0,40}))?$/i.exec(stripped);
		if (halfDozenMatch) {
			const unitLabel = (halfDozenMatch[1] ?? '').trim();
			if (!unitLabel || !isBatchOrMeasurementYieldLabel(unitLabel)) {
				return { servings: 6, inferred: false };
			}
			sawRejectedUnitClause = true;
			continue;
		}

		const match = clauseRe.exec(stripped);
		if (!match) {
			if (hadDimension || isBatchOrMeasurementYieldLabel(stripped)) {
				sawRejectedUnitClause = true;
			}
			continue;
		}

		const rawCountToken = match[1];
		const baseCount = parseYieldNumberToken(rawCountToken);
		if (baseCount === undefined) continue;
		const isDozen = Boolean(match[2]);
		const count = isDozen ? baseCount * 12 : baseCount;
		const unitLabel = (match[3] ?? '').trim();

		// Indefinite article ("a loaf", "an 8-inch pan") without dozen is only valid as a batch/container guard
		if (!isDozen && /^(?:a|an)$/i.test(rawCountToken) && !unitLabel) {
			sawRejectedUnitClause = true;
			continue;
		}

		if (unitLabel) {
			if (isBatchOrMeasurementYieldLabel(unitLabel)) {
				sawRejectedUnitClause = true;
				continue;
			}
			// Tier 2: Discrete portion count (e.g. "10 slices", "Makes 12 cookies", "2 dozen muffins")
			if (!/^(?:a|an)$/i.test(rawCountToken)) {
				const clamped = clampValidServings(count);
				if (clamped !== undefined) return { servings: clamped, inferred: false };
			}
			continue;
		}

		if (isDozen) {
			const clamped = clampValidServings(count);
			if (clamped !== undefined) return { servings: clamped, inferred: false };
			continue;
		}

		if (hadDimension) {
			sawRejectedUnitClause = true;
			continue;
		}

		if (!/^(?:a|an)$/i.test(rawCountToken) && bareNumericCandidate === undefined) {
			bareNumericCandidate = clampValidServings(count);
		}
	}

	// Tier 3: Bare numeric yield (e.g. "6" or "6-8") when not paired solely with rejected dimension/batch clauses
	if (bareNumericCandidate !== undefined && !sawRejectedUnitClause) {
		return { servings: bareNumericCandidate, inferred: false };
	}

	return { servings: DEFAULT_SERVINGS, inferred: true };
}

export function parseRecipeServings(rawYield: string): { servings: number; inferred: boolean } {
	return parseDecodedRecipeServings(decodeRecipeText(rawYield));
}

function containsDigit(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const ch = value[i];
		if (ch >= '0' && ch <= '9') return true;
	}
	return false;
}

function isLeadingUnitIngredientHeading(heading: string): boolean {
	if (/^(?:a|an) /i.test(heading)) {
		const afterArticle = heading.slice(heading.indexOf(' ') + 1);
		if (matchLeadingUnit(afterArticle, false)) return true;
	}
	const unitOnlyMatch = matchLeadingUnit(heading, false);
	return Boolean(unitOnlyMatch && SECTION_EXCLUDED_UNITS.has(unitOnlyMatch.unit));
}

function extractRuleWrappedHeading(value: string): string | undefined {
	if (
		value.length > 80 ||
		!(
			value.startsWith('--') ||
			value.startsWith('––') ||
			value.startsWith('——') ||
			value.startsWith('==')
		) ||
		!(value.endsWith('--') || value.endsWith('––') || value.endsWith('——') || value.endsWith('=='))
	) {
		return undefined;
	}
	let start = 0;
	let end = value.length;
	while (start < end && '-–—='.includes(value[start])) start += 1;
	while (end > start && '-–—='.includes(value[end - 1])) end -= 1;
	const inner = value.slice(start, end).trim();
	if (
		inner.length >= 2 &&
		inner.length <= 50 &&
		!containsDigit(inner) &&
		/\p{L}/u.test(inner) &&
		/^[\p{L} '’&-]+$/u.test(inner)
	) {
		return inner;
	}
	return undefined;
}

function classifyDecodedIngredientSourceLine(
	decoded: string
):
	| { kind: 'skip' }
	| { kind: 'section'; section: string; fallbackLine: string }
	| { kind: 'ingredient'; line: string } {
	if (!decoded || isDividerOnly(decoded)) return { kind: 'skip' };

	if (decoded.startsWith('#')) {
		let hashCount = 0;
		while (hashCount < decoded.length && decoded[hashCount] === '#') hashCount += 1;
		if (hashCount >= 1 && hashCount <= 6 && decoded[hashCount] === ' ') {
			const mdCandidate = trimEdgePunctuation(unwrapHeadingText(decoded.slice(hashCount).trim()));
			if (isIngredientsSectionHeading(mdCandidate)) return { kind: 'skip' };
			if (
				mdCandidate &&
				mdCandidate.length <= MAX_SECTION_CHARS &&
				!parseLeadingNumber(normalizeFractions(mdCandidate))
			) {
				return { kind: 'section', section: mdCandidate, fallbackLine: mdCandidate };
			}
		}
	}

	const ruleWrapped = extractRuleWrappedHeading(decoded);
	if (ruleWrapped) {
		if (isIngredientsSectionHeading(ruleWrapped)) return { kind: 'skip' };
		return { kind: 'section', section: ruleWrapped, fallbackLine: ruleWrapped };
	}

	const stripped = stripLeadingBullets(decoded);
	if (!stripped || isDividerOnly(stripped)) return { kind: 'skip' };

	const strippedLast = stripped[stripped.length - 1];
	const strippedNoPunct =
		strippedLast === '.' || strippedLast === ',' || strippedLast === ';' || strippedLast === ':'
			? stripped.slice(0, -1).trim()
			: stripped;
	if (
		isBracketOnlySegment(decoded) ||
		isBracketOnlySegment(stripped) ||
		isBracketOnlySegment(strippedNoPunct)
	) {
		return { kind: 'skip' };
	}

	const unwrapped = unwrapHeadingText(stripped);
	if (isIngredientsSectionHeading(unwrapped)) return { kind: 'skip' };

	if (unwrapped.endsWith(':') && unwrapped.length <= MAX_SECTION_CHARS + 1) {
		const candidate = trimEdgePunctuation(unwrapped.slice(0, -1));
		const normalizedHeading = collapseWhitespace(normalizeFractions(unwrapped.slice(0, -1)));
		if (
			candidate.length >= 1 &&
			candidate.length <= MAX_SECTION_CHARS &&
			!candidate.includes(':') &&
			!candidate.includes(',') &&
			/\p{L}/u.test(candidate) &&
			!containsDigit(normalizedHeading) &&
			!parseLeadingNumber(normalizedHeading) &&
			!/\bto taste\b/i.test(normalizedHeading) &&
			!isLeadingUnitIngredientHeading(normalizedHeading)
		) {
			return { kind: 'section', section: candidate, fallbackLine: stripped };
		}
	}

	if (
		/^(?:for (?:(?:the|a|an) )?[a-z][a-z '’&-]{1,50}|to (?:serve|garnish|assemble|finish|coat|dust|top|decorate))$/i.test(
			unwrapped
		)
	) {
		return {
			kind: 'section',
			section: unwrapped.slice(0, MAX_SECTION_CHARS),
			fallbackLine: stripped
		};
	}

	return { kind: 'ingredient', line: stripped };
}

export function classifyIngredientSourceLine(
	rawLine: string
):
	| { kind: 'skip' }
	| { kind: 'section'; section: string; fallbackLine: string }
	| { kind: 'ingredient'; line: string } {
	return classifyDecodedIngredientSourceLine(collapseWhitespace(decodeRecipeText(rawLine)));
}

export function isSectionHeaderLine(line: string): boolean {
	return classifyIngredientSourceLine(line).kind !== 'ingredient';
}

function classifyDecodedStepSourceLine(
	decoded: string
): { kind: 'skip' } | { kind: 'section'; section: string } | { kind: 'step'; line: string } {
	if (!decoded || isDividerOnly(decoded) || isStepsSectionHeading(decoded)) {
		return { kind: 'skip' };
	}
	const stripped = stripLeadingBullets(decoded);
	if (!stripped || isDividerOnly(stripped) || isStepsSectionHeading(stripped)) {
		return { kind: 'skip' };
	}
	const classified = classifyDecodedIngredientSourceLine(decoded);
	if (classified.kind === 'skip') return { kind: 'skip' };
	if (classified.kind === 'section') {
		if (isStepsSectionHeading(classified.section)) return { kind: 'skip' };
		return { kind: 'section', section: classified.section };
	}
	return { kind: 'step', line: decoded };
}

export function classifyStepSourceLine(
	rawLine: string
): { kind: 'skip' } | { kind: 'section'; section: string } | { kind: 'step'; line: string } {
	return classifyDecodedStepSourceLine(collapseWhitespace(decodeRecipeText(rawLine)));
}

function stripLeadingStepMarker(collapsed: string): string {
	const bullets = '•*▪◦-–—';
	if (collapsed.length > 1 && bullets.includes(collapsed[0])) {
		let idx = 0;
		while (idx < collapsed.length && bullets.includes(collapsed[idx])) idx += 1;
		if (idx < collapsed.length && collapsed[idx] === ' ') {
			return collapsed.slice(idx + 1).trim();
		}
	}
	return collapsed.replace(/^(?:step ?\d+ ?[:.)\-–—]?|\(\d+\)|\d+ ?[:.)]) /i, '').trim();
}

function normalizeDecodedStepText(decoded: string): string {
	return stripLeadingStepMarker(decoded).slice(0, 10_000);
}

function normalizeDecodedSectionText(decoded: string): string {
	return trimEdgePunctuation(decoded).slice(0, MAX_SECTION_CHARS);
}

export function parseStepSourceLines(
	rawLines: readonly string[],
	maxSteps: number = Number.MAX_SAFE_INTEGER
): { steps: string[]; stepSections: string[] } {
	const steps: string[] = [];
	const stepSections: string[] = [];
	let currentSection = '';
	for (let i = 0; i < rawLines.length && steps.length < maxSteps; i += 1) {
		const decoded = collapseWhitespace(decodeRecipeText(rawLines[i]));
		const classified = classifyDecodedStepSourceLine(decoded);
		if (classified.kind === 'skip') continue;
		if (classified.kind === 'section') {
			currentSection = normalizeDecodedSectionText(classified.section);
			continue;
		}
		const cleanedStep = normalizeDecodedStepText(classified.line);
		if (!cleanedStep) continue;
		steps.push(cleanedStep);
		stepSections.push(currentSection);
	}
	return { steps, stepSections };
}

export function normalizeStepsAndSections(
	rawSteps: string[],
	rawSections?: string[],
	maxSteps: number = 40
): { steps: string[]; stepSections?: string[] } {
	const shouldExpandSingle = rawSteps.length === 1 && /\r?\n/.test(rawSteps[0]);
	const expandedSteps = shouldExpandSingle ? rawSteps[0].split(/\r?\n+/) : rawSteps;
	const singleSection =
		shouldExpandSingle && rawSections?.[0]
			? normalizeDecodedSectionText(collapseWhitespace(decodeRecipeText(rawSections[0])))
			: '';

	const steps: string[] = [];
	const stepSections: string[] = [];
	for (let i = 0; i < expandedSteps.length && steps.length < maxSteps; i += 1) {
		const cleanedStep = normalizeDecodedStepText(
			collapseWhitespace(decodeRecipeText(expandedSteps[i]))
		);
		if (!cleanedStep) continue;
		steps.push(cleanedStep);
		const sectionCandidate = shouldExpandSingle
			? singleSection
			: rawSections && typeof rawSections[i] === 'string'
				? normalizeDecodedSectionText(collapseWhitespace(decodeRecipeText(rawSections[i])))
				: '';
		stepSections.push(sectionCandidate);
	}

	return {
		steps,
		...(stepSections.some(Boolean) ? { stepSections } : {})
	};
}

export function normalizeSteps(rawSteps: string[], maxSteps: number = 40): string[] {
	return normalizeStepsAndSections(rawSteps, undefined, maxSteps).steps;
}

function inferDifficulty(timeMinutes: number, stepCount: number, ingredientCount: number): string {
	if (timeMinutes <= 30 && stepCount <= 6 && ingredientCount <= 10) return 'Easy';
	if (timeMinutes > 75 || stepCount > 12 || ingredientCount > 18) return 'Hard';
	return 'Medium';
}

function safeHttpsImage(value: string): string {
	if (!value || value.length > 4_000) return '';
	try {
		const url = new URL(value);
		return url.protocol === 'https:' &&
			!url.username &&
			!url.password &&
			isPublicHttpsHost(url.hostname)
			? url.toString()
			: '';
	} catch {
		return '';
	}
}

const NUTRITION_KEYS: Array<keyof Recipe['nutrition']> = [
	'calories',
	'fat',
	'saturatedFat',
	'sodium',
	'carbs',
	'fiber',
	'sugar',
	'protein'
];

export function buildStructuredRecipeDraft(
	source: ScrapedRecipeMetadata,
	sourceUrl: string,
	options?: {
		provenance?: Recipe['provenance'];
		sourceLabel?: 'on the page' | 'in the pasted text';
		extraAssumptions?: string[];
	}
): { recipe: Recipe; assumptions: string[] } {
	const sourceLabel = options?.sourceLabel ?? 'on the page';
	const provenance = options?.provenance ?? 'web-import';
	const title =
		decodeRecipeText(source.title).replace(/\s+/g, ' ').trim().slice(0, 200).trim() ||
		'Imported recipe';
	const description = decodeRecipeText(source.description)
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 10_000);
	const { steps, stepSections } = normalizeStepsAndSections(source.steps, source.stepSections);

	const parsedIngredients: ParsedIngredientLine[] = [];
	const fallbackHeaderLines: string[] = [];
	let currentSection = '';
	for (const rawLine of source.ingredients) {
		if (parsedIngredients.length >= 60) break;
		const classified = classifyIngredientSourceLine(rawLine);
		if (classified.kind === 'skip') continue;
		if (classified.kind === 'section') {
			currentSection = classified.section;
			if (fallbackHeaderLines.length < 60) {
				fallbackHeaderLines.push(classified.fallbackLine);
			}
			continue;
		}
		const parsed = parseRecipeIngredientLine(classified.line);
		parsedIngredients.push({
			...parsed,
			ingredient: {
				...parsed.ingredient,
				...(currentSection ? { section: currentSection } : {})
			}
		});
	}
	if (parsedIngredients.length === 0 && fallbackHeaderLines.length > 0) {
		for (const line of fallbackHeaderLines) {
			parsedIngredients.push(parseRecipeIngredientLine(line));
		}
	}

	const ingredients = parsedIngredients.map((entry) => entry.ingredient);
	const ingredientNotes = parsedIngredients
		.map((entry) => entry.inferredNote)
		.filter((note): note is string => Boolean(note));

	const notes: string[] = [...(options?.extraAssumptions ?? [])];

	const { prepTime, cookTime } = clampSubTimesWithinMax(source.prepTime, source.cookTime);
	const combinedSubTimes =
		prepTime !== undefined || cookTime !== undefined ? (prepTime ?? 0) + (cookTime ?? 0) : 0;
	const rawTime = Number.isFinite(source.time) ? Math.round(source.time) : 0;
	const effectiveRawTime = Math.max(rawTime, combinedSubTimes);
	const time = effectiveRawTime > 0 ? Math.min(100_000, effectiveRawTime) : DEFAULT_TIME_MINUTES;
	if (effectiveRawTime <= 0) {
		notes.push(
			`Cooking time was not listed ${sourceLabel}; defaulted to ${DEFAULT_TIME_MINUTES} minutes.`
		);
	}

	const cleanedYield = decodeRecipeText(source.yield).replace(/\s+/g, ' ').trim();
	const { servings, inferred: inferredServings } = parseDecodedRecipeServings(cleanedYield);
	if (inferredServings) {
		notes.push(
			cleanedYield
				? `Servings were not listed for yield "${cleanedYield.slice(0, 80)}"; defaulted to ${DEFAULT_SERVINGS} servings.`
				: `Servings were not listed ${sourceLabel}; defaulted to ${DEFAULT_SERVINGS} servings.`
		);
	}

	const nutrition: Recipe['nutrition'] = {
		calories: 0,
		fat: 0,
		saturatedFat: 0,
		sodium: 0,
		carbs: 0,
		fiber: 0,
		sugar: 0,
		protein: 0
	};
	let providedNutritionCount = 0;
	let hasSourceNutrition = false;
	if (source.nutrition) {
		for (const key of NUTRITION_KEYS) {
			const val = source.nutrition[key];
			if (typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1_000_000) {
				hasSourceNutrition = true;
				if (!inferredServings) {
					nutrition[key] = val;
					providedNutritionCount += 1;
				}
			}
		}
	}
	if (providedNutritionCount === 0) {
		const trimmedYield = decodeRecipeText(source.yield).replace(/\s+/g, ' ').trim();
		const nutritionSourceKind = sourceLabel === 'in the pasted text' ? 'pasted' : 'page';
		const ambiguousYieldNote =
			inferredServings && hasSourceNutrition
				? trimmedYield
					? `Skipped ${nutritionSourceKind} nutrition because yield "${trimmedYield}" does not state a serving count; defaulted to 0 for review.`
					: `Skipped ${nutritionSourceKind} nutrition because servings were not listed ${sourceLabel}; defaulted to 0 for review.`
				: undefined;
		notes.push(
			source.nutritionNote ??
				ambiguousYieldNote ??
				`Per-serving nutrition was not listed ${sourceLabel}; values defaulted to 0 for review.`
		);
	} else if (providedNutritionCount < NUTRITION_KEYS.length) {
		notes.push(`Some nutrition fields were not listed ${sourceLabel} and defaulted to 0.`);
	}

	const cuisine =
		decodeRecipeText(source.cuisine ?? '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 100) || 'International';
	const tags = [
		...new Set(
			(source.tags ?? [])
				.map((tag) => decodeRecipeText(tag).replace(/\s+/g, ' ').trim().slice(0, 100))
				.filter(Boolean)
		)
	].slice(0, 30);
	const handsOnMinutes = recipeHandsOnTime({
		time,
		prepTime,
		cookTime,
		title,
		description,
		tags,
		steps
	});
	const difficulty =
		decodeRecipeText(source.difficulty ?? '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 80) || inferDifficulty(handsOnMinutes, steps.length, ingredients.length);
	const sourceName = decodeRecipeText(source.sourceName ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 200)
		.trim();

	const uniqueIngredientNotes = [...new Set(ingredientNotes)];
	const availableIngredientSlots = Math.max(0, MAX_ASSUMPTIONS - notes.length);
	if (uniqueIngredientNotes.length <= availableIngredientSlots) {
		notes.push(...uniqueIngredientNotes);
	} else if (availableIngredientSlots > 0) {
		notes.push(...uniqueIngredientNotes.slice(0, availableIngredientSlots - 1));
		const remainingCount = uniqueIngredientNotes.length - (availableIngredientSlots - 1);
		notes.push(
			`Defaulted quantities or units for ${remainingCount} additional ingredient${remainingCount === 1 ? '' : 's'}.`
		);
	}

	const assumptions = notes
		.map((note) => note.trim().slice(0, MAX_NOTE_LENGTH))
		.filter(Boolean)
		.slice(0, MAX_ASSUMPTIONS);

	const allZeroNutrition = NUTRITION_KEYS.every((key) => nutrition[key] === 0);
	const nutritionStale =
		inferredServings || providedNutritionCount < NUTRITION_KEYS.length || allZeroNutrition;

	return {
		recipe: {
			id: crypto.randomUUID(),
			title,
			description,
			image: safeHttpsImage(source.image),
			time,
			...(prepTime !== undefined ? { prepTime } : {}),
			...(cookTime !== undefined ? { cookTime } : {}),
			servings,
			difficulty,
			cuisine,
			tags,
			ingredients,
			steps,
			...(stepSections ? { stepSections } : {}),
			nutrition,
			...(nutritionStale ? { nutritionStale: true } : {}),
			...(sourceUrl ? { source: sourceUrl } : {}),
			...(sourceName ? { sourceName } : {}),
			saved: false,
			provenance
		},
		assumptions
	};
}

function unwrapHeadingText(line: string): string {
	let text = line.trim();
	while (text.startsWith('#')) text = text.slice(1);
	text = text.trim();
	while (
		(text.startsWith('*') && text.endsWith('*') && text.length > 2) ||
		(text.startsWith('_') && text.endsWith('_') && text.length > 2)
	) {
		text = text.slice(1, -1).trim();
	}
	return text;
}

function isIngredientsSectionHeading(line: string): boolean {
	const heading = unwrapHeadingText(line).replace(/:$/, '').trim().toLowerCase();
	return heading === 'ingredient' || heading === 'ingredients' || heading === 'recipe ingredients';
}

export function isStepsSectionHeading(line: string): boolean {
	const heading = unwrapHeadingText(line).replace(/:$/, '').trim().toLowerCase();
	return (
		heading === 'direction' ||
		heading === 'directions' ||
		heading === 'instruction' ||
		heading === 'instructions' ||
		heading === 'step' ||
		heading === 'steps' ||
		heading === 'method' ||
		heading === 'preparation' ||
		heading === 'cooking directions' ||
		heading === 'cooking instructions' ||
		heading === 'how to make' ||
		heading === 'how to make it'
	);
}

const NOTES_SECTION_HEADINGS = new Set([
	'note',
	'notes',
	'tip',
	'tips',
	"cook's note",
	"cook's notes",
	'cooks note',
	'cooks notes',
	"chef's note",
	"chef's notes",
	'chefs note',
	'chefs notes',
	'recipe note',
	'recipe notes'
]);

const NUTRITION_SECTION_HEADINGS = new Set([
	'nutrition',
	'nutrition facts',
	'nutrition info',
	'nutrition information',
	'nutritional facts',
	'nutritional info',
	'nutritional information',
	'nutrition per serving',
	'macros',
	'macronutrients'
]);

function normalizeHeadingKey(value: string): string {
	return value.replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

function matchNotesSectionLine(
	line: string
): { matched: true; inlineText: string } | { matched: false } {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped || unwrapped.length > 500) return { matched: false };
	const normalized = normalizeHeadingKey(unwrapped.replace(/:$/, ''));
	if (NOTES_SECTION_HEADINGS.has(normalized)) {
		return { matched: true, inlineText: '' };
	}
	const colonIdx = unwrapped.indexOf(':');
	if (colonIdx > 0 && colonIdx <= 40) {
		const prefix = normalizeHeadingKey(unwrapped.slice(0, colonIdx));
		if (NOTES_SECTION_HEADINGS.has(prefix)) {
			return { matched: true, inlineText: unwrapped.slice(colonIdx + 1).trim() };
		}
	}
	return { matched: false };
}

function splitParentheticalQualifier(raw: string): { base: string; qualifier: string } {
	const trimmed = raw.trim();
	if (!trimmed.endsWith(')')) return { base: trimmed, qualifier: '' };
	const openIdx = trimmed.lastIndexOf('(');
	if (openIdx <= 0) return { base: trimmed, qualifier: '' };
	return {
		base: trimmed.slice(0, openIdx).trim(),
		qualifier: trimmed.slice(openIdx + 1, -1).trim()
	};
}

function isPureNutritionBasisPhrase(value: string): boolean {
	const cleaned = normalizeHeadingKey(value.replace(/^[()[\]\-–—]+|[()[\]\-–—]+$/g, ''));
	if (!cleaned || cleaned.length > 60) return false;
	return (
		/^(?:amount\s+)?per\s+\S/.test(cleaned) ||
		/^values?\s+per\s+\S/.test(cleaned) ||
		/^(?:100\s*(?:g|grams?|ml|milliliters?)|whole\s+recipe|entire\s+recipe|full\s+recipe|per\s+serving)$/.test(
			cleaned
		)
	);
}

function matchNutritionSectionLine(
	line: string
): { matched: true; basisQualifier: string; inlineText: string } | { matched: false } {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped || unwrapped.length > 500) return { matched: false };

	const withoutTrailingColon = unwrapped.endsWith(':') ? unwrapped.slice(0, -1).trim() : unwrapped;
	const wholeSplit = splitParentheticalQualifier(withoutTrailingColon);
	const wholeBase = normalizeHeadingKey(wholeSplit.base);
	if (NUTRITION_SECTION_HEADINGS.has(wholeBase)) {
		const impliedBasis = wholeBase === 'nutrition per serving' ? 'per serving' : '';
		return {
			matched: true,
			basisQualifier: wholeSplit.qualifier || impliedBasis,
			inlineText: ''
		};
	}
	if (
		(wholeBase.startsWith('nutrition ') || wholeBase.startsWith('nutritional ')) &&
		isPureNutritionBasisPhrase(
			wholeBase.replace(/^nutrition(?:al)?(?:\s+facts|\s+info(?:rmation)?)?\s+/, '')
		)
	) {
		const restBasis = wholeBase.replace(
			/^nutrition(?:al)?(?:\s+facts|\s+info(?:rmation)?)?\s+/,
			''
		);
		return {
			matched: true,
			basisQualifier: [restBasis, wholeSplit.qualifier].filter(Boolean).join(' '),
			inlineText: ''
		};
	}

	const colonIdx = unwrapped.indexOf(':');
	if (colonIdx > 0 && colonIdx <= 60) {
		const rawPrefix = unwrapped.slice(0, colonIdx).trim();
		const prefixSplit = splitParentheticalQualifier(rawPrefix);
		const prefixBase = normalizeHeadingKey(prefixSplit.base);
		const prefixRestBasis =
			prefixBase.startsWith('nutrition ') || prefixBase.startsWith('nutritional ')
				? prefixBase.replace(/^nutrition(?:al)?(?:\s+facts|\s+info(?:rmation)?)?\s+/, '')
				: '';
		if (
			NUTRITION_SECTION_HEADINGS.has(prefixBase) ||
			(prefixRestBasis && isPureNutritionBasisPhrase(prefixRestBasis))
		) {
			const rhs = unwrapped.slice(colonIdx + 1).trim();
			const impliedBasis = prefixBase === 'nutrition per serving' ? 'per serving' : prefixRestBasis;
			if (isPureNutritionBasisPhrase(rhs)) {
				return {
					matched: true,
					basisQualifier: [prefixSplit.qualifier || impliedBasis, rhs].filter(Boolean).join(' '),
					inlineText: ''
				};
			}
			return {
				matched: true,
				basisQualifier: prefixSplit.qualifier || impliedBasis,
				inlineText: rhs
			};
		}
	}

	return { matched: false };
}

function cleanPastedNoteLine(line: string): string {
	return line
		.replace(/^(?:[•*▪◦\-–—]+|\d+\s*[.)])\s*/, '')
		.replace(/\s+/g, ' ')
		.trim();
}

const PASTED_MACRO_LABELS: Array<{ label: string; key: keyof Recipe['nutrition'] }> = [
	{ label: 'total carbohydrates', key: 'carbs' },
	{ label: 'total carbohydrate', key: 'carbs' },
	{ label: 'saturated fat', key: 'saturatedFat' },
	{ label: 'dietary fiber', key: 'fiber' },
	{ label: 'dietary fibre', key: 'fiber' },
	{ label: 'total sugars', key: 'sugar' },
	{ label: 'total sugar', key: 'sugar' },
	{ label: 'carbohydrates', key: 'carbs' },
	{ label: 'carbohydrate', key: 'carbs' },
	{ label: 'total carbs', key: 'carbs' },
	{ label: 'total fat', key: 'fat' },
	{ label: 'sat. fat', key: 'saturatedFat' },
	{ label: 'sat fat', key: 'saturatedFat' },
	{ label: 'saturates', key: 'saturatedFat' },
	{ label: 'calories', key: 'calories' },
	{ label: 'calorie', key: 'calories' },
	{ label: 'proteins', key: 'protein' },
	{ label: 'protein', key: 'protein' },
	{ label: 'sodium', key: 'sodium' },
	{ label: 'sugars', key: 'sugar' },
	{ label: 'sugar', key: 'sugar' },
	{ label: 'energy', key: 'calories' },
	{ label: 'carbs', key: 'carbs' },
	{ label: 'fiber', key: 'fiber' },
	{ label: 'fibre', key: 'fiber' },
	{ label: 'carb', key: 'carbs' },
	{ label: 'kcal', key: 'calories' },
	{ label: 'cals', key: 'calories' },
	{ label: 'cal', key: 'calories' },
	{ label: 'fat', key: 'fat' }
];

const UNSUPPORTED_PASTED_CONTAINER_UNITS = new Set([
	'loaf',
	'loaves',
	'batch',
	'batches',
	'recipe',
	'recipes',
	'pan',
	'pans',
	'tray',
	'trays',
	'sheet',
	'sheets',
	'pot',
	'pots',
	'skillet',
	'skillets',
	'jar',
	'jars',
	'bottle',
	'bottles',
	'pitcher',
	'pitchers',
	'cake',
	'cakes',
	'pie',
	'pies',
	'tart',
	'tarts',
	'pizza',
	'pizzas',
	'casserole',
	'casseroles'
]);

function detectUnsupportedPastedNutritionBasis(text: string): { reason: string } | null {
	const trimmed = text.trim().slice(0, 240);
	if (!trimmed) return null;
	const lower = trimmed.toLowerCase();

	const servingSizeMatch = /^serving\s+size\s*[:\-–—]\s*(\S.*)$/i.exec(trimmed);
	if (servingSizeMatch) {
		const rawServingSize = servingSizeMatch[1].trim().slice(0, 80);
		if (!isSupportedPastedServingSize(rawServingSize)) {
			return {
				reason: `Skipped pasted nutrition for serving size "${rawServingSize}" because values were not per single serving; defaulted to 0 for review.`
			};
		}
		return null;
	}

	if (/(?:^|\b|\/)\s*100\s*(?:g|grams?)\b/i.test(lower)) {
		return {
			reason:
				'Skipped pasted nutrition because values were listed per 100g rather than per single serving; defaulted to 0 for review.'
		};
	}
	if (/(?:^|\b|\/)\s*100\s*(?:ml|milliliters?|millilitres?)\b/i.test(lower)) {
		return {
			reason:
				'Skipped pasted nutrition because values were listed per 100ml rather than per single serving; defaulted to 0 for review.'
		};
	}
	if (
		/\b(?:per|whole|entire|full|total)\s+(?:recipe|batch|loaf|pan|pot|pie|cake|skillet|jar|pitcher)\b/i.test(
			lower
		)
	) {
		return {
			reason:
				'Skipped pasted nutrition because values were not per single serving; defaulted to 0 for review.'
		};
	}
	return null;
}

function isSupportedPastedServingSize(rawServingSize: string): boolean {
	const cleaned = rawServingSize.trim();
	if (!cleaned) return true;
	const lower = cleaned.toLowerCase();
	if (
		/(?:^|\b|\/)\s*100\s*(?:g|grams?|ml|milliliters?|millilitres?)\b/i.test(lower) ||
		/\b(?:whole|entire|full)\s+(?:recipe|batch)\b/i.test(lower)
	) {
		return false;
	}
	const withoutLeadingPer = cleaned.replace(/^per\s+/i, '').trim();
	if (/^(?:serving|portion)(?:$|\s*[(,/;-])/i.test(withoutLeadingPer)) {
		return true;
	}
	const leading = parseLeadingNumber(normalizeFractions(withoutLeadingPer));
	if (!leading || leading.value !== 1) return false;
	const rest = leading.rest.trim();
	if (!rest || /^(?:serving|portion)(?:$|\s*[(,/;-])/i.test(rest)) {
		return true;
	}
	const withoutTrailingParen = rest
		.replace(/\s*\([^)]*\)\s*$/, '')
		.trim()
		.toLowerCase();
	if (!withoutTrailingParen) return true;
	if (
		/^(?:g|grams?|kg|mg|oz|ounces?|lb|lbs|pounds?|ml|l|liters?|litres?)$/i.test(
			withoutLeadingPer
		) ||
		/^(?:g|grams?|kg|mg|oz|ounces?|lb|lbs|pounds?|ml|l|liters?|litres?)$/i.test(
			withoutTrailingParen
		)
	) {
		return false;
	}
	const words = withoutTrailingParen.split(/\s+/);
	if (words.some((w) => UNSUPPORTED_PASTED_CONTAINER_UNITS.has(w))) {
		return false;
	}
	return true;
}

function normalizePastedMacroAmount(
	key: keyof Recipe['nutrition'],
	rawAmount: number,
	rawUnit: string
): number | undefined {
	if (!Number.isFinite(rawAmount) || rawAmount < 0 || rawAmount > 1_000_000) return undefined;
	const unit = rawUnit.trim().toLowerCase();
	let value = rawAmount;
	if (key === 'calories') {
		if (unit === 'kj' || unit === 'kilojoule' || unit === 'kilojoules') {
			value = rawAmount / 4.184;
		} else if (
			unit &&
			unit !== 'kcal' &&
			unit !== 'cal' &&
			unit !== 'cals' &&
			unit !== 'calorie' &&
			unit !== 'calories'
		) {
			return undefined;
		}
	} else if (key === 'sodium') {
		if (unit === 'g' || unit === 'gram' || unit === 'grams') {
			value = rawAmount * 1_000;
		} else if (unit === 'mcg' || unit === 'ug' || unit === 'µg') {
			value = rawAmount / 1_000;
		} else if (unit && unit !== 'mg' && unit !== 'milligram' && unit !== 'milligrams') {
			return undefined;
		}
	} else {
		if (unit === 'mg' || unit === 'milligram' || unit === 'milligrams') {
			value = rawAmount / 1_000;
		} else if (unit && unit !== 'g' && unit !== 'gram' && unit !== 'grams') {
			return undefined;
		}
	}
	if (!Number.isFinite(value) || value < 0 || value > 1_000_000) return undefined;
	return Math.round(value * 100) / 100;
}

function splitNutritionSegments(line: string): string[] {
	const cleaned = line
		.replace(/^[•*▪◦\-–—]+\s*/, '')
		.replace(/\([^)]{0,40}%\s*(?:dv|daily\s+value)[^)]{0,20}\)/gi, ' ')
		.trim();
	if (!cleaned) return [];
	const primaryParts = cleaned
		.split(/[|·•;]/)
		.map((part) => part.trim())
		.filter(Boolean);
	const segments: string[] = [];
	for (const part of primaryParts) {
		const commaParts = part.split(/,\s+(?=[a-z]|\d+(?:\.\d+)?\s*(?:kcal|cals?|kj|mg|g)\b)/i);
		for (const item of commaParts) {
			const trimmed = item.trim();
			if (trimmed) segments.push(trimmed);
		}
	}
	return segments;
}

function parseSingleMacroSegment(
	segment: string
): { key: keyof Recipe['nutrition']; value: number } | null {
	const trimmed = segment.replace(/^[•*▪◦\-–—]+\s*/, '').trim();
	if (!trimmed || trimmed.length > 120) return null;
	const lower = trimmed.toLowerCase();

	for (const { label, key } of PASTED_MACRO_LABELS) {
		if (lower.startsWith(label)) {
			const afterLabel = trimmed.slice(label.length).trim();
			const strippedSep = afterLabel.replace(/^[:=\-–—]\s*/, '').trim();
			if (!strippedSep && afterLabel === trimmed.slice(label.length)) continue;
			const numMatch = /^(\d+(?:\.\d+)?)\s*([a-zµ]*)\b/i.exec(strippedSep);
			if (!numMatch) continue;
			const parsed = normalizePastedMacroAmount(key, Number(numMatch[1]), numMatch[2] ?? '');
			if (parsed !== undefined) {
				return { key, value: parsed };
			}
		}
	}

	const valueFirst =
		/^(\d+(?:\.\d+)?)\s*(kcal|cals?|calories?|kj|mg|g)?\s*([a-z][a-z.\s]{1,30})$/i.exec(trimmed);
	if (valueFirst) {
		const amount = Number(valueFirst[1]);
		const unit = valueFirst[2] ?? '';
		const trailingLabel = valueFirst[3].trim().toLowerCase();
		for (const { label, key } of PASTED_MACRO_LABELS) {
			if (trailingLabel === label) {
				const parsed = normalizePastedMacroAmount(key, amount, unit);
				if (parsed !== undefined) return { key, value: parsed };
			}
		}
	}

	const bareCalories = /^(\d+(?:\.\d+)?)\s*(kcal|cals?|calories?)$/i.exec(trimmed);
	if (bareCalories) {
		const parsed = normalizePastedMacroAmount('calories', Number(bareCalories[1]), 'kcal');
		if (parsed !== undefined) return { key: 'calories', value: parsed };
	}

	return null;
}

function parsePastedNutritionSection(
	nutritionLines: string[],
	basisHints: string[]
): { nutrition?: Partial<Recipe['nutrition']>; nutritionNote?: string } {
	for (const hint of basisHints) {
		const unsupported = detectUnsupportedPastedNutritionBasis(hint);
		if (unsupported) {
			return { nutritionNote: unsupported.reason };
		}
	}

	const parsedMacros: Partial<Recipe['nutrition']> = {};
	let macroCount = 0;
	let unsupportedReason = '';

	for (const rawLine of nutritionLines) {
		const unsupported = detectUnsupportedPastedNutritionBasis(rawLine);
		if (unsupported && !unsupportedReason) {
			unsupportedReason = unsupported.reason;
		}
		for (const segment of splitNutritionSegments(rawLine)) {
			const segUnsupported = detectUnsupportedPastedNutritionBasis(segment);
			if (segUnsupported && !unsupportedReason) {
				unsupportedReason = segUnsupported.reason;
			}
			const macro = parseSingleMacroSegment(segment);
			if (macro && parsedMacros[macro.key] === undefined) {
				parsedMacros[macro.key] = macro.value;
				macroCount += 1;
			}
		}
	}

	if (unsupportedReason) {
		return { nutritionNote: unsupportedReason };
	}
	if (macroCount === 0) {
		return {};
	}
	return { nutrition: parsedMacros };
}

function isNumberedStepLine(line: string): boolean {
	return /^(?:step\s*\d+\s*[:.)\-–—]?|\(\d+\)|\d+\s*[.)])\s+\S/i.test(line.trim());
}

function looksLikeMeasuredIngredientLine(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed || trimmed.length > 160 || trimmed.endsWith('.')) return false;
	const withoutBullet = trimmed.replace(/^[•*▪◦\-–—]+\s*/, '').trim();
	const normalized = normalizeFractions(withoutBullet);
	const leading = parseLeadingNumber(normalized);
	if (leading && leading.value > 0 && leading.rest.length > 0) return true;
	const articleMatch = /^(?:a|an)\s+(.+)$/i.exec(normalized);
	if (articleMatch && matchLeadingUnit(articleMatch[1], false)) return true;
	return false;
}

function parseOptionalDurationMinutes(value: string): number | undefined {
	const trimmed = value.trim().slice(0, 120);
	if (!trimmed) return undefined;
	let total = 0;
	let matched = false;
	const hourMatch = /(?<!\d)(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr|h)\b/i.exec(trimmed);
	if (hourMatch) {
		const hours = Number(hourMatch[1]);
		if (Number.isFinite(hours) && hours >= 0) {
			total += hours * 60;
			matched = true;
		}
	}
	const minMatch = /(?<!\d)(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|min|m)\b/i.exec(trimmed);
	if (minMatch) {
		const mins = Number(minMatch[1]);
		if (Number.isFinite(mins) && mins >= 0) {
			total += mins;
			matched = true;
		}
	}
	return matched ? Math.min(100_000, Math.round(total)) : undefined;
}

function parseDurationMinutes(value: string): number {
	const parsed = parseOptionalDurationMinutes(value);
	return parsed !== undefined && parsed > 0 ? parsed : 0;
}

type ExtractedTextMeta = {
	yieldText: string;
	totalMinutes: number;
	prepMinutes?: number;
	cookMinutes?: number;
	difficulty: string;
	cuisine: string;
	tags: string[];
	sourceUrl: string;
	sourceName: string;
};

const BARE_DIFFICULTY_PATTERN = /^(?:easy|medium|hard|beginner|intermediate|advanced)$/i;
const LEADING_STEP_VERB_PATTERN =
	/^(?:whisk|mix|stir|bake|cook|heat|add|combine|pour|preheat|season|bring|simmer|boil|roast|fry|saute|sauté|chop|slice|dice|mince|fold|beat|toss|serve|let|set|place|transfer|remove|drain|rinse)\b/i;

const UNCONSUMED_PROSE_LINKS_WARNING =
	'Links in recipe text were not fetched; no webpage was fetched — use Recipe link to import a webpage.';

function lineHasEmbeddedLink(line: string): boolean {
	return containsEmbeddedUrlScheme(line) || extractRecipeUrlFromText(line).urlCount > 0;
}

function consumeMetadataLine(
	line: string,
	meta: ExtractedTextMeta,
	onUnconsumedLink?: () => void
): boolean {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped) return false;
	const sourceMatch = /^source(\s+(?:url|link))?\s*:\s*(\S.*)$/i.exec(unwrapped);
	if (sourceMatch) {
		const urlOnlyLabel = Boolean(sourceMatch[1]);
		const rawVal = sourceMatch[2].trim();
		const directUrl = safeHttpsImage(rawVal);
		if (directUrl) {
			if (!meta.sourceUrl) meta.sourceUrl = directUrl;
			else if (meta.sourceUrl !== directUrl) onUnconsumedLink?.();
			return true;
		}
		if (!urlOnlyLabel) {
			const nameAndUrl = /^(.+?)\s*\((\S+)\)$/.exec(rawVal);
			if (nameAndUrl) {
				const candidateName = nameAndUrl[1].trim();
				const candidateUrl = nameAndUrl[2].trim();
				const parenUrl = safeHttpsImage(candidateUrl);
				if (parenUrl) {
					if (!meta.sourceName && !lineHasEmbeddedLink(candidateName)) {
						meta.sourceName = candidateName.slice(0, 200);
					} else if (lineHasEmbeddedLink(candidateName)) {
						onUnconsumedLink?.();
					}
					if (!meta.sourceUrl) meta.sourceUrl = parenUrl;
					else if (meta.sourceUrl !== parenUrl) onUnconsumedLink?.();
					return true;
				}
				if (lineHasEmbeddedLink(candidateUrl)) {
					if (!meta.sourceName && !lineHasEmbeddedLink(candidateName)) {
						meta.sourceName = candidateName.slice(0, 200);
					}
					onUnconsumedLink?.();
					return true;
				}
			}
			if (lineHasEmbeddedLink(rawVal)) {
				const extracted = extractRecipeUrlFromText(rawVal);
				if (!extracted.hasUnsupportedScheme && extracted.urlCount === 1 && extracted.url) {
					const safeExtracted = safeHttpsImage(extracted.url);
					if (safeExtracted) {
						const cleanedName = extracted.notes.replace(/\s+/g, ' ').trim();
						if (cleanedName && !meta.sourceName && !lineHasEmbeddedLink(cleanedName)) {
							meta.sourceName = cleanedName.slice(0, 200);
						}
						if (!meta.sourceUrl) meta.sourceUrl = safeExtracted;
						else if (meta.sourceUrl !== safeExtracted) onUnconsumedLink?.();
						return true;
					}
				}
				onUnconsumedLink?.();
				return true;
			}
			if (unwrapped.length > 240) return false;
			if (!meta.sourceName) meta.sourceName = rawVal.slice(0, 200);
			return true;
		}
		if (lineHasEmbeddedLink(rawVal)) {
			onUnconsumedLink?.();
			return true;
		}
		return false;
	}
	if (isStandaloneRecipeUrl(unwrapped)) {
		const candidate = safeHttpsImage(unwrapped);
		if (candidate) {
			if (!meta.sourceUrl) meta.sourceUrl = candidate;
			else if (meta.sourceUrl !== candidate) onUnconsumedLink?.();
		} else {
			onUnconsumedLink?.();
		}
		return true;
	}
	if (unwrapped.length > 240) return false;
	const tagsLineMatch = /^tags?\s*:\s*(\S.*)$/i.exec(unwrapped);
	if (tagsLineMatch) {
		const parsedTags = tagsLineMatch[1]
			.split(',')
			.map((tag) => tag.trim())
			.filter(Boolean);
		if (parsedTags.length > 0) {
			meta.tags.push(...parsedTags);
			return true;
		}
	}
	const segments = unwrapped
		.split(/[|•·]/)
		.map((part) => part.trim())
		.filter(Boolean);
	if (segments.length === 0) return false;

	let stagedYield = '';
	let stagedTotalMinutes = 0;
	let stagedPrepMinutes: number | undefined;
	let stagedCookMinutes: number | undefined;
	let stagedDifficulty = '';
	let stagedCuisine = '';
	const stagedTags: string[] = [];
	const bareCuisines: string[] = [];
	let hasTimeOrYield = false;
	let matchedCount = 0;

	for (const segment of segments) {
		const cuisineMatch = /^cuisine\s*:\s*(\S.*)$/i.exec(segment);
		if (cuisineMatch) {
			if (!stagedCuisine) stagedCuisine = cuisineMatch[1].trim();
			matchedCount += 1;
			continue;
		}
		const difficultyMatch = /^(?:difficulty|skill(?:\s+level)?)\s*:\s*(\S.*)$/i.exec(segment);
		if (difficultyMatch) {
			if (!stagedDifficulty) stagedDifficulty = difficultyMatch[1].trim();
			matchedCount += 1;
			continue;
		}
		const segTagsMatch = /^tags?\s*:\s*(\S.*)$/i.exec(segment);
		if (segTagsMatch) {
			stagedTags.push(
				...segTagsMatch[1]
					.split(',')
					.map((tag) => tag.trim())
					.filter(Boolean)
			);
			matchedCount += 1;
			continue;
		}
		if (/^(?:course|category|author)\s*:\s*\S.*$/i.test(segment)) {
			matchedCount += 1;
			continue;
		}
		const yieldMatch =
			/^(?:servings?|serves?|yields?|makes|portions?)(?:\s*[:\-–—]\s*|\s+)(\S.*)$/i.exec(segment);
		if (yieldMatch) {
			const candidate = yieldMatch[1].trim();
			if (!parseRecipeServings(candidate).inferred || parseLeadingNumber(candidate) !== undefined) {
				if (!stagedYield) stagedYield = candidate;
				hasTimeOrYield = true;
				matchedCount += 1;
				continue;
			}
		}
		if (/^\d+(?:\s*(?:[-–—]|to)\s*\d+)?\s+(?:servings?|portions?)$/i.test(segment)) {
			if (!stagedYield) stagedYield = segment;
			hasTimeOrYield = true;
			matchedCount += 1;
			continue;
		}
		const prepMatch = /^prep(?:\s+time)?(?:\s*[:\-–—]\s*|\s+)(\S.*)$/i.exec(segment);
		if (prepMatch) {
			const mins = parseOptionalDurationMinutes(prepMatch[1]);
			if (mins !== undefined) {
				stagedPrepMinutes = Math.min(100_000, (stagedPrepMinutes ?? 0) + mins);
				hasTimeOrYield = true;
				matchedCount += 1;
				continue;
			}
		}
		const cookMatch = /^cook(?:\s+time)?(?:\s*[:\-–—]\s*|\s+)(\S.*)$/i.exec(segment);
		if (cookMatch) {
			const mins = parseOptionalDurationMinutes(cookMatch[1]);
			if (mins !== undefined) {
				stagedCookMinutes = Math.min(100_000, (stagedCookMinutes ?? 0) + mins);
				hasTimeOrYield = true;
				matchedCount += 1;
				continue;
			}
		}
		const totalMatch = /^(?:total(?:\s+time)?|time|ready\s+in)(?:\s*[:\-–—]\s*|\s+)(\S.*)$/i.exec(
			segment
		);
		if (totalMatch) {
			const mins = parseDurationMinutes(totalMatch[1]);
			if (mins > 0) {
				stagedTotalMinutes = mins;
				hasTimeOrYield = true;
				matchedCount += 1;
				continue;
			}
		}
		const bareDuration = parseDurationMinutes(segment);
		if (
			bareDuration > 0 &&
			/^(?:\d+(?:\.\d+)?\s*(?:hours?|hrs?|hr|h)\s*)?(?:\d+(?:\.\d+)?\s*(?:minutes?|mins?|min|m))?$/i.test(
				segment
			)
		) {
			if (!stagedTotalMinutes) stagedTotalMinutes = bareDuration;
			hasTimeOrYield = true;
			matchedCount += 1;
			continue;
		}
		if (segments.length >= 2 && BARE_DIFFICULTY_PATTERN.test(segment)) {
			if (!stagedDifficulty) {
				stagedDifficulty = `${segment[0].toUpperCase()}${segment.slice(1).toLowerCase()}`;
			}
			matchedCount += 1;
			continue;
		}
		if (
			segments.length >= 2 &&
			segment.length <= 40 &&
			!/\d/.test(segment) &&
			/\p{L}/u.test(segment) &&
			/^[\p{L}\s'’&-]+$/u.test(segment) &&
			segment.split(/\s+/).length <= 3 &&
			!LEADING_STEP_VERB_PATTERN.test(segment)
		) {
			bareCuisines.push(segment);
		}
	}

	if (hasTimeOrYield && bareCuisines.length <= 1) {
		matchedCount += bareCuisines.length;
		if (bareCuisines.length === 1 && !stagedCuisine) {
			stagedCuisine = bareCuisines[0];
		}
	}

	if (matchedCount !== segments.length) return false;

	if (stagedYield && !meta.yieldText) meta.yieldText = stagedYield;
	if (stagedTotalMinutes > 0 && !meta.totalMinutes) meta.totalMinutes = stagedTotalMinutes;
	if (stagedPrepMinutes !== undefined) {
		meta.prepMinutes = Math.min(100_000, (meta.prepMinutes ?? 0) + stagedPrepMinutes);
	}
	if (stagedCookMinutes !== undefined) {
		meta.cookMinutes = Math.min(100_000, (meta.cookMinutes ?? 0) + stagedCookMinutes);
	}
	if (stagedDifficulty && !meta.difficulty) meta.difficulty = stagedDifficulty;
	if (stagedCuisine && !meta.cuisine) meta.cuisine = stagedCuisine;
	if (stagedTags.length > 0) meta.tags.push(...stagedTags);
	return true;
}

function isHashtagOnlyLine(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.startsWith('#')) return false;
	const tokens = trimmed.split(/\s+/);
	return (
		tokens.length > 0 &&
		tokens.every((token) => token.length > 1 && token[0] === '#' && token[1] !== '#')
	);
}

export type ParseStructuredRecipeTextOptions = {
	sourceUrl?: string;
	image?: string;
	fallbackTitle?: string;
	sourceName?: string;
	provenance?: Recipe['provenance'];
	sourceLabel?: 'on the page' | 'in the pasted text';
	requireMeasuredIngredient?: boolean;
};

function consumeTrailingSourceOrTagsLine(
	line: string,
	meta: ExtractedTextMeta,
	onUnconsumedLink?: () => void
): boolean {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped || unwrapped.length > 240) return false;
	if (/^source(\s+url)?\s*:\s*\S/i.test(unwrapped) || isStandaloneRecipeUrl(unwrapped)) {
		return consumeMetadataLine(line, meta, onUnconsumedLink);
	}
	if (/^tags?\s*:\s*\S/i.test(unwrapped)) {
		return consumeMetadataLine(line, meta, onUnconsumedLink);
	}
	return false;
}

function matchAttributedSourceLine(line: string): { sourceUrl: string; sourceName: string } | null {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped || unwrapped.length > 2_200) return null;
	const sourceMatch = /^source(\s+url)?\s*:\s*(\S.*)$/i.exec(unwrapped);
	if (!sourceMatch) return null;
	const urlOnlyLabel = Boolean(sourceMatch[1]);
	const rawVal = sourceMatch[2].trim();
	const directUrl = safeHttpsImage(rawVal);
	if (directUrl && !containsEmbeddedUrlScheme(rawVal.slice(directUrl.length))) {
		return { sourceUrl: directUrl, sourceName: '' };
	}
	if (!urlOnlyLabel && rawVal.endsWith(')')) {
		const openParen = rawVal.lastIndexOf('(');
		if (openParen > 0) {
			const candidateName = rawVal.slice(0, openParen).trim();
			const candidateUrl = rawVal.slice(openParen + 1, -1).trim();
			const validUrl = safeHttpsImage(candidateUrl);
			if (validUrl && candidateName && !containsEmbeddedUrlScheme(candidateName)) {
				return { sourceUrl: validUrl, sourceName: candidateName.slice(0, 200) };
			}
		}
	}
	return null;
}

export function extractAttributedSourceFromRecipeText(
	rawText: string
): { sourceUrl: string; sourceName: string } | null {
	const bounded = rawText.slice(0, 20_000);
	const lines = bounded
		.split(/\r?\n/)
		.map((line) => decodeRecipeText(line).replace(/\s+/g, ' ').trim())
		.filter(Boolean);
	if (lines.length < 3) return null;

	let found: { sourceUrl: string; sourceName: string } | null = null;
	let nonSourceLineCount = 0;
	for (const line of lines) {
		const attributed = matchAttributedSourceLine(line);
		if (attributed) {
			if (!found) found = attributed;
			continue;
		}
		if (containsEmbeddedUrlScheme(line)) {
			return null;
		}
		nonSourceLineCount += 1;
	}
	return found && nonSourceLineCount >= 2 ? found : null;
}

export function hasOnlyAttributedSourceUrl(rawText: string): boolean {
	return extractAttributedSourceFromRecipeText(rawText) !== null;
}

function looksLikeRecipeAdjustmentDirective(line: string, isNumberedStep = false): boolean {
	if (isNumberedStep) return false;
	const cleaned = unwrapHeadingText(line)
		.replace(/^[•*▪◦\-–—]+\s*/, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned || cleaned.length > 300) return false;
	const lower = cleaned.toLowerCase();

	if (
		/^(?:please\s+|can\s+you\s+|could\s+you\s+)(?:make|adapt|adjust|convert|scale|double|halve|triple|swap|substitute|replace|change|rewrite|turn|modify|use|omit|leave\s+out|keep|cut|reduce)\b/.test(
			lower
		)
	) {
		return true;
	}
	if (
		/^make\s+(?:it|this(?:\s+recipe)?|the\s+recipe)\b/.test(lower) ||
		/^make\s+(?:vegan|vegetarian|gluten[-\s]?free|dairy[-\s]?free|nut[-\s]?free|soy[-\s]?free|plant[-\s]?based|keto|low[-\s]?carb|low[-\s]?sodium)\b/.test(
			lower
		)
	) {
		return true;
	}
	if (
		/^(?:adapt|adjust|modify|rewrite|rework)\s+(?:it|this|the\s+recipe|for\b|to\b|into\b)/.test(
			lower
		) ||
		/^turn\s+(?:it|this(?:\s+recipe)?)\s+into\b/.test(lower)
	) {
		return true;
	}
	if (
		/^convert\s+(?:all\b|the\b|this\b|it\b|measurements?\b|units?\b|cups?\b|ounces?\b|grams?\b|to\s+(?:metric|imperial|grams|ounces|air\s+fryer|instant\s+pot|slow\s+cooker))/.test(
			lower
		)
	) {
		return true;
	}
	if (
		/^scale\s+(?:up\b|down\b|this\b|it\b|the\s+recipe\b|to\s+\d+|for\s+\d+)/.test(lower) ||
		/^(?:double|triple|halve)\s+(?:this(?:\s+recipe)?|the\s+recipe|all\s+ingredients|the\s+ingredients|it)\b/.test(
			lower
		) ||
		/^cut\s+(?:this\s+recipe|the\s+recipe|the\s+sugar|the\s+salt|the\s+sodium|the\s+oil|the\s+butter)\s+in\s+half\b/.test(
			lower
		)
	) {
		return true;
	}
	if (
		/^(?:swap|substitute)\s+\S.{0,80}\b(?:for|with|instead\s+of)\s+\S/.test(lower) ||
		/^use\s+\S.{0,80}\binstead\s+of\s+\S/.test(lower)
	) {
		return true;
	}
	if (
		/^replace\s+(?!(?:the\s+)?(?:lid|cover|foil|top|pan|tray|rack|towel)\b)\S.{0,80}\bwith\s+\S/.test(
			lower
		)
	) {
		return true;
	}
	if (
		/^(?:omit|leave\s+out|skip)\s+the\s+\S/.test(lower) &&
		!/\b(?:if\s+desired|optional)\b/.test(lower) &&
		cleaned.split(/\s+/).length <= 16
	) {
		return true;
	}
	if (
		/^(?:no|without)\s+(?:dairy|gluten|nuts|peanuts|meat|chicken|pork|beef|eggs?|soy|cilantro|garlic|onion|added\s+sugar|sugar|salt)\b/.test(
			lower
		) &&
		cleaned.split(/\s+/).length <= 14
	) {
		return true;
	}
	return false;
}

export function hasBoundaryRecipeAdjustmentDirective(rawText: string): boolean {
	const bounded = rawText.slice(0, 20_000);
	const lines = bounded
		.split(/\r?\n/)
		.map((line) => decodeRecipeText(line).replace(/\s+/g, ' ').trim().slice(0, 2_000))
		.filter(Boolean);
	if (lines.length < 3) return false;

	const probeMeta: ExtractedTextMeta = {
		yieldText: '',
		totalMinutes: 0,
		difficulty: '',
		cuisine: '',
		tags: [],
		sourceUrl: '',
		sourceName: ''
	};

	const leadingCandidates: string[] = [];
	for (const line of lines) {
		if (
			isIngredientsSectionHeading(line) ||
			isStepsSectionHeading(line) ||
			matchNotesSectionLine(line).matched ||
			matchNutritionSectionLine(line).matched ||
			looksLikeMeasuredIngredientLine(line) ||
			isNumberedStepLine(line)
		) {
			break;
		}
		if (consumeMetadataLine(line, probeMeta)) continue;
		leadingCandidates.push(line);
		if (leadingCandidates.length >= 3) break;
	}
	for (const candidate of leadingCandidates) {
		if (looksLikeRecipeAdjustmentDirective(candidate, false)) {
			return true;
		}
	}

	let section: 'body' | 'steps' | 'notes' | 'nutrition' = 'body';
	let sawNumberedStep = false;
	let lastStepLine = '';
	let lastStepWasNumbered = false;
	const postMetadataOrSectionTrailing: string[] = [];
	let sawTrailingMetadataAfterBody = false;

	for (const line of lines) {
		if (isIngredientsSectionHeading(line)) {
			section = 'body';
			sawTrailingMetadataAfterBody = false;
			continue;
		}
		if (isStepsSectionHeading(line)) {
			section = 'steps';
			sawTrailingMetadataAfterBody = false;
			continue;
		}
		if (matchNotesSectionLine(line).matched) {
			section = 'notes';
			sawTrailingMetadataAfterBody = false;
			continue;
		}
		if (matchNutritionSectionLine(line).matched) {
			section = 'nutrition';
			sawTrailingMetadataAfterBody = false;
			continue;
		}
		if (consumeTrailingSourceOrTagsLine(line, probeMeta)) {
			sawTrailingMetadataAfterBody = true;
			continue;
		}
		if (sawTrailingMetadataAfterBody) {
			postMetadataOrSectionTrailing.push(line);
			continue;
		}
		if (section === 'steps' || section === 'body') {
			const numbered = isNumberedStepLine(line);
			if (numbered) sawNumberedStep = true;
			lastStepLine = line;
			lastStepWasNumbered = numbered;
		} else if (section === 'nutrition' && !parseSingleMacroSegment(line)) {
			if (looksLikeRecipeAdjustmentDirective(line, false)) {
				return true;
			}
		}
	}

	for (const trailing of postMetadataOrSectionTrailing) {
		if (looksLikeRecipeAdjustmentDirective(trailing, false)) {
			return true;
		}
	}

	if (lastStepLine && (!sawNumberedStep || !lastStepWasNumbered)) {
		if (looksLikeRecipeAdjustmentDirective(lastStepLine, lastStepWasNumbered)) {
			return true;
		}
	}

	return false;
}

export function parseStructuredRecipeText(
	rawText: string,
	options?: ParseStructuredRecipeTextOptions
): { recipe: Recipe; assumptions: string[] } | null {
	const bounded = rawText.slice(0, 20_000);
	const lines = bounded
		.split(/\r?\n/)
		.map((line) => decodeRecipeText(line).replace(/\s+/g, ' ').trim().slice(0, 2_000));

	if (lines.filter(Boolean).length < 3) return null;

	const meta: ExtractedTextMeta = {
		yieldText: '',
		totalMinutes: 0,
		difficulty: '',
		cuisine: '',
		tags: [],
		sourceUrl: '',
		sourceName: ''
	};

	let hasIngredientsHeading = false;
	let hasStepsHeading = false;
	for (const line of lines) {
		if (!line || isHashtagOnlyLine(line)) continue;
		if (isIngredientsSectionHeading(line)) hasIngredientsHeading = true;
		else if (isStepsSectionHeading(line)) hasStepsHeading = true;
	}

	const preambleLines: string[] = [];
	let ingredientLines: string[] = [];
	let stepLines: string[] = [];
	const noteLines: string[] = [];
	const nutritionLines: string[] = [];
	const nutritionBasisHints: string[] = [];
	let hasUnconsumedLinks = false;
	const markUnconsumedLink = () => {
		hasUnconsumedLinks = true;
	};
	if (hasIngredientsHeading || hasStepsHeading) {
		let section: 'preamble' | 'ingredients' | 'steps' | 'notes' | 'nutrition' = 'preamble';
		for (const line of lines) {
			if (!line || isHashtagOnlyLine(line)) continue;
			if (isIngredientsSectionHeading(line)) {
				section = 'ingredients';
				continue;
			}
			if (isStepsSectionHeading(line)) {
				section = 'steps';
				continue;
			}
			const notesMatch = matchNotesSectionLine(line);
			if (notesMatch.matched) {
				section = 'notes';
				if (notesMatch.inlineText) noteLines.push(notesMatch.inlineText);
				continue;
			}
			const nutritionMatch = matchNutritionSectionLine(line);
			if (nutritionMatch.matched) {
				section = 'nutrition';
				if (nutritionMatch.basisQualifier) {
					nutritionBasisHints.push(nutritionMatch.basisQualifier);
				}
				if (nutritionMatch.inlineText) {
					nutritionLines.push(nutritionMatch.inlineText);
				}
				continue;
			}
			if (section === 'notes') {
				if (consumeTrailingSourceOrTagsLine(line, meta, markUnconsumedLink)) continue;
				if (!/^[•*▪◦\-–—]/.test(line) && consumeMetadataLine(line, meta, markUnconsumedLink))
					continue;
				noteLines.push(line);
				continue;
			}
			if (section === 'nutrition') {
				if (consumeTrailingSourceOrTagsLine(line, meta, markUnconsumedLink)) continue;
				if (
					!detectUnsupportedPastedNutritionBasis(line) &&
					splitNutritionSegments(line).every((seg) => !parseSingleMacroSegment(seg)) &&
					consumeMetadataLine(line, meta, markUnconsumedLink)
				) {
					continue;
				}
				nutritionLines.push(line);
				continue;
			}
			if (consumeMetadataLine(line, meta, markUnconsumedLink)) continue;
			if (section === 'preamble') preambleLines.push(line);
			else if (section === 'ingredients') ingredientLines.push(line);
			else if (section === 'steps') stepLines.push(line);
			else noteLines.push(line);
		}

		if (hasIngredientsHeading && !hasStepsHeading) {
			const firstNumberedIdx = ingredientLines.findIndex((line) => isNumberedStepLine(line));
			if (
				firstNumberedIdx > 0 &&
				ingredientLines.length - firstNumberedIdx >= 2 &&
				ingredientLines.slice(firstNumberedIdx).every((line) => isNumberedStepLine(line))
			) {
				stepLines = ingredientLines.slice(firstNumberedIdx);
				ingredientLines = ingredientLines.slice(0, firstNumberedIdx);
			} else {
				return null;
			}
		} else if (!hasIngredientsHeading && hasStepsHeading) {
			if (preambleLines.length < 2) return null;
			let firstIngredientIdx = preambleLines.findIndex((line, idx) =>
				idx > 0 ? looksLikeMeasuredIngredientLine(line) : false
			);
			if (firstIngredientIdx === -1 && looksLikeMeasuredIngredientLine(preambleLines[0])) {
				firstIngredientIdx = 0;
			}
			if (firstIngredientIdx === -1 || preambleLines.length - firstIngredientIdx < 2) {
				return null;
			}
			ingredientLines = preambleLines.splice(firstIngredientIdx);
		}
	} else {
		const nonEmpty: string[] = [];
		let trailingSection: 'body' | 'notes' | 'nutrition' = 'body';
		for (const line of lines) {
			if (!line) continue;
			if (isHashtagOnlyLine(line)) continue;
			const notesMatch = matchNotesSectionLine(line);
			if (notesMatch.matched) {
				trailingSection = 'notes';
				if (notesMatch.inlineText) noteLines.push(notesMatch.inlineText);
				continue;
			}
			const nutritionMatch = matchNutritionSectionLine(line);
			if (nutritionMatch.matched) {
				trailingSection = 'nutrition';
				if (nutritionMatch.basisQualifier) nutritionBasisHints.push(nutritionMatch.basisQualifier);
				if (nutritionMatch.inlineText) nutritionLines.push(nutritionMatch.inlineText);
				continue;
			}
			if (trailingSection === 'notes') {
				if (consumeTrailingSourceOrTagsLine(line, meta, markUnconsumedLink)) continue;
				if (!/^[•*▪◦\-–—]/.test(line) && consumeMetadataLine(line, meta, markUnconsumedLink))
					continue;
				noteLines.push(line);
				continue;
			}
			if (trailingSection === 'nutrition') {
				if (consumeTrailingSourceOrTagsLine(line, meta, markUnconsumedLink)) continue;
				if (
					!detectUnsupportedPastedNutritionBasis(line) &&
					splitNutritionSegments(line).every((seg) => !parseSingleMacroSegment(seg)) &&
					consumeMetadataLine(line, meta, markUnconsumedLink)
				)
					continue;
				nutritionLines.push(line);
				continue;
			}

			if (consumeMetadataLine(line, meta, markUnconsumedLink)) continue;
			nonEmpty.push(line);
		}
		let stepStart = nonEmpty.length;
		while (stepStart > 0 && isNumberedStepLine(nonEmpty[stepStart - 1])) {
			stepStart -= 1;
		}
		const trailingStepCount = nonEmpty.length - stepStart;
		if (trailingStepCount < 2 || stepStart < 2) return null;

		stepLines = nonEmpty.slice(stepStart);
		const beforeSteps = nonEmpty.slice(0, stepStart);
		let firstIngredientIdx = beforeSteps.findIndex((line) => looksLikeMeasuredIngredientLine(line));
		if (firstIngredientIdx === -1) return null;
		if (firstIngredientIdx > 2) return null;
		preambleLines.push(...beforeSteps.slice(0, firstIngredientIdx));
		ingredientLines = beforeSteps.slice(firstIngredientIdx);
		const measuredCount = ingredientLines.filter((line) =>
			looksLikeMeasuredIngredientLine(line)
		).length;
		if (ingredientLines.length < 2 || measuredCount < 2) return null;
	}

	const hasRealIngredientLine = ingredientLines.some(
		(line) => classifyIngredientSourceLine(line).kind === 'ingredient'
	);
	const candidateIngredientLines = hasRealIngredientLine
		? ingredientLines
		: hasIngredientsHeading && hasStepsHeading
			? ingredientLines.filter((line) => classifyIngredientSourceLine(line).kind === 'section')
			: [];

	const rawClassifiedSteps: string[] = [];
	const rawClassifiedStepSections: string[] = [];
	let activeStepSection = '';
	for (const line of stepLines) {
		const classified = classifyStepSourceLine(line);
		if (classified.kind === 'skip') continue;
		if (classified.kind === 'section') {
			activeStepSection = classified.section;
			continue;
		}
		rawClassifiedSteps.push(classified.line);
		rawClassifiedStepSections.push(activeStepSection);
	}
	const { steps: normalizedSteps, stepSections } = normalizeStepsAndSections(
		rawClassifiedSteps,
		rawClassifiedStepSections
	);
	if (candidateIngredientLines.length === 0 || normalizedSteps.length === 0) {
		return null;
	}
	if (
		options?.requireMeasuredIngredient &&
		!candidateIngredientLines.some(
			(line) =>
				classifyIngredientSourceLine(line).kind === 'ingredient' &&
				looksLikeMeasuredIngredientLine(line)
		)
	) {
		return null;
	}

	const sourceLabel = options?.sourceLabel ?? 'in the pasted text';
	const provenance = options?.provenance ?? 'manual';
	const cleanedFallbackTitle = options?.fallbackTitle
		? collapseWhitespace(decodeRecipeText(options.fallbackTitle)).slice(0, 200).trim()
		: '';
	const extraAssumptions: string[] = [];
	if (
		sourceLabel === 'in the pasted text' &&
		(hasUnconsumedLinks ||
			preambleLines.some(lineHasEmbeddedLink) ||
			ingredientLines.some(lineHasEmbeddedLink) ||
			stepLines.some(lineHasEmbeddedLink) ||
			noteLines.some(lineHasEmbeddedLink))
	) {
		extraAssumptions.push(UNCONSUMED_PROSE_LINKS_WARNING);
	}
	const firstPreamble = preambleLines.length > 0 ? unwrapHeadingText(preambleLines[0]) : '';
	const useFallbackOverProseIntro = Boolean(
		cleanedFallbackTitle &&
		firstPreamble &&
		/[.!?]$/.test(firstPreamble) &&
		firstPreamble.split(/\s+/).length >= 6 &&
		!/[.!?]$/.test(cleanedFallbackTitle)
	);
	let title = useFallbackOverProseIntro ? cleanedFallbackTitle : firstPreamble;
	const descriptionLines = useFallbackOverProseIntro
		? preambleLines
		: preambleLines.length > 1
			? preambleLines.slice(1)
			: [];
	if (!title && cleanedFallbackTitle) title = cleanedFallbackTitle;
	if (!title) {
		title = 'Imported recipe';
		extraAssumptions.push(
			`Recipe title was not listed ${sourceLabel}; defaulted to "Imported recipe".`
		);
	}
	for (const rawNote of noteLines) {
		const cleanedNote = cleanPastedNoteLine(rawNote);
		if (cleanedNote && !extraAssumptions.includes(cleanedNote)) {
			extraAssumptions.push(cleanedNote);
		}
	}
	const parsedNutrition = parsePastedNutritionSection(nutritionLines, nutritionBasisHints);
	const combinedSubMinutes = (meta.prepMinutes ?? 0) + (meta.cookMinutes ?? 0);
	const time =
		meta.totalMinutes > 0
			? meta.totalMinutes
			: combinedSubMinutes > 0
				? Math.min(100_000, combinedSubMinutes)
				: 0;
	const overrideSourceName = options?.sourceName
		? collapseWhitespace(decodeRecipeText(options.sourceName)).slice(0, 200).trim()
		: '';
	const resolvedSourceName = overrideSourceName || meta.sourceName;
	const resolvedSourceUrl =
		(options?.sourceUrl ? safeHttpsImage(options.sourceUrl.trim()) : '') || meta.sourceUrl;
	const resolvedImage = options?.image ?? '';

	return buildStructuredRecipeDraft(
		{
			title,
			description: descriptionLines.join(' '),
			image: resolvedImage,
			yield: meta.yieldText,
			time,
			...(meta.prepMinutes !== undefined ? { prepTime: meta.prepMinutes } : {}),
			...(meta.cookMinutes !== undefined ? { cookTime: meta.cookMinutes } : {}),
			...(meta.difficulty ? { difficulty: meta.difficulty } : {}),
			...(meta.cuisine ? { cuisine: meta.cuisine } : {}),
			...(resolvedSourceName ? { sourceName: resolvedSourceName } : {}),
			...(meta.tags.length > 0 ? { tags: meta.tags } : {}),
			...(parsedNutrition.nutrition ? { nutrition: parsedNutrition.nutrition } : {}),
			...(parsedNutrition.nutritionNote ? { nutritionNote: parsedNutrition.nutritionNote } : {}),
			ingredients: candidateIngredientLines,
			steps: normalizedSteps,
			...(stepSections ? { stepSections } : {})
		},
		resolvedSourceUrl,
		{
			provenance,
			sourceLabel,
			extraAssumptions
		}
	);
}

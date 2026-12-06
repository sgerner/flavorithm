import {
	extractTrailingCategoryBracket,
	isBracketOnlySegment,
	lookupUnitInfo,
	parseIngredientLine,
	unitInfo
} from './domain.ts';
import { clampSubTimesWithinMax, recipeHandsOnTime } from './recipe-draft.ts';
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

const TRAILING_SLASH_MEASUREMENT_RE =
	/\s+\/\s*(?:\d+(?:\s+|-)\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?|\.\d+)\s*-?\s*(?:(?:us\s+)?(?:fl\.?\s*oz|fluid\s+ounces?|fluid\s+oz)|g|gr|grams?|kg|kilos?|kilograms?|mg|milligrams?|oz|ounces?|lb|lbs|pounds?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|cups?|tbsp|tbs|tbsps|tablespoons?|tsp|tsps|teaspoons?|pt|pints?|qt|quarts?|gal|gallons?)\.?$/i;

const TRAILING_PREP_PATTERN =
	/,\s*(?:(?:finely|roughly|coarsely|thinly|thickly|freshly|lightly|well)\s+)?(?:chopped|diced|minced|sliced|grated|shredded|crushed|peeled|seeded|cored|halved|quartered|cubed|julienned|torn|trimmed|rinsed|drained|drained and rinsed|rinsed and drained|pressed|melted|softened|beaten|whisked|sifted|toasted|roasted|warmed|cooled|chilled|thawed|divided|cut into\b[^,]*|optional|to taste|as needed|for serving|for garnish|for drizzling|for dusting|for greasing|room temperature|at room temperature|plus more\b[^,]*).*$/i;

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

export function decodeRecipeText(value: string): string {
	const withoutTags = value
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/?[a-z][a-z0-9:-]*(?:\s+[^<>]*)?>/gi, ' ');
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
	for (const [glyph, ascii] of Object.entries(VULGAR_FRACTIONS)) {
		result = result
			.replace(new RegExp(`(\\d)\\s*${glyph}`, 'g'), `$1 ${ascii}`)
			.replace(new RegExp(glyph, 'g'), ascii);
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

	for (const phrase of MULTI_WORD_UNITS) {
		const escaped = phrase.replace(/\./g, '\\.?').replace(/\s+/g, '(?:\\s+|-)');
		const regex = new RegExp(`^(${escaped})\\.?(?:$|\\s+([\\s\\S]*)|(?=\\s*\\/))`, 'i');
		const match = regex.exec(trimmed);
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

	for (const phrase of MULTI_WORD_UNITS) {
		const escaped = phrase.replace(/\./g, '\\.?').replace(/\s+/g, '(?:\\s+|-)');
		const regex = new RegExp(
			`^(${escaped})\\.?(?:\\s+([\\s\\S]+)|\\s*(?=\\/\\s*(?:\\d|\\.))([\\s\\S]+)|$)$`,
			'i'
		);
		const match = regex.exec(trimmed);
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

function extractPackageSizeFromAnnotation(
	rawText: string
): { value: number; unit: string } | undefined {
	const direct = parseExplicitMeasurement(rawText);
	if (direct) return direct;
	for (const clause of rawText.split(/[,;]+/)) {
		const measured = parseExplicitMeasurement(clause);
		if (measured) return measured;
	}
	return undefined;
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
	return value
		.trim()
		.replace(/^of\s+/i, '')
		.trim();
}

function cleanIngredientName(raw: string, fallback: string): string {
	let cleaned = stripLeadingOf(raw).replace(/\s+/g, ' ').trim();

	// Remove parenthetical notes when doing so preserves a meaningful name.
	const withoutParens = stripLeadingOf(
		cleaned
			.replace(/\([^()]*\)/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	);
	if (withoutParens) cleaned = withoutParens;

	const withoutSlashMeasurement = cleaned.replace(TRAILING_SLASH_MEASUREMENT_RE, '').trim();
	if (withoutSlashMeasurement) cleaned = withoutSlashMeasurement;

	const withoutPrep = cleaned.replace(TRAILING_PREP_PATTERN, '').trim();
	if (withoutPrep) cleaned = withoutPrep;

	const withoutTrailingSlash = cleaned.replace(TRAILING_SLASH_MEASUREMENT_RE, '').trim();
	if (withoutTrailingSlash) cleaned = withoutTrailingSlash;

	const withoutTasteSuffix = cleaned
		.replace(/\s+(?:to taste|for garnish|for serving|as needed)$/i, '')
		.replace(/^[,\-–—:;.\s]+|[,\-–—:;.\s]+$/g, '')
		.trim();
	if (withoutTasteSuffix) cleaned = withoutTasteSuffix;

	const finalName = (cleaned || fallback.replace(/\s+/g, ' ').trim() || 'Ingredient')
		.slice(0, 100)
		.trim();
	return finalName || 'Ingredient';
}

function clampPositiveQuantity(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 1;
	const clamped = Math.min(1_000_000, value);
	const rounded = Math.round(clamped * 1_000_000) / 1_000_000;
	return rounded > 0 ? rounded : 0.01;
}

export function parseRecipeIngredientLine(rawLine: string): ParsedIngredientLine {
	let decoded = decodeRecipeText(rawLine)
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[•*▪◦\-–—]+\s*/, '')
		.trim();
	const withoutTrailingPunct = decoded.replace(/[.,;:]$/, '').trim();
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
			const name = cleanIngredientName(cleanedRest, unitMatch.rest || decoded);
			return {
				ingredient: {
					name,
					quantity: 1,
					unit: unitMatch.unit.slice(0, 40)
				}
			};
		}
	}

	const leadingNumber = parseLeadingNumber(normalized);
	if (leadingNumber) {
		const positiveValid = Number.isFinite(leadingNumber.value) && leadingNumber.value > 0;
		const quantity = clampPositiveQuantity(leadingNumber.value);
		let remainder = leadingNumber.rest;

		// 1. Handle multipliers right after quantity: e.g. "2 x 400g chopped tomatoes", "2 × 400g cans tomatoes"
		const multiplierMatch = /^[x×]\s*(?=\d|\.)(.+)$/i.exec(remainder);
		if (multiplierMatch) {
			const subNumber = parseLeadingNumber(multiplierMatch[1]);
			if (subNumber && subNumber.value > 0) {
				const subUnit = matchLeadingUnit(subNumber.rest, true, true);
				if (subUnit) {
					const totalQuantity = clampPositiveQuantity(quantity * subNumber.value);
					const cleanedRest = stripContainerWordAfterMeasuredUnit(subUnit.unit, subUnit.rest);
					const name = cleanIngredientName(
						cleanedRest,
						cleanedRest ? subUnit.rest : subUnit.rest || 'Ingredient'
					);
					return {
						ingredient: {
							name,
							quantity: totalQuantity,
							unit: subUnit.unit.slice(0, 40)
						}
					};
				}
			}
		}

		// 2. Handle package-size parentheticals right after quantity:
		// e.g. "1 (15-ounce) can chickpeas" -> 1 can (15 oz); "1 (14-ounce) package firm tofu" -> 1 package (14 oz); "1 (14 oz) firm tofu" -> 14 oz
		const parenMatch = /^\(([^()]{1,40})\)\s*(.*)$/.exec(remainder);
		if (parenMatch) {
			const afterParen = parenMatch[2].trim();
			const afterParenUnit = afterParen ? matchLeadingUnit(afterParen, false) : undefined;
			const parenSize = extractPackageSizeFromAnnotation(parenMatch[1]);

			if (parenSize && afterParenUnit && PACKAGE_CONTAINER_UNITS.has(afterParenUnit.unit)) {
				const sizedUnit = formatSizedContainerUnit(afterParenUnit.unit, parenSize);
				const name = cleanIngredientName(afterParenUnit.rest, afterParen);
				return {
					ingredient: {
						name,
						quantity,
						unit: sizedUnit
					},
					...(!positiveValid
						? {
								inferredNote: `Defaulted "${name}" quantity to ${quantity} ${sizedUnit}.`
							}
						: {})
				};
			}

			if (parenSize) {
				const targetRest = afterParenUnit
					? afterParenUnit.rest
					: stripContainerWordAfterMeasuredUnit(parenSize.unit, afterParen);
				const name = cleanIngredientName(targetRest, afterParen || 'Ingredient');
				return {
					ingredient: {
						name,
						quantity: clampPositiveQuantity(quantity * parenSize.value),
						unit: parenSize.unit.slice(0, 40)
					}
				};
			}

			if (afterParenUnit) {
				const name = cleanIngredientName(afterParenUnit.rest, afterParen);
				return {
					ingredient: {
						name,
						quantity,
						unit: afterParenUnit.unit.slice(0, 40)
					},
					...(!positiveValid
						? {
								inferredNote: `Defaulted "${name}" quantity to ${quantity} ${afterParenUnit.unit}.`
							}
						: {})
				};
			}
			if (afterParen) remainder = afterParen;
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
					const name = cleanIngredientName(containerUnit.rest, adjacentUnit.rest);
					return {
						ingredient: {
							name,
							quantity,
							unit: sizedUnit
						}
					};
				}
				const cleanedRest = stripContainerWordAfterMeasuredUnit(
					adjacentUnit.unit,
					adjacentUnit.rest
				);
				const name = cleanIngredientName(
					cleanedRest,
					cleanedRest ? adjacentUnit.rest : adjacentUnit.rest || 'Ingredient'
				);
				return {
					ingredient: {
						name,
						quantity: clampPositiveQuantity(quantity * adjacentSize.value),
						unit: adjacentUnit.unit.slice(0, 40)
					}
				};
			}
		}

		// 4. Standard / hyphenated / slash / post-container-sized / standalone-weighted-container units:
		// e.g. "2-pound beef chuck", "1 can (15 oz) chickpeas", "28-ounce can crushed tomatoes", "225g/8oz butter", "1 cup / 120g flour"
		const unitMatch = matchLeadingUnit(remainder, true, true);
		if (unitMatch) {
			if (PACKAGE_CONTAINER_UNITS.has(unitMatch.unit) && unitMatch.rest.startsWith('(')) {
				const postParen = /^\(([^()]{1,40})\)\s*(.+)$/.exec(unitMatch.rest);
				if (postParen) {
					const postSize = extractPackageSizeFromAnnotation(postParen[1]);
					if (postSize) {
						const sizedUnit = formatSizedContainerUnit(unitMatch.unit, postSize);
						const name = cleanIngredientName(postParen[2], unitMatch.rest);
						return {
							ingredient: {
								name,
								quantity,
								unit: sizedUnit
							},
							...(!positiveValid
								? { inferredNote: `Defaulted "${name}" quantity to ${quantity} ${sizedUnit}.` }
								: {})
						};
					}
				}
			}
			const cleanedRest = stripContainerWordAfterMeasuredUnit(unitMatch.unit, unitMatch.rest);
			const name = cleanIngredientName(
				cleanedRest,
				cleanedRest ? remainder : unitMatch.rest || 'Ingredient'
			);
			return {
				ingredient: {
					name,
					quantity,
					unit: unitMatch.unit.slice(0, 40)
				},
				...(!positiveValid
					? { inferredNote: `Defaulted "${name}" quantity to ${quantity} ${unitMatch.unit}.` }
					: {})
			};
		}

		const name = cleanIngredientName(remainder, decoded);
		const defaultUnit = toTaste ? 'pinch' : 'each';
		return {
			ingredient: {
				name,
				quantity,
				unit: defaultUnit
			},
			inferredNote: !positiveValid
				? `Defaulted "${name}" to ${quantity} ${defaultUnit}.`
				: `Defaulted "${name}" unit to "${defaultUnit}".`
		};
	}

	// Check leading unit word without number: e.g. "Pinch of nutmeg", "Sprig of rosemary"
	const unitOnlyMatch = matchLeadingUnit(normalized, false);
	if (
		unitOnlyMatch &&
		[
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
		].includes(unitOnlyMatch.unit)
	) {
		const name = cleanIngredientName(unitOnlyMatch.rest, decoded);
		return {
			ingredient: {
				name,
				quantity: 1,
				unit: unitOnlyMatch.unit.slice(0, 40)
			},
			inferredNote: `Defaulted "${name}" quantity to 1 ${unitOnlyMatch.unit}.`
		};
	}

	const name = cleanIngredientName(normalized, decoded);
	const defaultUnit = toTaste ? 'pinch' : 'each';
	return {
		ingredient: {
			name,
			quantity: 1,
			unit: defaultUnit
		},
		inferredNote: `Defaulted "${name}" to 1 ${defaultUnit} (no quantity or unit listed).`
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

export function parseRecipeServings(rawYield: string): { servings: number; inferred: boolean } {
	const cleaned = normalizeFractions(decodeRecipeText(rawYield)).replace(/\s+/g, ' ').trim();
	if (!cleaned) return { servings: DEFAULT_SERVINGS, inferred: true };

	const numToken =
		'(?:\\d+(?:\\s+|-)\\d+\\s*\\/\\s*\\d+|\\d+\\s*\\/\\s*\\d+|\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
	const rangeTail = `(?:\\s*(?:[-–—]|to|or)\\s*${numToken})?`;
	const servingAdj =
		'(?:(?:generous|small|large|medium|hearty|main|side|adult|individual|full|light|main-course|side-dish)\\s+)?';

	// Tier 1: Explicit serving phrases anywhere in multi-part or punctuated yields
	// e.g. "6 to 8 servings", "1 pan (Serves: 8)", "Servings: 4-6"
	const suffixServingRe = new RegExp(
		`\\b(${numToken})${rangeTail}\\s+${servingAdj}(?:servings?|portions?|people|persons|guests)\\b`,
		'i'
	);
	const prefixServingRe = new RegExp(
		`\\b(?:serves?|servings?)\\s*(?:[:=-]\\s*)?(?:about\\s+|approx\\.?\\s+|approximately\\s+)?(${numToken})${rangeTail}\\b`,
		'i'
	);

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

	const clauseRe = new RegExp(
		`^(?:makes?|yields?|produces?|for)?\\s*(?:[:=-]\\s*)?(?:about\\s+|approx\\.?\\s+|approximately\\s+)?(${numToken}|a|an)${rangeTail}(?:\\s+(dozen))?(?:\\s+([a-zA-Z][a-zA-Z\\s'-]{0,40}))?$`,
		'i'
	);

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

export function isSectionHeaderLine(line: string): boolean {
	const trimmed = decodeRecipeText(line).replace(/\s+/g, ' ').trim();
	if (!trimmed) return true;
	if (/^[-–—*=_\s#]+$/.test(trimmed)) return true;

	const withoutBullets = trimmed.replace(/^[•*▪◦\-–—]+\s*/, '').trim();
	if (!withoutBullets) return true;
	const withoutBulletPunct = withoutBullets.replace(/[.,;:]$/, '').trim();
	if (isBracketOnlySegment(trimmed) || isBracketOnlySegment(withoutBulletPunct)) return true;

	// Markdown headings without a leading quantity (e.g. "## Sauce", "### For the dressing")
	const mdHeading = /^#{1,6}\s+(.+)$/.exec(trimmed);
	if (mdHeading && !parseLeadingNumber(normalizeFractions(mdHeading[1]))) return true;

	// Rule-wrapped section headings (e.g. "-- Sauce --", "== Glaze ==")
	if (
		trimmed.length <= 80 &&
		(trimmed.startsWith('--') ||
			trimmed.startsWith('––') ||
			trimmed.startsWith('——') ||
			trimmed.startsWith('==')) &&
		(trimmed.endsWith('--') ||
			trimmed.endsWith('––') ||
			trimmed.endsWith('——') ||
			trimmed.endsWith('=='))
	) {
		let start = 0;
		let end = trimmed.length;
		while (start < end && '-–—='.includes(trimmed[start])) start += 1;
		while (end > start && '-–—='.includes(trimmed[end - 1])) end -= 1;
		const inner = trimmed.slice(start, end).trim();
		if (inner.length >= 2 && inner.length <= 50 && !/\d/.test(inner) && /\p{L}/u.test(inner)) {
			if (/^[\p{L}\s'’&-]+$/u.test(inner)) return true;
		}
	}

	const unwrapped = unwrapHeadingText(withoutBullets);
	if (/^(?:recipe\s+)?ingredients?$/i.test(unwrapped)) return true;

	// Standalone group labels ending with a colon (e.g. "Sauce:", "For the soup:", "Peanut Dressing:")
	const normalized = normalizeFractions(unwrapped);
	if (normalized.endsWith(':') && normalized.length <= 80) {
		const heading = normalized.slice(0, -1).trim();
		if (
			!heading ||
			heading.includes(':') ||
			heading.includes(',') ||
			/\d/.test(heading) ||
			!/\p{L}/u.test(heading) ||
			parseLeadingNumber(heading) ||
			/\bto\s+taste\b/i.test(heading)
		) {
			return false;
		}
		const articleMatch = /^(?:a|an)\s+(.+)$/i.exec(heading);
		if (articleMatch && matchLeadingUnit(articleMatch[1], false)) return false;
		const unitOnlyMatch = matchLeadingUnit(heading, false);
		if (
			unitOnlyMatch &&
			[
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
			].includes(unitOnlyMatch.unit)
		) {
			return false;
		}
		return true;
	}

	// Quantity-free section headings without a colon (e.g. "For the dressing", "For garnish", "To serve")
	if (
		/^(?:for\s+(?:the\s+|a\s+|an\s+)?[a-z][a-z\s'’&-]{1,50}|to\s+(?:serve|garnish|assemble|finish|coat|dust|top|decorate))$/i.test(
			withoutBullets
		)
	) {
		return true;
	}

	return false;
}

export function normalizeSteps(rawSteps: string[], maxSteps: number = 40): string[] {
	const expanded =
		rawSteps.length === 1 && /\r?\n/.test(rawSteps[0]) ? rawSteps[0].split(/\r?\n+/) : rawSteps;
	const cleaned = expanded
		.map((step) =>
			decodeRecipeText(step)
				.replace(/\s+/g, ' ')
				.trim()
				.replace(/^(?:step\s*\d+\s*[:.)\-–—]?|\(\d+\)|\d+\s*[:.)]|[•*▪◦\-–—]+)\s+/i, '')
				.trim()
				.slice(0, 10_000)
		)
		.filter(Boolean)
		.slice(0, maxSteps);
	return cleaned;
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
		return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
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
	const title = decodeRecipeText(source.title).replace(/\s+/g, ' ').trim().slice(0, 200);
	const description = decodeRecipeText(source.description)
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 10_000);
	const steps = normalizeSteps(source.steps);

	const nonHeaderLines = source.ingredients.filter((line) => !isSectionHeaderLine(line));
	const candidateLines = nonHeaderLines.length > 0 ? nonHeaderLines : source.ingredients;
	const parsedIngredients = candidateLines
		.map((line) => line.trim())
		.filter(Boolean)
		.slice(0, 60)
		.map((line) => parseRecipeIngredientLine(line));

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
	const { servings, inferred: inferredServings } = parseRecipeServings(source.yield);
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
		const ambiguousYieldNote =
			inferredServings && hasSourceNutrition
				? trimmedYield
					? `Skipped page nutrition because yield "${trimmedYield}" does not state a serving count; defaulted to 0 for review.`
					: `Skipped page nutrition because servings were not listed ${sourceLabel}; defaulted to 0 for review.`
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
		.slice(0, 200);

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

function isNotesOrNutritionHeading(line: string): boolean {
	const heading = unwrapHeadingText(line).replace(/:$/, '').trim().toLowerCase();
	return (
		heading === 'note' ||
		heading === 'notes' ||
		heading === 'tip' ||
		heading === 'tips' ||
		heading === "cook's notes" ||
		heading === 'cooks notes' ||
		heading === 'nutrition' ||
		heading === 'nutrition facts' ||
		heading === 'nutrition information'
	);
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

function consumeMetadataLine(line: string, meta: ExtractedTextMeta): boolean {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped || unwrapped.length > 240) return false;
	const sourceMatch = /^source(\s+url)?\s*:\s*(\S.*)$/i.exec(unwrapped);
	if (sourceMatch) {
		const urlOnlyLabel = Boolean(sourceMatch[1]);
		const rawVal = sourceMatch[2].trim();
		const directUrl = safeHttpsImage(rawVal);
		if (directUrl) {
			if (!meta.sourceUrl) meta.sourceUrl = directUrl;
			return true;
		}
		if (!urlOnlyLabel) {
			const nameAndUrl = /^(.+?)\s*\((\S+)\)$/.exec(rawVal);
			if (nameAndUrl) {
				const parenUrl = safeHttpsImage(nameAndUrl[2]);
				if (parenUrl) {
					if (!meta.sourceName) meta.sourceName = nameAndUrl[1].trim().slice(0, 200);
					if (!meta.sourceUrl) meta.sourceUrl = parenUrl;
					return true;
				}
			}
			if (!meta.sourceName) meta.sourceName = rawVal.slice(0, 200);
			return true;
		}
	}
	if (isStandaloneRecipeUrl(unwrapped)) {
		const candidate = safeHttpsImage(unwrapped);
		if (candidate && !meta.sourceUrl) meta.sourceUrl = candidate;
		return true;
	}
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

export function parseStructuredRecipeText(
	rawText: string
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
		if (!line) continue;
		if (isIngredientsSectionHeading(line)) hasIngredientsHeading = true;
		else if (isStepsSectionHeading(line)) hasStepsHeading = true;
	}

	const preambleLines: string[] = [];
	let ingredientLines: string[] = [];
	let stepLines: string[] = [];

	if (hasIngredientsHeading || hasStepsHeading) {
		let section: 'preamble' | 'ingredients' | 'steps' | 'notes' = 'preamble';
		for (const line of lines) {
			if (!line) continue;
			if (isIngredientsSectionHeading(line)) {
				section = 'ingredients';
				continue;
			}
			if (isStepsSectionHeading(line)) {
				section = 'steps';
				continue;
			}
			if (isNotesOrNutritionHeading(line)) {
				section = 'notes';
				continue;
			}
			if (consumeMetadataLine(line, meta)) continue;
			if (section === 'preamble') preambleLines.push(line);
			else if (section === 'ingredients') ingredientLines.push(line);
			else if (section === 'steps') stepLines.push(line);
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
		for (const line of lines) {
			if (!line) continue;
			if (isNotesOrNutritionHeading(line)) break;
			if (consumeMetadataLine(line, meta)) continue;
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

	const nonHeaderIngredientLines = ingredientLines.filter((line) => !isSectionHeaderLine(line));
	const colonFallbackLines =
		nonHeaderIngredientLines.length === 0 && hasIngredientsHeading && hasStepsHeading
			? ingredientLines.filter((line) => {
					const trimmed = line.trim();
					if (!trimmed || /^[-–—*=_\s]+$/.test(trimmed)) return false;
					const withoutBullet = trimmed
						.replace(/^[•*▪◦\-–—]+\s+/, '')
						.replace(/[.,;:]$/, '')
						.trim();
					if (isBracketOnlySegment(trimmed) || isBracketOnlySegment(withoutBullet)) return false;
					return !isIngredientsSectionHeading(trimmed);
				})
			: [];
	const filteredIngredientLines =
		nonHeaderIngredientLines.length > 0 ? nonHeaderIngredientLines : colonFallbackLines;
	const filteredStepLines = stepLines.filter(
		(line) => !isSectionHeaderLine(line) && !isStepsSectionHeading(line)
	);
	const normalizedSteps = normalizeSteps(filteredStepLines);
	if (filteredIngredientLines.length === 0 || normalizedSteps.length === 0) {
		return null;
	}

	const extraAssumptions: string[] = [];
	let title = preambleLines.length > 0 ? unwrapHeadingText(preambleLines[0]) : '';
	const descriptionLines = preambleLines.length > 1 ? preambleLines.slice(1) : [];
	if (!title) {
		title = 'Imported recipe';
		extraAssumptions.push(
			'Recipe title was not listed in the pasted text; defaulted to "Imported recipe".'
		);
	}
	const combinedSubMinutes = (meta.prepMinutes ?? 0) + (meta.cookMinutes ?? 0);
	const time =
		meta.totalMinutes > 0
			? meta.totalMinutes
			: combinedSubMinutes > 0
				? Math.min(100_000, combinedSubMinutes)
				: 0;

	return buildStructuredRecipeDraft(
		{
			title,
			description: descriptionLines.join(' '),
			image: '',
			yield: meta.yieldText,
			time,
			...(meta.prepMinutes !== undefined ? { prepTime: meta.prepMinutes } : {}),
			...(meta.cookMinutes !== undefined ? { cookTime: meta.cookMinutes } : {}),
			...(meta.difficulty ? { difficulty: meta.difficulty } : {}),
			...(meta.cuisine ? { cuisine: meta.cuisine } : {}),
			...(meta.sourceName ? { sourceName: meta.sourceName } : {}),
			...(meta.tags.length > 0 ? { tags: meta.tags } : {}),
			ingredients: filteredIngredientLines,
			steps: normalizedSteps
		},
		meta.sourceUrl,
		{
			provenance: 'manual',
			sourceLabel: 'in the pasted text',
			extraAssumptions
		}
	);
}

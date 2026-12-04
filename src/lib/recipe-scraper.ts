import { unitInfo } from './domain.ts';
import type { Recipe, RecipeIngredient } from './types.ts';

export type ScrapedRecipeMetadata = {
	title: string;
	description: string;
	image: string;
	yield: string;
	time: number;
	cuisine?: string;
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
	'⅛': '1/8',
	'⅜': '3/8',
	'⅝': '5/8',
	'⅞': '7/8'
};

const NAMED_HTML_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	ndash: '–',
	mdash: '—',
	lsquo: '‘',
	rsquo: '’',
	ldquo: '“',
	rdquo: '”',
	deg: '°',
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
	frac18: '⅛',
	frac38: '⅜',
	frac58: '⅝',
	frac78: '⅞'
};

/** Units mapped directly through domain.ts unitInfo plus normalized culinary containers. */
const KNOWN_UNIT_TOKENS: Record<string, string> = {
	// Mass (domain.ts)
	g: 'g',
	gr: 'g',
	gram: 'g',
	grams: 'g',
	kg: 'kg',
	kilo: 'kg',
	kilos: 'kg',
	kilogram: 'kg',
	kilograms: 'kg',
	mg: 'mg',
	milligram: 'mg',
	milligrams: 'mg',
	oz: 'oz',
	ounce: 'oz',
	ounces: 'oz',
	lb: 'lb',
	lbs: 'lb',
	pound: 'lb',
	pounds: 'lb',
	// Volume (domain.ts)
	ml: 'ml',
	milliliter: 'ml',
	milliliters: 'ml',
	millilitre: 'ml',
	millilitres: 'ml',
	l: 'l',
	liter: 'l',
	liters: 'l',
	litre: 'l',
	litres: 'l',
	tsp: 'tsp',
	tsps: 'tsp',
	teaspoon: 'tsp',
	teaspoons: 'tsp',
	tbsp: 'tbsp',
	tbs: 'tbsp',
	tbsps: 'tbsp',
	tablespoon: 'tbsp',
	tablespoons: 'tbsp',
	cup: 'cup',
	cups: 'cup',
	c: 'cup',
	'fl oz': 'fl oz',
	'fl. oz': 'fl oz',
	'fluid oz': 'fl oz',
	'fluid ounce': 'fl oz',
	'fluid ounces': 'fl oz',
	pt: 'pt',
	pint: 'pt',
	pints: 'pt',
	qt: 'qt',
	quart: 'qt',
	quarts: 'qt',
	gal: 'gal',
	gallon: 'gal',
	gallons: 'gal',
	// Count & count-scoped units (domain.ts)
	ea: 'each',
	each: 'each',
	piece: 'each',
	pieces: 'each',
	whole: 'each',
	small: 'each',
	medium: 'each',
	large: 'each',
	clove: 'clove',
	cloves: 'clove',
	head: 'head',
	heads: 'head',
	'small head': 'head',
	'medium head': 'head',
	'large head': 'head',
	slice: 'slice',
	slices: 'slice',
	can: 'can',
	cans: 'can',
	tin: 'can',
	tins: 'can',
	pinch: 'pinch',
	pinches: 'pinch',
	dash: 'dash',
	dashes: 'dash',
	// Common culinary package/bunch units
	bunch: 'bunch',
	bunches: 'bunch',
	sprig: 'sprig',
	sprigs: 'sprig',
	stalk: 'stalk',
	stalks: 'stalk',
	stick: 'stick',
	sticks: 'stick',
	pkg: 'package',
	pkgs: 'package',
	package: 'package',
	packages: 'package',
	packet: 'package',
	packets: 'package',
	jar: 'jar',
	jars: 'jar',
	bottle: 'bottle',
	bottles: 'bottle',
	bag: 'bag',
	bags: 'bag',
	box: 'box',
	boxes: 'box',
	handful: 'handful',
	handfuls: 'handful',
	leaf: 'leaf',
	leaves: 'leaf',
	fillet: 'fillet',
	fillets: 'fillet',
	sheet: 'sheet',
	sheets: 'sheet'
};

const TWO_WORD_UNITS = [
	'fl. oz',
	'fl oz',
	'fluid oz',
	'fluid ounce',
	'fluid ounces',
	'small head',
	'medium head',
	'large head'
];

const SIZE_ADJECTIVE_UNITS = new Set(['small', 'medium', 'large']);

const PACKAGE_MEASURE_UNITS = new Set(['g', 'kg', 'mg', 'oz', 'lb', 'ml', 'l', 'fl oz']);

const CONTAINER_UNITS = new Set(['can', 'jar', 'package', 'bottle', 'bag', 'box']);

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

export function decodeRecipeText(value: string): string {
	const withoutTags = value
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/?[a-z][a-z0-9:-]*(?:\s+[^<>]*)?>/gi, ' ');
	return withoutTags.replace(/&(#x[\da-f]+|#\d+|[a-z0-9]+);/gi, (full, rawEntity: string) => {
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
	const cleaned = token.toLowerCase().trim().replace(/\s+/g, ' ').replace(/\.$/, '');
	const mapped = KNOWN_UNIT_TOKENS[cleaned];
	if (!mapped) return undefined;
	return unitInfo(mapped).display;
}

function normalizeFractions(input: string): string {
	let result = input.replace(/\u2044/g, '/');
	for (const [glyph, ascii] of Object.entries(VULGAR_FRACTIONS)) {
		result = result
			.replace(new RegExp(`(\\d)\\s*${glyph}`, 'g'), `$1 ${ascii}`)
			.replace(new RegExp(glyph, 'g'), ascii);
	}
	return result;
}

function parseLeadingNumber(text: string): { value: number; rest: string } | undefined {
	const trimmed = text.trim().replace(/^(?:about|approx\.?|approximately)\s+(?=\d|\.)/i, '');

	const mixed = /^(\d+)(?:\s+|-)(?:(\d+)\s*\/\s*(\d+))(?=\s|[-–—]|[a-zA-Z(]|$)/.exec(trimmed);
	if (mixed) {
		const whole = Number(mixed[1]);
		const num = Number(mixed[2]);
		const den = Number(mixed[3]);
		if (den > 0 && num < den) {
			return {
				value: whole + num / den,
				rest: stripRangeContinuation(trimmed.slice(mixed[0].length))
			};
		}
	}

	const fraction = /^(\d+)\s*\/\s*(\d+)(?=\s|[-–—]|[a-zA-Z(]|$)/.exec(trimmed);
	if (fraction) {
		const num = Number(fraction[1]);
		const den = Number(fraction[2]);
		if (den > 0) {
			return {
				value: num / den,
				rest: stripRangeContinuation(trimmed.slice(fraction[0].length))
			};
		}
	}

	const decimalOrThousands =
		/^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+,\d{1,2}(?!\d)|\d+(?:\.\d+)?|\.\d+)(?=\s|[-–—]|[a-zA-Z(]|$)/.exec(
			trimmed
		);
	if (decimalOrThousands) {
		const raw = decimalOrThousands[0];
		const isDecimalComma = /^\d+,\d{1,2}$/.test(raw);
		const normalized = isDecimalComma ? raw.replace(',', '.') : raw.replace(/,/g, '');
		const value = Number(normalized);
		if (Number.isFinite(value)) {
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
		/^(?:\s*(?:[-–—]|to|or)\s*(?:\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?|\.\d+))(?=\s|[a-zA-Z(]|$)/i.exec(
			rest
		);
	return (rangeMatch ? rest.slice(rangeMatch[0].length) : rest).trim();
}

function matchLeadingUnit(
	text: string,
	allowAttachedUnit: boolean
): { unit: string; rest: string } | undefined {
	const trimmed = text.trim();
	if (!trimmed) return undefined;

	for (const phrase of TWO_WORD_UNITS) {
		const escaped = phrase.replace(/\./g, '\\.?').replace(/\s+/g, '\\s+');
		const regex = new RegExp(`^(${escaped})\\.?\\s+(.+)$`, 'i');
		const match = regex.exec(trimmed);
		if (match) {
			const unit = canonicalUnit(match[1]);
			const afterOf = stripLeadingOf(match[2]);
			if (unit && afterOf) return { unit, rest: afterOf };
		}
	}

	const singleMatch = /^([a-zA-Z]+)\.?\s+(.+)$/.exec(trimmed);
	if (singleMatch) {
		const rawToken = singleMatch[1].trim();
		const rawRemainder = singleMatch[2].trim();
		if (!allowAttachedUnit && rawToken.length === 1 && !/^(?:g|l)$/i.test(rawToken)) {
			if (rawToken.toLowerCase() !== 'c' || !/^c\./i.test(trimmed)) return undefined;
		}
		if (rawToken.toLowerCase() === 'c' && !/^c\./i.test(trimmed)) return undefined;
		if (SIZE_ADJECTIVE_UNITS.has(rawToken.toLowerCase())) {
			const nestedUnit = matchLeadingUnit(rawRemainder, false);
			if (nestedUnit) return nestedUnit;
		}
		const unit = canonicalUnit(rawToken);
		const afterOf = stripLeadingOf(rawRemainder);
		if (unit && afterOf) return { unit, rest: afterOf };
	}

	return undefined;
}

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
	const { text: withoutParens, notes: parenNotes } = extractParentheticalNotes(stripped);
	const baseText = withoutParens || stripped;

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

	const joinedNameCandidate = nameParts.join(', ');
	const { namePart, notePart: inlineSuffixNote } = splitTrailingInlineNote(joinedNameCandidate);
	const cleanedName = trimEdgePunctuation(namePart);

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

function matchInlinePackageSizeBeforeContainer(
	remainder: string
): { sizeNote: string; containerUnit: string; rest: string } | undefined {
	const sizeNumber = parseLeadingNumber(remainder);
	if (!sizeNumber || !(sizeNumber.value > 0) || !sizeNumber.rest) return undefined;
	let unitCandidate = sizeNumber.rest;
	while (
		unitCandidate.startsWith('-') ||
		unitCandidate.startsWith('–') ||
		unitCandidate.startsWith('—') ||
		unitCandidate.startsWith(' ')
	) {
		unitCandidate = unitCandidate.slice(1);
	}
	const measureMatch = matchLeadingUnit(unitCandidate, true);
	if (!measureMatch || !PACKAGE_MEASURE_UNITS.has(measureMatch.unit)) return undefined;
	const containerMatch = matchLeadingUnit(measureMatch.rest, false);
	if (!containerMatch || !CONTAINER_UNITS.has(containerMatch.unit)) return undefined;

	const rawSizeSlice = remainder.endsWith(measureMatch.rest)
		? remainder.slice(0, remainder.length - measureMatch.rest.length)
		: `${sizeNumber.value} ${measureMatch.unit}`;
	const sizeNote = trimEdgePunctuation(collapseWhitespace(rawSizeSlice));
	if (!sizeNote) return undefined;
	return {
		sizeNote,
		containerUnit: containerMatch.unit,
		rest: containerMatch.rest
	};
}

function clampPositiveQuantity(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 1;
	const clamped = Math.min(1_000_000, value);
	const rounded = Math.round(clamped * 1000) / 1000;
	return rounded > 0 ? rounded : Number(clamped.toFixed(6)) || 0.01;
}

export function parseRecipeIngredientLine(rawLine: string): ParsedIngredientLine {
	const decoded = stripLeadingBullets(collapseWhitespace(decodeRecipeText(rawLine)));
	const normalized = normalizeFractions(decoded);
	const toTaste = /\bto taste\b/i.test(decoded);

	// Check "a pinch of salt" / "an ounce of ..."
	const articleMatch = /^(?:a|an)\s+(.+)$/i.exec(normalized);
	if (articleMatch) {
		const unitMatch = matchLeadingUnit(articleMatch[1], false);
		if (unitMatch) {
			const details = extractIngredientDetails(unitMatch.rest, decoded);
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
		let quantity = clampPositiveQuantity(leadingNumber.value);
		let remainder = leadingNumber.rest;
		const leadingNotes: string[] = [];

		// Handle package-size or note parentheticals right after quantity:
		// e.g. "1 (15-ounce) can chickpeas" or "1 (14 oz) firm tofu"
		if (remainder.startsWith('(')) {
			const closeIdx = remainder.indexOf(')');
			if (closeIdx > 1 && closeIdx <= 120) {
				const parenInner = trimEdgePunctuation(collapseWhitespace(remainder.slice(1, closeIdx)));
				const afterParen = remainder.slice(closeIdx + 1).trim();
				if (parenInner && afterParen) {
					const afterParenUnit = matchLeadingUnit(afterParen, false);
					if (afterParenUnit) {
						const details = extractIngredientDetails(afterParenUnit.rest, afterParen, [parenInner]);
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
					const parenSize = parseLeadingNumber(parenInner);
					if (parenSize && parenSize.value > 0 && parenSize.rest) {
						const parenUnit = canonicalUnit(parenSize.rest.replace(/^[-\s]+/, ''));
						if (parenUnit && parenUnit !== 'each') {
							const details = extractIngredientDetails(afterParen, afterParen);
							quantity = clampPositiveQuantity(quantity * parenSize.value);
							return {
								ingredient: {
									name: details.name,
									quantity,
									unit: parenUnit.slice(0, 40),
									...(details.note ? { note: details.note } : {})
								}
							};
						}
					}
					leadingNotes.push(parenInner);
					remainder = afterParen;
				}
			}
		}

		// Handle inline package size before container unit: e.g. "1 15-ounce can black beans"
		const inlineContainer = matchInlinePackageSizeBeforeContainer(remainder);
		if (inlineContainer) {
			const details = extractIngredientDetails(inlineContainer.rest, remainder, [
				...leadingNotes,
				inlineContainer.sizeNote
			]);
			return {
				ingredient: {
					name: details.name,
					quantity,
					unit: inlineContainer.containerUnit.slice(0, 40),
					...(details.note ? { note: details.note } : {})
				},
				...(!positiveValid
					? {
							inferredNote: `Defaulted "${details.name}" quantity to ${quantity} ${inlineContainer.containerUnit}.`
						}
					: {})
			};
		}

		const unitMatch = matchLeadingUnit(remainder, true);
		if (unitMatch) {
			const details = extractIngredientDetails(unitMatch.rest, remainder || decoded, leadingNotes);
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

	// Check leading unit word without number: e.g. "Pinch of nutmeg", "Juice of 1 lemon" -> only known units
	const unitOnlyMatch = matchLeadingUnit(normalized, false);
	if (
		unitOnlyMatch &&
		[
			'pinch',
			'dash',
			'handful',
			'bunch',
			'sprig',
			'can',
			'clove',
			'head',
			'slice',
			'package'
		].includes(unitOnlyMatch.unit)
	) {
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

const YIELD_CONTAINER_OR_BATCH_UNITS = new Set([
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
	'pie',
	'pies',
	'tart',
	'tarts',
	'pizza',
	'pizzas',
	'quiche',
	'quiches',
	'cheesecake',
	'cheesecakes',
	'galette',
	'galettes',
	'bundt',
	'bundts'
]);

const YIELD_MEASUREMENT_UNIT =
	/^(?:g|grm|grams?|kg|kgm|kilos?|kilograms?|mg|mgm|milligrams?|ug|µg|μg|mc|mcg|micrograms?|oz|onz|ounces?|lb|lbs|lbr|pounds?|ml|mlt|millilit(?:er|re)s?|l|ltr|lit(?:er|re)s?|cl|clt|dl|dlt|tsp|g25|teaspoons?|tbsp|g24|tablespoons?|cups?|g21|fl\s*oz|oza|fluid\s+ounces?|pt|pti|pints?|qt|qti|quarts?|gal|gll|gallons?)$/i;

const YIELD_DIMENSION_UNIT = /^(?:inch(?:es)?|in|cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?)$/i;

function isNonPieceYieldUnit(rawUnit: string): boolean {
	const normalized = rawUnit
		.toLowerCase()
		.replace(/[.]+/g, '')
		.replace(/[-_]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!normalized) return true;
	if (YIELD_MEASUREMENT_UNIT.test(normalized) || YIELD_DIMENSION_UNIT.test(normalized)) {
		return true;
	}
	const words = normalized.split(' ');
	if (YIELD_MEASUREMENT_UNIT.test(words[0]) || YIELD_DIMENSION_UNIT.test(words[0])) {
		return true;
	}
	if (words.length >= 2 && YIELD_MEASUREMENT_UNIT.test(`${words[0]} ${words[1]}`)) {
		return true;
	}
	return words.some((word) => YIELD_CONTAINER_OR_BATCH_UNITS.has(word));
}

function clampParsedServings(rawValue: number): number | undefined {
	const parsed = Math.round(rawValue);
	if (!Number.isFinite(parsed) || parsed < 1) return undefined;
	return Math.min(10_000, parsed);
}

export function parseRecipeServings(rawYield: string): { servings: number; inferred: boolean } {
	const cleaned = decodeRecipeText(rawYield).trim();
	if (!cleaned) return { servings: DEFAULT_SERVINGS, inferred: true };

	const explicitMatch =
		/(\d+(?:\.\d+)?)\s*(?:[-–—to]+\s*\d+(?:\.\d+)?\s*)?(?:servings?|portions?|people|persons)\b/i.exec(
			cleaned
		) ?? /\bserves?\s*:?\s*(\d+(?:\.\d+)?)/i.exec(cleaned);
	if (explicitMatch?.[1]) {
		const explicitServings = clampParsedServings(Number(explicitMatch[1]));
		if (explicitServings !== undefined) {
			return { servings: explicitServings, inferred: false };
		}
	}

	const withoutDimensions = normalizeFractions(cleaned)
		.replace(
			/\(\s*\d+(?:\.\d+)?(?:\s*[x×]\s*\d+(?:\.\d+)?)?\s*(?:-|\s)?(?:inch(?:es)?|in\.?|cm|mm)\b[^()]*\)/gi,
			' '
		)
		.replace(
			/\b\d+(?:\.\d+)?(?:\s*[x×]\s*\d+(?:\.\d+)?)?\s*(?:-|\s)\s*(?:inch(?:es)?|in\b|cm\b|mm\b)\.?\s*(?=[a-z])/gi,
			''
		);

	const segments = withoutDimensions
		.split(
			/[,;()]|\s+\/\s+|(?<=[a-z])\s+(?:or|and)\s+(?=(?:about\s+|approx\.?\s+|approximately\s+)?\d)/i
		)
		.map((segment) =>
			segment
				.replace(/^(?:makes|yields?|yield|for)\s*:?\s*/i, '')
				.replace(/\s+/g, ' ')
				.trim()
		)
		.filter(Boolean);

	let bareServings: number | undefined;
	for (const segment of segments) {
		const leading = parseLeadingNumber(segment);
		if (!leading) continue;
		const rest = leading.rest.replace(/^[.,;:!?\-–—\s]+|[.,;:!?\-–—\s]+$/g, '').trim();
		if (!rest) {
			if (bareServings === undefined) {
				bareServings = clampParsedServings(leading.value);
			}
			continue;
		}
		if (!/[a-z]/i.test(rest) || isNonPieceYieldUnit(rest)) continue;
		const pieceServings = clampParsedServings(leading.value);
		if (pieceServings !== undefined) {
			return { servings: pieceServings, inferred: false };
		}
	}

	if (bareServings !== undefined) {
		return { servings: bareServings, inferred: false };
	}
	return { servings: DEFAULT_SERVINGS, inferred: true };
}

const SECTION_EXCLUDED_UNITS = new Set([
	'pinch',
	'dash',
	'handful',
	'bunch',
	'sprig',
	'can',
	'clove',
	'head',
	'slice',
	'package'
]);

function isDividerOnly(value: string): boolean {
	const dividers = '-–—*=_ ';
	for (let i = 0; i < value.length; i += 1) {
		if (!dividers.includes(value[i])) return false;
	}
	return true;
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

export function classifyIngredientSourceLine(
	rawLine: string
):
	| { kind: 'skip' }
	| { kind: 'section'; section: string; fallbackLine: string }
	| { kind: 'ingredient'; line: string } {
	const decoded = collapseWhitespace(decodeRecipeText(rawLine));
	if (!decoded || isDividerOnly(decoded)) return { kind: 'skip' };
	const stripped = stripLeadingBullets(decoded);
	if (!stripped || isDividerOnly(stripped)) return { kind: 'skip' };
	if (stripped.endsWith(':')) {
		const candidate = trimEdgePunctuation(stripped.slice(0, -1));
		const normalizedHeading = collapseWhitespace(normalizeFractions(stripped.slice(0, -1)));
		if (
			candidate.length >= 1 &&
			candidate.length <= MAX_SECTION_CHARS &&
			!candidate.includes(':') &&
			/\p{L}/u.test(candidate) &&
			!containsDigit(normalizedHeading) &&
			!/\bto taste\b/i.test(normalizedHeading) &&
			!isLeadingUnitIngredientHeading(normalizedHeading)
		) {
			return { kind: 'section', section: candidate, fallbackLine: stripped };
		}
	}
	return { kind: 'ingredient', line: stripped };
}

function normalizeStepsAndSections(
	rawSteps: string[],
	rawSections?: string[]
): { steps: string[]; stepSections?: string[] } {
	const shouldExpandSingle = rawSteps.length === 1 && rawSteps[0].includes('\n');
	const expandedSteps = shouldExpandSingle ? rawSteps[0].split(/\n+/) : rawSteps;
	const singleSection =
		shouldExpandSingle && rawSections?.[0]
			? collapseWhitespace(decodeRecipeText(rawSections[0])).slice(0, MAX_SECTION_CHARS)
			: '';

	const steps: string[] = [];
	const stepSections: string[] = [];
	for (let i = 0; i < expandedSteps.length && steps.length < 40; i += 1) {
		const cleanedStep = collapseWhitespace(decodeRecipeText(expandedSteps[i]))
			.replace(/^(?:step\s*\d+\s*[:.)-]|\d+\s*[.)])\s+/i, '')
			.trim()
			.slice(0, 10_000);
		if (!cleanedStep) continue;
		steps.push(cleanedStep);
		const sectionCandidate = shouldExpandSingle
			? singleSection
			: rawSections && typeof rawSections[i] === 'string'
				? trimEdgePunctuation(collapseWhitespace(decodeRecipeText(rawSections[i]))).slice(
						0,
						MAX_SECTION_CHARS
					)
				: '';
		stepSections.push(sectionCandidate);
	}

	return {
		steps,
		...(stepSections.some(Boolean) ? { stepSections } : {})
	};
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
	sourceUrl: string
): { recipe: Recipe; assumptions: string[] } {
	const title = decodeRecipeText(source.title).replace(/\s+/g, ' ').trim().slice(0, 200);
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

	const notes: string[] = [];

	const rawTime = Number.isFinite(source.time) ? Math.round(source.time) : 0;
	const time = rawTime > 0 ? Math.min(100_000, rawTime) : DEFAULT_TIME_MINUTES;
	if (rawTime <= 0) {
		notes.push(
			`Cooking time was not listed on the page; defaulted to ${DEFAULT_TIME_MINUTES} minutes.`
		);
	}

	const { servings, inferred: inferredServings } = parseRecipeServings(source.yield);
	if (inferredServings) {
		notes.push(`Servings were not listed on the page; defaulted to ${DEFAULT_SERVINGS} servings.`);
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
					: 'Skipped page nutrition because servings were not listed on the page; defaulted to 0 for review.'
				: undefined;
		notes.push(
			source.nutritionNote ??
				ambiguousYieldNote ??
				'Per-serving nutrition was not listed on the page; values defaulted to 0 for review.'
		);
	} else if (providedNutritionCount < NUTRITION_KEYS.length) {
		notes.push('Some nutrition fields were not listed on the page and defaulted to 0.');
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
	const difficulty = inferDifficulty(time, steps.length, ingredients.length);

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
			saved: false,
			provenance: 'web-import'
		},
		assumptions
	};
}

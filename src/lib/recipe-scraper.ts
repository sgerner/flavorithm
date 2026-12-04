import {
	extractTrailingCategoryBracket,
	isBracketOnlySegment,
	parseIngredientLine,
	unitInfo
} from './domain.ts';
import type { Recipe, RecipeIngredient } from './types.ts';

export type ScrapedRecipeMetadata = {
	title: string;
	description: string;
	image: string;
	yield: string;
	time: number;
	difficulty?: string;
	cuisine?: string;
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

const TRAILING_PREP_PATTERN =
	/,\s*(?:(?:finely|roughly|coarsely|thinly|thickly|freshly|lightly|well)\s+)?(?:chopped|diced|minced|sliced|grated|shredded|crushed|peeled|seeded|cored|halved|quartered|cubed|julienned|torn|trimmed|rinsed|drained|drained and rinsed|rinsed and drained|melted|softened|beaten|whisked|sifted|toasted|roasted|warmed|cooled|chilled|thawed|divided|optional|to taste|as needed|for serving|for garnish|for drizzling|for dusting|for greasing|room temperature|at room temperature|plus more\b[^,]*).*$/i;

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

const QUANTITY_SENTINEL = '__qty__';

function normalizeFractions(input: string): string {
	let out = '';
	for (let i = 0; i < input.length; i += 1) {
		const ch = input[i];
		if (ch === '\u2044') {
			out += '/';
			continue;
		}
		const ascii = VULGAR_FRACTIONS[ch];
		if (ascii !== undefined) {
			let prevIdx = out.length - 1;
			while (prevIdx >= 0 && (out[prevIdx] === ' ' || out[prevIdx] === '\t')) {
				prevIdx -= 1;
			}
			if (prevIdx >= 0) {
				const prevCode = out.charCodeAt(prevIdx);
				if (prevCode >= 48 && prevCode <= 57) {
					out = `${out.slice(0, prevIdx + 1)} ${ascii}`;
					continue;
				}
			}
			out += ascii;
			continue;
		}
		out += ch;
	}
	return out;
}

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

	const mixed = /^(\d+)(?:\s+|-)(?:(\d+)\s*\/\s*(\d+))(?=\s|[-–—]|[a-zA-Z(]|$)/.exec(trimmed);
	if (mixed) {
		const num = Number(mixed[2]);
		const den = Number(mixed[3]);
		if (den > 0 && num < den) {
			const value = evaluateQuantityToken(mixed[0]);
			if (value !== undefined) {
				return {
					value,
					rest: stripRangeContinuation(trimmed.slice(mixed[0].length))
				};
			}
		}
	}

	const fraction = /^(\d+)\s*\/\s*(\d+)(?=\s|[-–—]|[a-zA-Z(]|$)/.exec(trimmed);
	if (fraction) {
		const num = Number(fraction[1]);
		const den = Number(fraction[2]);
		if (den > 0) {
			if (num === 0) {
				return {
					value: 0,
					rest: stripRangeContinuation(trimmed.slice(fraction[0].length))
				};
			}
			const value = evaluateQuantityToken(fraction[0]);
			if (value !== undefined) {
				return {
					value,
					rest: stripRangeContinuation(trimmed.slice(fraction[0].length))
				};
			}
		}
	}

	const decimalOrThousands =
		/^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+,\d{1,2}(?!\d)|\d+(?:\.\d+)?|\.\d+)(?=\s|[-–—]|[a-zA-Z(]|$)/.exec(
			trimmed
		);
	if (decimalOrThousands) {
		const raw = decimalOrThousands[0];
		const isDecimalComma = /^\d+,\d{1,2}$/.test(raw);
		const normalized = isDecimalComma ? raw.replace(',', '.') : raw;
		const bareDigits = normalized.replace(/,/g, '');
		if (/^(?:0+(?:\.0+)?|\.0+)$/.test(bareDigits)) {
			return {
				value: 0,
				rest: stripRangeContinuation(trimmed.slice(raw.length))
			};
		}
		const value = evaluateQuantityToken(normalized);
		if (value !== undefined) {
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

function stripLeadingOf(value: string): string {
	return value
		.trim()
		.replace(/^of\s+/i, '')
		.trim();
}

function cleanIngredientName(raw: string, fallback: string): string {
	let cleaned = stripLeadingOf(raw).replace(/\s+/g, ' ').trim();

	// Remove parenthetical notes when doing so preserves a meaningful name.
	const withoutParens = cleaned
		.replace(/\([^()]*\)/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (withoutParens) cleaned = withoutParens;

	const withoutPrep = cleaned.replace(TRAILING_PREP_PATTERN, '').trim();
	if (withoutPrep) cleaned = withoutPrep;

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
			const name = cleanIngredientName(unitMatch.rest, decoded);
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
		let quantity = clampPositiveQuantity(leadingNumber.value);
		let remainder = leadingNumber.rest;

		// Handle package-size parentheticals right after quantity: e.g. "1 (15-ounce) can chickpeas" or "1 (14 oz) firm tofu"
		const parenMatch = /^\(([^()]{1,40})\)\s*(.+)$/.exec(remainder);
		if (parenMatch) {
			const afterParen = parenMatch[2].trim();
			const afterParenUnit = matchLeadingUnit(afterParen, false);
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
			const parenSize = parseLeadingNumber(parenMatch[1]);
			if (parenSize && parenSize.value > 0 && parenSize.rest) {
				const parenUnit = canonicalUnit(parenSize.rest.replace(/^[-\s]+/, ''));
				if (parenUnit && parenUnit !== 'each') {
					const name = cleanIngredientName(afterParen, afterParen);
					quantity = clampPositiveQuantity(quantity * parenSize.value);
					return {
						ingredient: {
							name,
							quantity,
							unit: parenUnit.slice(0, 40)
						}
					};
				}
			}
			remainder = afterParen;
		}

		// Handle hyphenated package size before container unit: e.g. "1 15-oz can black beans"
		const hyphenSizeContainer =
			/^(?:\d+(?:\.\d+)?)\s*-?\s*(?:oz|ounce|ounces|g|gram|grams|ml)\.?\s+(.+)$/i.exec(remainder);
		if (hyphenSizeContainer) {
			const containerUnit = matchLeadingUnit(hyphenSizeContainer[1], false);
			if (containerUnit) {
				const name = cleanIngredientName(containerUnit.rest, hyphenSizeContainer[1]);
				return {
					ingredient: {
						name,
						quantity,
						unit: containerUnit.unit.slice(0, 40)
					}
				};
			}
		}

		const unitMatch = matchLeadingUnit(remainder, true);
		if (unitMatch) {
			const name = cleanIngredientName(unitMatch.rest, remainder || decoded);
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

export function isSectionHeaderLine(line: string): boolean {
	const trimmed = decodeRecipeText(line).replace(/\s+/g, ' ').trim();
	if (!trimmed) return true;
	const withoutBullet = trimmed
		.replace(/^[•*▪◦\-–—]+\s+/, '')
		.replace(/[.,;:]$/, '')
		.trim();
	if (isBracketOnlySegment(trimmed) || isBracketOnlySegment(withoutBullet)) return true;
	if (/^[-–—*=_\s]+$/.test(trimmed)) return true;
	if (/^#{1,6}\s+\S/.test(trimmed)) return true;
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
	const unwrapped = unwrapHeadingText(trimmed);
	if (/^(?:recipe\s+)?ingredients?$/i.test(unwrapped)) return true;
	const normalized = normalizeFractions(unwrapped);
	if (!normalized.endsWith(':') || normalized.length > 80) return false;
	const heading = normalized.slice(0, -1).trim();
	if (!heading || heading.includes(':') || /\d/.test(heading) || !/\p{L}/u.test(heading)) {
		return false;
	}
	if (/\bto\s+taste\b/i.test(heading)) return false;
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
			'can',
			'clove',
			'head',
			'slice',
			'package'
		].includes(unitOnlyMatch.unit)
	) {
		return false;
	}
	return true;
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

	const rawTime = Number.isFinite(source.time) ? Math.round(source.time) : 0;
	const time = rawTime > 0 ? Math.min(100_000, rawTime) : DEFAULT_TIME_MINUTES;
	if (rawTime <= 0) {
		notes.push(
			`Cooking time was not listed ${sourceLabel}; defaulted to ${DEFAULT_TIME_MINUTES} minutes.`
		);
	}

	const { servings, inferred: inferredServings } = parseRecipeServings(source.yield);
	if (inferredServings) {
		notes.push(
			`Servings were not listed ${sourceLabel}; defaulted to ${DEFAULT_SERVINGS} servings.`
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
	const difficulty =
		decodeRecipeText(source.difficulty ?? '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 80) || inferDifficulty(time, steps.length, ingredients.length);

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
			nutrition,
			...(nutritionStale ? { nutritionStale: true } : {}),
			...(sourceUrl ? { source: sourceUrl } : {}),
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

function parseDurationMinutes(value: string): number {
	const trimmed = value.trim().slice(0, 120);
	if (!trimmed) return 0;
	let total = 0;
	const hourMatch = /(?<!\d)(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr|h)\b/i.exec(trimmed);
	if (hourMatch) {
		const hours = Number(hourMatch[1]);
		if (Number.isFinite(hours) && hours > 0) total += hours * 60;
	}
	const minMatch = /(?<!\d)(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|min|m)\b/i.exec(trimmed);
	if (minMatch) {
		const mins = Number(minMatch[1]);
		if (Number.isFinite(mins) && mins > 0) total += mins;
	}
	return total > 0 ? Math.min(100_000, Math.round(total)) : 0;
}

type ExtractedTextMeta = {
	yieldText: string;
	totalMinutes: number;
	prepMinutes: number;
	cookMinutes: number;
	difficulty: string;
	cuisine: string;
	tags: string[];
	sourceUrl: string;
};

const BARE_DIFFICULTY_PATTERN = /^(?:easy|medium|hard|beginner|intermediate|advanced)$/i;
const LEADING_STEP_VERB_PATTERN =
	/^(?:whisk|mix|stir|bake|cook|heat|add|combine|pour|preheat|season|bring|simmer|boil|roast|fry|saute|sauté|chop|slice|dice|mince|fold|beat|toss|serve|let|set|place|transfer|remove|drain|rinse)\b/i;

function consumeMetadataLine(line: string, meta: ExtractedTextMeta): boolean {
	const unwrapped = unwrapHeadingText(line);
	if (!unwrapped || unwrapped.length > 240) return false;
	const sourceMatch = /^source(?:\s+url)?\s*:\s*(\S+)$/i.exec(unwrapped);
	if (sourceMatch) {
		const candidate = safeHttpsImage(sourceMatch[1]);
		if (candidate && !meta.sourceUrl) meta.sourceUrl = candidate;
		return true;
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
	let stagedPrepMinutes = 0;
	let stagedCookMinutes = 0;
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
			const mins = parseDurationMinutes(prepMatch[1]);
			if (mins > 0) {
				stagedPrepMinutes += mins;
				hasTimeOrYield = true;
				matchedCount += 1;
				continue;
			}
		}
		const cookMatch = /^cook(?:\s+time)?(?:\s*[:\-–—]\s*|\s+)(\S.*)$/i.exec(segment);
		if (cookMatch) {
			const mins = parseDurationMinutes(cookMatch[1]);
			if (mins > 0) {
				stagedCookMinutes += mins;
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
	if (stagedPrepMinutes > 0) meta.prepMinutes += stagedPrepMinutes;
	if (stagedCookMinutes > 0) meta.cookMinutes += stagedCookMinutes;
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
		prepMinutes: 0,
		cookMinutes: 0,
		difficulty: '',
		cuisine: '',
		tags: [],
		sourceUrl: ''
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
	const time =
		meta.totalMinutes > 0
			? meta.totalMinutes
			: meta.prepMinutes + meta.cookMinutes > 0
				? Math.min(100_000, meta.prepMinutes + meta.cookMinutes)
				: 0;

	return buildStructuredRecipeDraft(
		{
			title,
			description: descriptionLines.join(' '),
			image: '',
			yield: meta.yieldText,
			time,
			...(meta.difficulty ? { difficulty: meta.difficulty } : {}),
			...(meta.cuisine ? { cuisine: meta.cuisine } : {}),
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

import { lookupUnitInfo, unitInfo } from './domain.ts';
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

const CAN_CONTAINER_UNITS = new Set(['can']);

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

export function isStandaloneRecipeUrl(value: string): boolean {
	return /^https?:\/\/[^\s]+$/i.test(value.trim());
}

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

function parseLeadingNumber(text: string): { value: number; rest: string } | undefined {
	const trimmed = text.trim().replace(/^(?:about|approx\.?|approximately)\s+(?=\d|\.)/i, '');

	const mixed = /^(\d+)(?:\s+|-)(?:(\d+)\s*\/\s*(\d+))(?=\s|[-–—/]|[a-zA-Z(]|$)/.exec(trimmed);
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

	const fraction = /^(\d+)\s*\/\s*(\d+)(?=\s|[-–—/]|[a-zA-Z(]|$)/.exec(trimmed);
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
		/^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+,\d{1,2}(?!\d)|\d+(?:\.\d+)?|\.\d+)(?=\s|[-–—/]|[a-zA-Z(]|$)/.exec(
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
	const withoutParens = cleaned
		.replace(/\([^()]*\)/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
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
	const rounded = Math.round(clamped * 1000) / 1000;
	return rounded > 0 ? rounded : Number(clamped.toFixed(6)) || 0.01;
}

export function parseRecipeIngredientLine(rawLine: string): ParsedIngredientLine {
	const decoded = decodeRecipeText(rawLine)
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[•*▪◦\-–—]+\s*/, '')
		.trim();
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
		// e.g. "1 (15-ounce) can chickpeas" -> 1 can; "1 (14-ounce) package firm tofu" -> 14 oz; "1 (14 oz) firm tofu" -> 14 oz
		const parenMatch = /^\(([^()]{1,40})\)\s*(.*)$/.exec(remainder);
		if (parenMatch) {
			const afterParen = parenMatch[2].trim();
			const afterParenUnit = afterParen ? matchLeadingUnit(afterParen, false) : undefined;
			const parenSize = parseExplicitMeasurement(parenMatch[1]);

			if (afterParenUnit && CAN_CONTAINER_UNITS.has(afterParenUnit.unit)) {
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
		// e.g. "1 15-oz can black beans" -> 1 can; "1 14-ounce package firm tofu" -> 14 oz; "2 4-oz sticks butter" -> 8 oz
		const adjacentSize = parseLeadingNumber(remainder);
		if (adjacentSize && adjacentSize.value > 0 && adjacentSize.rest) {
			const adjacentUnit = matchLeadingUnit(adjacentSize.rest, true, true);
			if (adjacentUnit && isMassOrVolumeUnit(adjacentUnit.unit)) {
				const containerUnit = adjacentUnit.rest
					? matchLeadingUnit(adjacentUnit.rest, false)
					: undefined;
				if (containerUnit && CAN_CONTAINER_UNITS.has(containerUnit.unit)) {
					const name = cleanIngredientName(containerUnit.rest, adjacentUnit.rest);
					return {
						ingredient: {
							name,
							quantity,
							unit: containerUnit.unit.slice(0, 40)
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

		// 4. Standard / hyphenated / slash / standalone-weighted-container units:
		// e.g. "2-pound beef chuck", "28-ounce can crushed tomatoes", "225g/8oz butter", "1 cup / 120g flour"
		const unitMatch = matchLeadingUnit(remainder, true, true);
		if (unitMatch) {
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

	// Markdown headings without a leading quantity (e.g. "## Sauce", "### For the dressing")
	const mdHeading = /^#{1,6}\s+(.+)$/.exec(trimmed);
	if (mdHeading && !parseLeadingNumber(normalizeFractions(mdHeading[1]))) return true;

	const withoutBullets = trimmed.replace(/^[•*▪◦\-–—]+\s*/, '').trim();
	if (!withoutBullets) return true;

	// Standalone group labels ending with a colon (e.g. "Sauce:", "For the soup:", "Peanut Dressing:")
	const normalized = normalizeFractions(withoutBullets);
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

function normalizeSteps(rawSteps: string[]): string[] {
	const expanded =
		rawSteps.length === 1 && rawSteps[0].includes('\n') ? rawSteps[0].split(/\n+/) : rawSteps;
	const cleaned = expanded
		.map((step) =>
			decodeRecipeText(step)
				.replace(/\s+/g, ' ')
				.trim()
				.replace(/^(?:step\s*\d+\s*[:.)-]|\d+\s*[.)])\s+/i, '')
				.trim()
				.slice(0, 10_000)
		)
		.filter(Boolean)
		.slice(0, 40);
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
	sourceUrl: string
): { recipe: Recipe; assumptions: string[] } {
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

	const notes: string[] = [];

	const rawTime = Number.isFinite(source.time) ? Math.round(source.time) : 0;
	const time = rawTime > 0 ? Math.min(100_000, rawTime) : DEFAULT_TIME_MINUTES;
	if (rawTime <= 0) {
		notes.push(
			`Cooking time was not listed on the page; defaulted to ${DEFAULT_TIME_MINUTES} minutes.`
		);
	}

	const cleanedYield = decodeRecipeText(source.yield).replace(/\s+/g, ' ').trim();
	const { servings, inferred: inferredServings } = parseRecipeServings(source.yield);
	if (inferredServings) {
		notes.push(
			cleanedYield
				? `Servings were not listed for yield "${cleanedYield.slice(0, 80)}"; defaulted to ${DEFAULT_SERVINGS} servings.`
				: `Servings were not listed on the page; defaulted to ${DEFAULT_SERVINGS} servings.`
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
			nutrition,
			...(nutritionStale ? { nutritionStale: true } : {}),
			...(sourceUrl ? { source: sourceUrl } : {}),
			saved: false,
			provenance: 'web-import'
		},
		assumptions
	};
}

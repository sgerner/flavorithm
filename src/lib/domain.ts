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

addUnits('mass', 'metric', 1, 'g', ['g', 'gram', 'grams']);
addUnits('mass', 'metric', 1000, 'kg', ['kg', 'kilogram', 'kilograms']);
addUnits('mass', 'metric', 0.001, 'mg', ['mg', 'milligram', 'milligrams']);
addUnits('mass', 'customary', 28.349523125, 'oz', ['oz', 'ounce', 'ounces']);
addUnits('mass', 'customary', 453.59237, 'lb', ['lb', 'lbs', 'pound', 'pounds']);
const TSP_ML = 4.928921594;

addUnits('volume', 'metric', 1, 'ml', [
	'ml',
	'milliliter',
	'milliliters',
	'millilitre',
	'millilitres'
]);
addUnits('volume', 'metric', 1000, 'l', ['l', 'liter', 'liters', 'litre', 'litres']);
addUnits('volume', 'customary', TSP_ML, 'tsp', ['tsp', 'teaspoon', 'teaspoons']);
addUnits('volume', 'customary', 14.78676478, 'tbsp', ['tbsp', 'tablespoon', 'tablespoons']);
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
addUnits('count:clove', 'count', 1, 'clove', ['clove', 'cloves']);
addUnits('count:head', 'count', 1, 'head', [
	'head',
	'heads',
	'small head',
	'medium head',
	'large head'
]);
addUnits('count:slice', 'count', 1, 'slice', ['slice', 'slices']);
addUnits('count:can', 'count', 1, 'can', ['can', 'cans']);
addUnits('volume', 'count', TSP_ML / 16, 'pinch', ['pinch', 'pinches']);
addUnits('volume', 'count', TSP_ML / 8, 'dash', ['dash', 'dashes']);

const sortedUnitAliases = Object.keys(unitAliases).sort((a, b) => b.length - a.length);

const unicodeFractions: Record<string, number> = {
	'¼': 1 / 4,
	'½': 1 / 2,
	'¾': 3 / 4,
	'⅐': 1 / 7,
	'⅑': 1 / 9,
	'⅒': 1 / 10,
	'⅓': 1 / 3,
	'⅔': 2 / 3,
	'⅕': 1 / 5,
	'⅖': 2 / 5,
	'⅗': 3 / 5,
	'⅘': 4 / 5,
	'⅙': 1 / 6,
	'⅚': 5 / 6,
	'⅛': 1 / 8,
	'⅜': 3 / 8,
	'⅝': 5 / 8,
	'⅞': 7 / 8
};

export type ParsedIngredient = {
	name: string;
	quantity: number;
	unit: string;
	category: string;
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
	potatoes: 'potato',
	'boneless chicken thighs': 'chicken thigh',
	'chicken thighs': 'chicken thigh',
	'fresh parsley': 'parsley',
	'fresh rosemary': 'rosemary',
	'fresh thyme': 'thyme',
	'fresh mint': 'mint',
	'fresh dill': 'dill',
	'extra virgin olive oil': 'olive oil',
	'extra-virgin olive oil': 'olive oil',
	'plain greek yogurt': 'greek yogurt',
	'plain greek yoghurt': 'greek yogurt',
	'roma tomatoes': 'tomato',
	tomatoes: 'tomato',
	'baby spinach': 'spinach',
	'boneless skinless chicken breast': 'chicken breast',
	'boneless chicken breast': 'chicken breast',
	'persian cucumber': 'cucumber',
	'persian cucumbers': 'cucumber',
	'unsalted butter': 'butter',
	'salted butter': 'butter',
	'melted butter': 'butter',
	'softened butter': 'butter',
	'cold butter': 'butter',
	'chilled butter': 'butter',
	'room temperature butter': 'butter',
	'room-temperature butter': 'butter',
	'melted unsalted butter': 'butter',
	'unsalted melted butter': 'butter',
	'softened unsalted butter': 'butter',
	'all-purpose flour': 'flour',
	'all purpose flour': 'flour',
	'plain flour': 'flour',
	'unbleached flour': 'flour',
	'unbleached all-purpose flour': 'flour',
	'unbleached all purpose flour': 'flour',
	'kosher salt': 'salt',
	'sea salt': 'salt',
	'fine sea salt': 'salt',
	'flaky sea salt': 'salt',
	'flaky salt': 'salt',
	'coarse salt': 'salt',
	'coarse kosher salt': 'salt',
	'fine salt': 'salt',
	'table salt': 'salt',
	'iodized salt': 'salt',
	'cooking salt': 'salt'
};

const singulars: Record<string, string> = {
	apples: 'apple',
	avocados: 'avocado',
	beans: 'bean',
	'broccoli florets': 'broccoli floret',
	carrots: 'carrot',
	cucumbers: 'cucumber',
	eggs: 'egg',
	lemons: 'lemon',
	limes: 'lime',
	onions: 'onion',
	potatoes: 'potato',
	tomatoes: 'tomato'
};

function cleanText(value: string): string {
	return value
		.toLowerCase()
		.trim()
		.replace(/\s+/g, ' ')
		.replace(/[.,;:]$/, '');
}

export function normalizeName(name: string): string {
	const cleaned = cleanText(name);
	return ingredientAliases[cleaned] ?? singulars[cleaned] ?? cleaned;
}

export function unitInfo(unit: string): UnitInfo {
	const cleaned = cleanText(unit);
	return (
		unitAliases[cleaned] ?? {
			dimension: `unit:${cleaned}`,
			factor: 1,
			display: cleaned || 'each',
			system: 'custom'
		}
	);
}

const QUALIFIER_PHRASE_SOURCE =
	'(?:a pinch to taste|pinches to taste|pinch to taste|to taste|to serve|to garnish|as needed|if needed|as desired|if desired|optional|for (?:the )?(?:serving|garnish|garnishing|(?:pan[- ]|deep[- ]|shallow[- ])?frying|pan|greasing|buttering|oiling|dusting|flouring|brushing|topping|drizzling|coating|searing|dipping|finishing))';

const STANDALONE_QUALIFIER_RE = new RegExp(
	`^(?:plus more(?: ${QUALIFIER_PHRASE_SOURCE})?|${QUALIFIER_PHRASE_SOURCE})$`,
	'i'
);

const TRAILING_QUALIFIER_RE = new RegExp(
	`(?:[,;:\\-–—] ?| )(plus more(?: ${QUALIFIER_PHRASE_SOURCE})?|${QUALIFIER_PHRASE_SOURCE})$`,
	'i'
);

export function isQualifierUnit(unit: string): boolean {
	let cleaned = cleanText(unit);
	if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
		cleaned = cleanText(cleaned.slice(1, -1));
	}
	return Boolean(cleaned) && STANDALONE_QUALIFIER_RE.test(cleaned);
}

export function extractIngredientQualifier(value: string): { name: string; qualifier?: string } {
	let working = value.replace(/\s+/g, ' ').trim();
	working = working.replace(/^[,\-–—:;.\s]+|[,\-–—:;.\s]+$/g, '').trim();
	if (!working) return { name: '' };

	let qualifier: string | undefined;
	for (let pass = 0; pass < 4; pass++) {
		if (working.endsWith(')')) {
			const open = working.lastIndexOf('(');
			if (open > 0) {
				const inside = working
					.slice(open + 1, -1)
					.replace(/\s+/g, ' ')
					.trim();
				if (isQualifierUnit(inside)) {
					const candidate = working
						.slice(0, open)
						.replace(/[,\-–—:;.\s]+$/, '')
						.trim();
					if (candidate) {
						qualifier ??= inside;
						working = candidate;
						continue;
					}
				}
			}
		}

		const match = TRAILING_QUALIFIER_RE.exec(working);
		if (!match) break;
		const candidate = working
			.slice(0, match.index)
			.replace(/[,\-–—:;.\s]+$/, '')
			.trim();
		if (!candidate) break;
		qualifier ??= match[1].trim();
		working = candidate;
	}

	return qualifier ? { name: working, qualifier } : { name: working };
}

export function stripIngredientQualifiers(value: string): string {
	return extractIngredientQualifier(value).name;
}

const NON_DAIRY_BUTTER_RE =
	/\b(?:peanut|almond|cashew|sunflower|hazelnut|pistachio|macadamia|walnut|pecan|nut|seed|apple|pumpkin|maple|cookie|cocoa|shea) butter\b/;
const COUNTABLE_COMPOUND_RE =
	/\b(?:tortillas?|wraps?|pitas?|naan|breads?|toasts?|rolls?|buns?|bagels?|crackers?|chips|cookies?|biscuits?|cakes?|muffins?|lettuces?|beans?|peas|olives|wedges|slices|leaves|sprigs|stalks|spears|florets|heads|halves|quarters|fillets?|steaks?|chops?|breasts?|thighs?|drumsticks?|wings?|eggs)\b|\begg\b(?! wash)/;
const FRESH_GARNISH_RE =
	/\b(?:parsley|cilantro|basil|mint|dill|chives|scallions?|green onions?|lemons?|limes?|avocados?)\b|\bfresh coriander\b/;
const VEGETABLE_PEPPER_RE =
	/\b(?:bell|sweet|jalapeno|jalapeño|serrano|poblano|anaheim|habanero|banana|cherry|padron|padrón|shishito|cubanelle|fresno|thai|green|yellow|orange|roasted) peppers?\b|\bred peppers\b/;

function estimateQualifierQuantityAndUnit(
	cleanName: string,
	qualifier: string
): { quantity: number; unit: string } {
	const nameLower = cleanText(cleanName);
	if (!COUNTABLE_COMPOUND_RE.test(nameLower)) {
		const isSolidFat =
			(/\bbutter\b/.test(nameLower) && !NON_DAIRY_BUTTER_RE.test(nameLower)) ||
			/\b(?:ghee|lard|shortening|margarine|tallow|suet|schmaltz)\b/.test(nameLower);
		const isFlourOrStarch =
			/\b(?:flours?|cornstarch|cornflour|cornmeal|semolina|arrowroot)\b/.test(nameLower) ||
			/\b(?:potato|tapioca|corn|rice) starch\b/.test(nameLower);
		if (isSolidFat || isFlourOrStarch) {
			return { quantity: 10, unit: 'g' };
		}

		const isLiquid =
			(/\boils?\b/.test(nameLower) && !/\boil[- ]cured\b/.test(nameLower)) ||
			(/\bcreams?\b/.test(nameLower) && !/\b(?:cream cheese|ice cream)\b/.test(nameLower)) ||
			(/\bmilks?\b/.test(nameLower) && !/\bmilk chocolate\b/.test(nameLower)) ||
			(/\bwater\b/.test(nameLower) && !/\bwater chestnuts?\b/.test(nameLower)) ||
			/\b(?:drippings|vinegars?|sauces?|tamari|aminos|honey|syrups?|molasses|agave|buttermilk|broths?|stocks?|juices?|wines?|sherry|mirin|sake|glazes?|dressings?|vinaigrettes?|brine|egg wash)\b/.test(
				nameLower
			);
		if (isLiquid) {
			return { quantity: 1, unit: 'tbsp' };
		}

		const isSpicePepper =
			/\b(?:peppercorns?|(?:black|white|cracked|ground|crushed|cayenne|sichuan|lemon) pepper)\b/.test(
				nameLower
			) ||
			/(?:^| )pepper flakes\b/.test(nameLower) ||
			(/(?:^pepper$|\bsalt and pepper\b)/.test(nameLower) && !VEGETABLE_PEPPER_RE.test(nameLower));
		const isSeasoning =
			(/\bsalts?\b/.test(nameLower) && !/\bsalt (?:cod|pork|beef)\b/.test(nameLower)) ||
			isSpicePepper ||
			(/\bcoriander\b/.test(nameLower) && !/\bfresh coriander\b/.test(nameLower)) ||
			(/\bsugars?\b/.test(nameLower) &&
				!/\bsugar (?:snap|peas|cookies?|cones?)\b/.test(nameLower)) ||
			/\b(?:cayenne|paprika|cumin|turmeric|cinnamon|nutmeg|allspice|cardamom|flakes|seasonings?|powders?|spices?|oregano|sumac|za'?atar|garam masala|msg)\b/.test(
				nameLower
			);
		if (isSeasoning) {
			return { quantity: 0.25, unit: 'tsp' };
		}

		if (
			/^(?:(?:a )?pinch(?:es)? )?to taste$/i.test(cleanText(qualifier)) &&
			!FRESH_GARNISH_RE.test(nameLower) &&
			!VEGETABLE_PEPPER_RE.test(nameLower)
		) {
			return { quantity: 0.25, unit: 'tsp' };
		}
	}

	return { quantity: 1, unit: 'each' };
}

export type CoercedRecipeIngredient = {
	ingredient: { name: string; quantity: number; unit: string };
	coerced: boolean;
	reason?: 'qualifier' | 'zero';
	rawUnit: string;
};

export function coerceRecipeIngredient(input: {
	name: string;
	quantity: number;
	unit: string;
}): CoercedRecipeIngredient {
	const rawName = input.name.replace(/\s+/g, ' ').trim();
	const rawUnit = input.unit.replace(/\s+/g, ' ').trim();
	const extracted = extractIngredientQualifier(rawName);
	const cleanName = (extracted.name || rawName).slice(0, 100).trim();
	const unitIsQualifier = isQualifierUnit(rawUnit);

	if (unitIsQualifier) {
		const estimated = estimateQualifierQuantityAndUnit(cleanName, rawUnit);
		return {
			ingredient: {
				name: cleanName,
				quantity: estimated.quantity,
				unit: estimated.unit
			},
			coerced: true,
			reason: 'qualifier',
			rawUnit
		};
	}

	if (Number.isFinite(input.quantity) && input.quantity > 0 && rawUnit.length > 0) {
		const nameChanged = cleanName !== input.name;
		return {
			ingredient: nameChanged
				? { name: cleanName, quantity: input.quantity, unit: rawUnit.slice(0, 40) }
				: input,
			coerced: false,
			rawUnit
		};
	}

	if (!rawUnit) {
		const estimated = estimateQualifierQuantityAndUnit(cleanName, extracted.qualifier ?? '');
		return {
			ingredient: {
				name: cleanName,
				quantity: estimated.quantity,
				unit: estimated.unit
			},
			coerced: true,
			reason: extracted.qualifier ? 'qualifier' : 'zero',
			rawUnit: extracted.qualifier ?? ''
		};
	}

	const unitLower = cleanText(rawUnit);
	let quantity = 1;
	let unit = unitAliases[unitLower]?.display ?? rawUnit;
	if (/^(?:g|gr|grams?)$/i.test(unitLower)) {
		quantity = 10;
		unit = 'g';
	} else if (/^(?:tsp|tsps|teaspoons?)$/i.test(unitLower)) {
		quantity = 0.25;
		unit = 'tsp';
	} else if (/^(?:tbsp|tbs|tbsps|tablespoons?)$/i.test(unitLower)) {
		quantity = 0.5;
		unit = 'tbsp';
	} else if (/^(?:c|cups?)$/i.test(unitLower)) {
		quantity = 0.25;
		unit = 'cup';
	} else if (/^(?:oz|ounces?)$/i.test(unitLower)) {
		quantity = 0.5;
		unit = 'oz';
	} else if (/^(?:lb|lbs|pounds?)$/i.test(unitLower)) {
		quantity = 0.5;
		unit = 'lb';
	} else if (/^(?:fl\.? oz|fluid (?:oz|ounces?))$/i.test(unitLower)) {
		quantity = 0.5;
		unit = 'fl oz';
	} else if (/^(?:ml|millilit(?:er|re)s?)$/i.test(unitLower)) {
		quantity = 5;
		unit = 'ml';
	} else if (/^(?:l|lit(?:er|re)s?)$/i.test(unitLower)) {
		quantity = 0.1;
		unit = 'l';
	} else if (/^(?:kg|kilos?|kilograms?)$/i.test(unitLower)) {
		quantity = 0.1;
		unit = 'kg';
	}

	return {
		ingredient: {
			name: cleanName,
			quantity,
			unit: unit.slice(0, 40)
		},
		coerced: true,
		reason: 'zero',
		rawUnit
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
const SKIPPED_DOWNSCALE_UNITS = new Set(['pt', 'fl oz', 'pinch', 'dash']);

function minReadableShoppingQuantity(unit: UnitInfo): number {
	return MIN_READABLE_BY_DISPLAY[unit.display] ?? MIN_READABLE_SHOPPING_QUANTITY;
}

function roundParsedQuantity(value: number): number {
	const rounded = Math.round(value * 1_000_000) / 1_000_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

function parseLeadingQuantity(text: string): { quantity: number; rest: string } | undefined {
	const mixedAscii = /^(\d+)(?:\s+|-)(\d+)\s*[\/⁄]\s*(\d+)(?=\s|[a-zA-Z]|$)(.*)$/.exec(text);
	if (mixedAscii) {
		const whole = Number(mixedAscii[1]);
		const num = Number(mixedAscii[2]);
		const den = Number(mixedAscii[3]);
		const rest = mixedAscii[4].trim();
		if (!rest) return undefined;
		if (den <= 0) return { quantity: 0, rest };
		return { quantity: roundParsedQuantity(whole + num / den), rest };
	}

	const mixedUnicode = /^(\d+)(?:\s+|-)?([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])(?=\s|[a-zA-Z]|$)(.*)$/.exec(text);
	if (mixedUnicode) {
		const whole = Number(mixedUnicode[1]);
		const frac = unicodeFractions[mixedUnicode[2]] ?? 0;
		const rest = mixedUnicode[3].trim();
		if (!rest) return undefined;
		return { quantity: roundParsedQuantity(whole + frac), rest };
	}

	const asciiFraction = /^(\d+)\s*[\/⁄]\s*(\d+)(?=\s|[a-zA-Z]|$)(.*)$/.exec(text);
	if (asciiFraction) {
		const num = Number(asciiFraction[1]);
		const den = Number(asciiFraction[2]);
		const rest = asciiFraction[3].trim();
		if (!rest) return undefined;
		if (den <= 0) return { quantity: 0, rest };
		return { quantity: roundParsedQuantity(num / den), rest };
	}

	const singleUnicode = /^([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])(?=\s|[a-zA-Z]|$)(.*)$/.exec(text);
	if (singleUnicode) {
		const frac = unicodeFractions[singleUnicode[1]] ?? 0;
		const rest = singleUnicode[2].trim();
		if (!rest) return undefined;
		return { quantity: roundParsedQuantity(frac), rest };
	}

	const decimal = /^(\d+(?:\.\d+)?|\.\d+)(?=\s|[a-zA-Z]|$)(.*)$/.exec(text);
	if (decimal) {
		const quantity = Number(decimal[1]);
		const rest = decimal[2].trim();
		if (!rest || !Number.isFinite(quantity)) return undefined;
		return { quantity: roundParsedQuantity(quantity), rest };
	}

	return undefined;
}

export function parseIngredientLine(raw: string): ParsedIngredient | undefined {
	let working = raw.trim().replace(/\s+/g, ' ');
	working = working.replace(/^[-*•]\s+/, '').trim();
	working = working.replace(/[.,;:]$/, '').trim();
	if (!working || /^\[[^\[\]]*\]$/.test(working)) return undefined;

	let category = 'Pantry';
	const categoryMatch = /^(.*?)\s*\[([^\[\]]*)\]\s*$/.exec(working);
	if (categoryMatch && categoryMatch[1].trim()) {
		working = categoryMatch[1]
			.trim()
			.replace(/[.,;:]$/, '')
			.trim();
		const parsedCategory = categoryMatch[2].trim().replace(/\s+/g, ' ').slice(0, 60);
		if (parsedCategory) category = parsedCategory;
	}
	if (!working || /^[\d\s\/⁄.\-¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]+$/.test(working)) return undefined;

	const leading = parseLeadingQuantity(working);
	if (!leading) {
		const name = working.slice(0, 100).trim();
		return name ? { name, quantity: 1, unit: 'each', category } : undefined;
	}
	if (!(leading.quantity > 0)) return undefined;

	const { quantity, rest } = leading;
	const lowerRest = rest.toLowerCase();
	for (const alias of sortedUnitAliases) {
		if (!lowerRest.startsWith(alias)) continue;
		const afterAlias = rest.slice(alias.length);
		if (!/^\.?\s+/.test(afterAlias)) continue;
		let candidateName = afterAlias.replace(/^\.?\s+/, '').trim();
		if (/^of$/i.test(candidateName)) candidateName = '';
		else candidateName = candidateName.replace(/^of\s+/i, '').trim();
		candidateName = candidateName
			.replace(/[.,;:]$/, '')
			.trim()
			.slice(0, 100)
			.trim();
		if (candidateName) {
			return {
				name: candidateName,
				quantity,
				unit: unitAliases[alias].display,
				category
			};
		}
	}

	const fallbackName = rest
		.replace(/^of\s+/i, '')
		.replace(/[.,;:]$/, '')
		.trim()
		.slice(0, 100)
		.trim();
	return fallbackName ? { name: fallbackName, quantity, unit: 'each', category } : undefined;
}

export function parseIngredientLines(input: string): ParsedIngredient[] {
	return input
		.split(/[,;\r\n]+(?![^\[\]]*\])/)
		.map((segment) => parseIngredientLine(segment))
		.filter((item): item is ParsedIngredient => item !== undefined);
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
	const demandList = [...demandUnits];
	const hasStandardDemand = demandList.some((unit) => unit.system !== 'count');
	const seenByDisplay = new Map<string, UnitInfo>();
	let maxDemandFactor = -Infinity;
	for (const unit of demandList) {
		if (hasStandardDemand && unit.system === 'count') continue;
		seenByDisplay.set(unit.display, unit);
		if (unit.factor > maxDemandFactor) maxDemandFactor = unit.factor;
	}
	if (seenByDisplay.size === 0) return undefined;

	for (const unit of offsetUnits) {
		if (unit.factor <= maxDemandFactor && (!hasStandardDemand || unit.system !== 'count')) {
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

type ShoppingRequirement = {
	quantityBase: number;
	mealOrdinal?: number;
	canUsePantry: boolean;
};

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
					const recipe = recipesById.get(meal.recipeId);
					if (!recipe || !Number.isFinite(meal.servings) || !(meal.servings > 0)) return [];
					const trimmedDate = meal.date.trim();
					const parsedMealDate = trimmedDate ? parseCalendarDate(trimmedDate) : undefined;
					return [
						{
							recipe,
							servings: meal.servings,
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
			bucket.requirements.push({
				quantityBase,
				mealOrdinal,
				// Without a recipe serving baseline, pantry stock cannot prove this request is covered.
				canUsePantry: hasServingBaseline && mealOrdinal !== undefined
			});
			buckets.set(key, bucket);
		}
	}

	const pantryByBucket = new Map<
		string,
		Array<{ quantityBase: number; unit: UnitInfo; expiryOrdinal?: number; index: number }>
	>();
	for (const item of pantry) {
		if (!Number.isFinite(item.quantity) || !(item.quantity > 0) || !item.unit.trim()) continue;
		const rawExpires = item.expires?.trim();
		let expiryOrdinal: number | undefined;
		if (rawExpires) {
			const parsedExpiry = parseCalendarDate(rawExpires);
			if (!parsedExpiry) continue;
			expiryOrdinal = dateOrdinal(parsedExpiry);
		}
		const normalizedName = normalizeName(item.name);
		const unit = unitInfo(item.unit);
		const key = `${normalizedName}\u0000${unit.dimension}`;
		const bucket = buckets.get(key);
		if (!bucket) continue;
		const lots = pantryByBucket.get(key) ?? [];
		lots.push({
			quantityBase: item.quantity * unit.factor,
			unit,
			expiryOrdinal,
			index: lots.length
		});
		pantryByBucket.set(key, lots);
	}

	for (const [key, bucket] of buckets) {
		const lots = (pantryByBucket.get(key) ?? []).sort((a, b) => {
			const priorityA = a.expiryOrdinal ?? Number.MAX_SAFE_INTEGER;
			const priorityB = b.expiryOrdinal ?? Number.MAX_SAFE_INTEGER;
			return priorityA - priorityB || a.index - b.index;
		});
		const requirements = [...bucket.requirements].sort((a, b) => {
			const orderA = a.mealOrdinal ?? Number.MAX_SAFE_INTEGER;
			const orderB = b.mealOrdinal ?? Number.MAX_SAFE_INTEGER;
			return orderA - orderB;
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
					bucket.pantryBase += used;
					bucket.offsetUnits.push(lot.unit);
				}
			}
		}
	}

	return [...buckets.values()]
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

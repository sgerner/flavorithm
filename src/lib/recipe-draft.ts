import { prefixSafeLabel } from '#lib/aria-labels.ts';
import {
	COVER_PATH,
	hasZeroNutrition,
	parseIngredientLine,
	parseIngredientLines,
	splitIngredientSegments,
	unitInfo
} from '#lib/domain.ts';
import {
	classifyIngredientSourceLine,
	expandComparableTitleVariants,
	parseRecipeIngredientLine,
	parseStepSourceLines
} from '#lib/recipe-scraper.ts';
import type { Recipe, RecipeIngredient } from '#lib/types.ts';

export const MIN_SERVINGS = 0.25;
export const MAX_SERVINGS = 10_000;
export const MAX_COOKING_TIME = 100_000;
export const MIN_INGREDIENT_QUANTITY = 0.000001;
export const MAX_INGREDIENT_QUANTITY = 1_000_000;
export const MAX_SHOPPING_QUANTITY = 1_000_000;
export const MAX_NUTRITION_VALUE = 1_000_000;
export const MAX_DRAFT_INGREDIENTS = 60;
export const MAX_DRAFT_STEPS = 40;
export const MAX_INGREDIENT_NOTE_LENGTH = 200;
export const MAX_RECIPE_SECTION_LENGTH = 100;
export const MAX_RECIPE_SOURCE_NAME_LENGTH = 200;
export const MAX_RECIPE_SOURCE_URL_LENGTH = 4_000;

export interface PublicHostOptions {
	blockIpv4Reserved192_0_0_16?: boolean;
	blockExtendedIpv6Reserved?: boolean;
}

export interface HttpsUrlOptions {
	allowEmpty?: boolean;
	trim?: boolean;
	maxLength?: number;
	requirePublicHost?: boolean;
	requireStandardPort?: boolean;
	hostOptions?: PublicHostOptions;
}

export type HttpsUrlValidationFailure =
	'empty' | 'too_long' | 'invalid' | 'protocol' | 'credentials' | 'port' | 'host';

export type HttpsUrlValidationResult =
	{ ok: true; url: URL | null } | { ok: false; reason: HttpsUrlValidationFailure };

function parseIPv4Value(address: string, strictOctets = false): number | null {
	const pattern = strictOctets
		? /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/
		: /^\d{1,3}(?:\.\d{1,3}){3}$/;
	if (!pattern.test(address)) return null;
	const parts = address.split('.').map((part) => Number(part));
	if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
	return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isPublicIPv4Value(value: number, options?: PublicHostOptions): boolean {
	const inCidr = (base: number, mask: number) => (value & mask) >>> 0 === base >>> 0;
	if (
		inCidr(0x00000000, 0xff000000) || // 0.0.0.0/8
		inCidr(0x0a000000, 0xff000000) || // 10.0.0.0/8
		inCidr(0x64400000, 0xffc00000) || // 100.64.0.0/10 (CGNAT)
		inCidr(0x7f000000, 0xff000000) || // 127.0.0.0/8
		inCidr(0xa9fe0000, 0xffff0000) || // 169.254.0.0/16
		inCidr(0xac100000, 0xfff00000) || // 172.16.0.0/12
		(options?.blockIpv4Reserved192_0_0_16
			? inCidr(0xc0000000, 0xffff0000) // 192.0.0.0/16
			: inCidr(0xc0000000, 0xffffff00) || // 192.0.0.0/24
				inCidr(0xc0000200, 0xffffff00)) || // 192.0.2.0/24 (TEST-NET-1)
		inCidr(0xc0586300, 0xffffff00) || // 192.88.99.0/24 (6to4 relay)
		inCidr(0xc0a80000, 0xffff0000) || // 192.168.0.0/16
		inCidr(0xc6120000, 0xfffe0000) || // 198.18.0.0/15
		inCidr(0xc6336400, 0xffffff00) || // 198.51.100.0/24 (TEST-NET-2)
		inCidr(0xcb007100, 0xffffff00) || // 203.0.113.0/24 (TEST-NET-3)
		inCidr(0xe0000000, 0xf0000000) || // 224.0.0.0/4 (multicast)
		inCidr(0xf0000000, 0xf0000000) // 240.0.0.0/4 (reserved/broadcast)
	) {
		return false;
	}
	return true;
}

function parseIPv6Words(address: string, allowEmbeddedIPv4 = true): number[] | null {
	if (!address || address.includes('%')) return null;
	if (!allowEmbeddedIPv4 && address.includes('.')) return null;
	const halves = address.split('::');
	if (halves.length > 2) return null;

	const expand = (part: string): number[] | null => {
		if (!part) return [];
		const tokens = part.split(':');
		const words: number[] = [];
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i];
			if (i === tokens.length - 1 && token.includes('.')) {
				const ipv4 = parseIPv4Value(token);
				if (ipv4 === null) return null;
				words.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
			} else {
				if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
				words.push(Number.parseInt(token, 16));
			}
		}
		return words;
	};

	if (halves.length === 2) {
		const head = expand(halves[0]);
		const tail = expand(halves[1]);
		if (!head || !tail || head.length + tail.length >= 8) return null;
		return [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail];
	}
	const words = expand(halves[0]);
	if (!words || words.length !== 8) return null;
	return words;
}

function isPublicIPv6Words(words: number[], options?: PublicHostOptions): boolean {
	// Global unicast 2000::/3 excluding documentation, protocol assignments/Teredo, and 6to4 (2002::/16).
	if (words[0] < 0x2000 || words[0] > 0x3fff) return false;
	if (words[0] === 0x2002) return false;
	if (options?.blockExtendedIpv6Reserved) {
		if (words[0] === 0x2001 && words[1] < 0x0200) return false; // 2001::/23
		if (words[0] === 0x2001 && words[1] >= 0x0db8 && words[1] < 0x0dc0) return false; // 2001:db8::/29
		if (words[0] === 0x3fff && words[1] < 0x0010) return false; // 3fff::/28
		return true;
	}
	if (words[0] === 0x2001 && words[1] === 0x0db8) return false;
	if (words[0] === 0x2001 && words[1] === 0x0000) return false;
	return true;
}

export function isPublicIpAddress(value: string, options?: PublicHostOptions): boolean {
	if (!value) return false;
	if (value.includes(':')) {
		const words = parseIPv6Words(value, !options?.blockExtendedIpv6Reserved);
		return Boolean(words && isPublicIPv6Words(words, options));
	}
	const ipv4 = parseIPv4Value(value, true);
	return ipv4 !== null && isPublicIPv4Value(ipv4, options);
}

export function isPublicHttpsHost(rawHostname: string, options?: PublicHostOptions): boolean {
	const lowered = rawHostname.toLowerCase();
	const isBracketedIPv6 = lowered.startsWith('[') && lowered.endsWith(']');
	const hostname = isBracketedIPv6 ? lowered.slice(1, -1) : lowered;
	if (
		!hostname ||
		hostname.endsWith('.') ||
		hostname === 'localhost' ||
		hostname.endsWith('.localhost') ||
		hostname.endsWith('.local')
	) {
		return false;
	}
	if (isBracketedIPv6 || hostname.includes(':')) {
		const words = parseIPv6Words(hostname, !options?.blockExtendedIpv6Reserved);
		return Boolean(words && isPublicIPv6Words(words, options));
	}
	const ipv4 = parseIPv4Value(hostname);
	if (ipv4 !== null && !isPublicIPv4Value(ipv4, options)) {
		return false;
	}
	return true;
}

export function validateHttpsUrl(
	value: string | undefined,
	options: HttpsUrlOptions = {}
): HttpsUrlValidationResult {
	const raw = typeof value === 'string' ? (options.trim ? value.trim() : value) : '';
	if (!raw) {
		return options.allowEmpty ? { ok: true, url: null } : { ok: false, reason: 'empty' };
	}
	if (options.maxLength !== undefined && raw.length > options.maxLength) {
		return { ok: false, reason: 'too_long' };
	}
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return { ok: false, reason: 'invalid' };
	}
	if (url.protocol !== 'https:') {
		return { ok: false, reason: 'protocol' };
	}
	if (url.username || url.password) {
		return { ok: false, reason: 'credentials' };
	}
	if (options.requireStandardPort && url.port) {
		return { ok: false, reason: 'port' };
	}
	if (
		options.requirePublicHost !== false &&
		!isPublicHttpsHost(url.hostname, options.hostOptions)
	) {
		return { ok: false, reason: 'host' };
	}
	return { ok: true, url };
}

export function parseHttpsUrl(
	value: string | undefined,
	options?: Omit<HttpsUrlOptions, 'allowEmpty'>
): URL | null {
	const result = validateHttpsUrl(value, { ...options, allowEmpty: false });
	return result.ok ? result.url : null;
}

export function isHttpsUrl(
	value: string | undefined,
	options?: Omit<HttpsUrlOptions, 'allowEmpty'>
): value is string {
	return validateHttpsUrl(value, { ...options, allowEmpty: false }).ok;
}

export function isPublicHttpsSourceUrl(value: string): boolean {
	return validateHttpsUrl(value, {
		allowEmpty: true,
		trim: true,
		maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
		requirePublicHost: true
	}).ok;
}

export type SavedRecipeLookupItem = Pick<Recipe, 'id' | 'title' | 'source' | 'saved'>;

export type SavedRecipeDuplicateMatch = {
	recipe: SavedRecipeLookupItem;
	matchedBy: 'url' | 'title';
};

function isTrackingQueryParam(name: string): boolean {
	const lowered = name.toLowerCase();
	return lowered.startsWith('utm_') || lowered === 'fbclid' || lowered === 'gclid';
}

export function normalizeRecipeSourceUrl(value: string | null | undefined): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_RECIPE_SOURCE_URL_LENGTH) return null;
	try {
		const url = new URL(trimmed);
		if (
			url.protocol !== 'https:' ||
			url.username ||
			url.password ||
			!isPublicHttpsHost(url.hostname)
		) {
			return null;
		}
		url.hash = '';
		const trackingKeys: string[] = [];
		for (const key of url.searchParams.keys()) {
			if (isTrackingQueryParam(key)) {
				trackingKeys.push(key);
			}
		}
		for (const key of trackingKeys) {
			url.searchParams.delete(key);
		}
		url.searchParams.sort();
		const rawHostname = url.hostname;
		const strippedHostname = rawHostname.startsWith('www.') ? rawHostname.slice(4) : rawHostname;
		const hostname =
			strippedHostname !== rawHostname &&
			strippedHostname.includes('.') &&
			isPublicHttpsHost(strippedHostname)
				? strippedHostname
				: rawHostname;
		const host = url.port ? `${hostname}:${url.port}` : hostname;
		const pathname = url.pathname.replace(/\/+$/, '');
		return `https://${host}${pathname}${url.search}`;
	} catch {
		return null;
	}
}

export function findMatchingSavedRecipe(
	recipes: readonly SavedRecipeLookupItem[],
	candidate: { url?: string | null; title?: string | null }
): SavedRecipeDuplicateMatch | null {
	const candidateUrl = normalizeRecipeSourceUrl(candidate.url);
	if (candidateUrl) {
		for (const recipe of recipes) {
			if (!recipe.saved) continue;
			if (normalizeRecipeSourceUrl(recipe.source) === candidateUrl) {
				return { recipe, matchedBy: 'url' };
			}
		}
	}

	const candidateTitle = typeof candidate.title === 'string' ? candidate.title : '';
	const candidateTitleVariants = candidateTitle
		? expandComparableTitleVariants(candidateTitle)
		: [];
	if (candidateTitleVariants.length > 0) {
		const variantSet = new Set(candidateTitleVariants);
		for (const recipe of recipes) {
			if (!recipe.saved) continue;
			const recipeVariants = expandComparableTitleVariants(recipe.title);
			if (recipeVariants.some((variant) => variantSet.has(variant))) {
				return { recipe, matchedBy: 'title' };
			}
		}
	}

	return null;
}

export const DRAFT_ADD_INGREDIENT_LABEL = prefixSafeLabel('Add', 'ingredient');
export const DRAFT_ADD_STEP_LABEL = prefixSafeLabel('Add', 'step');
export const DRAFT_ADD_INGREDIENT_ROW_LABEL = prefixSafeLabel(DRAFT_ADD_INGREDIENT_LABEL, 'row');
export const DRAFT_ADD_STEP_ROW_LABEL = prefixSafeLabel(DRAFT_ADD_STEP_LABEL, 'row');

export const NUTRITION_FIELDS: readonly [keyof Recipe['nutrition'], string][] = [
	['calories', 'Calories (kcal)'],
	['fat', 'Fat (g)'],
	['saturatedFat', 'Saturated fat (g)'],
	['sodium', 'Sodium (mg)'],
	['carbs', 'Carbohydrates (g)'],
	['fiber', 'Fiber (g)'],
	['sugar', 'Sugar (g)'],
	['protein', 'Protein (g)']
];

const PASSIVE_APPLIANCE_PATTERN =
	/\b(?:slow[- ]cook(?:er|ed|ing)?|crock[- ]?pot|sous[- ]vide|dehydrat(?:e|or|ing)|rice cooker|bread (?:machine|maker)|multi[- ]?cooker)\b/i;

export type RecipeTimingInput = Pick<Recipe, 'time' | 'prepTime' | 'cookTime'> &
	Partial<Pick<Recipe, 'title' | 'description' | 'tags' | 'steps'>>;

export function normalizeOptionalMinutes(value: unknown): number | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	return typeof value === 'number' ? value : Number.NaN;
}

export function isValidOptionalMinutes(value: unknown): value is number | undefined {
	const normalized = normalizeOptionalMinutes(value);
	if (normalized === undefined) return true;
	return Number.isInteger(normalized) && normalized >= 0 && normalized <= MAX_COOKING_TIME;
}

export function clampSubTimesWithinMax(
	prepTime: number | undefined,
	cookTime: number | undefined,
	maxTotal = MAX_COOKING_TIME
): { prepTime?: number; cookTime?: number } {
	const prep =
		typeof prepTime === 'number' && Number.isFinite(prepTime) && prepTime >= 0
			? Math.min(maxTotal, Math.round(prepTime))
			: undefined;
	const remaining = maxTotal - (prep ?? 0);
	const cook =
		typeof cookTime === 'number' && Number.isFinite(cookTime) && cookTime >= 0
			? Math.min(remaining, Math.round(cookTime))
			: undefined;
	return {
		...(prep !== undefined ? { prepTime: prep } : {}),
		...(cook !== undefined ? { cookTime: cook } : {})
	};
}

export function isPassiveApplianceCook(
	cookTime: number,
	context?: Partial<Pick<Recipe, 'title' | 'description' | 'tags' | 'steps'>>,
	prepTime?: number
): boolean {
	if (prepTime === undefined || !(cookTime > 0)) return false;
	if (cookTime >= 180 && prepTime <= 60) return true;
	if (cookTime < 60 || !context) return false;
	const text = [
		context.title ?? '',
		context.description ?? '',
		...(context.tags ?? []),
		...(context.steps ?? [])
	].join(' ');
	return PASSIVE_APPLIANCE_PATTERN.test(text);
}

export function recipeHandsOnTime(recipe: RecipeTimingInput): number {
	const hasPrep = typeof recipe.prepTime === 'number' && Number.isFinite(recipe.prepTime);
	const hasCook = typeof recipe.cookTime === 'number' && Number.isFinite(recipe.cookTime);
	if (!hasPrep && !hasCook) {
		return Number.isFinite(recipe.time) ? Math.max(0, recipe.time) : 0;
	}
	const prep = hasPrep ? Math.max(0, recipe.prepTime!) : 0;
	const cook =
		hasCook &&
		recipe.cookTime! > 0 &&
		!isPassiveApplianceCook(recipe.cookTime!, recipe, hasPrep ? prep : undefined)
			? recipe.cookTime!
			: 0;
	const active = prep + cook;
	return Number.isFinite(recipe.time) && recipe.time > 0 ? Math.min(recipe.time, active) : active;
}

export function formatDurationMinutes(minutes: number): string {
	const safe = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
	if (safe < 60) return `${safe} min`;
	const hours = Math.floor(safe / 60);
	const rem = safe % 60;
	return rem === 0 ? `${hours} hr` : `${hours} hr ${rem} min`;
}

export function formatCompactRecipeTime(recipe: RecipeTimingInput): string {
	const hasPrep = typeof recipe.prepTime === 'number' && Number.isFinite(recipe.prepTime);
	const hasCook = typeof recipe.cookTime === 'number' && Number.isFinite(recipe.cookTime);
	if (!hasPrep && !hasCook) {
		return formatDurationMinutes(recipe.time);
	}
	const handsOn = recipeHandsOnTime(recipe);
	if (handsOn < recipe.time) {
		return `${formatDurationMinutes(handsOn)} active · ${formatDurationMinutes(recipe.time)} total`;
	}
	return formatDurationMinutes(recipe.time);
}

export type RecipeDurationMergeBranch = {
	prepTime?: unknown;
	cookTime?: unknown;
};

export function reconcileMergedRecipeDurations(
	target: { time: number; prepTime?: number; cookTime?: number },
	options?: {
		base?: RecipeDurationMergeBranch;
		primary?: RecipeDurationMergeBranch;
		secondary?: RecipeDurationMergeBranch;
		prefer?: 'primary' | 'secondary';
	}
): { time: number; prepTime?: number; cookTime?: number } {
	const hasPrep = typeof target.prepTime === 'number' && Number.isFinite(target.prepTime);
	const hasCook = typeof target.cookTime === 'number' && Number.isFinite(target.cookTime);
	let prep = hasPrep
		? Math.min(MAX_COOKING_TIME, Math.max(0, Math.round(target.prepTime!)))
		: undefined;
	let cook = hasCook
		? Math.min(MAX_COOKING_TIME, Math.max(0, Math.round(target.cookTime!)))
		: undefined;
	if (prep !== undefined && cook !== undefined && prep + cook > MAX_COOKING_TIME) {
		const preferPrimary = options?.prefer === 'primary';
		const keepPrep = preferPrimary
			? !Object.is(options?.primary?.prepTime, options?.base?.prepTime)
			: Object.is(options?.secondary?.cookTime, options?.base?.cookTime);
		if (keepPrep) {
			cook = Math.max(0, MAX_COOKING_TIME - prep);
		} else {
			prep = Math.max(0, MAX_COOKING_TIME - cook);
		}
	}
	const combined = (prep ?? 0) + (cook ?? 0);
	const safeTime = Number.isFinite(target.time)
		? Math.min(MAX_COOKING_TIME, Math.max(0, target.time))
		: combined;
	const time = Math.min(MAX_COOKING_TIME, Math.max(safeTime, combined));
	return {
		time,
		...(prep !== undefined ? { prepTime: prep } : {}),
		...(cook !== undefined ? { cookTime: cook } : {})
	};
}

export type DraftTimeSyncState = {
	fallbackTime: number;
	hasCustomHigherTotal: boolean;
};

function validDraftSubMinutes(value: unknown): number | undefined {
	const normalized = normalizeOptionalMinutes(value);
	if (normalized === undefined) return undefined;
	return Number.isInteger(normalized) && normalized >= 0 && normalized <= MAX_COOKING_TIME
		? normalized
		: undefined;
}

export function createDraftTimeSyncState(
	recipe: Pick<Recipe, 'time' | 'prepTime' | 'cookTime'> | null | undefined
): DraftTimeSyncState {
	if (!recipe) {
		return { fallbackTime: 30, hasCustomHigherTotal: false };
	}
	const fallbackTime =
		typeof recipe.time === 'number' &&
		Number.isInteger(recipe.time) &&
		recipe.time >= 1 &&
		recipe.time <= MAX_COOKING_TIME
			? recipe.time
			: 30;
	const prep = validDraftSubMinutes(recipe.prepTime);
	const cook = validDraftSubMinutes(recipe.cookTime);
	if (prep === undefined && cook === undefined) {
		return { fallbackTime, hasCustomHigherTotal: false };
	}
	const sum = (prep ?? 0) + (cook ?? 0);
	return {
		fallbackTime,
		hasCustomHigherTotal:
			typeof recipe.time === 'number' && Number.isFinite(recipe.time) && recipe.time > sum
	};
}

export function syncDraftTimeFromSubTimes(
	draft: Pick<Recipe, 'time' | 'prepTime' | 'cookTime'>,
	state: DraftTimeSyncState
): boolean {
	if (!isValidOptionalMinutes(draft.prepTime) || !isValidOptionalMinutes(draft.cookTime)) {
		return state.hasCustomHigherTotal;
	}
	const prep = validDraftSubMinutes(draft.prepTime);
	const cook = validDraftSubMinutes(draft.cookTime);
	if (prep === undefined && cook === undefined) {
		if (!state.hasCustomHigherTotal) {
			draft.time = state.fallbackTime;
		}
		return state.hasCustomHigherTotal;
	}
	const sum = (prep ?? 0) + (cook ?? 0);
	if (sum > MAX_COOKING_TIME) {
		return state.hasCustomHigherTotal;
	}
	if (sum === 0) {
		if (!state.hasCustomHigherTotal || !(draft.time >= 1)) {
			draft.time = Math.max(1, state.fallbackTime);
		}
		return state.hasCustomHigherTotal;
	}
	if (
		state.hasCustomHigherTotal &&
		typeof draft.time === 'number' &&
		Number.isFinite(draft.time) &&
		draft.time > sum
	) {
		return true;
	}
	draft.time = sum;
	return false;
}

export function recordManualDraftTotalTime(
	draft: Pick<Recipe, 'time' | 'prepTime' | 'cookTime'>,
	state: DraftTimeSyncState
): DraftTimeSyncState {
	const prep = validDraftSubMinutes(draft.prepTime);
	const cook = validDraftSubMinutes(draft.cookTime);
	const hasSubTimes = prep !== undefined || cook !== undefined;
	const validTotal =
		typeof draft.time === 'number' &&
		Number.isInteger(draft.time) &&
		draft.time >= 1 &&
		draft.time <= MAX_COOKING_TIME;
	if (!validTotal) {
		return { fallbackTime: state.fallbackTime, hasCustomHigherTotal: false };
	}
	if (!hasSubTimes) {
		return { fallbackTime: draft.time, hasCustomHigherTotal: true };
	}
	const sum = (prep ?? 0) + (cook ?? 0);
	return {
		fallbackTime: state.fallbackTime,
		hasCustomHigherTotal: draft.time > sum
	};
}

export function formatAutoSyncedTotalTimeHelp(
	draft: Pick<Recipe, 'time' | 'prepTime' | 'cookTime'>,
	hasCustomHigherTotal = false
): string {
	if (hasCustomHigherTotal) return '';
	if (!isValidOptionalMinutes(draft.prepTime) || !isValidOptionalMinutes(draft.cookTime)) return '';
	const prep = validDraftSubMinutes(draft.prepTime);
	const cook = validDraftSubMinutes(draft.cookTime);
	if (prep === undefined && cook === undefined) return '';
	const sum = (prep ?? 0) + (cook ?? 0);
	if (sum < 1 || sum > MAX_COOKING_TIME || draft.time !== sum) return '';
	if (prep !== undefined && cook !== undefined) {
		return `Auto-synced to ${formatDurationMinutes(prep)} prep + ${formatDurationMinutes(cook)} cook`;
	}
	if (prep !== undefined) {
		return `Auto-synced to ${formatDurationMinutes(prep)} prep`;
	}
	return `Auto-synced to ${formatDurationMinutes(cook!)} cook`;
}

export function recipeDetailTimeBadges(
	recipe: Pick<Recipe, 'time' | 'prepTime' | 'cookTime'>
): string[] {
	const hasPrep = typeof recipe.prepTime === 'number' && Number.isFinite(recipe.prepTime);
	const hasCook = typeof recipe.cookTime === 'number' && Number.isFinite(recipe.cookTime);
	if (!hasPrep && !hasCook) {
		return [`${recipe.time} min`];
	}
	const badges: string[] = [];
	if (hasPrep) badges.push(`Prep ${formatDurationMinutes(recipe.prepTime!)}`);
	if (hasCook) badges.push(`Cook ${formatDurationMinutes(recipe.cookTime!)}`);
	badges.push(`Total ${formatDurationMinutes(recipe.time)}`);
	return badges;
}

export function isPublicHttpsUrl(value: string): boolean {
	return isHttpsUrl(value, {
		maxLength: MAX_RECIPE_SOURCE_URL_LENGTH,
		requirePublicHost: true
	});
}

const INVARIANT_SINGULAR_TAG_WORDS = new Set([
	'asparagus',
	'christmas',
	'citrus',
	'couscous',
	'fries',
	'grits',
	'hummus',
	'molasses',
	'oats',
	'series',
	'species',
	'swiss',
	'tapas',
	'texas'
]);

const IE_SINGULAR_TAG_STEMS = new Set([
	'blondie',
	'brownie',
	'cookie',
	'foodie',
	'hoagie',
	'pie',
	'pierogie',
	'smoothie',
	'toastie',
	'veggie'
]);

const VE_SINGULAR_TAG_STEMS = new Set(['chive', 'clove', 'olive', 'preserve']);

function isTagSeparatorChar(code: number): boolean {
	return (
		code === 32 || // space
		code === 9 || // \t
		code === 10 || // \n
		code === 13 || // \r
		code === 45 || // -
		code === 95 || // _
		code === 0x2010 || // ‐
		code === 0x2011 || // ‑
		code === 0x2013 || // –
		code === 0x2014 // —
	);
}

function isAsciiLowerAlpha(word: string): boolean {
	for (let i = 0; i < word.length; i += 1) {
		const code = word.charCodeAt(i);
		if (code < 97 || code > 122) return false;
	}
	return word.length > 0;
}

function singularizeTagToken(word: string): string {
	if (word.length < 4 || !isAsciiLowerAlpha(word) || INVARIANT_SINGULAR_TAG_WORDS.has(word)) {
		return word;
	}
	if (word.endsWith('s')) {
		const withoutS = word.slice(0, -1);
		if (IE_SINGULAR_TAG_STEMS.has(withoutS) || VE_SINGULAR_TAG_STEMS.has(withoutS)) {
			return withoutS;
		}
	}
	if (word.length >= 5 && word.endsWith('ies')) {
		const pre = word.charCodeAt(word.length - 4);
		const isVowel = pre === 97 || pre === 101 || pre === 105 || pre === 111 || pre === 117;
		if (!isVowel) {
			return `${word.slice(0, -3)}y`;
		}
	}
	if (
		word.length >= 5 &&
		(word.endsWith('ches') ||
			word.endsWith('shes') ||
			word.endsWith('xes') ||
			word.endsWith('zes') ||
			word.endsWith('sses') ||
			word.endsWith('oes'))
	) {
		return word.slice(0, -2);
	}
	if (word.length >= 5 && word.endsWith('ves')) {
		return `${word.slice(0, -3)}f`;
	}
	if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
		return word.slice(0, -1);
	}
	return word;
}

export function normalizeRecipeTagLabel(rawValue: string): string {
	const trimmed = rawValue.trim();
	if (!trimmed) return '';
	let out = '';
	let prevSpace = false;
	for (let i = 0; i < trimmed.length; i += 1) {
		const ch = trimmed[i]!;
		const code = ch.charCodeAt(0);
		if (code === 32 || code === 9 || code === 10 || code === 13) {
			if (!prevSpace) {
				out += ' ';
				prevSpace = true;
			}
		} else {
			out += ch;
			prevSpace = false;
		}
	}
	return out;
}

export function normalizeRecipeTagMatchKey(rawValue: string): string {
	const lowered = rawValue.trim().toLowerCase();
	if (!lowered) return '';
	const tokens: string[] = [];
	let current = '';
	for (let i = 0; i < lowered.length; i += 1) {
		const code = lowered.charCodeAt(i);
		if (isTagSeparatorChar(code)) {
			if (current) {
				tokens.push(singularizeTagToken(current));
				current = '';
			}
		} else {
			current += lowered[i];
		}
	}
	if (current) {
		tokens.push(singularizeTagToken(current));
	}
	return tokens.join(' ');
}

type CanonicalTagIndex = {
	exactByLower: Map<string, string>;
	variantByMatchKey: Map<string, string>;
};

function buildCanonicalTagIndex(existingTags: Iterable<string>): CanonicalTagIndex {
	const exactByLower = new Map<string, string>();
	const variantByMatchKey = new Map<string, string>();
	for (const candidateRaw of existingTags) {
		if (typeof candidateRaw !== 'string') continue;
		const candidate = normalizeRecipeTagLabel(candidateRaw);
		if (!candidate) continue;
		const lower = candidate.toLowerCase();
		if (!exactByLower.has(lower)) {
			exactByLower.set(lower, candidate);
		}
		const matchKey = normalizeRecipeTagMatchKey(candidate);
		if (matchKey && !variantByMatchKey.has(matchKey)) {
			variantByMatchKey.set(matchKey, candidate);
		}
	}
	return { exactByLower, variantByMatchKey };
}

function resolveCanonicalRecipeTagFromIndex(rawTag: string, index?: CanonicalTagIndex): string {
	const label = normalizeRecipeTagLabel(rawTag);
	if (!label) return '';
	if (!index) return label;
	const matchKey = normalizeRecipeTagMatchKey(label);
	if (!matchKey) return label;
	return (
		index.exactByLower.get(label.toLowerCase()) ?? index.variantByMatchKey.get(matchKey) ?? label
	);
}

function resolveCanonicalRecipeTagFromIndexes(
	rawTag: string,
	primaryIndex: CanonicalTagIndex,
	fallbackIndex: CanonicalTagIndex
): string {
	const label = normalizeRecipeTagLabel(rawTag);
	if (!label) return '';
	const matchKey = normalizeRecipeTagMatchKey(label);
	if (!matchKey) return label;
	const exactLower = label.toLowerCase();
	return (
		primaryIndex.exactByLower.get(exactLower) ??
		fallbackIndex.exactByLower.get(exactLower) ??
		primaryIndex.variantByMatchKey.get(matchKey) ??
		fallbackIndex.variantByMatchKey.get(matchKey) ??
		label
	);
}

function canonicalizeRecipeTagListWithResolver(
	rawTags: Iterable<string>,
	resolveTag: (raw: string) => string,
	maxCount?: number
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of rawTags) {
		if (typeof raw !== 'string') continue;
		const resolved = resolveTag(raw);
		if (!resolved) continue;
		const key = normalizeRecipeTagMatchKey(resolved) || resolved.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(resolved);
		if (maxCount !== undefined && result.length >= maxCount) break;
	}
	return result;
}

export function resolveCanonicalRecipeTag(rawTag: string, existingTags?: Iterable<string>): string {
	const label = normalizeRecipeTagLabel(rawTag);
	if (!label) return '';
	if (!existingTags) return label;
	const exactLower = label.toLowerCase();
	const matchKey = normalizeRecipeTagMatchKey(label);
	if (!matchKey) return label;
	let variantMatch = '';
	for (const candidateRaw of existingTags) {
		if (typeof candidateRaw !== 'string') continue;
		const candidate = normalizeRecipeTagLabel(candidateRaw);
		if (!candidate) continue;
		if (candidate.toLowerCase() === exactLower) {
			return candidate;
		}
		if (!variantMatch && normalizeRecipeTagMatchKey(candidate) === matchKey) {
			variantMatch = candidate;
		}
	}
	return variantMatch || label;
}

export function canonicalizeRecipeTagList(
	rawTags: Iterable<string>,
	existingTags?: Iterable<string>,
	maxCount?: number
): string[] {
	const index = existingTags ? buildCanonicalTagIndex(existingTags) : undefined;
	return canonicalizeRecipeTagListWithResolver(
		rawTags,
		(raw) => resolveCanonicalRecipeTagFromIndex(raw, index),
		maxCount
	);
}

export const MAX_DRAFT_UI_TAGS = 30;
export const MAX_DRAFT_TAG_LENGTH = 100;

export function parseDraftTags(tagsText: string, existingTags?: Iterable<string>): string[] {
	return canonicalizeRecipeTagList(tagsText.split(','), existingTags);
}

export type DraftTagPickerOption = {
	id: string;
	label: string;
	detail: string;
	searchText: string;
	selected: boolean;
	disabled?: boolean;
};

export function buildDraftTagPickerOptions(
	availableTags: readonly string[],
	selectedTags: readonly string[],
	maxTags = MAX_DRAFT_UI_TAGS
): DraftTagPickerOption[] {
	const existingList = [...availableTags, ...selectedTags];
	const merged = canonicalizeRecipeTagList([...selectedTags, ...availableTags], existingList);
	const selectedKeys = new Set(
		selectedTags
			.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeTagLabel(tag).toLowerCase())
			.filter(Boolean)
	);
	const atCap = selectedKeys.size >= maxTags;
	const decorated = merged.map((label) => {
		const matchKey = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
		return {
			label,
			matchKey,
			selected: selectedKeys.has(matchKey)
		};
	});
	decorated.sort(
		(a, b) =>
			(a.selected ? 0 : 1) - (b.selected ? 0 : 1) ||
			a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
	);
	return decorated.map(({ label, matchKey, selected }) => {
		const disabled = !selected && atCap;
		return {
			id: `tag:${label}`,
			label,
			detail: selected
				? 'Applied · select to remove'
				: disabled
					? `Limit ${maxTags} tags`
					: 'Household tag',
			searchText: `${label} ${matchKey}`,
			selected,
			...(disabled ? { disabled: true } : {})
		};
	});
}

export function toggleDraftTagList(
	currentTags: readonly string[],
	rawTag: string,
	existingTags?: Iterable<string>,
	maxTags = MAX_DRAFT_UI_TAGS
): string[] {
	const existingIndex = buildCanonicalTagIndex([...(existingTags ?? []), ...currentTags]);
	const normalizedCurrent = canonicalizeRecipeTagListWithResolver(
		currentTags,
		(raw) => resolveCanonicalRecipeTagFromIndex(raw, existingIndex),
		maxTags
	);
	const candidate = resolveCanonicalRecipeTagFromIndex(
		normalizeRecipeTagLabel(rawTag).slice(0, MAX_DRAFT_TAG_LENGTH),
		existingIndex
	);
	if (!candidate) return normalizedCurrent;
	const targetKey = normalizeRecipeTagMatchKey(candidate) || candidate.toLowerCase();
	const exists = normalizedCurrent.some(
		(entry) => (normalizeRecipeTagMatchKey(entry) || entry.toLowerCase()) === targetKey
	);
	if (exists) {
		return normalizedCurrent.filter(
			(entry) => (normalizeRecipeTagMatchKey(entry) || entry.toLowerCase()) !== targetKey
		);
	}
	if (normalizedCurrent.length >= maxTags) return normalizedCurrent;
	return [...normalizedCurrent, candidate];
}

export function listSuggestedDraftTags(
	availableTags: readonly string[],
	selectedTags: readonly string[],
	limit = 12
): string[] {
	const selectedKeys = new Set(
		selectedTags
			.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeTagLabel(tag).toLowerCase())
			.filter(Boolean)
	);
	const availableIndex = buildCanonicalTagIndex(availableTags);
	const seen = new Set<string>();
	const canonicalEntries: { tag: string; key: string }[] = [];
	for (const raw of availableTags) {
		if (typeof raw !== 'string') continue;
		const resolved = resolveCanonicalRecipeTagFromIndex(raw, availableIndex);
		if (!resolved) continue;
		const key = normalizeRecipeTagMatchKey(resolved) || resolved.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		canonicalEntries.push({ tag: resolved, key });
	}
	canonicalEntries.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));
	const suggestions: string[] = [];
	for (const entry of canonicalEntries) {
		if (selectedKeys.has(entry.key)) continue;
		suggestions.push(entry.tag);
		if (suggestions.length >= limit) break;
	}
	return suggestions;
}

export function formatRemoveDraftTagLabel(tag: string): string {
	return prefixSafeLabel(tag, 'remove tag');
}

export function formatAddDraftTagLabel(tag: string): string {
	return prefixSafeLabel(tag, 'add tag');
}

export const MAX_PINNED_TAGS = 24;
export const MAX_PINNED_TAG_LENGTH = 60;
export const MAX_SAVED_FILTERS = 20;
export const MAX_SAVED_FILTER_NAME_LENGTH = 60;
export const MAX_SAVED_FILTER_QUERY_LENGTH = 200;
export const MAX_SAVED_FILTER_TAGS = 12;
export const MAX_SAVED_FILTER_CUISINE_LENGTH = 80;
export const SAVED_FILTER_PRESETS = ['Plant-powered', 'Comfort food', 'High protein'] as const;
export const SAVED_FILTER_RATINGS = ['any', 'unrated', '3+', '4+', '5'] as const;
export const SAVED_FILTER_COOK_STATUSES = ['all', 'cooked', 'never-cooked'] as const;
export const SAVED_FILTER_MAX_TIMES = [15, 30, 45, 60, 120] as const;
export const MAX_RECIPE_UI_TAGS = MAX_DRAFT_UI_TAGS;
export const MAX_RECIPE_TAG_LENGTH = MAX_DRAFT_TAG_LENGTH;

export function normalizeSavedFilterName(raw: string): string {
	return raw.trim().replace(/\s+/g, ' ');
}

export function normalizeSavedRecipeFilter(
	raw: unknown
): import('#lib/types.ts').SavedRecipeFilter | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const candidate = raw as Record<string, unknown>;
	if (typeof candidate.id !== 'string') return null;
	const id = candidate.id;
	if (id.length < 1 || id.length > 100 || !id.trim()) return null;
	if (typeof candidate.name !== 'string') return null;
	const name = normalizeSavedFilterName(candidate.name);
	if (!name || name.length > MAX_SAVED_FILTER_NAME_LENGTH) return null;

	const query =
		typeof candidate.query === 'string'
			? candidate.query.trim().slice(0, MAX_SAVED_FILTER_QUERY_LENGTH) || undefined
			: undefined;

	let tags: string[] | undefined;
	if (Array.isArray(candidate.tags)) {
		const seen = new Set<string>();
		const nextTags: string[] = [];
		for (const rawTag of candidate.tags) {
			if (typeof rawTag !== 'string') continue;
			const label = normalizeRecipeTagLabel(rawTag);
			if (!label || label.length > MAX_PINNED_TAG_LENGTH) continue;
			const matchKey = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
			if (seen.has(matchKey)) continue;
			seen.add(matchKey);
			nextTags.push(label);
			if (nextTags.length >= MAX_SAVED_FILTER_TAGS) break;
		}
		if (nextTags.length > 0) tags = nextTags;
	}

	const cuisine =
		typeof candidate.cuisine === 'string'
			? normalizeSavedFilterName(candidate.cuisine).slice(0, MAX_SAVED_FILTER_CUISINE_LENGTH) ||
				undefined
			: undefined;

	const ratingFilter =
		typeof candidate.ratingFilter === 'string' &&
		(SAVED_FILTER_RATINGS as readonly string[]).includes(candidate.ratingFilter) &&
		candidate.ratingFilter !== 'any'
			? (candidate.ratingFilter as NonNullable<
					import('#lib/types.ts').SavedRecipeFilter['ratingFilter']
				>)
			: undefined;

	const maxTime =
		typeof candidate.maxTime === 'number' &&
		(SAVED_FILTER_MAX_TIMES as readonly number[]).includes(candidate.maxTime)
			? (candidate.maxTime as NonNullable<import('#lib/types.ts').SavedRecipeFilter['maxTime']>)
			: undefined;

	const pantryOnly = candidate.pantryOnly === true ? true : undefined;

	let presets: NonNullable<import('#lib/types.ts').SavedRecipeFilter['presets']> | undefined;
	if (Array.isArray(candidate.presets)) {
		const present = new Set<string>();
		for (const entry of candidate.presets) {
			if (
				typeof entry === 'string' &&
				(SAVED_FILTER_PRESETS as readonly string[]).includes(entry)
			) {
				present.add(entry);
			}
		}
		const ordered = SAVED_FILTER_PRESETS.filter((preset) => present.has(preset));
		if (ordered.length > 0) presets = ordered;
	}

	const cookStatus =
		typeof candidate.cookStatus === 'string' &&
		(SAVED_FILTER_COOK_STATUSES as readonly string[]).includes(candidate.cookStatus) &&
		candidate.cookStatus !== 'all'
			? (candidate.cookStatus as NonNullable<
					import('#lib/types.ts').SavedRecipeFilter['cookStatus']
				>)
			: undefined;

	const hideConflictingRecipes = candidate.hideConflictingRecipes === true ? true : undefined;

	return {
		id,
		name,
		...(query !== undefined ? { query } : {}),
		...(tags !== undefined ? { tags } : {}),
		...(cuisine !== undefined ? { cuisine } : {}),
		...(ratingFilter !== undefined ? { ratingFilter } : {}),
		...(maxTime !== undefined ? { maxTime } : {}),
		...(pantryOnly !== undefined ? { pantryOnly } : {}),
		...(presets !== undefined ? { presets } : {}),
		...(cookStatus !== undefined ? { cookStatus } : {}),
		...(hideConflictingRecipes !== undefined ? { hideConflictingRecipes } : {})
	};
}

export function normalizeSavedRecipeFilters(
	rawFilters: unknown
): import('#lib/types.ts').SavedRecipeFilter[] | undefined {
	if (!Array.isArray(rawFilters)) return undefined;
	const seenIds = new Set<string>();
	const normalized: import('#lib/types.ts').SavedRecipeFilter[] = [];
	for (const entry of rawFilters) {
		const item = normalizeSavedRecipeFilter(entry);
		if (!item || seenIds.has(item.id)) continue;
		seenIds.add(item.id);
		normalized.push(item);
		if (normalized.length >= MAX_SAVED_FILTERS) break;
	}
	return normalized.length > 0 ? normalized : undefined;
}

export function prefersCanonicalTagLabel(currentLabel: string, candidateLabel: string): boolean {
	const currentLower = currentLabel.toLowerCase();
	const candidateLower = candidateLabel.toLowerCase();
	if (currentLower === candidateLower) return false;
	const matchKey = normalizeRecipeTagMatchKey(currentLabel);
	const currentNormalized = currentLower.replace(/[-_–—]+/g, ' ').trim();
	const candidateNormalized = candidateLower.replace(/[-_–—]+/g, ' ').trim();
	return candidateNormalized === matchKey && currentNormalized !== matchKey;
}

export function collectHouseholdRecipeTags(
	recipes: readonly Recipe[],
	pinnedTags?: readonly string[]
): string[] {
	const byMatchKey = new Map<string, string>();
	const recordTag = (rawTag: string, allowSingularUpgrade: boolean) => {
		const label = normalizeRecipeTagLabel(rawTag);
		if (!label || label.length > MAX_RECIPE_TAG_LENGTH) return;
		const matchKey = normalizeRecipeTagMatchKey(label) || label.toLowerCase();
		const existing = byMatchKey.get(matchKey);
		if (!existing) {
			byMatchKey.set(matchKey, label);
		} else if (allowSingularUpgrade && prefersCanonicalTagLabel(existing, label)) {
			byMatchKey.set(matchKey, label);
		}
	};
	for (const recipe of recipes) {
		if (!recipe.saved) continue;
		for (const tag of recipe.tags ?? []) recordTag(tag, true);
	}
	for (const tag of pinnedTags ?? []) {
		recordTag(tag, false);
	}
	for (const recipe of recipes) {
		if (recipe.saved) continue;
		for (const tag of recipe.tags ?? []) recordTag(tag, true);
	}
	return Array.from(byMatchKey.values()).sort((a, b) =>
		a.localeCompare(b, undefined, { sensitivity: 'base' })
	);
}

export function normalizePinnedTags(
	rawTags: unknown,
	existingTags?: Iterable<string>
): string[] | undefined {
	if (!Array.isArray(rawTags)) return undefined;
	const existingIndex = existingTags ? buildCanonicalTagIndex(existingTags) : undefined;
	const seen = new Set<string>();
	const normalized: string[] = [];
	for (const entry of rawTags) {
		if (typeof entry !== 'string') continue;
		const trimmed = normalizeRecipeTagLabel(entry);
		if (!trimmed || trimmed.length > MAX_PINNED_TAG_LENGTH) continue;
		const resolvedCandidate = existingIndex
			? resolveCanonicalRecipeTagFromIndex(trimmed, existingIndex)
			: trimmed;
		const resolved =
			resolvedCandidate.length >= 1 && resolvedCandidate.length <= MAX_PINNED_TAG_LENGTH
				? resolvedCandidate
				: trimmed;
		const matchKey = normalizeRecipeTagMatchKey(resolved) || resolved.toLowerCase();
		if (seen.has(matchKey)) continue;
		seen.add(matchKey);
		normalized.push(resolved);
		if (normalized.length >= MAX_PINNED_TAGS) break;
	}
	return normalized.length > 0 ? normalized : undefined;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export function applyBatchRecipeTagChanges(
	recipes: readonly Recipe[],
	targetIds: Iterable<string>,
	delta: { addTags?: readonly string[]; removeTags?: readonly string[] },
	existingTags?: Iterable<string>,
	maxTags = MAX_RECIPE_UI_TAGS
): { recipes: Recipe[]; updatedCount: number; cappedRecipeCount: number; skippedTagCount: number } {
	const idSet = new Set(targetIds);
	if (idSet.size === 0) {
		return { recipes: [...recipes], updatedCount: 0, cappedRecipeCount: 0, skippedTagCount: 0 };
	}
	const existingList = existingTags
		? Array.from(existingTags)
		: collectHouseholdRecipeTags(recipes);
	const householdIndex = buildCanonicalTagIndex(existingList);
	const canonicalAdditions = canonicalizeRecipeTagListWithResolver(
		(delta.addTags ?? [])
			.map((tag) => normalizeRecipeTagLabel(tag))
			.filter((tag) => tag.length >= 1 && tag.length <= MAX_RECIPE_TAG_LENGTH),
		(raw) => resolveCanonicalRecipeTagFromIndex(raw, householdIndex)
	);
	const removeKeys = new Set(
		(delta.removeTags ?? [])
			.map((tag) => normalizeRecipeTagMatchKey(tag) || normalizeRecipeTagLabel(tag).toLowerCase())
			.filter(Boolean)
	);
	for (const added of canonicalAdditions) {
		removeKeys.delete(normalizeRecipeTagMatchKey(added) || added.toLowerCase());
	}
	if (canonicalAdditions.length === 0 && removeKeys.size === 0) {
		return { recipes: [...recipes], updatedCount: 0, cappedRecipeCount: 0, skippedTagCount: 0 };
	}
	let updatedCount = 0;
	let cappedRecipeCount = 0;
	let skippedTagCount = 0;
	const nextRecipes = recipes.map((recipe) => {
		if (!idSet.has(recipe.id)) return recipe;
		const retained = (recipe.tags ?? []).filter((tag) => {
			const key = normalizeRecipeTagMatchKey(tag) || normalizeRecipeTagLabel(tag).toLowerCase();
			return Boolean(key) && !removeKeys.has(key);
		});
		const retainedIndex = buildCanonicalTagIndex(retained);
		const uncappedTags = canonicalizeRecipeTagListWithResolver(
			[...retained, ...canonicalAdditions],
			(raw) => resolveCanonicalRecipeTagFromIndexes(raw, retainedIndex, householdIndex)
		);
		const effectiveCap = Math.min(100, Math.max(maxTags, retained.length));
		const mergedTags = uncappedTags.slice(0, effectiveCap);
		const skippedForRecipe = Math.max(0, uncappedTags.length - mergedTags.length);
		if (skippedForRecipe > 0) {
			cappedRecipeCount += 1;
			skippedTagCount += skippedForRecipe;
		}
		if (sameStringList(recipe.tags ?? [], mergedTags)) return recipe;
		updatedCount += 1;
		return {
			...recipe,
			tags: mergedTags
		};
	});
	return {
		recipes: updatedCount > 0 ? nextRecipes : [...recipes],
		updatedCount,
		cappedRecipeCount,
		skippedTagCount
	};
}

const QUANTITY_INPUT_CHARS = /^[\d\s./⁄\-¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]+$/;
const QUANTITY_SENTINEL = '__qty__';

export function parseDraftIngredientQuantity(
	raw: string | number | null | undefined
): number | undefined {
	if (typeof raw === 'number') {
		return Number.isFinite(raw) && raw > 0 ? raw : undefined;
	}
	if (typeof raw !== 'string') return undefined;
	const trimmed = raw.trim();
	if (!trimmed || !QUANTITY_INPUT_CHARS.test(trimmed)) return undefined;
	const parsed = parseIngredientLines(`${trimmed} ${QUANTITY_SENTINEL}`);
	if (
		parsed.length !== 1 ||
		parsed[0].name !== QUANTITY_SENTINEL ||
		parsed[0].unit !== 'each' ||
		!Number.isFinite(parsed[0].quantity) ||
		parsed[0].quantity <= 0
	) {
		return undefined;
	}
	return parsed[0].quantity;
}

export function formatDraftQuantityInput(quantity: number | null | undefined): string {
	return typeof quantity === 'number' && Number.isFinite(quantity) ? String(quantity) : '';
}

function stripTrailingCategoryBracket(segment: string, parsedName: string): string {
	const trimmed = segment.trim();
	if (!trimmed.endsWith(']') || parsedName.endsWith(']')) return trimmed;
	const openIdx = trimmed.lastIndexOf('[');
	if (openIdx <= 0 || trimmed.slice(openIdx + 1, -1).includes('[')) return trimmed;
	return trimmed.slice(0, openIdx).trim();
}

export function parseDraftIngredientLines(input: string): RecipeIngredient[] {
	const bounded = input.slice(0, 20_000);
	const results: RecipeIngredient[] = [];
	let currentSection = '';
	for (const rawLine of bounded.split(/\r?\n/)) {
		const classified = classifyIngredientSourceLine(rawLine);
		if (classified.kind === 'skip') continue;
		if (classified.kind === 'section') {
			currentSection = classified.section;
			continue;
		}
		for (const rawSegment of splitIngredientSegments(classified.line)) {
			const domainParsed = parseIngredientLine(rawSegment);
			if (!domainParsed) continue;
			const cleanSegment = stripTrailingCategoryBracket(rawSegment, domainParsed.name);
			const { ingredient } = parseRecipeIngredientLine(cleanSegment);
			const sameUnit = unitInfo(ingredient.unit).display === unitInfo(domainParsed.unit).display;
			const quantity =
				sameUnit && Math.abs(ingredient.quantity - domainParsed.quantity) < 0.001
					? domainParsed.quantity
					: ingredient.quantity;
			const note = ingredient.note?.trim();
			results.push({
				name: ingredient.name,
				quantity,
				unit: ingredient.unit,
				...(note ? { note } : {}),
				...(currentSection ? { section: currentSection } : {})
			});
		}
	}
	return results;
}

function isBlankDefaultIngredient(item: RecipeIngredient): boolean {
	const unit = item.unit.trim();
	return (
		item.name.trim() === '' &&
		!(item.note ?? '').trim() &&
		!(item.section ?? '').trim() &&
		item.quantity === 1 &&
		(unit === 'piece' || unit === 'each' || unit === '')
	);
}

export type PasteIngredientsResult =
	| { ok: true; ingredients: RecipeIngredient[]; firstInsertedIndex: number }
	| { ok: false; error: string };

export function applyPastedIngredientLines(
	existing: readonly RecipeIngredient[],
	rawInput: string,
	options?: { replaceIndex?: number }
): PasteIngredientsResult {
	const bounded = rawInput.slice(0, 20_000);
	if (!/[^\s,;]+/.test(bounded)) {
		return { ok: false, error: 'Enter at least one ingredient line to add.' };
	}
	const parsed = parseDraftIngredientLines(bounded);
	if (!parsed.length) {
		return {
			ok: false,
			error: 'Enter at least one valid ingredient with a quantity above zero.'
		};
	}
	if (options?.replaceIndex !== undefined) {
		const idx = options.replaceIndex;
		if (idx >= 0 && idx < existing.length) {
			const target = existing[idx];
			const replaceTarget = target.name.trim() === '' && !(target.note ?? '').trim();
			const inheritedSection = replaceTarget ? target.section?.trim() : undefined;
			const inserted = inheritedSection
				? parsed.map((item) => (item.section ? item : { ...item, section: inheritedSection }))
				: parsed;
			const before = existing.slice(0, replaceTarget ? idx : idx + 1);
			const after = existing.slice(idx + 1);
			const combined = [...before, ...inserted, ...after];
			if (combined.length > MAX_DRAFT_INGREDIENTS) {
				return {
					ok: false,
					error: `Use ${MAX_DRAFT_INGREDIENTS} ingredients or fewer.`
				};
			}
			return {
				ok: true,
				ingredients: combined,
				firstInsertedIndex: before.length
			};
		}
	}
	const kept = existing.filter((item) => !isBlankDefaultIngredient(item));
	const combined = [...kept, ...parsed];
	if (combined.length > MAX_DRAFT_INGREDIENTS) {
		return {
			ok: false,
			error: `Use ${MAX_DRAFT_INGREDIENTS} ingredients or fewer.`
		};
	}
	return {
		ok: true,
		ingredients: combined,
		firstInsertedIndex: kept.length
	};
}

export type PasteStepsResult =
	| { ok: true; steps: string[]; stepSections?: string[]; firstInsertedIndex: number }
	| { ok: false; error: string };

export function parsePastedSteps(rawText: string): string[] {
	return parseStepSourceLines(rawText.slice(0, 20_000).split(/\r?\n/)).steps;
}

function parsePastedStepsAndSections(rawText: string): {
	steps: string[];
	stepSections: string[];
} {
	return parseStepSourceLines(rawText.slice(0, 20_000).split(/\r?\n/));
}

export function applyPastedSteps(
	existing: readonly string[],
	rawText: string,
	options?: { limit?: number; replaceIndex?: number; stepSections?: readonly string[] }
): PasteStepsResult {
	const limit = options?.limit ?? MAX_DRAFT_STEPS;
	const bounded = rawText.slice(0, 20_000);
	if (!bounded.trim()) {
		return { ok: false, error: 'Enter at least one cooking step to add.' };
	}
	const { steps: parsed, stepSections: parsedSections } = parsePastedStepsAndSections(bounded);
	if (parsed.length === 0) {
		return { ok: false, error: 'Enter at least one cooking step to add.' };
	}
	const trackSections = options?.stepSections !== undefined;
	const existingSections = trackSections
		? padStepSections(options.stepSections, existing.length)
		: undefined;
	if (options?.replaceIndex !== undefined) {
		const idx = options.replaceIndex;
		if (idx >= 0 && idx < existing.length) {
			const replaceTarget = existing[idx].trim() === '';
			const before = existing.slice(0, replaceTarget ? idx : idx + 1);
			const after = existing.slice(idx + 1);
			const combined = [...before, ...parsed, ...after];
			if (combined.length > limit) {
				return { ok: false, error: `Use ${limit} steps or fewer.` };
			}
			let combinedSections: string[] | undefined;
			if (existingSections) {
				const inherited = replaceTarget ? existingSections[idx].trim() : '';
				const insertedSections = inherited
					? parsedSections.map((sec) => sec || inherited)
					: parsedSections;
				const nextSections = [
					...existingSections.slice(0, replaceTarget ? idx : idx + 1),
					...insertedSections,
					...existingSections.slice(idx + 1)
				];
				if (nextSections.some((entry) => entry.length > 0)) {
					combinedSections = nextSections;
				}
			}
			return {
				ok: true,
				steps: combined,
				...(combinedSections ? { stepSections: combinedSections } : {}),
				firstInsertedIndex: before.length
			};
		}
	}
	const replaceStarter =
		existing.length === 0 || (existing.length === 1 && existing[0].trim() === '');
	const base = replaceStarter ? [] : [...existing];
	const combined = [...base, ...parsed];
	if (combined.length > limit) {
		return { ok: false, error: `Use ${limit} steps or fewer.` };
	}
	let combinedSections: string[] | undefined;
	if (existingSections) {
		const starterSection =
			replaceStarter && existing.length === 1 ? existingSections[0].trim() : '';
		const insertedSections = starterSection
			? parsedSections.map((sec) => sec || starterSection)
			: parsedSections;
		const nextSections = [...(replaceStarter ? [] : existingSections), ...insertedSections];
		if (nextSections.some((entry) => entry.length > 0)) {
			combinedSections = nextSections;
		}
	}
	return {
		ok: true,
		steps: combined,
		...(combinedSections ? { stepSections: combinedSections } : {}),
		firstInsertedIndex: base.length
	};
}

export function insertDraftItem<T>(
	items: readonly T[],
	afterIndex: number,
	item: T,
	limit: number
): { items: T[]; index: number } | null {
	if (items.length >= limit) return null;
	const index = Math.max(0, Math.min(items.length, afterIndex + 1));
	const next = [...items];
	next.splice(index, 0, item);
	return { items: next, index };
}

export function moveDraftItem<T>(
	items: readonly T[],
	index: number,
	direction: -1 | 1
): { items: T[]; index: number } | null {
	const targetIndex = index + direction;
	if (index < 0 || index >= items.length || targetIndex < 0 || targetIndex >= items.length) {
		return null;
	}
	const next = [...items];
	[next[index], next[targetIndex]] = [next[targetIndex], next[index]];
	return { items: next, index: targetIndex };
}

function padStepSections(stepSections: readonly string[] | undefined, stepCount: number): string[] {
	return Array.from({ length: stepCount }, (_, i) =>
		typeof stepSections?.[i] === 'string' ? stepSections[i] : ''
	);
}

export function setDraftStepSection(
	stepSections: readonly string[] | undefined,
	stepCount: number,
	index: number,
	value: string
): string[] | undefined {
	if (index < 0 || index >= stepCount) return stepSections ? [...stepSections] : undefined;
	const next = padStepSections(stepSections, stepCount);
	next[index] = value;
	return next.some((entry) => entry.length > 0) ? next : undefined;
}

export function insertDraftStep(
	steps: readonly string[],
	stepSections: readonly string[] | undefined,
	afterIndex: number,
	limit = MAX_DRAFT_STEPS
): { steps: string[]; stepSections?: string[]; index: number } | null {
	const inserted = insertDraftItem(steps, afterIndex, '', limit);
	if (!inserted) return null;
	if (!stepSections?.some((entry) => entry.length > 0)) {
		return { steps: inserted.items, index: inserted.index };
	}
	const nextSections = padStepSections(stepSections, steps.length);
	nextSections.splice(inserted.index, 0, '');
	return { steps: inserted.items, stepSections: nextSections, index: inserted.index };
}

export function moveDraftStep(
	steps: readonly string[],
	stepSections: readonly string[] | undefined,
	index: number,
	direction: -1 | 1
): { steps: string[]; stepSections?: string[]; index: number } | null {
	const moved = moveDraftItem(steps, index, direction);
	if (!moved) return null;
	if (!stepSections?.some((entry) => entry.length > 0)) {
		return { steps: moved.items, index: moved.index };
	}
	const nextSections = padStepSections(stepSections, steps.length);
	[nextSections[index], nextSections[moved.index]] = [
		nextSections[moved.index],
		nextSections[index]
	];
	return { steps: moved.items, stepSections: nextSections, index: moved.index };
}

export function removeDraftStep(
	steps: readonly string[],
	stepSections: readonly string[] | undefined,
	index: number
): { steps: string[]; stepSections?: string[] } {
	const nextSteps = steps.filter((_, i) => i !== index);
	if (!stepSections?.length) return { steps: nextSteps };
	const nextSections = padStepSections(stepSections, steps.length).filter((_, i) => i !== index);
	return {
		steps: nextSteps,
		...(nextSections.some((entry) => entry.length > 0) ? { stepSections: nextSections } : {})
	};
}

export function normalizeDraftIngredients(
	ingredients: readonly RecipeIngredient[]
): RecipeIngredient[] {
	return ingredients.map(({ note, section, ...item }) => {
		const cleanNote = typeof note === 'string' ? note.trim() : '';
		const cleanSection = typeof section === 'string' ? section.trim() : '';
		return {
			...item,
			name: typeof item.name === 'string' ? item.name.trim() : '',
			unit: typeof item.unit === 'string' ? item.unit.trim() : '',
			...(cleanNote ? { note: cleanNote } : {}),
			...(cleanSection ? { section: cleanSection } : {})
		};
	});
}

export function normalizeDraftStepsAndSections(
	rawSteps: readonly string[],
	rawStepSections?: readonly string[]
): { steps: string[]; stepSections?: string[] } {
	const steps: string[] = [];
	const sections: string[] = [];
	for (let i = 0; i < rawSteps.length; i += 1) {
		const step = typeof rawSteps[i] === 'string' ? rawSteps[i].trim() : '';
		if (!step) continue;
		steps.push(step);
		const section = typeof rawStepSections?.[i] === 'string' ? rawStepSections[i].trim() : '';
		sections.push(section);
	}
	return {
		steps,
		...(sections.some(Boolean) ? { stepSections: sections } : {})
	};
}

function stringListEqual(
	a: readonly string[] | undefined,
	b: readonly string[] | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function finalizeAlignedStepSections(
	sections: readonly string[] | undefined,
	stepCount: number,
	padToSteps: boolean
): string[] | undefined {
	if (!sections?.length || stepCount <= 0) return undefined;
	const bounded = sections
		.slice(0, stepCount)
		.map((entry) => (typeof entry === 'string' ? entry : ''));
	if (!bounded.some((entry) => entry.length > 0)) return undefined;
	return padToSteps ? padStepSections(bounded, stepCount) : bounded;
}

function mapBaseStepsToEditedSteps(
	baseSteps: readonly string[],
	editedSteps: readonly string[]
): Map<number, number> {
	const m = baseSteps.length;
	const n = editedSteps.length;
	const oldToNew = new Map<number, number>();
	if (m === 0 || n === 0) return oldToNew;

	const normBase = baseSteps.map((s) => s.trim());
	const normEdited = editedSteps.map((s) => s.trim());

	const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
	for (let i = m - 1; i >= 0; i -= 1) {
		for (let j = n - 1; j >= 0; j -= 1) {
			dp[i][j] =
				normBase[i] === normEdited[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}

	const usedOld = new Set<number>();
	const usedNew = new Set<number>();
	const anchors: Array<[number, number]> = [[-1, -1]];
	let ci = 0;
	let cj = 0;
	while (ci < m && cj < n) {
		if (normBase[ci] === normEdited[cj]) {
			oldToNew.set(ci, cj);
			usedOld.add(ci);
			usedNew.add(cj);
			anchors.push([ci, cj]);
			ci += 1;
			cj += 1;
		} else if (dp[ci + 1][cj] >= dp[ci][cj + 1]) {
			ci += 1;
		} else {
			cj += 1;
		}
	}
	anchors.push([m, n]);

	// Match uniquely moved steps whose normalized text appears once in unmatched base and edited slots.
	const unmatchedNewByText = new Map<string, number | null>();
	for (let j = 0; j < n; j += 1) {
		if (usedNew.has(j) || !normEdited[j]) continue;
		const key = normEdited[j];
		unmatchedNewByText.set(key, unmatchedNewByText.has(key) ? null : j);
	}
	const unmatchedOldByText = new Map<string, number | null>();
	for (let i = 0; i < m; i += 1) {
		if (usedOld.has(i) || !normBase[i]) continue;
		const key = normBase[i];
		unmatchedOldByText.set(key, unmatchedOldByText.has(key) ? null : i);
	}
	for (const [text, oldIdx] of unmatchedOldByText) {
		if (oldIdx === null) continue;
		const newIdx = unmatchedNewByText.get(text);
		if (newIdx !== undefined && newIdx !== null) {
			oldToNew.set(oldIdx, newIdx);
			usedOld.add(oldIdx);
			usedNew.add(newIdx);
		}
	}

	// Pair remaining in-place step text edits when an anchor gap has equal unmatched counts.
	for (let a = 0; a < anchors.length - 1; a += 1) {
		const [oldStart, newStart] = anchors[a];
		const [oldEnd, newEnd] = anchors[a + 1];
		const remOld: number[] = [];
		const remNew: number[] = [];
		for (let i = oldStart + 1; i < oldEnd; i += 1) {
			if (!usedOld.has(i)) remOld.push(i);
		}
		for (let j = newStart + 1; j < newEnd; j += 1) {
			if (!usedNew.has(j)) remNew.push(j);
		}
		if (remOld.length > 0 && remOld.length === remNew.length) {
			for (let k = 0; k < remOld.length; k += 1) {
				oldToNew.set(remOld[k], remNew[k]);
				usedOld.add(remOld[k]);
				usedNew.add(remNew[k]);
			}
		}
	}

	return oldToNew;
}

export type ReconciledStepSectionsResult = {
	stepSections: string[] | undefined;
	conflict: { primary: string[] | undefined; secondary: string[] | undefined } | null;
};

export function reconcileMergedStepSections(options: {
	baseSteps: readonly string[] | undefined;
	normalizedBaseSteps?: readonly string[];
	baseSections: readonly string[] | undefined;
	normalizedBaseSections?: readonly string[];
	primarySteps: readonly string[];
	primarySections: readonly string[] | undefined;
	secondarySteps: readonly string[];
	secondarySections: readonly string[] | undefined;
	mergedSteps: readonly string[];
	prefer: 'primary' | 'secondary';
	padToSteps?: boolean;
}): ReconciledStepSectionsResult {
	const {
		baseSteps,
		normalizedBaseSteps,
		baseSections,
		normalizedBaseSections,
		primarySteps,
		primarySections,
		secondarySteps,
		secondarySections,
		mergedSteps,
		prefer,
		padToSteps = false
	} = options;

	const primaryEditedSteps =
		!stringListEqual(primarySteps, baseSteps) &&
		!(normalizedBaseSteps !== undefined && stringListEqual(primarySteps, normalizedBaseSteps));
	const secondaryEditedSteps = !stringListEqual(secondarySteps, baseSteps);
	const stepsMatch =
		stringListEqual(primarySteps, secondarySteps) || (!primaryEditedSteps && !secondaryEditedSteps);

	if (stepsMatch) {
		const cleanPrimary = finalizeAlignedStepSections(
			primarySections,
			mergedSteps.length,
			padToSteps
		);
		const cleanSecondary = finalizeAlignedStepSections(
			secondarySections,
			mergedSteps.length,
			padToSteps
		);
		if (
			stringListEqual(primarySections, secondarySections) ||
			stringListEqual(cleanPrimary, cleanSecondary)
		) {
			return { stepSections: cleanSecondary, conflict: null };
		}
		if (
			stringListEqual(primarySections, baseSections) ||
			(normalizedBaseSections !== undefined &&
				stringListEqual(primarySections, normalizedBaseSections))
		) {
			return { stepSections: cleanSecondary, conflict: null };
		}
		if (stringListEqual(secondarySections, baseSections)) {
			return { stepSections: cleanPrimary, conflict: null };
		}
		const mergedAligned: string[] = new Array(mergedSteps.length);
		let hasConflict = false;
		for (let i = 0; i < mergedSteps.length; i += 1) {
			const oldSec = typeof baseSections?.[i] === 'string' ? baseSections[i] : '';
			const normOldSec =
				normalizedBaseSections !== undefined
					? typeof normalizedBaseSections[i] === 'string'
						? normalizedBaseSections[i]
						: ''
					: oldSec.trim();
			const pSec = typeof primarySections?.[i] === 'string' ? primarySections[i] : '';
			const sSec = typeof secondarySections?.[i] === 'string' ? secondarySections[i] : '';
			const pChanged = pSec !== oldSec && pSec !== normOldSec;
			const sChanged = sSec !== oldSec;
			if (!pChanged && sChanged) {
				mergedAligned[i] = sSec;
			} else if (pChanged && !sChanged) {
				mergedAligned[i] = pSec;
			} else if (!pChanged && !sChanged) {
				mergedAligned[i] = sSec;
			} else if (pSec === sSec) {
				mergedAligned[i] = sSec;
			} else {
				hasConflict = true;
				mergedAligned[i] = prefer === 'secondary' ? sSec : pSec;
			}
		}
		return {
			stepSections: finalizeAlignedStepSections(mergedAligned, mergedSteps.length, true),
			conflict: hasConflict ? { primary: cleanPrimary, secondary: cleanSecondary } : null
		};
	}

	if (primaryEditedSteps && secondaryEditedSteps) {
		const cleanPrimary = finalizeAlignedStepSections(
			primarySections,
			primarySteps.length,
			padToSteps
		);
		const cleanSecondary = finalizeAlignedStepSections(
			secondarySections,
			secondarySteps.length,
			padToSteps
		);
		const primaryChangedSec =
			!stringListEqual(primarySections, baseSections) &&
			!(
				normalizedBaseSections !== undefined &&
				stringListEqual(primarySections, normalizedBaseSections)
			);
		const secondaryChangedSec = !stringListEqual(secondarySections, baseSections);
		const hasSecConflict =
			primaryChangedSec && secondaryChangedSec && !stringListEqual(cleanPrimary, cleanSecondary);
		return {
			stepSections: prefer === 'secondary' ? cleanSecondary : cleanPrimary,
			conflict: hasSecConflict ? { primary: cleanPrimary, secondary: cleanSecondary } : null
		};
	}

	const editorIsPrimary = primaryEditedSteps;
	const editorSections = editorIsPrimary ? primarySections : secondarySections;
	const otherSections = editorIsPrimary ? secondarySections : primarySections;
	const otherChangedSections = editorIsPrimary
		? !stringListEqual(secondarySections, baseSections)
		: !stringListEqual(primarySections, baseSections) &&
			!(
				normalizedBaseSections !== undefined &&
				stringListEqual(primarySections, normalizedBaseSections)
			);

	if (!otherChangedSections) {
		return {
			stepSections: finalizeAlignedStepSections(editorSections, mergedSteps.length, padToSteps),
			conflict: null
		};
	}

	const oldToNew = mapBaseStepsToEditedSteps(baseSteps ?? [], mergedSteps);
	const newToOld = new Map<number, number>();
	for (const [oldIdx, newIdx] of oldToNew) {
		newToOld.set(newIdx, oldIdx);
	}

	const primaryAligned: string[] = new Array(mergedSteps.length);
	const secondaryAligned: string[] = new Array(mergedSteps.length);
	let hasConflict = false;

	for (let newIdx = 0; newIdx < mergedSteps.length; newIdx += 1) {
		const editorSec = typeof editorSections?.[newIdx] === 'string' ? editorSections[newIdx] : '';
		const oldIdx = newToOld.get(newIdx);
		if (oldIdx === undefined) {
			primaryAligned[newIdx] = editorSec;
			secondaryAligned[newIdx] = editorSec;
			continue;
		}
		const oldSec = typeof baseSections?.[oldIdx] === 'string' ? baseSections[oldIdx] : '';
		const normOldSec =
			normalizedBaseSections !== undefined
				? typeof normalizedBaseSections[oldIdx] === 'string'
					? normalizedBaseSections[oldIdx]
					: ''
				: oldSec.trim();
		const otherSec = typeof otherSections?.[oldIdx] === 'string' ? otherSections[oldIdx] : '';
		const editorChanged = editorIsPrimary
			? editorSec !== oldSec && editorSec !== normOldSec
			: editorSec !== oldSec;
		const otherChanged = editorIsPrimary
			? otherSec !== oldSec
			: otherSec !== oldSec && otherSec !== normOldSec;

		if (!editorChanged && otherChanged) {
			primaryAligned[newIdx] = otherSec;
			secondaryAligned[newIdx] = otherSec;
		} else if (editorChanged && !otherChanged) {
			primaryAligned[newIdx] = editorSec;
			secondaryAligned[newIdx] = editorSec;
		} else if (!editorChanged && !otherChanged) {
			primaryAligned[newIdx] = editorSec;
			secondaryAligned[newIdx] = editorSec;
		} else if (editorSec === otherSec) {
			primaryAligned[newIdx] = editorSec;
			secondaryAligned[newIdx] = editorSec;
		} else {
			hasConflict = true;
			primaryAligned[newIdx] = editorIsPrimary ? editorSec : otherSec;
			secondaryAligned[newIdx] = editorIsPrimary ? otherSec : editorSec;
		}
	}

	const cleanPrimary = finalizeAlignedStepSections(primaryAligned, mergedSteps.length, true);
	const cleanSecondary = finalizeAlignedStepSections(secondaryAligned, mergedSteps.length, true);
	return {
		stepSections: prefer === 'secondary' ? cleanSecondary : cleanPrimary,
		conflict: hasConflict ? { primary: cleanPrimary, secondary: cleanSecondary } : null
	};
}

export type RecipeEditorSnapshot = {
	draft: Recipe;
	tagsText: string;
	pasteText?: string;
	pasteStepsText?: string;
};

export function hasRecipeEditorChanges(
	initial: RecipeEditorSnapshot,
	current: RecipeEditorSnapshot
): boolean {
	const a = initial.draft;
	const b = current.draft;
	if (
		a.title !== b.title ||
		!Object.is(a.time, b.time) ||
		!Object.is(normalizeOptionalMinutes(a.prepTime), normalizeOptionalMinutes(b.prepTime)) ||
		!Object.is(normalizeOptionalMinutes(a.cookTime), normalizeOptionalMinutes(b.cookTime)) ||
		!Object.is(a.servings, b.servings) ||
		a.cuisine !== b.cuisine ||
		a.difficulty !== b.difficulty ||
		a.description !== b.description ||
		a.image !== b.image ||
		(a.source ?? '') !== (b.source ?? '') ||
		(a.sourceName ?? '') !== (b.sourceName ?? '') ||
		initial.tagsText !== current.tagsText ||
		(initial.pasteText ?? '').trim() !== (current.pasteText ?? '').trim() ||
		(initial.pasteStepsText ?? '').trim() !== (current.pasteStepsText ?? '').trim() ||
		a.ingredients.length !== b.ingredients.length ||
		a.steps.length !== b.steps.length
	) {
		return true;
	}
	for (let i = 0; i < a.ingredients.length; i++) {
		const left = a.ingredients[i];
		const right = b.ingredients[i];
		if (
			left.name !== right.name ||
			!Object.is(left.quantity, right.quantity) ||
			left.unit !== right.unit ||
			(left.note ?? '') !== (right.note ?? '') ||
			(left.section ?? '') !== (right.section ?? '')
		) {
			return true;
		}
	}
	const stepSectionSlots = Math.max(
		a.steps.length,
		b.steps.length,
		a.stepSections?.length ?? 0,
		b.stepSections?.length ?? 0
	);
	for (let i = 0; i < stepSectionSlots; i++) {
		if (i < a.steps.length && a.steps[i] !== b.steps[i]) return true;
		if ((a.stepSections?.[i] ?? '') !== (b.stepSections?.[i] ?? '')) return true;
	}
	for (const [key] of NUTRITION_FIELDS) {
		if (!Object.is(a.nutrition[key], b.nutrition[key])) return true;
	}
	return false;
}

type DisclosureLike = {
	open: boolean;
	parentElement: { closest(selector: string): unknown } | null;
};

export function openClosedImportNotes(control: { closest(selector: string): unknown }): boolean {
	let opened = false;
	let current = control.closest('details.import-notes') as DisclosureLike | null;
	while (current && typeof current === 'object' && 'open' in current) {
		if (!current.open) {
			current.open = true;
			opened = true;
		}
		current = (current.parentElement?.closest('details.import-notes') ??
			null) as DisclosureLike | null;
	}
	return opened;
}

export function controlLabelText(control: {
	getAttribute(name: string): string | null;
	closest(selector: string): unknown;
}): string {
	const aria = control.getAttribute('aria-label')?.trim();
	if (aria) return aria;
	const label = control.closest('label') as {
		cloneNode?: (deep?: boolean) => {
			querySelectorAll?: (selector: string) => Iterable<{ remove(): void }>;
			textContent?: string | null;
		};
		textContent?: string | null;
	} | null;
	if (label?.cloneNode) {
		const clone = label.cloneNode(true);
		if (clone.querySelectorAll) {
			for (const child of clone.querySelectorAll('input, textarea, select')) {
				child.remove();
			}
		}
		const text = clone.textContent?.trim();
		if (text) return text;
	} else if (label?.textContent?.trim()) {
		return label.textContent.trim();
	}
	return 'this field';
}

export function describeInvalidControl(control: {
	type?: string;
	min?: string;
	max?: string;
	validationMessage?: string;
	validity?: {
		valueMissing?: boolean;
		badInput?: boolean;
		rangeUnderflow?: boolean;
		rangeOverflow?: boolean;
	};
	getAttribute(name: string): string | null;
	closest(selector: string): unknown;
}): string {
	const name = controlLabelText(control);
	if (control.type === 'number') {
		const min = control.min !== undefined && control.min !== '' ? Number(control.min) : null;
		const max = control.max !== undefined && control.max !== '' ? Number(control.max) : null;
		if (min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max)) {
			if (min === 0) {
				return `Enter a number from 0 to ${max.toLocaleString('en-US')} for ${name}.`;
			}
			if (min >= 1) {
				return `Enter a number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')} for ${name}.`;
			}
			return `Enter a quantity greater than 0 and up to ${max.toLocaleString('en-US')} for ${name}.`;
		}
	}
	if (control.validity?.valueMissing) {
		return `Enter a value for ${name}.`;
	}
	const detail = control.validationMessage?.trim();
	return detail ? `${name}: ${detail}` : `Check the value for ${name}.`;
}

export type RecipeDraftBaseline = Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'>;

export function createDraftBaseline(recipe: RecipeDraftBaseline): RecipeDraftBaseline {
	return {
		servings: recipe.servings,
		ingredients: recipe.ingredients.map((item) => ({
			name: item.name.trim(),
			quantity: item.quantity,
			unit: item.unit.trim()
		})),
		nutrition: { ...recipe.nutrition }
	};
}

export function isValidServings(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= MIN_SERVINGS &&
		value <= MAX_SERVINGS
	);
}

export function isValidNutrition(nutrition: Recipe['nutrition'] | null | undefined): boolean {
	if (!nutrition || typeof nutrition !== 'object') return false;
	return NUTRITION_FIELDS.every(([key]) => {
		const value = nutrition[key];
		return (
			typeof value === 'number' &&
			Number.isFinite(value) &&
			value >= 0 &&
			value <= MAX_NUTRITION_VALUE
		);
	});
}

function sameIngredients(a: RecipeIngredient[], b: RecipeIngredient[]): boolean {
	if (a.length !== b.length) return false;
	return a.every(
		(item, index) =>
			item.name.trim() === b[index].name.trim() &&
			item.quantity === b[index].quantity &&
			item.unit.trim() === b[index].unit.trim()
	);
}

export function hasIngredientsOrServingsChanged(
	draft: Pick<Recipe, 'servings' | 'ingredients'>,
	baseline: Pick<Recipe, 'servings' | 'ingredients'>
): boolean {
	return (
		draft.servings !== baseline.servings ||
		!sameIngredients(draft.ingredients, baseline.ingredients)
	);
}

export function hasNutritionChanged(
	nutrition: Recipe['nutrition'],
	baselineNutrition: Recipe['nutrition']
): boolean {
	return NUTRITION_FIELDS.some(([key]) => nutrition[key] !== baselineNutrition[key]);
}

export interface ResolveRecipeNutritionStaleInput {
	nutrition: Recipe['nutrition'];
	provenance?: Recipe['provenance'];
	previousStale?: boolean;
	quantitiesChanged: boolean;
	nutritionChanged: boolean;
	quantitiesMismatchNutritionSource?: boolean;
}

export function resolveRecipeNutritionStale(
	input: ResolveRecipeNutritionStaleInput
): boolean | undefined {
	if (hasZeroNutrition(input.nutrition)) {
		if (
			input.provenance === 'manual' ||
			input.nutritionChanged ||
			input.quantitiesChanged ||
			input.quantitiesMismatchNutritionSource
		) {
			return true;
		}
		return input.previousStale;
	}
	if (input.quantitiesMismatchNutritionSource) return true;
	if (input.nutritionChanged) return false;
	if (input.quantitiesChanged) return true;
	return input.previousStale;
}

export function isDraftNutritionStale(
	draft: Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'> & { nutritionStale?: boolean },
	baseline: RecipeDraftBaseline | null | undefined
): boolean {
	if (!baseline) return Boolean(draft.nutritionStale);
	if (hasNutritionChanged(draft.nutrition, baseline.nutrition)) return false;
	if (hasIngredientsOrServingsChanged(draft, baseline)) return true;
	return Boolean(draft.nutritionStale);
}

export function shouldOpenDraftNutrition(
	draft:
		| (Pick<Recipe, 'servings' | 'ingredients' | 'nutrition'> & { nutritionStale?: boolean })
		| null
		| undefined,
	baseline?: RecipeDraftBaseline | null
): boolean {
	if (!draft) return false;
	return !isValidNutrition(draft.nutrition) || isDraftNutritionStale(draft, baseline);
}

export type DraftValidationResult =
	| {
			ok: true;
			recipe: Recipe;
	  }
	| {
			ok: false;
			error: string;
			nutritionInvalid: boolean;
	  };

export function validateRecipeDraft(
	draft: Recipe,
	options?: {
		baseline?: RecipeDraftBaseline | null;
		assumptions?: string[];
		tagsText?: string;
		existingTags?: Iterable<string>;
	}
): DraftValidationResult {
	const title = typeof draft.title === 'string' ? draft.title.trim() : '';
	const image = typeof draft.image === 'string' ? draft.image.trim() : '';
	const source = typeof draft.source === 'string' ? draft.source.trim() : '';
	const tags =
		options?.tagsText !== undefined
			? parseDraftTags(options.tagsText, options.existingTags)
			: Array.isArray(draft.tags)
				? canonicalizeRecipeTagList(draft.tags, options?.existingTags)
				: [];
	const ingredients = Array.isArray(draft.ingredients)
		? normalizeDraftIngredients(draft.ingredients)
		: [];
	const rawSteps = Array.isArray(draft.steps) ? draft.steps : [];
	const rawStepSections = Array.isArray(draft.stepSections) ? draft.stepSections : undefined;
	const { steps, stepSections } = normalizeDraftStepsAndSections(rawSteps, rawStepSections);
	const rawStepSectionsValid =
		rawStepSections === undefined ||
		rawSteps.every((_, index) => {
			const entry = rawStepSections[index];
			return (
				entry === undefined ||
				(typeof entry === 'string' && entry.trim().length <= MAX_RECIPE_SECTION_LENGTH)
			);
		});
	const nutritionValid = isValidNutrition(draft.nutrition);
	const prepTime = normalizeOptionalMinutes(draft.prepTime);
	const cookTime = normalizeOptionalMinutes(draft.cookTime);
	const optionalDurationsValid =
		isValidOptionalMinutes(draft.prepTime) && isValidOptionalMinutes(draft.cookTime);
	const combinedSubTimes =
		(typeof prepTime === 'number' && Number.isInteger(prepTime) ? prepTime : 0) +
		(typeof cookTime === 'number' && Number.isInteger(cookTime) ? cookTime : 0);
	const subTimesWithinMax = !optionalDurationsValid || combinedSubTimes <= MAX_COOKING_TIME;
	const totalCoversSubTimes =
		!optionalDurationsValid ||
		!subTimesWithinMax ||
		(typeof draft.time === 'number' && draft.time >= combinedSubTimes);
	const rawSourceName = typeof draft.sourceName === 'string' ? draft.sourceName.trim() : '';
	const sourceNameValid =
		draft.sourceName === undefined ||
		(typeof draft.sourceName === 'string' && rawSourceName.length <= MAX_RECIPE_SOURCE_NAME_LENGTH);
	const sourceUrlValid =
		draft.source === undefined ||
		(typeof draft.source === 'string' && isPublicHttpsSourceUrl(source));
	const imageValid = !image || COVER_PATH.test(image) || isPublicHttpsUrl(image);
	const tagsValid = tags.length <= 30 && tags.every((tag) => tag.length <= 100);
	const coreValid =
		title.length >= 1 &&
		title.length <= 200 &&
		typeof draft.description === 'string' &&
		draft.description.length <= 10_000 &&
		typeof draft.cuisine === 'string' &&
		draft.cuisine.length <= 100 &&
		typeof draft.difficulty === 'string' &&
		draft.difficulty.length <= 80 &&
		imageValid &&
		sourceUrlValid &&
		tagsValid &&
		typeof draft.time === 'number' &&
		Number.isInteger(draft.time) &&
		draft.time >= 1 &&
		draft.time <= MAX_COOKING_TIME &&
		optionalDurationsValid &&
		subTimesWithinMax &&
		totalCoversSubTimes &&
		isValidServings(draft.servings) &&
		ingredients.length >= 1 &&
		ingredients.length <= MAX_DRAFT_INGREDIENTS &&
		ingredients.every(
			(item) =>
				item.name.length >= 1 &&
				item.name.length <= 100 &&
				item.unit.length >= 1 &&
				item.unit.length <= 40 &&
				(item.note === undefined || item.note.length <= MAX_INGREDIENT_NOTE_LENGTH) &&
				(item.section === undefined || item.section.length <= MAX_RECIPE_SECTION_LENGTH) &&
				typeof item.quantity === 'number' &&
				Number.isFinite(item.quantity) &&
				item.quantity >= MIN_INGREDIENT_QUANTITY &&
				item.quantity <= MAX_INGREDIENT_QUANTITY
		) &&
		steps.length >= 1 &&
		steps.length <= MAX_DRAFT_STEPS &&
		steps.every((step) => step.length <= 10_000) &&
		rawStepSectionsValid;

	if (!coreValid || !nutritionValid || !sourceNameValid || !sourceUrlValid) {
		const error =
			!coreValid && !nutritionValid
				? 'Check the title, cooking time, whole servings (1–10,000), ingredient quantities (0.000001–1,000,000), cooking steps, and nutrition values.'
				: !nutritionValid
					? 'Enter nutrition values between 0 and 1,000,000 for every field.'
					: !subTimesWithinMax
						? 'Combined prep and cook time cannot exceed 100,000 minutes.'
						: !totalCoversSubTimes
							? `Total cooking time must be at least ${combinedSubTimes} minutes to cover prep and cook time.`
							: !sourceNameValid
								? 'Keep source under 200 characters.'
								: !sourceUrlValid
									? 'Use a public HTTPS source link without credentials, or leave it blank.'
									: 'Add a title, whole cooking time and servings (1–10,000), at least one ingredient with a quantity (0.000001–1,000,000) and unit, and a cooking step.';
		return {
			ok: false,
			error,
			nutritionInvalid: !nutritionValid
		};
	}

	const nutritionStale = isDraftNutritionStale({ ...draft, ingredients }, options?.baseline);
	const {
		prepTime: _rawPrep,
		cookTime: _rawCook,
		stepSections: _ignoredStepSections,
		source: _rawSource,
		sourceName: _rawSourceName,
		...restDraft
	} = draft;
	return {
		ok: true,
		recipe: {
			...restDraft,
			...(prepTime !== undefined ? { prepTime } : {}),
			...(cookTime !== undefined ? { cookTime } : {}),
			title,
			description: draft.description.trim().slice(0, 10_000),
			image,
			cuisine: draft.cuisine.trim().slice(0, 100),
			difficulty: draft.difficulty.trim().slice(0, 80),
			tags,
			ingredients,
			steps,
			...(stepSections ? { stepSections } : {}),
			nutrition: { ...draft.nutrition },
			...(source ? { source } : {}),
			...(rawSourceName ? { sourceName: rawSourceName } : {}),
			...(options?.assumptions !== undefined
				? {
						importNotes: options.assumptions
							.map((note) => note.trim().slice(0, 300))
							.filter(Boolean)
							.slice(0, 30)
					}
				: {}),
			nutritionStale,
			saved: true
		}
	};
}

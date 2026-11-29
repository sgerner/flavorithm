import type { Preferences } from './types.ts';

export const MAX_ALLERGIES_LENGTH = 2_000;

export const COOKING_TIME_VALUES = [15, 30, 45, 60, 120] as const;
export type CookingTimeOption = (typeof COOKING_TIME_VALUES)[number];

export const COOKING_TIME_OPTIONS: ReadonlyArray<{
	value: CookingTimeOption;
	label: string;
	shortLabel: string;
}> = [
	{ value: 15, label: '15 minutes', shortLabel: '15 min' },
	{ value: 30, label: '30 minutes', shortLabel: '30 min' },
	{ value: 45, label: '45 minutes', shortLabel: '45 min' },
	{ value: 60, label: '60 minutes', shortLabel: '60 min' },
	{ value: 120, label: '120 minutes', shortLabel: '120 min' }
];

export const DIET_VALUES = [
	'none',
	'vegetarian',
	'vegan',
	'pescatarian',
	'gluten-free',
	'dairy-free',
	'low-carb'
] as const;
export type CanonicalDiet = (typeof DIET_VALUES)[number];

export const DIET_OPTIONS: ReadonlyArray<{ value: CanonicalDiet; label: string }> = [
	{ value: 'none', label: 'No dietary restriction' },
	{ value: 'vegetarian', label: 'Vegetarian' },
	{ value: 'vegan', label: 'Vegan' },
	{ value: 'pescatarian', label: 'Pescatarian' },
	{ value: 'gluten-free', label: 'Gluten-free' },
	{ value: 'dairy-free', label: 'Dairy-free' },
	{ value: 'low-carb', label: 'Low-carb' }
];

export const COMPLEXITY_VALUES = ['Easy', 'Moderate', 'Adventurous'] as const;
export type ComplexityOption = (typeof COMPLEXITY_VALUES)[number];

const NONE_DIET_ALIASES = new Set([
	'none',
	'any',
	'flexible',
	'no-preference',
	'no-dietary-restriction',
	'a-bit-of-everything'
]);

const CANONICAL_DIET_SET = new Set<string>(DIET_VALUES);
const DIET_LABEL_BY_VALUE = new Map<string, string>(
	DIET_OPTIONS.map((option) => [option.value, option.label])
);

/** Normalize legacy capitalized or spaced diet strings on read while preserving custom strings within bounds. */
export function normalizeDiet(value: unknown, fallback = 'none'): string {
	if (typeof value !== 'string') {
		return fallback === value ? 'none' : normalizeDiet(fallback, 'none');
	}
	const trimmed = value.trim().slice(0, 200);
	if (!trimmed) return 'none';
	const key = trimmed
		.toLowerCase()
		.replace(/[\s_]+/g, '-')
		.replace(/-+/g, '-');
	if (NONE_DIET_ALIASES.has(key)) return 'none';
	if (CANONICAL_DIET_SET.has(key)) return key;
	return trimmed;
}

/** Normalize a diet value to a canonical picker option so UI selects never go blank. */
export function normalizeDietOption(value: unknown): CanonicalDiet {
	const normalized = normalizeDiet(value, 'none');
	return CANONICAL_DIET_SET.has(normalized) ? (normalized as CanonicalDiet) : 'none';
}

/** Normalize a cooking time value to a supported picker option so controls never go blank. */
export function normalizeCookingTimeOption(
	value: unknown,
	fallback: CookingTimeOption = 45
): CookingTimeOption {
	const numeric =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
	return COOKING_TIME_VALUES.reduce((closest, candidate) =>
		Math.abs(candidate - numeric) < Math.abs(closest - numeric) ? candidate : closest
	);
}

/** Normalize a complexity string to one of the canonical picker options. */
export function normalizeComplexityOption(
	value: unknown,
	fallback: ComplexityOption = 'Easy'
): ComplexityOption {
	if (typeof value !== 'string') return fallback;
	const cleaned = value.toLowerCase().trim().replace(/\s+/g, ' ');
	if (/easy|simple|beginner|low/.test(cleaned)) return 'Easy';
	if (/moderate|medium|intermediate/.test(cleaned)) return 'Moderate';
	if (/adventurous|hard|challenging|advanced|high|ambitious|complex/.test(cleaned)) {
		return 'Adventurous';
	}
	return fallback;
}

export function normalizeAllergies(value: unknown, fallback = ''): string {
	return typeof value === 'string'
		? value.slice(0, MAX_ALLERGIES_LENGTH)
		: fallback.slice(0, MAX_ALLERGIES_LENGTH);
}

export function hasActiveDiet(diet: unknown): boolean {
	return normalizeDiet(diet, 'none') !== 'none';
}

export function hasActiveDietaryRestrictions(
	preferences: Pick<Preferences, 'diet' | 'allergies'>
): boolean {
	return (
		hasActiveDiet(preferences.diet) || normalizeAllergies(preferences.allergies).trim().length > 0
	);
}

export function formatDietLabel(diet: unknown): string {
	const normalized = normalizeDiet(diet, 'none');
	return DIET_LABEL_BY_VALUE.get(normalized) ?? normalized;
}

export type GenerateDraft = {
	maxTime: CookingTimeOption;
	diet: CanonicalDiet;
	allergies: string;
};

export function createGenerateDraft(
	preferences: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): GenerateDraft {
	return {
		maxTime: normalizeCookingTimeOption(preferences.maxTime),
		diet: normalizeDietOption(preferences.diet),
		allergies: normalizeAllergies(preferences.allergies)
	};
}

export function mergeGeneratePreferences(
	preferences: Preferences,
	draft: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): Preferences {
	return {
		...preferences,
		maxTime: draft.maxTime,
		diet: normalizeDiet(draft.diet),
		allergies: normalizeAllergies(draft.allergies).trim()
	};
}

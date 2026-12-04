export const DIETARY_STYLE_OPTIONS = [
	{ value: 'none', label: 'No dietary restriction' },
	{ value: 'vegetarian', label: 'Vegetarian' },
	{ value: 'vegan', label: 'Vegan' },
	{ value: 'pescatarian', label: 'Pescatarian' },
	{ value: 'gluten-free', label: 'Gluten-free' },
	{ value: 'dairy-free', label: 'Dairy-free' },
	{ value: 'low-carb', label: 'Low-carb' }
] as const;

export type DietaryStyleId = (typeof DIETARY_STYLE_OPTIONS)[number]['value'];

const STANDARD_DIETARY_STYLE_SET = new Set<string>(
	DIETARY_STYLE_OPTIONS.map((option) => option.value)
);

const LEGACY_DIETARY_STYLE_MAP = new Map<string, DietaryStyleId>([
	['none', 'none'],
	['any', 'none'],
	['flexible', 'none'],
	['no preference', 'none'],
	['no-preference', 'none'],
	['no dietary restriction', 'none'],
	['no dietary restrictions', 'none'],
	['a bit of everything', 'none'],
	['vegetarian', 'vegetarian'],
	['vegan', 'vegan'],
	['pescatarian', 'pescatarian'],
	['pescetarian', 'pescatarian'],
	['gluten-free', 'gluten-free'],
	['gluten free', 'gluten-free'],
	['dairy-free', 'dairy-free'],
	['dairy free', 'dairy-free'],
	['low-carb', 'low-carb'],
	['low carb', 'low-carb']
]);

export function isStandardDietaryStyle(value: string): value is DietaryStyleId {
	return STANDARD_DIETARY_STYLE_SET.has(value);
}

export function normalizeDietaryStyle(value: unknown, fallback = 'none'): string {
	if (typeof value !== 'string') return fallback;
	const clamped = value.slice(0, 200);
	const trimmed = clamped.trim();
	if (!trimmed) return 'none';
	const key = trimmed.toLowerCase().replace(/[\s_]+/g, ' ');
	const mapped = LEGACY_DIETARY_STYLE_MAP.get(key);
	if (mapped !== undefined) {
		return mapped;
	}
	return trimmed;
}

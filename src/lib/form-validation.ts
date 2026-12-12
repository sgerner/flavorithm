import {
	formatRecipeQuantity,
	parseCalendarDate,
	parseIngredientLine,
	splitIngredientSegments
} from './domain.ts';
import { extractRecipeUrlFromText } from './recipe-scraper.ts';
import {
	MAX_COOKING_TIME,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	MAX_INGREDIENT_QUANTITY,
	MAX_NUTRITION_VALUE,
	MAX_RECIPE_SOURCE_NAME_LENGTH,
	MAX_RECIPE_SOURCE_URL_LENGTH,
	MAX_SERVINGS,
	MIN_INGREDIENT_QUANTITY,
	MIN_SERVINGS,
	NUTRITION_FIELDS,
	isPublicHttpsSourceUrl,
	isPublicHttpsUrl,
	isValidServings,
	parseDraftTags,
	validateHttpsUrl
} from './recipe-draft.ts';
import type { Recipe } from './types.ts';

export { NUTRITION_FIELDS };

export type FieldIds = {
	id: string;
	labelId: string;
	helpId: string;
	errorId: string;
};

export type FieldControlProps = {
	id: string;
	'aria-describedby'?: string;
	'aria-invalid': 'true' | 'false';
};

export type FieldAriaOptions = {
	hasHelp?: boolean;
	helpIds?: (string | false | null | undefined)[];
	error?: string | boolean | null;
	errorId?: string;
	invalid?: boolean;
};

export function fieldIds(baseId: string): FieldIds {
	const id = baseId.trim();
	return {
		id,
		labelId: `${id}-label`,
		helpId: `${id}-help`,
		errorId: `${id}-error`
	};
}

export function describeBy(...ids: (string | false | null | undefined)[]): string | undefined {
	const seen = new Set<string>();
	const ordered: string[] = [];
	for (const raw of ids) {
		if (typeof raw !== 'string') continue;
		for (const token of raw.trim().split(/\s+/)) {
			if (token && !seen.has(token)) {
				seen.add(token);
				ordered.push(token);
			}
		}
	}
	return ordered.length ? ordered.join(' ') : undefined;
}

export function fieldAria(baseId: string, options: FieldAriaOptions = {}) {
	const ids = fieldIds(baseId);
	const externalErrorId = options.errorId?.trim() || undefined;
	const hasErrorText = typeof options.error === 'string' && options.error.trim().length > 0;
	const isInvalid = Boolean(options.invalid || hasErrorText || options.error === true);
	const describedBy = describeBy(
		options.hasHelp ? ids.helpId : undefined,
		...(options.helpIds ?? []),
		hasErrorText ? ids.errorId : undefined,
		isInvalid ? externalErrorId : undefined
	);
	const props: FieldControlProps = {
		id: ids.id,
		...(describedBy ? { 'aria-describedby': describedBy } : {}),
		'aria-invalid': isInvalid ? 'true' : 'false'
	};
	return {
		...ids,
		errorId: hasErrorText ? ids.errorId : (externalErrorId ?? ids.errorId),
		describedBy,
		invalid: isInvalid,
		props
	};
}

export function focusFirstInvalid(container: ParentNode | null | undefined): HTMLElement | null {
	if (!container) return null;
	const target = container.querySelector<HTMLElement>(
		'input[aria-invalid="true"]:not([disabled]),select[aria-invalid="true"]:not([disabled]),textarea[aria-invalid="true"]:not([disabled]),[aria-invalid="true"][tabindex]:not([disabled])'
	);
	if (!target) return null;
	let details = target.closest?.('details') ?? null;
	while (details) {
		(details as HTMLDetailsElement).open = true;
		details = details.parentElement?.closest?.('details') ?? null;
	}
	const row = target.closest?.(
		'.field, .search-picker, .picker-servings-bar, .draft-ingredient, .draft-step, .staged-scan-row'
	) as HTMLElement | null;
	(row ?? target).scrollIntoView?.({ block: 'nearest' });
	target.focus({ preventScroll: true });
	return target;
}

export const MAX_MEAL_NOTE_LENGTH = 200;

export function validateMealNote(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) {
		return 'Enter a note from 1 to 200 characters.';
	}
	if (trimmed.length > MAX_MEAL_NOTE_LENGTH) {
		return `Keep notes to ${MAX_MEAL_NOTE_LENGTH} characters or fewer.`;
	}
	return '';
}

export function validateOptionalMealNote(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) {
		return '';
	}
	if (trimmed.length > MAX_MEAL_NOTE_LENGTH) {
		return `Keep notes to ${MAX_MEAL_NOTE_LENGTH} characters or fewer.`;
	}
	return '';
}

export function validateMealDate(value: string, minDate?: string): string {
	const trimmed = value.trim();
	if (!trimmed) {
		return 'Choose a date for this meal.';
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
			? 'Choose a valid calendar date.'
			: 'Choose a date for this meal.';
	}
	if (!parseCalendarDate(value)) {
		return 'Choose a valid calendar date.';
	}
	if (minDate && /^\d{4}-\d{2}-\d{2}$/.test(minDate) && value < minDate) {
		return 'Choose today or a later date for this meal.';
	}
	return '';
}

export function validatePlannedServings(value: unknown): string {
	if (!isValidServings(value)) {
		return `Enter a number from ${MIN_SERVINGS} to ${MAX_SERVINGS.toLocaleString('en-US')} servings.`;
	}
	return '';
}

export function validateLeftoverServings(value: unknown, plannedServings: number): string {
	const max =
		typeof plannedServings === 'number' &&
		Number.isFinite(plannedServings) &&
		plannedServings >= 0 &&
		plannedServings <= MAX_SERVINGS
			? plannedServings
			: MAX_SERVINGS;
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
		return `Enter a number from 0 to ${max.toLocaleString('en-US')} servings.`;
	}
	return '';
}

export function validateRecipeLink(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return '';
	if (trimmed.length > 2_048) {
		return 'Keep the public https:// recipe link under 2,048 characters.';
	}
	const extracted = extractRecipeUrlFromText(trimmed);
	if (extracted.urlCount > 1) {
		return 'Enter a single public https:// recipe link.';
	}
	if (!extracted.url) {
		if (extracted.hasUnsupportedScheme) {
			return 'Enter a public https:// recipe link. HTTP and other schemes are not supported.';
		}
		return 'Enter a valid public https:// recipe link, or leave it blank.';
	}
	const check = validateHttpsUrl(extracted.url, { requireStandardPort: true });
	if (!check.ok) {
		switch (check.reason) {
			case 'protocol':
				return 'Enter a public https:// recipe link. HTTP and other schemes are not supported.';
			case 'credentials':
				return 'Enter a public https:// recipe link without embedded credentials.';
			case 'port':
				return 'Enter a public https:// recipe link on the standard HTTPS port.';
			case 'host':
				return 'Enter a public https:// recipe link. Local and private network addresses cannot be fetched.';
			default:
				return 'Enter a valid public https:// recipe link, or leave it blank.';
		}
	}
	return '';
}

export const MAX_THINKING_BUDGET_TOKENS = 32_768;

export function validateThinkingBudget(
	value: string | number | null | undefined,
	bounds?: { budgetMin?: number; budgetMax?: number } | null,
	options?: { enabled?: boolean; badInput?: boolean }
): string {
	if (options?.enabled === false) return '';
	const min = bounds?.budgetMin ?? 0;
	const max = Math.min(bounds?.budgetMax ?? MAX_THINKING_BUDGET_TOKENS, MAX_THINKING_BUDGET_TOKENS);
	const rangeMessage = `Enter a whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')} tokens.`;
	if (options?.badInput) {
		return bounds !== undefined && (bounds === null || bounds.budgetMin === undefined)
			? 'This model does not support a custom thinking budget.'
			: rangeMessage;
	}
	if (value === undefined || value === null) return '';
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return '';
		if (bounds !== undefined && (bounds === null || bounds.budgetMin === undefined)) {
			return 'This model does not support a custom thinking budget.';
		}
		if (!/^-?\d+$/.test(trimmed)) return rangeMessage;
		const parsed = Number(trimmed);
		if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return rangeMessage;
		return '';
	}
	if (bounds !== undefined && (bounds === null || bounds.budgetMin === undefined)) {
		return 'This model does not support a custom thinking budget.';
	}
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
		return rangeMessage;
	}
	return '';
}

export type AuthServerErrorTargets = {
	name: boolean;
	email: boolean;
	password: boolean;
	inviteCode?: boolean;
};

export function classifyAuthServerError(
	authMode: 'register' | 'login' | string,
	error: string,
	status?: number | null
): AuthServerErrorTargets {
	const none: AuthServerErrorTargets = { name: false, email: false, password: false };
	const trimmed = error.trim();
	if (!trimmed) return none;
	if (status === 429 || /too many|rate limit|try again later/i.test(trimmed)) {
		return none;
	}
	if (authMode !== 'register') {
		if (status && status >= 403) return none;
		return { name: false, email: true, password: true };
	}
	if (status === 409) {
		return { name: false, email: true, password: false };
	}
	if (status && status >= 403) {
		return none;
	}
	const mentionsInvite = /\binvite\b|\binvitation\b/i.test(trimmed);
	const mentionsEmail = /\bemail\b/i.test(trimmed);
	const mentionsPassword = /\bpassword\b/i.test(trimmed);
	const mentionsName = /\bname\b/i.test(trimmed);
	if (mentionsInvite && !mentionsEmail && !mentionsPassword && !mentionsName) {
		return { name: false, email: false, password: false, inviteCode: true };
	}
	if (mentionsPassword && !mentionsEmail && !mentionsName) {
		return { name: false, email: false, password: true };
	}
	if (mentionsEmail && !mentionsPassword && !mentionsName) {
		return { name: false, email: true, password: false };
	}
	if (mentionsName && !mentionsEmail && !mentionsPassword) {
		return { name: true, email: false, password: false };
	}
	return none;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateRegistrationName(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length < 2 || trimmed.length > 80) {
		return 'Enter your name (2 to 80 characters).';
	}
	return '';
}

export function validateHouseholdName(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length < 2 || trimmed.length > 80) {
		return 'Enter a household name (2 to 80 characters).';
	}
	return '';
}

export function validateEmail(
	value: string,
	mode: 'register' | 'recover' | 'login' = 'register'
): string {
	const trimmed = value.trim();
	if (mode === 'login') {
		return trimmed ? '' : 'Enter your email address.';
	}
	if (!trimmed || trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) {
		return 'Enter a valid email address.';
	}
	return '';
}

export function validatePassword(
	value: string,
	mode: 'register' | 'reset' | 'login' | 'delete'
): string {
	if (mode === 'register' || mode === 'reset') {
		if (value.length < 10 || value.length > 128) {
			return 'Use a password between 10 and 128 characters.';
		}
		return '';
	}
	if (value.length < 1 || value.length > 128) {
		return mode === 'delete'
			? 'Enter your current password to confirm account deletion.'
			: 'Enter your password.';
	}
	return '';
}

export function validatePantryDraft(draft: {
	name: string;
	quantity: number | string | null | undefined;
	minQuantity?: number | string | null | undefined;
	unit: string;
	category: string;
	location?: string;
	expires: string;
}) {
	const name = draft.name.trim();
	const quantity =
		draft.quantity == null || String(draft.quantity).trim() === '' ? 0 : Number(draft.quantity);
	const hasMinQuantity =
		draft.minQuantity !== null &&
		draft.minQuantity !== undefined &&
		!(typeof draft.minQuantity === 'string' && draft.minQuantity.trim() === '');
	const minQuantity = hasMinQuantity ? Number(draft.minQuantity) : undefined;
	const expiry = draft.expires.trim();
	const parsedExpiry = new Date(`${expiry}T00:00:00Z`);
	return {
		name: !name
			? 'Enter an ingredient name.'
			: name.length > 200
				? 'Use 200 characters or fewer.'
				: '',
		quantity:
			!Number.isFinite(quantity) || quantity < 0 || quantity > MAX_INGREDIENT_QUANTITY
				? 'Enter an amount from 0 to 1,000,000.'
				: '',
		minQuantity:
			hasMinQuantity &&
			(minQuantity === undefined ||
				!Number.isFinite(minQuantity) ||
				minQuantity <= 0 ||
				minQuantity > MAX_INGREDIENT_QUANTITY)
				? 'Enter a minimum stock greater than 0 up to 1,000,000.'
				: '',
		unit: draft.unit.trim().length > 40 ? 'Use 40 characters or fewer.' : '',
		category: draft.category.trim().length > 100 ? 'Use 100 characters or fewer.' : '',
		location: (draft.location ?? '').trim().length > 100 ? 'Use 100 characters or fewer.' : '',
		expires:
			expiry &&
			(!/^\d{4}-\d{2}-\d{2}$/.test(expiry) ||
				Number.isNaN(parsedExpiry.getTime()) ||
				parsedExpiry.toISOString().slice(0, 10) !== expiry)
				? 'Enter a valid best-before date.'
				: ''
	};
}

export type StagedScanItemErrors = {
	name: string;
	quantity: string;
};

export function validateStagedScanItem(item: {
	name: string;
	quantity: number | string | null | undefined;
}): StagedScanItemErrors {
	const name = (item.name ?? '').trim();
	const rawQuantity = item.quantity;
	const hasQuantity =
		rawQuantity !== null &&
		rawQuantity !== undefined &&
		!(typeof rawQuantity === 'string' && rawQuantity.trim() === '');
	const quantity = hasQuantity ? Number(rawQuantity) : Number.NaN;
	return {
		name: !name
			? 'Enter an ingredient name.'
			: name.length > 100
				? 'Use 100 characters or fewer.'
				: '',
		quantity:
			!Number.isFinite(quantity) ||
			quantity < MIN_INGREDIENT_QUANTITY ||
			quantity > MAX_INGREDIENT_QUANTITY
				? 'Enter a quantity from 0.000001 to 1,000,000.'
				: ''
	};
}

export function validatePantryInput(value: string): string {
	const bounded = value.slice(0, 20_000);
	const segments = splitIngredientSegments(bounded);
	let nonEmptyCount = 0;
	for (const segment of segments) {
		if (segment.trim()) nonEmptyCount += 1;
	}
	if (nonEmptyCount === 0) {
		return 'Enter at least one ingredient to add to your pantry.';
	}
	let index = 0;
	for (const segment of segments) {
		const trimmed = segment.trim();
		if (!trimmed) continue;
		const normalized =
			nonEmptyCount > 1 && index > 0 ? trimmed.replace(/^([-*•]\s+)?and\s+/i, '$1') : trimmed;
		index += 1;
		if (parseIngredientLine(normalized)) return '';
	}
	return 'Enter at least one valid ingredient with a quantity above zero.';
}

export function validateInviteCode(value: string): string {
	return value.trim() ? '' : 'Enter an invitation code to join a household.';
}

export type IngredientFieldErrors = {
	name?: string;
	quantity?: string;
	unit?: string;
	note?: string;
	section?: string;
};

export type RecipeDraftValidation = {
	title: string;
	prepTime: string;
	cookTime: string;
	time: string;
	servings: string;
	cuisine: string;
	difficulty: string;
	description: string;
	sourceName: string;
	image: string;
	source: string;
	tags: string;
	ingredientsList: string;
	ingredients: IngredientFieldErrors[];
	stepsList: string;
	steps: string[];
	stepSections: string[];
	nutrition: Partial<Record<keyof Recipe['nutrition'], string>>;
	hasNutritionErrors: boolean;
	hasDetailErrors: boolean;
	hasErrors: boolean;
	errorCount: number;
	summary: string;
};

export function emptyRecipeDraftValidation(): RecipeDraftValidation {
	return {
		title: '',
		prepTime: '',
		cookTime: '',
		time: '',
		servings: '',
		cuisine: '',
		difficulty: '',
		description: '',
		sourceName: '',
		image: '',
		source: '',
		tags: '',
		ingredientsList: '',
		ingredients: [],
		stepsList: '',
		steps: [],
		stepSections: [],
		nutrition: {},
		hasNutritionErrors: false,
		hasDetailErrors: false,
		hasErrors: false,
		errorCount: 0,
		summary: ''
	};
}

export function validateRecipeDraftFields(
	draft: Recipe,
	options: {
		tagsText?: string;
		checkImage?: boolean;
		coverPathPattern?: RegExp;
	} = {}
): RecipeDraftValidation {
	const result = emptyRecipeDraftValidation();
	const failingLabels: string[] = [];
	const record = (label: string) => {
		result.errorCount += 1;
		if (failingLabels.length < 4) failingLabels.push(label);
	};

	const title = draft.title.trim();
	if (!title) {
		result.title = 'Enter a recipe title.';
		record('Title');
	} else if (title.length > 200) {
		result.title = 'Keep the title under 200 characters.';
		record('Title');
	}

	const rawPrep = draft.prepTime as unknown;
	const hasPrep = rawPrep !== undefined && rawPrep !== null && rawPrep !== '';
	let validPrep = 0;
	if (hasPrep) {
		if (
			typeof rawPrep !== 'number' ||
			!Number.isInteger(rawPrep) ||
			rawPrep < 0 ||
			rawPrep > MAX_COOKING_TIME
		) {
			result.prepTime = 'Enter a whole prep time between 0 and 100,000 minutes.';
			record('Prep time (minutes)');
		} else {
			validPrep = rawPrep;
		}
	}

	const rawCook = draft.cookTime as unknown;
	const hasCook = rawCook !== undefined && rawCook !== null && rawCook !== '';
	let validCook = 0;
	if (hasCook) {
		if (
			typeof rawCook !== 'number' ||
			!Number.isInteger(rawCook) ||
			rawCook < 0 ||
			rawCook > MAX_COOKING_TIME
		) {
			result.cookTime = 'Enter a whole cook time between 0 and 100,000 minutes.';
			record('Cook time (minutes)');
		} else {
			validCook = rawCook;
		}
	}

	const combinedSubTimes = validPrep + validCook;
	if (!result.prepTime && !result.cookTime && combinedSubTimes > MAX_COOKING_TIME) {
		const combinedError = 'Keep combined prep and cook time at or under 100,000 minutes.';
		if (hasPrep) {
			result.prepTime = combinedError;
			record('Prep time (minutes)');
		}
		if (hasCook) {
			result.cookTime = combinedError;
			record('Cook time (minutes)');
		}
	}
	if (
		typeof draft.time !== 'number' ||
		!Number.isInteger(draft.time) ||
		draft.time < 1 ||
		draft.time > MAX_COOKING_TIME
	) {
		result.time = 'Enter a whole cooking time between 1 and 100,000 minutes.';
		record('Total time (minutes)');
	} else if (!result.prepTime && !result.cookTime && draft.time < combinedSubTimes) {
		result.time = `Enter a total cooking time of at least ${combinedSubTimes} minutes to cover prep and cook time.`;
		record('Total time (minutes)');
	}

	if (!isValidServings(draft.servings)) {
		result.servings = `Enter servings between ${MIN_SERVINGS} and ${MAX_SERVINGS.toLocaleString('en-US')}.`;
		record('Servings');
	}

	if (draft.cuisine.trim().length > 100) {
		result.cuisine = 'Keep cuisine under 100 characters.';
		result.hasDetailErrors = true;
		record('Cuisine');
	}

	if (draft.difficulty.trim().length > 80) {
		result.difficulty = 'Keep difficulty under 80 characters.';
		result.hasDetailErrors = true;
		record('Difficulty');
	}

	if (draft.description.trim().length > 10_000) {
		result.description = 'Keep description under 10,000 characters.';
		result.hasDetailErrors = true;
		record('Description');
	}

	const sourceName = typeof draft.sourceName === 'string' ? draft.sourceName.trim() : '';
	if (sourceName.length > MAX_RECIPE_SOURCE_NAME_LENGTH) {
		result.sourceName = 'Keep source under 200 characters.';
		result.hasDetailErrors = true;
		record('Source');
	}

	if (options.checkImage) {
		const image = draft.image.trim();
		if (image && !(options.coverPathPattern && options.coverPathPattern.test(image))) {
			if (!isPublicHttpsUrl(image)) {
				result.image = 'Use a public HTTPS image URL, or leave it blank.';
				result.hasDetailErrors = true;
				record('Image URL');
			}
		}
	}

	const source = typeof draft.source === 'string' ? draft.source.trim() : '';
	if (source && !isPublicHttpsSourceUrl(source)) {
		result.source =
			source.length > MAX_RECIPE_SOURCE_URL_LENGTH
				? 'Use a public HTTPS source link under 4,000 characters, or leave it blank.'
				: 'Use a public HTTPS source link without credentials, or leave it blank.';
		result.hasDetailErrors = true;
		record('Source link');
	}

	if (options.tagsText !== undefined) {
		const tags = parseDraftTags(options.tagsText);
		if (tags.length > 30) {
			result.tags = 'Use 30 tags or fewer.';
			result.hasDetailErrors = true;
			record('Tags');
		} else if (tags.some((tag) => tag.length > 100)) {
			result.tags = 'Keep each tag under 100 characters.';
			result.hasDetailErrors = true;
			record('Tags');
		}
	}

	if (!draft.ingredients.length) {
		result.ingredientsList = 'Add at least one ingredient.';
		record('Ingredients');
	} else if (draft.ingredients.length > MAX_DRAFT_INGREDIENTS) {
		result.ingredientsList = `Use ${MAX_DRAFT_INGREDIENTS} ingredients or fewer.`;
		record('Ingredients');
	}

	result.ingredients = draft.ingredients.map((item, index) => {
		const row: IngredientFieldErrors = {};
		const name = item.name.trim();
		const unit = item.unit.trim();
		const note = typeof item.note === 'string' ? item.note.trim() : '';
		const section = typeof item.section === 'string' ? item.section.trim() : '';
		if (!name) {
			row.name = `Enter a name for ingredient ${index + 1}.`;
			record(`Ingredient ${index + 1}`);
		} else if (name.length > 100) {
			row.name = `Keep ingredient ${index + 1} under 100 characters.`;
			record(`Ingredient ${index + 1}`);
		}
		if (
			typeof item.quantity !== 'number' ||
			!Number.isFinite(item.quantity) ||
			item.quantity <= 0
		) {
			row.quantity = `Enter a quantity from 0.000001 to 1,000,000 for ingredient ${index + 1}.`;
			record(`Quantity for ingredient ${index + 1}`);
		} else if (item.quantity < MIN_INGREDIENT_QUANTITY) {
			const formattedQty = formatRecipeQuantity(item.quantity);
			const unitLabel = unit ? ` ${unit}` : '';
			row.quantity = `Ingredient ${index + 1} (${formattedQty}${unitLabel}) is below the 0.000001 minimum. Enter a quantity from 0.000001 to 1,000,000 (for example, convert to a smaller unit).`;
			record(`Quantity for ingredient ${index + 1}`);
		} else if (item.quantity > MAX_INGREDIENT_QUANTITY) {
			const formattedQty = item.quantity.toLocaleString('en-US', { maximumFractionDigits: 2 });
			const unitLabel = unit ? ` ${unit}` : '';
			row.quantity = `Ingredient ${index + 1} (${formattedQty}${unitLabel}) exceeds the 1,000,000 limit. Enter a quantity from 0.000001 to 1,000,000 (for example, convert to a larger unit).`;
			record(`Quantity for ingredient ${index + 1}`);
		}
		if (!unit) {
			row.unit = `Enter a unit for ingredient ${index + 1}.`;
			record(`Unit for ingredient ${index + 1}`);
		} else if (unit.length > 40) {
			row.unit = `Keep the unit for ingredient ${index + 1} under 40 characters.`;
			record(`Unit for ingredient ${index + 1}`);
		}
		if (note.length > 200) {
			row.note = `Keep the note for ingredient ${index + 1} under 200 characters.`;
			record(`Note for ingredient ${index + 1}`);
		}
		if (section.length > 100) {
			row.section = `Keep the section for ingredient ${index + 1} under 100 characters.`;
			record(`Section for ingredient ${index + 1}`);
		}
		return row;
	});

	if (!draft.steps.length) {
		result.stepsList = 'Add at least one cooking step.';
		record('Steps');
	} else if (draft.steps.length > MAX_DRAFT_STEPS) {
		result.stepsList = `Use ${MAX_DRAFT_STEPS} cooking steps or fewer.`;
		record('Steps');
	}

	result.steps = draft.steps.map((step, index) => {
		const trimmed = step.trim();
		if (!trimmed) {
			record(`Step ${index + 1}`);
			return draft.steps.length > 1
				? `Enter instructions for step ${index + 1}, or remove the empty step.`
				: `Enter instructions for step ${index + 1}.`;
		}
		if (trimmed.length > 10_000) {
			record(`Step ${index + 1}`);
			return `Keep step ${index + 1} under 10,000 characters.`;
		}
		return '';
	});

	result.stepSections = draft.steps.map((_, index) => {
		const rawSection = draft.stepSections?.[index];
		const trimmedSection = typeof rawSection === 'string' ? rawSection.trim() : '';
		if (trimmedSection.length > 100) {
			record(`Section for step ${index + 1}`);
			return `Keep the section for step ${index + 1} under 100 characters.`;
		}
		return '';
	});

	for (const [key, label] of NUTRITION_FIELDS) {
		const value = draft.nutrition[key];
		if (
			typeof value !== 'number' ||
			!Number.isFinite(value) ||
			value < 0 ||
			value > MAX_NUTRITION_VALUE
		) {
			result.nutrition[key] = `Enter ${label.toLowerCase()} between 0 and 1,000,000.`;
			result.hasNutritionErrors = true;
			record(label);
		}
	}

	result.hasErrors = result.errorCount > 0;
	if (result.hasErrors) {
		const more = result.errorCount - failingLabels.length;
		result.summary =
			result.errorCount === 1
				? `Fix ${failingLabels[0]} before saving.`
				: `Fix ${result.errorCount} fields before saving: ${failingLabels.join(', ')}${more > 0 ? `, and ${more} more` : ''}.`;
	}
	return result;
}

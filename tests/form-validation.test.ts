import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import { COVER_PATH } from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import { createInitialState } from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as identityHeadersMod from '../src/lib/identity-headers.ts';
import {
	MAX_MEAL_NOTE_LENGTH,
	MAX_THINKING_BUDGET_TOKENS,
	classifyAuthServerError,
	describeBy,
	fieldAria,
	fieldIds,
	focusFirstInvalid,
	validateEmail,
	validateInviteCode,
	validateLeftoverServings,
	validateMealDate,
	validateMealNote,
	validateOptionalMealNote,
	validatePantryInput,
	validatePassword,
	validatePlannedServings,
	validateRecipeDraftFields,
	validateRecipeLink,
	validateRegistrationName,
	validateStagedScanItem,
	validateThinkingBudget
} from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import {
	assertUniqueIds,
	buildIdMap,
	collectText,
	parseHtml,
	queryAll
} from './helpers/html-aria.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	createPageModulePreset,
	defaultFocusStub,
	defaultMotionStub,
	evaluateCommonJsModule,
	iconProxy,
	injectScriptHook,
	loadSvelteClientComponent,
	makeMemoryStorage,
	noopComponent,
	noopComponentModule,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

test('fieldIds and fieldAria generate deterministic IDs and preserve helper IDs when invalid', () => {
	assert.deepEqual(fieldIds('plan-servings'), {
		id: 'plan-servings',
		labelId: 'plan-servings-label',
		helpId: 'plan-servings-help',
		errorId: 'plan-servings-error'
	});

	assert.equal(describeBy('a', undefined, false, 'b a', 'c'), 'a b c');
	assert.equal(describeBy(undefined, '', false), undefined);

	const validWithHelp = fieldAria('plan-servings', { hasHelp: true });
	assert.deepEqual(validWithHelp.props, {
		id: 'plan-servings',
		'aria-describedby': 'plan-servings-help',
		'aria-invalid': 'false'
	});

	const invalidWithHelp = fieldAria('plan-servings', {
		hasHelp: true,
		helpIds: ['extra-help'],
		error: 'Enter a whole number from 1 to 10,000 servings.'
	});
	assert.deepEqual(invalidWithHelp.props, {
		id: 'plan-servings',
		'aria-describedby': 'plan-servings-help extra-help plan-servings-error',
		'aria-invalid': 'true'
	});

	const serverErrorLinked = fieldAria('auth-email', {
		errorId: 'auth-form-error',
		invalid: true
	});
	assert.deepEqual(serverErrorLinked.props, {
		id: 'auth-email',
		'aria-describedby': 'auth-form-error',
		'aria-invalid': 'true'
	});

	const inlineAndExternal = fieldAria('household-join-code', {
		hasHelp: true,
		error: 'Enter an invitation code to join a household.',
		errorId: 'household-form-error',
		invalid: true
	});
	assert.equal(inlineAndExternal.errorId, 'household-join-code-error');
	assert.deepEqual(inlineAndExternal.props, {
		id: 'household-join-code',
		'aria-describedby': 'household-join-code-help household-join-code-error household-form-error',
		'aria-invalid': 'true'
	});
});

test('meal, leftover, pantry, invite, thinking budget, and auth validators enforce exact bounds', () => {
	assert.equal(validateMealDate('2026-11-22'), '');
	assert.equal(validateMealDate('2024-02-29'), '');
	assert.equal(validateMealDate('2026-11-28', '2026-11-28'), '');
	assert.equal(validateMealDate('2026-12-01', '2026-11-28'), '');
	assert.match(validateMealDate('2026-11-10', '2026-11-28'), /today or a later date/i);
	assert.match(validateMealDate(''), /Choose a date/);
	assert.match(validateMealDate('not-a-date'), /Choose a date/);
	assert.match(validateMealDate('2026-02-29'), /valid calendar date/);
	assert.match(validateMealDate('2026-04-31'), /valid calendar date/);
	assert.match(validateMealDate('2026-11-31'), /valid calendar date/);

	assert.equal(validateMealNote('Thai takeout'), '');
	assert.equal(validateMealNote(`  ${'a'.repeat(MAX_MEAL_NOTE_LENGTH)}  `), '');
	assert.match(validateMealNote(''), /1 to 200 characters/);
	assert.match(validateMealNote('   '), /1 to 200 characters/);
	assert.match(validateMealNote('a'.repeat(MAX_MEAL_NOTE_LENGTH + 1)), /200 characters or fewer/);

	assert.equal(validateOptionalMealNote(''), '');
	assert.equal(validateOptionalMealNote('   '), '');
	assert.equal(validateOptionalMealNote('Defrost chicken thighs'), '');
	assert.equal(validateOptionalMealNote(`  ${'b'.repeat(MAX_MEAL_NOTE_LENGTH)}  `), '');
	assert.match(
		validateOptionalMealNote('b'.repeat(MAX_MEAL_NOTE_LENGTH + 1)),
		/200 characters or fewer/
	);

	assert.equal(validatePlannedServings(0.25), '');
	assert.equal(validatePlannedServings(0.5), '');
	assert.equal(validatePlannedServings(1), '');
	assert.equal(validatePlannedServings(1.5), '');
	assert.equal(validatePlannedServings(2.5), '');
	assert.equal(validatePlannedServings(24), '');
	assert.equal(validatePlannedServings(10_000), '');
	assert.match(validatePlannedServings(0), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(0.24), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(-1), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(10_001), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(Number.NaN), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(null), /0\.25 to 10,000/);

	assert.equal(validateLeftoverServings(0, 4), '');
	assert.equal(validateLeftoverServings(1.5, 4), '');
	assert.equal(validateLeftoverServings(0.5, 1.5), '');
	assert.equal(validateLeftoverServings(1.5, 1.5), '');
	assert.equal(validateLeftoverServings(4, 4), '');
	assert.match(validateLeftoverServings(-1, 4), /0 to 4/);
	assert.match(validateLeftoverServings(5, 4), /0 to 4/);
	assert.match(validateLeftoverServings(2, 1.5), /0 to 1\.5/);

	assert.equal(validateRecipeLink(''), '');
	assert.equal(validateRecipeLink('https://example.com/recipe'), '');
	assert.equal(validateRecipeLink('https://example.com:443/recipe'), '');
	assert.equal(validateRecipeLink('https://93.184.216.34/recipe'), '');
	assert.equal(validateRecipeLink('https://[2606:4700:4700::1111]/recipe'), '');
	assert.equal(
		validateRecipeLink('Crispy Smashed Potatoes https://recipes.example.com/smashed-potatoes'),
		''
	);
	assert.equal(validateRecipeLink('[Lemon Pasta](https://recipes.example.com/lemon-pasta)'), '');
	assert.match(validateRecipeLink('http://example.com/recipe'), /HTTPS/i);
	assert.match(
		validateRecipeLink('Crispy Smashed Potatoes http://recipes.example.com/smashed-potatoes'),
		/HTTPS/i
	);
	assert.match(validateRecipeLink('ftp://example.com/recipe'), /https:\/\//);
	assert.match(validateRecipeLink('ftp://invalid.example/recipe'), /https:\/\//);
	assert.match(validateRecipeLink('javascript:alert(1)'), /https:\/\//);
	assert.match(validateRecipeLink('not-a-link'), /https:\/\//);
	assert.match(
		validateRecipeLink('https://example.com/one https://example.com/two'),
		/single public https:\/\/ recipe link/i
	);
	assert.match(
		validateRecipeLink('https://user:pass@example.com/recipe'),
		/without embedded credentials/
	);
	assert.match(validateRecipeLink('https://example.com:8443/recipe'), /standard HTTPS port/);
	assert.match(validateRecipeLink('https://example.com./recipe'), /public https:\/\//);
	assert.match(validateRecipeLink('https://localhost/recipe'), /public https:\/\//);
	assert.match(validateRecipeLink('https://sub.localhost/recipe'), /public https:\/\//);
	assert.match(validateRecipeLink('https://kitchen.local/recipe'), /public https:\/\//);
	for (const privateHost of [
		'127.0.0.1',
		'10.0.0.1',
		'172.16.0.1',
		'192.168.1.1',
		'100.64.0.1',
		'169.254.169.254',
		'192.0.2.1',
		'[::1]',
		'[fe80::1]',
		'[fc00::1]',
		'[2001:db8::1]',
		'[::ffff:127.0.0.1]'
	]) {
		assert.match(
			validateRecipeLink(`https://${privateHost}/recipe`),
			/public https:\/\//,
			`expected non-public host ${privateHost} to fail inline`
		);
	}
	assert.match(
		validateRecipeLink(`https://example.com/${'a'.repeat(2_040)}`),
		/under 2,048 characters/
	);

	assert.equal(validateThinkingBudget('abc', { budgetMin: 1024 }, { enabled: false }), '');
	assert.equal(validateThinkingBudget('', { budgetMin: 1024 }, { enabled: true }), '');
	assert.equal(validateThinkingBudget(null, { budgetMin: 1024 }, { enabled: true }), '');
	assert.equal(
		validateThinkingBudget('2048', { budgetMin: 1024, budgetMax: 16384 }, { enabled: true }),
		''
	);
	assert.equal(
		validateThinkingBudget(MAX_THINKING_BUDGET_TOKENS, { budgetMin: 1024 }, { enabled: true }),
		''
	);
	assert.match(
		validateThinkingBudget('', { budgetMin: 1024 }, { enabled: true, badInput: true }),
		/whole number/
	);
	assert.match(
		validateThinkingBudget('1024.5', { budgetMin: 1024 }, { enabled: true }),
		/whole number/
	);
	assert.match(
		validateThinkingBudget('abc', { budgetMin: 1024 }, { enabled: true }),
		/whole number/
	);
	assert.match(
		validateThinkingBudget(512, { budgetMin: 1024, budgetMax: 16384 }, { enabled: true }),
		/1,024 to 16,384/
	);
	assert.match(
		validateThinkingBudget(20000, { budgetMin: 1024, budgetMax: 16384 }, { enabled: true }),
		/1,024 to 16,384/
	);
	assert.match(
		validateThinkingBudget(MAX_THINKING_BUDGET_TOKENS + 1, { budgetMin: 1024 }, { enabled: true }),
		/1,024 to 32,768/
	);

	assert.deepEqual(classifyAuthServerError('login', 'Invalid email or password.', 401), {
		name: false,
		email: true,
		password: true
	});
	assert.deepEqual(
		classifyAuthServerError(
			'register',
			'Too many authentication attempts. Try again shortly.',
			429
		),
		{ name: false, email: false, password: false }
	);
	assert.deepEqual(
		classifyAuthServerError('register', 'An account with this email already exists.', 409),
		{ name: false, email: true, password: false }
	);
	assert.deepEqual(
		classifyAuthServerError('register', 'Password must be between 10 and 128 characters.', 400),
		{ name: false, email: false, password: true }
	);
	assert.deepEqual(
		classifyAuthServerError('register', 'Enter a name between 2 and 80 characters.', 400),
		{ name: true, email: false, password: false }
	);

	assert.equal(validateRegistrationName('Ada Lovelace'), '');
	assert.match(validateRegistrationName('A'), /2 to 80/);

	// Strict email check applies to register and recover, while login only requires non-empty input.
	assert.equal(validateEmail('cook@example.com'), '');
	assert.equal(validateEmail('cook@example.com', 'register'), '');
	assert.equal(validateEmail('cook@example.com', 'recover'), '');
	assert.match(validateEmail('invalid-email'), /valid email/);
	assert.match(validateEmail('chef@localhost', 'register'), /valid email/);
	assert.match(validateEmail('chef@localhost', 'recover'), /valid email/);
	assert.equal(validateEmail('chef@localhost', 'login'), '');
	assert.equal(validateEmail('legacy_account@internal', 'login'), '');
	assert.match(validateEmail('   ', 'login'), /Enter your email address/);

	assert.equal(validatePassword('tencharpwd', 'register'), '');
	assert.equal(validatePassword('tencharpwd', 'reset'), '');
	assert.match(validatePassword('short1234', 'register'), /10 and 128/);
	assert.match(validatePassword('short1234', 'reset'), /10 and 128/);
	assert.equal(validatePassword('short', 'login'), '');
	assert.match(validatePassword('', 'login'), /Enter your password/);
	assert.match(validatePassword('', 'delete'), /confirm account deletion/);

	assert.equal(validatePantryInput('2 eggs, spinach'), '');
	assert.equal(validatePantryInput('1 1/2 cups milk [Dairy, Eggs]'), '');
	assert.equal(validatePantryInput('1,000 ml milk'), '');
	assert.equal(validatePantryInput('1,500 g flour, sifted [Baking]'), '');
	assert.equal(validatePantryInput('0 g flour, [Produce], 2 eggs []'), '');
	assert.match(validatePantryInput(' , \n ; '), /at least one ingredient/);
	assert.match(validatePantryInput(`${' '.repeat(20_000)}2 eggs`), /at least one ingredient/);
	assert.match(validatePantryInput('0 g flour'), /quantity above zero/);
	assert.match(validatePantryInput('0,000 ml milk'), /quantity above zero/);
	assert.match(validatePantryInput('0-2 eggs'), /quantity above zero/);
	assert.match(validatePantryInput('0 g flour, finely chopped'), /quantity above zero/);
	assert.match(validatePantryInput('[Produce], [], 1/0 cup milk'), /quantity above zero/);
	assert.match(validatePantryInput('[,]'), /quantity above zero/);

	// Worst-case 20,000-char bracketed delimiter inputs stay linear (< 50 ms)
	const bracketedBulk = '2 cups rolled oats [Pantry, Grains]\n'.repeat(600).slice(0, 20_000);
	const delimiterBeforeClose = `${','.repeat(19_999)}]`;
	const bracketOnlyDelimiters = `[Produce${','.repeat(19_990)}]`;
	const invalidThenBracketOnly = `0 g flour, [Dairy${';'.repeat(19_975)}]`;
	const runPantryValidationBatch = () => {
		assert.equal(validatePantryInput(bracketedBulk), '');
		assert.equal(validatePantryInput(delimiterBeforeClose), '');
		assert.match(validatePantryInput(bracketOnlyDelimiters), /quantity above zero/);
		assert.match(validatePantryInput(invalidThenBracketOnly), /quantity above zero/);
	};
	for (let warmup = 0; warmup < 5; warmup++) {
		runPantryValidationBatch();
	}
	const perfSamplesMs: number[] = [];
	for (let sample = 0; sample < 11; sample++) {
		const perfStart = performance.now();
		runPantryValidationBatch();
		perfSamplesMs.push(performance.now() - perfStart);
	}
	perfSamplesMs.sort((a, b) => a - b);
	const perfP50Ms = perfSamplesMs[Math.floor(perfSamplesMs.length / 2)];
	assert.ok(
		perfP50Ms < 50,
		`expected 20k-char bracketed pantry validations p50 under 50ms, got ${perfP50Ms.toFixed(2)}ms`
	);

	assert.equal(validateInviteCode('INV-123'), '');
	assert.match(validateInviteCode('   '), /invitation code/);
});

test('validateRecipeDraftFields reports per-field errors including nutrition and image URLs', () => {
	const base = structuredClone(createInitialState().recipes[0]);
	const clean = validateRecipeDraftFields(base, {
		tagsText: base.tags.join(', '),
		checkImage: true,
		coverPathPattern: COVER_PATH
	});
	assert.equal(clean.hasErrors, false);
	assert.equal(clean.summary, '');

	const broken = structuredClone(base);
	broken.title = '   ';
	broken.time = 0;
	broken.servings = 0;
	broken.image = 'http://insecure.example/photo.jpg';
	broken.source = 'http://insecure.example/recipe';
	broken.ingredients[0] = { name: '', quantity: -2, unit: '' };
	broken.steps[0] = '   ';
	broken.nutrition.calories = -10;
	broken.nutrition.sodium = Number.NaN;

	const result = validateRecipeDraftFields(broken, {
		tagsText: Array.from({ length: 31 }, (_, i) => `tag-${i}`).join(', '),
		checkImage: true,
		coverPathPattern: COVER_PATH
	});
	assert.equal(result.hasErrors, true);
	assert.equal(result.hasDetailErrors, true);
	assert.equal(result.hasNutritionErrors, true);
	assert.match(result.title, /recipe title/);
	assert.match(result.time, /cooking time/);
	assert.match(result.servings, /servings/);
	assert.match(result.image, /HTTPS image URL/);
	assert.match(result.source, /HTTPS source link/);
	assert.match(result.tags, /30 tags/);
	assert.match(result.ingredients[0].name ?? '', /ingredient 1/i);
	assert.match(result.ingredients[0].quantity ?? '', /ingredient 1/i);
	assert.match(result.ingredients[0].unit ?? '', /ingredient 1/i);
	assert.match(result.steps[0], /step 1/i);
	assert.match(result.nutrition.calories ?? '', /calories/i);
	assert.match(result.nutrition.sodium ?? '', /sodium/i);
	assert.equal(result.nutrition.protein, undefined);
	assert.match(result.summary, /^Fix \d+ fields before saving:/);

	const sourceOnlyInvalid = structuredClone(base);
	sourceOnlyInvalid.source = 'javascript:alert(1)';
	const sourceResult = validateRecipeDraftFields(sourceOnlyInvalid, {
		tagsText: base.tags.join(', '),
		checkImage: true,
		coverPathPattern: COVER_PATH
	});
	assert.equal(sourceResult.hasErrors, true);
	assert.equal(sourceResult.hasDetailErrors, true);
	assert.match(sourceResult.source, /HTTPS source link/);
});

test('meal, leftover, pantry, invite, and auth validators enforce exact bounds', () => {
	assert.equal(validateMealDate('2026-11-22'), '');
	assert.equal(validateMealDate('2026-11-28', '2026-11-28'), '');
	assert.equal(validateMealDate('2026-12-01', '2026-11-28'), '');
	assert.match(validateMealDate('2026-11-10', '2026-11-28'), /today or a later date/i);
	assert.match(validateMealDate(''), /Choose a date/);
	assert.match(validateMealDate('not-a-date'), /Choose a date/);

	assert.equal(validatePlannedServings(0.25), '');
	assert.equal(validatePlannedServings(1), '');
	assert.equal(validatePlannedServings(2.5), '');
	assert.equal(validatePlannedServings(24), '');
	assert.equal(validatePlannedServings(10_000), '');
	assert.match(validatePlannedServings(0), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(0.1), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(10_001), /0\.25 to 10,000/);
	assert.match(validatePlannedServings(null), /0\.25 to 10,000/);

	assert.equal(validateLeftoverServings(0, 4), '');
	assert.equal(validateLeftoverServings(1.5, 4), '');
	assert.equal(validateLeftoverServings(4, 4), '');
	assert.match(validateLeftoverServings(-1, 4), /0 to 4/);
	assert.match(validateLeftoverServings(5, 4), /0 to 4/);
	assert.match(validateLeftoverServings(2, 1.5), /0 to 1\.5/);

	assert.equal(validateRecipeLink(''), '');
	assert.equal(validateRecipeLink('https://example.com/recipe'), '');
	assert.match(validateRecipeLink('http://example.com/recipe'), /public https/i);
	assert.equal(
		validateRecipeLink('Crispy Smashed Potatoes https://recipes.example.com/smashed-potatoes'),
		''
	);
	assert.equal(validateRecipeLink('[Lemon Pasta](https://recipes.example.com/lemon-pasta)'), '');
	assert.match(validateRecipeLink('ftp://invalid.example/recipe'), /public https:\/\//i);
	assert.match(validateRecipeLink('javascript:alert(1)'), /public https:\/\//i);
	assert.match(validateRecipeLink('not-a-link'), /public https:\/\//i);
	assert.match(
		validateRecipeLink('https://example.com/one https://example.com/two'),
		/single public https:\/\/ recipe link/i
	);
	assert.match(
		validateRecipeLink(`https://example.com/${'a'.repeat(2_040)}`),
		/under 2,048 characters/
	);

	assert.equal(validateRegistrationName('Ada Lovelace'), '');
	assert.match(validateRegistrationName('A'), /2 to 80/);

	// Strict email check applies to register and recover, while login only requires non-empty input.
	assert.equal(validateEmail('cook@example.com'), '');
	assert.equal(validateEmail('cook@example.com', 'register'), '');
	assert.equal(validateEmail('cook@example.com', 'recover'), '');
	assert.match(validateEmail('invalid-email'), /valid email/);
	assert.match(validateEmail('chef@localhost', 'register'), /valid email/);
	assert.match(validateEmail('chef@localhost', 'recover'), /valid email/);
	assert.equal(validateEmail('chef@localhost', 'login'), '');
	assert.equal(validateEmail('legacy_account@internal', 'login'), '');
	assert.match(validateEmail('   ', 'login'), /Enter your email address/);

	assert.equal(validatePassword('tencharpwd', 'register'), '');
	assert.equal(validatePassword('tencharpwd', 'reset'), '');
	assert.match(validatePassword('short1234', 'register'), /10 and 128/);
	assert.match(validatePassword('short1234', 'reset'), /10 and 128/);
	assert.equal(validatePassword('short', 'login'), '');
	assert.match(validatePassword('', 'login'), /Enter your password/);
	assert.match(validatePassword('', 'delete'), /confirm account deletion/);

	assert.equal(validatePantryInput('2 eggs, spinach'), '');
	assert.equal(validatePantryInput('1 1/2 cups milk [Dairy, Eggs]'), '');
	assert.equal(validatePantryInput('1,000 ml milk'), '');
	assert.equal(validatePantryInput('1,500 g flour, sifted [Baking]'), '');
	assert.equal(validatePantryInput('0 g flour, [Produce], 2 eggs []'), '');
	assert.match(validatePantryInput(' , \n ; '), /at least one ingredient/);
	assert.match(validatePantryInput(`${' '.repeat(20_000)}2 eggs`), /at least one ingredient/);
	assert.match(validatePantryInput('0 g flour'), /quantity above zero/);
	assert.match(validatePantryInput('0,000 ml milk'), /quantity above zero/);
	assert.match(validatePantryInput('0-2 eggs'), /quantity above zero/);
	assert.match(validatePantryInput('0 g flour, finely chopped'), /quantity above zero/);
	assert.match(validatePantryInput('[Produce], [], 1/0 cup milk'), /quantity above zero/);
	assert.match(validatePantryInput('[,]'), /quantity above zero/);

	// Worst-case 20,000-char bracketed delimiter inputs stay linear (< 50 ms)
	const bracketedBulk = '2 cups rolled oats [Pantry, Grains]\n'.repeat(600).slice(0, 20_000);
	const delimiterBeforeClose = `${','.repeat(19_999)}]`;
	const bracketOnlyDelimiters = `[Produce${','.repeat(19_990)}]`;
	const invalidThenBracketOnly = `0 g flour, [Dairy${';'.repeat(19_975)}]`;
	const runPantryValidationBatch = () => {
		assert.equal(validatePantryInput(bracketedBulk), '');
		assert.equal(validatePantryInput(delimiterBeforeClose), '');
		assert.match(validatePantryInput(bracketOnlyDelimiters), /quantity above zero/);
		assert.match(validatePantryInput(invalidThenBracketOnly), /quantity above zero/);
	};
	for (let warmup = 0; warmup < 5; warmup++) {
		runPantryValidationBatch();
	}
	const perfSamplesMs: number[] = [];
	for (let sample = 0; sample < 11; sample++) {
		const perfStart = performance.now();
		runPantryValidationBatch();
		perfSamplesMs.push(performance.now() - perfStart);
	}
	perfSamplesMs.sort((a, b) => a - b);
	const perfP50Ms = perfSamplesMs[Math.floor(perfSamplesMs.length / 2)];
	assert.ok(
		perfP50Ms < 50,
		`expected 20k-char bracketed pantry validations p50 under 50ms, got ${perfP50Ms.toFixed(2)}ms`
	);

	assert.equal(validateInviteCode('INV-123'), '');
	assert.match(validateInviteCode('   '), /invitation code/);
});

test('validateRecipeDraftFields, RecipeEditor, and RecipeImport validate prepTime, cookTime, and total >= prep + cook', () => {
	const base = structuredClone(createInitialState().recipes[0]);

	// Cleared null/undefined optional sub-times pass cleanly.
	const cleared = validateRecipeDraftFields({
		...structuredClone(base),
		prepTime: null as unknown as number,
		cookTime: undefined
	});
	assert.equal(cleared.hasErrors, false);

	// Out-of-range or fractional prepTime and cookTime report field errors.
	const badSubTimes = validateRecipeDraftFields({
		...structuredClone(base),
		prepTime: -5,
		cookTime: 12.5,
		time: 40
	});
	assert.equal(badSubTimes.hasErrors, true);
	assert.match(badSubTimes.prepTime, /prep time between 0 and 100,000/);
	assert.match(badSubTimes.cookTime, /cook time between 0 and 100,000/);
	assert.equal(badSubTimes.time, '');

	// Rejects total time smaller than prepTime + cookTime.
	const mismatch = validateRecipeDraftFields({
		...structuredClone(base),
		prepTime: 20,
		cookTime: 15,
		time: 25
	});
	assert.equal(mismatch.hasErrors, true);
	assert.equal(mismatch.prepTime, '');
	assert.equal(mismatch.cookTime, '');
	assert.match(mismatch.time, /at least 35 minutes/);

	// Rejects prepTime + cookTime > 100,000 on prep/cook fields instead of asking for > 100,000 total time.
	const combinedOverflow = validateRecipeDraftFields({
		...structuredClone(base),
		prepTime: 60_000,
		cookTime: 50_000,
		time: 100_000
	});
	assert.equal(combinedOverflow.hasErrors, true);
	assert.match(combinedOverflow.prepTime, /under 100,000 minutes/);
	assert.match(combinedOverflow.cookTime, /under 100,000 minutes/);
	assert.equal(combinedOverflow.time, '');

	// Rendered RecipeEditor and RecipeImport expose accessible prep/cook/total error states.
	const hookedEditor = injectScriptHook(
		readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8'),
		`(globalThis as any).__onEditorPrepInit?.({ markSubmitted() { submitted = true; } });`
	);
	const editorCompiled = compileServerModule(
		'src/lib/components/RecipeEditor.svelte',
		hookedEditor,
		{ './FormField.svelte': formFieldMod, ...dialogPrimitivesMap }
	);
	editorCompiled.sandbox.__onEditorPrepInit = (api: { markSubmitted: () => void }) =>
		api.markSubmitted();
	const invalidRecipe = { ...structuredClone(base), prepTime: 20, cookTime: 20, time: 30 };
	const editorHtml = render(editorCompiled.exports.default, {
		props: {
			recipe: invalidRecipe,
			mode: 'edit',
			canUploadCover: false,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	const editorTags = assertValidRenderedAccessibility(editorHtml, 'RecipeEditor prep+cook > time');
	assert.equal(getTagById(editorTags, 'editor-prep-time')?.attrs['aria-invalid'], 'false');
	assert.equal(getTagById(editorTags, 'editor-cook-time')?.attrs['aria-invalid'], 'false');
	assert.equal(getTagById(editorTags, 'editor-time')?.attrs['aria-invalid'], 'true');

	const hookedImport = injectScriptHook(
		readFileSync('src/lib/components/RecipeImport.svelte', 'utf8'),
		`(globalThis as any).__onImportPrepInit?.({ markSubmitted() { draftSubmitted = true; } });`
	);
	const importCompiled = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		hookedImport,
		{ './FormField.svelte': formFieldMod }
	);
	importCompiled.sandbox.__onImportPrepInit = (api: { markSubmitted: () => void }) =>
		api.markSubmitted();
	const importHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				draft: { ...structuredClone(base), prepTime: -1, cookTime: 25, time: 20 },
				reviewingDraft: true
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importTags = assertValidRenderedAccessibility(importHtml, 'RecipeImport prepTime invalid');
	assert.equal(getTagById(importTags, 'import-prep-time')?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(importTags, 'import-cook-time')?.attrs['aria-invalid'], 'false');
});

test('RecipeEditor and RecipeImport validate note/section caps, wire aria-describedby, track dirty edits, and persist normalized optional fields', async () => {
	const base = structuredClone(createInitialState().recipes[0]);
	base.ingredients[0] = {
		...base.ingredients[0],
		note: 'n'.repeat(201),
		section: 's'.repeat(101)
	};
	base.stepSections = ['h'.repeat(101)];

	const overLimit = validateRecipeDraftFields(base, {
		tagsText: base.tags.join(', '),
		checkImage: true,
		coverPathPattern: COVER_PATH
	});
	assert.equal(overLimit.hasErrors, true);
	assert.match(overLimit.ingredients[0].note ?? '', /200 characters/i);
	assert.match(overLimit.ingredients[0].section ?? '', /100 characters/i);
	assert.match(overLimit.stepSections[0] ?? '', /100 characters/i);

	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const hookedEditorSsr = injectScriptHook(
		rawEditor,
		`(globalThis as any).__onEditorNoteTest?.({ markSubmitted() { submitted = true; } });`
	);
	const editorSsr = compileServerModule('src/lib/components/RecipeEditor.svelte', hookedEditorSsr, {
		...dialogPrimitivesMap,
		'./FormField.svelte': formFieldMod
	});
	editorSsr.sandbox.__onEditorNoteTest = (api: { markSubmitted: () => void }) =>
		api.markSubmitted();
	const editorInvalidHtml = render(editorSsr.exports.default, {
		props: {
			recipe: base,
			mode: 'edit',
			canUploadCover: true,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	const editorInvalidTags = assertValidRenderedAccessibility(
		editorInvalidHtml,
		'RecipeEditor note/section caps'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-ingredient-0-note')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-ingredient-0-note')?.attrs['aria-describedby'],
		'editor-ingredient-0-note-error'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-ingredient-0-section')?.attrs['aria-describedby'],
		'editor-ingredient-0-section-error'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-step-0-section')?.attrs['aria-describedby'],
		'editor-step-0-section-error'
	);

	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const hookedImportSsr = injectScriptHook(
		rawImport,
		`(globalThis as any).__onImportNoteTest?.({ markSubmitted() { draftSubmitted = true; } });`
	);
	const importSsr = compileServerModule('src/lib/components/RecipeImport.svelte', hookedImportSsr, {
		'./FormField.svelte': formFieldMod
	});
	importSsr.sandbox.__onImportNoteTest = (api: { markSubmitted: () => void }) =>
		api.markSubmitted();
	const importInvalidHtml = render(importSsr.exports.default, {
		props: {
			session: {
				...importSsr.exports.emptyImportSession(),
				draft: structuredClone(base),
				reviewingDraft: true
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importInvalidTags = assertValidRenderedAccessibility(
		importInvalidHtml,
		'RecipeImport note/section caps'
	);
	assert.equal(
		getTagById(importInvalidTags, 'import-ingredient-0-note')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(
		getTagById(importInvalidTags, 'import-ingredient-0-note')?.attrs['aria-describedby'],
		'import-ingredient-0-note-error'
	);
	assert.equal(
		getTagById(importInvalidTags, 'import-ingredient-0-section')?.attrs['aria-describedby'],
		'import-ingredient-0-section-error'
	);
	assert.equal(
		getTagById(importInvalidTags, 'import-step-0-section')?.attrs['aria-describedby'],
		'import-step-0-section-error'
	);

	// Client reactivity check for RecipeEditor dirty-state tracking, step synchronization, and save
	const hookedEditorClientSource = injectScriptHook(
		rawEditor,
		`(globalThis as any).__onEditorClientInit?.({
			get draft() { return draft; },
			get hasChanges() {
				return hasRecipeEditorChanges(
					{ draft: initialDraft, tagsText: initialTagsText, pasteText: '' },
					{ draft, tagsText, pasteText: pasteIngredientsText }
				);
			},
			get confirmingDiscard() { return confirmingDiscard; },
			updateIngredientNote,
			updateIngredientSection,
			updateStepSection,
			addStep,
			moveStep,
			removeStep,
			requestCancel,
			saveDraft
		});`
	);
	const editorClientJs = compileSvelteClientScript(
		hookedEditorClientSource,
		'src/lib/components/RecipeEditor.svelte'
	);

	const draftClientAllowlist = createPageModulePreset({
		svelte: { ...svelte, onDestroy: () => {} },
		'#lib/identity-headers.ts': identityHeadersMod,
		'./FormField.svelte': noopComponentModule,
		'./StatusRegion.svelte': noopComponentModule,
		'#lib/motion.ts': {
			...defaultMotionStub,
			prefersReducedMotion: () => true
		}
	});
	const draftClientBaseGlobals: Record<string, unknown> = {
		Date,
		Intl,
		Map,
		Set,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		Error,
		RangeError,
		Promise,
		URL,
		crypto,
		console,
		setTimeout,
		clearTimeout
	};

	let editorApi: any;
	let savedEditorRecipe: Recipe | null = null;
	let editorCancelled = 0;
	const EditorClient = loadSvelteClientComponent(editorClientJs, {
		label: 'src/lib/components/RecipeEditor.svelte',
		allowlist: draftClientAllowlist,
		globals: {
			...draftClientBaseGlobals,
			__onEditorClientInit: (captured: any) => {
				editorApi = captured;
			}
		}
	});

	const initialRecipe = structuredClone(createInitialState().recipes[0]);
	const disposeEditor = svelteClient.effect_root(() => {
		EditorClient(
			{},
			{
				recipe: initialRecipe,
				mode: 'edit',
				canUploadCover: true,
				cancel: () => {
					editorCancelled += 1;
				},
				save: (next: Recipe) => {
					savedEditorRecipe = next;
				}
			}
		);
	});
	try {
		assert.equal(editorApi.hasChanges, false);
		editorApi.draft.ingredients[0].note = '  finely grated  ';
		await svelte.tick();
		assert.equal(editorApi.hasChanges, true);

		editorApi.requestCancel();
		await svelte.tick();
		assert.equal(editorCancelled, 0);
		assert.equal(editorApi.confirmingDiscard, true);

		editorApi.draft.ingredients[0].section = '  For the sauce  ';
		editorApi.updateStepSection(0, '  Prep  ');
		editorApi.addStep();
		editorApi.draft.steps[editorApi.draft.steps.length - 1] = 'Garnish before serving.';
		editorApi.updateStepSection(editorApi.draft.steps.length - 1, '  Finish  ');
		await svelte.tick();

		editorApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.ok(savedEditorRecipe);
		const persisted = savedEditorRecipe as Recipe;
		assert.equal(persisted.ingredients[0].note, 'finely grated');
		assert.equal(persisted.ingredients[0].section, 'For the sauce');
		assert.equal('note' in persisted.ingredients[1], false);
		assert.equal(persisted.stepSections?.[0], 'Prep');
		assert.equal(persisted.stepSections?.[persisted.steps.length - 1], 'Finish');

		// Round-trip edited noted recipe through upsertRecipe -> reload -> #84 completeRecipe & completeMeal
		const now = new Date('2026-12-04T18:00:00Z');
		const baselineState = createInitialState();
		baselineState.recipes = [structuredClone(initialRecipe)];
		baselineState.pantry = initialRecipe.ingredients.map((ing, idx) => ({
			id: `p-lot-${idx}`,
			name: ing.name,
			quantity: ing.quantity * 2,
			unit: ing.unit,
			category: 'Pantry'
		}));
		baselineState.meals = [
			{
				id: 'm-roundtrip',
				date: '2026-12-04',
				slot: 'Dinner',
				recipeId: initialRecipe.id,
				servings: initialRecipe.servings
			}
		];
		baselineState.shopping = [];

		const savedKitchen = workflowsMod.upsertRecipe(structuredClone(baselineState), persisted, now);
		const reloadedKitchen = guestMod.sanitizeKitchenState(JSON.parse(JSON.stringify(savedKitchen)));
		assert.equal(reloadedKitchen.recipes[0].ingredients[0].note, 'finely grated');
		assert.equal(reloadedKitchen.recipes[0].ingredients[0].section, 'For the sauce');
		assert.deepEqual(reloadedKitchen.recipes[0].stepSections, persisted.stepSections);

		const baselineDirectCook = workflowsMod.completeRecipe(
			structuredClone(baselineState),
			initialRecipe.id,
			{ servings: initialRecipe.servings, deductPantry: true },
			now
		);
		const notedDirectCook = workflowsMod.completeRecipe(
			structuredClone(reloadedKitchen),
			initialRecipe.id,
			{ servings: initialRecipe.servings, deductPantry: true },
			now
		);
		assert.deepEqual(notedDirectCook.pantry, baselineDirectCook.pantry);

		const baselineMealCook = workflowsMod.completeMeal(
			structuredClone(baselineState),
			'm-roundtrip',
			{ deductPantry: true, leftoverServings: 0 },
			now
		);
		const notedMealCook = workflowsMod.completeMeal(
			structuredClone(reloadedKitchen),
			'm-roundtrip',
			{ deductPantry: true, leftoverServings: 0 },
			now
		);
		assert.deepEqual(notedMealCook.pantry, baselineMealCook.pantry);
	} finally {
		disposeEditor();
	}

	// Client reactivity check for RecipeImport draft review persistence
	const hookedImportClientSource = injectScriptHook(
		rawImport,
		`(globalThis as any).__onImportClientInit?.({
			get session() { return session; },
			updateStepSection,
			addStep,
			saveDraft
		});`
	);
	const importClientJs = compileSvelteClientScript(
		hookedImportClientSource,
		'src/lib/components/RecipeImport.svelte'
	);

	let importApi: any;
	let savedImportRecipe: Recipe | null = null;
	const ImportClient = loadSvelteClientComponent(importClientJs, {
		label: 'src/lib/components/RecipeImport.svelte',
		allowlist: draftClientAllowlist,
		globals: {
			...draftClientBaseGlobals,
			__onImportClientInit: (captured: any) => {
				importApi = captured;
			}
		}
	});

	const importSession = {
		...importSessionMod.emptyImportSession(),
		draft: structuredClone(createInitialState().recipes[0]),
		reviewingDraft: true
	};
	const disposeImport = svelteClient.effect_root(() => {
		ImportClient(
			{},
			{
				session: importSession,
				capture: async () => null,
				save: (next: Recipe) => {
					savedImportRecipe = next;
				},
				dictate: () => {}
			}
		);
	});
	try {
		importApi.session.draft.ingredients[0].note = '  15-ounce, rinsed  ';
		importApi.session.draft.ingredients[0].section = '  For the filling  ';
		importApi.updateStepSection(0, '  Make the filling  ');
		await svelte.tick();
		importApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.ok(savedImportRecipe);
		const persistedImport = savedImportRecipe as Recipe;
		assert.equal(persistedImport.ingredients[0].note, '15-ounce, rinsed');
		assert.equal(persistedImport.ingredients[0].section, 'For the filling');
		assert.equal('note' in persistedImport.ingredients[1], false);
		assert.equal(persistedImport.stepSections?.[0], 'Make the filling');
	} finally {
		disposeImport();
	}
});

test('focusFirstInvalid expands closed ancestor details disclosures, scrolls the field row, and focuses with preventScroll', () => {
	let focusedOptions: FocusOptions | undefined;
	let scrolledBlock: ScrollLogicalPosition | undefined;
	const outerDetails: Record<string, unknown> = { open: false, parentElement: null };
	const innerDetails: Record<string, unknown> = {
		open: false,
		parentElement: {
			closest: (selector: string) => (selector === 'details' ? outerDetails : null)
		}
	};
	const fieldRow = {
		scrollIntoView: (opts?: ScrollIntoViewOptions) => {
			scrolledBlock = opts?.block;
		}
	};
	const invalidInput = {
		closest: (selector: string) => {
			if (selector === 'details') return innerDetails;
			if (selector.includes('.field')) return fieldRow;
			return null;
		},
		scrollIntoView: () => {},
		focus: (opts?: FocusOptions) => {
			focusedOptions = opts;
		}
	} as unknown as HTMLElement;

	const container = {
		querySelector: () => invalidInput
	} as unknown as ParentNode;

	const target = focusFirstInvalid(container);
	assert.equal(target, invalidInput);
	assert.equal(innerDetails.open, true);
	assert.equal(outerDetails.open, true);
	assert.equal(scrolledBlock, 'nearest');
	assert.deepEqual(focusedOptions, { preventScroll: true });

	let stagedScrolledBlock: ScrollLogicalPosition | undefined;
	const stagedRow = {
		scrollIntoView: (opts?: ScrollIntoViewOptions) => {
			stagedScrolledBlock = opts?.block;
		}
	};
	const invalidStagedInput = {
		closest: (selector: string) => (selector.includes('.staged-scan-row') ? stagedRow : null),
		scrollIntoView: () => {},
		focus: () => {}
	} as unknown as HTMLElement;
	assert.equal(
		focusFirstInvalid({ querySelector: () => invalidStagedInput } as unknown as ParentNode),
		invalidStagedInput
	);
	assert.equal(stagedScrolledBlock, 'nearest');
});

test('validateStagedScanItem enforces trimmed names up to 100 chars and finite quantities from 0.000001 to 1,000,000', () => {
	assert.deepEqual(validateStagedScanItem({ name: '  Baby spinach  ', quantity: 2 }), {
		name: '',
		quantity: ''
	});
	assert.deepEqual(validateStagedScanItem({ name: 'a'.repeat(100), quantity: 0.000001 }), {
		name: '',
		quantity: ''
	});
	assert.deepEqual(validateStagedScanItem({ name: 'Flour', quantity: 1_000_000 }), {
		name: '',
		quantity: ''
	});
	assert.deepEqual(validateStagedScanItem({ name: 'Milk', quantity: '2.5' }), {
		name: '',
		quantity: ''
	});

	assert.match(validateStagedScanItem({ name: '   ', quantity: 1 }).name, /ingredient name/i);
	assert.match(
		validateStagedScanItem({ name: 'a'.repeat(101), quantity: 1 }).name,
		/100 characters/i
	);

	for (const badQty of [
		null,
		undefined,
		'',
		'   ',
		0,
		-2,
		0.0000001,
		1_000_000.01,
		Number.NaN,
		Infinity,
		'abc'
	]) {
		assert.match(
			validateStagedScanItem({ name: 'Eggs', quantity: badQty }).quantity,
			/0\.000001 to 1,000,000/
		);
	}
});

test('focusFirstInvalid scrolls enclosing .picker-servings-bar into view before focusing with preventScroll', () => {
	const events: string[] = [];
	const pickerBar = {
		scrollIntoView: (opts?: ScrollIntoViewOptions) => {
			events.push(`bar-scroll:${opts?.block}`);
		}
	};
	const invalidInput = {
		closest: (selector: string) => {
			if (selector.includes('.picker-servings-bar')) return pickerBar;
			return null;
		},
		scrollIntoView: () => {
			events.push('input-scroll');
		},
		focus: (opts?: FocusOptions) => {
			events.push(`focus:${opts?.preventScroll}`);
		}
	} as unknown as HTMLElement;

	const container = {
		querySelector: () => invalidInput
	} as unknown as ParentNode;

	const target = focusFirstInvalid(container);
	assert.equal(target, invalidInput);
	assert.deepEqual(events, ['bar-scroll:nearest', 'focus:true']);
});

// --- SSR compilation & DOM/ARIA resolution helpers ---

function compileServerModule(
	filename: string,
	source: string,
	extraModules: Record<string, unknown> = {}
): Record<string, any> {
	const cjs = compileSvelteServer(source, filename);
	let sandbox!: Record<string, unknown>;
	const exports = evaluateCommonJsModule<Record<string, any>>(cjs, {
		mode: 'server',
		label: filename,
		allowlist: createPageModulePreset(
			{
				svelte,
				'./ToggleButton.svelte': noopComponent,
				'./StatusRegion.svelte': noopComponent,
				'#lib/components/ToggleButton.svelte': noopComponent,
				'#lib/components/DisclosureButton.svelte': noopComponent,
				'#lib/components/StatusRegion.svelte': noopComponent,
				'#lib/motion.ts': {
					...defaultMotionStub,
					prefersReducedMotion: () => true
				},
				'#lib/search-picker.ts': searchPickerMod,
				...extraModules
			},
			{ mode: 'server' }
		),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: makeMemoryStorage(),
			window: { location: { assign: () => {}, reload: () => {} } },
			navigator: { onLine: true }
		},
		onSandbox: (sb) => {
			sandbox = sb;
		}
	});
	return { exports, sandbox };
}

type ParsedTag = {
	tag: string;
	attrs: Record<string, string>;
};

function getTagById(tags: ParsedTag[], id: string): ParsedTag | undefined {
	return tags.find((entry) => entry.attrs.id === id);
}

function assertValidRenderedAccessibility(html: string, contextLabel: string): ParsedTag[] {
	const doc = parseHtml(html);
	const idMap = assertUniqueIds(doc, contextLabel);
	const elements = queryAll(doc, () => true);
	const tags: ParsedTag[] = elements.map((el) => ({
		tag: el.tag,
		attrs: Object.fromEntries(el.attrs)
	}));

	const controlTags = new Set(['input', 'select', 'textarea']);
	for (const el of elements) {
		if (el.tag === 'label') {
			const forId = el.attrs.get('for');
			if (forId) {
				const target = idMap.get(forId);
				assert.ok(
					target && controlTags.has(target.tag),
					`${contextLabel}: <label for="${forId}"> did not resolve to a rendered form control`
				);
			}
		}
		if (el.attrs.has('aria-describedby')) {
			const tokens = el.attrs.get('aria-describedby')!.trim().split(/\s+/).filter(Boolean);
			assert.ok(
				tokens.length > 0,
				`${contextLabel}: empty aria-describedby on <${el.tag} id="${el.attrs.get('id') ?? ''}">`
			);
			for (const token of tokens) {
				const target = idMap.get(token);
				assert.ok(
					target,
					`${contextLabel}: aria-describedby token "${token}" on <${el.tag} id="${el.attrs.get('id') ?? ''}"> did not resolve to any rendered id`
				);
				const text = collectText(target).replace(/\s+/g, ' ').trim();
				assert.ok(
					text.length > 0,
					`${contextLabel}: aria-describedby target #${token} had empty text`
				);
			}
		}
	}
	return tags;
}

const formFieldMod = compileServerModule(
	'src/lib/components/FormField.svelte',
	readFileSync('src/lib/components/FormField.svelte', 'utf8')
).exports;

const dialogCloseButtonSsrMod = compileServerModule(
	'src/lib/components/DialogCloseButton.svelte',
	readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8')
).exports;

const modalDialogSsrMod = compileServerModule(
	'src/lib/components/ModalDialog.svelte',
	readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
	{ '#lib/components/DialogCloseButton.svelte': dialogCloseButtonSsrMod }
).exports;

const mobileDrawerSsrMod = compileServerModule(
	'src/lib/components/MobileDrawer.svelte',
	readFileSync('src/lib/components/MobileDrawer.svelte', 'utf8')
).exports;

const dialogPrimitivesMap = {
	'#lib/components/ModalDialog.svelte': modalDialogSsrMod,
	'#lib/components/MobileDrawer.svelte': mobileDrawerSsrMod
};

const searchPickerSsrMod = compileServerModule(
	'src/lib/components/SearchPicker.svelte',
	readFileSync('src/lib/components/SearchPicker.svelte', 'utf8')
).exports;

const voiceSettingsSsrMod = compileServerModule(
	'src/lib/components/VoiceSettings.svelte',
	readFileSync('src/lib/components/VoiceSettings.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;

const accountDialogsSsrMod = compileServerModule(
	'src/lib/components/AccountDialogs.svelte',
	readFileSync('src/lib/components/AccountDialogs.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;

const householdDialogsSsrMod = compileServerModule(
	'src/lib/components/HouseholdDialogs.svelte',
	readFileSync('src/lib/components/HouseholdDialogs.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;

const voiceSessionBannerSsrMod = compileServerModule(
	'src/lib/components/VoiceSessionBanner.svelte',
	readFileSync('src/lib/components/VoiceSessionBanner.svelte', 'utf8')
).exports;

const hostAIDefaultSsrMod = compileServerModule(
	'src/lib/components/HostAIDefault.svelte',
	readFileSync('src/lib/components/HostAIDefault.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;

const rawAIConnectionSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
const hookedAIConnectionSource = injectScriptHook(
	rawAIConnectionSource,
	`(globalThis as any).__onAIConnectionInit?.({ togglePersonalOverride, setHost, get selectedHostAccount() { return selectedHostAccount; }, get hostError() { return hostError; } });`
);
const aiConnectionCompiled = compileServerModule(
	'src/lib/components/AIConnection.svelte',
	hookedAIConnectionSource,
	{
		'./FormField.svelte': formFieldMod,
		'./HostAIDefault.svelte': hostAIDefaultSsrMod,
		'./SearchPicker.svelte': searchPickerSsrMod
	}
);
const aiConnectionSsrMod = aiConnectionCompiled.exports;

test('rendered components resolve every aria-describedby and label[for] without duplicate IDs', () => {
	const sampleRecipe = structuredClone(createInitialState().recipes[0]);

	// 1. RecipeDetail across recipe/nutrition tabs and valid/invalid servings
	const rawDetail = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const hookedDetail = injectScriptHook(
		rawDetail,
		`(globalThis as any).__onDetailInit?.({ setTab(next: 'recipe' | 'nutrition') { tab = next; } });`
	);
	const detailCompiled = compileServerModule(
		'src/lib/components/RecipeDetail.svelte',
		hookedDetail,
		dialogPrimitivesMap
	);
	const detailBaseProps = {
		recipe: sampleRecipe,
		close: () => {},
		save: () => {},
		shop: () => {},
		plan: () => {},
		rate: () => {},
		nutrition: () => {},
		edit: () => {},
		remove: () => {},
		toggleHidden: () => {},
		busy: false
	};

	detailCompiled.sandbox.__onDetailInit = undefined;
	const detailValidHtml = render(detailCompiled.exports.default, {
		props: { ...detailBaseProps, initialServings: 4 }
	}).body;
	const detailValidTags = assertValidRenderedAccessibility(detailValidHtml, 'RecipeDetail valid');
	const validServingsInput = getTagById(detailValidTags, 'recipe-servings');
	assert.equal(validServingsInput?.attrs['aria-invalid'], 'false');
	assert.equal(validServingsInput?.attrs['aria-describedby'], 'servings-help');

	const detailInvalidHtml = render(detailCompiled.exports.default, {
		props: { ...detailBaseProps, initialServings: 0 }
	}).body;
	const detailInvalidTags = assertValidRenderedAccessibility(
		detailInvalidHtml,
		'RecipeDetail invalid servings'
	);
	const invalidServingsInput = getTagById(detailInvalidTags, 'recipe-servings');
	assert.equal(invalidServingsInput?.attrs['aria-invalid'], 'true');
	assert.equal(
		invalidServingsInput?.attrs['aria-describedby'],
		'servings-help recipe-servings-error'
	);
	assert.equal(getTagById(detailInvalidTags, 'recipe-servings-error')?.attrs.role, 'alert');

	detailCompiled.sandbox.__onDetailInit = (api: {
		setTab: (t: 'recipe' | 'nutrition') => void;
	}) => {
		api.setTab('nutrition');
	};
	const detailNutritionHtml = render(detailCompiled.exports.default, {
		props: { ...detailBaseProps, initialServings: 4 }
	}).body;
	assertValidRenderedAccessibility(detailNutritionHtml, 'RecipeDetail nutrition tab');

	// 2. RecipeEditor clean & submitted-invalid states
	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const hookedEditor = injectScriptHook(
		rawEditor,
		`(globalThis as any).__onEditorInit?.({
			submitInvalid() {
				submitted = true;
				tagsText = Array.from({ length: 31 }, (_, i) => 'tag-' + i).join(', ');
				pasteIngredientsOpen = true;
				pasteIngredientsError = 'Enter at least one valid ingredient with a quantity above zero.';
				pasteStepsOpen = true;
				pasteStepsError = 'Enter at least one cooking step.';
			}
		});`
	);
	const editorCompiled = compileServerModule(
		'src/lib/components/RecipeEditor.svelte',
		hookedEditor,
		{ './FormField.svelte': formFieldMod, ...dialogPrimitivesMap }
	);
	editorCompiled.sandbox.__onEditorInit = undefined;
	const editorCleanHtml = render(editorCompiled.exports.default, {
		props: {
			recipe: sampleRecipe,
			mode: 'edit',
			canUploadCover: true,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(editorCleanHtml, 'RecipeEditor clean');

	const brokenRecipe = structuredClone(sampleRecipe);
	brokenRecipe.title = '   ';
	brokenRecipe.time = 0;
	brokenRecipe.servings = 0;
	brokenRecipe.image = 'http://insecure.example/cover.jpg';
	brokenRecipe.source = 'http://insecure.example/original';
	brokenRecipe.ingredients = [{ name: '', quantity: 0, unit: '' }];
	brokenRecipe.steps = ['   '];
	brokenRecipe.nutrition.calories = -5;
	editorCompiled.sandbox.__onEditorInit = (api: { submitInvalid: () => void }) =>
		api.submitInvalid();
	const editorInvalidHtml = render(editorCompiled.exports.default, {
		props: {
			recipe: brokenRecipe,
			mode: 'create',
			canUploadCover: true,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	const editorInvalidTags = assertValidRenderedAccessibility(
		editorInvalidHtml,
		'RecipeEditor invalid'
	);
	assert.equal(getTagById(editorInvalidTags, 'editor-title')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(editorInvalidTags, 'editor-source')?.attrs['aria-describedby'],
		'editor-source-help editor-source-error'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-paste-ingredients')?.attrs['aria-describedby'],
		'editor-paste-ingredients-help editor-paste-ingredients-error'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-paste-steps')?.attrs['aria-describedby'],
		'editor-paste-steps-help editor-paste-steps-error'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-tags')?.attrs['aria-describedby'],
		'editor-tags-help editor-tags-error'
	);
	assert.equal(
		getTagById(editorInvalidTags, 'editor-ingredient-0-name')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(getTagById(editorInvalidTags, 'editor-step-0')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(editorInvalidTags, 'editor-nutrition-calories')?.attrs['aria-invalid'],
		'true'
	);

	// 3. RecipeImport capture & draft-review states (including unique #recipe-import-title)
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const hookedImport = injectScriptHook(
		rawImport,
		`(globalThis as any).__onImportInit?.({
			markCaptureInvalid() { captureSubmitted = true; error = 'Could not read that link.'; },
			markCaptureSubmittedOnly() { captureSubmitted = true; error = ''; },
			markMissingAI() {
				needsAISettings = true;
				error = 'This page does not publish structured recipe data. Connect a model in Settings to extract it, or paste the recipe text.';
			},
			markDraftInvalid() {
				draftSubmitted = true;
				moreDetailsOpen = true;
				tagsText = Array.from({ length: 31 }, (_, i) => 'tag-' + i).join(', ');
				pasteIngredientsOpen = true;
				pasteIngredientsError = 'Enter at least one ingredient line to add.';
				pasteStepsOpen = true;
				pasteStepsError = 'Enter at least one cooking step.';
			}
		});`
	);
	const importCompiled = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		hookedImport,
		{ './FormField.svelte': formFieldMod }
	);
	importCompiled.sandbox.__onImportInit = (api: { markCaptureInvalid: () => void }) =>
		api.markCaptureInvalid();
	const importCaptureHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				url: 'ftp://invalid.example/recipe'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importCaptureTags = assertValidRenderedAccessibility(
		importCaptureHtml,
		'RecipeImport capture invalid'
	);
	assert.equal(
		importCaptureTags.filter((t) => t.attrs.id === 'recipe-import-title').length,
		1,
		'expected exactly one #recipe-import-title in capture view'
	);
	const importUrlInput = getTagById(importCaptureTags, 'import-recipe-url');
	assert.equal(importUrlInput?.attrs.type, 'text');
	assert.equal(importUrlInput?.attrs.inputmode, 'url');
	assert.equal(importUrlInput?.attrs.autocapitalize, 'off');
	assert.equal(importUrlInput?.attrs.autocorrect, 'off');
	assert.equal(importUrlInput?.attrs.spellcheck, 'false');
	assert.equal(importUrlInput?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(importCaptureTags, 'import-link-help'), undefined);
	assert.equal(
		importUrlInput?.attrs['aria-describedby'],
		'import-source-help import-recipe-url-error'
	);

	// Valid public HTTPS link that failed server readability shows #import-link-help fallback hint
	importCompiled.sandbox.__onImportInit = (api: { markCaptureInvalid: () => void }) =>
		api.markCaptureInvalid();
	const importReadableErrorHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				url: 'https://example.com/recipe'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importReadableErrorTags = assertValidRenderedAccessibility(
		importReadableErrorHtml,
		'RecipeImport capture server readability error'
	);
	assert.ok(getTagById(importReadableErrorTags, 'import-link-help'));
	assert.equal(
		getTagById(importReadableErrorTags, 'import-recipe-url')?.attrs['aria-describedby'],
		'import-source-help import-link-help import-capture-error'
	);

	importCompiled.sandbox.__onImportInit = (api: { markCaptureSubmittedOnly: () => void }) =>
		api.markCaptureSubmittedOnly();
	const shareStringHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				url: 'Crispy Smashed Potatoes https://recipes.example.com/smashed-potatoes'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const shareStringTags = assertValidRenderedAccessibility(
		shareStringHtml,
		'RecipeImport valid share string'
	);
	assert.equal(getTagById(shareStringTags, 'import-recipe-url')?.attrs['aria-invalid'], 'false');

	importCompiled.sandbox.__onImportInit = (api: { markMissingAI: () => void }) =>
		api.markMissingAI();
	const missingAiHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				url: 'https://blog.example.com/unstructured-chili',
				text: 'Halve the salt'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			openSettings: () => {},
			onbacktosearch: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(missingAiHtml, 'RecipeImport HTTP 422 missing AI recovery');
	assert.match(missingAiHtml, /class="secondary full"[^>]*>[\s\S]*Open Settings/);
	assert.match(missingAiHtml, /Back to search results/);

	importCompiled.sandbox.__onImportInit = undefined;
	const importFromSearchHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				url: 'https://recipes.example/laksa'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			onbacktosearch: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(importFromSearchHtml, 'RecipeImport back to search results');
	assert.match(importFromSearchHtml, /Back to search results/);

	importCompiled.sandbox.__onImportInit = undefined;
	const visionDisabledHtml = render(importCompiled.exports.default, {
		props: {
			session: importCompiled.exports.emptyImportSession(),
			visionSupported: false,
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			openSettings: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(visionDisabledHtml, 'RecipeImport vision disabled');
	assert.match(visionDisabledHtml, /class="text-button"[^>]*>Settings<\/button>/);

	const adjustmentsOnlyHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				adjustments: 'Swap chicken for tofu and halve for 2'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const adjustmentsOnlyTags = assertValidRenderedAccessibility(
		adjustmentsOnlyHtml,
		'RecipeImport adjustments field'
	);
	assert.match(
		adjustmentsOnlyHtml,
		/<label[^>]*for="import-recipe-text"[^>]*>Recipe text<\/label>/
	);
	assert.match(
		adjustmentsOnlyHtml,
		/<label[^>]*for="import-recipe-adjustments"[^>]*>Changes for AI \(optional\)<\/label>/
	);
	const importAdjustmentsTextarea = getTagById(adjustmentsOnlyTags, 'import-recipe-adjustments');
	assert.equal(importAdjustmentsTextarea?.attrs.maxlength, '2000');
	assert.equal(importAdjustmentsTextarea?.attrs['aria-describedby'], 'import-source-help');
	assert.match(adjustmentsOnlyHtml, /<button type="button" class="text-button">Clear<\/button>/);

	importCompiled.sandbox.__onImportInit = (api: { markDraftInvalid: () => void }) =>
		api.markDraftInvalid();
	const importDraftHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				draft: structuredClone(brokenRecipe),
				reviewingDraft: true
			},
			canUploadCover: true,
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importDraftTags = assertValidRenderedAccessibility(
		importDraftHtml,
		'RecipeImport draft invalid'
	);
	assert.equal(
		importDraftTags.filter((t) => t.attrs.id === 'recipe-import-title').length,
		1,
		'expected exactly one #recipe-import-title in draft review view'
	);
	assert.equal(getTagById(importDraftTags, 'import-title')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(importDraftTags, 'import-tags')?.attrs['aria-describedby'],
		'import-tags-help import-tags-error'
	);
	assert.equal(
		getTagById(importDraftTags, 'import-image')?.attrs['aria-describedby'],
		'import-image-help import-image-error'
	);
	assert.equal(
		getTagById(importDraftTags, 'import-source')?.attrs['aria-describedby'],
		'import-source-help import-source-error'
	);
	assert.equal(
		getTagById(importDraftTags, 'import-paste-ingredients')?.attrs['aria-describedby'],
		'import-paste-ingredients-help import-paste-ingredients-error'
	);
	assert.equal(
		importDraftTags.some((t) => t.tag === 'a'),
		false,
		'insecure draft.source must not render as an anchor href'
	);

	importCompiled.sandbox.__onImportInit = undefined;
	const validSourcedDraft = structuredClone(sampleRecipe);
	validSourcedDraft.source = 'https://example.com/recipes/skillet-chickpeas';
	const importValidHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				draft: validSourcedDraft,
				reviewingDraft: true
			},
			canUploadCover: false,
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importValidTags = assertValidRenderedAccessibility(
		importValidHtml,
		'RecipeImport draft valid signed-out'
	);
	assert.equal(
		importValidTags.find((t) => t.tag === 'a')?.attrs.href,
		'https://example.com/recipes/skillet-chickpeas'
	);

	// 4. VoiceSettings, HostAIDefault & AIConnection
	assertValidRenderedAccessibility(
		render(voiceSettingsSsrMod.default, {
			props: { provider: 'auto', model: '', apiKey: '', localAvailable: false }
		}).body,
		'VoiceSettings signed-out auto'
	);
	assertValidRenderedAccessibility(
		render(voiceSettingsSsrMod.default, {
			props: {
				provider: 'local',
				model: '',
				apiKey: '',
				localAvailable: false,
				userId: 'user-1'
			}
		}).body,
		'VoiceSettings local unavailable'
	);

	const hostDefaultStandaloneHtml = render(hostAIDefaultSsrMod.default, {
		props: {
			host: { model: 'gpt-5.4' },
			signedIn: true,
			usingHost: true,
			usePersonalAI: false,
			ontoggle: () => {}
		}
	}).body;
	const hostDefaultStandaloneTags = assertValidRenderedAccessibility(
		hostDefaultStandaloneHtml,
		'HostAIDefault standalone active'
	);
	assert.equal(
		getTagById(hostDefaultStandaloneTags, 'ai-host-override')?.attrs['aria-describedby'],
		'ai-host-override-help'
	);
	assert.equal(
		getTagById(hostDefaultStandaloneTags, 'ai-host-override')?.attrs['aria-invalid'],
		'false'
	);
	assert.equal(
		getTagById(hostDefaultStandaloneTags, 'ai-host-connection')?.attrs['aria-describedby'],
		'ai-host-help'
	);
	assert.equal(
		getTagById(hostDefaultStandaloneTags, 'ai-host-model')?.attrs['aria-describedby'],
		'ai-host-model-help'
	);

	const hostOverrideStandaloneHtml = render(hostAIDefaultSsrMod.default, {
		props: {
			host: { model: 'gpt-5.4' },
			signedIn: true,
			usingHost: false,
			usePersonalAI: true,
			ontoggle: () => {}
		}
	}).body;
	const hostOverrideStandaloneTags = assertValidRenderedAccessibility(
		hostOverrideStandaloneHtml,
		'HostAIDefault standalone override'
	);
	assert.equal(getTagById(hostOverrideStandaloneTags, 'ai-host-connection'), undefined);
	assert.equal(getTagById(hostOverrideStandaloneTags, 'ai-host-model'), undefined);
	assert.ok(getTagById(hostOverrideStandaloneTags, 'ai-host-help'));

	assertValidRenderedAccessibility(
		render(aiConnectionSsrMod.default, {
			props: {
				preferences: structuredClone(createInitialState().preferences),
				apiKey: '',
				providers: [
					{
						id: 'openai',
						name: 'OpenAI',
						kind: 'api-key',
						configured: false,
						models: [{ id: 'gpt-5', name: 'GPT-5' }]
					}
				],
				accountModels: [],
				chatGPT: { configured: true, mode: 'popup', accounts: [] },
				signedIn: true,
				managedAuth: false,
				busy: false,
				loading: false,
				catalogError: 'Could not refresh model list.',
				authorizationUrl: '',
				device: null,
				oncancel: () => {},
				oncopycode: () => {},
				onselect: () => {},
				onaccount: () => {},
				onconnect: () => {},
				ondisconnect: () => {},
				onrefresh: () => {},
				onsignin: () => {}
			}
		}).body,
		'AIConnection api-key with catalog error'
	);

	let capturedToggle: ((enabled: boolean) => void) | undefined;
	const togglePrefs = structuredClone(createInitialState().preferences);
	assert.equal(togglePrefs.usePersonalAI, undefined);
	const overrideEvents: boolean[] = [];
	aiConnectionCompiled.sandbox.__onAIConnectionInit = (api: {
		togglePersonalOverride: (enabled: boolean) => void;
	}) => {
		capturedToggle = api.togglePersonalOverride;
	};
	const aiHostSignedInHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: togglePrefs,
			apiKey: '',
			providers: [],
			accountModels: [],
			chatGPT: {
				configured: true,
				mode: 'device',
				host: { model: 'gpt-5.4' },
				accounts: []
			},
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {},
			onoverride: (enabled: boolean) => overrideEvents.push(enabled)
		}
	}).body;
	aiConnectionCompiled.sandbox.__onAIConnectionInit = undefined;
	const aiHostSignedInTags = assertValidRenderedAccessibility(
		aiHostSignedInHtml,
		'AIConnection host default active'
	);
	assert.equal(
		getTagById(aiHostSignedInTags, 'ai-host-connection')?.attrs['aria-describedby'],
		'ai-host-help'
	);
	assert.equal(
		getTagById(aiHostSignedInTags, 'ai-host-model')?.attrs['aria-describedby'],
		'ai-host-model-help'
	);
	assert.ok(capturedToggle, 'expected togglePersonalOverride hook');
	capturedToggle(true);
	assert.equal(togglePrefs.usePersonalAI, true);
	capturedToggle(false);
	assert.equal(togglePrefs.usePersonalAI, false);
	assert.deepEqual(overrideEvents, [true, false]);

	const aiHostSignedOutHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: structuredClone(createInitialState().preferences),
			apiKey: '',
			providers: [],
			accountModels: [],
			chatGPT: {
				configured: true,
				mode: 'device',
				host: { model: 'gpt-5.4' },
				accounts: []
			},
			signedIn: false,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	const aiHostSignedOutTags = assertValidRenderedAccessibility(
		aiHostSignedOutHtml,
		'AIConnection host default signed-out'
	);
	assert.equal(
		getTagById(aiHostSignedOutTags, 'ai-host-connection')?.attrs['aria-describedby'],
		'ai-signin-help ai-host-help'
	);

	assertValidRenderedAccessibility(
		render(aiConnectionSsrMod.default, {
			props: {
				preferences: {
					...structuredClone(createInitialState().preferences),
					usePersonalAI: true
				},
				apiKey: '',
				providers: [
					{
						id: 'openai',
						name: 'OpenAI',
						supported: true,
						models: [{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true }]
					} as any
				],
				accountModels: [],
				chatGPT: {
					configured: true,
					mode: 'device',
					host: { model: 'gpt-5.4' },
					accounts: []
				},
				signedIn: true,
				managedAuth: false,
				busy: false,
				loading: false,
				catalogError: '',
				authorizationUrl: '',
				device: null,
				oncancel: () => {},
				oncopycode: () => {},
				onselect: () => {},
				onaccount: () => {},
				onconnect: () => {},
				ondisconnect: () => {},
				onrefresh: () => {},
				onsignin: () => {}
			}
		}).body,
		'AIConnection personal override active'
	);

	const connectedPersonalAccount = {
		id: 'acct-personal',
		label: 'Personal ChatGPT',
		connected: true,
		planEnabled: true
	};
	const aiHostWithPersonalSubHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: {
				...structuredClone(createInitialState().preferences),
				provider: 'chatgpt',
				chatgptAccountId: 'acct-personal',
				usePersonalAI: false
			},
			apiKey: '',
			providers: [],
			accountModels: [],
			chatGPT: {
				configured: true,
				mode: 'device',
				host: { model: 'gpt-5.4' },
				accounts: [connectedPersonalAccount]
			},
			activeAccount: connectedPersonalAccount,
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(
		aiHostWithPersonalSubHtml,
		'AIConnection host active with personal ChatGPT saved'
	);
	assert.equal(aiHostWithPersonalSubHtml.includes('Refresh account models'), false);

	const aiOverrideEmptySubHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: {
				...structuredClone(createInitialState().preferences),
				provider: 'chatgpt',
				chatgptAccountId: 'acct-personal',
				usePersonalAI: true
			},
			apiKey: '',
			providers: [],
			accountModels: [],
			chatGPT: {
				configured: true,
				mode: 'device',
				host: { model: 'gpt-5.4' },
				accounts: [connectedPersonalAccount]
			},
			activeAccount: connectedPersonalAccount,
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(
		aiOverrideEmptySubHtml,
		'AIConnection personal ChatGPT override empty catalog'
	);
	assert.equal(aiOverrideEmptySubHtml.includes('Refresh account models'), true);

	// Empty reasoning metadata ({ efforts: [], toggle: false }) hides `· reasoning` and `.reasoning-fields`, whereas active controls render them.
	const openPickerCompiled = compileServerModule(
		'src/lib/components/SearchPicker.svelte',
		injectScriptHook(
			readFileSync('src/lib/components/SearchPicker.svelte', 'utf8'),
			`if ((() => label)() === 'Model') open = true;`,
			'src/lib/components/SearchPicker.svelte'
		)
	).exports;
	const aiConnWithOpenModelPicker = compileServerModule(
		'src/lib/components/AIConnection.svelte',
		readFileSync('src/lib/components/AIConnection.svelte', 'utf8'),
		{
			'./FormField.svelte': formFieldMod,
			'./HostAIDefault.svelte': hostAIDefaultSsrMod,
			'./SearchPicker.svelte': openPickerCompiled
		}
	).exports;

	const baseConnPrefs = {
		...structuredClone(createInitialState().preferences),
		provider: 'openai',
		model: 'empty-reasoning-model'
	};
	const emptyReasoningHtml = render(aiConnWithOpenModelPicker.default, {
		props: {
			preferences: baseConnPrefs,
			apiKey: 'sk-test',
			providers: [
				{
					id: 'openai',
					name: 'OpenAI',
					supported: true,
					models: [
						{
							id: 'empty-reasoning-model',
							name: 'Empty Reasoning Model',
							vision: true,
							reasoning: { efforts: [], toggle: false }
						}
					]
				}
			],
			accountModels: [],
			chatGPT: { configured: true, mode: 'popup', accounts: [] },
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(emptyReasoningHtml, 'AIConnection empty reasoning');
	assert.match(emptyReasoningHtml, /empty-reasoning-model · image input/);
	assert.doesNotMatch(emptyReasoningHtml, /· reasoning/);
	assert.doesNotMatch(emptyReasoningHtml, /reasoning-fields/);

	const activeReasoningHtml = render(aiConnWithOpenModelPicker.default, {
		props: {
			preferences: { ...baseConnPrefs, model: 'capable-reasoning-model' },
			apiKey: 'sk-test',
			providers: [
				{
					id: 'openai',
					name: 'OpenAI',
					supported: true,
					models: [
						{
							id: 'capable-reasoning-model',
							name: 'Capable Reasoning Model',
							vision: true,
							reasoning: { efforts: ['low', 'medium', 'high'], toggle: false }
						}
					]
				}
			],
			accountModels: [],
			chatGPT: { configured: true, mode: 'popup', accounts: [] },
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(activeReasoningHtml, 'AIConnection active reasoning');
	assert.match(activeReasoningHtml, /capable-reasoning-model · image input · reasoning/);
	assert.match(activeReasoningHtml, /reasoning-fields/);

	// 5. SearchPicker, VoiceSettings, and AIConnection submitted invalid states
	const invalidPickerHtml = render(searchPickerSsrMod.default, {
		props: {
			id: 'ai-model',
			label: 'Model',
			value: '',
			options: [{ id: 'gpt-5', label: 'GPT-5' }],
			error: 'Choose a model to continue.'
		}
	}).body;
	const invalidPickerTags = assertValidRenderedAccessibility(
		invalidPickerHtml,
		'SearchPicker invalid'
	);
	assert.equal(getTagById(invalidPickerTags, 'ai-model-label')?.attrs.for, 'ai-model');
	assert.equal(getTagById(invalidPickerTags, 'ai-model')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(invalidPickerTags, 'ai-model')?.attrs['aria-describedby'],
		'ai-model-error'
	);

	// AIConnection catalog-omitted model links #ai-model-omitted-error via SearchPicker fieldAria
	const omittedModelPrefs = structuredClone(createInitialState().preferences);
	omittedModelPrefs.provider = 'openai';
	omittedModelPrefs.model = 'retired-gpt-model';
	const omittedModelHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: omittedModelPrefs,
			apiKey: 'sk-live-key',
			providers: [
				{
					id: 'openai',
					name: 'OpenAI',
					supported: true,
					auth: 'api-key',
					apiFormat: 'openai',
					models: [{ id: 'gpt-5', name: 'GPT-5', vision: true }]
				}
			],
			accountModels: [],
			chatGPT: { configured: false, mode: 'unavailable', accounts: [] },
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	const omittedModelTags = assertValidRenderedAccessibility(
		omittedModelHtml,
		'AIConnection SearchPicker omitted model fieldAria'
	);
	assert.equal(getTagById(omittedModelTags, 'ai-model')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(omittedModelTags, 'ai-model')?.attrs['aria-describedby'],
		'ai-model-omitted-error'
	);

	// #134 explicit personal-AI selection without credentials stays aria-invalid="false" when requireComplete is false
	const personalOverridePrefs = structuredClone(createInitialState().preferences);
	personalOverridePrefs.usePersonalAI = true;
	const personalOverrideHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: personalOverridePrefs,
			apiKey: '',
			providers: [
				{
					id: 'openai',
					name: 'OpenAI',
					supported: true,
					auth: 'api-key',
					apiFormat: 'openai',
					models: [{ id: 'gpt-4o-mini', name: 'GPT-4o mini', vision: true }]
				}
			],
			accountModels: [],
			chatGPT: {
				configured: true,
				mode: 'device',
				host: { model: 'gpt-5.4' },
				accounts: []
			},
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			submitted: true,
			requireComplete: false,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	const personalOverrideTags = assertValidRenderedAccessibility(
		personalOverrideHtml,
		'AIConnection #134 personal override without API key'
	);
	assert.equal(
		getTagById(personalOverrideTags, 'ai-host-override')?.attrs['aria-invalid'],
		'false'
	);
	assert.equal(
		getTagById(personalOverrideTags, 'ai-provider-api-key')?.attrs['aria-invalid'],
		'false'
	);

	const invalidVoiceHtml = render(voiceSettingsSsrMod.default, {
		props: {
			provider: 'groq',
			model: '   ',
			apiKey: '',
			localAvailable: false,
			userId: 'user-1',
			submitted: true
		}
	}).body;
	const invalidVoiceTags = assertValidRenderedAccessibility(
		invalidVoiceHtml,
		'VoiceSettings cloud invalid'
	);
	assert.equal(getTagById(invalidVoiceTags, 'voice-model')?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(invalidVoiceTags, 'voice-api-key')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(invalidVoiceTags, 'voice-api-key')?.attrs['aria-describedby'],
		'voice-api-key-help voice-api-key-error'
	);

	const invalidPrefs = structuredClone(createInitialState().preferences);
	invalidPrefs.provider = 'anthropic';
	invalidPrefs.model = '';
	invalidPrefs.reasoning = { enabled: true, budgetTokens: 50000 };
	const invalidAiMissingHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: invalidPrefs,
			apiKey: '',
			providers: [
				{
					id: 'anthropic',
					name: 'Anthropic',
					supported: true,
					auth: 'api-key',
					apiFormat: 'anthropic',
					models: [
						{
							id: 'claude-sonnet-4-5',
							name: 'Claude Sonnet 4.5',
							vision: true,
							reasoning: {
								toggle: true,
								efforts: [],
								budgetMin: 1024,
								budgetMax: 16384
							}
						}
					]
				}
			],
			accountModels: [],
			chatGPT: { configured: false, mode: 'unavailable', accounts: [] },
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			submitted: true,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	const invalidAiMissingTags = assertValidRenderedAccessibility(
		invalidAiMissingHtml,
		'AIConnection submitted missing key and model'
	);
	assert.equal(
		getTagById(invalidAiMissingTags, 'ai-provider-api-key')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(getTagById(invalidAiMissingTags, 'ai-model')?.attrs['aria-invalid'], 'true');

	const invalidBudgetPrefs = structuredClone(invalidPrefs);
	invalidBudgetPrefs.model = 'claude-sonnet-4-5';
	const invalidAiBudgetHtml = render(aiConnectionSsrMod.default, {
		props: {
			preferences: invalidBudgetPrefs,
			apiKey: 'sk-ant-test',
			providers: [
				{
					id: 'anthropic',
					name: 'Anthropic',
					supported: true,
					auth: 'api-key',
					apiFormat: 'anthropic',
					models: [
						{
							id: 'claude-sonnet-4-5',
							name: 'Claude Sonnet 4.5',
							vision: true,
							reasoning: {
								toggle: true,
								efforts: [],
								budgetMin: 1024,
								budgetMax: 16384
							}
						}
					]
				}
			],
			accountModels: [],
			chatGPT: { configured: false, mode: 'unavailable', accounts: [] },
			signedIn: true,
			managedAuth: false,
			busy: false,
			loading: false,
			submitted: true,
			catalogError: '',
			authorizationUrl: '',
			device: null,
			oncancel: () => {},
			oncopycode: () => {},
			onselect: () => {},
			onaccount: () => {},
			onconnect: () => {},
			ondisconnect: () => {},
			onrefresh: () => {},
			onsignin: () => {}
		}
	}).body;
	const invalidAiBudgetTags = assertValidRenderedAccessibility(
		invalidAiBudgetHtml,
		'AIConnection submitted out-of-range budget'
	);
	assert.equal(
		getTagById(invalidAiBudgetTags, 'ai-thinking-budget')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(
		getTagById(invalidAiBudgetTags, 'ai-thinking-budget')?.attrs['aria-describedby'],
		'ai-thinking-budget-help ai-thinking-budget-error'
	);
});

// --- +page.svelte modal accessibility & end-to-end login/onboarding harness ---

const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
const pageHookCode = `
	(globalThis as any).__onPageFormInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get query() { return query; },
		set query(value: string) { query = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get authMode() { return authMode; },
		set authMode(value: string) { authMode = value; },
		get name() { return name; },
		set name(value: string) { name = value; },
		get email() { return email; },
		set email(value: string) { email = value; },
		get password() { return password; },
		set password(value: string) { password = value; },
		get deletePassword() { return deletePassword; },
		set deletePassword(value: string) { deletePassword = value; },
		get error() { return error; },
		set error(value: string) { error = value; },
		get authErrorStatus() { return authErrorStatus; },
		set authErrorStatus(value: number | null) { authErrorStatus = value; },
		get formSubmitted() { return formSubmitted; },
		set formSubmitted(value: boolean) { formSubmitted = value; },
		get prompt() { return prompt; },
		set prompt(value: string) { prompt = value; },
		get resetToken() { return resetToken; },
		set resetToken(value: string) { resetToken = value; },
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get stagedScanItems() { return stagedScanItems; },
		set stagedScanItems(value: Array<{ id: string; name: string; quantity: number | string | null; unit: string; category: string; expires?: string }>) { stagedScanItems = value; },
		get joinCode() { return joinCode; },
		set joinCode(value: string) { joinCode = value; },
		get inviteCode() { return inviteCode; },
		set inviteCode(value: string) { inviteCode = value; },
		get canManageHousehold() { return canManageHousehold; },
		set canManageHousehold(value: boolean) { canManageHousehold = value; },
		get members() { return members; },
		set members(value: Array<{ id: string; name: string; email: string; role: string }>) { members = value; },
		get mealDate() { return mealDate; },
		set mealDate(value: string) { mealDate = value; },
		get mealSlot() { return mealSlot; },
		set mealSlot(value: string) { mealSlot = value; },
		get plannedServings() { return plannedServings; },
		set plannedServings(value: number | null) { plannedServings = value; },
		get editingMealId() { return editingMealId; },
		set editingMealId(value: string) { editingMealId = value; },
		get editingMealRecipeId() { return editingMealRecipeId; },
		set editingMealRecipeId(value: string) { editingMealRecipeId = value; },
		get cookingMealId() { return cookingMealId; },
		set cookingMealId(value: string) { cookingMealId = value; },
		get cookingRecipeId() { return cookingRecipeId; },
		set cookingRecipeId(value: string) { cookingRecipeId = value; },
		get cookingServings() { return cookingServings; },
		set cookingServings(value: number | null) { cookingServings = value; },
		get leftoverServings() { return leftoverServings; },
		set leftoverServings(value: number | null) { leftoverServings = value; },
		get capabilities() { return capabilities; },
		set capabilities(value: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = value; },
		set profileName(value: string) { profileName = value; },
		set profileEmail(value: string) { profileEmail = value; },
		set profileSubmitted(value: boolean) { profileSubmitted = value; },
		set profileError(value: string) { profileError = value; },
		set newPassword(value: string) { newPassword = value; },
		set confirmNewPassword(value: string) { confirmNewPassword = value; },
		set passwordSubmitted(value: boolean) { passwordSubmitted = value; },
		set passwordError(value: string) { passwordError = value; },
		get dialogEl() { return dialogEl; },
		set dialogEl(value: HTMLDivElement) { dialogEl = value; },
		get dialogFormEl() { return dialogFormEl; },
		set dialogFormEl(value: HTMLFormElement) { dialogFormEl = value; },
		get authEmailError() { return authEmailError; },
		get authPasswordError() { return authPasswordError; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		get hideConflictingRecipes() { return hideConflictingRecipes; },
		set hideConflictingRecipes(value: boolean) { hideConflictingRecipes = value; },
		get recipes() { return recipes; },
		get rankedPickerRecipes() { return rankedPickerRecipes; },
		get quizDietaryOpen() { return quizDietaryOpen; },
		get quizDiet() { return quizDiet; },
		get kitchenLoaded() { return kitchenLoaded; },
		set kitchenLoaded(value: boolean) { kitchenLoaded = value; },
		get syncing() { return syncing; },
		set syncing(value: boolean) { syncing = value; },
		get showPreferenceSetupPrompt() { return showPreferenceSetupPrompt; },
		get pantryFieldError() { return pantryFieldError; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		clearDialogError,
		addIngredients,
		dateKey,
		planRecipe,
		editPlannedMeal,
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(value: Recipe | null) { editingRecipe = value; },
		get editingRecipeMode() { return editingRecipeMode; },
		set recipeEditor(value: unknown) { recipeEditor = value as never; },
		get importSession() { return importSession; },
		set importSession(value: ImportSession) { importSession = value; },
		get recipeImport() { return recipeImport; },
		set recipeImport(value: unknown) { recipeImport = value as never; },
		get toastUndo() { return statusStore.state.toast?.undo ?? null; },
		openNewRecipe,
		openRecipeEditor,
		saveEditedRecipe,
		saveImportedRecipe,
		handleWindowKeydown,
		requestModalClose,
		handleModalEscape,
		authenticate,
		recover,
		openOnboarding,
		openGenerate,
		finishOnboarding,
		dismissPreferencePrompt,
		resetRecipeFilters,
		openRecipePicker,
		openRecipeCookDialog,
		get generateMaxTime() { return generateMaxTime; },
		set generateMaxTime(value: number) { generateMaxTime = value as any; },
		get generateDiet() { return generateDiet; },
		set generateDiet(value: string) { generateDiet = value as any; },
		get generateAllergies() { return generateAllergies; },
		set generateAllergies(value: string) { generateAllergies = value; }
	});
`;

const syncStatusSsrMod = compileServerModule(
	'src/lib/components/SyncStatus.svelte',
	readFileSync('src/lib/components/SyncStatus.svelte', 'utf8')
).exports;

const hookedPageSource = injectScriptHook(rawPageSource, pageHookCode);
const pageSsrCompiled = compileServerModule('src/routes/+page.svelte', hookedPageSource, {
	...dialogPrimitivesMap,
	'#lib/components/AccountDialogs.svelte': accountDialogsSsrMod,
	'#lib/components/HouseholdDialogs.svelte': householdDialogsSsrMod,
	'#lib/components/FormField.svelte': formFieldMod,
	'#lib/components/BasilAvatar.svelte': { default: noopComponent },
	'#lib/components/ToggleButton.svelte': noopComponent,
	'#lib/components/DisclosureButton.svelte': noopComponent,
	'#lib/components/SegmentedRadioGroup.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/TabList.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/RecipeDetail.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/SearchPicker.svelte': searchPickerSsrMod,
	'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/SyncStatus.svelte': syncStatusSsrMod,
	'#lib/components/AIConnection.svelte': aiConnectionSsrMod,
	'#lib/components/VoiceSessionBanner.svelte': voiceSessionBannerSsrMod,
	'#lib/components/VoiceSettings.svelte': voiceSettingsSsrMod,
	'#lib/components/RecipeImport.svelte': {
		__esModule: true,
		default: noopComponent,
		emptyImportSession: importSessionMod.emptyImportSession
	}
});

type PageFormApi = {
	kitchen: AppState;
	user: User | null;
	query: string;
	modal: string;
	authMode: string;
	name: string;
	email: string;
	password: string;
	deletePassword: string;
	error: string;
	authErrorStatus: number | null;
	formSubmitted: boolean;
	prompt: string;
	resetToken: string;
	pantryInput: string;
	stagedScanItems: Array<{
		id: string;
		name: string;
		quantity: number | string | null;
		unit: string;
		category: string;
		expires?: string;
	}>;
	joinCode: string;
	inviteCode: string;
	canManageHousehold: boolean;
	members: Array<{ id: string; name: string; email: string; role: string }>;
	mealDate: string;
	mealSlot: string;
	plannedServings: number | null;
	editingMealId: string;
	editingMealRecipeId: string;
	cookingMealId: string;
	cookingRecipeId: string;
	cookingServings: number | null;
	leftoverServings: number | null;
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	profileName: string;
	profileEmail: string;
	profileSubmitted: boolean;
	profileError: string;
	newPassword: string;
	confirmNewPassword: string;
	passwordSubmitted: boolean;
	passwordError: string;
	dialogEl: HTMLDivElement;
	dialogFormEl: HTMLFormElement;
	readonly authEmailError: string;
	readonly authPasswordError: string;
	page: string;
	filter: string;
	hideConflictingRecipes: boolean;
	readonly recipes: AppState['recipes'];
	readonly rankedPickerRecipes: AppState['recipes'];
	readonly quizDietaryOpen: boolean;
	readonly quizDiet: string;
	kitchenLoaded: boolean;
	syncing: boolean;
	readonly showPreferenceSetupPrompt: boolean;
	readonly pantryFieldError: string;
	readonly toast: string;
	clearDialogError: () => void;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	dateKey: (date: Date) => string;
	planRecipe: (recipe: Recipe, servings?: number, initialDate?: string) => void;
	editPlannedMeal: (meal: AppState['meals'][number]) => void;
	editingRecipe: Recipe | null;
	readonly editingRecipeMode: 'create' | 'edit';
	recipeEditor: unknown;
	importSession: importSessionMod.ImportSession;
	recipeImport: { hasUnappliedInput: () => boolean } | undefined;
	readonly toastUndo: (() => void) | null;
	openNewRecipe: () => void;
	openRecipeEditor: (recipe: Recipe) => void;
	saveEditedRecipe: (recipe: Recipe) => void;
	saveImportedRecipe: (recipe: Recipe) => void;
	handleWindowKeydown: (event: KeyboardEvent) => void;
	requestModalClose: () => void;
	handleModalEscape: (event: KeyboardEvent) => void;
	authenticate: (event: SubmitEvent) => Promise<void>;
	recover: (event: SubmitEvent) => Promise<void>;
	openOnboarding: () => void;
	openGenerate: () => void;
	finishOnboarding: (event: SubmitEvent) => void;
	dismissPreferencePrompt: () => void;
	resetRecipeFilters: () => void;
	openRecipePicker: (slotTarget?: { date: string; slot: string }) => void;
	openRecipeCookDialog: (recipe: Recipe, servings?: number) => void;
	generateMaxTime: number;
	generateDiet: string;
	generateAllergies: string;
};

function renderPageModal(setup: (api: PageFormApi) => void): string {
	pageSsrCompiled.sandbox.__onPageFormInit = setup;
	return render(pageSsrCompiled.exports.default, {
		props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
	}).body;
}

test('rendered +page.svelte modals resolve aria-describedby and keep unique IDs across error states', () => {
	const registerInvalidHtml = renderPageModal((api) => {
		api.modal = 'auth';
		api.authMode = 'register';
		api.name = 'A';
		api.email = 'not-an-email';
		api.password = 'short';
		api.formSubmitted = true;
	});
	const registerTags = assertValidRenderedAccessibility(registerInvalidHtml, '+page auth register');
	assert.equal(getTagById(registerTags, 'auth-name')?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(registerTags, 'auth-email')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(registerTags, 'auth-password')?.attrs['aria-describedby'],
		'auth-password-help auth-password-error'
	);

	const recoverInvalidHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: true, recipeSearch: false };
		api.modal = 'recover';
		api.email = 'chef@localhost';
		api.formSubmitted = true;
	});
	const recoverTags = assertValidRenderedAccessibility(recoverInvalidHtml, '+page recover invalid');
	assert.equal(
		getTagById(recoverTags, 'recover-email')?.attrs['aria-describedby'],
		'recover-email-help recover-email-error'
	);

	const resetErrorHtml = renderPageModal((api) => {
		api.modal = 'reset';
		api.password = 'valid-ten-char-password';
		api.error = 'Reset link expired.';
	});
	const resetTags = assertValidRenderedAccessibility(resetErrorHtml, '+page reset server error');
	assert.equal(
		getTagById(resetTags, 'reset-password')?.attrs['aria-describedby'],
		'reset-password-help recover-form-error'
	);

	const deleteErrorHtml = renderPageModal((api) => {
		api.modal = 'delete';
		api.deletePassword = '';
		api.formSubmitted = true;
		api.error = 'Incorrect password.';
	});
	assertValidRenderedAccessibility(deleteErrorHtml, '+page delete combined inline+server error');

	const pantryInvalidHtml = renderPageModal((api) => {
		api.modal = 'pantry';
		api.pantryInput = '0 g flour';
		api.formSubmitted = true;
	});
	const pantryTags = assertValidRenderedAccessibility(pantryInvalidHtml, '+page pantry invalid');
	assert.equal(
		getTagById(pantryTags, 'pantry-ingredients')?.attrs['aria-describedby'],
		'pantry-ingredients-help pantry-ingredients-error'
	);

	const stagedOnlyInvalidHtml = renderPageModal((api) => {
		api.modal = 'pantry';
		api.pantryInput = '';
		api.stagedScanItems = [
			{ id: 'scan-1', name: '  ', quantity: 0, unit: 'each', category: 'Produce', expires: '' }
		];
		api.formSubmitted = true;
	});
	const stagedOnlyTags = assertValidRenderedAccessibility(
		stagedOnlyInvalidHtml,
		'+page pantry staged scan invalid with empty manual input'
	);
	assert.equal(getTagById(stagedOnlyTags, 'staged-scan-0-name')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(stagedOnlyTags, 'staged-scan-0-name')?.attrs['aria-describedby'],
		'staged-scan-0-name-error'
	);
	assert.equal(getTagById(stagedOnlyTags, 'staged-scan-0-name-error')?.attrs.role, 'alert');
	assert.equal(getTagById(stagedOnlyTags, 'staged-scan-0-quantity')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(stagedOnlyTags, 'staged-scan-0-quantity')?.attrs['aria-describedby'],
		'staged-scan-0-quantity-error'
	);
	assert.equal(getTagById(stagedOnlyTags, 'staged-scan-0-quantity-error')?.attrs.role, 'alert');
	assert.equal(getTagById(stagedOnlyTags, 'pantry-ingredients')?.attrs['aria-invalid'], 'false');
	assert.equal(getTagById(stagedOnlyTags, 'pantry-ingredients-error'), undefined);

	const stagedAndManualInvalidHtml = renderPageModal((api) => {
		api.modal = 'pantry';
		api.pantryInput = '0 g flour';
		api.stagedScanItems = [
			{ id: 'scan-1', name: 'Eggs', quantity: 6, unit: 'each', category: 'Dairy', expires: '' },
			{ id: 'scan-2', name: 'Milk', quantity: -1, unit: 'L', category: 'Dairy', expires: '' }
		];
		api.formSubmitted = true;
	});
	const stagedAndManualTags = assertValidRenderedAccessibility(
		stagedAndManualInvalidHtml,
		'+page pantry mixed staged and manual invalid'
	);
	assert.equal(
		getTagById(stagedAndManualTags, 'staged-scan-0-name')?.attrs['aria-invalid'],
		'false'
	);
	assert.equal(
		getTagById(stagedAndManualTags, 'staged-scan-0-quantity')?.attrs['aria-invalid'],
		'false'
	);
	assert.equal(
		getTagById(stagedAndManualTags, 'staged-scan-1-name')?.attrs['aria-invalid'],
		'false'
	);
	assert.equal(
		getTagById(stagedAndManualTags, 'staged-scan-1-quantity')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(
		getTagById(stagedAndManualTags, 'pantry-ingredients')?.attrs['aria-invalid'],
		'true'
	);

	let renderedTodayKey = '';
	const planInvalidHtml = renderPageModal((api) => {
		renderedTodayKey = api.dateKey(new Date());
		api.modal = 'plan';
		api.mealDate = '2026-11-10';
		api.plannedServings = 0;
		api.formSubmitted = true;
	});
	const planTags = assertValidRenderedAccessibility(planInvalidHtml, '+page plan invalid');
	assert.equal(getTagById(planTags, 'plan-date')?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(planTags, 'plan-date')?.attrs['min'], renderedTodayKey);
	assert.equal(getTagById(planTags, 'plan-date')?.attrs['aria-describedby'], 'plan-date-error');
	assert.equal(getTagById(planTags, 'plan-date-error')?.attrs.role, 'alert');
	assert.equal(getTagById(planTags, 'plan-slot')?.attrs['aria-invalid'], 'false');
	assert.equal(
		getTagById(planTags, 'plan-servings')?.attrs['aria-describedby'],
		'plan-servings-help plan-servings-error'
	);
	assert.equal(getTagById(planTags, 'plan-servings-error')?.attrs.role, undefined);

	const editMealInvalidHtml = renderPageModal((api) => {
		const meal = api.kitchen.meals[0];
		api.editingMealId = meal.id;
		api.modal = 'editMeal';
		api.mealDate = '';
		api.mealSlot = 'Lunch';
		api.plannedServings = 0;
		api.formSubmitted = true;
	});
	const editMealTags = assertValidRenderedAccessibility(
		editMealInvalidHtml,
		'+page editMeal invalid'
	);
	assert.equal(getTagById(editMealTags, 'edit-meal-date')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(editMealTags, 'edit-meal-date')?.attrs['aria-describedby'],
		'edit-meal-date-error'
	);
	assert.equal(getTagById(editMealTags, 'edit-meal-date-error')?.attrs.role, 'alert');
	assert.equal(getTagById(editMealTags, 'edit-meal-slot')?.attrs['aria-invalid'], 'false');
	assert.equal(getTagById(editMealTags, 'edit-meal-servings')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(editMealTags, 'edit-meal-servings')?.attrs['aria-describedby'],
		'edit-meal-servings-help edit-meal-servings-error'
	);
	assert.equal(getTagById(editMealTags, 'edit-meal-servings-error')?.attrs.role, undefined);

	const editMealServingsOnlyHtml = renderPageModal((api) => {
		const meal = api.kitchen.meals[0];
		api.editingMealId = meal.id;
		api.modal = 'editMeal';
		api.mealDate = meal.date;
		api.mealSlot = 'Breakfast';
		api.plannedServings = 0;
		api.formSubmitted = true;
	});
	const editMealServingsTags = assertValidRenderedAccessibility(
		editMealServingsOnlyHtml,
		'+page editMeal servings-only invalid'
	);
	assert.equal(getTagById(editMealServingsTags, 'edit-meal-date')?.attrs['aria-invalid'], 'false');
	assert.equal(
		getTagById(editMealServingsTags, 'edit-meal-date')?.attrs['aria-describedby'],
		undefined
	);
	assert.equal(
		getTagById(editMealServingsTags, 'edit-meal-servings')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(getTagById(editMealServingsTags, 'edit-meal-servings-error')?.attrs.role, 'alert');

	const historicalDate = '2026-11-15';
	const editMealHtml = renderPageModal((api) => {
		const meal = { ...api.kitchen.meals[0], date: historicalDate };
		api.kitchen = { ...api.kitchen, meals: [meal] };
		api.editPlannedMeal(meal);
		api.mealDate = '2026-11-10';
		api.formSubmitted = true;
	});
	const editMealHistoricalTags = assertValidRenderedAccessibility(
		editMealHtml,
		'+page editMeal historical min invalid'
	);
	assert.equal(getTagById(editMealHistoricalTags, 'edit-meal-recipe')?.tag, 'select');
	assert.equal(getTagById(editMealHistoricalTags, 'edit-meal-date')?.attrs['min'], historicalDate);
	assert.equal(getTagById(editMealHistoricalTags, 'edit-meal-date')?.attrs['aria-invalid'], 'true');

	const cookInvalidHtml = renderPageModal((api) => {
		const meal = api.kitchen.meals[0];
		api.cookingMealId = meal.id;
		api.leftoverServings = (meal.servings ?? 2) + 2;
		api.modal = 'cookMeal';
		api.formSubmitted = true;
	});
	const cookTags = assertValidRenderedAccessibility(cookInvalidHtml, '+page cookMeal invalid');
	assert.equal(
		getTagById(cookTags, 'cook-leftovers')?.attrs['aria-describedby'],
		'cook-leftovers-help cook-leftovers-error'
	);

	const directCookInvalidHtml = renderPageModal((api) => {
		const todayMeal = api.kitchen.meals[0];
		const now = new Date();
		todayMeal.date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		const recipe = api.kitchen.recipes.find((entry) => entry.id === todayMeal.recipeId)!;
		api.openRecipeCookDialog(recipe);
		api.cookingServings = 0;
		api.leftoverServings = 5;
		api.formSubmitted = true;
	});
	const directCookTags = assertValidRenderedAccessibility(
		directCookInvalidHtml,
		'+page direct recipe cookMeal invalid'
	);
	assert.equal(
		getTagById(directCookTags, 'cook-servings')?.attrs['aria-describedby'],
		'cook-servings-help cook-servings-error'
	);
	assert.equal(getTagById(directCookTags, 'cook-todays-plan')?.attrs['aria-invalid'], 'false');
	assert.equal(getTagById(directCookTags, 'cook-deduct')?.attrs['aria-invalid'], 'false');

	const stalePlanCookHtml = renderPageModal((api) => {
		const todayMeal = api.kitchen.meals[0];
		const now = new Date();
		todayMeal.date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		const recipe = api.kitchen.recipes.find((entry) => entry.id === todayMeal.recipeId)!;
		api.openRecipeCookDialog(recipe);
		todayMeal.completedAt = '2026-11-29T12:00:00.000Z';
		api.formSubmitted = true;
	});
	const stalePlanTags = assertValidRenderedAccessibility(
		stalePlanCookHtml,
		'+page direct recipe cookMeal stale plan'
	);
	assert.equal(getTagById(stalePlanTags, 'cook-todays-plan')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(stalePlanTags, 'cook-todays-plan')?.attrs['aria-describedby'],
		'cook-todays-plan-help cook-todays-plan-error'
	);
	const stalePlanError = buildIdMap(parseHtml(stalePlanCookHtml)).get('cook-todays-plan-error');
	assert.ok(stalePlanError);
	assert.match(collectText(stalePlanError).replace(/\s+/g, ' ').trim(), /already marked cooked/i);

	const householdHtml = renderPageModal((api) => {
		api.modal = 'household';
		api.canManageHousehold = true;
		api.inviteCode = 'INV-999';
		api.members = [{ id: 'u-1', name: 'Chef', email: 'chef@example.com', role: 'owner' }];
		api.joinCode = '';
		api.formSubmitted = true;
		api.error = 'Invitation has expired.';
	});
	const householdTags = assertValidRenderedAccessibility(householdHtml, '+page household');
	assert.equal(
		getTagById(householdTags, 'household-join-code')?.attrs['aria-describedby'],
		'household-join-code-help household-solo-help household-join-code-error household-form-error'
	);

	const onboardingHtml = renderPageModal((api) => {
		api.kitchen.preferences.allergies = 'peanuts, '.repeat(80);
		api.openOnboarding();
	});
	const onboardingTags = assertValidRenderedAccessibility(onboardingHtml, '+page onboarding');
	const onboardingAllergies = getTagById(onboardingTags, 'onboarding-allergies');
	assert.equal(onboardingAllergies?.attrs.maxlength, '2000');
	assert.equal(onboardingAllergies?.attrs['aria-invalid'], 'false');

	const searchHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: false };
		api.modal = 'search';
		api.error = 'Search failed.';
	});
	const searchTags = assertValidRenderedAccessibility(searchHtml, '+page search');
	assert.equal(
		getTagById(searchTags, 'search-query')?.attrs['aria-describedby'],
		'search-query-help search-unavailable-help search-form-error'
	);

	const guestEnabledSearchHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: true };
		api.user = null;
		api.modal = 'search';
	});
	const guestEnabledSearchTags = assertValidRenderedAccessibility(
		guestEnabledSearchHtml,
		'+page guest search enabled'
	);
	assert.equal(
		getTagById(guestEnabledSearchTags, 'search-query')?.attrs['aria-describedby'],
		'search-query-help search-guest-help'
	);
	assert.doesNotMatch(guestEnabledSearchHtml, /BRAVE_SEARCH_API_KEY/);
	const guestSearchHelp = buildIdMap(parseHtml(guestEnabledSearchHtml)).get('search-guest-help');
	assert.ok(guestSearchHelp);
	assert.match(
		collectText(guestSearchHelp).replace(/\s+/g, ' ').trim(),
		/Sign in or create an account to search recipes online/
	);

	for (const targetPage of ['discover', 'saved'] as const) {
		const filteredEmptyHtml = renderPageModal((api) => {
			api.capabilities = { emailDelivery: false, recipeSearch: true };
			api.page = targetPage;
			if (targetPage === 'saved') {
				api.kitchen.recipes[0].saved = true;
			}
			api.query = 'nonexistent-laksa-query';
			api.modal = '';
		});
		assertValidRenderedAccessibility(filteredEmptyHtml, `+page ${targetPage} filtered empty`);
		assert.match(
			filteredEmptyHtml,
			/<div class="recipe-actions">[\s\S]*?recipe-search-action[\s\S]*?Find recipes online/
		);
		assert.match(
			filteredEmptyHtml,
			/filtered-recipe-empty[\s\S]*?empty-state-actions[\s\S]*?Find recipes online[\s\S]*?Reset filters/
		);
	}

	const cliRecoverHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: false };
		api.modal = 'recover';
		api.email = 'cook@example.com';
	});
	const cliRecoverTags = assertValidRenderedAccessibility(cliRecoverHtml, '+page recover cli');
	assert.equal(getTagById(cliRecoverTags, 'cli-recover-email')?.attrs['aria-invalid'], 'false');
	assert.match(
		cliRecoverHtml,
		/npm run auth:reset-password -- --email 'cook@example\.com' --password-stdin/
	);

	const cliRecoverInvalidHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: false };
		api.modal = 'recover';
		api.email = 'invalid-email';
	});
	const cliRecoverInvalidTags = assertValidRenderedAccessibility(
		cliRecoverInvalidHtml,
		'+page recover cli invalid'
	);
	assert.equal(
		getTagById(cliRecoverInvalidTags, 'cli-recover-email')?.attrs['aria-invalid'],
		'true'
	);
	assert.equal(
		getTagById(cliRecoverInvalidTags, 'cli-recover-email')?.attrs['aria-describedby'],
		'cli-recover-email-help cli-recover-email-error'
	);
	assert.match(
		cliRecoverInvalidHtml,
		/npm run auth:reset-password -- --email 'you@example\.com' --password-stdin/
	);

	const settingsInvalidHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: false };
		api.user = {
			id: 'u-1',
			householdId: 'h-1',
			name: 'Chef',
			email: 'chef@example.com',
			emailVerified: false
		};
		api.modal = 'settings';
		api.profileName = 'C';
		api.profileEmail = 'next@example.com';
		api.profileSubmitted = true;
		api.profileError = 'Email already in use.';
		api.newPassword = 'short';
		api.confirmNewPassword = 'mismatch-password';
		api.passwordSubmitted = true;
		api.passwordError = 'Current password is incorrect.';
	});
	const settingsTags = assertValidRenderedAccessibility(
		settingsInvalidHtml,
		'+page settings account controls'
	);
	assert.equal(getTagById(settingsTags, 'profile-name')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(settingsTags, 'profile-current-password')?.attrs['aria-describedby'],
		'profile-current-password-help profile-current-password-error profile-form-error'
	);
	assert.equal(
		getTagById(settingsTags, 'change-new-password')?.attrs['aria-describedby'],
		'change-new-password-help change-new-password-error password-form-error'
	);
	assert.equal(getTagById(settingsTags, 'change-confirm-password')?.attrs['aria-invalid'], 'true');
});

test('login flow allows non-standard non-empty emails to reach server and links server login errors via aria-describedby', async () => {
	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

	const authCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
	let focusedInvalidCount = 0;

	let api!: PageFormApi;
	const PageLoginClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'src/routes/+page.svelte',
		allowlist: createPageModulePreset({
			svelte,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			},
			'#lib/search-picker.ts': searchPickerMod
		}),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: makeMemoryStorage(),
			window: { location: { assign: () => {}, reload: () => {} } },
			navigator: { onLine: true },
			fetch: async (url: string, init?: RequestInit) => {
				if (url.startsWith('/api/auth') && init?.method === 'POST') {
					const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
					authCalls.push({ url, body: parsed });
					return new Response(JSON.stringify({ error: 'Invalid email or password.' }), {
						status: 401,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({}), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			},
			__onPageFormInit: (captured: PageFormApi) => {
				api = captured;
			}
		}
	});

	const dispose = svelteClient.effect_root(() => {
		PageLoginClient(
			{},
			{
				data: { authMode: 'local', loginUrl: null, logoutUrl: null }
			}
		);
	});

	try {
		const fakeForm = {
			querySelector: () => ({
				closest: () => null,
				scrollIntoView: () => {},
				focus: () => {
					focusedInvalidCount += 1;
				}
			})
		} as unknown as HTMLFormElement;
		const submitEvent = { preventDefault: () => {} } as SubmitEvent;

		// 1. Blank login fields fail inline without hitting /api/auth.
		api.modal = 'auth';
		api.authMode = 'login';
		await svelte.tick();
		api.email = '   ';
		api.password = '';
		api.dialogFormEl = fakeForm;
		await api.authenticate(submitEvent);
		assert.equal(authCalls.length, 0);
		assert.equal(api.formSubmitted, true);
		assert.equal(api.authEmailError, 'Enter your email address.');
		assert.equal(api.authPasswordError, 'Enter your password.');
		assert.equal(focusedInvalidCount, 1);

		const blankLoginHtml = renderPageModal((ssr) => {
			ssr.modal = api.modal;
			ssr.authMode = api.authMode;
			ssr.email = api.email;
			ssr.password = api.password;
			ssr.error = api.error;
			ssr.formSubmitted = api.formSubmitted;
		});
		const blankTags = assertValidRenderedAccessibility(blankLoginHtml, 'login blank inline error');
		assert.equal(getTagById(blankTags, 'auth-email')?.attrs['aria-invalid'], 'true');
		assert.equal(
			getTagById(blankTags, 'auth-email')?.attrs['aria-describedby'],
			'auth-email-error'
		);
		assert.equal(getTagById(blankTags, 'auth-password')?.attrs['aria-invalid'], 'true');
		assert.equal(
			getTagById(blankTags, 'auth-password')?.attrs['aria-describedby'],
			'auth-password-help auth-password-error'
		);

		// 2. Non-standard email ('chef@localhost') is NOT blocked client-side on login;
		// server 401 error marks #auth-email and #auth-password invalid and links #auth-form-error.
		api.email = 'chef@localhost';
		api.password = 'wrong-pass';
		await api.authenticate(submitEvent);
		assert.equal(authCalls.length, 1);
		assert.equal(authCalls[0].body.action, 'login');
		assert.equal(authCalls[0].body.email, 'chef@localhost');
		assert.equal(api.formSubmitted, false);
		assert.equal(api.error, 'Invalid email or password.');
		assert.equal(api.modal, 'auth');
		assert.equal(focusedInvalidCount, 2);

		const serverLoginErrorHtml = renderPageModal((ssr) => {
			ssr.modal = api.modal;
			ssr.authMode = api.authMode;
			ssr.email = api.email;
			ssr.password = api.password;
			ssr.error = api.error;
			ssr.formSubmitted = api.formSubmitted;
		});
		const serverErrorTags = assertValidRenderedAccessibility(
			serverLoginErrorHtml,
			'login server error'
		);
		assert.equal(getTagById(serverErrorTags, 'auth-email')?.attrs['aria-invalid'], 'true');
		assert.equal(
			getTagById(serverErrorTags, 'auth-email')?.attrs['aria-describedby'],
			'auth-form-error'
		);
		assert.equal(getTagById(serverErrorTags, 'auth-password')?.attrs['aria-invalid'], 'true');
		assert.equal(
			getTagById(serverErrorTags, 'auth-password')?.attrs['aria-describedby'],
			'auth-password-help auth-form-error'
		);
		assert.equal(getTagById(serverErrorTags, 'auth-form-error')?.attrs.role, 'alert');
		const serverAuthError = buildIdMap(parseHtml(serverLoginErrorHtml)).get('auth-form-error');
		assert.ok(serverAuthError);
		assert.equal(
			collectText(serverAuthError).replace(/\s+/g, ' ').trim(),
			'Invalid email or password.'
		);

		// 3. Onboarding preserves >500-char allergy strings up to the 2,000-char schema limit.
		const longAllergies = 'tree nuts, sesame, shellfish, '.repeat(40).trim();
		assert.ok(longAllergies.length > 500 && longAllergies.length <= 2_000);
		api.kitchen.preferences.allergies = longAllergies;
		api.openOnboarding();
		api.finishOnboarding(submitEvent);
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.onboardingStatus, 'completed');
		assert.equal(api.kitchen.preferences.allergies, longAllergies);

		// 4. Pantry modal addIngredients derives pantryFieldError on empty/invalid submits, focuses
		// first invalid control, clears inline error on edit, and reports skipped invalid entries once.
		const focusCountBeforePantry = focusedInvalidCount;
		api.modal = 'pantry';
		await svelte.tick();
		api.pantryInput = ' , ; \n ';
		api.dialogFormEl = fakeForm;
		await api.addIngredients(submitEvent);
		assert.equal(api.formSubmitted, true);
		assert.equal(api.modal, 'pantry');
		assert.equal(api.pantryFieldError, 'Enter at least one ingredient to add to your pantry.');
		assert.equal(focusedInvalidCount, focusCountBeforePantry + 1);

		api.pantryInput = '0 g flour, [Produce]';
		assert.equal(
			api.pantryFieldError,
			'Enter at least one valid ingredient with a quantity above zero.'
		);
		await api.addIngredients(submitEvent);
		assert.equal(api.formSubmitted, true);
		assert.equal(focusedInvalidCount, focusCountBeforePantry + 2);

		api.pantryInput = '3 avocados [Produce], 0 g flour, [Dairy], 2 eggs [Dairy, eggs]';
		assert.equal(api.pantryFieldError, '');
		await api.addIngredients(submitEvent);
		assert.equal(api.formSubmitted, false);
		assert.equal(api.modal, '');
		assert.equal(api.pantryInput, '');
		assert.equal(api.toast, '2 ingredients added to your pantry (2 invalid entries skipped).');
		assert.equal(
			api.kitchen.pantry.find(
				(item) => !item.sample && domainMod.normalizeName(item.name) === 'avocado'
			)?.category,
			'Produce'
		);
		assert.equal(
			api.kitchen.pantry.find(
				(item) => !item.sample && domainMod.normalizeName(item.name) === 'egg'
			)?.category,
			'Dairy, eggs'
		);
	} finally {
		dispose();
		statusMod.resetStatus();
	}
});

test('registration server errors follow W3C ARIA21 field scoping and editing inputs clears stale server errors immediately', async () => {
	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

	let serverAuthResponse = { status: 409, error: 'An account with this email already exists.' };
	const focusedIds: string[] = [];

	let api!: PageFormApi;
	const PageRegisterClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'src/routes/+page.svelte',
		allowlist: createPageModulePreset({
			svelte,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			},
			'#lib/search-picker.ts': searchPickerMod
		}),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: makeMemoryStorage(),
			window: { location: { assign: () => {}, reload: () => {} } },
			navigator: { onLine: true },
			fetch: async (url: string, init?: RequestInit) => {
				if (url.startsWith('/api/auth') && init?.method === 'POST') {
					return new Response(JSON.stringify({ error: serverAuthResponse.error }), {
						status: serverAuthResponse.status,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({}), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			},
			__onPageFormInit: (captured: PageFormApi) => {
				api = captured;
			}
		}
	});

	const dispose = svelteClient.effect_root(() => {
		PageRegisterClient({}, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});

	try {
		const submitEvent = { preventDefault: () => {} } as SubmitEvent;
		const makeFormSpy = (invalidControlId: string | null) =>
			({
				querySelector: (selector: string) => {
					if (selector.includes('aria-invalid="true"') && invalidControlId) {
						return {
							id: invalidControlId,
							closest: () => null,
							scrollIntoView: () => {},
							focus: () => focusedIds.push(invalidControlId)
						};
					}
					if (selector === '#auth-form-error') {
						return {
							id: 'auth-form-error',
							focus: () => focusedIds.push('auth-form-error')
						};
					}
					return null;
				}
			}) as unknown as HTMLFormElement;

		api.modal = 'auth';
		api.authMode = 'register';
		await svelte.tick();
		api.name = 'Ada Lovelace';
		api.email = 'ada@example.com';
		api.password = 'ValidPassword123!';

		// 1. HTTP 409 duplicate email marks ONLY #auth-email invalid.
		serverAuthResponse = { status: 409, error: 'An account with this email already exists.' };
		api.dialogFormEl = makeFormSpy('auth-email');
		await api.authenticate(submitEvent);
		assert.equal(api.authErrorStatus, 409);
		assert.deepEqual(focusedIds, ['auth-email']);

		const dupHtml = renderPageModal((ssr) => {
			ssr.modal = 'auth';
			ssr.authMode = 'register';
			ssr.name = api.name;
			ssr.email = api.email;
			ssr.password = api.password;
			ssr.error = api.error;
			ssr.authErrorStatus = api.authErrorStatus;
		});
		const dupTags = assertValidRenderedAccessibility(dupHtml, 'register 409 duplicate email');
		assert.equal(getTagById(dupTags, 'auth-name')?.attrs['aria-invalid'], 'false');
		assert.equal(getTagById(dupTags, 'auth-email')?.attrs['aria-invalid'], 'true');
		assert.equal(getTagById(dupTags, 'auth-email')?.attrs['aria-describedby'], 'auth-form-error');
		assert.equal(getTagById(dupTags, 'auth-password')?.attrs['aria-invalid'], 'false');

		// 2. Server password rejection marks ONLY #auth-password invalid and keeps #auth-email false.
		focusedIds.length = 0;
		serverAuthResponse = {
			status: 400,
			error: 'Password must be between 10 and 128 characters.'
		};
		api.dialogFormEl = makeFormSpy('auth-password');
		await api.authenticate(submitEvent);
		assert.equal(api.authErrorStatus, 400);
		assert.deepEqual(focusedIds, ['auth-password']);

		const pwdHtml = renderPageModal((ssr) => {
			ssr.modal = 'auth';
			ssr.authMode = 'register';
			ssr.name = api.name;
			ssr.email = api.email;
			ssr.password = api.password;
			ssr.error = api.error;
			ssr.authErrorStatus = api.authErrorStatus;
		});
		const pwdTags = assertValidRenderedAccessibility(pwdHtml, 'register 400 password error');
		assert.equal(getTagById(pwdTags, 'auth-name')?.attrs['aria-invalid'], 'false');
		assert.equal(getTagById(pwdTags, 'auth-email')?.attrs['aria-invalid'], 'false');
		assert.equal(getTagById(pwdTags, 'auth-password')?.attrs['aria-invalid'], 'true');
		assert.equal(
			getTagById(pwdTags, 'auth-password')?.attrs['aria-describedby'],
			'auth-password-help auth-form-error'
		);

		// 3. HTTP 429 rate-limit keeps ALL inputs aria-invalid="false" and focuses #auth-form-error.
		focusedIds.length = 0;
		serverAuthResponse = {
			status: 429,
			error: 'Too many authentication attempts. Try again shortly.'
		};
		api.dialogFormEl = makeFormSpy(null);
		await api.authenticate(submitEvent);
		assert.equal(api.authErrorStatus, 429);
		assert.deepEqual(focusedIds, ['auth-form-error']);

		const rateLimitHtml = renderPageModal((ssr) => {
			ssr.modal = 'auth';
			ssr.authMode = 'register';
			ssr.name = api.name;
			ssr.email = api.email;
			ssr.password = api.password;
			ssr.error = api.error;
			ssr.authErrorStatus = api.authErrorStatus;
		});
		const rateLimitTags = assertValidRenderedAccessibility(
			rateLimitHtml,
			'register 429 rate limit'
		);
		assert.equal(getTagById(rateLimitTags, 'auth-name')?.attrs['aria-invalid'], 'false');
		assert.equal(getTagById(rateLimitTags, 'auth-email')?.attrs['aria-invalid'], 'false');
		assert.equal(getTagById(rateLimitTags, 'auth-password')?.attrs['aria-invalid'], 'false');
		assert.equal(getTagById(rateLimitTags, 'auth-form-error')?.attrs.tabindex, '-1');

		// 4. Editing any input across auth, generate, household, delete, recover, reset, and search clears stale server error.
		for (const dialogCase of [
			{ modal: 'auth', controlId: 'auth-email' },
			{ modal: 'generate', controlId: 'generate-prompt' },
			{ modal: 'household', controlId: 'household-join-code' },
			{ modal: 'delete', controlId: 'delete-password' },
			{ modal: 'recover', controlId: 'recover-email' },
			{ modal: 'reset', controlId: 'reset-password' },
			{ modal: 'search', controlId: 'search-query' }
		]) {
			api.modal = dialogCase.modal;
			await svelte.tick();
			api.error = 'Server rejected submission.';
			api.authErrorStatus = 401;
			api.clearDialogError();
			assert.equal(
				api.error,
				'',
				`expected clearDialogError to clear error in ${dialogCase.modal}`
			);
			assert.equal(api.authErrorStatus, null);

			const clearedHtml = renderPageModal((ssr) => {
				ssr.capabilities = { emailDelivery: true, recipeSearch: true };
				ssr.canManageHousehold = true;
				ssr.modal = dialogCase.modal;
				ssr.email = 'ada@example.com';
				ssr.password = 'ValidPassword123!';
				ssr.deletePassword = 'ValidPassword123!';
				ssr.joinCode = 'INV-123';
				ssr.prompt = 'Cozy lentil soup';
				ssr.error = api.error;
				ssr.authErrorStatus = api.authErrorStatus;
			});
			const clearedTags = assertValidRenderedAccessibility(
				clearedHtml,
				`cleared ${dialogCase.modal}`
			);
			assert.equal(
				getTagById(clearedTags, dialogCase.controlId)?.attrs['aria-invalid'],
				'false',
				`expected #${dialogCase.controlId} aria-invalid="false" after clearing server error`
			);
		}
	} finally {
		dispose();
		statusMod.resetStatus();
	}
});

test('AIConnection keeps invalid thinking budget text in local draft state and RecipeImport rejects non-public dropped links inline', async () => {
	// 1. Reactive AIConnection draft isolation
	const rawAi = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
	const hookedAi = injectScriptHook(
		rawAi,
		`(globalThis as any).__onAiInit?.({
			get budgetDraft() { return budgetDraft; },
			get budgetError() { return budgetError; },
			get budgetInvalid() { return budgetInvalid; },
			handleBudgetInput
		});`
	);
	const aiClientJs = compileSvelteClientScript(hookedAi, 'src/lib/components/AIConnection.svelte');

	let aiApi!: {
		readonly budgetDraft: string;
		readonly budgetError: string;
		readonly budgetInvalid: boolean;
		handleBudgetInput: (event: Event) => void;
	};
	const AiConnectionClient = loadSvelteClientComponent(aiClientJs, {
		label: 'src/lib/components/AIConnection.svelte',
		allowlist: {
			svelte,
			'@lucide/svelte': iconProxy,
			'#lib/ai-connections.ts': aiConnectionsMod,
			'#lib/identity-headers.ts': identityHeadersMod,
			'#lib/focus.ts': defaultFocusStub,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/motion.ts': defaultMotionStub,
			'./FormField.svelte': noopComponentModule,
			'./HostAIDefault.svelte': noopComponentModule,
			'./SearchPicker.svelte': noopComponentModule
		},
		globals: {
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			console,
			__onAiInit: (captured: typeof aiApi) => {
				aiApi = captured;
			}
		}
	});

	const prefs = svelteClient
		? structuredClone(createInitialState().preferences)
		: createInitialState().preferences;
	prefs.provider = 'anthropic';
	prefs.model = 'claude-sonnet-4-5';
	prefs.reasoning = { enabled: true, budgetTokens: 2048 };

	const disposeAi = svelteClient.effect_root(() => {
		AiConnectionClient(
			{},
			{
				preferences: prefs,
				apiKey: 'sk-ant-valid',
				providers: [
					{
						id: 'anthropic',
						name: 'Anthropic',
						supported: true,
						auth: 'api-key',
						apiFormat: 'anthropic',
						models: [
							{
								id: 'claude-sonnet-4-5',
								name: 'Claude Sonnet 4.5',
								vision: true,
								reasoning: {
									toggle: true,
									efforts: [],
									budgetMin: 1024,
									budgetMax: 16384
								}
							}
						]
					}
				],
				accountModels: [],
				chatGPT: { configured: false, mode: 'unavailable', accounts: [] },
				signedIn: true,
				managedAuth: false,
				busy: false,
				loading: false,
				catalogError: '',
				authorizationUrl: '',
				device: null,
				oncancel: () => {},
				oncopycode: () => {},
				onselect: () => {},
				onaccount: () => {},
				onconnect: () => {},
				ondisconnect: () => {},
				onrefresh: () => {},
				onsignin: () => {}
			}
		);
	});

	try {
		await svelte.tick();
		assert.equal(aiApi.budgetDraft, '2048');
		assert.equal(aiApi.budgetInvalid, false);

		// Typing out-of-range '50000' keeps synced preferences.reasoning.budgetTokens at 2048
		aiApi.handleBudgetInput({
			currentTarget: { value: '50000', validity: { badInput: false } }
		} as unknown as Event);
		await svelte.tick();
		assert.equal(aiApi.budgetDraft, '50000');
		assert.equal(aiApi.budgetInvalid, true);
		assert.match(aiApi.budgetError, /1,024 to 16,384/);
		assert.equal(prefs.reasoning?.budgetTokens, 2048);

		// Browser badInput (non-numeric text in type="number") also stays out of preferences
		aiApi.handleBudgetInput({
			currentTarget: { value: '', validity: { badInput: true } }
		} as unknown as Event);
		await svelte.tick();
		assert.equal(aiApi.budgetInvalid, true);
		assert.match(aiApi.budgetError, /whole number/);
		assert.equal(prefs.reasoning?.budgetTokens, 2048);

		// Typing valid '4096' commits to preferences.reasoning.budgetTokens and clears error
		aiApi.handleBudgetInput({
			currentTarget: { value: '4096', validity: { badInput: false } }
		} as unknown as Event);
		await svelte.tick();
		assert.equal(aiApi.budgetInvalid, false);
		assert.equal(aiApi.budgetError, '');
		assert.equal(prefs.reasoning?.budgetTokens, 4096);
	} finally {
		disposeAi();
	}

	// 2. Reactive RecipeImport drop validation & clear-on-input
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const hookedImport = injectScriptHook(
		rawImport,
		`(globalThis as any).__onImportReactiveInit?.({
			get error() { return error; },
			set error(v: string) { error = v; },
			get urlError() { return urlError; },
			get showLinkFallbackHelp() { return showLinkFallbackHelp; },
			setCaptureFormEl(el: HTMLFormElement) { captureFormEl = el; },
			onUrlInput() { dropUrlError = ''; error = ''; },
			drop
		});`
	);
	const importClientJs = compileSvelteClientScript(
		hookedImport,
		'src/lib/components/RecipeImport.svelte'
	);

	let importApi!: {
		error: string;
		readonly urlError: string;
		readonly showLinkFallbackHelp: boolean;
		setCaptureFormEl: (el: HTMLFormElement) => void;
		onUrlInput: () => void;
		drop: (event: DragEvent) => void;
	};
	const ImportClient = loadSvelteClientComponent(importClientJs, {
		label: 'src/lib/components/RecipeImport.svelte',
		allowlist: {
			svelte: { ...svelte, onDestroy: () => {} },
			'@lucide/svelte': iconProxy,
			'#lib/cover-upload.ts': coverUploadMod,
			'#lib/identity-headers.ts': identityHeadersMod,
			'#lib/focus.ts': defaultFocusStub,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/import-session.ts': importSessionMod,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-scraper.ts': scraperMod,
			'#lib/motion.ts': defaultMotionStub,
			'./FormField.svelte': noopComponentModule,
			'./StatusRegion.svelte': noopComponentModule
		},
		globals: {
			AbortController,
			URL,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			Promise,
			console,
			__onImportReactiveInit: (captured: typeof importApi) => {
				importApi = captured;
			}
		}
	});

	const session = importSessionMod.emptyImportSession();
	const disposeImport = svelteClient.effect_root(() => {
		ImportClient(
			{},
			{
				session,
				capture: async () => null,
				save: () => {},
				dictate: () => {}
			}
		);
	});

	try {
		let focusedUrlInput = 0;
		importApi.setCaptureFormEl({
			querySelector: (sel: string) =>
				sel.includes('aria-invalid="true"')
					? {
							closest: () => null,
							scrollIntoView: () => {},
							focus: () => {
								focusedUrlInput += 1;
							}
						}
					: null
		} as unknown as HTMLFormElement);

		for (const rejectedUrl of [
			'http://example.com/pasta',
			'https://user:pass@example.com/pasta',
			'https://example.com:8443/pasta',
			'https://localhost/pasta',
			'https://kitchen.local/pasta',
			'https://192.168.1.20/pasta'
		]) {
			importApi.drop({
				preventDefault: () => {},
				dataTransfer: {
					files: [],
					getData: (type: string) => (type === 'text/uri-list' ? rejectedUrl : '')
				}
			} as unknown as DragEvent);
			await svelte.tick();
			await Promise.resolve();
			assert.equal(session.url, '', `expected rejected drop ${rejectedUrl} not to populate url`);
			assert.equal(session.text, '', `expected rejected drop ${rejectedUrl} not to populate text`);
			assert.notEqual(importApi.urlError, '', `expected inline urlError for ${rejectedUrl}`);
			assert.equal(importApi.showLinkFallbackHelp, false);
		}
		assert.equal(focusedUrlInput, 6);

		// Dropping a valid public HTTPS link populates session.url and clears urlError
		importApi.drop({
			preventDefault: () => {},
			dataTransfer: {
				files: [],
				getData: (type: string) =>
					type === 'text/uri-list' ? 'https://example.com/lemon-pasta' : ''
			}
		} as unknown as DragEvent);
		await svelte.tick();
		assert.equal(session.url, 'https://example.com/lemon-pasta');
		assert.equal(importApi.urlError, '');

		// Server error shows fallback help for valid public HTTPS link, and clears on input
		importApi.error = 'Could not read that link.';
		await svelte.tick();
		assert.equal(importApi.showLinkFallbackHelp, true);
		importApi.onUrlInput();
		assert.equal(importApi.error, '');
		assert.equal(importApi.showLinkFallbackHelp, false);
	} finally {
		disposeImport();
	}
});

test('RecipeEditor, RecipeImport, and RecipeDetail validate Source and Source URL, open collapsed details on focusFirstInvalid, and guard href/XSS rendering', async () => {
	const sampleRecipe = structuredClone(createInitialState().recipes[0]);

	// 1. validateRecipeDraftFields catches >200-char Source and invalid/credentialed/non-HTTPS Source URLs and sets hasDetailErrors
	for (const badSource of [
		'http://example.com/recipe',
		'https://user:pass@example.com/recipe',
		'javascript:alert(1)',
		`https://example.com/${'x'.repeat(4_000)}`
	]) {
		const check = formValidationMod.validateRecipeDraftFields({
			...sampleRecipe,
			sourceName: 'S'.repeat(201),
			source: badSource
		});
		assert.equal(check.hasErrors, true);
		assert.equal(check.hasDetailErrors, true);
		assert.match(check.sourceName, /200 characters/);
		assert.ok(check.source.length > 0);
	}

	// 2. RecipeEditor exposes Source and Source URL, focuses invalid Source URL, and normalizes cleared fields to undefined
	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const hookedEditor = injectScriptHook(
		rawEditor,
		`(globalThis as any).__onEditorSourceInit?.({
			markInvalidSource() {
				draft.sourceName = 'G'.repeat(201);
				draft.source = 'http://insecure.example/recipe';
				submitted = true;
			}
		});`
	);
	const editorCompiled = compileServerModule(
		'src/lib/components/RecipeEditor.svelte',
		hookedEditor,
		{ './FormField.svelte': formFieldMod, ...dialogPrimitivesMap }
	);
	editorCompiled.sandbox.__onEditorSourceInit = (api: { markInvalidSource: () => void }) =>
		api.markInvalidSource();
	const editorHtml = render(editorCompiled.exports.default, {
		props: {
			recipe: sampleRecipe,
			mode: 'edit',
			canUploadCover: false,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	const editorTags = assertValidRenderedAccessibility(editorHtml, 'RecipeEditor invalid source');
	assert.equal(getTagById(editorTags, 'editor-source-name')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(editorTags, 'editor-source-name')?.attrs['aria-describedby'],
		'editor-source-name-error'
	);
	assert.equal(getTagById(editorTags, 'editor-source')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(editorTags, 'editor-source')?.attrs['aria-describedby'],
		'editor-source-help editor-source-error'
	);

	// 3. RecipeImport exposes Source & Source URL in collapsed details, opens details + focuses via focusFirstInvalid, and shows updated keep-link help
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const hookedImport = injectScriptHook(
		rawImport,
		`(globalThis as any).__onImportSourceInit?.({
			setCaptureError() { error = 'Recipe page returned status 403.'; },
			markDraftInvalid() { draftSubmitted = true; moreDetailsOpen = true; }
		});`
	);
	const importCompiled = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		hookedImport,
		{ './FormField.svelte': formFieldMod }
	);

	importCompiled.sandbox.__onImportSourceInit = (api: { setCaptureError: () => void }) =>
		api.setCaptureError();
	const captureErrorHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				url: 'https://blocked.example/recipe'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(captureErrorHtml, 'RecipeImport blocked link help');
	const importLinkHelp = buildIdMap(parseHtml(captureErrorHtml)).get('import-link-help');
	assert.ok(importLinkHelp);
	assert.match(
		collectText(importLinkHelp).replace(/\s+/g, ' ').trim(),
		/keep its HTTPS link in Recipe link.*paste the recipe text or attach a screenshot/i
	);

	const invalidDraft = {
		...structuredClone(sampleRecipe),
		sourceName: 'Grandma',
		source: 'https://chef:secret@recipes.example/secret-sauce'
	};
	importCompiled.sandbox.__onImportSourceInit = (api: { markDraftInvalid: () => void }) =>
		api.markDraftInvalid();
	const importDraftHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				draft: invalidDraft,
				reviewingDraft: true
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importDraftTags = assertValidRenderedAccessibility(
		importDraftHtml,
		'RecipeImport draft source fields'
	);
	assert.equal(getTagById(importDraftTags, 'import-source')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(importDraftTags, 'import-source')?.attrs['aria-describedby'],
		'import-source-help import-source-error'
	);
	assert.equal(
		importDraftHtml.includes('href="https://chef:secret@recipes.example/secret-sauce"'),
		false,
		'credentialed draft.source must never render in an <a href>'
	);

	// Exercise live client saveDraft -> moreDetailsOpen + focusFirstInvalid opening collapsed <details>
	const clientImportJs = compileSvelteClientScript(
		injectScriptHook(
			rawImport,
			`(globalThis as any).__onClientImportInit?.({
				submitInvalidSourceDraft(el: ParentNode, event: SubmitEvent) {
					draftFormEl = el as any;
					return saveDraft(event);
				},
				getMoreDetailsOpen() { return moreDetailsOpen; }
			});`,
			'src/lib/components/RecipeImport.svelte'
		),
		'src/lib/components/RecipeImport.svelte'
	);
	let clientImportApi!: {
		submitInvalidSourceDraft: (el: ParentNode, event: SubmitEvent) => Promise<void>;
		getMoreDetailsOpen: () => boolean;
	};
	const ClientRecipeImport = loadSvelteClientComponent(clientImportJs, {
		label: 'src/lib/components/RecipeImport.svelte',
		allowlist: {
			svelte: { ...svelte, onMount: () => {}, onDestroy: () => {} },
			'@lucide/svelte': iconProxy,
			'#lib/cover-upload.ts': coverUploadMod,
			'#lib/identity-headers.ts': identityHeadersMod,
			'#lib/focus.ts': defaultFocusStub,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/import-session.ts': importSessionMod,
			'#lib/motion.ts': defaultMotionStub,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-scraper.ts': scraperMod,
			'./FormField.svelte': noopComponentModule
		},
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			AbortController,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: makeMemoryStorage(),
			window: { location: { assign: () => {}, reload: () => {} } },
			navigator: { onLine: true },
			__onClientImportInit: (captured: typeof clientImportApi) => {
				clientImportApi = captured;
			}
		}
	});
	const disposeImport = svelteClient.effect_root(() => {
		ClientRecipeImport(
			{},
			{
				session: {
					...importCompiled.exports.emptyImportSession(),
					draft: structuredClone(invalidDraft),
					reviewingDraft: true
				},
				capture: async () => null,
				save: () => {},
				dictate: () => {}
			}
		);
	});
	try {
		const collapsedDetails = { open: false, parentElement: null };
		let focusedSourceUrl = false;
		const sourceUrlInput = {
			closest: (selector: string) => (selector === 'details' ? collapsedDetails : null),
			scrollIntoView: () => {},
			focus: () => {
				focusedSourceUrl = true;
			}
		};
		const fakeForm = {
			querySelector: (selector: string) =>
				selector.includes('aria-invalid="true"') ? sourceUrlInput : null
		} as unknown as ParentNode;
		await clientImportApi.submitInvalidSourceDraft(fakeForm, {
			preventDefault: () => {}
		} as SubmitEvent);
		assert.equal(clientImportApi.getMoreDetailsOpen(), true);
		assert.equal(collapsedDetails.open, true);
		assert.equal(focusedSourceUrl, true);
	} finally {
		disposeImport();
	}

	// 4. RecipeDetail escapes sourceName strictly as text and renders <a href> ONLY for validated https: URLs without credentials
	const detailMod = compileServerModule(
		'src/lib/components/RecipeDetail.svelte',
		readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8'),
		dialogPrimitivesMap
	).exports;
	const makeDetailProps = (overrides: Partial<typeof sampleRecipe>) => ({
		recipe: { ...structuredClone(sampleRecipe), ...overrides },
		close: () => {},
		save: () => {},
		shop: () => {},
		plan: () => {},
		rate: () => {},
		nutrition: () => {},
		edit: () => {},
		remove: () => {},
		toggleHidden: () => {},
		busy: false
	});

	for (const unsafeUrl of [
		'javascript:alert(1)',
		'data:text/html,<script>alert(1)</script>',
		'http://insecure.example/recipe',
		'https://user:pass@recipes.example/chili'
	]) {
		const unsafeHtml = render(detailMod.default, {
			props: makeDetailProps({
				sourceName: '<script>alert("xss")</script> Grandma’s Kitchen',
				source: unsafeUrl
			})
		}).body;
		assertValidRenderedAccessibility(unsafeHtml, `RecipeDetail unsafe ${unsafeUrl}`);
		assert.equal(unsafeHtml.includes('<script'), false);
		assert.match(
			unsafeHtml,
			/Source: &lt;script(?:>|&gt;)alert\((?:"|&quot;)xss(?:"|&quot;)\)&lt;\/script(?:>|&gt;) Grandma’s Kitchen/
		);
		assert.equal(/<a\b/i.test(unsafeHtml), false, `expected no <a> link for ${unsafeUrl}`);
	}

	const validDetailHtml = render(detailMod.default, {
		props: makeDetailProps({
			sourceName: 'The Food Lab, p. 412',
			source: 'https://www.seriouseats.com/the-best-chili-recipe'
		})
	}).body;
	assertValidRenderedAccessibility(validDetailHtml, 'RecipeDetail valid source + link');
	assert.match(validDetailHtml, /Source: The Food Lab, p\. 412/);
	assert.match(
		validDetailHtml,
		/<a[^>]+class="source-link[^"]*"[^>]+href="https:\/\/www\.seriouseats\.com\/the-best-chili-recipe"/
	);
});

test('Recipe preferences, Generate recipes, and Settings share unified preference options, normalize legacy diets, and surface active restrictions', () => {
	const defaultOnboardingHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'none';
		api.kitchen.preferences.allergies = '';
		api.openOnboarding();
	});
	const defaultOnboardingTags = assertValidRenderedAccessibility(
		defaultOnboardingHtml,
		'+page onboarding default'
	);
	const closedDetails = defaultOnboardingTags.find(
		(tag) => tag.tag === 'details' && tag.attrs.class?.includes('quiz-dietary')
	);
	assert.ok(closedDetails);
	assert.equal('open' in closedDetails.attrs, false);
	assert.match(defaultOnboardingHtml, /Check package labels before cooking\./);

	const activeDietOnboardingHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'Dairy-free';
		api.kitchen.preferences.allergies = '';
		api.kitchen.preferences.maxTime = 120;
		api.openOnboarding();
	});
	const activeDietTags = assertValidRenderedAccessibility(
		activeDietOnboardingHtml,
		'+page onboarding dairy-free'
	);
	const openDietDetails = activeDietTags.find(
		(tag) => tag.tag === 'details' && tag.attrs.class?.includes('quiz-dietary')
	);
	assert.ok(openDietDetails);
	assert.equal('open' in openDietDetails.attrs, true);

	const activeAllergyOnboardingHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'none';
		api.kitchen.preferences.allergies = 'salmon, sesame, soy, chicken';
		api.openOnboarding();
	});
	const activeAllergyTags = assertValidRenderedAccessibility(
		activeAllergyOnboardingHtml,
		'+page onboarding allergies'
	);
	const openAllergyDetails = activeAllergyTags.find(
		(tag) => tag.tag === 'details' && tag.attrs.class?.includes('quiz-dietary')
	);
	assert.ok(openAllergyDetails);
	assert.equal('open' in openAllergyDetails.attrs, true);

	const generateHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'Low-carb';
		api.kitchen.preferences.maxTime = 120;
		api.kitchen.preferences.allergies = 'peanuts, '.repeat(90);
		api.openGenerate();
	});
	const generateTags = assertValidRenderedAccessibility(generateHtml, '+page generate');
	assert.equal(getTagById(generateTags, 'generate-allergies')?.attrs.maxlength, '2000');
	assert.match(
		generateHtml,
		/Verify all ingredients, substitutions, and package labels before cooking\./
	);

	const quizTimeStart = activeDietOnboardingHtml.indexOf('quiz-options quiz-time');
	const quizTimeEnd = activeDietOnboardingHtml.indexOf('</fieldset>', quizTimeStart);
	const onboardingTimeValues = [
		...activeDietOnboardingHtml.slice(quizTimeStart, quizTimeEnd).matchAll(/>(\d+)\s*min<\/span>/g)
	].map((match) => Number(match[1]));
	const onboardingDietStart = activeDietOnboardingHtml.indexOf('id="onboarding-diet"');
	const onboardingDietEnd = activeDietOnboardingHtml.indexOf('</select>', onboardingDietStart);
	const onboardingDietValues = [
		...activeDietOnboardingHtml
			.slice(onboardingDietStart, onboardingDietEnd)
			.matchAll(/<option value="([^"]+)"/g)
	].map((match) => match[1]);
	assert.match(
		activeDietOnboardingHtml.slice(onboardingDietStart, onboardingDietEnd),
		/<option value="dairy-free"[^>]*selected/
	);

	const timeSelectStart = generateHtml.indexOf('id="generate-time"');
	const timeSelectEnd = generateHtml.indexOf('</select>', timeSelectStart);
	const generateTimeValues = [
		...generateHtml.slice(timeSelectStart, timeSelectEnd).matchAll(/>(\d+)\s*minutes<\/option>/g)
	].map((match) => Number(match[1]));

	const dietSelectStart = generateHtml.indexOf('id="generate-diet"');
	const dietSelectEnd = generateHtml.indexOf('</select>', dietSelectStart);
	const generateDietValues = [
		...generateHtml.slice(dietSelectStart, dietSelectEnd).matchAll(/<option value="([^"]+)"/g)
	].map((match) => match[1]);

	assert.deepEqual(onboardingTimeValues, [15, 30, 45, 60, 120]);
	assert.deepEqual(generateTimeValues, [15, 30, 45, 60, 120]);
	assert.deepEqual(onboardingDietValues, [
		'none',
		'vegetarian',
		'vegan',
		'pescatarian',
		'gluten-free',
		'dairy-free',
		'low-carb'
	]);
	assert.deepEqual(generateDietValues, onboardingDietValues);
	assert.match(
		generateHtml.slice(dietSelectStart, dietSelectEnd),
		/<option value="low-carb"[^>]*selected/
	);
	assert.match(
		generateHtml.slice(timeSelectStart, timeSelectEnd),
		/<option value="120"[^>]*selected/
	);

	const settingsHtml = renderPageModal((api) => {
		api.kitchen.preferences.maxTime = 120;
		api.kitchen.preferences.complexity = 'Adventurous';
		api.kitchen.preferences.diet = 'dairy-free';
		api.kitchen.preferences.allergies = 'salmon, sesame, soy, chicken';
		api.modal = 'settings';
	});
	assertValidRenderedAccessibility(settingsHtml, '+page settings with restrictions');
	assert.match(settingsHtml, /120 minutes · Adventurous/);
	assert.match(
		settingsHtml,
		/Dietary style:\s+Dairy-free[\s\S]*?·[\s\S]*?Allergies:\s+salmon, sesame, soy, chicken/
	);
});

function compileClientScriptModule(
	filename: string,
	svelteSource: string,
	hookCode: string,
	extraModules: Record<string, unknown> = {},
	extraGlobals: Record<string, unknown> = {}
) {
	const hooked = injectScriptHook(svelteSource, hookCode, filename);
	const clientScriptJs = compileSvelteClientScript(hooked, filename);

	const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
	const activeIntervals = new Set<ReturnType<typeof setInterval>>();

	const clientSvelteMod = {
		...svelte,
		tick: svelteClient.tick,
		untrack: svelteClient.untrack,
		onMount: () => {},
		onDestroy: (fn: () => unknown) => {
			svelteClient.user_effect(() => () => {
				svelteClient.untrack(fn);
			});
		}
	};

	let sandbox!: Record<string, unknown>;
	const exports = evaluateCommonJsModule<Record<string, any>>(clientScriptJs, {
		mode: 'client-script',
		label: filename,
		allowlist: createPageModulePreset({
			svelte: clientSvelteMod,
			'./FormField.svelte': noopComponentModule,
			'./StatusRegion.svelte': noopComponentModule,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			},
			...extraModules
		}),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			Blob,
			crypto,
			console,
			setTimeout: ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
				const id = setTimeout(
					(...a: unknown[]) => {
						activeTimeouts.delete(id);
						fn(...a);
					},
					ms,
					...args
				);
				activeTimeouts.add(id);
				return id;
			}) as typeof setTimeout,
			clearTimeout: ((id?: ReturnType<typeof setTimeout>) => {
				if (id !== undefined) activeTimeouts.delete(id);
				clearTimeout(id);
			}) as typeof clearTimeout,
			setInterval: ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
				const id = setInterval(fn, ms, ...args);
				activeIntervals.add(id);
				return id;
			}) as typeof setInterval,
			clearInterval: ((id?: ReturnType<typeof setInterval>) => {
				if (id !== undefined) activeIntervals.delete(id);
				clearInterval(id);
			}) as typeof clearInterval,
			localStorage: makeMemoryStorage(),
			window: {
				location: {
					href: 'http://127.0.0.1:4173/',
					origin: 'http://127.0.0.1:4173',
					pathname: '/',
					search: '',
					assign: () => {},
					reload: () => {}
				},
				scrollTo: () => {}
			},
			navigator: { onLine: true },
			fetch: async () =>
				new Response(JSON.stringify({}), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				}),
			...extraGlobals
		},
		onSandbox: (sb) => {
			sandbox = sb;
		}
	});
	const clearTimers = () => {
		for (const id of activeTimeouts) clearTimeout(id);
		activeTimeouts.clear();
		for (const id of activeIntervals) clearInterval(id);
		activeIntervals.clear();
	};
	return { exports, sandbox, clearTimers };
}

test('RecipeEditor and +page Escape handling guard unsaved drafts, parse multi-line pastes and fractions, and edit/clear source links', async () => {
	let pageApi!: PageFormApi;
	const pageCompiled = compileClientScriptModule(
		'src/routes/+page.svelte',
		rawPageSource,
		pageHookCode
	);
	pageCompiled.sandbox.__onPageFormInit = (captured: PageFormApi) => {
		pageApi = captured;
	};

	const rawEditorSource = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	type EditorApi = {
		readonly draft: Recipe;
		tagsText: string;
		readonly quantityInputs: string[];
		pasteIngredientsText: string;
		readonly pasteIngredientsOpen: boolean;
		readonly pasteIngredientsError: string;
		readonly confirmingDiscard: boolean;
		readonly validation: formValidationMod.RecipeDraftValidation;
		keepEditingButton: HTMLButtonElement | undefined;
		cancelButton: HTMLButtonElement | undefined;
		handleEscape: (event?: KeyboardEvent) => void;
		keepEditing: () => Promise<void>;
		updateIngredientQuantity: (index: number, raw: string) => void;
		normalizeIngredientQuantity: (index: number) => void;
		addPastedIngredients: () => Promise<void>;
		handleIngredientNamePaste: (event: ClipboardEvent, index: number) => Promise<void>;
		saveDraft: (event: SubmitEvent) => Promise<void>;
	};
	const editorCompiled = compileClientScriptModule(
		'src/lib/components/RecipeEditor.svelte',
		rawEditorSource,
		`(globalThis as any).__onEditorMount?.({
			get draft() { return draft; },
			get tagsText() { return tagsText; },
			set tagsText(v: string) { tagsText = v; },
			get quantityInputs() { return quantityInputs; },
			get pasteIngredientsText() { return pasteIngredientsText; },
			set pasteIngredientsText(v: string) { pasteIngredientsText = v; },
			get pasteIngredientsOpen() { return pasteIngredientsOpen; },
			get pasteIngredientsError() { return pasteIngredientsError; },
			get confirmingDiscard() { return confirmingDiscard; },
			get validation() { return validation; },
			set keepEditingButton(el: HTMLButtonElement | undefined) { keepEditingButton = el; },
			set cancelButton(el: HTMLButtonElement | undefined) { cancelButton = el; },
			handleEscape,
			keepEditing,
			updateIngredientQuantity,
			normalizeIngredientQuantity,
			addPastedIngredients,
			handleIngredientNamePaste,
			saveDraft
		});`
	);

	const makeEscapeEvent = (repeat = false) => {
		let prevented = false;
		return {
			key: 'Escape',
			repeat,
			get defaultPrevented() {
				return prevented;
			},
			preventDefault() {
				prevented = true;
			}
		} as unknown as KeyboardEvent;
	};

	const disposePage = svelteClient.effect_root(() => {
		pageCompiled.exports.default(
			{},
			{ data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		);
	});

	try {
		// 1. Clean New recipe closes immediately on first Escape.
		pageApi.openNewRecipe();
		assert.ok(pageApi.editingRecipe);
		let editorApi!: EditorApi;
		editorCompiled.sandbox.__onEditorMount = (captured: EditorApi) => {
			editorApi = captured;
		};
		const disposeCleanEditor = svelteClient.effect_root(() => {
			editorCompiled.exports.default(
				{},
				{
					recipe: pageApi.editingRecipe!,
					mode: pageApi.editingRecipeMode,
					canUploadCover: false,
					cancel: () => {
						pageApi.editingRecipe = null;
					},
					save: (updated: Recipe) => pageApi.saveEditedRecipe(updated)
				}
			);
		});
		try {
			const cleanEsc = makeEscapeEvent();
			editorApi.handleEscape(cleanEsc);
			pageApi.handleWindowKeydown(cleanEsc);
			assert.equal(cleanEsc.defaultPrevented, true);
			assert.equal(pageApi.editingRecipe, null);
		} finally {
			disposeCleanEditor();
		}

		// 2. Dirty New recipe intercepts Escape, keeps editingRecipe open, focuses Keep editing,
		//    parses multi-line pastes & fractional quantities, and saves/clears HTTPS source links.
		pageApi.openNewRecipe();
		assert.ok(pageApi.editingRecipe);
		let keepEditingFocusCount = 0;
		let cancelFocusCount = 0;
		const disposeDirtyEditor = svelteClient.effect_root(() => {
			editorCompiled.exports.default(
				{},
				{
					recipe: pageApi.editingRecipe!,
					mode: pageApi.editingRecipeMode,
					canUploadCover: false,
					cancel: () => {
						pageApi.editingRecipe = null;
					},
					save: (updated: Recipe) => pageApi.saveEditedRecipe(updated)
				}
			);
		});
		try {
			editorApi.keepEditingButton = {
				scrollIntoView: () => {},
				focus: () => {
					keepEditingFocusCount += 1;
				}
			} as unknown as HTMLButtonElement;
			editorApi.cancelButton = {
				focus: () => {
					cancelFocusCount += 1;
				}
			} as unknown as HTMLButtonElement;

			editorApi.draft.title = 'Garlic Olive Oil Pasta';
			editorApi.draft.steps[0] = 'Warm olive oil and garlic gently, then toss with pasta.';

			// Multi-line paste into Ingredient 1 replaces the blank default row with structured items.
			let pastePrevented = false;
			await editorApi.handleIngredientNamePaste(
				{
					clipboardData: {
						getData: (type: string) =>
							type === 'text/plain' ? '1/2 cup olive oil\n2 cloves garlic' : ''
					},
					preventDefault: () => {
						pastePrevented = true;
					}
				} as unknown as ClipboardEvent,
				0
			);
			assert.equal(pastePrevented, true);
			assert.deepEqual(editorApi.draft.ingredients, [
				{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
				{ name: 'garlic', quantity: 2, unit: 'clove' }
			]);
			assert.deepEqual(editorApi.quantityInputs, ['0.5', '2']);

			// Typing fractions directly updates numeric quantities without browser validation errors.
			editorApi.updateIngredientQuantity(0, '3/4');
			assert.equal(editorApi.draft.ingredients[0].quantity, 0.75);
			editorApi.updateIngredientQuantity(1, '1 1/2');
			assert.equal(editorApi.draft.ingredients[1].quantity, 1.5);
			editorApi.normalizeIngredientQuantity(1);
			assert.equal(editorApi.quantityInputs[1], '1.5');

			// Escape with unsaved edits prevents window dismissal and opens Discard unsaved changes?.
			const firstEsc = makeEscapeEvent();
			editorApi.handleEscape(firstEsc);
			pageApi.handleWindowKeydown(firstEsc);
			await svelteClient.tick();
			await Promise.resolve();
			assert.equal(firstEsc.defaultPrevented, true);
			assert.notEqual(pageApi.editingRecipe, null);
			assert.equal(editorApi.confirmingDiscard, true);
			assert.equal(keepEditingFocusCount, 1);

			// Key repeat Escape does not auto-confirm discard.
			const repeatEsc = makeEscapeEvent(true);
			editorApi.handleEscape(repeatEsc);
			pageApi.handleWindowKeydown(repeatEsc);
			assert.notEqual(pageApi.editingRecipe, null);
			assert.equal(editorApi.confirmingDiscard, true);

			// Keep editing restores focus to Cancel; Escape -> second Escape confirms discard if desired.
			await editorApi.keepEditing();
			assert.equal(editorApi.confirmingDiscard, false);
			assert.equal(cancelFocusCount, 1);

			// Rejects insecure source URL, then saves valid HTTPS source URL cleanly.
			editorApi.draft.source = 'http://insecure.example/pasta';
			await editorApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
			assert.match(editorApi.validation.source, /HTTPS source link/);
			assert.notEqual(pageApi.editingRecipe, null);

			editorApi.draft.source = 'https://example.com/garlic-pasta';
			await editorApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
			assert.equal(pageApi.editingRecipe, null);
			const created = pageApi.kitchen.recipes[0];
			assert.equal(created.title, 'Garlic Olive Oil Pasta');
			assert.equal(created.source, 'https://example.com/garlic-pasta');
			assert.deepEqual(JSON.parse(JSON.stringify(created.ingredients)), [
				{ name: 'olive oil', quantity: 0.75, unit: 'cup' },
				{ name: 'garlic', quantity: 1.5, unit: 'clove' }
			]);
		} finally {
			disposeDirtyEditor();
		}

		// 3. Second non-repeat Escape while confirmingDiscard is open discards draft,
		//    and editing an existing recipe can clear source cleanly to undefined.
		const savedRecipe = pageApi.kitchen.recipes[0];
		pageApi.openRecipeEditor(savedRecipe);
		assert.ok(pageApi.editingRecipe);
		const disposeEditExisting = svelteClient.effect_root(() => {
			editorCompiled.exports.default(
				{},
				{
					recipe: pageApi.editingRecipe!,
					mode: pageApi.editingRecipeMode,
					canUploadCover: false,
					cancel: () => {
						pageApi.editingRecipe = null;
					},
					save: (updated: Recipe) => pageApi.saveEditedRecipe(updated)
				}
			);
		});
		try {
			editorApi.draft.source = '   ';
			const escPrompt = makeEscapeEvent();
			editorApi.handleEscape(escPrompt);
			pageApi.handleWindowKeydown(escPrompt);
			await svelteClient.tick();
			await Promise.resolve();
			assert.equal(editorApi.confirmingDiscard, true);
			assert.notEqual(pageApi.editingRecipe, null);

			// Keep editing and save cleared source -> source key omitted on saved recipe.
			await editorApi.keepEditing();
			await editorApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
			assert.equal(pageApi.editingRecipe, null);
			const reloaded = pageApi.kitchen.recipes.find((item) => item.id === savedRecipe.id);
			assert.ok(reloaded);
			assert.equal(reloaded.source, undefined);
			assert.equal('source' in reloaded, false);
		} finally {
			disposeEditExisting();
		}

		// Verify window-level Escape (focus outside dialog) delegates through recipeEditor.handleEscape,
		// and second Escape confirms discard when confirmingDiscard is active.
		pageApi.openNewRecipe();
		const disposeConfirmEsc = svelteClient.effect_root(() => {
			pageApi.recipeEditor = editorCompiled.exports.default(
				{},
				{
					recipe: pageApi.editingRecipe!,
					mode: pageApi.editingRecipeMode,
					canUploadCover: false,
					cancel: () => {
						pageApi.editingRecipe = null;
					},
					save: (updated: Recipe) => pageApi.saveEditedRecipe(updated)
				}
			);
		});
		try {
			editorApi.draft.title = 'Unsaved Sketch';
			const first = makeEscapeEvent();
			pageApi.handleWindowKeydown(first);
			await svelteClient.tick();
			await Promise.resolve();
			assert.equal(first.defaultPrevented, true);
			assert.equal(editorApi.confirmingDiscard, true);
			assert.notEqual(pageApi.editingRecipe, null);

			const second = makeEscapeEvent();
			pageApi.handleWindowKeydown(second);
			assert.equal(second.defaultPrevented, true);
			assert.equal(pageApi.editingRecipe, null);
		} finally {
			pageApi.recipeEditor = undefined;
			disposeConfirmEsc();
		}
	} finally {
		disposePage();
		editorCompiled.clearTimers();
		pageCompiled.clearTimers();
	}
});

test('RecipeImport review parses multi-line pastes and fractions and saves tags, cover image, and HTTPS source in one pass', async () => {
	const uploadedCoverPath = `/api/recipe-covers/${'b'.repeat(64)}`;
	let coverUploadCount = 0;

	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	type ImportApi = {
		readonly session: importSessionMod.ImportSession;
		readonly tagsText: string;
		readonly quantityInputs: string[];
		pasteIngredientsText: string;
		readonly moreDetailsOpen: boolean;
		readonly draftValidation: formValidationMod.RecipeDraftValidation;
		updateTagsText: (raw: string) => void;
		updateIngredientQuantity: (index: number, raw: string) => void;
		addPastedIngredients: () => Promise<void>;
		uploadCover: (event: Event) => Promise<void>;
		saveDraft: (event: SubmitEvent) => Promise<void>;
	};

	const importClientCompiled = compileClientScriptModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		`(globalThis as any).__onImportMount?.({
			get session() { return session; },
			get tagsText() { return tagsText; },
			get quantityInputs() { return quantityInputs; },
			get pasteIngredientsText() { return pasteIngredientsText; },
			set pasteIngredientsText(v: string) { pasteIngredientsText = v; },
			get moreDetailsOpen() { return moreDetailsOpen; },
			get draftValidation() { return draftValidation; },
			updateTagsText,
			updateIngredientQuantity,
			addPastedIngredients,
			uploadCover,
			saveDraft
		});`,
		{
			'#lib/cover-upload.ts': {
				...coverUploadMod,
				prepareCover: async () => new Blob(['cover'], { type: 'image/jpeg' })
			}
		},
		{
			fetch: async (url: string, init?: RequestInit) => {
				if (url === '/api/recipe-covers' && init?.method === 'POST') {
					coverUploadCount += 1;
					return new Response(JSON.stringify({ image: uploadedCoverPath }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}
		}
	);

	const baseDraft = structuredClone(createInitialState().recipes[0]);
	baseDraft.image = '';
	baseDraft.tags = ['dinner'];
	delete baseDraft.source;
	baseDraft.ingredients = [{ name: '', quantity: 1, unit: 'piece' }];

	const session: importSessionMod.ImportSession = {
		...importSessionMod.emptyImportSession(),
		draft: baseDraft,
		baseline: recipeDraftMod.createDraftBaseline(baseDraft),
		reviewingDraft: true
	};

	const savedRecipes: Recipe[] = [];
	let importApi!: ImportApi;
	importClientCompiled.sandbox.__onImportMount = (captured: ImportApi) => {
		importApi = captured;
	};

	const dispose = svelteClient.effect_root(() => {
		importClientCompiled.exports.default(
			{},
			{
				session,
				canUploadCover: true,
				capture: async () => null,
				save: (recipe: Recipe) => {
					savedRecipes.push(recipe);
				},
				dictate: () => {}
			}
		);
	});

	try {
		// Paste multi-line ingredients via Paste ingredient lines disclosure.
		importApi.pasteIngredientsText = '1/2 cup olive oil\n2 cloves garlic';
		await importApi.addPastedIngredients();
		assert.deepEqual(session.draft?.ingredients, [
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		]);
		assert.deepEqual(importApi.quantityInputs, ['0.5', '2']);

		// Edit tags and upload a cover photo during draft review.
		importApi.updateTagsText('mediterranean, quick, mediterranean');
		assert.deepEqual(session.draft?.tags, ['mediterranean', 'quick']);

		await importApi.uploadCover({
			currentTarget: {
				files: [{ name: 'cover.jpg', type: 'image/jpeg', size: 1024 }],
				value: 'C:\\fakepath\\cover.jpg'
			}
		} as unknown as Event);
		assert.equal(coverUploadCount, 1);
		assert.equal(session.draft?.image, uploadedCoverPath);

		// Invalid non-HTTPS source opens More recipe details and blocks saving.
		session.draft!.source = 'http://example.com/not-https';
		await importApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedRecipes.length, 0);
		assert.equal(importApi.moreDetailsOpen, true);
		assert.match(importApi.draftValidation.source, /HTTPS source link/);

		// Fix source to valid HTTPS link and save in a single pass.
		session.draft!.source = 'https://example.com/olive-oil-garlic';
		await importApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedRecipes.length, 1);
		const savedRecipe = savedRecipes[0];
		assert.deepEqual(savedRecipe.tags, ['mediterranean', 'quick']);
		assert.equal(savedRecipe.image, uploadedCoverPath);
		assert.equal(savedRecipe.source, 'https://example.com/olive-oil-garlic');
		assert.deepEqual(savedRecipe.ingredients, [
			{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
			{ name: 'garlic', quantity: 2, unit: 'clove' }
		]);

		// #93 preservation: source Clear keeps reviewed draft & edited metadata intact on source view,
		// and returning to review + saving + Undo restores the full importSession for further editing.
		session.url = 'https://example.com/olive-oil-garlic';
		session.text = 'Original notes';
		importSessionMod.clearImportSourceInPlace(session);
		assert.equal(session.url, '');
		assert.equal(session.text, '');
		assert.equal(session.reviewingDraft, false);
		assert.ok(session.draft);
		assert.deepEqual(session.draft?.tags, ['mediterranean', 'quick']);
		assert.equal(session.draft?.image, uploadedCoverPath);
		assert.equal(session.draft?.source, 'https://example.com/olive-oil-garlic');
		session.reviewingDraft = true;

		let pageUndoApi!: PageFormApi;
		const pageForImport = compileClientScriptModule(
			'src/routes/+page.svelte',
			rawPageSource,
			pageHookCode
		);
		pageForImport.sandbox.__onPageFormInit = (captured: PageFormApi) => {
			pageUndoApi = captured;
		};
		const disposePageUndo = svelteClient.effect_root(() => {
			pageForImport.exports.default(
				{},
				{ data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
			);
		});
		try {
			pageUndoApi.modal = 'import';
			pageUndoApi.importSession = importSessionMod.cloneImportSession(session);
			pageUndoApi.saveImportedRecipe(savedRecipe);
			assert.equal(pageUndoApi.modal, '');
			assert.equal(pageUndoApi.importSession.draft, null);
			assert.ok(pageUndoApi.toastUndo);

			pageUndoApi.toastUndo();
			const restoredSession: importSessionMod.ImportSession = pageUndoApi.importSession;
			assert.equal(pageUndoApi.modal, 'import');
			assert.equal(restoredSession.reviewingDraft, true);
			assert.deepEqual(restoredSession.draft?.tags, ['mediterranean', 'quick']);
			assert.equal(restoredSession.draft?.image, uploadedCoverPath);
			assert.equal(restoredSession.draft?.source, 'https://example.com/olive-oil-garlic');
			assert.deepEqual(restoredSession.draft?.ingredients, [
				{ name: 'olive oil', quantity: 0.5, unit: 'cup' },
				{ name: 'garlic', quantity: 2, unit: 'clove' }
			]);
		} finally {
			disposePageUndo();
			pageForImport.clearTimers();
		}
	} finally {
		dispose();
		importClientCompiled.clearTimers();
	}
});

test('RecipeDetail SSR renders #96 conflict banner, uncertain-match handling, and ingredient annotations', () => {
	const rawDetail = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const detailCompiled = compileServerModule(
		'src/lib/components/RecipeDetail.svelte',
		rawDetail,
		dialogPrimitivesMap
	);
	const initial = createInitialState();
	const tofuRecipe = initial.recipes.find((item) => item.id === 'maple-chili-tofu')!;
	const dalRecipe = initial.recipes.find((item) => item.id === 'coconut-red-lentil-dal')!;
	const baseCallbacks = {
		close: () => {},
		save: () => {},
		shop: () => {},
		plan: () => {},
		rate: () => {},
		nutrition: () => {},
		edit: () => {},
		remove: () => {},
		toggleHidden: () => {},
		busy: false
	};

	const conflictHtml = render(detailCompiled.exports.default, {
		props: {
			...baseCallbacks,
			recipe: tofuRecipe,
			preferences: { diet: 'vegan', allergies: 'soy, sesame' }
		}
	}).body;
	assertValidRenderedAccessibility(conflictHtml, 'RecipeDetail with conflict');
	assert.match(conflictHtml, /class="[^"]*conflict-banner[^"]*"[^>]*role="region"/);
	assert.match(conflictHtml, /Allergen alert/);
	assert.match(conflictHtml, /Contains avoided soy, sesame/);
	assert.match(
		conflictHtml,
		/always verify every ingredient, substitution, and package label before cooking\./
	);
	const highlightedRows =
		conflictHtml.match(/<li[^>]*class="[^"]*conflict-ingredient[^"]*"/g) ?? [];
	assert.equal(highlightedRows.length, 3);
	assert.match(
		conflictHtml,
		/extra-firm tofu[\s\S]*?ingredient-conflict-tag[^>]*>avoided: soy<\/small>/
	);
	assert.match(
		conflictHtml,
		/low-sodium soy sauce[\s\S]*?ingredient-conflict-tag[^>]*>avoided: soy<\/small>/
	);
	assert.match(
		conflictHtml,
		/sesame oil[\s\S]*?ingredient-conflict-tag[^>]*>avoided: sesame<\/small>/
	);

	const compliantHtml = render(detailCompiled.exports.default, {
		props: {
			...baseCallbacks,
			recipe: dalRecipe,
			preferences: { diet: 'vegan', allergies: 'soy, sesame' }
		}
	}).body;
	assert.doesNotMatch(compliantHtml, /class="[^"]*conflict-banner/);
	assert.doesNotMatch(compliantHtml, /conflict-ingredient/);

	const caseinateRecipe = {
		...dalRecipe,
		id: 'caseinate-chai',
		title: 'Cardamom creamer chai',
		ingredients: [
			{ name: 'black tea', quantity: 1, unit: 'cup' },
			{ name: 'non-dairy creamer (sodium caseinate)', quantity: 2, unit: 'tbsp' }
		]
	};
	const caseinateDetailHtml = render(detailCompiled.exports.default, {
		props: {
			...baseCallbacks,
			recipe: caseinateRecipe,
			preferences: { diet: 'none', allergies: 'milk' }
		}
	}).body;
	assertValidRenderedAccessibility(
		caseinateDetailHtml,
		'RecipeDetail with caseinate milk advisory'
	);
	assert.match(caseinateDetailHtml, /Allergen alert/);
	assert.match(caseinateDetailHtml, /Contains avoided dairy/);
	assert.match(
		caseinateDetailHtml,
		/non-dairy creamer \(sodium caseinate\)[\s\S]*?ingredient-conflict-tag[^>]*>avoided: dairy<\/small>/
	);

	// Uncertain-match handling: unlabeled oats under gluten-free and unrecognized allergy text.
	const oatsRecipe = {
		...dalRecipe,
		id: 'warm-oats',
		title: 'Warm spiced oats',
		tags: ['vegan'],
		ingredients: [{ name: 'rolled oats', quantity: 1, unit: 'cup' }]
	};
	const oatsDetailHtml = render(detailCompiled.exports.default, {
		props: {
			...baseCallbacks,
			recipe: oatsRecipe,
			preferences: { diet: 'gluten-free', allergies: '' }
		}
	}).body;
	assertValidRenderedAccessibility(oatsDetailHtml, 'RecipeDetail with gluten label-check guidance');
	assert.match(oatsDetailHtml, /Check labels/);
	assert.match(oatsDetailHtml, /Check label for gluten \(oats\)/);
	assert.match(
		oatsDetailHtml,
		/rolled oats[\s\S]*?ingredient-conflict-tag[^>]*>check label: oats<\/small>/
	);
});

test('Discover filter tabs, hide-conflicts toggle, planner picker, Settings, onboarding dietary auto-expand, and cross-auth setup prompt stay consistent', async () => {
	// 1. SSR checks: Settings, taste, pickRecipe, Discover cards, and quiz-dietary auto-expansion.
	const collapsedOnboardingHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'none';
		api.kitchen.preferences.allergies = '';
		api.openOnboarding();
	});
	assert.doesNotMatch(collapsedOnboardingHtml, /<details[^>]*class="quiz-dietary"[^>]*\bopen\b/);

	const expandedOnboardingHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'Vegan';
		api.kitchen.preferences.allergies = 'soy, sesame';
		api.openOnboarding();
	});
	assert.match(expandedOnboardingHtml, /<details[^>]*class="quiz-dietary"[^>]*\bopen\b/);

	const settingsHtml = renderPageModal((api) => {
		api.kitchen.preferences.maxTime = 30;
		api.kitchen.preferences.complexity = 'Adventurous';
		api.kitchen.preferences.cuisines = ['Japanese', 'Italian'];
		api.kitchen.preferences.diet = 'pescatarian';
		api.kitchen.preferences.allergies = 'chicken';
		api.modal = 'settings';
	});
	assert.match(
		settingsHtml,
		/30 minutes · Adventurous · Japanese, Italian · Pescatarian · Avoids: chicken/
	);

	const tasteHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'vegan';
		api.kitchen.preferences.allergies = 'soy, sesame';
		api.modal = 'taste';
	});
	assert.match(tasteHtml, /Vegan · Avoids: soy, sesame/);

	const pickerHtml = renderPageModal((api) => {
		api.kitchen.preferences.diet = 'pescatarian';
		api.kitchen.preferences.cuisines = ['Japanese', 'Italian'];
		api.kitchen.preferences.allergies = 'chicken';
		api.openRecipePicker({ date: '2026-11-24', slot: 'Dinner' });
	});
	const pickerDialogStart = pickerHtml.indexOf('aria-label="Choose a recipe"');
	assert.ok(pickerDialogStart !== -1);
	const pickerDialogHtml = pickerHtml.slice(pickerDialogStart);
	assert.match(pickerDialogHtml, /class="[^"]*picker-conflict-warning[^"]*"/);
	assert.match(pickerDialogHtml, /Diet &amp; allergen alert/);
	assert.match(
		pickerDialogHtml,
		/Conflicts with Pescatarian \(poultry\) · Contains avoided chicken/
	);
	assert.doesNotMatch(pickerDialogHtml, /type="search"/);
	const salmonPos = pickerDialogHtml.indexOf('Sesame salmon rice bowls');
	const chickenPos = pickerDialogHtml.indexOf('Lemon-herb chicken');
	assert.ok(salmonPos !== -1 && chickenPos > salmonPos);

	// Unconfigured local, OIDC, and proxy users all render the same Discover setup prompt.
	for (const mode of ['local', 'oidc', 'proxy'] as const) {
		pageSsrCompiled.sandbox.__onPageFormInit = (api: PageFormApi) => {
			api.user = {
				id: `u-${mode}`,
				name: 'Alex Chef',
				email: 'alex@example.com',
				householdId: 'hh-1',
				emailVerified: true
			};
			api.kitchen = dataMod.createNewUserState();
			api.kitchenLoaded = true;
			api.syncing = false;
			api.page = 'discover';
		};
		const discoverHtml = render(pageSsrCompiled.exports.default, {
			props: { data: { authMode: mode, loginUrl: '/auth/login', logoutUrl: '/auth/logout' } }
		}).body;
		assert.match(discoverHtml, /class="[^"]*preference-setup-prompt[^"]*"[^>]*role="region"/);
		assert.match(discoverHtml, /Set preferences/);
		assert.match(discoverHtml, /Dismiss recipe preferences prompt/);
	}

	// 2. Reactive VM checks: all Discover filter tabs keep compliant recipes ahead of conflicts,
	// session hide-conflicts toggle hides/resets cleanly, and local registration lands in kitchen.
	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

	const registeredState = dataMod.createNewUserState();
	let api!: PageFormApi;
	const PageDietaryClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'page-dietary.cjs',
		allowlist: createPageModulePreset({
			svelte,
			'#lib/motion.ts': {
				...defaultMotionStub,
				prefersReducedMotion: () => true
			}
		}),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: makeMemoryStorage(),
			window: { location: { assign: () => {}, reload: () => {} } },
			navigator: { onLine: true },
			fetch: async (url: string, init?: RequestInit) => {
				if (url.startsWith('/api/auth') && init?.method === 'POST') {
					return new Response(
						JSON.stringify({
							user: {
								id: 'u-new-local',
								name: 'Jamie Cook',
								email: 'jamie@example.com',
								householdId: 'hh-local',
								emailVerified: false
							}
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				if (url === '/api/state') {
					return new Response(JSON.stringify({ state: registeredState }), {
						status: 200,
						headers: { 'Content-Type': 'application/json', etag: '"v1"' }
					});
				}
				if (url === '/api/connections/chatgpt') {
					return new Response(JSON.stringify({ host: null, accounts: [] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({}), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			},
			__onPageFormInit: (captured: PageFormApi) => {
				api = captured;
			}
		}
	});

	const dispose = svelteClient.effect_root(() => {
		PageDietaryClient({}, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});

	try {
		// Local registration lands directly in the kitchen (modal === '') with setup prompt visible.
		api.modal = 'auth';
		api.authMode = 'register';
		api.name = 'Jamie Cook';
		api.email = 'jamie@example.com';
		api.password = 'correct horse battery';
		await api.authenticate({ preventDefault() {} } as SubmitEvent);
		assert.equal(api.modal, '');
		assert.equal(api.showPreferenceSetupPrompt, true);

		api.dismissPreferencePrompt();
		assert.equal(api.kitchen.preferences.onboardingStatus, 'skipped');
		assert.equal(api.showPreferenceSetupPrompt, false);

		// Switching across all Discover tabs preserves compliant recipes above conflicting ones.
		api.kitchen.preferences.diet = 'pescatarian';
		api.kitchen.preferences.cuisines = ['Japanese', 'Italian'];
		api.kitchen.preferences.allergies = 'chicken';
		// Give conflicting chicken recipes 5-star ratings to verify conflict demotion still wins across tabs.
		for (const item of api.kitchen.recipes) {
			if (item.id === 'lemon-herb-chicken' || item.id === 'chicken-shawarma-wraps') {
				item.rating = 5;
			}
		}

		for (const tab of [
			'For you',
			'Quick & easy',
			'Plant-powered',
			'Comfort food',
			'High protein'
		]) {
			api.filter = tab;
			const list = api.recipes;
			let seenConflict = false;
			for (const entry of list) {
				const isConflict = discoveryMod.evaluateRecipeConflicts(
					entry,
					api.kitchen.preferences
				).hasConflict;
				if (isConflict) seenConflict = true;
				else
					assert.equal(
						seenConflict,
						false,
						`Tab "${tab}" ranked compliant ${entry.id} below a conflicting recipe`
					);
			}
		}

		// Session hideConflictingRecipes toggle removes chicken conflicts on both Discover and Saved
		// without mutating existing recipe records or removing saved bookmarks.

		api.kitchen.recipes.find((r) => r.id === 'lemon-herb-chicken')!.saved = true;
		const recipesBeforeFilter = JSON.stringify(api.kitchen.recipes);
		api.filter = 'High protein';
		assert.equal(
			api.recipes.some((r) => r.id === 'lemon-herb-chicken'),
			true
		);
		api.hideConflictingRecipes = true;
		assert.equal(
			api.recipes.some((r) => r.id === 'lemon-herb-chicken' || r.id === 'chicken-shawarma-wraps'),
			false
		);
		assert.equal(
			api.recipes.some((r) => r.id === 'sesame-salmon-bowls'),
			true
		);
		api.page = 'saved';
		assert.equal(
			api.recipes.some((r) => r.id === 'lemon-herb-chicken'),
			false
		);

		assert.equal(api.kitchen.recipes.find((r) => r.id === 'lemon-herb-chicken')?.saved, true);

		api.hideConflictingRecipes = false;
		assert.equal(
			api.recipes.some((r) => r.id === 'lemon-herb-chicken'),
			true
		);
		api.hideConflictingRecipes = true;
		api.page = 'discover';
		assert.equal(JSON.stringify(api.kitchen.recipes), recipesBeforeFilter);

		api.resetRecipeFilters();
		assert.equal(api.filter, 'For you');
		assert.equal(api.hideConflictingRecipes, false);

		// Auto-expand dietary section on reopen with active diet/allergies.
		api.openOnboarding();
		assert.equal(api.quizDietaryOpen, true);
		assert.equal(api.quizDiet, 'pescatarian');
		assert.equal(JSON.stringify(api.kitchen.recipes), recipesBeforeFilter);

		// Milk allergy flags non-dairy creamer (sodium caseinate) across Discover cards, picker, and ranking.
		const caseinateCardRecipe = {
			...api.kitchen.recipes.find((r) => r.id === 'coconut-red-lentil-dal')!,
			id: 'caseinate-creamer-bowl',
			title: 'Velvet nondairy creamer coffee',
			time: 20,
			tags: ['quick', 'dairy-free'],
			rating: 5,
			saved: false,
			ingredients: [
				{ name: 'brewed coffee', quantity: 1, unit: 'cup' },
				{ name: 'non-dairy creamer (sodium caseinate)', quantity: 2, unit: 'tbsp' }
			]
		};
		api.modal = '';
		api.kitchen.preferences.diet = 'none';
		api.kitchen.preferences.cuisines = [];
		api.kitchen.preferences.allergies = 'milk';
		api.kitchen.recipes = [caseinateCardRecipe, ...api.kitchen.recipes];

		for (const tab of ['For you', 'Quick & easy'] as const) {
			api.filter = tab;
			const ids = api.recipes.map((r) => r.id);
			const caseinateIdx = ids.indexOf('caseinate-creamer-bowl');
			const compliantIdx = ids.indexOf('sesame-salmon-bowls');
			assert.ok(
				compliantIdx !== -1 && caseinateIdx > compliantIdx,
				`Tab "${tab}" should rank compliant recipes ahead of non-dairy creamer (sodium caseinate)`
			);
		}

		api.hideConflictingRecipes = true;
		assert.equal(
			api.recipes.some((r) => r.id === 'caseinate-creamer-bowl'),
			false
		);
		api.hideConflictingRecipes = false;
	} finally {
		dispose();
	}

	// 3. Guidance parity across Discover, Choose-a-recipe picker, and RecipeDetail (both hard & uncertain matches).
	const rawDetail = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const detailCompiled = compileServerModule(
		'src/lib/components/RecipeDetail.svelte',
		rawDetail,
		dialogPrimitivesMap
	);
	for (const scenario of [
		{
			name: 'caseinate milk derivative',
			title: 'Velvet nondairy creamer coffee',
			ingredients: [
				{ name: 'brewed coffee', quantity: 1, unit: 'cup' },
				{ name: 'non-dairy creamer (sodium caseinate)', quantity: 2, unit: 'tbsp' }
			],
			preferences: { diet: 'none', allergies: 'milk' }
		},
		{
			name: 'uncertain gluten cross-contact oats',
			title: 'Warm spiced rolled oats',
			ingredients: [{ name: 'rolled oats', quantity: 1, unit: 'cup' }],
			preferences: { diet: 'gluten-free', allergies: '' }
		},
		{
			name: 'unrecognized allergy text',
			title: 'Simple cucumber salad',
			ingredients: [{ name: 'cucumber', quantity: 1, unit: 'whole' }],
			preferences: { diet: 'none', allergies: 'peantus' }
		}
	] as const) {
		let targetRecipe!: Recipe;
		const renderSurface = (configure: (ssr: PageFormApi) => void) => {
			pageSsrCompiled.sandbox.__onPageFormInit = (ssr: PageFormApi) => {
				const dalBase = ssr.kitchen.recipes.find((r) => r.id === 'coconut-red-lentil-dal')!;
				targetRecipe = {
					...dalBase,
					id: 'parity-target',
					title: scenario.title,
					tags: ['quick'],
					rating: 5,
					ingredients: [...scenario.ingredients]
				};
				ssr.kitchen.recipes = [targetRecipe, ...ssr.kitchen.recipes];
				ssr.kitchen.preferences.diet = scenario.preferences.diet;
				ssr.kitchen.preferences.cuisines = [];
				ssr.kitchen.preferences.allergies = scenario.preferences.allergies;
				ssr.kitchenLoaded = true;
				ssr.syncing = false;
				configure(ssr);
			};
			return render(pageSsrCompiled.exports.default, {
				props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
			}).body;
		};

		const discoverHtml = renderSurface((ssr) => {
			ssr.page = 'discover';
		});
		const pickerHtmlScenario = renderSurface((ssr) => {
			ssr.openRecipePicker({ date: '2026-11-24', slot: 'Breakfast' });
		});
		const pickerSlice = pickerHtmlScenario.slice(
			pickerHtmlScenario.indexOf('aria-label="Choose a recipe"')
		);
		const detailHtml = render(detailCompiled.exports.default, {
			props: {
				close: () => {},
				save: () => {},
				shop: () => {},
				plan: () => {},
				rate: () => {},
				nutrition: () => {},
				edit: () => {},
				remove: () => {},
				toggleHidden: () => {},
				busy: false,
				recipe: targetRecipe,
				preferences: scenario.preferences
			}
		}).body;

		const expected = discoveryMod.evaluateRecipeConflicts(targetRecipe, scenario.preferences);
		assert.equal(expected.hasConflict, true, `expected conflict for ${scenario.name}`);
		for (const [surfaceName, html] of [
			['Discover', discoverHtml],
			['Planner picker', pickerSlice],
			['RecipeDetail', detailHtml]
		] as const) {
			assert.equal(
				html.includes(expected.badge),
				true,
				`${surfaceName} missing badge "${expected.badge}" for ${scenario.name}`
			);
			assert.equal(
				html.includes(expected.summary),
				true,
				`${surfaceName} missing summary "${expected.summary}" for ${scenario.name}`
			);
		}
	}
});

test('AccountDialogs and HouseholdDialogs render valid labels, descriptions, and alerts directly', () => {
	const baseAccountProps = {
		managedAuth: false,
		onAuthenticate: () => {},
		onDeleteAccount: () => {},
		onRecover: () => {},
		onOpenRecover: () => {},
		onToggleAuthMode: () => {}
	};
	for (const [label, props] of [
		[
			'AccountDialogs(auth:login+resetToken)',
			{
				...baseAccountProps,
				modal: 'auth',
				authMode: 'login',
				resetToken: 'tok-123',
				authEmailError: 'Enter a valid email address.',
				error: 'Invalid credentials.'
			}
		],
		[
			'AccountDialogs(recover:cli)',
			{
				...baseAccountProps,
				modal: 'recover',
				emailDelivery: false,
				cliRecoverCopied: true,
				cliRecoverEmailError: 'Enter a valid email address.'
			}
		],
		[
			'AccountDialogs(reset)',
			{
				...baseAccountProps,
				modal: 'reset',
				resetPasswordError: 'Use 10 to 128 characters.'
			}
		],
		[
			'AccountDialogs(delete)',
			{
				...baseAccountProps,
				modal: 'delete',
				deletePasswordError: 'Enter your password to confirm account deletion.'
			}
		]
	] as const) {
		const html = render(accountDialogsSsrMod.default, { props }).body;
		assertValidRenderedAccessibility(html, label);
	}

	const baseHouseholdProps = {
		user: { id: 'u-1', name: 'Alex', email: 'alex@example.com', householdId: 'h-1' },
		members: [
			{ id: 'u-1', name: 'Alex', email: 'alex@example.com', role: 'owner' },
			{ id: 'u-2', name: 'Sam', email: 'sam@example.com', role: 'member' }
		],
		householdInvites: [{ inviteId: 'inv-1', expiresAt: Date.UTC(2026, 11, 25) }],
		canManageHousehold: true,
		inviteCode: 'INV-123',
		onAskRemoveMember: () => {},
		onRevokeInvite: () => {},
		onCreateInvite: () => {},
		onCopyInvite: () => {},
		onJoin: () => {},
		onConfirmJoin: () => {},
		onOpenLeave: () => {},
		onCancelSubdialog: () => {},
		onCancelRemoveMember: () => {},
		onConfirmRemoveMember: () => {},
		onLeaveHousehold: () => {},
		onExportKitchen: () => {}
	};
	for (const [label, props] of [
		[
			'HouseholdDialogs(household+confirmingInvite)',
			{
				...baseHouseholdProps,
				modal: 'household',
				confirmingInviteId: 'inv-1'
			}
		],
		[
			'HouseholdDialogs(household+unsyncedJoin)',
			{
				...baseHouseholdProps,
				modal: 'household',
				joinCodeError: 'Enter an invitation code.',
				pendingUnsyncedExit: { kind: 'join' as const }
			}
		],
		[
			'HouseholdDialogs(confirmJoin+unsyncedJoin)',
			{
				...baseHouseholdProps,
				modal: 'confirmJoin',
				pendingUnsyncedExit: { kind: 'join' as const, confirmJoinReplace: true }
			}
		],
		[
			'HouseholdDialogs(leave+unsyncedLeave)',
			{
				...baseHouseholdProps,
				modal: 'leave',
				pendingUnsyncedExit: { kind: 'leave' as const }
			}
		]
	] as const) {
		const html = render(householdDialogsSsrMod.default, { props }).body;
		assertValidRenderedAccessibility(html, label);
		assert.match(html, /class="unsynced-exit-confirm"/);
	}
});

test('RecipeImport promotes attached capture photos to covers on save, preserves draft photos without saving invalid URLs when promotion fails, and retains review/undo state', async () => {
	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const attachedPhotoDataUrl =
		'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//aAAgBAQABPxA=';
	const promotedCoverPath = `/api/recipe-covers/${'c'.repeat(64)}`;

	// 1. SSR review preview with attached capture photo auto-opens More recipe details and stays accessible.
	const importSsrCompiled = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		{ './FormField.svelte': formFieldMod }
	);
	const baseDraft = structuredClone(createInitialState().recipes[0]);
	baseDraft.image = '';
	baseDraft.saved = false;
	const ssrHtml = render(importSsrCompiled.exports.default, {
		props: {
			session: {
				...importSessionMod.emptyImportSession(),
				photo: attachedPhotoDataUrl,
				photoName: 'skillet-chickpeas.jpg',
				draft: structuredClone(baseDraft),
				baseline: recipeDraftMod.createDraftBaseline(baseDraft),
				reviewingDraft: true
			},
			canUploadCover: true,
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(ssrHtml, 'RecipeImport promoted capture photo review');
	assert.match(
		ssrHtml,
		/<details[^>]*class="[^"]*import-notes[^"]*"[^>]*\bopen\b[^>]*><summary>More recipe details<\/summary>/
	);
	assert.equal(ssrHtml.includes(`src="${attachedPhotoDataUrl}"`), true);
	assert.match(ssrHtml, /Using your attached recipe photo as the cover\./);
	assert.match(ssrHtml, />Remove cover<\/button>/);

	// 2. Client promotion, failure preservation, retry recovery, opt-out, and Save Undo.
	let prepareShouldFail = true;
	let fetchShouldReject = false;
	let nextUploadResponse: { status: number; body: Record<string, unknown> } = {
		status: 500,
		body: { error: 'Cover storage unavailable.' }
	};
	let coverUploadCalls = 0;

	type ImportPromotionApi = {
		readonly session: importSessionMod.ImportSession;
		readonly promotingPhotoCover: boolean;
		readonly moreDetailsOpen: boolean;
		readonly error: string;
		removeCover: () => void;
		saveDraft: (event: SubmitEvent) => Promise<void>;
	};

	const importClientCompiled = compileClientScriptModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		`(globalThis as any).__onImportPromotionMount?.({
			get session() { return session; },
			get promotingPhotoCover() { return promotingPhotoCover; },
			get moreDetailsOpen() { return moreDetailsOpen; },
			get error() { return error; },
			removeCover,
			saveDraft
		});`,
		{
			'#lib/cover-upload.ts': {
				...coverUploadMod,
				prepareCoverFromDataUrl: async (dataUrl: string) => {
					assert.equal(dataUrl, attachedPhotoDataUrl);
					if (prepareShouldFail) {
						throw new Error('This photo is too detailed. Try a smaller photo.');
					}
					return new Blob(['promoted-cover'], { type: 'image/jpeg' });
				}
			}
		},
		{
			fetch: async (url: string, init?: RequestInit) => {
				if (url === '/api/recipe-covers' && init?.method === 'POST') {
					coverUploadCalls += 1;
					if (fetchShouldReject) {
						throw new TypeError('NetworkError when attempting to fetch resource.');
					}
					return new Response(JSON.stringify(nextUploadResponse.body), {
						status: nextUploadResponse.status,
						headers: { 'Content-Type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}
		}
	);

	const session = svelteClient.proxy<importSessionMod.ImportSession>({
		...importSessionMod.emptyImportSession(),
		photo: attachedPhotoDataUrl,
		photoName: 'skillet-chickpeas.jpg',
		draft: structuredClone(baseDraft),
		baseline: recipeDraftMod.createDraftBaseline(baseDraft),
		reviewingDraft: true
	});
	const savedRecipes: Recipe[] = [];
	let importApi!: ImportPromotionApi;
	importClientCompiled.sandbox.__onImportPromotionMount = (captured: ImportPromotionApi) => {
		importApi = captured;
	};

	const dispose = svelteClient.effect_root(() => {
		importClientCompiled.exports.default(
			{},
			{
				session,
				canUploadCover: true,
				capture: async () => null,
				save: (recipe: Recipe) => {
					savedRecipes.push(recipe);
				},
				dictate: () => {}
			}
		);
	});

	try {
		const submitEvent = { preventDefault: () => {} } as SubmitEvent;
		assert.equal(importApi.promotingPhotoCover, true);
		assert.equal(importApi.moreDetailsOpen, true);

		// Failure A: image re-encode fails -> preserves session.photo, keeps draft.image empty, never saves.
		await importApi.saveDraft(submitEvent);
		assert.equal(coverUploadCalls, 0);
		assert.equal(savedRecipes.length, 0);
		assert.equal(session.photo, attachedPhotoDataUrl);
		assert.equal(session.photoName, 'skillet-chickpeas.jpg');
		assert.equal(session.draft?.image, '');
		assert.equal(importApi.promotingPhotoCover, true);
		assert.equal(importApi.error, 'This photo is too detailed. Try a smaller photo.');

		// Failure B: POST /api/recipe-covers HTTP 500 -> preserves session.photo, keeps draft.image empty, never saves.
		prepareShouldFail = false;
		await importApi.saveDraft(submitEvent);
		assert.equal(coverUploadCalls, 1);
		assert.equal(savedRecipes.length, 0);
		assert.equal(session.photo, attachedPhotoDataUrl);
		assert.equal(session.draft?.image, '');
		assert.equal(importApi.promotingPhotoCover, true);
		assert.equal(importApi.error, 'Cover storage unavailable.');

		// Failure C: network error during POST /api/recipe-covers -> preserves session.photo, keeps draft.image empty, never saves.
		fetchShouldReject = true;
		await importApi.saveDraft(submitEvent);
		assert.equal(coverUploadCalls, 2);
		assert.equal(savedRecipes.length, 0);
		assert.equal(session.photo, attachedPhotoDataUrl);
		assert.equal(session.draft?.image, '');
		assert.equal(importApi.promotingPhotoCover, true);
		assert.equal(importApi.error, 'NetworkError when attempting to fetch resource.');
		fetchShouldReject = false;

		// Failure D: malformed response returning data: or non-COVER_PATH URL -> rejected without saving invalid URL.
		for (const invalidImage of [attachedPhotoDataUrl, 'http://127.0.0.1/bad-cover.jpg']) {
			nextUploadResponse = { status: 200, body: { image: invalidImage } };
			await importApi.saveDraft(submitEvent);
			assert.equal(savedRecipes.length, 0, `must not save invalid promoted URL ${invalidImage}`);
			assert.equal(session.photo, attachedPhotoDataUrl);
			assert.equal(session.draft?.image, '');
			assert.equal(importApi.promotingPhotoCover, true);
			assert.equal(importApi.error, 'Could not upload the cover photo.');
		}
		assert.equal(coverUploadCalls, 4);

		// If input changes during promotion, keep both the new input and the uploaded cover.
		nextUploadResponse = { status: 200, body: { image: promotedCoverPath } };
		const pendingSave = importApi.saveDraft(submitEvent);
		session.draft!.title = 'Updated while uploading';
		await pendingSave;
		assert.equal(coverUploadCalls, 5);
		assert.equal(savedRecipes.length, 0);
		assert.equal(session.draft?.image, promotedCoverPath);
		assert.match(importApi.error, /draft changed while uploading/i);

		await importApi.saveDraft(submitEvent);
		assert.equal(coverUploadCalls, 5);
		assert.equal(savedRecipes.length, 1);
		assert.equal(savedRecipes[0].title, 'Updated while uploading');
		assert.equal(savedRecipes[0].image, promotedCoverPath);
		assert.equal(session.draft?.image, promotedCoverPath);
		assert.equal(importApi.promotingPhotoCover, false);

		// Save + Undo restores session.photo and promoted cover path; Remove cover opts out cleanly.
		let pageUndoApi!: PageFormApi;
		const pageForImport = compileClientScriptModule(
			'src/routes/+page.svelte',
			rawPageSource,
			pageHookCode
		);
		pageForImport.sandbox.__onPageFormInit = (captured: PageFormApi) => {
			pageUndoApi = captured;
		};
		const disposePageUndo = svelteClient.effect_root(() => {
			pageForImport.exports.default(
				{},
				{ data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
			);
		});
		try {
			pageUndoApi.modal = 'import';
			pageUndoApi.importSession = importSessionMod.cloneImportSession(session);
			pageUndoApi.saveImportedRecipe(savedRecipes[0]);
			assert.equal(pageUndoApi.modal, '');
			assert.ok(pageUndoApi.toastUndo);

			pageUndoApi.toastUndo();
			assert.equal(pageUndoApi.modal, 'import');
			assert.equal(pageUndoApi.importSession.reviewingDraft, true);
			assert.equal(pageUndoApi.importSession.photo, attachedPhotoDataUrl);
			assert.equal(pageUndoApi.importSession.photoName, 'skillet-chickpeas.jpg');
			assert.equal(pageUndoApi.importSession.draft?.image, promotedCoverPath);
		} finally {
			disposePageUndo();
			pageForImport.clearTimers();
		}

		// Opt-out via Remove cover clears draft.image, sets skipPhotoCover, and saves without re-uploading.
		importApi.removeCover();
		assert.equal(session.draft?.image, '');
		assert.equal(session.skipPhotoCover, true);
		assert.equal(importApi.promotingPhotoCover, false);
		await importApi.saveDraft(submitEvent);
		assert.equal(coverUploadCalls, 5);
		assert.equal(savedRecipes.length, 2);
		assert.equal(savedRecipes[1].image, '');
	} finally {
		dispose();
		importClientCompiled.clearTimers();
	}
});

test('RecipeImport supports cancellable photo preparation and scopes draft replacement undo against later imports, current input, and household switches', async () => {
	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');

	// 1. SSR check: reading photo renders "Reading photo…" and an accessible "Cancel" button.
	const readingSsr = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		injectScriptHook(
			rawImportSource,
			`(globalThis as any).__onImportReadingSsr?.({ setReading() { reading = true; } });`
		),
		{ './FormField.svelte': formFieldMod }
	);
	readingSsr.sandbox.__onImportReadingSsr = (api: { setReading: () => void }) => api.setReading();
	const readingHtml = render(readingSsr.exports.default, {
		props: {
			session: importSessionMod.emptyImportSession(),
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(readingHtml, 'RecipeImport reading photo');
	assert.match(readingHtml, /Reading photo…/);
	assert.match(readingHtml, />Cancel<\/button>/);

	// 2. Client-reactive lifecycle check for photo cancellation, #177 unresolved serving-basis nutrition,
	//    #211 form controls, and scoped draft replacement undo.
	type PendingPhotoCall = {
		signal: AbortSignal | undefined;
		resolve: (dataUrl: string) => void;
		reject: (err: Error) => void;
	};
	const photoCalls: PendingPhotoCall[] = [];
	const mockCoverUpload = {
		...coverUploadMod,
		prepareAIPhoto: (_file: File, options?: { signal?: AbortSignal }) =>
			new Promise<string>((resolve, reject) => {
				const signal = options?.signal;
				if (signal?.aborted) {
					reject(new DOMException('Photo preparation aborted.', 'AbortError'));
					return;
				}
				signal?.addEventListener(
					'abort',
					() => reject(new DOMException('Photo preparation aborted.', 'AbortError')),
					{ once: true }
				);
				photoCalls.push({ signal, resolve, reject });
			})
	};

	type ScopedImportApi = {
		session: importSessionMod.ImportSession;
		readonly reading: boolean;
		readonly busy: boolean;
		readonly error: string;
		readonly tagsText: string;
		readonly nutritionOpen: boolean;
		pasteIngredientsText: string;
		updateTagsText: (raw: string) => void;
		attachPhoto: (file?: File) => Promise<void>;
		cancelPrepare: () => void;
		prepare: (event: SubmitEvent) => Promise<void>;
	};

	const clientStateFns = svelteClient as unknown as {
		state: <T>(initial: T) => unknown;
		get: <T>(signal: unknown) => T;
		set: <T>(signal: unknown, value: T) => T;
		flush?: () => void;
	};

	const importCompiled = compileClientScriptModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		`(globalThis as any).__onScopedImportInit?.({
			get session() { return session; },
			set session(v: ImportSession) { session = v; },
			get reading() { return reading; },
			get busy() { return busy; },
			get error() { return error; },
			get tagsText() { return tagsText; },
			get nutritionOpen() { return nutritionOpen; },
			get pasteIngredientsText() { return pasteIngredientsText; },
			set pasteIngredientsText(v: string) { pasteIngredientsText = v; },
			updateTagsText,
			attachPhoto,
			cancelPrepare,
			prepare
		});`,
		{ '#lib/cover-upload.ts': mockCoverUpload },
		{ AbortController, DOMException }
	);

	const initialSession = importSessionMod.emptyImportSession();
	initialSession.text = '2 cups chickpeas, lemon';
	const sessionSignal = clientStateFns.state(initialSession);
	const ownerSignal = clientStateFns.state('u-1:hh-1');
	let nextCaptureResult: { recipe: Recipe; assumptions: string[] } | null = null;
	const notifications: Array<{ message: string; undo?: () => boolean | void }> = [];
	let api!: ScopedImportApi;
	importCompiled.sandbox.__onScopedImportInit = (captured: ScopedImportApi) => {
		api = captured;
	};

	const propsObj: Record<string, unknown> = {
		capture: async () => nextCaptureResult,
		save: () => {},
		dictate: () => {},
		notify: (message: string, undo?: () => boolean | void) => {
			notifications.push({ message, undo });
		}
	};
	Object.defineProperties(propsObj, {
		session: {
			enumerable: true,
			get: () => clientStateFns.get<importSessionMod.ImportSession>(sessionSignal),
			set: (next: importSessionMod.ImportSession) => {
				clientStateFns.set(sessionSignal, next);
			}
		},
		owner: {
			enumerable: true,
			get: () => clientStateFns.get<string>(ownerSignal)
		}
	});

	const flushAll = async () => {
		clientStateFns.flush?.();
		await svelteClient.tick();
	};

	const dispose = svelteClient.effect_root(() => {
		importCompiled.exports.default({}, propsObj);
	});

	try {
		await flushAll();
		const baseRecipe = structuredClone(createInitialState().recipes[0]);

		// Initial import on an empty session does not emit replacement undo and preserves #177's unresolved serving-basis disclosure.
		const draft1 = {
			...structuredClone(baseRecipe),
			id: 'draft-1',
			title: 'Bright Chickpea Bowl',
			tags: ['lunch'],
			nutritionStale: true
		};
		nextCaptureResult = { recipe: draft1, assumptions: ['Serving yield estimated as 4'] };
		await api.prepare({ preventDefault: () => {} } as SubmitEvent);
		await flushAll();
		assert.equal(notifications.length, 0);
		assert.equal(api.session.draft?.title, 'Bright Chickpea Bowl');
		assert.equal(
			api.nutritionOpen,
			true,
			'expected #177 unresolved serving-basis draft to open nutrition'
		);

		// Edit #211 tags control on Draft 1, navigate Back, and prepare Draft 2 (resolved nutrition).
		api.updateTagsText('weeknight, plant-forward');
		assert.deepEqual(api.session.draft?.tags, ['weeknight', 'plant-forward']);
		api.session.reviewingDraft = false;
		api.session.text = 'roasted tomato soup';

		const draft2 = {
			...structuredClone(baseRecipe),
			id: 'draft-2',
			title: 'Roasted Tomato Soup',
			tags: ['soup'],
			nutritionStale: false
		};
		nextCaptureResult = { recipe: draft2, assumptions: ['Estimated 1 tbsp olive oil'] };
		await api.prepare({ preventDefault: () => {} } as SubmitEvent);
		await flushAll();
		assert.equal(notifications.length, 1);
		assert.equal(api.session.draft?.title, 'Roasted Tomato Soup');
		assert.equal(api.tagsText, 'soup');
		assert.equal(api.nutritionOpen, false);

		// Unapplied #211 pasteIngredientsText or unnormalized tagsText counts as current input and blocks stale undo.
		api.pasteIngredientsText = '1/2 cup fresh basil';
		assert.equal(notifications[0].undo?.(), false);
		assert.equal(api.session.draft?.title, 'Roasted Tomato Soup');
		api.pasteIngredientsText = '';

		api.updateTagsText('soup, ');
		assert.equal(notifications[0].undo?.(), false);
		assert.equal(api.session.draft?.title, 'Roasted Tomato Soup');
		api.updateTagsText('soup');

		// Undo while Draft 2 is untouched restores Draft 1, its #211 tagsText, assumptions, and #177 nutritionOpen.
		assert.equal(notifications[0].undo?.(), true);
		await flushAll();
		assert.equal(api.session.draft?.title, 'Bright Chickpea Bowl');
		assert.deepEqual(api.session.draft?.tags, ['weeknight', 'plant-forward']);
		assert.equal(api.tagsText, 'weeknight, plant-forward');
		assert.deepEqual(api.session.assumptions, ['Serving yield estimated as 4']);
		assert.equal(api.nutritionOpen, true);

		// Later import (Draft 3 after Draft 2) invalidates Draft 2's undo so it cannot clobber Draft 3.
		api.session.reviewingDraft = false;
		nextCaptureResult = { recipe: draft2, assumptions: [] };
		await api.prepare({ preventDefault: () => {} } as SubmitEvent);
		await flushAll();
		assert.equal(notifications.length, 2);
		const undoDraft2 = notifications[1].undo!;

		api.session.reviewingDraft = false;
		const draft3 = {
			...structuredClone(baseRecipe),
			id: 'draft-3',
			title: 'Charred Broccoli Pasta',
			tags: ['pasta'],
			nutritionStale: false
		};
		nextCaptureResult = { recipe: draft3, assumptions: [] };
		await api.prepare({ preventDefault: () => {} } as SubmitEvent);
		await flushAll();
		assert.equal(notifications.length, 3);
		assert.equal(undoDraft2(), false, 'earlier undo must not overwrite later Draft 3');
		assert.equal(api.session.draft?.title, 'Charred Broccoli Pasta');

		// Draft 3's undo restores Draft 2 cleanly.
		assert.equal(notifications[2].undo?.(), true);
		await flushAll();
		assert.equal(api.session.draft?.title, 'Roasted Tomato Soup');

		// Household switch invalidates pending replacement undo so earlier household draft cannot overwrite current input.
		api.session.reviewingDraft = false;
		nextCaptureResult = { recipe: draft3, assumptions: [] };
		await api.prepare({ preventDefault: () => {} } as SubmitEvent);
		await flushAll();
		const undoBeforeHouseholdSwitch = notifications.at(-1)!.undo!;
		const newHouseholdSession = importSessionMod.emptyImportSession();
		newHouseholdSession.text = 'new household focaccia notes';
		clientStateFns.set(ownerSignal, 'u-1:hh-shared');
		clientStateFns.set(sessionSignal, newHouseholdSession);
		await flushAll();
		assert.equal(undoBeforeHouseholdSwitch(), false);
		assert.equal(api.session.draft, null);
		assert.equal(api.session.text, 'new household focaccia notes');

		// Cancellable photo preparation: manual cancel, session replacement, owner switch, and unmount.
		const dummyFile = { name: 'card.jpg', type: 'image/jpeg', size: 2048 } as unknown as File;

		// Manual Cancel aborts prepareAIPhoto signal and unlocks controls without setting an error.
		const p1 = api.attachPhoto(dummyFile);
		assert.equal(api.reading, true);
		assert.equal(photoCalls.length, 1);
		assert.equal(photoCalls[0].signal?.aborted, false);
		api.cancelPrepare();
		await p1;
		assert.equal(photoCalls[0].signal?.aborted, true);
		assert.equal(api.reading, false);
		assert.equal(api.error, '');
		assert.equal(api.session.photo, '');

		// Session replacement while reading aborts prepareAIPhoto and resets reading.
		const p2 = api.attachPhoto(dummyFile);
		assert.equal(api.reading, true);
		assert.equal(photoCalls.length, 2);
		clientStateFns.set(sessionSignal, importSessionMod.emptyImportSession());
		await flushAll();
		await p2;
		assert.equal(photoCalls[1].signal?.aborted, true);
		assert.equal(api.reading, false);

		// Household/owner change while reading aborts prepareAIPhoto and resets reading.
		const p3 = api.attachPhoto(dummyFile);
		assert.equal(api.reading, true);
		assert.equal(photoCalls.length, 3);
		clientStateFns.set(ownerSignal, 'u-1:hh-3');
		await flushAll();
		await p3;
		assert.equal(photoCalls[2].signal?.aborted, true);
		assert.equal(api.reading, false);

		// Component unmount while reading aborts prepareAIPhoto and resets reading.
		const p4 = api.attachPhoto(dummyFile);
		assert.equal(api.reading, true);
		assert.equal(photoCalls.length, 4);
		dispose();
		await p4;
		assert.equal(photoCalls[3].signal?.aborted, true);
		assert.equal(api.reading, false);
	} finally {
		dispose();
		importCompiled.clearTimers();
	}

	// 3. +page.svelte importRecipe(url) scopes undo against later imports, Clear, unapplied RecipeImport input, and household switches.
	type PageImportUndoApi = {
		user: User | null;
		importSession: importSessionMod.ImportSession;
		recipeImport: { hasUnappliedInput: () => boolean } | undefined;
		readonly toast: string;
		readonly toastUndo: (() => void) | null;
		importRecipe: (url: string) => void;
	};
	let pageApi!: PageImportUndoApi;
	const pageCompiled = compileClientScriptModule(
		'src/routes/+page.svelte',
		rawPageSource,
		`(globalThis as any).__onPageImportUndoInit?.({
			get user() { return user; },
			set user(v: User | null) { user = v; },
			get importSession() { return importSession; },
			set importSession(v: ImportSession) { importSession = v; },
			get recipeImport() { return recipeImport; },
			set recipeImport(v: any) { recipeImport = v; },
			get toast() { return statusStore.state.toast?.message ?? ''; },
			get toastUndo() { return statusStore.state.toast?.undo ?? null; },
			importRecipe
		});`
	);
	pageCompiled.sandbox.__onPageImportUndoInit = (captured: PageImportUndoApi) => {
		pageApi = captured;
	};
	const disposePage = svelteClient.effect_root(() => {
		pageCompiled.exports.default(
			{},
			{ data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		);
	});
	try {
		pageApi.user = {
			id: 'u-1',
			name: 'Ada',
			email: 'ada@example.com',
			householdId: 'hh-1'
		};
		const priorDraft = {
			...structuredClone(createInitialState().recipes[0]),
			id: 'prior-draft',
			title: 'Golden Lentil Soup'
		};
		pageApi.importSession = {
			...importSessionMod.emptyImportSession(),
			text: 'lentils, turmeric',
			draft: priorDraft,
			baseline: recipeDraftMod.createDraftBaseline(priorDraft),
			assumptions: ['Assumed red lentils'],
			reviewingDraft: true
		};

		// Untouched replacement restores prior draft.
		pageApi.importRecipe('https://example.com/pasta');
		assert.equal(pageApi.importSession.url, 'https://example.com/pasta');
		assert.equal(pageApi.importSession.draft, null);
		const firstUndo = pageApi.toastUndo!;
		assert.ok(firstUndo);

		// Unapplied RecipeImport input blocks stale undo and surfaces review notice.
		pageApi.recipeImport = { hasUnappliedInput: () => true };
		firstUndo();
		assert.equal(pageApi.importSession.url, 'https://example.com/pasta');
		assert.match(pageApi.toast, /Your import changed again/);
		pageApi.recipeImport = { hasUnappliedInput: () => false };

		// Untouched undo succeeds once.
		firstUndo();
		const restoredAfterUrlUndo: importSessionMod.ImportSession = pageApi.importSession;
		assert.equal(restoredAfterUrlUndo.draft?.title, 'Golden Lentil Soup');

		// Later import invalidates earlier importRecipe undo.
		pageApi.importRecipe('https://example.com/one');
		const staleUrlUndo = pageApi.toastUndo!;
		pageApi.importRecipe('https://example.com/two');
		staleUrlUndo();
		assert.equal(pageApi.importSession.url, 'https://example.com/two');
		assert.match(pageApi.toast, /Your import changed again/);

		// Clearing in place and re-entering the same URL still rejects stale undo via session registration.
		pageApi.importSession = {
			...importSessionMod.emptyImportSession(),
			draft: priorDraft,
			baseline: recipeDraftMod.createDraftBaseline(priorDraft),
			reviewingDraft: true
		};
		pageApi.importRecipe('https://example.com/same');
		const undoBeforeClear = pageApi.toastUndo!;
		importSessionMod.clearImportSourceInPlace(pageApi.importSession);
		pageApi.importSession.url = 'https://example.com/same';
		undoBeforeClear();
		assert.equal(pageApi.importSession.draft, null);
		assert.match(pageApi.toast, /Your import changed again/);

		// Household switch clears prior owner's toast and rejects stale undo so earlier household draft never overwrites current input.
		pageApi.importSession = {
			...importSessionMod.emptyImportSession(),
			draft: priorDraft,
			baseline: recipeDraftMod.createDraftBaseline(priorDraft),
			reviewingDraft: true
		};
		pageApi.importRecipe('https://example.com/before-switch');
		const undoBeforeSwitch = pageApi.toastUndo!;
		pageApi.user = {
			id: 'u-1',
			name: 'Ada',
			email: 'ada@example.com',
			householdId: 'hh-2'
		};
		pageApi.importSession = {
			...importSessionMod.emptyImportSession(),
			text: 'cabin pancake batter'
		};
		await flushAll();
		assert.equal(pageApi.toastUndo, null);
		undoBeforeSwitch();
		assert.equal(pageApi.importSession.draft, null);
		assert.equal(pageApi.importSession.text, 'cabin pancake batter');
		assert.equal(pageApi.toast, '');
	} finally {
		disposePage();
		pageCompiled.clearTimers();
	}
});

test('RecipeEditor and RecipeImport support multi-line step paste, auto-commit unapplied Paste steps on save, surface >40-step paste errors, and preserve six-decimal quantities', async () => {
	const rawEditorSource = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	type StepEditorApi = {
		readonly draft: Recipe;
		readonly quantityInputs: string[];
		pasteStepsText: string;
		readonly pasteStepsOpen: boolean;
		readonly pasteStepsError: string;
		readonly confirmingDiscard: boolean;
		requestCancel: () => Promise<void>;
		keepEditing: () => Promise<void>;
		updateIngredientQuantity: (index: number, raw: string) => void;
		normalizeIngredientQuantity: (index: number) => void;
		commitPastedSteps: () => Promise<void>;
		handleStepPaste: (event: ClipboardEvent, index: number) => Promise<void>;
		saveDraft: (event: SubmitEvent) => Promise<void>;
	};

	const editorCompiled = compileClientScriptModule(
		'src/lib/components/RecipeEditor.svelte',
		rawEditorSource,
		`(globalThis as any).__onStepEditorMount?.({
			get draft() { return draft; },
			get quantityInputs() { return quantityInputs; },
			get pasteStepsText() { return pasteStepsText; },
			set pasteStepsText(v: string) { pasteStepsText = v; },
			get pasteStepsOpen() { return pasteStepsOpen; },
			get pasteStepsError() { return pasteStepsError; },
			get confirmingDiscard() { return confirmingDiscard; },
			requestCancel,
			keepEditing,
			updateIngredientQuantity,
			normalizeIngredientQuantity,
			commitPastedSteps,
			handleStepPaste,
			saveDraft
		});`
	);

	const preciseQuantities = [0.5, 0.333, 0.1254, 0.577325, 0.005, 0.000001];
	const baseRecipe = structuredClone(createInitialState().recipes[0]);
	delete baseRecipe.nutritionStale;
	baseRecipe.ingredients = preciseQuantities.map((quantity, i) => ({
		name: `spice-${i + 1}`,
		quantity,
		unit: 'tsp'
	}));
	baseRecipe.steps = [''];

	let cancelledCount = 0;
	const savedEditorRecipes: Recipe[] = [];
	let editorApi!: StepEditorApi;
	editorCompiled.sandbox.__onStepEditorMount = (captured: StepEditorApi) => {
		editorApi = captured;
	};

	const disposeEditor = svelteClient.effect_root(() => {
		editorCompiled.exports.default(
			{},
			{
				recipe: baseRecipe,
				mode: 'edit',
				canUploadCover: false,
				cancel: () => {
					cancelledCount += 1;
				},
				save: (updated: Recipe) => {
					savedEditorRecipes.push(updated);
				}
			}
		);
	});

	try {
		// 1. Typing equivalent '1/2' over 0.5 does not dirty the editor on cancel, whereas unapplied pasteStepsText prompts discard confirmation.
		editorApi.updateIngredientQuantity(0, '1/2');
		editorApi.normalizeIngredientQuantity(0);
		assert.equal(editorApi.quantityInputs[0], '0.5');
		await editorApi.requestCancel();
		assert.equal(editorApi.confirmingDiscard, false);
		assert.equal(cancelledCount, 1);

		editorApi.pasteStepsText = '1. Toast spices.';
		await editorApi.requestCancel();
		assert.equal(editorApi.confirmingDiscard, true);
		assert.equal(cancelledCount, 1);
		await editorApi.keepEditing();
		editorApi.pasteStepsText = '';

		// 2. Direct multi-line paste onto a blank step textarea splits into discrete step rows.
		let stepPastePrevented = false;
		await editorApi.handleStepPaste(
			{
				clipboardData: {
					getData: (type: string) =>
						type === 'text/plain'
							? 'Instructions:\n1. Toast whole spices.\n2) Grind and stir into warm oil.'
							: ''
				},
				preventDefault: () => {
					stepPastePrevented = true;
				}
			} as unknown as ClipboardEvent,
			0
		);
		assert.equal(stepPastePrevented, true);
		assert.deepEqual(editorApi.draft.steps, [
			'Toast whole spices.',
			'Grind and stir into warm oil.'
		]);

		// 3. Over-40 pasted steps in Paste steps disclosure blocks saveDraft and surfaces explicit error.
		editorApi.pasteStepsText = Array.from(
			{ length: 40 },
			(_, i) => `${i + 1}. Extra ${i + 1}`
		).join('\n');
		await editorApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedEditorRecipes.length, 0);
		assert.equal(editorApi.pasteStepsOpen, true);
		assert.equal(editorApi.pasteStepsError, 'Use 40 steps or fewer.');

		// 4. Valid unapplied pasteStepsText auto-commits on saveDraft while preserving exact six-decimal quantities and non-stale nutrition.
		editorApi.pasteStepsText = '3. Garnish with cilantro.';
		await editorApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedEditorRecipes.length, 1);
		assert.equal(Boolean(savedEditorRecipes[0].nutritionStale), false);
		assert.deepEqual(
			savedEditorRecipes[0].ingredients.map((item) => item.quantity),
			preciseQuantities
		);
		assert.deepEqual(savedEditorRecipes[0].steps, [
			'Toast whole spices.',
			'Grind and stir into warm oil.',
			'Garnish with cilantro.'
		]);
	} finally {
		disposeEditor();
		editorCompiled.clearTimers();
	}

	// 5. RecipeImport review supports direct multi-line step paste and commitPastedSteps.
	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	type StepImportApi = {
		pasteStepsText: string;
		readonly pasteStepsOpen: boolean;
		readonly pasteStepsError: string;
		hasUnappliedInput: () => boolean;
		setDraftFormEl: (el: HTMLFormElement) => void;
		commitPastedSteps: () => Promise<void>;
		handleStepPaste: (event: ClipboardEvent, index: number) => Promise<void>;
		saveDraft: (event: SubmitEvent) => Promise<void>;
	};
	const importCompiled = compileClientScriptModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		`(globalThis as any).__onStepImportMount?.({
			get pasteStepsText() { return pasteStepsText; },
			set pasteStepsText(v: string) { pasteStepsText = v; },
			get pasteStepsOpen() { return pasteStepsOpen; },
			get pasteStepsError() { return pasteStepsError; },
			hasUnappliedInput,
			setDraftFormEl: (el: HTMLFormElement) => { draftFormEl = el; },
			commitPastedSteps,
			handleStepPaste,
			saveDraft
		});`
	);

	const importDraft = structuredClone(createInitialState().recipes[0]);
	importDraft.steps = [''];
	const session: importSessionMod.ImportSession = {
		...importSessionMod.emptyImportSession(),
		draft: importDraft,
		baseline: recipeDraftMod.createDraftBaseline(importDraft),
		reviewingDraft: true
	};
	const savedImportRecipes: Recipe[] = [];
	let importApi!: StepImportApi;
	importCompiled.sandbox.__onStepImportMount = (captured: StepImportApi) => {
		importApi = captured;
	};
	const disposeImport = svelteClient.effect_root(() => {
		importCompiled.exports.default(
			{},
			{
				session,
				canUploadCover: false,
				capture: async () => null,
				save: (recipe: Recipe) => {
					savedImportRecipes.push(recipe);
				},
				dictate: () => {}
			}
		);
	});
	try {
		const focusedStepIndices: number[] = [];
		importApi.setDraftFormEl({
			querySelectorAll: (selector: string) =>
				selector === '.draft-step'
					? Array.from({ length: 5 }, (_, rowIdx) => ({
							scrollIntoView: () => {},
							querySelector: (inner: string) =>
								inner === 'textarea'
									? {
											scrollIntoView: () => {},
											focus: () => {
												focusedStepIndices.push(rowIdx);
											}
										}
									: null
						}))
					: []
		} as unknown as HTMLFormElement);

		await importApi.handleStepPaste(
			{
				clipboardData: {
					getData: (type: string) =>
						type === 'text/plain' ? '[Method]\n1. Whisk marinade.\n2. Bake 20 minutes.' : ''
				},
				preventDefault: () => {}
			} as unknown as ClipboardEvent,
			0
		);
		assert.deepEqual(session.draft?.steps, ['Whisk marinade.', 'Bake 20 minutes.']);
		assert.deepEqual(focusedStepIndices, [0]);

		assert.equal(importApi.hasUnappliedInput(), false);
		importApi.pasteStepsText = '3. Rest 5 minutes.';
		assert.equal(importApi.hasUnappliedInput(), true);
		await importApi.commitPastedSteps();
		assert.equal(importApi.hasUnappliedInput(), false);
		assert.deepEqual(focusedStepIndices, [0, 2]);

		importApi.pasteStepsText = '4. Slice and serve.';
		await importApi.saveDraft({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(savedImportRecipes.length, 1);
		assert.deepEqual(savedImportRecipes[0].steps, [
			'Whisk marinade.',
			'Bake 20 minutes.',
			'Rest 5 minutes.',
			'Slice and serve.'
		]);
	} finally {
		disposeImport();
		importCompiled.clearTimers();
	}
});

test('AIConnection keeps host account selection strictly scoped to the current user personal accounts', async () => {
	const basePrefs = {
		...structuredClone(createInitialState().preferences),
		provider: 'chatgpt',
		model: 'gpt-5-codex'
	};
	const postedBodies: unknown[] = [];
	let refreshCalls = 0;
	aiConnectionCompiled.sandbox.fetch = async (_url: string, init?: { body?: string }) => {
		postedBodies.push(init?.body ? JSON.parse(init.body) : null);
		return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
	};

	let capturedApi:
		| {
				setHost: (enabled: boolean) => Promise<void>;
				readonly selectedHostAccount: { id: string } | undefined;
				readonly hostError: string;
		  }
		| undefined;
	aiConnectionCompiled.sandbox.__onAIConnectionInit = (api: typeof capturedApi) => {
		capturedApi = api;
	};

	const selectedHostId = () => capturedApi?.selectedHostAccount?.id;

	try {
		// Foreign/stale activeAccount not in current user's chatGPT.accounts cannot be selected for host sharing.
		const foreignHtml = render(aiConnectionSsrMod.default, {
			props: {
				preferences: structuredClone(basePrefs),
				apiKey: '',
				providers: [],
				accountModels: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }],
				chatGPT: {
					configured: true,
					mode: 'device',
					hostAdmin: true,
					host: null,
					accounts: [
						{ id: 'acct-admin-own', label: 'Admin Own', connected: true, planEnabled: true }
					]
				},
				activeAccount: {
					id: 'acct-foreign-user',
					label: 'Foreign User',
					connected: true,
					planEnabled: true
				},
				userId: 'admin-user',
				signedIn: true,
				managedAuth: false,
				busy: false,
				loading: false,
				catalogError: '',
				authorizationUrl: '',
				device: null,
				oncancel: () => {},
				oncopycode: () => {},
				onselect: () => {},
				onaccount: () => {},
				onconnect: () => {},
				ondisconnect: () => {},
				onrefresh: () => {
					refreshCalls += 1;
				},
				onsignin: () => {}
			}
		}).body;
		assertValidRenderedAccessibility(foreignHtml, 'AIConnection foreign activeAccount');
		assert.equal(selectedHostId(), undefined);
		assert.match(
			foreignHtml,
			/<button[^>]*disabled[^>]*>Use selected connection for this host<\/button>/
		);
		await capturedApi!.setHost(true);
		assert.equal(postedBodies.length, 0);

		// Synthetic host-chatgpt account cannot be selected for host sharing either.
		render(aiConnectionSsrMod.default, {
			props: {
				preferences: structuredClone(basePrefs),
				apiKey: '',
				providers: [],
				accountModels: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }],
				chatGPT: {
					configured: true,
					mode: 'device',
					hostAdmin: true,
					host: null,
					accounts: [{ id: 'host-chatgpt', label: 'Host', connected: true, planEnabled: true }]
				},
				activeAccount: { id: 'host-chatgpt', label: 'Host', connected: true, planEnabled: true },
				userId: 'admin-user',
				signedIn: true,
				managedAuth: false,
				busy: false,
				loading: false,
				catalogError: '',
				authorizationUrl: '',
				device: null,
				oncancel: () => {},
				oncopycode: () => {},
				onselect: () => {},
				onaccount: () => {},
				onconnect: () => {},
				ondisconnect: () => {},
				onrefresh: () => {
					refreshCalls += 1;
				},
				onsignin: () => {}
			}
		});
		assert.equal(selectedHostId(), undefined);
		await capturedApi!.setHost(true);
		assert.equal(postedBodies.length, 0);

		// Current user's own connected personal account enables host sharing and posts exact accountId.
		const ownedAccount = {
			id: 'acct-admin-own',
			label: 'Admin Own',
			connected: true,
			planEnabled: true
		};
		const ownedHtml = render(aiConnectionSsrMod.default, {
			props: {
				preferences: structuredClone(basePrefs),
				apiKey: '',
				providers: [],
				accountModels: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }],
				chatGPT: {
					configured: true,
					mode: 'device',
					hostAdmin: true,
					host: null,
					accounts: [ownedAccount]
				},
				activeAccount: ownedAccount,
				userId: 'admin-user',
				signedIn: true,
				managedAuth: false,
				busy: false,
				loading: false,
				catalogError: '',
				authorizationUrl: '',
				device: null,
				oncancel: () => {},
				oncopycode: () => {},
				onselect: () => {},
				onaccount: () => {},
				onconnect: () => {},
				ondisconnect: () => {},
				onrefresh: () => {
					refreshCalls += 1;
				},
				onsignin: () => {}
			}
		}).body;
		assertValidRenderedAccessibility(ownedHtml, 'AIConnection owned activeAccount');
		assert.equal(selectedHostId(), 'acct-admin-own');
		assert.doesNotMatch(
			ownedHtml,
			/<button[^>]*disabled[^>]*>Use selected connection for this host<\/button>/
		);
		await capturedApi!.setHost(true);
		assert.deepEqual(postedBodies, [
			{ action: 'host', accountId: 'acct-admin-own', model: 'gpt-5-codex' }
		]);
		assert.equal(refreshCalls, 1);
	} finally {
		aiConnectionCompiled.sandbox.__onAIConnectionInit = undefined;
		delete aiConnectionCompiled.sandbox.fetch;
	}
});

test('AccountDialogs and HouseholdDialogs render accessible inviteCode signup, guest backup prompt, household rename, and confirmJoin target identity', () => {
	// 1. AccountDialogs register mode with #auth-invite-code + server error targeting inviteCode
	const registerInviteErrorHtml = render(accountDialogsSsrMod.default, {
		props: {
			modal: 'auth',
			managedAuth: false,
			authMode: 'register',
			name: 'Ada Lovelace',
			email: 'ada@example.com',
			password: 'a secure password',
			authInviteCode: 'bad-code',
			error: 'Invalid or expired invite code',
			authServerTargets: { name: false, email: false, password: false, inviteCode: true },
			pendingInviteSignupConfirm: true,
			onAuthenticate: () => {},
			onDeleteAccount: () => {},
			onRecover: () => {},
			onOpenRecover: () => {},
			onToggleAuthMode: () => {}
		}
	}).body;
	const registerInviteTags = assertValidRenderedAccessibility(
		registerInviteErrorHtml,
		'AccountDialogs register with inviteCode error and backup prompt'
	);
	assert.equal(
		registerInviteTags.find((t) => t.attrs.id === 'auth-invite-code')?.attrs['aria-invalid'],
		'true'
	);
	assert.match(
		registerInviteTags.find((t) => t.attrs.id === 'auth-invite-code')?.attrs['aria-describedby'] ??
			'',
		/\bauth-form-error\b/
	);
	assert.match(registerInviteErrorHtml, /Export backup/);
	assert.match(registerInviteErrorHtml, /Continue and join household/);

	// 2. HouseholdDialogs owner rename controls + invalid draft
	const ownerHouseholdHtml = render(householdDialogsSsrMod.default, {
		props: {
			modal: 'household',
			user: {
				id: 'owner-1',
				householdId: 'hh-1',
				householdName: 'Maple Street Kitchen',
				name: 'Ada Lovelace',
				email: 'ada@example.com',
				emailVerified: true
			},
			householdName: 'Maple Street Kitchen',
			householdNameDraft: 'M',
			householdNameError: 'Enter a household name from 2 to 80 characters.',
			members: [{ id: 'owner-1', name: 'Ada Lovelace', email: 'ada@example.com', role: 'owner' }],
			canManageHousehold: true,
			onAskRemoveMember: () => {},
			onRevokeInvite: () => {},
			onCreateInvite: () => {},
			onCopyInvite: () => {},
			onJoin: () => {},
			onConfirmJoin: () => {},
			onCancelConfirmJoin: () => {},
			onLeaveHousehold: () => {},
			onConfirmRemoveMember: () => {},
			onCancelRemoveMember: () => {}
		}
	}).body;
	const ownerHouseholdTags = assertValidRenderedAccessibility(
		ownerHouseholdHtml,
		'HouseholdDialogs owner rename error'
	);
	assert.equal(
		ownerHouseholdTags.find((t) => t.attrs.id === 'household-name')?.attrs['aria-invalid'],
		'true'
	);
	assert.match(ownerHouseholdHtml, /Save household name/);
	assert.match(ownerHouseholdHtml, /Maple Street Kitchen/);

	// 3. HouseholdDialogs confirmJoin displaying target householdName and ownerName
	const confirmJoinHtml = render(householdDialogsSsrMod.default, {
		props: {
			modal: 'confirmJoin',
			targetHouseholdName: 'Cedar House Kitchen',
			targetOwnerName: 'Grace Hopper',
			onAskRemoveMember: () => {},
			onRevokeInvite: () => {},
			onCreateInvite: () => {},
			onCopyInvite: () => {},
			onJoin: () => {},
			onConfirmJoin: () => {},
			onCancelConfirmJoin: () => {},
			onLeaveHousehold: () => {},
			onConfirmRemoveMember: () => {},
			onCancelRemoveMember: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(confirmJoinHtml, 'HouseholdDialogs confirmJoin target identity');
	assert.match(confirmJoinHtml, /Cedar House Kitchen/);
	assert.match(confirmJoinHtml, /Grace Hopper/);
});

test('RecipeEditor and RecipeImport surface plain-language HTML 413/502 cover errors, expose aria-busy Uploading cover… and Cancel upload, guard offline photos, and confirm Discard draft and dirty close/Escape', async () => {
	const rawEditorSource = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const rawImportSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const attachedPhotoDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD';

	// 1. RecipeEditor: HTML 413 / 502 plain-language alert (zero SyntaxError), aria-busy="true", "Uploading cover…", and "Cancel upload".
	let editorCoverResolver = null as ((response: Response) => void) | null;
	let editorNextCoverResponse: () => Promise<Response> = async () =>
		new Response('<html><body><h1>413 Request Entity Too Large</h1></body></html>', {
			status: 413,
			headers: { 'content-type': 'text/html' }
		});

	type EditorCoverApi = {
		readonly draft: Recipe;
		readonly uploading: boolean;
		readonly uploadError: string;
		uploadCover: (event: Event) => Promise<void>;
		cancelCoverUpload: () => void;
	};

	const editorCompiled = compileClientScriptModule(
		'src/lib/components/RecipeEditor.svelte',
		rawEditorSource,
		`(globalThis as any).__onEditorCoverMount?.({
			get draft() { return draft; },
			get uploading() { return uploading; },
			get uploadError() { return uploadError; },
			uploadCover,
			cancelCoverUpload
		});`,
		{
			'#lib/cover-upload.ts': {
				...coverUploadMod,
				prepareCover: async () => new Blob(['prepared-editor-cover'], { type: 'image/jpeg' })
			}
		},
		{
			fetch: async (url: string, init?: RequestInit) => {
				if (url === '/api/recipe-covers' && init?.method === 'POST') {
					return await editorNextCoverResponse();
				}
				return new Response('{}', { status: 200 });
			}
		}
	);

	const editorRecipe = structuredClone(createInitialState().recipes[0]);
	editorRecipe.image = '';
	let editorApi!: EditorCoverApi;
	editorCompiled.sandbox.__onEditorCoverMount = (captured: EditorCoverApi) => {
		editorApi = captured;
	};
	const disposeEditor = svelteClient.effect_root(() => {
		editorCompiled.exports.default(
			{},
			{
				recipe: editorRecipe,
				mode: 'edit',
				canUploadCover: true,
				cancel: () => {},
				save: () => {}
			}
		);
	});

	try {
		const makeFileEvent = () =>
			({
				currentTarget: {
					files: [{ name: 'large.jpg', type: 'image/jpeg', size: 2048 }],
					value: 'C:\\fakepath\\large.jpg'
				}
			}) as unknown as Event;

		await editorApi.uploadCover(makeFileEvent());
		assert.match(editorApi.uploadError, /too large/i);
		assert.doesNotMatch(editorApi.uploadError, /SyntaxError|Unexpected token/i);

		editorNextCoverResponse = async () =>
			new Response('<html><body>502 Bad Gateway</body></html>', {
				status: 502,
				headers: { 'content-type': 'text/html' }
			});
		await editorApi.uploadCover(makeFileEvent());
		assert.match(editorApi.uploadError, /temporarily unavailable/i);
		assert.doesNotMatch(editorApi.uploadError, /SyntaxError|Unexpected token/i);

		let notifyEditorCoverFetch: (() => void) | undefined;
		const editorCoverFetchStarted = new Promise<void>((resolve) => {
			notifyEditorCoverFetch = resolve;
		});
		editorNextCoverResponse = () => {
			notifyEditorCoverFetch?.();
			return new Promise<Response>((resolve) => {
				editorCoverResolver = resolve;
			});
		};
		const inFlightEditorUpload = editorApi.uploadCover(makeFileEvent());
		await editorCoverFetchStarted;
		assert.equal(editorApi.uploading, true);
		editorApi.cancelCoverUpload();
		editorCoverResolver?.(
			new Response(JSON.stringify({ image: `/api/recipe-covers/${'c'.repeat(64)}` }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
		);
		await inFlightEditorUpload;
		assert.equal(editorApi.uploading, false);
		assert.equal(editorApi.uploadError, '');
		assert.equal(editorApi.draft.image, '');
	} finally {
		disposeEditor();
		editorCompiled.clearTimers();
	}

	// Verify SSR markup of RecipeEditor and RecipeImport while uploading renders aria-busy="true", "Uploading cover…", and "Cancel upload".
	const uploadingEditorSsr = compileServerModule(
		'src/lib/components/RecipeEditor.svelte',
		injectScriptHook(rawEditorSource, 'uploading = true;'),
		{
			...dialogPrimitivesMap,
			'./FormField.svelte': formFieldMod,
			'./StatusRegion.svelte': { __esModule: true, default: noopComponent }
		}
	);
	const editorUploadingHtml = render(uploadingEditorSsr.exports.default, {
		props: {
			recipe: editorRecipe,
			mode: 'create',
			canUploadCover: true,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	assert.match(editorUploadingHtml, /aria-busy="true"[^>]*>[\s\S]*?Uploading cover…/);
	assert.match(editorUploadingHtml, />Cancel upload<\/button>/);

	const uploadingImportSsr = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		injectScriptHook(rawImportSource, 'uploadingCover = true;'),
		{ './FormField.svelte': formFieldMod }
	);
	const importUploadingHtml = render(uploadingImportSsr.exports.default, {
		props: {
			session: {
				...importSessionMod.emptyImportSession(),
				photo: attachedPhotoDataUrl,
				photoName: 'dish.jpg',
				draft: structuredClone(editorRecipe),
				baseline: recipeDraftMod.createDraftBaseline(editorRecipe),
				reviewingDraft: true
			},
			canUploadCover: true,
			signedIn: true,
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	assert.match(importUploadingHtml, /aria-busy="true"[^>]*>[\s\S]*?Uploading cover…/);
	assert.match(importUploadingHtml, />Cancel upload<\/button>/);

	// Verify offline signed-in SSR keeps session.photo preview visible in .cover-picker!
	const offlineImportSsr = compileServerModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		{ './FormField.svelte': formFieldMod }
	);
	const offlineImportHtml = render(offlineImportSsr.exports.default, {
		props: {
			session: {
				...importSessionMod.emptyImportSession(),
				photo: attachedPhotoDataUrl,
				photoName: 'offline-dish.jpg',
				draft: structuredClone(editorRecipe),
				baseline: recipeDraftMod.createDraftBaseline(editorRecipe),
				reviewingDraft: true
			},
			canUploadCover: false,
			signedIn: true,
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	assert.equal(offlineImportHtml.includes(`src="${attachedPhotoDataUrl}"`), true);

	// 2. RecipeImport live behavior: HTML 413/502 plain-language errors, saveDraft Cancel upload preserving draft & session.photo,
	//    offline signed-in Keep draft / Save without cover, two-step Discard draft, and +page ModalDialog close/Escape guards.
	let importNextCoverResponse: (signal?: AbortSignal) => Promise<Response> = async () =>
		new Response('<html><body>413 Entity Too Large</body></html>', {
			status: 413,
			headers: { 'content-type': 'text/html' }
		});

	type GuardedImportApi = {
		readonly session: importSessionMod.ImportSession;
		readonly uploadingCover: boolean;
		readonly confirmingAction: 'discard' | 'close' | 'offline-cover' | null;
		readonly error: string;
		pasteIngredientsText: string;
		pasteStepsText: string;
		readonly quantityInputs: string[];
		keepEditingButton: HTMLButtonElement | undefined;
		keepDraftButton: HTMLButtonElement | undefined;
		hasUnappliedInput: () => boolean;
		updateIngredientQuantity: (index: number, raw: string) => void;
		saveDraft: (event: SubmitEvent) => Promise<void>;
		cancelCoverUpload: () => void;
		requestDiscard: () => Promise<void>;
		discardDraft: () => void;
		keepEditing: () => Promise<void>;
		keepOfflineDraft: () => Promise<void>;
		saveWithoutOfflineCover: () => Promise<void>;
		requestClose: () => Promise<void>;
		confirmClose: () => void;
		handleEscape: (event?: KeyboardEvent) => void;
	};

	const guardedImportCompiled = compileClientScriptModule(
		'src/lib/components/RecipeImport.svelte',
		rawImportSource,
		`(globalThis as any).__onGuardedImportMount?.({
			get session() { return session; },
			get uploadingCover() { return uploadingCover; },
			get confirmingAction() { return confirmingAction; },
			get error() { return error; },
			get pasteIngredientsText() { return pasteIngredientsText; },
			set pasteIngredientsText(v: string) { pasteIngredientsText = v; },
			get pasteStepsText() { return pasteStepsText; },
			set pasteStepsText(v: string) { pasteStepsText = v; },
			get quantityInputs() { return quantityInputs; },
			set keepEditingButton(el: HTMLButtonElement | undefined) { keepEditingButton = el; },
			set keepDraftButton(el: HTMLButtonElement | undefined) { keepDraftButton = el; },
			hasUnappliedInput,
			updateIngredientQuantity,
			saveDraft,
			cancelCoverUpload,
			requestDiscard,
			discardDraft,
			keepEditing,
			keepOfflineDraft,
			saveWithoutOfflineCover,
			requestClose,
			confirmClose,
			handleEscape
		});`,
		{
			'#lib/cover-upload.ts': {
				...coverUploadMod,
				prepareCoverFromDataUrl: async () =>
					new Blob(['prepared-import-cover'], { type: 'image/jpeg' })
			}
		},
		{
			fetch: async (url: string, init?: RequestInit) => {
				if (url === '/api/recipe-covers' && init?.method === 'POST') {
					return await importNextCoverResponse(init.signal ?? undefined);
				}
				return new Response('{}', { status: 200 });
			}
		}
	);

	let pageApi!: PageFormApi;
	const pageClientCompiled = compileClientScriptModule(
		'src/routes/+page.svelte',
		hookedPageSource,
		'',
		{
			'#lib/components/RecipeImport.svelte': {
				__esModule: true,
				default: noopComponent,
				emptyImportSession: importSessionMod.emptyImportSession
			}
		}
	);
	pageClientCompiled.sandbox.__onPageFormInit = (captured: PageFormApi) => {
		pageApi = captured;
	};

	const baseDraft = structuredClone(createInitialState().recipes[0]);
	baseDraft.title = 'Roasted Carrots with Tahini';
	baseDraft.image = '';
	const liveSession = svelteClient.proxy<importSessionMod.ImportSession>({
		...importSessionMod.emptyImportSession(),
		photo: attachedPhotoDataUrl,
		photoName: 'carrots.jpg',
		draft: structuredClone(baseDraft),
		baseline: recipeDraftMod.createDraftBaseline(baseDraft),
		reviewingDraft: true
	});
	const savedRecipes: Recipe[] = [];
	let canUploadProps = svelteClient.proxy({ online: true, signedIn: true });
	let importApi!: GuardedImportApi;
	guardedImportCompiled.sandbox.__onGuardedImportMount = (captured: GuardedImportApi) => {
		importApi = captured;
	};

	const disposePage = svelteClient.effect_root(() => {
		pageClientCompiled.exports.default(
			{},
			{ data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		);
	});
	const disposeGuardedImport = svelteClient.effect_root(() => {
		guardedImportCompiled.exports.default(
			{},
			{
				get session() {
					return liveSession;
				},
				set session(next: importSessionMod.ImportSession) {
					Object.assign(liveSession, next);
				},
				get canUploadCover() {
					return canUploadProps.online && canUploadProps.signedIn;
				},
				get signedIn() {
					return canUploadProps.signedIn;
				},
				close: () => {
					pageApi.modal = '';
				},
				capture: async () => null,
				save: (recipe: Recipe) => {
					savedRecipes.push(recipe);
				},
				dictate: () => {}
			}
		);
	});

	try {
		const submitEvent = { preventDefault: () => {} } as SubmitEvent;

		// HTML 413 & 502 during saveDraft display plain-language alerts with zero SyntaxError.
		await importApi.saveDraft(submitEvent);
		assert.match(importApi.error, /too large/i);
		assert.doesNotMatch(importApi.error, /SyntaxError|Unexpected token/i);
		assert.equal(savedRecipes.length, 0);

		importNextCoverResponse = async () =>
			new Response('<html><body>502 Bad Gateway</body></html>', {
				status: 502,
				headers: { 'content-type': 'text/html' }
			});
		await importApi.saveDraft(submitEvent);
		assert.match(importApi.error, /temporarily unavailable/i);
		assert.doesNotMatch(importApi.error, /SyntaxError|Unexpected token/i);

		// Cancel upload during saveDraft aborts in-flight upload and keeps all draft fields and session.photo.
		let uploadAborted = false;
		let notifyImportCoverFetch: (() => void) | undefined;
		const importCoverFetchStarted = new Promise<void>((resolve) => {
			notifyImportCoverFetch = resolve;
		});
		importNextCoverResponse = (signal) => {
			notifyImportCoverFetch?.();
			return new Promise<Response>((_resolve, reject) => {
				signal?.addEventListener('abort', () => {
					uploadAborted = true;
					reject(new DOMException('Aborted', 'AbortError'));
				});
			});
		};
		const inFlightSave = importApi.saveDraft(submitEvent);
		await importCoverFetchStarted;
		assert.equal(importApi.uploadingCover, true);
		importApi.cancelCoverUpload();
		await inFlightSave;
		assert.equal(uploadAborted, true);
		assert.equal(importApi.uploadingCover, false);
		assert.equal(importApi.error, '');
		assert.equal(savedRecipes.length, 0);
		assert.equal(liveSession.photo, attachedPhotoDataUrl);
		assert.equal(liveSession.draft?.title, 'Roasted Carrots with Tahini');

		// Offline signed-in save pauses first Save recipe click, focuses Keep draft, and offers Keep draft or Save without cover.
		canUploadProps.online = false;
		let keepDraftFocused = 0;
		importApi.keepDraftButton = {
			scrollIntoView: () => {},
			focus: () => {
				keepDraftFocused += 1;
			}
		} as unknown as HTMLButtonElement;
		await importApi.saveDraft(submitEvent);
		assert.equal(importApi.confirmingAction, 'offline-cover');
		assert.equal(keepDraftFocused, 1);
		assert.equal(savedRecipes.length, 0);
		assert.equal(liveSession.photo, attachedPhotoDataUrl);

		await importApi.keepOfflineDraft();
		assert.equal(importApi.confirmingAction, null);
		assert.equal(savedRecipes.length, 0);
		assert.equal(liveSession.photo, attachedPhotoDataUrl);

		await importApi.saveDraft(submitEvent);
		assert.equal(importApi.confirmingAction, 'offline-cover');
		await importApi.saveWithoutOfflineCover();
		assert.equal(savedRecipes.length, 1);
		assert.equal(savedRecipes[0].image, '');
		assert.doesNotMatch(savedRecipes[0].image, /^data:/);

		// Restore skipPhotoCover for remaining discard / close guard assertions.
		delete liveSession.skipPhotoCover;
		canUploadProps.online = true;

		// Two-step Discard draft focuses Keep editing without losing draft until confirmed.
		let keepEditingFocused = 0;
		importApi.keepEditingButton = {
			scrollIntoView: () => {},
			focus: () => {
				keepEditingFocused += 1;
			}
		} as unknown as HTMLButtonElement;
		await importApi.requestDiscard();
		assert.equal(importApi.confirmingAction, 'discard');
		assert.equal(keepEditingFocused, 1);
		assert.equal(liveSession.draft?.title, 'Roasted Carrots with Tahini');
		await importApi.keepEditing();
		assert.equal(importApi.confirmingAction, null);
		assert.equal(liveSession.draft?.title, 'Roasted Carrots with Tahini');

		// Clean Escape and × close immediately when hasUnappliedInput() is false, preserving importSession.draft.
		pageApi.importSession = liveSession;
		pageApi.recipeImport = importApi;
		pageApi.modal = 'import';
		assert.equal(importApi.hasUnappliedInput(), false);
		pageApi.requestModalClose();
		assert.equal(pageApi.modal, '');
		assert.equal(liveSession.draft?.title, 'Roasted Carrots with Tahini');

		pageApi.modal = 'import';
		const makeEsc = () => {
			let prevented = false;
			return {
				key: 'Escape',
				repeat: false,
				get defaultPrevented() {
					return prevented;
				},
				preventDefault() {
					prevented = true;
				}
			} as unknown as KeyboardEvent;
		};
		pageApi.handleWindowKeydown(makeEsc());
		assert.equal(pageApi.modal, '');
		assert.equal(liveSession.draft?.title, 'Roasted Carrots with Tahini');

		// Dirty Escape and × (unapplied pasteIngredientsText or partial fraction) confirm first and focus Keep editing without losing input!
		pageApi.modal = 'import';
		importApi.pasteIngredientsText = '2 tbsp tahini';
		importApi.updateIngredientQuantity(0, '1/');
		assert.equal(importApi.hasUnappliedInput(), true);

		pageApi.requestModalClose();
		await svelteClient.tick();
		await Promise.resolve();
		assert.equal(pageApi.modal, 'import');
		assert.equal(importApi.confirmingAction, 'close');
		assert.equal(keepEditingFocused, 2);
		assert.equal(importApi.pasteIngredientsText, '2 tbsp tahini');
		assert.equal(importApi.quantityInputs[0], '1/');

		await importApi.keepEditing();
		assert.equal(importApi.confirmingAction, null);
		assert.equal(pageApi.modal, 'import');

		pageApi.handleModalEscape(makeEsc());
		await svelteClient.tick();
		await Promise.resolve();
		assert.equal(pageApi.modal, 'import');
		assert.equal(importApi.confirmingAction, 'close');
		assert.equal(keepEditingFocused, 3);
		assert.equal(importApi.pasteIngredientsText, '2 tbsp tahini');
		assert.equal(importApi.quantityInputs[0], '1/');

		// Confirming close closes modal while keeping committed draft on importSession.
		importApi.confirmClose();
		assert.equal(pageApi.modal, '');
		assert.equal(liveSession.draft?.title, 'Roasted Carrots with Tahini');

		// Confirming Discard draft clears the session draft.
		await importApi.requestDiscard();
		assert.equal(importApi.confirmingAction, 'discard');
		importApi.discardDraft();
		assert.equal(liveSession.draft, null);
	} finally {
		disposeGuardedImport();
		disposePage();
		guardedImportCompiled.clearTimers();
		pageClientCompiled.clearTimers();
	}
});

test('RecipeEditor, RecipeImport, and RecipeDetail support Total time (minutes) auto-sync, distinct conflict summaries, and split-time/section rendering', async () => {
	const collectionMod = await import('../src/lib/recipe-collection.ts');
	const recipeDetailHelperMod = await import('../src/lib/recipe-detail.ts');

	// 1. RecipeDetail renders all split-time badges and ingredient/step section headings for an edited starter recipe
	const rawDetail = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
	const detailCompiled = compileServerModule('src/lib/components/RecipeDetail.svelte', rawDetail, {
		...dialogPrimitivesMap,
		'./FormField.svelte': formFieldMod,
		'#lib/recipe-detail.ts': recipeDetailHelperMod
	});
	const starterEdited: Recipe = {
		...structuredClone(createInitialState().recipes[0]),
		prepTime: 10,
		cookTime: 20,
		time: 30,
		ingredients: [
			{ name: 'ricotta cheese', quantity: 15, unit: 'oz', note: 'drained', section: 'Filling' },
			{ name: 'marinara sauce', quantity: 2, unit: 'cup', section: 'Sauce' }
		],
		steps: ['Whisk ricotta until smooth.', 'Spoon marinara over shells and bake.'],
		stepSections: ['Filling', 'Sauce']
	};
	const detailHtml = render(detailCompiled.exports.default, {
		props: {
			recipe: starterEdited,
			servings: starterEdited.servings,
			pantry: [],
			shopping: [],
			preferences: createInitialState().preferences,
			close: () => {},
			toggleSave: () => {},
			toggleHidden: () => {},
			edit: () => {},
			duplicate: () => {},
			remove: () => {},
			rate: () => {},
			plan: () => {},
			cook: () => {},
			generateShopping: () => {},
			refreshNutrition: () => {},
			share: () => {},
			filterByCuisine: () => {},
			filterByTag: () => {}
		}
	}).body;
	assertValidRenderedAccessibility(detailHtml, 'RecipeDetail split times and sections');
	assert.match(detailHtml, /Prep 10 min/);
	assert.match(detailHtml, /Cook 20 min/);
	assert.match(detailHtml, /Total 30 min/);
	assert.match(detailHtml, /Filling/);
	assert.match(detailHtml, /Sauce/);

	// 2. RecipeEditor SSR renders Total time (minutes), auto-synced helper text, and distinct conflict summaries
	const rawEditor = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const hookedEditorSsr = injectScriptHook(
		rawEditor,
		`(globalThis as any).__onEditorConflictSsr?.({
			setConflicts(next: any) { conflicts = next; },
			setPrepTime,
			setCookTime
		});`
	);
	const editorSsr = compileServerModule('src/lib/components/RecipeEditor.svelte', hookedEditorSsr, {
		...dialogPrimitivesMap,
		'./FormField.svelte': formFieldMod
	});
	const conflictBase: Recipe = {
		...structuredClone(starterEdited),
		saved: true
	};
	const conflictLive: Recipe = {
		...structuredClone(starterEdited),
		saved: true,
		prepTime: 20,
		cookTime: 35,
		ingredients: [
			{ name: 'ricotta cheese', quantity: 15, unit: 'oz', note: 'whole milk', section: 'Cheese' },
			{ name: 'marinara sauce', quantity: 2, unit: 'cup', section: 'Sauce' }
		],
		stepSections: ['Cheese Mixture', 'Sauce']
	};
	editorSsr.sandbox.__onEditorConflictSsr = (api: any) => {
		api.setPrepTime(15);
		api.setCookTime(25);
		api.setConflicts([
			{ field: 'prepTime', label: 'Prep time', draft: 15, household: 20 },
			{ field: 'cookTime', label: 'Cook time', draft: 25, household: 35 },
			{
				field: 'ingredients',
				label: 'Ingredients',
				draft: conflictBase.ingredients,
				household: conflictLive.ingredients
			},
			{
				field: 'stepSections',
				label: 'Step sections',
				draft: conflictBase.stepSections,
				household: conflictLive.stepSections
			}
		]);
	};
	const editorConflictHtml = render(editorSsr.exports.default, {
		props: {
			recipe: conflictBase,
			liveRecipe: conflictLive,
			mode: 'edit',
			canUploadCover: false,
			cancel: () => {},
			save: () => {}
		}
	}).body;
	const editorConflictTags = assertValidRenderedAccessibility(
		editorConflictHtml,
		'RecipeEditor conflicts and Total time helper'
	);
	assert.match(editorConflictHtml, /Total time \(minutes\)/);
	assert.doesNotMatch(editorConflictHtml, />Time \(minutes\)</);
	assert.match(editorConflictHtml, /Auto-synced to 15 min prep \+ 25 min cook/);
	assert.equal(
		getTagById(editorConflictTags, 'editor-time')?.attrs['aria-describedby'],
		'editor-time-help'
	);
	assert.match(editorConflictHtml, /Your draft: 15 min/);
	assert.match(editorConflictHtml, /Household: 20 min/);
	assert.match(editorConflictHtml, /Your draft: 25 min/);
	assert.match(editorConflictHtml, /Household: 35 min/);
	assert.match(
		editorConflictHtml,
		/Your draft: \[Filling\] 15 oz ricotta cheese \(drained\); \[Sauce\] 2 cup marinara sauce/
	);
	assert.match(
		editorConflictHtml,
		/Household: \[Cheese\] 15 oz ricotta cheese \(whole milk\); \[Sauce\] 2 cup marinara sauce/
	);
	assert.match(editorConflictHtml, /Your draft: \[Filling\] Whisk ricotta until smooth\./);
	assert.match(editorConflictHtml, /Household: \[Cheese Mixture\] Whisk ricotta until smooth\./);

	// 3. Reactive client check for RecipeEditor and RecipeImport auto-sync (15+25 -> 40 and 5+10 -> 15 instead of 30)
	const hookedEditorClient = injectScriptHook(
		rawEditor,
		`(globalThis as any).__onEditorTimeSyncInit?.({
			get draft() { return draft; },
			get totalTimeHelp() { return formatAutoSyncedTotalTimeHelp(draft, hasCustomHigherTotal); },
			setPrepTime,
			setCookTime,
			setTotalTime
		});`
	);
	const editorClientJs = compileSvelteClientScript(
		hookedEditorClient,
		'src/lib/components/RecipeEditor.svelte'
	);
	const clientAllowlist = createPageModulePreset({
		'#lib/identity-headers.ts': identityHeadersMod,
		'./FormField.svelte': noopComponentModule,
		'./StatusRegion.svelte': noopComponentModule,
		'#lib/motion.ts': { ...defaultMotionStub, prefersReducedMotion: () => true }
	});
	const clientGlobals: Record<string, unknown> = {
		Date,
		Intl,
		Map,
		Set,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		Error,
		RangeError,
		Promise,
		URL,
		crypto,
		console,
		setTimeout,
		clearTimeout
	};
	let editorSyncApi: any;
	const EditorSyncClient = loadSvelteClientComponent(editorClientJs, {
		label: 'src/lib/components/RecipeEditor.svelte',
		allowlist: clientAllowlist,
		globals: {
			...clientGlobals,
			__onEditorTimeSyncInit: (api: any) => {
				editorSyncApi = api;
			}
		}
	});
	const disposeEditorSync = svelteClient.effect_root(() => {
		EditorSyncClient(
			{},
			{
				recipe: collectionMod.createBlankRecipe('new-blank-1'),
				mode: 'create',
				canUploadCover: false,
				cancel: () => {},
				save: () => {}
			}
		);
	});
	try {
		assert.equal(editorSyncApi.draft.time, 30);
		editorSyncApi.setPrepTime(15);
		editorSyncApi.setCookTime(25);
		await svelteClient.tick();
		assert.equal(editorSyncApi.draft.time, 40);
		assert.equal(editorSyncApi.totalTimeHelp, 'Auto-synced to 15 min prep + 25 min cook');

		// Fresh new recipe: typing 5 and 10 updates Total time (minutes) to 15 instead of staying at 30
		editorSyncApi.setPrepTime(undefined);
		editorSyncApi.setCookTime(undefined);
		assert.equal(editorSyncApi.draft.time, 30);
		editorSyncApi.setPrepTime(5);
		editorSyncApi.setCookTime(10);
		await svelteClient.tick();
		assert.equal(editorSyncApi.draft.time, 15);
		assert.equal(editorSyncApi.totalTimeHelp, 'Auto-synced to 5 min prep + 10 min cook');

		// Manual higher total for resting time is preserved
		editorSyncApi.setTotalTime(65);
		await svelteClient.tick();
		assert.equal(editorSyncApi.totalTimeHelp, '');
		editorSyncApi.setPrepTime(10);
		await svelteClient.tick();
		assert.equal(editorSyncApi.draft.time, 65);
	} finally {
		disposeEditorSync();
	}

	// RecipeImport reactive auto-sync + SSR label check
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const hookedImportSsr = injectScriptHook(
		rawImport,
		`(globalThis as any).__onImportTimeSsr?.({ setPrepTime, setCookTime });`
	);
	const importSsr = compileServerModule('src/lib/components/RecipeImport.svelte', hookedImportSsr, {
		'./FormField.svelte': formFieldMod
	});
	importSsr.sandbox.__onImportTimeSsr = (api: any) => {
		api.setPrepTime(5);
		api.setCookTime(10);
	};
	const importTimeSession = {
		...importSsr.exports.emptyImportSession(),
		draft: collectionMod.createBlankRecipe('import-blank-1'),
		reviewingDraft: true
	};
	const importHtml = render(importSsr.exports.default, {
		props: {
			session: importTimeSession,
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		}
	}).body;
	const importTags = assertValidRenderedAccessibility(
		importHtml,
		'RecipeImport Total time auto-sync'
	);
	assert.equal(importTimeSession.draft.time, 15);
	assert.match(importHtml, /Total time \(minutes\)/);
	assert.doesNotMatch(importHtml, />Time \(minutes\)</);
	assert.match(importHtml, /Auto-synced to 5 min prep \+ 10 min cook/);
	assert.equal(
		getTagById(importTags, 'import-time')?.attrs['aria-describedby'],
		'import-time-help'
	);
});

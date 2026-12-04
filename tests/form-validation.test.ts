import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import { COVER_PATH } from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import { createInitialState } from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import {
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
	validatePantryInput,
	validatePassword,
	validatePlannedServings,
	validateRecipeDraftFields,
	validateRecipeLink,
	validateRegistrationName,
	validateThinkingBudget
} from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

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

	assert.equal(validatePlannedServings(1), '');
	assert.equal(validatePlannedServings(24), '');
	assert.equal(validatePlannedServings(10_000), '');
	assert.match(validatePlannedServings(0), /1 to 10,000/);
	assert.match(validatePlannedServings(10_001), /1 to 10,000/);
	assert.match(validatePlannedServings(2.5), /1 to 10,000/);
	assert.match(validatePlannedServings(null), /1 to 10,000/);

	assert.equal(validateLeftoverServings(0, 4), '');
	assert.equal(validateLeftoverServings(4, 4), '');
	assert.match(validateLeftoverServings(-1, 4), /0 to 4/);
	assert.match(validateLeftoverServings(5, 4), /0 to 4/);
	assert.match(validateLeftoverServings(1.5, 4), /0 to 4/);

	assert.equal(validateRecipeLink(''), '');
	assert.equal(validateRecipeLink('https://example.com/recipe'), '');
	assert.equal(validateRecipeLink('https://example.com:443/recipe'), '');
	assert.equal(validateRecipeLink('https://93.184.216.34/recipe'), '');
	assert.equal(validateRecipeLink('https://[2606:4700:4700::1111]/recipe'), '');
	assert.match(validateRecipeLink('http://example.com/recipe'), /HTTPS/i);
	assert.match(validateRecipeLink('ftp://example.com/recipe'), /https:\/\//);
	assert.match(validateRecipeLink('not-a-link'), /https:\/\//);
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
	assert.match(validateRecipeLink(`https://example.com/${'a'.repeat(2040)}`), /2,048 characters/);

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
	assert.equal(validatePantryInput('0 g flour, [Produce], 2 eggs []'), '');
	assert.match(validatePantryInput(' , \n ; '), /at least one ingredient/);
	assert.match(validatePantryInput(`${' '.repeat(20_000)}2 eggs`), /at least one ingredient/);
	assert.match(validatePantryInput('0 g flour'), /quantity above zero/);
	assert.match(validatePantryInput('[Produce], [], 1/0 cup milk'), /quantity above zero/);
	assert.match(validatePantryInput('[,]'), /quantity above zero/);

	// Worst-case 20,000-char bracketed delimiter inputs stay linear (< 50 ms)
	const bracketedBulk = '2 cups rolled oats [Pantry, Grains]\n'.repeat(600).slice(0, 20_000);
	const delimiterBeforeClose = `${','.repeat(19_999)}]`;
	const bracketOnlyDelimiters = `[Produce${','.repeat(19_990)}]`;
	const invalidThenBracketOnly = `0 g flour, [Dairy${';'.repeat(19_975)}]`;
	const perfStart = performance.now();
	assert.equal(validatePantryInput(bracketedBulk), '');
	assert.equal(validatePantryInput(delimiterBeforeClose), '');
	assert.match(validatePantryInput(bracketOnlyDelimiters), /quantity above zero/);
	assert.match(validatePantryInput(invalidThenBracketOnly), /quantity above zero/);
	const perfElapsedMs = performance.now() - perfStart;
	assert.ok(
		perfElapsedMs < 50,
		`expected 20k-char bracketed pantry validations under 50ms, got ${perfElapsedMs.toFixed(2)}ms`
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
	assert.equal(result.hasNutritionErrors, true);
	assert.match(result.title, /recipe title/);
	assert.match(result.time, /cooking time/);
	assert.match(result.servings, /servings/);
	assert.match(result.image, /HTTPS image URL/);
	assert.match(result.tags, /30 tags/);
	assert.match(result.ingredients[0].name ?? '', /ingredient 1/i);
	assert.match(result.ingredients[0].quantity ?? '', /ingredient 1/i);
	assert.match(result.ingredients[0].unit ?? '', /ingredient 1/i);
	assert.match(result.steps[0], /step 1/i);
	assert.match(result.nutrition.calories ?? '', /calories/i);
	assert.match(result.nutrition.sodium ?? '', /sodium/i);
	assert.equal(result.nutrition.protein, undefined);
	assert.match(result.summary, /^Fix \d+ fields before saving:/);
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
});

// --- SSR compilation & DOM/ARIA resolution helpers ---

const noopComponent = Object.assign(() => {}, {
	__esModule: true,
	default: () => {}
});
const iconProxy = new Proxy({}, { get: () => noopComponent });

function injectScriptHook(svelteSource: string, hookCode: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts">');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script>');
	return svelteSource.slice(0, instanceEnd) + `\n${hookCode}\n` + svelteSource.slice(instanceEnd);
}

function compileServerModule(
	filename: string,
	source: string,
	extraModules: Record<string, unknown> = {}
): Record<string, any> {
	const compiled = compile(source, { filename, generate: 'server' }).js.code;
	const cjs = ts.transpileModule(compiled, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'./ToggleButton.svelte': noopComponent,
		'./StatusRegion.svelte': noopComponent,
		'#lib/components/ToggleButton.svelte': noopComponent,
		'#lib/components/DisclosureButton.svelte': noopComponent,
		'#lib/components/StatusRegion.svelte': noopComponent,
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/search-picker.ts': searchPickerMod,
		'#lib/status.ts': statusMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/client-sync.ts': syncMod,
		...extraModules
	};
	const exports: Record<string, any> = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected module import ${id} while compiling ${filename}`);
		},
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
	};
	sandbox.globalThis = sandbox;
	runInNewContext(cjs, sandbox);
	return { exports, sandbox };
}

function makeMemoryStorage() {
	const store = new Map<string, string>();
	return new Proxy(store, {
		get(target, prop) {
			if (prop === 'getItem') return (key: string) => target.get(key) ?? null;
			if (prop === 'setItem') return (key: string, value: string) => void target.set(key, value);
			if (prop === 'removeItem') return (key: string) => void target.delete(key);
			if (prop === 'clear') return () => target.clear();
			if (typeof prop === 'string') return target.get(prop);
			return undefined;
		},
		ownKeys(target) {
			return [...target.keys()];
		},
		getOwnPropertyDescriptor(target, prop) {
			if (typeof prop === 'string' && target.has(prop)) {
				return { enumerable: true, configurable: true, value: target.get(prop) };
			}
			return undefined;
		}
	});
}

type ParsedTag = {
	tag: string;
	attrs: Record<string, string>;
};

type HtmlToken =
	| { kind: 'open'; tag: string; attrs: Record<string, string>; selfClosing: boolean }
	| { kind: 'close'; tag: string }
	| { kind: 'text'; text: string };

const VOID_HTML_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'source']);

function isAsciiAlpha(ch: string | undefined): boolean {
	if (!ch) return false;
	const code = ch.charCodeAt(0);
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(ch: string | undefined): boolean {
	if (!ch) return false;
	if (isAsciiAlpha(ch)) return true;
	const code = ch.charCodeAt(0);
	return (code >= 48 && code <= 57) || ch === '-';
}

function isWhitespaceChar(ch: string | undefined): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function tokenizeHtml(html: string): HtmlToken[] {
	const tokens: HtmlToken[] = [];
	let i = 0;
	while (i < html.length) {
		if (html.startsWith('<!--', i)) {
			const endComment = html.indexOf('-->', i + 4);
			i = endComment === -1 ? html.length : endComment + 3;
			continue;
		}
		if (html[i] === '<') {
			if (html[i + 1] === '/' && isAsciiAlpha(html[i + 2])) {
				const closeGt = html.indexOf('>', i + 2);
				if (closeGt === -1) break;
				const closeName = html
					.slice(i + 2, closeGt)
					.trim()
					.toLowerCase();
				tokens.push({ kind: 'close', tag: closeName });
				i = closeGt + 1;
				continue;
			}
			if (isAsciiAlpha(html[i + 1])) {
				let cursor = i + 1;
				while (cursor < html.length && isTagNameChar(html[cursor])) cursor += 1;
				const tag = html.slice(i + 1, cursor).toLowerCase();
				const attrs: Record<string, string> = {};
				let selfClosing = false;
				while (cursor < html.length) {
					while (cursor < html.length && isWhitespaceChar(html[cursor])) cursor += 1;
					if (cursor >= html.length) break;
					if (html[cursor] === '>') {
						cursor += 1;
						break;
					}
					if (html[cursor] === '/' && html[cursor + 1] === '>') {
						selfClosing = true;
						cursor += 2;
						break;
					}
					const nameStart = cursor;
					while (
						cursor < html.length &&
						!isWhitespaceChar(html[cursor]) &&
						html[cursor] !== '=' &&
						html[cursor] !== '>' &&
						html[cursor] !== '/'
					) {
						cursor += 1;
					}
					if (cursor === nameStart) {
						cursor += 1;
						continue;
					}
					const attrName = html.slice(nameStart, cursor).toLowerCase();
					while (cursor < html.length && isWhitespaceChar(html[cursor])) cursor += 1;
					let attrValue = '';
					if (html[cursor] === '=') {
						cursor += 1;
						while (cursor < html.length && isWhitespaceChar(html[cursor])) cursor += 1;
						const quote = html[cursor];
						if (quote === '"' || quote === "'") {
							cursor += 1;
							const valStart = cursor;
							const closeQuote = html.indexOf(quote, cursor);
							if (closeQuote === -1) {
								attrValue = html.slice(valStart);
								cursor = html.length;
							} else {
								attrValue = html.slice(valStart, closeQuote);
								cursor = closeQuote + 1;
							}
						} else {
							const valStart = cursor;
							while (
								cursor < html.length &&
								!isWhitespaceChar(html[cursor]) &&
								html[cursor] !== '>'
							) {
								cursor += 1;
							}
							attrValue = html.slice(valStart, cursor);
						}
					}
					attrs[attrName] = attrValue;
				}
				tokens.push({ kind: 'open', tag, attrs, selfClosing });
				i = cursor;
				continue;
			}
			tokens.push({ kind: 'text', text: '<' });
			i += 1;
			continue;
		}
		const nextLt = html.indexOf('<', i);
		const end = nextLt === -1 ? html.length : nextLt;
		tokens.push({ kind: 'text', text: html.slice(i, end) });
		i = end;
	}
	return tokens;
}

function parseOpeningTags(html: string): ParsedTag[] {
	const tags: ParsedTag[] = [];
	for (const token of tokenizeHtml(html)) {
		if (token.kind === 'open') {
			tags.push({ tag: token.tag, attrs: token.attrs });
		}
	}
	return tags;
}

function findElementTextById(html: string, targetId: string): string | null {
	const tokens = tokenizeHtml(html);
	const startIdx = tokens.findIndex(
		(token) => token.kind === 'open' && token.attrs.id === targetId
	);
	if (startIdx === -1) return null;
	const openToken = tokens[startIdx];
	if (openToken.kind !== 'open') return null;
	if (openToken.selfClosing || VOID_HTML_TAGS.has(openToken.tag)) return '';

	let depth = 1;
	const chunks: string[] = [];
	for (let idx = startIdx + 1; idx < tokens.length; idx += 1) {
		const token = tokens[idx];
		if (token.kind === 'open') {
			if (!token.selfClosing && !VOID_HTML_TAGS.has(token.tag) && token.tag === openToken.tag) {
				depth += 1;
			}
		} else if (token.kind === 'close') {
			if (token.tag === openToken.tag) {
				depth -= 1;
				if (depth === 0) {
					return chunks.join(' ').replace(/\s+/g, ' ').trim();
				}
			}
		} else {
			chunks.push(token.text);
		}
	}
	return null;
}

function getTagById(tags: ParsedTag[], id: string): ParsedTag | undefined {
	return tags.find((entry) => entry.attrs.id === id);
}

function assertValidRenderedAccessibility(html: string, contextLabel: string): ParsedTag[] {
	const tags = parseOpeningTags(html);
	const ids = new Set<string>();
	for (const entry of tags) {
		if ('id' in entry.attrs) {
			assert.notEqual(entry.attrs.id.trim(), '', `${contextLabel}: encountered empty id attribute`);
			assert.equal(
				ids.has(entry.attrs.id),
				false,
				`${contextLabel}: duplicate id="${entry.attrs.id}" in rendered HTML`
			);
			ids.add(entry.attrs.id);
		}
	}

	const controlTags = new Set(['input', 'select', 'textarea']);
	for (const entry of tags) {
		if (entry.tag === 'label' && entry.attrs.for) {
			const target = getTagById(tags, entry.attrs.for);
			assert.ok(
				target && controlTags.has(target.tag),
				`${contextLabel}: <label for="${entry.attrs.for}"> did not resolve to a rendered form control`
			);
		}
		if ('aria-describedby' in entry.attrs) {
			const tokens = entry.attrs['aria-describedby'].trim().split(/\s+/).filter(Boolean);
			assert.ok(
				tokens.length > 0,
				`${contextLabel}: empty aria-describedby on <${entry.tag} id="${entry.attrs.id ?? ''}">`
			);
			for (const token of tokens) {
				assert.ok(
					ids.has(token),
					`${contextLabel}: aria-describedby token "${token}" on <${entry.tag} id="${entry.attrs.id ?? ''}"> did not resolve to any rendered id`
				);
				const text = findElementTextById(html, token);
				assert.ok(
					text !== null && text.length > 0,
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

const hostAIDefaultSsrMod = compileServerModule(
	'src/lib/components/HostAIDefault.svelte',
	readFileSync('src/lib/components/HostAIDefault.svelte', 'utf8'),
	{ './FormField.svelte': formFieldMod }
).exports;

const rawAIConnectionSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');
const hookedAIConnectionSource = injectScriptHook(
	rawAIConnectionSource,
	`(globalThis as any).__onAIConnectionInit?.({ togglePersonalOverride });`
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
			markDraftInvalid() { draftSubmitted = true; }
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
	assert.equal(getTagById(importCaptureTags, 'import-link-help'), undefined);
	assert.equal(
		getTagById(importCaptureTags, 'import-recipe-url')?.attrs['aria-describedby'],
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

	importCompiled.sandbox.__onImportInit = (api: { markDraftInvalid: () => void }) =>
		api.markDraftInvalid();
	const importDraftHtml = render(importCompiled.exports.default, {
		props: {
			session: {
				...importCompiled.exports.emptyImportSession(),
				draft: structuredClone(brokenRecipe),
				reviewingDraft: true
			},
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
			`if (label === 'Model') open = true;`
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
		get pantryFieldError() { return pantryFieldError; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		clearDialogError,
		addIngredients,
		dateKey,
		planRecipe,
		editPlannedMeal,
		authenticate,
		recover,
		openOnboarding,
		openGenerate,
		finishOnboarding,
		openRecipeCookDialog,
		get generateMaxTime() { return generateMaxTime; },
		set generateMaxTime(value: number) { generateMaxTime = value as any; },
		get generateDiet() { return generateDiet; },
		set generateDiet(value: string) { generateDiet = value as any; },
		get generateAllergies() { return generateAllergies; },
		set generateAllergies(value: string) { generateAllergies = value; }
	});
`;

const hookedPageSource = injectScriptHook(rawPageSource, pageHookCode);
const pageSsrCompiled = compileServerModule('src/routes/+page.svelte', hookedPageSource, {
	...dialogPrimitivesMap,
	'#lib/components/FormField.svelte': formFieldMod,
	'#lib/components/ToggleButton.svelte': noopComponent,
	'#lib/components/DisclosureButton.svelte': noopComponent,
	'#lib/components/RecipeDetail.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/SyncStatus.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/AIConnection.svelte': aiConnectionSsrMod,
	'#lib/components/VoiceSettings.svelte': voiceSettingsSsrMod,
	'#lib/components/RecipeImport.svelte': {
		default: noopComponent,
		emptyImportSession: importSessionMod.emptyImportSession
	}
});

type PageFormApi = {
	kitchen: AppState;
	user: User | null;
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
	readonly pantryFieldError: string;
	readonly toast: string;
	clearDialogError: () => void;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	dateKey: (date: Date) => string;
	planRecipe: (recipe: Recipe, servings?: number, initialDate?: string) => void;
	editPlannedMeal: (meal: AppState['meals'][number]) => void;
	authenticate: (event: SubmitEvent) => Promise<void>;
	recover: (event: SubmitEvent) => Promise<void>;
	openOnboarding: () => void;
	openGenerate: () => void;
	finishOnboarding: (event: SubmitEvent) => void;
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
		api.leftoverServings = meal.servings + 2;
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
	assert.match(
		findElementTextById(stalePlanCookHtml, 'cook-todays-plan-error') ?? '',
		/already marked cooked/i
	);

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

	const cliRecoverHtml = renderPageModal((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: false };
		api.modal = 'recover';
		api.email = 'cook@example.com';
	});
	const cliRecoverTags = assertValidRenderedAccessibility(cliRecoverHtml, '+page recover cli');
	assert.equal(getTagById(cliRecoverTags, 'cli-recover-email')?.attrs['aria-invalid'], 'false');
	assert.match(
		cliRecoverHtml,
		/npm run auth:reset-password -- --email cook@example\.com --password-stdin/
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
		/npm run auth:reset-password -- --email you@example\.com --password-stdin/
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
	const scriptEnd =
		hookedPageSource.indexOf('</script>', hookedPageSource.indexOf('<script lang="ts">')) +
		'</script>'.length;
	const clientScriptJs = ts.transpileModule(
		compile(hookedPageSource.slice(0, scriptEnd), {
			filename: 'src/routes/+page.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const authCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
	let focusedInvalidCount = 0;

	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': { default: noopComponent },
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ModalDialog.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/MobileDrawer.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/StatusRegion.svelte': { default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const exports: { default?: any } = {};
	let api!: PageFormApi;
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected module ${id}`);
		},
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
			if (url === '/api/auth' && init?.method === 'POST') {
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
		}
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPageFormInit = (captured: PageFormApi) => {
		api = captured;
	};
	runInNewContext(clientScriptJs, sandbox);

	const dispose = svelteClient.effect_root(() => {
		exports.default(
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
		assert.equal(
			findElementTextById(serverLoginErrorHtml, 'auth-form-error'),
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
	const scriptEnd =
		hookedPageSource.indexOf('</script>', hookedPageSource.indexOf('<script lang="ts">')) +
		'</script>'.length;
	const clientScriptJs = ts.transpileModule(
		compile(hookedPageSource.slice(0, scriptEnd), {
			filename: 'src/routes/+page.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	let serverAuthResponse = { status: 409, error: 'An account with this email already exists.' };
	const focusedIds: string[] = [];

	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': { default: noopComponent },
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ModalDialog.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/MobileDrawer.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const exports: { default?: any } = {};
	let api!: PageFormApi;
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected module ${id}`);
		},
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
			if (url === '/api/auth' && init?.method === 'POST') {
				return new Response(JSON.stringify({ error: serverAuthResponse.error }), {
					status: serverAuthResponse.status,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPageFormInit = (captured: PageFormApi) => {
		api = captured;
	};
	runInNewContext(clientScriptJs, sandbox);

	const dispose = svelteClient.effect_root(() => {
		exports.default({}, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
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
	const aiScriptEnd =
		hookedAi.indexOf('</script>', hookedAi.indexOf('<script lang="ts">')) + '</script>'.length;
	const aiClientJs = ts.transpileModule(
		compile(hookedAi.slice(0, aiScriptEnd), {
			filename: 'src/lib/components/AIConnection.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const aiExports: { default?: any } = {};
	let aiApi!: {
		readonly budgetDraft: string;
		readonly budgetError: string;
		readonly budgetInvalid: boolean;
		handleBudgetInput: (event: Event) => void;
	};
	const aiModMap: Record<string, unknown> = {
		svelte,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/motion.ts': { revealMotion: () => ({}) },
		'./FormField.svelte': { __esModule: true, default: noopComponent },
		'./HostAIDefault.svelte': { __esModule: true, default: noopComponent },
		'./SearchPicker.svelte': { __esModule: true, default: noopComponent }
	};
	const aiSandbox: Record<string, unknown> = {
		exports: aiExports,
		require: (id: string) => {
			if (id in aiModMap) return aiModMap[id];
			throw new Error(`Unexpected module ${id}`);
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		Error,
		console
	};
	aiSandbox.globalThis = aiSandbox;
	aiSandbox.__onAiInit = (captured: typeof aiApi) => {
		aiApi = captured;
	};
	runInNewContext(aiClientJs, aiSandbox);

	const prefs = svelteClient
		? structuredClone(createInitialState().preferences)
		: createInitialState().preferences;
	prefs.provider = 'anthropic';
	prefs.model = 'claude-sonnet-4-5';
	prefs.reasoning = { enabled: true, budgetTokens: 2048 };

	const disposeAi = svelteClient.effect_root(() => {
		aiExports.default(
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
	const importInstanceStart = hookedImport.indexOf('<script lang="ts">');
	const importModuleStart = hookedImport.indexOf('<script module lang="ts">');
	const importScriptEnd =
		hookedImport.indexOf('</script>', Math.max(importInstanceStart, importModuleStart)) +
		'</script>'.length;
	const importClientJs = ts.transpileModule(
		compile(hookedImport.slice(0, importScriptEnd), {
			filename: 'src/lib/components/RecipeImport.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const importExports: { default?: any } = {};
	let importApi!: {
		error: string;
		readonly urlError: string;
		readonly showLinkFallbackHelp: boolean;
		setCaptureFormEl: (el: HTMLFormElement) => void;
		onUrlInput: () => void;
		drop: (event: DragEvent) => void;
	};
	const importModMap: Record<string, unknown> = {
		svelte: { ...svelte, onDestroy: () => {} },
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'@lucide/svelte': iconProxy,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/motion.ts': { revealMotion: () => ({}) },
		'./FormField.svelte': { default: noopComponent }
	};
	const importSandbox: Record<string, unknown> = {
		exports: importExports,
		require: (id: string) => {
			if (id in importModMap) return importModMap[id];
			throw new Error(`Unexpected module ${id}`);
		},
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
		console
	};
	importSandbox.globalThis = importSandbox;
	importSandbox.__onImportReactiveInit = (captured: typeof importApi) => {
		importApi = captured;
	};
	runInNewContext(importClientJs, importSandbox);

	const session = importSessionMod.emptyImportSession();
	const disposeImport = svelteClient.effect_root(() => {
		importExports.default(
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

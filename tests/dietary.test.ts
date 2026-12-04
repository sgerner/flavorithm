import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import * as dietaryMod from '../src/lib/dietary.ts';
import {
	DIETARY_STYLE_OPTIONS,
	isStandardDietaryStyle,
	normalizeDietaryStyle
} from '../src/lib/dietary.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as Record<string, unknown>;
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

function compileSsrComponent(
	filename: string,
	source: string,
	modMap: Record<string, unknown>,
	extraGlobals: Record<string, unknown> = {}
) {
	const compiled = compile(source, { filename, generate: 'server' });
	assert.equal(
		compiled.warnings.length,
		0,
		`expected 0 Svelte compiler warnings for ${filename}, got: ${JSON.stringify(compiled.warnings)}`
	);
	const cjs = ts.transpileModule(compiled.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
	const exports: { default?: any } = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected SSR module ${id}`);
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
		localStorage: {
			getItem: () => null,
			setItem: () => {},
			removeItem: () => {},
			clear: () => {}
		},
		window: { location: { assign: () => {}, reload: () => {} } },
		navigator: { onLine: true },
		...extraGlobals
	};
	sandbox.globalThis = sandbox;
	runInNewContext(cjs, sandbox);
	return { Component: exports.default, sandbox };
}

function parseSelectOptions(
	selectMarkup: string
): Array<{ value: string; label: string; selected: boolean }> {
	const options: Array<{ value: string; label: string; selected: boolean }> = [];
	const optionRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
	let match: RegExpExecArray | null;
	while ((match = optionRegex.exec(selectMarkup)) !== null) {
		const attrs = match[1] ?? '';
		const label = (match[2] ?? '').trim();
		const valueMatch = /\bvalue="([^"]*)"/i.exec(attrs);
		const value = valueMatch ? valueMatch[1] : label;
		const selected = /\bselected\b/i.test(attrs);
		options.push({ value, label, selected });
	}
	return options;
}

function extractSelectById(html: string, id: string): string {
	const pattern = new RegExp(`<select\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?<\\/select>`, 'i');
	const match = pattern.exec(html);
	assert.ok(match, `expected <select id="${id}"> in rendered markup`);
	return match[0];
}

test('DIETARY_STYLE_OPTIONS and normalizeDietaryStyle canonicalize legacy labels and preserve custom Basil strings', () => {
	assert.deepEqual(
		DIETARY_STYLE_OPTIONS.map((item) => item.value),
		['none', 'vegetarian', 'vegan', 'pescatarian', 'gluten-free', 'dairy-free', 'low-carb']
	);
	for (const option of DIETARY_STYLE_OPTIONS) {
		assert.equal(isStandardDietaryStyle(option.value), true);
		assert.equal(normalizeDietaryStyle(option.value), option.value);
		assert.equal(normalizeDietaryStyle(option.label), option.value);
	}
	assert.equal(normalizeDietaryStyle('Vegetarian'), 'vegetarian');
	assert.equal(normalizeDietaryStyle('Dairy-free'), 'dairy-free');
	assert.equal(normalizeDietaryStyle('dairy free'), 'dairy-free');
	assert.equal(normalizeDietaryStyle('Low-carb'), 'low-carb');
	assert.equal(normalizeDietaryStyle('low carb'), 'low-carb');
	assert.equal(normalizeDietaryStyle('Gluten free'), 'gluten-free');
	assert.equal(normalizeDietaryStyle('A bit of everything'), 'none');
	assert.equal(normalizeDietaryStyle(''), 'none');
	assert.equal(normalizeDietaryStyle('   '), 'none');
	assert.equal(normalizeDietaryStyle(null), 'none');
	assert.equal(normalizeDietaryStyle('Mediterranean'), 'Mediterranean');
	assert.equal(isStandardDietaryStyle('Mediterranean'), false);
	for (const protoKey of ['__proto__', 'constructor', 'toString']) {
		const normalized = normalizeDietaryStyle(protoKey);
		assert.equal(typeof normalized, 'string');
		assert.equal(normalized, protoKey);
	}
});

test('DietaryStyleSelect renders native <select>/<option> markup across onboarding and generate with selectedIndex >= 0 for all 7 standard options and custom Basil diets', () => {
	const baseModMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/dietary.ts': dietaryMod,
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
		'#lib/ai-continuation.ts': aiContinuationMod,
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
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/components/RecipeImport.svelte': {
			__esModule: true,
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const { Component: DietarySelectServer } = compileSsrComponent(
		'src/lib/components/DietaryStyleSelect.svelte',
		readFileSync('src/lib/components/DietaryStyleSelect.svelte', 'utf8'),
		baseModMap
	);
	const { Component: FormFieldServer } = compileSsrComponent(
		'src/lib/components/FormField.svelte',
		readFileSync('src/lib/components/FormField.svelte', 'utf8'),
		baseModMap
	);
	const { Component: DialogCloseButtonServer } = compileSsrComponent(
		'src/lib/components/DialogCloseButton.svelte',
		readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8'),
		baseModMap
	);
	baseModMap['#lib/components/DialogCloseButton.svelte'] = {
		__esModule: true,
		default: DialogCloseButtonServer
	};
	const { Component: ModalDialogServer } = compileSsrComponent(
		'src/lib/components/ModalDialog.svelte',
		readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
		baseModMap
	);

	// Verify zero custom ARIA combobox overrides on DietaryStyleSelect
	const standaloneMarkup = render(DietarySelectServer, {
		props: { id: 'test-diet', value: 'dairy-free' }
	}).body;
	assert.equal(/role="combobox"|role="listbox"/i.test(standaloneMarkup), false);

	const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	const instanceStart = rawPageSource.indexOf('<script lang="ts">');
	const instanceEnd = rawPageSource.indexOf('</script>', instanceStart);
	const hookedPageSource =
		rawPageSource.slice(0, instanceEnd) +
		`
	(globalThis as any).__onDietaryPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		openOnboarding,
		openGenerate
	});
` +
		rawPageSource.slice(instanceEnd);

	const pageCompiled = compileSsrComponent('src/routes/+page.svelte', hookedPageSource, {
		...baseModMap,
		'#lib/components/ModalDialog.svelte': {
			__esModule: true,
			default: ModalDialogServer
		},
		'#lib/components/DietaryStyleSelect.svelte': {
			__esModule: true,
			default: DietarySelectServer
		},
		'#lib/components/FormField.svelte': {
			__esModule: true,
			default: FormFieldServer
		}
	});

	type PageDietHarness = {
		kitchen: AppState;
		openOnboarding: () => void;
		openGenerate: () => void;
	};

	const renderModal = (setup: (api: PageDietHarness) => void) => {
		pageCompiled.sandbox.__onDietaryPageInit = setup;
		return render(pageCompiled.Component, {
			props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
		}).body;
	};

	// Every standard dietary option + legacy capitalized forms + custom Basil value has a matching option (selectedIndex >= 0) across both dialogs
	const testValues: Array<{ input: string; expectedValue: string; expectedCount: number }> = [
		...DIETARY_STYLE_OPTIONS.map((opt) => ({
			input: opt.value,
			expectedValue: opt.value,
			expectedCount: 7
		})),
		{ input: 'Vegetarian', expectedValue: 'vegetarian', expectedCount: 7 },
		{ input: 'Dairy-free', expectedValue: 'dairy-free', expectedCount: 7 },
		{ input: 'Low-carb', expectedValue: 'low-carb', expectedCount: 7 },
		{ input: '', expectedValue: 'none', expectedCount: 7 },
		{ input: 'Mediterranean', expectedValue: 'Mediterranean', expectedCount: 8 }
	];

	for (const { input, expectedValue, expectedCount } of testValues) {
		const onboardingHtml = renderModal((api) => {
			api.kitchen.preferences.diet = input;
			api.openOnboarding();
		});
		const onboardingOptions = parseSelectOptions(
			extractSelectById(onboardingHtml, 'onboarding-diet')
		);
		assert.equal(onboardingOptions.length, expectedCount);
		const onboardingSelectedIndex = onboardingOptions.findIndex(
			(opt) => opt.value === expectedValue
		);
		assert.ok(
			onboardingSelectedIndex >= 0,
			`expected onboarding-diet to contain option "${expectedValue}"`
		);
		assert.equal(onboardingOptions[onboardingSelectedIndex]?.selected, true);

		const generateHtml = renderModal((api) => {
			api.kitchen.preferences.diet = input;
			api.openGenerate();
		});
		const generateOptions = parseSelectOptions(extractSelectById(generateHtml, 'generate-diet'));
		assert.equal(generateOptions.length, expectedCount);
		const generateSelectedIndex = generateOptions.findIndex((opt) => opt.value === expectedValue);
		assert.ok(
			generateSelectedIndex >= 0,
			`expected generate-diet to contain option "${expectedValue}"`
		);
		assert.equal(generateOptions[generateSelectedIndex]?.selected, true);
	}
});

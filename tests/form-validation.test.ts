import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import {
	applyOnboardingPreferences,
	runAddIngredientsWorkflow,
	runAddPlannedMealWorkflow,
	runLocalAuthenticateWorkflow,
	runMarkMealCookedWorkflow,
	runSaveMealChangesWorkflow
} from '../src/lib/client-workflows.ts';
import { COVER_PATH } from '../src/lib/cover-upload.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { normalizeName } from '../src/lib/domain.ts';
import {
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
	validateRegistrationName
} from '../src/lib/form-validation.ts';
import { emptyImportSession } from '../src/lib/import-session.ts';
import type { AppState, User } from '../src/lib/types.ts';
import {
	assertValidRenderedAccessibility,
	compileInlineServerComponent,
	findElementTextById,
	getTagById,
	loadServerComponent,
	mountReactiveScript,
	renderComponent
} from './helpers/svelte-harness.ts';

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

test('meal, leftover, pantry, invite, and auth validators enforce exact bounds', () => {
	assert.equal(validateMealDate('2026-11-22'), '');
	assert.match(validateMealDate(''), /Choose a date/);
	assert.match(validateMealDate('not-a-date'), /Choose a date/);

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
	assert.equal(validateRecipeLink('http://example.com/recipe'), '');
	assert.match(validateRecipeLink('ftp://example.com/recipe'), /http:\/\/ or https:\/\//);
	assert.match(validateRecipeLink('not-a-link'), /http:\/\/ or https:\/\//);

	assert.equal(validateRegistrationName('Ada Lovelace'), '');
	assert.match(validateRegistrationName('A'), /2 to 80/);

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
	const base = structuredClone(createInitialState().recipes[0]!);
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
	assert.match(result.ingredients[0]!.name ?? '', /ingredient 1/i);
	assert.match(result.ingredients[0]!.quantity ?? '', /ingredient 1/i);
	assert.match(result.ingredients[0]!.unit ?? '', /ingredient 1/i);
	assert.match(result.steps[0]!, /step 1/i);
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

test('rendered detail, editor, import, voice, and AI connection components resolve every aria-describedby and label[for] without duplicate IDs', () => {
	const sampleRecipe = structuredClone(createInitialState().recipes[0]!);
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

	// 1. RecipeDetail across recipe/nutrition tabs and valid/invalid servings
	const detailValidHtml = renderComponent('#lib/components/RecipeDetail.svelte', {
		...detailBaseProps,
		initialServings: 4
	}).html;
	const detailValidTags = assertValidRenderedAccessibility(detailValidHtml, 'RecipeDetail valid');
	const validServingsInput = getTagById(detailValidTags, 'recipe-servings');
	assert.equal(validServingsInput?.attrs['aria-invalid'], 'false');
	assert.equal(validServingsInput?.attrs['aria-describedby'], 'servings-help');

	const detailInvalidHtml = renderComponent('#lib/components/RecipeDetail.svelte', {
		...detailBaseProps,
		initialServings: 0
	}).html;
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

	const detailNutritionHtml = renderComponent('#lib/components/RecipeDetail.svelte', {
		...detailBaseProps,
		initialServings: 4,
		tab: 'nutrition'
	}).html;
	assertValidRenderedAccessibility(detailNutritionHtml, 'RecipeDetail nutrition tab');

	// 2. RecipeEditor clean & submitted-invalid states
	const editorCleanHtml = renderComponent('#lib/components/RecipeEditor.svelte', {
		recipe: sampleRecipe,
		mode: 'edit',
		canUploadCover: true,
		cancel: () => {},
		save: () => {}
	}).html;
	assertValidRenderedAccessibility(editorCleanHtml, 'RecipeEditor clean');

	const brokenRecipe = structuredClone(sampleRecipe);
	brokenRecipe.title = '   ';
	brokenRecipe.time = 0;
	brokenRecipe.servings = 0;
	brokenRecipe.image = 'http://insecure.example/cover.jpg';
	brokenRecipe.tags = Array.from({ length: 31 }, (_, i) => `tag-${i}`);
	brokenRecipe.ingredients = [{ name: '', quantity: 0, unit: '' }];
	brokenRecipe.steps = ['   '];
	brokenRecipe.nutrition.calories = -5;

	const editorInvalidHtml = renderComponent('#lib/components/RecipeEditor.svelte', {
		recipe: brokenRecipe,
		mode: 'create',
		canUploadCover: true,
		submitted: true,
		cancel: () => {},
		save: () => {}
	}).html;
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
	const importCaptureHtml = renderComponent('#lib/components/RecipeImport.svelte', {
		session: {
			...emptyImportSession(),
			url: 'ftp://invalid.example/recipe'
		},
		captureSubmitted: true,
		error: 'Could not read that link.',
		capture: async () => null,
		save: () => {},
		dictate: () => {}
	}).html;
	const importCaptureTags = assertValidRenderedAccessibility(
		importCaptureHtml,
		'RecipeImport capture invalid'
	);
	assert.equal(
		importCaptureTags.filter((t) => t.attrs.id === 'recipe-import-title').length,
		1,
		'expected exactly one #recipe-import-title in capture view'
	);
	assert.equal(
		getTagById(importCaptureTags, 'import-recipe-url')?.attrs['aria-describedby'],
		'import-source-help import-link-help import-recipe-url-error'
	);

	const importDraftHtml = renderComponent('#lib/components/RecipeImport.svelte', {
		session: {
			...emptyImportSession(),
			draft: structuredClone(brokenRecipe),
			reviewingDraft: true
		},
		draftSubmitted: true,
		capture: async () => null,
		save: () => {},
		dictate: () => {}
	}).html;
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

	// 4. VoiceSettings & AIConnection
	assertValidRenderedAccessibility(
		renderComponent('#lib/components/VoiceSettings.svelte', {
			provider: 'auto',
			model: '',
			apiKey: '',
			localAvailable: false
		}).html,
		'VoiceSettings signed-out auto'
	);
	assertValidRenderedAccessibility(
		renderComponent('#lib/components/VoiceSettings.svelte', {
			provider: 'local',
			model: '',
			apiKey: '',
			localAvailable: false,
			userId: 'user-1'
		}).html,
		'VoiceSettings local unavailable'
	);

	const hostDefaultStandaloneHtml = renderComponent('#lib/components/HostAIDefault.svelte', {
		host: { model: 'gpt-5.4' },
		signedIn: true,
		usingHost: true,
		usePersonalAI: false,
		ontoggle: () => {}
	}).html;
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

	const hostOverrideStandaloneHtml = renderComponent('#lib/components/HostAIDefault.svelte', {
		host: { model: 'gpt-5.4' },
		signedIn: true,
		usingHost: false,
		usePersonalAI: true,
		ontoggle: () => {}
	}).html;
	const hostOverrideStandaloneTags = assertValidRenderedAccessibility(
		hostOverrideStandaloneHtml,
		'HostAIDefault standalone override'
	);
	assert.equal(getTagById(hostOverrideStandaloneTags, 'ai-host-connection'), undefined);
	assert.equal(getTagById(hostOverrideStandaloneTags, 'ai-host-model'), undefined);
	assert.ok(getTagById(hostOverrideStandaloneTags, 'ai-host-help'));

	assertValidRenderedAccessibility(
		renderComponent('#lib/components/AIConnection.svelte', {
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
		}).html,
		'AIConnection api-key with catalog error'
	);

	const realHostAIDefault = loadServerComponent('#lib/components/HostAIDefault.svelte').component;
	let capturedToggle: ((enabled: boolean) => void) | undefined;
	const togglePrefs = structuredClone(createInitialState().preferences);
	assert.equal(togglePrefs.usePersonalAI, undefined);
	const overrideEvents: boolean[] = [];
	const aiHostSignedInHtml = renderComponent(
		'#lib/components/AIConnection.svelte',
		{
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
		},
		{
			moduleOverrides: {
				'#lib/components/HostAIDefault.svelte': {
					default: ($$renderer: unknown, hostProps: Record<string, any>) => {
						capturedToggle = hostProps.ontoggle;
						return realHostAIDefault($$renderer, hostProps);
					}
				}
			}
		}
	).html;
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
	assert.ok(capturedToggle, 'expected HostAIDefault ontoggle callback from AIConnection');
	capturedToggle(true);
	assert.equal(togglePrefs.usePersonalAI, true);
	capturedToggle(false);
	assert.equal(togglePrefs.usePersonalAI, false);
	assert.deepEqual(overrideEvents, [true, false]);

	const aiHostSignedOutHtml = renderComponent('#lib/components/AIConnection.svelte', {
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
	}).html;
	const aiHostSignedOutTags = assertValidRenderedAccessibility(
		aiHostSignedOutHtml,
		'AIConnection host default signed-out'
	);
	assert.equal(
		getTagById(aiHostSignedOutTags, 'ai-host-connection')?.attrs['aria-describedby'],
		'ai-signin-help ai-host-help'
	);

	assertValidRenderedAccessibility(
		renderComponent('#lib/components/AIConnection.svelte', {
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
		}).html,
		'AIConnection personal override active'
	);

	const connectedPersonalAccount = {
		id: 'acct-personal',
		label: 'Personal ChatGPT',
		connected: true,
		planEnabled: true
	};
	const aiHostWithPersonalSubHtml = renderComponent('#lib/components/AIConnection.svelte', {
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
	}).html;
	assertValidRenderedAccessibility(
		aiHostWithPersonalSubHtml,
		'AIConnection host active with personal ChatGPT saved'
	);
	assert.equal(aiHostWithPersonalSubHtml.includes('Refresh account models'), false);

	const aiOverrideEmptySubHtml = renderComponent('#lib/components/AIConnection.svelte', {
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
	}).html;
	assertValidRenderedAccessibility(
		aiOverrideEmptySubHtml,
		'AIConnection personal ChatGPT override empty catalog'
	);
	assert.equal(aiOverrideEmptySubHtml.includes('Refresh account models'), true);

	// Empty reasoning metadata ({ efforts: [], toggle: false }) hides `· reasoning` and `.reasoning-fields`, whereas active controls render them.
	const realSearchPicker = loadServerComponent('#lib/components/SearchPicker.svelte').component;
	const openModelPickerOverride = compileInlineServerComponent(
		`<script lang="ts">
			const RealSearchPicker = (globalThis as any).__RealSearchPicker;
			let props = $props();
		</script>
		<RealSearchPicker {...props} open={props.label === 'Model'} />`,
		'open-model-picker-wrapper.svelte',
		{ extraGlobals: { __RealSearchPicker: realSearchPicker } }
	).exports;

	const baseConnPrefs = {
		...structuredClone(createInitialState().preferences),
		provider: 'openai',
		model: 'empty-reasoning-model'
	};
	const emptyReasoningHtml = renderComponent(
		'#lib/components/AIConnection.svelte',
		{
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
		},
		{ moduleOverrides: { '#lib/components/SearchPicker.svelte': openModelPickerOverride } }
	).html;
	assertValidRenderedAccessibility(emptyReasoningHtml, 'AIConnection empty reasoning');
	assert.match(emptyReasoningHtml, /empty-reasoning-model · image input/);
	assert.doesNotMatch(emptyReasoningHtml, /· reasoning/);
	assert.doesNotMatch(emptyReasoningHtml, /reasoning-fields/);

	const activeReasoningHtml = renderComponent(
		'#lib/components/AIConnection.svelte',
		{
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
		},
		{ moduleOverrides: { '#lib/components/SearchPicker.svelte': openModelPickerOverride } }
	).html;
	assertValidRenderedAccessibility(activeReasoningHtml, 'AIConnection active reasoning');
	assert.match(activeReasoningHtml, /capable-reasoning-model · image input · reasoning/);
	assert.match(activeReasoningHtml, /reasoning-fields/);
});

test('extracted modal components resolve aria-describedby and keep unique IDs across error states', () => {
	const initial = createInitialState();

	const registerInvalidHtml = renderComponent('#lib/components/AuthModals.svelte', {
		modal: 'auth',
		authMode: 'register',
		name: 'A',
		email: 'not-an-email',
		password: 'short',
		formSubmitted: true
	}).html;
	const registerTags = assertValidRenderedAccessibility(registerInvalidHtml, 'AuthModals register');
	assert.equal(getTagById(registerTags, 'auth-name')?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(registerTags, 'auth-email')?.attrs['aria-invalid'], 'true');
	assert.equal(
		getTagById(registerTags, 'auth-password')?.attrs['aria-describedby'],
		'auth-password-help auth-password-error'
	);

	const recoverInvalidHtml = renderComponent('#lib/components/AuthModals.svelte', {
		modal: 'recover',
		emailDelivery: true,
		email: 'chef@localhost',
		formSubmitted: true
	}).html;
	const recoverTags = assertValidRenderedAccessibility(recoverInvalidHtml, 'AuthModals recover');
	assert.equal(
		getTagById(recoverTags, 'recover-email')?.attrs['aria-describedby'],
		'recover-email-help recover-email-error'
	);

	const resetErrorHtml = renderComponent('#lib/components/AuthModals.svelte', {
		modal: 'reset',
		password: 'valid-ten-char-password',
		error: 'Reset link expired.'
	}).html;
	const resetTags = assertValidRenderedAccessibility(resetErrorHtml, 'AuthModals reset error');
	assert.equal(
		getTagById(resetTags, 'reset-password')?.attrs['aria-describedby'],
		'reset-password-help recover-form-error'
	);

	const deleteErrorHtml = renderComponent('#lib/components/AuthModals.svelte', {
		modal: 'delete',
		deletePassword: '',
		formSubmitted: true,
		error: 'Incorrect password.'
	}).html;
	assertValidRenderedAccessibility(deleteErrorHtml, 'AuthModals delete combined error');

	const pantryInvalidHtml = renderComponent('#lib/components/PantryAddModal.svelte', {
		pantryInput: '0 g flour',
		formSubmitted: true
	}).html;
	const pantryTags = assertValidRenderedAccessibility(pantryInvalidHtml, 'PantryAddModal invalid');
	assert.equal(
		getTagById(pantryTags, 'pantry-ingredients')?.attrs['aria-describedby'],
		'pantry-ingredients-help pantry-ingredients-error'
	);

	const planInvalidHtml = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'plan',
		selectedRecipe: initial.recipes[0],
		mealDate: '',
		plannedServings: 0,
		formSubmitted: true
	}).html;
	const planTags = assertValidRenderedAccessibility(planInvalidHtml, 'MealModals plan invalid');
	assert.equal(getTagById(planTags, 'plan-date')?.attrs['aria-invalid'], 'true');
	assert.equal(getTagById(planTags, 'plan-date')?.attrs['aria-describedby'], 'plan-date-error');
	assert.equal(getTagById(planTags, 'plan-date-error')?.attrs.role, 'alert');
	assert.equal(getTagById(planTags, 'plan-slot')?.attrs['aria-invalid'], 'false');
	assert.equal(
		getTagById(planTags, 'plan-servings')?.attrs['aria-describedby'],
		'plan-servings-help plan-servings-error'
	);
	assert.equal(getTagById(planTags, 'plan-servings-error')?.attrs.role, undefined);

	const editMealInvalidHtml = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'editMeal',
		recipes: initial.recipes,
		meals: initial.meals,
		editingMealId: initial.meals[0]!.id,
		mealDate: '',
		mealSlot: 'Lunch',
		plannedServings: 0,
		formSubmitted: true
	}).html;
	const editMealTags = assertValidRenderedAccessibility(
		editMealInvalidHtml,
		'MealModals editMeal invalid'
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

	const editMealServingsOnlyHtml = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'editMeal',
		recipes: initial.recipes,
		meals: initial.meals,
		editingMealId: initial.meals[0]!.id,
		mealDate: '2026-11-30',
		mealSlot: 'Breakfast',
		plannedServings: 0,
		formSubmitted: true
	}).html;
	const editMealServingsTags = assertValidRenderedAccessibility(
		editMealServingsOnlyHtml,
		'MealModals editMeal servings-only invalid'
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

	const cookMeal = initial.meals[0]!;
	const cookInvalidHtml = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'cookMeal',
		recipes: initial.recipes,
		meals: initial.meals,
		cookingMealId: cookMeal.id,
		leftoverServings: cookMeal.servings + 2,
		formSubmitted: true
	}).html;
	const cookTags = assertValidRenderedAccessibility(cookInvalidHtml, 'MealModals cookMeal invalid');
	assert.equal(
		getTagById(cookTags, 'cook-leftovers')?.attrs['aria-describedby'],
		'cook-leftovers-help cook-leftovers-error'
	);

	const now = new Date();
	const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	const todayPlanMeal = { ...structuredClone(cookMeal), date: todayIso };
	const directCookInvalidHtml = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'cookMeal',
		recipes: initial.recipes,
		meals: [todayPlanMeal],
		cookingRecipeId: todayPlanMeal.recipeId,
		plannedCookMealId: todayPlanMeal.id,
		plannedCookMealDate: todayIso,
		plannedCookMealSlot: todayPlanMeal.slot,
		completeTodaysPlan: true,
		cookingServings: 0,
		leftoverServings: 5,
		formSubmitted: true
	}).html;
	const directCookTags = assertValidRenderedAccessibility(
		directCookInvalidHtml,
		'MealModals direct recipe cookMeal invalid'
	);
	assert.equal(
		getTagById(directCookTags, 'cook-servings')?.attrs['aria-describedby'],
		'cook-servings-help cook-servings-error'
	);
	assert.equal(getTagById(directCookTags, 'cook-todays-plan')?.attrs['aria-invalid'], 'false');
	assert.equal(getTagById(directCookTags, 'cook-deduct')?.attrs['aria-invalid'], 'false');

	const stalePlanMeal = { ...todayPlanMeal, completedAt: '2026-11-29T12:00:00.000Z' };
	const stalePlanCookHtml = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'cookMeal',
		recipes: initial.recipes,
		meals: [stalePlanMeal],
		cookingRecipeId: stalePlanMeal.recipeId,
		plannedCookMealId: stalePlanMeal.id,
		plannedCookMealDate: todayIso,
		plannedCookMealSlot: stalePlanMeal.slot,
		completeTodaysPlan: true,
		cookingServings: stalePlanMeal.servings,
		leftoverServings: 0,
		formSubmitted: true
	}).html;
	const stalePlanTags = assertValidRenderedAccessibility(
		stalePlanCookHtml,
		'MealModals direct recipe cookMeal stale plan'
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

	const householdHtml = renderComponent('#lib/components/HouseholdModal.svelte', {
		canManageHousehold: true,
		inviteCode: 'INV-999',
		members: [{ id: 'u-1', name: 'Chef', email: 'chef@example.com', role: 'owner' }],
		joinCode: '',
		formSubmitted: true,
		error: 'Invitation has expired.'
	}).html;
	const householdTags = assertValidRenderedAccessibility(householdHtml, 'HouseholdModal');
	assert.equal(
		getTagById(householdTags, 'household-join-code')?.attrs['aria-describedby'],
		'household-join-code-help household-solo-help household-join-code-error household-form-error'
	);

	const onboardingHtml = renderComponent('#lib/components/OnboardingModal.svelte', {
		quizAllergies: 'peanuts, '.repeat(80)
	}).html;
	const onboardingTags = assertValidRenderedAccessibility(onboardingHtml, 'OnboardingModal');
	const onboardingAllergies = getTagById(onboardingTags, 'onboarding-allergies');
	assert.equal(onboardingAllergies?.attrs.maxlength, '2000');
	assert.equal(onboardingAllergies?.attrs['aria-invalid'], 'false');

	const searchHtml = renderComponent('#lib/components/RecipeDiscoveryModals.svelte', {
		modal: 'search',
		preferences: structuredClone(initial.preferences),
		recipeSearchAvailable: false,
		error: 'Search failed.'
	}).html;
	const searchTags = assertValidRenderedAccessibility(searchHtml, 'RecipeDiscoveryModals search');
	assert.equal(
		getTagById(searchTags, 'search-query')?.attrs['aria-describedby'],
		'search-query-help search-unavailable-help search-form-error'
	);

	const generateErrorHtml = renderComponent('#lib/components/RecipeDiscoveryModals.svelte', {
		modal: 'generate',
		preferences: structuredClone(initial.preferences),
		error: 'AI provider unavailable.'
	}).html;
	const generateTags = assertValidRenderedAccessibility(
		generateErrorHtml,
		'RecipeDiscoveryModals generate error'
	);
	assert.equal(
		getTagById(generateTags, 'generate-prompt')?.attrs['aria-describedby'],
		'generate-form-error'
	);

	const cliRecoverHtml = renderComponent('#lib/components/AuthModals.svelte', {
		modal: 'recover',
		emailDelivery: false,
		email: 'cook@example.com'
	}).html;
	const cliRecoverTags = assertValidRenderedAccessibility(cliRecoverHtml, 'AuthModals recover cli');
	assert.equal(getTagById(cliRecoverTags, 'cli-recover-email')?.attrs['aria-invalid'], 'false');
	assert.match(
		cliRecoverHtml,
		/npm run auth:reset-password -- --email cook@example\.com --password-stdin/
	);

	const cliRecoverInvalidHtml = renderComponent('#lib/components/AuthModals.svelte', {
		modal: 'recover',
		emailDelivery: false,
		email: 'invalid-email'
	}).html;
	const cliRecoverInvalidTags = assertValidRenderedAccessibility(
		cliRecoverInvalidHtml,
		'AuthModals recover cli invalid'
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

	const settingsInvalidHtml = renderComponent('#lib/components/SettingsModal.svelte', {
		themes: ['cerberus', 'nosh', 'rose', 'mint'],
		preferences: structuredClone(initial.preferences),
		emailDelivery: false,
		user: {
			id: 'u-1',
			householdId: 'h-1',
			name: 'Chef',
			email: 'chef@example.com',
			emailVerified: false
		},
		profileName: 'C',
		profileEmail: 'next@example.com',
		profileSubmitted: true,
		profileError: 'Email already in use.',
		newPassword: 'short',
		confirmNewPassword: 'mismatch-password',
		passwordSubmitted: true,
		passwordError: 'Current password is incorrect.'
	}).html;
	const settingsTags = assertValidRenderedAccessibility(
		settingsInvalidHtml,
		'SettingsModal account controls'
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

test('login, onboarding, and meal validation workflows allow non-standard login emails, link server errors, and preserve 2,000-char allergies', async () => {
	const authCalls: Array<{ action: string; email: string; password: string }> = [];
	let focusedInvalidCount = 0;

	type AuthFormState = {
		authMode: 'login' | 'register';
		name: string;
		email: string;
		password: string;
		error: string;
		formSubmitted: boolean;
		readonly authEmailError: string;
		readonly authPasswordError: string;
		authenticate: () => Promise<void>;
	};

	const harness = mountReactiveScript<AuthFormState>(
		`
		import {
			validateEmail,
			validatePassword,
			validateRegistrationName
		} from '#lib/form-validation.ts';

		let authMode = $state<'login' | 'register'>('login');
		let name = $state('');
		let email = $state('');
		let password = $state('');
		let error = $state('');
		let formSubmitted = $state(false);

		let authNameError = $derived(
			formSubmitted && authMode === 'register' ? validateRegistrationName(name) : ''
		);
		let authEmailError = $derived(
			formSubmitted ? validateEmail(email, authMode === 'register' ? 'register' : 'login') : ''
		);
		let authPasswordError = $derived(
			formSubmitted ? validatePassword(password, authMode === 'register' ? 'register' : 'login') : ''
		);

		(globalThis as any).__exposeHarness({
			get authMode() { return authMode; },
			set authMode(v: 'login' | 'register') { authMode = v; },
			get name() { return name; },
			set name(v: string) { name = v; },
			get email() { return email; },
			set email(v: string) { email = v; },
			get password() { return password; },
			set password(v: string) { password = v; },
			get error() { return error; },
			set error(v: string) { error = v; },
			get formSubmitted() { return formSubmitted; },
			set formSubmitted(v: boolean) { formSubmitted = v; },
			get authEmailError() { return authEmailError; },
			get authPasswordError() { return authPasswordError; },
			async authenticate() {
				error = '';
				const mode = authMode === 'register' ? 'register' : 'login';
				if (
					(mode === 'register' && validateRegistrationName(name)) ||
					validateEmail(email, mode) ||
					validatePassword(password, mode)
				) {
					formSubmitted = true;
					(globalThis as any).__onFocusInvalid();
					return;
				}
				formSubmitted = false;
				try {
					await (globalThis as any).__sendAuth({
						action: mode,
						email: email.trim(),
						password
					});
				} catch (err) {
					error = (err as Error).message;
					(globalThis as any).__onFocusInvalid();
				}
			}
		});
		`,
		{
			extraGlobals: {
				__onFocusInvalid: () => {
					focusedInvalidCount += 1;
				},
				__sendAuth: async (payload: { action: string; email: string; password: string }) => {
					let kitchen: AppState = createNewUserState();
					await runLocalAuthenticateWorkflow({
						authMode: payload.action,
						getKitchen: () => kitchen,
						authenticateRequest: async (): Promise<{ user: User }> => {
							authCalls.push(payload);
							throw new Error('Invalid email or password.');
						},
						onAuthenticated: () => {},
						stageGuestKitchen: () => {},
						hasSyncError: () => false,
						clearGuestStorage: () => {},
						fetchState: async () => ({ state: kitchen }),
						createState: async (s) => ({ state: s }),
						adoptKitchen: (s) => {
							kitchen = s;
						},
						hasPendingSnapshot: () => false,
						syncKitchen: async () => {},
						isOnline: () => true,
						retrySync: async () => {},
						failStateLoad: () => {}
					});
				}
			}
		}
	);

	try {
		const { api } = harness;

		// 1. Blank login fields fail inline without hitting /api/auth.
		api.email = '   ';
		api.password = '';
		await api.authenticate();
		assert.equal(authCalls.length, 0);
		assert.equal(api.formSubmitted, true);
		assert.equal(api.authEmailError, 'Enter your email address.');
		assert.equal(api.authPasswordError, 'Enter your password.');
		assert.equal(focusedInvalidCount, 1);

		const blankLoginHtml = renderComponent('#lib/components/AuthModals.svelte', {
			modal: 'auth',
			authMode: api.authMode,
			email: api.email,
			password: api.password,
			error: api.error,
			formSubmitted: api.formSubmitted
		}).html;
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
		await api.authenticate();
		assert.equal(authCalls.length, 1);
		assert.equal(authCalls[0]!.action, 'login');
		assert.equal(authCalls[0]!.email, 'chef@localhost');
		assert.equal(api.formSubmitted, false);
		assert.equal(api.error, 'Invalid email or password.');
		assert.equal(focusedInvalidCount, 2);

		const serverLoginErrorHtml = renderComponent('#lib/components/AuthModals.svelte', {
			modal: 'auth',
			authMode: api.authMode,
			email: api.email,
			password: api.password,
			error: api.error,
			formSubmitted: api.formSubmitted
		}).html;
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
		const prefs = structuredClone(createInitialState().preferences);
		applyOnboardingPreferences(prefs, {
			maxTime: 45,
			complexity: 'Easy',
			cuisines: ['Mediterranean'],
			diet: 'none',
			allergies: longAllergies
		});
		assert.equal(prefs.onboardingStatus, 'completed');
		assert.equal(prefs.allergies, longAllergies);

		// 4. Meal workflows mark formSubmitted=true and focus first invalid field when invalid.
		const initial = createInitialState();
		let submittedFlag = false;
		let mealInvalidFocuses = 0;
		assert.equal(
			await runAddPlannedMealWorkflow({
				selectedRecipe: initial.recipes[0]!,
				mealDate: '',
				mealSlot: 'Dinner',
				plannedServings: 0,
				currentWeekOffset: 0,
				currentPage: 'planner',
				setFormSubmitted: (v) => {
					submittedFlag = v;
				},
				focusInvalidField: async () => {
					mealInvalidFocuses += 1;
				},
				getKitchen: () => initial,
				setKitchen: () => {},
				pruneEditingShoppingState: () => {},
				setWeekOffset: () => {},
				setPendingPlannerScrollDate: () => {},
				clearSelection: () => {},
				resetMealDialogState: () => {},
				closeModal: () => {},
				setPage: () => {},
				scrollCalendarToDate: () => {},
				notify: () => {}
			}),
			false
		);
		assert.equal(submittedFlag, true);
		assert.equal(mealInvalidFocuses, 1);

		assert.equal(
			await runSaveMealChangesWorkflow({
				editingMealId: initial.meals[0]!.id,
				mealDate: 'invalid',
				mealSlot: 'Dinner',
				plannedServings: 4,
				currentWeekOffset: 0,
				setFormSubmitted: (v) => {
					submittedFlag = v;
				},
				focusInvalidField: async () => {
					mealInvalidFocuses += 1;
				},
				getKitchen: () => initial,
				setKitchen: () => {},
				pruneEditingShoppingState: () => {},
				setWeekOffset: () => {},
				resetMealDialogState: () => {},
				closeModal: () => {},
				scrollCalendarToDate: () => {},
				notify: () => {}
			}),
			false
		);
		assert.equal(mealInvalidFocuses, 2);

		assert.equal(
			await runMarkMealCookedWorkflow({
				cookingMealId: initial.meals[0]!.id,
				deductPantry: false,
				leftoverServings: initial.meals[0]!.servings + 1,
				setFormSubmitted: (v) => {
					submittedFlag = v;
				},
				focusInvalidField: async () => {
					mealInvalidFocuses += 1;
				},
				getKitchen: () => initial,
				setKitchen: () => {},
				pruneEditingShoppingState: () => {},
				resetMealDialogState: () => {},
				closeModal: () => {},
				selectCookedRecipe: () => {},
				notify: () => {}
			}),
			false
		);
		assert.equal(mealInvalidFocuses, 3);

		// 5. PantryAddModal + runAddIngredientsWorkflow derive inline errors, focus first invalid control,
		// clear inline error on edit, and report skipped invalid entries once while preserving comma categories.
		let pantryKitchen = createInitialState();
		let pantryModal = 'pantry';
		let pantryInput = ' , ; \n ';
		let pantrySubmitted = false;
		let pantryToast = '';
		let pantryInvalidFocuses = 0;

		const submitPantry = async () => {
			await runAddIngredientsWorkflow({
				pantryInput,
				setFormSubmitted: (v) => {
					pantrySubmitted = v;
				},
				focusInvalidField: async () => {
					pantryInvalidFocuses += 1;
				},
				commitInlineEdits: () => {},
				getKitchen: () => pantryKitchen,
				setPantryAndShopping: (pantry, shopping) => {
					pantryKitchen = { ...pantryKitchen, pantry, shopping };
				},
				pruneEditingShoppingState: () => {},
				onAccepted: () => {
					pantryInput = '';
					pantryModal = '';
				},
				notify: (msg) => {
					pantryToast = msg;
				}
			});
		};

		await submitPantry();
		assert.equal(pantrySubmitted, true);
		assert.equal(pantryModal, 'pantry');
		assert.equal(pantryInvalidFocuses, 1);
		const emptyPantryHtml = renderComponent('#lib/components/PantryAddModal.svelte', {
			pantryInput,
			formSubmitted: pantrySubmitted
		}).html;
		assert.equal(
			findElementTextById(emptyPantryHtml, 'pantry-ingredients-error'),
			'Enter at least one ingredient to add to your pantry.'
		);

		pantryInput = '0 g flour, [Produce]';
		const zeroPantryHtml = renderComponent('#lib/components/PantryAddModal.svelte', {
			pantryInput,
			formSubmitted: pantrySubmitted
		}).html;
		assert.equal(
			findElementTextById(zeroPantryHtml, 'pantry-ingredients-error'),
			'Enter at least one valid ingredient with a quantity above zero.'
		);
		await submitPantry();
		assert.equal(pantrySubmitted, true);
		assert.equal(pantryInvalidFocuses, 2);

		pantryInput = '3 avocados [Produce], 0 g flour, [Dairy], 2 eggs [Dairy, eggs]';
		const validPantryHtml = renderComponent('#lib/components/PantryAddModal.svelte', {
			pantryInput,
			formSubmitted: pantrySubmitted
		}).html;
		assert.equal(findElementTextById(validPantryHtml, 'pantry-ingredients-error'), null);
		await submitPantry();
		assert.equal(pantrySubmitted, false);
		assert.equal(pantryModal, '');
		assert.equal(pantryInput, '');
		assert.equal(pantryToast, '2 ingredients added to your pantry (2 invalid entries skipped).');
		assert.equal(
			pantryKitchen.pantry.find((item) => !item.sample && normalizeName(item.name) === 'avocado')
				?.category,
			'Produce'
		);
		assert.equal(
			pantryKitchen.pantry.find((item) => !item.sample && normalizeName(item.name) === 'egg')
				?.category,
			'Dairy, eggs'
		);
	} finally {
		harness.dispose();
	}
});

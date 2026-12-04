import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import * as actionLabelsMod from '#lib/action-labels.ts';
import * as aiConnectionsMod from '#lib/ai-connections.ts';
import * as aiContinuationMod from '#lib/ai-continuation.ts';
import * as aiWorkflowsMod from '#lib/ai-workflows.ts';
import {
	DEFAULT_SEARCH_QUERY,
	DIET_OPTIONS,
	MAX_AI_ALLERGIES_LENGTH,
	MAX_AI_PANTRY_ITEMS,
	MAX_AI_PROMPT_LENGTH,
	MAX_PERSISTED_ALLERGIES_LENGTH,
	MAX_TIME_OPTIONS,
	buildAIRequestPayload,
	buildSearchQuery,
	buildUseFirstPrompt,
	commitPreferenceDraft,
	createPreferenceDraft,
	normalizeDiet,
	normalizeMaxTime,
	projectGeneratePantry,
	projectGeneratePreferences,
	validateGenerateAllergies,
	type CanonicalDiet,
	type CanonicalMaxTime,
	type PreferenceDraft
} from '#lib/ai-workflows.ts';
import * as butlerMod from '#lib/butler.ts';
import * as butlerChatMod from '#lib/butler-chat.ts';
import * as syncMod from '#lib/client-sync.ts';
import * as clientWorkflowsMod from '#lib/client-workflows.ts';
import * as coverUploadMod from '#lib/cover-upload.ts';
import * as dataMod from '#lib/data.ts';
import {
	createInitialState,
	createNewUserState,
	defaultPreferences,
	seedRecipes
} from '#lib/data.ts';
import * as discoveryMod from '#lib/discovery.ts';
import { rankRecipes } from '#lib/discovery.ts';
import * as domainMod from '#lib/domain.ts';
import * as formValidationMod from '#lib/form-validation.ts';
import * as guestMod from '#lib/guest-storage.ts';
import * as importSessionMod from '#lib/import-session.ts';
import * as kitchenExportMod from '#lib/kitchen-export.ts';
import * as workflowsMod from '#lib/kitchen-workflows.ts';
import * as plannerMod from '#lib/planner.ts';
import * as recipeCollectionMod from '#lib/recipe-collection.ts';
import * as coverMod from '#lib/recipe-cover.ts';
import * as recipeDetailMod from '#lib/recipe-detail.ts';
import * as recipeDraftMod from '#lib/recipe-draft.ts';
import * as scraperMod from '#lib/recipe-scraper.ts';
import { runAIRequest } from '#lib/server/ai.ts';
import type { AppState, Ingredient, Preferences, Recipe, User } from '#lib/types.ts';
import * as voiceCaptureMod from '#lib/voice-capture.ts';
import * as voiceConfigMod from '#lib/voice-config.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const { validateAppState } = await import('#lib/server/db.ts');

const sampleNutrition: Recipe['nutrition'] = {
	calories: 410,
	fat: 12,
	saturatedFat: 3,
	sodium: 480,
	carbs: 50,
	fiber: 9,
	sugar: 6,
	protein: 21
};

const generatedProviderRecipe = {
	title: 'Herbed Chickpea Skillet',
	description: 'Quick skillet chickpeas and greens.',
	image: 'https://images.example/chickpea-skillet.jpg',
	time: 25,
	servings: 2,
	difficulty: 'Easy',
	cuisine: 'Mediterranean',
	tags: ['vegetarian', 'gluten-free'],
	ingredients: [
		{ name: 'chickpeas', quantity: 1, unit: 'can' },
		{ name: 'spinach', quantity: 2, unit: 'cups' }
	],
	steps: ['Warm chickpeas with garlic and fold in spinach.'],
	nutrition: sampleNutrition
};

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

test('canonical diet and maxTime options match discovery ranking and normalize legacy values', () => {
	assert.deepEqual(
		DIET_OPTIONS.map((option) => option.value),
		['none', 'vegetarian', 'vegan', 'pescatarian', 'gluten-free', 'dairy-free', 'low-carb']
	);
	assert.deepEqual(MAX_TIME_OPTIONS, [15, 30, 45, 60, 120]);

	assert.equal(normalizeDiet('Vegetarian'), 'vegetarian');
	assert.equal(normalizeDiet('Low-carb'), 'low-carb');
	assert.equal(normalizeDiet('  low carb  '), 'low-carb');
	assert.equal(normalizeDiet('Dairy_Free'), 'dairy-free');
	assert.equal(normalizeDiet('Gluten-free'), 'gluten-free');
	assert.equal(normalizeDiet('Vegan'), 'vegan');
	assert.equal(normalizeDiet('Pescatarian'), 'pescatarian');
	assert.equal(normalizeDiet('A bit of everything'), 'none');
	assert.equal(normalizeDiet('No dietary restriction'), 'none');
	assert.equal(normalizeDiet('unknown-custom-label'), 'none');
	assert.equal(normalizeDiet(''), 'none');

	assert.equal(normalizeMaxTime(15), 15);
	assert.equal(normalizeMaxTime(30), 30);
	assert.equal(normalizeMaxTime(45), 45);
	assert.equal(normalizeMaxTime(60), 60);
	assert.equal(normalizeMaxTime(120), 120);
	assert.equal(normalizeMaxTime(5), 15);
	assert.equal(normalizeMaxTime(25), 30);
	assert.equal(normalizeMaxTime(40), 45);
	assert.equal(normalizeMaxTime(90), 120);
	assert.equal(normalizeMaxTime(240), 120);
	assert.equal(normalizeMaxTime(0), 45);
	assert.equal(normalizeMaxTime(-10), 45);
	assert.equal(normalizeMaxTime(Number.NaN), 45);

	// Every non-'none' canonical diet boosts matching lowercase tags in discovery.ts
	const neutralIngredients = [
		{ name: 'broccoli florets', quantity: 2, unit: 'cups' },
		{ name: 'extra-virgin olive oil', quantity: 1, unit: 'tbsp' }
	];
	for (const option of DIET_OPTIONS) {
		if (option.value === 'none') continue;
		const matching = {
			...structuredClone(seedRecipes[0]),
			id: `match-${option.value}`,
			ingredients: structuredClone(neutralIngredients),
			tags: [option.value]
		};
		const plain = {
			...structuredClone(seedRecipes[0]),
			id: `plain-${option.value}`,
			ingredients: structuredClone(neutralIngredients),
			tags: ['weeknight']
		};
		const ranked = rankRecipes([plain, matching], [], {
			...defaultPreferences,
			diet: option.value
		});
		assert.equal(ranked[0].id, matching.id);
	}
});

test('createPreferenceDraft and commitPreferenceDraft buffer edits without mutating saved preferences until commit', () => {
	const saved: Preferences = {
		...structuredClone(defaultPreferences),
		diet: 'Low-carb',
		maxTime: 40,
		allergies: 'peanuts, sesame'
	};
	const draft = createPreferenceDraft(saved);
	assert.deepEqual(draft, {
		maxTime: 45,
		diet: 'low-carb',
		allergies: 'peanuts, sesame'
	});

	draft.maxTime = 120;
	draft.diet = 'pescatarian';
	draft.allergies = '  shellfish, tree nuts  ';
	assert.equal(saved.diet, 'Low-carb');
	assert.equal(saved.maxTime, 40);
	assert.equal(saved.allergies, 'peanuts, sesame');

	commitPreferenceDraft(saved, draft);
	assert.equal(saved.maxTime, 120);
	assert.equal(saved.diet, 'pescatarian');
	assert.equal(saved.allergies, 'shellfish, tree nuts');

	// Preserves >500-char allergy notes up to 2,000 chars without truncation
	const longAvoidance = `${'peanuts, tree nuts, sesame, '.repeat(30)}anaphylactic to lupin`;
	assert.ok(longAvoidance.length > 500 && longAvoidance.length <= MAX_PERSISTED_ALLERGIES_LENGTH);
	commitPreferenceDraft(saved, { maxTime: 30, diet: 'vegan', allergies: `  ${longAvoidance}  ` });
	assert.equal(saved.allergies, longAvoidance);

	// Rejects >2,000-char avoidance notes instead of silently slicing, leaving saved target intact
	const oversizedAvoidance = `${'shellfish, peanuts, '.repeat(110)}mustard`;
	assert.ok(oversizedAvoidance.length > MAX_PERSISTED_ALLERGIES_LENGTH);
	assert.match(validateGenerateAllergies(oversizedAvoidance), /2,000 characters or fewer/);
	assert.throws(
		() =>
			commitPreferenceDraft(saved, {
				maxTime: 15,
				diet: 'none',
				allergies: oversizedAvoidance
			}),
		/2,000 characters or fewer/
	);
	assert.equal(saved.maxTime, 30);
	assert.equal(saved.diet, 'vegan');
	assert.equal(saved.allergies, longAvoidance);
});

test('projectGeneratePantry filters expired and non-positive lots, sorts soonest-expiring first, caps at 300, and bounds strings', () => {
	const now = new Date(2026, 10, 28, 12, 0, 0);
	const longName = `organic-${'heirloom-tomato-'.repeat(15)}`;
	const longCategory = `Produce-${'farmers-market-'.repeat(8)}`;
	const longUnit = `containers-${'large-'.repeat(10)}`;
	const longUnparsedExpiry = `note-${'best-by-winter-'.repeat(4)}`;

	const items: Ingredient[] = [
		{
			id: 'expired',
			name: 'sour milk',
			quantity: 1,
			unit: 'cup',
			category: 'Dairy',
			expires: '2026-11-20'
		},
		{
			id: 'zero',
			name: 'empty oats',
			quantity: 0,
			unit: 'cup',
			category: 'Grains',
			expires: '2026-11-29'
		},
		{
			id: 'negative',
			name: 'bad stock',
			quantity: -2,
			unit: 'cup',
			category: 'Pantry',
			expires: '2026-11-29'
		},
		{
			id: 'undated-1',
			name: 'olive oil',
			quantity: 1,
			unit: 'cup',
			category: 'Oils',
			sample: true
		},
		{
			id: 'fresh-later',
			name: longName,
			quantity: 3,
			unit: longUnit,
			category: longCategory,
			expires: '2026-12-10'
		},
		{
			id: 'soon-2',
			name: 'cilantro',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce',
			expires: '2026-11-30'
		},
		{
			id: 'soon-1',
			name: 'baby spinach',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-11-29'
		},
		{
			id: 'unparsed-expiry',
			name: 'canned tomatoes',
			quantity: 2,
			unit: 'can',
			category: 'Canned',
			expires: longUnparsedExpiry
		}
	];

	for (let i = 0; i < 310; i++) {
		items.push({
			id: `bulk-${i}`,
			name: `pantry-staple-${i}`,
			quantity: 1,
			unit: 'each',
			category: 'Pantry',
			expires: '2027-01-15'
		});
	}

	const projected = projectGeneratePantry(items, now);
	assert.equal(projected.length, MAX_AI_PANTRY_ITEMS);
	assert.equal(projected[0].name, 'baby spinach');
	assert.equal(projected[0].expires, '2026-11-29');
	assert.equal(projected[1].name, 'cilantro');
	assert.equal(projected[1].expires, '2026-11-30');
	assert.ok(projected[2].name.length <= 100);
	assert.ok(projected[2].unit.length <= 40);
	assert.ok(projected[2].category.length <= 60);
	assert.equal(projected[2].expires, '2026-12-10');
	assert.equal('id' in projected[0], false);
	assert.equal('sample' in projected[0], false);

	// Undated and unparseable expiry items sort after dated items while still bounding expires <= 40
	const smallProjected = projectGeneratePantry(items.slice(0, 8), now);
	assert.deepEqual(
		smallProjected.map((entry) => entry.expires ?? 'none'),
		['2026-11-29', '2026-11-30', '2026-12-10', 'none', longUnparsedExpiry.slice(0, 40)]
	);
	assert.ok((smallProjected[4].expires ?? '').length <= 40);
});

test('action-scoped AI payloads omit credentials from preferences and pass runAIRequest for max-bound db states', async () => {
	const now = new Date(2026, 10, 28, 12, 0, 0);
	const allergySuffix = ', anaphylactic to lupin and brazil nuts';
	const maxAllergies =
		'peanuts, shellfish, sesame, '.repeat(75).slice(0, 2_000 - allergySuffix.length) +
		allergySuffix;
	assert.equal(maxAllergies.length, 2_000);
	assert.equal(MAX_AI_ALLERGIES_LENGTH, 2_000);
	assert.equal(MAX_AI_ALLERGIES_LENGTH, MAX_PERSISTED_ALLERGIES_LENGTH);

	const maxState: AppState = {
		...createNewUserState(),
		pantry: Array.from({ length: 301 }, (_, i) => ({
			id: `item-${i}`,
			name: `ingredient-${i}-${'x'.repeat(185)}`.slice(0, 200),
			quantity: i === 0 ? 0 : 2,
			unit: 'u'.repeat(40),
			category: 'c'.repeat(100),
			expires: i % 2 === 0 ? '2026-11-30' : '2026-12-15'
		})),
		preferences: {
			diet: 'vegetarian',
			allergies: maxAllergies,
			maxTime: 45,
			complexity: 'Easy-' + 'x'.repeat(90),
			cuisines: Array.from({ length: 8 }, (_, i) => `Cuisine-${i}-${'y'.repeat(65)}`.slice(0, 80)),
			onboardingStatus: 'completed',
			theme: 'nosh-' + 't'.repeat(90),
			dark: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			chatgptAccountId: 'acct-secret-123',
			usePersonalAI: true,
			reasoning: { effort: 'low' },
			ratings: { [seedRecipes[0].id]: 5 }
		}
	};
	maxState.recipes[0].rating = 5;

	// Confirm the persisted kitchen state is accepted by server db.ts validation
	const validatedPersisted = validateAppState(maxState);
	assert.ok(validatedPersisted, 'expected max-bound state to pass validateAppState in db.ts');

	const projectedPrefs = projectGeneratePreferences(maxState.preferences);
	assert.equal(projectedPrefs.allergies, maxAllergies);
	assert.ok(projectedPrefs.complexity.length <= 100);
	assert.ok(projectedPrefs.theme.length <= 100);
	assert.equal('chatgptAccountId' in projectedPrefs, false);
	assert.equal('apiKey' in projectedPrefs, false);
	assert.equal('ratings' in projectedPrefs, false);
	assert.equal('onboardingStatus' in projectedPrefs, false);
	assert.equal('usePersonalAI' in projectedPrefs, false);
	assert.equal('reasoning' in projectedPrefs, false);

	const connection = {
		hostMode: false,
		hostModel: null,
		preferences: {
			provider: 'openai',
			model: 'gpt-4.1-mini'
		},
		apiKey: 'temporary-test-key'
	};
	const oversizedPrompt = `  ${'spicy weeknight noodles '.repeat(120)}  `;
	assert.ok(oversizedPrompt.length > MAX_AI_PROMPT_LENGTH);

	// 1. generate payload passes runAIRequest with full 2,000-char allergies (unsliced), 301 pantry items, and >2000-char prompt
	const generatePayload = buildAIRequestPayload({
		action: 'generate',
		connection,
		pantry: maxState.pantry,
		preferences: maxState.preferences,
		recipes: maxState.recipes,
		generatePrompt: oversizedPrompt,
		searchQuery: 'ignored search text',
		now
	});
	assert.equal((generatePayload.pantry as unknown[]).length, MAX_AI_PANTRY_ITEMS);
	assert.equal((generatePayload.prompt as string).length, MAX_AI_PROMPT_LENGTH);
	assert.equal((generatePayload.preferences as Preferences).allergies, maxAllergies);

	let upstreamBodyText = '';
	const genResult = await runAIRequest(generatePayload, async (_url, init) => {
		upstreamBodyText = String(init?.body ?? '');
		return jsonResponse({
			choices: [{ message: { content: JSON.stringify({ recipes: [generatedProviderRecipe] }) } }]
		});
	});
	assert.equal((genResult as { recipes: Recipe[] }).recipes.length, 1);
	assert.ok(
		upstreamBodyText.includes(allergySuffix),
		'expected full 2,000-char allergy suffix to reach upstream AI prompt without truncation'
	);

	// Oversized (>2,000-char) allergy strings throw instead of emitting partial avoidance text
	assert.throws(
		() =>
			buildAIRequestPayload({
				action: 'generate',
				connection,
				preferences: {
					...maxState.preferences,
					allergies: `${maxAllergies}, extra-allergen`
				}
			}),
		/2,000 characters or fewer/
	);

	// 2. vision payload sends only connection + image and passes runAIRequest despite huge kitchen/prompts
	const tinyPng =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
	const visionPayload = buildAIRequestPayload({
		action: 'vision',
		connection,
		pantry: maxState.pantry,
		preferences: maxState.preferences,
		recipes: maxState.recipes,
		generatePrompt: oversizedPrompt,
		searchQuery: oversizedPrompt,
		extra: { image: tinyPng }
	});
	assert.deepEqual(Object.keys(visionPayload).sort(), [
		'action',
		'apiKey',
		'image',
		'model',
		'provider',
		'usePersonalAI'
	]);
	const visionResult = await runAIRequest(visionPayload, async () =>
		jsonResponse({
			choices: [
				{
					message: {
						content: JSON.stringify({
							ingredients: [{ name: 'spinach', quantity: 2, unit: 'cup', category: 'Produce' }]
						})
					}
				}
			]
		})
	);
	assert.equal((visionResult as { ingredients: unknown[] }).ingredients.length, 1);

	// 3. nutrition payload sends only connection + projected recipe and passes runAIRequest
	const nutritionPayload = buildAIRequestPayload({
		action: 'nutrition',
		connection,
		pantry: maxState.pantry,
		preferences: maxState.preferences,
		recipes: maxState.recipes,
		generatePrompt: oversizedPrompt,
		extra: {
			recipe: {
				...maxState.recipes[0],
				provenance: 'manual',
				nutritionStale: true,
				hidden: false
			}
		}
	});
	assert.deepEqual(Object.keys(nutritionPayload).sort(), [
		'action',
		'apiKey',
		'model',
		'provider',
		'recipe',
		'usePersonalAI'
	]);
	const nutritionResult = await runAIRequest(nutritionPayload, async () =>
		jsonResponse({
			choices: [{ message: { content: JSON.stringify(sampleNutrition) } }]
		})
	);
	assert.deepEqual(nutritionResult, sampleNutrition);

	// 4. search payload sends only action + bounded searchQuery (or fallback) and zero credentials/kitchen fields
	const defaultSearchPayload = buildAIRequestPayload({
		action: 'search',
		connection,
		pantry: maxState.pantry,
		preferences: maxState.preferences,
		generatePrompt: 'Use expiring spinach first',
		searchQuery: '   '
	});
	assert.deepEqual(defaultSearchPayload, {
		action: 'search',
		prompt: DEFAULT_SEARCH_QUERY
	});

	const longSearchPayload = buildAIRequestPayload({
		action: 'search',
		connection,
		generatePrompt: 'Use expiring spinach first',
		searchQuery: oversizedPrompt
	});
	assert.deepEqual(Object.keys(longSearchPayload), ['action', 'prompt']);
	assert.equal((longSearchPayload.prompt as string).length, MAX_AI_PROMPT_LENGTH);
	assert.equal(buildSearchQuery('  lemony orzo  '), 'lemony orzo');

	const previousBraveKey = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'brave-test-token';
	try {
		const searchResult = await runAIRequest(longSearchPayload, async () =>
			jsonResponse({
				web: {
					results: [
						{
							title: 'Spicy Weeknight Noodles',
							url: 'https://recipes.example.test/spicy-noodles',
							description: 'Quick noodle bowl.'
						}
					]
				}
			})
		);
		assert.equal((searchResult as { results: unknown[] }).results.length, 1);
	} finally {
		if (previousBraveKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previousBraveKey;
	}

	// 5. selectedModel.reasoning signals default reasoning: {} when preferences.reasoning is unset (and omits in hostMode)
	const catalogReasonerPayload = buildAIRequestPayload({
		action: 'nutrition',
		connection: {
			...connection,
			selectedModel: {
				id: 'gpt-4.1-mini',
				name: 'GPT-4.1 mini',
				vision: true,
				reasoning: { efforts: ['low', 'high'], toggle: false }
			}
		},
		extra: { recipe: maxState.recipes[0] }
	});
	assert.deepEqual(catalogReasonerPayload.reasoning, {});

	const hostReasonerPayload = buildAIRequestPayload({
		action: 'nutrition',
		connection: {
			...connection,
			hostMode: true,
			hostModel: 'gpt-5-codex',
			selectedModel: {
				id: 'gpt-4.1-mini',
				name: 'GPT-4.1 mini',
				vision: true,
				reasoning: { efforts: ['low', 'high'], toggle: false }
			}
		},
		extra: { recipe: maxState.recipes[0] }
	});
	assert.equal('reasoning' in hostReasonerPayload, false);
});

// ---------------------------------------------------------------------------
// Compiled +page.svelte SSR & reactive VM integration tests
// ---------------------------------------------------------------------------

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

const rawDialogCloseButtonSource = readFileSync(
	'src/lib/components/DialogCloseButton.svelte',
	'utf8'
);
const rawFormFieldSource = readFileSync('src/lib/components/FormField.svelte', 'utf8');
const rawModalDialogSource = readFileSync('src/lib/components/ModalDialog.svelte', 'utf8');
const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectPageWorkflowHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	const hook = `
	(globalThis as any).__onPageWorkflowInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get ready() { return ready; },
		set ready(value: boolean) { ready = value; },
		get guestPersistenceReady() { return guestPersistenceReady; },
		set guestPersistenceReady(value: boolean) { guestPersistenceReady = value; },
		get online() { return online; },
		set online(value: boolean) { online = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get apiKey() { return apiKey; },
		set apiKey(value: string) { apiKey = value; },
		get capabilities() { return capabilities; },
		set capabilities(value: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = value; },
		get selected() { return selected; },
		set selected(value: Recipe | null) { selected = value; },
		get quizTime() { return quizTime; },
		set quizTime(value: CanonicalMaxTime) { quizTime = value; },
		get quizDiet() { return quizDiet; },
		set quizDiet(value: CanonicalDiet) { quizDiet = value; },
		get quizAllergies() { return quizAllergies; },
		set quizAllergies(value: string) { quizAllergies = value; },
		get generateDraft() { return generateDraft; },
		set generateDraft(value: PreferenceDraft) { generateDraft = value; },
		get generatePrompt() { return generatePrompt; },
		set generatePrompt(value: string) { generatePrompt = value; },
		get searchQuery() { return searchQuery; },
		set searchQuery(value: string) { searchQuery = value; },
		get searchResults() { return searchResults; },
		get chatGPT() { return chatGPT; },
		set chatGPT(value: typeof chatGPT) { chatGPT = value; },
		get providers() { return providers; },
		set providers(value: typeof providers) { providers = value; },
		get authMode() { return authMode; },
		set authMode(value: 'login' | 'register') { authMode = value; },
		get email() { return email; },
		set email(value: string) { email = value; },
		get password() { return password; },
		set password(value: string) { password = value; },
		get formSubmitted() { return formSubmitted; },
		set formSubmitted(value: boolean) { formSubmitted = value; },
		get onboardingAllergiesError() { return onboardingAllergiesError; },
		get generateAllergiesError() { return generateAllergiesError; },
		get error() { return error; },
		get toast() { return toast; },
		get pendingAIContinuation() { return pendingAIContinuation; },
		set pendingAIContinuation(value: typeof pendingAIContinuation) { pendingAIContinuation = value; },
		authenticate,
		openOnboarding,
		finishOnboarding,
		dismissOnboarding,
		openGenerate,
		openButlerControl,
		generate,
		useFirstIngredients,
		cookFromPantry,
		internetSearch,
		scanPantryPhoto,
		refreshNutrition,
		captureImport,
		restoreAIContinuation,
		dismissAIContinuation,
		closeDialog,
		handleWindowKeydown,
		initKitchenSyncForTest: (initialUser: User, baseline: AppState, transportCalls: unknown[]) => {
			kitchenSync = createKitchenSync({
				storage: localStorage,
				getUser: () => user,
				getState: () => sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))),
				setState: (state) => {
					kitchen = sanitizeKitchenState(state);
				},
				onStatus: (status) => {
					syncReady = status.ready;
					pendingSync = status.pending;
					sendingSync = status.syncing;
					conflicts = status.conflicts;
					reviewedEtag = status.reviewedEtag;
					syncErrors = status.error;
				},
				transport: async (payload) => {
					transportCalls.push(payload);
					return { state: payload.state, etag: 'etag-2' };
				}
			});
			kitchenSync.initialize(initialUser, baseline, 'etag-1');
		}
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectPageWorkflowHook(rawPageSource);

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

function compileSsrModule(
	filename: string,
	source: string,
	extraMods: Record<string, unknown> = {}
) {
	const code = ts.transpileModule(compile(source, { filename, generate: 'server' }).js.code, {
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
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/ai-workflows.ts': aiWorkflowsMod,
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
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/MobileDrawer.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeDetail.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/SyncStatus.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/AIConnection.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			__esModule: true,
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		},
		...extraMods
	};
	const exports: Record<string, any> = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected SSR import ${id}`);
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
		AbortController,
		AbortSignal,
		crypto,
		console,
		encodeURIComponent,
		decodeURIComponent,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
		window: { location: { assign: () => {}, reload: () => {} } },
		navigator: { onLine: true }
	};
	sandbox.globalThis = sandbox;
	runInNewContext(code, sandbox);
	return { exports, sandbox };
}

const dialogCloseButtonSsr = compileSsrModule(
	'src/lib/components/DialogCloseButton.svelte',
	rawDialogCloseButtonSource
);
const formFieldSsr = compileSsrModule('src/lib/components/FormField.svelte', rawFormFieldSource);
const modalDialogSsr = compileSsrModule(
	'src/lib/components/ModalDialog.svelte',
	rawModalDialogSource,
	{ '#lib/components/DialogCloseButton.svelte': dialogCloseButtonSsr.exports }
);
const pageSsr = compileSsrModule('src/routes/+page.svelte', hookedPageSource, {
	'#lib/components/DialogCloseButton.svelte': dialogCloseButtonSsr.exports,
	'#lib/components/FormField.svelte': formFieldSsr.exports,
	'#lib/components/ModalDialog.svelte': modalDialogSsr.exports
});

type PageWorkflowApi = {
	kitchen: AppState;
	user: User | null;
	ready: boolean;
	guestPersistenceReady: boolean;
	online: boolean;
	modal: string;
	page: string;
	apiKey: string;
	capabilities: { emailDelivery: boolean; recipeSearch: boolean };
	selected: Recipe | null;
	quizTime: CanonicalMaxTime;
	quizDiet: CanonicalDiet;
	quizAllergies: string;
	generateDraft: PreferenceDraft;
	generatePrompt: string;
	searchQuery: string;
	searchResults: Array<{ title: string; url: string; description: string }>;
	chatGPT: {
		hostAdmin?: boolean;
		host?: { model: string } | null;
		configured: boolean;
		mode: string;
		safeReason?: string;
		accounts: Array<{
			id: string;
			label: string;
			planEnabled: boolean;
			connected: boolean;
		}>;
	};
	providers: aiConnectionsMod.ConnectionProvider[];
	authMode: 'login' | 'register';
	email: string;
	password: string;
	formSubmitted: boolean;
	readonly onboardingAllergiesError: string;
	readonly generateAllergiesError: string;
	readonly error: string;
	readonly toast: string;
	pendingAIContinuation: aiContinuationMod.PendingAIContinuation | null;
	authenticate: (event: SubmitEvent) => Promise<void>;
	openOnboarding: (fromRegistration?: boolean | Event) => void;
	finishOnboarding: (event: SubmitEvent) => void;
	dismissOnboarding: () => void;
	openGenerate: () => void;
	openButlerControl: (target: string) => void;
	generate: (eventOrOverridePrompt?: SubmitEvent | string) => Promise<void>;
	useFirstIngredients: (items: AppState['pantry']) => Promise<void>;
	cookFromPantry: () => void;
	internetSearch: (event?: SubmitEvent) => Promise<void>;
	scanPantryPhoto: (file: File, fromContinuation?: boolean) => Promise<void>;
	refreshNutrition: () => Promise<void>;
	captureImport: (
		input: { url?: string; prompt: string; image?: string },
		signal: AbortSignal
	) => Promise<unknown>;
	restoreAIContinuation: () => void;
	dismissAIContinuation: () => void;
	closeDialog: () => void;
	handleWindowKeydown: (event: KeyboardEvent) => void;
	initKitchenSyncForTest: (
		initialUser: User,
		baseline: AppState,
		transportCalls: unknown[]
	) => void;
};

function renderPage(setup: (api: PageWorkflowApi) => void): string {
	pageSsr.sandbox.__onPageWorkflowInit = setup;
	return render(pageSsr.exports.default, {
		props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
	}).body;
}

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

type MemoryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'> & {
	writes: Array<{ key: string; value: string }>;
};

function makeMemoryStorage(): MemoryStorage {
	const store = new Map<string, string>();
	const writes: Array<{ key: string; value: string }> = [];
	return {
		writes,
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			writes.push({ key, value });
			store.set(key, value);
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
		clear: () => {
			store.clear();
		}
	};
}

function createReactiveWorkflowPage(
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
) {
	const storage = makeMemoryStorage();
	const tinyPng =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/cover-upload.ts': {
			...coverUploadMod,
			prepareAIPhoto: async () => tinyPng
		},
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ModalDialog.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/MobileDrawer.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: noopComponent },
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/ai-workflows.ts': aiWorkflowsMod,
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
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/components/RecipeDetail.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/SyncStatus.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/AIConnection.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { __esModule: true, default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			__esModule: true,
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const exports: { default?: any } = {};
	let api!: PageWorkflowApi;
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected reactive page dependency ${id}`);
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
		DOMException,
		AbortController,
		AbortSignal,
		CSS: { escape: (value: string) => value },
		File,
		Blob,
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
		localStorage: storage,
		navigator: { onLine: true },
		document: {
			documentElement: {
				dataset: {},
				classList: { toggle: () => {} }
			},
			getElementById: () => null,
			querySelector: () => null
		},
		window: {
			location: {
				href: 'http://127.0.0.1:4173/',
				assign: () => {},
				reload: () => {}
			},
			scrollTo: () => {}
		},
		fetch: fetchImpl
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPageWorkflowInit = (instance: PageWorkflowApi) => {
		api = instance;
	};
	runInNewContext(clientScriptJs, sandbox);
	const dispose = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	return { api, storage, dispose };
}

test('+page.svelte onboarding, generate, and search modals share canonical choices and enforce maxlength bounds', () => {
	const onboardingHtml = renderPage((api) => {
		api.kitchen.preferences.diet = 'Low-carb';
		api.kitchen.preferences.maxTime = 120;
		api.openOnboarding();
	});

	for (const minutes of MAX_TIME_OPTIONS) {
		assert.match(onboardingHtml, new RegExp(`name="cooking-time"[^>]*value="${minutes}"`));
	}
	assert.match(onboardingHtml, /name="cooking-time"[^>]*value="120"[^>]*checked/);
	for (const option of DIET_OPTIONS) {
		assert.match(onboardingHtml, new RegExp(`<option[^>]*value="${option.value}"`));
	}
	assert.match(onboardingHtml, /<option[^>]*value="low-carb"[^>]*selected/);
	assert.match(
		onboardingHtml,
		/id="onboarding-allergies"[^>]*maxlength="2000"|maxlength="2000"[^>]*id="onboarding-allergies"/
	);

	const generateHtml = renderPage((api) => {
		api.kitchen.preferences.diet = 'dairy-free';
		api.kitchen.preferences.maxTime = 60;
		api.openGenerate();
	});
	for (const minutes of MAX_TIME_OPTIONS) {
		assert.match(generateHtml, new RegExp(`<option[^>]*value="${minutes}"`));
	}
	assert.match(generateHtml, /<option[^>]*value="60"[^>]*selected/);
	for (const option of DIET_OPTIONS) {
		assert.match(generateHtml, new RegExp(`<option[^>]*value="${option.value}"`));
	}
	assert.match(generateHtml, /<option[^>]*value="dairy-free"[^>]*selected/);
	assert.match(
		generateHtml,
		/id="generate-allergies"[^>]*maxlength="2000"|maxlength="2000"[^>]*id="generate-allergies"/
	);
	assert.match(
		generateHtml,
		/id="generate-prompt"[^>]*maxlength="2000"|maxlength="2000"[^>]*id="generate-prompt"/
	);

	const searchHtml = renderPage((api) => {
		api.capabilities = { emailDelivery: false, recipeSearch: true };
		api.modal = 'search';
	});
	assert.match(
		searchHtml,
		/id="search-query"[^>]*maxlength="2000"|maxlength="2000"[^>]*id="search-query"/
	);
});

test('+page.svelte synchronizes onboarding and generate choices, discards Escape edits without localStorage or /api/state sync, and commits on submit', async () => {
	const statePutCalls: unknown[] = [];
	const aiBodies: Record<string, unknown>[] = [];
	const harness = createReactiveWorkflowPage(async (input, init) => {
		const url = String(input);
		if (url.endsWith('/api/ai')) {
			aiBodies.push(JSON.parse(String(init?.body ?? '{}')));
			return jsonResponse({ recipes: [{ ...generatedProviderRecipe, id: 'gen-1' }] });
		}
		if (url.includes('/api/models')) {
			return jsonResponse({ providers: [] });
		}
		return jsonResponse({ ok: true });
	});

	try {
		const { api, storage } = harness;
		const submitEvent = { preventDefault: () => {} } as SubmitEvent;

		// 1. Guest mode: normalize legacy values, round-trip every option across onboarding <-> generate
		api.user = null;
		api.kitchen = createInitialState();
		api.kitchen.preferences.diet = 'Vegetarian';
		api.kitchen.preferences.maxTime = 40;
		api.kitchen.preferences.allergies = 'peanuts';
		api.ready = true;
		api.guestPersistenceReady = true;
		await Promise.resolve();

		api.openOnboarding();
		assert.equal(api.quizDiet, 'vegetarian');
		assert.equal(api.quizTime, 45);

		// Select dairy-free + 120 in onboarding -> visible in generate
		api.quizDiet = 'dairy-free';
		api.quizTime = 120;
		api.quizAllergies = '  lactose  ';
		api.finishOnboarding(submitEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.kitchen.preferences.diet, 'dairy-free');
		assert.equal(api.kitchen.preferences.maxTime, 120);
		assert.equal(api.kitchen.preferences.allergies, 'lactose');

		// Edit onboarding draft and press Escape -> guest localStorage and kitchen.preferences stay unchanged
		const baselineGuestJson = JSON.stringify(api.kitchen.preferences);
		const trackedKitchenSnapshot = storage.getItem('flavorithm-guest-kitchen');
		assert.ok(trackedKitchenSnapshot);
		storage.writes.length = 0;

		api.openOnboarding();
		api.quizDiet = 'pescatarian';
		api.quizTime = 15;
		api.quizAllergies = 'sesame';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.modal, '');
		assert.equal(JSON.stringify(api.kitchen.preferences), baselineGuestJson);
		assert.equal(storage.getItem('flavorithm-guest-kitchen'), trackedKitchenSnapshot);
		assert.equal(
			storage.writes.filter((entry) => entry.key === 'flavorithm-guest-kitchen').length,
			0
		);

		// Edit generateDraft and press Escape -> guest localStorage and kitchen.preferences stay unchanged
		api.openGenerate();
		assert.equal(api.generateDraft.diet, 'dairy-free');
		assert.equal(api.generateDraft.maxTime, 120);
		assert.equal(api.generateDraft.allergies, 'lactose');

		api.generateDraft.diet = 'vegan';
		api.generateDraft.maxTime = 15;
		api.generateDraft.allergies = 'soy, gluten';
		assert.equal(JSON.stringify(api.kitchen.preferences), baselineGuestJson);
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.modal, '');
		assert.equal(JSON.stringify(api.kitchen.preferences), baselineGuestJson);
		assert.equal(storage.getItem('flavorithm-guest-kitchen'), trackedKitchenSnapshot);
		assert.equal(
			storage.writes.filter((entry) => entry.key === 'flavorithm-guest-kitchen').length,
			0
		);

		// 2. Signed-in mode: canceling onboarding or generate schedules zero /api/state syncs
		const signedInUser: User = {
			id: 'chef-1',
			householdId: 'house-1',
			name: 'Chef Test',
			email: 'chef@example.test'
		};
		const baselineState = createNewUserState();
		baselineState.preferences.diet = 'low-carb';
		baselineState.preferences.maxTime = 30;
		baselineState.preferences.allergies = 'tree nuts';
		baselineState.preferences.provider = 'openai';
		baselineState.preferences.model = 'gpt-4.1-mini';

		api.user = signedInUser;
		api.apiKey = 'sk-test-key';
		api.kitchen = structuredClone(baselineState);
		api.initKitchenSyncForTest(signedInUser, structuredClone(baselineState), statePutCalls);
		await Promise.resolve();
		statePutCalls.length = 0;

		// Open onboarding, mutate draft fields, press Escape -> no preference mutation or sync
		api.openOnboarding();
		api.quizTime = 60;
		api.quizDiet = 'pescatarian';
		api.quizAllergies = 'celery';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.diet, 'low-carb');
		assert.equal(api.kitchen.preferences.maxTime, 30);
		assert.equal(api.kitchen.preferences.allergies, 'tree nuts');
		assert.equal(api.kitchen.preferences.onboardingStatus, undefined);
		assert.equal(statePutCalls.length, 0);

		// Open generate via Butler control, mutate draft fields, press Escape -> no preference mutation or sync
		api.openButlerControl('generate');
		assert.equal(api.modal, 'generate');
		assert.equal(api.generateDraft.diet, 'low-carb');
		assert.equal(api.generateDraft.maxTime, 30);
		api.generateDraft.diet = 'gluten-free';
		api.generateDraft.maxTime = 15;
		api.generateDraft.allergies = 'mustard';
		api.handleWindowKeydown({ key: 'Escape' } as KeyboardEvent);
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.diet, 'low-carb');
		assert.equal(api.kitchen.preferences.maxTime, 30);
		assert.equal(api.kitchen.preferences.allergies, 'tree nuts');
		assert.equal(statePutCalls.length, 0);

		// Reopen generate, edit draft, and submit -> commits to kitchen.preferences and displays in onboarding
		api.openGenerate();
		api.generateDraft.diet = 'gluten-free';
		api.generateDraft.maxTime = 15;
		api.generateDraft.allergies = '  mustard  ';
		await api.generate(submitEvent);
		assert.equal(api.modal, '');
		assert.equal(api.kitchen.preferences.diet, 'gluten-free');
		assert.equal(api.kitchen.preferences.maxTime, 15);
		assert.equal(api.kitchen.preferences.allergies, 'mustard');
		assert.equal((aiBodies[0]?.preferences as Preferences)?.diet, 'gluten-free');
		assert.equal((aiBodies[0]?.preferences as Preferences)?.maxTime, 15);
		assert.equal((aiBodies[0]?.preferences as Preferences)?.allergies, 'mustard');

		api.openOnboarding();
		assert.equal(api.quizDiet, 'gluten-free');
		assert.equal(api.quizTime, 15);
		assert.equal(api.quizAllergies, 'mustard');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte isolates useFirstIngredients one-shot prompt from generatePrompt and searchQuery, and handles large kitchens across all AI actions', async () => {
	const observedPayloads: Record<string, unknown>[] = [];
	const previousBraveKey = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'brave-test-token';

	const harness = createReactiveWorkflowPage(async (input, init) => {
		const url = String(input);
		if (url.endsWith('/api/ai')) {
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			observedPayloads.push(body);
			// Validate every client payload directly through server runAIRequest!
			const serverResult = await runAIRequest(body, async (upstreamUrl) => {
				if (new URL(String(upstreamUrl)).origin === 'https://api.search.brave.com') {
					return jsonResponse({
						web: {
							results: [
								{
									title: 'Seasonal Soup',
									url: 'https://recipes.example.test/seasonal-soup',
									description: 'Cozy weeknight soup.'
								}
							]
						}
					});
				}
				if (body.action === 'vision') {
					return jsonResponse({
						choices: [
							{
								message: {
									content: JSON.stringify({
										ingredients: [
											{ name: 'carrots', quantity: 3, unit: 'each', category: 'Produce' }
										]
									})
								}
							}
						]
					});
				}
				if (body.action === 'nutrition') {
					return jsonResponse({
						choices: [{ message: { content: JSON.stringify(sampleNutrition) } }]
					});
				}
				return jsonResponse({
					choices: [
						{ message: { content: JSON.stringify({ recipes: [generatedProviderRecipe] }) } }
					]
				});
			});
			return jsonResponse(serverResult, 200);
		}
		if (url.includes('/api/models')) {
			return jsonResponse({ providers: [] });
		}
		return jsonResponse({ ok: true });
	});

	try {
		const { api } = harness;
		api.user = {
			id: 'chef-2',
			householdId: 'house-2',
			name: 'Chef Two',
			email: 'chef2@example.test'
		};
		api.capabilities = { emailDelivery: false, recipeSearch: true };
		api.apiKey = 'sk-live-test';

		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;

		const expiringSpinach: Ingredient = {
			id: 'exp-spinach',
			name: 'baby spinach',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: tomorrowIso
		};
		api.kitchen = {
			...createNewUserState(),
			pantry: [
				expiringSpinach,
				...Array.from({ length: 300 }, (_, i) => ({
					id: `p-${i}`,
					name: `stocked-item-${i}-${'z'.repeat(150)}`.slice(0, 200),
					quantity: 1,
					unit: 'each',
					category: 'Pantry-' + 'c'.repeat(80)
				}))
			],
			preferences: {
				...structuredClone(defaultPreferences),
				allergies: 'peanuts, shellfish, '.repeat(30), // 600 chars
				provider: 'openai',
				model: 'gpt-4.1-mini'
			}
		};

		// 1. useFirstIngredients sends one-shot expiring prompt while leaving generatePrompt and searchQuery empty
		await api.useFirstIngredients([expiringSpinach]);
		assert.equal(api.generatePrompt, '');
		assert.equal(api.searchQuery, '');
		assert.equal(observedPayloads.length, 1);
		assert.equal(observedPayloads[0].action, 'generate');
		assert.match(String(observedPayloads[0].prompt), /Use these ingredients first.*baby spinach/);
		assert.equal((observedPayloads[0].pantry as Ingredient[])[0].name, 'baby spinach');
		assert.equal((observedPayloads[0].pantry as Ingredient[]).length, MAX_AI_PANTRY_ITEMS);
		assert.equal(
			(observedPayloads[0].preferences as Preferences).allergies,
			api.kitchen.preferences.allergies.trim()
		);

		// 2. cookFromPantry also leaves generatePrompt and searchQuery untouched
		api.cookFromPantry();
		assert.equal(api.generatePrompt, '');
		assert.equal(api.searchQuery, '');

		// 3. Opening search and running internetSearch() with empty searchQuery uses default fallback, NOT expiring prompt
		api.modal = 'search';
		await api.internetSearch();
		assert.equal(observedPayloads.length, 2);
		assert.deepEqual(observedPayloads[1], {
			action: 'search',
			prompt: DEFAULT_SEARCH_QUERY
		});
		assert.equal(api.searchResults.length, 1);

		// 4. Long >2000-char drafts in generatePrompt + 600-char allergies + 301 pantry items cause zero 400 errors across vision, nutrition, search, and generate
		api.generatePrompt = 'lemony garlic pasta '.repeat(130); // 2,600 chars
		api.searchQuery = 'crispy tofu bowls '.repeat(130); // 2,340 chars

		const photo = new File([new Uint8Array([1, 2, 3])], 'shelf.jpg', { type: 'image/jpeg' });
		await api.scanPantryPhoto(photo);
		assert.equal(observedPayloads[2].action, 'vision');
		assert.equal('prompt' in observedPayloads[2], false);
		assert.equal('pantry' in observedPayloads[2], false);
		assert.equal('preferences' in observedPayloads[2], false);

		api.selected = api.kitchen.recipes[0];
		await api.refreshNutrition();
		assert.equal(observedPayloads[3].action, 'nutrition');
		assert.equal('prompt' in observedPayloads[3], false);
		assert.equal('pantry' in observedPayloads[3], false);
		assert.equal('preferences' in observedPayloads[3], false);

		await api.internetSearch();
		assert.equal(observedPayloads[4].action, 'search');
		assert.equal((observedPayloads[4].prompt as string).length, MAX_AI_PROMPT_LENGTH);

		api.openGenerate();
		await api.generate();
		assert.equal(observedPayloads[5].action, 'generate');
		assert.equal((observedPayloads[5].prompt as string).length, MAX_AI_PROMPT_LENGTH);
	} finally {
		harness.dispose();
		if (previousBraveKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previousBraveKey;
	}
});

test('+page.svelte preserves host-AI opt-in (#100), error/quota guards (#127), explicit personal-AI selection (#134), and one-shot continuation', async () => {
	const aiPayloads: Record<string, unknown>[] = [];
	const importPayloads: Record<string, unknown>[] = [];
	let hostAvailableOnServer = true;
	let returnRateLimitOnce = false;

	const harness = createReactiveWorkflowPage(async (input, init) => {
		const url = String(input);
		if (url.endsWith('/api/connections/chatgpt') || url.endsWith('/api/connections')) {
			return jsonResponse({
				configured: true,
				mode: 'oauth',
				host: hostAvailableOnServer ? { model: 'gpt-5-codex' } : null,
				accounts: []
			});
		}
		if (url.endsWith('/api/recipe-import')) {
			importPayloads.push(JSON.parse(String(init?.body ?? '{}')));
			return jsonResponse({ recipe: { ...generatedProviderRecipe, id: 'imp-1' }, assumptions: [] });
		}
		if (url.endsWith('/api/ai')) {
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			aiPayloads.push(body);
			if (returnRateLimitOnce) {
				returnRateLimitOnce = false;
				return new Response(
					JSON.stringify({ error: 'Upstream rate limit reached.', code: 'provider_rate_limit' }),
					{
						status: 429,
						headers: { 'content-type': 'application/json', 'retry-after': '45' }
					}
				);
			}
			if (body.usePersonalAI === false && !hostAvailableOnServer) {
				return jsonResponse(
					{ error: 'Host AI is no longer shared.', code: 'host_ai_unavailable' },
					400
				);
			}
			return jsonResponse({
				recipes: [{ ...generatedProviderRecipe, id: `gen-${aiPayloads.length}` }]
			});
		}
		if (url.includes('/api/models')) {
			return jsonResponse({
				providers: [
					{
						id: 'openai',
						name: 'OpenAI',
						supported: true,
						models: [
							{
								id: 'gpt-4.1-mini',
								name: 'GPT-4.1 mini',
								vision: true,
								reasoning: { efforts: ['low', 'high'], toggle: false }
							}
						]
					}
				]
			});
		}
		return jsonResponse({ ok: true });
	});

	try {
		const { api } = harness;
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
		const expiringHerbs: Ingredient = {
			id: 'exp-herbs',
			name: 'fresh cilantro',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce',
			expires: tomorrowIso
		};

		// 1. Guest one-shot continuation via useFirstIngredients: dismiss leaves generatePrompt untouched; restore runs one-shot without opening modal
		api.user = null;
		api.kitchen = {
			...createInitialState(),
			pantry: [expiringHerbs]
		};
		await api.useFirstIngredients([expiringHerbs]);
		assert.equal(api.modal, 'auth');
		assert.deepEqual(JSON.parse(JSON.stringify(api.pendingAIContinuation)), {
			kind: 'generate',
			prompt:
				'Use these ingredients first, prioritizing them because they are expiring: fresh cilantro. Build a practical recipe that uses as much of them as possible while following my preferences.',
			oneShot: true
		});
		api.dismissAIContinuation();
		assert.equal(api.generatePrompt, '');
		assert.equal(api.modal, '');

		await api.useFirstIngredients([expiringHerbs]);
		assert.equal(api.pendingAIContinuation?.kind, 'generate');

		// Sign in with shared Host AI opted in (#100) AND personal AI also configured
		api.user = {
			id: 'chef-host',
			householdId: 'house-host',
			name: 'Chef Host',
			email: 'host@example.test'
		};
		api.apiKey = 'sk-personal-key';
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4.1-mini';
		api.kitchen.preferences.reasoning = { effort: 'high' };
		api.kitchen.preferences.usePersonalAI = false;
		api.chatGPT = {
			configured: true,
			mode: 'oauth',
			host: { model: 'gpt-5-codex' },
			accounts: []
		};
		api.providers = [
			{
				id: 'openai',
				name: 'OpenAI',
				supported: true,
				models: [
					{
						id: 'gpt-4.1-mini',
						name: 'GPT-4.1 mini',
						vision: true,
						reasoning: { efforts: ['low', 'high'], toggle: false }
					}
				]
			}
		];

		api.restoreAIContinuation();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(api.modal, '');
		assert.equal(api.generatePrompt, '');
		assert.equal(aiPayloads.length, 1);
		assert.equal(aiPayloads[0].usePersonalAI, false);
		assert.equal(aiPayloads[0].connectionId, 'host-chatgpt');
		assert.equal(aiPayloads[0].provider, 'chatgpt');
		assert.equal(aiPayloads[0].model, 'gpt-5-codex');
		assert.equal('apiKey' in aiPayloads[0], false);
		assert.equal('reasoning' in aiPayloads[0], false);

		// 2. Explicit personal-AI selection (#134): when usePersonalAI is true, both generate and standalone URL import bypass Host AI
		api.kitchen.preferences.usePersonalAI = true;
		api.openGenerate();
		api.generatePrompt = 'quick weeknight noodles';
		await api.generate();
		assert.equal(aiPayloads.length, 2);
		assert.equal(aiPayloads[1].usePersonalAI, true);
		assert.equal(aiPayloads[1].provider, 'openai');
		assert.equal(aiPayloads[1].model, 'gpt-4.1-mini');
		assert.equal(aiPayloads[1].apiKey, 'sk-personal-key');
		assert.deepEqual(aiPayloads[1].reasoning, { effort: 'high' });
		assert.equal('connectionId' in aiPayloads[1], false);
		assert.equal(api.generatePrompt, '');

		await api.captureImport(
			{ url: 'https://recipes.example.test/noodles', prompt: '' },
			new AbortController().signal
		);
		assert.equal(importPayloads.length, 1);
		assert.equal(importPayloads[0].usePersonalAI, true);
		assert.equal(importPayloads[0].provider, 'openai');
		assert.equal(importPayloads[0].apiKey, 'sk-personal-key');
		assert.equal('connectionId' in importPayloads[0], false);

		// 3. Host AI stop fallback (#100): if host AI stops mid-session, ai() refreshes /api/connections and falls back to personal AI
		api.kitchen.preferences.usePersonalAI = false;
		delete api.kitchen.preferences.reasoning;
		hostAvailableOnServer = false;
		api.openGenerate();
		api.generatePrompt = 'herby roast chicken';
		await api.generate();
		assert.equal(aiPayloads.length, 4);
		assert.equal(aiPayloads[2].usePersonalAI, false);
		assert.equal(aiPayloads[2].connectionId, 'host-chatgpt');
		assert.equal(aiPayloads[3].usePersonalAI, true);
		assert.equal(aiPayloads[3].provider, 'openai');
		assert.equal(aiPayloads[3].apiKey, 'sk-personal-key');
		// Catalog reasoner default headroom {} (#127)
		assert.deepEqual(aiPayloads[3].reasoning, {});

		// 4. Route error/quota handling & omitted-model guard (#127): 429 Retry-After formats wait, preserves generatePrompt until closeDialog
		api.kitchen.preferences.model = 'retired-model-id';
		const omittedHtml = renderPage((ssrApi) => {
			ssrApi.user = JSON.parse(JSON.stringify(api.user));
			ssrApi.kitchen = JSON.parse(JSON.stringify(api.kitchen));
			ssrApi.providers = JSON.parse(JSON.stringify(api.providers));
			ssrApi.openGenerate();
		});
		assert.match(omittedHtml, /id="generate-omitted-model-help"/);

		returnRateLimitOnce = true;
		api.openGenerate();
		api.generatePrompt = 'keep my draft after 429';
		await api.generate();
		assert.match(api.error, /Upstream rate limit reached\. Try again in 45 seconds\./);
		assert.equal(api.generatePrompt, 'keep my draft after 429');
		assert.equal(api.modal, 'generate');

		api.closeDialog();
		assert.equal(api.modal, '');
		assert.equal(api.generatePrompt, '');
	} finally {
		harness.dispose();
	}
});

test('+page.svelte preserves saved allergy notes above 500 characters in full across direct and resumed generation, and stops oversized notes without partial sends', async () => {
	const trailingAllergen = ', severe lupin and brazil nut allergy';
	const savedLongAllergies = `${'peanuts, tree nuts, shellfish, sesame, soy, '.repeat(19).trim()}${trailingAllergen}`;
	assert.ok(
		savedLongAllergies.length > 500 && savedLongAllergies.length <= MAX_PERSISTED_ALLERGIES_LENGTH,
		`expected savedLongAllergies (${savedLongAllergies.length}) to be between 501 and 2,000 chars`
	);

	const persistedAccountState: AppState = {
		...createNewUserState(),
		preferences: {
			...structuredClone(defaultPreferences),
			diet: 'vegetarian',
			maxTime: 45,
			allergies: savedLongAllergies,
			onboardingStatus: 'completed',
			provider: 'openai',
			model: 'gpt-4.1-mini'
		}
	};
	assert.ok(
		validateAppState(persistedAccountState),
		'expected saved >500-char allergy state to pass server validateAppState'
	);

	const signedInUser: User = {
		id: 'chef-allergy',
		householdId: 'house-allergy',
		name: 'Chef Safe',
		email: 'safe@example.test'
	};

	let serverStateForLogin: AppState = structuredClone(persistedAccountState);
	let hostShared = true;
	const aiRequests: Record<string, unknown>[] = [];
	const upstreamPromptBodies: string[] = [];

	const harness = createReactiveWorkflowPage(async (input, init) => {
		const url = String(input);
		if (url.endsWith('/api/auth')) {
			return jsonResponse({ user: signedInUser });
		}
		if (url.endsWith('/api/state') && (!init?.method || init.method === 'GET')) {
			return new Response(JSON.stringify({ state: serverStateForLogin }), {
				status: 200,
				headers: { 'Content-Type': 'application/json', ETag: '"etag-saved-allergies"' }
			});
		}
		if (url.endsWith('/api/state') && init?.method === 'PUT') {
			const parsed = JSON.parse(String(init.body ?? '{}')) as { state: AppState };
			serverStateForLogin = parsed.state;
			return new Response(JSON.stringify({ state: parsed.state }), {
				status: 200,
				headers: { 'Content-Type': 'application/json', ETag: '"etag-saved-allergies-2"' }
			});
		}
		if (url.endsWith('/api/connections/chatgpt') || url.endsWith('/api/connections')) {
			return jsonResponse({
				configured: true,
				mode: 'oauth',
				host: hostShared ? { model: 'gpt-5-codex' } : null,
				accounts: []
			});
		}
		if (url.includes('/api/models')) {
			return jsonResponse({ providers: [] });
		}
		if (url.endsWith('/api/ai')) {
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			aiRequests.push(body);
			// Verify personal-AI requests directly through server runAIRequest to confirm full prompt delivery
			if (body.provider !== 'chatgpt') {
				const result = await runAIRequest(body, async (_upstreamUrl, upstreamInit) => {
					upstreamPromptBodies.push(String(upstreamInit?.body ?? ''));
					return jsonResponse({
						choices: [
							{ message: { content: JSON.stringify({ recipes: [generatedProviderRecipe] }) } }
						]
					});
				});
				return jsonResponse(result, 200);
			}
			return jsonResponse({
				recipes: [{ ...generatedProviderRecipe, id: `host-gen-${aiRequests.length}` }]
			});
		}
		return jsonResponse({ ok: true });
	});

	try {
		const { api } = harness;
		const submitEvent = { preventDefault: () => {} } as SubmitEvent;
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
		const expiringKale: Ingredient = {
			id: 'exp-kale',
			name: 'lacinato kale',
			quantity: 1,
			unit: 'bunch',
			category: 'Produce',
			expires: tomorrowIso
		};

		// 1. Direct generation (modal + one-shot useFirstIngredients) with saved >500-char allergies sends full text intact
		hostShared = false;
		api.user = signedInUser;
		api.apiKey = 'sk-allergy-direct';
		api.kitchen = structuredClone(persistedAccountState);
		api.kitchen.pantry = [expiringKale];

		api.openGenerate();
		assert.equal(api.generateDraft.allergies, savedLongAllergies);
		api.generatePrompt = 'cozy lentil dinner';
		await api.generate(submitEvent);

		assert.equal(api.kitchen.preferences.allergies, savedLongAllergies);
		assert.equal(aiRequests.length, 1);
		assert.equal((aiRequests[0].preferences as Preferences).allergies, savedLongAllergies);
		assert.ok(upstreamPromptBodies[0]?.includes(trailingAllergen));

		await api.useFirstIngredients([expiringKale]);
		assert.equal(api.kitchen.preferences.allergies, savedLongAllergies);
		assert.equal(aiRequests.length, 2);
		assert.equal((aiRequests[1].preferences as Preferences).allergies, savedLongAllergies);
		assert.ok(upstreamPromptBodies[1]?.includes(trailingAllergen));

		// 2. Resumed generation after guest login loads >500-char saved allergies from /api/state (one-shot auto-resume)
		hostShared = true;
		serverStateForLogin = {
			...structuredClone(persistedAccountState),
			pantry: [expiringKale]
		};
		api.user = null;
		api.apiKey = '';
		api.kitchen = {
			...createInitialState(),
			pantry: [expiringKale]
		};
		await api.useFirstIngredients([expiringKale]);
		assert.equal(api.modal, 'auth');
		assert.equal(api.pendingAIContinuation?.kind, 'generate');
		assert.equal(aiRequests.length, 2);

		api.authMode = 'login';
		api.email = signedInUser.email;
		api.password = 'correct-horse-battery';
		await api.authenticate(submitEvent);
		await new Promise((resolve) => setTimeout(resolve, 15));

		assert.equal(api.kitchen.preferences.allergies, savedLongAllergies);
		assert.equal(aiRequests.length, 3);
		assert.equal((aiRequests[2].preferences as Preferences).allergies, savedLongAllergies);

		// 3. Resumed modal generation after guest login (with guest maxTime filter) keeps saved >500-char allergies intact
		api.user = null;
		api.apiKey = '';
		api.chatGPT = { configured: true, mode: 'oauth', host: null, accounts: [] };
		api.kitchen = createInitialState();
		api.openGenerate();
		api.generateDraft.maxTime = 30;
		api.generatePrompt = 'crispy chickpea bowl';
		await api.generate(submitEvent);
		assert.equal(api.modal, 'auth');

		api.authMode = 'login';
		api.email = signedInUser.email;
		api.password = 'correct-horse-battery';
		await api.authenticate(submitEvent);
		assert.equal(api.modal, 'generate');
		assert.equal(api.generateDraft.maxTime, 30);
		assert.equal(api.generateDraft.allergies, savedLongAllergies);
		assert.equal(api.kitchen.preferences.allergies, savedLongAllergies);

		await api.generate(submitEvent);
		assert.equal(aiRequests.length, 4);
		assert.equal((aiRequests[3].preferences as Preferences).allergies, savedLongAllergies);
		assert.equal(api.kitchen.preferences.allergies, savedLongAllergies);

		// 4. Resumed generation after signed-in Settings AI setup sends full >500-char saved allergies
		hostShared = false;
		api.chatGPT = { configured: true, mode: 'oauth', host: null, accounts: [] };
		api.apiKey = '';
		api.openGenerate();
		api.generatePrompt = 'weeknight roasted vegetables';
		await api.generate(submitEvent);
		assert.equal(api.modal, 'settings');
		assert.equal(api.pendingAIContinuation?.kind, 'generate');
		assert.equal(aiRequests.length, 4);

		api.apiKey = 'sk-resumed-key';
		api.restoreAIContinuation();
		assert.equal(api.modal, 'generate');
		assert.equal(api.generateDraft.allergies, savedLongAllergies);
		await api.generate(submitEvent);
		assert.equal(aiRequests.length, 5);
		assert.equal((aiRequests[4].preferences as Preferences).allergies, savedLongAllergies);
		assert.ok(upstreamPromptBodies[2]?.includes(trailingAllergen));

		// 5. Fail-closed guard above request contract (>2,000 chars): keeps saved text intact and sends zero partial allergy requests across direct and resumed generation
		const oversizedAllergies = `${'peanuts, tree nuts, shellfish, sesame, '.repeat(55)}anaphylactic to mustard seed`;
		assert.ok(oversizedAllergies.length > MAX_AI_ALLERGIES_LENGTH);
		const countBeforeOversized = aiRequests.length;

		api.kitchen.preferences.allergies = oversizedAllergies;
		api.openGenerate();
		assert.equal(api.generateDraft.allergies, oversizedAllergies);
		await api.generate(submitEvent);
		assert.equal(aiRequests.length, countBeforeOversized);
		assert.equal(api.kitchen.preferences.allergies, oversizedAllergies);
		assert.equal(api.modal, 'generate');
		assert.match(api.generateAllergiesError, /2,000 characters or fewer/);
		assert.match(api.toast, /2,000 characters or fewer/);

		const oversizedErrorHtml = renderPage((ssrApi) => {
			ssrApi.kitchen.preferences.allergies = oversizedAllergies;
			ssrApi.openGenerate();
			ssrApi.formSubmitted = true;
		});
		assert.match(oversizedErrorHtml, /id="generate-allergies"[^>]*aria-invalid="true"/);
		assert.match(oversizedErrorHtml, /id="generate-allergies-error"[^>]*role="alert"/);

		// Direct one-shot useFirstIngredients also stops without sending partial allergy text
		api.closeDialog();
		assert.equal(api.modal, '');
		await api.useFirstIngredients([expiringKale]);
		assert.equal(aiRequests.length, countBeforeOversized);
		assert.equal(api.kitchen.preferences.allergies, oversizedAllergies);
		assert.equal(api.modal, 'generate');
		assert.match(api.generateAllergiesError, /2,000 characters or fewer/);

		// Resumed one-shot continuation also stops without sending partial allergy text
		api.closeDialog();
		api.pendingAIContinuation = {
			kind: 'generate',
			prompt: 'Use expiring kale tonight',
			oneShot: true
		};
		api.restoreAIContinuation();
		await new Promise((resolve) => setTimeout(resolve, 15));
		assert.equal(aiRequests.length, countBeforeOversized);
		assert.equal(api.kitchen.preferences.allergies, oversizedAllergies);
		assert.equal(api.modal, 'generate');
		assert.match(api.generateAllergiesError, /2,000 characters or fewer/);
	} finally {
		harness.dispose();
	}
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
	AI_ALLERGIES_MAX_LENGTH,
	AI_INGREDIENT_CATEGORY_MAX_LENGTH,
	AI_INGREDIENT_EXPIRES_MAX_LENGTH,
	AI_INGREDIENT_NAME_MAX_LENGTH,
	AI_PANTRY_MAX_ITEMS,
	AI_PROMPT_MAX_LENGTH,
	DEFAULT_SEARCH_QUERY,
	buildCookFromPantryPrompt,
	buildUseFirstPrompt,
	clampText,
	hasOversizedGenerateAllergies,
	normalizeGenerateContext,
	normalizeSearchPrompt,
	validateGenerateAllergies
} from '../src/lib/ai-requests.ts';
import { createInitialState } from '../src/lib/data.ts';
import { AIRequestError, runAIRequest } from '../src/lib/server/ai.ts';
import { getState, getStateEtag, registerUser, saveState } from '../src/lib/server/db.ts';
import { validateKitchenState } from '../src/lib/state-schema.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import * as aiRoute from '../src/routes/api/ai/+server.ts';
import { handle } from '../src/hooks.server.ts';

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

const sampleGeneratedRecipe = {
	title: 'Crisp Spinach Skillet',
	description: 'Quick weeknight greens with garlic and lemon.',
	image: '',
	time: 20,
	servings: 2,
	difficulty: 'Simple',
	cuisine: 'Mediterranean',
	tags: ['Quick', 'Vegetarian'],
	ingredients: [
		{ name: 'Baby spinach', quantity: 200, unit: 'g' },
		{ name: 'Garlic', quantity: 2, unit: 'each' }
	],
	steps: ['Warm olive oil with sliced garlic.', 'Wilt spinach and finish with lemon juice.'],
	nutrition: {
		calories: 210,
		fat: 11,
		saturatedFat: 1.5,
		sodium: 280,
		carbs: 18,
		fiber: 5,
		sugar: 2,
		protein: 9
	}
};

function makeFullBoundsKitchen(_now = new Date('2026-05-10T12:00:00.000Z')): AppState {
	const base = createInitialState();
	const longCategory = 'C'.repeat(90); // Valid in /api/state (<=100), exceeds /api/ai (<=60)
	const longNamePrefix = 'Organic Farmers Market Selection ';
	const longAllergies = 'peanuts, tree nuts, shellfish, sesame, mustard, lupin, '
		.repeat(37)
		.slice(0, 2_000);

	const pantry: AppState['pantry'] = [];
	for (let i = 0; i < 495; i += 1) {
		pantry.push({
			id: `pantry-${i}`,
			name: `${longNamePrefix}Item ${i} ${'N'.repeat(140)}`.slice(0, 180),
			quantity: 2,
			unit: 'pack',
			category: longCategory,
			expires: i % 2 === 0 ? '2026-06-15' : undefined
		});
	}
	// Add expired, depleted, soon-expiring, and priority items near the end of the 500-item pantry
	pantry.push(
		{
			id: 'expired-milk',
			name: 'Expired Milk',
			quantity: 1,
			unit: 'l',
			category: longCategory,
			expires: '2026-05-01'
		},
		{
			id: 'depleted-rice',
			name: 'Depleted Rice',
			quantity: 0,
			unit: 'kg',
			category: longCategory,
			expires: '2026-08-01'
		},
		{
			id: 'soon-spinach',
			name: 'Baby Spinach',
			quantity: 1,
			unit: 'bag',
			category: longCategory,
			expires: '2026-05-11'
		},
		{
			id: 'soon-herbs',
			name: 'Fresh Cilantro',
			quantity: 1,
			unit: 'bunch',
			category: longCategory,
			expires: '2026-05-12'
		},
		{
			id: 'priority-tofu',
			name: 'Firm Tofu',
			quantity: 400,
			unit: 'g',
			category: longCategory,
			expires: '2026-05-25   ' + ' '.repeat(35) // valid <=50 in /api/state, trims cleanly
		}
	);
	assert.equal(pantry.length, 500);

	const baseRecipe: Recipe = {
		...base.recipes[0],
		id: 'recipe-rated-1',
		rating: 5,
		saved: true
	};

	return {
		...base,
		pantry,
		recipes: [baseRecipe],
		preferences: {
			...base.preferences,
			allergies: longAllergies,
			complexity: 'S'.repeat(95),
			theme: 'nosh',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			usePersonalAI: true
		}
	};
}

test('normalizeGenerateContext prioritizes urgent non-expired pantry items, blocks oversized allergy notes above 2,000 chars, and sends full <=2,000-char allergy notes untouched', () => {
	const now = new Date('2026-05-10T12:00:00.000Z');
	const kitchen = makeFullBoundsKitchen(now);
	assert.ok(validateKitchenState(kitchen), 'expected 500-item kitchen to pass /api/state schema');
	assert.equal(kitchen.pantry.length, 500);
	assert.equal(kitchen.pantry[0].category.length, 90);
	assert.equal(kitchen.preferences.allergies.length, 2_000);
	assert.equal(AI_ALLERGIES_MAX_LENGTH, 2_000);
	assert.equal(hasOversizedGenerateAllergies(kitchen.preferences.allergies), false);
	assert.equal(hasOversizedGenerateAllergies('a'.repeat(AI_ALLERGIES_MAX_LENGTH)), false);
	assert.equal(hasOversizedGenerateAllergies('peanuts, shellfish'), false);
	assert.equal(validateGenerateAllergies(kitchen.preferences.allergies), '');

	const oversizedAllergies = 'peanuts, tree nuts, shellfish, sesame, mustard, lupin, '
		.repeat(46)
		.slice(0, 2_500);
	assert.equal(hasOversizedGenerateAllergies(oversizedAllergies), true);
	assert.match(
		validateGenerateAllergies(oversizedAllergies),
		/2,500 characters.*Edit them to 2,000 characters or fewer/
	);

	const oversizedKitchen: AppState = {
		...kitchen,
		preferences: {
			...kitchen.preferences,
			allergies: oversizedAllergies
		}
	};
	assert.throws(
		() => normalizeGenerateContext(oversizedKitchen, 'quick dinner', ['priority-tofu'], now),
		/2,500 characters.*Edit them to 2,000 characters or fewer/
	);
	// Caller state is never mutated when blocked
	assert.equal(oversizedKitchen.preferences.allergies.length, 2_500);

	const normalized = normalizeGenerateContext(
		kitchen,
		`  ${'quick dinner '.repeat(200)}  `,
		['priority-tofu'],
		now
	);

	assert.equal(normalized.pantry.length, AI_PANTRY_MAX_ITEMS);
	assert.equal(normalized.pantry[0]?.name, 'Firm Tofu');
	assert.equal(normalized.pantry[1]?.name, 'Baby Spinach');
	assert.equal(normalized.pantry[2]?.name, 'Fresh Cilantro');
	assert.equal(
		normalized.pantry.some((item) => item.name === 'Expired Milk' || item.name === 'Depleted Rice'),
		false
	);
	for (const item of normalized.pantry) {
		assert.ok(item.name.length >= 1 && item.name.length <= AI_INGREDIENT_NAME_MAX_LENGTH);
		assert.ok(item.category.length <= AI_INGREDIENT_CATEGORY_MAX_LENGTH);
		if (item.expires !== undefined) {
			assert.ok(item.expires.length <= AI_INGREDIENT_EXPIRES_MAX_LENGTH);
		}
	}

	assert.equal(normalized.preferences.allergies, kitchen.preferences.allergies);
	assert.equal(normalized.preferences.complexity.length, 80);
	assert.ok(normalized.prompt.length <= AI_PROMPT_MAX_LENGTH);
});

test('prompt builders preserve exact copy for normal inputs, bound oversized lists to 2000 chars, and avoid lone surrogates', () => {
	assert.equal(
		buildUseFirstPrompt(['Spinach', 'Mushrooms']),
		'Use these ingredients first, prioritizing them because they are expiring: Spinach, Mushrooms. Build a practical recipe that uses as much of them as possible while following my preferences.'
	);
	assert.equal(
		buildCookFromPantryPrompt(['Chickpeas', 'Tahini']),
		'Build practical recipes around what is currently in my pantry: Chickpeas, Tahini.'
	);
	assert.equal(buildCookFromPantryPrompt([]), '');

	const hugeNames = Array.from({ length: 30 }, (_, idx) => `Ingredient-${idx}-${'x'.repeat(180)}`);
	const boundedUseFirst = buildUseFirstPrompt(hugeNames);
	assert.ok(boundedUseFirst.length <= AI_PROMPT_MAX_LENGTH);
	assert.match(boundedUseFirst, /Build a practical recipe/);

	const boundedCook = buildCookFromPantryPrompt(hugeNames);
	assert.ok(boundedCook.length <= AI_PROMPT_MAX_LENGTH);
	assert.ok(boundedCook.endsWith('.'));

	assert.equal(normalizeSearchPrompt(''), DEFAULT_SEARCH_QUERY);
	assert.equal(normalizeSearchPrompt('   '), DEFAULT_SEARCH_QUERY);
	assert.equal(normalizeSearchPrompt('  miso ramen  '), 'miso ramen');
	assert.equal(normalizeSearchPrompt('q'.repeat(2_500)).length, AI_PROMPT_MAX_LENGTH);

	// Surrogate pair safety: 🚀 is 2 UTF-16 code units (\uD83D\uDE80)
	const clampedEmoji = clampText('abcd🚀ef', 5);
	assert.equal(clampedEmoji, 'abcd');
});

test('discriminated-union AIRequestSchema and POST /api/ai succeed with HTTP 200 for vision, nutrition, search, and normalized generate when saved kitchen uses full /api/state bounds', async () => {
	const previousBrave = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'brave-scoped-key';

	const registered = await registerUser(
		'Scoped AI Chef',
		`scoped-ai-${Date.now()}@example.test`,
		'ScopedChefPass123!'
	);
	const oversizedKitchen = makeFullBoundsKitchen();
	const hasExisting = Boolean(getState(registered.user));
	saveState(
		registered.user,
		oversizedKitchen,
		hasExisting
			? { ifMatch: getStateEtag(registered.user), ifNoneMatch: null }
			: { ifMatch: null, ifNoneMatch: '*' }
	);

	const tinyPng =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

	const mockFetch: typeof fetch = async (input) => {
		const url = String(input);
		const parsedUrl = new URL(url);
		if (
			parsedUrl.origin === 'https://api.search.brave.com' &&
			parsedUrl.pathname === '/res/v1/web/search'
		) {
			return jsonResponse({
				web: {
					results: [
						{
							title: 'Herb Pasta',
							url: 'https://recipes.example/herb-pasta',
							description: 'Bright weeknight pasta.'
						}
					]
				}
			});
		}
		if (url === 'https://api.openai.com/v1/chat/completions') {
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								ingredients: [{ name: 'Spinach', quantity: 1, unit: 'bunch', category: 'Produce' }],
								calories: 320,
								fat: 12,
								saturatedFat: 2,
								sodium: 410,
								carbs: 38,
								fiber: 6,
								sugar: 4,
								protein: 14,
								recipes: [sampleGeneratedRecipe]
							})
						}
					}
				]
			});
		}
		throw new Error(`Unexpected upstream URL: ${url}`);
	};

	async function postAI(payload: Record<string, unknown>): Promise<Response> {
		const url = 'http://localhost/api/ai';
		const request = new Request(url, {
			method: 'POST',
			headers: {
				origin: 'http://localhost',
				'content-type': 'application/json',
				cookie: `flavorithm_session=${registered.token}`
			},
			body: JSON.stringify(payload)
		});
		const event: any = {
			request,
			url: new URL(url),
			locals: {},
			fetch: mockFetch,
			getClientAddress: () => '127.0.0.1',
			cookies: {
				get: (name: string) => (name === 'flavorithm_session' ? registered.token : undefined),
				set: () => {},
				delete: () => {}
			}
		};
		return handle({
			event,
			resolve: async () => aiRoute.POST(event)
		});
	}

	try {
		// 1. Scoped vision request succeeds with HTTP 200 (and even ignores unconsumed kitchen fields if present)
		const visionRes = await postAI({
			action: 'vision',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'test-openai-key',
			image: tinyPng,
			pantry: oversizedKitchen.pantry,
			preferences: oversizedKitchen.preferences
		});
		assert.equal(visionRes.status, 200);
		const visionBody = await visionRes.json();
		assert.equal(visionBody.ingredients[0].name, 'Spinach');

		// 2. Scoped nutrition request succeeds with HTTP 200
		const nutritionRes = await postAI({
			action: 'nutrition',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'test-openai-key',
			recipe: oversizedKitchen.recipes[0],
			pantry: oversizedKitchen.pantry,
			preferences: oversizedKitchen.preferences
		});
		assert.equal(nutritionRes.status, 200);
		const nutritionBody = await nutritionRes.json();
		assert.equal(nutritionBody.calories, 320);

		// 3. Scoped search request succeeds with HTTP 200 and enforces prompt <= 2000
		const searchRes = await postAI({
			action: 'search',
			prompt: 'herb pasta'
		});
		assert.equal(searchRes.status, 200);
		const searchBody = await searchRes.json();
		assert.equal(searchBody.results[0].title, 'Herb Pasta');

		await assert.rejects(
			() => runAIRequest({ action: 'search', prompt: 's'.repeat(2_001) }, mockFetch),
			(err: unknown) => err instanceof AIRequestError && err.status === 400
		);

		// 4. Generate blocks when allergies exceed 2,000 chars, and succeeds with full 2,000-char notes untouched
		assert.throws(
			() =>
				normalizeGenerateContext(
					{
						...oversizedKitchen,
						preferences: { ...oversizedKitchen.preferences, allergies: 'a'.repeat(2_001) }
					},
					'fast tofu stir-fry',
					['priority-tofu']
				),
			/Edit them to 2,000 characters or fewer/
		);
		const normalizedGenerate = normalizeGenerateContext(oversizedKitchen, 'fast tofu stir-fry', [
			'priority-tofu'
		]);
		assert.equal(normalizedGenerate.preferences.allergies.length, 2_000);
		assert.equal(normalizedGenerate.preferences.allergies, oversizedKitchen.preferences.allergies);
		const generateRes = await postAI({
			action: 'generate',
			usePersonalAI: true,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'test-openai-key',
			...normalizedGenerate
		});
		assert.equal(generateRes.status, 200);
		const generateBody = await generateRes.json();
		assert.equal(generateBody.recipes[0].title, 'Crisp Spinach Skillet');

		await assert.rejects(
			() =>
				runAIRequest(
					{
						action: 'generate',
						provider: 'openai',
						model: 'gpt-4.1-mini',
						apiKey: 'test-openai-key',
						preferences: {
							...oversizedKitchen.preferences,
							allergies: 'a'.repeat(2_001)
						}
					},
					mockFetch
				),
			(err: unknown) =>
				err instanceof AIRequestError && err.status === 400 && err.message === 'Invalid AI request.'
		);
	} finally {
		if (previousBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previousBrave;
	}
});

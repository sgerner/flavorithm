import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { beforeEach, test } from 'node:test';
import { buildAIPayload } from '../src/lib/ai-connections.ts';
import { createInitialState } from '../src/lib/data.ts';
import { normalizeDiet } from '../src/lib/discovery.ts';
import { ChatGPTInferenceError } from '../src/lib/server/chatgpt-inference.ts';
import {
	AIRequestError,
	AIRequestSchema,
	aiValidation,
	fetchCaptureRecipePage,
	getPublicModelCatalog,
	getSupportedModels,
	importRecipeFromUrl,
	normalizeAnthropicJsonSchema,
	normalizeDraftDurations,
	normalizeRecipeSearchQuery,
	parseAIRequest,
	parseDataImage,
	parseModelJson,
	readPublicModelCatalogVariant,
	resolveChatGPTModelCatalog,
	resetPublicModelCatalogCache,
	runAIRequest,
	transformModelCatalog,
	validateAIRequest,
	validateCaptureRecipeUrl,
	withHostAIOverride
} from '../src/lib/server/ai.ts';
import { codexSubscriptionFetch } from '../src/lib/server/codex-device.ts';
import { evictChatGPTModelCatalog } from '../src/lib/server/chatgpt-inference.ts';

beforeEach(() => resetPublicModelCatalogCache());

const nutrition = {
	calories: 420,
	fat: 14,
	saturatedFat: 4,
	sodium: 520,
	carbs: 48,
	fiber: 8,
	sugar: 7,
	protein: 22
};

const generatedRecipe = {
	title: 'Chickpea Tomato Skillet',
	description: 'A quick tomato and chickpea skillet.',
	image: 'https://images.example/chickpea-tomato.jpg',
	time: 25,
	servings: 2,
	difficulty: 'Easy',
	cuisine: 'Mediterranean',
	tags: ['vegetarian'],
	ingredients: [
		{ name: 'chickpeas', quantity: 1, unit: 'can' },
		{ name: 'tomatoes', quantity: 2, unit: 'cups' }
	],
	steps: ['Simmer the chickpeas and tomatoes until tender.'],
	nutrition
};

const capturedRecipe = {
	...generatedRecipe,
	image: '',
	assumptions: ['Estimated 1 can of chickpeas from the listed quantity.']
};

const preferences = {
	diet: 'vegetarian',
	allergies: '',
	maxTime: 40,
	complexity: 'easy',
	cuisines: ['Mediterranean', 'Indian'],
	theme: 'system',
	dark: false,
	provider: 'openai',
	model: 'gpt-4.1-mini'
};

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function structuredRecipeHtml(nutrition: unknown) {
	return `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Source Rice',
		recipeYield: '2 servings',
		totalTime: 'PT20M',
		recipeIngredient: ['1 cup rice'],
		recipeInstructions: ['Cook the rice.'],
		nutrition
	})}</script>`;
}

test('generate uses the fixed provider host and returns validated recipes with server IDs', async () => {
	let observedUrl = '';
	let observedHeaders: Headers | undefined;
	let observedBody: any;
	const fetcher: typeof fetch = async (input, init) => {
		observedUrl = String(input);
		observedHeaders = new Headers(init?.headers);
		observedBody = JSON.parse(String(init?.body));
		return jsonResponse({
			choices: [
				{
					message: {
						content: JSON.stringify({
							recipes: [
								generatedRecipe,
								{
									...generatedRecipe,
									title: 'Recipe with an insecure image',
									image: 'http://images.example/insecure.jpg'
								}
							]
						})
					}
				}
			]
		});
	};

	const result = await runAIRequest(
		{
			action: 'generate',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-test-key',
			pantry: [{ id: 'pantry-1', name: 'chickpeas', quantity: 1, unit: 'can', category: 'Canned' }],
			preferences
		},
		fetcher
	);

	assert.equal(observedUrl, 'https://api.openai.com/v1/chat/completions');
	assert.equal(observedHeaders?.get('authorization'), 'Bearer temporary-test-key');
	assert.equal(observedBody.model, 'gpt-4.1-mini');
	assert.equal(observedBody.response_format.type, 'json_object');
	const generationPrompt = observedBody.messages
		.map((m: { content: string }) => m.content)
		.join('\n');
	assert.match(generationPrompt, /\"cuisines\":\[\"Mediterranean\",\"Indian\"\]/);
	assert.match(generationPrompt, /\"maxTime\":40/);
	assert.match(generationPrompt, /\"complexity\":\"easy\"/);
	assert.equal((result as any).recipes.length, 2);
	assert.match((result as any).recipes[0].id, /^[0-9a-f-]{36}$/i);
	assert.equal((result as any).recipes[0].image, 'https://images.example/chickpea-tomato.jpg');
	assert.equal((result as any).recipes[0].provenance, 'ai-generated');
	assert.equal((result as any).recipes[0].source, undefined);
	assert.equal((result as any).recipes[1].image, '');
	assert.equal(JSON.stringify(result).includes('temporary-test-key'), false);
});

test('AI accepts persisted edited recipes with long descriptions and steps', async () => {
	const longDescription = 'A'.repeat(5_000);
	const longStep = 'S'.repeat(5_000);
	const editedRatedRecipe = {
		...generatedRecipe,
		id: 'edited-recipe',
		description: longDescription,
		steps: [longStep],
		tags: Array.from({ length: 50 }, (_, index) => `tag-${index}`),
		ingredients: Array.from({ length: 101 }, (_, index) => ({
			name: `ingredient-${index}`,
			quantity: 1,
			unit: 'piece'
		})),
		source: `https://recipes.example.test/${'x'.repeat(2_500)}`,
		rating: 5
	};
	let nutritionPrompt = '';
	const nutritionResult = await runAIRequest(
		{
			action: 'nutrition',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-test-key',
			recipe: editedRatedRecipe
		},
		async (_input, init) => {
			nutritionPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({ choices: [{ message: { content: JSON.stringify(nutrition) } }] });
		}
	);
	assert.deepEqual(nutritionResult, nutrition);
	assert.ok(nutritionPrompt.includes(longDescription));
	assert.ok(nutritionPrompt.includes(longStep));

	let generationPrompt = '';
	await runAIRequest(
		{
			action: 'generate',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-test-key',
			preferences,
			recipes: [editedRatedRecipe]
		},
		async (_input, init) => {
			generationPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [{ message: { content: JSON.stringify({ recipes: [generatedRecipe] }) } }]
			});
		}
	);
	assert.match(generationPrompt, /"rating":5/);
	assert.match(generationPrompt, /Chickpea Tomato Skillet/);
});

test('vision sends image bytes to Anthropic as a base64 image block and validates ingredients', async () => {
	let observedUrl = '';
	let observedHeaders: Headers | undefined;
	let observedBody: any;
	const fetcher: typeof fetch = async (input, init) => {
		observedUrl = String(input);
		observedHeaders = new Headers(init?.headers);
		observedBody = JSON.parse(String(init?.body));
		return jsonResponse({
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						ingredients: [{ name: 'apple', quantity: 3, unit: 'items', category: 'Produce' }]
					})
				}
			]
		});
	};

	const result = await runAIRequest(
		{
			action: 'vision',
			provider: 'anthropic',
			model: 'claude-sonnet-4-6',
			apiKey: 'anthropic-temporary-key',
			image: 'data:image/png;base64,aGVsbG8='
		},
		fetcher
	);

	assert.equal(observedUrl, 'https://api.anthropic.com/v1/messages');
	assert.equal(observedHeaders?.get('x-api-key'), 'anthropic-temporary-key');
	assert.deepEqual(observedBody.messages[0].content[0], {
		type: 'image',
		source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' }
	});
	assert.equal(observedBody.output_config.format.type, 'json_schema');
	assert.deepEqual(result, {
		ingredients: [{ name: 'apple', quantity: 3, unit: 'items', category: 'Produce' }]
	});
});

test('vision prompt requests canonical units and forwards AbortSignal cancellation', async () => {
	let observedPrompt = '';
	await runAIRequest(
		{
			action: 'vision',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-vision-key',
			image: 'data:image/png;base64,aGVsbG8='
		},
		async (_input, init) => {
			const body = JSON.parse(String(init?.body));
			observedPrompt = JSON.stringify(body.messages);
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								ingredients: [{ name: 'cilantro', quantity: 1, unit: 'bunch', category: 'Produce' }]
							})
						}
					}
				]
			});
		}
	);
	for (const canonicalUnit of ['each', 'g', 'ml', 'tbsp', 'tsp', 'cup', 'bunch']) {
		assert.ok(
			observedPrompt.includes(canonicalUnit),
			`expected vision prompt to request canonical unit ${canonicalUnit}`
		);
	}

	const controller = new AbortController();
	const pending = runAIRequest(
		{
			action: 'vision',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-vision-key',
			image: 'data:image/png;base64,aGVsbG8='
		},
		async (_input, init) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener(
					'abort',
					() => reject(new DOMException('Aborted', 'AbortError')),
					{ once: true }
				);
			}),
		undefined,
		undefined,
		controller.signal
	);
	controller.abort();
	await assert.rejects(() => pending);
});

test('capture turns plain text into ai-generated drafts and fetches single embedded links as web-import drafts', async () => {
	let observedBody: any;
	let pageFetches = 0;
	const fetcher: typeof fetch = async (_input, init) => {
		observedBody = JSON.parse(String(init?.body));
		return jsonResponse({
			choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
		});
	};

	const plainResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-capture-key',
			prompt: 'Grandma’s chickpea skillet: chickpeas, tomatoes, simmer until tender.'
		},
		fetcher,
		async () => {
			pageFetches += 1;
			throw new Error('plain text without links should not fetch');
		}
	)) as any;

	assert.equal(pageFetches, 0);
	assert.equal(observedBody.response_format.type, 'json_object');
	assert.match(observedBody.messages[0].content, /assumptions/);
	assert.match(observedBody.messages[1].content, /Preserve the source title/);
	assert.match(
		observedBody.messages[1].content,
		/If steps are missing, create complete, practical, ordered steps/
	);
	assert.match(
		observedBody.messages[1].content,
		/Record generated or materially clarified steps in assumptions/
	);
	assert.match(observedBody.messages[1].content, /Grandma’s chickpea skillet/);
	assert.match(plainResult.recipe.id, /^[0-9a-f-]{36}$/i);
	assert.equal(plainResult.recipe.saved, false);
	assert.equal(plainResult.recipe.image, '');
	assert.equal(plainResult.recipe.source, undefined);
	assert.equal(plainResult.recipe.provenance, 'ai-generated');
	assert.deepEqual(plainResult.assumptions, capturedRecipe.assumptions);
	assert.equal(JSON.stringify(plainResult).includes('temporary-capture-key'), false);

	let fetchedUrl = '';
	const pageHtml = structuredRecipeHtml({ calories: '380 kcal' });
	const embeddedLinkResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'temporary-capture-key',
			prompt:
				'Grandma’s chickpea skillet: chickpeas, tomatoes, simmer until tender. See https://www.allrecipes.com/recipe/example'
		},
		fetcher,
		async (url) => {
			pageFetches += 1;
			fetchedUrl = url;
			return new Response(pageHtml, { headers: { 'content-type': 'text/html' } });
		}
	)) as any;

	assert.equal(pageFetches, 1);
	assert.equal(fetchedUrl, 'https://www.allrecipes.com/recipe/example');
	assert.match(observedBody.messages[1].content, /User notes for the fetched recipe:/);
	assert.match(observedBody.messages[1].content, /Grandma’s chickpea skillet/);
	assert.equal(embeddedLinkResult.recipe.source, 'https://www.allrecipes.com/recipe/example');
	assert.equal(embeddedLinkResult.recipe.provenance, 'web-import');
	assert.equal(
		embeddedLinkResult.assumptions.some((note: string) => /not fetched/i.test(note)),
		false
	);
});

test('capture fetches url while applying prompt as user notes and preserves web-import provenance', async () => {
	let pageFetches = 0;
	let observedUrl = '';
	let observedPrompt = '';
	const pageHtml = structuredRecipeHtml({ calories: '380 kcal' });
	const fetcher: typeof fetch = async (_input, init) => {
		observedPrompt = JSON.parse(String(init?.body)).messages[1].content;
		return jsonResponse({
			choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
		});
	};

	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/chickpea-skillet',
			prompt: 'Double the garlic and use smoked paprika.'
		},
		fetcher,
		async (url) => {
			pageFetches += 1;
			observedUrl = url;
			return new Response(pageHtml, { headers: { 'content-type': 'text/html' } });
		}
	)) as any;

	assert.equal(pageFetches, 1);
	assert.equal(observedUrl, 'https://recipes.example.test/chickpea-skillet');
	assert.match(observedPrompt, /User notes for the fetched recipe:/);
	assert.match(observedPrompt, /Double the garlic and use smoked paprika\./);
	assert.match(observedPrompt, /Structured recipe data from the fetched page:/);
	assert.doesNotMatch(observedPrompt, /Recipe text supplied by the user:/);
	assert.equal(result.recipe.source, 'https://recipes.example.test/chickpea-skillet');
	assert.equal(result.recipe.provenance, 'web-import');
	assert.deepEqual(result.recipe.nutrition, capturedRecipe.nutrition);
	assert.deepEqual(result.assumptions, capturedRecipe.assumptions);
});

test('capture preserves adapted nutrition on notes or image, skips ambiguous container-yield source macros, merges explicit slice counts, and flags all-zero nutrition stale', async () => {
	const adaptedNutrition = {
		calories: 510,
		fat: 18,
		saturatedFat: 3,
		sodium: 490,
		carbs: 44,
		fiber: 10,
		sugar: 6,
		protein: 34
	};
	const zeroNutrition = {
		calories: 0,
		fat: 0,
		saturatedFat: 0,
		sodium: 0,
		carbs: 0,
		fiber: 0,
		sugar: 0,
		protein: 0
	};
	const perServingSourceHtml = structuredRecipeHtml({
		servingSize: '1 serving',
		calories: '290 kcal',
		fatContent: '6 g',
		saturatedFatContent: '1 g',
		sodiumContent: '310 mg',
		carbohydrateContent: '41 g',
		fiberContent: '5 g',
		sugarContent: '4 g',
		proteinContent: '9 g'
	});
	const ambiguousLoafCompleteHtml = `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Whole Loaf Banana Bread',
		recipeYield: '1 loaf',
		totalTime: 'PT55M',
		recipeIngredient: ['2 cups flour', '3 bananas'],
		recipeInstructions: ['Mix and bake.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 serving',
			calories: '2200 kcal',
			fatContent: '68 g',
			saturatedFatContent: '36 g',
			sodiumContent: '1850 mg',
			carbohydrateContent: '340 g',
			fiberContent: '14 g',
			sugarContent: '180 g',
			proteinContent: '38 g'
		}
	})}</script>`;
	const explicitSliceLoafHtml = `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Sliced Banana Bread',
		recipeYield: ['1 loaf', '12 slices'],
		totalTime: 'PT55M',
		recipeIngredient: ['2 cups flour', '3 bananas'],
		recipeInstructions: ['Mix, bake, and slice into 12 pieces.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 slice',
			calories: '185 kcal',
			fatContent: '5.5 g',
			saturatedFatContent: '3 g',
			sodiumContent: '155 mg',
			carbohydrateContent: '28 g',
			fiberContent: '1.2 g',
			sugarContent: '15 g',
			proteinContent: '3.2 g'
		}
	})}</script>`;
	const unsupportedBasisHtml = structuredRecipeHtml({
		servingSize: '100 g',
		calories: '180 kcal',
		proteinContent: '6 g'
	});

	for (const sourcePageHtml of [
		perServingSourceHtml,
		explicitSliceLoafHtml,
		ambiguousLoafCompleteHtml
	]) {
		const withNotes = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/tofu-bowl',
				prompt: 'Add 8 oz extra-firm tofu and double the edamame.'
			},
			async () =>
				jsonResponse({
					choices: [
						{
							message: {
								content: JSON.stringify({
									...capturedRecipe,
									nutrition: adaptedNutrition,
									assumptions: ['Added extra-firm tofu and doubled edamame.']
								})
							}
						}
					]
				}),
			async () => new Response(sourcePageHtml, { headers: { 'content-type': 'text/html' } })
		)) as any;

		assert.deepEqual(withNotes.recipe.nutrition, adaptedNutrition);
		assert.equal(withNotes.recipe.nutritionStale, undefined);
		assert.deepEqual(withNotes.assumptions, ['Added extra-firm tofu and doubled edamame.']);
	}

	const withPhotoOnUnsupportedBasis = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/annotated-card',
			image: 'data:image/png;base64,aGVsbG8='
		},
		async () =>
			jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								nutrition: adaptedNutrition,
								assumptions: ['Applied handwritten substitutions from photo.']
							})
						}
					}
				]
			}),
		async () => new Response(unsupportedBasisHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.deepEqual(withPhotoOnUnsupportedBasis.recipe.nutrition, adaptedNutrition);
	assert.equal(
		withPhotoOnUnsupportedBasis.assumptions.some((note: string) =>
			/Skipped page nutrition/i.test(note)
		),
		false
	);
	assert.deepEqual(withPhotoOnUnsupportedBasis.assumptions, [
		'Applied handwritten substitutions from photo.'
	]);

	const unadaptedAmbiguousLoaf = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/whole-loaf'
		},
		async () =>
			jsonResponse({
				choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
			}),
		async () =>
			new Response(ambiguousLoafCompleteHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.deepEqual(unadaptedAmbiguousLoaf.recipe.nutrition, capturedRecipe.nutrition);
	assert.ok(
		unadaptedAmbiguousLoaf.assumptions.some((note: string) =>
			/Skipped page nutrition.*1 loaf/i.test(note)
		)
	);

	const unadaptedExplicitSliceLoaf = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/sliced-loaf'
		},
		async () =>
			jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({ ...capturedRecipe, servings: 12 })
						}
					}
				]
			}),
		async () => new Response(explicitSliceLoafHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.equal(unadaptedExplicitSliceLoaf.recipe.servings, 12);
	assert.deepEqual(unadaptedExplicitSliceLoaf.recipe.nutrition, {
		calories: 185,
		fat: 5.5,
		saturatedFat: 3,
		sodium: 155,
		carbs: 28,
		fiber: 1.2,
		sugar: 15,
		protein: 3.2
	});
	assert.equal(unadaptedExplicitSliceLoaf.recipe.nutritionStale, undefined);
	assert.equal(
		unadaptedExplicitSliceLoaf.assumptions.some((note: string) =>
			/Skipped page nutrition/i.test(note)
		),
		false
	);

	const zeroMacroCapture = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt: 'Quick cucumber salad with rice vinegar.'
		},
		async () =>
			jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								nutrition: zeroNutrition
							})
						}
					}
				]
			})
	)) as any;

	assert.equal(zeroMacroCapture.recipe.nutritionStale, true);
});

test('capture fetches single embedded links with notes and warns only when multiple links prevent fetching', async () => {
	let pageFetches = 0;
	let observedPrompt = '';
	const maxAssumptions = Array.from({ length: 30 }, (_, index) =>
		`Assumption ${index + 1}: ${'x'.repeat(300)}`.slice(0, 300)
	);
	const fetcher: typeof fetch = async (_input, init) => {
		observedPrompt = JSON.parse(String(init?.body)).messages[1].content;
		return jsonResponse({
			choices: [
				{
					message: {
						content: JSON.stringify({
							...capturedRecipe,
							assumptions: maxAssumptions
						})
					}
				}
			]
		});
	};

	const singleLinkWithNotes = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: '',
			prompt: 'https://recipes.example.test/chili\nMake it vegetarian and halve the salt.'
		},
		fetcher,
		async () => {
			pageFetches += 1;
			return new Response(structuredRecipeHtml({ calories: '380 kcal' }), {
				headers: { 'content-type': 'text/html' }
			});
		}
	)) as any;

	assert.equal(pageFetches, 1);
	assert.match(observedPrompt, /Make it vegetarian and halve the salt\./);
	assert.equal(singleLinkWithNotes.recipe.source, 'https://recipes.example.test/chili');
	assert.equal(singleLinkWithNotes.recipe.provenance, 'web-import');
	assert.equal(
		singleLinkWithNotes.assumptions.some((note: string) => /not fetched/i.test(note)),
		false
	);

	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: '',
			prompt:
				'Compare https://recipes.example.test/chili-one and https://recipes.example.test/chili-two\nMake it vegetarian and halve the salt.'
		},
		fetcher,
		async () => {
			pageFetches += 1;
			throw new Error('multi-link prompts must not be fetched');
		}
	)) as any;

	assert.equal(pageFetches, 1);
	assert.equal(result.recipe.source, undefined);
	assert.equal(result.recipe.provenance, 'ai-generated');
	assert.equal(result.assumptions.length, 30);
	assert.match(result.assumptions[0], /not fetched/i);
	assert.deepEqual(result.assumptions.slice(1), maxAssumptions.slice(0, 29));
	for (const note of result.assumptions) {
		assert.ok(note.length >= 1 && note.length <= 300);
	}
});

test('capture sends photo bytes to Anthropic and includes assumptions in its response schema', async () => {
	let observedBody: any;
	const fetcher: typeof fetch = async (_input, init) => {
		observedBody = JSON.parse(String(init?.body));
		return jsonResponse({
			content: [{ type: 'text', text: JSON.stringify({ ...capturedRecipe, assumptions: [] }) }]
		});
	};

	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'anthropic',
			model: 'claude-sonnet-4-6',
			apiKey: 'anthropic-capture-key',
			image: 'data:image/png;base64,aGVsbG8='
		},
		fetcher
	)) as any;

	assert.equal(observedBody.messages[0].content[0].type, 'image');
	assert.equal(observedBody.output_config.format.type, 'json_schema');
	assert.deepEqual(observedBody.output_config.format.schema.properties.assumptions, {
		type: 'array',
		description: 'Constraints: maxItems: 30.',
		items: { type: 'string', description: 'Constraints: maxLength: 300.' }
	});
	assert.match(observedBody.system, /"maxItems":30/);
	assert.match(observedBody.system, /"maxLength":300/);
	assert.equal(result.recipe.saved, false);
	assert.deepEqual(result.assumptions, []);
});

test('capture sends ChatGPT plan photos through the public Responses API', async () => {
	let observedUrl = '';
	let observedHeaders: Headers | undefined;
	let observedBody: any;
	const responseText = JSON.stringify({ ...capturedRecipe, assumptions: [] });
	const fetcher: typeof fetch = async (input, init) => {
		observedUrl = String(input);
		observedHeaders = new Headers(init?.headers);
		observedBody = JSON.parse(String(init?.body));
		return new Response(
			`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: responseText })}\n\n` +
				`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\n\n`,
			{ headers: { 'content-type': 'text/event-stream' } }
		);
	};

	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'chatgpt',
			model: 'gpt-4.1',
			image: 'data:image/jpeg;base64,aGVsbG8='
		},
		fetcher,
		undefined,
		{ accessToken: 'chatgpt-plan-token' }
	)) as any;

	assert.equal(observedUrl, 'https://api.openai.com/v1/responses');
	assert.equal(observedHeaders?.get('authorization'), 'Bearer chatgpt-plan-token');
	assert.equal(observedBody.store, false);
	assert.equal(observedBody.input[0].content[1].type, 'input_image');
	assert.match(observedBody.instructions, /assumptions/);
	assert.deepEqual(result.assumptions, []);
});

test('capture abort signal cancels a pending provider request', async () => {
	const controller = new AbortController();
	let markStarted!: () => void;
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	let abortObserved = false;
	const fetcher: typeof fetch = async (_input, init) => {
		markStarted();
		return new Promise((_resolve, reject) => {
			init?.signal?.addEventListener(
				'abort',
				() => {
					abortObserved = true;
					reject(new DOMException('Request aborted.', 'AbortError'));
				},
				{ once: true }
			);
		});
	};

	const request = runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt: 'Recipe notes'
		},
		fetcher,
		undefined,
		undefined,
		controller.signal
	);
	await started;
	controller.abort();
	await assert.rejects(request, (error: unknown) => error instanceof AIRequestError);
	assert.equal(abortObserved, true);
});

test('capture abort signal reaches the ChatGPT Responses adapter without dropping its timeout', async () => {
	const controller = new AbortController();
	let markStarted!: () => void;
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	let abortObserved = false;
	const fetcher: typeof fetch = async (_input, init) => {
		assert.ok(init?.signal);
		assert.notEqual(init.signal, controller.signal);
		markStarted();
		return new Promise((_resolve, reject) => {
			init?.signal?.addEventListener(
				'abort',
				() => {
					abortObserved = true;
					reject(new DOMException('Request aborted.', 'AbortError'));
				},
				{ once: true }
			);
		});
	};

	const request = runAIRequest(
		{ action: 'capture', provider: 'chatgpt', model: 'gpt-4.1', prompt: 'Recipe notes' },
		fetcher,
		undefined,
		{ accessToken: 'chatgpt-plan-token' },
		controller.signal
	);
	await started;
	controller.abort();
	await assert.rejects(request, (error: unknown) => error instanceof ChatGPTInferenceError);
	assert.equal(abortObserved, true);
});

test('capture abort signal cancels an in-progress recipe page fetch before provider work', async () => {
	const controller = new AbortController();
	let markStarted!: () => void;
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	let abortObserved = false;
	let providerCalls = 0;
	const request = runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/recipe'
		},
		async () => {
			providerCalls += 1;
			throw new Error('provider should not be called');
		},
		async (_url, signal) =>
			new Promise((_resolve, reject) => {
				markStarted();
				signal?.addEventListener(
					'abort',
					() => {
						abortObserved = true;
						reject(new DOMException('Page request aborted.', 'AbortError'));
					},
					{ once: true }
				);
			}),
		undefined,
		controller.signal
	);

	await started;
	controller.abort();
	await assert.rejects(request);
	assert.equal(abortObserved, true);
	assert.equal(providerCalls, 0);
});

test('capture autodetects a standalone recipe URL and falls back to bounded readable page text', async () => {
	let observedUrl = '';
	let observedPrompt = '';
	const pageHtml = `
		<html><head><title>Page title</title><script>private script text</script></head>
		<body><h1>Grandma's Noodles</h1><p>Ingredients: 2 cups flour, 1 egg.</p>
		<p>Mix and roll the dough, then boil it.</p></body></html>`;
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		observedPrompt = body.messages[1].content;
		return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
	};

	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt: '  https://recipes.example.test/no-structured-data/#ingredients  '
		},
		fetcher,
		async (url) => {
			observedUrl = url;
			return new Response(pageHtml, { headers: { 'content-type': 'text/html' } });
		}
	)) as any;

	assert.equal(observedUrl, 'https://recipes.example.test/no-structured-data/');
	assert.match(observedPrompt, /Grandma's Noodles/);
	assert.match(observedPrompt, /2 cups flour, 1 egg/);
	assert.doesNotMatch(observedPrompt, /private script text|Page title/);
	assert.equal(result.recipe.source, 'https://recipes.example.test/no-structured-data/');
	assert.equal(result.recipe.provenance, 'web-import');
});

test('capture fallback decodes culinary HTML entities and preserves unknown named HTML entities in recipe text', async () => {
	let observedPrompt = '';
	const pageHtml = `<main><h1>Cr&egrave;me pasta</h1>
		<p>Ingredients: &frac12; cup flour and Cr&egrave;me fra&icirc;che.</p>
		<p>Stir the ingredients together.</p></main>`;
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		observedPrompt = body.messages[1].content;
		return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
	};

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/entities'
		},
		fetcher,
		async () => new Response(pageHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.match(observedPrompt, /Cr&egrave;me pasta/);
	assert.match(observedPrompt, /½ cup flour/);
	assert.match(observedPrompt, /Cr&egrave;me fra&icirc;che/);
});

test('capture prioritizes main recipe content over oversized page navigation', async () => {
	let observedPrompt = '';
	const boilerplate = 'Navigation category link. '.repeat(1_000);
	const pageHtml = `
		<html><head><title>Unrelated title</title></head><body>
		<nav>${boilerplate}</nav>
		<header>${boilerplate}</header>
		<main><h1>Late page recipe</h1>
		<p>Ingredients: 2 cups flour and 1 egg.</p>
		<p>Mix the flour and egg, then boil the noodles.</p></main>
		<footer>${boilerplate}</footer>
		</body></html>`;
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		observedPrompt = body.messages[1].content;
		return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
	};

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/long-page'
		},
		fetcher,
		async () => new Response(pageHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.ok(pageHtml.indexOf('<main>') > 20_000, 'boilerplate should exceed the text cap');
	assert.match(observedPrompt, /Late page recipe/);
	assert.match(observedPrompt, /2 cups flour and 1 egg/);
	assert.match(observedPrompt, /Mix the flour and egg, then boil the noodles/);
	assert.doesNotMatch(observedPrompt, /Navigation category link|Unrelated title/);
});

test('capture uses article content when the page has no main element', async () => {
	let observedPrompt = '';
	const pageHtml = `
		<nav>Site navigation.</nav><article>
		<h1>Article recipe</h1><p>Ingredients: 3 potatoes.</p>
		<p>Roast the potatoes until tender.</p></article><footer>Legal links.</footer>`;
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		observedPrompt = body.messages[1].content;
		return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
	};

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/article'
		},
		fetcher,
		async () => new Response(pageHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.match(observedPrompt, /Article recipe/);
	assert.match(observedPrompt, /3 potatoes/);
	assert.match(observedPrompt, /Roast the potatoes until tender/);
	assert.doesNotMatch(observedPrompt, /Site navigation|Legal links/);
});

test('capture collapses raw HTML indentation incrementally before applying the 20,000-character limit', async () => {
	let observedPrompt = '';
	const indentedWrappers = `${' '.repeat(40)}<div>\n${' '.repeat(40)}</div>\n`.repeat(600);
	const pageHtml = `<!doctype html><html><body>
		${indentedWrappers}
		<div class="recipe-body">
			${' '.repeat(32)}<h1>Indented Saffron Risotto</h1>
			${' '.repeat(32)}<p>Ingredients: 1.5 cups arborio rice, 4 cups warm stock, pinch of saffron.</p>
			${' '.repeat(32)}<p>Stir stock ladle by ladle until creamy and al dente.</p>
		</div>
	</body></html>`;
	assert.ok(
		pageHtml.indexOf('Indented Saffron Risotto') > 40_000,
		'raw HTML indentation before recipe should exceed 20,000 raw characters'
	);

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/indented-risotto'
		},
		async (_input, init) => {
			observedPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
		},
		async () => new Response(pageHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.match(observedPrompt, /Indented Saffron Risotto/);
	assert.match(observedPrompt, /1\.5 cups arborio rice/);
	assert.match(observedPrompt, /Stir stock ladle by ladle/);
});

test('capture falls back to documentText when article or main holds only minor widget text', async () => {
	for (const widgetHtml of [
		'<article class="author-card"><p>By Chef Elena • Updated today</p></article>',
		'<main class="promo-strip"><p>Weekly newsletter</p></main><article class="share-box"><p>Pin this dish</p></article>'
	]) {
		let observedPrompt = '';
		const pageHtml = `<!doctype html><html><body>
			<div class="entry-content">
				<h1>Braised White Beans &amp; Greens</h1>
				<p>Ingredients: 2 cans cannellini beans, 4 cloves garlic, 1 bunch Tuscan kale, 2 cups vegetable broth.</p>
				<p>Simmer the beans with garlic and broth for 20 minutes, then fold in chopped kale until tender.</p>
			</div>
			${widgetHtml}
		</body></html>`;

		await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/widget-page'
			},
			async (_input, init) => {
				observedPrompt = JSON.parse(String(init?.body)).messages[1].content;
				return jsonResponse({
					choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
				});
			},
			async () => new Response(pageHtml, { headers: { 'content-type': 'text/html' } })
		);

		assert.match(observedPrompt, /Braised White Beans & Greens/);
		assert.match(observedPrompt, /2 cans cannellini beans/);
		assert.match(observedPrompt, /fold in chopped kale until tender/);
	}
});

test('malformed HTML token scans stay linear for repeated unclosed tags and angle brackets', () => {
	const childScript = `
		import { AIRequestError, runAIRequest } from './src/lib/server/ai.ts';
		const recipe = ${JSON.stringify(capturedRecipe)};
		async function capture(html, shouldSucceed = false) {
			let providerCalls = 0;
			try {
				const result = await runAIRequest(
					{ action: 'capture', provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'capture-key', prompt: 'https://recipes.example.test/path' },
					async () => {
						providerCalls += 1;
						return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(recipe) } }] }), { headers: { 'content-type': 'application/json' } });
					},
					async () => new Response(html, { headers: { 'content-type': 'text/html' } })
				);
				if (!shouldSucceed || providerCalls !== 1 || result.recipe.title !== recipe.title) throw new Error('unexpected capture result');
			} catch (error) {
				if (shouldSucceed || !(error instanceof AIRequestError) || error.status !== 422 || providerCalls !== 0) throw error;
			}
		}
		for (const malformed of [
			'<script>'.repeat(100_000) + '<main>Tomato pasta</main>',
			'<!--'.repeat(100_000),
			'<link'.repeat(100_000)
		]) await capture(malformed);
		await capture('<'.repeat(100_000) + '<main><h1>Tomato pasta</h1><p>Ingredients: tomatoes.</p><p>Simmer the sauce.</p></main>', true);
	`;
	const child = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
		cwd: process.cwd(),
		encoding: 'utf8',
		timeout: 4_000,
		maxBuffer: 2_000_000
	});

	assert.equal(
		child.status,
		0,
		`child parser regression failed or timed out: ${child.error?.message ?? child.stderr}`
	);
});

test('deeply nested JSON-LD scalar values are bounded and fall back safely', async () => {
	let observedPrompt = '';
	const deeplyNestedName = '['.repeat(10_000) + '"Malformed title"' + ']'.repeat(10_000);
	const nestedNamePage = `<script type="application/ld+json">{"@type":"Recipe","name":${deeplyNestedName},"recipeYield":"2 servings","recipeIngredient":["1 cup rice"],"recipeInstructions":["Cook the rice."]}</script><main><h1>Fallback noodles</h1><p>Ingredients: 1 cup rice.</p><p>Cook the rice until tender.</p></main>`;
	const deeplyNestedCalories = '['.repeat(10_000) + '"350 kcal"' + ']'.repeat(10_000);
	const nestedNutritionPage = `<script type="application/ld+json">{"@type":"Recipe","name":"Rice","recipeYield":"2 servings","recipeIngredient":["1 cup rice"],"recipeInstructions":["Cook the rice."],"nutrition":{"calories":${deeplyNestedCalories}}}</script>`;
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		observedPrompt = body.messages[1].content;
		return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
	};
	const input = {
		action: 'capture' as const,
		provider: 'openai' as const,
		model: 'gpt-4.1-mini',
		apiKey: 'capture-key',
		url: 'https://recipes.example.test/deep-jsonld'
	};

	await runAIRequest(
		input,
		fetcher,
		async () => new Response(nestedNamePage, { headers: { 'content-type': 'text/html' } })
	);
	assert.match(observedPrompt, /Fallback noodles/);
	assert.doesNotMatch(observedPrompt, /Malformed title/);

	const result = (await runAIRequest(
		input,
		fetcher,
		async () => new Response(nestedNutritionPage, { headers: { 'content-type': 'text/html' } })
	)) as any;
	assert.deepEqual(result.recipe.nutrition, nutrition);
});

test('structured JSON-LD scalar arrays preserve their source order', async () => {
	let observedPrompt = '';
	const html = `<script type="application/ld+json">${JSON.stringify({
		'@type': 'Recipe',
		name: ['Rice', ['Bowl', 'Soup'], { name: 'Stew' }],
		recipeYield: '2 servings',
		recipeIngredient: ['1 cup rice'],
		recipeInstructions: ['Cook the rice.']
	})}</script>`;
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		observedPrompt = body.messages[1].content;
		return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
	};

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/array-name'
		},
		fetcher,
		async () => new Response(html, { headers: { 'content-type': 'text/html' } })
	);

	assert.match(observedPrompt, /"title":"Rice, Bowl, Soup, Stew"/);
});

test('capture only returns HTTPS source images from fetched recipe metadata', async () => {
	for (const unsafeImage of [
		'javascript:alert(1)',
		'data:image/png;base64,aGVsbG8=',
		'file:///etc/passwd'
	]) {
		const html = `<script type="application/ld+json">${JSON.stringify({
			'@type': 'Recipe',
			name: 'Rice',
			image: unsafeImage,
			recipeYield: '2 servings',
			totalTime: 'PT20M',
			recipeIngredient: ['1 cup rice'],
			recipeInstructions: ['Cook the rice.']
		})}</script>`;
		const result = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://www.allrecipes.com/recipe/rice'
			},
			async () =>
				jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
			async () => new Response(html, { headers: { 'content-type': 'text/html' } })
		)) as any;

		assert.equal(result.recipe.image, '');
	}
});

test('capture canonicals stay on the fetched origin', async () => {
	const cases = [
		{
			url: 'https://recipes.example.test/selected',
			canonical: 'https://recipes.example.test/normalized',
			expected: 'https://recipes.example.test/normalized'
		},
		{
			url: 'https://recipes.example.test/selected',
			canonical: 'https://publisher.example/normalized',
			expected: 'https://recipes.example.test/selected'
		},
		{
			url: 'https://recipes.example.test/selected',
			canonical: 'https://127.0.0.1/private',
			expected: 'https://recipes.example.test/selected'
		}
	];

	for (const { url, canonical, expected } of cases) {
		const html = `<link rel="canonical" href="${canonical}">${structuredRecipeHtml(undefined)}`;
		const result = (await runAIRequest(
			{ action: 'capture', provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'capture-key', url },
			async () =>
				jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
			async () => new Response(html, { headers: { 'content-type': 'text/html' } })
		)) as any;
		assert.equal(result.recipe.source, expected, canonical);
	}
});

test('capture converts structured nutrition into the units shown by the recipe editor', async () => {
	const html = structuredRecipeHtml({
		calories: '1,500 kJ',
		fatContent: '2,000 mg',
		saturatedFatContent: { value: '3', unitCode: 'GRM' },
		sodiumContent: '0.6 g',
		carbohydrateContent: '45,000 mg',
		fiberContent: { value: '4,000', unitCode: 'MGM' },
		sugarContent: '0,6 g',
		proteinContent: { value: '18,000', unitCode: 'MGM' }
	});
	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/rice'
		},
		async () =>
			jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
		async () => new Response(html, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.deepEqual(result.recipe.nutrition, {
		calories: 1_500 / 4.184,
		fat: 2,
		saturatedFat: 3,
		sodium: 600,
		carbs: 45,
		fiber: 4,
		sugar: 0.6,
		protein: 18
	});
});

test('capture parses leading decimals and does not turn negative decimals positive', async () => {
	const html = structuredRecipeHtml({
		calories: '-.5 kcal',
		fatContent: '.5 g',
		saturatedFatContent: '-,5 g',
		sodiumContent: '-.5 mg',
		carbohydrateContent: ',5 g',
		fiberContent: '-0,5 g',
		sugarContent: '.25 g',
		proteinContent: '-.25 g'
	});
	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/rice'
		},
		async () =>
			jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
		async () => new Response(html, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.deepEqual(result.recipe.nutrition, {
		calories: nutrition.calories,
		fat: 0.5,
		saturatedFat: nutrition.saturatedFat,
		sodium: nutrition.sodium,
		carbs: 0.5,
		fiber: nutrition.fiber,
		sugar: 0.25,
		protein: nutrition.protein
	});
});

test('capture keeps model nutrition when source values use per-volume or recipe-total bases', async () => {
	const sources = [
		{
			servingSize: '100 g',
			calories: '350 kcal',
			proteinContent: '12 g',
			sodiumContent: '600 mg'
		},
		{
			servingSize: '100 mL',
			calories: '350 kcal',
			proteinContent: '12 g',
			sodiumContent: '600 mg'
		},
		{
			servingSize: { value: '100', unitCode: 'MLT' },
			calories: '350 kcal',
			proteinContent: '12 g',
			sodiumContent: '600 mg'
		},
		{
			servingSize: '1 serving',
			calories: '350 kcal per 100 mL',
			proteinContent: '12 g',
			sodiumContent: '600 mg'
		},
		{
			servingSize: '1 serving',
			calories: '350 kcal',
			proteinContent: '3 g/100 g',
			sodiumContent: '600 mg'
		},
		{
			servingSize: '1 serving',
			calories: '350 kcal',
			proteinContent: '12 g',
			sodiumContent: '2 mg / 100 ml'
		},
		{
			servingSize: '1 serving',
			calories: '1,200 kcal for the whole recipe',
			proteinContent: '48 g per recipe',
			sodiumContent: '2,400 mg'
		},
		{
			servingSize: 'entire batch',
			calories: '1,200 kcal',
			proteinContent: '48 g',
			sodiumContent: '2,400 mg'
		}
	];

	for (const source of sources) {
		const result = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/rice'
			},
			async () =>
				jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
			async () =>
				new Response(structuredRecipeHtml(source), {
					headers: { 'content-type': 'text/html' }
				})
		)) as any;

		assert.deepEqual(result.recipe.nutrition, nutrition, JSON.stringify(source));
	}
});

test('capture skips multi-serving, weight, volume, and container servingSize bases while merging single servings', async () => {
	const unsupportedCases = [
		{ recipeYield: '4 servings', nutrition: { servingSize: '2 servings', calories: '900 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '1/2 serving', calories: '210 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '1-2 servings', calories: '650 kcal' } },
		{ recipeYield: '12 cookies', nutrition: { servingSize: '2 cookies', calories: '320 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '250 g', calories: '500 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '4 oz', calories: '280 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '1 cup', calories: '440 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '240 mL', calories: '310 kcal' } },
		{ recipeYield: '2 servings', nutrition: { servingSize: '1 can', calories: '760 kcal' } },
		{ recipeYield: '1 jar', nutrition: { servingSize: '1 jar', calories: '1,100 kcal' } },
		{ recipeYield: '6 servings', nutrition: { servingSize: '1 pot', calories: '2,200 kcal' } },
		{ recipeYield: '4 servings', nutrition: { servingSize: '1 container', calories: '880 kcal' } },
		{ recipeYield: '12 cookies', nutrition: { servingSize: '1 cookie', calories: '160 kcal' } }
	];

	for (const entry of unsupportedCases) {
		const html = `<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Source Stew',
			recipeYield: entry.recipeYield,
			totalTime: 'PT30M',
			recipeIngredient: ['1 cup lentils'],
			recipeInstructions: ['Simmer until tender.'],
			nutrition: entry.nutrition
		})}</script>`;

		let observedCapturePrompt = '';
		const captureResult = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/stew'
			},
			async (_input, init) => {
				observedCapturePrompt = JSON.parse(String(init?.body)).messages[1].content;
				return jsonResponse({
					choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
				});
			},
			async () => new Response(html, { headers: { 'content-type': 'text/html' } })
		)) as any;

		assert.match(
			observedCapturePrompt,
			new RegExp(
				`"servingSize":${JSON.stringify(entry.nutrition.servingSize).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
			)
		);
		assert.deepEqual(captureResult.recipe.nutrition, nutrition, JSON.stringify(entry));
		assert.ok(
			captureResult.assumptions.some((note: string) => /Skipped page nutrition/i.test(note)),
			`expected skipped nutrition assumption for ${JSON.stringify(entry)}`
		);
	}

	const singleServingCases = [
		{
			recipeYield: '4 servings',
			servings: 2,
			nutrition: { servingSize: '1 serving (240 g)', calories: '510 kcal', proteinContent: '26 g' }
		},
		{
			recipeYield: '12 cookies',
			servings: 12,
			nutrition: { servingSize: '1 cookie', calories: '165 kcal', proteinContent: '3 g' }
		}
	];

	for (const entry of singleServingCases) {
		const html = `<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Single Serving Check',
			recipeYield: entry.recipeYield,
			totalTime: 'PT25M',
			recipeIngredient: ['1 cup flour'],
			recipeInstructions: ['Bake until golden.'],
			nutrition: entry.nutrition
		})}</script>`;

		const captureResult = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/single'
			},
			async () =>
				jsonResponse({
					choices: [
						{
							message: {
								content: JSON.stringify({ ...capturedRecipe, servings: entry.servings })
							}
						}
					]
				}),
			async () => new Response(html, { headers: { 'content-type': 'text/html' } })
		)) as any;

		assert.equal(
			captureResult.recipe.nutrition.calories,
			Number.parseInt(entry.nutrition.calories, 10)
		);
		assert.equal(
			captureResult.assumptions.some((note: string) => /Skipped page nutrition/i.test(note)),
			false
		);
	}

	const exactNoteCases = [
		{
			recipeYield: '4 servings',
			nutrition: { servingSize: '250 g', calories: '500 kcal' },
			expectedNote:
				'Skipped page nutrition for serving size "250 g" and estimated values per serving.'
		},
		{
			recipeYield: '12 cookies',
			nutrition: { servingSize: '1 cookie', calories: '160 kcal' },
			expectedNote:
				'Skipped page nutrition for "1 cookie" because the draft uses 2 servings, and estimated values per serving.'
		},
		{
			recipeYield: '1 loaf',
			nutrition: { servingSize: '1 serving', calories: '2,200 kcal' },
			expectedNote:
				'Skipped page nutrition because yield "1 loaf" does not state a serving count, and estimated values per serving.'
		},
		{
			recipeYield: '',
			nutrition: { servingSize: '1 serving', calories: '640 kcal' },
			expectedNote:
				'Skipped page nutrition because servings were not listed on the page, and estimated values per serving.'
		},
		{
			recipeYield: '4 servings',
			nutrition: { servingSize: '1 serving', calories: '1,200 kcal for the whole recipe' },
			expectedNote:
				'Skipped page nutrition because values were not per single serving, and estimated values per serving.'
		}
	];

	for (const entry of exactNoteCases) {
		const html = `<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Exact Skipped Note Check',
			recipeYield: entry.recipeYield,
			totalTime: 'PT25M',
			recipeIngredient: ['1 cup lentils'],
			recipeInstructions: ['Simmer until tender.'],
			nutrition: entry.nutrition
		})}</script>`;

		const captureResult = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/exact-note'
			},
			async () =>
				jsonResponse({
					choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
				}),
			async () => new Response(html, { headers: { 'content-type': 'text/html' } })
		)) as any;

		assert.ok(
			captureResult.assumptions.includes(entry.expectedNote),
			`expected exact note ${JSON.stringify(entry.expectedNote)} in ${JSON.stringify(captureResult.assumptions)}`
		);
	}
});

test('capture aligns draft schemas for slow-cooker times, empty or long text, 1100-char steps, and coerced zero quantities', async () => {
	const longTitle = 'Slow-Braised Garlic Herb Shoulder '.repeat(6).trim().slice(0, 200);
	const longDescription = 'Rich slow-cooker broth notes. '.repeat(250);
	const detailedStep = 'Cook covered on low heat until fork-tender, basting occasionally. '.repeat(
		18
	);
	assert.equal(longTitle.length, 200);
	assert.ok(longDescription.length > 6_000);
	assert.ok(detailedStep.length >= 1_100);

	let observedSchema: any;
	let observedSystem = '';
	const anthropicResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'anthropic',
			model: 'claude-sonnet-4-6',
			apiKey: 'anthropic-capture-key',
			prompt: 'Slow cooker pork shoulder with salt to taste'
		},
		async (_input, init) => {
			const payload = JSON.parse(String(init?.body));
			observedSchema = payload.output_config.format.schema;
			observedSystem = payload.system;
			return jsonResponse({
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							...capturedRecipe,
							title: longTitle,
							description: '',
							time: 720,
							ingredients: [
								{ name: 'pork shoulder', quantity: 3, unit: 'lb' },
								{ name: 'kosher salt', quantity: 0, unit: 'to taste' },
								{ name: 'black pepper', quantity: 0, unit: 'pinch' },
								{ name: 'olive oil', quantity: 0, unit: 'for frying' }
							],
							steps: [detailedStep, '   '],
							assumptions: Array.from({ length: 30 }, (_, index) => `Model note ${index + 1}`)
						})
					}
				]
			});
		}
	)) as any;

	assert.equal(observedSchema.properties.title.maxLength, undefined);
	assert.match(observedSchema.properties.title.description, /maxLength: 200/);
	assert.equal(observedSchema.properties.description.maxLength, undefined);
	assert.match(observedSchema.properties.description.description, /maxLength: 10000/);
	assert.equal(observedSchema.properties.description.minLength, undefined);
	assert.equal(observedSchema.properties.time.maximum, undefined);
	assert.match(observedSchema.properties.time.description, /maximum: 100000/);
	assert.equal(observedSchema.properties.steps.items.maxLength, undefined);
	assert.match(observedSchema.properties.steps.items.description, /maxLength: 10000/);
	assert.equal(observedSchema.properties.ingredients.items.properties.quantity.minimum, undefined);
	assert.match(
		observedSchema.properties.ingredients.items.properties.quantity.description,
		/minimum: 0/
	);
	assert.equal(observedSchema.properties.nutrition.properties.calories.maximum, undefined);
	assert.match(
		observedSchema.properties.nutrition.properties.calories.description,
		/maximum: 1000000/
	);
	assert.match(observedSystem, /"maxLength":10000/);
	assert.match(observedSystem, /"maximum":100000/);

	assert.equal(anthropicResult.recipe.title, longTitle);
	assert.equal(anthropicResult.recipe.description, '');
	assert.equal(anthropicResult.recipe.time, 720);
	assert.deepEqual(anthropicResult.recipe.steps, [detailedStep.trim()]);
	for (const ingredient of anthropicResult.recipe.ingredients) {
		assert.ok(ingredient.quantity > 0, `expected positive quantity for ${ingredient.name}`);
		assert.ok(ingredient.unit.length > 0);
	}
	assert.equal(anthropicResult.recipe.ingredients[1].unit, 'tsp');
	assert.equal(anthropicResult.recipe.ingredients[2].unit, 'pinch');
	assert.equal(anthropicResult.recipe.ingredients[3].unit, 'tbsp');
	assert.equal(anthropicResult.assumptions.length, 30);
	assert.ok(anthropicResult.assumptions.every((note: string) => note.length <= 300));
	assert.ok(anthropicResult.assumptions.some((note: string) => /kosher salt/i.test(note)));
	assert.ok(anthropicResult.assumptions.some((note: string) => /black pepper/i.test(note)));
	assert.ok(anthropicResult.assumptions.some((note: string) => /olive oil/i.test(note)));

	const longDescResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt: 'Long description slow braise'
		},
		async () =>
			jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								description: longDescription,
								time: 720,
								steps: [detailedStep]
							})
						}
					}
				]
			})
	)) as any;

	assert.equal(longDescResult.recipe.description, longDescription.trim());
	assert.equal(longDescResult.recipe.time, 720);
	assert.equal(longDescResult.recipe.steps[0], detailedStep.trim());

	const combinedAssumptionsResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt:
				'https://recipes.example.test/braise-one\nhttps://recipes.example.test/braise-two\nAdd salt to taste.'
		},
		async () =>
			jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								ingredients: [
									...capturedRecipe.ingredients,
									{ name: 'kosher salt', quantity: 0, unit: 'to taste' }
								],
								assumptions: Array.from({ length: 30 }, (_, index) => `Model note ${index + 1}`)
							})
						}
					}
				]
			}),
		async () => {
			throw new Error('multi-link prompts must not be fetched');
		}
	)) as any;

	assert.equal(combinedAssumptionsResult.assumptions.length, 30);
	assert.match(combinedAssumptionsResult.assumptions[0], /not fetched/i);
	assert.match(combinedAssumptionsResult.assumptions.at(-1), /kosher salt/i);
});

test('JSON-LD normalization parses ISO-8601 day and sub-minute durations, sums prepTime plus cookTime, and keeps long fields', async () => {
	const longTitle = 'T'.repeat(195);
	const longDescription = 'D'.repeat(1_500);
	const longStep = 'S'.repeat(1_100);
	const durationCases = [
		{ fields: { prepTime: 'PT25M', cookTime: 'PT11H35M' }, expected: 720 },
		{ fields: { totalTime: 'P0DT0M', prepTime: 'PT15M', cookTime: 'PT30M' }, expected: 45 },
		{ fields: { totalTime: 'P0DT0H45M' }, expected: 45 },
		{ fields: { totalTime: 'P1DT2H' }, expected: 1_560 },
		{ fields: { totalTime: 'PT30S' }, expected: 1 },
		{ fields: { totalTime: 'PT1M30.5S' }, expected: 2 },
		{ fields: { totalTime: 'P0DT0M' }, expected: 0 },
		{ fields: { totalTime: 'P90D' }, expected: 100_000 }
	];

	for (const { fields, expected } of durationCases) {
		let observedPrompt = '';
		const html = `<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: longTitle,
			description: longDescription,
			recipeYield: '4 servings',
			...fields,
			recipeIngredient: ['2 lb beef chuck'],
			recipeInstructions: [{ '@type': 'HowToStep', text: longStep }]
		})}</script>`;

		await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://recipes.example.test/durations'
			},
			async (_input, init) => {
				observedPrompt = JSON.parse(String(init?.body)).messages[1].content;
				return jsonResponse({
					choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
				});
			},
			async () => new Response(html, { headers: { 'content-type': 'text/html' } })
		);

		assert.match(observedPrompt, new RegExp(`"time":${expected}\\b`), JSON.stringify(fields));
		assert.ok(observedPrompt.includes(`"title":"${longTitle}"`));
		assert.ok(observedPrompt.includes(`"description":"${longDescription}"`));
		assert.ok(observedPrompt.includes(longStep));
	}
});

test('capture ignores source nutrition outside finite persistence bounds', async () => {
	const html = structuredRecipeHtml({
		calories: `${'9'.repeat(400)} kcal`,
		sodiumContent: '1,000,001 mg'
	});
	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/rice'
		},
		async () =>
			jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
		async () => new Response(html, { headers: { 'content-type': 'text/html' } })
	)) as any;
	assert.deepEqual(result.recipe.nutrition, nutrition, 'capture should retain the model estimate');
});

test('capture rejects model nutrition and ingredient values above persistence bounds', async () => {
	for (const modelRecipe of [
		{ ...capturedRecipe, nutrition: { ...nutrition, calories: 1_000_001 } },
		{
			...capturedRecipe,
			ingredients: [{ ...capturedRecipe.ingredients[0], quantity: 1_000_001 }]
		}
	]) {
		await assert.rejects(
			runAIRequest(
				{
					action: 'capture',
					provider: 'openai',
					model: 'gpt-4.1-mini',
					apiKey: 'capture-key',
					prompt: 'A rice recipe'
				},
				async () =>
					jsonResponse({ choices: [{ message: { content: JSON.stringify(modelRecipe) } }] })
			),
			(error: unknown) => error instanceof AIRequestError && error.status === 502
		);
	}
});

test('capture accepts prompts up to 20,000 characters and rejects longer prompts', async () => {
	const maxPrompt = 'recipe notes '.repeat(1_539).slice(0, 20_000);
	const fetcher: typeof fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body));
		assert.ok(body.messages[1].content.includes(maxPrompt));
		return jsonResponse({
			choices: [{ message: { content: JSON.stringify({ ...capturedRecipe, assumptions: [] }) } }]
		});
	};
	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt: maxPrompt
		},
		fetcher
	);
	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				prompt: `${maxPrompt}x`
			},
			async () => {
				throw new Error('provider should not be called');
			}
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
});

test('capture rejects empty input, unsafe URLs, malformed provider results, and oversized photos', async () => {
	let fetches = 0;
	const noFetch: typeof fetch = async () => {
		fetches += 1;
		throw new Error('provider should not be called');
	};
	await assert.rejects(
		runAIRequest({ action: 'capture' }, noFetch),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	await assert.rejects(
		runAIRequest(
			{
				action: 'import',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://www.allrecipes.com/recipe/example'
			},
			noFetch,
			async () => {
				throw new Error('page should not be fetched');
			}
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://127.0.0.1/recipe'
			},
			noFetch,
			async () => {
				throw new Error('page should not be fetched');
			}
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	assert.equal(fetches, 0);

	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				prompt: 'some recipe text',
				image: 'data:image/png;base64,not valid'
			},
			noFetch
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	const oversizedImage = `data:image/png;base64,${Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64')}`;
	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				image: oversizedImage
			},
			noFetch
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 413
	);
	await assert.rejects(
		runAIRequest(
			{
				action: 'vision',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'vision-key',
				image: oversizedImage
			},
			noFetch
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 413
	);

	const anthropicOversizedBase64 = `data:image/jpeg;base64,${Buffer.alloc(3_932_161).toString('base64')}`;
	for (const action of ['vision', 'capture'] as const) {
		await assert.rejects(
			runAIRequest(
				{
					action,
					provider: 'anthropic',
					model: 'claude-sonnet-4-6',
					apiKey: 'anthropic-key',
					image: anthropicOversizedBase64
				},
				noFetch
			),
			(error: unknown) => error instanceof AIRequestError && error.status === 413
		);
	}
	assert.equal(fetches, 0);

	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				prompt: 'some recipe text'
			},
			async () =>
				jsonResponse({
					choices: [
						{
							message: {
								content: JSON.stringify({
									...capturedRecipe,
									assumptions: Array(31).fill('Extra assumption')
								})
							}
						}
					]
				})
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 502
	);
});

test('parseDataImage, validateAIRequest, and runAIRequest enforce base64 remainders/trailing bits, 5 MB boundaries, AbortSignal 499, and onValidated order in a single pass', async (t) => {
	assert.throws(
		() => parseDataImage(undefined),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 400 &&
			error.message === 'An image is required for ingredient recognition.'
	);
	assert.throws(
		() => parseDataImage(`data:image/png;base64,${'A'.repeat(7_000_000)}`),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 400 &&
			error.message === 'Image is too large.'
	);

	for (const badFormat of [
		'data:image/svg+xml;base64,aGVsbG8=',
		'data:image/png,aGVsbG8=',
		'data:image/png;base64,',
		'data:image/png;base64,=',
		'data:image/png;base64,==',
		'data:image/png;base64,a===',
		'data:image/png;base64,aG=sbG8=',
		'data:image/png;base64,ab-_',
		'data:image/png;base64,aGVs bG8='
	]) {
		assert.throws(
			() => parseDataImage(badFormat),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 400 &&
				error.message === 'Image must be a base64 data URL for PNG, JPEG, WebP, or GIF.',
			`expected format error for ${badFormat}`
		);
	}

	for (const badBase64 of [
		'data:image/png;base64,A',
		'data:image/png;base64,AAAAA',
		'data:image/png;base64,A=',
		'data:image/png;base64,A==',
		'data:image/png;base64,AQ=',
		'data:image/png;base64,AAE==',
		'data:image/png;base64,AAAA=',
		'data:image/png;base64,AAAA==',
		'data:image/png;base64,AB',
		'data:image/png;base64,AB==',
		'data:image/png;base64,AAB',
		'data:image/png;base64,AAB='
	]) {
		assert.throws(
			() => parseDataImage(badBase64),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 400 &&
				error.message === 'Image data is not valid base64.',
			`expected invalid base64 error for ${badBase64}`
		);
	}

	assert.deepEqual(parseDataImage('DATA:IMAGE/JPG;BASE64,AQ=='), {
		mediaType: 'image/jpeg',
		base64: 'AQ==',
		dataUrl: 'DATA:IMAGE/JPG;BASE64,AQ==',
		byteLength: 1
	});
	assert.deepEqual(parseDataImage('data:image/webp;base64,AAE='), {
		mediaType: 'image/webp',
		base64: 'AAE=',
		dataUrl: 'data:image/webp;base64,AAE=',
		byteLength: 2
	});
	assert.deepEqual(parseDataImage('data:image/gif;base64,aGVsbG8'), {
		mediaType: 'image/gif',
		base64: 'aGVsbG8',
		dataUrl: 'data:image/gif;base64,aGVsbG8',
		byteLength: 5
	});

	// Exact 5 MB decoded boundary (and 5 MB base64 boundary for Anthropic) passes, +1 byte returns 413 without calling onValidated.
	const exactFiveMbImage = `data:image/png;base64,${Buffer.alloc(5 * 1024 * 1024).toString('base64')}`;
	const overFiveMbImage = `data:image/png;base64,${Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64')}`;
	const exactAnthropicImage = `data:image/jpeg;base64,${Buffer.alloc(3_932_160).toString('base64')}`;
	const overAnthropicImage = `data:image/jpeg;base64,${Buffer.alloc(3_932_161).toString('base64')}`;

	assert.ok(
		validateAIRequest({
			action: 'vision',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'vision-key',
			image: exactFiveMbImage
		})
	);
	assert.ok(
		validateAIRequest({
			action: 'capture',
			provider: 'anthropic',
			model: 'claude-sonnet-4-6',
			apiKey: 'anthropic-key',
			image: exactAnthropicImage
		})
	);

	let invalidValidatedCalls = 0;
	for (const invalidPayload of [
		{
			action: 'vision',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'vision-key',
			image: 'data:image/png;base64,AB=='
		},
		{
			action: 'vision',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'vision-key',
			image: overFiveMbImage
		},
		{
			action: 'capture',
			provider: 'anthropic',
			model: 'claude-sonnet-4-6',
			apiKey: 'anthropic-key',
			image: overAnthropicImage
		}
	]) {
		await assert.rejects(
			runAIRequest(
				invalidPayload,
				async () => {
					throw new Error('provider must not run');
				},
				undefined,
				undefined,
				undefined,
				() => {
					invalidValidatedCalls += 1;
				}
			),
			(error: unknown) =>
				error instanceof AIRequestError && (error.status === 400 || error.status === 413)
		);
	}
	assert.equal(invalidValidatedCalls, 0);

	// Single-pass reuse across parseAIRequest -> validateAIRequest -> runAIRequest preserves onValidated order and never mutates request.reasoning.
	const schemaSpy = t.mock.method(AIRequestSchema, 'safeParse');
	const imageSpy = t.mock.method(aiValidation, 'parseDataImage');
	const events: string[] = [];
	const parsedCapture = parseAIRequest({
		action: 'capture',
		provider: 'anthropic',
		model: 'claude-sonnet-4-6',
		apiKey: 'anthropic-key',
		reasoning: { enabled: true },
		image: 'data:image/png;base64,aGVsbG8='
	});
	const validatedCapture = validateAIRequest(parsedCapture, { requireRouteConnectionId: true });
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	let observedAnthropicThinking: unknown;
	await runAIRequest(
		validatedCapture,
		async (input, init) => {
			const url = String(input);
			if (url === 'https://models.dev/api.json') {
				events.push('catalog');
				return jsonResponse({
					anthropic: {
						name: 'Anthropic',
						models: {
							'claude-sonnet-4-6': {
								name: 'Claude Sonnet 4.6',
								reasoning: true,
								reasoning_options: [
									{ type: 'toggle' },
									{ type: 'budget_tokens', min: 1024, max: 16384 }
								],
								modalities: { input: ['text', 'image'], output: ['text'] }
							}
						}
					}
				});
			}
			events.push('provider');
			const body = JSON.parse(String(init?.body));
			observedAnthropicThinking = body.thinking;
			return jsonResponse({
				stop_reason: 'end_turn',
				content: [{ type: 'text', text: JSON.stringify(capturedRecipe) }]
			});
		},
		undefined,
		undefined,
		undefined,
		() => {
			events.push('onValidated');
		}
	);

	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);
	assert.deepEqual(events, ['onValidated', 'catalog', 'provider']);
	assert.deepEqual(observedAnthropicThinking, { type: 'enabled', budget_tokens: 2048 });
	assert.deepEqual(
		validatedCapture.reasoning,
		{ enabled: true },
		'runAIRequest must not mutate validated request.reasoning'
	);

	// Pre-aborted signal on runAIRequest entry with a pre-validated request rejects with 499 before onValidated or fetcher.
	const abortedController = new AbortController();
	abortedController.abort();
	let abortedValidatedCalls = 0;
	await assert.rejects(
		runAIRequest(
			validatedCapture,
			async () => {
				throw new Error('fetcher must not run when signal is already aborted');
			},
			undefined,
			undefined,
			abortedController.signal,
			() => {
				abortedValidatedCalls += 1;
			}
		),
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	assert.equal(abortedValidatedCalls, 0);
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);
});

test('validateAIRequest returns a deeply frozen snapshot carrying its own parsed image and isolates execution from post-validation request mutations', async (t) => {
	const schemaSpy = t.mock.method(AIRequestSchema, 'safeParse');
	const imageSpy = t.mock.method(aiValidation, 'parseDataImage');

	const originalVision = {
		action: 'vision' as const,
		provider: 'openai',
		model: 'gpt-5',
		apiKey: 'key-1',
		reasoning: { effort: 'low' },
		pantry: [{ name: 'Garlic', quantity: 3, unit: 'each', category: 'Produce' }],
		image: 'data:image/png;base64,aGVsbG8='
	};

	const validatedVision = validateAIRequest(originalVision);
	assert.notEqual(validatedVision, originalVision);
	assert.equal(Object.isFrozen(validatedVision), true);
	assert.equal(Object.isFrozen(validatedVision.reasoning), true);
	assert.equal(Object.isFrozen(validatedVision.pantry), true);
	assert.equal(Object.isFrozen(validatedVision.pantry[0]), true);
	assert.ok(validatedVision.parsedImage);
	assert.equal(Object.isFrozen(validatedVision.parsedImage), true);
	assert.deepEqual(validatedVision.parsedImage, {
		mediaType: 'image/png',
		base64: 'aGVsbG8=',
		dataUrl: 'data:image/png;base64,aGVsbG8=',
		byteLength: 5
	});
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	// Direct mutation attempts on the validated snapshot, its nested fields, or its parsedImage fail.
	assert.throws(() => {
		(validatedVision as { image?: string }).image = 'data:image/jpeg;base64,AQ==';
	}, TypeError);
	assert.throws(() => {
		(validatedVision.parsedImage as { base64: string }).base64 = 'AQ==';
	}, TypeError);
	assert.throws(() => {
		(validatedVision.reasoning as { effort?: string }).effort = 'high';
	}, TypeError);
	assert.throws(() => {
		(validatedVision.pantry[0] as { name: string }).name = 'Arsenic';
	}, TypeError);

	// Mutate the caller's original request after validation (including changing the image to an invalid/different payload,
	// changing provider/model/apiKey, and mutating nested objects/arrays).
	originalVision.provider = 'anthropic';
	originalVision.model = 'claude-sonnet-4-6';
	originalVision.apiKey = 'key-2';
	originalVision.reasoning.effort = 'high';
	originalVision.pantry[0].name = 'Mutated Ingredient';
	originalVision.image = 'data:image/jpeg;base64,not-valid-base64';

	let observedVisionUrl = '';
	let observedVisionAuth = '';
	let observedVisionBody: Record<string, any> | undefined;
	await runAIRequest(validatedVision, async (input, init) => {
		const url = String(input);
		if (url === 'https://models.dev/api.json') {
			return jsonResponse({
				openai: {
					name: 'OpenAI',
					models: {
						'gpt-5': {
							name: 'GPT-5',
							reasoning: true,
							reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
							modalities: { input: ['text', 'image'], output: ['text'] }
						}
					}
				}
			});
		}
		observedVisionUrl = url;
		observedVisionAuth = new Headers(init?.headers).get('authorization') ?? '';
		observedVisionBody = JSON.parse(String(init?.body));
		return jsonResponse({
			choices: [
				{
					finish_reason: 'stop',
					message: {
						content: JSON.stringify({
							ingredients: [{ name: 'Garlic', quantity: 3, unit: 'each', category: 'Produce' }]
						})
					}
				}
			]
		});
	});

	assert.equal(observedVisionUrl, 'https://api.openai.com/v1/chat/completions');
	assert.equal(observedVisionAuth, 'Bearer key-1');
	assert.equal(observedVisionBody?.model, 'gpt-5');
	assert.equal(observedVisionBody?.reasoning_effort, 'low');
	const sentImageUrl = observedVisionBody?.messages?.[1]?.content?.find(
		(part: { type?: string }) => part.type === 'image_url'
	)?.image_url?.url;
	assert.equal(sentImageUrl, 'data:image/png;base64,aGVsbG8=');
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	// Also verify capture + chat + Host AI override snapshots isolate nested prompt/messages/image mutations.
	schemaSpy.mock.resetCalls();
	imageSpy.mock.resetCalls();

	const originalCapture = {
		action: 'capture' as const,
		usePersonalAI: false,
		provider: 'anthropic',
		model: 'claude-sonnet-4-6',
		apiKey: 'key-3',
		reasoning: { enabled: false, effort: 'high' },
		prompt: 'Original braised fennel notes',
		image: 'data:image/webp;base64,AAE='
	};
	const parsedCapture = parseAIRequest(originalCapture);
	assert.equal(Object.isFrozen(parsedCapture), true);
	assert.throws(() => {
		(parsedCapture as { prompt?: string }).prompt = 'Tampered parsed prompt';
	}, TypeError);

	const hostOverridden = withHostAIOverride(parsedCapture, {
		model: '  gpt-5-codex  ',
		accountId: 'host-acct-1'
	});
	assert.notEqual(hostOverridden, parsedCapture);
	assert.equal(Object.isFrozen(hostOverridden), true);
	assert.equal(hostOverridden.provider, 'chatgpt');
	assert.equal(hostOverridden.model, 'gpt-5-codex');
	assert.equal(hostOverridden.connectionId, 'host-acct-1');
	assert.equal(hostOverridden.reasoning, undefined);
	assert.equal(hostOverridden.apiKey, undefined);
	assert.equal(hostOverridden.usePersonalAI, undefined);
	// Initial parsedCapture remains intact as well.
	assert.equal(parsedCapture.provider, 'anthropic');

	const validatedHostCapture = validateAIRequest(hostOverridden, {
		requireRouteConnectionId: true
	});
	assert.notEqual(validatedHostCapture, hostOverridden);
	assert.equal(Object.isFrozen(validatedHostCapture), true);
	assert.equal(validatedHostCapture.parsedImage?.dataUrl, 'data:image/webp;base64,AAE=');
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	// Mutate originalCapture after parse/override/validation and verify execution still uses validatedHostCapture.
	originalCapture.prompt = 'Mutated capture prompt after validation';
	originalCapture.image = 'data:image/png;base64,bad!';

	let observedCapturePayload: Record<string, any> | undefined;
	await runAIRequest(
		validatedHostCapture,
		async (_input, init) => {
			observedCapturePayload = JSON.parse(String(init?.body));
			const sse =
				`data: ${JSON.stringify({
					type: 'response.output_text.delta',
					delta: JSON.stringify({ ...capturedRecipe, assumptions: [] })
				})}\r\n\r\n` +
				`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
				'data: [DONE]\r\n\r\n';
			return new Response(sse, {
				status: 200,
				headers: { 'content-type': 'text/event-stream' }
			});
		},
		undefined,
		{ accessToken: 'tok-host', codex: true }
	);
	const serializedInput = JSON.stringify(observedCapturePayload?.input);
	assert.match(serializedInput, /Original braised fennel notes/);
	assert.doesNotMatch(serializedInput, /Mutated capture prompt/);
	assert.ok(serializedInput.includes('data:image/webp;base64,AAE='));
	assert.equal(schemaSpy.mock.callCount(), 1);
	assert.equal(imageSpy.mock.callCount(), 1);

	// Forged frozen objects with a fake parsedImage are never trusted without going through validateAIRequest.
	const forgedFrozen = Object.freeze({
		action: 'vision' as const,
		provider: 'openai',
		model: 'gpt-4.1-mini',
		apiKey: 'key-4',
		image: 'data:image/png;base64,not-valid-base64',
		parsedImage: Object.freeze({
			mediaType: 'image/png',
			base64: 'aGVsbG8=',
			dataUrl: 'data:image/png;base64,aGVsbG8=',
			byteLength: 5
		})
	});
	await assert.rejects(
		runAIRequest(forgedFrozen, async () => {
			throw new Error('forged request must fail validation before provider call');
		}),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 400 &&
			error.message === 'Image must be a base64 data URL for PNG, JPEG, WebP, or GIF.'
	);
});

test('search fails with a clear configuration error when Brave is not configured', async () => {
	const previous = process.env.BRAVE_SEARCH_API_KEY;
	delete process.env.BRAVE_SEARCH_API_KEY;
	try {
		await assert.rejects(
			runAIRequest({ action: 'search', prompt: 'lentil soup' }, async () => {
				throw new Error('fetch should not be called');
			}),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 503 &&
				error.message ===
					'Recipe search is not configured on this installation. Ask the server operator to enable online recipe search.' &&
				!error.message.includes('BRAVE_SEARCH_API_KEY')
		);
	} finally {
		if (previous === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previous;
	}
});

test('search returns only real Brave results with HTTPS URLs', async () => {
	const previous = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'brave-test-key';
	let observedUrl = '';
	let observedHeaders: Headers | undefined;
	const fetcher: typeof fetch = async (input, init) => {
		observedUrl = String(input);
		observedHeaders = new Headers(init?.headers);
		return jsonResponse({
			web: {
				results: [
					{
						title: 'Lentil soup',
						url: 'https://recipes.example/lentils',
						description: 'A soup recipe.'
					},
					{
						title: 'Unsafe link',
						url: 'http://example.test/recipe',
						description: 'Should be omitted.'
					}
				]
			}
		});
	};

	try {
		const result = await runAIRequest(
			{
				action: 'search',
				prompt: 'lentil soup',
				provider: 'openai',
				model: '',
				apiKey: ''
			},
			fetcher
		);
		assert.equal(new URL(observedUrl).origin, 'https://api.search.brave.com');
		assert.match(new URL(observedUrl).searchParams.get('q') ?? '', /recipe/);
		assert.equal(observedHeaders?.get('x-subscription-token'), 'brave-test-key');
		assert.deepEqual(result, {
			results: [
				{
					title: 'Lentil soup',
					url: 'https://recipes.example/lentils',
					description: 'A soup recipe.'
				}
			]
		});
	} finally {
		if (previous === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previous;
	}
});

test('normalizeRecipeSearchQuery strips AI and pantry instructions before querying Brave Search', async () => {
	assert.equal(normalizeRecipeSearchQuery(''), 'seasonal weeknight recipes');
	assert.equal(normalizeRecipeSearchQuery('   '), 'seasonal weeknight recipes');
	assert.equal(normalizeRecipeSearchQuery('mac and cheese'), 'mac and cheese recipe');
	assert.equal(normalizeRecipeSearchQuery('no-cook gazpacho'), 'no-cook gazpacho recipe');
	assert.equal(normalizeRecipeSearchQuery('麻婆豆腐'), '麻婆豆腐 recipe');
	assert.equal(
		normalizeRecipeSearchQuery('seasonal weeknight recipes'),
		'seasonal weeknight recipes'
	);
	assert.equal(
		normalizeRecipeSearchQuery(
			'Use these ingredients first, prioritizing them because they are expiring: spinach, chickpeas, feta. Build a practical recipe that uses as much of them as possible while following my preferences.'
		),
		'spinach, chickpeas, feta recipe'
	);
	assert.equal(
		normalizeRecipeSearchQuery(
			'Build practical recipes around what is currently in my pantry: black beans, sweet potato, lime.'
		),
		'black beans, sweet potato, lime recipe'
	);
	assert.equal(normalizeRecipeSearchQuery('pantry pasta'), 'pantry pasta recipe');
	assert.equal(normalizeRecipeSearchQuery('İzmir köfte'), 'İzmir köfte recipe');

	const previous = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'brave-test-key';
	let observedQuery = '';
	try {
		await runAIRequest(
			{
				action: 'search',
				prompt:
					'Use these ingredients first, prioritizing them because they are expiring: mushrooms, thyme. Build a practical recipe that uses as much of them as possible while following my preferences.',
				provider: 'openai',
				model: '',
				apiKey: ''
			},
			async (input) => {
				observedQuery = new URL(String(input)).searchParams.get('q') ?? '';
				return jsonResponse({ web: { results: [] } });
			}
		);
		assert.equal(observedQuery, 'mushrooms, thyme recipe');
	} finally {
		if (previous === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previous;
	}
});

test('token budgets apply action tiers, reasoning reserves, provider keys, and keep Google distinct', async () => {
	const catalog = {
		openai: {
			name: 'OpenAI',
			models: {
				'gpt-test': {
					reasoning: true,
					reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		},
		openrouter: {
			name: 'OpenRouter',
			models: {
				'or-test': {
					reasoning: true,
					reasoning_options: [
						{ type: 'effort', values: ['low', 'high'] },
						{ type: 'toggle' },
						{ type: 'budget_tokens', min: 0, max: 8192 }
					],
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		},
		anthropic: {
			name: 'Anthropic',
			models: {
				'claude-adaptive': {
					reasoning: true,
					reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				},
				'claude-budget': {
					reasoning: true,
					reasoning_options: [{ type: 'budget_tokens', min: 1024, max: 8192 }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		},
		google: {
			name: 'Google',
			models: {
				'gemini-effort': {
					reasoning: true,
					reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				},
				'gemini-budget': {
					reasoning: true,
					reasoning_options: [{ type: 'budget_tokens', min: 1024, max: 8192 }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		}
	};

	const recipeForNutrition = { ...generatedRecipe, id: 'recipe-1' };
	const chatContext = JSON.stringify({
		recipes: [],
		meals: [],
		pantry: [],
		shopping: [],
		today: '2026-11-21'
	});
	const actionInputs: Array<{
		action: 'chat' | 'generate' | 'capture' | 'vision' | 'nutrition';
		expectedBase: number;
		extra: Record<string, unknown>;
		responsePayload: unknown;
	}> = [
		{
			action: 'chat',
			expectedBase: 8192,
			extra: { messages: [{ role: 'user', content: 'Plan dinner.' }], context: chatContext },
			responsePayload: { reply: 'Dinner is arranged.', commands: [] }
		},
		{
			action: 'generate',
			expectedBase: 4096,
			extra: { preferences },
			responsePayload: { recipes: [generatedRecipe] }
		},
		{
			action: 'capture',
			expectedBase: 4096,
			extra: { prompt: 'Rice and chickpeas' },
			responsePayload: capturedRecipe
		},
		{
			action: 'vision',
			expectedBase: 1200,
			extra: { image: 'data:image/png;base64,aGVsbG8=' },
			responsePayload: {
				ingredients: [{ name: 'apple', quantity: 1, unit: 'item', category: 'Produce' }]
			}
		},
		{
			action: 'nutrition',
			expectedBase: 1200,
			extra: { recipe: recipeForNutrition },
			responsePayload: nutrition
		}
	];

	for (const { action, expectedBase, extra, responsePayload } of actionInputs) {
		for (const [provider, model] of [
			['openai', 'gpt-test'],
			['openrouter', 'or-test'],
			['anthropic', 'claude-adaptive']
		] as const) {
			let observedBody: any;
			await runAIRequest(
				{ action, provider, model, apiKey: 'test-key', ...extra },
				async (input, init) => {
					if (String(input) === 'https://models.dev/api.json') return jsonResponse(catalog);
					observedBody = JSON.parse(String(init?.body));
					const serialized = JSON.stringify(responsePayload);
					return provider === 'anthropic'
						? jsonResponse({ content: [{ type: 'text', text: serialized }] })
						: jsonResponse({ choices: [{ message: { content: serialized } }] });
				}
			);

			if (provider === 'openai') {
				assert.equal(observedBody.max_completion_tokens, expectedBase, `${provider}:${action}`);
				assert.equal(observedBody.max_tokens, undefined, `${provider}:${action}`);
			} else {
				assert.equal(observedBody.max_tokens, expectedBase, `${provider}:${action}`);
				assert.equal(observedBody.max_completion_tokens, undefined, `${provider}:${action}`);
			}
		}
	}

	const reserveCases: Array<{
		label: string;
		provider: 'openai' | 'openrouter' | 'anthropic';
		model: string;
		reasoning?: Record<string, unknown>;
		expectedTokens: number;
	}> = [
		{
			label: 'openai effort without budgetTokens adds 4096',
			provider: 'openai',
			model: 'gpt-test',
			reasoning: { effort: 'high' },
			expectedTokens: 1200 + 4096
		},
		{
			label: 'openrouter effort without budgetTokens adds 4096',
			provider: 'openrouter',
			model: 'or-test',
			reasoning: { effort: 'high' },
			expectedTokens: 1200 + 4096
		},
		{
			label: 'openrouter explicit budgetTokens adds exact budget',
			provider: 'openrouter',
			model: 'or-test',
			reasoning: { budgetTokens: 2048 },
			expectedTokens: 1200 + 2048
		},
		{
			label: 'openrouter zero budgetTokens adds 0',
			provider: 'openrouter',
			model: 'or-test',
			reasoning: { budgetTokens: 0 },
			expectedTokens: 1200
		},
		{
			label: 'anthropic adaptive effort without budgetTokens adds 4096',
			provider: 'anthropic',
			model: 'claude-adaptive',
			reasoning: { effort: 'high' },
			expectedTokens: 1200 + 4096
		},
		{
			label: 'anthropic explicit budgetTokens adds exact budget',
			provider: 'anthropic',
			model: 'claude-budget',
			reasoning: { budgetTokens: 3072 },
			expectedTokens: 1200 + 3072
		}
	];

	for (const { label, provider, model, reasoning, expectedTokens } of reserveCases) {
		let observedBody: any;
		await runAIRequest(
			{
				action: 'nutrition',
				provider,
				model,
				apiKey: 'test-key',
				recipe: recipeForNutrition,
				reasoning
			},
			async (input, init) => {
				if (String(input) === 'https://models.dev/api.json') return jsonResponse(catalog);
				observedBody = JSON.parse(String(init?.body));
				return provider === 'anthropic'
					? jsonResponse({ content: [{ type: 'text', text: JSON.stringify(nutrition) }] })
					: jsonResponse({ choices: [{ message: { content: JSON.stringify(nutrition) } }] });
			}
		);
		const actual =
			provider === 'openai' ? observedBody.max_completion_tokens : observedBody.max_tokens;
		assert.equal(actual, expectedTokens, label);
	}

	for (const [model, reasoning, expectedMaxOutputTokens] of [
		['gemini-effort', undefined, 8192],
		['gemini-effort', { effort: 'high' }, 8192],
		['gemini-budget', { budgetTokens: 2048 }, 8192 + 2048]
	] as const) {
		let observedBody: any;
		await runAIRequest(
			{
				action: 'nutrition',
				provider: 'google',
				model,
				apiKey: 'test-key',
				recipe: recipeForNutrition,
				reasoning
			},
			async (input, init) => {
				if (String(input) === 'https://models.dev/api.json') return jsonResponse(catalog);
				observedBody = JSON.parse(String(init?.body));
				return jsonResponse({
					candidates: [{ content: { parts: [{ text: JSON.stringify(nutrition) }] } }]
				});
			}
		);
		assert.equal(observedBody.generationConfig.maxOutputTokens, expectedMaxOutputTokens);
	}
});

test('capture URL validation allows arbitrary public HTTPS hosts while blocking unsafe targets', () => {
	assert.equal(validateCaptureRecipeUrl('https://recipes.example.test/path#section').hash, '');
	assert.equal(validateCaptureRecipeUrl('https://8.8.8.8/recipe').hostname, '8.8.8.8');
	assert.equal(
		validateCaptureRecipeUrl('https://[2606:4700:4700::1111]/recipe').protocol,
		'https:'
	);
	for (const url of [
		'http://recipes.example.test/recipe',
		'https://user:pass@recipes.example.test/recipe',
		'https://recipes.example.test:8443/recipe',
		'https://127.0.0.1/recipe',
		'https://10.2.3.4/recipe',
		'https://169.254.169.254/latest/meta-data',
		'https://192.168.1.3/recipe',
		'https://[::1]/recipe',
		'https://[fc00::1]/recipe',
		'https://localhost/recipe',
		'https://private.local/recipe'
	]) {
		assert.throws(
			() => validateCaptureRecipeUrl(url),
			(error: unknown) => error instanceof AIRequestError && error.status === 400,
			url
		);
	}
});

test('capture URL and DNS validation preserve server IPv4 192.0.0.0/16 and extended IPv6 reserved prefix blocks', async () => {
	for (const url of [
		'https://192.0.1.1/recipe',
		'https://[3fff::1]/recipe',
		'https://[2001:100::1]/recipe',
		'https://[2001:dbf::1]/recipe'
	]) {
		assert.throws(
			() => validateCaptureRecipeUrl(url),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 400 &&
				error.message === 'Recipe page host must be public.',
			url
		);
	}
	for (const address of ['192.0.1.1', '3fff::1', '2001:100::1', '2001:dbf::1']) {
		await assert.rejects(
			fetchCaptureRecipePage('https://recipes.example.test/recipe', {
				resolveAddresses: async () => [address],
				requestPinned: async () => new Response('<html></html>')
			}),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 400 &&
				error.message === 'Recipe page host did not resolve to a public address.'
		);
	}
});

test('capture page transport rejects private DNS answers and unsafe redirects', async () => {
	let requests = 0;
	await assert.rejects(
		fetchCaptureRecipePage('https://recipes.example.test/recipe', {
			resolveAddresses: async () => ['127.0.0.1'],
			requestPinned: async () => {
				requests += 1;
				return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
			}
		}),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	assert.equal(requests, 0);

	await assert.rejects(
		fetchCaptureRecipePage('https://recipes.example.test/recipe', {
			resolveAddresses: async () => ['93.184.216.34'],
			requestPinned: async () => {
				requests += 1;
				return new Response(null, {
					status: 302,
					headers: { location: 'https://169.254.169.254/latest/meta-data' }
				});
			}
		}),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	assert.equal(requests, 1);
});

test('capture page transport aborts a pending pinned request when its caller disconnects', async () => {
	const controller = new AbortController();
	let markStarted!: () => void;
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	let abortObserved = false;
	const request = fetchCaptureRecipePage('https://recipes.example.test/recipe', {
		signal: controller.signal,
		resolveAddresses: async () => ['93.184.216.34'],
		requestPinned: async (_url, _address, signal) =>
			new Promise((_resolve, reject) => {
				markStarted();
				signal.addEventListener(
					'abort',
					() => {
						abortObserved = true;
						reject(new DOMException('Page request aborted.', 'AbortError'));
					},
					{ once: true }
				);
			})
	});

	await started;
	controller.abort();
	await assert.rejects(request);
	assert.equal(abortObserved, true);
});

test('capture page transport pins an arbitrary public host before requesting it', async () => {
	let observedHost = '';
	let observedAddress = '';
	const response = await fetchCaptureRecipePage('https://recipes.example.test/recipe', {
		resolveAddresses: async (hostname) => {
			assert.equal(hostname, 'recipes.example.test');
			return ['93.184.216.34'];
		},
		requestPinned: async (url, address) => {
			observedHost = url.hostname;
			observedAddress = address;
			return new Response('<html><body>recipe</body></html>', {
				headers: { 'content-type': 'text/html' }
			});
		}
	});

	assert.equal(observedHost, 'recipes.example.test');
	assert.equal(observedAddress, '93.184.216.34');
	assert.match(await response.text(), /recipe/);
});

test('capture page transport caps arbitrary-host pages at one megabyte', async () => {
	await assert.rejects(
		fetchCaptureRecipePage('https://recipes.example.test/recipe', {
			resolveAddresses: async () => ['93.184.216.34'],
			requestPinned: async () =>
				new Response(new Uint8Array(1_000_001), {
					headers: { 'content-type': 'text/html' }
				})
		}),
		(error: unknown) => error instanceof AIRequestError && error.status === 413
	);
});

test('models catalog discovers providers and marks image input models', () => {
	const catalog = {
		openai: {
			name: 'OpenAI',
			models: {
				'gpt-4.1-mini': { name: 'GPT-4.1 mini', modalities: { input: ['text', 'image'] } },
				'o1-mini': { name: 'o1 mini', modalities: { input: ['text'] } }
			}
		},
		anthropic: {
			name: 'Anthropic',
			models: { 'claude-sonnet': { modalities: { input: ['text', 'image'] } } }
		},
		google: { name: 'Google', models: { gemini: { modalities: { input: ['text', 'image'] } } } }
	};
	assert.deepEqual(transformModelCatalog(catalog), {
		providers: [
			{
				id: 'openai',
				name: 'OpenAI',
				supported: true,
				models: [
					{ id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', vision: true },
					{ id: 'o1-mini', name: 'o1 mini', vision: false }
				]
			},
			{
				id: 'anthropic',
				name: 'Anthropic',
				supported: true,
				models: [{ id: 'claude-sonnet', name: 'claude-sonnet', vision: true }]
			},
			{
				id: 'google',
				name: 'Google',
				supported: true,
				models: [{ id: 'gemini', name: 'gemini', vision: true }]
			}
		]
	});
});

test('model endpoint fetch uses the public models.dev catalog URL', async () => {
	let observedUrl = '';
	const fetcher: typeof fetch = async (input) => {
		observedUrl = String(input);
		return jsonResponse({
			openrouter: {
				name: 'OpenRouter',
				models: {
					'openai/gpt-4.1-mini': { name: 'GPT-4.1 mini', modalities: { input: ['text', 'image'] } }
				}
			}
		});
	};

	const result = await getSupportedModels(fetcher);
	assert.equal(observedUrl, 'https://models.dev/api.json');
	assert.deepEqual(result.providers, [
		{
			id: 'openrouter',
			name: 'OpenRouter',
			supported: true,
			models: [{ id: 'openai/gpt-4.1-mini', name: 'GPT-4.1 mini', vision: true }]
		}
	]);
});

test('provider catalog validates HTTPS documentation URLs, supported flags, and apiKeyHint metadata', () => {
	const catalog = {
		openai: {
			name: 'OpenAI',
			doc: 'https://platform.openai.com/docs',
			env: ['OPENAI_ORG_ID', 'OPENAI_API_KEY'],
			models: {
				'gpt-4.1-mini': { name: 'GPT-4.1 mini', modalities: { input: ['text', 'image'] } }
			}
		},
		anthropic: {
			name: 'Anthropic',
			doc: 'http://insecure.example/docs',
			models: { 'claude-sonnet': { modalities: { input: ['text', 'image'] } } }
		},
		google: {
			name: 'Google',
			doc: 12345,
			models: { gemini: { modalities: { input: ['text', 'image'] } } }
		},
		groq: {
			name: 'Groq',
			doc: 'https://user:pass@console.groq.com/docs',
			models: { llama: { modalities: { input: ['text'] } } }
		},
		'uncurated-provider': {
			name: 'Uncurated Provider',
			doc: 'https://docs.uncurated.example/v1',
			env: ['UNCURATED_TOKEN'],
			models: { 'custom-model': { name: 'Custom Model', modalities: { input: ['text'] } } }
		}
	};
	assert.deepEqual(transformModelCatalog(catalog), {
		providers: [
			{
				id: 'openai',
				name: 'OpenAI',
				supported: true,
				apiKeyHint: 'OPENAI_API_KEY',
				documentation: 'https://platform.openai.com/docs',
				models: [{ id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', vision: true }]
			},
			{
				id: 'anthropic',
				name: 'Anthropic',
				supported: true,
				models: [{ id: 'claude-sonnet', name: 'claude-sonnet', vision: true }]
			},
			{
				id: 'google',
				name: 'Google',
				supported: true,
				models: [{ id: 'gemini', name: 'gemini', vision: true }]
			},
			{
				id: 'groq',
				name: 'Groq',
				supported: true,
				models: [{ id: 'llama', name: 'llama', vision: false }]
			},
			{
				id: 'uncurated-provider',
				name: 'Uncurated Provider',
				supported: false,
				apiKeyHint: 'UNCURATED_TOKEN',
				documentation: 'https://docs.uncurated.example/v1',
				models: [{ id: 'custom-model', name: 'Custom Model', vision: false }]
			}
		]
	});
});

test('shared JSON fetches preserve timeouts, request signals, error mappings, and credential destinations', async (t) => {
	const observedTimeouts: number[] = [];
	const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
	t.mock.method(AbortSignal, 'timeout', ((ms: number) => {
		observedTimeouts.push(ms);
		return originalTimeout(ms);
	}) as typeof AbortSignal.timeout);

	type ObservedCall = {
		url: string;
		method?: string;
		redirect?: RequestRedirect;
		headers: Headers;
		signal?: AbortSignal | null;
	};
	const observedCalls: ObservedCall[] = [];
	const recordCall = (input: RequestInfo | URL, init?: RequestInit) => {
		observedCalls.push({
			url: String(input),
			method: init?.method,
			redirect: init?.redirect,
			headers: new Headers(init?.headers),
			signal: init?.signal
		});
	};

	// 1. Credential destinations, redirect: 'error', and exact timeouts (30s standard vs 90s active reasoning, 15s search/catalog).
	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'key-openai',
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(nutrition) } }]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [30_000]);
	assert.equal(observedCalls.at(-1)?.url, 'https://api.openai.com/v1/chat/completions');
	assert.equal(observedCalls.at(-1)?.redirect, 'error');
	assert.equal(observedCalls.at(-1)?.headers.get('authorization'), 'Bearer key-openai');
	assert.equal(observedCalls.at(-1)?.headers.get('x-api-key'), null);
	assert.equal(observedCalls.at(-1)?.headers.get('x-goog-api-key'), null);

	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'openai',
			model: 'o3-mini',
			apiKey: 'key-openai',
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(nutrition) } }]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [90_000]);

	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'groq',
			model: 'llama-3.3-70b',
			apiKey: 'key-groq',
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(nutrition) } }]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [30_000]);
	assert.equal(observedCalls.at(-1)?.url, 'https://api.groq.com/openai/v1/chat/completions');
	assert.equal(observedCalls.at(-1)?.redirect, 'error');
	assert.equal(observedCalls.at(-1)?.headers.get('authorization'), 'Bearer key-groq');

	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'google',
			model: 'gemini-2.0-flash',
			apiKey: 'key-google',
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				candidates: [
					{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(nutrition) }] } }
				]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [30_000]);
	assert.equal(
		observedCalls.at(-1)?.url,
		'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent'
	);
	assert.equal(observedCalls.at(-1)?.redirect, 'error');
	assert.equal(observedCalls.at(-1)?.headers.get('x-goog-api-key'), 'key-google');
	assert.equal(observedCalls.at(-1)?.headers.get('authorization'), null);

	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'google',
			model: 'gemini-2.5-pro',
			apiKey: 'key-google',
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				candidates: [
					{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(nutrition) }] } }
				]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [90_000]);

	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'anthropic',
			model: 'claude-sonnet-4-5',
			apiKey: 'key-anth',
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				stop_reason: 'end_turn',
				content: [{ type: 'text', text: JSON.stringify(nutrition) }]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [30_000]);
	assert.equal(observedCalls.at(-1)?.url, 'https://api.anthropic.com/v1/messages');
	assert.equal(observedCalls.at(-1)?.redirect, 'error');
	assert.equal(observedCalls.at(-1)?.headers.get('x-api-key'), 'key-anth');
	assert.equal(observedCalls.at(-1)?.headers.get('anthropic-version'), '2023-06-01');
	assert.equal(observedCalls.at(-1)?.headers.get('authorization'), null);

	observedTimeouts.length = 0;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'anthropic',
			model: 'claude-sonnet-4-5',
			apiKey: 'key-anth',
			reasoning: {},
			recipe: generatedRecipe
		},
		async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				stop_reason: 'end_turn',
				content: [{ type: 'text', text: JSON.stringify(nutrition) }]
			});
		}
	);
	assert.deepEqual(observedTimeouts, [90_000]);

	// Unmapped or prototype provider keys never trigger an outbound credential fetch.
	let unmappedCalls = 0;
	for (const unsupportedProvider of ['azure', 'toString']) {
		await assert.rejects(
			runAIRequest(
				{
					action: 'nutrition',
					provider: unsupportedProvider,
					model: 'custom-model',
					apiKey: 'key-unused',
					recipe: generatedRecipe
				},
				async () => {
					unmappedCalls += 1;
					return jsonResponse({});
				}
			),
			(error: unknown) => error instanceof AIRequestError && error.status === 400
		);
	}
	assert.equal(unmappedCalls, 0);

	// 2. Search and model catalog timeouts (15s), headers, credential isolation, and service-specific error mappings.
	const previousBraveKey = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'key-brave';
	try {
		observedTimeouts.length = 0;
		await runAIRequest({ action: 'search', prompt: 'pasta' }, async (input, init) => {
			recordCall(input, init);
			return jsonResponse({
				web: {
					results: [
						{ title: 'Lemon Pasta', url: 'https://recipes.example.test/pasta', description: 'Yum' }
					]
				}
			});
		});
		assert.deepEqual(observedTimeouts, [15_000]);
		assert.match(
			observedCalls.at(-1)?.url ?? '',
			/^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?/
		);
		assert.equal(observedCalls.at(-1)?.redirect, 'error');
		assert.equal(observedCalls.at(-1)?.headers.get('x-subscription-token'), 'key-brave');
		assert.equal(observedCalls.at(-1)?.headers.get('authorization'), null);

		await assert.rejects(
			runAIRequest({ action: 'search', prompt: 'pasta' }, async () => {
				throw new DOMException('Timed out', 'TimeoutError');
			}),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 504 &&
				error.code === 'timeout' &&
				error.message === 'recipe search request timed out.'
		);
		await assert.rejects(
			runAIRequest({ action: 'search', prompt: 'pasta' }, async () => {
				throw new TypeError('socket hang up');
			}),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 502 &&
				error.code === 'upstream_error' &&
				error.message === 'recipe search request could not be completed.'
		);
		await assert.rejects(
			runAIRequest({ action: 'search', prompt: 'pasta' }, async () => new Response('not-json')),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 502 &&
				error.message === 'recipe search returned an invalid response.'
		);
		await assert.rejects(
			runAIRequest(
				{ action: 'search', prompt: 'pasta' },
				async () => new Response('bad request', { status: 400 })
			),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 400 &&
				error.code === 'invalid_input' &&
				error.message === 'Recipe search rejected this request. Check your query and try again.'
		);
		await assert.rejects(
			runAIRequest(
				{ action: 'search', prompt: 'pasta' },
				async () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } })
			),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 429 &&
				error.code === 'rate_limited' &&
				error.retryAfter === 30 &&
				error.message.startsWith('Recipe search rate limit reached.')
		);

		const searchAbort = new AbortController();
		let searchStarted!: () => void;
		const searchInFlight = new Promise<void>((resolve) => (searchStarted = resolve));
		const pendingSearch = runAIRequest(
			{ action: 'search', prompt: 'pasta' },
			async (_input, init) =>
				new Promise((_resolve, reject) => {
					searchStarted();
					init?.signal?.addEventListener(
						'abort',
						() => reject(new DOMException('Aborted', 'AbortError')),
						{ once: true }
					);
				}),
			undefined,
			undefined,
			searchAbort.signal
		);
		await searchInFlight;
		searchAbort.abort();
		await assert.rejects(
			pendingSearch,
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 499 &&
				error.code === 'request_cancelled'
		);
	} finally {
		if (previousBraveKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previousBraveKey;
	}

	observedTimeouts.length = 0;
	await getSupportedModels(async (input, init) => {
		recordCall(input, init);
		return jsonResponse({
			openai: {
				name: 'OpenAI',
				models: { 'gpt-4.1-mini': { name: 'GPT-4.1 mini', modalities: { input: ['text'] } } }
			}
		});
	});
	assert.deepEqual(observedTimeouts, [15_000]);
	assert.equal(observedCalls.at(-1)?.url, 'https://models.dev/api.json');
	assert.equal(observedCalls.at(-1)?.redirect, 'error');
	assert.equal(observedCalls.at(-1)?.headers.get('accept'), 'application/json');
	assert.equal(observedCalls.at(-1)?.headers.get('user-agent'), 'Flavorithm/1.0');
	assert.equal(observedCalls.at(-1)?.headers.get('authorization'), null);
	assert.equal(observedCalls.at(-1)?.headers.get('x-api-key'), null);
	assert.equal(observedCalls.at(-1)?.headers.get('x-goog-api-key'), null);
	assert.equal(observedCalls.at(-1)?.headers.get('x-subscription-token'), null);

	await assert.rejects(
		getSupportedModels(async () => {
			throw new DOMException('Timed out', 'TimeoutError');
		}),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 504 &&
			error.code === 'timeout' &&
			error.message === 'Model catalog request timed out.'
	);
	await assert.rejects(
		getSupportedModels(async () => {
			throw new TypeError('network down');
		}),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 502 &&
			error.code === 'upstream_error' &&
			error.message === 'Model catalog request could not be completed.'
	);
	await assert.rejects(
		getSupportedModels(async () => new Response('not-json')),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 502 &&
			error.message === 'Model catalog returned an invalid response.'
	);
	await assert.rejects(
		getSupportedModels(async () => new Response('{}', { status: 400 })),
		(error: unknown) =>
			error instanceof AIRequestError &&
			error.status === 400 &&
			error.code === 'invalid_input' &&
			error.message === 'Model catalog rejected this request. Check your query and try again.'
	);

	// 3. Direct getSupportedModels requestSignal cancellation (both pre-aborted and in-flight) and mid-body abort.
	const preAbortedCatalog = new AbortController();
	preAbortedCatalog.abort();
	let preAbortedCalls = 0;
	await assert.rejects(
		getSupportedModels(async () => {
			preAbortedCalls += 1;
			return jsonResponse({});
		}, preAbortedCatalog.signal),
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	assert.equal(preAbortedCalls, 0);

	const inFlightCatalogAbort = new AbortController();
	let catalogStarted!: () => void;
	const catalogInFlight = new Promise<void>((resolve) => (catalogStarted = resolve));
	const pendingCatalog = getSupportedModels(
		async (_input, init) =>
			new Promise((_resolve, reject) => {
				assert.ok(init?.signal);
				assert.notEqual(init.signal, inFlightCatalogAbort.signal);
				catalogStarted();
				init?.signal?.addEventListener(
					'abort',
					() => reject(new DOMException('Aborted', 'AbortError')),
					{ once: true }
				);
			}),
		inFlightCatalogAbort.signal
	);
	await catalogInFlight;
	inFlightCatalogAbort.abort();
	await assert.rejects(
		pendingCatalog,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);

	const bodyAbort = new AbortController();
	await assert.rejects(
		getSupportedModels(async () => {
			const response = new Response('{truncated');
			bodyAbort.abort();
			return response;
		}, bodyAbort.signal),
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
});

test('upstream 400, 401, 403, 404, and 429 responses return distinct statuses and Retry-After wait times instead of 502', async () => {
	for (const provider of ['openai', 'anthropic', 'google'] as const) {
		for (const status of [400, 401, 403, 404, 429] as const) {
			await assert.rejects(
				runAIRequest(
					{
						action: 'nutrition',
						provider,
						model: 'test-model',
						apiKey: 'secret-provider-key',
						recipe: generatedRecipe
					},
					async () =>
						new Response(JSON.stringify({ error: { message: `Provider returned ${status}` } }), {
							status,
							headers: {
								'content-type': 'application/json',
								...(status === 429 ? { 'retry-after': '90' } : {})
							}
						})
				),
				(error: unknown) => {
					assert.ok(error instanceof AIRequestError);
					assert.equal(error.status, status, `${provider} ${status} should preserve status`);
					assert.notEqual(error.status, 502);
					assert.equal(error.message.includes('secret-provider-key'), false);
					if (status === 429) {
						assert.equal(error.retryAfter, 90);
						assert.match(error.message, /2 minutes/);
					} else {
						assert.match(error.message, /Settings|API key|model|limit|input/i);
					}
					return true;
				}
			);
		}
	}
});

test('length and max_tokens cutoffs return 422 output_truncated with clear recovery steps instead of 502', async () => {
	const cutoffCases: Array<{
		provider: 'openai' | 'anthropic' | 'google';
		payload: unknown;
	}> = [
		{
			provider: 'openai',
			payload: {
				choices: [{ finish_reason: 'length', message: { content: '{"recipes":[{"title":"Cut' } }]
			}
		},
		{
			provider: 'openai',
			payload: {
				choices: [
					{ finish_reason: 'max_tokens', message: { content: '{"recipes":[{"title":"Cut' } }
				]
			}
		},
		{
			provider: 'anthropic',
			payload: {
				stop_reason: 'max_tokens',
				content: [{ type: 'text', text: '{"recipes":[{"title":"Cut' }]
			}
		},
		{
			provider: 'google',
			payload: {
				candidates: [
					{
						finishReason: 'MAX_TOKENS',
						content: { parts: [{ text: '{"recipes":[{"title":"Cut' }] }
					}
				]
			}
		}
	];

	for (const { provider, payload } of cutoffCases) {
		await assert.rejects(
			runAIRequest(
				{
					action: 'generate',
					provider,
					model: 'test-model',
					apiKey: 'secret-key',
					preferences
				},
				async () => jsonResponse(payload)
			),
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 422 &&
				error.code === 'output_truncated' &&
				/token limit|shorter|Reasoning/i.test(error.message)
		);
	}
});

test('client AI payloads carry full untruncated 2,000-char allergies across supported actions and reject over-limit inputs', async () => {
	const previousBrave = process.env.BRAVE_SEARCH_API_KEY;
	process.env.BRAVE_SEARCH_API_KEY = 'brave-test-key';
	try {
		const kitchen = createInitialState();
		const prefix = 'soy, sesame, ';
		const tail = 'severe peanut allergy';
		const storedAllergies =
			`${prefix.repeat(Math.floor((2_000 - tail.length) / prefix.length))}`.padEnd(
				2_000 - tail.length,
				' '
			) + tail;
		assert.equal(storedAllergies.length, 2_000);
		kitchen.preferences.diet = 'Low-Carb';
		kitchen.preferences.allergies = storedAllergies;
		kitchen.preferences.complexity = 'Moderate'.padEnd(95, ' ');
		kitchen.preferences.theme = 'nosh';
		kitchen.preferences.provider = 'openai';
		kitchen.preferences.model = 'gpt-4o-mini';
		kitchen.recipes[0].rating = 5;

		let activeAction: 'generate' | 'vision' | 'nutrition' | 'search' | 'capture' | 'chat' =
			'generate';
		const capturedProviderBodies: string[] = [];
		const providerFetcher: typeof fetch = async (input, init) => {
			if (new URL(String(input)).origin === 'https://api.search.brave.com') {
				return jsonResponse({
					web: {
						results: [
							{
								title: 'Tofu Bowl',
								url: 'https://recipes.example/tofu',
								description: 'Quick bowl.'
							}
						]
					}
				});
			}
			if (typeof init?.body === 'string') {
				capturedProviderBodies.push(init.body);
			}
			const mockContent =
				activeAction === 'vision'
					? { ingredients: [{ name: 'broccoli', quantity: 1, unit: 'head', category: 'Produce' }] }
					: activeAction === 'nutrition'
						? nutrition
						: activeAction === 'capture'
							? { ...generatedRecipe, assumptions: [] }
							: activeAction === 'chat'
								? { reply: 'Noted.', commands: [] }
								: { recipes: [generatedRecipe] };
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify(mockContent)
						}
					}
				]
			});
		};

		const chatContext = JSON.stringify({
			preferences: {
				diet: normalizeDiet(kitchen.preferences.diet),
				allergies: kitchen.preferences.allergies
			}
		});

		for (const [action, extra] of [
			['generate', {}],
			['vision', { image: 'data:image/png;base64,aGVsbG8=' }],
			['nutrition', { recipe: kitchen.recipes[0] }],
			['search', { prompt: 'weeknight bowls' }],
			['capture', { prompt: 'Chickpea Tomato Skillet: 1 can chickpeas, 2 cups tomatoes.' }],
			[
				'chat',
				{
					messages: [{ role: 'user', content: 'What can I cook?' }],
					context: chatContext
				}
			]
		] as const) {
			activeAction = action;
			const payload = buildAIPayload(action, {
				preferences: {
					...kitchen.preferences,
					diet: normalizeDiet(kitchen.preferences.diet)
				},
				apiKey: 'temporary-test-key',
				pantry: kitchen.pantry,
				recipes: kitchen.recipes,
				prompt: 'quick dinner',
				extra
			});
			assert.equal(kitchen.preferences.allergies, storedAllergies);
			if (action === 'generate') {
				const aiPreferences = payload.preferences as { diet: string; allergies: string };
				assert.equal(aiPreferences.diet, 'low-carb');
				assert.equal(aiPreferences.allergies, storedAllergies);
				assert.equal(aiPreferences.allergies.length, 2_000);
			}
			await assert.doesNotReject(() => runAIRequest(payload, providerFetcher));
		}

		assert.equal(
			capturedProviderBodies.filter((body) => body.includes(storedAllergies)).length,
			2,
			'expected generate and chat outbound AI provider prompts to carry full untruncated 2,000-character allergies text'
		);

		await assert.rejects(
			runAIRequest(
				{
					action: 'generate',
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'temporary-test-key',
					preferences: { ...preferences, allergies: 'x'.repeat(2_001) }
				},
				providerFetcher
			),
			(error: unknown) => error instanceof AIRequestError && error.status === 400
		);
	} finally {
		if (previousBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
		else process.env.BRAVE_SEARCH_API_KEY = previousBrave;
	}
});

test('reasoning models under Model default receive token headroom without sending explicit reasoning overrides', async () => {
	let openAIBody: any;
	await runAIRequest(
		{
			action: 'generate',
			provider: 'openai',
			model: 'o3-mini',
			apiKey: 'secret-key',
			preferences
		},
		async (_input, init) => {
			openAIBody = JSON.parse(String(init?.body));
			return jsonResponse({
				choices: [
					{
						finish_reason: 'stop',
						message: { content: JSON.stringify({ recipes: [generatedRecipe] }) }
					}
				]
			});
		}
	);
	assert.equal(openAIBody.max_completion_tokens, 8_192);
	assert.equal('reasoning_effort' in openAIBody, false);

	let googleBody: any;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'google',
			model: 'gemini-2.5-pro',
			apiKey: 'secret-key',
			reasoning: {},
			recipe: generatedRecipe
		},
		async (_input, init) => {
			googleBody = JSON.parse(String(init?.body));
			return jsonResponse({
				candidates: [
					{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(nutrition) }] } }
				]
			});
		}
	);
	assert.equal(googleBody.generationConfig.maxOutputTokens, 8_192);
	assert.equal('thinkingConfig' in googleBody.generationConfig, false);

	transformModelCatalog({
		anthropic: {
			name: 'Anthropic',
			models: {
				'claude-custom-thinking': {
					name: 'Claude Custom Thinking',
					reasoning: true,
					reasoning_options: [{ type: 'toggle' }],
					modalities: { input: ['text'], output: ['text'] }
				}
			}
		}
	});
	let anthropicBody: any;
	await runAIRequest(
		{
			action: 'nutrition',
			provider: 'anthropic',
			model: 'claude-custom-thinking',
			apiKey: 'secret-key',
			recipe: generatedRecipe
		},
		async (_input, init) => {
			anthropicBody = JSON.parse(String(init?.body));
			return jsonResponse({
				stop_reason: 'end_turn',
				content: [{ type: 'text', text: JSON.stringify(nutrition) }]
			});
		}
	);
	assert.equal(anthropicBody.max_tokens, 5_296);
	assert.equal('thinking' in anthropicBody, false);
});

test('aborted AbortSignal requests return 499 instead of 504 across providers and recipe fetches', async () => {
	for (const provider of ['openai', 'anthropic', 'google'] as const) {
		const controller = new AbortController();
		let started!: () => void;
		const inFlight = new Promise<void>((resolve) => (started = resolve));
		const pending = runAIRequest(
			{
				action: 'nutrition',
				provider,
				model: 'test-model',
				apiKey: 'secret-key',
				recipe: generatedRecipe
			},
			async (_input, init) =>
				new Promise((_resolve, reject) => {
					started();
					init?.signal?.addEventListener(
						'abort',
						() => reject(new DOMException('Aborted', 'AbortError')),
						{ once: true }
					);
				}),
			undefined,
			undefined,
			controller.signal
		);
		await inFlight;
		controller.abort();
		await assert.rejects(
			pending,
			(error: unknown) =>
				error instanceof AIRequestError &&
				error.status === 499 &&
				error.code === 'request_cancelled'
		);
	}

	const pageAbort = new AbortController();
	pageAbort.abort();
	await assert.rejects(
		fetchCaptureRecipePage('https://recipes.example.test/recipe', {
			signal: pageAbort.signal,
			resolveAddresses: async () => ['93.184.216.34'],
			requestPinned: async () => new Response('<html></html>')
		}),
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
});

test('getPublicModelCatalog isolates custom fetchers while sharing cache across SvelteKit server_fetch wrappers', async (t) => {
	let firstCalls = 0;
	const firstFetcher: typeof fetch = async () => {
		firstCalls += 1;
		return jsonResponse({
			anthropic: {
				name: 'Anthropic',
				models: { 'claude-only': { name: 'Claude Only', modalities: { input: ['text'] } } }
			}
		});
	};
	let secondCalls = 0;
	const secondFetcher: typeof fetch = async () => {
		secondCalls += 1;
		return jsonResponse({
			openai: {
				name: 'OpenAI',
				models: { 'gpt-only': { name: 'GPT Only', modalities: { input: ['text'] } } }
			}
		});
	};

	const first = await getPublicModelCatalog(firstFetcher);
	const firstCached = await getPublicModelCatalog(firstFetcher);
	const second = await getPublicModelCatalog(secondFetcher);
	assert.equal(firstCalls, 1);
	assert.equal(secondCalls, 1);
	assert.equal(first.providers[0]?.id, 'anthropic');
	assert.equal(firstCached.providers[0]?.id, 'anthropic');
	assert.equal(second.providers[0]?.id, 'openai');

	let globalCalls = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		globalCalls += 1;
		return jsonResponse({
			google: {
				name: 'Google',
				models: { 'gemini-shared': { name: 'Gemini Shared', modalities: { input: ['text'] } } }
			}
		});
	});
	// SvelteKit server_fetch and unnamed create_fetch wrappers must normalize to globalThis.fetch
	// and execute globalThis.fetch directly rather than calling the per-request wrapper closure.
	const makeServerFetch = (): typeof fetch => {
		const server_fetch: typeof fetch = async () => {
			throw new Error('getPublicModelCatalog must call globalThis.fetch instead of server_fetch');
		};
		return server_fetch;
	};
	const makeAnonymousEventFetch = (): typeof fetch => {
		const noop = () => {};
		const server_fetch: typeof fetch = async () => {
			throw new Error('getPublicModelCatalog must call globalThis.fetch instead of event.fetch');
		};
		return ((input, init) => {
			const response = server_fetch(input, init);
			response.catch(noop);
			return response;
		}) as typeof fetch;
	};
	const requestOneCatalog = await getPublicModelCatalog(makeServerFetch());
	const requestTwoCatalog = await getPublicModelCatalog(makeAnonymousEventFetch());
	const directGlobalCatalog = await getPublicModelCatalog();
	assert.equal(globalCalls, 1);
	assert.equal(requestOneCatalog.providers[0]?.id, 'google');
	assert.equal(requestTwoCatalog.providers[0]?.id, 'google');
	assert.equal(directGlobalCatalog.providers[0]?.id, 'google');

	// Full and compact catalog variants on PublicCatalogCacheEntry share one in-flight request,
	// and cancelled callers detach with 499 without rejecting or poisoning either variant.
	resetPublicModelCatalogCache();
	let gatedCalls = 0;
	let observedCatalogSignal: AbortSignal | null | undefined;
	let releaseGatedCatalog!: (response: Response) => void;
	let gatedCatalogStarted!: () => void;
	let waitCatalogStarted = new Promise<void>((resolve) => {
		gatedCatalogStarted = resolve;
	});
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		assert.equal(String(input), 'https://models.dev/api.json');
		gatedCalls += 1;
		observedCatalogSignal = init?.signal;
		gatedCatalogStarted();
		return new Promise<Response>((resolve) => {
			releaseGatedCatalog = resolve;
		});
	});

	const preAborted = new AbortController();
	preAborted.abort();
	const preAbortedPromise = getPublicModelCatalog(makeAnonymousEventFetch(), preAborted.signal);
	await assert.rejects(
		preAbortedPromise,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	assert.equal(gatedCalls, 0);

	const readCompactVariant = (fetcher: typeof fetch, signal?: AbortSignal) =>
		readPublicModelCatalogVariant(
			fetcher,
			(entry) =>
				(entry.compactJson ??= entry.pending.then((catalog) =>
					JSON.stringify({
						providers: catalog.providers.map((provider) => ({
							id: provider.id,
							supported: provider.supported
						}))
					})
				)),
			signal
		);

	// 1. All callers (full + compact) cancel before an upstream 503: no unhandled rejection, cache entry evicted.
	const detachedCompactAbort = new AbortController();
	const detachedFullAbort = new AbortController();
	const detachedCompact = readCompactVariant(
		makeAnonymousEventFetch(),
		detachedCompactAbort.signal
	);
	const detachedFull = getPublicModelCatalog(makeServerFetch(), detachedFullAbort.signal);
	await waitCatalogStarted;
	assert.equal(gatedCalls, 1);
	detachedCompactAbort.abort();
	detachedFullAbort.abort();
	await assert.rejects(
		detachedCompact,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	await assert.rejects(
		detachedFull,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	assert.equal(observedCatalogSignal?.aborted, false);
	releaseGatedCatalog(new Response('upstream outage', { status: 503 }));
	await new Promise((resolve) => setTimeout(resolve, 0));

	// 2. Concurrent full and compact callers share one cold request; cancelling one compact and one full caller
	// cannot reject the shared request or poison entry.compactJson for surviving and warm callers.
	waitCatalogStarted = new Promise<void>((resolve) => {
		gatedCatalogStarted = resolve;
	});
	const cancelledCompact = new AbortController();
	const cancelledFull = new AbortController();
	const survivingCompact = new AbortController();
	const survivingFull = new AbortController();

	const compactAbortedPromise = readCompactVariant(
		makeAnonymousEventFetch(),
		cancelledCompact.signal
	);
	const fullAbortedPromise = getPublicModelCatalog(makeAnonymousEventFetch(), cancelledFull.signal);
	const compactSurvivingPromise = readCompactVariant(
		makeAnonymousEventFetch(),
		survivingCompact.signal
	);
	const fullSurvivingPromise = getPublicModelCatalog(makeServerFetch(), survivingFull.signal);

	await waitCatalogStarted;
	assert.equal(gatedCalls, 2);
	cancelledCompact.abort();
	cancelledFull.abort();
	await assert.rejects(
		compactAbortedPromise,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	await assert.rejects(
		fullAbortedPromise,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	assert.equal(observedCatalogSignal?.aborted, false);

	releaseGatedCatalog(
		jsonResponse({
			openai: {
				name: 'OpenAI',
				models: { 'gpt-shared': { name: 'GPT Shared', modalities: { input: ['text'] } } }
			}
		})
	);

	const [compactPayload, fullPayload] = await Promise.all([
		compactSurvivingPromise,
		fullSurvivingPromise
	]);
	assert.deepEqual(JSON.parse(compactPayload), {
		providers: [{ id: 'openai', supported: true }]
	});
	assert.equal(fullPayload.providers[0]?.id, 'openai');

	// Warm compact and full reads reuse the same PublicCatalogCacheEntry without refetching.
	assert.equal(await readCompactVariant(makeAnonymousEventFetch()), compactPayload);
	assert.equal((await getPublicModelCatalog(makeAnonymousEventFetch())).providers[0]?.id, 'openai');
	assert.equal(gatedCalls, 2);

	// Aborting one caller during a cold reasoning catalog fetch returns 499 for that caller without poisoning concurrent callers.
	let sharedCatalogCalls = 0;
	let resolveSharedCatalog!: (response: Response) => void;
	const sharedCatalogGate = new Promise<Response>((resolve) => {
		resolveSharedCatalog = resolve;
	});
	const sharedFetcher: typeof fetch = async (input) => {
		const url = String(input);
		if (url === 'https://models.dev/api.json') {
			sharedCatalogCalls += 1;
			return sharedCatalogGate;
		}
		return jsonResponse({
			choices: [{ message: { content: JSON.stringify(nutrition) } }]
		});
	};
	const abortFirst = new AbortController();
	const firstRun = runAIRequest(
		{
			action: 'nutrition',
			provider: 'openai',
			model: 'gpt-5',
			apiKey: 'openai-key',
			reasoning: { effort: 'high' },
			recipe: generatedRecipe
		},
		sharedFetcher,
		undefined,
		undefined,
		abortFirst.signal
	);
	const secondRun = runAIRequest(
		{
			action: 'nutrition',
			provider: 'openai',
			model: 'gpt-5',
			apiKey: 'openai-key',
			reasoning: { effort: 'high' },
			recipe: generatedRecipe
		},
		sharedFetcher
	);
	await new Promise((resolve) => setTimeout(resolve, 0));
	abortFirst.abort();
	await assert.rejects(
		firstRun,
		(error: unknown) =>
			error instanceof AIRequestError && error.status === 499 && error.code === 'request_cancelled'
	);
	resolveSharedCatalog(
		jsonResponse({
			openai: {
				name: 'OpenAI',
				models: {
					'gpt-5': {
						name: 'GPT-5',
						reasoning: true,
						reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
						modalities: { input: ['text', 'image'], output: ['text'] }
					}
				}
			}
		})
	);
	assert.deepEqual(await secondRun, nutrition);
	assert.equal(sharedCatalogCalls, 1);
});

test('Anthropic structured output schemas emit zero unsupported keywords across all AI actions and URL recipe import while enforcing strict post-response bounds', async () => {
	const { defaultPreferences, seedRecipes } = await import('../src/lib/data.ts');
	const { importRecipeFromUrl } = await import('../src/lib/server/ai.ts');
	const unsupportedKeywords = new Set([
		'$schema',
		'oneOf',
		'propertyNames',
		'minimum',
		'maximum',
		'exclusiveMinimum',
		'exclusiveMaximum',
		'multipleOf',
		'minLength',
		'maxLength',
		'maxItems',
		'uniqueItems',
		'minProperties',
		'maxProperties'
	]);

	function collectSchemaViolations(node: unknown, path = '$'): string[] {
		if (!node || typeof node !== 'object') return [];
		if (Array.isArray(node)) {
			return node.flatMap((entry, idx) => collectSchemaViolations(entry, `${path}[${idx}]`));
		}
		const record = node as Record<string, unknown>;
		const violations: string[] = [];
		for (const [key, value] of Object.entries(record)) {
			if (unsupportedKeywords.has(key)) {
				violations.push(`${path}.${key}`);
			}
			if (key === 'minItems' && typeof value === 'number' && value > 1) {
				violations.push(`${path}.minItems=${value}`);
			}
			if (key === 'additionalProperties' && value !== false) {
				violations.push(`${path}.additionalProperties=${JSON.stringify(value)}`);
			}
		}
		if (record.type === 'object' && record.additionalProperties !== false) {
			violations.push(`${path}.missingClosedAdditionalProperties`);
		}
		for (const [key, value] of Object.entries(record)) {
			if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
				for (const [propName, propVal] of Object.entries(value as Record<string, unknown>)) {
					violations.push(...collectSchemaViolations(propVal, `${path}.properties.${propName}`));
				}
			} else if (key !== 'const' && key !== 'enum' && key !== 'default' && key !== 'required') {
				violations.push(...collectSchemaViolations(value, `${path}.${key}`));
			}
		}
		return violations;
	}

	const preserved = normalizeAnthropicJsonSchema({
		type: 'array',
		description: 'Existing note.',
		minItems: 3,
		maxItems: 10,
		uniqueItems: true,
		items: { type: 'number', exclusiveMaximum: 100, multipleOf: 5 }
	});
	assert.deepEqual(collectSchemaViolations(preserved), []);
	assert.equal(
		preserved.description,
		'Existing note. (Constraints: maxItems: 10, minItems: 3, uniqueItems: true.)'
	);
	assert.equal(
		(preserved.items as Record<string, unknown>).description,
		'Constraints: exclusiveMaximum: 100, multipleOf: 5.'
	);

	const unstructuredRecipeHtml =
		'<!doctype html><html><body><article><h1>Chickpea Tomato Skillet</h1><p>Simmer 400 g chickpeas in 2 tbsp olive oil for 25 minutes.</p></article></body></html>';
	const mockPageFetcher = async () =>
		new Response(unstructuredRecipeHtml, {
			headers: { 'content-type': 'text/html; charset=utf-8' }
		});

	const actionRuns: Array<{
		action: 'chat' | 'generate' | 'capture' | 'vision' | 'nutrition';
		request: Record<string, unknown>;
		response: unknown;
	}> = [
		{
			action: 'chat',
			request: {
				action: 'chat',
				messages: [{ role: 'user', content: 'Hello Basil.' }],
				context: JSON.stringify({
					recipes: [],
					meals: [],
					pantry: [],
					shopping: [],
					today: '2026-10-23'
				})
			},
			response: { reply: 'Good evening.', commands: [] }
		},
		{
			action: 'generate',
			request: {
				action: 'generate',
				preferences: defaultPreferences,
				recipes: []
			},
			response: { recipes: [generatedRecipe] }
		},
		{
			action: 'capture',
			request: {
				action: 'capture',
				prompt: 'Chickpea tomato skillet for two'
			},
			response: { ...capturedRecipe, assumptions: [] }
		},
		{
			action: 'vision',
			request: {
				action: 'vision',
				image: 'data:image/png;base64,aGVsbG8='
			},
			response: {
				ingredients: [{ name: 'Chickpeas', quantity: 1, unit: 'can', category: 'Pantry' }]
			}
		},
		{
			action: 'nutrition',
			request: {
				action: 'nutrition',
				recipe: seedRecipes[0]
			},
			response: nutrition
		}
	];

	for (const entry of actionRuns) {
		let wireSchema: any;
		let systemPrompt = '';
		await runAIRequest(
			{
				...entry.request,
				provider: 'anthropic',
				model: 'claude-sonnet-4-6',
				apiKey: 'anthropic-key'
			},
			async (_input, init) => {
				const body = JSON.parse(String(init?.body));
				wireSchema = body.output_config.format.schema;
				systemPrompt = body.system;
				return jsonResponse({
					content: [{ type: 'text', text: JSON.stringify(entry.response) }]
				});
			},
			mockPageFetcher
		);
		assert.ok(wireSchema, `expected schema for ${entry.action}`);
		assert.deepEqual(
			collectSchemaViolations(wireSchema),
			[],
			`expected zero Anthropic schema violations for ${entry.action}`
		);
		assert.match(systemPrompt, /Required result schema:/);
	}

	let importFallbackSchema: any;
	await importRecipeFromUrl(
		{
			url: 'https://www.seriouseats.com/chickpea-skillet-recipe',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'anthropic',
				model: 'claude-sonnet-4-6',
				apiKey: 'anthropic-key',
				fetcher: async (_input, init) => {
					const body = JSON.parse(String(init?.body));
					importFallbackSchema = body.output_config.format.schema;
					return jsonResponse({
						content: [
							{ type: 'text', text: JSON.stringify({ ...capturedRecipe, assumptions: [] }) }
						]
					});
				}
			})
		},
		mockPageFetcher
	);
	assert.ok(importFallbackSchema, 'expected schema for importRecipeFromUrl Anthropic fallback');
	assert.deepEqual(collectSchemaViolations(importFallbackSchema), []);

	// Post-response validation still rejects out-of-bounds values even though wire bounds were moved to descriptions.
	await assert.rejects(
		runAIRequest(
			{
				action: 'nutrition',
				provider: 'anthropic',
				model: 'claude-sonnet-4-6',
				apiKey: 'anthropic-key',
				recipe: seedRecipes[0]
			},
			async () =>
				jsonResponse({
					content: [{ type: 'text', text: JSON.stringify({ ...nutrition, calories: -5 }) }]
				})
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 502
	);
});

test('parseModelJson strips reasoning blocks, unwraps inner fences, extracts balanced JSON in linear time, and preserves literal <think> inside JSON strings', async () => {
	assert.deepEqual(
		parseModelJson('<think>\nDrafting {"calories": 999999}\n</think>\n{"calories": 420}'),
		{ calories: 420 }
	);
	assert.deepEqual(
		parseModelJson(
			'<THINKING>Step 1: check macros</THINKING>\nHere is the nutrition estimate:\n```json\n{"calories": 310, "protein": 18}\n```\nHope this helps!'
		),
		{ calories: 310, protein: 18 }
	);
	// Template-prefilled `<think>` where completion begins mid-thought and closes with orphan `</think>`.
	assert.deepEqual(
		parseModelJson('Let me count the eggs in the photo: {"wrong": true}\n</think>\n{"eggs": 6}'),
		{ eggs: 6 }
	);
	// Literal `<think>` inside valid JSON strings is never stripped or corrupted.
	assert.deepEqual(
		parseModelJson(
			JSON.stringify({ reply: 'Never emit <think>secret</think> tags.', commands: [] })
		),
		{ reply: 'Never emit <think>secret</think> tags.', commands: [] }
	);
	// Stray double quote in prose before JSON object does not break balanced brace extraction.
	assert.deepEqual(
		parseModelJson(
			'Estimated for a 9" skillet (note {approx}): {"calories": 510, "note": "a } b"}'
		),
		{ calories: 510, note: 'a } b' }
	);
	// Unclosed `<think>` from truncated output rejects cleanly with 502 instead of accepting partial reasoning JSON.
	assert.throws(
		() => parseModelJson('<think>Maybe {"calories": 100}'),
		(error: unknown) => error instanceof AIRequestError && error.status === 502
	);

	// Linear-time bound on large adversarial inputs (no polynomial regex backtracking).
	const adversarialFence = '```json\n' + ' '.repeat(100_000) + '!';
	const adversarialBraces = '{'.repeat(100_000);
	const adversarialThink = '<think>' + 'reasoning '.repeat(10_000) + '</think>\n{"calories": 250}';
	const runAdversarialBatch = () => {
		assert.throws(() => parseModelJson(adversarialFence), AIRequestError);
		assert.throws(() => parseModelJson(adversarialBraces), AIRequestError);
		assert.deepEqual(parseModelJson(adversarialThink), { calories: 250 });
	};
	for (let warmup = 0; warmup < 3; warmup++) {
		runAdversarialBatch();
	}
	const adversarialSamplesMs: number[] = [];
	for (let sample = 0; sample < 7; sample++) {
		const adversarialStart = performance.now();
		runAdversarialBatch();
		adversarialSamplesMs.push(performance.now() - adversarialStart);
	}
	adversarialSamplesMs.sort((a, b) => a - b);
	const adversarialP50Ms = adversarialSamplesMs[Math.floor(adversarialSamplesMs.length / 2)];
	assert.ok(
		adversarialP50Ms < 250,
		`expected linear-time parseModelJson p50 under 250ms, got ${adversarialP50Ms.toFixed(2)}ms`
	);

	// End-to-end compatible-provider call with reasoning trace + prose + fenced JSON succeeds without 502.
	const { seedRecipes } = await import('../src/lib/data.ts');
	const groqResult = await runAIRequest(
		{
			action: 'nutrition',
			provider: 'groq',
			model: 'qwen-qwq-32b',
			apiKey: 'groq-key',
			recipe: seedRecipes[0]
		},
		async (input, init) => {
			assert.equal(String(input), 'https://api.groq.com/openai/v1/chat/completions');
			const body = JSON.parse(String(init?.body));
			assert.deepEqual(body.response_format, { type: 'json_object' });
			return jsonResponse({
				choices: [
					{
						message: {
							content:
								'<think>Calculating per-serving values...</think>\nResult:\n```json\n' +
								JSON.stringify(nutrition) +
								'\n```'
						}
					}
				]
			});
		}
	);
	assert.deepEqual(groqResult, nutrition);
});

test('AI schemas support nullable prepTime and cookTime in Anthropic json_schema mode and retain PT0M in JSON-LD prompts', async () => {
	// 1. Anthropic json_schema mode lists prepTime and cookTime as nullable integers in required.
	let anthropicSchema: any;
	const genResult = (await runAIRequest(
		{
			action: 'generate',
			provider: 'anthropic',
			model: 'claude-3-5-haiku-latest',
			apiKey: 'ant-key',
			pantry: [],
			preferences: {
				diet: 'None',
				allergies: '',
				maxTime: 30,
				complexity: 'Easy',
				cuisines: ['Mediterranean'],
				theme: 'sage',
				dark: false,
				provider: 'anthropic',
				model: 'claude-3-5-haiku-latest'
			},
			recipes: [{ id: 'r1', ...generatedRecipe, prepTime: 10, cookTime: 15, rating: 5 }]
		},
		async (url, init) => {
			if (String(url).includes('models.dev')) {
				return jsonResponse({
					anthropic: {
						name: 'Anthropic',
						models: {
							'claude-3-5-haiku-latest': {
								name: 'Claude 3.5 Haiku',
								modalities: { input: ['text'] }
							}
						}
					}
				});
			}
			const payload = JSON.parse(String(init?.body));
			anthropicSchema = payload.output_config.format.schema;
			assert.match(payload.messages[0].content, /"prepTime":10/);
			assert.match(payload.messages[0].content, /"cookTime":15/);
			return jsonResponse({
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							recipes: [
								{
									...generatedRecipe,
									prepTime: 15,
									cookTime: 10,
									time: 20 // clamped up to 25 (prep + cook)
								},
								{
									...generatedRecipe,
									title: 'Legacy Null Times',
									prepTime: null,
									cookTime: null,
									time: 30
								}
							]
						})
					}
				]
			});
		}
	)) as any;

	const itemSchema = anthropicSchema.properties.recipes.items;
	assert.deepEqual(itemSchema.properties.prepTime, {
		type: ['integer', 'null'],
		description: 'Constraints: minimum: 0, maximum: 100000.'
	});
	assert.deepEqual(itemSchema.properties.cookTime, {
		type: ['integer', 'null'],
		description: 'Constraints: minimum: 0, maximum: 100000.'
	});
	assert.ok(itemSchema.required.includes('prepTime'));
	assert.ok(itemSchema.required.includes('cookTime'));

	assert.equal(genResult.recipes[0].prepTime, 15);
	assert.equal(genResult.recipes[0].cookTime, 10);
	assert.equal(genResult.recipes[0].time, 25);
	assert.equal('prepTime' in genResult.recipes[1], false);
	assert.equal('cookTime' in genResult.recipes[1], false);
	assert.equal(genResult.recipes[1].time, 30);

	// 2. JSON-LD extraction retains PT0M on cookTime while keeping totalTime: P0DT0M fallback.
	let observedCapturePrompt = '';
	const overnightHtml = `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Overnight Oats',
		description: 'No-cook oats.',
		recipeYield: '2 servings',
		prepTime: 'PT10M',
		cookTime: 'PT0M',
		totalTime: 'PT8H10M',
		recipeIngredient: ['1 cup oats'],
		recipeInstructions: ['Mix and chill overnight.']
	})}</script>`;

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/overnight-oats'
		},
		async (_input, init) => {
			observedCapturePrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								prepTime: 10,
								cookTime: 0,
								time: 490
							})
						}
					}
				]
			});
		},
		async () => new Response(overnightHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.match(observedCapturePrompt, /"prepTime":10\b/);
	assert.match(observedCapturePrompt, /"cookTime":0\b/);
	assert.match(observedCapturePrompt, /"time":490\b/);
});

test('normalizeDraftDurations and AI draft/input/chat schemas reject prepTime + cookTime > 100,000 (e.g. 60,000 + 50,000) and clamp JSON-LD sub-times within 100,000', async () => {
	// Boundary sum 60,000 + 40,000 === 100,000 normalizes total time up to 100,000.
	const atBound = normalizeDraftDurations({
		time: 80_000,
		prepTime: 60_000,
		cookTime: 40_000
	});
	assert.deepEqual(atBound, { time: 100_000, prepTime: 60_000, cookTime: 40_000 });

	// Above-bound sum 60,000 + 50,000 = 110,000 > 100,000 is rejected instead of capping time at 100,000.
	assert.throws(
		() => normalizeDraftDurations({ time: 100_000, prepTime: 60_000, cookTime: 50_000 }),
		(err: unknown) => err instanceof AIRequestError && err.status === 502
	);
	assert.throws(
		() => normalizeDraftDurations({ time: 90_000, prepTime: 60_000, cookTime: 50_000 }),
		(err: unknown) => err instanceof AIRequestError && err.status === 502
	);

	// Generate rejects provider drafts where prepTime + cookTime > 100,000.
	await assert.rejects(
		runAIRequest(
			{
				action: 'generate',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'gen-key',
				pantry: [],
				preferences: {
					diet: 'None',
					allergies: '',
					maxTime: 30,
					complexity: 'Easy',
					cuisines: [],
					theme: 'sage',
					dark: false,
					provider: 'openai',
					model: 'gpt-4.1-mini'
				}
			},
			async () =>
				jsonResponse({
					choices: [
						{
							message: {
								content: JSON.stringify({
									recipes: [
										{
											...generatedRecipe,
											prepTime: 60_000,
											cookTime: 50_000,
											time: 100_000
										}
									]
								})
							}
						}
					]
				})
		),
		(err: unknown) => err instanceof AIRequestError && err.status === 502
	);

	// Capture rejects provider drafts where prepTime + cookTime > 100,000.
	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				prompt: 'Fermented broth'
			},
			async () =>
				jsonResponse({
					choices: [
						{
							message: {
								content: JSON.stringify({
									...capturedRecipe,
									prepTime: 60_000,
									cookTime: 50_000,
									time: 100_000
								})
							}
						}
					]
				})
		),
		(err: unknown) => err instanceof AIRequestError && err.status === 502
	);

	// RecipeInputSchema rejects request payloads where prepTime + cookTime > 100,000 or > time.
	await assert.rejects(
		runAIRequest({
			action: 'nutrition',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'nut-key',
			recipe: {
				...generatedRecipe,
				prepTime: 60_000,
				cookTime: 50_000,
				time: 100_000
			}
		}),
		(err: unknown) => err instanceof AIRequestError && err.status === 400
	);

	// Butler chat isolates and drops recipe.upsert commands with 60,000 + 50,000 > 100,000.
	const chatResult = (await runAIRequest(
		{
			action: 'chat',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'chat-key',
			context: '{}',
			messages: [{ role: 'user', content: 'Add an aged miso recipe.' }]
		},
		async () =>
			jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								reply: 'Prepared a draft.',
								commands: [
									{
										type: 'recipe.upsert',
										recipe: {
											id: 'bad-aged-miso',
											...generatedRecipe,
											image: '',
											prepTime: 60_000,
											cookTime: 50_000,
											time: 100_000
										}
									}
								]
							})
						}
					}
				]
			})
	)) as any;
	assert.equal(chatResult.commands.length, 0);
	assert.equal(chatResult.droppedCommands, 1);

	// JSON-LD extraction clamps prepTime + cookTime within 100,000 so structured prompt data stays valid.
	let observedJsonLdPrompt = '';
	const longJsonLdHtml = `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Aged Ferment',
		description: 'Long ferment.',
		recipeYield: '4 servings',
		prepTime: 'P42D',
		cookTime: 'P35D',
		totalTime: 'P77D',
		recipeIngredient: ['2 lb soybeans'],
		recipeInstructions: ['Ferment carefully.']
	})}</script>`;

	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/aged-ferment'
		},
		async (_input, init) => {
			observedJsonLdPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
			});
		},
		async () => new Response(longJsonLdHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.match(observedJsonLdPrompt, /"prepTime":60480\b/);
	assert.match(observedJsonLdPrompt, /"cookTime":39520\b/);
	assert.match(observedJsonLdPrompt, /"time":100000\b/);
});

test('generate, capture, and import preserve optional ingredient notes, ingredient sections, and HowToSection stepSections', async () => {
	// 1. generate preserves note, section, and stepSections while omitting blank optional fields
	let generateSystemPrompt = '';
	const generateResult = (await runAIRequest(
		{
			action: 'generate',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'gen-key',
			pantry: [{ name: 'black beans', quantity: 2, unit: 'can', category: 'Pantry' }],
			preferences
		},
		async (_input, init) => {
			const body = JSON.parse(String(init?.body));
			generateSystemPrompt = body.messages[0].content;
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								recipes: [
									{
										...generatedRecipe,
										ingredients: [
											{
												name: 'black beans',
												quantity: 1,
												unit: 'can',
												note: '15-ounce, drained and rinsed',
												section: 'For the filling'
											},
											{
												name: 'lime juice',
												quantity: 2,
												unit: 'tbsp',
												note: '   ',
												section: ''
											}
										],
										steps: ['Warm the filling.', 'Spoon into warm tortillas.'],
										stepSections: ['Make the filling', '   ']
									}
								]
							})
						}
					}
				]
			});
		}
	)) as any;

	assert.match(generateSystemPrompt, /note/);
	assert.match(generateSystemPrompt, /stepSections/);
	assert.deepEqual(generateResult.recipes[0].ingredients, [
		{
			name: 'black beans',
			quantity: 1,
			unit: 'can',
			note: '15-ounce, drained and rinsed',
			section: 'For the filling'
		},
		{ name: 'lime juice', quantity: 2, unit: 'tbsp' }
	]);
	assert.deepEqual(generateResult.recipes[0].stepSections, ['Make the filling', '']);

	// 2. capture exposes note/section/stepSections in JSON schema and retains note/section when coercing zero-quantity items
	let captureSchema: any;
	const captureResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'anthropic',
			model: 'claude-sonnet-4-5',
			apiKey: 'cap-key',
			prompt: 'For the dough: 2 cups flour, sifted. Pinch of salt, flaky. Mix and bake.'
		},
		async (_input, init) => {
			const body = JSON.parse(String(init?.body));
			captureSchema = body.output_config?.format?.schema;
			return jsonResponse({
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							...capturedRecipe,
							ingredients: [
								{
									name: 'all-purpose flour',
									quantity: 2,
									unit: 'cups',
									note: 'sifted',
									section: 'For the dough'
								},
								{
									name: 'sea salt',
									quantity: 0,
									unit: 'pinch',
									note: 'flaky, to taste',
									section: 'For the topping'
								}
							],
							steps: ['Mix the dough.', 'Sprinkle flaky salt and bake.'],
							stepSections: ['Make the dough', 'Bake']
						})
					}
				]
			});
		}
	)) as any;

	assert.ok(captureSchema?.properties?.stepSections);
	assert.ok(captureSchema?.properties?.ingredients?.items?.properties?.note);
	assert.ok(captureSchema?.properties?.ingredients?.items?.properties?.section);
	assert.deepEqual(captureResult.recipe.ingredients, [
		{
			name: 'all-purpose flour',
			quantity: 2,
			unit: 'cups',
			note: 'sifted',
			section: 'For the dough'
		},
		{
			name: 'sea salt',
			quantity: 1,
			unit: 'pinch',
			note: 'flaky, to taste',
			section: 'For the topping'
		}
	]);
	assert.deepEqual(captureResult.recipe.stepSections, ['Make the dough', 'Bake']);

	// 3. structured URL import preserves HowToSection titles and ingredient notes/sections without hitting an LLM
	const structuredHtml = `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Layered Cinnamon Rolls',
		description: 'Warm bakery-style rolls.',
		image: 'https://images.example/rolls.jpg',
		recipeYield: '8 rolls',
		totalTime: 'PT90M',
		recipeCuisine: 'Nordic',
		recipeIngredient: [
			'For the dough:',
			'2 cups all-purpose flour, sifted',
			'Frosting:',
			'4 oz cream cheese (softened)'
		],
		recipeInstructions: [
			{
				'@type': 'HowToSection',
				name: 'Make the dough',
				itemListElement: [
					{ '@type': 'HowToStep', text: 'Combine the flour and yeast.' },
					{ '@type': 'HowToStep', text: 'Knead until smooth.' }
				]
			},
			{
				'@type': 'HowToSection',
				name: 'Frost the rolls',
				itemListElement: [
					{ '@type': 'HowToStep', text: 'Beat cream cheese and spread over rolls.' }
				]
			}
		],
		nutrition: {
			calories: '410 kcal',
			fatContent: '14 g',
			saturatedFatContent: '8 g',
			sodiumContent: '290 mg',
			carbohydrateContent: '62 g',
			fiberContent: '2 g',
			sugarContent: '24 g',
			proteinContent: '7 g'
		}
	})}</script>`;

	const structuredImport = await importRecipeFromUrl(
		{ url: 'https://www.seriouseats.com/cinnamon-rolls' },
		async () => new Response(structuredHtml, { headers: { 'content-type': 'text/html' } })
	);

	assert.deepEqual(structuredImport.recipe.ingredients, [
		{
			name: 'all-purpose flour',
			quantity: 2,
			unit: 'cup',
			note: 'sifted',
			section: 'For the dough'
		},
		{
			name: 'cream cheese',
			quantity: 4,
			unit: 'oz',
			note: 'softened',
			section: 'Frosting'
		}
	]);
	assert.deepEqual(structuredImport.recipe.steps, [
		'Combine the flour and yeast.',
		'Knead until smooth.',
		'Beat cream cheese and spread over rolls.'
	]);
	assert.deepEqual(structuredImport.recipe.stepSections, [
		'Make the dough',
		'Make the dough',
		'Frost the rolls'
	]);

	// 4. AI URL capture forwards HowToSection stepSections in prompt and normalizes returned notes/sections
	let captureUrlPrompt = '';
	const urlCaptureResult = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'cap-url-key',
			url: 'https://www.seriouseats.com/cinnamon-rolls'
		},
		async (_input, init) => {
			const body = JSON.parse(String(init?.body));
			captureUrlPrompt = body.messages[1].content;
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								title: 'Layered Cinnamon Rolls',
								servings: 8,
								ingredients: structuredImport.recipe.ingredients,
								steps: structuredImport.recipe.steps,
								stepSections: structuredImport.recipe.stepSections
							})
						}
					}
				]
			});
		},
		async () => new Response(structuredHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.match(captureUrlPrompt, /Make the dough/);
	assert.deepEqual(urlCaptureResult.recipe.ingredients, structuredImport.recipe.ingredients);
	assert.deepEqual(urlCaptureResult.recipe.stepSections, structuredImport.recipe.stepSections);
});

test('capture fetches mobile share strings once, strips duplicate page titles, and extracts HTML5 microdata recipes when JSON-LD is absent', async () => {
	let shareFetches = 0;
	let sharePrompt = '';
	const microdataHtml = `<!doctype html>
<html>
  <head>
    <title>Crispy Smashed Potatoes | Example Kitchen</title>
  </head>
  <body>
    <article itemscope itemtype="https://schema.org/Recipe">
      <header>
        <h1 itemprop="name">Crispy Smashed Potatoes</h1>
        <span itemprop="author" itemscope itemtype="https://schema.org/Person">
          <span itemprop="name">Chef Alex</span>
        </span>
      </header>
      <meta itemprop="description" content="Golden crisp edges and fluffy centers.">
      <img itemprop="image" src="https://cdn.example.test/smashed-potatoes.jpg" alt="Potatoes">
      <meta itemprop="recipeYield" content="4 servings">
      <time itemprop="prepTime" datetime="PT15M">15 mins</time>
      <time itemprop="cookTime" datetime="PT30M">30 mins</time>
      <ul>
        <li itemprop="recipeIngredient">1.5 lbs baby potatoes</li>
        <li itemprop="recipeIngredient">2 tbsp olive oil</li>
        <li itemprop="recipeIngredient">1 tsp flaky salt</li>
      </ul>
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToSection">
        <meta itemprop="name" content="Roast">
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <p itemprop="text">Boil potatoes until tender.<br>Drain thoroughly.</p>
        </div>
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <p itemprop="text">Smash on sheet pan and roast at 425°F.</p>
        </div>
      </div>
      <div itemprop="nutrition" itemscope itemtype="https://schema.org/NutritionInformation">
        <meta itemprop="servingSize" content="1 serving">
        <span itemprop="calories">290 calories</span>
        <span itemprop="fatContent">11 g</span>
        <span itemprop="saturatedFatContent">1.5 g</span>
        <span itemprop="sodiumContent">490 mg</span>
        <span itemprop="carbohydrateContent">42 g</span>
        <span itemprop="fiberContent">5 g</span>
        <span itemprop="sugarContent">2 g</span>
        <span itemprop="proteinContent">5 g</span>
      </div>
    </article>
  </body>
</html>`;

	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			prompt: 'Crispy Smashed Potatoes https://recipes.example.test/smashed-potatoes'
		},
		async (_input, init) => {
			sharePrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								title: 'Crispy Smashed Potatoes',
								image: 'https://hallucinated.example.test/fake.jpg',
								nutrition: {
									calories: 999,
									fat: 99,
									saturatedFat: 99,
									sodium: 999,
									carbs: 99,
									fiber: 99,
									sugar: 99,
									protein: 99
								}
							})
						}
					}
				]
			});
		},
		async (url) => {
			shareFetches += 1;
			assert.equal(url, 'https://recipes.example.test/smashed-potatoes');
			return new Response(microdataHtml, { headers: { 'content-type': 'text/html' } });
		}
	)) as any;

	assert.equal(shareFetches, 1);
	assert.match(sharePrompt, /Structured recipe data from the fetched page:/);
	assert.match(sharePrompt, /"prepTime":\s*15/);
	assert.match(sharePrompt, /"cookTime":\s*30/);
	assert.match(sharePrompt, /"time":\s*45/);
	assert.doesNotMatch(sharePrompt, /User notes for the fetched recipe:/);
	assert.doesNotMatch(sharePrompt, /Chef Alex/);
	assert.equal(result.recipe.provenance, 'web-import');
	assert.equal(result.recipe.source, 'https://recipes.example.test/smashed-potatoes');
	assert.equal(result.recipe.image, 'https://cdn.example.test/smashed-potatoes.jpg');
	assert.equal(result.recipe.nutrition.calories, 290);
	assert.equal(result.recipe.nutrition.protein, 5);
	assert.equal(
		result.assumptions.some((note: string) => /not fetched/i.test(note)),
		false
	);

	assert.ok(
		validateAIRequest({
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'Crispy Smashed Potatoes https://recipes.example.test/smashed-potatoes'
		})
	);
	assert.throws(
		() =>
			validateAIRequest({
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				prompt: 'Try this tonight: https://127.0.0.1/private-recipe'
			}),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
});

test('captureRecipe falls back to supplied text or photo across fetch errors, preserves 400/499 rejections, skips repeat fetches with sourceUrl, and retains og:image covers', async () => {
	const { fetchCaptureRecipePage } = await import('../src/lib/server/ai.ts');
	const tinyPngDataUrl =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
	const modelDraftResponse = (assumptions: string[] = ['Estimated 15 minutes prep.']) =>
		jsonResponse({
			choices: [
				{
					message: {
						content: JSON.stringify({
							title: 'Crispy Garlic Chickpeas',
							description: 'Oven-roasted spiced chickpeas.',
							image: 'https://hallucinated.example.com/ignore.jpg',
							time: 25,
							servings: 2,
							difficulty: 'Easy',
							cuisine: 'Mediterranean',
							tags: ['Snack'],
							ingredients: [
								{ name: 'chickpeas', quantity: 1, unit: 'can' },
								{ name: 'olive oil', quantity: 1, unit: 'tbsp' }
							],
							steps: ['Dry chickpeas, toss with oil, and roast until crisp.'],
							nutrition: {
								calories: 260,
								fat: 9,
								saturatedFat: 1,
								sodium: 310,
								carbs: 34,
								fiber: 9,
								sugar: 5,
								protein: 11
							},
							assumptions
						})
					}
				}
			]
		});

	const failureCases: Array<{
		label: string;
		usePhoto?: boolean;
		pageFetcher: () => Promise<Response>;
	}> = [
		{
			label: 'HTTP 403 -> 502',
			pageFetcher: async () => new Response('Blocked by WAF', { status: 403 })
		},
		{
			label: 'non-HTML content-type 415',
			pageFetcher: async () =>
				new Response('{"blocked":true}', {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
		},
		{
			label: 'oversized HTML 413',
			pageFetcher: async () =>
				new Response('x'.repeat(1_050_000), {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		},
		{
			label: 'empty/unreadable HTML 422',
			pageFetcher: async () =>
				new Response('<!doctype html><html><body><script>app()</script></body></html>', {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		},
		{
			label: 'timeout 504 with photo fallback',
			usePhoto: true,
			pageFetcher: async () => {
				throw new AIRequestError('Recipe page request timed out.', 504);
			}
		}
	];

	for (const failure of failureCases) {
		let validatedCount = 0;
		const result = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'openai-key',
				url: 'https://blocked.example.com/crispy-chickpeas',
				prompt: failure.usePhoto
					? ''
					: '1 can chickpeas, 1 tbsp olive oil. Inspired by https://other.example.com/notes',
				...(failure.usePhoto ? { image: tinyPngDataUrl } : {})
			},
			async () => modelDraftResponse(),
			failure.pageFetcher,
			undefined,
			undefined,
			() => {
				validatedCount += 1;
			}
		)) as { recipe: Record<string, unknown>; assumptions: string[] };

		assert.equal(validatedCount, 1, `expected quota validation for fallback (${failure.label})`);
		assert.equal(result.recipe.source, 'https://blocked.example.com/crispy-chickpeas');
		assert.equal(result.recipe.provenance, 'ai-generated');
		assert.equal(result.recipe.image, '');
		assert.ok(
			result.assumptions.some((note) => /Could not read the linked webpage/i.test(note)),
			`expected dismissible fallback note (${failure.label})`
		);
		assert.ok(
			result.assumptions.every((note) => !/Links in recipe text were not fetched/i.test(note)),
			`expected UNFETCHED_LINK_WARNING to be omitted (${failure.label})`
		);
	}

	// Request cancellation (499) and invalid/private URL or private DNS answer (400) still throw even when text is supplied.
	const cancelController = new AbortController();
	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'openai-key',
				url: 'https://blocked.example.com/cancel-me',
				prompt: '1 can chickpeas'
			},
			async () => {
				throw new Error('provider must not run after cancellation');
			},
			async () => {
				cancelController.abort();
				return new Response('late', { status: 503 });
			},
			undefined,
			cancelController.signal
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 499
	);

	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'openai-key',
				url: 'http://insecure.example.com/recipe',
				prompt: '1 can chickpeas'
			},
			async () => modelDraftResponse()
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);

	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'openai-key',
				url: 'https://rebind.example.com/recipe',
				prompt: '1 can chickpeas'
			},
			async () => {
				throw new Error('provider must not run on private DNS answer');
			},
			(url, signal) =>
				fetchCaptureRecipePage(url, {
					signal,
					resolveAddresses: async () => ['10.0.0.15']
				})
		),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);

	// Retrying with sourceUrl attribution skips pageFetcher completely while preserving source and ai-generated provenance.
	let retryPageFetchCount = 0;
	const retried = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'openai-key',
			sourceUrl: 'https://blocked.example.com/crispy-chickpeas',
			prompt: '1 can chickpeas, 1 tbsp olive oil, roast at 425F.'
		},
		async () => modelDraftResponse(),
		async () => {
			retryPageFetchCount += 1;
			throw new Error('pageFetcher should not be called when sourceUrl is supplied without url');
		}
	)) as { recipe: Record<string, unknown>; assumptions: string[] };
	assert.equal(retryPageFetchCount, 0);
	assert.equal(retried.recipe.source, 'https://blocked.example.com/crispy-chickpeas');
	assert.equal(retried.recipe.provenance, 'ai-generated');
	assert.ok(retried.assumptions.some((note) => /Could not read the linked webpage/i.test(note)));
	assert.ok(
		retried.assumptions.every((note) => !/Links in recipe text were not fetched/i.test(note))
	);

	// sourceUrl without text/photo or with non-public host is rejected with 400.
	await assert.rejects(
		runAIRequest({
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'openai-key',
			sourceUrl: 'https://blocked.example.com/crispy-chickpeas'
		}),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);
	await assert.rejects(
		runAIRequest({
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'openai-key',
			sourceUrl: 'https://localhost/crispy-chickpeas',
			prompt: '1 can chickpeas'
		}),
		(error: unknown) => error instanceof AIRequestError && error.status === 400
	);

	// captureRecipe retains credential-free HTTPS <meta property="og:image"> up to 4,000 chars when JSON-LD lacks an image.
	const ogPrefix = 'https://cdn.example.com/og/';
	const maxOgUrl = `${ogPrefix}${'z'.repeat(4_000 - ogPrefix.length)}`;
	const ogHtml = `<!doctype html><html><head>
		<meta property="og:image" content="http://cdn.example.com/insecure.jpg">
		<meta property="og:image" content="https://user:pass@cdn.example.com/auth.jpg">
		<meta content="${maxOgUrl}" property="OG:IMAGE">
	</head><body><main><h1>Crispy Chickpeas</h1><p>Roast chickpeas with olive oil.</p></main></body></html>`;
	const capturedWithOg = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'openai-key',
			url: 'https://recipes.example.com/crispy-chickpeas'
		},
		async () => modelDraftResponse([]),
		async () => new Response(ogHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	)) as { recipe: Record<string, unknown> };
	assert.equal(capturedWithOg.recipe.image, maxOgUrl);
	assert.equal(capturedWithOg.recipe.provenance, 'web-import');
});

test('capture extracts PropertyValue/ItemList ingredients and QuantitativeValue yields across JSON-LD and HTML5 microdata while keeping #177 unresolved serving-basis handling', async () => {
	const multiPartYieldHtml = `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Seeded Rye Loaf',
		recipeYield: ['1 loaf', '10 slices'],
		totalTime: 'PT60M',
		recipeIngredient: [
			{ '@type': 'PropertyValue', name: 'rye flour', value: 400, unitCode: 'GRM' },
			{ '@type': 'PropertyValue', name: 'warm water', value: 320, unitCode: 'MLT' }
		],
		recipeInstructions: ['Mix and ferment.', 'Bake at 220°C.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 slice',
			calories: '190 kcal',
			proteinContent: '6 g'
		}
	})}</script>`;

	let observedPrompt = '';
	const captureLoaf = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/rye-loaf'
		},
		async (_input, init) => {
			observedPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [{ message: { content: JSON.stringify({ ...capturedRecipe, servings: 10 }) } }]
			});
		},
		async () => new Response(multiPartYieldHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.match(observedPrompt, /400 g rye flour/);
	assert.match(observedPrompt, /320 ml warm water/);
	assert.equal(captureLoaf.recipe.nutrition.calories, 190);
	assert.equal(captureLoaf.recipe.nutrition.protein, 6);

	// HTML5 microdata with structured PropertyValue ingredients + QuantitativeValue whole-loaf yield (#177 unresolved serving basis)
	const structuredMicrodataLoafHtml = `<!doctype html>
<html><body>
  <article itemscope itemtype="https://schema.org/Recipe">
    <h1 itemprop="name">Microdata Brioche Loaf</h1>
    <div itemprop="recipeYield" itemscope itemtype="https://schema.org/QuantitativeValue">
      <meta itemprop="value" content="1">
      <meta itemprop="unitText" content="loaf">
    </div>
    <ul itemprop="recipeIngredient">
      <li itemprop="itemListElement" itemscope itemtype="https://schema.org/PropertyValue">
        <span itemprop="value">500</span>
        <meta itemprop="unitCode" content="GRM">
        <span itemprop="name">bread flour</span>
      </li>
      <li itemprop="itemListElement" itemscope itemtype="https://schema.org/PropertyValue">
        <span itemprop="value">250</span>
        <meta itemprop="unitCode" content="MLT">
        <span itemprop="name">whole milk</span>
      </li>
    </ul>
    <p itemprop="recipeInstructions">Knead, proof, and bake.</p>
    <div itemprop="nutrition" itemscope itemtype="https://schema.org/NutritionInformation">
      <meta itemprop="servingSize" content="1 loaf">
      <span itemprop="calories">1920 calories</span>
      <span itemprop="proteinContent">48 g</span>
    </div>
  </article>
</body></html>`;

	let microdataPrompt = '';
	const captureMicrodataLoaf = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/microdata-brioche'
		},
		async (_input, init) => {
			microdataPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [{ message: { content: JSON.stringify({ ...capturedRecipe, servings: 8 }) } }]
			});
		},
		async () =>
			new Response(structuredMicrodataLoafHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.match(microdataPrompt, /500 g bread flour/);
	assert.match(microdataPrompt, /250 ml whole milk/);
	assert.doesNotMatch(microdataPrompt, /1920/);
	assert.notEqual(captureMicrodataLoaf.recipe.nutrition.calories, 1920);
	assert.ok(
		captureMicrodataLoaf.assumptions.some((note: string) => /Skipped page nutrition/i.test(note))
	);

	const deeplyNestedIngredients = '['.repeat(500) + '"1 cup rice"' + ']'.repeat(500);
	const nestedIngredientsHtml = `<script type="application/ld+json">{"@type":"Recipe","name":"Nested","recipeYield":"2 servings","recipeIngredient":${deeplyNestedIngredients},"recipeInstructions":["Cook."]}</script><main><h1>Fallback Bowl</h1><p>Simmer 1 cup rice.</p></main>`;
	let fallbackPrompt = '';
	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.test/deep-ingredients'
		},
		async (_input, init) => {
			fallbackPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] });
		},
		async () => new Response(nestedIngredientsHtml, { headers: { 'content-type': 'text/html' } })
	);
	assert.match(fallbackPrompt, /Fallback Bowl/);
});

test('capture extracts social/video captions and JSON-LD fallbacks within 20,000 chars, passes metaTitle, deduplicates SSR captions, and retains empty-shell metaImage/sourceUrl on notes or photo fallback', async () => {
	const tinyPngDataUrl =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

	// 1. YouTube VideoObject client shell with empty <body> forwards metaTitle + description caption and retains validated thumbnailUrl & og:site_name.
	let youtubePrompt = '';
	const youtubeVideoShell = `<!doctype html><html><head>
		<link rel="canonical" href="https://www.youtube.com/watch?v=cap99">
		<meta property="og:site_name" content="YouTube">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': ['https://schema.org/VideoObject'],
			name: 'Brown Butter Sage Gnocchi',
			description:
				'Pan-sear shelf-stable gnocchi in olive oil, then baste with foaming brown butter, crispy sage leaves, and lemon juice.',
			thumbnailUrl: [
				'https://user:pass@i.ytimg.com/vi/cap99/bad.jpg',
				'https://i.ytimg.com/vi/cap99/hqdefault.jpg'
			]
		})}</script>
	</head><body><div id="app"></div></body></html>`;

	const ytCapture = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://www.youtube.com/watch?v=cap99&t=12s'
		},
		async (_input, init) => {
			youtubePrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								...capturedRecipe,
								title: 'Brown Butter Sage Gnocchi',
								image: 'https://hallucinated.example.com/fake.jpg'
							})
						}
					}
				]
			});
		},
		async () => new Response(youtubeVideoShell, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.match(
		youtubePrompt,
		/Page title metadata from the fetched page: "Brown Butter Sage Gnocchi"/
	);
	assert.match(youtubePrompt, /Pan-sear shelf-stable gnocchi/);
	assert.equal(ytCapture.recipe.source, 'https://www.youtube.com/watch?v=cap99');
	assert.equal(ytCapture.recipe.sourceName, 'YouTube');
	assert.equal(ytCapture.recipe.image, 'https://i.ytimg.com/vi/cap99/hqdefault.jpg');
	assert.equal(ytCapture.recipe.provenance, 'web-import');

	// 2. Instagram SocialMediaPosting / Article fallback places caption ahead of sparse body chrome, caps combined text at 20,000 chars, and deduplicates SSR-repeated captions.
	const longSocialCaption = `Whipped feta dip with hot honey and pistachios! ${'c'.repeat(19_960)}`;
	const socialSparseHtml = `<!doctype html><html><head>
		<meta property="og:title" content="Whipped Feta Dip">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'SocialMediaPosting',
			articleBody: longSocialCaption,
			image: { '@type': 'ImageObject', contentUrl: 'https://cdn.example.test/feta-dip.jpg' }
		})}</script>
	</head><body><div>Sign up to see photos and videos from friends • BODY_CHROME_TAIL</div></body></html>`;

	let socialPrompt = '';
	const socialCapture = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://social.example.test/p/feta-dip'
		},
		async (_input, init) => {
			socialPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
			});
		},
		async () => new Response(socialSparseHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.match(socialPrompt, /Page title metadata from the fetched page: "Whipped Feta Dip"/);
	const readableTextMatch =
		/Readable text from the fetched page: ("[\s\S]*")\nCanonical source URL/.exec(socialPrompt);
	assert.ok(readableTextMatch);
	const socialReadable = JSON.parse(readableTextMatch[1]) as string;
	assert.equal(socialReadable.length, 20_000);
	assert.match(socialReadable, /^Whipped Feta Dip\n\nWhipped feta dip with hot honey/);
	assert.equal(socialReadable.includes('BODY_CHROME_TAIL'), false);
	assert.equal(socialCapture.recipe.image, 'https://cdn.example.test/feta-dip.jpg');

	const repeatedBlogCaption =
		'Char sweet corn in a dry cast-iron skillet and toss with lime crema.';
	const ssrBlogHtml = `<!doctype html><html><head>
		<meta property="og:title" content="Skillet Street Corn">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'BlogPosting',
			headline: 'Skillet Street Corn',
			description: repeatedBlogCaption
		})}</script>
	</head><body><main><h1>Skillet Street Corn</h1><p>${repeatedBlogCaption}</p></main></body></html>`;
	let ssrBlogPrompt = '';
	await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://blog.example.test/street-corn'
		},
		async (_input, init) => {
			ssrBlogPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
			});
		},
		async () => new Response(ssrBlogHtml, { headers: { 'content-type': 'text/html' } })
	);
	assert.equal(ssrBlogPrompt.split(repeatedBlogCaption).length - 1, 1);

	// 3. Standalone empty shell (even with og:title and og:image) rejects with HTTP 422 and 0 model calls,
	//    while accompanying photo OR notes retains loadedPage.metaImage and canonical loadedPage.sourceUrl.
	const emptyReelShell = `<!doctype html><html><head>
		<link rel="canonical" href="https://social.example.test/reel/shell-42">
		<meta property="og:site_name" content="Instagram">
		<meta property="og:title" content="Instagram">
		<meta property="og:image" content="https://cdn.example.test/reel-shell-42.jpg">
	</head><body><div id="root"></div></body></html>`;

	let emptyShellModelCalls = 0;
	await assert.rejects(
		runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'capture-key',
				url: 'https://social.example.test/reel/shell-42?utm_source=ig'
			},
			async () => {
				emptyShellModelCalls += 1;
				return jsonResponse({
					choices: [{ message: { content: JSON.stringify(capturedRecipe) } }]
				});
			},
			async () => new Response(emptyReelShell, { headers: { 'content-type': 'text/html' } })
		),
		(err: unknown) =>
			err instanceof AIRequestError &&
			err.status === 422 &&
			/does not contain readable recipe content/i.test(err.message)
	);
	assert.equal(emptyShellModelCalls, 0);

	const photoWithEmptyShell = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'capture-key',
			url: 'https://social.example.test/reel/shell-42?utm_source=ig',
			image: tinyPngDataUrl
		},
		async () =>
			jsonResponse({ choices: [{ message: { content: JSON.stringify(capturedRecipe) } }] }),
		async () => new Response(emptyReelShell, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.equal(photoWithEmptyShell.recipe.source, 'https://social.example.test/reel/shell-42');
	assert.equal(photoWithEmptyShell.recipe.image, 'https://cdn.example.test/reel-shell-42.jpg');
	assert.equal(photoWithEmptyShell.recipe.sourceName, 'Instagram');
	assert.equal(photoWithEmptyShell.recipe.provenance, 'ai-generated');
	assert.ok(
		photoWithEmptyShell.assumptions.some((note: string) =>
			/Could not read the linked webpage/i.test(note)
		)
	);
});

test('resolveChatGPTModelCatalog caches raw account models by transport and hashed credential, clones lists, survives models.dev outage without poisoning cache, and rebinds Codex transport cleanly', async () => {
	let publicCatalogCalls = 0;
	let siwcModelsCalls = 0;
	let codexModelsCalls = 0;
	let failPublicCatalog = true;
	let modelVersion = 'v1';

	const baseFetch: typeof fetch = async (input, init) => {
		const url = String(input);
		if (url === 'https://models.dev/api.json') {
			publicCatalogCalls += 1;
			if (failPublicCatalog) {
				return new Response('models.dev outage', { status: 503 });
			}
			return jsonResponse({
				openai: {
					name: 'OpenAI',
					models: {
						'gpt-5-codex': {
							name: 'GPT-5 Codex',
							reasoning: true,
							reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
							modalities: { input: ['text', 'image'], output: ['text'] }
						}
					}
				}
			});
		}
		if (url === 'https://api.openai.com/v1/models') {
			siwcModelsCalls += 1;
			return jsonResponse({
				models: [
					{
						slug: 'gpt-5-codex',
						display_name: `SIWC ${modelVersion}`,
						visibility: 'list',
						input_modalities: ['text', 'image']
					}
				]
			});
		}
		if (url === 'https://chatgpt.com/backend-api/codex/models?client_version=0.164.0') {
			codexModelsCalls += 1;
			const headers = new Headers(init?.headers);
			assert.equal(headers.get('ChatGPT-Account-Id'), 'codex-org-1');
			assert.equal(headers.get('Authorization'), 'Bearer secret-token-1');
			return jsonResponse({
				models: [
					{
						slug: 'gpt-5-codex',
						display_name: `Codex ${modelVersion}`,
						visibility: 'list',
						input_modalities: ['text', 'image']
					}
				]
			});
		}
		throw new Error(`Unexpected fetch URL: ${url}`);
	};

	const loadPublic = () => getPublicModelCatalog(baseFetch);

	// 1. Cold call during models.dev outage returns unenriched raw models AND caches raw account models without caching the outage.
	const unenriched = await resolveChatGPTModelCatalog(
		'secret-token-1',
		baseFetch,
		loadPublic,
		undefined,
		undefined,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: false
		}
	);
	assert.equal(publicCatalogCalls, 1);
	assert.equal(siwcModelsCalls, 1);
	assert.equal(unenriched.providers[0]?.models[0]?.id, 'gpt-5-codex');
	assert.equal(unenriched.providers[0]?.models[0]?.name, 'SIWC v1');
	assert.equal(unenriched.providers[0]?.models[0]?.reasoning, undefined);

	// 2. When models.dev recovers, warm call enriches the cached raw models without re-querying /v1/models.
	failPublicCatalog = false;
	const enriched = await resolveChatGPTModelCatalog(
		'secret-token-1',
		baseFetch,
		loadPublic,
		undefined,
		undefined,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: false
		}
	);
	assert.equal(publicCatalogCalls, 2);
	assert.equal(siwcModelsCalls, 1, 'warm account catalog must not re-query /v1/models');
	assert.deepEqual(enriched.providers[0]?.models[0]?.reasoning?.efforts, ['low', 'medium', 'high']);

	// 3. Mutating returned model array or nested reasoning efforts never mutates the cached raw catalog.
	enriched.providers[0]!.models[0]!.name = 'MUTATED';
	enriched.providers[0]!.models[0]!.reasoning!.efforts.push('xhigh');
	enriched.providers[0]!.models.pop();

	const afterMutation = await resolveChatGPTModelCatalog(
		'secret-token-1',
		baseFetch,
		loadPublic,
		undefined,
		undefined,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: false
		}
	);
	assert.equal(siwcModelsCalls, 1);
	assert.equal(afterMutation.providers[0]?.models.length, 1);
	assert.equal(afterMutation.providers[0]?.models[0]?.name, 'SIWC v1');
	assert.deepEqual(afterMutation.providers[0]?.models[0]?.reasoning?.efforts, [
		'low',
		'medium',
		'high'
	]);

	// 4. Codex subscription transport with identical userId/accountId/token uses a distinct transport key and never hits SIWC /v1/models.
	const codexFetcher = codexSubscriptionFetch('secret-token-1', 'codex-org-1', baseFetch);
	const abortController = new AbortController();
	const codexModels = await resolveChatGPTModelCatalog(
		'secret-token-1',
		codexFetcher,
		loadPublic,
		undefined,
		abortController.signal,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: true
		}
	);
	assert.equal(codexModelsCalls, 1);
	assert.equal(siwcModelsCalls, 1, 'Codex catalog fetch must never hit api.openai.com/v1/models');
	assert.equal(codexModels.providers[0]?.models[0]?.name, 'Codex v1');
	assert.deepEqual(codexModels.providers[0]?.models[0]?.reasoning?.efforts, [
		'low',
		'medium',
		'high'
	]);

	// 5. refresh: true bypasses and replaces the cached raw account catalog.
	modelVersion = 'v2';
	const refreshed = await resolveChatGPTModelCatalog(
		'secret-token-1',
		baseFetch,
		loadPublic,
		undefined,
		undefined,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: false,
			refresh: true
		}
	);
	assert.equal(siwcModelsCalls, 2);
	assert.equal(refreshed.providers[0]?.models[0]?.name, 'SIWC v2');

	const warmAfterRefresh = await resolveChatGPTModelCatalog(
		'secret-token-1',
		baseFetch,
		loadPublic,
		undefined,
		undefined,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: false
		}
	);
	assert.equal(siwcModelsCalls, 2);
	assert.equal(warmAfterRefresh.providers[0]?.models[0]?.name, 'SIWC v2');

	// 6. evictChatGPTModelCatalog and resetPublicModelCatalogCache clear cached account entries immediately.
	evictChatGPTModelCatalog('user-1', 'acct-1');
	await resolveChatGPTModelCatalog(
		'secret-token-1',
		codexFetcher,
		loadPublic,
		undefined,
		undefined,
		{
			userId: 'user-1',
			accountId: 'acct-1',
			codex: true
		}
	);
	assert.equal(codexModelsCalls, 2);

	resetPublicModelCatalogCache();
	await resolveChatGPTModelCatalog('secret-token-1', baseFetch, loadPublic, undefined, undefined, {
		userId: 'user-1',
		accountId: 'acct-1',
		codex: false
	});
	assert.equal(siwcModelsCalls, 3);
});

test('runAIRequest with ChatGPT reasoning overrides validates basics before catalog calls, coalesces 5 concurrent cold lookups, and isolates caller aborts', async () => {
	let publicCatalogCalls = 0;
	let openAIModelsCalls = 0;
	let openAIModelsSignalAborted = false;
	let inferenceCalls = 0;

	let releaseModels!: (response: Response) => void;
	const modelsGate = new Promise<Response>((resolve) => {
		releaseModels = resolve;
	});
	let releaseCatalog!: (response: Response) => void;
	const catalogGate = new Promise<Response>((resolve) => {
		releaseCatalog = resolve;
	});

	const startedUrls: string[] = [];
	const baseFetch: typeof fetch = async (input, init) => {
		const url = String(input);
		startedUrls.push(url);
		if (url === 'https://models.dev/api.json') {
			publicCatalogCalls += 1;
			return catalogGate;
		}
		if (url === 'https://api.openai.com/v1/models') {
			openAIModelsCalls += 1;
			init?.signal?.addEventListener('abort', () => {
				openAIModelsSignalAborted = true;
			});
			return modelsGate;
		}
		if (url === 'https://api.openai.com/v1/responses') {
			inferenceCalls += 1;
			assert.deepEqual(JSON.parse(String(init?.body)).reasoning, { effort: 'high' });
			const ssePayload = { recipes: [generatedRecipe] };
			return new Response(
				`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(ssePayload) })}\n\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\n\n`,
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		}
		throw new Error(`Unexpected fetch URL: ${url}`);
	};

	const sharedConnection = {
		userId: 'user-coalesce',
		accountId: 'acct-coalesce',
		accessToken: 'chatgpt-token',
		catalogFetcher: baseFetch
	};

	// 1. Invalid basics fail before starting loadPublicCatalog or listChatGPTModels.
	await assert.rejects(
		() =>
			runAIRequest(
				{
					action: 'generate',
					provider: 'chatgpt',
					model: '   ',
					prompt: 'dinner',
					reasoning: { effort: 'high' }
				},
				baseFetch,
				undefined,
				sharedConnection
			),
		(err: unknown) => err instanceof AIRequestError && err.status === 400
	);
	assert.equal(publicCatalogCalls, 0);
	assert.equal(openAIModelsCalls, 0);

	// 2. Five concurrent cold reasoning-override calls coalesce onto 1 /v1/models request and overlap models.dev.
	const controllers = Array.from({ length: 5 }, () => new AbortController());
	const requests = controllers.map((controller, idx) =>
		runAIRequest(
			{
				action: 'generate',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				prompt: `weeknight dinner ${idx}`,
				pantry: [],
				preferences: createInitialState().preferences,
				reasoning: { effort: 'high' }
			},
			baseFetch,
			undefined,
			sharedConnection,
			controller.signal
		)
	);

	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(publicCatalogCalls, 1);
	assert.equal(openAIModelsCalls, 1);
	assert.deepEqual(startedUrls.slice(0, 2), [
		'https://models.dev/api.json',
		'https://api.openai.com/v1/models'
	]);

	// Aborting caller #0 rejects caller #0 with 499 while keeping the shared upstream fetch alive for callers #1..#4.
	controllers[0]!.abort();
	await assert.rejects(
		() => requests[0]!,
		(err: unknown) =>
			err instanceof AIRequestError && err.status === 499 && err.code === 'request_cancelled'
	);
	assert.equal(openAIModelsSignalAborted, false);

	releaseCatalog(
		jsonResponse({
			openai: {
				name: 'OpenAI',
				models: {
					'gpt-5-codex': {
						name: 'GPT-5 Codex',
						reasoning: true,
						reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
						modalities: { input: ['text', 'image'], output: ['text'] }
					}
				}
			}
		})
	);
	releaseModels(
		jsonResponse({
			models: [
				{
					slug: 'gpt-5-codex',
					display_name: 'GPT-5 Codex',
					visibility: 'list',
					input_modalities: ['text', 'image']
				}
			]
		})
	);

	const siblingResults = await Promise.all(requests.slice(1));
	assert.equal(siblingResults.length, 4);
	assert.equal(inferenceCalls, 4);
	assert.equal(openAIModelsCalls, 1);

	// Warm subsequent reasoning-override call performs 0 additional /v1/models calls.
	await runAIRequest(
		{
			action: 'generate',
			provider: 'chatgpt',
			model: 'gpt-5-codex',
			prompt: 'warm reasoning prompt',
			pantry: [],
			preferences: createInitialState().preferences,
			reasoning: { effort: 'high' }
		},
		baseFetch,
		undefined,
		sharedConnection
	);
	assert.equal(openAIModelsCalls, 1);
	assert.equal(inferenceCalls, 5);
});

test('captureRecipe preserves structured author, site, and publisher attribution without altering ImportedRecipeData prompt serialization', async () => {
	const structuredHtml = `<!doctype html><html><head>
		<meta property="og:site_name" content="Bon App&#233;tit">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@graph': [
				{
					'@type': 'Recipe',
					name: 'Miso Caramel Tart',
					author: { '@id': 'https://recipes.example.com/#chef' },
					publisher: { '@id': 'https://recipes.example.com/#pub' },
					recipeYield: '8 servings',
					totalTime: 'PT45M',
					recipeIngredient: ['1 cup sugar', '2 tbsp white miso'],
					recipeInstructions: ['Caramelize sugar.', 'Whisk in miso and chill.']
				},
				{
					'@type': 'Person',
					'@id': 'https://recipes.example.com/#chef',
					name: 'J. Kenji López-Alt'
				},
				{
					'@type': 'Organization',
					'@id': 'https://recipes.example.com/#pub',
					name: 'Condé Nast &amp; Friends'
				}
			]
		})}</script>
	</head><body></body></html>`;

	let capturedPrompt = '';
	const result = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'capture-key',
			url: 'https://recipes.example.com/miso-caramel-tart'
		},
		async (_input, init) => {
			capturedPrompt = JSON.parse(String(init?.body)).messages[1].content;
			return jsonResponse({
				choices: [
					{
						message: {
							content: JSON.stringify({
								title: 'Miso Caramel Tart',
								description: 'Rich miso caramel tart.',
								image: '',
								time: 45,
								servings: 8,
								difficulty: 'Medium',
								cuisine: 'Dessert',
								tags: ['tart'],
								ingredients: [
									{ name: 'sugar', quantity: 1, unit: 'cup' },
									{ name: 'white miso', quantity: 2, unit: 'tbsp' }
								],
								steps: ['Caramelize sugar.', 'Whisk in miso and chill.'],
								nutrition: {
									calories: 320,
									protein: 4,
									carbs: 44,
									fat: 14,
									fiber: 1,
									sugar: 30,
									sodium: 240,
									saturatedFat: 8
								},
								assumptions: []
							})
						}
					}
				]
			});
		},
		async () => new Response(structuredHtml, { headers: { 'content-type': 'text/html' } })
	)) as any;

	assert.equal(result.recipe.sourceName, 'J. Kenji López-Alt · Bon Appétit · Condé Nast & Friends');
	const promptMatch = capturedPrompt.match(
		/Structured recipe data from the fetched page: (\{.*\})/
	);
	assert.ok(promptMatch, 'expected serialized ImportedRecipeData in capture prompt');
	const serializedRecipe = JSON.parse(promptMatch[1]);
	assert.equal('sourceName' in serializedRecipe, false);
	assert.equal('author' in serializedRecipe, false);
	assert.equal('publisher' in serializedRecipe, false);
});

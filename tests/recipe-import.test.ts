import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import ts from 'typescript';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import { createNewUserState } from '../src/lib/data.ts';
import { buildShoppingList } from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import { completeMeal } from '../src/lib/kitchen-workflows.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import {
	buildStructuredRecipeDraft,
	isStandaloneRecipeUrl,
	parseRecipeIngredientLine,
	parseRecipeServings
} from '../src/lib/recipe-scraper.ts';
import {
	AIRequestError,
	fetchCaptureRecipePage,
	importRecipeFromUrl,
	runAIRequest,
	type SecureRecipePageFetcher
} from '../src/lib/server/ai.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
process.env.ORIGIN = 'https://kitchen.example.test';
process.env.FLAVORITHM_OAUTH_SECRET = 'recipe-import-test-secret-0123456789abcdef';

const backend = await import('../src/lib/server/db.ts');
const storage = await import('../src/lib/server/oauth-storage.ts');
const host = await import('../src/lib/server/host-ai.ts');
const hooks = await import('../src/hooks.server.ts');
const recipeImportRoute = await import('../src/routes/api/recipe-import/+server.ts');

function structuredPageHtml(recipeNode: Record<string, unknown>, headExtra = '') {
	return `<!doctype html>
<html>
  <head>
    ${headExtra}
    <script type="application/ld+json">${JSON.stringify(recipeNode)}</script>
  </head>
  <body>
    <article><h1>Structured Recipe Page</h1></article>
  </body>
</html>`;
}

function createRouteEvent(options: {
	url?: string;
	method?: string;
	body?: unknown;
	rawBody?: string;
	headers?: Record<string, string>;
	ip?: string | null;
	user?: Record<string, unknown> | null;
	authMode?: 'local' | 'oidc' | 'proxy' | 'invalid';
	fetcher?: typeof fetch;
	signal?: AbortSignal;
}) {
	const url = new URL(options.url ?? 'https://kitchen.example.test/api/recipe-import');
	const headers = new Headers({
		origin: 'https://kitchen.example.test',
		'content-type': 'application/json',
		...options.headers
	});
	const serialized =
		options.rawBody !== undefined
			? options.rawBody
			: options.body !== undefined
				? JSON.stringify(options.body)
				: JSON.stringify({ url: 'https://recipes.example.com/chickpea-stew' });
	const request = new Request(url, {
		method: options.method ?? 'POST',
		headers,
		body: (options.method ?? 'POST') === 'GET' ? undefined : serialized,
		...(options.signal ? { signal: options.signal } : {})
	});
	return {
		url,
		request,
		locals: {
			user: options.user ?? null,
			authMode: options.authMode ?? 'local'
		},
		getClientAddress: () => {
			if (options.ip === null) throw new Error('ClientAddress cannot be determined');
			return options.ip ?? '198.51.100.25';
		},
		fetch: options.fetcher ?? fetch,
		cookies: {
			get: () => undefined,
			set: () => undefined,
			delete: () => undefined
		}
	};
}

test('isStandaloneRecipeUrl recognizes standalone HTTP/HTTPS links and rejects freeform text', () => {
	assert.equal(isStandaloneRecipeUrl('https://www.seriouseats.com/lemon-pasta-recipe'), true);
	assert.equal(isStandaloneRecipeUrl('  https://example.com/recipes/soup?print=1  '), true);
	assert.equal(isStandaloneRecipeUrl('Make soup from https://example.com/recipes/soup'), false);
	assert.equal(isStandaloneRecipeUrl('https://example.com/one\nhttps://example.com/two'), false);
	assert.equal(isStandaloneRecipeUrl('2 cups flour\n1 tsp salt'), false);
});

test('parseRecipeIngredientLine produces positive quantities, canonical units, and shopping-compatible names', () => {
	const cases = [
		{
			line: '1½ cups all-purpose flour, sifted',
			expected: { quantity: 1.5, unit: 'cup', name: 'all-purpose flour' },
			inferred: false
		},
		{
			line: '2-1/2 tablespoons extra-virgin olive oil',
			expected: { quantity: 2.5, unit: 'tbsp', name: 'extra-virgin olive oil' },
			inferred: false
		},
		{
			line: '1 &frac12; tsp smoked paprika &amp; cumin',
			expected: { quantity: 1.5, unit: 'tsp', name: 'smoked paprika & cumin' },
			inferred: false
		},
		{
			line: '400g chopped tomatoes, drained',
			expected: { quantity: 400, unit: 'g', name: 'chopped tomatoes' },
			inferred: false
		},
		{
			line: '250ml whole milk',
			expected: { quantity: 250, unit: 'ml', name: 'whole milk' },
			inferred: false
		},
		{
			line: '2 fl. oz. fresh lime juice',
			expected: { quantity: 2, unit: 'fl oz', name: 'fresh lime juice' },
			inferred: false
		},
		{
			line: '1 (15-ounce) can chickpeas, drained and rinsed',
			expected: { quantity: 1, unit: 'can', name: 'chickpeas' },
			inferred: false
		},
		{
			line: '1 (14 oz) firm tofu, cubed',
			expected: { quantity: 14, unit: 'oz', name: 'firm tofu' },
			inferred: false
		},
		{
			line: '3 large cloves garlic, finely minced',
			expected: { quantity: 3, unit: 'clove', name: 'garlic' },
			inferred: false
		},
		{
			line: '1 medium head cauliflower',
			expected: { quantity: 1, unit: 'head', name: 'cauliflower' },
			inferred: false
		},
		{
			line: '2-3 carrots, peeled',
			expected: { quantity: 2, unit: 'each', name: 'carrots' },
			inferred: true
		},
		{
			line: 'Kosher salt, to taste',
			expected: { quantity: 1, unit: 'pinch', name: 'Kosher salt' },
			inferred: true
		},
		{
			line: 'Fresh basil leaves',
			expected: { quantity: 1, unit: 'each', name: 'Fresh basil leaves' },
			inferred: true
		}
	];

	for (const entry of cases) {
		const parsed = parseRecipeIngredientLine(entry.line);
		assert.ok(Number.isFinite(parsed.ingredient.quantity) && parsed.ingredient.quantity > 0);
		assert.ok(parsed.ingredient.unit.trim().length > 0);
		assert.equal(parsed.ingredient.name, parsed.ingredient.name.trim());
		assert.ok(parsed.ingredient.name.length > 0);
		assert.deepEqual(parsed.ingredient, entry.expected, `failed for line: ${entry.line}`);
		assert.equal(Boolean(parsed.inferredNote), entry.inferred, `note mismatch for: ${entry.line}`);
	}

	const { recipe } = buildStructuredRecipeDraft(
		{
			title: 'Pantry Chickpea Skillet',
			description: 'Quick pantry dinner.',
			image: 'https://cdn.example.com/skillet.jpg',
			yield: 'Serves 4',
			time: 25,
			ingredients: [
				'2 tablespoons olive oil',
				'400g canned tomatoes',
				'2 cans chickpeas, drained',
				'3 cloves garlic, minced'
			],
			steps: ['Warm olive oil and garlic.', 'Simmer tomatoes and chickpeas.']
		},
		'https://recipes.example.com/chickpea-skillet'
	);

	const pantry = [
		{ id: 'p1', name: 'olive oil', quantity: 3, unit: 'tsp', category: 'Pantry' },
		{ id: 'p2', name: 'canned tomatoes', quantity: 0.15, unit: 'kg', category: 'Pantry' },
		{ id: 'p3', name: 'chickpeas', quantity: 1, unit: 'can', category: 'Pantry' }
	];
	const meals = [
		{ id: 'm1', date: '2026-11-22', slot: 'dinner' as const, recipeId: recipe.id, servings: 4 }
	];
	const shopping = buildShoppingList([recipe], pantry, meals, new Date('2026-11-22T12:00:00Z'));
	assert.deepEqual(
		shopping.map((item) => ({ name: item.name, quantity: item.quantity, unit: item.unit })),
		[
			{ name: 'canned tomatoes', quantity: 250, unit: 'g' },
			{ name: 'chickpeas', quantity: 1, unit: 'can' },
			{ name: 'garlic', quantity: 3, unit: 'clove' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' }
		]
	);

	const kitchenState = createNewUserState();
	kitchenState.recipes = [{ ...recipe, saved: true }];
	kitchenState.pantry = pantry;
	kitchenState.meals = meals;
	const afterCooking = completeMeal(
		kitchenState,
		'm1',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-11-22T18:00:00Z')
	);
	assert.deepEqual(
		afterCooking.pantry.map((item) => item.quantity),
		[0, 0, 0]
	);
});

test('importRecipeFromUrl extracts schema.org/Recipe deterministically without calling external AI even when connected', async () => {
	const html = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': ['Article', 'Recipe'],
			name: 'Herbed Lemon &amp; Orzo Soup',
			description: 'Bright lemony soup with tender herbs.',
			image: ['https://images.example.com/orzo-soup.jpg'],
			recipeYield: '6 servings',
			prepTime: 'PT15M',
			cookTime: 'PT25M',
			recipeCuisine: 'Mediterranean',
			recipeCategory: 'Soup, Dinner',
			keywords: 'weeknight, vegetarian',
			recipeIngredient: [
				'For the soup:',
				'2 tbsp olive oil',
				'1 ½ cups dry orzo',
				'6 cups vegetable broth',
				'2 lemons',
				'Sea salt, to taste'
			],
			recipeInstructions: [
				{
					'@type': 'HowToSection',
					name: 'Simmer',
					itemListElement: [
						{ '@type': 'HowToStep', text: 'Step 1: Warm olive oil in a Dutch oven.' },
						{ '@type': 'HowToStep', text: '2. Simmer broth and orzo until tender.' }
					]
				}
			],
			nutrition: {
				'@type': 'NutritionInformation',
				calories: '310 calories',
				fatContent: '9 g',
				saturatedFatContent: '1.5 g',
				sodiumContent: '540 mg',
				carbohydrateContent: '46 g',
				fiberContent: '4 g',
				sugarContent: '3 g',
				proteinContent: '11 g'
			}
		},
		'<link rel="canonical" href="https://recipes.example.com/herbed-lemon-orzo-soup">'
	);

	let aiFallbackResolved = false;
	let externalAiCalls = 0;

	const result = await importRecipeFromUrl(
		{
			url: 'https://recipes.example.com/herbed-lemon-orzo-soup?utm_source=pinterest',
			authenticated: true,
			resolveFallback: async () => {
				aiFallbackResolved = true;
				return {
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-should-not-be-used',
					fetcher: async () => {
						externalAiCalls += 1;
						throw new Error('External AI provider must not be called for structured recipes');
					}
				};
			}
		},
		async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
	);

	assert.equal(aiFallbackResolved, false);
	assert.equal(externalAiCalls, 0);
	assert.equal(result.recipe.title, 'Herbed Lemon & Orzo Soup');
	assert.equal(result.recipe.description, 'Bright lemony soup with tender herbs.');
	assert.equal(result.recipe.image, 'https://images.example.com/orzo-soup.jpg');
	assert.equal(result.recipe.servings, 6);
	assert.equal(result.recipe.time, 40);
	assert.equal(result.recipe.cuisine, 'Mediterranean');
	assert.deepEqual(result.recipe.tags, ['Soup', 'Dinner', 'weeknight', 'vegetarian']);
	assert.equal(result.recipe.source, 'https://recipes.example.com/herbed-lemon-orzo-soup');
	assert.equal(result.recipe.saved, false);
	assert.equal(result.recipe.provenance, 'web-import');
	assert.equal(result.recipe.nutritionStale, undefined);
	assert.deepEqual(result.recipe.nutrition, {
		calories: 310,
		fat: 9,
		saturatedFat: 1.5,
		sodium: 540,
		carbs: 46,
		fiber: 4,
		sugar: 3,
		protein: 11
	});
	assert.deepEqual(result.recipe.steps, [
		'Warm olive oil in a Dutch oven.',
		'Simmer broth and orzo until tender.'
	]);
	assert.deepEqual(result.recipe.ingredients, [
		{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
		{ name: 'dry orzo', quantity: 1.5, unit: 'cup' },
		{ name: 'vegetable broth', quantity: 6, unit: 'cup' },
		{ name: 'lemons', quantity: 2, unit: 'each' },
		{ name: 'Sea salt', quantity: 1, unit: 'pinch' }
	]);
	assert.equal(result.assumptions.length, 2);
	assert.match(result.assumptions[0], /lemons/);
	assert.match(result.assumptions[1], /Sea salt/);
});

test('importRecipeFromUrl records dismissible assumptions for missing metadata, drops insecure images, and passes state validation', async () => {
	const manyUnitlessIngredients = Array.from({ length: 35 }, (_, idx) => `Herb garnish ${idx + 1}`);
	const html = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Minimalist Flatbread',
		image: 'http://insecure.example.com/flatbread.jpg',
		recipeIngredient: ['2 cups bread flour', ...manyUnitlessIngredients],
		recipeInstructions: 'Mix dough.\nBake on a hot stone.'
	});

	const result = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/flatbread' },
		async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
	);

	assert.equal(result.recipe.image, '');
	assert.equal(result.recipe.time, 30);
	assert.equal(result.recipe.servings, 4);
	assert.equal(result.recipe.nutritionStale, true);
	assert.deepEqual(result.recipe.steps, ['Mix dough.', 'Bake on a hot stone.']);
	assert.ok(result.assumptions.length <= 30);
	assert.ok(result.assumptions.some((note) => /Cooking time was not listed/i.test(note)));
	assert.ok(result.assumptions.some((note) => /Servings were not listed/i.test(note)));
	assert.ok(result.assumptions.some((note) => /Per-serving nutrition was not listed/i.test(note)));
	assert.ok(result.assumptions.some((note) => /additional ingredients/i.test(note)));
	assert.deepEqual(parseRecipeServings('Makes 12 cookies'), { servings: 12, inferred: false });

	const owner = await backend.registerUser(
		'Scraper State User',
		'scraper-state@example.test',
		'a strong scraper test password'
	);
	const state = backend.getState(owner.user)!;
	state.recipes.unshift({
		...result.recipe,
		importNotes: [...result.assumptions],
		saved: true
	});
	assert.ok(backend.validateAppState(state));
});

test('importRecipeFromUrl falls back to connected AI on unstructured pages with a single HTML fetch or returns clear 422 guidance', async () => {
	const unstructuredHtml = `<!doctype html>
<html>
  <head><link rel="canonical" href="https://blog.example.com/grandmas-chili"></head>
  <body>
    <article>
      <h1>Grandma's Weeknight Chili</h1>
      <p>Brown 1 lb ground beef with 1 diced onion, add 2 cans kidney beans and 1 tbsp chili powder, then simmer 30 minutes.</p>
    </article>
  </body>
</html>`;

	let guestFetches = 0;
	await assert.rejects(
		() =>
			importRecipeFromUrl(
				{ url: 'https://blog.example.com/grandmas-chili', authenticated: false },
				async () => {
					guestFetches += 1;
					return new Response(unstructuredHtml, {
						status: 200,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					});
				}
			),
		(error: unknown) => {
			assert.ok(error instanceof AIRequestError);
			assert.equal(error.status, 422);
			assert.equal(error.code, 'ai_connection_required');
			assert.match(
				error.message,
				/Sign in and connect a model in Settings.*paste the recipe text/i
			);
			return true;
		}
	);
	assert.equal(guestFetches, 1);

	await assert.rejects(
		() =>
			importRecipeFromUrl(
				{
					url: 'https://blog.example.com/grandmas-chili',
					authenticated: true,
					resolveFallback: async () => null
				},
				async () =>
					new Response(unstructuredHtml, {
						status: 200,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					})
			),
		(error: unknown) => {
			assert.ok(error instanceof AIRequestError);
			assert.equal(error.status, 422);
			assert.equal(error.code, 'ai_connection_required');
			assert.match(
				error.message,
				/Connect a model in Settings to extract it, or paste the recipe text/i
			);
			return true;
		}
	);

	let connectedPageFetches = 0;
	let openAiRequests = 0;
	const fallbackDraft = await importRecipeFromUrl(
		{
			url: 'https://blog.example.com/grandmas-chili?ref=feed',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-connected-user',
				fetcher: async (input, init) => {
					openAiRequests += 1;
					assert.equal(String(input), 'https://api.openai.com/v1/chat/completions');
					const body = JSON.parse(String(init?.body));
					assert.match(JSON.stringify(body.messages), /Grandma's Weeknight Chili/);
					return Response.json({
						choices: [
							{
								message: {
									content: JSON.stringify({
										title: "Grandma's Weeknight Chili",
										description: 'Hearty beef and kidney bean chili.',
										image: '',
										time: 35,
										servings: 4,
										difficulty: 'Easy',
										cuisine: 'American',
										tags: ['Chili', 'Dinner'],
										ingredients: [
											{ name: 'ground beef', quantity: 1, unit: 'lb' },
											{ name: 'kidney beans', quantity: 2, unit: 'can' },
											{ name: 'chili powder', quantity: 1, unit: 'tbsp' }
										],
										steps: [
											'Brown beef and onion.',
											'Simmer with beans and chili powder for 30 minutes.'
										],
										nutrition: {
											calories: 410,
											fat: 16,
											saturatedFat: 6,
											sodium: 620,
											carbs: 32,
											fiber: 9,
											sugar: 4,
											protein: 31
										},
										assumptions: ['Estimated servings at 4.']
									})
								}
							}
						]
					});
				}
			})
		},
		async () => {
			connectedPageFetches += 1;
			return new Response(unstructuredHtml, {
				status: 200,
				headers: { 'content-type': 'text/html; charset=utf-8' }
			});
		}
	);

	assert.equal(connectedPageFetches, 1);
	assert.equal(openAiRequests, 1);
	assert.equal(fallbackDraft.recipe.title, "Grandma's Weeknight Chili");
	assert.equal(fallbackDraft.recipe.source, 'https://blog.example.com/grandmas-chili');
	assert.equal(fallbackDraft.recipe.provenance, 'web-import');
	assert.deepEqual(fallbackDraft.assumptions, ['Estimated servings at 4.']);
});

test('hooks.server and POST /api/recipe-import require sessions across all auth modes while allowing keyless imports and enforcing origin, SSRF, and rate limits', async () => {
	const structuredHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Crispy Smashed Potatoes',
		description: 'Golden oven-roasted smashed potatoes.',
		image: 'https://images.example.com/potatoes.jpg',
		recipeYield: '4 servings',
		totalTime: 'PT45M',
		recipeIngredient: ['1.5 lbs baby potatoes', '2 tbsp olive oil', '1 tsp flaky sea salt'],
		recipeInstructions: [
			'Boil potatoes until fork-tender.',
			'Smash and roast at 425°F until crisp.'
		]
	});

	const unstructuredHtml = `<!doctype html><html><body><main><h1>Plain Note</h1><p>Toast bread and top with ricotta and honey.</p></main></body></html>`;

	const mockPageFetcher: SecureRecipePageFetcher = async (url) => {
		if (url.includes('unstructured')) {
			return new Response(unstructuredHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});
		}
		return new Response(structuredHtml, {
			status: 200,
			headers: { 'content-type': 'text/html' }
		});
	};

	const prevAuthMode = process.env.FLAVORITHM_AUTH_MODE;
	const prevOidcIssuer = process.env.FLAVORITHM_OIDC_ISSUER;
	const prevOidcClientId = process.env.FLAVORITHM_OIDC_CLIENT_ID;
	const prevOidcAuthMethod = process.env.FLAVORITHM_OIDC_CLIENT_AUTH_METHOD;
	const prevProxySecret = process.env.FLAVORITHM_PROXY_SHARED_SECRET;

	try {
		// 1. Local mode rejects unauthenticated POST /api/recipe-import with 401 (both hooks.handle and route handler).
		process.env.FLAVORITHM_AUTH_MODE = 'local';
		let unauthFetches = 0;
		const guestEvent = createRouteEvent({
			ip: '198.51.100.10',
			body: { url: 'https://recipes.example.com/smashed-potatoes' }
		});
		const guestResponse = await hooks.handle({
			event: guestEvent as never,
			resolve: async (ev) =>
				recipeImportRoute.POST(ev as never, {
					pageFetcher: async (url, signal) => {
						unauthFetches += 1;
						return mockPageFetcher(url, signal);
					}
				})
		});
		assert.equal(guestResponse.status, 401);
		assert.equal(unauthFetches, 0);

		const directUnauthResponse = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.10',
				body: { url: 'https://recipes.example.com/smashed-potatoes' }
			}) as never,
			{
				pageFetcher: async () => {
					unauthFetches += 1;
					return new Response(structuredHtml, { headers: { 'content-type': 'text/html' } });
				}
			}
		);
		assert.equal(directUnauthResponse.status, 401);
		assert.equal(unauthFetches, 0);

		// 2. Signed-in user without AI keys imports structured URL cleanly via hooks.handle + route handler.
		const member = await backend.registerUser(
			'Keyless Cook',
			'keyless-cook@example.test',
			'a strong keyless cook password'
		);
		const memberCookieEvent = createRouteEvent({
			ip: '198.51.100.11',
			body: { url: 'https://recipes.example.com/smashed-potatoes' }
		});
		memberCookieEvent.cookies.get = ((name: string) =>
			name === 'flavorithm_session' ? member.token : undefined) as never;
		const memberResponse = await hooks.handle({
			event: memberCookieEvent as never,
			resolve: async (ev) => recipeImportRoute.POST(ev as never, { pageFetcher: mockPageFetcher })
		});
		assert.equal(memberResponse.status, 200);
		const memberPayload = await memberResponse.json();
		assert.equal(memberPayload.recipe.title, 'Crispy Smashed Potatoes');
		assert.deepEqual(memberPayload.recipe.ingredients[0], {
			name: 'baby potatoes',
			quantity: 1.5,
			unit: 'lb'
		});

		// 3. OIDC mode rejects unauthenticated POST /api/recipe-import with 401.
		process.env.FLAVORITHM_AUTH_MODE = 'oidc';
		process.env.FLAVORITHM_OIDC_ISSUER = 'https://idp.example.test';
		process.env.FLAVORITHM_OIDC_CLIENT_ID = 'flavorithm-web';
		process.env.FLAVORITHM_OIDC_CLIENT_AUTH_METHOD = 'none';
		const oidcGuestEvent = createRouteEvent({
			ip: '198.51.100.12',
			authMode: 'oidc',
			body: { url: 'https://recipes.example.com/smashed-potatoes' }
		});
		const oidcGuestResponse = await hooks.handle({
			event: oidcGuestEvent as never,
			resolve: async (ev) => recipeImportRoute.POST(ev as never, { pageFetcher: mockPageFetcher })
		});
		assert.equal(oidcGuestResponse.status, 401);

		// 4. Proxy mode rejects unauthenticated POST /api/recipe-import with 401.
		process.env.FLAVORITHM_AUTH_MODE = 'proxy';
		process.env.FLAVORITHM_PROXY_SHARED_SECRET = 'proxy-shared-secret-value-0123456789abcdef';
		const proxyGuestEvent = createRouteEvent({
			ip: '198.51.100.13',
			authMode: 'proxy',
			body: { url: 'https://recipes.example.com/smashed-potatoes' }
		});
		const proxyGuestResponse = await hooks.handle({
			event: proxyGuestEvent as never,
			resolve: async (ev) => recipeImportRoute.POST(ev as never, { pageFetcher: mockPageFetcher })
		});
		assert.equal(proxyGuestResponse.status, 401);

		process.env.FLAVORITHM_AUTH_MODE = 'local';

		// 5. Host-wide ChatGPT connection powers unstructured fallback for signed-in users without calling AI on structured URLs.
		const hostAdmin = await backend.registerUser(
			'Host Operator',
			'host-operator-import@example.test',
			'a strong host operator password'
		);
		process.env.FLAVORITHM_HOST_ADMIN_USER_ID = hostAdmin.user.id;
		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
		const grant = storage.saveChatGPTAccount({
			userId: hostAdmin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'host-import-subject',
			email: 'host-operator-import@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'host-access-token',
				refreshToken: 'host-refresh-token',
				idToken: 'host-id-token',
				codexAccountId: 'acct-host-import'
			},
			expiresAt: Date.now() + 3600_000,
			earliestRefreshAt: 0
		});
		host.configureHostAI(hostAdmin.user.id, grant.id, 'gpt-4o-mini');

		let hostAiCalls = 0;
		const structuredWithHostEvent = createRouteEvent({
			ip: '198.51.100.14',
			user: member.user,
			body: { url: 'https://recipes.example.com/smashed-potatoes' },
			fetcher: async () => {
				hostAiCalls += 1;
				throw new Error('Host AI must not be called for structured recipe pages');
			}
		});
		const structuredWithHostRes = await recipeImportRoute.POST(structuredWithHostEvent as never, {
			pageFetcher: mockPageFetcher
		});
		assert.equal(structuredWithHostRes.status, 200);
		assert.equal(hostAiCalls, 0);

		const unstructuredWithHostEvent = createRouteEvent({
			ip: '198.51.100.15',
			user: member.user,
			body: { url: 'https://recipes.example.com/unstructured-ricotta-toast' },
			fetcher: async () => {
				hostAiCalls += 1;
				const draftJson = JSON.stringify({
					title: 'Honey Ricotta Toast',
					description: 'Crisp toast with ricotta and honey.',
					image: '',
					time: 10,
					servings: 2,
					difficulty: 'Easy',
					cuisine: 'Italian',
					tags: ['Breakfast'],
					ingredients: [
						{ name: 'bread', quantity: 2, unit: 'slice' },
						{ name: 'ricotta', quantity: 0.5, unit: 'cup' },
						{ name: 'honey', quantity: 1, unit: 'tbsp' }
					],
					steps: ['Toast bread.', 'Spread ricotta and drizzle with honey.'],
					nutrition: {
						calories: 260,
						fat: 9,
						saturatedFat: 5,
						sodium: 280,
						carbs: 34,
						fiber: 2,
						sugar: 11,
						protein: 11
					},
					assumptions: ['Assumed 2 slices of bread.']
				});
				const sse =
					`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: draftJson })}\r\n\r\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
					'data: [DONE]\r\n\r\n';
				return new Response(sse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				});
			}
		});
		const unstructuredWithHostRes = await recipeImportRoute.POST(
			unstructuredWithHostEvent as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(unstructuredWithHostRes.status, 200);
		assert.equal(hostAiCalls, 1);
		assert.equal((await unstructuredWithHostRes.json()).recipe.title, 'Honey Ricotta Toast');

		const personalSelectedWithoutConnection = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.24',
				user: member.user,
				body: {
					url: 'https://recipes.example.com/unstructured-ricotta-toast',
					usePersonalAI: true
				},
				fetcher: async () => {
					hostAiCalls += 1;
					throw new Error('Host AI must not be used when personal AI is explicitly selected');
				}
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(personalSelectedWithoutConnection.status, 422);
		assert.equal((await personalSelectedWithoutConnection.json()).code, 'ai_connection_required');
		assert.equal(hostAiCalls, 1);

		host.configureHostAI(hostAdmin.user.id);
		delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		delete process.env.FLAVORITHM_HOST_AI_SHARED;

		// 6. Cross-origin & cross-site requests rejected with 403.
		const crossOriginRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.16',
				user: member.user,
				headers: { origin: 'https://evil.example' }
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(crossOriginRes.status, 403);

		const crossSiteFetchRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.17',
				user: member.user,
				headers: { 'sec-fetch-site': 'cross-site' }
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(crossSiteFetchRes.status, 403);

		const missingAddressRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: null,
				user: member.user
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(missingAddressRes.status, 403);

		// 7. Route-level SSRF defences: literal loopback/private, IPv4-mapped IPv6, decimal hosts,
		// DNS-to-private, DNS failure, and redirects to 169.254.169.254 or invalid targets return 400/502
		// and never invoke the connected AI provider.
		const ssrfUser = await backend.registerUser(
			'SSRF Guard User',
			'ssrf-guard-user@example.test',
			'a strong ssrf guard password'
		);
		let ssrfProviderCalls = 0;
		const ssrfProviderSpy: typeof fetch = async () => {
			ssrfProviderCalls += 1;
			throw new Error('AI provider must never be called when page fetch is blocked by SSRF guard');
		};

		let literalPinnedCalls = 0;
		const literalFetcher: SecureRecipePageFetcher = (url, signal) =>
			fetchCaptureRecipePage(url, {
				signal,
				resolveAddresses: async () => ['93.184.216.34'],
				requestPinned: async () => {
					literalPinnedCalls += 1;
					return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
				}
			});

		for (const forbiddenUrl of [
			'http://recipes.example.com/smashed-potatoes',
			'https://127.0.0.1/secret',
			'https://192.168.1.20/router',
			'https://localhost/internal',
			'https://[::1]/loopback',
			'https://[::ffff:127.0.0.1]/mapped-loopback',
			'https://[::ffff:169.254.169.254]/latest/meta-data',
			'https://2130706433/decimal-loopback',
			'https://2852039166/decimal-metadata',
			'https://167772161/decimal-private'
		]) {
			const badTargetRes = await recipeImportRoute.POST(
				createRouteEvent({
					ip: '198.51.100.18',
					user: ssrfUser.user,
					fetcher: ssrfProviderSpy,
					body: {
						url: forbiddenUrl,
						provider: 'openai',
						model: 'gpt-4o-mini',
						apiKey: 'sk-ssrf-guard'
					}
				}) as never,
				{ pageFetcher: literalFetcher }
			);
			assert.equal(badTargetRes.status, 400, `expected 400 for ${forbiddenUrl}`);
		}
		assert.equal(literalPinnedCalls, 0);
		assert.equal(ssrfProviderCalls, 0);

		// DNS resolving to private IPv4 and IPv4-mapped IPv6 -> 400, no connection opened, no AI call.
		for (const privateDnsAnswer of [
			'10.0.0.25',
			'127.0.0.1',
			'169.254.169.254',
			'::ffff:127.0.0.1'
		]) {
			let dnsPinnedCalls = 0;
			const dnsRes = await recipeImportRoute.POST(
				createRouteEvent({
					ip: '198.51.100.20',
					user: ssrfUser.user,
					fetcher: ssrfProviderSpy,
					body: {
						url: 'https://rebind.example.test/recipe',
						provider: 'openai',
						model: 'gpt-4o-mini',
						apiKey: 'sk-ssrf-guard'
					}
				}) as never,
				{
					pageFetcher: (url, signal) =>
						fetchCaptureRecipePage(url, {
							signal,
							resolveAddresses: async () => [privateDnsAnswer],
							requestPinned: async () => {
								dnsPinnedCalls += 1;
								return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
							}
						})
				}
			);
			assert.equal(dnsRes.status, 400, `expected 400 for DNS -> ${privateDnsAnswer}`);
			assert.equal(dnsPinnedCalls, 0);
			assert.equal(ssrfProviderCalls, 0);
		}

		// DNS lookup failure -> 502, no AI call.
		const dnsFailureRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.21',
				user: ssrfUser.user,
				fetcher: ssrfProviderSpy,
				body: {
					url: 'https://nxdomain.example.test/recipe',
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-ssrf-guard'
				}
			}) as never,
			{
				pageFetcher: (url, signal) =>
					fetchCaptureRecipePage(url, {
						signal,
						resolveAddresses: async () => {
							throw new Error('ENOTFOUND nxdomain.example.test');
						},
						requestPinned: async () =>
							new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
					})
			}
		);
		assert.equal(dnsFailureRes.status, 502);
		assert.equal(ssrfProviderCalls, 0);

		// Redirect from public host to 169.254.169.254 -> 400, metadata IP never contacted, no AI call.
		const contactedAddresses: string[] = [];
		const redirectMetadataRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.22',
				user: ssrfUser.user,
				fetcher: ssrfProviderSpy,
				body: {
					url: 'https://public.example.test/shortlink',
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-ssrf-guard'
				}
			}) as never,
			{
				pageFetcher: (url, signal) =>
					fetchCaptureRecipePage(url, {
						signal,
						resolveAddresses: async (hostname) =>
							hostname === 'public.example.test' ? ['93.184.216.34'] : ['169.254.169.254'],
						requestPinned: async (_target, address) => {
							contactedAddresses.push(address);
							return new Response(null, {
								status: 302,
								headers: { location: 'https://169.254.169.254/latest/meta-data/' }
							});
						}
					})
			}
		);
		assert.equal(redirectMetadataRes.status, 400);
		assert.deepEqual(contactedAddresses, ['93.184.216.34']);
		assert.equal(ssrfProviderCalls, 0);

		// Redirect without Location header -> 502, no AI call.
		const redirectMissingLocationRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.23',
				user: ssrfUser.user,
				fetcher: ssrfProviderSpy,
				body: {
					url: 'https://public.example.test/broken-redirect',
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-ssrf-guard'
				}
			}) as never,
			{
				pageFetcher: (url, signal) =>
					fetchCaptureRecipePage(url, {
						signal,
						resolveAddresses: async () => ['93.184.216.34'],
						requestPinned: async () => new Response(null, { status: 302 })
					})
			}
		);
		assert.equal(redirectMissingLocationRes.status, 502);
		assert.equal(ssrfProviderCalls, 0);

		// 8. Oversized request body rejected with 413.
		const oversizedRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.19',
				user: member.user,
				rawBody: JSON.stringify({ url: 'https://recipes.example.com/a', pad: 'x'.repeat(70_000) })
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(oversizedRes.status, 413);

		// 9. Per-IP sliding-window rate limit enforced (20 requests / 15m -> 21st returns 429).
		const ipLimitUser = await backend.registerUser(
			'IP Limit User',
			'ip-limit-user@example.test',
			'a strong ip limit user password'
		);
		for (let i = 0; i < 20; i += 1) {
			const okRes = await recipeImportRoute.POST(
				createRouteEvent({
					ip: '198.51.100.99',
					user: ipLimitUser.user,
					body: { url: 'https://recipes.example.com/smashed-potatoes' }
				}) as never,
				{ pageFetcher: mockPageFetcher }
			);
			assert.equal(okRes.status, 200);
		}
		const ipLimitedRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.99',
				user: ipLimitUser.user,
				body: { url: 'https://recipes.example.com/smashed-potatoes' }
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(ipLimitedRes.status, 429);

		// 10. Per-user sliding-window rate limit enforced (30 requests / 1h -> 31st returns 429).
		const frequentUser = await backend.registerUser(
			'Frequent Importer',
			'frequent-importer@example.test',
			'a strong frequent importer password'
		);
		for (let i = 0; i < 30; i += 1) {
			const okRes = await recipeImportRoute.POST(
				createRouteEvent({
					ip: `203.0.113.${i + 1}`,
					user: frequentUser.user,
					body: { url: 'https://recipes.example.com/smashed-potatoes' }
				}) as never,
				{ pageFetcher: mockPageFetcher }
			);
			assert.equal(okRes.status, 200);
		}
		const userLimitedRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '203.0.113.250',
				user: frequentUser.user,
				body: { url: 'https://recipes.example.com/smashed-potatoes' }
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(userLimitedRes.status, 429);
	} finally {
		if (prevAuthMode === undefined) delete process.env.FLAVORITHM_AUTH_MODE;
		else process.env.FLAVORITHM_AUTH_MODE = prevAuthMode;
		if (prevOidcIssuer === undefined) delete process.env.FLAVORITHM_OIDC_ISSUER;
		else process.env.FLAVORITHM_OIDC_ISSUER = prevOidcIssuer;
		if (prevOidcClientId === undefined) delete process.env.FLAVORITHM_OIDC_CLIENT_ID;
		else process.env.FLAVORITHM_OIDC_CLIENT_ID = prevOidcClientId;
		if (prevOidcAuthMethod === undefined) delete process.env.FLAVORITHM_OIDC_CLIENT_AUTH_METHOD;
		else process.env.FLAVORITHM_OIDC_CLIENT_AUTH_METHOD = prevOidcAuthMethod;
		if (prevProxySecret === undefined) delete process.env.FLAVORITHM_PROXY_SHARED_SECRET;
		else process.env.FLAVORITHM_PROXY_SHARED_SECRET = prevProxySecret;
	}
});

test('importRecipeFromUrl honours Content-Type and meta HTML charsets for non-UTF-8 recipe pages', async () => {
	const latin1Markup = `<!doctype html>
<html>
  <head>
    <meta charset="iso-8859-1">
    <script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Crème Brûlée',
			description: 'Classic vanilla custard baked at 150°C.',
			recipeYield: '4 servings',
			totalTime: 'PT50M',
			recipeIngredient: ['½ cup crème fraîche', '4 egg yolks', '¼ cup caster sugar'],
			recipeInstructions: ['Whisk yolks and sugar.', 'Bake at 150°C until set.']
		})}</script>
  </head>
  <body></body>
</html>`;
	const latin1Bytes = Buffer.from(latin1Markup, 'latin1');

	const fromHeaderCharset = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/creme-brulee' },
		async () =>
			new Response(latin1Bytes, {
				status: 200,
				headers: { 'content-type': 'text/html; charset=iso-8859-1' }
			})
	);
	assert.equal(fromHeaderCharset.recipe.title, 'Crème Brûlée');
	assert.equal(fromHeaderCharset.recipe.description, 'Classic vanilla custard baked at 150°C.');
	assert.deepEqual(fromHeaderCharset.recipe.ingredients[0], {
		name: 'crème fraîche',
		quantity: 0.5,
		unit: 'cup'
	});
	assert.deepEqual(fromHeaderCharset.recipe.ingredients[2], {
		name: 'caster sugar',
		quantity: 0.25,
		unit: 'cup'
	});

	const fromMetaCharset = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/creme-brulee-meta' },
		async () =>
			new Response(latin1Bytes, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(fromMetaCharset.recipe.title, 'Crème Brûlée');
	assert.equal(fromMetaCharset.recipe.ingredients[0].name, 'crème fraîche');
	assert.equal(fromMetaCharset.recipe.ingredients[0].quantity, 0.5);
});

test('importRecipeFromUrl skips unsupported per-100g nutrition and coerces zero-quantity AI fallback ingredients', async () => {
	const per100gHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Rye Sourdough Loaf',
		recipeYield: '8 slices',
		totalTime: 'P0DT1H30M',
		recipeIngredient: ['500 g bread flour', '350 ml water'],
		recipeInstructions: ['Mix and ferment.', 'Bake until crust is deep brown.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '100 g',
			calories: '250 kcal',
			proteinContent: '9 g'
		}
	});

	const scraped = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/rye-loaf' },
		async () => new Response(per100gHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(scraped.recipe.time, 90);
	assert.equal(scraped.recipe.nutrition.calories, 0);
	assert.equal(scraped.recipe.nutritionStale, true);
	assert.ok(scraped.assumptions.some((note) => /Skipped page nutrition.*100 g/i.test(note)));

	const unstructuredHtml =
		'<!doctype html><html><body><article><h1>Pan Steak</h1><p>Sear steak with salt to taste.</p></article></body></html>';
	const fallback = await importRecipeFromUrl(
		{
			url: 'https://recipes.example.com/pan-steak',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-test',
				fetcher: async () =>
					Response.json({
						choices: [
							{
								message: {
									content: JSON.stringify({
										title: 'Pan Steak',
										description: '',
										image: '',
										time: 15,
										servings: 2,
										difficulty: 'Easy',
										cuisine: 'American',
										tags: ['Dinner'],
										ingredients: [
											{ name: 'ribeye steak', quantity: 1, unit: 'lb' },
											{ name: 'kosher salt', quantity: 0, unit: 'to taste' }
										],
										steps: ['Season and sear steak.'],
										nutrition: {
											calories: 520,
											fat: 38,
											saturatedFat: 16,
											sodium: 480,
											carbs: 0,
											fiber: 0,
											sugar: 0,
											protein: 44
										},
										assumptions: []
									})
								}
							}
						]
					})
			})
		},
		async () =>
			new Response(unstructuredHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.ok(fallback.recipe.ingredients.every((item) => item.quantity > 0));
	assert.ok(fallback.assumptions.some((note) => /kosher salt/i.test(note)));
});

test('POST /api/recipe-import and RecipeImport.svelte distinguish ai_connection_required from empty-page 422 errors and render Open Settings only for AI setup errors', async () => {
	const user = await backend.registerUser(
		'Import Recovery User',
		'import-recovery@example.test',
		'a strong import recovery password'
	);
	const unstructuredHtml =
		'<!doctype html><html><body><article><h1>Skillet Cornbread</h1><p>Bake cornmeal batter in hot cast iron for 22 minutes.</p></article></body></html>';
	const emptyHtml = '<!doctype html><html><head><title>Blank</title></head><body></body></html>';

	const missingAiRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.40',
			user: user.user,
			body: { url: 'https://blog.example.com/cornbread' }
		}) as never,
		{
			pageFetcher: async () =>
				new Response(unstructuredHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(missingAiRes.status, 422);
	const missingAiPayload = await missingAiRes.json();
	assert.equal(missingAiPayload.code, 'ai_connection_required');
	assert.match(missingAiPayload.error, /Connect a model in Settings/i);

	const emptyPageRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.41',
			user: user.user,
			body: { url: 'https://blog.example.com/empty' }
		}) as never,
		{
			pageFetcher: async () =>
				new Response(emptyHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(emptyPageRes.status, 422);
	const emptyPagePayload = await emptyPageRes.json();
	assert.equal(emptyPagePayload.code, undefined);
	assert.match(emptyPagePayload.error, /does not contain readable recipe content/i);

	// Compile RecipeImport.svelte (SSR + client script) to verify prepare() catch handling and Open Settings rendering.
	const nodeRequire = createRequire(import.meta.url);
	const svelteClient = nodeRequire('svelte/internal/client') as {
		effect_root: (fn: () => void) => () => void;
	};
	const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
	const iconProxy = new Proxy({}, { get: () => () => {} });

	const compileSsr = (filename: string, source: string, extra: Record<string, unknown> = {}) => {
		const compiled = compile(source, { filename, generate: 'server' });
		const cjs = ts.transpileModule(compiled.js.code, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText;
		const exports: Record<string, any> = {};
		const modMap: Record<string, unknown> = {
			svelte,
			'svelte/internal/server': svelteServer,
			'svelte/internal/disclose-version': {},
			'@lucide/svelte': iconProxy,
			'#lib/cover-upload.ts': coverUploadMod,
			'#lib/focus.ts': {
				focusTrap: () => ({}),
				busyAction: () => ({}),
				focusHandoff: () => ({})
			},
			'#lib/form-validation.ts': formValidationMod,
			'#lib/import-session.ts': importSessionMod,
			'#lib/motion.ts': { revealMotion: () => ({}) },
			'#lib/recipe-draft.ts': recipeDraftMod,
			...extra
		};
		const sandbox: Record<string, unknown> = {
			exports,
			require: (id: string) => {
				if (id in modMap) return modMap[id];
				throw new Error(`Unexpected SSR import ${id}`);
			},
			Boolean,
			Number,
			String,
			Array,
			Object,
			Math,
			RegExp,
			Error,
			URL,
			Promise,
			crypto,
			console
		};
		sandbox.globalThis = sandbox;
		runInNewContext(cjs, sandbox);
		return { exports, sandbox };
	};

	const formFieldSsr = compileSsr(
		'src/lib/components/FormField.svelte',
		readFileSync('src/lib/components/FormField.svelte', 'utf8')
	).exports;
	const rawImport = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const instanceEnd = rawImport.lastIndexOf('</script>');
	const ssrSource =
		rawImport.slice(0, instanceEnd) +
		`\n;(globalThis as any).__onImportRender?.({ setFailure(msg: string, code: string) { error = msg; errorCode = code; retryAvailable = true; } });\n` +
		rawImport.slice(instanceEnd);
	const importSsr = compileSsr('src/lib/components/RecipeImport.svelte', ssrSource, {
		'./FormField.svelte': formFieldSsr
	});

	importSsr.sandbox.__onImportRender = (api: { setFailure: (msg: string, code: string) => void }) =>
		api.setFailure(missingAiPayload.error, missingAiPayload.code);
	const aiRequiredHtml = render(importSsr.exports.default, {
		props: {
			session: {
				...importSessionMod.emptyImportSession(),
				url: 'https://blog.example.com/cornbread'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			openSettings: () => {}
		}
	}).body;
	assert.match(aiRequiredHtml, /Open Settings/);
	assert.match(aiRequiredHtml, /Try again/);

	importSsr.sandbox.__onImportRender = (api: { setFailure: (msg: string, code: string) => void }) =>
		api.setFailure(emptyPagePayload.error, emptyPagePayload.code ?? '');
	const emptyPageHtml = render(importSsr.exports.default, {
		props: {
			session: {
				...importSessionMod.emptyImportSession(),
				url: 'https://blog.example.com/empty'
			},
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			openSettings: () => {}
		}
	}).body;
	assert.doesNotMatch(emptyPageHtml, /Open Settings/);
	assert.match(emptyPageHtml, /Try again/);

	// Verify live reactive prepare() captures errorCode and clears it on non-AI errors.
	const instanceStart = rawImport.indexOf('<script lang="ts">');
	const clientScript =
		rawImport.slice(instanceStart, instanceEnd) +
		`\n;(globalThis as any).__onImportClient?.({ prepare, openPhotoPicker, get error() { return error; }, get errorCode() { return errorCode; }, get visionBlocked() { return visionBlocked; }, get showAISettingsAction() { return showAISettingsAction; }, openSettingsClick() { handleOpenSettings?.(); } });\n</script>`;
	const clientJs = ts.transpileModule(
		compile(clientScript, {
			filename: 'src/lib/components/RecipeImport.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	let nextCaptureError: Error = Object.assign(new Error(missingAiPayload.error), {
		status: 422,
		code: 'ai_connection_required'
	});
	let settingsOpened = 0;
	let clientApi!: {
		prepare: (event: SubmitEvent) => Promise<void>;
		openPhotoPicker: () => void;
		readonly error: string;
		readonly errorCode: string;
		readonly visionBlocked: boolean;
		readonly showAISettingsAction: boolean;
		openSettingsClick: () => void;
	};
	const destroyCallbacks: Array<() => void> = [];
	const clientExports: { default?: any } = {};
	const clientSandbox: Record<string, unknown> = {
		exports: clientExports,
		require: (id: string) => {
			const map: Record<string, unknown> = {
				svelte: {
					...svelte,
					onDestroy: (fn: () => void) => {
						destroyCallbacks.push(fn);
					}
				},
				'svelte/internal/client': svelteClient,
				'svelte/internal/disclose-version': {},
				'@lucide/svelte': iconProxy,
				'#lib/cover-upload.ts': coverUploadMod,
				'#lib/focus.ts': {
					focusTrap: () => ({}),
					busyAction: () => ({}),
					focusHandoff: () => ({})
				},
				'#lib/form-validation.ts': formValidationMod,
				'#lib/import-session.ts': importSessionMod,
				'#lib/motion.ts': { revealMotion: () => ({}) },
				'#lib/recipe-draft.ts': recipeDraftMod,
				'./FormField.svelte': { default: () => {} }
			};
			if (id in map) return map[id];
			throw new Error(`Unexpected client import ${id}`);
		},
		Boolean,
		Number,
		String,
		Array,
		Object,
		Math,
		RegExp,
		Error,
		URL,
		AbortController,
		Promise,
		crypto,
		console,
		__onImportClient: (api: typeof clientApi) => {
			clientApi = api;
		}
	};
	clientSandbox.globalThis = clientSandbox;
	runInNewContext(clientJs, clientSandbox);
	const liveSession = {
		...importSessionMod.emptyImportSession(),
		url: 'https://blog.example.com/cornbread'
	};
	let liveVisionSupported = true;
	const dispose = svelteClient.effect_root(() => {
		clientExports.default(null, {
			session: liveSession,
			get visionSupported() {
				return liveVisionSupported;
			},
			capture: async () => {
				throw nextCaptureError;
			},
			save: () => {},
			dictate: () => {},
			openSettings: () => {
				settingsOpened += 1;
			}
		});
	});
	try {
		await clientApi.prepare({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(clientApi.errorCode, 'ai_connection_required');
		assert.equal(clientApi.showAISettingsAction, true);
		clientApi.openSettingsClick();
		assert.equal(settingsOpened, 1);

		// Switching to a text-only model and triggering photo picker clears errorCode so duplicate Settings buttons never render.
		liveVisionSupported = false;
		clientApi.openPhotoPicker();
		assert.equal(clientApi.visionBlocked, true);
		assert.equal(clientApi.errorCode, '');
		assert.equal(clientApi.showAISettingsAction, false);
		liveVisionSupported = true;

		nextCaptureError = Object.assign(new Error(emptyPagePayload.error), { status: 422 });
		await clientApi.prepare({ preventDefault: () => {} } as SubmitEvent);
		assert.equal(clientApi.errorCode, '');
		assert.equal(clientApi.showAISettingsAction, false);
	} finally {
		for (const fn of destroyCallbacks) fn();
		dispose();
	}
});

test('importRecipeFromUrl and captureRecipe extract validated HTTPS Open Graph and Twitter meta images without fetching remote images', async () => {
	const modelDraft = {
		title: 'Charred Broccolini Pasta',
		description: 'Lemony orecchiette with charred broccolini.',
		image: '',
		time: 25,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['Pasta'],
		ingredients: [
			{ name: 'orecchiette', quantity: 12, unit: 'oz' },
			{ name: 'broccolini', quantity: 1, unit: 'bunch' }
		],
		steps: ['Boil pasta.', 'Char broccolini and toss together.'],
		nutrition: {
			calories: 430,
			fat: 12,
			saturatedFat: 2,
			sodium: 390,
			carbs: 64,
			fiber: 5,
			sugar: 3,
			protein: 14
		},
		assumptions: []
	};

	const fetchedUrls: string[] = [];
	const aiFetcher: typeof fetch = async (input) => {
		const url = String(input);
		fetchedUrls.push(url);
		assert.equal(url, 'https://api.openai.com/v1/chat/completions');
		return Response.json({
			choices: [{ message: { content: JSON.stringify(modelDraft) } }]
		});
	};

	// 1. Unstructured page with both twitter:image and og:image prefers HTTPS og:image in importRecipeFromUrl and captureRecipe.
	const ogAndTwitterHtml = `<!doctype html>
<html>
  <head>
    <meta name="twitter:image" content="https://cdn.example.com/twitter-broccolini.jpg">
    <meta property="og:image" content="https://cdn.example.com/og-broccolini.jpg?w=1200&amp;q=80">
  </head>
  <body><article><h1>Charred Broccolini Pasta</h1><p>Boil 12 oz orecchiette and toss with 1 bunch charred broccolini.</p></article></body>
</html>`;

	const importedOg = await importRecipeFromUrl(
		{
			url: 'https://blog.example.com/broccolini-pasta',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-meta-test',
				fetcher: aiFetcher
			})
		},
		async (url) => {
			fetchedUrls.push(url);
			return new Response(ogAndTwitterHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});
		}
	);
	assert.equal(importedOg.recipe.image, 'https://cdn.example.com/og-broccolini.jpg?w=1200&q=80');

	const capturedOg = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'sk-meta-test',
			url: 'https://blog.example.com/broccolini-pasta',
			prompt: 'Add chili flakes.'
		},
		aiFetcher,
		async (url) => {
			fetchedUrls.push(url);
			return new Response(ogAndTwitterHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});
		}
	)) as { recipe: { image: string } };
	assert.equal(capturedOg.recipe.image, 'https://cdn.example.com/og-broccolini.jpg?w=1200&q=80');

	// 2. Structured schema.org/Recipe lacking image falls back to twitter:image; template/noscript meta tags are ignored.
	const structuredNoImageTwitterHtml = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Crisp Scallion Pancakes',
			recipeYield: '4 servings',
			totalTime: 'PT35M',
			recipeIngredient: ['2 cups flour', '1 bunch scallions'],
			recipeInstructions: ['Roll dough with scallions.', 'Pan-fry until golden.']
		},
		`<template><meta property="og:image" content="https://cdn.example.com/template-ignored.jpg"></template>
		 <meta name="twitter:image:src" content="https://cdn.example.com/twitter-scallion.jpg">`
	);
	const structuredWithMeta = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/scallion-pancakes' },
		async (url) => {
			fetchedUrls.push(url);
			return new Response(structuredNoImageTwitterHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});
		}
	);
	assert.equal(structuredWithMeta.recipe.image, 'https://cdn.example.com/twitter-scallion.jpg');

	const capturedStructuredWithMeta = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4.1-mini',
			apiKey: 'sk-meta-test',
			url: 'https://recipes.example.com/scallion-pancakes',
			prompt: 'Serve with soy dipping sauce.'
		},
		aiFetcher,
		async (url) => {
			fetchedUrls.push(url);
			return new Response(structuredNoImageTwitterHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});
		}
	)) as { recipe: { image: string } };
	assert.equal(
		capturedStructuredWithMeta.recipe.image,
		'https://cdn.example.com/twitter-scallion.jpg'
	);

	// 3. HTTP, credentialed, nonstandard-port, and private/localhost meta image URLs are rejected.
	for (const unsafeImageUrl of [
		'http://cdn.example.com/insecure.jpg',
		'https://chef:secret@cdn.example.com/private.jpg',
		'https://127.0.0.1/loopback.jpg',
		'https://localhost/local.jpg',
		'https://cdn.example.com:8443/port.jpg'
	]) {
		const unsafeHtml = `<!doctype html>
<html>
  <head>
    <meta property="og:image" content="${unsafeImageUrl}">
    <meta name="twitter:image" content="${unsafeImageUrl}">
  </head>
  <body><article><h1>Charred Broccolini Pasta</h1><p>Boil pasta and toss with broccolini.</p></article></body>
</html>`;

		const unsafeImported = await importRecipeFromUrl(
			{
				url: 'https://blog.example.com/unsafe-meta',
				authenticated: true,
				resolveFallback: async () => ({
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-meta-test',
					fetcher: aiFetcher
				})
			},
			async (url) => {
				fetchedUrls.push(url);
				return new Response(unsafeHtml, { status: 200, headers: { 'content-type': 'text/html' } });
			}
		);
		assert.equal(unsafeImported.recipe.image, '', `expected empty image for ${unsafeImageUrl}`);

		const unsafeCaptured = (await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'sk-meta-test',
				url: 'https://blog.example.com/unsafe-meta',
				prompt: 'Keep simple.'
			},
			aiFetcher,
			async (url) => {
				fetchedUrls.push(url);
				return new Response(unsafeHtml, { status: 200, headers: { 'content-type': 'text/html' } });
			}
		)) as { recipe: { image: string } };
		assert.equal(unsafeCaptured.recipe.image, '', `expected empty image for ${unsafeImageUrl}`);
	}

	// Verify only the page URLs and OpenAI chat completions endpoint were fetched (never any meta image URL).
	assert.deepEqual(
		new Set(fetchedUrls),
		new Set([
			'https://blog.example.com/broccolini-pasta',
			'https://api.openai.com/v1/chat/completions',
			'https://recipes.example.com/scallion-pancakes',
			'https://blog.example.com/unsafe-meta'
		])
	);
	assert.equal(
		fetchedUrls.some((entry) => new URL(entry).pathname.endsWith('.jpg')),
		false
	);
});

test('POST /api/recipe-import preserves #100/#124/#127 AI security boundaries, post-validation rate limits, mid-TTL OAuth refresh, Host AI isolation, and request cancellation', async (t) => {
	const unstructuredHtml =
		'<!doctype html><html><body><article><h1>Braised White Beans</h1><p>Simmer 2 cans cannellini beans with garlic and rosemary for 25 minutes.</p></article></body></html>';
	const structuredHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Quick Garlic Beans',
		recipeYield: '2 servings',
		totalTime: 'PT20M',
		recipeIngredient: ['2 cans white beans', '3 cloves garlic'],
		recipeInstructions: ['Simmer beans with sliced garlic.']
	});
	const pageFetcher: SecureRecipePageFetcher = async (url) =>
		new Response(new URL(url).pathname === '/structured' ? structuredHtml : unstructuredHtml, {
			status: 200,
			headers: { 'content-type': 'text/html' }
		});
	const codexDraftSse = () => {
		const draftJson = JSON.stringify({
			title: 'Braised White Beans',
			description: 'Creamy rosemary white beans.',
			image: '',
			time: 25,
			servings: 2,
			difficulty: 'Easy',
			cuisine: 'Italian',
			tags: ['Beans'],
			ingredients: [
				{ name: 'cannellini beans', quantity: 2, unit: 'can' },
				{ name: 'garlic', quantity: 3, unit: 'clove' }
			],
			steps: ['Simmer beans with garlic and rosemary for 25 minutes.'],
			nutrition: {
				calories: 310,
				fat: 7,
				saturatedFat: 1,
				sodium: 410,
				carbs: 46,
				fiber: 11,
				sugar: 2,
				protein: 16
			},
			assumptions: []
		});
		const sse =
			`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: draftJson })}\r\n\r\n` +
			`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
			'data: [DONE]\r\n\r\n';
		return new Response(sse, {
			status: 200,
			headers: { 'content-type': 'text/event-stream' }
		});
	};

	// 1. Unauthenticated request returns 401 with session_expired and no-store.
	const unauthRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.150',
			user: null,
			body: { url: 'https://recipes.example.com/structured' }
		}) as never,
		{ pageFetcher }
	);
	assert.equal(unauthRes.status, 401);
	assert.equal(unauthRes.headers.get('cache-control'), 'no-store');
	assert.equal((await unauthRes.json()).code, 'session_expired');

	// 2. Locally invalid JSON, schema errors, and SSRF URLs consume 0 import rate-limit slots.
	const quotaUser = await backend.registerUser(
		'Post Validation User',
		'post-validation-import@example.test',
		'a strong post validation import password'
	);
	for (let i = 0; i < 25; i += 1) {
		const invalidJsonRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.151',
				user: quotaUser.user,
				rawBody: '{invalid-json'
			}) as never,
			{ pageFetcher }
		);
		assert.equal(invalidJsonRes.status, 400);

		const ssrfUrlRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.151',
				user: quotaUser.user,
				body: { url: 'http://127.0.0.1/internal' }
			}) as never,
			{ pageFetcher }
		);
		assert.equal(ssrfUrlRes.status, 400);
	}
	for (let i = 0; i < 20; i += 1) {
		const validRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.151',
				user: quotaUser.user,
				body: { url: 'https://recipes.example.com/structured' }
			}) as never,
			{ pageFetcher }
		);
		assert.equal(validRes.status, 200);
	}
	const twentyFirstRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.151',
			user: quotaUser.user,
			body: { url: 'https://recipes.example.com/structured' }
		}) as never,
		{ pageFetcher }
	);
	assert.equal(twentyFirstRes.status, 429);
	assert.ok(Number(twentyFirstRes.headers.get('retry-after')) >= 1);

	// 3. Invalid fallback provider/reasoning or missing ChatGPT account consumes 0 ai-user slots and skips OAuth refresh.
	const aiBoundaryUser = await backend.registerUser(
		'AI Boundary Chef',
		'ai-boundary-import@example.test',
		'a strong ai boundary import password'
	);
	const expiredPersonalGrant = storage.saveChatGPTAccount({
		userId: aiBoundaryUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'expired-personal-import-subject',
		email: 'ai-boundary-import@example.test',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'expired-personal-token',
			refreshToken: 'expired-personal-refresh',
			idToken: 'expired-personal-id',
			codexAccountId: 'acct-expired-personal'
		},
		expiresAt: Date.now() - 60_000,
		earliestRefreshAt: 0
	});
	let refreshFetchCalls = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		refreshFetchCalls += 1;
		throw new Error(
			'OAuth token refresh must not run on locally invalid reasoning or missing account'
		);
	});

	const badReasoningRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.152',
			user: aiBoundaryUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: expiredPersonalGrant.id,
				reasoning: { enabled: false, effort: 'high' }
			}
		}) as never,
		{ pageFetcher }
	);
	assert.equal(badReasoningRes.status, 400);
	assert.equal(refreshFetchCalls, 0);

	const missingAccountRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.153',
			user: aiBoundaryUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: 'nonexistent-account-id'
			}
		}) as never,
		{ pageFetcher }
	);
	assert.equal(missingAccountRes.status, 404);
	assert.equal((await missingAccountRes.json()).code, 'chatgpt_account_not_found');
	assert.equal(refreshFetchCalls, 0);

	// Personal API-key 401 maps to 409 provider_auth (never 401 session_expired).
	const apiKey401Res = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.154',
			user: aiBoundaryUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'sk-invalid-key'
			},
			fetcher: async () =>
				Response.json({ error: { message: 'Incorrect API key' } }, { status: 401 })
		}) as never,
		{ pageFetcher }
	);
	assert.equal(apiKey401Res.status, 409);
	assert.equal((await apiKey401Res.json()).code, 'provider_auth');

	// 4. Mid-TTL 401 on personal ChatGPT OAuth force-refreshes once via withChatGPTConnection and succeeds.
	const activePersonalGrant = storage.saveChatGPTAccount({
		userId: aiBoundaryUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'active-personal-import-subject',
		email: 'ai-boundary-import@example.test',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'stale-mid-ttl-token',
			refreshToken: 'valid-refresh-token',
			idToken: 'valid-id-token',
			codexAccountId: 'acct-active-personal'
		},
		expiresAt: Date.now() + 3600_000,
		earliestRefreshAt: 0
	});
	let tokenRefreshCount = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		tokenRefreshCount += 1;
		return Response.json({
			access_token: 'rotated-fresh-token',
			refresh_token: 'rotated-refresh-token',
			expires_in: 3600
		});
	});
	const seenAuthHeaders: string[] = [];
	const midTtlRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.155',
			user: aiBoundaryUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: activePersonalGrant.id
			},
			fetcher: async (_input, init) => {
				const auth = new Headers(init?.headers).get('authorization') ?? '';
				seenAuthHeaders.push(auth);
				if (auth === 'Bearer stale-mid-ttl-token') {
					return Response.json({ error: { message: 'Token revoked mid-TTL' } }, { status: 401 });
				}
				assert.equal(auth, 'Bearer rotated-fresh-token');
				return codexDraftSse();
			}
		}) as never,
		{ pageFetcher }
	);
	assert.equal(midTtlRes.status, 200);
	assert.equal(tokenRefreshCount, 1);
	assert.deepEqual(seenAuthHeaders, ['Bearer stale-mid-ttl-token', 'Bearer rotated-fresh-token']);
	assert.equal((await midTtlRes.json()).recipe.title, 'Braised White Beans');

	// 5. Host AI default-off FLAVORITHM_HOST_AI_SHARED gate and sharedHost credential retention on 401 -> 503 host_ai_unavailable.
	const hostAdmin = await backend.registerUser(
		'Host Boundary Admin',
		'host-boundary-admin@example.test',
		'a strong host boundary admin password'
	);
	const member = await backend.registerUser(
		'Host Boundary Member',
		'host-boundary-member@example.test',
		'a strong host boundary member password'
	);
	const prevHostAdmin = process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	const prevHostShared = process.env.FLAVORITHM_HOST_AI_SHARED;
	try {
		process.env.FLAVORITHM_HOST_ADMIN_USER_ID = hostAdmin.user.id;
		delete process.env.FLAVORITHM_HOST_AI_SHARED;
		const hostGrant = storage.saveChatGPTAccount({
			userId: hostAdmin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'host-boundary-subject',
			email: 'host-boundary-admin@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'host-initial-token',
				refreshToken: 'host-refresh-token',
				idToken: 'host-id-token',
				codexAccountId: 'acct-host-boundary'
			},
			expiresAt: Date.now() + 3600_000,
			earliestRefreshAt: 0
		});
		host.configureHostAI(hostAdmin.user.id, hostGrant.id, 'gpt-5-codex');

		// Default-off FLAVORITHM_HOST_AI_SHARED denies non-admin fallback.
		const unsharedMemberRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.156',
				user: member.user,
				body: { url: 'https://recipes.example.com/unstructured' }
			}) as never,
			{ pageFetcher }
		);
		assert.equal(unsharedMemberRes.status, 422);
		assert.equal((await unsharedMemberRes.json()).code, 'ai_connection_required');

		// When shared, persistent upstream 401 returns 503 host_ai_unavailable without wiping Host AI credentials.
		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
		t.mock.method(globalThis, 'fetch', async () =>
			Response.json({
				access_token: 'host-rotated-token',
				refresh_token: 'host-rotated-refresh',
				expires_in: 3600
			})
		);
		const shared401Res = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.157',
				user: member.user,
				body: { url: 'https://recipes.example.com/unstructured' },
				fetcher: async () =>
					Response.json({ error: { message: 'Upstream proxy 401' } }, { status: 401 })
			}) as never,
			{ pageFetcher }
		);
		assert.equal(shared401Res.status, 503);
		assert.equal((await shared401Res.json()).code, 'host_ai_unavailable');
		assert.ok(host.getHostAI(), 'non-terminal upstream 401 must not wipe Host AI credentials');
	} finally {
		host.configureHostAI(hostAdmin.user.id);
		if (prevHostAdmin === undefined) delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		else process.env.FLAVORITHM_HOST_ADMIN_USER_ID = prevHostAdmin;
		if (prevHostShared === undefined) delete process.env.FLAVORITHM_HOST_AI_SHARED;
		else process.env.FLAVORITHM_HOST_AI_SHARED = prevHostShared;
	}

	// 6. Aborted request signal returns 499 request_cancelled.
	const abortController = new AbortController();
	abortController.abort();
	const cancelledRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.158',
			user: aiBoundaryUser.user,
			body: { url: 'https://recipes.example.com/structured' },
			signal: abortController.signal
		}) as never,
		{ pageFetcher }
	);
	assert.equal(cancelledRes.status, 499);
	assert.equal((await cancelledRes.json()).code, 'request_cancelled');
});

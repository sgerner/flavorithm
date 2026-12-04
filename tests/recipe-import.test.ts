import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState } from '../src/lib/data.ts';
import { evaluateRecipeConflicts, rankPantryRecipes } from '../src/lib/discovery.ts';
import { buildShoppingList } from '../src/lib/domain.ts';
import { sanitizeKitchenState } from '../src/lib/guest-storage.ts';
import {
	completeMeal,
	completeRecipe,
	normalizeName,
	recipeForEdit,
	upsertRecipe
} from '../src/lib/kitchen-workflows.ts';
import {
	createDraftBaseline,
	shouldOpenDraftNutrition,
	validateRecipeDraft
} from '../src/lib/recipe-draft.ts';
import {
	buildStructuredRecipeDraft,
	extractRecipeUrlFromText,
	isStandaloneRecipeUrl,
	parseRecipeIngredientLine,
	parseRecipeServings,
	stripDuplicateRecipeTitles
} from '../src/lib/recipe-scraper.ts';
import {
	AIRequestError,
	fetchCaptureRecipePage,
	importRecipeFromUrl,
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
		signal: options.signal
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

test('isStandaloneRecipeUrl and extractRecipeUrlFromText scan tokens linearly for share strings, wrappers, and multi-link inputs', () => {
	assert.equal(isStandaloneRecipeUrl('https://www.seriouseats.com/lemon-pasta-recipe'), true);
	assert.equal(isStandaloneRecipeUrl('  https://example.com/recipes/soup?print=1  '), true);
	assert.equal(isStandaloneRecipeUrl('Make soup from https://example.com/recipes/soup'), false);
	assert.equal(isStandaloneRecipeUrl('https://example.com/one\nhttps://example.com/two'), false);
	assert.equal(isStandaloneRecipeUrl('2 cups flour\n1 tsp salt'), false);

	assert.deepEqual(
		extractRecipeUrlFromText(
			'Crispy Smashed Potatoes https://recipes.example.com/smashed-potatoes'
		),
		{
			url: 'https://recipes.example.com/smashed-potatoes',
			urlCount: 1,
			notes: 'Crispy Smashed Potatoes',
			hasUnsupportedScheme: false
		}
	);
	assert.deepEqual(
		extractRecipeUrlFromText(
			'Dinner tonight: [Lemon Pasta](https://recipes.example.com/lemon-pasta?utm=1). Halve the salt!'
		),
		{
			url: 'https://recipes.example.com/lemon-pasta?utm=1',
			urlCount: 1,
			notes: 'Dinner tonight: Lemon Pasta\nHalve the salt!',
			hasUnsupportedScheme: false
		}
	);
	assert.deepEqual(extractRecipeUrlFromText('https://example.com/a and https://example.com/b'), {
		url: null,
		urlCount: 2,
		notes: 'https://example.com/a and https://example.com/b',
		hasUnsupportedScheme: false
	});
	assert.deepEqual(extractRecipeUrlFromText('ftp://invalid.example/recipe'), {
		url: null,
		urlCount: 0,
		notes: 'ftp://invalid.example/recipe',
		hasUnsupportedScheme: true
	});

	assert.deepEqual(
		stripDuplicateRecipeTitles('Crispy Smashed Potatoes\nHalve the salt', [
			'Crispy Smashed Potatoes | Serious Eats'
		]),
		['Halve the salt']
	);
	assert.deepEqual(
		stripDuplicateRecipeTitles('Crispy Smashed Potatoes - Example Kitchen', [
			'Crispy Smashed Potatoes'
		]),
		[]
	);

	const pathological = `${'word '.repeat(5_000)} ${'a'.repeat(50_000)} https://recipes.example.com/fast`;
	const start = performance.now();
	const extracted = extractRecipeUrlFromText(pathological);
	const malformedSpam = `${'http://'.repeat(4_000)} https://recipes.example.com/fast`;
	const malformedResult = extractRecipeUrlFromText(malformedSpam);
	assert.ok(performance.now() - start < 200, 'expected linear-time URL token scan');
	assert.equal(extracted.url, 'https://recipes.example.com/fast');
	assert.equal(extracted.urlCount, 1);
	assert.equal(malformedResult.urlCount, 2);
	assert.equal(malformedResult.url, null);
});

test('parseRecipeIngredientLine produces positive quantities, canonical units, and shopping-compatible names', () => {
	const cases = [
		{
			line: '1½ cups all-purpose flour, sifted',
			expected: { quantity: 1.5, unit: 'cup', name: 'all-purpose flour', note: 'sifted' },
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
			expected: { quantity: 400, unit: 'g', name: 'chopped tomatoes', note: 'drained' },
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
			expected: {
				quantity: 1,
				unit: 'can',
				name: 'chickpeas',
				note: '15-ounce, drained and rinsed'
			},
			inferred: false
		},
		{
			line: '1 15-ounce can black beans',
			expected: { quantity: 1, unit: 'can', name: 'black beans', note: '15-ounce' },
			inferred: false
		},
		{
			line: '1 (14 oz) firm tofu, cubed',
			expected: { quantity: 14, unit: 'oz', name: 'firm tofu', note: 'cubed' },
			inferred: false
		},
		{
			line: '3 large cloves garlic, finely minced',
			expected: { quantity: 3, unit: 'clove', name: 'garlic', note: 'finely minced' },
			inferred: false
		},
		{
			line: '1 medium head cauliflower',
			expected: { quantity: 1, unit: 'head', name: 'cauliflower' },
			inferred: false
		},
		{
			line: '2-3 carrots, peeled',
			expected: { quantity: 2, unit: 'each', name: 'carrots', note: 'peeled' },
			inferred: true
		},
		{
			line: 'Kosher salt, to taste',
			expected: { quantity: 1, unit: 'pinch', name: 'Kosher salt', note: 'to taste' },
			inferred: true
		},
		{
			line: 'Fresh basil leaves',
			expected: { quantity: 1, unit: 'each', name: 'Fresh basil leaves' },
			inferred: true
		},
		{
			line: '1/2 cup buttermilk (or whole milk + 1 tsp lemon juice)',
			expected: {
				quantity: 0.5,
				unit: 'cup',
				name: 'buttermilk',
				note: 'or whole milk + 1 tsp lemon juice'
			},
			inferred: false
		},
		{
			line: '2 tbsp unsalted butter, softened, or coconut oil',
			expected: {
				quantity: 2,
				unit: 'tbsp',
				name: 'unsalted butter',
				note: 'softened, or coconut oil'
			},
			inferred: false
		},
		{
			line: '1 lb boneless, skinless chicken breasts, cut into bite-sized pieces',
			expected: {
				quantity: 1,
				unit: 'lb',
				name: 'boneless, skinless chicken breasts',
				note: 'cut into bite-sized pieces'
			},
			inferred: false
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
	assert.deepEqual(result.recipe.stepSections, ['Simmer', 'Simmer']);
	assert.deepEqual(result.recipe.ingredients, [
		{ name: 'olive oil', quantity: 2, unit: 'tbsp', section: 'For the soup' },
		{ name: 'dry orzo', quantity: 1.5, unit: 'cup', section: 'For the soup' },
		{ name: 'vegetable broth', quantity: 6, unit: 'cup', section: 'For the soup' },
		{ name: 'lemons', quantity: 2, unit: 'each', section: 'For the soup' },
		{ name: 'Sea salt', quantity: 1, unit: 'pinch', note: 'to taste', section: 'For the soup' }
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

test('importRecipeFromUrl resolves explicit slice counts, treats complete macros on ambiguous yields as unresolved and stale, strips colon headers, and flags partial or zero nutrition stale', async () => {
	assert.deepEqual(parseRecipeServings('1 loaf, 12 slices'), { servings: 12, inferred: false });
	assert.deepEqual(parseRecipeServings('1 loaf (12 slices)'), { servings: 12, inferred: false });
	assert.deepEqual(parseRecipeServings('1 loaf'), { servings: 4, inferred: true });
	assert.deepEqual(parseRecipeServings('2 cups'), { servings: 4, inferred: true });
	assert.deepEqual(parseRecipeServings('500 g'), { servings: 4, inferred: true });
	assert.deepEqual(parseRecipeServings('4'), { servings: 4, inferred: false });
	assert.deepEqual(parseRecipeServings('4-6'), { servings: 4, inferred: false });

	const zeroMacros = {
		calories: 0,
		fat: 0,
		saturatedFat: 0,
		sodium: 0,
		carbs: 0,
		fiber: 0,
		sugar: 0,
		protein: 0
	};

	const loafSlicesHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Lemon Poppy Seed Loaf',
		recipeYield: ['1 loaf', '12 slices'],
		totalTime: 'PT55M',
		recipeIngredient: [
			'Batter:',
			'2 cups all-purpose flour',
			'1 tbsp poppy seeds',
			'Glaze:',
			'1 cup powdered sugar',
			'2 tbsp lemon juice'
		],
		recipeInstructions: ['Mix batter and bake.', 'Whisk glaze and spoon over cooled loaf.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 slice',
			calories: '210 kcal',
			fatContent: '6 g',
			saturatedFatContent: '3.5 g',
			sodiumContent: '165 mg',
			carbohydrateContent: '36 g',
			fiberContent: '1 g',
			sugarContent: '19 g',
			proteinContent: '3 g'
		}
	});

	const loafSlicesResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/lemon-loaf' },
		async () =>
			new Response(loafSlicesHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(loafSlicesResult.recipe.servings, 12);
	assert.deepEqual(loafSlicesResult.recipe.nutrition, {
		calories: 210,
		fat: 6,
		saturatedFat: 3.5,
		sodium: 165,
		carbs: 36,
		fiber: 1,
		sugar: 19,
		protein: 3
	});
	assert.equal(loafSlicesResult.recipe.nutritionStale, undefined);
	assert.equal(
		shouldOpenDraftNutrition(loafSlicesResult.recipe, createDraftBaseline(loafSlicesResult.recipe)),
		false
	);
	assert.deepEqual(loafSlicesResult.recipe.ingredients, [
		{ name: 'all-purpose flour', quantity: 2, unit: 'cup', section: 'Batter' },
		{ name: 'poppy seeds', quantity: 1, unit: 'tbsp', section: 'Batter' },
		{ name: 'powdered sugar', quantity: 1, unit: 'cup', section: 'Glaze' },
		{ name: 'lemon juice', quantity: 2, unit: 'tbsp', section: 'Glaze' }
	]);

	for (const ambiguousCase of [
		{ recipeYield: '1 loaf', servingSize: undefined },
		{ recipeYield: '1 loaf', servingSize: '1 serving' },
		{ recipeYield: '2 cups', servingSize: '1 serving' },
		{ recipeYield: '4 servings', servingSize: '1 serving (1 loaf)' }
	]) {
		const ambiguousCompleteMacrosHtml = structuredPageHtml({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'High-Protein Cottage Cheese Bread',
			recipeYield: ambiguousCase.recipeYield,
			totalTime: 'PT45M',
			recipeIngredient: ['2 cups oat flour', '1 cup cottage cheese'],
			recipeInstructions: ['Blend and bake until golden.'],
			nutrition: {
				'@type': 'NutritionInformation',
				...(ambiguousCase.servingSize ? { servingSize: ambiguousCase.servingSize } : {}),
				calories: '420 kcal',
				fatContent: '12 g',
				saturatedFatContent: '4 g',
				sodiumContent: '390 mg',
				carbohydrateContent: '48 g',
				fiberContent: '3 g',
				sugarContent: '14 g',
				proteinContent: '28 g'
			}
		});

		const ambiguousResult = await importRecipeFromUrl(
			{ url: 'https://recipes.example.com/protein-bread' },
			async () =>
				new Response(ambiguousCompleteMacrosHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		);
		assert.equal(ambiguousResult.recipe.servings, 4, JSON.stringify(ambiguousCase));
		assert.deepEqual(ambiguousResult.recipe.nutrition, zeroMacros, JSON.stringify(ambiguousCase));
		assert.equal(ambiguousResult.recipe.nutritionStale, true, JSON.stringify(ambiguousCase));
		assert.equal(
			shouldOpenDraftNutrition(ambiguousResult.recipe, createDraftBaseline(ambiguousResult.recipe)),
			true,
			JSON.stringify(ambiguousCase)
		);
		assert.ok(
			ambiguousResult.assumptions.some((note) => /Skipped page nutrition/i.test(note)),
			`expected skipped nutrition note for ${JSON.stringify(ambiguousCase)}`
		);
	}

	const directAmbiguousStructured = buildStructuredRecipeDraft(
		{
			title: 'Container-Only Banana Loaf',
			description: '',
			image: '',
			yield: '1 loaf',
			time: 55,
			ingredients: ['2 cups flour', '3 bananas'],
			steps: ['Mix and bake.'],
			nutrition: {
				calories: 420,
				fat: 12,
				saturatedFat: 4,
				sodium: 390,
				carbs: 48,
				fiber: 3,
				sugar: 14,
				protein: 28
			}
		},
		'https://recipes.example.com/banana-loaf'
	);
	assert.equal(directAmbiguousStructured.recipe.servings, 4);
	assert.deepEqual(directAmbiguousStructured.recipe.nutrition, zeroMacros);
	assert.equal(directAmbiguousStructured.recipe.nutritionStale, true);
	assert.ok(
		directAmbiguousStructured.assumptions.some((note) =>
			/Servings were not listed.*defaulted to 4/i.test(note)
		)
	);
	assert.ok(
		directAmbiguousStructured.assumptions.some((note) => /Skipped page nutrition/i.test(note))
	);

	const explicitPartialMacrosHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Cottage Cheese Pancakes',
		recipeYield: '4 servings',
		totalTime: 'PT20M',
		recipeIngredient: ['1 cup oats', '1 cup cottage cheese'],
		recipeInstructions: ['Blend and cook on a hot griddle.'],
		nutrition: {
			'@type': 'NutritionInformation',
			calories: '195 kcal',
			proteinContent: '28 g'
		}
	});

	const partialResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/protein-pancakes' },
		async () =>
			new Response(explicitPartialMacrosHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(partialResult.recipe.servings, 4);
	assert.equal(partialResult.recipe.nutrition.calories, 195);
	assert.equal(partialResult.recipe.nutrition.protein, 28);
	assert.equal(partialResult.recipe.nutrition.fat, 0);
	assert.equal(partialResult.recipe.nutritionStale, true);
	assert.ok(
		partialResult.assumptions.some((note) => /Some nutrition fields were not listed/i.test(note))
	);

	const allHeadersDraft = buildStructuredRecipeDraft(
		{
			title: 'Header Fallback Check',
			description: '',
			image: '',
			yield: '4',
			time: 15,
			ingredients: ['Batter:', 'Glaze:'],
			steps: ['Combine and serve.']
		},
		'https://recipes.example.com/header-fallback'
	);
	assert.equal(allHeadersDraft.recipe.servings, 4);
	assert.deepEqual(
		allHeadersDraft.recipe.ingredients.map((item) => item.name),
		['Batter', 'Glaze']
	);

	const unstructuredHtml =
		'<!doctype html><html><body><article><h1>Quick Broth</h1><p>Simmer kombu and bonito flakes in 4 cups water.</p></article></body></html>';
	const zeroFallback = await importRecipeFromUrl(
		{
			url: 'https://recipes.example.com/quick-broth',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-zero-test',
				fetcher: async () =>
					Response.json({
						choices: [
							{
								message: {
									content: JSON.stringify({
										title: 'Quick Broth',
										description: '',
										image: '',
										time: 10,
										servings: 4,
										difficulty: 'Easy',
										cuisine: 'Japanese',
										tags: ['Soup'],
										ingredients: [{ name: 'water', quantity: 4, unit: 'cup' }],
										steps: ['Simmer gently for 10 minutes.'],
										nutrition: {
											calories: 0,
											fat: 0,
											saturatedFat: 0,
											sodium: 0,
											carbs: 0,
											fiber: 0,
											sugar: 0,
											protein: 0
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
	assert.equal(zeroFallback.recipe.nutritionStale, true);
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

test('importing colon headings and HowToSection instructions sets sections without bogus Frosting rows and matches pantry stock', async () => {
	const cinnamonRollsHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Sunday Cinnamon Rolls',
		description: 'Soft brioche rolls with brown-sugar cinnamon swirl and cream cheese frosting.',
		recipeYield: '12 rolls',
		totalTime: 'PT2H',
		recipeIngredient: [
			'For the dough:',
			'3½ cups all-purpose flour, sifted',
			'1/4 cup unsalted butter, softened',
			'For the filling:',
			'3/4 cup brown sugar, packed',
			'2 tbsp ground cinnamon',
			'Frosting:',
			'4 oz cream cheese (at room temperature)',
			'1 cup powdered sugar, sifted'
		],
		recipeInstructions: [
			{
				'@type': 'HowToSection',
				name: 'Make the dough:',
				itemListElement: [
					{ '@type': 'HowToStep', text: 'Knead flour and butter into a smooth dough.' },
					{ '@type': 'HowToStep', text: 'Let rise until doubled.' }
				]
			},
			{
				'@type': 'HowToSection',
				name: 'Fill and bake',
				itemListElement: [{ '@type': 'HowToStep', text: 'Roll out, spread filling, and bake.' }]
			},
			{
				'@type': 'HowToSection',
				name: 'Frosting',
				itemListElement: [{ '@type': 'HowToStep', text: 'Beat cream cheese frosting and spread.' }]
			}
		]
	});

	const imported = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/sunday-cinnamon-rolls' },
		async () =>
			new Response(cinnamonRollsHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);

	assert.equal(
		imported.recipe.ingredients.some((item) => /frosting|dough|filling/i.test(item.name)),
		false,
		'colon section headings must not create bogus ingredient rows'
	);
	assert.deepEqual(imported.recipe.ingredients, [
		{
			name: 'all-purpose flour',
			quantity: 3.5,
			unit: 'cup',
			note: 'sifted',
			section: 'For the dough'
		},
		{
			name: 'unsalted butter',
			quantity: 0.25,
			unit: 'cup',
			note: 'softened',
			section: 'For the dough'
		},
		{
			name: 'brown sugar',
			quantity: 0.75,
			unit: 'cup',
			note: 'packed',
			section: 'For the filling'
		},
		{ name: 'ground cinnamon', quantity: 2, unit: 'tbsp', section: 'For the filling' },
		{
			name: 'cream cheese',
			quantity: 4,
			unit: 'oz',
			note: 'at room temperature',
			section: 'Frosting'
		},
		{
			name: 'powdered sugar',
			quantity: 1,
			unit: 'cup',
			note: 'sifted',
			section: 'Frosting'
		}
	]);
	assert.deepEqual(imported.recipe.stepSections, [
		'Make the dough',
		'Make the dough',
		'Fill and bake',
		'Frosting'
	]);

	// Pantry ranking, shopping generation, and meal deductions match clean names despite notes and sections
	const beanChili = buildStructuredRecipeDraft(
		{
			title: 'Weeknight Black Bean Chili',
			description: 'Hearty pantry chili.',
			image: '',
			yield: '4 servings',
			time: 30,
			ingredients: [
				'For the base:',
				'1 15-ounce can black beans, drained and rinsed',
				'2 tbsp olive oil (or avocado oil)',
				'For the finish:',
				'1 lime, cut into wedges'
			],
			steps: ['Simmer beans with spices.', 'Serve with lime wedges.'],
			stepSections: ['Simmer', 'Serve']
		},
		'https://recipes.example.com/black-bean-chili'
	).recipe;

	assert.deepEqual(beanChili.ingredients[0], {
		name: 'black beans',
		quantity: 1,
		unit: 'can',
		note: '15-ounce, drained and rinsed',
		section: 'For the base'
	});

	const kitchen = createNewUserState();
	kitchen.recipes = [{ ...beanChili, saved: true }];
	kitchen.pantry = [
		{ id: 'p-beans', name: 'Black Beans', quantity: 2, unit: 'can', category: 'Pantry' },
		{ id: 'p-oil', name: 'Olive Oil', quantity: 4, unit: 'tbsp', category: 'Pantry' }
	];
	kitchen.meals = [
		{ id: 'm-chili', date: '2026-11-24', slot: 'Dinner', recipeId: beanChili.id, servings: 4 }
	];

	const ranked = rankPantryRecipes(kitchen.recipes, kitchen.pantry, kitchen.preferences);
	assert.equal(ranked.length, 1);
	assert.equal(ranked[0]?.id, beanChili.id);

	const shopping = buildShoppingList(
		kitchen.recipes,
		kitchen.pantry,
		kitchen.meals,
		new Date('2026-11-24T12:00:00Z')
	);
	assert.deepEqual(
		shopping.map((item) => ({ name: item.name, quantity: item.quantity, unit: item.unit })),
		[{ name: 'lime', quantity: 1, unit: 'each' }]
	);

	// #160 culinary unit preservation: bulk gallon stock never upscales tbsp demand on noted/sectioned ingredients
	const culinaryShortage = buildShoppingList(
		kitchen.recipes,
		[{ id: 'p-oil-gal', name: 'Olive Oil', quantity: 0.00390625, unit: 'gal', category: 'Pantry' }],
		kitchen.meals,
		new Date('2026-11-24T12:00:00Z')
	);
	assert.deepEqual(
		culinaryShortage.map((item) => ({ name: item.name, quantity: item.quantity, unit: item.unit })),
		[
			{ name: 'black beans', quantity: 1, unit: 'can' },
			{ name: 'lime', quantity: 1, unit: 'each' },
			{ name: 'olive oil', quantity: 1, unit: 'tbsp' }
		]
	);

	// Explicit deduction contract: deductPantry: false leaves pantry stock unchanged
	const completedOptOut = completeMeal(
		kitchen,
		'm-chili',
		{ deductPantry: false, leftoverServings: 0 },
		new Date('2026-11-24T18:30:00Z')
	);
	assert.equal(completedOptOut.pantry.find((item) => item.id === 'p-beans')?.quantity, 2);
	assert.equal(completedOptOut.pantry.find((item) => item.id === 'p-oil')?.quantity, 4);

	const completed = completeMeal(
		kitchen,
		'm-chili',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-11-24T18:30:00Z')
	);
	assert.equal(completed.pantry.find((item) => item.id === 'p-beans')?.quantity, 1);
	assert.equal(completed.pantry.find((item) => item.id === 'p-oil')?.quantity, 2);

	// Linear-time scanning safety check on pathological inputs
	const adversarial = `1 cup flour${', finely sifted'.repeat(400)} (${'or substitute '.repeat(200)})`;
	const start = performance.now();
	const parsedAdversarial = parseRecipeIngredientLine(adversarial);
	const elapsedMs = performance.now() - start;
	assert.ok(elapsedMs < 100, `expected linear-time parse (<100ms), took ${elapsedMs}ms`);
	assert.equal(parsedAdversarial.ingredient.name, 'flour');
	assert.ok((parsedAdversarial.ingredient.note?.length ?? 0) <= 200);

	// #204 unified structured import lookup: HTML5 Microdata recipes extract colon headings, notes, and HowToSection stepSections without AI
	const microdataSectionedHtml = `<!doctype html>
<html>
  <head><title>Microdata Black Bean Enchiladas</title></head>
  <body>
    <article itemscope itemtype="https://schema.org/Recipe">
      <h1 itemprop="name">Microdata Black Bean Enchiladas</h1>
      <meta itemprop="description" content="Layered enchiladas with homemade sauce.">
      <meta itemprop="recipeYield" content="4 servings">
      <time itemprop="totalTime" datetime="PT40M">40 mins</time>
      <ul>
        <li itemprop="recipeIngredient">For the filling:</li>
        <li itemprop="recipeIngredient">1 (15-ounce) can black beans, drained and rinsed</li>
        <li itemprop="recipeIngredient">For the sauce:</li>
        <li itemprop="recipeIngredient">2 tbsp olive oil, or butter</li>
      </ul>
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToSection">
        <meta itemprop="name" content="Simmer sauce:">
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <p itemprop="text">Warm oil with spices.</p>
        </div>
      </div>
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToSection">
        <meta itemprop="name" content="Bake">
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <p itemprop="text">Roll enchiladas and bake until bubbling.</p>
        </div>
      </div>
    </article>
  </body>
</html>`;
	const microdataImported = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/microdata-enchiladas' },
		async () =>
			new Response(microdataSectionedHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.deepEqual(microdataImported.recipe.ingredients, [
		{
			name: 'black beans',
			quantity: 1,
			unit: 'can',
			note: '15-ounce, drained and rinsed',
			section: 'For the filling'
		},
		{
			name: 'olive oil',
			quantity: 2,
			unit: 'tbsp',
			note: 'or butter',
			section: 'For the sauce'
		}
	]);
	assert.deepEqual(microdataImported.recipe.stepSections, ['Simmer sauce', 'Bake']);
});

test('editing, saving, reloading from SQLite, and cooking a noted recipe preserves matching keys and pantry deductions', async () => {
	const now = new Date('2026-12-04T18:30:00Z');
	const owner = await backend.registerUser(
		'Noted Cook Roundtrip',
		'noted-cook-roundtrip@example.test',
		'a strong noted cook roundtrip password'
	);

	const unnotedRecipe = {
		id: 'chickpea-skillet-roundtrip',
		title: 'Smoky Chickpea Skillet',
		description: 'Pantry skillet with chickpeas, garlic, and olive oil.',
		image: '',
		time: 25,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Mediterranean',
		tags: ['Dinner', 'Vegan'],
		ingredients: [
			{ name: 'chickpeas', quantity: 2, unit: 'can' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' },
			{ name: 'garlic', quantity: 3, unit: 'clove' },
			{ name: 'lemon', quantity: 1, unit: 'each' }
		],
		steps: ['Warm olive oil and garlic.', 'Simmer chickpeas and finish with lemon.'],
		nutrition: {
			calories: 320,
			fat: 11,
			saturatedFat: 1.5,
			sodium: 410,
			carbs: 42,
			fiber: 10,
			sugar: 4,
			protein: 13
		},
		provenance: 'manual' as const,
		saved: true
	};

	const baseKitchen = createNewUserState();
	baseKitchen.preferences = {
		...baseKitchen.preferences,
		diet: 'vegan',
		allergies: 'milk, peanuts'
	};
	baseKitchen.pantry = [
		{ id: 'lot-chickpeas', name: 'Chickpeas', quantity: 3, unit: 'can', category: 'Canned goods' },
		{ id: 'lot-oil', name: 'Olive Oil', quantity: 6, unit: 'tbsp', category: 'Pantry' },
		{ id: 'lot-garlic', name: 'Garlic', quantity: 5, unit: 'clove', category: 'Produce' }
	];
	baseKitchen.recipes = [structuredClone(unnotedRecipe)];
	baseKitchen.meals = [
		{
			id: 'meal-skillet',
			date: '2026-12-04',
			slot: 'Dinner',
			recipeId: unnotedRecipe.id,
			servings: 2
		}
	];

	// Record un-noted baseline matching, conflict report, shopping list, and cook deductions
	const baselineRanked = rankPantryRecipes(
		baseKitchen.recipes,
		baseKitchen.pantry,
		baseKitchen.preferences,
		undefined,
		now
	).map((r) => r.id);
	const baselineConflicts = evaluateRecipeConflicts(unnotedRecipe, baseKitchen.preferences);
	assert.equal(baselineConflicts.hasConflict, false);
	const baselineShopping = buildShoppingList(
		baseKitchen.recipes,
		baseKitchen.pantry,
		baseKitchen.meals,
		now
	);
	const baselineDirectCook = completeRecipe(
		structuredClone(baseKitchen),
		unnotedRecipe.id,
		{ servings: 2, deductPantry: true, createId: () => 'direct-cook-meal' },
		now
	);
	const baselineMealCook = completeMeal(
		structuredClone(baseKitchen),
		'meal-skillet',
		{ deductPantry: true, leftoverServings: 1 },
		now
	);

	// 1. Persist initial un-noted state, open for edit, add prep notes & sections, validate, and save to SQLite
	const initialEtag = backend.getStateEtag(owner.user);
	const initialSave = backend.saveStateWithEtag(owner.user, baseKitchen, {
		ifMatch: initialEtag,
		ifNoneMatch: initialEtag ? null : '*'
	});
	const loadedBeforeEdit = backend.getState(owner.user)!;
	const draftToEdit = recipeForEdit(loadedBeforeEdit, unnotedRecipe.id)!;
	draftToEdit.ingredients[0].note = '  15-ounce, drained and rinsed  ';
	draftToEdit.ingredients[0].section = '  For the skillet  ';
	// Include dairy/allergen words inside prep/substitution notes while keeping canonical ingredient.name clean
	draftToEdit.ingredients[1].note = '  extra-virgin, or butter / peanut oil  ';
	draftToEdit.ingredients[1].section = '  For the skillet  ';
	draftToEdit.ingredients[2].note = '  finely minced  ';
	draftToEdit.ingredients[3].note = '  cut into wedges, for serving  ';
	draftToEdit.ingredients[3].section = '  For serving  ';
	draftToEdit.stepSections = ['  Aromatics  ', '  Simmer & serve  '];

	const validatedDraft = validateRecipeDraft(draftToEdit, {
		baseline: createDraftBaseline(loadedBeforeEdit.recipes[0])
	});
	assert.equal(validatedDraft.ok, true);
	if (!validatedDraft.ok) return;
	assert.equal(validatedDraft.recipe.nutritionStale, false);

	const afterEditSave = upsertRecipe(loadedBeforeEdit, validatedDraft.recipe, now);
	const saveResult = backend.saveStateWithEtag(owner.user, afterEditSave, {
		ifMatch: initialSave.etag,
		ifNoneMatch: null
	});
	assert.notEqual(saveResult.etag, initialSave.etag);

	// 2. Reload from SQLite (and verify guest-storage sanitization parity)
	const reloaded = backend.getState(owner.user)!;
	const guestReloaded = sanitizeKitchenState(JSON.parse(JSON.stringify(reloaded)));
	const savedRecipe = reloaded.recipes.find((r) => r.id === unnotedRecipe.id)!;
	assert.deepEqual(guestReloaded.recipes[0], savedRecipe);
	assert.deepEqual(savedRecipe.ingredients, [
		{
			name: 'chickpeas',
			quantity: 2,
			unit: 'can',
			note: '15-ounce, drained and rinsed',
			section: 'For the skillet'
		},
		{
			name: 'olive oil',
			quantity: 2,
			unit: 'tbsp',
			note: 'extra-virgin, or butter / peanut oil',
			section: 'For the skillet'
		},
		{ name: 'garlic', quantity: 3, unit: 'clove', note: 'finely minced' },
		{
			name: 'lemon',
			quantity: 1,
			unit: 'each',
			note: 'cut into wedges, for serving',
			section: 'For serving'
		}
	]);
	assert.deepEqual(savedRecipe.stepSections, ['Aromatics', 'Simmer & serve']);

	// 3. Preparation notes stay out of matching keys across normalizeName, discovery, conflicts, and shopping
	for (let i = 0; i < savedRecipe.ingredients.length; i++) {
		assert.equal(
			normalizeName(savedRecipe.ingredients[i].name),
			normalizeName(unnotedRecipe.ingredients[i].name)
		);
	}
	assert.deepEqual(
		rankPantryRecipes(reloaded.recipes, reloaded.pantry, reloaded.preferences, undefined, now).map(
			(r) => r.id
		),
		baselineRanked
	);
	assert.deepEqual(evaluateRecipeConflicts(savedRecipe, reloaded.preferences), baselineConflicts);
	assert.deepEqual(
		buildShoppingList(reloaded.recipes, reloaded.pantry, reloaded.meals, now),
		baselineShopping
	);

	// 4. Direct cook (#84 completeRecipe) and scheduled cook (completeMeal) keep exact identical deductions
	const directOptOut = completeRecipe(
		structuredClone(reloaded),
		savedRecipe.id,
		{ servings: 2, deductPantry: false, createId: () => 'direct-optout' },
		now
	);
	assert.deepEqual(directOptOut.pantry, reloaded.pantry);

	const notedDirectCook = completeRecipe(
		structuredClone(reloaded),
		savedRecipe.id,
		{ servings: 2, deductPantry: true, createId: () => 'direct-cook-meal' },
		now
	);
	assert.deepEqual(notedDirectCook.pantry, baselineDirectCook.pantry);
	assert.equal(notedDirectCook.pantry.find((p) => p.id === 'lot-chickpeas')?.quantity, 2);
	assert.equal(notedDirectCook.pantry.find((p) => p.id === 'lot-oil')?.quantity, 5);
	assert.equal(notedDirectCook.pantry.find((p) => p.id === 'lot-garlic')?.quantity, 3.5);

	const notedMealCook = completeMeal(
		structuredClone(reloaded),
		'meal-skillet',
		{ deductPantry: true, leftoverServings: 1 },
		now
	);
	assert.deepEqual(notedMealCook.pantry, baselineMealCook.pantry);
	assert.deepEqual(notedMealCook.meals, baselineMealCook.meals);
});

test('importRecipeFromUrl and POST /api/recipe-import handle share strings, preserve notes on structured pages, and forward notes on unstructured AI fallback', async () => {
	const structuredHtml = `<!doctype html>
<html>
  <head>
    <title>Crispy Smashed Potatoes | Example Kitchen</title>
    <script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Crispy Smashed Potatoes',
			description: 'Golden oven-roasted smashed potatoes.',
			image: 'https://images.example.com/potatoes.jpg',
			recipeYield: '4 servings',
			totalTime: 'PT45M',
			nutrition: {
				'@type': 'NutritionInformation',
				calories: '280 kcal',
				fatContent: '10 g',
				saturatedFatContent: '1.5 g',
				sodiumContent: '420 mg',
				carbohydrateContent: '40 g',
				fiberContent: '4 g',
				sugarContent: '2 g',
				proteinContent: '5 g'
			},
			recipeIngredient: ['1.5 lbs baby potatoes', '2 tbsp olive oil', '1 tsp sea salt'],
			recipeInstructions: ['Boil potatoes.', 'Smash and roast until crisp.']
		})}</script>
  </head>
  <body><h1>Crispy Smashed Potatoes</h1></body>
</html>`;

	let structuredFetches = 0;
	const shareMember = await backend.registerUser(
		'Share String Cook',
		'share-string-cook@example.test',
		'a strong share string cook password'
	);

	// 1. Share string with duplicate title + personal note imports deterministically without AI and records only remaining note.
	const shareResponse = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.40',
			user: shareMember.user,
			body: {
				url: 'Crispy Smashed Potatoes https://recipes.example.com/smashed-potatoes',
				notes: 'Crispy Smashed Potatoes | Example Kitchen\nHalve the salt and add rosemary.'
			}
		}) as never,
		{
			pageFetcher: async (url) => {
				structuredFetches += 1;
				assert.equal(url, 'https://recipes.example.com/smashed-potatoes');
				return new Response(structuredHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				});
			}
		}
	);
	assert.equal(shareResponse.status, 200);
	assert.equal(structuredFetches, 1);
	const sharePayload = await shareResponse.json();
	assert.equal(sharePayload.recipe.title, 'Crispy Smashed Potatoes');
	assert.equal(sharePayload.recipe.provenance, 'web-import');
	assert.equal(sharePayload.recipe.source, 'https://recipes.example.com/smashed-potatoes');
	assert.ok(
		sharePayload.assumptions.some((note: string) => /Halve the salt and add rosemary/i.test(note)),
		`expected user note in assumptions, got: ${JSON.stringify(sharePayload.assumptions)}`
	);
	assert.equal(
		sharePayload.assumptions.some((note: string) => /Example Kitchen/i.test(note)),
		false
	);
	assert.equal(
		sharePayload.assumptions.some((note: string) => /not fetched/i.test(note)),
		false
	);

	// 2. Unstructured URL with accompanying notes forwards notes into buildCapturePrompt.
	const unstructuredHtml = `<!doctype html>
<html>
  <head><title>Weeknight Garlic Noodles - Food Blog</title></head>
  <body><article><h1>Weeknight Garlic Noodles</h1><p>Boil 8 oz noodles and toss with garlic butter.</p></article></body>
</html>`;
	let observedAiPrompt = '';
	let unstructuredFetches = 0;
	const unstructuredNotesResponse = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.41',
			user: shareMember.user,
			body: {
				url: 'https://blog.example.com/garlic-noodles',
				notes: 'Weeknight Garlic Noodles\nUse tamari instead of soy sauce and add chili crisp.',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-notes-fallback'
			},
			fetcher: async (_input, init) => {
				const parsed = JSON.parse(String(init?.body));
				observedAiPrompt = parsed.messages[1].content;
				return Response.json({
					choices: [
						{
							message: {
								content: JSON.stringify({
									title: 'Weeknight Garlic Noodles',
									description: 'Savory garlic noodles with chili crisp.',
									image: '',
									time: 20,
									servings: 2,
									difficulty: 'Easy',
									cuisine: 'Asian',
									tags: ['Noodles'],
									ingredients: [
										{ name: 'noodles', quantity: 8, unit: 'oz' },
										{ name: 'tamari', quantity: 2, unit: 'tbsp' }
									],
									steps: ['Boil noodles.', 'Toss with garlic, tamari, and chili crisp.'],
									nutrition: {
										calories: 420,
										fat: 14,
										saturatedFat: 6,
										sodium: 680,
										carbs: 62,
										fiber: 3,
										sugar: 4,
										protein: 11
									},
									assumptions: ['Substituted tamari per user notes.']
								})
							}
						}
					]
				});
			}
		}) as never,
		{
			pageFetcher: async () => {
				unstructuredFetches += 1;
				return new Response(unstructuredHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				});
			}
		}
	);
	assert.equal(unstructuredNotesResponse.status, 200);
	assert.equal(unstructuredFetches, 1);
	assert.match(observedAiPrompt, /User notes for the fetched recipe:/);
	assert.match(observedAiPrompt, /Use tamari instead of soy sauce and add chili crisp\./);
});

test('importRecipeFromUrl and POST /api/recipe-import extract HTML5 microdata schema.org/Recipe scopes without AI and handle void elements safely', async () => {
	const microdataBlogHtml = `<!doctype html>
<html>
  <head>
    <link rel="canonical" href="https://blog.example.com/microdata-gnocchi">
    <title>Brown Butter Sage Gnocchi</title>
  </head>
  <body>
    <div itemscope itemtype="http://schema.org/Recipe">
      <meta itemprop="recipeCuisine" content="Italian">
      <meta itemprop="recipeCategory" content="Dinner, Pasta">
      <meta itemprop="keywords" content="autumn, vegetarian">
      <link itemprop="url" href="https://blog.example.com/microdata-gnocchi">
      <header>
        <h1 itemprop="name">Brown Butter &amp; Sage Gnocchi</h1>
        <div itemprop="author" itemscope itemtype="https://schema.org/Person">
          <meta itemprop="name" content="Nonna Rosa">
          <img itemprop="image" src="https://cdn.example.com/author-avatar.jpg" alt="Author">
        </div>
      </header>
      <picture>
        <source srcset="https://cdn.example.com/gnocchi.webp" type="image/webp">
        <img itemprop="image" src="https://cdn.example.com/gnocchi.jpg" alt="Gnocchi">
      </picture>
      <p itemprop="description">Crisp pan-seared potato gnocchi tossed in nutty brown butter.</p>
      <input type="hidden" itemprop="recipeYield" value="4 servings">
      <time itemprop="prepTime" datetime="PT10M">10m</time>
      <time itemprop="cookTime" datetime="PT15M">15m</time>
      <ul>
        <li itemprop="ingredients">1 lb shelf-stable potato gnocchi</li>
        <li itemprop="recipeIngredient">3 tbsp unsalted butter</li>
        <li itemprop="recipeIngredient">12 fresh sage leaves</li>
      </ul>
      <section itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToSection">
        <h2 itemprop="name">Sear and Finish</h2>
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <p itemprop="text">Step 1: Sear gnocchi in a skillet.<br>Transfer to a warm plate.</p>
        </div>
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <p itemprop="text">2. Melt butter with sage until nutty and toss with gnocchi.</p>
        </div>
      </section>
      <div itemprop="nutrition" itemscope itemtype="https://schema.org/NutritionInformation">
        <meta itemprop="servingSize" content="1 serving">
        <meta itemprop="calories" content="390 calories">
        <span itemprop="fatContent">12 g</span>
        <span itemprop="saturatedFatContent">7 g</span>
        <span itemprop="sodiumContent">430 mg</span>
        <span itemprop="carbohydrateContent">61 g</span>
        <span itemprop="fiberContent">4 g</span>
        <span itemprop="sugarContent">2 g</span>
        <span itemprop="proteinContent">8 g</span>
      </div>
    </div>
  </body>
</html>`;

	const microdataUser = await backend.registerUser(
		'Microdata Importer',
		'microdata-importer@example.test',
		'a strong microdata importer password'
	);
	const routeRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.45',
			user: microdataUser.user,
			body: { url: 'https://blog.example.com/microdata-gnocchi' },
			fetcher: async () => {
				throw new Error('AI must not be invoked when HTML5 microdata Recipe is present');
			}
		}) as never,
		{
			pageFetcher: async () =>
				new Response(microdataBlogHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(routeRes.status, 200);
	const payload = await routeRes.json();
	assert.equal(payload.recipe.title, 'Brown Butter & Sage Gnocchi');
	assert.equal(
		payload.recipe.description,
		'Crisp pan-seared potato gnocchi tossed in nutty brown butter.'
	);
	assert.equal(payload.recipe.image, 'https://cdn.example.com/gnocchi.jpg');
	assert.equal(payload.recipe.servings, 4);
	assert.equal(payload.recipe.time, 25);
	assert.equal(payload.recipe.cuisine, 'Italian');
	assert.deepEqual(payload.recipe.tags, ['Dinner', 'Pasta', 'autumn', 'vegetarian']);
	assert.equal(payload.recipe.provenance, 'web-import');
	assert.equal(payload.recipe.source, 'https://blog.example.com/microdata-gnocchi');
	assert.equal(payload.recipe.nutritionStale, undefined);
	assert.deepEqual(payload.recipe.nutrition, {
		calories: 390,
		fat: 12,
		saturatedFat: 7,
		sodium: 430,
		carbs: 61,
		fiber: 4,
		sugar: 2,
		protein: 8
	});
	assert.deepEqual(payload.recipe.steps, [
		'Sear gnocchi in a skillet. Transfer to a warm plate.',
		'Melt butter with sage until nutty and toss with gnocchi.'
	]);
	assert.equal(payload.recipe.ingredients.length, 3);
	assert.equal(payload.recipe.ingredients[0].name, 'shelf-stable potato gnocchi');

	// Verify microdata per-100g nutrition is skipped just like JSON-LD.
	const per100gMicrodataHtml = microdataBlogHtml.replace(
		'content="1 serving"',
		'content="100 grams"'
	);
	const per100gResult = await importRecipeFromUrl(
		{ url: 'https://blog.example.com/microdata-gnocchi' },
		async () =>
			new Response(per100gMicrodataHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(per100gResult.recipe.nutrition.calories, 0);
	assert.equal(per100gResult.recipe.nutritionStale, true);
	assert.ok(per100gResult.assumptions.some((note) => /100 grams/i.test(note)));
});

test('POST /api/recipe-import preserves #100 host-AI opt-in and #127 guarded AI route error, quota, and OAuth refresh semantics', async (t) => {
	const structuredHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Lemony White Bean Soup',
		recipeYield: '4 servings',
		totalTime: 'PT30M',
		recipeIngredient: ['2 cans cannellini beans', '1 lemon'],
		recipeInstructions: ['Simmer beans with broth.', 'Finish with lemon juice.']
	});
	const unstructuredHtml =
		'<!doctype html><html><body><article><h1>Skillet Polenta</h1><p>Simmer cornmeal in water and stir in butter.</p></article></body></html>';
	const mockPageFetcher: SecureRecipePageFetcher = async (url) =>
		new Response(url.endsWith('/structured-soup') ? structuredHtml : unstructuredHtml, {
			status: 200,
			headers: { 'content-type': 'text/html' }
		});
	const polentaDraft = {
		title: 'Skillet Polenta',
		description: 'Creamy stovetop cornmeal.',
		image: '',
		time: 25,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['Comfort'],
		ingredients: [
			{ name: 'cornmeal', quantity: 1, unit: 'cup' },
			{ name: 'butter', quantity: 2, unit: 'tbsp' }
		],
		steps: ['Boil water.', 'Whisk in cornmeal and finish with butter.'],
		nutrition: {
			calories: 240,
			fat: 8,
			saturatedFat: 5,
			sodium: 310,
			carbs: 36,
			fiber: 3,
			sugar: 1,
			protein: 5
		},
		assumptions: ['Estimated 4 servings.']
	};
	const modelCatalog = {
		openai: {
			name: 'OpenAI',
			models: {
				'o3-mini': {
					name: 'o3-mini',
					reasoning: true,
					reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
					modalities: { input: ['text'], output: ['text'] }
				},
				'gpt-5-codex': {
					name: 'GPT-5 Codex',
					reasoning: true,
					reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
					modalities: { input: ['text', 'image'], output: ['text'] }
				}
			}
		}
	};

	// 1. Unauthenticated POST /api/recipe-import returns 401 session_expired with no-store.
	const unauthRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.50',
			body: { url: 'https://recipes.example.com/structured-soup' }
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(unauthRes.status, 401);
	assert.equal(unauthRes.headers.get('cache-control'), 'no-store');
	assert.deepEqual(await unauthRes.json(), {
		error: 'Authentication required',
		code: 'session_expired'
	});

	const guardedUser = await backend.registerUser(
		'Guarded Import Chef',
		'guarded-import-chef@example.test',
		'a strong guarded import chef password'
	);

	// 2. Aborted request signal returns 499 request_cancelled.
	const abortedController = new AbortController();
	abortedController.abort();
	const abortedRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.51',
			user: guardedUser.user,
			signal: abortedController.signal,
			body: { url: 'https://recipes.example.com/unstructured-polenta' }
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(abortedRes.status, 499);
	assert.deepEqual(await abortedRes.json(), {
		error: 'The AI request was cancelled.',
		code: 'request_cancelled'
	});

	// 3. Signed-in provider 401 on unstructured fallback maps to 409 provider_auth (never 401).
	const badKeyRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.52',
			user: guardedUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured-polenta',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-invalid-key'
			},
			fetcher: async () =>
				new Response(JSON.stringify({ error: { message: 'Incorrect API key' } }), {
					status: 401,
					headers: { 'content-type': 'application/json' }
				})
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(badKeyRes.status, 409);
	assert.equal(badKeyRes.headers.get('cache-control'), 'no-store');
	const badKeyBody = (await badKeyRes.json()) as { error: string; code?: string };
	assert.equal(badKeyBody.code, 'provider_auth');

	// 4. Signed-in unstructured fallback preserves AIRequestError.code ('output_truncated') and 429 Retry-After header.
	const truncatedRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.53',
			user: guardedUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured-polenta',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-valid-key'
			},
			fetcher: async () =>
				Response.json({
					choices: [
						{
							finish_reason: 'length',
							message: { content: '{"title":"Skillet Polenta"' }
						}
					]
				})
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(truncatedRes.status, 422);
	const truncatedBody = (await truncatedRes.json()) as { error: string; code?: string };
	assert.equal(truncatedBody.code, 'output_truncated');

	const providerLimitedRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.54',
			user: guardedUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured-polenta',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-valid-key'
			},
			fetcher: async () =>
				new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), {
					status: 429,
					headers: { 'content-type': 'application/json', 'retry-after': '17' }
				})
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(providerLimitedRes.status, 429);
	assert.equal(providerLimitedRes.headers.get('retry-after'), '17');

	// 5. Invalid reasoning on an expired ChatGPT grant fails locally with 400 before OAuth refresh or ai-user quota consumption,
	//    and mid-TTL revoked ChatGPT token refreshes via withChatGPTConnection while consuming ai-user quota only once.
	const quotaUser = await backend.registerUser(
		'Import Quota Chef',
		'import-quota-chef@example.test',
		'a strong import quota chef password'
	);
	const expiredGrant = storage.saveChatGPTAccount({
		userId: quotaUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'expired-import-subject:acct',
		email: 'expired-import@example.test',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'expired-import-access',
			refreshToken: 'expired-import-refresh-must-not-run',
			idToken: 'id-token',
			codexAccountId: 'acct-expired-import'
		},
		expiresAt: Date.now() - 60_000,
		earliestRefreshAt: 0
	});

	let oauthRefreshCalls = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		oauthRefreshCalls += 1;
		return Response.json({
			access_token: 'fresh-import-access-token',
			refresh_token: 'fresh-import-refresh-token',
			expires_in: 3600
		});
	});

	const invalidExpiredRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.55',
			user: quotaUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured-polenta',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: expiredGrant.id,
				reasoning: { enabled: false, effort: 'low' }
			},
			fetcher: async () => {
				throw new Error('Upstream fetch must not run for invalid reasoning');
			}
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(invalidExpiredRes.status, 400);
	assert.equal(oauthRefreshCalls, 0);

	const retryGrant = storage.saveChatGPTAccount({
		userId: quotaUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'retry-import-subject:acct',
		email: 'retry-import@example.test',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'revoked-mid-ttl-import-token',
			refreshToken: 'valid-import-refresh-token',
			idToken: 'id-token',
			codexAccountId: 'acct-retry-import'
		},
		expiresAt: Date.now() + 3_600_000,
		earliestRefreshAt: 0
	});
	let chatgptAttempts = 0;
	let observedCodexInstructions = '';
	const retriedImportRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.56',
			user: quotaUser.user,
			body: {
				url: 'https://recipes.example.com/unstructured-polenta',
				notes: 'Finish with smoked paprika',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: retryGrant.id,
				reasoning: { effort: 'high' }
			},
			fetcher: async (input, init) => {
				const reqUrl = String(input);
				if (reqUrl.includes('models.dev/api.json')) {
					return Response.json(modelCatalog);
				}
				if (reqUrl.includes('/codex/models')) {
					return Response.json({
						models: [
							{
								slug: 'gpt-5-codex',
								display_name: 'GPT-5 Codex',
								visibility: 'list',
								supported_reasoning_levels: []
							}
						]
					});
				}
				chatgptAttempts += 1;
				if (chatgptAttempts === 1) {
					return Response.json({ error: { message: 'Token revoked' } }, { status: 401 });
				}
				const payloadBody = JSON.parse(String(init?.body ?? '{}')) as {
					input?: Array<{ content?: Array<{ text?: string }> }>;
					reasoning?: { effort?: string };
				};
				assert.equal(payloadBody.reasoning?.effort, 'high');
				observedCodexInstructions = payloadBody.input?.[0]?.content?.[0]?.text ?? '';
				const wrappedDraft = `<think>Extracting polenta draft with paprika note.</think>\n${JSON.stringify(polentaDraft)}`;
				const sse =
					`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: wrappedDraft })}\r\n\r\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
					'data: [DONE]\r\n\r\n';
				return new Response(sse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				});
			}
		}) as never,
		{ pageFetcher: mockPageFetcher }
	);
	assert.equal(retriedImportRes.status, 200);
	assert.equal(chatgptAttempts, 2);
	assert.equal(oauthRefreshCalls, 1);
	assert.match(observedCodexInstructions, /Finish with smoked paprika/);

	// Invalid reasoning failed before consuming ai-user quota, and the retried ChatGPT import consumed only 1 ai-user slot,
	// so 29 ai-user slots remain (verified via 28 catalog-validated calls on /api/recipe-import before recipe-import-user cap).
	for (let i = 0; i < 28; i += 1) {
		const catalogRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: `198.51.101.${i + 1}`,
				user: quotaUser.user,
				body: {
					url: 'https://recipes.example.com/unstructured-polenta',
					provider: 'openai',
					model: 'o3-mini',
					apiKey: 'sk-catalog-check',
					reasoning: { effort: 'extreme' }
				},
				fetcher: async () => Response.json(modelCatalog)
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(catalogRes.status, 400);
	}

	// 6. #100 Host AI default-off gate + #127 terminal vs non-terminal shared host error handling.
	const hostAdmin = await backend.registerUser(
		'Guarded Host Admin',
		'guarded-host-admin@example.test',
		'a strong guarded host admin password'
	);
	const hostMember = await backend.registerUser(
		'Guarded Host Member',
		'guarded-host-member@example.test',
		'a strong guarded host member password'
	);
	const prevAdminId = process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	const prevShared = process.env.FLAVORITHM_HOST_AI_SHARED;
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = hostAdmin.user.id;
	delete process.env.FLAVORITHM_HOST_AI_SHARED;
	try {
		const hostGrant = storage.saveChatGPTAccount({
			userId: hostAdmin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'guarded-host-subject:acct',
			email: 'guarded-host-admin@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'private-host-access-secret',
				refreshToken: 'private-host-refresh-secret',
				idToken: 'private-host-id',
				codexAccountId: 'acct-guarded-host'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		host.configureHostAI(hostAdmin.user.id, hostGrant.id, 'gpt-5-codex');

		let forbiddenHostCalls = 0;
		// Without FLAVORITHM_HOST_AI_SHARED=true, structured pages still import deterministically,
		// explicit host requests fail with 400, and implicit unstructured requests fail with 422 without touching Host AI.
		const structuredDefaultOffRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.60',
				user: hostMember.user,
				body: { url: 'https://recipes.example.com/structured-soup' },
				fetcher: async () => {
					forbiddenHostCalls += 1;
					return new Response();
				}
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(structuredDefaultOffRes.status, 200);

		const explicitHostDefaultOffRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.61',
				user: hostMember.user,
				body: {
					url: 'https://recipes.example.com/unstructured-polenta',
					usePersonalAI: false,
					provider: 'chatgpt',
					model: 'gpt-5-codex',
					connectionId: host.HOST_CONNECTION_ID
				},
				fetcher: async () => {
					forbiddenHostCalls += 1;
					return new Response();
				}
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(explicitHostDefaultOffRes.status, 400);

		const implicitUnstructuredDefaultOffRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.62',
				user: hostMember.user,
				body: { url: 'https://recipes.example.com/unstructured-polenta' },
				fetcher: async () => {
					forbiddenHostCalls += 1;
					return new Response();
				}
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(implicitUnstructuredDefaultOffRes.status, 422);
		assert.equal(forbiddenHostCalls, 0);

		// Enable shared Host AI: non-terminal 401 after refresh retry maps to 503 host_ai_unavailable and keeps stored credentials.
		process.env.FLAVORITHM_HOST_AI_SHARED = 'true';
		const nonTerminalHostRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.63',
				user: hostMember.user,
				body: { url: 'https://recipes.example.com/unstructured-polenta' },
				fetcher: async () =>
					Response.json({ error: { message: 'Temporary upstream 401' } }, { status: 401 })
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(nonTerminalHostRes.status, 503);
		const nonTerminalBody = (await nonTerminalHostRes.json()) as { error: string; code?: string };
		assert.equal(nonTerminalBody.code, 'host_ai_unavailable');
		assert.equal(nonTerminalBody.error.includes('private-host'), false);
		assert.equal(
			Boolean(storage.getChatGPTAccount(hostAdmin.user.id, hostGrant.id)?.credentialEnvelope),
			true
		);

		// Terminal refresh failure (invalid_grant) maps to 503 host_ai_unavailable and clears stored host credentials.
		t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ error: 'invalid_grant' }, { status: 400 })
		);
		storage.saveChatGPTAccount({
			userId: hostAdmin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'guarded-host-subject:acct',
			email: 'guarded-host-admin@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'expired-host-access-secret',
				refreshToken: 'revoked-host-refresh-secret',
				idToken: 'private-host-id',
				codexAccountId: 'acct-guarded-host'
			},
			expiresAt: Date.now() - 60_000,
			earliestRefreshAt: 0
		});
		const terminalHostRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.100.64',
				user: hostMember.user,
				body: { url: 'https://recipes.example.com/unstructured-polenta' },
				fetcher: async () => new Response()
			}) as never,
			{ pageFetcher: mockPageFetcher }
		);
		assert.equal(terminalHostRes.status, 503);
		const terminalBody = (await terminalHostRes.json()) as { error: string; code?: string };
		assert.equal(terminalBody.code, 'host_ai_unavailable');
		assert.equal(
			Boolean(storage.getChatGPTAccount(hostAdmin.user.id, hostGrant.id)?.credentialEnvelope),
			false
		);
	} finally {
		host.configureHostAI(hostAdmin.user.id);
		if (prevAdminId === undefined) delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		else process.env.FLAVORITHM_HOST_ADMIN_USER_ID = prevAdminId;
		if (prevShared === undefined) delete process.env.FLAVORITHM_HOST_AI_SHARED;
		else process.env.FLAVORITHM_HOST_AI_SHARED = prevShared;
	}
});

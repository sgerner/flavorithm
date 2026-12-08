import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState } from '../src/lib/data.ts';
import { evaluateRecipeConflicts, rankPantryRecipes } from '../src/lib/discovery.ts';
import { buildShoppingList, formatRecipeQuantity } from '../src/lib/domain.ts';
import { sanitizeKitchenState } from '../src/lib/guest-storage.ts';
import {
	completeMeal,
	completeRecipe,
	normalizeName,
	reconcileShoppingList,
	recipeForEdit,
	refreshRecipeShopping,
	upsertMeal,
	upsertRecipe
} from '../src/lib/kitchen-workflows.ts';
import { formatRecipeShareText } from '../src/lib/recipe-collection.ts';
import {
	applyPastedSteps,
	createDraftBaseline,
	parseDraftIngredientQuantity,
	shouldOpenDraftNutrition,
	validateRecipeDraft
} from '../src/lib/recipe-draft.ts';
import {
	containsEmbeddedUrlScheme,
	buildStructuredRecipeDraft,
	hasOnlyAttributedSourceUrl,
	hasBoundaryRecipeAdjustmentDirective,
	extractAttributedSourceFromRecipeText,
	decodeRecipeText,
	extractRecipeUrlFromText,
	isSectionHeaderLine,
	isStandaloneRecipeUrl,
	isStepsSectionHeading,
	normalizeSteps,
	parseRecipeIngredientLine,
	parseRecipeServings,
	parseStructuredRecipeText,
	stripDuplicateRecipeTitles
} from '../src/lib/recipe-scraper.ts';
import {
	AIRequestError,
	classifyRecipeWebpageFailure,
	fetchCaptureRecipePage,
	importRecipeFromUrl,
	validateAIRequest,
	runAIRequest,
	shouldFallbackFromRecipeWebpageFailure,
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
const aiRoute = await import('../src/routes/api/ai/+server.ts');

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
	assert.equal(containsEmbeddedUrlScheme('Source:https://example.com/recipe'), true);
	assert.equal(containsEmbeddedUrlScheme('<a href="https://example.com/recipe">Source</a>'), true);
	assert.equal(containsEmbeddedUrlScheme('Source: Grandma Rose'), false);
	assert.equal(containsEmbeddedUrlScheme('Source:ftp://example.com/recipe'), true);
	assert.equal(containsEmbeddedUrlScheme('Nutrition data:'), false);
	assert.equal(containsEmbeddedUrlScheme('Data:image/png;base64,abc'), true);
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
	const malformedSpam = `${'http://'.repeat(4_000)} https://recipes.example.com/fast`;
	let extracted = extractRecipeUrlFromText(pathological);
	let malformedResult = extractRecipeUrlFromText(malformedSpam);
	for (let warmup = 0; warmup < 3; warmup++) {
		extractRecipeUrlFromText(pathological);
		extractRecipeUrlFromText(malformedSpam);
	}
	const urlScanDurationsMs: number[] = [];
	for (let sample = 0; sample < 7; sample++) {
		const start = performance.now();
		extracted = extractRecipeUrlFromText(pathological);
		malformedResult = extractRecipeUrlFromText(malformedSpam);
		urlScanDurationsMs.push(performance.now() - start);
	}
	urlScanDurationsMs.sort((a, b) => a - b);
	const urlScanP50Ms = urlScanDurationsMs[Math.floor(urlScanDurationsMs.length / 2)];
	assert.ok(
		urlScanP50Ms < 200,
		`expected linear-time URL token scan p50 under 200ms, got ${urlScanP50Ms.toFixed(2)}ms`
	);
	assert.equal(extracted.url, 'https://recipes.example.com/fast');
	assert.equal(extracted.urlCount, 1);
	assert.equal(malformedResult.urlCount, 2);
	assert.equal(malformedResult.url, null);
});

test('decodeRecipeText strips HTML tags linearly across namespaces, whitespace, entities, unclosed tags, and truncated 40-step URL imports', async () => {
	assert.equal(decodeRecipeText('<p>Simmer <strong>gently</strong>.</p>'), ' Simmer  gently . ');
	assert.equal(
		decodeRecipeText(
			'<recipe-step data-step="1">Whisk</recipe-step><svg:path d="M0 0">ok</svg:path>'
		),
		' Whisk  ok '
	);
	assert.equal(
		decodeRecipeText('Line 1<br>Line 2<br/>Line 3<BR   />Line 4'),
		'Line 1\nLine 2\nLine 3\nLine 4'
	);
	assert.equal(
		decodeRecipeText(
			'9&Prime; pan &amp; 1&frac12; tsp at 176&#176;F / 80&#x00B0;C &prime; &unknown; &#0; &#x110000;'
		),
		'9″ pan & 1½ tsp at 176°F / 80°C ′ &unknown; &#0; &#x110000;'
	);
	assert.equal(
		decodeRecipeText('Keep &lt;b&gt;literal&lt;/b&gt; tags'),
		'Keep <b>literal</b> tags'
	);
	assert.equal(decodeRecipeText('Chill < 200°F and > 35°F'), 'Chill < 200°F and > 35°F');
	assert.equal(decodeRecipeText('<div@bad>keep'), '<div@bad>keep');
	assert.equal(decodeRecipeText('<div\x00attr>keep'), '<div\x00attr>keep');
	assert.equal(
		decodeRecipeText(
			'<span\u00a0class="note">nbsp</span><div\u2003id="em">em</div><p\ufeffdata-x="1">bom</p>'
		),
		' nbsp  em  bom '
	);
	assert.equal(decodeRecipeText('Fold in <span class="herb"'), 'Fold in <span class="herb"');
	assert.equal(decodeRecipeText('Tail <div'), 'Tail <div');
	assert.equal(decodeRecipeText('Heat <div attr= <p>gently</p>'), 'Heat <div attr=  gently ');

	const unclosed20k = `<div ${' '.repeat(19_995)}`;
	for (let warmup = 0; warmup < 3; warmup++) {
		decodeRecipeText(unclosed20k);
	}
	const decodeDurationsMs: number[] = [];
	let decodedUnclosed = '';
	for (let sample = 0; sample < 7; sample++) {
		const decodeStart = performance.now();
		decodedUnclosed = decodeRecipeText(unclosed20k);
		decodeDurationsMs.push(performance.now() - decodeStart);
	}
	decodeDurationsMs.sort((a, b) => a - b);
	const decodeP50Ms = decodeDurationsMs[Math.floor(decodeDurationsMs.length / 2)];
	assert.ok(
		decodeP50Ms < 200,
		`expected linear-time unclosed HTML tag scan p50 under 200ms, got ${decodeP50Ms.toFixed(2)}ms`
	);
	assert.equal(decodedUnclosed, unclosed20k);

	const oversizedStepHtml = `<div class="step-wrapper" data-pad="${' '.repeat(10_020)}">Simmer gently.</div>`;
	const truncatedStepsPage = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Truncated HTML Steps Stew',
		recipeYield: '4 servings',
		totalTime: 'PT35M',
		recipeIngredient: ['2 cups vegetable broth', '1 lb carrots'],
		recipeInstructions: Array.from({ length: 40 }, (_, idx) => ({
			'@type': 'HowToStep',
			text: `Step ${idx + 1}: ${oversizedStepHtml}`
		}))
	});
	const importStart = performance.now();
	const imported = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/truncated-steps-stew' },
		async () =>
			new Response(truncatedStepsPage, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.ok(
		performance.now() - importStart < 1_000,
		'expected linear-time importRecipeFromUrl on 40 truncated 10,000-character HTML steps'
	);
	assert.equal(imported.recipe.steps.length, 40);
	assert.ok(imported.recipe.steps[0].startsWith('<div class="step-wrapper"'));

	const OriginalRegExp = globalThis.RegExp;
	let dynamicRegExpCount = 0;
	const sixtyIngredientPaste = [
		'Harvest Stew',
		'Servings: 6 servings',
		'Ingredients:',
		...Array.from({ length: 60 }, (_, idx) => `1½ us fluid ounces stock-${idx + 1} / 45 ml`),
		'Instructions:',
		'1. Simmer gently.',
		'2. Serve warm.'
	].join('\n');
	globalThis.RegExp = new Proxy(OriginalRegExp, {
		construct(target, args, newTarget) {
			dynamicRegExpCount += 1;
			return Reflect.construct(target, args, newTarget);
		},
		apply(target, thisArg, args) {
			dynamicRegExpCount += 1;
			return Reflect.apply(target, thisArg, args);
		}
	}) as RegExpConstructor;
	try {
		const parsedSixty = parseStructuredRecipeText(sixtyIngredientPaste);
		assert.ok(parsedSixty);
		assert.equal(parsedSixty.recipe.ingredients.length, 60);
		assert.equal(parsedSixty.recipe.servings, 6);
	} finally {
		globalThis.RegExp = OriginalRegExp;
	}
	assert.equal(dynamicRegExpCount, 0, 'expected zero per-call dynamic RegExp allocations');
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
				unit: 'can (15 oz)',
				name: 'chickpeas',
				note: 'drained and rinsed'
			},
			inferred: false
		},
		{
			line: '1 15-ounce can black beans',
			expected: { quantity: 1, unit: 'can (15 oz)', name: 'black beans' },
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
	assert.ok(
		scraped.assumptions.includes(
			'Skipped page nutrition for serving size "100 g" because values were not per single serving; defaulted to 0 for review.'
		)
	);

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

test('structured URL imports retain prepTime, cookTime (including PT0M), and totalTime while inferring Easy from hands-on work', async () => {
	const cases = [
		{
			name: 'Overnight Chia Oats',
			jsonLd: {
				'@context': 'https://schema.org',
				'@type': 'Recipe',
				name: 'Overnight Chia Oats',
				description: 'Stir oats and chill overnight.',
				recipeYield: '2 servings',
				prepTime: 'PT10M',
				cookTime: 'PT0M',
				totalTime: 'PT8H10M',
				recipeIngredient: ['1 cup rolled oats', '1 cup milk', '1 tbsp chia seeds'],
				recipeInstructions: ['Stir ingredients in jars.', 'Refrigerate overnight for 8 hours.']
			},
			expected: { prepTime: 10, cookTime: 0, time: 490, difficulty: 'Easy' }
		},
		{
			name: 'Marinated Lemon Chicken',
			jsonLd: {
				'@context': 'https://schema.org',
				'@type': 'Recipe',
				name: 'Marinated Lemon Chicken',
				description: 'Citrus herb marinade with quick grill.',
				recipeYield: '4 servings',
				prepTime: 'PT15M',
				cookTime: 'PT12M',
				totalTime: 'PT4H27M',
				recipeIngredient: ['1.5 lb chicken thighs', '2 tbsp lemon juice', '1 tbsp olive oil'],
				recipeInstructions: [
					'Whisk marinade and coat chicken.',
					'Chill for 4 hours.',
					'Grill 6 minutes per side.'
				]
			},
			expected: { prepTime: 15, cookTime: 12, time: 267, difficulty: 'Easy' }
		},
		{
			name: 'Slow-Cooker Weeknight Chili',
			jsonLd: {
				'@context': 'https://schema.org',
				'@type': 'Recipe',
				name: 'Slow-Cooker Weeknight Chili',
				description: 'Hands-off slow cooker chili.',
				recipeYield: '6 servings',
				prepTime: 'PT15M',
				cookTime: 'PT8H',
				totalTime: 'PT8H15M',
				recipeIngredient: ['1 lb ground beef', '2 cans pinto beans', '1 cup salsa'],
				recipeInstructions: [
					'Brown beef for 10 minutes.',
					'Add all ingredients to slow cooker and cook on low for 8 hours.'
				]
			},
			expected: { prepTime: 15, cookTime: 480, time: 495, difficulty: 'Easy' }
		}
	];

	for (const entry of cases) {
		const html = structuredPageHtml(entry.jsonLd);
		const imported = await importRecipeFromUrl(
			{ url: 'https://recipes.example.com/make-ahead', authenticated: true },
			async () =>
				new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
		);
		assert.equal(imported.recipe.prepTime, entry.expected.prepTime, entry.name);
		assert.equal(imported.recipe.cookTime, entry.expected.cookTime, entry.name);
		assert.equal(imported.recipe.time, entry.expected.time, entry.name);
		assert.equal(imported.recipe.difficulty, entry.expected.difficulty, entry.name);
	}

	// Genuinely long active cooking (>75 min hands-on) still infers Hard.
	const activeRoast = buildStructuredRecipeDraft(
		{
			title: 'Hand-Stirred Risotto & Reduction',
			description: 'Continuous stovetop reduction and stirring.',
			image: '',
			yield: '4 servings',
			prepTime: 35,
			cookTime: 50,
			time: 85,
			ingredients: ['2 cups arborio rice', '6 cups stock'],
			steps: ['Reduce stock.', 'Toast rice and ladle stock continuously.']
		},
		'https://recipes.example.com/risotto'
	);
	assert.equal(activeRoast.recipe.difficulty, 'Hard');

	// Structured scraper normalizes 60,000 + 50,000 within the 100,000 total bound.
	const clampedStructured = buildStructuredRecipeDraft(
		{
			title: 'Long Cure & Smoke',
			description: 'Multi-week cure.',
			image: '',
			yield: '8 servings',
			prepTime: 60_000,
			cookTime: 50_000,
			time: 90_000,
			ingredients: ['5 lb pork belly', '0.25 cup sea salt'],
			steps: ['Cure and smoke.']
		},
		'https://recipes.example.com/cure'
	);
	assert.equal(clampedStructured.recipe.prepTime, 60_000);
	assert.equal(clampedStructured.recipe.cookTime, 40_000);
	assert.equal(clampedStructured.recipe.time, 100_000);

	// AI fallback in importRecipeFromUrl rejects provider drafts with 60,000 + 50,000 > 100,000.
	const unstructuredHtml = `<!doctype html><html><body><main><h1>Aged Broth</h1><p>Simmer ingredients slowly.</p></main></body></html>`;
	await assert.rejects(
		importRecipeFromUrl(
			{
				url: 'https://recipes.example.com/aged-broth',
				authenticated: true,
				resolveFallback: async () => ({
					provider: 'openai',
					model: 'gpt-4.1-mini',
					apiKey: 'sk-test',
					fetcher: async () =>
						Response.json({
							choices: [
								{
									message: {
										content: JSON.stringify({
											title: 'Aged Broth',
											description: '',
											image: '',
											prepTime: 60_000,
											cookTime: 50_000,
											time: 100_000,
											servings: 4,
											difficulty: 'Medium',
											cuisine: 'Japanese',
											tags: ['Soup'],
											ingredients: [{ name: 'kombu', quantity: 2, unit: 'piece' }],
											steps: ['Steep and simmer.'],
											nutrition: {
												calories: 80,
												fat: 1,
												saturatedFat: 0,
												sodium: 300,
												carbs: 10,
												fiber: 1,
												sugar: 1,
												protein: 6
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
		),
		/did not match the expected format/i
	);
});

test('importRecipeFromUrl preserves exact skipped-nutrition notes across JSON-LD and microdata structured recipes', async (t) => {
	const per100gHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Single-Pass Focaccia',
		recipeYield: '6 servings',
		totalTime: 'PT45M',
		recipeIngredient: ['500 g bread flour', '380 ml warm water'],
		recipeInstructions: ['Mix dough and proof.', 'Dimple with olive oil and bake.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '100 g',
			calories: '260 kcal',
			proteinContent: '8 g'
		}
	});

	const originalJsonParse = JSON.parse;
	let nameReads = 0;
	t.mock.method(
		JSON,
		'parse',
		(text: string, reviver?: (key: string, value: unknown) => unknown) => {
			const parsed = originalJsonParse(text, reviver);
			if (
				parsed &&
				typeof parsed === 'object' &&
				!Array.isArray(parsed) &&
				parsed['@type'] === 'Recipe'
			) {
				const recipeName = parsed.name;
				Object.defineProperty(parsed, 'name', {
					enumerable: true,
					configurable: true,
					get() {
						nameReads += 1;
						return recipeName;
					}
				});
			}
			return parsed;
		}
	);

	const originalWeakSetAdd = WeakSet.prototype.add;
	let skippedNutritionWeakSetAdds = 0;
	t.mock.method(WeakSet.prototype, 'add', function (this: WeakSet<object>, value: object) {
		if (
			value &&
			typeof value === 'object' &&
			(value as { title?: unknown }).title === 'Single-Pass Focaccia'
		) {
			skippedNutritionWeakSetAdds += 1;
		}
		return originalWeakSetAdd.call(this, value);
	});

	const singlePassResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/single-pass-focaccia' },
		async () => new Response(per100gHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);

	t.mock.restoreAll();

	assert.equal(nameReads, 1);
	assert.equal(skippedNutritionWeakSetAdds, 1);
	assert.ok(
		singlePassResult.assumptions.includes(
			'Skipped page nutrition for serving size "100 g" because values were not per single serving; defaulted to 0 for review.'
		)
	);

	const mismatchedServingsHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Oatmeal Cookies',
		recipeYield: '4 servings, makes 12 cookies',
		totalTime: 'PT25M',
		recipeIngredient: ['2 cups rolled oats', '1 cup flour'],
		recipeInstructions: ['Mix dough.', 'Bake cookies for 12 minutes.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 cookie',
			calories: '150 kcal',
			proteinContent: '3 g'
		}
	});
	const mismatchedResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/oatmeal-cookies' },
		async () =>
			new Response(mismatchedServingsHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(mismatchedResult.recipe.servings, 4);
	assert.equal(mismatchedResult.recipe.nutrition.calories, 0);
	assert.ok(
		mismatchedResult.assumptions.includes(
			'Skipped page nutrition for "1 cookie" because the draft uses 4 servings; defaulted to 0 for review.'
		)
	);

	const wholeRecipeNutritionHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Sunday Pot Roast',
		recipeYield: '6 servings',
		totalTime: 'PT180M',
		recipeIngredient: ['3 lb chuck roast', '2 cups beef broth'],
		recipeInstructions: ['Sear roast.', 'Braise until tender.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 serving',
			calories: '2400 kcal for the whole recipe',
			proteinContent: '180 g per recipe'
		}
	});
	const wholeRecipeResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/pot-roast' },
		async () =>
			new Response(wholeRecipeNutritionHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(wholeRecipeResult.recipe.nutrition.calories, 0);
	assert.ok(
		wholeRecipeResult.assumptions.includes(
			'Skipped page nutrition because values were not per single serving; defaulted to 0 for review.'
		)
	);

	const inferredYieldHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Skillet Cornbread',
		recipeYield: '1 skillet',
		totalTime: 'PT30M',
		recipeIngredient: ['1.5 cups cornmeal', '1 cup buttermilk'],
		recipeInstructions: ['Preheat skillet.', 'Pour batter and bake.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 serving',
			calories: '1800 kcal',
			proteinContent: '36 g'
		}
	});
	const inferredYieldResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/skillet-cornbread' },
		async () =>
			new Response(inferredYieldHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(inferredYieldResult.recipe.nutrition.calories, 0);
	assert.equal(inferredYieldResult.recipe.nutritionStale, true);
	assert.ok(
		inferredYieldResult.assumptions.includes(
			'Skipped page nutrition because yield "1 skillet" does not state a serving count; defaulted to 0 for review.'
		)
	);

	const missingYieldHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Simple Vinaigrette',
		totalTime: 'PT5M',
		recipeIngredient: ['3 tbsp olive oil', '1 tbsp red wine vinegar'],
		recipeInstructions: ['Whisk until emulsified.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 serving',
			calories: '360 kcal',
			fatContent: '40 g'
		}
	});
	const missingYieldResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/simple-vinaigrette' },
		async () =>
			new Response(missingYieldHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(missingYieldResult.recipe.nutrition.calories, 0);
	assert.equal(missingYieldResult.recipe.nutritionStale, true);
	assert.ok(
		missingYieldResult.assumptions.includes(
			'Skipped page nutrition because servings were not listed on the page; defaulted to 0 for review.'
		)
	);

	const microdataInferredYieldHtml = `<!doctype html>
<html>
  <body>
    <article itemscope itemtype="https://schema.org/Recipe">
      <h1 itemprop="name">Microdata Loaf</h1>
      <meta itemprop="recipeYield" content="1 loaf">
      <ul>
        <li itemprop="recipeIngredient">3 cups bread flour</li>
        <li itemprop="recipeIngredient">1.25 cups water</li>
      </ul>
      <div itemprop="recipeInstructions">Mix, proof, and bake until golden.</div>
      <div itemprop="nutrition" itemscope itemtype="https://schema.org/NutritionInformation">
        <meta itemprop="servingSize" content="1 serving">
        <span itemprop="calories">1,600 calories</span>
      </div>
    </article>
  </body>
</html>`;
	const microdataSkippedResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/microdata-loaf', notes: 'Add sesame seeds on top' },
		async () =>
			new Response(microdataInferredYieldHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(microdataSkippedResult.recipe.nutrition.calories, 0);
	assert.equal(microdataSkippedResult.recipe.nutritionStale, true);
	assert.ok(
		microdataSkippedResult.assumptions.includes(
			'Skipped page nutrition because yield "1 loaf" does not state a serving count; defaulted to 0 for review.'
		)
	);
	assert.ok(
		microdataSkippedResult.assumptions.includes(
			'Note (not applied without AI): Add sesame seeds on top'
		)
	);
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
		unit: 'can (15 oz)',
		note: 'drained and rinsed',
		section: 'For the base'
	});

	const kitchen = createNewUserState();
	kitchen.recipes = [{ ...beanChili, saved: true }];
	kitchen.pantry = [
		{ id: 'p-beans', name: 'Black Beans', quantity: 2, unit: 'can (15 oz)', category: 'Pantry' },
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
			{ name: 'black beans', quantity: 1, unit: 'can (15 oz)' },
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
	for (let warmup = 0; warmup < 3; warmup++) {
		parseRecipeIngredientLine(adversarial);
	}
	const adversarialDurationsMs: number[] = [];
	let parsedAdversarial = parseRecipeIngredientLine(adversarial);
	for (let sample = 0; sample < 7; sample++) {
		const start = performance.now();
		parsedAdversarial = parseRecipeIngredientLine(adversarial);
		adversarialDurationsMs.push(performance.now() - start);
	}
	adversarialDurationsMs.sort((a, b) => a - b);
	const adversarialP50Ms = adversarialDurationsMs[Math.floor(adversarialDurationsMs.length / 2)];
	assert.ok(
		adversarialP50Ms < 100,
		`expected linear-time parse p50 (<100ms), got ${adversarialP50Ms.toFixed(2)}ms`
	);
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
			unit: 'can (15 oz)',
			note: 'drained and rinsed',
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

test('parseRecipeServings and importRecipeFromUrl rank multi-part yields, default batch/dimension/mass/volume yields to 4, and gate single-serving nutrition across JSON-LD and HTML5 microdata', async () => {
	assert.deepEqual(parseRecipeServings('1 loaf, 10 slices'), { servings: 10, inferred: false });
	assert.deepEqual(parseRecipeServings('1 loaf (10-12 slices)'), { servings: 10, inferred: false });
	assert.deepEqual(parseRecipeServings('6 to 8 servings'), { servings: 6, inferred: false });
	assert.deepEqual(parseRecipeServings('Serves 6-8'), { servings: 6, inferred: false });
	assert.deepEqual(parseRecipeServings('1 pan (Serves: 8)'), { servings: 8, inferred: false });
	assert.deepEqual(parseRecipeServings('1 loaf'), { servings: 4, inferred: true });
	assert.deepEqual(parseRecipeServings('One 9-inch pie'), { servings: 4, inferred: true });
	assert.deepEqual(parseRecipeServings('Makes 500 ml'), { servings: 4, inferred: true });
	assert.deepEqual(parseRecipeServings('Yields 750 g'), { servings: 4, inferred: true });

	// 1. Multi-part ["1 loaf", "10 slices"] keeps "1 slice" nutrition at 10 servings.
	const slicedLoafHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Banana Walnut Loaf',
		recipeYield: ['1 loaf', '10 slices'],
		totalTime: 'PT60M',
		recipeIngredient: ['2 cups all-purpose flour', '3 ripe bananas'],
		recipeInstructions: ['Mix batter.', 'Bake until a tester comes out clean.'],
		nutrition: {
			'@type': 'NutritionInformation',
			servingSize: '1 slice',
			calories: '215 calories',
			fatContent: '7 g',
			saturatedFatContent: '1.5 g',
			sodiumContent: '180 mg',
			carbohydrateContent: '35 g',
			fiberContent: '3 g',
			sugarContent: '16 g',
			proteinContent: '4 g'
		}
	});
	const slicedLoaf = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/banana-loaf' },
		async () =>
			new Response(slicedLoafHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(slicedLoaf.recipe.servings, 10);
	assert.equal(slicedLoaf.recipe.nutrition.calories, 215);
	assert.equal(slicedLoaf.recipe.nutrition.protein, 4);
	assert.equal(slicedLoaf.recipe.nutritionStale, undefined);
	assert.equal(
		slicedLoaf.assumptions.some((note) => /Servings were not listed/i.test(note)),
		false
	);

	// 2. QuantitativeValue { value: 1, unitText: "loaf" } defaults to 4 inferred servings and skips whole-loaf calories.
	for (const wholeLoafNutrition of [
		{ '@type': 'NutritionInformation', servingSize: '1 loaf', calories: '1850 calories' },
		{ '@type': 'NutritionInformation', servingSize: '1', calories: '1850 calories' },
		{ '@type': 'NutritionInformation', servingSize: '1 serving', calories: '1850 calories' },
		{ '@type': 'NutritionInformation', calories: '1850 calories' }
	]) {
		const wholeLoafHtml = structuredPageHtml({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Brioche Loaf',
			recipeYield: { '@type': 'QuantitativeValue', value: 1, unitText: 'loaf' },
			totalTime: 'PT90M',
			recipeIngredient: ['500 g bread flour', '100 g butter'],
			recipeInstructions: ['Knead enriched dough.', 'Proof and bake.'],
			nutrition: wholeLoafNutrition
		});
		const wholeLoaf = await importRecipeFromUrl(
			{ url: 'https://recipes.example.com/brioche-loaf' },
			async () =>
				new Response(wholeLoafHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		);
		assert.equal(wholeLoaf.recipe.servings, 4);
		assert.equal(wholeLoaf.recipe.nutrition.calories, 0);
		assert.equal(wholeLoaf.recipe.nutritionStale, true);
		assert.ok(wholeLoaf.assumptions.some((note) => /defaulted to 4 servings/i.test(note)));
		assert.ok(wholeLoaf.assumptions.some((note) => /Skipped page nutrition/i.test(note)));
	}

	// 3. Quantitative range yields, "1 pan (Serves: 8)", and pan-size/mass/volume yields scale accurately without 8x or 0.008x errors.
	const rangeHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Baked Enchiladas',
		recipeYield: { '@type': 'QuantitativeValue', minValue: 6, maxValue: 8, unitText: 'servings' },
		totalTime: 'PT40M',
		recipeIngredient: ['2 cups red enchilada sauce'],
		recipeInstructions: ['Roll and bake.']
	});
	const rangeImported = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/enchiladas' },
		async () => new Response(rangeHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(rangeImported.recipe.servings, 6);

	const panHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Sheet-Pan Lasagna',
		recipeYield: '1 pan (Serves: 8)',
		totalTime: 'PT50M',
		recipeIngredient: ['1 lb ricotta'],
		recipeInstructions: ['Layer and bake.']
	});
	const panImported = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/sheet-pan-lasagna' },
		async () => new Response(panHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(panImported.recipe.servings, 8);
	const panShopping = buildShoppingList(
		[panImported.recipe],
		[],
		[
			{
				id: 'm-pan',
				date: '2026-11-25',
				slot: 'dinner',
				recipeId: panImported.recipe.id,
				servings: 8
			}
		],
		new Date('2026-11-25T12:00:00Z')
	);
	assert.equal(panShopping[0]?.quantity, 1);
	assert.equal(panShopping[0]?.unit, 'lb');

	for (const batchYield of ['One 9-inch pie', 'Makes 500 ml', 'Yields 750 g']) {
		const batchHtml = structuredPageHtml({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: `Batch Recipe (${batchYield})`,
			recipeYield: batchYield,
			totalTime: 'PT25M',
			recipeIngredient: ['200 g sugar'],
			recipeInstructions: ['Simmer and cool.']
		});
		const batchImported = await importRecipeFromUrl(
			{ url: 'https://recipes.example.com/batch-recipe' },
			async () => new Response(batchHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		);
		assert.equal(batchImported.recipe.servings, 4, `expected 4 servings for ${batchYield}`);
		assert.ok(
			batchImported.assumptions.some((note) => /defaulted to 4 servings/i.test(note)),
			`expected review note for ${batchYield}`
		);
		const batchShopping = buildShoppingList(
			[batchImported.recipe],
			[],
			[
				{
					id: 'm-batch',
					date: '2026-11-25',
					slot: 'dinner',
					recipeId: batchImported.recipe.id,
					servings: 4
				}
			],
			new Date('2026-11-25T12:00:00Z')
		);
		assert.equal(batchShopping[0]?.quantity, 200);
		assert.equal(batchShopping[0]?.unit, 'g');
	}
});

test('POST /api/recipe-import extracts PropertyValue, UN/CEFACT unitCode, and ItemList ingredients without HTTP 422 or AI calls', async () => {
	const member = await backend.registerUser(
		'Structured Schema Cook',
		'structured-schema-cook@example.test',
		'a strong structured schema password'
	);

	const propertyValueHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'PropertyValue Focaccia',
		recipeYield: { '@type': 'QuantitativeValue', value: 8, unitText: 'servings' },
		totalTime: 'PT45M',
		recipeIngredient: [
			{ '@type': 'PropertyValue', name: 'bread flour', value: 500, unitCode: 'GRM' },
			{ '@type': 'PropertyValue', name: 'warm water', value: 400, unitCode: 'MLT' },
			{ '@type': 'PropertyValue', name: 'extra-virgin olive oil', value: 3, unitCode: 'G24' },
			{ '@type': 'PropertyValue', name: 'instant yeast', value: 2, unitCode: 'G25' },
			{ '@type': 'PropertyValue', name: 'rosemary', value: 4, unitText: 'sprigs', unitCode: 'C62' },
			{ '@type': 'PropertyValue', name: 'flaky sea salt', value: 'to taste' }
		],
		recipeInstructions: ['Mix dough and proof.', 'Dimple with olive oil and bake.']
	});

	const itemListHtml = structuredPageHtml({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'ItemList Lentil Soup',
		recipeYield: '4 servings',
		totalTime: 'PT35M',
		recipeIngredient: {
			'@type': 'ItemList',
			itemListElement: [
				{ '@type': 'ListItem', position: 1, name: '1-1/2 cups red lentils' },
				{ '@type': 'ListItem', position: 2, item: '4 cups vegetable broth' },
				{
					'@type': 'ListItem',
					position: 3,
					item: {
						'@type': 'PropertyValue',
						name: 'carrots',
						minValue: 2,
						maxValue: 3,
						unitCode: 'C62'
					}
				}
			]
		},
		recipeInstructions: ['Simmer lentils, broth, and carrots until tender.']
	});

	let aiCalls = 0;
	const pvRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.71',
			user: member.user,
			body: { url: 'https://recipes.example.com/pv-focaccia' },
			fetcher: async () => {
				aiCalls += 1;
				throw new Error('AI must not be called for PropertyValue recipes');
			}
		}) as never,
		{
			pageFetcher: async () =>
				new Response(propertyValueHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(pvRes.status, 200);
	const pvPayload = await pvRes.json();
	assert.equal(pvPayload.recipe.servings, 8);
	assert.deepEqual(pvPayload.recipe.ingredients, [
		{ name: 'bread flour', quantity: 500, unit: 'g' },
		{ name: 'warm water', quantity: 400, unit: 'ml' },
		{ name: 'extra-virgin olive oil', quantity: 3, unit: 'tbsp' },
		{ name: 'instant yeast', quantity: 2, unit: 'tsp' },
		{ name: 'rosemary', quantity: 4, unit: 'sprig' },
		{ name: 'flaky sea salt', quantity: 1, unit: 'pinch', note: 'to taste' }
	]);

	const ilRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.72',
			user: member.user,
			body: { url: 'https://recipes.example.com/itemlist-soup' },
			fetcher: async () => {
				aiCalls += 1;
				throw new Error('AI must not be called for ItemList recipes');
			}
		}) as never,
		{
			pageFetcher: async () =>
				new Response(itemListHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(ilRes.status, 200);
	const ilPayload = await ilRes.json();
	assert.deepEqual(ilPayload.recipe.ingredients, [
		{ name: 'red lentils', quantity: 1.5, unit: 'cup' },
		{ name: 'vegetable broth', quantity: 4, unit: 'cup' },
		{ name: 'carrots', quantity: 2, unit: 'each' }
	]);

	// Verify #204 HTML5 microdata lookup shares the exact same structured QuantitativeValue, PropertyValue, ItemList, and #177 serving-basis rules.
	const microdataStructuredHtml = `<!doctype html>
<html><body>
  <article itemscope itemtype="https://schema.org/Recipe">
    <h1 itemprop="name">Microdata Banana Loaf</h1>
    <meta itemprop="recipeYield" content="1 9-inch loaf">
    <span itemprop="recipeYield" itemscope itemtype="https://schema.org/QuantitativeValue">
      <data itemprop="value" value="10">10</data>
      <meta itemprop="unitCode" content="SL">
    </span>
    <time itemprop="totalTime" datetime="PT55M">55m</time>
    <ul itemprop="recipeIngredient">
      <li itemprop="itemListElement" itemscope itemtype="https://schema.org/PropertyValue">
        <span itemprop="value">250</span>
        <meta itemprop="unitCode" content="GRM">
        <span itemprop="name">spelt flour</span>
      </li>
      <li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
        <div itemprop="item" itemscope itemtype="https://schema.org/PropertyValue">
          <span itemprop="minValue">2</span>
          <span itemprop="maxValue">3</span>
          <meta itemprop="unitCode" content="G24">
          <span itemprop="name">maple syrup</span>
        </div>
      </li>
      <li itemprop="itemListElement">1 (15-ounce) can chickpeas, drained</li>
      <li itemprop="itemListElement" itemscope itemtype="https://schema.org/PropertyValue">
        <meta itemprop="quantity" content="1">
        <meta itemprop="unit" content="packages (14 oz)">
        <span itemprop="name">firm tofu</span>
      </li>
    </ul>
    <ol itemprop="recipeInstructions">
      <li itemprop="itemListElement">Whisk dry and wet ingredients.</li>
      <li itemprop="itemListElement">Bake until golden.</li>
    </ol>
    <div itemprop="nutrition" itemscope itemtype="https://schema.org/NutritionInformation">
      <span itemprop="servingSize" itemscope itemtype="https://schema.org/QuantitativeValue">
        <meta itemprop="value" content="1">
        <meta itemprop="unitCode" content="SL">
      </span>
      <span itemprop="calories" itemscope itemtype="https://schema.org/QuantitativeValue">
        <meta itemprop="value" content="210">
        <meta itemprop="unitText" content="calories">
      </span>
      <span itemprop="fatContent" itemscope itemtype="https://schema.org/QuantitativeValue">
        <meta itemprop="value" content="6">
        <meta itemprop="unitCode" content="GRM">
      </span>
      <span itemprop="saturatedFatContent">1 g</span>
      <span itemprop="sodiumContent" itemscope itemtype="https://schema.org/QuantitativeValue">
        <meta itemprop="value" content="190">
        <meta itemprop="unitCode" content="MGM">
      </span>
      <span itemprop="carbohydrateContent">33 g</span>
      <span itemprop="fiberContent">4 g</span>
      <span itemprop="sugarContent">11 g</span>
      <span itemprop="proteinContent">6 g</span>
    </div>
  </article>
</body></html>`;

	const mdRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.100.73',
			user: member.user,
			body: { url: 'https://recipes.example.com/microdata-structured-loaf' },
			fetcher: async () => {
				aiCalls += 1;
				throw new Error('AI must not be called for structured microdata recipes');
			}
		}) as never,
		{
			pageFetcher: async () =>
				new Response(microdataStructuredHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);
	assert.equal(mdRes.status, 200);
	const mdPayload = await mdRes.json();
	assert.equal(mdPayload.recipe.servings, 10);
	assert.equal(mdPayload.recipe.nutritionStale, undefined);
	assert.equal(mdPayload.recipe.nutrition.calories, 210);
	assert.equal(mdPayload.recipe.nutrition.sodium, 190);
	assert.deepEqual(mdPayload.recipe.ingredients, [
		{ name: 'spelt flour', quantity: 250, unit: 'g' },
		{ name: 'maple syrup', quantity: 2, unit: 'tbsp' },
		{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)', note: 'drained' },
		{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)' }
	]);
	assert.deepEqual(
		buildShoppingList(
			[mdPayload.recipe],
			[
				{ id: 'md-flour', name: 'spelt flour', quantity: 500, unit: 'g', category: 'Pantry' },
				{
					id: 'md-maple',
					name: 'maple syrup',
					quantity: 60,
					unit: 'ml',
					category: 'Oils & condiments'
				},
				{
					id: 'md-wrong-can',
					name: 'chickpeas',
					quantity: 2,
					unit: 'can (28 oz)',
					category: 'Canned goods'
				},
				{
					id: 'md-wrong-pkg',
					name: 'firm tofu',
					quantity: 2,
					unit: 'package (16 oz)',
					category: 'Proteins'
				}
			],
			[
				{
					id: 'md-meal',
					date: '2026-11-26',
					slot: 'dinner',
					recipeId: mdPayload.recipe.id,
					servings: 10
				}
			],
			new Date('2026-11-26T12:00:00Z')
		).map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[
			{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)' },
			{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)' }
		]
	);

	// Microdata with unresolved batch-only QuantitativeValue yield ("1 loaf") skips whole-batch nutrition per #177.
	const mdUnresolvedLoafHtml = microdataStructuredHtml.replace(
		/<span itemprop="recipeYield"[\s\S]*?<\/span>/,
		''
	);
	const mdUnresolved = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/microdata-unresolved-loaf' },
		async () =>
			new Response(mdUnresolvedLoafHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(mdUnresolved.recipe.servings, 4);
	assert.equal(mdUnresolved.recipe.nutrition.calories, 0);
	assert.equal(mdUnresolved.recipe.nutritionStale, true);
	assert.ok(mdUnresolved.assumptions.some((note) => /defaulted to 4 servings/i.test(note)));
	assert.ok(mdUnresolved.assumptions.some((note) => /Skipped page nutrition/i.test(note)));

	assert.equal(aiCalls, 0);
});

test('parseRecipeIngredientLine and buildStructuredRecipeDraft handle frasl entities, hyphenated/slash/multi-word units, multipliers, container weights, headers, and stocked deductions', () => {
	const cases = [
		{
			line: '1&frasl;2 cup whole milk',
			expected: { quantity: 0.5, unit: 'cup', name: 'whole milk' },
			inferred: false
		},
		{
			line: '1 1&frasl;2 tbsp maple syrup',
			expected: { quantity: 1.5, unit: 'tbsp', name: 'maple syrup' },
			inferred: false
		},
		{
			line: '1¹⁄₂ tsp ground cumin',
			expected: { quantity: 1.5, unit: 'tsp', name: 'ground cumin' },
			inferred: false
		},
		{
			line: '2-pound beef chuck roast, cut into chunks',
			expected: { quantity: 2, unit: 'lb', name: 'beef chuck roast', note: 'cut into chunks' },
			inferred: false
		},
		{
			line: '28-ounce can crushed tomatoes',
			expected: { quantity: 28, unit: 'oz', name: 'crushed tomatoes' },
			inferred: false
		},
		{
			line: '1 (15-ounce) can chickpeas, drained and rinsed',
			expected: {
				quantity: 1,
				unit: 'can (15 oz)',
				name: 'chickpeas',
				note: 'drained and rinsed'
			},
			inferred: false
		},
		{
			line: '2 cans (14.5 ounces, drained) diced tomatoes',
			expected: { quantity: 2, unit: 'can (14.5 oz)', name: 'diced tomatoes', note: 'drained' },
			inferred: false
		},
		{
			line: '1 can (drained and rinsed) black beans',
			expected: { quantity: 1, unit: 'can', name: 'black beans', note: 'drained and rinsed' },
			inferred: false
		},
		{
			line: '1 can (drained) of chickpeas',
			expected: { quantity: 1, unit: 'can', name: 'chickpeas', note: 'drained' },
			inferred: false
		},
		{
			line: '2 x 400g chopped tomatoes',
			expected: { quantity: 800, unit: 'g', name: 'chopped tomatoes' },
			inferred: false
		},
		{
			line: '2 &times; 400g tins chopped tomatoes',
			expected: { quantity: 800, unit: 'g', name: 'chopped tomatoes' },
			inferred: false
		},
		{
			line: '225g/8oz unsalted butter, softened',
			expected: { quantity: 225, unit: 'g', name: 'unsalted butter', note: 'softened' },
			inferred: false
		},
		{
			line: '1 cup / 120g all-purpose flour',
			expected: { quantity: 1, unit: 'cup', name: 'all-purpose flour' },
			inferred: false
		},
		{
			line: '1 to 1-1/2 cups vegetable broth',
			expected: { quantity: 1, unit: 'cup', name: 'vegetable broth' },
			inferred: false
		},
		{
			line: '2 US fluid ounces fresh lime juice',
			expected: { quantity: 2, unit: 'fl oz', name: 'fresh lime juice' },
			inferred: false
		},
		{
			line: '1 firmly packed cup dark brown sugar',
			expected: { quantity: 1, unit: 'cup', name: 'dark brown sugar' },
			inferred: false
		},
		{
			line: '1 (14-ounce) package extra-firm tofu, pressed',
			expected: {
				quantity: 1,
				unit: 'package (14 oz)',
				name: 'extra-firm tofu',
				note: 'pressed'
			},
			inferred: false
		},
		{
			line: '1 14-ounce package firm tofu',
			expected: { quantity: 1, unit: 'package (14 oz)', name: 'firm tofu' },
			inferred: false
		},
		{
			line: '2 (4-ounce) sticks unsalted butter',
			expected: { quantity: 8, unit: 'oz', name: 'unsalted butter' },
			inferred: false
		},
		{
			line: '1 (10-ounce) bag baby spinach',
			expected: { quantity: 1, unit: 'bag (10 oz)', name: 'baby spinach' },
			inferred: false
		},
		{
			line: '2 jars of marinara',
			expected: { quantity: 2, unit: 'jar', name: 'marinara' },
			inferred: false
		},
		{
			line: '1 package rice noodles',
			expected: { quantity: 1, unit: 'package', name: 'rice noodles' },
			inferred: false
		}
	];

	for (const entry of cases) {
		const parsed = parseRecipeIngredientLine(entry.line);
		assert.deepEqual(parsed.ingredient, entry.expected, `failed for line: ${entry.line}`);
		assert.equal(Boolean(parsed.inferredNote), entry.inferred, `note mismatch for: ${entry.line}`);
	}

	const { recipe } = buildStructuredRecipeDraft(
		{
			title: 'Braised Tofu Marinara Skillet',
			description: 'Weeknight tofu braised in crushed tomatoes and marinara.',
			image: 'https://cdn.example.com/tofu-marinara.jpg',
			yield: '1 skillet (Serves: 4)',
			time: 30,
			ingredients: [
				'Sauce:',
				'28-ounce can crushed tomatoes',
				'2 jars of marinara',
				'1 to 1-1/2 cups vegetable broth',
				'For the dressing',
				'1 (14 oz) firm tofu, cubed',
				'4 sprigs fresh thyme'
			],
			steps: [
				'Simmer crushed tomatoes, marinara, and broth.',
				'Add tofu and thyme until heated through.'
			]
		},
		'https://recipes.example.com/tofu-marinara'
	);

	assert.equal(recipe.servings, 4);
	assert.deepEqual(
		recipe.ingredients.map((item) => item.name),
		['crushed tomatoes', 'marinara', 'vegetable broth', 'firm tofu', 'fresh thyme']
	);
	assert.deepEqual(
		recipe.ingredients.map((item) => item.section),
		['Sauce', 'Sauce', 'Sauce', 'For the dressing', 'For the dressing']
	);

	// Gram stock covers ounce measurements, ml stock covers cups, and plural jars/sprigs cover singular counts.
	const pantry = [
		{ id: 'p-tomatoes', name: 'crushed tomatoes', quantity: 800, unit: 'g', category: 'Pantry' },
		{ id: 'p-marinara', name: 'marinara', quantity: 2, unit: 'jars', category: 'Pantry' },
		{ id: 'p-broth', name: 'vegetable broth', quantity: 250, unit: 'ml', category: 'Pantry' },
		{ id: 'p-tofu', name: 'firm tofu', quantity: 400, unit: 'g', category: 'Protein' },
		{ id: 'p-thyme', name: 'thyme', quantity: 6, unit: 'sprigs', category: 'Produce' }
	];
	const meals = [
		{ id: 'm-tofu', date: '2026-11-26', slot: 'dinner' as const, recipeId: recipe.id, servings: 4 }
	];
	const shopping = buildShoppingList([recipe], pantry, meals, new Date('2026-11-26T12:00:00Z'));
	assert.deepEqual(shopping, []);

	// Explicitly sized imported packages match same-size pantry lots and never match a different package size by accident.
	const { recipe: sizedPackageRecipe } = buildStructuredRecipeDraft(
		{
			title: 'Chickpea & Tofu Curry',
			description: 'Sized package curry.',
			image: '',
			yield: '4 servings',
			time: 25,
			ingredients: [
				'1 (15-ounce) can chickpeas, drained and rinsed',
				'1 (14-ounce) package firm tofu, cubed'
			],
			steps: ['Simmer chickpeas and tofu in curry sauce.']
		},
		'https://recipes.example.com/sized-curry'
	);
	assert.deepEqual(sizedPackageRecipe.ingredients, [
		{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)', note: 'drained and rinsed' },
		{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)', note: 'cubed' }
	]);
	const wrongSizePantry = [
		{ id: 'wrong-can', name: 'chickpeas', quantity: 3, unit: 'can (28 oz)', category: 'Canned' },
		{
			id: 'wrong-pkg',
			name: 'firm tofu',
			quantity: 2,
			unit: 'package (16 oz)',
			category: 'Protein'
		}
	];
	const curryMeals = [
		{
			id: 'm-curry',
			date: '2026-11-26',
			slot: 'dinner' as const,
			recipeId: sizedPackageRecipe.id,
			servings: 4
		}
	];
	assert.deepEqual(
		buildShoppingList(
			[sizedPackageRecipe],
			wrongSizePantry,
			curryMeals,
			new Date('2026-11-26T12:00:00Z')
		).map(({ name, quantity, unit }) => ({ name, quantity, unit })),
		[
			{ name: 'chickpeas', quantity: 1, unit: 'can (15 oz)' },
			{ name: 'firm tofu', quantity: 1, unit: 'package (14 oz)' }
		]
	);
	assert.deepEqual(
		buildShoppingList(
			[sizedPackageRecipe],
			[
				{
					id: 'ok-can',
					name: 'garbanzo beans',
					quantity: 1,
					unit: 'cans (15 ounces)',
					category: 'Canned'
				},
				{
					id: 'ok-pkg',
					name: 'firm tofu',
					quantity: 1,
					unit: 'packages (14-oz)',
					category: 'Protein'
				}
			],
			curryMeals,
			new Date('2026-11-26T12:00:00Z')
		),
		[]
	);

	const kitchenState = createNewUserState();
	kitchenState.recipes = [{ ...recipe, saved: true }];
	kitchenState.pantry = pantry;
	kitchenState.meals = meals;
	const afterCooking = completeMeal(
		kitchenState,
		'm-tofu',
		{ deductPantry: true, leftoverServings: 0 },
		new Date('2026-11-26T18:30:00Z')
	);

	assert.ok(afterCooking.pantry.find((i) => i.id === 'p-tomatoes')!.quantity < 10);
	assert.equal(afterCooking.pantry.find((i) => i.id === 'p-marinara')!.quantity, 0);
	assert.ok(afterCooking.pantry.find((i) => i.id === 'p-broth')!.quantity < 15);
	assert.ok(afterCooking.pantry.find((i) => i.id === 'p-tofu')!.quantity < 5);
	assert.equal(afterCooking.pantry.find((i) => i.id === 'p-thyme')!.quantity, 2);

	// Preserves #160 culinary shopping units on partial bulk/cross-system pantry and checked offsets.
	const partialShopping = buildShoppingList(
		[recipe],
		[
			{ id: 'p-tofu-lb', name: 'firm tofu', quantity: 0.5, unit: 'lb', category: 'Protein' },
			{
				id: 'p-broth-gal',
				name: 'vegetable broth',
				quantity: 0.0546875,
				unit: 'gal',
				category: 'Pantry'
			},
			{ id: 'p-marinara-1', name: 'marinara', quantity: 1, unit: 'jars', category: 'Pantry' }
		],
		meals,
		new Date('2026-11-26T12:00:00Z')
	);
	const tofuShortage = partialShopping.find((item) => item.name === 'firm tofu');
	assert.deepEqual(tofuShortage && { unit: tofuShortage.unit, quantity: tofuShortage.quantity }, {
		unit: 'oz',
		quantity: 6
	});
	const brothShortage = partialShopping.find((item) => item.name === 'vegetable broth');
	assert.deepEqual(
		brothShortage && { unit: brothShortage.unit, quantity: brothShortage.quantity },
		{
			unit: 'tbsp',
			quantity: 2
		}
	);
	const marinaraShortage = partialShopping.find((item) => item.name === 'marinara');
	assert.deepEqual(
		marinaraShortage && { unit: marinaraShortage.unit, quantity: marinaraShortage.quantity },
		{ unit: 'jar', quantity: 1 }
	);

	const crossSystemBroth = buildShoppingList(
		[recipe],
		[{ id: 'p-broth-ml', name: 'vegetable broth', quantity: 100, unit: 'ml', category: 'Pantry' }],
		meals,
		new Date('2026-11-26T12:00:00Z')
	).find((item) => item.name === 'vegetable broth');
	assert.equal(crossSystemBroth?.unit, 'cup');
	assert.equal(crossSystemBroth?.quantity, 0.577325);
	assert.equal(formatRecipeQuantity(crossSystemBroth!.quantity), '0.58');

	const reconciledWithCheckedLb = reconcileShoppingList(
		[
			{
				id: 'checked-tomatoes-lb',
				name: 'crushed tomatoes',
				quantity: 1,
				unit: 'lb',
				checked: true,
				sourceKey: 'week:2026-11-23'
			}
		],
		partialShopping,
		'week:2026-11-23'
	);
	const remainingTomatoes = reconciledWithCheckedLb.find(
		(item) => !item.checked && item.name === 'crushed tomatoes'
	);
	assert.deepEqual(
		remainingTomatoes && { unit: remainingTomatoes.unit, quantity: remainingTomatoes.quantity },
		{ unit: 'oz', quantity: 12 }
	);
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

test('parseStructuredRecipeText extracts structured recipe text locally without network or AI and returns null on freeform prompts, single ingredients, or URLs', () => {
	const headedText = [
		'Crispy Smashed Potatoes with Herbed Yogurt',
		'Golden baby potatoes over lemony garlic yogurt.',
		'Servings: 6',
		'Total Time: 1 hr 15 min',
		'',
		'Ingredients:',
		'- 1 1/2 lb baby potatoes',
		'- 1/2 cup Greek yogurt',
		'- ½ tsp sea salt',
		'- 2 cloves garlic, minced',
		'',
		'Instructions:',
		'1. Boil potatoes until fork-tender.',
		'2) Smash on an oiled sheet pan and roast until crisp.',
		'3. Spoon over garlic yogurt and serve.'
	].join('\n');

	const extracted = parseStructuredRecipeText(headedText);
	assert.ok(extracted);
	assert.equal(extracted.recipe.title, 'Crispy Smashed Potatoes with Herbed Yogurt');
	assert.equal(extracted.recipe.description, 'Golden baby potatoes over lemony garlic yogurt.');
	assert.equal(extracted.recipe.servings, 6);
	assert.equal(extracted.recipe.time, 75);
	assert.equal(extracted.recipe.provenance, 'manual');
	assert.equal(extracted.recipe.saved, false);
	assert.equal(extracted.recipe.nutritionStale, true);
	assert.deepEqual(extracted.recipe.ingredients, [
		{ name: 'baby potatoes', quantity: 1.5, unit: 'lb' },
		{ name: 'Greek yogurt', quantity: 0.5, unit: 'cup' },
		{ name: 'sea salt', quantity: 0.5, unit: 'tsp' },
		{ name: 'garlic', quantity: 2, unit: 'clove', note: 'minced' }
	]);
	assert.deepEqual(extracted.recipe.steps, [
		'Boil potatoes until fork-tender.',
		'Smash on an oiled sheet pan and roast until crisp.',
		'Spoon over garlic yogurt and serve.'
	]);
	assert.ok(
		backend.validateAppState({
			...createNewUserState(),
			recipes: [{ ...extracted.recipe, saved: true }]
		})
	);

	const headerlessNumbered = [
		'Quick Garlic Couscous',
		'1 cup dry couscous',
		'1 1/4 cups vegetable broth',
		'1 tbsp olive oil',
		'1. Bring broth and olive oil to a boil.',
		'2. Stir in couscous, cover, and steam 5 minutes.'
	].join('\n');
	const extractedHeaderless = parseStructuredRecipeText(headerlessNumbered);
	assert.ok(extractedHeaderless);
	assert.equal(extractedHeaderless.recipe.title, 'Quick Garlic Couscous');
	assert.equal(extractedHeaderless.recipe.ingredients.length, 3);
	assert.equal(extractedHeaderless.recipe.steps.length, 2);
	assert.equal(extractedHeaderless.recipe.provenance, 'manual');

	for (const nonStructured of [
		'',
		'   ',
		'Make a cozy autumn dinner with sweet potatoes and sage',
		'2 cups all-purpose flour',
		'https://recipes.example.com/herbed-soup',
		'https://recipes.example.com/herbed-soup\nhalve the garlic and skip cilantro',
		'1 cup lentils, simmer 20 min',
		'x'.repeat(24_001)
	]) {
		assert.equal(parseStructuredRecipeText(nonStructured), null);
	}

	const withBareSourceUrl = parseStructuredRecipeText(
		[
			'https://recipes.example.com/herbed-soup',
			'Herbed Water Broth',
			'Prep: 15 min · Whisk herbs into warm water.',
			'Ingredients:',
			'1 cup water',
			'1 pinch sea salt',
			'Steps:',
			'1. Boil gently.'
		].join('\n')
	);
	assert.ok(withBareSourceUrl);
	assert.equal(withBareSourceUrl.recipe.title, 'Herbed Water Broth');
	assert.equal(withBareSourceUrl.recipe.description, 'Prep: 15 min · Whisk herbs into warm water.');
	assert.equal(withBareSourceUrl.recipe.time, 30);
	assert.equal(withBareSourceUrl.recipe.source, 'https://recipes.example.com/herbed-soup');

	const sharedText = formatRecipeShareText({
		id: 'shared-1',
		title: 'Lemon Herb Orzo',
		description: 'Bright weeknight skillet orzo.',
		image: '',
		time: 25,
		servings: 3,
		cuisine: 'Mediterranean',
		difficulty: 'Easy',
		tags: ['weeknight', 'vegetarian'],
		ingredients: [
			{ name: 'orzo', quantity: 1.5, unit: 'cup' },
			{ name: 'lemon juice', quantity: 2, unit: 'tbsp' }
		],
		steps: ['Toast orzo in olive oil.', 'Simmer with broth and finish with lemon juice.'],
		nutrition: {
			calories: 320,
			fat: 8,
			saturatedFat: 1,
			sodium: 410,
			carbs: 52,
			fiber: 3,
			sugar: 2,
			protein: 9
		},
		source: 'https://recipes.example.com/lemon-orzo',
		sourceName: 'Grandma Rose',
		saved: true
	});
	const roundTrippedShare = parseStructuredRecipeText(sharedText);
	assert.ok(roundTrippedShare);
	assert.equal(roundTrippedShare.recipe.title, 'Lemon Herb Orzo');
	assert.equal(roundTrippedShare.recipe.description, 'Bright weeknight skillet orzo.');
	assert.equal(roundTrippedShare.recipe.time, 25);
	assert.equal(roundTrippedShare.recipe.servings, 3);
	assert.equal(roundTrippedShare.recipe.cuisine, 'Mediterranean');
	assert.equal(roundTrippedShare.recipe.difficulty, 'Easy');
	assert.deepEqual(roundTrippedShare.recipe.tags, ['weeknight', 'vegetarian']);
	assert.equal(roundTrippedShare.recipe.source, 'https://recipes.example.com/lemon-orzo');
	assert.equal(roundTrippedShare.recipe.sourceName, 'Grandma Rose');
	assert.deepEqual(roundTrippedShare.recipe.ingredients, [
		{ name: 'orzo', quantity: 1.5, unit: 'cup' },
		{ name: 'lemon juice', quantity: 2, unit: 'tbsp' }
	]);
	assert.deepEqual(roundTrippedShare.recipe.steps, [
		'Toast orzo in olive oil.',
		'Simmer with broth and finish with lemon juice.'
	]);

	const overnightSharedText = formatRecipeShareText({
		id: 'shared-overnight',
		title: 'Overnight Chia Oats',
		description: 'Stir oats and chill overnight.',
		image: '',
		prepTime: 10,
		cookTime: 0,
		time: 490,
		servings: 2,
		cuisine: 'International',
		difficulty: 'Easy',
		tags: ['breakfast', 'make-ahead'],
		ingredients: [
			{ name: 'rolled oats', quantity: 1, unit: 'cup' },
			{ name: 'milk', quantity: 1, unit: 'cup' }
		],
		steps: ['Stir ingredients in jars.', 'Refrigerate overnight for 8 hours.'],
		nutrition: {
			calories: 280,
			fat: 6,
			saturatedFat: 2,
			sodium: 90,
			carbs: 44,
			fiber: 7,
			sugar: 8,
			protein: 11
		},
		saved: true
	});
	const roundTrippedOvernight = parseStructuredRecipeText(overnightSharedText);
	assert.ok(roundTrippedOvernight);
	assert.equal(roundTrippedOvernight.recipe.prepTime, 10);
	assert.equal(roundTrippedOvernight.recipe.cookTime, 0);
	assert.equal(roundTrippedOvernight.recipe.time, 490);
	assert.equal(roundTrippedOvernight.recipe.servings, 2);
	assert.equal(roundTrippedOvernight.recipe.difficulty, 'Easy');
	const sectionedShareText = formatRecipeShareText({
		id: 'shared-sectioned',
		title: 'Sunday Cinnamon Rolls',
		description: 'Soft brioche rolls with cream cheese glaze.',
		image: '',
		time: 90,
		servings: 8,
		cuisine: 'American',
		difficulty: 'Medium',
		tags: ['baking'],
		ingredients: [
			{ name: 'all-purpose flour', quantity: 3.5, unit: 'cup', note: 'sifted', section: 'Dough' },
			{ name: 'cream cheese', quantity: 4, unit: 'oz', note: 'softened', section: 'Frosting' }
		],
		steps: ['Knead dough until smooth.', 'Bake rolls and spread frosting warm.'],
		stepSections: ['Dough', 'Bake & Frost'],
		nutrition: {
			calories: 380,
			fat: 11,
			saturatedFat: 6,
			sodium: 290,
			carbs: 62,
			fiber: 2,
			sugar: 21,
			protein: 7
		},
		saved: true
	});
	const roundTrippedSectioned = parseStructuredRecipeText(sectionedShareText);
	assert.ok(roundTrippedSectioned);
	assert.deepEqual(roundTrippedSectioned.recipe.ingredients, [
		{ name: 'all-purpose flour', quantity: 3.5, unit: 'cup', note: 'sifted', section: 'Dough' },
		{ name: 'cream cheese', quantity: 4, unit: 'oz', note: 'softened', section: 'Frosting' }
	]);
	assert.deepEqual(roundTrippedSectioned.recipe.steps, [
		'Knead dough until smooth.',
		'Bake rolls and spread frosting warm.'
	]);
	assert.deepEqual(roundTrippedSectioned.recipe.stepSections, ['Dough', 'Bake & Frost']);
});

test('parseStructuredRecipeText honors #177 colon headers, yield container rules, and #226 bracketed category markers in linear time', () => {
	assert.equal(isSectionHeaderLine('For the glaze:'), true);
	assert.equal(isSectionHeaderLine('[Produce]'), true);
	assert.equal(isSectionHeaderLine('- [Dairy, eggs]'), true);
	assert.equal(isSectionHeaderLine('[]'), true);
	assert.equal(isStepsSectionHeading('Directions:'), true);
	assert.deepEqual(normalizeSteps(['1. Simmer gently.', 'Step 2: Plate.', '• Garnish.']), [
		'Simmer gently.',
		'Plate.',
		'Garnish.'
	]);

	const bracketAndColonRecipe = [
		'Avocado Cheddar Melt',
		'Yield: 1 loaf',
		'Ingredients:',
		'[Produce]',
		'- 2 avocados [Produce]',
		'For the filling:',
		'- [Dairy, eggs]',
		'[]',
		'- 1/2 lb sharp cheddar [Dairy, eggs]',
		'- 1 pinch chili flakes [spices [smoked]]',
		'Directions:',
		'[Assembly]',
		'1. Mash avocados with chili flakes.',
		'2. Melt cheddar over toast.'
	].join('\n');

	const loafParsed = parseStructuredRecipeText(bracketAndColonRecipe);
	assert.ok(loafParsed);
	assert.equal(loafParsed.recipe.servings, 4);
	assert.equal(loafParsed.recipe.nutritionStale, true);
	assert.equal(
		shouldOpenDraftNutrition(loafParsed.recipe, createDraftBaseline(loafParsed.recipe)),
		true
	);
	assert.ok(loafParsed.assumptions.some((note) => /Servings were not listed/i.test(note)));
	assert.deepEqual(loafParsed.recipe.ingredients, [
		{ name: 'avocados', quantity: 2, unit: 'each' },
		{ name: 'sharp cheddar', quantity: 0.5, unit: 'lb', section: 'For the filling' },
		{
			name: 'chili flakes [spices [smoked]]',
			quantity: 1,
			unit: 'pinch',
			section: 'For the filling'
		}
	]);
	assert.deepEqual(loafParsed.recipe.steps, [
		'Mash avocados with chili flakes.',
		'Melt cheddar over toast.'
	]);

	const slicedLoafParsed = parseStructuredRecipeText(
		bracketAndColonRecipe.replace('Yield: 1 loaf', 'Yield: 1 loaf, 12 slices')
	);
	assert.ok(slicedLoafParsed);
	assert.equal(slicedLoafParsed.recipe.servings, 12);
	assert.equal(
		slicedLoafParsed.assumptions.some((note) => /Servings were not listed/i.test(note)),
		false
	);

	const allColonHeadersText = [
		'Two-Part Pastry',
		'Servings: 4',
		'Ingredients:',
		'Batter:',
		'Glaze:',
		'Steps:',
		'1. Bake batter and brush glaze.'
	].join('\n');
	const allColonParsed = parseStructuredRecipeText(allColonHeadersText);
	assert.ok(allColonParsed);
	assert.deepEqual(
		allColonParsed.recipe.ingredients.map((item) => item.name),
		['Batter', 'Glaze']
	);

	const pathologicalLine = `1 cup flour ${'['.repeat(20_000)}`;
	for (let warmup = 0; warmup < 5; warmup++) {
		parseRecipeIngredientLine(pathologicalLine);
	}
	const bracketDurationsMs: number[] = [];
	let parsedPathological = parseRecipeIngredientLine(pathologicalLine);
	for (let sample = 0; sample < 15; sample++) {
		const startedAt = performance.now();
		parsedPathological = parseRecipeIngredientLine(pathologicalLine);
		bracketDurationsMs.push(performance.now() - startedAt);
	}
	bracketDurationsMs.sort((a, b) => a - b);
	const bracketP50Ms = bracketDurationsMs[Math.floor(bracketDurationsMs.length / 2)];
	assert.equal(parsedPathological.ingredient.quantity, 1);
	assert.equal(parsedPathological.ingredient.unit, 'cup');
	assert.ok(
		bracketP50Ms < 50,
		`expected linear bracket scan p50 under 50ms, got ${bracketP50Ms.toFixed(2)}ms`
	);
});

test('#160 culinary shopping units and #97 meal planning with opt-in fractional pantry deductions compose with #211 quantity parser, step paste, and local text import', () => {
	const extracted = parseStructuredRecipeText(
		[
			'Herbed Chickpea Skillet',
			'Servings: 4',
			'Time: 25 min',
			'Ingredients:',
			'1/2 cup olive oil [Oils]',
			'2 cloves garlic',
			'Instructions:',
			'1. Warm oil.'
		].join('\n')
	);
	assert.ok(extracted);

	const draft = structuredClone(extracted.recipe);
	const baseline = createDraftBaseline(draft);
	const updatedQty = parseDraftIngredientQuantity('1/3');
	assert.equal(updatedQty, 0.333333);
	draft.ingredients[0].quantity = updatedQty!;

	const pastedSteps = applyPastedSteps(draft.steps, '1. Simmer garlic in olive oil.\n2. Serve.');
	assert.equal(pastedSteps.ok, true);
	if (!pastedSteps.ok) return;
	draft.steps = pastedSteps.steps;

	const validated = validateRecipeDraft(draft, { baseline, assumptions: extracted.assumptions });
	assert.equal(validated.ok, true);
	if (!validated.ok) return;

	const now = new Date('2026-12-05T18:30:00.000Z');
	let state = createNewUserState();
	state.pantry = [
		{ id: 'p-oil', name: 'olive oil', quantity: 1, unit: 'cup', category: 'Oils' },
		{ id: 'p-garlic', name: 'garlic', quantity: 5, unit: 'clove', category: 'Produce' }
	];
	const savedRecipe = { ...validated.recipe, saved: true };
	state.recipes = [savedRecipe];

	state = upsertMeal(
		state,
		{
			id: 'meal-skillet',
			date: '2026-12-05',
			slot: 'Dinner',
			recipeId: savedRecipe.id,
			servings: 6
		},
		now
	);
	state = refreshRecipeShopping(state, savedRecipe.id, now, { force: true });

	const directShopping = buildShoppingList([savedRecipe], [], state.meals, now);
	assert.deepEqual(
		directShopping.map((item) => ({ name: item.name, unit: item.unit, quantity: item.quantity })),
		[
			{ name: 'garlic', unit: 'clove', quantity: 3 },
			{ name: 'olive oil', unit: 'cup', quantity: 0.5 }
		]
	);

	// Completing without pantry deduction leaves pantry untouched.
	const withoutDeduction = completeMeal(
		state,
		'meal-skillet',
		{ deductPantry: false, leftoverServings: 0 },
		now
	);
	assert.equal(withoutDeduction.pantry[0].quantity, 1);
	assert.equal(withoutDeduction.pantry[1].quantity, 5);

	// Completing with opt-in pantry deduction subtracts scaled fractional quantities with 6-decimal precision (1 - 0.333333 * 1.5 = 0.500001).
	const withDeduction = completeMeal(
		state,
		'meal-skillet',
		{ deductPantry: true, leftoverServings: 0 },
		now
	);
	assert.equal(withDeduction.pantry[0].quantity, 0.500001);
	assert.equal(withDeduction.pantry[1].quantity, 2);
	assert.ok(backend.validateAppState(withDeduction));
});

test('importRecipeFromUrl retains credential-free HTTPS og:image covers up to 4,000 chars when JSON-LD lacks an image', async () => {
	const basePrefix = 'https://cdn.example.com/covers/';
	const longCover = `${basePrefix}${'c'.repeat(4_000 - basePrefix.length)}`;
	assert.equal(longCover.length, 4_000);

	// 1. Structured JSON-LD without image falls back to <meta property="og:image"> (including 4,000-char URLs).
	const structuredWithOgHtml = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Herb Focaccia',
			recipeYield: '6 servings',
			totalTime: 'PT40M',
			recipeIngredient: ['500 g bread flour', '2 tbsp olive oil'],
			recipeInstructions: ['Dimple dough with olive oil.', 'Bake until golden.']
		},
		`<template><meta property="og:image" content="https://cdn.example.com/ignored-template.jpg"></template>
		 <meta property="og:image" content="http://cdn.example.com/insecure.jpg">
		 <meta property="og:image:secure_url" content="${longCover}">`
	);
	const structuredOg = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/focaccia' },
		async () =>
			new Response(structuredWithOgHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(structuredOg.recipe.image, longCover);

	// 2. Unstructured AI fallback resolves relative og:image over HTTPS and rejects credentialed or oversized URLs.
	const unstructuredRelativeOgHtml = `<!doctype html><html><head>
		<meta property="og:image" content="https://user:pass@cdn.example.com/secret.jpg">
		<meta property="og:image" content="${longCover}x">
		<meta property="og:image" content="/media/pan-sauce.jpg?w=1200&amp;fit=crop">
	</head><body><article><h1>Shallot Pan Sauce</h1><p>Simmer shallots with stock and butter.</p></article></body></html>`;

	const mockModelDraft = () =>
		Response.json({
			choices: [
				{
					message: {
						content: JSON.stringify({
							title: 'Shallot Pan Sauce',
							description: 'Quick savory pan sauce.',
							image: '',
							time: 10,
							servings: 2,
							difficulty: 'Easy',
							cuisine: 'French',
							tags: ['Sauce'],
							ingredients: [{ name: 'shallot', quantity: 1, unit: 'piece' }],
							steps: ['Simmer shallots and whisk in butter.'],
							nutrition: {
								calories: 120,
								fat: 11,
								saturatedFat: 7,
								sodium: 180,
								carbs: 4,
								fiber: 0,
								sugar: 1,
								protein: 1
							},
							assumptions: []
						})
					}
				}
			]
		});

	const aiFallbackOg = await importRecipeFromUrl(
		{
			url: 'https://recipes.example.com/pan-sauce',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-test',
				fetcher: async () => mockModelDraft()
			})
		},
		async () =>
			new Response(unstructuredRelativeOgHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(
		aiFallbackOg.recipe.image,
		'https://recipes.example.com/media/pan-sauce.jpg?w=1200&fit=crop'
	);

	// 3. Pure http://, credentialed, or local/private og:image leaves recipe.image empty.
	const badOgHtml = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Plain Broth',
			recipeYield: '2 servings',
			totalTime: 'PT20M',
			recipeIngredient: ['4 cups water', '1 tsp salt'],
			recipeInstructions: ['Simmer gently.']
		},
		`<meta property="og:image" content="http://cdn.example.com/plain.jpg">
		 <meta property="og:image" content="https://user:pass@cdn.example.com/plain.jpg">
		 <meta property="og:image" content="https://localhost/internal.jpg">
		 <meta property="og:image" content="https://127.0.0.1/internal.jpg">`
	);
	const rejectedOg = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/plain-broth' },
		async () => new Response(badOgHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(rejectedOg.recipe.image, '');
});

test('POST /api/ai standalone capture URL fetch failures consume zero ai-user rate-limit slots across personal and ChatGPT connections', async (t) => {
	const quotaUser = await backend.registerUser(
		'Quota Guard Cook',
		'quota-guard@example.test',
		'a strong quota guard password'
	);
	const grant = storage.saveChatGPTAccount({
		userId: quotaUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'quota-guard-subject',
		email: 'quota-guard@example.test',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'expired-chatgpt-access-token',
			refreshToken: 'chatgpt-refresh-token',
			idToken: 'chatgpt-id-token',
			codexAccountId: 'acct-quota-guard'
		},
		expiresAt: Date.now() - 60_000,
		earliestRefreshAt: 0
	});
	let oauthRefreshCalls = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		oauthRefreshCalls += 1;
		throw new Error('OAuth token refresh must not run on failed standalone URL fetch or 429');
	});

	// Pre-consume 29 of the 30 hourly ai-user slots so only 1 slot remains.
	for (let i = 0; i < 29; i += 1) {
		backend.consumeRateLimit(`ai-user:${quotaUser.user.id}`, 30, 60 * 60 * 1000);
	}

	let providerCalls = 0;
	const failingStatuses = [502, 415, 422];
	for (const failStatus of failingStatuses) {
		const personalFailRes = await aiRoute.POST(
			createRouteEvent({
				url: 'https://kitchen.example.test/api/ai',
				ip: '198.51.100.88',
				user: quotaUser.user,
				body: {
					action: 'capture',
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-personal',
					url: 'https://blocked.example.com/recipe',
					reasoning: { effort: 'medium' }
				},
				fetcher: async () => {
					providerCalls += 1;
					throw new Error('provider should not be called when standalone URL fetch fails');
				}
			}) as never,
			{
				pageFetcher: async () => {
					if (failStatus === 502) return new Response('Forbidden', { status: 403 });
					if (failStatus === 415) {
						return new Response('{}', {
							status: 200,
							headers: { 'content-type': 'application/json' }
						});
					}
					return new Response('<html><body></body></html>', {
						status: 200,
						headers: { 'content-type': 'text/html' }
					});
				}
			}
		);
		assert.equal(personalFailRes.status, failStatus);
	}

	// ChatGPT connection standalone URL fetch failure also consumes zero ai-user slots.
	const chatgptFailRes = await aiRoute.POST(
		createRouteEvent({
			url: 'https://kitchen.example.test/api/ai',
			ip: '198.51.100.88',
			user: quotaUser.user,
			body: {
				action: 'capture',
				provider: 'chatgpt',
				model: 'gpt-5.4',
				connectionId: grant.id,
				url: 'https://blocked.example.com/chatgpt-recipe'
			},
			fetcher: async () => {
				providerCalls += 1;
				throw new Error('ChatGPT should not be called when standalone URL fetch fails');
			}
		}) as never,
		{
			pageFetcher: async () => new Response('Blocked', { status: 403 })
		}
	);
	assert.equal(chatgptFailRes.status, 502);
	assert.equal(providerCalls, 0);

	// The single remaining 30th slot is still available for a real model capture!
	const successRes = await aiRoute.POST(
		createRouteEvent({
			url: 'https://kitchen.example.test/api/ai',
			ip: '198.51.100.88',
			user: quotaUser.user,
			body: {
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-personal',
				prompt: '2 eggs, 1 tbsp butter. Scramble gently.'
			},
			fetcher: async () => {
				providerCalls += 1;
				return Response.json({
					choices: [
						{
							message: {
								content: JSON.stringify({
									title: 'Soft Scrambled Eggs',
									description: 'Creamy eggs.',
									image: '',
									time: 5,
									servings: 1,
									difficulty: 'Easy',
									cuisine: 'French',
									tags: ['Breakfast'],
									ingredients: [
										{ name: 'eggs', quantity: 2, unit: 'piece' },
										{ name: 'butter', quantity: 1, unit: 'tbsp' }
									],
									steps: ['Whisk eggs and cook gently in butter.'],
									nutrition: {
										calories: 240,
										fat: 19,
										saturatedFat: 9,
										sodium: 190,
										carbs: 1,
										fiber: 0,
										sugar: 1,
										protein: 13
									},
									assumptions: []
								})
							}
						}
					]
				});
			}
		}) as never
	);
	assert.equal(successRes.status, 200);
	assert.equal(providerCalls, 1);

	// And now the 31st model call hits the 429 rate limit (including ChatGPT before OAuth refresh).
	const exhaustedRes = await aiRoute.POST(
		createRouteEvent({
			url: 'https://kitchen.example.test/api/ai',
			ip: '198.51.100.88',
			user: quotaUser.user,
			body: {
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-personal',
				prompt: '1 cup oats'
			}
		}) as never
	);
	assert.equal(exhaustedRes.status, 429);

	const exhaustedChatgptRes = await aiRoute.POST(
		createRouteEvent({
			url: 'https://kitchen.example.test/api/ai',
			ip: '198.51.100.88',
			user: quotaUser.user,
			body: {
				action: 'capture',
				provider: 'chatgpt',
				model: 'gpt-5.4',
				connectionId: grant.id,
				prompt: '1 cup oats'
			}
		}) as never
	);
	assert.equal(exhaustedChatgptRes.status, 429);
	assert.equal(oauthRefreshCalls, 0);
});

test('extractMetaRecipeImage preserves #207 Twitter image metadata aliases alongside Open Graph with OG precedence and zero remote image fetches', async () => {
	const metaUser = await backend.registerUser(
		'Twitter Meta Chef',
		'twitter-meta-chef@example.test',
		'a strong twitter meta chef password'
	);
	const contactedHosts = new Set<string>();

	const makeDraftFetcher =
		(title: string): typeof fetch =>
		async (input) => {
			contactedHosts.add(new URL(String(input)).hostname);
			return Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								title,
								description: 'Extracted draft.',
								image: '',
								time: 20,
								servings: 4,
								difficulty: 'Easy',
								cuisine: 'Mediterranean',
								tags: ['Dinner'],
								ingredients: [{ name: 'olive oil', quantity: 2, unit: 'tbsp' }],
								steps: ['Toss and serve.'],
								nutrition: {
									calories: 210,
									fat: 14,
									saturatedFat: 2,
									sodium: 180,
									carbs: 16,
									fiber: 2,
									sugar: 2,
									protein: 4
								},
								assumptions: []
							})
						}
					}
				]
			});
		};

	// 1. Structured page with <meta name="twitter:image"> (after ignored <noscript> and invalid http:// og:image) resolves relative path.
	const twitterNameHtml = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Roasted Pepper Crostini',
			recipeYield: '4 servings',
			totalTime: 'PT20M',
			recipeIngredient: ['1 baguette', '2 roasted red peppers'],
			recipeInstructions: ['Toast slices and top with peppers.']
		},
		`<noscript><meta property="og:image" content="https://images-cdn.example.com/noscript.jpg"></noscript>
		 <meta property="og:image" content="http://images-cdn.example.com/insecure.jpg">
		 <meta property="og:image" content="https://images-cdn.example.com:8443/custom-port.jpg">
		 <meta name="twitter:image" content="/covers/crostini.jpg?fit=crop&amp;w=1200">`
	);
	const twitterNameRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.102.10',
			user: metaUser.user,
			body: { url: 'https://recipes.example.com/crostini' },
			fetcher: makeDraftFetcher('Roasted Pepper Crostini')
		}) as never,
		{
			pageFetcher: async (url) => {
				contactedHosts.add(new URL(url).hostname);
				return new Response(twitterNameHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				});
			}
		}
	);
	assert.equal(twitterNameRes.status, 200);
	assert.equal(
		(await twitterNameRes.json()).recipe.image,
		'https://recipes.example.com/covers/crostini.jpg?fit=crop&w=1200'
	);

	// 2. Open Graph takes precedence even when a valid twitter:image:src appears earlier in <head>.
	const ogPrecedenceHtml = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Charred Broccolini',
			recipeYield: '4 servings',
			totalTime: 'PT15M',
			recipeIngredient: ['1 bunch broccolini', '1 lemon'],
			recipeInstructions: ['Char broccolini and squeeze lemon over top.']
		},
		`<meta name="twitter:image:src" content="https://images-cdn.example.com/twitter-card.jpg">
		 <meta property="og:image:url" content="https://images-cdn.example.com/og-preferred.jpg">`
	);
	const ogPrecedenceRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.102.11',
			user: metaUser.user,
			body: { url: 'https://recipes.example.com/broccolini' }
		}) as never,
		{
			pageFetcher: async (url) => {
				contactedHosts.add(new URL(url).hostname);
				return new Response(ogPrecedenceHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				});
			}
		}
	);
	assert.equal(ogPrecedenceRes.status, 200);
	assert.equal(
		(await ogPrecedenceRes.json()).recipe.image,
		'https://images-cdn.example.com/og-preferred.jpg'
	);

	// 3. Unstructured capture on POST /api/ai also extracts twitter:image:src and twitter:image:url without fetching the image host.
	const unstructuredTwitterSrcHtml = `<!doctype html><html><head>
		<meta property="twitter:image:src" content="https://images-cdn.example.com/shakshuka-card.webp">
	</head><body><article><h1>Green Shakshuka</h1><p>Simmer spinach, herbs, and eggs in olive oil.</p></article></body></html>`;
	const aiTwitterRes = await aiRoute.POST(
		createRouteEvent({
			url: 'https://kitchen.example.test/api/ai',
			ip: '198.51.102.12',
			user: metaUser.user,
			body: {
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-twitter-meta',
				url: 'https://recipes.example.com/green-shakshuka'
			},
			fetcher: makeDraftFetcher('Green Shakshuka')
		}) as never,
		{
			pageFetcher: async (url) => {
				contactedHosts.add(new URL(url).hostname);
				return new Response(unstructuredTwitterSrcHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				});
			}
		}
	);
	assert.equal(aiTwitterRes.status, 200);
	assert.equal(
		(await aiTwitterRes.json()).recipe.image,
		'https://images-cdn.example.com/shakshuka-card.webp'
	);

	// Remote cover images are never fetched by the server.
	assert.equal(contactedHosts.has('images-cdn.example.com'), false);
	assert.deepEqual([...contactedHosts].sort(), ['api.openai.com', 'recipes.example.com']);
});

test('POST /api/recipe-import and POST /api/ai share 3-way fallback classification, #177 stale nutrition handling, and deferred quota/OAuth guards', async (t) => {
	// 1. Direct helper contract: unavailable_page vs rejected_url vs cancelled.
	const preAborted = new AbortController();
	preAborted.abort();
	assert.equal(
		classifyRecipeWebpageFailure(new AIRequestError('Down', 502), preAborted.signal),
		'cancelled'
	);
	assert.equal(
		classifyRecipeWebpageFailure(
			new AIRequestError('The AI request was cancelled.', 499, { code: 'request_cancelled' })
		),
		'cancelled'
	);
	assert.equal(
		classifyRecipeWebpageFailure(
			new AIRequestError('Recipe page URL must resolve to a public address.', 400)
		),
		'rejected_url'
	);
	assert.equal(
		classifyRecipeWebpageFailure(new AIRequestError('Recipe page returned status 403.', 502)),
		'unavailable_page'
	);
	assert.equal(
		shouldFallbackFromRecipeWebpageFailure(
			new AIRequestError('Recipe page returned status 403.', 502),
			{ hasFallbackInput: false }
		),
		false
	);
	assert.equal(
		shouldFallbackFromRecipeWebpageFailure(
			new AIRequestError('Recipe page returned status 403.', 502),
			{ hasFallbackInput: true }
		),
		true
	);
	assert.equal(
		shouldFallbackFromRecipeWebpageFailure(
			new AIRequestError('Recipe page URL must resolve to a public address.', 400),
			{ hasFallbackInput: true }
		),
		false
	);
	assert.equal(
		shouldFallbackFromRecipeWebpageFailure(
			new AIRequestError('The AI request was cancelled.', 499, { code: 'request_cancelled' }),
			{ hasFallbackInput: true }
		),
		false
	);

	const sharedUser = await backend.registerUser(
		'Shared Fallback Chef',
		'shared-fallback-chef@example.test',
		'a strong shared fallback chef password'
	);
	const expiredGrant = storage.saveChatGPTAccount({
		userId: sharedUser.user.id,
		mode: 'local',
		clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
		subject: 'shared-fallback-subject:acct',
		email: 'shared-fallback-chef@example.test',
		scopes: ['codex.subscription'],
		credentials: {
			accessToken: 'expired-shared-access-token',
			refreshToken: 'shared-refresh-token',
			idToken: 'shared-id-token',
			codexAccountId: 'acct-shared-fallback'
		},
		expiresAt: Date.now() - 60_000,
		earliestRefreshAt: 0
	});

	let oauthRefreshCalls = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		oauthRefreshCalls += 1;
		return Response.json({
			access_token: 'refreshed-shared-access-token',
			refresh_token: 'refreshed-shared-refresh-token',
			expires_in: 3600
		});
	});

	const zeroMacroDraft = (title: string) => ({
		title,
		description: 'Fallback draft from user notes.',
		image: 'https://hallucinated.example.com/ignore-me.jpg',
		time: 30,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Comfort',
		tags: ['Dinner'],
		ingredients: [
			{ name: 'lentils', quantity: 1, unit: 'cup' },
			{ name: 'vegetable broth', quantity: 4, unit: 'cup' }
		],
		steps: ['Simmer lentils in broth until tender.'],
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
		assumptions: [
			'Links in recipe text were not fetched; use Recipe link to import a webpage and verify these AI-estimated details.',
			'Assumed brown lentils.'
		]
	});

	let providerCalls = 0;
	const zeroMacroProvider: typeof fetch = async () => {
		providerCalls += 1;
		return Response.json({
			choices: [{ message: { content: JSON.stringify(zeroMacroDraft('Red Lentil Soup')) } }]
		});
	};

	// 2. #177 reconciliation on link-and-notes structured page: container yield ("1 loaf") skips page nutrition,
	//    sets nutritionStale: true, opens nutrition disclosure, strips duplicate page title, and keeps user cooking note without AI.
	const ambiguousLoafHtml = `<!doctype html><html><head>
		<title>Rosemary Olive Oil Loaf | Example Bakery</title>
		<meta name="twitter:image" content="https://images-cdn.example.com/rosemary-loaf.jpg">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Rosemary Olive Oil Loaf',
			recipeYield: '1 loaf',
			totalTime: 'PT55M',
			recipeIngredient: ['3 cups bread flour', '2 tbsp rosemary'],
			recipeInstructions: ['Mix dough.', 'Bake until golden.'],
			nutrition: {
				'@type': 'NutritionInformation',
				calories: '480 kcal',
				fatContent: '14 g',
				saturatedFatContent: '2 g',
				sodiumContent: '510 mg',
				carbohydrateContent: '74 g',
				fiberContent: '4 g',
				sugarContent: '3 g',
				proteinContent: '12 g'
			}
		})}</script>
	</head><body><h1>Rosemary Olive Oil Loaf</h1></body></html>`;

	const structuredLoafRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.103.10',
			user: sharedUser.user,
			body: {
				url: 'https://bakery.example.com/rosemary-loaf',
				notes: 'Rosemary Olive Oil Loaf | Example Bakery\nBrush crust with flaky salt.',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: expiredGrant.id
			},
			fetcher: zeroMacroProvider
		}) as never,
		{
			pageFetcher: async () =>
				new Response(ambiguousLoafHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(structuredLoafRes.status, 200);
	assert.equal(providerCalls, 0);
	assert.equal(oauthRefreshCalls, 0);
	const structuredLoafBody = await structuredLoafRes.json();
	assert.equal(structuredLoafBody.recipe.servings, 4);
	assert.equal(structuredLoafBody.recipe.nutrition.calories, 0);
	assert.equal(structuredLoafBody.recipe.nutritionStale, true);
	assert.equal(
		shouldOpenDraftNutrition(
			structuredLoafBody.recipe,
			createDraftBaseline(structuredLoafBody.recipe)
		),
		true
	);
	assert.equal(structuredLoafBody.recipe.image, 'https://images-cdn.example.com/rosemary-loaf.jpg');
	assert.ok(
		structuredLoafBody.assumptions.some((note: string) => /Skipped page nutrition/i.test(note))
	);
	assert.ok(
		structuredLoafBody.assumptions.some((note: string) => /Brush crust with flaky salt/i.test(note))
	);
	assert.equal(
		structuredLoafBody.assumptions.some((note: string) => /Example Bakery/i.test(note)),
		false
	);

	// 3. Standalone unavailable page on POST /api/recipe-import (including expired ChatGPT grant) fails with 502,
	//    consuming 0 ai-user slots and 0 OAuth refreshes.
	const standaloneFailRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.103.11',
			user: sharedUser.user,
			body: {
				url: 'https://blocked.example.com/lentil-soup',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: expiredGrant.id
			},
			fetcher: zeroMacroProvider
		}) as never,
		{
			pageFetcher: async () => new Response('Blocked by WAF', { status: 403 })
		}
	);
	assert.equal(standaloneFailRes.status, 502);
	assert.equal(providerCalls, 0);
	assert.equal(oauthRefreshCalls, 0);

	// 4. Unavailable page WITH notes/text falls back identically on BOTH POST /api/recipe-import and POST /api/ai,
	//    preserving source, setting provenance: 'ai-generated', omitting UNFETCHED_LINK_WARNING, and marking zero nutrition stale (#177).
	for (const routeKind of ['recipe-import', 'ai'] as const) {
		const res =
			routeKind === 'recipe-import'
				? await recipeImportRoute.POST(
						createRouteEvent({
							ip: '198.51.103.12',
							user: sharedUser.user,
							body: {
								url: 'https://blocked.example.com/lentil-soup',
								notes: '1 cup red lentils, 4 cups vegetable broth. Simmer 25 minutes.',
								provider: 'openai',
								model: 'gpt-4o-mini',
								apiKey: 'sk-shared-fallback'
							},
							fetcher: zeroMacroProvider
						}) as never,
						{ pageFetcher: async () => new Response('Blocked', { status: 403 }) }
					)
				: await aiRoute.POST(
						createRouteEvent({
							url: 'https://kitchen.example.test/api/ai',
							ip: '198.51.103.13',
							user: sharedUser.user,
							body: {
								action: 'capture',
								url: 'https://blocked.example.com/lentil-soup',
								prompt: '1 cup red lentils, 4 cups vegetable broth. Simmer 25 minutes.',
								provider: 'openai',
								model: 'gpt-4o-mini',
								apiKey: 'sk-shared-fallback'
							},
							fetcher: zeroMacroProvider
						}) as never,
						{ pageFetcher: async () => new Response('Blocked', { status: 403 }) }
					);
		assert.equal(res.status, 200, `expected 200 fallback on ${routeKind}`);
		const payload = await res.json();
		assert.equal(payload.recipe.source, 'https://blocked.example.com/lentil-soup');
		assert.equal(payload.recipe.provenance, 'ai-generated');
		assert.equal(payload.recipe.image, '');
		assert.equal(payload.recipe.nutritionStale, true);
		assert.equal(
			shouldOpenDraftNutrition(payload.recipe, createDraftBaseline(payload.recipe)),
			true
		);
		assert.ok(
			payload.assumptions.some((note: string) => /Could not read the linked webpage/i.test(note))
		);
		assert.equal(
			payload.assumptions.some((note: string) => /not fetched/i.test(note)),
			false
		);
	}
	assert.equal(providerCalls, 2);

	// 5. Rejected URLs (400: HTTP scheme, credentials, custom port, private DNS, redirect to metadata IP)
	//    NEVER fall back on EITHER route even when notes/prompt are present.
	const callsBeforeRejected = providerCalls;
	for (const rejectedCase of [
		{ url: 'http://recipes.example.com/lentil-soup', dns: '93.184.216.34', redirect: false },
		{
			url: 'https://user:pass@recipes.example.com/lentil-soup',
			dns: '93.184.216.34',
			redirect: false
		},
		{ url: 'https://recipes.example.com:8443/lentil-soup', dns: '93.184.216.34', redirect: false },
		{ url: 'https://rebind.example.test/lentil-soup', dns: '10.0.0.25', redirect: false },
		{ url: 'https://public.example.test/shortlink', dns: '93.184.216.34', redirect: true }
	]) {
		const rejectedFetcher: SecureRecipePageFetcher = (targetUrl, signal) =>
			fetchCaptureRecipePage(targetUrl, {
				signal,
				resolveAddresses: async () => [rejectedCase.dns],
				requestPinned: async () =>
					rejectedCase.redirect
						? new Response(null, {
								status: 302,
								headers: { location: 'https://169.254.169.254/latest/meta-data/' }
							})
						: new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
			});

		const importRejectedRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: '198.51.103.14',
				user: sharedUser.user,
				body: {
					url: rejectedCase.url,
					notes: '1 cup lentils, 4 cups broth',
					provider: 'chatgpt',
					model: 'gpt-5-codex',
					connectionId: expiredGrant.id
				},
				fetcher: zeroMacroProvider
			}) as never,
			{ pageFetcher: rejectedFetcher }
		);
		assert.equal(
			importRejectedRes.status,
			400,
			`expected 400 on /api/recipe-import for ${rejectedCase.url}`
		);

		const aiRejectedRes = await aiRoute.POST(
			createRouteEvent({
				url: 'https://kitchen.example.test/api/ai',
				ip: '198.51.103.15',
				user: sharedUser.user,
				body: {
					action: 'capture',
					url: rejectedCase.url,
					prompt: '1 cup lentils, 4 cups broth',
					provider: 'chatgpt',
					model: 'gpt-5-codex',
					connectionId: expiredGrant.id
				},
				fetcher: zeroMacroProvider
			}) as never,
			{ pageFetcher: rejectedFetcher }
		);
		assert.equal(aiRejectedRes.status, 400, `expected 400 on /api/ai for ${rejectedCase.url}`);
	}
	assert.equal(providerCalls, callsBeforeRejected);
	assert.equal(oauthRefreshCalls, 0);

	// 6. Cancellations (mid-fetch AbortController.abort() -> 499 request_cancelled) NEVER fall back on EITHER route even with notes/prompt.
	for (const routeKind of ['recipe-import', 'ai'] as const) {
		const cancelController = new AbortController();
		const abortingPageFetcher: SecureRecipePageFetcher = async () => {
			cancelController.abort();
			throw new Error('socket hang up after abort');
		};
		const cancelledRes =
			routeKind === 'recipe-import'
				? await recipeImportRoute.POST(
						createRouteEvent({
							ip: '198.51.103.16',
							user: sharedUser.user,
							signal: cancelController.signal,
							body: {
								url: 'https://slow.example.com/lentil-soup',
								notes: '1 cup lentils, 4 cups broth',
								provider: 'chatgpt',
								model: 'gpt-5-codex',
								connectionId: expiredGrant.id
							},
							fetcher: zeroMacroProvider
						}) as never,
						{ pageFetcher: abortingPageFetcher }
					)
				: await aiRoute.POST(
						createRouteEvent({
							url: 'https://kitchen.example.test/api/ai',
							ip: '198.51.103.17',
							user: sharedUser.user,
							signal: cancelController.signal,
							body: {
								action: 'capture',
								url: 'https://slow.example.com/lentil-soup',
								prompt: '1 cup lentils, 4 cups broth',
								provider: 'chatgpt',
								model: 'gpt-5-codex',
								connectionId: expiredGrant.id
							},
							fetcher: zeroMacroProvider
						}) as never,
						{ pageFetcher: abortingPageFetcher }
					);
		assert.equal(cancelledRes.status, 499, `expected 499 on ${routeKind}`);
		assert.deepEqual(await cancelledRes.json(), {
			error: 'The AI request was cancelled.',
			code: 'request_cancelled'
		});
	}
	assert.equal(providerCalls, callsBeforeRejected);
	assert.equal(oauthRefreshCalls, 0);

	// 7. Invalid reasoning on expired ChatGPT grant fails with 400 on /api/recipe-import before OAuth refresh or ai-user quota,
	//    while valid link-and-notes fallback refreshes expired ChatGPT OAuth once and succeeds.
	const invalidReasoningRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.103.18',
			user: sharedUser.user,
			body: {
				url: 'https://blocked.example.com/lentil-soup',
				notes: '1 cup lentils, 4 cups broth',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: expiredGrant.id,
				reasoning: { enabled: false, effort: 'low' }
			},
			fetcher: zeroMacroProvider
		}) as never,
		{ pageFetcher: async () => new Response('Blocked', { status: 403 }) }
	);
	assert.equal(invalidReasoningRes.status, 400);
	assert.equal(oauthRefreshCalls, 0);

	let codexFallbackCalls = 0;
	const validChatgptFallbackRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.103.19',
			user: sharedUser.user,
			body: {
				url: 'https://blocked.example.com/lentil-soup',
				notes: '1 cup lentils, 4 cups broth',
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: expiredGrant.id
			},
			fetcher: async () => {
				codexFallbackCalls += 1;
				const sse =
					`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(zeroMacroDraft('Codex Lentil Soup')) })}\r\n\r\n` +
					`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\r\n\r\n` +
					'data: [DONE]\r\n\r\n';
				return new Response(sse, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				});
			}
		}) as never,
		{ pageFetcher: async () => new Response('Blocked', { status: 403 }) }
	);
	assert.equal(validChatgptFallbackRes.status, 200);
	assert.equal(oauthRefreshCalls, 1);
	assert.equal(codexFallbackCalls, 1);
});

test('parseStructuredRecipeText supports webpage caption overrides and requireMeasuredIngredient tagline rejection while keeping link-free paste unchanged', () => {
	// Link-free paste without options still accepts unmeasured multi-line recipes as manual drafts.
	const unmeasuredPaste = [
		'Simple Herb Salad',
		'Ingredients:',
		'Fresh parsley',
		'Mint leaves',
		'Instructions:',
		'Toss herbs gently with lemon.'
	].join('\n');
	const manualDraft = parseStructuredRecipeText(unmeasuredPaste);
	assert.ok(manualDraft);
	assert.equal(manualDraft.recipe.provenance, 'manual');
	assert.ok(
		manualDraft.assumptions.some((note) => /not listed in the pasted text/i.test(note)),
		`expected pasted-text label in assumptions: ${JSON.stringify(manualDraft.assumptions)}`
	);

	// With requireMeasuredIngredient: true, generic taglines (including ones with headings or bullets) return null.
	for (const tagline of [
		'Enjoy the videos and music you love, upload original content, and share it all on VideoHub.',
		unmeasuredPaste,
		[
			'Creator Kitchen Community',
			'Ingredients:',
			'- Seasonal produce inspiration',
			'- Step-by-step video reels',
			'Preparation:',
			'Follow @creatorkitchen for new recipes every Tuesday!'
		].join('\n'),
		['Top 3 Pantry Staples', '- 2 cups jasmine rice', '- 1 tbsp toasted sesame oil'].join('\n')
	]) {
		assert.equal(
			parseStructuredRecipeText(tagline, {
				sourceUrl: 'https://videos.example.com/watch?v=tagline',
				provenance: 'web-import',
				sourceLabel: 'on the page',
				requireMeasuredIngredient: true
			}),
			null
		);
	}

	// Webpage caption with prose intro sentence, fallbackTitle, metaImage, >200-char sourceName with space at boundary, and trailing hashtags.
	const paddedSourceName = `${'Y'.repeat(199)} Extra Channel Suffix`;
	const captionWithIntroAndHashtags = [
		'These glossy 10-minute chili oil noodles are my favorite weeknight comfort meal!',
		'Servings: 2',
		'Prep: 5 min | Cook: 5 min',
		'Ingredients:',
		'- 8 oz fresh wheat noodles',
		'- 4 cloves garlic, minced',
		'- 2 tbsp chili crisp',
		'Instructions:',
		'1. Boil noodles until al dente and drain.',
		'2. Toss hot noodles with minced garlic and chili crisp.',
		'#chilioilnoodles #easyrecipes #weeknightdinner'
	].join('\n');

	const webpageDraft = parseStructuredRecipeText(captionWithIntroAndHashtags, {
		sourceUrl: 'https://videos.example.com/watch?v=chili-noodles',
		image: 'https://cdn.example.com/thumbs/chili-noodles.jpg',
		fallbackTitle: '10-Minute Garlic Chili Oil Noodles',
		sourceName: paddedSourceName,
		provenance: 'web-import',
		sourceLabel: 'on the page',
		requireMeasuredIngredient: true
	});
	assert.ok(webpageDraft);
	assert.equal(webpageDraft.recipe.title, '10-Minute Garlic Chili Oil Noodles');
	assert.equal(
		webpageDraft.recipe.description,
		'These glossy 10-minute chili oil noodles are my favorite weeknight comfort meal!'
	);
	assert.equal(webpageDraft.recipe.provenance, 'web-import');
	assert.equal(webpageDraft.recipe.source, 'https://videos.example.com/watch?v=chili-noodles');
	assert.equal(webpageDraft.recipe.image, 'https://cdn.example.com/thumbs/chili-noodles.jpg');
	assert.equal(webpageDraft.recipe.sourceName, 'Y'.repeat(199));
	assert.equal(webpageDraft.recipe.steps.length, 2);
	assert.equal(
		webpageDraft.recipe.steps.some((step) => step.includes('#easyrecipes')),
		false
	);
	assert.ok(
		webpageDraft.assumptions.some((note) => /not listed on the page/i.test(note)),
		`expected on-the-page label in assumptions: ${JSON.stringify(webpageDraft.assumptions)}`
	);
	assert.ok(
		backend.validateAppState({
			...createNewUserState(),
			recipes: [{ ...webpageDraft.recipe, saved: true }]
		})
	);
});

test('POST /api/recipe-import extracts YouTube VideoObject and Instagram SocialMediaPosting captions locally without AI, handles notes, rejects taglines/empty shells, bounds 40k/20k text, and deduplicates SSR captions in linear time', async () => {
	const socialUser = await backend.registerUser(
		'Social Caption Chef',
		'social-caption-chef@example.test',
		'a strong social caption chef password'
	);

	let aiProviderCalls = 0;
	const makeAiFetcher =
		(onPrompt?: (prompt: string) => void): typeof fetch =>
		async (_input, init) => {
			aiProviderCalls += 1;
			const body = JSON.parse(String(init?.body));
			onPrompt?.(body.messages[1].content);
			return Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								title: 'Crispy Sesame Tofu',
								description: 'Adapted social caption draft.',
								image: 'https://hallucinated.example.com/fake.jpg',
								time: 20,
								servings: 2,
								difficulty: 'Easy',
								cuisine: 'Asian',
								tags: ['Tofu'],
								ingredients: [
									{ name: 'firm tofu', quantity: 14, unit: 'oz' },
									{ name: 'tamari', quantity: 2, unit: 'tbsp' }
								],
								steps: ['Crisp tofu in skillet.', 'Glaze with tamari and sesame oil.'],
								nutrition: {
									calories: 310,
									fat: 16,
									saturatedFat: 2,
									sodium: 580,
									carbs: 14,
									fiber: 3,
									sugar: 4,
									protein: 24
								},
								assumptions: ['Used tamari per user notes.']
							})
						}
					}
				]
			});
		};

	// 1. YouTube VideoObject client shell imports structured description locally with 0 AI calls even when personal AI is supplied.
	const youtubeShellHtml = `<!doctype html><html><head>
		<link rel="canonical" href="https://www.youtube.com/watch?v=yt123">
		<meta property="og:site_name" content="YouTube">
		<meta property="og:title" content="Crispy Garlic Parmesan Potatoes">
		<meta property="og:description" content="Crispy potatoes... (truncated)">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'VideoObject',
			name: 'Crispy Garlic Parmesan Potatoes',
			description: [
				'The crispiest oven-roasted baby potatoes with garlic butter and parmesan!',
				'',
				'Servings: 4',
				'Prep: 10 min | Cook: 35 min',
				'',
				'Ingredients:',
				'- 2 lb baby gold potatoes, halved',
				'- 3 tbsp olive oil',
				'- 4 cloves garlic, minced',
				'- 1/2 cup grated parmesan',
				'',
				'Instructions:',
				'1. Toss halved potatoes with olive oil and salt.',
				'2. Roast cut-side down at 425°F for 30 minutes until crisp.',
				'3. Toss hot potatoes with garlic and grated parmesan.'
			].join('\n'),
			caption: 'English (auto-generated)',
			thumbnailUrl: [
				'http://i.ytimg.com/vi/yt123/insecure.jpg',
				'https://127.0.0.1/vi/yt123/loopback.jpg',
				'https://i.ytimg.com/vi/yt123/maxresdefault.jpg'
			]
		})}</script>
	</head><body><div id="player"></div><script>window.ytplayer = {};</script></body></html>`;

	let pageFetches = 0;
	const ytRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.104.10',
			user: socialUser.user,
			body: {
				url: 'Crispy Garlic Parmesan Potatoes https://www.youtube.com/watch?v=yt123&feature=share',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-unused-on-structured-caption'
			},
			fetcher: makeAiFetcher()
		}) as never,
		{
			pageFetcher: async () => {
				pageFetches += 1;
				return new Response(youtubeShellHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				});
			}
		}
	);
	assert.equal(ytRes.status, 200);
	assert.equal(pageFetches, 1);
	assert.equal(aiProviderCalls, 0);
	const ytPayload = await ytRes.json();
	assert.equal(ytPayload.recipe.title, 'Crispy Garlic Parmesan Potatoes');
	assert.equal(ytPayload.recipe.provenance, 'web-import');
	assert.equal(ytPayload.recipe.source, 'https://www.youtube.com/watch?v=yt123');
	assert.equal(ytPayload.recipe.sourceName, 'YouTube');
	assert.equal(ytPayload.recipe.image, 'https://i.ytimg.com/vi/yt123/maxresdefault.jpg');
	assert.equal(ytPayload.recipe.servings, 4);
	assert.equal(ytPayload.recipe.prepTime, 10);
	assert.equal(ytPayload.recipe.cookTime, 35);
	assert.equal(ytPayload.recipe.time, 45);
	assert.equal(ytPayload.recipe.ingredients.length, 4);
	assert.equal(ytPayload.recipe.steps.length, 3);
	assert.ok(
		backend.validateAppState({
			...createNewUserState(),
			recipes: [{ ...ytPayload.recipe, saved: true }]
		})
	);

	// 2. Instagram SocialMediaPosting with sparse body chrome:
	//    (a) Adjustment notes WITHOUT AI fallback return local web-import draft with notes merged into assumptions (0 AI calls).
	//    (b) Adjustment notes WITH AI fallback invoke AI capture to apply requested adjustments.
	const instagramStructuredHtml = `<!doctype html><html><head>
		<link rel="canonical" href="https://www.instagram.com/reel/Cxyz123/">
		<meta property="og:site_name" content="Instagram">
		<meta property="og:image" content="https://cdn.example.com/ig/sesame-tofu.jpg">
		<meta property="og:title" content="Crispy Sesame Tofu Bowl">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'SocialMediaPosting',
			headline: 'Crispy Sesame Tofu Bowl',
			articleBody: [
				'Crispy Sesame Tofu Bowl',
				'Ingredients:',
				'- 14 oz firm tofu, cubed',
				'- 2 tbsp soy sauce',
				'- 1 tbsp toasted sesame oil',
				'Instructions:',
				'1. Pan-fry cubed tofu until golden on all sides.',
				'2. Toss with soy sauce and toasted sesame oil.'
			].join('\n')
		})}</script>
	</head><body><div>Log in to Instagram • Terms • Privacy</div></body></html>`;

	const igNoAiNotesRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.104.11',
			user: socialUser.user,
			body: {
				url: 'https://www.instagram.com/reel/Cxyz123/?igsh=share',
				notes: 'Crispy Sesame Tofu Bowl\nUse tamari instead of soy sauce.'
			}
		}) as never,
		{
			pageFetcher: async () =>
				new Response(instagramStructuredHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);
	assert.equal(igNoAiNotesRes.status, 200);
	assert.equal(aiProviderCalls, 0);
	const igNoAiPayload = await igNoAiNotesRes.json();
	assert.equal(igNoAiPayload.recipe.provenance, 'web-import');
	assert.equal(igNoAiPayload.recipe.source, 'https://www.instagram.com/reel/Cxyz123/');
	assert.equal(igNoAiPayload.recipe.sourceName, 'Instagram');
	assert.equal(igNoAiPayload.recipe.image, 'https://cdn.example.com/ig/sesame-tofu.jpg');
	assert.ok(
		igNoAiPayload.assumptions.some((note: string) => /Use tamari instead of soy sauce/i.test(note))
	);

	let observedAdaptedPrompt = '';
	const igAiNotesRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.104.12',
			user: socialUser.user,
			body: {
				url: 'https://www.instagram.com/reel/Cxyz123/?igsh=share',
				notes: 'Use tamari instead of soy sauce.',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-adapt-caption'
			},
			fetcher: makeAiFetcher((prompt) => {
				observedAdaptedPrompt = prompt;
			})
		}) as never,
		{
			pageFetcher: async () =>
				new Response(instagramStructuredHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);
	assert.equal(igAiNotesRes.status, 200);
	assert.equal(aiProviderCalls, 1);
	assert.match(
		observedAdaptedPrompt,
		/Page title metadata from the fetched page: "Crispy Sesame Tofu Bowl"/
	);
	assert.match(
		observedAdaptedPrompt,
		/User notes for the fetched recipe: "Use tamari instead of soy sauce\."/
	);
	const igAiPayload = await igAiNotesRes.json();
	assert.equal(igAiPayload.recipe.provenance, 'web-import');
	assert.equal(igAiPayload.recipe.image, 'https://cdn.example.com/ig/sesame-tofu.jpg');
	assert.equal(igAiPayload.recipe.sourceName, 'Instagram');

	// 3. Generic site tagline returns 422 ai_connection_required without AI (never fabricates a draft),
	//    and standalone empty shell returns 422 readable-content error with 0 AI calls.
	const siteTaglineHtml = `<!doctype html><html><head>
		<meta property="og:site_name" content="Instagram">
		<meta property="og:title" content="Instagram">
		<meta property="og:description" content="Create an account or log in to Instagram - Share what you're into with the people who get you.">
	</head><body></body></html>`;
	const taglineRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.104.13',
			user: socialUser.user,
			body: { url: 'https://www.instagram.com/explore/' }
		}) as never,
		{
			pageFetcher: async () =>
				new Response(siteTaglineHtml, { status: 200, headers: { 'content-type': 'text/html' } })
		}
	);
	assert.equal(taglineRes.status, 422);
	assert.equal((await taglineRes.json()).code, 'ai_connection_required');

	const emptyShellWithMetaHtml = `<!doctype html><html><head>
		<link rel="canonical" href="https://www.instagram.com/reel/Cempty/">
		<meta property="og:site_name" content="Instagram">
		<meta property="og:title" content="Instagram Reel">
		<meta property="og:image" content="https://cdn.example.com/ig/empty-shell-cover.jpg">
	</head><body><div id="mount"></div><script>boot();</script></body></html>`;
	const callsBeforeEmpty = aiProviderCalls;
	const standaloneEmptyRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.104.14',
			user: socialUser.user,
			body: {
				url: 'https://www.instagram.com/reel/Cempty/?igsh=1',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-must-not-call'
			},
			fetcher: makeAiFetcher()
		}) as never,
		{
			pageFetcher: async () =>
				new Response(emptyShellWithMetaHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);
	assert.equal(standaloneEmptyRes.status, 422);
	assert.match(
		(await standaloneEmptyRes.json()).error,
		/does not contain readable recipe content/i
	);
	assert.equal(aiProviderCalls, callsBeforeEmpty);

	// Empty shell WITH genuine user notes retains loadedPage.metaImage and canonical loadedPage.sourceUrl.
	const emptyShellNotesRes = await recipeImportRoute.POST(
		createRouteEvent({
			ip: '198.51.104.15',
			user: socialUser.user,
			body: {
				url: 'https://www.instagram.com/reel/Cempty/?igsh=1',
				notes: '14 oz firm tofu, 2 tbsp tamari. Crisp in pan.',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-empty-shell-notes'
			},
			fetcher: makeAiFetcher()
		}) as never,
		{
			pageFetcher: async () =>
				new Response(emptyShellWithMetaHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);
	assert.equal(emptyShellNotesRes.status, 200);
	const emptyShellNotesPayload = await emptyShellNotesRes.json();
	assert.equal(emptyShellNotesPayload.recipe.source, 'https://www.instagram.com/reel/Cempty/');
	assert.equal(
		emptyShellNotesPayload.recipe.image,
		'https://cdn.example.com/ig/empty-shell-cover.jpg'
	);
	assert.equal(emptyShellNotesPayload.recipe.sourceName, 'Instagram');
	assert.equal(emptyShellNotesPayload.recipe.provenance, 'ai-generated');

	// 4. Oversized >40,000-char raw <meta> attribute truncates raw attribute at 40,000 chars and caps combined pageText at 20,000 chars with caption ahead of body chrome.
	const rawAttributePrefix = `Unstructured smoky tofu bowl caption ${'a'.repeat(39_950)}`;
	const rawAttributeOverflowMarker = 'RAW_ATTR_PAST_40K_MARKER';
	const bodyChromeMarker = 'SPARSE_FOOTER_CHROME_MARKER';
	const oversizedMetaHtml = `<!doctype html><html><head>
		<meta name="twitter:title" content="Smoky Tofu Bowl">
		<meta name="twitter:description" content="${rawAttributePrefix}${rawAttributeOverflowMarker}">
	</head><body><p>${bodyChromeMarker} ${'b'.repeat(5_000)}</p></body></html>`;
	let observedTruncatedPrompt = '';
	const truncatedRes = await importRecipeFromUrl(
		{
			url: 'https://social.example.com/post/oversized',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-truncate',
				fetcher: makeAiFetcher((prompt) => {
					observedTruncatedPrompt = prompt;
				})
			})
		},
		async () =>
			new Response(oversizedMetaHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(truncatedRes.recipe.provenance, 'web-import');
	const readableMatch =
		/Readable text from the fetched page: ("[\s\S]*")\nCanonical source URL/.exec(
			observedTruncatedPrompt
		);
	assert.ok(readableMatch);
	const extractedReadableText = JSON.parse(readableMatch[1]) as string;
	assert.ok(extractedReadableText.length <= 20_000);
	assert.match(extractedReadableText, /^Smoky Tofu Bowl\n\nUnstructured smoky tofu bowl caption/);
	assert.equal(extractedReadableText.includes(rawAttributeOverflowMarker), false);
	assert.equal(extractedReadableText.includes(bodyChromeMarker), false);

	// Also verify raw 40,000-char truncation when entities shrink decoded length below 20,000 chars.
	const entityCaption = `Simmer tofu in broth ${'&quot;'.repeat(7_000)}${rawAttributeOverflowMarker}`;
	assert.ok(entityCaption.length > 40_000);
	const entityMetaHtml = `<!doctype html><html><head>
		<meta name="description" content="${entityCaption}">
	</head><body><p>${bodyChromeMarker}</p></body></html>`;
	let observedEntityPrompt = '';
	await importRecipeFromUrl(
		{
			url: 'https://social.example.com/post/entity-cap',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-entity-cap',
				fetcher: makeAiFetcher((prompt) => {
					observedEntityPrompt = prompt;
				})
			})
		},
		async () =>
			new Response(entityMetaHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(observedEntityPrompt.includes(rawAttributeOverflowMarker), false);
	assert.ok(
		observedEntityPrompt.indexOf('Simmer tofu in broth') <
			observedEntityPrompt.indexOf(bodyChromeMarker)
	);

	// 5. Server-rendered page that repeats captionText inside <body> deduplicates captionText before building prompt.
	const repeatedCaption = 'Braise tofu with ginger, scallions, and black vinegar for 12 minutes.';
	const ssrRepeatedHtml = `<!doctype html><html><head>
		<meta property="og:title" content="Black Vinegar Tofu">
		<meta property="og:description" content="${repeatedCaption}">
	</head><body><article><h1>Black Vinegar Tofu</h1><p>${repeatedCaption}</p><p>Serve over steamed rice.</p></article></body></html>`;
	let observedDedupedPrompt = '';
	await importRecipeFromUrl(
		{
			url: 'https://blog.example.com/black-vinegar-tofu',
			authenticated: true,
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-dedupe',
				fetcher: makeAiFetcher((prompt) => {
					observedDedupedPrompt = prompt;
				})
			})
		},
		async () =>
			new Response(ssrRepeatedHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(observedDedupedPrompt.split(repeatedCaption).length - 1, 1);

	// 6. Pathological <meta> attributes scan in linear time (< 50ms) without ReDoS.
	const pathologicalMetaHtml = `<!doctype html><html><head>
		<template><meta property="og:description" content="Ignored template recipe"></template>
		<meta ${'data-x="1" '.repeat(4_000)} property="og:description" content="${'   \t'.repeat(8_000)}Roast carrots with cumin and honey.">
		${'<meta name="keywords" content="a,b,c">'.repeat(1_000)}
	</head><body></body></html>`;
	const runPathologicalMetaScan = () =>
		assert.rejects(
			() =>
				importRecipeFromUrl(
					{ url: 'https://social.example.com/post/pathological' },
					async () =>
						new Response(pathologicalMetaHtml, {
							status: 200,
							headers: { 'content-type': 'text/html' }
						})
				),
			(err: unknown) => err instanceof AIRequestError && err.code === 'ai_connection_required'
		);
	for (let warmup = 0; warmup < 2; warmup++) {
		await runPathologicalMetaScan();
	}
	const metaScanDurationsMs: number[] = [];
	for (let sample = 0; sample < 5; sample++) {
		const startedAt = performance.now();
		await runPathologicalMetaScan();
		metaScanDurationsMs.push(performance.now() - startedAt);
	}
	metaScanDurationsMs.sort((a, b) => a - b);
	const metaScanP50Ms = metaScanDurationsMs[Math.floor(metaScanDurationsMs.length / 2)];
	assert.ok(
		metaScanP50Ms < 100,
		`expected linear-time meta scan p50 under 100ms, got ${metaScanP50Ms.toFixed(2)}ms`
	);
});

test('structured URL imports with adjustments adapt via connected AI, skip stale source protein, enforce 2,000-char and SSRF bounds, and label unapplied notes without AI', async () => {
	const adjustCook = await backend.registerUser(
		'Adjustment Cook',
		'adjustment-cook@example.test',
		'a strong adjustment cook password'
	);

	const chickenSoupHtml = structuredPageHtml(
		{
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Classic Chicken Noodle Soup',
			description: 'Comforting broth with shredded chicken and egg noodles.',
			image: 'https://cdn.example.com/chicken-soup.jpg',
			recipeYield: '4 servings',
			prepTime: 'PT15M',
			cookTime: 'PT25M',
			totalTime: 'PT40M',
			recipeIngredient: [
				'1 lb boneless skinless chicken breast',
				'6 cups chicken broth',
				'8 oz egg noodles',
				'2 carrots, sliced'
			],
			recipeInstructions: [
				'Simmer chicken in broth for 18 minutes, then shred.',
				'Boil noodles and carrots in the broth until tender.'
			],
			nutrition: {
				'@type': 'NutritionInformation',
				servingSize: '1 serving',
				calories: '390 calories',
				fatContent: '9 g',
				saturatedFatContent: '2.5 g',
				sodiumContent: '760 mg',
				carbohydrateContent: '38 g',
				fiberContent: '3 g',
				sugarContent: '4 g',
				proteinContent: '34 g'
			}
		},
		'<link rel="canonical" href="https://recipes.example.com/classic-chicken-soup">'
	);

	// 1. Connected AI adapts structured schema.org/Recipe data via buildCapturePrompt and skips stale 34g chicken protein.
	let capturedModelPrompt = '';
	let modelCalls = 0;
	const adaptedResponse = await recipeImportRoute.POST(
		{
			request: new Request('https://kitchen.example.test/api/recipe-import', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'https://kitchen.example.test'
				},
				body: JSON.stringify({
					url: 'https://recipes.example.com/classic-chicken-soup',
					adjustments:
						'Swap chicken for crispy tofu, use vegetable broth, and halve for 2 servings.',
					usePersonalAI: true,
					provider: 'openai',
					model: 'gpt-4o-mini',
					apiKey: 'sk-test-url-adjustments'
				})
			}),
			locals: { user: adjustCook.user },
			getClientAddress: () => '198.51.104.10',
			fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
				modelCalls += 1;
				const parsed = JSON.parse(String(init?.body ?? '{}'));
				capturedModelPrompt = parsed.messages[1].content;
				return Response.json({
					choices: [
						{
							message: {
								content: JSON.stringify({
									title: 'Crispy Tofu Noodle Soup',
									description: 'Savory vegetable broth with crispy tofu and noodles.',
									image: '',
									prepTime: 15,
									cookTime: 20,
									time: 35,
									servings: 2,
									difficulty: 'Easy',
									cuisine: 'American',
									tags: ['vegan', 'soup'],
									ingredients: [
										{ name: 'firm tofu', quantity: 8, unit: 'oz', note: 'cubed and pan-crisped' },
										{ name: 'vegetable broth', quantity: 3, unit: 'cup' },
										{ name: 'rice noodles', quantity: 4, unit: 'oz' },
										{ name: 'carrot', quantity: 1, unit: 'each', note: 'sliced' }
									],
									steps: [
										'Pan-crisp the cubed tofu until golden.',
										'Simmer vegetable broth with carrots and rice noodles, then top with tofu.'
									],
									nutrition: {
										calories: 310,
										fat: 8,
										saturatedFat: 1,
										sodium: 590,
										carbs: 42,
										fiber: 4,
										sugar: 3,
										protein: 14
									},
									assumptions: [
										'Swapped chicken and chicken broth for crispy tofu and vegetable broth, and halved quantities for 2 servings.'
									]
								})
							}
						}
					]
				});
			}
		} as never,
		{
			pageFetcher: async () =>
				new Response(chickenSoupHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);

	assert.equal(adaptedResponse.status, 200);
	assert.equal(modelCalls, 1);
	assert.match(capturedModelPrompt, /Structured recipe data from the fetched page:/);
	assert.match(capturedModelPrompt, /Requested AI adjustments from the user:/);
	assert.match(capturedModelPrompt, /Swap chicken for crispy tofu/);
	const adaptedBody = await adaptedResponse.json();
	assert.equal(adaptedBody.recipe.title, 'Crispy Tofu Noodle Soup');
	assert.equal(adaptedBody.recipe.servings, 2);
	assert.equal(adaptedBody.recipe.image, 'https://cdn.example.com/chicken-soup.jpg');
	assert.equal(adaptedBody.recipe.source, 'https://recipes.example.com/classic-chicken-soup');
	assert.equal(adaptedBody.recipe.provenance, 'web-import');
	assert.ok(adaptedBody.recipe.ingredients.some((i: { name: string }) => /tofu/i.test(i.name)));
	assert.equal(
		adaptedBody.recipe.ingredients.some((i: { name: string }) => /chicken/i.test(i.name)),
		false
	);
	// Stale 34g chicken protein from webpage JSON-LD must NOT overwrite adapted 14g tofu protein!
	assert.equal(adaptedBody.recipe.nutrition.protein, 14);
	assert.equal(adaptedBody.recipe.nutrition.calories, 310);

	// 2. Without connected AI, structured URL scrapes deterministically and labels unapplied notes/adjustments.
	const disconnectedResponse = await recipeImportRoute.POST(
		{
			request: new Request('https://kitchen.example.test/api/recipe-import', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'https://kitchen.example.test'
				},
				body: JSON.stringify({
					url: 'https://recipes.example.com/classic-chicken-soup',
					notes: 'Use extra dill',
					adjustments: 'Swap chicken for tofu'
				})
			}),
			locals: { user: adjustCook.user },
			getClientAddress: () => '198.51.104.11',
			fetch: globalThis.fetch
		} as never,
		{
			pageFetcher: async () =>
				new Response(chickenSoupHtml, {
					status: 200,
					headers: { 'content-type': 'text/html' }
				})
		}
	);
	assert.equal(disconnectedResponse.status, 200);
	const disconnectedBody = await disconnectedResponse.json();
	assert.equal(disconnectedBody.recipe.title, 'Classic Chicken Noodle Soup');
	assert.equal(disconnectedBody.recipe.nutrition.protein, 34);
	assert.ok(disconnectedBody.assumptions.includes('Note (not applied without AI): Use extra dill'));
	assert.ok(
		disconnectedBody.assumptions.includes('Note (not applied without AI): Swap chicken for tofu')
	);

	// 3. Adjustments > 2,000 chars and SSRF hosts are rejected with HTTP 400; 20,000-char prompt + 2,000-char adjustments fits AIRequestSchema.
	const oversizedAdjustmentsRes = await recipeImportRoute.POST({
		request: new Request('https://kitchen.example.test/api/recipe-import', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: 'https://kitchen.example.test'
			},
			body: JSON.stringify({
				url: 'https://recipes.example.com/classic-chicken-soup',
				adjustments: 'x'.repeat(2_001)
			})
		}),
		locals: { user: adjustCook.user },
		getClientAddress: () => '198.51.104.12',
		fetch: globalThis.fetch
	} as never);
	assert.equal(oversizedAdjustmentsRes.status, 400);

	const ssrfAdjustmentsRes = await recipeImportRoute.POST({
		request: new Request('https://kitchen.example.test/api/recipe-import', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: 'https://kitchen.example.test'
			},
			body: JSON.stringify({
				url: 'https://127.0.0.1/private-recipe',
				adjustments: 'Make it vegan',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-test-url-adjustments'
			})
		}),
		locals: { user: adjustCook.user },
		getClientAddress: () => '198.51.104.13',
		fetch: globalThis.fetch
	} as never);
	assert.equal(ssrfAdjustmentsRes.status, 400);

	const maxBoundsValidated = validateAIRequest({
		action: 'capture',
		provider: 'openai',
		model: 'gpt-4o-mini',
		apiKey: 'sk-test-bounds',
		prompt: 'r'.repeat(20_000),
		adjustments: 'a'.repeat(2_000)
	});
	assert.equal(maxBoundsValidated.prompt?.length, 20_000);
	assert.equal(maxBoundsValidated.adjustments?.length, 2_000);
	assert.throws(
		() =>
			validateAIRequest({
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-test-bounds',
				prompt: '1 cup oats',
				adjustments: 'a'.repeat(2_001)
			}),
		(err: unknown) => err instanceof AIRequestError && err.status === 400
	);
});

test('parseStructuredRecipeText parses Cook’s Notes, 8 per-serving macros, and trailing Source across headed and headerless recipes while rejecting per-100g and 1-loaf yields', async () => {
	// 1. Headed recipe with Cook's Notes, 8 per-serving macros, and trailing Source URL.
	const headedWithNotesAndNutrition = [
		'Charred Scallion Sesame Tofu',
		'Crisp skillet tofu tossed in a nutty sesame glaze.',
		'25 min · 4 servings · East Asian · Easy',
		'Tags: weeknight, vegan',
		'',
		'Ingredients:',
		'- 14 oz extra-firm tofu, pressed and cubed',
		'- 2 tbsp toasted sesame oil',
		'- 3 tbsp tamari',
		'- 0.25 cup scallions, sliced',
		'',
		'Steps:',
		'1. Sear cubed tofu in sesame oil until crisp on all sides.',
		'2. Toss with tamari and scallions off the heat.',
		'',
		"Cook's Notes:",
		'- Press the tofu for 15 minutes so the glaze clings cleanly.',
		'- Swap tamari for coconut aminos if soy-free.',
		'',
		'Nutrition (per serving):',
		'- Calories: 265 kcal',
		'- Fat: 15 g (19% DV)',
		'- Saturated fat: 2.2 g',
		'- Sodium: 610 mg',
		'- Carbs: 14 g',
		'- Fiber: 3 g',
		'- Sugar: 4 g',
		'- Protein: 19 g',
		'',
		'Source: Test Kitchen (https://recipes.example.com/sesame-tofu)'
	].join('\n');

	const parsedHeaded = parseStructuredRecipeText(headedWithNotesAndNutrition);
	assert.ok(parsedHeaded);
	assert.equal(parsedHeaded.recipe.title, 'Charred Scallion Sesame Tofu');
	assert.equal(parsedHeaded.recipe.servings, 4);
	assert.equal(parsedHeaded.recipe.source, 'https://recipes.example.com/sesame-tofu');
	assert.equal(parsedHeaded.recipe.sourceName, 'Test Kitchen');
	assert.deepEqual(parsedHeaded.recipe.nutrition, {
		calories: 265,
		fat: 15,
		saturatedFat: 2.2,
		sodium: 610,
		carbs: 14,
		fiber: 3,
		sugar: 4,
		protein: 19
	});
	assert.equal(Boolean(parsedHeaded.recipe.nutritionStale), false);
	assert.deepEqual(parsedHeaded.assumptions, [
		'Press the tofu for 15 minutes so the glaze clings cleanly.',
		'Swap tamari for coconut aminos if soy-free.'
	]);
	assert.equal(
		parsedHeaded.assumptions.some((note) => /nutrition/i.test(note)),
		false,
		'expected zero false missing-nutrition warnings when all 8 per-serving macros are supplied'
	);

	// 2. Headerless recipe with inline Notes, pipe-delimited Nutrition, and trailing Source URL.
	const headerlessWithTrailingSource = [
		'Quick Garlicky Greens',
		'10 min | 2 servings | Italian | Easy',
		'1 bunch Tuscan kale, chopped',
		'2 tbsp olive oil',
		'3 cloves garlic, sliced',
		'1. Warm olive oil and garlic in a wide skillet.',
		'2. Wilt chopped kale with a splash of water until tender.',
		'Notes: Finish with a squeeze of lemon right before serving.',
		'Nutrition: Calories 180 kcal | Fat 14g | Saturated fat 2g | Sodium 140mg | Carbs 11g | Fiber 4g | Sugar 1g | Protein 4g',
		'Source: https://recipes.example.com/garlicky-greens'
	].join('\n');

	const parsedHeaderless = parseStructuredRecipeText(headerlessWithTrailingSource);
	assert.ok(parsedHeaderless);
	assert.equal(parsedHeaderless.recipe.source, 'https://recipes.example.com/garlicky-greens');
	assert.deepEqual(parsedHeaderless.recipe.nutrition, {
		calories: 180,
		fat: 14,
		saturatedFat: 2,
		sodium: 140,
		carbs: 11,
		fiber: 4,
		sugar: 1,
		protein: 4
	});
	assert.equal(Boolean(parsedHeaderless.recipe.nutritionStale), false);
	assert.deepEqual(parsedHeaderless.assumptions, [
		'Finish with a squeeze of lemon right before serving.'
	]);

	// 3. Per-100g nutrition zeroes macros, marks nutritionStale, and explains the skip.
	const per100gText = [
		'Seeded Rye Crackers',
		'Time: 35 min | Servings: 6',
		'Ingredients:',
		'- 1.5 cups rye flour',
		'- 0.5 cup water',
		'- 2 tbsp olive oil',
		'Steps:',
		'1. Roll dough thin and score into squares.',
		'2. Bake at 375F for 18 minutes until crisp.',
		'Nutrition Facts (per 100g):',
		'Calories: 395 kcal',
		'Fat: 12 g',
		'Saturated fat: 1.5 g',
		'Sodium: 420 mg',
		'Carbs: 61 g',
		'Fiber: 9 g',
		'Sugar: 2 g',
		'Protein: 10 g'
	].join('\n');

	const parsedPer100g = parseStructuredRecipeText(per100gText);
	assert.ok(parsedPer100g);
	assert.equal(parsedPer100g.recipe.nutritionStale, true);
	assert.deepEqual(parsedPer100g.recipe.nutrition, {
		calories: 0,
		fat: 0,
		saturatedFat: 0,
		sodium: 0,
		carbs: 0,
		fiber: 0,
		sugar: 0,
		protein: 0
	});
	assert.ok(
		parsedPer100g.assumptions.some((note) => /Skipped pasted nutrition.*per 100g/i.test(note)),
		`expected per-100g skip explanation, got: ${JSON.stringify(parsedPer100g.assumptions)}`
	);

	// 4. Ambiguous container yield ("1 loaf") zeroes macros, marks nutritionStale, and explains the skip.
	const loafYieldText = [
		'Honey Oat Sandwich Bread',
		'Time: 90 min',
		'Yield: 1 loaf',
		'Ingredients:',
		'- 3 cups bread flour',
		'- 1 cup warm water',
		'- 2 tbsp honey',
		'Steps:',
		'1. Knead dough until smooth and elastic, then let rise.',
		'2. Bake in a loaf pan until golden brown.',
		'Nutrition:',
		'Calories: 210 kcal, Fat: 3g, Saturated fat: 0.5g, Sodium: 260mg, Carbs: 40g, Fiber: 3g, Sugar: 5g, Protein: 7g'
	].join('\n');

	const parsedLoaf = parseStructuredRecipeText(loafYieldText);
	assert.ok(parsedLoaf);
	assert.equal(parsedLoaf.recipe.nutritionStale, true);
	assert.equal(parsedLoaf.recipe.nutrition.calories, 0);
	assert.equal(parsedLoaf.recipe.nutrition.protein, 0);
	assert.ok(
		parsedLoaf.assumptions.some((note) =>
			/Skipped pasted nutrition because yield "1 loaf" does not state a serving count/i.test(note)
		),
		`expected 1 loaf nutrition skip explanation, got: ${JSON.stringify(parsedLoaf.assumptions)}`
	);

	// 5. Share round-trip and AI capture with Source: attribution preserve edited ingredients and source without fetching the page.
	const sharedWithNotesAndNutrition = formatRecipeShareText({
		id: 'shared-edited-1',
		title: 'Edited Sesame Ginger Noodles',
		description: 'Customized with extra bok choy and crispy tofu.',
		image: '',
		time: 20,
		servings: 2,
		cuisine: 'Asian-inspired',
		difficulty: 'Easy',
		tags: ['quick', 'vegan'],
		ingredients: [
			{ name: 'rice noodles', quantity: 200, unit: 'g' },
			{ name: 'bok choy', quantity: 2, unit: 'head', note: 'halved' },
			{ name: 'crispy tofu', quantity: 8, unit: 'oz' }
		],
		steps: ['Boil the rice noodles.', 'Toss with bok choy, crispy tofu, and sesame dressing.'],
		importNotes: ['Keep extra dressing on the side for leftovers.'],
		nutrition: {
			calories: 410,
			fat: 12,
			saturatedFat: 2,
			sodium: 520,
			carbs: 54,
			fiber: 5,
			sugar: 4,
			protein: 21
		},
		nutritionStale: false,
		source: 'https://example.com/original-sesame-noodles',
		sourceName: 'Example Noodle Bar',
		saved: true
	});

	assert.equal(hasOnlyAttributedSourceUrl(sharedWithNotesAndNutrition), true);
	assert.deepEqual(extractAttributedSourceFromRecipeText(sharedWithNotesAndNutrition), {
		sourceUrl: 'https://example.com/original-sesame-noodles',
		sourceName: 'Example Noodle Bar'
	});
	assert.equal(hasBoundaryRecipeAdjustmentDirective(sharedWithNotesAndNutrition), false);
	assert.equal(
		hasBoundaryRecipeAdjustmentDirective(`Make this gluten-free\n\n${sharedWithNotesAndNutrition}`),
		true
	);
	assert.equal(
		hasBoundaryRecipeAdjustmentDirective(
			`${sharedWithNotesAndNutrition}\nSwap rice noodles for zucchini noodles.`
		),
		true
	);

	const roundTripped = parseStructuredRecipeText(sharedWithNotesAndNutrition);
	assert.ok(roundTripped);
	assert.equal(roundTripped.recipe.source, 'https://example.com/original-sesame-noodles');
	assert.equal(roundTripped.recipe.sourceName, 'Example Noodle Bar');
	assert.deepEqual(roundTripped.recipe.nutrition, {
		calories: 410,
		fat: 12,
		saturatedFat: 2,
		sodium: 520,
		carbs: 54,
		fiber: 5,
		sugar: 4,
		protein: 21
	});
	assert.equal(Boolean(roundTripped.recipe.nutritionStale), false);
	assert.deepEqual(roundTripped.assumptions, ['Keep extra dressing on the side for leftovers.']);

	// Adapting a Source:-attributed shared recipe via runAIRequest('capture') does NOT fetch the Source webpage.
	let unexpectedPageFetches = 0;
	const capturedAdaptedShared = (await runAIRequest(
		{
			action: 'capture',
			provider: 'openai',
			model: 'gpt-4o-mini',
			apiKey: 'sk-test-shared-capture',
			prompt: sharedWithNotesAndNutrition,
			adjustments: 'Halve for 1 serving'
		},
		async () =>
			Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								title: 'Edited Sesame Ginger Noodles',
								description: 'Single-serving sesame noodles with bok choy and tofu.',
								image: '',
								time: 20,
								servings: 1,
								difficulty: 'Easy',
								cuisine: 'Asian-inspired',
								tags: ['quick', 'vegan'],
								ingredients: [
									{ name: 'rice noodles', quantity: 100, unit: 'g' },
									{ name: 'bok choy', quantity: 1, unit: 'head', note: 'halved' },
									{ name: 'crispy tofu', quantity: 4, unit: 'oz' }
								],
								steps: [
									'Boil the rice noodles.',
									'Toss with bok choy, crispy tofu, and sesame dressing.'
								],
								nutrition: {
									calories: 410,
									fat: 12,
									saturatedFat: 2,
									sodium: 520,
									carbs: 54,
									fiber: 5,
									sugar: 4,
									protein: 21
								},
								assumptions: ['Halved ingredient quantities for 1 serving.']
							})
						}
					}
				]
			}),
		async () => {
			unexpectedPageFetches += 1;
			throw new Error('Source: attribution URL must not be fetched during text adaptation');
		}
	)) as { recipe: Record<string, unknown>; assumptions: string[] };
	assert.equal(unexpectedPageFetches, 0);
	assert.equal(capturedAdaptedShared.recipe.source, 'https://example.com/original-sesame-noodles');
	assert.equal(capturedAdaptedShared.recipe.sourceName, 'Example Noodle Bar');
	assert.equal(
		capturedAdaptedShared.assumptions.some((note) =>
			/Could not read the linked webpage|not fetched/i.test(note)
		),
		false
	);
});

test('parseStructuredRecipeText round-trips formatRecipeShareText Source: links, blocks private/non-HTTPS URLs, and warns on unconsumed prose links', () => {
	const baseRecipe = {
		...createNewUserState().recipes[0],
		id: 'shared-lentil-stew',
		title: 'Smoky Red Lentil Stew',
		description: 'Hearty weeknight stew with lemon and cumin.',
		image: '',
		time: 35,
		prepTime: 10,
		cookTime: 25,
		servings: 4,
		difficulty: 'Easy' as const,
		cuisine: 'Mediterranean',
		tags: ['weeknight', 'stew'],
		ingredients: [
			{ name: 'red lentils', quantity: 1, unit: 'cup' },
			{ name: 'vegetable broth', quantity: 4, unit: 'cup' },
			{ name: 'ground cumin', quantity: 1, unit: 'tsp' }
		],
		steps: ['Simmer lentils in broth with cumin for 20 minutes.', 'Season with lemon and salt.'],
		nutrition: {
			calories: 260,
			fat: 4,
			saturatedFat: 0.5,
			sodium: 420,
			carbs: 42,
			fiber: 11,
			sugar: 3,
			protein: 15
		},
		sourceName: 'Nonna Rosa',
		source: 'https://recipes.example.com/smoky-red-lentil-stew',
		saved: true,
		provenance: 'manual' as const
	};

	// 1. Clean formatRecipeShareText output extracts Source and Source link locally with zero prose-link warning.
	const sharedText = formatRecipeShareText(baseRecipe);
	assert.match(
		sharedText,
		/Source: Nonna Rosa \(https:\/\/recipes\.example\.com\/smoky-red-lentil-stew\)/
	);
	const parsedShared = parseStructuredRecipeText(sharedText);
	assert.ok(parsedShared);
	assert.equal(parsedShared.recipe.title, 'Smoky Red Lentil Stew');
	assert.equal(parsedShared.recipe.sourceName, 'Nonna Rosa');
	assert.equal(parsedShared.recipe.source, 'https://recipes.example.com/smoky-red-lentil-stew');
	assert.equal(parsedShared.recipe.provenance, 'manual');
	assert.equal(
		parsedShared.assumptions.some((note) => /links in recipe text were not fetched/i.test(note)),
		false
	);

	// 2. Source link: label also populates recipe.source cleanly.
	const withSourceLinkLabel = parseStructuredRecipeText(
		[
			'Quick Chickpea Salad',
			'Servings: 2 | Time: 15 min',
			'Source: Family Binder',
			'Source link: https://recipes.example.com/chickpea-salad',
			'Ingredients:',
			'- 1 can chickpeas',
			'- 2 tbsp olive oil',
			'Steps:',
			'1. Rinse chickpeas well.',
			'2. Toss with olive oil and herbs.'
		].join('\n')
	);
	assert.ok(withSourceLinkLabel);
	assert.equal(withSourceLinkLabel.recipe.sourceName, 'Family Binder');
	assert.equal(withSourceLinkLabel.recipe.source, 'https://recipes.example.com/chickpea-salad');

	// 3. Private IPs, localhost, credentials, and HTTP URLs never enter recipe.source or recipe.image,
	//    and trigger an Estimates to check warning when present in pasted text.
	for (const unsafeUrl of [
		'http://recipes.example.com/insecure-stew',
		'https://127.0.0.1/internal-stew',
		'https://192.168.1.20/router-stew',
		'https://[::1]/loopback-stew',
		'https://kitchen.local/mdns-stew',
		'https://chef:secret@recipes.example.com/private-stew'
	]) {
		const unsafePaste = parseStructuredRecipeText(
			[
				'Guarded Stew',
				'Ingredients:',
				'- 1 cup lentils',
				'- 3 cups water',
				'Steps:',
				'1. Bring water to a boil.',
				'2. Simmer lentils until tender.',
				`Source: Home Kitchen (${unsafeUrl})`
			].join('\n')
		);
		assert.ok(unsafePaste, `expected structured recipe to parse locally for ${unsafeUrl}`);
		assert.equal(unsafePaste.recipe.source, undefined, `must strip unsafe source ${unsafeUrl}`);
		assert.equal(unsafePaste.recipe.sourceName, 'Home Kitchen');
		assert.equal(
			unsafePaste.assumptions.some((note) => /no webpage was fetched/i.test(note)),
			true,
			`expected Estimates to check warning for ${unsafeUrl}`
		);

		const scrapedDraft = buildStructuredRecipeDraft(
			{
				title: 'Scraped Image Check',
				description: '',
				image: unsafeUrl,
				yield: '4 servings',
				time: 20,
				ingredients: ['1 cup rice'],
				steps: ['Cook rice.']
			},
			''
		);
		assert.equal(scrapedDraft.recipe.image, '', `must strip unsafe image ${unsafeUrl}`);
	}

	// 4. Unconsumed links embedded in prose (steps/description/notes) add Estimates to check warning.
	const proseWithLink = parseStructuredRecipeText(
		[
			'Herby Couscous',
			'Inspired by https://blog.example.com/herby-couscous-story',
			'Ingredients:',
			'- 1 cup couscous',
			'- 1 cup boiling water',
			'Steps:',
			'1. Pour boiling water over couscous and cover 5 minutes.',
			'2. Fluff with a fork and serve with https://blog.example.com/yogurt-sauce.',
			'Source: Pantry Notes (https://recipes.example.com/herby-couscous)'
		].join('\n')
	);
	assert.ok(proseWithLink);
	assert.equal(proseWithLink.recipe.source, 'https://recipes.example.com/herby-couscous');
	assert.equal(proseWithLink.recipe.sourceName, 'Pantry Notes');
	assert.equal(
		proseWithLink.assumptions.some(
			(note) =>
				/links in recipe text were not fetched/i.test(note) && /no webpage was fetched/i.test(note)
		),
		true
	);
});

test('POST /api/recipe-import consolidated ChatGPT fallback preserves host vs personal precedence, 200/400/404/422/503 status codes, 404 preflights, and quota ordering', async (t) => {
	const admin = await backend.registerUser(
		'Merged Fallback Admin',
		'merged-fallback-admin@example.test',
		'a strong merged fallback admin password'
	);
	const cook = await backend.registerUser(
		'Merged Fallback Cook',
		'merged-fallback-cook@example.test',
		'a strong merged fallback cook password'
	);

	const prevAdminId = process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
	const prevShared = process.env.FLAVORITHM_HOST_AI_SHARED;
	process.env.FLAVORITHM_HOST_ADMIN_USER_ID = admin.user.id;
	process.env.FLAVORITHM_HOST_AI_SHARED = 'true';

	let oauthRefreshes = 0;
	t.mock.method(globalThis, 'fetch', async () => {
		oauthRefreshes += 1;
		return Response.json({
			access_token: 'tok-unexpected-refresh',
			refresh_token: 'ref-unexpected-refresh',
			expires_in: 3600
		});
	});

	try {
		const hostGrant = storage.saveChatGPTAccount({
			userId: admin.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'merged-host-sub:acct-merged-host',
			email: 'merged-fallback-admin@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'tok-merged-host',
				refreshToken: 'ref-merged-host',
				idToken: 'id-merged-host',
				codexAccountId: 'acct-merged-host'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		host.configureHostAI(admin.user.id, hostGrant.id, 'gpt-5-codex');

		const personalGrant = storage.saveChatGPTAccount({
			userId: cook.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'merged-cook-sub:acct-merged-cook',
			email: 'merged-fallback-cook@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'tok-merged-cook',
				refreshToken: 'ref-merged-cook',
				idToken: 'id-merged-cook',
				codexAccountId: 'acct-merged-cook'
			},
			expiresAt: Date.now() + 3_600_000,
			earliestRefreshAt: 0
		});
		const expiredCookGrant = storage.saveChatGPTAccount({
			userId: cook.user.id,
			mode: 'local',
			clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
			subject: 'merged-expired-sub:acct-merged-expired',
			email: 'merged-expired-cook@example.test',
			scopes: ['codex.subscription'],
			credentials: {
				accessToken: 'tok-merged-expired',
				refreshToken: 'ref-merged-expired',
				idToken: 'id-merged-expired',
				codexAccountId: 'acct-merged-expired'
			},
			expiresAt: Date.now() - 60_000,
			earliestRefreshAt: 0
		});

		const unstructuredHtml =
			'<!doctype html><html><body><article><h1>Roasted Carrot Soup</h1><p>Roast 1 lb carrots and blend with 3 cups broth.</p></article></body></html>';
		const unstructuredPageFetcher: SecureRecipePageFetcher = async () =>
			new Response(unstructuredHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});

		const observedRequests: Array<{
			accountId: string | null;
			model: string | undefined;
			reasoning: unknown;
		}> = [];

		const codexFetcher: typeof fetch = async (input, init) => {
			const parsedUrl = new URL(String(input));
			if (parsedUrl.origin === 'https://chatgpt.com' && parsedUrl.pathname.endsWith('/models')) {
				return Response.json({
					models: [
						{
							slug: 'gpt-5-codex',
							display_name: 'GPT-5 Codex',
							visibility: 'list',
							input_modalities: ['text', 'image'],
							supported_reasoning_levels: [{ effort: 'medium' }]
						},
						{
							slug: 'gpt-5-personal',
							display_name: 'GPT-5 Personal',
							visibility: 'list',
							input_modalities: ['text', 'image'],
							supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }]
						}
					]
				});
			}
			const headers = new Headers(init?.headers);
			const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
				model?: string;
				reasoning?: unknown;
			};
			observedRequests.push({
				accountId: headers.get('chatgpt-account-id'),
				model: reqBody.model,
				reasoning: reqBody.reasoning
			});
			const draft = {
				title: 'Roasted Carrot Soup',
				description: 'Velvety roasted carrot soup.',
				image: '',
				time: 35,
				servings: 4,
				difficulty: 'Easy',
				cuisine: 'Comfort',
				tags: ['soup'],
				ingredients: [
					{ name: 'carrots', quantity: 1, unit: 'lb' },
					{ name: 'vegetable broth', quantity: 3, unit: 'cup' }
				],
				steps: ['Roast carrots until caramelized.', 'Blend smooth with warm broth.'],
				nutrition: {
					calories: 140,
					fat: 3,
					saturatedFat: 0.5,
					sodium: 360,
					carbs: 26,
					fiber: 5,
					sugar: 10,
					protein: 3
				},
				assumptions: []
			};
			return new Response(
				`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(draft) }] }] } })}\n\n`,
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		};

		// Pre-consume 28 of 30 hourly ai-user slots so exactly 2 slots remain for the two real inference calls below.
		for (let i = 0; i < 28; i += 1) {
			backend.consumeRateLimit(`ai-user:${cook.user.id}`, 30, 60 * 60 * 1000);
		}

		// 1. Validation, preflight, and unhandled fallbacks must consume 0 of the 2 remaining ai-user slots and 0 OAuth refreshes.
		let ipSuffix = 20;
		const nextIp = () => `198.51.104.${ipSuffix++}`;

		// 1a. explicitPersonal + HOST_CONNECTION_ID -> 400 across ChatGPT, non-ChatGPT API keys, and omitted provider/model.
		for (const invalidPersonalHostBody of [
			{
				url: 'https://recipes.example.com/carrot-soup',
				usePersonalAI: true,
				provider: 'chatgpt',
				model: 'gpt-5-codex',
				connectionId: host.HOST_CONNECTION_ID
			},
			{
				url: 'https://recipes.example.com/carrot-soup',
				usePersonalAI: true,
				provider: 'openai',
				model: 'gpt-4o-mini',
				apiKey: 'sk-personal',
				connectionId: `  ${host.HOST_CONNECTION_ID}  `
			},
			{
				url: 'https://recipes.example.com/carrot-soup',
				usePersonalAI: true,
				connectionId: host.HOST_CONNECTION_ID
			}
		]) {
			const res = await recipeImportRoute.POST(
				createRouteEvent({
					ip: nextIp(),
					user: cook.user,
					body: invalidPersonalHostBody,
					fetcher: codexFetcher
				}) as never,
				{ pageFetcher: unstructuredPageFetcher }
			);
			assert.equal(res.status, 400);
			assert.equal(res.headers.get('cache-control'), 'no-store');
		}

		// 1b. Missing personal ChatGPT connectionId returns { handled: false } -> 422 without touching quota or OAuth.
		const missingConnectionRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: cook.user,
				body: {
					url: 'https://recipes.example.com/carrot-soup',
					usePersonalAI: true,
					provider: 'chatgpt',
					model: 'gpt-5-personal',
					connectionId: '   '
				},
				fetcher: codexFetcher
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(missingConnectionRes.status, 422);
		assert.equal(missingConnectionRes.headers.get('cache-control'), 'no-store');

		// 1c. Unowned personal ChatGPT accountId fails fast with 404 before validateAIRequest (400) or quota consumption.
		const unownedRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: cook.user,
				body: {
					url: 'https://recipes.example.com/carrot-soup',
					usePersonalAI: true,
					provider: 'chatgpt',
					model: 'gpt-5-personal',
					connectionId: 'id-not-owned',
					reasoning: { enabled: false, effort: 'low' }
				},
				fetcher: codexFetcher
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(unownedRes.status, 404);
		assert.equal(unownedRes.headers.get('cache-control'), 'no-store');

		// 1d. Invalid reasoning on an owned expired grant fails with 400 before consumeQuotaOnce or OAuth refresh.
		const invalidReasoningExpiredRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: cook.user,
				body: {
					url: 'https://recipes.example.com/carrot-soup',
					usePersonalAI: true,
					provider: 'chatgpt',
					model: 'gpt-5-personal',
					connectionId: expiredCookGrant.id,
					reasoning: { enabled: false, effort: 'low' }
				},
				fetcher: codexFetcher
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(invalidReasoningExpiredRes.status, 400);
		assert.equal(oauthRefreshes, 0);
		assert.equal(observedRequests.length, 0);

		// 2. Host AI default (slot 29 of 30): routes to host grant & model and strips incompatible personal reasoning -> 200.
		const hostSuccessRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: cook.user,
				body: {
					url: 'https://recipes.example.com/carrot-soup',
					provider: 'anthropic',
					model: 'claude-sonnet-4',
					reasoning: { enabled: true, budgetTokens: 4096, effort: 'xhigh' }
				},
				fetcher: codexFetcher
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(hostSuccessRes.status, 200);
		assert.deepEqual(observedRequests.at(-1), {
			accountId: 'acct-merged-host',
			model: 'gpt-5-codex',
			reasoning: undefined
		});

		// 3. Personal ChatGPT override (slot 30 of 30): routes to personal grant & model and preserves personal reasoning -> 200.
		const personalSuccessRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: cook.user,
				body: {
					url: 'https://recipes.example.com/carrot-soup',
					usePersonalAI: true,
					provider: 'chatgpt',
					model: 'gpt-5-personal',
					connectionId: `  ${personalGrant.id}  `,
					reasoning: { effort: 'high' }
				},
				fetcher: codexFetcher
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(personalSuccessRes.status, 200);
		assert.deepEqual(observedRequests.at(-1), {
			accountId: 'acct-merged-cook',
			model: 'gpt-5-personal',
			reasoning: { effort: 'high' }
		});

		// 4. Slot 31 now hits 429 rate limit before OAuth refresh on expired grant.
		const exhaustedRes = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: cook.user,
				body: {
					url: 'https://recipes.example.com/carrot-soup',
					usePersonalAI: true,
					provider: 'chatgpt',
					model: 'gpt-5-personal',
					connectionId: expiredCookGrant.id
				},
				fetcher: codexFetcher
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(exhaustedRes.status, 429);
		assert.equal(oauthRefreshes, 0);

		// 5. Host AI unrecoverable ChatGPTInferenceError maps to 503 host_ai_unavailable with cache-control: no-store.
		const host503User = await backend.registerUser(
			'Merged Fallback 503 User',
			'merged-fallback-503@example.test',
			'a strong merged fallback 503 password'
		);
		const host503Res = await recipeImportRoute.POST(
			createRouteEvent({
				ip: nextIp(),
				user: host503User.user,
				body: { url: 'https://recipes.example.com/carrot-soup' },
				fetcher: async () =>
					Response.json(
						{ error: { code: 'subscription_sharing_invalid_user', message: 'Not entitled' } },
						{ status: 403 }
					)
			}) as never,
			{ pageFetcher: unstructuredPageFetcher }
		);
		assert.equal(host503Res.status, 503);
		assert.equal(host503Res.headers.get('cache-control'), 'no-store');
		assert.equal((await host503Res.json()).code, 'host_ai_unavailable');
	} finally {
		host.configureHostAI(admin.user.id);
		if (prevAdminId === undefined) delete process.env.FLAVORITHM_HOST_ADMIN_USER_ID;
		else process.env.FLAVORITHM_HOST_ADMIN_USER_ID = prevAdminId;
		if (prevShared === undefined) delete process.env.FLAVORITHM_HOST_AI_SHARED;
		else process.env.FLAVORITHM_HOST_AI_SHARED = prevShared;
	}
});

test('importRecipeFromUrl preserves structured sourceName across JSON-LD, @graph, Microdata, truncation, URL rejection, and AI-adapted imports', async () => {
	// 1. JSON-LD author + og:site_name + case-insensitive duplicate publisher + entity decoding.
	const jsonLdHtml = `<!doctype html><html><head>
		<meta property="og:site_name" content="Serious Eats">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Crispy Smashed Potatoes',
			author: { '@type': 'Person', name: 'J. Kenji L&#243;pez-Alt' },
			publisher: { '@type': 'Organization', name: 'serious eats' },
			recipeYield: '4 servings',
			totalTime: 'PT45M',
			recipeIngredient: ['2 lb Yukon Gold potatoes', '3 tbsp olive oil'],
			recipeInstructions: ['Boil potatoes until tender.', 'Smash and roast until crisp.']
		})}</script>
	</head><body></body></html>`;

	const jsonLdDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/smashed-potatoes' },
		async () => new Response(jsonLdHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(jsonLdDraft.recipe.sourceName, 'J. Kenji López-Alt · Serious Eats');

	// 2. JSON-LD @graph with Recipe before @id targets and WebSite.name fallback when og:site_name is absent.
	const graphHtml = `<!doctype html><html><head>
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@graph': [
				{
					'@type': 'Recipe',
					name: 'Brown Butter Tart',
					creator: { '@id': 'https://recipes.example.com/#/schema/person/claire' },
					publisher: { '@id': 'https://recipes.example.com/#org' },
					recipeYield: '8 servings',
					totalTime: 'PT50M',
					recipeIngredient: ['1 cup flour', '8 tbsp butter'],
					recipeInstructions: ['Brown the butter.', 'Bake the tart until golden.']
				},
				{
					'@type': 'WebSite',
					'@id': 'https://recipes.example.com/#website',
					name: 'Dessert Kitchen'
				},
				{
					'@type': 'Person',
					'@id': 'https://recipes.example.com/#/schema/person/claire',
					name: 'Claire Saffitz'
				},
				{
					'@type': 'Organization',
					'@id': 'https://recipes.example.com/#org',
					name: 'Test Publisher'
				}
			]
		})}</script>
	</head><body></body></html>`;

	const graphDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/brown-butter-tart' },
		async () => new Response(graphHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(graphDraft.recipe.sourceName, 'Claire Saffitz · Dessert Kitchen · Test Publisher');

	// 3. Reject URL-only author, publisher, and og:site_name values cleanly.
	const urlOnlyHtml = `<!doctype html><html><head>
		<meta property="og:site_name" content="https://recipes.example.com">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Simple Broth',
			author: 'https://recipes.example.com/authors/anon',
			publisher: { '@type': 'Organization', name: 'http://recipes.example.com/pub' },
			recipeYield: '4 servings',
			totalTime: 'PT30M',
			recipeIngredient: ['4 cups water', '1 tsp salt'],
			recipeInstructions: ['Simmer water with salt.']
		})}</script>
	</head><body></body></html>`;

	const urlOnlyDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/simple-broth' },
		async () => new Response(urlOnlyHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(urlOnlyDraft.recipe.sourceName, undefined);

	// 4. Truncate combined credits cleanly within 200 characters without trailing separators.
	const longAuthor = 'A'.repeat(190);
	const longCreditHtml = `<!doctype html><html><head>
		<meta property="og:site_name" content="Serious Eats Kitchen">
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Long Credit Soup',
			author: longAuthor,
			recipeYield: '4 servings',
			totalTime: 'PT20M',
			recipeIngredient: ['2 cups broth', '1 carrot'],
			recipeInstructions: ['Simmer until tender.']
		})}</script>
	</head><body></body></html>`;

	const longCreditDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/long-credit-soup' },
		async () =>
			new Response(longCreditHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(longCreditDraft.recipe.sourceName, longAuthor);
	assert.ok((longCreditDraft.recipe.sourceName?.length ?? 0) <= 200);
	assert.ok(!longCreditDraft.recipe.sourceName?.endsWith('·'));

	// 4b. Repeated middle-dot separators trim cleanly in linear time without regex backtracking.
	const repeatedSeparatorAuthor = `Chef Name ${'· '.repeat(60)}`;
	const repeatedSeparatorHtml = `<!doctype html><html><head>
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Repeated Separator Soup',
			author: repeatedSeparatorAuthor,
			recipeYield: '4 servings',
			totalTime: 'PT20M',
			recipeIngredient: ['2 cups broth', '1 carrot'],
			recipeInstructions: ['Simmer until tender.']
		})}</script>
	</head><body></body></html>`;
	const repeatedSeparatorDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/repeated-separator-soup' },
		async () =>
			new Response(repeatedSeparatorHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(repeatedSeparatorDraft.recipe.sourceName, 'Chef Name');

	const backtrackingAuthor = `${'·'}${' ·'.repeat(35)} Kitchen`;
	const backtrackingHtml = `<!doctype html><html><head>
		<script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Recipe',
			name: 'Backtracking Check Soup',
			author: backtrackingAuthor,
			recipeYield: '4 servings',
			totalTime: 'PT20M',
			recipeIngredient: ['2 cups broth', '1 carrot'],
			recipeInstructions: ['Simmer until tender.']
		})}</script>
	</head><body></body></html>`;
	const backtrackingDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/backtracking-check-soup' },
		async () =>
			new Response(backtrackingHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(backtrackingDraft.recipe.sourceName, backtrackingAuthor);

	// 5. Microdata visible text for <a itemprop="author"> and nested Organization publisher without itemprop="name".
	const microdataHtml = `<!doctype html><html><head></head><body>
		<article itemscope itemtype="https://schema.org/Recipe">
			<h1 itemprop="name">Herby Roast Chicken</h1>
			<a itemprop="author" href="https://recipes.example.com/authors/samin">Samin Nosrat</a>
			<div itemprop="publisher" itemscope itemtype="https://schema.org/Organization">Salt Fat Kitchen</div>
			<span itemprop="recipeYield">4 servings</span>
			<meta itemprop="totalTime" content="PT60M">
			<ul>
				<li itemprop="recipeIngredient">1 whole chicken</li>
				<li itemprop="recipeIngredient">2 tbsp kosher salt</li>
			</ul>
			<ol>
				<li itemprop="recipeInstructions">Season chicken and roast until golden.</li>
			</ol>
		</article>
	</body></html>`;

	const microdataDraft = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/roast-chicken' },
		async () =>
			new Response(microdataHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(microdataDraft.recipe.sourceName, 'Samin Nosrat · Salt Fat Kitchen');

	// 6. AI-adapted structured import forwards combined author + site attribution to buildCapturedRecipeDraft.
	const adaptedDraft = await importRecipeFromUrl(
		{
			url: 'https://recipes.example.com/smashed-potatoes',
			adjustments: 'Make it dairy-free',
			resolveFallback: async () => ({
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'test-key',
				fetcher: async () =>
					Response.json({
						choices: [
							{
								message: {
									content: JSON.stringify({
										title: 'Crispy Smashed Potatoes (Dairy-Free)',
										description: 'Crispy olive-oil roasted potatoes.',
										image: '',
										time: 45,
										servings: 4,
										difficulty: 'Easy',
										cuisine: 'American',
										tags: ['potatoes'],
										ingredients: [
											{ name: 'Yukon Gold potatoes', quantity: 2, unit: 'lb' },
											{ name: 'olive oil', quantity: 3, unit: 'tbsp' }
										],
										steps: ['Boil potatoes until tender.', 'Smash and roast with olive oil.'],
										nutrition: {
											calories: 260,
											protein: 5,
											carbs: 38,
											fat: 10,
											fiber: 4,
											sugar: 2,
											sodium: 180,
											saturatedFat: 1
										},
										assumptions: ['Kept recipe dairy-free with olive oil.']
									})
								}
							}
						]
					})
			})
		},
		async () => new Response(jsonLdHtml, { status: 200, headers: { 'content-type': 'text/html' } })
	);
	assert.equal(adaptedDraft.recipe.sourceName, 'J. Kenji López-Alt · Serious Eats');
});

test('parseRecipeIngredientLine stays in parity with domain shared lexicons for prep verbs, cut attributes, hyphenated verbs, and sized containers', () => {
	const cases: Array<{
		line: string;
		expected: { name: string; quantity: number; unit: string; note?: string };
	}> = [
		{
			line: '2 cloves garlic, smashed',
			expected: { name: 'garlic', quantity: 2, unit: 'clove', note: 'smashed' }
		},
		{
			line: '1 lb chicken breast, boneless, skinless',
			expected: { name: 'chicken breast', quantity: 1, unit: 'lb', note: 'boneless, skinless' }
		},
		{
			line: '1 lb boneless, skinless chicken breasts, cut into bite-sized pieces',
			expected: {
				name: 'boneless, skinless chicken breasts',
				quantity: 1,
				unit: 'lb',
				note: 'cut into bite-sized pieces'
			}
		},
		{
			line: '1 cup walnuts, pressed',
			expected: { name: 'walnuts', quantity: 1, unit: 'cup', note: 'pressed' }
		},
		{
			line: '2 tbsp butter, browned',
			expected: { name: 'butter', quantity: 2, unit: 'tbsp', note: 'browned' }
		},
		{
			line: '1 cup spinach, tightly packed',
			expected: { name: 'spinach', quantity: 1, unit: 'cup', note: 'tightly packed' }
		},
		{
			line: '1 tin (14 oz) tomatoes',
			expected: { name: 'tomatoes', quantity: 1, unit: 'can (14 oz)' }
		},
		{
			line: '2 eggs, hard-boiled',
			expected: { name: 'eggs', quantity: 2, unit: 'each', note: 'hard-boiled' }
		},
		{
			line: '2 eggs, soft-boiled',
			expected: { name: 'eggs', quantity: 2, unit: 'each', note: 'soft-boiled' }
		}
	];

	for (const { line, expected } of cases) {
		const parsed = parseRecipeIngredientLine(line);
		assert.deepEqual(parsed.ingredient, expected, `mismatch for "${line}"`);
	}
});

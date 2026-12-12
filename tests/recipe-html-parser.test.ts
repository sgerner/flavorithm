import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	AIRequestError,
	importRecipeFromUrl,
	runAIRequest,
	validateCaptureRecipeUrl
} from '../src/lib/server/ai.ts';
import {
	createRecipeHtmlStreamParser,
	decodeHtmlEntities,
	parseRecipeHtml,
	type RecipeHtmlParserOptions
} from '../src/lib/server/recipe-html-parser.ts';

function defaultParserOptions(
	url = 'https://recipes.example.com/garlic-pasta',
	overrides: Partial<RecipeHtmlParserOptions> = {}
): RecipeHtmlParserOptions {
	const selectedUrl = new URL(url);
	return {
		selectedUrl,
		validateCanonicalUrl: validateCaptureRecipeUrl,
		requireSameOriginCanonical: true,
		validateHttpsUrl: (value: string, maxLength = 4_000) => {
			try {
				const parsed = new URL(value);
				if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
				const href = parsed.toString();
				return href.length <= maxLength ? href : undefined;
			} catch {
				return undefined;
			}
		},
		...overrides
	};
}

function parseInChunks(html: string, chunkSize: number, options: RecipeHtmlParserOptions) {
	const parser = createRecipeHtmlStreamParser(options);
	for (let offset = 0; offset < html.length; offset += chunkSize) {
		parser.write(html.slice(offset, offset + chunkSize));
	}
	return parser.end();
}

test('createRecipeHtmlStreamParser produces identical results across single-chunk, 7-char, and 1-char streaming boundaries', () => {
	const html = `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<!-- Leading comment with <link rel="canonical" href="https://recipes.example.com/fake"> and -- dashes -->
	<template>
		<link rel="canonical" href="https://recipes.example.com/ignored-template">
		<meta property="og:title" content="Ignored Template Title">
		<title>Ignored Template Doc Title</title>
		<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">Ignored</span></div>
	</template>
	<svg><title>SVG Icon Title</title><meta property="og:image" content="https://recipes.example.com/ignored.png"></svg>
	<title>Mac &amp; Cheese &#8212; Classic</title>
	<link rel="alternate canonical" href="https://recipes.example.com/mac-and-cheese?a=1&amp;b=2">
	<meta property="og:title" content="Mac and Cheese &quot;Deluxe&quot;">
	<meta property="og:description" content="Creamy and rich&#10;Baked until golden.">
	<meta property="og:image" content="https://recipes.example.com/images/mac.jpg">
	<meta property="og:site_name" content="Kitchen &amp; Co">
	<script type="application/ld+json">
		<!--
		{"@context":"https://schema.org","@type":"Article","headline":"Mac &amp; Cheese Story","description":"Story caption"}
		-->
	</script>
	<style>.hidden { content: "</title><div>not a tag</div>"; }</style>
</head>
<body>
	<header><nav><a href="/">Home</a></nav></header>
	<main>
		<article>
			<h1>Mac &amp; Cheese &apos;Deluxe&apos;</h1>
			<p>Use 1 < 2 cups of milk &amp; stir well.</p>
			<div itemscope itemtype="https://schema.org/Recipe">
				<span itemprop="name">Microdata Mac &amp; Cheese</span>
				<ul>
					<li itemprop="recipeIngredient">2 cups elbow macaroni
					<li itemprop="recipeIngredient">1 cup cheddar &amp; gruyere
				</ul>
				<p itemprop="recipeInstructions">Boil pasta until tender.
				<p itemprop="recipeInstructions">Fold into cheese sauce &amp; bake.</p>
				<textarea itemprop="description">Warm &amp; bubbly comfort food.</textarea>
			</div>
		</article>
	</main>
	<footer><p>Footer noise</p></footer>
</body>
</html>`;

	const options = defaultParserOptions('https://recipes.example.com/start');
	const full = parseRecipeHtml(html, options);
	const bySeven = parseInChunks(html, 7, options);
	const byOne = parseInChunks(html, 1, options);

	assert.deepEqual(bySeven, full);
	assert.deepEqual(byOne, full);

	assert.equal(full.sourceUrl, 'https://recipes.example.com/mac-and-cheese?a=1&b=2');
	assert.equal(full.metaTitle, 'Mac and Cheese "Deluxe"');
	assert.equal(full.metaCaption, 'Creamy and rich\nBaked until golden.');
	assert.equal(full.metaImage, 'https://recipes.example.com/images/mac.jpg');
	assert.equal(full.siteName, 'Kitchen & Co');
	assert.deepEqual(full.pageTitles, ['Mac & Cheese — Classic', "Mac & Cheese 'Deluxe'"]);
	assert.equal(full.jsonLdRecords.length, 1);
	assert.equal(full.microdataRecipeCandidates.length, 1);
	assert.equal(full.microdataRecipeCandidates[0].name, 'Microdata Mac & Cheese');
	assert.deepEqual(full.microdataRecipeCandidates[0].recipeIngredient, [
		'2 cups elbow macaroni',
		'1 cup cheddar & gruyere'
	]);
	assert.deepEqual(full.microdataRecipeCandidates[0].recipeInstructions, [
		'Boil pasta until tender.',
		'Fold into cheese sauce & bake.'
	]);
	assert.equal(full.microdataRecipeCandidates[0].description, 'Warm & bubbly comfort food.');
	assert.ok(full.bodyText.includes('Use 1 < 2 cups of milk & stir well.'));
	assert.ok(!full.bodyText.includes('Footer noise'));
	assert.ok(!full.bodyText.includes('Home'));
});

test('raw-text collectors bound tiny parser chunks and preserve exact title and JSON-LD text', () => {
	const title = 'One character at a time '.repeat(40).trim();
	const record = {
		'@type': 'Article',
		headline: 'Tiny chunks',
		description: 'Description preserved exactly. '.repeat(80)
	};
	const html = `<html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify(record)}</script></head><body><p>Readable body.</p></body></html>`;
	const flushCounts: Record<'jsonLd' | 'title', number[]> = { jsonLd: [], title: [] };
	const parsed = parseInChunks(
		html,
		1,
		defaultParserOptions('https://recipes.example.com/tiny-chunks', {
			onRawTextCollectorFlush: (collector, partCount) => flushCounts[collector].push(partCount)
		})
	);

	assert.equal(parsed.pageTitles[0], title);
	assert.deepEqual(parsed.jsonLdRecords, [record]);
	for (const collector of ['jsonLd', 'title'] as const) {
		assert.ok(
			flushCounts[collector].length > 0,
			`${collector} collector should flush bounded batches`
		);
		assert.ok(flushCounts[collector].every((partCount) => partCount <= 256));
	}
});

test('importRecipeFromUrl parses one-byte response chunks with exact structured output', async () => {
	const structuredJson = JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'One Byte Stew',
		description: 'One-byte chunking '.repeat(500),
		recipeYield: '3 servings',
		recipeIngredient: ['2 cups beans', '1 cup broth'],
		recipeInstructions: ['Simmer until tender.']
	});
	const html = `<html><head><title>One Byte Stew</title><script type="application/ld+json">${structuredJson}</script></head><body></body></html>`;
	const bytes = new TextEncoder().encode(html);
	const result = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/one-byte-stew' },
		async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						for (let offset = 0; offset < bytes.length; offset += 1) {
							controller.enqueue(bytes.subarray(offset, offset + 1));
						}
						controller.close();
					}
				}),
				{ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
			)
	);

	assert.equal(result.recipe.title, 'One Byte Stew');
	assert.equal(result.recipe.ingredients.length, 2);
	assert.deepEqual(result.recipe.steps, ['Simmer until tender.']);
});

test('importRecipeFromUrl parses JSON-LD at most once on structured hits with adjustments and on fallback pages with JSON-LD captions', async () => {
	const originalJsonParse = JSON.parse;

	// 1. Structured JSON-LD recipe hit with notes + adjustments (no fallback AI provider)
	const structuredJson = JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Recipe',
		name: 'Single Pass Soup',
		recipeYield: '4 servings',
		recipeIngredient: ['2 cups broth', '1 cup lentils'],
		recipeInstructions: ['Simmer lentils in broth for 25 minutes.']
	});
	const structuredHtml = `<!DOCTYPE html><html><head><title>Single Pass Soup</title><script type="application/ld+json">${structuredJson}</script></head><body><h1>Single Pass Soup</h1><p>Body</p></body></html>`;

	let structuredParseCalls = 0;
	let streamReads = 0;
	const structuredBytes = new TextEncoder().encode(structuredHtml);
	const structuredFetcher = async () =>
		new Response(
			new ReadableStream({
				start(controller) {
					const mid = Math.floor(structuredBytes.byteLength / 2);
					controller.enqueue(structuredBytes.subarray(0, mid));
					controller.enqueue(structuredBytes.subarray(mid));
					controller.close();
				}
			}),
			{ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
		);

	JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
		if (typeof text === 'string' && text.includes('Single Pass Soup')) {
			structuredParseCalls += 1;
		}
		return originalJsonParse(text, reviver);
	}) as typeof JSON.parse;

	try {
		const result = await importRecipeFromUrl(
			{
				url: 'https://recipes.example.com/single-pass-soup',
				notes: 'Single Pass Soup\nExtra herbs',
				adjustments: 'Make it spicy'
			},
			async (_url, _signal) => {
				streamReads += 1;
				return structuredFetcher();
			}
		);
		assert.equal(result.recipe.title, 'Single Pass Soup');
		assert.equal(streamReads, 1);
		assert.equal(
			structuredParseCalls,
			1,
			'structured JSON-LD script must be JSON.parsed strictly once even with adjustments'
		);
	} finally {
		JSON.parse = originalJsonParse;
	}

	// 2. Fallback page with non-recipe JSON-LD caption (Article / VideoObject)
	const captionJson = JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'VideoObject',
		name: 'Fallback Video Title',
		description: 'Just a short clip description without measured ingredients.'
	});
	const fallbackHtml = `<!DOCTYPE html><html><head><title>Fallback Page</title><script type="application/ld+json">${captionJson}</script></head><body><main><p>Readable fallback body text for the recipe.</p></main></body></html>`;

	let fallbackParseCalls = 0;
	JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
		if (typeof text === 'string' && text.includes('Fallback Video Title')) {
			fallbackParseCalls += 1;
		}
		return originalJsonParse(text, reviver);
	}) as typeof JSON.parse;

	try {
		await assert.rejects(
			() =>
				importRecipeFromUrl(
					{
						url: 'https://recipes.example.com/fallback-video',
						notes: 'Fallback Page\nMy note'
					},
					async () =>
						new Response(fallbackHtml, {
							status: 200,
							headers: { 'content-type': 'text/html; charset=utf-8' }
						})
				),
			(error: unknown) => error instanceof AIRequestError && error.code === 'ai_connection_required'
		);
		assert.equal(
			fallbackParseCalls,
			1,
			'fallback JSON-LD script must be JSON.parsed strictly once across structured lookup and resolveFallbackPageMetadata'
		);
	} finally {
		JSON.parse = originalJsonParse;
	}
});

test('captureRecipe parses JSON-LD at most once and reuses single-pass body text and titles', async () => {
	const originalJsonParse = JSON.parse;
	const captionJson = JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'Article',
		headline: 'Capture Fallback Headline',
		description: 'A quick kitchen story.'
	});
	const html = `<!DOCTYPE html><html><head><title>Capture Page Title</title><script type="application/ld+json">${captionJson}</script></head><body><main><h1>Capture Page Heading</h1><p>1 cup oats, 2 cups milk. Simmer 10 minutes.</p></main></body></html>`;

	let jsonLdParseCalls = 0;
	JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
		if (typeof text === 'string' && text.includes('Capture Fallback Headline')) {
			jsonLdParseCalls += 1;
		}
		return originalJsonParse(text, reviver);
	}) as typeof JSON.parse;

	try {
		const result = await runAIRequest(
			{
				action: 'capture',
				provider: 'openai',
				model: 'gpt-4.1-mini',
				apiKey: 'sk-test-key',
				url: 'https://recipes.example.com/capture-oats',
				prompt: 'Capture Page Heading\nDouble the cinnamon'
			},
			async () =>
				new Response(
					JSON.stringify({
						choices: [
							{
								message: {
									content: JSON.stringify({
										title: 'Cinnamon Oats',
										description: 'Warm oats.',
										image: '',
										time: 10,
										prepTime: 2,
										cookTime: 8,
										servings: 2,
										difficulty: 'Easy',
										cuisine: 'American',
										tags: ['breakfast'],
										ingredients: [
											{ name: 'oats', quantity: 1, unit: 'cup', category: 'Grains' },
											{ name: 'milk', quantity: 2, unit: 'cup', category: 'Dairy' }
										],
										steps: ['Simmer oats and milk for 10 minutes.'],
										nutrition: {
											calories: 250,
											fat: 5,
											saturatedFat: 2,
											sodium: 100,
											carbs: 40,
											fiber: 5,
											sugar: 8,
											protein: 10
										},
										assumptions: []
									})
								}
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				),
			async () =>
				new Response(html, {
					status: 200,
					headers: { 'content-type': 'text/html; charset=utf-8' }
				})
		);
		assert.ok('recipe' in result);
		assert.equal(result.recipe.title, 'Cinnamon Oats');
		assert.equal(
			jsonLdParseCalls,
			1,
			'captureRecipe must JSON.parse each JSON-LD script at most once'
		);
	} finally {
		JSON.parse = originalJsonParse;
	}
});

test('streaming decodeRecipePageHtml enforces MAX_RECIPE_PAGE_BYTES and requestSignal aborts incrementally', async () => {
	// 1. Oversized stream cancels early with 413
	let chunksPulled = 0;
	const chunk = new Uint8Array(250_000).fill(0x61); // 'a'
	const oversizedStream = new ReadableStream<Uint8Array>({
		pull(controller) {
			chunksPulled += 1;
			if (chunksPulled > 10) {
				controller.close();
				return;
			}
			controller.enqueue(chunk);
		}
	});

	await assert.rejects(
		() =>
			importRecipeFromUrl(
				{ url: 'https://recipes.example.com/oversized' },
				async () =>
					new Response(oversizedStream, {
						status: 200,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					})
			),
		(error: unknown) => error instanceof AIRequestError && error.status === 413
	);
	assert.ok(chunksPulled <= 6, `expected early stream cancellation, pulled ${chunksPulled} chunks`);

	// 2. Aborted requestSignal stops streaming cleanly
	const controller = new AbortController();
	let abortedStreamReads = 0;
	const slowStream = new ReadableStream<Uint8Array>({
		pull(streamController) {
			abortedStreamReads += 1;
			if (abortedStreamReads === 1) {
				streamController.enqueue(new TextEncoder().encode('<!DOCTYPE html><html><head>'));
				controller.abort();
			} else {
				streamController.enqueue(new TextEncoder().encode('<title>Never</title>'));
			}
		}
	});

	await assert.rejects(
		() =>
			importRecipeFromUrl(
				{ url: 'https://recipes.example.com/aborted' },
				async () =>
					new Response(slowStream, {
						status: 200,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					}),
				controller.signal
			),
		(error: unknown) => error instanceof AIRequestError && error.status === 499
	);
});

test('recipe-html-parser enforces 50-script limit, 500-microdata-scope limit, 20k body text cap, and chunked charset sniffing', async () => {
	// 50 JSON-LD scripts cap
	const scripts = Array.from(
		{ length: 55 },
		(_, i) => `<script type="application/ld+json">{"idx":${i}}</script>`
	).join('');
	let parseCount = 0;
	const parsedScripts = parseRecipeHtml(
		`<html><head>${scripts}</head><body><p>hi</p></body></html>`,
		defaultParserOptions('https://recipes.example.com/scripts', {
			onJsonLdParse: () => {
				parseCount += 1;
			}
		})
	);
	assert.equal(parseCount, 50);
	assert.equal(parsedScripts.jsonLdRecords.length, 50);

	// 500 microdata scopes cap
	const scopes = Array.from(
		{ length: 510 },
		(_, i) =>
			`<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">R${i}</span></div>`
	).join('');
	const parsedScopes = parseRecipeHtml(
		`<html><body>${scopes}</body></html>`,
		defaultParserOptions('https://recipes.example.com/scopes')
	);
	assert.equal(parsedScopes.microdataRecipeCandidates.length, 500);

	// 20,000-char body text cap
	const longParagraph = `<p>${'recipe&amp;flavor!'.repeat(2_000)}</p>`;
	const parsedLong = parseRecipeHtml(
		`<html><body><main>${longParagraph}</main></body></html>`,
		defaultParserOptions('https://recipes.example.com/long')
	);
	assert.equal(parsedLong.bodyText.length, 20_000);
	assert.equal(decodeHtmlEntities('no entities here'), 'no entities here');

	// Chunked windows-1252 charset sniffing across small initial chunks
	const latinBytes = Uint8Array.from([
		...Buffer.from('<!DOCTYPE html><html><head><meta charset="windows-1252"><title>Caf'),
		0xe9, // 'é' in windows-1252
		...Buffer.from('</title><script type="application/ld+json">{"@type":"Recipe","name":"Caf'),
		0xe9,
		...Buffer.from(
			' Tart","recipeIngredient":["1 cup flour"],"recipeInstructions":["Bake."]}</script></head><body></body></html>'
		)
	]);
	const chunkedLatinStream = new ReadableStream<Uint8Array>({
		start(ctrl) {
			for (let offset = 0; offset < latinBytes.byteLength; offset += 16) {
				ctrl.enqueue(latinBytes.subarray(offset, offset + 16));
			}
			ctrl.close();
		}
	});
	const latinResult = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/cafe-tart' },
		async () =>
			new Response(chunkedLatinStream, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})
	);
	assert.equal(latinResult.recipe.title, 'Café Tart');
});

test('decodeHtmlEntities and parseRecipeHtml decode culinary entities, reject NUL code points, and preserve tags and whitespace', () => {
	assert.equal(
		decodeHtmlEntities(
			'9&Prime; &times; 13&Prime; pan &mdash; Chef&rsquo;s 1&frac12; cups at 350&deg;F (5&prime; rest)'
		),
		'9″ × 13″ pan — Chef’s 1½ cups at 350°F (5′ rest)'
	);
	assert.equal(
		decodeHtmlEntities('Keep &#0; and &#x0; and &#x110000; and &unknown; literal'),
		'Keep &#0; and &#x0; and &#x110000; and &unknown; literal'
	);
	assert.equal(
		decodeHtmlEntities('<p>Use 1 < 2 &amp; 3&frac12; cups</p>\n  <span>Line 2</span>'),
		'<p>Use 1 < 2 & 3½ cups</p>\n  <span>Line 2</span>'
	);

	const html = `<!DOCTYPE html>
<html lang="en">
<head>
	<title>Chef&rsquo;s Tart &mdash; 9&Prime; &times; 13&Prime;</title>
	<meta property="og:title" content="Chef&rsquo;s Tart &mdash; 350&deg;F">
	<meta property="og:description" content="Bake at 350&deg;F&#10;Use 1&frac12; cups &#0; &#x0;">
</head>
<body>
	<main>
		<article>
			<p>Bake in a 9&Prime; &times; 13&Prime; pan at 350&deg;F with 1&frac12; cups milk &#0; &#x0;.</p>
			<div itemscope itemtype="https://schema.org/Recipe">
				<span itemprop="name">Chef&rsquo;s Tart &mdash; Classic</span>
				<ul>
					<li itemprop="recipeIngredient">1&frac12; cups milk &times; 2</li>
				</ul>
				<p itemprop="recipeInstructions">Bake at 350&deg;F in a 9&Prime; pan &#0; &#x0;.</p>
			</div>
		</article>
	</main>
</body>
</html>`;

	const parsed = parseRecipeHtml(html, defaultParserOptions('https://recipes.example.com/tart'));

	assert.deepEqual(parsed.pageTitles, ['Chef’s Tart — 9″ × 13″']);
	assert.equal(parsed.metaTitle, 'Chef’s Tart — 350°F');
	assert.equal(parsed.metaCaption, 'Bake at 350°F\nUse 1½ cups &#0; &#x0;');
	assert.ok(
		parsed.bodyText.includes('Bake in a 9″ × 13″ pan at 350°F with 1½ cups milk &#0; &#x0;.')
	);
	assert.equal(parsed.microdataRecipeCandidates.length, 1);
	assert.equal(parsed.microdataRecipeCandidates[0].name, 'Chef’s Tart — Classic');
	assert.deepEqual(parsed.microdataRecipeCandidates[0].recipeIngredient, ['1½ cups milk × 2']);
	assert.deepEqual(parsed.microdataRecipeCandidates[0].recipeInstructions, [
		'Bake at 350°F in a 9″ pan &#0; &#x0;.'
	]);
});

test('recipe-html-parser counts only active application/ld+json scripts toward the 50-script cap', async () => {
	// 1. JSON-LD after 60 regular scripts (including mixed-case MIME type with charset parameter)
	const regularScripts = Array.from({ length: 60 }, (_, i) => {
		if (i % 4 === 0)
			return `<script>window.__cfg_${i} = "<p>hidden script text ${i}</p>";</script>`;
		if (i % 4 === 1) return `<script type="text/javascript">console.log(${i});</script>`;
		if (i % 4 === 2) return `<script type="module">export const n = ${i};</script>`;
		return `<script type="application/json">{"notJsonLd":${i}}</script>`;
	}).join('');
	const scriptHeavyHtml = `<!DOCTYPE html><html><head>${regularScripts}<script type="APPLICATION/LD+JSON; charset=utf-8">{"@context":"https://schema.org","@type":"Recipe","name":"Script Heavy Pasta","recipeIngredient":["1 lb pasta","2 cloves garlic"],"recipeInstructions":["Boil pasta.","Toss with garlic."]}</script></head><body><main><p>Visible recipe body.</p></main></body></html>`;

	let scriptHeavyParseCount = 0;
	const scriptHeavyOptions = defaultParserOptions('https://recipes.example.com/script-heavy', {
		onJsonLdParse: () => {
			scriptHeavyParseCount += 1;
		}
	});
	const parsedScriptHeavy = parseRecipeHtml(scriptHeavyHtml, scriptHeavyOptions);
	assert.equal(scriptHeavyParseCount, 1);
	assert.equal(parsedScriptHeavy.jsonLdRecords.length, 1);
	assert.equal(
		(parsedScriptHeavy.jsonLdRecords[0] as { name?: string }).name,
		'Script Heavy Pasta'
	);
	assert.ok(parsedScriptHeavy.bodyText.includes('Visible recipe body.'));
	assert.ok(!parsedScriptHeavy.bodyText.includes('hidden script text'));

	// Chunked streaming parity across single-chunk, 7-char, and 1-char boundaries
	const parityOptions = defaultParserOptions('https://recipes.example.com/script-heavy');
	assert.deepEqual(parseInChunks(scriptHeavyHtml, 7, parityOptions), parsedScriptHeavy);
	assert.deepEqual(parseInChunks(scriptHeavyHtml, 1, parityOptions), parsedScriptHeavy);

	// Deterministic importRecipeFromUrl succeeds without AI fallback
	const imported = await importRecipeFromUrl(
		{ url: 'https://recipes.example.com/script-heavy' },
		async () =>
			new Response(scriptHeavyHtml, {
				status: 200,
				headers: { 'content-type': 'text/html; charset=utf-8' }
			})
	);
	assert.equal(imported.recipe.title, 'Script Heavy Pasta');
	assert.equal(imported.recipe.ingredients.length, 2);
	assert.deepEqual(imported.recipe.steps, ['Boil pasta.', 'Toss with garlic.']);

	// 2. JSON-LD inside <template>, <noscript>, and <svg> is ignored and does not consume the 50-script cap
	const inertTemplateScripts = Array.from(
		{ length: 20 },
		(_, i) => `<script type="application/ld+json">{"inert":"template-${i}"}</script>`
	).join('');
	const inertNoscriptScripts = Array.from(
		{ length: 20 },
		(_, i) => `<script type="application/ld+json">{"inert":"noscript-${i}"}</script>`
	).join('');
	const inertSvgScripts = Array.from(
		{ length: 15 },
		(_, i) => `<script type="application/ld+json">{"inert":"svg-${i}"}</script>`
	).join('');
	const activeJsonLdScripts = Array.from(
		{ length: 52 },
		(_, i) => `<script type="application/ld+json">{"activeIdx":${i}}</script>`
	).join('');
	const inertAndActiveHtml = `<html><head><template>${inertTemplateScripts}</template><noscript>${inertNoscriptScripts}</noscript><svg>${inertSvgScripts}</svg>${activeJsonLdScripts}</head><body><p>Body</p></body></html>`;

	let activeParseCount = 0;
	const parsedInertAndActive = parseRecipeHtml(
		inertAndActiveHtml,
		defaultParserOptions('https://recipes.example.com/inert-and-active', {
			onJsonLdParse: () => {
				activeParseCount += 1;
			}
		})
	);
	assert.equal(activeParseCount, 50);
	assert.equal(parsedInertAndActive.jsonLdRecords.length, 50);
	assert.deepEqual(parsedInertAndActive.jsonLdRecords[0], { activeIdx: 0 });
	assert.deepEqual(parsedInertAndActive.jsonLdRecords[49], { activeIdx: 49 });

	const inertParityOptions = defaultParserOptions('https://recipes.example.com/inert-and-active');
	assert.deepEqual(parseInChunks(inertAndActiveHtml, 7, inertParityOptions), parsedInertAndActive);
	assert.deepEqual(parseInChunks(inertAndActiveHtml, 1, inertParityOptions), parsedInertAndActive);

	// 3. Malformed active JSON-LD blocks still count toward the 50-script cap
	const malformedJsonLdScripts = Array.from(
		{ length: 50 },
		(_, i) => `<script type="application/ld+json">{broken-${i}</script>`
	).join('');
	const malformedHtml = `<html><head>${malformedJsonLdScripts}<script type="application/ld+json">{"afterCap":true}</script></head><body></body></html>`;
	let malformedParseCount = 0;
	const parsedMalformed = parseRecipeHtml(
		malformedHtml,
		defaultParserOptions('https://recipes.example.com/malformed', {
			onJsonLdParse: () => {
				malformedParseCount += 1;
			}
		})
	);
	assert.equal(malformedParseCount, 50);
	assert.equal(parsedMalformed.jsonLdRecords.length, 0);
});

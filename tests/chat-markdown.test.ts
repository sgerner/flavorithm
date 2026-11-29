import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as svelte from 'svelte';
import * as chatMarkdownMod from '../src/lib/chat-markdown.ts';
import { inlineText, parseChatMarkdown, safeMarkdownHref } from '../src/lib/chat-markdown.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

const chatMarkdownSource = readFileSync('src/lib/components/ChatMarkdown.svelte', 'utf8');
const chatMarkdownServerJs = ts.transpileModule(
	compile(chatMarkdownSource, {
		filename: 'src/lib/components/ChatMarkdown.svelte',
		generate: 'server'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

const ChatMarkdownComponent = (() => {
	const moduleObj = { exports: {} as { default?: unknown } };
	const modules: Record<string, unknown> = {
		svelte,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': {},
		'#lib/chat-markdown.ts': chatMarkdownMod
	};
	runInNewContext(chatMarkdownServerJs, {
		exports: moduleObj.exports,
		module: moduleObj,
		require(specifier: string) {
			if (specifier in modules) return modules[specifier];
			throw new Error(`Unexpected ChatMarkdown SSR import: ${specifier}`);
		}
	});
	return moduleObj.exports.default as svelte.Component<{ content: string }>;
})();

function stripHtmlComments(html: string): string {
	let result = html;
	while (true) {
		const start = result.indexOf('<!--');
		if (start === -1) return result;
		const end = result.indexOf('-->', start + 4);
		if (end === -1) return result.slice(0, start);
		result = result.slice(0, start) + result.slice(end + 3);
	}
}

function renderChatMarkdown(content: string): string {
	return stripHtmlComments(render(ChatMarkdownComponent, { props: { content } }).body);
}

test('raw HTML remains literal text and unsafe link destinations are not clickable', () => {
	const blocks = parseChatMarkdown(
		'<script>alert(1)</script>\n\n[click](javascript:alert(1)) [also](data:text/html,x)'
	);
	assert.deepEqual(blocks[0], { type: 'text-block', text: '<script>alert(1)</script>' });
	assert.equal(blocks[1]?.type, 'paragraph');
	if (blocks[1]?.type !== 'paragraph') assert.fail('expected paragraph');
	assert.deepEqual(blocks[1].children, [
		{ type: 'text', text: 'click' },
		{ type: 'text', text: ' ' },
		{ type: 'text', text: 'also' }
	]);
	assert.equal(safeMarkdownHref('//evil.example/path'), undefined);
	assert.equal(safeMarkdownHref('\\\\evil.example'), undefined);
});

test('allows only safe link protocols and local root/hash destinations', () => {
	assert.equal(safeMarkdownHref('https://example.com/a'), 'https://example.com/a');
	assert.equal(safeMarkdownHref('MAILTO:test@example.com'), 'MAILTO:test@example.com');
	assert.equal(safeMarkdownHref('/recipes/pasta'), '/recipes/pasta');
	assert.equal(safeMarkdownHref('#details'), '#details');
	assert.equal(safeMarkdownHref('javascript:alert(1)'), undefined);
	assert.equal(safeMarkdownHref('data:image/svg+xml,x'), undefined);
	assert.equal(safeMarkdownHref('relative/path'), undefined);
	assert.equal(safeMarkdownHref('/\t/evil.example'), undefined);
	assert.equal(safeMarkdownHref('java\nscript:alert(1)'), undefined);
	assert.equal(safeMarkdownHref('https://example.com/\u0000path'), undefined);
});

test('parses common GFM blocks and inline formatting into semantic nodes', () => {
	const blocks = parseChatMarkdown(
		[
			'# Dinner',
			'',
			'**Bold**, *italic*, ~~removed~~, `code`, and [recipe](/recipes/1).',
			'',
			'- one',
			'- two',
			'',
			'> Keep it simple.',
			'',
			'| Food | Count |',
			'| --- | ---: |',
			'| pasta | 2 |',
			'',
			'```txt',
			'<b>literal</b>',
			'```'
		].join('\n')
	);
	assert.equal(blocks[0]?.type, 'heading');
	assert.equal(blocks[1]?.type, 'paragraph');
	if (blocks[1]?.type !== 'paragraph') assert.fail('expected paragraph');
	assert.deepEqual(
		blocks[1].children.map((node) => node.type),
		['strong', 'text', 'em', 'text', 'del', 'text', 'code', 'text', 'link', 'text']
	);
	assert.equal(blocks[2]?.type, 'list');
	if (blocks[2]?.type !== 'list') assert.fail('expected list');
	assert.deepEqual(
		blocks[2].items.map((item) => item.checked),
		[undefined, undefined]
	);
	assert.equal(blocks[3]?.type, 'quote');
	assert.equal(blocks[4]?.type, 'table');
	assert.deepEqual(blocks[5], {
		type: 'code',
		label: 'Dinner: txt code block',
		text: '<b>literal</b>'
	});
});

test('images are represented as alt text with a safe optional link, never an embed', () => {
	const blocks = parseChatMarkdown(
		'![remote photo](https://images.example/photo.jpg) and ![bad](javascript:alert(1))'
	);
	assert.equal(blocks[0]?.type, 'paragraph');
	if (blocks[0]?.type !== 'paragraph') assert.fail('expected paragraph');
	assert.deepEqual(
		blocks[0].children.filter((node) => node.type === 'image'),
		[
			{ type: 'image', alt: 'remote photo', href: 'https://images.example/photo.jpg' },
			{ type: 'image', alt: 'bad', href: undefined }
		]
	);
});

test('headings normalize into h3 through h6 under the chat dialog heading', () => {
	const fromH1 = parseChatMarkdown(
		'# Dinner\n\n## Sides\n\n### Sauce\n\n#### Garnish\n\n##### Extra'
	);
	assert.deepEqual(
		fromH1.map((node) => (node.type === 'heading' ? node.depth : null)),
		[3, 4, 5, 6, 6]
	);
	const fromH2 = parseChatMarkdown('## Tonight\n\n### Prep');
	assert.deepEqual(
		fromH2.map((node) => (node.type === 'heading' ? node.depth : null)),
		[3, 4]
	);
	const fromH3 = parseChatMarkdown('### Already nested\n\n#### Detail');
	assert.deepEqual(
		fromH3.map((node) => (node.type === 'heading' ? node.depth : null)),
		[3, 4]
	);
});

test('strips unlinked alt-less images and labels linked alt-less images by host without "Image"', () => {
	const blocks = parseChatMarkdown(
		[
			'![]() ![](javascript:alert(1)) ![   ](relative/path)',
			'',
			'![](https://www.seriouseats.com/pasta.jpg) and ![/local](/recipes/1) and ![mail](mailto:chef@example.com) and ![](mailto:chef@example.com) and ![](#steps)',
			'',
			'[![](https://cdn.example.org/hero.png)](https://recipes.example.org/soup)'
		].join('\n')
	);
	assert.equal(blocks[0]?.type, 'paragraph');
	if (blocks[0]?.type !== 'paragraph') assert.fail('expected first paragraph');
	assert.equal(
		blocks[0].children.some((node) => node.type === 'image'),
		false
	);

	assert.equal(blocks[1]?.type, 'paragraph');
	if (blocks[1]?.type !== 'paragraph') assert.fail('expected second paragraph');
	const images = blocks[1].children.filter((node) => node.type === 'image');
	assert.deepEqual(images, [
		{
			type: 'image',
			alt: 'Open media from seriouseats.com',
			href: 'https://www.seriouseats.com/pasta.jpg'
		},
		{ type: 'image', alt: '/local', href: '/recipes/1' },
		{ type: 'image', alt: 'mail', href: 'mailto:chef@example.com' },
		{ type: 'image', alt: 'Email link (example.com)', href: 'mailto:chef@example.com' },
		{ type: 'image', alt: 'Section link (steps)', href: '#steps' }
	]);
	for (const img of images) {
		assert.equal(img.alt.includes('Image'), false);
	}

	assert.equal(blocks[2]?.type, 'paragraph');
	if (blocks[2]?.type !== 'paragraph') assert.fail('expected third paragraph');
	assert.deepEqual(blocks[2].children, [
		{
			type: 'link',
			href: 'https://recipes.example.org/soup',
			children: [{ type: 'text', text: 'Open media from recipes.example.org' }]
		}
	]);
});

test('computes unique descriptive labels for markdown tables', () => {
	const blocks = parseChatMarkdown(
		[
			'## Pantry stock',
			'',
			'| Ingredient | Quantity |',
			'| --- | --- |',
			'| Flour | 500 g |',
			'',
			'| Ingredient | Quantity |',
			'| --- | --- |',
			'| Sugar | 200 g |',
			'',
			'## Shopping',
			'',
			'| Item | Aisle |',
			'| --- | --- |',
			'| Milk | Dairy |'
		].join('\n')
	);
	const tables = blocks.filter((node) => node.type === 'table');
	assert.equal(tables.length, 3);
	const labels = tables.map((table) => table.label);
	assert.equal(new Set(labels).size, 3);
	assert.deepEqual(labels, [
		'Pantry stock: Ingredient, Quantity table',
		'Pantry stock: Ingredient, Quantity table (2)',
		'Shopping: Item, Aisle table'
	]);
});

test('flags break-adjacent links as stacked while keeping inline prose links unflagged', () => {
	const blocks = parseChatMarkdown(
		[
			'Read [pasta guide](https://example.com/pasta) before cooking.',
			'',
			'[Monday dinner](https://example.com/mon)\n[Tuesday dinner](https://example.com/tue)\n[Wednesday dinner](https://example.com/wed)'
		].join('\n')
	);
	if (blocks[0]?.type !== 'paragraph' || blocks[1]?.type !== 'paragraph') {
		assert.fail('expected paragraphs');
	}
	const inlineLink = blocks[0].children.find((node) => node.type === 'link');
	assert.deepEqual(inlineLink, {
		type: 'link',
		href: 'https://example.com/pasta',
		children: [{ type: 'text', text: 'pasta guide' }]
	});
	const stackedLinks = blocks[1].children.filter((node) => node.type === 'link');
	assert.equal(stackedLinks.length, 3);
	for (const link of stackedLinks) {
		assert.equal(link.stacked, true);
	}
});

test('computes unique descriptive labels for code blocks across headings, languages, and unlabeled fallbacks', () => {
	const blocks = parseChatMarkdown(
		[
			'```',
			'plain 1',
			'```',
			'',
			'```',
			'plain 2',
			'```',
			'',
			'```json',
			'{"a":1}',
			'```',
			'',
			'```json',
			'{"a":2}',
			'```',
			'',
			'## Prep steps',
			'',
			'```ts title="steps.ts"',
			'const ready = true;',
			'```',
			'',
			'```ts',
			'const done = true;',
			'```',
			'',
			'```',
			'untagged under heading',
			'```',
			'',
			'## JSON',
			'',
			'```json',
			'{"same":true}',
			'```'
		].join('\n')
	);
	const codes = blocks.filter((node) => node.type === 'code');
	assert.equal(codes.length, 8);
	const labels = codes.map((code) => code.label);
	assert.equal(new Set(labels).size, 8);
	assert.deepEqual(labels, [
		'Code block 1',
		'Code block 2',
		'json code block',
		'json code block (2)',
		'Prep steps: ts code block',
		'Prep steps: ts code block (2)',
		'Prep steps code block',
		'JSON code block'
	]);
});

test('parses tight, loose, ordered, mixed, and nested GFM checklists without duplicate [x] inline text', () => {
	const blocks = parseChatMarkdown(
		[
			'- [x] Tight done',
			'- [ ] Tight todo',
			'- Plain bullet',
			'',
			'- [x] Loose done',
			'',
			'  Follow-up note',
			'- [ ] Loose todo',
			'',
			'1. [x] Step one',
			'2. [ ] Step two',
			'   - [x] Nested task',
			'   - Nested plain'
		].join('\n')
	);
	const lists = blocks.filter((node) => node.type === 'list');
	assert.equal(lists.length, 2);

	const [mixedLoose, orderedNested] = lists;
	assert.equal(mixedLoose?.ordered, false);
	assert.deepEqual(
		mixedLoose?.items.map((item) => item.checked),
		[true, false, undefined, true, false]
	);
	assert.equal('checked' in (mixedLoose?.items[2] ?? {}), false);

	const looseTexts = mixedLoose?.items.map((item) =>
		item.children
			.map((child) => (child.type === 'paragraph' ? inlineText(child.children) : ''))
			.join(' | ')
	);
	assert.deepEqual(looseTexts, [
		'Tight done',
		'Tight todo',
		'Plain bullet',
		'Loose done | Follow-up note',
		'Loose todo'
	]);

	assert.equal(orderedNested?.ordered, true);
	assert.deepEqual(
		orderedNested?.items.map((item) => item.checked),
		[true, false]
	);
	const nestedList = orderedNested?.items[1]?.children.find((child) => child.type === 'list');
	if (!nestedList || nestedList.type !== 'list') assert.fail('expected nested list');
	assert.deepEqual(
		nestedList.items.map((item) => item.checked),
		[true, undefined]
	);
});

test('SSR ChatMarkdown renders focusable labeled code regions, accessible checklists, and scoped/non-empty table headers', () => {
	const html = renderChatMarkdown(
		[
			'## Kitchen CLI',
			'',
			'```sh',
			'echo "<safe>" && printf "long-line"',
			'```',
			'',
			'```',
			'fallback under heading',
			'```',
			'',
			'- [x] Dice onions',
			'- [ ] Simmer broth',
			'- Taste for salt',
			'',
			'1. [x] Boil water',
			'   - [ ] Salt pot',
			'   - Stir gently',
			'',
			'| | Ingredient | ![]() | Qty |',
			'| --- | :--- | :---: | ---: |',
			'| 1 | Garlic | note | 3 |'
		].join('\n')
	);

	assert.match(
		html,
		/<pre tabindex="0" role="region" aria-label="Kitchen CLI: sh code block"[^>]*><code>echo "&lt;safe>" &amp;&amp; printf "long-line"<\/code><\/pre>/
	);
	assert.match(
		html,
		/<pre tabindex="0" role="region" aria-label="Kitchen CLI code block"[^>]*><code>fallback under heading<\/code><\/pre>/
	);

	assert.match(
		html,
		/<li class="task-item[^"]*"><div class="task-row[^"]*"><span class="task-check[^"]*\bchecked\b[^"]*" aria-hidden="true">✓<\/span><span class="visually-hidden">Completed: <\/span>\s*<div class="task-body[^"]*"><p>Dice onions<\/p><\/div><\/div><\/li>/
	);
	assert.match(
		html,
		/<li class="task-item[^"]*"><div class="task-row[^"]*"><span class="task-check[^"]*" aria-hidden="true"><\/span><span class="visually-hidden">Incomplete: <\/span>\s*<div class="task-body[^"]*"><p>Simmer broth<\/p><\/div><\/div><\/li>/
	);
	assert.match(html, /<li><p>Taste for salt<\/p><\/li>/);
	assert.match(
		html,
		/<ol start="1"><li class="task-item[^"]*"><div class="task-row[^"]*"><span class="task-check[^"]*\bchecked\b[^"]*" aria-hidden="true">✓<\/span><span class="visually-hidden">Completed: <\/span>\s*<div class="task-body[^"]*"><p>Boil water<\/p><ul><li class="task-item[^"]*">[\s\S]*?Salt pot[\s\S]*?<\/li><li><p>Stir gently<\/p><\/li><\/ul><\/div><\/div><\/li><\/ol>/
	);

	const theadMatch = html.match(/<thead>([\s\S]*?)<\/thead>/);
	assert.ok(theadMatch, 'expected <thead> in rendered table');
	const thead = theadMatch[1];
	assert.match(thead, /<td><\/td>/);
	assert.match(thead, /<th scope="col" style="text-align:\s*left;?">Ingredient<\/th>/);
	assert.match(thead, /<td style="text-align:\s*center;?"><\/td>/);
	assert.match(thead, /<th scope="col" style="text-align:\s*right;?">Qty<\/th>/);
	assert.doesNotMatch(thead, /<th[^>]*><\/th>/);
});

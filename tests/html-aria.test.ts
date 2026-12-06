import assert from 'node:assert/strict';
import test from 'node:test';
import {
	VOID_TAGS,
	accessibleName,
	accessibleText,
	assertUniqueIds,
	buildIdMap,
	collectText,
	decodeEntities,
	hasAncestorClass,
	hasClass,
	parseHtml,
	queryAll,
	visibleText
} from './helpers/html-aria.ts';

test('decodeEntities decodes HTML entities case-insensitively and preserves unknown sequences', () => {
	assert.equal(
		decodeEntities('Tom &amp; Jerry &lt;3 &gt; &quot;cheese&quot; &#39;n&#x27; &apos;jam&apos;'),
		"Tom & Jerry <3 > \"cheese\" 'n' 'jam'"
	);
	assert.equal(decodeEntities('&AMP; &LT; &GT; &QUOT; &#X27;'), '& < > " \'');
	assert.equal(decodeEntities('plain &unknown; text &'), 'plain &unknown; text &');
});

test('VOID_TAGS covers all 14 HTML5 void elements and parseHtml keeps siblings outside void tags', () => {
	const expectedVoidTags = [
		'area',
		'base',
		'br',
		'col',
		'embed',
		'hr',
		'img',
		'input',
		'link',
		'meta',
		'param',
		'source',
		'track',
		'wbr'
	];
	assert.equal(VOID_TAGS.size, 14);
	assert.deepEqual([...VOID_TAGS].sort(), expectedVoidTags);

	const voidMarkup = expectedVoidTags.map((tag) => `<${tag} data-tag=${tag}>`).join('');
	const doc = parseHtml(`<div id="wrap">${voidMarkup}<span id="after">Tail</span></div>`);
	const wrap = buildIdMap(doc).get('wrap')!;
	assert.equal(wrap.children.length, 15);
	for (const [index, tag] of expectedVoidTags.entries()) {
		const child = wrap.children[index];
		assert.notEqual(typeof child, 'string');
		if (typeof child !== 'string') {
			assert.equal(child.tag, tag);
			assert.equal(child.children.length, 0);
			assert.equal(child.attrs.get('data-tag'), tag);
			assert.equal(child.parent, wrap);
		}
	}
	const after = wrap.children[14];
	assert.notEqual(typeof after, 'string');
	if (typeof after !== 'string') {
		assert.equal(after.tag, 'span');
		assert.equal(accessibleText(after), 'Tail');
	}
});

test('parseHtml parses <svg> subtrees, stops unquoted attributes before />, and handles comments', () => {
	const doc = parseHtml(
		`<button type=button data-mode=compact/>` +
			`<button class="icon-btn"><!-- icon --><svg viewBox="0 0 24 24" aria-hidden=true><title id="svg-title">Chef &amp; Hat</title><g class="layer"><path d="M0 0h24v24H0z" fill=none/></g></svg><span>Cook &lt;now&gt;</span></button>` +
			`<svg focusable=false/><span id="following">Next</span>`
	);

	const buttons = queryAll(doc, (el) => el.tag === 'button');
	assert.equal(buttons.length, 2);
	assert.equal(buttons[0]!.attrs.get('type'), 'button');
	assert.equal(buttons[0]!.attrs.get('data-mode'), 'compact');
	assert.equal(buttons[0]!.children.length, 0);

	const svgElements = queryAll(buttons[1]!, (el) => el.tag === 'svg');
	assert.equal(svgElements.length, 1);
	const svg = svgElements[0]!;
	assert.equal(svg.attrs.get('aria-hidden'), 'true');
	const title = queryAll(svg, (el) => el.tag === 'title')[0]!;
	assert.equal(title.attrs.get('id'), 'svg-title');
	assert.equal(collectText(title), 'Chef & Hat');
	const path = queryAll(svg, (el) => el.tag === 'path')[0]!;
	assert.equal(path.attrs.get('fill'), 'none');
	assert.equal(hasAncestorClass(path, 'icon-btn'), true);
	assert.equal(hasAncestorClass(path, 'layer'), true);
	assert.equal(hasAncestorClass(path, 'missing'), false);
	assert.equal(hasClass(buttons[1]!, 'icon-btn'), true);
	assert.equal(accessibleText(buttons[1]!), 'Cook <now>');

	const following = buildIdMap(doc).get('following');
	assert.ok(following);
	assert.equal(following.parent, doc);
});

test('collectText, accessibleText, and visibleText handle img[alt], .visually-hidden spaces, and skipAriaHidden', () => {
	// Pantry filter pattern: adjacent visible words separated by a .visually-hidden span
	const filterDoc = parseHtml(
		`<button><span>All ingredients</span><span class="visually-hidden">, </span><span>2</span><span class="visually-hidden"> items</span></button>`
	);
	const filterBtn = queryAll(filterDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(accessibleText(filterBtn), 'All ingredients, 2 items');
	assert.equal(visibleText(filterBtn), 'All ingredients 2');

	// Cooking step pattern: leading .visually-hidden label + aria-hidden="true" step number
	const stepDoc = parseHtml(
		`<button><span class="visually-hidden">Step 01</span><span aria-hidden="true">01</span></button>`
	);
	const stepBtn = queryAll(stepDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(accessibleText(stepBtn), 'Step 01');
	assert.equal(visibleText(stepBtn), '01');
	assert.equal(visibleText(stepBtn, { skipAriaHidden: false }), '01');
	assert.equal(visibleText(stepBtn, { skipAriaHidden: true }), '');

	// Image alt text participates in accessibleText/accessibleName but not visibleText
	const imgDoc = parseHtml(
		`<button><img src="/basil.png" alt="  Ask   Basil  "><img src="/decor.png"><span>Chat</span></button>`
	);
	const imgBtn = queryAll(imgDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(accessibleText(imgBtn), 'Ask Basil Chat');
	assert.equal(visibleText(imgBtn), 'Chat');
	assert.equal(collectText(imgBtn, { includeImgAlt: false }), 'Chat');
});

test('assertUniqueIds and accessibleName enforce unique non-empty IDs and existing aria-labelledby targets', () => {
	const validDoc = parseHtml(
		`<span id="hdr-1">Olive oil</span><span id="hdr-2">  2   tbsp </span>` +
			`<div id="grp" role="group" aria-labelledby="hdr-1 hdr-2" aria-label="Ignored fallback"></div>` +
			`<button id="labelled" aria-label="  Save   recipe \n "></button>`
	);
	const idMap = assertUniqueIds(validDoc, 'valid fixture');
	assert.equal(accessibleName(idMap.get('grp')!, idMap), 'Olive oil 2 tbsp');
	assert.equal(accessibleName(idMap.get('labelled')!, idMap), 'Save recipe');

	const emptyIdDoc = parseHtml(`<div id="   "></div>`);
	assert.throws(
		() => assertUniqueIds(emptyIdDoc, 'empty check'),
		/empty check: expected non-empty id on <div>/
	);

	const dupIdDoc = parseHtml(`<input id="dup"><input id="dup">`);
	assert.throws(() => assertUniqueIds(dupIdDoc), /duplicate DOM id "dup" rendered/);

	const missingTargetDoc = parseHtml(
		`<button aria-labelledby="hdr-1 missing-id">Fallback</button>`
	);
	const partialIds = buildIdMap(validDoc);
	const brokenBtn = queryAll(missingTargetDoc, (el) => el.tag === 'button')[0]!;
	assert.throws(
		() => accessibleName(brokenBtn, partialIds),
		/aria-labelledby target "missing-id" must exist/
	);
});

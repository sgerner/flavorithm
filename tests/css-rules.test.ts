import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
	extractCssRuleBlocks,
	extractSvelteStyle,
	extractSvelteStyleBlocks,
	lineNumberAt,
	parseCssDeclarations,
	parseCssRules,
	splitTopLevelSelectors,
	stripCssComments,
	walkSourceFiles
} from './helpers/css-rules.ts';

const APP_CSS_PATH = path.join(process.cwd(), 'src/app.css');
const SKELETON_THEMES_DIR = path.join(
	process.cwd(),
	'node_modules/@skeletonlabs/skeleton/src/themes'
);

test('extractCssRuleBlocks skips @import and @custom-variant preambles in src/app.css and retains line 29 html rule', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const firstThirtyOneLines = appCss.split('\n').slice(0, 31).join('\n');

	const leadingBlocks = extractCssRuleBlocks(firstThirtyOneLines);
	assert.equal(leadingBlocks.length, 1);
	assert.equal(leadingBlocks[0]!.media, null);
	assert.equal(leadingBlocks[0]!.selector, 'html');
	assert.equal(leadingBlocks[0]!.line, 29);
	assert.deepEqual(parseCssDeclarations(leadingBlocks[0]!), [
		{ prop: 'color-scheme', value: 'light', line: 30 }
	]);

	const fullBlocks = extractCssRuleBlocks(appCss);
	assert.equal(fullBlocks[0]!.selector, 'html');
	assert.equal(fullBlocks[0]!.line, 29);
});

test('splitTopLevelSelectors and expandSelectors preserve :is() and attribute commas in src/app.css', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const expanded = extractCssRuleBlocks(appCss, { expandSelectors: true });

	const expectedLinkSelector =
		':is(.field-help, p, li, blockquote) a:not(.brand):not(.primary):not(.secondary):not(.cream-button):not(.text-button)';
	const linkRule = expanded.find((rule) => rule.selector === expectedLinkSelector);
	assert.ok(linkRule, 'Expected intact :is(.field-help, p, li, blockquote) link rule');
	assert.equal(
		expanded.some(
			(rule) => rule.selector.startsWith(':is(.field-help') && !rule.selector.includes(')')
		),
		false,
		'Expected :is(...) selector never to split on inner commas'
	);

	assert.deepEqual(
		splitTopLevelSelectors(
			`.alpha[data-list="one, two"], :is(.beta, .gamma[title='x, y']) > a, /* , .ignored */ .delta`
		),
		['.alpha[data-list="one, two"]', ":is(.beta, .gamma[title='x, y']) > a", '.delta']
	);
});

test('normalizeParenWhitespace controls inner parenthesis spacing on src/app.css html scroll-padding-bottom', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const htmlScrollSlice = appCss.split('\n').slice(201, 208).join('\n');

	const rawRules = parseCssRules(htmlScrollSlice);
	assert.equal(rawRules.length, 1);
	assert.equal(
		rawRules[0]!.declarations.get('scroll-padding-bottom'),
		'max( calc(6.5rem + env(safe-area-inset-bottom)), var(--toast-clearance, 0px) )'
	);

	const normalizedRules = parseCssRules(htmlScrollSlice, { normalizeParenWhitespace: true });
	assert.equal(
		normalizedRules[0]!.declarations.get('scroll-padding-bottom'),
		'max(calc(6.5rem + env(safe-area-inset-bottom)), var(--toast-clearance, 0px))'
	);

	const block = extractCssRuleBlocks(htmlScrollSlice)[0]!;
	assert.equal(
		parseCssDeclarations(block, { normalizeParenWhitespace: true }).find(
			(decl) => decl.prop === 'scroll-padding-bottom'
		)?.value,
		'max(calc(6.5rem + env(safe-area-inset-bottom)), var(--toast-clearance, 0px))'
	);
});

test('extractCssRuleBlocks recurses into @media while excluding @supports and @keyframes blocks', () => {
	const sampleCss = `
		@supports (display: grid) {
			.supports-only {
				display: grid;
			}
		}
		@keyframes pulse {
			from {
				opacity: 0.4;
			}
			to {
				opacity: 1;
			}
		}
		@media (max-width: 650px) {
			@supports (selector(:has(*))) {
				.nested-supports {
					padding: 0;
				}
			}
			.mobile-card {
				padding: 12px;
			}
		}
		.base-card {
			padding: 20px;
		}
	`;

	const rules = parseCssRules(sampleCss);
	assert.deepEqual(
		rules.map((rule) => ({
			media: rule.media,
			selector: rule.selector,
			padding: rule.declarations.get('padding')
		})),
		[
			{ media: '@media (max-width: 650px)', selector: '.mobile-card', padding: '12px' },
			{ media: null, selector: '.base-card', padding: '20px' }
		]
	);
});

test('stripCssComments, parseCssDeclarations, and parseCssRules preserve line numbers, duplicate fallbacks, and quoted semicolons', () => {
	const css = [
		'/* header',
		'   comment */',
		'.badge[data-sep="a;b"][data-brace="{"] {',
		'\tmin-height: 100vh;',
		'\t/* mid-rule',
		'\t   comment */',
		'\tmin-height: 100dvh;',
		'\tcontent: "x; y: /* keep */ }";',
		'\tbackground-image: url(data:image/svg+xml;utf8,<svg/>);',
		'}'
	].join('\n');

	const stripped = stripCssComments(css);
	assert.equal(lineNumberAt(stripped, stripped.indexOf('.badge')), 3);
	assert.ok(stripped.includes('"x; y: /* keep */ }"'));

	const blocks = extractCssRuleBlocks(css);
	assert.equal(blocks.length, 1);
	assert.equal(blocks[0]!.selector, '.badge[data-sep="a;b"][data-brace="{"]');
	assert.equal(blocks[0]!.line, 3);

	const orderedDecls = parseCssDeclarations(blocks[0]!);
	assert.deepEqual(orderedDecls, [
		{ prop: 'min-height', value: '100vh', line: 4 },
		{ prop: 'min-height', value: '100dvh', line: 7 },
		{ prop: 'content', value: '"x; y: /* keep */ }"', line: 8 },
		{ prop: 'background-image', value: 'url(data:image/svg+xml;utf8,<svg/>)', line: 9 }
	]);

	const mapRules = parseCssRules(css);
	assert.equal(mapRules[0]!.declarations.get('min-height'), '100dvh');
	assert.equal(mapRules[0]!.declarations.get('content'), '"x; y: /* keep */ }"');
	assert.equal(
		mapRules[0]!.declarations.get('background-image'),
		'url(data:image/svg+xml;utf8,<svg/>)'
	);
});

test('extractSvelteStyleBlocks, extractSvelteStyle, and walkSourceFiles handle lang="postcss", non-style tags, and styleless .svelte files', () => {
	const postcssSvelte = [
		'<script lang="ts">',
		'\tconst label = "Ready";',
		'</script>',
		'<style-guide data-note="not a style tag">{label}</style-guide>',
		'<style lang="postcss" data-guard="a > b">',
		'\t.postcss-chip {',
		'\t\tgap: 8px;',
		'\t}',
		'</style>'
	].join('\n');

	const blocks = extractSvelteStyleBlocks(postcssSvelte);
	assert.equal(blocks.length, 1);
	const rules = parseCssRules(extractSvelteStyle(postcssSvelte));
	assert.equal(rules.length, 1);
	assert.equal(rules[0]!.selector, '.postcss-chip');
	assert.equal(rules[0]!.declarations.get('gap'), '8px');

	const modalDialogSource = fs.readFileSync(
		path.join(process.cwd(), 'src/lib/components/ModalDialog.svelte'),
		'utf8'
	);
	assert.deepEqual(extractSvelteStyleBlocks(modalDialogSource), []);
	assert.equal(extractSvelteStyle(modalDialogSource), '');
	assert.deepEqual(parseCssRules(extractSvelteStyle(modalDialogSource)), []);

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'css-rules-walk-'));
	try {
		fs.mkdirSync(path.join(tempDir, 'nested'), { recursive: true });
		fs.writeFileSync(path.join(tempDir, 'b.svelte'), '<div />');
		fs.writeFileSync(path.join(tempDir, 'ignore.txt'), 'skip');
		fs.writeFileSync(path.join(tempDir, 'nested', 'a.css'), '.a { color: red; }');

		const discovered = walkSourceFiles(tempDir, ['.css', '.svelte']).map((file) =>
			path.relative(tempDir, file).replaceAll(path.sep, '/')
		);
		assert.deepEqual(discovered, ['b.svelte', 'nested/a.css']);
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
});

test('Skeleton theme parsing preserves properties after URL/semicolon comments and ignores commented tokens', () => {
	const catppuccinCss = fs.readFileSync(path.join(SKELETON_THEMES_DIR, 'catppuccin.css'), 'utf8');
	const cerberusCss = fs.readFileSync(path.join(SKELETON_THEMES_DIR, 'cerberus.css'), 'utf8');

	const catppuccinRules = parseCssRules(catppuccinCss);
	assert.equal(catppuccinRules.length, 1);
	assert.equal(catppuccinRules[0]!.declarations.get('--spacing'), '0.25rem');

	const cerberusRules = parseCssRules(cerberusCss);
	assert.equal(cerberusRules.length, 1);
	assert.equal(cerberusRules[0]!.declarations.get('--spacing'), '0.25rem');
	assert.equal(cerberusRules[0]!.declarations.get('--text-scaling'), '1');

	const commentedFixture = `
		/* https://github.com/example/theme */
		[data-theme="fixture"] {
			--spacing: 0.25rem; /* 0.22rem; | 0.25rem; */
			/* --color-surface-50: oklch(12% 0.2 30deg); */
			--color-surface-50: oklch(97% 0.01 90deg);
			/* --commented-only: oklch(50% 0.1 180deg); */
		}
	`;
	const fixtureBlocks = extractCssRuleBlocks(commentedFixture);
	assert.equal(fixtureBlocks.length, 1);
	const fixtureMap = new Map(
		parseCssDeclarations(fixtureBlocks[0]!).map((decl) => [decl.prop, decl.value])
	);
	assert.equal(fixtureMap.get('--spacing'), '0.25rem');
	assert.equal(fixtureMap.get('--color-surface-50'), 'oklch(97% 0.01 90deg)');
	assert.equal(fixtureMap.has('--commented-only'), false);
});

test('src/routes/+page.svelte docks .week-servings-panel as a fixed bottom sheet on landscape phones', () => {
	const pageSvelte = fs.readFileSync(path.join(process.cwd(), 'src/routes/+page.svelte'), 'utf8');
	const rules = parseCssRules(extractSvelteStyle(pageSvelte));
	const landscapeMedia = '@media (max-height: 500px) and (orientation: landscape)';

	const panelRule = rules.find(
		(rule) => rule.media === landscapeMedia && rule.selector === '.week-servings-panel'
	);
	assert.ok(panelRule, 'Expected .week-servings-panel rule inside landscape phone media query');
	assert.equal(panelRule.declarations.get('position'), 'fixed');
	assert.equal(panelRule.declarations.get('bottom'), '0');

	const mainContentRule = rules.find(
		(rule) =>
			rule.media === landscapeMedia &&
			rule.selector === ':global(.main-content:has(.week-servings-panel))'
	);
	assert.ok(
		mainContentRule,
		'Expected :global(.main-content:has(.week-servings-panel)) padding rule inside landscape phone media query'
	);
	assert.ok(
		mainContentRule.declarations.get('padding-bottom'),
		'Expected bottom clearance padding when .week-servings-panel is open on landscape phones'
	);
});

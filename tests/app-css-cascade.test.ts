import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const APP_CSS_PATH = path.join(process.cwd(), 'src/app.css');

interface CssRuleBlock {
	selector: string;
	body: string;
	media?: string;
	line: number;
}

interface CssDeclaration {
	prop: string;
	value: string;
	line: number;
}

interface ShadowedDeclaration {
	media: string | null;
	selector: string;
	prop: string;
	value: string;
	line: number;
}

function lineNumberAt(source: string, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset; i++) {
		if (source.charCodeAt(i) === 10) line++;
	}
	return line;
}

function stripCssComments(css: string): string {
	let out = '';
	let pos = 0;
	while (pos < css.length) {
		const start = css.indexOf('/*', pos);
		if (start === -1) {
			out += css.slice(pos);
			break;
		}
		out += css.slice(pos, start);
		const end = css.indexOf('*/', start + 2);
		const commentSlice = end === -1 ? css.slice(start) : css.slice(start, end + 2);
		for (let i = 0; i < commentSlice.length; i++) {
			out += commentSlice.charCodeAt(i) === 10 ? '\n' : ' ';
		}
		if (end === -1) break;
		pos = end + 2;
	}
	return out;
}

function extractTopLevelRuleBlocks(css: string): CssRuleBlock[] {
	const stripped = stripCssComments(css);
	const rules: CssRuleBlock[] = [];

	function walk(startOffset: number, endOffset: number, media?: string) {
		let i = startOffset;
		while (i < endOffset) {
			while (i < endOffset && stripped.charCodeAt(i) <= 32) i++;
			if (i >= endOffset) break;
			const openIdx = stripped.indexOf('{', i);
			const semiIdx = stripped.indexOf(';', i);
			if (semiIdx !== -1 && semiIdx < endOffset && (openIdx === -1 || semiIdx < openIdx)) {
				i = semiIdx + 1;
				continue;
			}
			if (openIdx === -1 || openIdx >= endOffset) break;
			const prelude = stripped.slice(i, openIdx).trim().replace(/\s+/g, ' ');
			let depth = 1;
			let j = openIdx + 1;
			while (j < endOffset && depth > 0) {
				if (stripped[j] === '{') depth++;
				else if (stripped[j] === '}') depth--;
				j++;
			}
			const closeIdx = j - 1;
			if (prelude.startsWith('@media')) {
				walk(openIdx + 1, closeIdx, prelude);
			} else if (!prelude.startsWith('@keyframes') && !prelude.startsWith('@')) {
				rules.push({
					selector: prelude,
					body: stripped.slice(openIdx + 1, closeIdx),
					media,
					line: lineNumberAt(stripped, i)
				});
			}
			i = j;
		}
	}

	walk(0, stripped.length);
	return rules;
}

function parseRuleDeclarations(
	rule: CssRuleBlock,
	source?: string,
	bodyOffset = 0
): CssDeclaration[] {
	const decls: CssDeclaration[] = [];
	let start = 0;
	while (start < rule.body.length) {
		const semiIdx = rule.body.indexOf(';', start);
		const end = semiIdx === -1 ? rule.body.length : semiIdx;
		const segment = rule.body.slice(start, end);
		const colonIdx = segment.indexOf(':');
		if (colonIdx !== -1) {
			const rawProp = segment.slice(0, colonIdx);
			const prop = rawProp.trim();
			const value = segment
				.slice(colonIdx + 1)
				.trim()
				.replace(/\s+/g, ' ');
			if (prop) {
				const leadingWs = rawProp.search(/\S/);
				const line = source
					? lineNumberAt(source, bodyOffset + start + (leadingWs === -1 ? 0 : leadingWs))
					: rule.line + lineNumberAt(rule.body, start + (leadingWs === -1 ? 0 : leadingWs)) - 1;
				decls.push({ prop, value, line });
			}
		}
		start = end + 1;
	}
	return decls;
}

function expandCssProperty(prop: string): string[] {
	switch (prop) {
		case 'padding':
			return ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'];
		case 'padding-inline':
			return ['padding-left', 'padding-right'];
		case 'padding-block':
			return ['padding-top', 'padding-bottom'];
		case 'margin':
			return ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'];
		case 'margin-inline':
			return ['margin-left', 'margin-right'];
		case 'margin-block':
			return ['margin-top', 'margin-bottom'];
		case 'inset':
			return ['top', 'right', 'bottom', 'left'];
		case 'gap':
			return ['row-gap', 'column-gap'];
		case 'overflow':
			return ['overflow-x', 'overflow-y'];
		case 'overscroll-behavior':
			return ['overscroll-behavior-x', 'overscroll-behavior-y'];
		case 'border':
			return [
				'border-top-width',
				'border-top-style',
				'border-top-color',
				'border-right-width',
				'border-right-style',
				'border-right-color',
				'border-bottom-width',
				'border-bottom-style',
				'border-bottom-color',
				'border-left-width',
				'border-left-style',
				'border-left-color'
			];
		case 'border-top':
			return ['border-top-width', 'border-top-style', 'border-top-color'];
		case 'border-right':
			return ['border-right-width', 'border-right-style', 'border-right-color'];
		case 'border-bottom':
			return ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'];
		case 'border-left':
			return ['border-left-width', 'border-left-style', 'border-left-color'];
		case 'border-width':
			return ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'];
		case 'border-style':
			return ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'];
		case 'border-color':
			return ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'];
		case 'flex':
			return ['flex-grow', 'flex-shrink', 'flex-basis'];
		case 'place-items':
			return ['align-items', 'justify-items'];
		case 'scroll-padding':
			return [
				'scroll-padding-top',
				'scroll-padding-right',
				'scroll-padding-bottom',
				'scroll-padding-left'
			];
		case 'scroll-padding-block':
			return ['scroll-padding-top', 'scroll-padding-bottom'];
		case 'scroll-padding-inline':
			return ['scroll-padding-left', 'scroll-padding-right'];
		case 'scroll-margin':
			return [
				'scroll-margin-top',
				'scroll-margin-right',
				'scroll-margin-bottom',
				'scroll-margin-left'
			];
		case 'scroll-margin-block':
			return ['scroll-margin-top', 'scroll-margin-bottom'];
		case 'scroll-margin-inline':
			return ['scroll-margin-left', 'scroll-margin-right'];
		case 'font':
			return [
				'font-style',
				'font-variant',
				'font-weight',
				'font-stretch',
				'font-size',
				'line-height',
				'font-family'
			];
		case 'background':
			return [
				'background-color',
				'background-image',
				'background-position',
				'background-size',
				'background-repeat',
				'background-origin',
				'background-clip',
				'background-attachment'
			];
		case 'outline':
			return ['outline-width', 'outline-style', 'outline-color'];
		case 'transition':
			return [
				'transition-property',
				'transition-duration',
				'transition-timing-function',
				'transition-delay'
			];
		case 'animation':
			return [
				'animation-name',
				'animation-duration',
				'animation-timing-function',
				'animation-delay',
				'animation-iteration-count',
				'animation-direction',
				'animation-fill-mode',
				'animation-play-state'
			];
		case 'grid-row':
			return ['grid-row-start', 'grid-row-end'];
		case 'grid-column':
			return ['grid-column-start', 'grid-column-end'];
		default:
			return [prop];
	}
}

function findShadowedDeclarations(css: string): {
	shadowed: ShadowedDeclaration[];
	emptyRules: Array<{ media: string | null; selector: string; line: number }>;
} {
	const rules = extractTopLevelRuleBlocks(css).map((rule) => ({
		...rule,
		declarations: parseRuleDeclarations(rule)
	}));

	const emptyRules = rules
		.filter((rule) => rule.declarations.length === 0)
		.map((rule) => ({
			media: rule.media ?? null,
			selector: rule.selector,
			line: rule.line
		}));

	const shadowed: ShadowedDeclaration[] = [];

	for (let rIdx = 0; rIdx < rules.length; rIdx++) {
		const rule = rules[rIdx];
		for (let dIdx = 0; dIdx < rule.declarations.length; dIdx++) {
			const decl = rule.declarations[dIdx];
			const longhands = expandCssProperty(decl.prop);

			const allLonghandsOverwritten = longhands.every((longhand) => {
				for (let k = dIdx + 1; k < rule.declarations.length; k++) {
					if (expandCssProperty(rule.declarations[k].prop).includes(longhand)) {
						return true;
					}
				}
				for (let laterIdx = rIdx + 1; laterIdx < rules.length; laterIdx++) {
					const laterRule = rules[laterIdx];
					if (laterRule.media !== rule.media || laterRule.selector !== rule.selector) {
						continue;
					}
					for (const laterDecl of laterRule.declarations) {
						if (expandCssProperty(laterDecl.prop).includes(longhand)) {
							return true;
						}
					}
				}
				return false;
			});

			if (allLonghandsOverwritten) {
				shadowed.push({
					media: rule.media ?? null,
					selector: rule.selector,
					prop: decl.prop,
					value: decl.value,
					line: decl.line
				});
			}
		}
	}

	return { shadowed, emptyRules };
}

test('src/app.css contains zero shadowed declarations or empty rule blocks per @media scope and selector', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const { shadowed, emptyRules } = findShadowedDeclarations(appCss);

	assert.deepEqual(
		emptyRules,
		[],
		`Expected zero empty rule blocks in src/app.css, found: ${JSON.stringify(emptyRules)}`
	);
	assert.deepEqual(
		shadowed.map(
			(item) =>
				`L${item.line} [${item.media ?? 'base'}] ${item.selector} { ${item.prop}: ${item.value} }`
		),
		[]
	);
});

test('shorthand-aware shadow analysis catches full overwrites while preserving partial shorthand overrides', () => {
	const sampleCss = `
		@media (max-width: 650px) {
			.topbar {
				padding: 8px 20px;
				min-height: 62px;
			}
			.calendar-grid {
				margin-right: -20px;
				overflow: visible;
			}
			.starter-note span {
				align-items: flex-start;
			}
		}
		@media (max-width: 650px) {
			.topbar {
				padding-left: 12px;
				padding-right: 12px;
			}
			.calendar-grid {
				margin: 0 -16px;
				overflow-x: auto;
				overflow-y: hidden;
			}
			.starter-note > span {
				align-items: center;
			}
		}
	`;

	const { shadowed, emptyRules } = findShadowedDeclarations(sampleCss);
	assert.deepEqual(emptyRules, []);
	assert.deepEqual(
		shadowed.map((item) => `${item.selector} -> ${item.prop}`),
		['.calendar-grid -> margin-right', '.calendar-grid -> overflow']
	);
});

test('src/app.css preserves responsive cascade order and partial shorthand edge cases across all 384 media states', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const rules = extractTopLevelRuleBlocks(appCss).map((rule, index) => ({
		...rule,
		index,
		declarations: parseRuleDeclarations(rule)
	}));

	const mediaQueries = new Set(rules.map((rule) => rule.media).filter(Boolean));
	assert.deepEqual([...mediaQueries].sort(), [
		'@media (forced-colors: active)',
		'@media (max-height: 500px)',
		'@media (max-height: 500px) and (orientation: landscape)',
		'@media (max-height: 800px)',
		'@media (max-width: 1200px)',
		'@media (max-width: 420px)',
		'@media (max-width: 650px)',
		'@media (max-width: 900px)',
		'@media (min-width: 1550px)',
		'@media (min-width: 901px)',
		'@media (pointer: coarse)',
		'@media (prefers-contrast: more)',
		'@media (prefers-reduced-motion: reduce)'
	]);

	// 6 width buckets (<=420, 421..650, 651..900, 901..1200, 1201..1549, >=1550)
	// x 4 height/orientation states (>800, 501..800, <=500 portrait, <=500 landscape)
	// x 2 coarse-pointer x 2 reduced-motion x 2 prefers-contrast x 2 forced-colors = 384 states
	const widths = [390, 500, 800, 1000, 1300, 1600];
	const heightStates = [
		{ height: 900, landscape: false },
		{ height: 700, landscape: false },
		{ height: 450, landscape: false },
		{ height: 450, landscape: true }
	];
	let stateCount = 0;
	for (const width of widths) {
		for (const { height, landscape } of heightStates) {
			for (const coarsePointer of [false, true]) {
				for (const reducedMotion of [false, true]) {
					for (const contrastMore of [false, true]) {
						for (const forcedColors of [false, true]) {
							stateCount++;
							const activeRules = rules.filter((rule) => {
								if (!rule.media) return true;
								switch (rule.media) {
									case '@media (min-width: 1550px)':
										return width >= 1550;
									case '@media (max-width: 1200px)':
										return width <= 1200;
									case '@media (min-width: 901px)':
										return width >= 901;
									case '@media (max-width: 900px)':
										return width <= 900;
									case '@media (max-width: 650px)':
										return width <= 650;
									case '@media (max-width: 420px)':
										return width <= 420;
									case '@media (max-height: 800px)':
										return height <= 800;
									case '@media (max-height: 500px)':
										return height <= 500;
									case '@media (max-height: 500px) and (orientation: landscape)':
										return height <= 500 && landscape;
									case '@media (pointer: coarse)':
										return coarsePointer;
									case '@media (prefers-reduced-motion: reduce)':
										return reducedMotion;
									case '@media (prefers-contrast: more)':
										return contrastMore;
									case '@media (forced-colors: active)':
										return forcedColors;
									default:
										return false;
								}
							});
							assert.ok(activeRules.length > 0);
						}
					}
				}
			}
		}
	}
	assert.equal(stateCount, 384);

	// Source-order invariant around @media (max-width: 420px)
	const narrow420Indices = rules
		.filter((rule) => rule.media === '@media (max-width: 420px)')
		.map((rule) => rule.index);
	const mobile650Indices = rules
		.filter((rule) => rule.media === '@media (max-width: 650px)')
		.map((rule) => rule.index);
	assert.ok(narrow420Indices.length > 0);
	assert.ok(mobile650Indices[0] < narrow420Indices[0]);
	assert.ok(
		mobile650Indices[mobile650Indices.length - 1] > narrow420Indices[narrow420Indices.length - 1]
	);

	// Tablet .calendar-toolbar is defined once in @media (max-width: 900px)
	const tabletToolbar = rules.filter(
		(rule) => rule.media === '@media (max-width: 900px)' && rule.selector === '.calendar-toolbar'
	);
	assert.equal(tabletToolbar.length, 1);
	assert.deepEqual(
		tabletToolbar[0].declarations.map((d) => `${d.prop}: ${d.value}`),
		['flex-direction: row', 'align-items: center', 'flex-wrap: wrap']
	);

	// Partial padding shorthands stay intact where later rules override only specific sides
	const mobileSidebarPadding = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.sidebar' &&
			rule.declarations.some((d) => d.prop === 'padding')
	);
	assert.ok(mobileSidebarPadding, 'Expected partial padding shorthand on mobile .sidebar');
	assert.equal(
		mobileSidebarPadding.declarations.find((d) => d.prop === 'padding')?.value,
		'30px 20px 20px'
	);

	const mobileTopbarPadding = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.topbar' &&
			rule.declarations.some((d) => d.prop === 'padding')
	);
	assert.ok(mobileTopbarPadding, 'Expected partial padding shorthand on mobile .topbar');
	assert.equal(
		mobileTopbarPadding.declarations.find((d) => d.prop === 'padding')?.value,
		'8px 20px'
	);

	const mobileMainContentRules = rules.filter(
		(rule) => rule.media === '@media (max-width: 650px)' && rule.selector === '.main-content'
	);
	assert.equal(mobileMainContentRules.length, 2);
	assert.deepEqual(
		mobileMainContentRules[0].declarations.map((d) => d.prop),
		['padding-right', 'padding-bottom', 'padding-left']
	);
	assert.deepEqual(
		mobileMainContentRules[1].declarations.map((d) => `${d.prop}: ${d.value}`),
		['padding-top: 16px']
	);

	const reducedMotionSidebar = rules.filter(
		(rule) =>
			rule.media === '@media (prefers-reduced-motion: reduce)' && rule.selector.includes('.sidebar')
	);
	assert.equal(reducedMotionSidebar.length, 1);
	assert.equal(reducedMotionSidebar[0].selector, '.sidebar, .sidebar.mobile-open');
	assert.deepEqual(
		reducedMotionSidebar[0].declarations.map((d) => `${d.prop}: ${d.value}`),
		['transition: none']
	);

	// Preserved edge-case selectors and properties (including #176 reflow invariants)
	const mobileStarterNoteRules = rules.filter(
		(rule) => rule.media === '@media (max-width: 650px)' && rule.selector === '.starter-note'
	);
	assert.equal(mobileStarterNoteRules.length, 1);
	assert.deepEqual(
		mobileStarterNoteRules[0].declarations.map((d) => `${d.prop}: ${d.value}`),
		['min-height: 44px', 'padding: 6px 10px', 'margin-bottom: 12px', 'gap: 4px 8px']
	);

	const mobilePageHeadingPMaxWidth = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.page-heading p' &&
			rule.declarations.some((d) => d.prop === 'max-width')
	);
	assert.ok(mobilePageHeadingPMaxWidth);
	assert.deepEqual(
		mobilePageHeadingPMaxWidth.declarations.map((d) => `${d.prop}: ${d.value}`),
		['max-width: 65ch']
	);

	const mobileCalendarMealImg = rules.filter(
		(rule) => rule.media === '@media (max-width: 650px)' && rule.selector === '.calendar-meal img'
	);
	assert.equal(mobileCalendarMealImg.length, 1);
	assert.deepEqual(
		mobileCalendarMealImg[0].declarations.map((d) => `${d.prop}: ${d.value}`),
		['display: none']
	);

	const mobilePantryActionsCols = rules.filter(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.mobile-pantry-actions' &&
			rule.declarations.some((d) => d.prop === 'grid-template-columns')
	);
	assert.equal(mobilePantryActionsCols.length, 1);
	assert.equal(
		mobilePantryActionsCols[0].declarations.find((d) => d.prop === 'grid-template-columns')?.value,
		'minmax(0, 1fr) 44px 44px'
	);
});

const SRC_DIR = path.join(process.cwd(), 'src');

const PRUNED_ORPHANED_SELECTORS = [
	'.breadcrumb span',
	'.taste-note em',
	'.banner-copy .eyebrow',
	'.section-heading .eyebrow',
	'.pantry-footer p',
	'.member-row p',
	'.sync-notice b',
	'.shopping-row b',
	'.shopping-row.checked b',
	'.servings-help',
	".capture-tools input[type='file']:focus-visible + label",
	'.capture-tools label:focus-within',
	'.capture-photo .text-button',
	'.draft-heading p',
	'.banner-copy p br',
	'.section-heading > .primary',
	'.empty-state h3',
	'.page-heading .eyebrow',
	'.draft-ingredient > button',
	'.draft-step > button',
	'.capture-tools > label'
] as const;

function walkSourceFiles(dir: string, extensions: readonly string[]): string[] {
	const files: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...walkSourceFiles(fullPath, extensions));
		} else if (extensions.some((ext) => entry.name.endsWith(ext))) {
			files.push(fullPath);
		}
	}
	return files.sort();
}

function splitTopLevelSelectors(selectorList: string): string[] {
	const selectors: string[] = [];
	let start = 0;
	let parenDepth = 0;
	let bracketDepth = 0;
	let quote: string | null = null;

	for (let i = 0; i < selectorList.length; i++) {
		const ch = selectorList[i];
		if (quote) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')' && parenDepth > 0) {
			parenDepth--;
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']' && bracketDepth > 0) {
			bracketDepth--;
		} else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
			const part = selectorList.slice(start, i).trim().replace(/\s+/g, ' ');
			if (part) selectors.push(part);
			start = i + 1;
		}
	}

	const tail = selectorList.slice(start).trim().replace(/\s+/g, ' ');
	if (tail) selectors.push(tail);
	return selectors;
}

function extractBalancedBraces(
	source: string,
	openBraceIdx: number
): { content: string; endIdx: number } {
	let depth = 1;
	let i = openBraceIdx + 1;
	while (i < source.length && depth > 0) {
		const ch = source[i];
		if (ch === "'" || ch === '"' || ch === '`') {
			const quote = ch;
			i++;
			while (i < source.length && source[i] !== quote) {
				if (source[i] === '\\') i++;
				i++;
			}
		} else if (ch === '{') {
			depth++;
		} else if (ch === '}') {
			depth--;
		}
		i++;
	}
	return { content: source.slice(openBraceIdx + 1, i - 1), endIdx: i };
}

function maskQuotedLiterals(source: string): string {
	let out = '';
	let i = 0;
	while (i < source.length) {
		const ch = source[i];
		if (ch === "'" || ch === '"' || ch === '`') {
			const quote = ch;
			out += "''";
			i++;
			while (i < source.length && source[i] !== quote) {
				if (source[i] === '\\') i++;
				i++;
			}
			i++;
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

function addValidClassTokens(target: Set<string>, raw: string): void {
	for (const token of raw.split(/\s+/).filter(Boolean)) {
		if (/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(token)) {
			target.add(token);
		}
	}
}

function findUnreachableCssTokensAndClasses(
	css: string,
	sources: ReadonlyArray<{ filePath: string; content: string }>
): {
	unusedRootTokens: string[];
	unusedClasses: string[];
	selectors: Set<string>;
} {
	const rules = extractTopLevelRuleBlocks(css);
	const rootTokens = new Set<string>();
	const definedClasses = new Set<string>();
	const selectors = new Set<string>();

	for (const rule of rules) {
		if (!rule.media && rule.selector === ':root') {
			for (const decl of parseRuleDeclarations(rule)) {
				if (decl.prop.startsWith('--')) {
					rootTokens.add(decl.prop);
				}
			}
		}

		for (const sel of splitTopLevelSelectors(rule.selector)) {
			selectors.add(sel);
			const withoutAttributes = sel.replace(/\[[^\]]*\]/g, '');
			for (const match of withoutAttributes.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
				definedClasses.add(match[1]);
			}
		}
	}

	const usedVarTokens = new Set<string>();
	const usedClasses = new Set<string>();

	for (const match of stripCssComments(css).matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
		usedVarTokens.add(match[1]);
	}

	for (const { filePath, content } of sources) {
		for (const match of content.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
			usedVarTokens.add(match[1]);
		}

		if (filePath.endsWith('.css')) continue;

		for (const match of content.matchAll(/\bclass:([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
			usedClasses.add(match[1]);
		}

		for (const match of content.matchAll(/\b(?:[a-zA-Z]+C|c)lass\s*=\s*"([^"]*)"/g)) {
			const attrValue = match[1];
			let pos = 0;
			while (pos < attrValue.length) {
				const braceIdx = attrValue.indexOf('{', pos);
				if (braceIdx === -1) {
					addValidClassTokens(usedClasses, attrValue.slice(pos));
					break;
				}
				addValidClassTokens(usedClasses, attrValue.slice(pos, braceIdx));
				const { content: exprContent, endIdx } = extractBalancedBraces(attrValue, braceIdx);
				for (const quoted of exprContent.matchAll(/["'`]([^"'`]*)["'`]/g)) {
					addValidClassTokens(usedClasses, quoted[1]);
				}
				pos = endIdx;
			}
		}

		for (const match of content.matchAll(/\b(?:[a-zA-Z]+C|c)lass\s*=\s*'([^']*)'/g)) {
			addValidClassTokens(usedClasses, match[1]);
		}

		const exprAttrPattern = /\b(?:[a-zA-Z]+C|c)lass\s*=\s*\{/g;
		let exprMatch: RegExpExecArray | null;
		while ((exprMatch = exprAttrPattern.exec(content)) !== null) {
			const openIdx = exprMatch.index + exprMatch[0].length - 1;
			const { content: exprContent } = extractBalancedBraces(content, openIdx);
			for (const quoted of exprContent.matchAll(/["'`]([^"'`]*)["'`]/g)) {
				addValidClassTokens(usedClasses, quoted[1]);
			}
			const strippedStrings = maskQuotedLiterals(exprContent);
			for (const keyMatch of strippedStrings.matchAll(
				/(?:[{,])\s*([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:/g
			)) {
				usedClasses.add(keyMatch[1]);
			}
		}

		for (const match of content.matchAll(
			/classList\.(?:add|remove|toggle|contains)\(\s*['"]([a-zA-Z_-][a-zA-Z0-9_-]*)['"]/g
		)) {
			usedClasses.add(match[1]);
		}
	}

	const unusedRootTokens = [...rootTokens].filter((token) => !usedVarTokens.has(token)).sort();
	const unusedClasses = [...definedClasses].filter((cls) => !usedClasses.has(cls)).sort();

	return { unusedRootTokens, unusedClasses, selectors };
}

test('src/app.css :root tokens and CSS classes are reachable from src/ and exclude pruned selectors', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const sourceFiles = walkSourceFiles(SRC_DIR, ['.svelte', '.ts', '.js', '.html', '.css'])
		.filter((filePath) => filePath !== APP_CSS_PATH)
		.map((filePath) => ({
			filePath,
			content: fs.readFileSync(filePath, 'utf8')
		}));

	const { unusedRootTokens, unusedClasses, selectors } = findUnreachableCssTokensAndClasses(
		appCss,
		sourceFiles
	);

	assert.deepEqual(
		unusedRootTokens,
		[],
		`Expected every :root custom property in src/app.css to be referenced via var(...), found unused: ${unusedRootTokens.join(', ')}`
	);
	assert.deepEqual(
		unusedClasses,
		[],
		`Expected every CSS class in src/app.css to be used by class attributes/directives in src/, found unused: ${unusedClasses.join(', ')}`
	);

	assert.equal(PRUNED_ORPHANED_SELECTORS.length, 21);
	const remainingPrunedSelectors = PRUNED_ORPHANED_SELECTORS.filter((pruned) =>
		selectors.has(pruned)
	);
	assert.deepEqual(
		remainingPrunedSelectors,
		[],
		`Expected src/app.css to exclude all 21 pruned orphaned selectors, found: ${remainingPrunedSelectors.join(', ')}`
	);
});

test('reachability analysis flags unused :root tokens and dead classes without matching non-class attributes', () => {
	const sampleCss = `
		:root {
			--paper: #fff;
			--brand: #123456;
			--chip-bg: var(--paper);
		}
		.live-card,
		.done-step {
			background: var(--chip-bg);
		}
		.servings-help {
			font-size: 13px;
		}
	`;
	const sampleSources = [
		{
			filePath: 'src/Sample.svelte',
			content: `
				<div class="live-card">
					<button class={{ 'done-step': true }}>Step</button>
					<p class="live-card" id="servings-help" aria-describedby="servings-help">Help</p>
				</div>
			`
		}
	];

	const { unusedRootTokens, unusedClasses } = findUnreachableCssTokensAndClasses(
		sampleCss,
		sampleSources
	);
	assert.deepEqual(unusedRootTokens, ['--brand']);
	assert.deepEqual(unusedClasses, ['servings-help']);
});

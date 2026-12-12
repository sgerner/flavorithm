import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	type CssRuleBlock,
	extractCssRuleBlocks,
	extractSvelteStyleBlocks,
	parseCssDeclarations,
	splitTopLevelSelectors,
	walkSourceFiles
} from './helpers/css-rules.ts';

type Rgb = [number, number, number];

const ROOT = process.cwd();
const APP_CSS_PATH = path.join(ROOT, 'src/app.css');
const PAGE_SVELTE_PATH = path.join(ROOT, 'src/routes/+page.svelte');
const PANTRY_VIEW_SVELTE_PATH = path.join(ROOT, 'src/lib/components/PantryView.svelte');
const SKELETON_THEMES_DIR = path.join(ROOT, 'node_modules/@skeletonlabs/skeleton/src/themes');

function oklchToLinearRgb(L: number, C: number, h: number): Rgb {
	const rad = (h * Math.PI) / 180;
	const a = C * Math.cos(rad);
	const b = C * Math.sin(rad);
	const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
	const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
	const s_ = L - 0.0894841775 * a - 1.291485548 * b;
	const l = l_ * l_ * l_;
	const m = m_ * m_ * m_;
	const s = s_ * s_ * s_;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
	];
}

function inSrgbGamut(L: number, C: number, h: number): boolean {
	const [r, g, b] = oklchToLinearRgb(L, C, h);
	return r >= -0.001 && r <= 1.001 && g >= -0.001 && g <= 1.001 && b >= -0.001 && b <= 1.001;
}

function oklchToSrgb(L: number, C: number, h: number): Rgb {
	let chroma = Math.max(0, C);
	if (chroma > 0 && !inSrgbGamut(L, chroma, h)) {
		let lo = 0;
		let hi = chroma;
		for (let i = 0; i < 24; i++) {
			const mid = (lo + hi) / 2;
			if (inSrgbGamut(L, mid, h)) lo = mid;
			else hi = mid;
		}
		chroma = lo;
	}
	const [r, g, b] = oklchToLinearRgb(L, chroma, h);
	const toSrgb = (v: number): number => {
		const clamped = Math.max(0, Math.min(1, v));
		return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
	};
	return [toSrgb(r), toSrgb(g), toSrgb(b)];
}

function parseOklchExpr(expr: string): { L: number; C: number; h: number | null } | null {
	const value = expr.trim();
	if (!value.startsWith('oklch(') || !value.endsWith(')')) return null;
	const parts = value
		.slice(6, -1)
		.trim()
		.split(' ')
		.map((part) => part.trim())
		.filter(Boolean);
	if (parts.length !== 3) return null;
	const [rawL, rawC, rawH] = parts;
	const L = rawL.endsWith('%') ? parseFloat(rawL.slice(0, -1)) / 100 : parseFloat(rawL);
	const C = parseFloat(rawC);
	const h = rawH === 'none' ? null : parseFloat(rawH.endsWith('deg') ? rawH.slice(0, -3) : rawH);
	if (Number.isNaN(L) || Number.isNaN(C) || (h !== null && Number.isNaN(h))) return null;
	return { L, C, h };
}

function circularHueDistance(h1: number, h2: number): number {
	const diff = Math.abs(h1 - h2) % 360;
	return diff > 180 ? 360 - diff : diff;
}
function splitTopLevelComma(input: string): [string, string] {
	let depth = 0;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (ch === '(') depth++;
		else if (ch === ')') depth--;
		else if (ch === ',' && depth === 0) {
			return [input.slice(0, i).trim(), input.slice(i + 1).trim()];
		}
	}
	throw new Error(`Invalid light-dark() arguments: ${input}`);
}

function resolveColor(expr: string, vars: Record<string, string>, dark: boolean): Rgb {
	const value = expr.trim();
	if (value.startsWith('light-dark(') && value.endsWith(')')) {
		const [lightExpr, darkExpr] = splitTopLevelComma(value.slice(11, -1));
		return resolveColor(dark ? darkExpr : lightExpr, vars, dark);
	}
	if (value.startsWith('color-mix(') && value.endsWith(')')) {
		const [space, rest] = splitTopLevelComma(value.slice(10, -1));
		assert.equal(space, 'in srgb', `Unsupported color-mix color space: ${space}`);
		const [firstArg, secondArg] = splitTopLevelComma(rest);
		const parseWeighted = (arg: string): { color: Rgb; weight: number | null } => {
			const trimmed = arg.trim();
			const lastSpace = trimmed.lastIndexOf(' ');
			if (lastSpace !== -1 && trimmed.endsWith('%')) {
				const pct = parseFloat(trimmed.slice(lastSpace + 1, -1));
				if (!Number.isNaN(pct)) {
					return {
						color: resolveColor(trimmed.slice(0, lastSpace).trim(), vars, dark),
						weight: pct / 100
					};
				}
			}
			return { color: resolveColor(trimmed, vars, dark), weight: null };
		};
		const a = parseWeighted(firstArg);
		const b = parseWeighted(secondArg);
		const w1 = a.weight ?? (b.weight !== null ? 1 - b.weight : 0.5);
		const w2 = b.weight ?? 1 - w1;
		const sum = w1 + w2 || 1;
		return [
			(a.color[0] * w1 + b.color[0] * w2) / sum,
			(a.color[1] * w1 + b.color[1] * w2) / sum,
			(a.color[2] * w1 + b.color[2] * w2) / sum
		];
	}
	if (value.startsWith('var(') && value.endsWith(')')) {
		const name = value.slice(4, -1).trim();
		const target = vars[name];
		assert.ok(target, `Missing CSS variable ${name}`);
		return resolveColor(target, vars, dark);
	}
	if (value.startsWith('#')) {
		let hex = value.slice(1);
		if (hex.length === 3 || hex.length === 4) {
			hex = hex
				.slice(0, 3)
				.split('')
				.map((ch) => ch + ch)
				.join('');
		} else if (hex.length === 8) {
			hex = hex.slice(0, 6);
		}
		assert.equal(hex.length, 6, `Unsupported hex color ${value}`);
		return [
			parseInt(hex.slice(0, 2), 16) / 255,
			parseInt(hex.slice(2, 4), 16) / 255,
			parseInt(hex.slice(4, 6), 16) / 255
		];
	}
	const parsedOklch = parseOklchExpr(value);
	if (parsedOklch) {
		return oklchToSrgb(parsedOklch.L, parsedOklch.C, parsedOklch.h ?? 0);
	}
	throw new Error(`Unsupported color expression: ${value}`);
}

function relativeLuminance([r, g, b]: Rgb): number {
	const channel = (c: number): number => {
		const quantized = Math.round(Math.max(0, Math.min(1, c)) * 255) / 255;
		return quantized <= 0.04045 ? quantized / 12.92 : Math.pow((quantized + 0.055) / 1.055, 2.4);
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
	const l1 = relativeLuminance(fg);
	const l2 = relativeLuminance(bg);
	return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function applyBrightness([r, g, b]: Rgb, factor: number): Rgb {
	return [Math.min(1, r * factor), Math.min(1, g * factor), Math.min(1, b * factor)];
}

function parseRuleCustomProperties(rule: CssRuleBlock): Record<string, string> {
	const out: Record<string, string> = {};
	for (const decl of parseCssDeclarations(rule)) {
		if (decl.prop.startsWith('--') && decl.value) {
			out[decl.prop] = decl.value;
		}
	}
	return out;
}

function parseSkeletonThemeCustomProperties(skeletonCss: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const rule of extractCssRuleBlocks(skeletonCss)) {
		Object.assign(out, parseRuleCustomProperties(rule));
	}
	return out;
}

function loadSelectableThemes(): string[] {
	const svelte = fs.readFileSync(PAGE_SVELTE_PATH, 'utf8');
	const marker = 'const themes = [';
	const start = svelte.indexOf(marker);
	assert.notEqual(start, -1, 'Could not locate const themes in src/routes/+page.svelte');
	const end = svelte.indexOf('];', start + marker.length);
	assert.notEqual(end, -1, 'Could not locate closing ]; for const themes');
	const listBody = svelte.slice(start + marker.length, end);
	const themes: string[] = [];
	for (const item of listBody.split(',')) {
		const trimmed = item.trim();
		if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length > 2) {
			themes.push(trimmed.slice(1, -1));
		}
	}
	return themes;
}

function isCssIdentChar(ch: string): boolean {
	const code = ch.charCodeAt(0);
	return (
		(code >= 48 && code <= 57) ||
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		code === 45 ||
		code === 95
	);
}

function normalizeSelectorForSpecificity(selector: string): string {
	const stack: Array<'where' | 'not' | 'other'> = [];
	let whereDepth = 0;
	let out = '';
	let i = 0;
	while (i < selector.length) {
		if (selector.startsWith(':where(', i)) {
			stack.push('where');
			whereDepth++;
			i += 7;
			continue;
		}
		if (selector.startsWith(':not(', i)) {
			stack.push('not');
			i += 5;
			continue;
		}
		const ch = selector[i];
		if (ch === '(') {
			stack.push('other');
			if (whereDepth === 0) out += ch;
			i++;
			continue;
		}
		if (ch === ')') {
			const kind = stack.pop();
			if (kind === 'where') whereDepth--;
			else if (kind === 'other' && whereDepth === 0) out += ch;
			i++;
			continue;
		}
		if (whereDepth === 0) out += ch;
		i++;
	}
	return out;
}

function selectorSpecificity(selector: string): number {
	const normalized = normalizeSelectorForSpecificity(selector);
	let ids = 0;
	let attrsAndPseudos = 0;
	let elements = 0;
	let i = 0;
	while (i < normalized.length) {
		const ch = normalized[i];
		if (ch === '[') {
			const closeIdx = normalized.indexOf(']', i + 1);
			if (closeIdx === -1) break;
			if (closeIdx > i + 1) attrsAndPseudos++;
			i = closeIdx + 1;
			continue;
		}
		if (ch === '#') {
			i++;
			const start = i;
			while (i < normalized.length && isCssIdentChar(normalized[i])) i++;
			if (i > start) ids++;
			continue;
		}
		if (ch === '.') {
			i++;
			const start = i;
			while (i < normalized.length && isCssIdentChar(normalized[i])) i++;
			if (i > start) attrsAndPseudos++;
			continue;
		}
		if (ch === ':') {
			if (normalized[i + 1] === ':') {
				i += 2;
				const start = i;
				while (i < normalized.length && isCssIdentChar(normalized[i])) i++;
				if (i > start) elements++;
			} else {
				i++;
				const start = i;
				while (i < normalized.length && isCssIdentChar(normalized[i])) i++;
				if (i > start) attrsAndPseudos++;
			}
			continue;
		}
		if (isCssIdentChar(ch)) {
			while (i < normalized.length && isCssIdentChar(normalized[i])) i++;
			elements++;
			continue;
		}
		i++;
	}
	return ids * 10000 + attrsAndPseudos * 100 + elements;
}

function buildThemeVariables(
	appRules: ReadonlyArray<CssRuleBlock>,
	theme: string,
	prefersContrastMore = false
): Record<string, string> {
	const skeletonCss = fs.readFileSync(path.join(SKELETON_THEMES_DIR, `${theme}.css`), 'utf8');
	const matched: Array<{ spec: number; order: number; decls: Record<string, string> }> = [
		{ spec: 100, order: 0, decls: parseSkeletonThemeCustomProperties(skeletonCss) }
	];
	let order = 1;
	for (const rule of appRules) {
		if (rule.media) {
			if (!prefersContrastMore || !rule.media.includes('prefers-contrast: more')) continue;
		}
		const selectors = splitTopLevelSelectors(rule.selector);
		for (const sel of selectors) {
			if (
				sel === ':root' ||
				sel === 'html[data-theme]' ||
				((sel === "html[data-theme]:not([data-theme='nosh'])" ||
					sel === "html[data-theme]:where(:not([data-theme='nosh']))") &&
					theme !== 'nosh') ||
				sel === `html[data-theme='${theme}']`
			) {
				matched.push({
					spec: selectorSpecificity(sel),
					order: order++,
					decls: parseRuleCustomProperties(rule)
				});
			}
		}
	}
	matched.sort((a, b) => a.spec - b.spec || a.order - b.order);
	const vars: Record<string, string> = {};
	for (const item of matched) {
		Object.assign(vars, item.decls);
	}
	return vars;
}

test('all 24 selectable themes are imported once and calibrated across all 48 light/dark modes', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const themes = loadSelectableThemes();
	assert.equal(themes.length, 24);

	for (const theme of themes) {
		assert.ok(
			appCss.includes(`@import '@skeletonlabs/skeleton/themes/${theme}';`),
			`Missing Skeleton theme import for ${theme}`
		);
	}

	const appRules = extractCssRuleBlocks(appCss);
	const nonNoshBlocks = appRules.filter(
		(rule) => !rule.media && rule.selector === "html[data-theme]:where(:not([data-theme='nosh']))"
	);
	assert.equal(nonNoshBlocks.length, 1, 'Duplicate non-nosh theme blocks must stay consolidated');

	const failures: string[] = [];
	for (const theme of themes) {
		for (const dark of [false, true]) {
			const mode = `${theme}:${dark ? 'dark' : 'light'}`;
			const vars = buildThemeVariables(appRules, theme, false);

			const paper = resolveColor('var(--paper)', vars, dark);
			const surface = resolveColor('var(--surface)', vars, dark);
			const sidebar = resolveColor('var(--sidebar)', vars, dark);
			const wash = resolveColor('var(--wash)', vars, dark);
			const ink = resolveColor('var(--ink)', vars, dark);
			const muted = resolveColor('var(--muted)', vars, dark);
			const green = resolveColor('var(--green)', vars, dark);
			const onGreen = resolveColor('var(--on-green)', vars, dark);
			const accent = resolveColor('var(--accent)', vars, dark);
			const onAccent = resolveColor('var(--on-accent)', vars, dark);
			const warningSurface = resolveColor('var(--warning-surface)', vars, dark);
			const warningInk = resolveColor('var(--warning-ink)', vars, dark);
			const dangerSurface = resolveColor('var(--danger-surface)', vars, dark);
			const dangerInk = resolveColor('var(--danger-ink)', vars, dark);
			const dangerFill = resolveColor('var(--danger-fill)', vars, dark);
			const dangerFillHover = resolveColor('var(--danger-fill-hover)', vars, dark);
			const onDangerFill = resolveColor('var(--on-danger-fill)', vars, dark);
			const controlBorder = resolveColor('var(--control-border)', vars, dark);
			const iconSubtle = resolveColor('var(--icon-subtle)', vars, dark);
			const chipActiveBg = resolveColor('var(--chip-active-bg)', vars, dark);
			const chipActiveBorder = resolveColor('var(--chip-active-border)', vars, dark);
			const focusInner = resolveColor('var(--focus-inner)', vars, dark);
			const focusOuter = resolveColor('var(--focus-outer)', vars, dark);

			const surfaces: Array<[string, Rgb]> = [
				['--paper', paper],
				['--surface', surface],
				['--sidebar', sidebar],
				['--wash', wash]
			];

			for (const [surfaceName, bg] of surfaces) {
				const inkRatio = contrastRatio(ink, bg);
				if (inkRatio < 4.5)
					failures.push(`${mode} --ink on ${surfaceName} = ${inkRatio.toFixed(2)}`);

				const mutedRatio = contrastRatio(muted, bg);
				if (mutedRatio < 4.5)
					failures.push(`${mode} --muted on ${surfaceName} = ${mutedRatio.toFixed(2)}`);

				const iconSubtleRatio = contrastRatio(iconSubtle, bg);
				if (iconSubtleRatio < 4.5)
					failures.push(`${mode} --icon-subtle on ${surfaceName} = ${iconSubtleRatio.toFixed(2)}`);

				const controlBorderRatio = contrastRatio(controlBorder, bg);
				if (controlBorderRatio < 3)
					failures.push(
						`${mode} --control-border on ${surfaceName} = ${controlBorderRatio.toFixed(2)}`
					);

				const greenRatio = contrastRatio(green, bg);
				if (greenRatio < 4.5)
					failures.push(`${mode} --green text/icon on ${surfaceName} = ${greenRatio.toFixed(2)}`);

				const warningTextRatio = contrastRatio(warningInk, bg);
				if (warningTextRatio < 4.5)
					failures.push(`${mode} --warning-ink on ${surfaceName} = ${warningTextRatio.toFixed(2)}`);

				const dangerTextRatio = contrastRatio(dangerInk, bg);
				if (dangerTextRatio < 4.5)
					failures.push(`${mode} --danger-ink on ${surfaceName} = ${dangerTextRatio.toFixed(2)}`);

				const chipBorderSurfaceRatio = contrastRatio(chipActiveBorder, bg);
				if (chipBorderSurfaceRatio < 3)
					failures.push(
						`${mode} --chip-active-border on ${surfaceName} = ${chipBorderSurfaceRatio.toFixed(2)}`
					);
			}

			const chipActiveTextRatio = contrastRatio(ink, chipActiveBg);
			if (chipActiveTextRatio < 4.5)
				failures.push(`${mode} --ink on --chip-active-bg = ${chipActiveTextRatio.toFixed(2)}`);

			const chipActiveBorderRatio = contrastRatio(chipActiveBorder, chipActiveBg);
			if (chipActiveBorderRatio < 3)
				failures.push(
					`${mode} --chip-active-border on --chip-active-bg = ${chipActiveBorderRatio.toFixed(2)}`
				);

			const focusRingRatio = contrastRatio(focusOuter, focusInner);
			if (focusRingRatio < 3)
				failures.push(`${mode} --focus-outer on --focus-inner = ${focusRingRatio.toFixed(2)}`);

			const focusSurfaces: Array<[string, Rgb]> = [
				...surfaces,
				['--green', green],
				['--ink', ink],
				['--danger-fill', dangerFill],
				['--chip-active-bg', chipActiveBg],
				['.inspiration-banner (#294b37)', resolveColor('#294b37', vars, dark)]
			];
			for (const [focusSurfaceName, bg] of focusSurfaces) {
				const maxRingRatio = Math.max(contrastRatio(focusOuter, bg), contrastRatio(focusInner, bg));
				if (maxRingRatio < 3) {
					failures.push(
						`${mode} dual-ring focus on ${focusSurfaceName} = ${maxRingRatio.toFixed(2)}`
					);
				}
			}

			const primaryRatio = contrastRatio(onGreen, green);
			if (primaryRatio < 4.5)
				failures.push(`${mode} --on-green on --green = ${primaryRatio.toFixed(2)}`);

			const hoveredPrimaryRatio = contrastRatio(
				applyBrightness(onGreen, 1.08),
				applyBrightness(green, 1.08)
			);
			if (hoveredPrimaryRatio < 4.5)
				failures.push(
					`${mode} hovered .primary (brightness 1.08) = ${hoveredPrimaryRatio.toFixed(2)}`
				);

			const ownerBadgeRatio = contrastRatio(onAccent, accent);
			if (ownerBadgeRatio < 4.5)
				failures.push(`${mode} .owner-role (--on-accent/--accent) = ${ownerBadgeRatio.toFixed(2)}`);

			const warningBadgeRatio = contrastRatio(warningInk, warningSurface);
			if (warningBadgeRatio < 4.5)
				failures.push(`${mode} .expiry-badge.soon = ${warningBadgeRatio.toFixed(2)}`);

			const warningInkBodyRatio = contrastRatio(ink, warningSurface);
			if (warningInkBodyRatio < 4.5)
				failures.push(`${mode} --ink on --warning-surface = ${warningInkBodyRatio.toFixed(2)}`);

			const warningMutedBodyRatio = contrastRatio(muted, warningSurface);
			if (warningMutedBodyRatio < 4.5)
				failures.push(`${mode} --muted on --warning-surface = ${warningMutedBodyRatio.toFixed(2)}`);

			const expiredBadgeRatio = contrastRatio(dangerInk, dangerSurface);
			if (expiredBadgeRatio < 4.5)
				failures.push(`${mode} .expiry-badge.expired / .error = ${expiredBadgeRatio.toFixed(2)}`);

			for (const [label, fill] of [
				['--danger-fill', dangerFill],
				['--danger-fill-hover', dangerFillHover],
				['--danger-fill brightness(1.08)', applyBrightness(dangerFill, 1.08)]
			] as Array<[string, Rgb]>) {
				const ratio = contrastRatio(onDangerFill, fill);
				if (ratio < 4.5) failures.push(`${mode} ${label} = ${ratio.toFixed(2)}`);
			}

			// Enhanced contrast requirement (WCAG 1.4.6): muted text >= 7:1 under prefers-contrast: more
			const moreVars = buildThemeVariables(appRules, theme, true);
			const enhancedMuted = resolveColor('var(--muted)', moreVars, dark);
			for (const [surfaceName, bg] of surfaces) {
				const enhancedRatio = contrastRatio(enhancedMuted, bg);
				if (enhancedRatio < 7) {
					failures.push(
						`${mode} prefers-contrast:more --muted on ${surfaceName} = ${enhancedRatio.toFixed(2)}`
					);
				}
			}
		}
	}

	assert.deepEqual(failures, []);

	// Verify #122 active-chip and dual-ring focus rules remain intact in app.css
	for (const chipSelector of [
		'.filter-tabs button.active',
		'.shopping-filters button.active',
		'.stock-filters button.active',
		'.expiry-filters button.active'
	]) {
		const chipRule = appRules.find(
			(rule) => !rule.media && splitTopLevelSelectors(rule.selector).includes(chipSelector)
		);
		assert.ok(chipRule, `Expected ${chipSelector} rule in src/app.css`);
		assert.ok(chipRule.body.includes('var(--chip-active-bg)'));
		assert.ok(chipRule.body.includes('var(--chip-active-border)'));
		assert.ok(!chipRule.body.includes('var(--green)'));
	}

	const pantryViewSvelte = fs.readFileSync(PANTRY_VIEW_SVELTE_PATH, 'utf8');
	const pantryRules = extractSvelteStyleBlocks(pantryViewSvelte).flatMap((css) =>
		extractCssRuleBlocks(css)
	);
	const pantryInStockRule = pantryRules.find(
		(rule) =>
			!rule.media && splitTopLevelSelectors(rule.selector).includes('.pantry-stock-toggle.in-stock')
	);
	assert.ok(
		pantryInStockRule,
		'Expected .pantry-stock-toggle.in-stock rule in src/lib/components/PantryView.svelte'
	);
	assert.ok(pantryInStockRule.body.includes('var(--chip-active-bg)'));
	assert.ok(pantryInStockRule.body.includes('var(--chip-active-border)'));
	assert.ok(pantryInStockRule.body.includes('var(--ink)'));
	assert.ok(!pantryInStockRule.body.includes('var(--green)'));
	assert.ok(!pantryInStockRule.body.includes('color-mix('));

	const pantryInStockHoverRule = pantryRules.find(
		(rule) =>
			!rule.media &&
			splitTopLevelSelectors(rule.selector).includes('.pantry-stock-toggle.in-stock:hover')
	);
	assert.ok(
		pantryInStockHoverRule,
		'Expected .pantry-stock-toggle.in-stock:hover rule in src/lib/components/PantryView.svelte'
	);
	assert.ok(pantryInStockHoverRule.body.includes('var(--wash)'));
	assert.ok(!pantryInStockHoverRule.body.includes('var(--green)'));
	assert.ok(!pantryInStockHoverRule.body.includes('color-mix('));

	const primaryGroupRule = appRules.find(
		(rule) => !rule.media && rule.selector.includes('nav button.current')
	);
	assert.ok(primaryGroupRule, 'Expected nav button.current primary group rule');
	assert.ok(!primaryGroupRule.selector.includes('.filter-tabs'));
	assert.ok(!primaryGroupRule.selector.includes('.shopping-filters'));
	assert.ok(!primaryGroupRule.selector.includes('.stock-filters'));
	assert.ok(!primaryGroupRule.selector.includes('.expiry-filters'));

	const focusRule = appRules.find(
		(rule) => !rule.media && rule.selector.includes('button:focus-visible')
	);
	assert.ok(focusRule, 'Expected global button:focus-visible rule');
	assert.ok(focusRule.body.includes('var(--focus-outer)'));
	assert.ok(focusRule.body.includes('var(--focus-inner)'));
	assert.ok(!focusRule.body.includes('var(--green)'));
});

test('calibrated theme tokens preserve Skeleton v5 palette hue identity across all 24 themes', () => {
	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const appRules = extractCssRuleBlocks(appCss);
	const themes = loadSelectableThemes();

	const tokenReferenceMap: Record<string, [string] | [string, string]> = {
		'--theme-light-paper': ['--color-surface-50'],
		'--theme-light-wash': ['--color-surface-100'],
		'--theme-dark-paper': ['--color-surface-950'],
		'--theme-dark-wash': ['--color-surface-900'],
		'--muted': ['--color-surface-700', '--color-surface-200'],
		'--green': ['--color-primary-800', '--color-primary-200'],
		'--accent': ['--color-secondary-200']
	};

	const hueFailures: string[] = [];
	for (const theme of themes) {
		const skeletonCss = fs.readFileSync(path.join(SKELETON_THEMES_DIR, `${theme}.css`), 'utf8');
		const skeletonDecls = parseSkeletonThemeCustomProperties(skeletonCss);
		const themeRule = appRules.find(
			(rule) => !rule.media && rule.selector === `html[data-theme='${theme}']`
		);
		if (!themeRule) continue;

		const overrides = parseRuleCustomProperties(themeRule);
		for (const [prop, rawVal] of Object.entries(overrides)) {
			const refs = tokenReferenceMap[prop];
			assert.ok(refs, `Unexpected calibrated theme property ${prop} in ${theme}`);

			const checkPair = (expr: string, refToken: string, modeLabel: string) => {
				if (expr === `var(${refToken})`) return;
				const calibrated = parseOklchExpr(expr);
				assert.ok(calibrated, `${theme} ${prop} (${modeLabel}) must be oklch() or var(): ${expr}`);
				const skeletonRaw = skeletonDecls[refToken];
				assert.ok(skeletonRaw, `Missing ${refToken} in Skeleton ${theme}.css`);
				const skeletonParsed = parseOklchExpr(skeletonRaw);
				assert.ok(skeletonParsed, `Expected oklch() for ${refToken} in Skeleton ${theme}.css`);

				if (skeletonParsed.C === 0 || skeletonParsed.h === null) {
					if (calibrated.C !== 0) {
						hueFailures.push(
							`${theme} ${prop} (${modeLabel}) introduced chroma ${calibrated.C} on achromatic ${refToken} (${skeletonRaw})`
						);
					}
					return;
				}
				if (calibrated.C === 0 || calibrated.h === null) {
					hueFailures.push(
						`${theme} ${prop} (${modeLabel}) dropped hue on chromatic ${refToken} (${skeletonRaw})`
					);
					return;
				}
				const delta = circularHueDistance(calibrated.h, skeletonParsed.h);
				if (delta > 1) {
					hueFailures.push(
						`${theme} ${prop} (${modeLabel}) hue ${calibrated.h}deg drifted ${delta.toFixed(2)}deg from ${refToken} (${skeletonRaw})`
					);
				}
			};

			if (rawVal.startsWith('light-dark(') && rawVal.endsWith(')')) {
				assert.equal(refs.length, 2, `${theme} ${prop} uses light-dark() without paired refs`);
				const [lightExpr, darkExpr] = splitTopLevelComma(rawVal.slice(11, -1));
				checkPair(lightExpr, refs[0], 'light');
				checkPair(darkExpr, refs[1], 'dark');
			} else {
				checkPair(rawVal, refs[0], 'all');
			}
		}
	}

	assert.deepEqual(hueFailures, []);
});

test('@media (forced-colors: active) uses system colors, resets dual-ring shadows, and covers active/badge states', () => {
	const systemColorTokens = new Set([
		'Canvas',
		'CanvasText',
		'LinkText',
		'VisitedText',
		'ActiveText',
		'ButtonFace',
		'ButtonText',
		'ButtonBorder',
		'Field',
		'FieldText',
		'Highlight',
		'HighlightText',
		'SelectedItem',
		'SelectedItemText',
		'Mark',
		'MarkText',
		'GrayText',
		'AccentColor',
		'AccentColorText',
		'transparent',
		'currentColor',
		'inherit',
		'none'
	]);

	const issues: string[] = [];
	const allForcedSelectors = new Set<string>();

	for (const file of walkSourceFiles(path.join(ROOT, 'src'), ['.css', '.svelte'])) {
		const rel = path.relative(ROOT, file);
		const content = fs.readFileSync(file, 'utf8');
		const cssBlocks = file.endsWith('.css') ? [content] : extractSvelteStyleBlocks(content);
		for (const css of cssBlocks) {
			const rules = extractCssRuleBlocks(css);
			const fileForcedFocusResetSelectors = new Set<string>();

			for (const rule of rules) {
				if (!rule.media || !rule.media.includes('forced-colors: active')) continue;
				const props = parseCssDeclarations(rule).filter((decl) => decl.value !== '');
				const propMap = new Map(props.map((p) => [p.prop, p.value]));
				const selectors = splitTopLevelSelectors(rule.selector);
				for (const sel of selectors) {
					allForcedSelectors.add(sel);
					if (propMap.get('box-shadow') === 'none') {
						fileForcedFocusResetSelectors.add(sel);
					}
				}

				for (const { prop, value } of props) {
					if (
						prop === 'color' ||
						prop === 'background' ||
						prop === 'background-color' ||
						prop === 'border-color' ||
						prop === 'outline-color'
					) {
						if (!systemColorTokens.has(value)) {
							issues.push(`${rel} forced-colors (${rule.selector}): non-system ${prop}: ${value}`);
						}
					} else if (prop === 'border' || prop === 'outline') {
						if (value !== 'none' && value !== '0') {
							const tokens = value
								.split(' ')
								.map((t) => t.trim())
								.filter(Boolean);
							const colorTok = tokens[tokens.length - 1];
							if (!systemColorTokens.has(colorTok)) {
								issues.push(
									`${rel} forced-colors (${rule.selector}): non-system ${prop} color: ${value}`
								);
							}
						}
					}
				}

				if (propMap.get('forced-color-adjust') === 'none') {
					const bg = propMap.get('background') ?? propMap.get('background-color');
					const fg = propMap.get('color');
					if (!bg || !fg || !systemColorTokens.has(bg) || !systemColorTokens.has(fg)) {
						issues.push(
							`${rel} forced-colors (${rule.selector}): forced-color-adjust: none requires paired system background + color`
						);
					}
				}
			}

			// Every rule setting a dual-ring var(--focus-inner) box-shadow must reset box-shadow in forced-colors
			for (const rule of rules) {
				if (rule.media) continue;
				if (!rule.body.includes('var(--focus-inner)')) continue;
				for (const sel of splitTopLevelSelectors(rule.selector)) {
					if (!fileForcedFocusResetSelectors.has(sel)) {
						issues.push(
							`${rel} (${sel}): dual-ring var(--focus-inner) focus rule missing forced-colors box-shadow: none reset`
						);
					}
				}
			}
		}
	}

	const requiredForcedSelectors = [
		'button:focus-visible',
		'a:focus-visible',
		"[tabindex]:where(:not([tabindex='-1'])):focus-visible",
		'nav button.current',
		'.primary',
		'.filter-tabs button.active',
		'.shopping-filters button.active',
		'.stock-filters button.active',
		'.expiry-filters button.active',
		'.theme-grid button.active',
		'.steps-list li button.done',
		'.check-box.checked',
		'.quiz-options.quiz-time input:checked + span',
		'.expiry-badge',
		'.member-role',
		'.toast',
		'.flavor-dialog',
		'.recipe-dialog',
		'.generated-candidate',
		'.generated-candidate.unselected',
		'.generated-candidate:not(.unselected) .generated-select-toggle'
	];
	for (const req of requiredForcedSelectors) {
		if (!allForcedSelectors.has(req)) {
			issues.push(`Missing @media (forced-colors: active) coverage for ${req}`);
		}
	}

	assert.deepEqual(issues, []);
});

test('zero custom foreground declarations lack a paired or theme-verified background token (Failure F24)', () => {
	const allowedVerifiedColorValues = new Set([
		'inherit',
		'currentColor',
		'var(--ink)',
		'var(--muted)',
		'var(--icon-subtle)',
		'var(--green)',
		'var(--on-green)',
		'var(--on-accent)',
		'var(--warning-ink)',
		'var(--danger-ink)',
		'var(--on-danger-fill)',
		'var(--paper)',
		'var(--surface)',
		'HighlightText'
	]);

	const styleFiles = walkSourceFiles(path.join(ROOT, 'src'), ['.css', '.svelte']);
	const unpaired: string[] = [];
	for (const file of styleFiles) {
		const rel = path.relative(ROOT, file);
		const content = fs.readFileSync(file, 'utf8');
		const cssBlocks = file.endsWith('.css') ? [content] : extractSvelteStyleBlocks(content);

		for (const css of cssBlocks) {
			for (const rule of extractCssRuleBlocks(css)) {
				const props = parseCssDeclarations(rule).filter((decl) => decl.value !== '');
				const colorValues = props.filter((p) => p.prop === 'color').map((p) => p.value);
				if (!colorValues.length) continue;
				const bgProp = props.find((p) => p.prop === 'background' || p.prop === 'background-color');

				for (const fg of colorValues) {
					if (allowedVerifiedColorValues.has(fg)) continue;

					// Allow fixed editorial containers (e.g. .inspiration-banner children) or rules that explicitly pair background + color
					if (bgProp) {
						const bg = bgProp.value;
						if (fg.startsWith('#') && bg.startsWith('#')) {
							const ratio = contrastRatio(resolveColor(fg, {}, false), resolveColor(bg, {}, false));
							if (ratio < 4.5) {
								unpaired.push(
									`${rel} (${rule.selector}): paired ${fg} on ${bg} = ${ratio.toFixed(2)}`
								);
							}
							continue;
						}
					}

					if (rule.selector.startsWith('.banner-')) {
						// Explicitly scoped inside .inspiration-banner (background: #294b37)
						const ratio = contrastRatio(
							resolveColor(fg, {}, false),
							resolveColor('#294b37', {}, false)
						);
						if (ratio < 4.5) {
							unpaired.push(
								`${rel} (${rule.selector}): banner child ${fg} on #294b37 = ${ratio.toFixed(2)}`
							);
						}
						continue;
					}

					if (rule.selector === '.visual-spark') continue;

					unpaired.push(`${rel} (${rule.selector}): unpaired foreground color: ${fg}`);
				}
			}
		}
	}

	assert.deepEqual(unpaired, []);

	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	assert.ok(appCss.includes('@media (forced-colors: active)'));
	assert.ok(appCss.includes('@media (prefers-contrast: more)'));

	// Confirm .danger-action moved to global app.css is only used in household and recipe danger dialogs
	const dangerActionFiles = styleFiles
		.filter((file) => fs.readFileSync(file, 'utf8').includes('danger-action'))
		.map((file) => path.relative(ROOT, file))
		.sort();
	assert.deepEqual(dangerActionFiles, [
		'src/app.css',
		'src/lib/components/HouseholdDialogs.svelte',
		'src/routes/+page.svelte'
	]);
});

test('selectorSpecificity evaluates :where() and :not() in linear time without backtracking', () => {
	assert.equal(selectorSpecificity(':root'), 100);
	assert.equal(selectorSpecificity('html[data-theme]'), 101);
	assert.equal(selectorSpecificity("html[data-theme='nosh']"), 101);
	assert.equal(selectorSpecificity("html[data-theme]:where(:not([data-theme='nosh']))"), 101);
	assert.equal(selectorSpecificity("html[data-theme]:not([data-theme='nosh'])"), 201);

	const quoteBacktrackSelector = 'html:where(' + "'".repeat(50_000);
	const nestedWhereSelector = 'html' + ':where('.repeat(10_000);
	const runSelectorSpecificityBatch = () => {
		assert.equal(selectorSpecificity(quoteBacktrackSelector), 1);
		assert.equal(selectorSpecificity(nestedWhereSelector), 1);
	};
	for (let warmup = 0; warmup < 3; warmup++) {
		runSelectorSpecificityBatch();
	}
	const durationsMs: number[] = [];
	for (let sample = 0; sample < 7; sample++) {
		const start = performance.now();
		runSelectorSpecificityBatch();
		durationsMs.push(performance.now() - start);
	}
	durationsMs.sort((a, b) => a - b);
	const p50Ms = durationsMs[Math.floor(durationsMs.length / 2)];
	assert.ok(
		p50Ms < 200,
		`expected linear-time selectorSpecificity p50 under 200ms, got ${p50Ms.toFixed(2)}ms`
	);
});

test('generated recipe candidate cards avoid opacity dimming and preserve contrast across all 48 theme modes', () => {
	const pageSvelte = fs.readFileSync(PAGE_SVELTE_PATH, 'utf8');
	const pageRules = extractSvelteStyleBlocks(pageSvelte).flatMap((css) =>
		extractCssRuleBlocks(css)
	);

	const findRule = (selector: string, forcedColors = false) =>
		pageRules.find(
			(rule) =>
				(forcedColors ? Boolean(rule.media?.includes('forced-colors: active')) : !rule.media) &&
				splitTopLevelSelectors(rule.selector).includes(selector)
		);

	const toPropMap = (rule: CssRuleBlock) =>
		new Map(
			parseCssDeclarations(rule)
				.filter((decl) => decl.value !== '')
				.map((decl) => [decl.prop, decl.value])
		);

	const candidateRule = findRule('.generated-candidate');
	assert.ok(candidateRule, 'Expected .generated-candidate rule in src/routes/+page.svelte');
	const candidateProps = toPropMap(candidateRule);
	assert.equal(candidateProps.get('background'), 'var(--wash)');
	assert.equal(candidateProps.get('border'), '1px solid var(--control-border)');

	const unselectedRules = pageRules.filter(
		(rule) =>
			!rule.media &&
			splitTopLevelSelectors(rule.selector).includes('.generated-candidate.unselected')
	);
	assert.ok(
		unselectedRules.length > 0,
		'Expected .generated-candidate.unselected rule in src/routes/+page.svelte'
	);
	for (const rule of unselectedRules) {
		const props = toPropMap(rule);
		const opacityValue = props.get('opacity');
		if (opacityValue !== undefined) {
			const parsedOpacity = Number.parseFloat(opacityValue);
			assert.ok(
				!Number.isNaN(parsedOpacity) && parsedOpacity >= 1,
				`Expected .generated-candidate.unselected opacity >= 1, got ${opacityValue}`
			);
		}
	}
	const unselectedProps = toPropMap(unselectedRules[0]);
	assert.equal(unselectedProps.get('background'), 'var(--paper)');
	assert.equal(unselectedProps.get('border'), '1px dashed var(--control-border)');

	const selectedToggleRule = findRule(
		'.generated-candidate:not(.unselected) .generated-select-toggle'
	);
	assert.ok(
		selectedToggleRule,
		'Expected .generated-candidate:not(.unselected) .generated-select-toggle rule in src/routes/+page.svelte'
	);
	const selectedToggleProps = toPropMap(selectedToggleRule);
	assert.equal(selectedToggleProps.get('background'), 'var(--chip-active-bg)');
	assert.equal(selectedToggleProps.get('border-color'), 'var(--chip-active-border)');
	assert.equal(selectedToggleProps.get('color'), 'var(--ink)');

	const forcedCandidateRule = findRule('.generated-candidate', true);
	assert.ok(forcedCandidateRule, 'Expected forced-colors .generated-candidate rule');
	assert.equal(toPropMap(forcedCandidateRule).get('border'), '1px solid CanvasText');

	const forcedUnselectedRule = findRule('.generated-candidate.unselected', true);
	assert.ok(forcedUnselectedRule, 'Expected forced-colors .generated-candidate.unselected rule');
	assert.equal(toPropMap(forcedUnselectedRule).get('border-style'), 'dashed');

	const forcedToggleRule = findRule(
		'.generated-candidate:not(.unselected) .generated-select-toggle',
		true
	);
	assert.ok(
		forcedToggleRule,
		'Expected forced-colors .generated-candidate:not(.unselected) .generated-select-toggle rule'
	);
	const forcedToggleProps = toPropMap(forcedToggleRule);
	assert.equal(forcedToggleProps.get('background'), 'Highlight');
	assert.equal(forcedToggleProps.get('color'), 'HighlightText');
	assert.equal(forcedToggleProps.get('border'), '1px solid Highlight');
	assert.equal(forcedToggleProps.get('forced-color-adjust'), 'none');

	const appCss = fs.readFileSync(APP_CSS_PATH, 'utf8');
	const appRules = extractCssRuleBlocks(appCss);
	const themes = loadSelectableThemes();
	const contrastFailures: string[] = [];

	for (const theme of themes) {
		for (const dark of [false, true]) {
			const mode = `${theme}:${dark ? 'dark' : 'light'}`;
			const vars = buildThemeVariables(appRules, theme, false);
			const paper = resolveColor('var(--paper)', vars, dark);
			const wash = resolveColor('var(--wash)', vars, dark);
			const muted = resolveColor('var(--muted)', vars, dark);
			const ink = resolveColor('var(--ink)', vars, dark);
			const controlBorder = resolveColor('var(--control-border)', vars, dark);
			const chipActiveBg = resolveColor('var(--chip-active-bg)', vars, dark);

			const mutedOnPaper = contrastRatio(muted, paper);
			if (mutedOnPaper < 4.5) {
				contrastFailures.push(`${mode} --muted on --paper = ${mutedOnPaper.toFixed(2)}`);
			}
			const borderOnPaper = contrastRatio(controlBorder, paper);
			if (borderOnPaper < 3) {
				contrastFailures.push(`${mode} --control-border on --paper = ${borderOnPaper.toFixed(2)}`);
			}
			const borderOnWash = contrastRatio(controlBorder, wash);
			if (borderOnWash < 3) {
				contrastFailures.push(`${mode} --control-border on --wash = ${borderOnWash.toFixed(2)}`);
			}
			const inkOnActiveChip = contrastRatio(ink, chipActiveBg);
			if (inkOnActiveChip < 4.5) {
				contrastFailures.push(`${mode} --ink on --chip-active-bg = ${inkOnActiveChip.toFixed(2)}`);
			}

			const moreVars = buildThemeVariables(appRules, theme, true);
			const enhancedMuted = resolveColor('var(--muted)', moreVars, dark);
			const enhancedMutedOnPaper = contrastRatio(enhancedMuted, paper);
			if (enhancedMutedOnPaper < 7) {
				contrastFailures.push(
					`${mode} prefers-contrast:more --muted on --paper = ${enhancedMutedOnPaper.toFixed(2)}`
				);
			}
		}
	}

	assert.deepEqual(contrastFailures, []);
});

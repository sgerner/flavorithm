import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'svelte/compiler';

type CssRule = {
	media: string | null;
	selector: string;
	body: string;
};

function extractCssRules(css: string): CssRule[] {
	const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const rules: CssRule[] = [];
	let index = 0;

	const parseBlock = (source: string, media: string | null) => {
		let cursor = 0;
		while (cursor < source.length) {
			const open = source.indexOf('{', cursor);
			if (open === -1) break;
			const prelude = source.slice(cursor, open).trim();
			let depth = 1;
			let pos = open + 1;
			while (pos < source.length && depth > 0) {
				if (source[pos] === '{') depth += 1;
				else if (source[pos] === '}') depth -= 1;
				pos += 1;
			}
			const inner = source.slice(open + 1, pos - 1);
			if (prelude.startsWith('@media')) {
				parseBlock(inner, prelude);
			} else if (!prelude.startsWith('@')) {
				for (const selector of prelude.split(',').map((part) => part.trim())) {
					if (selector) rules.push({ media, selector, body: inner });
				}
			}
			cursor = pos;
		}
	};

	parseBlock(stripped.slice(index), null);
	return rules;
}

function extractSvelteStyle(source: string): string {
	const match = source.match(/<style[^>]*>([\s\S]*?)<\/style>/);
	return match ? match[1] : '';
}

const appCss = readFileSync('src/app.css', 'utf8');
const pageSource = readFileSync('src/routes/+page.svelte', 'utf8');
const detailSource = readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8');
const aiConnectionSource = readFileSync('src/lib/components/AIConnection.svelte', 'utf8');

test('responsive CSS keeps recipe badges, section headings, and page-heading descriptions visible while reflowing banners and status pills below 650px', () => {
	const rules = extractCssRules(appCss);
	const pageRules = extractCssRules(extractSvelteStyle(pageSource));
	const aiConnectionRules = extractCssRules(extractSvelteStyle(aiConnectionSource));

	const hiddenBadges = rules.filter(
		(rule) => rule.selector.includes('.recipe-badge') && /display\s*:\s*none\b/.test(rule.body)
	);
	assert.deepEqual(hiddenBadges, []);

	const hiddenSectionHeadings = rules.filter(
		(rule) =>
			rule.selector.includes('.section-heading') &&
			!rule.selector.includes('.small-spark') &&
			/display\s*:\s*none\b/.test(rule.body)
	);
	assert.deepEqual(hiddenSectionHeadings, []);

	const hiddenPageHeadingCopy = rules.filter(
		(rule) =>
			rule.selector.includes('.page-heading') &&
			/\bp\b/.test(rule.selector) &&
			/display\s*:\s*none\b/.test(rule.body)
	);
	assert.deepEqual(hiddenPageHeadingCopy, []);

	const pixelCappedPageHeadingCopy = rules.filter(
		(rule) => rule.selector === '.page-heading p' && /max-width\s*:\s*\d+px\b/.test(rule.body)
	);
	assert.deepEqual(pixelCappedPageHeadingCopy, []);

	const baseCard = rules.find((rule) => rule.media === null && rule.selector === '.recipe-card');
	assert.ok(baseCard);
	assert.match(baseCard.body, /position\s*:\s*relative\b/);

	const baseTags = rules.find((rule) => rule.media === null && rule.selector === '.recipe-tags');
	assert.ok(baseTags);
	assert.match(baseTags.body, /display\s*:\s*flex\b/);
	assert.match(baseTags.body, /flex-wrap\s*:\s*wrap\b/);

	const baseBadge = rules.find((rule) => rule.media === null && rule.selector === '.recipe-badge');
	assert.ok(baseBadge);
	assert.match(baseBadge.body, /min-width\s*:\s*0\b/);
	assert.match(baseBadge.body, /overflow-wrap\s*:\s*anywhere\b/);

	const absoluteTagRules = rules.filter(
		(rule) => rule.selector.includes('.recipe-tags') && /position\s*:\s*absolute\b/.test(rule.body)
	);
	assert.deepEqual(absoluteTagRules, []);

	const baseBadgeButton = rules.find(
		(rule) => rule.media === null && rule.selector === 'button.recipe-badge'
	);
	assert.ok(baseBadgeButton);
	assert.match(baseBadgeButton.body, /min-width\s*:\s*44px\b/);
	assert.match(baseBadgeButton.body, /min-height\s*:\s*44px\b/);

	const desktopCardTags = rules.find(
		(rule) => rule.media === null && rule.selector === '.recipe-card .recipe-tags'
	);
	assert.ok(desktopCardTags);
	assert.match(desktopCardTags.body, /position\s*:\s*static\b/);
	assert.doesNotMatch(desktopCardTags.body, /position\s*:\s*absolute\b/);
	assert.doesNotMatch(
		desktopCardTags.body,
		/(?:^|[;\s{])(?:top|left|right|bottom|inset|z-index)\s*:/
	);
	assert.doesNotMatch(desktopCardTags.body, /pointer-events\s*:/);
	assert.match(desktopCardTags.body, /margin-top\s*:\s*10px\b/);

	const desktopCardBadge = rules.find(
		(rule) => rule.media === null && rule.selector === '.recipe-card .recipe-badge'
	);
	assert.ok(desktopCardBadge);
	assert.doesNotMatch(desktopCardBadge.body, /pointer-events\s*:/);

	const desktopCardBadgeButton = rules.find(
		(rule) => rule.media === null && rule.selector === '.recipe-card button.recipe-badge'
	);
	assert.ok(desktopCardBadgeButton);
	assert.doesNotMatch(desktopCardBadgeButton.body, /pointer-events\s*:/);
	assert.match(desktopCardBadgeButton.body, /min-width\s*:\s*44px\b/);
	assert.match(desktopCardBadgeButton.body, /min-height\s*:\s*44px\b/);

	const nowrapStarterNotes = rules.filter(
		(rule) =>
			rule.selector.startsWith('.starter-note') &&
			(/flex-wrap\s*:\s*nowrap\b/.test(rule.body) || /white-space\s*:\s*nowrap\b/.test(rule.body))
	);
	assert.deepEqual(nowrapStarterNotes, []);

	const undersizedStarterButtons = rules.filter(
		(rule) =>
			rule.selector.startsWith('.starter-note') &&
			rule.selector.includes('button') &&
			/min-(?:width|height)\s*:\s*(?:[0-3]?\d|4[0-3])px\b/.test(rule.body)
	);
	assert.deepEqual(undersizedStarterButtons, []);

	const baseStarterNote = rules.find(
		(rule) => rule.media === null && rule.selector === '.starter-note'
	);
	assert.ok(baseStarterNote);
	assert.match(baseStarterNote.body, /display\s*:\s*flex\b/);
	assert.match(baseStarterNote.body, /flex-wrap\s*:\s*wrap\b/);
	assert.match(baseStarterNote.body, /min-width\s*:\s*0\b/);

	const baseStarterSpan = rules.find(
		(rule) => rule.media === null && rule.selector === '.starter-note > span'
	);
	assert.ok(baseStarterSpan);
	assert.match(baseStarterSpan.body, /min-width\s*:\s*0\b/);
	assert.match(baseStarterSpan.body, /white-space\s*:\s*normal\b/);
	assert.match(baseStarterSpan.body, /overflow-wrap\s*:\s*anywhere\b/);

	const baseStarterButton = rules.find(
		(rule) => rule.media === null && rule.selector === '.starter-note button'
	);
	assert.ok(baseStarterButton);
	assert.match(baseStarterButton.body, /white-space\s*:\s*normal\b/);
	assert.match(baseStarterButton.body, /min-width\s*:\s*44px\b/);
	assert.match(baseStarterButton.body, /min-height\s*:\s*44px\b/);

	const nowrapConnectionStatuses = [...rules, ...aiConnectionRules].filter(
		(rule) =>
			rule.selector.includes('.connection-status') && /white-space\s*:\s*nowrap\b/.test(rule.body)
	);
	assert.deepEqual(nowrapConnectionStatuses, []);

	const globalConnectionStatus = rules.find(
		(rule) => rule.media === null && rule.selector === '.connection-status'
	);
	assert.ok(globalConnectionStatus);
	assert.match(globalConnectionStatus.body, /min-width\s*:\s*0\b/);
	assert.match(globalConnectionStatus.body, /white-space\s*:\s*normal\b/);
	assert.match(globalConnectionStatus.body, /overflow-wrap\s*:\s*anywhere\b/);

	const globalConnectionIcon = rules.find(
		(rule) => rule.media === null && rule.selector === '.connection-status svg'
	);
	assert.ok(globalConnectionIcon);
	assert.match(globalConnectionIcon.body, /flex-shrink\s*:\s*0\b/);

	const componentConnectionStatus = aiConnectionRules.find(
		(rule) => rule.media === null && rule.selector === '.connection-status'
	);
	assert.ok(componentConnectionStatus);
	assert.match(componentConnectionStatus.body, /min-width\s*:\s*0\b/);
	assert.match(componentConnectionStatus.body, /white-space\s*:\s*normal\b/);
	assert.match(componentConnectionStatus.body, /overflow-wrap\s*:\s*anywhere\b/);

	const componentConnectionIcon = aiConnectionRules.find(
		(rule) => rule.media === null && rule.selector === '.connection-status :global(svg)'
	);
	assert.ok(componentConnectionIcon);
	assert.match(componentConnectionIcon.body, /flex-shrink\s*:\s*0\b/);

	const stagedScan = pageRules.find(
		(rule) => rule.media === null && rule.selector === '.staged-scan'
	);
	assert.ok(stagedScan);
	assert.match(stagedScan.body, /flex-wrap\s*:\s*wrap\b/);
	assert.match(stagedScan.body, /min-width\s*:\s*0\b/);

	for (const selector of ['.staged-scan-preview span', '.staged-scan b']) {
		const stagedCopy = pageRules.find((rule) => rule.media === null && rule.selector === selector);
		assert.ok(stagedCopy, `Expected rule for ${selector}`);
		assert.match(stagedCopy.body, /min-width\s*:\s*0\b/);
		assert.match(stagedCopy.body, /overflow-wrap\s*:\s*anywhere\b/);
	}

	const stagedActions = pageRules.find(
		(rule) => rule.media === null && rule.selector === '.staged-scan-actions'
	);
	assert.ok(stagedActions);
	assert.match(stagedActions.body, /flex-wrap\s*:\s*wrap\b/);

	const mobileRules = rules.filter(
		(rule) => rule.media !== null && rule.media.includes('max-width: 650px')
	);
	assert.ok(
		mobileRules.some(
			(rule) => rule.selector === '.page-heading p' && /max-width\s*:\s*65ch\b/.test(rule.body)
		)
	);
	assert.ok(
		mobileRules.some(
			(rule) => rule.selector === '.page-heading p' && /font-size\s*:\s*14px\b/.test(rule.body)
		)
	);
	const mobileCardTags = mobileRules.find((rule) => rule.selector === '.recipe-card .recipe-tags');
	assert.ok(mobileCardTags);
	assert.match(mobileCardTags.body, /margin-top\s*:\s*6px\b/);
	assert.doesNotMatch(mobileCardTags.body, /position\s*:/);
	assert.doesNotMatch(mobileCardTags.body, /pointer-events\s*:/);

	assert.ok(
		mobileRules.some(
			(rule) =>
				rule.selector === '.recipe-badge' &&
				/white-space\s*:\s*normal\b/.test(rule.body) &&
				!/text-overflow\s*:\s*ellipsis\b/.test(rule.body)
		)
	);
	assert.ok(
		mobileRules.some(
			(rule) =>
				rule.selector === '.recipe-card button.recipe-badge' &&
				/min-width\s*:\s*44px\b/.test(rule.body) &&
				/min-height\s*:\s*44px\b/.test(rule.body) &&
				!/pointer-events\s*:/.test(rule.body)
		)
	);
	assert.ok(
		mobileRules.some(
			(rule) =>
				rule.selector === '.recipe-section .section-heading' &&
				/flex-direction\s*:\s*column\b/.test(rule.body)
		)
	);
});

test('Discover and Saved cards expose clean h2 headings and reflowed tag chips inside .recipe-info', () => {
	const ast = parse(pageSource, { modern: true });
	assert.ok(ast.fragment);

	const headingMatch = pageSource.match(
		/<div class="section-heading">([\s\S]*?)<div class="recipe-toolbar">/
	);
	assert.ok(headingMatch);
	assert.match(headingMatch[1], /<h2>[\s\S]*?<span[^>]*class="small-spark"[^>]*aria-hidden="true"/);

	const cardMatch = pageSource.match(/<article\s+class="recipe-card"([\s\S]*?)<\/article>/);
	assert.ok(cardMatch);
	const cardMarkup = cardMatch[1];

	const imageBlock = cardMarkup.match(/<div class="recipe-image">([\s\S]*?)<\/div>/);
	assert.ok(imageBlock);
	assert.doesNotMatch(imageBlock[1], /recipe-badge|recipe-tags/);

	const infoIndex = cardMarkup.indexOf('<div class="recipe-info">');
	const kickerIndex = cardMarkup.indexOf('<div class="recipe-kicker">');
	const titleIndex = cardMarkup.indexOf('class="recipe-title"');
	const descriptionIndex = cardMarkup.indexOf('<p>{recipe.description}</p>');
	const tagsIndex = cardMarkup.indexOf('class="recipe-tags"');
	const metaIndex = cardMarkup.indexOf('<div class="recipe-meta">');
	assert.ok(
		infoIndex !== -1 &&
			kickerIndex > infoIndex &&
			titleIndex > kickerIndex &&
			descriptionIndex > titleIndex &&
			tagsIndex > descriptionIndex &&
			metaIndex > tagsIndex
	);

	assert.match(cardMarkup, /class="cuisine-badge"/);
	assert.match(
		cardMarkup,
		/\{#if recipe\.hidden \|\| recipe\.tags\.length\}<ul[\s\S]*?class="recipe-tags"[\s\S]*?>[\s\S]*?\{#if recipe\.hidden\}<li class="recipe-badge">Hidden<\/li>\{\/if\}[\s\S]*?\{#each tagDisplay\.visible as entry[\s\S]*?\}<li>[\s\S]*?<button[\s\S]*?type="button"[\s\S]*?class="recipe-badge"[\s\S]*?>\{entry\.tag\}<\/button\s*>[\s\S]*?<\/li>\{\/each\}[\s\S]*?\{#if tagDisplay\.hasOverflow\}<li>[\s\S]*?<button[\s\S]*?type="button"[\s\S]*?class="recipe-badge recipe-tags-toggle"[\s\S]*?<\/button\s*>[\s\S]*?<\/li>\{\/if\}[\s\S]*?<\/ul>\{\/if\}/
	);
});

test('RecipeDetail renders static Hidden visibility badge and interactive cuisine and tag filter buttons beside .detail-meta', () => {
	const ast = parse(detailSource, { modern: true });
	assert.ok(ast.fragment);

	const bodyMatch = detailSource.match(/<div class="detail-body">([\s\S]*?)<div class="tabs"[\s>]/);
	assert.ok(bodyMatch);
	const bodyMarkup = bodyMatch[1];

	const metaIndex = bodyMarkup.indexOf('<div class="detail-meta">');
	const tagsIndex = bodyMarkup.indexOf('<ul class="recipe-tags">');
	const actionsIndex = bodyMarkup.indexOf('<div class="detail-actions">');
	assert.ok(metaIndex !== -1 && tagsIndex > metaIndex && actionsIndex > tagsIndex);

	assert.match(bodyMarkup, /class="cuisine-badge"/);
	assert.match(
		bodyMarkup,
		/\{#if recipe\.hidden \|\| recipe\.tags\.length\}<ul class="recipe-tags">[\s\S]*?\{#if recipe\.hidden\}<li class="recipe-badge">Hidden<\/li>\{\/if\}[\s\S]*?\{#each recipe\.tags as tag\}<li>[\s\S]*?<button[\s\S]*?type="button"[\s\S]*?class="recipe-badge"[\s\S]*?>\{tag\}<\/button\s*>[\s\S]*?<\/li>\{\/each\}[\s\S]*?<\/ul>\{\/if\}/
	);

	// Compact card duration stays inside the first .recipe-meta <span> so <=650px CSS keeps it visible.
	const cardMetaMatch = pageSource.match(/<div class="recipe-meta">\s*<span>([\s\S]*?)<\/span>/);
	assert.ok(cardMetaMatch);
	assert.match(cardMetaMatch[1], /formatCompactRecipeTime\(recipe\)/);

	// RecipeDetail renders prep/cook/total badges inside .detail-meta before servings and difficulty.
	const detailMetaMatch = bodyMarkup.match(/<div class="detail-meta">([\s\S]*?)<\/div>/);
	assert.ok(detailMetaMatch);
	assert.match(detailMetaMatch[1], /recipeDetailTimeBadges\(recipe\)/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCssRules, splitTopLevelSelectors } from './helpers/css-rules.ts';

function pxFromDeclaration(value: string | undefined, pattern: RegExp): number {
	assert.ok(value, `Expected declaration matching ${pattern}`);
	const match = value.match(pattern);
	assert.ok(match, `Could not parse px value from "${value}" with ${pattern}`);
	return Number(match[1]);
}

test('shared and mobile .flavor-dialog rules reserve scroll-padding-bottom above sticky .draft-footer and .modal-toast', () => {
	const css = readFileSync('src/app.css', 'utf8');
	const rules = parseCssRules(css, { normalizeParenWhitespace: true });
	const expectedScrollPadding =
		'calc(5.5rem + env(safe-area-inset-bottom) + var(--toast-clearance, 0px))';
	const expectedModalTopScrollPadding = 'var(--modal-top-clearance, 0px)';

	const baseDialog = rules.find(
		(rule) =>
			rule.media === null && rule.selector === '.flavor-dialog' && rule.declarations.has('overflow')
	);
	assert.ok(baseDialog, 'Expected scrollable base .flavor-dialog rule');
	assert.equal(baseDialog.declarations.get('overflow'), 'auto');
	assert.equal(baseDialog.declarations.get('scroll-padding-top'), expectedModalTopScrollPadding);
	assert.equal(baseDialog.declarations.get('scroll-padding-bottom'), expectedScrollPadding);

	const captureDialog = rules.find(
		(rule) => rule.media === null && rule.selector === '.flavor-dialog.capture-dialog'
	);
	assert.ok(captureDialog, 'Expected .flavor-dialog.capture-dialog rule');
	assert.equal(captureDialog.declarations.get('scroll-padding-top'), expectedModalTopScrollPadding);
	assert.equal(captureDialog.declarations.get('scroll-padding-bottom'), expectedScrollPadding);

	const mobileDialog = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			splitTopLevelSelectors(rule.selector).includes('.flavor-dialog') &&
			rule.declarations.has('overscroll-behavior')
	);
	assert.ok(mobileDialog, 'Expected mobile @media (max-width: 650px) .flavor-dialog rule');
	assert.equal(mobileDialog.declarations.get('scroll-padding-top'), expectedModalTopScrollPadding);
	assert.equal(mobileDialog.declarations.get('scroll-padding-bottom'), expectedScrollPadding);

	const shortDialog = rules.find(
		(rule) =>
			rule.media === '@media (max-height: 500px)' &&
			splitTopLevelSelectors(rule.selector).includes('.flavor-dialog') &&
			rule.declarations.has('overscroll-behavior')
	);
	assert.ok(shortDialog, 'Expected short-height @media (max-height: 500px) .flavor-dialog rule');
	assert.equal(shortDialog.declarations.get('scroll-padding-top'), expectedModalTopScrollPadding);
	assert.equal(shortDialog.declarations.get('scroll-padding-bottom'), expectedScrollPadding);

	for (const rule of rules) {
		if (!rule.selector.includes('.flavor-dialog')) continue;
		if (rule.declarations.has('scroll-padding')) {
			assert.fail(`Unexpected scroll-padding shorthand override on "${rule.selector}"`);
		}
		if (rule.declarations.has('scroll-padding-top')) {
			assert.equal(
				rule.declarations.get('scroll-padding-top'),
				expectedModalTopScrollPadding,
				`Expected consistent scroll-padding-top on "${rule.selector}"`
			);
		}
		if (rule.declarations.has('scroll-padding-bottom')) {
			assert.equal(
				rule.declarations.get('scroll-padding-bottom'),
				expectedScrollPadding,
				`Expected consistent scroll-padding-bottom on "${rule.selector}"`
			);
		}
	}

	const baseNonFooterDialog = rules.find(
		(rule) => rule.media === null && rule.selector === '.flavor-dialog:not(:has(.draft-footer))'
	);
	const mobileNonFooterDialog = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.flavor-dialog:not(:has(.draft-footer))'
	);
	const shortNonFooterDialog = rules.find(
		(rule) =>
			rule.media === '@media (max-height: 500px)' &&
			rule.selector === '.flavor-dialog:not(:has(.draft-footer))'
	);
	assert.ok(baseNonFooterDialog, 'Expected base .flavor-dialog:not(:has(.draft-footer)) rule');
	assert.ok(mobileNonFooterDialog, 'Expected mobile .flavor-dialog:not(:has(.draft-footer)) rule');
	assert.ok(
		shortNonFooterDialog,
		'Expected short-height .flavor-dialog:not(:has(.draft-footer)) rule'
	);
	assert.equal(
		baseNonFooterDialog.declarations.get('padding-bottom'),
		'calc(40px + var(--toast-clearance, 0px))'
	);
	assert.equal(
		mobileNonFooterDialog.declarations.get('padding-bottom'),
		'calc(max(20px, env(safe-area-inset-bottom)) + var(--toast-clearance, 0px))'
	);
	assert.equal(
		shortNonFooterDialog.declarations.get('padding-bottom'),
		'calc(max(20px, env(safe-area-inset-bottom)) + var(--toast-clearance, 0px))'
	);

	const recipeDialog = rules.find(
		(rule) => rule.media === null && rule.selector === '.recipe-dialog'
	);
	assert.ok(recipeDialog, 'Expected base .recipe-dialog rule');
	assert.equal(recipeDialog.declarations.get('padding-bottom'), 'var(--toast-clearance, 0px)');
	assert.equal(recipeDialog.declarations.get('scroll-padding-top'), expectedModalTopScrollPadding);
	assert.equal(
		recipeDialog.declarations.get('scroll-padding-bottom'),
		'var(--toast-clearance, 0px)'
	);

	const desktopFooter = rules.find(
		(rule) => rule.media === null && rule.selector === '.draft-footer'
	);
	const desktopFooterButtons = rules.find(
		(rule) => rule.media === null && rule.selector === '.draft-footer > button'
	);
	const mobileFooter = rules.find(
		(rule) => rule.media === '@media (max-width: 650px)' && rule.selector === '.draft-footer'
	);
	const mobileFooterButtons = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' && rule.selector === '.draft-footer > button'
	);
	const shortFooter = rules.find(
		(rule) => rule.media === '@media (max-height: 500px)' && rule.selector === '.draft-footer'
	);
	const shortToast = rules.find(
		(rule) => rule.media === '@media (max-height: 500px)' && rule.selector === '.toast'
	);
	const modalToast = rules.find(
		(rule) => rule.media === null && rule.selector === '.toast.modal-toast'
	);
	const focusVisibleButton = rules.find(
		(rule) => rule.media === null && rule.selector.includes('button:focus-visible')
	);

	assert.ok(desktopFooter && desktopFooterButtons, 'Expected desktop .draft-footer rules');
	assert.ok(mobileFooter && mobileFooterButtons, 'Expected mobile .draft-footer rules');
	assert.ok(shortFooter && shortToast, 'Expected short-height .draft-footer and .toast rules');
	assert.ok(modalToast, 'Expected .toast.modal-toast rule');
	assert.ok(focusVisibleButton, 'Expected button:focus-visible outline rule');

	assert.equal(modalToast.declarations.get('left'), '50%');
	assert.equal(desktopFooter.declarations.get('position'), 'sticky');
	assert.equal(desktopFooter.declarations.get('bottom'), '-40px');
	assert.equal(mobileFooter.declarations.get('bottom'), '-20px');
	assert.equal(shortFooter.declarations.get('bottom'), '-20px');

	const footerPaddingPattern =
		/^(\d+)px\s+\d+px\s+calc\(max\((\d+)px,\s*env\(safe-area-inset-bottom\)\)\s*\+\s*var\(--toast-clearance,\s*0px\)\)$/;

	const borderTopPx = pxFromDeclaration(desktopFooter.declarations.get('border-top'), /^(\d+)px\b/);
	const desktopPaddingMatch = (desktopFooter.declarations.get('padding') ?? '').match(
		footerPaddingPattern
	);
	assert.ok(
		desktopPaddingMatch,
		'Expected desktop .draft-footer padding with safe-area + --toast-clearance'
	);
	const desktopButtonHeight = pxFromDeclaration(
		desktopFooterButtons.declarations.get('min-height'),
		/^(\d+)px$/
	);
	const desktopFooterBaseBottom = Number(desktopPaddingMatch[2]);
	const desktopFooterHeight =
		borderTopPx + Number(desktopPaddingMatch[1]) + desktopButtonHeight + desktopFooterBaseBottom;

	const mobilePaddingMatch = (mobileFooter.declarations.get('padding') ?? '').match(
		footerPaddingPattern
	);
	assert.ok(
		mobilePaddingMatch,
		'Expected mobile .draft-footer padding with safe-area + --toast-clearance'
	);
	const mobileButtonHeight = pxFromDeclaration(
		mobileFooterButtons.declarations.get('min-height'),
		/^(\d+)px$/
	);
	const mobileFooterBaseBottom = Number(mobilePaddingMatch[2]);
	const mobileFooterHeight =
		borderTopPx + Number(mobilePaddingMatch[1]) + mobileButtonHeight + mobileFooterBaseBottom;

	const shortPaddingMatch = (shortFooter.declarations.get('padding') ?? '').match(
		footerPaddingPattern
	);
	assert.ok(
		shortPaddingMatch,
		'Expected short-height .draft-footer padding with safe-area + --toast-clearance'
	);

	const outlineWidth = pxFromDeclaration(
		focusVisibleButton.declarations.get('outline'),
		/^(\d+)px\b/
	);
	const outlineOffset = pxFromDeclaration(
		focusVisibleButton.declarations.get('outline-offset'),
		/^(\d+)px$/
	);
	const focusRingOutset = outlineWidth + outlineOffset;

	const clearanceRemMatch = expectedScrollPadding.match(/^calc\(([\d.]+)rem\b/);
	assert.ok(clearanceRemMatch);
	const clearancePxAt16 = Number(clearanceRemMatch[1]) * 16;

	assert.ok(
		clearancePxAt16 >= desktopFooterHeight + focusRingOutset,
		`Expected ${clearancePxAt16}px clearance >= desktop footer (${desktopFooterHeight}px) + focus ring (${focusRingOutset}px)`
	);
	assert.ok(
		clearancePxAt16 >= mobileFooterHeight + focusRingOutset,
		`Expected ${clearancePxAt16}px clearance >= mobile footer (${mobileFooterHeight}px) + focus ring (${focusRingOutset}px)`
	);

	// Verify .draft-footer buttons and focus rings sit >= 12px above .toast.modal-toast on 1280x800 and 390x844
	const desktopToast = rules.find((rule) => rule.media === null && rule.selector === '.toast');
	const safeAreaMobileToast = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.toast' &&
			rule.declarations.has('max-height')
	);
	assert.ok(desktopToast && safeAreaMobileToast);

	const desktopToastBottom = pxFromDeclaration(
		desktopToast.declarations.get('bottom'),
		/^(\d+)px$/
	);
	const desktopModalToastHeight = 68;
	const desktopToastClearanceVar = Math.ceil(desktopModalToastHeight + desktopToastBottom + 12);
	const desktopBackdropBottom = 28;
	const desktopButtonBottomFromViewport =
		desktopBackdropBottom + desktopFooterBaseBottom + desktopToastClearanceVar;
	const desktopToastTopFromViewport = desktopToastBottom + desktopModalToastHeight;
	assert.ok(
		desktopButtonBottomFromViewport - desktopToastTopFromViewport >= 12,
		'Expected desktop .draft-footer buttons at least 12px above .toast.modal-toast'
	);
	assert.ok(
		desktopButtonBottomFromViewport - focusRingOutset > desktopToastTopFromViewport,
		'Expected desktop .draft-footer :focus-visible ring unobstructed by .toast.modal-toast'
	);

	const mobileToastBottom = pxFromDeclaration(
		safeAreaMobileToast.declarations.get('bottom'),
		/^max\((\d+)px,\s*env\(safe-area-inset-bottom\)\)$/
	);
	const mobileModalToastHeight = 68;
	const mobileToastClearanceVar = Math.ceil(mobileModalToastHeight + mobileToastBottom + 12);
	const mobileBackdropBottom = 8;
	const mobileButtonBottomFromViewport =
		mobileBackdropBottom + mobileFooterBaseBottom + mobileToastClearanceVar;
	const mobileToastTopFromViewport = mobileToastBottom + mobileModalToastHeight;
	assert.ok(
		mobileButtonBottomFromViewport - mobileToastTopFromViewport >= 12,
		'Expected mobile .draft-footer buttons at least 12px above .toast.modal-toast'
	);
	assert.ok(
		mobileButtonBottomFromViewport - focusRingOutset > mobileToastTopFromViewport,
		'Expected mobile .draft-footer :focus-visible ring unobstructed by .toast.modal-toast'
	);

	// Verify short-viewport .toast max-height clamp preserves scrollable form space inside .flavor-dialog
	assert.equal(shortToast.declarations.get('max-height'), 'min(104px, 25dvh)');
	assert.equal(shortToast.declarations.get('overflow'), 'auto');
	const shortToastBottom = pxFromDeclaration(
		shortToast.declarations.get('bottom'),
		/^max\((\d+)px,\s*env\(safe-area-inset-bottom\)\)$/
	);
	const shortViewportHeight = 390;
	const clampedShortToastHeight = Math.min(104, shortViewportHeight * 0.25);
	const shortClearanceVar = Math.ceil(clampedShortToastHeight + shortToastBottom + 12);
	const shortDialogMaxHeight = shortViewportHeight - 16;
	const shortFooterTotalHeight =
		borderTopPx +
		Number(shortPaddingMatch[1]) +
		mobileButtonHeight +
		Number(shortPaddingMatch[2]) +
		shortClearanceVar;
	assert.ok(
		shortDialogMaxHeight - shortFooterTotalHeight >= 150,
		`Expected >= 150px scrollable dialog space on 390px-short viewport, got ${shortDialogMaxHeight - shortFooterTotalHeight}px`
	);
});

test('html scroll-padding-bottom and .main-content padding-bottom clear fixed .toast across breakpoints', () => {
	const css = readFileSync('src/app.css', 'utf8');
	const pageSvelte = readFileSync('src/routes/+page.svelte', 'utf8');
	const rules = parseCssRules(css, { normalizeParenWhitespace: true });
	const expectedToastClearance =
		'max(calc(6.5rem + env(safe-area-inset-bottom)), var(--toast-clearance, 0px))';

	const baseHtml = rules.find(
		(rule) =>
			rule.media === null &&
			rule.selector === 'html' &&
			rule.declarations.has('scroll-padding-bottom')
	);
	assert.ok(baseHtml, 'Expected base html rule with scroll-padding-bottom');
	assert.equal(
		baseHtml.declarations.get('scroll-padding-top'),
		'calc(var(--topbar-clearance, 90px) + var(--page-voice-clearance, 0px))'
	);
	assert.equal(baseHtml.declarations.get('scroll-padding-bottom'), expectedToastClearance);

	const tabletHtml = rules.find(
		(rule) => rule.media === '@media (max-width: 900px)' && rule.selector === 'html'
	);
	assert.ok(tabletHtml, 'Expected @media (max-width: 900px) html rule');
	assert.equal(
		tabletHtml.declarations.get('scroll-padding-top'),
		'calc(var(--topbar-clearance, 77px) + var(--page-voice-clearance, 0px))'
	);
	assert.equal(tabletHtml.declarations.has('scroll-padding-bottom'), false);

	const mobileHtml = rules.find(
		(rule) => rule.media === '@media (max-width: 650px)' && rule.selector === 'html'
	);
	assert.ok(mobileHtml, 'Expected @media (max-width: 650px) html rule');
	assert.equal(
		mobileHtml.declarations.get('scroll-padding-top'),
		'calc(var(--topbar-clearance, 74px) + var(--page-voice-clearance, 0px))'
	);
	assert.equal(mobileHtml.declarations.has('scroll-padding-block'), false);
	assert.equal(mobileHtml.declarations.has('scroll-padding-bottom'), false);

	const shortLandscapeHtml = rules.find(
		(rule) =>
			rule.media === '@media (max-height: 500px) and (orientation: landscape)' &&
			rule.selector === 'html'
	);
	assert.ok(
		shortLandscapeHtml,
		'Expected @media (max-height: 500px) and (orientation: landscape) html rule'
	);
	assert.equal(
		shortLandscapeHtml.declarations.get('scroll-padding-top'),
		'calc(var(--topbar-clearance, 66px) + var(--page-voice-clearance, 0px))'
	);
	assert.equal(shortLandscapeHtml.declarations.has('scroll-padding-bottom'), false);

	for (const rule of rules) {
		const targetsHtml = splitTopLevelSelectors(rule.selector).includes('html');
		if (!targetsHtml) continue;
		for (const shorthand of [
			'scroll-padding',
			'scroll-padding-block',
			'scroll-padding-block-end'
		]) {
			assert.equal(
				rule.declarations.has(shorthand),
				false,
				`Unexpected ${shorthand} override on html (${rule.media ?? 'base'})`
			);
		}
		if (rule.declarations.has('scroll-padding-bottom')) {
			assert.equal(
				rule.declarations.get('scroll-padding-bottom'),
				expectedToastClearance,
				`Expected consistent html scroll-padding-bottom (${rule.media ?? 'base'})`
			);
		}
	}

	const baseMainContent = rules.find(
		(rule) =>
			rule.media === null && rule.selector === '.main-content' && rule.declarations.has('max-width')
	);
	const tabletMainContent = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 1200px)' &&
			rule.selector === '.main-content' &&
			rule.declarations.has('padding-bottom')
	);
	const mobileMainContentRules = rules.filter(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.main-content' &&
			rule.declarations.has('padding-bottom')
	);

	assert.ok(baseMainContent, 'Expected base .main-content rule');
	assert.ok(tabletMainContent, 'Expected @media (max-width: 1200px) .main-content rule');
	assert.equal(
		mobileMainContentRules.length,
		1,
		'Expected @media (max-width: 650px) .main-content spacing rule to preserve padding-bottom'
	);

	assert.equal(baseMainContent.declarations.get('padding-bottom'), expectedToastClearance);
	assert.equal(tabletMainContent.declarations.get('padding-bottom'), expectedToastClearance);
	for (const mobileRule of mobileMainContentRules) {
		assert.equal(mobileRule.declarations.get('padding-bottom'), expectedToastClearance);
	}

	for (const rule of rules) {
		const targetsMainContent = splitTopLevelSelectors(rule.selector).includes('.main-content');
		if (!targetsMainContent) continue;
		for (const shorthand of ['padding', 'padding-block', 'padding-block-end']) {
			assert.equal(
				rule.declarations.has(shorthand),
				false,
				`Unexpected ${shorthand} shorthand override on .main-content (${rule.media ?? 'base'})`
			);
		}
		if (rule.declarations.has('padding-bottom')) {
			assert.equal(
				rule.declarations.get('padding-bottom'),
				expectedToastClearance,
				`Expected consistent .main-content padding-bottom (${rule.media ?? 'base'})`
			);
		}
	}

	const bodyRule = rules.find((rule) => rule.media === null && rule.selector === 'body');
	const desktopToast = rules.find((rule) => rule.media === null && rule.selector === '.toast');
	const desktopToastSpan = rules.find(
		(rule) => rule.media === null && rule.selector === '.toast > span'
	);
	const compactMobileToast = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.toast' &&
			rule.declarations.has('padding')
	);
	const safeAreaMobileToast = rules.find(
		(rule) =>
			rule.media === '@media (max-width: 650px)' &&
			rule.selector === '.toast' &&
			rule.declarations.has('max-height')
	);
	const mobileToastButton = rules.find(
		(rule) => rule.media === '@media (max-width: 650px)' && rule.selector === '.toast button'
	);
	const forcedToastBorder = rules.find(
		(rule) =>
			rule.media === '@media (forced-colors: active)' &&
			splitTopLevelSelectors(rule.selector).includes('.toast')
	);
	const focusVisibleButton = rules.find(
		(rule) => rule.media === null && rule.selector.includes('button:focus-visible')
	);

	assert.ok(bodyRule && desktopToast && desktopToastSpan, 'Expected desktop .toast rules');
	assert.ok(
		compactMobileToast && safeAreaMobileToast && mobileToastButton,
		'Expected mobile .toast rules'
	);
	assert.ok(forcedToastBorder && focusVisibleButton, 'Expected forced-colors and focus rules');

	const bodyLineHeight = Number(bodyRule.declarations.get('line-height'));
	assert.ok(Number.isFinite(bodyLineHeight) && bodyLineHeight > 0);
	const desktopBottom = pxFromDeclaration(desktopToast.declarations.get('bottom'), /^(\d+)px$/);
	const desktopPaddingMatch = (desktopToast.declarations.get('padding') ?? '').match(
		/^(\d+)px\s+\d+px$/
	);
	assert.ok(desktopPaddingMatch, 'Expected desktop .toast vertical/horizontal padding');
	const desktopSpanFontPx = pxFromDeclaration(
		desktopToastSpan.declarations.get('font-size'),
		/^(\d+)px$/
	);
	const desktopToastTopFromBottom =
		desktopBottom + Number(desktopPaddingMatch[1]) * 2 + desktopSpanFontPx * bodyLineHeight;

	const mobileBottom = pxFromDeclaration(
		safeAreaMobileToast.declarations.get('bottom'),
		/^max\((\d+)px,\s*env\(safe-area-inset-bottom\)\)$/
	);
	const mobilePaddingMatch = (compactMobileToast.declarations.get('padding') ?? '').match(
		/^(\d+)px\s+\d+px$/
	);
	assert.ok(mobilePaddingMatch, 'Expected mobile .toast vertical/horizontal padding');
	const mobileButtonMinHeight = pxFromDeclaration(
		mobileToastButton.declarations.get('min-height'),
		/^(\d+)px$/
	);
	const mobileSingleLineTopFromBottom =
		mobileBottom + Number(mobilePaddingMatch[1]) * 2 + mobileButtonMinHeight;
	assert.equal(safeAreaMobileToast.declarations.get('max-height'), '40dvh');

	const forcedBorderPx = pxFromDeclaration(
		forcedToastBorder.declarations.get('border'),
		/^(\d+)px\b/
	);
	const outlineWidth = pxFromDeclaration(
		focusVisibleButton.declarations.get('outline'),
		/^(\d+)px\b/
	);
	const outlineOffset = pxFromDeclaration(
		focusVisibleButton.declarations.get('outline-offset'),
		/^(\d+)px$/
	);
	const focusRingOutset = outlineWidth + outlineOffset;

	const clearanceRemMatch = expectedToastClearance.match(/^max\(calc\(([\d.]+)rem\b/);
	assert.ok(clearanceRemMatch);
	const baseClearancePxAt16 = Number(clearanceRemMatch[1]) * 16;

	assert.ok(
		baseClearancePxAt16 >= desktopToastTopFromBottom + forcedBorderPx * 2 + focusRingOutset,
		`Expected ${baseClearancePxAt16}px clearance >= desktop .toast (${desktopToastTopFromBottom}px) + border (${forcedBorderPx * 2}px) + focus ring (${focusRingOutset}px)`
	);
	assert.ok(
		baseClearancePxAt16 >= mobileSingleLineTopFromBottom + forcedBorderPx * 2 + focusRingOutset,
		`Expected ${baseClearancePxAt16}px clearance >= mobile .toast (${mobileSingleLineTopFromBottom}px) + border (${forcedBorderPx * 2}px) + focus ring (${focusRingOutset}px)`
	);
	const statusRegionSvelte = readFileSync('src/lib/components/StatusRegion.svelte', 'utf8');
	assert.match(
		pageSvelte,
		/<StatusRegion\b/,
		'Expected +page.svelte to render shared StatusRegion for root notifications'
	);
	assert.match(
		statusRegionSvelte,
		/<div[\s\S]*?class=\{\['toast',[\s\S]*?\{@attach fromAction\(\s*trackToastClearance,\s*\(\) => visibleToast\.message\s*\)\}/,
		'Expected div.toast in StatusRegion.svelte to attach trackToastClearance for wrapped multi-line toasts'
	);
	assert.match(
		pageSvelte,
		/<header[\s\S]*?class="topbar"[\s\S]*?\{@attach fromAction\(\s*trackStickyTopClearance,\s*\(\) => \(\{[\s\S]*?property:\s*'--topbar-clearance'[\s\S]*?heightProperty:\s*'--topbar-height'/,
		'Expected header.topbar in +page.svelte to attach trackStickyTopClearance for --topbar-clearance and --topbar-height'
	);
	const voiceBannerSvelte = readFileSync('src/lib/components/VoiceSessionBanner.svelte', 'utf8');
	assert.match(
		voiceBannerSvelte,
		/class="voice-session"[\s\S]*?\{@attach fromAction\(\s*trackStickyTopClearance,\s*\(\) => voiceClearanceOptions\s*\)\}/,
		'Expected recording .voice-session in VoiceSessionBanner.svelte to attach trackStickyTopClearance'
	);
	assert.match(
		voiceBannerSvelte,
		/class="voice-session voice-recovery"[\s\S]*?\{@attach fromAction\(\s*trackStickyTopClearance,\s*\(\) => voiceClearanceOptions\s*\)\}/,
		'Expected recovery .voice-session in VoiceSessionBanner.svelte to attach trackStickyTopClearance'
	);
	assert.match(
		voiceBannerSvelte,
		/\.voice-session\s*\{[\s\S]*?top:\s*var\(--topbar-height,\s*0px\);/,
		'Expected page-level .voice-session to offset sticky top by var(--topbar-height, 0px)'
	);
	assert.match(
		voiceBannerSvelte,
		/:global\(\[data-modal-dialog\]\)\s*\.voice-session\s*\{[\s\S]*?top:\s*0;/,
		'Expected modal-level .voice-session to keep sticky top: 0 inside [data-modal-dialog]'
	);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	type CssRule,
	extractSvelteStyle,
	parseCssRules,
	splitTopLevelSelectors
} from './helpers/css-rules.ts';

function mergedMediaDeclarations(
	rules: CssRule[],
	media: string | null,
	targetSelector: string
): Map<string, string> {
	const merged = new Map<string, string>();
	for (const rule of rules) {
		if (rule.media !== media) continue;
		if (!splitTopLevelSelectors(rule.selector).includes(targetSelector)) continue;
		for (const [prop, value] of rule.declarations) {
			merged.set(prop, value);
		}
	}
	return merged;
}

function parsePx(value: string | undefined): number {
	assert.ok(value, 'Expected pixel declaration');
	const match = value.match(/^(\d+)px$/);
	assert.ok(match, `Expected pixel value, got "${value}"`);
	return Number(match[1]);
}

test('manifest retains orientation: any for standalone kitchen rotation', () => {
	const manifest = JSON.parse(readFileSync('static/manifest.webmanifest', 'utf8'));
	assert.equal(manifest.display, 'standalone');
	assert.equal(manifest.orientation, 'any');
});

test('@media (pointer: coarse) enforces 16px text on inputs and 44x44px hit boxes across app and page styles', () => {
	const appRules = parseCssRules(readFileSync('src/app.css', 'utf8'));
	const pageRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/routes/+page.svelte', 'utf8'))
	);
	const pantryRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/PantryView.svelte', 'utf8'))
	);
	const combinedPageAndPantryRules = [...pageRules, ...pantryRules];
	const pickerRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/SearchPicker.svelte', 'utf8'))
	);

	const pickerInput = mergedMediaDeclarations(pickerRules, null, '.search-control input');
	assert.equal(pickerInput.get('font-size'), '16px');
	assert.ok(parsePx(pickerInput.get('min-height')) >= 44);

	const compactPickerInput = mergedMediaDeclarations(
		pickerRules,
		null,
		'.search-picker.compact .search-control input'
	);
	assert.ok(parsePx(compactPickerInput.get('min-height')) >= 44);

	const coarseCompactPickerInput = mergedMediaDeclarations(
		pickerRules,
		'@media (pointer: coarse)',
		'.search-picker.compact .search-control input'
	);
	assert.equal(coarseCompactPickerInput.get('font-size'), '16px');
	assert.ok(parsePx(coarseCompactPickerInput.get('min-height')) >= 44);

	const coarseAppInputs = [
		'.search-box input',
		'.inline-add input',
		'.recipe-sort-control select',
		'.field input',
		'.field select',
		'.field textarea',
		'.flavor-dialog .field input',
		'.flavor-dialog .field select',
		'.flavor-dialog .field textarea',
		'.draft-summary .field input',
		'.draft-summary .field select',
		'.draft-ingredient input',
		'.draft-step input',
		'.draft-step textarea'
	];
	for (const selector of coarseAppInputs) {
		const decls = mergedMediaDeclarations(appRules, '@media (pointer: coarse)', selector);
		assert.equal(
			decls.get('font-size'),
			'16px',
			`Expected 16px font-size on "${selector}" under @media (pointer: coarse)`
		);
	}

	const coarsePageInputs = ['.pantry-search input', '.pantry-name-input', '.pantry-field input'];
	for (const selector of coarsePageInputs) {
		const decls = mergedMediaDeclarations(
			combinedPageAndPantryRules,
			'@media (pointer: coarse)',
			selector
		);
		assert.equal(
			decls.get('font-size'),
			'16px',
			`Expected 16px font-size on "${selector}" under @media (pointer: coarse)`
		);
	}

	const coarseSquareTargets = [
		'.check-box',
		'.steps-list li button',
		'.stars button',
		'.top-avatar',
		'.save-recipe',
		'.add-meal',
		'.remove-meal',
		'.dialog-close',
		'.close-detail',
		'.use-first',
		'.restock-item',
		'.icon-button',
		'.primary',
		'.secondary',
		'.cream-button',
		'.text-button'
	];
	for (const selector of coarseSquareTargets) {
		const decls = mergedMediaDeclarations(appRules, '@media (pointer: coarse)', selector);
		const minW = decls.get('min-width') ?? decls.get('width');
		const minH = decls.get('min-height') ?? decls.get('height');
		assert.ok(
			parsePx(minW) >= 44,
			`Expected >= 44px width/min-width on "${selector}" under @media (pointer: coarse)`
		);
		assert.ok(
			parsePx(minH) >= 44,
			`Expected >= 44px height/min-height on "${selector}" under @media (pointer: coarse)`
		);
	}

	const coarsePageTargets = [
		'.pantry-edit-button',
		'.pantry-done-button',
		'.pantry-cancel-button',
		'.pantry-remove-button',
		'.use-first',
		'.restock-item',
		'.calendar-meal-actions .text-button',
		'.calendar-meal-actions .remove-meal'
	];
	for (const selector of coarsePageTargets) {
		const decls = mergedMediaDeclarations(
			combinedPageAndPantryRules,
			'@media (pointer: coarse)',
			selector
		);
		assert.ok(parsePx(decls.get('min-width')) >= 44, `Expected >= 44px min-width on "${selector}"`);
		assert.ok(
			parsePx(decls.get('min-height')) >= 44,
			`Expected >= 44px min-height on "${selector}"`
		);
	}

	const shoppingRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/ShoppingView.svelte', 'utf8'))
	);
	for (const selector of ['.shopping-scope-expand', '.shopping-scope-picker-toggle']) {
		const baseDecls = mergedMediaDeclarations(shoppingRules, null, selector);
		assert.equal(
			parsePx(baseDecls.get('min-height')),
			40,
			`Expected 40px fine-pointer min-height on "${selector}"`
		);
		const coarseDecls = mergedMediaDeclarations(
			shoppingRules,
			'@media (pointer: coarse)',
			selector
		);
		assert.ok(
			parsePx(coarseDecls.get('min-height')) >= 44,
			`Expected >= 44px coarse-pointer min-height on "${selector}"`
		);
	}
	for (const selector of ['.shopping-note-input', '.shopping-source-select']) {
		const baseDecls = mergedMediaDeclarations(shoppingRules, null, selector);
		assert.equal(
			baseDecls.get('font-size'),
			'13px',
			`Expected 13px fine-pointer font-size on "${selector}"`
		);
		const coarseDecls = mergedMediaDeclarations(
			shoppingRules,
			'@media (pointer: coarse)',
			selector
		);
		assert.equal(
			coarseDecls.get('font-size'),
			'16px',
			`Expected 16px coarse-pointer font-size on "${selector}"`
		);
		assert.ok(
			parsePx(coarseDecls.get('min-height')) >= 44,
			`Expected >= 44px coarse-pointer min-height on "${selector}"`
		);
	}
	for (const selector of ['.shopping-note-save', '.shopping-note-cancel', '.shopping-note-clear']) {
		const coarseDecls = mergedMediaDeclarations(
			shoppingRules,
			'@media (pointer: coarse)',
			selector
		);
		assert.ok(
			parsePx(coarseDecls.get('min-height')) >= 44,
			`Expected >= 44px coarse-pointer min-height on "${selector}"`
		);
	}

	// Ensure @media (pointer: coarse) appears after the last @media (max-width: 650px) rule in src/app.css
	let lastMaxWidth650Index = -1;
	let firstCoarseIndex = -1;
	appRules.forEach((rule, idx) => {
		if (rule.media === '@media (max-width: 650px)') lastMaxWidth650Index = idx;
		if (rule.media === '@media (pointer: coarse)' && firstCoarseIndex === -1)
			firstCoarseIndex = idx;
	});
	assert.ok(
		firstCoarseIndex > lastMaxWidth650Index,
		'Expected @media (pointer: coarse) rules to follow @media (max-width: 650px) blocks'
	);
});

test('.taste-note remains visible with 44x44px minimum across 651px to 900px', () => {
	const appRules = parseCssRules(readFileSync('src/app.css', 'utf8'));

	for (const rule of appRules) {
		if (!rule.selector.includes('.taste-note')) continue;
		assert.notEqual(
			rule.declarations.get('display'),
			'none',
			`Unexpected display: none on "${rule.selector}" in ${rule.media ?? 'base'}`
		);
	}

	const baseTasteNote = mergedMediaDeclarations(appRules, null, '.taste-note');
	assert.ok(parsePx(baseTasteNote.get('min-width')) >= 44);
	assert.ok(parsePx(baseTasteNote.get('min-height')) >= 44);

	const tabletTasteNote = mergedMediaDeclarations(
		appRules,
		'@media (max-width: 900px)',
		'.taste-note'
	);
	assert.notEqual(tabletTasteNote.get('display'), 'none');
	assert.ok(parsePx(tabletTasteNote.get('min-width')) >= 44);
	assert.ok(parsePx(tabletTasteNote.get('min-height')) >= 44);
});

test('short-height landscape collapses sidebar, hides inspiration banner, stacks calendar, and clamps detail photo', () => {
	const appCss = readFileSync('src/app.css', 'utf8');
	const appRules = parseCssRules(appCss);
	const editorRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8'))
	);
	const pageSource = readFileSync('src/routes/+page.svelte', 'utf8');

	const landscapeMedia = '@media (max-height: 500px) and (orientation: landscape)';
	const sidebar = mergedMediaDeclarations(appRules, landscapeMedia, '.sidebar');
	const sidebarOpen = mergedMediaDeclarations(appRules, landscapeMedia, '.sidebar.mobile-open');
	const mobileMenu = mergedMediaDeclarations(appRules, landscapeMedia, '.mobile-menu');
	const main = mergedMediaDeclarations(appRules, landscapeMedia, 'main');
	const banner = mergedMediaDeclarations(appRules, landscapeMedia, '.inspiration-banner');
	const calendarGrid = mergedMediaDeclarations(appRules, landscapeMedia, '.calendar-grid');
	const calendarDay = mergedMediaDeclarations(appRules, landscapeMedia, '.calendar-day');

	assert.equal(sidebar.get('visibility'), 'hidden');
	assert.equal(sidebar.get('transform'), 'translateX(-110%)');
	assert.equal(sidebarOpen.get('visibility'), 'visible');
	assert.equal(sidebarOpen.get('transform'), 'translateX(0)');
	assert.equal(mobileMenu.get('display'), 'flex');
	assert.equal(main.get('margin'), '0');
	assert.equal(main.get('width'), '100%');
	assert.equal(banner.get('display'), 'none');
	assert.equal(calendarGrid.get('display'), 'grid');
	assert.equal(calendarGrid.get('grid-template-columns'), 'minmax(0, 1fr)');
	assert.equal(calendarDay.get('grid-template-columns'), 'repeat(3, minmax(0, 1fr))');

	// Ensure short-height landscape calendar rules follow @media (min-width: 901px)
	const minWidth901Index = appRules.findIndex((rule) => rule.media === '@media (min-width: 901px)');
	const shortLandscapeCalendarIndex = appRules.findIndex(
		(rule) => rule.media === landscapeMedia && rule.selector === '.calendar-grid'
	);
	assert.ok(minWidth901Index !== -1 && shortLandscapeCalendarIndex > minWidth901Index);

	const shortMedia = '@media (max-height: 500px)';
	const pickerShortRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/SearchPicker.svelte', 'utf8'))
	);
	const shortPickerOptions = mergedMediaDeclarations(
		pickerShortRules,
		shortMedia,
		'.search-picker.compact .picker-options'
	);
	assert.equal(shortPickerOptions.get('max-height'), 'min(220px, 45dvh)');

	const shortDialog = mergedMediaDeclarations(appRules, shortMedia, '.flavor-dialog');
	const shortFooter = mergedMediaDeclarations(appRules, shortMedia, '.draft-footer');
	const shortPhoto = mergedMediaDeclarations(appRules, shortMedia, '.detail-photo');
	const shortBody = mergedMediaDeclarations(appRules, shortMedia, '.detail-body');
	const shortEditor = mergedMediaDeclarations(editorRules, shortMedia, '.recipe-editor-dialog');

	assert.equal(
		shortDialog.get('scroll-padding-bottom'),
		'calc(5.5rem + env(safe-area-inset-bottom) + var(--toast-clearance, 0px))'
	);
	assert.ok(shortDialog.get('padding')?.startsWith('24px 16px'));
	assert.equal(shortFooter.get('bottom'), '-20px');
	assert.equal(shortPhoto.get('height'), 'clamp(96px, 28dvh, 132px)');
	assert.equal(shortBody.get('padding'), '18px 20px');
	assert.equal(shortEditor.get('padding'), '20px 16px 20px');

	assert.match(
		pageSource,
		/window\.matchMedia\('\(max-width: 650px\), \(max-height: 500px\) and \(orientation: landscape\)'\)/
	);
});

test('portrait, household, and settings controls reach 44x44px minimums', () => {
	const appRules = parseCssRules(readFileSync('src/app.css', 'utf8'));
	const pageRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/routes/+page.svelte', 'utf8'))
	);
	const householdRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/HouseholdDialogs.svelte', 'utf8'))
	);
	const voiceRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/VoiceSettings.svelte', 'utf8'))
	);
	const aiRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/AIConnection.svelte', 'utf8'))
	);

	for (const selector of [
		'.brand',
		'.web-result .secondary',
		'.starter-note button',
		'.recipe-sort-control select',
		'.active-filter-chip',
		'.clear-facet-filters',
		'button.recipe-badge',
		'.recipe-card button.recipe-badge',
		'.cuisine-badge'
	]) {
		const base = mergedMediaDeclarations(appRules, null, selector);
		assert.ok(parsePx(base.get('min-width')) >= 44, `Expected >= 44px min-width on "${selector}"`);
		assert.ok(
			parsePx(base.get('min-height')) >= 44,
			`Expected >= 44px min-height on "${selector}"`
		);
	}

	const mobileStarterBtn = mergedMediaDeclarations(
		appRules,
		'@media (max-width: 650px)',
		'.starter-note button'
	);
	assert.ok(parsePx(mobileStarterBtn.get('min-width')) >= 44);
	assert.ok(parsePx(mobileStarterBtn.get('min-height')) >= 44);

	for (const selector of ['.member-remove', '.invite-row button']) {
		const decls = mergedMediaDeclarations(householdRules, null, selector);
		assert.ok(parsePx(decls.get('min-width')) >= 44, `Expected >= 44px min-width on "${selector}"`);
		assert.ok(
			parsePx(decls.get('min-height')) >= 44,
			`Expected >= 44px min-height on "${selector}"`
		);
	}

	for (const selector of [
		'.calendar-meal-actions .text-button',
		'.calendar-meal-actions .remove-meal',
		'.cooked-history-actions button'
	]) {
		const decls = mergedMediaDeclarations(pageRules, '@media (pointer: coarse)', selector);
		assert.ok(
			parsePx(decls.get('min-width')) >= 44,
			`Expected >= 44px coarse-pointer min-width on "${selector}"`
		);
		assert.ok(
			parsePx(decls.get('min-height')) >= 44,
			`Expected >= 44px coarse-pointer min-height on "${selector}"`
		);
	}

	for (const [name, rules] of [
		['VoiceSettings.svelte', voiceRules],
		['AIConnection.svelte', aiRules]
	] as const) {
		const linkDecls = mergedMediaDeclarations(rules, null, 'a');
		assert.equal(linkDecls.get('display'), 'inline-flex', `Expected inline-flex links in ${name}`);
		assert.ok(parsePx(linkDecls.get('min-width')) >= 44, `Expected >= 44px min-width in ${name}`);
		assert.ok(parsePx(linkDecls.get('min-height')) >= 44, `Expected >= 44px min-height in ${name}`);
	}

	const detailRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/lib/components/RecipeDetail.svelte', 'utf8'))
	);
	const coarseDetailTagInput = mergedMediaDeclarations(
		detailRules,
		'@media (pointer: coarse)',
		'.detail-tag-search-row input'
	);
	assert.equal(coarseDetailTagInput.get('font-size'), '16px');
	assert.ok(parsePx(coarseDetailTagInput.get('min-height')) >= 44);

	const batchPopover = mergedMediaDeclarations(appRules, null, '.batch-tag-popover');
	assert.equal(batchPopover.get('z-index'), '30');

	const batchPopoverClose = mergedMediaDeclarations(appRules, null, '.batch-tag-popover-close');
	assert.ok(parsePx(batchPopoverClose.get('min-width')) >= 44);
	assert.ok(parsePx(batchPopoverClose.get('min-height')) >= 44);

	const batchClearChanges = mergedMediaDeclarations(appRules, null, '.batch-clear-changes');
	assert.ok(parsePx(batchClearChanges.get('min-width')) >= 44);
	assert.ok(parsePx(batchClearChanges.get('min-height')) >= 44);
});

test('menus panel docks as mobile bottom sheet and enforces 44px/16px coarse-pointer targets', () => {
	const pageRules = parseCssRules(
		extractSvelteStyle(readFileSync('src/routes/+page.svelte', 'utf8'))
	);

	// Portrait bottom-sheet docking and clearance
	const portraitMenusPanel = mergedMediaDeclarations(
		pageRules,
		'@media (max-width: 650px)',
		'.menus-panel'
	);
	assert.equal(portraitMenusPanel.get('position'), 'fixed');
	assert.equal(portraitMenusPanel.get('bottom'), '0');
	assert.ok(portraitMenusPanel.get('padding')?.includes('var(--toast-clearance, 0px)'));
	const portraitMainClearance = mergedMediaDeclarations(
		pageRules,
		'@media (max-width: 650px)',
		':global(.main-content:has(.menus-panel))'
	);
	assert.ok(portraitMainClearance.get('padding-bottom')?.includes('var(--toast-clearance, 0px)'));

	// Narrow-viewport vertical stacking of saved menu rows
	const portraitSavedRow = mergedMediaDeclarations(
		pageRules,
		'@media (max-width: 650px)',
		'.menus-saved-row'
	);
	assert.equal(portraitSavedRow.get('flex-direction'), 'column');
	const portraitSavedInfo = mergedMediaDeclarations(
		pageRules,
		'@media (max-width: 650px)',
		'.menus-saved-info'
	);
	assert.equal(portraitSavedInfo.get('white-space'), 'normal');

	// Short-landscape bottom-sheet docking and clearance
	const landscapeMedia = '@media (max-height: 500px) and (orientation: landscape)';
	const landscapeMenusPanel = mergedMediaDeclarations(pageRules, landscapeMedia, '.menus-panel');
	assert.equal(landscapeMenusPanel.get('position'), 'fixed');
	assert.equal(landscapeMenusPanel.get('bottom'), '0');
	assert.ok(landscapeMenusPanel.get('padding')?.includes('var(--toast-clearance, 0px)'));
	const landscapeMainClearance = mergedMediaDeclarations(
		pageRules,
		landscapeMedia,
		':global(.main-content:has(.menus-panel))'
	);
	assert.ok(landscapeMainClearance.get('padding-bottom')?.includes('var(--toast-clearance, 0px)'));

	// Coarse-pointer 44px hit targets and 16px inputs
	const coarseIconBtn = mergedMediaDeclarations(
		pageRules,
		'@media (pointer: coarse)',
		'.menus-icon-btn'
	);
	assert.ok(parsePx(coarseIconBtn.get('width')) >= 44);
	assert.ok(parsePx(coarseIconBtn.get('height')) >= 44);
	assert.ok(parsePx(coarseIconBtn.get('min-width')) >= 44);
	assert.ok(parsePx(coarseIconBtn.get('min-height')) >= 44);

	for (const selector of [
		'.menus-apply-btn',
		':global(.menus-segmented button)',
		':global(.picker-mode-tabs button)',
		'.picker-menus-list .picker-menu-item'
	]) {
		const decls = mergedMediaDeclarations(pageRules, '@media (pointer: coarse)', selector);
		assert.ok(
			parsePx(decls.get('min-height')) >= 44,
			`Expected >= 44px coarse-pointer min-height on "${selector}"`
		);
	}

	for (const selector of [
		'.menus-save-controls input',
		'.menus-rename-form input',
		".menus-start-date-row input[type='date']"
	]) {
		const decls = mergedMediaDeclarations(pageRules, '@media (pointer: coarse)', selector);
		assert.ok(
			parsePx(decls.get('min-height')) >= 44,
			`Expected >= 44px coarse-pointer min-height on "${selector}"`
		);
		assert.equal(
			decls.get('font-size'),
			'16px',
			`Expected 16px coarse-pointer font-size on "${selector}"`
		);
	}
});

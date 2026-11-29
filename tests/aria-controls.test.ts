import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse, type AST } from 'svelte/compiler';
import { SCAN_PHOTO_ACCEPT } from '../src/lib/ai-continuation.ts';
import * as dataMod from '../src/lib/data.ts';
import type { SyncConflict } from '../src/lib/offline-sync.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import {
	accessibleName,
	accessibleText,
	assertUniqueIds,
	hasClass,
	parseHtml,
	queryAll,
	renderComponent,
	visibleText,
	type HtmlElement
} from './helpers/svelte-harness.ts';

function readRepoFile(relativePath: string): string {
	return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

function walkAst(node: unknown, visit: (entry: Record<string, any>) => void) {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) {
		for (const item of node) walkAst(item, visit);
		return;
	}
	const record = node as Record<string, any>;
	if (typeof record.type === 'string') visit(record);
	for (const value of Object.values(record)) {
		if (value && typeof value === 'object') walkAst(value, visit);
	}
}

test('ToggleButton and DisclosureButton compile without warnings and render ARIA state attributes via svelte/server', () => {
	const unpressedDoc = renderComponent('#lib/components/ToggleButton.svelte', {
		pressed: false,
		class: 'pill'
	}).doc;
	const unpressedBtn = queryAll(unpressedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(unpressedBtn.attrs.get('type'), 'button');
	assert.equal(unpressedBtn.attrs.get('aria-pressed'), 'false');
	assert.equal(unpressedBtn.attrs.has('aria-label'), false);
	assert.equal(unpressedBtn.attrs.get('class'), 'pill');

	const pressedDoc = renderComponent('#lib/components/ToggleButton.svelte', {
		pressed: true,
		label: 'Dark color mode',
		type: 'submit'
	}).doc;
	const pressedBtn = queryAll(pressedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(pressedBtn.attrs.get('type'), 'submit');
	assert.equal(pressedBtn.attrs.get('aria-pressed'), 'true');
	assert.equal(pressedBtn.attrs.get('aria-label'), 'Dark color mode');

	const collapsedDoc = renderComponent('#lib/components/DisclosureButton.svelte', {
		expanded: false
	}).doc;
	const collapsedBtn = queryAll(collapsedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(collapsedBtn.attrs.get('type'), 'button');
	assert.equal(collapsedBtn.attrs.get('aria-expanded'), 'false');
	assert.equal(collapsedBtn.attrs.has('aria-controls'), false);
	assert.equal(collapsedBtn.attrs.has('aria-label'), false);

	const expandedDoc = renderComponent('#lib/components/DisclosureButton.svelte', {
		expanded: true,
		controls: 'conflict-panel',
		label: 'Review changes'
	}).doc;
	const expandedBtn = queryAll(expandedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(expandedBtn.attrs.get('aria-expanded'), 'true');
	assert.equal(expandedBtn.attrs.get('aria-controls'), 'conflict-panel');
	assert.equal(expandedBtn.attrs.get('aria-label'), 'Review changes');
});

test('RecipeDetail renders ToggleButton cooking steps with invariant zero-padded names and preserves fadeMotion on both branches', () => {
	const detailSource = readRepoFile('src/lib/components/RecipeDetail.svelte');
	const detailAst: AST.Root = parse(detailSource, { modern: true });

	let stepsListNode: Record<string, any> | null = null;
	walkAst(detailAst.fragment, (node) => {
		if (
			node.type === 'RegularElement' &&
			node.name === 'ol' &&
			Array.isArray(node.attributes) &&
			node.attributes.some(
				(attr: any) =>
					attr.type === 'Attribute' &&
					attr.name === 'class' &&
					Array.isArray(attr.value) &&
					attr.value.some((chunk: any) => chunk.data === 'steps-list')
			)
		) {
			stepsListNode = node;
		}
	});
	assert.ok(stepsListNode, 'expected <ol class="steps-list"> in RecipeDetail.svelte');
	let stepIfNode: Record<string, any> | null = null;
	walkAst(stepsListNode, (node) => {
		if (node.type === 'IfBlock' && node.consequent && node.alternate) {
			stepIfNode = node;
		}
	});
	assert.ok(stepIfNode, 'expected {#if ...}{:else}{/if} inside .steps-list ToggleButton');
	const hasFadeMotion = (branch: unknown): boolean => {
		let found = false;
		walkAst(branch, (node) => {
			if (node.type === 'TransitionDirective' && node.name === 'fadeMotion') found = true;
		});
		return found;
	};
	assert.equal(hasFadeMotion((stepIfNode as Record<string, any>).consequent), true);
	assert.equal(hasFadeMotion((stepIfNode as Record<string, any>).alternate), true);

	const recipe: Recipe = {
		id: 'focaccia',
		title: 'Rosemary Focaccia',
		description: 'Crisp olive oil bread.',
		image: '/covers/focaccia.jpg',
		time: 45,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['Bread'],
		ingredients: [{ name: 'Flour', quantity: 500, unit: 'g' }],
		steps: Array.from({ length: 10 }, (_, idx) => `Perform step ${idx + 1}.`),
		nutrition: {
			calories: 310,
			fat: 9,
			saturatedFat: 1,
			sodium: 410,
			carbs: 49,
			fiber: 2,
			sugar: 1,
			protein: 8
		}
	};

	const baseProps = {
		recipe,
		close: () => {},
		save: () => {},
		shop: () => {},
		plan: () => {},
		rate: () => {},
		nutrition: () => {},
		edit: () => {},
		remove: () => {},
		toggleHidden: () => {},
		busy: false
	};

	const unpressedDoc = renderComponent('#lib/components/RecipeDetail.svelte', {
		...baseProps,
		completedSteps: []
	}).doc;
	const unpressedIds = assertUniqueIds(unpressedDoc);
	const unpressedList = queryAll(
		unpressedDoc,
		(el) => el.tag === 'ol' && hasClass(el, 'steps-list')
	)[0];
	assert.ok(unpressedList);
	const unpressedButtons = queryAll(unpressedList, (el) => el.tag === 'button');
	assert.equal(unpressedButtons.length, 10);

	const expectedNames = Array.from(
		{ length: 10 },
		(_, idx) => `Step ${String(idx + 1).padStart(2, '0')}`
	);
	assert.deepEqual(
		unpressedButtons.map((btn) => ({
			type: btn.attrs.get('type'),
			pressed: btn.attrs.get('aria-pressed'),
			visible: visibleText(btn),
			name: accessibleName(btn, unpressedIds)
		})),
		expectedNames.map((name, idx) => ({
			type: 'button',
			pressed: 'false',
			visible: String(idx + 1).padStart(2, '0'),
			name
		}))
	);

	const pressedDoc = renderComponent('#lib/components/RecipeDetail.svelte', {
		...baseProps,
		completedSteps: [0, 9]
	}).doc;
	const pressedIds = assertUniqueIds(pressedDoc);
	const pressedList = queryAll(
		pressedDoc,
		(el) => el.tag === 'ol' && hasClass(el, 'steps-list')
	)[0]!;
	const pressedButtons = queryAll(pressedList, (el) => el.tag === 'button');
	assert.equal(pressedButtons.length, 10);
	assert.equal(pressedButtons[0]!.attrs.get('aria-pressed'), 'true');
	assert.equal(hasClass(pressedButtons[0]!, 'done'), true);
	assert.equal(pressedButtons[1]!.attrs.get('aria-pressed'), 'false');
	assert.equal(pressedButtons[9]!.attrs.get('aria-pressed'), 'true');
	assert.deepEqual(
		pressedButtons.map((btn) => accessibleName(btn, pressedIds)),
		expectedNames
	);
});

test('SyncStatus renders DisclosureButton synchronized to reviewOpen without duplicate $effect gating', () => {
	const syncSource = readRepoFile('src/lib/components/SyncStatus.svelte');
	const syncAst: AST.Root = parse(syncSource, { modern: true });

	let effectCalls = 0;
	if (syncAst.instance) {
		walkAst(syncAst.instance, (node) => {
			if (
				node.type === 'CallExpression' &&
				node.callee?.type === 'Identifier' &&
				node.callee.name === '$effect'
			) {
				effectCalls += 1;
			}
		});
	}
	assert.equal(effectCalls, 0, 'SyncStatus should gate reviewOpen via $derived alone');

	const sampleConflict: SyncConflict = {
		path: 'kitchen.preferences.diet',
		local: 'Vegetarian',
		remote: 'Mediterranean'
	};
	const emptyKitchen = dataMod.createInitialState();

	const renderSync = (opts: { conflicts: SyncConflict[]; review: boolean }) =>
		renderComponent('#lib/components/SyncStatus.svelte', {
			kitchen: emptyKitchen,
			online: true,
			ready: true,
			pending: true,
			syncing: false,
			conflicts: opts.conflicts,
			review: opts.review,
			retry: () => {},
			resolve: () => {},
			exportPending: () => {}
		}).doc;

	// Collapsed state: aria-expanded="false", no aria-controls, no .sync-review
	const collapsedDoc = renderSync({ conflicts: [sampleConflict], review: false });
	const collapsedIds = assertUniqueIds(collapsedDoc);
	const collapsedBtn = queryAll(collapsedDoc, (el) => el.tag === 'button')[0];
	assert.ok(collapsedBtn);
	assert.equal(collapsedBtn.attrs.get('type'), 'button');
	assert.equal(collapsedBtn.attrs.get('aria-expanded'), 'false');
	assert.equal(collapsedBtn.attrs.has('aria-controls'), false);
	assert.equal(accessibleName(collapsedBtn, collapsedIds), 'Review changes');
	assert.equal(queryAll(collapsedDoc, (el) => hasClass(el, 'sync-review')).length, 0);

	// Expanded state: aria-expanded="true", aria-controls resolves to .sync-review id, invariant label
	const expandedDoc = renderSync({ conflicts: [sampleConflict], review: true });
	const expandedIds = assertUniqueIds(expandedDoc);
	const disclosureBtn = queryAll(expandedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(disclosureBtn.attrs.get('aria-expanded'), 'true');
	assert.equal(accessibleName(disclosureBtn, expandedIds), 'Review changes');
	const controlsId = disclosureBtn.attrs.get('aria-controls');
	assert.ok(controlsId, 'expanded DisclosureButton must set aria-controls');
	const reviewPanel = expandedIds.get(controlsId);
	assert.ok(reviewPanel, 'aria-controls target must exist in rendered DOM');
	assert.equal(hasClass(reviewPanel, 'sync-review'), true);

	// Empty conflicts with review=true: single reviewOpen $derived keeps .sync-review closed
	const resolvedDoc = renderSync({ conflicts: [], review: true });
	assertUniqueIds(resolvedDoc);
	assert.equal(queryAll(resolvedDoc, (el) => hasClass(el, 'sync-review')).length, 0);
});

test('extracted shell, filter toolbar, settings modal, and pantry components render unique ids, valid aria-labelledby groups, explicit pantry labels, and distinct dark-mode toggle names', () => {
	const themes = ['cerberus', 'nosh', 'rose', 'mint'];
	const noopIcon = (() => {}) as any;
	const navItems = [
		{ id: 'discover', name: 'Discover', icon: noopIcon },
		{ id: 'shopping', name: 'Shopping list', icon: noopIcon }
	];

	// 1. Shell + RecipeFilterToolbar + SettingsModal in light & dark mode
	for (const dark of [false, true]) {
		const preferences = {
			...structuredClone(dataMod.createInitialState().preferences),
			dark,
			theme: 'nosh'
		};
		const sidebarHtml = renderComponent('#lib/components/KitchenSidebar.svelte', {
			nav: navItems,
			page: 'discover',
			dark
		}).html;
		const topbarHtml = renderComponent('#lib/components/KitchenTopbar.svelte', {
			pageName: 'Discover',
			dark
		}).html;
		const toolbarHtml = renderComponent('#lib/components/RecipeFilterToolbar.svelte', {
			page: 'discover',
			showHiddenRecipes: dark
		}).html;
		const settingsHtml = renderComponent('#lib/components/SettingsModal.svelte', {
			themes,
			preferences
		}).html;

		const combinedDoc = parseHtml(`${sidebarHtml}${topbarHtml}${toolbarHtml}${settingsHtml}`);
		const settingsIds = assertUniqueIds(combinedDoc, `discover+settings dark=${dark}`);

		const filterGroup = queryAll(
			combinedDoc,
			(el) => el.attrs.get('role') === 'group' && el.attrs.get('aria-label') === 'Filter recipes'
		)[0];
		assert.ok(filterGroup, 'expected Filter recipes role="group"');
		const filterButtons = queryAll(filterGroup, (el) => el.tag === 'button');
		const hiddenBtn = filterButtons.find((btn) => btn.attrs.get('data-filter') === 'hidden');
		assert.ok(hiddenBtn, 'expected Hidden recipes ToggleButton');
		assert.equal(accessibleName(hiddenBtn, settingsIds), 'Hidden recipes');
		assert.equal(hiddenBtn.attrs.get('aria-pressed'), String(dark));

		const themeGroup = queryAll(
			combinedDoc,
			(el) => el.attrs.get('role') === 'group' && el.attrs.get('aria-label') === 'Color theme'
		)[0];
		assert.ok(themeGroup, 'expected Color theme role="group"');
		const themeButtons = queryAll(themeGroup, (el) => el.tag === 'button');
		assert.equal(themeButtons.length, 4);
		const noshBtn = themeButtons.find((btn) => accessibleName(btn, settingsIds) === 'nosh');
		assert.ok(noshBtn);
		assert.equal(noshBtn.attrs.get('aria-pressed'), 'true');

		const bottomNav = queryAll(combinedDoc, (el) => hasClass(el, 'bottom-nav'))[0]!;
		const topbarActions = queryAll(combinedDoc, (el) => hasClass(el, 'topbar-actions'))[0]!;
		const settingsSection = queryAll(combinedDoc, (el) => hasClass(el, 'settings-section'))[0]!;

		const sidebarDarkBtn = queryAll(
			bottomNav,
			(el) => el.tag === 'button' && el.attrs.has('aria-pressed')
		)[0]!;
		const topbarDarkBtn = queryAll(
			topbarActions,
			(el) => el.tag === 'button' && el.attrs.has('aria-pressed')
		)[0]!;
		const settingsDarkBtn = queryAll(
			settingsSection,
			(el) => el.tag === 'button' && el.attrs.has('aria-pressed') && hasClass(el, 'secondary')
		)[0]!;

		const darkControlNames = [sidebarDarkBtn, topbarDarkBtn, settingsDarkBtn].map((btn) =>
			accessibleName(btn, settingsIds)
		);
		assert.deepEqual(darkControlNames, ['Dark mode', 'Dark color mode', 'Dark appearance']);
		assert.equal(new Set(darkControlNames).size, 3, 'all three dark-mode names must be distinct');
		for (const btn of [sidebarDarkBtn, topbarDarkBtn, settingsDarkBtn]) {
			assert.equal(btn.attrs.get('aria-pressed'), String(dark));
		}

		const mobileMenuBtn = queryAll(
			combinedDoc,
			(el) => el.tag === 'button' && hasClass(el, 'mobile-menu')
		)[0];
		assert.ok(mobileMenuBtn, 'expected .mobile-menu button in KitchenTopbar');
		assert.equal(mobileMenuBtn.attrs.get('type'), 'button');
		assert.equal(mobileMenuBtn.attrs.get('aria-expanded'), 'false');
		assert.equal(mobileMenuBtn.attrs.get('aria-controls'), 'kitchen-sidebar');
		const sidebarEl = settingsIds.get('kitchen-sidebar');
		assert.ok(sidebarEl, 'expected #kitchen-sidebar target from KitchenSidebar MobileDrawer');
		assert.equal(sidebarEl.tag, 'aside');
	}

	const mobileHiddenDoc = parseHtml(
		`${
			renderComponent('#lib/components/KitchenSidebar.svelte', {
				nav: navItems,
				page: 'discover',
				mobileNav: false,
				mobileViewport: true,
				mobileDrawerOpen: false
			}).html
		}${
			renderComponent('#lib/components/KitchenTopbar.svelte', {
				pageName: 'Discover',
				mobileNav: false
			}).html
		}`
	);
	const mobileHiddenIds = assertUniqueIds(mobileHiddenDoc, 'mobile drawer closed');
	const closedMenuBtn = queryAll(
		mobileHiddenDoc,
		(el) => el.tag === 'button' && hasClass(el, 'mobile-menu')
	)[0]!;
	assert.equal(closedMenuBtn.attrs.get('aria-expanded'), 'false');
	const hiddenAside = mobileHiddenIds.get('kitchen-sidebar')!;
	assert.equal(hiddenAside.attrs.has('inert'), true);
	assert.equal(hiddenAside.attrs.has('role'), false);
	assert.equal(hiddenAside.attrs.has('aria-modal'), false);

	const mobileOpenDoc = parseHtml(
		`${
			renderComponent('#lib/components/KitchenSidebar.svelte', {
				nav: navItems,
				page: 'discover',
				mobileNav: true,
				mobileViewport: true,
				mobileDrawerOpen: true
			}).html
		}${
			renderComponent('#lib/components/KitchenTopbar.svelte', {
				pageName: 'Discover',
				mobileNav: true
			}).html
		}`
	);
	const mobileOpenIds = assertUniqueIds(mobileOpenDoc, 'mobile drawer open');
	const openMenuBtn = queryAll(
		mobileOpenDoc,
		(el) => el.tag === 'button' && hasClass(el, 'mobile-menu')
	)[0]!;
	assert.equal(openMenuBtn.attrs.get('aria-expanded'), 'true');
	const openAside = mobileOpenIds.get('kitchen-sidebar')!;
	assert.equal(openAside.attrs.has('inert'), false);
	assert.equal(openAside.attrs.get('role'), 'dialog');
	assert.equal(openAside.attrs.get('aria-modal'), 'true');
	assert.equal(openAside.attrs.get('aria-label'), 'Kitchen navigation');

	// 2. PantryView (read-only & inline editing) + ScanPhotoInput + ScanStatusBanner
	const soonDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
	const freshDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
	const samplePantry: AppState['pantry'] = [
		{
			id: 'olive oil#1',
			name: 'Olive oil',
			quantity: 2,
			unit: 'tbsp',
			category: 'Oils',
			expires: soonDate
		},
		{
			id: 'greek-yogurt',
			name: 'Greek yogurt',
			quantity: 500,
			unit: 'g',
			category: 'Dairy',
			expires: freshDate
		}
	];

	const scanInputDoc = renderComponent('#lib/components/ScanPhotoInput.svelte').doc;
	const fileInput = queryAll(scanInputDoc, (el) => el.tag === 'input')[0]!;
	assert.equal(fileInput.attrs.get('type'), 'file');
	assert.equal(fileInput.attrs.get('accept'), SCAN_PHOTO_ACCEPT);

	const pantryReadOnlyDoc = renderComponent('#lib/components/PantryView.svelte', {
		pantry: structuredClone(samplePantry),
		scanBusy: true
	}).doc;
	const readOnlyIds = assertUniqueIds(pantryReadOnlyDoc, 'PantryView read-only');
	assert.equal(
		queryAll(pantryReadOnlyDoc, (el) => hasClass(el, 'scan-status')).length,
		1,
		'expected ScanStatusBanner when scanBusy=true'
	);

	const expiryGroup = queryAll(
		pantryReadOnlyDoc,
		(el) =>
			hasClass(el, 'expiry-filters') &&
			el.attrs.get('role') === 'group' &&
			el.attrs.get('aria-label') === 'Filter pantry by expiry'
	)[0];
	assert.ok(expiryGroup, 'expected expiry-filters role="group"');
	const expiryButtons = queryAll(expiryGroup, (el) => el.tag === 'button');
	assert.deepEqual(
		expiryButtons.map((btn) => ({
			pressed: btn.attrs.get('aria-pressed'),
			name: accessibleName(btn, readOnlyIds)
		})),
		[
			{ pressed: 'true', name: 'All ingredients, 2 items' },
			{ pressed: 'false', name: 'Expiring soon, 1 item' },
			{ pressed: 'false', name: 'Expired, 0 items' }
		]
	);

	const categoryGroup = queryAll(
		pantryReadOnlyDoc,
		(el) =>
			hasClass(el, 'pantry-categories') &&
			el.attrs.get('role') === 'group' &&
			el.attrs.get('aria-label') === 'Filter pantry by category'
	)[0];
	assert.ok(categoryGroup, 'expected pantry-categories role="group"');
	assert.equal(
		Boolean(categoryGroup.parent && hasClass(categoryGroup.parent, 'filter-tabs-scroll')),
		true,
		'expected pantry-categories inside .filter-tabs-scroll wrapper'
	);
	const categoryButtons = queryAll(categoryGroup, (el) => el.tag === 'button');
	assert.deepEqual(
		categoryButtons.map((btn) => ({
			pressed: btn.attrs.get('aria-pressed'),
			name: accessibleName(btn, readOnlyIds)
		})),
		[
			{ pressed: 'true', name: 'All categories' },
			{ pressed: 'false', name: 'Dairy, 1 item' },
			{ pressed: 'false', name: 'Oils, 1 item' }
		]
	);

	const emptySearchBox = queryAll(pantryReadOnlyDoc, (el) => hasClass(el, 'pantry-search'))[0];
	assert.ok(emptySearchBox, 'expected .pantry-search container');
	assert.equal(hasClass(emptySearchBox, 'has-clear'), false);
	assert.equal(queryAll(emptySearchBox, (el) => hasClass(el, 'search-clear')).length, 0);

	const readOnlyActionGroups = queryAll(
		pantryReadOnlyDoc,
		(el) => hasClass(el, 'pantry-row-actions') && el.attrs.get('role') === 'group'
	);
	assert.equal(readOnlyActionGroups.length, 2);
	assert.deepEqual(readOnlyActionGroups.map((group) => accessibleName(group, readOnlyIds)).sort(), [
		'Greek yogurt',
		'Olive oil'
	]);

	// Inline edit open on Olive oil while Greek yogurt remains in read-only mode
	const pantryEditDoc = renderComponent('#lib/components/PantryView.svelte', {
		pantry: structuredClone(samplePantry),
		pantryQuery: 'olive',
		pantryDraft: {
			id: 'olive oil#1',
			name: 'Olive oil',
			quantity: 2,
			unit: 'tbsp',
			category: 'Oils',
			expires: soonDate
		}
	}).doc;
	const editIds = assertUniqueIds(pantryEditDoc, 'PantryView inline edit');

	const filledSearchBox = queryAll(pantryEditDoc, (el) => hasClass(el, 'pantry-search'))[0];
	assert.ok(filledSearchBox, 'expected .pantry-search container');
	assert.equal(hasClass(filledSearchBox, 'has-clear'), true);
	const clearSearchBtn = queryAll(filledSearchBox, (el) => hasClass(el, 'search-clear'))[0];
	assert.ok(clearSearchBtn, 'expected .search-clear button when pantryQuery is non-empty');
	assert.equal(clearSearchBtn.attrs.get('type'), 'button');
	assert.equal(accessibleName(clearSearchBtn, editIds), 'Clear search');

	const nameInput = queryAll(pantryEditDoc, (el) => hasClass(el, 'pantry-name-input'))[0];
	assert.ok(nameInput, 'expected .pantry-name-input inside .pantry-edit-form');
	assert.equal(nameInput.attrs.get('type'), 'text');
	assert.equal(nameInput.attrs.get('maxlength'), '200');
	const nameInputId = nameInput.attrs.get('id');
	assert.ok(nameInputId, 'expected id on .pantry-name-input');
	const nameLabels = queryAll(
		pantryEditDoc,
		(el) => el.tag === 'label' && el.attrs.get('for') === nameInputId
	);
	assert.equal(nameLabels.length, 1, 'expected one explicit <label for> for .pantry-name-input');
	assert.equal(accessibleText(nameLabels[0]!), 'Ingredient name for Olive oil');

	const editFieldsGroup = queryAll(
		pantryEditDoc,
		(el) => hasClass(el, 'pantry-edit-fields') && el.attrs.get('role') === 'group'
	)[0];
	assert.ok(editFieldsGroup, 'expected .pantry-edit-fields[role="group"]');
	assert.equal(accessibleName(editFieldsGroup, editIds), 'Olive oil');

	const editInputs = queryAll(editFieldsGroup, (el) => el.tag === 'input');
	assert.equal(editInputs.length, 4);

	const labelsByFor = new Map<string, HtmlElement[]>();
	for (const label of queryAll(pantryEditDoc, (el) => el.tag === 'label')) {
		const target = label.attrs.get('for');
		if (!target) continue;
		const list = labelsByFor.get(target) ?? [];
		list.push(label);
		labelsByFor.set(target, list);
	}

	const boundFields = editInputs.map((input) => {
		const inputId = input.attrs.get('id');
		assert.ok(inputId, 'each pantry edit input must have an id');
		const matchingLabels = labelsByFor.get(inputId) ?? [];
		assert.equal(matchingLabels.length, 1, `expected exactly one <label for="${inputId}">`);
		const label = matchingLabels[0]!;
		assert.equal(hasClass(label, 'pantry-field-label'), true);
		return {
			type: input.attrs.get('type'),
			visibleLabel: visibleText(label),
			accessibleLabel: accessibleText(label)
		};
	});

	assert.deepEqual(boundFields, [
		{ type: 'number', visibleLabel: 'Amount', accessibleLabel: 'Amount of Olive oil' },
		{ type: 'text', visibleLabel: 'Unit', accessibleLabel: 'Unit for Olive oil' },
		{ type: 'text', visibleLabel: 'Category', accessibleLabel: 'Category for Olive oil' },
		{ type: 'date', visibleLabel: 'Best before', accessibleLabel: 'Best before for Olive oil' }
	]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
	ACTION_LABELS,
	ADD_INGREDIENTS_LABEL,
	BASIL_CHAT_LABEL,
	CLOSE_DIALOG_LABEL,
	DICTATE_INGREDIENTS_LABEL,
	EDIT_RECIPE_PREFERENCES_LABEL,
	GENERATE_RECIPES_LABEL,
	GENERATING_RECIPES_LABEL,
	MY_HOUSEHOLD_LABEL,
	SCAN_INGREDIENTS_LABEL,
	SCANNING_INGREDIENTS_LABEL,
	accountControlCopy,
	generateRecipesLabel,
	scanIngredientsLabel
} from '../src/lib/action-labels.ts';
import { runOpenSettingsWorkflow } from '../src/lib/client-workflows.ts';
import * as dataMod from '../src/lib/data.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import type { Recipe, User } from '../src/lib/types.ts';
import {
	accessibleName,
	assertUniqueIds,
	compileInlineServerComponent,
	hasClass,
	parseHtml,
	queryAll,
	renderComponent,
	visibleText,
	type HtmlElement
} from './helpers/svelte-harness.ts';
import { render } from 'svelte/server';

function normalizeWords(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function assertLabelInName(doc: HtmlElement, idMap: Map<string, HtmlElement>) {
	for (const btn of queryAll(doc, (el) => el.tag === 'button')) {
		const visible = visibleText(btn);
		const name = accessibleName(btn, idMap);
		assert.notEqual(name, '', 'every button must have a non-empty accessible name');
		// WCAG 2.2 SC 2.5.3 applies to text labels (letters/digits, including single initials)
		// with punctuation ignored; pure mathematical/graphical symbols like "-" and "+" are exempt.
		const visibleNorm = normalizeWords(visible);
		if (!visibleNorm) continue;
		const nameNorm = normalizeWords(name);
		assert.equal(
			nameNorm.includes(visibleNorm),
			true,
			`WCAG 2.5.3 Label in Name violation (F96): accessibleName="${name}" must contain visible="${visible}"`
		);
	}
}

function assertStartsWithVisible(btn: HtmlElement, idMap: Map<string, HtmlElement>) {
	const visible = visibleText(btn);
	const name = accessibleName(btn, idMap);
	const visibleNorm = normalizeWords(visible);
	if (!visibleNorm) return;
	assert.equal(
		normalizeWords(name).startsWith(visibleNorm),
		true,
		`Expected accessibleName="${name}" to start with visible="${visible}" (G208/G211)`
	);
}

test('action-labels exports canonical labels and state helpers', () => {
	assert.deepEqual(ACTION_LABELS, {
		scanIngredients: 'Scan ingredients',
		scanningIngredients: 'Scanning ingredients…',
		dictateIngredients: 'Dictate ingredients',
		addIngredients: 'Add ingredients',
		generateRecipes: 'Generate recipes',
		generatingRecipes: 'Generating recipes…',
		editRecipePreferences: 'Edit recipe preferences',
		closeDialog: 'Close dialog',
		basilChat: 'Basil kitchen chat',
		myHousehold: 'My household'
	});

	assert.equal(scanIngredientsLabel(false), SCAN_INGREDIENTS_LABEL);
	assert.equal(scanIngredientsLabel(true), SCANNING_INGREDIENTS_LABEL);

	assert.equal(generateRecipesLabel(false), GENERATE_RECIPES_LABEL);
	assert.equal(generateRecipesLabel(true), GENERATING_RECIPES_LABEL);

	assert.deepEqual(accountControlCopy({ name: 'Chef' }), {
		initial: 'C',
		title: 'Chef',
		subtitle: 'Account settings',
		label: 'C Chef Account settings'
	});
	assert.deepEqual(accountControlCopy({ name: '  ada lovelace  ' }, true), {
		initial: 'A',
		title: 'ada lovelace',
		subtitle: 'Account settings',
		label: 'A ada lovelace Account settings'
	});
	assert.deepEqual(accountControlCopy({ name: '   ' }), {
		initial: 'A',
		title: 'Account',
		subtitle: 'Account settings',
		label: 'A Account Account settings'
	});
	assert.deepEqual(accountControlCopy(null, false), {
		initial: 'Y',
		title: 'Sign in',
		subtitle: 'Save your pantry and recipes',
		label: 'Y Sign in Save your pantry and recipes'
	});
	assert.deepEqual(accountControlCopy(undefined, true), {
		initial: 'Y',
		title: 'Managed by provider',
		subtitle: 'Organization access',
		label: 'Y Managed by provider Organization access'
	});
});

test('DialogCloseButton, RecipeDetail, RecipeEditor, ButlerChat, and RecipeImport expose canonical dialog and capture labels', () => {
	const closeDoc = renderComponent('#lib/components/DialogCloseButton.svelte', {
		class: 'custom-close',
		size: 22
	}).doc;
	const closeBtn = queryAll(closeDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(closeBtn.attrs.get('type'), 'button');
	assert.equal(hasClass(closeBtn, 'icon-button'), true);
	assert.equal(hasClass(closeBtn, 'custom-close'), true);
	assert.equal(accessibleName(closeBtn, assertUniqueIds(closeDoc)), CLOSE_DIALOG_LABEL);

	const dedupCloseDoc = renderComponent('#lib/components/DialogCloseButton.svelte', {
		class: 'icon-button dialog-close',
		label: 'Close settings',
		size: 21
	}).doc;
	const dedupCloseBtn = queryAll(dedupCloseDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(dedupCloseBtn.attrs.get('class'), 'icon-button dialog-close');
	assert.equal(accessibleName(dedupCloseBtn, assertUniqueIds(dedupCloseDoc)), 'Close settings');

	const sampleRecipe: Recipe = {
		id: 'herb-pasta',
		title: 'Herb Pasta',
		description: 'Quick lemon herb pasta.',
		image: '/covers/pasta.jpg',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['Pasta'],
		ingredients: [{ name: 'Pasta', quantity: 200, unit: 'g' }],
		steps: ['Boil pasta.', 'Toss with herbs.'],
		nutrition: {
			calories: 380,
			fat: 9,
			saturatedFat: 2,
			sodium: 300,
			carbs: 60,
			fiber: 3,
			sugar: 2,
			protein: 12
		}
	};

	const detailDoc = renderComponent('#lib/components/RecipeDetail.svelte', {
		recipe: sampleRecipe,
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
	}).doc;
	const detailIds = assertUniqueIds(detailDoc);
	const detailClose = queryAll(detailDoc, (el) => hasClass(el, 'close-detail'))[0];
	assert.ok(detailClose, 'expected .close-detail button in RecipeDetail');
	assert.equal(accessibleName(detailClose, detailIds), CLOSE_DIALOG_LABEL);
	assertLabelInName(detailDoc, detailIds);

	const editorDoc = renderComponent('#lib/components/RecipeEditor.svelte', {
		recipe: sampleRecipe,
		mode: 'edit',
		canUploadCover: true,
		cancel: () => {},
		save: () => {}
	}).doc;
	const editorIds = assertUniqueIds(editorDoc);
	const editorClose = queryAll(editorDoc, (el) => hasClass(el, 'dialog-close'))[0];
	assert.ok(editorClose, 'expected .dialog-close button in RecipeEditor');
	assert.equal(accessibleName(editorClose, editorIds), CLOSE_DIALOG_LABEL);
	assertLabelInName(editorDoc, editorIds);

	const butlerClosedDoc = renderComponent('#lib/components/ButlerChat.svelte', {
		kitchen: dataMod.createInitialState(),
		owner: 'guest',
		open: false,
		request: async () => null,
		apply: () => ''
	}).doc;
	const butlerClosedIds = assertUniqueIds(butlerClosedDoc);
	const closedLauncher = queryAll(butlerClosedDoc, (el) => hasClass(el, 'butler-launcher'))[0]!;
	assert.equal(closedLauncher.attrs.get('type'), 'button');
	assert.equal(closedLauncher.attrs.get('aria-expanded'), 'false');
	assert.equal(closedLauncher.attrs.has('aria-controls'), false);
	assert.equal(closedLauncher.attrs.get('title'), BASIL_CHAT_LABEL);
	assert.equal(accessibleName(closedLauncher, butlerClosedIds), BASIL_CHAT_LABEL);
	assertLabelInName(butlerClosedDoc, butlerClosedIds);

	const butlerOpenDoc = renderComponent('#lib/components/ButlerChat.svelte', {
		kitchen: dataMod.createInitialState(),
		owner: 'guest',
		open: true,
		request: async () => null,
		apply: () => ''
	}).doc;
	const butlerOpenIds = assertUniqueIds(butlerOpenDoc);
	const openLauncher = queryAll(butlerOpenDoc, (el) => hasClass(el, 'butler-launcher'))[0]!;
	assert.equal(openLauncher.attrs.get('aria-expanded'), 'true');
	assert.equal(openLauncher.attrs.get('aria-controls'), 'butler-panel');
	assert.equal(accessibleName(openLauncher, butlerOpenIds), BASIL_CHAT_LABEL);
	const butlerPanel = butlerOpenIds.get('butler-panel');
	assert.ok(butlerPanel, 'expected #butler-panel when open');
	const butlerHeader = queryAll(butlerPanel, (el) => el.tag === 'header')[0]!;
	const butlerPauseBtns = queryAll(
		butlerHeader,
		(el) => el.tag === 'button' && accessibleName(el, butlerOpenIds) === 'Pause animations'
	);
	assert.equal(butlerPauseBtns.length, 1, 'expected Pause animations ToggleButton in header');
	assert.equal(butlerPauseBtns[0]!.attrs.get('type'), 'button');
	assert.equal(butlerPauseBtns[0]!.attrs.get('aria-pressed'), 'false');
	const butlerCloseBtns = queryAll(
		butlerHeader,
		(el) => el.tag === 'button' && accessibleName(el, butlerOpenIds) === CLOSE_DIALOG_LABEL
	);
	assert.equal(butlerCloseBtns.length, 1, 'expected Close dialog button in #butler-panel header');
	assertLabelInName(butlerOpenDoc, butlerOpenIds);

	const importDoc = renderComponent('#lib/components/RecipeImport.svelte', {
		session: importSessionMod.emptyImportSession(),
		capture: async () => null,
		save: () => {},
		dictate: () => {},
		voiceBusy: false
	}).doc;
	const importIds = assertUniqueIds(importDoc);
	const importBtnNames = queryAll(importDoc, (el) => el.tag === 'button').map((btn) =>
		accessibleName(btn, importIds)
	);
	assert.equal(importBtnNames.includes('Add photo'), true, 'RecipeImport keeps Add photo');
	assert.equal(importBtnNames.includes('Use voice'), true, 'RecipeImport keeps Use voice');
	assertLabelInName(importDoc, importIds);
});

test('route entry and extracted screen/modal components centralize action labels, avatar Settings routing, household topbar button, and WCAG 2.5.3 Label in Name', async () => {
	// 1. Default route SSR (Discover view + sidebar + topbar + ScanPhotoInput) in local & managed auth
	const discoverRoute = renderComponent('src/routes/+page.svelte', {
		data: { authMode: 'local', loginUrl: null, logoutUrl: null }
	}).doc;
	const discoverIds = assertUniqueIds(discoverRoute, 'Discover route SSR');
	assertLabelInName(discoverRoute, discoverIds);

	const routeImageInput = queryAll(
		discoverRoute,
		(el) => el.tag === 'input' && el.attrs.get('type') === 'file' && hasClass(el, 'visually-hidden')
	)[0];
	assert.ok(routeImageInput, 'expected visually-hidden file input for pantry scan');
	assert.equal(accessibleName(routeImageInput, discoverIds), SCAN_INGREDIENTS_LABEL);

	const bottomNav = queryAll(discoverRoute, (el) => hasClass(el, 'bottom-nav'))[0]!;
	const sidebarDark = queryAll(
		bottomNav,
		(el) => el.tag === 'button' && el.attrs.has('aria-pressed')
	)[0]!;
	assert.equal(accessibleName(sidebarDark, discoverIds), 'Dark mode');

	const topbarActions = queryAll(discoverRoute, (el) => hasClass(el, 'topbar-actions'))[0]!;
	const topbarBtns = queryAll(topbarActions, (el) => el.tag === 'button');
	assert.equal(topbarBtns.length, 3, 'expected 3 buttons in .topbar-actions');
	assert.equal(accessibleName(topbarBtns[0]!, discoverIds), 'Dark color mode');
	assert.equal(accessibleName(topbarBtns[1]!, discoverIds), MY_HOUSEHOLD_LABEL);
	assert.equal(hasClass(topbarBtns[2]!, 'top-avatar'), true);

	const profileBtn = queryAll(discoverRoute, (el) => hasClass(el, 'profile-button'))[0]!;
	assertStartsWithVisible(profileBtn, discoverIds);
	assertStartsWithVisible(topbarBtns[2]!, discoverIds);
	assert.equal(
		accessibleName(profileBtn, discoverIds),
		accessibleName(topbarBtns[2]!, discoverIds),
		'guest .profile-button and .top-avatar must announce identical names'
	);
	assert.equal(accessibleName(profileBtn, discoverIds), 'Y Sign in Save your pantry and recipes');

	const discoverBtnNames = queryAll(discoverRoute, (el) => el.tag === 'button').map((btn) =>
		accessibleName(btn, discoverIds)
	);
	assert.equal(discoverBtnNames.includes(SCAN_INGREDIENTS_LABEL), true);
	assert.equal(discoverBtnNames.includes(DICTATE_INGREDIENTS_LABEL), true);
	assert.equal(discoverBtnNames.includes(ADD_INGREDIENTS_LABEL), true);
	assert.equal(discoverBtnNames.includes(GENERATE_RECIPES_LABEL), true);
	assert.equal(discoverBtnNames.includes(EDIT_RECIPE_PREFERENCES_LABEL), true);
	assert.ok(
		queryAll(discoverRoute, (el) => hasClass(el, 'save-recipe')).length > 0,
		'expected .save-recipe buttons preserved on Discover'
	);

	// Managed auth signed-out avatar parity on full route SSR
	const managedRoute = renderComponent('src/routes/+page.svelte', {
		data: { authMode: 'oidc', loginUrl: '/auth/login', logoutUrl: '/auth/logout' }
	}).doc;
	const managedIds = assertUniqueIds(managedRoute, 'Managed route SSR');
	assertLabelInName(managedRoute, managedIds);
	const managedProfile = queryAll(managedRoute, (el) => hasClass(el, 'profile-button'))[0]!;
	const managedAvatar = queryAll(managedRoute, (el) => hasClass(el, 'top-avatar'))[0]!;
	assert.equal(
		accessibleName(managedProfile, managedIds),
		'Y Managed by provider Organization access'
	);
	assert.equal(
		accessibleName(managedAvatar, managedIds),
		'Y Managed by provider Organization access'
	);

	// 2. PantryView, ShoppingView, and ScanPhotoInput across idle & busy states
	for (const busy of [false, true]) {
		const scanInputDoc = renderComponent('#lib/components/ScanPhotoInput.svelte', {
			scanBusy: busy
		}).doc;
		const scanInputIds = assertUniqueIds(scanInputDoc);
		const fileInput = queryAll(scanInputDoc, (el) => el.tag === 'input')[0]!;
		assert.equal(
			accessibleName(fileInput, scanInputIds),
			busy ? SCANNING_INGREDIENTS_LABEL : SCAN_INGREDIENTS_LABEL
		);

		const pantryDoc = renderComponent('#lib/components/PantryView.svelte', {
			pantry: structuredClone(dataMod.createInitialState().pantry),
			scanBusy: busy
		}).doc;
		const pantryIds = assertUniqueIds(pantryDoc, `PantryView busy=${busy}`);
		assertLabelInName(pantryDoc, pantryIds);
		const pantryBtnNames = queryAll(pantryDoc, (el) => el.tag === 'button').map((btn) =>
			accessibleName(btn, pantryIds)
		);
		assert.equal(
			pantryBtnNames.includes(busy ? SCANNING_INGREDIENTS_LABEL : SCAN_INGREDIENTS_LABEL),
			true
		);
		assert.equal(pantryBtnNames.includes(DICTATE_INGREDIENTS_LABEL), true);
		assert.equal(pantryBtnNames.includes(ADD_INGREDIENTS_LABEL), true);
	}

	const shoppingDoc = renderComponent('#lib/components/ShoppingView.svelte', {
		shopping: structuredClone(dataMod.createInitialState().shopping)
	}).doc;
	const shoppingIds = assertUniqueIds(shoppingDoc, 'ShoppingView');
	assertLabelInName(shoppingDoc, shoppingIds);
	const shoppingBtnNames = queryAll(shoppingDoc, (el) => el.tag === 'button').map((btn) =>
		accessibleName(btn, shoppingIds)
	);
	assert.equal(shoppingBtnNames.includes('Dictate shopping items'), true);

	// Helper to render modal contents inside ModalDialog just like +page.svelte
	const DialogModalHarness = compileInlineServerComponent(
		`<script lang="ts">
			import ModalDialog from '#lib/components/ModalDialog.svelte';
			import PantryAddModal from '#lib/components/PantryAddModal.svelte';
			import RecipeDiscoveryModals from '#lib/components/RecipeDiscoveryModals.svelte';
			import SettingsModal from '#lib/components/SettingsModal.svelte';

			let {
				modal,
				scanBusy = false,
				busy = false,
				stagedScanFile = null,
				user = null,
				preferences
			} = $props();
		</script>
		<ModalDialog label="Kitchen dialog" onclose={() => {}}>
			{#if modal === 'pantry'}
				<PantryAddModal {scanBusy} {busy} {stagedScanFile} />
			{:else if modal === 'generate' || modal === 'taste'}
				<RecipeDiscoveryModals {modal} {preferences} {busy} />
			{:else if modal === 'settings'}
				<SettingsModal themes={['nosh', 'rose']} {preferences} {user} />
			{/if}
		</ModalDialog>`,
		'ActionLabelsDialogHarness.svelte'
	).component;

	const renderModal = (props: Record<string, unknown>) => {
		const html = render(DialogModalHarness, { props }).body;
		const doc = parseHtml(html);
		return { doc, idMap: assertUniqueIds(doc, `Modal ${String(props.modal)}`) };
	};

	// 3. Pantry modal idle, stagedScanFile, and busy states
	for (const busy of [false, true]) {
		const { doc, idMap } = renderModal({
			modal: 'pantry',
			scanBusy: busy,
			stagedScanFile: { name: 'fridge.jpg' } as File,
			preferences: structuredClone(dataMod.createInitialState().preferences)
		});
		assertLabelInName(doc, idMap);
		const dialog = queryAll(doc, (el) => hasClass(el, 'flavor-dialog'))[0]!;
		const dialogBtns = queryAll(dialog, (el) => el.tag === 'button');
		const dialogBtnNames = dialogBtns.map((btn) => accessibleName(btn, idMap));

		assert.equal(dialogBtnNames[0], CLOSE_DIALOG_LABEL);
		assert.equal(dialogBtnNames.includes(DICTATE_INGREDIENTS_LABEL), true);
		assert.equal(dialogBtnNames.includes(ADD_INGREDIENTS_LABEL), true);
		const expectedScan = busy ? SCANNING_INGREDIENTS_LABEL : SCAN_INGREDIENTS_LABEL;
		const scanMatches = dialogBtns.filter((btn) => accessibleName(btn, idMap) === expectedScan);
		assert.equal(
			scanMatches.length,
			2,
			'both photo picker button and .staged-scan submit button must use canonical scan label'
		);
		for (const btn of dialogBtns) assertStartsWithVisible(btn, idMap);
	}

	// 4. Generate modal idle and busy states
	for (const busy of [false, true]) {
		const { doc, idMap } = renderModal({
			modal: 'generate',
			busy,
			preferences: structuredClone(dataMod.createInitialState().preferences)
		});
		assertLabelInName(doc, idMap);
		const dialog = queryAll(doc, (el) => hasClass(el, 'flavor-dialog'))[0]!;
		const dialogBtnNames = queryAll(dialog, (el) => el.tag === 'button').map((btn) =>
			accessibleName(btn, idMap)
		);
		assert.equal(dialogBtnNames[0], CLOSE_DIALOG_LABEL);
		assert.equal(
			dialogBtnNames.includes(busy ? GENERATING_RECIPES_LABEL : GENERATE_RECIPES_LABEL),
			true
		);
	}

	// 5. Settings and Taste modals + signed-in avatar routing to Settings
	const chefUser: User = {
		id: 'u1',
		name: 'Chef',
		email: 'chef@example.com',
		householdId: 'h1'
	};
	const noopIcon = (() => {}) as any;
	const shellDoc = parseHtml(
		`${
			renderComponent('#lib/components/KitchenSidebar.svelte', {
				nav: [{ id: 'discover', name: 'Discover', icon: noopIcon }],
				page: 'discover',
				user: chefUser
			}).html
		}${
			renderComponent('#lib/components/KitchenTopbar.svelte', {
				pageName: 'Discover',
				user: chefUser
			}).html
		}`
	);
	const shellIds = assertUniqueIds(shellDoc, 'Signed-in shell');
	assertLabelInName(shellDoc, shellIds);
	const signedInProfile = queryAll(shellDoc, (el) => hasClass(el, 'profile-button'))[0]!;
	const signedInAvatar = queryAll(shellDoc, (el) => hasClass(el, 'top-avatar'))[0]!;
	assertStartsWithVisible(signedInProfile, shellIds);
	assertStartsWithVisible(signedInAvatar, shellIds);
	assert.equal(accessibleName(signedInProfile, shellIds), 'C Chef Account settings');
	assert.equal(accessibleName(signedInAvatar, shellIds), 'C Chef Account settings');

	for (const modalName of ['settings', 'taste'] as const) {
		const { doc, idMap } = renderModal({
			modal: modalName,
			user: chefUser,
			preferences: structuredClone(dataMod.createInitialState().preferences)
		});
		assertLabelInName(doc, idMap);
		const dialog = queryAll(doc, (el) => hasClass(el, 'flavor-dialog'))[0]!;
		const dialogBtnNames = queryAll(dialog, (el) => el.tag === 'button').map((btn) =>
			accessibleName(btn, idMap)
		);
		assert.equal(dialogBtnNames[0], CLOSE_DIALOG_LABEL);
		assert.equal(dialogBtnNames.includes(EDIT_RECIPE_PREFERENCES_LABEL), true);
	}

	let catalogLoaded = false;
	let focusedHeading = false;
	await runOpenSettingsWorkflow({
		initialUserId: chefUser.id,
		getCurrentUserId: () => chefUser.id,
		refreshAuth: async () => ({ stateLoaded: false }),
		loadConnectionsAndCatalog: async () => {
			catalogLoaded = true;
		},
		onReadyToFocus: async () => {
			focusedHeading = true;
		},
		onError: (err) => {
			throw err;
		}
	});
	assert.equal(catalogLoaded, true, 'openSettings() loads connections and model catalog');
	assert.equal(focusedHeading, true, 'openSettings() invokes onReadyToFocus for signed-in user');
});

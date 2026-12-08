import assert from 'node:assert/strict';
import test from 'node:test';
import * as svelte from 'svelte';
import { render } from 'svelte/server';
import {
	createLabelDisambiguator,
	disambiguateLabels,
	normalizeLabelPart,
	prefixSafeLabel,
	prepareShoppingCheckLabels,
	resolveShoppingCheckLabels,
	shoppingCheckLabels,
	shoppingNoteLabels,
	shoppingRowLabels,
	shoppingStaticRowLabels,
	startsWithVisibleLabel
} from '../src/lib/aria-labels.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { emptyImportSession } from '../src/lib/import-session.ts';
import type { PantryDraft, ShoppingFilter } from '../src/lib/kitchen-workflows.ts';
import type { ShoppingDraftWithId } from '../src/lib/list-editors.ts';
import {
	DRAFT_ADD_INGREDIENT_LABEL,
	DRAFT_ADD_INGREDIENT_ROW_LABEL,
	DRAFT_ADD_STEP_LABEL,
	DRAFT_ADD_STEP_ROW_LABEL
} from '../src/lib/recipe-draft.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import {
	accessibleName,
	buildIdMap,
	hasAncestorClass,
	hasClass,
	parseHtml,
	queryAll,
	visibleText,
	type HtmlElement
} from './helpers/html-aria.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	noopComponentModule,
	readRepoFile,
	svelteClient,
	type ServerComponent
} from './helpers/svelte-vm-registry.ts';

function assertButtonsUniqueAndPrefixSafe(
	scope: HtmlElement,
	idMap: Map<string, HtmlElement>,
	context: string,
	options: { excludeAncestorClasses?: string[] } = {}
): string[] {
	const excluded = options.excludeAncestorClasses ?? [];
	const buttons = queryAll(
		scope,
		(el) =>
			el.tag === 'button' &&
			el.attrs.get('aria-hidden') !== 'true' &&
			!excluded.some((cls) => hasAncestorClass(el, cls))
	);
	const seen = new Map<string, number>();
	const names: string[] = [];
	for (const btn of buttons) {
		const name = accessibleName(btn, idMap);
		assert.notEqual(name, '', `expected non-empty accessible name on button in ${context}`);
		const vis = visibleText(btn, { skipAriaHidden: true });
		if (vis) {
			if (btn.attrs.has('aria-label')) {
				assert.equal(
					startsWithVisibleLabel(name, vis),
					true,
					`Technique G208 / WCAG 2.5.3 violation in ${context}: aria-label "${name}" does not start with visible text "${vis}"`
				);
			} else {
				const stripPunct = (s: string) =>
					s
						.replace(/[,:;·]/g, ' ')
						.replace(/\s+/g, ' ')
						.trim();
				assert.equal(
					startsWithVisibleLabel(stripPunct(name), stripPunct(vis)),
					true,
					`WCAG 2.5.3 violation in ${context}: accessible name "${name}" does not start with visible text "${vis}"`
				);
			}
		}
		seen.set(name, (seen.get(name) ?? 0) + 1);
		names.push(name);
	}
	const duplicates = [...seen.entries()].filter(([, count]) => count > 1);
	assert.deepEqual(
		duplicates,
		[],
		`expected zero duplicate button accessible names in ${context}, found: ${JSON.stringify(duplicates)}`
	);
	return names;
}

function compileServerComponent(source: string, filename: string): string {
	return compileSvelteServer(source, filename);
}

function loadServerComponent(
	serverJs: string,
	modMap: Record<string, unknown>,
	extraGlobals: Record<string, unknown> = {}
): ServerComponent {
	return loadSvelteServerComponent(
		serverJs,
		modMap,
		{
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			encodeURIComponent,
			decodeURIComponent,
			setTimeout,
			clearTimeout,
			structuredClone,
			...extraGlobals
		},
		'aria-labels SSR'
	);
}

const primitiveModMap: Record<string, unknown> = createPageModulePreset(
	{ svelte },
	{ mode: 'server' }
);

const DialogCloseButtonServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/DialogCloseButton.svelte'),
		'src/lib/components/DialogCloseButton.svelte'
	),
	primitiveModMap
);
primitiveModMap['#lib/components/DialogCloseButton.svelte'] =
	componentModule(DialogCloseButtonServer);

const ToggleButtonServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/ToggleButton.svelte'),
		'src/lib/components/ToggleButton.svelte'
	),
	primitiveModMap
);

const DisclosureButtonServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/DisclosureButton.svelte'),
		'src/lib/components/DisclosureButton.svelte'
	),
	primitiveModMap
);

const FormFieldServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/FormField.svelte'),
		'src/lib/components/FormField.svelte'
	),
	primitiveModMap
);

const ModalDialogServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/ModalDialog.svelte'),
		'src/lib/components/ModalDialog.svelte'
	),
	primitiveModMap
);

const MobileDrawerServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/MobileDrawer.svelte'),
		'src/lib/components/MobileDrawer.svelte'
	),
	primitiveModMap
);

const dialogChildModMap: Record<string, unknown> = {
	...primitiveModMap,
	'./FormField.svelte': componentModule(FormFieldServer),
	'#lib/components/FormField.svelte': componentModule(FormFieldServer)
};

const AccountDialogsServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/AccountDialogs.svelte'),
		'src/lib/components/AccountDialogs.svelte'
	),
	dialogChildModMap
);

const HouseholdDialogsServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/HouseholdDialogs.svelte'),
		'src/lib/components/HouseholdDialogs.svelte'
	),
	dialogChildModMap
);

const baseModMap: Record<string, unknown> = {
	...primitiveModMap,
	'./FormField.svelte': componentModule(FormFieldServer),
	'./ModalDialog.svelte': componentModule(ModalDialogServer),
	'./MobileDrawer.svelte': componentModule(MobileDrawerServer),
	'./StatusRegion.svelte': noopComponentModule,
	'#lib/components/FormField.svelte': componentModule(FormFieldServer),
	'#lib/components/ModalDialog.svelte': componentModule(ModalDialogServer),
	'#lib/components/MobileDrawer.svelte': componentModule(MobileDrawerServer),
	'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer),
	'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer),
	'#lib/components/AccountDialogs.svelte': componentModule(AccountDialogsServer),
	'#lib/components/HouseholdDialogs.svelte': componentModule(HouseholdDialogsServer)
};

test('prefixSafeLabel, startsWithVisibleLabel, and createLabelDisambiguator enforce WCAG 2.4.6 & 2.5.3', () => {
	assert.equal(normalizeLabelPart('  Rate   recipe \n '), 'Rate recipe');
	assert.equal(normalizeLabelPart(undefined), '');
	assert.equal(normalizeLabelPart(null), '');

	assert.equal(prefixSafeLabel('Save recipe', 'Lemon Herb Pasta'), 'Save recipe Lemon Herb Pasta');
	assert.equal(prefixSafeLabel('Unsave recipe', '  Shakshuka  '), 'Unsave recipe Shakshuka');
	assert.equal(
		prefixSafeLabel('Use first', 'Spinach', 'expires 2026-12-01'),
		'Use first Spinach, expires 2026-12-01'
	);
	assert.equal(
		prefixSafeLabel('Rate recipe', 'Weeknight Chili', 'Sat, Nov 28', ''),
		'Rate recipe Weeknight Chili, Sat, Nov 28'
	);
	assert.equal(
		prefixSafeLabel('Clear sample data', 'across the kitchen'),
		'Clear sample data across the kitchen'
	);
	assert.equal(
		startsWithVisibleLabel('Clear sample data across the kitchen', 'Clear sample data'),
		true
	);
	assert.equal(prefixSafeLabel('Import recipe', ''), 'Import recipe');
	assert.throws(() => prefixSafeLabel('   ', 'Target'), /non-empty visiblePrefix/);

	// Technique G208 vs Failure F96 checks
	assert.equal(startsWithVisibleLabel('Rate recipe Chili, Nov 28', 'Rate recipe'), true);
	assert.equal(startsWithVisibleLabel('Rate Chili, Nov 28', 'Rate recipe'), false);
	assert.equal(startsWithVisibleLabel('Import recipe Ramen', 'Import recipe'), true);
	assert.equal(startsWithVisibleLabel('Import Ramen', 'Import recipe'), false);
	assert.equal(startsWithVisibleLabel('Add ingredient', 'Add'), true);
	assert.equal(startsWithVisibleLabel('Added ingredient', 'Add'), false);
	assert.equal(startsWithVisibleLabel('Add ingredient row', 'Add ingredient'), true);

	// Shared recipe-draft constants
	assert.equal(DRAFT_ADD_INGREDIENT_LABEL, 'Add ingredient');
	assert.equal(DRAFT_ADD_STEP_LABEL, 'Add step');
	assert.equal(DRAFT_ADD_INGREDIENT_ROW_LABEL, 'Add ingredient row');
	assert.equal(DRAFT_ADD_STEP_ROW_LABEL, 'Add step row');

	// Ordinal collision disambiguation matching ButlerChat.svelte
	assert.deepEqual(
		disambiguateLabels([
			'Revoke invitation, expires Dec 5',
			'Revoke invitation, expires Dec 5',
			'Revoke invitation, expires Dec 6',
			'Revoke invitation, expires Dec 5'
		]),
		[
			'Revoke invitation, expires Dec 5',
			'Revoke invitation, expires Dec 5 (2)',
			'Revoke invitation, expires Dec 6',
			'Revoke invitation, expires Dec 5 (3)'
		]
	);

	// Pre-existing literal "(2)" does not collide with generated ordinals
	const disambiguate = createLabelDisambiguator();
	assert.equal(disambiguate('Edit Spinach (2)'), 'Edit Spinach (2)');
	assert.equal(disambiguate('Edit Spinach'), 'Edit Spinach');
	assert.equal(disambiguate('Edit Spinach'), 'Edit Spinach (3)');
});

test('shoppingRowLabels disambiguates multi-scope rows, ordinals, checked state, blank names, unitless quantities, and edit mode', () => {
	const multiScope = shoppingRowLabels([
		{ id: 'wk', name: 'Spinach', source: 'Meal plan', quantity: '2', unit: 'cup', checked: false },
		{ id: 'rng', name: 'Spinach', source: 'Meal plan', quantity: '2', unit: 'cup', checked: false },
		{ id: 'rec', name: 'Spinach', source: 'Recipe', quantity: '150', unit: 'g', checked: true },
		{ id: 'man', name: 'Spinach', source: 'Added by you', quantity: '3', unit: '', checked: false },
		{ id: 'blank', name: '   ', source: 'Added by you', quantity: '1 ', unit: '', checked: false }
	]);

	assert.deepEqual(multiScope.get('wk'), {
		group: 'Spinach, Meal plan, 2 cup',
		check: 'Mark Spinach purchased, Meal plan, 2 cup',
		toggle: 'Spinach, Meal plan, 2 cup',
		edit: 'Edit Spinach, Meal plan, 2 cup',
		remove: 'Remove Spinach, Meal plan, 2 cup',
		editName: 'Item name for Spinach, Meal plan, 2 cup',
		editQuantity: 'Quantity of Spinach, Meal plan, 2 cup',
		editUnit: 'Unit for Spinach, Meal plan, 2 cup'
	});

	assert.deepEqual(multiScope.get('rng'), {
		group: 'Spinach, Meal plan, 2 cup (2)',
		check: 'Mark Spinach purchased, Meal plan, 2 cup (2)',
		toggle: 'Spinach, Meal plan, 2 cup (2)',
		edit: 'Edit Spinach, Meal plan, 2 cup (2)',
		remove: 'Remove Spinach, Meal plan, 2 cup (2)',
		editName: 'Item name for Spinach, Meal plan, 2 cup (2)',
		editQuantity: 'Quantity of Spinach, Meal plan, 2 cup (2)',
		editUnit: 'Unit for Spinach, Meal plan, 2 cup (2)'
	});

	assert.deepEqual(multiScope.get('rec'), {
		group: 'Spinach, Recipe, 150 g',
		check: 'Mark Spinach needed, Recipe, 150 g',
		toggle: 'Spinach, Recipe, 150 g',
		edit: 'Edit Spinach, Recipe, 150 g',
		remove: 'Remove Spinach, Recipe, 150 g',
		editName: 'Item name for Spinach, Recipe, 150 g',
		editQuantity: 'Quantity of Spinach, Recipe, 150 g',
		editUnit: 'Unit for Spinach, Recipe, 150 g'
	});

	// Unitless quantity omits trailing space
	assert.deepEqual(multiScope.get('man'), {
		group: 'Spinach, Added by you, 3',
		check: 'Mark Spinach purchased, Added by you, 3',
		toggle: 'Spinach, Added by you, 3',
		edit: 'Edit Spinach, Added by you, 3',
		remove: 'Remove Spinach, Added by you, 3',
		editName: 'Item name for Spinach, Added by you, 3',
		editQuantity: 'Quantity of Spinach, Added by you, 3',
		editUnit: 'Unit for Spinach, Added by you, 3'
	});

	// Blank name falls back to "shopping item"
	assert.deepEqual(multiScope.get('blank'), {
		group: 'shopping item, Added by you, 1',
		check: 'Mark shopping item purchased, Added by you, 1',
		toggle: 'shopping item, Added by you, 1',
		edit: 'Edit shopping item, Added by you, 1',
		remove: 'Remove shopping item, Added by you, 1',
		editName: 'Item name for shopping item, Added by you, 1',
		editQuantity: 'Quantity of shopping item, Added by you, 1',
		editUnit: 'Unit for shopping item, Added by you, 1'
	});

	// WCAG 2.2 SC 2.5.3 / Technique G208 prefix checks on visible-text controls
	const wkLabels = multiScope.get('wk')!;
	const rngLabels = multiScope.get('rng')!;
	assert.equal(startsWithVisibleLabel(wkLabels.toggle!, 'Spinach'), true);
	assert.equal(startsWithVisibleLabel(rngLabels.toggle!, 'Spinach'), true);
	assert.equal(startsWithVisibleLabel(wkLabels.edit!, 'Edit'), true);
	assert.equal(startsWithVisibleLabel(rngLabels.edit!, 'Edit'), true);
	assert.equal(startsWithVisibleLabel(wkLabels.editName, 'Item'), true);
	assert.equal(startsWithVisibleLabel(wkLabels.editQuantity, 'Quantity'), true);
	assert.equal(startsWithVisibleLabel(wkLabels.editUnit, 'Unit'), true);

	// Edit mode skips toggle and edit disambiguators so hidden controls do not shift sibling ordinals
	const editingMode = shoppingRowLabels([
		{
			id: 'wk',
			name: 'Spinach',
			source: 'Meal plan',
			quantity: '2',
			unit: 'cup',
			checked: false,
			editing: true
		},
		{
			id: 'rng',
			name: 'Spinach',
			source: 'Meal plan',
			quantity: '2',
			unit: 'cup',
			checked: false,
			editing: false
		}
	]);
	assert.equal(editingMode.get('wk')?.toggle, undefined);
	assert.equal(editingMode.get('wk')?.edit, undefined);
	assert.equal(editingMode.get('wk')?.remove, 'Remove Spinach, Meal plan, 2 cup');
	assert.equal(editingMode.get('rng')?.group, 'Spinach, Meal plan, 2 cup (2)');
	assert.equal(editingMode.get('rng')?.check, 'Mark Spinach purchased, Meal plan, 2 cup (2)');
	assert.equal(editingMode.get('rng')?.toggle, 'Spinach, Meal plan, 2 cup');
	assert.equal(editingMode.get('rng')?.edit, 'Edit Spinach, Meal plan, 2 cup');
	assert.equal(editingMode.get('rng')?.remove, 'Remove Spinach, Meal plan, 2 cup (2)');
});

test('shoppingStaticRowLabels, prepareShoppingCheckLabels, and resolveShoppingCheckLabels match shoppingRowLabels byte-for-byte across duplicates, literal ordinals, edit mode, and checked toggles', () => {
	const baseRows = [
		{
			id: 'dup-1',
			name: 'Spinach',
			source: 'Meal plan',
			quantity: '2',
			unit: 'cup',
			editing: false
		},
		{
			id: 'dup-2',
			name: 'Spinach',
			source: 'Meal plan',
			quantity: '2',
			unit: 'cup',
			editing: false
		},
		{
			id: 'lit-2',
			name: 'Spinach',
			source: 'Meal plan',
			quantity: '2',
			unit: 'cup (2)',
			editing: false
		},
		{
			id: 'dup-3',
			name: 'Spinach',
			source: 'Meal plan',
			quantity: '2',
			unit: 'cup',
			editing: true
		},
		{ id: 'blank', name: '   ', source: 'Added by you', quantity: '1', unit: '', editing: false }
	];
	const staticLabels = shoppingStaticRowLabels(baseRows);
	const checkEntries = prepareShoppingCheckLabels(baseRows);

	// Verify equivalence across multiple checked bitmasks without recomputing staticLabels or checkEntries
	const states: boolean[][] = [
		[false, false, false, false, false],
		[true, false, false, false, false],
		[true, true, false, false, true],
		[false, true, true, true, false]
	];
	for (const checkedFlags of states) {
		const fullInput = baseRows.map((row, index) => ({ ...row, checked: checkedFlags[index]! }));
		const expected = shoppingRowLabels(fullInput);
		const resolvedChecks = resolveShoppingCheckLabels(
			checkEntries,
			(_id, index) => checkedFlags[index]!
		);
		const directChecks = shoppingCheckLabels(fullInput);

		for (const row of fullInput) {
			assert.deepEqual(
				{ ...staticLabels.get(row.id)!, check: resolvedChecks.get(row.id)! },
				expected.get(row.id)
			);
			assert.equal(directChecks.get(row.id), expected.get(row.id)?.check);
		}
	}

	// Toggling one of two identical unchecked duplicates updates check ordinals cleanly
	const twoDups = [
		{ id: 'a', name: 'Milk', source: 'Added by you', quantity: '1', unit: 'L' },
		{ id: 'b', name: 'Milk', source: 'Added by you', quantity: '1', unit: 'L' }
	];
	const entries = prepareShoppingCheckLabels(twoDups);
	const bothUnchecked = resolveShoppingCheckLabels(entries, () => false);
	assert.equal(bothUnchecked.get('a'), 'Mark Milk purchased, Added by you, 1 L');
	assert.equal(bothUnchecked.get('b'), 'Mark Milk purchased, Added by you, 1 L (2)');

	const firstChecked = resolveShoppingCheckLabels(entries, (id) => id === 'a');
	assert.equal(firstChecked.get('a'), 'Mark Milk needed, Added by you, 1 L');
	assert.equal(firstChecked.get('b'), 'Mark Milk purchased, Added by you, 1 L');

	// shoppingNoteLabels never reads a checked property
	let checkedReads = 0;
	const guardedRow = {
		id: 'note-1',
		name: 'Garlic',
		source: 'Added by you',
		quantity: '2',
		unit: 'clove',
		hasNote: true,
		editing: false,
		editingNote: false,
		get checked() {
			checkedReads += 1;
			return false;
		}
	};
	const noteMap = shoppingNoteLabels([guardedRow]);
	assert.equal(checkedReads, 0);
	assert.equal(noteMap.get('note-1')?.noteToggle, 'Edit note Garlic, Added by you, 2 clove');
});

test('RecipeEditor and RecipeImport expose unique prefix-safe section and row Add buttons', () => {
	const editorServerJs = compileServerComponent(
		readRepoFile('src/lib/components/RecipeEditor.svelte'),
		'src/lib/components/RecipeEditor.svelte'
	);
	const RecipeEditorServer = loadServerComponent(editorServerJs, baseModMap);
	const sampleRecipe: Recipe = structuredClone(createInitialState().recipes[0]!);

	const editorDoc = parseHtml(
		render(RecipeEditorServer, {
			props: {
				recipe: sampleRecipe,
				mode: 'edit',
				canUploadCover: false,
				cancel: () => {},
				save: () => {}
			}
		}).body
	);
	const editorIds = buildIdMap(editorDoc);
	const editorNames = assertButtonsUniqueAndPrefixSafe(editorDoc, editorIds, 'RecipeEditor');
	assert.equal(editorNames.includes('Add ingredient'), true);
	assert.equal(editorNames.includes('Add step'), true);
	assert.equal(editorNames.includes('Add ingredient row'), true);
	assert.equal(editorNames.includes('Add step row'), true);
	assert.equal(editorNames.includes('Add'), false);

	const importServerJs = compileServerComponent(
		readRepoFile('src/lib/components/RecipeImport.svelte'),
		'src/lib/components/RecipeImport.svelte'
	);
	const RecipeImportServer = loadServerComponent(importServerJs, baseModMap);
	const session = emptyImportSession();
	session.draft = structuredClone(sampleRecipe);
	session.reviewingDraft = true;

	const importDoc = parseHtml(
		render(RecipeImportServer, {
			props: {
				session,
				capture: async () => {},
				save: () => {},
				dictate: () => {},
				voiceBusy: false
			}
		}).body
	);
	const importIds = buildIdMap(importDoc);
	const importNames = assertButtonsUniqueAndPrefixSafe(importDoc, importIds, 'RecipeImport');
	assert.equal(importNames.includes('Add ingredient'), true);
	assert.equal(importNames.includes('Add step'), true);
	assert.equal(importNames.includes('Add ingredient row'), true);
	assert.equal(importNames.includes('Add step row'), true);
	assert.equal(importNames.includes('Add'), false);
});

test('+page.svelte renders unique prefix-safe button names across recipe cards, pantry, cooked history, search, and household while respecting guardrails', () => {
	const hookedPageSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onAriaLabelsPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		set user(v: User | null) { user = v; },
		get page() { return page; },
		set page(v: string) { page = v; },
		set modal(v: string) { modal = v; },
		get showStarter() { return showStarter; },
		set showStarter(v: boolean) { showStarter = v; },
		get hasSampleRecords() { return hasSampleRecords; },
		get toast() { return statusStore.state.toast?.message ?? ''; },
		get toastUndo() { return statusStore.state.toast?.undo ? () => runToastUndo(statusOwner) : null; },
		set capabilities(v: { emailDelivery: boolean; recipeSearch: boolean }) { capabilities = v; },
		set searchResults(v: Array<{ title: string; url: string; description: string }>) { searchResults = v; },
		set members(v: Array<{ id: string; name: string; email: string; role: string }>) { members = v; },
		set householdInvites(v: Array<{ inviteId: string; expiresAt: number }>) { householdInvites = v; },
		set canManageHousehold(v: boolean) { canManageHousehold = v; },
		set pantryDraft(v: PantryDraft | null) { pantryDraft = v; },
		set shoppingFilter(v: ShoppingFilter) { shoppingFilter = v; },
		set editingShoppingId(v: string) { editingShoppingId = v; },
		set editingShoppingDraft(v: ShoppingDraftWithId | null) { editingShoppingDraft = v; },
		freshKitchen
	});
`,
		'src/routes/+page.svelte'
	);

	const pageServerJs = compileServerComponent(hookedPageSource, 'src/routes/+page.svelte');

	type PageHarness = {
		kitchen: AppState;
		user: User | null;
		page: string;
		modal: string;
		showStarter: boolean;
		readonly hasSampleRecords: boolean;
		readonly toast: string;
		readonly toastUndo: (() => void) | null;
		capabilities: { emailDelivery: boolean; recipeSearch: boolean };
		searchResults: Array<{ title: string; url: string; description: string }>;
		members: Array<{ id: string; name: string; email: string; role: string }>;
		householdInvites: Array<{ inviteId: string; expiresAt: number }>;
		canManageHousehold: boolean;
		pantryDraft: PantryDraft | null;
		shoppingFilter: ShoppingFilter;
		editingShoppingId: string;
		editingShoppingDraft: ShoppingDraftWithId | null;
		freshKitchen: () => void;
	};

	const PantryViewServer = loadServerComponent(
		compileServerComponent(
			readRepoFile('src/lib/components/PantryView.svelte'),
			'src/lib/components/PantryView.svelte'
		),
		baseModMap
	);
	const ShoppingViewServer = loadServerComponent(
		compileServerComponent(
			readRepoFile('src/lib/components/ShoppingView.svelte'),
			'src/lib/components/ShoppingView.svelte'
		),
		baseModMap
	);

	const baseModMapWithClose: Record<string, unknown> = {
		...baseModMap,
		'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButtonServer),
		'#lib/components/PantryView.svelte': componentModule(PantryViewServer),
		'#lib/components/ShoppingView.svelte': componentModule(ShoppingViewServer)
	};

	const renderPage = (setup: (api: PageHarness) => void) => {
		const PageServer = loadServerComponent(pageServerJs, baseModMapWithClose, {
			__onAriaLabelsPageInit: (api: PageHarness) => setup(api)
		});
		return parseHtml(
			render(PageServer, {
				props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
			}).body
		);
	};

	const assertPageLandmarksUniqueAndPrefixSafe = (
		doc: HtmlElement,
		idMap: Map<string, HtmlElement>,
		context: string
	): string[] => {
		const sidebar = idMap.get('kitchen-sidebar');
		assert.ok(sidebar, `expected #kitchen-sidebar in ${context}`);
		assertButtonsUniqueAndPrefixSafe(sidebar, idMap, `${context} (#kitchen-sidebar)`);

		const topbar = queryAll(doc, (el) => hasClass(el, 'topbar'))[0];
		assert.ok(topbar, `expected .topbar in ${context}`);
		assertButtonsUniqueAndPrefixSafe(topbar, idMap, `${context} (.topbar)`);

		const mainContent = queryAll(doc, (el) => hasClass(el, 'main-content'))[0];
		assert.ok(mainContent, `expected .main-content in ${context}`);
		return assertButtonsUniqueAndPrefixSafe(mainContent, idMap, `${context} (.main-content)`, {
			excludeAncestorClasses: ['mobile-pantry-actions']
		});
	};

	// 1. Recipe cards (saved + unsaved + colliding recipe title) & .save-recipe guardrail
	const discoverDoc = renderPage((api) => {
		api.page = 'discover';
		const state = createInitialState();
		const r1 = {
			...structuredClone(state.recipes[0]!),
			id: 'r1',
			title: 'Lemon Pasta',
			saved: false
		};
		const r2 = { ...structuredClone(state.recipes[1]!), id: 'r2', title: 'Shakshuka', saved: true };
		const r3 = {
			...structuredClone(state.recipes[2]!),
			id: 'r3',
			title: 'Lemon Pasta',
			saved: false
		};
		state.recipes = [r1, r2, r3];
		api.kitchen = state;
	});
	const discoverIds = buildIdMap(discoverDoc);
	const discoverNames = assertPageLandmarksUniqueAndPrefixSafe(
		discoverDoc,
		discoverIds,
		'Discover cards'
	);
	assert.equal(discoverNames.includes('Save recipe Lemon Pasta'), true);
	assert.equal(discoverNames.includes('Save recipe Lemon Pasta (2)'), true);
	assert.equal(discoverNames.includes('Unsave recipe Shakshuka'), true);
	const saveButtons = queryAll(discoverDoc, (el) => hasClass(el, 'save-recipe'));
	assert.equal(saveButtons.length, 3);
	for (const btn of saveButtons) {
		assert.equal(btn.attrs.has('aria-pressed'), false, '.save-recipe must not set aria-pressed');
	}

	// 2. Pantry rows with colliding expiring-soon lots + starter sample banner active
	const dateAfterDays = (days: number) => {
		const date = new Date();
		date.setDate(date.getDate() + days);
		return [
			date.getFullYear(),
			String(date.getMonth() + 1).padStart(2, '0'),
			String(date.getDate()).padStart(2, '0')
		].join('-');
	};
	const soonDate = dateAfterDays(2);
	const soonDateAlt = dateAfterDays(3);
	const buildSampleAndUserPantryState = () => {
		const state = createInitialState();
		state.pantry = [
			{
				id: 'spinach-1',
				name: 'Baby spinach',
				quantity: 120,
				unit: 'g',
				category: 'Produce',
				expires: soonDate,
				sample: true
			},
			{
				id: 'spinach-2',
				name: 'Baby spinach',
				quantity: 200,
				unit: 'g',
				category: 'Produce',
				expires: soonDate
			},
			{
				id: 'spinach-3',
				name: 'Baby spinach',
				quantity: 100,
				unit: 'g',
				category: 'Produce',
				expires: soonDateAlt
			}
		];
		const sampleSavedRecipe = {
			...structuredClone(state.recipes[0]!),
			id: 'sample-bookmarked',
			saved: true,
			sampleSaved: true
		};
		const userSavedRecipe = {
			...structuredClone(state.recipes[1]!),
			id: 'user-bookmarked',
			saved: true,
			sampleSaved: undefined
		};
		state.recipes = [sampleSavedRecipe, userSavedRecipe];
		state.meals = [
			{
				id: 'sample-plan-1',
				date: soonDate,
				slot: 'Dinner',
				recipeId: sampleSavedRecipe.id,
				servings: 2,
				sample: true
			},
			{
				id: 'user-plan-1',
				date: soonDateAlt,
				slot: 'Lunch',
				recipeId: userSavedRecipe.id,
				servings: 2
			}
		];
		return state;
	};

	const pantryDoc = renderPage((api) => {
		api.page = 'pantry';
		api.showStarter = true;
		api.kitchen = buildSampleAndUserPantryState();
	});
	const pantryIds = buildIdMap(pantryDoc);
	const pantryNames = assertPageLandmarksUniqueAndPrefixSafe(pantryDoc, pantryIds, 'Pantry lots');
	const starterNotes = queryAll(pantryDoc, (el) => hasClass(el, 'starter-note'));
	assert.equal(starterNotes.length, 1, 'expected visible .starter-note sample banner on Pantry');
	const starterButtons = queryAll(starterNotes[0]!, (el) => el.tag === 'button');
	assert.equal(accessibleName(starterButtons[0]!, pantryIds), 'Clear sample data');
	const pantrySummaryMeta = queryAll(pantryDoc, (el) => hasClass(el, 'pantry-summary-meta'))[0]!;
	assert.ok(pantrySummaryMeta, 'expected .pantry-summary-meta on Pantry');
	const pantrySummaryButtons = queryAll(pantrySummaryMeta, (el) => el.tag === 'button');
	assert.equal(
		pantrySummaryButtons.some(
			(btn) =>
				visibleText(btn, { skipAriaHidden: true }) === 'Clear sample data' &&
				accessibleName(btn, pantryIds) === 'Clear sample data across the kitchen'
		),
		true
	);
	assert.equal(pantryNames.includes(`Use first Baby spinach, expires ${soonDate}`), true);
	assert.equal(pantryNames.includes(`Use first Baby spinach, expires ${soonDate} (2)`), true);
	assert.equal(pantryNames.includes(`Use first Baby spinach, expires ${soonDateAlt}`), true);
	assert.equal(pantryNames.includes('Edit Baby spinach'), true);
	assert.equal(pantryNames.includes('Edit Baby spinach (2)'), true);
	assert.equal(pantryNames.includes('Edit Baby spinach (3)'), true);
	assert.equal(pantryNames.includes('Clear sample data'), true);
	assert.equal(pantryNames.includes('Clear sample data across the kitchen'), true);
	assert.equal(pantryNames.includes('Clear sample data from pantry'), false);

	// Dismissed sample banner still keeps the kitchen-wide qualifier on the pantry cleanup button
	const dismissedBannerPantryDoc = renderPage((api) => {
		api.page = 'pantry';
		api.showStarter = false;
		api.kitchen = buildSampleAndUserPantryState();
	});
	const dismissedBannerIds = buildIdMap(dismissedBannerPantryDoc);
	const dismissedBannerNames = assertPageLandmarksUniqueAndPrefixSafe(
		dismissedBannerPantryDoc,
		dismissedBannerIds,
		'Pantry lots (banner dismissed)'
	);
	assert.equal(queryAll(dismissedBannerPantryDoc, (el) => hasClass(el, 'starter-note')).length, 0);
	assert.equal(dismissedBannerNames.includes('Clear sample data'), false);
	assert.equal(dismissedBannerNames.includes('Clear sample data across the kitchen'), true);

	// 2a. Pantry Clear sample data action (freshKitchen) clears sample pantry, planner, and saved-recipe data across the kitchen
	const pageClientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

	const memoryStorage = makeMemoryStorage();
	let reactiveApi!: PageHarness;
	const PageClient = loadSvelteClientComponent(pageClientScriptJs, {
		allowlist: createPageModulePreset({
			...baseModMapWithClose,
			svelte
		}),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			TypeError,
			RangeError,
			DOMException,
			AbortSignal,
			CSS: { escape: (value: string) => value },
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			encodeURIComponent,
			decodeURIComponent,
			structuredClone,
			setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: memoryStorage,
			navigator: { onLine: true },
			document: {
				documentElement: {
					dataset: {},
					classList: { toggle: () => {} }
				},
				fonts: { ready: Promise.resolve() },
				querySelector: () => null,
				createElement: () => ({ click: () => {} })
			},
			window: {
				location: { assign: () => {}, reload: () => {} },
				scrollTo: () => {},
				addEventListener: () => {},
				removeEventListener: () => {},
				matchMedia: () => ({
					matches: false,
					addEventListener: () => {},
					removeEventListener: () => {}
				})
			},
			fetch: async () =>
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				}),
			__onAriaLabelsPageInit: (instance: PageHarness) => {
				reactiveApi = instance;
			}
		},
		label: 'src/routes/+page.svelte'
	});
	const disposeReactivePage = svelteClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	try {
		reactiveApi.page = 'pantry';
		reactiveApi.showStarter = true;
		reactiveApi.kitchen = buildSampleAndUserPantryState();
		assert.equal(reactiveApi.hasSampleRecords, true);
		assert.equal(reactiveApi.showStarter, true);

		reactiveApi.freshKitchen();

		assert.equal(reactiveApi.hasSampleRecords, false);
		assert.equal(reactiveApi.showStarter, false);
		assert.equal(memoryStorage.getItem('flavorithm-started'), 'yes');
		assert.deepEqual(
			reactiveApi.kitchen.pantry.map((item) => item.id),
			['spinach-2', 'spinach-3']
		);
		assert.deepEqual(
			reactiveApi.kitchen.meals.map((meal) => meal.id),
			['user-plan-1']
		);
		const clearedSampleBookmark = reactiveApi.kitchen.recipes.find(
			(recipe) => recipe.id === 'sample-bookmarked'
		);
		const preservedUserBookmark = reactiveApi.kitchen.recipes.find(
			(recipe) => recipe.id === 'user-bookmarked'
		);
		assert.equal(clearedSampleBookmark?.saved, false);
		assert.equal(clearedSampleBookmark?.sampleSaved, undefined);
		assert.equal(preservedUserBookmark?.saved, true);
		assert.equal(reactiveApi.toast, 'Sample data cleared.');

		// Post-cleanup Pantry render hides both the sample banner and the pantry cleanup button
		const cleanedPantryDoc = renderPage((api) => {
			api.page = 'pantry';
			api.showStarter = reactiveApi.showStarter;
			api.kitchen = reactiveApi.kitchen;
		});
		const cleanedPantryIds = buildIdMap(cleanedPantryDoc);
		const cleanedPantryNames = assertPageLandmarksUniqueAndPrefixSafe(
			cleanedPantryDoc,
			cleanedPantryIds,
			'Pantry lots after sample cleanup'
		);
		assert.equal(queryAll(cleanedPantryDoc, (el) => hasClass(el, 'starter-note')).length, 0);
		assert.equal(cleanedPantryNames.includes('Clear sample data'), false);
		assert.equal(cleanedPantryNames.includes('Clear sample data across the kitchen'), false);

		// Undo restores sample pantry, planner, and saved-recipe data plus the starter banner
		assert.ok(reactiveApi.toastUndo, 'expected undo handler after sample data cleanup');
		reactiveApi.toastUndo();
		assert.equal(reactiveApi.hasSampleRecords, true);
		assert.equal(reactiveApi.showStarter, true);
		assert.deepEqual(
			reactiveApi.kitchen.pantry.map((item) => item.id),
			['spinach-1', 'spinach-2', 'spinach-3']
		);
		assert.deepEqual(
			reactiveApi.kitchen.meals.map((meal) => meal.id),
			['sample-plan-1', 'user-plan-1']
		);
		assert.equal(
			reactiveApi.kitchen.recipes.find((recipe) => recipe.id === 'sample-bookmarked')?.saved,
			true
		);
		assert.equal(
			reactiveApi.kitchen.recipes.find((recipe) => recipe.id === 'sample-bookmarked')?.sampleSaved,
			true
		);
	} finally {
		disposeReactivePage();
		statusMod.resetStatus();
	}

	// 2b. Pantry inline-editing row (#173 + #110) preserves unique button ordinals without counting hidden read-only buttons
	const editingPantryDoc = renderPage((api) => {
		api.page = 'pantry';
		const state = createInitialState();
		state.pantry = [
			{
				id: 'spinach-1',
				name: 'Baby spinach',
				quantity: 120,
				unit: 'g',
				category: 'Produce',
				expires: soonDate
			},
			{
				id: 'spinach-2',
				name: 'Baby spinach',
				quantity: 200,
				unit: 'g',
				category: 'Produce',
				expires: soonDate
			}
		];
		api.kitchen = state;
		api.pantryDraft = {
			id: 'spinach-1',
			name: 'Baby spinach',
			fallbackQuantity: 120,
			quantity: 120,
			unit: 'g',
			category: 'Produce',
			expires: soonDate
		};
	});
	const editingPantryIds = buildIdMap(editingPantryDoc);
	const editingPantryNames = assertPageLandmarksUniqueAndPrefixSafe(
		editingPantryDoc,
		editingPantryIds,
		'Pantry inline editing'
	);
	assert.equal(editingPantryNames.includes('Done'), true);
	assert.equal(editingPantryNames.includes('Cancel'), true);
	assert.equal(editingPantryNames.includes(`Use first Baby spinach, expires ${soonDate}`), true);
	assert.equal(
		editingPantryNames.includes(`Use first Baby spinach, expires ${soonDate} (2)`),
		false
	);
	assert.equal(editingPantryNames.includes('Edit Baby spinach'), true);
	assert.equal(editingPantryNames.includes('Edit Baby spinach (2)'), false);
	assert.equal(editingPantryNames.includes('Remove Baby spinach'), true);
	assert.equal(editingPantryNames.includes('Remove Baby spinach (2)'), true);

	// 3. Cooked history (same-day collisions, conditional leftovers, rated vs unrated) & .calendar-meal-actions guardrail
	const completedIsoA = '2026-10-15T18:00:00.000Z';
	const completedIsoB = '2026-10-15T12:00:00.000Z';
	const expectedHistoryDate = new Intl.DateTimeFormat('en', {
		weekday: 'short',
		month: 'short',
		day: 'numeric'
	}).format(Date.parse(completedIsoA));

	const plannerDoc = renderPage((api) => {
		api.page = 'planner';
		const state = createNewUserState();
		const rUnrated = {
			...state.recipes[0]!,
			id: 'r-chili',
			title: 'Weeknight Chili',
			rating: undefined
		};
		const rRated = { ...state.recipes[1]!, id: 'r-risotto', title: 'Mushroom Risotto', rating: 5 };
		state.recipes = [rUnrated, rRated];
		const now = new Date();
		const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		state.meals = [
			{
				id: 'planned-1',
				date: todayKey,
				slot: 'Dinner',
				recipeId: 'r-chili',
				servings: 2
			},
			{
				id: 'cooked-1',
				date: '2026-10-15',
				slot: 'Dinner',
				recipeId: 'r-chili',
				servings: 4,
				leftoverServings: 2,
				completedAt: completedIsoA
			},
			{
				id: 'cooked-2',
				date: '2026-10-15',
				slot: 'Lunch',
				recipeId: 'r-chili',
				servings: 2,
				leftoverServings: 1,
				completedAt: completedIsoB
			},
			{
				id: 'cooked-3',
				date: '2026-10-15',
				slot: 'Breakfast',
				recipeId: 'r-risotto',
				servings: 2,
				completedAt: completedIsoB
			},
			{
				id: 'cooked-unscheduled',
				date: '2026-10-15',
				slot: 'Unscheduled',
				recipeId: 'r-risotto',
				servings: 3,
				completedAt: '2026-10-15T09:00:00.000Z'
			}
		];
		api.kitchen = state;
	});
	const plannerIds = buildIdMap(plannerDoc);
	const cookedHistorySection = queryAll(plannerDoc, (el) => hasClass(el, 'cooked-history'))[0]!;
	assert.ok(cookedHistorySection);
	const historyNames = assertButtonsUniqueAndPrefixSafe(
		cookedHistorySection,
		plannerIds,
		'Cooked history'
	);
	assert.deepEqual(historyNames, [
		`Weeknight Chili ${expectedHistoryDate} · 4 servings · 2 leftover`,
		`Use 1 leftover Weeknight Chili, ${expectedHistoryDate}`,
		`Clear leftovers Weeknight Chili, ${expectedHistoryDate}`,
		`Reopen Weeknight Chili, ${expectedHistoryDate}`,
		`Rate recipe Weeknight Chili, ${expectedHistoryDate}`,
		`Remove Weeknight Chili, ${expectedHistoryDate}`,
		`Weeknight Chili ${expectedHistoryDate} · 2 servings · 1 leftover`,
		`Use 1 leftover Weeknight Chili, ${expectedHistoryDate} (2)`,
		`Clear leftovers Weeknight Chili, ${expectedHistoryDate} (2)`,
		`Reopen Weeknight Chili, ${expectedHistoryDate} (2)`,
		`Rate recipe Weeknight Chili, ${expectedHistoryDate} (2)`,
		`Remove Weeknight Chili, ${expectedHistoryDate} (2)`,
		`Mushroom Risotto ${expectedHistoryDate} · 2 servings`,
		`Reopen Mushroom Risotto, ${expectedHistoryDate}`,
		`View rating Mushroom Risotto, ${expectedHistoryDate}`,
		`Remove Mushroom Risotto, ${expectedHistoryDate}`,
		`Mushroom Risotto ${expectedHistoryDate} · 3 servings`,
		`View rating Mushroom Risotto, ${expectedHistoryDate} (2)`,
		`Remove Mushroom Risotto, ${expectedHistoryDate} (2)`
	]);

	// Guardrail: uncompleted .calendar-meal-actions remains untouched
	const calendarMealActions = queryAll(plannerDoc, (el) =>
		hasClass(el, 'calendar-meal-actions')
	)[0]!;
	assert.ok(calendarMealActions);
	const calendarActionNames = queryAll(calendarMealActions, (el) => el.tag === 'button').map(
		(btn) => accessibleName(btn, plannerIds)
	);
	assert.deepEqual(calendarActionNames, ['Edit', 'Cooked', 'Remove planned meal']);

	// Completed calendar meals render disambiguated Reopen & Remove without colliding with Cooked history
	const completedCalendarDoc = renderPage((api) => {
		api.page = 'planner';
		const state = createNewUserState();
		const rChili = {
			...state.recipes[0]!,
			id: 'r-chili',
			title: 'Weeknight Chili',
			rating: undefined
		};
		state.recipes = [rChili];
		const now = new Date();
		const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		state.meals = [
			{
				id: 'cooked-cal-1',
				date: todayKey,
				slot: 'Dinner',
				recipeId: 'r-chili',
				servings: 2,
				completedAt: completedIsoA
			},
			{
				id: 'cooked-cal-2',
				date: todayKey,
				slot: 'Dinner',
				recipeId: 'r-chili',
				servings: 4,
				completedAt: completedIsoB
			}
		];
		api.kitchen = state;
	});
	const completedCalendarIds = buildIdMap(completedCalendarDoc);
	const completedCalendarNames = assertPageLandmarksUniqueAndPrefixSafe(
		completedCalendarDoc,
		completedCalendarIds,
		'Completed calendar + cooked history'
	);
	assert.equal(
		completedCalendarNames.some((name) => name.startsWith('Reopen Weeknight Chili, Dinner ')),
		true
	);
	assert.equal(
		completedCalendarNames.some(
			(name) => name.endsWith('(2)') && name.startsWith('Reopen Weeknight Chili, Dinner ')
		),
		true
	);

	// 4. Online recipe search modal with colliding result titles
	const searchDoc = renderPage((api) => {
		api.page = 'discover';
		api.modal = 'search';
		api.capabilities = { emailDelivery: false, recipeSearch: true };
		api.searchResults = [
			{ title: 'Crispy Tofu Bowl', url: 'https://example.com/1', description: 'First' },
			{ title: 'Sesame Noodles', url: 'https://example.com/2', description: 'Second' },
			{ title: 'Crispy Tofu Bowl', url: 'https://example.com/3', description: 'Duplicate title' }
		];
	});
	const searchIds = buildIdMap(searchDoc);
	const searchDialog = queryAll(searchDoc, (el) => el.attrs.get('role') === 'dialog')[0]!;
	assert.ok(searchDialog);
	const searchDialogNames = assertButtonsUniqueAndPrefixSafe(
		searchDialog,
		searchIds,
		'Search modal'
	);
	assert.equal(searchDialogNames.includes('Import recipe Crispy Tofu Bowl'), true);
	assert.equal(searchDialogNames.includes('Import recipe Sesame Noodles'), true);
	assert.equal(searchDialogNames.includes('Import recipe Crispy Tofu Bowl (2)'), true);

	// 5. Household modal with members and invitations (including same-minute disambiguation)
	const inviteTsA = Date.UTC(2026, 11, 5, 14, 0, 5);
	const inviteTsA2 = Date.UTC(2026, 11, 5, 14, 0, 45);
	const inviteTsB = Date.UTC(2026, 11, 5, 18, 0, 0);
	const formatInviteTs = (ts: number) =>
		new Intl.DateTimeFormat('en', {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		}).format(ts);
	const expectedInviteExpiryA = formatInviteTs(inviteTsA);
	const expectedInviteExpiryB = formatInviteTs(inviteTsB);

	const householdDoc = renderPage((api) => {
		api.page = 'discover';
		api.modal = 'household';
		api.user = { id: 'u-owner', householdId: 'h-1', name: 'Alex Owner', email: 'alex@example.com' };
		api.canManageHousehold = true;
		api.members = [
			{ id: 'u-owner', name: 'Alex Owner', email: 'alex@example.com', role: 'owner' },
			{ id: 'u-m1', name: 'Sam Baker', email: 'sam@example.com', role: 'member' },
			{ id: 'u-m2', name: 'Jordan Lee', email: 'jordan@example.com', role: 'member' }
		];
		api.householdInvites = [
			{ inviteId: 'inv-1', expiresAt: inviteTsA },
			{ inviteId: 'inv-2', expiresAt: inviteTsA2 },
			{ inviteId: 'inv-3', expiresAt: inviteTsB }
		];
	});
	const householdIds = buildIdMap(householdDoc);
	const householdDialog = queryAll(householdDoc, (el) => el.attrs.get('role') === 'dialog')[0]!;
	assert.ok(householdDialog);
	const householdNames = assertButtonsUniqueAndPrefixSafe(
		householdDialog,
		householdIds,
		'Household modal'
	);
	assert.equal(householdNames.includes('Remove Sam Baker, sam@example.com'), true);
	assert.equal(householdNames.includes('Remove Jordan Lee, jordan@example.com'), true);
	assert.equal(
		householdNames.includes(`Revoke invitation, expires ${expectedInviteExpiryA}`),
		true
	);
	assert.equal(
		householdNames.includes(`Revoke invitation, expires ${expectedInviteExpiryA} (2)`),
		true
	);
	assert.equal(
		householdNames.includes(`Revoke invitation, expires ${expectedInviteExpiryB}`),
		true
	);

	// 6. Shopping rows across week:*, range:*, recipe:*, and manual scopes (read-only, Hide purchased, and inline editing)
	const buildMultiScopeShoppingState = () => {
		const state = createNewUserState();
		const rOrzo = {
			...structuredClone(state.recipes[0]!),
			id: 'r-orzo',
			title: 'Lemon Orzo'
		};
		state.recipes = [rOrzo];
		state.shopping = [
			{
				id: 'spinach-week',
				name: 'Spinach',
				quantity: 2,
				unit: 'cup',
				checked: true,
				sourceKey: 'week:2026-12-07'
			},
			{
				id: 'spinach-range',
				name: 'Spinach',
				quantity: 2,
				unit: 'cup',
				checked: false,
				sourceKey: 'range:2026-12-12..2026-12-13'
			},
			{
				id: 'spinach-recipe',
				name: 'Spinach',
				quantity: 150,
				unit: 'g',
				checked: false,
				sourceKey: 'recipe:r-orzo'
			},
			{
				id: 'spinach-manual',
				name: 'Spinach',
				quantity: 3,
				unit: '',
				checked: false
			}
		];
		return state;
	};

	const shoppingDoc = renderPage((api) => {
		api.page = 'shopping';
		api.shoppingFilter = 'all';
		api.kitchen = buildMultiScopeShoppingState();
	});
	const shoppingIds = buildIdMap(shoppingDoc);
	const weekMealPlanLabel = 'Meal plan · Dec 7 to 13';
	const rangeMealPlanLabel = 'Meal plan · Dec 12 to 13';
	const recipeShoppingLabel = 'Recipe · Lemon Orzo';
	const shoppingNames = assertPageLandmarksUniqueAndPrefixSafe(
		shoppingDoc,
		shoppingIds,
		'Shopping list multi-scope rows'
	);
	const shoppingRowGroups = queryAll(
		shoppingDoc,
		(el) => hasClass(el, 'shopping-row') && el.attrs.get('role') === 'group'
	);
	assert.equal(shoppingRowGroups.length, 4);
	assert.deepEqual(
		shoppingRowGroups.map((group) => accessibleName(group, shoppingIds)),
		[
			`Spinach, ${rangeMealPlanLabel}, 2 cup`,
			`Spinach, ${recipeShoppingLabel}, 150 g`,
			'Spinach, Added by you, 3',
			`Spinach, ${weekMealPlanLabel}, 2 cup`
		]
	);
	assert.equal(shoppingNames.includes(`Mark Spinach needed, ${weekMealPlanLabel}, 2 cup`), true);
	assert.equal(
		shoppingNames.includes(`Mark Spinach purchased, ${rangeMealPlanLabel}, 2 cup`),
		true
	);
	assert.equal(
		shoppingNames.includes(`Mark Spinach purchased, ${recipeShoppingLabel}, 150 g`),
		true
	);
	assert.equal(shoppingNames.includes('Mark Spinach purchased, Added by you, 3'), true);
	assert.equal(shoppingNames.includes(`Spinach, ${weekMealPlanLabel}, 2 cup`), true);
	assert.equal(shoppingNames.includes(`Spinach, ${rangeMealPlanLabel}, 2 cup`), true);
	assert.equal(shoppingNames.includes(`Edit Spinach, ${weekMealPlanLabel}, 2 cup`), true);
	assert.equal(shoppingNames.includes(`Edit Spinach, ${rangeMealPlanLabel}, 2 cup`), true);
	assert.equal(shoppingNames.includes(`Edit Spinach, ${recipeShoppingLabel}, 150 g`), true);
	assert.equal(shoppingNames.includes('Edit Spinach, Added by you, 3'), true);
	assert.equal(shoppingNames.includes(`Remove Spinach, ${weekMealPlanLabel}, 2 cup`), true);
	assert.equal(shoppingNames.includes(`Remove Spinach, ${rangeMealPlanLabel}, 2 cup`), true);
	assert.equal(shoppingNames.includes(`Remove Spinach, ${recipeShoppingLabel}, 150 g`), true);
	assert.equal(shoppingNames.includes('Remove Spinach, Added by you, 3'), true);

	// Hide purchased recalculates ordinals from visibleShopping so surviving Meal plan row omits "(2)"
	const unpurchasedShoppingDoc = renderPage((api) => {
		api.page = 'shopping';
		api.shoppingFilter = 'unpurchased';
		api.kitchen = buildMultiScopeShoppingState();
	});
	const unpurchasedShoppingIds = buildIdMap(unpurchasedShoppingDoc);
	const unpurchasedShoppingNames = assertPageLandmarksUniqueAndPrefixSafe(
		unpurchasedShoppingDoc,
		unpurchasedShoppingIds,
		'Shopping list unpurchased filter'
	);
	assert.equal(
		unpurchasedShoppingNames.includes(`Edit Spinach, ${rangeMealPlanLabel}, 2 cup`),
		true
	);
	assert.equal(
		unpurchasedShoppingNames.includes(`Edit Spinach, ${weekMealPlanLabel}, 2 cup`),
		false
	);
	assert.equal(
		unpurchasedShoppingNames.includes(`Remove Spinach, ${rangeMealPlanLabel}, 2 cup`),
		true
	);
	assert.equal(
		unpurchasedShoppingNames.includes(`Remove Spinach, ${weekMealPlanLabel}, 2 cup`),
		false
	);

	// Inline editing on first Meal plan row binds disambiguated input labels and skips hidden toggle/edit ordinals
	const editingShoppingDoc = renderPage((api) => {
		api.page = 'shopping';
		api.shoppingFilter = 'all';
		const state = buildMultiScopeShoppingState();
		state.shopping[0]!.checked = false;
		api.kitchen = state;
		api.editingShoppingId = 'spinach-week';
		api.editingShoppingDraft = {
			id: 'spinach-week',
			name: 'Spinach',
			quantity: 2,
			unit: 'cup'
		};
	});
	const editingShoppingIds = buildIdMap(editingShoppingDoc);
	const editingShoppingNames = assertPageLandmarksUniqueAndPrefixSafe(
		editingShoppingDoc,
		editingShoppingIds,
		'Shopping list inline editing'
	);
	assert.equal(editingShoppingNames.includes('Done'), true);
	assert.equal(editingShoppingNames.includes('Cancel'), true);
	assert.equal(
		editingShoppingNames.includes(`Mark Spinach purchased, ${weekMealPlanLabel}, 2 cup`),
		true
	);
	assert.equal(editingShoppingNames.includes(`Spinach, ${rangeMealPlanLabel}, 2 cup`), true);
	assert.equal(editingShoppingNames.includes(`Edit Spinach, ${weekMealPlanLabel}, 2 cup`), false);
	assert.equal(editingShoppingNames.includes(`Edit Spinach, ${rangeMealPlanLabel}, 2 cup`), true);
	assert.equal(editingShoppingNames.includes(`Remove Spinach, ${weekMealPlanLabel}, 2 cup`), true);
	assert.equal(editingShoppingNames.includes(`Remove Spinach, ${rangeMealPlanLabel}, 2 cup`), true);
	const editNameInput = queryAll(
		editingShoppingDoc,
		(el) => el.attrs.get('data-shopping-name') === 'spinach-week'
	)[0]!;
	const editQuantityInput = queryAll(
		editingShoppingDoc,
		(el) => el.attrs.get('data-shopping-quantity') === 'spinach-week'
	)[0]!;
	const editUnitInput = queryAll(
		editingShoppingDoc,
		(el) => el.attrs.get('data-shopping-unit') === 'spinach-week'
	)[0]!;
	assert.equal(
		accessibleName(editNameInput, editingShoppingIds),
		`Item name for Spinach, ${weekMealPlanLabel}, 2 cup`
	);
	assert.equal(
		accessibleName(editQuantityInput, editingShoppingIds),
		`Quantity of Spinach, ${weekMealPlanLabel}, 2 cup`
	);
	assert.equal(
		accessibleName(editUnitInput, editingShoppingIds),
		`Unit for Spinach, ${weekMealPlanLabel}, 2 cup`
	);

	// 6. Planner calendar note cards render unique, prefix-safe Edit and Remove labels alongside recipe meals
	const nowForNotes = new Date();
	const noteDayKey = `${nowForNotes.getFullYear()}-${String(nowForNotes.getMonth() + 1).padStart(2, '0')}-${String(nowForNotes.getDate()).padStart(2, '0')}`;
	const noteCalendarDoc = renderPage((api) => {
		api.page = 'planner';
		const state = createNewUserState();
		const recipe = { ...createInitialState().recipes[0]!, id: 'r-chili', title: 'Weeknight Chili' };
		state.recipes = [recipe];
		state.meals = [
			{
				id: 'meal-recipe-1',
				date: noteDayKey,
				slot: 'Lunch',
				recipeId: 'r-chili',
				servings: 2
			},
			{
				id: 'note-1',
				date: noteDayKey,
				slot: 'Dinner',
				note: 'Thai takeout'
			},
			{
				id: 'note-2',
				date: noteDayKey,
				slot: 'Dinner',
				note: 'Thai takeout'
			}
		];
		api.kitchen = state;
	});
	const noteCalendarIds = buildIdMap(noteCalendarDoc);
	const noteCalendarNames = assertPageLandmarksUniqueAndPrefixSafe(
		noteCalendarDoc,
		noteCalendarIds,
		'Planner note cards'
	);
	assert.equal(noteCalendarNames.includes(`Edit Thai takeout, Dinner ${noteDayKey}`), true);
	assert.equal(noteCalendarNames.includes(`Edit Thai takeout, Dinner ${noteDayKey} (2)`), true);
	assert.equal(
		noteCalendarNames.includes(`Remove planned note Thai takeout, Dinner ${noteDayKey}`),
		true
	);
	assert.equal(
		noteCalendarNames.includes(`Remove planned note Thai takeout, Dinner ${noteDayKey} (2)`),
		true
	);

	// 7. Shopping list rows with live recipe qualifiers, saved shopper notes, and an open inline note editor preserve unique, prefix-safe ARIA labels
	const shoppingNotesDoc = renderPage((api) => {
		api.page = 'shopping';
		const state = createNewUserState();
		const baseRecipe = createInitialState().recipes[0]!;
		state.recipes = [
			{
				...baseRecipe,
				id: 'r-toast',
				title: 'Avocado Toast',
				servings: 2,
				ingredients: [
					{ name: 'avocado', quantity: 2, unit: 'each', note: 'ripe, sliced' },
					{ name: 'butter', quantity: 2, unit: 'tbsp', note: 'unsalted' }
				]
			}
		];
		state.meals = [
			{ id: 'm-toast', date: '2026-12-08', slot: 'Breakfast', recipeId: 'r-toast', servings: 2 }
		];
		state.shopping = [
			{
				id: 's-avo',
				name: 'avocado',
				quantity: 2,
				unit: 'each',
				checked: false,
				sourceKey: 'week:2026-12-07'
			},
			{
				id: 's-butter',
				name: 'butter',
				quantity: 2,
				unit: 'tbsp',
				checked: false,
				sourceKey: 'week:2026-12-07',
				note: 'Kerrygold foil block'
			},
			{
				id: 's-milk-1',
				name: 'milk',
				quantity: 1,
				unit: 'L',
				checked: false
			},
			{
				id: 's-milk-2',
				name: 'milk',
				quantity: 1,
				unit: 'L',
				checked: false,
				note: 'lactose-free'
			}
		];
		api.kitchen = state;
	});
	const shoppingNotesIds = buildIdMap(shoppingNotesDoc);
	const shoppingNotesNames = assertPageLandmarksUniqueAndPrefixSafe(
		shoppingNotesDoc,
		shoppingNotesIds,
		'Shopping list with qualifiers and notes'
	);
	assert.equal(
		shoppingNotesNames.some((label) => label.startsWith('Add note avocado,')),
		true
	);
	assert.equal(
		shoppingNotesNames.some((label) => label.startsWith('Edit note butter,')),
		true
	);
	const qualifiers = queryAll(shoppingNotesDoc, (el) => hasClass(el, 'shopping-qualifier'));
	assert.deepEqual(
		qualifiers.map((el) => visibleText(el)),
		['ripe, sliced', 'unsalted']
	);
	const savedNotes = queryAll(shoppingNotesDoc, (el) => hasClass(el, 'shopping-note'));
	assert.deepEqual(
		savedNotes.map((el) => visibleText(el)),
		['Kerrygold foil block', 'lactose-free']
	);
});

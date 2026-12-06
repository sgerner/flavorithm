import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as focusMod from '../src/lib/focus.ts';
import {
	escapeSelectorValue,
	focusFirstMatching,
	hasLostFocus,
	isFocusableElement
} from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import * as modalPreloaderMod from '../src/lib/modal-preloader.ts';
import * as voiceControllerMod from '../src/lib/voice-controller.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import {
	applyPantryDraft,
	buildPantryExpiryOptions,
	commitShoppingDraft,
	MIN_SHOPPING_QUANTITY,
	pantryFocusSelectors,
	resolveNextSurvivingRowId,
	shoppingFocusSelectors,
	switchPantryDraft,
	switchShoppingDraft
} from '../src/lib/list-editors.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Ingredient, ShoppingItem, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

test('switchPantryDraft auto-saves active edits across quantity, unit, category, and expires and promotes sample rows', () => {
	const initialPantry: Ingredient[] = [
		{
			id: 'sample-1',
			name: 'Cherry tomatoes',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-12-05',
			sample: true
		},
		{
			id: 'row-2',
			name: 'Olive oil',
			quantity: 1,
			unit: 'bottle',
			category: 'Oils & condiments',
			sample: true
		}
	];

	const first = switchPantryDraft(initialPantry, null, initialPantry[0]);
	assert.equal(first.pantry, initialPantry);
	assert.equal(first.draft.id, 'sample-1');

	const editedDraft: PantryDraft = {
		id: 'sample-1',
		quantity: 5,
		unit: 'lb',
		category: 'Fresh produce',
		expires: '2026-12-18'
	};

	const second = switchPantryDraft(first.pantry, editedDraft, initialPantry[1]);
	assert.equal(second.draft.id, 'row-2');
	assert.equal(second.pantry[0].quantity, 5);
	assert.equal(second.pantry[0].unit, 'lb');
	assert.equal(second.pantry[0].category, 'Fresh produce');
	assert.equal(second.pantry[0].expires, '2026-12-18');
	assert.equal(second.pantry[0].restockQuantity, 5);
	assert.equal(second.pantry[0].sample, undefined);
	assert.equal(second.pantry[1].sample, true);

	// Depleting quantity to 0 preserves compatible prior positive restockQuantity baseline
	const depleted = applyPantryDraft(second.pantry, {
		...second.draft,
		id: 'sample-1',
		name: 'Cherry tomatoes',
		quantity: '0',
		unit: 'lb',
		category: 'Fresh produce',
		expires: '2026-12-01'
	});
	assert.equal(depleted[0].quantity, 0);
	assert.equal(depleted[0].restockQuantity, 5);

	// Depleted expired items are excluded from the Expired filter count
	const expiryCounts = buildPantryExpiryOptions(depleted, new Date('2026-12-04T12:00:00Z'));
	assert.equal(expiryCounts.find((opt) => opt.id === 'expired')?.count, 0);

	// Unchanged draft preserves sample flag
	const unchanged = applyPantryDraft(second.pantry, second.draft);
	assert.equal(unchanged[1].sample, true);
});

test('switchShoppingDraft and commitShoppingDraft preserve fine fractional quantities and fall back cleanly when cleared', () => {
	const shopping: ShoppingItem[] = [
		{
			id: 'shop-1',
			name: 'Kosher salt',
			quantity: 0.005,
			unit: 'tsp',
			checked: false,
			sourceKey: 'recipe:soup'
		},
		{
			id: 'shop-2',
			name: 'Cream',
			quantity: 0.125,
			unit: 'cup',
			checked: false,
			sourceKey: 'recipe:soup'
		}
	];

	const opened = switchShoppingDraft(shopping, '', null, shopping[0]);
	assert.equal(opened.draft.quantity, 0.005);

	// Clearing the quantity input falls back to existing 0.005 instead of jumping to 1
	opened.draft.quantity = null;
	const switched = switchShoppingDraft(shopping, opened.id, opened.draft, shopping[1]);
	assert.equal(shopping[0].quantity, 0.005);
	assert.equal(switched.draft.quantity, 0.125);

	switched.draft.quantity = 0.000001;
	assert.equal(commitShoppingDraft(shopping, switched.id, switched.draft), true);
	assert.equal(shopping[1].quantity, MIN_SHOPPING_QUANTITY);
});

test('resolveNextSurvivingRowId and focus helpers select next or previous surviving row and skip inert/disabled nodes', () => {
	const previousIds = ['a', 'b', 'c'];
	assert.equal(resolveNextSurvivingRowId(previousIds, 'b', ['a', 'c']), 'c');
	assert.equal(resolveNextSurvivingRowId(previousIds, 'c', ['a', 'b']), 'b');
	assert.equal(resolveNextSurvivingRowId(previousIds, 'b', ['a', 'b', 'c']), 'b');
	assert.equal(resolveNextSurvivingRowId(previousIds, 'a', []), null);

	assert.equal(escapeSelectorValue('id"with\\quotes'), 'id\\"with\\\\quotes');
	assert.deepEqual(pantryFocusSelectors(null, 'remove'), [
		'[data-pantry-reset-filters]',
		'[data-pantry-add]'
	]);
	assert.deepEqual(shoppingFocusSelectors(null, 'remove'), [
		'[data-shopping-complete-transfer]',
		'[data-shopping-browse]',
		'[data-shopping-quick-add]'
	]);

	let focusedId = '';
	const inertButton = {
		isConnected: true,
		disabled: false,
		getAttribute: () => null,
		closest: (sel: string) => (sel === '[inert]' ? ({} as Element) : null),
		focus: () => {
			focusedId = 'inert';
		}
	} as unknown as HTMLElement;
	const liveButton = {
		isConnected: true,
		disabled: false,
		getAttribute: () => null,
		closest: () => null,
		focus: () => {
			focusedId = 'live';
		}
	} as unknown as HTMLElement;

	assert.equal(isFocusableElement(inertButton), false);
	assert.equal(isFocusableElement(liveButton), true);

	const root = {
		querySelectorAll: (selector: string) =>
			selector === '[data-pantry-edit="b"]' ? [inertButton, liveButton] : []
	} as unknown as ParentNode;
	const focused = focusFirstMatching(pantryFocusSelectors('b', 'remove'), root);
	assert.equal(focused, liveButton);
	assert.equal(focusedId, 'live');

	const mockBody = {} as HTMLElement;
	const mockDoc = {
		body: mockBody,
		documentElement: {} as HTMLElement,
		activeElement: mockBody
	} as unknown as Document;
	assert.equal(hasLostFocus(mockDoc), true);
	const inertDoc = {
		body: mockBody,
		documentElement: {} as HTMLElement,
		activeElement: inertButton
	} as unknown as Document;
	assert.equal(hasLostFocus(inertDoc), true);
	const focusedDoc = {
		body: mockBody,
		documentElement: {} as HTMLElement,
		activeElement: liveButton
	} as unknown as Document;
	assert.equal(hasLostFocus(focusedDoc), false);
});

test('ShoppingView SSR renders min="0.000001" and step="any" on inline quantity inputs', () => {
	const source = readFileSync('src/lib/components/ShoppingView.svelte', 'utf8');
	const compiled = compile(source, {
		filename: 'src/lib/components/ShoppingView.svelte',
		generate: 'server'
	});
	assert.equal(compiled.warnings.length, 0);
	const cjs = ts.transpileModule(compiled.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
	const exports: { default?: any } = {};
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/domain.ts': domainMod,
		'#lib/focus.ts': focusMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/voice-capture.ts': voiceCaptureMod,
		'#lib/motion.ts': {
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			revealMotion: () => ({})
		}
	};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected SSR import ${id}`);
		},
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON
	};
	sandbox.globalThis = sandbox;
	runInNewContext(cjs, sandbox);

	const kitchen = dataMod.createInitialState();
	kitchen.shopping = [
		{
			id: 'cream-1',
			name: 'Heavy cream',
			quantity: 0.125,
			unit: 'cup',
			checked: false,
			sourceKey: 'recipe:soup'
		},
		{
			id: 'salt-1',
			name: 'Kosher salt',
			quantity: 0.005,
			unit: 'tsp',
			checked: false,
			sourceKey: 'recipe:soup'
		}
	];
	const html = render(exports.default, {
		props: {
			kitchen,
			editingShoppingId: 'salt-1',
			editingShoppingDraft: {
				id: 'salt-1',
				name: 'Kosher salt',
				quantity: 0.005,
				unit: 'tsp'
			},
			voiceBusy: false,
			commitInlineEdits: () => {},
			notify: () => {},
			onExportList: () => {},
			onDictateShopping: () => {},
			onMovePurchasedToPantry: () => {},
			onBrowseRecipes: () => {}
		}
	}).body;

	assert.equal(html.includes('0.125'), false);
	assert.match(html, /0\.13\s+cup/);
	assert.match(html, /class="shopping-edit-header[^"]*"/);
	assert.match(html, /class="shopping-edit-controls[^"]*"/);
	assert.match(
		html,
		/class="shopping-edit-fields[^"]*"[^>]*role="group"[^>]*aria-labelledby="shopping-item-salt-1"/
	);
	assert.match(html, /type="number"[^>]*min="0\.000001"/);
	assert.match(html, /type="number"[^>]*step="any"/);
	assert.equal(/onblur\s*=/.test(source), false, 'ShoppingView inputs must not mutate on blur');
});

test('PantryView SSR renders inline name input, search-clear button, and scrollable category count pills', () => {
	const toggleSource = readFileSync('src/lib/components/ToggleButton.svelte', 'utf8');
	const toggleCjs = ts.transpileModule(
		compile(toggleSource, {
			filename: 'src/lib/components/ToggleButton.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const toggleExports: { default?: any } = {};
	const baseModMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/domain.ts': domainMod,
		'#lib/focus.ts': focusMod,
		'#lib/form-validation.ts': formValidationMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/motion.ts': {
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			revealMotion: () => ({})
		}
	};
	const toggleSandbox: Record<string, unknown> = {
		exports: toggleExports,
		require: (id: string) => {
			if (id in baseModMap) return baseModMap[id];
			throw new Error(`Unexpected ToggleButton SSR import ${id}`);
		},
		Boolean,
		String,
		Object
	};
	toggleSandbox.globalThis = toggleSandbox;
	runInNewContext(toggleCjs, toggleSandbox);

	const disclosureSource = readFileSync('src/lib/components/DisclosureButton.svelte', 'utf8');
	const disclosureCjs = ts.transpileModule(
		compile(disclosureSource, {
			filename: 'src/lib/components/DisclosureButton.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;
	const disclosureExports: { default?: any } = {};
	const disclosureSandbox: Record<string, unknown> = {
		exports: disclosureExports,
		require: (id: string) => {
			if (id in baseModMap) return baseModMap[id];
			throw new Error(`Unexpected DisclosureButton SSR import ${id}`);
		},
		Boolean,
		String,
		Object
	};
	disclosureSandbox.globalThis = disclosureSandbox;
	runInNewContext(disclosureCjs, disclosureSandbox);

	const source = readFileSync('src/lib/components/PantryView.svelte', 'utf8');
	const compiled = compile(source, {
		filename: 'src/lib/components/PantryView.svelte',
		generate: 'server'
	});
	assert.equal(compiled.warnings.length, 0);
	const cjs = ts.transpileModule(compiled.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
	const exports: { default?: any } = {};
	const modMap: Record<string, unknown> = {
		...baseModMap,
		'#lib/components/DisclosureButton.svelte': {
			__esModule: true,
			default: disclosureExports.default
		},
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: toggleExports.default }
	};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			throw new Error(`Unexpected PantryView SSR import ${id}`);
		},
		Date,
		Set,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Math,
		JSON,
		RegExp,
		encodeURIComponent
	};
	sandbox.globalThis = sandbox;
	runInNewContext(cjs, sandbox);

	const pantry: Ingredient[] = [
		{ id: 'beans-1', name: 'Black beans', quantity: 2, unit: 'can', category: 'Canned goods' },
		{ id: 'kale-1', name: 'Lacinato kale', quantity: 0.333333, unit: 'bunch', category: 'Produce' }
	];
	const html = render(exports.default, {
		props: {
			pantry,
			pantryDraft: {
				id: 'beans-1',
				name: 'Black beans',
				fallbackQuantity: 2,
				quantity: 2,
				unit: 'can',
				category: 'Canned goods',
				expires: ''
			},
			pantryQuery: '',
			pantryCategoryOverflow: { left: true, right: true },
			hasSampleRecords: false,
			scanBusy: false,
			busy: false,
			voiceBusy: false,
			commitInlineEdits: () => {},
			onAddIngredients: () => {},
			onRestock: () => {},
			onFreshKitchen: () => {},
			onScanClick: () => {},
			onDictate: () => {},
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {}
		}
	}).body;

	const searchClearHtml = render(exports.default, {
		props: {
			pantry,
			pantryQuery: 'beans',
			hasSampleRecords: false,
			scanBusy: false,
			busy: false,
			voiceBusy: false,
			commitInlineEdits: () => {},
			onAddIngredients: () => {},
			onRestock: () => {},
			onFreshKitchen: () => {},
			onScanClick: () => {},
			onDictate: () => {},
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {}
		}
	}).body;

	assert.match(searchClearHtml, /class="[^"]*search-clear[^"]*"[^>]*aria-label="Clear search"/);
	assert.match(
		html,
		/class="[^"]*filter-tabs-scroll[^"]*can-scroll-left[^"]*can-scroll-right[^"]*"/
	);
	assert.match(html, /class="[^"]*filter-count[^"]*"/);
	assert.match(html, /class="pantry-amount[^"]*">0\.33 bunch<\/span>/);
	assert.doesNotMatch(html, /0\.333333/);
	assert.match(html, /id="pantry-name-beans-1"[^>]*class="[^"]*pantry-name-input[^"]*"/);
	assert.equal(listEditorsMod.shoppingSourceLabel('range:2026-04-01:2026-04-05'), 'Meal plan');

	const errorHtml = render(exports.default, {
		props: {
			pantry: [
				{
					id: 'beans-1',
					name: 'Black beans',
					quantity: 2,
					unit: 'cans',
					category: 'Canned & jarred'
				}
			],
			pantryDraft: {
				id: 'beans-1',
				name: '   ',
				fallbackQuantity: 2,
				quantity: -1,
				unit: '',
				category: 'Canned & jarred',
				expires: ''
			},
			pantryEditSubmitted: true,
			hasSampleRecords: false,
			scanBusy: false,
			busy: false,
			voiceBusy: false,
			commitInlineEdits: () => {},
			onAddIngredients: () => {},
			onRestock: () => {},
			onFreshKitchen: () => {},
			onScanClick: () => {},
			onDictate: () => {},
			onCancelScan: () => {},
			onUseFirst: () => {},
			onCookFromPantry: () => {}
		}
	}).body;
	assert.match(errorHtml, /id="pantry-name-beans-1"[^>]*aria-invalid="true"/);
	assert.match(errorHtml, /id="pantry-name-beans-1-error">Enter an ingredient name\.<\/small>/);
	assert.match(
		errorHtml,
		/id="pantry-amount-beans-1-error">Enter an amount from 0 to 1,000,000\.<\/small>/
	);
});

test('+page.svelte auto-saves pantryDraft on startPantryEdit row switch and before askButler and generate /api/ai calls', async () => {
	const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	const instanceStart = rawPageSource.indexOf('<script lang="ts">');
	const instanceEnd = rawPageSource.indexOf('</script>', instanceStart);
	const hooked =
		rawPageSource.slice(0, instanceEnd) +
		`
	(globalThis as any).__onListPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		set user(v: User | null) { user = v; },
		set apiKey(v: string) { apiKey = v; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(v: PantryDraft | null) { pantryDraft = v; },
		startPantryEdit,
		startEditingShoppingItem,
		removeShoppingItem,
		get editingShoppingDraft() { return editingShoppingDraft; },
		get toastUndo() {
			return statusStore.state.toast?.undo
				? () => {
						statusStore.runToastUndo(statusOwner);
					}
				: null;
		},
		askButler,
		generate
	});
` +
		rawPageSource.slice(instanceEnd);
	const scriptEnd =
		hooked.indexOf('</script>', hooked.indexOf('<script lang="ts">')) + '</script>'.length;
	const clientScriptJs = ts.transpileModule(
		compile(hooked.slice(0, scriptEnd), {
			filename: 'src/routes/+page.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const aiBodies: Array<Record<string, any>> = [];
	const modMap: Record<string, unknown> = {
		svelte,
		'svelte/animate': svelteAnimate,
		'svelte/internal/client': svelteClient,
		'svelte/internal/disclose-version': {},
		'svelte/internal/init-operations': {},
		'svelte/internal/server': svelteServer,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/focus.ts': { ...focusMod, focusTrap: () => ({}) },
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': { default: noopComponent },
		'#lib/components/DialogCloseButton.svelte': { default: noopComponent },
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/components/RecipeDetail.svelte': { default: noopComponent },
		'#lib/components/SearchPicker.svelte': { default: noopComponent },
		'#lib/components/ButlerChat.svelte': { default: noopComponent },
		'#lib/components/RecipeEditor.svelte': { default: noopComponent },
		'#lib/components/SyncStatus.svelte': { default: noopComponent },
		'#lib/components/StatusRegion.svelte': { default: noopComponent },
		'#lib/components/ToggleButton.svelte': { default: noopComponent },
		'#lib/components/DisclosureButton.svelte': { default: noopComponent },
		'#lib/components/ModalDialog.svelte': { default: noopComponent },
		'#lib/components/MobileDrawer.svelte': { default: noopComponent },
		'#lib/components/HostAIDefault.svelte': { default: noopComponent },
		'#lib/components/AIConnection.svelte': { default: noopComponent },
		'#lib/components/PantryView.svelte': { default: noopComponent },
		'#lib/components/ShoppingView.svelte': { default: noopComponent },
		'#lib/components/VoiceSettings.svelte': { default: noopComponent },
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	let api!: {
		kitchen: AppState;
		user: User | null;
		apiKey: string;
		pantryDraft: PantryDraft | null;
		startPantryEdit: (item: Ingredient) => Promise<void>;
		startEditingShoppingItem: (item: ShoppingItem) => Promise<void>;
		removeShoppingItem: (item: ShoppingItem) => Promise<void>;
		readonly editingShoppingDraft: listEditorsMod.ShoppingDraftWithId | null;
		readonly toastUndo: (() => void) | null;
		askButler: (
			message: string,
			history: Array<{ role: 'user' | 'assistant'; content: string }>
		) => Promise<unknown>;
		generate: () => Promise<void>;
	};
	const exports: { default?: any } = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected module ${id}`);
		},
		__onListPageInit: (h: typeof api) => {
			api = h;
		},
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith('/api/ai')) {
				const parsed = JSON.parse(String(init?.body ?? '{}'));
				aiBodies.push(parsed);
				if (parsed.action === 'chat') {
					return new Response(JSON.stringify({ reply: 'Stock noted.', proposals: [] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(JSON.stringify({ recipes: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
		},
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
		AbortController,
		crypto,
		console,
		encodeURIComponent,
		decodeURIComponent,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		queueMicrotask,
		structuredClone,
		localStorage: {
			getItem: () => null,
			setItem: () => {},
			removeItem: () => {},
			clear: () => {}
		},
		document: {
			querySelector: () => null,
			querySelectorAll: () => [],
			documentElement: { dataset: {} }
		},
		window: {
			addEventListener: () => {},
			removeEventListener: () => {},
			matchMedia: () => ({ matches: false, addEventListener: () => {} }),
			location: { assign: () => {}, reload: () => {} }
		},
		navigator: { onLine: true }
	};
	sandbox.globalThis = sandbox;
	runInNewContext(clientScriptJs, sandbox);

	const cleanup = svelteClient.effect_root(() => {
		exports.default(
			{},
			{
				data: { authMode: 'local', loginUrl: null, logoutUrl: null }
			}
		);
	});

	try {
		api.user = {
			id: 'u-1',
			name: 'Chef',
			email: 'chef@example.com',
			householdId: 'h-1',
			emailVerified: true
		};
		api.apiKey = 'sk-test-key';
		api.kitchen.preferences.usePersonalAI = true;
		api.kitchen.preferences.provider = 'openai';
		api.kitchen.preferences.model = 'gpt-4o-mini';
		api.kitchen.pantry = [
			{
				id: 'p-1',
				name: 'Spinach',
				quantity: 1,
				unit: 'bag',
				category: 'Produce',
				expires: '2099-12-10',
				sample: true
			},
			{
				id: 'p-2',
				name: 'Chickpeas',
				quantity: 2,
				unit: 'cans',
				category: 'Canned goods',
				sample: true
			}
		];

		// 1. Row switch commits active pantryDraft and promotes sample
		await api.startPantryEdit(api.kitchen.pantry[0]);
		assert.ok(api.pantryDraft);
		api.pantryDraft.quantity = 4;
		api.pantryDraft.unit = 'bunches';
		api.pantryDraft.category = 'Greens';
		api.pantryDraft.expires = '2099-12-20';
		await api.startPantryEdit(api.kitchen.pantry[1]);

		assert.equal(api.pantryDraft?.id, 'p-2');
		assert.equal(api.kitchen.pantry[0].quantity, 4);
		assert.equal(api.kitchen.pantry[0].unit, 'bunches');
		assert.equal(api.kitchen.pantry[0].category, 'Greens');
		assert.equal(api.kitchen.pantry[0].expires, '2099-12-20');
		assert.equal(api.kitchen.pantry[0].sample, undefined);

		// 2. askButler commits active pantryDraft before building context snapshot
		api.pantryDraft!.quantity = 7;
		await api.askButler('What can I cook?', []);
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[1].quantity, 7);
		assert.equal(api.kitchen.pantry[1].sample, undefined);
		const chatContext = JSON.parse(aiBodies[0].context);
		assert.equal(chatContext.pantry.find((item: Ingredient) => item.id === 'p-2')?.quantity, 7);

		// 3. generate commits active pantryDraft before building normalized /api/ai pantry payload (#183)
		await api.startPantryEdit(api.kitchen.pantry[0]);
		const nextDraft = api.pantryDraft as PantryDraft | null;
		assert.ok(nextDraft);
		nextDraft.quantity = 9;
		await api.generate();
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0].quantity, 9);
		const generatedSpinach = aiBodies[1].pantry.find(
			(item: { name: string }) => item.name === 'Spinach'
		);
		assert.equal(generatedSpinach?.quantity, 9);
		assert.equal('id' in (generatedSpinach ?? {}), false);

		// 4. Mid-edit shopping Remove + Undo restores pre-edit item snapshot and clears dismissal tombstone
		api.kitchen.shopping = [
			{
				id: 'shop-avo',
				name: 'avocado',
				quantity: 2,
				unit: 'each',
				checked: false,
				sourceKey: 'week:2026-10-19',
				requirementKey: 'avocado::count',
				requirementQuantity: 2
			}
		];
		await api.startEditingShoppingItem(api.kitchen.shopping[0]);
		assert.ok(api.editingShoppingDraft);
		api.editingShoppingDraft.name = 'uncommitted draft name';
		api.editingShoppingDraft.quantity = 99;
		api.editingShoppingDraft.unit = 'crate';
		// Simulate an uncommitted mutation before Remove to ensure editingShoppingSnapshot wins on Undo
		api.kitchen.shopping[0].name = 'mutated name';
		api.kitchen.shopping[0].quantity = 99;
		await api.removeShoppingItem(api.kitchen.shopping[0]);
		assert.equal(api.editingShoppingDraft, null);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.kitchen.dismissedShopping?.['week:2026-10-19']?.['avocado::count'], true);
		assert.ok(api.toastUndo);
		api.toastUndo();
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.kitchen.shopping[0].name, 'avocado');
		assert.equal(api.kitchen.shopping[0].quantity, 2);
		assert.equal(api.kitchen.shopping[0].unit, 'each');
		assert.equal('customized' in api.kitchen.shopping[0], false);
		assert.equal(api.kitchen.dismissedShopping, undefined);
	} finally {
		cleanup();
	}
});

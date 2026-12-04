import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile } from 'svelte/compiler';
import ts from 'typescript';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as kitchenExportMod from '../src/lib/kitchen-export.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

const rawPageSource = readFileSync('src/routes/+page.svelte', 'utf8');

function injectPantryHook(svelteSource: string): string {
	const instanceStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(instanceStart, -1, 'expected instance <script lang="ts"> in +page.svelte');
	const instanceEnd = svelteSource.indexOf('</script>', instanceStart);
	assert.notEqual(instanceEnd, -1, 'expected closing </script> for instance script');
	const hook = `
	(globalThis as any).__onPantryTestInit?.({
		get kitchen() { return kitchen; },
		set kitchen(value: AppState) { kitchen = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get filter() { return filter; },
		set filter(value: string) { filter = value; },
		get recipes() { return recipes; },
		get availablePantryNames() { return availablePantryNames; },
		get pantryQuery() { return pantryQuery; },
		set pantryQuery(value: string) { pantryQuery = value; },
		get pantryCategory() { return pantryCategory; },
		set pantryCategory(value: string) { pantryCategory = value; },
		get pantryCategories() { return pantryCategories; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(value: PantryDraft | null) { pantryDraft = value; },
		get pantryEditSubmitted() { return pantryEditSubmitted; },
		get pantryCategoryOverflow() { return pantryCategoryOverflow; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get pantryInput() { return pantryInput; },
		set pantryInput(value: string) { pantryInput = value; },
		get toast() { return toast; },
		get prompt() { return prompt; },
		setPantryCategoryTabs: (el: HTMLDivElement | null) => { pantryCategoryTabs = el; },
		syncPantryCategoryOverflow,
		startPantryEdit,
		savePantryEdit,
		cancelPantryEdit,
		handlePantryInputKeydown,
		commitInlineEdits,
		movePurchasedToPantry,
		restockPantryItems,
		navigate,
		freshKitchen,
		addIngredients,
		shoppingFor,
		useFirstIngredients,
		cookFromPantry,
		flushKitchen
	});
`;
	return svelteSource.slice(0, instanceEnd) + hook + svelteSource.slice(instanceEnd);
}

const hookedPageSource = injectPantryHook(rawPageSource);
const scriptEnd =
	hookedPageSource.indexOf('</script>', hookedPageSource.indexOf('<script lang="ts">')) +
	'</script>'.length;
const clientScriptJs = ts.transpileModule(
	compile(hookedPageSource.slice(0, scriptEnd), {
		filename: 'src/routes/+page.svelte',
		generate: 'client'
	}).js.code,
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

type PantryTestApi = {
	kitchen: AppState;
	page: string;
	filter: string;
	readonly recipes: Recipe[];
	readonly availablePantryNames: Set<string>;
	pantryQuery: string;
	pantryCategory: string;
	readonly pantryCategories: Array<{ key: string; label: string; count: number }>;
	pantryDraft: PantryDraft | null;
	readonly pantryEditSubmitted: boolean;
	readonly pantryCategoryOverflow: { left: boolean; right: boolean };
	modal: string;
	pantryInput: string;
	readonly toast: string;
	readonly prompt: string;
	setPantryCategoryTabs: (el: HTMLDivElement | null) => void;
	syncPantryCategoryOverflow: () => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (
		options?: boolean | { restoreFocus?: boolean; focusInvalid?: boolean }
	) => Promise<boolean>;
	cancelPantryEdit: () => Promise<void>;
	handlePantryInputKeydown: (event: KeyboardEvent) => void;
	commitInlineEdits: (options?: { focusInvalid?: boolean; message?: string }) => boolean;
	movePurchasedToPantry: () => void;
	restockPantryItems: (selectedIds?: string[]) => void;
	navigate: (id: string) => void;
	freshKitchen: () => void;
	addIngredients: (event?: SubmitEvent) => Promise<void>;
	shoppingFor: (items: Recipe[], meals: AppState['meals'] | undefined, sourceKey: string) => void;
	useFirstIngredients: (items: AppState['pantry']) => void;
	cookFromPantry: () => void;
	flushKitchen: () => Promise<void>;
};

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

function makeMemoryStorage() {
	const store = new Map<string, string>();
	return {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value),
		removeItem: (key: string) => void store.delete(key),
		clear: () => store.clear()
	};
}

function createPantryHarness() {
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
		'#lib/focus.ts': {
			focusTrap: () => ({}),
			busyAction: () => ({}),
			focusHandoff: () => ({})
		},
		'#lib/form-validation.ts': formValidationMod,
		'#lib/components/FormField.svelte': { default: noopComponent },
		'#lib/motion.ts': {
			backdropMotion: () => ({}),
			dialogMotion: () => ({}),
			revealMotion: () => ({}),
			fadeMotion: () => ({}),
			motionDuration: () => 0,
			prefersReducedMotion: () => true
		},
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/guest-storage.ts': guestMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/client-sync.ts': syncMod,
		'#lib/recipe-scraper.ts': scraperMod,
		'#lib/state-schema.ts': stateSchemaMod,
		'#lib/components/RecipeImport.svelte': {
			default: noopComponent,
			emptyImportSession: importSessionMod.emptyImportSession
		}
	};

	const exports: { default?: any } = {};
	let api!: PantryTestApi;
	const focusedSelectors: string[] = [];

	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			throw new Error(`Unexpected pantry test dependency ${id}`);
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
		TypeError,
		RangeError,
		DOMException,
		AbortSignal,
		structuredClone,
		CSS: { escape: (value: string) => value },
		Promise,
		URL,
		Response,
		Request,
		crypto,
		console,
		setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage: makeMemoryStorage(),
		navigator: { onLine: true },
		document: {
			documentElement: {
				dataset: {},
				classList: { toggle: () => {} }
			},
			fonts: { ready: Promise.resolve() },
			querySelector: (selector: string) => ({
				closest: () => null,
				scrollIntoView: () => {},
				querySelector: () => ({
					closest: () => null,
					scrollIntoView: () => {},
					focus: () => focusedSelectors.push(`${selector} [aria-invalid="true"]`)
				}),
				focus: () => focusedSelectors.push(selector)
			}),
			createElement: () => ({ click: () => {} })
		},
		window: {
			location: { assign: () => {}, reload: () => {} },
			scrollTo: () => {},
			addEventListener: () => {},
			removeEventListener: () => {}
		},
		fetch: async () =>
			new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
	};
	sandbox.globalThis = sandbox;
	sandbox.__onPantryTestInit = (instance: PantryTestApi) => {
		api = instance;
	};
	runInNewContext(clientScriptJs, sandbox);
	const dispose = svelteClient.effect_root(() => {
		exports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});
	return { api, focusedSelectors, dispose };
}

test('switching pantry edit rows auto-saves name and fields, promotes sample status on rename, and updates recipe matches', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'beans-row',
				name: '15-oz cans black beans',
				quantity: 2,
				unit: 'can',
				category: 'Canned goods',
				sample: true
			},
			{
				id: 'oil-row',
				name: 'Olive oil',
				quantity: 4,
				unit: 'tbsp',
				category: 'Oils',
				sample: true
			}
		];
		base.recipes = [
			{
				id: 'black-bean-tacos',
				title: 'Black Bean Tacos',
				description: 'Quick tacos.',
				image: '',
				time: 20,
				servings: 2,
				difficulty: 'Easy',
				cuisine: 'Mexican',
				tags: ['Quick'],
				ingredients: [{ name: 'black beans', quantity: 1, unit: 'can' }],
				steps: ['Warm beans and serve.'],
				nutrition: {
					calories: 320,
					fat: 8,
					saturatedFat: 1,
					sodium: 420,
					carbs: 48,
					fiber: 11,
					sugar: 2,
					protein: 14
				}
			}
		];
		api.kitchen = base;
		api.page = 'pantry';
		api.filter = 'From my pantry';

		assert.equal(api.availablePantryNames.has(domainMod.normalizeName('black beans')), false);
		assert.equal(api.recipes.length, 0);

		// Open row A, rename to 'black beans', and switch directly to row B (auto-committing valid edits)
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		assert.equal(api.pantryDraft?.id, 'beans-row');
		assert.equal(api.pantryDraft?.name, '15-oz cans black beans');
		assert.ok(focusedSelectors.includes('.pantry-row.editing .pantry-name-input'));

		api.pantryDraft!.name = '  black beans  ';
		api.pantryDraft!.quantity = 2;
		api.pantryDraft!.unit = 'cans';
		api.pantryDraft!.category = 'Legumes';
		api.pantryDraft!.expires = '2027-03-15';

		await api.startPantryEdit(api.kitchen.pantry[1]!);

		// Row A is saved, promoted out of sample status, and matches recipes; row B is now active
		const savedBeans = api.kitchen.pantry.find((item) => item.id === 'beans-row')!;
		assert.equal(savedBeans.name, 'black beans');
		assert.equal(savedBeans.quantity, 2);
		assert.equal(savedBeans.unit, 'cans');
		assert.equal(savedBeans.category, 'Legumes');
		assert.equal(savedBeans.expires, '2027-03-15');
		assert.equal(savedBeans.sample, undefined);
		assert.equal(api.availablePantryNames.has(domainMod.normalizeName('black beans')), true);
		assert.equal(api.recipes.length, 1);
		assert.equal(api.pantryDraft?.id, 'oil-row');

		// Unchanged row B switched back to row A preserves sample: true
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		const untouchedOil = api.kitchen.pantry.find((item) => item.id === 'oil-row')!;
		assert.equal(untouchedOil.sample, true);
	} finally {
		harness.dispose();
	}
});

test('invalid blank fields block save while preserving prior stock, explicit 0 depletes stock, and Cancel/Escape roll back active-row edits', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'yogurt',
				name: 'Greek yogurt',
				quantity: 3,
				unit: 'cups',
				category: 'Dairy'
			}
		];
		api.kitchen = base;
		api.page = 'pantry';

		const currentDraft = () => api.pantryDraft;

		// 1. Blank quantity + blank name trigger inline validation errors without mutating existing stock
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.name = '   ';
		currentDraft()!.quantity = null;
		const savedInvalid = await api.savePantryEdit();
		assert.equal(savedInvalid, false);
		assert.equal(api.pantryEditSubmitted, true);
		assert.equal(currentDraft()?.id, 'yogurt');
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);
		await api.cancelPantryEdit();

		// 2. Cancel rolls back unsaved edits on active row
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.name = 'Plain kefir';
		currentDraft()!.quantity = 9;
		await api.cancelPantryEdit();
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 3. Escape key inside pantry edit input rolls back unsaved edits
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.name = 'Sour cream';
		currentDraft()!.quantity = 1;
		let prevented = false;
		let stopped = false;
		api.handlePantryInputKeydown({
			key: 'Escape',
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {
				stopped = true;
			}
		} as unknown as KeyboardEvent);
		assert.equal(prevented, true);
		assert.equal(stopped, true);
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 4. Explicit '0' saves 0 so the row is marked Depleted
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.quantity = '0';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
	} finally {
		harness.dispose();
	}
});

test('syncPantryCategoryOverflow updates left/right cues and auto-scrolls active category pill into view', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{ id: '1', name: 'Apples', quantity: 4, unit: 'each', category: 'Produce' },
			{ id: '2', name: 'Milk', quantity: 1, unit: 'qt', category: 'Dairy & eggs' },
			{ id: '3', name: 'Rice', quantity: 2, unit: 'cups', category: 'Grains' },
			{ id: '4', name: 'Cumin', quantity: 1, unit: 'jar', category: 'Spices' }
		];
		api.kitchen = base;
		api.page = 'pantry';

		let scrollLeft = 0;
		const spicesPill = {
			dataset: { category: 'spices' },
			getBoundingClientRect: () => ({ left: 420, width: 90 })
		};
		const mockTabs = {
			get scrollLeft() {
				return scrollLeft;
			},
			clientWidth: 340,
			scrollWidth: 620,
			getBoundingClientRect: () => ({ left: 0, width: 340 }),
			querySelectorAll: () => [spicesPill],
			scrollTo: ({ left }: { left: number }) => {
				scrollLeft = left;
			}
		} as unknown as HTMLDivElement;

		api.setPantryCategoryTabs(mockTabs);
		api.syncPantryCategoryOverflow();
		assert.deepEqual(api.pantryCategoryOverflow, { left: false, right: true });

		// Selecting 'Spices' auto-scrolls the container and updates overflow cues
		api.pantryCategory = 'Spices';
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.ok(scrollLeft > 0, 'expected active category pill to scroll into view');
		assert.equal(api.pantryCategoryOverflow.left, true);

		// Scrolling to the end clears the right fade while keeping the left fade
		scrollLeft = 280;
		api.syncPantryCategoryOverflow();
		assert.deepEqual(api.pantryCategoryOverflow, { left: true, right: false });
	} finally {
		harness.dispose();
	}
});

test('invalid pantry draft causes commitInlineEdits to return false and stops movePurchasedToPantry from proceeding or later being overwritten', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'olive-oil',
				name: 'Olive oil',
				quantity: 2,
				unit: 'tbsp',
				category: 'Oils'
			}
		];
		base.shopping = [
			{
				id: 'shop-oil',
				name: 'Olive oil',
				quantity: 4,
				unit: 'tbsp',
				category: 'Oils',
				checked: true
			}
		];
		api.kitchen = base;
		api.page = 'pantry';

		const currentDraft = () => api.pantryDraft;

		// Open inline edit on Olive oil (qty 2) and introduce an invalid draft value
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.name = '   ';
		currentDraft()!.quantity = 2;

		// commitInlineEdits reports false and leaves the draft open with submitted validation state
		assert.equal(api.commitInlineEdits(), false);
		assert.equal(api.pantryEditSubmitted, true);
		assert.equal(currentDraft()?.id, 'olive-oil');

		// Navigation away from pantry is blocked while the draft is invalid
		api.navigate('shopping');
		assert.equal(api.page, 'pantry');

		// Even if called from the shopping view, movePurchasedToPantry stops without mutating pantry or shopping
		api.page = 'shopping';
		focusedSelectors.length = 0;
		api.movePurchasedToPantry();
		await new Promise((resolve) => setTimeout(resolve, 0));

		assert.equal(api.kitchen.pantry[0]!.quantity, 2);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(api.kitchen.shopping[0]!.id, 'shop-oil');
		assert.equal(api.kitchen.shopping[0]!.checked, true);
		assert.equal(api.kitchen.shopping[0]!.quantity, 4);
		assert.equal(currentDraft()?.id, 'olive-oil');
		assert.equal(api.pantryEditSubmitted, true);
		assert.equal(api.page, 'pantry');
		assert.match(
			api.toast,
			/fix or cancel your unsaved pantry edit before moving purchased items/i
		);
		assert.ok(focusedSelectors.includes('.pantry-row.editing [aria-invalid="true"]'));

		// Resolution 1: fixing and saving the draft (qty -> 3), then moving purchased (+4) yields 7, never overwritten to 2
		currentDraft()!.name = 'Olive oil';
		currentDraft()!.quantity = 3;
		const saved = await api.savePantryEdit();
		assert.equal(saved, true);
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		api.movePurchasedToPantry();
		assert.equal(api.kitchen.pantry[0]!.quantity, 7);
		assert.equal(api.kitchen.shopping.length, 0);

		// Resolution 2: cancelling an invalid draft and then moving purchased items adds onto current stock with no stale draft left open
		api.kitchen.shopping = [
			{
				id: 'shop-oil-2',
				name: 'Olive oil',
				quantity: 5,
				unit: 'tbsp',
				category: 'Oils',
				checked: true
			}
		];
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.quantity = 1;
		currentDraft()!.expires = '2026-02-30'; // invalid calendar date

		api.movePurchasedToPantry();
		assert.equal(api.kitchen.pantry[0]!.quantity, 7);
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(currentDraft()?.id, 'olive-oil');

		await api.cancelPantryEdit();
		assert.equal(currentDraft(), null);
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.pantry[0]!.quantity, 12);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(currentDraft(), null);
	} finally {
		harness.dispose();
	}
});

test('invalid pantry draft blocks restockPantryItems and other state-changing callers so stale drafts cannot overwrite restocked or added stock', async () => {
	const harness = createPantryHarness();
	try {
		const { api, focusedSelectors } = harness;
		const soonDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
		const base = dataMod.createNewUserState();
		base.pantry = [
			{
				id: 'milk',
				name: 'Milk',
				quantity: 0,
				unit: 'qt',
				category: 'Dairy',
				sample: true
			},
			{
				id: 'flour',
				name: 'Flour',
				quantity: 0,
				unit: 'lb',
				category: 'Baking'
			},
			{
				id: 'spinach',
				name: 'Spinach',
				quantity: 2,
				unit: 'bag',
				category: 'Produce',
				expires: soonDate
			}
		];
		base.recipes = [
			{
				id: 'crepes',
				title: 'Simple Crepes',
				description: 'Thin pancakes.',
				image: '',
				time: 15,
				servings: 2,
				difficulty: 'Easy',
				cuisine: 'French',
				tags: ['Quick'],
				ingredients: [{ name: 'Milk', quantity: 1, unit: 'qt' }],
				steps: ['Whisk and cook.'],
				nutrition: {
					calories: 220,
					fat: 6,
					saturatedFat: 3,
					sodium: 180,
					carbs: 32,
					fiber: 1,
					sugar: 4,
					protein: 8
				}
			}
		];
		api.kitchen = base;
		api.page = 'pantry';

		const currentDraft = () => api.pantryDraft;

		// Start editing depleted Milk (0 -> 2 qt) with an invalid Best before date
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.quantity = 2;
		currentDraft()!.expires = '2026-02-30';

		// Single-row and bulk restockPantryItems both stop without mutating pantry or shopping
		focusedSelectors.length = 0;
		api.restockPantryItems(['milk']);
		assert.equal(api.kitchen.pantry.length, 3);
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(currentDraft()?.id, 'milk');
		assert.equal(api.pantryEditSubmitted, true);
		assert.match(api.toast, /fix or cancel your unsaved pantry edit before restocking items/i);

		api.restockPantryItems();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(api.kitchen.pantry.length, 3);
		assert.equal(api.kitchen.shopping.length, 0);
		assert.ok(focusedSelectors.includes('.pantry-row.editing [aria-invalid="true"]'));

		// Other state-changing callers also stop while the draft is invalid:
		// 1) freshKitchen does not delete sample Milk while user is editing it
		api.freshKitchen();
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'milk'),
			true
		);
		assert.match(api.toast, /fix or cancel your unsaved pantry edit before clearing sample data/i);

		// 2) addIngredients stops without mutating Milk or discarding pantryInput
		api.modal = 'pantry';
		api.pantryInput = '1 qt Milk';
		await api.addIngredients();
		assert.equal(api.modal, '');
		assert.equal(api.pantryInput, '1 qt Milk');
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'milk')?.quantity, 0);

		// 3) shoppingFor, useFirstIngredients, cookFromPantry, and flushKitchen stop on invalid draft
		api.shoppingFor(api.kitchen.recipes, undefined, 'recipe:crepes');
		assert.equal(api.kitchen.shopping.length, 0);
		assert.equal(api.page, 'pantry');

		api.useFirstIngredients([api.kitchen.pantry[2]!]);
		assert.equal(api.page, 'pantry');
		assert.equal(api.prompt, '');

		api.cookFromPantry();
		assert.equal(api.page, 'pantry');
		assert.equal(api.prompt, '');

		await assert.rejects(
			() => api.flushKitchen(),
			/fix or cancel your unsaved pantry edit before switching accounts or households/i
		);

		// Fix the invalid date and save Milk (qty 2, promoted from sample); now restock only moves genuinely depleted Flour
		currentDraft()!.expires = '';
		const savedMilk = await api.savePantryEdit();
		assert.equal(savedMilk, true);
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'milk')?.quantity, 2);
		assert.equal(api.kitchen.pantry.find((item) => item.id === 'milk')?.sample, undefined);

		api.restockPantryItems();
		assert.deepEqual(
			api.kitchen.pantry.map((item) => ({ id: item.id, quantity: item.quantity })),
			[
				{ id: 'milk', quantity: 2 },
				{ id: 'spinach', quantity: 2 }
			]
		);
		assert.deepEqual(
			api.kitchen.shopping.map((item) => ({
				name: item.name,
				quantity: item.quantity,
				unit: item.unit,
				checked: item.checked
			})),
			[{ name: 'Flour', quantity: 1, unit: 'lb', checked: false }]
		);

		// Even when editing stocked Milk with an invalid negative quantity, restocked Flour marked purchased cannot be moved and later overwritten
		api.kitchen.shopping[0]!.checked = true;
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		currentDraft()!.quantity = -3;
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 1);
		assert.equal(
			api.kitchen.pantry.some((item) => item.name === 'Flour'),
			false
		);

		await api.cancelPantryEdit();
		api.movePurchasedToPantry();
		assert.equal(api.kitchen.shopping.length, 0);
		assert.deepEqual(
			api.kitchen.pantry.map((item) => ({ name: item.name, quantity: item.quantity })),
			[
				{ name: 'Milk', quantity: 2 },
				{ name: 'Spinach', quantity: 2 },
				{ name: 'Flour', quantity: 1 }
			]
		);
	} finally {
		harness.dispose();
	}
});

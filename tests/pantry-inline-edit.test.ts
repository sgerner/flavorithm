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
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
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
import * as modalPreloaderMod from '../src/lib/modal-preloader.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as stateSchemaMod from '../src/lib/state-schema.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import * as voiceControllerMod from '../src/lib/voice-controller.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';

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
		get pantryCategoryOverflow() { return pantryCategoryOverflow; },
		setPantryCategoryTabs: (el: HTMLDivElement | null) => { pantryCategoryTabs = el; },
		syncPantryCategoryOverflow,
		startPantryEdit,
		savePantryEdit,
		cancelPantryEdit,
		removePantryItem,
		clearDepletedPantryItems,
		shoppingFor,
		handlePantryInputKeydown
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
	readonly pantryCategoryOverflow: { left: boolean; right: boolean };
	setPantryCategoryTabs: (el: HTMLDivElement | null) => void;
	syncPantryCategoryOverflow: () => void;
	startPantryEdit: (item: AppState['pantry'][number]) => Promise<void>;
	savePantryEdit: (restoreFocus?: boolean) => Promise<boolean>;
	cancelPantryEdit: () => Promise<void>;
	removePantryItem: (item: AppState['pantry'][number]) => void;
	clearDepletedPantryItems: () => void;
	shoppingFor: (
		items: Recipe[],
		meals: AppState['meals'] | undefined,
		sourceKey: string,
		now?: Date
	) => void;
	handlePantryInputKeydown: (event: KeyboardEvent) => void;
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
			...focusMod,
			activeFocusedElement: () => null,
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
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/planner.ts': plannerMod,
		'#lib/data.ts': dataMod,
		'#lib/domain.ts': domainMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-workflows.ts': workflowsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/butler.ts': butlerMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/voice-controller.ts': voiceControllerMod,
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

		// Open row A, rename to 'black beans', clear quantity (should retain 2), and switch directly to row B
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		assert.equal(api.pantryDraft?.id, 'beans-row');
		assert.equal(api.pantryDraft?.name, '15-oz cans black beans');
		assert.ok(focusedSelectors.includes('.pantry-row.editing .pantry-name-input'));

		api.pantryDraft!.name = '  black beans  ';
		api.pantryDraft!.quantity = '';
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

test('blank quantity preserves prior stock, explicit 0 depletes stock, and Cancel/Escape roll back active-row edits', async () => {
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

		// 1. Blank quantity falls back to existing stock; the name remains required.
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = '   ';
		api.pantryDraft!.quantity = null;
		await api.savePantryEdit();
		assert.ok(currentDraft());
		api.pantryDraft!.name = 'Greek yogurt';
		await api.savePantryEdit();
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 2. Cancel rolls back unsaved edits on active row
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = 'Plain kefir';
		api.pantryDraft!.quantity = 9;
		await api.cancelPantryEdit();
		assert.equal(currentDraft(), null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 3. Escape key inside pantry edit input rolls back unsaved edits
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.name = 'Sour cream';
		api.pantryDraft!.quantity = 1;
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
		assert.equal(api.pantryDraft, null);
		assert.equal(api.kitchen.pantry[0]!.name, 'Greek yogurt');
		assert.equal(api.kitchen.pantry[0]!.quantity, 3);

		// 4. Explicit '0' saves 0 so the row is marked Depleted while preserving the prior positive 3-cup baseline
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal(api.kitchen.pantry[0]!.restockQuantity, 3);

		// 5. Updating quantity to a new positive value updates restockQuantity, and incompatible unit on 0 clears stale baseline
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '500';
		api.pantryDraft!.unit = 'g';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 500);
		assert.equal(api.kitchen.pantry[0]!.restockQuantity, 500);

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		api.pantryDraft!.unit = 'kg';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal(api.kitchen.pantry[0]!.restockQuantity, 0.5);

		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = '0';
		api.pantryDraft!.unit = 'tub';
		await api.savePantryEdit();
		assert.equal(api.kitchen.pantry[0]!.quantity, 0);
		assert.equal('restockQuantity' in api.kitchen.pantry[0]!, false);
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

test('inline pantry edits, lot deletions, and depleted clears retire checked rows on positive stock increases and sync active meal and recipe:* scopes while skipping checked-only historical scopes', async () => {
	const harness = createPantryHarness();
	try {
		const { api } = harness;
		const risotto: Recipe = {
			...structuredClone(dataMod.seedRecipes[0]!),
			id: 'risotto',
			title: 'Mushroom Risotto',
			servings: 2,
			ingredients: [
				{ name: 'arborio rice', quantity: 2, unit: 'cup' },
				{ name: 'broth', quantity: 4, unit: 'cup' }
			],
			saved: true
		};
		const archivedSoup: Recipe = {
			...structuredClone(dataMod.seedRecipes[0]!),
			id: 'archived-soup',
			title: 'Archived Soup',
			servings: 2,
			ingredients: [{ name: 'arborio rice', quantity: 3, unit: 'cup' }],
			saved: true
		};
		api.kitchen = {
			...dataMod.createNewUserState(),
			recipes: [risotto, archivedSoup],
			pantry: [
				{ id: 'p-rice', name: 'arborio rice', quantity: 0.5, unit: 'cup', category: 'Grains' },
				{ id: 'p-broth', name: 'broth', quantity: 4, unit: 'cup', category: 'Canned & jarred' }
			],
			meals: [
				{
					id: 'm-risotto',
					date: '2099-12-09',
					slot: 'Dinner',
					recipeId: 'risotto',
					servings: 2
				}
			],
			shopping: [
				{
					id: 'checked-week-rice',
					name: 'arborio rice',
					quantity: 1,
					unit: 'cup',
					checked: true,
					sourceKey: 'week:2099-12-07'
				},
				{
					id: 'unchecked-week-rice',
					name: 'arborio rice',
					quantity: 0.5,
					unit: 'cup',
					checked: false,
					sourceKey: 'week:2099-12-07'
				},
				{
					id: 'checked-rec-rice',
					name: 'arborio rice',
					quantity: 1,
					unit: 'cup',
					checked: true,
					sourceKey: 'recipe:risotto'
				},
				{
					id: 'unchecked-rec-rice',
					name: 'arborio rice',
					quantity: 0.5,
					unit: 'cup',
					checked: false,
					sourceKey: 'recipe:risotto'
				},
				// Checked-only historical scopes must remain archived across pantry mutations
				{
					id: 'hist-recipe-checked',
					name: 'garlic',
					quantity: 2,
					unit: 'clove',
					checked: true,
					sourceKey: 'recipe:archived-soup'
				},
				{
					id: 'hist-week-checked',
					name: 'onion',
					quantity: 1,
					unit: 'each',
					checked: true,
					sourceKey: 'week:2025-05-05'
				},
				{
					id: 'hist-range-checked',
					name: 'celery',
					quantity: 1,
					unit: 'bunch',
					checked: true,
					sourceKey: 'range:2025-05-12..2025-05-15'
				}
			]
		};

		// 1. Positive inline pantry edit (+1.5 cup -> 2.0 cup) retires 1 cup checked rows per scope and clears unchecked rice in both week and recipe:risotto scopes
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = 2;
		assert.equal(await api.savePantryEdit(false), true);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-week-rice'),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.id === 'checked-rec-rice'),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === 'week:2099-12-07' && !item.checked),
			false
		);
		assert.equal(
			api.kitchen.shopping.some((item) => item.sourceKey === 'recipe:risotto' && !item.checked),
			false
		);

		// 2. Depleting rice to 0 and calling clearDepletedPantryItems restores 2-cup deficits in both active scopes while keeping checked-only historical scopes untouched
		await api.startPantryEdit(api.kitchen.pantry[0]!);
		api.pantryDraft!.quantity = 0;
		assert.equal(await api.savePantryEdit(false), true);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'week:2099-12-07' && item.name === 'arborio rice'
			)?.quantity,
			2
		);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'recipe:risotto' && item.name === 'arborio rice'
			)?.quantity,
			2
		);

		api.clearDepletedPantryItems();
		assert.equal(
			api.kitchen.pantry.some((item) => item.id === 'p-rice'),
			false
		);

		// 3. Deleting broth lot via removePantryItem immediately adds 4 cups broth to both active week and recipe:risotto scopes
		api.removePantryItem(api.kitchen.pantry.find((item) => item.id === 'p-broth')!);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'week:2099-12-07' && item.name === 'broth' && !item.checked
			)?.quantity,
			4
		);
		assert.equal(
			api.kitchen.shopping.find(
				(item) => item.sourceKey === 'recipe:risotto' && item.name === 'broth' && !item.checked
			)?.quantity,
			4
		);

		// Checked-only historical recipe:*, week:*, and range:* scopes never sprouted unchecked rows
		assert.deepEqual(
			api.kitchen.shopping
				.filter((item) => item.sourceKey === 'recipe:archived-soup')
				.map((item) => item.id),
			['hist-recipe-checked']
		);
		assert.deepEqual(
			api.kitchen.shopping
				.filter((item) => item.sourceKey === 'week:2025-05-05')
				.map((item) => item.id),
			['hist-week-checked']
		);
		assert.deepEqual(
			api.kitchen.shopping
				.filter((item) => item.sourceKey === 'range:2025-05-12..2025-05-15')
				.map((item) => item.id),
			['hist-range-checked']
		);
	} finally {
		harness.dispose();
	}
});

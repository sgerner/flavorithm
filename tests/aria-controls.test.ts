import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import { compile, parse, type AST } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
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
import * as focusMod from '../src/lib/focus.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import type { SyncConflict } from '../src/lib/offline-sync.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';
import {
	accessibleName,
	accessibleText,
	assertUniqueIds,
	hasClass,
	parseHtml,
	queryAll,
	visibleText,
	type HtmlElement
} from './helpers/html-aria.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as Record<string, unknown>;
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

function readRepoFile(relativePath: string): string {
	return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

function compileServerComponent(source: string, filename: string): string {
	const compiled = compile(source, { filename, generate: 'server' });
	assert.equal(
		compiled.warnings.length,
		0,
		`expected 0 Svelte compiler warnings for ${filename}, got: ${JSON.stringify(compiled.warnings)}`
	);
	return ts.transpileModule(compiled.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
}

function loadServerComponent(
	serverJs: string,
	modMap: Record<string, unknown>,
	extraGlobals: Record<string, unknown> = {}
): any {
	const exports: { default?: any } = {};
	const sandbox: Record<string, unknown> = {
		exports,
		require: (id: string) => {
			if (id in modMap) return modMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			if (id.startsWith('#lib/')) {
				return nodeRequire(
					new URL(`../src/lib/${id.slice('#lib/'.length)}`, import.meta.url).pathname
				);
			}
			throw new Error(`Unexpected SSR dependency ${id}`);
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
		crypto,
		console,
		encodeURIComponent,
		decodeURIComponent,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		localStorage: {
			getItem: () => null,
			setItem: () => {},
			removeItem: () => {},
			clear: () => {}
		},
		window: { location: { assign: () => {}, reload: () => {} } },
		navigator: { onLine: true },
		...extraGlobals
	};
	sandbox.globalThis = sandbox;
	runInNewContext(serverJs, sandbox);
	return exports.default;
}

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

const toggleSource = readRepoFile('src/lib/components/ToggleButton.svelte');
const disclosureSource = readRepoFile('src/lib/components/DisclosureButton.svelte');
const dialogCloseSource = readRepoFile('src/lib/components/DialogCloseButton.svelte');
const modalDialogSource = readRepoFile('src/lib/components/ModalDialog.svelte');
const mobileDrawerSource = readRepoFile('src/lib/components/MobileDrawer.svelte');
const formFieldSource = readRepoFile('src/lib/components/FormField.svelte');
const pantryViewSource = readRepoFile('src/lib/components/PantryView.svelte');
const shoppingViewSource = readRepoFile('src/lib/components/ShoppingView.svelte');

const coreModMap: Record<string, unknown> = {
	svelte,
	'svelte/animate': svelteAnimate,
	'svelte/internal/client': svelteClient,
	'svelte/internal/disclose-version': {},
	'svelte/internal/server': svelteServer,
	'@lucide/svelte': iconProxy,
	'#lib/action-labels.ts': actionLabelsMod,
	'#lib/aria-labels.ts': ariaLabelsMod,
	'#lib/domain.ts': domainMod,
	'#lib/focus.ts': {
		...focusMod,
		activeFocusedElement: () => null,
		focusTrap: () => ({}),
		busyAction: () => ({}),
		focusHandoff: () => ({})
	},
	'#lib/kitchen-workflows.ts': workflowsMod,
	'#lib/list-editors.ts': listEditorsMod,
	'#lib/recipe-collection.ts': recipeCollectionMod,
	'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
	'#lib/motion.ts': {
		backdropMotion: () => ({}),
		dialogMotion: () => ({}),
		revealMotion: () => ({}),
		fadeMotion: () => ({}),
		motionDuration: () => 0,
		prefersReducedMotion: () => true
	}
};

const DialogCloseButtonServer = loadServerComponent(
	compileServerComponent(dialogCloseSource, 'DialogCloseButton.svelte'),
	coreModMap
);
coreModMap['#lib/components/DialogCloseButton.svelte'] = {
	__esModule: true,
	default: DialogCloseButtonServer
};

const ToggleButtonServer = loadServerComponent(
	compileServerComponent(toggleSource, 'ToggleButton.svelte'),
	coreModMap
);
const DisclosureButtonServer = loadServerComponent(
	compileServerComponent(disclosureSource, 'DisclosureButton.svelte'),
	coreModMap
);
const ModalDialogServer = loadServerComponent(
	compileServerComponent(modalDialogSource, 'ModalDialog.svelte'),
	coreModMap
);
const MobileDrawerServer = loadServerComponent(
	compileServerComponent(mobileDrawerSource, 'MobileDrawer.svelte'),
	coreModMap
);
const FormFieldServer = loadServerComponent(
	compileServerComponent(formFieldSource, 'FormField.svelte'),
	coreModMap
);

const baseModMap: Record<string, unknown> = {
	...coreModMap,
	'#lib/components/ModalDialog.svelte': { __esModule: true, default: ModalDialogServer },
	'#lib/components/MobileDrawer.svelte': { __esModule: true, default: MobileDrawerServer },
	'#lib/components/FormField.svelte': { __esModule: true, default: FormFieldServer }
};

const PantryViewServer = loadServerComponent(
	compileServerComponent(pantryViewSource, 'src/lib/components/PantryView.svelte'),
	{
		...baseModMap,
		'#lib/components/DisclosureButton.svelte': {
			__esModule: true,
			default: DisclosureButtonServer
		},
		'#lib/components/ToggleButton.svelte': { __esModule: true, default: ToggleButtonServer }
	}
);
const ShoppingViewServer = loadServerComponent(
	compileServerComponent(shoppingViewSource, 'src/lib/components/ShoppingView.svelte'),
	baseModMap
);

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
	assert.equal(
		compile(toggleSource, { filename: 'ToggleButton.svelte', generate: 'client' }).warnings.length,
		0
	);
	assert.equal(
		compile(disclosureSource, { filename: 'DisclosureButton.svelte', generate: 'client' }).warnings
			.length,
		0
	);

	const unpressedDoc = parseHtml(
		render(ToggleButtonServer, { props: { pressed: false, class: 'pill' } }).body
	);
	const unpressedBtn = queryAll(unpressedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(unpressedBtn.attrs.get('type'), 'button');
	assert.equal(unpressedBtn.attrs.get('aria-pressed'), 'false');
	assert.equal(unpressedBtn.attrs.has('aria-label'), false);
	assert.equal(unpressedBtn.attrs.get('class'), 'pill');

	const pressedDoc = parseHtml(
		render(ToggleButtonServer, {
			props: { pressed: true, label: 'Dark color mode', type: 'submit' }
		}).body
	);
	const pressedBtn = queryAll(pressedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(pressedBtn.attrs.get('type'), 'submit');
	assert.equal(pressedBtn.attrs.get('aria-pressed'), 'true');
	assert.equal(pressedBtn.attrs.get('aria-label'), 'Dark color mode');

	const collapsedDoc = parseHtml(
		render(DisclosureButtonServer, { props: { expanded: false } }).body
	);
	const collapsedBtn = queryAll(collapsedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(collapsedBtn.attrs.get('type'), 'button');
	assert.equal(collapsedBtn.attrs.get('aria-expanded'), 'false');
	assert.equal(collapsedBtn.attrs.has('aria-controls'), false);
	assert.equal(collapsedBtn.attrs.has('aria-label'), false);

	const expandedDoc = parseHtml(
		render(DisclosureButtonServer, {
			props: { expanded: true, controls: 'conflict-panel', label: 'Review changes' }
		}).body
	);
	const expandedBtn = queryAll(expandedDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(expandedBtn.attrs.get('aria-expanded'), 'true');
	assert.equal(expandedBtn.attrs.get('aria-controls'), 'conflict-panel');
	assert.equal(expandedBtn.attrs.get('aria-label'), 'Review changes');
});

test('RecipeDetail renders ToggleButton cooking steps with invariant zero-padded names and preserves fadeMotion on both branches', () => {
	const detailSource = readRepoFile('src/lib/components/RecipeDetail.svelte');
	const detailAst: AST.Root = parse(detailSource, { modern: true });

	// Verify both #if and :else visual spans inside .steps-list retain fadeMotion transitions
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

	const RecipeDetailServer = loadServerComponent(
		compileServerComponent(detailSource, 'RecipeDetail.svelte'),
		{
			...baseModMap,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-detail.ts': recipeDetailMod,
			'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
			'#lib/components/ToggleButton.svelte': { __esModule: true, default: ToggleButtonServer }
		}
	);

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
		filterByCuisine: () => {},
		filterByTag: () => {},
		busy: false
	};

	const unpressedDoc = parseHtml(
		render(RecipeDetailServer, { props: { ...baseProps, completedSteps: [] } }).body
	);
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

	const pressedDoc = parseHtml(
		render(RecipeDetailServer, { props: { ...baseProps, completedSteps: [0, 9] } }).body
	);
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

	// Cuisine and tag badges render accessible buttons with aria-pressed and active state while Hidden stays static
	const inactiveCuisineBtn = queryAll(
		unpressedDoc,
		(el) => el.tag === 'button' && hasClass(el, 'cuisine-badge')
	)[0];
	assert.ok(inactiveCuisineBtn, 'expected .cuisine-badge button in RecipeDetail');
	assert.equal(inactiveCuisineBtn.attrs.get('type'), 'button');
	assert.equal(inactiveCuisineBtn.attrs.get('aria-pressed'), 'false');
	assert.equal(hasClass(inactiveCuisineBtn, 'active'), false);
	assert.equal(accessibleName(inactiveCuisineBtn, unpressedIds), 'Italian');

	const inactiveTagBtn = queryAll(
		unpressedDoc,
		(el) => el.tag === 'button' && hasClass(el, 'recipe-badge')
	)[0];
	assert.ok(inactiveTagBtn, 'expected .recipe-badge tag button in RecipeDetail');
	assert.equal(inactiveTagBtn.attrs.get('type'), 'button');
	assert.equal(inactiveTagBtn.attrs.get('aria-pressed'), 'false');
	assert.equal(hasClass(inactiveTagBtn, 'active'), false);
	assert.equal(accessibleName(inactiveTagBtn, unpressedIds), 'Bread');

	const activeBadgesDoc = parseHtml(
		render(RecipeDetailServer, {
			props: {
				...baseProps,
				recipe: { ...recipe, hidden: true },
				activeCuisine: '  italian ',
				activeTags: ['BREAD']
			}
		}).body
	);
	const activeBadgesIds = assertUniqueIds(activeBadgesDoc);
	const activeCuisineBtn = queryAll(
		activeBadgesDoc,
		(el) => el.tag === 'button' && hasClass(el, 'cuisine-badge')
	)[0]!;
	assert.equal(activeCuisineBtn.attrs.get('aria-pressed'), 'true');
	assert.equal(hasClass(activeCuisineBtn, 'active'), true);
	assert.equal(accessibleName(activeCuisineBtn, activeBadgesIds), 'Italian');

	const activeTagBtn = queryAll(
		activeBadgesDoc,
		(el) => el.tag === 'button' && hasClass(el, 'recipe-badge')
	)[0]!;
	assert.equal(activeTagBtn.attrs.get('aria-pressed'), 'true');
	assert.equal(hasClass(activeTagBtn, 'active'), true);
	assert.equal(accessibleName(activeTagBtn, activeBadgesIds), 'Bread');

	const staticHiddenBadge = queryAll(
		activeBadgesDoc,
		(el) => el.tag === 'li' && hasClass(el, 'recipe-badge')
	)[0];
	assert.ok(staticHiddenBadge, 'expected static <li class="recipe-badge">Hidden</li>');
	assert.equal(visibleText(staticHiddenBadge), 'Hidden');

	// Omitting filterByCuisine and filterByTag renders static non-interactive span pills without aria-pressed
	const staticBadgesDoc = parseHtml(
		render(RecipeDetailServer, {
			props: {
				...baseProps,
				filterByCuisine: undefined,
				filterByTag: undefined
			}
		}).body
	);
	assertUniqueIds(staticBadgesDoc);
	assert.equal(
		queryAll(staticBadgesDoc, (el) => el.tag === 'button' && hasClass(el, 'cuisine-badge')).length,
		0
	);
	assert.equal(
		queryAll(staticBadgesDoc, (el) => el.tag === 'button' && hasClass(el, 'recipe-badge')).length,
		0
	);
	const staticCuisineSpan = queryAll(
		staticBadgesDoc,
		(el) => el.tag === 'span' && hasClass(el, 'cuisine-badge')
	)[0];
	assert.ok(
		staticCuisineSpan,
		'expected static <span class="cuisine-badge"> when filterByCuisine omitted'
	);
	assert.equal(staticCuisineSpan.attrs.get('aria-pressed'), undefined);
	assert.equal(visibleText(staticCuisineSpan), 'Italian');
	const staticTagSpan = queryAll(
		staticBadgesDoc,
		(el) => el.tag === 'span' && hasClass(el, 'recipe-badge')
	)[0];
	assert.ok(staticTagSpan, 'expected static <span class="recipe-badge"> when filterByTag omitted');
	assert.equal(staticTagSpan.attrs.get('aria-pressed'), undefined);
	assert.equal(visibleText(staticTagSpan), 'Bread');
});

test('SyncStatus renders DisclosureButton synchronized to reviewOpen without duplicate $effect gating', () => {
	const syncSource = readRepoFile('src/lib/components/SyncStatus.svelte');
	const syncAst: AST.Root = parse(syncSource, { modern: true });

	// Confirm SyncStatus does not duplicate reviewOpen gating with an $effect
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

	const scriptEnd = syncSource.indexOf('</script>', syncSource.indexOf('<script lang="ts">'));
	const hookedSyncSource =
		syncSource.slice(0, scriptEnd) +
		`\n\t(globalThis as any).__onSyncStatusInit?.({ setReview: (v: boolean) => { review = v; } });\n` +
		syncSource.slice(scriptEnd);

	const syncServerJs = compileServerComponent(hookedSyncSource, 'SyncStatus.svelte');
	const sampleConflict: SyncConflict = {
		path: 'kitchen.preferences.diet',
		local: 'Vegetarian',
		remote: 'Mediterranean'
	};
	const emptyKitchen = dataMod.createInitialState();

	const renderSync = (opts: { conflicts: SyncConflict[]; initialReview: boolean }) => {
		const SyncStatusServer = loadServerComponent(
			syncServerJs,
			{
				...baseModMap,
				'#lib/components/DisclosureButton.svelte': {
					__esModule: true,
					default: DisclosureButtonServer
				}
			},
			{
				__onSyncStatusInit: (api: { setReview: (v: boolean) => void }) => {
					api.setReview(opts.initialReview);
				}
			}
		);
		return parseHtml(
			render(SyncStatusServer, {
				props: {
					kitchen: emptyKitchen,
					online: true,
					ready: true,
					pending: true,
					syncing: false,
					conflicts: opts.conflicts,
					retry: () => {},
					resolve: () => {},
					exportPending: () => {}
				}
			}).body
		);
	};

	// Collapsed state: aria-expanded="false", no aria-controls, no .sync-review
	const collapsedDoc = renderSync({ conflicts: [sampleConflict], initialReview: false });
	const collapsedIds = assertUniqueIds(collapsedDoc);
	const collapsedBtn = queryAll(collapsedDoc, (el) => el.tag === 'button')[0];
	assert.ok(collapsedBtn);
	assert.equal(collapsedBtn.attrs.get('type'), 'button');
	assert.equal(collapsedBtn.attrs.get('aria-expanded'), 'false');
	assert.equal(collapsedBtn.attrs.has('aria-controls'), false);
	assert.equal(accessibleName(collapsedBtn, collapsedIds), 'Review changes');
	assert.equal(queryAll(collapsedDoc, (el) => hasClass(el, 'sync-review')).length, 0);

	// Expanded state: aria-expanded="true", aria-controls resolves to .sync-review id, invariant label
	const expandedDoc = renderSync({ conflicts: [sampleConflict], initialReview: true });
	const expandedIds = assertUniqueIds(expandedDoc);
	const expandedBtns = queryAll(expandedDoc, (el) => el.tag === 'button');
	const disclosureBtn = expandedBtns[0]!;
	assert.equal(disclosureBtn.attrs.get('aria-expanded'), 'true');
	assert.equal(accessibleName(disclosureBtn, expandedIds), 'Review changes');
	const controlsId = disclosureBtn.attrs.get('aria-controls');
	assert.ok(controlsId, 'expanded DisclosureButton must set aria-controls');
	const reviewPanel = expandedIds.get(controlsId);
	assert.ok(reviewPanel, 'aria-controls target must exist in rendered DOM');
	assert.equal(hasClass(reviewPanel, 'sync-review'), true);

	// Empty conflicts with review=true: single reviewOpen $derived keeps .sync-review closed
	const resolvedDoc = renderSync({ conflicts: [], initialReview: true });
	assertUniqueIds(resolvedDoc);
	assert.equal(queryAll(resolvedDoc, (el) => hasClass(el, 'sync-review')).length, 0);
});

test('+page.svelte renders unique ids, valid aria-labelledby groups, explicit pantry labels, and distinct dark-mode toggle names', () => {
	const rawPageSource = readRepoFile('src/routes/+page.svelte');
	const instanceStart = rawPageSource.indexOf('<script lang="ts">');
	const instanceEnd = rawPageSource.indexOf('</script>', instanceStart);
	const hookedPageSource =
		rawPageSource.slice(0, instanceEnd) +
		`
	(globalThis as any).__onAriaPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		set page(v: string) { page = v; },
		set showHiddenRecipes(v: boolean) { showHiddenRecipes = v; },
		set hideConflictingRecipes(v: boolean) { hideConflictingRecipes = v; },
		set filter(v: string) { filter = v; },
		set query(v: string) { query = v; },
		set selectedCuisine(v: string) { selectedCuisine = v; },
		set selectedTags(v: string[]) { selectedTags = v; },
		set selectedId(v: string | null) { selectedId = v; },
		setRecipeDetailComponentForTest: (component: unknown) => {
			RecipeDetailComponent = component as typeof RecipeDetailComponent;
		},
		set modal(v: string) { modal = v; },
		set pantryQuery(v: string) { pantryQuery = v; },
		set pantryDraft(v: typeof pantryDraft) { pantryDraft = v; },
		set editingShoppingId(v: string) { editingShoppingId = v; },
		set editingShoppingDraft(v: typeof editingShoppingDraft) { editingShoppingDraft = v; }
	});
` +
		rawPageSource.slice(instanceEnd);

	const pageServerJs = compileServerComponent(hookedPageSource, 'src/routes/+page.svelte');

	type PageHarness = {
		kitchen: AppState;
		page: string;
		showHiddenRecipes: boolean;
		hideConflictingRecipes: boolean;
		filter: string;
		query: string;
		selectedCuisine: string;
		selectedTags: string[];
		selectedId: string | null;
		setRecipeDetailComponentForTest: (component: unknown) => void;
		modal: string;
		pantryQuery: string;
		pantryDraft: {
			id: string;
			name?: string;
			quantity: number;
			unit: string;
			category: string;
			expires: string;
		} | null;
		editingShoppingId: string;
		editingShoppingDraft: {
			id: string;
			name: string;
			quantity: number | null;
			unit: string;
		} | null;
	};

	const SearchPickerServer = loadServerComponent(
		compileServerComponent(
			readRepoFile('src/lib/components/SearchPicker.svelte'),
			'SearchPicker.svelte'
		),
		{ ...baseModMap, '#lib/search-picker.ts': searchPickerMod }
	);
	const RecipeDetailPageServer = loadServerComponent(
		compileServerComponent(
			readRepoFile('src/lib/components/RecipeDetail.svelte'),
			'RecipeDetail.svelte'
		),
		{
			...baseModMap,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-detail.ts': recipeDetailMod,
			'#lib/discovery.ts': discoveryMod,
			'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
			'#lib/components/ToggleButton.svelte': { __esModule: true, default: ToggleButtonServer }
		}
	);

	const renderPage = (setup: (api: PageHarness) => void) => {
		const PageServer = loadServerComponent(
			pageServerJs,
			{
				...baseModMap,
				'#lib/aria-labels.ts': ariaLabelsMod,
				'#lib/cover-upload.ts': coverUploadMod,
				'#lib/recipe-cover.ts': coverMod,
				'#lib/planner.ts': plannerMod,
				'#lib/data.ts': dataMod,
				'#lib/domain.ts': domainMod,
				'#lib/import-session.ts': importSessionMod,
				'#lib/kitchen-workflows.ts': workflowsMod,
				'#lib/list-editors.ts': listEditorsMod,
				'#lib/discovery.ts': discoveryMod,
				'#lib/recipe-collection.ts': recipeCollectionMod,
				'#lib/recipe-detail.ts': recipeDetailMod,
				'#lib/recipe-draft.ts': recipeDraftMod,
				'#lib/recipe-scraper.ts': scraperMod,
				'#lib/search-picker.ts': searchPickerMod,
				'#lib/recipe-subflows.ts': recipeSubflowsMod,
				'#lib/butler.ts': butlerMod,
				'#lib/butler-actions.ts': butlerActionsMod,
				'#lib/butler-chat.ts': butlerChatMod,
				'#lib/status.ts': statusMod,
				'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
				'#lib/voice-config.ts': voiceConfigMod,
				'#lib/ai-connections.ts': aiConnectionsMod,
				'#lib/client-workflows.ts': clientWorkflowsMod,
				'#lib/guest-storage.ts': guestMod,
				'#lib/client-sync.ts': syncMod,
				'#lib/components/ToggleButton.svelte': { __esModule: true, default: ToggleButtonServer },
				'#lib/components/SearchPicker.svelte': {
					__esModule: true,
					default: SearchPickerServer
				},
				'#lib/components/DisclosureButton.svelte': {
					__esModule: true,
					default: DisclosureButtonServer
				},
				'#lib/components/RecipeDetail.svelte': {
					__esModule: true,
					default: RecipeDetailPageServer
				},
				'#lib/components/ButlerChat.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/RecipeEditor.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/SyncStatus.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/StatusRegion.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/AIConnection.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/PantryView.svelte': { __esModule: true, default: PantryViewServer },
				'#lib/components/ShoppingView.svelte': { __esModule: true, default: ShoppingViewServer },
				'#lib/components/VoiceSettings.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/AccountDialogs.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/HouseholdDialogs.svelte': { __esModule: true, default: noopComponent },
				'#lib/components/RecipeImport.svelte': {
					__esModule: true,
					default: noopComponent,
					emptyImportSession: importSessionMod.emptyImportSession
				}
			},
			{
				__onAriaPageInit: (api: PageHarness) => {
					api.setRecipeDetailComponentForTest(RecipeDetailPageServer);
					setup(api);
				}
			}
		);
		return parseHtml(
			render(PageServer, {
				props: { data: { authMode: 'local', loginUrl: null, logoutUrl: null } }
			}).body
		);
	};

	// 1. Discover + Settings modal in light & dark mode: filter group, theme grid, and 3 distinct dark-mode controls
	for (const dark of [false, true]) {
		const settingsDoc = renderPage((api) => {
			api.page = 'discover';
			api.modal = 'settings';
			api.showHiddenRecipes = dark;
			api.kitchen.preferences.dark = dark;
			api.kitchen.preferences.theme = 'nosh';
		});
		const settingsIds = assertUniqueIds(settingsDoc);

		const filterGroup = queryAll(
			settingsDoc,
			(el) => el.attrs.get('role') === 'group' && el.attrs.get('aria-label') === 'Filter recipes'
		)[0];
		assert.ok(filterGroup, 'expected Filter recipes role="group"');
		const filterButtons = queryAll(filterGroup, (el) => el.tag === 'button');
		const hiddenBtn = filterButtons.find((btn) => btn.attrs.get('data-filter') === 'hidden');
		assert.ok(hiddenBtn, 'expected Hidden recipes ToggleButton');
		assert.equal(accessibleName(hiddenBtn, settingsIds), 'Hidden recipes');
		assert.equal(hiddenBtn.attrs.get('aria-pressed'), String(dark));

		const sortSelect = settingsIds.get('recipe-sort-select');
		assert.ok(sortSelect, 'expected #recipe-sort-select in recipe toolbar');
		const toolbarCombobox = queryAll(
			settingsDoc,
			(el) => el.tag === 'input' && el.attrs.get('role') === 'combobox'
		)[0];
		assert.ok(toolbarCombobox, 'expected SearchPicker combobox in recipe toolbar');

		const themeGroup = queryAll(
			settingsDoc,
			(el) => el.attrs.get('role') === 'group' && el.attrs.get('aria-label') === 'Color theme'
		)[0];
		assert.ok(themeGroup, 'expected Color theme role="group"');
		const themeButtons = queryAll(themeGroup, (el) => el.tag === 'button');
		assert.ok(themeButtons.length >= 4);
		const noshBtn = themeButtons.find((btn) => accessibleName(btn, settingsIds) === 'nosh');
		assert.ok(noshBtn);
		assert.equal(noshBtn.attrs.get('aria-pressed'), 'true');

		const bottomNav = queryAll(settingsDoc, (el) => hasClass(el, 'bottom-nav'))[0]!;
		const topbarActions = queryAll(settingsDoc, (el) => hasClass(el, 'topbar-actions'))[0]!;
		const settingsSection = queryAll(settingsDoc, (el) => hasClass(el, 'settings-section'))[0]!;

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
	}

	// 2. Pantry view (read-only & inline editing): unique ids, expiry/category groups, aria-labelledby targets, explicit <label for> bindings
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

	const pantryReadOnlyDoc = renderPage((api) => {
		api.page = 'pantry';
		api.kitchen.pantry = structuredClone(samplePantry);
	});
	const readOnlyIds = assertUniqueIds(pantryReadOnlyDoc);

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
	const pantryEditDoc = renderPage((api) => {
		api.page = 'pantry';
		api.pantryQuery = 'olive';
		api.kitchen.pantry = structuredClone(samplePantry);
		api.pantryDraft = {
			id: 'olive oil#1',
			name: 'Olive oil',
			quantity: 2,
			unit: 'tbsp',
			category: 'Oils',
			expires: soonDate
		};
	});
	const editIds = assertUniqueIds(pantryEditDoc);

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

	// 3. Shopping view (read-only & inline editing): unique ids, Done + Cancel + Remove controls, and labeled inputs
	const shoppingEditDoc = renderPage((api) => {
		api.page = 'shopping';
		api.kitchen.shopping = [
			{
				id: 'avocado#week',
				name: 'Avocado',
				quantity: 2,
				unit: 'each',
				checked: false,
				sourceKey: 'week:2026-10-19'
			},
			{
				id: 'potato#week',
				name: 'Baby potatoes',
				quantity: 2,
				unit: 'lb',
				checked: true,
				sourceKey: 'week:2026-10-19',
				requirementKey: 'baby potato::mass',
				requirementQuantity: 907.18474,
				customized: true
			}
		];
		api.editingShoppingId = 'avocado#week';
		api.editingShoppingDraft = {
			id: 'avocado#week',
			name: 'Avocado',
			quantity: 3,
			unit: 'bag'
		};
	});
	const shoppingIds = assertUniqueIds(shoppingEditDoc);

	const shoppingForm = queryAll(shoppingEditDoc, (el) => hasClass(el, 'shopping-edit-form'))[0];
	assert.ok(shoppingForm, 'expected .shopping-edit-form');
	const doneBtn = queryAll(shoppingForm, (el) => hasClass(el, 'shopping-done-button'))[0];
	const cancelBtn = queryAll(shoppingForm, (el) => hasClass(el, 'shopping-cancel-button'))[0];
	const removeBtn = queryAll(shoppingForm, (el) => hasClass(el, 'shopping-remove-button'))[0];
	assert.ok(doneBtn && accessibleName(doneBtn, shoppingIds) === 'Done');
	assert.ok(cancelBtn && accessibleName(cancelBtn, shoppingIds) === 'Cancel');
	assert.ok(removeBtn && accessibleName(removeBtn, shoppingIds) === 'Remove Avocado');

	const shoppingFieldsGroup = queryAll(
		shoppingForm,
		(el) => hasClass(el, 'shopping-edit-fields') && el.attrs.get('role') === 'group'
	)[0];
	assert.ok(shoppingFieldsGroup, 'expected .shopping-edit-fields[role="group"]');
	assert.equal(accessibleName(shoppingFieldsGroup, shoppingIds), 'Avocado');

	const shoppingLabelsByFor = new Map<string, HtmlElement[]>();
	for (const label of queryAll(shoppingEditDoc, (el) => el.tag === 'label')) {
		const target = label.attrs.get('for');
		if (!target) continue;
		const list = shoppingLabelsByFor.get(target) ?? [];
		list.push(label);
		shoppingLabelsByFor.set(target, list);
	}
	const shoppingInputs = queryAll(shoppingFieldsGroup, (el) => el.tag === 'input').map((input) => {
		const inputId = input.attrs.get('id');
		assert.ok(inputId, 'each shopping edit input must have an id');
		const matching = shoppingLabelsByFor.get(inputId) ?? [];
		assert.equal(matching.length, 1);
		return {
			type: input.attrs.get('type'),
			visibleLabel: visibleText(matching[0]!),
			accessibleLabel: accessibleText(matching[0]!),
			dataName: input.attrs.get('data-shopping-name'),
			dataQuantity: input.attrs.get('data-shopping-quantity'),
			dataUnit: input.attrs.get('data-shopping-unit')
		};
	});
	assert.deepEqual(shoppingInputs, [
		{
			type: 'text',
			visibleLabel: 'Item',
			accessibleLabel: 'Item name for Avocado',
			dataName: 'avocado#week',
			dataQuantity: undefined,
			dataUnit: undefined
		},
		{
			type: 'number',
			visibleLabel: 'Quantity',
			accessibleLabel: 'Quantity of Avocado',
			dataName: undefined,
			dataQuantity: 'avocado#week',
			dataUnit: undefined
		},
		{
			type: 'text',
			visibleLabel: 'Unit',
			accessibleLabel: 'Unit for Avocado',
			dataName: undefined,
			dataQuantity: undefined,
			dataUnit: 'avocado#week'
		}
	]);

	// 4. Discover with multi-filter SearchPicker and open RecipeDetail mounted simultaneously
	const multiFilterDetailDoc = renderPage((api) => {
		const baseRecipe = structuredClone(dataMod.seedRecipes[0]!);
		api.page = 'discover';
		api.kitchen.preferences.allergies = 'shellfish';
		api.kitchen.recipes = [
			{
				...baseRecipe,
				id: 'med-quick',
				title: 'Mediterranean Chickpea Skillet',
				cuisine: 'Mediterranean',
				tags: ['vegetarian', 'quick'],
				time: 20,
				ingredients: [{ name: 'chickpeas', quantity: 2, unit: 'cup' }]
			},
			{
				...baseRecipe,
				id: 'med-slow',
				title: 'Slow Roasted Eggplant',
				cuisine: 'Mediterranean',
				tags: ['vegetarian', 'sunday'],
				time: 55,
				ingredients: [{ name: 'eggplant', quantity: 2, unit: 'each' }]
			},
			{
				...baseRecipe,
				id: 'med-conflict',
				title: 'Garlic Shrimp Orzo',
				cuisine: 'Mediterranean',
				tags: ['vegetarian', 'seafood'],
				time: 18,
				ingredients: [{ name: 'shrimp', quantity: 250, unit: 'g' }]
			}
		];
		api.filter = 'Quick & easy';
		api.hideConflictingRecipes = true;
		api.selectedCuisine = 'Mediterranean';
		api.selectedTags = ['vegetarian'];
		api.selectedId = 'med-quick';
	});
	const detailIds = assertUniqueIds(multiFilterDetailDoc);

	const multiFilterCombobox = queryAll(
		multiFilterDetailDoc,
		(el) => el.tag === 'input' && el.attrs.get('role') === 'combobox'
	)[0];
	assert.ok(multiFilterCombobox, 'expected SearchPicker combobox in Discover toolbar');
	assert.equal(multiFilterCombobox.attrs.get('placeholder'), '2 filters active');
	assert.equal(multiFilterCombobox.attrs.get('value') ?? '', '');

	const activeChips = queryAll(
		multiFilterDetailDoc,
		(el) => el.tag === 'button' && hasClass(el, 'active-filter-chip')
	);
	assert.deepEqual(
		activeChips.map((chip) => accessibleName(chip, detailIds)),
		['Cuisine: Mediterranean, remove filter', 'Tag: vegetarian, remove filter']
	);

	const hideConflictsBtn = queryAll(
		multiFilterDetailDoc,
		(el) => el.tag === 'button' && el.attrs.get('data-filter') === 'hide-conflicts'
	)[0];
	assert.ok(hideConflictsBtn, 'expected Hide conflicts ToggleButton');
	assert.equal(hideConflictsBtn.attrs.get('aria-pressed'), 'true');

	const detailDialog = queryAll(
		multiFilterDetailDoc,
		(el) => el.attrs.get('role') === 'dialog' && hasClass(el, 'recipe-dialog')
	)[0];
	assert.ok(detailDialog, 'expected mounted RecipeDetail dialog');
	assert.equal(accessibleName(detailDialog, detailIds), 'Mediterranean Chickpea Skillet');

	const detailCuisineBadge = queryAll(
		detailDialog,
		(el) => el.tag === 'button' && hasClass(el, 'cuisine-badge')
	)[0];
	assert.ok(detailCuisineBadge, 'expected .cuisine-badge button inside RecipeDetail');
	assert.equal(detailCuisineBadge.attrs.get('aria-pressed'), 'true');
	assert.equal(accessibleName(detailCuisineBadge, detailIds), 'Mediterranean');

	const detailTagBadges = queryAll(
		detailDialog,
		(el) => el.tag === 'button' && hasClass(el, 'recipe-badge')
	);
	assert.deepEqual(
		detailTagBadges.map((badge) => ({
			name: accessibleName(badge, detailIds),
			pressed: badge.attrs.get('aria-pressed')
		})),
		[
			{ name: 'vegetarian', pressed: 'true' },
			{ name: 'quick', pressed: 'false' }
		]
	);
	assert.deepEqual(
		activeChips.map((chip) => chip.attrs.get('data-facet-chip')),
		['cuisine:mediterranean', 'tag:vegetarian']
	);

	// 5. Saved view with 1 active facet keeps combobox input empty with '1 filter active' placeholder and renders Hide conflicts pill
	const savedSingleFacetDoc = renderPage((api) => {
		const baseRecipe = structuredClone(dataMod.seedRecipes[0]!);
		api.page = 'saved';
		api.kitchen.preferences.allergies = 'shellfish';
		api.kitchen.recipes = [
			{
				...baseRecipe,
				id: 'saved-asian',
				title: 'Ginger Scallion Noodles',
				cuisine: 'Asian-inspired',
				tags: ['vegan', 'quick'],
				saved: true
			}
		];
		api.hideConflictingRecipes = true;
		api.selectedCuisine = 'Asian-inspired';
		api.selectedTags = [];
	});
	assertUniqueIds(savedSingleFacetDoc);
	const savedFacetCombobox = queryAll(
		savedSingleFacetDoc,
		(el) => el.tag === 'input' && el.attrs.get('role') === 'combobox'
	)[0];
	assert.ok(savedFacetCombobox, 'expected SearchPicker combobox in Saved toolbar');
	assert.equal(savedFacetCombobox.attrs.get('placeholder'), '1 filter active');
	assert.equal(savedFacetCombobox.attrs.get('value') ?? '', '');
	const savedHideConflictsBtn = queryAll(
		savedSingleFacetDoc,
		(el) => el.tag === 'button' && el.attrs.get('data-filter') === 'hide-conflicts'
	)[0];
	assert.ok(savedHideConflictsBtn, 'expected Hide conflicts ToggleButton on Saved view');
	assert.equal(savedHideConflictsBtn.attrs.get('aria-pressed'), 'true');

	// 6. Meal planner RecipeDetail omits filter callbacks so cuisine and tag pills render as static spans
	const plannerDetailDoc = renderPage((api) => {
		const baseRecipe = structuredClone(dataMod.seedRecipes[0]!);
		api.page = 'planner';
		api.kitchen.recipes = [
			{
				...baseRecipe,
				id: 'planned-med',
				title: 'Mediterranean Chickpea Skillet',
				cuisine: 'Mediterranean',
				tags: ['vegetarian', 'quick']
			}
		];
		api.selectedCuisine = 'Mediterranean';
		api.selectedTags = ['vegetarian'];
		api.selectedId = 'planned-med';
	});
	const plannerDetailIds = assertUniqueIds(plannerDetailDoc);
	const plannerDetailDialog = queryAll(
		plannerDetailDoc,
		(el) => el.attrs.get('role') === 'dialog' && hasClass(el, 'recipe-dialog')
	)[0];
	assert.ok(plannerDetailDialog, 'expected RecipeDetail dialog on Meal planner');
	assert.equal(
		accessibleName(plannerDetailDialog, plannerDetailIds),
		'Mediterranean Chickpea Skillet'
	);
	assert.equal(
		queryAll(plannerDetailDialog, (el) => el.tag === 'button' && hasClass(el, 'cuisine-badge'))
			.length,
		0
	);
	assert.equal(
		queryAll(plannerDetailDialog, (el) => el.tag === 'button' && hasClass(el, 'recipe-badge'))
			.length,
		0
	);
	assert.equal(
		visibleText(
			queryAll(plannerDetailDialog, (el) => el.tag === 'span' && hasClass(el, 'cuisine-badge'))[0]!
		),
		'Mediterranean'
	);
	assert.deepEqual(
		queryAll(plannerDetailDialog, (el) => el.tag === 'span' && hasClass(el, 'recipe-badge')).map(
			(el) => visibleText(el)
		),
		['vegetarian', 'quick']
	);
});

test('RecipeDetail renders ingredient and HowToSection headings, secondary notes alongside scaled quantities, and continuous step toggles', () => {
	const detailSource = readRepoFile('src/lib/components/RecipeDetail.svelte');
	const RecipeDetailServer = loadServerComponent(
		compileServerComponent(detailSource, 'RecipeDetail.svelte'),
		{
			...baseModMap,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-detail.ts': recipeDetailMod,
			'#lib/components/ToggleButton.svelte': { __esModule: true, default: ToggleButtonServer }
		}
	);

	const sectionedRecipe: Recipe = {
		id: 'cinnamon-rolls',
		title: 'Cardamom Cinnamon Rolls',
		description: 'Soft layered rolls with cream cheese frosting.',
		image: '/covers/cinnamon-rolls.jpg',
		time: 90,
		servings: 4,
		difficulty: 'Medium',
		cuisine: 'Nordic',
		tags: ['Baking'],
		ingredients: [
			{
				name: 'all-purpose flour',
				quantity: 2,
				unit: 'cups',
				note: 'sifted',
				section: 'For the dough'
			},
			{
				name: 'butter',
				quantity: 3,
				unit: 'tbsp',
				note: 'softened, room temperature',
				section: 'For the filling'
			},
			{
				name: 'black beans',
				quantity: 1,
				unit: 'can',
				note: '15-ounce, drained',
				section: 'Frosting'
			}
		],
		steps: [
			'Whisk the flour and yeast together.',
			'Knead until smooth and elastic.',
			'Spread frosting over warm rolls.'
		],
		stepSections: ['Make the dough', 'Make the dough', 'Bake & frost'],
		nutrition: {
			calories: 420,
			fat: 16,
			saturatedFat: 9,
			sodium: 310,
			carbs: 61,
			fiber: 3,
			sugar: 22,
			protein: 7
		}
	};

	const doc = parseHtml(
		render(RecipeDetailServer, {
			props: {
				recipe: sectionedRecipe,
				initialServings: 8,
				completedSteps: [1],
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
			}
		}).body
	);
	const idMap = assertUniqueIds(doc);

	const subheadings = queryAll(
		doc,
		(el) => el.tag === 'h4' && hasClass(el, 'recipe-section-subheading')
	).map((el) => visibleText(el));
	assert.deepEqual(subheadings, [
		'For the dough',
		'For the filling',
		'Frosting',
		'Make the dough',
		'Bake & frost'
	]);

	const notes = queryAll(doc, (el) => el.tag === 'small' && hasClass(el, 'ingredient-note')).map(
		(el) => visibleText(el)
	);
	assert.deepEqual(notes, ['sifted', 'softened, room temperature', '15-ounce, drained']);

	const ingredientRows = queryAll(doc, (el) => el.tag === 'ul' && hasClass(el, 'ingredients-list'))
		.flatMap((list) => queryAll(list, (el) => el.tag === 'li'))
		.map((li) => visibleText(li));
	assert.deepEqual(ingredientRows, [
		'4 cups all-purpose flour sifted',
		'6 tbsp butter softened, room temperature',
		'2 can black beans 15-ounce, drained'
	]);

	const stepLists = queryAll(doc, (el) => el.tag === 'ol' && hasClass(el, 'steps-list'));
	assert.equal(stepLists.length, 2);
	assert.equal(stepLists[0]!.attrs.get('start'), '1');
	assert.equal(stepLists[1]!.attrs.get('start'), '3');

	const stepButtons = stepLists.flatMap((list) => queryAll(list, (el) => el.tag === 'button'));
	assert.deepEqual(
		stepButtons.map((btn) => ({
			name: accessibleName(btn, idMap),
			pressed: btn.attrs.get('aria-pressed'),
			visible: visibleText(btn)
		})),
		[
			{ name: 'Step 01', pressed: 'false', visible: '01' },
			{ name: 'Step 02', pressed: 'true', visible: '' },
			{ name: 'Step 03', pressed: 'false', visible: '03' }
		]
	);

	const conflictDoc = parseHtml(
		render(RecipeDetailServer, {
			props: {
				recipe: sectionedRecipe,
				initialServings: 8,
				preferences: { diet: 'dairy-free', allergies: '' },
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
			}
		}).body
	);
	const conflictLis = queryAll(
		conflictDoc,
		(el) => el.tag === 'ul' && hasClass(el, 'ingredients-list')
	).flatMap((list) => queryAll(list, (el) => el.tag === 'li'));
	assert.deepEqual(
		conflictLis.map((li) => hasClass(li, 'conflict-ingredient')),
		[false, true, false]
	);
	const conflictTags = queryAll(
		conflictDoc,
		(el) => el.tag === 'small' && hasClass(el, 'ingredient-conflict-tag')
	).map((el) => visibleText(el));
	assert.equal(conflictTags.length, 1);
});

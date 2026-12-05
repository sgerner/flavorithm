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
import {
	createLabelDisambiguator,
	disambiguateLabels,
	normalizeLabelPart,
	prefixSafeLabel,
	startsWithVisibleLabel
} from '../src/lib/aria-labels.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { emptyImportSession } from '../src/lib/import-session.ts';
import type { PantryDraft } from '../src/lib/kitchen-workflows.ts';
import {
	DRAFT_ADD_INGREDIENT_LABEL,
	DRAFT_ADD_INGREDIENT_ROW_LABEL,
	DRAFT_ADD_STEP_LABEL,
	DRAFT_ADD_STEP_ROW_LABEL
} from '../src/lib/recipe-draft.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as Record<string, unknown>;
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

function readRepoFile(relativePath: string): string {
	return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

type HtmlElement = {
	tag: string;
	attrs: Map<string, string>;
	children: Array<HtmlElement | string>;
	parent: HtmlElement | null;
};

const VOID_TAGS = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr'
]);

const HTML_ENTITIES: Record<string, string> = {
	'&quot;': '"',
	'&#39;': "'",
	'&#x27;': "'",
	'&lt;': '<',
	'&gt;': '>',
	'&amp;': '&'
};

function decodeEntities(text: string): string {
	return text.replace(/&(?:quot|#39|#x27|lt|gt|amp);/gi, (entity) => {
		return HTML_ENTITIES[entity.toLowerCase()] ?? entity;
	});
}

function parseHtml(html: string): HtmlElement {
	const root: HtmlElement = { tag: '#document', attrs: new Map(), children: [], parent: null };
	const stack: HtmlElement[] = [root];
	let pos = 0;

	while (pos < html.length) {
		const lt = html.indexOf('<', pos);
		if (lt === -1) {
			const tail = decodeEntities(html.slice(pos));
			if (tail) stack[stack.length - 1]!.children.push(tail);
			break;
		}
		if (lt > pos) {
			const text = decodeEntities(html.slice(pos, lt));
			if (text) stack[stack.length - 1]!.children.push(text);
		}
		if (html.startsWith('<!--', lt)) {
			const commentEnd = html.indexOf('-->', lt + 4);
			pos = commentEnd === -1 ? html.length : commentEnd + 3;
			continue;
		}
		if (html[lt + 1] === '/') {
			const gt = html.indexOf('>', lt + 2);
			if (gt === -1) break;
			const closeTag = html
				.slice(lt + 2, gt)
				.trim()
				.toLowerCase();
			for (let idx = stack.length - 1; idx > 0; idx -= 1) {
				if (stack[idx]!.tag === closeTag) {
					stack.length = idx;
					break;
				}
			}
			pos = gt + 1;
			continue;
		}
		const firstChar = html[lt + 1] ?? '';
		if (!/[a-zA-Z]/.test(firstChar)) {
			stack[stack.length - 1]!.children.push('<');
			pos = lt + 1;
			continue;
		}
		let cursor = lt + 2;
		while (cursor < html.length && /[a-zA-Z0-9:_-]/.test(html[cursor]!)) cursor += 1;
		const tag = html.slice(lt + 1, cursor).toLowerCase();
		const attrs = new Map<string, string>();
		let selfClosing = VOID_TAGS.has(tag);

		while (cursor < html.length) {
			while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
			if (cursor >= html.length) break;
			const ch = html[cursor]!;
			if (ch === '>') {
				cursor += 1;
				break;
			}
			if (ch === '/' && html[cursor + 1] === '>') {
				selfClosing = true;
				cursor += 2;
				break;
			}
			if (ch === '/') {
				cursor += 1;
				continue;
			}
			const nameStart = cursor;
			while (cursor < html.length && !/[\s=/>]/.test(html[cursor]!)) cursor += 1;
			const attrName = html.slice(nameStart, cursor).toLowerCase();
			while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
			let attrValue = '';
			if (html[cursor] === '=') {
				cursor += 1;
				while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
				const quote = html[cursor];
				if (quote === '"' || quote === "'") {
					cursor += 1;
					const closeQuote = html.indexOf(quote, cursor);
					if (closeQuote === -1) {
						attrValue = html.slice(cursor);
						cursor = html.length;
					} else {
						attrValue = html.slice(cursor, closeQuote);
						cursor = closeQuote + 1;
					}
				} else {
					const valStart = cursor;
					while (cursor < html.length && !/[\s>]/.test(html[cursor]!)) cursor += 1;
					attrValue = html.slice(valStart, cursor);
				}
			}
			if (attrName) attrs.set(attrName, decodeEntities(attrValue));
		}

		const parent = stack[stack.length - 1]!;
		const element: HtmlElement = { tag, attrs, children: [], parent };
		parent.children.push(element);
		if (!selfClosing) stack.push(element);
		pos = cursor;
	}
	return root;
}

function hasClass(el: HtmlElement, className: string): boolean {
	return (el.attrs.get('class') ?? '').split(/\s+/).includes(className);
}

function hasAncestorClass(el: HtmlElement, className: string): boolean {
	let cur = el.parent;
	while (cur) {
		if (hasClass(cur, className)) return true;
		cur = cur.parent;
	}
	return false;
}

function queryAll(
	node: HtmlElement,
	predicate: (el: HtmlElement) => boolean,
	results: HtmlElement[] = []
): HtmlElement[] {
	for (const child of node.children) {
		if (typeof child === 'string') continue;
		if (predicate(child)) results.push(child);
		queryAll(child, predicate, results);
	}
	return results;
}

function collectText(
	node: HtmlElement,
	options: { skipAriaHidden: boolean; skipVisuallyHidden: boolean; includeImgAlt: boolean }
): string {
	if (options.skipAriaHidden && node.attrs.get('aria-hidden') === 'true') return '';
	if (options.skipVisuallyHidden && hasClass(node, 'visually-hidden')) return ' ';
	if (node.tag === 'img') {
		return options.includeImgAlt ? (node.attrs.get('alt') ?? '') : '';
	}
	let out = '';
	for (const child of node.children) {
		out += typeof child === 'string' ? child : collectText(child, options);
	}
	return out;
}

function accessibleText(el: HtmlElement): string {
	return collectText(el, {
		skipAriaHidden: true,
		skipVisuallyHidden: false,
		includeImgAlt: true
	})
		.replace(/\s+/g, ' ')
		.trim();
}

function visibleText(el: HtmlElement): string {
	return collectText(el, {
		skipAriaHidden: true,
		skipVisuallyHidden: true,
		includeImgAlt: false
	})
		.replace(/\s+/g, ' ')
		.trim();
}

function buildIdMap(doc: HtmlElement): Map<string, HtmlElement> {
	const map = new Map<string, HtmlElement>();
	for (const el of queryAll(doc, (candidate) => candidate.attrs.has('id'))) {
		map.set(el.attrs.get('id')!, el);
	}
	return map;
}

function accessibleName(el: HtmlElement, idMap: Map<string, HtmlElement>): string {
	const labelledBy = el.attrs.get('aria-labelledby');
	if (labelledBy !== undefined) {
		return labelledBy
			.split(/\s+/)
			.filter(Boolean)
			.map((id) => {
				const target = idMap.get(id);
				assert.ok(target, `aria-labelledby target "${id}" must exist`);
				return accessibleText(target);
			})
			.join(' ')
			.replace(/\s+/g, ' ')
			.trim();
	}
	const ariaLabel = el.attrs.get('aria-label');
	if (ariaLabel !== undefined && ariaLabel.trim() !== '') {
		return ariaLabel.replace(/\s+/g, ' ').trim();
	}
	return accessibleText(el);
}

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
		const vis = visibleText(btn);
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

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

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
		structuredClone,
		...extraGlobals
	};
	(sandbox as Record<string, unknown>).globalThis = sandbox;
	runInNewContext(serverJs, sandbox);
	return exports.default;
}

const primitiveModMap: Record<string, unknown> = {
	svelte,
	'svelte/animate': svelteAnimate,
	'svelte/internal/client': svelteClient,
	'svelte/internal/disclose-version': {},
	'svelte/internal/init-operations': {},
	'svelte/internal/server': svelteServer,
	'@lucide/svelte': iconProxy,
	'#lib/action-labels.ts': actionLabelsMod,
	'#lib/focus.ts': {
		activeFocusedElement: () => null,
		focusTrap: () => ({}),
		busyAction: () => ({}),
		focusHandoff: () => ({})
	},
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
	compileServerComponent(
		readRepoFile('src/lib/components/DialogCloseButton.svelte'),
		'src/lib/components/DialogCloseButton.svelte'
	),
	primitiveModMap
);
primitiveModMap['#lib/components/DialogCloseButton.svelte'] = {
	__esModule: true,
	default: DialogCloseButtonServer
};

const ToggleButtonServer = loadServerComponent(
	compileServerComponent(
		readRepoFile('src/lib/components/ToggleButton.svelte'),
		'src/lib/components/ToggleButton.svelte'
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

const baseModMap: Record<string, unknown> = {
	...primitiveModMap,
	'./FormField.svelte': { __esModule: true, default: FormFieldServer },
	'./ModalDialog.svelte': { __esModule: true, default: ModalDialogServer },
	'./MobileDrawer.svelte': { __esModule: true, default: MobileDrawerServer },
	'./StatusRegion.svelte': { __esModule: true, default: noopComponent },
	'#lib/components/FormField.svelte': { __esModule: true, default: FormFieldServer },
	'#lib/components/ModalDialog.svelte': { __esModule: true, default: ModalDialogServer },
	'#lib/components/MobileDrawer.svelte': { __esModule: true, default: MobileDrawerServer },
	'#lib/components/ToggleButton.svelte': { __esModule: true, default: ToggleButtonServer },
	'#lib/components/RecipeImport.svelte': {
		__esModule: true,
		default: noopComponent,
		emptyImportSession
	}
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
	const rawPageSource = readRepoFile('src/routes/+page.svelte');
	const instanceStart = rawPageSource.indexOf('<script lang="ts">');
	const instanceEnd = rawPageSource.indexOf('</script>', instanceStart);
	const hookedPageSource =
		rawPageSource.slice(0, instanceEnd) +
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
		freshKitchen
	});
` +
		rawPageSource.slice(instanceEnd);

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
		freshKitchen: () => void;
	};

	const baseModMapWithClose: Record<string, unknown> = {
		...baseModMap,
		'#lib/components/DialogCloseButton.svelte': {
			__esModule: true,
			default: DialogCloseButtonServer
		}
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
	const soonDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
	const soonDateAlt = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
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
				visibleText(btn) === 'Clear sample data' &&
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
	const scriptEnd =
		hookedPageSource.indexOf('</script>', hookedPageSource.indexOf('<script lang="ts">')) +
		'</script>'.length;
	const compiledClientScript = compile(hookedPageSource.slice(0, scriptEnd), {
		filename: 'src/routes/+page.svelte',
		generate: 'client'
	});
	assert.equal(compiledClientScript.warnings.length, 0);
	const pageClientScriptJs = ts.transpileModule(compiledClientScript.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;

	const storageData = new Map<string, string>();
	const memoryStorage = {
		getItem: (key: string) => storageData.get(key) ?? null,
		setItem: (key: string, value: string) => void storageData.set(key, value),
		removeItem: (key: string) => void storageData.delete(key),
		clear: () => storageData.clear()
	};
	const clientExports: { default?: any } = {};
	let reactiveApi!: PageHarness;
	const voiceCaptureMod = nodeRequire(
		new URL('../src/lib/voice-capture.ts', import.meta.url).pathname
	) as Record<string, unknown>;
	const clientModMap: Record<string, unknown> = {
		...baseModMapWithClose,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} }
	};
	const clientSandbox: Record<string, unknown> = {
		exports: clientExports,
		require: (id: string) => {
			if (id in clientModMap) return clientModMap[id];
			if (id.startsWith('#lib/components/') && id.endsWith('.svelte')) {
				return { __esModule: true, default: noopComponent };
			}
			if (id.startsWith('#lib/')) {
				return nodeRequire(
					new URL(`../src/lib/${id.slice('#lib/'.length)}`, import.meta.url).pathname
				);
			}
			throw new Error(`Unexpected client dependency ${id}`);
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
	};
	clientSandbox.globalThis = clientSandbox;
	runInNewContext(pageClientScriptJs, clientSandbox);
	const disposeReactivePage = (
		svelteClient as { effect_root: (fn: () => void) => () => void }
	).effect_root(() => {
		clientExports.default(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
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

	// 5. Household modal with members and same-day invitations
	const inviteTsA = Date.UTC(2026, 11, 5, 14, 0, 0);
	const inviteTsB = Date.UTC(2026, 11, 5, 18, 0, 0);
	const expectedInviteExpiry = new Intl.DateTimeFormat('en', {
		month: 'short',
		day: 'numeric'
	}).format(inviteTsA);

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
			{ inviteId: 'inv-2', expiresAt: inviteTsB }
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
	assert.equal(householdNames.includes(`Revoke invitation, expires ${expectedInviteExpiry}`), true);
	assert.equal(
		householdNames.includes(`Revoke invitation, expires ${expectedInviteExpiry} (2)`),
		true
	);
});

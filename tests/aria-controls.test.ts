import assert from 'node:assert/strict';
import test from 'node:test';
import * as svelte from 'svelte';
import { compile, parse, type AST } from 'svelte/compiler';
import { render } from 'svelte/server';
import * as dataMod from '../src/lib/data.ts';
import type { SyncConflict } from '../src/lib/offline-sync.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';
import {
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	injectScriptHook,
	loadSvelteServerComponent,
	noopComponentModule,
	readRepoFile,
	type ServerComponent
} from './helpers/svelte-vm-registry.ts';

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

function isAsciiWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isAsciiAlpha(ch: string): boolean {
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch: string): boolean {
	return isAsciiAlpha(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_' || ch === ':';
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

		const firstTagChar = html[lt + 1] ?? '';
		if (!isAsciiAlpha(firstTagChar)) {
			stack[stack.length - 1]!.children.push('<');
			pos = lt + 1;
			continue;
		}

		let cursor = lt + 2;
		while (cursor < html.length && isTagNameChar(html[cursor]!)) {
			cursor += 1;
		}
		const tag = html.slice(lt + 1, cursor).toLowerCase();
		const attrs = new Map<string, string>();
		let selfClosing = VOID_TAGS.has(tag);

		while (cursor < html.length) {
			while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) {
				cursor += 1;
			}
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
			while (cursor < html.length) {
				const c = html[cursor]!;
				if (isAsciiWhitespace(c) || c === '=' || c === '>' || c === '/') break;
				cursor += 1;
			}
			const attrName = html.slice(nameStart, cursor).toLowerCase();
			while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) {
				cursor += 1;
			}

			let attrValue = '';
			if (html[cursor] === '=') {
				cursor += 1;
				while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) {
					cursor += 1;
				}
				const quote = html[cursor];
				if (quote === '"' || quote === "'") {
					cursor += 1;
					const valStart = cursor;
					const closeQuote = html.indexOf(quote, cursor);
					if (closeQuote === -1) {
						attrValue = html.slice(valStart);
						cursor = html.length;
					} else {
						attrValue = html.slice(valStart, closeQuote);
						cursor = closeQuote + 1;
					}
				} else {
					const valStart = cursor;
					while (cursor < html.length) {
						const c = html[cursor]!;
						if (isAsciiWhitespace(c) || c === '>' || (c === '/' && html[cursor + 1] === '>')) {
							break;
						}
						cursor += 1;
					}
					attrValue = html.slice(valStart, cursor);
				}
			}

			if (attrName) {
				attrs.set(attrName, decodeEntities(attrValue));
			}
		}

		const parent = stack[stack.length - 1]!;
		const element: HtmlElement = {
			tag,
			attrs,
			children: [],
			parent
		};
		parent.children.push(element);
		if (!selfClosing) stack.push(element);
		pos = cursor;
	}

	return root;
}

function hasClass(el: HtmlElement, className: string): boolean {
	return (el.attrs.get('class') ?? '').split(/\s+/).includes(className);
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
	options: { skipAriaHidden: boolean; skipVisuallyHidden: boolean }
): string {
	if (options.skipAriaHidden && node.attrs.get('aria-hidden') === 'true') return '';
	if (options.skipVisuallyHidden && hasClass(node, 'visually-hidden')) return '';
	let out = '';
	for (const child of node.children) {
		out += typeof child === 'string' ? child : collectText(child, options);
	}
	return out;
}

function accessibleText(el: HtmlElement): string {
	return collectText(el, { skipAriaHidden: true, skipVisuallyHidden: false })
		.replace(/\s+/g, ' ')
		.trim();
}

function visibleText(el: HtmlElement): string {
	return collectText(el, { skipAriaHidden: false, skipVisuallyHidden: true })
		.replace(/\s+/g, ' ')
		.trim();
}

function assertUniqueIds(doc: HtmlElement): Map<string, HtmlElement> {
	const idMap = new Map<string, HtmlElement>();
	for (const el of queryAll(doc, (candidate) => candidate.attrs.has('id'))) {
		const id = el.attrs.get('id')!;
		assert.notEqual(id.trim(), '', `expected non-empty id on <${el.tag}>`);
		assert.equal(idMap.has(id), false, `duplicate DOM id "${id}" rendered`);
		idMap.set(id, el);
	}
	return idMap;
}

function accessibleName(el: HtmlElement, idMap: Map<string, HtmlElement>): string {
	const labelledBy = el.attrs.get('aria-labelledby');
	if (labelledBy !== undefined) {
		const parts = labelledBy
			.split(/\s+/)
			.filter(Boolean)
			.map((id) => {
				const target = idMap.get(id);
				assert.ok(target, `aria-labelledby target "${id}" must exist in rendered DOM`);
				return accessibleText(target);
			});
		return parts.join(' ').replace(/\s+/g, ' ').trim();
	}
	const ariaLabel = el.attrs.get('aria-label');
	if (ariaLabel !== undefined && ariaLabel.trim() !== '') {
		return ariaLabel.trim();
	}
	return accessibleText(el);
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
		},
		'aria-controls SSR'
	);
}

const toggleSource = readRepoFile('src/lib/components/ToggleButton.svelte');
const disclosureSource = readRepoFile('src/lib/components/DisclosureButton.svelte');
const dialogCloseSource = readRepoFile('src/lib/components/DialogCloseButton.svelte');
const modalDialogSource = readRepoFile('src/lib/components/ModalDialog.svelte');
const mobileDrawerSource = readRepoFile('src/lib/components/MobileDrawer.svelte');
const formFieldSource = readRepoFile('src/lib/components/FormField.svelte');

const coreModMap: Record<string, unknown> = createPageModulePreset(
	{
		svelte,
		'#lib/search-picker.ts': searchPickerMod
	},
	{ mode: 'server' }
);

const DialogCloseButtonServer = loadServerComponent(
	compileServerComponent(dialogCloseSource, 'DialogCloseButton.svelte'),
	coreModMap
);
coreModMap['#lib/components/DialogCloseButton.svelte'] = componentModule(DialogCloseButtonServer);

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
	'#lib/components/ModalDialog.svelte': componentModule(ModalDialogServer),
	'#lib/components/MobileDrawer.svelte': componentModule(MobileDrawerServer),
	'#lib/components/FormField.svelte': componentModule(FormFieldServer)
};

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
			'#lib/components/StatusRegion.svelte': noopComponentModule,
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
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

	const hookedSyncSource = injectScriptHook(
		syncSource,
		`\t(globalThis as any).__onSyncStatusInit?.({ setReview: (v: boolean) => { review = v; } });`,
		'SyncStatus.svelte'
	);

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
				'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer)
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
	const hookedPageSource = injectScriptHook(
		readRepoFile('src/routes/+page.svelte'),
		`
	(globalThis as any).__onAriaPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		set page(v: string) { page = v; },
		set showHiddenRecipes(v: boolean) { showHiddenRecipes = v; },
		set modal(v: string) { modal = v; },
		set pantryQuery(v: string) { pantryQuery = v; },
		set pantryDraft(v: typeof pantryDraft) { pantryDraft = v; }
	});
`,
		'src/routes/+page.svelte'
	);

	const pageServerJs = compileServerComponent(hookedPageSource, 'src/routes/+page.svelte');
	const SearchPickerServer = loadServerComponent(
		compileServerComponent(
			readRepoFile('src/lib/components/SearchPicker.svelte'),
			'SearchPicker.svelte'
		),
		baseModMap
	);
	const pageModMap: Record<string, unknown> = {
		...baseModMap,
		'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer),
		'#lib/components/SearchPicker.svelte': componentModule(SearchPickerServer),
		'#lib/components/DisclosureButton.svelte': componentModule(DisclosureButtonServer)
	};

	type PageHarness = {
		kitchen: AppState;
		page: string;
		showHiddenRecipes: boolean;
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
	};

	const renderPage = (setup: (api: PageHarness) => void) => {
		const PageServer = loadServerComponent(pageServerJs, pageModMap, {
			__onAriaPageInit: (api: PageHarness) => {
				setup(api);
			}
		});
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
});

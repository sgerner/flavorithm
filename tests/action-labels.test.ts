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
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as butlerMod from '../src/lib/butler.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as syncMod from '../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../src/lib/client-workflows.ts';
import * as coverUploadMod from '../src/lib/cover-upload.ts';
import * as dataMod from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as domainMod from '../src/lib/domain.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as guestMod from '../src/lib/guest-storage.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import * as workflowsMod from '../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../src/lib/list-editors.ts';
import * as plannerMod from '../src/lib/planner.ts';
import * as recipeCollectionMod from '../src/lib/recipe-collection.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as scraperMod from '../src/lib/recipe-scraper.ts';
import * as recipeSubflowsMod from '../src/lib/recipe-subflows.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import * as voiceCaptureMod from '../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../src/lib/voice-config.ts';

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

		let cursor = lt + 1;
		if (cursor >= html.length || !isAsciiAlpha(html[cursor]!)) {
			stack[stack.length - 1]!.children.push('<');
			pos = lt + 1;
			continue;
		}
		while (cursor < html.length && isTagNameChar(html[cursor]!)) cursor += 1;
		const tag = html.slice(lt + 1, cursor).toLowerCase();
		const attrs = new Map<string, string>();
		let selfClosing = false;

		while (cursor < html.length) {
			while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) cursor += 1;
			if (cursor >= html.length) break;
			if (html[cursor] === '>') {
				cursor += 1;
				break;
			}
			if (html[cursor] === '/' && html[cursor + 1] === '>') {
				selfClosing = true;
				cursor += 2;
				break;
			}
			const attrStart = cursor;
			while (
				cursor < html.length &&
				!isAsciiWhitespace(html[cursor]!) &&
				html[cursor] !== '=' &&
				html[cursor] !== '>' &&
				!(html[cursor] === '/' && html[cursor + 1] === '>')
			) {
				cursor += 1;
			}
			const attrName = html.slice(attrStart, cursor).toLowerCase();
			if (!attrName) {
				cursor += 1;
				continue;
			}
			while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) cursor += 1;
			let attrValue = '';
			if (html[cursor] === '=') {
				cursor += 1;
				while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) cursor += 1;
				const quote = html[cursor];
				if (quote === '"' || quote === "'") {
					cursor += 1;
					const valStart = cursor;
					const quoteEnd = html.indexOf(quote, cursor);
					if (quoteEnd === -1) {
						attrValue = decodeEntities(html.slice(valStart));
						cursor = html.length;
					} else {
						attrValue = decodeEntities(html.slice(valStart, quoteEnd));
						cursor = quoteEnd + 1;
					}
				} else {
					const valStart = cursor;
					while (
						cursor < html.length &&
						!isAsciiWhitespace(html[cursor]!) &&
						html[cursor] !== '>'
					) {
						cursor += 1;
					}
					attrValue = decodeEntities(html.slice(valStart, cursor));
				}
			}
			attrs.set(attrName, attrValue);
		}

		const parent = stack[stack.length - 1]!;
		const el: HtmlElement = { tag, attrs, children: [], parent };
		parent.children.push(el);

		if (tag === 'svg') {
			if (!selfClosing) {
				const closeSvg = html.indexOf('</svg>', cursor);
				pos = closeSvg === -1 ? cursor : closeSvg + '</svg>'.length;
			} else {
				pos = cursor;
			}
			continue;
		}
		if (!selfClosing && !VOID_TAGS.has(tag)) {
			stack.push(el);
		}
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
	if (options.skipVisuallyHidden && hasClass(node, 'visually-hidden')) return ' ';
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

function buildIdMap(doc: HtmlElement): Map<string, HtmlElement> {
	const idMap = new Map<string, HtmlElement>();
	for (const el of queryAll(doc, (candidate) => candidate.attrs.has('id'))) {
		idMap.set(el.attrs.get('id')!, el);
	}
	return idMap;
}

function accessibleName(el: HtmlElement, idMap: Map<string, HtmlElement>): string {
	const labelledBy = el.attrs.get('aria-labelledby');
	if (labelledBy !== undefined) {
		return labelledBy
			.split(/\s+/)
			.filter(Boolean)
			.map((id) => accessibleText(idMap.get(id)!))
			.join(' ')
			.replace(/\s+/g, ' ')
			.trim();
	}
	const ariaLabel = el.attrs.get('aria-label');
	if (ariaLabel !== undefined && ariaLabel.trim() !== '') {
		return ariaLabel.trim();
	}
	return accessibleText(el);
}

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

function compileNoWarnings(source: string, filename: string): string {
	const clientCompiled = compile(source, { filename, generate: 'client' });
	assert.equal(
		clientCompiled.warnings.length,
		0,
		`expected 0 client compiler warnings for ${filename}, got: ${JSON.stringify(clientCompiled.warnings)}`
	);
	const serverCompiled = compile(source, { filename, generate: 'server' });
	assert.equal(
		serverCompiled.warnings.length,
		0,
		`expected 0 server compiler warnings for ${filename}, got: ${JSON.stringify(serverCompiled.warnings)}`
	);
	return ts.transpileModule(serverCompiled.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
}

const noopComponent = () => {};
const iconProxy = new Proxy({}, { get: () => noopComponent });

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
			if ((id.startsWith('#lib/components/') || id.startsWith('./')) && id.endsWith('.svelte')) {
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
		window: {
			location: { assign: () => {}, reload: () => {} },
			matchMedia: () => ({
				matches: false,
				addEventListener: () => {},
				removeEventListener: () => {}
			})
		},
		navigator: { onLine: true },
		...extraGlobals
	};
	sandbox.globalThis = sandbox;
	runInNewContext(serverJs, sandbox);
	return exports.default;
}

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
	'#lib/focus.ts': {
		...focusMod,
		activeFocusedElement: () => null,
		focusTrap: () => ({}),
		busyAction: () => ({}),
		focusHandoff: () => ({})
	},
	'#lib/form-validation.ts': formValidationMod,
	'#lib/kitchen-workflows.ts': workflowsMod,
	'#lib/list-editors.ts': listEditorsMod,
	'#lib/recipe-collection.ts': recipeCollectionMod,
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
	compileNoWarnings(
		readRepoFile('src/lib/components/DialogCloseButton.svelte'),
		'DialogCloseButton.svelte'
	),
	baseModMap
);
baseModMap['#lib/components/DialogCloseButton.svelte'] = {
	__esModule: true,
	default: DialogCloseButtonServer
};

const ToggleButtonServer = loadServerComponent(
	compileNoWarnings(readRepoFile('src/lib/components/ToggleButton.svelte'), 'ToggleButton.svelte'),
	baseModMap
);
baseModMap['#lib/components/ToggleButton.svelte'] = {
	__esModule: true,
	default: ToggleButtonServer
};

const DisclosureButtonServer = loadServerComponent(
	compileNoWarnings(
		readRepoFile('src/lib/components/DisclosureButton.svelte'),
		'DisclosureButton.svelte'
	),
	baseModMap
);
baseModMap['#lib/components/DisclosureButton.svelte'] = {
	__esModule: true,
	default: DisclosureButtonServer
};

const ModalDialogServer = loadServerComponent(
	compileNoWarnings(readRepoFile('src/lib/components/ModalDialog.svelte'), 'ModalDialog.svelte'),
	baseModMap
);
baseModMap['#lib/components/ModalDialog.svelte'] = {
	__esModule: true,
	default: ModalDialogServer
};

const MobileDrawerServer = loadServerComponent(
	compileNoWarnings(readRepoFile('src/lib/components/MobileDrawer.svelte'), 'MobileDrawer.svelte'),
	baseModMap
);
baseModMap['#lib/components/MobileDrawer.svelte'] = {
	__esModule: true,
	default: MobileDrawerServer
};

const FormFieldServer = loadServerComponent(
	compileNoWarnings(readRepoFile('src/lib/components/FormField.svelte'), 'FormField.svelte'),
	baseModMap
);
baseModMap['#lib/components/FormField.svelte'] = {
	__esModule: true,
	default: FormFieldServer
};
baseModMap['./FormField.svelte'] = {
	__esModule: true,
	default: FormFieldServer
};

const PantryViewServer = loadServerComponent(
	compileNoWarnings(readRepoFile('src/lib/components/PantryView.svelte'), 'PantryView.svelte'),
	baseModMap
);
baseModMap['#lib/components/PantryView.svelte'] = {
	__esModule: true,
	default: PantryViewServer
};

const ShoppingViewServer = loadServerComponent(
	compileNoWarnings(readRepoFile('src/lib/components/ShoppingView.svelte'), 'ShoppingView.svelte'),
	baseModMap
);
baseModMap['#lib/components/ShoppingView.svelte'] = {
	__esModule: true,
	default: ShoppingViewServer
};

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
	const closeDoc = parseHtml(
		render(DialogCloseButtonServer, { props: { class: 'custom-close', size: 22 } }).body
	);
	const closeBtn = queryAll(closeDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(closeBtn.attrs.get('type'), 'button');
	assert.equal(hasClass(closeBtn, 'icon-button'), true);
	assert.equal(hasClass(closeBtn, 'custom-close'), true);
	assert.equal(accessibleName(closeBtn, buildIdMap(closeDoc)), CLOSE_DIALOG_LABEL);

	const dedupCloseDoc = parseHtml(
		render(DialogCloseButtonServer, {
			props: { class: 'icon-button dialog-close', label: 'Close settings', size: 21 }
		}).body
	);
	const dedupCloseBtn = queryAll(dedupCloseDoc, (el) => el.tag === 'button')[0]!;
	assert.equal(dedupCloseBtn.attrs.get('class'), 'icon-button dialog-close');
	assert.equal(accessibleName(dedupCloseBtn, buildIdMap(dedupCloseDoc)), 'Close settings');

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

	const RecipeDetailServer = loadServerComponent(
		compileNoWarnings(
			readRepoFile('src/lib/components/RecipeDetail.svelte'),
			'RecipeDetail.svelte'
		),
		{
			...baseModMap,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/recipe-draft.ts': recipeDraftMod,
			'#lib/recipe-detail.ts': recipeDetailMod
		}
	);
	const detailDoc = parseHtml(
		render(RecipeDetailServer, {
			props: {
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
			}
		}).body
	);
	const detailIds = buildIdMap(detailDoc);
	const detailClose = queryAll(detailDoc, (el) => hasClass(el, 'close-detail'))[0];
	assert.ok(detailClose, 'expected .close-detail button in RecipeDetail');
	assert.equal(accessibleName(detailClose, detailIds), CLOSE_DIALOG_LABEL);
	assertLabelInName(detailDoc, detailIds);

	const RecipeEditorServer = loadServerComponent(
		compileNoWarnings(
			readRepoFile('src/lib/components/RecipeEditor.svelte'),
			'RecipeEditor.svelte'
		),
		{
			...baseModMap,
			'#lib/cover-upload.ts': coverUploadMod,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/recipe-draft.ts': recipeDraftMod
		}
	);
	const editorDoc = parseHtml(
		render(RecipeEditorServer, {
			props: {
				recipe: sampleRecipe,
				mode: 'edit',
				canUploadCover: true,
				cancel: () => {},
				save: () => {}
			}
		}).body
	);
	const editorIds = buildIdMap(editorDoc);
	const editorClose = queryAll(editorDoc, (el) => hasClass(el, 'dialog-close'))[0];
	assert.ok(editorClose, 'expected .dialog-close button in RecipeEditor');
	assert.equal(accessibleName(editorClose, editorIds), CLOSE_DIALOG_LABEL);
	assertLabelInName(editorDoc, editorIds);

	const ButlerChatServer = loadServerComponent(
		compileNoWarnings(readRepoFile('src/lib/components/ButlerChat.svelte'), 'ButlerChat.svelte'),
		{
			...baseModMap,
			'#lib/ai-continuation.ts': aiContinuationMod,
			'#lib/butler-actions.ts': butlerActionsMod,
			'#lib/butler-chat.ts': butlerChatMod
		}
	);
	const butlerClosedDoc = parseHtml(
		render(ButlerChatServer, {
			props: {
				kitchen: dataMod.createInitialState(),
				owner: 'guest',
				open: false,
				request: async () => null,
				apply: () => ''
			}
		}).body
	);
	const butlerClosedIds = buildIdMap(butlerClosedDoc);
	const closedLauncher = queryAll(butlerClosedDoc, (el) => hasClass(el, 'butler-launcher'))[0]!;
	assert.equal(closedLauncher.attrs.get('type'), 'button');
	assert.equal(closedLauncher.attrs.get('aria-expanded'), 'false');
	assert.equal(closedLauncher.attrs.has('aria-controls'), false);
	assert.equal(closedLauncher.attrs.get('title'), BASIL_CHAT_LABEL);
	assert.equal(accessibleName(closedLauncher, butlerClosedIds), BASIL_CHAT_LABEL);
	assertLabelInName(butlerClosedDoc, butlerClosedIds);

	const butlerOpenDoc = parseHtml(
		render(ButlerChatServer, {
			props: {
				kitchen: dataMod.createInitialState(),
				owner: 'guest',
				open: true,
				request: async () => null,
				apply: () => ''
			}
		}).body
	);
	const butlerOpenIds = buildIdMap(butlerOpenDoc);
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

	const RecipeImportServer = loadServerComponent(
		compileNoWarnings(
			readRepoFile('src/lib/components/RecipeImport.svelte'),
			'RecipeImport.svelte'
		),
		{
			...baseModMap,
			'#lib/cover-upload.ts': coverUploadMod,
			'#lib/recipe-cover.ts': coverMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/import-session.ts': importSessionMod,
			'#lib/recipe-draft.ts': recipeDraftMod
		}
	);
	const importDoc = parseHtml(
		render(RecipeImportServer, {
			props: {
				session: importSessionMod.emptyImportSession(),
				capture: async () => null,
				save: () => {},
				dictate: () => {},
				voiceBusy: false
			}
		}).body
	);
	const importIds = buildIdMap(importDoc);
	const importBtnNames = queryAll(importDoc, (el) => el.tag === 'button').map((btn) =>
		accessibleName(btn, importIds)
	);
	assert.equal(importBtnNames.includes('Add photo'), true, 'RecipeImport keeps Add photo');
	assert.equal(importBtnNames.includes('Use voice'), true, 'RecipeImport keeps Use voice');
	assertLabelInName(importDoc, importIds);

	const reviewSession = importSessionMod.emptyImportSession();
	reviewSession.draft = sampleRecipe;
	reviewSession.reviewingDraft = true;
	const importReviewDoc = parseHtml(
		render(RecipeImportServer, {
			props: {
				session: reviewSession,
				canUploadCover: true,
				capture: async () => null,
				save: () => {},
				dictate: () => {},
				voiceBusy: false
			}
		}).body
	);
	assertLabelInName(importReviewDoc, buildIdMap(importReviewDoc));
});

test('+page.svelte centralizes action labels, avatar Settings routing, household topbar button, and WCAG 2.5.3 Label in Name', () => {
	const rawPageSource = readRepoFile('src/routes/+page.svelte');
	const instanceStart = rawPageSource.indexOf('<script lang="ts">');
	const instanceEnd = rawPageSource.indexOf('</script>', instanceStart);
	const hookedPageSource =
		rawPageSource.slice(0, instanceEnd) +
		`
	(globalThis as any).__onActionLabelsPageInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		get modal() { return modal; },
		set modal(v: string) { modal = v; },
		set page(v: string) { page = v; },
		set user(v: User | null) { user = v; },
		set scanBusy(v: boolean) { scanBusy = v; },
		set generateBusy(v: boolean) { generateBusy = v; },
		set busy(v: boolean) { busy = v; },
		set stagedScanFile(v: File | null) { stagedScanFile = v; },
		set selectedCuisine(v: string) { selectedCuisine = v; },
		set selectedTags(v: string[]) { selectedTags = v; },
		openSettings,
		household
	});
` +
		rawPageSource.slice(instanceEnd);

	const pageServerJs = compileNoWarnings(hookedPageSource, 'src/routes/+page.svelte');

	type PageHarness = {
		kitchen: AppState;
		modal: string;
		page: string;
		user: User | null;
		scanBusy: boolean;
		generateBusy: boolean;
		busy: boolean;
		stagedScanFile: File | null;
		selectedCuisine: string;
		selectedTags: string[];
		openSettings: () => void;
		household: () => Promise<void>;
	};

	const renderPage = (
		setup: (api: PageHarness) => void,
		authMode: 'local' | 'oidc' | 'proxy' = 'local'
	) => {
		let capturedApi!: PageHarness;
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
				'#lib/discovery.ts': discoveryMod,
				'#lib/recipe-collection.ts': recipeCollectionMod,
				'#lib/recipe-subflows.ts': recipeSubflowsMod,
				'#lib/recipe-detail.ts': recipeDetailMod,
				'#lib/recipe-draft.ts': recipeDraftMod,
				'#lib/recipe-scraper.ts': scraperMod,
				'#lib/butler.ts': butlerMod,
				'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
				'#lib/voice-config.ts': voiceConfigMod,
				'#lib/ai-connections.ts': aiConnectionsMod,
				'#lib/client-workflows.ts': clientWorkflowsMod,
				'#lib/guest-storage.ts': guestMod,
				'#lib/client-sync.ts': syncMod,
				'#lib/components/RecipeImport.svelte': {
					__esModule: true,
					default: noopComponent,
					emptyImportSession: importSessionMod.emptyImportSession
				}
			},
			{
				__onActionLabelsPageInit: (api: PageHarness) => {
					capturedApi = api;
					setup(api);
				}
			}
		);
		const doc = parseHtml(
			render(PageServer, {
				props: { data: { authMode, loginUrl: null, logoutUrl: null } }
			}).body
		);
		return { doc, idMap: buildIdMap(doc), api: capturedApi };
	};

	// 1. Discover (empty pantry & populated pantry) + Saved + My pantry + Shopping
	for (const view of ['discover', 'saved', 'pantry', 'shopping'] as const) {
		const { doc, idMap } = renderPage((api) => {
			api.page = view;
			if (view === 'discover') api.kitchen.pantry = [];
		});
		assertLabelInName(doc, idMap);

		const imageInput = queryAll(
			doc,
			(el) =>
				el.tag === 'input' && el.attrs.get('type') === 'file' && hasClass(el, 'visually-hidden')
		)[0];
		assert.ok(imageInput, 'expected visually-hidden file input for pantry scan');
		assert.equal(accessibleName(imageInput, idMap), SCAN_INGREDIENTS_LABEL);

		const bottomNav = queryAll(doc, (el) => hasClass(el, 'bottom-nav'))[0]!;
		const sidebarDark = queryAll(
			bottomNav,
			(el) => el.tag === 'button' && el.attrs.has('aria-pressed')
		)[0]!;
		assert.equal(accessibleName(sidebarDark, idMap), 'Dark mode');

		const topbarActions = queryAll(doc, (el) => hasClass(el, 'topbar-actions'))[0]!;
		const topbarBtns = queryAll(topbarActions, (el) => el.tag === 'button');
		assert.equal(topbarBtns.length, 3, 'expected 3 buttons in .topbar-actions');
		assert.equal(accessibleName(topbarBtns[0]!, idMap), 'Dark color mode');
		assert.equal(accessibleName(topbarBtns[1]!, idMap), MY_HOUSEHOLD_LABEL);
		assert.equal(hasClass(topbarBtns[2]!, 'top-avatar'), true);

		const profileBtn = queryAll(doc, (el) => hasClass(el, 'profile-button'))[0]!;
		assertStartsWithVisible(profileBtn, idMap);
		assertStartsWithVisible(topbarBtns[2]!, idMap);
		assert.equal(
			accessibleName(profileBtn, idMap),
			accessibleName(topbarBtns[2]!, idMap),
			'guest .profile-button and .top-avatar must announce identical names'
		);
		assert.equal(accessibleName(profileBtn, idMap), 'Y Sign in Save your pantry and recipes');

		if (view === 'discover') {
			const btnNames = queryAll(doc, (el) => el.tag === 'button').map((btn) =>
				accessibleName(btn, idMap)
			);
			assert.equal(btnNames.includes(SCAN_INGREDIENTS_LABEL), true);
			assert.equal(btnNames.includes(DICTATE_INGREDIENTS_LABEL), true);
			assert.equal(btnNames.includes(ADD_INGREDIENTS_LABEL), true);
			assert.equal(btnNames.includes(GENERATE_RECIPES_LABEL), true);
			assert.equal(btnNames.includes(EDIT_RECIPE_PREFERENCES_LABEL), true);
			const saveRecipeBtns = queryAll(doc, (el) => hasClass(el, 'save-recipe'));
			assert.ok(saveRecipeBtns.length > 0, 'expected .save-recipe buttons preserved on Discover');

			const filteredView = renderPage((api) => {
				api.page = 'discover';
				api.selectedCuisine = 'Italian';
				api.selectedTags = ['Quick'];
			});
			assertLabelInName(filteredView.doc, filteredView.idMap);
			const chipBtns = queryAll(filteredView.doc, (el) => hasClass(el, 'active-filter-chip'));
			assert.equal(chipBtns.length, 2, 'expected active cuisine and tag filter chips');
			for (const chip of chipBtns) assertStartsWithVisible(chip, filteredView.idMap);
		}
		if (view === 'saved') {
			const btnNames = queryAll(doc, (el) => el.tag === 'button').map((btn) =>
				accessibleName(btn, idMap)
			);
			assert.equal(btnNames.includes(GENERATE_RECIPES_LABEL), true);
			assert.equal(btnNames.includes(EDIT_RECIPE_PREFERENCES_LABEL), true);
		}
		if (view === 'pantry') {
			const btnNames = queryAll(doc, (el) => el.tag === 'button').map((btn) =>
				accessibleName(btn, idMap)
			);
			assert.equal(btnNames.includes(SCAN_INGREDIENTS_LABEL), true);
			assert.equal(btnNames.includes(DICTATE_INGREDIENTS_LABEL), true);
			assert.equal(btnNames.includes(ADD_INGREDIENTS_LABEL), true);
		}
		if (view === 'shopping') {
			const btnNames = queryAll(doc, (el) => el.tag === 'button').map((btn) =>
				accessibleName(btn, idMap)
			);
			assert.equal(btnNames.includes('Dictate shopping items'), true);
		}
	}

	// 2. Pantry modal idle, stagedScanFile, and busy states
	for (const busy of [false, true]) {
		const { doc, idMap } = renderPage((api) => {
			api.page = 'pantry';
			api.modal = 'pantry';
			api.scanBusy = busy;
			api.stagedScanFile = { name: 'fridge.jpg' } as File;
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
		const imageInput = queryAll(
			doc,
			(el) =>
				el.tag === 'input' && el.attrs.get('type') === 'file' && hasClass(el, 'visually-hidden')
		)[0]!;
		assert.equal(accessibleName(imageInput, idMap), expectedScan);
	}

	// 3. Generate modal idle and busy states
	for (const busy of [false, true]) {
		const { doc, idMap } = renderPage((api) => {
			api.page = 'discover';
			api.modal = 'generate';
			api.generateBusy = busy;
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

	// 4. Settings and Taste modals + signed-in avatar routing to Settings
	for (const modalName of ['settings', 'taste'] as const) {
		const { doc, idMap, api } = renderPage((harness) => {
			harness.user = {
				id: 'u1',
				name: 'Chef',
				email: 'chef@example.com',
				householdId: 'h1'
			};
			harness.modal = modalName;
		});
		assertLabelInName(doc, idMap);

		const profileBtn = queryAll(doc, (el) => hasClass(el, 'profile-button'))[0]!;
		const topAvatarBtn = queryAll(doc, (el) => hasClass(el, 'top-avatar'))[0]!;
		assertStartsWithVisible(profileBtn, idMap);
		assertStartsWithVisible(topAvatarBtn, idMap);
		assert.equal(accessibleName(profileBtn, idMap), 'C Chef Account settings');
		assert.equal(accessibleName(topAvatarBtn, idMap), 'C Chef Account settings');

		const dialog = queryAll(doc, (el) => hasClass(el, 'flavor-dialog'))[0]!;
		const dialogBtnNames = queryAll(dialog, (el) => el.tag === 'button').map((btn) =>
			accessibleName(btn, idMap)
		);
		assert.equal(dialogBtnNames[0], CLOSE_DIALOG_LABEL);
		assert.equal(dialogBtnNames.includes(EDIT_RECIPE_PREFERENCES_LABEL), true);

		api.modal = '';
		api.openSettings();
		assert.equal(api.modal, 'settings', 'openSettings() opens Settings modal for signed-in user');
	}

	// 5. Managed auth signed-out avatar parity
	const managedRender = renderPage(() => {}, 'oidc');
	assertLabelInName(managedRender.doc, managedRender.idMap);
	const managedProfile = queryAll(managedRender.doc, (el) => hasClass(el, 'profile-button'))[0]!;
	const managedAvatar = queryAll(managedRender.doc, (el) => hasClass(el, 'top-avatar'))[0]!;
	assert.equal(
		accessibleName(managedProfile, managedRender.idMap),
		'Y Managed by provider Organization access'
	);
	assert.equal(
		accessibleName(managedAvatar, managedRender.idMap),
		'Y Managed by provider Organization access'
	);
});

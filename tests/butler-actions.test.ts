import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as svelte from 'svelte';
import { parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import * as lucideContextMod from '../node_modules/@lucide/svelte/dist/context.js';
import buildLucideIconNode from '../node_modules/@lucide/svelte/dist/utils/buildLucideIconNode.js';
import * as hasA11yPropMod from '../node_modules/@lucide/svelte/dist/utils/hasA11yProp.js';
import * as mergeClassesMod from '../node_modules/@lucide/svelte/dist/utils/mergeClasses.js';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { applyButlerCommands, resolvePantryUpsertTargetId } from '../src/lib/butler.ts';
import {
	MAX_COMMAND_DETAIL_LENGTH,
	buildButlerActions,
	buildButlerUndoState,
	formatButlerHistoryContent,
	reconcileButlerUndoViews,
	resolveButlerControlTarget
} from '../src/lib/butler-actions.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import { snapshotButlerKitchen } from '../src/lib/butler-chat.ts';
import type { ButlerChatMessage } from '../src/lib/butler-chat.ts';
import * as chatMarkdownMod from '../src/lib/chat-markdown.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState } from '../src/lib/types.ts';
import {
	compileSvelteServer,
	componentModule,
	defaultFocusStub,
	defaultMotionStub,
	injectScriptHook,
	loadSvelteServerComponent,
	readRepoFile,
	repoRoot,
	type ServerComponent
} from './helpers/svelte-vm-registry.ts';

function walkSvelteAst(node: unknown, visit: (entry: Record<string, any>) => void) {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) {
		for (const item of node) walkSvelteAst(item, visit);
		return;
	}
	const record = node as Record<string, any>;
	if (typeof record.type === 'string') visit(record);
	for (const value of Object.values(record)) {
		if (value && typeof value === 'object') walkSvelteAst(value, visit);
	}
}

const ssrBaseGlobals: Record<string, unknown> = {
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
	setTimeout,
	clearTimeout,
	localStorage: {
		getItem: () => null,
		setItem: () => {},
		removeItem: () => {},
		clear: () => {}
	},
	window: { matchMedia: () => ({ matches: false }) }
};

const lucideIconPath = path.join(repoRoot, 'node_modules/@lucide/svelte/dist/Icon.svelte');
const LucideIconServer = loadSvelteServerComponent(
	compileSvelteServer(readFileSync(lucideIconPath, 'utf8'), lucideIconPath),
	{
		svelte,
		'./utils/buildLucideIconNode.js': componentModule(buildLucideIconNode),
		'./utils/hasA11yProp.js': hasA11yPropMod,
		'./context.js': lucideContextMod,
		'./utils/mergeClasses.js': mergeClassesMod
	},
	ssrBaseGlobals,
	'Icon.svelte'
);
const lucideIconModule = componentModule(LucideIconServer);
const canonicalIconCache = new Map<string, ServerComponent>();

const canonicalLucideProxy = new Proxy(
	{},
	{
		get(_, prop) {
			if (prop === '__esModule') return true;
			const kebab = String(prop)
				.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
				.replace(/([a-zA-Z])([0-9]+)/g, '$1-$2')
				.toLowerCase();
			const canonicalIconPath = path.join(
				repoRoot,
				'node_modules/@lucide/svelte/dist/icons',
				`${kebab}.svelte`
			);
			assert.equal(
				existsSync(canonicalIconPath),
				true,
				`expected canonical non-alias @lucide/svelte icon component at ${canonicalIconPath} for ${String(prop)}`
			);
			let iconServer = canonicalIconCache.get(canonicalIconPath);
			if (!iconServer) {
				iconServer = loadSvelteServerComponent(
					compileSvelteServer(readFileSync(canonicalIconPath, 'utf8'), canonicalIconPath),
					{
						svelte,
						'../Icon.svelte': lucideIconModule
					},
					ssrBaseGlobals,
					canonicalIconPath
				);
				canonicalIconCache.set(canonicalIconPath, iconServer);
			}
			return iconServer;
		}
	}
);

const BasilAvatarServer = loadSvelteServerComponent(
	compileSvelteServer(
		readRepoFile('src/lib/components/BasilAvatar.svelte'),
		'src/lib/components/BasilAvatar.svelte'
	),
	{ svelte },
	ssrBaseGlobals,
	'BasilAvatar.svelte'
);

const ToggleButtonServer = loadSvelteServerComponent(
	compileSvelteServer(
		readRepoFile('src/lib/components/ToggleButton.svelte'),
		'src/lib/components/ToggleButton.svelte'
	),
	{ svelte, '#lib/focus.ts': defaultFocusStub },
	ssrBaseGlobals,
	'ToggleButton.svelte'
);

const ChatMarkdownServer = loadSvelteServerComponent(
	compileSvelteServer(
		readRepoFile('src/lib/components/ChatMarkdown.svelte'),
		'src/lib/components/ChatMarkdown.svelte'
	),
	{
		svelte,
		'#lib/chat-markdown.ts': chatMarkdownMod
	},
	ssrBaseGlobals,
	'ChatMarkdown.svelte'
);

const DialogCloseButtonServer = loadSvelteServerComponent(
	compileSvelteServer(
		readRepoFile('src/lib/components/DialogCloseButton.svelte'),
		'src/lib/components/DialogCloseButton.svelte'
	),
	{
		svelte,
		'@lucide/svelte': canonicalLucideProxy,
		'#lib/action-labels.ts': actionLabelsMod
	},
	ssrBaseGlobals,
	'DialogCloseButton.svelte'
);

const StatusRegionServer = loadSvelteServerComponent(
	compileSvelteServer(
		readRepoFile('src/lib/components/StatusRegion.svelte'),
		'src/lib/components/StatusRegion.svelte'
	),
	{
		svelte,
		'@lucide/svelte': canonicalLucideProxy,
		'#lib/focus.ts': defaultFocusStub,
		'#lib/motion.ts': defaultMotionStub,
		'#lib/status.ts': statusMod
	},
	ssrBaseGlobals,
	'StatusRegion.svelte'
);

const hookedButlerChatServerJs = compileSvelteServer(
	injectScriptHook(
		readRepoFile('src/lib/components/ButlerChat.svelte'),
		`\t(globalThis as any).__onButlerChatInit?.({ setMessages: (next: Message[]) => { messages = next; }, setApplying: (next: string) => { applying = next; } });`,
		'src/lib/components/ButlerChat.svelte'
	),
	'src/lib/components/ButlerChat.svelte'
);

const butlerChatAllowlist: Record<string, unknown> = {
	svelte,
	'@lucide/svelte': canonicalLucideProxy,
	'#lib/action-labels.ts': actionLabelsMod,
	'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButtonServer),
	'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer),
	'./BasilAvatar.svelte': componentModule(BasilAvatarServer),
	'./ChatMarkdown.svelte': componentModule(ChatMarkdownServer),
	'./StatusRegion.svelte': componentModule(StatusRegionServer),
	'#lib/ai-continuation.ts': aiContinuationMod,
	'#lib/butler-chat.ts': butlerChatMod,
	'#lib/focus.ts': defaultFocusStub
};

function renderButlerChatHtml(options: {
	kitchen: AppState;
	messages: ButlerChatMessage[];
	applying?: string;
}): string {
	const ButlerChatServer = loadSvelteServerComponent(
		hookedButlerChatServerJs,
		butlerChatAllowlist,
		{
			...ssrBaseGlobals,
			__onButlerChatInit: (api: {
				setMessages: (next: ButlerChatMessage[]) => void;
				setApplying: (next: string) => void;
			}) => {
				api.setMessages(options.messages);
				if (options.applying) api.setApplying(options.applying);
			}
		},
		'ButlerChat.svelte'
	);
	const snapshot = JSON.stringify(options.kitchen);
	return render(ButlerChatServer, {
		props: {
			kitchen: options.kitchen,
			owner: 'user-1:house-1',
			open: true,
			request: async () => null,
			apply: () => snapshot
		}
	}).body;
}

test('independent recipe and pantry changes become readable individual cards', () => {
	const kitchen = createInitialState();
	const before = structuredClone(kitchen);
	const recipe = {
		...kitchen.recipes[0],
		id: 'new-recipe',
		title: 'Tomato Soup',
		time: 25,
		servings: 4
	};
	const actions = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe },
			{
				type: 'pantry.upsert',
				item: { id: 'new-onion', name: 'Onion', quantity: 3, unit: 'each', category: 'Produce' }
			}
		],
		kitchen
	);
	assert.equal(actions.length, 2);
	assert.equal(actions[0].label, 'Add recipe');
	assert.equal(actions[0].title, 'Tomato Soup');
	assert.equal(actions[0].summary, '25 min · 4 servings');
	assert.equal(actions[1].label, 'Add item');
	assert.equal(actions[1].title, 'Onion');
	assert.equal(actions[1].summary, 'Pantry · 3 each');
	assert.deepEqual(kitchen, before);
	let updated = kitchen;
	for (const action of actions) updated = applyButlerCommands(updated, action.commands).state;
	assert.ok(updated.recipes.some((item) => item.id === 'new-recipe'));
	assert.ok(updated.pantry.some((item) => item.id === 'new-onion'));
});

test('a new recipe, dependent meal and shopping refresh are one atomic plan card', () => {
	const kitchen = createInitialState();
	const recipe = { ...kitchen.recipes[0], id: 'new-recipe', title: 'Lentil Stew' };
	const meal = {
		id: 'new-meal',
		date: '2026-10-24',
		slot: 'Dinner',
		recipeId: recipe.id,
		servings: 2
	};
	const input = [
		{ type: 'recipe.upsert', recipe },
		{
			type: 'pantry.upsert',
			item: { id: 'lentils', name: 'Lentils', quantity: 2, unit: 'cups', category: 'Dry goods' }
		},
		{ type: 'meal.upsert', meal },
		{ type: 'shopping.generate', weekStart: '2026-10-19' }
	];
	const action = buildButlerActions(input, kitchen)[0];
	assert.equal(buildButlerActions(input, kitchen).length, 1);
	assert.equal(action.label, 'Apply plan');
	assert.equal(action.title, 'Lentil Stew and Lentils');
	assert.deepEqual(action.commands, input);
	assert.equal(action.destructive, false);
});

test('recipe deletion uses the existing recipe name and is marked destructive', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	const [action] = buildButlerActions([{ type: 'recipe.delete', id: recipe.id }], kitchen);
	assert.equal(action.label, 'Remove recipe');
	assert.equal(action.title, recipe.title);
	assert.equal(action.destructive, true);

	// Verify ButlerChat.svelte imports zero @deprecated @lucide/svelte icons and triggers zero TS6385 diagnostics
	const butlerChatPath = path.join(repoRoot, 'src/lib/components/ButlerChat.svelte');
	const butlerChatSource = readFileSync(butlerChatPath, 'utf8');
	const butlerAst = parse(butlerChatSource, { modern: true });

	const aliasesSource = readFileSync(
		path.join(repoRoot, 'node_modules/@lucide/svelte/dist/aliases/aliases.d.ts'),
		'utf8'
	);
	const deprecatedLucideExports = new Set<string>();
	for (const match of aliasesSource.matchAll(
		/\/\*\*[\s\S]*?@deprecated[\s\S]*?\*\/\s*default as (\w+)/g
	)) {
		deprecatedLucideExports.add(match[1]);
	}
	assert.equal(deprecatedLucideExports.has('Trash2'), true);
	assert.equal(deprecatedLucideExports.has('Trash'), false);

	const lucideImportedNames: string[] = [];
	const lucideLocalNames: string[] = [];
	const lucideImportStatements: string[] = [];
	walkSvelteAst(butlerAst.instance, (node) => {
		if (node.type === 'ImportDeclaration' && node.source?.value === '@lucide/svelte') {
			lucideImportStatements.push(butlerChatSource.slice(node.start, node.end));
			for (const spec of node.specifiers ?? []) {
				if (spec.type === 'ImportSpecifier') {
					const importedName =
						spec.imported.type === 'Identifier' ? spec.imported.name : String(spec.imported.value);
					lucideImportedNames.push(importedName);
					lucideLocalNames.push(spec.local.name);
				}
			}
		}
	});
	assert.ok(
		lucideImportStatements.length > 0,
		'expected @lucide/svelte import in ButlerChat.svelte'
	);
	assert.equal(lucideImportedNames.includes('Trash'), true);
	assert.equal(lucideImportedNames.includes('Trash2'), false);
	assert.deepEqual(
		lucideImportedNames.filter((name) => deprecatedLucideExports.has(name)),
		[]
	);

	const configPath = path.join(repoRoot, 'tsconfig.json');
	const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
	const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
	const checkOptions: ts.CompilerOptions = { ...parsedConfig.options, types: [] };
	const virtualCheckPath = path.join(repoRoot, 'src/lib/components/__butler_lucide_check__.ts');
	const virtualCheckSource = `${lucideImportStatements.join('\n')}\nexport const butlerIcons = [${lucideLocalNames.join(', ')}];\n`;
	const languageService = ts.createLanguageService({
		getScriptFileNames: () => [virtualCheckPath],
		getScriptVersion: () => '1',
		getScriptSnapshot: (fileName) => {
			if (path.resolve(fileName) === virtualCheckPath) {
				return ts.ScriptSnapshot.fromString(virtualCheckSource);
			}
			const text = ts.sys.readFile(fileName);
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
		},
		getCurrentDirectory: () => repoRoot,
		getCompilationSettings: () => checkOptions,
		getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
		fileExists: (fileName) =>
			path.resolve(fileName) === virtualCheckPath || ts.sys.fileExists(fileName),
		readFile: (fileName) =>
			path.resolve(fileName) === virtualCheckPath ? virtualCheckSource : ts.sys.readFile(fileName),
		readDirectory: ts.sys.readDirectory,
		directoryExists: ts.sys.directoryExists,
		getDirectories: ts.sys.getDirectories
	});
	const ts6385Diagnostics = languageService
		.getSuggestionDiagnostics(virtualCheckPath)
		.filter((diag) => diag.code === 6385);
	languageService.dispose();
	assert.deepEqual(ts6385Diagnostics, []);

	// Verify Svelte template AST renders <Trash size={14} /> in the action.destructive branch
	const renderedComponentNames: string[] = [];
	let destructiveBranchTrashSize: unknown = null;
	walkSvelteAst(butlerAst.fragment, (node) => {
		if (node.type === 'Component') {
			renderedComponentNames.push(node.name);
		}
		if (
			node.type === 'IfBlock' &&
			node.test?.type === 'MemberExpression' &&
			node.test.object?.name === 'action' &&
			node.test.property?.name === 'destructive'
		) {
			walkSvelteAst(node.consequent, (child) => {
				if (child.type === 'Component' && child.name === 'Trash') {
					const sizeAttr = (child.attributes ?? []).find(
						(attr: Record<string, any>) => attr.type === 'Attribute' && attr.name === 'size'
					);
					const exprTag = Array.isArray(sizeAttr?.value)
						? sizeAttr.value.find((part: Record<string, any>) => part.type === 'ExpressionTag')
						: sizeAttr?.value;
					destructiveBranchTrashSize = exprTag?.expression?.value;
				}
			});
		}
	});
	assert.equal(renderedComponentNames.includes('Trash2'), false);
	assert.equal(renderedComponentNames.includes('Trash'), true);
	assert.equal(destructiveBranchTrashSize, 14);

	// Verify SSR output renders <Trash size={14} /> with canonical 24x24 SVG paths and preserves branch priority
	const trashIconSource = readFileSync(
		path.join(repoRoot, 'node_modules/@lucide/svelte/dist/icons/trash.svelte'),
		'utf8'
	);
	const expectedTrashPaths = [
		...trashIconSource.matchAll(/\["path",\s*\{\s*"d":\s*"([^"]+)"\s*\}\]/g)
	].map((match) => match[1]);
	assert.equal(expectedTrashPaths.length, 5);

	const snapshot = JSON.stringify(kitchen);
	const [addAction] = buildButlerActions(
		[{ type: 'recipe.upsert', recipe: { ...recipe, id: 'fresh-soup', title: 'Fresh Soup' } }],
		kitchen
	);
	const [updateAction] = buildButlerActions(
		[{ type: 'recipe.upsert', recipe: { ...recipe, title: 'Updated Title' } }],
		kitchen
	);
	const [completeAction] = buildButlerActions(
		[{ type: 'meal.complete', id: kitchen.meals[0].id, deductPantry: false }],
		kitchen
	);

	const html = renderButlerChatHtml({
		kitchen,
		messages: [
			{
				id: 1,
				role: 'assistant',
				content: 'Review your proposed kitchen actions.',
				snapshot,
				actions: [
					{ ...action, id: 'act-delete', status: 'pending' },
					{ ...addAction, id: 'act-add', status: 'pending' },
					{ ...updateAction, id: 'act-update', status: 'pending' },
					{ ...completeAction, id: 'act-complete', status: 'pending' }
				]
			}
		]
	});

	const actionButtons = [
		...html.matchAll(/<button[^>]*class="([^"]*action-button[^"]*)"[^>]*>([\s\S]*?)<\/button>/g)
	];
	assert.equal(actionButtons.length, 4);

	const [deleteButtonClasses, deleteButtonInner] = [actionButtons[0][1], actionButtons[0][2]];
	assert.match(deleteButtonClasses, /\bdestructive\b/);
	assert.match(deleteButtonInner, /width="14"/);
	assert.match(deleteButtonInner, /height="14"/);
	assert.match(deleteButtonInner, /viewBox="0 0 24 24"/);
	assert.match(deleteButtonInner, /\blucide-trash\b/);
	assert.match(deleteButtonInner, /Remove recipe\s*$/);
	const renderedDeletePaths = [...deleteButtonInner.matchAll(/<path d="([^"]+)">/g)].map(
		(match) => match[1]
	);
	assert.deepEqual(renderedDeletePaths, expectedTrashPaths);

	assert.match(actionButtons[1][2], /\blucide-plus\b/);
	assert.match(actionButtons[2][2], /\blucide-pencil\b/);
	assert.match(actionButtons[3][2], /\blucide-check\b/);

	const applyingHtml = renderButlerChatHtml({
		kitchen,
		applying: '1:act-delete',
		messages: [
			{
				id: 1,
				role: 'assistant',
				content: 'Removing recipe…',
				snapshot,
				actions: [{ ...action, id: 'act-delete', status: 'pending' }]
			}
		]
	});
	const applyingButton = applyingHtml.match(
		/<button[^>]*class="[^"]*action-button[^"]*"[^>]*>([\s\S]*?)<\/button>/
	);
	assert.ok(applyingButton);
	assert.match(applyingButton[1], /\blucide-loader-circle\b/);
	assert.match(applyingButton[1], /width="15"/);
	assert.doesNotMatch(applyingButton[1], /\blucide-trash\b/);
});

function collectSvelteFiles(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			collectSvelteFiles(fullPath, out);
		} else if (entry.name.endsWith('.svelte')) {
			out.push(fullPath);
		}
	}
	return out;
}

test('all src/**/*.svelte files import zero deprecated @lucide/svelte aliases and trigger zero TS6385 diagnostics', () => {
	const aliasesSource = readFileSync(
		path.join(repoRoot, 'node_modules/@lucide/svelte/dist/aliases/aliases.d.ts'),
		'utf8'
	);
	const deprecatedLucideExports = new Set<string>();
	for (const match of aliasesSource.matchAll(
		/\/\*\*[\s\S]*?@deprecated[\s\S]*?\*\/\s*default as (\w+)/g
	)) {
		deprecatedLucideExports.add(match[1]);
	}
	assert.equal(deprecatedLucideExports.has('Trash2'), true);
	assert.equal(deprecatedLucideExports.has('History'), true);
	assert.equal(deprecatedLucideExports.has('Trash'), false);
	assert.equal(deprecatedLucideExports.has('RotateCcwClock'), false);

	const svelteFiles = collectSvelteFiles(path.join(repoRoot, 'src')).sort();
	assert.ok(svelteFiles.length > 0, 'expected .svelte files under src/');

	const deprecatedByFile: Array<{ file: string; names: string[] }> = [];
	const virtualFiles = new Map<string, { relativeFile: string; source: string }>();
	const checkedRelativeFiles = new Set<string>();

	for (const [index, filePath] of svelteFiles.entries()) {
		const source = readFileSync(filePath, 'utf8');
		const ast = parse(source, { modern: true });
		const importedNames: string[] = [];
		const localValueNames: string[] = [];
		const importStatements: string[] = [];

		for (const scriptRoot of [ast.instance, ast.module]) {
			walkSvelteAst(scriptRoot, (node) => {
				if (node.type === 'ImportDeclaration' && node.source?.value === '@lucide/svelte') {
					importStatements.push(source.slice(node.start, node.end));
					const isTypeOnlyDecl = node.importKind === 'type';
					for (const spec of node.specifiers ?? []) {
						if (spec.type === 'ImportSpecifier') {
							const importedName =
								spec.imported.type === 'Identifier'
									? spec.imported.name
									: String(spec.imported.value);
							importedNames.push(importedName);
							if (!isTypeOnlyDecl && spec.importKind !== 'type') {
								localValueNames.push(spec.local.name);
							}
						}
					}
				}
			});
		}

		if (importStatements.length === 0) continue;

		const relativeFile = path.relative(repoRoot, filePath);
		checkedRelativeFiles.add(relativeFile);

		const deprecated = importedNames.filter((name) => deprecatedLucideExports.has(name));
		if (deprecated.length > 0) {
			deprecatedByFile.push({ file: relativeFile, names: deprecated });
		}

		const virtualCheckPath = path.join(path.dirname(filePath), `__lucide_check_${index}__.ts`);
		const virtualCheckSource = `${importStatements.join('\n')}\nexport const lucideIcons = [${localValueNames.join(', ')}];\n`;
		virtualFiles.set(virtualCheckPath, { relativeFile, source: virtualCheckSource });
	}

	assert.equal(checkedRelativeFiles.has('src/routes/+page.svelte'), true);
	assert.equal(checkedRelativeFiles.has('src/lib/components/RecipeDetail.svelte'), true);
	assert.equal(checkedRelativeFiles.has('src/lib/components/ButlerChat.svelte'), true);
	assert.deepEqual(deprecatedByFile, []);

	const configPath = path.join(repoRoot, 'tsconfig.json');
	const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
	const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
	const checkOptions: ts.CompilerOptions = { ...parsedConfig.options, types: [] };
	const virtualFileNames = [...virtualFiles.keys()];
	const languageService = ts.createLanguageService({
		getScriptFileNames: () => virtualFileNames,
		getScriptVersion: () => '1',
		getScriptSnapshot: (fileName) => {
			const virtual = virtualFiles.get(path.resolve(fileName));
			if (virtual) {
				return ts.ScriptSnapshot.fromString(virtual.source);
			}
			const text = ts.sys.readFile(fileName);
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
		},
		getCurrentDirectory: () => repoRoot,
		getCompilationSettings: () => checkOptions,
		getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
		fileExists: (fileName) =>
			virtualFiles.has(path.resolve(fileName)) || ts.sys.fileExists(fileName),
		readFile: (fileName) => {
			const virtual = virtualFiles.get(path.resolve(fileName));
			return virtual ? virtual.source : ts.sys.readFile(fileName);
		},
		readDirectory: ts.sys.readDirectory,
		directoryExists: ts.sys.directoryExists,
		getDirectories: ts.sys.getDirectories
	});

	const ts6385ByFile: Array<{ file: string; messages: string[] }> = [];
	try {
		for (const [virtualPath, { relativeFile }] of virtualFiles) {
			const diagnostics = languageService
				.getSuggestionDiagnostics(virtualPath)
				.filter((diag) => diag.code === 6385);
			if (diagnostics.length > 0) {
				ts6385ByFile.push({
					file: relativeFile,
					messages: diagnostics.map((diag) =>
						ts.flattenDiagnosticMessageText(diag.messageText, ' ')
					)
				});
			}
		}
	} finally {
		languageService.dispose();
	}

	assert.deepEqual(ts6385ByFile, []);
});

test('commands targeting the same resource are grouped in their original order', () => {
	const kitchen = createInitialState();
	const item = { id: 'same-item', name: 'Oats', quantity: 1, unit: 'kg', category: 'Dry goods' };
	const input = [
		{ type: 'pantry.upsert', item },
		{ type: 'pantry.delete', id: item.id },
		{ type: 'recipe.delete', id: kitchen.recipes[0].id }
	];
	const actions = buildButlerActions(input, kitchen);
	assert.equal(actions.length, 2);
	assert.equal(actions[0].label, 'Apply 2 changes');
	assert.deepEqual(actions[0].commands, input.slice(0, 2));
	assert.equal(actions[1].label, 'Remove recipe');
});

test('recipe removal groups with a command touching a scheduled referencing meal', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	const meal = {
		id: 'planned-lunch',
		date: '2026-10-24',
		slot: 'Lunch',
		recipeId: recipe.id,
		servings: 2
	};
	kitchen.meals = [meal];
	const input = [
		{ type: 'meal.delete', id: meal.id },
		{ type: 'recipe.delete', id: recipe.id }
	];
	const [action] = buildButlerActions(input, kitchen);
	assert.deepEqual(action.commands, input);
	assert.equal(action.destructive, true);
});

test('recipe edits group with completion of existing meals that reference them', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	kitchen.meals = [
		{ id: 'tonight', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	const updatedRecipe = { ...recipe, title: 'Updated chicken dinner' };
	const [action] = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe: updatedRecipe },
			{ type: 'meal.complete', id: 'tonight', deductPantry: true }
		],
		kitchen
	);
	assert.equal(action.commands.length, 2);
	const result = applyButlerCommands(kitchen, action.commands).state;
	assert.equal(result.recipes[0].title, 'Updated chicken dinner');
	assert.ok(result.meals[0].completedAt);
});

test('pantry changes group atomically with meal completion that deducts pantry', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	kitchen.meals = [
		{ id: 'tonight', date: '2026-10-23', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	const pantryItem = {
		id: 'garlic-pantry',
		name: 'garlic',
		quantity: 8,
		unit: 'cloves',
		category: 'Produce'
	};
	const [action] = buildButlerActions(
		[
			{ type: 'pantry.upsert', item: pantryItem },
			{ type: 'meal.complete', id: 'tonight', deductPantry: true }
		],
		kitchen
	);
	assert.equal(action.commands.length, 2);
	const result = applyButlerCommands(kitchen, action.commands).state;
	assert.equal(result.pantry.find((item) => item.id === pantryItem.id)?.quantity, 5);
	assert.ok(result.meals[0].completedAt);

	const explicitOptOut = buildButlerActions(
		[
			{ type: 'pantry.upsert', item: pantryItem },
			{ type: 'meal.complete', id: 'tonight', deductPantry: false }
		],
		kitchen
	);
	assert.equal(explicitOptOut.length, 2);
});

test('meal upsert preserves completion so a later completion cannot deduct pantry twice', () => {
	const kitchen = createInitialState();
	const originalRecipe = kitchen.recipes[0];
	kitchen.recipes = [
		{
			...originalRecipe,
			servings: 1,
			ingredients: [{ name: 'tomato', quantity: 1, unit: 'each' }]
		}
	];
	const meal = {
		id: 'completed-dinner',
		date: '2026-10-22',
		slot: 'Dinner',
		recipeId: originalRecipe.id,
		servings: 1
	};
	kitchen.meals = [meal];
	kitchen.pantry = [
		{ id: 'tomato', name: 'tomato', quantity: 2, unit: 'each', category: 'Produce' }
	];
	const now = new Date('2026-10-22T18:30:00.000Z');
	const completed = applyButlerCommands(
		kitchen,
		[{ type: 'meal.complete', id: meal.id, deductPantry: true }],
		now
	).state;
	assert.equal(completed.pantry[0].quantity, 1);
	const upserted = applyButlerCommands(
		completed,
		[{ type: 'meal.upsert', meal: { ...meal, date: '2026-10-23' } }],
		now
	).state;
	assert.equal(upserted.meals[0].completedAt, completed.meals[0].completedAt);
	assert.equal(upserted.meals[0].leftoverServings, completed.meals[0].leftoverServings);
	const repeated = applyButlerCommands(
		upserted,
		[{ type: 'meal.complete', id: meal.id, deductPantry: true }],
		now
	).state;
	assert.equal(repeated.pantry[0].quantity, 1);
});

test('moving an existing meal groups with removal of its previous recipe', () => {
	const kitchen = createInitialState();
	const oldRecipe = kitchen.recipes[0];
	const newRecipe = kitchen.recipes[1];
	kitchen.meals = [
		{ id: 'move-meal', date: '2026-10-24', slot: 'Lunch', recipeId: oldRecipe.id, servings: 2 }
	];
	const input = [
		{ type: 'recipe.delete', id: oldRecipe.id },
		{ type: 'meal.upsert', meal: { ...kitchen.meals[0], recipeId: newRecipe.id } }
	];
	const [action] = buildButlerActions(input, kitchen);
	assert.equal(action.commands.length, 2);
	const result = applyButlerCommands(kitchen, action.commands).state;
	assert.equal(
		result.recipes.some((recipe) => recipe.id === oldRecipe.id),
		false
	);
	assert.equal(result.meals[0].recipeId, newRecipe.id);
});

test('rating updates are grouped with changes to their recipe', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	const actions = buildButlerActions(
		[
			{ type: 'preferences.update', preferences: { ratings: { [recipe.id]: 5 } } },
			{ type: 'recipe.upsert', recipe: { ...recipe, title: 'Five star recipe' } }
		],
		kitchen
	);
	assert.equal(actions.length, 1);
	assert.equal(actions[0].commands.length, 2);
});

test('shopping item cards identify the shopping list and navigation labels are human readable', () => {
	const kitchen = createInitialState();
	const actions = buildButlerActions(
		[
			{
				type: 'shopping.upsert',
				item: { id: 'milk', name: 'Milk', quantity: 2, unit: 'L', checked: false }
			},
			{ type: 'navigate', page: 'saved' },
			{ type: 'ui', action: 'ai-settings' },
			{ type: 'ui', action: 'recipe-new' }
		],
		kitchen
	);
	assert.equal(actions[0].summary, 'Shopping list · 2 L');
	assert.equal(actions[1].title, 'Recipe collection');
	assert.equal(actions[1].label, 'Open recipe collection');
	assert.equal(actions[2].label, 'Open AI Settings');
	assert.equal(actions[3].title, 'New recipe');
	assert.equal(actions[3].label, 'Open new recipe');
});

test('invalid command payloads fail validation', () => {
	const kitchen = createInitialState();
	assert.throws(() =>
		buildButlerActions([{ type: 'recipe.upsert', recipe: { id: 'bad' } }], kitchen)
	);
	assert.throws(() => buildButlerActions([{ type: 'ui', action: 'execute' }], kitchen));
	assert.throws(() =>
		buildButlerActions([{ type: 'meal.complete', id: kitchen.meals[0].id }], kitchen)
	);
	assert.throws(() =>
		buildButlerActions([{ type: 'recipe.complete', id: kitchen.recipes[0].id }], kitchen)
	);
});

test('meal completion and leftover cards show recipe title, deduction status, and leftover count', () => {
	const kitchen = createInitialState();
	const meal = kitchen.meals[0];
	const recipe = kitchen.recipes.find((item) => item.id === meal.recipeId)!;

	const [deductAction] = buildButlerActions(
		[{ type: 'meal.complete', id: meal.id, deductPantry: true }],
		kitchen
	);
	assert.equal(deductAction.label, 'Complete meal');
	assert.equal(deductAction.title, recipe.title);
	assert.match(deductAction.summary, /Deducts pantry stock/);
	assert.match(deductAction.summary, /0 leftovers/);

	const [skipAction] = buildButlerActions(
		[{ type: 'meal.complete', id: meal.id, deductPantry: false, leftoverServings: 1 }],
		kitchen
	);
	assert.equal(skipAction.title, recipe.title);
	assert.match(skipAction.summary, /Pantry stock unchanged/);
	assert.match(skipAction.summary, /1 leftover\b/);

	// Cooked meal leftover update card shows updated leftover count
	const cookedKitchen = structuredClone(kitchen);
	cookedKitchen.meals[0] = {
		...meal,
		servings: 3,
		completedAt: '2026-10-22T18:30:00.000Z',
		leftoverServings: 3
	};
	const [leftoverAction] = buildButlerActions(
		[
			{
				type: 'meal.upsert',
				meal: { ...cookedKitchen.meals[0], leftoverServings: 2 }
			}
		],
		cookedKitchen
	);
	assert.equal(leftoverAction.label, 'Update meal');
	assert.equal(leftoverAction.title, recipe.title);
	assert.match(leftoverAction.summary, /2 leftovers/);
});

test('recipe.upsert preserves optional prepTime and cookTime and summarizes hands-on plus total duration', () => {
	const kitchen = createInitialState();
	const base = structuredClone(kitchen.recipes[0]);
	const makeAhead = {
		...base,
		id: 'overnight- oats-butler',
		title: 'Overnight Berry Oats',
		prepTime: 10,
		cookTime: 0,
		time: 490,
		servings: 2
	};
	const legacy = {
		...base,
		id: 'quick-soup-butler',
		title: 'Quick Tomato Soup',
		time: 25,
		servings: 4
	};

	const actions = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe: makeAhead },
			{ type: 'recipe.upsert', recipe: legacy }
		],
		kitchen
	);
	assert.equal(actions[0].summary, '10 min active · 8 hr 10 min total · 2 servings');
	assert.equal(actions[1].summary, '25 min · 4 servings');

	const applied = applyButlerCommands(kitchen, actions[0].commands).state;
	const saved = applied.recipes.find((r) => r.id === makeAhead.id)!;
	assert.equal(saved.prepTime, 10);
	assert.equal(saved.cookTime, 0);
	assert.equal(saved.time, 490);
});

test('frozen details keep target names and explicit verbs for meal, pantry, recipe, and shopping deletions before and after apply', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	const pantryItem = kitchen.pantry[0];
	kitchen.meals = [
		{ id: 'meal-1', date: '2026-10-25', slot: 'Dinner', recipeId: recipe.id, servings: 3 }
	];
	kitchen.shopping = [
		{ id: 'shop-1', name: 'Olive Oil', quantity: 500, unit: 'ml', checked: false }
	];

	const actions = buildButlerActions(
		[
			{ type: 'meal.delete', id: 'meal-1' },
			{ type: 'pantry.delete', id: pantryItem.id },
			{ type: 'shopping.delete', id: 'shop-1' },
			{ type: 'shopping.generate' },
			{ type: 'recipe.delete', id: kitchen.recipes[1].id }
		],
		structuredClone(kitchen)
	);
	assert.equal(actions.length, 1);
	const [planCard] = actions;
	assert.equal(planCard.details.length, 5);
	for (const line of planCard.details) {
		assert.doesNotMatch(line, /Kitchen update/);
	}
	assert.match(
		planCard.details[0],
		new RegExp(`^Remove meal: .*${recipe.title}.*Dinner.*2026-10-25`)
	);
	assert.match(planCard.details[1], new RegExp(`^Remove pantry item: ${pantryItem.name}`));
	assert.match(planCard.details[2], /^Remove shopping item: Olive Oil · 500 ml$/);
	assert.match(planCard.details[3], /^Update shopping list: Current week/);
	assert.match(planCard.details[4], new RegExp(`^Remove recipe: ${kitchen.recipes[1].title}`));

	// Mutate live kitchen state by applying the deletions; frozen details remain intact.
	const applied = applyButlerCommands(kitchen, planCard.commands, new Date('2026-10-23T12:00:00Z'));
	assert.equal(applied.state.meals.length, 0);
	assert.equal(
		applied.state.pantry.some((item) => item.id === pantryItem.id),
		false
	);
	assert.equal(
		applied.state.shopping.some((item) => item.id === 'shop-1'),
		false
	);
	assert.match(
		planCard.details[0],
		new RegExp(`^Remove meal: .*${recipe.title}.*Dinner.*2026-10-25`)
	);
	assert.match(planCard.details[1], new RegExp(`^Remove pantry item: ${pantryItem.name}`));
	assert.match(planCard.details[2], /^Remove shopping item: Olive Oil/);
	assert.match(planCard.details[4], new RegExp(`^Remove recipe: ${kitchen.recipes[1].title}`));
});

test('multi-action cards prefix every line with explicit verbs separating removals, additions, and updates', () => {
	const kitchen = createInitialState();
	const existingPantry = kitchen.pantry[0];
	const existingRecipe = kitchen.recipes[0];
	const newRecipe = { ...existingRecipe, id: 'herb-pasta', title: 'Herb Pasta' };
	kitchen.meals = [
		{
			id: 'old-dinner',
			date: '2026-10-24',
			slot: 'Dinner',
			recipeId: existingRecipe.id,
			servings: 2
		}
	];
	const [card] = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe: newRecipe },
			{ type: 'pantry.upsert', item: { ...existingPantry, quantity: existingPantry.quantity + 1 } },
			{
				type: 'pantry.upsert',
				item: { id: 'capers', name: 'Capers', quantity: 1, unit: 'jar', category: 'Pantry' }
			},
			{ type: 'pantry.delete', id: kitchen.pantry[1].id },
			{ type: 'meal.delete', id: 'old-dinner' },
			{
				type: 'meal.upsert',
				meal: {
					id: 'new-dinner',
					date: '2026-10-26',
					slot: 'Dinner',
					recipeId: 'herb-pasta',
					servings: 4
				}
			},
			{ type: 'shopping.generate', weekStart: '2026-10-26' }
		],
		kitchen
	);

	assert.match(card.details[0], /^Add recipe: Herb Pasta/);
	assert.match(card.details[1], new RegExp(`^Update pantry item: ${existingPantry.name}`));
	assert.match(card.details[2], /^Add pantry item: Capers/);
	assert.match(card.details[3], new RegExp(`^Remove pantry item: ${kitchen.pantry[1].name}`));
	assert.match(
		card.details[4],
		new RegExp(`^Remove meal: ${existingRecipe.title} · Dinner · 2026-10-24`)
	);
	assert.match(card.details[5], /^Schedule meal: Herb Pasta · Dinner · 2026-10-26 · 4 servings$/);
	assert.match(card.details[6], /^Update shopping list: Week of 2026-10-26/);
	for (const detail of card.details) {
		assert.equal(detail.includes('\n'), false);
		assert.doesNotMatch(detail, /Kitchen update/);
	}
});

test('meal completion cards show pantry deductions and leftover counts in summary and details', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	kitchen.meals = [
		{ id: 'lunch-1', date: '2026-10-24', slot: 'Lunch', recipeId: recipe.id, servings: 4 },
		{ id: 'dinner-1', date: '2026-10-24', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];

	const [withDeduction, withoutDeduction] = buildButlerActions(
		[
			{ type: 'meal.complete', id: 'lunch-1', deductPantry: true, leftoverServings: 2 },
			{ type: 'meal.complete', id: 'dinner-1', deductPantry: false }
		],
		kitchen
	);

	assert.equal(withDeduction.label, 'Complete meal');
	assert.equal(withDeduction.title, recipe.title);
	assert.match(withDeduction.summary, /Lunch · 2026-10-24/);
	assert.match(withDeduction.summary, /Deducts pantry stock/);
	assert.match(withDeduction.summary, /2 leftovers/);
	assert.match(
		withDeduction.details[0],
		new RegExp(
			`^Complete meal: ${recipe.title} · Lunch · 2026-10-24 · 4 servings · Deducts pantry stock · 2 leftover servings$`
		)
	);

	assert.match(withoutDeduction.summary, /Dinner · 2026-10-24/);
	assert.match(withoutDeduction.summary, /Pantry stock unchanged/);
	assert.match(withoutDeduction.summary, /0 leftovers/);
	assert.match(
		withoutDeduction.details[0],
		new RegExp(
			`^Complete meal: ${recipe.title} · Dinner · 2026-10-24 · 2 servings · Pantry stock unchanged · 0 leftover servings$`
		)
	);
});

test('account departure and sign-out cards are destructive while export cards use explicit export verbs and confirmation routing', () => {
	const kitchen = createInitialState();
	const actions = buildButlerActions(
		[
			{ type: 'ui', action: 'sign-out' },
			{ type: 'ui', action: 'delete-account' },
			{ type: 'ui', action: 'leave-household' },
			{ type: 'ui', action: 'export-kitchen' },
			{ type: 'ui', action: 'export-shopping' },
			{ type: 'ui', action: 'export-pending' }
		],
		kitchen
	);

	assert.equal(actions[0].label, 'Sign out');
	assert.equal(actions[0].destructive, true);
	assert.match(actions[0].details[0], /^Sign out:/);

	assert.equal(actions[1].label, 'Delete account');
	assert.equal(actions[1].destructive, true);
	assert.match(actions[1].details[0], /^Delete account:/);

	assert.equal(actions[2].label, 'Leave household');
	assert.equal(actions[2].destructive, true);
	assert.match(actions[2].details[0], /^Leave household:/);

	assert.equal(actions[3].label, 'Export kitchen data');
	assert.equal(actions[3].destructive, false);
	assert.doesNotMatch(actions[3].label, /^Open /);
	assert.match(actions[3].details[0], /^Export kitchen data:/);

	assert.equal(actions[4].label, 'Export shopping list');
	assert.equal(actions[4].destructive, false);
	assert.doesNotMatch(actions[4].label, /^Open /);
	assert.match(actions[4].details[0], /^Export shopping list:/);

	assert.equal(actions[5].label, 'Export pending changes');
	assert.equal(actions[5].destructive, false);
	assert.doesNotMatch(actions[5].label, /^Open /);
	assert.match(actions[5].details[0], /^Export pending changes:/);

	assert.deepEqual(resolveButlerControlTarget('sign-out'), { kind: 'confirm-sign-out' });
	assert.deepEqual(resolveButlerControlTarget('export-kitchen'), {
		kind: 'confirm-export',
		exportKind: 'kitchen'
	});
	assert.deepEqual(resolveButlerControlTarget('export-shopping'), {
		kind: 'confirm-export',
		exportKind: 'shopping'
	});
	assert.deepEqual(resolveButlerControlTarget('export-pending'), {
		kind: 'confirm-export',
		exportKind: 'pending'
	});
	assert.deepEqual(resolveButlerControlTarget('delete-account'), {
		kind: 'confirm-delete-account'
	});
	assert.deepEqual(resolveButlerControlTarget('leave-household'), {
		kind: 'confirm-leave-household'
	});
	assert.deepEqual(resolveButlerControlTarget('settings'), { kind: 'open', target: 'settings' });
});

test('undo reconciliation omits undo for navigation/dialog actions and closes stale recipe, editor, and cooking prompts', () => {
	const previous = createInitialState();
	const navResult = applyButlerCommands(previous, [{ type: 'navigate', page: 'planner' }]);
	const navCleanup = reconcileButlerUndoViews(
		previous,
		navResult.state,
		{ selectedId: previous.recipes[0].id },
		navResult.effects
	);
	assert.equal(navCleanup.changedKitchen, false);
	assert.equal(navCleanup.closeSelected, false);

	// Compound recipe upsert + open closes open RecipeDetail on undo while sparing unrelated recipes.
	const newRecipe = {
		...previous.recipes[0],
		id: 'basil-risotto',
		title: 'Mushroom Risotto',
		saved: true
	};
	const compoundResult = applyButlerCommands(previous, [
		{ type: 'recipe.upsert', recipe: newRecipe },
		{
			type: 'meal.upsert',
			meal: {
				id: 'risotto-dinner',
				date: '2026-10-27',
				slot: 'Dinner',
				recipeId: 'basil-risotto',
				servings: 2
			}
		},
		{ type: 'recipe.open', id: 'basil-risotto', mode: 'detail' }
	]);

	const detailCleanup = reconcileButlerUndoViews(
		previous,
		compoundResult.state,
		{ selectedId: 'basil-risotto' },
		compoundResult.effects
	);
	assert.equal(detailCleanup.changedKitchen, true);
	assert.equal(detailCleanup.closeSelected, true);

	const editorCleanup = reconcileButlerUndoViews(
		previous,
		compoundResult.state,
		{ editingRecipeId: 'basil-risotto', editingRecipeMode: 'edit' },
		compoundResult.effects
	);
	assert.equal(editorCleanup.closeEditor, true);

	const createdInCreateModeCleanup = reconcileButlerUndoViews(
		previous,
		compoundResult.state,
		{ editingRecipeId: 'basil-risotto', editingRecipeMode: 'create' },
		[]
	);
	assert.equal(createdInCreateModeCleanup.closeEditor, true);

	const cookCleanup = reconcileButlerUndoViews(
		previous,
		compoundResult.state,
		{ modal: 'cookMeal', cookingMealId: 'risotto-dinner' },
		compoundResult.effects
	);
	assert.equal(cookCleanup.clearCookingMeal, true);
	assert.equal(cookCleanup.closeModal, true);

	const planCleanup = reconcileButlerUndoViews(
		previous,
		compoundResult.state,
		{ modal: 'plan', selectedId: null, plannedRecipeId: 'basil-risotto' },
		[]
	);
	assert.equal(planCleanup.clearPlannedRecipe, true);
	assert.equal(planCleanup.closeModal, true);

	const unrelatedCleanup = reconcileButlerUndoViews(
		previous,
		compoundResult.state,
		{ selectedId: previous.recipes[1].id, editingPantryId: previous.pantry[0].id },
		[]
	);
	assert.equal(unrelatedCleanup.closeSelected, false);
	assert.equal(unrelatedCleanup.clearEditingPantry, false);

	const pantryResult = applyButlerCommands(previous, [
		{
			type: 'pantry.upsert',
			item: { ...previous.pantry[0], quantity: previous.pantry[0].quantity + 2 }
		}
	]);
	const pantryCleanup = reconcileButlerUndoViews(
		previous,
		pantryResult.state,
		{
			editingPantryId: previous.pantry[0].id,
			editingRecipeId: 'manual-draft-unsaved',
			editingRecipeMode: 'create'
		},
		pantryResult.effects
	);
	assert.equal(pantryCleanup.clearEditingPantry, true);
	assert.equal(pantryCleanup.closeEditor, false);

	// Even without editingRecipeMode specified, an unsaved draft absent from both snapshots is not treated as stale.
	const implicitDraftCleanup = reconcileButlerUndoViews(
		previous,
		pantryResult.state,
		{
			editingRecipeId: 'manual-draft-unsaved',
			selectedId: 'untracked-recipe',
			editingShoppingId: 'untracked-shopping'
		},
		pantryResult.effects
	);
	assert.equal(implicitDraftCleanup.closeEditor, false);
	assert.equal(implicitDraftCleanup.closeSelected, false);
	assert.equal(implicitDraftCleanup.clearEditingShopping, false);
});

test('recipe.upsert detail lines truncate verbose ingredient and step text cleanly within MAX_COMMAND_DETAIL_LENGTH', () => {
	const kitchen = createInitialState();
	const verboseRecipe = {
		...kitchen.recipes[0],
		id: 'feast-braise',
		title: 'Slow-Braised Sunday Short Ribs with Roasted Garlic Polenta and Gremolata Herb Drizzle',
		ingredients: Array.from({ length: 12 }, (_, index) => ({
			name: `hand-trimmed heirloom culinary ingredient number ${index + 1} with extra preparation notes`,
			quantity: index + 1,
			unit: 'tablespoons'
		})),
		steps: Array.from(
			{ length: 9 },
			(_, index) =>
				`Carefully sear batch ${index + 1} over medium-high heat in a heavy enameled Dutch oven until deeply browned on every side before deglazing.`
		)
	};

	const [action] = buildButlerActions([{ type: 'recipe.upsert', recipe: verboseRecipe }], kitchen);
	assert.equal(action.details.length, 1);
	const detail = action.details[0];
	assert.equal(detail.includes('\n'), false);
	assert.ok(
		detail.length <= MAX_COMMAND_DETAIL_LENGTH,
		`expected detail length ${detail.length} <= ${MAX_COMMAND_DETAIL_LENGTH}`
	);
	assert.match(detail, /^Add recipe: Slow-Braised Sunday Short Ribs/);
	assert.equal(detail.includes('Ingredients:'), true);
	assert.equal(detail.includes('(+8 more)'), true);
	assert.equal(detail.includes('Steps:'), true);
	assert.equal(detail.includes('(+6 more)'), true);
});

test('formatButlerHistoryContent splits [User applied] mutations from [User opened] UI/navigation actions', () => {
	const kitchen = createInitialState();
	const [pantryAction, navAction, signOutAction, dismissedAction] = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: { id: 'basil-salt', name: 'Sea Salt', quantity: 1, unit: 'box', category: 'Spices' }
			},
			{ type: 'navigate', page: 'planner' },
			{ type: 'ui', action: 'sign-out' },
			{ type: 'recipe.delete', id: kitchen.recipes[0].id }
		],
		kitchen
	);

	const mixedContent = formatButlerHistoryContent({
		content: 'Here are the actions you asked for.',
		actions: [
			{ ...pantryAction, status: 'applied' },
			{ ...navAction, status: 'applied' },
			{ ...signOutAction, status: 'applied' },
			{ ...dismissedAction, status: 'dismissed' }
		]
	});
	assert.equal(
		mixedContent,
		'Here are the actions you asked for.\n\n[User applied: Sea Salt]\n[User opened: Meal planner; Sign out]'
	);

	const pendingOnlyContent = formatButlerHistoryContent({
		content: 'Nothing clicked yet.',
		actions: [{ ...pantryAction, status: 'pending' }]
	});
	assert.equal(pendingOnlyContent, 'Nothing clicked yet.');
});

test('buildButlerUndoState reverts command mutations while preserving inline pantry and shopping commits', () => {
	const previous = createInitialState();
	previous.pantry = [
		{ id: 'p-milk', name: 'Milk', quantity: 1, unit: 'L', category: 'Dairy', sample: true },
		{ id: 'p-onion', name: 'Onion', quantity: 2, unit: 'each', category: 'Produce' }
	];
	previous.shopping = [
		{ id: 's-eggs', name: 'Eggs', quantity: 6, unit: 'each', checked: false },
		{ id: 's-bread', name: 'Bread', quantity: 1, unit: 'loaf', checked: false }
	];

	const commandApplied = applyButlerCommands(structuredClone(previous), [
		{
			type: 'pantry.upsert',
			item: { id: 'p-garlic', name: 'Garlic', quantity: 4, unit: 'cloves', category: 'Produce' }
		},
		{ type: 'pantry.delete', id: 'p-onion' },
		{
			type: 'shopping.upsert',
			item: { id: 's-lemons', name: 'Lemons', quantity: 3, unit: 'each', checked: false }
		},
		{ type: 'shopping.delete', id: 's-bread' }
	]).state;

	// When no post-effect inline commits occur, undo restores previous identically.
	assert.deepEqual(
		buildButlerUndoState(previous, commandApplied, structuredClone(commandApplied)),
		previous
	);

	// Simulate navigate() committing active pantry (promoting sample) and shopping inline drafts.
	const postEffects = structuredClone(commandApplied);
	postEffects.pantry = postEffects.pantry.map((item) =>
		item.id === 'p-milk'
			? { id: 'p-milk', name: 'Whole milk', quantity: 4, unit: 'L', category: 'Dairy' }
			: item
	);
	postEffects.shopping = postEffects.shopping.map((item) =>
		item.id === 's-eggs' ? { ...item, name: 'Pasture eggs', quantity: 12, unit: 'count' } : item
	);

	const restored = buildButlerUndoState(previous, commandApplied, postEffects);
	assert.deepEqual(restored.pantry, [
		{ id: 'p-milk', name: 'Whole milk', quantity: 4, unit: 'L', category: 'Dairy' },
		{ id: 'p-onion', name: 'Onion', quantity: 2, unit: 'each', category: 'Produce' }
	]);
	assert.deepEqual(restored.shopping, [
		{ id: 's-eggs', name: 'Pasture eggs', quantity: 12, unit: 'count', checked: false },
		{ id: 's-bread', name: 'Bread', quantity: 1, unit: 'loaf', checked: false }
	]);
});

test('recipe.duplicate and recipe.share build non-destructive action cards without mutating kitchen state', () => {
	const kitchen = createInitialState();
	const snapshot = structuredClone(kitchen);
	const first = kitchen.recipes[0];
	const second = kitchen.recipes[1];

	const actions = buildButlerActions(
		[
			{ type: 'recipe.duplicate', id: first.id, servings: 6 },
			{ type: 'recipe.share', id: second.id, servings: 4 }
		],
		kitchen
	);
	assert.deepEqual(kitchen, snapshot);
	assert.equal(actions.length, 2);

	assert.equal(actions[0].label, 'Duplicate recipe');
	assert.equal(actions[0].title, first.title);
	assert.equal(actions[0].summary, 'Open a copy in the editor · 6 servings');
	assert.equal(actions[0].destructive, false);
	assert.match(actions[0].details[0], /^Duplicate recipe:/);
	assert.doesNotMatch(actions[0].details[0], /Kitchen update/);

	assert.equal(actions[1].label, 'Share recipe');
	assert.equal(actions[1].title, second.title);
	assert.equal(actions[1].summary, 'Plain-text recipe · 4 servings');
	assert.equal(actions[1].destructive, false);
	assert.match(actions[1].details[0], /^Share recipe:/);
	assert.doesNotMatch(actions[1].details[0], /Kitchen update/);

	const bulkKitchen = structuredClone(kitchen);
	bulkKitchen.recipes[0].servings = 1;
	bulkKitchen.recipes[0].ingredients = [{ name: 'Water', quantity: 600_000, unit: 'g' }];
	const [overflowDuplicateAction] = buildButlerActions(
		[{ type: 'recipe.duplicate', id: bulkKitchen.recipes[0].id, servings: 2 }],
		bulkKitchen
	);
	assert.match(
		overflowDuplicateAction.details[0],
		/Note: Scaling "Water" to 2 servings produces 1,200,000 g/
	);

	// Non-mutating duplicate/share effects do not get absorbed into shopping.generate plan mutations
	const withShoppingRefresh = buildButlerActions(
		[
			{ type: 'shopping.generate', weekStart: '2026-10-19' },
			{ type: 'recipe.share', id: first.id }
		],
		kitchen
	);
	assert.equal(withShoppingRefresh.length, 2);
});

test('shopping.generate cards summarize multi-day ranges, single-day spans, legacy weeks, and default refreshes', () => {
	const kitchen = createInitialState();

	const [rangeAction] = buildButlerActions(
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-29' }],
		kitchen
	);
	assert.equal(rangeAction.label, 'Update shopping list');
	assert.equal(rangeAction.title, 'Shopping list');
	assert.equal(rangeAction.summary, '2026-10-24 to 2026-10-29');
	assert.equal(
		rangeAction.details[0],
		'Update shopping list: 2026-10-24 to 2026-10-29 · refresh from meal plan and pantry'
	);

	const [singleDayAction] = buildButlerActions(
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-24' }],
		kitchen
	);
	assert.equal(singleDayAction.summary, 'Meals on 2026-10-24');
	assert.equal(
		singleDayAction.details[0],
		'Update shopping list: Meals on 2026-10-24 · refresh from meal plan and pantry'
	);

	const [weekAction] = buildButlerActions(
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		kitchen
	);
	assert.equal(weekAction.summary, 'Week of 2026-10-19');
	assert.equal(
		weekAction.details[0],
		'Update shopping list: Week of 2026-10-19 · refresh from meal plan and pantry'
	);

	const [defaultAction] = buildButlerActions([{ type: 'shopping.generate' }], kitchen);
	assert.equal(defaultAction.summary, 'Refresh from your meal plan and pantry.');
	assert.equal(
		defaultAction.details[0],
		'Update shopping list: Current week · refresh from meal plan and pantry'
	);
});

test('pantry and shopping action summaries and details format 6-decimal quantities while preserving stored values', () => {
	const kitchen = createInitialState();
	const actions = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-oil',
					name: 'Olive oil',
					quantity: 0.333333,
					unit: 'cup',
					category: 'Pantry',
					expires: '2026-12-01'
				}
			},
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-eggs',
					name: 'Eggs',
					quantity: 1.666667,
					unit: 'piece',
					category: 'Dairy'
				}
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'shop-saffron',
					name: 'Saffron',
					quantity: 0.0025,
					unit: 'tsp',
					checked: false
				}
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'shop-milk',
					name: 'Milk',
					quantity: 1.666667,
					unit: 'L',
					checked: false
				}
			},
			{
				type: 'shopping.upsert',
				item: {
					id: 'shop-eggs',
					name: 'Eggs',
					quantity: 1.666667,
					unit: '',
					checked: false
				}
			}
		],
		kitchen
	);

	assert.equal(actions.length, 5);
	assert.equal(actions[0].summary, 'Pantry · 0.33 cup · expires 2026-12-01');
	assert.equal(actions[1].summary, 'Pantry · 1.67 piece');
	assert.equal(actions[2].summary, 'Shopping list · 0.0025 tsp');
	assert.equal(actions[3].summary, 'Shopping list · 1.67 L');
	assert.match(actions[0].details[0], /0\.33 cup/);
	assert.doesNotMatch(actions[0].details[0], /0\.333333/);
	assert.match(actions[2].details[0], /0\.0025 tsp/);
	assert.equal(actions[4].summary, 'Shopping list · 1.67');

	let updated = kitchen;
	for (const action of actions) updated = applyButlerCommands(updated, action.commands).state;
	assert.equal(updated.pantry.find((item) => item.id === 'pantry-oil')?.quantity, 0.333333);
	assert.equal(updated.shopping.find((item) => item.id === 'shop-milk')?.quantity, 1.666667);
	assert.equal(updated.shopping.find((item) => item.id === 'shop-saffron')?.quantity, 0.0025);
});

test('recipe.complete and cook-mode recipe.open produce clear action cards and group related updates', () => {
	const kitchen = createInitialState();
	const [single] = buildButlerActions(
		[
			{
				type: 'recipe.complete',
				id: 'tomato-butter-beans',
				servings: 4,
				deductPantry: true,
				leftoverServings: 1
			}
		],
		kitchen
	);
	assert.equal(single.label, 'Mark cooked');
	assert.equal(single.title, 'Tomato butter beans with garlicky toast');
	assert.equal(single.summary, '4 servings · Deducts pantry stock · 1 leftover');
	assert.equal(single.destructive, false);

	const ungroupedWithoutDeduction = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'extra-coffee',
					name: 'coffee beans',
					quantity: 250,
					unit: 'g',
					category: 'Pantry'
				}
			},
			{ type: 'recipe.complete', id: 'tomato-butter-beans', deductPantry: false }
		],
		kitchen
	);
	assert.equal(ungroupedWithoutDeduction.length, 2);
	assert.equal(ungroupedWithoutDeduction[1].label, 'Mark cooked');
	assert.equal(
		ungroupedWithoutDeduction[1].summary,
		'2 servings · Pantry stock unchanged · 0 leftovers'
	);

	const [openCook] = buildButlerActions(
		[{ type: 'recipe.open', id: 'tomato-butter-beans', mode: 'cook' }],
		kitchen
	);
	assert.equal(openCook.label, 'Cook recipe');
	assert.equal(openCook.summary, 'Open cook completion');

	const groupedWithPantryAndRating = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'extra-spinach',
					name: 'baby spinach',
					quantity: 2,
					unit: 'cups',
					category: 'Produce'
				}
			},
			{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 4, deductPantry: true },
			{ type: 'preferences.update', preferences: { ratings: { 'tomato-butter-beans': 5 } } }
		],
		kitchen
	);
	assert.equal(groupedWithPantryAndRating.length, 1);
	const applied = applyButlerCommands(kitchen, groupedWithPantryAndRating[0].commands).state;
	assert.equal(applied.preferences.ratings?.['tomato-butter-beans'], 5);
	assert.equal(applied.pantry.find((item) => item.id === 'extra-spinach')?.quantity, 0);
	assert.ok(
		applied.meals.some(
			(meal) => meal.recipeId === 'tomato-butter-beans' && meal.slot === 'Unscheduled'
		)
	);
});

test('recipe.complete with deductPantry groups genuinely dependent stock additions while leaving unrelated pantry edits unapplied', () => {
	const kitchen = createInitialState();
	const now = new Date('2026-11-29T18:00:00.000Z');
	const dependentBeans = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'pantry-beans',
			name: 'cannellini beans',
			quantity: 2,
			unit: 'can (15 oz)',
			category: 'Canned goods'
		}
	};
	const unrelatedCoffee = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'extra-coffee',
			name: 'coffee beans',
			quantity: 250,
			unit: 'g',
			category: 'Pantry'
		}
	};
	const unrelatedDelete = {
		type: 'pantry.delete' as const,
		id: 'pantry-eggs'
	};
	const surplusSpinach = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'surplus-spinach',
			name: 'baby spinach',
			quantity: 2,
			unit: 'cups',
			category: 'Produce'
		}
	};
	const completeBeans = {
		type: 'recipe.complete' as const,
		id: 'tomato-butter-beans',
		servings: 2,
		deductPantry: true
	};

	const actions = buildButlerActions(
		[dependentBeans, unrelatedCoffee, unrelatedDelete, surplusSpinach, completeBeans],
		kitchen,
		now
	);
	assert.equal(actions.length, 4);

	const cookAction = actions[0];
	assert.equal(cookAction.label, 'Apply 2 changes');
	assert.equal(cookAction.destructive, false);
	assert.deepEqual(cookAction.commands, [dependentBeans, completeBeans]);

	assert.equal(actions[1].label, 'Add item');
	assert.equal(actions[1].title, 'coffee beans');
	assert.deepEqual(actions[1].commands, [unrelatedCoffee]);

	assert.equal(actions[2].label, 'Remove item');
	assert.equal(actions[2].title, 'eggs');
	assert.equal(actions[2].destructive, true);
	assert.deepEqual(actions[2].commands, [unrelatedDelete]);

	assert.equal(actions[3].label, 'Add item');
	assert.equal(actions[3].title, 'baby spinach');
	assert.deepEqual(actions[3].commands, [surplusSpinach]);

	// Applying only the cook card deducts from the dependent stock addition while leaving unrelated edits unapplied.
	const afterCook = applyButlerCommands(kitchen, cookAction.commands, now).state;
	assert.ok(
		afterCook.meals.some(
			(meal) =>
				meal.recipeId === 'tomato-butter-beans' &&
				meal.slot === 'Unscheduled' &&
				meal.completedAt === now.toISOString()
		)
	);
	assert.equal(afterCook.pantry.find((item) => item.id === 'pantry-beans')?.quantity, 1);
	assert.equal(afterCook.pantry.find((item) => item.id === 'pantry-spinach')?.quantity, 0);
	assert.equal(
		afterCook.pantry.some((item) => item.id === 'extra-coffee'),
		false
	);
	assert.equal(
		afterCook.pantry.some((item) => item.id === 'surplus-spinach'),
		false
	);
	assert.equal(afterCook.pantry.find((item) => item.id === 'pantry-eggs')?.quantity, 4);

	// Preceding expiry adjustment that shifts which lot consumePantry deducts is also grouped as dependent.
	const expiryKitchen = createInitialState();
	expiryKitchen.pantry = [
		{
			id: 'spinach-lot-a',
			name: 'baby spinach',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-12-01'
		},
		{
			id: 'spinach-lot-b',
			name: 'baby spinach',
			quantity: 2,
			unit: 'cups',
			category: 'Produce',
			expires: '2026-12-05'
		}
	];
	const expiryShiftActions = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'spinach-lot-a',
					name: 'baby spinach',
					quantity: 2,
					unit: 'cups',
					category: 'Produce',
					expires: '2026-12-10'
				}
			},
			unrelatedCoffee,
			completeBeans
		],
		expiryKitchen,
		now
	);
	assert.equal(expiryShiftActions.length, 2);
	assert.equal(expiryShiftActions[0].commands.length, 2);
	assert.deepEqual(expiryShiftActions[1].commands, [unrelatedCoffee]);
});

test('later pantry writes on a consumed lot stay out of the cook card and remain independently approvable', () => {
	const kitchen = createInitialState();
	const now = new Date('2026-11-29T18:15:00.000Z');
	const addTwoUnits = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'new-beans-lot',
			name: 'cannellini beans',
			quantity: 2,
			unit: 'can (15 oz)',
			category: 'Canned goods'
		}
	};
	const completeOneUnitRecipe = {
		type: 'recipe.complete' as const,
		id: 'tomato-butter-beans',
		servings: 2,
		deductPantry: true
	};
	const deleteLotLater = {
		type: 'pantry.delete' as const,
		id: 'new-beans-lot'
	};

	const actions = buildButlerActions(
		[addTwoUnits, completeOneUnitRecipe, deleteLotLater],
		kitchen,
		now
	);
	assert.equal(actions.length, 2);
	assert.equal(actions[0].label, 'Apply 2 changes');
	assert.equal(actions[0].destructive, false);
	assert.deepEqual(actions[0].commands, [addTwoUnits, completeOneUnitRecipe]);

	assert.equal(actions[1].label, 'Remove item');
	assert.equal(actions[1].destructive, true);
	assert.deepEqual(actions[1].commands, [deleteLotLater]);

	const afterCook = applyButlerCommands(kitchen, actions[0].commands, now).state;
	assert.ok(
		afterCook.meals.some(
			(meal) =>
				meal.recipeId === 'tomato-butter-beans' &&
				meal.slot === 'Unscheduled' &&
				meal.completedAt === now.toISOString()
		)
	);
	assert.equal(afterCook.pantry.find((item) => item.id === 'new-beans-lot')?.quantity, 1);

	// The later deletion remains independently approvable after applying the cook card.
	const afterLaterDelete = applyButlerCommands(afterCook, actions[1].commands, now).state;
	assert.equal(
		afterLaterDelete.pantry.some((item) => item.id === 'new-beans-lot'),
		false
	);

	// Post-cook pantry upserts on the same lot also stay out of the cook card and group with later post-cook writes.
	const updateLotLater = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'new-beans-lot',
			name: 'cannellini beans',
			quantity: 4,
			unit: 'can (15 oz)',
			category: 'Canned goods'
		}
	};
	const withPostCookUpsert = buildButlerActions(
		[addTwoUnits, completeOneUnitRecipe, updateLotLater, deleteLotLater],
		kitchen,
		now
	);
	assert.equal(withPostCookUpsert.length, 2);
	assert.deepEqual(withPostCookUpsert[0].commands, [addTwoUnits, completeOneUnitRecipe]);
	assert.deepEqual(withPostCookUpsert[1].commands, [updateLotLater, deleteLotLater]);
	const afterCookOnly = applyButlerCommands(kitchen, withPostCookUpsert[0].commands, now).state;
	assert.equal(afterCookOnly.pantry.find((item) => item.id === 'new-beans-lot')?.quantity, 1);
	const afterPostCookWrites = applyButlerCommands(
		afterCookOnly,
		withPostCookUpsert[1].commands,
		now
	).state;
	assert.equal(
		afterPostCookWrites.pantry.some((item) => item.id === 'new-beans-lot'),
		false
	);
});

test('mixed batches where scheduled completion or shopping refresh joins the cook transitively keep unrelated and later pantry edits separate', () => {
	const now = new Date('2026-11-29T18:30:00.000Z');
	const unrelatedCoffee = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'extra-coffee',
			name: 'coffee beans',
			quantity: 250,
			unit: 'g',
			category: 'Pantry'
		}
	};
	const unrelatedDelete = {
		type: 'pantry.delete' as const,
		id: 'pantry-eggs'
	};

	// 1. Scheduled completion joining the cook transitively (same recipe + shared dependent lot + later lot delete)
	const scheduledSameRecipeKitchen = createInitialState();
	scheduledSameRecipeKitchen.meals = [
		{
			id: 'scheduled-beans-lunch',
			date: '2026-11-29',
			slot: 'Lunch',
			recipeId: 'tomato-butter-beans',
			servings: 2
		}
	];
	const addThreeBeans = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'shared-beans-lot',
			name: 'cannellini beans',
			quantity: 3,
			unit: 'can (15 oz)',
			category: 'Canned goods'
		}
	};
	const completeScheduledBeans = {
		type: 'meal.complete' as const,
		id: 'scheduled-beans-lunch',
		deductPantry: true
	};
	const completeUnscheduledBeans = {
		type: 'recipe.complete' as const,
		id: 'tomato-butter-beans',
		servings: 2,
		deductPantry: true
	};
	const deleteSharedBeansLater = {
		type: 'pantry.delete' as const,
		id: 'shared-beans-lot'
	};

	const scheduledJoinedActions = buildButlerActions(
		[
			addThreeBeans,
			unrelatedCoffee,
			unrelatedDelete,
			completeScheduledBeans,
			completeUnscheduledBeans,
			deleteSharedBeansLater
		],
		scheduledSameRecipeKitchen,
		now
	);
	assert.equal(scheduledJoinedActions.length, 4);
	assert.equal(scheduledJoinedActions[0].destructive, false);
	assert.deepEqual(scheduledJoinedActions[0].commands, [
		addThreeBeans,
		completeScheduledBeans,
		completeUnscheduledBeans
	]);
	assert.deepEqual(scheduledJoinedActions[1].commands, [unrelatedCoffee]);
	assert.deepEqual(scheduledJoinedActions[2].commands, [unrelatedDelete]);
	assert.deepEqual(scheduledJoinedActions[3].commands, [deleteSharedBeansLater]);

	const afterScheduledAndCook = applyButlerCommands(
		scheduledSameRecipeKitchen,
		scheduledJoinedActions[0].commands,
		now
	).state;
	assert.equal(
		afterScheduledAndCook.meals.find((meal) => meal.id === 'scheduled-beans-lunch')?.completedAt,
		now.toISOString()
	);
	assert.ok(
		afterScheduledAndCook.meals.some(
			(meal) =>
				meal.recipeId === 'tomato-butter-beans' &&
				meal.slot === 'Unscheduled' &&
				meal.completedAt === now.toISOString()
		)
	);
	assert.equal(
		afterScheduledAndCook.pantry.find((item) => item.id === 'shared-beans-lot')?.quantity,
		1
	);
	assert.equal(
		afterScheduledAndCook.pantry.some((item) => item.id === 'extra-coffee'),
		false
	);
	assert.equal(afterScheduledAndCook.pantry.find((item) => item.id === 'pantry-eggs')?.quantity, 4);

	let afterIndependentPantryApprovals = afterScheduledAndCook;
	for (const pendingPantryAction of scheduledJoinedActions.slice(1)) {
		afterIndependentPantryApprovals = applyButlerCommands(
			afterIndependentPantryApprovals,
			pendingPantryAction.commands,
			now
		).state;
	}
	assert.equal(
		afterIndependentPantryApprovals.pantry.find((item) => item.id === 'extra-coffee')?.quantity,
		250
	);
	assert.equal(
		afterIndependentPantryApprovals.pantry.some((item) => item.id === 'pantry-eggs'),
		false
	);
	assert.equal(
		afterIndependentPantryApprovals.pantry.some((item) => item.id === 'shared-beans-lot'),
		false
	);

	// Scheduled completion on a different recipe joining the cook transitively via shared garlic stock
	const crossRecipeKitchen = createInitialState();
	crossRecipeKitchen.meals = [
		{
			id: 'tonight-chicken',
			date: '2026-11-29',
			slot: 'Dinner',
			recipeId: 'lemon-herb-chicken',
			servings: 2
		}
	];
	const addGarlicCloves = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'shared-garlic-cloves',
			name: 'garlic',
			quantity: 8,
			unit: 'cloves',
			category: 'Produce'
		}
	};
	const completeChickenMeal = {
		type: 'meal.complete' as const,
		id: 'tonight-chicken',
		deductPantry: true
	};
	const deleteGarlicLater = {
		type: 'pantry.delete' as const,
		id: 'shared-garlic-cloves'
	};
	const crossRecipeActions = buildButlerActions(
		[
			addGarlicCloves,
			unrelatedCoffee,
			completeChickenMeal,
			completeUnscheduledBeans,
			deleteGarlicLater
		],
		crossRecipeKitchen,
		now
	);
	assert.equal(crossRecipeActions.length, 3);
	assert.deepEqual(crossRecipeActions[0].commands, [
		addGarlicCloves,
		completeChickenMeal,
		completeUnscheduledBeans
	]);
	assert.deepEqual(crossRecipeActions[1].commands, [unrelatedCoffee]);
	assert.deepEqual(crossRecipeActions[2].commands, [deleteGarlicLater]);
	const afterCrossRecipeCook = applyButlerCommands(
		crossRecipeKitchen,
		crossRecipeActions[0].commands,
		now
	).state;
	assert.equal(
		afterCrossRecipeCook.pantry.find((item) => item.id === 'shared-garlic-cloves')?.quantity,
		3
	);

	// 2. Shopping refresh joining the cook transitively (with planned meal, dependent stock, unrelated edits, and later lot deletion)
	const refreshKitchen = createInitialState();
	const addTwoBeans = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'refresh-beans-lot',
			name: 'cannellini beans',
			quantity: 2,
			unit: 'can (15 oz)',
			category: 'Canned goods'
		}
	};
	const plannedSalmonMeal = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'monday-salmon',
			date: '2026-11-30',
			slot: 'Dinner' as const,
			recipeId: 'sesame-salmon-bowls',
			servings: 2
		}
	};
	const deleteRefreshBeansLater = {
		type: 'pantry.delete' as const,
		id: 'refresh-beans-lot'
	};
	const shoppingRefresh = {
		type: 'shopping.generate' as const,
		weekStart: '2026-11-30'
	};

	const refreshJoinedActions = buildButlerActions(
		[
			addTwoBeans,
			unrelatedCoffee,
			unrelatedDelete,
			plannedSalmonMeal,
			completeUnscheduledBeans,
			deleteRefreshBeansLater,
			shoppingRefresh
		],
		refreshKitchen,
		now
	);
	assert.equal(refreshJoinedActions.length, 4);
	assert.equal(refreshJoinedActions[0].label, 'Apply plan');
	assert.equal(refreshJoinedActions[0].destructive, false);
	assert.deepEqual(refreshJoinedActions[0].commands, [
		addTwoBeans,
		plannedSalmonMeal,
		completeUnscheduledBeans,
		shoppingRefresh
	]);
	assert.deepEqual(refreshJoinedActions[1].commands, [unrelatedCoffee]);
	assert.deepEqual(refreshJoinedActions[2].commands, [unrelatedDelete]);
	assert.deepEqual(refreshJoinedActions[3].commands, [deleteRefreshBeansLater]);

	const afterPlanAndCook = applyButlerCommands(
		refreshKitchen,
		refreshJoinedActions[0].commands,
		now
	).state;
	assert.ok(
		afterPlanAndCook.meals.some(
			(meal) =>
				meal.recipeId === 'tomato-butter-beans' &&
				meal.slot === 'Unscheduled' &&
				meal.completedAt === now.toISOString()
		)
	);
	assert.ok(afterPlanAndCook.meals.some((meal) => meal.id === 'monday-salmon'));
	assert.ok(afterPlanAndCook.shopping.some((item) => item.sourceKey === 'week:2026-11-30'));
	assert.equal(
		afterPlanAndCook.pantry.find((item) => item.id === 'refresh-beans-lot')?.quantity,
		1
	);
	assert.equal(
		afterPlanAndCook.pantry.some((item) => item.id === 'extra-coffee'),
		false
	);
	assert.equal(afterPlanAndCook.pantry.find((item) => item.id === 'pantry-eggs')?.quantity, 4);

	let afterRefreshPantryApprovals = afterPlanAndCook;
	for (const pendingPantryAction of refreshJoinedActions.slice(1)) {
		afterRefreshPantryApprovals = applyButlerCommands(
			afterRefreshPantryApprovals,
			pendingPantryAction.commands,
			now
		).state;
	}
	assert.equal(
		afterRefreshPantryApprovals.pantry.find((item) => item.id === 'extra-coffee')?.quantity,
		250
	);
	assert.equal(
		afterRefreshPantryApprovals.pantry.some((item) => item.id === 'pantry-eggs'),
		false
	);
	assert.equal(
		afterRefreshPantryApprovals.pantry.some((item) => item.id === 'refresh-beans-lot'),
		false
	);

	// Shopping refresh paired with deductPantry: false also leaves unrelated pantry edits separate and unapplied
	const optOutRefreshActions = buildButlerActions(
		[
			unrelatedCoffee,
			{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 2, deductPantry: false },
			shoppingRefresh
		],
		refreshKitchen,
		now
	);
	assert.equal(optOutRefreshActions.length, 2);
	assert.deepEqual(optOutRefreshActions[0].commands, [unrelatedCoffee]);
	assert.deepEqual(optOutRefreshActions[1].commands, [
		{ type: 'recipe.complete', id: 'tomato-butter-beans', servings: 2, deductPantry: false },
		shoppingRefresh
	]);
	const afterOptOutRefresh = applyButlerCommands(
		refreshKitchen,
		optOutRefreshActions[1].commands,
		now
	).state;
	assert.deepEqual(afterOptOutRefresh.pantry, refreshKitchen.pantry);
});

test('cooking does not approve a surplus increase to an existing consumed pantry lot', () => {
	const kitchen = createInitialState();
	const existingBeans = {
		id: 'existing-beans',
		name: 'cannellini beans',
		quantity: 1,
		unit: 'can (15 oz)',
		category: 'Canned goods'
	};
	kitchen.pantry.push(existingBeans);
	const stockIncrease = {
		type: 'pantry.upsert' as const,
		item: { ...existingBeans, quantity: 2 }
	};
	const completion = {
		type: 'recipe.complete' as const,
		id: 'tomato-butter-beans',
		servings: 2,
		deductPantry: true
	};

	const actions = buildButlerActions([stockIncrease, completion], kitchen);
	assert.deepEqual(
		actions.map((action) => action.commands),
		[[stockIncrease], [completion]]
	);
	const afterCook = applyButlerCommands(kitchen, actions[1].commands).state;
	assert.equal(afterCook.pantry.find((item) => item.id === existingBeans.id)?.quantity, 0);
});

test('recipe.complete and cook-mode recipe.open populate frozen details and reconcile direct-cook modals on undo', () => {
	const kitchen = createInitialState();
	const newRecipe = {
		...kitchen.recipes[0],
		id: 'basil-shakshuka',
		title: 'Skillet Eggs in Purgatory',
		servings: 3,
		saved: true
	};

	const [compoundOpenCook] = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe: newRecipe },
			{ type: 'recipe.open', id: 'basil-shakshuka', mode: 'cook' }
		],
		kitchen
	);
	assert.equal(compoundOpenCook.details.length, 2);
	assert.match(compoundOpenCook.details[0], /^Add recipe: Skillet Eggs in Purgatory/);
	assert.equal(
		compoundOpenCook.details[1],
		'Cook recipe: Skillet Eggs in Purgatory · Open cook completion'
	);

	const [directComplete] = buildButlerActions(
		[
			{
				type: 'recipe.complete',
				id: 'tomato-butter-beans',
				servings: 4,
				deductPantry: true,
				leftoverServings: 1
			}
		],
		kitchen
	);
	assert.equal(
		directComplete.details[0],
		'Mark cooked: Tomato butter beans with garlicky toast · 4 servings · Deducts pantry stock · 1 leftover serving'
	);

	// Direct-cook modal on a batch-created recipe closes on undo, while an unrelated direct-cook modal stays open.
	const appliedCompound = applyButlerCommands(kitchen, compoundOpenCook.commands);
	const staleDirectCookCleanup = reconcileButlerUndoViews(
		kitchen,
		appliedCompound.state,
		{ modal: 'cookMeal', cookingRecipeId: 'basil-shakshuka' },
		appliedCompound.effects
	);
	assert.equal(staleDirectCookCleanup.clearCookingRecipe, true);
	assert.equal(staleDirectCookCleanup.closeModal, true);

	const unrelatedDirectCookCleanup = reconcileButlerUndoViews(
		kitchen,
		appliedCompound.state,
		{ modal: 'cookMeal', cookingRecipeId: kitchen.recipes[1].id },
		[]
	);
	assert.equal(unrelatedDirectCookCleanup.clearCookingRecipe, false);
	assert.equal(unrelatedDirectCookCleanup.closeModal, false);
});

test('cancelling a planned meal groups with its generated weekly shopping removals into one card', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	kitchen.pantry = [];
	kitchen.meals = [
		{ id: 'wed-dinner', date: '2026-10-21', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	const now = new Date('2026-10-20T12:00:00Z');
	const populated = applyButlerCommands(
		kitchen,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	assert.ok(populated.shopping.length >= 2);

	const commands = [
		{ type: 'meal.delete', id: 'wed-dinner' },
		...populated.shopping.slice(0, 2).map((item) => ({ type: 'shopping.delete', id: item.id }))
	];
	for (const ordered of [commands, [...commands].reverse()]) {
		const actions = buildButlerActions(ordered, populated);
		assert.equal(actions.length, 1);
		assert.equal(actions[0].destructive, true);

		const applied = applyButlerCommands(populated, actions[0].commands, now).state;
		assert.equal(applied.meals.length, 0);
		assert.equal(applied.shopping.length, 0);
	}
});

test('deleting a recipe groups with recipe-scoped and weekly generated shopping removals without missing-item errors', () => {
	const kitchen = createInitialState();
	const recipe = kitchen.recipes[0];
	recipe.ingredients = [{ name: 'green beans', quantity: 8, unit: 'oz' }];
	kitchen.pantry = [];
	kitchen.meals = [
		{ id: 'thu-dinner', date: '2026-10-22', slot: 'Dinner', recipeId: recipe.id, servings: 2 }
	];
	const now = new Date('2026-10-20T12:00:00Z');
	const populated = applyButlerCommands(
		kitchen,
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		now
	).state;
	const weeklyId = populated.shopping[0].id;
	populated.shopping.push({
		id: 'generated-recipe-beans',
		name: 'green beans',
		quantity: 8,
		unit: 'oz',
		checked: false,
		sourceKey: `recipe:${recipe.id}`
	});

	const forward = [
		{ type: 'recipe.delete', id: recipe.id },
		{ type: 'shopping.delete', id: 'generated-recipe-beans' },
		{ type: 'shopping.delete', id: weeklyId }
	];
	for (const ordered of [forward, [...forward].reverse()]) {
		const actions = buildButlerActions(ordered, populated);
		assert.equal(actions.length, 1);
		assert.equal(actions[0].destructive, true);

		const applied = applyButlerCommands(populated, actions[0].commands, now).state;
		assert.equal(
			applied.recipes.some((item) => item.id === recipe.id),
			false
		);
		assert.equal(applied.shopping.length, 0);
	}
});

test('pantry changes group with matching generated shopping removals while manual shopping removals stay separate', () => {
	const kitchen = createInitialState();
	kitchen.shopping = [
		{
			id: 'generated-oil',
			name: 'olive oil',
			quantity: 2,
			unit: 'tbsp',
			checked: false,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'manual-napkins',
			name: 'paper napkins',
			quantity: 1,
			unit: 'pack',
			checked: false
		}
	];

	const pantryCommand = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'bought-ev-oil',
			name: 'extra virgin olive oil',
			quantity: 1,
			unit: 'cup',
			category: 'Oils & condiments'
		}
	};
	for (const ordered of [
		[
			pantryCommand,
			{ type: 'shopping.delete', id: 'generated-oil' },
			{ type: 'shopping.delete', id: 'manual-napkins' }
		],
		[
			{ type: 'shopping.delete', id: 'generated-oil' },
			pantryCommand,
			{ type: 'shopping.delete', id: 'manual-napkins' }
		]
	]) {
		const actions = buildButlerActions(ordered, kitchen);
		assert.equal(actions.length, 2);
		assert.equal(actions[0].commands.length, 2);
		assert.equal(actions[1].commands.length, 1);
		assert.equal(actions[1].title, 'paper napkins');
	}
});

test('dependent shopping removals preserve meal.complete opt-out isolation and checked shopping rows across command orders', () => {
	const kitchen = createInitialState();
	const recipe = {
		...kitchen.recipes[0],
		id: 'spinach-pasta',
		servings: 2,
		ingredients: [{ name: 'spinach', quantity: 2, unit: 'cup' }]
	};
	kitchen.recipes = [recipe];
	kitchen.pantry = [];
	kitchen.meals = [
		{
			id: 'thu-dinner',
			date: '2026-10-22',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		},
		{
			id: 'sat-dinner',
			date: '2026-10-24',
			slot: 'Dinner',
			recipeId: recipe.id,
			servings: 2
		}
	];
	kitchen.shopping = [
		{
			id: 'checked-week-spinach',
			name: 'spinach',
			quantity: 2,
			unit: 'cup',
			checked: true,
			sourceKey: 'week:2026-10-19'
		},
		{
			id: 'unchecked-week-spinach',
			name: 'spinach',
			quantity: 2,
			unit: 'cup',
			checked: false,
			sourceKey: 'week:2026-10-19'
		}
	];
	const now = new Date('2026-10-22T18:00:00Z');

	// Opt-out meal.complete (deductPantry: false) never pulls a checked-row shopping.delete into its card in either order.
	for (const ordered of [
		[
			{ type: 'meal.complete', id: 'thu-dinner', deductPantry: false },
			{ type: 'shopping.delete', id: 'checked-week-spinach' }
		],
		[
			{ type: 'shopping.delete', id: 'checked-week-spinach' },
			{ type: 'meal.complete', id: 'thu-dinner', deductPantry: false }
		]
	]) {
		const actions = buildButlerActions(ordered, kitchen);
		assert.equal(actions.length, 2);
		const mealAction = actions.find((action) =>
			action.commands.some((command) => command.type === 'meal.complete')
		)!;
		assert.equal(mealAction.commands.length, 1);
		const appliedMealOnly = applyButlerCommands(kitchen, mealAction.commands, now).state;
		assert.deepEqual(appliedMealOnly.shopping, [
			{
				id: 'checked-week-spinach',
				name: 'spinach',
				quantity: 2,
				unit: 'cup',
				checked: true,
				sourceKey: 'week:2026-10-19'
			}
		]);
	}

	// Unchecked weekly removal groups with opt-out meal.complete in both orders without retiring checked rows or bridging pantry.upsert.
	const pantryAdd = {
		type: 'pantry.upsert' as const,
		item: { id: 'fresh-spinach', name: 'spinach', quantity: 2, unit: 'cup', category: 'Produce' }
	};
	const optOutComplete = { type: 'meal.complete' as const, id: 'thu-dinner', deductPantry: false };
	const deleteUnchecked = { type: 'shopping.delete' as const, id: 'unchecked-week-spinach' };

	for (const permutation of [
		[pantryAdd, optOutComplete, deleteUnchecked],
		[optOutComplete, pantryAdd, deleteUnchecked],
		[deleteUnchecked, pantryAdd, optOutComplete],
		[deleteUnchecked, optOutComplete, pantryAdd]
	]) {
		const actions = buildButlerActions(permutation, kitchen);
		assert.equal(actions.length, 2);
		const mealCard = actions.find((action) =>
			action.commands.some((command) => command.type === 'meal.complete')
		)!;
		const pantryCard = actions.find((action) =>
			action.commands.some((command) => command.type === 'pantry.upsert')
		)!;
		assert.equal(mealCard.commands.length, 2);
		assert.equal(pantryCard.commands.length, 1);

		const afterOptOutCard = applyButlerCommands(kitchen, mealCard.commands, now).state;
		assert.equal(afterOptOutCard.pantry.length, 0);
		assert.deepEqual(afterOptOutCard.shopping, [
			{
				id: 'checked-week-spinach',
				name: 'spinach',
				quantity: 2,
				unit: 'cup',
				checked: true,
				sourceKey: 'week:2026-10-19'
			}
		]);
	}
});

test('mixed batches with an unrelated opt-in completion never bridge pantry edits into a separate opted-out completion card', () => {
	const base = createInitialState();
	const spinachRecipe = {
		...base.recipes[0],
		id: 'spinach-pasta',
		title: 'Spinach Pasta',
		servings: 2,
		ingredients: [{ id: 'ing-spinach', name: 'spinach', quantity: 2, unit: 'cup' }]
	};
	const oatsRecipe = {
		...base.recipes[0],
		id: 'berry-oats',
		title: 'Berry Oats',
		servings: 2,
		ingredients: [{ id: 'ing-oats', name: 'rolled oats', quantity: 1, unit: 'cup' }]
	};
	const now = new Date('2026-10-22T18:00:00Z');

	function permute<T>(items: T[]): T[][] {
		if (items.length <= 1) return [items];
		const out: T[][] = [];
		items.forEach((item, index) => {
			const rest = [...items.slice(0, index), ...items.slice(index + 1)];
			for (const tail of permute(rest)) out.push([item, ...tail]);
		});
		return out;
	}

	for (const unrelatedDate of ['2026-10-20', '2026-10-27']) {
		for (const scope of ['week:2026-10-19', 'recipe:spinach-pasta', 'meal:thu-spinach'] as const) {
			const kitchen = createInitialState();
			kitchen.recipes = [spinachRecipe, oatsRecipe];
			kitchen.pantry = [
				{ id: 'oats-stock', name: 'rolled oats', quantity: 3, unit: 'cup', category: 'Grains' },
				{ id: 'old-spinach', name: 'spinach', quantity: 0.5, unit: 'cup', category: 'Produce' }
			];
			kitchen.meals = [
				{
					id: 'unrelated-oats',
					date: unrelatedDate,
					slot: 'Breakfast',
					recipeId: oatsRecipe.id,
					servings: 2
				},
				{
					id: 'thu-spinach',
					date: '2026-10-22',
					slot: 'Dinner',
					recipeId: spinachRecipe.id,
					servings: 2
				}
			];
			kitchen.shopping = [
				{
					id: 'checked-spinach',
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					checked: true,
					sourceKey: scope
				},
				{
					id: 'unchecked-spinach',
					name: 'spinach',
					quantity: 1.5,
					unit: 'cup',
					checked: false,
					sourceKey: scope
				}
			];

			const unrelatedOptIn = {
				type: 'meal.complete' as const,
				id: 'unrelated-oats',
				deductPantry: true
			};
			const separateOptOut = {
				type: 'meal.complete' as const,
				id: 'thu-spinach',
				deductPantry: false
			};
			const pantryUpsert = {
				type: 'pantry.upsert' as const,
				item: {
					id: 'old-spinach',
					name: 'spinach',
					quantity: 2.5,
					unit: 'cup',
					category: 'Produce'
				}
			};
			const pantryDelete = {
				type: 'pantry.delete' as const,
				id: 'old-spinach'
			};
			const deleteUnchecked = {
				type: 'shopping.delete' as const,
				id: 'unchecked-spinach'
			};
			const deleteChecked = {
				type: 'shopping.delete' as const,
				id: 'checked-spinach'
			};

			for (const pantryEdit of [pantryUpsert, pantryDelete]) {
				for (const ordered of permute([
					unrelatedOptIn,
					separateOptOut,
					pantryEdit,
					deleteUnchecked
				])) {
					const actions = buildButlerActions(ordered, kitchen);
					assert.equal(actions.length, 3);
					const optOutCard = actions.find((action) =>
						action.commands.some(
							(command) => command.type === 'meal.complete' && command.id === 'thu-spinach'
						)
					)!;
					const optInCard = actions.find((action) =>
						action.commands.some(
							(command) => command.type === 'meal.complete' && command.id === 'unrelated-oats'
						)
					)!;
					assert.deepEqual(
						optOutCard.commands
							.map((command) => `${command.type}:${'id' in command ? command.id : ''}`)
							.sort(),
						['meal.complete:thu-spinach', 'shopping.delete:unchecked-spinach']
					);
					assert.equal(
						optOutCard.commands.some(
							(command) => command.type === 'pantry.upsert' || command.type === 'pantry.delete'
						),
						false
					);
					assert.deepEqual(optInCard.commands, [unrelatedOptIn]);

					// Approving only the opted-out meal card never mutates pantry or retires checked rows.
					const afterOptOutOnly = applyButlerCommands(kitchen, optOutCard.commands, now).state;
					assert.deepEqual(afterOptOutOnly.pantry, kitchen.pantry);
					assert.deepEqual(afterOptOutOnly.shopping, [kitchen.shopping[0]]);
				}
			}

			// Checked shopping removal in the same mixed batch attaches to the positive pantry card while both completions stay isolated.
			for (const ordered of permute([
				unrelatedOptIn,
				separateOptOut,
				pantryUpsert,
				deleteChecked
			])) {
				const actions = buildButlerActions(ordered, kitchen);
				assert.equal(actions.length, 3);
				const optOutCard = actions.find((action) =>
					action.commands.some(
						(command) => command.type === 'meal.complete' && command.id === 'thu-spinach'
					)
				)!;
				assert.deepEqual(optOutCard.commands, [separateOptOut]);
			}
		}
	}

	// Same-week opted-out completion on an unrelated recipe never absorbs another planned meal's ingredient deletion or pantry edit.
	const sameWeekKitchen = createInitialState();
	sameWeekKitchen.recipes = [spinachRecipe, oatsRecipe];
	sameWeekKitchen.pantry = [
		{ id: 'oats-stock', name: 'rolled oats', quantity: 3, unit: 'cup', category: 'Grains' }
	];
	sameWeekKitchen.meals = [
		{
			id: 'tue-oats-optin',
			date: '2026-10-20',
			slot: 'Breakfast',
			recipeId: oatsRecipe.id,
			servings: 1
		},
		{
			id: 'thu-oats-optout',
			date: '2026-10-22',
			slot: 'Breakfast',
			recipeId: oatsRecipe.id,
			servings: 1
		},
		{
			id: 'sat-spinach-planned',
			date: '2026-10-24',
			slot: 'Dinner',
			recipeId: spinachRecipe.id,
			servings: 2
		}
	];
	sameWeekKitchen.shopping = [
		{
			id: 'unchecked-week-spinach',
			name: 'spinach',
			quantity: 2,
			unit: 'cup',
			checked: false,
			sourceKey: 'week:2026-10-19'
		}
	];
	const sameWeekActions = buildButlerActions(
		[
			{ type: 'meal.complete', id: 'tue-oats-optin', deductPantry: true },
			{ type: 'meal.complete', id: 'thu-oats-optout', deductPantry: false },
			{
				type: 'pantry.upsert',
				item: {
					id: 'fresh-spinach',
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					category: 'Produce'
				}
			},
			{ type: 'shopping.delete', id: 'unchecked-week-spinach' }
		],
		sameWeekKitchen
	);
	assert.equal(sameWeekActions.length, 3);
	const unrelatedOptOutCard = sameWeekActions.find((action) =>
		action.commands.some(
			(command) => command.type === 'meal.complete' && command.id === 'thu-oats-optout'
		)
	)!;
	assert.equal(unrelatedOptOutCard.commands.length, 1);

	// Direct-dependency exception: when completions share a mutated recipe and pre-cook dependent stock, dependent shopping removal groups into that shared card while post-cook/surplus pantry edits stay separate.
	const sharedRecipeKitchen = createInitialState();
	sharedRecipeKitchen.recipes = [spinachRecipe];
	sharedRecipeKitchen.pantry = [
		{ id: 'spinach-stock', name: 'spinach', quantity: 1, unit: 'cup', category: 'Produce' }
	];
	sharedRecipeKitchen.meals = [
		{
			id: 'wed-spinach-optin',
			date: '2026-10-21',
			slot: 'Dinner',
			recipeId: spinachRecipe.id,
			servings: 2
		},
		{
			id: 'fri-spinach-optout',
			date: '2026-10-23',
			slot: 'Dinner',
			recipeId: spinachRecipe.id,
			servings: 2
		}
	];
	sharedRecipeKitchen.shopping = [
		{
			id: 'unchecked-week-spinach',
			name: 'spinach',
			quantity: 2,
			unit: 'cup',
			checked: false,
			sourceKey: 'week:2026-10-19'
		}
	];
	const directlyDependentActions = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'spinach-stock',
					name: 'spinach',
					quantity: 2,
					unit: 'cup',
					category: 'Produce'
				}
			},
			{
				type: 'recipe.upsert',
				recipe: { ...spinachRecipe, description: 'Add lemon zest at the end.' }
			},
			{ type: 'meal.complete', id: 'wed-spinach-optin', deductPantry: true },
			{ type: 'meal.complete', id: 'fri-spinach-optout', deductPantry: false },
			{ type: 'shopping.delete', id: 'unchecked-week-spinach' }
		],
		sharedRecipeKitchen,
		now
	);
	assert.equal(directlyDependentActions.length, 1);
	assert.equal(directlyDependentActions[0].commands.length, 5);

	// Direct recipe.complete opt-out vs opt-in with recipe-scoped shopping removals:
	// opt-out recipe.complete groups unchecked recipe:* removal without bridging pantry.* or checked rows,
	// while opt-in recipe.complete groups checked recipe:* removal across command orders.
	const recipeCookKitchen = createInitialState();
	recipeCookKitchen.recipes = [spinachRecipe, oatsRecipe];
	recipeCookKitchen.pantry = [
		{ id: 'oats-stock', name: 'rolled oats', quantity: 3, unit: 'cup', category: 'Grains' },
		{ id: 'old-spinach', name: 'spinach', quantity: 0.5, unit: 'cup', category: 'Produce' }
	];
	recipeCookKitchen.meals = [];
	recipeCookKitchen.shopping = [
		{
			id: 'checked-recipe-spinach',
			name: 'spinach',
			quantity: 2,
			unit: 'cup',
			checked: true,
			sourceKey: 'recipe:spinach-pasta'
		},
		{
			id: 'unchecked-recipe-spinach',
			name: 'spinach',
			quantity: 1.5,
			unit: 'cup',
			checked: false,
			sourceKey: 'recipe:spinach-pasta'
		}
	];
	const optInOatsRecipe = {
		type: 'recipe.complete' as const,
		id: oatsRecipe.id,
		servings: 2,
		deductPantry: true
	};
	const optOutSpinachRecipe = {
		type: 'recipe.complete' as const,
		id: spinachRecipe.id,
		servings: 2,
		deductPantry: false
	};
	const optInSpinachRecipe = {
		type: 'recipe.complete' as const,
		id: spinachRecipe.id,
		servings: 2,
		deductPantry: true
	};
	const spinachPantryUpsert = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'old-spinach',
			name: 'spinach',
			quantity: 2.5,
			unit: 'cup',
			category: 'Produce'
		}
	};
	const deleteRecipeUnchecked = {
		type: 'shopping.delete' as const,
		id: 'unchecked-recipe-spinach'
	};
	const deleteRecipeChecked = {
		type: 'shopping.delete' as const,
		id: 'checked-recipe-spinach'
	};
	for (const ordered of permute([
		optInOatsRecipe,
		optOutSpinachRecipe,
		spinachPantryUpsert,
		deleteRecipeUnchecked
	])) {
		const actions = buildButlerActions(ordered, recipeCookKitchen, now);
		assert.equal(actions.length, 3);
		const optOutCard = actions.find((action) =>
			action.commands.some(
				(command) => command.type === 'recipe.complete' && command.id === spinachRecipe.id
			)
		)!;
		assert.deepEqual(
			optOutCard.commands
				.map((command) => `${command.type}:${'id' in command ? command.id : ''}`)
				.sort(),
			['recipe.complete:spinach-pasta', 'shopping.delete:unchecked-recipe-spinach']
		);
	}
	for (const ordered of [
		[optInSpinachRecipe, deleteRecipeChecked],
		[deleteRecipeChecked, optInSpinachRecipe]
	]) {
		const actions = buildButlerActions(ordered, recipeCookKitchen, now);
		assert.equal(actions.length, 1);
		assert.equal(actions[0].commands.length, 2);
	}
});

test('pantry merge target helper keeps card grouping and applied pantry merges identical across all cases', () => {
	const kitchen = createInitialState();
	kitchen.pantry = [
		{ id: 'oil-stock', name: 'olive oil', quantity: 0.5, unit: 'cup', category: 'Oils' },
		{
			id: 'sample-rice',
			name: 'jasmine rice',
			quantity: 2,
			unit: 'cups',
			category: 'Grains',
			sample: true
		},
		{
			id: 'expiring-milk',
			name: 'milk',
			quantity: 1,
			unit: 'l',
			category: 'Dairy',
			expires: '2026-10-28'
		}
	];
	kitchen.shopping = [];

	const cases: Array<{
		label: string;
		item: {
			id: string;
			name: string;
			quantity: number;
			unit: string;
			category: string;
			expires?: string;
		};
		expectedTargetId: string;
		probeExistingId: string;
	}> = [
		{
			label: 'alias + compatible unit merges into user-owned non-expiring stock',
			item: {
				id: 'new-ev-oil',
				name: 'extra virgin olive oil',
				quantity: 4,
				unit: 'tbsp',
				category: 'Oils'
			},
			expectedTargetId: 'oil-stock',
			probeExistingId: 'oil-stock'
		},
		{
			label: 'zero-quantity compatible upsert targets existing non-expiring stock',
			item: {
				id: 'zero-ev-oil',
				name: 'extra virgin olive oil',
				quantity: 0,
				unit: 'tbsp',
				category: 'Oils'
			},
			expectedTargetId: 'oil-stock',
			probeExistingId: 'oil-stock'
		},
		{
			label: 'incompatible unit dimension creates a separate pantry row',
			item: {
				id: 'oil-grams',
				name: 'olive oil',
				quantity: 100,
				unit: 'g',
				category: 'Oils'
			},
			expectedTargetId: 'oil-grams',
			probeExistingId: 'oil-stock'
		},
		{
			label: 'incoming expiring lot stays separate from non-expiring stock',
			item: {
				id: 'oil-expiring-lot',
				name: 'olive oil',
				quantity: 0.25,
				unit: 'cup',
				category: 'Oils',
				expires: '2026-10-30'
			},
			expectedTargetId: 'oil-expiring-lot',
			probeExistingId: 'oil-stock'
		},
		{
			label: 'existing expiring lot is not merged into by new non-expiring stock',
			item: {
				id: 'fresh-milk',
				name: 'milk',
				quantity: 500,
				unit: 'ml',
				category: 'Dairy'
			},
			expectedTargetId: 'fresh-milk',
			probeExistingId: 'expiring-milk'
		},
		{
			label: 'sample-tagged starter stock is not merged into by new user groceries',
			item: {
				id: 'bought-rice',
				name: 'jasmine rice',
				quantity: 1,
				unit: 'cup',
				category: 'Grains'
			},
			expectedTargetId: 'bought-rice',
			probeExistingId: 'sample-rice'
		},
		{
			label: 'blank unit stays separate',
			item: {
				id: 'blank-unit-oil',
				name: 'olive oil',
				quantity: 1,
				unit: '',
				category: 'Oils'
			},
			expectedTargetId: 'blank-unit-oil',
			probeExistingId: 'oil-stock'
		},
		{
			label: 'existing ID updates that row in place',
			item: {
				id: 'sample-rice',
				name: 'jasmine rice',
				quantity: 3,
				unit: 'cups',
				category: 'Grains'
			},
			expectedTargetId: 'sample-rice',
			probeExistingId: 'sample-rice'
		}
	];

	for (const testCase of cases) {
		const targetId = resolvePantryUpsertTargetId(kitchen.pantry, testCase.item);
		assert.equal(targetId, testCase.expectedTargetId, testCase.label);
		if (!testCase.item.unit.trim()) continue;

		// Card grouping joins with pantry.delete(probeExistingId) iff targetId === probeExistingId.
		const grouped = buildButlerActions(
			[
				{ type: 'pantry.upsert', item: testCase.item },
				{ type: 'pantry.delete', id: testCase.probeExistingId }
			],
			kitchen
		);
		assert.equal(
			grouped.length,
			targetId === testCase.probeExistingId ? 1 : 2,
			`${testCase.label}: card grouping`
		);

		// Applied state mutates or creates exclusively targetId.
		const applied = applyButlerCommands(kitchen, [
			{ type: 'pantry.upsert', item: testCase.item }
		]).state;
		assert.ok(
			applied.pantry.some((entry) => entry.id === targetId),
			`${testCase.label}: target row exists`
		);
		if (targetId !== testCase.item.id) {
			assert.equal(
				applied.pantry.some((entry) => entry.id === testCase.item.id),
				false,
				`${testCase.label}: merged item does not create duplicate row`
			);
		}
	}
});

test('generated range:* shopping removals group with covering meal mutations without bridging opt-out completions and preserve remaining range demand in both command orders', () => {
	const now = new Date('2026-10-24T12:00:00Z');
	const base = createInitialState();
	const carrotRecipe = {
		...base.recipes[0],
		id: 'glazed-carrots',
		title: 'Glazed Carrots',
		servings: 2,
		ingredients: [{ name: 'carrot', quantity: 3, unit: 'each' }]
	};
	const oatsRecipe = {
		...base.recipes[0],
		id: 'berry-oats',
		title: 'Berry Oats',
		servings: 2,
		ingredients: [{ name: 'rolled oats', quantity: 1, unit: 'cup' }]
	};
	base.recipes = [carrotRecipe, oatsRecipe];
	base.pantry = [
		{ id: 'p-carrot', name: 'carrot', quantity: 2, unit: 'each', category: 'Produce' }
	];
	base.meals = [
		{
			id: 'sat-dinner',
			date: '2026-10-24',
			slot: 'Dinner',
			recipeId: carrotRecipe.id,
			servings: 2
		},
		{
			id: 'thu-dinner',
			date: '2026-10-29',
			slot: 'Dinner',
			recipeId: carrotRecipe.id,
			servings: 2
		},
		{ id: 'sun-oats', date: '2026-10-25', slot: 'Breakfast', recipeId: oatsRecipe.id, servings: 2 }
	];
	base.shopping = [];

	const withRange = applyButlerCommands(
		base,
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-29' }],
		now
	).state;
	const carrotRow = withRange.shopping.find(
		(item) => item.sourceKey === 'range:2026-10-24..2026-10-29' && item.name === 'carrot'
	)!;
	assert.equal(carrotRow.quantity, 4);

	const forwardCards = buildButlerActions(
		[
			{ type: 'meal.delete', id: 'sat-dinner' },
			{ type: 'shopping.delete', id: carrotRow.id },
			{ type: 'meal.delete', id: 'sun-oats' }
		],
		withRange,
		now
	);
	const reverseCards = buildButlerActions(
		[
			{ type: 'shopping.delete', id: carrotRow.id },
			{ type: 'meal.delete', id: 'sat-dinner' },
			{ type: 'meal.delete', id: 'sun-oats' }
		],
		withRange,
		now
	);
	assert.equal(forwardCards.length, 2);
	assert.equal(reverseCards.length, 2);
	assert.equal(forwardCards[0].commands.length, 2);
	assert.equal(reverseCards[0].commands.length, 2);

	const mealFirst = applyButlerCommands(withRange, forwardCards[0].commands, now).state;
	const deleteFirst = applyButlerCommands(withRange, reverseCards[0].commands, now).state;
	assert.deepEqual(deleteFirst, mealFirst);
	assert.equal(
		mealFirst.shopping.find(
			(item) => item.sourceKey === 'range:2026-10-24..2026-10-29' && item.name === 'carrot'
		)?.quantity,
		1
	);

	// Opt-out completion on a covering range:* meal does not bridge pantry writes via range:* shopping.delete
	const withCheckedRange: typeof withRange = {
		...withRange,
		shopping: [...withRange.shopping, { ...carrotRow, id: 'checked-range-carrot', checked: true }]
	};
	const mixedActions = buildButlerActions(
		[
			{ type: 'meal.complete', id: 'sat-dinner', deductPantry: false },
			{
				type: 'pantry.upsert',
				item: { id: 'p-carrot', name: 'carrot', quantity: 5, unit: 'each', category: 'Produce' }
			},
			{ type: 'shopping.delete', id: carrotRow.id },
			{ type: 'shopping.delete', id: 'checked-range-carrot' }
		],
		withCheckedRange,
		now
	);
	assert.equal(mixedActions.length, 2);
	const optOutCard = mixedActions.find((action) =>
		action.commands.some((cmd) => cmd.type === 'meal.complete')
	)!;
	assert.equal(
		optOutCard.commands.some((cmd) => cmd.type.startsWith('pantry.')),
		false
	);
	assert.equal(
		optOutCard.commands.some(
			(cmd) => cmd.type === 'shopping.delete' && cmd.id === 'checked-range-carrot'
		),
		false
	);
});

test('meal.reopen formats action cards, groups with recipe updates, and updates simulated state', () => {
	const now = new Date('2026-10-23T18:00:00Z');
	const base = createInitialState();
	const meal = base.meals[0]!;
	const recipe = base.recipes.find((entry) => entry.id === meal.recipeId)!;
	const cookedKitchen = applyButlerCommands(
		base,
		[{ type: 'meal.complete', id: meal.id, deductPantry: false, leftoverServings: 1 }],
		now
	).state;

	const [single] = buildButlerActions([{ type: 'meal.reopen', id: meal.id }], cookedKitchen, now);
	assert.equal(single.label, 'Reopen meal');
	assert.equal(single.title, recipe.title);
	assert.equal(single.summary, `${meal.slot} · ${meal.date} · Pantry stock unchanged`);
	assert.equal(single.destructive, false);

	// Joins with recipe.upsert touching the meal's recipe
	const groupedWithRecipe = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe: { ...recipe, title: `${recipe.title} (Revised)` } },
			{ type: 'meal.reopen', id: meal.id }
		],
		cookedKitchen,
		now
	);
	assert.equal(groupedWithRecipe.length, 1);

	// Simulated kitchen clears completedAt on meal.reopen so a subsequent meal.complete in the batch sees dependent stock
	const simKitchen = structuredClone(cookedKitchen);
	simKitchen.pantry = [];
	const dependentStock = {
		type: 'pantry.upsert' as const,
		item: {
			id: 'fresh-beans',
			name: recipe.ingredients[0]!.name,
			quantity: recipe.ingredients[0]!.quantity,
			unit: recipe.ingredients[0]!.unit,
			category: 'Pantry'
		}
	};
	const reopenThenComplete = buildButlerActions(
		[
			dependentStock,
			{ type: 'meal.reopen', id: meal.id },
			{ type: 'meal.complete', id: meal.id, deductPantry: true }
		],
		simKitchen,
		now
	);
	assert.equal(reopenThenComplete.length, 1);

	// When cooked with deductPantry: true, meal.reopen previews Restores pantry stock and simulates restored stock for rescaling batches
	const deductedBase = createInitialState();
	const deductedMeal = { ...deductedBase.meals[0]!, servings: 2 };
	deductedBase.meals = [deductedMeal];
	const deductedRecipe = deductedBase.recipes.find((entry) => entry.id === deductedMeal.recipeId)!;
	deductedRecipe.servings = 2;
	deductedRecipe.ingredients = [{ name: 'flour', quantity: 500, unit: 'g' }];
	deductedBase.pantry = [
		{ id: 'p-flour', name: 'flour', quantity: 1_000, unit: 'g', category: 'Baking' }
	];
	const deductedCooked = applyButlerCommands(
		deductedBase,
		[{ type: 'meal.complete', id: deductedMeal.id, deductPantry: true, leftoverServings: 0 }],
		now
	).state;

	const [restoreCard] = buildButlerActions(
		[{ type: 'meal.reopen', id: deductedMeal.id }],
		deductedCooked,
		now
	);
	assert.equal(
		restoreCard.summary,
		`${deductedMeal.slot} · ${deductedMeal.date} · Restores pantry stock`
	);

	// Simulated kitchen credits pantryDeductions on meal.reopen so shopping.generate sees the restored 1,000 g stock covering the 500 g meal
	const reopenAndShopBatch = [
		{ type: 'meal.reopen' as const, id: deductedMeal.id },
		{
			type: 'shopping.generate' as const,
			startDate: deductedMeal.date,
			endDate: deductedMeal.date
		}
	];
	const reopenAndShopCards = buildButlerActions(reopenAndShopBatch, deductedCooked, now);
	assert.equal(reopenAndShopCards.length, 1);
	assert.doesNotMatch(reopenAndShopCards[0]!.details.join('\n'), /flour/);
});

test('share-plan and export-calendar ui actions build non-destructive cards with explicit verbs and open control routing', () => {
	const kitchen = createInitialState();
	const cards = buildButlerActions(
		[
			{ type: 'ui', action: 'share-plan' },
			{ type: 'ui', action: 'export-calendar' }
		],
		kitchen
	);
	assert.equal(cards.length, 2);

	assert.equal(cards[0]!.label, 'Share meal plan');
	assert.equal(cards[0]!.title, 'Share meal plan');
	assert.equal(cards[0]!.summary, 'Share, copy, or download your weekly meal plan.');
	assert.equal(cards[0]!.destructive, false);
	assert.doesNotMatch(cards[0]!.label, /^Open /);
	assert.equal(
		cards[0]!.details[0],
		'Share meal plan: Share, copy, or download your weekly meal plan.'
	);

	assert.equal(cards[1]!.label, 'Export calendar');
	assert.equal(cards[1]!.title, 'Export calendar');
	assert.equal(cards[1]!.summary, 'Download your weekly meal plan as an iCalendar (.ics) file.');
	assert.equal(cards[1]!.destructive, false);
	assert.doesNotMatch(cards[1]!.label, /^Open /);
	assert.equal(
		cards[1]!.details[0],
		'Export calendar: Download your weekly meal plan as an iCalendar (.ics) file.'
	);

	assert.deepEqual(resolveButlerControlTarget('share-plan'), {
		kind: 'open',
		target: 'share-plan'
	});
	assert.deepEqual(resolveButlerControlTarget('export-calendar'), {
		kind: 'open',
		target: 'export-calendar'
	});
});

test('recipe-scoped shopping.generate groups under recipe:<id> and formats recipe title and servings', () => {
	const kitchen = createInitialState();
	const first = structuredClone(kitchen.recipes[0]!);
	first.id = 'herb-risotto';
	first.title = 'Herb Risotto';
	first.servings = 2;
	const second = structuredClone(kitchen.recipes[1]!);
	kitchen.recipes = [first, second];

	const [scaledAction] = buildButlerActions(
		[{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 }],
		kitchen
	);
	assert.equal(scaledAction.label, 'Update shopping list');
	assert.equal(scaledAction.title, 'Shopping list');
	assert.equal(scaledAction.summary, 'Herb Risotto · 6 servings');
	assert.equal(
		scaledAction.details[0],
		'Update shopping list: Herb Risotto · 6 servings · refresh from recipe and pantry'
	);

	const [defaultServingsAction] = buildButlerActions(
		[{ type: 'shopping.generate', recipeId: 'herb-risotto' }],
		kitchen
	);
	assert.equal(defaultServingsAction.summary, 'Herb Risotto · 2 servings');
	assert.equal(
		defaultServingsAction.details[0],
		'Update shopping list: Herb Risotto · 2 servings · refresh from recipe and pantry'
	);

	// Stays isolated from meal-plan shopping.generate and unrelated meal mutations
	const separateFromPlan = buildButlerActions(
		[
			{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 },
			{
				type: 'meal.upsert',
				meal: {
					id: 'meal-2',
					date: '2026-10-24',
					slot: 'Dinner',
					recipeId: second.id,
					servings: 2
				}
			},
			{ type: 'shopping.generate', weekStart: '2026-10-19' }
		],
		kitchen
	);
	assert.equal(separateFromPlan.length, 2);
	assert.deepEqual(separateFromPlan[0].commands, [
		{ type: 'shopping.generate', recipeId: 'herb-risotto', servings: 6 }
	]);

	// Groups under recipe:<id> with a newly proposed recipe.upsert for the same ID
	const proposedRecipe = {
		...first,
		id: 'saffron-orzo',
		title: 'Saffron Orzo',
		servings: 4
	};
	const groupedNewRecipe = buildButlerActions(
		[
			{ type: 'recipe.upsert', recipe: proposedRecipe },
			{ type: 'shopping.generate', recipeId: 'saffron-orzo', servings: 6 }
		],
		kitchen
	);
	assert.equal(groupedNewRecipe.length, 1);
	assert.equal(groupedNewRecipe[0].label, 'Apply 2 changes');
	assert.match(groupedNewRecipe[0].summary, /Saffron Orzo · 6 servings/);
});

test('applied recipe.upsert cards render disambiguated Open recipe buttons next to Applied', () => {
	const kitchen = createInitialState();
	const base = structuredClone(kitchen.recipes[0]!);
	const firstRecipe = { ...base, id: 'risotto-1', title: 'Herb Risotto' };
	const duplicateTitleRecipe = { ...base, id: 'risotto-2', title: 'Herb Risotto' };
	const dismissedRecipe = { ...base, id: 'risotto-3', title: 'Lemon Pasta' };
	kitchen.recipes = [firstRecipe, duplicateTitleRecipe, ...kitchen.recipes.slice(1)];
	const snapshot = snapshotButlerKitchen(kitchen);

	const [firstUpsert] = buildButlerActions(
		[{ type: 'recipe.upsert', recipe: firstRecipe }],
		kitchen
	);
	const [secondUpsert] = buildButlerActions(
		[{ type: 'recipe.upsert', recipe: duplicateTitleRecipe }],
		kitchen
	);
	const [dismissedUpsert] = buildButlerActions(
		[{ type: 'recipe.upsert', recipe: dismissedRecipe }],
		kitchen
	);
	const [pantryAction] = buildButlerActions(
		[
			{
				type: 'pantry.upsert',
				item: {
					id: 'pantry-salt',
					name: 'Kosher salt',
					quantity: 1,
					unit: 'box',
					category: 'Pantry'
				}
			}
		],
		kitchen
	);

	const html = renderButlerChatHtml({
		kitchen,
		messages: [
			{
				id: 1,
				role: 'assistant',
				content: 'Saved recipes ready to open.',
				snapshot,
				actions: [
					{ ...firstUpsert, id: 'act-1', status: 'applied' },
					{ ...secondUpsert, id: 'act-2', status: 'applied' },
					{ ...dismissedUpsert, id: 'act-3', status: 'dismissed' },
					{ ...pantryAction, id: 'act-4', status: 'applied' }
				]
			}
		]
	});

	const openButtons = [
		...html.matchAll(
			/<button[^>]*class="[^"]*open-applied-recipe[^"]*"[^>]*aria-label="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g
		)
	];
	assert.equal(openButtons.length, 2);
	assert.equal(openButtons[0][1], 'Open recipe: Herb Risotto');
	assert.equal(openButtons[0][2].trim(), 'Open recipe');
	assert.equal(openButtons[1][1], 'Open recipe: Herb Risotto (2)');
	assert.equal(openButtons[1][2].trim(), 'Open recipe');
});

test('buildButlerActions formats note-only meal.upsert and meal.delete cards cleanly', () => {
	const now = new Date('2026-12-06T12:00:00Z');
	const kitchen = createNewUserState();
	const upsertCmd = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'note-1',
			date: '2026-12-08',
			slot: 'Dinner' as const,
			note: 'Thai takeout'
		}
	};

	const [planCard] = buildButlerActions([upsertCmd], kitchen, now);
	assert.equal(planCard.label, 'Schedule note');
	assert.equal(planCard.title, 'Thai takeout');
	assert.equal(planCard.summary, 'Dinner · 2026-12-08');
	assert.equal(planCard.details[0], 'Schedule note: Thai takeout · Dinner · 2026-12-08');

	const withNote = applyButlerCommands(kitchen, [upsertCmd], now).state;
	const updateCmd = {
		type: 'meal.upsert' as const,
		meal: {
			id: 'note-1',
			date: '2026-12-09',
			slot: 'Lunch' as const,
			note: 'Dinner at Sam’s'
		}
	};
	const [updateCard] = buildButlerActions([updateCmd], withNote, now);
	assert.equal(updateCard.label, 'Update note');
	assert.equal(updateCard.title, 'Dinner at Sam’s');
	assert.equal(updateCard.summary, 'Lunch · 2026-12-09');

	const deleteCmd = { type: 'meal.delete' as const, id: 'note-1' };
	const [deleteCard] = buildButlerActions([deleteCmd], withNote, now);
	assert.equal(deleteCard.label, 'Remove note');
	assert.equal(deleteCard.title, 'Thai takeout');
	assert.equal(deleteCard.summary, 'Dinner · 2026-12-08');
});

test('buildButlerActions formats recipe.tag batch/single cards and preferences.update pinnedTags summaries', () => {
	const now = new Date('2026-12-06T12:00:00Z');
	const kitchen = createInitialState();
	const first = kitchen.recipes[0]!;
	const second = kitchen.recipes[1]!;
	const third = kitchen.recipes[2]!;

	const singleTagCmd = {
		type: 'recipe.tag' as const,
		ids: [first.id],
		addTags: ['weeknight', 'high-protein']
	};
	const [singleCard] = buildButlerActions([singleTagCmd], kitchen, now);
	assert.equal(singleCard.label, 'Tag recipe');
	assert.equal(singleCard.title, first.title);
	assert.match(singleCard.summary ?? '', /\+weeknight, \+high-protein/);
	assert.match(singleCard.details[0] ?? '', /\+weeknight, \+high-protein/);

	const pairTagCmd = {
		type: 'recipe.tag' as const,
		ids: [first.id, second.id],
		addTags: ['meal-prep'],
		removeTags: ['quick']
	};
	const [pairCard] = buildButlerActions([pairTagCmd], kitchen, now);
	assert.equal(pairCard.label, 'Tag recipes');
	assert.equal(pairCard.title, `${first.title} and ${second.title}`);
	assert.match(pairCard.summary ?? '', /\+meal-prep/);
	assert.match(pairCard.summary ?? '', /-quick/);
	assert.match(
		pairCard.details[0] ?? '',
		new RegExp(first.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
	);

	const batchTagCmd = {
		type: 'recipe.tag' as const,
		ids: [first.id, second.id, third.id],
		addTags: ['meal-prep']
	};
	const [batchCard] = buildButlerActions([batchTagCmd], kitchen, now);
	assert.equal(batchCard.label, 'Tag recipes');
	assert.equal(batchCard.title, '3 recipes');

	const pinPrefsCmd = {
		type: 'preferences.update' as const,
		preferences: {
			pinnedTags: ['weeknight', 'vegetarian']
		}
	};
	const [prefsCard] = buildButlerActions([pinPrefsCmd], kitchen, now);
	assert.equal(prefsCard.summary, '1 preference changed');
	assert.deepEqual(prefsCard.details, ['Update preferences: pinned tags: weeknight, vegetarian']);
});

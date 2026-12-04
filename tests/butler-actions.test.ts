import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import { compile, parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import { createInitialState } from '../src/lib/data.ts';
import { applyButlerCommands } from '../src/lib/butler.ts';
import {
	MAX_COMMAND_DETAIL_LENGTH,
	buildButlerActions,
	buildButlerHistory,
	buildButlerUndoState,
	formatButlerHistoryContent,
	previewButlerCommand,
	reconcileButlerUndoViews,
	resolveButlerControlTarget
} from '../src/lib/butler-actions.ts';
import type { ButlerChatMessage } from '../src/lib/butler-chat.ts';
import type { AppState } from '../src/lib/types.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as Record<string, unknown>;
const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;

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

function renderButlerChatHtml(options: {
	kitchen: AppState;
	messages: ButlerChatMessage[];
	applying?: string;
}): string {
	const rawButlerSource = readFileSync(
		path.join(repoRoot, 'src/lib/components/ButlerChat.svelte'),
		'utf8'
	);
	const scriptEnd = rawButlerSource.indexOf(
		'</script>',
		rawButlerSource.indexOf('<script lang="ts">')
	);
	assert.notEqual(scriptEnd, -1, 'expected <script lang="ts"> in ButlerChat.svelte');
	const hookedButlerSource =
		rawButlerSource.slice(0, scriptEnd) +
		`\n\t(globalThis as any).__onButlerChatInit?.({ setMessages: (next: Message[]) => { messages = next; }, setApplying: (next: string) => { applying = next; } });\n` +
		rawButlerSource.slice(scriptEnd);

	const compiledCache = new Map<string, Record<string, any>>();
	const compileServerModule = (filePath: string, sourceOverride?: string): Record<string, any> => {
		if (!sourceOverride && compiledCache.has(filePath)) return compiledCache.get(filePath)!;
		const source = sourceOverride ?? readFileSync(filePath, 'utf8');
		const compiled = compile(source, { filename: filePath, generate: 'server' });
		assert.equal(
			compiled.warnings.length,
			0,
			`expected 0 Svelte compiler warnings for ${filePath}, got: ${JSON.stringify(compiled.warnings)}`
		);
		const jsCode = ts.transpileModule(compiled.js.code, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText;
		const mod: { exports: Record<string, any> } = { exports: {} };
		if (!sourceOverride) compiledCache.set(filePath, mod.exports);
		const sandbox: Record<string, unknown> = {
			exports: mod.exports,
			module: mod,
			require: (spec: string) => resolveSpec(spec, path.dirname(filePath)),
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
			window: { matchMedia: () => ({ matches: false }) },
			__onButlerChatInit: (api: {
				setMessages: (next: ButlerChatMessage[]) => void;
				setApplying: (next: string) => void;
			}) => {
				api.setMessages(options.messages);
				if (options.applying) api.setApplying(options.applying);
			}
		};
		sandbox.globalThis = sandbox;
		runInNewContext(jsCode, sandbox);
		return mod.exports;
	};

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
				return compileServerModule(canonicalIconPath).default;
			}
		}
	);

	function resolveSpec(spec: string, fromDir: string): unknown {
		if (spec === 'svelte') return svelte;
		if (spec === 'svelte/internal/client') return svelteClient;
		if (spec === 'svelte/internal/disclose-version') return {};
		if (spec === 'svelte/internal/server') return svelteServer;
		if (spec === '@lucide/svelte') return canonicalLucideProxy;
		if (spec.startsWith('#lib/')) {
			const target = path.join(repoRoot, 'src/lib', spec.slice('#lib/'.length));
			return target.endsWith('.svelte') ? compileServerModule(target) : nodeRequire(target);
		}
		if (spec.startsWith('.')) {
			const target = path.resolve(fromDir, spec);
			return target.endsWith('.svelte') ? compileServerModule(target) : nodeRequire(target);
		}
		return nodeRequire(spec);
	}

	const ButlerChatServer = compileServerModule(
		path.join(repoRoot, 'src/lib/components/ButlerChat.svelte'),
		hookedButlerSource
	).default;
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
});

test('meal completion and leftover cards and previews show recipe title, deduction status, and leftover count', () => {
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
	const deductPreview = previewButlerCommand(
		deductAction.commands[0],
		kitchen,
		deductAction.commands
	);
	assert.match(deductPreview, new RegExp(recipe.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
	assert.match(deductPreview, /Pantry deduction: Deducts pantry stock/);
	assert.match(deductPreview, /Leftover servings: 0/);
	assert.doesNotMatch(deductPreview, /Kitchen update/);

	const [skipAction] = buildButlerActions(
		[{ type: 'meal.complete', id: meal.id, deductPantry: false, leftoverServings: 1 }],
		kitchen
	);
	assert.equal(skipAction.title, recipe.title);
	assert.match(skipAction.summary, /Pantry stock unchanged/);
	assert.match(skipAction.summary, /1 leftover\b/);
	const skipPreview = previewButlerCommand(skipAction.commands[0], kitchen, skipAction.commands);
	assert.match(skipPreview, /Pantry deduction: Pantry stock unchanged/);
	assert.match(skipPreview, /Leftover servings: 1/);

	// Cooked meal leftover update card and preview show updated leftover count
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
	const leftoverPreview = previewButlerCommand(
		leftoverAction.commands[0],
		cookedKitchen,
		leftoverAction.commands
	);
	assert.match(leftoverPreview, /Leftover servings: 2/);

	// Meal deletion preview also resolves the meal's recipe title instead of Kitchen update
	const deletePreview = previewButlerCommand({ type: 'meal.delete', id: meal.id }, kitchen);
	assert.match(deletePreview, new RegExp(recipe.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
	assert.doesNotMatch(deletePreview, /Kitchen update/);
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

test('buildButlerHistory splits [User applied] mutations from [User opened] UI/navigation actions and slices retry windows', () => {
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

	const messages = Array.from({ length: 22 }, (_, index) =>
		index % 2 === 0
			? { role: 'user' as const, content: `Prompt ${index}` }
			: {
					role: 'assistant' as const,
					content: `Reply ${index}`,
					actions:
						index === 19
							? [{ ...pantryAction, status: 'applied' as const }]
							: index === 21
								? [{ ...navAction, status: 'applied' as const }]
								: undefined
				}
	);
	messages.push({ role: 'user', content: 'Failed trailing prompt' });

	const normalHistory = buildButlerHistory(messages, false);
	assert.equal(normalHistory.length, 20);
	assert.equal(normalHistory[0].content, 'Reply 3');
	assert.equal(normalHistory[18].content, 'Reply 21\n\n[User opened: Meal planner]');
	assert.equal(normalHistory[19].content, 'Failed trailing prompt');

	const retryHistory = buildButlerHistory(messages, true);
	assert.equal(retryHistory.length, 20);
	assert.equal(retryHistory[0].content, 'Prompt 2');
	assert.equal(retryHistory[17].content, 'Reply 19\n\n[User applied: Sea Salt]');
	assert.equal(retryHistory[19].content, 'Reply 21\n\n[User opened: Meal planner]');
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

test('pantry and shopping action summaries and previews format 6-decimal quantities while preserving stored values', () => {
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
					unit: '',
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
			}
		],
		kitchen
	);

	assert.equal(actions.length, 4);
	assert.equal(actions[0].summary, 'Pantry · 0.33 cup · expires 2026-12-01');
	assert.equal(actions[1].summary, 'Pantry · 1.67');
	assert.equal(actions[2].summary, 'Shopping list · 0.0025 tsp');
	assert.equal(actions[3].summary, 'Shopping list · 1.67 L');
	assert.match(actions[0].details[0], /0\.33 cup/);
	assert.doesNotMatch(actions[0].details[0], /0\.333333/);
	assert.match(actions[2].details[0], /0\.0025 tsp/);

	assert.match(previewButlerCommand(actions[0].commands[0], kitchen), /quantity: 0\.33\b/);
	assert.doesNotMatch(previewButlerCommand(actions[0].commands[0], kitchen), /0\.333333/);
	assert.match(previewButlerCommand(actions[2].commands[0], kitchen), /quantity: 0\.0025\b/);

	let updated = kitchen;
	for (const action of actions) updated = applyButlerCommands(updated, action.commands).state;
	assert.equal(updated.pantry.find((item) => item.id === 'pantry-oil')?.quantity, 0.333333);
	assert.equal(updated.shopping.find((item) => item.id === 'shop-milk')?.quantity, 1.666667);
	assert.equal(updated.shopping.find((item) => item.id === 'shop-saffron')?.quantity, 0.0025);
});

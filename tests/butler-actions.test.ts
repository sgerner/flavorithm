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
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import type { ButlerChatMessage } from '../src/lib/butler-chat.ts';
import { createInitialState } from '../src/lib/data.ts';
import { applyButlerCommands } from '../src/lib/butler.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import { buildButlerActions, previewButlerCommand } from '../src/lib/butler-actions.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';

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

test('previewButlerCommand skips collection scans when target id is undefined and indexes batch lookups', () => {
	const baseKitchen = createInitialState();
	let recipeReads = 0;
	let mealReads = 0;
	let pantryReads = 0;
	let shoppingReads = 0;

	const wrapCollection = <T>(items: T[], onRead: () => void): T[] =>
		new Proxy(items, {
			get(target, prop, receiver) {
				if (typeof prop === 'string' && /^\d+$/.test(prop)) onRead();
				return Reflect.get(target, prop, receiver);
			}
		});

	const countedKitchen: AppState = {
		...baseKitchen,
		recipes: wrapCollection(baseKitchen.recipes, () => {
			recipeReads += 1;
		}),
		meals: wrapCollection(baseKitchen.meals, () => {
			mealReads += 1;
		}),
		pantry: wrapCollection(baseKitchen.pantry, () => {
			pantryReads += 1;
		}),
		shopping: wrapCollection(baseKitchen.shopping, () => {
			shoppingReads += 1;
		})
	};

	// Commands without a top-level target id must not scan recipes, meals, pantry, or shopping
	const idFreeCommands: unknown[] = [
		{
			type: 'pantry.upsert',
			item: { id: 'herb-1', name: 'Chives', quantity: 1, unit: 'bunch', category: 'Produce' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseKitchen.recipes[0], id: 'new-stew', title: 'Chickpea Stew' }
		},
		{
			type: 'shopping.upsert',
			item: { id: 'shop-1', name: 'Olive oil', quantity: 1, unit: 'bottle', checked: false }
		},
		{ type: 'shopping.generate', weekStart: '2026-10-19' },
		{ type: 'preferences.update', preferences: { diet: 'Vegetarian' } },
		{ type: 'navigate', page: 'planner' },
		{ type: 'ui', action: 'settings' }
	];
	for (const cmd of idFreeCommands) {
		const text = previewButlerCommand(cmd, countedKitchen, idFreeCommands);
		assert.ok(text.length > 0);
	}
	assert.equal(recipeReads, 0);
	assert.equal(mealReads, 0);
	assert.equal(pantryReads, 0);
	assert.equal(shoppingReads, 0);

	// Batch lookups index recipe.upsert and meal.upsert in a single pass with last-write-wins precedence
	let batchReads = 0;
	const rawBatch: unknown[] = [
		{
			type: 'recipe.upsert',
			recipe: { ...baseKitchen.recipes[0], id: 'batch-recipe', title: 'Draft Broth' }
		},
		{
			type: 'recipe.upsert',
			recipe: { ...baseKitchen.recipes[0], id: 'batch-recipe', title: 'Refined Golden Broth' }
		},
		{
			type: 'meal.upsert',
			meal: {
				id: 'batch-meal',
				date: '2026-10-25',
				slot: 'Dinner',
				recipeId: 'batch-recipe',
				servings: 4
			}
		}
	];
	const countedBatch = wrapCollection(rawBatch, () => {
		batchReads += 1;
	});

	const completePreview = previewButlerCommand(
		{ type: 'meal.complete', id: 'batch-meal', deductPantry: true, leftoverServings: 1 },
		countedKitchen,
		countedBatch
	);
	assert.match(completePreview, /^Refined Golden Broth/m);
	assert.match(completePreview, /Meal: Dinner · 2026-10-25 · 4 servings/);
	assert.equal(
		batchReads,
		rawBatch.length,
		'batch should be indexed once across meal + recipe lookup'
	);
	assert.equal(mealReads, 0, 'batch meal hit should skip kitchen.meals scan');
	assert.equal(recipeReads, 0, 'batch recipe hit should skip kitchen.recipes scan');

	// Multiple nested recipeId lookups within a single command index batch once and kitchen.recipes at most once per item
	batchReads = 0;
	recipeReads = 0;
	const multiRefPreview = previewButlerCommand(
		{
			type: 'custom',
			items: [
				{ recipeId: 'batch-recipe' },
				{ recipeId: baseKitchen.recipes.at(-1)!.id },
				{ recipeId: 'missing-1' },
				{ recipeId: 'missing-2' },
				{ recipeId: baseKitchen.recipes[0]!.id }
			]
		},
		countedKitchen,
		countedBatch
	);
	assert.match(multiRefPreview, /Recipe: Refined Golden Broth/);
	assert.match(multiRefPreview, new RegExp(`Recipe: ${baseKitchen.recipes[0]!.title}`));
	assert.equal(batchReads, rawBatch.length);
	assert.ok(
		recipeReads <= baseKitchen.recipes.length * 2,
		`expected indexed kitchen.recipes fallback instead of repeated linear scans, got ${recipeReads}`
	);
});

test('ButlerChat memoizes one open-gated snapshot per state change and defers details previews until expanded', async () => {
	const nodeRequire = createRequire(import.meta.url);
	const svelteClient = nodeRequire('svelte/internal/client') as {
		effect_root: (fn: () => void) => () => void;
		flush: (fn?: () => void) => void;
	};
	const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
	const noopComponent = () => {};
	const iconProxy = new Proxy({}, { get: () => noopComponent });

	const rawButlerSource = readFileSync('src/lib/components/ButlerChat.svelte', 'utf8');
	const scriptStart = rawButlerSource.indexOf('<script lang="ts">');
	const scriptClose = rawButlerSource.indexOf('</script>', scriptStart);
	assert.notEqual(scriptStart, -1);
	assert.notEqual(scriptClose, -1);

	const hookSnippet = `
	(globalThis as any).__onButlerInit?.({
		get currentSnapshot() { return currentSnapshot; },
		get messages() { return messages; },
		set messages(value: Message[]) { messages = value; },
		get expandedDetails() { return expandedDetails; },
		setDetailOpen: (key: string, isOpen: boolean) => {
			expandedDetails[key] = isOpen;
		},
		send,
		clear,
		applyAction,
		preview
	});
`;
	const hookedButlerSource =
		rawButlerSource.slice(0, scriptClose) + hookSnippet + rawButlerSource.slice(scriptClose);

	const serverJs = ts.transpileModule(
		compile(hookedButlerSource, {
			filename: 'src/lib/components/ButlerChat.svelte',
			generate: 'server'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	let previewCalls = 0;
	let stringifyKitchenCalls = 0;
	let trackedKitchenRef: unknown;

	const makeSandbox = (onInit?: (api: any) => void, clientMode = false) => {
		const exports: { default?: any } = {};
		const modMap: Record<string, unknown> = {
			svelte: clientMode ? { ...svelte, onDestroy: () => {} } : svelte,
			'svelte/internal/client': svelteClient,
			'svelte/internal/disclose-version': {},
			'svelte/internal/init-operations': {},
			'svelte/internal/server': svelteServer,
			'@lucide/svelte': iconProxy,
			'./BasilAvatar.svelte': { __esModule: true, default: noopComponent },
			'./ChatMarkdown.svelte': { __esModule: true, default: noopComponent },
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/components/DialogCloseButton.svelte': { __esModule: true, default: noopComponent },
			'#lib/components/ToggleButton.svelte': { __esModule: true, default: noopComponent },
			'#lib/ai-continuation.ts': aiContinuationMod,
			'#lib/butler-actions.ts': {
				...butlerActionsMod,
				previewButlerCommand: (command: unknown, kitchen: AppState, batch?: unknown[]) => {
					previewCalls += 1;
					return butlerActionsMod.previewButlerCommand(command, kitchen, batch);
				}
			},
			'#lib/butler-chat.ts': butlerChatMod,
			'#lib/focus.ts': {
				busyAction: () => ({}),
				focusHandoff: () => ({}),
				focusTrap: () => ({})
			}
		};
		const sandbox: Record<string, unknown> = {
			exports,
			require: (id: string) => {
				if (id in modMap) return modMap[id];
				throw new Error(`Unexpected ButlerChat dependency ${id}`);
			},
			Date,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON: {
				stringify: (value: unknown) => {
					if (value === trackedKitchenRef) stringifyKitchenCalls += 1;
					return JSON.stringify(value);
				},
				parse: JSON.parse
			},
			Error,
			DOMException,
			AbortController,
			Promise,
			setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms).unref(),
			clearTimeout,
			window: {
				innerHeight: 900,
				addEventListener: () => {},
				removeEventListener: () => {},
				matchMedia: () => ({ matches: true })
			}
		};
		sandbox.globalThis = sandbox;
		sandbox.__onButlerInit = onInit;
		return { sandbox, exports };
	};

	const sampleKitchen = createInitialState();
	trackedKitchenRef = sampleKitchen;
	const baselineSnapshot = JSON.stringify(sampleKitchen);
	const fiveActions = buildButlerActions(
		Array.from({ length: 5 }, (_, index) => ({
			type: 'pantry.upsert',
			item: {
				id: `card-${index}`,
				name: `Herb ${index}`,
				quantity: index + 1,
				unit: 'bunch',
				category: 'Produce'
			}
		})),
		sampleKitchen
	).map((action) => ({ ...action, status: 'pending' as const }));

	// 1. SSR with open=false: zero JSON.stringify(kitchen) calls and zero previewButlerCommand calls
	previewCalls = 0;
	stringifyKitchenCalls = 0;
	{
		const { sandbox, exports } = makeSandbox((api) => {
			api.messages = [
				{
					id: 1,
					role: 'assistant',
					content: 'Proposed herbs.',
					actions: fiveActions,
					snapshot: baselineSnapshot
				}
			];
		});
		runInNewContext(serverJs, sandbox);
		const closedHtml = render(exports.default, {
			props: {
				kitchen: sampleKitchen,
				owner: 'u1:h1',
				open: false,
				request: async () => null,
				apply: () => baselineSnapshot
			}
		}).body;
		assert.equal(stringifyKitchenCalls, 0);
		assert.equal(previewCalls, 0);
		assert.doesNotMatch(closedHtml, /action-details/);
	}

	// 2. SSR with open=true and 5 pending cards (all <details> closed): single JSON.stringify(kitchen), zero previews
	previewCalls = 0;
	stringifyKitchenCalls = 0;
	{
		const { sandbox, exports } = makeSandbox((api) => {
			api.messages = [
				{
					id: 1,
					role: 'assistant',
					content: 'Proposed herbs.',
					actions: structuredClone(fiveActions),
					snapshot: baselineSnapshot
				}
			];
		});
		runInNewContext(serverJs, sandbox);
		const openClosedDetailsHtml = render(exports.default, {
			props: {
				kitchen: sampleKitchen,
				owner: 'u1:h1',
				open: true,
				request: async () => null,
				apply: () => baselineSnapshot
			}
		}).body;
		assert.equal(
			stringifyKitchenCalls,
			1,
			'expected exactly one JSON.stringify(kitchen) across 5 pending cards'
		);
		assert.equal(previewCalls, 0, 'closed <details> must not run previewButlerCommand');
		assert.match(openClosedDetailsHtml, /<summary[^>]*>Details<\/summary>/);
		assert.doesNotMatch(openClosedDetailsHtml, /class="action-details/);
		assert.doesNotMatch(openClosedDetailsHtml, /stale-proposal/);
	}

	// 3. SSR with one <details> expanded + stale snapshot: renders .action-details with ARIA region only for expanded card, and shows stale notice once
	previewCalls = 0;
	stringifyKitchenCalls = 0;
	{
		const { sandbox, exports } = makeSandbox((api) => {
			api.messages = [
				{
					id: 1,
					role: 'assistant',
					content: 'Proposed herbs.',
					actions: structuredClone(fiveActions),
					snapshot: '{"stale":true}'
				}
			];
			api.setDetailOpen(`1:${fiveActions[0]!.id}`, true);
		});
		runInNewContext(serverJs, sandbox);
		const expandedHtml = render(exports.default, {
			props: {
				kitchen: sampleKitchen,
				owner: 'u1:h1',
				open: true,
				request: async () => null,
				apply: () => baselineSnapshot
			}
		}).body;
		assert.equal(stringifyKitchenCalls, 1);
		assert.equal(
			previewCalls,
			1,
			'only the single expanded disclosure should run previewButlerCommand'
		);
		assert.match(
			expandedHtml,
			/class="action-details[^"]*"[^>]*role="region"[^>]*aria-label="Herb 0 details"/
		);
		assert.match(expandedHtml, /stale-proposal/);
	}

	// 4. Client reactive harness: open-gated $derived memoization, snapshot forwarding in send/applyAction, and clear/owner resets
	const scriptOnlyButler = hookedButlerSource.slice(
		0,
		hookedButlerSource.indexOf('</script>', scriptStart) + '</script>'.length
	);
	const clientButlerJs = ts.transpileModule(
		compile(scriptOnlyButler, {
			filename: 'src/lib/components/ButlerChat.svelte',
			generate: 'client'
		}).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	const hostScript = `<script lang="ts">
		let kitchen = $state((globalThis as any).__initialKitchen);
		let open = $state(false);
		let owner = $state('user-1:house-1');
		(globalThis as any).__onHostInit({
			get kitchen() { return kitchen; },
			set kitchen(v: any) { kitchen = v; },
			mutatePantryName(name: string) { kitchen.pantry[0].name = name; },
			get open() { return open; },
			set open(v: boolean) { open = v; },
			get owner() { return owner; },
			set owner(v: string) { owner = v; }
		});
	</script>`;
	const clientHostJs = ts.transpileModule(
		compile(hostScript, { filename: 'ButlerHost.svelte', generate: 'client' }).js.code,
		{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
	).outputText;

	let butlerApi: any;
	let hostApi: any;
	const requestSnapshots: Array<string | undefined> = [];
	const applyCalls: Array<{ expected: string; current?: string }> = [];

	const { sandbox: clientSandbox, exports: butlerClientExports } = makeSandbox((api) => {
		butlerApi = api;
	}, true);
	const hostExports: { default?: any } = {};
	const hostSandbox: Record<string, unknown> = { ...clientSandbox, exports: hostExports };
	hostSandbox.globalThis = hostSandbox;
	clientSandbox.__initialKitchen = createInitialState();
	hostSandbox.__initialKitchen = clientSandbox.__initialKitchen;
	hostSandbox.__onHostInit = (api: any) => {
		hostApi = api;
	};

	runInNewContext(clientButlerJs, clientSandbox);
	runInNewContext(clientHostJs, hostSandbox);

	const dispose = svelteClient.effect_root(() => {
		hostExports.default(null, {});
		trackedKitchenRef = hostApi.kitchen;
		butlerClientExports.default(null, {
			get kitchen() {
				return hostApi.kitchen;
			},
			get owner() {
				return hostApi.owner;
			},
			get open() {
				return hostApi.open;
			},
			set open(value: boolean) {
				hostApi.open = value;
			},
			request: async (
				_prompt: string,
				_history: unknown[],
				_signal?: AbortSignal,
				_drafts?: Recipe[],
				snapshot?: string
			) => {
				requestSnapshots.push(snapshot);
				return {
					reply: 'Prepared two pantry updates.',
					commands: [
						{
							type: 'pantry.upsert',
							item: { id: 'item-a', name: 'Capers', quantity: 1, unit: 'jar', category: 'Pantry' }
						},
						{
							type: 'pantry.upsert',
							item: { id: 'item-b', name: 'Olives', quantity: 1, unit: 'jar', category: 'Pantry' }
						}
					]
				};
			},
			apply: (commands: unknown[], expectedSnapshot: string, currentSnapshot?: string) => {
				applyCalls.push({ expected: expectedSnapshot, current: currentSnapshot });
				const next = applyButlerCommands(JSON.parse(expectedSnapshot), commands).state;
				const serialized = JSON.stringify(next);
				hostApi.kitchen = next;
				trackedKitchenRef = hostApi.kitchen;
				return serialized;
			}
		});
	});

	try {
		svelteClient.flush();
		stringifyKitchenCalls = 0;

		// Closed panel: mutating reactive kitchen does not serialize kitchen
		hostApi.mutatePantryName('Shallots');
		svelteClient.flush();
		assert.equal(butlerApi.currentSnapshot, '');
		assert.equal(stringifyKitchenCalls, 0);

		// Opening panel computes currentSnapshot once and reuses it across repeated reads, send(), and applyAction()
		hostApi.open = true;
		svelteClient.flush();
		const snap1 = butlerApi.currentSnapshot;
		const snap2 = butlerApi.currentSnapshot;
		assert.equal(snap1, snap2);
		assert.equal(stringifyKitchenCalls, 1);

		await butlerApi.send('Add capers and olives');
		svelteClient.flush();
		assert.equal(
			stringifyKitchenCalls,
			1,
			'send() should reuse memoized currentSnapshot without re-stringifying kitchen'
		);
		assert.deepEqual(requestSnapshots, [snap1]);
		assert.equal(butlerApi.messages.length, 2);
		assert.equal(butlerApi.messages[1].actions.length, 2);

		const assistantMsg = butlerApi.messages[1];
		const firstAction = assistantMsg.actions[0];
		await butlerApi.applyAction(assistantMsg, firstAction);
		svelteClient.flush();
		assert.equal(applyCalls.length, 1);
		assert.equal(applyCalls[0]?.expected, snap1);
		assert.equal(applyCalls[0]?.current, snap1);
		assert.equal(firstAction.status, 'applied');

		// Expanding a <details> disclosure tracks its key and resets on clear() and owner change
		const detailKey = `${assistantMsg.id}:${firstAction.id}`;
		butlerApi.setDetailOpen(detailKey, true);
		svelteClient.flush();
		assert.equal(butlerApi.expandedDetails[detailKey], true);

		butlerApi.clear();
		svelteClient.flush();
		assert.deepEqual(Object.keys(butlerApi.expandedDetails), []);

		butlerApi.setDetailOpen('99:butler-action-0', true);
		svelteClient.flush();
		assert.equal(butlerApi.expandedDetails['99:butler-action-0'], true);

		hostApi.owner = 'user-2:house-2';
		svelteClient.flush();
		assert.deepEqual(Object.keys(butlerApi.expandedDetails), []);
	} finally {
		dispose();
	}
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

	assert.match(previewButlerCommand(actions[0].commands[0], kitchen), /quantity: 0\.33\b/);
	assert.doesNotMatch(previewButlerCommand(actions[0].commands[0], kitchen), /0\.333333/);
	assert.match(previewButlerCommand(actions[2].commands[0], kitchen), /quantity: 0\.0025\b/);

	let updated = kitchen;
	for (const action of actions) updated = applyButlerCommands(updated, action.commands).state;
	assert.equal(updated.pantry.find((item) => item.id === 'pantry-oil')?.quantity, 0.333333);
	assert.equal(updated.shopping.find((item) => item.id === 'shop-milk')?.quantity, 1.666667);
	assert.equal(updated.shopping.find((item) => item.id === 'shop-saffron')?.quantity, 0.0025);
});

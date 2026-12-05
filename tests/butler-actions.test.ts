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
import { buildButlerActions, previewButlerCommand } from '../src/lib/butler-actions.ts';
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
	assert.throws(() =>
		buildButlerActions([{ type: 'recipe.complete', id: kitchen.recipes[0].id }], kitchen)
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

test('recipe.duplicate and recipe.share build non-destructive action cards and previews without mutating kitchen state', () => {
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

	assert.equal(actions[1].label, 'Share recipe');
	assert.equal(actions[1].title, second.title);
	assert.equal(actions[1].summary, 'Plain-text recipe · 4 servings');
	assert.equal(actions[1].destructive, false);

	const duplicatePreview = previewButlerCommand(
		actions[0].commands[0],
		kitchen,
		actions[0].commands
	);
	assert.match(duplicatePreview, /Action: Open a copy in the recipe editor/);
	assert.match(duplicatePreview, /Servings: 6/);
	assert.doesNotMatch(duplicatePreview, /Kitchen update/);

	const bulkKitchen = structuredClone(kitchen);
	bulkKitchen.recipes[0].servings = 1;
	bulkKitchen.recipes[0].ingredients = [{ name: 'Water', quantity: 600_000, unit: 'g' }];
	const overflowDuplicatePreview = previewButlerCommand(
		{ type: 'recipe.duplicate', id: bulkKitchen.recipes[0].id, servings: 2 },
		bulkKitchen
	);
	assert.match(
		overflowDuplicatePreview,
		/Note: Scaling "Water" to 2 servings produces 1,200,000 g/
	);

	const shareDefaultPreview = previewButlerCommand(
		{ type: 'recipe.share', id: second.id },
		kitchen
	);
	assert.match(shareDefaultPreview, /Action: Share plain-text recipe/);
	assert.match(shareDefaultPreview, new RegExp(`Servings: ${second.servings}`));
	assert.doesNotMatch(shareDefaultPreview, /Kitchen update/);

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

test('shopping.generate cards and previews summarize multi-day ranges, single-day spans, legacy weeks, and default refreshes', () => {
	const kitchen = createInitialState();

	const [rangeAction] = buildButlerActions(
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-29' }],
		kitchen
	);
	assert.equal(rangeAction.label, 'Update shopping list');
	assert.equal(rangeAction.title, 'Shopping list');
	assert.equal(rangeAction.summary, '2026-10-24 to 2026-10-29');
	assert.equal(
		previewButlerCommand(rangeAction.commands[0], kitchen, rangeAction.commands),
		'Shopping list\nDates: 2026-10-24 to 2026-10-29'
	);

	const [singleDayAction] = buildButlerActions(
		[{ type: 'shopping.generate', startDate: '2026-10-24', endDate: '2026-10-24' }],
		kitchen
	);
	assert.equal(singleDayAction.summary, 'Meals on 2026-10-24');
	assert.equal(
		previewButlerCommand(singleDayAction.commands[0], kitchen, singleDayAction.commands),
		'Shopping list\nDates: 2026-10-24'
	);

	const [weekAction] = buildButlerActions(
		[{ type: 'shopping.generate', weekStart: '2026-10-19' }],
		kitchen
	);
	assert.equal(weekAction.summary, 'Week of 2026-10-19');
	assert.equal(
		previewButlerCommand(weekAction.commands[0], kitchen, weekAction.commands),
		'Shopping list\nWeek of: 2026-10-19'
	);

	const [defaultAction] = buildButlerActions([{ type: 'shopping.generate' }], kitchen);
	assert.equal(defaultAction.summary, 'Refresh from your meal plan and pantry.');
	assert.equal(
		previewButlerCommand(defaultAction.commands[0], kitchen, defaultAction.commands),
		'Shopping list\nRefresh from your meal plan and pantry'
	);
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
	const singlePreview = previewButlerCommand(single.commands[0], kitchen, single.commands);
	assert.match(singlePreview, /Tomato butter beans with garlicky toast/);
	assert.match(singlePreview, /Servings: 4/);
	assert.match(singlePreview, /Pantry deduction: Deducts pantry stock/);
	assert.match(singlePreview, /Leftover servings: 1/);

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
	const skipPreview = previewButlerCommand(
		ungroupedWithoutDeduction[1].commands[0],
		kitchen,
		ungroupedWithoutDeduction[1].commands
	);
	assert.match(skipPreview, /Pantry deduction: Pantry stock unchanged/);
	assert.match(skipPreview, /Leftover servings: 0/);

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

test('meal.reopen formats action cards and previews, groups with recipe updates, and updates simulated state', () => {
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

	const preview = previewButlerCommand(single.commands[0], cookedKitchen, single.commands);
	assert.equal(
		preview,
		`${recipe.title}\nMeal: ${meal.slot} · ${meal.date} · ${meal.servings} servings\nPantry stock: Unchanged`
	);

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
});

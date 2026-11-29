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
import { applyButlerCommands, resolvePantryUpsertTargetId } from '../src/lib/butler.ts';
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
					assert.equal(actions.length, 2);
					const optOutCard = actions.find((action) =>
						action.commands.some(
							(command) => command.type === 'meal.complete' && command.id === 'thu-spinach'
						)
					)!;
					const optInPantryCard = actions.find((action) =>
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
					assert.equal(optInPantryCard.commands.length, 2);

					// Approving only the opted-out meal card never mutates pantry or retires checked rows.
					const afterOptOutOnly = applyButlerCommands(kitchen, optOutCard.commands, now).state;
					assert.deepEqual(afterOptOutOnly.pantry, kitchen.pantry);
					assert.deepEqual(afterOptOutOnly.shopping, [kitchen.shopping[0]]);
				}
			}

			// Checked shopping removal in the same mixed batch attaches to the positive pantry + opt-in card, leaving the opted-out completion standalone.
			for (const ordered of permute([
				unrelatedOptIn,
				separateOptOut,
				pantryUpsert,
				deleteChecked
			])) {
				const actions = buildButlerActions(ordered, kitchen);
				assert.equal(actions.length, 2);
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
	assert.equal(sameWeekActions.length, 2);
	const unrelatedOptOutCard = sameWeekActions.find((action) =>
		action.commands.some(
			(command) => command.type === 'meal.complete' && command.id === 'thu-oats-optout'
		)
	)!;
	assert.equal(unrelatedOptOutCard.commands.length, 1);

	// Direct-dependency exception: when completions share a mutated recipe (or shopping.generate), dependent shopping removal groups into that shared card.
	const sharedRecipeKitchen = createInitialState();
	sharedRecipeKitchen.recipes = [spinachRecipe];
	sharedRecipeKitchen.pantry = [
		{ id: 'spinach-stock', name: 'spinach', quantity: 4, unit: 'cup', category: 'Produce' }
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
				type: 'recipe.upsert',
				recipe: { ...spinachRecipe, notes: 'Add lemon zest at the end.' }
			},
			{ type: 'meal.complete', id: 'wed-spinach-optin', deductPantry: true },
			{ type: 'meal.complete', id: 'fri-spinach-optout', deductPantry: false },
			{
				type: 'pantry.upsert',
				item: {
					id: 'spinach-stock',
					name: 'spinach',
					quantity: 6,
					unit: 'cup',
					category: 'Produce'
				}
			},
			{ type: 'shopping.delete', id: 'unchecked-week-spinach' }
		],
		sharedRecipeKitchen
	);
	assert.equal(directlyDependentActions.length, 1);
	assert.equal(directlyDependentActions[0].commands.length, 5);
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

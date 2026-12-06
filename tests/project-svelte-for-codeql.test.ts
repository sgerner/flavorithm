import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import {
	parseCliArgs,
	projectSvelteDirectory,
	projectSvelteSource
} from '../scripts/project-svelte-for-codeql.mjs';

const repoRoot = resolve('.');
const scriptPath = resolve(repoRoot, 'scripts/project-svelte-for-codeql.mjs');
const svelteKitCliPath = resolve(repoRoot, 'node_modules/@sveltejs/kit/svelte-kit.js');

function ensureSvelteKitSynced(): void {
	const routeTypesPath = join(repoRoot, '.svelte-kit/types/src/routes/$types.d.ts');
	if (existsSync(routeTypesPath)) return;
	const syncRun = spawnSync(process.execPath, [svelteKitCliPath, 'sync'], {
		cwd: repoRoot,
		encoding: 'utf8'
	});
	assert.equal(
		syncRun.status,
		0,
		`svelte-kit sync failed (status=${String(syncRun.status)}): ${syncRun.stderr}`
	);
}

function makeRepoCacheTempDir(prefix: string): string {
	const cacheRoot = join(repoRoot, 'node_modules', '.cache');
	mkdirSync(cacheRoot, { recursive: true });
	return mkdtempSync(join(cacheRoot, prefix));
}

function loadRepoCompilerOptions(): ts.CompilerOptions {
	ensureSvelteKitSynced();
	const configPath = ts.findConfigFile(repoRoot, ts.sys.fileExists, 'tsconfig.json');
	assert.ok(configPath, 'Expected tsconfig.json at repository root');
	const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
	assert.equal(configFile.error, undefined, 'Expected tsconfig.json to parse without errors');
	const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
	assert.equal(parsed.errors.length, 0, 'Expected tsconfig.json options to validate cleanly');
	return parsed.options;
}

function assertZeroProgramDiagnostics(
	rootFiles: readonly string[],
	options = loadRepoCompilerOptions()
): ts.Program {
	const program = ts.createProgram([...rootFiles], options);
	const diagnostics = ts.getPreEmitDiagnostics(program);
	assert.equal(
		diagnostics.length,
		0,
		`Expected zero TypeScript syntactic/semantic diagnostics across ${rootFiles.length} projected module(s), got:\n${diagnostics
			.map((diag) => {
				const relFile = diag.file
					? relative(repoRoot, diag.file.fileName).replaceAll('\\', '/')
					: '<global>';
				const pos =
					diag.file && diag.start !== undefined
						? diag.file.getLineAndCharacterOfPosition(diag.start)
						: null;
				const loc = pos ? `:${pos.line + 1}:${pos.character + 1}` : '';
				return `${relFile}${loc} TS${diag.code}: ${ts.flattenDiagnosticMessageText(diag.messageText, ' ')}`;
			})
			.join('\n')}`
	);
	return program;
}

function parseValidTypeScript(code: string, fileName = 'projected.svelte.ts'): ts.SourceFile {
	const sourceFile = ts.createSourceFile(
		fileName,
		code,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS
	);
	const diagnostics = (
		sourceFile as ts.SourceFile & { parseDiagnostics?: readonly ts.DiagnosticWithLocation[] }
	).parseDiagnostics;
	assert.equal(
		diagnostics?.length ?? 0,
		0,
		`Expected zero TypeScript syntax diagnostics in ${fileName}, got: ${JSON.stringify(
			diagnostics?.map((diag) => ({
				message: ts.flattenDiagnosticMessageText(diag.messageText, '\n'),
				line: sourceFile.getLineAndCharacterOfPosition(diag.start).line + 1
			}))
		)}`
	);
	return sourceFile;
}

function collectAstNodes<T extends ts.Node>(
	root: ts.Node,
	predicate: (node: ts.Node) => node is T
): T[] {
	const matches: T[] = [];
	const visit = (node: ts.Node): void => {
		if (predicate(node)) {
			matches.push(node);
		}
		ts.forEachChild(node, visit);
	};
	visit(root);
	return matches;
}

function isAssignmentExpression(
	node: ts.Node
): node is ts.BinaryExpression & { operatorToken: ts.Token<ts.SyntaxKind.EqualsToken> } {
	return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

test('CLI projects every .svelte file in src/ to type-valid unminified TypeScript and removes stale outputs', () => {
	ensureSvelteKitSynced();
	const svelteSources = globSync('src/**/*.svelte', { cwd: repoRoot })
		.map((entry) => entry.replaceAll('\\', '/'))
		.sort();
	assert.ok(
		svelteSources.length >= 21,
		`Expected at least 21 .svelte files in src/, found ${svelteSources.length}`
	);

	const tempOutDir = makeRepoCacheTempDir('flavorithm-codeql-svelte-');
	try {
		writeFileSync(
			join(tempOutDir, '.flavorithm-codeql-projection'),
			'flavorithm-codeql-projection-v1\n',
			'utf8'
		);
		const staleFile = join(tempOutDir, 'src/obsolete/DeletedComponent.svelte.ts');
		mkdirSync(join(tempOutDir, 'src/obsolete'), { recursive: true });
		writeFileSync(staleFile, 'export const stale = true;\n', 'utf8');

		const cliResult = spawnSync(
			process.execPath,
			[scriptPath, '--root', repoRoot, '--out-dir', tempOutDir],
			{
				cwd: repoRoot,
				encoding: 'utf8'
			}
		);
		assert.equal(
			cliResult.status,
			0,
			`CLI failed (status=${String(cliResult.status)}): ${cliResult.stderr}`
		);
		assert.match(
			cliResult.stdout,
			new RegExp(`Projected ${svelteSources.length} Svelte component`)
		);
		assert.equal(existsSync(staleFile), false, 'Expected stale projected .ts file to be removed');

		const projectedFiles = globSync('**/*.ts', { cwd: tempOutDir })
			.map((entry) => entry.replaceAll('\\', '/'))
			.sort();
		assert.deepEqual(
			projectedFiles,
			svelteSources.map((entry) => `${entry}.ts`)
		);

		const absProjectedFiles: string[] = [];
		for (const relTsPath of projectedFiles) {
			const fullPath = join(tempOutDir, relTsPath);
			absProjectedFiles.push(fullPath);
			const content = readFileSync(fullPath, 'utf8');
			assert.doesNotMatch(
				content,
				/Generated by|AUTO-GENERATED|DO NOT EDIT|sourceMappingURL/i,
				`${relTsPath} must avoid generated-code suppression markers so CodeQL analyzes it`
			);
			const lineCount = content.split('\n').length;
			assert.ok(lineCount > 20, `Expected unminified multi-line output in ${relTsPath}`);
			parseValidTypeScript(content, relTsPath);
		}

		assertZeroProgramDiagnostics(absProjectedFiles);
	} finally {
		rmSync(tempOutDir, { recursive: true, force: true });
	}
});

test('refuses to clean non-owned output directories, unrelated files, and source directory overlaps', () => {
	const unownedOutDir = mkdtempSync(join(tmpdir(), 'flavorithm-codeql-unowned-'));
	const protectedFile = join(unownedOutDir, 'keep-me.txt');
	writeFileSync(protectedFile, 'user data\n', 'utf8');

	const mixedOutDir = mkdtempSync(join(tmpdir(), 'flavorithm-codeql-mixed-'));
	writeFileSync(
		join(mixedOutDir, '.flavorithm-codeql-projection'),
		'flavorithm-codeql-projection-v1\n',
		'utf8'
	);
	const generatedFile = join(mixedOutDir, 'src/obsolete/DeletedComponent.svelte.ts');
	const unrelatedFile = join(mixedOutDir, 'notes.txt');
	mkdirSync(join(mixedOutDir, 'src/obsolete'), { recursive: true });
	writeFileSync(generatedFile, 'export const stale = true;\n', 'utf8');
	writeFileSync(unrelatedFile, 'keep this file\n', 'utf8');

	try {
		assert.throws(
			() => projectSvelteDirectory({ rootDir: repoRoot, outDir: unownedOutDir }),
			/Refusing to clean non-generated output directory/
		);
		assert.equal(readFileSync(protectedFile, 'utf8'), 'user data\n');

		assert.throws(
			() => projectSvelteDirectory({ rootDir: repoRoot, outDir: mixedOutDir }),
			/Refusing to clean output directory containing non-generated content/
		);
		assert.equal(existsSync(generatedFile), true, 'Validation must finish before cleanup begins');
		assert.equal(readFileSync(unrelatedFile, 'utf8'), 'keep this file\n');

		assert.throws(
			() => projectSvelteDirectory({ rootDir: repoRoot, outDir: join(repoRoot, 'src') }),
			/overlaps the Svelte source directory/
		);
	} finally {
		rmSync(unownedOutDir, { recursive: true, force: true });
		rmSync(mixedOutDir, { recursive: true, force: true });
	}
});

test('real repository components preserve module and instance scripts, store bindings, component exports, and DOM sinks', () => {
	const tempOutDir = makeRepoCacheTempDir('flavorithm-codeql-real-');
	try {
		const { sourceFiles, outputFiles } = projectSvelteDirectory({
			rootDir: repoRoot,
			outDir: tempOutDir
		});
		assert.equal(sourceFiles.length, outputFiles.length);

		// 1. ChatMarkdown.svelte: <svelte:element>, mutually recursive typed {#snippet}s, dynamic href
		const chatMarkdownTs = readFileSync(
			join(tempOutDir, 'src/lib/components/ChatMarkdown.svelte.ts'),
			'utf8'
		);
		const chatSf = parseValidTypeScript(chatMarkdownTs, 'ChatMarkdown.svelte.ts');
		const chatCalls = collectAstNodes(chatSf, ts.isCallExpression);
		assert.ok(
			chatCalls.some(
				(call) =>
					call.expression.getText(chatSf) === 'document.createElement' &&
					call.arguments[0]?.getText(chatSf).includes('`h${node.depth}`')
			),
			'Expected <svelte:element this={`h${node.depth}`}> to emit document.createElement(`h${node.depth}`)'
		);
		const chatAssigns = collectAstNodes(chatSf, isAssignmentExpression);
		assert.ok(
			chatAssigns.some(
				(assign) =>
					ts.isPropertyAccessExpression(assign.left) &&
					assign.left.name.text === 'href' &&
					assign.right.getText(chatSf).includes('node.href')
			),
			'Expected ChatMarkdown dynamic <a href={node.href}> to assign DOM .href sink'
		);
		const chatFunctions = collectAstNodes(chatSf, ts.isFunctionDeclaration).map(
			(fn) => fn.name?.text
		);
		assert.ok(chatFunctions.includes('renderInline'));
		assert.ok(chatFunctions.includes('renderListItem'));
		assert.ok(chatFunctions.includes('renderBlocks'));

		// 2. AIConnection.svelte: dynamic verification, authorization, and provider documentation URLs + fetch
		const aiConnectionTs = readFileSync(
			join(tempOutDir, 'src/lib/components/AIConnection.svelte.ts'),
			'utf8'
		);
		const aiSf = parseValidTypeScript(aiConnectionTs, 'AIConnection.svelte.ts');
		const aiHrefSinks = collectAstNodes(aiSf, isAssignmentExpression)
			.filter(
				(assign) => ts.isPropertyAccessExpression(assign.left) && assign.left.name.text === 'href'
			)
			.map((assign) => assign.right.getText(aiSf));
		for (const expectedUrlExpr of [
			'device.verificationUrl',
			'authorizationUrl',
			'provider.documentation'
		]) {
			assert.ok(
				aiHrefSinks.some((rhs) => rhs.includes(expectedUrlExpr)),
				`Expected AIConnection projection to assign .href from ${expectedUrlExpr}`
			);
		}
		assert.match(aiConnectionTs, /fetch\('\/api\/connections\/chatgpt'/);
		assert.match(aiConnectionTs, /import FormField from '\.\/FormField\.svelte\.ts';/);

		// 3. +page.svelte: <script module>, ./$types rewrite, component bind:this, DOM sinks
		const pageTs = readFileSync(join(tempOutDir, 'src/routes/+page.svelte.ts'), 'utf8');
		const pageSf = parseValidTypeScript(pageTs, '+page.svelte.ts');
		assert.match(pageTs, /const COOKED_HISTORY_PAGE_SIZE = 20;/);
		assert.match(pageTs, /function formatCompletedDate\(/);
		assert.match(pageTs, /\.svelte-kit\/types\/src\/routes\/\$types'/);
		assert.match(
			pageTs,
			/import StatusRegion from '\.\.\/lib\/components\/StatusRegion\.svelte\.ts';/
		);
		assert.match(pageTs, /butlerChat = ButlerChatComponent\(\{/);
		const pageCalls = collectAstNodes(pageSf, ts.isCallExpression).map((call) =>
			call.expression.getText(pageSf)
		);
		assert.ok(
			pageCalls.includes('window.location.assign'),
			'Expected +page.svelte projection to preserve window.location.assign sink'
		);
		assert.ok(
			pageCalls.includes('localStorage.setItem'),
			'Expected +page.svelte projection to preserve localStorage.setItem sink'
		);
		assert.ok(
			pageCalls.includes('window.open'),
			'Expected +page.svelte projection to preserve window.open sink'
		);

		// 4. RecipeImport.svelte & ButlerChat.svelte & +layout.svelte & StatusRegion.svelte
		const recipeImportTs = readFileSync(
			join(tempOutDir, 'src/lib/components/RecipeImport.svelte.ts'),
			'utf8'
		);
		parseValidTypeScript(recipeImportTs, 'RecipeImport.svelte.ts');
		assert.match(
			recipeImportTs,
			/export \{ emptyImportSession, type ImportSession \} from '#lib\/import-session\.ts';/
		);
		assert.match(recipeImportTs, /const draft = session\.draft!;/);
		assert.match(recipeImportTs, /return \{ hasUnappliedInput, requestClose, handleEscape \};/);
		assert.match(recipeImportTs, /export default __svelteComponent;/);

		const butlerChatTs = readFileSync(
			join(tempOutDir, 'src/lib/components/ButlerChat.svelte.ts'),
			'utf8'
		);
		assert.match(butlerChatTs, /return \{ close, reopen \};/);
		assert.match(butlerChatTs, /type __svelteComponent = ReturnType<typeof __svelteComponent>;/);

		const layoutTs = readFileSync(join(tempOutDir, 'src/routes/+layout.svelte.ts'), 'utf8');
		assert.doesNotMatch(layoutTs, /app\.css/);
		assert.match(
			layoutTs,
			/import BoundaryFallback from '\.\.\/lib\/components\/BoundaryFallback\.svelte\.ts';/
		);

		const statusRegionTs = readFileSync(
			join(tempOutDir, 'src/lib/components/StatusRegion.svelte.ts'),
			'utf8'
		);
		assert.match(statusRegionTs, /let \$statusStore = __svelte_store_get\(statusStore\);/);
		assert.ok(
			(statusRegionTs.match(/\$statusStore\./g) ?? []).length >= 12,
			'Expected StatusRegion projection to preserve all $statusStore reads'
		);
	} finally {
		rmSync(tempOutDir, { recursive: true, force: true });
	}
});

test('synthetic XSS, open-redirect, and cleartext-storage probes emit valid DOM sinks in TypeScript', () => {
	const xssProbe = `
<script module lang="ts">
	export function sanitizeLabel(label: string): string {
		return label.trim();
	}
</script>

<script lang="ts">
	let { rawMarkup, dynamicTag, untrustedUrl }: {
		rawMarkup: string;
		dynamicTag: string;
		untrustedUrl: string;
	} = $props();
	let items = $derived([{ id: '1', html: rawMarkup, href: untrustedUrl }]);
</script>

{#snippet renderCard(entry: { id: string; html: string; href: string }, position: number = 0)}
	{@const targetHref = entry.href}
	<article data-pos={position}>
		{@html entry.html}
		<svelte:element this={dynamicTag} href={targetHref}>{sanitizeLabel(entry.id)}</svelte:element>
		<a href={targetHref} target="_blank" rel="noopener noreferrer">Open</a>
		<iframe title="preview" srcdoc={entry.html} src={targetHref}></iframe>
	</article>
{/snippet}

{#each items as row, idx (row.id)}
	{@render renderCard(row, idx)}
{:else}
	<p>Empty</p>
{/each}
`;

	const projectedXss = projectSvelteSource(xssProbe, { filename: 'src/probes/XssProbe.svelte' });
	const xssSf = parseValidTypeScript(projectedXss, 'XssProbe.svelte.ts');

	const xssAssignments = collectAstNodes(xssSf, isAssignmentExpression);
	assert.ok(
		xssAssignments.some(
			(assign) =>
				ts.isPropertyAccessExpression(assign.left) &&
				assign.left.name.text === 'innerHTML' &&
				assign.right.getText(xssSf).includes('entry.html')
		),
		'Expected {@html entry.html} to emit .innerHTML = (entry.html) DOM XSS sink'
	);
	assert.ok(
		xssAssignments.some(
			(assign) =>
				ts.isPropertyAccessExpression(assign.left) &&
				assign.left.name.text === 'href' &&
				assign.right.getText(xssSf).includes('targetHref')
		),
		'Expected <a href={targetHref}> to emit .href = (targetHref) DOM URL sink'
	);
	assert.ok(
		xssAssignments.some(
			(assign) =>
				ts.isPropertyAccessExpression(assign.left) &&
				assign.left.name.text === 'srcdoc' &&
				assign.right.getText(xssSf).includes('entry.html')
		),
		'Expected <iframe srcdoc={entry.html}> to emit .srcdoc = (entry.html) DOM XSS sink'
	);

	const xssCalls = collectAstNodes(xssSf, ts.isCallExpression);
	assert.ok(
		xssCalls.some(
			(call) =>
				call.expression.getText(xssSf) === 'document.createElement' &&
				call.arguments[0]?.getText(xssSf).includes('dynamicTag')
		),
		'Expected <svelte:element this={dynamicTag}> to emit document.createElement((dynamicTag))'
	);
	assert.ok(
		xssCalls.some(
			(call) =>
				ts.isPropertyAccessExpression(call.expression) &&
				call.expression.name.text === 'setAttribute' &&
				call.arguments[0]?.getText(xssSf) === '"href"' &&
				call.arguments[1]?.getText(xssSf).includes('targetHref')
		),
		'Expected dynamic <svelte:element href={targetHref}> to emit setAttribute("href", ...)'
	);
	assert.ok(
		collectAstNodes(xssSf, ts.isForOfStatement).length === 1,
		'Expected {#each} block to emit a for..of loop preserving element taint'
	);

	// Synthetic open-redirect probe: DOM input + URLSearchParams -> bind:value -> onclick -> window.location.assign
	const redirectProbe = `
<script lang="ts">
	const params = new URLSearchParams(window.location.search);
	let redirectTarget = $state(params.get('next') ?? '/');
	function followRedirect() {
		window.location.assign(redirectTarget);
	}
</script>

<form action={redirectTarget} onsubmit={followRedirect}>
	<input bind:value={redirectTarget} />
	<button type="submit" formaction={redirectTarget} onclick={() => window.location.assign(redirectTarget)}>
		Continue
	</button>
</form>
`;

	const projectedRedirect = projectSvelteSource(redirectProbe, {
		filename: 'src/probes/RedirectProbe.svelte'
	});
	const redirectSf = parseValidTypeScript(projectedRedirect, 'RedirectProbe.svelte.ts');
	const redirectCalls = collectAstNodes(redirectSf, ts.isCallExpression);
	const locationAssignCalls = redirectCalls.filter(
		(call) =>
			call.expression.getText(redirectSf) === 'window.location.assign' &&
			call.arguments[0]?.getText(redirectSf).includes('redirectTarget')
	);
	assert.equal(
		locationAssignCalls.length,
		2,
		'Expected both script and template onclick window.location.assign(redirectTarget) sinks'
	);
	assert.ok(
		redirectCalls.some(
			(call) =>
				ts.isPropertyAccessExpression(call.expression) &&
				call.expression.name.text === 'addEventListener' &&
				call.arguments[0]?.getText(redirectSf) === '"click"'
		),
		'Expected onclick handler to bind via addEventListener("click", ...)'
	);
	const redirectAssigns = collectAstNodes(redirectSf, isAssignmentExpression);
	assert.ok(
		redirectAssigns.some(
			(assign) =>
				ts.isPropertyAccessExpression(assign.left) &&
				assign.left.name.text === 'formAction' &&
				assign.right.getText(redirectSf).includes('redirectTarget')
		),
		'Expected button formaction={redirectTarget} to emit .formAction sink'
	);

	// Synthetic cleartext-storage probe: password input bind:value -> oninput -> localStorage.setItem
	const cleartextStorageProbe = `
<script lang="ts">
	let providerApiKey = $state('');
	let rememberKey = $state(false);
	function persistSecret() {
		if (rememberKey) {
			localStorage.setItem('plaintext-api-key', providerApiKey);
		}
	}
</script>

<input type="checkbox" bind:checked={rememberKey} />
<input
	type="password"
	bind:value={providerApiKey}
	oninput={persistSecret}
/>
`;

	const projectedCleartext = projectSvelteSource(cleartextStorageProbe, {
		filename: 'src/probes/CleartextProbe.svelte'
	});
	const cleartextSf = parseValidTypeScript(projectedCleartext, 'CleartextProbe.svelte.ts');
	const cleartextCalls = collectAstNodes(cleartextSf, ts.isCallExpression);
	assert.ok(
		cleartextCalls.some(
			(call) =>
				call.expression.getText(cleartextSf) === 'localStorage.setItem' &&
				call.arguments[0]?.getText(cleartextSf) === "'plaintext-api-key'" &&
				call.arguments[1]?.getText(cleartextSf) === 'providerApiKey'
		),
		'Expected localStorage.setItem("plaintext-api-key", providerApiKey) sink'
	);
	const cleartextAssigns = collectAstNodes(cleartextSf, isAssignmentExpression);
	assert.ok(
		cleartextAssigns.some(
			(assign) =>
				ts.isPropertyAccessExpression(assign.left) &&
				assign.left.name.text === 'type' &&
				assign.right.getText(cleartextSf).includes('"password"')
		),
		'Expected password input to preserve .type = ("password")'
	);
	assert.ok(
		cleartextAssigns.some(
			(assign) =>
				assign.left.getText(cleartextSf) === 'providerApiKey' &&
				assign.right.getText(cleartextSf).includes('.value')
		),
		'Expected bind:value={providerApiKey} to write DOM .value back into providerApiKey'
	);
});

test('cross-component props, bind:this exports, generics, stores, Svelte 5 templates, and SVG sinks typecheck cleanly', () => {
	const fixtureRoot = makeRepoCacheTempDir('flavorithm-codeql-fixture-');
	try {
		const srcDir = join(fixtureRoot, 'src');
		const outDir = join(fixtureRoot, 'codeql-svelte');
		mkdirSync(join(srcDir, 'lib/components'), { recursive: true });
		mkdirSync(join(srcDir, 'routes'), { recursive: true });

		writeFileSync(join(srcDir, 'app.css'), ':root { color-scheme: light dark; }\n', 'utf8');
		writeFileSync(
			join(srcDir, 'lib/store-fixture.ts'),
			[
				'export type ReadableLike<T> = { subscribe: (run: (value: T) => void) => () => void };',
				'export const externalUrlStore: ReadableLike<{ href: string; html: string }> = {',
				'\tsubscribe(run) {',
				'\t\trun({ href: window.location.hash.slice(1), html: "<b>notice</b>" });',
				'\t\treturn () => {};',
				'\t}',
				'};',
				'export function normalizeUrl(raw: string): string {',
				'\treturn raw.trim();',
				'}'
			].join('\n'),
			'utf8'
		);

		writeFileSync(
			join(srcDir, 'lib/components/ChildSink.svelte'),
			`
<script module lang="ts">
	export const CHILD_KIND = 'sink';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ReadableLike } from '../store-fixture.ts';

	let {
		targetUrl,
		rawHtml,
		propStore,
		row
	}: {
		targetUrl: string;
		rawHtml: string;
		propStore: ReadableLike<string>;
		row?: Snippet<[{ label: string }]>;
	} = $props();

	const localStore: ReadableLike<string> = {
		subscribe(run) {
			run(targetUrl);
			return () => {};
		}
	};

	export function navigateTo(nextUrl: string): void {
		window.location.assign(nextUrl);
	}
</script>

<a href={targetUrl}>{@html rawHtml}</a>
<a href={$propStore}>{$localStore}</a>
{#if row}
	{@render row({ label: CHILD_KIND })}
{/if}
`,
			'utf8'
		);

		writeFileSync(
			join(srcDir, 'lib/components/GenericList.svelte'),
			`
<script lang="ts" generics="T extends { id: string; href: string }, Extra = number">
	type Props = {
		items: ArrayLike<T>;
		extra?: Extra;
	};
	let { items, extra }: Props = $props();

	export function countItems(): number {
		return items.length;
	}
</script>

{#each items as entry: T, index}
	{@const resolvedHref =
		entry.href // trailing comment inside const tag
	}
	{@const badgeText = (String(extra ?? index))}
	<a href={resolvedHref} data-badge={badgeText}>{entry.id}</a>
{/each}
`,
			'utf8'
		);

		writeFileSync(
			join(srcDir, 'routes/+page.svelte'),
			`
<script lang="ts">
	import '../app.css';
	import { externalUrlStore, normalizeUrl, type ReadableLike } from '$lib/store-fixture.ts';
	import ChildSink, { CHILD_KIND } from '$lib/components/ChildSink.svelte';
	import type ChildSinkInstance from '$lib/components/ChildSink.svelte';
	import GenericList from '../lib/components/GenericList.svelte';

	let childRef = $state<ChildSinkInstance>();
	let listRef = $state<GenericList<{ id: string; href: string }>>();
	let maybeConfig = $state<{ endpoint: string } | null>({ endpoint: 'https://example.com/hook' });

	const query = new URLSearchParams(window.location.search);
	const untrustedUrl = normalizeUrl(query.get('url') ?? $externalUrlStore.href);
	const propStore: ReadableLike<string> = {
		subscribe(run) {
			run(untrustedUrl);
			return () => {};
		}
	};
	const arrayLikeItems: ArrayLike<{ id: string; href: string }> = {
		length: 1,
		0: { id: CHILD_KIND, href: untrustedUrl }
	};

	function triggerChildRedirect() {
		childRef?.navigateTo(untrustedUrl);
		void listRef?.countItems();
	}
</script>

{#if maybeConfig}
	<ChildSink
		bind:this={childRef}
		targetUrl={untrustedUrl}
		rawHtml={$externalUrlStore.html}
		{propStore}
	>
		{#snippet row(item)}
			<a href={maybeConfig.endpoint}>{item.label}</a>
		{/snippet}
	</ChildSink>
{/if}

<GenericList bind:this={listRef} items={arrayLikeItems} extra={1} />
<button type="button" onclick={triggerChildRedirect}>Go</button>

<svg viewBox="0 0 10 10">
	<use href={untrustedUrl} xlink:href={untrustedUrl} />
	<image href={untrustedUrl} xlink:href={untrustedUrl} />
	<feImage href={untrustedUrl} />
	<animate href={untrustedUrl} />
	<mpath href={untrustedUrl} />
	<set href={untrustedUrl} />
</svg>
`,
			'utf8'
		);

		const { outputFiles } = projectSvelteDirectory({
			rootDir: fixtureRoot,
			srcDir: 'src',
			outDir: 'codeql-svelte'
		});
		assert.equal(outputFiles.length, 3);
		assertZeroProgramDiagnostics(outputFiles);

		const childTs = readFileSync(join(outDir, 'src/lib/components/ChildSink.svelte.ts'), 'utf8');
		const propDeclIdx = childTs.indexOf('= __svelte_input_props;');
		const propStoreSubIdx = childTs.indexOf('let $propStore = __svelte_store_get(propStore);');
		const localDeclIdx = childTs.indexOf('const localStore:');
		const localStoreSubIdx = childTs.indexOf('let $localStore = __svelte_store_get(localStore);');
		assert.ok(
			propStoreSubIdx > propDeclIdx && propDeclIdx !== -1,
			'Expected $propStore binding to be emitted after $props() declaration to avoid TDZ'
		);
		assert.ok(
			localStoreSubIdx > localDeclIdx && localDeclIdx !== -1,
			'Expected $localStore binding to be emitted after localStore declaration to avoid TDZ'
		);

		const genericTs = readFileSync(
			join(outDir, 'src/lib/components/GenericList.svelte.ts'),
			'utf8'
		);
		assert.match(
			genericTs,
			/function __svelteComponent<T extends \{ id: string; href: string \}, Extra = number>\(/
		);
		assert.match(genericTs, /for \(const __svelte_item_\d+ of __svelte_each\(\(items\)\)\)/);
		assert.match(genericTs, /const entry: T = __svelte_item_\d+;/);
		assert.match(genericTs, /\/\/ trailing comment inside const tag\n\s*;/);

		const pageTs = readFileSync(join(outDir, 'src/routes/+page.svelte.ts'), 'utf8');
		assert.doesNotMatch(pageTs, /app\.css/);
		assert.match(pageTs, /let \$externalUrlStore = __svelte_store_get\(externalUrlStore\);/);
		assert.match(pageTs, /childRef = ChildSink\(\{/);
		assert.match(pageTs, /listRef = GenericList\(\{/);

		const pageSf = parseValidTypeScript(pageTs, '+page.svelte.ts');
		const svgSetAttrCalls = collectAstNodes(pageSf, ts.isCallExpression).filter(
			(call) =>
				ts.isPropertyAccessExpression(call.expression) &&
				call.expression.name.text === 'setAttribute' &&
				(call.arguments[0]?.getText(pageSf) === '"href"' ||
					call.arguments[0]?.getText(pageSf) === '"xlink:href"')
		);
		assert.equal(
			svgSetAttrCalls.length,
			8,
			'Expected 8 uncoerced SVG href/xlink:href setAttribute calls across use, image, feImage, animate, mpath, and set'
		);
		for (const call of svgSetAttrCalls) {
			const argText = call.arguments[1]?.getText(pageSf) ?? '';
			assert.doesNotMatch(
				argText,
				/^String\(/,
				`Expected SVG sink setAttribute value to avoid String(...) coercion, got: ${argText}`
			);
			assert.match(argText, /\(untrustedUrl\) as string/);
		}
	} finally {
		rmSync(fixtureRoot, { recursive: true, force: true });
	}
});

test('AwaitBlock, SvelteElement literal tag, interpolated attributes, and CLI argument parser handle edge cases', () => {
	const edgeCaseSource = `
<script lang="ts">
	let promise = Promise.resolve('https://example.com/callback');
	let query = 'token // trailing line comment';
</script>

{#await promise}
	<p>Pending</p>
{:then resolvedUrl}
	<a href="/redirect?target={resolvedUrl}&q={query}">Follow</a>
	<svelte:element this="section" data-url={resolvedUrl}>Body</svelte:element>
{:catch failure}
	<p>{String(failure)}</p>
{/await}
`;

	const projected = projectSvelteSource(edgeCaseSource, { filename: 'src/probes/EdgeCase.svelte' });
	const sf = parseValidTypeScript(projected, 'EdgeCase.svelte.ts');
	const calls = collectAstNodes(sf, ts.isCallExpression);
	assert.ok(
		calls.some(
			(call) =>
				call.expression.getText(sf) === 'document.createElement' &&
				call.arguments[0]?.getText(sf) === '"section"'
		),
		'Expected <svelte:element this="section"> to quote static literal tag name'
	);
	assert.match(projected, /\.then\(\(resolvedUrl\) => \{/);
	assert.match(projected, /\.catch\(\(failure\) => \{/);

	assert.deepEqual(
		parseCliArgs(['--root', '/tmp/a', '--src-dir=custom-src', '--out-dir', '/tmp/out']),
		{
			rootDir: '/tmp/a',
			srcDir: 'custom-src',
			outDir: '/tmp/out'
		}
	);
	assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown argument/);
});

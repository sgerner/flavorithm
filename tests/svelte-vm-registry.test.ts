import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import {
	PAGE_MODULE_SPECIFIERS,
	clearSvelteCompileCache,
	compileSvelteClient,
	compileSvelteClientScript,
	compileSvelteServer,
	createPageModulePreset,
	createStrictRequire,
	createSvelteRuntimeShims,
	evaluateCommonJsModule,
	getSvelteCompileCacheSize,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

function extractRuntimeImportsFromSvelte(
	svelteSource: string,
	filename = 'Component.svelte'
): string[] {
	const ast = parse(svelteSource, { filename, modern: true });
	const scriptBlocks: string[] = [];
	for (const scriptNode of [ast.module, ast.instance]) {
		if (!scriptNode) continue;
		const range = scriptNode.content as { start?: number; end?: number };
		if (typeof range.start === 'number' && typeof range.end === 'number') {
			scriptBlocks.push(svelteSource.slice(range.start, range.end));
		}
	}
	const specifiers = new Set<string>();
	for (const block of scriptBlocks) {
		const sf = ts.createSourceFile('component.ts', block, ts.ScriptTarget.ES2022, true);
		const visit = (node: ts.Node): void => {
			if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
				const clause = node.importClause;
				if (!clause) {
					specifiers.add(node.moduleSpecifier.text);
				} else if (clause.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
					const hasDefault = Boolean(clause.name);
					let hasValueNamedBinding = false;
					if (clause.namedBindings) {
						if (ts.isNamespaceImport(clause.namedBindings)) {
							hasValueNamedBinding = true;
						} else if (ts.isNamedImports(clause.namedBindings)) {
							hasValueNamedBinding = clause.namedBindings.elements.some((el) => !el.isTypeOnly);
						}
					}
					if (hasDefault || hasValueNamedBinding) {
						specifiers.add(node.moduleSpecifier.text);
					}
				}
			} else if (
				ts.isCallExpression(node) &&
				node.expression.kind === ts.SyntaxKind.ImportKeyword &&
				node.arguments.length === 1 &&
				ts.isStringLiteral(node.arguments[0])
			) {
				specifiers.add(node.arguments[0].text);
			}
			ts.forEachChild(node, visit);
		};
		visit(sf);
	}
	return Array.from(specifiers).sort();
}

test('createPageModulePreset matches src/routes/+page.svelte runtime imports without stale entries', () => {
	const pageSource = readRepoFile('src/routes/+page.svelte');
	const actualRuntimeImports = extractRuntimeImportsFromSvelte(
		pageSource,
		'src/routes/+page.svelte'
	);
	const preset = createPageModulePreset();
	const presetKeys = Object.keys(preset).sort();

	assert.deepEqual(
		extractRuntimeImportsFromSvelte(
			`<!-- <script>import '#lib/commented-out.ts';</script> -->
<script module lang="ts">
	import type { Recipe } from '#lib/types.ts';
	import { emptyImportSession } from '#lib/import-session.ts';
</script>
<script lang="ts">
	import { type User, defaultKitchen } from '#lib/data.ts';
	type LazyComp = (typeof import('#lib/components/TypeOnlyLazy.svelte'))['default'];
	const loadLazy = () => import('#lib/components/LazyModal.svelte');
</script>
<p>{emptyImportSession.mode}</p>`,
			'SampleImports.svelte'
		),
		['#lib/components/LazyModal.svelte', '#lib/data.ts', '#lib/import-session.ts']
	);

	assert.equal(
		'#lib/state-schema.ts' in preset,
		false,
		'createPageModulePreset must not retain stale #lib/state-schema.ts entry'
	);
	assert.deepEqual(
		[...PAGE_MODULE_SPECIFIERS].sort(),
		actualRuntimeImports,
		'PAGE_MODULE_SPECIFIERS must match src/routes/+page.svelte runtime imports 1-to-1'
	);
	assert.deepEqual(
		presetKeys,
		actualRuntimeImports,
		'createPageModulePreset() keys must match src/routes/+page.svelte runtime imports 1-to-1'
	);

	// Overrides merge cleanly without mutating defaults
	const customSentinel = { custom: true };
	const withOverrides = createPageModulePreset({
		'#lib/focus.ts': customSentinel,
		'#lib/extra-test-dep.ts': customSentinel
	});
	assert.equal(withOverrides['#lib/focus.ts'], customSentinel);
	assert.equal(withOverrides['#lib/extra-test-dep.ts'], customSentinel);
	assert.notEqual(createPageModulePreset()['#lib/focus.ts'], customSentinel);
});

test('Svelte VM registry caches server, client, and client-script bundles and rejects compiler warnings', () => {
	clearSvelteCompileCache();
	assert.equal(getSvelteCompileCacheSize(), 0);

	const sampleComponent = `<script lang="ts">
	let { label = 'Ready' }: { label?: string } = $props();
</script>
<button type="button">{label}</button>`;

	const serverFirst = compileSvelteServer(sampleComponent, 'SampleCache.svelte');
	assert.equal(getSvelteCompileCacheSize(), 1);
	const serverSecond = compileSvelteServer(sampleComponent, 'SampleCache.svelte');
	assert.equal(getSvelteCompileCacheSize(), 1, 'repeat server compile reuses cached bundle');
	assert.equal(serverSecond, serverFirst);

	const clientFirst = compileSvelteClient(sampleComponent, 'SampleCache.svelte');
	assert.equal(getSvelteCompileCacheSize(), 2, 'client compile caches separately from server');
	assert.equal(compileSvelteClient(sampleComponent, 'SampleCache.svelte'), clientFirst);
	assert.equal(getSvelteCompileCacheSize(), 2);

	const scriptFirst = compileSvelteClientScript(sampleComponent, 'SampleCache.svelte');
	assert.equal(
		getSvelteCompileCacheSize(),
		3,
		'client-script compile caches separately from full client compile'
	);
	assert.equal(compileSvelteClientScript(sampleComponent, 'SampleCache.svelte'), scriptFirst);
	assert.equal(getSvelteCompileCacheSize(), 3);

	const ServerComp = loadSvelteServerComponent(serverFirst);
	const rendered = render(ServerComp, { props: { label: 'Cached button' } });
	assert.match(rendered.body, /Cached button/);

	// Compiler warning gate fails deterministically
	const warningSource = `<script lang="ts">
	let { src = '/dish.jpg' }: { src?: string } = $props();
</script>
<img {src} />`;
	assert.throws(
		() => compileSvelteServer(warningSource, 'WarningFixture.svelte'),
		/expected 0 Svelte compiler warnings in WarningFixture\.svelte/
	);
});

test('createStrictRequire and evaluateCommonJsModule fail deterministically on unallowlisted imports', () => {
	const strictRequire = createStrictRequire(
		{
			...createSvelteRuntimeShims('server'),
			'#lib/allowed.ts': { ok: true }
		},
		'SampleComponent.svelte'
	);

	assert.deepEqual(strictRequire('#lib/allowed.ts'), { ok: true });
	assert.ok(strictRequire('svelte/internal/init-operations'));
	assert.ok(strictRequire('svelte/internal/server'));
	assert.ok(strictRequire('svelte/internal/client'));
	assert.ok(strictRequire('svelte/internal/disclose-version'));

	assert.throws(
		() => strictRequire('#lib/unmapped-helper.ts'),
		/Unallowlisted VM import "#lib\/unmapped-helper\.ts" in SampleComponent\.svelte/
	);
	assert.throws(
		() => strictRequire('#lib/components/UnmappedChild.svelte'),
		/Unallowlisted VM import "#lib\/components\/UnmappedChild\.svelte" in SampleComponent\.svelte/
	);
	assert.throws(
		() => strictRequire('./RelativeChild.svelte'),
		/Unallowlisted VM import "\.\/RelativeChild\.svelte" in SampleComponent\.svelte/
	);

	// Component execution fails immediately when importing an unallowlisted #lib/* dependency
	const unmappedComponent = `<script lang="ts">
	import { missingHelper } from '#lib/missing-helper.ts';
	const value = missingHelper();
</script>
<p>{value}</p>`;
	const compiledJs = compileSvelteServer(unmappedComponent, 'UnmappedImport.svelte');
	assert.throws(
		() => evaluateCommonJsModule(compiledJs, { mode: 'server', label: 'UnmappedImport.svelte' }),
		/Unallowlisted VM import "#lib\/missing-helper\.ts" in UnmappedImport\.svelte/
	);
});

test('injectScriptHook and makeMemoryStorage support reactive client hooks and enumerable Storage semantics', () => {
	const raw = `<script module lang="ts">
	export const VERSION = 1;
</script>
<script lang="ts">
	let count = $state(2);
	function increment() {
		count += 1;
	}
</script>
<p>{count}</p>`;

	const hooked = injectScriptHook(
		raw,
		`(globalThis as any).__capture?.({ get count() { return count; }, increment });`,
		'CounterHook.svelte'
	);
	const js = compileSvelteClientScript(hooked, 'CounterHook.svelte');

	let api: { readonly count: number; increment: () => void } | undefined;
	const mod = evaluateCommonJsModule<{
		default: (anchor: unknown, props?: unknown) => void;
		VERSION: number;
	}>(js, {
		mode: 'client-script',
		globals: {
			__capture: (captured: { readonly count: number; increment: () => void }) => {
				api = captured;
			}
		}
	});
	assert.equal(mod.VERSION, 1);

	const ClientComp = loadSvelteClientComponent(js, {
		globals: {
			__capture: (captured: { readonly count: number; increment: () => void }) => {
				api = captured;
			}
		}
	});

	const dispose = svelteClient.effect_root(() => {
		ClientComp(null, {});
	});
	try {
		assert.ok(api);
		assert.equal(api.count, 2);
		api.increment();
		svelteClient.flush();
		assert.equal(api.count, 3);
	} finally {
		dispose();
	}

	const storage = makeMemoryStorage({ alpha: '1' });
	assert.equal(storage.length, 1);
	assert.equal(storage.getItem('alpha'), '1');
	assert.equal(storage.alpha, '1');
	storage.setItem('beta', '2');
	assert.deepEqual(Object.keys(storage), ['alpha', 'beta']);
	assert.equal(storage.key(1), 'beta');
	assert.equal(storage.valuesMap.get('beta'), '2');
	storage.removeItem('alpha');
	assert.deepEqual(Object.keys(storage), ['beta']);
	storage.clear();
	assert.equal(storage.length, 0);
});

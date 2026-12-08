import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Warning } from 'svelte/compiler';
import { resolveConfig, type Plugin } from 'vite';
import { DEFAULT_TEST_GLOB } from '../scripts/run-tests.mjs';

const currentFile = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(currentFile), '..');
const packageJsonPath = resolve(repoRoot, 'package.json');
const viteConfigPath = resolve(repoRoot, 'vite.config.ts');

type SvelteOnWarn = (warning: Warning, defaultHandler: (warning: Warning) => void) => void;

type SvelteConfigPlugin = Plugin & {
	api?: {
		options?: {
			onwarn?: SvelteOnWarn;
		};
	};
};

type BundlerWarning = {
	code?: string;
	id?: string;
	loc?: { file?: string; line: number; column: number };
	message: string;
};

type BundlerOnWarn = (
	warning: BundlerWarning,
	defaultHandler: (warning: BundlerWarning | string | (() => BundlerWarning | string)) => void
) => void;

type BuildWithRolldown = {
	rolldownOptions?: {
		onwarn?: BundlerOnWarn;
	};
};

async function resolveSvelteOnWarn(command: 'build' | 'serve'): Promise<SvelteOnWarn> {
	const resolved = await resolveConfig(
		{
			root: repoRoot,
			configFile: viteConfigPath,
			logLevel: 'silent'
		},
		command
	);
	const plugin = resolved.plugins.find(
		(candidate): candidate is SvelteConfigPlugin => candidate.name === 'vite-plugin-svelte:config'
	);
	assert.ok(plugin, 'Expected vite-plugin-svelte:config in resolved Vite plugins');
	const onwarn = plugin.api?.options?.onwarn;
	assert.equal(typeof onwarn, 'function', 'Expected sveltekit() to configure an onwarn handler');
	return onwarn;
}

async function resolveBundlerOnWarns(
	command: 'build' | 'serve'
): Promise<Array<{ label: string; onwarn: BundlerOnWarn }>> {
	const resolved = await resolveConfig(
		{
			root: repoRoot,
			configFile: viteConfigPath,
			logLevel: 'silent'
		},
		command
	);
	const entries: Array<{ label: string; build: BuildWithRolldown | undefined }> = [
		{ label: 'build', build: resolved.build as BuildWithRolldown },
		...Object.entries(resolved.environments ?? {}).map(([name, env]) => ({
			label: `environments.${name}`,
			build: env.build as BuildWithRolldown
		}))
	];

	return entries.map(({ label, build }) => {
		const onwarn = build?.rolldownOptions?.onwarn;
		assert.equal(
			typeof onwarn,
			'function',
			`Expected ${label}.rolldownOptions.onwarn to be configured`
		);
		return { label, onwarn: onwarn as BundlerOnWarn };
	});
}

function makeBundlerWarning(overrides: Partial<BundlerWarning> = {}): BundlerWarning {
	return {
		code: 'INEFFECTIVE_DYNAMIC_IMPORT',
		id: resolve(repoRoot, 'src/lib/voice-capture.ts'),
		message:
			'src/lib/voice-capture.ts is dynamically imported by src/routes/+page.svelte but also statically imported, dynamic import will not move module into another chunk.',
		...overrides
	};
}

function makeWarning(overrides: Partial<Warning> = {}): Warning {
	return {
		code: 'a11y_click_events_have_key_events',
		message:
			'Visible, non-interactive elements with a click event must be accompanied by a keyboard event handler',
		filename: 'src/routes/+page.svelte',
		start: {
			line: 42,
			column: 8,
			character: 1024
		},
		end: {
			line: 42,
			column: 35,
			character: 1051
		},
		...overrides
	};
}

test('package.json fails svelte-check on warnings and runs svelte-warning-gates tests', () => {
	const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
		scripts?: Record<string, string>;
	};
	const checkScript = pkg.scripts?.check ?? '';
	const testScript = pkg.scripts?.test ?? '';

	assert.match(
		checkScript,
		/\bsvelte-check\s+--tsconfig\s+\.\/tsconfig\.json\s+--fail-on-warnings\b/
	);
	assert.equal(testScript, 'node scripts/run-tests.mjs');

	const matchedTests = globSync(DEFAULT_TEST_GLOB, { cwd: repoRoot }).map((entry) =>
		entry.replaceAll('\\', '/')
	);
	assert.ok(
		matchedTests.includes('tests/svelte-warning-gates.test.ts'),
		`Expected ${DEFAULT_TEST_GLOB} to include tests/svelte-warning-gates.test.ts`
	);
});

test('vite build onwarn delegates to defaultHandler and throws on application Svelte warnings', async () => {
	const onwarn = await resolveSvelteOnWarn('build');
	const delegated: Warning[] = [];
	const appWarning = makeWarning();

	assert.throws(
		() => {
			onwarn(appWarning, (warning) => {
				delegated.push(warning);
			});
		},
		(error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /src\/routes\/\+page\.svelte/);
			assert.match(error.message, /:42:8\b/);
			assert.match(error.message, /\ba11y_click_events_have_key_events\b/);
			assert.match(error.message, /accompanied by a keyboard event handler/);
			return true;
		}
	);
	assert.deepEqual(delegated, [appWarning]);

	const locationlessDelegated: Warning[] = [];
	const locationlessWarning = makeWarning({
		filename: undefined,
		start: undefined,
		end: undefined
	});
	assert.throws(
		() => {
			onwarn(locationlessWarning, (warning) => {
				locationlessDelegated.push(warning);
			});
		},
		(error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /<unknown>/);
			assert.match(error.message, /\ba11y_click_events_have_key_events\b/);
			return true;
		}
	);
	assert.deepEqual(locationlessDelegated, [locationlessWarning]);
});

test('vite onwarn delegates node_modules build warnings and serve warnings without throwing', async () => {
	const buildOnWarn = await resolveSvelteOnWarn('build');
	const buildDelegated: Warning[] = [];
	const thirdPartyWarning = makeWarning({
		filename: 'node_modules/@lucide/svelte/dist/icons/check.svelte'
	});

	buildOnWarn(thirdPartyWarning, (warning) => {
		buildDelegated.push(warning);
	});
	assert.deepEqual(buildDelegated, [thirdPartyWarning]);

	const serveOnWarn = await resolveSvelteOnWarn('serve');
	const serveDelegated: Warning[] = [];
	const appWarning = makeWarning();

	serveOnWarn(appWarning, (warning) => {
		serveDelegated.push(warning);
	});
	assert.deepEqual(serveDelegated, [appWarning]);
});

test('vite build rolldownOptions.onwarn delegates and throws on application bundler warnings across all environments', async () => {
	const handlers = await resolveBundlerOnWarns('build');
	const labels = handlers.map((entry) => entry.label);
	assert.ok(labels.includes('build'), 'Expected top-level build rolldownOptions.onwarn');
	assert.ok(labels.includes('environments.client'), 'Expected client rolldownOptions.onwarn');
	assert.ok(labels.includes('environments.ssr'), 'Expected ssr rolldownOptions.onwarn');
	assert.ok(
		labels.includes('environments.serviceWorker'),
		'Expected serviceWorker rolldownOptions.onwarn'
	);

	for (const { label, onwarn } of handlers) {
		const delegated: unknown[] = [];
		const appWarning = makeBundlerWarning({
			loc: { file: resolve(repoRoot, 'src/routes/+page.svelte'), line: 12, column: 4 }
		});
		assert.throws(
			() => {
				onwarn(appWarning, (warning) => {
					delegated.push(warning);
				});
			},
			(error: unknown) => {
				assert.ok(error instanceof Error, `Expected Error from ${label}`);
				assert.match(error.message, /voice-capture\.ts/);
				assert.match(error.message, /:12:4\b/);
				assert.match(error.message, /\bINEFFECTIVE_DYNAMIC_IMPORT\b/);
				assert.match(error.message, /dynamic import will not move module/);
				return true;
			}
		);
		assert.deepEqual(delegated, [appWarning], `Expected ${label} to delegate before throwing`);

		const locationlessDelegated: unknown[] = [];
		const locationlessWarning = makeBundlerWarning({
			id: undefined,
			loc: undefined
		});
		assert.throws(
			() => {
				onwarn(locationlessWarning, (warning) => {
					locationlessDelegated.push(warning);
				});
			},
			(error: unknown) => {
				assert.ok(error instanceof Error, `Expected Error from ${label} for locationless warning`);
				assert.match(error.message, /<unknown>/);
				assert.match(error.message, /\bINEFFECTIVE_DYNAMIC_IMPORT\b/);
				return true;
			}
		);
		assert.deepEqual(locationlessDelegated, [locationlessWarning]);
	}
});

test('vite rolldownOptions.onwarn preserves SvelteKit IMPORT_IS_UNDEFINED filter and allows node_modules and serve warnings', async () => {
	const buildHandlers = await resolveBundlerOnWarns('build');
	const generatedAppId = resolve(repoRoot, '.svelte-kit/generated/build/client-optimized/app.js');

	for (const { label, onwarn } of buildHandlers) {
		const suppressedDelegated: unknown[] = [];
		const svelteKitWarning = makeBundlerWarning({
			code: 'IMPORT_IS_UNDEFINED',
			id: generatedAppId,
			message: '"handleError" is not exported by "src/hooks.client.ts"'
		});
		onwarn(svelteKitWarning, (warning) => {
			suppressedDelegated.push(warning);
		});
		assert.deepEqual(
			suppressedDelegated,
			[],
			`Expected ${label} to preserve SvelteKit IMPORT_IS_UNDEFINED suppression`
		);

		const thirdPartyDelegated: unknown[] = [];
		const thirdPartyWarning = makeBundlerWarning({
			id: resolve(repoRoot, 'node_modules/some-dep/index.js'),
			code: 'EVAL',
			message: 'Use of eval in third-party package'
		});
		onwarn(thirdPartyWarning, (warning) => {
			thirdPartyDelegated.push(warning);
		});
		assert.deepEqual(
			thirdPartyDelegated,
			[thirdPartyWarning],
			`Expected ${label} to delegate node_modules warning without throwing`
		);
	}

	const serveHandlers = await resolveBundlerOnWarns('serve');
	for (const { label, onwarn } of serveHandlers) {
		const serveDelegated: unknown[] = [];
		const appWarning = makeBundlerWarning();
		onwarn(appWarning, (warning) => {
			serveDelegated.push(warning);
		});
		assert.deepEqual(
			serveDelegated,
			[appWarning],
			`Expected ${label} in serve mode to delegate without throwing`
		);
	}
});

test('vite build rolldownOptions.onwarn delegates locationless PLUGIN_TIMINGS warnings without throwing', async () => {
	const handlers = await resolveBundlerOnWarns('build');
	for (const { label, onwarn } of handlers) {
		const delegated: unknown[] = [];
		const warning = makeBundlerWarning({
			code: 'PLUGIN_TIMINGS',
			id: undefined,
			loc: undefined,
			message: 'Plugin timing information'
		});
		assert.doesNotThrow(() => {
			onwarn(warning, (nextWarning) => {
				delegated.push(nextWarning);
			});
		}, `${label} should ignore PLUGIN_TIMINGS warnings`);
		assert.deepEqual(delegated, [warning], `Expected ${label} to delegate PLUGIN_TIMINGS warning`);
	}
});

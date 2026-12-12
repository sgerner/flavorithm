import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
	buildNodeTestArgs,
	DEFAULT_TEST_CONCURRENCY,
	DEFAULT_TEST_GLOB,
	DEFAULT_TEST_TIMEOUT_MS,
	MAX_DEFAULT_TEST_CONCURRENCY,
	resolveDefaultTestConcurrency
} from '../../scripts/run-tests.mjs';
import {
	discoverTimezoneTestFiles,
	EXCLUDED_TEST_FILES,
	hasDirectLocalDateUsage,
	NON_UTC_TIMEZONES,
	runTimezoneTests
} from '../../scripts/run-timezone-tests.mjs';

const runnerScriptPath = resolve('scripts/run-tests.mjs');
const timezoneRunnerScriptPath = resolve('scripts/run-timezone-tests.mjs');
const defaultConcurrencyFlag = `--test-concurrency=${DEFAULT_TEST_CONCURRENCY}`;

/**
 * @param {(dir: string) => void} fn
 */
function withTempFixtureDir(fn: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), 'flavorithm-run-tests-'));
	try {
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('buildNodeTestArgs defaults to recursive test discovery, bounded concurrency, and 30s timeout without force-exit', () => {
	assert.equal(DEFAULT_TEST_TIMEOUT_MS, 30_000);
	assert.equal(DEFAULT_TEST_GLOB, 'tests/**/*.test.ts');
	assert.equal(MAX_DEFAULT_TEST_CONCURRENCY, 4);
	assert.equal(DEFAULT_TEST_CONCURRENCY, resolveDefaultTestConcurrency());
	assert.deepEqual(buildNodeTestArgs(), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'tests/**/*.test.ts'
	]);
	assert.deepEqual(buildNodeTestArgs([]), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'tests/**/*.test.ts'
	]);
	assert.equal(buildNodeTestArgs(['--watch']).includes('--test-force-exit'), false);
});

test('resolveDefaultTestConcurrency clamps worker counts across CPU configurations', () => {
	assert.equal(resolveDefaultTestConcurrency(Number.NaN), 1);
	assert.equal(resolveDefaultTestConcurrency(0), 1);
	assert.equal(resolveDefaultTestConcurrency(-4), 1);
	assert.equal(resolveDefaultTestConcurrency(1), 1);
	assert.equal(resolveDefaultTestConcurrency(2), 1);
	assert.equal(resolveDefaultTestConcurrency(3), 2);
	assert.equal(resolveDefaultTestConcurrency(4), 3);
	assert.equal(resolveDefaultTestConcurrency(5), 4);
	assert.equal(resolveDefaultTestConcurrency(8), 4);
	assert.equal(resolveDefaultTestConcurrency(16), 4);
});

test('buildNodeTestArgs honors relative and absolute target file paths without appending default glob', () => {
	const relativeTarget = 'tests/runner/run-tests.test.ts';
	const absoluteTarget = resolve(relativeTarget);

	assert.deepEqual(buildNodeTestArgs([relativeTarget]), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		relativeTarget
	]);
	assert.deepEqual(buildNodeTestArgs([absoluteTarget]), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		absoluteTarget
	]);
	assert.deepEqual(buildNodeTestArgs(['--', relativeTarget]), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--',
		relativeTarget
	]);
});

test('buildNodeTestArgs preserves recursive discovery across equals and space-separated CLI flags', () => {
	assert.deepEqual(buildNodeTestArgs(['--test-name-pattern=readiness']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--test-name-pattern=readiness',
		'tests/**/*.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--test-name-pattern', 'readiness']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--test-name-pattern',
		'readiness',
		'tests/**/*.test.ts'
	]);

	assert.deepEqual(
		buildNodeTestArgs([
			'--test-reporter',
			'tap',
			'--import',
			'./preload.mjs',
			'-C',
			'development',
			'-r',
			'./setup.cjs'
		]),
		[
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'--test-reporter',
			'tap',
			'--import',
			'./preload.mjs',
			'-C',
			'development',
			'-r',
			'./setup.cjs',
			'tests/**/*.test.ts'
		]
	);

	assert.deepEqual(
		buildNodeTestArgs(['--test-name-pattern', 'specific check', 'tests/readiness.test.ts']),
		[
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'--test-name-pattern',
			'specific check',
			'tests/readiness.test.ts'
		]
	);
});

test('buildNodeTestArgs respects explicit --test-timeout and --test-concurrency overrides', () => {
	assert.deepEqual(buildNodeTestArgs(['--test-timeout=5000']), [
		'--test',
		defaultConcurrencyFlag,
		'--test-timeout=5000',
		'tests/**/*.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--test-timeout', '5000']), [
		'--test',
		defaultConcurrencyFlag,
		'--test-timeout',
		'5000',
		'tests/**/*.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--test-timeout', '250', 'tests/domain.test.ts']), [
		'--test',
		defaultConcurrencyFlag,
		'--test-timeout',
		'250',
		'tests/domain.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--test-concurrency=2']), [
		'--test',
		'--test-timeout=30000',
		'--test-concurrency=2',
		'tests/**/*.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--test-concurrency', '6', 'tests/domain.test.ts']), [
		'--test',
		'--test-timeout=30000',
		'--test-concurrency',
		'6',
		'tests/domain.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['tests/domain.test.ts', '--test-concurrency=2']), [
		'--test',
		'--test-timeout=30000',
		'--test-concurrency=2',
		'tests/domain.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['tests/domain.test.ts', '--test-concurrency', '6']), [
		'--test',
		'--test-timeout=30000',
		'--test-concurrency',
		'6',
		'tests/domain.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--', '--test-concurrency=2']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--',
		'--test-concurrency=2'
	]);

	assert.deepEqual(buildNodeTestArgs(['tests/domain.test.ts', '--test-timeout=250']), [
		'--test',
		defaultConcurrencyFlag,
		'--test-timeout=250',
		'tests/domain.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['tests/domain.test.ts', '--test-timeout', '250']), [
		'--test',
		defaultConcurrencyFlag,
		'--test-timeout',
		'250',
		'tests/domain.test.ts'
	]);
});

test('buildNodeTestArgs hoists trailing CLI flags ahead of targets and preserves -- passthrough', () => {
	assert.deepEqual(
		buildNodeTestArgs([
			'tests/readiness.test.ts',
			'--test-name-pattern',
			'specific check',
			'--test-reporter=tap',
			'--watch'
		]),
		[
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'--test-name-pattern',
			'specific check',
			'--test-reporter=tap',
			'--watch',
			'tests/readiness.test.ts'
		]
	);

	assert.deepEqual(buildNodeTestArgs(['--', '--test-timeout=250']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--',
		'--test-timeout=250'
	]);

	assert.deepEqual(
		buildNodeTestArgs(['tests/domain.test.ts', '--test-reporter=tap', '--', '--test-timeout=250']),
		[
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'--test-reporter=tap',
			'--',
			'tests/domain.test.ts',
			'--test-timeout=250'
		]
	);

	assert.deepEqual(buildNodeTestArgs(['--']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--',
		'tests/**/*.test.ts'
	]);
});

test('buildNodeTestArgs expands directory targets and preserves files, globs, stdin, and missing paths', () => {
	withTempFixtureDir((dir) => {
		const nestedDir = join(dir, 'tests', 'nested');
		mkdirSync(nestedDir, { recursive: true });
		writeFileSync(join(nestedDir, 'sample.test.ts'), '');

		assert.deepEqual(buildNodeTestArgs(['tests/nested'], { cwd: dir }), [
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'tests/nested/**/*.test.ts'
		]);

		assert.deepEqual(buildNodeTestArgs(['tests/nested/'], { cwd: dir }), [
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'tests/nested/**/*.test.ts'
		]);

		assert.deepEqual(buildNodeTestArgs(['tests/nested///'], { cwd: dir }), [
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'tests/nested/**/*.test.ts'
		]);

		assert.deepEqual(buildNodeTestArgs([nestedDir], { cwd: dir }), [
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			`${nestedDir}/**/*.test.ts`
		]);

		assert.deepEqual(
			buildNodeTestArgs(['tests/nested/', '--test-name-pattern', 'nested beta'], { cwd: dir }),
			[
				'--test',
				'--test-timeout=30000',
				defaultConcurrencyFlag,
				'--test-name-pattern',
				'nested beta',
				'tests/nested/**/*.test.ts'
			]
		);

		assert.deepEqual(
			buildNodeTestArgs(
				['tests/nested/sample.test.ts', 'tests/**/*.test.ts', 'tests/missing-dir', '-'],
				{ cwd: dir }
			),
			[
				'--test',
				'--test-timeout=30000',
				defaultConcurrencyFlag,
				'tests/nested/sample.test.ts',
				'tests/**/*.test.ts',
				'tests/missing-dir',
				'-'
			]
		);
	});
});

test('buildNodeTestArgs aligns value-taking flags with Node 24 CLI options', () => {
	assert.deepEqual(
		buildNodeTestArgs(['--build-snapshot', './entry.js', '--prof-process', 'isolate.log']),
		[
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			'--build-snapshot',
			'./entry.js',
			'--prof-process',
			'isolate.log',
			'tests/**/*.test.ts'
		]
	);

	assert.deepEqual(buildNodeTestArgs(['tests/domain.test.ts', '--build-snapshot', './entry.js']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--build-snapshot',
		'./entry.js',
		'tests/domain.test.ts'
	]);

	assert.deepEqual(buildNodeTestArgs(['--max-old-space-size=4096']), [
		'--test',
		'--test-timeout=30000',
		defaultConcurrencyFlag,
		'--max-old-space-size=4096',
		'tests/**/*.test.ts'
	]);

	for (const removedFlag of [
		'--max-old-space-size',
		'--test-coverage-statements',
		'--test-tag-filter'
	]) {
		assert.deepEqual(buildNodeTestArgs([removedFlag, 'tests/domain.test.ts']), [
			'--test',
			'--test-timeout=30000',
			defaultConcurrencyFlag,
			removedFlag,
			'tests/domain.test.ts'
		]);
	}
});

test('run-tests.mjs discovers nested suites recursively, skips scripts/, and supports file and pattern filters', () => {
	withTempFixtureDir((dir) => {
		mkdirSync(join(dir, 'tests', 'nested', 'deep'), { recursive: true });
		mkdirSync(join(dir, 'scripts'), { recursive: true });

		writeFileSync(
			join(dir, 'tests', 'top-level.test.ts'),
			`import { appendFileSync } from 'node:fs';
import { test } from 'node:test';
test('top-level alpha test', () => {
	appendFileSync('executed.log', 'top\\n');
});
`
		);

		writeFileSync(
			join(dir, 'tests', 'nested', 'deep', 'nested-suite.test.ts'),
			`import { appendFileSync } from 'node:fs';
import { test } from 'node:test';
test('nested beta test', () => {
	appendFileSync('executed.log', 'nested\\n');
});
`
		);

		writeFileSync(
			join(dir, 'scripts', 'smoke-test.mjs'),
			`import { appendFileSync } from 'node:fs';
appendFileSync('executed.log', 'smoke\\n');
throw new Error('smoke-test.mjs must not be discovered by unit test runner');
`
		);

		const logPath = join(dir, 'executed.log');

		const defaultRun = spawnSync(process.execPath, [runnerScriptPath, '--test-reporter=tap'], {
			cwd: dir,
			encoding: 'utf8'
		});
		assert.equal(defaultRun.status, 0, defaultRun.stderr);
		assert.match(defaultRun.stdout, /# pass 2/);
		const defaultEntries = readFileSync(logPath, 'utf8').trim().split('\n').sort();
		assert.deepEqual(defaultEntries, ['nested', 'top']);

		writeFileSync(logPath, '');
		const relativeRun = spawnSync(
			process.execPath,
			[runnerScriptPath, '--test-reporter=tap', 'tests/nested/deep/nested-suite.test.ts'],
			{ cwd: dir, encoding: 'utf8' }
		);
		assert.equal(relativeRun.status, 0, relativeRun.stderr);
		assert.match(relativeRun.stdout, /# pass 1/);
		assert.deepEqual(readFileSync(logPath, 'utf8').trim().split('\n'), ['nested']);

		writeFileSync(logPath, '');
		const absoluteTarget = join(dir, 'tests', 'top-level.test.ts');
		const absoluteRun = spawnSync(
			process.execPath,
			[runnerScriptPath, '--test-reporter=tap', absoluteTarget],
			{ cwd: dir, encoding: 'utf8' }
		);
		assert.equal(absoluteRun.status, 0, absoluteRun.stderr);
		assert.match(absoluteRun.stdout, /# pass 1/);
		assert.deepEqual(readFileSync(logPath, 'utf8').trim().split('\n'), ['top']);

		writeFileSync(logPath, '');
		const preloadModule = join(dir, 'preload.mjs');
		writeFileSync(
			preloadModule,
			`import { appendFileSync } from 'node:fs';\nappendFileSync('executed.log', 'preload\\n');\n`
		);
		const importRun = spawnSync(
			process.execPath,
			[
				runnerScriptPath,
				'--test-reporter=tap',
				'--import',
				pathToFileURL(preloadModule).href,
				'--test-name-pattern',
				'nested beta'
			],
			{ cwd: dir, encoding: 'utf8' }
		);
		assert.equal(importRun.status, 0, importRun.stderr);
		assert.match(importRun.stdout, /ok 1 - nested beta test/);
		assert.doesNotMatch(importRun.stdout, /top-level alpha test/);
		assert.ok(readFileSync(logPath, 'utf8').includes('preload'));
		assert.ok(readFileSync(logPath, 'utf8').includes('nested'));
		assert.equal(readFileSync(logPath, 'utf8').includes('top'), false);

		writeFileSync(logPath, '');
		const directoryRun = spawnSync(
			process.execPath,
			[runnerScriptPath, 'tests/nested/', '--test-reporter=tap'],
			{ cwd: dir, encoding: 'utf8' }
		);
		assert.equal(directoryRun.status, 0, directoryRun.stderr);
		assert.match(directoryRun.stdout, /# pass 1/);
		assert.deepEqual(readFileSync(logPath, 'utf8').trim().split('\n'), ['nested']);

		writeFileSync(logPath, '');
		const trailingPatternRun = spawnSync(
			process.execPath,
			[runnerScriptPath, 'tests', '--test-reporter=tap', '--test-name-pattern', 'top-level alpha'],
			{ cwd: dir, encoding: 'utf8' }
		);
		assert.equal(trailingPatternRun.status, 0, trailingPatternRun.stderr);
		assert.match(trailingPatternRun.stdout, /ok \d+ - top-level alpha test/);
		assert.doesNotMatch(trailingPatternRun.stdout, /nested beta test/);
		assert.deepEqual(readFileSync(logPath, 'utf8').trim().split('\n'), ['top']);
	});
});

test('run-tests.mjs forwards TZ overrides to child node --test processes', () => {
	withTempFixtureDir((dir) => {
		mkdirSync(join(dir, 'tests'), { recursive: true });
		const tzSuite = join(dir, 'tests', 'tz-check.test.ts');
		writeFileSync(
			tzSuite,
			`import { writeFileSync } from 'node:fs';
import { test } from 'node:test';

test('observes forwarded TZ', () => {
	const resolvedTimeZone = new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone;
	const formattedDate = new Intl.DateTimeFormat('en-US', {
		month: 'short',
		day: 'numeric'
	}).format(Date.parse('2026-11-16T00:30:00.000Z'));
	writeFileSync(
		'tz-result.json',
		JSON.stringify({
			envTz: process.env.TZ ?? null,
			resolvedTimeZone,
			formattedDate
		})
	);
});
`
		);

		const cases = [
			{ tz: 'UTC', expectedDate: 'Nov 16' },
			{ tz: 'Pacific/Honolulu', expectedDate: 'Nov 15' },
			{ tz: 'Asia/Tokyo', expectedDate: 'Nov 16' },
			{ tz: 'Pacific/Kiritimati', expectedDate: 'Nov 16' }
		];

		for (const testCase of cases) {
			const result = spawnSync(
				process.execPath,
				[runnerScriptPath, '--test-reporter=tap', 'tests/tz-check.test.ts'],
				{
					cwd: dir,
					encoding: 'utf8',
					env: { ...process.env, TZ: testCase.tz }
				}
			);
			assert.equal(result.status, 0, result.stderr);
			const observed = JSON.parse(readFileSync(join(dir, 'tz-result.json'), 'utf8')) as {
				envTz: string | null;
				resolvedTimeZone: string;
				formattedDate: string;
			};
			assert.equal(observed.envTz, testCase.tz);
			assert.equal(observed.resolvedTimeZone, testCase.tz);
			assert.equal(observed.formattedDate, testCase.expectedDate);
		}
	});
});

test('run-tests.mjs enforces fast --test-timeout failures and forwards signals cleanly', () => {
	withTempFixtureDir((dir) => {
		const stallingSuite = join(dir, 'stalling.test.ts');
		writeFileSync(
			stallingSuite,
			`import { createServer } from 'node:http';
import { test } from 'node:test';

test('stalls past timeout with unreferenced loopback server', async () => {
	const server = createServer();
	await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
	server.unref();
	await new Promise<void>(() => {});
});
`
		);

		const startedAt = Date.now();
		const timedOutRun = spawnSync(
			process.execPath,
			[runnerScriptPath, '--test-reporter=tap', '--test-timeout=80', stallingSuite],
			{ cwd: dir, encoding: 'utf8', timeout: 5_000 }
		);
		const elapsedMs = Date.now() - startedAt;

		assert.equal(timedOutRun.error, undefined);
		assert.equal(timedOutRun.status, 1);
		assert.equal(timedOutRun.signal, null);
		assert.ok(elapsedMs < 5_000, `Expected fast timeout failure, took ${elapsedMs}ms`);
		assert.match(timedOutRun.stdout, /failureType: 'testTimeoutFailure'/);
		assert.match(timedOutRun.stdout, /test timed out after 80ms/);

		const trailingTimeoutStartedAt = Date.now();
		const trailingTimedOutRun = spawnSync(
			process.execPath,
			[runnerScriptPath, stallingSuite, '--test-reporter=tap', '--test-timeout=80'],
			{ cwd: dir, encoding: 'utf8', timeout: 5_000 }
		);
		const trailingElapsedMs = Date.now() - trailingTimeoutStartedAt;

		assert.equal(trailingTimedOutRun.error, undefined);
		assert.equal(trailingTimedOutRun.status, 1);
		assert.equal(trailingTimedOutRun.signal, null);
		assert.ok(
			trailingElapsedMs < 5_000,
			`Expected fast trailing timeout failure, took ${trailingElapsedMs}ms`
		);
		assert.match(trailingTimedOutRun.stdout, /failureType: 'testTimeoutFailure'/);
		assert.match(trailingTimedOutRun.stdout, /test timed out after 80ms/);

		const signalSuite = join(dir, 'signal.test.ts');
		writeFileSync(
			signalSuite,
			`import { test } from 'node:test';\ntest('signals parent runner', () => { process.kill(process.ppid, 'SIGUSR2'); });\n`
		);

		const signalRun = spawnSync(
			process.execPath,
			[runnerScriptPath, '--test-reporter=tap', signalSuite],
			{ cwd: dir, encoding: 'utf8', timeout: 5_000 }
		);
		assert.equal(signalRun.status, null);
		assert.equal(signalRun.signal, 'SIGUSR2');
	});
});

test('scripts/run-tests.mjs avoids block-comment glob sequences', () => {
	const source = readFileSync(runnerScriptPath, 'utf8');
	const blockComments = source.match(/\/\*[\s\S]*?\*\//g) ?? [];
	for (const comment of blockComments) {
		assert.equal(comment.includes('**/*'), false);
	}
});

test('discoverTimezoneTestFiles detects direct local-date APIs, transitive src imports, #lib aliases, Svelte files, and cycles', () => {
	withTempFixtureDir((dir) => {
		writeFileSync(
			join(dir, 'package.json'),
			JSON.stringify({
				type: 'module',
				imports: {
					'#lib': './src/lib',
					'#lib/*': './src/lib/*'
				}
			})
		);
		mkdirSync(join(dir, 'src', 'lib', 'components'), { recursive: true });
		mkdirSync(join(dir, 'tests', 'runner'), { recursive: true });

		writeFileSync(
			join(dir, 'src', 'lib', 'date-leaf.ts'),
			`export function formatDay(d: Date) { return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }\n`
		);
		writeFileSync(
			join(dir, 'src', 'lib', 'cycle-a.ts'),
			`import { cycleB } from './cycle-b.ts';\nexport const cycleA = () => cycleB();\n`
		);
		writeFileSync(
			join(dir, 'src', 'lib', 'cycle-b.ts'),
			`import { cycleA } from './cycle-a.ts';\nimport { formatDay } from '#lib/date-leaf.ts';\nexport const cycleB = () => [cycleA, formatDay];\n`
		);
		writeFileSync(
			join(dir, 'src', 'lib', 'pure-cycle-a.ts'),
			`import { pureCycleB } from './pure-cycle-b.ts';\nexport const pureCycleA = () => pureCycleB();\n`
		);
		writeFileSync(
			join(dir, 'src', 'lib', 'pure-cycle-b.ts'),
			`import { pureCycleA } from './pure-cycle-a.ts';\nexport const pureCycleB = () => pureCycleA();\n`
		);
		writeFileSync(
			join(dir, 'src', 'lib', 'components', 'DateCard.svelte'),
			`<script lang="ts">\nimport { formatDay } from '#lib/date-leaf.ts';\nexport let date = new Date();\nvoid formatDay(date);\n</script>\n`
		);

		writeFileSync(
			join(dir, 'tests', 'direct-intl.test.ts'),
			`const fmt = new Intl.DateTimeFormat('en-US');\nvoid fmt;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'direct-ctor.test.ts'),
			`const localDate = new Date(2026, 11, 8, 12, 0, 0);\nvoid localDate;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'direct-validate.test.ts'),
			`validateMealDate('2026-12-08');\n`
		);
		writeFileSync(
			join(dir, 'tests', 'transitive-cycle.test.ts'),
			`import { cycleA } from '#lib/cycle-a.ts';\nvoid cycleA;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'svelte-component.test.ts'),
			`const src = readRepoFile('src/lib/components/DateCard.svelte');\nvoid src;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'dynamic-import.test.ts'),
			`const mod = await import('../src/lib/date-leaf.ts');\nvoid mod;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'type-only.test.ts'),
			`import type { formatDay } from '#lib/date-leaf.ts';\nexport type F = typeof formatDay;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'unrelated-cycle.test.ts'),
			`import { pureCycleA } from '#lib/pure-cycle-a.ts';\nvoid pureCycleA;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'publish-gates.test.ts'),
			`const fmt = new Intl.DateTimeFormat('en-US');\nvoid fmt;\n`
		);
		writeFileSync(
			join(dir, 'tests', 'runner', 'run-tests.test.ts'),
			`const fmt = new Intl.DateTimeFormat('en-US');\nvoid fmt;\n`
		);

		assert.equal(hasDirectLocalDateUsage('new Date(2026, 11, 8)'), true);
		assert.equal(hasDirectLocalDateUsage('new Date("2026-12-08T00:00:00Z")'), false);
		assert.equal(EXCLUDED_TEST_FILES.has('tests/publish-gates.test.ts'), true);
		assert.equal(EXCLUDED_TEST_FILES.has('tests/runner/run-tests.test.ts'), true);

		const discovered = discoverTimezoneTestFiles({ rootDir: dir });
		assert.deepEqual(discovered, [
			'tests/direct-ctor.test.ts',
			'tests/direct-intl.test.ts',
			'tests/direct-validate.test.ts',
			'tests/dynamic-import.test.ts',
			'tests/svelte-component.test.ts',
			'tests/transitive-cycle.test.ts'
		]);
	});
});

test('run-timezone-tests.mjs fails non-zero when discovery finds zero suites', () => {
	withTempFixtureDir((dir) => {
		mkdirSync(join(dir, 'tests'), { recursive: true });
		writeFileSync(
			join(dir, 'tests', 'pure.test.ts'),
			`import { test } from 'node:test';\ntest('pure math', () => {});\n`
		);

		const result = spawnSync(process.execPath, [timezoneRunnerScriptPath], {
			cwd: dir,
			encoding: 'utf8'
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /No date-sensitive test suites were discovered/);
	});
});

test('run-timezone-tests.mjs runs discovered suites across all three non-UTC timezones and propagates failures', () => {
	withTempFixtureDir((dir) => {
		mkdirSync(join(dir, 'tests'), { recursive: true });
		const logFile = join(dir, 'tz-runs.log');

		writeFileSync(
			join(dir, 'tests', 'tz-pass.test.ts'),
			`import { appendFileSync } from 'node:fs';
import { test } from 'node:test';

test('records resolved timezone', () => {
	const resolved = new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone;
	appendFileSync('tz-runs.log', resolved + '\\n');
});
`
		);

		const passRun = spawnSync(process.execPath, [timezoneRunnerScriptPath, '--test-reporter=tap'], {
			cwd: dir,
			encoding: 'utf8'
		});
		assert.equal(passRun.status, 0, passRun.stderr);
		assert.deepEqual(readFileSync(logFile, 'utf8').trim().split('\n'), [...NON_UTC_TIMEZONES]);

		writeFileSync(logFile, '');
		writeFileSync(
			join(dir, 'tests', 'tz-fail.test.ts'),
			`import { appendFileSync } from 'node:fs';
import { test } from 'node:test';

test('fails in Asia/Tokyo', () => {
	const resolved = new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone;
	appendFileSync('tz-runs.log', 'fail:' + resolved + '\\n');
	if (resolved === 'Asia/Tokyo') {
		throw new Error('simulated Tokyo failure');
	}
});
`
		);

		const failRun = spawnSync(process.execPath, [timezoneRunnerScriptPath, '--test-reporter=tap'], {
			cwd: dir,
			encoding: 'utf8'
		});
		assert.equal(failRun.status, 1);
		const observedLogs = readFileSync(logFile, 'utf8').trim().split('\n');
		assert.equal(observedLogs.includes('fail:Pacific/Honolulu'), true);
		assert.equal(observedLogs.includes('fail:Asia/Tokyo'), true);
		assert.equal(observedLogs.includes('fail:Pacific/Kiritimati'), false);

		const programmatic = runTimezoneTests({
			rootDir: dir,
			log: () => {},
			errorLog: () => {},
			spawn: ((_cmd: string, _args: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => ({
				pid: 1,
				output: [],
				stdout: '',
				stderr: '',
				status: opts.env?.TZ === 'Pacific/Kiritimati' ? 42 : 0,
				signal: null
			})) as unknown as typeof spawnSync
		});
		assert.equal(programmatic.exitCode, 42);
		assert.equal(programmatic.failedTimezone, 'Pacific/Kiritimati');
	});
});

test('scripts/run-timezone-tests.mjs avoids block-comment glob sequences', () => {
	const source = readFileSync(timezoneRunnerScriptPath, 'utf8');
	const blockComments = source.match(/\/\*[\s\S]*?\*\//g) ?? [];
	for (const comment of blockComments) {
		assert.equal(comment.includes('**/*'), false);
	}
});

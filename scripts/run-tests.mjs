import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';

export const DEFAULT_TEST_TIMEOUT_MS = 30_000;
export const DEFAULT_TEST_GLOB = 'tests/**/*.test.ts';
export const MAX_DEFAULT_TEST_CONCURRENCY = 4;

/**
 * Resolve the default `--test-concurrency` worker cap from available CPU parallelism.
 *
 * @param {number} [parallelism]
 * @returns {number}
 */
export function resolveDefaultTestConcurrency(parallelism = availableParallelism()) {
	if (!Number.isFinite(parallelism) || parallelism <= 1) {
		return 1;
	}
	return Math.max(1, Math.min(MAX_DEFAULT_TEST_CONCURRENCY, Math.floor(parallelism) - 1));
}

export const DEFAULT_TEST_CONCURRENCY = resolveDefaultTestConcurrency();

/** @type {ReadonlySet<string>} */
const VALUE_TAKING_FLAGS = new Set([
	'--allow-fs-read',
	'--allow-fs-write',
	'--build-snapshot-config',
	'-C',
	'--conditions',
	'--config-file',
	'--cpu-prof-dir',
	'--cpu-prof-interval',
	'--cpu-prof-name',
	'--debug-port',
	'--diagnostic-dir',
	'--disable-proto',
	'--disable-warning',
	'--dns-result-order',
	'--env-file',
	'--env-file-if-exists',
	'-e',
	'--eval',
	'--experimental-config-file',
	'--experimental-loader',
	'--experimental-package-map',
	'--experimental-sea-config',
	'--experimental-test-isolation',
	'--experimental-test-tag-filter',
	'--heap-prof-dir',
	'--heap-prof-interval',
	'--heap-prof-name',
	'--heapsnapshot-near-heap-limit',
	'--heapsnapshot-signal',
	'--icu-data-dir',
	'--import',
	'--input-type',
	'--inspect-port',
	'--inspect-publish-uid',
	'--loader',
	'--localstorage-file',
	'--max-http-header-size',
	'--max-old-space-size',
	'--max-old-space-size-percentage',
	'--network-family-autoselection-attempt-timeout',
	'--openssl-config',
	'-p',
	'--print',
	'--redirect-warnings',
	'--report-dir',
	'--report-directory',
	'--report-filename',
	'--report-signal',
	'-r',
	'--require',
	'--run',
	'--secure-heap',
	'--secure-heap-min',
	'--snapshot-blob',
	'--test-concurrency',
	'--test-coverage-branches',
	'--test-coverage-exclude',
	'--test-coverage-functions',
	'--test-coverage-include',
	'--test-coverage-lines',
	'--test-coverage-statements',
	'--test-global-setup',
	'--test-isolation',
	'--test-name-pattern',
	'--test-random-seed',
	'--test-reporter',
	'--test-reporter-destination',
	'--test-rerun-failures',
	'--test-shard',
	'--test-skip-pattern',
	'--test-tag-filter',
	'--test-timeout',
	'--title',
	'--tls-cipher-list',
	'--tls-keylog',
	'--trace-event-categories',
	'--trace-event-file-pattern',
	'--trace-require-module',
	'--unhandled-rejections',
	'--use-largepages',
	'--v8-pool-size',
	'--watch-kill-signal',
	'--watch-path'
]);

/**
 * Build CLI arguments for `node --test` with recursive test discovery, a default timeout,
 * and bounded default worker concurrency.
 *
 * @param {readonly string[]} [rawArgs]
 * @returns {string[]}
 */
export function buildNodeTestArgs(rawArgs = []) {
	let hasTestTimeout = false;
	let hasTestConcurrency = false;
	let hasPositionalTarget = false;
	let afterDoubleDash = false;
	/** @type {string[]} */
	const forwardedArgs = [];

	for (let index = 0; index < rawArgs.length; index += 1) {
		const arg = rawArgs[index];

		if (afterDoubleDash) {
			hasPositionalTarget = true;
			forwardedArgs.push(arg);
			continue;
		}

		if (arg === '--') {
			afterDoubleDash = true;
			forwardedArgs.push(arg);
			continue;
		}

		if (arg === '--test') {
			continue;
		}

		if (arg === '--test-timeout' || arg.startsWith('--test-timeout=')) {
			hasTestTimeout = true;
		}

		if (arg === '--test-concurrency' || arg.startsWith('--test-concurrency=')) {
			hasTestConcurrency = true;
		}

		if (VALUE_TAKING_FLAGS.has(arg)) {
			forwardedArgs.push(arg);
			if (index + 1 < rawArgs.length) {
				index += 1;
				forwardedArgs.push(rawArgs[index]);
			}
			continue;
		}

		forwardedArgs.push(arg);

		if (!arg.startsWith('-') || arg === '-') {
			hasPositionalTarget = true;
		}
	}

	const args = ['--test'];
	if (!hasTestTimeout) {
		args.push(`--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`);
	}
	if (!hasTestConcurrency) {
		args.push(`--test-concurrency=${DEFAULT_TEST_CONCURRENCY}`);
	}
	args.push(...forwardedArgs);
	if (!hasPositionalTarget) {
		args.push(DEFAULT_TEST_GLOB);
	}
	return args;
}

if (import.meta.main) {
	const childEnv = { ...process.env };
	delete childEnv.NODE_TEST_CONTEXT;
	delete childEnv.NODE_TEST_WORKER_ID;
	const result = spawnSync(process.execPath, buildNodeTestArgs(process.argv.slice(2)), {
		stdio: 'inherit',
		env: childEnv
	});
	if (result.error) {
		throw result.error;
	}
	if (result.signal) {
		process.exitCode = 1;
		process.kill(process.pid, result.signal);
	} else {
		process.exitCode = result.status ?? 1;
	}
}

import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';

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
	'--build-snapshot',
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
	'--max-old-space-size-percentage',
	'--network-family-autoselection-attempt-timeout',
	'--openssl-config',
	'-p',
	'--print',
	'--prof-process',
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
	'--test-global-setup',
	'--test-isolation',
	'--test-name-pattern',
	'--test-random-seed',
	'--test-reporter',
	'--test-reporter-destination',
	'--test-rerun-failures',
	'--test-shard',
	'--test-skip-pattern',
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
 * Expand an existing directory target into a recursive `.test.ts` glob pattern.
 *
 * @param {string} target
 * @param {string} cwd
 * @returns {string}
 */
function expandTargetArg(target, cwd) {
	if (target === '' || target === '-') {
		return target;
	}
	try {
		if (!statSync(resolve(cwd, target)).isDirectory()) {
			return target;
		}
	} catch {
		return target;
	}
	const trimmed = target.replace(/[\\/]+$/, '');
	return `${trimmed}/**/*.test.ts`;
}

/**
 * Build CLI arguments for `node --test` with recursive test discovery, a default timeout,
 * and bounded default worker concurrency.
 *
 * @param {readonly string[]} [rawArgs]
 * @param {{ cwd?: string }} [options]
 * @returns {string[]}
 */
export function buildNodeTestArgs(rawArgs = [], options = {}) {
	const cwd = options.cwd ?? process.cwd();
	let hasTestTimeout = false;
	let hasTestConcurrency = false;
	let afterDoubleDash = false;
	/** @type {string[]} */
	const optionArgs = [];
	/** @type {string[]} */
	const targetArgs = [];

	for (let index = 0; index < rawArgs.length; index += 1) {
		const arg = rawArgs[index];

		if (afterDoubleDash) {
			targetArgs.push(arg);
			continue;
		}

		if (arg === '--') {
			afterDoubleDash = true;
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
			optionArgs.push(arg);
			if (index + 1 < rawArgs.length) {
				index += 1;
				optionArgs.push(rawArgs[index]);
			}
			continue;
		}

		if (arg.startsWith('-') && arg !== '-') {
			optionArgs.push(arg);
			continue;
		}

		targetArgs.push(arg);
	}

	const args = ['--test'];
	if (!hasTestTimeout) {
		args.push(`--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`);
	}
	if (!hasTestConcurrency) {
		args.push(`--test-concurrency=${DEFAULT_TEST_CONCURRENCY}`);
	}
	args.push(...optionArgs);
	if (afterDoubleDash) {
		args.push('--');
	}
	if (targetArgs.length === 0) {
		args.push(DEFAULT_TEST_GLOB);
	} else {
		for (const target of targetArgs) {
			args.push(expandTargetArg(target, cwd));
		}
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

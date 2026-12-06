import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, relative, resolve, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

const BUILD_INPUT_DIRECTORIES = ['src', 'static'];
const BUILD_INPUT_FILES = [
	'package.json',
	'package-lock.json',
	'vite.config.ts',
	'tsconfig.json',
	'tsconfig.service-worker.json'
];

const SENSITIVE_ENV_KEYS = [
	'FLAVORITHM_PROXY_SHARED_SECRET',
	'FLAVORITHM_OIDC_CLIENT_SECRET',
	'OPENAI_OAUTH_CLIENT_SECRET',
	'FLAVORITHM_OAUTH_ENCRYPTION_KEY',
	'RESEND_API_KEY',
	'BRAVE_SEARCH_API_KEY',
	'WHISPER_API_KEY'
];

/**
 * @typedef {object} FreshBuildOptions
 * @property {string} [rootDir]
 */

/**
 * @typedef {object} SmokeServerContext
 * @property {string} baseUrl
 * @property {string} origin
 * @property {number} port
 */

/**
 * @typedef {object} SmokeServerOptions
 * @property {string} [origin]
 * @property {Record<string, string | undefined>} [env]
 * @property {readonly string[]} [redact]
 * @property {string} [rootDir]
 * @property {string} [entry]
 * @property {boolean} [checkBuild]
 * @property {() => Promise<number>} [reservePort]
 * @property {number} [maxPortRetries]
 * @property {number} [startupTimeoutMs]
 * @property {number} [shutdownTimeoutMs]
 */

/**
 * @typedef {object} ExternalServerOptions
 * @property {string} [path]
 * @property {Record<string, string>} [headers]
 * @property {number} [timeoutMs]
 * @property {number} [intervalMs]
 * @property {number} [requestTimeoutMs]
 * @property {typeof fetch} [fetchImpl]
 */

/**
 * @param {string} rootDir
 * @param {string} targetPath
 * @returns {string}
 */
function toRelativePosixPath(rootDir, targetPath) {
	return relative(rootDir, targetPath).split(sep).join('/');
}

/**
 * @param {string} rootDir
 * @param {string} directoryPath
 * @param {number} handlerMtimeMs
 * @returns {string | null}
 */
function findNewerEntryInDirectory(rootDir, directoryPath, handlerMtimeMs) {
	/** @type {import('node:fs').Stats} */
	let dirStats;
	try {
		dirStats = statSync(directoryPath);
	} catch (error) {
		if (/** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT') return null;
		throw error;
	}
	if (dirStats.mtimeMs > handlerMtimeMs) {
		return toRelativePosixPath(rootDir, directoryPath);
	}
	const entries = readdirSync(directoryPath, { withFileTypes: true });
	for (const entry of entries) {
		const entryPath = join(directoryPath, entry.name);
		if (entry.isDirectory()) {
			const nested = findNewerEntryInDirectory(rootDir, entryPath, handlerMtimeMs);
			if (nested) return nested;
			continue;
		}
		const entryStats = statSync(entryPath);
		if (entryStats.mtimeMs > handlerMtimeMs) {
			return toRelativePosixPath(rootDir, entryPath);
		}
	}
	return null;
}

/**
 * Verify that `./build/handler.js` exists and is at least as recent as all build inputs.
 *
 * @param {FreshBuildOptions} [options]
 * @returns {void}
 */
export function assertFreshBuild(options = {}) {
	const rootDir = resolve(options.rootDir ?? DEFAULT_ROOT_DIR);
	const handlerPath = join(rootDir, 'build', 'handler.js');

	/** @type {import('node:fs').Stats} */
	let handlerStats;
	try {
		handlerStats = statSync(handlerPath);
	} catch (error) {
		if (/** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT') {
			throw new Error(
				'Missing ./build/handler.js. Run "npm run build" before running local smoke tests.'
			);
		}
		throw error;
	}
	if (!handlerStats.isFile()) {
		throw new Error(
			'Missing ./build/handler.js. Run "npm run build" before running local smoke tests.'
		);
	}

	const handlerMtimeMs = handlerStats.mtimeMs;

	for (const relativeFile of BUILD_INPUT_FILES) {
		const filePath = join(rootDir, relativeFile);
		/** @type {import('node:fs').Stats} */
		let fileStats;
		try {
			fileStats = statSync(filePath);
		} catch (error) {
			if (/** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT') continue;
			throw error;
		}
		if (fileStats.mtimeMs > handlerMtimeMs) {
			throw new Error(
				`Stale ./build/handler.js: ${relativeFile} is newer than build output. Run "npm run build" before running local smoke tests.`
			);
		}
	}

	for (const directoryName of BUILD_INPUT_DIRECTORIES) {
		const newerPath = findNewerEntryInDirectory(
			rootDir,
			join(rootDir, directoryName),
			handlerMtimeMs
		);
		if (newerPath) {
			throw new Error(
				`Stale ./build/handler.js: ${newerPath} is newer than build output. Run "npm run build" before running local smoke tests.`
			);
		}
	}
}

/**
 * Reserve an ephemeral IPv4 loopback port (`127.0.0.1`).
 *
 * @returns {Promise<number>}
 */
export async function reserveLoopbackPort() {
	return new Promise((resolvePort, rejectPort) => {
		const probe = createServer();
		probe.unref();
		probe.once('error', rejectPort);
		probe.listen(0, '127.0.0.1', () => {
			const address = probe.address();
			if (!address || typeof address === 'string') {
				probe.close(() => rejectPort(new Error('Failed to reserve a loopback TCP port.')));
				return;
			}
			const { port } = address;
			probe.close((closeError) => {
				if (closeError) rejectPort(closeError);
				else resolvePort(port);
			});
		});
	});
}

/**
 * Replace any non-empty secret values in diagnostic output with `[redacted]`.
 *
 * @param {string} text
 * @param {readonly string[]} secrets
 * @returns {string}
 */
export function redactSecrets(text, secrets) {
	if (!text) return text;
	const uniqueSecrets = [...new Set(secrets.filter((secret) => secret.length > 0))].sort(
		(left, right) => right.length - left.length
	);
	let redacted = text;
	for (const secret of uniqueSecrets) {
		redacted = redacted.replaceAll(secret, '[redacted]');
	}
	return redacted;
}

/**
 * @param {readonly string[] | undefined} explicitSecrets
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
function collectSecrets(explicitSecrets, env) {
	/** @type {string[]} */
	const secrets = [];
	if (explicitSecrets) {
		for (const secret of explicitSecrets) {
			if (secret) secrets.push(secret);
		}
	}
	for (const key of SENSITIVE_ENV_KEYS) {
		const value = env[key];
		if (value && value.trim().length > 0) {
			secrets.push(value);
			const trimmed = value.trim();
			if (trimmed !== value) secrets.push(trimmed);
		}
	}
	return secrets;
}

/**
 * @param {number | null} code
 * @param {NodeJS.Signals | null} signal
 * @param {unknown} [spawnError]
 * @returns {string}
 */
function describeExit(code, signal, spawnError) {
	if (spawnError instanceof Error) return spawnError.message;
	if (signal) return `signal ${signal}`;
	if (code !== null) return `exit code ${code}`;
	return 'unknown exit';
}

/**
 * @param {string} headline
 * @param {string} stderr
 * @param {readonly string[]} secrets
 * @returns {string}
 */
function formatFailureMessage(headline, stderr, secrets) {
	const redactedStderr = redactSecrets(stderr.trim(), secrets);
	return redactedStderr ? `${headline}: ${redactedStderr}` : headline;
}

/**
 * @param {Promise<void>} closedPromise
 * @param {number} maxWaitMs
 * @returns {Promise<void>}
 */
async function waitForPipeDrain(closedPromise, maxWaitMs) {
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let timer;
	try {
		await Promise.race([
			closedPromise,
			new Promise((resolveTimer) => {
				timer = setTimeout(resolveTimer, maxWaitMs);
			})
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/**
 * @param {import('node:child_process').ChildProcess} child
 * @param {Promise<void>} closedPromise
 * @param {number} shutdownTimeoutMs
 * @returns {Promise<void>}
 */
async function terminateChild(child, closedPromise, shutdownTimeoutMs) {
	if (child.exitCode !== null || child.signalCode !== null) {
		await waitForPipeDrain(closedPromise, 100);
		return;
	}

	const exitedPromise = new Promise((resolveExit) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			resolveExit(undefined);
			return;
		}
		child.once('exit', () => resolveExit(undefined));
		child.once('error', () => resolveExit(undefined));
	});

	child.kill('SIGTERM');

	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let killTimer;
	try {
		killTimer = setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGKILL');
			}
		}, shutdownTimeoutMs);
		await exitedPromise;
	} finally {
		if (killTimer !== undefined) clearTimeout(killTimer);
	}

	await waitForPipeDrain(closedPromise, 100);
}

/**
 * @param {unknown} error
 * @param {string} stderr
 * @param {readonly string[]} secrets
 * @returns {unknown}
 */
function attachRedactedStderr(error, stderr, secrets) {
	const redactedStderr = redactSecrets(stderr.trim(), secrets);
	if (!redactedStderr) return error;
	if (error instanceof Error) {
		if (error.message.includes(redactedStderr)) return error;
		const nextMessage = `${error.message}\nServer stderr:\n${redactedStderr}`;
		try {
			error.message = nextMessage;
			return error;
		} catch {
			return new Error(nextMessage, { cause: error });
		}
	}
	return new Error(`${String(error)}\nServer stderr:\n${redactedStderr}`);
}

/**
 * Spawn a local `server.mjs` instance on an ephemeral `127.0.0.1` port, verify `stdout` readiness,
 * monitor unexpected exits with redacted `stderr`, and await `SIGTERM` shutdown.
 *
 * @template T
 * @param {SmokeServerOptions} options
 * @param {(context: SmokeServerContext) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function withSmokeServer(options, run) {
	const rootDir = resolve(options.rootDir ?? DEFAULT_ROOT_DIR);
	if (options.checkBuild !== false) {
		assertFreshBuild({ rootDir });
	}

	const entryPath = resolve(rootDir, options.entry ?? 'server.mjs');
	const reservePort = options.reservePort ?? reserveLoopbackPort;
	const maxPortRetries = options.maxPortRetries ?? 3;
	const startupTimeoutMs = options.startupTimeoutMs ?? 15_000;
	const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 5_000;

	for (let attempt = 0; attempt <= maxPortRetries; attempt++) {
		const port = await reservePort();
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			throw new Error(`Reserved loopback port ${String(port)} must be between 1 and 65535.`);
		}

		const baseUrl = `http://127.0.0.1:${port}`;
		const resolvedOrigin = options.origin ? new URL(options.origin).origin : baseUrl;
		const expectedReadyLine = `Flavorithm listening at ${resolvedOrigin}`;

		/** @type {NodeJS.ProcessEnv} */
		const childEnv = {
			...process.env,
			...options.env,
			HOST: '127.0.0.1',
			PORT: String(port),
			ORIGIN: resolvedOrigin
		};
		for (const [key, value] of Object.entries(childEnv)) {
			if (value === undefined) delete childEnv[key];
		}

		const secrets = collectSecrets(options.redact, childEnv);
		const child = spawn(process.execPath, [entryPath], {
			cwd: rootDir,
			env: childEnv,
			stdio: ['ignore', 'pipe', 'pipe']
		});

		let stdoutLineBuffer = '';
		let stderr = '';
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (/** @type {string} */ chunk) => {
			stderr += chunk;
		});

		/** @type {Promise<void>} */
		const closedPromise = new Promise((resolveClose) => {
			child.once('close', () => resolveClose());
			child.once('error', () => resolveClose());
		});

		/**
		 * @typedef {{ status: 'ready' }
		 *   | { status: 'timeout' }
		 *   | { status: 'exited'; code: number | null; signal: NodeJS.Signals | null; spawnError?: unknown }} StartupOutcome
		 */

		const startupOutcome = await new Promise(
			/** @param {(outcome: StartupOutcome) => void} resolveStartup */
			(resolveStartup) => {
				let settled = false;
				/**
				 * @param {StartupOutcome} outcome
				 */
				const finish = (outcome) => {
					if (settled) return;
					settled = true;
					clearTimeout(startupTimer);
					child.stdout.off('data', onStdout);
					child.off('exit', onExit);
					child.off('error', onError);
					resolveStartup(outcome);
				};

				/**
				 * @param {string} chunk
				 */
				const onStdout = (chunk) => {
					stdoutLineBuffer += chunk;
					const segments = stdoutLineBuffer.split('\n');
					stdoutLineBuffer = segments.pop() ?? '';
					for (const rawLine of segments) {
						if (rawLine.replace(/\r$/, '') === expectedReadyLine) {
							finish({ status: 'ready' });
							return;
						}
					}
				};

				/**
				 * @param {number | null} code
				 * @param {NodeJS.Signals | null} signal
				 */
				const onExit = (code, signal) => {
					void waitForPipeDrain(closedPromise, 100).then(() =>
						finish({ status: 'exited', code, signal })
					);
				};

				/**
				 * @param {Error} spawnError
				 */
				const onError = (spawnError) => {
					void waitForPipeDrain(closedPromise, 100).then(() =>
						finish({ status: 'exited', code: child.exitCode, signal: child.signalCode, spawnError })
					);
				};

				const startupTimer = setTimeout(() => finish({ status: 'timeout' }), startupTimeoutMs);
				child.stdout.on('data', onStdout);
				child.once('exit', onExit);
				child.once('error', onError);
			}
		);

		if (startupOutcome.status === 'timeout') {
			await terminateChild(child, closedPromise, shutdownTimeoutMs);
			throw new Error(
				formatFailureMessage(
					`Smoke server timed out after ${startupTimeoutMs}ms waiting for "${expectedReadyLine}"`,
					stderr,
					secrets
				)
			);
		}

		if (startupOutcome.status === 'exited') {
			await terminateChild(child, closedPromise, shutdownTimeoutMs);
			if (/\bEADDRINUSE\b/.test(stderr) && attempt < maxPortRetries) {
				continue;
			}
			throw new Error(
				formatFailureMessage(
					`Smoke server exited before ready (${describeExit(startupOutcome.code, startupOutcome.signal, startupOutcome.spawnError)})`,
					stderr,
					secrets
				)
			);
		}

		let shuttingDown = false;
		/** @type {Error | null} */
		let unexpectedExitError = null;
		/** @type {((error: Error) => void) | null} */
		let rejectUnexpectedExit = null;

		/** @type {Promise<never>} */
		const unexpectedExitPromise = new Promise((_, reject) => {
			rejectUnexpectedExit = reject;
		});
		unexpectedExitPromise.catch(() => {});

		/**
		 * @param {number | null} code
		 * @param {NodeJS.Signals | null} signal
		 * @param {unknown} [spawnError]
		 */
		const recordUnexpectedExit = (code, signal, spawnError) => {
			if (shuttingDown || unexpectedExitError) return;
			void waitForPipeDrain(closedPromise, 100).then(() => {
				if (shuttingDown || unexpectedExitError) return;
				unexpectedExitError = new Error(
					formatFailureMessage(
						`Smoke server exited unexpectedly (${describeExit(code, signal, spawnError)})`,
						stderr,
						secrets
					)
				);
				rejectUnexpectedExit?.(unexpectedExitError);
			});
		};

		/**
		 * @param {number | null} code
		 * @param {NodeJS.Signals | null} signal
		 */
		const onRuntimeExit = (code, signal) => recordUnexpectedExit(code, signal);
		/**
		 * @param {Error} runtimeError
		 */
		const onRuntimeError = (runtimeError) =>
			recordUnexpectedExit(child.exitCode, child.signalCode, runtimeError);

		child.once('exit', onRuntimeExit);
		child.once('error', onRuntimeError);

		try {
			return await Promise.race([
				Promise.resolve().then(() => run({ baseUrl, origin: resolvedOrigin, port })),
				unexpectedExitPromise
			]);
		} catch (runError) {
			if (unexpectedExitError) throw unexpectedExitError;
			await waitForPipeDrain(closedPromise, 1_000);
			if (unexpectedExitError) throw unexpectedExitError;
			if (child.exitCode !== null || child.signalCode !== null) {
				await waitForPipeDrain(closedPromise, 100);
				throw new Error(
					formatFailureMessage(
						`Smoke server exited unexpectedly (${describeExit(child.exitCode, child.signalCode)})`,
						stderr,
						secrets
					),
					{ cause: runError }
				);
			}
			throw attachRedactedStderr(runError, stderr, secrets);
		} finally {
			shuttingDown = true;
			child.off('exit', onRuntimeExit);
			child.off('error', onRuntimeError);
			await terminateChild(child, closedPromise, shutdownTimeoutMs);
		}
	}

	throw new Error('Smoke server failed to reserve a port.');
}

/**
 * Poll an externally managed server (`FLAVORITHM_SMOKE_URL`) until an HTTP `2xx` response arrives.
 *
 * @param {string} baseUrl
 * @param {ExternalServerOptions} [options]
 * @returns {Promise<void>}
 */
export async function waitForExternalServer(baseUrl, options = {}) {
	const target = new URL(options.path ?? '/', new URL(baseUrl).origin);
	const timeoutMs = options.timeoutMs ?? 15_000;
	const intervalMs = options.intervalMs ?? 100;
	const requestTimeoutMs = options.requestTimeoutMs ?? 2_000;
	const fetchImpl = options.fetchImpl ?? fetch;
	const deadline = Date.now() + timeoutMs;

	let lastDetail = '';
	while (true) {
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) break;

		const controller = new AbortController();
		const attemptBudgetMs = Math.max(1, Math.min(requestTimeoutMs, remainingMs));
		const attemptTimer = setTimeout(() => controller.abort(), attemptBudgetMs);
		try {
			const response = await fetchImpl(target, {
				redirect: 'manual',
				headers: options.headers,
				signal: controller.signal
			});
			await response.body?.cancel();
			if (response.ok) return;
			lastDetail = ` (last status ${response.status})`;
		} catch (error) {
			if (!controller.signal.aborted || !lastDetail) {
				lastDetail = error instanceof Error ? ` (${error.message})` : '';
			}
		} finally {
			clearTimeout(attemptTimer);
		}

		const waitMs = Math.min(intervalMs, deadline - Date.now());
		if (waitMs <= 0) break;
		await pause(waitMs);
	}

	throw new Error(
		`External smoke server at ${target.href} did not become ready within ${timeoutMs}ms${lastDetail}.`
	);
}

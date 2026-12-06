import assert from 'node:assert/strict';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import {
	assertFreshBuild,
	redactSecrets,
	reserveLoopbackPort,
	waitForExternalServer,
	withSmokeServer
} from '../scripts/smoke-server.mjs';

const realServerSource = readFileSync(resolve('server.mjs'), 'utf8');

function writeTimedFile(filePath: string, content: string, mtimeSeconds: number): void {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, 'utf8');
	utimesSync(filePath, mtimeSeconds, mtimeSeconds);
}

function setPathMtime(targetPath: string, mtimeSeconds: number): void {
	utimesSync(targetPath, mtimeSeconds, mtimeSeconds);
}

function createBuildFixture(baseSeconds = 1_700_000_000): string {
	const rootDir = mkdtempSync(join(tmpdir(), 'flavorithm-smoke-server-'));
	const files: Array<[string, string]> = [
		['package.json', '{"name":"fixture","type":"module"}\n'],
		['package-lock.json', '{"name":"fixture","lockfileVersion":3}\n'],
		['vite.config.ts', 'export default {};\n'],
		['tsconfig.json', '{}\n'],
		['tsconfig.service-worker.json', '{}\n'],
		['src/routes/+page.svelte', '<h1>Flavorithm</h1>\n'],
		['static/manifest.webmanifest', '{"orientation":"any"}\n'],
		['server.mjs', realServerSource],
		[
			'build/handler.js',
			`export function handler(req, res) {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ url: req.url, host: req.headers['x-flavorithm-host'] }));
			}\n`
		]
	];
	for (const [relativePath, content] of files) {
		writeTimedFile(join(rootDir, relativePath), content, baseSeconds);
	}
	for (const dir of [
		join(rootDir, 'src', 'routes'),
		join(rootDir, 'src'),
		join(rootDir, 'static'),
		join(rootDir, 'build')
	]) {
		setPathMtime(dir, baseSeconds);
	}
	setPathMtime(join(rootDir, 'build', 'handler.js'), baseSeconds + 10);
	return rootDir;
}

test('assertFreshBuild fails fast when ./build/handler.js is missing', () => {
	const rootDir = createBuildFixture();
	try {
		unlinkSync(join(rootDir, 'build', 'handler.js'));
		assert.throws(
			() => assertFreshBuild({ rootDir }),
			/Missing \.\/build\/handler\.js.*npm run build/
		);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});

test('assertFreshBuild rejects stale build inputs, detects directory deletions, and ignores server.mjs', () => {
	const baseSeconds = 1_700_000_000;
	const rootDir = createBuildFixture(baseSeconds);
	try {
		assert.doesNotThrow(() => assertFreshBuild({ rootDir }));

		// server.mjs is loaded directly by Node and must not trigger false stale-build errors.
		setPathMtime(join(rootDir, 'server.mjs'), baseSeconds + 100);
		assert.doesNotThrow(() => assertFreshBuild({ rootDir }));

		const rootInputs = [
			'package.json',
			'package-lock.json',
			'vite.config.ts',
			'tsconfig.json',
			'tsconfig.service-worker.json'
		] as const;

		for (const inputFile of rootInputs) {
			setPathMtime(join(rootDir, inputFile), baseSeconds + 20);
			assert.throws(
				() => assertFreshBuild({ rootDir }),
				new RegExp(`Stale \\./build/handler\\.js: ${inputFile.replaceAll('.', '\\.')}`)
			);
			setPathMtime(join(rootDir, inputFile), baseSeconds);
		}

		// Modified nested source and static files invalidate ./build/handler.js.
		setPathMtime(join(rootDir, 'src', 'routes', '+page.svelte'), baseSeconds + 25);
		assert.throws(
			() => assertFreshBuild({ rootDir }),
			/Stale \.\/build\/handler\.js: src\/routes\/\+page\.svelte/
		);
		setPathMtime(join(rootDir, 'src', 'routes', '+page.svelte'), baseSeconds);

		setPathMtime(join(rootDir, 'static', 'manifest.webmanifest'), baseSeconds + 25);
		assert.throws(
			() => assertFreshBuild({ rootDir }),
			/Stale \.\/build\/handler\.js: static\/manifest\.webmanifest/
		);
		setPathMtime(join(rootDir, 'static', 'manifest.webmanifest'), baseSeconds);

		assert.doesNotThrow(() => assertFreshBuild({ rootDir }));

		// Deleting a file updates the parent directory mtime even though no newer file remains.
		const transientFile = join(rootDir, 'src', 'routes', 'deleted-route.ts');
		writeTimedFile(transientFile, 'export const gone = true;\n', baseSeconds);
		unlinkSync(transientFile);
		setPathMtime(join(rootDir, 'src', 'routes'), baseSeconds + 30);
		assert.throws(() => assertFreshBuild({ rootDir }), /Stale \.\/build\/handler\.js: src\/routes/);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});

test('withSmokeServer retries transient EADDRINUSE collisions and fails without hitting occupied ports', async () => {
	const rootDir = createBuildFixture();
	let blockerHits = 0;
	const blocker = createServer((_req: IncomingMessage, res: ServerResponse) => {
		blockerHits += 1;
		res.writeHead(200, { 'Content-Type': 'text/plain' });
		res.end('wrong server');
	});
	await new Promise<void>((resolveListen) => blocker.listen(0, '127.0.0.1', resolveListen));
	const occupiedPort = (blocker.address() as AddressInfo).port;

	try {
		// Transient race: first 3 attempts hit occupiedPort, 4th attempt (retry #3) gets a free port.
		let transientCalls = 0;
		const recovered = await withSmokeServer(
			{
				rootDir,
				origin: 'https://kitchen.example.test',
				reservePort: async () => {
					transientCalls += 1;
					if (transientCalls <= 3) return occupiedPort;
					return reserveLoopbackPort();
				}
			},
			async ({ baseUrl, origin, port }) => {
				assert.notEqual(port, occupiedPort);
				assert.equal(origin, 'https://kitchen.example.test');
				const response = await fetch(`${baseUrl}/probe`);
				assert.equal(response.status, 200);
				return (await response.json()) as { url: string; host: string };
			}
		);
		assert.equal(transientCalls, 4);
		assert.deepEqual(recovered, { url: '/probe', host: 'kitchen.example.test' });
		assert.equal(blockerHits, 0, 'pre-existing listener on occupied port must never be polled');

		// Default ORIGIN falls back to http://127.0.0.1:<port> for local loopback mode.
		await withSmokeServer({ rootDir }, async ({ baseUrl, origin, port }) => {
			assert.equal(origin, `http://127.0.0.1:${port}`);
			assert.equal(origin, baseUrl);
			const response = await fetch(`${baseUrl}/default-origin`);
			assert.deepEqual(await response.json(), {
				url: '/default-origin',
				host: `127.0.0.1:${port}`
			});
		});

		// Persistent collision: exhausting all retries surfaces EADDRINUSE and never calls run().
		let exhaustedCalls = 0;
		let callbackInvoked = false;
		await assert.rejects(
			() =>
				withSmokeServer(
					{
						rootDir,
						maxPortRetries: 2,
						reservePort: async () => {
							exhaustedCalls += 1;
							return occupiedPort;
						}
					},
					async () => {
						callbackInvoked = true;
					}
				),
			/Smoke server exited before ready[\s\S]*EADDRINUSE/
		);
		assert.equal(exhaustedCalls, 3);
		assert.equal(callbackInvoked, false);
		assert.equal(blockerHits, 0);
	} finally {
		await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()));
		rmSync(rootDir, { recursive: true, force: true });
	}
});

test('withSmokeServer surfaces mid-run crashes and redacts secrets from stderr', async () => {
	const rootDir = createBuildFixture();
	const proxySecret = 'proxy-secret-value-that-must-never-leak-987654';
	const customSecret = 'custom-ephemeral-token-value-123456';

	try {
		const crashEntry = join(rootDir, 'crash-server.mjs');
		writeFileSync(
			crashEntry,
			`import { createServer } from 'node:http';
const port = Number(process.env.PORT);
const origin = new URL(process.env.ORIGIN).origin;
	const server = createServer((req, res) => {
	if (req.url === '/warn') {
		console.error('Handler warning proxy=' + process.env.FLAVORITHM_PROXY_SHARED_SECRET);
		res.writeHead(500);
		res.end('fail');
		return;
	}
	if (req.url === '/crash') {
		console.error('Fatal crash with proxy=' + process.env.FLAVORITHM_PROXY_SHARED_SECRET + ' and extra=' + process.env.EXTRA_SECRET);
		res.destroy();
		process.exit(2);
	}
	res.writeHead(200);
	res.end('ok');
});
server.listen(port, '127.0.0.1', () => {
	console.log('Flavorithm listening at ' + origin);
});
`,
			'utf8'
		);

		await assert.rejects(
			() =>
				withSmokeServer(
					{
						rootDir,
						entry: crashEntry,
						env: { FLAVORITHM_PROXY_SHARED_SECRET: proxySecret }
					},
					async ({ baseUrl }) => {
						const res = await fetch(`${baseUrl}/warn`);
						assert.equal(res.status, 200);
					}
				),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				assert.match(error.message, /Server stderr:\nHandler warning proxy=\[redacted\]/);
				assert.equal(error.message.includes(proxySecret), false);
				return true;
			}
		);

		await assert.rejects(
			() =>
				withSmokeServer(
					{
						rootDir,
						entry: crashEntry,
						redact: [customSecret],
						env: {
							FLAVORITHM_PROXY_SHARED_SECRET: proxySecret,
							EXTRA_SECRET: customSecret
						}
					},
					async ({ baseUrl }) => {
						assert.equal((await fetch(baseUrl)).status, 200);
						await fetch(`${baseUrl}/crash`);
						await pause(500);
					}
				),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				assert.match(error.message, /Smoke server exited unexpectedly \(exit code 2\)/);
				assert.match(error.message, /Fatal crash with proxy=\[redacted\] and extra=\[redacted\]/);
				assert.equal(error.message.includes(proxySecret), false);
				assert.equal(error.message.includes(customSecret), false);
				return true;
			}
		);

		assert.equal(
			redactSecrets(`err ${proxySecret} / ${customSecret}`, [customSecret, proxySecret]),
			'err [redacted] / [redacted]'
		);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});

test('withSmokeServer awaits async SIGTERM cleanup and falls back to SIGKILL on teardown timeout', async () => {
	const rootDir = createBuildFixture();
	const shutdownMarkerPath = join(rootDir, 'sigterm-marker.txt');

	try {
		const gracefulEntry = join(rootDir, 'graceful-server.mjs');
		writeFileSync(
			gracefulEntry,
			`import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
const port = Number(process.env.PORT);
const origin = new URL(process.env.ORIGIN).origin;
const server = createServer((_req, res) => {
	res.writeHead(200);
	res.end('ok');
});
server.listen(port, '127.0.0.1', () => {
	console.log('Flavorithm listening at ' + origin);
});
process.on('SIGTERM', () => {
	setTimeout(() => {
		server.close(() => {
			writeFileSync(${JSON.stringify(shutdownMarkerPath)}, 'closed-cleanly', 'utf8');
			process.exit(0);
		});
	}, 40);
});
`,
			'utf8'
		);

		let usedPort = 0;
		await withSmokeServer({ rootDir, entry: gracefulEntry }, async ({ baseUrl, port }) => {
			usedPort = port;
			assert.equal((await fetch(baseUrl)).status, 200);
		});
		assert.equal(readFileSync(shutdownMarkerPath, 'utf8'), 'closed-cleanly');

		// Port should be released before withSmokeServer resolves.
		const rebind = createServer();
		await new Promise<void>((resolveListen, rejectListen) => {
			rebind.once('error', rejectListen);
			rebind.listen(usedPort, '127.0.0.1', resolveListen);
		});
		await new Promise<void>((resolveClose) => rebind.close(() => resolveClose()));

		// Stubborn child ignoring SIGTERM is terminated via SIGKILL after shutdownTimeoutMs.
		const stubbornEntry = join(rootDir, 'stubborn-server.mjs');
		writeFileSync(
			stubbornEntry,
			`import { createServer } from 'node:http';
const port = Number(process.env.PORT);
const origin = new URL(process.env.ORIGIN).origin;
const server = createServer((_req, res) => {
	res.writeHead(200);
	res.end('ok');
});
server.listen(port, '127.0.0.1', () => {
	console.log('Flavorithm listening at ' + origin);
});
process.on('SIGTERM', () => {
	// Intentionally ignore SIGTERM to exercise SIGKILL fallback.
});
`,
			'utf8'
		);

		await withSmokeServer(
			{ rootDir, entry: stubbornEntry, shutdownTimeoutMs: 80 },
			async ({ baseUrl }) => {
				assert.equal((await fetch(baseUrl)).status, 200);
			}
		);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});

test('waitForExternalServer polls custom paths without local build checks and times out cleanly', async () => {
	let ready = false;
	const externalServer = createServer((req: IncomingMessage, res: ServerResponse) => {
		if (!ready) {
			res.writeHead(503);
			res.end('booting');
			return;
		}
		if (req.url?.includes('/api/auth')) {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ user: null }));
			return;
		}
		res.writeHead(403);
		res.end('proxy forbidden on root');
	});

	await new Promise<void>((resolveListen) => externalServer.listen(0, '127.0.0.1', resolveListen));
	const { port } = externalServer.address() as AddressInfo;
	const externalUrl = `http://127.0.0.1:${port}`;
	const flipTimer = setTimeout(() => {
		ready = true;
	}, 60);

	try {
		await waitForExternalServer(externalUrl, {
			path: '/api/auth',
			intervalMs: 20,
			timeoutMs: 2_000
		});

		await assert.rejects(
			() =>
				waitForExternalServer(externalUrl, {
					path: '/',
					intervalMs: 20,
					timeoutMs: 90
				}),
			/did not become ready within 90ms \(last status 403\)/
		);
	} finally {
		clearTimeout(flipTimer);
		await new Promise<void>((resolveClose) => externalServer.close(() => resolveClose()));
	}
});

test('withSmokeServer still reports unexpected exit when process teardown trails socket reset under load', async () => {
	const rootDir = createBuildFixture();
	try {
		const slowCrashEntry = join(rootDir, 'slow-crash-server.mjs');
		writeFileSync(
			slowCrashEntry,
			`import { createServer } from 'node:http';
const port = Number(process.env.PORT);
const origin = new URL(process.env.ORIGIN).origin;
const server = createServer((req, res) => {
	if (req.url === '/slow-crash') {
		console.error('Delayed teardown crash');
		res.destroy();
		setTimeout(() => process.exit(2), 120);
		return;
	}
	res.writeHead(200);
	res.end('ok');
});
server.listen(port, '127.0.0.1', () => {
	console.log('Flavorithm listening at ' + origin);
});
`,
			'utf8'
		);

		await assert.rejects(
			() =>
				withSmokeServer({ rootDir, entry: slowCrashEntry }, async ({ baseUrl }) => {
					await fetch(`${baseUrl}/slow-crash`);
				}),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				assert.match(error.message, /Smoke server exited unexpectedly \(exit code 2\)/);
				assert.match(error.message, /Delayed teardown crash/);
				return true;
			}
		);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});

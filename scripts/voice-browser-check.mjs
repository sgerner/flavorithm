import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const buildEntry = new URL('../build/index.js', import.meta.url);
if (!existsSync(buildEntry)) {
	throw new Error('Missing build/index.js. Run npm run build before npm run test:voice-browser.');
}

const CHROME_CANDIDATES = [
	process.env.CHROME_BIN?.trim() || '',
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

const chromeBin = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!chromeBin) {
	throw new Error(
		'Could not find a Chrome or Chromium binary. Set CHROME_BIN to run npm run test:voice-browser.'
	);
}

const screenshotDir = process.env.FLAVORITHM_SCREENSHOT_DIR?.trim()
	? resolve(process.env.FLAVORITHM_SCREENSHOT_DIR.trim())
	: '';
if (screenshotDir) {
	mkdirSync(screenshotDir, { recursive: true });
}

/**
 * @returns {Promise<number>}
 */
async function reservePort() {
	return await new Promise((resolvePort, rejectPort) => {
		const probe = createNetServer();
		probe.once('error', rejectPort);
		probe.listen(0, '127.0.0.1', () => {
			const address = probe.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			probe.close((closeErr) => {
				if (closeErr || !port) rejectPort(closeErr ?? new Error('Failed to allocate local port'));
				else resolvePort(port);
			});
		});
	});
}

/**
 * @typedef {{ status: number; body: Record<string, unknown> }} MockWhisperReply
 */

/** @type {MockWhisperReply[]} */
const whisperQueue = [];
let whisperUploads = 0;
let lastUploadedBytes = 0;

const whisperServer = createHttpServer((req, res) => {
	const reqUrl = req.url ?? '/';
	if (req.method === 'GET' && reqUrl.startsWith('/health')) {
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ status: 'ok' }));
		return;
	}
	if (req.method === 'POST' && reqUrl.startsWith('/inference')) {
		let size = 0;
		req.on('data', (chunk) => {
			size += Buffer.byteLength(chunk);
		});
		req.on('end', () => {
			whisperUploads += 1;
			lastUploadedBytes = size;
			const next = whisperQueue.shift() ?? { status: 200, body: { text: '2 lemons.' } };
			res.writeHead(next.status, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(next.body));
		});
		return;
	}
	res.writeHead(404, { 'Content-Type': 'application/json' });
	res.end(JSON.stringify({ error: 'not found' }));
});

await new Promise((resolveListen, rejectListen) => {
	whisperServer.once('error', rejectListen);
	whisperServer.listen(0, '127.0.0.1', () => resolveListen(undefined));
});

const whisperAddress = whisperServer.address();
const whisperPort = typeof whisperAddress === 'object' && whisperAddress ? whisperAddress.port : 0;
assert.ok(whisperPort > 0, 'Mock Whisper server did not bind to a port');

const appPort = await reservePort();
const cdpPort = await reservePort();
const baseUrl = `http://127.0.0.1:${appPort}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'flavorithm-voice-browser-'));

const server = spawn(process.execPath, ['server.mjs'], {
	env: {
		...process.env,
		HOST: '127.0.0.1',
		PORT: String(appPort),
		ORIGIN: baseUrl,
		FLAVORITHM_DB_PATH: ':memory:',
		FLAVORITHM_AUTH_MODE: 'local',
		FLAVORITHM_CHATGPT_AUTH_FLOW: 'local',
		WHISPER_TRANSCRIPTION_URL: `http://127.0.0.1:${whisperPort}/inference`,
		RESEND_API_KEY: '',
		BRAVE_SEARCH_API_KEY: ''
	},
	stdio: ['ignore', 'pipe', 'pipe']
});

let serverOutput = '';
server.stdout.on('data', (chunk) => {
	serverOutput += String(chunk);
});
server.stderr.on('data', (chunk) => {
	serverOutput += String(chunk);
});

/** @type {import('node:child_process').ChildProcess | null} */
let chrome = null;
/** @type {WebSocket | null} */
let ws = null;

/**
 * @param {WebSocket} socket
 */
function createCdpClient(socket) {
	let seq = 0;
	/** @type {Map<number, { resolve: (value: any) => void; reject: (reason?: unknown) => void }>} */
	const pending = new Map();

	socket.addEventListener('message', (event) => {
		const raw = typeof event.data === 'string' ? event.data : String(event.data);
		const payload = JSON.parse(raw);
		if (typeof payload.id === 'number') {
			const waiter = pending.get(payload.id);
			if (!waiter) return;
			pending.delete(payload.id);
			if (payload.error) {
				waiter.reject(new Error(payload.error.message || JSON.stringify(payload.error)));
			} else {
				waiter.resolve(payload.result);
			}
		}
	});

	socket.addEventListener('close', () => {
		for (const waiter of pending.values()) {
			waiter.reject(new Error('Chrome DevTools WebSocket closed'));
		}
		pending.clear();
	});

	/**
	 * @param {string} method
	 * @param {Record<string, unknown>} [params]
	 * @returns {Promise<any>}
	 */
	async function send(method, params = {}) {
		const id = ++seq;
		const promise = new Promise((resolveCmd, rejectCmd) => {
			const timer = setTimeout(() => {
				if (pending.delete(id)) {
					rejectCmd(new Error(`Timed out waiting for CDP response to ${method}`));
				}
			}, 15_000);
			timer.unref();
			pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolveCmd(value);
				},
				reject: (reason) => {
					clearTimeout(timer);
					rejectCmd(reason);
				}
			});
		});
		socket.send(JSON.stringify({ id, method, params }));
		return await promise;
	}

	/**
	 * @template T
	 * @param {string} expression
	 * @returns {Promise<T>}
	 */
	async function evalValue(expression) {
		const result = await send('Runtime.evaluate', {
			expression,
			returnByValue: true,
			awaitPromise: true
		});
		if (result.exceptionDetails) {
			const detail =
				result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'unknown';
			throw new Error(`Browser evaluation failed: ${detail}`);
		}
		return /** @type {T} */ (result.result?.value);
	}

	/**
	 * @template T
	 * @param {string} description
	 * @param {string} expression
	 * @param {number} [timeoutMs]
	 * @returns {Promise<T>}
	 */
	async function waitFor(description, expression, timeoutMs = 12_000) {
		const deadline = Date.now() + timeoutMs;
		/** @type {unknown} */
		let lastValue = null;
		while (Date.now() < deadline) {
			lastValue = await evalValue(expression);
			if (lastValue) return /** @type {T} */ (lastValue);
			await pause(60);
		}
		throw new Error(`Timed out waiting for ${description} (last=${JSON.stringify(lastValue)})`);
	}

	/**
	 * @param {string} filename
	 */
	async function captureScreenshot(filename) {
		if (!screenshotDir) return;
		const shot = await send('Page.captureScreenshot', { format: 'png' });
		if (typeof shot?.data === 'string') {
			writeFileSync(join(screenshotDir, filename), Buffer.from(shot.data, 'base64'));
		}
	}

	return { send, evalValue, waitFor, captureScreenshot };
}

try {
	for (let i = 0; i < 150; i++) {
		if (server.exitCode !== null) {
			throw new Error(`Flavorithm server exited early: ${serverOutput}`);
		}
		try {
			const res = await fetch(`${baseUrl}/api/auth`);
			if (res.ok) break;
		} catch {
			// Server still starting.
		}
		if (i === 149) throw new Error(`Flavorithm server did not start: ${serverOutput}`);
		await pause(100);
	}

	chrome = spawn(
		chromeBin,
		[
			'--headless=new',
			'--no-sandbox',
			'--disable-gpu',
			'--disable-dev-shm-usage',
			'--no-first-run',
			'--no-default-browser-check',
			'--disable-background-networking',
			'--disable-component-update',
			'--use-fake-ui-for-media-stream',
			'--use-fake-device-for-media-stream',
			'--window-size=1280,900',
			`--remote-debugging-port=${cdpPort}`,
			`--user-data-dir=${userDataDir}`,
			baseUrl
		],
		{ stdio: 'ignore' }
	);

	/** @type {string} */
	let wsUrl = '';
	for (let i = 0; i < 150; i++) {
		if (chrome.exitCode !== null) {
			throw new Error(`Chrome exited before DevTools became ready (code ${chrome.exitCode})`);
		}
		try {
			const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
			if (res.ok) {
				const rawTargets = await res.json();
				if (!Array.isArray(rawTargets)) continue;
				/** @type {Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>} */
				const targets = rawTargets;
				const pageTarget = targets.find(
					(item) =>
						item.type === 'page' &&
						typeof item.url === 'string' &&
						item.url.startsWith(baseUrl) &&
						typeof item.webSocketDebuggerUrl === 'string'
				);
				if (pageTarget?.webSocketDebuggerUrl) {
					wsUrl = pageTarget.webSocketDebuggerUrl;
					break;
				}
			}
		} catch {
			// DevTools port still starting.
		}
		if (i === 149) throw new Error('Timed out waiting for Chrome DevTools page target');
		await pause(100);
	}

	ws = new WebSocket(wsUrl);
	await new Promise((resolveOpen, rejectOpen) => {
		ws?.addEventListener('open', () => resolveOpen(undefined), { once: true });
		ws?.addEventListener('error', (err) => rejectOpen(err), { once: true });
	});

	const cdp = createCdpClient(ws);
	await cdp.send('Page.enable');
	await cdp.send('Runtime.enable');
	await cdp.send('Emulation.setDeviceMetricsOverride', {
		width: 1280,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false
	});

	// Install DOM helpers inside the page for clean, readable interactions.
	await cdp.waitFor('app shell to mount', `Boolean(document.querySelector('.profile-button'))`);
	await cdp.evalValue(`
		window.__voiceCheck = {
			setInput(selector, value) {
				const el = document.querySelector(selector);
				if (!el) throw new Error('Missing input: ' + selector);
				const proto = el instanceof HTMLTextAreaElement
					? HTMLTextAreaElement.prototype
					: el instanceof HTMLSelectElement
						? HTMLSelectElement.prototype
						: HTMLInputElement.prototype;
				const desc = Object.getOwnPropertyDescriptor(proto, 'value');
				desc.set.call(el, value);
				el.dispatchEvent(new Event('input', { bubbles: true }));
				el.dispatchEvent(new Event('change', { bubbles: true }));
				return true;
			},
			clickSelector(selector) {
				const el = [...document.querySelectorAll(selector)].find((node) => !node.closest('[inert]'));
				if (!el) throw new Error('Missing element: ' + selector);
				el.click();
				return true;
			},
			clickButtonText(rootSelector, labelSubstring) {
				const roots = rootSelector
					? [...document.querySelectorAll(rootSelector)].filter((node) => !node.closest('[inert]'))
					: [document];
				if (!roots.length) throw new Error('Missing root: ' + rootSelector);
				for (const root of roots) {
					const btn = [...root.querySelectorAll('button')].find(
						(b) =>
							!b.closest('[inert]') &&
							(b.textContent || '').replace(/\\s+/g, ' ').trim().includes(labelSubstring)
					);
					if (btn) {
						btn.click();
						return true;
					}
				}
				throw new Error('Missing button "' + labelSubstring + '" in ' + (rootSelector || 'document'));
			}
		};
		true;
	`);

	// 1. Register an account and select Local Whisper in Settings.
	await cdp.waitFor(
		'hydrated auth registration form',
		`(() => {
			if (document.readyState !== 'complete') return false;
			if (!document.querySelector('#auth-name') && !document.querySelector('.flavor-dialog:not([inert])')) {
				const trigger =
					[...document.querySelectorAll('.profile-button, .top-avatar')].find(
						(node) => !node.closest('[inert]')
					) ?? null;
				trigger?.click();
			}
			return Boolean(document.querySelector('#auth-name'));
		})()`
	);
	await cdp.evalValue(`
		window.__voiceCheck.setInput('#auth-name', 'Voice Tester');
		window.__voiceCheck.setInput('#auth-email', 'voice-browser@example.test');
		window.__voiceCheck.setInput('#auth-password', 'ValidVoicePassword123!');
		window.__voiceCheck.clickSelector('.flavor-dialog form button[type="submit"]');
	`);
	await cdp.waitFor(
		'signed-in profile name',
		`document.querySelector('.profile-button b')?.textContent?.trim() === 'Voice Tester'`
	);
	// Dismiss any post-registration onboarding dialog and wait until aside .bottom-nav is interactive.
	await cdp.waitFor(
		'post-registration sidebar ready',
		`(() => {
			const maybeLater = [...document.querySelectorAll('.flavor-dialog:not([inert]) button')].find(
				(b) => (b.textContent || '').includes('Maybe later')
			);
			if (maybeLater) {
				maybeLater.click();
				return false;
			}
			const nav = document.querySelector('aside .bottom-nav');
			return Boolean(
				nav && !nav.closest('[inert]') && !document.querySelector('.flavor-dialog:not([inert])')
			);
		})()`
	);

	// Open Settings and select Local Whisper, verifying localAvailable probe succeeded.
	await cdp.evalValue(
		`window.__voiceCheck.clickButtonText('aside .bottom-nav', 'Settings & themes')`
	);
	await cdp.waitFor(
		'enabled voice provider select',
		`Boolean(document.querySelector('.flavor-dialog:not([inert]) #voice-provider') && !document.querySelector('.flavor-dialog:not([inert]) #voice-provider').disabled)`
	);
	// Wait for /api/voice probe to mark Local Whisper available.
	await cdp.waitFor(
		'Local Whisper availability message',
		`(document.querySelector('.flavor-dialog:not([inert]) #voice-auto-help')?.textContent || '').includes('Local Whisper is available')`
	);
	await cdp.evalValue(
		`window.__voiceCheck.setInput('.flavor-dialog:not([inert]) #voice-provider', 'local')`
	);
	const missingLocalHelp = await cdp.evalValue(
		`Boolean(document.querySelector('.flavor-dialog:not([inert]) #voice-local-help'))`
	);
	assert.equal(missingLocalHelp, false, 'Local Whisper should be detected as available');
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.flavor-dialog', 'Done')`);
	await cdp.waitFor('settings closed', `!document.querySelector('.flavor-dialog:not([inert])')`);

	// Clear starter sample data if shown so shopping/pantry assertions inspect clean state.
	const hasClearSample = await cdp.evalValue(`
		Boolean([...document.querySelectorAll('.starter-note button')].find((b) => (b.textContent || '').includes('Clear sample data')))
	`);
	if (hasClearSample) {
		await cdp.evalValue(
			`window.__voiceCheck.clickButtonText('.starter-note', 'Clear sample data')`
		);
		await pause(150);
	}

	// 2. Shopping quick-add: typed comma prefix + failed voice upload -> recovery banner survives view navigation & Settings redirect -> retry succeeds without re-recording.
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'Shopping list')`);
	await cdp.waitFor(
		'shopping quick-add input',
		`Boolean(document.querySelector('input[aria-label="Add shopping item"]'))`
	);
	await cdp.evalValue(`
		window.__voiceCheck.setInput('input[aria-label="Add shopping item"]', 'chicken, boneless thighs');
	`);

	whisperQueue.push({ status: 502, body: { error: 'temporary whisper outage' } });
	await cdp.evalValue(
		`window.__voiceCheck.clickSelector('button[aria-label="Dictate shopping items"]')`
	);
	await cdp.waitFor(
		'active voice recording banner',
		`Boolean([...document.querySelectorAll('.voice-session button')].find((b) => (b.textContent || '').includes('Stop recording')))`
	);
	await pause(350);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.voice-session', 'Stop recording')`);
	await cdp.waitFor(
		'shopping voice recovery banner',
		`Boolean(document.querySelector('.voice-session.voice-recovery'))`
	);
	assert.equal(whisperUploads, 1, 'First recording should upload WAV once');
	assert.ok(lastUploadedBytes > 44, 'Uploaded WAV should contain recorded PCM audio frames');
	await cdp.captureScreenshot('01-shopping-voice-recovery.png');

	// Navigate away to Pantry and back to Shopping list -> idle retained WAV banner & draft persist.
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'My pantry')`);
	await cdp.waitFor(
		'pantry view heading',
		`(document.querySelector('.breadcrumb b')?.textContent || '').includes('My pantry')`
	);
	assert.equal(
		await cdp.evalValue(`Boolean(document.querySelector('.voice-session'))`),
		false,
		'Shopping recovery banner should not render on Pantry page'
	);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'Shopping list')`);
	await cdp.waitFor(
		'restored shopping voice recovery banner',
		`Boolean(document.querySelector('.voice-session.voice-recovery'))`
	);
	assert.equal(
		await cdp.evalValue(`document.querySelector('input[aria-label="Add shopping item"]')?.value`),
		'chicken, boneless thighs'
	);

	// Open Settings from the recovery banner and close -> recovery banner & draft remain intact.
	await cdp.evalValue(
		`window.__voiceCheck.clickButtonText('.voice-session.voice-recovery', 'Open Settings')`
	);
	await cdp.waitFor(
		'settings dialog open',
		`Boolean(document.querySelector('.flavor-dialog:not([inert]) #voice-provider'))`
	);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.flavor-dialog', 'Done')`);
	await cdp.waitFor(
		'settings closed again',
		`!document.querySelector('.flavor-dialog:not([inert])')`
	);
	assert.equal(
		await cdp.evalValue(`Boolean(document.querySelector('.voice-session.voice-recovery'))`),
		true
	);

	// Retry retained WAV -> appends '2 lemons' (stripping trailing period) -> Add preserves typed comma item!
	whisperQueue.push({ status: 200, body: { text: '2 lemons.' } });
	await cdp.evalValue(
		`window.__voiceCheck.clickButtonText('.voice-session.voice-recovery', 'Retry transcription')`
	);
	await cdp.waitFor(
		'recovery banner cleared after retry',
		`!document.querySelector('.voice-session')`
	);
	assert.equal(whisperUploads, 2, 'Retry should re-upload the retained WAV without re-recording');
	assert.equal(
		await cdp.evalValue(`document.querySelector('input[aria-label="Add shopping item"]')?.value`),
		'chicken, boneless thighs, 2 lemons'
	);
	await cdp.evalValue(`window.__voiceCheck.clickSelector('form.inline-add button[type="submit"]')`);
	await cdp.waitFor(
		'two shopping rows rendered',
		`document.querySelectorAll('.shopping-row').length === 2`
	);
	/** @type {Array<{ name?: string; qty?: string }>} */
	const firstShoppingRows = await cdp.evalValue(`
		[...document.querySelectorAll('.shopping-row')].map((row) => ({
			name: row.querySelector('.shopping-name')?.textContent?.trim(),
			qty: (row.querySelector('.shopping-quantity')?.childNodes[0]?.textContent || '')
				.replace(/\\s+/g, ' ')
				.trim()
		}))
	`);
	assert.deepEqual(firstShoppingRows, [
		{ name: 'chicken, boneless thighs', qty: '1 each' },
		{ name: 'lemons', qty: '2 each' }
	]);

	// 3. Active shopping capture cancels cleanly when navigating away while recording.
	await cdp.evalValue(
		`window.__voiceCheck.clickSelector('button[aria-label="Dictate shopping items"]')`
	);
	await cdp.waitFor(
		'recording banner before nav cancel',
		`Boolean([...document.querySelectorAll('.voice-session button')].find((b) => (b.textContent || '').includes('Stop recording')))`
	);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'My pantry')`);
	await cdp.waitFor(
		'pantry view after cancelling recording',
		`(document.querySelector('.breadcrumb b')?.textContent || '').includes('My pantry')`
	);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'Shopping list')`);
	await cdp.waitFor(
		'shopping view restored without active voice session',
		`Boolean(document.querySelector('input[aria-label="Add shopping item"]')) && !document.querySelector('.voice-session')`
	);
	assert.equal(whisperUploads, 2, 'Cancelled recording must not upload audio');

	// 4. Unified parser: fractions, fluid ounces, spoken 'and', and loaf/loaves merging on pantry transfer.
	whisperQueue.push({
		status: 200,
		body: { text: '1/2 loaf sourdough, 12 fluid ounces sparkling water, and 2 loaves sourdough.' }
	});
	await cdp.evalValue(
		`window.__voiceCheck.clickSelector('button[aria-label="Dictate shopping items"]')`
	);
	await cdp.waitFor(
		'recording banner for loaves phrase',
		`Boolean([...document.querySelectorAll('.voice-session button')].find((b) => (b.textContent || '').includes('Stop recording')))`
	);
	await pause(350);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.voice-session', 'Stop recording')`);
	await cdp.waitFor(
		'dictated loaves phrase populated',
		`document.querySelector('input[aria-label="Add shopping item"]')?.value === '1/2 loaf sourdough, 12 fluid ounces sparkling water, and 2 loaves sourdough'`
	);
	await cdp.evalValue(`window.__voiceCheck.clickSelector('form.inline-add button[type="submit"]')`);
	await cdp.waitFor(
		'five shopping rows rendered',
		`document.querySelectorAll('.shopping-row').length === 5`
	);
	await cdp.evalValue(`
		for (const row of document.querySelectorAll('.shopping-row')) {
			const itemName = row.querySelector('.shopping-name')?.textContent?.trim();
			if (itemName === 'sourdough' || itemName === 'sparkling water') {
				row.querySelector('button[role="checkbox"]')?.click();
			}
		}
		document.querySelector('.toast button:last-child')?.click();
		document.querySelector('.shopping-row')?.scrollIntoView({ block: 'center' });
	`);
	await pause(280);
	await cdp.captureScreenshot('02-shopping-parsed-items.png');
	await cdp.evalValue(`
		(() => {
			const transferBtn = [...document.querySelectorAll('main button')].find(
				(b) =>
					!b.closest('[inert]') &&
					/Put \\d+ purchased items? in my pantry/.test(
						(b.textContent || '').replace(/\\s+/g, ' ').trim()
					)
			);
			if (!transferBtn) throw new Error('Missing dynamic purchased transfer button in main');
			transferBtn.click();
			return true;
		})()
	`);
	await pause(150);

	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'My pantry')`);
	await cdp.waitFor(
		'merged pantry items visible',
		`document.querySelectorAll('.pantry-row').length >= 2`
	);
	/** @type {Array<{ name?: string; amount?: string }>} */
	const pantryRows = await cdp.evalValue(`
		[...document.querySelectorAll('.pantry-row')].map((row) => ({
			name: row.querySelector('.pantry-name')?.textContent?.trim(),
			amount: (row.querySelector('.pantry-amount')?.textContent || '').replace(/\\s+/g, ' ').trim()
		}))
	`);
	assert.deepEqual(
		pantryRows.filter((row) => row.name === 'sourdough' || row.name === 'sparkling water'),
		[
			{ name: 'sourdough', amount: '2.5 loaf' },
			{ name: 'sparkling water', amount: '12 fl oz' }
		]
	);
	await cdp.evalValue(`document.querySelector('.toast button:last-child')?.click()`);
	await pause(280);
	await cdp.captureScreenshot('03-pantry-merged-loaves.png');

	// 5. Recipe import Clear & explicit Sign out clear retained audio and recovery banners.
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('aside nav', 'Discover')`);
	await cdp.waitFor('discover import button', `Boolean(document.querySelector('.recipe-actions'))`);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.recipe-actions', 'Import')`);
	await cdp.waitFor(
		'recipe import textarea',
		`Boolean(document.querySelector('#import-recipe-text'))`
	);
	await cdp.evalValue(
		`window.__voiceCheck.setInput('#import-recipe-text', 'Initial focaccia notes')`
	);

	whisperQueue.push({ status: 502, body: { error: 'temporary whisper outage' } });
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.capture-tools', 'Use voice')`);
	await cdp.waitFor(
		'import recording banner',
		`Boolean([...document.querySelectorAll('.flavor-dialog .voice-session button')].find((b) => (b.textContent || '').includes('Stop recording')))`
	);
	await pause(350);
	await cdp.evalValue(
		`window.__voiceCheck.clickButtonText('.flavor-dialog .voice-session', 'Stop recording')`
	);
	await cdp.waitFor(
		'import recovery banner',
		`Boolean(document.querySelector('.flavor-dialog .voice-session.voice-recovery'))`
	);
	await cdp.captureScreenshot('04-import-voice-recovery.png');

	// Clicking Clear inside RecipeImport clears both text and retained import audio.
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.capture-tools', 'Clear')`);
	await cdp.waitFor(
		'import recovery banner cleared on Clear',
		`!document.querySelector('.flavor-dialog .voice-session')`
	);

	// Retain one more failed import clip, then sign out -> retained audio & user state clear completely.
	whisperQueue.push({ status: 502, body: { error: 'temporary whisper outage' } });
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.capture-tools', 'Use voice')`);
	await cdp.waitFor(
		'second import recording banner',
		`Boolean([...document.querySelectorAll('.flavor-dialog .voice-session button')].find((b) => (b.textContent || '').includes('Stop recording')))`
	);
	await pause(350);
	await cdp.evalValue(
		`window.__voiceCheck.clickButtonText('.flavor-dialog .voice-session', 'Stop recording')`
	);
	await cdp.waitFor(
		'second import recovery banner',
		`Boolean(document.querySelector('.flavor-dialog .voice-session.voice-recovery'))`
	);
	await cdp.evalValue(
		`window.__voiceCheck.clickButtonText('.flavor-dialog .voice-session.voice-recovery', 'Open Settings')`
	);
	await cdp.waitFor(
		'settings dialog for sign out',
		`Boolean(document.querySelector('.flavor-dialog:not([inert]) #voice-provider'))`
	);
	await cdp.evalValue(`window.__voiceCheck.clickButtonText('.flavor-dialog', 'Sign out')`);
	await cdp.waitFor(
		'signed-out profile button',
		`document.querySelector('.profile-button b')?.textContent?.trim() === 'Sign in'`
	);
	assert.equal(
		await cdp.evalValue(
			`Boolean(document.querySelector('.voice-session:not([inert])')) && !document.querySelector('.voice-session')?.closest('[inert]')`
		),
		false,
		'Explicit sign-out must clear retained voice recovery banners'
	);

	console.log('Voice browser check passed.');
} finally {
	try {
		ws?.close();
	} catch {
		// Ignore WebSocket shutdown errors.
	}
	if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
		chrome.kill('SIGKILL');
		await new Promise((resolveExit) => chrome?.once('exit', resolveExit));
	}
	if (server.exitCode === null && server.signalCode === null) {
		server.kill('SIGTERM');
		await Promise.race([
			new Promise((resolveExit) => server.once('exit', resolveExit)),
			pause(3_000).then(() => {
				if (server.exitCode === null && server.signalCode === null) {
					server.kill('SIGKILL');
				}
			})
		]);
	}
	whisperServer.closeAllConnections();
	await new Promise((resolveClose) => whisperServer.close(() => resolveClose(undefined)));
	rmSync(userDataDir, { recursive: true, force: true });
}
